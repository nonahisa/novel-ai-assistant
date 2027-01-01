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
import { normalizeToolCalls, toolFollowUpMessages } from "./toolCalls";
import { type ModelExperts } from "../core/modelExperts";
import {
  buildOllamaChatBody,
  decideNumCtx,
  effectiveContextWindow,
  finishOllamaChat,
  isGenerationModel,
  isModelLoadFailure,
  isModelNotFoundError,
  isOllamaChatResponse,
  numCtxFromSetting,
  parseOllamaShow,
  parseOllamaTags,
  repetitionNote,
  byteRepairNote,
  streamedChatToResponse,
  thinkOptionFor,
  willStreamChatWith,
  type OllamaChatResponse,
} from "../core/ollamaChat";
import { keepLoadedContext } from "../core/contextSize";
import { decideOllamaNumBatch, needsResidencyCheck } from "../core/ollamaBatch";
import { isSplitAcrossCpu, parseOllamaPs } from "../core/gpuLoad";
import { describeFetchFailure, isFetchTimeout } from "./httpClient";
import { localFetch } from "./fetchTimeouts";
import {
  applyStreamLine,
  emptyStreamedChat,
  streamingEnabled,
  takeCompleteLines,
} from "./ollamaStream";
/*
  **vscode に頼らない部品は `core/ollamaChat.ts` へ移した**（モバイル版と分け合う）。
  これまでここから読んでいた呼び出し側のために、同じ名前で出し直す
*/
export {
  effectiveContextWindow,
  isGenerationModel,
  isModelLoadFailure,
  thinkOptionFor,
} from "../core/ollamaChat";
// 出力の見込みは**関所と同じ値**を使う（設計書6.27.10）。ここだけ別の値を
// 持つと「関所は通ったのに num_ctx が足りない」という食い違いになる
import { OUTPUT_RESERVE_TOKENS } from "./contextGuard";
import { resolveFeatureOutputCap } from "./outputLimit";
import { featureOutputTuningRaw } from "../core/featureOutputTokens";
import { withOutputMargin } from "../core/outputCeiling";

/**
 * 流す道の締め切り（`OllamaProvider.outputDeadline`）。
 *
 * `ms` を過ぎ、**かつ**流れた出力が `allowanceTokens` を越えたときだけ切る。
 */
interface OutputDeadline {
  readonly ms: number;
  readonly allowanceTokens: number;
}
import { aiCallLog, logLine, type WorkLog } from "../core/logger";

/**
 * 読み込みの失敗のあと、送り直すまでに待つ時間。前のモデルがメモリを返し終えるのを少し待つ
 * （再現では待たずに送り直しても通ったので、長くは待たない）
 */
const OLLAMA_LOAD_RETRY_DELAY_MS = 1_000;
import { withAiWork } from "../core/aiActivity";
import {
  modelTuning,
  modelTuningRaw,
  preferMeasuredContextWindow,
  DEFAULT_TIMEOUT_SECONDS,
  resolveTimeoutMs,
} from "../core/modelTuning";
import { customEndpointNotice } from "../core/endpointNotice";

const DEFAULT_ENDPOINT = "http://localhost:11434";

/**
 * 実測を使ったことは、モデルごとに1度だけログへ書く。`getModel` は
 * 呼び出しのたびに通るので、毎回書くとログがその行で埋まる。
 */
const notedMeasured = new Set<string>();

function noteMeasuredOnce(message: string): void {
  if (notedMeasured.has(message)) return;
  notedMeasured.add(message);
  logLine(message);
}

/**
 * 作者が明示した `num_ctx`（設計書6.58）。指定が無ければ undefined。
 *
 * **読むのはここだけにする。** 以前は誤字脱字・抽出・設定パネルの3か所が
 * それぞれ同じ数行を持っており、**AIを呼ぶ17か所のうち3か所でしか
 * 指定が効いていなかった**。作者から見れば「設定したのに効く機能と
 * 効かない機能がある」という状態で、理由を説明できない
 * （`chunkChars` で同じことが起きている。6.23）。
 *
 * **0は「指定なし」**（`numCtxFromSetting`。値の読み方はモバイル版と共有する）。
 */
export function configuredNumCtx(): number | undefined {
  return numCtxFromSetting(
    vscode.workspace.getConfiguration("novelai").get<number>("ollama.numCtx", 0)
  );
}

/**
 * この呼び出しは、流しながら受け取る道を通るか（設計書6.63.1）。
 *
 * **1か所で決める。** 以前は `generateInner` の中に式が直に書いてあり、
 * 「流している最中かどうか」を思考の判定から見られなかった。
 * 決まりは `core/ollamaChat.ts` の `willStreamChatWith`。ここは設定を読むだけ。
 */
export function willStreamChat(
  params: Pick<GenerateParams, "disableStreaming">
): boolean {
  // 0.42.0 から配布版でも通る（設定 `novelai.ollama.streaming`、既定は入）
  return willStreamChatWith(streamingEnabled(), params);
}

export class OllamaProvider implements AIProvider {
  readonly id = "ollama" as const;
  readonly displayName = "Ollama（ローカル）";
  /** 自分の機械で動かすので課金は無い */
  readonly isPaid = false;
  /**
   * **出力に上限を掛けない**（設計書6.58.2）。`num_predict` を送らず、
   * `num_ctx` を見込みぶんだけ確保する——だから関所も、実上限ではなく
   * 見込みで場所を数える（設計書6.77の第2段）。
   */
  readonly capsOutput = false;

  /** モデル詳細のキャッシュ。/api/show は毎回呼ぶと重いため */
  private modelCache = new Map<string, ModelInfo>();
  /** この窓で最後に `/api/ps` で見た、モデルごとの載り方（分けて載っていたか） */
  private splitSeen = new Map<string, boolean>();
  /** モデルごとに、最後に答えが返った回の `num_ctx`（`keepLoadedContext`） */
  private loadedContext = new Map<string, { numCtx: number; at: number }>();

  private get endpoint(): string {
    const raw = vscode.workspace
      .getConfiguration("novelai")
      .get<string>("ollama.endpoint", DEFAULT_ENDPOINT);
    return raw.replace(/\/+$/, "");
  }

  /**
   * 1回の呼び出しで待つミリ秒。
   *
   * **AIチューニングの台帳を先に見る**（設計書6.49）。同じOllamaでも
   * 3Bと26Bでは応答にかかる時間がまるで違うので、プロバイダ単位の
   * 設定1つでは、どちらかが必ず切れる。台帳に無ければ従来どおり設定を読む。
   */
  private requestTimeoutMs(model: string): number {
    return resolveTimeoutMs(this.id, model, DEFAULT_TIMEOUT_SECONDS);
  }

