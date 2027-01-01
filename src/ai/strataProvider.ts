import * as vscode from "vscode";
import {
  AIError,
  ApiKeyHelp,
  ApiKeyProvider,
  ConnectionTestResult,
  GenerateParams,
  GenerateResult,
  ModelInfo,
  inferTier,
  validateApiKeyFormat,
} from "./types";
import { fetchJson } from "./httpClient";
import { resolveMaxOutputTokens } from "./outputLimit";
import { withAiWork } from "../core/aiActivity";
import { aiCallLog, forgetSecret, registerSecret } from "../core/logger";
import {
  resolveContextWindow,
  DEFAULT_TIMEOUT_SECONDS,
  resolveTimeoutMs,
  type ContextWindowSource,
} from "../core/modelTuning";
import { customEndpointNotice } from "../core/endpointNotice";
import { isLoopbackEndpoint } from "../core/loopbackHost";
import {
  buildLmStudioChatBody,
  parseLmStudioChatResponse,
  type LmStudioModelSummary,
} from "../core/lmstudioChat";
import {
  STRATA_API_KEY_WHERE,
  STRATA_DEFAULT_ENDPOINT,
  STRATA_OPTIONAL_FIELDS,
  isStrataKeyRejection,
  nextStrataFieldToDrop,
  readStrataModels,
  strataApiKeyAskPrompt,
  strataAuthorization,
  strataKeyRejectedMessage,
  strataFailureNeedsMemoryHint,
  strataMemoryHint,
  strataNotRunningMessage,
  type StrataOptionalField,
} from "../core/strataChat";
import { asContextOverflowError, isUnsupportedParameter } from "./openaiProvider";
import { recoverStrataEndpoint } from "./strataPortRecovery";

/**
 * Strata アダプタ（設計書6.123）。
 *
 * 作者の頼み（2026-12-17）「統合をstrata対応してください」。
 *
 * ## Ollama・LM Studio と同じ「手元のAI」
 *
 * 手元で動き、無料で、原稿を外へ送らない。GPU と CPU で分担して大きな MoE を
 * 動かすので、**VRAM と RAM を大きく使う**——ほかの手元AIとメモリを取り合う
 * （`ai/otherLocalAi.ts`）。
 *
 * ## 口は OpenAI 互換。細部は決め打ちしない
 *
 * 組み立てと答えの読み取りは LM Studio と同じ部品（`core/lmstudioChat.ts`）を使う。
 * 口の細部が分からないぶんの決まりは `core/strataChat.ts` の頭に書いた。要点だけ:
 *
 * - 文脈長は口が教えたときだけ使い、教えなければ作者の設定か安全側の既定（8192）
 * - 任意の指定（形式の強制・思考を切る指定・温度）は、断られたら1つずつ外す
 * - 形式の強制を黙って無視された答えは、そのまま返して呼ぶ側の検証で受ける
 *   （ここで直したり捨てたりしない。実装ルール3）
 * - **道具（tools）は送らない**（LM Studio と同じ。答えの質を上げる添え物で、無くても成り立つ）
 * - **「JSON強制」を能力に申告しない。** 効くかどうか確かめていないため
 *
 * ## 鍵は任意（無ければ "none"）
 *
 * アプリ版の Strata は「アプリを接続」の画面で APIキーを作れ、作ると口が
 * `Authorization: Bearer <キー>` を求めて、違えば 401 を返す（作者の頼み 2026-12-18
 * 「StrataのAPIキーの欄を足してください」）。作らなければキー無しで答える。
 *
 * - キーはほかのクラウドのAIと同じく秘密の保管庫（SecretStorage）に置く。設定ファイルには書かない
 * - **無ければ、記事の使い方と同じ `Bearer none` を送る**（これまでどおり）
 * - **AIの設定で選んでも必ずは訊かない。** 401・403 で断られたときだけ訊く（`ai/optionalApiKey.ts`）
 * - 見出しの組み立ては `strataAuthHeaders` の1つだけ。一覧・生成のほか、ほかの手元AIの
 *   確かめ（`ai/otherLocalAi.ts`）と［パソコンの登録］（`features/remoteLocalAi.ts`）も通す
 * - 401・403 は、文を読まずに状態番号だけで鍵の問題（`authentication_failed`）にする
 *
 * LM Studio だけの道（`/api/v0/models`・モデルを読み込ませる `lms`・読み込み失敗の
 * 見分け）は持ち込まない。Strata にあるかどうか分からないため。
 *
 * ## 港が変わったら探して直す（作者の頼み 2026-12-18「港が変わる件も直してください」）
 *
 * アプリ版の Strata は、起動のたびに港を選び直すことがある。一覧の読み取り・生成が
 * つながらない（`not_running`）とき、宛先がこの PC の中なら、起動の記録から今の口を探し、
 * Strata の形で答えるのを確かめてから宛先を書き換えて、**1回だけ**試し直す
 * （`ai/strataPortRecovery.ts`。`withPortRecovery`）。ほかの手元AIの確かめ・関所
 * （`ai/otherLocalAi.ts`・`features/localAiGate.ts`）は探さず、書き換えた宛先を読むだけ。
 */

