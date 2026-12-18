import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import {
  AIProvider,
  ApiKeyProvider,
  ModelInfo,
  ProviderId,
  isApiKeyProvider,
} from "./types";
import { MeteredProvider } from "./meteredProvider";
import { OllamaProvider } from "./ollamaProvider";
import { ClaudeProvider } from "./claudeProvider";
import { VsCodeLmProvider } from "./vscodeLmProvider";
import { OpenAIProvider } from "./openaiProvider";
import { SakuraProvider } from "./sakuraProvider";
import { LmStudioProvider } from "./lmstudioProvider";
import { StrataProvider, bindStrataKeyStore } from "./strataProvider";
import { bindStrataLogSource, desktopStrataLogSource } from "./strataPortRecovery";
import { GeminiProvider } from "./geminiProvider";
import { withProgress } from "../views/progress";
import { probeGeneration } from "./generationProbe";
import { isKeyRejectionKind, retryAfterKeyRejection } from "./optionalApiKey";
import { logFailure, logStep, showLog } from "../core/logger";
import { askText, cancelItem } from "../views/dialogs";
import { canRunProcesses } from "../core/runtime";
import { isLocalProviderId } from "../core/localProviders";
import { allModelTuning, modelTuningKey } from "../core/modelTuning";
import { modelPickDetail } from "../core/tuningStats";
import {
  machineMemoryNoteFor,
  withMemoryNote,
  type MachineMemory,
} from "../core/modelMemoryFit";
import { EXPERTS_BADGE } from "../core/modelExperts";
import { notifyDone } from "../views/notify";
import { manualModelEntryPrompt } from "./hiddenModels";
import { verifiedState } from "../core/verifiedMemento";
import { imageSupportFor, type ImageSupport } from "./imageInput";
import {
  AI_SETTINGS_BUTTON,
  AiReachabilityStore,
  aiGrayReasonFor,
  aiUnavailableMessage,
  type AiGrayReason,
} from "../core/aiReachability";
import {
  ASSIGNABLE_FEATURE_LABELS,
  decideFeatureAI,
  withAssignment,
  withoutAssignment,
  type AssignableFeature,
  type FeatureAssignment as CoreFeatureAssignment,
  type FeatureAssignments as CoreFeatureAssignments,
} from "../core/featureAssignment";

/**
 * モデルの行の説明へ、写真を読めるかを添える（設計書6.117.4）。
 * 写真を求めない選び方（`support` が undefined）では元の説明のまま。
 */
export function imageNoteFor(
  support: ImageSupport | undefined,
  detail: string | undefined
): string | undefined {
  if (!support || support.kind === "yes") return detail;
  const note =
    support.kind === "no"
      ? `$(circle-slash) 写真を送れません：${support.reason}`
      : `$(question) ${support.note}`;
  return detail ? `${note}　${detail}` : note;
}

const KEY_PROVIDER = "novelai.ai.provider";
const KEY_MODEL = "novelai.ai.model";
/**
 * 機能ごとのAI割当（設計書6.28.7の1）。
 *
 * **`globalState` に置く**（いまのAI選択と同じ場所）。設定同期に乗せると、
 * Ollamaの入っていない端末へ「抽出はOllamaで」という割当が流れ込み、
 * その端末では必ず失敗する。
 */
const KEY_FEATURE_ASSIGNMENTS = "novelai.ai.featureAssignments";

/*
  割り当てられる機能・表示名・並び順と、割当の決め方は `core/featureAssignment.ts`
  （モバイル版と同じものを使うため、vscode に頼らない部品へ切り出した。2026-11-16）。
  ここからも同じ名前で読めるようにしておく（呼ぶ側を書き換えない）。
*/
export {
  ASSIGNABLE_FEATURE_LABELS,
  ASSIGNABLE_FEATURES,
  type AssignableFeature,
} from "../core/featureAssignment";

export type FeatureAssignment = CoreFeatureAssignment<ProviderId>;
export type FeatureAssignments = CoreFeatureAssignments<ProviderId>;

/**
 * 実行環境で選べないプロバイダを外す。
 *
 * **`AIRegistry.listProviders` から切り出した。** `canRunProcesses()` は
 * 実際のNode/ブラウザの違いでしか変わらないので、単体テストからは
 * どちらか一方（常にNode側）しか確かめられない。フィルタの中身だけを
 * 純粋な関数にして、両方の分岐をテストできるようにする。
 */
/**
 * 手元のPCで動くもの。**ブラウザ版では選ばせない。**
 *
 * `localhost` はブラウザからは（vscode.dev が動いているMicrosoftのサーバ
 * から見て）作者のPCではないので、選んでも必ず「接続できません」になる。
 * **一覧は `core/localProviders.ts` の1つだけ**（写しを持たない）。
 */
export function filterProvidersForRuntime(
  providers: AIProvider[],
  canRun: boolean
): AIProvider[] {
  return canRun ? providers : providers.filter((p) => !isLocalProviderId(p.id));
}

/**
 * 使用するプロバイダとモデルを解決する。
 *
 * 設計方針として「1つだけ使う」を標準ケースとしており、
 * 既定では全機能が同じプロバイダ・モデルを使う。
 */
export class AIRegistry {
  private readonly providers = new Map<ProviderId, AIProvider>();
  /** 送信量を記録する包み。プロバイダごとに1つだけ作る */
  private readonly metered = new Map<ProviderId, AIProvider>();

  /**
   * 選択（プロバイダ・モデル）が変わったことを知らせる。
   *
   * 選択は `globalState` にあり、**変えても VS Code からは何の合図も出ない。**
   * そのため、開きっぱなしの相談パネルはエンジン表示を更新するきっかけが
   * 無く、切り替え前の名前を出し続けていた（0.22.15で判明。実際に送る側は
   * 毎回 `resolve()` し直すので、古かったのは表示だけ）。
   */
  private readonly selectionEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeSelection: vscode.Event<void> =
    this.selectionEmitter.event;

