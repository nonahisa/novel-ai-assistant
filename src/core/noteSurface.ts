// `./paths` ではなく `./pathText`（vscode を持ち込まない。noteMarkdown.ts と同じ理由）
import * as path from "./pathText";
import { isImageLine } from "./imageLine";
import type { NoteCardInfo } from "./noteCardInfo";
import { NOTE_LINE_PATTERNS, noteIndentWidth, noteListStep } from "./noteLines";
import { memoLineMask } from "./sceneMemo";

/**
 * 入口「原稿（note）」（作者の決定 2026-12-06。設計書6.69）の決まりのうち、
 * 画面にも拡張機能の側にも写さずに、ここ1か所で持つもの。
 *
 * - 埋め込みカードの形（URL の形だけで見分ける。外へ問い合わせない）
 * - 本文の画像の道（作品フォルダーの中だけを表示する）
 * - 上の列のボタンが入れる Markdown の記法
 *
 * VS Code API には依存しない（純粋関数）。
 */

/* ── 埋め込みカードの形 ───────────────────────── */

export type NoteCardKind = "x" | "youtube" | "note" | "other";

export interface NoteCardShape {
  kind: NoteCardKind;
  /** カードに出すサイトの名前（X・YouTube・note、そのほかはホスト名） */
  site: string;
  /** X の投稿の主（URL の最初の段）。分からなければ無い */
  handle?: string;
  url: string;
}

const X_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "mobile.x.com"]);
const YOUTUBE_HOSTS = new Set(["youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"]);
const NOTE_HOSTS = new Set(["note.com"]);
/** X の URL の最初の段のうち、人の名前ではないもの */
const X_RESERVED = new Set(["i", "home", "search", "intent", "share", "hashtag", "explore"]);

/**
 * URL の形から、どのカードで見せるかを決める。
 *
 * **ホスト名は完全一致で見る**（`www.` だけ外す）。前方・後方の一致で見ると、
 * `note.com.evil.example` や `fakeyoutube.com` を取り違える。
 * 読めない URL は「そのほか」で、サイトの名前は URL のまま。
 */
export function noteCardShape(url: string): NoteCardShape {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: "other", site: url, url };
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const segments = parsed.pathname.split("/").filter((part) => part !== "");
  if (X_HOSTS.has(host)) {
    const first = segments[0];
    const handle = first && !X_RESERVED.has(first.toLowerCase()) ? first : undefined;
    return { kind: "x", site: "x.com", url, ...(handle ? { handle } : {}) };
  }
  if (YOUTUBE_HOSTS.has(host)) return { kind: "youtube", site: "YouTube", url };
  // note の記事は /<人>/n/<記事> の形。それ以外の note のページ（人の頁など）はそのほか
  if (NOTE_HOSTS.has(host) && segments.length >= 3 && segments[1] === "n") {
    return { kind: "note", site: "note", url };
  }
  return { kind: "other", site: host || url, url };
}

/** カードの絵の所に置く印（絵を取っていないとき） */
export const NOTE_CARD_MARKS: Record<NoteCardKind, string> = {
  x: "𝕏",
  youtube: "▶",
  note: "n",
  other: "↗",
};

/** 取っていないときのカードの題（URL の形から言えることだけ） */
const NOTE_CARD_TITLES: Record<NoteCardKind, string> = {
  x: "X の投稿",
  youtube: "動画の埋め込み",
  note: "note の記事",
  other: "リンクのカード",
};

/** カードに出す字。［貼り付け後］と書く面が同じものを使う */
export interface NoteCardFace {
  kind: NoteCardKind;
  /** サイトの名前（X は投稿の主を添える） */
  site: string;
  /** 取ってきた題名。無ければ URL の形から言える題 */
  title: string;
}

/** カードに出す字を決める。**どれもただの字**で、HTML としても CSS としても無害にしてはいない */
export function noteCardFace(url: string, info: NoteCardInfo | undefined): NoteCardFace {
  const shape = noteCardShape(url);
  return {
    kind: shape.kind,
    site: shape.kind === "x" && shape.handle ? `@${shape.handle} ・ ${shape.site}` : shape.site,
    title: info?.title ?? NOTE_CARD_TITLES[shape.kind],
  };
}

/* ── 本文の画像の道 ───────────────────────────── */

/** 表示してよい画像の拡張子（note へアップロードできる形に寄せる） */
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg"]);
/** 仕組みの名前（2文字以上。`C:` のドライブ文字と見分ける） */
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;

