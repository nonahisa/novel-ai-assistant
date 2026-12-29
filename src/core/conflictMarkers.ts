/**
 * git の競合の印を見分ける、ただ1つの部品（設計書5.5.18 ①）。保存・同期・送信・AI処理・MCP が、全部ここを使う。
 * 同じ形の写しが4か所にあり、片方だけ直すと、別の道から印ごと送られた（2026-12-25）。ほかの部品を読み込まない。
 *
 * **印は7文字とは限らない。** 名前の変更が絡むと8文字以上になり（札は「版:道」）、`.gitattributes` の
 * `conflict-marker-size` でも変わる（札は「HEAD」だけ）。
 *
 * 8文字以上は、札が git の書く形のときだけ印とみなす。記号だけの線は、作者が場面の区切りに書く。「=======」は
 * 7文字ちょうどだけを見る。git の印には「<」がいつも在るので、長い「=」を見なくても見つかる。
 */

/** 始まりの札。いつも手元の側の決まった名前で、名前の変更が絡むと「:道」が続く */
const LONG_START = "<{8,} (?:HEAD|Updated upstream|ours)(?::.*)?\\r?$";
/** 終わりの札は相手しだい（記録の番号・ブランチの名前）なので、「:道」が拡張子で終わるところまで見る */
const LONG_END = ">{8,} (?:[\\w./+-]+(?: \\(.*\\))?|Stashed changes):.*\\.\\w+\\r?$";

const START_LINE = new RegExp(`^(?:<{7}(?:\\s|$)|${LONG_START})`);
const ENDS = new RegExp(`^(?:[<>]{7}(?:\\s|$)|${LONG_START}|${LONG_END})`, "m");
const ANY = new RegExp(`^(?:[<=>]{7}(?:\\s|$)|${LONG_START}|${LONG_END})`, "m");
const LONG = new RegExp(`^(?:${LONG_START}|${LONG_END})`, "m");

/** 印が残っているか（7文字の「=======」だけの行も数える）。止める側の見張りはこれ */
export function hasConflictMarkers(text: string): boolean {
  return ANY.test(text);
}

/**
 * 印の素になる記号（<・=・>）の7つ並びが、中身のどこかにあるか。**無ければ印は無い**ので、字に直して調べなくてよい
 * （大きい画像や本を字に直すと、100MB で4秒かかる）。在っても印とは限らない。
 *
 * この3つの記号は、UTF-8 でも Shift_JIS でも、ほかの字の一部には現れない
 */
export function mayHaveConflictMarkers(bytes: Uint8Array): boolean {
  let run = 0;
  for (let at = 0; at < bytes.length; at++) {
    const byte = bytes[at];
    // 上の式（`ANY`）は記号の混ざった並びも印と読むので、同じ字が続くかは見ない
    run = byte >= 0x3c && byte <= 0x3e ? run + 1 : 0;
    if (run === 7) return true;
  }
  return false;
}

/** 始まりか終わりの印の行があるか（「=======」は作者の飾りのことがあるので見ない） */
export function hasMarkerLines(text: string): boolean {
  return ENDS.test(text);
}

/** 7文字より長い印があるか */
export function hasLongMarkerLines(text: string): boolean {
  return LONG.test(text);
}

/** その行が始まりの印なら、印の長さと札 */
export function readStartMarker(line: string): { size: number; label: string } | undefined {
  if (!START_LINE.test(line)) return undefined;
  const size = /^<*/.exec(line)?.[0].length ?? 7;
  return { size, label: line.slice(size).trim() };
}

/** git に探させるときの式（拡張正規表現）。**広めに拾うだけ**なので、当たったファイルは上の関数で確かめる */
export const GIT_START_PATTERN = "^<<<<<<<+ ";
export const GIT_END_PATTERN = "^>>>>>>>+ ";
