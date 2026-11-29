import type { ImageInput } from "../ai/types";
import { openAiUserContent } from "../ai/imageInput";
import { toOpenAIJsonSchema } from "../ai/jsonSchema";
import { isRecord } from "./isRecord";
import { positiveNumber } from "./positiveNumber";

/**
 * LM Studio（と llama.cpp の server）へ送る中身の組み立てと、答えの読み取り
 * （vscode に頼らない部品。設計書6.24）。
 *
 * **パソコン版（`ai/lmstudioProvider.ts`）とモバイル版が同じものを使う。**
 * 口は OpenAI 互換（`/v1/chat/completions`）で、Ollama 用の `num_ctx` は無い。
 *
 * **通信・設定の読み・ログ・断られた指定を外しての出し直しは持たない。**
 * それは呼ぶ側の仕事で、出し直しのときは返した本文から欄を消して送り直す。
 * ここから `vscode`・`node:`・`core/logger.ts` へ届かないことは
 * `test/unit/cross/localLlmCoreReach.test.ts` が見張る。
 */

/**
 * パラメータ数を Ollama と同じ表記（"25.2B"・"270M"）にする。
 *
 * **Ollama の `parameter_size` と同じ形に揃える**のは、能力の見積もり
 * （`inferTier`）が同じ物差しで読めるようにするため。
 */
export function formatParameterCount(count: number | undefined): string | null {
  const n = positiveNumber(count);
  if (n === undefined) return null;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  return `${Math.round(n / 1e6)}M`;
}

/**
 * モデル名から大きさ（"12B"・"270M"）を読む。読めなければ null。
 *
 * 公開重みのモデルは名前に大きさが入っている（`qwen3-30b-a3b` など）。
 * さくらのAI（`ai/sakuraProvider.ts`）も同じ読み方をするので、そちらは
 * ここから出し直している。
 */
export function parseParameterSize(modelId: string): string | null {
  const match = modelId.match(/(\d+(?:\.\d+)?)\s*([BM])\b/i);
  if (!match) return null;
  return `${match[1]}${match[2].toUpperCase()}`;
}

/**
 * llama.cpp の server（llama-server）が `/v1/models` の各モデルに添える `meta`。
 *
 * 項目名は llama-server b12647 の実測に合わせてある（2026-11-23）。
 * **すべて任意**——LM Studio の `/v1/models` には `meta` 自体が無い。
 */
export interface LlamaServerModelMeta {
  /** 起動時に割り当てた文脈の長さ（`-c`）。全スロットの合計 */
  n_ctx?: number;
  /** 学習時の最大。**contextWindow には使わない**（`max_context_length` と同じ理由） */
  n_ctx_train?: number;
  /** パラメータ数（例 25233142046） */
  n_params?: number;
}

/** `/v1/models` の1件。名前の無い行は読み取りの段で捨ててある */
export interface OpenAiModelEntry {
  readonly id: string;
  readonly meta?: LlamaServerModelMeta;
}

/**
 * native API（`/api/v0/models`）が返すモデル1件。
 *
 * 項目名はLM Studio 0.4.21の実測に合わせてある。**すべて任意にしてある**
 * ——版によって欠ける項目があっても、欠けたぶんだけ設定値へ落ちればよく、
 * 例外にはしない。
 */
export interface LmStudioNativeModel {
  id?: string;
  /** `llm` / `vlm` / `embeddings` など */
  type?: string;
  /** `loaded` / `not-loaded` */
  state?: string;
  /** モデルが対応できる最大。**contextWindowには使わない** */
  max_context_length?: number;
  /** **いま読み込まれている長さ。** 読込済みのモデルにしか入らない */
  loaded_context_length?: number;
  /**
   * パラメータ数。**LM Studio は返さない。** llama-server の `meta.n_params` を
   * 写したときにだけ入る（`llamaServerModels`）
   */
  n_params?: number;
}