const LABEL = "Strata";

/** 秘密の保管庫に置く名前。ほかのAIの鍵（`novelai.<id>.apiKey`）と同じ形 */
const SECRET_KEY = "novelai.strata.apiKey";

/** 秘密の保管庫の、ここで使う所だけ（VS Code の `SecretStorage` と同じ形。試験で差し替える） */
export interface StrataKeyStore {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

/**
 * 鍵を置く保管庫。拡張機能が起きたとき（`AIRegistry` を作るとき）に繋ぐ。
 *
 * **プロバイダの持ち物にしない。** ほかの手元AIの確かめ（`ai/otherLocalAi.ts`）と
 * ［パソコンの登録］（`features/remoteLocalAi.ts`）も同じ鍵を要り、そこにはプロバイダが無い。
 * 繋がっていなければ鍵は無い扱い（`Bearer none`）
 */
let keyStore: StrataKeyStore | undefined;

export function bindStrataKeyStore(store: StrataKeyStore | undefined): void {
  keyStore = store;
}

/** 入れてある鍵。読んだら伏せ字の対象に加える（ログに出さないため） */
export async function getStrataApiKey(): Promise<string | undefined> {
  const key = await keyStore?.get(SECRET_KEY);
  registerSecret(key);
  return key?.trim() ? key.trim() : undefined;
}

export async function setStrataApiKey(key: string): Promise<void> {
  if (!keyStore) return;
  await keyStore.store(SECRET_KEY, key.trim());
  registerSecret(key);
}

export async function clearStrataApiKey(): Promise<void> {
  if (!keyStore) return;
  forgetSecret(await keyStore.get(SECRET_KEY));
  await keyStore.delete(SECRET_KEY);
}

/** Strata へ付ける鍵の見出し。**Strata の口へ頼む所は全部ここを通す**（上の説明） */
export async function strataAuthHeaders(): Promise<Record<string, string>> {
  return strataAuthorization(await getStrataApiKey());
}

/** 鍵の入力の窓の案内（AIの設定で「入力し直す」を選んだとき） */
const STRATA_API_KEY_HELP: ApiKeyHelp = {
  title: "Strata の APIキー",
  prompt: `Strata のアプリで作った APIキーを入力してください。${STRATA_API_KEY_WHERE}`,
  placeHolder: "Strata の APIキー",
  validate: validateApiKeyFormat,
};

/**
 * コンテキスト長の決め方。台帳（AIチューニング）→ 設定 → 既定 の順。
 *
 * **既定は小さめ（8192）にしてある。** 口が長さを教えないときは、Strata を何で
 * 起こしたかがこちらから分からない。大きく見積もると入力が黙って切り捨てられ、
 * 小さく見積もっても本文を細かく分けて送るだけで済む（安全側）。
 */
export const STRATA_CONTEXT_WINDOW: ContextWindowSource = {
  settingKey: "strata.contextWindow",
  fallback: 8192,
  minimum: 0,
};

/**
 * Strata の接続先。末尾の `/` は落とす。
 *
 * **読み方をここ1つに寄せる。** 接続の確認・送り先の確認（`features/aiConnectivity.ts`）・
 * もう一方の手元AIの案内（`ai/otherLocalAi.ts`）が同じ値を要る。
 */
export function strataEndpoint(): string {
  const configured = vscode.workspace
    .getConfiguration("novelai")
    .get<string>("strata.endpoint", STRATA_DEFAULT_ENDPOINT)
    .trim();
  return withOpenAiPath((configured || STRATA_DEFAULT_ENDPOINT).replace(/\/+$/, ""));
}

/**
 * 道の無い住所（`http://127.0.0.1:8080`）なら `/v1` を補う。
 *
 * Strata の手引きは口を `http://127.0.0.1:8080` と書いており、そのまま貼られると
 * `/models` を叩いて 404（「モデルが見つかりません」）になる。道を書いてあれば触らない
 * （作者が別の道で立てている場合を壊さない）。読めない住所もそのまま返す（失敗は通信の側で出る）
 */
function withOpenAiPath(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    if (url.pathname === "" || url.pathname === "/") return `${endpoint}/v1`;
  } catch {
    // そのまま
  }
  return endpoint;
}

