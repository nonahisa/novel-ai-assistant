import { relocateQuote } from "./relocateQuote";
import { normalizeForComparison } from "./groundedEvidence";
import { isRepetitionGone } from "./repetitionFinding";
import type { Finding, FindingView } from "../models/finding";
import { comparesWholeLine, originalStartIn, wordRemains } from "../models/targetOffset";

/**
 * 残しておいた指摘が、いまの本文のどこに在るかを決め直す（設計書6.96.3）。
 *
 * **行番号を鍵にしない。** 保存してある `hintLine` は検知した日のもので、
 * 三日ぶん書き足されればもう当てにならない。開くたびに `original` を
 * 本文から探し直し、前後の本文（`before` / `after`）で候補を絞る。
 *
 * **結末は3つしかない**——見つかった・動いた・消えた。当て推量で
 * 「たぶんこの辺」に置く道は作らない。存在しない場所を指す指摘は、
 * 押しても関係ない行へ飛ぶだけで、作者の時間を奪う（6.96.6）。
 */

export type FindingLocationStatus =
  /** 保存してあった行に、そのまま在った */
  | "found"
  /** 別の行へ動いていた。位置を更新して出す（作者には黙っていてよい） */
  | "moved"
  /**
   * 位置の欄のある指摘（`targetOffset`。原文が行ぜんたい）・検知したときの行を持つ指摘
   * （`lineAtDetection`）の行が書き換わったが、直す語は
   * まだその行に残っている。**捨てずに並べ、当てるのは断る**——行を1字直しただけで「直した」に
   * なって消えると、残った語を直す手がかりが無くなる。どの語かはもう決められない
   */
  | "changed"
  /** 本文のどこにも無い。**その指摘は捨てる** */
  | "lost";

export type FindingLocation =
  | { status: "found" | "moved" | "changed"; line: number }
  | { status: "lost" };

/** 位置を決めるのに見る欄 */
type PlacedFinding = Pick<Finding, "hintLine" | "original" | "before" | "after"> &
  Partial<Pick<Finding, "target" | "targetOffset" | "lineAtDetection">> &
  Pick<FindingView, "carriedLine" | "gone" | "twinPlace">;

/**
 * 指摘の現在位置。同語反復は、引いた文が残っていても、挙げた語の重なりが無くなれば「消えた」にする。
 *
 * @param finding 残してあった指摘
 * @param text いまの本文（そのファイルの全文）
 */
export function locateFinding(
  finding: PlacedFinding & Partial<Pick<Finding, "message">>,
  text: string
): FindingLocation {
  const place = placeFinding(finding, text);
  return place.status !== "lost" &&
    isRepetitionGone(text.split(/\r\n|\r|\n/u), place.line, finding.original, finding.message)
    ? { status: "lost" }
    : place;
}

/** 引いた文は在るが、挙げた語の重なりが無くなったので外す指摘か（控えから並べ直さない） */
export function isSettledRepetition(finding: Finding, text: string): boolean {
  return placeFinding(finding, text).status !== "lost" && locateFinding(finding, text).status === "lost";
}

function placeFinding(finding: PlacedFinding, text: string): FindingLocation {
  if (finding.gone) return { status: "lost" };
  // 行を持つ指摘は、行ごと探す（短い窓で探すと、上に足された別の行の同じ語へ移る）
  const whole = comparesWholeLine(finding);
  const lines = text.split(/\r\n|\r|\n/u);
  // 製品の書き換えを写した指摘も、写した後の行がそのまま在れば、その行を指す
  const { carriedLine } = finding;
  const held = carriedLine !== undefined && lines.includes(carriedLine) ? carriedLine : undefined;
  const quote = finding.lineAtDetection ?? held ?? finding.original;
  // 一字違わず同じ行が1つだけなら、その行（探し直しは、後ろに書き足された別の行も「含む」と見る）
  // 読めなかった行の欄は空文字（`readLineAtDetection`）。空の行と同じと見ない
  const exact = (whole || held !== undefined) && quote !== "" ? lines.indexOf(quote) : -1;
  const nearest =
    exact !== -1 && exact === lines.lastIndexOf(quote)
      ? exact + 1
      : relocateQuote(text, quote, finding.hintLine, {
          before: finding.before,
          after: finding.after,
        });
  const found = nearest !== undefined && !finding.twinPlace && isElsewhere(lines, nearest, finding) ? undefined : nearest;
  // **原文が本文に無ければ「消えた」。** 作者が直したか、消したか、
  // 書き換えたか——どれであっても、もうその指摘に用は無い
  if (found === undefined) {
    const line = changedLineOf(finding, text);
    return line === undefined ? { status: "lost" } : { status: "changed", line };
  }
  // 行の頭や終わりに書き足されただけでも当てられない
  const lineText = lines[found - 1] ?? "";
  if (whole && lineText !== quote) return { status: "changed", line: found };
  // 記号の連なりの途中にしか当たらない（「…と」を手で「……と」に直した）。当てる側と同じ照らし方
  if (lineText.includes(finding.original) && originalStartIn(lineText, finding) === -1) {
    return wordRemains(lineText, finding.target ?? "")
      ? { status: "changed", line: found }
      : { status: "lost" };
  }
  return {
    status: found === finding.hintLine ? "found" : "moved",
    line: found,
  };
}

/** 指した所の前後の行から何行までを、作者が行を足しただけと見るか（空行は数えない） */
const PLACE_REACH = 3;

