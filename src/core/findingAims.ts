/**
 * 製品が1行を書き換えたとき、置き場（`findings.jsonl`）に残す「指す所の控え」を作る
 * （設計書6.8.9・6.96.5）。`vscode` に触らない——拡張機能と MCP の取り込みが同じものを通る。
 *
 * ## なぜ要るか
 *
 * 置き場の指摘は検知したときの行を持ち、行が一字でも違えば当てない。当てた書き換えの控え
 * （`lineEditJournal.ts`）は起動のあいだしか無いので、同じ語が並ぶ行で1つ当てて VS Code を
 * 起こし直すと、残りの指摘が「書き換えられています」で断られていた。行を書き換えたのは製品
 * 自身なのに、ディスクの上では作者の手直しと見分けが付かなかった。
 *
 * ## 作者の手直しとの見分け
 *
 * 同じ語が並ぶ行の指摘の控えは、**製品が書き換えた直後の行ぜんたい**を持つ。いまの行がそれと
 * 一字違わず同じときだけ当てる（`originalStartIn`）。作者が手で直していれば違うので、断る。
 *
 * ## 増えすぎない
 *
 * 書くのは当てた・戻した・採った・取り込んだときだけ。開く・読み直す・検知するでは書かない。
 * その行を指す指摘の分だけで、指す所が変わらなければ書かない。古い控えは期限切れの片づけで減る。
 */

import type { FindingAim, FindingView } from "../models/finding";
import {
  aimIsAmbiguous,
  comparesWholeLine,
  detectionLineOf,
  originalStartIn,
  targetOffsetIn,
} from "../models/targetOffset";
import { carryFindingOverEdit, type CarriedAim, type LineEdit } from "./findingApply";
import { locateFinding } from "./findingLocation";
import { neighborOf } from "./findingSource";
import { carryAppliedPosition, type AppliedSuggestion } from "./proposalUndo";
import { isSjisMarkFinding } from "./sjisMarkFinding";
import { isAiFinding, pointsAtFirstTarget } from "./windowedTarget";

/** 製品が本文の1行を書き換えた記録 */
export interface StoredLineEdit {
  /** その本文を指す指摘か（置き場の表記と、呼ぶ側の道を照らす） */
  isSameFile: (file: string) => boolean;
  /** 書き換える前の本文（LF で区切った全文） */
  textBefore: string;
  /** 1始まりの行 */
  line: number;
  edit: LineEdit;
  time: string;
  /** 当てた・戻した指摘そのもの（編集者の提案など、置き場に無いものなら渡さない） */
  self?: { id: string; kind: "applied" | "undone"; aim: CarriedAim };
}

/** この書き換えのあとに、置き場へ足す控え */
export function aimsAfterLineEdit(views: readonly FindingView[], change: StoredLineEdit): FindingAim[] {
  const { line, edit, time, self } = change;
  if (edit.inserted.includes("\n") || edit.removed.includes("\n")) return [];
  const linesBefore = change.textBefore.split("\n");
  const lineBefore = linesBefore[line - 1];
  if (lineBefore === undefined) return [];
  const lineAfter =
    lineBefore.slice(0, edit.at) + edit.inserted + lineBefore.slice(edit.at + edit.removed.length);
  const before = neighborOf(change.textBefore, line, -1);
  const after = neighborOf(change.textBefore, line, +1);
  const aims: FindingAim[] = [];
  const add = (view: FindingView, aim: CarriedAim, applied?: FindingAim["applied"]): void => {
    aims.push({ findingId: view.id, time, hintLine: line, before, after, ...aimFields(aim), ...(applied ? { applied } : {}) });
  };

  for (const view of views) {
    if (!change.isSameFile(view.file) || isSjisMarkFinding(view)) continue;
    if (view.id === self?.id) {
      add(view, self.aim, self.kind === "applied" ? { at: edit.at, line: lineAfter } : undefined);
      continue;
    }
    if (view.status === "accepted" && view.applied) {
      const here =
        view.hintLine === line ||
        (view.applied.line === lineBefore && linesBefore.filter((text) => text === lineBefore).length === 1);
      if (!here) continue;
      const moved: AppliedSuggestion = { ...view, appliedAt: view.applied.at, appliedLine: view.applied.line };
      carryAppliedPosition(moved, lineBefore, lineAfter, edit);
      if (moved.appliedLine === view.applied.line || moved.appliedAt === undefined) continue;
      add(view, { ...view, original: moved.original, targetOffset: moved.targetOffset }, {
        at: moved.appliedAt,
        line: lineAfter,
      });
      continue;
    }
    if (view.status !== "pending") continue;
    const carried = carryPending(view, change.textBefore, line, lineBefore, edit);
    if (carried) add(view, carried);
  }
  return aims;
}

