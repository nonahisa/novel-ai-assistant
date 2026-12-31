import { describe, expect, test } from "vitest";
import { checkReading, needsReading, readingFromRuby } from "../../../src/core/characterReading";

/** 人物の読みの案（設計書6.126、P-16） */

test("漢字があって読みの無い名前だけが対象", () => {
  expect(needsReading({ name: "見本花子", reading: null })).toBe(true);
  expect(needsReading({ name: "見本花子", reading: "みほんはなこ" })).toBe(false);
  expect(needsReading({ name: "ハナコ", reading: null })).toBe(false);
});

describe("本文のルビから", () => {
  const rubies = [{ base: "見本", reading: "みほん" }, { base: "花子", reading: "ハナコ" }, { base: "灯", reading: "あかり" }, { base: "灯", reading: "ともり" }];
  test.each([
    ["見本花子", "みほんはなこ"],
    ["見本 花子", "みほんはなこ"],
    ["花子ママ", "はなこまま"],
    // 一部しか分からない・読みが2通りある名前は決めない
    ["見本次郎", undefined],
    ["灯", undefined],
  ])("%s → %s", (name, expected) => expect(readingFromRuby(name, rubies)).toBe(expected));
});

describe("AIの読みの確かめ", () => {
  test.each([
    ["見本花子", "みほん はなこ", "みほんはなこ"],
    ["指輪の男", "ゆびわのおとこ", "ゆびわのおとこ"],
    ["リズ姫", "リズヒメ", "りずひめ"],
    // 漢字のまま・別の名前の読み・名前のかなが抜けた読み・空
    ["見本花子", "見本はなこ", undefined],
    ["指輪の男", "みほんはなこ", undefined],
    ["リズ姫", "ひめ", undefined],
    ["見本花子", "", undefined],
    ["見本花子", null, undefined],
  ])("%s に %s → %s", (name, answer, expected) => expect(checkReading(name, answer)).toBe(expected));
});
