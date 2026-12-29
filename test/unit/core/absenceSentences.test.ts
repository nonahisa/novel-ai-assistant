import { expect, test } from "vitest";
import { withoutAbsenceSentences } from "../../../src/core/settingsEnrichCheck";

/** 書いてないことを言うだけの文は、設定の値にしない（gemma4 の実際の答え。2026-12-29） */
test.each([
  ["（本文から明確な肩書きは不明）", ""],
  ["本文の抜粋からは見当たりません", ""],
  ["外見に関する具体的な記述は本文の抜粋からは見当たりません。", ""],
  ["服装に関する具体的な記述は本文からは確認できません。ただし、魔法の鞄を所持している。", "魔法の鞄を所持している。"],
  ["行方は不明。素性は誰にも確認できない。", "行方は不明。素性は誰にも確認できない。"],
  ["銀髪。\n背が高い。", "銀髪。\n背が高い。"],
])("%s", (answer, kept) => {
  expect(withoutAbsenceSentences(answer)).toBe(kept);
});
