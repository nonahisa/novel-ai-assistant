/**
 * 修正案のある指摘1件を、本文の文字列へ当てる計算（設計書6.8・6.96.5）。`vscode` に触らない。
 *
 * 提案パネルの［適用］（`ProposalPanel.applyIssue`）から切り出した（2026-10-03、
 * 出先の原稿箱 6.115 の［直す］を MCP の取り込みから当てるとき）。**当て方は
 * ここ1か所**——パネルと MCP が同じ計算を通る。写しを置くと、片方だけ直る日が来る。
 *
 * 書き込み（ハッシュ照合・退避・文字コードの保持）は呼ぶ側の仕事。
 */

import { originalStartIn, targetOffsetIn } from "../models/targetOffset";

export interface FindingReplacement {
  /** 1始まりの行 */
  line: number;
  /** 指摘の原文（その行に実在するはずの文） */
  original: string;
  /** 原文の中の直す語 */
  target: string;
  /** 原文の中で直す語が始まる位置。無ければ最初に出る語（`models/targetOffset.ts`） */
  targetOffset?: number;
  /** 検知したときの行。あれば、行がこれと同じときだけ当てる（`models/targetOffset.ts`） */
  lineAtDetection?: string;
  /** 直したあとの語 */
  suggestion: string;
}

export type FindingApplyOutcome =
  /** 当てた。`at` はその行の中で修正案を入れた位置（戻すときの手がかり。6.8.12） */
  | { kind: "applied"; text: string; at: number }
  /** その行に原文が無い（検知から本文が変わった） */
  | { kind: "originalMissing" }
  /** 原文の中に直す語が無い */
  | { kind: "targetMissing" };

/**
 * `text` は LF で区切った本文（`decodeBytes` が返す形）。
 *
 * **その行に原文がまだ実在するかを確かめてから**置き換える。検知から
 * ここまでの間に本文が変わっている可能性がある。
 */
export function applyFindingToText(
  text: string,
  finding: FindingReplacement
): FindingApplyOutcome {
  const lines = text.split("\n");
  const lineIndex = finding.line - 1;
  const lineText = findingOriginalLine(lines, finding);

  if (lineText === undefined) {
    return { kind: "originalMissing" };
  }

  const originalIndexInLine = originalStartIn(lineText, finding);
  const targetIndexInOriginal = targetOffsetIn(finding);
  if (targetIndexInOriginal === -1) {
    return { kind: "targetMissing" };
  }

  const at = originalIndexInLine + targetIndexInOriginal;
  lines[lineIndex] =
    lineText.slice(0, at) +
    finding.suggestion +
    lineText.slice(at + finding.target.length);

  return { kind: "applied", text: lines.join("\n"), at };
}

/** 1行の中の書き換え1か所（`at` から `removed` を消し、`inserted` を入れた） */
export interface LineEdit {
  at: number;
  removed: string;
  inserted: string;
}

/** 写し直した、原文と直す語の位置。3つで1組 */
export interface CarriedAim {
  original: string;
  targetOffset?: number;
  lineAtDetection?: string;
}

/**
 * 写し直した組を、行へそのまま重ねられる形にする。**無い欄も `undefined` で書く**——写す前の値が
 * 残ると、写した原文と食い違う
 */
export function carriedAimOf(carried: CarriedAim): CarriedAim {
  return {
    original: carried.original,
    targetOffset: carried.targetOffset,
    lineAtDetection: carried.lineAtDetection,
  };
}

export type FindingCarryOutcome =
  /** 書き換えが原文に届いていない（そのまま当てられる） */
  | { kind: "untouched" }
  /**
   * 原文を書き換えた後の形へ写した。`targetOffset`・`lineAtDetection` は、写す前の指摘が
   * 持っていたときだけある（**`original` と必ず一緒に移す**。片方だけ移すと当たらなくなる）。
   * 行を持つ指摘は、書き換えが原文に届いていなくても行が変わるので、原文が同じ字のままここへ来る
   */
  | ({ kind: "carried" } & CarriedAim)
  /** 写せない（直す語が書き換えで壊れた・書き換えが原文の端をまたぐ・当たる所が変わる） */
  | { kind: "broken" };

