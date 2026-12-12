import { describe, expect, it } from "vitest";
import { NOTE_LINE_PATTERNS, NOTE_LINES_SOURCE, noteLineRules } from "../../../src/core/noteLines";
import { parseNoteBlocks } from "../../../src/core/noteMarkdown";

/**
 * 原稿（note）の面の見たまま編集の決まり（設計書6.69「書く面の見たまま編集」）。
 *
 * 画面へ埋めるのと同じ文字列から作った関数を動かす（`noteLineRules()`）。
 */

const rules = noteLineRules();

function infosOf(text: string) {
  return rules.noteLineInfos(text.split("\n"));
}

function kindsOf(text: string): string[] {
  return infosOf(text).map((info) => info.kind);
}

/**
 * 本文の | をカーソルとして、キーを押したあとの本文（カーソルの印つき）。変えないなら null。
 * ルビの縦線と紛れる本文では、カーソルの印に ‸ を使う
 */
function press(key: "Enter" | "Backspace" | "Delete", marked: string): string | null {
  const caret = marked.includes("‸") ? "‸" : "|";
  const at = marked.indexOf(caret);
  const text = marked.slice(0, at) + marked.slice(at + 1);
  const edit = rules.noteKeyEdit(key, text, at, at);
  if (edit === null) return null;
  return edit.text.slice(0, edit.start) + caret + edit.text.slice(edit.start);
}

describe("文字列の決まり", () => {
  it("埋める先（テンプレートリテラル）を壊す字を含まない", () => {
    expect(NOTE_LINES_SOURCE).not.toContain("`");
    expect(NOTE_LINES_SOURCE).not.toContain("${");
  });

  it("行の種類の正規表現は、貼り付けの整えが持っていたものと同じ", () => {
    // noteMarkdown.ts にあった字のまま（移しても読み方を変えていない）
    expect(new RegExp(NOTE_LINE_PATTERNS.heading).source).toBe(/^(#{1,6})\s+(.*)$/.source);
    expect(new RegExp(NOTE_LINE_PATTERNS.quote).source).toBe(/^\s*>\s?(.*)$/.source);
    expect(new RegExp(NOTE_LINE_PATTERNS.bullet).source).toBe(/^\s*[-*+]\s+(.*)$/.source);
    expect(new RegExp(NOTE_LINE_PATTERNS.numbered).source).toBe(/^\s*\d+[.)]\s+(.*)$/.source);
    expect(new RegExp(NOTE_LINE_PATTERNS.fence).source).toBe(/^\s*(`{3,}|~{3,})\s*([^\s`~]*)\s*$/.source);
    expect(new RegExp(NOTE_LINE_PATTERNS.imageLine).source).toBe(/^\s*!\[([^\]\n]*)\]\(([^)\n]*)\)\s*$/.source);
    expect(new RegExp(NOTE_LINE_PATTERNS.tocLine, "i").source).toBe(/^\s*\[(?:目次|toc)\]\s*$/i.source);
    expect(new RegExp(NOTE_LINE_PATTERNS.rule).source).toBe(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.source);
    expect(new RegExp(NOTE_LINE_PATTERNS.tableRow).source).toBe(/^\s*\|.*\|\s*$/.source);
    expect(new RegExp(NOTE_LINE_PATTERNS.urlLine).source).toBe(/^\s*(https?:\/\/\S+)\s*$/.source);
  });
});

