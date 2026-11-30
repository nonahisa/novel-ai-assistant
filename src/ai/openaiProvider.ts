import * as vscode from "vscode";
import {
  AIError,
  AIRefusalError,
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
import { toOpenAIJsonSchema } from "./jsonSchema";
import { resolveMaxOutputTokens } from "./outputLimit";
import { openAiUserContent } from "./imageInput";
import { forgetSecret, registerSecret } from "../core/logger";
import {
  resolveContextWindow,
  DEFAULT_TIMEOUT_SECONDS,
  resolveTimeoutMs,
  type ContextWindowSource,
} from "../core/modelTuning";
import { customEndpointNotice, insecureCloudEndpointReason } from "../core/endpointNotice";

/** APIキーの保存先。settings.json ではなくOSの資格情報ストア */
const SECRET_KEY = "novelai.openai.apiKey";
const DEFAULT_ENDPOINT = "https://api.openai.com/v1";
const LABEL = "ChatGPT";

/**
 * コンテキスト長の決め方（設計書6.77の第2段）。
 *
 * OpenAIのモデル一覧APIはコンテキスト長を返さない。モデルごとの表を持つと
 * 新モデルが出るたびに古くなるため、設定値を使う。チャンク分割の基準に
 * なるので、実際より大きいと入力が黙って切り捨てられる。
 *
 * **AIチューニングで測った値があれば、そちらを先に使う**（設計書6.49）。
 * 設定は1つしか無いので、長さの違うモデルを行き来すると必ず食い違う。
 *
 * export しているのは、3社ぶんの読み順を試験が突き合わせるため。
 */
export const OPENAI_CONTEXT_WINDOW: ContextWindowSource = {
  settingKey: "openai.contextWindow",
  fallback: 128000,
  minimum: 1024,
};

/**
 * 会話に使えないモデルを一覧から外すための語。
 *
 * モデル名そのものではなく**用途を表す語**で判定する。
 * 「gpt-4o」のような個別の名前で許可リストを作ると、
 * 新しいモデルが出るたびに一覧へ現れなくなるため。
 * 判断が付かないものは残す（取りこぼしのほうが害が大きい）。
 */
const NON_CHAT_HINTS = [
  "embedding",
  "tts",
  "whisper",
  "audio",
  "transcribe",
  "realtime",
  "dall-e",
  "image",
  "moderation",
  "sora",
  "codex",
];

interface ModelListResponse {
  data?: Array<{ id?: string; owned_by?: string }>;
}

interface ChatResponse {
  choices?: Array<{
    message?: { content?: string | null; refusal?: string | null };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    /**
     * プロンプトキャッシュの内訳。**OpenAIは自動でキャッシュする**ので、
     * こちらから何かを送る必要はなく、返ってきた数を読むだけでよい。
     * 古いモデル・古い口では返らないことがあるので省略可能にしてある。
     */
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

/**
 * ChatGPT（OpenAI API）アダプタ。
 *
 * Ollamaと違いクラウド実行なので**呼ぶたびに課金される**。
 * 自動フォールバックはせず、使うかどうかは常に作者が明示的に選ぶ。
 */
export class OpenAIProvider implements ApiKeyProvider {
  readonly id = "openai" as const;
  readonly displayName = "ChatGPT（クラウド・有料）";
  readonly isPaid = true;

  readonly apiKeyHelp: ApiKeyHelp = {
    title: "ChatGPTのAPIキーを入力してください",
    prompt:
      "platform.openai.com の API keys で発行できます。入力内容は資格情報ストアに保存され、settings.jsonには書き込まれません。",
    placeHolder: "APIキーを貼り付けてください",
    validate: validateApiKeyFormat,
  };

  private modelCache = new Map<string, ModelInfo>();

  constructor(private readonly context: vscode.ExtensionContext) {}

  async getApiKey(): Promise<string | undefined> {
    const key = await this.context.secrets.get(SECRET_KEY);
    // 万一ログへ流れても伏せ字になるようにする
    registerSecret(key);
    return key;
  }

  async setApiKey(key: string): Promise<void> {
    await this.context.secrets.store(SECRET_KEY, key.trim());
    registerSecret(key);
    // キーが変わればアカウントも変わりうるので、モデル情報を捨てる
    this.modelCache.clear();
  }

  async clearApiKey(): Promise<void> {
    forgetSecret(await this.context.secrets.get(SECRET_KEY));
    await this.context.secrets.delete(SECRET_KEY);
    this.modelCache.clear();
  }

  /**
   * 宛先。**https でなければ送る前に断る**（`insecureCloudEndpointReason`。2026-11-21）。
   * この PC の中の http は通す（OpenAI 互換の手元のサーバーをここに書く使い方がある）
   */
  private get endpoint(): string {
    const endpoint = vscode.workspace
      .getConfiguration("novelai")
      .get<string>("openai.endpoint", DEFAULT_ENDPOINT)
      .replace(/\/+$/, "");
    const refused = insecureCloudEndpointReason(endpoint);
    if (refused) throw new AIError(refused, "not_running");
    return endpoint;
  }

  /** 1回の呼び出しで待つミリ秒。台帳（AIチューニング）→ 設定 → 既定 の順 */
  private requestTimeoutMs(model: string): number {
    return resolveTimeoutMs(this.id, model, DEFAULT_TIMEOUT_SECONDS);
  }

  /** コンテキスト長。台帳（AIチューニング）→ 設定 → 既定 の順 */
  private contextWindowFor(model: string): number {
    return resolveContextWindow(this.id, model, OPENAI_CONTEXT_WINDOW);
  }

  private async headers(): Promise<Record<string, string>> {
    const apiKey = await this.getApiKey();
    if (!apiKey) {
      throw new AIError(
        "ChatGPTのAPIキーが設定されていません。「AI設定」から登録してください。",
        "authentication_failed"
      );
    }
    return { Authorization: `Bearer ${apiKey}` };
  }

  async isConfigured(): Promise<boolean> {
    return (await this.getApiKey()) !== undefined;
  }

  async testConnection(): Promise<ConnectionTestResult> {
    if (!(await this.getApiKey())) {
      return {
        ok: false,
        message:
          "ChatGPTのAPIキーが未設定です。platform.openai.com で発行したキーを登録してください。",
        notConfigured: true,
      };
    }
    try {
      const models = await this.listModels();
      if (models.length === 0) {
        return {
          ok: true,
          message:
            "ChatGPTに接続できましたが、利用できるモデルが見つかりません。アカウントの利用権限を確認してください。",
          modelCount: 0,
        };
      }
      return {
        ok: true,
        message:
          `ChatGPTに接続しました（モデル ${models.length} 件）` +
          customEndpointNotice(this.endpoint, DEFAULT_ENDPOINT),
        modelCount: models.length,
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        kind: error instanceof AIError ? error.kind : undefined,
      };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const response = await fetchJson<ModelListResponse>({
      url: `${this.endpoint}/models`,
      headers: await this.headers(),
      timeoutMs: 15000,
      label: LABEL,
    });

    const infos: ModelInfo[] = [];
    for (const entry of response.data ?? []) {
      const id = entry.id;
      if (!id || !isChatModel(id)) continue;
      const info: ModelInfo = {
        id,
        displayName: id,
        contextWindow: this.contextWindowFor(id),
        // クラウドモデルはパラメータ数を公開していない
        parameterSize: null,
        capabilities: ["JSON強制"],
        tier: inferTier(null, "openai"),
      };
      this.modelCache.set(id, info);
      infos.push(info);
    }
    infos.sort((a, b) => a.id.localeCompare(b.id));
    return infos;
  }

  async getModel(id: string): Promise<ModelInfo | undefined> {
    const cached = this.modelCache.get(id);
    if (cached) {
      // 設定でコンテキスト長を変えた場合に古い値を返さない
      return { ...cached, contextWindow: this.contextWindowFor(id) };
    }
    // 一覧に出ないモデルでも作者が明示的に選んでいれば使えるようにする
    return {
      id,
      displayName: id,
      contextWindow: this.contextWindowFor(id),
      parameterSize: null,
      capabilities: [],
      tier: inferTier(null, "openai"),
    };
  }

  async generate(params: GenerateParams): Promise<GenerateResult> {
    /*
      **`params.tools`（道具の定義）と `onToolCall` は、ここでは見ない。**

      渡ってくるのは Ollama の形（`prompts/contradictionCheck.ts`）なので、
      そのままでは送れない。知らない欄を送って要求ごと弾かれるより、黙って
      無視して従来どおり答えさせるほうがよい——**道具は答えの質を上げる
      添え物**で、本体はプロンプトの段のほうにある（無くても成り立つ）。
    */
    const started = Date.now();
    const headers = await this.headers();

    const body: Record<string, unknown> = {
      model: params.model,
      messages: [
        { role: "system", content: params.systemPrompt },
        // 写真があれば `image_url` の部品を並べる（設計書6.117。無ければ文字列のまま）
        { role: "user", content: openAiUserContent(params.userPrompt, params.images) },
      ],
      temperature: params.temperature,
      // 新しいモデルは max_tokens を受け付けず、こちらの名前を要求する。
      // **呼び出し側の見込みを尊重する**（設計書6.77の第2段）。渡されない
      // 呼び出しはこれまでどおり設定値で送る
      max_completion_tokens: params.maxOutputTokens ?? resolveMaxOutputTokens(),
    };

    if (params.jsonSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: "novelai_result",
          strict: true,
          schema: toOpenAIJsonSchema(params.jsonSchema),
        },
      };
    }

    // 拒否された指定だけを外して1回やり直す（プロバイダの切替はしない）。
    // どれが拒否されたかはエラー本文に項目名が入るので、それを見て外す。
    let response: ChatResponse | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await this.post(body, headers, params.model, params.signal);
        break;
      } catch (error) {
        // **上限超えは、指定を外して出し直しても直らない。** 先に見て
        // 種別を分ける（`context_overflow` にすると、呼び出し側が
        // 本文を刻み直して再試行できる）
        const overflow = asContextOverflowError(error, LABEL);
        if (overflow) throw overflow;

        // 推論系モデルは temperature の指定自体を拒否する
        if (body.temperature !== undefined &&
            isUnsupportedParameter(error, "temperature")) {
          delete body.temperature;
          continue;
        }
        // 古いモデルは max_completion_tokens を知らず max_tokens を要求する
        if (
          body.max_completion_tokens !== undefined &&
          isUnsupportedParameter(error, "max_completion_tokens")
        ) {
          body.max_tokens = body.max_completion_tokens;
          delete body.max_completion_tokens;
          continue;
        }
        throw error;
      }
    }
    if (!response) {
      throw new AIError(
        "ChatGPTへの要求が受け付けられませんでした。",
        "bad_response"
      );
    }

    const choice = response.choices?.[0];
    if (!choice) {
      throw new AIError(
        "ChatGPTから形式が不正な応答が返りました。",
        "bad_response"
      );
    }

    // 種別（bad_response）・文面はこれまでと同じ。型だけを分けて、読める長さの
    // 測定が拒否を「入らない」と数えないようにする（`AIRefusalError`。2026-10-08）
    if (choice.message?.refusal) {
      throw new AIRefusalError(
        `AIが安全上の理由でこの内容の処理を拒否しました。（${choice.message.refusal}）`
      );
    }

    const text = choice.message?.content ?? "";
    if (!text.trim()) {
      throw new AIError(
        "AIから空の応答が返りました。",
        "bad_response",
        `finish_reason=${choice.finish_reason ?? "unknown"}`
      );
    }

    return {
      text,
      usage: {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
        // **`?? 0` にしない。** 返ってこなかった回は undefined のままにして、
        // 「数えられない」と「数えて0だった」を分ける（types.ts の説明のとおり）
        cachedInputTokens: response.usage?.prompt_tokens_details?.cached_tokens,
      },
      truncated: choice.finish_reason === "length",
      elapsedMs: Date.now() - started,
    };
  }

  private async post(
    body: Record<string, unknown>,
    headers: Record<string, string>,
    // **待ち時間はモデルごとに違う**ので、名前を明示的に受け取る
    model: string,
    signal: AbortSignal | undefined
  ): Promise<ChatResponse> {
    return fetchJson<ChatResponse>({
      url: `${this.endpoint}/chat/completions`,
      method: "POST",
      headers,
      body,
      timeoutMs: this.requestTimeoutMs(model),
      signal,
      label: LABEL,
    });
  }
}

