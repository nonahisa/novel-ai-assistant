import { describe, expect, it } from "vitest";
import { buildNoteHtml, NOTE_ENVELOPE_NOTICES } from "../../../src/core/noteEnvelope";
import { noteHtmlToMarkdown } from "../../../src/core/noteHtmlToMarkdown";
import { NOTE_LIST_DEPTH_MAX, noteLineRules } from "../../../src/core/noteLines";
import { parseNoteBlocks } from "../../../src/core/noteMarkdown";
import { renderNotePreview } from "../../../src/core/notePreview";
import { memoMarkersOf } from "../../../src/core/memoMarkers";
import { memoLineMask } from "../../../src/core/sceneMemo";

/**
 * 原稿（note）の箇条書きの階層（作者の決定 D0123。設計書6.69「箇条書きの階層」）。
 *
 * 段の読みは2か所にある（書く面の `noteLineInfos` と、渡す側の `parseNoteBlocks`）。食い違うと、見えている段と
 * note へ入る段が違うので、多めの入力で突き合わせる。
 */

const rules = noteLineRules();
/** 囲みのメモ（`<!-- -->`）も入れた印の組 */
const memoMarkers = memoMarkersOf(["slash", "comment"]);
const memoOf = (lines: readonly string[]) => memoLineMask(lines, memoMarkers);
const images = (): boolean => true;
const infosOf = (text: string) => rules.noteLineInfos(text.split("\n"), memoOf(text.split("\n")), images);
const depthsOf = (text: string) => infosOf(text).map((info) => info.depth ?? 0);

/** 本文の ‸ をカーソル（2つなら選んだ範囲）として、段を動かしたあとの本文。項目が無ければ null */
function shift(marked: string, step: 1 | -1): string | null {
  const parts = marked.split("‸");
  const start = parts[0].length;
  const end = parts.length === 3 ? start + parts[1].length : start;
  const edit = rules.noteIndentEdit(parts.join(""), start, end, step, memoOf, images);
  if (edit === null) return null;
  const { text } = edit;
  return parts.length === 3
    ? `${text.slice(0, edit.start)}‸${text.slice(edit.start, edit.end)}‸${text.slice(edit.end)}`
    : `${text.slice(0, edit.start)}‸${text.slice(edit.start)}`;
}
const down = (marked: string) => shift(marked, 1);
const up = (marked: string) => shift(marked, -1);

/** 決まった順の、作り物の乱れ */
function dice(seed: number): (n: number) => number {
  let at = seed;
  return (n) => {
    at = (at * 1103515245 + 12345) % 2147483648;
    return Math.floor((at / 2147483648) * n);
  };
}

