import { describe, expect, it } from "vitest";
import { buildNoteHtml } from "../../../src/core/noteEnvelope";
import { noteHtmlToMarkdown } from "../../../src/core/noteHtmlToMarkdown";
import { NOTE_LINES_SOURCE, noteLineRules } from "../../../src/core/noteLines";

/**
 * 書式つきの貼り付けで、記法へ直した行を本文のどこへ入れるか（`noteLines.ts` の notePasteEdit。
 * 設計書6.69「書式つきの貼り付け」）。隠した記号の中へ割り込まない・記号を字として見せない・
 * 元の字を1字も落とさないことを見る。
 */

const rules = noteLineRules();
const FENCE = "`".repeat(3);

/** ‸ の所（2つあればその間を選んで）へ貼る。答えの ‸ はカーソル */
function paste(marked: string, insert: string, asText = false): string {
  const parts = marked.split("‸");
  const start = parts[0].length;
  const end = parts.length === 3 ? start + parts[1].length : start;
  const edit = rules.notePasteEdit(parts.join(""), start, end, insert, asText, undefined, "curly", () => true);
  return edit.text.slice(0, edit.start) + "‸" + edit.text.slice(edit.start);
}

describe("ふつうの行へ", () => {
  it("1行なら、その所に入る", () => {
    expect(paste("前‸後", "**太**字")).toBe("前**太**字‸後");
    expect(paste("‸", "いち")).toBe("いち‸");
  });

  it("最初の段落は今の行に続き、残りは最後の段落の後ろに続く", () => {
    expect(paste("前‸後\n次", "いち\nに\n\nさん")).toBe("前いち\nに\n\nさん‸後\n次");
  });

  it("見出し・箇条書き・画像などは、行を改めて入れる", () => {
    expect(paste("前‸後", "## 見出し")).toBe("前\n## 見出し‸\n後");
    expect(paste("前‸", "- 一\n- 二")).toBe("前\n- 一\n- 二‸");
    expect(paste("‸後", "![猫](https://a.example/a.png)")).toBe("![猫](https://a.example/a.png)‸\n後");
    expect(paste("‸", `${FENCE}\na\n${FENCE}`)).toBe(`${FENCE}\na\n${FENCE}‸`);
    expect(paste("前‸後", "いち\n\n- 一")).toBe("前いち\n\n- 一‸\n後");
    expect(paste("前‸後", "- 一\n\nに")).toBe("前\n- 一\n\nに‸後");
  });

  it("選んだ範囲は消してから入れる（1回の書き換え）", () => {
    expect(paste("前‸の字‸後", "いち")).toBe("前いち‸後");
    expect(paste("前‸の\n\n字‸後", "## 見")).toBe("前\n## 見‸\n後");
  });
});

describe("太字・取り消し線の中へ", () => {
  it("対を割らず、前後で閉じて開き直す", () => {
    expect(paste("**太‸字**", "い")).toBe("**太**い‸**字**");
    expect(paste("**太‸字**", "いち\n\nに")).toBe("**太**いち\n\nに‸**字**");
    expect(paste("**太‸字**", "## 見")).toBe("**太**\n## 見‸\n**字**");
    expect(paste("**一 ‸二**", "い")).toBe("**一** い‸**二**");
    expect(paste("**一‸ 二**", "い")).toBe("**一**い‸ **二**");
  });

  it("太字どうしは1つにつなぐ（**** を作らない）", () => {
    expect(paste("**太‸字**", "**い**")).toBe("**太い‸字**");
    expect(paste("**太字**‸", "**い**う")).toBe("**太字い**う‸");
    expect(paste("**~~一‸二~~**", "**~~い~~**")).toBe("**~~一い‸二~~**");
    // 隣に生の * があって対として読めない形になるなら、貼る側の記号を外す
    expect(paste("2*‸", "**い**")).toBe("2*い‸");
  });

  it("隠した記号の手前・後ろ・中のどこにカーソルがあっても、記号の外へ入る", () => {
    expect(paste("前**‸太字**後", "い")).toBe("前い‸**太字**後");
    expect(paste("前*‸*太字**後", "い")).toBe("前い‸**太字**後");
    expect(paste("前**太字*‸*後", "い")).toBe("前**太字**い‸後");
  });
});