/**
 * `![説明](道)` の道を、表示する画像のファイルの場所へ解く。表示しないなら undefined。
 *
 * **作品フォルダーの中の画像だけ**（作者の決定 2026-12-06）。外のファイルを画面へ
 * 出せるようにすると、原稿に書いた道ひとつで手元のどのファイルでも開けてしまう。
 * http・data・file などの仕組みが付いたものは、今までどおり枠だけにする
 * （画面から外へ問い合わせない）。
 *
 * - 道は原稿のある場所から相対で解く（Markdown のふつうの読み方）
 * - `%E7%8C%AB` のような符号は解く。`"題"` が付いていれば外す
 *
 * @param documentPath 原稿のファイルの場所
 * @param workFolder 作品フォルダー。分からなければ undefined（何も表示しない）
 */
export function resolveNoteImagePath(
  documentPath: string,
  src: string,
  workFolder: string | undefined
): string | undefined {
  if (!workFolder) return undefined;
  let target = src.trim();
  // ![説明](道 "題") の題を外す
  const titled = /^(.*?)\s+(?:"[^"]*"|'[^']*')$/.exec(target);
  if (titled) target = titled[1];
  // <道> の形（空白を含む道の書き方）
  if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
  if (!target || SCHEME.test(target) || target.startsWith("//")) return undefined;
  try {
    target = decodeURIComponent(target);
  } catch {
    // 解けない % はそのまま（ファイル名に % があることもある）
  }
  if (!IMAGE_EXTENSIONS.has(path.extname(target).toLowerCase())) return undefined;
  const resolved = path.isAbsolute(target)
    ? path.normalize(target)
    : path.join(path.dirname(documentPath), target);
  return path.isPathInside(workFolder, resolved) ? resolved : undefined;
}

/* ── 上の列のボタン（記法を入れる） ─────────────────── */

/**
 * 上の列のボタン。note の編集画面の書き方（大見出し・小見出し・太字・引用・
 * 区切り線・箇条書き・番号つき・リンク・取り消し線・コード・目次）に合わせる
 */
export type NoteFormatAction =
  | "heading2"
  | "heading3"
  | "bold"
  | "strike"
  | "quote"
  | "bullet"
  | "numbered"
  | "rule"
  | "link"
  | "code"
  | "toc";

export const NOTE_FORMAT_ACTIONS: readonly NoteFormatAction[] = [
  "heading2",
  "heading3",
  "bold",
  "strike",
  "quote",
  "bullet",
  "numbered",
  "rule",
  "link",
  "code",
  "toc",
];

/**
 * キーからだけ頼める書式（`core/noteKeys.ts`。作者の頼み 2026-12-20）。**上の列の並びとは分けて持つ**
 * ——`NOTE_FORMAT_ACTIONS` はボタンの並びも決めているので、混ぜるとボタンが増える。
 * 見出しを外すのは、ボタンなら同じ段をもう一度押せば済む
 */
export type NoteFormatKeyOnlyAction = "headingOff";

export const NOTE_FORMAT_KEY_ONLY_ACTIONS: readonly NoteFormatKeyOnlyAction[] = ["headingOff"];

/** ボタンかキーで頼める書式 */
export type NoteFormatRequest = NoteFormatAction | NoteFormatKeyOnlyAction;

/** 画面から届いた値が、頼める書式の名前か */
export function isNoteFormatRequest(value: unknown): value is NoteFormatRequest {
  return [...NOTE_FORMAT_ACTIONS, ...NOTE_FORMAT_KEY_ONLY_ACTIONS].some((action) => action === value);
}

export interface NoteFormatResult {
  text: string;
  /** 押したあとの選択（本文の中の位置）。start === end ならカーソルだけ */
  start: number;
  end: number;
  /**
   * 太字・取り消し線から抜けたときだけ付く、抜ける前のカーソルの位置（`start` は閉じの記号の後ろ）。
   * 画面は、次に打った字が記号の手前へ入ったときに後ろへ移すのに使う（`noteLines.ts` の `noteLeftFix`）
   */
  leftFrom?: number;
}

/**
 * カーソルのある行の、太字（nb）・取り消し線（ns）の対（本文の中の位置）。**書く面が隠しているものだけ**で、
 * 見分けは書く面の決まり（`noteLines.ts` の `notePairsAt`）が持つ。画面が頼みに添える
 * ——拡張機能の側で決まりの関数を作らない（`editorRules.ts` の「正は文字列のほう」）
 */
