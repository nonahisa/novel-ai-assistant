/**
 * 原稿エディターの**DOM に触らない決まり**（設計書6.25.14）。
 *
 * 記法と塊の行き来・傍点の範囲・書きかけの控えから取り戻すか・組んで書く面の揺れの戻し・
 * 縦書きの矢印の向き。これまで原稿エディターの画面（`views/manuscriptEditorHtml.ts`）の
 * WebView の台本の中にしか無かったものを、モバイル版（画面はモバイル版のまま、決まりだけを
 * 借りる。作者の選択）からも単体テストからも使えるように、ここへ移した。**動きは変えていない。**
 *
 * ## 正は文字列のほう
 *
 * ここにあるのは **WebView の中へ埋める JavaScript の文字列**（`rightImeLineScript.ts`・
 * `keyLabels.ts` と同じ置き方）で、TypeScript の関数は**その文字列から作る**。
 *
 * 逆（TypeScript の関数を正にして `.toString()` で文字列にする）にしなかったのは、本番の
 * ビルドが `minify` で縮めるため。縮めると関数の名前も、中で呼ぶほかの関数の名前も
 * 1字に置き換わり（`function o(t){...}function e(t,n){let s=o(n);...}`。esbuild で実際に
 * 試した）、WebView の中の呼び側が名前で呼べなくなる。単体テストは縮めないので、
 * テストでは気づけない。
 *
 * 関数を作る `new Function` は**最初に呼ばれたときだけ**走らせる（`editorRules()`）。
 * このファイルは拡張機能の起動の道から静的に届くので、読み込んだ瞬間に作ると、
 * 文字列からの関数作りを許さない場所（ブラウザ版の拡張機能の居場所など）で起動ごと
 * 落ちるおそれがある。拡張機能そのものは文字列を埋めるだけで、関数は呼ばない。
 *
 * ## 文字列の決まり
 *
 * - **バッククォートも、ドル記号と波かっこの並びも置かない**（埋め込む先がテンプレート
 *   リテラル）。`test/unit/core/editorRules.test.ts` が見張る
 * - 群ごとに分けて出す。原稿エディターは、それぞれ元あった場所へ埋める（`compose` の印の中、
 *   `unsent` の印の中、傍点の付け外しの所）。既存のテストが印で切り出して動かしているため
 * - 組んで書く面の群は、外の定数 `COMPOSE_NOTATION_RULES`（`manuscriptRender.ts` の
 *   `NOTATION_RULES` を JSON にしたもの）を読む。傍点の群は組んで書く面の群の `composeRules` を呼ぶ
 * - モバイル版などで丸ごと埋めるときは `EDITOR_RULES_SOURCE`（定数の定義まで入っている）
 */
import { NOTATION_RULES, type NotationRules } from "./manuscriptRender";

/** これより古い控えは出さない（何の字か作者が覚えていない） */
export const RESCUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 組んで書く面の決まり：記法と塊の行き来、揺れの戻し、本文と画面の字数の突き合わせ、
 * 矢印の向き。`COMPOSE_NOTATION_RULES` を読む。
 */
