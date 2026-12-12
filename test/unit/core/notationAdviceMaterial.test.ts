import { describe, expect, test } from "vitest";
import { notationMaterial } from "../../../src/core/notationAdviceMaterial";
import type { NotationVariantGroup } from "../../../src/core/notationVariants";
import {
  NOTATION_ADVICE_EXCERPTS_PER_FORM,
  NOTATION_ADVICE_EXCERPT_MAX_CHARS,
} from "../../../src/prompts/notationAdvice";

// モバイル版が借りるため features/checkNotation.ts から core へ移した（1.19.2）
function occurrence(lineText: string, line: number) {
  return { filePath: "/w/本文/第1話.txt", line, lineText, column: 0 };
}

describe("「AIに訊く」へ渡す材料（notationMaterial）", () => {
  test("表記ごとに数と出現例を渡す。抜粋は件数と字数に上限があり、空の行は外す", () => {
    const long = "あ".repeat(NOTATION_ADVICE_EXCERPT_MAX_CHARS + 20);
    const group: NotationVariantGroup = {
      kind: "kana_kanji",
      key: "kana_kanji:良い",
      label: "良い ↔ よい",
      forms: [
        {
          surface: "良い",
          occurrences: [
            occurrence("  良い天気だ。  ", 1),
            occurrence("   ", 2),
            occurrence(long, 3),
            ...Array.from({ length: NOTATION_ADVICE_EXCERPTS_PER_FORM + 2 }, (_, i) =>
              occurrence(`良い${i}`, 10 + i)
            ),
          ],
        },
        { surface: "よい", occurrences: [occurrence("よい子。", 5)] },
      ],
    };
    const material = notationMaterial(group);
    expect(material.label).toBe("良い ↔ よい");
    expect(material.forms.map((form) => [form.surface, form.count])).toEqual([
      ["良い", 3 + NOTATION_ADVICE_EXCERPTS_PER_FORM + 2],
      ["よい", 1],
    ]);
    // 先頭から上限の件数だけ取り、そのうち空の行を外す（取ってから外すので1件減る）
    const excerpts = material.forms[0].excerpts;
    expect(excerpts[0]).toBe("良い天気だ。");
    expect(excerpts).not.toContain("");
    expect(excerpts.length).toBeLessThanOrEqual(NOTATION_ADVICE_EXCERPTS_PER_FORM);
    expect(excerpts.every((text) => text.length <= NOTATION_ADVICE_EXCERPT_MAX_CHARS)).toBe(true);
    expect(material.forms[1].excerpts).toEqual(["よい子。"]);
  });
});
