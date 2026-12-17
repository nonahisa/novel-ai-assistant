import * as vscode from "vscode";
import {
  AIError,
  AIProvider,
  ConnectionTestResult,
  GenerateParams,
  GenerateResult,
  ModelInfo,
  inferTier,
} from "./types";
import { fetchJson } from "./httpClient";
import { resolveMaxOutputTokens } from "./outputLimit";
import { withAiWork } from "../core/aiActivity";
import { aiCallLog } from "../core/logger";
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
  STRATA_DEFAULT_ENDPOINT,
  STRATA_OPTIONAL_FIELDS,
  nextStrataFieldToDrop,
  readStrataModels,
  strataFailureNeedsMemoryHint,
  strataMemoryHint,
  strataNotRunningMessage,
  type StrataOptionalField,
} from "../core/strataChat";
import { asContextOverflowError, isUnsupportedParameter } from "./openaiProvider";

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
 * ## 鍵は "none"
 *
 * 記事の使い方（OpenAI の部品に `api_key="none"` を渡す）と同じ見出しを送る。
 * 部品は `Authorization: Bearer none` を付けて送るので、それに合わせておけば、
 * 見出しを求める作りでも求めない作りでも通る。作者に入力欄は出さない。
 *
 * LM Studio だけの道（`/api/v0/models`・モデルを読み込ませる `lms`・読み込み失敗の
 * 見分け）は持ち込まない。Strata にあるかどうか分からないため。
 */

const LABEL = "Strata";

/** 記事の使い方と同じ鍵の見出し（上の説明） */
const AUTH_HEADERS: Readonly<Record<string, string>> = {
  Authorization: "Bearer none",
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

export class StrataProvider implements AIProvider {
  readonly id = "strata" as const;
  readonly displayName = "Strata（ローカル）";

  /** 手元で動くので課金されない。Ollama・LM Studio と同じ扱い */
  readonly isPaid = false;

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
    return new AIError(
      `${error.message}${strataMemoryHint(running)}`,
      error.kind,
      error.detail,
      error.retryAfterMs,
      error.status,
      error.overflow
    );
  }

  private get endpoint(): string {
    return strataEndpoint();
  }

  private contextWindowFor(model: string): number {
    return resolveContextWindow(this.id, model, STRATA_CONTEXT_WINDOW);
  }

  private requestTimeoutMs(model: string): number {
    return resolveTimeoutMs(this.id, model, DEFAULT_TIMEOUT_SECONDS);
  }

  /** 鍵が無いので、サーバーが答えるかで決める（LM Studio と同じ） */
  async isConfigured(): Promise<boolean> {
    try {
      await this.listModels();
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
        ほかの種別は Strata の言い分をそのまま添える
      */
      const shown = await this.withMemoryHint(error);
      const message =
        kind === "not_running"
          ? strataNotRunningMessage(this.endpoint, isLoopbackEndpoint(this.endpoint))
          : `Strata から思わぬ答えが返りました（${this.endpoint}）。` +
            `\n${shown instanceof Error ? shown.message : String(shown)}`;
      return { ok: false, message, kind };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const models = await fetchJson<unknown>({
      url: `${this.endpoint}/models`,
      timeoutMs: 15000,
      label: LABEL,
      headers: { ...AUTH_HEADERS },
      // 手元のAIは VS Code の差し替えた fetch を通さない（`fetchTimeouts.ts`）
      local: true,
    });
    const props = await this.readProps();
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
  private async readProps(): Promise<unknown> {
    try {
      return await fetchJson<unknown>({
        url: `${this.endpoint.replace(/\/v1$/, "")}/props`,
        timeoutMs: 15000,
        label: LABEL,
        headers: { ...AUTH_HEADERS },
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
        return await this.generateInner(params);
      } catch (error) {
        throw await this.withMemoryHint(error);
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
      headers: { ...AUTH_HEADERS },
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