  /**
   * プロバイダごとに「届くか」を確かめた覚え（設計書6.120）。確かめるのは見張り
   * （`features/aiReachabilityWatch.ts`）で、ここは置き場所だけを持つ——画面の判定と
   * AI機能の入口（`ensureConfigured`）が同じ覚えを見るため。
   */
  readonly reachability = new AiReachabilityStore();

  /**
   * 灰色の機能を通すかの関所（見張りが置く）。置かれていなければ素通り
   * （試験・見張りの動く前）。`ai` から `features` を引かないための差し込み口
   */
  private reachGate?: (feature: AssignableFeature | "default") => Promise<boolean>;

  setReachabilityGate(
    gate: ((feature: AssignableFeature | "default") => Promise<boolean>) | undefined
  ): void {
    this.reachGate = gate;
  }

  /** AI機能の入口が通る関所。灰色でなければすぐ通る */
  passReachabilityGate(feature: AssignableFeature | "default"): Promise<boolean> {
    return this.reachGate ? this.reachGate(feature) : Promise.resolve(true);
  }

  /**
   * その機能を灰色にする理由（設計書6.120）。**まだ確かめていなければ undefined（黒）。**
   * 判定の表は `core/aiReachability.ts` の `aiGrayReasonFor`。
   */
  grayReasonOf(feature: AssignableFeature | "default"): AiGrayReason | undefined {
    const resolved = this.resolve(feature);
    return aiGrayReasonFor(
      resolved,
      resolved ? this.reachability.outcomeOf(resolved.provider.id) : undefined
    );
  }

  constructor(private readonly context: vscode.ExtensionContext) {
    /*
      Strata の鍵（任意。2026-12-18）は、ほかのAIの鍵と同じ秘密の保管庫に置く。
      プロバイダのほか、ほかの手元AIの確かめと［パソコンの登録］も読むので、
      保管庫はプロバイダへ渡さず、Strata の部品へ繋いでおく（`bindStrataKeyStore`）
    */
    bindStrataKeyStore(context.secrets);
    /*
      Strata の港が変わったときに今の口を探す、起動の記録の読み手（2026-12-18）。
      ここで繋ぐのは、試験が作者の本物の記録を読んで設定を書き換えないため（繋がなければ探さない）。
      読み手は Node の道なので、ブラウザ版では読まずに「見つからない」を返す
    */
    bindStrataLogSource(desktopStrataLogSource);
    // 並び順はそのまま選択画面に出る。無料で始められるものを先頭に置く
    for (const provider of [
      new OllamaProvider(),
      new LmStudioProvider(),
      // 手元のAIの3つ目（2026-12-17）。手元のものを先にまとめて並べる
      new StrataProvider(),
      new GeminiProvider(context),
      new OpenAIProvider(context),
      new SakuraProvider(context),
      new ClaudeProvider(context),
      /*
        **VS Code 経由**（作者の指示、2026-09-16）。この製品は鍵を持たず、
        VS Code 側に繋いであるAIを借りる（設計書6.87.11）。**末尾に置く**
        ——使えるかどうかが作者の VS Code の状態次第なので、
        まず確実に使えるものを上に並べる。
      */
      new VsCodeLmProvider(),
    ] as AIProvider[]) {
      this.providers.set(provider.id, provider);
    }
  }

  /**
   * 選択肢に出すプロバイダ。
   *
   * **Ollamaはブラウザ版では出さない**（作者の指示、2026-08-21）。
   * `localhost` はブラウザからは（vscode.devが動いているMicrosoftのサーバ
   * から見て）作者のPCではないので、選んでも必ず「接続できません」に
   * なる。選ばせておいて毎回同じ理由で失敗させるより、はじめから
   * 選べないほうが分かりやすい。
   */
  listProviders(): AIProvider[] {
    return filterProvidersForRuntime(
      [...this.providers.values()],
      canRunProcesses()
    ).filter((provider) => !this.hiddenProviders.has(provider.id));
  }

  /**
   * このエディターで口が働かないと分かったプロバイダ（設計書5.9）。
   *
   * **選択肢から外すだけ**で、選んであるものは切り替えない（`resolve()` は
   * 見ない）。誤って隠したときに、作者の選んだAIが黙って変わらないように
   */
  private readonly hiddenProviders = new Set<ProviderId>();

  /** 選択肢から外す・戻す（`core/lmAvailability.ts` の門番が呼ぶ） */
  setProviderHidden(id: ProviderId, hidden: boolean): void {
    if (hidden) this.hiddenProviders.add(id);
    else this.hiddenProviders.delete(id);
  }

  getProvider(id: ProviderId): AIProvider | undefined {
    return this.providers.get(id);
  }

  /** 現在選択されているプロバイダID */
  get selectedProviderId(): ProviderId | undefined {
    return this.context.globalState.get<ProviderId>(KEY_PROVIDER);
  }

  /** 現在選択されているモデル */
  get selectedModel(): string | undefined {
    return this.context.globalState.get<string>(KEY_MODEL);
  }

  async select(providerId: ProviderId, model: string): Promise<void> {
    await this.writeSelection(providerId, model);
  }

  async clear(): Promise<void> {
    await this.writeSelection(undefined, undefined);
  }

  /**
   * 既定のAIとモデルを書く**唯一の口**（設計書5.7.8）。
   *
   * **書いたら読み返して確かめる**（`verifiedState`）。globalState は先に書いた
   * 別の鍵の送り返しで手元が丸ごと差し替わることがあり、確かめないと
   * 作者の選んだAIが黙って初期へ戻る（0.97.4。登録簿と同じ形）。
   */
  private async writeSelection(
    providerId: ProviderId | undefined,
    model: string | undefined
  ): Promise<void> {
    const state = verifiedState(this.context.globalState);
    await state.update(KEY_PROVIDER, providerId);
    await state.update(KEY_MODEL, model);
    this.selectionEmitter.fire();
  }

