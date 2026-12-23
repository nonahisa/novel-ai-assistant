import { describe, expect, test } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import {
  NOTE_COVER_BUTTON_HTML,
  NOTE_COVER_CSS,
  NOTE_COVER_PANEL_HTML,
  NOTE_COVER_SOURCE,
} from "../../../src/views/noteCoverScript";
import { NOTE_SURFACE_BAR_HTML, NOTE_SURFACE_CSS, NOTE_SURFACE_SOURCE } from "../../../src/views/noteSurfaceScript";
import {
  NOTE_COVER_LOOSEN_GAIN,
  NOTE_COVER_PRESETS,
  NOTE_COVER_SIZE,
  NOTE_COVER_TITLE_BREAK,
  NOTE_COVER_TITLE_KEEP,
  NOTE_COVER_TITLE_KEEP_QUOTE,
} from "../../../src/core/noteCover";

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

  test("形の選び（既定は「題だけ」）と連載名の欄があり、連載名の欄は初めは隠れている", () => {
    const options = [...NOTE_COVER_PANEL_HTML.matchAll(/<option value="(\w+)">([^<]+)</g)].map((m) => [m[1], m[2]]);
    expect(options).toEqual([
      ["title", "題だけ"],
      ["series", "連載名と題"],
    ]);
    expect(NOTE_COVER_PANEL_HTML).toMatch(/<input id="noteCoverSeries"[^>]* hidden \/>/);
  });

  test("折り返しの決まりは core の1つを埋め、台本の中で壊れずに正規表現になる", () => {
    const sources = [
      ["noteCoverTitleBreak", NOTE_COVER_TITLE_BREAK],
      ["noteCoverTitleKeep", NOTE_COVER_TITLE_KEEP],
      ["noteCoverTitleKeepQuote", NOTE_COVER_TITLE_KEEP_QUOTE],
    ];
    const html = buildManuscriptEditorHtml("N", "C", undefined, { noteSurface: true });
    for (const [name, source] of sources) {
      const line = `var ${name} = ${JSON.stringify(source)};`;
      expect(html).toContain(line);
      expect(new Function(`${line} return new RegExp(${name}, "gu").source;`)()).toBe(new RegExp(source, "gu").source);
    }
  });

  describe("題の組み方の選び方（noteCoverPickFit）", () => {
    type Fit = { size: number; way: number } | null;
    const source = /function noteCoverPickFit[\s\S]*?\n  \}\n/.exec(NOTE_COVER_SOURCE)?.[0] ?? "";
    const pick = new Function(`${source} return noteCoverPickFit;`)() as (
      ways: ((smallest: number) => Fit)[],
      smallest: number,
      gain: number
    ) => Fit;
    /** 組み方ごとの、枠に収まるいちばん大きい字（収まらなければ 0） */
    const choose = (...sizes: number[]) =>
      pick(
        sizes.map((size, way) => (smallest: number) => (size >= smallest ? { size, way } : null)),
        40,
        NOTE_COVER_LOOSEN_GAIN
      );

    test.each([
      ["隅の置き場（64 → 80）は、離してよい組み方へ移る", [64, 80, 80], { size: 80, way: 1 }],
      ["連載名の形（76 → 88）は差が小さいので移らない", [76, 88, 88], { size: 76, way: 0 }],
      ["中央（どれも 88）はきれいな組み方のまま", [88, 88, 88], { size: 88, way: 0 }],
      ["3つ目だけがはっきり大きければ3つ目", [52, 56, 72], { size: 72, way: 2 }],
      ["2つ目へ移ったあとは、2つ目と比べる", [48, 64, 72], { size: 64, way: 1 }],
      ["きれいな組み方で収まらなければ、収まる組み方", [0, 0, 44], { size: 44, way: 2 }],
      ["どれでも収まらなければ無し", [0, 0, 0], null],
    ])("%s", (_label, sizes, want) => {
      expect(choose(...sizes)).toEqual(want);
    });
  });

  test("保存のときに形と連載名を送る", () => {
    const save = /type: "noteCoverSave",([\s\S]*?)\}\);/.exec(NOTE_COVER_SOURCE)?.[1] ?? "";
    expect(save).toContain("form:");
    expect(save).toContain("series:");
  });

  test("埋める先（テンプレートリテラル）を壊す字を含まない", () => {
    for (const piece of [NOTE_COVER_SOURCE, NOTE_COVER_CSS, NOTE_COVER_PANEL_HTML, NOTE_COVER_BUTTON_HTML]) {
      expect(piece).not.toContain("`");
      expect(piece).not.toContain("${");
    }
  });
});