export interface NoteFormatPair {
  start: number;
  end: number;
  /** 開き・閉じの記号の字数 */
  open: number;
  close: number;
  kind: "nb" | "ns";
}

const PAIR_MARKS: Record<NoteFormatPair["kind"], string> = { nb: "**", ns: "~~" };

/** 画面から届いた対が、本文の字と合っているか（合わないものは使わない） */
export function isNoteFormatPair(value: unknown, text: string): value is NoteFormatPair {
  if (typeof value !== "object" || value === null) return false;
  const pair = value as Record<string, unknown>;
  if (pair.kind !== "nb" && pair.kind !== "ns") return false;
  const { start, end, open, close } = pair;
  if (typeof start !== "number" || typeof end !== "number") return false;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length) return false;
  const mark = PAIR_MARKS[pair.kind];
  return (
    open === mark.length &&
    close === mark.length &&
    end - start > mark.length * 2 &&
    text.startsWith(mark, start) &&
    text.slice(end - mark.length, end) === mark
  );
}

/** 目次の目印として入れる行（`[TOC]` も受けるが、入れるのは日本語の形） */
export const NOTE_TOC_MARKER = "[目次]";

const HEADING_PREFIX = /^#{1,6}\s+/;
const QUOTE_PREFIX = /^\s*>\s?/;
/** 項目の印。字下げした項目（子）の印も読む（読まないと、押すたびに「- 」が重なる） */
const BULLET_PREFIX = /^\s*[-*+]\s+/;
const NUMBER_PREFIX = /^\s*\d+[.)]\s+/;

/**
 * ボタンかキーを押したときの本文。**字を書き換えるのは押した行・選んだ所だけ**で、
 * ほかの字は1字も変えない（ルビ・傍点・メモの行もそのまま）。
 *
 * 同じボタンをもう一度押すと外れる（note の編集画面の切り替えと同じ）。
 *
 * @param start 選択の頭（本文の中の位置。LF 区切り）
 * @param end 選択の終わり。start と同じならカーソルだけ
 * @param pairs カーソルのある行の対（選ばずに太字・取り消し線を押したときだけ使う。`toggleAtCaret`）
 */
export function applyNoteFormat(
  text: string,
  start: number,
  end: number,
  action: NoteFormatRequest,
  pairs: readonly NoteFormatPair[] = []
): NoteFormatResult {
  const from = clampIndex(Math.min(start, end), text);
  const to = clampIndex(Math.max(start, end), text);
  if (noteFormatRefusal(text, from, to, action) !== undefined) return { text, start: from, end: to };
  switch (action) {
    case "heading2":
      return headingLines(text, from, to, "## ");
    case "heading3":
      return headingLines(text, from, to, "### ");
    case "headingOff":
      // どの段の見出しも外す。見出しでない行はそのまま（押しても何も変わらない）
      return replaceLines(text, from, to, (lines) => lines.map((line) => line.replace(HEADING_PREFIX, "")));
    case "quote":
      return prefixLines(text, from, to, QUOTE_PREFIX, () => "> ", otherMarks(text, from, to, [HEADING_PREFIX, BULLET_PREFIX]));
    case "bullet":
      return listLines(text, from, to, BULLET_PREFIX, () => "- ");
    case "numbered":
      return listLines(text, from, to, NUMBER_PREFIX, (index) => `${index + 1}. `);
    case "bold":
      return (from === to && toggleAtCaret(text, from, "nb", pairs)) || wrapSelection(text, from, to, "**");
    case "strike":
      return (from === to && toggleAtCaret(text, from, "ns", pairs)) || wrapSelection(text, from, to, "~~");
    case "link": {
      // 2行以上は `noteFormatRefusal` が断っている
      const span = inlineSpans(text, from, to)[0] ?? { start: from, end: from };
      const label = text.slice(span.start, span.end);
      const head = `[${label}](`;
      const target = "https://";
      const next = text.slice(0, span.start) + head + target + ")" + text.slice(span.end);
      // 字を選んでいれば飛び先の所を選び、選んでいなければ字を入れる所へ
      if (label === "") return { text: next, start: from + 1, end: from + 1 };
      const at = span.start + head.length;
      return { text: next, start: at, end: at + target.length };
    }
    case "code":
      return codeFence(text, from, to);
    case "rule":
      return standaloneLine(text, from, "---");
    case "toc":
      return standaloneLine(text, from, NOTE_TOC_MARKER);
  }
}

