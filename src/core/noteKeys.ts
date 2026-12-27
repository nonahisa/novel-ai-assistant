import { keyLabel } from "./keyLabels";
import type { NoteFormatRequest } from "./noteSurface";

/**
 * 入口「原稿（note）」の書式のキー（作者の頼み 2026-12-20。設計書6.69「書式のキー」）。
 *
 * **割り当てを替えるときは、下の表（`NOTE_FORMAT_KEYS`・`NOTE_UNUSABLE_KEYS`）だけを直す。**
 * 画面には表を JSON で埋め、ボタンの表題もこの表から作るので、ほかに写しは無い。
 *
 * 出どころは note の公式ヘルプ「キーボードショートカット」の一覧（作者が 2026-12-20 に画面で
 * 確かめた）。**小見出し・箇条書き・番号つきは PC の一覧に無く、iPad アプリの表にだけある**ので、
 * PC でも同じ形とみた見込み。
 *
 * ## 字（key）でなくキーの場所（code）で見る
 *
 * JIS 配列では Shift+8 の字が「(」、Shift+7 が「'」で、US 配列の「*」「&」と違う。字で見ると
 * 片方の配列でしか効かない。数字・英字・句点のキーの場所（Digit8・KeyB・Period）はどちらも同じ。
 *
 * **¥（\）だけは、場所と出る字の両方で見る。** JIS は ¥ のキー（IntlYen）、US は \ のキー
 * （Backslash）で、JIS の Backslash は「]」のキー。場所だけでは取り違え、字だけで見ると、
 * AltGr で \ を打つ配列（独など）の打鍵を奪う。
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
  { action: "code", keys: "ctrl+alt+\\" },
];

/**
 * note にはあるが、原稿（note）では使えないキー。原稿に書き残す記法が無いので何も入れないが、
 * **打鍵は止めて理由を出す**——素通しにすると、note の手癖で押したときに VS Code の側が動く
 * （Ctrl+Shift+E はエクスプローラーを開く）
 */
export const NOTE_UNUSABLE_KEYS: ReadonlyArray<{ name: string; keys: string }> = [
  { name: "中央寄せ", keys: "ctrl+shift+e" },
  { name: "左寄せ", keys: "ctrl+shift+l" },
];

/** 使えないキーを押したときの知らせ */
export const NOTE_UNUSABLE_NOTICE =
  `${NOTE_UNUSABLE_KEYS.map((entry) => entry.name).join("・")}は、原稿（note）では使えません` +
  "（原稿に書き残す形がありません）";

/* ── 設定「キーの優先」（作者の答え 2026-12-20「設定で選べるように」） ── */

/** `vscode.workspace.getConfiguration("novelai")` の中の鍵 */
export const NOTE_KEY_PRIORITY_KEY = "noteEditor.keyPriority";
/** 設定の名前（package.json の contributes.configuration の鍵） */
export const NOTE_KEY_PRIORITY_SETTING = `novelai.${NOTE_KEY_PRIORITY_KEY}`;
export const NOTE_KEY_PRIORITIES = ["note", "vscode"] as const;
export type NoteKeyPriority = (typeof NOTE_KEY_PRIORITIES)[number];

/** 設定に書かれた値を読む。知らない値は既定（note）にする */
export function readNoteKeyPriority(value: unknown): NoteKeyPriority {
  return value === "vscode" ? "vscode" : "note";
}

/* ── 表を、画面が見比べる形へ ── */

/** キーの場所。`chars` があれば、出る字がそのどれかのときだけ当てる */
interface KeySpot {
  code: string;
  chars?: readonly string[];
}

/** 画面が見比べる形（キーの場所と、Ctrl のほかの修飾） */
export interface NoteKeyPress {
  action: NoteFormatRequest | "unusable";
  spots: readonly KeySpot[];
  shift: boolean;
  alt: boolean;
}

/** 記号のキーの場所（表で使うものだけ） */
const SYMBOL_SPOTS: Record<string, readonly KeySpot[]> = {
  ".": [{ code: "Period" }],
  "\\": [{ code: "IntlYen" }, { code: "Backslash", chars: ["\\", "¥"] }],
};

function spotsOf(key: string): readonly KeySpot[] | undefined {
  if (/^[a-z]$/.test(key)) return [{ code: `Key${key.toUpperCase()}` }];
  if (/^[0-9]$/.test(key)) return [{ code: `Digit${key}` }];
  return SYMBOL_SPOTS[key];
}

/**
 * 表の1行を、見比べる形へ直す。**読めない書き方は投げる**（黙って効かないキーを作らない。
 * 表を直したときに試験で分かる）
 */
