import { describe, expect, it } from "vitest";
import { NOTE_LINE_PATTERNS, NOTE_LINES_SOURCE, noteLineRules } from "../../../src/core/noteLines";
import { notePiecesOf, parseNoteBlocks } from "../../../src/core/noteMarkdown";
import { memoLineMask } from "../../../src/core/sceneMemo";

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

  it("カードになる行（url の印）は、貼り付けの読み方の embed と同じ行・同じ URL", () => {
    const samples = [
      "https://a.example/",
      "  https://a.example/x  ",
      "前 https://a.example/",
      "https://a.example/ 後",
      "https://a.example/です",
      "http://a.example/",
      "HTTPS://a.example/",
      "> https://a.example/",
      "- https://a.example/",
      "- 項目\n  https://a.example/",
      "- 項目\n https://a.example/",
      "- 項目\n\n  https://a.example/",
      "1. 項目\n  続き\n  https://a.example/\nhttps://b.example/",
      "```\nhttps://a.example/\n```\nhttps://b.example/",
      "| https://a.example/ |",
      "## https://a.example/",
      "[a](https://a.example/)",
      "// https://a.example/",
      "<!--\nhttps://a.example/\n-->\nhttps://b.example/",
      "https://a.example/~~b~~\nhttps://a.example/**c**",
      "",
    ];
    for (const a of samples) {
      for (const b of samples) {
        const text = a + "\n" + b;
        const lines = text.split("\n");
        const want = parseNoteBlocks(text).flatMap((block) => (block.kind === "embed" ? [block.url] : []));
        const got = rules
          .noteLineInfos(lines, memoLineMask(lines))
          .flatMap((info) => (info.url === undefined ? [] : [info.url]));
        expect(got, JSON.stringify(text)).toEqual(want);
      }
    }
  });

  it("URL だけの行はふつうの行のまま：隠す字が無く、中の ~~ や ** も隠さない。キーはブラウザに任せる", () => {
    const line = "https://a.example/~~b~~/**c**";
    const [info] = rules.noteLineInfos([line]);
    expect(info.kind).toBe("text");
    expect(rules.noteHiddenTexts(line, info, "curly")).toEqual([]);
    expect(rules.noteLineSig(line, info, "curly")).toBe("");
    for (const key of ["Enter", "Backspace", "Delete"] as const) {
      expect(rules.noteKeyEdit(key, line, 5, 5, undefined, "curly")).toBeNull();
    }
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
    // 下に行があれば、カーソルの見えている絵の上に入れる（2026-12-26）
    expect(press("Enter", "前\n![猫](a.png)|\n後")).toBe("前\n\n![猫](a.png)|\n後");
    expect(press("Enter", "![猫](a.png)|\n")).toBe("\n![猫](a.png)|\n");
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
    // すぐ上が空行なら、絵でなく空行を消す（Enter を打ち消したつもりで絵が消えない）
    expect(press("Backspace", "前\n\n![猫](a.png)|\n後")).toBe("前\n![猫](a.png)|\n後");
    expect(press("Backspace", "前\n　 \n![猫](a.png)|\n後")).toBe("前\n![猫](a.png)|\n後");
  });

  it("画像の行のすぐ下の行の頭で押すと、画像を消す（空の行はブラウザに任せる）", () => {
    expect(press("Backspace", "![猫](a.png)\n|後")).toBe("|後");
    expect(press("Backspace", "![猫](a.png)\n|")).toBeNull();
  });

  it("隠した字が関わらなければ、ブラウザに任せる", () => {
    expect(press("Backspace", "ふつう|")).toBeNull();
    expect(press("Backspace", "## 見出|し")).toBeNull();
    expect(press("Backspace", "**太い字|の**")).toBeNull();
    expect(press("Backspace", "## 見出し\n|次")).toBeNull();
  });

  it("隠した字に隣る字は、自前で1字だけ消す（ブラウザは隣の記号まで消す。作者の決定 2026-12-20）", () => {
    expect(press("Backspace", "前**太字|**後")).toBe("前**太|**後");
    expect(press("Backspace", "前**太|字**後")).toBe("前**|字**後");
    expect(press("Backspace", "前|**太字**後")).toBe("|**太字**後");
    expect(press("Backspace", "前**太字**後|")).toBe("前**太字**|");
    expect(press("Backspace", "## 見|出し")).toBe("## |出し");
    expect(press("Backspace", "- 項|")).toBe("- |");
  });

  it("行のつなぎ目で、太字の閉じと開きが隣り合ったら1つの太字にする（** が字として出ない）", () => {
    expect(press("Backspace", "前**太**\n**|字**後")).toBe("前**太|字**後");
    expect(press("Backspace", "**~~太~~**\n|**~~字~~**")).toBe("**~~太|字~~**");
    expect(press("Delete", "**太|**\n**字**")).toBe("**太|字**");
    expect(press("Backspace", "**太**\n|次")).toBe("**太**|次");
  });

  it("1字消して中身の端が空白になったら、空白だけを太字の外へ出す（太字ごと外さない。2026-12-26）", () => {
    expect(press("Backspace", "**太 字|**後")).toBe("**太** |後");
    expect(press("Delete", "前**|太 字**")).toBe("前| **字**");
    expect(press("Backspace", "~~太\u3000 字|~~後")).toBe("~~太~~\u3000 |後");
    // 入れ子でも、内と外の両方で出す
    expect(press("Backspace", "**~~太 字|~~**")).toBe("**~~太~~** |");
    // もとから外にある空白・もとから対でない字は触らない
    expect(press("Backspace", "**字|** 後")).toBe("| 後");
    expect(press("Backspace", "** 太字|**")).toBeNull();
  });

  it("どこを消しても、見えている字は消した1字のほか変わらない（太字・取り消し線・空白の並びの総当たり）", () => {
    const seen = (text: string) => text.replace(/\*\*|~~|[|]/g, "");
    const parts = ["太", " ", "\u3000", "\u{20BB7}", "~~線 字~~"];
    for (const a of parts) for (const b of parts) for (const c of parts) {
      const inner = a + b + c;
      // 端が空白の対と、記号が4つ続く形は、もとから対として読まれない（記号が字として見えている）
      if (/^\s|\s$|~~~~/.test(inner)) continue;
      const text = "前**" + inner + "**後";
      for (let at = 1; at <= text.length; at++) {
        const code = text.charCodeAt(at);
        if (code >= 0xdc00 && code <= 0xdfff) continue;
        for (const key of ["Backspace", "Delete"] as const) {
          const next = press(key, text.slice(0, at) + "|" + text.slice(at));
          if (next === null) continue;
          const before = Array.from(seen(text));
          const after = Array.from(seen(next));
          expect(before.length - after.length, key + " " + text + " → " + next).toBeLessThanOrEqual(1);
          expect(before.some((_, k) => before.filter((__, n) => n !== k).join("") === after.join("")) || before.join("") === after.join(""), key + " " + text + "@" + at + " → " + next).toBe(true);
        }
      }
    }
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

  it("隠した字に隣る字は、自前で1字だけ消す", () => {
    expect(press("Delete", "前**|太字**後")).toBe("前**|字**後");
    expect(press("Delete", "前**太|字**後")).toBe("前**太|**後");
    expect(press("Delete", "|前**太字**後")).toBe("|**太字**後");
    expect(press("Delete", "## |見出し")).toBe("## |出し");
    expect(press("Delete", "**太い|字の**")).toBeNull();
  });

  it("空の行の尻で押すと、空の行だけが消え、次の行の印は残る", () => {
    expect(press("Delete", "|\n## 見出し")).toBe("## |見出し");
  });
});

