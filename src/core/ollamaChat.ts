import type { GenerateParams, ImageInput } from "../ai/types";
import { ollamaUserMessage } from "./imageInput";
import { applyStreamLine, emptyStreamedChat, type StreamedChat } from "./ollamaStream";
import { countByteFallback, decodeByteFallback } from "./byteFallback";
import { contextSizeForPrompt } from "./contextSize";
import { isRecord } from "./isRecord";
import { readExpertCounts, type ModelExperts } from "./modelExperts";
import {
  findRepetition,
  repetitionStopMessage,
  salvageRepetition,
  type RepetitionStop,
} from "./repeatedElements";
import type { CharsPerTokenMeasurement } from "./sizeBudget";

/**
 * Ollama の `/api/chat` に送る中身の組み立てと、答えの読み取り（vscode に頼らない部品）。
 *
 * **パソコン版（`ai/ollamaProvider.ts`）とモバイル版が同じものを使う。**
 * 送る中身と読み取りの決まり（`num_ctx` を必ず明示・`format` にスキーマ・
 * `think` の扱い・繰り返しの救い・バイト表記の復元）を2か所に写すと、
 * 片方だけ直したときに「パソコンでは通るのにモバイルでは切れる」という
 * 形で食い違うため、ここ1か所に置く。
 *
 * **通信・設定の読み・ログ・中止・時計は持たない。** それは呼ぶ側の仕事で、
 * 設定の値は引数で受け、記録したいことは返り値で返す。ここから
 * `vscode`・`node:`・`core/logger.ts` へ届かないことは
 * `test/unit/cross/localLlmCoreReach.test.ts` が見張る。
 */

/**
 * モデル情報が取れなかったときのコンテキスト長。
 *
 * `/api/show` が失敗すると必要量を計算しても頭打ちの根拠が無い。
 * ここを従来の既定値と同じにしておけば、**取れないときは従来と同じ
 * 8192 に落ちるだけで、いまより悪くはならない。**
 */
export const UNKNOWN_CONTEXT_WINDOW = 8192;

/**
 * `/api/show` で長さが読めなかったときに置く値（従来の `showModel` と同じ）。
 */
const SHOW_FALLBACK_CONTEXT_WINDOW = 4096;

/**
 * 設定 `novelai.ollama.numCtx` の値を「指定あり／なし」へ直す。
 *
 * **0は「指定なし」。** 設定の説明にそう書いてあり、既定値でもある。
 * 設定を読むのは呼ぶ側（パソコン版は `configuredNumCtx`）で、ここは値だけ見る。
 */
export function numCtxFromSetting(raw: number | undefined): number | undefined {
  return raw !== undefined && raw > 0 ? raw : undefined;
}

/**
 * このモデルの実効の上限（設計書6.58.4）。
 *
 * **作者が `num_ctx` を決めているなら、それがこのモデルの上限である。**
 * 申告値をそのまま配ると、**送る直前の関所が見ている上限と、実際に送る
 * `num_ctx` が食い違う**——関所は申告の262,144と比べて「入る」と言うのに、
 * Ollamaへは指定の8,192で送るので、**入力が黙って切り捨てられる**
 * （0.22.14で塞いだのと同じ穴）。
 *
 * ここで1つにしておけば、**関所・チャンクの分割・送信の3つが揃う**。
 *
 * **指定のほうが大きいときは、申告値を超えない。** モデルが読めない量を
 * 「読める」と扱っても、切り捨てられるだけである。
 */
export function effectiveContextWindow(
  declared: number,
  configured: number | undefined
): number {
  if (configured === undefined || !Number.isFinite(configured)) return declared;
  if (configured <= 0) return declared;
  return Math.min(declared, configured);
}

