/**
 * 製品が1行を書き換えたときの、置き場（`findings.jsonl`）の控え（設計書6.8.9・6.96.5）。
 * `vscode` に触らない——拡張機能と MCP の取り込みが同じものを通る。
 *
 * ## なぜ要るか
 *
 * 置き場の指摘は検知したときの行を持ち、行が一字でも違えば当てない。当てた書き換えの控え
 * （`lineEditJournal.ts`）は起動のあいだしか無いので、同じ語が並ぶ行で1つ当てて VS Code を
 * 起こし直すと、残りの指摘が「書き換えられています」で断られていた。行を書き換えたのは製品
 * 自身なのに、ディスクの上では作者の手直しと見分けが付かなかった。
 *
 * ## 控えは書き換え1回につき1行。指す所は、読むときに計算する
 *
 * 指摘ごとに控えると、1行に60個並ぶ行で置き場が 8.8MB になった。書き換えそのものだけを
 * 残し（`editLineOf`）、読むときに順にたどる（`resolveStoredFindings`）。写す計算は起動の
 * あいだの控え・提案パネルの行と同じもの（`walkOverEdit`・`carryAppliedPosition`・`aimAfterUndo`）。
 *
 * ## 行は、行番号ではなく文で見分ける
 *
 * つなぐのは、指摘の行と書き換える前の行が一字違わず同じときだけ。作者が上に行を足して行番号が
 * ずれても追え、同じ行番号に来た別の行へは乗らない。写した指摘は書き換えた後の行ぜんたいを持ち、
 * いまの行が一字でも違えば当てない（`originalStartIn`）。**決められないときは、写さずに断る。**
 *
 * ## 置き場の並びに頼らない
 *
 * 2台の追記が混ざると、行の順は起きた順と限らない。時刻で並べ、欠け・入れ替わりで文がつながらな
 * ければ、そこで止まる（断るだけで、別の語へ当てない）。
 */

import {
  lineBeforeOf,
  resolveFindings,
  type FindingAppliedPlace,
  type FindingEdit,
  type FindingLine,
  type FindingView,
} from "../models/finding";
import {
  aimIsAmbiguous,
  comparesWholeLine,
  detectionLineOf,
  originalStartIn,
  targetOffsetIn,
  wordRemains,
} from "../models/targetOffset";
import { carriedAimOf, walkOverEdit, type CarriedAim, type LineEdit, type LineStep, type LineWalk } from "./findingApply";
import { appliedByOf } from "./appliedFindings";
import { locateFinding } from "./findingLocation";
import { lineAmongTwins, neighborOf } from "./findingSource";
import { JOURNAL_SINCE_SLACK_MS, LineEditJournal, lineAfterEdit, storedAimIsSure } from "./lineEditJournal";
import { pathKeyForComparison } from "./pathText";
import { carryAppliedPosition, type AppliedSuggestion } from "./proposalUndo";
import { isSjisMarkFinding } from "./sjisMarkFinding";
import { isAiFinding } from "./windowedTarget";

/** 製品が本文の1行を書き換えた記録（控えを作る材料） */
export interface StoredLineEdit {
  /** 書き換えた本文（`Finding.file` と同じ表記） */
  file: string;
  /** その本文を指す指摘か（置き場の表記と照らす） */
  isSameFile: (file: string) => boolean;
  /** 書き換える前の本文（LF で区切った全文） */
  textBefore: string;
  /** 1始まりの行 */
  line: number;
  edit: LineEdit;
  time: string;
  /** 当てた・戻した指摘（編集者の提案など、置き場に無いものなら渡さない） */
  by?: FindingEdit["by"];
}

/**
 * この書き換えのあとに、置き場へ足す1行。その行を指す指摘が1つも無ければ `undefined`
 * （置き場を太らせない。名前の付け替えは、置き場に残さない直しが何百行にもなる）。
 *
 * @param lines いまの置き場の行
 */
