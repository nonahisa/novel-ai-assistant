import { lfLinesOf } from "./comparedLines";
import { applyFindingToText, carriedAimOf, walkOverEdit, type CarriedAim, type LineEdit, type LineWalk } from "./findingApply";
import { isSettledRepetition, locateFindings, type FindingLocationStatus } from "./findingLocation";
// 鍵は百分率符号を解いてから比べる（ブラウザ版の日本語の名前で、書く側と引く側が食い違わないように）
import { pathKeyForComparison } from "./pathText";
import type { Finding, FindingView } from "../models/finding";
import { comparesWholeLine, originalStartIn } from "../models/targetOffset";
import { positionAfterOneEdit } from "./proposalUndo";
import { lineAmongTwins } from "./findingSource";
import { isAiFinding, pointsAtFirstTarget } from "./windowedTarget";

/**
 * このパソコンで当てた「1行の中の書き換え」の控え（設計書6.96.5。同じ行に指摘・提案が
 * 2件あるとき）。`vscode` に触らない——モバイル版も同じ部品を呼ぶ。
 *
 * ## なぜ要るか
 *
 * 指摘と提案は、置き場（`findings.jsonl`）と台帳（`proposals.jsonl`）に**検知した日の
 * 原文**で残り、並べ直すたびにディスクから読み直す。同じ行の片方を当てると、もう片方の
 * 原文が本文から消え、並べ直しで「消えた」として外れていた（モバイル版の実機 2026-12-08：
 * 編集者の提案「姉→兄」を採ったら、同じ行の AI の指摘「がが→が」が外れ、「がが」が残った）。
 *
 * 置き場・台帳の原文は**書き換えない**（記録の形を変えると編集部との行き来や番号が
 * 噛み合わなくなる）。代わりに、当てた書き換えをここへ控え、原文が見つからないときだけ
 * **書き換えた位置から計算して**写し直す（`carryFindingOverEdit`。探し直さない。実装ルール3）。
 *
 * ## 写すのは、控えの後に誰もその行へ手を入れていないときだけ
 *
 * 最後に控えた書き換えの後の行と、いまの本文のその行が一字違わず同じこと。作者が手で文を
 * 直したあとは写さない——検知したときと違う文脈の字を書き換えるおそれがある。今までどおり
 * 外れる（作者が直したと読む）。
 *
 * ## 控えはこの起動のあいだだけ
 *
 * 起こし直すと空になる。そのあとは、置き場に足した書き換えの控え（`findingEdits.ts`）で当てる。
 * 編集者の提案の台帳には控えを足さないので、提案は起こし直すと今までどおり外れる。
 */

/** 写した結果 */
export type SameLineCarry =
  /**
   * 写せた。`original`・`targetOffset`・`lineAtDetection` を差し替えて（`carriedAimOf`）、
   * `line` 行目へ当てればよい
   */
  | ({ kind: "carried"; line: number } & CarriedAim)
  /**
   * 同じ行の別の直しと重なって、写せない（直す語が書き換わった・書き換えが原文の端を
   * またぐ・当たる所が変わる）。**当てずに残し、理由を出す**
   */
  | {
      kind: "broken";
      line: number;
      /**
       * 重なった直しで、この指摘の直しももう済んでいる（当てた結果が、いまの行と一字違わず同じ）。
       * 2つの検知が同じ所を同じように挙げたとき
       */
      alreadyFixed?: true;
    }
  /** 控えに手がかりが無い（今までどおりの扱いに任せる） */
  | { kind: "none" };

/**
 * 控えをたどる起点の余裕（60分）。指摘・提案の時刻からこれを引いた時刻より後の控えをたどる。
 *
 * 置き場の `time` は検知を**書き終えた**時刻で、AI が本文を読んだ時刻ではない（全話の検知は
 * 数十分かかる）。そのあいだに同じ行を書き換えた控えを落とすと、前にできた同じ句へ当たる。
 * 編集者の提案の `time` は編集者のパソコンの時計で、数分のずれもここに入る。
 * 余裕のうちの控えもたどるので「断る側」に倒れる——その書き換えが原文に触れる・前に同じ句を
 * 作るときだけ重なりになり、触れなければ何も起きない
 */
export const JOURNAL_SINCE_SLACK_MS = 60 * 60 * 1000;

/**
 * 指摘・提案の時刻（ISO 8601）から、控えをたどる起点を作る（余裕を引く）。
 * 時刻が無ければ `undefined`（絞らない）、読めなければ `NaN`（`carry` は控えを引かない）
 */
