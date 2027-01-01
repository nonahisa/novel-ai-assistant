import { parenRubyKeptKey, type ParenRubyKept } from "../models/parenRubyKept";
import type { PostingSiteId } from "../models/posting";
import { collectedBodyLines } from "./collectedFile";
import { toLf } from "./eolSpace";
import { hashText } from "./hash";
import { episodeReadableRanges } from "./metadataParser";
import { PAREN_RUBY_BASE, PAREN_RUBY_READING } from "./neopageParenRuby";
import { rubyEditReplacement, validateRuby, type RubyNotation } from "./ruby";
import { rubyProtectedRanges } from "./settingsRuby";

/**
 * 原稿の `漢字(かな)` を、ルビの書き方へ直す（設計書6.12.9。作者の決定 D0240・D0255「原稿も直す」）。
 *
 * 丸括弧はふつうの補足にも使う。**どれがルビかは決めず、見つけた物を並べるだけ**にして、
 * 作者が1か所ずつ選ぶ。漢字と読みの範囲は、ネオページ宛ての逃がしと同じ物を使う（`neopageParenRuby.ts`）
 */
export interface ParenRuby {
  /** 本文の中の位置（`｜` があれば、そこから） */
  start: number;
  end: number;
  base: string;
  reading: string;
  /** 0始まりの行 */
  line: number;
  lineText: string;
  /** 行の中の位置 */
  column: number;
}

/**
 * 1か所の指し方。**位置や話の名前では指さない**——選んでいる間に原稿が動くと、別の所を直してしまう。
 * 同じ文の行がいくつもあるときは、その何番目かと、全部でいくつあったかも持つ
 */
export interface ParenRubySpot {
  word: string;
  lineText: string;
  nth: number;
  of: number;
}

const FOUND = new RegExp(
  `(?:[|｜]([^|｜《》()（）{}#\\s]{1,30})|([${PAREN_RUBY_BASE}]+))(?:（([${PAREN_RUBY_READING}]+)）|\\(([${PAREN_RUBY_READING}]+)\\))`,
  "g"
);

/** 読みの字が1つはある（中黒だけだと傍点、長音だけだと飾りの線） */
const HAS_KANA = /[ぁ-ゖァ-ヺｦ-ﾝ]/;

/** 題の行。題でルビを使えるかを、投稿サイトごとに確かめていない */
const isTitleLine = (line: string, before: string | undefined): boolean =>
  /^#{1,6}\s/.test(line) || /^【[^】]*タイトル】/.test(line) || /^【[^】]*タイトル】\s*$/.test(before ?? "");

/** 同じ語をまとめる名前。全角・半角の括弧は分けない */
export const parenRubyWord = (found: Pick<ParenRuby, "base" | "reading">): string => `${found.base}（${found.reading}）`;

/** @param text LF の本文（`readTextFile`） */
export function findParenRubies(text: string): ParenRuby[] {
  const collected = collectedBodyLines(text);
  const body = (collected ? null : episodeReadableRanges(text)?.at(-1)) ?? { start: 0, end: text.length };
  const held = rubyProtectedRanges(text);
  const out: ParenRuby[] = [];
  let at = 0;
  let before: string | undefined;
  for (const [line, lineText] of text.split("\n").entries()) {
    if (!isTitleLine(lineText, before) && (!collected || collected.some((one) => line >= one.from && line < one.to))) {
      for (const match of lineText.matchAll(FOUND)) {
        const [start, end] = [at + match.index, at + match.index + match[0].length];
        const [base, reading] = [match[1] ?? match[2], match[3] ?? match[4]];
        if (start < body.start || end > body.end || !HAS_KANA.test(reading) || validateRuby(base, reading)) continue;
        if (held.some(([from, to]) => start < to && end > from)) continue;
        out.push({ start, end, base, reading, line, lineText, column: match.index });
      }
    }
    before = lineText;
    at += lineText.length + 1;
  }
  return out;
}

