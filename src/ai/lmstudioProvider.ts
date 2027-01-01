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
import { aiCallLog, logLine } from "../core/logger";
import {
  resolveContextWindow,
  DEFAULT_TIMEOUT_SECONDS,
  resolveTimeoutMs,
  type ContextWindowSource,
} from "../core/modelTuning";
import { customEndpointNotice } from "../core/endpointNotice";
import {
  buildLmStudioChatBody,
  isLmStudioEmbeddingModel,
  llamaServerModels,
  loadedContextLength,
  parseLmStudioChatResponse,
  parseLmStudioNativeModels,
  parseOpenAiModelEntries,
  summarizeLmStudioModel,
  type LmStudioNativeModel,
} from "../core/lmstudioChat";
import {
  asContextOverflowError,
  isUnsupportedParameter,
} from "./openaiProvider";
/*
  **vscode に頼らない部品は `core/lmstudioChat.ts` へ移した**（モバイル版と分け合う）。
  これまでここから読んでいた呼び出し側のために、同じ名前で出し直す
*/
export { formatParameterCount } from "../core/lmstudioChat";

/**
 * LM Studio アダプタ（設計書6.24）。
 *
 * 作者の依頼（2026-08-23）：「使用可能なAIにLM studioを追加できますか？」。
 *
 * ## Ollamaと同じ立ち位置、さくらと同じ形
 *
 * **手元で動く。無料で、原稿を外へ送らない**——Ollamaと同じ性質である。
 * ただし口は**OpenAI互換**（`/v1/chat/completions`）なので、実装は
 * さくらのAI Engineとほぼ同じ形になる。**Ollama用の `num_ctx` は無い。**
 *
 * ## APIキーは要らない
 *
 * LM Studioのサーバは手元で動いており、認証を持たない。**入力欄を出さない。**
 * 「キーが要るのでは」と作者を迷わせるだけである。
 *
 * ## コンテキスト長は、まずLM Studioに聞く
 *
 * LM Studioは**OpenAI互換ではない自前の口**（`/api/v0/models`）を持っており、
 * そこには**実際に読み込んだ長さ**（`loaded_context_length`）が入っている
 * （この機械の0.4.21で実測、2026-08-27）。読めたらそれを使う。
 *
 * 設定値（`novelai.lmstudio.contextWindow`）は作者が手で合わせるものなので、
 * 既定の8192のまま忘れられていると、131072で読み込んでいるのにモデル選択が
 * 「文脈 8k」と出る——**設定値を表示していただけ**だった（作者の報告、
 * 2026-08-27）。読めないとき（口が無い古い版、未読込のモデル）は、
 * これまでどおり設定値を使う。**取れなくても悪くはならない。**
 *
 * **`max_context_length` は使わない。** そちらはモデルが対応できる最大で、
 * 実際に何で読み込まれたかとは別物である。実際より大きい想定は
 * 「入力が黙って切り捨てられる」そのもので、エラーにならないぶん
 * 「AIが後半を読んでいない」という形でしか現れない。
 *
 * ## 大きさはモデル名から読む
 *
 * LM Studioが動かすのは**公開重みのモデル**で、名前に大きさが入っている
 * （`qwen3-30b-a3b` など）。Ollamaと同じ物差しで能力を見積もる。
 * **「手元で動く＝非力」でも「最新だから最上位」でもない。**
 *
 * ## llama.cpp の server もこの欄でつなぐ（2026-11-23）
 *
 * 口は同じOpenAI互換なので、接続先を `http://127.0.0.1:8080/v1` などへ
 * 向ければ動く。LM Studio の自前の口（`/api/v0/models`）が無いときだけ、
 * llama-server の `/v1/models` の `meta` と `/props` から大きさと長さを補う
 * （`readLlamaServerModels`）。
 */

/**
 * LM Studioの既定の接続先。
 *
 * **export しているのは、起動の導線（`features/aiConnectivity.ts`）が
 * 同じ値を要るため。** 写しを作ると、片方だけ直したときに
 * 「起動したポートと、話しかけるポートが違う」という形で表に出る。
 */
export const DEFAULT_ENDPOINT = "http://localhost:1234/v1";
const LABEL = "LM Studio";