/** 選んだ字を囲む書式 */
const INLINE_ACTIONS: readonly NoteFormatRequest[] = ["link", "bold", "strike"];
/** 画像の行にも使える書式（行を足す・囲むだけで、画像の行の字は変えない） */
const IMAGE_SAFE_ACTIONS: readonly NoteFormatRequest[] = ["code", "rule", "toc", "headingOff"];

/**
 * 付けられない書式なら、画面に出す理由（画像の行と、2行以上を選んだリンク）。付けられるなら undefined。
 *
 * 画像だけの行に字を足すと、画像の行でなくなって絵が記法の字に戻る（作者の実機 2026-12-30）。
 * 字を囲む書式は画像の行に少しでもかかれば断り、行の書式は、選んだ所が画像の行だけのときに断る
 * （字の行も選んでいれば、そちらにだけ付ける。`isUnformattedLine`）
 */
export function noteFormatRefusal(
  text: string,
  start: number,
  end: number,
  action: NoteFormatRequest
): string | undefined {
  if (IMAGE_SAFE_ACTIONS.includes(action)) return undefined;
  const from = clampIndex(Math.min(start, end), text);
  const to = clampIndex(Math.max(start, end), text);
  const { head, tail } = lineSpan(text, from, to);
  const lines = text.slice(head, tail).split("\n");
  if (!lines.some(isImageLine)) {
    return action === "link" && inlineSpans(text, from, to).length > 1 ? "リンクは、1行の中の文字だけに付けられます" : undefined;
  }
  const inline = INLINE_ACTIONS.includes(action);
  if (!inline && !lines.every(isUnformattedLine)) return undefined;
  if (action === "link") return "画像にはリンクを付けられません";
  return inline ? "画像の行には書式を付けられません。文字だけを選んでください" : "画像の行には書式を付けられません";
}

/** 行の書式を付けない行（空の行と、画像だけの行） */
function isUnformattedLine(line: string): boolean {
  return line.trim() === "" || isImageLine(line);
}

function clampIndex(value: number, text: string): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(text.length, Math.trunc(value)));
}

/** 選んだ範囲にかかる行（頭の位置と終わりの位置） */
function lineSpan(text: string, from: number, to: number): { head: number; tail: number } {
  // 先頭（0）では探さない：負の位置で探すと、1行目が空行のとき位置0の改行に当たって2行目を指す
  const head = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
  // 選択が次の行の頭で終わっているときは、その行を含めない（行を選んだときのふつうの形）
  const last = to > from && text[to - 1] === "\n" ? to - 1 : to;
  let tail = text.indexOf("\n", last);
  if (tail < 0) tail = text.length;
  return { head, tail };
}

/** 行の書き換えのあと、元の選択を同じ字の所へ寄せる */
function shiftSelection(
  oldLines: readonly string[],
  newLines: readonly string[],
  head: number,
  from: number,
  to: number
): { start: number; end: number } {
  const map = (offset: number): number => {
    let oldAt = head;
    let newAt = head;
    for (let i = 0; i < oldLines.length; i++) {
      const oldLine = oldLines[i];
      const newLine = newLines[i];
      if (offset <= oldAt + oldLine.length) {
        const inLine = offset - oldAt;
        const delta = newLine.length - oldLine.length;
        return newAt + Math.max(0, inLine + delta);
      }
      oldAt += oldLine.length + 1;
      newAt += newLine.length + 1;
    }
    return newAt;
  };
  return { start: map(from), end: map(to) };
}

function replaceLines(
  text: string,
  from: number,
  to: number,
  transform: (lines: string[]) => string[],
  span = lineSpan(text, from, to)
): NoteFormatResult {
  const { head, tail } = span;
  const oldLines = text.slice(head, tail).split("\n");
  const newLines = transform(oldLines);
  const next = text.slice(0, head) + newLines.join("\n") + text.slice(tail);
  return { text: next, ...shiftSelection(oldLines, newLines, head, from, to) };
}

/**
 * 別の書式の行で押したときに、前の印を外す。**行の書式は1行に1つ**で、重ねると前の印が字として見える
 * （「## > 字」の「>」。2027-01-02）。外すのは頭の印1つだけで、その後ろの記号は前から字として見えていたので残す。
 * コードの囲みとメモの行の記号は字なので外さない。番号は見えている字なので、呼ぶ側が外すかを決める
 */
