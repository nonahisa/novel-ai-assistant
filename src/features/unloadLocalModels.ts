// ログの書き先：作品が定まらない——手元のAIは機械に1つで、どの作品の話でもないので
// いま向いているログ（無ければ保管庫）へ書く（手元のAIの門と同じ扱い）
import * as vscode from "vscode";
import { localFetch } from "../ai/fetchTimeouts";
import { forgetLmStudioLoads } from "../ai/lmstudioModelLoad";
import { lmstudioEndpoint } from "../ai/lmstudioProvider";
import { localAiGate, type LocalAiHold } from "../core/localAiGate";
import {
  UNLOAD_TARGETS,
  gpuText,
  manualUnloadMessage,
  nothingLoadedMessage,
  readLoadedModels,
  readingTrouble,
  requestUnload,
  targetHeading,
  unloadConfirmMessage,
  unloadResultMessage,
  type LoadedModel,
  type LoadedReading,
  type UnloadFetch,
  type UnloadOutcome,
  type UnloadTarget,
} from "../core/localModelUnload";
import { messageOf } from "../core/errorMessage";
import { logFailure, logLine } from "../core/logger";
import { tryTakeSharedAiLock } from "../core/sharedAiLockNode";
import { confirmRun } from "../views/notify";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { withProgress } from "../views/progress";
import { ollamaEndpoint } from "./aiConnectivity";

/**
 * ［手元のAIモデル解放］：Ollama・LM Studio に載っているモデルを選んで、メモリーから下ろす
 * （設計書6.76.5。作者の決定 D0121）。
 *
 * **ほかの仕事を途中で止めない**ために、選ぶ → 確かめる → 順番を取る → 下ろす、の順に進み、
 * この窓・別の窓・外部AI・ほかのプログラムのどれかが手元のAIを使っていれば、下ろさずに言う。
 * 待たないのは、待っているあいだに作者の「下ろしてよい」が古くなるため。
 *
 * 画面・通信・ロックは引数で受ける（試験から本物の Ollama へ下ろす頼みを送らないため）。
 * Node 専用の部品を読むので、`extension.ts` は動的 import で呼ぶ（実装ルール7）。
 */

/** ロックの名乗りと、待たせる相手へ見せる名前。メニューの名前と同じ */
const LABEL = "手元のAIモデル解放";

/** 下ろしたあと、一覧から消えるまで見直す回数と間合い。下ろす頼みの返事のほうが先に返ることがある */
const VERIFY_TRIES = 10;
const VERIFY_INTERVAL_MS = 500;

/** 順番を取った結果。`release` はフォルダーのロックを消し終わるまで待てる */
export type UnloadHold =
  | { readonly kind: "held"; readonly release: () => Promise<void> }
  | Exclude<LocalAiHold, { kind: "held" }>;

export interface UnloadPickGroup {
  readonly heading: string;
  readonly models: readonly LoadedModel[];
}

export interface UnloadDeps {
  readEndpoint(target: UnloadTarget): string;
  fetcher: UnloadFetch;
  /** 選んでもらう。閉じたら undefined、何も選ばずに決めたら空 */
  pick(groups: readonly UnloadPickGroup[], note: string | undefined): Promise<readonly LoadedModel[] | undefined>;
  confirm(message: string): Promise<boolean>;
  /** 手元のAIの順番を、待たずに取る */
  hold(label: string): Promise<UnloadHold>;
  progress<T>(title: string, task: () => Promise<T>): Promise<T>;
  info(message: string): void;
  warn(message: string): void;
  sleep(ms: number): Promise<void>;
  forgetLmStudioLoads(): void;
}

type Readings = Record<UnloadTarget, LoadedReading>;
type Endpoints = Record<UnloadTarget, string>;