export function editLineOf(lines: readonly FindingLine[], change: StoredLineEdit): FindingEdit | undefined {
  const { textBefore, line, edit, time, by } = change;
  if (/[\r\n]/u.test(edit.inserted + edit.removed) || edit.inserted === edit.removed) return undefined;
  const linesBefore = textBefore.split("\n");
  const lineBefore = linesBefore[line - 1];
  if (lineBefore === undefined || !lineBefore.startsWith(edit.removed, edit.at)) return undefined;
  const twin = linesBefore.filter((other) => other === lineBefore).length > 1;
  const windowed = windowedIds(lines);
  const targets: Record<string, number> = {};
  let concerned = false;

  for (const view of resolveStoredFindings(lines)) {
    if (!change.isSameFile(view.file) || isSjisMarkFinding(view)) continue;
    // 重なって写せなかった指摘は、位置を書かない。書き換えが戻って行が元の形になれば、読む側が追い直す
    if (view.id === by?.id || (view.overlapped && view.carriedLine === lineBefore && !twin)) {
      concerned = true;
      continue;
    }
    const place = placeOnLine(view, textBefore, line, lineBefore, twin);
    if (place === undefined) continue;
    concerned = true;
    if (twin || windowed.has(view.id) || place === -1) targets[view.id] = place;
  }
  if (!concerned) return undefined;
  const after = lineAfterEdit(lineBefore, edit);
  const same = twin || linesBefore.some((other, index) => other === after && index !== line - 1);
  return {
    time,
    file: change.file,
    line,
    at: edit.at,
    removed: edit.removed,
    inserted: edit.inserted,
    after,
    ...(by ? { by } : {}),
    ...(twin ? { twin: true as const } : {}),
    ...(Object.keys(targets).length > 0 ? { targets } : {}),
    ...(same
      ? { beside: { before: neighborOf(textBefore, line, -1), after: neighborOf(textBefore, line, 1) } }
      : {}),
  };
}

/** 行ぜんたいを持たずに記録された指摘の番号。書き換える前の行の文だけでは、どの語か言い切れない */
function windowedIds(lines: readonly FindingLine[]): Set<string> {
  const ids = new Set<string>();
  for (const line of lines) {
    if (line.kind !== "finding") continue;
    if (comparesWholeLine(line)) ids.delete(line.id);
    else ids.add(line.id);
  }
  return ids;
}

/**
 * その指摘の直す語（当て終えたものは、入れた字）が、書き換える前の行のどこに在るか。
 * この行の指摘でなければ `undefined`、この行かもしれないが決められなければ `-1`。
 */
function placeOnLine(
  view: FindingView,
  text: string,
  line: number,
  lineBefore: string,
  twin: boolean
): number | undefined {
  const { applied } = view;
  if (view.status === "accepted") {
    if (!applied || applied.line !== lineBefore) return undefined;
    if (!twin) return applied.at;
  } else {
    if (view.status !== "pending" || view.target === "") return undefined;
    if (view.carriedLine !== undefined && view.carriedLine !== lineBefore) return undefined;
    // どの語か決められない指摘は、決められないまま後ろの行へ送る
    if (view.targetOffset === -1) return view.carriedLine === undefined ? undefined : -1;
    if (originalStartIn(lineBefore, view) === -1) return undefined;
  }
  if (twin && (applied || view.carriedLine !== undefined || comparesWholeLine(view))) {
    const here = lineAmongTwins(text, lineBefore, view);
    if (here === undefined) return -1;
    if (here !== line) return undefined;
    if (applied) return applied.at;
  } else {
    const where = locateFinding(view, text);
    // 行が書き換わっている指摘（作者の手直し）は、ここで写すと手直しを無かったことにする
    if ((where.status !== "found" && where.status !== "moved") || where.line !== line) return undefined;
  }
  // 1.17.1 までの記録は、最初の語を指すと言い切れるものだけ（写すと言い切ったことになる）
  if (!storedAimIsSure(view, text, line, new LineEditJournal(), undefined)) {
    return view.suspectLine === lineBefore ? -1 : undefined;
  }
  return placeIn(lineBefore, view);
}

/** 指す所が、その行の何文字目か */
function placeIn(line: string, aim: CarriedAim & { target: string }): number {
  const start = originalStartIn(line, aim);
  const offset = targetOffsetIn(aim);
  return start === -1 || offset === -1 ? -1 : start + offset;
}

interface StoredStep extends LineStep {
  entry: FindingEdit;
  /** 置き場の何行目か（時刻が同じときの順） */
  order: number;
  time: number;
}