/**
 * 同じ行の別の指摘を［適用］（または［戻す］）で書き換えたあと、この指摘の原文を
 * 書き換えた後の行へ写し直す（設計書6.96.5。同じ文に指摘が2つあるとき）。
 *
 * **探し直しではなく、書き換えた位置から計算する**（実装ルール3）。書き換えが
 * 原文の中にすっぽり収まり、直す語に重ならないときだけ写す。写したあとに、
 * `applyFindingToText` が書き換えた後の行で同じ所を当てるか（原文も直す語も
 * 最初に見つかる所が、写した所と一致するか）まで確かめ、ずれるなら写さない。
 * 位置の欄（`targetOffset`）を持つ指摘は、同じ語が原文の前のほうに残っていてよい——
 * 欄も書き換えた分だけずらして返す。
 *
 * @param lineBefore 書き換える前の行
 */
export function carryFindingOverEdit(
  lineBefore: string,
  edit: LineEdit,
  finding: Pick<FindingReplacement, "original" | "target" | "targetOffset" | "lineAtDetection">
): FindingCarryOutcome {
  const { lineAtDetection, ...windowed } = finding;
  // どの語か決められない指摘は、決められないまま残す（位置の欄を落とすと、最初の語へ当たる）
  if (finding.targetOffset !== undefined && finding.targetOffset < 0) return { kind: "untouched" };
  // 位置の欄があれば原文が行ぜんたいなので、行は別に要らない
  if (lineAtDetection === undefined || finding.targetOffset !== undefined) {
    return carryWindow(lineBefore, edit, windowed);
  }
  if (lineAtDetection !== lineBefore) return { kind: "untouched" };
  /*
    検知したときの行を持つ指摘は、直す語の位置が行の中で言い切れる。窓を写せなくても（書き換えが
    窓の端をまたぐ・前に同じ句ができた）、直す語に触れていなければ、行ぜんたいと位置の欄の形で写す
  */
  const carried = carryWindow(lineBefore, edit, windowed);
  const lineAfter =
    lineBefore.slice(0, edit.at) + edit.inserted + lineBefore.slice(edit.at + edit.removed.length);
  if (carried.kind !== "broken") {
    const original = carried.kind === "carried" ? carried.original : windowed.original;
    return { kind: "carried", original, lineAtDetection: lineAfter };
  }
  const start = originalStartIn(lineBefore, windowed);
  const inOriginal = targetOffsetIn(windowed);
  if (start === -1 || inOriginal === -1 || finding.target === "") return carried;
  const at = start + inOriginal;
  if (edit.at + edit.removed.length <= at) {
    const targetOffset = at + edit.inserted.length - edit.removed.length;
    return { kind: "carried", original: lineAfter, targetOffset };
  }
  return edit.at >= at + finding.target.length
    ? { kind: "carried", original: lineAfter, targetOffset: at }
    : carried;
}

/** 行の一部の窓（と、位置の欄のある行ぜんたい）を写す */
function carryWindow(
  lineBefore: string,
  edit: LineEdit,
  finding: Pick<FindingReplacement, "original" | "target" | "targetOffset">
): FindingCarryOutcome {
  const start = originalStartIn(lineBefore, finding);
  // 書き換える前から当たらない指摘は、写す元が無い（今までどおりの扱いに任せる）
  if (start === -1 || finding.original === "") return { kind: "untouched" };
  const end = start + finding.original.length;
  const editStart = edit.at;
  const editEnd = edit.at + edit.removed.length;
  const delta = edit.inserted.length - edit.removed.length;
  const lineAfter =
    lineBefore.slice(0, editStart) + edit.inserted + lineBefore.slice(editEnd);

  if (editEnd <= start || editStart >= end) {
    // 原文には触れていない。ただし前に同じ句ができると、当たる所が前へずれる
    const expected = editEnd <= start ? start + delta : start;
    return originalStartIn(lineAfter, finding) === expected
      ? { kind: "untouched" }
      : { kind: "broken" };
  }
  // 書き換えが原文の端をまたぐ（重なりが大きすぎる）
  if (editStart < start || editEnd > end) return { kind: "broken" };

  const targetInOriginal = targetOffsetIn(finding);
  if (targetInOriginal === -1 || finding.target === "") return { kind: "broken" };
  const targetStart = start + targetInOriginal;
  const targetEnd = targetStart + finding.target.length;
  // 直す語そのものが書き換わった（入れただけでも、語の内側なら壊れている）
  if (editStart < targetEnd && editEnd > targetStart) return { kind: "broken" };

  const offset = editStart - start;
  const original =
    finding.original.slice(0, offset) +
    edit.inserted +
    finding.original.slice(offset + edit.removed.length);
  const expectedTarget = editEnd <= targetStart ? targetInOriginal + delta : targetInOriginal;
  // 写した後に当てる側が見る位置（欄が無ければ最初の語）が、計算した位置と同じか
  const targetOffset = finding.targetOffset === undefined ? undefined : expectedTarget;
  if (targetOffsetIn({ original, target: finding.target, targetOffset }) !== expectedTarget) {
    return { kind: "broken" };
  }
  if (lineAfter.indexOf(original) !== start) return { kind: "broken" };
  return {
    kind: "carried",
    original,
    ...(targetOffset === undefined ? {} : { targetOffset }),
  };
}