describe("行の種類", () => {
  it("見出しは note の2段へ丸めて見せる（# と ## は大、### から下は小）", () => {
    expect(kindsOf("# 題\n## 大\n### 小\n#### 更に小")).toEqual(["h2", "h2", "h3", "h3"]);
    expect(infosOf("## 大見出し")[0].head).toBe(3);
    expect(infosOf("##  二つ空け")[0].head).toBe(4);
  });

  it("# の後に空白が無ければ見出しではない", () => {
    expect(kindsOf("#見出し\n##")).toEqual(["text", "text"]);
  });

  it("引用・箇条書き・番号つきの頭の記号の字数", () => {
    const infos = infosOf("> 引用\n- 項目\n* 項目\n1. 一つ目\n12) 十二");
    expect(infos.map((info) => [info.kind, info.head])).toEqual([
      ["quote", 2],
      ["bullet", 2],
      ["bullet", 2],
      ["num", 3],
      ["num", 4],
    ]);
    expect(infos[3].num).toBe("1.");
    expect(infos[4].num).toBe("12)");
  });

  it("中身の無い箇条書き（- の後が空）も箇条書き", () => {
    expect(infosOf("- ")[0]).toMatchObject({ kind: "bullet", head: 2 });
    expect(kindsOf("-")).toEqual(["text"]);
  });

  it("画像だけの行は、行の字をまるごと隠す", () => {
    const info = infosOf("![猫](画像 001.png)")[0];
    expect(info).toMatchObject({ kind: "image", head: "![猫](画像 001.png)".length, src: "画像 001.png" });
    // 文の途中の画像は画像の行ではない
    expect(kindsOf("前![猫](a.png)")).toEqual(["text"]);
  });

  it("区切り線・目次・URL の行", () => {
    expect(kindsOf("---\n[目次]\n[TOC]\nhttps://note.com/a/n/b")).toEqual(["rule", "toc", "toc", "text"]);
  });

  it("コードの囲みの中は記法として読まない", () => {
    const fence = "```";
    expect(kindsOf(`${fence}\n## 見出しではない\n- 箇条書きでもない\n${fence}\n## 見出し`)).toEqual([
      "fence",
      "code",
      "code",
      "fence",
      "h2",
    ]);
  });

  it("メモの行は飾らない", () => {
    expect(rules.noteLineInfos(["## メモの見出し", "## 本文の見出し"], [true, false]).map((i) => i.kind)).toEqual([
      "memo",
      "h2",
    ]);
    const memoLine = "// **太字**";
    expect(rules.noteLineLayout(memoLine, rules.noteLineInfos([memoLine], [true])[0], "curly").ranges).toEqual([]);
  });

  it("貼り付けの読み方（parseNoteBlocks）と見出しの見分けが同じ", () => {
    const text = "# 題\n本文\n## 大\n### 小\n#見出しでない\n> 引用\n- 項\n1. 番";
    const headings = parseNoteBlocks(text)
      .filter((block) => block.kind === "heading")
      .map((block) => block.raw[0]);
    const lines = text.split("\n");
    const ours = infosOf(text)
      .map((info, i) => (info.kind === "h2" || info.kind === "h3" ? lines[i] : null))
      .filter((line) => line !== null);
    expect(ours).toEqual(headings);
  });
});

