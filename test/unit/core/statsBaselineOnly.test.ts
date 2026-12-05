import { describe, expect, test } from "vitest";
import { isBaselineOnlyStatsChange } from "../../../src/core/writingStatsFiles";
import { countBaselineOnlyStats } from "../../../src/core/gitSetup";
import { planSyncTarget, type SyncTargetState } from "../../../src/core/syncAllPlan";
import type { GitCommandRunner, GitSyncStatus } from "../../../src/core/git";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 字数の記録（`.aiwriter/stats/<端末>.json`）の変更が**基準を置き直しただけ**なら、
 * 「すべて同期」で記録・送信する変更に数えない（作者の決定 2026-12-05。モバイル版の
 * `isBaselineOnlyStatsChange` と揃える）。
 *
 * 字数が変わらない保存でも、拡張機能は基準（測った時刻）を書き直す
 * （`core/writingStats.ts` の `no_change`）。それを数えると、保存しただけで
 * 「記録 1件」になり、記録と送信が走っていた。
 */

const base = { net: 100, gross: 120, fileCount: 1, conflictedCount: 0 };
function record(over: { at?: string; days?: unknown[]; deviceId?: string } = {}): string {
  return JSON.stringify({
    schemaVersion: "1",
    deviceId: over.deviceId ?? "desk",
    baseline: { ...base, at: over.at ?? "2026-12-05T01:00:00.000Z" },
    days: over.days ?? [{ date: "2026-12-05", net: 10, gross: 12, saves: 2 }],
  });
}

describe("基準を置き直しただけか", () => {
  test("基準の時刻だけ変わった（字数の変わらない保存）は、基準だけ", () => {
    expect(isBaselineOnlyStatsChange(record(), record({ at: "2026-12-05T02:00:00.000Z" }))).toBe(true);
  });

  test("保存の回数だけ増えた日も、基準だけ", () => {
    const after = record({ days: [{ date: "2026-12-05", net: 10, gross: 12, saves: 3 }] });
    expect(isBaselineOnlyStatsChange(record(), after)).toBe(true);
  });

  test("増減も打った字も0で保存の回数だけの日が足されたのも、基準だけ", () => {
    const after = record({
      days: [
        { date: "2026-12-05", net: 10, gross: 12, saves: 2 },
        { date: "2026-12-06", net: 0, gross: 0, saves: 1, files: { "本文/001.md": { net: 0, gross: 0 } } },
      ],
    });
    expect(isBaselineOnlyStatsChange(record(), after)).toBe(true);
  });

  test("書いた字が増えれば、基準だけではない", () => {
    const after = record({ days: [{ date: "2026-12-05", net: 15, gross: 17, saves: 3 }] });
    expect(isBaselineOnlyStatsChange(record(), after)).toBe(false);
  });

  test("初めての記録は、日の記録が空なら基準だけ・あれば基準だけではない", () => {
    expect(isBaselineOnlyStatsChange(undefined, record({ days: [] }))).toBe(true);
    expect(isBaselineOnlyStatsChange(undefined, record())).toBe(false);
  });

  test("どちらかが読めない（壊れている）・端末が違うときは、基準だけと言わない", () => {
    expect(isBaselineOnlyStatsChange(record(), "<<<<<<< HEAD\n{")).toBe(false);
    expect(isBaselineOnlyStatsChange("{", record())).toBe(false);
    expect(isBaselineOnlyStatsChange(record(), undefined)).toBe(false);
    expect(isBaselineOnlyStatsChange(record(), record({ deviceId: "note" }))).toBe(false);
  });
});

describe("置き場の基準だけの記録を数える", () => {
  const STATS = ".aiwriter/stats/desk.json";
  const OTHER = ".aiwriter/stats/note.json";

  function runner(head: Record<string, string>, status: string): GitCommandRunner {
    return async (args) => {
      if (args[0] === "status") return { code: 0, stdout: status, stderr: "" };
      if (args[0] === "show") {
        const path = args[1]?.replace(/^HEAD:/, "") ?? "";
        return path in head
          ? { code: 0, stdout: head[path] ?? "", stderr: "" }
          : { code: 128, stdout: "", stderr: "fatal: path does not exist" };
      }
      return { code: 1, stdout: "", stderr: "" };
    };
  }

  test("基準だけの記録を数え、本文と字数の増えた記録は数えない", async () => {
    const status = [` M ${STATS}`, ` M ${OTHER}`, " M 作品A/本文/001.md", ""].join("\0");
    const working: Record<string, string> = {
      [STATS]: record({ at: "2026-12-05T03:00:00.000Z" }),
      [OTHER]: record({ deviceId: "note", days: [{ date: "2026-12-05", net: 50, gross: 50, saves: 1 }] }),
    };
    const run = runner({ [STATS]: record(), [OTHER]: record({ deviceId: "note" }) }, status);
    const count = await countBaselineOnlyStats("C:/書庫", run, async (path) => working[path]);
    expect(count).toBe(1);
  });

  test("状態を読めなければ0（数えない。記録する側に倒す）", async () => {
    const run: GitCommandRunner = async () => ({ code: 128, stdout: "", stderr: "" });
    expect(await countBaselineOnlyStats("C:/書庫", run, async () => record())).toBe(0);
  });
});

describe("すべて同期の手順", () => {
  const status: GitSyncStatus = {
    kind: "tracked",
    root: "C:/書庫",
    branch: "main",
    upstream: "origin/main",
    behind: 0,
    ahead: 0,
    dirty: 0,
    behindHere: 0,
    aheadHere: 0,
    dirtyHere: 0,
    unmerged: 0,
  };
  function state(over: Partial<SyncTargetState>): SyncTargetState {
    return {
      folderPath: "C:/書庫",
      label: "書庫",
      works: [{ id: "w1", title: "作品A", folderPath: "C:/書庫/作品A" } as WorkEntry],
      status,
      trackable: 0,
      ...over,
    };
  }

  test("変わったのが基準だけの記録なら、記録も送信もしない", () => {
    const plan = planSyncTarget(state({ trackable: 1, baselineOnly: 1 }));
    expect(plan.commit).toBe(false);
    expect(plan.push).toBe(false);
    expect(plan.skip).toBe("nothing");
  });

  test("ほかの変更があれば、基準だけの記録も一緒に記録して送る", () => {
    const plan = planSyncTarget(state({ trackable: 2, baselineOnly: 1 }));
    expect(plan.commit).toBe(true);
    expect(plan.push).toBe(true);
  });

  test("送り先が無い置き場でも、基準だけなら記録しない", () => {
    const plan = planSyncTarget(state({ status: { kind: "no_remote", root: "C:/書庫" } as GitSyncStatus, trackable: 1, baselineOnly: 1 }));
    expect(plan.commit).toBe(false);
  });
});
