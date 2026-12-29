import { describe, expect, test } from "vitest";
import {
  describeTypoLearning,
  parseTypoLearning,
  standingPairs,
  typoContext,
  type TypoLearningPair,
} from "../../../src/core/typoLearning";

/** 誤字脱字の学習用データの1件の形（設計書6.8.22） */

const pair = (id: string, decision: TypoLearningPair["decision"] = "applied"): TypoLearningPair => ({
  v: 1, kind: "pair", id, workId: "w", time: "", origin: "ai", decision,
  providerId: "ollama", model: "m", target: "走つた", suggestion: "走った",
  paragraph: "彼は走つた。", at: 2, before: "", after: "",
});

describe("前後の文", () => {
  test("空の行を飛ばして、前後1段落ずつを取る", () => {
    expect(typoContext("一つ前の前。\n前。\n\n　彼は走つた。\n\n次。\n次の次。", 4, 3, 3)).toEqual({
      paragraph: "　彼は走つた。",
      at: 3,
      before: "前。",
      after: "次。",
    });
  });

  test("最初と最後の段落では、無い側が空になる", () => {
    expect(typoContext("彼は走つた。", 1, 2, 3)).toMatchObject({ before: "", after: "" });
  });

  test.each([0, 90, 250, 497])("長い段落は200字までにし、直す字が必ず入る（%i 字目）", (at) => {
    const long = "あ".repeat(at) + "走つた" + "い".repeat(497 - at);
    const found = typoContext(`${long}\n${long}\n${long}`, 2, at, 3);
    expect(found.paragraph.slice(found.at, found.at + 3)).toBe("走つた");
    for (const text of [found.paragraph, found.before, found.after]) expect(text).toHaveLength(200);
    expect(long.endsWith(found.before)).toBe(true);
    expect(long.startsWith(found.after)).toBe(true);
  });

  test("2つで1字の字の間で切らない", () => {
    const long = `${"𠮷".repeat(150)}走つた${"𠮷".repeat(150)}`;
    const found = typoContext(`あ${long}\n${long}\nあ${long}`, 2, 300, 3);
    for (const text of [found.paragraph, found.before, found.after]) {
      expect(encodeURIComponent.bind(null, text)).not.toThrow();
    }
    expect(found.paragraph.slice(found.at, found.at + 3)).toBe("走つた");
  });
});

describe("数え方", () => {
  test("元に戻した分は引き、もう一度決めた分はあとの判断で数える", () => {
    const undo = { v: 1 as const, kind: "undo" as const, id: "a", workId: "w", time: "" };
    expect(standingPairs([pair("a"), undo])).toEqual([]);
    const rows = [pair("a"), undo, pair("a", "dismissed"), pair("b"), { ...undo, workId: "ほかの作品", id: "b" }];
    expect(standingPairs(rows).map((one) => `${one.id}${one.decision}`)).toEqual(["adismissed", "bapplied"]);
    expect(describeTypoLearning(rows, 234_567)).toBe("適用 1件・無視 1件（0.2MB）");
  });

  test("途中で切れた行と知らない形の行は飛ばし、ほかの行は読む", () => {
    const body = `${JSON.stringify(pair("a"))}\n{"v":1,"kin\n${JSON.stringify({ v: 2 })}\nnull\n${JSON.stringify(pair("b"))}\n`;
    expect(parseTypoLearning(body).map((row) => row.id)).toEqual(["a", "b"]);
  });
});
