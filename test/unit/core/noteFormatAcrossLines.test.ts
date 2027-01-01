import { describe, expect, it } from "vitest";
import { applyNoteFormat, noteFormatRefusal, type NoteFormatRequest } from "../../../src/core/noteSurface";

/**
 * 行の終わりの改行ごと・何行も選んで、太字・取り消し線・リンクを押したとき（モバイル版からの知らせ 2027-01-02：
 * 「## **用意／**- 厚紙」と、記号が次の行へまたがった）。文の中の書式は1行の中で閉じないと、記号が字として見える
 */
const on = (text: string, action: NoteFormatRequest, start = 0, end = text.length) =>
  applyNoteFormat(text, start, end, action);

describe("note の文の中の書式は、行をまたがない", () => {
  it.each<[NoteFormatRequest, string]>([
    ["bold", "**"],
    ["strike", "~~"],
  ])("%s：行の終わりの改行ごと選んでも、その行だけに付く", (action, m) => {
    const text = "## 用意\n- 厚紙";
    expect(on(text, action, 0, 6).text, "行の頭から").toBe(`## ${m}用意${m}\n- 厚紙`);
    expect(on(text, action, 3, 6).text, "字の頭から").toBe(`## ${m}用意${m}\n- 厚紙`);
  });

  it("何行も選ぶと、1行ずつ付き、行の頭の印と空の行は残る", () => {
    const text = "一\n\n- 二\n> 三\n1. 四";
    const done = on(text, "bold");
    expect(done.text).toBe("**一**\n\n- **二**\n> **三**\n1. **四**");
    expect(on(done.text, "bold", done.start, done.end).text, "もう一度押すと外れる").toBe(text);
    expect(on(done.text, "bold").text, "全部を選び直して押しても外れる").toBe(text);
  });

  it("付いた行と付いていない行が混ざれば、付いていない行にだけ付く", () => {
    expect(on("**一**\n二", "bold").text).toBe("**一**\n**二**");
  });

  it("端の空白は囲まない（空白に接した記号は書式と読まれない）", () => {
    expect(on("駅前 の店", "bold", 0, 3).text).toBe("**駅前** の店");
  });

  it("改行や空白だけを選んだときは、何も変えない", () => {
    expect(on("一\n\n二", "bold", 1, 3)).toEqual({ text: "一\n\n二", start: 1, end: 3 });
  });

  it("リンク：改行ごと選んでもその行だけ。2行以上なら付けずに理由を出す", () => {
    expect(on("## 前の記事\n次", "link", 0, 8).text).toBe("## [前の記事](https://)\n次");
    expect(noteFormatRefusal("一\n二", 0, 3, "link")).toContain("1行");
    expect(on("一\n二", "link").text).toBe("一\n二");
    expect(noteFormatRefusal("一\n二", 0, 2, "link")).toBeUndefined();
  });
});
