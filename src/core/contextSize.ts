import {
  resolveTokensPerChar,
  type CharsPerTokenMeasurement,
} from "./sizeBudget";

/*
  `chunker.ts` から分けた（モバイル版と分け合う `ollamaChat.ts` が使うため。
  `chunker.ts` は場所の部品を通って `path` を引く）。中身は分ける前と同じ。
*/

/**
 * 実際に送るプロンプトから、確保するコンテキスト長を決める。
 *
 * **本来は呼び出し側が `numCtx` を渡すべきで、これはその受け皿である。**
 * `generate` の呼び出し15か所のうち、渡していたのは4か所だけで、
 * 残る11か所（矛盾検知・推敲・逸脱検知・あらすじ・紹介文・プロット・
 * 設定パネル・AI相談）は既定の 8192 のまま送っていた（0.22.14で判明）。
 * チャンクがモデル可変になって20,000字（≒28,600トークン）を送るように
 * なったため、**固定の既定では入力が黙って切り捨てられる。**
 *
 * 実物の文字数から見積もれば、渡し忘れても切り捨ては起きない。
 *
 * **いまは全機能がこの道を通る**（設計書6.27.10）。以前は誤字脱字・抽出・
 * 設定パネルだけが `decideContextSize` という別の道を持ち、本文以外の量を
 * 固定12,000字と見込んでいた。固定である限り、指示や辞書が育てば必ず
 * 追い越される——実際に7,000字が実測の半分になっていた。
 * **送る文字列そのものが手元にあるのだから、見込む必要が無い。**
 */
export function contextSizeForPrompt(options: {
  /** 実際に送るプロンプトの文字数（system＋user） */
  promptChars: number;
  /** 応答に見込むトークン数 */
  outputTokens: number;
  /** モデルが扱える上限 */
  contextWindow: number;
  /**
   * 字/トークンの実測（`core/modelTuning.ts` の台帳）。
   *
   * **チャンクの大きさと同じ係数で見積もる。** 片方だけ実測にすると、
   * 「送る量は実測で決めたのに、確保する長さは当て推量」という、
   * 以前まさに直した形の食い違いに戻る（設計書6.27.10）。
   * 渡さなければ当て推量（0.7）のままで、従来と同じ長さを確保する。
   */
  measured?: CharsPerTokenMeasurement;
}): number {
  const inputTokens = Math.ceil(
    options.promptChars * resolveTokensPerChar(options.measured)
  );
  // 見積りは外れることがあるので1割の余裕を持たせる（`planChunkBudget` と同じ）
  const needed = Math.ceil((inputTokens + options.outputTokens) * 1.1);
  // **段に丸めて、チャンクごとに値が動かないようにする**（設計書6.53）。
  //
  // Ollama は `num_ctx` が変わるとモデルを読み込み直す。チャンクの長さは
  // 1つずつ違うので、丸めないと**毎回読み込み直しになる**——作者の報告
  // 「設定資料抽出中、一瞬CLの画面が複数回立ち上がる。チャンクの度に」
  // （2026-08-30）はこれで、内部の runner が起動し直すたびにコンソールが
  // 一瞬見えていた。読み込み直しは遅いので、時間切れの一因にもなる。
  const stepped = Math.ceil(needed / CONTEXT_STEP) * CONTEXT_STEP;
  return Math.max(4096, Math.min(options.contextWindow, stepped));
}

/**
 * `num_ctx` を丸める段。
 *
 * **小さすぎると丸める意味が無く、大きすぎると要らないメモリを確保する。**
 * 4096 なら、20,000字と18,000字のチャンク（約28,600と約25,700トークン）が
 * 同じ 32768 に収まる。確保が増えるのは最大でこの段のぶんだけである。
 */
const CONTEXT_STEP = 4096;

/** Ollama が、使い終えたモデルを載せておく時間（`keep_alive` の既定） */
const KEEP_LOADED_MS = 5 * 60_000;

/**
 * いま載っている長さのまま送れるなら、その長さを返す（設計書6.53.5）。
 *
 * 送る長さが段の境目をまたいで行き来すると、段に丸めても1回ごとに読み込み直しになる。
 * **1段だけ短い回は縮めない。** 2段以上短ければ縮める（長い回のあとのメモリーを持ち続けない）
 */
export function keepLoadedContext(
  needed: number,
  loaded: { readonly numCtx: number; readonly at: number } | undefined,
  now: number
): number {
  if (loaded === undefined || now - loaded.at > KEEP_LOADED_MS) return needed;
  return loaded.numCtx > needed && loaded.numCtx - needed <= CONTEXT_STEP ? loaded.numCtx : needed;
}