export function noteKeyPressOf(binding: { action: NoteKeyPress["action"]; keys: string }): NoteKeyPress {
  const parts = binding.keys.split("+");
  const spots = spotsOf(parts.pop() ?? "");
  const modifiers = new Set(parts);
  const known = [...modifiers].every((name) => name === "ctrl" || name === "shift" || name === "alt");
  if (!known || !modifiers.has("ctrl") || spots === undefined) {
    throw new Error(`書式のキー「${binding.keys}」を読めません（noteKeys.ts）`);
  }
  return { action: binding.action, spots, shift: modifiers.has("shift"), alt: modifiers.has("alt") };
}

/**
 * その書式のキーの札（Windows の書き方。画面では data-keys の仕掛けが Mac の書き方へ直す）。
 * 無ければ undefined。「\」は、日本語の配列の刻印に合わせて「¥」と書く
 */
export function noteFormatKeyLabel(action: NoteFormatRequest): string | undefined {
  const binding = NOTE_FORMAT_KEYS.find((entry) => entry.action === action);
  return binding ? keyLabel(binding.keys, "other").replace("\\", "¥") : undefined;
}

const BODY = String.raw`
  /**
   * 打鍵に当たる書式（無ければ null。使えないと知らせるキーなら "unusable"）。
   * **修飾は過不足なく同じときだけ当てる**（Ctrl+K が傍点の Ctrl+Alt+K を、Ctrl+Shift+X が
   * 切り取りの Ctrl+X を奪わないように）。Mac の Cmd は Ctrl と同じに扱う（ほかのキーの受け口と同じ）。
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
      if (press.shift !== !!event.shiftKey || press.alt !== !!event.altKey) continue;
      for (const spot of press.spots) {
        if (spot.code === event.code && (!spot.chars || spot.chars.indexOf(event.key) >= 0)) return press.action;
      }
    }
    return null;
  }

  /**
   * 箇条書きの段を下げる（1）・上げる（-1）キーか。どちらでもなければ 0（D0123。設計書6.69「箇条書きの階層」）。
   * Tab・Shift+Tab と、Ctrl+]・Ctrl+[（Mac は Cmd）。
   *
   * 角かっこは、キーの場所でなく**出る字**で見る：JIS の「[」は US の「]」と同じ場所（BracketRight）で、
   * 「]」は Backslash の場所なので、場所で見ると JIS で上げ下げが逆になる。Alt つきは当てないので、
   * AltGr で角かっこを打つ配列（独など）の打鍵は奪わない
   */
  function noteIndentStepOf(event) {
    if (event.altKey) return 0;
    if (event.key === "Tab") return event.ctrlKey || event.metaKey ? 0 : event.shiftKey ? -1 : 1;
    if (event.shiftKey || !!event.ctrlKey === !!event.metaKey) return 0;
    return event.key === "]" ? 1 : event.key === "[" ? -1 : 0;
  }

  /**
   * 書式なしの貼り付けのキーか（note の公式ヘルプの Ctrl+Shift+V。Mac は Cmd+Shift+V と、Mac の
   * 慣わしの Option+Shift+Cmd+V のどちらも）。設定「キーの優先」に左右されないので、上の表には入れない
   */
  function noteIsPlainPasteKey(event) {
    if (event.code !== "KeyV" || !event.shiftKey) return false;
    return event.metaKey ? !event.ctrlKey : event.ctrlKey && !event.altKey;
  }
`;

const PRESSES: readonly NoteKeyPress[] = [
  ...NOTE_FORMAT_KEYS.map(noteKeyPressOf),
  ...NOTE_UNUSABLE_KEYS.map((entry) => noteKeyPressOf({ action: "unusable", keys: entry.keys })),
];

/** 画面へ埋める文字列（表・使えないキーの知らせ・当て方） */
export const NOTE_KEYS_SOURCE =
  "\n  const NOTE_KEY_PRESSES = " +
  JSON.stringify(PRESSES) +
  ";\n  const NOTE_UNUSABLE_NOTICE = " +
  JSON.stringify(NOTE_UNUSABLE_NOTICE) +
  ";\n" +
  BODY;

export interface NoteKeyRules {
  noteFormatKeyOf(
    event: { code: string; key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean },
    typesText: boolean
  ): NoteKeyPress["action"] | null;
  /** 箇条書きの段を下げる（1）・上げる（-1）キーか。どちらでもなければ 0 */
  noteIndentStepOf(event: {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
  }): 0 | 1 | -1;
  /** 書式なしの貼り付けのキーか */
  noteIsPlainPasteKey(event: {
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
  }): boolean;
}

let built: NoteKeyRules | null = null;

/** 文字列から作った関数（最初に呼ばれたときに1回だけ作る。理由は `editorRules.ts`） */
export function noteKeyRules(): NoteKeyRules {
  if (built !== null) return built;
  const make = new Function(NOTE_KEYS_SOURCE + "\n  return { noteFormatKeyOf, noteIndentStepOf, noteIsPlainPasteKey };\n") as () => unknown;
  built = make() as NoteKeyRules;
  return built;
}
