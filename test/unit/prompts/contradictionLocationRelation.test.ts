import { describe, expect, test } from "vitest";
import {
  buildContradictionCheckPrompt,
  CONTRADICTION_CATEGORIES,
  LIGHT_CATEGORIES,
  LOCATION_RELATION_CHECK_ITEM,
} from "../../../src/prompts/contradictionCheck";
import { echoesInstruction } from "../../../src/core/contradictionValidation";

/**
 * 矛盾検知（P-12 1.11）の観点「場所」に足した、位置関係の照らし方
 * （作者の指示 2026-09-17。設計書6.93.5、順3）。
 *
 * 材料の【場所設定】に「位置関係: …」の行が載る（`describeLocation`。
 * `test/unit/core/contradictionMaterial.test.ts` が見張る）。ここでは、
 * それを本文の移動・描写と照らすよう、観点「場所」の行に書いてあるかを見る。
 */
function input(
  overrides: Partial<Parameters<typeof buildContradictionCheckPrompt>[0]> = {}
) {
  return {
    chapterLabel: "第3話",
    chunkTextWithLineNumbers: "1: 港から南へ歩いて、学校に着いた。",
    characterDetails: "名前: 月島 灯",
    locationDetails: "名前: 学校\n位置関係: 港の北",
    worldviewSummary: "",
    previousSynopses: "",
    categories: CONTRADICTION_CATEGORIES,
    ...overrides,
  };
}

describe("観点「場所」の位置関係", () => {
  test("観点に「場所」を送る回は、位置関係と照らす指示が場所の行に入る", () => {
    const prompt = buildContradictionCheckPrompt(input());
    const placeLine = prompt
      .split("\n")
      .find((line) => /^\d+\. 場所：/.test(line));
    expect(placeLine).toContain(LOCATION_RELATION_CHECK_ITEM);
    // 材料の行の見出し（「位置関係」）と指示の言葉が揃っている
    expect(LOCATION_RELATION_CHECK_ITEM).toContain("「位置関係」");
    expect(prompt).toContain("位置関係: 港の北");
  });

  test("「場所」を送らない回（light）には、位置関係の指示が出ない", () => {
    expect(LIGHT_CATEGORIES).not.toContain("場所");
    const prompt = buildContradictionCheckPrompt(
      input({ categories: LIGHT_CATEGORIES })
    );
    expect(prompt).not.toContain(LOCATION_RELATION_CHECK_ITEM);
  });

  /*
    **指示の言葉は答えとして返ってくる**（CLAUDE.md「繰り返し起きた失敗」3番）。
    「食い違う移動・描写がないか」を textSays に写した指摘は、何が食い違ったのかを
    述べていないので検算で落とす。
  */
  test("指示の写しは検算で写しと見る。本物の指摘は見ない", () => {
    expect(echoesInstruction(LOCATION_RELATION_CHECK_ITEM)).toBe(true);
    expect(echoesInstruction("「位置関係」と食い違う移動・描写がないか")).toBe(true);
    expect(echoesInstruction("位置関係")).toBe(false);
    expect(
      echoesInstruction("設定では学校は港の北にあるが、本文では港から南へ歩いて着く")
    ).toBe(false);
  });
});