/**
 * コンテキスト長の決め方（設計書6.77の第2段）。
 *
 * **AIチューニングの台帳を先に見る**（設計書6.49）。測って分かった値の
 * ほうが、手で書いた当て推量より確かである。
 *
 * **下限を置かない**（`minimum: 0`）。この設定は「LM Studioが読み込んだ
 * 長さを読み取れない古い版のための予備」なので、作者が2,048と書いたなら
 * そのとおり読み込んだということである。ChatGPT・さくらのように
 * 1,024未満を捨てると、小さく読み込んだモデルで黙って切り捨てが起きる。
 *
 * export しているのは、3社ぶんの読み順を試験が突き合わせるため。
 */
export const LMSTUDIO_CONTEXT_WINDOW: ContextWindowSource = {
  settingKey: "lmstudio.contextWindow",
  fallback: 8192,
  minimum: 0,
};

/**
 * LM Studioの接続先。末尾の `/` は落とす。
 *
 * **読み方をここ1つに寄せている。** 起動の導線（`aiConnectivity.ts`）と
 * 導入案内（`setupLmStudio.ts`）とモデル読み込み（`lmstudioModelLoad.ts`）が
 * 同じ値を要る。写しを作ると、起動したポートと話しかけるポートが食い違う。
 */
export function lmstudioEndpoint(): string {
  const configured = vscode.workspace
    .getConfiguration("novelai")
    .get<string>("lmstudio.endpoint", DEFAULT_ENDPOINT)
    .trim();
  return (configured || DEFAULT_ENDPOINT).replace(/\/+$/, "");
}

/** native API のモデル1件（形と読み方は `core/lmstudioChat.ts`） */
type NativeModelEntry = LmStudioNativeModel;

export class LmStudioProvider implements AIProvider {
  readonly id = "lmstudio" as const;
  readonly displayName = "LM Studio（ローカル）";

  /** 手元で動くので課金されない。Ollamaと同じ扱い */
  readonly isPaid = false;

  private readonly modelCache = new Map<string, ModelInfo>();

  /**
   * native APIが読めなかったことを、もうログへ書いたか。
   *
   * **毎回は書かない。** 一覧を引くたびに同じ行が積み上がると、
   * ほかの失敗が埋もれる（この口が無い版では必ず失敗し続ける）。
   */
  private nativeFailureLogged = false;

  private get endpoint(): string {
    return lmstudioEndpoint();
  }

  /**
   * 作者が申告したコンテキスト長。台帳（AIチューニング）→ 設定 → 既定 の順。
   *
   * **「いま読み込まれている長さ」には勝たせない**（呼び出し側を参照）。
   * LM Studioは読み込むときに長さを指定するので、8192で読み込んだモデルへ
   * 「測ったら131072だった」を当てると、そのぶん黙って切り捨てられる。
   */
  private contextWindowFor(model: string): number {
    return resolveContextWindow(this.id, model, LMSTUDIO_CONTEXT_WINDOW);
  }

  /**
   * native APIの場所。
   *
   * 設定に入っているのはOpenAI互換の口（`…/v1`）なので、**末尾の `/v1` を
   * 落として**同じサーバの別の口を組み立てる。作者に2つ目のURLを設定させない。
   */
  private get nativeModelsUrl(): string {
    return `${this.endpoint.replace(/\/v1$/, "")}/api/v0/models`;
  }

  /** 1回の呼び出しで待つミリ秒。台帳（AIチューニング）→ 設定 → 既定 の順 */
  private requestTimeoutMs(model: string): number {
    return resolveTimeoutMs(this.id, model, DEFAULT_TIMEOUT_SECONDS);
  }

