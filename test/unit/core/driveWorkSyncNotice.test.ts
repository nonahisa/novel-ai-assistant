import { describe, expect, test } from "vitest";
import { describeDriveWorkSync, type DriveWorkSyncResult } from "../../../src/core/driveWorkSync";

/**
 * 執筆の記録（`.aiwriter/stats/<端末>.json`）は保存のたびに製品が書き換えるので、件数に数えない。
 * GitHub の側と同じ決まり（作者の指摘 2026-08-24「GitHubと同期しても常に1件同期が残る」。設計書5.5.13）。
 * E2E の「2台の往復」で、話を1つ書き足しただけなのに「受け取りました（2件）」と出ていた（2026-12-10）
 */
const STATS = ".aiwriter/stats/gamingpc-7003.json";
const EPISODE = "本文/001_はじまり.txt";

function synced(uploaded: string[], written: string[]): DriveWorkSyncResult {
  return {
    kind: "done",
    uploaded,
    tooLarge: [],
    notSent: [],
    receive: {
      kind: "received",
      written,
      merged: [],
      settingsDecided: [],
      conflicts: [],
      failures: [],
      remoteDeleted: [],
      waiting: [],
    },
  } as unknown as DriveWorkSyncResult;
}

describe("Google ドライブの［保存・同期］の件数に、執筆の記録を数えない", () => {
  test("受け取り：話1つと執筆の記録が届いたら「受け取りました（1件）」", () => {
    const notice = describeDriveWorkSync("作品", synced([], [EPISODE, STATS]));
    expect(notice.text).toBe("「作品」：受け取りました（1件）。");
    expect(notice.wrote).toBe(true);
  });

  test("投稿の記録を合わせ終えていなければ、送っていないことを先に書く", () => {
    const notice = describeDriveWorkSync("作品", { ...synced([], [EPISODE]), held: true } as DriveWorkSyncResult);
    expect(notice.problem).toBe(true);
    expect(notice.text).toBe("「作品」：投稿の記録を話の並びに合わせ終えていないので、Google ドライブへはまだ送っていません。受け取りました（1件）。");
  });

  test("送り：話1つと執筆の記録を送ったら「送りました（1件）」", () => {
    expect(describeDriveWorkSync("作品", synced([EPISODE, STATS], [])).text).toBe("「作品」：送りました（1件）。");
  });

  test("執筆の記録だけなら「変わったものはありませんでした」。手元へ書いたことは伝える（書いた量を数え直すため）", () => {
    const notice = describeDriveWorkSync("作品", synced([STATS], [STATS]));
    expect(notice.text).toBe("「作品」：変わったものはありませんでした。");
    expect(notice.wrote).toBe(true);
  });
});
