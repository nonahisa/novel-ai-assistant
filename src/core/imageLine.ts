/**
 * 画像だけの行（`![説明](道)`。在り処に空白があっても読む）。
 *
 * note の面の見分け（`noteLines.ts`）と、AI へ渡す本文から外す所（`sceneMemo.ts` の `blankMemoLines`）が
 * 同じ決まりを使う。`noteLines.ts` に置いたままだと、`sceneMemo.ts` と輪になって読み込む
 */
export const IMAGE_LINE_PATTERN = String.raw`^\s*!\[([^\]\n]*)\]\(([^)\n]*)\)\s*$`;

const IMAGE_LINE = new RegExp(IMAGE_LINE_PATTERN);

/** その行（改行を含まない）が、画像だけの行か */
export function isImageLine(line: string): boolean {
  return IMAGE_LINE.test(line);
}

/**
 * 画像だけの行を空行にする（行数と改行コードは変えない。メモの行はそのまま）。
 *
 * 字数を数える所と、メモの行も渡している所（相談の抜粋）で使う。AI へ渡す本文は、メモも一緒に外す
 * `blankMemoLines` を通す
 */
export function blankImageLines(text: string): string {
  if (!text.includes("](")) return text;
  return text
    .split(/(\r\n|\r|\n)/)
    .map((part, index) => (index % 2 === 0 && isImageLine(part) ? "" : part))
    .join("");
}