export class StrataProvider implements ApiKeyProvider {
  readonly id = "strata" as const;
  readonly displayName = "Strata（ローカル）";

  /** 手元で動くので課金されない。Ollama・LM Studio と同じ扱い */
  readonly isPaid = false;

  readonly apiKeyHelp = STRATA_API_KEY_HELP;

  /** 鍵が無くても使える。AIの設定では、断られたときだけ訊く（上の説明） */
  readonly optionalApiKey = { askPrompt: strataApiKeyAskPrompt };

  getApiKey(): Promise<string | undefined> {
    return getStrataApiKey();
  }

  setApiKey(key: string): Promise<void> {
    return setStrataApiKey(key);
  }

  clearApiKey(): Promise<void> {
    return clearStrataApiKey();
  }

  /**
   * 401・403 を鍵の問題にする。**状態番号だけで決める**（文から当てない。実装ルール5）。
   *
   * 403 も鍵の問題にそろえる。`permission_denied` のままだと、次の一手が
   * 「請求設定を確かめて」になり、手元の Strata には当たらない。
   * 状態番号と詳細（口の言い分。ログへ行き、鍵は伏せ字になる）は保つ
   */
  private async asKeyError(error: unknown): Promise<unknown> {
    if (!(error instanceof AIError) || !isStrataKeyRejection(error.status)) return error;
    const hasKey = (await getStrataApiKey()) !== undefined;
    return new AIError(
      strataKeyRejectedMessage(hasKey, error.status ?? 401),
      "authentication_failed",
      error.detail,
      undefined,
      error.status
    );
  }

  /**
   * @param runningOthers いま答える、ほかの手元AIの名前。**試験で差し替えるためだけに受ける。**
   *   既定は `ai/otherLocalAi.ts` を動的に読む（あちらがこのファイルを読むので、
   *   静的に読み合うと読み込みの順に左右される）
   */
  constructor(
    private readonly runningOthers: () => Promise<string[]> = async () => {
      const { runningOtherLocalAis } = await import("./otherLocalAi.js");
      return runningOtherLocalAis("strata");
    }
  ) {}

  /**
   * 遅い・失敗したときに、メモリの案内を1つ添えた失敗にする（`strataMemoryHint`）。
   * **種別・状態番号・詳細は変えない**——通知の次の一手（`recoveryForAIError`）も、
   * 失敗の数え方も、これまでどおり種別で決まる。添えないときは元の失敗のまま返す
   */
  private async withMemoryHint(error: unknown): Promise<unknown> {
    if (!(error instanceof AIError)) return error;
    if (!strataFailureNeedsMemoryHint(error.kind, error.status)) return error;
    let running: string[] = [];
    try {
      running = await this.runningOthers();
    } catch {
      // 確かめられなければ、ほかのAIは動いていない扱い
    }
    /*
      **時間切れには、ほかの手元AIが動いているときだけ添える。** 時間切れの文には
      「タイムアウトを延ばす」の一手がもう付いている（`recoveryForAIError`）。
      小さいモデルの案内まで重ねると、次の一手が3つ並んで読み飛ばされる。
      閉じる案内は、取り合いが見えているときの別の手なので添える
    */
    if (running.length === 0 && error.kind !== "bad_response") return error;
    const hint = strataMemoryHint(running);
    const hinted = new AIError(
      `${error.message}${hint}`,
      error.kind,
      error.detail,
      error.retryAfterMs,
      error.status,
      error.overflow
    );
    hinted.nextStep = hint;
    return hinted;
  }

