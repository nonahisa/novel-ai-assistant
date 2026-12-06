import type { AiGrayReason } from "./aiReachability";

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
 */

/** まとめ実行の段が受け取る1件 */
export interface AiBlockSignal {
  readonly reason: AiGrayReason;
  /** 画面に出す AI の名前（プロバイダの表示名。決め打ちしない） */
  readonly aiName?: string;
  /**
   * 送り始めてから止まったか。始める前の関所・確かめで止まったなら false
   * （「走りませんでした」と「途中で止まりました」を言い分ける）
   */
  readonly during: boolean;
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
