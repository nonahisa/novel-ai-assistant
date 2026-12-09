import { journalSince, type LineEditJournal } from "./lineEditJournal";
import { memoLineMask, type MemoMarkers } from "./sceneMemo";

/**
 * 編集者の提案を「届いたときの行の文」（`Proposal.lineText`）で探す（作者の答え 2026-12-09。
 * 設計書6.96.5「行番号のずれ」）。
 *
 * 台帳の提案は届いたときの行番号を持つ。上にメモの行を足すと行がずれ、［採る］が
 * 「本文が変わった」で断っていた。さらに原文が1字（「姉」など）だと、ずれて提案の行に来た
 * **別の行**にたまたま同じ字があり、その行を書き換えていた。
 *
 * **`vscode` に触らない。** 拡張機能の［採る］（`acceptProposal`）とモバイル版が同じ関数を通す。
 * 本文とメモの印と控えを受けて、どの行で照らすかだけを返す（書き換えは呼び手）。
 *
 * 原稿の別の所を書き換えるくらいなら断る側に倒す——決まらなければ移さない。
 */

/** どの行で照らすか */
export type ProposalLineLookup =
  /** 今までどおり台帳の行（`proposal.line`）で照らす */
  | { kind: "asIs" }
  /** 届いたときの行の文が、この行（1始まり）へ移った。ここで照らす */
  | { kind: "moved"; line: number }
  /**
   * 提案の行は別の行に替わっていて、届いたときの行と同じ文の行が話に2つ以上ある。
   * どちらを指すか決められず、提案の行で照らすと別の行を書き換えうるので**断る**
   */
  | { kind: "ambiguous" };

/**
 * 提案の行が届いたときの行の文と違うか（呼び手がメモの印を読むかを決める。読む手間を
 * 古い提案と、ずれていない提案にかけない）。
 */
export function proposalLineChanged(
  text: string,
  proposal: { line: number; lineText?: string }
): boolean {
  if (proposal.lineText === undefined) return false;
  return text.split("\n")[proposal.line - 1] !== proposal.lineText;
}

/**
 * `line` が `reference` に似ているか（`reference` の2字の並びの半分以上が `line` に残っているか）。
 *
 * 似ていれば、提案の行が手直しや同じ行の別の直しで書き換わった形とみる（ずれではない）。
 * そのとき話の別の行に同じ文が残っていても、それは写しなので移さない。
 * `reference` が2字に満たないときは見分けられないので「似ている」とみる（移さない側）
 */
export function lineResembles(line: string, reference: string): boolean {
  if (reference.length < 2) return true;
  const inLine = new Set<string>();
  for (let index = 0; index + 2 <= line.length; index++) inLine.add(line.slice(index, index + 2));
  const total = reference.length - 1;
  let kept = 0;
  for (let index = 0; index < total; index++) {
    if (inLine.has(reference.slice(index, index + 2))) kept += 1;
  }
  return kept * 2 >= total;
}

/**
 * 提案をどの行で照らすかを決める。
 *
 * - 行の文（`lineText`）が無い古い提案、提案の行がいまも行の文と一字違わず同じ → `asIs`
 * - 提案の行が行の文に似ている（`lineResembles`）→ `asIs`（同じ行が書き換わった形）
 * - メモの行を除いた本文に、行の文と同じ行が提案の行のほかに**2つ以上** → `ambiguous`（断る）
 * - ちょうど1つで、次をみな満たせば `moved`（その行へ移す）。欠ければ `asIs`
 *   - 提案に読める時刻がある（無ければ控えを絞れないので、移さない）
 *   - 届いたあと（`journalSince` の余裕つき）に、書き換える前の行が行の文と同じ控えが無い
 *     （このパソコンで当てた直しでその文の行が変わったなら、残る同じ行は写し）
 *   - その行が提案の行より下にあり、ずれの幅が、その行より上のメモの行の数を超えない
 *     （ずれをメモの行で説明できるときだけ。行を消した上へのずれ・本文の行を足したずれ・
 *     提案の行を丸ごと書き換えて同じ文が別の行にあるだけの形は移さない）
 *
 * @param text いまの本文（LF で区切った全文）
 * @param markers その作品のメモの印（`readMemoMarkers`）
 * @param journal このパソコンで当てた書き換えの控え。`file` は控えに書いた表記で
 */
export function locateProposalLine(
  text: string,
  proposal: { line: number; original: string; lineText?: string; time?: string },
  markers: MemoMarkers,
  journal: LineEditJournal,
  file: string
): ProposalLineLookup {
  const lineText = proposal.lineText;
  if (lineText === undefined) return { kind: "asIs" };
  const lines = text.split("\n");
  const current = lines[proposal.line - 1];
  if (current === lineText) return { kind: "asIs" };
  // 台帳が崩れている（行の文に原文が無い）なら、行の文を手がかりにしない
  if (proposal.original === "" || !lineText.includes(proposal.original)) return { kind: "asIs" };
  if (current !== undefined && lineResembles(current, lineText)) return { kind: "asIs" };

  const memo = memoLineMask(lines, markers);
  const same: number[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (index === proposal.line - 1 || memo[index]) continue;
    if (lines[index] === lineText) same.push(index + 1);
  }
  if (same.length >= 2) return { kind: "ambiguous" };
  if (same.length === 0) return { kind: "asIs" };

  const since = journalSince(proposal.time);
  if (since === undefined || Number.isNaN(since)) return { kind: "asIs" };
  if (journal.hasEditFrom(file, lineText, since)) return { kind: "asIs" };

  const hit = same[0];
  const shift = hit - proposal.line;
  if (shift < 1) return { kind: "asIs" };
  let memoAbove = 0;
  for (let index = 0; index < hit - 1; index++) if (memo[index]) memoAbove += 1;
  return shift <= memoAbove ? { kind: "moved", line: hit } : { kind: "asIs" };
}