export async function unloadLocalModels(deps: UnloadDeps): Promise<void> {
  // 宛先は始めに1度だけ読む。途中で設定が変わっても、見せた相手と違う所へ頼みを送らない
  const endpoints: Endpoints = {
    ollama: deps.readEndpoint("ollama"),
    lmstudio: deps.readEndpoint("lmstudio"),
  };
  const [ollama, lmstudio] = await deps.progress("載っているモデルを調べています…", () =>
    Promise.all(UNLOAD_TARGETS.map((target) => readLoadedModels(target, endpoints[target], deps.fetcher)))
  );
  const readings: Readings = { ollama, lmstudio };
  const troubles = UNLOAD_TARGETS.flatMap((target) => readingTrouble(target, readings[target]) ?? []);
  if (troubles.length > 0) logLine(`${LABEL}：${troubles.join("")}`);

  const groups = UNLOAD_TARGETS.flatMap((target): UnloadPickGroup[] => {
    const reading = readings[target];
    return reading.kind === "ok" && reading.models.length > 0
      ? [{ heading: targetHeading(target, endpoints[target]), models: reading.models }]
      : [];
  });
  if (groups.length === 0) {
    const message = nothingLoadedMessage(readings, endpoints);
    if (troubles.length > 0) deps.warn(message);
    else deps.info(message);
    return;
  }
  const loaded = groups.flatMap((group) => group.models);
  // こちらから下ろせる物が1つも無ければ、選ばせずに下ろし方を言う
  if (loaded.every((model) => model.manual)) {
    deps.warn(troubles.join("") + manualUnloadMessage(loaded));
    return;
  }

  const picked = await deps.pick(groups, troubles.join("") || undefined);
  if (!picked) return;
  if (picked.length === 0) {
    deps.info("モデルが選ばれていないので、何も下ろしていません。");
    return;
  }
  const manual = picked.filter((model) => model.manual);
  const targets = picked.filter((model) => !model.manual);
  if (targets.length === 0) {
    deps.warn(manualUnloadMessage(manual));
    return;
  }
  if (!(await deps.confirm(unloadConfirmMessage(targets, endpoints)))) return;

  const hold = await deps.hold(LABEL);
  if (hold.kind !== "held") {
    const message =
      hold.kind === "busy"
        ? `モデルを下ろしていません。${hold.who}が動いています。終わってから、もう一度押してください。`
        : `モデルを下ろしていません。ほかに手元のAIを使っている処理があるかを確かめられませんでした（${hold.reason}）。`;
    logLine(`${LABEL}：${message}`);
    deps.warn(message);
    return;
  }
  let outcomes: UnloadOutcome[];
  try {
    outcomes = await deps.progress("モデルを下ろしています…", () => unloadAll(targets, endpoints, deps));
  } finally {
    // 下ろす途中で読み直しに失敗しても、覚えは捨てる（残すと、直後の送信が読み込みを飛ばす）
    if (targets.some((model) => model.target === "lmstudio")) deps.forgetLmStudioLoads();
    await hold.release();
  }
  outcomes.push(...manual.map((model): UnloadOutcome => ({ model, result: "manual" })));

  const result = unloadResultMessage(outcomes);
  logLine(`${LABEL}：${result.text}`);
  if (result.failed) deps.warn(result.text);
  else deps.info(result.text);
}

