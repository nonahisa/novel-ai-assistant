// ログの書き先：作品が定まらない——AI に届くかの見張りは、どの作品の操作でもなく窓や設定の変化で動く
import * as vscode from "vscode";
import { VsCodeLmProvider } from "../ai/vscodeLmProvider";
import {
  ASSIGNABLE_FEATURES,
  ASSIGNABLE_FEATURE_LABELS,
  runSetupWizard,
  type AIRegistry,
  type AssignableFeature,
} from "../ai/registry";
import type { AIProvider } from "../ai/types";
import {
  AI_COMMAND_FEATURES,
  AI_OPENS_PANEL_COMMANDS,
  AI_OPTIONAL_COMMANDS,
  AI_RETRY_BUTTON,
  AI_SETTINGS_BUTTON,
  aiGrayReasonForCommand,
  aiUnavailableButtons,
  aiUnavailableMessage,
  grayReasonOfFailure,
  setAiGrayResolver,
  type AiGrayReason,
  type AiProbeOutcome,
} from "../core/aiReachability";
import { logStep } from "../core/logger";
import { quietAiSinkFor } from "../core/suiteAiSignals";
import { withProgress } from "../views/progress";
import {
  localAiDestinationKnownSafe,
  localStartLabel,
  startLmStudioWithProgress,
  startOllamaWithProgress,
} from "./aiConnectivity";

/**
 * AI に届くかを見張り、AI を使う項目の灰色を決める（設計書6.120。作者の決め 2026-11-30）。
 *
 * 確かめる時は3つだけ：**起動のあと1回・VS Code の窓に戻ったとき・AI の設定を
 * 変えたとき**。タイマーで何度も確かめる見回りは入れない（作者の手元の AI を
 * 起こし続けたり、クラウドへ用の無い要求を出し続けたりしないため）。
 *
 * 確かめは各プロバイダの `testConnection()`（**モデルの一覧を読むだけで、文章は
 * 送らない**。全プロバイダで確かめた。設計書6.120.2）。
 */

/** 選んだモデルが一覧に無ければ「無い」と言い切れるプロバイダ（設計書6.120.2） */
const MODEL_LIST_AUTHORITATIVE: ReadonlySet<string> = new Set([
  // 入っていないモデルは `/api/show` が答えない。生成も必ず失敗する
  "ollama",
  // VS Code が見せていないモデルには送れない
  "vscode-lm",
]);

/**
 * 1つのプロバイダを確かめる。
 *
 * **一覧に無いモデルを「無い」とするのは、言い切れるプロバイダだけ。**
 * さくらは向かないモデルを一覧から外すが手入力では使え、OpenAI 互換の口は
 * 一覧に無い名前でも受け付け、LM Studio は読み込む前のモデルを一覧に出さない
 * ことがあり、Claude は1件の問い合わせが落ちても既定値で進む作りである。
 * そこで灰色にすると、使えるモデルを使えないと言うことになる。
 */
export async function probeProvider(
  provider: Pick<AIProvider, "id" | "testConnection" | "getModel">,
  models: readonly string[]
): Promise<AiProbeOutcome> {
  const result = await provider.testConnection();
  if (!result.ok) {
    return { ok: false, reason: grayReasonOfFailure(result) };
  }
  if (!MODEL_LIST_AUTHORITATIVE.has(provider.id) || !provider.getModel) {
    return { ok: true };
  }
  const missing: string[] = [];
  for (const model of models) {
    try {
      if ((await provider.getModel(model)) === undefined) missing.push(model);
    } catch {
      // 引けなかっただけで「無い」とは言えない。黒のまま
    }
  }
  return missing.length > 0 ? { ok: true, modelMissing: missing } : { ok: true };
}

/** いま使われているプロバイダと、それぞれに割り当てられたモデル */
function providersInUse(
  registry: AIRegistry
): Map<string, { provider: AIProvider; models: Set<string> }> {
  const inUse = new Map<string, { provider: AIProvider; models: Set<string> }>();
  for (const feature of [...ASSIGNABLE_FEATURES, "default"] as const) {
    const resolved = registry.resolve(feature);
    if (!resolved) continue;
    const entry = inUse.get(resolved.provider.id) ?? {
      provider: resolved.provider,
      models: new Set<string>(),
    };
    entry.models.add(resolved.model);
    inUse.set(resolved.provider.id, entry);
  }
  return inUse;
}

/**
 * いま使われているプロバイダを確かめる。
 *
 * **手元の AI の宛先が PC の外で、まだ［送る］と答えていなければ確かめない**
 * （設計書6.78の17。作者が頼んでいないのに外のホストへ要求を出さない）。
 * そのプロバイダは未確かめのまま＝黒。
 *
 * @param force 間あけ（5分）を無視する
 * @param only 確かめるプロバイダを絞る
 */