export const EDITOR_COMPOSE_RULES_SOURCE = `
  /** 知らないモードが来ても、いままでの記法で組む（本文を壊さない側へ倒す） */
  function composeRules(mode) {
    const rules = COMPOSE_NOTATION_RULES[mode];
    return rules ? rules : COMPOSE_NOTATION_RULES.curly;
  }

  /** 平文はつなげて1つにする（テキストノードを無駄に増やさない） */
  function composePushText(parts, text) {
    if (text === "") return;
    const last = parts.length > 0 ? parts[parts.length - 1] : null;
    if (last && last.kind === "text") {
      last.src += text;
      return;
    }
    parts.push({ kind: "text", src: text, base: text, reading: "" });
  }

  /**
   * 記法つきの1行を、部品へ割る。
   *
   * **どの部品も src（元の記法そのもの）を持つ。** 読む面の tokenizeLine は
   * 読み仮名が空のルビを平文（親文字だけ）へ落とすが、それをこの面でやると
   * **記法が消えて本文が書き換わる**。ここでは元の文字列のまま平文として
   * 残す（書きかけのルビは記法のまま見えて、そのまま直せる）。
   *
   * @param mode "curly"（.md）か "site"（.txt）。省略すると curly
   */
  function composeParts(line, mode) {
    const rules = composeRules(mode);
    const parts = [];
    const pattern = new RegExp(rules.pattern, "g");
    let last = 0;
    let match = pattern.exec(line);
    while (match !== null) {
      // 長さ0の一致は位置が進まない（無限に回る）。念のため
      if (match[0].length === 0) break;
      if (match.index > last) {
        composePushText(parts, line.slice(last, match.index));
      }
      composePushMatch(parts, match, rules);
      last = match.index + match[0].length;
      match = pattern.exec(line);
    }
    if (last < line.length) composePushText(parts, line.slice(last));
    return parts;
  }

  /**
   * 当たった一致を部品にする。**どの番号が何なのかは rules が持つ。**
   *
   * .txt のルビは縦線あり（｜漢字《かんじ》）と縦線なし（漢字《かんじ》）の
   * 2通りあり、当たったほうの番号にだけ値が入る。
   */
  function composePushMatch(parts, match, rules) {
    for (const at of rules.emphasis) {
      if (match[at] === undefined) continue;
      parts.push({
        kind: "emphasis",
        src: match[0],
        base: match[at],
        reading: "",
      });
      return;
    }
    for (const pair of rules.ruby) {
      const base = match[pair[0]];
      if (base === undefined) continue;
      const reading = match[pair[1]] === undefined ? "" : match[pair[1]];
      if (reading.trim() === "") break;
      parts.push({ kind: "ruby", src: match[0], base: base, reading: reading });
      return;
    }
    // 読みが空のルビ・当たらなかった一致。**記法のまま平文で残す**
    composePushText(parts, match[0]);
  }

  /** 部品を記法へ戻す。並べ直すだけ（ここが崩れると本文が壊れる） */
  function composePartsToNotation(parts) {
    let text = "";
    for (const part of parts) text += part.src;
    return text;
  }

  /**
   * 改行の種類を揃える。
   *
   * **textarea が値へ行うのと同じこと**をする（打つ面は CRLF の原稿でも
   * LF として持つ）。ここで揃えておかないと、面ごとに送る本文が変わる。
   */
  function composeNormalizeNewlines(text) {
    return text.replace(/\\r\\n/g, "\\n").replace(/\\r/g, "\\n");
  }

  /**
   * contenteditable が入れる揺れを、原稿の文字へ戻す。
   *
   * **&nbsp;（U+00A0）を普通の空白に戻す。** 見た目が同じなので気づかず、
   * 原稿へ混ざると検索・文字数・投稿サイトで事故る。
   */
  function composeNormalizeText(text) {
    return composeNormalizeNewlines(text).replace(/\\u00A0/g, " ");
  }

  /** 記法の本文を素の字へ戻す（ルビは親文字＋読み仮名、傍点は親文字） */
  function composeNotationPlain(text, mode) {
    const lines = composeNormalizeNewlines(text).split("\\n");
    let plain = "";
    for (const line of lines) {
      for (const part of composeParts(line, mode)) {
        if (part.kind === "ruby") plain += part.base + part.reading;
        else if (part.kind === "emphasis") plain += part.base;
        else plain += part.src;
      }
      plain += "\\n";
    }
    return plain;
  }

  /** 空白と改行を除いた字数（入れ物の形で揺れるものは数えない） */
  function composeSolidLength(value) {
    return value.replace(/[\\s\\u00A0]/g, "").length;
  }

  /**
   * 組み立てた本文と、画面に見えている素の字（shown）を字数で突き合わせる。
   * 画面の字を DOM から読むのは呼び側（composePlainMismatch）。
   *
   * @returns 食い違っていなければ null。食い違っていれば両方の字数と画面の字
   */
  function composePlainCountMismatch(shown, notation, mode) {
    const shownCount = composeSolidLength(shown);
    const builtCount = composeSolidLength(composeNotationPlain(notation, mode));
    if (shownCount === builtCount) return null;
    return { shown: shown, shownCount: shownCount, builtCount: builtCount };
  }

  /**
   * その矢印が、本文の流れの**先**へ進む向きか。
   *
   * **縦書きでは左右が入れ替わる**（行は右から左へ積むので、左が次の行）。
   * 上下はどちらの向きでも変わらない（下が先）。
   *
   * これは**動いた向きが測れなかったときの当て**でしかない
   * （composeEscapeAfterArrow は、まず動く前と後の位置を比べる）。
   */
  function composeArrowGoesForward(key, vertical) {
    if (key === "ArrowDown") return true;
    if (key === "ArrowUp") return false;
    if (vertical) return key === "ArrowLeft";
    return key === "ArrowRight";
  }
`;