describe("段の読み", () => {
  it("空白2つで1段。3つ・4つの空白やタブでも、親より深ければ1段下", () => {
    expect(depthsOf("- 親\n  - 子\n    - 孫\n  - 子\n- 親")).toEqual([0, 1, 2, 1, 0]);
    expect(depthsOf("- 親\n   - 子\n      - 孫")).toEqual([0, 1, 2]);
    expect(depthsOf("- 親\n    - 子\n        - 孫\n    - 子")).toEqual([0, 1, 2, 1]);
    expect(depthsOf("- 親\n\t- 子\n\t\t- 孫")).toEqual([0, 1, 2]);
    // 空白1つは同じ段
    expect(depthsOf("- 親\n - 並び")).toEqual([0, 0]);
    // 急に深くなっても1段だけ下。戻る先は、字下げの合う段
    expect(depthsOf("- 親\n          - 子\n  - 子")).toEqual([0, 1, 1]);
  });

  it("最初の項目は、字下げがあってもいちばん外。空行・メモ・画像・囲みで一覧が切れたら、また外から", () => {
    expect(depthsOf("    - 一\n    - 二\n- 三")).toEqual([0, 0, 0]);
    for (const cut of ["", "// メモ", "```\n中\n```", "字"]) {
      const text = `- 親\n${cut}\n  - 次\n    - その子`;
      expect(depthsOf(text).slice(-2), cut).toEqual([0, 1]);
    }
  });

  it("6段目からは5段目にとどめる。続きの行は持ち主と同じ段", () => {
    const text = [0, 1, 2, 3, 4, 5, 6].map((n) => `${"  ".repeat(n)}- ${n}`).join("\n");
    expect(depthsOf(text)).toEqual([0, 1, 2, 3, 4, 4, 4]);
    expect(depthsOf("- 親\n  続き\n  - 子\n    続き\n  二つめ")).toEqual([0, 0, 1, 1, 1]);
  });

  const MARKS = ["- ", "* ", "+ ", "1. ", "2) ", "10. ", "-  "];
  const INDENTS = ["", "", " ", "  ", "  ", "   ", "    ", "      ", "        ", "\t", "\t\t", "  \t", "　", "          "];
  const OTHERS = ["", "  ", "   続き", "  続き", "字", "// メモ", "  // メモ", "![絵](a.png)", "  ![絵](a.png)", "```", "> 引用", "---", "<!--", "-->", "  https://a.example/"];
  const lineOf = (next: (n: number) => number) =>
    next(4) === 0 ? OTHERS[next(OTHERS.length)] : INDENTS[next(INDENTS.length)] + MARKS[next(MARKS.length)] + ["", "字", "- 字", "**太**"][next(4)];

  it("書く面と渡す側で、どの行がどの種類の何段目かが同じ（作り物の4,000通り）", () => {
    const next = dice(7);
    for (let round = 0; round < 4000; round++) {
      const text = Array.from({ length: 1 + next(9) }, () => lineOf(next)).join("\n");
      const ours = infosOf(text).flatMap((info) =>
        info.kind === "bullet" || info.kind === "num" ? [[info.kind === "num", info.depth ?? 0]] : []
      );
      const theirs = parseNoteBlocks(text, memoMarkers).flatMap((block) =>
        block.kind === "list" ? block.items.map((item) => [item.ordered, item.depth]) : []
      );
      expect(theirs, JSON.stringify(text)).toEqual(ours);
      // 渡す html のタグの入れ子も同じ段
      let level = -1;
      const tags: number[] = [];
      for (const [tag] of buildNoteHtml(text, { memoMarkers }).html.matchAll(/<\/?(?:ul|ol|li)\b[^>]*>/g)) {
        if (/^<(?:ul|ol)/.test(tag)) level += 1;
        else if (/^<\/(?:ul|ol)/.test(tag)) level -= 1;
        else if (tag === "<li>") tags.push(level);
      }
      expect(tags, JSON.stringify(text)).toEqual(ours.map(([, depth]) => depth));
    }
  });

  it("動かしても、字は消えも増えもしない。段は狙いどおりか、まったく変わらないか（作り物の6,000通り）", () => {
    const next = dice(11);
    /** 字下げと番号のほか */
    const bare = (text: string) => text.split("\n").map((line) => line.replace(/^\s*/, "").replace(/^\d+(?=[.)]\s)/, "#"));
    let moved = 0;
    for (let round = 0; round < 6000; round++) {
      const eol = next(5) === 0 ? "\r" : "";
      const text = Array.from({ length: 1 + next(9) }, () => lineOf(next) + eol).join("\n");
      const a = next(text.length + 1);
      const b = next(3) === 0 ? Math.min(text.length, a + next(20)) : a;
      const step = next(2) === 0 ? 1 : -1;
      const where = JSON.stringify([text, a, b, step]);
      const edit = rules.noteIndentEdit(text, a, b, step, memoOf, images);
      if (edit === null) continue;
      expect(edit.start, where).toBeGreaterThanOrEqual(0);
      expect(edit.end, where).toBeLessThanOrEqual(edit.text.length);
      if (edit.text === text) continue;
      moved += 1;
      expect(bare(edit.text), where).toEqual(bare(text));
      const before = infosOf(text);
      const after = infosOf(edit.text);
      expect(after.map((info) => info.kind), where).toEqual(before.map((info) => info.kind));
      const gaps = after.map((info, i) => (info.depth ?? 0) - (before[i].depth ?? 0));
      expect(new Set(gaps.filter((gap) => gap !== 0)), where).toEqual(new Set([step]));
      // カーソルの後ろの字は同じ
      expect(edit.text.slice(edit.end).split("\n")[0].replace(/^[\s\d.)*+-]*/, ""), where).toBe(
        text.slice(b).split("\n")[0].replace(/^[\s\d.)*+-]*/, "")
      );
    }
    expect(moved, "動いた回が少なすぎると、何も見ていない").toBeGreaterThan(800);
  });

  it("空白2つで書いてあり番号の続く本文は、下げて上げると1字も違わない（続きの行・空行・画像・メモ・囲み・CRLF。作り物の3,000通り）", () => {
    const next = dice(23);
    let moved = 0;
    for (let round = 0; round < 3000; round++) {
      const lines: string[] = [];
      let depth = -1;
      let counts: number[] = [];
      let nums: boolean[] = [];
      for (let i = 0, n = 2 + next(9); i < n; i++) {
        if (next(7) === 0) {
          lines.push(...[[""], ["![絵](a.png)"], ["// メモ"], ["```", "- 囲みの中", "```"], ["字"]][next(5)]);
          depth = -1;
          counts = [];
          nums = [];
          continue;
        }
        depth = Math.min(next(depth + 2), NOTE_LIST_DEPTH_MAX);
        counts = counts.slice(0, depth + 1);
        nums = nums.slice(0, depth + 1);
        // 1つの段の中では、印の種類を替えない（替わると、番号が1から振り直しになる）
        nums[depth] ??= next(2) === 0;
        counts[depth] = (counts[depth] ?? 0) + 1;
        const indent = "  ".repeat(depth);
        lines.push(indent + (nums[depth] ? `${counts[depth]}. ` : "- ") + "字");
        if (next(4) === 0) lines.push(`${indent}  続き`);
      }
      const eol = next(4) === 0 ? "\r" : "";
      const text = lines.map((line) => line + eol).join("\n");
      const at = next(text.length + 1);
      const first = rules.noteIndentEdit(text, at, at, 1, memoOf, images);
      if (first === null || first.text === text) continue;
      moved += 1;
      const back = rules.noteIndentEdit(first.text, first.start, first.end, -1, memoOf, images);
      expect(back?.text, JSON.stringify([text, at])).toBe(text);
    }
    expect(moved).toBeGreaterThan(400);
  });
});