/**
 * 今回送る `num_ctx` を決める。**必ず数を返す**（実装ルール6：明示しないと
 * 既定の短いコンテキストで動き、入力が黙って切り捨てられる）。
 *
 * 読み順は従来の `OllamaProvider` と同じ：
 * 呼び出し側の指定 → 作者の設定（0は無し）→ 送る文字列からの見積もり。
 *
 * **見積もりの段で使うモデルの上限は、呼ぶ側が渡す。** パソコン版は
 * 上の2つで決まらなかったときだけ `/api/show` を引く（往復を増やさない）ので、
 * そのときは `contextWindow` を渡さずに呼んでよい（上の段で決まる）。
 * 分からなければ `UNKNOWN_CONTEXT_WINDOW`（従来の 8192）で頭打ちにする。
 *
 * **出力の見込みは 見込み → 実上限 → 予備 の順**（設計書6.77の第2段）。
 *
 * 確保に使うのは `plannedOutputTokens`（`min(設定, 実測 ?? 8,192)`）
 * である。実上限（`maxOutputTokens`）のほうは、測っていないモデルでは
 * 設定値そのもの（既定16,384）なので、こちらで確保すると `num_ctx` が
 * 倍近くに育ち、非力な機械のメモリを食う——6.58.2で避けた副作用が
 * そのまま戻る。
 *
 * 実上限へ落ちるのは、見込みを渡してこない呼び出し（独り言の200など）
 * のためである。どちらも無ければ従来どおり `outputReserve`
 * （パソコン版は `OUTPUT_RESERVE_TOKENS`）。
 */
export function decideNumCtx(input: {
  /** 実際に送るプロンプトの文字数（system＋user） */
  promptChars: number;
  /** 呼び出し側が決めた値（測定・写真など）。あれば最優先 */
  callerNumCtx?: number;
  /** 作者の設定 `novelai.ollama.numCtx` の値（0・undefined は指定なし） */
  configuredNumCtx?: number;
  /** このモデルの実効の上限（`effectiveContextWindow` を通した値）。分からなければ undefined */
  contextWindow?: number;
  /** 呼び出し側の出力の見込み */
  plannedOutputTokens?: number;
  /** 呼び出し側の出力の実上限 */
  maxOutputTokens?: number;
  /** どちらも無いときに空けておく量（パソコン版は `OUTPUT_RESERVE_TOKENS`） */
  outputReserve: number;
  /** 字/トークンの実測。チャンクを決めたのと同じ台帳を渡す */
  measured?: CharsPerTokenMeasurement;
}): number {
  return (
    input.callerNumCtx ??
    numCtxFromSetting(input.configuredNumCtx) ??
    contextSizeForPrompt({
      promptChars: input.promptChars,
      outputTokens:
        input.plannedOutputTokens ?? input.maxOutputTokens ?? input.outputReserve,
      contextWindow: input.contextWindow ?? UNKNOWN_CONTEXT_WINDOW,
      measured: input.measured,
    })
  );
}

/**
 * その応答が「モデルを載せられなかった」ものか。
 *
 * 作者の報告（2026-08-30）：19GBの `gemma4:26b` で読める長さを測ろうとして
 * HTTP 500 と
 * `llama-server process has terminated: … failed to initialize the context: …
 * error loading model: vector` が返り、`bad_response` に丸められた結果、
 * 「出力上限とモデル設定を確認してください」という的外れな案内が出た。
 * 実際に要るのは「小さいモデルにする・文脈を短くする・メモリを空ける」である。
 *
 * **見るのは「読み込みに失敗した」と名指ししている定型文だけ**にする。
 * 原因（メモリ・壊れた重み・非対応）まで当てにいかない（CLAUDE.md 規則5）。
 * 詳しい理由はOllamaが本文に書いてくるので、`detail` に載せてログへ流す。
 */
