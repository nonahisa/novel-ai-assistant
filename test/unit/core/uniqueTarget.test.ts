import { describe, expect, it } from "vitest";
import {
  applyFindingToText,
  carryFindingOverEdit,
  type FindingReplacement,
} from "../../../src/core/findingApply";
import { LineEditJournal, carryAroundDetection } from "../../../src/core/lineEditJournal";
import { locateAppliedSuggestion } from "../../../src/core/proposalUndo";
import { buildUniqueContext, uniqueTargetOf } from "../../../src/core/uniqueContext";
import { locateProposal } from "../../../src/models/proposal";
import { checkKanaSwaps } from "../../../src/core/kanaSwapCheck";
import type { Chunk } from "../../../src/core/chunker";
import { targetOffsetIn } from "../../../src/models/targetOffset";

/**
 * 1行に同じ語が並ぶとき、狙った1か所だけが替わること（設計書6.8.9・6.37.3・6.96.5）。
 *
 * 窓を作る関数（`uniqueTargetOf`）と、当てる・戻す・写し直す関数を組で確かめる。
 * 片方だけの試験では「窓は正しいが、窓の中の別の語へ当たる」を見つけられなかった。
 */

function occurrencesOf(line: string, word: string): number[] {
  const found: number[] = [];
  for (let at = line.indexOf(word); at !== -1; at = line.indexOf(word, at + 1)) found.push(at);
  return found;
}

function findingAt(line: string, at: number, word: string, suggestion: string): FindingReplacement {
  return { line: 1, ...uniqueTargetOf(line, at, word.length), suggestion };
}

function replacedAt(line: string, at: number, word: string, suggestion: string): string {
  return line.slice(0, at) + suggestion + line.slice(at + word.length);
}

/** 「あ」「い」「、」の3字で作れる、長さ1〜`max` の行ぜんぶ */
function allLines(max: number): string[] {
  const lines: string[] = [];
  let layer = [""];
  for (let length = 1; length <= max; length++) {
    layer = layer.flatMap((head) => ["あ", "い", "、"].map((char) => head + char));
    lines.push(...layer);
  }
  return lines;
}

const WORDS = ["あ", "い", "ああ", "あい", "いあ", "いい"];