describe("段を下げる・上げる", () => {
  it("カーソルの項目が1段動き、カーソルは同じ字の所に残る", () => {
    expect(down("- 一\n- 二‸つ")).toBe("- 一\n  - 二‸つ");
    expect(up("- 一\n  - 二‸つ")).toBe("- 一\n- 二‸つ");
    expect(down("- 一\n- ‸")).toBe("- 一\n  - ‸");
  });

  it("子の項目と続きの行も一緒に動く。続きの行にカーソルがあっても、持ち主の項目を動かす", () => {
    const text = "- 一\n- 二‸\n  続き\n  - 子\n    子の続き\n- 三";
    expect(down(text)).toBe("- 一\n  - 二‸\n    続き\n    - 子\n      子の続き\n- 三");
    expect(down("- 一\n- 二\n  続‸き")).toBe("- 一\n  - 二\n    続‸き");
  });

  it("いちばん外を上げる・前の項目より2段深くする・5段を越えるのは、何もしない（打鍵だけ止める）", () => {
    for (const text of ["‸- 一\n- 二", "- 一\n  - 二‸", "- 0\n  - 1\n    - 2\n      - 3\n        - 4\n        - 4‸"]) {
      expect(down(text), text).toBe(text);
    }
    // 子が5段を越えるなら、親も動かさない
    const deep = "- 0\n  - 1\n    - 2\n      - 3\n      - 3‸\n        - 4";
    expect(down(deep)).toBe(deep);
    expect(up("- 一‸\n  - 子")).toBe("- 一‸\n  - 子");
  });

  it("項目の無い行では、打鍵をほかへ任せる（null）", () => {
    for (const text of ["字‸", "## 見‸出し", "> 引‸用", "‸", "```\n- 囲み‸\n```", "<!--\n- メモ‸\n-->", "- 一\n\n  字‸", "![絵](a.png)‸"]) {
      expect(down(text), text).toBeNull();
      expect(up(text), text).toBeNull();
    }
  });

  it("選んだ項目ぜんぶを動かす。1つでも動かせなければ、どれも動かさない", () => {
    expect(down("- 一\n- ‸二\n- 三‸\n- 四")).toBe("- 一\n  - ‸二\n  - 三‸\n- 四");
    expect(up("- 一\n  - ‸二\n  - 三‸\n- 四")).toBe("- 一\n- ‸二\n- 三‸\n- 四");
    expect(down("- ‸一\n- 二‸")).toBe("- ‸一\n- 二‸");
    // 親と子を選んだら、子は親と一緒に1段だけ
    expect(down("- 一\n- ‸二\n  - 子‸")).toBe("- 一\n  - ‸二\n    - 子‸");
    // 次の行の頭で終わる範囲は、その行を含めない（組み直しのあと、印の後ろへ寄っても同じ）
    expect(down("- 一\n- ‸二\n‸- 三")).toBe("- 一\n  - ‸二\n‸- 三");
    expect(down("- 一\n- ‸二\n- ‸三")).toBe("- 一\n  - ‸二\n- ‸三");
    // 項目でない行が混ざっていれば、その行は変えない
    expect(down("- 一\n- ‸二\n\n字‸")).toBe("- 一\n  - ‸二\n\n字‸");
  });

  it("番号は、動かした項目と後ろの兄弟だけを、段ごとに続ける", () => {
    expect(down("1. 一\n2. 二‸\n3. 三\n4. 四")).toBe("1. 一\n  1. 二‸\n2. 三\n3. 四");
    expect(down("1. 一\n  1. 子\n2. 二‸\n3. 三")).toBe("1. 一\n  1. 子\n  2. 二‸\n2. 三");
    expect(up("1. 一\n  1. 子\n  2. 二‸\n  3. 弟\n2. 三")).toBe("1. 一\n  1. 子\n2. 二‸\n  1. 弟\n3. 三");
    // 画像のあとの続きの番号から始まる一覧は、始まりを1に戻さない
    expect(down("3. 三\n4. 四‸\n5. 五")).toBe("3. 三\n  1. 四‸\n4. 五");
    // 区切りの字は書いてあるまま。桁が変わってもカーソルは同じ字の所
    expect(up("9) 九\n  1) 十‸番")).toBe("9) 九\n10) 十‸番");
    // 後ろの兄弟でない番号（ほかの一覧・子の中）は、飛んでいても直さない
    expect(down("1. 一\n2. 二‸\n  5. 子\n\n7. 別")).toBe("1. 一\n  1. 二‸\n    5. 子\n\n7. 別");
    // 点の項目の下へ入れた番号つきは1から
    expect(down("- 一\n3. 二‸")).toBe("- 一\n  1. 二‸");
    // 数として足せない長さの数字は触らない
    const long = "1".repeat(30);
    expect(down(`1. 一\n- 二‸\n${long}. 三\n${long}. 四`)).toContain("\n2. 三\n3. 四");
    expect(up(`${long}. 一\n  1. 二‸`)).toBe(`${long}. 一\n1. 二‸`);
  });

  it("空白4つ・タブで書いた一覧も1段ずつ動く。動かした行のほかの字下げは変えない", () => {
    expect(down("- 一\n    - 子\n    - 弟‸")).toBe("- 一\n    - 子\n      - 弟‸");
    expect(up("- 一\n    - 子\n    - 弟‸")).toBe("- 一\n    - 子\n- 弟‸");
    expect(up("- 一\n\t- 子‸\n\t\t- 孫")).toBe("- 一\n- 子‸\n  - 孫");
    expect(up("- 一\n\t- 子\n\t\t- 孫‸")).toBe("- 一\n\t- 子\n    - 孫‸");
  });
});