/**
 * 置き場の行を読んで、指摘のいまの状態にする。**置き場を読む側はみなここを通す**
 * （`resolveFindings` だけでは、製品が書き換えた行の指摘が、書き換える前の行を指したままになる）。
 */
export function resolveStoredFindings(lines: readonly FindingLine[]): FindingView[] {
  const byFile = stepsByFile(lines);
  const records = new Map<string, FindingRecord>();
  lines.forEach((line, order) => {
    if (line.kind !== "finding") return;
    const record = records.get(line.id) ?? { order, places: [] };
    const { hintLine, before, after, time } = line;
    record.order = order;
    record.places.push({ hintLine, before, after, time: Date.parse(time), order });
    records.set(line.id, record);
  });
  return resolveFindings(lines).map((view) =>
    followEdits(view, records.get(view.id) ?? { order: 0, places: [] }, byFile.get(fileKeyOf(view.file)))
  );
}

/** 指摘の、置き場での記録 */
interface FindingRecord {
  /** 置き場の何行目か（最後の記録） */
  order: number;
  /**
   * 同じ番号の記録を全部。同じ語の指摘は行が違っても番号が同じになる（`findingId`）ので、
   * 最後の記録が、当てた行のものとは限らない
   */
  places: Array<Pick<FindingView, "hintLine" | "before" | "after"> & { time: number; order: number }>;
}

/**
 * 控えに前後の行が無いときの、当てた行の前後の行。行番号の合う記録があればそれを、どの記録も同じなら
 * それを使う。**別の行の記録かもしれなければ使わない**（両方とも空。同じ文の行があれば断る）
 */
function besideOf(index: StepIndex, { places }: FindingRecord, line: number): Beside {
  const [first] = places;
  const place =
    places.filter(({ hintLine }) => hintLine === line).at(-1) ??
    (places.every(({ before, after }) => before === first.before && after === first.after) ? first : undefined);
  if (!place) return { before: "", after: "" };
  return carryBeside(index, firstLater(index.steps, isAfter(place)), place);
}

/**
 * 前後の行も、製品が書き換えていればその後の文にする（そのままだと、隣の行を直しただけで
 * 同じ文の行を見分けられなくなる）。同じ文の行がほかにもある書き換えは、隣の行のものとは限らない
 */
function carryBeside({ steps, byLine }: StepIndex, from: number, beside: Beside): Beside {
  const carry = (text: string): string => {
    let now = text;
    for (let at = firstFrom(byLine.get(now), from); at !== Infinity; at = firstFrom(byLine.get(now), at + 1)) {
      if (!steps[at].entry.twin) now = steps[at].lineAfter;
    }
    return now;
  };
  return { before: carry(beside.before), after: carry(beside.after) };
}

type Beside = NonNullable<FindingEdit["beside"]>;

/**
 * 片づけで残す控え。**残っている指摘のどれかが、この先もたどるかもしれないもの**だけ：
 * 同じ本文の指摘があり、その検知（余裕つき。`JOURNAL_SINCE_SLACK_MS`）より後のものと、残っている
 * 指摘そのものを当てた・戻したもの。
 */
export function neededEdits(lines: readonly FindingLine[]): Set<FindingEdit> {
  const oldest = new Map<string, number>();
  const ids = new Set<string>();
  for (const line of lines) {
    if (line.kind !== "finding") continue;
    ids.add(line.id);
    const key = fileKeyOf(line.file);
    const time = Date.parse(line.time);
    // 検知した時刻の読めない指摘は、控えをたどらない
    if (!Number.isNaN(time)) oldest.set(key, Math.min(time, oldest.get(key) ?? time));
  }
  return new Set(
    lines.filter(
      (line): line is { kind: "edit" } & FindingEdit =>
        line.kind === "edit" &&
        ((line.by !== undefined && ids.has(line.by.id)) ||
          Date.parse(line.time) >= (oldest.get(fileKeyOf(line.file)) ?? Infinity) - JOURNAL_SINCE_SLACK_MS)
    )
  );
}

/**
 * 本文1つぶんの控え（時刻の順）と、その索引。**指摘ごとに全部をなめない**——指摘と控えが1,000件ずつで
 * まとめて当てると、読み直しだけで3倍遅くなった。どの索引も、`steps` の添え字を小さい順に持つ
 */
