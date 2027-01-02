import { originalStartIn, targetOffsetIn, comparesWholeLine } from "../models/targetOffset";
import type { Finding, FindingView } from "../models/finding";
import { findingOriginalLine } from "./findingApply";
import { findingAppliesDirectly } from "./findingSource";
import type { FindingLocationStatus } from "./findingLocation";
import { locateFindingsCarrying, type LineEditJournal } from "./lineEditJournal";
import { findingLabelOf, findingToneClass } from "./sceneMemoRows";
import { isSjisMarkFinding } from "./sjisMarkFinding";

/**
 * 校正の波線を、本文のどこからどこまでに引くか（設計書6.25.15）。
 *
 * **［修正する］が当てる場所と同じ部品で決める**（`findingOriginalLine` → `originalStartIn` →
 * `targetOffsetIn`）。別に探すと、同じ語が並ぶ行で、線の付いた語と直る語が食い違う。
 * 決められないもの・行に一字違わず無いものには引かない——ずれた線は、無い線より分かりにくい。
 */
export interface FindingLine {
  /** 線を引く範囲（LF 区切りの本文の位置） */
  start: number;
  end: number;
  /** この範囲の字が変わったら引かない（画面が、打った分だけずらすときに見る） */
  from: number;
  to: number;
  /** 校正・メモパネルと同じ印の名前（`finding-typo` など） */
  tone: string;
}

type PlacedFinding = Finding & { line: number; located: FindingLocationStatus };

/** 位置の決まった指摘1件の線。引けなければ `undefined` */
export function findingLineOf(
  text: string,
  lines: readonly string[],
  lineStarts: readonly number[],
  finding: PlacedFinding
): FindingLine | undefined {
  // 行が書き換わっていて、どの語かを決められない（パネルには並ぶが、当てるのは断る）
  if (finding.located === "changed" || (finding.targetOffset ?? 0) < 0) return undefined;
  if (finding.original === "") return undefined;
  const lineStart = lineStarts[finding.line - 1];
  if (lineStart === undefined) return undefined;
  const tone = findingToneClass(findingLabelOf(finding));

  if (!findingAppliesDirectly(finding) || finding.target === "") {
    // 直す語の無い指摘（矛盾・逸脱など）は、引いた文の全体。引いた文は行をまたぐことがある
    const lineEnd = lineStart + lines[finding.line - 1].length;
    const at = text.indexOf(finding.original, lineStart);
    if (at === -1 || at > lineEnd) return undefined;
    // 同じ行に同じ文がもう1つある。どちらの話か決められない
    const again = text.indexOf(finding.original, at + 1);
    if (again !== -1 && again <= lineEnd) return undefined;
    const end = at + finding.original.length;
    return { start: at, end, from: at, to: end, tone };
  }

  const lineText = findingOriginalLine(lines, finding);
  if (lineText === undefined) return undefined;
  const inOriginal = targetOffsetIn(finding);
  if (inOriginal === -1) return undefined;
  const originalAt = lineStart + originalStartIn(lineText, finding);
  const start = originalAt + inOriginal;
  const end = start + finding.target.length;
  // 行ぜんたいで照らす指摘は、行のどこが変わっても（前後の改行が消えても）当たらなくなる
  return comparesWholeLine(finding)
    ? { start, end, from: lineStart - 1, to: lineStart + lineText.length + 1, tone }
    : { start, end, from: originalAt, to: originalAt + finding.original.length, tone };
}

/**
 * 1つの原稿の線を全部。前から順に返す。
 *
 * @param findings その原稿の、パネルに未処理で並ぶ指摘（`visibleFindings` を通したもの）
 * @param text いま画面へ送る本文（LF 区切り。未保存の字を含む）
 */
export function collectFindingLines(
  findings: readonly FindingView[],
  text: string,
  journal: LineEditJournal,
  journalFileOf: (file: string) => string | undefined
): FindingLine[] {
  // 「Shift_JIS に無い字」は〓そのものが目印なので、線は重ねない
  const wanted = findings.filter((finding) => !isSjisMarkFinding(finding));
  if (wanted.length === 0) return [];
  const texts = new Map(wanted.map((finding) => [finding.file, text]));
  const lines = text.split("\n");
  const lineStarts: number[] = [];
  let at = 0;
  for (const line of lines) {
    lineStarts.push(at);
    at += line.length + 1;
  }
  const found: FindingLine[] = [];
  for (const finding of locateFindingsCarrying(wanted, texts, journal, journalFileOf)) {
    const line = findingLineOf(text, lines, lineStarts, finding);
    if (line) found.push(line);
  }
  return found.sort((a, b) => a.start - b.start || a.end - b.end);
}