export function isModelLoadFailure(detail: string): boolean {
  return [
    /error loading model/i,
    /failed to initialize the context/i,
    /llama_init_from_model/i,
    /llama-server process has terminated/i,
    /unable to load model/i,
    /requires more system memory/i,
    // 起動の途中でメモリを取れなかった（2026-12-06、0.40.21 でモデルを替えた直後に再現）
    /reported out-of-memory during startup/i,
  ].some((pattern) => pattern.test(detail));
}

/**
 * 応答の `error` 欄が「そのモデルが無い」を言っているか。
 * 直し方（モデルを取得する・名前を直す）がほかの失敗と違うので分ける。
 */
export function isModelNotFoundError(error: string): boolean {
  return /not found|no such model/i.test(error);
}

/**
 * 流しながら受け取る道を通るか（設計書6.63.1）。
 *
 * 設定（`novelai.ollama.streaming`）を読むのは呼ぶ側で、ここへは結果を渡す。
 * パソコン版は `ai/ollamaProvider.ts` の `willStreamChat` がこれを包む。
 * モバイル版は全部そろってから返す通信なので、`false` を渡す。
 */
export function willStreamChatWith(
  streamingOn: boolean,
  params: Pick<GenerateParams, "disableStreaming">
): boolean {
  return streamingOn && !params.disableStreaming;
}

/**
 * `think` に何を送るか。`undefined` なら**送らない**（モデルの既定に任せる）。
 *
 * **思考を流して見せられるときは、切らない**（作者の指摘、2026-09-07）。
 * 相談パネルは思考を受け取る口（`onThinking`）を渡しながら
 * `disableThinking: true` も送っており、Ollamaが `think: false` を受けて
 * 思考を1文字も返さないため、**「考えています…」のまま67秒間なにも
 * 流れなかった**。呼び出し側を直すのではなくここで決めるのは、
 * **流せるかどうかを知っているのがここだけ**だからである
 * （呼び出し側で `disableThinking: !canStream` と書くと、17か所ある
 * 呼び出しのどれかで必ず食い違う）。
 *
 * **流せないときは従来どおり切る。** 配布版には流す道が無いので、
 * ここを緩めると「見えない思考を待つぶんだけ遅くなる」だけになる。
 */
export function thinkOptionFor(
  params: Pick<GenerateParams, "disableThinking" | "onThinking">,
  streaming: boolean
): false | undefined {
  if (params.onThinking && streaming) return undefined;
  return params.disableThinking ? false : undefined;
}

/**
 * 生成に使えるモデルか。**埋め込み用のモデルを一覧に出さない**
 * （作者の報告「bge-m3 が出るが選んでも使えない」2026-08-30）。
 *
 * `bge-m3` は意味検索の索引づくりに使うモデル（`ai/ollamaEmbedding.ts`）で、
 * 文章を書かせても返らない。選べてしまうと、選んだあとで初めて失敗する。
 *
 * **判定は `capabilities` を主にする。** 生成できるモデルには必ず
 * `completion` が入る（実測、2026-08-30：qwen3・gemma3・gemma4 はすべて
 * `completion` を含み、`bge-m3` は `["embedding"]` だけ）。**モデル名を
 * 並べた一覧にはしない**——新しいモデルが次々出るため（CLAUDE.md 規則6）。
 *
 * `capabilities` が取れないとき（古い版・`/api/show` が失敗したとき）だけ、
 * **用途を表す語**で落とす。判断が付かないものは残す——一覧に余分が出る害より、
 * 使えるモデルが消える害のほうが大きい。
 */
export function isGenerationModel(
  name: string,
  capabilities: readonly string[] | undefined
): boolean {
  if (capabilities && capabilities.length > 0) {
    return capabilities.includes("completion");
  }
  return !/embed|rerank/i.test(name);
}

/** `/api/tags` の1件。読めた欄だけを持つ */
export interface OllamaTagEntry {
  readonly name: string;
  readonly size?: number;
  readonly parameterSize?: string;
  readonly quantizationLevel?: string;
  /** 新しい版の Ollama は一覧にも入れてくる。無い版もある */
  readonly capabilities?: string[];
}

