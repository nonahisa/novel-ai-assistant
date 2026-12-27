import {
  describeRunTimeEstimate,
  describeRunTimeRange,
  estimateCallsTime,
  estimateCallsTimeFromWorkRate,
  inputReadMs,
  type CallTimeEstimate,
  type RunTimeEstimateBasis,
  type WorkRate,
} from "../core/etaEstimate";
import {
  modelTuning,
  unsuppressedThinkingTokens,
  workRateOf,
} from "../core/modelTuning";
import { resolveTokensPerChar } from "../core/sizeBudget";
import {
  MIN_FEATURE_OUTPUT_SAMPLES,
  featureOutputGroupName,
  featureOutputTuning,
} from "../core/featureOutputTokens";

/**
 * 押す前の所要時間の見当（設計書6.8.19）。
 *
 * **`views/` から出してある**（0.72.0）。中身は台帳（プロバイダID＋モデル名）を
 * 引くだけで、画面の部品ではない——`ai/capability.ts` が「モデルの地力で
 * 何が変わるか」を1か所に集めているのと同じ並びである。
 *
 * **ここに `vscode` を持ち込まない**（実装ルール7）。持ち込むと、外から呼ぶ束
 * （MCP）へ出す道が塞がる。**ただし今はまだ届いていない**——`core/modelTuning.ts`
 * と `core/featureOutputTokens.ts` が `vscode` を静的 import しているためで、
 * そちらを割るまでは MCP の束からは引けない（`test/unit/cross/mcpReach.test.ts`）。
 */

/**
 * 押す前に「およそどれだけかかるか」を言う（設計書6.8.19）。
 *
 * **見当が付かないときは、正直にそう言う。** ここで既定値を置くと、
 * 一度も測っていないモデルにも数字が出て、当てずっぽうが実測の顔をして
 * 並ぶ。台帳（`core/modelTuning.ts` の `outputTokensPerSecond`）は作者
 * 自身の呼び出しからしか入らないので、無いということは本当に「この機械で
 * このモデルを動かしたことがない」である。
 *
 * **`speedMeasuredAt` はここでは見ない。** 古い測定でも、いまある唯一の
 * 実測である——粒度は「およそ5時間」なので、多少古くても判断は変わらない。
 * 黙って捨てると、代わりに出せるものが何も無くなる。
 */
export function estimateRunTimeText(params: {
  /** AIのプロバイダID（速さの台帳の鍵） */
  readonly providerId: string;
  /** モデル名（同上） */
  readonly model: string;
  /** 出力量の実測を引く機能名（`meta.feature` と同じもの） */
  readonly feature: string;
  /** これからAIへ送る件数 */
  readonly count: number;
  /** 数えているもの。話ごとに送る検知は「話」 */
  readonly unit?: string;
  /**
   * 1回ごとに送る本文の字数（長さは `count` と揃える）。**渡せば読み込みの
   * 時間も足す**（設計書6.8.19。ノートPCの実機、2026-09-23）。
   *
   * 渡さなければ、これまでどおり書き出しの側だけで見る。読み込みの速さが
   * 台帳に入ると、書き出しの速さはAIが申告した書き出しの時間だけで割った
   * 値になる（`ai/meteredProvider.ts`）ので、CPUだけの機械では渡さないと
   * 読み込みのぶんだけ短く出る。
   */
  readonly inputChars?: readonly number[];
}): string {
  const unit = params.unit ?? "チャンク";
  const speeds = lookupCallSpeeds(params.providerId, params.model, params.feature);
  const inputs =
    params.inputChars !== undefined && params.inputChars.length === params.count
      ? params.inputChars
      : undefined;

  /*
    **普段の量（平均）がまだ無いときは、AIチューニングの「1000字あたり
    何秒」を使う**（設計書6.49.9）。

    下の読み込みの下限や同梱の最大より、この機械でこのモデルに誤字脱字と
    同じ形の答えを実際に書かせた時間のほうが当たる。平均が貯まれば
    そちらが勝つ（その機能のこの機械での普段の量なので）。
  */
  if (
    speeds.outputTokensAverage === undefined &&
    inputs !== undefined &&
    speeds.workRate !== undefined
  ) {
    const tuned = estimateCallsTimeFromWorkRate(inputs, speeds.workRate);
    if (tuned !== undefined) {
      return describeRunTimeEstimate({
        count: params.count,
        unit,
        ms: tuned.ms,
        basis: "tuning",
      });
    }
  }

  /*
    **書く量の平均がまだ無く、読み込みだけが実測で分かるときは、最大を
    1つの数字として出さない**（ノートPCの実機、0.76.1、2026-09-23）。

    CPUだけの gemma4:e2b で誤字脱字5件が「およそ2時間（同梱の目安から）」と
    出た。速さは測れていたが、誤字脱字の書く量はまだ測っておらず、同梱の
    **最大**（8,753トークン）が時間の大半を占めていた。抽出の目安
    （下の `estimateCallsTimeFor`）は時間に平均しか使わない——こちらも
    そろえ、読み込みの時間を下限として言い、最大は長いほうの端に回す。

    読み込みの速さが無い（クラウドなど）ときは下限が作れないので、
    これまでどおり最大から「多めに見ています」と言う。
  */
  if (speeds.outputTokensAverage === undefined && inputs !== undefined) {
    const readMs = inputReadMs(
      inputs.reduce(
        (total, value) => total + (Number.isFinite(value) && value > 0 ? value : 0),
        0
      ),
      speeds.tokensPerChar,
      speeds.inputTokensPerSecond
    );
    if (readMs !== undefined) {
      // 長いほうの端は、読み込み＋最大ぶん書いた時間（式は1か所のまま）
      const upper = estimateCallsTime({
        inputChars: inputs,
        tokensPerChar: speeds.tokensPerChar,
        inputTokensPerSecond: speeds.inputTokensPerSecond,
        outputTokensPerSecond: speeds.outputTokensPerSecond,
        outputTokensPerCall: speeds.outputTokensPerCall,
      });
      return describeRunTimeRange({
        count: params.count,
        readMs,
        upperMs: upper?.ms,
        upperBasis: speeds.basis === "average" ? undefined : speeds.basis,
      });
    }
  }

  const estimate = estimateCallsTime({
    // 字数が無いときは件数ぶんの0字を置き、読み込みの速さを渡さない
    // ——読み込みの時間を0と見積もったことにしない
    inputChars: inputs ?? new Array<number>(Math.max(0, params.count)).fill(0),
    tokensPerChar: speeds.tokensPerChar,
    inputTokensPerSecond:
      inputs !== undefined ? speeds.inputTokensPerSecond : undefined,
    outputTokensPerSecond: speeds.outputTokensPerSecond,
    outputTokensPerCall: speeds.outputTokensPerCall,
    // **決め打ちを渡さない。** 検知の確認は、測っていなければ「見当が
    // 付きません」と言う決まり（上の断り書き）
  });
  return describeRunTimeEstimate({
    count: params.count,
    unit,
    ms: estimate?.ms,
    basis: speeds.basis,
  });
}