export async function checkProvidersInUse(
  registry: AIRegistry,
  force: boolean,
  only?: ReadonlySet<string>
): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  for (const [id, { provider, models }] of providersInUse(registry)) {
    if (only && !only.has(id)) continue;
    if (!localAiDestinationKnownSafe(id)) continue;
    tasks.push(
      registry.reachability.check(
        id,
        () => probeWithLog(provider, [...models], registry),
        force
      )
    );
  }
  await Promise.all(tasks);
}

/**
 * 確かめて、灰色へ変わったときだけログへ残す（エラーの本文を捨てない。実装ルール5）。
 * 毎回書くと、窓に戻るたびに同じ行が並ぶ。
 */
async function probeWithLog(
  provider: AIProvider,
  models: string[],
  registry: AIRegistry
): Promise<AiProbeOutcome> {
  const before = registry.reachability.outcomeOf(provider.id);
  const outcome = await probeProvider(
    {
      id: provider.id,
      getModel: provider.getModel?.bind(provider),
      testConnection: async () => {
        const result = await provider.testConnection();
        if (!result.ok && (before === undefined || before.ok)) {
          logStep(
            `AIの届き具合：${provider.displayName} に届きませんでした` +
              `（種別：${result.kind ?? (result.notConfigured ? "未設定" : "不明")}）\n${result.message}`
          );
        }
        return result;
      },
    },
    models
  );
  if (outcome.ok && outcome.modelMissing && !(before?.ok && before.modelMissing)) {
    logStep(
      `AIの届き具合：${provider.displayName} に、選んだモデルが見つかりません（${outcome.modelMissing.join("、")}）`
    );
  }
  return outcome;
}

/** 知らせの文に差し込む機能の名前 */
function featureSubject(feature: AssignableFeature | "default"): string {
  return feature === "default" ? "この操作" : ASSIGNABLE_FEATURE_LABELS[feature];
}

/**
 * 灰色の機能を押したときの関所（灰色の項目・コマンドパレット・AI機能の入口）。
 *
 * - **灰色でなければ何もせず通す**（黒のたびに確かめると、全部の AI の操作に
 *   往復が1本増える。届かないと知らずに押した回は、今までどおり実行前の確認が拾う）
 * - 灰色なら、**その場でもう一度確かめる**（5分の間あけは無視）。届けばそのまま始める
 * - 届かなければ、理由の知らせとボタン（［AIの設定］・［再試行］・［Ollamaを起動］）
 *
 * @param subject 知らせの文の頭（「誤字脱字検知」など）。省けば機能の名前
 * @returns 先へ進んでよければ true
 */
export async function passAiGate(
  registry: AIRegistry,
  features: readonly (AssignableFeature | "default")[],
  subject?: string
): Promise<boolean> {
  if (features.length === 0) return true;
  const reasonsNow = (): (AiGrayReason | undefined)[] =>
    features.map((feature) => registry.grayReasonOf(feature));
  if (reasonsNow().some((reason) => reason === undefined)) return true;

  const recheck = async (): Promise<boolean> => {
    const ids = new Set<string>();
    for (const feature of features) {
      const resolved = registry.resolve(feature);
      if (resolved) ids.add(resolved.provider.id);
    }
    if (ids.size > 0) {
      await withProgress("AIに届くか確かめています…", () =>
        checkProvidersInUse(registry, true, ids)
      );
    }
    return reasonsNow().some((reason) => reason === undefined);
  };

  let settingsOpened = false;
  for (;;) {
    if (await recheck()) return true;
    // **設定の窓から戻ってもだめなら、同じ知らせを重ねない**（作者が閉じた窓を
    // もう一度出し続けることになる）。押し直せば、また確かめる
    if (settingsOpened) return false;

    const feature = features[0];
    const reason = registry.grayReasonOf(feature) ?? "unreachable";
    const resolved = registry.resolve(feature);
    /*
      **校正のまとめ実行の段なら、知らせを出さずにまとめ実行へ理由を渡す**
      （設計書6.120.7。作者の頼み 2026-12-06）。1.10.0 ではここの知らせを
      まとめ実行が札を持ったまま待ち、閉じれば「走り切った」扱いになって、
      誤字脱字が動いたように読めた。理由は終わりのまとめに並ぶ
    */
    const quiet = quietAiSinkFor({ feature });
    if (quiet) {
      logStep(
        `AIの届き具合：校正のまとめ実行・支援機能全工程実行の段で ${subject ?? featureSubject(feature)} を止めました` +
          `（種別：${reason}${resolved ? `、${resolved.provider.displayName}` : ""}）`
      );
      quiet({ reason, aiName: resolved?.provider.displayName, during: false });
      return false;
    }
    const startLabel =
      reason === "unreachable" && resolved
        ? await localStartLabel(resolved.provider.id)
        : undefined;
    const answer = await vscode.window.showWarningMessage(
      aiUnavailableMessage(
        subject ?? featureSubject(feature),
        resolved?.provider.displayName,
        reason
      ),
      ...aiUnavailableButtons(reason, startLabel)
    );
    if (answer !== undefined && answer === startLabel) {
      if (startLabel === "Ollamaを起動") await startOllamaWithProgress();
      else await startLmStudioWithProgress();
      continue;
    }
    if (answer === AI_RETRY_BUTTON) continue;
    if (answer === AI_SETTINGS_BUTTON) {
      await runSetupWizard(registry);
      settingsOpened = true;
      continue;
    }
    return false;
  }
}