describe("渡す形・見せる形", () => {
  it("子の一覧は親の項目の中。番号つきの中の点・点の中の番号つきも入れ子", () => {
    const text = "1. 親\n  続き\n  - 子\n  - 弟\n    3. 孫\n2. 次";
    const { html, notices } = buildNoteHtml(text);
    expect(html).toBe(
      '<ol><li>親<br>続き<ul><li>子</li><li>弟<ol start="3"><li>孫</li></ol></li></ul></li><li>次</li></ol>'
    );
    expect(new Set(notices)).toEqual(new Set([NOTE_ENVELOPE_NOTICES.nestedList, NOTE_ENVELOPE_NOTICES.numberStart]));
    expect(renderNotePreview(text).replace(/ class="[^"]*"/g, "")).toBe(html);
  });

  it("いちばん外で種類が替わったら別のかたまり。段の中で替わったら、同じ親の中に並べる", () => {
    expect(buildNoteHtml("- 一\n1. 二").html).toBe("<ul><li>一</li></ul><ol><li>二</li></ol>");
    expect(buildNoteHtml("- 一\n  - 点\n  1. 番").html).toBe("<ul><li>一<ul><li>点</li></ul><ol><li>番</li></ol></li></ul>");
  });

  it("注意の印は、その項目の字だけに付ける", () => {
    const html = renderNotePreview("- 親\n  - *斜*\n- 次");
    expect(html.match(/note-warn/g)).toHaveLength(1);
    expect(html).toContain('<li class="note-item note-flagged"><span class="note-warn"');
  });

  it("取り込み → 渡す html → 取り込みで、入れ子が食い違わない", () => {
    const trips = [
      "<ul><li>親<ul><li>子<ol><li>孫</li></ol></li></ul></li><li>次</li></ul>",
      '<ol start="3"><li>三<ul><li>子</li></ul></li></ol>',
      "<ul><li>親<br>続き<ul><li>子<br>続き</li></ul></li></ul>",
    ];
    for (const html of trips) expect(buildNoteHtml(noteHtmlToMarkdown(html).text).html).toBe(html);
    // 字の無い親を書かない形・6段より深い形も、1度取り込んだ本文はもう変わらない
    const deep = `${"<ul><li>字".repeat(8)}${"</li></ul>".repeat(8)}`;
    for (const html of ["<ul><li><ul><li>子</li></ul></li><li>次</li></ul>", "<ul><ul><li>子</li></ul><li>次</li></ul>", deep]) {
      const once = noteHtmlToMarkdown(html).text;
      expect(noteHtmlToMarkdown(buildNoteHtml(once).html).text, html).toBe(once);
    }
  });
});