/**
 * ルビ・傍点を付ける範囲の決まり。組んで書く面の群の `composeRules` を呼ぶ。
 */
export const EDITOR_EMPHASIS_RULES_SOURCE = `
  /**
   * 本文（記法のまま）の、その範囲に掛かる傍点の範囲。無ければ null。
   * 範囲が空なら記法の内側と両端を当たりにする（findEmphasisSpans と同じ）。
   * 記法の規則は組むときと同じもの（composeRules）を使う——画面で傍点に
   * 見えているものだけが当たる。記法（mode）は呼び側が渡す
   */
  function emphasisRangeFor(text, start, end, mode) {
    const rules = composeRules(mode);
    const pattern = new RegExp(rules.pattern, "g");
    let found = null;
    let match = pattern.exec(text);
    while (match !== null) {
      if (match[0].length === 0) break;
      let isEmphasis = false;
      for (const at of rules.emphasis) {
        if (match[at] !== undefined) isEmphasis = true;
      }
      if (isEmphasis) {
        const from = match.index;
        const stop = from + match[0].length;
        const touches =
          start === end
            ? from <= start && start <= stop
            : from < end && stop > start;
        if (touches) {
          found = found
            ? { start: Math.min(found.start, from), end: Math.max(found.end, stop) }
            : { start: from, end: stop };
        }
      }
      match = pattern.exec(text);
    }
    return found;
  }

  /**
   * 選んだ範囲が、もう付いているルビ・傍点（塊）に重なるとき、振る頼みを出してよいか。
   *
   * **ルビ1つだけに重なっているなら、断らずに頼む**（設計書6.34.2）。
   * 拡張機能側が記法を探して「読みを直す」画面を出す。
   * 傍点と、2つ以上にまたがる範囲は、どう直したいのかが決められない。
   *
   * @param kind "ruby" か "emphasis"
   * @param chunkCount 範囲に重なる塊の数
   * @param onlyChunkIsRuby 塊がちょうど1つで、それがルビか
   */
  function notationOverlapAllowed(kind, chunkCount, onlyChunkIsRuby) {
    if (chunkCount === 0) return true;
    return kind === "ruby" && chunkCount === 1 && onlyChunkIsRuby === true;
  }
`;

/**
 * 書きかけの控えから取り戻すかの決まり。画面の状態（文書の鍵・いまの時刻・本文）は
 * すべて引数で受け取る。
 */
