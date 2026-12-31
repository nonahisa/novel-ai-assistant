/** ネオページは、漢字のあとの丸括弧にかなだけが入ると、丸括弧でもルビにする（設計書6.68.9） */

/**
 * 丸括弧ルビの親文字になる字。
 *
 * `core/ruby.ts` の縦線なしルビ（`SITE_BARE`）と同じ範囲にそろえる——
 * 「漢字の直後」の読み方を2か所で変えると、片方だけがルビと読む字が出る。
 */
export const PAREN_RUBY_BASE = "一-鿿々";
const KANJI = new RegExp(`[${PAREN_RUBY_BASE}]`);

/** 中身がこれだけなら、ネオページは丸括弧をルビと読む（ひらがな・カタカナ・長音・中黒。半角カナも） */
export const PAREN_RUBY_READING = "ぁ-ゖゝゞァ-ヺ・ーヽヾ･-ﾟ";
const KANA_ONLY = new RegExp(`^[${PAREN_RUBY_READING}]+$`);

/** すでに置いてある逃がし・明示のルビの始まり */
const BAR = /[|｜]/;

const CLOSER: Readonly<Record<string, string>> = { "（": "）", "(": ")" };

/**
 * 地の文の丸括弧がルビに化けないよう、直前に `|` を置く。
 *
 * 逃がすのは「漢字の直後の丸括弧で、中がかなだけ」のときだけ。それ以外の丸括弧に
 * `|` を置くと、ネオページがルビと読まない所に記号が残るおそれがあるので触らない。
 *
 * - `《…》` の中（ルビの読み・傍点）は飛ばす
 * - 親文字の並びの前に `|`・`｜` があるもの（`｜花子（はなこ）`）は、作者が丸括弧の
 *   ルビとして書いたものなので触らない
 * - 全角は `（…）`、半角は `(…)` の組だけを見る（混ざった組は確かめていないので触らない）
 *
 * ルビの記法は1行の中で閉じるので、行ごとに見る（閉じ忘れの `《` が次の行まで逃がしを止めない）。
 */
export function escapeNeopageParenRuby(text: string): string {
  return text
    .split("\n")
    .map((line) => escapeLine(line))
    .join("\n");
}

function escapeLine(line: string): string {
  const chars = Array.from(line);
  let depth = 0;
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === "《") depth++;
    else if (ch === "》") depth = Math.max(0, depth - 1);
    else if (depth === 0 && ch in CLOSER && needsEscape(chars, i)) out += "|";
    out += ch;
  }
  return out;
}

function needsEscape(chars: readonly string[], open: number): boolean {
  if (open === 0 || !KANJI.test(chars[open - 1])) return false;
  // 親文字の並びの頭まで戻り、その前に縦線があれば作者が書いたルビ
  let start = open - 1;
  while (start > 0 && KANJI.test(chars[start - 1])) start--;
  if (start > 0 && BAR.test(chars[start - 1])) return false;

  const closer = CLOSER[chars[open]];
  const close = chars.indexOf(closer, open + 1);
  if (close < 0) return false;
  return KANA_ONLY.test(chars.slice(open + 1, close).join(""));
}
