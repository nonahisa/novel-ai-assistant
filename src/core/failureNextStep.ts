import { isFetchCeilingTimeout, recoveryForAIError, type AIError } from "../ai/types";

/** まとめて送った処理の失敗から選んだ、作者への次の一手 */
export interface FailureNextStep {
  kind: AIError["kind"];
  /** 待ち時間の設定より先に、通信の上限で切れた時間切れか */
  ceiling: boolean;
  text: string;
  /** AI の側が添えた一手か（`AIError.nextStep`）。種別ごとの決まった文なら false */
  fromProvider: boolean;
}

/** 終わりの知らせに添える物。note のほかは、時間切れの案内（知らせの側が文を持つ）を出すか */
export interface CompletionStep {
  note: string;
  /** チューニングへの誘いとボタン */
  tuning: boolean;
  /** 通信の上限で切れたことの案内 */
  ceiling: boolean;
}

/**
 * 終わりの知らせに添える一手を決める。いちばん多い種別の一手を1つだけ言う。ただし、待ち時間で切れた分が
 * **1件でもあれば、チューニングへの誘いは残す**（作者の要望 2026-08-30。測って直せるのはこれだけ）。
 * AI の側の一手（メモリの取り合いなど）は時間切れの案内より先——取り合ったまま待ち時間を測っても、
 * 合わない秒数になる
 */
export function completionStepFor(options: {
  aiFailures?: readonly AIError[];
  timedOut?: boolean;
  ceilingTimedOut?: boolean;
}): CompletionStep {
  const tuning = options.timedOut === true;
  const ceiling = options.ceilingTimedOut === true;
  const step = nextStepForFailures(options.aiFailures ?? []);
  if (!step) return { note: "", tuning, ceiling };
  if (step.kind === "timeout" && !step.fromProvider && (tuning || ceiling)) {
    return step.ceiling
      ? { note: "", tuning, ceiling: true }
      : { note: "", tuning: true, ceiling: false };
  }
  return { note: step.text, tuning: tuning && !(step.kind === "timeout" && step.fromProvider), ceiling: false };
}

/**
 * 落ちた回の失敗から、次の一手を**1つだけ**選ぶ（2026-12-26）。
 *
 * まとめて送る検知は、理由をログにだけ残していた。種別が混ざったら、いちばん多い物を採る（同じ数なら先に
 * 起きた物）。並べて出すと、どれからすればよいか分からない。**エラー文は読まない**（実装ルール5）。
 * 作者が中止した分は失敗ではないので数えない
 */
export function nextStepForFailures(failures: readonly AIError[]): FailureNextStep | undefined {
  const groups = new Map<string, AIError[]>();
  for (const failure of failures) {
    if (failure.kind === "aborted") continue;
    // 同じ時間切れでも、通信の上限で切れた物は効く操作が違う
    const key = isFetchCeilingTimeout(failure) ? "ceiling" : failure.kind;
    groups.set(key, [...(groups.get(key) ?? []), failure]);
  }
  let most: AIError[] = [];
  for (const group of groups.values()) {
    if (group.length > most.length) most = group;
  }
  if (most.length === 0) return undefined;
  const hinted = most.find((failure) => failure.nextStep);
  return {
    kind: most[0].kind,
    text: hinted?.nextStep ?? recoveryForAIError(most[0]),
    fromProvider: hinted !== undefined,
    ceiling: isFetchCeilingTimeout(most[0]),
  };
}