/**
 * `/api/tags` の答えを読む。**名前の無い行は捨てる**（呼んでも使えない）。
 * 形が違えば空の一覧（モデルが無いのと同じ扱い）。
 */
export function parseOllamaTags(json: unknown): OllamaTagEntry[] {
  if (!isRecord(json) || !Array.isArray(json.models)) return [];
  const entries: OllamaTagEntry[] = [];
  for (const model of json.models) {
    if (!isRecord(model) || typeof model.name !== "string") continue;
    const details = isRecord(model.details) ? model.details : undefined;
    entries.push({
      name: model.name,
      ...(typeof model.size === "number" ? { size: model.size } : {}),
      ...(typeof details?.parameter_size === "string"
        ? { parameterSize: details.parameter_size }
        : {}),
      ...(typeof details?.quantization_level === "string"
        ? { quantizationLevel: details.quantization_level }
        : {}),
      ...(Array.isArray(model.capabilities)
        ? { capabilities: stringsOf(model.capabilities) }
        : {}),
    });
  }
  return entries;
}

/** `/api/show` から読んだモデルの実情 */
export interface OllamaShowInfo {
  /**
   * モデルが申告したコンテキスト長。読めなければ 4096（従来と同じ）。
   * **作者の `num_ctx` はまだ当てていない**——当てるのは `effectiveContextWindow`
   */
  readonly contextLength: number;
  readonly parameterSize: string | null;
  readonly capabilities: string[];
  /** 写真を読めるか（設計書6.117.4）。申告が無ければ undefined（分からない） */
  readonly imageInput?: boolean;
  /** 部品を分けたモデルの内訳（`core/modelExperts.ts`）。取れなければ undefined */
  readonly experts?: ModelExperts;
}

/**
 * `/api/show` の答えを読む。形がまるで違えば undefined（呼ぶ側で失敗として扱う）。
 *
 * **モデル情報は API から取る**（実装ルール6）。名前や長さを同梱しない。
 */
export function parseOllamaShow(json: unknown): OllamaShowInfo | undefined {
  if (!isRecord(json)) return undefined;
  const modelInfo = isRecord(json.model_info) ? json.model_info : {};
  // model_info のキーは "gemma4.context_length" のようにアーキ名が前置される。
  // モデルごとに変わるため、末尾一致で拾う。
  let contextLength = SHOW_FALLBACK_CONTEXT_WINDOW;
  for (const [key, value] of Object.entries(modelInfo)) {
    if (key.endsWith(".context_length") && typeof value === "number") {
      contextLength = value;
      break;
    }
  }
  const details = isRecord(json.details) ? json.details : undefined;
  const parameterSize =
    typeof details?.parameter_size === "string" ? details.parameter_size : null;
  const capabilities = Array.isArray(json.capabilities)
    ? stringsOf(json.capabilities)
    : [];
  /*
    **「大きいけれど速い型」かどうかも、ここで拾う**（`core/modelExperts.ts`）。

    同じ `model_info` に入っている（`gemma4.expert_count` など）ので、
    往復は増えない。取れないモデルでは undefined のままにする——
    **「部品を分けていない」と言い切らない**（分からないのとは違う）。
  */
  const experts = readExpertCounts(modelInfo);
  return {
    contextLength,
    parameterSize,
    capabilities,
    ...(capabilities.length > 0
      ? { imageInput: capabilities.includes("vision") }
      : {}),
    ...(experts !== undefined ? { experts } : {}),
  };
}

function stringsOf(values: readonly unknown[]): string[] {
  return values.filter((value): value is string => typeof value === "string");
}

