import type { AiGrayReason } from "./aiReachability";
import { AIError, recoveryForAIError } from "../ai/types";

/**
 * 校正のまとめ実行の「いまの段」で、AI が使えずに止まったことを受け取る口
 * （設計書6.120.7。作者の頼み 2026-12-06「こういうことが起こらないようにしてください」）。
 *
 * ## なぜ要るのか
 *
 * 1.10.0 で、まとめ実行の途中に「誤字脱字検知に使う AI の鍵が使えません。」が
 * 右下の知らせで出た。知らせは押されるまで答えを返さないので、まとめ実行は札を
 * 持ったまま待ち、閉じれば命令の包みが何も返さず（＝走り切った扱い）、終わりの
 * まとめには提案パネルの残りが「誤字脱字◯件」と並んだ。**作者は誤字脱字が
 * 動いたと思っていた。**
 *
 * AI が使えないと分かる所は3つある——命令の包みの関所（`passAiGate`）、機能の
 * 実行前の確認（`confirmProviderReachable`）、実際の送信（`MeteredProvider`）。
 * どれも作者に知らせを出す作りなので、**まとめ実行の段のあいだだけ**、知らせを
 * 出さずにここへ理由を渡させ、まとめ実行が終わりのまとめに並べる。
 *
 * ## 静かにする範囲を絞る
 *
 * 範囲は「いま走っている段の機能の割り当て」と「その段が使うプロバイダ」だけ。
 * まとめ実行の最中でも、相談や紹介文は札を取らずに割り込める（設計書6.76）。
 * 範囲を絞らないと、それらの知らせまで黙って消える。
 *
 * **プロバイダで見分けるので、同じプロバイダを使う割り込みは範囲に入る**——段の
 * 最中にそれが実行前の確認で止まると知らせが出ず、送信の鍵の失敗もその段のものと
 * 数える（鍵が使えないならその段も同じく断られる）。
 *
 * **理由は種別（`AIError.kind`）と灰色の理由だけから決める。** エラー文から
 * 原因を当てない（実装ルール5）。vscode に頼らない。
 *
 * ## 残高切れ・回数の上限・モデルを読み込めない（1.14.4）
 *
 * 鍵の失敗は送信の口で拾うが、これら3つは**機能が止めると決めた所**
 * （`reportStepStopped`）からだけ受け取る。回数の上限は待って通ることがあり、
 * チャンクを同時に送るので、送信の口では「機能があきらめたか」が分からない。
 * 止まるまでの指摘は本物なので、段の結果は件数を残して「途中で止まりました」と
 * 言う（`describeAiNotRunResult`）。
 */

/**
 * 機能が送り始めてから、残りを送らないと決めて止まった理由（設計書6.120.7）。
 * 残高切れ・回数の上限・モデルを読み込めない。
 *
 * **`AiGrayReason` には足さない。** メニューの灰色は「押しても走らない」ことを
 * 前もって示すもので、モデルの一覧を読む確かめでは残高も回数の上限も分からない
 * （`grayReasonOfFailure`）。これらは段の結果としてだけ言う。
 */
export type AiStopReason = "creditOut" | "rateLimited" | "modelLoadFailed";

/** 段が AI のせいで走らなかった・止まった理由（灰色の理由＋止まった理由） */
export type AiBlockReason = AiGrayReason | AiStopReason;

/** まとめ実行の段が受け取る1件 */
export interface AiBlockSignal {
  readonly reason: AiBlockReason;
  /** 画面に出す AI の名前（プロバイダの表示名。決め打ちしない） */
  readonly aiName?: string;
  /**
   * 送り始めてから止まったか。始める前の関所・確かめで止まったなら false
   * （「走りませんでした」と「途中で止まりました」を言い分ける）
   */
  readonly during: boolean;
  /**
   * 作者が次に取れる操作（`recoveryForAIError` の文）。止まった理由のときだけ。
   * 鍵・未設定・届かないはボタンが次の一手を担う
   */
  readonly next?: string;
}

/** いまの段の範囲 */
export interface QuietAiStep {
  /** その段の機能の割り当て（`AssignableFeature`） */
  readonly features: ReadonlySet<string>;
  /** その段が使うプロバイダの id */
  readonly providerIds: ReadonlySet<string>;
  readonly onBlocked: (signal: AiBlockSignal) => void;
}

let current: QuietAiStep | undefined;

/**
 * まとめ実行の1段のあいだ、範囲の中の知らせを受け取る。
 *
 * @returns 外す関数（段が終わったら必ず呼ぶ。`finally` で）
 */
export function beginQuietAiStep(step: QuietAiStep): () => void {
  current = step;
  return () => {
    if (current === step) current = undefined;
  };
}

