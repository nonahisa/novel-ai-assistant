import fs from "node:fs";
import nodePath from "node:path";
import { describe, expect, test } from "vitest";
import {
  AIError,
  AIFetchCeilingTimeoutError,
  FETCH_CEILING_RECOVERY,
  recoveryForAIError,
} from "../../../src/ai/types";
import { completionStepFor, nextStepForFailures } from "../../../src/core/failureNextStep";

/**
 * まとめて送る検知の終わりの知らせに添える、次の一手（1つだけ）。
 * 前は「ログで理由を確かめ」としか言わず、種別ごとの一手も Strata のメモリの案内もログにしか無かった
 */
const failure = (kind: AIError["kind"], message = "落ちた") => new AIError(message, kind);

describe("失敗の種別から、次の一手を1つ選ぶ", () => {
  test("失敗が無い・中止だけなら、何も言わない", () => {
    expect(nextStepForFailures([])).toBeUndefined();
    expect(nextStepForFailures([failure("aborted"), failure("aborted")])).toBeUndefined();
  });

  test("種別が混ざったら、いちばん多い物を1つ。中止は数えない", () => {
    const step = nextStepForFailures([
      failure("not_running"), failure("aborted"), failure("aborted"), failure("aborted"),
      failure("rate_limited"), failure("rate_limited"),
    ]);
    expect(step).toMatchObject({ kind: "rate_limited", text: recoveryForAIError(failure("rate_limited")), fromProvider: false });
  });

  test("同じ数なら、先に起きた物", () => {
    expect(nextStepForFailures([failure("context_overflow"), failure("not_running")])?.kind).toBe("context_overflow");
    expect(nextStepForFailures([failure("not_running"), failure("context_overflow")])?.kind).toBe("not_running");
  });

  test("エラー文から原因を当てない（決めるのは種別だけ）", () => {
    expect(nextStepForFailures([failure("bad_response", "HTTP 429 残高不足 timeout")])?.text).toBe(
      recoveryForAIError(failure("bad_response"))
    );
  });

  test("通信の上限で切れた時間切れには、待ち時間の話をしない", () => {
    expect(nextStepForFailures([new AIFetchCeilingTimeoutError("切れた", undefined, 300, 600)])?.text).toBe(FETCH_CEILING_RECOVERY);
  });

  test("AI の側が一手を添えていれば（Strata のメモリの案内）、種別の文の代わりにそれを出す。少ない種別の物は出さない", () => {
    const hinted = failure("bad_response");
    hinted.nextStep = "メモリを空けると動くことがあります。";
    expect(nextStepForFailures([failure("bad_response"), hinted])).toMatchObject({
      kind: "bad_response", text: hinted.nextStep, fromProvider: true,
    });
    expect(nextStepForFailures([failure("rate_limited"), failure("rate_limited"), hinted])?.kind).toBe("rate_limited");
  });
});

describe("時間切れの案内（チューニング・通信の上限）との重なり", () => {
  const ceiling = () => new AIFetchCeilingTimeoutError("切れた", undefined, 300, 600);
  const step = (failures: AIError[]) => {
    const ceilings = failures.filter((one) => one instanceof AIFetchCeilingTimeoutError).length;
    const timeouts = failures.filter((one) => one.kind === "timeout").length;
    return completionStepFor({ aiFailures: failures, timedOut: timeouts > ceilings, ceilingTimedOut: ceilings > 0 });
  };

  test("時間切れがいちばん多ければ、今までの案内", () => {
    expect(step([failure("timeout"), failure("timeout"), failure("rate_limited")])).toEqual({ note: "", tuning: true, ceiling: false });
    expect(step([ceiling(), ceiling(), failure("timeout")])).toEqual({ note: "", tuning: true, ceiling: true });
    expect(step([ceiling(), ceiling()])).toEqual({ note: "", tuning: false, ceiling: true });
  });

  test("ほかの種別のほうが多ければ、その一手。時間切れが1件でもあれば、チューニングへの誘いも残す（作者の要望 2026-08-30）", () => {
    const failures = [failure("timeout"), failure("output_deadline"), failure("output_deadline")];
    expect(step(failures)).toEqual({ note: recoveryForAIError(failures[1]), tuning: true, ceiling: false });
    expect(step([failure("rate_limited"), failure("rate_limited"), ceiling()])).toEqual({ note: recoveryForAIError(failure("rate_limited")), tuning: false, ceiling: false });
  });

  test("時間切れでも、AI の側の一手（メモリの取り合い）があればそれだけ", () => {
    const hinted = failure("timeout");
    hinted.nextStep = "メモリを空けると動くことがあります。";
    expect(step([hinted])).toEqual({ note: hinted.nextStep, tuning: false, ceiling: false });
    // 一手の付いた別の種別が多いだけなら、時間切れの誘いは残す
    const memory = failure("bad_response");
    memory.nextStep = "メモリを空けると動くことがあります。";
    expect(step([memory, memory, failure("timeout")])).toEqual({ note: memory.nextStep, tuning: true, ceiling: false });
  });

  test("時間切れの案内を持たない機能では、種別の一手を出す。失敗を渡さない知らせは今までどおり", () => {
    expect(completionStepFor({ aiFailures: [failure("timeout")] }).note).toBe(recoveryForAIError(failure("timeout")));
    expect(completionStepFor({ timedOut: true })).toEqual({ note: "", tuning: true, ceiling: false });
  });
});

/** 知らせの組み立てとチャンクの受け取りは VS Code に依るので、つなぎは文字で見る（runCompletionNotice と同じ） */
describe("失敗を知らせまで運ぶ", () => {
  const read = (file: string) => fs.readFileSync(nodePath.join(__dirname, "../../../src", file), "utf8");

  test("AI の失敗を数える所は、どれも失敗そのものを控えている", () => {
    for (const name of [
      "checkTypos", "checkProofread", "checkDeviations", "checkContradictions",
      "checkFactContradictions", "checkForeshadows", "checkIjiDokun",
    ]) {
      const code = read(`features/${name}.ts`);
      // 数えてすぐ詳細をログに残す所（送って落ちた所）で、控え忘れていないか
      const forgotten = [...code.matchAll(/failed(?:Chunks|Batches)\+\+;\n\s*log\.failure\([^}]*?詳細:/g)];
      expect(forgotten.map((match) => match[0]), name).toEqual([]);
      expect(code, name).toContain("aiFailures.push(");
      expect(code, name).toMatch(/\baiFailures(?:,|: )/);
    }
  });

  test("AI の失敗を数える知らせは、どれも控えた失敗を渡している", () => {
    const code = read("extension.ts");
    const calls = [...code.matchAll(/notifyRunCompletion\(\{[\s\S]*?\n\s*\}\);/g)].map((match) => match[0]);
    const missing = calls.filter((call) => !call.includes("failedCount: 0,") && !call.includes("aiFailures: result.aiFailures"));
    expect(calls.length).toBeGreaterThanOrEqual(10);
    expect(missing).toEqual([]);
  });
});