  private get endpoint(): string {
    return strataEndpoint();
  }

  /**
   * つながらなかったら（`not_running`）、起動の記録から今の口を探し、宛先を書き換えられたら
   * **1回だけ**試し直す。最後までつながらなければ、Strata 向けの知らせ（`strataNotRunningMessage`）に
   * 直した失敗にする（探して見つからなかったら、その旨も添える）。
   *
   * 種別は**状態番号と種別だけ**で見る（文から当てない。実装ルール5）。探すかどうか
   * （この PC の中か・同じ宛先で続けて探さない）は `recoverStrataEndpoint` が決める
   */
  private async withPortRecovery<T>(
    attempt: () => Promise<T>,
    meta?: { workFolder?: string },
    signal?: AbortSignal
  ): Promise<T> {
    const failedEndpoint = this.endpoint;
    try {
      return await attempt();
    } catch (error) {
      if (!isNotRunning(error)) throw error;
      const recovery = await recoverStrataEndpoint({
        failedEndpoint,
        readEndpoint: strataEndpoint,
        log: (message) => aiCallLog(meta).line(message),
      });
      if (recovery.kind === "moved" && !signal?.aborted) {
        try {
          return await attempt();
        } catch (retryError) {
          throw asNotRunningError(retryError, recovery.endpoint, false);
        }
      }
      throw asNotRunningError(error, failedEndpoint, recovery.kind === "not_found");
    }
  }

  private contextWindowFor(model: string): number {
    return resolveContextWindow(this.id, model, STRATA_CONTEXT_WINDOW);
  }

  private requestTimeoutMs(model: string): number {
    return resolveTimeoutMs(this.id, model, DEFAULT_TIMEOUT_SECONDS);
  }

  /**
   * 鍵は任意なので、サーバーが答えるかで決める（LM Studio と同じ）。
   *
   * **港は探さない**（`listModelsAtEndpoint` を直に呼ぶ）。はじめての起動の声かけが
   * 全部のAIを回して呼ぶので、Strata を使っていない人の宛先まで書き換えないため
   */
  async isConfigured(): Promise<boolean> {
    try {
      await this.listModelsAtEndpoint();
      return true;
    } catch {
      return false;
    }
  }

  async testConnection(): Promise<ConnectionTestResult> {
    try {
      const models = await this.listModels();
      if (models.length === 0) {
        return {
          ok: true,
          message:
            "Strata に接続できましたが、使えるモデルがありません。" +
            "Strata でモデルを読み込んでから、もう一度お試しください。",
          modelCount: 0,
        };
      }
      return {
        ok: true,
        message:
          `Strata に接続しました（モデル ${models.length} 件）` +
          customEndpointNotice(this.endpoint, STRATA_DEFAULT_ENDPOINT),
        modelCount: models.length,
      };
    } catch (error) {
      const kind = error instanceof AIError ? error.kind : undefined;
      /*
        **理由は種別だけで分ける**（実装ルール5。文から当てない）。
        つながらない（`not_running`）ときだけ「起動して」と次の一手を言い、
        鍵で断られた（`authentication_failed`。`listModels` が 401・403 から作る）ときは
        鍵を入れる場所を言う。ほかの種別は Strata の言い分をそのまま添える
      */
      if (kind === "authentication_failed" && error instanceof AIError) {
        return {
          ok: false,
          message: `${error.message}「AIの設定」で Strata を選び直すと、APIキーを入力できます。`,
          kind,
        };
      }
      const shown = await this.withMemoryHint(error);
      // つながらない知らせは `listModels` が Strata 向けの文に直してある（探したかどうかも入る）
      const message =
        kind === "not_running" && error instanceof AIError
          ? error.message
          : `Strata から想定外の応答が返りました（${this.endpoint}）。` +
            `\n${shown instanceof Error ? shown.message : String(shown)}`;
      return { ok: false, message, kind };
    }
  }