describe("狙った出現だけに当たる", () => {
  it.each([
    ["読点で並ぶ", "よい、よい、よい", "よい"],
    ["続けて並ぶ", "よいよいよい", "よい"],
    ["前後に文がある", "「よい、よい、よい」と言った。よい朝だ。", "よい"],
    ["4つ以上並ぶ", "はい、はい、はい、はい、はい", "はい"],
    ["重なって並ぶ", "あああああ", "ああ"],
    ["広げる上限（16字）を超える並び", "よい、".repeat(20) + "よい", "よい"],
    ["上限を超える1字の並び", "ー".repeat(60), "ー"],
    ["サロゲートペアの字を含む", "𠮷よい𠮷よい𠮷よい𠮷", "よい"],
    ["サロゲートペアの字そのもの", "𠮷、𠮷、𠮷", "𠮷"],
    ["1字違いの行頭と行末", "よい朝、よい昼、よい", "よい"],
  ])("%s", (_name, line, word) => {
    for (const at of occurrencesOf(line, word)) {
      const finding = findingAt(line, at, word, "良い");
      expect(applyFindingToText(line, finding)).toEqual({
        kind: "applied",
        text: replacedAt(line, at, word, "良い"),
        at,
      });
      // 編集者の提案として採るときも同じ所
      expect(locateProposal(line, finding)).toEqual({ kind: "found", at });
      // 欄の付かない指摘の窓は、今までの作りのまま（番号が原文から作られるため）。付くなら行ぜんたい
      expect(finding.original).toBe(
        finding.targetOffset === undefined ? buildUniqueContext(line, at, word.length) : line
      );
    }
  });

  it("最初の語で足りるときは欄を付けない（置き場の行を今までと同じ形に保つ）", () => {
    expect(uniqueTargetOf("よい朝だ。", 0, 2)).toEqual({ original: "よい", target: "よい" });
    expect(uniqueTargetOf("よい、よい、よい", 3, 2)).toEqual({ original: "、よい、", target: "よい" });
    expect(uniqueTargetOf("よい、よい、よい", 6, 2)).toEqual({
      original: "よい、よい、よい",
      target: "よい",
      targetOffset: 6,
    });
  });

  it("3字の組み合わせの総当たり：どの出現でも、その出現だけが替わる", () => {
    const wrong: string[] = [];
    let checked = 0;
    for (const line of allLines(7)) {
      for (const word of WORDS) {
        for (const at of occurrencesOf(line, word)) {
          checked++;
          const outcome = applyFindingToText(line, findingAt(line, at, word, "う"));
          if (outcome.kind !== "applied" || outcome.text !== replacedAt(line, at, word, "う")) {
            wrong.push(`${line}｜${word}｜${at}`);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10000);
    expect(wrong).toEqual([]);
  });
});

/**
 * 同じ行の出現（重ならないもの）を続けて当てる。パネルの写し直し（`carryFindingOverEdit`）と、
 * 置き場の原文のまま控えからたどる道（`LineEditJournal`）の両方で、**狙いと違う所は替わらない**。
 */
describe("同じ行の複数の出現を続けて当てる（総当たり）", () => {
  /** 左から重ならないように拾う（検知の拾い方） */
  function separateOccurrences(line: string, word: string): number[] {
    const found: number[] = [];
    for (let at = line.indexOf(word); at !== -1; at = line.indexOf(word, at + word.length)) {
      found.push(at);
    }
    return found;
  }

  /** 替えた出現だけを直したはずの行 */
  function expectedLine(line: string, word: string, suggestion: string, done: ReadonlySet<number>): string {
    let result = "";
    let cursor = 0;
    for (const at of separateOccurrences(line, word)) {
      result += line.slice(cursor, at) + (done.has(at) ? suggestion : word);
      cursor = at + word.length;
    }
    return result + line.slice(cursor);
  }

  // 直す語を含む修正案（「あ」→「あう」）と、短くなる・長くなる案
  const suggestionsOf = (word: string): string[] => ["う", `${word}う`, `う${word}`];

  it.each([
    ["上から順", (list: number[]) => list],
    ["下から順", (list: number[]) => [...list].reverse()],
    ["1つ飛ばし", (list: number[]) => list.filter((_, index) => index % 2 === 0)],
  ])("写し直しながら%sに当てる", (_name, order) => {
    const wrong: string[] = [];
    let refused = 0;
    let applied = 0;
    for (const line of allLines(7)) {
      for (const word of WORDS) {
        const occurrences = separateOccurrences(line, word);
        if (occurrences.length < 2) continue;
        for (const suggestion of suggestionsOf(word)) {
          const rows = new Map<number, FindingReplacement | "broken">(
            occurrences.map((at) => [at, findingAt(line, at, word, suggestion)])
          );
          const done = new Set<number>();
          let current = line;
          for (const at of order(occurrences)) {
            const row = rows.get(at);
            if (row === undefined || row === "broken") {
              refused++;
              continue;
            }
            const outcome = applyFindingToText(current, row);
            if (outcome.kind !== "applied") {
              refused++;
              continue;
            }
            applied++;
            done.add(at);
            const edit = { at: outcome.at, removed: word, inserted: suggestion };
            for (const [other, finding] of rows) {
              if (other === at || finding === "broken" || done.has(other)) continue;
              const carried = carryFindingOverEdit(current, edit, finding);
              if (carried.kind === "broken") rows.set(other, "broken");
              if (carried.kind === "carried") {
                rows.set(other, {
                  ...finding,
                  original: carried.original,
                  targetOffset: carried.targetOffset,
                });
              }
            }
            current = outcome.text;
            if (current !== expectedLine(line, word, suggestion, done)) {
              wrong.push(`${line}｜${word}→${suggestion}｜${at}`);
              break;
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    // 断ってばかりで通ったことにしない
    expect(applied).toBeGreaterThan(refused);
  });

  it.each([
    ["上から順", (list: number[]) => list],
    ["下から順", (list: number[]) => [...list].reverse()],
    ["1つ飛ばしてから残り", (list: number[]) => [
      ...list.filter((_, index) => index % 2 === 1),
      ...list.filter((_, index) => index % 2 === 0),
    ]],
  ])("置き場の原文のまま、控えからたどって%sに当てる（校正・メモパネルの［直す］・取り込み）", (_name, order) => {
    const FILE = "本文/001.txt";
    const TIME = "2026-12-11T00:00:00.000Z";
    const wrong: string[] = [];
    for (const line of allLines(7)) {
      for (const word of WORDS) {
        const occurrences = separateOccurrences(line, word);
        if (occurrences.length < 2) continue;
        for (const suggestion of suggestionsOf(word)) {
          const journal = new LineEditJournal();
          const done = new Set<number>();
          let current = line;
          for (const at of order(occurrences)) {
            const stored = findingAt(line, at, word, suggestion);
            let finding: FindingReplacement = stored;
            const present = applyFindingToText(current, stored).kind === "applied";
            const carried = carryAroundDetection(journal, FILE, stored, TIME, current, present);
            if (carried.kind === "broken") continue;
            if (!present) {
              if (carried.kind !== "carried") continue;
              finding = { ...stored, original: carried.original, targetOffset: carried.targetOffset };
            }
            const outcome = applyFindingToText(current, finding);
            if (outcome.kind !== "applied") continue;
            journal.record(FILE, 1, current, { at: outcome.at, removed: word, inserted: suggestion });
            done.add(at);
            current = outcome.text;
            if (current !== expectedLine(line, word, suggestion, done)) {
              wrong.push(`${line}｜${word}→${suggestion}｜${at}`);
              break;
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  /*
    置き場の原文のまま、手前の語が**控えを通らずに**替わった行へ当てる（作者の手直し・起こし直しの
    あと・別の機械）。行の一部の窓だと、同じ字が1つ後ろに残って次の語が替わっていた
  */
  it.each([3, 4, 5, 6, 7, 8])("同じ語が%iつ並ぶ行で、どれか1つが知らない所で替わっていても、狙った語だけが替わるか断る", (count) => {
    const wrong: string[] = [];
    for (const separator of ["、", ""]) {
      const line = Array(count).fill("はい").join(separator);
      const step = 2 + separator.length;
      for (let gone = 0; gone < count; gone++) {
        // 長さの同じ語・短くなる語・長くなる語のどれに替わっていても
        for (const other of ["うん", "ん", "はいはい"]) {
          const words: string[] = Array(count).fill("はい");
          words[gone] = other;
          const current = words.join(separator);
          for (let aim = 0; aim < count; aim++) {
            if (aim === gone) continue;
            const finding = findingAt(line, aim * step, "はい", "ほい");
            // 続けて並ぶ行の、欄の付かない指摘（2つめの窓「いはい」など）は今までの窓のまま。
            // 欄を付ける範囲は広げていないので、ここでは見ない
            if (separator === "" && finding.targetOffset === undefined) continue;
            const outcome = applyFindingToText(current, finding);
            const proposal = locateProposal(current, finding);
            const at = words.slice(0, aim).join(separator).length + (aim > 0 ? separator.length : 0);
            if (outcome.kind === "applied" && outcome.at !== at) {
              wrong.push(`${separator}｜${gone + 1}が${other}｜${aim + 1}を狙う`);
            }
            expect(proposal).toEqual(
              outcome.kind === "applied" ? { kind: "found", at: outcome.at } : { kind: "originalMissing" }
            );
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it("位置の欄のある指摘は、行の頭や終わりに書き足されただけでも断る（何番目の語かがずれる）", () => {
    const line = "はい、はい、はい";
    const finding = findingAt(line, 6, "はい", "ほい");
    for (const current of [`はい、${line}`, `${line}、はい`]) {
      expect(applyFindingToText(current, finding)).toEqual({ kind: "originalMissing" });
      expect(locateAppliedSuggestion(current.replace(/はい$/, "ほい"), finding)).toEqual({ kind: "missing" });
    }
  });
});

describe("半径で切る窓（仮名の入れ替わり）", () => {
  const apply = (line: string) =>
    checkKanaSwaps({
      filePath: "本文/001.txt", index: 0, startLine: 0, endLine: 0, text: line, hash: "h",
    } as unknown as Chunk).map((issue) => {
      const outcome = applyFindingToText(line, issue);
      return outcome.kind === "applied" ? outcome.at : outcome.kind;
    });

  it.each([2, 3, 4, 6])("同じ打ち損ねが%iつ並ぶ行でも、それぞれ自分の所へ当たる", (count) => {
    for (const separator of ["、", "、と彼は言った。", "、そして長い長い文が続いていく。"]) {
      const line = Array(count).fill("もろちん").join(separator);
      const step = 4 + separator.length;
      expect(apply(line)).toEqual(Array.from({ length: count }, (_, index) => index * step));
    }
  });
});

describe("当てた所だけを戻す", () => {
  it("総当たり：当てた1件の［戻す］の位置は、当てた位置か、決められないかのどちらか", () => {
    const wrong: string[] = [];
    for (const line of allLines(6)) {
      for (const word of WORDS) {
        for (const at of occurrencesOf(line, word)) {
          const finding = findingAt(line, at, word, "う");
          const after = applyFindingToText(line, finding);
          if (after.kind !== "applied") continue;
          const withColumn = locateAppliedSuggestion(after.text, { ...finding, appliedAt: after.at });
          if (withColumn.kind !== "found" || withColumn.at !== at) wrong.push(`${line}｜${word}｜${at}`);
          // 起動し直して列の控えが無いとき
          const without = locateAppliedSuggestion(after.text, finding);
          if (without.kind === "found" && without.at !== at) wrong.push(`列なし ${line}｜${word}｜${at}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("targetOffsetIn", () => {
  it("欄が無ければ、今までどおり最初に出る語", () => {
    expect(targetOffsetIn({ original: "、よい、よい", target: "よい" })).toBe(1);
    expect(targetOffsetIn({ original: "朝だ", target: "よい" })).toBe(-1);
  });

  it("欄の位置に語が無ければ -1。最初に出る語へ倒さない", () => {
    expect(targetOffsetIn({ original: "、よい、よい", target: "よい", targetOffset: 4 })).toBe(4);
    for (const targetOffset of [0, 3, 5, 99, -1, 1.5, Number.NaN]) {
      expect(targetOffsetIn({ original: "、よい、よい", target: "よい", targetOffset })).toBe(-1);
    }
    expect(
      applyFindingToText("よい、よい、よい", {
        line: 1,
        original: "よい、よい、よい",
        target: "よい",
        targetOffset: 4,
        suggestion: "良い",
      })
    ).toEqual({ kind: "targetMissing" });
    expect(
      locateAppliedSuggestion("よい、よい、良い", {
        original: "よい、よい、よい",
        target: "よい",
        targetOffset: 4,
        suggestion: "良い",
      })
    ).toEqual({ kind: "broken" });
  });
});