interface StepIndex {
  steps: StoredStep[];
  /** 書き換える前の行の文 → その行を書き換えた控え */
  byLine: Map<string, number[]>;
  /** 番号 → その指摘を当てた・戻したか、位置を書いてある控え */
  byId: Map<string, number[]>;
  /** 書き換えた行番号 → 控え（`suspectLineOf` だけが使う） */
  byLineNumber: Map<number, number[]>;
}

function stepsByFile(lines: readonly FindingLine[]): Map<string, StepIndex> {
  const grouped = new Map<string, StoredStep[]>();
  lines.forEach((line, order) => {
    if (line.kind !== "edit") return;
    const step: StoredStep = {
      entry: line,
      order,
      time: Date.parse(line.time),
      lineBefore: lineBeforeOf(line),
      edit: { at: line.at, removed: line.removed, inserted: line.inserted },
      lineAfter: line.after,
    };
    pushTo(grouped, fileKeyOf(line.file), step);
  });
  const byFile = new Map<string, StepIndex>();
  for (const [key, steps] of grouped) {
    steps.sort((a, b) => a.time - b.time || a.order - b.order);
    const index: StepIndex = { steps, byLine: new Map(), byId: new Map(), byLineNumber: new Map() };
    steps.forEach(({ lineBefore, entry }, at) => {
      pushTo(index.byLine, lineBefore, at);
      pushTo(index.byLineNumber, entry.line, at);
      if (entry.by) pushTo(index.byId, entry.by.id, at);
      for (const id in entry.targets) if (id !== entry.by?.id) pushTo(index.byId, id, at);
    });
    byFile.set(key, index);
  }
  return byFile;
}

function pushTo<K, V>(into: Map<K, V[]>, key: K, value: V): void {
  const list = into.get(key);
  if (list) list.push(value);
  else into.set(key, [value]);
}

/** 小さい順の並びの中で、`from` 以上の最初のもの。無ければ `Infinity` */
function firstFrom(list: readonly number[] | undefined, from: number): number {
  if (!list) return Infinity;
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle] < from) low = middle + 1;
    else high = middle;
  }
  return list[low] ?? Infinity;
}

/** 何千行もが同じ数十の本文を指すので、表記ごとに1度だけ直す */
const fileKeys = new Map<string, string>();
function fileKeyOf(file: string): string {
  let key = fileKeys.get(file);
  if (key === undefined) {
    if (fileKeys.size > 5000) fileKeys.clear();
    key = pathKeyForComparison(file.split("\\").join("/"));
    fileKeys.set(file, key);
  }
  return key;
}

/** 控えをたどっている途中の、指摘1件のいま */
interface Trail {
  /** この指摘の行の、いまの文。行ぜんたいを持たない指摘は、最初の控えに会うまで分からない */
  line?: string;
  walk?: LineWalk;
  applied?: FindingAppliedPlace;
  /** 最後に、この指摘そのものを当てたか戻したか */
  act?: "applied" | "undone";
  /** どの行・どの語か決められなくなった */
  unsure: boolean;
  hintLine: number;
  /** その行の前後の行。同じ文の行を見分けるのに使う。分からなければ両方とも空 */
  beside: Beside;
  /** この番号の記録が、どれも同じ行のもの */
  alone: boolean;
}

