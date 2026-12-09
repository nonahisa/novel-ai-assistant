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
   * 提案の行は別の行に替わっているのに、届いたときの行へ移すと決められない。提案の行で
   * 照らすと別の行（またはメモの行）を書き換えうるので**断る**
   */
  | { kind: "refuse" };

/**
 * 照らす行を決めるのにメモの印が要るか（呼び手が作品の設定を読むかを決める）。
 *
 * 行の文の無い古い提案は読まない。提案の行がいまも行の文と同じでも、置いたときの数
 * （`bodyLineAt`・`bodyLine`）を持つなら読む——同じ文の写しがメモの行の足し消しで提案の行へ
 * 来た形は、文だけでは見分けられず、上のメモでない行の数で見分ける（2026-12-10 の4回目の
 * レビュー。N2）
 */
export function proposalLineNeedsLookup(
  text: string,
  proposal: { line: number; lineText?: string; bodyLine?: number; bodyLineAt?: number }
): boolean {
  if (proposal.lineText === undefined) return false;
  if (placedBodyLine(proposal) !== undefined) return true;
  return text.split("\n")[proposal.line - 1] !== proposal.lineText;
}

/**
 * 置いたときの、提案の行より上のメモでない行の数（台帳の行のままで照らしてよいかの確かめに使う）。
 * `bodyLineAt` の無い台帳の行（1.15.7 の途中で置いた行）は `bodyLine` を使う——両方を持たせる
 * ときは同じ数なので
 */