describe("行の頭に印のある行へ", () => {
  it("項目の途中：続く行は同じ項目の続きになる", () => {
    expect(paste("- 項‸目\n- 次", "いち\nに")).toBe("- 項いち\n  に‸目\n- 次");
    expect(paste("- ‸", "いち\nに\n\nさん")).toBe("- いち\n  に\n\nさん‸");
    expect(paste("1. 一\n  続‸き", "いち\nに")).toBe("1. 一\n  続いち\n  に‸き");
  });

  it("項目の途中へ箇条書き：行を改め、残りは次の項目になる", () => {
    expect(paste("- 項‸目\n  続き", "- 一\n- 二")).toBe("- 項\n- 一\n- 二‸\n- 目\n  続き");
    expect(paste("2. 項‸目", "## 見")).toBe("2. 項\n## 見‸\n3. 目");
  });

  it("中身の無い項目へ箇条書き：空の項目を残さない", () => {
    expect(paste("- 一\n- ‸", "- 二\n- 三")).toBe("- 一\n- 二\n- 三‸");
  });

  it("見えている頭では、印のある行はそのまま残し、その上へ入れる", () => {
    expect(paste("‸## 見出し", "いち\n\nに")).toBe("いち\n\nに‸\n## 見出し");
    expect(paste("## ‸見出し", "- 一")).toBe("- 一‸\n## 見出し");
    expect(paste("## ‸見出し", "いち")).toBe("## いち‸見出し");
    expect(paste("- 一\n  ‸続き", "## 見")).toBe("- 一\n## 見‸\n続き");
  });

  it("引用：続く行も引用", () => {
    expect(paste("> 引‸用", "いち\nに")).toBe("> 引いち\n> に‸用");
    expect(paste("> 引‸用", "## 見")).toBe("> 引\n## 見‸\n> 用");
  });

  it("項目の残りが段落の後ろに続いたら、後ろの続きの行の空白も外す", () => {
    expect(paste("- 項‸目\n  続き\n- 次", "いち\n\nに")).toBe("- 項いち\n\nに‸目\n続き\n- 次");
  });

  it("字をつなげない行（画像・区切り線・目次）では、行を改める", () => {
    expect(paste("![猫](a.png)‸", "いち")).toBe("![猫](a.png)\nいち‸");
    expect(paste("‸---", "いち")).toBe("いち‸\n---");
    expect(paste("-‸--", "いち")).toBe("---\nいち‸");
    expect(paste("[目次]‸\n後", "いち")).toBe("[目次]\nいち‸\n後");
  });
});

describe("貼る所の見分け（notePasteSpot）", () => {
  const spot = (marked: string, from = 0) => {
    const parts = marked.split("‸");
    const start = parts[0].length;
    const end = parts.length === 3 ? start + parts[1].length : start;
    return rules.notePasteSpot(parts.join(""), start, end, undefined, "curly", () => true, from);
  };

  it("題の行・コードの囲み・ほか", () => {
    expect(spot("# 題‸\n\n本文")).toBe("title");
    expect(spot("# 題‸\n\n本文", -1)).toBe("body");
    expect(spot("# 題\n\n本‸文")).toBe("body");
    expect(spot("## 見‸\n\n本文")).toBe("body");
    expect(spot(`あ\n${FENCE}\nco‸de\n${FENCE}`)).toBe("code");
    expect(spot(`あ\n${FENCE}‸\ncode\n${FENCE}`)).toBe("code");
    // 消したあとにつながる行で見る
    expect(spot("# 題‸\n\n本‸文")).toBe("title");
  });

  it("題の行へは、記法に見える字でも1行の字として入れる", () => {
    expect(paste("# 題‸名", "- あ", true)).toBe("# 題- あ‸名");
    expect(paste("# 題‸名", "---", true)).toBe("# 題---‸名");
  });
});