function followEdits(view: FindingView, record: FindingRecord, index: StepIndex | undefined): FindingView {
  const edited = view.status === "accepted" && view.decision?.edited === true;
  // 直す語の無い指摘と、どの語か決められない記録は写さない（当てた控えがあるものは、控えの位置で決まる）
  if (view.target === "" || (view.targetOffset === -1 && !edited) || isSjisMarkFinding(view)) return view;
  const born = Date.parse(view.time);
  if (!index || Number.isNaN(born)) return edited ? refusingUndo(view) : view;
  // 検知し直した指摘には、検知より前の書き換えを重ねない。同じミリ秒なら、置き場に後から書いたほうが後
  const { steps } = index;
  const later = firstLater(steps, isAfter({ time: born, order: record.order }));
  const own = index.byId.get(view.id);
  /*
    控えを残して「採った」ものは、**当てた控えが検知より前でも、そこからたどる**。当てたあとに検知し直すと、
    別の行の同じ語が同じ番号で記録され、指摘の行はそちらを指している。当てた所は控えのほうが確か
  */
  const start = edited ? Math.min(later, firstApplied(steps, own, view.id)) : later;

  const raw = carriedAimOf(view);
  const whole = comparesWholeLine(view) ? view.lineAtDetection ?? view.original : undefined;
  const trail: Trail = {
    unsure: false,
    hintLine: view.hintLine,
    beside: { before: view.before, after: view.after },
    alone: record.places.every(({ hintLine }) => hintLine === view.hintLine),
    ...(whole === undefined ? {} : { line: whole, walk: { aim: raw, start: { line: whole, aim: raw } } }),
  };
  let moved = false;
  let besideFrom = start;
  for (let at = start; ; at += 1) {
    // この指摘に関わる次の控え：番号が書いてあるか、いまの行を書き換えたもの
    at = Math.min(firstFrom(own, at), trail.line === undefined ? Infinity : firstFrom(index.byLine.get(trail.line), at));
    if (at === Infinity) break;
    const step = steps[at];
    const self = step.entry.by?.id === view.id;
    const took = self ? stepOnSelf(view, trail, step) : stepOnLine(view, trail, step);
    if (!took) continue;
    moved = true;
    trail.hintLine = step.entry.line;
    if (step.entry.beside || self) {
      trail.beside = step.entry.beside ?? besideOf(index, record, step.entry.line);
      besideFrom = at + 1;
    }
  }
  if (moved) trail.beside = carryBeside(index, besideFrom, trail.beside);
  const suspectLine = whole === undefined ? suspectLineOf(view, index, later, born) : undefined;
  const placed = settle(view, trail, moved, edited);
  return suspectLine === undefined ? placed : { ...placed, suspectLine };
}

/** 当てた控えが欠けた。文脈だけで探すと別の行の同じ字を戻すので、［戻す］は断る（「当てたもの」に並ばない） */
function refusingUndo(view: FindingView): FindingView {
  return { ...view, targetOffset: -1 };
}

/** この指摘を当てた最初の控え。無ければ `Infinity` */
function firstApplied(steps: readonly StoredStep[], own: readonly number[] | undefined, id: string): number {
  return own?.find((at) => steps[at].entry.by?.id === id && steps[at].entry.by?.act === "applied") ?? Infinity;
}

/** その時刻・その置き場の行より後に書いた控えか */
const isAfter =
  (from: { time: number; order: number }) =>
  (step: StoredStep): boolean =>
    step.time > from.time || (step.time === from.time && step.order > from.order);

