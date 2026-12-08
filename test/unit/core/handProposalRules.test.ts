import { describe, expect, test } from "vitest";
import {
  handProposalCategory,
  handProposalHistory,
  handSelectionOf,
  isOpinionOnlyAnswer,
  matchesSavedText,
  quoteHandTarget,
} from "../../../src/core/handProposalRules";
import {
  HAND_EDIT_CATEGORY,
  HAND_MEMO_CATEGORY,
  buildHandProposal,
  handProposalTarget,
} from "../../../src/models/proposal";

/**
 * 修正提案の決まり（設計書5.6.1.1）を、vscode に触らない core へ移したもの。
 * モバイル版も同じ関数を通すので、パソコン版の今の動き（`features/handProposal.ts` に
 * あった判定）と同じ答えになることを、今の形の例で押さえる。
 */
describe("handSelectionOf：選んだ所を1行の中の範囲へ整える", () => {
  const lines = ["彼は走った。", "二行目の文。"];
  const lengthOf = (line: number): number => lines[line]?.length ?? 0;

  test("3回押しで次の行の頭まで選んだときは、その行の終わりまでとして読む", () => {
    expect(
      handSelectionOf({ startLine: 0, startCharacter: 0, endLine: 1, endCharacter: 0 }, lengthOf, "edit")
    ).toEqual({ ok: true, line: 0, start: 0, end: 6, empty: false });
  });

  test("行をまたいだ選択は断る（修正提案もメモも）", () => {
    for (const kind of ["edit", "memo"] as const) {
      expect(
        handSelectionOf({ startLine: 0, startCharacter: 2, endLine: 1, endCharacter: 1 }, lengthOf, kind)
      ).toEqual({ ok: false, problem: "multiLine" });
    }
  });

  test("修正提案は選んでいないと断る。メモは行ぜんたいを指して通す", () => {
    const caret = { startLine: 1, startCharacter: 3, endLine: 1, endCharacter: 3 };
    expect(handSelectionOf(caret, lengthOf, "edit")).toEqual({ ok: false, problem: "noSelection" });
    expect(handSelectionOf(caret, lengthOf, "memo")).toEqual({
      ok: true,
      line: 1,
      start: 3,
      end: 3,
      empty: true,
    });
  });

  test("行をまたぐかを先に見る（パソコン版の今の順）", () => {
    // 3回押しの形に当たらない行またぎで、かつ桁が同じでも「行をまたぐ」で断る
    expect(
      handSelectionOf({ startLine: 0, startCharacter: 2, endLine: 2, endCharacter: 2 }, lengthOf, "edit")
    ).toEqual({ ok: false, problem: "multiLine" });
  });

  test("3回押しの形でなければ、行の長さを訊かない（画面の行を余計に読まない）", () => {
    let asked = 0;
    handSelectionOf(
      { startLine: 0, startCharacter: 1, endLine: 0, endCharacter: 3 },
      () => {
        asked++;
        return 0;
      },
      "edit"
    );
    expect(asked).toBe(0);
  });
});

describe("isOpinionOnlyAnswer：訊く窓の「意見だけ」の見分け", () => {
  test("空にしたとき・選んだ所のまま残したときが意見だけ", () => {
    expect(isOpinionOnlyAnswer("", "走った")).toBe(true);
    expect(isOpinionOnlyAnswer("走った", "走った")).toBe(true);
    expect(isOpinionOnlyAnswer("駆けた", "走った")).toBe(false);
  });

  test("組み立てた提案の suggestion が空になるときと一致する", () => {
    for (const suggestion of ["", "走った", "駆けた"]) {
      const built = buildHandProposal({
        file: "本文/01.txt",
        line: 1,
        original: "走った",
        target: "走った",
        suggestion,
        reason: "理由",
        proposer: "kmizu",
        time: "2026-12-08T00:00:00.000Z",
        category: HAND_EDIT_CATEGORY,
      });
      if (!built.ok) throw new Error(built.reason);
      expect(isOpinionOnlyAnswer(suggestion, "走った")).toBe(built.proposal.suggestion === "");
    }
  });
});

describe("matchesSavedText：置く直前に、保存されている本文と照らす", () => {
  const saved = "一行目。\n彼は走った。彼は走った。\n";

  test("2つ目を選んだ提案は、2つ目の位置で合う", () => {
    const picked = handProposalTarget("彼は走った。彼は走った。", 8, 11);
    if (!picked.ok) throw new Error(picked.reason);
    const proposal = { line: 2, original: picked.original, target: picked.target };
    expect(matchesSavedText(saved, proposal, { start: 8, empty: false })).toBe(true);
    // 画面で選んだ桁と、保存されている本文で当たる桁が違えば合わない
    expect(matchesSavedText(saved, proposal, { start: 2, empty: false })).toBe(false);
  });

  test("メモ（選んでいない）は行の頭に当たれば合う", () => {
    const proposal = { line: 1, original: "一行目。", target: "一行目。" };
    expect(matchesSavedText(saved, proposal, { start: 3, empty: true })).toBe(true);
  });

  test("保存されている本文にその文が無ければ合わない（保存していない変更）", () => {
    const proposal = { line: 1, original: "書きかけ", target: "書きかけ" };
    expect(matchesSavedText(saved, proposal, { start: 0, empty: false })).toBe(false);
  });
});

describe("分類と編集履歴の文", () => {
  test("分類は修正提案とメモで分ける", () => {
    expect(handProposalCategory("edit")).toBe(HAND_EDIT_CATEGORY);
    expect(handProposalCategory("memo")).toBe(HAND_MEMO_CATEGORY);
  });

  test("直した案があれば「→」、意見だけなら長い文を頭20字で引く", () => {
    expect(handProposalHistory("edit", 3, { target: "走った", suggestion: "駆けた" })).toEqual({
      action: "修正を提案した",
      detail: "3行 「走った」→「駆けた」",
    });
    const long = "あいうえおかきくけこさしすせそたちつてとなにぬねの";
    expect(handProposalHistory("memo", 5, { target: long, suggestion: "" })).toEqual({
      action: "メモを提案として置いた",
      detail: `5行 「${long.slice(0, 20)}…」への意見`,
    });
  });

  test("引用は20字までそのまま、超えたら頭20字と「…」", () => {
    expect(quoteHandTarget("あ".repeat(20))).toBe("あ".repeat(20));
    expect(quoteHandTarget("あ".repeat(21))).toBe(`${"あ".repeat(20)}…`);
  });
});
