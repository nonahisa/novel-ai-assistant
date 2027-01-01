import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { WritingStatsStore } from "../../../src/core/writingStatsStore";
import { WritingProgressTracker, type WorkScan } from "../../../src/features/writingProgress";
import type { WorkEntry } from "../../../src/models/types";
import type { WritingMeasurement } from "../../../src/models/writingStats";
import { absPath } from "../support/osPath";

/**
 * 取り込みの直後に基準を置き直せなかったら、次の保存で**取り込んだ字を「今日書いた字」に
 * 数えない**（設計書5.5.6。2026-12-23 のレビュー）。記録が一時的に読めないと置き直しが失敗し、
 * 基準が取り込む前のまま残る。
 */

const work: WorkEntry = {
  id: "work_rebase",
  title: "取り込みの作品",
  folderPath: absPath("novels", "rebase"),
  registeredAt: "2026-08-06T00:00:00.000Z",
};

let net = 0;
const scan = async (): Promise<WorkScan> =>
  ({ stats: { totals: { net, gross: net }, fileCount: 3, conflictedCount: 0 }, episodes: [] }) as unknown as WorkScan;

describe("取り込みのあとの基準の置き直しが失敗したとき", () => {
  let baseline: number;
  let counted: number;
  let failRebaseline: number;

  beforeEach(() => {
    baseline = 1_100;
    counted = 0;
    failRebaseline = 0;
    vi.spyOn(WritingStatsStore.prototype, "rebaseline").mockImplementation(async (m: WritingMeasurement) => {
      if (failRebaseline > 0) {
        failRebaseline -= 1;
        throw new Error("字数の記録を読み込めませんでした（書き直していません）");
      }
      baseline = m.net;
    });
    vi.spyOn(WritingStatsStore.prototype, "record").mockImplementation(async (m: WritingMeasurement) => {
      const delta = m.net - baseline;
      baseline = m.net;
      counted += delta;
      return { stats: {} as never, delta, counted: true };
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("次の記録は置き直しに替え、取り込んだ字を数えない。その次からは数える", async () => {
    const tracker = new WritingProgressTracker("desk-0001", scan);
    failRebaseline = 1;
    net = 6_100; // ほかの機械の 5,000 字を取り込んだ
    await tracker.rebaseline(work);

    net = 6_110; // 10字書いて保存
    expect(await tracker.record(work)).toBeUndefined();
    expect(counted).toBe(0);

    net = 6_130;
    expect(await tracker.record(work)).toMatchObject({ wrote: true });
    expect(counted).toBe(20);
  });

  test("置き直しが続けて失敗する間は、数えずに待つ", async () => {
    const tracker = new WritingProgressTracker("desk-0001", scan);
    failRebaseline = 3;
    net = 6_100;
    await tracker.rebaseline(work);
    await tracker.record(work);
    await tracker.record(work);
    await tracker.record(work);
    net = 6_105;
    await tracker.record(work);
    expect(counted).toBe(5);
  });

  test("置き直しが済んでいれば、いままでどおりすぐ数える", async () => {
    const tracker = new WritingProgressTracker("desk-0001", scan);
    net = 6_100;
    await tracker.rebaseline(work);
    net = 6_110;
    await tracker.record(work);
    expect(counted).toBe(10);
  });

  test("ほかの作品の記録は止めない", async () => {
    const tracker = new WritingProgressTracker("desk-0001", scan);
    failRebaseline = 1;
    net = 6_100;
    await tracker.rebaseline(work);
    await tracker.record({ ...work, id: "work_other" });
    expect(counted).toBe(5_000);
  });
});