/** `buildOllamaChatBody` に渡すもの。設定はすべて呼ぶ側が解いた値で渡す */
export interface OllamaChatBodyInput {
  readonly model: string;
  readonly system: string;
  readonly user: string;
  /** 写真（設計書6.117）。無ければ従来どおり文字だけ */
  readonly images?: readonly ImageInput[];
  /** JSONスキーマ。渡せば `format` に入り、形式が強制される（実装ルール6） */
  readonly schema?: unknown;
  readonly temperature?: number;
  /** **必須。** `decideNumCtx` で決めた値を渡す（実装ルール6） */
  readonly numCtx: number;
  /** 部品を分けたモデルが GPU からあふれたときだけ（`core/ollamaBatch.ts`） */
  readonly numBatch?: number;
  /**
   * 出力の上限。**普段は送らない**（設計書6.58.2）。測定と暴走の歯止めの
   * ときだけ、呼ぶ側が決めて渡す
   */
  readonly numPredict?: number;
  /** `thinkOptionFor` の結果。`false` なら思考を切る。undefined は送らない */
  readonly think?: false;
  /** 道具の定義（Ollama の形）。空なら送らない */
  readonly tools?: readonly unknown[];
  /** 既定は `false`（全部そろってから返す道） */
  readonly stream?: boolean;
}

/**
 * `/api/chat` に送る JSON を組み立てる。
 *
 * **パソコン版の `OllamaProvider` もこれを呼ぶ**ので、送る中身は1か所で決まる。
 * 鍵の並び（model・stream・messages・options・format・tools・think）も
 * 従来のまま保つ（ログや試験で本文を見比べたときに迷わないように）。
 */
export function buildOllamaChatBody(
  input: OllamaChatBodyInput
): Record<string, unknown> {
  const options: Record<string, unknown> = {
    temperature: input.temperature,
    // これを指定しないとOllamaは既定の短いコンテキストで動き、
    // 入力が黙って切り捨てられる。長文処理では必須。
    num_ctx: input.numCtx,
    ...(input.numBatch !== undefined ? { num_batch: input.numBatch } : {}),
  };
  if (input.numPredict !== undefined) options.num_predict = input.numPredict;

  const body: Record<string, unknown> = {
    model: input.model,
    stream: input.stream ?? false,
    messages: [
      { role: "system", content: input.system },
      // 写真があれば `images` に載せる（設計書6.117。無ければ従来どおり）
      ollamaUserMessage(input.user, input.images),
    ],
    options,
  };
  if (input.schema) {
    // Ollamaの構造化出力。スキーマを渡すとJSON形式を強制できる
    body.format = input.schema;
  }
  /*
    **空の配列は送らない**——「道具は無い」と明示する意味は無く、渡し忘れと
    区別が付かない送り方をモデルに見せる理由も無い。
  */
  if (input.tools && input.tools.length > 0) body.tools = input.tools;
  if (input.think !== undefined) body.think = input.think;
  return body;
}

/**
 * `/api/chat` の答え（`stream:false` の1件、または流す道を組み立て直したもの）。
 */
export interface OllamaChatResponse {
  /**
   * `tool_calls` は**形を検めずに `unknown` のまま持つ**（`durations` と同じ考え）。
   * 中身を揃えるのは `ai/toolCalls.ts` の `normalizeToolCalls` の仕事で、
   * ここで厳しく見ると、読めない1件のために応答ごと捨てることになる。
   */
  message?: { content?: string; thinking?: string; tool_calls?: unknown };
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  /*
    読み込み・書き出しにかかった時間（ナノ秒）。**型を検めずに `unknown` の
    まま持つ**——見積もりに使う参考値なので、変な値が来ても応答そのものを
    「形式が不正」として捨てない。読む側（`durationUsage`）が数だけ拾う
  */
  prompt_eval_duration?: unknown;
  eval_duration?: unknown;
  error?: string;
  /**
   * 同じ要素が続いたので、こちらから受け取りをやめた位置（流す道だけが
   * 入れる。Ollama の応答には無い欄。`core/repeatedElements.ts`）
   */
  repetitionStop?: RepetitionStop;
}

