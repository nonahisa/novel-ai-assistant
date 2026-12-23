import { describe, expect, it } from "vitest";
import { sha1Text } from "../../../src/core/hash";
import { factVerifyPromptVersion } from "../../../src/core/factContradictionFlow";
import {
  buildContradictionVerifyPrompt,
  CONTRADICTION_VERIFY_SYSTEM_PROMPT,
  type VerifySource,
} from "../../../src/prompts/contradictionVerify";

/**
 * 1つの照合の文面を足す・直すときに、**ほかの照合の頼みの文と控えの鍵が1字も変わらない**
 * ことを見張る。変わると、有料のAIで済ませた確かめまで全部送り直しになる（実装ルール4）。
 *
 * 下の指紋は、知識の文面（knowledge 1.0）を足す前のコードで取った。**版を上げずに
 * ここの値だけを書き換えない**——文面を変えるなら、その照合の版も一緒に上げる
 */
const BASE = {
  chapterLabel: "第2話",
  contextWithLineNumbers: "1: 一行目。\n2: 二行目。",
  excerpt: "二行目。",
  settingSays: "第1話 1行目・地の文：項目＝甲",
  textSays: "第2話 2行目・地の文：項目＝乙",
  category: "状態",
  travel: { travelTime: "所要", reading: "読み", timeCue: "時", leftContext: "1: 前", pendingDistance: true },
  identity: { record: "記録", reading: "読み" },
  death: { reading: "読み", deathContext: "1: 死" },
  futureFacts: ["事実の文"],
  detectionNote: "補足",
};

function fingerprintOfPrompts(source: VerifySource | undefined): string {
  const prompts = [false, true].flatMap((smallModel) =>
    ["", "第1話"].map((settingKnownAt) =>
      buildContradictionVerifyPrompt({ ...BASE, smallModel, settingKnownAt, source })
    )
  );
  return sha1Text(JSON.stringify([CONTRADICTION_VERIFY_SYSTEM_PROMPT, ...prompts]));
}

describe("ほかの照合の、確かめの文面と鍵", () => {
  it.each([
    [undefined, "307f9863b9b4f91029fa5c0d7f71ec46f86fd921"],
    ["settled", "307f9863b9b4f91029fa5c0d7f71ec46f86fd921"],
    ["future", "43e8ba4173761b87f233aaad51d7b0ced7c149f1"],
    ["travel", "995a05fb5ae95eb4429ab36f60fc7f01acb1acf1"],
    ["identity", "b5e612207e95619600e7b21f3cc6c2a436c8ac3b"],
    ["death", "e9f8a28e8373b8bb7023d2091ca5ab6b23a4615a"],
  ] as const)("%s の頼みの文は1字も変わらない", (source, fingerprint) => {
    expect(fingerprintOfPrompts(source)).toBe(fingerprint);
  });

  it("控えの鍵に入れる版も変わらない", () => {
    expect([
      factVerifyPromptVersion("settled"),
      factVerifyPromptVersion("travel", false),
      factVerifyPromptVersion("travel", true),
      factVerifyPromptVersion("identity"),
      factVerifyPromptVersion("death"),
    ]).toEqual(["1.2", "1.2:travel1.0", "1.2:travel1.1", "1.2:identity1.0", "1.2:death1.1"]);
  });
});
