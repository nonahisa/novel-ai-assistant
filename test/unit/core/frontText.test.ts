import { describe, expect, test } from "vitest";
import { isFromFrontText, shouldRememberCaret } from "../../../src/core/frontText";
import { pathKeyForComparison } from "../../../src/core/pathText";
import { absPath } from "../support/osPath";

/**
 * いま前にある本文からのカーソルの知らせだけを追う決まり（設計書6.36・6.40.4）。
 *
 * 原稿の画面はカーソルを 200ms まとめて送るので、別の話へ替えた直後に、裏へ回った面の知らせが
 * 遅れて届く。校正・メモパネル（1.14.3）、右の単話プロットと「最後のカーソル」（1.14.10）が
 * 同じ決まりを使う。
 */
const EP1 = absPath("小説", "駅の話", "本文", "001.txt");
const EP2 = absPath("小説", "駅の話", "本文", "002.txt");
const COLLECTED = absPath("小説", "駅の話", "本文", "合本.txt");

describe("isFromFrontText", () => {
  test("2話目の原稿が前に出たあと、1話目から遅れて届いた知らせは前の本文ではない", () => {
    expect(isFromFrontText(EP1, { filePath: EP2, active: true }, pathKeyForComparison(EP1))).toBe(false);
  });

  test("いま前の原稿からの知らせは追う（合本の中で話をまたぐカーソルも同じファイルから来る）", () => {
    expect(isFromFrontText(COLLECTED, { filePath: COLLECTED, active: true }, undefined)).toBe(true);
  });

  test("焦点がパネルへ移った直後（原稿は前に無い）でも、最後に前へ出た原稿からの知らせは追う", () => {
    expect(isFromFrontText(EP1, { filePath: EP1, active: false }, pathKeyForComparison(EP1))).toBe(true);
  });

  test("文字の画面で2話目を前に出したあと、最後の原稿の面（1話目）からの知らせは追わない", () => {
    expect(isFromFrontText(EP1, { filePath: EP1, active: false }, pathKeyForComparison(EP2))).toBe(false);
  });

  test("比べる相手が分からないうちは追う（見張りの立つ前に捨て続けない）", () => {
    expect(isFromFrontText(EP1, undefined, undefined)).toBe(true);
  });
});

describe("shouldRememberCaret（［次へ］［戻る］の起点・メモを挿す所）", () => {
  /** 2話目が前にある */
  const ep2Front = (filePath: string): boolean => filePath === EP2;

  test("2話目が自分のカーソルを送ったあとに1話目の遅れた知らせが来たら、2話目の控えを残す", () => {
    expect(shouldRememberCaret(EP1, EP2, ep2Front)).toBe(false);
  });

  test("2話目がまだ自分のカーソルを送っていない間の、1話目の遅れた知らせは覚える（行が新しい）", () => {
    // 捨てると、1話目へ戻ったときの起点が古い行になる（画面は同じ行を送り直さない）
    expect(shouldRememberCaret(EP1, EP1, ep2Front)).toBe(true);
  });

  test("控えがまだ無ければ覚える", () => {
    expect(shouldRememberCaret(EP1, undefined, ep2Front)).toBe(true);
  });

  test("前の本文からの知らせはいつも覚える", () => {
    expect(shouldRememberCaret(EP2, EP1, ep2Front)).toBe(true);
    expect(shouldRememberCaret(EP2, EP2, ep2Front)).toBe(true);
  });
});