/**
 * 見つけた行が、指した所とは別の所か（指した所からは、文がもう消えている）。
 *
 * 同じ文が2か所にあり、指した側だけを作者が手で消すと、探し直しは残した側を指す。そのまま［適用］すると、
 * 作者が残した文を書き換える（作者の知らせ 2026-12-28）。**別の所だと言い切れるときだけ true**：
 *
 * - 検知したときの前後の行が今も続いて（間は1行まで）在るのに、見つけた行がその間に無い
 * - 前後の片方だけが在り、見つけた行がその近くにも、記録した行番号にも無い
 *
 * 前後とも書き直されていれば決められないので、今までどおり近さで決めた行を採る。
 */
export function isElsewhere(
  lines: readonly string[],
  line: number,
  finding: Pick<Finding, "hintLine" | "before" | "after">
): boolean {
  const before = normalizeForComparison(finding.before);
  const after = normalizeForComparison(finding.after);
  if (before === "" && after === "") return false;
  const filled = lines.flatMap((content, index) => {
    const normalized = normalizeForComparison(content);
    return normalized === "" ? [] : [{ line: index + 1, content: normalized }];
  });
  const at = filled.findIndex((one) => one.line === line);
  if (at === -1) return false;
  const fits = (content: string, index: number): boolean => content !== "" && filled[index]?.content === content;
  const beforeFits = fits(before, at - 1);
  const afterFits = fits(after, at + 1);
  if ((beforeFits || before === "") && (afterFits || after === "")) return false;
  if (before !== "" && after !== "") {
    const isPlace = (index: number): boolean =>
      fits(before, index) && (fits(after, index + 1) || fits(after, index + 2));
    if (filled.some((_, index) => isPlace(index))) return true;
  }
  if (beforeFits || afterFits || line === finding.hintLine) return false;
  const befores = filled.flatMap((one, index) => (one.content === before ? [index] : []));
  const afters = filled.flatMap((one, index) => (one.content === after ? [index] : []));
  if (befores.length === 0 && afters.length === 0) return false;
  return !(
    befores.some((index) => at > index && at - index <= PLACE_REACH) ||
    afters.some((index) => index > at && index - at <= PLACE_REACH)
  );
}

/**
 * 行ぜんたいで照らす指摘（位置の欄・検知したときの行）の行が書き換わったとき、直す語の残っている行。無ければ `undefined`。
 *
 * 記録した行を先に見る。上に行が足されていることもあるので、そこに語が無ければ、前後の行が
 * 検知したときと同じ行（`before`・`after`）を近い順に見る。
 */
function changedLineOf(
  finding: Parameters<typeof locateFinding>[0],
  text: string
): number | undefined {
  const { target } = finding;
  // `-1`（どの語か決められない）は原文が行ぜんたいではない。原文が消えたら、作者が直したと読む
  if (!comparesWholeLine(finding) || !target) return undefined;
  const lines = text.split(/\r\n|\r|\n/u);
  const holds = (line: number): boolean => wordRemains(lines[line - 1] ?? "", target);
  if (holds(finding.hintLine)) return finding.hintLine;
  if (finding.before === "" || finding.after === "") return undefined;
  const near: number[] = [];
  // 前後の行は、空行を飛ばした隣（`findingSource.ts` の `neighborOf` と同じ）
  const filled = lines.flatMap((content, index) => (content.trim() ? [index + 1] : []));
  for (let at = 1; at < filled.length - 1; at += 1) {
    if (lines[filled[at - 1] - 1] !== finding.before) continue;
    if (lines[filled[at + 1] - 1] !== finding.after) continue;
    if (holds(filled[at])) near.push(filled[at]);
  }
  near.sort((a, b) => Math.abs(a - finding.hintLine) - Math.abs(b - finding.hintLine));
  return near[0];
}

/**
 * 残してあった指摘を、いまの本文の位置つきで並べ直す。
 *
 * **消えたものは返さない。** 呼び出し側が「捨てる」を忘れないように、
 * ここで落としきる。
 *
 * @param texts ファイル（`Finding.file` と同じ表記）→ その全文。
 *   **鍵は `findingFileKey`（`core/findingSource.ts`）で作る。**
 *   作品フォルダーからの相対パスで、区切りは `/` である。自前で
 *   組むと Windows の `\` が混ざり、**1件も一致しないのにエラーも
 *   出ない**（下のとおり、知らないファイルの指摘は黙って返らない）。
 *   **本文の読み込みは呼び出し側の仕事**である（`core` から
 *   `vscode` を触らないため）。ここに無いファイルの指摘は、位置を
 *   確かめようがないので**返さない**——「消えた」のではなく
 *   「まだ見ていない」だけなので、ファイルのほうからは消さない。
 */
export function locateFindings<T extends Finding>(
  findings: readonly T[],
  texts: ReadonlyMap<string, string>
): Array<T & { line: number; located: FindingLocationStatus }> {
  const located: Array<T & { line: number; located: FindingLocationStatus }> =
    [];
  for (const finding of findings) {
    const text = texts.get(finding.file);
    if (text === undefined) continue;
    const where = locateFinding(finding, text);
    if (where.status === "lost") continue;
    located.push({ ...finding, line: where.line, located: where.status });
  }
  // **話数 → 行の順**（6.96.5）。同じファイルなら行だけで並ぶ
  return located.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line
  );
}
