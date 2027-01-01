import { expect, test } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

/** 右の線の欄へただ focus() で戻すと、画面が話の頭まで流れる（2027-01-01）。動きは test/e2e/manuscriptCopyKeepsView */
test("右の線の欄へ焦点を入れるのは rlFocus だけ", () => {
  const html = buildManuscriptEditorHtml("n", "'self'", undefined, {});
  expect(html).toContain("rline.focus({ preventScroll: true });");
  expect(html).not.toMatch(/rline\.focus\(\)\s*;/u);
});