/** 順番を取ったあとの本体。**投げない**（1つの失敗で残りを止めない） */
async function unloadAll(
  models: readonly LoadedModel[],
  endpoints: Endpoints,
  deps: UnloadDeps
): Promise<UnloadOutcome[]> {
  const outcomes: UnloadOutcome[] = [];
  for (const target of UNLOAD_TARGETS) {
    const wanted = models.filter((model) => model.target === target);
    if (wanted.length === 0) continue;
    const read = (): Promise<LoadedReading> => readLoadedModels(target, endpoints[target], deps.fetcher);

    // 選んで確かめるあいだに下りた物へは頼まない。読めなければ、選んだとおりに頼む
    const before = await read();
    const reasons = new Map<string, string>();
    const asked: LoadedModel[] = [];
    for (const model of wanted) {
      if (before.kind === "ok" && !isLoaded(before, model)) {
        outcomes.push({ model, result: "alreadyGone" });
        continue;
      }
      const sent = await requestUnload(model, endpoints[target], deps.fetcher);
      if (!sent.ok) {
        logLine(`${LABEL}：${model.name} を下ろす頼みが通りませんでした（${sent.reason}）：${sent.body ?? ""}`);
        // 口が無いときの 404 と、もう載っていないときの 404（本物で確認、2026-12-28）を分ける
        if (target === "lmstudio" && sent.reason === "HTTP 404" && !sent.body?.includes("model_not_found")) {
          outcomes.push({ model, result: "manual" });
          continue;
        }
        reasons.set(model.id, sent.reason);
      }
      asked.push(model);
    }

    // **返事ではなく、一覧から消えたことで決める**
    let after: LoadedReading = { kind: "unreachable", reason: "" };
    for (let i = 0; asked.length > 0 && i < VERIFY_TRIES; i++) {
      if (i > 0) await deps.sleep(VERIFY_INTERVAL_MS);
      after = await read();
      if (after.kind !== "ok") break;
      const now = after;
      // 断られた物は待っても消えない。頼みの通った物が全部消えたら見直しを終える
      if (!asked.some((model) => !reasons.has(model.id) && isLoaded(now, model))) break;
    }
    for (const model of asked) {
      const reason = reasons.get(model.id);
      if (after.kind !== "ok") {
        outcomes.push({ model, result: "unknown", reason: reason ?? after.reason });
      } else if (isLoaded(after, model)) {
        outcomes.push({ model, result: "remaining", ...(reason ? { reason } : {}) });
      } else {
        // 断られたのに無い物は、こちらが下ろしたのではない
        outcomes.push({ model, result: reason ? "alreadyGone" : "done" });
      }
    }
  }
  return outcomes;
}

function isLoaded(reading: LoadedReading & { kind: "ok" }, model: LoadedModel): boolean {
  return reading.models.some((entry) => entry.id === model.id);
}

/** 製品の順番待ち（この拡張機能の窓と外部AI）と、ほかのプログラムのロックを続けて取る */
async function holdLocalAi(label: string): Promise<UnloadHold> {
  try {
    const gate = localAiGate();
    if (!gate?.tryHold) return { kind: "unavailable", reason: "順番待ちの仕組みが動いていません" };
    const own = await gate.tryHold(label);
    if (own.kind !== "held") return own;
    let shared: Awaited<ReturnType<typeof tryTakeSharedAiLock>>;
    try {
      shared = await tryTakeSharedAiLock(`統合小説執筆環境「${label}」`);
    } catch (error) {
      own.release();
      throw error;
    }
    if (shared.kind !== "held") {
      own.release();
      return shared.kind === "unavailable"
        ? shared
        : { kind: "busy", who: `手元のAIを使うほかのプログラム${shared.owner ? `（${shared.owner}）` : ""}` };
    }
    const releaseShared = shared.release;
    return {
      kind: "held",
      release: async () => {
        own.release();
        try {
          await releaseShared();
        } catch (error) {
          logFailure(`${LABEL}：ほかのプログラムとの順番待ちの印を片づけられませんでした`, { error: messageOf(error) });
        }
      },
    };
  } catch (error) {
    return { kind: "unavailable", reason: messageOf(error) };
  }
}

/** 製品で使う形 */
export function vscodeUnloadDeps(): UnloadDeps {
  return {
    readEndpoint: (target) => (target === "ollama" ? ollamaEndpoint() : lmstudioEndpoint()),
    fetcher: localFetch,
    pick: async (groups, note) => {
      const items = groups.flatMap((group): Array<vscode.QuickPickItem & { model?: LoadedModel }> => [
        { label: group.heading, kind: vscode.QuickPickItemKind.Separator },
        ...group.models.map((model) => ({
          label: model.name,
          description: model.manual ? "LM Studio の画面で下ろす" : gpuText(model),
          model,
        })),
      ]);
      const picked = await showQuickPickKeepingFocus(items, {
        title: LABEL,
        canPickMany: true,
        placeHolder: note ?? "下ろすモデルを選んでください",
      });
      return picked?.flatMap((item) => item.model ?? []);
    },
    confirm: (message) => confirmRun(message, "下ろす"),
    hold: holdLocalAi,
    progress: (title, task) => Promise.resolve(withProgress(title, () => task())),
    info: (message) => void vscode.window.showInformationMessage(message),
    warn: (message) => void vscode.window.showWarningMessage(message),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    forgetLmStudioLoads,
  };
}
