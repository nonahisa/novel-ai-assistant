import { describe, expect, it } from "vitest";
import type { Chunk } from "../../../src/core/chunker";
import { applyFindingToText } from "../../../src/core/findingApply";
import { checkKanaSwaps } from "../../../src/core/kanaSwapCheck";
import { LineEditJournal, locateFindingsCarrying } from "../../../src/core/lineEditJournal";
import { misreadTargetOf, misreadWindow } from "../../../src/core/readingMisread";
import { buildUniqueContext, uniqueTargetOf } from "../../../src/core/uniqueContext";
import { pointsAtFirstTarget } from "../../../src/core/windowedTarget";
import { checkWritingStyle } from "../../../src/core/writingStyleCheck";
import type { Finding } from "../../../src/models/finding";

/**
 * 1.17.1 までが置き場・台帳に残した、どの語を指すか言い切れない記録を当てないこと
 * （設計書6.8.9）。**いまのコードが作る記録まで断らない**ことも、同じ総当たりで見る。
 */

const FILE = "本文/001.md";

function allLines(chars: readonly string[], max: number): string[] {
  const lines: string[] = [];
  let layer = [""];
  for (let length = 1; length <= max; length++) {
    layer = layer.flatMap((head) => chars.map((char) => head + char));
    lines.push(...layer);
  }
  return lines;
}

function starts(line: string, word: string): number[] {
  const found: number[] = [];
  for (let at = line.indexOf(word); at !== -1; at = line.indexOf(word, at + 1)) found.push(at);
  return found;
}

function chunk(text: string): Chunk {
  return { filePath: FILE, index: 0, text, startLine: 0, chapterStart: 1, chapterEnd: 1, hash: "h" };
}

type Row = { original: string; target: string; targetOffset?: number; suggestion: string };

function sure(row: Row, label: string, note: string, lines: readonly string[]): boolean {
  return pointsAtFirstTarget({ ...row, label, note, filePath: FILE }, lines);
}

function hit(line: string, row: Row): number | string {
  const outcome = applyFindingToText(line, { ...row, line: 1 });
  return outcome.kind === "applied" ? outcome.at : outcome.kind;
}

describe("表記ゆれ・名前の付け替え", () => {
  it("3字の総当たり：当ててよいとした古い記録は狙いの語に当たり、いまの記録は1つも断らない", () => {
    const wrong: string[] = [];
    const refusedNew: string[] = [];
    let refusedOld = 0;
    let sameAsNew = 0;
    for (const line of allLines(["あ", "い", "、"], 7)) {
      for (const word of ["あ", "ああ", "あい", "いあ"]) {
        for (const at of starts(line, word)) {
          const made: Row = { ...uniqueTargetOf(line, at, word.length), suggestion: "う" };
          if (!sure(made, "表記ゆれ", "", [line])) refusedNew.push(`${line}｜${word}｜${at}`);
          // 1.17.1 までの記録（位置の欄が無い）
          const old: Row = {
            original: buildUniqueContext(line, at, word.length),
            target: word,
            suggestion: "う",
          };
          if (!sure(old, "表記ゆれ", "", [line])) {
            refusedOld++;
            continue;
          }
          const landed = hit(line, old);
          if (landed === at) continue;
          /*
            狙いと違う所へ当たるのに断れないのは、**最初の語をいま検知した記録と1字も違わない**
            ときだけ。番号まで同じで見分けようが無い。起きるのは、同じ字だけの語が、行の終わりに
            1字ずれて重なる形（「ああい、ああ」の「あ」）だけ——実際の組に、そういう語は無い
          */
          const first: Row = { ...uniqueTargetOf(line, Number(landed), word.length), suggestion: "う" };
          if (first.targetOffset === undefined && first.original === old.original) {
            sameAsNew++;
            expect([new Set(word).size, at - Number(landed)]).toEqual([1, 1]);
          }
          else wrong.push(`${line}｜${word}｜${at}→${landed}`);
        }
      }
    }
    expect(refusedNew).toEqual([]);
    expect(wrong).toEqual([]);
    expect(refusedOld).toBeGreaterThan(1000);
    expect(sameAsNew).toBe(46);
  });

  it("「よい、よい、よい」の古い3つめは断り、1つめ・2つめは当てる", () => {
    const line = "よい、よい、よい";
    const old = (original: string): Row => ({ original, target: "よい", suggestion: "良い" });
    for (const label of ["表記ゆれ", "名前の付け替え"]) {
      expect(sure(old("よい"), label, "", [line])).toBe(true);
      expect(sure(old("、よい、"), label, "", [line])).toBe(true);
      expect(sure(old("、よい、よい"), label, "", [line])).toBe(false);
    }
  });

  it("AIの指摘は、直す語が原文に2つ以上あれば言い切れない。1つなら今までどおり", () => {
    const row: Row = { original: "弟は走つた。兄も走つた。", target: "走つた", suggestion: "走った" };
    expect(sure(row, "誤字脱字", "誤変換", [row.original])).toBe(false);
    expect(sure(row, "推敲", "冗長", [row.original])).toBe(false);
    expect(sure({ ...row, original: "弟は走つた。" }, "誤字脱字", "誤変換", [row.original])).toBe(true);
  });
});