function otherMarks(
  text: string,
  from: number,
  to: number,
  patterns: readonly RegExp[]
): (line: string, index: number) => string {
  const first = text.slice(0, lineSpan(text, from, to).head).split("\n").length - 1;
  const literal = literalRows(text.split("\n"));
  return (line, index) => {
    const mark = literal.has(first + index) ? undefined : patterns.find((pattern) => pattern.test(line));
    return mark ? line.replace(mark, "") : line;
  };
}

/** 記号を書式と読まない行（コードの囲みとその中・メモ） */
function literalRows(lines: readonly string[]): Set<number> {
  const found = new Set<number>();
  const memo = memoLineMask(lines);
  let fence: string | undefined;
  lines.forEach((line, row) => {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== undefined || mark !== undefined || memo[row]) found.add(row);
    if (fence === undefined) fence = mark;
    else if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length) fence = undefined;
  });
  return found;
}

function headingLines(text: string, from: number, to: number, prefix: string): NoteFormatResult {
  const unmark = otherMarks(text, from, to, [QUOTE_PREFIX, BULLET_PREFIX]);
  return replaceLines(text, from, to, (lines) => {
    // 全部の行が同じ段なら外す。そうでなければ、その段へそろえる
    const same = lines.every((line) => isImageLine(line) || line.startsWith(prefix) && !line.startsWith(prefix + "#"));
    return lines.map((line, k) => {
      const bare = line.replace(HEADING_PREFIX, "");
      if (same) return bare;
      if (isUnformattedLine(line)) return line;
      return prefix + (HEADING_PREFIX.test(line) ? bare : unmark(line, k));
    });
  });
}

function prefixLines(
  text: string,
  from: number,
  to: number,
  pattern: RegExp,
  prefix: (index: number) => string,
  unmark: (line: string, index: number) => string = (line) => line
): NoteFormatResult {
  return replaceLines(text, from, to, (lines) => {
    const filled = lines.filter((line) => !isUnformattedLine(line));
    const all = filled.length > 0 && filled.every((line) => pattern.test(line));
    let count = 0;
    return lines.map((line, k) => {
      if (all) return line.replace(pattern, "");
      // 空の行には付けない（引用や箇条書きの行が、空の行で切れるのは note と同じ）
      if (isUnformattedLine(line) && lines.length > 1) return line;
      const bare = pattern.test(line) ? line.replace(pattern, "") : unmark(line, k);
      return prefix(count++) + bare;
    });
  });
}

const LIST_ITEM = new RegExp(`${NOTE_LINE_PATTERNS.bullet}|${NOTE_LINE_PATTERNS.numbered}`);
const FENCE = new RegExp(NOTE_LINE_PATTERNS.fence);
const CONT_INDENT = /^ {2,}/;

/**
 * 項目の続きの行（箇条書き・番号つきの項目の中の改行）→ その項目の行。書く面の見分け
 * （`noteLines.ts` の `noteLineInfos` の cont）と同じ：項目か続きのすぐ後ろの、半角の空白2つ以上で
 * 始まる行。コードの囲みの中とメモの行は続きではない
 */
function itemContinuations(lines: readonly string[]): Map<number, number> {
  const found = new Map<number, number>();
  const memo = memoLineMask(lines);
  let fence: string | undefined;
  let item = -1;
  lines.forEach((line, row) => {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length) fence = undefined;
      return;
    }
    if (mark !== undefined) fence = mark;
    if (mark !== undefined || memo[row]) item = -1;
    else if (LIST_ITEM.test(line)) item = row;
    else if (item >= 0 && CONT_INDENT.test(line)) found.set(row, item);
    else item = -1;
  });
  return found;
}

/**
 * 箇条書き・番号つきの印を付ける・外す。**項目の続きの行は、項目と一緒に扱う**（2026-12-26）：
 * 外すときは続きの行の空白も外し（残すと、隠れていた空白が字として見える）、付けるときは
 * 続きの行に印を足さない。項目が選んだ範囲の外にある続きの行は、ふつうの行として扱う
 */
