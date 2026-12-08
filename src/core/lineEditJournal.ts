import { carryFindingOverEdit, type LineEdit } from "./findingApply";
import { locateFindings, type FindingLocationStatus } from "./findingLocation";
import { normalizeForComparison } from "./pathText";
import type { Finding } from "../models/finding";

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
 * 起こし直すと空になり、写せなかった指摘は今までどおり外れる。置き場の形を変えないための
 * 割り切り。
 */

/** 写した結果 */
export type SameLineCarry =
  /** 写せた。`original` を原文として、`line` 行目へ当てればよい */
  | { kind: "carried"; original: string; line: number }
  /**
   * 同じ行の別の直しと重なって、写せない（直す語が書き換わった・書き換えが原文の端を
   * またぐ・当たる所が変わる）。**当てずに残し、理由を出す**
   */
  | { kind: "broken"; line: number }
  /** 控えに手がかりが無い（今までどおりの扱いに任せる） */
  | { kind: "none" };

/** 写せないときに作者へ出す理由（画面・取り込みの返事で同じ文にする） */
export const SAME_LINE_OVERLAP_REASON =
  "同じ行の別の直しと重なるため、この位置を特定できませんでした。本文を見て、手で直してください。";

interface Entry {
  key: string;
  line: number;
  lineBefore: string;
  edit: LineEdit;
  lineAfter: string;
}

/** 1行の書き換えを当てた後の行 */
export function lineAfterEdit(lineBefore: string, edit: LineEdit): string {
  return (
    lineBefore.slice(0, edit.at) +
    edit.inserted +
    lineBefore.slice(edit.at + edit.removed.length)
  );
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
  record(file: string, line: number, lineBefore: string, edit: LineEdit): void {
    if (edit.inserted.includes("\n") || edit.removed.includes("\n")) return;
    if (lineBefore.slice(edit.at, edit.at + edit.removed.length) !== edit.removed) return;
    this.entries.push({
      key: normalizeForComparison(file),
      line,
      lineBefore,
      edit,
      lineAfter: lineAfterEdit(lineBefore, edit),
    });
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit);
  }

  /**
   * 原文がいまの本文に見つからない指摘・提案を、控えた書き換えに沿って写し直す。
   *
   * **呼ぶのは、いつもの照らし（`applyFindingToText`・`locateProposal`・`locateFinding`）が
   * 「無い」と言ったときだけ。** 在るものに掛けると、別の所へ当て直すことになる。
   *
   * @param text いまの本文（LF で区切った全文）
   */
  carry(
    file: string,
    finding: { original: string; target: string },
    text: string
  ): SameLineCarry {
    if (finding.original === "" || finding.original.includes("\n")) return { kind: "none" };
    /*
      直す語の無い指摘（矛盾・逸脱・修正案の無い推敲）は写さない——当てる所が無いので
      写す意味が無く、計算の上では必ず「重なり」になって並び続ける。今までどおり外れる
    */
    if (finding.target === "") return { kind: "none" };
    const key = normalizeForComparison(file);
    const mine = this.entries.filter((entry) => entry.key === key);
    if (mine.length === 0) return { kind: "none" };
    const lines = text.split("\n");
    let result: SameLineCarry = { kind: "none" };

    // 原文がまだ在った書き換えから始め、同じ行の書き換えを順にたどる
    for (let start = 0; start < mine.length; start += 1) {
      if (!mine[start].lineBefore.includes(finding.original)) continue;
      const line = mine[start].line;
      let original = finding.original;
      /** 写せなくなった書き換えの直前の行と、そのときの写し（戻されたら、そこから追い直す） */
      let brokenAt: { lineBefore: string; original: string } | undefined;
      let last = mine[start];
      for (let index = start; index < mine.length; index += 1) {
        const entry = mine[index];
        if (entry.line !== line) continue;
        last = entry;
        if (brokenAt) {
          /*
            重なった直しが戻されたら、また追える。この指摘そのものを当てて［戻す］を押した
            ときも同じ形になる（当てた書き換えは直す語に重なるので、控えの上では「重なり」）
          */
          if (entry.lineAfter === brokenAt.lineBefore) {
            original = brokenAt.original;
            brokenAt = undefined;
          } else if (entry.lineAfter.includes(finding.original)) {
            original = finding.original;
            brokenAt = undefined;
          }
          continue;
        }
        const step = carryFindingOverEdit(entry.lineBefore, entry.edit, {
          original,
          target: finding.target,
        });
        if (step.kind === "carried") original = step.original;
        else if (step.kind === "broken") brokenAt = { lineBefore: entry.lineBefore, original };
      }
      const broken = brokenAt !== undefined;
      // 最後に控えた後、その行に誰も手を入れていないこと（作者の手直しのあとは写さない）
      if (lines[line - 1] !== last.lineAfter) continue;
      if (broken) {
        result = { kind: "broken", line };
        continue;
      }
      if (original !== finding.original && last.lineAfter.includes(original)) {
        return { kind: "carried", original, line };
      }
    }
    return result;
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
  const located = locateFindings(findings, texts);
  const kept = new Set(located.map((finding) => finding.id));
  for (const finding of findings) {
    if (kept.has(finding.id)) continue;
    const text = texts.get(finding.file);
    const journalFile = journalFileOf(finding.file);
    if (text === undefined || journalFile === undefined) continue;
    const carried = journal.carry(journalFile, finding, text);
    if (carried.kind === "carried") {
      located.push({ ...finding, original: carried.original, line: carried.line, located: "moved" });
    } else if (carried.kind === "broken") {
      located.push({ ...finding, line: carried.line, located: "moved" });
    }
  }
  return located.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