  /** 機能ごとの割当。**キーが無い機能は既定のAIを使う** */
  assignments(): FeatureAssignments {
    return (
      this.context.globalState.get<FeatureAssignments>(
        KEY_FEATURE_ASSIGNMENTS
      ) ?? {}
    );
  }

  async assign(
    feature: AssignableFeature,
    providerId: ProviderId,
    model: string
  ): Promise<void> {
    await this.patchAssignments((current) =>
      withAssignment(current, feature, providerId, model)
    );
  }

  async unassign(feature: AssignableFeature): Promise<void> {
    await this.patchAssignments((current) =>
      withoutAssignment(current, feature)
    );
  }

  /**
   * 機能ごとの割り当てを書く**唯一の口**。
   *
   * **その機能の分だけを当てる**（`patch`）。丸ごと書き戻すと、別の窓が
   * 同じころに割り当てた別の機能を古い写しで消す。書いたら読み返して確かめる
   * のは既定のAIと同じ理由（0.97.4）。
   */
  private async patchAssignments(
    change: (current: FeatureAssignments) => FeatureAssignments
  ): Promise<void> {
    await verifiedState(this.context.globalState).patch<FeatureAssignments>(
      KEY_FEATURE_ASSIGNMENTS,
      {},
      (current) => change(current ?? {})
    );
    // 開きっぱなしのパネルのエンジン表示を追従させる（選択の変更と同じ扱い）
    this.selectionEmitter.fire();
  }

  /**
   * その機能で使うプロバイダとモデルを解決する。未設定なら undefined。
   *
   * **引数は必須にしてある。** 既定値を持たせると、渡し忘れた場所が
   * 黙って既定のAIで動く。とくに `resolveModelInfo` の渡し忘れは、
   * 既定モデルのコンテキスト長で本文を切って割当先へ送ることになり、
   * 入力が黙って切り捨てられる（この作品でいちばん怖い形）。
   *
   * `"default"` は「どの機能でもない場所」用——版の表示・接続の確認など、
   * いま何を選んでいるかを見せるだけの所で使う。
   *
   * **返すのは送信量を記録する包み**（`MeteredProvider`）である。
   * AI機能はすべてここからプロバイダを受け取るので、包みを1つ挟むだけで
   * 10か所ある呼び出しを1行も変えずに記録できる。
   *
   * **有料の確認はここでは出さない。** 実行前の確認（設計書7.1.1）が
   * プロバイダ名・モデル名つきで必ず出るので、割当で有料AIへ回った場合も
   * そこで作者の目に入る。`resolve()` は画面の更新のたびに呼ばれるため、
   * ここでモーダルを出すと相談パネルを開いただけで確認が飛ぶ。
   */
  resolve(
    feature: AssignableFeature | "default"
  ): { provider: AIProvider; model: string } | undefined {
    // 決め方は `core/featureAssignment.ts`（割当が使えなければ既定へ落とす。**止めない**）
    const decided = decideFeatureAI(
      feature,
      this.assignments(),
      { provider: this.selectedProviderId, model: this.selectedModel },
      (id) => {
        const provider = this.providers.get(id);
        return provider !== undefined && this.isUsableHere(provider);
      }
    );
    if (decided.fellBackFrom && feature !== "default") {
      this.noteFallback(feature, decided.fellBackFrom);
    }
    if (!decided.choice) return undefined;
    const provider = this.providers.get(decided.choice.provider);
    if (!provider) return undefined;
    return { provider: this.meter(provider), model: decided.choice.model };
  }

  /**
   * 割当を通さず、**名指しのプロバイダとモデル**を解決する（A3④、2026-09-23）。
   *
   * 使うのは「この大きいモデルの速さを一度測ってみますか」だけ——割当を
   * 変える前に測りたいので、`resolve(feature)` は使えない。測るまえに割当を
   * 変えると、遅すぎて使えないと分かったときに作者が戻す手間を負う。
   *
   * **返すのは `resolve` と同じ記録の包み**（速さは包みが台帳へ書く）。
   * この環境で使えないプロバイダなら undefined。
   */
  resolveExact(
    providerId: ProviderId,
    model: string
  ): { provider: AIProvider; model: string } | undefined {
    const provider = this.providers.get(providerId);
    if (!provider || !this.isUsableHere(provider)) return undefined;
    return { provider: this.meter(provider), model };
  }

  /** 名指しのモデルの詳細（`resolveExact` と対で使う） */
  async modelInfoFor(
    providerId: ProviderId,
    model: string
  ): Promise<ModelInfo | undefined> {
    const resolved = this.resolveExact(providerId, model);
    if (!resolved) return undefined;
    const p = resolved.provider;
    if (p.getModel) return p.getModel(model);
    const all = await p.listModels();
    return all.find((m) => m.id === model);
  }

  /** この実行環境で選べるプロバイダか（ブラウザ版では手元のAIが使えない） */
  private isUsableHere(provider: AIProvider): boolean {
    return (
      filterProvidersForRuntime([provider], canRunProcesses()).length > 0
    );
  }

  /**
   * 既定へ落としたことをログに残す。
   *
   * **同じ組み合わせは一度だけ書く。** `resolve()` は画面の更新のたびに
   * 呼ばれるので、毎回書くとログが同じ行で埋まって他が読めなくなる。
   * 割り当て直せばキーが変わるので、そのときは改めて記録される。
   */
  private readonly loggedFallbacks = new Set<string>();

  private noteFallback(
    feature: AssignableFeature,
    providerId: ProviderId
  ): void {
    const key = `${feature}:${providerId}`;
    if (this.loggedFallbacks.has(key)) return;
    this.loggedFallbacks.add(key);
    const name = this.providers.get(providerId)?.displayName ?? providerId;
    logStep(
      `${ASSIGNABLE_FEATURE_LABELS[feature]}: ` +
        `割当のAI（${name}）が使えないため、既定のAIで実行します`
    );
  }

