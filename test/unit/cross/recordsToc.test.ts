import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { TITLE_MAX, TOC_NAME, buildToc, kindOf, monthToc, readRecords, recordEntries, shorten } from "../../../scripts/recordsToc.mjs";

/**
 * 月ごとの記録の目次（docs/記録の目次.md）の作り方と、古くなっていないかを見張る。
 */
describe("記録の目次の作り方", () => {
  const text = [
    "# 作業の記録 2026年8月",
    "## 8. 作業の記録",
    "#### 2026-08-08 Geminiの400",
    "#### 教訓",
    "## 目次",
    "### 【配布】2026-08-09：v1 を出した",
    "```",
    "### 【配布】囲みの中",
    "```",
    "### 【測定・訂正】2026-08-10：測り直した",
    "### 【配布】2026-08-11：v2 を出した",
  ].join("\r\n");

  test("章・節・日付で始まる小見出しを載せ、目次・囲みの中・日付の無い小見出しは載せない", () => {
    expect(recordEntries(text).map((e) => e.title)).toEqual([
      "8. 作業の記録",
      "2026-08-08 Geminiの400",
      "【配布】2026-08-09：v1 を出した",
      "【測定・訂正】2026-08-10：測り直した",
      "【配布】2026-08-11：v2 を出した",
    ]);
  });

  test("月ごと・種類ごとにまとめ、種類の中は書いた順に並べる", () => {
    expect(monthToc("記録-2026-08.md", text).split("\n").filter(Boolean)).toEqual([
      "## 2026年8月（記録-2026-08.md）",
      "### 種類の印なし",
      "- 8. 作業の記録",
      "- 2026-08-08 Geminiの400",
      "### 配布",
      "- 【配布】2026-08-09：v1 を出した",
      "- 【配布】2026-08-11：v2 を出した",
      "### 測定",
      "- 【測定・訂正】2026-08-10：測り直した",
    ]);
  });

  test("種類は頭の語にまとめ、版の番号は種類とみなさない", () => {
    expect(kindOf("【実機確認：合格】x")).toBe("実機確認");
    expect(kindOf("【実装＋測定】x")).toBe("実装");
    expect(kindOf("【0.73.6】x")).toBe("種類の印なし");
    expect(kindOf("後ろに【配布】")).toBe("種類の印なし");
  });

  test("長い題は頭から切り、切った所までは元の見出しと同じ", () => {
    const long = "あ".repeat(TITLE_MAX) + "い";
    expect(shorten(long)).toBe(`${"あ".repeat(TITLE_MAX)}…`);
    expect(shorten("短い")).toBe("短い");
  });

  test("月は古い順に並び、記録でないファイルは無視する", () => {
    const toc = buildToc([
      { name: "記録-2026-10.md", text: "" },
      { name: "設計書.md", text: "## 章" },
      { name: "記録-2026-09.md", text: "" },
    ]);
    expect(toc.match(/^## .*$/gm)).toEqual(["## 2026年9月（記録-2026-09.md）", "## 2026年10月（記録-2026-10.md）"]);
  });
});

describe("記録の目次の見張り", () => {
  // いちばん新しい月は見ない。記録は1日に何度も、複数のセッションが足すので、
  // 見張ると記録だけの push で CI が落ち続ける。過ぎた月は動かないので厳しく見る
  test("過ぎた月の目次が、記録の見出しと同じ（違ったら node scripts/recordsToc.mjs で作り直す）", () => {
    const toc = readFileSync(`docs/${TOC_NAME}`, "utf-8").replace(/\r\n/g, "\n");
    const past = readRecords("docs").slice(0, -1);
    expect(past.length).toBeGreaterThan(0);
    const stale = past.filter((f) => !toc.includes(`${monthToc(f.name, f.text).trimEnd()}\n\n## `)).map((f) => f.name);
    expect(stale).toEqual([]);
  });
});