/** 見つけた順に、1か所ずつの指し方を付ける */
export function spotsOf(found: readonly ParenRuby[]): ParenRubySpot[] {
  const keyOf = (one: ParenRuby): string => JSON.stringify([parenRubyWord(one), one.lineText]);
  const totals = new Map<string, number>();
  for (const one of found) totals.set(keyOf(one), (totals.get(keyOf(one)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return found.map((one) => {
    const key = keyOf(one);
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    return { word: parenRubyWord(one), lineText: one.lineText, nth, of: totals.get(key) as number };
  });
}

/** 「そのまま」を行だけで覚えるときの指紋。行の文は控えに写さない */
export const parenRubyLineMark = (word: string, lineText: string): string => hashText(JSON.stringify([word, lineText])).slice(0, 16);

/**
 * 投稿用にコピーした話に残る、まだ決めていない丸括弧の数。
 *
 * 小説家になろうは `漢字(かな)` もルビにする。note はルビをどれも括弧で書く。どちらも数えない
 * @param source 変換する前の本文
 */
export function undecidedParenRubies(source: string, site: PostingSiteId | undefined, kept: readonly ParenRubyKept[]): number {
  if (site === undefined || site === "narou" || site === "note") return 0;
  const keys = new Set(kept.map((one) => parenRubyKeptKey(one.word, one.line)));
  return findParenRubies(toLf(source)).filter((one) => {
    const word = parenRubyWord(one);
    return !keys.has(parenRubyKeptKey(word, "")) && !keys.has(parenRubyKeptKey(word, parenRubyLineMark(word, one.lineText)));
  }).length;
}

/** 直した行の、前と後。元へ戻すときに使う */
export interface ParenRubyLine {
  before: string;
  after: string;
}

export interface ParenRubyRewrite {
  text: string;
  /** 直した数 */
  count: number;
  /** 選んだあとで原稿が変わり、どこのことか決められなくなった数 */
  missed: number;
  lines: ParenRubyLine[];
}

/**
 * 選んだ所だけをルビの書き方にする。**いまの本文から探し直す。**
 * 同じ行の数が選んだときと違えば、どれのことか決められないので直さない
 */
export function rewriteParenRubies(text: string, chosen: readonly ParenRubySpot[], notation: RubyNotation): ParenRubyRewrite {
  const idOf = (spot: ParenRubySpot): string => JSON.stringify([spot.word, spot.lineText, spot.nth, spot.of]);
  const wanted = new Set(chosen.map(idOf));
  const found = findParenRubies(text);
  const spots = spotsOf(found);
  const lines = text.split("\n");
  const touched = new Map<number, string>();
  let count = 0;
  // 後ろから直す。前から直すと、同じ行の後ろの位置がずれる
  for (let i = found.length - 1; i >= 0; i--) {
    if (!wanted.has(idOf(spots[i]))) continue;
    const { line, column, start, end, base, reading, lineText } = found[i];
    if (!touched.has(line)) touched.set(line, lineText);
    const now = lines[line];
    lines[line] = now.slice(0, column) + rubyEditReplacement(base, reading, notation) + now.slice(column + end - start);
    count++;
  }
  return {
    text: lines.join("\n"),
    count,
    missed: wanted.size - count,
    lines: [...touched].sort(([a], [b]) => a - b).map(([line, before]) => ({ before, after: lines[line] })),
  };
}

/**
 * 直した行を、元の字へ戻す。
 *
 * **話を丸ごと控えから書き戻さない。** 直したあとに書いた分が消える。直したままの行だけを戻し、
 * 作者が手を入れた行（同じ行が見つからない・数が合わない）は触らずに数える
 */
export function restoreParenRubies(text: string, changed: readonly ParenRubyLine[]): { text: string; count: number; missed: number } {
  const byAfter = new Map<string, string[]>();
  for (const one of changed) byAfter.set(one.after, [...(byAfter.get(one.after) ?? []), one.before]);
  const lines = text.split("\n");
  let count = 0;
  for (const [after, befores] of byAfter) {
    const at = lines.flatMap((line, index) => (line === after ? [index] : []));
    if (at.length !== befores.length || new Set(befores).size !== 1) continue;
    for (const index of at) lines[index] = befores[0];
    count += at.length;
  }
  return { text: lines.join("\n"), count, missed: changed.length - count };
}

/** 画面に並べる1か所 */
export interface ParenRubyRow extends ParenRubySpot {
  /** 話の番号（画面へ渡した並びの添字。場所を画面から受け取らないため） */
  file: number;
  /** 1始まりの行 */
  line: number;
  before: string;
  mark: string;
  after: string;
}

export type ParenRubyMessage =
  | { type: "ready" | "undo" }
  | { type: "open"; file: number; line: number }
  /** 「そのまま」と決めた・取りやめた。`lineText` が無ければ、その語の全部 */
  | { type: "keep"; on: boolean; words: { word: string; lineText?: string }[] }
  | { type: "apply"; chosen: (ParenRubySpot & { file: number })[] };

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

/** 画面からの知らせ。形の違う物は受け取らない */
export function parseParenRubyMessage(raw: unknown): ParenRubyMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (value.type === "ready" || value.type === "undo") return { type: value.type };
  if (value.type === "open") return isCount(value.file) && isCount(value.line) ? { type: "open", file: value.file, line: value.line } : null;
  if (value.type === "keep" && typeof value.on === "boolean" && Array.isArray(value.words)) {
    const words: { word: string; lineText?: string }[] = [];
    for (const one of value.words as unknown[]) {
      const { word, lineText } = (one ?? {}) as Record<string, unknown>;
      if (typeof word !== "string" || (lineText !== undefined && typeof lineText !== "string")) return null;
      words.push({ word, ...(lineText === undefined ? {} : { lineText }) });
    }
    return { type: "keep", on: value.on, words };
  }
  if (value.type === "apply" && Array.isArray(value.chosen)) {
    const chosen: (ParenRubySpot & { file: number })[] = [];
    for (const one of value.chosen as unknown[]) {
      const { file, word, lineText, nth, of } = (one ?? {}) as Record<string, unknown>;
      if (!isCount(file) || typeof word !== "string" || typeof lineText !== "string" || !isCount(nth) || !isCount(of)) return null;
      chosen.push({ file, word, lineText, nth, of });
    }
    return { type: "apply", chosen };
  }
  return null;
}

const AROUND = 12;

/** 1話ぶんの行 */
export function parenRubyRows(text: string, file: number): ParenRubyRow[] {
  const found = findParenRubies(text);
  return spotsOf(found).map((spot, i) => {
    const { column, line, lineText, start, end } = found[i];
    const last = column + end - start;
    return {
      ...spot,
      file,
      line: line + 1,
      before: `${column > AROUND ? "…" : ""}${Array.from(lineText.slice(0, column).trimStart()).slice(-AROUND).join("")}`,
      mark: lineText.slice(column, last),
      after: `${Array.from(lineText.slice(last)).slice(0, AROUND).join("")}${lineText.length - last > AROUND ? "…" : ""}`,
    };
  });
}
