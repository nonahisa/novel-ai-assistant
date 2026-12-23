import { expect, test } from "vitest";
import {
  describeNotationForms,
  notationDetailLine,
} from "../../../src/features/checkNotation";
import { buildNotationSources } from "../../../src/core/notationSources";
import { detectNotationVariants } from "../../../src/core/notationVariants";
import { separateFiles, shiftLineOf, times } from "../support/notationShiftWorks";

/** 表記ゆれの一覧で、書き方の替わった所を見せる行（設計書6.8.9） */
const EXAMPLE = "001.txt 2行目: 荷物が沢山届いた。";

test("替わった所が言えるときは、出現の例の前に出す", () => {
  const files = separateFiles([
    ...times(6, { narration: "KK" }),
    ...times(6, { narration: "HH" }),
  ]);
  expect(notationDetailLine(shiftLineOf(files), EXAMPLE)).toBe(
    `第7話あたりから「たくさん」　例：${EXAMPLE}`
  );
  // 件数の欄は変えない
  const [group] = detectNotationVariants(buildNotationSources(files), { properNouns: [] });
  expect(describeNotationForms(group)).toBe("沢山 12回 / たくさん 12回");
});

test("ほとんど出なくなった書き方も、同じ所に出す", () => {
  const files = separateFiles([
    ...times(20, { narration: "KHH" }),
    ...times(20, { narration: "HH" }),
  ]);
  expect(notationDetailLine(shiftLineOf(files), EXAMPLE)).toBe(
    `第21話あたりから「沢山」がほとんど出ない　例：${EXAMPLE}`
  );
});

test("言えないときは、これまでの行のまま", () => {
  const files = separateFiles(times(12, { narration: "KH" }));
  expect(notationDetailLine(shiftLineOf(files), EXAMPLE)).toBe(EXAMPLE);
});