/** 1行の書き換え1つと、その前後の行 */
export interface LineStep {
  lineBefore: string;
  edit: LineEdit;
  lineAfter: string;
}

/** 同じ行の書き換えを順にたどっている途中の、指す所 */
export interface LineWalk {
  aim: CarriedAim;
  /** たどり始めの行と指す所。行がこの形へそっくり戻れば、ここから追い直す */
  start: { line: string; aim: CarriedAim };
  /**
   * 写せなくなった書き換えの直前の行と、そのときの指す所。後の書き換えで行が**そっくり**
   * その形へ戻ったときだけ、そこから追い直す（この指摘そのものを当てて［戻す］を押したときも
   * この形になる——当てた書き換えは直す語に重なるので、控えの上では「重なり」）。
   * 「元の句と同じ字が行のどこかに在る」では戻らない（前にできた別の句を追ってしまう）
   */
  brokenAt?: { line: string; aim: CarriedAim };
}

/**
 * 書き換え1つぶん進める。起動のあいだの控え（`lineEditJournal.ts`）と、置き場の控え
 * （`findingEdits.ts`）が同じものを通る。行がつながっているか（1つ前の書き換えた後の行と
 * 一字違わず同じか）は、呼ぶ側が確かめてから渡す。
 */
export function walkOverEdit(walk: LineWalk, step: LineStep, target: string): LineWalk {
  const { aim, start, brokenAt } = walk;
  // 同じ行の直しを全部戻して元の形に戻った（重なりも写しも解ける）
  if (step.lineAfter === start.line) return { aim: start.aim, start };
  if (brokenAt) return step.lineAfter === brokenAt.line ? { aim: brokenAt.aim, start } : walk;
  const carried = carryFindingOverEdit(step.lineBefore, step.edit, { ...aim, target });
  if (carried.kind === "carried") return { aim: carriedAimOf(carried), start };
  return carried.kind === "broken" ? { ...walk, brokenAt: { line: step.lineBefore, aim } } : walk;
}

/**
 * 指摘の行に原文がまだ在れば、その行を返す（無ければ `undefined`）。
 * `applyFindingToText` が `originalMissing` を返すかどうかは、ここだけで決まる。
 *
 * **区切った行を受け取る**（動作の高速化、2026-11-27）。提案パネルの照らし直しは
 * 1つのファイルに何十件もの指摘を照らすので、1件ごとに全文を区切り直すと
 * 件数ぶん全文をなめる。呼ぶ側がファイルごとに1回区切って渡す。
 * **行の配列は書き換えない**（同じ配列を次の指摘にも使う）。
 *
 * @param lines `text.split("\n")` の結果（`applyFindingToText` と同じ区切り方）
 */
export function findingOriginalLine(
  lines: readonly string[],
  finding: Pick<FindingReplacement, "line" | "original" | "targetOffset" | "lineAtDetection"> &
    Partial<Pick<FindingReplacement, "target">>
): string | undefined {
  const lineText = lines[finding.line - 1];
  if (lineText === undefined || originalStartIn(lineText, finding) === -1) return undefined;
  return lineText;
}
