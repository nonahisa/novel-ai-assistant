import { describe, expect, test } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import {
  NOTE_COMPOSE_SOURCE,
  NOTE_HOOKS,
  NOTE_SURFACE_BAR_HTML,
  NOTE_SURFACE_CSS,
  NOTE_SURFACE_SOURCE,
} from "../../../src/views/noteSurfaceScript";
import type { WorkKindKey } from "../../../src/core/workKind";

/**
 * note の面（入口「原稿（note）」。作者の決定 2026-12-06。設計書6.69）の画面の部品。
 *
 * - 印の無い入口（縦書・横書・脚本）の HTML は、部品を入れる前と1バイトも変わらない
 * - 印のある HTML から部品を抜くと、印の無い HTML に戻る（部品のほかを変えていない）
 * - 画面の台本が JavaScript として読める
 * - 画像を読めるのは note の面だけ（CSP の img-src）。外の http は読めない
 */

const KINDS: Array<WorkKindKey | undefined> = [undefined, "novel", "script", "essay"];

function plain(kind: WorkKindKey | undefined): string {
  return buildManuscriptEditorHtml("N", "C", kind, {});
}

function withNote(kind: WorkKindKey | undefined): string {
  return buildManuscriptEditorHtml("N", "C", kind, { noteSurface: true });
}

/** 印のある HTML から、note の面の部品を抜く */
function stripNote(html: string): string {
  let out = html;
  // 書く面の見たまま（設計書6.69「書く面の見たまま編集」）の組み立てと、決まった所へ足す1行ずつも抜く
  for (const piece of [
    NOTE_SURFACE_CSS,
    NOTE_SURFACE_BAR_HTML,
    NOTE_SURFACE_SOURCE,
    NOTE_COMPOSE_SOURCE,
    ...Object.values(NOTE_HOOKS),
  ]) {
    expect(out.split(piece).length - 1, piece.slice(0, 60)).toBe(1);
    out = out.replace(piece, "");
  }
  return out
    .replace(" img-src C data:;", "")
    .replace('<body class="vertical note-surface">', '<body class="vertical">')
    .replace("let noteStyle = true;", "let noteStyle = saved.noteStyle !== false;");
}

describe("ほかの入口の画面は変わらない", () => {
  test("印を省いたときと false のときは同じ HTML", () => {
    for (const kind of KINDS) {
      expect(buildManuscriptEditorHtml("N", "C", kind, { noteSurface: false })).toBe(plain(kind));
    }
  });

  test("印の無い HTML には、note の面の部品が1つも無い", () => {
    for (const kind of KINDS) {
      const html = plain(kind);
      for (const word of ["noteBar", "note-surface", "notePvMirror", "noteFormat", "img-src", "note-card"]) {
        expect(html, `${String(kind)}:${word}`).not.toContain(word);
      }
    }
  });

  test("印のある HTML から部品を抜くと、印の無い HTML と1バイトも違わない", () => {
    for (const kind of KINDS) {
      expect(stripNote(withNote(kind)), String(kind)).toBe(plain(kind));
    }
  });
});

describe("note の面の画面", () => {
  test("画像は webview の場所と data: だけ読める（http は読めない）", () => {
    const html = withNote(undefined);
    const csp = /content="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(csp).toContain("img-src C data:;");
    expect(csp).not.toMatch(/img-src[^;]*https?:/);
    expect(csp).toContain("default-src 'none'");
  });

  test("埋める先（テンプレートリテラル）を壊す字を含まない", () => {
    for (const piece of [NOTE_SURFACE_SOURCE, NOTE_SURFACE_CSS, NOTE_SURFACE_BAR_HTML, NOTE_COMPOSE_SOURCE, ...Object.values(NOTE_HOOKS)]) {
      expect(piece).not.toContain("`");
      expect(piece).not.toContain("${");
    }
  });

  test("画面の台本は JavaScript として読める", () => {
    const html = withNote(undefined);
    const scripts = [...html.matchAll(/<script nonce="N">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const code of scripts) {
      expect(() => new Function(code)).not.toThrow();
    }
  });

  test("上の列のボタンは note の書き方の順で、名前は名詞の形", () => {
    const labels = [...NOTE_SURFACE_BAR_HTML.matchAll(/data-note-format="([a-z0-9]+)">([^<]+)</g)].map(
      (m) => [m[1], m[2]]
    );
    expect(labels).toEqual([
      ["heading2", "大見出し"],
      ["heading3", "小見出し"],
      ["bold", "太字"],
      ["strike", "取り消し線"],
      ["quote", "引用"],
      ["bullet", "箇条書き"],
      ["numbered", "番号つき"],
      ["rule", "区切り線"],
      ["link", "リンク"],
      ["code", "コード"],
      ["toc", "目次"],
    ]);
    expect(NOTE_SURFACE_BAR_HTML).toContain('id="notePvMirror"');
  });

  test("キーの振り分けと画像の届き具合は、core の決まりと同じものを使う", () => {
    // Shift+Enter をどの行でも止めるのは noteKeyRoute（core/noteLines.ts）の決まり
    expect(NOTE_SURFACE_SOURCE).toContain("noteKeyRoute(event.key");
    expect(NOTE_SURFACE_SOURCE).not.toMatch(/event\.shiftKey && key !== "Enter"/);
    /*
      組み立て・組み直し・キーの3か所に、同じ「届いた画像か」を渡す。組み立てと組み直しは
      題の行の印を付ける noteInfosWithTitle を通す（そこで1回渡す）
    */
    const all = NOTE_COMPOSE_SOURCE + NOTE_SURFACE_SOURCE;
    const passes = all.match(/noteImageShown\s*\)/g) ?? [];
    expect(passes.length).toBe(2);
    expect(all).toContain("noteLineInfos(lines, memo, noteImageShown)");
    expect(all.match(/= noteInfosWithTitle\(lines, memo(?:Classes)?\)/g) ?? []).toHaveLength(2);
  });

  test("書く面には要素を足さない（画像・目次・カードは［貼り付け後］の面だけ）", () => {
    // 見た目の規則は #notepv の中に閉じる（書く面 #compose に当てない）
    for (const line of NOTE_SURFACE_CSS.split("\n")) {
      if (/note-(figure|img|toc|card|tip)/.test(line)) expect(line, line).toMatch(/^\s*#notepv /);
    }
  });
});