  /**
   * 流す道に並べる、**呼び出し1回ぶんの締め切り**（ミリ秒）。undefined なら
   * 掛けない（2026-10-08）。
   *
   * 流す道の時計は断片が届くたびに数え直すので、**書き続けて終わらない
   * モデルを永遠に待つ**（qwen3.5:9b の誤字脱字で1話10分）。設定の説明は
   * 「1回の呼び出しのタイムアウト」で、まとめて受け取る道（`fetchJson`）は
   * もともとそう動いている。
   *
   * **掛けるのは、台帳にそのモデル×機能の実測があるときだけ**（作者の裁定、
   * 2026-10-08）。実測が無いときはこれまでどおり切れない——12b で2万字の
   * チャンクが687秒で完走した前例（F-52）があり、既定の300秒で一律に切ると、
   * 遅い機械の健全な長い生成まで落とす。**同梱の値だけでは掛けない**
   * （同梱は別の機械で測ったもので、この機械の速さを表さない）。長さは
   * 作者が選んだ待ち時間（台帳・設定）で、新しい数字は作らない。
   *
   * **時刻を越えても、書いた量が見込みの内なら切らない**（リーダーの直し、
   * 2026-10-08）。F-52 の 687秒の完走は台帳に実測が残っているので、時刻だけで
   * 切ると次回から300秒で落ちる。**遅いだけ**の生成と、**書くべき量を越えて
   * 書き続けている**生成（暴走）を、流れた量で見分ける。見込みは
   * `num_predict` と同じ式（`withOutputMargin`。実測の最大×1.25を刻みで
   * 切り上げ）で、写しを作らない。
   */
  private outputDeadline(params: GenerateParams): OutputDeadline | undefined {
    const feature = params.meta?.feature;
    if (feature === undefined || feature.length === 0) return undefined;
    const measured = featureOutputTuningRaw(feature, this.id, params.model);
    if (measured?.outputTokens === undefined) return undefined;
    return {
      ms: this.requestTimeoutMs(params.model),
      allowanceTokens: withOutputMargin(measured.outputTokens),
    };
  }

  async isConfigured(): Promise<boolean> {
    const r = await this.testConnection();
    return r.ok;
  }

