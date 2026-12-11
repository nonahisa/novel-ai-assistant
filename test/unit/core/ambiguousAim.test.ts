import { describe, expect, it } from "vitest";
import type { Chunk } from "../../../src/core/chunker";
import { applyFindingToText } from "../../../src/core/findingApply";
import { findingIdOf, buildFinding } from "../../../src/core/findingSource";
import { locateFindingsCarrying, LineEditJournal, unsureAimReason } from "../../../src/core/lineEditJournal";
import { findingNote } from "../../../src/core/sceneMemoRows";
import { validateTypoIssues } from "../../../src/core/typoCheckValidation";
import { pointsAtFirstTarget } from "../../../src/core/windowedTarget";
import { parseFindingLines, resolveFindings } from "../../../src/models/finding";
import { HAND_EDIT_CATEGORY, handProposalTarget } from "../../../src/models/proposal";
import { STORED_TARGET_PLACEHOLDER, toStoredTarget } from "../../../src/models/targetOffset";

/**
 * AIの指摘で、直す語が原文に2つ以上ある・原文が行に2か所以上あるとき、捨てずに並べて、当てるのは
 * 断ること（設計書6.8.9）。当てる側は最初の語を替えるので、「わたしわ行く。」の「わ→は」が
 * 「はたしわ行く。」になっていた。
 */

const FOLDER = "C:/作品";
const FILE = "C:/作品/本文/001.txt";

function chunkOf(text: string): Chunk {
  return { filePath: FILE, index: 0, text, startLine: 0, chapterStart: 1, chapterEnd: 1, hash: "h" };
}

function accept(text: string, original: string, target: string, suggestion: string) {
  const result = validateTypoIssues(
    { issues: [{ line: 1, original, target, suggestion, reason: "助詞の誤り", confidence: "high" }] },
    chunkOf(text),
    []
  );
  expect(result.rejected).toEqual([]);
  expect(result.accepted).toHaveLength(1);
  return result.accepted[0];
}

function storedOf(text: string, issue: ReturnType<typeof accept>) {
  const finding = buildFinding(
    FOLDER,
    {
      filePath: FILE,
      line: issue.line,
      original: issue.original,
      target: issue.target,
      targetOffset: issue.targetOffset,
      suggestion: issue.suggestion,
      message: issue.reason,
      category: "typo",
      label: "誤字脱字",
    },
    text,
    "2026-12-11T00:00:00.000Z"
  );
  if (!finding) throw new Error("組めない");
  return finding;
}

const reload = (line: string) => resolveFindings(parseFindingLines(line))[0];

describe("検算を通った指摘", () => {
  it.each([
    ["原文に直す語が2つ", "わたしわ行く。", "わたしわ行く。", "わ", "は"],
    ["原文が行に2か所", "海え行く。山え行く。", "え行く", "え", "へ"],
  ])("%s：捨てずに出し、当てるのは断る", (_name, text, original, target, suggestion) => {
    const issue = accept(text, original, target, suggestion);
    // 何を直す提案かは読める
    expect(issue).toMatchObject({ original, target, suggestion });
    expect(applyFindingToText(text, issue)).toEqual({ kind: "targetMissing" });
  });

  it("どれに当てても同じ文になるなら、当てる", () => {
    const issue = accept("手がががる。", "手がががる。", "がが", "が");
    expect(applyFindingToText("手がががる。", issue)).toMatchObject({ kind: "applied", text: "手ががる。" });
  });

  it("1つだけなら今までどおり（欄も付けない）", () => {
    const issue = accept("山え行く。", "山え行く。", "え", "へ");
    expect(issue).not.toHaveProperty("targetOffset");
  });
});

describe("置き場を通したあと", () => {
  const TEXT = "わたしわ行く。\n次の行。";
  const finding = storedOf(TEXT, accept("わたしわ行く。", "わたしわ行く。", "わ", "は"));
  const line = JSON.stringify({ kind: "finding", ...toStoredTarget(finding) });

  it("古いバージョンが最初の語へ当てない形で書き、読み戻すと何を直すかが読める", () => {
    expect(JSON.parse(line).target).toBe(STORED_TARGET_PLACEHOLDER);
    const read = reload(line);
    expect(read.target).toBe("わ");
    expect(applyFindingToText(TEXT, { ...read, line: 1 })).toEqual({ kind: "targetMissing" });
  });

  it("番号は今までと同じ（前に見送った記録が効き続ける）", () => {
    const draft = { filePath: FILE, line: 1, message: "", category: "typo" as const, label: "誤字脱字" };
    const before = { ...draft, original: "わたしわ行く。", target: "わ", suggestion: "は" };
    expect(finding.id).toBe(findingIdOf(FOLDER, before));
  });

  it("断りの文は「自分で直して」。もう一度検知しても同じなので、検知し直すようには言わない", () => {
    const read = reload(line);
    expect(findingNote(read)).toContain("直す字がこの文に2つ以上あり、どれか決められません。本文を自分で直してください。");
    expect(findingNote(read)).not.toContain("もう一度");
  });

  it("前のバージョンが書いた、欄の無い記録も並べたまま断る", () => {
    const { targetOffset: _drop, ...old } = finding;
    const [row] = locateFindingsCarrying(
      [reload(JSON.stringify({ kind: "finding", ...old }))],
      new Map([[old.file, TEXT]]),
      new LineEditJournal(),
      (file) => file
    );
    expect(row).toMatchObject({ target: "わ", line: 1 });
    expect(applyFindingToText(TEXT, row)).toEqual({ kind: "targetMissing" });
  });

  it("作者が手で直したら、一覧から外れる", () => {
    expect(
      locateFindingsCarrying(
        [reload(line)],
        new Map([[finding.file, "わたしは行く。\n次の行。"]]),
        new LineEditJournal(),
        (file) => file
      )
    ).toEqual([]);
  });
});

