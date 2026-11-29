import { describe, expect, test } from "vitest";
import { describeLibraryHeading, shortDate } from "../../../src/core/gitSyncStatusText";
import type { GitSyncStatus } from "../../../src/core/git";

/**
 * 書庫の見出しの説明（設計書6.97.7）。印は作品の行と同じ言い方で、数は置き場ぜんぶ。
 * 日付は置き場の最後の記録の日。期待値の日時はローカル時刻で作る（時差で落とさない）
 */

const NOW = new Date(2026, 10, 29, 12, 0);
const TODAY = new Date(2026, 10, 29, 9, 5).toISOString();

function tracked(over: Partial<Extract<GitSyncStatus, { kind: "tracked" }>> = {}): GitSyncStatus {
  return {
    kind: "tracked",
    root: "C:/lib",
    branch: "main",
    upstream: "origin/main",
    behind: 0,
    ahead: 0,
    behindHere: 0,
    aheadHere: 0,
    dirty: 0,
    dirtyHere: 0,
    unmerged: 0,
    lastCommitAt: TODAY,
    ...over,
  };
}

describe("describeLibraryHeading", () => {
  test("何も待っていなければ日付だけ", () => {
    expect(describeLibraryHeading({ status: tracked(), conflictedCount: 0, now: NOW })).toBe(
      "11/29"
    );
  });

  test("記録待ち・送信待ち・受け取りは置き場ぜんぶの数で、作品の行と同じ言い方", () => {
    const sending = tracked({ dirty: 3, dirtyHere: 1, ahead: 6, aheadHere: 2 });
    expect(describeLibraryHeading({ status: sending, conflictedCount: 0, now: NOW })).toBe(
      "［記録待ち3・送信待ち6］11/29"
    );
    const receiving = tracked({ behind: 4, behindHere: 1 });
    expect(describeLibraryHeading({ status: receiving, conflictedCount: 0, now: NOW })).toBe(
      "［受け取り4］11/29"
    );
  });

  test("競合があれば競合を先に置く", () => {
    const status = tracked({ dirty: 2 });
    expect(describeLibraryHeading({ status, conflictedCount: 1, now: NOW })).toBe(
      "［⚠競合1件・記録待ち2］11/29"
    );
  });

  test("分かれていれば「分岐」を添える", () => {
    const status = tracked({ ahead: 1, behind: 2 });
    expect(describeLibraryHeading({ status, conflictedCount: 0, now: NOW })).toBe(
      "［送信待ち1・受け取り2・分岐］11/29"
    );
  });

  test("送り先が無い・まだ送っていない置き場も、作品の行と同じ言い方", () => {
    expect(
      describeLibraryHeading({
        status: { kind: "no_remote", root: "C:/lib", dirty: 2, dirtyHere: 0, lastCommitAt: TODAY },
        conflictedCount: 0,
        now: NOW,
      })
    ).toBe("［記録待ち2］11/29");
    expect(
      describeLibraryHeading({
        status: { kind: "no_upstream", root: "C:/lib", branch: "main", dirty: 0, dirtyHere: 0 },
        conflictedCount: 0,
        now: NOW,
      })
    ).toBe("［未送信］");
  });

  test("記録が1つも無い・状態がまだ無い・git を使っていないときは、出すものだけ", () => {
    expect(
      describeLibraryHeading({ status: tracked({ lastCommitAt: undefined }), conflictedCount: 0, now: NOW })
    ).toBeUndefined();
    expect(describeLibraryHeading({ status: undefined, conflictedCount: 0, now: NOW })).toBeUndefined();
    expect(
      describeLibraryHeading({ status: { kind: "not_a_repo" }, conflictedCount: 2, now: NOW })
    ).toBe("［⚠競合2件］");
  });
});

describe("shortDate", () => {
  test("同じ年は月/日、年が違えば年も書く。読めなければ undefined", () => {
    expect(shortDate(TODAY, NOW)).toBe("11/29");
    expect(shortDate(new Date(2025, 0, 3, 8).toISOString(), NOW)).toBe("2025/1/3");
    expect(shortDate("読めない", NOW)).toBeUndefined();
  });
});
