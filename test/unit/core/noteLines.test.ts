import { describe, expect, it } from "vitest";
import { NOTE_LINE_PATTERNS, NOTE_LINES_SOURCE, noteLineRules } from "../../../src/core/noteLines";
import { parseNoteBlocks } from "../../../src/core/noteMarkdown";

/**
 * 原稿（note）の面の見たまま編集の決まり（設計書6.69「書く面の見たまま編集」）。
 *
 * 画面へ埋めるのと同じ文字列から作った関数を動かす（`noteLineRules()`）。
 */

const rules = noteLineRules();

/** 画像の場所が届いているか（試験の多くは「全部届いた」で、画像の行の隠し方を見る） */
const ALL_IMAGES = (): boolean => true;
const NO_IMAGES = (): boolean => false;

function infosOf(text: string, images: (src: string) => boolean = ALL_IMAGES) {
  return rules.noteLineInfos(text.split("\n"), undefined, images);
}

function kindsOf(text: string): string[] {
  return infosOf(text).map((info) => info.kind);
}

/**
 * 本文の | をカーソルとして、キーを押したあとの本文（カーソルの印つき）。変えないなら null。
 * ルビの縦線と紛れる本文では、カーソルの印に ‸ を使う
 */
function press(
  key: "Enter" | "Backspace" | "Delete",
  marked: string,
  images: (src: string) => boolean = ALL_IMAGES
): string | null {
  const caret = marked.includes("‸") ? "‸" : "|";
  const at = marked.indexOf(caret);
  const text = marked.slice(0, at) + marked.slice(at + 1);
  const edit = rules.noteKeyEdit(key, text, at, at, undefined, "curly", images);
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

  it("画面の場所が届いていない画像の行は、字を隠さない（ふつうの行として見せる）", () => {
    expect(infosOf("![猫](a.png)", NO_IMAGES)[0]).toMatchObject({ kind: "text", head: 0 });
    // 届いたかは在り処ごと
    const shown = (src: string) => src === "a.png";
    expect(infosOf("![猫](a.png)\n![犬](http://example.com/b.png)", shown).map((i) => i.kind)).toEqual([
      "image",
      "text",
    ]);
    // 届いたかを渡さないときも隠さない（隠すのは確かなときだけ）
    expect(rules.noteLineInfos(["![猫](a.png)"])[0]).toMatchObject({ kind: "text", head: 0 });
  });

  it("届いていない画像の行は、隣の行からの Backspace・Delete で消えない（ブラウザの1字消し）", () => {
    expect(press("Backspace", "![猫](a.png)\n|後", NO_IMAGES)).toBeNull();
    expect(press("Delete", "前|\n![猫](a.png)\n後", NO_IMAGES)).toBeNull();
    expect(press("Backspace", "![猫](a.png)|", NO_IMAGES)).toBeNull();
    expect(press("Enter", "![猫](a.png)|", NO_IMAGES)).toBeNull();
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

describe("文書の最後の行", () => {
  it("最後の行の尻で Delete：隠した字が関わらなければブラウザに任せ、関わればつながずに止める", () => {
    expect(press("Delete", "前\n**太字**|")).toBeNull();
    // 閉じの記号の直前：記号を飛ばすと行の尻。次の行が無いので本文は変えず、カーソルを行の尻へ
    expect(press("Delete", "前\n**太字|**")).toBe("前\n**太字**|");
    expect(press("Delete", "## 見出し|")).toBeNull();
  });

  it("次が最後の行の画像なら、前の切れ目ごと消す（空の行を残さない）", () => {
    expect(press("Delete", "前|\n![猫](a.png)")).toBe("前|");
    expect(press("Delete", "前|後\n![猫](a.png)", ALL_IMAGES)).toBeNull();
  });
});

describe("記法が投稿サイトの形（site）のとき", () => {
  function pressSite(key: "Enter" | "Backspace" | "Delete", marked: string): string | null {
    const at = marked.indexOf("‸");
    const text = marked.slice(0, at) + marked.slice(at + 1);
    const edit = rules.noteKeyEdit(key, text, at, at, undefined, "site", ALL_IMAGES);
    if (edit === null) return null;
    return edit.text.slice(0, edit.start) + "‸" + edit.text.slice(edit.start);
  }

  it("太字の中のルビ（｜漢字《かんじ》）は、かたまりごと消す", () => {
    expect(pressSite("Backspace", "**あ｜漢字《かんじ》**‸")).toBe("**あ‸**");
    // 中身の尻で、中身が残るならブラウザに任せる（かたまりは画面で1つの要素なので、まとめて消える）
    expect(pressSite("Backspace", "**あ｜漢字《かんじ》‸**")).toBeNull();
  });

  it("中身がルビ1つの対は、記号ごと消える", () => {
    expect(pressSite("Backspace", "前**｜漢字《かんじ》‸**後")).toBe("前‸後");
    expect(pressSite("Delete", "前**‸｜漢字《かんじ》**後")).toBe("前‸後");
  });

  it("curly の {漢字|かんじ} は site ではかたまりでない（1字ずつ）", () => {
    expect(pressSite("Backspace", "**あ{漢字|かんじ}**‸")).toBe("**あ{漢字|かんじ‸**");
  });

  it("太字の途中の Enter は curly と同じく閉じて開き直す", () => {
    expect(pressSite("Enter", "前**太‸字**後")).toBe("前**太**\n**‸字**後");
  });
});

describe("打鍵の振り分け（noteKeyRoute）", () => {
  const none = { shift: false, ctrl: false, alt: false, meta: false };

  it("Enter・Backspace・Delete は決まりへ回す", () => {
    expect(rules.noteKeyRoute("Enter", none)).toBe("Enter");
    expect(rules.noteKeyRoute("Backspace", none)).toBe("Backspace");
    expect(rules.noteKeyRoute("Delete", none)).toBe("Delete");
  });

  it("Shift+Enter・Ctrl+Enter・Cmd+Enter は、段落の中の改行（作者の頼み 2026-12-20）", () => {
    expect(rules.noteKeyRoute("Enter", { ...none, shift: true })).toBe("Break");
    expect(rules.noteKeyRoute("Enter", { ...none, ctrl: true })).toBe("Break");
    expect(rules.noteKeyRoute("Enter", { ...none, meta: true })).toBe("Break");
  });

  it("ほかの組み合わせはブラウザに任せる", () => {
    expect(rules.noteKeyRoute("Enter", { ...none, shift: true, ctrl: true })).toBeNull();
    expect(rules.noteKeyRoute("Enter", { ...none, ctrl: true, alt: true })).toBeNull();
    expect(rules.noteKeyRoute("Backspace", { ...none, ctrl: true })).toBeNull();
    expect(rules.noteKeyRoute("Enter", { ...none, shift: true, alt: true })).toBeNull();
    expect(rules.noteKeyRoute("Backspace", { ...none, shift: true })).toBeNull();
    expect(rules.noteKeyRoute("a", none)).toBeNull();
  });
});

describe("対の中身の最後の1字（中から消しても記号ごと消える）", () => {
  it("中身の尻で Backspace・中身の頭で Delete", () => {
    expect(press("Backspace", "前**字|**後")).toBe("前|後");
    expect(press("Delete", "前**|字**後")).toBe("前|後");
    expect(press("Backspace", "前~~字|~~後")).toBe("前|後");
    expect(press("Delete", "前~~|字~~後")).toBe("前|後");
  });

  it("入れ子・ルビ1つ・サロゲート1字・見出しや箇条書きの中でも同じ", () => {
    expect(press("Backspace", "前**~~字|~~**後")).toBe("前|後");
    expect(press("Delete", "前**~~|字~~**後")).toBe("前|後");
    expect(press("Backspace", "前**{漢字|かんじ}‸**後")).toBe("前‸後");
    expect(press("Delete", "前**‸{漢字|かんじ}**後")).toBe("前‸後");
    expect(press("Backspace", "前**𠮷|**後")).toBe("前|後");
    expect(press("Delete", "前**|𠮷**後")).toBe("前|後");
    expect(press("Backspace", "## 前**字|**後")).toBe("## 前|後");
    expect(press("Delete", "- 前**|字**後")).toBe("- 前|後");
  });

  it("中身が2字以上なら、今までどおりブラウザに任せる", () => {
    expect(press("Backspace", "前**太字|**後")).toBeNull();
    expect(press("Delete", "前**|太字**後")).toBeNull();
  });

  it("斜体（*字*）は対として読まない（隠さないので、字のまま消える）", () => {
    expect(rules.noteLineLayout("前*字*後", rules.noteLineInfos(["前*字*後"])[0], "curly").ranges).toEqual([]);
    expect(press("Backspace", "前*字|*後")).toBeNull();
  });

  /**
   * 総当たり：見本のどの位置で Backspace・Delete を押しても、中身の無い対（**** ・~~~~）が
   * 新しくできない。null のときはブラウザの1字消し（サロゲートは2つまとめて）を真似る
   */
  it("総当たり：どこで押しても中身の無い対が新しくできない", () => {
    const samples = [
      "前**字**後",
      "前~~字~~後",
      "**字**",
      "前**~~字~~**後",
      "## **字**",
      "- 前**字**後",
      "1. **字**と~~線~~",
      "前**𠮷**後",
      "**a** と **b**",
    ];
    const browser = (key: "Backspace" | "Delete", text: string, at: number) => {
      if (key === "Backspace") {
        if (at === 0) return text;
        const width = at >= 2 && /[\uDC00-\uDFFF]/.test(text[at - 1]) ? 2 : 1;
        return text.slice(0, at - width) + text.slice(at);
      }
      if (at >= text.length) return text;
      const width = /[\uD800-\uDBFF]/.test(text[at]) ? 2 : 1;
      return text.slice(0, at) + text.slice(at + width);
    };
    const empties = (value: string) => (value.match(/\*\*\*\*|~~~~/g) ?? []).length;
    for (const sample of samples) {
      for (let at = 0; at <= sample.length; at++) {
        for (const key of ["Backspace", "Delete"] as const) {
          const edit = rules.noteKeyEdit(key, sample, at, at);
          const after = edit === null ? browser(key, sample, at) : edit.text;
          expect(empties(after), `${key} ${JSON.stringify(sample)} @${at} → ${JSON.stringify(after)}`).toBeLessThanOrEqual(
            empties(sample)
          );
        }
      }
    }
  });
});

/**
 * 段落の中の改行（`<br>`。作者の頼み 2026-12-20。設計書6.69「段落の中の改行」）。
 * カーソルは ‸、選んだ範囲は ‸ 2つで挟む
 */
describe("段落の中の改行", () => {
  function breakAt(marked: string, images: (src: string) => boolean = ALL_IMAGES): string {
    const parts = marked.split("‸");
    const text = parts.join("");
    const start = parts[0].length;
    const end = parts.length === 3 ? start + parts[1].length : start;
    const edit = rules.noteKeyEdit("Break", text, start, end, undefined, "curly", images);
    if (edit === null) return "null";
    if (edit.refused) {
      // 断ったときは本文も選択も変えない
      expect(edit).toMatchObject({ text, start, end });
      return `断り：${edit.refused}`;
    }
    expect(edit.start).toBe(edit.end);
    return edit.text.slice(0, edit.start) + "‸" + edit.text.slice(edit.start);
  }

  it("段落・見出し・引用・箇条書き・番号つき・題の行で、カーソルの所に入る（行は増えない）", () => {
    expect(breakAt("雨が降る。‸傘はない。")).toBe("雨が降る。<br>‸傘はない。");
    expect(breakAt("前\n- 一つ目‸\n後")).toBe("前\n- 一つ目<br>‸\n後");
    expect(breakAt("> 引‸用")).toBe("> 引<br>‸用");
    expect(breakAt("1. 一‸")).toBe("1. 一<br>‸");
    expect(breakAt("# 題‸の後")).toBe("# 題<br>‸の後");
    expect(breakAt("### 小‸")).toBe("### 小<br>‸");
    expect(breakAt("‸")).toBe("<br>‸");
    expect(breakAt("一<br>‸")).toBe("一<br><br>‸");
  });

  it("行の頭の記号の手前・中では、見えている頭に入る", () => {
    expect(breakAt("‸- 一つ目")).toBe("- <br>‸一つ目");
    expect(breakAt("#‸# 見出し")).toBe("## <br>‸見出し");
  });

  it("太字の途中なら太字の中、中身の頭・尻・記号の中なら記号の外に入る（記号に割り込まない）", () => {
    expect(breakAt("前**太‸字**後")).toBe("前**太<br>‸字**後");
    expect(breakAt("前**‸太字**後")).toBe("前<br>‸**太字**後");
    expect(breakAt("前**太字‸**後")).toBe("前**太字**<br>‸後");
    expect(breakAt("前**太字*‸*後")).toBe("前**太字**<br>‸後");
    expect(breakAt("**~~入れ子‸~~**")).toBe("**~~入れ子~~**<br>‸");
  });

  it("ルビ・すでにある改行の中では、その後ろに入る", () => {
    expect(breakAt("{漢‸字|かんじ}の")).toBe("{漢字|かんじ}<br>‸の");
    expect(breakAt("一<b‸r>二")).toBe("一<br><br>‸二");
  });

  it("画像・区切り線・目次・コードの囲みと中・表の行では入れない", () => {
    const fence = "```";
    for (const line of [
      "![猫](a.png)‸",
      "--‸-",
      "[目次]‸",
      `${fence}‸\nconst a = 1;\n${fence}`,
      `${fence}\nconst ‸a = 1;\n${fence}`,
      "| 名前‸ | 役 |",
    ]) {
      expect(breakAt(line), line).toBe("断り：line");
    }
    // 場所の届いていない画像の行も同じ（画像の記法を割らない）
    expect(breakAt("![猫‸](a.png)", NO_IMAGES)).toBe("断り：line");
  });

  it("メモの行では入れない", () => {
    const edit = rules.noteKeyEdit("Break", "// メモ", 3, 3, ["memo"], "curly", ALL_IMAGES);
    expect(edit).toEqual({ text: "// メモ", start: 3, end: 3, refused: "line" });
  });

  it("選んだ範囲は、消して改行に置き換える", () => {
    expect(breakAt("雨が‸降る‸。")).toBe("雨が<br>‸。");
    expect(breakAt("- ‸一つ目‸")).toBe("- <br>‸");
    // 見出しの記号から選んでも、記号は残す
    expect(breakAt("‸## 見‸出し")).toBe("## <br>‸出し");
    // ルビは丸ごと
    expect(breakAt("の‸{漢字|かんじ}‸を")).toBe("の<br>‸を");
  });

  it("選んだ範囲が太字をまたぐときは、見えている字だけを消し、残る側の記号は残す", () => {
    expect(breakAt("‸前**太‸字**後")).toBe("<br>‸**字**後");
    expect(breakAt("前**太‸字**後‸ろ")).toBe("前**太**<br>‸ろ");
    expect(breakAt("**ab‸c**d~~e‸f~~")).toBe("**ab**<br>‸~~f~~");
    // 中身がすべて消える対は、記号ごと
    expect(breakAt("前**‸太字‸**後")).toBe("前<br>‸後");
    expect(breakAt("‸前**太字‸**後")).toBe("<br>‸後");
    expect(breakAt("前‸**太字**‸後")).toBe("前<br>‸後");
  });

  it("行をまたぐ範囲・記号が対でなくなる範囲は断る（原稿を変えない）", () => {
    expect(breakAt("雨が‸降る\n傘‸はない")).toBe("断り：lines");
    // 残る中身の頭が空白だと、** が太字の記号でなくなって字として出る
    expect(breakAt("‸前**太‸ 字**後")).toBe("断り：marks");
  });

  it("Backspace は直前の、Delete は直後の改行をまるごと1つ消す", () => {
    expect(press("Backspace", "一<br>‸二")).toBe("一‸二");
    expect(press("Delete", "一‸<br>二")).toBe("一‸二");
    expect(press("Backspace", "一<br>‸")).toBe("一‸");
    expect(press("Backspace", "一<br><br>‸二")).toBe("一<br>‸二");
    expect(press("Backspace", "一<BR />‸二")).toBe("一‸二");
    expect(press("Backspace", "- 一<br>‸続き")).toBe("- 一‸続き");
    expect(press("Delete", "## 一‸<br>二")).toBe("## 一‸二");
    expect(press("Backspace", "**一<br>‸二**")).toBe("**一‸二**");
    expect(press("Backspace", "一<br>**‸二**")).toBe("一‸**二**");
    expect(press("Delete", "**一‸**<br>二")).toBe("**一‸**二");
    // 中身が改行だけの対は、記号ごと
    expect(press("Backspace", "前**<br>‸**後")).toBe("前‸後");
    // 改行の途中に置かれたカーソルでも、半端に消さない
    expect(press("Backspace", "一<b‸r>二")).toBe("一‸二");
    expect(press("Delete", "一<b‸r>二")).toBe("一‸二");
  });

  /** 改行の要素と編集できないかたまりが隣り合うと、Chromium はあいだにカーソルを置けない（Edge で確かめた） */
  it("改行のすぐ後ろのルビ・傍点の位置（隠した記号を挟んでもよい）", () => {
    const of = (line: string) => rules.noteBreakLeads(line, infosOf(line)[0], "curly").map((at) => line.slice(at));
    expect(of("一<br>{漢字|かんじ}二")).toEqual(["{漢字|かんじ}二"]);
    expect(of("一<br>**{漢字|かんじ}**")).toEqual(["{漢字|かんじ}**"]);
    expect(of("- <br>{{傍点}}<br>{漢字|かんじ}")).toEqual(["{{傍点}}<br>{漢字|かんじ}", "{漢字|かんじ}"]);
    expect(of("一<br>二{漢字|かんじ}")).toEqual([]);
    expect(of("{漢字|かんじ}<br>二")).toEqual([]);
  });

  it("改行のある行のルビ・傍点は、自前で丸ごと消す（ブラウザは改行まで消す）。無い行は今までどおり", () => {
    expect(press("Backspace", "一<br>{漢字|かんじ}‸二")).toBe("一<br>‸二");
    expect(press("Delete", "一<br>‸{{傍点}}二")).toBe("一<br>‸二");
    expect(press("Backspace", "一{漢字|かんじ}‸二")).toBeNull();
    // 消すとルビが改行のすぐ後ろへ来る字も（ブラウザはカーソルを改行の手前へ移す）
    expect(press("Backspace", "一<br>あ‸{漢字|かんじ}")).toBe("一<br>‸{漢字|かんじ}");
  });

  it("選んだ範囲は、改行のある行をまたぐときと、ルビが改行のすぐ後ろへ来るときだけ自前で消す", () => {
    const cut = (text: string, start: number, end: number, insert = "") => {
      const edit = rules.noteRangeEdit(text, start, end, insert, undefined, "curly", ALL_IMAGES);
      return edit === null ? null : edit.text.slice(0, edit.start) + "‸" + edit.text.slice(edit.start);
    };
    expect(cut("一<br>二\n三<br>四", 5, 8)).toBe("一<br>‸<br>四");
    expect(cut("一<br>二\n三<br>四", 5, 8, "い")).toBe("一<br>い‸<br>四");
    expect(cut("一<br>あい{漢字|かんじ}", 5, 7, "う")).toBe("一<br>う‸{漢字|かんじ}");
    expect(cut("一<br>あい", 5, 7)).toBeNull();
    expect(cut("一二\n三四", 1, 4)).toBeNull();
    expect(cut("一二\n三四\n五<br>六", 1, 4)).toBeNull();
    // キーの道も同じ
    expect(rules.noteKeyEdit("Backspace", "一<br>二\n三<br>四", 5, 8)?.text).toBe("一<br><br>四");
  });

  it("範囲の上の Enter は、消した所でふつうに割る。メモの印は消したあとの本文で取り直す", () => {
    const noMemo = (lines: readonly string[]) => lines.map(() => "");
    const enter = (text: string, start: number, end: number, memoOf = noMemo) =>
      rules.noteRangeEnterEdit(text, start, end, memoOf, "curly", ALL_IMAGES)?.text ?? null;
    expect(enter("- 一<br>二\n- 三<br>四", 7, 12)).toBe("- 一<br>\n- <br>四");
    expect(enter("一<br>二\n三<br>四", 5, 8)).toBe("一<br>\n<br>四");
    expect(enter("一二\n三四", 1, 4)).toBeNull();
    // 消したあとに残る「## 」がメモの行なら、見出しと読んで記号を外さず、改行だけを入れる
    const memoWithoutBreak = (lines: readonly string[]) => lines.map((line) => (line.includes("<br>") ? "" : "memo"));
    expect(enter("一<br>\n二\n## ", 0, 8, memoWithoutBreak)).toBe("\n## ");
    expect(enter("一<br>\n二\n## ", 0, 8)).toBe("");
  });

  it("改行に隣らない字の1字消しは、今までどおりブラウザに任せる", () => {
    expect(press("Backspace", "一<br>二‸")).toBeNull();
    expect(press("Delete", "‸一<br>二")).toBeNull();
  });

  it("改行のある行は、隣の行とのつなぎも自前で作る（改行が増えも消えもしない）", () => {
    expect(press("Delete", "一<br>‸\n二")).toBe("一<br>‸二");
    expect(press("Delete", "一‸\n二<br>三")).toBe("一‸二<br>三");
    expect(press("Backspace", "一<br>\n‸二")).toBe("一<br>‸二");
    expect(press("Backspace", "一\n‸二<br>三")).toBe("一‸二<br>三");
    expect(press("Delete", "一<br>‸")).toBe("一<br>‸");
  });

  it("Enter は改行の前後でも今の決まりのまま（段落を割る。箇条書きは次の行にも印）", () => {
    expect(press("Enter", "一<br>‸二")).toBe("一<br>\n‸二");
    expect(press("Enter", "一‸<br>二")).toBe("一\n‸<br>二");
    expect(press("Enter", "‸一<br>二")).toBe("\n‸一<br>二");
    expect(press("Enter", "- 一<br>続き‸")).toBe("- 一<br>続き\n- ‸");
    // 改行の無い、飾りの無い行は今までどおりブラウザ
    expect(press("Enter", "一‸二")).toBeNull();
  });

  it("範囲：読む形は <br>・<br/>・<br />・大文字。囲みの中・メモ・ルビの中は字のまま", () => {
    const of = (line: string) => rules.noteBreakRanges(line, infosOf(line)[0], "curly").map((r) => line.slice(r.start, r.end));
    expect(of("一<br>二<br/>三<br />四<BR>五")).toEqual(["<br>", "<br/>", "<br />", "<BR>"]);
    expect(of("一<b>二<br class=x>")).toEqual([]);
    expect(of("{あ<br>い|よみ}")).toEqual([]);
    const fenced = ["```", "<br>", "```"];
    expect(rules.noteBreakRanges("<br>", rules.noteLineInfos(fenced)[1], "curly")).toEqual([]);
    expect(rules.noteBreakRanges("// <br>", rules.noteLineInfos(["// <br>"], ["memo"])[0], "curly")).toEqual([]);
  });

  it("印：改行の無い行は今までと同じ印。改行の数と、行の尻が改行かで変わる", () => {
    const sig = (line: string) => rules.noteLineSig(line, infosOf(line)[0], "curly");
    expect(sig("ふつう")).toBe("");
    expect(sig("## 見出し")).toBe('["h2",3,"","",[]]');
    const marks = ["一<br>二", "一<br>", "一<br><br>二", "一<br><br>"].map(sig);
    expect(new Set(marks).size).toBe(4);
    for (const mark of marks) expect(mark).not.toBe("");
    // 字を打っても数と尻が同じなら、印は同じ（打つたびに行を組み直さない）
    expect(sig("一あ<br>二")).toBe(sig("一<br>二"));
    // 後ろに見えない記号しか無ければ、尻が改行なのと同じ
    expect(rules.noteBreakAtTail("**一<br>**", infosOf("**一<br>**")[0], "curly")).toBe(true);
  });

  /** 総当たり：見本のどの位置・どの範囲で押しても、消えるのは選んだ所の見えている字だけ */
  it("総当たり：改行を入れても、選ばなかった字は1字も変わらない", () => {
    const samples = ["前**太字**後", "## 前**太~~線~~**後", "- 一<br>二", "{漢字|かんじ}と**{{傍点}}**", "1. **a** と **b**"];
    const visible = (value: string) => value.replace(/\*\*|~~/g, "");
    for (const sample of samples) {
      for (let start = 0; start <= sample.length; start++) {
        for (let end = start; end <= sample.length; end++) {
          const edit = rules.noteKeyEdit("Break", sample, start, end, undefined, "curly", ALL_IMAGES);
          if (edit === null) throw new Error("null");
          if (edit.refused) continue;
          const label = `${JSON.stringify(sample)} ${start}〜${end} → ${JSON.stringify(edit.text)}`;
          expect(edit.text.split("\n").length, label).toBe(1);
          // 入れた改行の前後の、見えている字は元の頭と尻
          const before = visible(edit.text.slice(0, edit.start - "<br>".length));
          const after = visible(edit.text.slice(edit.start));
          expect(visible(sample).startsWith(before), label).toBe(true);
          expect(visible(sample).endsWith(after), label).toBe(true);
          // 記号は対のまま（字として出てこない）
          const pairs = (text: string) => rules.noteLineLayout(text, infosOf(text)[0], "curly").ranges.length * 4;
          expect((edit.text.match(/\*|~/g) ?? []).length, label).toBe(pairs(edit.text));
        }
      }
    }
  });
});
