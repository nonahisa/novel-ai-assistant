import { describe, expect, test } from "vitest";
import { FINDING_TONES } from "../../../src/core/sceneMemoRows";
import { FINDING_LINE_LAYER_SCRIPT, findingLineLayerCss } from "../../../src/views/findingLineLayerScript";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

/** 校正の波線の重ねる層（設計書6.25.15）。線の場所そのものは、窓の出ない Edge で確かめる */
describe("校正の波線の層", () => {
  test("校正・メモパネルの色が全部ある（種類を足したら、線の色も付く）", () => {
    const css = findingLineLayerCss();
    for (const [key, color] of Object.entries(FINDING_TONES)) {
      expect(css).toContain(`.pl-finding-${key} { stroke: ${color}; }`);
    }
  });

  test("押しても下の字に届き、どの入口の画面にも1つだけある", () => {
    expect(findingLineLayerCss()).toMatch(/#prooflines \{[^}]*pointer-events: none;/);
    for (const options of [{}, { scriptSurface: true }, { noteSurface: true }]) {
      const html = buildManuscriptEditorHtml("N", "self", undefined, options);
      expect(html.split('<svg id="prooflines" aria-hidden="true">').length - 1).toBe(1);
      expect(html.split('<button id="findingLines"').length - 1).toBe(1);
    }
  });

  test("本文にも、字の描き方にも触らない", () => {
    expect(FINDING_LINE_LAYER_SCRIPT).not.toMatch(/(write|compose|rline)\.(innerHTML|textContent|value)\s*=/);
    expect(FINDING_LINE_LAYER_SCRIPT).not.toMatch(/CSS\.highlights|text-decoration/);
    expect(FINDING_LINE_LAYER_SCRIPT).not.toMatch(/`|\$\{/);
  });
});
