import { normalizeForComparison } from "./groundedEvidence";

/**
 * 本文を行に割った並びと、照らすためにそろえた行（`normalizeForComparison`）の控え。
 *
 * 指摘の位置は1件ずつ決め直すが、本文は同じである。1件ごとに割り直してそろえ直すと、合本
 * （70万字）に300件で2.7秒かかった。控えるのは**最後に見た本文1つだけ**（同じ本文の指摘は続けて来る）。
 */
let last: { text: string; lines: readonly string[] } | undefined;

/** 改行（CRLF・CR・LF）で割った行。**返した並びは書き換えない**（次の指摘も同じものを見る） */
export function comparedLinesOf(text: string): readonly string[] {
  if (last?.text !== text) last = { text, lines: text.split(/\r\n|\r|\n/u) };
  return last.lines;
}

let lastLf: { text: string; lines: readonly string[] } | undefined;

/** `\n` だけで割った行（書き換えの控えと照らす側。CR を落とさない）。返した並びは書き換えない */
export function lfLinesOf(text: string): readonly string[] {
  if (lastLf?.text !== text) lastLf = { text, lines: text.split("\n") };
  return lastLf.lines;
}

const normalizedOf = new WeakMap<readonly string[], readonly string[]>();

const filledOf = new WeakMap<readonly string[], readonly { line: number; content: string }[]>();

/** 中身のある行だけを、行番号（1始まり）つきで。そろえた形 */
export function filledLinesOf(lines: readonly string[]): readonly { line: number; content: string }[] {
  let filled = filledOf.get(lines);
  if (!filled) {
    filled = normalizedLinesOf(lines).flatMap((content, index) => (content === "" ? [] : [{ line: index + 1, content }]));
    filledOf.set(lines, filled);
  }
  return filled;
}

/** 行の並びを、照らすためにそろえた形で。同じ並びなら、そろえるのは1回 */
export function normalizedLinesOf(lines: readonly string[]): readonly string[] {
  let normalized = normalizedOf.get(lines);
  if (!normalized || normalized.length !== lines.length) {
    normalized = lines.map(normalizeForComparison);
    normalizedOf.set(lines, normalized);
  }
  return normalized;
}