function listLines(
  text: string,
  from: number,
  to: number,
  pattern: RegExp,
  prefix: (index: number) => string
): NoteFormatResult {
  const { head, tail } = lineSpan(text, from, to);
  const all = text.split("\n");
  const conts = itemContinuations(all);
  const first = text.slice(0, head).split("\n").length - 1;
  let last = first + text.slice(head, tail).split("\n").length - 1;
  const isCont = (row: number): boolean => (conts.get(row) ?? -1) >= first;
  const own = all.slice(first, last + 1).filter((_, k) => !isCont(first + k));
  if (own.length === 0) return prefixLines(text, from, to, pattern, prefix);
  const filled = own.filter((line) => !isUnformattedLine(line));
  const off = filled.length > 0 && filled.every((line) => pattern.test(line));
  let end = tail;
  // 最後の項目の続きは、選んだ範囲の下にあっても一緒に外す
  while (off && isCont(last + 1)) {
    last++;
    end += 1 + all[last].length;
  }
  const unmark = otherMarks(text, from, to, [HEADING_PREFIX, QUOTE_PREFIX]);
  // 番号は段ごとに振る（段の無い行だけなら、上から続けて1つずつ増える）
  const widths: number[] = [];
  const counts: number[] = [];
  return replaceLines(
    text,
    from,
    to,
    (lines) =>
      lines.map((line, k) => {
        if (isCont(first + k)) {
          const bare = line.replace(CONT_INDENT, "");
          // 空白を外すと見出しと読まれる行は、空白を残す（字が書式に化けない）
          return off && !HEADING_PREFIX.test(bare) ? bare : line;
        }
        if (off) return line.replace(pattern, "");
        // 空の行には付けない（引用や箇条書きの行が、空の行で切れるのは note と同じ）
        if (isUnformattedLine(line) && lines.length > 1) return line;
        // もう一方の印が付いた項目は、印を付け替える（足すと「1. - 字」になる）
        const mark = pattern.test(line) ? pattern : pattern === BULLET_PREFIX ? NUMBER_PREFIX : BULLET_PREFIX;
        const indent = mark.test(line) ? (/^\s*/.exec(line)?.[0] ?? "") : "";
        const depth = noteListStep(widths, noteIndentWidth(indent));
        counts.length = Math.min(counts.length, depth + 1);
        counts[depth] = (counts[depth] ?? 0) + 1;
        return indent + prefix(counts[depth] - 1) + (mark.test(line) ? line.replace(mark, "") : unmark(line, k));
      }),
    { head, tail: end }
  );
}

/**
 * 選ばずに太字・取り消し線を押したとき（作者の頼み 2026-12-20。Ctrl+B → 打つ → もう一度 Ctrl+B で
 * 抜ける、が note のふつうの使い方）。当てはまらなければ undefined（今までどおり、間にカーソルの対を
 * 入れる。対の途中で押すと対が2つに割れ、間に打った字だけ書式が外れる）
 *
 * - 対の中身の尻 → 本文は変えず、閉じの記号の後ろへ抜ける。入れ子の内側の閉じの記号はまたぐ
 * - 閉じの記号のすぐ後ろ → 中身の尻へ戻る。新しい対を作ると `**太字****次**` になり、`****` は
 *   対と読めないので記号が字として見える
 * - 中身の無い対の中 → 記号を両方外す（押し直しで取り消し）。外側にも同じ記号が続く形は触らない
 */
function toggleAtCaret(
  text: string,
  at: number,
  kind: NoteFormatPair["kind"],
  pairs: readonly NoteFormatPair[]
): NoteFormatResult | undefined {
  for (const pair of pairs) {
    if (pair.kind !== kind) continue;
    const tail = pair.end - pair.close;
    if (at === pair.end) return { text, start: tail, end: tail };
    if (at < pair.start + pair.open || at > tail) continue;
    // 中身の尻か：カーソルから閉じの記号までが、内側の対の閉じの記号だけ
    let k = at;
    while (k < tail) {
      const inner = pairs.find((other) => other.end - other.close === k && other.end <= tail);
      if (!inner) break;
      k = inner.end;
    }
    if (k === tail) return { text, start: pair.end, end: pair.end, leftFrom: at };
  }
  const mark = PAIR_MARKS[kind];
  const head = at - mark.length;
  const tail = at + mark.length;
  const emptied =
    head >= 0 &&
    text.slice(head, at) === mark &&
    text.slice(at, tail) === mark &&
    text[head - 1] !== mark[0] &&
    text[tail] !== mark[0];
  return emptied ? { text: text.slice(0, head) + text.slice(tail), start: head, end: head } : undefined;
}

