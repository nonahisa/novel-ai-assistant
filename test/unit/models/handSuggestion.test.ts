import { describe, expect, test } from "vitest";
import { handSuggestionOf } from "../../../src/models/proposal";

/**
 * 手で書いた直した案のうち、提案に残すもの（`buildHandProposal` と、訊く窓の「意見だけ」の
 * 見分けが共有する。1.14.7 で `buildHandProposal` の中の式から取り出した）
 */
describe("handSuggestionOf", () => {
  test("選んだ所と同じなら直していない（空＝意見だけ）", () => {
    expect(handSuggestionOf("走った", "走った")).toBe("");
  });

  test("空はそのまま空", () => {
    expect(handSuggestionOf("", "走った")).toBe("");
  });

  test("直した案はそのまま残す（前後の空白も削らない）", () => {
    expect(handSuggestionOf("駆けた", "走った")).toBe("駆けた");
    expect(handSuggestionOf(" 走った", "走った")).toBe(" 走った");
  });
});
