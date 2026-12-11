import {
  HAND_EDIT_CATEGORY,
  HAND_MEMO_CATEGORY,
  handSuggestionOf,
  locateProposal,
  type Proposal,
} from "../models/proposal";

/**
 * 編集部が手で置く提案（設計書5.6.1.1）の**決まりの部分**：選んだ所の整え方・保存されている
 * 本文との照らし方・意見だけの見分け・編集履歴に残す文。
 *
 * **`vscode` に触らない。** 窓を出す・ファイルを読む口（`features/handProposal.ts`）は
 * vscode に頼るので、モバイル版は決まりを写すしかなかった。写しは片方だけ直した日に
 * 食い違うので、ここへ置いて両方が通す。選んだ所の切り出し・提案の組み立てそのものは
 * `models/proposal.ts`（`handProposalTarget`・`buildHandProposal`）。
 */

/** 何を置くか。`edit` は「修正提案」、`memo` は編集者モードの「ここにメモを追加」 */
export type HandProposalKind = "edit" | "memo";

/** 選んだ範囲（行も桁も 0 から数える。画面の選択をそのまま渡す） */
export interface HandSelection {
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
}

/**
 * 提案を置けない選び方。文言は呼ぶ側が持つ（「選んでから押して」の案内はキーの名前を
 * 端末ごとに変えるので、ここでは種類だけを返す）
 *
 * - `multiLine`：行をまたいで選んだ（提案は1行の中の置き換えで表す）
 * - `noSelection`：修正提案なのに何も選んでいない
 */
export type HandSelectionProblem = "multiLine" | "noSelection";

/**
 * 選んだ範囲を、提案にできる1行の中の範囲へ整える。
 *
 * - **行を丸ごと選ぶ（3回押し）と、終わりが次の行の頭になる。** その行の中の選択として読む
 * - 提案は1行の中の置き換えで表す（採る側の `acceptProposal` も1行で照らす）
 * - メモは選ばなくても置ける（行ぜんたいを指す）。修正提案は選んでいないと置けない
 *
 * 断る順は「行をまたぐ」→「選んでいない」（パソコン版の今の順）。
 *
 * @param lineLength その行の字数（改行を含まない）
 */
export function handSelectionOf(
  selection: HandSelection,
  lineLength: (line: number) => number,
  kind: HandProposalKind
):
  | { ok: true; line: number; start: number; end: number; empty: boolean }
  | { ok: false; problem: HandSelectionProblem } {
  let { endLine, endCharacter } = selection;
  if (endLine === selection.startLine + 1 && endCharacter === 0) {
    endLine = selection.startLine;
    endCharacter = lineLength(selection.startLine);
  }
  if (selection.startLine !== endLine) return { ok: false, problem: "multiLine" };
  const empty = selection.startCharacter === endCharacter;
  if (kind === "edit" && empty) return { ok: false, problem: "noSelection" };
  return {
    ok: true,
    line: selection.startLine,
    start: selection.startCharacter,
    end: endCharacter,
    empty,
  };
}

/**
 * 訊く窓で入った直した案が、直していない（＝意見だけ）か。
 * 空にしたときと、選んだ所をそのまま残したときが意見だけ（`buildHandProposal` と同じ見方）
 */
export function isOpinionOnlyAnswer(suggestion: string, target: string): boolean {
  return handSuggestionOf(suggestion, target) === "";
}

/** 提案の分類（作者の画面で、検知の指摘と見分けるため） */
export function handProposalCategory(kind: HandProposalKind): string {
  return kind === "memo" ? HAND_MEMO_CATEGORY : HAND_EDIT_CATEGORY;
}

/**
 * **置く直前に、保存されている本文と照らす**（実装ルール3。採る側と同じ照らし方）。
 *
 * 画面には保存していない変更が乗っていることがある。作者へ届くのはファイルのほうなので、
 * そこで選んだ所を指していなければ置かない。選んでいない（メモ）ときは行ぜんたいを
 * 指すので、行の頭に当たれば合っている。
 *
 * @param savedText いま保存されている本文
 * @param selection `handSelectionOf` で整えた範囲
 */
export function matchesSavedText(
  savedText: string,
  proposal: Pick<Proposal, "line" | "original" | "target" | "targetOffset">,
  selection: { start: number; empty: boolean }
): boolean {
  const located = locateProposal(savedText, proposal);
  const expectedAt = selection.empty ? 0 : selection.start;
  return located.kind === "found" && located.at === expectedAt;
}

/** 選んだ所の、画面と記録に出す短い引用（長い文は頭だけ） */
export function quoteHandTarget(text: string): string {
  return text.length > 20 ? `${text.slice(0, 20)}…` : text;
}

/**
 * 編集履歴に残す行の中身（`action`・`detail`）。`line` は 1 から数える行番号。
 * 作者の画面の履歴と、編集部の手元の履歴で同じ文になるようにここで決める
 */
export function handProposalHistory(
  kind: HandProposalKind,
  line: number,
  proposal: Pick<Proposal, "target" | "suggestion">
): { action: string; detail: string } {
  return {
    action: kind === "memo" ? "メモを提案として置いた" : "修正を提案した",
    detail: proposal.suggestion
      ? `${line}行 「${proposal.target}」→「${proposal.suggestion}」`
      : `${line}行 「${quoteHandTarget(proposal.target)}」への意見`,
  };
}