export const EDITOR_RESCUE_RULES_SOURCE = `
  /**
   * その控えを使えるか。別の文書の控え・古すぎる控え・形の崩れたものは使わない。
   *
   * @param docKey いま開いている文書の鍵
   * @param now いまの時刻（ミリ秒）
   * @param maxAgeMs これより古い控えは出さない
   */
  function rescueUsableAt(rescue, docKey, now, maxAgeMs) {
    if (!rescue || typeof rescue !== "object") return false;
    if (typeof rescue.text !== "string" || typeof rescue.at !== "number") return false;
    // 別の文書の控えは使わない
    if (rescue.docKey !== docKey) return false;
    return now - rescue.at <= maxAgeMs;
  }

  /** 控えと文書で違うところの長さ（頭と尻の一致を除いた、長いほう） */
  function diffLength(a, b) {
    let head = 0;
    const max = Math.min(a.length, b.length);
    while (head < max && a[head] === b[head]) head++;
    let tail = 0;
    while (
      tail < max - head &&
      a[a.length - 1 - tail] === b[b.length - 1 - tail]
    ) {
      tail++;
    }
    return Math.max(a.length - head - tail, b.length - head - tail);
  }

  /**
   * 開いて最初に、作者へ見せる控えを選ぶ。
   *
   * **両方あれば両方を見せる**（作者の裁定、2026-10-04。設計書6.25.9）。順は
   * 候補の順のまま（呼び側が 帯の控え → 未送信の字の控え → 拡張機能が持って来たもの
   * の順に並べて渡す）。同じ本文は1つにまとめ、文書と同じもの（もう入っている）・
   * 別の文書・古いものは除く
   *
   * @param candidates 控えの候補（null や形の崩れたものが混ざってよい）
   * @param docText いまの文書の本文
   */
  function rescueOffers(candidates, docKey, docText, now, maxAgeMs) {
    const offers = [];
    const seen = {};
    for (const candidate of candidates) {
      if (!rescueUsableAt(candidate, docKey, now, maxAgeMs)) continue;
      if (candidate.text === docText) continue;
      if (seen[candidate.text] === true) continue;
      seen[candidate.text] = true;
      offers.push(candidate);
    }
    return offers;
  }
`;

/**
 * 丸ごと埋めるとき（モバイル版など）の文字列。記法の定数と控えの期限の定義も入っている。
 * 原稿エディターはこれを使わない（群ごとに元の場所へ埋めるため、定数の定義が重なる）。
 */
export const EDITOR_RULES_SOURCE =
  "\n  const COMPOSE_NOTATION_RULES = " +
  JSON.stringify(NOTATION_RULES) +
  ";\n  const RESCUE_MAX_AGE_MS = " +
  String(RESCUE_MAX_AGE_MS) +
  ";\n" +
  EDITOR_COMPOSE_RULES_SOURCE +
  EDITOR_EMPHASIS_RULES_SOURCE +
  EDITOR_RESCUE_RULES_SOURCE;

/* ── TypeScript から呼ぶ形 ───────────────────────────── */

/** 記法の1行を割った部品。src を並べると元の行に戻る */
export interface ComposePart {
  kind: "text" | "ruby" | "emphasis";
  /** 元の記法そのもの */
  src: string;
  /** 親文字（平文なら src と同じ） */
  base: string;
  /** 読み仮名（ルビのときだけ） */
  reading: string;
}

/** 本文と画面の字数の食い違い */
export interface ComposePlainMismatch {
  shown: string;
  shownCount: number;
  builtCount: number;
}

/** 記法の中の範囲（始まりと終わりの位置） */
export interface NotationRange {
  start: number;
  end: number;
}

/** 書きかけの控え（画面の状態に置く形。ほかの欄があってもよい） */
export interface RescueEntry {
  docKey: string | null;
  text: string;
  at: number;
  [key: string]: unknown;
}

export interface EditorRules {
  composeRules(mode: string | undefined): NotationRules;
  composeParts(line: string, mode?: string): ComposePart[];
  composePartsToNotation(parts: readonly ComposePart[]): string;
  composeNormalizeNewlines(text: string): string;
  composeNormalizeText(text: string): string;
  composeNotationPlain(text: string, mode?: string): string;
  composeSolidLength(value: string): number;
  composePlainCountMismatch(
    shown: string,
    notation: string,
    mode?: string
  ): ComposePlainMismatch | null;
  composeArrowGoesForward(key: string, vertical: boolean): boolean;
  emphasisRangeFor(
    text: string,
    start: number,
    end: number,
    mode: string | undefined
  ): NotationRange | null;
  notationOverlapAllowed(
    kind: "ruby" | "emphasis",
    chunkCount: number,
    onlyChunkIsRuby: boolean
  ): boolean;
  rescueUsableAt(
    rescue: unknown,
    docKey: string | null,
    now: number,
    maxAgeMs: number
  ): rescue is RescueEntry;
  diffLength(a: string, b: string): number;
  rescueOffers(
    candidates: readonly unknown[],
    docKey: string | null,
    docText: string,
    now: number,
    maxAgeMs: number
  ): RescueEntry[];
}