function placedBodyLine(proposal: { bodyLine?: number; bodyLineAt?: number }): number | undefined {
  return proposal.bodyLineAt ?? proposal.bodyLine;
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
 * その行（1始まり）より上にある「メモでない行」の数（台帳の `bodyLine`）。
 *
 * 提案を置く側（手で書く提案・編集者モードの検知の［適用］）と採る側が、同じ作品のメモの印で
 * 数える。この数は**メモの行を足しても消しても変わらず、本文の行を足し消しすると変わる**ので、
 * 採るときに「ずれをメモの行だけで説明できるか」を見分けられる
 */
export function bodyLinesAbove(text: string, line: number, markers: MemoMarkers): number {
  return countBodyLines(memoLineMask(text.split("\n"), markers), line - 1);
}

/**
 * 提案を置くときに台帳へ持たせる、届いたときの行の手がかり（`lineText`・`bodyLineAt`・`bodyLine`）。
 * 置く2か所（手で書く提案・編集者モードの検知の［適用］）とモバイル版が同じ関数を通す。
 *
 * **`lineText` はいつも持たせる。`bodyLineAt`（確かめ専用の数）は、メモの印が読めればいつも
 * 持たせる**（2026-12-10 の4回目のレビュー）。採るとき、提案の行の上のメモでない行の数がこれと
 * 合わなければ、提案の行が行の文と同じでも似ていても、台帳の行のままでは照らさない——同じ文の
 * 写しや似た行がメモの行の足し消しで提案の行へ来た形は、文だけでは見分けられないため。
 * **移す先を決めるのには使わない**（写しへ移す穴を戻さないため。下の `bodyLine`）。
 *
 * **`bodyLine`（移す先を決める数）は、その行と一字違わず同じ行がメモの行を除いた話の中に
 * 2つ以上あるとき（と、メモの印が読めないとき）は持たせない**（2026-12-09 のレビュー）。
 * - 同じ文の写しがある話で `bodyLine` を持たせると、作者があとで本当の行を消し、本文の行やメモの行を
 *   足し消ししたとき、写しの上のメモでない行の数がたまたま合い、写しへ移ってしまう
 * - `lineText` まで外すと古い提案と同じく台帳の行で照らし、上にメモを足しただけで、ずれて来た別の行
 *   （原文が1字ならその字）を書き換える。`lineText` だけの提案は採る側で移さず、ずれて来た行が
 *   行の文に似ていなければ断る（`locateProposalLine`）
 *
 * @param text 置く直前のファイルの本文（LF で区切った全文）
 * @param line 提案の行（1始まり）
 * @param markers その作品のメモの印（採る側と同じ印で数える）。読めなかったときは `undefined`
 *   （違う印で数えた数を持たせると、採る側が別の行へ移しうる）
 */
export function arrivalLineOf(
  text: string,
  line: number,
  markers: MemoMarkers | undefined
): { lineText?: string; bodyLine?: number; bodyLineAt?: number } {
  const lines = text.split("\n");
  const lineText = lines[line - 1];
  if (lineText === undefined) return {};
  // 印が読めなければ数も持たせない（違う印で数えた数で確かめると、採れる提案を断る・断るべき提案を通す）
  if (!markers) return { lineText };
  const memo = memoLineMask(lines, markers);
  let same = 0;
  for (let index = 0; index < lines.length; index++) {
    if ((index === line - 1 || !memo[index]) && lines[index] === lineText) same += 1;
  }
  const bodyLineAt = countBodyLines(memo, line - 1);
  return same >= 2 ? { lineText, bodyLineAt } : { lineText, bodyLine: bodyLineAt, bodyLineAt };
}

function countBodyLines(memo: readonly boolean[], before: number): number {
  let count = 0;
  for (let index = 0; index < before; index++) if (!memo[index]) count += 1;
  return count;
}

/**
 * 提案をどの行で照らすかを決める。
 *
 * - 行の文（`lineText`）が無い古い提案 → `asIs`
 * - 提案の行がいまも行の文と一字違わず同じで、その行より上のメモでない行の数が置いたときの数
 *   （`bodyLineAt`。無い台帳の行は `bodyLine`）と合う → `asIs`。合わなければ、同じ文の写しが
 *   メモの行の足し消しで提案の行へ来た形なので、下の「移す」へ進む（2026-12-10 の4回目のレビュー）
 * - **移す**（`moved`）のは次をみな満たすときだけ：
 *   - 提案が `bodyLine` を持つ
 *   - メモの行を除いた本文に、行の文と一字違わず同じで、その行より上のメモでない行の数が
 *     `bodyLine` と同じ行がある（そういう行は多くても1つ。提案の行は除く）。メモの行の足し消し
 *     だけのずれなら、届いたときの行がこの形で残る。本文の行を足した・消した・提案の行を
 *     消したずれでは数が合わず、移さない（届く前からあるメモの行の数に左右されない）
 *   - 提案に読める時刻があり、届いたあと（`journalSince` の余裕つき）に、書き換える前の行が
 *     行の文と同じ控えが無い（このパソコンで当てた直しでその文の行が変わったなら、残る同じ行は写し）
 * - 移せないとき：提案の行がいまも行の文に**似ている**（`lineResembles`。手直し・同じ行の別の
 *   直しで書き換わった形）うえ、上のメモでない行の数が置いたときの数と合うなら `asIs`、そうでなければ
 *   `refuse`。提案の行がメモの行なら、似ていても `refuse`（メモに本文を引いた行へ書かない）。似ていない
 *   行で照らすと、原文が1字のとき、ずれて来た別の行の同じ字を書き換えるため（2026-12-09 のレビュー）。
 *   似ていても数が合わないのは、似た別の行（「姉は笑った」と「姉は泣いた」）がメモの行の足し消しで
 *   提案の行へ来た形（2026-12-10 の4回目のレビュー。N1）
 * - 置いたときの数を持たない提案（置くときにメモの印が読めなかった）は、数を確かめずに今までどおり
 *
 * @param text いまの本文（LF で区切った全文）
 * @param markers その作品のメモの印（`readMemoMarkers`）
 * @param journal このパソコンで当てた書き換えの控え。`file` は控えに書いた表記で
 */
export function locateProposalLine(
  text: string,
  proposal: {
    line: number;
    original: string;
    lineText?: string;
    bodyLine?: number;
    bodyLineAt?: number;
    time?: string;
  },
  markers: MemoMarkers,
  journal: LineEditJournal,
  file: string
): ProposalLineLookup {
  const lineText = proposal.lineText;
  if (lineText === undefined) return { kind: "asIs" };
  const lines = text.split("\n");
  const current = lines[proposal.line - 1];
  const memo = memoLineMask(lines, markers);
  // 台帳の行のままで照らしてよいのは、提案の行がいまも置いたときと同じ位置（上のメモでない行の数）に
  // あるときだけ。数を持たない提案は確かめられないので今までどおり
  const placed = placedBodyLine(proposal);
  const samePlace = placed === undefined || countBodyLines(memo, proposal.line - 1) === placed;
  if (current === lineText && samePlace) return { kind: "asIs" };

  const moved = movedLine(lines, memo, proposal, lineText, journal, file);
  if (moved !== undefined) return { kind: "moved", line: moved };

  const atMemo = memo[proposal.line - 1] === true;
  return samePlace && !atMemo && current !== undefined && lineResembles(current, lineText)
    ? { kind: "asIs" }
    : { kind: "refuse" };
}

/** 移す先の行（1始まり）。決まらなければ `undefined` */
function movedLine(
  lines: readonly string[],
  memo: readonly boolean[],
  proposal: { line: number; original: string; bodyLine?: number; time?: string },
  lineText: string,
  journal: LineEditJournal,
  file: string
): number | undefined {
  const bodyLine = proposal.bodyLine;
  if (bodyLine === undefined) return undefined;
  // 台帳が崩れている（行の文に原文が無い）なら、行の文を手がかりにしない
  if (proposal.original === "" || !lineText.includes(proposal.original)) return undefined;
  const since = journalSince(proposal.time);
  if (since === undefined || Number.isNaN(since)) return undefined;
  if (journal.hasEditFrom(file, lineText, since)) return undefined;

  let body = 0;
  for (let index = 0; index < lines.length; index++) {
    if (memo[index]) continue;
    // 上のメモでない行の数は、メモでない行ごとに1つずつ増えるので、合う行は多くても1つ
    if (body === bodyLine) {
      return index !== proposal.line - 1 && lines[index] === lineText ? index + 1 : undefined;
    }
    body += 1;
  }
  return undefined;
}
