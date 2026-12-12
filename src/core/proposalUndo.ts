/**
 * 適用した直しを「戻す」ときに、行のどこを戻すかを決める（設計書6.8.12）。
 *
 * ## なぜ切り出したか
 *
 * 戻す側は長らく `lineText.indexOf(item.suggestion)` で**行内の最初の一致**を
 * 書き換えていた。修正案が「なった」のような、ありふれた語のときは
 * **同じ行の別の場所を書き換える。** 実機で見つかった（2026-09-06）。
 *
 * 適用側は `item.original`（前後の文脈込みの原文）で位置を取っている。
 * 戻す側も同じ強さで位置を決める必要があるが、戻すときに行に在るのは
 * 原文ではなく**適用後の文**である。そこで「原文の `target` を
 * `suggestion` に置き換えた文字列」（適用後の文脈）を行内で探す。
 *
 * 判断だけを外へ出しておくと、VSCode の口を用意せずに単体テストで
 * 確かめられる。
 */

import { targetOffsetIn } from "../models/targetOffset";
import type { LineEdit } from "./findingApply";

/** 位置を決めるのに要る情報だけ（`ProposalViewItem` の一部） */
export interface AppliedSuggestion {
  /** 検知したときの、前後の文脈を含む原文 */
  original: string;
  /** そのうち、実際に直した語 */
  target: string;
  /** 原文の中で直した語が始まる位置。無ければ最初に出る語（`models/targetOffset.ts`） */
  targetOffset?: number;
  /** 直したあとの語 */
  suggestion: string;
  /**
   * 適用したとき、修正案が行の何文字目に入ったか（0始まり）。
   *
   * **文脈でも1つに決まらないときの最後の手がかり。** 同じ文がその行に
   * 2度出てくることは実際にある（掛け合いの繰り返しなど）。
   */
  appliedAt?: number;
  /**
   * 当てた直後の行ぜんたい（この起動のうちに当てた行だけが持つ）。`appliedAt` と組で使う。
   *
   * あれば、いまの行との違いから、入れた所がどこへ動いたかを計算する。文脈で探すだけだと、
   * 作者がその行を手で直したあと、隣の同じ字を戻すことがあった
   */
  appliedLine?: string;
}

/**
 * 戻す位置を決めた結果。
 *
 * **「見つからない」と「決められない」を分ける。** 作者へ返す言葉が
 * 違う——前者は本文が書き換わったあと、後者は同じ文が複数ある行である。
 */
export type UndoLocation =
  | { kind: "found"; at: number }
  /** 適用後の文脈がその行に無い（作者が手で直したあとなど） */
  | { kind: "missing" }
  /** 適用後の文脈が複数あり、どれを戻すか決められない */
  | { kind: "ambiguous" }
  /** 指摘の形が壊れている（`original` が `target` を含まない等） */
  | { kind: "broken" };

/**
 * 適用後の文脈を組み立てる。
 *
 * 置き換えるのは**当てた `target` だけ**。位置は適用側（`applyFindingToText`）と同じ
 * `targetOffsetIn` で決める（欄が無ければ最初の `target`）。
 * 揃えないと、`target` が `original` に複数あるときに違う文字列を探す。
 *
 * **提案パネルの「当てたもの」（`core/appliedFindings.ts`）も、これで行を探す。**
 * 当てたあとの本文に `original` はもう無いので、置き場の引用のままでは見つからない。
 */
export function appliedContextOf(item: AppliedSuggestion): string | undefined {
  const targetIndexInOriginal = targetOffsetIn(item);
  if (targetIndexInOriginal === -1) return undefined;
  return (
    item.original.slice(0, targetIndexInOriginal) +
    item.suggestion +
    item.original.slice(targetIndexInOriginal + item.target.length)
  );
}

/** 行内に現れる位置をすべて拾う（重なる並びも取りこぼさない） */
function occurrencesOf(lineText: string, needle: string): number[] {
  const found: number[] = [];
  for (let from = lineText.indexOf(needle); from !== -1; ) {
    found.push(from);
    from = lineText.indexOf(needle, from + 1);
  }
  return found;
}

/**
 * 行が1か所だけ書き換わったとして、`start`〜`end` の字がいまどこに在るか。決められなければ `undefined`。
 *
 * 頭と尻の一致から書き換わった範囲を出す。同じ字が並ぶ行（「良い。良い。」の片方を消した）では、
 * どこを書き換えたかが何通りにも読める。**どの読み方でもその字が残り、同じ位置になるときだけ**答える。
 */
export function positionAfterOneEdit(
  before: string,
  after: string,
  start: number,
  end: number
): number | undefined {
  if (before === after) return start;
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < shorter && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  // 頭と尻の一致が重なるぶんだけ、書き換えた範囲をずらして読める
  const kept = Math.min(head + tail, shorter);
  let found: number | undefined;
  for (let editStart = kept - tail; editStart <= head; editStart += 1) {
    const editEnd = before.length - (kept - editStart);
    let at: number;
    if (editEnd <= start) at = start + after.length - before.length;
    else if (editStart >= end) at = start;
    else return undefined;
    if (found !== undefined && found !== at) return undefined;
    found = at;
  }
  return found;
}

/**
 * 同じ行の別の直しで、当て終えた指摘の「入れた位置」がずれた分を写す（設計書6.96.5）。
 * 提案パネルの行と、置き場の控え（`findingEdits.ts`）が同じものを通る。
 *
 * ずらさないと、同じ語が並ぶ行で**古い位置にたまたま次の語が来て、［戻す］がそちらを戻す**
 * （「アリアスタ」が4つ並ぶ行で2つめ・1つめ・3つめの順に「ミナ」へ替え、2つめを戻すと
 * 3つめが戻っていた）。
 *
 * 位置の欄のある指摘は原文が行ぜんたいなので、原文も写す。写さないと、同じ行のほかの直しを
 * 当てただけで［戻す］が「そのあと書き換えられている」と断る
 *
 * **書き換える前の行が、控えた行と一字違わず同じときだけ写す。** 違うのに「作者が手で直した同じ行」と
 * 読むと、同じ行番号に来た別の行へ乗り移り、［戻す］がその行を書き換える
 */