export function journalSince(time: string | undefined): number | undefined {
  if (time === undefined) return undefined;
  return Date.parse(time) - JOURNAL_SINCE_SLACK_MS;
}

/** 写せないときに作者へ出す理由（画面・取り込みの返事で同じ文にする） */
export const SAME_LINE_OVERLAP_REASON =
  "同じ行の別の直しと重なるため、この位置を特定できませんでした。本文を見て、手で直してください。";

/** どの語を指すか決められない指摘を断るときの理由（`core/windowedTarget.ts`・壊れた位置の欄） */
export const UNSURE_TARGET_REASON =
  "同じ語が並ぶ行で、どの語の指摘か決められないため、当てませんでした。";

/** 同じ行のほかの直しを写したあとで、どの行・どの語か決められなくなった指摘を断るときの理由 */
export const CARRIED_UNSURE_REASON =
  "この行はほかの直しで書き換わっていて、どの語の指摘か決められないため、当てませんでした。";

/** AIの指摘で、直す語が文に2つ以上あるときの理由。**検知し直しても同じ**なので、そうは言わない */
export const AMBIGUOUS_AI_REASON =
  "直す字がこの文に2つ以上あり、どれか決められません。本文を自分で直してください。";

/**
 * どの語を指すか決められない指摘を断るときの文。次にすることが種類で違う。
 *
 * @param again 検知し直せば直る種類（コードが窓を組む指摘の古い記録など）で、後ろに添える文
 */
export function unsureAimReason(
  finding: { label: string; note: string; original: string; target: string; carriedLine?: string },
  again: string
): string {
  if (finding.carriedLine !== undefined) return CARRIED_UNSURE_REASON + again;
  // 直す語が原文に無いのは、古いバージョンが書き直して本当の語が落ちた記録。検知し直せば戻る
  return isAiFinding(finding.label, finding.note) && finding.original.includes(finding.target)
    ? AMBIGUOUS_AI_REASON
    : UNSURE_TARGET_REASON + again;
}

/** 位置の欄のある指摘の行が書き換わったときに、行に添える文 */
export const LINE_CHANGED_NOTE =
  "この行は、指摘が出たあとに書き換えられています。どの語の指摘か特定できないため、もう一度検知してください。";

interface Entry {
  key: string;
  line: number;
  lineBefore: string;
  edit: LineEdit;
  lineAfter: string;
  /** 控えた時刻（ミリ秒）。検知・到着より前の控えをたどらないため */
  at: number;
}

/** 1行の書き換えを当てた後の行 */
export function lineAfterEdit(lineBefore: string, edit: LineEdit): string {
  return (
    lineBefore.slice(0, edit.at) +
    edit.inserted +
    lineBefore.slice(edit.at + edit.removed.length)
  );
}

/** 写し直す指摘・提案の、原文と直す語 */
export interface JournalFinding {
  original: string;
  target: string;
  /** 原文の中で直す語が始まる位置。無ければ最初に出る語（`models/targetOffset.ts`） */
  targetOffset?: number;
  /** 検知したときの行。あれば、書き換える前の行がこれと同じ控えからたどる */
  lineAtDetection?: string;
  /** 修正案。渡すと、重なった直しでもう済んでいるかを見る（`alreadyFixed`） */
  suggestion?: string;
}

export class LineEditJournal {
  private readonly entries: Entry[] = [];

  /**
   * @param limit 控える数の上限。古いものから捨てる（長い執筆の間に太り続けないため）
   */
  constructor(private readonly limit = 500) {}