describe("どこへ貼っても、元の字を落とさない・記号を字として見せない", () => {
  const DOC = "# 題\n前**太字**と~~消~~後\n\n- 項**目**\n  続き\n1. 番号\n> 引用\n## 見出し\n尻";
  const HTMLS = [
    "<p>い<b>ろ</b>は</p>",
    "<p><b>い</b></p>",
    "<p>い<br>ろ</p><p><b>は</b></p>",
    "<h2>い</h2>",
    "<ul><li>い</li><li><b>ろ</b><br>は</li></ul>",
    "<blockquote><p>い</p><p>ろ</p></blockquote>",
    "<p>い</p><hr><p><s>ろ</s></p>",
  ];
  /** 見えている字（隠した記号と空白を除く） */
  const shown = (text: string) => {
    const lines = text.split("\n");
    const infos = rules.noteLineInfos(lines);
    return lines
      .map((line, i) => {
        let out = "";
        let at = infos[i].head;
        for (const range of rules.noteLineLayout(line, infos[i], "curly").ranges.flatMap((r) => [
          [r.start, r.start + r.open],
          [r.end - r.close, r.end],
        ]).sort((a, b) => a[0] - b[0])) {
          out += line.slice(at, range[0]);
          at = range[1];
        }
        return out + line.slice(at);
      })
      .join("")
      .replace(/\s/g, "");
  };
  const letters = (text: string) => Array.from(shown(text).replace(/---/g, "")).sort().join("");

  it("すべての位置 × 見本", () => {
    let count = 0;
    for (const html of HTMLS) {
      const insert = noteHtmlToMarkdown(html).text;
      for (let at = 0; at <= DOC.length; at++) {
        const edit = rules.notePasteEdit(DOC, at, at, insert, false, undefined, "curly", () => true);
        const label = JSON.stringify([html, DOC.slice(0, at) + "‸" + DOC.slice(at), edit.text]);
        expect(letters(edit.text), label).toBe(letters(DOC + "\n\n" + insert));
        expect(shown(edit.text), label).not.toMatch(/\*\*|~~/);
        expect(edit.start, label).toBe(edit.end);
        count += 1;
      }
    }
    expect(count).toBe(HTMLS.length * (DOC.length + 1));
  });

  it("すべての範囲でも、記号を字として見せず、貼った字が残る", () => {
    const text = "前**太字**\n- 項**目**\n## 見";
    for (const html of HTMLS) {
      const insert = noteHtmlToMarkdown(html).text;
      for (let a = 0; a < text.length; a++) {
        for (let b = a + 1; b <= text.length; b++) {
          const edit = rules.notePasteEdit(text, a, b, insert, false, undefined, "curly", () => true);
          const label = JSON.stringify([html, text.slice(0, a) + "‸" + text.slice(a, b) + "‸" + text.slice(b), edit.text]);
          expect(shown(edit.text), label).not.toMatch(/\*\*|~~/);
          for (const letter of shown(insert).replace(/---/g, "")) expect(shown(edit.text), label).toContain(letter);
        }
      }
    }
  });

  it("空の行へ貼ったものは、note へ渡す html でも写した形のまま", () => {
    const html = "<p>いち<br>に</p><p>さん</p><ul><li>ご<br>ろく</li></ul>";
    const edit = rules.notePasteEdit("前\n\n\n\n後", 3, 3, noteHtmlToMarkdown(html).text, false, undefined, "curly");
    expect(buildNoteHtml(edit.text).html).toBe(`<p>前</p>${html}<p>後</p>`);
  });
});

describe("文字列の決まり", () => {
  it("埋める先を壊す字を含まない", () => {
    expect(NOTE_LINES_SOURCE).not.toContain("`");
    expect(NOTE_LINES_SOURCE).not.toContain("${");
  });
});