/**
 * 押す前の目安を、**送る量と速さから**出す（設計書6.8.19）。
 *
 * **CPUだけの機械で15倍ずれた**のを直すために置いた（ノートPCの実機、
 * 2026-09-23）。人物抽出・各話あらすじ・校正のまとめ実行・新作の仕上げが
 * 「1チャンク◯秒」の決め打ちで目安を出しており、送る量を見ていなかった。
 *
 * **速さが分からないときは、これまでの決め打ちへ落とす**
 * （`fallbackSecondsPerCall`）。遅い値を勝手に仮定しない。式は
 * `core/etaEstimate.ts` の `estimateCallsTime` の1か所にある。
 */
export function estimateCallsTimeFor(params: {
  readonly providerId: string;
  readonly model: string;
  /** 出力量の実測を引く機能名（`meta.feature` と同じもの）。無ければ書く量は決め打ち */
  readonly feature?: string;
  /** 送り方で分けて覚えた量があれば、そちらで見る（`GenerateMeta.outputGroup`）。件数が足りないうちは機能の量 */
  readonly outputGroup?: string;
  /** 1回ごとに送る字数（指示や資料を含む、送るぶんそのもの） */
  readonly inputChars: readonly number[];
  /** 速さが分からないときの、1回あたりの決め打ちの秒数（これまでの目安） */
  readonly fallbackSecondsPerCall: number;
}): CallTimeEstimate | undefined {
  const grouped =
    params.feature !== undefined && params.outputGroup !== undefined
      ? lookupCallSpeeds(params.providerId, params.model, featureOutputGroupName(params.feature, params.outputGroup))
      : undefined;
  const speeds =
    grouped?.outputTokensAverage !== undefined
      ? grouped
      : lookupCallSpeeds(params.providerId, params.model, params.feature);
  /*
    **書く側が測れていないときは、AIチューニングの「1000字あたり何秒」を
    先に見る**（設計書6.49.9）。決め打ちの秒数（`fallbackSecondsPerCall`）へ
    落ちるより、この機械で実際に書かせた時間のほうが当たる。書く量の平均と
    書き出しの速さが揃っていれば、そちら（その機能の普段の量）が勝つ。
  */
  const outputMeasured =
    speeds.outputTokensAverage !== undefined &&
    speeds.outputTokensPerSecond !== undefined;
  if (!outputMeasured && speeds.workRate !== undefined) {
    const tuned = estimateCallsTimeFromWorkRate(params.inputChars, speeds.workRate);
    if (tuned !== undefined) return tuned;
  }
  return estimateCallsTime({
    inputChars: params.inputChars,
    tokensPerChar: speeds.tokensPerChar,
    inputTokensPerSecond: speeds.inputTokensPerSecond,
    outputTokensPerSecond: speeds.outputTokensPerSecond,
    /*
      **平均だけを見る。最大へは落とさない。**

      検知の確認（上の `estimateRunTimeText`）は最大へ落ちたとき
      「多めに見ています」と名乗れるが、こちらの言い方は「目安 ◯ 分程度」の
      1行で、名乗りの置き場が出どころ1つしか無い。しかも人物抽出の同梱の
      最大は12,023トークンで、書き出し6.5トークン/秒の機械なら1チャンク
      30分を超える——**桁を外す向きが逆になるだけ**である。平均が無ければ
      書く側は「分からない」とし、これまでの決め打ちで埋める（`partial`）。
    */
    outputTokensPerCall: speeds.outputTokensAverage,
    fallbackSecondsPerCall: params.fallbackSecondsPerCall,
  });
}