/**
 * 範囲の中なら、知らせの代わりに理由を渡す口を返す。範囲の外なら undefined
 * （呼ぶ側は今までどおり知らせを出す）。
 */
export function quietAiSinkFor(target: {
  readonly feature?: string;
  readonly providerId?: string;
}): ((signal: AiBlockSignal) => void) | undefined {
  const step = current;
  if (!step) return undefined;
  const hit =
    (target.feature !== undefined && step.features.has(target.feature)) ||
    (target.providerId !== undefined && step.providerIds.has(target.providerId));
  return hit ? step.onBlocked : undefined;
}

/**
 * 送信の失敗の種別から、鍵の失敗かを決める（鍵の失敗だけを拾う）。
 *
 * 時間切れ・届かないは1チャンクだけのこともあり、機能の側が回数を数えて扱う
 * （`isConnectivityFailure`）。ここで拾うと、1チャンクの時間切れで段ごと
 * 「走らなかった」と言うことになる。
 */
export function keyReasonOfCallFailure(kind: string): AiGrayReason | undefined {
  return kind === "authentication_failed" || kind === "permission_denied"
    ? "keyRejected"
    : undefined;
}

/**
 * 実際の送信が失敗したときに呼ぶ（`ai/meteredProvider.ts`）。
 * いまの段のプロバイダで、鍵の失敗なら段へ渡す。それ以外は何もしない。
 */
export function reportAiCallFailure(
  providerId: string,
  kind: string,
  aiName?: string
): void {
  const reason = keyReasonOfCallFailure(kind);
  if (!reason) return;
  const step = current;
  if (!step || !step.providerIds.has(providerId)) return;
  step.onBlocked({ reason, aiName, during: true });
}

/**
 * 機能が「止める」と決めた失敗の種別から、段が止まった理由を決める
 * （鍵の2種は `reportAiCallFailure` の道で届くので、ここでは扱わない）。
 */
export function stopReasonOfFatalFailure(kind: string): AiStopReason | undefined {
  switch (kind) {
    case "insufficient_credit":
      return "creditOut";
    case "rate_limited":
      return "rateLimited";
    case "model_load_failed":
      return "modelLoadFailed";
    default:
      return undefined;
  }
}

/**
 * 機能が残りを送らないと決めた所（`isFatalProviderFailure` で止める所・
 * 1回きりの呼び出しが失敗した所）で呼ぶ（設計書6.120.7）。いまの段の機能なら、
 * 止まった理由を段へ渡す。
 *
 * **送信の口（`reportAiCallFailure`）では拾わない。** 回数の上限は待って
 * やり直せば通ることがあり（`rateLimitRetry.ts`）、チャンクを同時に送るので、
 * 送信の口では「機能があきらめたか」が分からない。同じ AI を使う相談などの
 * 割り込みも混ざる。だから**機能の割り当ての名前だけ**で範囲を引く
 * （プロバイダでは引かない）。
 *
 * 一度渡したら取り消さない——同時に送った別のチャンクがあとで通っても、
 * 機能はもう残りを送らないので、段は走り切っていない。
 *
 * @param feature その機能の割り当て（`AssignableFeature`）
 * @param aiName 画面に出す AI の名前（決め打ちしない）
 * @param options.partial 途中まで結果が出うる機能か（チャンクで回す機能は真、
 *   1回きりの呼び出しは偽）。件数を持たない段で「途中で止まりました」と
 *   「走りませんでした」を言い分ける
 */
export function reportStepStopped(
  feature: string,
  error: unknown,
  aiName?: string,
  options: { readonly partial?: boolean } = {}
): void {
  if (!(error instanceof AIError)) return;
  const reason = stopReasonOfFatalFailure(error.kind);
  if (!reason) return;
  const sink = quietAiSinkFor({ feature });
  if (!sink) return;
  sink({
    reason,
    aiName,
    during: options.partial ?? true,
    // 次の一手は種別から作る（エラー文から原因を当てない。実装ルール5）
    next: recoveryForAIError(error),
  });
}

/** 鍵の失敗・未設定・届かない（メニューの灰色と同じ理由）か */
export function isAiGrayReason(reason: AiBlockReason): reason is AiGrayReason {
  return reason === "keyRejected" || reason === "unset" || reason === "unreachable";
}

/**
 * 同じ段に2つの理由が届いたとき、どちらを残すか。**鍵（灰色の理由）を優先する**
 * ——鍵を直さないと、残高を足しても待っても走らない。灰色どうし・止まった理由
 * どうしは先に届いたほう
 */
export function preferBlockSignal(
  kept: AiBlockSignal | undefined,
  incoming: AiBlockSignal
): AiBlockSignal {
  if (!kept) return incoming;
  if (!isAiGrayReason(kept.reason) && isAiGrayReason(incoming.reason)) return incoming;
  return kept;
}