/**
 * 選んだ字を、文の中の書式を付ける区切りに分ける（1行に1つ）。太字・取り消し線・リンクは1行の中で閉じないと書式と
 * 読まれず、記号が字として見える。行の終わりの改行ごと選ぶ（3回押し・Shift+↓）と、次の行までまたがっていた
 * （2027-01-02）。行の頭の印と、端の空白・空の行は入れない
 */
function inlineSpans(text: string, from: number, to: number): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  const lines = text.split("\n");
  const literal = literalRows(lines);
  let head = 0;
  for (const [row, line] of lines.entries()) {
    if (head > to) break;
    const mark = literal.has(row) ? undefined : LINE_MARKS.map((pattern) => pattern.exec(line)?.[0].length).find((length) => length !== undefined);
    const start = Math.max(from, head + (mark ?? 0));
    const picked = text.slice(start, Math.min(to, head + line.length));
    if (start < to && picked.trim() !== "") {
      const at = start + picked.length - picked.trimStart().length;
      spans.push({ start: at, end: at + picked.trim().length });
    }
    head += line.length + 1;
  }
  return spans;
}

const LINE_MARKS = [HEADING_PREFIX, QUOTE_PREFIX, BULLET_PREFIX, NUMBER_PREFIX];

function wrapSelection(text: string, from: number, to: number, mark: string): NoteFormatResult {
  const spans = from === to ? [{ start: from, end: to }] : inlineSpans(text, from, to);
  if (spans.length === 0) return { text, start: from, end: to };
  const size = mark.length;
  // 囲みの中身。記号ごと選んでも、中身だけを選んでも、片方の記号だけが入っていても同じに読む
  const bodies = spans.map(({ start, end }) => {
    const inner = text.slice(start, end);
    const head = inner.startsWith(mark) ? start + size : start;
    const tail = inner.endsWith(mark) ? end - size : end;
    const wrapped = head < tail && text.slice(Math.max(0, head - size), head) === mark && text.slice(tail, tail + size) === mark;
    return wrapped ? { start: head, end: tail, wrapped } : { start, end, wrapped };
  });
  // 全部に付いていれば外す。混ざっていれば、付いていない所にだけ付ける
  const off = bodies.every((body) => body.wrapped);
  let next = "";
  let at = 0;
  let first: number | undefined;
  let last = 0;
  for (const { start, end, wrapped } of bodies) {
    const outer = wrapped && off ? size : 0;
    const add = wrapped ? "" : mark;
    next += text.slice(at, start - outer) + add;
    first ??= next.length;
    next += text.slice(start, end);
    last = next.length;
    next += add;
    at = end + outer;
  }
  return { text: next + text.slice(at), start: first ?? from, end: last };
}

function codeFence(text: string, from: number, to: number): NoteFormatResult {
  const { head, tail } = lineSpan(text, from, to);
  const body = text.slice(head, tail);
  const next = text.slice(0, head) + "```\n" + body + "\n```" + text.slice(tail);
  // 空の行で押したときは、囲みの中へカーソルを置く
  const caret = head + 4 + (body === "" ? 0 : to - head);
  return { text: next, start: body === "" ? caret : from + 4, end: body === "" ? caret : to + 4 };
}

/**
 * 1行だけで意味を持つ記法（区切り線・目次の目印）を入れる。
 *
 * 空の行ならその行へ、字のある行なら下へ空行を挟んで入れる——字の行のすぐ下の
 * `---` は、Markdown では見出しの印（字の行を見出しにする）と読まれる
 */
function standaloneLine(text: string, at: number, line: string): NoteFormatResult {
  const head = text.lastIndexOf("\n", at - 1) + 1;
  let tail = text.indexOf("\n", at);
  if (tail < 0) tail = text.length;
  const current = text.slice(head, tail);
  if (current.trim() === "") {
    const next = text.slice(0, head) + line + text.slice(tail);
    const caret = head + line.length;
    return { text: next, start: caret, end: caret };
  }
  const rest = text.slice(tail);
  // 後ろに行が続くなら空行を挟む。末尾なら次に書く行を空けておく
  const insert = "\n\n" + line + "\n";
  const next = text.slice(0, tail) + insert + rest;
  const caret = tail + insert.length;
  return { text: next, start: caret, end: caret };
}
