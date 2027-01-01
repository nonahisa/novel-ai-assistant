import { describe, expect, it } from "vitest";
import { applyNoteFormat, type NoteFormatRequest } from "../../../src/core/noteSurface";

/**
 * 行の書式は1行に1つ。別の書式の行で押したら、印を重ねずに付け替える（モバイル版からの知らせ 2027-01-02：
 * 引用の行に見出しを付けると「## > …」になり、「>」が画面に見えた）
 */
const press = (text: string, action: NoteFormatRequest, start = 0, end = text.length): string =>
  applyNoteFormat(text, start, end, action).text;

describe("note の行の書式の付け替え", () => {
  it.each<[string, NoteFormatRequest, string]>([
    ["> 駅前", "heading2", "## 駅前"],
    ["> 駅前", "heading3", "### 駅前"],
    ["  > 駅前", "heading2", "## 駅前"],
    ["- 駅前", "heading2", "## 駅前"],
    ["## 駅前", "quote", "> 駅前"],
    ["- 駅前", "quote", "> 駅前"],
    ["## 駅前", "bullet", "- 駅前"],
    ["> 駅前", "bullet", "- 駅前"],
    ["## 駅前", "numbered", "1. 駅前"],
    ["> 駅前", "numbered", "1. 駅前"],
  ])("%s で %s を押すと、印が替わる", (text, action, want) => {
    expect(press(text, action)).toBe(want);
  });

  it("付け替えたあとにもう一度押すと外れる", () => {
    expect(press(press("> 駅前", "heading2"), "heading2")).toBe("駅前");
  });

  it("混ざった行は、押した書式にそろう", () => {
    expect(press("> 一\n## 二\n三", "quote")).toBe("> 一\n> 二\n> 三");
    expect(press("> 一\n二", "heading2")).toBe("## 一\n## 二");
    expect(press("> 一\n> 二", "numbered")).toBe("1. 一\n2. 二");
  });

  it("番号は見えている字なので、見出しと引用では残す", () => {
    expect(press("1. はじめに", "heading2")).toBe("## 1. はじめに");
    expect(press("1. はじめに", "quote")).toBe("> 1. はじめに");
  });

  it("外すのは行の頭の印1つだけ。字として見えていた記号は消さない", () => {
    expect(press("> - 駅前", "heading2")).toBe("## - 駅前");
    expect(press(">> 駅前", "heading2")).toBe("## > 駅前");
    expect(press("-5度 > 0度", "heading2")).toBe("## -5度 > 0度");
  });

  it("コードの囲みの中の記号は字なので消さない", () => {
    const text = "```\n> 駅前\n```";
    expect(press(text, "heading2", 5, 5)).toBe("```\n## > 駅前\n```");
    expect(press(text, "bullet", 5, 5)).toBe("```\n- > 駅前\n```");
  });

  it("カーソルは同じ字の所に残る", () => {
    const done = applyNoteFormat("> 駅前", 3, 3, "heading2");
    expect(done).toEqual({ text: "## 駅前", start: 4, end: 4 });
  });
});
