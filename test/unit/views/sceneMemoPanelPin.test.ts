import { describe, expect, test } from "vitest";
import { buildSceneMemoPanelHtml } from "../../../src/views/sceneMemoPanelHtml";

/**
 * 校正・メモパネルの上の「いま出している作品と話」と［この話に固定］（作者の頼み 2026-12-06。
 * 設計書6.40.4）。
 */
const html = buildSceneMemoPanelHtml("N", "vscode-resource:");
const body = html.slice(html.indexOf("<body>"));

describe("見出しとピン", () => {
  test("［この話に固定］の押し口があり、押すと拡張機能へ pin を送る", () => {
    expect(body).toMatch(/<button id="pin"[^>]*>この話に固定<\/button>/);
    expect(body).toContain('post("pin", { pinned: !(data && data.pinned) })');
  });

  test("パネルの本文は「校正・メモパネル」の見出しから始まる（画面の自動テストがこれで面を見分ける）", () => {
    const h1 = body.indexOf('<h1 id="title">校正・メモパネル</h1>');
    expect(h1).toBeGreaterThan(-1);
    expect(h1).toBeLessThan(body.indexOf('id="showing"'));
    expect(h1).toBeLessThan(body.indexOf('id="pin"'));
  });
});
