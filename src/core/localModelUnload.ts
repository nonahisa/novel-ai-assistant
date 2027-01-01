import { parseOllamaPs, isSplitAcrossCpu } from "./gpuLoad";
import { parseLmStudioNativeModels } from "./lmstudioChat";
import { endpointHostKey, isLoopbackEndpoint } from "./loopbackHost";
import { readJsonWith } from "./localAiPeerLoad";
import { LOCAL_AI_KIND_LABELS } from "./remoteLocalAi";

/**
 * 手元のAI（Ollama・LM Studio）に載っているモデルを読み、下ろす頼みを組み立てる
 * （設計書6.76.5。作者の決定 D0121「下ろす操作も作る」）。
 *
 * **Strata は扱わない。** 載せる・下ろすを Strata の側が決めるため。
 *
 * 確かめた公式の文書（2026-12-28）：
 * - Ollama：`POST /api/generate` に `model` と `keep_alive: 0` だけを送ると、すぐ下ろす
 *   https://docs.ollama.com/api/generate ・ https://docs.ollama.com/faq
 * - LM Studio（0.4.0 から）：`GET /api/v1/models` の `loaded_instances[].id` が載っている物で、
 *   `POST /api/v1/models/unload` に `instance_id` を渡すと下ろす
 *   https://lmstudio.ai/docs/developer/rest/list ・ https://lmstudio.ai/docs/developer/rest/unload
 *
 * 純粋な部品（通信は呼ぶ側が渡す）。窓とロックは `features/unloadLocalModels.ts`。
 */

export type UnloadTarget = "ollama" | "lmstudio";

export const UNLOAD_TARGETS: readonly UnloadTarget[] = ["ollama", "lmstudio"];

/** 載っているモデル1つ */
export interface LoadedModel {
  readonly target: UnloadTarget;
  /** 画面に出す名前 */
  readonly name: string;
  /** 下ろすときに渡す名前（Ollama はモデルの名前、LM Studio は `instance_id`） */
  readonly id: string;
  /** GPU に載せた量（バイト）。分からなければ省く */
  readonly gpuBytes?: number;
  /** GPU と CPU に分けて載せているか */
  readonly split?: boolean;
  /** こちらから下ろす口が無い（LM Studio の古いバージョン）。LM Studio の画面で下ろしてもらう */
  readonly manual?: boolean;
}

export type LoadedReading =
  | { readonly kind: "ok"; readonly models: readonly LoadedModel[] }
  /** 答えが返らなかった。**「載っていない」と言わない** */
  | { readonly kind: "unreachable"; readonly reason: string }
  /** 答えは返ったが、断られたか、一覧の形ではなかった */
  | { readonly kind: "unreadable"; readonly reason: string };