/** コマンドの関所（`extension.ts` の命令の包みが、本体より先に呼ぶ） */
export async function passAiCommandGate(
  registry: AIRegistry,
  command: string,
  label?: string
): Promise<boolean> {
  const features = AI_COMMAND_FEATURES[command];
  if (!features) return true;
  // AI を使わない段も選べる項目は止めない（`core/aiReachability.ts` の AI_OPTIONAL_COMMANDS）
  if (AI_OPTIONAL_COMMANDS.has(command)) return true;
  if (AI_OPENS_PANEL_COMMANDS.has(command)) {
    /*
      **画面を開く項目は止めない**。相談の画面は過去の相談を読む・画面で指す案内を
      見る、ターゲット読者はシートを書く、と AI が無くても使える。止めると AI の無い
      作者がその画面を開けなくなる。確かめ直しだけ裏で済ませて灰色を新しくし、
      AI に届かないことは送るときに画面が知らせる（今の道）
    */
    void checkProvidersInUse(registry, true).catch(() => undefined);
    return true;
  }
  return passAiGate(registry, features, label);
}

/** 灰色の顔ぶれ（変わったときだけ描き直すための署名） */
function graySignature(registry: AIRegistry): string {
  return Object.keys(AI_COMMAND_FEATURES)
    .map(
      (command) =>
        `${command}=${aiGrayReasonForCommand(command, (feature) => registry.grayReasonOf(feature)) ?? ""}`
    )
    .join("\n");
}

/** 起動のあと、最初に確かめるまでの間（起動の混んだ時間を避ける） */
const STARTUP_DELAY_MS = 3000;

/**
 * 見張りを始める。
 *
 * @param redraw 灰色の顔ぶれが変わったときに呼ぶ（詳細メニュー・簡単ステップメニュー・
 *   原稿エディターの描き直し）
 */
export function startAiReachabilityWatch(
  context: Pick<vscode.ExtensionContext, "secrets">,
  registry: AIRegistry,
  redraw: () => void
): vscode.Disposable {
  // 画面が同期で引く口（`core/aiReachability.ts`）へ、判定を置く
  setAiGrayResolver((feature) => registry.grayReasonOf(feature));

  let signature = graySignature(registry);
  /*
    **口を置いたら1回描き直す。** 先に描かれたメニュー・先に動き出した原稿エディター
    （起動時に戻った面）は、口の無いあいだの「何も灰色にしない」を見ている。AI が
    割り当てられていなければ確かめるものが無く覚えも変わらないので、ここで描かないと
    「AI未設定」の灰色が出ないまま残る
  */
  redraw();
  const redrawIfChanged = (): void => {
    const next = graySignature(registry);
    if (next === signature) return;
    signature = next;
    redraw();
  };
  const run = (force: boolean, only?: ReadonlySet<string>): void => {
    void checkProvidersInUse(registry, force, only).catch((error: unknown) => {
      // 確かめの失敗で拡張機能を止めない。記録だけ残す
      logStep(
        `AIの届き具合を確かめられませんでした：${error instanceof Error ? error.message : String(error)}`
      );
    });
  };

  const disposables: vscode.Disposable[] = [];
  const offStore = registry.reachability.onDidChange(redrawIfChanged);
  disposables.push({ dispose: offStore });

  const startup = setTimeout(() => run(false), STARTUP_DELAY_MS);
  disposables.push({ dispose: () => clearTimeout(startup) });

  disposables.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) run(false);
    }),
    // AI の選び直し・機能ごとの割り当ての変更。割り当てが無くなった機能は確かめずに
    // 灰色になるので、先に描き直す
    registry.onDidChangeSelection(() => {
      redrawIfChanged();
      run(true);
    }),
    // 接続先・待ち時間など、そのプロバイダの設定を変えたとき
    vscode.workspace.onDidChangeConfiguration((event) => {
      const changed = new Set<string>();
      for (const id of providersInUse(registry).keys()) {
        if (event.affectsConfiguration(`novelai.${id}`)) changed.add(id);
      }
      if (changed.size > 0) run(true, changed);
    }),
    // 鍵の登録し直し（鍵は設定でなく secrets にある）
    context.secrets.onDidChange(() => run(true))
  );

  // VS Code 経由の AI は、サインインや鍵の追加で顔ぶれが変わる。`vscode.lm` に触るのは
  // 接続先のファイルだけの決まりなので、接続先が受けた知らせを借りる
  const lmProvider = registry.getProvider("vscode-lm");
  if (lmProvider instanceof VsCodeLmProvider) {
    disposables.push(
      lmProvider.onDidChangeModels(() => run(true, new Set(["vscode-lm"])))
    );
  }

  return {
    dispose: () => {
      setAiGrayResolver(undefined);
      for (const disposable of disposables) disposable.dispose();
    },
  };
}