/**
 * `/v1/models` の答えを読む。**名前の無い行（空の名前を含む）は捨てる。**
 * 形が違えば空の一覧。
 */
export function parseOpenAiModelEntries(json: unknown): OpenAiModelEntry[] {
  if (!isRecord(json) || !Array.isArray(json.data)) return [];
  const entries: OpenAiModelEntry[] = [];
  for (const entry of json.data) {
    if (!isRecord(entry) || typeof entry.id !== "string" || entry.id === "") continue;
    entries.push({
      id: entry.id,
      ...(isRecord(entry.meta) ? { meta: entry.meta as LlamaServerModelMeta } : {}),
    });
  }
  return entries;
}

/**
 * `/api/v0/models`（LM Studio の自前の口）の答えを、名前ごとの表にする。
 * 形が違えば空の表（呼ぶ側は「口はあったが中身が無い」と扱う）。
 */
export function parseLmStudioNativeModels(
  json: unknown
): Map<string, LmStudioNativeModel> {
  const byId = new Map<string, LmStudioNativeModel>();
  if (!isRecord(json) || !Array.isArray(json.data)) return byId;
  for (const entry of json.data) {
    if (!isRecord(entry) || typeof entry.id !== "string" || entry.id === "") continue;
    byId.set(entry.id, entry as LmStudioNativeModel);
  }
  return byId;
}

/**
 * llama.cpp の server の `/v1/models` と `/props` から、大きさと読み込んだ長さを
 * native API と同じ形の表にする。何も補えなければ undefined（口が無いのと同じ扱い）。
 *
 * 長さは **`/props` のスロットあたりの長さ**を先に使う。`meta.n_ctx` は
 * 全スロットの合計で、`--parallel` で分けて起こすと1回の依頼で読める長さは
 * それより短い。`n_ctx_train`（学習時の最大）は使わない。
 */
export function llamaServerModels(
  modelsJson: unknown,
  propsJson: unknown
): Map<string, LmStudioNativeModel> | undefined {
  const entries = parseOpenAiModelEntries(modelsJson);
  const props = isRecord(propsJson) ? propsJson : undefined;
  const generation = isRecord(props?.default_generation_settings)
    ? props.default_generation_settings
    : undefined;
  const slotContext = positiveNumber(generation?.n_ctx);
  const byId = new Map<string, LmStudioNativeModel>();
  for (const entry of entries) {
    // **`/props` はサーバー全体で1つ。** 別名の合うモデルか、1つしか
    // 並んでいないときだけ当てる。複数のモデルを並べる起こし方で
    // 全部へ当てると、別のモデルの長さを使ってしまう
    const propsApplies = entries.length === 1 || props?.model_alias === entry.id;
    const length =
      (propsApplies ? slotContext : undefined) ?? positiveNumber(entry.meta?.n_ctx);
    const nParams = positiveNumber(entry.meta?.n_params);
    if (length === undefined && nParams === undefined) continue;
    byId.set(entry.id, {
      id: entry.id,
      // 長さが分かるのは、llama-server が読み込んで動かしているモデルだけ。
      // 分からないものは状況も「分からない」のまま
      ...(length !== undefined ? { state: "loaded", loaded_context_length: length } : {}),
      ...(nParams !== undefined ? { n_params: nParams } : {}),
    });
  }
  return byId.size > 0 ? byId : undefined;
}

/**
 * そのモデルが「いま実際に読み込まれている長さ」。分からなければ undefined。
 *
 * **`max_context_length` へ落とさない。** 未読込のモデルに 262144 と書いて
 * あっても、読み込むときに何を指定されるかはこちらからは分からない。
 * 大きく見積もると入力が黙って切り捨てられるので、分からないときは
 * 呼び出し側で設定値（作者が申告した値）へ落とす。
 */
export function loadedContextLength(
  entry: LmStudioNativeModel | undefined
): number | undefined {
  if (!entry || entry.state !== "loaded") return undefined;
  return positiveNumber(entry.loaded_context_length);
}

