import { describe, expect, test } from "vitest";
import {
  describeLikelyWorkReason,
  isDetailMenuArgs,
  orderByLikelyWork,
  DETAIL_MENU_ARGS,
} from "../../../src/core/workTarget";

/**
 * 作品を選ぶ画面で、**いちばんありそうな作品を上に置く**（作者の判断 2026-11-02）。
 *
 * この画面が出るのは、作品を選んでいないときだけになった（設計書6.124.5。前は
 * 詳細メニューから押すたびに出ていた）。Enter だけで進めるので手間は増えず、違う作品
 * ならその場で選び直せる。
 *
 * ## 並びの順
 *
 * 書いている原稿の作品 → 作品一覧で光っている行の作品。簡単ステップメニューと相談の
 * 作品は「選んだ作品」と同じ1つなので、この画面が出るときには無い。
 * 重なったら上の理由だけを出す。
 */

const works = [
  { id: "w-1" },
  { id: "w-2" },
  { id: "w-3" },
  { id: "w-4" },
  { id: "w-5" },
];

describe("作品を選ぶ画面の並び（作品を選んでいないとき）", () => {
  test("原稿 → 作品一覧 の順で上へ出す", () => {
    const ordered = orderByLikelyWork(works, {
      manuscriptWorkId: "w-4",
      treeSelectedId: "w-2",
    });
    expect(ordered.map((entry) => entry.work.id)).toEqual([
      "w-4",
      "w-2",
      "w-1",
      "w-3",
      "w-5",
    ]);
    expect(ordered.map((entry) => entry.reason)).toEqual([
      "manuscript",
      "tree",
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("重なった作品は1度だけ、上の理由で出す", () => {
    const ordered = orderByLikelyWork(works, {
      manuscriptWorkId: "w-3",
      treeSelectedId: "w-3",
    });
    expect(ordered.map((entry) => entry.work.id)).toEqual([
      "w-3",
      "w-1",
      "w-2",
      "w-4",
      "w-5",
    ]);
    expect(ordered[0].reason).toBe("manuscript");
    expect(ordered[1].reason).toBeUndefined();
    expect(ordered.length).toBe(works.length);
  });

  test("手がかりが無ければ、並びはそのまま", () => {
    const ordered = orderByLikelyWork(works, {});
    expect(ordered.map((entry) => entry.work.id)).toEqual(
      works.map((work) => work.id)
    );
    expect(ordered.every((entry) => entry.reason === undefined)).toBe(true);
  });

  test("登録から外れた作品の手がかりは当てにしない", () => {
    const ordered = orderByLikelyWork(works, {
      manuscriptWorkId: "w-9",
      treeSelectedId: "w-2",
    });
    expect(ordered.map((entry) => entry.work.id)).toEqual([
      "w-2",
      "w-1",
      "w-3",
      "w-4",
      "w-5",
    ]);
  });

  test("元の配列を書き換えない", () => {
    const original = [...works];
    orderByLikelyWork(works, { treeSelectedId: "w-5" });
    expect(works).toEqual(original);
  });

  test("上に置いた理由を、説明欄の言葉で返す", () => {
    expect(describeLikelyWorkReason("manuscript")).toBe("いま書いている原稿");
    expect(describeLikelyWorkReason("tree")).toBe("作品一覧で選んでいる作品");
  });
});

describe("詳細メニューから押した印", () => {
  test("印を見分ける", () => {
    expect(isDetailMenuArgs(DETAIL_MENU_ARGS)).toBe(true);
    expect(isDetailMenuArgs({ source: "detailMenu" })).toBe(true);
    expect(isDetailMenuArgs(undefined)).toBe(false);
    expect(isDetailMenuArgs({ source: "manuscriptEditor" })).toBe(false);
    expect(isDetailMenuArgs({ type: "work", work: { id: "w-1" } })).toBe(false);
  });
});