  /**
   * 当てた（戻した）書き換えを控える。**書き込みが通った直後に**呼ぶ。
   *
   * 改行を含む書き換えは控えない——行の数が変わると、控えの行番号が当てにならない。
   *
   * @param file 本文のファイル（絶対でも相対でもよいが、引くときと同じ表記で）
   * @param line 1始まりの行
   * @param lineBefore 書き換える前のその行
   */
  record(
    file: string,
    line: number,
    lineBefore: string,
    edit: LineEdit,
    /** 控えた時刻（ミリ秒）。試験のほかは渡さない */
    at: number = Date.now()
  ): void {
    if (edit.inserted.includes("\n") || edit.removed.includes("\n")) return;
    if (lineBefore.slice(edit.at, edit.at + edit.removed.length) !== edit.removed) return;
    this.entries.push({
      key: pathKeyForComparison(file),
      line,
      lineBefore,
      edit,
      lineAfter: lineAfterEdit(lineBefore, edit),
      at,
    });
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit);
  }

  /**
   * 書き換える前の行が `lineBefore` と一字違わず同じ控えがあるか（行番号は問わない）。
   *
   * 編集者の提案を「届いたときの行の文」で探すとき（`core/proposalLineShift.ts`）に使う：
   * このパソコンで当てた直しでその文の行が書き換わったなら、話に残る同じ文の行は写しで、
   * 提案が指していた行ではない。
   *
   * @param since この時刻（ミリ秒）より前の控えは見ない。`undefined` なら全部を見る
   */
  hasEditFrom(file: string, lineBefore: string, since?: number): boolean {
    const key = pathKeyForComparison(file);
    return this.entries.some(
      (entry) =>
        entry.key === key &&
        entry.lineBefore === lineBefore &&
        (since === undefined || entry.at >= since)
    );
  }

  /** 控えにある行のうち、その原文を含むもの（書き換える前の形） */
  linesHolding(file: string, original: string): string[] {
    const key = pathKeyForComparison(file);
    return this.entries
      .filter((entry) => entry.key === key && entry.lineBefore.includes(original))
      .map((entry) => entry.lineBefore);
  }

  /**
   * 指摘・提案を、控えた書き換えに沿って写し直す。
   *
   * - 原文がいつもの照らし（`applyFindingToText`・`locateProposal`・`locateFinding`）で
   *   見つからないとき：写せたら `carried`、重なりなら `broken`
   * - 原文がまだ見つかるときも呼んでよい：同じ行の前に同じ句ができて、当たる所が前へ
   *   ずれたなら `broken`（当てない）。ずれていなければ `none`（いつもどおり当てる）
   *
   * **写すのは、控えが一続きのときだけ。** 同じ行の控えをたどる途中で、ある控えの書き換え前の
   * 行が、1つ前の控えの書き換え後の行と違えば、その間に控えていない書き換え（作者の手直し・
   * 範囲の直し・メモの行・改行を含む書き換え）が入っている——その鎖は捨てる（写さない）。
   * 最後の控えの書き換え後の行と、いまの本文のその行が一字違わず同じことも確かめる。
   *
   * @param finding.line 指摘・提案の行（分かれば必ず渡す）。渡せばその行の鎖だけをたどる。
   *   渡さないとき、同じ原文の鎖が2つ以上の行で成り立つなら決めない（`none`）
   * @param finding.since 指摘を検知した・提案が届いた時刻（ミリ秒）。それより前の控えは
   *   たどらない（検知したときの原文は、その控えのあとの本文から取ったもの）
   * @param text いまの本文（LF で区切った全文）
   */
  carry(
    file: string,
    finding: JournalFinding & { line?: number; since?: number },
    text: string
  ): SameLineCarry {
    if (finding.original === "" || finding.original.includes("\n")) return { kind: "none" };
    /*
      直す語の無い指摘（矛盾・逸脱・修正案の無い推敲）は写さない——当てる所が無いので
      写す意味が無く、計算の上では必ず「重なり」になって並び続ける。今までどおり外れる
    */
    if (finding.target === "") return { kind: "none" };
    const key = pathKeyForComparison(file);
    const since = finding.since;
    // 時刻が読めないなら控えを引かない（絞りが外れて、検知より前の控えまでたどるのを防ぐ）
    if (since !== undefined && Number.isNaN(since)) return { kind: "none" };
    const mine = this.entries.filter(
      (entry) =>
        entry.key === key &&
        (finding.line === undefined || entry.line === finding.line) &&
        (since === undefined || entry.at >= since)
    );
    if (mine.length === 0) return { kind: "none" };
    const lines = text.split("\n");
    /** 成り立った鎖の結末（行ごと）。行を渡さない呼び手で、2行以上なら決めない */
    const outcomes = new Map<number, SameLineCarry>();

    // 原文がまだ在った書き換えから始め、同じ行の書き換えを順にたどる
    for (let start = 0; start < mine.length; start += 1) {
      const line = mine[start].line;
      if (outcomes.has(line)) continue;
      if (originalStartIn(mine[start].lineBefore, finding) === -1) continue;
      const outcome = this.followChain(mine, start, finding, lines);
      if (outcome) outcomes.set(line, outcome);
    }
    if (outcomes.size !== 1) return { kind: "none" };
    return [...outcomes.values()][0];
  }

  /**
   * 1本の鎖（`start` の控えから同じ行の控えを順に）をたどる。成り立たなければ `undefined`。
   */
  private followChain(
    mine: readonly Entry[],
    start: number,
    finding: JournalFinding,
    lines: readonly string[]
  ): SameLineCarry | undefined {
    const line = mine[start].line;
    const startAim = carriedAimOf(finding);
    // 写し始めの行は、原文がそのまま在った形
    let walk: LineWalk = { aim: startAim, start: { line: mine[start].lineBefore, aim: startAim } };
    let previousAfter: string | undefined;
    for (let index = start; index < mine.length; index += 1) {
      const entry = mine[index];
      if (entry.line !== line) continue;
      // 鎖が途切れた（間に控えていない書き換えが入った）。写さない
      if (previousAfter !== undefined && entry.lineBefore !== previousAfter) return undefined;
      previousAfter = entry.lineAfter;
      walk = walkOverEdit(walk, entry, finding.target);
    }
    const { aim, brokenAt } = walk;
    // 最後に控えた後、その行に誰も手を入れていないこと（作者の手直しのあとは写さない）
    if (previousAfter === undefined || lines[line - 1] !== previousAfter) return undefined;
    if (brokenAt) {
      const own =
        finding.suggestion === undefined
          ? undefined
          : applyFindingToText(brokenAt.line, {
              ...brokenAt.aim,
              line: 1,
              target: finding.target,
              suggestion: finding.suggestion,
            });
      return own?.kind === "applied" && own.text === previousAfter
        ? { kind: "broken", line, alreadyFixed: true }
        : { kind: "broken", line };
    }
    // 検知したときの行を持つ指摘は、原文の字が同じままでも、行が変わっていれば写す
    const moved =
      aim.original !== finding.original || aim.lineAtDetection !== finding.lineAtDetection;
    if (moved && previousAfter.includes(aim.original)) {
      return {
        kind: "carried",
        original: aim.original,
        ...(aim.targetOffset === undefined ? {} : { targetOffset: aim.targetOffset }),
        ...(aim.lineAtDetection === undefined ? {} : { lineAtDetection: aim.lineAtDetection }),
        line,
      };
    }
    // 原文の字は元と同じでも、指す語がずれた。元の位置のまま当てると別の語を替える
    if (aim.targetOffset !== finding.targetOffset) return { kind: "broken", line };
    return { kind: "none" };
  }
}