/** 並びの中で、検知より後の最初の控え（`isLater` は並びの途中で一度だけ替わる） */
function firstLater(steps: readonly StoredStep[], isLater: (step: StoredStep) => boolean): number {
  let low = 0;
  let high = steps.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (isLater(steps[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** この指摘そのものを当てた・戻した書き換え。**位置は控えに書いてある**ので、たどった結果より確か */
function stepOnSelf(view: FindingView, trail: Trail, step: StoredStep): boolean {
  const { entry, edit, lineBefore, lineAfter } = step;
  const applying = entry.by?.act === "applied";
  const [from, to] = applying ? [view.target, view.suggestion] : [view.suggestion, view.target];
  trail.act = entry.by?.act;
  trail.line = lineAfter;
  trail.applied = undefined;
  // 番号は合うのに字が違う。何をした控えか分からないので、当てるのも戻すのも断る
  trail.unsure = edit.removed !== from || edit.inserted !== to;
  if (trail.unsure) return true;
  const { target } = view;
  if (applying) {
    const found = aimAt(view, trail.walk?.brokenAt ? undefined : trail.walk?.aim, lineBefore, edit.at);
    /*
      同じ語が並ぶ行で当てた指摘は、検知したときと同じく行も持つ。同じ番号の指摘がほかの行にもあると
      置き場に残るのは後の行の記録だけで、行が無いと、検知し直した別の語と見分けられない（`reopenApplied`）
    */
    const aim: CarriedAim =
      comparesWholeLine(found) || isAiFinding(view.label, view.message)
        ? found
        : { ...found, ...detectionLineOf(lineBefore, edit.at, view.target, view.suggestion) };
    trail.walk = { aim, start: { line: lineBefore, aim } };
    trail.applied = { at: edit.at, line: lineAfter };
    return true;
  }
  const last = trail.walk?.aim ?? carriedAimOf(view);
  const aim = carriedAimOf(aimAfterUndo({ ...last, target, suggestion: view.suggestion }, lineAfter, edit.at));
  trail.walk = { aim, start: { line: lineAfter, aim } };
  return true;
}

/** `at` の語を指す形。たどった形・検知したときの形がその位置に合えばそれを、合わなければ行ぜんたいを使う */
function aimAt(view: FindingView, walked: CarriedAim | undefined, line: string, at: number): CarriedAim {
  const { target } = view;
  for (const aim of [walked, carriedAimOf(view), { original: view.original }]) {
    if (aim && placeIn(line, { ...aim, target }) === at) return carriedAimOf(aim);
  }
  return carriedAimOf({ original: line, targetOffset: at });
}

/** 同じ行の別の書き換え。この指摘の行でなければ `false` */
function stepOnLine(view: FindingView, trail: Trail, step: StoredStep): boolean {
  const { entry, edit, lineBefore, lineAfter } = step;
  const { target } = view;
  const told = entry.targets?.[view.id];
  const onLine = trail.line === lineBefore;

  if (trail.applied) {
    if (!onLine || (entry.twin && told === undefined)) return false;
    if (entry.twin && told !== trail.applied.at) {
      trail.unsure = true;
      trail.applied = undefined;
      return true;
    }
    const row: AppliedSuggestion = {
      ...(trail.walk?.aim ?? carriedAimOf(view)),
      target,
      suggestion: view.suggestion,
      appliedAt: trail.applied.at,
      appliedLine: trail.applied.line,
    };
    carryAppliedPosition(row, lineBefore, lineAfter, edit);
    // 入れた字に重なる書き換えは写さない。行がつながらなくなるので、［戻す］は断る
    if (row.appliedAt === undefined || row.appliedLine !== lineAfter) return false;
    const aim = carriedAimOf(row);
    trail.walk = { aim, start: { line: lineAfter, aim } };
    trail.applied = { at: row.appliedAt, line: lineAfter };
    trail.line = lineAfter;
    return true;
  }

  // 同じ文の行がほかにもあり、この行の指摘とは書かれていない（別の行の指摘）
  if (told === undefined && (!onLine || entry.twin)) return false;
  if (told === -1) {
    trail.unsure = true;
    trail.line = lineAfter;
    return true;
  }
  if (told !== undefined && (!onLine || trail.unsure || !trail.walk)) {
    // 行ぜんたいを持たない指摘の最初の控え。または、間の控えが欠けたあとで位置を書いてある控え
    if (!lineBefore.startsWith(target, told)) return false;
    const aim = aimAt(view, undefined, lineBefore, told);
    trail.walk = { aim, start: { line: lineBefore, aim } };
    trail.unsure = false;
  }
  trail.line = lineAfter;
  if (trail.unsure || !trail.walk) return true;
  if (told !== undefined && !trail.walk.brokenAt && placeIn(lineBefore, { ...trail.walk.aim, target }) !== told) {
    // たどった位置と、書いた側が見ていた位置が食い違う
    trail.unsure = true;
    return true;
  }
  trail.walk = walkOverEdit(trail.walk, step, target);
  return true;
}

/** たどり終えた結果を、指摘の形にする */
function settle(view: FindingView, trail: Trail, moved: boolean, edited: boolean): FindingView {
  const { applied, walk, hintLine, unsure } = trail;
  if (edited) return applied ? appliedAt(view, trail, walk?.aim ?? view, applied) : refusingUndo(view);
  if (!moved) return view;
  const line = trail.line ?? "";
  const known = walk && !walk.brokenAt && !unsure ? walk.aim : undefined;
  if (view.status === "accepted") {
    /*
      控えを残さない「採った」：1.17.2 までのバージョンが当てたもの。新しいバージョンの控えをたどった行が
      分かっていれば、そこへ当てたと読む（本文の行と一字違わず同じときだけ戻せる）。分からなければ、
      今までどおり文脈で探す
    */
    if (appliedByOf(view.decision?.note ?? "") === undefined) return view;
    /*
      この番号の記録がほかの行にもある（表記ゆれは行が違っても番号が同じ）。古いバージョンが当てたのは
      そのどれかで、控えでたどった行とは限らない。新しいバージョンがこの指摘を当てた・戻した控えがあれば、
      そのあとの「採った」がどの行かは分からないので［戻す］を断る（たどった行と読むと、作者がもとから
      書いていた同じ文の行・手で打った字を戻す）。控えが無ければ、今までどおり文脈で探す
    */
    if (!trail.alone) return trail.act === undefined ? view : refusingUndo(view);
    if (applied) return appliedAt(view, trail, walk?.aim ?? view, applied);
    const at = known ? placeIn(line, { ...known, target: view.target }) : -1;
    if (!known || at === -1) return view;
    return appliedAt(view, trail, known, {
      at,
      line: lineAfterEdit(line, { at, removed: view.target, inserted: view.suggestion }),
    });
  }
  if (applied) {
    /*
      当てた控えが最後なのに、「採った」ままでない：1.17.2 までのバージョンで戻したか、判断の行が欠けた。
      戻した形の行を指す。いまの行が一字でも違えば当てないので、戻していなければ当たらない
    */
    const undone = lineAfterEdit(applied.line, { at: applied.at, removed: view.suggestion, inserted: view.target });
    return {
      ...view,
      ...trail.beside,
      hintLine,
      ...carriedAimOf({ original: undone, targetOffset: applied.at }),
      carriedLine: undone,
    };
  }
  if (!known) {
    /*
      直す語がもう行に無ければ、並べても直しようが無い。ただし、別の行の記録もある番号なら、元の原文の
      まま返してそちらを探させる（番号が行をまたいで同じになる。`findingId`）
    */
    if (!wordRemains(line, view.target)) return trail.alone ? { ...view, gone: true } : view;
    // 並べるが、当てるのは断る（`targetOffsetIn` が -1 を返す）
    return {
      ...view,
      ...trail.beside,
      hintLine,
      original: line,
      targetOffset: -1,
      lineAtDetection: comparesWholeLine(view) ? line : undefined,
      carriedLine: line,
      ...(!unsure && walk?.brokenAt ? { overlapped: true as const } : {}),
    };
  }
  /*
    書き換えが原文に届いておらず、直す語も行に1つだけのままなら、置き場の原文のままで当たる。
    作者がその行のほかの所を直しても、今までどおり当たる。当てて戻した指摘は別で、どの行かまで
    分かっている（同じ番号の指摘がほかの行にもあることがあり、原文だけで探すとそちらへ移る）
  */
  if (
    trail.act === undefined &&
    !comparesWholeLine(known) &&
    known.original === view.original &&
    line.indexOf(view.target) === line.lastIndexOf(view.target)
  ) {
    return { ...view, hintLine };
  }
  return { ...view, ...trail.beside, hintLine, ...carriedAimOf(known), carriedLine: line };
}

function appliedAt(view: FindingView, trail: Trail, aim: CarriedAim, applied: FindingAppliedPlace): FindingView {
  return { ...view, ...trail.beside, hintLine: trail.hintLine, ...carriedAimOf(aim), applied };
}

/**
 * 検知を書き終えるまでの間（`JOURNAL_SINCE_SLACK_MS`）に、検知した行を製品が書き換えていて、
 * 指す所がずれたか写せないなら、その書き換えた後の行。**断るためだけに使う**ので、行番号で引いてよい。
 * 決め方は起動のあいだの控え（`carryAroundDetection` が原文の在るときに断る条件）と同じ
 */
function suspectLineOf(view: FindingView, index: StepIndex, later: number, born: number): string | undefined {
  const near = (index.byLineNumber.get(view.hintLine) ?? [])
    .filter((at) => at < later)
    .map((at) => index.steps[at])
    .filter((step) => step.time >= born - JOURNAL_SINCE_SLACK_MS);
  const last = near.at(-1)?.lineAfter;
  if (last === undefined) return undefined;
  const journal = new LineEditJournal();
  for (const step of near) journal.record(view.file, view.hintLine, step.lineBefore, step.edit, step.time);
  const text = "\n".repeat(view.hintLine - 1) + last;
  const carried = journal.carry(view.file, { ...carriedAimOf(view), target: view.target, line: view.hintLine }, text);
  return carried.kind === "none" ? undefined : last;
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
