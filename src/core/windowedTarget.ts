import { aimIsAmbiguous, targetOffsetIn, type TargetInOriginal } from "../models/targetOffset";
import { checkKanaSwaps } from "./kanaSwapCheck";
import { notationModeFor } from "./manuscriptRender";
import { misreadTargetOf } from "./readingMisread";
import { MISREAD_FINDING_LABEL } from "./readingMisreadLabel";
import type { AcceptedTypoIssue } from "./typoCheckValidation";
import { uniqueTargetOf } from "./uniqueContext";
import { checkWritingStyle } from "./writingStyleCheck";

/**
 * 1.17.1 までの記録のうち、どの語を指すか言い切れないものを見分ける（設計書6.8.9）。
 *
 * 1.17.1 までは、窓（`original`）が手前の同じ語を含んでいても位置を残さなかった。
 * 「よい、よい、よい」の3つめは「、よい、よい」とだけ記録され、当てると2つめが替わる。
 * その行は置き場に数日、台帳には決めるまで残る。
 *
 * ## 見分け方——いま検知し直したら、同じ記録ができるか
 *
 * 位置の欄の無い記録は「原文の中で最初に出る語」を指す。その語の所で窓を組み直し、記録と
 * 同じ原文になって欄も付かないなら、いまのコードが作る記録と同じものである——当ててよい。
 * ならないなら、別の語を指して作られた古い記録か、行が変わっている。どちらも当てない。
 *
 * **疑わしい形のときだけ組み直す**：原文に同じ語が2つ以上ある、または、原文と同じ字が行に
 * 2か所以上ある。ほとんどの指摘はここで終わる。
 */

/** コードが窓を組む指摘だけの話。AIの指摘は、AIの渡した原文のまま（`isAiFinding`） */
type WindowKind = "word" | "style" | "kana" | "misread";

const TYPO_LABEL = "誤字脱字";
const KANA_SWAP_REASON = /^入力ミス：「[^」]+」の仮名が入れ替わっているようです/u;

/**
 * @param label 置き場の指摘の分類名（`Finding.label`）か、提案の分類（`Proposal.category`）
 * @param note 置き場の指摘の説明（`message`）か、提案の理由（`reason`）。どちらも検知の理由で始まる
 */
function windowKindsOf(label: string, note: string): readonly WindowKind[] {
  if (label === "表記ゆれ" || label === "名前の付け替え") return ["word"];
  if (label === MISREAD_FINDING_LABEL) return ["misread"];
  if (label !== TYPO_LABEL) return [];
  // 誤字脱字の分類には、AIの指摘とコードの検査が混ざっている。コードの検査は理由の文が決まっている
  if (note.startsWith("文章作法：")) return ["style"];
  if (KANA_SWAP_REASON.test(note)) return ["kana"];
  // 1.17.1 までの編集者が置き場から開き直して送った提案は、理由が分類名だけで届く。
  // どの検査のものか分からないので、どちらかで同じ記録ができるものだけを通す
  return note.trim() === TYPO_LABEL ? ["style", "kana"] : [];
}

/**
 * AIが原文と直す語を返した指摘か。**「コードが窓を組む分類でない」とは同じでない**——異字同訓と
 * 編集者の手書きは、直す語が原文の最初に来る形をコードが作ってある（断ってはいけない）。
 */
export function isAiFinding(label: string, note: string): boolean {
  return (label === TYPO_LABEL || label === "推敲") && windowKindsOf(label, note).length === 0;
}

export interface WindowedRecord extends TargetInOriginal {
  suggestion: string;
  label: string;
  note: string;
  filePath: string;
}

/**
 * その記録が、原文の中の最初の語を指すと言い切れるか。
 *
 * @param lines 記録を作ったときの行として考えられるもの（いまの行・控えにある書き換え前の行・
 *   提案が届いたときの行の文）。どれか1つで同じ記録ができればよい
 */
export function pointsAtFirstTarget(record: WindowedRecord, lines: readonly string[]): boolean {
  // 検知したときの行を持つ記録は新しい形。行が違えば当てる側が断る
  if (record.targetOffset !== undefined || record.lineAtDetection !== undefined) return true;
  if (record.suggestion === "") return true;
  const kinds = windowKindsOf(record.label, record.note);
  if (kinds.length === 0) {
    // 1.17.2 までの記録とまだ届いていない古い提案にも効くよう、検算のときだけでなくここでも見る
    return !isAiFinding(record.label, record.note) || !aimIsAmbiguous(record, lines);
  }
  const inOriginal = targetOffsetIn(record);
  if (inOriginal === -1) return true; // 当てる側が「直す語が無い」で断る
  const holding = [...new Set(lines)].filter((line) => line.includes(record.original));
  const repeated = record.original.indexOf(record.target, inOriginal + 1) !== -1;
  if (!repeated) {
    const twice = holding.some(
      (line) => line.indexOf(record.original, line.indexOf(record.original) + 1) !== -1
    );
    // 窓に語が1つで、行にその窓が1か所だけ（行が分からないときも、今までどおり当てる側の照らしに任せる）
    if (!twice) return true;
  }
  return holding.some((line) =>
    kinds.some((kind) =>
      remade(kind, record, line, line.indexOf(record.original) + inOriginal)
    )
  );
}

/** その行の `at` の語をいま検知し直すと、同じ記録（原文が同じで、欄が付かない）になるか */
function remade(kind: WindowKind, record: WindowedRecord, line: string, at: number): boolean {
  const same = (made: TargetInOriginal): boolean =>
    made.targetOffset === undefined && made.original === record.original;
  const sameIssue = (made: AcceptedTypoIssue): boolean =>
    same(made) && made.target === record.target && made.suggestion === record.suggestion;
  switch (kind) {
    case "word":
      return same(uniqueTargetOf(line, at, record.target.length));
    case "misread":
      return same(
        misreadTargetOf(line, at, at + record.target.length, notationModeFor(record.filePath))
      );
    // 検査そのものを1行に掛ける。「……」の中の「…」のように、最初の語が指摘になりえない所がある
    case "style":
      return checkWritingStyle(oneLineChunk(record.filePath, line)).some(sameIssue);
    case "kana":
      return checkKanaSwaps(oneLineChunk(record.filePath, line)).some(sameIssue);
  }
}

function oneLineChunk(filePath: string, text: string): Parameters<typeof checkWritingStyle>[0] {
  return { filePath, index: 0, text, startLine: 0, chapterStart: null, chapterEnd: null, hash: "" };
}