/** `localFetch` と同じ形（待ち時間つき） */
export type UnloadFetch = (
  url: string,
  init: RequestInit,
  timeoutMs: number
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

/** 一覧を待つ長さ。別のパソコンの手元のAIへ訊くこともあるので、この機械だけの見張り（2秒）より長い */
const READ_TIMEOUT_MS = 5_000;
/** 下ろす頼みの返事を待つ長さ */
const UNLOAD_TIMEOUT_MS = 30_000;

const NOT_A_LIST = "モデルの一覧の形ではありません";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 宛先の根元。LM Studio の設定は `…/v1` なので、自前の口のために落とす */
export function unloadBaseUrl(target: UnloadTarget, endpoint: string): string {
  const base = endpoint.trim().replace(/\/+$/, "");
  return target === "lmstudio" ? base.replace(/\/v1$/i, "") : base;
}

/** Ollama の `/api/ps`。形が違えば undefined */
export function parseOllamaLoadedModels(json: unknown): LoadedModel[] | undefined {
  const loaded = parseOllamaPs(json);
  if (!loaded) return undefined;
  const models = loaded
    .filter((model) => model.name !== "")
    .map((model): LoadedModel => {
      const split = isSplitAcrossCpu(model);
      return {
        target: "ollama",
        name: model.name,
        id: model.name,
        /*
          **分けて載せたモデルの量は出さない。** 申告が当てにならない（26b で 0.9GB と答え、
          実際は約6.5GB。`gpuLoad.ts` の `isSplitAcrossCpu`）ので、小さい数を見せると
          「下ろしても空かない」と読めてしまう
        */
        ...(split ? { split } : model.sizeVramBytes > 0 ? { gpuBytes: model.sizeVramBytes } : {}),
      };
    });
  // 行はあるのに名前が1つも読めない答えを、「載っていない」にしない
  return loaded.length > 0 && models.length === 0 ? undefined : models;
}

/** LM Studio の `/api/v1/models`。形が違えば undefined（古いバージョンは別の JSON を返す） */
export function parseLmStudioLoadedInstances(json: unknown): LoadedModel[] | undefined {
  if (!isRecord(json) || !Array.isArray(json.models)) return undefined;
  const models: LoadedModel[] = [];
  for (const entry of json.models) {
    if (!isRecord(entry) || !Array.isArray(entry.loaded_instances)) continue;
    for (const instance of entry.loaded_instances) {
      const id = isRecord(instance) && typeof instance.id === "string" ? instance.id : "";
      const name = id || (typeof entry.key === "string" ? entry.key : "") || "名前の分からないモデル";
      // 渡す名前が分からない物は、こちらからは下ろせない
      models.push({ target: "lmstudio", name, id: id || name, ...(id ? {} : { manual: true }) });
    }
  }
  return models;
}

/** LM Studio の前の口 `/api/v0/models`。**載っているかは分かるが、下ろす口は無い** */
export function parseLmStudioV0Loaded(json: unknown): LoadedModel[] | undefined {
  if (!isRecord(json) || !Array.isArray(json.data)) return undefined;
  return [...parseLmStudioNativeModels(json)]
    .filter(([, entry]) => entry.state === "loaded")
    .map(([id]) => ({ target: "lmstudio", name: id, id, manual: true }));
}

/** 1つの口を読む。答えが返ったか（`status`）も持ち帰る */
async function readList(
  url: string,
  fetcher: UnloadFetch,
  parse: (json: unknown) => LoadedModel[] | undefined
): Promise<{ reading: LoadedReading; status?: number }> {
  let status: number | undefined;
  const read = await readJsonWith(async (signal) => {
    const response = await fetcher(url, { signal }, READ_TIMEOUT_MS);
    status = response.status;
    return response;
  }, READ_TIMEOUT_MS);
  if (!read.ok) {
    const kind = status === undefined ? "unreachable" : "unreadable";
    return { reading: { kind, reason: read.reason }, status };
  }
  const models = parse(read.json);
  return {
    reading: models ? { kind: "ok", models } : { kind: "unreadable", reason: NOT_A_LIST },
    status,
  };
}

/** いま載っているモデルを訊く。**投げない** */
export async function readLoadedModels(
  target: UnloadTarget,
  endpoint: string,
  fetcher: UnloadFetch
): Promise<LoadedReading> {
  const base = unloadBaseUrl(target, endpoint);
  if (target === "ollama") {
    return (await readList(`${base}/api/ps`, fetcher, parseOllamaLoadedModels)).reading;
  }
  const v1 = await readList(`${base}/api/v1/models`, fetcher, parseLmStudioLoadedInstances);
  if (v1.reading.kind !== "unreadable") return v1.reading;
  // 口が無いとき（404 か、知らない口への JSON の返事）だけ前の口を見る。鍵や中の失敗はそのまま言う
  if (v1.status !== 404 && v1.reading.reason !== NOT_A_LIST) return v1.reading;
  return (await readList(`${base}/api/v0/models`, fetcher, parseLmStudioV0Loaded)).reading;
}

export type UnloadSendResult =
  | { readonly ok: true }
  /** `body` は記録用（モデルの名前しか送っていないので、本文は混ざらない） */
  | { readonly ok: false; readonly reason: string; readonly body?: string };

/**
 * 1つ下ろすよう頼む。**投げない。** 下りたかは、この返事ではなく一覧の読み直しで決める
 * ——Ollama は使っている途中のモデルを、答えが終わってから下ろす。
 */
export async function requestUnload(
  model: LoadedModel,
  endpoint: string,
  fetcher: UnloadFetch
): Promise<UnloadSendResult> {
  const base = unloadBaseUrl(model.target, endpoint);
  const [url, body] =
    model.target === "ollama"
      ? // prompt を付けない。生成はしないので num_ctx なども渡さない
        [`${base}/api/generate`, { model: model.id, keep_alive: 0 }]
      : [`${base}/api/v1/models/unload`, { instance_id: model.id }];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UNLOAD_TIMEOUT_MS);
  try {
    const response = await fetcher(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      },
      UNLOAD_TIMEOUT_MS
    );
    const text = await response.text();
    return response.ok
      ? { ok: true }
      : { ok: false, reason: `HTTP ${response.status}`, body: text.slice(0, 500) };
  } catch (error) {
    return {
      ok: false,
      reason: controller.signal.aborted
        ? `${UNLOAD_TIMEOUT_MS / 1000}秒で答えませんでした`
        : "答えませんでした",
      body: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 画面の文 ---------------- */

/** 「Ollama（このパソコン）」「LM Studio（別のパソコン：mypc.tail1234.ts.net）」 */
export function targetHeading(target: UnloadTarget, endpoint: string): string {
  const where = isLoopbackEndpoint(endpoint)
    ? "このパソコン"
    : `別のパソコン：${endpointHostKey(endpoint) ?? endpoint}`;
  return `${LOCAL_AI_KIND_LABELS[target]}（${where}）`;
}

/** 行に添える字。分からなければ空 */
export function gpuText(model: LoadedModel): string {
  if (model.split) return "GPU と CPU に分けて搭載";
  if (model.gpuBytes === undefined) return "";
  const gb = model.gpuBytes / 1024 ** 3;
  return `GPU に${gb < 0.1 ? "0.1GB 未満" : `約${gb.toFixed(1)}GB`}`;
}

/** 知らせの中の呼び方「gemma4:26b」（Ollama） */
function named(model: LoadedModel): string {
  return `「${model.name}」（${LOCAL_AI_KIND_LABELS[model.target]}）`;
}

function namedAll(models: readonly LoadedModel[]): string {
  return models.map(named).join("、");
}

/** 読めなかった相手の一文。読めていれば undefined */
export function readingTrouble(target: UnloadTarget, reading: LoadedReading): string | undefined {
  const name = LOCAL_AI_KIND_LABELS[target];
  if (reading.kind === "unreachable") return `${name} には接続できませんでした（${reading.reason}）。`;
  if (reading.kind === "unreadable") {
    return `${name} に読み込まれているモデルを確認できませんでした（${reading.reason}）。`;
  }
  return undefined;
}

type Readings = Readonly<Record<UnloadTarget, LoadedReading>>;
type Endpoints = Readonly<Record<UnloadTarget, string>>;

/** 選ぶ物が1つも無いときの知らせ。届かなかった相手があれば、そちらを先に言う */
export function nothingLoadedMessage(readings: Readings, endpoints: Endpoints): string {
  const troubles = UNLOAD_TARGETS.flatMap((t) => readingTrouble(t, readings[t]) ?? []);
  const idle = UNLOAD_TARGETS.filter((t) => readings[t].kind === "ok").map((t) => LOCAL_AI_KIND_LABELS[t]);
  const lines = [...troubles];
  if (idle.length === UNLOAD_TARGETS.length) lines.push("読み込まれているモデルはありません。");
  else if (idle.length > 0) lines.push(`${idle.join("と")} に読み込まれているモデルはありません。`);
  const places = UNLOAD_TARGETS.map(
    (t) => `${LOCAL_AI_KIND_LABELS[t]} は ${endpointHostKey(endpoints[t]) ?? endpoints[t]}`
  ).join("、");
  lines.push(`確認した接続先は、${places} です。接続先は、メニューの「環境設定」→「設定管理」で変更できます。`);
  return lines.join("");
}

/** こちらから下ろせない物の案内 */
export function manualUnloadMessage(models: readonly LoadedModel[]): string {
  return (
    `${namedAll(models)}は、LM Studio の画面で解放してください。` +
    "このバージョンの LM Studio のモデルは、ほかのソフトからは解放できません（0.4.0 からは解放できます）。"
  );
}

/** 確かめの窓の文 */
export function unloadConfirmMessage(models: readonly LoadedModel[], endpoints: Endpoints): string {
  return [
    `モデル${models.length}個を解放しますか？`,
    ...models.map((model) => `${model.name}：${targetHeading(model.target, endpoints[model.target])}`),
    "",
    "ほかのソフトや別のウィンドウが使用中なら、その回答が途中で終了することがあります。",
  ].join("\n");
}

/** 下ろしたあとの、モデルごとの結果 */
export interface UnloadOutcome {
  readonly model: LoadedModel;
  /**
   * - `done`：頼んで、消えたことを確かめた
   * - `alreadyGone`：頼む前に、もう載っていなかった
   * - `remaining`：頼んだが、まだ載っている
   * - `unknown`：読み直せず、消えたか分からない
   * - `manual`：下ろす口が無い
   */
  readonly result: "done" | "alreadyGone" | "remaining" | "unknown" | "manual";
  readonly reason?: string;
}

/** 結果の知らせ。**できなかったことを先に**書く */
export function unloadResultMessage(outcomes: readonly UnloadOutcome[]): { text: string; failed: boolean } {
  const of = (result: UnloadOutcome["result"]) => outcomes.filter((o) => o.result === result);
  const names = (list: readonly UnloadOutcome[]) => namedAll(list.map((o) => o.model));
  const reasons = (list: readonly UnloadOutcome[]) => {
    const unique = [...new Set(list.flatMap((o) => o.reason ?? []))];
    return unique.length > 0 ? `（${unique.join("、")}）` : "";
  };
  const lines: string[] = [];
  // 断られた物に「使っている途中なら」と言わない（待っても下りない）
  const refused = of("remaining").filter((o) => o.reason);
  if (refused.length > 0) lines.push(`${names(refused)}を解放できませんでした${reasons(refused)}。`);
  const remaining = of("remaining").filter((o) => !o.reason);
  if (remaining.length > 0) {
    lines.push(
      `${names(remaining)}を解放できませんでした。` +
        "使用中のときは、終わってから解放されることがあります。少し待って、もう一度お試しください。"
    );
  }
  const unknown = of("unknown");
  if (unknown.length > 0) {
    lines.push(`${names(unknown)}は、解放できたかを確認できませんでした${reasons(unknown)}。`);
  }
  const manual = of("manual");
  if (manual.length > 0) lines.push(manualUnloadMessage(manual.map((o) => o.model)));
  const failed = lines.length > 0;
  const done = of("done");
  if (done.length > 0) lines.push(`${names(done)}を解放しました。`);
  const gone = of("alreadyGone");
  if (gone.length > 0) lines.push(`${names(gone)}は、すでに解放されていました。`);
  return { text: lines.join(""), failed };
}