/** 1つのモデルについて、答えから分かること（設定へ落とす前の値） */
export interface LmStudioModelSummary {
  readonly id: string;
  readonly parameterSize: string | null;
  /** いま読み込まれている長さ。分からなければ undefined（呼ぶ側が設定値へ落とす） */
  readonly loadedContextLength?: number;
  /** モデルが対応できる最大。**表示と読み込みの指定にだけ使う** */
  readonly maxContextWindow?: number;
  /** 状況が取れない古い版では undefined（「未読込」と断じない） */
  readonly loaded?: boolean;
  /** 写真を読めるか（設計書6.117.4）。種別が取れなければ undefined */
  readonly imageInput?: boolean;
}

/** 1件ぶんの実情をまとめる（パソコン版の `describe` と同じ読み方） */
export function summarizeLmStudioModel(
  id: string,
  native?: LmStudioNativeModel
): LmStudioModelSummary {
  // llama-server が数えた値があればそちらを使う。`--alias` を付けないと
  // 名前は gguf の場所になり、名前からは読めないことがある
  const parameterSize = formatParameterCount(native?.n_params) ?? parseParameterSize(id);
  const loadedLength = loadedContextLength(native);
  const max = positiveNumber(native?.max_context_length);
  return {
    id,
    parameterSize,
    ...(loadedLength !== undefined ? { loadedContextLength: loadedLength } : {}),
    ...(max !== undefined ? { maxContextWindow: max } : {}),
    ...(native?.state !== undefined ? { loaded: native.state === "loaded" } : {}),
    ...(native?.type !== undefined ? { imageInput: native.type === "vlm" } : {}),
  };
}

/** 文章を書かせても返らない、埋め込み用のモデルか */
export function isLmStudioEmbeddingModel(
  id: string,
  native: LmStudioNativeModel | undefined
): boolean {
  // 名前と種別の二重の網にしてある——名前に embed が入らない
  // 埋め込みモデルもあり、逆に種別は古い版では取れない
  return /embed/i.test(id) || native?.type === "embeddings";
}

/**
 * `/v1/models` と（読めれば）`/api/v0/models` の答えから、選べるモデルの一覧を作る。
 * **埋め込み用のモデルは選ばせない。** 名前の順に並べる。
 *
 * `native` は `parseLmStudioNativeModels`（読めなければ `llamaServerModels`）の結果。
 */