describe("コードが狙いを決めている指摘は、巻き込んで断らない", () => {
  const record = { original: "聞く、聞く", target: "聞く", suggestion: "聴く", note: "", filePath: FILE };

  it("異字同訓・編集者の手書き・分類の無い古い記録", () => {
    for (const label of ["異字同訓", HAND_EDIT_CATEGORY, ""]) {
      expect(pointsAtFirstTarget({ ...record, label }, ["聞く、聞く"])).toBe(true);
    }
    expect(pointsAtFirstTarget({ ...record, label: "誤字脱字", note: "助詞の誤り" }, ["聞く、聞く"])).toBe(false);
  });

  it("手書きの提案は、選んだ所が窓の最初の語になる形で作られている", () => {
    const aim = handProposalTarget("わたしわ行く。", 3, 4);
    expect(aim).toMatchObject({ ok: true, target: "わ" });
    if (aim.ok) expect(aim.original.indexOf("わ") + "わたしわ行く。".indexOf(aim.original)).toBe(3);
  });

  it("文章作法の断りは、今までどおり検知し直すよう言う", () => {
    const reason = unsureAimReason(
      { label: "誤字脱字", note: "文章作法：…", original: "…あ…", target: "…" },
      "もう一度検知してください。"
    );
    expect(reason).toContain("もう一度検知してください。");
  });
});

describe("総当たり", () => {
  /** 「あ」「い」「う」の行・原文・直す語。直す語は「え」「語＋え」「語の頭1字」にする */
  function allLines(max: number): string[] {
    const lines: string[] = [];
    let layer = [""];
    for (let length = 1; length <= max; length++) {
      layer = layer.flatMap((head) => ["あ", "い", "う"].map((char) => head + char));
      lines.push(...layer);
    }
    return lines;
  }
  const starts = (text: string, word: string): number[] =>
    [...text].flatMap((_, at) => (text.startsWith(word, at) ? [at] : []));

  it("当てた結果は、AIが指しえたどの所を直した結果とも同じ。そうでなければ断る", () => {
    const wrong: string[] = [];
    let applied = 0;
    let refused = 0;
    for (const line of allLines(5)) {
      for (let from = 0; from < line.length; from++) {
        for (let to = from + 1; to <= line.length; to++) {
          const original = line.slice(from, to);
          if (line.indexOf(original) !== from) continue;
          for (const size of [1, 2]) {
            for (const target of new Set(starts(original, "").map((at) => original.substr(at, size)))) {
              if (target.length !== size) continue;
              for (const suggestion of ["え", `${target}え`, target[0]]) {
                if (suggestion === target) continue;
                const finding = { original, target, suggestion, label: "誤字脱字", note: "誤り", filePath: FILE };
                const meant = new Set(
                  starts(line, original).flatMap((start) =>
                    starts(original, target).map((at) => {
                      const place = start + at;
                      return line.slice(0, place) + suggestion + line.slice(place + size);
                    })
                  )
                );
                const sure = pointsAtFirstTarget(finding, [line]);
                const outcome = applyFindingToText(line, {
                  line: 1, original, target, suggestion, ...(sure ? {} : { targetOffset: -1 }),
                });
                if (outcome.kind !== "applied") {
                  refused++;
                  if (meant.size === 1) wrong.push(`断りすぎ ${line}｜${original}｜${target}→${suggestion}`);
                } else {
                  applied++;
                  if (meant.size !== 1 || !meant.has(outcome.text)) {
                    wrong.push(`${line}｜${original}｜${target}→${suggestion}`);
                  }
                }
              }
            }
          }
        }
      }
    }
    expect(wrong.length, `当てた${applied}・断った${refused}・外れ${wrong.length}：${wrong.slice(0, 3).join(" ／ ")}`).toBe(0);
    expect(applied).toBeGreaterThan(refused);
  });
});
