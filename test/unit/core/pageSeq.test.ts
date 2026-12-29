import { describe, expect, it } from "vitest";
import { createPageSeq } from "../../../src/core/pageSeq";
import { createAppliedTracker } from "../../../src/core/manuscriptSave";

/**
 * 画面だけが読み込み直すと、画面の便の番号は1から始まり直す（設計書6.25.9。2026-12-27）。
 *
 * 本体の「何番まで裁き終えたか」「何番まで当て終えたか」は同じパネルのまま残るので、
 * そのまま比べると、新しい画面の便がどれも「もう済んだ」に見える。
 */
describe("画面の番号を、読み込み直しをまたいで数え続ける", () => {
  it("読み込み直していなければ、番号は変わらない", () => {
    const seqs = createPageSeq();
    expect(seqs.receive(1)).toBe(1);
    expect(seqs.receive(2)).toBe(2);
    expect(seqs.latest()).toBe(2);
    expect(seqs.toPage(2)).toBe(2);
  });

  it("最初の ready（まだ何も届いていない）でも、番号は変わらない", () => {
    const seqs = createPageSeq();
    seqs.restarted();
    expect(seqs.receive(1)).toBe(1);
    expect(seqs.toPage(1)).toBe(1);
  });

  it("読み込み直したあとの1番は、前の画面のどの便よりも新しい", () => {
    const seqs = createPageSeq();
    seqs.receive(1000);
    seqs.restarted();
    expect(seqs.receive(1)).toBe(1001);
    expect(seqs.latest()).toBe(1001);
    expect(seqs.toPage(1001)).toBe(1);
  });

  it("前の画面の便は、新しい画面の番号では0以下になる（新しい便の返事と取り違えない）", () => {
    const seqs = createPageSeq();
    seqs.receive(1000);
    seqs.restarted();
    seqs.receive(1);
    expect(seqs.toPage(1000)).toBeLessThan(1);
    expect(seqs.toPage(999)).toBeLessThan(1);
  });

  it("続けて2回読み込み直しても、番号は戻らない", () => {
    const seqs = createPageSeq();
    seqs.receive(5);
    seqs.restarted();
    seqs.receive(2);
    seqs.restarted();
    seqs.restarted();
    expect(seqs.receive(1)).toBe(8);
  });

  // 直す前は、新しい画面の便1を「当て終わっている」と見て待たずに保存していた
  it("読み込み直したあとの［保存］も、打った便が当たるまで待つ", async () => {
    const seqs = createPageSeq();
    const applied = createAppliedTracker();
    applied.markApplied(seqs.receive(1000), true);
    seqs.restarted();
    const first = seqs.receive(1);
    let done = false;
    const waiting = applied.waitFor(seqs.fromPage(1), 5_000).then((result) => {
      done = true;
      return result;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    applied.markApplied(first, true);
    expect(await waiting).toBe("applied");
  });

  it("何も打たずに押した［保存］（0番）は、前の画面が送った便まで待つ", async () => {
    const seqs = createPageSeq();
    const applied = createAppliedTracker();
    const last = seqs.receive(3);
    seqs.restarted();
    const waiting = applied.waitFor(seqs.fromPage(0), 5_000);
    applied.markApplied(last, true);
    expect(await waiting).toBe("applied");
  });
});
