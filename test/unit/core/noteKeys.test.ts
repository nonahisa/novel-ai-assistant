import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { keysInText } from "../../../src/core/keyLabels";
import {
  NOTE_FORMAT_KEYS,
  NOTE_KEY_PRIORITIES,
  NOTE_KEY_PRIORITY_SETTING,
  NOTE_KEYS_SOURCE,
  NOTE_UNUSABLE_KEYS,
  noteFormatKeyLabel,
  noteKeyPressOf,
  noteKeyRules,
  readNoteKeyPriority,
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
    for (const entry of [...NOTE_FORMAT_KEYS, ...NOTE_UNUSABLE_KEYS]) {
      expect(taken.has(normalize(entry.keys)), entry.keys).toBe(false);
    }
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

describe("書式なしの貼り付け（Ctrl+Shift+V）", () => {
  const plain = (code: string, names: string) =>
    noteKeyRules().noteIsPlainPasteKey({
      code,
      ctrlKey: names.includes("ctrl"),
      metaKey: names.includes("meta"),
      shiftKey: names.includes("shift"),
      altKey: names.includes("alt"),
    });

  it("Ctrl+Shift+V と、Mac の Cmd+Shift+V・Option+Shift+Cmd+V で当たる", () => {
    for (const names of ["ctrl+shift", "meta+shift", "alt+shift+meta"]) expect(plain("KeyV", names), names).toBe(true);
  });

  it("ふつうの貼り付け（Ctrl+V・Cmd+V）・AltGr・ほかのキーでは当たらない", () => {
    for (const names of ["ctrl", "meta", "shift", "", "ctrl+alt", "ctrl+alt+shift"]) expect(plain("KeyV", names), names).toBe(false);
    expect(plain("KeyB", "ctrl+shift")).toBe(false);
  });
});

describe("コード（Ctrl+Alt+¥。公式ヘルプの一覧）", () => {
  it("JIS の ¥ のキーと、\\・¥ の字が出るキーで当たる", () => {
    for (const key of ["\\", "¥"]) {
      expect(hit({ code: "IntlYen", key, ctrl: true, alt: true }), `IntlYen ${key}`).toBe("code");
      expect(hit({ code: "Backslash", key, ctrl: true, alt: true }), `Backslash ${key}`).toBe("code");
    }
    expect(hit({ code: "IntlYen", key: "¥", meta: true, alt: true })).toBe("code");
  });

  it("JIS の「]」のキー（code は Backslash）や、AltGr で \\ の字が出る配列のキーでは当たらない", () => {
    expect(hit({ code: "Backslash", key: "]", ctrl: true, alt: true })).toBeNull();
    // 独の配列：AltGr+ß が \（Windows では Ctrl+Alt として届く）
    expect(hit({ code: "Minus", key: "\\", ctrl: true, alt: true })).toBeNull();
    expect(hit({ code: "IntlYen", key: "¥", ctrl: true })).toBeNull();
  });

  it("札は作者に分かる字で（Mac の書き方へも直る）", () => {
    expect(noteFormatKeyLabel("code")).toBe("Ctrl+Alt+¥");
    expect(keysInText("コード（Ctrl+Alt+¥）", "mac")).toBe("コード（⌥⌘¥）");
  });
});

describe("使えないと知らせるキー（中央寄せ・左寄せ）", () => {
  it("書式ではない印を返す（打鍵を止めて理由を出すため）。修飾が違えば触らない", () => {
    expect(hit({ code: "KeyE", key: "E", ctrl: true, shift: true })).toBe("unusable");
    expect(hit({ code: "KeyL", key: "L", meta: true, shift: true })).toBe("unusable");
    expect(hit({ code: "KeyE", key: "e", ctrl: true })).toBeNull();
    expect(hit({ code: "KeyL", key: "l", ctrl: true, alt: true })).toBeNull();
  });

  it("使えるキーの表と重ならない", () => {
    const usable = new Set(NOTE_FORMAT_KEYS.map((entry) => entry.keys));
    for (const entry of NOTE_UNUSABLE_KEYS) expect(usable.has(entry.keys), entry.name).toBe(false);
  });
});

describe("設定「キーの優先」（novelai.noteEditor.keyPriority。作者の答え 2026-12-20）", () => {
  const manifest = JSON.parse(readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8")) as {
    contributes: {
      configuration: {
        properties: Record<
          string,
          { type?: string; enum?: string[]; enumItemLabels?: string[]; default?: unknown; description?: string }
        >;
      };
    };
  };

  it("package.json の鍵・値・既定が、コードの定数と同じ。既定は note", () => {
    const property = manifest.contributes.configuration.properties[NOTE_KEY_PRIORITY_SETTING];
    expect(property, NOTE_KEY_PRIORITY_SETTING).toBeDefined();
    expect(property.type).toBe("string");
    expect(property.enum).toEqual([...NOTE_KEY_PRIORITIES]);
    expect(property.default).toBe("note");
    expect(property.enumItemLabels).toHaveLength(NOTE_KEY_PRIORITIES.length);
  });

  it("知らない値・値が無いときは note", () => {
    expect(readNoteKeyPriority("vscode")).toBe("vscode");
    for (const value of ["note", undefined, "VSCode", true, null]) expect(readNoteKeyPriority(value)).toBe("note");
  });
});

describe("箇条書きの段のキー（D0123）", () => {
  const step = (key: string, names = "") =>
    noteKeyRules().noteIndentStepOf({
      key,
      ctrlKey: names.includes("ctrl"),
      metaKey: names.includes("meta"),
      shiftKey: names.includes("shift"),
      altKey: names.includes("alt"),
    });

  it("Tab・Ctrl+]（Mac は Cmd+]）で下げ、Shift+Tab・Ctrl+[ で上げる", () => {
    expect([step("Tab"), step("]", "ctrl"), step("]", "meta")]).toEqual([1, 1, 1]);
    expect([step("Tab", "shift"), step("[", "ctrl"), step("[", "meta")]).toEqual([-1, -1, -1]);
  });

  it("ほかの修飾つき・修飾の無い角かっこでは当てない（タブの切り替え・字の打鍵を奪わない）", () => {
    for (const names of ["ctrl", "ctrl+shift", "meta", "alt"]) expect(step("Tab", names), names).toBe(0);
    for (const names of ["", "shift", "alt", "ctrl+alt", "ctrl+shift", "ctrl+meta"]) {
      expect(step("]", names), names).toBe(0);
      expect(step("[", names), names).toBe(0);
    }
    expect(step("Enter", "ctrl")).toBe(0);
  });

  it("製品のほかのキー（package.json の割り当て）と重ならない", () => {
    const manifest = readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8");
    expect(manifest).not.toMatch(/"(?:key|mac)":\s*"(?:ctrl|cmd)\+[[\]]"/);
  });
});