  /**
   * 送信量を記録できる形にして返す。
   *
   * **同じプロバイダには同じ包みを返す。** `resolve()` は画面の更新の
   * たびに呼ばれるので、毎回作ると同じプロバイダが別物として増えていく。
   */
  private meter(provider: AIProvider): AIProvider {
    const existing = this.metered.get(provider.id);
    if (existing) return existing;
    const wrapped = new MeteredProvider(provider);
    this.metered.set(provider.id, wrapped);
    return wrapped;
  }

  /**
   * その機能で使うモデルの詳細（コンテキスト長など）を取得する。
   *
   * **機能キーを必ず渡すこと。** ここだけ渡し忘れると、既定モデルの
   * コンテキスト長でチャンクを切って割当先のモデルへ送ることになり、
   * 入力が黙って切り捨てられる（設計書6.28.7）。
   */
  async resolveModelInfo(
    feature: AssignableFeature | "default"
  ): Promise<ModelInfo | undefined> {
    const resolved = this.resolve(feature);
    if (!resolved) return undefined;
    const p = resolved.provider;
    // 個別取得できるプロバイダは一覧を引かずに済ませる（呼び出し回数の節約）
    if (p.getModel) return p.getModel(resolved.model);
    const all = await p.listModels();
    return all.find((m) => m.id === resolved.model);
  }
}

/**
 * 選ぶ窓で比べる、この機械のメモリ（設計書6.76.4）。**読めなければ undefined**
 * （注意を出さないだけで、選ぶ窓は止めない）。
 *
 * - **Ollama がこの機械で動くときだけ読む。** 別のパソコンの Ollama なら、
 *   この機械のメモリは関係が無い
 * - **LM Studio は見ない。** `/api/v0/models` に大きさの欄が無い（0.4.21 の実測）
 * - ブラウザ版では読まない（`node:os` と `nvidia-smi` が要る。動的 import は確かめてから）
 */
