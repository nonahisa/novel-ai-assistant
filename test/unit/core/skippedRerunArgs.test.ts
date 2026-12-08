import { describe, expect, test } from "vitest";
import {
  SKIPPED_RERUN_KIND,
  skippedRerunArgs,
  skippedRerunOf,
} from "../../../src/core/skippedRerunArgs";
import {
  EPISODE_PROOFREADING_CHECKS,
  PROOFREADING_CHECKS,
  isSuiteConfirmed,
} from "../../../src/core/proofreadingSuite";
import { isManuscriptKeyArgs } from "../../../src/core/manuscriptKeys";
import { DETAIL_MENU_ARGS, isDetailMenuArgs } from "../../../src/core/workTarget";

/**
 * 走らせ直しの印（設計書6.120.7）。命令の第2引数にはほかの入口からも値が届くので、
 * 取り違えないこと・段の一覧に無い id を通さないことを見る。
 */

const suiteAllowed = (episodeFile: string | undefined): readonly string[] =>
  (episodeFile ? EPISODE_PROOFREADING_CHECKS : PROOFREADING_CHECKS).map((check) => check.id);
const WORK = "C:/作品";
const typos = PROOFREADING_CHECKS.find((check) => check.id === "typos");

describe("走らせ直しの印を作って読む", () => {
  test("作った印は、そのまま読める（話の場所も）", () => {
    expect(typos).toBeDefined();
    expect(skippedRerunOf(skippedRerunArgs(["typos", "proofread"]), suiteAllowed, WORK)).toEqual({
      kind: "rerun",
      ids: ["typos", "proofread"],
    });
    const episode = EPISODE_PROOFREADING_CHECKS[0].id;
    expect(
      skippedRerunOf(skippedRerunArgs([episode], "C:/作品/第1話.txt"), suiteAllowed, WORK)
    ).toEqual({ kind: "rerun", ids: [episode], episodeFile: "C:/作品/第1話.txt" });
  });

  test("印でない値は、ふだんの実行として読む", () => {
    for (const value of [undefined, null, "typos", 3, [], {}, { kind: "other", ids: ["typos"] }]) {
      expect(skippedRerunOf(value, suiteAllowed, WORK), JSON.stringify(value)).toEqual({ kind: "none" });
    }
  });

  test("ほかの印（まとめ実行の段への印・原稿のキー・詳細メニュー）を走らせ直しと読まない", () => {
    const suiteMark = { suite: { confirmed: true, holdsRun: true } };
    expect(skippedRerunOf(suiteMark, suiteAllowed, WORK)).toEqual({ kind: "none" });
    expect(skippedRerunOf({ source: "manuscriptEditor" }, suiteAllowed, WORK)).toEqual({ kind: "none" });
    expect(skippedRerunOf(DETAIL_MENU_ARGS, suiteAllowed, WORK)).toEqual({ kind: "none" });
  });

  test("走らせ直しの印は、ほかの印の見分け関数にも当たらない", () => {
    const mark = skippedRerunArgs(["typos"]);
    // 前提の関門は第2引数のこの印で関門を飛ばす。走らせ直しは関門を通す
    expect(isSuiteConfirmed(mark)).toBe(false);
    expect(isManuscriptKeyArgs(mark)).toBe(false);
    expect(isDetailMenuArgs(mark)).toBe(false);
  });

  test("段の一覧に無い id・文字列でない id は落とし、重なりは1つにする", () => {
    expect(
      skippedRerunOf(
        { kind: SKIPPED_RERUN_KIND, ids: ["typos", "deleteAll", 7, null, "typos"] },
        suiteAllowed,
        WORK
      )
    ).toEqual({ kind: "rerun", ids: ["typos"] });
  });

  test("話の道では、話1つに絞れない校正を通さない", () => {
    const notEpisode = PROOFREADING_CHECKS.find(
      (check) => !EPISODE_PROOFREADING_CHECKS.some((item) => item.id === check.id)
    );
    // 全部が話に絞れる並びなら、この試験は意味を持たない
    expect(notEpisode).toBeDefined();
    expect(
      skippedRerunOf(skippedRerunArgs([notEpisode?.id ?? ""], "C:/作品/第1話.txt"), suiteAllowed, WORK)
    ).toEqual({ kind: "invalid" });
  });

  test("作品のフォルダーの外の話の場所は通さない", () => {
    const episode = EPISODE_PROOFREADING_CHECKS[0].id;
    for (const file of ["C:/別の作品/第1話.txt", "C:/作品2/第1話.txt", "C:/作品/../外/第1話.txt"]) {
      expect(skippedRerunOf(skippedRerunArgs([episode], file), suiteAllowed, WORK), file).toEqual({
        kind: "invalid",
      });
    }
  });

  test("印の形で走らせる段が読めなければ、ふだんの実行（全部の段）へ落とさない", () => {
    for (const value of [
      { kind: SKIPPED_RERUN_KIND },
      { kind: SKIPPED_RERUN_KIND, ids: "typos" },
      { kind: SKIPPED_RERUN_KIND, ids: [] },
      { kind: SKIPPED_RERUN_KIND, ids: ["deleteAll"] },
      { kind: SKIPPED_RERUN_KIND, ids: ["typos"], episodeFile: 3 },
      { kind: SKIPPED_RERUN_KIND, ids: ["typos"], episodeFile: "" },
    ]) {
      expect(skippedRerunOf(value, suiteAllowed, WORK), JSON.stringify(value)).toEqual({
        kind: "invalid",
      });
    }
  });
});