/**
 * 会話に使えるモデルか。
 * 判断が付かないものは true（新しいモデルを隠さないため）。
 */
export function isChatModel(id: string): boolean {
  const lower = id.toLowerCase();
  if (NON_CHAT_HINTS.some((hint) => lower.includes(hint))) return false;
  return !EMBEDDING_FAMILY.test(lower);
}

/**
 * 名前に `embedding` を含まない埋め込み用の系統（さくらの
 * `multilingual-e5-large`、2026-09-26）。
 *
 * E5 は埋め込み専用の系統名で、文章を書かせても返らない。一覧に出ていると
 * 機能別AI割当などで選べてしまい、選んだあとで初めて失敗する（Ollama の
 * `bge-m3` と同じ事情。設計書6.28.10）。
 *
 * **語として区切れているときだけ落とす**（`-e5-` や先頭の `e5-`）。
 * `includes("e5")` にすると、版や日付の数字（`…-2025-…`）とは当たらなくても、
 * 名前の一部にたまたま含まれるモデルを消しうる——判断が付かないものは残す
 * （`NON_CHAT_HINTS` と同じ方針）。
 */
const EMBEDDING_FAMILY = /(^|[-_/])e5([-_]|$)/;

/**
 * 「送ったものが上限に入らない」ときだけ現れる定型文。
 *
 * OpenAI互換のサーバ（OpenAI本家・vLLM・LM Studio）が、**上限超えの
 * ときだけ**返す言い回しである。実測（さくらの gpt-oss-120b、
 * 2026-08-30）で返ったのは次の本文だった。
 *
 * > Input length (170068) exceeds model's maximum context length (131072).
 *
 * **CLAUDE.md 規則5（HTTP 400を「要求の形が悪い」と決めつけない／
 * エラー文から原因を当てにいかない）は守っている。** ここで見ているのは
 * 「どの項目が悪いか」の当て推量ではなく、上限超えにしか出ない文である。
 * 残高不足（`insufficient_quota` / `insufficient credit`）はこの文に
 * ならないので、これまでどおり `bad_response` のまま流れる。
 */