/**
 * 拡張機能のこの起動のあいだの控え（提案パネル・校正・メモパネル・編集者の提案・
 * 原稿箱の取り込みが同じものを使う）。MCP は別のプロセスなので、これは見えない。
 */
export const sessionLineEdits = new LineEditJournal();

/**
 * 置き場の指摘を、いまの本文の位置つきで並べ直す（`locateFindings`）。そのうえで
 * **「消えた」と言われたものだけ**、控えた書き換えに沿って写し直して戻す。
 *
 * - 写せた → 原文を写した形にして並べる（番号 `id` は置き場のまま。判断の行と噛み合う）
 * - 重なって写せない → 原文はそのままで、その行に並べる（黙って外さない。当てようと
 *   すると `SAME_LINE_OVERLAP_REASON` で止まる）
 * - 重なった直しと同じ直しだった → もう済んでいるので並べない
 * - 控えに手がかりが無い → 今までどおり落とす
 *
 * @param texts `locateFindings` と同じ（ファイルの表記 → 全文）
 * @param journalFileOf 置き場のファイルの表記 → 控えに書いた表記（無ければ写さない）
 */
export function locateFindingsCarrying<T extends Finding>(
  findings: readonly T[],
  texts: ReadonlyMap<string, string>,
  journal: LineEditJournal,
  journalFileOf: (file: string) => string | undefined
): Array<T & { line: number; located: FindingLocationStatus }> {
  const all = locateFindings(findings, texts);
  // 行が書き換わった（`changed`）ものは、控えから写せるかを先に見る
  const changed = new Map(
    all.filter((finding) => finding.located === "changed").map((finding) => [finding.id, finding])
  );
  const located = all.filter((finding) => finding.located !== "changed");
  const kept = new Set(located.map((finding) => finding.id));
  for (const finding of findings) {
    if (kept.has(finding.id)) continue;
    const text = texts.get(finding.file);
    const journalFile = journalFileOf(finding.file);
    if (text === undefined || journalFile === undefined || isSettledRepetition(finding, text)) continue;
    const carried = carryStoredFinding(journal, journalFile, finding, text);
    if (carried.kind === "carried") {
      located.push({
        ...finding,
        // 原文・位置・行を一緒に移す（写す前の位置のままだと、写した原文の中で別の所を指す）
        ...carriedAimOf(carried),
        line: carried.line,
        located: "moved",
      });
    } else if (carried.kind === "broken") {
      // 同じ直しがもう当たっている。置き場には何も書かないので、［戻す］で文が戻ればまた並ぶ
      if (carried.alreadyFixed) continue;
      located.push({ ...finding, line: carried.line, located: "moved" });
    } else {
      const still = changed.get(finding.id);
      if (still) located.push(still);
    }
  }
  const stored = new Map(findings.map((finding) => [finding.id, finding]));
  return located
    .map((finding) => {
      const before = stored.get(finding.id) ?? finding;
      const text = texts.get(finding.file);
      const { carriedLine } = before as Pick<FindingView, "carriedLine">;
      if (carriedLine !== undefined && !carriedAimStands({ ...before, carriedLine }, text, finding.line)) {
        // 写した後に作者が直した行。行ぜんたいで照らす形で並べ、「行が書き換えられている」と断る
        return { ...finding, lineAtDetection: carriedLine, located: "changed" as const };
      }
      return storedAimIsSure(before, text, finding.line, journal, journalFileOf(finding.file))
        ? finding
        : // どの語を指すか決められない。並べるが、当てるのは断る（`targetOffsetIn` が -1 を返す）
          { ...finding, targetOffset: -1 };
    })
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/**
 * 置き場の指摘が、どの語を指すか言い切れるか（`core/windowedTarget.ts`）。
 *
 * **置き場の原文のまま見る**（写し直したあとの原文では、検知し直しても同じ記録にならない）。
 * 記録を作ったときの行として、いまの行と、控えにある書き換え前の行を渡す。
 */
export function storedAimIsSure(
  finding: Finding & Pick<FindingView, "carriedLine" | "suspectLine">,
  text: string | undefined,
  line: number,
  journal: LineEditJournal,
  journalFile: string | undefined
): boolean {
  const current = text === undefined ? undefined : lfLinesOf(text)[line - 1];
  // 検知が、製品の書き換えの前の本文を読んでいたおそれがある
  if (finding.suspectLine !== undefined && finding.suspectLine === current) return false;
  if (finding.carriedLine !== undefined && text !== undefined && current !== undefined) {
    // 製品の書き換えを写した指摘：同じ文の行がほかにもあるなら、どの行か決まるものだけ
    if (current === finding.carriedLine) return lineAmongTwins(text, current, finding) === line;
    if (!carriedAimStands(finding, text, line)) return false;
  }
  if (finding.targetOffset !== undefined) return true;
  return pointsAtFirstTarget(
    {
      original: finding.original,
      target: finding.target,
      // 行を持つ記録は、その行のほかでは当たらない（当てた直しを写した控えは、検知し直した窓とは違う形になる）
      lineAtDetection: finding.lineAtDetection,
      suggestion: finding.suggestion,
      label: finding.label,
      note: finding.message,
      filePath: finding.file,
    },
    [
      ...(current === undefined ? [] : [current]),
      ...(journalFile === undefined ? [] : journal.linesHolding(journalFile, finding.original)),
    ]
  );
}

/**
 * 製品の書き換えを写した指摘が、作者がそのあと手を入れた行でも、まだ同じ語を指すと言えるか。
 *
 * 行ぜんたいで照らす指摘は、行が変われば当てる側が断るので、ここでは見ない。**同じ語が行に1つだけの
 * 指摘（行を持たない）だけ**、離れた所への書き足しなら当てる——写す前の指摘も、行のほかの所が
 * 変わっただけでは断らない。写した原文が本文に1か所だけで、手直しを1か所と読んだときの位置とも
 * 合うときに限る
 */
export function carriedAimStands(
  finding: Pick<Finding, "original" | "target" | "targetOffset" | "lineAtDetection"> &
    Pick<FindingView, "carriedLine">,
  text: string | undefined,
  line: number
): boolean {
  const { carriedLine, original, target } = finding;
  const current = text === undefined ? undefined : lfLinesOf(text)[line - 1];
  if (carriedLine === undefined || comparesWholeLine(finding) || finding.targetOffset !== undefined) return true;
  if (text === undefined || current === undefined || current === carriedLine) return true;
  // 追うのは直す語だけ。文ごと追うと、文の終わりに文を足しただけで決まらない（`locateAppliedSuggestion`）
  const offset = original.indexOf(target);
  const start = carriedLine.indexOf(original) + offset;
  const at = positionAfterOneEdit(carriedLine, current, start, start + target.length);
  return at !== undefined && current.startsWith(original, at - offset) && text.indexOf(original) === text.lastIndexOf(original);
}

/**
 * 置き場の指摘1件を写し直す（校正・メモパネル・提案パネルを開いたとき・取り込みが通る）。
 *
 * 置き場の行番号（`hintLine`）は検知した日の手がかりで、鍵ではない。まずその行の鎖だけで
 * 写し、決まらなければ行を渡さずに引く（同じ原文の鎖が2行以上で成り立つなら決めない）。
 * 検知した時刻（`time`）より前の控えはたどらない。
 */
export function carryStoredFinding(
  journal: LineEditJournal,
  file: string,
  finding: Pick<
    Finding,
    "original" | "target" | "targetOffset" | "lineAtDetection" | "hintLine" | "time"
  > &
    Partial<Pick<Finding, "suggestion">>,
  text: string
): SameLineCarry {
  const base: JournalFinding = {
    ...carriedAimOf(finding),
    target: finding.target,
    suggestion: finding.suggestion,
  };
  // 置き場の指摘を写し直すのは、原文が消えたときだけ（`locateFindingsCarrying`・取り込み）
  const atHint = carryAroundDetection(journal, file, { ...base, line: finding.hintLine }, finding.time, text, false);
  if (atHint.kind !== "none") return atHint;
  return carryAroundDetection(journal, file, base, finding.time, text, false);
}

/**
 * 指摘・提案の時刻を起点に控えを引く（設計書6.96.5）。**時刻のある呼び手はみなここを通す。**
 *
 * 起点を2つ取って両方で引く：余裕つき（`journalSince`。検知を書き終えるまでの間に当てた
 * 書き換えを落とさないため）と、余裕なし（記録の時刻そのもの）。余裕つきだけだと、検知より
 * 前の控えから鎖が始まり、「元の形に戻ったら追い直す」で解けて、検知が指していたのと別の句へ
 * 当たることがある（「兄は来た。姉は言う。」で 10:03 兄→姉・10:05 に1つ目の「姉は」を検知・
 * 10:10 に戻す → 2つ目の「姉」へ当たっていた。2026-12-09 3回目のレビュー）。
 *
 * - どちらかが重なり（`broken`）なら重なり
 * - 両方が同じ結果ならその結果
 * - 食い違えば、原文が在るときの照合（`originalPresent`）では重なり（断る）、原文が消えた
 *   ときの写しでは `none`（写さない）
 *
 * @param time 指摘の検知・提案を出した時刻（ISO 8601）。無ければ絞らずに1回だけ引く
 * @param originalPresent 原文がいつもの照らしで本文に見つかったか
 */
export function carryAroundDetection(
  journal: LineEditJournal,
  file: string,
  finding: JournalFinding & { line?: number },
  time: string | undefined,
  text: string,
  originalPresent: boolean
): SameLineCarry {
  if (time === undefined) return journal.carry(file, finding, text);
  const withSlack = journal.carry(file, { ...finding, since: journalSince(time) }, text);
  const exact = journal.carry(file, { ...finding, since: Date.parse(time) }, text);
  if (withSlack.kind === "broken") return withSlack;
  if (exact.kind === "broken") return exact;
  if (sameCarry(withSlack, exact)) return withSlack;
  if (!originalPresent) return { kind: "none" };
  const line =
    finding.line ??
    (withSlack.kind === "carried" ? withSlack.line : exact.kind === "carried" ? exact.line : undefined);
  // 行の分からない食い違いは決めない（当てる側の照らしに任せず、写しもしない）
  return line === undefined ? { kind: "none" } : { kind: "broken", line };
}

function sameCarry(a: SameLineCarry, b: SameLineCarry): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "carried" && b.kind === "carried") {
    return (
      a.original === b.original &&
      a.targetOffset === b.targetOffset &&
      a.lineAtDetection === b.lineAtDetection &&
      a.line === b.line
    );
  }
  if (a.kind === "broken" && b.kind === "broken") return a.line === b.line;
  return true;
}
