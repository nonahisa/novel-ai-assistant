import { describe, expect, it } from "vitest";
import { parseProposalLines, proposalLinesOf } from "../../../src/core/proposalLines";
import { applyFindingToText } from "../../../src/core/findingApply";
import { buildFinding, findingIdOf, type FindingDraft } from "../../../src/core/findingSource";
import { parseFindingLines, type Finding } from "../../../src/models/finding";
import { locateProposal, proposalId } from "../../../src/models/proposal";
import {
  STORED_TARGET_PLACEHOLDER,
  describeTargetOrdinal,
  readStoredTarget,
  targetOffsetIn,
  toStoredTarget,
  wordRemains,
} from "../../../src/models/targetOffset";

/**
 * 直す語の位置の欄（`targetOffset`）が、置き場（`findings.jsonl`）と台帳（`proposals.jsonl`）の
 * 読み書きで落ちないこと（設計書6.8.9・6.96.5）。落ちると、最初に出る語へ当たる。
 */

const OLD_FINDING_ID = "fm1x8vu";
const OLD_PROPOSAL_ID = "p1ppqm3x";
const LINE = "よい、よい、よい";
const TIME = "2026-12-11T00:00:00.000Z";

function draft(overrides: Partial<FindingDraft> = {}): FindingDraft {
  return {
    filePath: "本文/001.txt",
    line: 1,
    original: LINE,
    target: "よい",
    targetOffset: 6,
    suggestion: "良い",
    message: "表記ゆれ",
    category: "notation",
    label: "表記ゆれ",
    ...overrides,
  };
}

function storedLine(finding: Finding): string {
  return JSON.stringify(toStoredTarget({ kind: "finding", ...finding }));
}

describe("置き場の往復", () => {
  it("書いて読んでも位置が残り、狙った語へ当たる", () => {
    const built = buildFinding("C:/作品", draft(), LINE, TIME);
    const [read] = parseFindingLines(storedLine(built!));
    expect(read).toMatchObject({ kind: "finding", targetOffset: 6 });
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
      text: "良い、よい、よい",
    });
  });

  it("同じ行の同じ語を、位置で別の番号にする（置き場で1件に畳まれない）", () => {
    const ids = [3, 6, 9].map((targetOffset) => findingIdOf("C:/作品", draft({ targetOffset })));
    expect(new Set(ids).size).toBe(3);
  });

  it("欄の無い指摘と提案の番号は、1.17.1 までと1つも変わらない", () => {
    // 1.17.1 の作り方で計算した値。変わると、前に採った・退けた記録が効かなくなる
    expect(findingIdOf("C:/作品", draft({ original: "、よい、", targetOffset: undefined }))).toBe(
      OLD_FINDING_ID
    );
    expect(proposalId("本文/001.txt", 1, "よい", "良い")).toBe(OLD_PROPOSAL_ID);
    expect(proposalId("本文/001.txt", 1, "よい", "良い", 6)).not.toBe(OLD_PROPOSAL_ID);
  });
});

describe("台帳の往復", () => {
  const proposal = {
    id: "p1",
    time: TIME,
    proposer: "編集者",
    file: "本文/001.txt",
    line: 1,
    original: LINE,
    target: "よい",
    targetOffset: 6,
    suggestion: "良い",
    reason: "表記ゆれ",
    category: "表記ゆれ",
  };

  it("書いて読んでも位置が残り、狙った語を指す", () => {
    const [read] = parseProposalLines(JSON.stringify(proposalLinesOf([proposal])[0]));
    expect(read).toMatchObject({ kind: "proposal", targetOffset: 6 });
    expect(locateProposal(LINE, read as typeof proposal)).toEqual({ kind: "found", at: 6 });
  });

  it("欄の無い提案は、読んだ形に欄が現れず、最初に出る語を指す", () => {
    const { targetOffset: _targetOffset, ...old } = proposal;
    const [read] = parseProposalLines(JSON.stringify({ kind: "proposal", ...old }));
    expect(read).not.toHaveProperty("targetOffset");
    expect(locateProposal(LINE, read as typeof old)).toEqual({ kind: "found", at: 0 });
  });
});

describe("形の違う欄", () => {
  it.each([["4"], [-3], [1.5], [null], [{}]])("%j は欄ごと捨てず、当てない側に倒す", (value) => {
    for (const targetAt of [value, { offset: value, target: "よい" }]) {
      const read = readStoredTarget({ target: STORED_TARGET_PLACEHOLDER, targetAt });
      expect(read.targetOffset).toBe(-1);
      expect(targetOffsetIn({ original: "、よい、よい", ...read })).toBe(-1);
    }
  });
});

describe("古い版に、別の語へ当てさせない書き方", () => {
  const built = buildFinding("C:/作品", draft(), LINE, TIME)!;

  it("ファイルの target は断りの文で、位置を読まない側は原文の中に見つけられない", () => {
    const row = JSON.parse(storedLine(built)) as Record<string, unknown>;
    expect(row.target).toBe(STORED_TARGET_PLACEHOLDER);
    expect(row.targetAt).toEqual({ offset: 6, target: "よい" });
    expect(row).not.toHaveProperty("targetOffset");
    // 1.17.1 までの当て方（`original.indexOf(target)`）
    expect(LINE.indexOf(String(row.target))).toBe(-1);
    // 番号は本当の語で作る
    expect(row.id).toBe(findingIdOf("C:/作品", draft()));
  });

  it("古い版が書き直して欄の落ちた行は、新しい版でも当たらない", () => {
    const { targetAt: _targetAt, ...old } = JSON.parse(storedLine(built)) as Record<string, unknown>;
    const [read] = parseFindingLines(JSON.stringify(old));
    expect(applyFindingToText(LINE, { ...(read as Finding), line: 1 })).toEqual({ kind: "targetMissing" });
  });

  it("欄の無い指摘の行は、1バイトも変わらない", () => {
    const plain = buildFinding("C:/作品", draft({ targetOffset: undefined }), LINE, TIME)!;
    expect(storedLine(plain)).toBe(JSON.stringify({ kind: "finding", ...plain }));
  });
});

describe("この行の何番目か・まだ残っているか", () => {
  it("位置の欄のある指摘だけに付く", () => {
    const at = (targetOffset?: number) => describeTargetOrdinal({ original: LINE, target: "よい", targetOffset });
    expect([at(3), at(6), at(undefined), at(-1), at(5)]).toEqual([
      "（この行の2つめ）", "（この行の3つめ）", "", "", "",
    ]);
  });

  it("記号の連なりは1本を1つと数える", () => {
    expect(describeTargetOrdinal({ original: "え…あ……う…", target: "…", targetOffset: 6 })).toBe("（この行の2つめ）");
    // 続けて並ぶ語は、重ねずに数える（「ああああ」の「ああ」は2つ）
    expect(describeTargetOrdinal({ original: "ああああ", target: "ああ", targetOffset: 2 })).toBe("（この行の2つめ）");
    expect(wordRemains("え……あ……", "…")).toBe(false);
    expect(wordRemains("え……あ…", "…")).toBe(true);
  });
});
