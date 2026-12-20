import { keyLabel } from "./keyLabels";
import type { NoteFormatRequest } from "./noteSurface";

/**
 * 入口「原稿（note）」の書式のキー（作者の頼み 2026-12-20。設計書6.69「書式のキー」）。
 *
 * **割り当てを替えるときは、下の表（`NOTE_FORMAT_KEYS`）だけを直す。** 画面には表を JSON で
 * 埋め、ボタンの表題もこの表から作るので、ほかに写しは無い。
 *
 * 出どころは note の公式の古い案内と、使っている人の一覧。**いまの note では未確認**
 * （作者が本物の note で試した結果で、この表を直す）。中央寄せ・左寄せは、入れる
 * Markdown の記法が無いので置かない。
 *
 * ## 字（key）でなくキーの場所（code）で見る
 *
 * JIS 配列では Shift+8 の字が「(」、Shift+7 が「'」で、US 配列の「*」「&」と違う。字で見ると
 * 片方の配列でしか効かない。数字・英字・句点のキーの場所（Digit8・KeyB・Period）はどちらも同じ。
 *
 * ## 正は文字列のほう（`noteLines.ts` と同じ置き方）
 *
 * 当て方（`noteFormatKeyOf`）は画面へ埋める文字列を正にし、TypeScript からは
 * `noteKeyRules()` が同じ文字列で関数を作る。試験は出荷するものを試すことになる。
 * 埋める先がテンプレートリテラルなので、バッククォートも、ドル記号と波かっこの並びも置かない。
 */

/** 割り当て1つ。`keys` は keybindings と同じ書き方（小文字。`ctrl` は Mac では Cmd でも効く） */
export interface NoteFormatKey {
  action: NoteFormatRequest;
  keys: string;
}

export const NOTE_FORMAT_KEYS: readonly NoteFormatKey[] = [
  { action: "bold", keys: "ctrl+b" },
  { action: "strike", keys: "ctrl+shift+x" },
  { action: "link", keys: "ctrl+k" },
  { action: "heading2", keys: "ctrl+alt+2" },
  { action: "heading3", keys: "ctrl+alt+3" },
  { action: "headingOff", keys: "ctrl+alt+0" },
  { action: "quote", keys: "ctrl+shift+." },
  { action: "bullet", keys: "ctrl+shift+8" },
  { action: "numbered", keys: "ctrl+shift+7" },
];

/** 画面が見比べる形（キーの場所と、Ctrl のほかの修飾） */
export interface NoteKeyPress {
  action: NoteFormatRequest;
  code: string;
  shift: boolean;
  alt: boolean;
}

/** 記号のキーの場所（表で使うものだけ） */
const SYMBOL_CODES: Record<string, string> = { ".": "Period", ",": "Comma", "/": "Slash" };

/**
 * 表の1行を、見比べる形へ直す。**読めない書き方は投げる**（黙って効かないキーを作らない。
 * 表を直したときに試験で分かる）
 */
export function noteKeyPressOf(binding: NoteFormatKey): NoteKeyPress {
  const parts = binding.keys.split("+");
  const key = parts.pop() ?? "";
  const modifiers = new Set(parts);
  const known = [...modifiers].every((name) => name === "ctrl" || name === "shift" || name === "alt");
  const code = /^[a-z]$/.test(key)
    ? `Key${key.toUpperCase()}`
    : /^[0-9]$/.test(key)
      ? `Digit${key}`
      : SYMBOL_CODES[key];
  if (!known || !modifiers.has("ctrl") || code === undefined) {
    throw new Error(`書式のキー「${binding.keys}」を読めません（noteKeys.ts）`);
  }
  return { action: binding.action, code, shift: modifiers.has("shift"), alt: modifiers.has("alt") };
}

/** その書式のキーの札（Windows の書き方。画面では data-keys の仕掛けが Mac の書き方へ直す）。無ければ undefined */
export function noteFormatKeyLabel(action: NoteFormatRequest): string | undefined {
  const binding = NOTE_FORMAT_KEYS.find((entry) => entry.action === action);
  return binding ? keyLabel(binding.keys, "other") : undefined;
}

const BODY = String.raw`
  /**
   * 打鍵に当たる書式（無ければ null）。**修飾は過不足なく同じときだけ当てる**（Ctrl+K が
   * 傍点の Ctrl+Alt+K を、Ctrl+Shift+X が切り取りの Ctrl+X を奪わないように）。
   * Mac の Cmd は Ctrl と同じに扱う（ほかのキーの受け口と同じ）。
   *
   * @param event 打鍵（code・key・ctrlKey・metaKey・shiftKey・altKey）
   * @param typesText AltGr で字が出ているか（原稿エディターの keyAltGrText の答え）。
   *   Windows では AltGr が Ctrl+Alt として届くので、字の出る配列（独・波など）では字を優先する。
   *   Mac の Cmd+Option は字が変わっても打たれないので見ない
   */
  function noteFormatKeyOf(event, typesText) {
    if (!event.ctrlKey && !event.metaKey) return null;
    if (event.altKey && event.ctrlKey && !event.metaKey && (typesText || event.key === "Dead")) return null;
    for (const press of NOTE_KEY_PRESSES) {
      if (press.code === event.code && press.shift === !!event.shiftKey && press.alt === !!event.altKey) {
        return press.action;
      }
    }
    return null;
  }
`;

/** 画面へ埋める文字列（表と当て方） */
export const NOTE_KEYS_SOURCE =
  "\n  const NOTE_KEY_PRESSES = " + JSON.stringify(NOTE_FORMAT_KEYS.map(noteKeyPressOf)) + ";\n" + BODY;

export interface NoteKeyRules {
  noteFormatKeyOf(
    event: { code: string; key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
    typesText: boolean
  ): NoteFormatRequest | null;
}

let built: NoteKeyRules | null = null;

/** 文字列から作った関数（最初に呼ばれたときに1回だけ作る。理由は `editorRules.ts`） */
export function noteKeyRules(): NoteKeyRules {
  if (built !== null) return built;
  const make = new Function(NOTE_KEYS_SOURCE + "\n  return { noteFormatKeyOf };\n") as () => unknown;
  built = make() as NoteKeyRules;
  return built;
}