/** まだ決めていない指摘を、書き換えた後の行へ写す。写せない・写す要が無ければ `undefined` */
function carryPending(
  view: FindingView,
  textBefore: string,
  line: number,
  lineBefore: string,
  edit: LineEdit
): CarriedAim | undefined {
  // 直す語の無い指摘と、どの語か決められない指摘は写さない
  if (view.target === "" || view.targetOffset === -1) return undefined;
  // 書き換えた行に原文の無い指摘は、ここで終わる（全文を探し直すのは、残ったものだけ）
  if (originalStartIn(lineBefore, view) === -1) return undefined;
  const where = locateFinding(view, textBefore);
  // 行が書き換わっている指摘（作者の手直し）は、ここで写すと手直しを無かったことにする
  if (where.status !== "found" && where.status !== "moved") return undefined;
  if (where.line !== line) return undefined;
  // 1.17.1 までの記録は、最初の語を指すと言い切れるものだけ（写すと言い切ったことになる）
  if (!pointsAtFirstTarget({ ...view, note: view.message, filePath: view.file }, [lineBefore])) return undefined;
  const carried = carryFindingOverEdit(lineBefore, edit, view);
  /*
    書き換えが原文に届いていなければ、置き場の原文のままで当たる。写せないもの（重なる・前に同じ句が
    できた）は控えない——元の原文のままなら、次に開いたときも今までどおり断る
  */
  if (carried.kind !== "carried") return undefined;
  if (comparesWholeLine(carried)) return carried;
  /*
    行を持たない指摘（同じ語が行に1つだけ）は、行を持たないまま写す。作者がその行のほかの所を
    直しても、今までどおり当たる・外れる。**書き換えで同じ語や同じ形が行に増えたときだけ行を持たせる**
    ——原文だけでは、どの語か決められなくなっている
  */
  const lineAfter =
    lineBefore.slice(0, edit.at) + edit.inserted + lineBefore.slice(edit.at + edit.removed.length);
  const aim = { original: carried.original, target: view.target, suggestion: view.suggestion };
  const at = lineAfter.indexOf(aim.original) + targetOffsetIn(aim);
  const mixed = isAiFinding(view.label, view.message)
    ? aimIsAmbiguous(aim, [lineAfter])
    : detectionLineOf(lineAfter, at, view.target, view.suggestion).lineAtDetection !== undefined;
  return mixed ? { ...carried, lineAtDetection: lineAfter } : carried;
}

/**
 * 戻した指摘の、戻したあとの行での指す所。**入れ直した位置は分かっている**ので、探さずに決める。
 * 原文がその位置でそのまま当たるなら原文は替えない（番号・見え方を変えない）
 *
 * @param at 直す語を入れ直した位置（`line` の中）
 */
export function aimAfterUndo(
  aim: CarriedAim & { target: string; suggestion: string },
  line: string,
  at: number
): CarriedAim {
  const { original, target, targetOffset, lineAtDetection, suggestion } = aim;
  const whole: CarriedAim = { original: line, targetOffset: at };
  if (targetOffset !== undefined) return whole;
  const start = originalStartIn(line, { original, target });
  if (start === -1 || start + targetOffsetIn({ original, target }) !== at) return whole;
  if (lineAtDetection !== undefined) return { original, lineAtDetection: line };
  return aimIsAmbiguous({ original, target, suggestion }, [line]) ? whole : { original };
}

/** 無い欄は書かない */
function aimFields(aim: CarriedAim): CarriedAim {
  return {
    original: aim.original,
    ...(aim.targetOffset === undefined ? {} : { targetOffset: aim.targetOffset }),
    ...(aim.lineAtDetection === undefined ? {} : { lineAtDetection: aim.lineAtDetection }),
  };
}