describe("文の中の太字・取り消し線", () => {
  function ranges(line: string) {
    return rules.noteLineLayout(line, rules.noteLineInfos([line])[0], "curly").ranges.map((r) => [
      line.slice(r.start, r.end),
      r.kind,
    ]);
  }

  it("閉じた対だけ隠す", () => {
    expect(ranges("前**太字**後")).toEqual([["**太字**", "nb"]]);
    expect(ranges("前~~消す~~後")).toEqual([["~~消す~~", "ns"]]);
    expect(ranges("**a** と **b**")).toEqual([
      ["**a**", "nb"],
      ["**b**", "nb"],
    ]);
  });

  it("確かでない形は隠さない（片方だけ・*** ・中身の両端が空白）", () => {
    expect(ranges("**片方だけ")).toEqual([]);
    expect(ranges("***太字斜体***")).toEqual([]);
    expect(ranges("** 空白 **")).toEqual([]);
    expect(ranges("****")).toEqual([]);
  });

  it("太字の中のルビは、かたまりごと中に入る", () => {
    expect(ranges("**{漢字|かんじ}**")).toEqual([["**{漢字|かんじ}**", "nb"]]);
  });

  it("ルビのかたまりを途中で割る対は隠さない", () => {
    expect(ranges("{**|ほし}あ**")).toEqual([]);
  });

  it("入れ子は両方、交差はあとのほうを隠さない", () => {
    expect(ranges("**~~a~~**")).toEqual([
      ["**~~a~~**", "nb"],
      ["~~a~~", "ns"],
    ]);
    expect(ranges("**a~~b**c~~")).toEqual([["**a~~b**", "nb"]]);
  });

  it("見出しの中の太字は、行の中の位置で返す", () => {
    const line = "## 前**太**";
    const layout = rules.noteLineLayout(line, rules.noteLineInfos([line])[0], "curly");
    expect(layout.head).toBe(3);
    expect(layout.ranges.map((r) => [r.start, r.end])).toEqual([[4, 9]]);
    expect(rules.noteHiddenTexts(line, rules.noteLineInfos([line])[0], "curly")).toEqual(["## ", "**", "**"]);
  });

  it("コードの行では見ない", () => {
    const fence = "```";
    const lines = [fence, "**太字ではない**", fence];
    const infos = rules.noteLineInfos(lines);
    expect(rules.noteLineLayout(lines[1], infos[1], "curly").ranges).toEqual([]);
  });

  it("飾りの無い行の印は空文字", () => {
    expect(rules.noteLineSig("ふつうの行", rules.noteLineInfos(["ふつうの行"])[0], "curly")).toBe("");
    expect(rules.noteLineSig("## 見出し", rules.noteLineInfos(["## 見出し"])[0], "curly")).not.toBe("");
  });
});

describe("Enter", () => {
  it("箇条書きの行で押すと、次の行にも同じ印（書いてある印のまま）", () => {
    expect(press("Enter", "- 一つ目|")).toBe("- 一つ目\n- |");
    expect(press("Enter", "* 一つ目|")).toBe("* 一つ目\n* |");
    expect(press("Enter", "- 一つ|目")).toBe("- 一つ\n- |目");
  });

  it("番号つきは次の番号", () => {
    expect(press("Enter", "1. 一つ目|")).toBe("1. 一つ目\n2. |");
    expect(press("Enter", "9) 九|")).toBe("9) 九\n10) |");
  });

  it("中身の無い箇条書き・番号つき・見出し・引用で押すと、印を外す（note と同じ）", () => {
    expect(press("Enter", "- 一つ目\n- |")).toBe("- 一つ目\n|");
    expect(press("Enter", "2. |")).toBe("|");
    expect(press("Enter", "## |")).toBe("|");
    expect(press("Enter", "> |")).toBe("|");
  });

  it("見えている頭で押すと、上に空の行を足し、印はその行に残る", () => {
    expect(press("Enter", "## |見出し")).toBe("\n## |見出し");
    expect(press("Enter", "|## 見出し")).toBe("\n## |見出し");
  });

  it("太字の途中で割ると、前で閉じて後ろで開き直す", () => {
    expect(press("Enter", "前**太|字**後")).toBe("前**太**\n**|字**後");
  });

  it("太字の中身の頭・尻では、記号の外で割る", () => {
    expect(press("Enter", "前**|太字**後")).toBe("前\n|**太字**後");
    expect(press("Enter", "前**太字|**後")).toBe("前**太字**\n|後");
  });

  it("画像の行では、下に空の行を足す", () => {
    expect(press("Enter", "![猫](a.png)|")).toBe("![猫](a.png)\n|");
    expect(press("Enter", "|![猫](a.png)")).toBe("![猫](a.png)\n|");
  });

  it("隠した字の無い行はブラウザに任せる", () => {
    expect(press("Enter", "ふつう|の行")).toBeNull();
    expect(press("Enter", "**片方|だけ")).toBeNull();
  });
});

