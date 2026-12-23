import { describe, expect, test } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import {
  NOTE_COVER_BUTTON_HTML,
  NOTE_COVER_CSS,
  NOTE_COVER_PANEL_HTML,
  NOTE_COVER_SOURCE,
} from "../../../src/views/noteCoverScript";
import { NOTE_SURFACE_BAR_HTML, NOTE_SURFACE_CSS, NOTE_SURFACE_SOURCE } from "../../../src/views/noteSurfaceScript";
import { NOTE_COVER_PRESETS, NOTE_COVER_SIZE } from "../../../src/core/noteCover";

/**
 * 扉絵の窓（設計書6.122）の画面の部品。
 *
 * - 原稿（note）の画面にだけ入る（ほかの入口の画面には［扉絵］も窓も無い）
 * - canvas は実寸の 1280×670、ボタンは名詞の形
 * - 既定の配色は core の一覧を埋める（写しを作らない）
 */

describe("扉絵の窓は原稿（note）の画面にだけ入る", () => {
  test("note の面の部品の中に入っている", () => {
    expect(NOTE_SURFACE_BAR_HTML).toContain(NOTE_COVER_BUTTON_HTML);
    expect(NOTE_SURFACE_BAR_HTML).toContain(NOTE_COVER_PANEL_HTML);
    expect(NOTE_SURFACE_CSS).toContain(NOTE_COVER_CSS);
    expect(NOTE_SURFACE_SOURCE).toContain(NOTE_COVER_SOURCE);
  });

  test("ほかの入口の画面には出ない", () => {
    for (const options of [{}, { scriptSurface: true }]) {
      const html = buildManuscriptEditorHtml("N", "C", undefined, options);
      expect(html).not.toContain("noteCover");
      expect(html).not.toContain("扉絵");
    }
    expect(buildManuscriptEditorHtml("N", "C", undefined, { noteSurface: true })).toContain('id="noteCoverOpen"');
  });
});

describe("窓の作り", () => {
  test("canvas は実寸、ボタンの並びと名前（［AI 配色］はメニューの名前を名詞の形にする決まり〈作者 2026-11-29〉で短くした。名詞の形への改名は作者の判断待ち）", () => {
    expect(NOTE_COVER_PANEL_HTML).toContain(
      `<canvas id="noteCoverCanvas" width="${NOTE_COVER_SIZE.width}" height="${NOTE_COVER_SIZE.height}">`
    );
    const labels = [...(NOTE_COVER_BUTTON_HTML + NOTE_COVER_PANEL_HTML).matchAll(/<button id="(\w+)">([^<]+)</g)].map(
      (m) => [m[1], m[2]]
    );
    expect(labels).toEqual([
      ["noteCoverOpen", "扉絵"],
      ["noteCoverAi", "AI 配色"],
      ["noteCoverNext", "別の配色"],
      ["noteCoverSave", "保存"],
      ["noteCoverFile", "画像の選択"],
      ["noteCoverClose", "閉じる"],
    ]);
  });

  test("既定の配色は core の一覧をそのまま埋める", () => {
    expect(NOTE_COVER_SOURCE).toContain(`var noteCoverPresets = ${JSON.stringify(NOTE_COVER_PRESETS)};`);
  });

  test("拡張機能へ送るのは雰囲気の語と番号だけ（題・本文は送らない）", () => {
    const ask = /type: "noteCoverAsk",([\s\S]*?)\}\);/.exec(NOTE_COVER_SOURCE)?.[1] ?? "";
    expect(ask).toContain("mood:");
    expect(ask).toContain("fallbackIndex:");
    expect(ask).not.toMatch(/title|text/);
  });

  test("埋める先（テンプレートリテラル）を壊す字を含まない", () => {
    for (const piece of [NOTE_COVER_SOURCE, NOTE_COVER_CSS, NOTE_COVER_PANEL_HTML, NOTE_COVER_BUTTON_HTML]) {
      expect(piece).not.toContain("`");
      expect(piece).not.toContain("${");
    }
  });
});
