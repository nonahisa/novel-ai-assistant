import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  NOTE_FORMAT_KEYS,
  NOTE_KEYS_SOURCE,
  noteFormatKeyLabel,
  noteKeyPressOf,
  noteKeyRules,
} from "../../../src/core/noteKeys";
import { isNoteFormatRequest } from "../../../src/core/noteSurface";

/** 入口「原稿（note）」の書式のキー（作者の頼み 2026-12-20。設計書6.69「書式のキー」） */

interface Press {
  code: string;
  key: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
}

function hit(press: Press, typesText = false): string | null {
  return noteKeyRules().noteFormatKeyOf(
    {
      code: press.code,
      key: press.key,
      ctrlKey: press.ctrl === true,
      metaKey: press.meta === true,
      shiftKey: press.shift === true,
      altKey: press.alt === true,
    },
    typesText
  );
}

describe("キーの表", () => {
  it("重なりが無く、どれも受け付ける書式", () => {
    const keys = NOTE_FORMAT_KEYS.map((entry) => entry.keys);
    expect(new Set(keys).size).toBe(keys.length);
    const actions = NOTE_FORMAT_KEYS.map((entry) => entry.action);
    expect(new Set(actions).size).toBe(actions.length);
    for (const action of actions) expect(isNoteFormatRequest(action), action).toBe(true);
  });

  it("製品のほかのキー（package.json の割り当て）と重ならない", () => {
    const manifest = JSON.parse(readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8")) as {
      contributes: { keybindings: Array<{ key: string; mac?: string }> };
    };
    const normalize = (key: string) => key.toLowerCase().replace("cmd", "ctrl").split("+").sort().join("+");
    const taken = new Set(
      manifest.contributes.keybindings.flatMap((entry) => [entry.key, entry.mac ?? entry.key]).map(normalize)
    );
    expect(taken.size).toBeGreaterThan(0);
    for (const entry of NOTE_FORMAT_KEYS) expect(taken.has(normalize(entry.keys)), entry.keys).toBe(false);
  });

  it("読めない書き方は投げる（黙って効かないキーを作らない）", () => {
    expect(() => noteKeyPressOf({ action: "bold", keys: "b" })).toThrow();
    expect(() => noteKeyPressOf({ action: "bold", keys: "ctrl+f5" })).toThrow();
    expect(() => noteKeyPressOf({ action: "bold", keys: "cmd+b" })).toThrow();
  });

  it("ボタンに添える札", () => {
    expect(noteFormatKeyLabel("bold")).toBe("Ctrl+B");
    expect(noteFormatKeyLabel("quote")).toBe("Ctrl+Shift+.");
    expect(noteFormatKeyLabel("heading2")).toBe("Ctrl+Alt+2");
    expect(noteFormatKeyLabel("toc")).toBeUndefined();
  });

  it("埋める先（テンプレートリテラル）を壊す字を含まない", () => {
    expect(NOTE_KEYS_SOURCE).not.toContain("`");
    expect(NOTE_KEYS_SOURCE).not.toContain("${");
  });
});

describe("打鍵の当て方", () => {
  it("どの割り当ても、Ctrl でも Cmd でも当たる", () => {
    expect(hit({ code: "KeyB", key: "b", ctrl: true })).toBe("bold");
    expect(hit({ code: "KeyB", key: "b", meta: true })).toBe("bold");
    expect(hit({ code: "KeyX", key: "X", ctrl: true, shift: true })).toBe("strike");
    expect(hit({ code: "KeyK", key: "k", ctrl: true })).toBe("link");
    expect(hit({ code: "Digit2", key: "2", ctrl: true, alt: true })).toBe("heading2");
    expect(hit({ code: "Digit3", key: "3", ctrl: true, alt: true })).toBe("heading3");
    expect(hit({ code: "Digit0", key: "0", ctrl: true, alt: true })).toBe("headingOff");
  });

  it("JIS 配列（Shift+8 が「(」・Shift+7 が「'」・Shift+. が「>」）でも US 配列でも、キーの場所で当たる", () => {
    for (const key of ["(", "*"]) expect(hit({ code: "Digit8", key, ctrl: true, shift: true })).toBe("bullet");
    for (const key of ["'", "&"]) expect(hit({ code: "Digit7", key, ctrl: true, shift: true })).toBe("numbered");
    expect(hit({ code: "Period", key: ">", ctrl: true, shift: true })).toBe("quote");
  });

  it("修飾が足りない・多いときは当てない（切り取り・傍点・字の大きさのキーを奪わない）", () => {
    expect(hit({ code: "KeyB", key: "b" })).toBeNull();
    expect(hit({ code: "KeyX", key: "x", ctrl: true })).toBeNull();
    expect(hit({ code: "KeyK", key: "k", ctrl: true, alt: true })).toBeNull();
    expect(hit({ code: "KeyB", key: "B", ctrl: true, shift: true })).toBeNull();
    expect(hit({ code: "Digit0", key: "0", ctrl: true })).toBeNull();
    expect(hit({ code: "Digit2", key: "2", alt: true })).toBeNull();
  });

  it("AltGr で字が出る配列では、字を優先する。Mac の Cmd+Option は字が変わっても当てる", () => {
    expect(hit({ code: "Digit2", key: "²", ctrl: true, alt: true }, true)).toBeNull();
    expect(hit({ code: "Digit0", key: "}", ctrl: true, alt: true }, true)).toBeNull();
    expect(hit({ code: "Digit3", key: "Dead", ctrl: true, alt: true })).toBeNull();
    expect(hit({ code: "Digit2", key: "™", meta: true, alt: true }, true)).toBe("heading2");
  });
});
