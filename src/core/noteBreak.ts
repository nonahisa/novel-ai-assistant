/**
 * 段落の中の改行（作者の頼み 2026-12-20「BRとPの改行の使い分けがなく」。設計書6.69「段落の中の改行」）。
 *
 * 原稿は「1行＝1段落」なので、段落を分けない改行は**行の中に `<br>` と書く**（行を増やさない）。
 * 読む形は `<br>`・`<br/>`・`<br />`（大文字も）。書いてある字は書き直さず、新しく入れるのは
 * `<br>` だけ。
 *
 * **形の定義はここだけ。** 書く面（`noteLines.ts`）・出す側（`noteMarkdown.ts`・`notePreview.ts`・
 * `noteEnvelope.ts`）・字数（`charCount.ts`）・読み上げ（`readAloud.ts`）がこれを読む。
 * 何も import しない（どこから読んでも循環しないように）。
 */

/** 新しく入れる形 */
export const NOTE_BREAK = "<br>";

/** 読む形（正規表現の文字列。使う側が "i" を付ける） */
export const NOTE_BREAK_PATTERN = String.raw`<br[ \t]*\/?>`;

/** 字に逃がしたあと（`escapeHtml` のあと）の形。HTML を組む側が、最後にこれだけを本物の改行へ戻す */
const ESCAPED_BREAK = /&lt;br[ \t]*\/?&gt;/gi;

/** 段落の中の改行が入っているか */
export function hasNoteBreak(text: string): boolean {
  return new RegExp(NOTE_BREAK_PATTERN, "i").test(text);
}

/** 段落の中の改行を、渡した字に置き換える */
export function replaceNoteBreaks(text: string, replacement: string): string {
  return text.replace(new RegExp(NOTE_BREAK_PATTERN, "gi"), () => replacement);
}

/**
 * 段落の中の改行が占める範囲（前から順に）。
 * @param text 1行でも全文でもよい
 */
export function noteBreakSpans(text: string): Array<{ start: number; end: number }> {
  return [...text.matchAll(new RegExp(NOTE_BREAK_PATTERN, "gi"))].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
}

/**
 * `escapeHtml` を通した字の中の改行だけを、本物の `<br>` にする。
 * **必ず逃がしたあとに当てる**——ほかの HTML（`<b>` など）は字のまま残る
 */
export function restoreNoteBreaks(escapedHtml: string): string {
  return escapedHtml.replace(ESCAPED_BREAK, NOTE_BREAK);
}