describe("Backspace", () => {
  it("見出しの頭で押すと、見出しの印ごと外れる", () => {
    expect(press("Backspace", "前\n## |見出し")).toBe("前\n|見出し");
    expect(press("Backspace", "前\n|## 見出し")).toBe("前\n|見出し");
    expect(press("Backspace", "### |小")).toBe("|小");
  });

  it("引用・箇条書き・番号つきの頭でも、印ごと外れる", () => {
    expect(press("Backspace", "> |引用")).toBe("|引用");
    expect(press("Backspace", "- |項目")).toBe("|項目");
    expect(press("Backspace", "1. |番号")).toBe("|番号");
  });

  it("閉じの記号の直後で押すと、見えている字を1字消す（記号は残す）", () => {
    expect(press("Backspace", "前**太字**|後")).toBe("前**太|**後");
  });

  it("対の中身の最後の1字を消すと、記号ごと消える", () => {
    expect(press("Backspace", "前**字**|後")).toBe("前|後");
    expect(press("Backspace", "前**~~字~~**|後")).toBe("前|後");
  });

  it("開きの記号の直後（行の頭）で押すと、前の行とつなぐ", () => {
    expect(press("Backspace", "前\n**|太字**")).toBe("前|**太字**");
  });

  it("見出しの中の開きの記号の直後は、見出しの頭と同じ", () => {
    expect(press("Backspace", "## **|太字**")).toBe("|**太字**");
  });

  it("太字の中のルビは、かたまりごと消す", () => {
    expect(press("Backspace", "**あ{漢字|かんじ}**‸")).toBe("**あ‸**");
  });

  it("サロゲートの対は2つまとめて消す", () => {
    expect(press("Backspace", "**あ𠮷**|")).toBe("**あ|**");
  });

  it("画像の行で押すと、画像の字を消す（空の行が残る）", () => {
    expect(press("Backspace", "前\n![猫](a.png)|\n後")).toBe("前\n|\n後");
  });

  it("画像の行のすぐ下の行の頭で押すと、画像を消す（空の行はブラウザに任せる）", () => {
    expect(press("Backspace", "![猫](a.png)\n|後")).toBe("|後");
    expect(press("Backspace", "![猫](a.png)\n|")).toBeNull();
  });

  it("隠した字が関わらなければ、ブラウザに任せる", () => {
    expect(press("Backspace", "ふつう|")).toBeNull();
    expect(press("Backspace", "## 見出|し")).toBeNull();
    expect(press("Backspace", "前**太字|**")).toBeNull();
    expect(press("Backspace", "## 見出し\n|次")).toBeNull();
  });
});

describe("Delete", () => {
  it("開きの記号の直前で押すと、中身の1字を消す", () => {
    expect(press("Delete", "前|**太字**")).toBe("前|**字**");
  });

  it("中身の尻（閉じの記号の直前）で押すと、記号を飛ばして後ろの字を消す", () => {
    expect(press("Delete", "**太字|**後ろ")).toBe("**太字|**ろ");
  });

  it("中身が1字の対は、記号ごと消える", () => {
    expect(press("Delete", "前|**字**後")).toBe("前|後");
  });

  it("行の尻で押すと、次の行の頭の記号を外してつなぐ", () => {
    expect(press("Delete", "前|\n## 見出し")).toBe("前|見出し");
    expect(press("Delete", "前|\n- 項目")).toBe("前|項目");
  });

  it("次が画像の行なら画像を消す（空の行のときはブラウザに任せる）", () => {
    expect(press("Delete", "前|\n![猫](a.png)\n後")).toBe("前|\n後");
    expect(press("Delete", "|\n![猫](a.png)")).toBeNull();
  });

  it("隠した字が関わらなければ、ブラウザに任せる", () => {
    expect(press("Delete", "|ふつう")).toBeNull();
    expect(press("Delete", "前|\n次")).toBeNull();
  });

  it("選んだ範囲があるときは扱わない", () => {
    expect(rules.noteKeyEdit("Delete", "**太字**", 2, 4)).toBeNull();
  });
});
