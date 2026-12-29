/**
 * 文字の幅の見積もり（画素）。
 *
 * 図の置き方は画面の外で決めるので、実際の幅を測れない。和文は1字がほぼ文字の大きさの正方形、
 * 半角の英数字はその6割として数える。少し広めに見積もっておけば、実際の幅で重なることはない。
 */
export function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const half = code < 0x80 || (code >= 0xff61 && code <= 0xff9f);
    width += half ? fontSize * 0.6 : fontSize;
  }
  return width;
}