/** 応答の形が `OllamaChatResponse` として読めるか */
export function isOllamaChatResponse(value: unknown): value is OllamaChatResponse {
  if (!isRecord(value)) return false;
  if (value.error !== undefined && typeof value.error !== "string") return false;
  if (value.done_reason !== undefined && typeof value.done_reason !== "string") return false;
  if (
    value.prompt_eval_count !== undefined &&
    typeof value.prompt_eval_count !== "number"
  ) {
    return false;
  }
  if (value.eval_count !== undefined && typeof value.eval_count !== "number") {
    return false;
  }
  if (value.message === undefined) return true;
  if (!isRecord(value.message)) return false;
  return (
    (value.message.content === undefined || typeof value.message.content === "string") &&
    (value.message.thinking === undefined || typeof value.message.thinking === "string")
  );
}

/**
 * 流して受け取った断片の集まりを、`stream:false` の応答と同じ形にする。
 *
 * **思考は入れない**——流す道の思考は届くたびに呼ぶ側へ渡し済みで、
 * パソコン版の答えの形（`streamChat`）は従来から本文だけを持つ。
 */
export function streamedChatToResponse(state: StreamedChat): OllamaChatResponse {
  return {
    message: {
      content: state.content,
      // **道具だけを呼んだ手番は本文が空になる。** ここで落とすと、
      // 呼ばれたこと自体が受け取る側へ伝わらない
      ...(state.toolCalls ? { tool_calls: state.toolCalls } : {}),
    },
    done_reason: state.truncated ? "length" : "stop",
    error: state.error,
    eval_count: state.evalCount,
    prompt_eval_count: state.promptEvalCount,
    eval_duration: state.evalDuration,
    prompt_eval_duration: state.promptEvalDuration,
    ...(state.repetitionStop ? { repetitionStop: state.repetitionStop } : {}),
  };
}

/**
 * 同じ要素の繰り返しで止めた（または上限で切れた）答えを、切り戻して閉じる。
 *
 * - 流す道が止めた位置を持っていれば、それを使う
 * - 持っていなくても上限で切れていれば、全体から探す（流さない道の後始末）
 * - どちらでもなければ何もしない（書き切った答えには触らない）
 *
 * @returns 止めた位置と、閉じた答え（閉じられなければ `salvaged` は無い）
 */
export function salvageRepeatedElements(
  res: Pick<OllamaChatResponse, "repetitionStop" | "done_reason">,
  content: string
): { stop?: RepetitionStop; salvaged?: string } {
  const stop =
    res.repetitionStop ??
    (res.done_reason === "length" ? findRepetition(content) : undefined);
  if (!stop) return {};
  return { stop, salvaged: salvageRepetition(content, stop) };
}

/**
 * Ollama が申告した読み込み・書き出しの時間を、ミリ秒で `usage` へ足す形にする
 * （設計書6.8.19）。**正の数のときだけ入れる**——欄が無い・0・壊れた値は
 * 「測れていない」なので、欄ごと置かない（`usage` の形を変えない）。
 */
export function durationUsage(res: {
  prompt_eval_duration?: unknown;
  eval_duration?: unknown;
}): { inputDurationMs?: number; outputDurationMs?: number } {
  const toMs = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? value / 1_000_000
      : undefined;
  const inputDurationMs = toMs(res.prompt_eval_duration);
  const outputDurationMs = toMs(res.eval_duration);
  return {
    ...(inputDurationMs !== undefined ? { inputDurationMs } : {}),
    ...(outputDurationMs !== undefined ? { outputDurationMs } : {}),
  };
}