  /** 一覧の読み取り。つながらなければ今の口を探して1回だけ試し直す（`withPortRecovery`） */
  async listModels(): Promise<ModelInfo[]> {
    return this.withPortRecovery(() => this.listModelsAtEndpoint());
  }

  private async listModelsAtEndpoint(): Promise<ModelInfo[]> {
    const headers = await strataAuthHeaders();
    let models: unknown;
    try {
      models = await fetchJson<unknown>({
        url: `${this.endpoint}/models`,
        timeoutMs: 15000,
        label: LABEL,
        headers,
        // 手元のAIは VS Code の差し替えた fetch を通さない（`fetchTimeouts.ts`）
        local: true,
      });
    } catch (error) {
      throw await this.asKeyError(error);
    }
    const props = await this.readProps(headers);
    return readStrataModels(models, props).map((summary) => this.describe(summary));
  }

  async getModel(id: string): Promise<ModelInfo | undefined> {
    // 写しを持たない——起こし直すと長さが変わりうるので、毎回 Strata に訊く
    return (await this.listModels()).find((model) => model.id === id);
  }

  /**
   * llama.cpp の server と同じ `/props`（スロットあたりの長さ）。読めなければ undefined。
   *
   * **失敗を例外にしない。** この口が無い作りでも、`/v1/models` だけで動き続ける
   * （読めれば長さが分かるだけで、読めなくても設定の長さで動く）。
   */
  private async readProps(headers: Record<string, string>): Promise<unknown> {
    try {
      return await fetchJson<unknown>({
        url: `${this.endpoint.replace(/\/v1$/, "")}/props`,
        timeoutMs: 15000,
        label: LABEL,
        headers: { ...headers },
        local: true,
      });
    } catch {
      return undefined;
    }
  }

  private describe(summary: LmStudioModelSummary): ModelInfo {
    return {
      id: summary.id,
      displayName: summary.id,
      // 口が読み込んだ長さを教えたらそれ。教えなければ台帳か作者の設定か既定
      contextWindow: summary.loadedContextLength ?? this.contextWindowFor(summary.id),
      parameterSize: summary.parameterSize,
      // 形式の強制が効くかは確かめていないので、能力に申告しない
      capabilities: [],
      ...(summary.imageInput !== undefined ? { imageInput: summary.imageInput } : {}),
      // 公開重みのモデル（Qwen 系の MoE など）なので、Ollama と同じ物差しで測る
      tier: inferTier(summary.parameterSize, "ollama"),
    };
  }

  /** 依頼のあいだは仕事中の印を立てる（独り言が割り込まないように。LM Studio と同じ） */
  async generate(params: GenerateParams): Promise<GenerateResult> {
    return withAiWork(async () => {
      try {
        // つながらなければ今の口を探して1回だけ試し直す（指定を外す出し直しの外側に置く）
        return await this.withPortRecovery(
          () => this.generateInner(params),
          params.meta,
          params.signal
        );
      } catch (error) {
        // 鍵で断られたなら鍵の問題に（メモリの案内は添わない。`strataFailureNeedsMemoryHint`）
        throw await this.withMemoryHint(await this.asKeyError(error));
      }
    });
  }

