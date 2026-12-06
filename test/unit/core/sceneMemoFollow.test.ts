import { describe, expect, test } from "vitest";
import { planSceneMemoFollow, type SceneMemoFollowPanel } from "../../../src/core/sceneMemoFollow";

/**
 * 校正・メモパネルがどの話を出すかの決まり（設計書6.40.4。作者の頼み 2026-12-06
 * 「校正メモパネルですが、開いたエディターに連動しないですね」→「自動で追う＋固定のピン」）。
 */
function panel(overrides: Partial<SceneMemoFollowPanel> = {}): SceneMemoFollowPanel {
  return { workId: "a", currentKey: "a/001", pinned: false, coversFile: true, ...overrides };
}

describe("planSceneMemoFollow", () => {
  test("同じ作品の別の話が前に出たら、その話へ替える", () => {
    expect(planSceneMemoFollow([panel()], { workId: "a", fileKey: "a/002" })).toEqual({
      kind: "episode",
      panelWorkId: "a",
    });
  });

  test("同じ話なら、光る行だけ付け替える（ピンが入っていても）", () => {
    expect(planSceneMemoFollow([panel({ pinned: true })], { workId: "a", fileKey: "a/001" })).toEqual({
      kind: "caret",
      panelWorkId: "a",
    });
  });

  test("ピンが入っていれば、別の話へは替えない", () => {
    expect(planSceneMemoFollow([panel({ pinned: true })], { workId: "a", fileKey: "a/002" })).toBeNull();
  });

  test("話でないファイル（作品の中の設定資料など）では替えない", () => {
    expect(
      planSceneMemoFollow([panel({ coversFile: false })], { workId: "a", fileKey: "a/設定/人物.json" })
    ).toBeNull();
  });

  test("作品の分からない文書では何もしない", () => {
    expect(planSceneMemoFollow([panel()], { workId: undefined, fileKey: "x" })).toBeNull();
  });

  test("別の作品の話が前に出たら、ピンの無いパネルを作品ごと替える", () => {
    expect(
      planSceneMemoFollow([panel({ coversFile: false })], { workId: "b", fileKey: "b/001" })
    ).toEqual({ kind: "work", panelWorkId: "a", toWorkId: "b" });
  });

  test("ピンの入ったパネルは、別の作品へも移らない", () => {
    expect(
      planSceneMemoFollow([panel({ pinned: true, coversFile: false })], { workId: "b", fileKey: "b/001" })
    ).toBeNull();
  });

  test("その作品のパネルが開いていれば、ほかのパネルは動かさない（同じ作品を2枚にしない）", () => {
    const panels = [
      panel({ coversFile: false }),
      panel({ workId: "b", currentKey: "b/001", coversFile: true }),
    ];
    expect(planSceneMemoFollow(panels, { workId: "b", fileKey: "b/002" })).toEqual({
      kind: "episode",
      panelWorkId: "b",
    });
  });

  test("ピンの無いパネルが2枚あっても、別の作品へ移るのは最初の1枚だけ", () => {
    const panels = [
      panel({ workId: "a", coversFile: false, pinned: true }),
      panel({ workId: "c", currentKey: "c/001", coversFile: false }),
      panel({ workId: "d", currentKey: "d/001", coversFile: false }),
    ];
    expect(planSceneMemoFollow(panels, { workId: "b", fileKey: "b/001" })).toEqual({
      kind: "work",
      panelWorkId: "c",
      toWorkId: "b",
    });
  });

  test("その作品のパネルがピンで止まっていれば、ほかのパネルもその作品へは移らない", () => {
    const panels = [
      panel({ workId: "a", coversFile: false }),
      panel({ workId: "b", currentKey: "b/001", pinned: true }),
    ];
    expect(planSceneMemoFollow(panels, { workId: "b", fileKey: "b/002" })).toBeNull();
  });
});