/** 答えの後始末の結果（`finishOllamaChat`） */
export interface OllamaChatOutcome {
  /** 繰り返しを切り戻し、バイト表記を戻した本文 */
  readonly text: string;
  readonly thinking?: string;
  readonly doneReason?: string;
  readonly evalCount?: number;
  readonly promptEvalCount?: number;
  /**
   * 途中で切れた答えか。**繰り返しから救えた回は切れたことにしない**
   * （機能の側は切り詰めの印を見ると解析せずに失敗へ数える）
   */
  readonly truncated: boolean;
  /** 繰り返しで止めた位置（救えたかどうかにかかわらず、止めたなら入る） */
  readonly repetitionStop?: RepetitionStop;
  /** 繰り返しを切り戻して閉じられたか */
  readonly repetitionSalvaged: boolean;
  /** 救えた回だけ入る（`GenerateResult.stoppedEarly` と同じ形） */
  readonly stoppedEarly?: {
    readonly reason: "repetition";
    readonly stoppedAt: number;
    readonly kept: number;
  };
  /** バイト表記（`<0xE5>…`）から戻した箇所の数 */
  readonly repairedBytes: number;
  readonly inputDurationMs?: number;
  readonly outputDurationMs?: number;
  /**
   * 呼ぶ側がログへ残すとよい文（繰り返しで止めたこと・バイト表記を戻したこと）。
   * **ここではログへ書かない**（ログの置き場は呼ぶ側が決める）
   */
  readonly notes: readonly string[];
}

/** 繰り返しで受け取りを止めたことを言う文。止めていなければ undefined */
export function repetitionNote(
  stop: RepetitionStop | undefined,
  salvaged: boolean
): string | undefined {
  if (!stop) return undefined;
  return salvaged
    ? repetitionStopMessage(stop)
    : `AIが同じ指摘を繰り返したため、${stop.stoppedAt}件目で受け取りを止めましたが、` +
        "それまでの答えを閉じられませんでした。";
}

/** バイト表記を戻したことを言う文。戻していなければ undefined */
export function byteRepairNote(repaired: number): string | undefined {
  return repaired > 0
    ? `バイト表記のまま返った文字を ${repaired} 箇所戻しました。`
    : undefined;
}

/**
 * 形の検めが済んだ答えの後始末（繰り返しの救い・バイト表記の復元・切れた見分け）。
 *
 * **パソコン版の `generateInner` もこれを通る**ので、判定は1か所で決まる。
 * 空の本文かどうかは見ない（呼ぶ側で、自分の失敗の形にして投げる）。
 */
export function finishOllamaChat(res: OllamaChatResponse): OllamaChatOutcome {
  /*
    **同じ要素の繰り返しを、切り戻して閉じる**（2026-10-10）。流す道は
    途中で止めた位置を持ってくる。流さない道は上限まで待つしかないが、
    上限で切れた答えから同じ形で救う
  */
  const received = res.message?.content ?? "";
  const repetition = salvageRepeatedElements(res, received);
  // 珍しい漢字が `<0xE5><0x9B><0xAE>` のようなバイト表記のまま
  // 返ることがある（実データで「囮」がそうなっていた）。
  // ここで戻さないと、そのまま資料ファイルへ保存されてしまう
  const raw = repetition.salvaged ?? received;
  const text = decodeByteFallback(raw);
  const repairedBytes = countByteFallback(raw);
  const notes = [
    repetitionNote(repetition.stop, Boolean(repetition.salvaged)),
    byteRepairNote(repairedBytes),
  ].filter(
    (note): note is string => note !== undefined
  );
  return {
    text,
    ...(res.message?.thinking !== undefined ? { thinking: res.message.thinking } : {}),
    ...(res.done_reason !== undefined ? { doneReason: res.done_reason } : {}),
    ...(res.eval_count !== undefined ? { evalCount: res.eval_count } : {}),
    ...(res.prompt_eval_count !== undefined
      ? { promptEvalCount: res.prompt_eval_count }
      : {}),
    truncated: repetition.salvaged
      ? false
      : res.done_reason === "length" || repetition.stop !== undefined,
    ...(repetition.stop ? { repetitionStop: repetition.stop } : {}),
    // 真偽は従来の判定と同じく「中身のある救い」で見る（空の救いは救えていない）
    repetitionSalvaged: Boolean(repetition.salvaged),
    ...(repetition.stop && repetition.salvaged
      ? {
          stoppedEarly: {
            reason: "repetition" as const,
            stoppedAt: repetition.stop.stoppedAt,
            kept: repetition.stop.kept,
          },
        }
      : {}),
    repairedBytes,
    ...durationUsage(res),
    notes,
  };
}