/**
 * 選んだ範囲（‹ と › で挟む）を消す・置き換える（作者の決定 2026-12-20。設計書6.69）。
 * 消えるのは見えている字だけで、残る側の記号は残る
 */
describe("選んだ範囲", () => {
  function cut(marked: string, insert: string | null = null): string | null {
    const start = marked.indexOf("‹");
    const end = marked.indexOf("›") - 1;
    const text = marked.replace(/[‹›]/g, "");
    const edit = rules.noteRangeEdit(text, start, end, insert, undefined, "curly", ALL_IMAGES);
    return edit === null ? null : edit.text.slice(0, edit.start) + "‸" + edit.text.slice(edit.start);
  }

  it("対の片側だけに掛かる範囲は、残る側の記号を残す", () => {
    expect(cut("前**太‹字**後›ろ")).toBe("前**太‸**ろ");
    expect(cut("‹前**太›字**後")).toBe("‸**字**後");
    expect(cut("**a‹b**c**d›e**")).toBe("**a‸e**");
    expect(cut("**あ‹い**う~~え›お~~")).toBe("**あ‸**~~お~~");
  });

  it("中身がすべて消える対は記号ごと消える（端が記号の中・手前にあっても同じ）", () => {
    expect(cut("前**‹太字›**後")).toBe("前‸後");
    expect(cut("前‹**太字**›後")).toBe("前‸後");
    expect(cut("前*‹*太字*›*後")).toBe("前‸後");
    expect(cut("前**~~‹字›~~**後")).toBe("前‸後");
    expect(cut("**あ‹{漢字|かんじ}›**")).toBe("**あ‸**");
  });

  it("行の頭の記号は、同じ行の中では残る", () => {
    expect(cut("## ‹見›出し")).toBe("## ‸出し");
    expect(cut("‹## 見›出し")).toBe("## ‸出し");
    expect(cut("- ‹項目›")).toBe("- ‸");
  });

  it("行をまたぐと、後ろの行の頭の記号だけが消える", () => {
    expect(cut("## 大見‹出し\n- 項›目")).toBe("## 大見‸目");
    expect(cut("前の‹行\n## 見›出し")).toBe("前の‸出し");
    expect(cut("**太‹い**\n途中\n## **字›の**後")).toBe("**太‸の**後");
  });

  it("行をまるごと選んで次の行の頭で終わる範囲は、次の行の印を残す", () => {
    expect(cut("- 一つ\n- ‹二つ\n- ›三つ")).toBe("- 一つ\n- ‸三つ");
    expect(cut("‹一行目\n›## 見出し")).toBe("## ‸見出し");
    // 上に打つ・変換するときは、行の切れ目を残す
    expect(cut("## ‹見出し\n›本文", "字")).toBe("## 字‸\n本文");
    expect(cut("## ‹見出し\n›本文", "")).toBe("## ‸\n本文");
  });

  it("上に打つと、選び始めの所に入る", () => {
    expect(cut("前**太‹字**後›ろ", "あ")).toBe("前**太あ‸**ろ");
    expect(cut("‹前**太›字**", "あ")).toBe("あ‸**字**");
    expect(cut("前**‹太字›**後", "あ")).toBe("前あ‸後");
  });

  it("画像の行とは字をつながない（画像の記法が字として出ない）", () => {
    expect(cut("前‹の行\n›![猫](a.png)")).toBe("前‸\n![猫](a.png)");
    expect(cut("![猫](a.png)‹\n次の›行")).toBe("![猫](a.png)‸\n行");
    expect(cut("前‹の\n![猫](a.png)\n次›の行")).toBe("前‸の行");
    expect(cut("‹![猫](a.png)›")).toBe("‸");
    expect(cut("![猫](a.png)‹\n次の›行", "字")).toBe("![猫](a.png)\n字‸行");
  });

  it("隠した字に掛かりも隣りもしない範囲は、ブラウザに任せる", () => {
    expect(cut("ふつ‹うの›行")).toBeNull();
    expect(cut("ふつ‹うの行\n次›の行")).toBeNull();
    expect(cut("## 見出‹しの›行")).toBeNull();
  });

  it("変換の前に消すときは、行をまたぐ範囲をいつも自前で消す（途中の字が後ろの行に残らないように）", () => {
    const edit = (text: string, start: number, end: number) =>
      rules.noteRangeEdit(text, start, end, "", undefined, "curly", ALL_IMAGES, true);
    expect(edit("大\nつぎの行", 1, 3)).toEqual({ text: "大ぎの行", start: 1, end: 1 });
    expect(edit("ふつうの行", 1, 3)).toBeNull();
  });

  it("キーの道：Backspace・Delete は範囲を消し、Enter は消した所で割る", () => {
    const at = (key: "Enter" | "Backspace" | "Delete", text: string, start: number, end: number) =>
      rules.noteKeyEdit(key, text, start, end, undefined, "curly", ALL_IMAGES)?.text ?? null;
    expect(at("Delete", "前**太字**後", 4, 8)).toBe("前**太**");
    expect(at("Backspace", "前**太字**後", 0, 4)).toBe("**字**後");
    expect(at("Enter", "- 一つ目です", 3, 5)).toBe("- 一\n- です");
    expect(at("Enter", "ふつうの行", 1, 3)).toBeNull();
    expect(at("Enter", "- 一つ目です", 2, 4)).toBe("\n- 目です");
    expect(at("Enter", "前**太い字**後", 4, 5)).toBe("前**太**\n**字**後");
  });

  it("メモの印は、消したあとの本文で取り直す（囲みのメモを見出しと読まない）", () => {
    const memoOf = (lines: readonly string[]) => lines.map((_, i) => lines.slice(0, i + 1).includes("<!--"));
    const text = "**a**\n<!--\n## メモ";
    expect(rules.noteKeyEdit("Enter", text, 0, 5, memoOf, "curly", ALL_IMAGES)?.text).toBe("\n\n<!--\n## メモ");
    // 並びで渡しても、つながった行の分を詰めて読む
    expect(rules.noteRangeEdit("**a**\nb\n## c", 0, 7, null, ["", "", "memo"], "curly")?.text).toBe("\n## c");
  });

  /**
   * 総当たり：見本のどの範囲を消しても、見えている字は「元から選んだ分を除いたもの」で、
   * 記号が字として出てこない。見本の ⟦ ⟧ の中が隠れる字
   */
  it("総当たり：選ばなかった字は変わらず、記号が字として出てこない", () => {
    const samples = [
      "前⟦**⟧太字⟦**⟧後", "⟦## ⟧前⟦**⟧太⟦~~⟧線⟦~~**⟧後", "⟦- ⟧⟦**⟧a⟦**⟧と⟦**⟧b⟦**⟧", "⟦**⟧太⟦**⟧\n⟦**⟧字⟦**⟧",
      "⟦- ⟧項⟦**⟧太⟦**⟧\n⟦  ⟧⟦**⟧字⟦**⟧後\n⟦  ⟧三\n次", "⟦1. ⟧番\n⟦   ⟧\n⟦  ⟧続\n⟦- ⟧次\n⟦  ⟧尾",
      "⟦## ⟧大\n⟦- ⟧項⟦~~⟧目⟦~~⟧\nふつう", "⟦**⟧太 い⟦**⟧字\n\n⟦> ⟧引用", "⟦1. ⟧番⟦**⟧号⟦**⟧\n⟦2. ⟧⟦**⟧次⟦**⟧",
    ];
    let count = 0;
    for (const sample of samples) {
      const shown: boolean[] = [];
      let text = "";
      for (let i = 0, hidden = false; i < sample.length; i++) {
        if (sample[i] === "⟦" || sample[i] === "⟧") hidden = sample[i] === "⟦";
        else {
          text += sample[i];
          shown.push(!hidden);
        }
      }
      const visible = (value: string) => {
        const lines = value.split("\n");
        const infos = rules.noteLineInfos(lines);
        return lines
          .map((line, i) => {
            const layout = rules.noteLineLayout(line, infos[i], "curly");
            let out = line;
            const spans = layout.ranges.flatMap((r) => [[r.start, r.start + 2], [r.end - 2, r.end]]);
            for (const [a, b] of [...spans, [0, layout.head]].sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + out.slice(b);
            return out;
          })
          .join("\n");
      };
      expect(visible(text)).toBe([...text].filter((_, i) => shown[i]).join(""));
      const kinds = (value: string) => rules.noteLineInfos(value.split("\n")).map((info) => info.kind);
      // 1字消し：行の頭でなければ、消えるのは見えている1字だけで、行の種類は変わらない
      for (let at = 0; at <= text.length; at++) {
        const lineStart = text.lastIndexOf("\n", at - 1) + 1;
        const lineEnd = (text + "\n").indexOf("\n", at);
        const row = text.slice(0, lineStart).split("\n").length - 1;
        const of = (from: number, to: number) => [...text.slice(from, to)].filter((_, i) => shown[from + i]).join("");
        for (const key of ["Backspace", "Delete"] as const) {
          const edit = rules.noteKeyEdit(key, text, at, at, undefined, "curly");
          const before = of(lineStart, at);
          const after = of(at, lineEnd);
          if (edit === null || (key === "Backspace" ? before : after) === "") continue;
          const want = key === "Backspace" ? before.slice(0, -1) + after : before + after.slice(1);
          const label = `${key} ${JSON.stringify(text)} @${at} → ${JSON.stringify(edit.text)}`;
          expect(visible(edit.text).split("\n")[row], label).toBe(want);
          expect(kinds(edit.text), label).toEqual(kinds(text));
          count += 1;
        }
      }
      for (let start = 0; start < text.length; start++) {
        for (let end = start + 1; end <= text.length; end++) {
          for (const insert of [null, "字"]) {
            const edit = rules.noteRangeEdit(text, start, end, insert, undefined, "curly");
            if (edit === null) continue;
            count += 1;
            const want =
              [...text].filter((_, i) => shown[i] && i < start).join("") +
              (insert ?? "") +
              [...text].filter((_, i) => shown[i] && i >= end).join("");
            const label = `${JSON.stringify(text)} ${start}〜${end} ${insert} → ${JSON.stringify(edit.text)}`;
            // 行の切れ目の残し方は上の試験で見る。ここでは字だけ
            expect(visible(edit.text).replace(/\n/g, ""), label).toBe(want.replace(/\n/g, ""));
            // 1行の中の範囲なら、行の頭の記号は残る
            if (!text.slice(start, end).includes("\n")) expect(kinds(edit.text), label).toEqual(kinds(text));
          }
        }
      }
    }
    expect(count).toBeGreaterThan(1000);
  });
});

/** 項目の続き（箇条書き・番号つきの中の改行。作者の決定 2026-12-20。設計書6.69「改行の形」） */
describe("項目の続き", () => {
  const pairs = (text: string) => infosOf(text).map((info) => [info.kind, info.head]);

  it("項目か続きのすぐ後ろの、頭が半角の空白2つ以上の行。空白は書いてある数のまま隠す", () => {
    expect(pairs("- ご\n  ろく\n   なな")).toEqual([["bullet", 2], ["cont", 2], ["cont", 3]]);
    expect(pairs("1. 番\n  続き")).toEqual([["num", 3], ["cont", 2]]);
    expect(rules.noteHiddenTexts("  ろ**く**", infosOf("- ご\n  ろ**く**")[1], "curly")).toEqual(["  ", "**", "**"]);
    // 空白1つ・全角の空白は続きではない。項目の後ろでなければ、ただの字下げ
    expect(kindsOf("- ご\n ろく")).toEqual(["bullet", "text"]);
    expect(kindsOf("- ご\n　　ろく")).toEqual(["bullet", "text"]);
    expect(pairs("前\n  ろく")).toEqual([["text", 0], ["text", 0]]);
  });

  it("空白だけの行は中身の無い続き。空白の無い空行で項目は終わる", () => {
    expect(pairs("- ご\n  \n  ろく")).toEqual([["bullet", 2], ["cont", 2], ["cont", 2]]);
    expect(kindsOf("- ご\n\n  ろく")).toEqual(["bullet", "text", "text"]);
  });

  it("囲み・メモ・字下げした箇条書きと番号つきが先。ほかの記法より続きが先", () => {
    const fence = "```";
    expect(kindsOf("- 親\n  - 子\n  子の続き\n  1. 番")).toEqual(["bullet", "bullet", "cont", "num"]);
    expect(kindsOf(`- 項\n  ${fence}\n  中\n  ${fence}`)).toEqual(["bullet", "fence", "code", "fence"]);
    expect(rules.noteLineInfos(["- 項", "  // メモ", "  続き"], [false, true, false]).map((i) => i.kind)).toEqual([
      "bullet", "memo", "text",
    ]);
    expect(kindsOf("- 項\n  ---\n  > 引用\n  ![猫](a.png)\n  https://note.com/")).toEqual([
      "bullet", "cont", "cont", "cont", "cont",
    ]);
  });

  it("貼り付けの読み方（parseNoteBlocks）と、どの行が続きかが同じ", () => {
    const fence = "```";
    const texts = [
      "- ご\n  ろく\n- \n  \n  なな\n\n  はち", "1. 番\n  続\n2. 次\n- 点\n  続", "- 親\n  - 子\n  子の続き\n   三つ",
      `- 項\n  ${fence}\n  中\n  ${fence}\n  後`, "- 項\n  // メモ\n  続き", "- 項\n  ---\n  > 引用\n  | 表 |\n次",
      "前\n  字下げ\n> 引用\n  字下げ", "- 項\n<!--\n  中\n-->\n  後",
    ];
    for (const text of texts) {
      const lines = text.split("\n");
      const memo = memoLineMask(lines);
      const ours = rules.noteLineInfos(lines, memo).flatMap((info, i) => (info.kind === "cont" ? [lines[i]] : []));
      const theirs = parseNoteBlocks(text).flatMap((block) =>
        block.kind === "list" ? block.raw.filter((line) => !/^\s*(?:[-*+]|\d+[.)])\s/.test(line)) : []
      );
      expect(theirs, text).toEqual(ours);
    }
  });

  it("Enter は次の項目（持ち主と同じ印・番号つきは次の番号）", () => {
    expect(press("Enter", "- ご\n  ろく|")).toBe("- ご\n  ろく\n- |");
    expect(press("Enter", "  * ご\n  ろく\n  な|な")).toBe("  * ご\n  ろく\n  な\n  * |な");
    expect(press("Enter", "9) 九\n  続|")).toBe("9) 九\n  続\n10) |");
    // 続きの見えている頭では、その行から次の項目になる
    expect(press("Enter", "- ご\n  |ろく")).toBe("- ご\n- |ろく");
    // 項目の途中で割ると、続きは後ろの項目に付く
    expect(press("Enter", "- ご|じ\n  ろく")).toBe("- ご\n- |じ\n  ろく");
  });

  it("中身の無い続きの Enter は、頭の空白を外して項目から抜ける", () => {
    expect(press("Enter", "- ご\n  |")).toBe("- ご\n|");
    // 後ろの続きの空白も外す（残すと、隠していた空白が字として出る）
    expect(press("Enter", "- ご\n  |\n  ろく\n次")).toBe("- ご\n|\nろく\n次");
  });

  it("見えている頭の Backspace・前の行の尻の Delete で、前の行とつなぐ", () => {
    expect(press("Backspace", "- ご\n  |ろく")).toBe("- ご|ろく");
    expect(press("Backspace", "- ご\n|  ろく")).toBe("- ご|ろく");
    expect(press("Backspace", "- ご\n  |")).toBe("- ご|");
    expect(press("Backspace", "- \n  |ろく")).toBe("- |ろく");
    expect(press("Delete", "- ご|\n  ろく")).toBe("- ご|ろく");
    expect(press("Delete", "- ご\n  ろく|\n   なな")).toBe("- ご\n  ろく|なな");
    expect(press("Backspace", "- **太**\n  **|字**")).toBe("- **太|字**");
  });

  it("項目の印を外すと、その項目の続きの空白も外れる", () => {
    expect(press("Backspace", "- |ご\n  ろく\n  なな\n- はち")).toBe("|ご\nろく\nなな\n- はち");
    expect(press("Delete", "前|\n- ご\n  ろく")).toBe("前|ご\nろく");
    expect(rules.noteRangeEdit("前\n- ご\n  ろく", 0, 5, null, undefined, "curly")?.text).toBe("\nろく");
    expect(rules.noteRangeEdit("- ご\n  ろく", 0, 4, null, undefined, "curly")).toEqual({ text: "ろく", start: 0, end: 0 });
  });
});