  /**
   * 呼べる状態か。
   *
   * **サーバが動いているかで決める。** APIキーが無いので、
   * 「設定済みか」を問う意味がない。
   */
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
            "LM Studioに接続できましたが、読み込まれているモデルがありません。" +
            "LM Studioでモデルを読み込んでから、もう一度お試しください。",
          modelCount: 0,
        };
      }
      return {
        ok: true,
        message:
          `LM Studioに接続しました（モデル ${models.length} 件）` +
          customEndpointNotice(lmstudioEndpoint(), DEFAULT_ENDPOINT),
        modelCount: models.length,
      };
    } catch (error) {
      // **「起動していない」がいちばん多い。** そこを最初に言う
      return {
        ok: false,
        message:
          `LM Studioに接続できませんでした（${this.endpoint}）。` +
          "LM Studioを起動し、左の「Developer」からローカルサーバーを開始してください。" +
          `\n${error instanceof Error ? error.message : String(error)}`,
        kind: error instanceof AIError ? error.kind : undefined,
      };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const response = await fetchJson<unknown>({
      url: `${this.endpoint}/models`,
      timeoutMs: 15000,
      label: LABEL,
      // 手元のAIは VS Code の差し替えた fetch を通さない（`fetchTimeouts.ts`）
      local: true,
    });
    // 読み込んだ長さと種別は、OpenAI互換の口では返らない。別の口で補う
    const native = await this.readNativeModels();

    const infos: ModelInfo[] = [];
    // 名前の無い行は読み取りの段（`parseOpenAiModelEntries`）で捨ててある
    for (const entry of parseOpenAiModelEntries(response)) {
      const id = entry.id;
      // **埋め込み用のモデルは選ばせない。** 文章を書かせても返らない
      // （名前と種別の二重の網。`isLmStudioEmbeddingModel`）
      const nativeEntry = native?.get(id);
      if (isLmStudioEmbeddingModel(id, nativeEntry)) continue;
      infos.push(this.describe(id, nativeEntry));
    }
    infos.sort((a, b) => a.id.localeCompare(b.id));
    return infos;
  }

  async getModel(id: string): Promise<ModelInfo | undefined> {
    const nativeEntry = (await this.readNativeModels())?.get(id);
    const loaded = loadedContextLength(nativeEntry);

    const cached = this.modelCache.get(id);
    if (cached) {
      // 読み込んだ長さが取れたモデルは、そちらが実際の値なので優先する。
      // 取れないモデルにだけ「設定を直したら次から効く」を残す
      return {
        ...cached,
        contextWindow: loaded ?? this.contextWindowFor(id),
        // **読み込み状況は写しを使わない。** 拡張機能がこのあとモデルを
        // 読み込むので、一覧を引いた時点の「未読込」はすぐ古くなる
        loaded:
          nativeEntry?.state === undefined
            ? cached.loaded
            : nativeEntry.state === "loaded",
      };
    }
    return this.describe(id, nativeEntry);
  }

  /**
   * いま読み込まれているモデルの長さ。導入案内（`setupLmStudio.ts`）が
   * 入力欄の初期値に使う。読めなければ undefined。
   *
   * **複数読み込まれているときは、いちばん短いものを返す。** この設定値は
   * 全モデル共通の予備なので、長いほうに合わせると短いモデルを選んだときに
   * 入力が黙って切り捨てられる。
   */
  async readLoadedContextWindow(): Promise<number | undefined> {
    const native = await this.readNativeModels();
    if (!native) return undefined;

    let shortest: number | undefined;
    for (const entry of native.values()) {
      // 埋め込みモデルは選ばせないので、長さの基準にもしない
      if (entry.type === "embeddings") continue;
      const length = loadedContextLength(entry);
      if (length === undefined) continue;
      if (shortest === undefined || length < shortest) shortest = length;
    }
    return shortest;
  }

  /**
   * そのモデルの読み込み状況。取れなければ undefined。
   *
   * **拡張機能からモデルを読み込む**（`lmstudioModelLoad.ts`）ために要る。
   * 未読込なら、こちらが文脈の長さを指定して読み込ませたい——JITに任せると
   * LM Studio側の既定の短い長さで載り、作者には「文脈 8k」としか見えない
   * （作者の報告、2026-08-29）。
   *
   * 取り方は `readNativeModels` に寄せてある（写しを作らない）。
   */
  async readModelLoadState(id: string): Promise<
    | {
        loaded: boolean;
        /** モデルが対応できる最大。**読み込むときの指定にだけ使う** */
        maxContextLength?: number;
        /** いま読み込まれている長さ。未読込なら undefined */
        loadedContextLength?: number;
      }
    | undefined
  > {
    const entry = (await this.readNativeModels())?.get(id);
    // **状況の分からない項目を「未読込」と断じない。** llama-server から
    // 大きさだけ読めたときは state が無い。未読込と返すと、LM Studio の口で
    // 読み込ませに行ってしまう
    if (!entry || entry.state === undefined) return undefined;
    return {
      loaded: entry.state === "loaded",
      maxContextLength: summarizeLmStudioModel(id, entry).maxContextWindow,
      loadedContextLength: loadedContextLength(entry),
    };
  }

  /**
   * モデルごとの実情をLM Studio自身に聞く。取れなければ undefined。
   *
   * **失敗を例外にしない。** この口を持たない古い版でも、これまでどおり
   * 設定値で動き続ける（読めれば良くなるだけで、読めなくても悪くならない）。
   */
  private async readNativeModels(): Promise<
    Map<string, NativeModelEntry> | undefined
  > {
    try {
      const response = await fetchJson<unknown>({
        url: this.nativeModelsUrl,
        // `/v1/models` と同じ。手元のサーバなので、待つとしても一瞬
        timeoutMs: 15000,
        label: LABEL,
        local: true,
      });
      return parseLmStudioNativeModels(response);
    } catch (error) {
      // **LM Studio の口が無いときだけ** llama-server の口で補う（設計書6.24）。
      // LM Studio の口が読めるときに混ぜると、同じモデルの長さが2か所から来る
      const fallback = await this.readLlamaServerModels();
      if (!this.nativeFailureLogged) {
        this.nativeFailureLogged = true;
        logLine(
          `LM Studio：${this.nativeModelsUrl} から読み込み状況を取得できませんでした。` +
            (fallback
              ? "/v1/models の meta と /props から補います"
              : "設定のコンテキスト長を使います") +
            `（${error instanceof Error ? error.message : String(error)}）。`
        );
      }
      return fallback;
    }
  }

  /**
   * llama.cpp の server（llama-server）から、大きさと読み込んだ長さを読む。
   * 読めなければ undefined。
   *
   * **失敗を例外にしない**（`readNativeModels` と同じ決まり）。LM Studio の
   * 古い版も、この口を持たないので undefined になり、これまでどおり動く。
   *
   * 長さは **`/props` のスロットあたりの長さ**を先に使う。`meta.n_ctx` は
   * 全スロットの合計で、`--parallel` で分けて起こすと1回の依頼で読める長さは
   * それより短い。`n_ctx_train`（学習時の最大）は使わない。
   */
  private async readLlamaServerModels(): Promise<
    Map<string, NativeModelEntry> | undefined
  > {
    const base = this.endpoint.replace(/\/v1$/, "");
    let models: unknown;
    try {
      models = await fetchJson<unknown>({
        url: `${this.endpoint}/models`,
        timeoutMs: 15000,
        label: LABEL,
        local: true,
      });
    } catch {
      return undefined;
    }
    let props: unknown;
    try {
      props = await fetchJson<unknown>({
        url: `${base}/props`,
        timeoutMs: 15000,
        label: LABEL,
        local: true,
      });
    } catch {
      // 無くても meta だけで補える
      props = undefined;
    }
    // 当て方（スロットあたりの長さ・別名の照合）は `core/lmstudioChat.ts`。
    // 何も補えなければ、口が無いのと同じ扱い（これまでどおり）
    return llamaServerModels(models, props);
  }

  private describe(id: string, native?: NativeModelEntry): ModelInfo {
    // 読み方（大きさ・読み込んだ長さ・種別）は `core/lmstudioChat.ts` の
    // `summarizeLmStudioModel`。モバイル版も同じ読み方をする
    const summary = summarizeLmStudioModel(id, native);
    const parameterSize = summary.parameterSize;
    const info: ModelInfo = {
      id,
      displayName: id,
      // 読み込んだ長さが分かればそれが実際の値。
      // 分からなければ、測った値（AIチューニング）か作者の申告へ落とす
      contextWindow: summary.loadedContextLength ?? this.contextWindowFor(id),
      parameterSize,
      capabilities: ["JSON強制"],
      // 写真を読めるか（設計書6.117.4）。種別が取れなければ「分からない」のまま
      ...(summary.imageInput !== undefined ? { imageInput: summary.imageInput } : {}),
      // 公開重みのモデルなので、Ollamaと同じ物差しで測る
      tier: inferTier(parameterSize, "ollama"),
      // **表示のためだけに持つ。** 未読込のモデルに「文脈 8k」と出ると
      // 実際より小さく見えるが、`contextWindow` へ入れると今度は
      // 実際より大きい想定で送ってしまう（設定値のままにする）
      maxContextWindow: summary.maxContextWindow,
      // 状況が取れない古い版では undefined のまま（「未読込」と断じない）
      loaded: summary.loaded,
    };
    this.modelCache.set(id, info);
    return info;
  }

  /**
   * 独り言（`core/chatter.ts`）が「いま話しかけてよいか」を見るので、
   * 依頼のあいだは仕事中の印を立てる（`ollamaProvider.ts` と同じ形）。
   *
   * **手元のAIは、どれも立てる。** 以前はOllamaにだけ入れており、
   * 「独り言は無料の手元AIでしか動かないので他は要らない」と書いてあったが、
   * **LM Studioはまさにその手元の無料AIである**（0.18.0で足したときに
   * 見落とした）。印が無いと、抽出の最中に独り言が割り込み、30秒の
   * 締め切りで必ず時間切れになる。
   */
  async generate(params: GenerateParams): Promise<GenerateResult> {
    return withAiWork(() => this.generateInner(params));
  }

  private async generateInner(
    params: GenerateParams
  ): Promise<GenerateResult> {
    /*
      **`params.tools`（道具の定義）と `onToolCall` は、ここでは見ない。**

      渡ってくるのは Ollama の形（`prompts/contradictionCheck.ts`）なので、
      そのままでは送れない。知らない欄を送って要求ごと弾かれるより、黙って
      無視して従来どおり答えさせるほうがよい——**道具は答えの質を上げる
      添え物**で、本体はプロンプトの段のほうにある（無くても成り立つ）。
    */
    const started = Date.now();

    /*
      組み立ては `core/lmstudioChat.ts` の `buildLmStudioChatBody`（モバイル版と
      同じ部品）。json_schema・思考を切る指定2つ（llama.cpp の server へ届く
      `chat_template_kwargs` と、LM Studio が読む `reasoning_effort`）もそこで決める
    */
    const body = buildLmStudioChatBody({
      model: params.model,
      system: params.systemPrompt,
      user: params.userPrompt,
      images: params.images,
      schema: params.jsonSchema,
      temperature: params.temperature,
      // **呼び出し側の見込みを尊重する**（設計書6.77の第2段）。
      // 渡されない呼び出しはこれまでどおり設定値で送る
      maxTokens: params.maxOutputTokens ?? resolveMaxOutputTokens(),
      disableThinking: params.disableThinking,
    });

    // **断られた指定だけを外して出し直す。**
    // どれが駄目かをエラー文から当てにいかず、1つずつ外して試す。
    // LM Studioは読み込んだモデルと版によって受ける指定が変わる。
    // 回数は「外せる指定の数＋1」（形式の強制・温度・思考の指定2つ）
    let response: unknown;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        response = await this.post(body, params.model, params.signal);
        break;
      } catch (error) {
        // **モデルが載らないのは、指定の問題ではない。** 指定を外して
        // 出し直しても同じところで落ちるので、ここで打ち切る
        const loadFailure = toModelLoadError(error, params.model);
        if (loadFailure) throw loadFailure;

        // **上限超えも、指定の問題ではない。** 読み込んだ文脈の長さを
        // 超えたときも400で返るので、種別を分けて呼び出し側が刻み直せる
        // ようにする（判定はOpenAI互換の3つで共通。写しを作らない）
        const overflow = asContextOverflowError(error, LABEL);
        if (overflow) throw overflow;

        if (
          body.response_format !== undefined &&
          isUnsupportedParameter(error, "response_format")
        ) {
          // 形式の強制が効かないだけで、応答は使える
          delete body.response_format;
          // 呼び出した作品のログへ（`aiCallLog`。待つあいだに別の作品が開かれても紛れない）
          aiCallLog(params.meta).line(
            "LM Studio：JSON形式の強制が受け付けられなかったため、外して再試行します。"
          );
          continue;
        }
        if (
          body.temperature !== undefined &&
          isUnsupportedParameter(error, "temperature")
        ) {
          delete body.temperature;
          continue;
        }
        if (
          body.chat_template_kwargs !== undefined &&
          isUnsupportedParameter(error, "chat_template_kwargs")
        ) {
          // 思考を切れないだけで、応答は使える（思考の長い答えになりうる）
          delete body.chat_template_kwargs;
          aiCallLog(params.meta).line(
            "LM Studio：思考を切る指定が受け付けられなかったため、外して再試行します。"
          );
          continue;
        }
        if (
          body.reasoning_effort !== undefined &&
          isUnsupportedParameter(error, "reasoning_effort")
        ) {
          // 思考を切れないだけで、応答は使える（思考の長い答えになりうる）
          delete body.reasoning_effort;
          aiCallLog(params.meta).line(
            "LM Studio：思考の量の指定が受け付けられなかったため、外して再試行します。"
          );
          continue;
        }
        throw error;
      }
    }
    if (!response) {
      throw new AIError(
        "LM Studioへの要求が受け付けられませんでした。",
        "bad_response"
      );
    }

    // 読み方は `core/lmstudioChat.ts` の `parseLmStudioChatResponse`
    const parsed = parseLmStudioChatResponse(response);
    if (!parsed.ok) {
      if (parsed.kind === "malformed") {
        throw new AIError(
          "LM Studioから形式が不正な応答が返りました。",
          "bad_response"
        );
      }
      throw new AIError("AIから空の応答が返りました。", "bad_response", parsed.detail);
    }

    return {
      text: parsed.text,
      usage: {
        inputTokens: parsed.inputTokens,
        outputTokens: parsed.outputTokens,
        // 返ってこなければ undefined のまま（`?? 0` にしない）
        cachedInputTokens: parsed.cachedInputTokens,
      },
      truncated: parsed.truncated,
      elapsedMs: Date.now() - started,
    };
  }

  private async post(
    body: Record<string, unknown>,
    // **待ち時間はモデルごとに違う**ので、名前を明示的に受け取る
    // （`body.model` から読み取ると、型の無い場所に依存が生まれる）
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
      /*
        **手元の口で投げる**（設計書6.63。2026-09-23）。まとめて受け取る形なので、
        応答の頭は生成が全部終わってから届く。VS Code の差し替えた fetch を
        通すと、延ばした待ち時間が捨てられて300秒で切られる（`fetchTimeouts.ts`）
      */
      local: true,
    });
  }
}