  async testConnection(): Promise<ConnectionTestResult> {
    try {
      const res = await this.fetchJson<unknown>("/api/tags", undefined, 8000);
      const count = parseOllamaTags(res).length;
      if (count === 0) {
        return {
          ok: true,
          message:
            "Ollamaに接続できましたが、モデルが1つも見つかりません。`ollama pull <モデル名>` で取得してください。",
          modelCount: 0,
        };
      }
      return {
        ok: true,
        message:
          `Ollamaに接続しました（モデル ${count} 件）` +
          customEndpointNotice(this.endpoint, DEFAULT_ENDPOINT),
        modelCount: count,
      };
    } catch (e) {
      const msg =
        e instanceof AIError && e.kind === "not_running"
          ? `Ollamaに接続できません（${this.endpoint}）。Ollamaが起動しているか確認してください。`
          : `接続に失敗しました: ${String(e instanceof Error ? e.message : e)}`;
      return {
        ok: false,
        message: msg,
        kind: e instanceof AIError ? e.kind : undefined,
      };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const tags = parseOllamaTags(
      await this.fetchJson<unknown>("/api/tags", undefined, 8000)
    );

    const infos: ModelInfo[] = [];
    for (const entry of tags) {
      const name = entry.name;
      // **大きさは一覧（`/api/tags`）にしか無い**（`/api/show` には無い）ので、
      // キャッシュへは入れず、一覧へ出すときにだけ添える（設計書6.76.4）
      const sized = (info: ModelInfo): ModelInfo =>
        entry.size !== undefined ? { ...info, sizeBytes: entry.size } : info;
      // **一覧に出さないと分かったら `/api/show` を呼ばない。**
      // 新しい版の Ollama は `/api/tags` にも `capabilities` を入れるので、
      // 埋め込みモデルのぶん往復が1回減る
      if (entry.capabilities && !isGenerationModel(name, entry.capabilities)) {
        continue;
      }

      const cached = this.modelCache.get(name);
      if (cached) {
        // キャッシュには `getModel()` 経由でも入る。あちらは絞らないので、
        // 一覧へ出す前にここでも確かめる
        if (isGenerationModel(name, cached.capabilities)) {
          infos.push(sized(this.withMeasured(cached)));
        }
        continue;
      }
      try {
        const info = await this.showModel(name);
        // 詳細は覚えておく（`getModel()` が使う）が、一覧へは出さない
        this.modelCache.set(name, info);
        if (isGenerationModel(name, info.capabilities)) {
          infos.push(sized(this.withMeasured(info)));
        }
      } catch {
        // 詳細が取れなくても一覧からは落とさない。
        // ただし名前から用途が明らかなものは落とす
        if (!isGenerationModel(name, undefined)) continue;
        const fallback: ModelInfo = {
          id: name,
          displayName: name,
          contextWindow: 4096,
          parameterSize: null,
          capabilities: [],
          tier: "light",
        };
        infos.push(sized(fallback));
      }
    }
    return infos;
  }

  /** /api/show からコンテキスト長と対応機能を取得する */
  private async showModel(name: string): Promise<ModelInfo> {
    const res = await this.fetchJson<unknown>(
      "/api/show",
      { model: name },
      15000
    );
    // 読み方（長さ・大きさ・対応機能・部品の内訳）は `core/ollamaChat.ts` の
    // `parseOllamaShow`。モバイル版も同じ読み方をする
    const shown = parseOllamaShow(res);
    if (!shown) {
      throw new AIError("Ollamaから形式が不正な応答が返りました。", "bad_response");
    }
    const contextWindow = shown.contextLength;
    const parameterSize = shown.parameterSize;
    const experts = shown.experts;

    return {
      id: name,
      displayName: name,
      /*
        **作者が `num_ctx` を決めているなら、それがこのモデルの上限である**
        （設計書6.58.4）。

        申告値をそのまま返すと、**送る直前の関所が見ている上限と、実際に
        送る `num_ctx` が食い違う**。関所（`meteredProvider`）は申告値
        （たとえば262,144）と比べて「入る」と判断するのに、Ollamaへは
        作者の指定（たとえば8,192）で送るので、**入力が黙って切り捨てられる**
        ——0.22.14 で塞いだのと同じ穴である。

        チャンクの大きさもここから決まるので、絞れば送る量ごと縮む。
        **上限を1つにすれば、関所・分割・送信の3つが自動的に揃う。**
      */
      contextWindow: effectiveContextWindow(contextWindow, configuredNumCtx()),
      // 実測を当てる前の値（J3）。実測は覚えずに、渡すたびに当てる（`withMeasured`）
      declaredContextWindow: effectiveContextWindow(
        contextWindow,
        configuredNumCtx()
      ),
      parameterSize,
      capabilities: shown.capabilities,
      // 写真を読めるか（設計書6.117.4）。申告が無ければ「分からない」のまま
      ...(shown.imageInput !== undefined ? { imageInput: shown.imageInput } : {}),
      tier: inferTier(parameterSize, "ollama"),
      // 取れた行にだけ置く。`undefined` を常に置くと、写しを作る側
      // （LM Studioの `describe`）が「持っている」と読み違える
      ...(experts !== undefined ? { experts } : {}),
    };
  }

  async getModel(name: string): Promise<ModelInfo | undefined> {
    const cached = this.modelCache.get(name);
    if (cached) return this.withMeasured(cached);
    try {
      const info = await this.showModel(name);
      this.modelCache.set(name, info);
      return this.withMeasured(info);
    } catch {
      return undefined;
    }
  }

  /**
   * **作者の実測が申告より短ければ、そちらを使う**（作者の裁定、2026-09-26 夕。
   * 残課題 J3。設計書 6.49.6）。決まりは `preferMeasuredContextWindow`。
   *
   * **覚えた情報には当てず、渡すたびに当てる。** 台帳は測り終えた瞬間に
   * 変わるが、`modelCache` は窓を開き直すまで残る。覚えた値に当てると、
   * 測った直後の機能が古い長さのまま分割する。台帳の読みは軽い（設定の
   * 読み取りだけ）。
   *
   * 関所（`meteredProvider`）・分割・送る `num_ctx` の3つはどれも
   * `contextWindow` を見るので、ここ1か所で揃う（6.58.4 と同じ形）。
   */
  private withMeasured(info: ModelInfo): ModelInfo {
    const declared = info.declaredContextWindow ?? info.contextWindow;
    const chosen = preferMeasuredContextWindow(
      declared,
      modelTuningRaw(this.id, info.id)
    );
    if (chosen.origin === "measured") {
      // 名乗る。数字が申告と違う理由を、ログからも追えるようにする
      noteMeasuredOnce(
        `Ollama：${info.id} の読める長さは、作者の実測 ${chosen.tokens} トークンを使います` +
          `（申告 ${declared}。AIチューニングの記録から）。`
      );
    }
    return {
      ...info,
      contextWindow: chosen.tokens,
      declaredContextWindow: declared,
      contextWindowSource: chosen.origin,
    };
  }

  /**
   * そのモデルの部品の内訳。**Ollamaだけが答えられる**（設計書の実測、
   * 2026-09-19）。
   *
   * `getModel` は失敗を undefined へ畳むので、Ollamaが止まっていても
   * ここは例外を投げない——一覧の欄が空のままになるだけである。
   */
  async describeExperts(model: string): Promise<ModelExperts | undefined> {
    return (await this.getModel(model))?.experts;
  }

  /**
   * 独り言（`core/chatter.ts`）が「いま話しかけてよいか」を見るので、
   * 依頼のあいだは仕事中の印を立てる。
   *
   * **手元のAIには、どれも入れる**（`lmstudioProvider.ts` にも同じものがある）。
   * 独り言は無料のローカルAIでしか動かさない（有料のAIで勝手に課金しない
   * ため）ので、クラウドの4つでは要らない。
   */
  async generate(params: GenerateParams): Promise<GenerateResult> {
    return withAiWork(() => this.generateInner(params));
  }

  private async generateInner(
    params: GenerateParams
  ): Promise<GenerateResult> {
    const started = Date.now();

    // 呼び出し側が決めた値があればそれを使う。無ければ**送る文字列そのもの**から
    // 見積もる。以前はここを 8192 に固定しており、渡してこない11か所では
    // 入力が黙って切り捨てられていた（0.22.14で判明）。
    // `getModel` はキャッシュ済みなので、毎回 /api/show を叩くわけではない。
    //
    // **出力の見込みは呼び出し側にしか分からない**（あらすじは短く、抽出は
    // 長い）。渡されていればそれを使い、無ければ多めの既定で確保する
    // **作者の指定は、ここ1か所で受ける**（設計書6.58）。
    // 以前は誤字脱字・抽出・設定パネルの3か所が自前で
    // `novelai.ollama.numCtx` を読んでおり、**残る14の機能では
    // 指定が効いていなかった**。同じ設定が機能によって効いたり
    // 効かなかったりするのは、作者から見て理由が無い（6.23と同じ形）
    const configured = configuredNumCtx();
    // 呼び出し側か作者が決めていれば、モデル情報（`/api/show`）も台帳も
    // 引かない（往復を増やさない。従来の `??` の短絡と同じ）
    const fixed = params.numCtx ?? configured;
    /*
      決め方（呼び出し側 → 作者の設定 → 送る文字列からの見積もり。出力の
      見込みは 見込み → 実上限 → 既定）は `core/ollamaChat.ts` の
      `decideNumCtx`。モバイル版も同じ決め方をする。

      **チャンクを決めたのと同じ台帳を見る**（設計書6.77）。確保する
      長さだけ当て推量のままだと、実測で組んだプロンプトに対して
      num_ctx が倍近く育ち、非力な機械のメモリを食う。
      実測が無ければ `resolveTokensPerChar` が従来の 0.7 を返す
    */
    const needed = decideNumCtx({
      promptChars: params.systemPrompt.length + params.userPrompt.length,
      callerNumCtx: params.numCtx,
      configuredNumCtx: configured,
      contextWindow:
        fixed === undefined
          ? (await this.getModel(params.model))?.contextWindow
          : undefined,
      plannedOutputTokens: params.plannedOutputTokens,
      maxOutputTokens: params.maxOutputTokens,
      outputReserve: OUTPUT_RESERVE_TOKENS,
      measured: fixed === undefined ? modelTuning(this.id, params.model) : undefined,
    });
    const numCtx =
      fixed === undefined
        ? keepLoadedContext(needed, this.loadedContext.get(params.model), Date.now())
        : needed;

    // **どの長さで確保したかを残す。** これが記録に無かったせいで、
    // 「抽出中にコンソールが一瞬ずつ何度も出る」という報告（2026-08-30）の
    // 原因——`num_ctx` がチャンクごとに変わってモデルが読み込み直されていた
    // ——を、ログからは追えなかった（設計書6.53）
    // 呼び出した作品のログへ（`aiCallLog`。待つあいだに別の作品が開かれても紛れない）
    // 部品を分けたモデルが GPU からあふれているときだけ、まとめて読む量を増やす
    // （`core/ollamaBatch.ts`。設計書6.53.4）
    const numBatch = await this.numBatchFor(
      params.model,
      numCtx,
      params.numCtx !== undefined
    );
    aiCallLog(params.meta).line(
      `Ollama：num_ctx ${numCtx}${
        numBatch !== undefined ? `・num_batch ${numBatch}` : ""
      }（${params.model} / 送信 ${
        params.systemPrompt.length + params.userPrompt.length
      }字）`
    );

    /*
      **`num_predict` は送らない。出力に上限を掛けない**
      （作者の判断、2026-09-01。設計書6.58.2）。

      ほかの5つのプロバイダは `novelai.maxOutputTokens` を送信時の
      上限として渡すが、**Ollamaにだけは渡さない**。これは書き忘れでは
      なく、設定の説明にも「Ollamaへは送りません」と書いてある。

      **上限を掛けると、長い応答が途中で切れる。** 抽出の応答はJSONで、
      途中で切れると解析できず**そのチャンクは丸ごと捨てられる**
      （呼び出し1回ぶんが無駄になる）。手元のOllamaは呼ぶだけなら
      無料なので、クラウドのように「切ってでも節約する」理由が無い。

      `maxOutputTokens` は**確保するコンテキスト長の計算にだけ**使う
      （上の `numCtx`）。応答用に空けておく分であって、上限ではない。

      **測定だけは例外**（設計書6.65.14の4）。「書ける量」の測定
      （`features/measureContext.ts` の `measureOutputLimit`）は、
      設定値を超えて書けても測定の役には立たないうえ、繰り返しに崩れた
      モデルを待ち続ける害のほうが大きい。呼び出し側が
      `capOutputTokens: true` を立てたときだけ `num_predict` を足す。

      **もう1つの例外：暴走の歯止め**（2026-10-08）。測って要る量が
      分かっている機能だけ、その見込みを送る（`resolveFeatureOutputCap`
      に理由。設定値の16,384は送らない）。見込みの無い機能・一度切れた
      機能は、これまでどおり上限なしで動く。
    */
    const numPredict =
      params.capOutputTokens && params.maxOutputTokens !== undefined
        ? params.maxOutputTokens
        : resolveFeatureOutputCap(this.id, params.model, params.meta?.feature);

    // **流すか切るかを、思考の判定より先に決める。** 同じ式を2回書くと、
    // 片方だけ直したときに「流しているのに思考は切ったまま」へ戻る
    const streaming = willStreamChat(params);

    /*
      送る中身の組み立ては `core/ollamaChat.ts` の `buildOllamaChatBody`
      （モバイル版と同じ部品。`num_ctx` の明示・`format` にスキーマ・`think`）。

      **道具（tool）の定義**（`ai/types.ts` の `tools`）は、`format`（JSON
      スキーマの強制）と**同時に渡せる**ことを素の Ollama で確かめてある。
    */
    const body = buildOllamaChatBody({
      model: params.model,
      system: params.systemPrompt,
      user: params.userPrompt,
      images: params.images,
      schema: params.jsonSchema,
      temperature: params.temperature,
      numCtx,
      numBatch,
      numPredict,
      think: thinkOptionFor(params, streaming),
      tools: params.tools,
      stream: false,
    });

    const first = await this.sendChat(body, params, streaming);
    // 道具だけが返ったときの受け（1往復まで）。受け口が無ければ undefined
    const second = await this.answerToolCalls(first, body, params, streaming);
    const res = second ?? first;
    this.loadedContext.set(params.model, { numCtx, at: Date.now() });

    /*
      **後始末（繰り返しの救い・バイト表記の復元・切れた見分け）は
      `core/ollamaChat.ts` の `finishOllamaChat`**（モバイル版と同じ判定）。
      ログの文と並びはここで決める（繰り返し → 上限での打ち切り → バイト表記）
    */
    const outcome = finishOllamaChat(res);
    const repetitionLine = repetitionNote(
      outcome.repetitionStop,
      outcome.repetitionSalvaged
    );
    if (repetitionLine !== undefined) {
      // **作品のログへ書く**（0.101.15 と同じ理由。待っているあいだに作者が
      // 別の作品を開いても、始めた作品の記録に残す）
      aiCallLog(params.meta).line(repetitionLine);
    }

    /*
      **上限で打ち切ったことを、記録に残す**（2026-10-08）。機能の側は
      「切り詰められた」としか数えない（`checkTypos.ts` は件数だけ）ので、
      上限が暴走の歯止め（`num_predict`）だったのか、空白の連続だったのかを
      ここで言っておかないと、作者が操作ログから追えない
    */
    // 空白の連続でこちらから受け取りをやめた回も `length` になるが、そちらは
    // 終わりの行（`eval_count` の入った行）を受け取る前にやめているので分けられる
    // 繰り返しから救えた回は言わない（上限が足りなかったのではなく、
    // 上限を外しても同じ要素が増えるだけ。台帳にも切り詰めの印を付けない）
    if (
      res.done_reason === "length" &&
      numPredict !== undefined &&
      res.eval_count !== undefined &&
      !outcome.repetitionSalvaged
    ) {
      aiCallLog(params.meta).line(
        `Ollama：出力が上限（${numPredict} トークン）に達したので打ち切りました` +
          `（${params.model}${
            params.meta?.feature ? ` / ${params.meta.feature}` : ""
          }）。次の回からこの機能には上限を送りません。`
      );
    }

    const repairLine = byteRepairNote(outcome.repairedBytes);
    if (repairLine !== undefined) aiCallLog(params.meta).line(repairLine);
    const text = outcome.text;
    if (!text.trim()) {
      throw new AIError(
        "AIから空の応答が返りました。",
        "bad_response",
        JSON.stringify(res).slice(0, 500)
      );
    }

    return {
      text,
      thinking: outcome.thinking,
      usage: {
        // **往復したぶんは足す**（送った量の記録は、実際に呼んだ回数ぶん
        // 出す）。内訳の時間は最後の回のものを使う——2回ぶんの合計にすると、
        // 「1回あたりどれだけ待つか」の目安として読めなくなる
        inputTokens:
          (first.prompt_eval_count ?? 0) +
          (second ? (second.prompt_eval_count ?? 0) : 0),
        outputTokens:
          (first.eval_count ?? 0) + (second ? (second.eval_count ?? 0) : 0),
        // 読み込みと書き出しの内訳。押す前の目安に使う（設計書6.8.19）
        ...(outcome.inputDurationMs !== undefined
          ? { inputDurationMs: outcome.inputDurationMs }
          : {}),
        ...(outcome.outputDurationMs !== undefined
          ? { outputDurationMs: outcome.outputDurationMs }
          : {}),
      },
      /*
        **救えた回は「切り詰め」にしない。** 機能の側は切り詰めの印を見ると
        解析せずに失敗へ数える（`checkTypos.ts` など10を超える機能）。
        救えなかった回は、これまでどおり途中で切れた応答として渡す
      */
      truncated: outcome.truncated,
      ...(outcome.stoppedEarly ? { stoppedEarly: outcome.stoppedEarly } : {}),
      elapsedMs: Date.now() - started,
    };
  }

  /**
   * `/api/chat` へ1回投げて、応答の形とエラー欄まで見る。
   *
   * **道具の受けで2回投げるので、1回ぶんをここへ切り出した。** 同じ検査を
   * 2か所へ書き写すと、片方だけ直したときに「1回目は弾くが2回目は素通り」
   * という気づきにくい差ができる。
   */
  private async sendChat(
    body: Record<string, unknown>,
    params: GenerateParams,
    streaming: boolean
  ): Promise<OllamaChatResponse> {
    try {
      return await this.sendChatOnce(body, params, streaming);
    } catch (e) {
      /*
        **モデルの読み込みの失敗だけ、1回だけ送り直す**（作者の答え 2026-12-06「要る」）。
        Ollama 0.40.21 で、前のモデルを外した直後に次のモデルへ送ると、4回のうち2回
        HTTP 500（llama-server が 0xc0000409 で落ちた・起動中のメモリ不足）で落ち、
        同じ要求をもう一度送るとどちらも通った（2026-12-06 この PC で再現）。前のモデルが
        メモリを返し終える前に載せにいったためとみているが、原因は当てにいかない。
        **1回だけ**：2回続けば本当に載らない（モデルが大きすぎる など）ので、今までどおり
        読み込みの失敗として返し、作者に次の手を示す。止められた（signal）ときは送らない
      */
      if (!(e instanceof AIError) || e.kind !== "model_load_failed" || params.signal?.aborted) throw e;
      logLine(`Ollama：モデル「${params.model}」の読み込みに失敗したので、1回だけ送り直します（${(e.detail ?? "").slice(0, 200)}）`);
      await new Promise((resolve) => setTimeout(resolve, OLLAMA_LOAD_RETRY_DELAY_MS));
      if (params.signal?.aborted) throw e;
      return this.sendChatOnce(body, params, streaming);
    }
  }

  private async sendChatOnce(
    body: Record<string, unknown>,
    params: GenerateParams,
    streaming: boolean
  ): Promise<OllamaChatResponse> {
    let res: OllamaChatResponse;
    try {
      /*
        **流して受け取る道**（設計書6.63.1）。0.42.0 から配布版でも通る
        （設定 `novelai.ollama.streaming`、既定は入）。切ると、生成が
        終わってからまとめて受け取る道（`fetchTimeouts.ts`）へ戻る。

        **呼び出し側が断れる**（`disableStreaming`。2026-09-03）。流す道は
        断片が届くたびに待ち時間を数え直すので、**繰り返しに崩れて書き続ける
        モデルを永遠に待つ**。測定はそれでは終わらないので、絶対の締め切りの
        ある道（`fetchJson`）を通す。理由の詳しくは `ai/types.ts` にある。
      */
      res = streaming
        ? await this.streamChat(
            body,
            this.requestTimeoutMs(params.model),
            params.signal,
            params.onThinking,
            this.outputDeadline(params),
            aiCallLog(params.meta),
            params.stopWhen
          )
        : await this.fetchJson<OllamaChatResponse>(
            "/api/chat",
            body,
            this.requestTimeoutMs(params.model),
            params.signal
          );
    } catch (e) {
      if (e instanceof AIError) throw e;
      throw new AIError(String(e), "unknown");
    }

    if (!isOllamaChatResponse(res)) {
      throw new AIError("Ollamaから形式が不正な応答が返りました。", "bad_response");
    }

    if (res.error) {
      if (isModelNotFoundError(res.error)) {
        throw new AIError(
          `モデル「${params.model}」が見つかりません。`,
          "model_not_found",
          res.error
        );
      }
      throw new AIError(res.error, "bad_response", res.error);
    }
    return res;
  }

  /**
   * 道具だけが返ったときに、**1往復だけ**受けてもう一度書かせる。
   *
   * モデルが道具を呼ぶと、その手番は本文が空で `tool_calls` だけになる。
   * そのまま返すと「AIから空の応答が返りました」で機能ごと落ちるので、
   * 道具に返事をして会話を続ける。
   *
   * **往復は1回まで。** 2回目も道具だけなら、そこで打ち切る——何度でも
   * 受けると、道具を呼び続けるモデルに付き合って永久に終わらない。
   *
   * @returns 2回目の応答。往復しなかったときは `undefined`
   */
  private async answerToolCalls(
    first: OllamaChatResponse,
    body: Record<string, unknown>,
    params: GenerateParams,
    streaming: boolean
  ): Promise<OllamaChatResponse | undefined> {
    // **受け口を渡されたときだけ往復する**（渡さなければ従来どおり）。
    // 本文が返っているなら、道具を呼んでいても受ける必要は無い
    if (!params.onToolCall) return undefined;
    if ((first.message?.content ?? "").trim()) return undefined;
    const rawToolCalls = first.message?.tool_calls;
    if (!Array.isArray(rawToolCalls) || rawToolCalls.length === 0) {
      return undefined;
    }
    const calls = normalizeToolCalls(rawToolCalls);
    if (calls.length === 0) return undefined;

    aiCallLog(params.meta).line(
      `Ollama：道具が呼ばれました（${calls
        .map((call) => call.name)
        .join("、")}）。返事をして、道具を外して書かせ直します`
    );

    const messages = Array.isArray(body.messages) ? body.messages : [];
    const followUp: Record<string, unknown> = {
      ...body,
      messages: [
        ...messages,
        ...toolFollowUpMessages({
          rawToolCalls,
          calls,
          reply: params.onToolCall,
        }),
      ],
    };
    /*
      **2回目は道具を外す**（実測、2026-09-24）。

      `qwen3.8-27b-cc` は返事を受け取っても `perspective_taking` を呼び続け、
      **答え付きの台が全5チャンク失敗した。** `tool_choice: "none"` は素の
      Ollama で無視されたので当てにできない。道具そのものを渡さなければ、
      モデルには書く以外の手が無くなる。

      **モデル名で分けない**（CLAUDE.md 規則6）。見るのは「道具だけが
      返った」という振る舞いだけで、呼ばずに答えるモデル（gemma4 系）は
      そもそもここへ来ない——1回目の定義が読まれる利点はそのまま残る。
    */
    delete followUp.tools;

    const second = await this.sendChat(followUp, params, streaming);

    if (!(second.message?.content ?? "").trim()) {
      // **黙って空を返さない**（CLAUDE.md 規則5）。道具を外してなお本文が
      // 無いのは道具とは別の不調なので、そうと分かる言い方で残す
      aiCallLog(params.meta).line(
        "Ollama：道具を外して投げ直しても、本文が返りませんでした"
      );
      throw new AIError(
        "AIが答えの代わりに機能の呼び出しを返したので、もう一度頼みましたが、本文が返りませんでした。",
        "bad_response",
        JSON.stringify(second.message).slice(0, 500)
      );
    }
    return second;
  }

  /**
   * `/api/chat` を**流しながら**受け取る（設計書6.63.1。0.42.0 から配布版でも通る。設定 `novelai.ollama.streaming` で切れる）。
   *
   * 受け取った断片を `ollamaStream.ts` が組み立て、`stream:false` の
   * 応答と同じ形（`OllamaChatResponse`）にして返す。**呼ぶ側は違いを知らない。**
   *
   * **待ち時間の扱いが変わる。** ヘッダーは即座に届くので「ヘッダー待ち」の
   * 上限には当たらない。代わりに、**最後の断片が届いてからの間**を
   * こちらの待ち時間で見る——生成が続いている限り断片が流れてくるので、
   * 止まったときだけ切れる。
   */
  private async streamChat(
    body: Record<string, unknown>,
    timeoutMs: number,
    externalSignal?: AbortSignal,
    /** 思考が届くたびに呼ぶ。相談パネルが画面へ流す（設計書6.63.2） */
    onThinking?: (delta: string) => void,
    /**
     * 呼び出し1回ぶんの締め切り。**undefined なら掛けない**
     * （断片ごとに数え直す時計だけになる）。決めるのは `outputDeadline`
     */
    deadlineSpec?: OutputDeadline,
    /** 受信の記録を書く先（呼び出した作品。`aiCallLog`） */
    log: WorkLog = aiCallLog(undefined),
    /** 機能が決める、受け取りをやめる条件（`GenerateParams.stopWhen`） */
    stopWhen?: (content: string) => boolean
  ): Promise<OllamaChatResponse> {
    const deadlineMs = deadlineSpec?.ms;
    const controller = new AbortController();
    let abortSource: "caller" | "timeout" | "deadline" | undefined;
    const abort = (source: "caller" | "timeout" | "deadline") => {
      if (abortSource !== undefined) return;
      abortSource = source;
      controller.abort();
    };
    // **断片が届くたびに数え直す。** 止まったモデル（何も流れてこない）を
    // 早めに見限るための時計
    let timer = setTimeout(() => abort("timeout"), timeoutMs);
    /** 断片が1つでも届いたか。締め切りで切ったときの札を分けるのに使う */
    let receivedAny = false;
    const bump = () => {
      receivedAny = true;
      clearTimeout(timer);
      timer = setTimeout(() => abort("timeout"), timeoutMs);
    };
    /*
      **呼び出し1回ぶんの締め切りも並べる**（2026-10-08）。上の時計だけでは
      **書き続けて終わらないモデルを永遠に待つ**（理由と長さの決め方は
      `outputDeadlineMs`）
    */
    /** 締め切りの時刻を過ぎたか。過ぎても、書いた量が見込みの内なら待つ */
    let deadlinePassed = false;
    /**
     * ここまでに流れた出力（本文と思考）の断片の数。Ollama は1トークンずつ
     * 1行で流すので、これをトークン数の目安にする（終わりの行の
     * `eval_count` は、終わるまで来ない）
     */
    let streamedTokens = 0;
    const overAllowance = () =>
      deadlineSpec !== undefined && streamedTokens > deadlineSpec.allowanceTokens;
    const deadline =
      deadlineMs === undefined
        ? undefined
        : setTimeout(() => {
            deadlinePassed = true;
            // 時刻の時点で既に書きすぎていれば、すぐ切る。内なら、越えた瞬間に切る
            if (overAllowance()) abort("deadline");
          }, deadlineMs);
    const onExternalAbort = () => abort("caller");
    if (externalSignal?.aborted) onExternalAbort();
    else externalSignal?.addEventListener("abort", onExternalAbort);

    const started = Date.now();
    try {
      /*
        **流す道でも Node の待ち時間を揃える**（設計書6.63。2026-09-23）。

        「流せばヘッダーは即座に届く」は、生成が始まってからの話である。
        Ollama は**本文を読み終えて1字目を出すまで**応答の頭を返さないので、
        CPUで長い本文を読むと、ここでも既定300秒の上限に当たる。
        `bodyTimeout` も同じ値になるので、断片の間があいたときの上限も
        こちらの待ち時間（`bump` と同じ長さ）に揃う。

        **手元の口（`localFetch`）で投げる。** VS Code が差し替えた
        `globalThis.fetch` は、渡した待ち時間を捨てる（`fetchTimeouts.ts`）。
      */
      const response = await localFetch(
        `${this.endpoint}/api/chat`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, stream: true }),
          signal: controller.signal,
        },
        timeoutMs
      );
      if (!response.ok || !response.body) {
        // **まとめて受け取る道（fetchJson）と同じく、本文を読んで読み込みの失敗を分ける**。
        // 分けないと送り直し（sendChat）も案内も、応答の形の問題として扱ってしまう
        const detail = response.ok ? "" : await response.text().catch(() => "");
        if (isModelLoadFailure(detail)) {
          throw new AIError(
            "Ollamaがモデルを読み込めませんでした。",
            "model_load_failed",
            detail.slice(0, 500),
            undefined,
            response.status
          );
        }
        throw new AIError(
          `Ollamaがエラーを返しました (HTTP ${response.status})。`,
          "bad_response",
          detail.slice(0, 500) || undefined,
          undefined,
          response.status
        );
      }

