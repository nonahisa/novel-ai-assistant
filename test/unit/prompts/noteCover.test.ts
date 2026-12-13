import { describe, expect, test } from "vitest";
import {
  buildNoteCoverPrompt,
  NOTE_COVER_SCHEMA,
  NOTE_COVER_SYSTEM_PROMPT,
} from "../../../src/prompts/noteCover";
import { NOTE_COVER_PATTERNS, NOTE_COVER_PLACEMENTS } from "../../../src/core/noteCover";

/**
 * P-56 扉絵の配色（設計書6.122）。
 *
 * - 送るのは題と雰囲気の語だけ（本文を受け取る口が無い）
 * - 図案と置き場の鍵は core の一覧と同じもの（写しを作らない）
 */

describe("頼み方", () => {
  test("題と雰囲気の語が入り、鍵の一覧がすべて並ぶ", () => {
    const prompt = buildNoteCoverPrompt({ title: "雨の日の取材メモ", mood: "夜 静か" });
    expect(prompt).toContain("【記事の題】雨の日の取材メモ");
    expect(prompt).toContain("【雰囲気】夜 静か");
    for (const key of [...NOTE_COVER_PATTERNS, ...NOTE_COVER_PLACEMENTS]) {
      expect(prompt).toContain(`- ${key}：`);
    }
  });

  test("雰囲気の語が空なら、題から考えるように言う", () => {
    expect(buildNoteCoverPrompt({ title: "題", mood: "" })).toContain("指定なし");
  });

  test("例の色を書かない（書くとそのまま返ってくる）", () => {
    for (const text of [NOTE_COVER_SYSTEM_PROMPT, buildNoteCoverPrompt({ title: "題", mood: "" })]) {
      expect(text).not.toMatch(/#[0-9A-Fa-f]{6}/);
    }
  });
});

describe("受け取る形", () => {
  test("図案と置き場の enum は core の一覧と同じ", () => {
    expect(NOTE_COVER_SCHEMA.properties.pattern.enum).toEqual([...NOTE_COVER_PATTERNS]);
    expect(NOTE_COVER_SCHEMA.properties.placement.enum).toEqual([...NOTE_COVER_PLACEMENTS]);
    expect([...NOTE_COVER_SCHEMA.required].sort()).toEqual(
      ["accent", "background", "pattern", "placement", "text"]
    );
  });
});
