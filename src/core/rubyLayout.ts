/**
 * 書き出す本と紙（PDF・EPUB）のルビの組み方（設計書6.33.7）。
 *
 * 既定（`shoulder`）の決まりは3つ：
 * 1. ルビは親文字の頭にそろえる（肩付き）
 * 2. 漢字2字に読みが2字なら、均等に振る（1字ずつの真ん中へ）
 * 3. 親文字より長いルビは隣の字にかけない。漢字2字なら、間を半角空ける。
 *    ただし、すぐあとの句読点と閉じかっこの前は空けない（作者の答え 2026-12-23。
 *    空けると「、」だけ離れて見える。はみ出す読みは「、」の横の余白に収まる）
 *
 * **字は1つも足さず、親文字と読みの並びも変えない。** 空きを空白の字で作ったり、
 * ルビを1字ずつに分けたりすると、読み上げ・検索・写したときの字が変わる。
 * 空きは余白（`margin-inline-end`）だけで作る。余白を読まない読書アプリでは
 * 空きが無くなるだけで、字は同じに出る。
 *
 * **`<ruby>` は1つのまま**にする。面に割るスクリプト（`printPaginate.ts`）が、
 * ルビを1つのかたまりとして数えているため。
 *
 * 公募の納品用（`printGridHtml.ts`）は1字1マスで組むので、ここを通らない。
 */

/** `shoulder`＝肩付き（既定）、`center`＝1.30.0 までの真ん中そろえ */
export type RubyLayout = "shoulder" | "center";

export const DEFAULT_RUBY_LAYOUT: RubyLayout = "shoulder";

/** 知らない値（手で書き間違えた設定）は既定として読む */
export function parseRubyLayout(value: unknown): RubyLayout {
  return value === "center" ? "center" : DEFAULT_RUBY_LAYOUT;
}

/** 親文字1字を1としたときの、読み1字の幅（`rt` の字の大きさと同じ） */
const READING_SCALE = 0.5;
/** 漢字の間の空き（半角） */
const KANJI_GAP = 0.5;

const TWO_KANJI = /^[\p{Script=Han}々〆]{2}$/u;
/** 続きの頭に並ぶ句読点と閉じかっこ */
const CLOSING_RUN = /^[、。，．､｡)\]}」』）】〉》〕］｝〙〗｠｣〟’”]+/u;

export type RubyShape =
  | { kind: "plain" }
  | { kind: "even" }
  /** `gap`＝漢字の間の空き、`tail`＝親文字の後ろの空き（どちらも親文字1字ぶんが1） */
  | { kind: "long"; gap: number; tail: number };

/** 字の幅の合計（全角を1とする） */
function widthOf(text: string): number {
  let width = 0;
  for (const char of text) {
    // 結合文字（濁点など）は前の字に重なるので幅を持たない
    if (/\p{M}/u.test(char)) continue;
    const code = char.codePointAt(0) ?? 0;
    const half = (code >= 0x20 && code <= 0x7e) || (code >= 0xff61 && code <= 0xff9f);
    width += half ? 0.5 : 1;
  }
  return width;
}

/** 親文字と読みの字数から、3つの決まりのどれに当たるかを決める */
export function rubyShape(base: string, reading: string): RubyShape {
  const twoKanji = TWO_KANJI.test(base);
  if (twoKanji && [...reading].length === 2) return { kind: "even" };
  const over = widthOf(reading) * READING_SCALE - widthOf(base);
  if (over <= 0) return { kind: "plain" };
  // 3字以上の熟語は、どこを空けるかの決まりが無いので間を空けない
  const gap = twoKanji ? KANJI_GAP : 0;
  return { kind: "long", gap, tail: Math.max(0, over - gap) };
}

/**
 * ルビ1つの札。`escape` は字を逃がす関数（PDF と EPUB で違う）。
 * `following` は同じ行ですぐあとに続く平文（ルビや傍点が続くなら空）。
 * `center` のときは、これまでと1バイトも変わらない。
 */
export function rubyElement(
  base: string,
  reading: string,
  layout: RubyLayout,
  escape: (text: string) => string,
  following = ""
): string {
  const rt = `<rt>${escape(reading)}</rt>`;
  const shape: RubyShape = layout === "center" ? { kind: "plain" } : rubyShape(base, reading);
  if (shape.kind === "plain") return `<ruby>${escape(base)}${rt}</ruby>`;
  if (shape.kind === "even") return `<ruby class="ruby-even">${escape(base)}${rt}</ruby>`;
  // 続きが句読点・閉じかっこなら、後ろの空きを全部引き戻す。親文字の余白を消す
  // だけでは、読みの幅のぶんルビの箱が広いままで詰まらない。句読点の幅を超える
  // 読みのぶんは `closingAfterRuby` が句読点の後ろへ回す
  const open =
    shape.tail > 0 && CLOSING_RUN.test(following)
      ? `<ruby style="margin-inline-end:-${shape.tail}em">`
      : "<ruby>";
  if (shape.gap === 0) return `${open}${spaced(base, shape.tail, escape)}${rt}</ruby>`;
  const [first = "", ...rest] = [...base];
  return `${open}${spaced(first, shape.gap, escape)}${spaced(rest.join(""), shape.tail, escape)}${rt}</ruby>`;
}

/**
 * ルビのすぐあとの平文の頭から、後ろに空きの要る句読点・閉じかっこを切り出す。
 * 読みが句読点の幅よりはみ出すと、その先の字の横へ届くので（「志（こころざし）、山」）、
 * 足りないぶんを句読点の**後ろ**で空ける。要らなければ `html` は空で、`rest` は元の字のまま。
 */
export function closingAfterRuby(
  ruby: { base: string; reading: string },
  text: string,
  layout: RubyLayout,
  escape: (text: string) => string
): { html: string; rest: string } {
  const closing = CLOSING_RUN.exec(text)?.[0] ?? "";
  const shape: RubyShape = layout === "center" ? { kind: "plain" } : rubyShape(ruby.base, ruby.reading);
  const left = shape.kind === "long" ? shape.tail - widthOf(closing) : 0;
  if (!closing || left <= 0) return { html: "", rest: text };
  return { html: spaced(closing, left, escape), rest: text.slice(closing.length) };
}

function spaced(text: string, em: number, escape: (text: string) => string): string {
  if (em === 0) return escape(text);
  return `<span style="margin-inline-end:${em}em">${escape(text)}</span>`;
}

/** 組み方の指定（PDF・EPUB とも同じ） */
export function rubyLayoutCss(layout: RubyLayout): string[] {
  if (layout === "center") return ["ruby { ruby-align: center; }"];
  return [
    // `ruby-overhang` を読むブラウザでは、半角の字が混じって幅の見積もりが
    // ずれたときも、隣の字にかからない
    "ruby { ruby-align: start; ruby-overhang: none; }",
    ".ruby-even { ruby-align: space-around; }",
  ];
}
