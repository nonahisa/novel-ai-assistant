import { describe, expect, test } from "vitest";
import { buildWorksInfoPanelHtml } from "../../../src/views/worksInfoPanelHtml";

/** 作品情報一覧の画面（設計書6.68.10）。押したときの動きは E2E（`worksInfo.test.ts`）が見る */
describe("作品情報一覧の画面", () => {
  const html = buildWorksInfoPanelHtml("NONCE123", "vscode-resource:");
  const script = html.slice(html.indexOf(">", html.indexOf("<script")) + 1, html.indexOf("</script>"));

  test("スクリプトは nonce つきの1つだけで、外からの読み込みは許さない", () => {
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'nonce-NONCE123'");
    expect(html.match(/<script/g)).toHaveLength(1);
  });

  test("埋め込みのスクリプトは JavaScript として読め、展開し損ねが残っていない", () => {
    expect(() => new Function(script)).not.toThrow();
    expect(script).not.toContain("${");
    expect(script).not.toContain("`");
    // 作品名を HTML として入れない
    expect(script).not.toContain("innerHTML");
  });
});
