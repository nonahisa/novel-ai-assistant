import { describe, expect, test } from "vitest";
import { describeCandidateCounts } from "../../../src/core/factContradiction";

/** 完了の知らせの「機械が挙げた候補」の1句（設計書6.88.8） */
describe("describeCandidateCounts", () => {
  const base = { candidates: 0, candidateNote: "", allowedSkipped: 0, dismissedSkipped: 0 };

  test("落としたものが無ければ、これまでどおり", () => {
    expect(describeCandidateCounts(base)).toBe("機械が挙げた候補 0件");
    expect(describeCandidateCounts({ ...base, candidates: 2, candidateNote: "状態 2件" })).toBe(
      "機械が挙げた候補 2件（状態 2件）"
    );
  });

  test("全部落とした回も「0件」とは言わず、挙げた数と落とした数が合う", () => {
    expect(describeCandidateCounts({ ...base, allowedSkipped: 1, dismissedSkipped: 2 })).toBe(
      "機械が挙げた候補 3件（意図的と登録済みの 1件・見送り済みの 2件は出していません。残り 0件）"
    );
  });

  test("残りがあれば内訳を添える", () => {
    expect(
      describeCandidateCounts({
        ...base,
        candidates: 1,
        candidateNote: "設定 1件",
        allowedSkipped: 1,
      })
    ).toBe("機械が挙げた候補 2件（意図的と登録済みの 1件は出していません。残り 1件：設定 1件）");
  });
});