/** `parseOllamaChatResponse` の答え */
export type OllamaChatParse =
  | ({ readonly ok: true; readonly toolCalls?: unknown } & OllamaChatOutcome)
  | {
      readonly ok: false;
      /**
       * - `malformed`：JSON として読めない・形が違う
       * - `model_not_found`：Ollama が「そのモデルは無い」と言った
       * - `error`：Ollama がそのほかのエラー文を返した
       * - `empty`：本文が空（道具だけを呼んだ回を含む。`toolCalls` を見る）
       */
      readonly kind: "malformed" | "model_not_found" | "error" | "empty";
      /** 原因を追うための生の文（エラー文や応答の頭）。ログへ残す */
      readonly detail: string;
      readonly toolCalls?: unknown;
    };

/**
 * `/api/chat` の答えの**文字列**を読む。JSON 1つ（`stream:false`）でも、
 * 1行1件の NDJSON（流す道の全部）でも受ける。
 *
 * **全部そろった答えを受け取る呼ぶ側（モバイル版）のための入口。** 流す道の
 * 断片の取り込みは `core/ollamaStream.ts` の `applyStreamLine` をそのまま使い、
 * 後始末は `finishOllamaChat`——パソコン版と同じ判定である。
 *
 * NDJSON を後からまとめて読むときは、**末尾が空白だけの行で埋まっていたら
 * 切れたものとして扱う**（パソコン版の流す道は、そこで受け取りをやめて
 * 切り詰めの印を立てる。同じ答えを同じ扱いにするため）。
 */
export function parseOllamaChatResponse(text: string): OllamaChatParse {
  const res = readChatText(text);
  if (!res || !isOllamaChatResponse(res)) {
    return {
      ok: false,
      kind: "malformed",
      detail: text.slice(0, 500),
    };
  }
  if (res.error) {
    return {
      ok: false,
      kind: isModelNotFoundError(res.error) ? "model_not_found" : "error",
      detail: res.error,
    };
  }
  const outcome = finishOllamaChat(res);
  const toolCalls = res.message?.tool_calls;
  if (!outcome.text.trim()) {
    return {
      ok: false,
      kind: "empty",
      detail: JSON.stringify(res).slice(0, 500),
      ...(toolCalls !== undefined ? { toolCalls } : {}),
    };
  }
  return { ok: true, ...outcome, ...(toolCalls !== undefined ? { toolCalls } : {}) };
}

/** 文字列を `OllamaChatResponse` の候補へ。読めなければ undefined */
function readChatText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // 1つの JSON として読めなければ NDJSON とみなす（下へ）
  }
  const state: StreamedChat = emptyStreamedChat();
  let anyLine = false;
  for (const line of trimmed.split("\n")) {
    if (!line.trim()) continue;
    try {
      JSON.parse(line.trim());
    } catch {
      // 読めない行が混ざっていたら NDJSON でもない。黙って捨てると、
      // 壊れた答えの一部だけを「正しい答え」として渡すことになる
      return undefined;
    }
    anyLine = true;
    applyStreamLine(state, line);
  }
  if (!anyLine) return undefined;
  if (state.whitespaceRunaway) state.truncated = true;
  const res = streamedChatToResponse(state);
  // 流す道と違い、思考は届くたびに渡す相手がいないので答えに添える
  if (state.thinking !== undefined && res.message) {
    res.message.thinking = state.thinking;
  }
  return res;
}
