import { describe, expect, it } from "vitest";
import type { Chunk } from "../../../src/core/chunker";
import {
  applyFindingToText,
  carryFindingOverEdit,
  type FindingReplacement,
} from "../../../src/core/findingApply";
import { locateAppliedSuggestion } from "../../../src/core/proposalUndo";
import type { AcceptedTypoIssue } from "../../../src/core/typoCheckValidation";
import { checkWritingStyle } from "../../../src/core/writingStyleCheck";

/**
 * 文章作法の指摘が、1行に同じ記号が並ぶ行でも、自分の指した所へ当たること（設計書6.8.9）。
 * 前後8字の窓だと手前の同じ記号へ当たり、正しい「……」を「………」に崩していた。
 */

// 見た目の似た2つのダッシュは、字を直に書かず符号で作る（`writingStyleCheck.ts` と同じ）
const BAR = String.fromCodePoint(0x2015);
const EM = String.fromCodePoint(0x2014);

function findings(line: string): AcceptedTypoIssue[] {
  return checkWritingStyle({
    filePath: "001.txt",
    index: 0,
    text: line,
    startLine: 0,
    chapterStart: 1,
    chapterEnd: 1,
    hash: "h",
  } satisfies Chunk);
}

/** 検査とは別に、直すべき所（位置と直したあとの行）を数え上げる */
function expectedFixes(line: string): string[] {
  const fixes: Array<[number, number, string]> = [];
  for (const match of line.matchAll(/…+/gu)) {
    if (match[0].length % 2 === 1) fixes.push([match.index, match[0].length, match[0] + "…"]);
  }
  for (const match of line.matchAll(new RegExp(`[${BAR}${EM}]+`, "gu"))) {
    const run = match[0];
    if (run.length % 2 === 1 || run.includes(EM)) {
      fixes.push([match.index, run.length, BAR.repeat(run.length + (run.length % 2))]);
    }
  }
  for (const match of line.matchAll(/。[」』]/gu)) fixes.push([match.index, 2, match[0][1]]);
  for (const match of line.matchAll(/[！？](?=あ)/gu)) fixes.push([match.index, 2, `${match[0]}　あ`]);
  return fixes
    .map(([at, length, text]) => `${at}｜${line.slice(0, at)}${text}${line.slice(at + length)}`)
    .sort();
}

function appliedFixes(line: string): string[] {
  return findings(line)
    .map((issue) => {
      const outcome = applyFindingToText(line, issue);
      return outcome.kind === "applied" ? `${outcome.at}｜${outcome.text}` : outcome.kind;
    })
    .sort();
}

function allLines(chars: readonly string[], max: number): string[] {
  const lines: string[] = [];
  let layer = [""];
  for (let length = 1; length <= max; length++) {
    layer = layer.flatMap((head) => chars.map((char) => head + char));
    lines.push(...layer);
  }
  return lines;
}

const CHARS = ["あ", "…", BAR, EM, "。", "」", "？"];

describe("狙った記号だけに当たる", () => {
  it.each([
    ["正しい「……」の後ろの「…」", "え……あ…"],
    ["「…」が3つ", "え…あ…う…"],
    ["「。」」が3つ", "「あ。」「い。」「う。」"],
    ["ダッシュが3つ", `え${BAR}あ${BAR}う${BAR}`],
    ["正しいダッシュの後ろの1本", `え${BAR}${BAR}あ${BAR}`],
    ["2種類のダッシュ", `え${BAR}${EM}あ${EM}う${BAR}${EM}${BAR}`],
    ["「？あ」が3つ", "え？あ？あ？あ"],
    ["「………」の後ろの「…」", "え………あ…"],
  ])("%s", (_name, line) => {
    expect(appliedFixes(line)).toEqual(expectedFixes(line));
  });

  it("総当たり：記号を混ぜた短い行で、どの指摘も自分の所だけを直す", () => {
    const wrong: string[] = [];
    let checked = 0;
    for (const line of allLines(CHARS, 6)) {
      const applied = appliedFixes(line);
      checked += applied.length;
      if (applied.join("\n") !== expectedFixes(line).join("\n")) wrong.push(line);
    }
    expect(checked).toBeGreaterThan(50000);
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it("今までの窓で狙いに当たる指摘は、窓を変えず、欄も付けない", () => {
    const [issue] = findings("彼は…と呟いた。それきり何も言わなかった。");
    expect(issue.original).toBe("彼は…と呟いた。それき");
    expect(issue).not.toHaveProperty("targetOffset");
  });
});

describe("同じ行の指摘を続けて当てる・戻す", () => {
  it("総当たり：上から順に当てて、正しい形が崩れない。戻せば直前の行に戻る", () => {
    const wrong: string[] = [];
    let applied = 0;
    let refused = 0;
    for (const line of allLines(CHARS, 5)) {
      let rows: FindingReplacement[] = findings(line);
      let current = line;
      while (rows.length > 0) {
        const [row, ...rest] = rows;
        rows = rest;
        const outcome = applyFindingToText(current, row);
        if (outcome.kind !== "applied") {
          refused++;
          continue;
        }
        applied++;
        // いまの行で「直すべき所」の1つと同じ直しになっていること
        if (!expectedFixes(current).includes(`${outcome.at}｜${outcome.text}`)) {
          wrong.push(`${line}｜${current}→${outcome.text}`);
          break;
        }
        const undo = locateAppliedSuggestion(outcome.text, { ...row, appliedAt: outcome.at });
        if (undo.kind !== "found" || undo.at !== outcome.at) wrong.push(`戻す｜${outcome.text}`);
        const edit = { at: outcome.at, removed: row.target, inserted: row.suggestion };
        rows = rows.flatMap((other) => {
          const carried = carryFindingOverEdit(current, edit, other);
          if (carried.kind === "broken") {
            refused++;
            return [];
          }
          return carried.kind === "carried"
            ? [{ ...other, original: carried.original, targetOffset: carried.targetOffset }]
            : [other];
        });
        current = outcome.text;
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(applied).toBeGreaterThan(refused * 10);
  });
});