/**
 * 見積もりに要る、台帳の値。**引き方をここ1か所にする**（2つの目安で写さない）。
 *
 * チャンクの大きさを待ち時間に収める側（`features/chunkSettings.ts`。
 * 2026-09-23）も、ここから引く——目安と大きさが別々の速さを見ると、
 * 目安は「収まる」と言うのに大きさは縮む、という食い違いになる。
 */
export interface CallSpeeds {
  readonly inputTokensPerSecond?: number;
  readonly outputTokensPerSecond?: number;
  /** 1回に書く量（平均があれば平均、無ければ最大） */
  readonly outputTokensPerCall?: number;
  /** 1回に書く量の平均だけ（件数がしきい値に届いたもの） */
  readonly outputTokensAverage?: number;
  readonly tokensPerChar: number;
  readonly basis: RunTimeEstimateBasis;
  /** AIチューニングの「1000字あたり何秒」（設計書6.49.9）。測っていなければ無い */
  readonly workRate?: WorkRate;
}

export function lookupCallSpeeds(
  providerId: string,
  model: string,
  feature: string | undefined
): CallSpeeds {
  const tuning = modelTuning(providerId, model);
  // **出力量の実測もモデルごと**（0.71.6）。速さの台帳と同じ鍵で引く
  // ——同じ機能でも、思考を吐くモデルは書く量が違う
  const output = featureOutputTuning(feature, providerId, model);
  // **件数が足りない実測は使わない**（`core/featureOutputTokens.ts` の
  // しきい値と同じ線を引く）。1回ぶんでは、たまたま短かった回と区別が付かない
  const enough =
    (output?.outputTokenSamples ?? 0) >= MIN_FEATURE_OUTPUT_SAMPLES;
  /*
    **時間の見積もりは、平均を見る**（0.71.5。2026-09-21 に実機で外した）。

    台帳が覚えている最大（`outputTokens`）は容量のための値で、**所要時間に
    使えば必ず過大になる**——プロット逸脱10話で「およそ15分」と出て、実際は
    39秒だった。平均が無い（同梱の表、または0.71.4以前の行）ときだけ最大へ
    落ち、そのときは「多めに見ています」と名乗る。
  */
  const average = enough ? output?.outputTokensAverage : undefined;
  const max = enough ? output?.outputTokens : undefined;
  // **出どころを渡す。** 最大から出した数字に、普段の量と同じ顔をさせない
  const basis: RunTimeEstimateBasis =
    average !== undefined
      ? "average"
      : output?.bundled === true
        ? "bundled-max"
        : "max";
  /*
    **止められない思考のぶんを、同梱の最大に足す**（設計書6.49.9）。同梱の
    表は別のモデルで測った答えの量で、このモデルが答えの前に考えるぶんは
    入っていない。この機械でこのモデルの実測（平均・最大）には思考が
    もう入っているので、そちらには足さない（二重に数える）。
  */
  const thinking =
    output?.bundled === true ? unsuppressedThinkingTokens(tuning) : 0;
  return {
    inputTokensPerSecond: tuning?.inputTokensPerSecond,
    outputTokensPerSecond: tuning?.outputTokensPerSecond,
    outputTokensPerCall:
      average ?? (max !== undefined ? max + thinking : undefined),
    outputTokensAverage: average,
    /*
      **字→トークンは、チャンクを決めるのと同じ換算を使う**（設計書6.77）。
      新しい換算を作らない。台帳の実測（同梱の表を含む）が5件あれば実測に
      1割の余白を掛けた値、無ければ当て推量の0.7字/トークン——どちらも
      トークンを多めに数える側なので、目安は長めに出る（短く出るよりよい）。
    */
    tokensPerChar: resolveTokensPerChar(tuning),
    basis,
    workRate: workRateOf(tuning),
  };
}