const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /maximum context length/i,
  /context_length_exceeded/i,
  /exceeds .*context/i,
  /too many tokens/i,
  /prompt is too long/i,
  /*
    **`max_model_len`**（さくら Phi-4-mini-instruct-cpu の実測、2026-09-26）。

    > max_tokens=11264 cannot be greater than max_model_len=max_total_tokens=4096.

    「maximum context length」の言い回しを持たないので、比べ（09-25）では
    `bad_response` に丸められ、分けて送り直す道に乗らなかった。
    `max_model_len` は vLLM 系のサーバーが持つ**そのモデルの最大の長さ**
    という設定の名前で、長さの話以外には現れない。

    **規則5との折り合い**：ここでも「どの指定が悪いか」は当てにいかない
    （この文は `max_tokens` を名指ししているが、それを読んで外したりはしない）。
    見ているのは、上限超えのときにだけ出る定型の語で、分類が変えるのは
    「本文を分けて送り直すか」だけである。**記憶は書き換えない**ので、
    取り違えても失うものは無い（1回ぶん刻み直すだけ）。
  */
  /max_model_len/i,
];

/**
 * その失敗が「上限に入らなかった」か。
 *
 * **400のときだけ見る。** レート上限（429）や認証（401）の本文に
 * 似た語が混ざっても、原因はまったく別である。
 *
 * `context_overflow` に分類できると、話ごと→半分と刻み直す再試行
 * （`features/chunkRetry.ts` の `retryOnOverflow`）が効くようになり、
 * 「読める長さを測る」も**その長さは入らない**と数えて先へ進める。
 */
