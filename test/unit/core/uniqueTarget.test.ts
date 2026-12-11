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
      // 窓の文字列は、今までの作りのまま（指摘の番号が原文から作られるため）
      expect(finding.original).toBe(buildUniqueContext(line, at, word.length));
    }
  });

  it("最初の語で足りるときは欄を付けない（置き場の行を今までと同じ形に保つ）", () => {
    expect(uniqueTargetOf("よい朝だ。", 0, 2)).toEqual({ original: "よい", target: "よい" });
    expect(uniqueTargetOf("よい、よい、よい", 3, 2)).toEqual({ original: "、よい、", target: "よい" });
    expect(uniqueTargetOf("よい、よい、よい", 6, 2)).toEqual({
      original: "、よい、よい",
      target: "よい",
      targetOffset: 4,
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
            const present = current.includes(stored.original);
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

  it("同じ語が6つ並ぶ行でも、置き場の原文のままの3つめが、次の語の窓へ当たらない", () => {
    const line = "はい、はい、はい、はい、はい、はい";
    const stored = findingAt(line, 6, "はい", "うん");
    const journal = new LineEditJournal();
    journal.record("本文/001.txt", 1, line, { at: 3, removed: "はい", inserted: "うん" });
    const current = "はい、うん、はい、はい、はい、はい";
    // 3つめの窓と同じ字が、1つ後ろ（4つめの窓）に残っている
    expect(current.includes(stored.original)).toBe(true);
    expect(
      carryAroundDetection(journal, "本文/001.txt", { ...stored, line: 1 }, "2026-12-11T00:00:00.000Z", current, true)
    ).toEqual({ kind: "broken", line: 1 });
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
        original: "、よい、よい",
        target: "よい",
        targetOffset: 3,
        suggestion: "良い",
      })
    ).toEqual({ kind: "targetMissing" });
    expect(
      locateAppliedSuggestion("よい、よい、良い", {
        original: "、よい、よい",
        target: "よい",
        targetOffset: 3,
        suggestion: "良い",
      })
    ).toEqual({ kind: "broken" });
  });
});
