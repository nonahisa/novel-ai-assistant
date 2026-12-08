import { describe, expect, it } from "vitest";
import {
  COMMUNITY_GUIDE_SENTENCE,
  HIDDEN_MATERIAL_PATTERNS,
  appendCommunityGuide,
  pointsAtHiddenMaterial,
} from "../../../src/core/helpCommunityGuide";
import { OPEN_COMMUNITY_LABEL } from "../../../src/core/community";

describe("見えない資料を指した答えへの Discord の案内（設計書6.27.9）", () => {
  it("材料を渡した回で、見えない資料の名前が出たら末尾に1文だけ足す", () => {
    const reply = "使い方の補足に記載されています。語り手の印を付けてください。";
    const out = appendCommunityGuide(reply, true);
    expect(out.startsWith(reply)).toBe(true);
    expect(out.endsWith(COMMUNITY_GUIDE_SENTENCE)).toBe(true);
    expect(COMMUNITY_GUIDE_SENTENCE).toContain(`［${OPEN_COMMUNITY_LABEL}］`);
  });

  it("名前が出ていない答えには足さない", () => {
    const reply = "語り手の印を付けると、取り違えを防げます。";
    expect(appendCommunityGuide(reply, true)).toBe(reply);
  });

  it("材料を渡していない回は、名前のような語が出ても足さない", () => {
    const reply = "この作品の目次では、第3話が長すぎます。よくある質問の形にまとめては。";
    expect(appendCommunityGuide(reply, false)).toBe(reply);
  });

  it("二重に足さない", () => {
    const once = appendCommunityGuide("よくある質問に載っています。", true);
    expect(appendCommunityGuide(once, true)).toBe(once);
  });

  it("見出しの名前・よくある質問・目次を指す形を拾う", () => {
    for (const text of [
      "【最近足した機能】にあります",
      "最近足した機能に書かれています",
      "よくある質問によると",
      "目次では見当たりません",
      "目次に載っていません",
      "参考資料を見てください",
      "資料に記載があります",
    ]) {
      expect(pointsAtHiddenMaterial(text), text).toBe(true);
    }
  });

  it("作者の作品の資料や目次の話は拾わない", () => {
    for (const text of ["設定資料に記載の人物です", "第1話の目次を整えましょう", "目次の語を直す"]) {
      expect(pointsAtHiddenMaterial(text), text).toBe(false);
    }
  });

  it("数える語の一覧は空でない", () => {
    expect(HIDDEN_MATERIAL_PATTERNS.length).toBeGreaterThan(0);
  });
});

import { chatValidate } from "../../../src/mcp/tools/chat";
import { buildWorkChatSystemPrompt } from "../../../src/prompts/workChat";

describe("MCP の道と頼み方の文", () => {
  const reply = JSON.stringify({ reply: "使い方の補足に記載されています。" });

  it("MCP の検算も同じ後処理を通る（材料を渡した回だけ）", () => {
    expect(chatValidate({ response: reply, helpMaterials: true }).answer.reply).toContain(
      COMMUNITY_GUIDE_SENTENCE
    );
    expect(chatValidate({ response: reply }).answer.reply).not.toContain(COMMUNITY_GUIDE_SENTENCE);
  });

  it("頼み方の文：材料を渡した回だけ Discord を行き先に言い、創作の相談の文は変わらない", () => {
    const withHelp = buildWorkChatSystemPrompt({ featureIndex: true, helpMaterials: true });
    const without = buildWorkChatSystemPrompt({ featureIndex: true, helpMaterials: false });
    expect(withHelp).toContain(`［${OPEN_COMMUNITY_LABEL}］`);
    expect(without).not.toContain(OPEN_COMMUNITY_LABEL);
    const craft = buildWorkChatSystemPrompt({ featureIndex: false, helpMaterials: false });
    expect(craft).not.toContain("Discord");
  });
});
