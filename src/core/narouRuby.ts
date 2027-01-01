import { parenRubyKeptKey, type ParenRubyKept } from "../models/parenRubyKept";
import type { PostingSiteId } from "../models/posting";
import { toLf } from "./eolSpace";
import { PAREN_RUBY_BASE, PAREN_RUBY_READING } from "./neopageParenRuby";
import { findParenRubies, parenRubyLineMark, parenRubyWord } from "./parenRuby";

/**
 * 小説家になろうのルビの決まりに、投稿用のコピーを合わせる（設計書6.12.10）。
 *
 * 出どころは公式ヘルプ（2027-01-01 に作者が画面で確かめた）：語は1〜10文字・読みは10文字まで。
 * `&` `"` `<` `>` があると、ルビにできないことがある。`漢字(かな)` は丸括弧だけでルビになり、
 * `漢字｜(かな)` と縦線を置けば避けられる。**原稿は書き換えない**
 */
const MAX = 10;
const UNUSABLE = /[&"<>]/;

const KANA_PAREN = `(?:（[${PAREN_RUBY_READING}]+）|\\([${PAREN_RUBY_READING}]+\\))`;

/** 左から：ルビを避ける縦線／縦線ありのルビ（語・読み）／縦線なしのルビ（語・読み） */
const TOKEN = new RegExp(
  `[|｜](?=${KANA_PAREN})` +
    "|[|｜]([^|｜《》\\r\\n]+)《([^《》\\r\\n]*)》" +
    `|([${PAREN_RUBY_BASE}]+)《([${PAREN_RUBY_READING}]+)》`,
  "g"
);

const lengthOf = (text: string): number => Array.from(text).length;

let segmenter: Intl.Segmenter | undefined;

/** 見た目の1字（2つ組の字・濁点を足した字）の途中では切らない */
function pieces(base: string): string[][] {
  segmenter ??= new Intl.Segmenter("ja", { granularity: "grapheme" });
  const out: string[][] = [];
  let used = MAX;
  for (const { segment } of segmenter.segment(base)) {
    if (used + lengthOf(segment) > MAX) {
      out.push([]);
      used = 0;
    }
    out[out.length - 1].push(segment);
    used += lengthOf(segment);
  }
  return out;
}

/** 10文字を超える傍点（中黒のルビ）を、10文字以下ずつに分ける */
export function splitLongNarouEmphasis(text: string): string {
  return text.replace(TOKEN, (whole: string, base: string | undefined, reading: string | undefined) =>
    base === undefined || !/^[・･]+$/.test(reading ?? "") || lengthOf(base) <= MAX
      ? whole
      : pieces(base)
          .map((piece) => `｜${piece.join("")}《${"・".repeat(piece.length)}》`)
          .join("")
  );
}

/** うしろのルビに縦線を付ける。足した縦線から `港《みなと》` までを1つの語と読ませない */
const barRubies = (text: string): string =>
  text.replace(TOKEN, (whole: string, _b, _r, bare: string | undefined) => (bare === undefined ? whole : `｜${whole}`));

/**
 * ここに縦線を置くと、うしろの `《鑑定》` がルビになるか。ふつうの括弧として書いた《》には、ルビを
 * 避ける書き方が公式ヘルプに無い。`《《` と `{` は、あとで縦線つきのルビに直る
 */
function startsRuby(rest: string): boolean {
  const base = /^([^|｜{《》]+)《(?!《)/.exec(rest)?.[1];
  return base !== undefined && lengthOf(base) <= MAX;
}

/** 「そのまま」と決めた丸括弧の直前に、ルビを避ける縦線を置く。決めていない所は変えない */
export function escapeKeptParens(source: string, kept: readonly ParenRubyKept[]): string {
  return placeBars(source, kept).text;
}

/** 「そのまま」なのに縦線を置けず、なろうではルビになる丸括弧があるときの一言。無ければ空 */
export function unescapedKeptNotice(source: string, kept: readonly ParenRubyKept[]): string {
  const { left } = placeBars(source, kept);
  return left === 0 ? "" : `「そのまま」と決めた丸括弧のうち${left}か所は、すぐ後ろに《》があるため縦線を付けられず、ルビになります。`;
}

function placeBars(source: string, kept: readonly ParenRubyKept[]): { text: string; left: number } {
  if (kept.length === 0) return { text: source, left: 0 };
  const keys = new Set(kept.map((one) => parenRubyKeptKey(one.word, one.line)));
  const columns = new Map<number, number[]>();
  for (const one of findParenRubies(toLf(source))) {
    // 縦線は、丸括弧でルビにすると作者が書いた印
    if (/^[|｜]/.test(one.lineText.slice(one.column))) continue;
    const word = parenRubyWord(one);
    if (!keys.has(parenRubyKeptKey(word, "")) && !keys.has(parenRubyKeptKey(word, parenRubyLineMark(word, one.lineText)))) continue;
    columns.set(one.line, [...(columns.get(one.line) ?? []), one.column + one.base.length]);
  }
  if (columns.size === 0) return { text: source, left: 0 };
  let left = 0;
  const lines = source.split("\n");
  for (const [line, at] of columns) {
    const text = lines[line];
    let [end, done, added] = [text.length, "", false];
    // うしろから置く。うしろに縦線があれば、そこで語が切れる
    for (const column of [...at].sort((a, b) => b - a)) {
      const rest = text.slice(column, end) + done;
      const barred = barRubies(rest);
      const unsafe = startsRuby(barred);
      if (unsafe) left++;
      else added = true;
      done = unsafe ? rest : `｜${barred}`;
      end = column;
    }
    const whole = text.slice(0, end) + done;
    lines[line] = added ? barRubies(whole) : whole;
  }
  return { text: lines.join("\n"), left };
}

/** 読みに括弧を入れたルビ `{漢字|（かな）}` の縦線は外さない（外すと波括弧が読者に見える） */
const AVOIDING_BAR = new RegExp(`(?<=[^\\s|｜])[|｜](?=${KANA_PAREN})(?!(?<=\\{[^{}|｜]*[|｜])[^{}|｜]*\\})`, "g");

/** ルビを避ける縦線を外す。丸括弧をルビにしないサイトでは、縦線がそのまま読者に見える */
export function dropRubyAvoidingBars(text: string): string {
  return text
    .split("\n")
    // 表の行の縦線は区切り
    .map((line) => (/^\s*\|/.test(line) ? line : line.replace(AVOIDING_BAR, "")))
    .join("\n");
}

/** 決まりを外れていて、ルビにならない見込みの所を知らせる一言。無ければ undefined。直し方は作者しか決められない */
export function longNarouRubyNotice(converted: string, site: PostingSiteId | undefined): string | undefined {
  if (site !== "narou") return undefined;
  const words: string[] = [];
  for (const match of converted.matchAll(TOKEN)) {
    const [base, reading] = [match[1] ?? match[3], match[2] ?? match[4]];
    if (!base || !reading) continue;
    if (lengthOf(base) > MAX || lengthOf(reading) > MAX || UNUSABLE.test(base + reading)) words.push(base);
  }
  if (words.length === 0) return undefined;
  const first = Array.from(words[0]);
  return (
    `小説家になろうでルビにならない可能性のあるルビが${words.length}か所あります` +
    `（「${first.slice(0, 12).join("")}${first.length > 12 ? "…" : ""}」${words.length > 1 ? "など" : ""}。語も読みも10文字までで、& " < > は使えません）。`
  );
}