/**
 * `editorRules()` が返す関数の名前の並び。モバイル版は CSP で `new Function` が使えないため、
 * 組み立ての段で `EDITOR_RULES_SOURCE` を普通のモジュールへ書き出し、この並びで返す名前を揃える。
 */
export const RULE_NAMES = [
  "composeRules",
  "composeParts",
  "composePartsToNotation",
  "composeNormalizeNewlines",
  "composeNormalizeText",
  "composeNotationPlain",
  "composeSolidLength",
  "composePlainCountMismatch",
  "composeArrowGoesForward",
  "emphasisRangeFor",
  "notationOverlapAllowed",
  "rescueUsableAt",
  "diffLength",
  "rescueOffers",
] as const satisfies readonly (keyof EditorRules)[];

let built: EditorRules | null = null;

/**
 * 文字列から作った関数の一式。**最初に呼ばれたときに1回だけ作る**（理由は冒頭）。
 * 画面に埋めるのと同じ文字列を動かすので、テストは出荷するものを試すことになる。
 */
export function editorRules(): EditorRules {
  if (built !== null) return built;
  const make = new Function(
    EDITOR_RULES_SOURCE + "\n  return { " + RULE_NAMES.join(", ") + " };\n"
  ) as () => unknown;
  built = make() as EditorRules;
  return built;
}

/* 1つずつ呼ぶ口（モバイル版から読みやすいように） */

export function composeRules(mode: string | undefined): NotationRules {
  return editorRules().composeRules(mode);
}
export function composeParts(line: string, mode?: string): ComposePart[] {
  return editorRules().composeParts(line, mode);
}
export function composePartsToNotation(parts: readonly ComposePart[]): string {
  return editorRules().composePartsToNotation(parts);
}
export function composeNormalizeNewlines(text: string): string {
  return editorRules().composeNormalizeNewlines(text);
}
export function composeNormalizeText(text: string): string {
  return editorRules().composeNormalizeText(text);
}
export function composeNotationPlain(text: string, mode?: string): string {
  return editorRules().composeNotationPlain(text, mode);
}
export function composeSolidLength(value: string): number {
  return editorRules().composeSolidLength(value);
}
export function composePlainCountMismatch(
  shown: string,
  notation: string,
  mode?: string
): ComposePlainMismatch | null {
  return editorRules().composePlainCountMismatch(shown, notation, mode);
}
export function composeArrowGoesForward(key: string, vertical: boolean): boolean {
  return editorRules().composeArrowGoesForward(key, vertical);
}
export function emphasisRangeFor(
  text: string,
  start: number,
  end: number,
  mode: string | undefined
): NotationRange | null {
  return editorRules().emphasisRangeFor(text, start, end, mode);
}
export function notationOverlapAllowed(
  kind: "ruby" | "emphasis",
  chunkCount: number,
  onlyChunkIsRuby: boolean
): boolean {
  return editorRules().notationOverlapAllowed(kind, chunkCount, onlyChunkIsRuby);
}
export function rescueUsableAt(
  rescue: unknown,
  docKey: string | null,
  now: number,
  maxAgeMs: number = RESCUE_MAX_AGE_MS
): rescue is RescueEntry {
  return editorRules().rescueUsableAt(rescue, docKey, now, maxAgeMs);
}
export function diffLength(a: string, b: string): number {
  return editorRules().diffLength(a, b);
}
export function rescueOffers(
  candidates: readonly unknown[],
  docKey: string | null,
  docText: string,
  now: number,
  maxAgeMs: number = RESCUE_MAX_AGE_MS
): RescueEntry[] {
  return editorRules().rescueOffers(candidates, docKey, docText, now, maxAgeMs);
}