export function carryAppliedPosition(
  row: AppliedSuggestion,
  lineBefore: string,
  lineAfter: string,
  edit: LineEdit
): void {
  if (row.appliedAt === undefined || row.appliedLine === undefined) return;
  if (row.appliedLine !== lineBefore) return;
  const before = row.appliedAt;
  const size = row.suggestion.length;
  // 入れた字に重なる書き換えなら控えを古いまま残す。［戻す］は断り、重なりが戻されていればまた戻せる
  const editEnd = edit.at + edit.removed.length;
  if (editEnd > before && edit.at < before + size) return;
  const at = editEnd <= before ? before + edit.inserted.length - edit.removed.length : before;
  const context = appliedContextOf(row);
  const start = before - targetOffsetIn(row);
  const contextHeld = context !== undefined && lineBefore.startsWith(context, start);
  row.appliedAt = at;
  row.appliedLine = lineAfter;
  if (row.targetOffset === undefined) {
    // 前後の字に触れていなければ、原文はそのまま。触れていれば、行ぜんたいの形に替える——替えないと、
    // 隣を直しただけで［戻す］が「そのあと書き換えられている」と断る
    if (!contextHeld || lineAfter.startsWith(context, at - targetOffsetIn(row))) return;
  } else if (context !== lineBefore) {
    // 書き換える前の行が、この行を当てた形と一字違わず同じときだけ写す
    return;
  }
  row.original =
    lineAfter.slice(0, at) + row.target + lineAfter.slice(at + row.suggestion.length);
  row.targetOffset = at;
}

/**
 * 直したあとの語（「がが」→「が」の「が」）が、直す前の語の一部として在るだけか。
 *
 * 2台の本文を合わせて当てなかったほうの行が残ったときや、作者が元の字に打ち直したとき、直す前の語の
 * 中に直したあとの字がそのまま在る。戻すと「ががが」になる
 */
function isUnapplied(lineText: string, { target, suggestion }: AppliedSuggestion, at: number): boolean {
  if (suggestion === "" || !target.includes(suggestion)) return false;
  for (let from = Math.max(0, at + suggestion.length - target.length); from <= at; from += 1) {
    if (lineText.startsWith(target, from)) return true;
  }
  return false;
}

/**
 * 適用した修正案が、その行のどこに在るかを決める。
 *
 * 返すのは**修正案の先頭の位置**（行頭からの文字数）。呼び出し側は
 * そこから `suggestion.length` 文字を `target` へ差し替える。
 */
export function locateAppliedSuggestion(
  lineText: string,
  item: AppliedSuggestion
): UndoLocation {
  const targetIndexInOriginal = targetOffsetIn(item);
  if (targetIndexInOriginal === -1) return { kind: "broken" };

  const context = appliedContextOf(item);
  // 空文字は行内のどこにでも「在る」ことになってしまうので、手を出さない
  if (context === undefined || context === "") return { kind: "broken" };

  // 位置の欄のある指摘は、原文が行ぜんたい。行が一字でも違えば戻さない（`models/targetOffset.ts`）
  if (item.targetOffset !== undefined) {
    return lineText === context ? { kind: "found", at: targetIndexInOriginal } : { kind: "missing" };
  }

  if (item.appliedLine !== undefined && item.appliedAt !== undefined) {
    const start = item.appliedAt - targetIndexInOriginal;
    // 控えが文脈と噛み合わなければ、位置の根拠にしない
    if (!item.appliedLine.startsWith(context, start)) return { kind: "missing" };
    /*
      追うのは入れた字だけ。前後の字まで含めて追うと、文の終わりに文を足しただけで断る（「。」の
      前に足したとも後ろに足したとも読めるため）。入れた字が無い直し（削除）は前後の字ごと追う
    */
    const moved =
      item.suggestion === ""
        ? positionAfterOneEdit(item.appliedLine, lineText, start, start + context.length)
        : positionAfterOneEdit(
            item.appliedLine,
            lineText,
            item.appliedAt,
            item.appliedAt + item.suggestion.length
          );
    if (moved === undefined) return { kind: "missing" };
    if (lineText !== item.appliedLine && isUnapplied(lineText, item, moved)) return { kind: "missing" };
    const movedStart = item.suggestion === "" ? moved : moved - targetIndexInOriginal;
    // 前後の字が替わっていたら、今までどおり戻さない
    return movedStart >= 0 && lineText.startsWith(context, movedStart)
      ? { kind: "found", at: movedStart + targetIndexInOriginal }
      : { kind: "missing" };
  }

  const starts = occurrencesOf(lineText, context);
  if (starts.length === 0) return { kind: "missing" };

  // **適用したときの列があれば、それが最も確かな手がかり。**
  // ただし行の前のほうが増減していれば当たらないので、
  // 当たらなかったときは文脈だけで決め直す
  if (item.appliedAt !== undefined) {
    const exact = starts.find(
      (start) => start + targetIndexInOriginal === item.appliedAt
    );
    if (exact !== undefined) return { kind: "found", at: item.appliedAt };
  }

  // 記録が無い（この直しより前に適用したもの）ときは、
  // **1つに決まるときだけ戻す。** 決まらないなら作者に委ねる
  if (starts.length > 1) return { kind: "ambiguous" };
  return { kind: "found", at: starts[0] + targetIndexInOriginal };
}
