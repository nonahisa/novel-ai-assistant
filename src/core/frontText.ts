/**
 * 原稿の画面から届いたカーソルの知らせが、**いま前にある本文**からのものかを決める
 * （設計書6.40.4・6.36）。
 *
 * 原稿の画面はカーソルを 200ms まとめて送るので、別の話のタブへ替えた直後に、裏へ回った
 * 面の知らせが遅れて届く。それを追うと、校正・メモパネルや右の単話プロットが前の話へ戻る
 * （2026-12-07、E2E memoPanelFollowEpisode）。知らせを受ける口は3つある（パネル・単話プロット・
 * ［次へ］［戻る］の起点）ので、決まりはここ1か所に置く。
 *
 * `vscode` には触れない（比べる表記は `pathText` の純粋な関数だけで作る）。
 */
import { pathKeyForComparison } from "./pathText";

/** 前に出ている原稿エディターの原稿（`features/manuscriptEditor.ts` の `frontManuscript`） */
export interface FrontManuscriptView {
  filePath: string;
  /** いま前に出ているか。前に無ければ、最後に前へ出ていた面の原稿が来る */
  active: boolean;
}

/**
 * カーソルの知らせの本文が、いま前にある本文か。
 *
 * - 原稿の画面が前（`active`）なら、その原稿と比べる
 * - 前に無い（焦点がパネルへ移った・文字の画面が前）なら、最後に前へ出た本文と比べる。
 *   `front` は前に無いとき**最後の原稿の面**を指すので、文字の画面で別の話を前に出した
 *   あとも裏の原稿を指してしまう。見張りが控えた本文（`lastFrontKey`）を先に見る
 * - 比べる相手が分からなければ追う（見張りの立つ前に捨て続けない）
 * - 合本の中で話をまたぐカーソルは、前の原稿そのものから来るので、ここを通る
 *
 * @param lastFrontKey 最後に前へ出た本文の、比べるための表記（`pathKeyForComparison`）
 */
export function isFromFrontText(
  filePath: string,
  front: FrontManuscriptView | undefined,
  lastFrontKey: string | undefined
): boolean {
  const reference = front?.active
    ? pathKeyForComparison(front.filePath)
    : (lastFrontKey ?? (front ? pathKeyForComparison(front.filePath) : undefined));
  if (reference === undefined) return true;
  return reference === pathKeyForComparison(filePath);
}

/**
 * 原稿の画面のカーソルの知らせを、「最後のカーソル」（［次へ］［戻る］の起点・メモを挿す所）
 * として覚えるか。
 *
 * **捨てるのは、前の本文の控えを、前でない本文の知らせで上書きしそうなときだけ。**
 * 前でない本文からの知らせを全部捨てると、逆の古さができる——画面は同じ行を送り直さない
 * （`lastCaretLine`）ので、捨てた行は作者がその話へ戻っても二度と届かず、戻ったときの
 * 起点が古い行になる。控えがまだ前でない本文（前に出た話が自分の知らせを送る前）なら、
 * 遅れて届いた行のほうが新しいので覚える。
 *
 * @param isFront 本文がいま前にあるか（`isFromFrontText` を見張りの控えで包んだもの）
 */
export function shouldRememberCaret(
  caretPath: string,
  lastCaretPath: string | undefined,
  isFront: (filePath: string) => boolean
): boolean {
  if (isFront(caretPath)) return true;
  return lastCaretPath === undefined || !isFront(lastCaretPath);
}
