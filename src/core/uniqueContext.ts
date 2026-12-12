import { detectionLineOf, type TargetInOriginal } from "../models/targetOffset";

/**
 * 提案パネルへ渡す「その1か所だけを指せる文脈」を作る。
 *
 * **もとは `features/checkNotation.ts` にあった。** 名前の付け替え（設計書
 * 6.37.3）も同じ文脈を要るが、あちらは `vscode` を読み込む機能層なので、
 * 純粋関数しか置かない `core` から呼べない。写しを作ると、どちらか片方だけ
 * 直したときに提案の適用が静かにずれるので、こちらへ移した。
 * `checkNotation.ts` は互換のためここを再輸出している。
 */

/**
 * その出現箇所だけを指せる前後の文脈を作る。
 *
 * 適用処理（`proposalPanel.ts`）は行の中から `original` を `indexOf` で
 * 探すため、**同じ行に同じ語が2回出ると、2件目が1件目の位置に化ける。**
 * そこで「先頭からの検索で確かにこの位置に当たる」ところまで前後を
 * 広げてから渡す。「よい。よい。」の2件目なら「。よい」まで広げれば足りる。
 *
 * **これだけでは「窓の中のどの語か」は決まらない**（「よい、よい、よい」の3件目の窓は
 * 「、よい、よい」）。当てる指摘を組むときは `uniqueTargetOf` を使う。
 */
export function buildUniqueContext(
  lineText: string,
  column: number,
  length: number
): string {
  return uniqueWindowOf(lineText, column, length).text;
}

/**
 * その出現箇所だけを指す、指摘の `original`・`target`（と、要るときだけ `targetOffset`）。
 *
 * 窓の中で最初に出る語が狙いの語なら、窓は `buildUniqueContext` のまま（欄も付けない）——
 * 指摘の番号（`findingId`）が原文から作られるので、変えると前の記録が効かなくなる。
 *
 * 窓が手前の同じ語を含むときだけ、原文を**行ぜんたい**にして位置の欄を付ける
 * （理由は `models/targetOffset.ts`）。窓のままの指摘も、同じ語が行に2つ以上あれば、検知したときの
 * 行（`lineAtDetection`）を添える——手で直されたあとの行で、次の語へ当てないため。
 *
 * @param radius 先に試す窓の半径。前後を決まった幅で見せたい検知（仮名の入れ替わり）が渡す。
 *   その窓で狙いの語に当たるなら、そのまま使う
 * @param suggestion 直したあとの形。当てる指摘を組む検知は必ず渡す（`detectionLineOf`）
 */
export function uniqueTargetOf(
  lineText: string,
  column: number,
  length: number,
  radius?: number,
  suggestion?: string
): TargetInOriginal {
  const target = lineText.slice(column, column + length);
  if (radius !== undefined) {
    const start = Math.max(0, column - radius);
    const original = lineText.slice(start, column + length + radius);
    if (lineText.indexOf(original) === start && original.indexOf(target) === column - start) {
      return { original, target, ...detectionLineOf(lineText, column, target, suggestion) };
    }
  }
  const window = uniqueWindowOf(lineText, column, length);
  if (window.text.indexOf(target) === column - window.start) {
    return {
      original: window.text,
      target,
      ...detectionLineOf(lineText, column, target, suggestion),
    };
  }
  return { original: lineText, target, targetOffset: column };
}

function uniqueWindowOf(
  lineText: string,
  column: number,
  length: number
): { text: string; start: number } {
  const MAX_PAD = 16;
  for (let pad = 0; pad <= MAX_PAD; pad++) {
    const start = Math.max(0, column - pad);
    const end = Math.min(lineText.length, column + length + pad);
    const window = lineText.slice(start, end);
    if (lineText.indexOf(window) === start) return { text: window, start };
    // これ以上広げられないなら打ち切る
    if (start === 0 && end === lineText.length) break;
  }
  return { text: lineText, start: 0 };
}