describe("文章作法・仮名の打ち間違い（半径8字の窓）", () => {
  const BAR = String.fromCodePoint(0x2015);
  const radius = (line: string, at: number, length: number): string =>
    line.slice(Math.max(0, at - 8), at + length + 8);

  it("記号を混ぜた総当たり：当ててよいとした古い記録は、直すべき所だけに当たる。いまの記録は断らない", () => {
    const wrong: string[] = [];
    const refusedNew: string[] = [];
    let refusedOld = 0;
    for (const line of allLines(["あ", "…", BAR, "。", "」", "？"], 6)) {
      const made = checkWritingStyle(chunk(line));
      for (const issue of made) {
        if (!sure(issue, "誤字脱字", issue.reason, [line])) refusedNew.push(line);
        const at = Number(hit(line, issue));
        const old: Row = {
          original: radius(line, at, issue.target.length),
          target: issue.target,
          suggestion: issue.suggestion,
        };
        if (!sure(old, "誤字脱字", issue.reason, [line])) {
          refusedOld++;
          continue;
        }
        // 手前の同じ指摘へ当たるのはよい（同じ直しで、記録も番号も同じ）。正しい所は崩さない
        const landed = hit(line, old);
        const fits = made.some(
          (other) => other.target === old.target && other.suggestion === old.suggestion && hit(line, other) === landed
        );
        if (!fits) wrong.push(`${line}｜${issue.target}｜${at}→${landed}`);
      }
    }
    expect(refusedNew.slice(0, 5)).toEqual([]);
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(refusedOld).toBeGreaterThan(1000);
  });

  it("「え……あ…」の古い後ろの「…」は断る", () => {
    const line = "え……あ…";
    const [issue] = checkWritingStyle(chunk(line));
    const old: Row = { original: line, target: "…", suggestion: "……" };
    expect(sure(old, "誤字脱字", issue.reason, [line])).toBe(false);
  });

  it("仮名：いまの記録は断らず、古い後ろの記録は当てても直すべき所", () => {
    const line = "もろちん、もろちん、もろちん";
    const made = checkKanaSwaps(chunk(line));
    expect(made).toHaveLength(3);
    for (const issue of made) expect(sure(issue, "誤字脱字", issue.reason, [line])).toBe(true);
    const old: Row = { original: radius(line, 10, 4), target: "もろちん", suggestion: "もちろん" };
    expect(sure(old, "誤字脱字", made[0].reason, [line])).toBe(false);
  });
});

describe("読み間違いの見込み", () => {
  it("「灯、灯、灯」の古い3つめ（窓「、灯」が2つめにも当たる）は断り、いまの記録は断らない", () => {
    const line = "灯、灯、灯";
    const label = "読み間違いの見込み";
    const suggestion = "{灯|あかり}";
    const old = [0, 2, 4].map((at): Row => ({ original: misreadWindow(line, at, at + 1, "curly"), target: "灯", suggestion }));
    expect(old.map((row) => sure(row, label, "", [line]))).toEqual([true, true, false]);
    for (const at of [0, 2, 4]) {
      expect(sure({ ...misreadTargetOf(line, at, at + 1, "curly"), suggestion }, label, "", [line])).toBe(true);
    }
  });
});

