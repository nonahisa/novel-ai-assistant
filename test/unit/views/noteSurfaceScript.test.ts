import { describe, expect, test } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import {
  NOTE_COMPOSE_SOURCE,
  NOTE_HOOKS,
  NOTE_SURFACE_BAR_HTML,
  NOTE_SURFACE_CSS,
  NOTE_SURFACE_SOURCE,
} from "../../../src/views/noteSurfaceScript";
import { NOTE_FORMAT_KEYS, NOTE_KEYS_SOURCE, noteFormatKeyLabel } from "../../../src/core/noteKeys";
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

  test("キーのある書式のボタンは表題にキーを添え、Mac の書き方へ直す印（data-keys）を持つ", () => {
    for (const { action } of NOTE_FORMAT_KEYS) {
      if (action === "headingOff") continue; // ボタンは無い（キーだけ）
      const tag = new RegExp(`<button class="note-format" data-keys title="([^"]+)" data-note-format="${action}">`).exec(
        NOTE_SURFACE_BAR_HTML
      );
      expect(tag?.[1], action).toContain(`（${noteFormatKeyLabel(action) ?? ""}）`);
    }
    expect(NOTE_SURFACE_BAR_HTML).toContain('title="太字（Ctrl+B）"');
    expect(NOTE_SURFACE_BAR_HTML).not.toContain("headingOff");
    // キーの無いボタンには表題を付けない（名前と同じことを二度言わない）
    expect(NOTE_SURFACE_BAR_HTML).toContain('<button class="note-format" data-note-format="toc">');
  });

  test("キーの振り分けと画像の届き具合は、core の決まりと同じものを使う", () => {
    // Shift+Enter・Ctrl+Enter が段落の中の改行なのは noteKeyRoute（core/noteLines.ts）の決まり
    expect(NOTE_SURFACE_SOURCE).toContain("noteKeyRoute(event.key");
    expect(NOTE_SURFACE_SOURCE).not.toMatch(/event\.(?:shift|ctrl)Key && key !== "Enter"/);
    // 打鍵を止めるのは、入れられるかを見るより先（断る所でもブラウザに改行させない）
    const press = NOTE_SURFACE_SOURCE.slice(NOTE_SURFACE_SOURCE.indexOf("function noteBreakPress(event)"));
    expect(press.indexOf("event.preventDefault();")).toBeLessThan(press.indexOf("noteCanEdit()"));
    /*
      組み立て・組み直し・キーの3か所に、同じ「届いた画像か」を渡す。組み立てと組み直しは
      題の行の印を付ける noteInfosWithTitle を通す（そこで1回渡す）。キーは、Enter・Backspace・
      Delete の道・選ばずに書式を押す道・選んだ範囲の上に打つ（貼る・切り取る・変換する）道・語ごと
      消す道・変換の間に消えた記号を戻す道・段落の中の改行の道・書式つきの貼り付けの道で1回ずつ。
      画像を入れる口は、行を足す道と、続けて打つ行を決める道で1回ずつ。画像の行で打った字・変換した字を上へ入れる道で1回ずつ。
      箇条書きの段を動かす道で1回
    */
    const all = NOTE_COMPOSE_SOURCE + NOTE_SURFACE_SOURCE;
    const passes = all.match(/noteImageShown(?:, starts)?\s*\)/g) ?? [];
    expect(passes.length).toBe(13);
    expect(all).toContain("noteLineInfos(lines, memo, noteImageShown)");
    expect(all.match(/= noteInfosWithTitle\(lines, memo(?:Classes)?\)/g) ?? []).toHaveLength(2);
  });

  test("書式なしの貼り付けのキーは、設定「キーの優先」に関わらず受け、打鍵を必ず止める", () => {
    const from = NOTE_SURFACE_SOURCE.indexOf("function notePlainPasteKeyDown(event)");
    const body = NOTE_SURFACE_SOURCE.slice(from, NOTE_SURFACE_SOURCE.indexOf("/** 拡張機能が読んだ字を入れる */"));
    expect(from).toBeGreaterThan(0);
    expect(body).not.toContain("noteKeysToVsCode");
    expect(body.indexOf("event.preventDefault();")).toBeLessThan(body.indexOf("refuseWhileReviewLocked()"));
    expect(body.indexOf("event.stopImmediatePropagation();")).toBeLessThan(body.indexOf("refuseWhileReviewLocked()"));
    // 原稿エディターの受け口（文書の capture）より先に見る
    expect(body).toContain('window.addEventListener("keydown", notePlainPasteKeyDown, true);');
  });

  test("書式つきの貼り付けを直す部品は、note の面にだけ埋める", () => {
    expect(withNote(undefined)).toContain("function noteHtmlRead(");
    for (const kind of KINDS) expect(plain(kind)).not.toContain("noteHtmlRead");
  });

  describe("書式のキーの受け口（出荷する台本の noteFormatKeys を、偽の面で動かす）", () => {
    const start = NOTE_SURFACE_SOURCE.indexOf("/* noteFormatKeys:start */");
    const end = NOTE_SURFACE_SOURCE.indexOf("/* noteFormatKeys:end */");
    const html = withNote(undefined);
    const altGrAt = html.indexOf("function keyAltGrText(key, code)");
    const altGr = html.slice(altGrAt, html.indexOf("\n  }\n", altGrAt) + 5);

    interface Face {
      composing?: boolean;
      composeOn?: boolean;
      rlOn?: boolean;
      /** 設定「キーの優先」（拡張機能から届いた値） */
      priority?: string;
      /** 届いたあとのボタンの表題を、ここへ書き出す */
      titles?: Array<string | null>;
    }
    function press(init: Record<string, unknown>, where: string, face: Face = {}) {
      expect(start).toBeGreaterThan(0);
      expect(altGrAt).toBeGreaterThan(0);
      const run = new Function(
        "face",
        "asked",
        "event",
        "where",
        `const inner = {}, compose = { contains: (n) => n === compose || n === inner }, write = {}, rline = {}, other = {};
         const composing = face.composing === true, composeOn = face.composeOn !== false, rlOn = face.rlOn === true;
         const noteFormatAsk = (action) => asked.push(action);
         const note = { set textContent(text) { asked.push("知らせ：" + text); } };
         const button = (title) => {
           const at = title === null ? {} : { title };
           return {
             getAttribute: (k) => (k in at ? at[k] : null),
             setAttribute: (k, v) => { at[k] = v; },
             removeAttribute: (k) => { delete at[k]; },
           };
         };
         const buttons = [button("太字（Ctrl+B）"), button(null)];
         const noteBar = { querySelectorAll: () => buttons };
         let listener = null, captured = null;
         const window = { addEventListener: (type, fn, capture) => { listener = fn; captured = capture; } };
         ${altGr}
         ${NOTE_KEYS_SOURCE}
         ${NOTE_SURFACE_SOURCE.slice(start, end)}
         event.target = { compose, inner, write, rline, other }[where];
         if (face.priority !== undefined) noteTakeKeyPriority(face.priority);
         if (face.titles) face.titles.push(buttons[0].getAttribute("title"), buttons[1].getAttribute("title"));
         listener(event);
         return captured;`
      );
      const asked: string[] = [];
      const event = {
        key: "b",
        code: "KeyB",
        keyCode: 66,
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        prevented: false,
        stopped: false,
        preventDefault() {
          this.prevented = true;
        },
        stopImmediatePropagation() {
          this.stopped = true;
        },
        ...init,
      };
      const captured: unknown = run(face, asked, event, where);
      expect(captured, "窓で先に受ける").toBe(true);
      return { asked, prevented: event.prevented, stopped: event.stopped };
    }

    test("書く面・打つ面で当たったら、既定の動きと伝わりの両方を止めて頼む", () => {
      expect(press({}, "compose")).toEqual({ asked: ["bold"], prevented: true, stopped: true });
      expect(press({}, "inner")).toEqual({ asked: ["bold"], prevented: true, stopped: true });
      expect(press({}, "write", { composeOn: false })).toEqual({ asked: ["bold"], prevented: true, stopped: true });
      expect(press({ key: "2", code: "Digit2", altKey: true }, "inner").asked).toEqual(["heading2"]);
    });

    test("探す欄・題の欄など、ほかの欄では何もしない", () => {
      expect(press({}, "other")).toEqual({ asked: [], prevented: false, stopped: false });
    });

    test("変換中の打鍵は奪わない（止めもしない）", () => {
      const untouched = { asked: [], prevented: false, stopped: false };
      expect(press({}, "compose", { composing: true })).toEqual(untouched);
      expect(press({ isComposing: true }, "compose")).toEqual(untouched);
      expect(press({ keyCode: 229 }, "compose")).toEqual(untouched);
    });

    test("押し続けは止めるが、書き換えは頼まない", () => {
      expect(press({ repeat: true }, "compose")).toEqual({ asked: [], prevented: true, stopped: true });
    });

    test("中央寄せ・左寄せのキーは、打鍵を止めて使えないと知らせるだけ（VS Code のエクスプローラーなどを開かせない）", () => {
      for (const key of [{ key: "E", code: "KeyE" }, { key: "L", code: "KeyL" }]) {
        expect(press({ ...key, shiftKey: true }, "compose")).toEqual({
          asked: ["知らせ：中央寄せ・左寄せは、原稿（note）では使えません（原稿に書き残す形がありません）"],
          prevented: true,
          stopped: true,
        });
      }
      expect(press({ key: "E", code: "KeyE", shiftKey: true }, "other").prevented).toBe(false);
    });

    test("設定が VS Code 優先なら、書式のキーも使えないキーも素通しにし、ボタンの表題からキーを外す", () => {
      const untouched = { asked: [], prevented: false, stopped: false };
      const titles: Array<string | null> = [];
      expect(press({}, "compose", { priority: "vscode", titles })).toEqual(untouched);
      expect(titles).toEqual([null, null]);
      expect(press({ key: "E", code: "KeyE", shiftKey: true }, "compose", { priority: "vscode" })).toEqual(untouched);
    });

    test("設定が note 優先なら（届く前の既定も）、今までどおり受ける", () => {
      const titles: Array<string | null> = [];
      expect(press({}, "compose", { priority: "note", titles }).asked).toEqual(["bold"]);
      expect(titles).toEqual(["太字（Ctrl+B）", null]);
    });

    test("AltGr で字が出る配列の Ctrl+Alt+2 は奪わない。表に無いキーも触らない", () => {
      const untouched = { asked: [], prevented: false, stopped: false };
      expect(press({ key: "²", code: "Digit2", altKey: true }, "compose")).toEqual(untouched);
      expect(press({ key: "k", code: "KeyK", altKey: true }, "compose")).toEqual(untouched);
      expect(press({ key: "x", code: "KeyX" }, "compose")).toEqual(untouched);
    });

    test("右傍線の欄でも打鍵は止めて頼みの道へ回す（理由を出すのは noteCanEdit）", () => {
      expect(press({}, "rline", { rlOn: true })).toEqual({ asked: ["bold"], prevented: true, stopped: true });
    });
  });

  test("［貼り付け後］の画像・目次・カードの見た目は、#notepv の中だけに当てる（書く面のカードは別の名前の疑似要素）", () => {
    // 見た目の規則は #notepv の中に閉じる（書く面 #compose に当てない）
    for (const line of NOTE_SURFACE_CSS.split("\n")) {
      if (/note-(figure|img|toc|card|tip)/.test(line)) expect(line, line).toMatch(/^\s*#notepv /);
    }
  });
});