async function machineMemoryForPick(
  providerId: ProviderId
): Promise<MachineMemory | undefined> {
  if (providerId !== "ollama" || !canRunProcesses()) return undefined;
  try {
    const { isLocalEndpoint } = await import("./ollamaLauncher.js");
    const endpoint = vscode.workspace
      .getConfiguration("novelai")
      .get<string>("ollama.endpoint", "http://localhost:11434");
    if (!isLocalEndpoint(endpoint)) return undefined;
    const { readMachineMemory } = await import("../core/machineMemoryNode.js");
    return await readMachineMemory();
  } catch (error) {
    logFailure("機械のメモリの読み取り（モデルを選ぶ窓）", {
      詳細: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/** プロバイダとモデルが決まったときの結果 */
export interface ProviderAndModelPick {
  providerId: ProviderId;
  /**
   * 素のプロバイダ（送信量を記録する包みではない）。
   * 通知の名前と有料判定に使う
   */
  provider: AIProvider;
  /** 選ばれたモデルの詳細。`id` が実際に保存する値 */
  model: ModelInfo;
}

/**
 * AI の選び方の窓（プロバイダ・鍵・モデルを選ぶ窓）が開いているあいだの数。
 *
 * **鍵は窓の途中で保存される**（鍵を入れたあとにモデルを選ぶ窓が続く）。鍵の変化を
 * 合図に別の窓を出すと、選んでいる最中の窓が閉じる。鍵の変化に応じて訊くもの
 * （校正のまとめ実行の走らせ直し。設計書6.120.7）は、窓が閉じてから出す
 */
let aiSetupDepth = 0;
const afterAiSetup: (() => void)[] = [];

/** AI の選び方の窓が閉じていればすぐ、開いていれば閉じたあとに呼ぶ */
export function whenAiSetupClosed(run: () => void): void {
  if (aiSetupDepth === 0) run();
  else afterAiSetup.push(run);
}

/**
 * プロバイダを選び、鍵を入れ、接続を確かめ、モデルを選び、
 * 実際に1回生成できるところまでを確かめる。
 *
 * **AI設定のウィザードから切り出した**（設計書7.1）。機能ごとの割当でも
 * 同じ手順が要るので、2つ目の実装を書かない。書くと、片方だけ直された
 * ときに「AI設定では通るのに割当では通らない」が起きる。
 *
 * ここでは**保存しない。** 何に使うか（既定にするのか、ある機能へ
 * 割り当てるのか）は呼び出し側が決める。
 */
export async function pickProviderAndModel(
  registry: AIRegistry,
  options: Parameters<typeof pickProviderAndModelInWindow>[1] = {}
): Promise<ProviderAndModelPick | undefined> {
  aiSetupDepth++;
  try {
    return await pickProviderAndModelInWindow(registry, options);
  } finally {
    aiSetupDepth--;
    if (aiSetupDepth === 0) {
      for (const run of afterAiSetup.splice(0)) run();
    }
  }
}

async function pickProviderAndModelInWindow(
  registry: AIRegistry,
  options: {
    /**
     * `"image"` なら、写真を読めないプロバイダ・モデルの行に理由を添え、
     * 選んだら理由を出して戻る（写真の書き起こし。設計書6.117.4）。
     * **選ぶ手順を2つ書かないために、ここへ引数で足す**（二重実装すると
     * 鍵・接続・生成の確かめの片方だけが直る）
     */
    requires?: "image";
  } = {}
): Promise<ProviderAndModelPick | undefined> {
  const providers = registry.listProviders();
  const needsImage = options.requires === "image";

  const providerDescriptions: Partial<Record<ProviderId, string>> = {
    ollama: "無料・オフライン可。ローカル実行",
    lmstudio: "無料・オフライン可。ローカル実行",
    strata: "無料・オフライン可。ローカル実行",
    gemini: "無料枠あり。超えると課金される",
    openai: "実行するたびに課金される",
    sakura: "国内のサービス。無料枠あり。超えると課金される",
    claude: "高精度。実行ごとの課金（Max・Teamは毎月のクレジット内）",
    /*
      **鍵はこの製品が持たない**（設計書6.87.11）。VS Code へ繋いである
      AI（Copilot にサインイン、または VS Code 側へ入れた各社の鍵）を借りる。
      **枠は契約次第**なので、無料とも課金とも言い切らない。
    */
    "vscode-lm": "VS Code に繋いであるAIを借りる。枠は契約による",
  };

  const providerPick = await showQuickPickKeepingFocus(
    [
      ...providers.map((p) => {
        const support = needsImage ? imageSupportFor(p.id) : undefined;
        return {
          label: p.displayName,
          description: providerDescriptions[p.id],
          // 写真を読めないものも消さずに並べ、理由を添える（設計書5.8の「消さずに理由を出す」）
          detail:
            support?.kind === "no" ? `$(circle-slash) 写真を送れません：${support.reason}` : undefined,
          providerId: p.id,
        };
      }),
      // **取りやめる道を画面に出す。** Escでも閉じられるが、
      // それを知らない人には出口が無いように見える（作者の指摘、2026-08-21）
      cancelItem(),
    ],
    {
      title: "使用するAIを選んでください（1つで構いません）",
      ignoreFocusOut: true,
    }
  );
  if (!providerPick || !("providerId" in providerPick)) return undefined;

  const provider = registry.getProvider(providerPick.providerId)!;

  if (needsImage) {
    const support = imageSupportFor(provider.id);
    if (support.kind === "no") {
      void vscode.window.showWarningMessage(
        `${provider.displayName} は写真の書き起こしに使えません。${support.reason}`
      );
      return undefined;
    }
  }

  // APIキーが要るプロバイダは、接続テストの前に入力してもらう。
  // **鍵が任意のもの（Strata）は、入れてあるときだけ「使う・入れ直す・削除」を訊く**
  // （入れていなければ訊かずに進み、断られたときに訊く。下の `retryWithOptionalKey`）
  if (isApiKeyProvider(provider)) {
    const ok = provider.optionalApiKey
      ? await reviewOptionalApiKey(provider)
      : await ensureApiKey(provider);
    if (!ok) return undefined;
  }

  // 接続テスト。鍵が任意のものは、鍵で断られたら訊いて1回だけ試し直す
  const testOnce = () =>
    withProgress("接続を確認しています…", () => provider.testConnection());
  const test = await retryWithOptionalKey(provider, await testOnce(), {
    rejectedByKey: (result) => !result.ok && isKeyRejectionKind(result.kind),
    attempt: testOnce,
  });

  if (!test.ok) {
    // **Ollamaだけは、入っていない・起動していないことがある。**
    // 「設定を開く」と言われても、まだ何も入れていない人は何もできない。
    // 何が要るのかを一覧で見せる道へ案内する（作者の指示、2026-08-19）。
    //
    // クラウドのAIは鍵の入力で先に躓くので、ここへは来ない
    if (providerPick.providerId === "ollama") {
      const action = await vscode.window.showWarningMessage(
        "Ollamaにつながりませんでした。",
        {
          modal: true,
          detail:
            test.message +
            "\n\nOllamaは、お使いのパソコンの中でAIを動かす土台です。" +
            "無料で、原稿を外へ送りません。\n" +
            "まだ入れていない場合は、何がどれだけ要るのかを一覧でお見せします。",
        },
        "セットアップを始める"
      );
      if (action === "セットアップを始める") {
        // コマンド経由で呼ぶ。直接 import すると読み込みが循環する
        await vscode.commands.executeCommand("novelai.setupOllama");
      }
      return undefined;
    }

    /*
      **VS Code 経由は、開くべき設定がこの製品の側に無い**（設計書6.87.11）。
      鍵もサインインも VS Code が持っているので、`novelai.vscode-lm` を
      開いても空の画面が出るだけである。**繋ぎ方を案内する**。
    */
    if (providerPick.providerId === "vscode-lm") {
      const action = await vscode.window.showWarningMessage(
        "VS Code に繋がっているAIが見つかりませんでした。",
        {
          modal: true,
          detail:
            test.message +
            "\n\nこの接続先は、VS Code 側に繋いであるAIを借ります。" +
            "GitHub Copilot にサインインするか、VS Code の設定で各社の鍵を入れると使えるようになります。\n" +
            "手元のAI（Ollama）なら、繋ぐ先を用意しなくても無料で使えます。",
        },
        "Copilot にサインインする",
        "VS Code の設定を開く"
      );
      if (action === "Copilot にサインインする") {
        // **押せる先を示す。** 「サインインしてください」だけでは、
        // どこを押せばよいのか分からない
        await vscode.commands.executeCommand("workbench.action.chat.open");
      } else if (action === "VS Code の設定を開く") {
        await vscode.commands.executeCommand(
          "workbench.action.openSettings",
          "github.copilot.chat"
        );
      }
      return undefined;
    }

    const action = await vscode.window.showErrorMessage(
      test.message,
      "設定を開く",
      "閉じる"
    );
    if (action === "設定を開く") {
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        `novelai.${providerPick.providerId}`
      );
    }
    return undefined;
  }

  if (test.modelCount === 0) {
    vscode.window.showWarningMessage(test.message);
    return undefined;
  }

  // モデル一覧を取得。**機械のメモリは一覧と並べて読む**（選ぶ窓を待たせない。6.76.4）
  const machineMemoryLoading = machineMemoryForPick(providerPick.providerId);
  const models = await withProgress("モデル情報を取得しています…", () =>
    provider.listModels()
  );
  const machineMemory = await machineMemoryLoading;

  if (models.length === 0) {
    vscode.window.showWarningMessage("利用可能なモデルが見つかりませんでした。");
    return undefined;
  }

  const tierLabel: Record<string, string> = {
    high: "高性能",
    standard: "標準",
    light: "軽量",
  };

  /*
    **測ってある速さを、選ぶ場で見せる**（作者の要望、2026-09-06）。

    台帳はここで一度だけ読む——`modelTuning()` をモデルの数だけ呼ぶと、
    そのたびに設定を読んで解釈し直すことになる。
  */
  const tuningTable = allModelTuning();
  const manualPrompt = manualModelEntryPrompt(providerPick.providerId);

  const modelPick = await showQuickPickKeepingFocus(
    [
      ...models.map((m) => ({
        label: m.displayName,
        description: [
          m.parameterSize ?? "",
          formatModelContext(m),
          tierLabel[m.tier],
          /*
            **「大きいけれど速い型」も、文脈長と並べて出す**（作者の指示、
            2026-09-19）。実測では、VRAMに入らない17.3GBのモデルが、入る
            7.0GBのモデルの2倍速かった——大きさだけを見せていると、作者は
            「大きい＝重い」と読んで選択肢から外してしまう。

            分からないモデルでは空文字になり、`filter(Boolean)` が落とす。
            **「ふつうの型」とは書かない**（分からないのと、分かっていて
            部品を分けていないのは違う）。
          */
          m.experts ? EXPERTS_BADGE : "",
        ]
          .filter(Boolean)
          .join(" / "),
        // 小さいモデルの行に注意は添えない（作者の裁定 2026-10-10 朝、A11）。
        // 検知に向くモデルは、相談パネルで訊かれたときだけ答える（`core/chatModelNotes.ts`）
        detail: imageNoteFor(
          needsImage ? imageSupportFor(providerPick.providerId, m) : undefined,
          /*
            **機械のメモリより大きいモデルには、説明の頭に1行添える**（作者の答え
            2026-12-06「要る」。設計書6.76.4）。見込みなので止めない——選べばそのまま使う。
            モデルを勧める文にはしない（大きさの事実と、起きうることだけ）
          */
          withMemoryNote(
            machineMemoryNoteFor(m.sizeBytes, machineMemory),
            modelPickDetail(
              m.capabilities,
              tuningTable.get(modelTuningKey(providerPick.providerId, m.id)),
              m.experts
            )
          )
        ),
        model: m,
      })),
      /*
        **候補から外したモデルも、名前を打てば選べる**（作者の裁定
        2026-09-26 深夜。`hiddenModels.ts`）。外したのは「名前だけ見て選び、
        実行して初めて使えないと分かる」のを防ぐためで、作者が理由を見た
        うえで使うと決めたなら止めない。外したモデルがあるプロバイダだけに
        出す（無いところに出すと、打った名前が一覧に無いだけの誤りになる）
      */
      ...(manualPrompt && provider.getModel
        ? [
            {
              label: "$(edit) 一覧に無いモデルの名前を入れる",
              detail: "候補から外したモデルも、名前を入れれば使えます",
              manual: true as const,
            },
          ]
        : []),
      cancelItem(),
    ],
    { title: "使用するモデルを選んでください", ignoreFocusOut: true }
  );
  if (!modelPick) return undefined;
  let chosenModel: ModelInfo;
  if ("model" in modelPick) {
    chosenModel = modelPick.model;
  } else if ("manual" in modelPick && provider.getModel) {
    const name = (
      await askText({
        title: "使うモデルの名前を入れてください",
        prompt: manualPrompt,
        placeHolder: "モデルの名前（一覧に出る名前と同じ書き方）",
        validateInput: (value) =>
          value.trim().length === 0 ? "名前が空です。" : undefined,
      })
    )?.trim();
    if (!name) return undefined;
    const named = await provider.getModel(name);
    if (!named) {
      vscode.window.showWarningMessage(
        `「${name}」というモデルの情報を取れませんでした。設定は保存していません。`
      );
      return undefined;
    }
    chosenModel = named;
  } else {
    return undefined;
  }

  if (needsImage) {
    const support = imageSupportFor(providerPick.providerId, chosenModel);
    if (support.kind === "no") {
      void vscode.window.showWarningMessage(
        `${chosenModel.displayName} は写真の書き起こしに使えません。${support.reason}`
      );
      return undefined;
    }
  }

  // **生成を試す前に、LM Studioへモデルを読み込ませる。**
  // JITに任せるとLM Studio側の既定の短い文脈で載り、作者には
  // 「文脈 8k」としか見えない（作者の報告、2026-08-29）
  if (providerPick.providerId === "lmstudio") {
    // 読み込みを断られたなら、このあとの生成でも断られる。
    // 使えない組み合わせを設定に残さない
    const loaded = await prepareLmStudioModel(
      chosenModel.id,
      chosenModel.maxContextWindow,
      "AIの設定"
    );
    if (!loaded) return undefined;
  }

  // 選んだモデルで実際に生成できるか確かめる。
  // モデル一覧は残高ゼロでも返ってくるので、ここまでの確認では
  // 「使える」と言い切れない。設定を終えたあと抽出で初めて
  // 失敗すると、作者は何が悪いのか分からない。
  // **名前を打ったモデルも同じく試す**——打ち間違いはここで分かる
  // 一覧は鍵なしで読めても、生成だけ鍵を求める作りがありうるので、ここでも同じく訊き直す
  const probeOnce = () =>
    withProgress("実際に生成できるか試しています…", () =>
      probeGeneration(provider, chosenModel.id)
    );
  const probe = await retryWithOptionalKey(provider, await probeOnce(), {
    rejectedByKey: (result) => !result.ok && isKeyRejectionKind(result.error?.kind),
    attempt: probeOnce,
  });
  if (!probe.ok) {
    if (probe.error) {
      logFailure("AIの設定（生成の試行）", {
        種別: probe.error.kind,
        詳細: probe.error.detail,
        モデル: chosenModel.id,
      });
    }
    const action = await vscode.window.showErrorMessage(
      `${probe.message ?? "生成できませんでした。"}\n設定は保存していません。`,
      "ログを表示",
      "閉じる"
    );
    if (action === "ログを表示") showLog();
    return undefined;
  }

  return {
    providerId: providerPick.providerId,
    provider,
    model: chosenModel,
  };
}

/**
 * AI設定のセットアップウィザード。
 * 未設定でAI機能を呼んだ場合にもここへ誘導する。
 *
 * 選ぶところは `pickProviderAndModel` が持つ。ここは**選んだものを
 * 既定として保存する**役目だけを持つ。
 */
export async function runSetupWizard(
  registry: AIRegistry
): Promise<boolean> {
  const picked = await pickProviderAndModel(registry);
  if (!picked) return false;

  await registry.select(picked.providerId, picked.model.id);

  const provider = picked.provider;
  const m = picked.model;
  const notes: string[] = [];
  if (m.tier === "light") {
    notes.push(
      "このモデルは軽量です。矛盾検知など高度な判断が必要な機能では精度が下がる場合があります。"
    );
  }
  if (provider.isPaid) {
    notes.push(
      `以降このモデルで実行すると、実行のたびに${provider.displayName}側で利用量が加算されます。` +
        "実行前に処理量の目安を表示します。"
    );
  }

  /*
    **注意はステータスバーへ混ぜない**（作者の実機報告、2026-09-16）。
    混ぜると1行に収まらず、**いちばん読んでほしい課金の断りが切れる。**
    短い結果だけを帯に出し、注意は通知で出す（`notifyDone`）。
  */
  notifyDone(`${provider.displayName} / ${m.displayName} を設定しました。`, notes);
  return true;
}

/**
 * APIキーを確認し、無ければ入力してもらう。
 * キーは設定ファイルではなくOSの資格情報ストア（SecretStorage）に保存する。
 * settings.json に書くとGitで同期されて漏洩するため。
 */
async function ensureApiKey(provider: ApiKeyProvider): Promise<boolean> {
  const help = provider.apiKeyHelp;
  const existing = await provider.getApiKey();

  if (existing) {
    const answer = await showQuickPickKeepingFocus(
      [
        { label: "登録済みのキーを使う", action: "keep" as const },
        { label: "キーを入力し直す", action: "replace" as const },
        cancelItem(),
      ],
      {
        title: `${provider.displayName}のAPIキーは登録済みです`,
        ignoreFocusOut: true,
      }
    );
    if (!answer || !("action" in answer)) return false;
    if (answer.action === "keep") return true;
  }

  const key = await askText({
    title: help.title,
    prompt: help.prompt,
    placeHolder: help.placeHolder,
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => help.validate(value),
  });
  if (!key) return false;

  await provider.setApiKey(key);
  return true;
}

/**
 * 鍵が任意のプロバイダ（Strata）の、入れてある鍵の扱い。
 *
 * **入れていなければ訊かない**（キーを作っていない作者に要らない窓を出さない）。
 * 入れてあれば、ほかの鍵と同じく「使う・入れ直す」に、任意の鍵だけ「削除」を足して訊く
 * （アプリでキーを消したときに、こちらの鍵も外せるように）
 */
async function reviewOptionalApiKey(provider: ApiKeyProvider): Promise<boolean> {
  if (!(await provider.getApiKey())) return true;
  const answer = await showQuickPickKeepingFocus(
    [
      { label: "登録済みのキーを使う", action: "keep" as const },
      { label: "キーを入力し直す", action: "replace" as const },
      { label: "キーの削除", action: "clear" as const },
      cancelItem(),
    ],
    {
      title: `${provider.displayName}のAPIキーは登録済みです`,
      ignoreFocusOut: true,
    }
  );
  if (!answer || !("action" in answer)) return false;
  if (answer.action === "keep") return true;
  if (answer.action === "clear") {
    await provider.clearApiKey();
    return true;
  }
  const help = provider.apiKeyHelp;
  const key = await askText({
    title: help.title,
    prompt: help.prompt,
    placeHolder: help.placeHolder,
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => help.validate(value),
  });
  if (!key) return false;
  await provider.setApiKey(key);
  return true;
}

/**
 * 鍵が任意のプロバイダで、鍵で断られた（401・403）ときだけ鍵を訊いて1回試し直す。
 * 鍵が必須のもの・任意の鍵を持たないものは、`first` をそのまま返す（訊かない）。
 * 取りやめたら `first`（今までどおり、その失敗を知らせて止まる）
 */
async function retryWithOptionalKey<T>(
  provider: AIProvider,
  first: T,
  check: { rejectedByKey(outcome: T): boolean; attempt(): PromiseLike<T> }
): Promise<T> {
  if (!isApiKeyProvider(provider) || !provider.optionalApiKey) return first;
  const optional = provider.optionalApiKey;
  const help = provider.apiKeyHelp;
  return retryAfterKeyRejection(first, {
    rejectedByKey: check.rejectedByKey,
    hasKey: async () => (await provider.getApiKey()) !== undefined,
    askKey: (hadKey) =>
      askText({
        title: help.title,
        prompt: optional.askPrompt(hadKey),
        placeHolder: help.placeHolder,
        password: true,
        ignoreFocusOut: true,
        validateInput: (value) => help.validate(value),
      }),
    saveKey: (key) => provider.setApiKey(key),
    attempt: check.attempt,
  });
}

function formatContext(tokens: number): string {
  if (tokens >= 1000) return `${Math.round(tokens / 1024)}k`;
  return String(tokens);
}

/**
 * モデル選択に出す文脈の表示。
 *
 * **未読込のモデルに、設定値をそのまま出さない。** LM Studioは読み込んで
 * いないモデルも一覧に返し、その文脈長は「読み込むときに決まる」ので
 * まだ分からない。以前はここに設定値（既定8192）が出ており、
 * 131072まで読めるモデルが「文脈 8k」と表示されていた
 * （作者の報告、2026-08-29）。
 *
 * `contextWindow` そのものは変えない（本文の分割に使う値で、実際より
 * 大きく見積もると入力が黙って切り捨てられる）。**表示だけを分ける。**
 */
export function formatModelContext(model: ModelInfo): string {
  if (model.loaded === false && model.maxContextWindow) {
    return `文脈 最大${formatContext(model.maxContextWindow)}（選ぶと読み込みます）`;
  }
  // **実測を使っているときは名乗る**（J3、2026-09-26）。申告より短い数字が
  // 黙って出ると、作者には「申告が変わった」のか「測った値」なのか分からない
  if (
    model.contextWindowSource === "measured" &&
    model.declaredContextWindow !== undefined
  ) {
    return (
      `文脈 ${formatContext(model.contextWindow)}` +
      `（実測。申告 ${formatContext(model.declaredContextWindow)}）`
    );
  }
  return `文脈 ${formatContext(model.contextWindow)}`;
}

/**
 * 選ばれたモデルをLM Studioへ読み込ませる。
 *
 * **セットアップ（`pickProviderAndModel`）と、AI機能の実行前
 * （`ensureConfigured`）と、サーバーを起こした直後（`aiConnectivity.ts`）が
 * ここを通る。** 同じことを何か所かで書くと、どれか1つだけ直る。
 *
 * **読み込み済みなら、進捗を出さない。** 以前は無条件に
 * 「LM Studioにモデルを読み込んでいます…」を出してから確かめており、
 * 設定資料パネルの相談では**質問のたび**に出ていた（実際には何もしない）。
 * 判断（`planLmStudioModelLoad`）と読み込み（`runLmStudioModelLoad`）を
 * 分けて、要るときだけ進捗を出す。
 *
 * @param maxContextWindow 進捗に出す長さ。分かるときだけ渡す
 * @param feature どの機能の入口から来たか。**ログに残す**——機能名が無いと、
 *   止まったときに何が中断されたのか追えない
 * @returns 先へ進んでよければ true
 */
export async function prepareLmStudioModel(
  modelId: string,
  maxContextWindow?: number,
  feature?: string
): Promise<boolean> {
  const { planLmStudioModelLoad, runLmStudioModelLoad, saveLoadedContextWindow } =
    await import("./lmstudioModelLoad.js");

  // ブラウザ版・別マシンを指しているときも、ここで「何もしない」が返る
  const plan = await planLmStudioModelLoad(modelId);
  if (plan.kind === "skipped") return true;

  const contextLabel = maxContextWindow
    ? `（文脈 ${formatContext(maxContextWindow)}）`
    : "";
  const result = await withProgress(
    `LM Studioにモデルを読み込んでいます${contextLabel}…`,
    () => runLmStudioModelLoad(modelId, plan.contextLength)
  );

  if (result.kind === "failed") {
    logFailure("LM Studioのモデル読み込み", {
      機能: feature,
      モデル: modelId,
      種別: result.reason,
      詳細: result.message,
    });
    // **待ちきれなかっただけなら止めない。** 裏で読み込みが続いている
    // ことがあり、JITでそのまま使えることも多い
    if (result.reason === "timeout") return true;

    // 載らないと分かっているのに、チャンクを送り続けて作者を待たせない
    const action = await vscode.window.showErrorMessage(
      result.message,
      "ログを表示",
      "閉じる"
    );
    if (action === "ログを表示") showLog();
    return false;
  }

  if (result.kind === "skipped" && result.reason === "not_installed") {
    // `lms` が無いだけ。JITに任せれば動くので、実行は妨げない
    logStep(
      `LM Studio：lms コマンドが無いため、モデル「${modelId}」の読み込みはLM Studioに任せます。`
    );
    return true;
  }

  // 読み込めたら、実際に載った長さを設定へ書き戻す。
  // **作者に写させない**（写し間違いと写し忘れが起きる）
  if (result.kind === "loaded") await saveLoadedContextWindow(modelId);
  return true;
}

/**
 * AI機能の実行前に呼ぶ。未設定ならウィザードを出す。
 *
 * **機能キーは必須。** その機能に割当があればそれを使う（設計書6.28.7）。
 */
export async function ensureConfigured(
  registry: AIRegistry,
  feature: AssignableFeature | "default"
): Promise<{ provider: AIProvider; model: string } | undefined> {
  const resolved = registry.resolve(feature);
  if (resolved) {
    // **灰色の機能は、その場で確かめ直してから**（設計書6.120）。届かなければ
    // 理由とボタンの知らせを出して止める。灰色でなければ素通り（往復を足さない）
    //
    // **口の無い登録簿は素通り**——統合テストや受け口（MCP の頼み）は登録簿の作り物を
    // 渡してくる。関所が置かれるのは拡張機能の起動で作る本物の1つだけ
    const gate = (registry as Partial<Pick<AIRegistry, "passReachabilityGate">>)
      .passReachabilityGate;
    if (gate && !(await gate.call(registry, feature))) return undefined;
    // **ここがAI機能の入口である。** すべての機能がこれを最初に呼び、
    // このあと `resolveModelInfo()` で本文の分割の大きさを決める。
    // 読み込みをそれより前に置かないと、LM Studioが自分で読み込んだ
    // 短い文脈（JIT）を基準に分割してしまう（作者の報告、2026-08-29）。
    //
    // 疎通確認（`features/aiConnectivity.ts`）ではここに置けない——
    // あちらは `resolveModelInfo` が失敗したときにしか呼ばれず、
    // 通常の経路では一度も通らない
    if (resolved.provider.id === "lmstudio") {
      if (!(await prepareLmStudioModel(resolved.model, undefined, feature))) {
        return undefined;
      }
    }
    return resolved;
  }

  // 文とボタンは灰色の項目を押したときと同じ（設計書6.120。`core/aiReachability.ts`）
  const answer = await vscode.window.showInformationMessage(
    aiUnavailableMessage(
      feature === "default" ? "この操作" : ASSIGNABLE_FEATURE_LABELS[feature],
      undefined,
      "unset"
    ),
    AI_SETTINGS_BUTTON
  );
  if (answer !== AI_SETTINGS_BUTTON) return undefined;

  // ウィザードの中で読み込みまで済ませてある（`pickProviderAndModel`）
  const ok = await runSetupWizard(registry);
  return ok ? registry.resolve(feature) : undefined;
}