  private async generateInner(params: GenerateParams): Promise<GenerateResult> {
    const started = Date.now();
    const body = buildLmStudioChatBody({
      model: params.model,
      system: params.systemPrompt,
      user: params.userPrompt,
      images: params.images,
      schema: params.jsonSchema,
      temperature: params.temperature,
      maxTokens: params.maxOutputTokens ?? resolveMaxOutputTokens(),
      disableThinking: params.disableThinking,
    });

    /*
      **断られたら、任意の指定を1つずつ外して出し直す**（実装ルール5）。
      回数は「外せる指定の数＋1」。**覚えない**——次の依頼ではまた全部を付けて送る
      （断られた原因が別のことだったとき、形式の強制を永久に失わないため）
    */
    let response: unknown;
    for (let attempt = 0; attempt <= STRATA_OPTIONAL_FIELDS.length; attempt++) {
      try {
        response = await this.post(body, params.model, params.signal);
        break;
      } catch (error) {
        // 上限超えは指定の問題ではない。呼ぶ側が刻み直せるよう種別を分ける
        const overflow = asContextOverflowError(error, LABEL);
        if (overflow) throw overflow;
        if (!isRequestRejection(error)) throw error;

        const named = STRATA_OPTIONAL_FIELDS.find((field) =>
          isUnsupportedParameter(error, field)
        );
        const drop = nextStrataFieldToDrop(body, named);
        // 外せるものが残っていなければ、指定の問題ではなかった。そのまま返す
        if (drop === undefined) throw error;
        delete body[drop];
        aiCallLog(params.meta).line(
          `Strata：${DROP_NOTES[drop]}が受け付けられなかったため、外して再試行します。`
        );
      }
    }
    if (response === undefined) {
      throw new AIError("Strata への要求が受け付けられませんでした。", "bad_response");
    }

    const parsed = parseLmStudioChatResponse(response);
    if (!parsed.ok) {
      if (parsed.kind === "malformed") {
        throw new AIError("Strata から形式が不正な応答が返りました。", "bad_response");
      }
      throw new AIError("AIから空の応答が返りました。", "bad_response", parsed.detail);
    }

    /*
      **答えの中身はここで検めない。** 形式の強制を Strata が黙って無視した場合、
      JSON として崩れた字が返ることがある。それを直したり捨てたりせず、そのまま返して
      呼ぶ側の検証（JSON の読み取り・字数・本文への実在。実装ルール3）に任せる
    */
    return {
      text: parsed.text,
      usage: {
        inputTokens: parsed.inputTokens,
        outputTokens: parsed.outputTokens,
        cachedInputTokens: parsed.cachedInputTokens,
      },
      truncated: parsed.truncated,
      elapsedMs: Date.now() - started,
    };
  }

  private async post(
    body: Record<string, unknown>,
    model: string,
    signal: AbortSignal | undefined
  ): Promise<unknown> {
    return fetchJson<unknown>({
      url: `${this.endpoint}/chat/completions`,
      method: "POST",
      body,
      timeoutMs: this.requestTimeoutMs(model),
      signal,
      label: LABEL,
      headers: await strataAuthHeaders(),
      // 手元の口で投げる（延ばした待ち時間が捨てられないように。設計書6.63）
      local: true,
    });
  }
}

/** ログに出す、外した指定の名前 */
const DROP_NOTES: Readonly<Record<StrataOptionalField, string>> = {
  reasoning_effort: "思考の量の指定",
  chat_template_kwargs: "思考を切る指定",
  temperature: "温度の指定",
  response_format: "JSON形式の強制",
};

/** つながらなかった失敗か。**種別だけで決める**（文は読まない。実装ルール5） */
function isNotRunning(error: unknown): error is AIError {
  return error instanceof AIError && error.kind === "not_running";
}

/**
 * つながらなかった失敗を、Strata 向けの知らせに直す（`strataNotRunningMessage`）。
 * 種別・詳細（通信の生の理由。ログへ行く）・状態番号は保つ。ほかの失敗はそのまま返す
 *
 * @param endpoint 実際に送った宛先（書き換えたあとの試し直しなら、書き換えた先）
 */
function asNotRunningError(error: unknown, endpoint: string, searchedLogs: boolean): unknown {
  if (!isNotRunning(error)) return error;
  return new AIError(
    strataNotRunningMessage(endpoint, isLoopbackEndpoint(endpoint), searchedLogs),
    "not_running",
    error.detail,
    undefined,
    error.status
  );
}

/**
 * 要求の中身を断られた失敗か（HTTP 400・422）。
 *
 * **5xx や つながらない失敗では外さない。** 指定を外しても直らず、形式の強制を
 * 外したぶん答えが悪くなるだけである。状態番号は `AIError.status`（文から読まない）。
 */
function isRequestRejection(error: unknown): boolean {
  return (
    error instanceof AIError &&
    error.kind === "bad_response" &&
    (error.status === 400 || error.status === 422)
  );
}
