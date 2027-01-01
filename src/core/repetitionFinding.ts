/**
 * 同語反復の指摘が挙げた語の重なりが、いまの本文から無くなったか（作者の知らせ 2027-01-01。設計書6.96.3）。
 *
 * 繰り返しは2か所の話なので、作者は引いた文ではなく、もう片方を直すことがある。引いた文は本文に残るので、
 * 原文の探し直しだけでは「直された」と分からない。
 *
 * **数えられないものは「残っている」と答える。** 検知した当時の本文で数えた35件のうち34件は、挙げた語か
 * その語幹が近くに2回以上あった。残る1件は違う言い回しを2つ挙げたもので、下の「引いた文にある語だけ」で外れる。
 */

/** 近くと見る段落の数（空行は数えない）。検知の検算（`proofreadValidation.ts` の `NEARBY_PARAGRAPHS`）と同じ */
const REACH = 2;
const CONTENT = /[\p{Script=Han}々\p{Script=Katakana}ー]/u;
/** かなだけの語は、語尾が替わっても残る頭の字数で数える（「がたがたした」と「がたがたする」） */
const KANA_STEM = 4;

/** 活用で替わる終わりのかなを落とす。数えられない短さなら undefined */
function stemOf(word: string): string | undefined {
  const chars = Array.from(word);
  let end = chars.length;
  while (end > 0 && !CONTENT.test(chars[end - 1] ?? "")) end--;
  if (end > 0) return chars.length >= 2 ? chars.slice(0, end).join("") : undefined;
  return chars.length >= KANA_STEM ? chars.slice(0, KANA_STEM).join("") : undefined;
}

/**
 * @param lines いまの本文の行
 * @param line 引いた文がある行（1始まり）
 * @param message 指摘の文（「同語反復：…」。提案パネルでは頭に「推敲：」が付く）
 */
export function isRepetitionGone(
  lines: readonly string[],
  line: number,
  original: string,
  message: string | undefined
): boolean {
  if (!message || !/^(?:推敲：)?同語反復：/u.test(message)) return false;
  const quoted = original.replace(/\s/gu, "");
  const words = Array.from(message.matchAll(/[「『]([^」』]+)[」』]/gu), (one) =>
    (one[1] ?? "").replace(/\s/gu, "").replace(/^[〜～…]+|[〜～…]+$/gu, "")
  );
  // 引いた文に無い語は、何と重なるのかを数えようがない
  if (words.length === 0 || words.some((word) => word === "" || !quoted.includes(word))) return false;
  const stems = words.map(stemOf);
  const near = [lines[line - 1] ?? "", ...paragraphsFrom(lines, line - 1, -1), ...paragraphsFrom(lines, line - 1, 1)]
    .join("\n")
    .replace(/[^\S\n]/gu, "");
  return stems.every((stem) => stem !== undefined && near.split(stem).length - 1 <= 1);
}

function paragraphsFrom(lines: readonly string[], from: number, step: 1 | -1): string[] {
  const found: string[] = [];
  for (let at = from + step; at >= 0 && at < lines.length && found.length < REACH; at += step) {
    const text = lines[at] ?? "";
    if (text.trim() !== "") found.push(text);
  }
  return found;
}