      const reader = response.body.getReader();
      /*
        **時計が鳴ったら、読みかけの断片の待ちもやめる。** 通信部品は合図で
        本文の流れも止めるが、それに頼り切らない（手元の口が差し替えられて
        いる試験や、合図を見ない実装でも、待ちが残らないように）。
        やめたあとに読めた断片は捨てて、時間切れとして扱う
      */
      controller.signal.addEventListener("abort", () => {
        void reader.cancel().catch(() => undefined);
      });
      const decoder = new TextDecoder();
      const state = emptyStreamedChat();
      let buffer = "";
      /** 空白が続いたので、こちらから受け取りをやめたか */
      let whitespaceStopped = false;
      /** 機能の条件（`stopWhen`）で受け取りをやめたか */
      let callerStopped = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) {
          throw Object.assign(new Error("aborted"), { name: "AbortError" });
        }
        if (done) break;
        bump();
        buffer += decoder.decode(value, { stream: true });
        const { lines, rest } = takeCompleteLines(buffer);
        buffer = rest;
        for (const line of lines) {
          const before = state.thinking ?? "";
          const contentBefore = state.content.length;
          applyStreamLine(state, line);
          // **増えた分だけを渡す。** 全文を毎回渡すと、受け取る側が
          // 差分を計算する羽目になり、同じ理屈が2か所に散る
          const after = state.thinking ?? "";
          if (onThinking && after.length > before.length) {
            onThinking(after.slice(before.length));
          }
          if (
            state.content.length > contentBefore ||
            after.length > before.length
          ) {
            streamedTokens += 1;
          }
        }
        // 締め切りを過ぎたあとで見込みを越えたら、そこで切る（暴走の形）
        if (deadlinePassed && overAllowance()) abort("deadline");
        /*
          **空白だけの行が続いたら、それ以上待たない**（残課題8）。

          実機（さくらのAI、2026-09-22）では、中身を書き終えたあと空白が
          出力上限まで続いた。上限まで待っても空白が増えるだけなので、
          ここで受け取りをやめる（Ollama 側も接続が切れて生成を止める）。
          そこまでで閉じられるJSONがあれば、機能の側が救う
          （`deviationValidation.ts` の `salvageDeviationResult`）。

          **切り詰めの印も立てる。** 「書き切った」応答ではないので、速さの
          台帳に採らせない（`meteredProvider.ts` は切られた回を採らない）。
        */
        if (state.whitespaceRunaway) {
          whitespaceStopped = true;
          state.truncated = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
        /*
          **同じ要素が続いたら、それ以上待たない**（2026-10-10）。
          gemma4:26b・温度0 の誤字脱字で、同じ指摘を157回書いて上限まで
          約290秒かかり、閉じていない JSON はチャンクごと捨てられた。
          ここで止め、切り戻して閉じるのは `chat` の側（流さない道と同じ
          後始末を通すため）。**切り詰めの印は立てない**——立てると機能の
          側が「途中で切れた」として、救った答えまで捨てる
        */
        if (state.repetitionStop) {
          await reader.cancel().catch(() => undefined);
          break;
        }
        /*
          **機能が決めた条件で、それ以上待たない**（2026-10-11、残課題 A17）。
          写真の書き起こしで、1行の中に同じ9字を903回書いて上限まで待った。
          **切り詰めの印を立てる**——書き切った応答ではないので、速さの台帳に
          採らせない。切り戻して閉じるのは機能の側
        */
        if (stopWhen?.(state.content)) {
          callerStopped = true;
          state.truncated = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
      /*
        **最後に取り込み器を空にする**（設計書6.63.1）。

        `decode(value, { stream: true })` は、**多バイト文字の途中で切れた
        バイトを内部に溜めて次へ持ち越す**。日本語は1文字3バイトなので、
        断片の境目が文字の途中に落ちるのはむしろ普通である。
        持ち越しの仕組みがあるおかげでそこは壊れないが、
        **最後に空にしないと、溜まったままの分が消える。**

        引数なしの `decode()` が、その持ち越しを吐き出す。
      */
      // 繰り返しで止めた回は、読みかけの断片を足さない（止めた位置は決まっている）
      if (!state.repetitionStop && !callerStopped) {
        buffer += decoder.decode();
        // 最後の断片（改行で終わっていない場合）も取り込む
        applyStreamLine(state, buffer);
      }

      log.line(
        `Ollama：流して受信（${Math.round((Date.now() - started) / 1000)}秒 / ` +
          `${state.content.length}字 / 出力 ${state.evalCount ?? "不明"}トークン）` +
          (whitespaceStopped
            ? "。空白だけの行が続いたので、そこで受け取りをやめました"
            : "") +
          (state.repetitionStop
            ? "。同じ要素が続いたので、そこで受け取りをやめました"
            : "") +
          (callerStopped
            ? "。機能の条件（同じ字の繰り返しなど）に当たったので、そこで受け取りをやめました"
            : "")
      );

      // 形を揃えるのは `core/ollamaChat.ts`（モバイル版が NDJSON を後から読むときも同じ形）
      return streamedChatToResponse(state);
    } catch (error) {
      if (error instanceof AIError) throw error;
      const err = error as Error;
      if (err.name === "AbortError") {
        if (abortSource === "caller") {
          throw new AIError("処理が中止されました。", "aborted");
        }
        if (abortSource === "deadline" && receivedAny) {
          /*
            **「止まった」と「書き続けて終わらなかった」を、札から分ける。**
            断片は届いていたので、繋がっていないのではない。`timeout` の札に
            すると接続の失敗に数えられ（`isConnectivityFailure`）、3話続くと
            一括処理ごと止まる。`output_deadline` はそのチャンクだけの失敗で、
            ほかの話は続く。直し方も違う（延ばしても長く書くだけ。モデルを替える）
          */
          throw new AIError(
            `Ollamaの応答が${Math.round((deadlineMs ?? timeoutMs) / 1000)}秒で終わらなかったので打ち切りました（書き続けていました）。`,
            "output_deadline"
          );
        }
        // 締め切りまでに1つも断片が来なかったのは、本物の無応答。これまでどおり
        // 時間切れ（接続の失敗の側）として扱う
        throw new AIError(
          `Ollamaの応答がタイムアウトしました（${Math.round(timeoutMs / 1000)}秒）。`,
          "timeout"
        );
      }
      throw new AIError(
        "Ollamaに接続できません。",
        "not_running",
        describeFetchFailure(error)
      );
    } finally {
      clearTimeout(timer);
      if (deadline !== undefined) clearTimeout(deadline);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  /**
   * 今回送る `num_batch`（`core/ollamaBatch.ts`）。送らないときは undefined。
   *
   * **部品を分けたモデルの短い回でだけ `/api/ps` を読む**（ほかの回は往復を
   * 増やさない）。一覧に見えないとき（まだ読み込んでいない・下ろされた）は、
   * この窓で最後に見た載り方を使う。一度も見ていなければ送らない。
   *
   * 部品の数は、`num_ctx` を呼び出し側が決めた回（測定・写真・MCP）では
   * **覚えてあるモデル情報だけ**から読む（往復を1回増やさない。測定は送る
   * 往復の数まで見ている）。ほかの回は覚えていなければ `/api/show` を読む
   * ——作者が `num_ctx` を設定で決めていると、上で読まずに通るため。
   */
  private async numBatchFor(
    model: string,
    numCtx: number,
    callerChoseNumCtx: boolean
  ): Promise<number | undefined> {
    const info = callerChoseNumCtx
      ? this.modelCache.get(model)
      : await this.getModel(model);
    const mixtureOfExperts = info?.experts !== undefined;
    if (!needsResidencyCheck({ numCtx, mixtureOfExperts })) return undefined;
    const seen = await this.readResidency(model);
    if (seen !== undefined) this.splitSeen.set(model, seen);
    return decideOllamaNumBatch({
      numCtx,
      mixtureOfExperts,
      splitAcrossCpu: this.splitSeen.get(model),
    });
  }

  /**
   * `/api/ps` で、そのモデルが GPU と CPU に分けて載っているかを読む。
   * 一覧に無い・読めないときは undefined。**読めなくても依頼は止めない**
   * （送らないだけ。2秒で諦める）。
   */
  private async readResidency(model: string): Promise<boolean | undefined> {
    try {
      const loaded = parseOllamaPs(
        await this.fetchJson<unknown>("/api/ps", undefined, 2000)
      );
      const own = loaded?.find(
        (entry) => entry.name === model || entry.name === `${model}:latest`
      );
      return own !== undefined ? isSplitAcrossCpu(own) : undefined;
    } catch (error) {
      logLine(`Ollama：/api/ps を読めませんでした（${String(error)}）`);
      return undefined;
    }
  }

  private async fetchJson<T>(
    path: string,
    body?: unknown,
    timeoutMs = 30000,
    externalSignal?: AbortSignal
  ): Promise<T> {
    const controller = new AbortController();
    let abortSource: "caller" | "timeout" | undefined;
    const abort = (source: "caller" | "timeout") => {
      if (abortSource !== undefined) return;
      abortSource = source;
      controller.abort();
    };
    const timer = setTimeout(() => abort("timeout"), timeoutMs);
    const onExternalAbort = () => abort("caller");
    if (externalSignal?.aborted) {
      onExternalAbort();
    } else {
      externalSignal?.addEventListener("abort", onExternalAbort);
    }

    try {
      /*
        **Node の通信部品にも、こちらの待ち時間を渡す**（設計書6.63。2026-09-23）。

        まとめて受け取る道では、**応答の頭は生成が全部終わってから届く。**
        渡さないと undici の「頭を待つ上限」（既定300秒）が先に効き、
        台帳や設定で待ち時間を延ばしても約300秒で `UND_ERR_HEADERS_TIMEOUT`
        になる（ノートPCの実機、0.75.9。`httpClient.ts` にだけ入っていた）。

        `/api/tags`・`/api/show` もこの口を通るが、渡しても害は無い
        （こちらの `AbortController` が同じ長さで先に切るので、動きは変わらない）。

        **渡すだけでは届かない。** VS Code が差し替えた `globalThis.fetch` は
        渡した待ち時間を捨てる（1.138 で実測）。手元の口（`localFetch`）は
        npm の undici で直接投げる（`fetchTimeouts.ts`）。
      */
      const response = await localFetch(
        `${this.endpoint}${path}`,
        {
          method: body === undefined ? "GET" : "POST",
          headers: { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        },
        timeoutMs
      );

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        if (response.status === 404) {
          throw new AIError(
            "モデルが見つかりません。",
            "model_not_found",
            detail,
            undefined,
            response.status
          );
        }
        // **モデルを載せられなかったのは「応答の形が悪い」ではない。**
        // 直し方（小さいモデル・短い文脈・メモリを空ける）がまるで違う
        if (isModelLoadFailure(detail)) {
          throw new AIError(
            "Ollamaがモデルを読み込めませんでした。",
            "model_load_failed",
            detail.slice(0, 500),
            undefined,
            response.status
          );
        }
        throw new AIError(
          `Ollamaがエラーを返しました (HTTP ${response.status})`,
          "bad_response",
          detail.slice(0, 500),
          undefined,
          response.status
        );
      }

      try {
        return (await response.json()) as T;
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") throw e;
        throw new AIError("Ollamaから形式が不正な応答が返りました。", "bad_response");
      }
    } catch (e) {
      if (e instanceof AIError) throw e;
      const err = e as Error;
      if (err.name === "AbortError") {
        if (abortSource === "caller") {
          throw new AIError("処理が中止されました。", "aborted");
        }
        throw new AIError(
          `Ollamaの応答がタイムアウトしました（${Math.round(
            timeoutMs / 1000
          )}秒）。モデルが大きい場合は設定でタイムアウトを延ばしてください。`,
          "timeout"
        );
      }
      // **Node自身の待ち時間切れは「未起動」ではない。** 起動を確かめても
      // 直らないので、案内が真逆になる
      if (isFetchTimeout(e)) {
        throw new AIError(
          "Ollamaの応答がタイムアウトしました。" +
            "待ち時間を延ばすか、一度に送る量を減らしてください。",
          "timeout",
          describeFetchFailure(e)
        );
      }
      // 接続拒否・名前解決失敗はサーバ未起動とみなす。
      // **符号まで残す**——「fetch failed」だけでは後から原因を追えない
      throw new AIError(
        `Ollamaに接続できません（${this.endpoint}）`,
        "not_running",
        describeFetchFailure(e)
      );
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }
}