export function classifyContextOverflow(
  status: number,
  bodyText: string
): boolean {
  if (status !== 400) return false;
  return CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(bodyText));
}

/**
 * その失敗のHTTP状態番号。
 *
 * **`AIError.status` を見る。** 0.28.3 までは `message` の `(HTTP 400)` を
 * 正規表現で拾っていたが、`message` は**作者に見せる文**であって機械が
 * 読む場所ではない。文言を直した瞬間に上限超えの判定が黙って効かなくなる
 * ——実際、同じ日にOllamaの通知文へ手を入れている（0.28.4）。
 */
function httpStatusOf(error: AIError): number | undefined {
  return error.status;
}

/**
 * 上限超えの400なら、`context_overflow` の `AIError` にして返す。
 * それ以外は undefined（呼び出し側でこれまでどおり扱う）。
 *
 * **OpenAI互換の3つ（ChatGPT・さくら・LM Studio）から呼ぶ。** 同じ判定を
 * 3か所へ写すと、片方だけ直る（`isUnsupportedParameter` と同じ扱い）。
 */
export function asContextOverflowError(
  error: unknown,
  label: string
): AIError | undefined {
  if (!(error instanceof AIError)) return undefined;
  // 400は `bad_response` に丸められている。ほかの種別（残高・権限・
  // レート上限）は、そもそも上限超えではない
  if (error.kind !== "bad_response") return undefined;
  const status = httpStatusOf(error);
  if (status === undefined) return undefined;
  if (!classifyContextOverflow(status, error.detail ?? "")) return undefined;

  return new AIError(
    `${label}へ送った内容が、モデルの読める長さを超えました。`,
    "context_overflow",
    // **本文を捨てない。** 実際の長さと上限が書かれており、
    // どれだけ削ればよいかはここからしか分からない
    error.detail
  );
}

/** そのパラメータが未対応だと言われたか */
export function isUnsupportedParameter(
  error: unknown,
  parameter: string
): boolean {
  if (!(error instanceof AIError)) return false;
  if (error.kind !== "bad_response") return false;
  const detail = error.detail ?? "";
  return (
    detail.includes(parameter) &&
    /unsupported|not supported|does not support/i.test(detail)
  );
}