describe("置き場から並べるとき（locateFindingsCarrying）", () => {
  const TIME = "2026-12-11T00:00:00.000Z";
  const stored = (id: string, original: string, extra: Partial<Finding> = {}): Finding => ({
    id, time: TIME, file: FILE, hintLine: 1, original, target: "よい", suggestion: "良い",
    before: "", after: "", message: "表記ゆれ", category: "notation", label: "表記ゆれ", ...extra,
  });
  const place = (findings: Finding[], text: string, journal = new LineEditJournal()) =>
    locateFindingsCarrying(findings, new Map([[FILE, text]]), journal, (file) => file);

  it("言い切れない記録は並べたまま、どこにも当たらない形にする", () => {
    const line = "よい、よい、よい";
    const [row] = place([stored("f3", "、よい、よい")], line);
    expect(row.targetOffset).toBe(-1);
    expect(hit(line, row)).toBe("targetMissing");
  });

  it("行を直して原文が変わっても、直す語が残っていれば「changed」で並び、無くなれば消える", () => {
    const line = "よい、よい、よい";
    const finding = stored("f3", line, { targetOffset: 6, before: "前の行。", after: "後の行。" });
    const at = (text: string) => place([finding], text).map((row) => [row.line, row.located]);
    expect(at("よい、よい、よい")).toEqual([[1, "found"]]);
    expect(at("良い、よい、よい")).toEqual([[1, "changed"]]);
    // 行の終わりに書き足しただけでも、当てられないことが分かる
    expect(at("よい、よい、よい、と")).toEqual([[1, "changed"]]);
    // 上に行が足されていれば、前後の行で探す
    expect(at("書き足した行。\n前の行。\n良い、よい、よい\n後の行。")).toEqual([[3, "changed"]]);
    expect(at("良い、良い、良い")).toEqual([]);
  });

  it("このパソコンで当てた直しなら、changed にせず写す", () => {
    const line = "よい、よい、よい";
    const journal = new LineEditJournal();
    journal.record(FILE, 1, line, { at: 0, removed: "よい", inserted: "良い" });
    const [row] = place([stored("f3", line, { targetOffset: 6 })], "良い、よい、よい", journal);
    expect(row).toMatchObject({ original: "良い、よい、よい", targetOffset: 6, located: "moved" });
  });

  it("欄の無い指摘が行の書き換えで消えるのは、今までどおり", () => {
    expect(place([stored("f2", "、よい、")], "よい。よい。")).toEqual([]);
  });

  it("いまの検知の記録は、同じ行の別の直しを当てたあとに読み直しても断らない", () => {
    const line = "え…あ…う…";
    const [first] = checkWritingStyle(chunk(line));
    const journal = new LineEditJournal();
    journal.record(FILE, 1, line, { at: 5, removed: "…", inserted: "……" });
    const [row] = place(
      [stored("s1", first.original, { target: "…", suggestion: "……", label: "誤字脱字", category: "typo", message: first.reason })],
      "え…あ…う……",
      journal
    );
    expect(row.targetOffset).toBeUndefined();
    expect(hit("え…あ…う……", row)).toBe(1);
  });
});

/*
  1.17.1 の編集者が、置き場から開き直した行を送ると、理由が分類名の「誤字脱字」だけで届く。
  コードの検査かAIの指摘かが分からないので、どの検査でも作り直せない形は採らない
*/
describe("理由が分類名だけの提案", () => {
  const line = "え……あ…";
  const row: Row = { original: line, target: "…", suggestion: "……" };

  it("後ろの「…」の古い記録は採らない（採ると前の「……」が「………」に崩れる）", () => {
    expect(hit(line, row)).toBe(1);
    expect(sure(row, "誤字脱字", "誤字脱字", [line])).toBe(false);
  });

  it("文章作法・仮名の検査で同じ記録ができるものは、今までどおり採る", () => {
    for (const text of ["え…あ……", "え…", "もろちんだ"]) {
      const made = [...checkWritingStyle(chunk(text)), ...checkKanaSwaps(chunk(text))].filter(
        (issue) => issue.targetOffset === undefined
      );
      expect(made.length, text).toBeGreaterThan(0);
      for (const issue of made) expect(sure(issue, "誤字脱字", "誤字脱字", [text]), text).toBe(true);
    }
  });

  it("語が1つだけのAIの指摘は、今までどおり採る", () => {
    const ai: Row = { original: "学校え行った", target: "え", suggestion: "へ" };
    expect(sure(ai, "誤字脱字", "誤字脱字", ["私は学校え行った。"])).toBe(true);
  });
});