export function parseLmStudioModels(
  modelsJson: unknown,
  native?: Map<string, LmStudioNativeModel>
): LmStudioModelSummary[] {
  return parseOpenAiModelEntries(modelsJson)
    .filter((entry) => !isLmStudioEmbeddingModel(entry.id, native?.get(entry.id)))
    .map((entry) => summarizeLmStudioModel(entry.id, native?.get(entry.id)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** `buildLmStudioChatBody` に渡すもの。設定はすべて呼ぶ側が解いた値で渡す */
export interface LmStudioChatBodyInput {
  readonly model: string;
  readonly system: string;
  readonly user: string;
  readonly images?: readonly ImageInput[];
  /** JSONスキーマ。渡せば `response_format` の `json_schema` で強制する */
  readonly schema?: unknown;
  readonly temperature?: number;
  /** **必須。** 呼ぶ側の見込み、無ければ設定の上限（パソコン版は `resolveMaxOutputTokens`） */
  readonly maxTokens: number;
  /** 思考を切るか。立てたときだけ切る指定を2つ添える */
  readonly disableThinking?: boolean;
}

/**
 * `/v1/chat/completions` に送る JSON を組み立てる（`stream: false`）。
 *
 * **パソコン版の `LmStudioProvider` もこれを呼ぶ。** 断られた指定を外して
 * 出し直すとき（`response_format`・`temperature`・`chat_template_kwargs`・
 * `reasoning_effort`）は、返した本文から欄を消して送り直す。
 */
export function buildLmStudioChatBody(
  input: LmStudioChatBodyInput
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: input.model,
    messages: [
      { role: "system", content: input.system },
      // 写真があれば `image_url` の部品を並べる（設計書6.117。無ければ文字列のまま）
      { role: "user", content: openAiUserContent(input.user, input.images) },
    ],
    temperature: input.temperature,
    max_tokens: input.maxTokens,
    stream: false,
  };
  if (input.schema) {
    body.response_format = {
      type: "json_schema",
      json_schema: {
        name: "novelai_result",
        strict: true,
        schema: toOpenAIJsonSchema(input.schema),
      },
    };
  }
  /*
    **思考を切る指定は、llama.cpp の server へ届く形で送る**（設計書6.24）。
    llama-server を思考ありで起こすと、gemma4 が思考で出力の枠を使い切り、
    本文が空のまま `finish_reason=length` で返った（b12647・gemma4:26b で実測、
    2026-11-23）。`enable_thinking` はチャットのひな形へ渡す値で、
    頼まれたとき（検知・抽出）だけ送る。
    **LM Studio はこの指定を黙って無視する**ので、`reasoning_effort: "none"` も
    添える。スキーマ付きの頼みで gemma4 が思考532字・12.1秒だったのが、
    思考0字・2.6秒になった（google/gemma-4-e4b・LM Studio で実測、2026-11-26）
  */
  if (input.disableThinking) {
    body.chat_template_kwargs = { enable_thinking: false };
    body.reasoning_effort = "none";
  }
  return body;
}

/** `parseLmStudioChatResponse` の答え */
export type LmStudioChatParse =
  | {
      readonly ok: true;
      readonly text: string;
      readonly finishReason?: string;
      /** 出力の上限で切れたか（`finish_reason === "length"`） */
      readonly truncated: boolean;
      readonly inputTokens: number;
      readonly outputTokens: number;
      /** 返ってこなければ undefined のまま（0 にしない） */
      readonly cachedInputTokens?: number;
    }
  | {
      readonly ok: false;
      /** `malformed`：選択肢が無い・形が違う。`empty`：本文が空 */
      readonly kind: "malformed" | "empty";
      /** 原因を追うための文（`finish_reason=…`）。ログへ残す */
      readonly detail?: string;
    };

/**
 * `/v1/chat/completions` の答え（JSON を読んだ値）を読む。
 * 文字列のままなら `JSON.parse` してから渡す（読めなければ `malformed` として扱う）。
 */
export function parseLmStudioChatResponse(json: unknown): LmStudioChatParse {
  const choices = isRecord(json) && Array.isArray(json.choices) ? json.choices : undefined;
  const choice = choices?.[0];
  if (!isRecord(choice)) return { ok: false, kind: "malformed" };
  const message = isRecord(choice.message) ? choice.message : undefined;
  const text = typeof message?.content === "string" ? message.content : "";
  const finishReason =
    typeof choice.finish_reason === "string" ? choice.finish_reason : undefined;
  if (!text.trim()) {
    return {
      ok: false,
      kind: "empty",
      detail: `finish_reason=${finishReason ?? "unknown"}`,
    };
  }
  const usage = isRecord(json) && isRecord(json.usage) ? json.usage : undefined;
  const details = isRecord(usage?.prompt_tokens_details)
    ? usage.prompt_tokens_details
    : undefined;
  return {
    ok: true,
    text,
    ...(finishReason !== undefined ? { finishReason } : {}),
    truncated: finishReason === "length",
    inputTokens: typeof usage?.prompt_tokens === "number" ? usage.prompt_tokens : 0,
    outputTokens:
      typeof usage?.completion_tokens === "number" ? usage.completion_tokens : 0,
    ...(typeof details?.cached_tokens === "number"
      ? { cachedInputTokens: details.cached_tokens }
      : {}),
  };
}
