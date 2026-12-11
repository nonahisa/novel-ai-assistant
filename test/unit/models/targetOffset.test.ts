import { describe, expect, it } from "vitest";
import { parseProposalLines, proposalLinesOf } from "../../../src/core/proposalLines";
import { applyFindingToText } from "../../../src/core/findingApply";
import { buildFinding, findingIdOf, type FindingDraft } from "../../../src/core/findingSource";
import { parseFindingLines, type Finding } from "../../../src/models/finding";
import { locateProposal } from "../../../src/models/proposal";
import { readTargetOffset, targetOffsetIn } from "../../../src/models/targetOffset";

/**
 * 直す語の位置の欄（`targetOffset`）が、置き場（`findings.jsonl`）と台帳（`proposals.jsonl`）の
 * 読み書きで落ちないこと（設計書6.8.9・6.96.5）。落ちると、最初に出る語へ当たる。
 */

const LINE = "よい、よい、よい";
const TIME = "2026-12-11T00:00:00.000Z";

function draft(overrides: Partial<FindingDraft> = {}): FindingDraft {
  return {
    filePath: "本文/001.txt",
    line: 1,
    original: "、よい、よい",
    target: "よい",
    targetOffset: 4,
    suggestion: "良い",
    message: "表記ゆれ",
    category: "notation",
    label: "表記ゆれ",
    ...overrides,
  };
}

function storedLine(finding: Finding): string {
  return JSON.stringify({ kind: "finding", ...finding });
}

describe("置き場の往復", () => {
  it("書いて読んでも位置が残り、狙った語へ当たる", () => {
    const built = buildFinding("C:/作品", draft(), LINE, TIME);
    const [read] = parseFindingLines(storedLine(built!));
    expect(read).toMatchObject({ kind: "finding", targetOffset: 4 });
    expect(applyFindingToText(LINE, { ...(read as Finding), line: 1 })).toMatchObject({
      text: "よい、よい、良い",
    });
  });

  it("欄の無い指摘は、書く行も読んだ形も今までどおり（欄が現れない）", () => {
    const built = buildFinding("C:/作品", draft({ targetOffset: undefined }), LINE, TIME)!;
    expect(built).not.toHaveProperty("targetOffset");
    const [read] = parseFindingLines(storedLine(built));
    expect(read).not.toHaveProperty("targetOffset");
    expect(applyFindingToText(LINE, { ...(read as Finding), line: 1 })).toMatchObject({
      text: "よい、良い、よい",
    });
  });

  it("番号には混ぜない（前に退けた記録が効き続ける）", () => {
    expect(findingIdOf("C:/作品", draft())).toBe(
      findingIdOf("C:/作品", draft({ targetOffset: undefined }))
    );
  });
});

describe("台帳の往復", () => {
  const proposal = {
    id: "p1",
    time: TIME,
    proposer: "編集者",
    file: "本文/001.txt",
    line: 1,
    original: "、よい、よい",
    target: "よい",
    targetOffset: 4,
    suggestion: "良い",
    reason: "表記ゆれ",
    category: "表記ゆれ",
  };

  it("書いて読んでも位置が残り、狙った語を指す", () => {
    const [read] = parseProposalLines(JSON.stringify(proposalLinesOf([proposal])[0]));
    expect(read).toMatchObject({ kind: "proposal", targetOffset: 4 });
    expect(locateProposal(LINE, read as typeof proposal)).toEqual({ kind: "found", at: 6 });
  });

  it("欄の無い提案は、読んだ形に欄が現れず、最初に出る語を指す", () => {
    const { targetOffset: _targetOffset, ...old } = proposal;
    const [read] = parseProposalLines(JSON.stringify({ kind: "proposal", ...old }));
    expect(read).not.toHaveProperty("targetOffset");
    expect(locateProposal(LINE, read as typeof old)).toEqual({ kind: "found", at: 3 });
  });
});

describe("形の違う欄", () => {
  it.each([["4"], [-3], [1.5], [null], [{}]])("%j は欄ごと捨てず、当てない側に倒す", (value) => {
    const read = readTargetOffset(value);
    expect(read).toEqual({ targetOffset: -1 });
    expect(targetOffsetIn({ original: "、よい、よい", target: "よい", ...read })).toBe(-1);
  });
});
