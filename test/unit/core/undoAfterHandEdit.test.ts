import { describe, expect, it } from "vitest";
import { applyFindingToText } from "../../../src/core/findingApply";
import { appliedContextOf, locateAppliedSuggestion } from "../../../src/core/proposalUndo";
import { uniqueTargetOf } from "../../../src/core/uniqueContext";

/**
 * 当てたあとに作者がその行を1回手で直したとき、［戻す］が隣の語を戻さないこと（設計書6.8.12）。
 *
 * 当てた直後の行を持っていれば、いまの行との違いから、入れた所がどこへ動いたかを計算できる。
 * 動いた先が1つに決まらなければ断る。
 */

const starts = (line: string, word: string): number[] =>
  [...line].flatMap((_, index) => (line.startsWith(word, index) ? [index] : []));

function allLines(max: number): string[] {
  const lines: string[] = [];
  let layer = [""];
  for (let length = 1; length <= max; length++) {
    layer = layer.flatMap((head) => ["あ", "い", "、"].map((char) => head + char));
    lines.push(...layer);
  }
  return lines;
}

interface Count {
  right: number;
  wrong: number;
  /** 戻す所が残っているのに断った */
  refused: number;
  /** 戻す所が無くて断った */
  gone: number;
  examples: string[];
}

/** 当てた1件と、作者の手直し1回（消す・足す・替える。前後に同じ字を打ち直さない）の総当たり */
function count(withLine: boolean, withColumn: boolean): Count {
  const total: Count = { right: 0, wrong: 0, refused: 0, gone: 0, examples: [] };
  for (const line of allLines(4)) {
    for (const word of ["あ", "あい"]) {
      for (const place of starts(line, word)) {
        for (const suggestion of ["い", "う", `${word}い`]) {
          const finding = { line: 1, suggestion, ...uniqueTargetOf(line, place, word.length, undefined, suggestion) };
          if (finding.targetOffset !== undefined) continue;
          const after = applyFindingToText(line, finding);
          if (after.kind !== "applied") throw new Error("当たらない");
          const applied = after.text;
          const end = place + suggestion.length;
          for (let from = 0; from <= applied.length; from++) {
            for (let to = from; to <= applied.length; to++) {
              const removed = applied.slice(from, to);
              for (const typed of ["", "あ", "い", "う", "い、", "、う"]) {
                if (removed === "" && typed === "") continue;
                if (removed !== "" && typed !== "" && (removed[0] === typed[0] || removed.at(-1) === typed.at(-1))) continue;
                const current = applied.slice(0, from) + typed + applied.slice(to);
                const left = to <= place ? place + typed.length - removed.length : from >= end ? place : -1;
                const located = locateAppliedSuggestion(current, {
                  ...finding,
                  ...(withColumn ? { appliedAt: place } : {}),
                  ...(withLine ? { appliedLine: applied } : {}),
                });
                if (located.kind !== "found") {
                  // 前後の字まで替わっていれば、前から断っている
                  const context = appliedContextOf(finding)!;
                  const offset = finding.original.indexOf(finding.target);
                  if (left !== -1 && current.startsWith(context, left - offset)) total.refused++;
                  else total.gone++;
                } else if (located.at === left) total.right++;
                else {
                  total.wrong++;
                  if (total.examples.length < 4) total.examples.push(`${line}→${applied}→${current}（${place}を${located.at}）`);
                }
              }
            }
          }
        }
      }
    }
  }
  return total;
}

const describeCount = (c: Count): string =>
  `正しく戻した${c.right}・誤って戻した${c.wrong}・残っているのに断った${c.refused}・無くて断った${c.gone}：${c.examples.join(" ／ ")}`;

describe("当てたあとに、作者が行を1回手で直す（総当たり）", () => {
  it("当てた直後の行を持っていれば、誤って戻さない。戻せていた形をほとんど断らない", () => {
    const now = count(true, true);
    expect(now.wrong, describeCount(now)).toBe(0);
    // 断るのは、どこを書き換えたかが何通りにも読める形（同じ字が並ぶ行）だけ
    expect(now.right).toBeGreaterThan(now.refused * 8);
    const before = count(false, true);
    expect(now.right, describeCount(before)).toBeGreaterThanOrEqual(before.right);
  });

  it("行の前を直しただけなら、今までどおり戻せる", () => {
    const finding = { original: "彼は走つた。", target: "走つた", suggestion: "走った" };
    const appliedLine = "　彼女が走った。彼は走った。";
    const item = { ...finding, appliedLine, appliedAt: 10 };
    expect(locateAppliedSuggestion(appliedLine, item)).toEqual({ kind: "found", at: 10 });
    expect(locateAppliedSuggestion("　その夜、彼女が走った。彼は走った。", item)).toEqual({ kind: "found", at: 14 });
    expect(locateAppliedSuggestion("　彼女が走った。彼は走った。そして転んだ。", item)).toEqual({ kind: "found", at: 10 });
    // 当てた文を消したら、前の「彼女が走った」を戻さない
    expect(locateAppliedSuggestion("　彼女が走った。", item)).toEqual({ kind: "missing" });
  });
});

describe("直したあとの字が、直す前の語の中に在るだけの行", () => {
  const item = { original: "がが。", target: "がが", suggestion: "が", appliedAt: 3, appliedLine: "姉え。が。姉山" };

  it("2台の本文を合わせて当てていない行が残っていれば、戻さない（戻すと「ががが」になる）", () => {
    expect(locateAppliedSuggestion("兄え。がが。姉山", item)).toEqual({ kind: "missing" });
  });

  it("当てた形のまま、ほかの所だけが変わった行は、今までどおり戻せる", () => {
    expect(locateAppliedSuggestion("兄え。が。姉山", item)).toEqual({ kind: "found", at: 3 });
    expect(locateAppliedSuggestion("姉え。が。姉山", item)).toEqual({ kind: "found", at: 3 });
  });
});