/** 応答本文から読み取るLM Studioの説明の上限。通知に収まる長さにする */
const LOAD_FAILURE_REASON_LIMIT = 300;

/**
 * 「モデルを読み込めなかった」失敗なら、理由を添えた `AIError` にして返す。
 * それ以外の失敗なら undefined（呼び出し側でこれまでどおり扱う）。
 *
 * **HTTP 400 を「要求の形が悪い」と決めつけない。** LM Studioは読み込みに
 * 失敗したときも400を返し、`bad_response` に丸めると
 * 「出力上限とモデル設定を確認してください」という見当外れの案内になる。
 * 実際に返ってきたのは次のような本文である（この機械で実測、2026-08-29）。
 *
 * > Failed to load model "google/gemma-4-12b-qat". Error: Model loading was
 * > stopped due to insufficient system resources. …requires approximately
 * > 44.87 GB of memory…
 *
 * **原因も直し方もLM Studio自身が言っている。** ここで捨てず、そのまま
 * 作者へ渡す（英文のままなのは、訳すと必要な数字や設定名が消えるため）。
 */
function toModelLoadError(error: unknown, model: string): AIError | undefined {
  if (!(error instanceof AIError)) return undefined;
  const detail = error.detail ?? "";
  if (!detail.includes("Failed to load model")) return undefined;

  const parts = [`LM Studio がモデル「${model}」を読み込めませんでした。`];
  if (/insufficient system resources/i.test(detail)) {
    parts.push(
      "メモリ不足の見込みで読み込みを中止しました（LM Studio の安全装置）。"
    );
  }
  parts.push(`LM Studio の説明：${extractLoadFailureReason(detail)}`);

  return new AIError(parts.join(""), "model_load_failed", detail);
}

/**
 * 応答本文からLM Studioの説明だけを取り出す。
 *
 * OpenAI互換の形（`{"error":{"message":…}}`）で返るが、**JSONとして
 * 読めなくても諦めない**——本文は500字で切られており、長い説明では
 * 途中で切れて構文が壊れる。読めなければ本文をそのまま使う。
 */
function extractLoadFailureReason(detail: string): string {
  let reason = detail;
  try {
    const parsed = JSON.parse(detail) as { error?: { message?: string } };
    if (typeof parsed.error?.message === "string") {
      reason = parsed.error.message;
    }
  } catch {
    // 壊れたJSONは黙って本文のまま使う。ここで例外を出すと、
    // 本来伝えたい「読み込めなかった」ごと消える
  }
  return reason.trim().slice(0, LOAD_FAILURE_REASON_LIMIT);
}
