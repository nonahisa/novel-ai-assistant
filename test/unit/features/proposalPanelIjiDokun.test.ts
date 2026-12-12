import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { arrivalNoticeText } from "../../../src/features/proposalPanel";
import { findingCategoryOf, findingRestoreOf } from "../../../src/core/findingSource";

/**
 * 提案パネルでの異字同訓の扱い（設計書6.9.4）。E2E を回せないので、分類名で
 * 分かれる所をここで見る。
 */

describe("異字同訓の分類", () => {
  test("届いた知らせは「検知」と言わない（推敲と同じく提案）", () => {
    expect(arrivalNoticeText("試しの作品", "異字同訓", 3)).toBe(
      "「試しの作品」の異字同訓が終わりました（3件）"
    );
  });

  test("数日残す指摘として記録し、同じ分類のタブへ戻す", () => {
    expect(findingCategoryOf("異字同訓")).toBe("proofread");
    expect(findingRestoreOf({ category: "proofread", label: "異字同訓" })).toEqual({
      shape: "item",
      panelCategory: "異字同訓",
    });
  });

  test("まとめて適用は出さず、届いても当てない", () => {
    const source = readFileSync(
      resolve(__dirname, "../../../src/features/proposalPanel.ts"),
      "utf8"
    );
    expect(source).toContain('this.category !== "異字同訓"');
    expect(source).toContain('if (scope.category === "異字同訓") {');
  });
});
