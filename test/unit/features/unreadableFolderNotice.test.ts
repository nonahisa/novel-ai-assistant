import { describe, expect, test } from "vitest";
import { createUnreadableFolderNotifier } from "../../../src/features/unreadableFolderNotice";
import type { WorkEntry } from "../../../src/models/types";
import { absPath } from "../support/osPath";

/**
 * 走査が読めなかったフォルダーの知らせ（設計書5.4.1）。**書く手を止めない・黙らない**の両方を見る。
 */

const work: WorkEntry = {
  id: "w1",
  title: "氷の街",
  folderPath: absPath("novels", "work"),
  registeredAt: "2026-12-24T00:00:00.000Z",
};
const folder = (name: string) => ({ path: absPath("novels", "work", "本文", name), reason: "EPERM" });

function harness() {
  const shown: string[] = [];
  const logged: string[] = [];
  let clock = 0;
  const notify = createUnreadableFolderNotifier({
    show: (message) => shown.push(message),
    log: (_work, path) => logged.push(path),
    now: () => clock,
  });
  return {
    shown,
    logged,
    pass: (ms: number) => (clock += ms),
    scan: (folders: ReturnType<typeof folder>[], announce = false) => notify({ work, folders, announce }),
  };
}

describe("画面や裏の走査", () => {
  test("同じ場所では1度だけ（保存のたびに走査が回るので、毎回出すと書く手を止める）", () => {
    const h = harness();
    for (let i = 0; i < 5; i += 1) {
      h.scan([folder("第2章")]);
      h.pass(60_000);
    }
    expect(h.shown).toHaveLength(1);
    expect(h.logged).toHaveLength(1);
    expect(h.shown[0]).toBe(
      "「氷の街」の「本文/第2章」のフォルダーを読み込めません。中の話は、作品一覧にも字数にも入っていません" +
        "（消したわけではありません）。同期やウイルス対策のソフトが一時的に使っていることがあります。" +
        "少し待ってから、もう一度お試しください。"
    );
  });

  test("別の場所も読めなくなったら、もう一度知らせる", () => {
    const h = harness();
    h.scan([folder("第2章")]);
    h.scan([folder("第2章"), folder("第3章")]);
    expect(h.shown).toHaveLength(2);
    expect(h.shown[1]).toContain("ほか1つ");
  });

  test("読めるようになったら忘れ、また読めなくなったら知らせる", () => {
    const h = harness();
    h.scan([folder("第2章")]);
    h.scan([]);
    h.scan([folder("第2章")]);
    expect(h.shown).toHaveLength(2);
  });

  test("ふつうの作品では何も出さない", () => {
    const h = harness();
    h.scan([]);
    h.scan([], true);
    expect(h.shown).toEqual([]);
  });
});

describe("作者が押した操作（検知・抽出など）", () => {
  test("前に知らせていても、そのつど「中の話を除いて進めています」と言う", () => {
    const h = harness();
    h.scan([folder("第2章")]);
    h.pass(60_000);
    h.scan([folder("第2章")], true);
    h.pass(60_000);
    h.scan([folder("第2章")], true);
    expect(h.shown).toHaveLength(3);
    expect(h.shown[1]).toContain("中の話を除いて進めています");
  });

  test("1つの操作の中で走査が2度回っても、知らせは1つ", () => {
    const h = harness();
    h.scan([folder("第2章")], true);
    h.pass(500);
    h.scan([folder("第2章")], true);
    expect(h.shown).toHaveLength(1);
  });
});
