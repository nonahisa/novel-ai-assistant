import { describe, expect, test } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import {
  NOTE_COVER_PICK_HTML,
  NOTE_IMAGE_BOX_HTML,
  NOTE_IMAGE_BUTTON_HTML,
  NOTE_IMAGE_CSS,
  NOTE_IMAGE_SOURCE,
} from "../../../src/views/noteImageScript";
import { NOTE_SURFACE_BAR_HTML, NOTE_SURFACE_CSS, NOTE_SURFACE_SOURCE } from "../../../src/views/noteSurfaceScript";
import { NOTE_IMAGE_LIMITS, NOTE_IMAGE_RULES_SOURCE, NOTE_IMAGE_SIGNATURES } from "../../../src/core/noteImage";

/**
 * 原稿（note）へ作者の画像を入れる口の画面の部品（設計書6.69「画像を入れる口」）。
 * 待つ間の割り込みは E2E `noteImageWait`（VS Code は起こさない）、貼る・落とす動きは E2E `noteImageEntry` で見る
 */

test("原稿（note）の画面にだけ入る", () => {
  for (const piece of [NOTE_IMAGE_BUTTON_HTML, NOTE_COVER_PICK_HTML, NOTE_IMAGE_BOX_HTML]) {
    expect(NOTE_SURFACE_BAR_HTML).toContain(piece);
  }
  expect(NOTE_SURFACE_CSS).toContain(NOTE_IMAGE_CSS);
  expect(NOTE_SURFACE_SOURCE).toContain(NOTE_IMAGE_SOURCE);
  for (const options of [{}, { scriptSurface: true }]) {
    expect(buildManuscriptEditorHtml("N", "C", undefined, options)).not.toMatch(/noteImage|notePic|noteCoverPick/);
  }
});

describe("画面の台本", () => {
  test("種類と大きさの決まりは core のものを埋める（写しを作らない）", () => {
    expect(NOTE_IMAGE_SOURCE).toContain(`var notePicSignatures = ${JSON.stringify(NOTE_IMAGE_SIGNATURES)};`);
    expect(NOTE_IMAGE_SOURCE).toContain(`var notePicBodyMax = ${NOTE_IMAGE_LIMITS.bodyBytes};`);
    expect(NOTE_IMAGE_SOURCE).toContain(`var notePicBodySource = ${NOTE_IMAGE_LIMITS.bodySourceBytes};`);
    expect(NOTE_IMAGE_SOURCE).toContain(NOTE_IMAGE_RULES_SOURCE);
    // SVG は台本を持てるので、表に入れない
    expect(JSON.stringify(NOTE_IMAGE_SIGNATURES)).not.toContain("svg");
  });

  test("埋める先（テンプレートリテラル）を壊す字を含まない", () => {
    for (const piece of [NOTE_IMAGE_SOURCE, NOTE_IMAGE_CSS, NOTE_IMAGE_BUTTON_HTML, NOTE_COVER_PICK_HTML]) {
      expect(piece).not.toContain("`");
      expect(piece).not.toContain("${");
    }
  });

  test("blob: の場所を作らない（CSP が許していないので、絵が出ない）", () => {
    expect(NOTE_IMAGE_SOURCE).not.toContain("createObjectURL");
  });

  test("本文は、打った字と同じ道で1回だけ書き換える（1回の Ctrl+Z で戻る）", () => {
    // 待っていた・打っていた、のどちらか片方だけが走る
    expect(NOTE_IMAGE_SOURCE.match(/if \(still\) noteApplyText\(.*\n\s+else noteApplyText\(/g)).toHaveLength(1);
    expect(NOTE_IMAGE_SOURCE.match(/noteApplyText\(/g)).toHaveLength(2);
    expect(NOTE_IMAGE_SOURCE).not.toMatch(/execCommand\("insert|write\.value =/);
  });
});