describe("段落の中の改行（Shift+Enter・Ctrl+Enter）", () => {
  function breakAt(marked: string, images: (src: string) => boolean = ALL_IMAGES): string {
    const parts = marked.split("‸");
    const start = parts[0].length;
    const end = parts.length === 3 ? start + parts[1].length : start;
    const edit = rules.noteKeyEdit("Break", parts.join(""), start, end, undefined, "curly", images);
    if (edit === null) return "null";
    if (edit.refused) {
      expect(edit).toMatchObject({ text: parts.join(""), start, end });
      return "断り";
    }
    return edit.text.slice(0, edit.start) + "‸" + edit.text.slice(edit.start);
  }

  it("箇条書き・番号つき・その続きでは、次の行を半角の空白2つ下げる", () => {
    expect(breakAt("- 一つ目‸")).toBe("- 一つ目\n  ‸");
    expect(breakAt("1. 一‸二")).toBe("1. 一\n  ‸二");
    expect(breakAt("- ご\n  ろ‸く")).toBe("- ご\n  ろ\n  ‸く");
    expect(breakAt("- ‸項目")).toBe("- \n  ‸項目");
    expect(breakAt("‸- 項目")).toBe("- \n  ‸項目");
  });

  it("引用では次の行にも引用の印", () => {
    expect(breakAt("> 引‸用")).toBe("> 引\n> ‸用");
    expect(breakAt(">引用‸")).toBe(">引用\n> ‸");
  });

  it("ふつうの行・見出し・画像・コードなどでは Enter と同じ（いつも本文を返す）", () => {
    const fence = "```";
    expect(breakAt("ふつう‸の行")).toBe("ふつう\n‸の行");
    expect(breakAt("‸")).toBe("\n‸");
    expect(breakAt("## 見出し‸")).toBe("## 見出し\n‸");
    expect(breakAt("# 題‸")).toBe("# 題\n‸");
    expect(breakAt("![猫](a.png)‸")).toBe("![猫](a.png)\n‸");
    expect(breakAt("---‸")).toBe("---\n‸");
    expect(breakAt("| 名‸前 |")).toBe("| 名\n‸前 |");
    expect(breakAt(`${fence}\nco‸de\n${fence}`)).toBe(`${fence}\nco\n‸de\n${fence}`);
  });

  it("太字の途中では、前で閉じて後ろで開き直す（Enter と同じ）。戻すと元の字", () => {
    expect(breakAt("- **太‸字**")).toBe("- **太**\n  **‸字**");
    expect(breakAt("> 前**太字‸**")).toBe("> 前**太字**\n> ‸");
    expect(press("Backspace", "- **太**\n  |**字**")).toBe("- **太|字**");
  });

  it("選んだ範囲は、見えている字だけを消してから割る", () => {
    expect(breakAt("- 一‸つ‸目")).toBe("- 一\n  ‸目");
    expect(breakAt("ふ‸つ‸う")).toBe("ふ\n‸う");
    expect(breakAt("- **太‸字**後‸ろ")).toBe("- **太**\n  ‸ろ");
  });

  it("次の行の頭が別の印になる所では入れない", () => {
    expect(breakAt("- 一‸- 二")).toBe("断り");
    expect(breakAt("- 第‸1. 版")).toBe("断り");
  });

  it("メモの印を関数で渡すと、足した行も見直す", () => {
    const memoOf = (lines: readonly string[]) => lines.map((line) => /^\s*\/\//.test(line));
    expect(rules.noteKeyEdit("Break", "- http:// a", 7, 7, memoOf, "curly")?.refused).toBe(true);
    expect(rules.noteKeyEdit("Break", "- 一\n後", 3, 3, ["", "memo"], "curly")?.text).toBe("- 一\n  \n後");
  });
});

describe("変換の間に消えた記号を戻す（noteComposedFix）", () => {
  const fix = (before: string, at: number, value: string, now: string) =>
    rules.noteComposedFix(before, at, value, now, undefined, "curly")?.text ?? null;

  it("消えたのが隠す記号だけなら、正しい本文を返す", () => {
    expect(fix("前**太字**後", 5, "変", "前**太字変後")).toBe("前**太字変**後");
    expect(fix("## 見出し", 3, "変", "変見出し")).toBe("## 変見出し");
    expect(rules.noteComposedFix("前**太字**後", 5, "変", "前太字変後", undefined, "curly")).toEqual({
      text: "前**太字変**後",
      start: 6,
      end: 6,
    });
    // 変換を取りやめたとき
    expect(fix("前**太字**後", 5, "", "前**太字後")).toBe("前**太字**後");
  });

  it("見えている字が違う・記号が減っていないときは触らない", () => {
    expect(fix("前**太字**後", 5, "変", "前**太字変")).toBeNull();
    expect(fix("前**太字**後", 5, "変", "前**太字変**後")).toBeNull();
    // 記号の内か外かだけの違いは、そのままにする
    expect(fix("前**太字**後", 7, "変", "前**太字変**後")).toBeNull();
    expect(fix("前**太字**後", 5, "変", "前**太字か変")).toBeNull();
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
    expect(pressSite("Backspace", "**あ｜漢字《かんじ》‸**")).toBe("**あ‸**");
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

  it("Shift+Enter・Ctrl+Enter・Cmd+Enter は、段落の中の改行（作者の決定 2026-12-20）", () => {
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

  it("中身が2字以上残るなら、記号は残る（ブラウザに任せると、隣の記号まで消える）", () => {
    expect(press("Backspace", "前**太字|**後")).toBe("前**太|**後");
    expect(press("Delete", "前**|太字**後")).toBe("前**|字**後");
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
 * 段落の間の空行を広く見せる印（作者の決定 2026-12-26「段落の間だけ、広く空ける」。設計書6.69）。
 */
describe("段落の間の空行（noteMarkGaps）", () => {
  function gapsOf(text: string, memo?: readonly unknown[], images = ALL_IMAGES): number[] {
    const lines = text.split("\n");
    const infos = rules.noteLineInfos(lines, memo, images);
    rules.noteMarkGaps(lines, infos);
    return infos.flatMap((info, index) => (info.gap ? [index] : []));
  }

  it("段落の間の空行に付く。全角の空白だけの行も同じ。段落の中の改行には付かない", () => {
    expect(gapsOf("あ\nい\n\nう")).toEqual([2]);
    expect(gapsOf("あ\n　\nう")).toEqual([1]);
    expect(gapsOf("あ\n　 \t\nう")).toEqual([1]);
    expect(gapsOf("あ\nい")).toEqual([]);
  });

  it("空行が続いても広がるのは1行目だけ（2行目からは、渡した先でも空の段落1つずつ）", () => {
    expect(gapsOf("あ\n\n\n\nう")).toEqual([1]);
  });

  it("終わりの空行は、改行2回で段落が分かれた時点で付く。1回では付かない", () => {
    expect(gapsOf("あ\n")).toEqual([]);
    expect(gapsOf("あ\n\n")).toEqual([1]);
    // 打ち始めても、付く行は変わらない（打った字の行が動かない）
    expect(gapsOf("あ\n\nう")).toEqual([1]);
  });

  it("見出し・引用・箇条書き・区切り線・URL・表・目次・画像の前後と、本文の頭には付かない", () => {
    for (const block of ["## 見出し", "> 引用", "- 項目", "1. 項目", "---", "https://example.com/a", "| 甲 | 乙 |", "[目次]", "![絵](a.png)"]) {
      expect(gapsOf(`あ\n\n${block}\n\nう`), block).toEqual([]);
      expect(gapsOf(`あ\n\n${block}\n\nう`, undefined, NO_IMAGES), block).toEqual([]);
    }
    expect(gapsOf("\n\nあ")).toEqual([]);
    // 空行を続けても、見出しなどの前では広げない
    for (const block of ["## 見出し", "> 引用", "- 項目", "---", "| 甲 | 乙 |", "![絵](a.png)"]) {
      expect(gapsOf(`あ\n\n\n${block}`), block).toEqual([]);
    }
    expect(gapsOf("あ\n\n\n```\nい\n```")).toEqual([]);
  });

  it("コードの囲みの中の空行には付かない。メモの行は無いものとして前後を見る", () => {
    expect(gapsOf("あ\n```\nい\n\nう\n```\nえ")).toEqual([]);
    const text = "あ\n// 付箋\n\nう";
    expect(gapsOf(text, memoLineMask(text.split("\n")))).toEqual([2]);
  });

  it("印の数は、渡す側が段落を分ける数と同じ（組み合わせを総当たり）", () => {
    const pieces = ["あ", "い　", "", "　", " "];
    let checked = 0;
    for (let n = 0; n < pieces.length ** 5; n += 1) {
      const middle = Array.from({ length: 5 }, (_, at) => pieces[Math.floor(n / pieces.length ** at) % pieces.length]);
      const text = ["頭", ...middle, "尻"].join("\n");
      const paragraphs = notePiecesOf(parseNoteBlocks(text)).filter((one) => one.kind === "paragraph" && one.lines.length > 0);
      if (gapsOf(text).length !== paragraphs.length - 1) throw new Error(JSON.stringify(text));
      checked += 1;
    }
    expect(checked).toBe(3125);
  });
});

describe("画像の行で打った字を、上の行へ入れる", () => {
  const split = (text: string, at: number, shown = true) => noteLineRules().noteImageRowSplit(text, at, () => shown);
  const image = "![絵（1）](画像/a.png)";
  it("打った字だけの行を上に作り、カーソルは打った字の後ろ", () => {
    const text = `上\n${image}　書いた\n下`;
    const at = text.indexOf("\n下");
    const caret = "上\n　書いた".length;
    expect(split(text, at)).toEqual({ text: `上\n　書いた\n${image}\n下`, start: caret, end: caret });
  });
  describe("変換が終わったあと", () => {
    const line = `${image}　`;
    const before = `上\n${line}\n下`;
    const at = before.indexOf("\n下");
    const mend = (value: string, now: string, caret = 0) => noteLineRules().noteImageRowComposed(before, at, value, now, caret, () => true);
    const want = `上\n書いた\n${line}\n下`;
    it("画像の記法が残っていても、ブラウザに消されていても、字は上の行・画像は元のまま", () => {
      for (const row of [`${line}書いた`, "書いた", "　書いた"]) expect(mend("書いた", `上\n${row}\n下`)?.text, row).toBe(want);
      for (const now of ["上\n\n下", "上\n下", "上\n　\n下"]) expect(mend("", now)?.text, now).toBe(before);
    });
    it("カーソルは、画像の行にあれば打った字の後ろ、ほかの行に移っていればその場所", () => {
      const now = `上\n${line}書いた\n下`;
      expect(mend("書いた", now, now.indexOf("書いた") + 3)?.start).toBe(want.indexOf("書いた") + 3);
      expect(mend("書いた", now, 1)?.start).toBe(1);
      expect(mend("書いた", now, now.length)?.start).toBe(want.length);
    });
    it("ほかの所も変わっている・もう直っている・取りやめて元のままなら触らない", () => {
      expect(mend("書いた", `別\n${line}書いた\n下`)).toBeNull();
      expect(mend("書いた", `上\n${line}違う字\n下`)).toBeNull();
      expect(mend("書いた", want)).toBeNull();
      expect(mend("", before)).toBeNull();
    });
  });
  it("字が付いていない・カーソルが画像より前・絵が届いていない・画像の行でないときは触らない", () => {
    expect(split(image, image.length)).toBeNull();
    expect(split(`${image}あ`, 3)).toBeNull();
    expect(split(`${image}あ`, image.length + 1, false)).toBeNull();
    expect(split(`文の中の${image}あ`, image.length + 5)).toBeNull();
    expect(split("(あ)い", 4)).toBeNull();
  });
});
