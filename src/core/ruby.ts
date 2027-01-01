/**
 * ルビ（振り仮名）と傍点の記法変換（設計書6.12）。
 *
 * **拡張機能の中では `{漢字|かんじ}` と `{{強調}}` で書く。** Markdownの
 * 拡張として広く使われている形で、投稿サイトごとの記法に引きずられずに済む。
 *
 * ## ルビは1つの記法で足りる
 *
 * **投稿サイトへは `｜漢字《かんじ》` で出す。** 2026-08-19に調べたところ、
 * **なろう・カクヨム・アルファポリスのいずれでも通る**。ネオページも
 * カクヨムと同じ記法である（2026-08-23、作者の確認）。1つの記法で
 * 賄えるので、サイトごとに出し分ける必要がない。
 *
 * アルファポリスにはもう1つ `#漢字__かんじ__#` があるので、そちらも
 * 読み書きできるようにしてある（他所から持ち込んだ原稿を取り込めるように）。
 *
 * ## 傍点は、サイトによって書き方が違う
 *
 * **ここだけは1つの記法で賄えない。**
 *
 * | サイト | 傍点 |
 * |---|---|
 * | カクヨム・ネオページ | `《《強調》》`（専用の記法がある） |
 * | なろう・アルファポリス | 専用記法が無く、**ルビで代用する**（`｜強調《・・》`） |
 *
 * そのため「どのサイトへ貼るか」を訊く。以前は傍点が入っているときだけ
 * 訊いていたが、原稿の中身で手順が変わるのを避け、2026-09-06 から
 * **傍点の有無にかかわらず1度だけ**訊く（`core/postingCopyTargets.ts`）。
 *
 * VS Code APIに依存しない。
 */

import { escapeHtml } from "./htmlEscape";

/** 拡張機能の中で使う記法 `{漢字|かんじ}` */
const INTERNAL = /\{([^{}|\r\n]+)\|([^{}|\r\n]*)\}/g;

/**
 * 投稿サイトの記法 `｜漢字《かんじ》`。
 *
 * 縦線は半角 `|` でも全角 `｜` でもよい（どのサイトも両方を受ける）。
 */
const SITE_BAR = /[|｜]([^|｜《》\r\n]+)《([^《》\r\n]*)》/g;

/**
 * 縦線を省いた `漢字《かんじ》`。
 *
 * **漢字が続くところだけを拾う。** なろうとカクヨムは、漢字の直後に
 * 《》が来た場合にかぎり縦線を省ける。ひらがなや記号まで拾うと、
 * 会話の中の二重山括弧（`《《強調》》` など）を巻き込む。
 */
const SITE_BARE = /([\u4E00-\u9FFF\u3005々]+)《([^《》\r\n]*)》/g;

/** アルファポリスのもう1つの記法 `#漢字__かんじ__#` */
const SITE_HASH = /#([^#\r\n]+?)__([^#\r\n]*?)__#/g;

/** 拡張機能の中で使う傍点 `{{強調}}` */
const EMPHASIS_INTERNAL = /\{\{([^{}\r\n]+)\}\}/g;

/** カクヨム・ネオページの傍点 `《《強調》》` */
const EMPHASIS_KAKUYOMU = /《《([^《》\r\n]+)》》/g;

/**
 * 傍点の代わりに使われるルビ。読み仮名が中黒だけのもの。
 *
 * **なろうとアルファポリスには傍点の記法が無い**ので、ルビで代用する
 * （`｜強調《・・》`）。取り込むときは、これを傍点として読む。
 *
 * **数は合っていなくてもよい。** 中黒だけの読み仮名を振ることは
 * ふつう無いので、それが出てきた時点で傍点だと判断してよい。
 */
const EMPHASIS_AS_RUBY = /[|｜]([^|｜《》\r\n]+)《([・･]+)》/g;

/*
 * ## 記法を、正規表現の**文字列**としても配る
 *
 * 原稿エディタは `.txt` の本文を、この記法のまま組んで見せる
 * （設計書6.12・6.25）。印刷用（PDF）などの拡張機能側は `import` できるが、
 * **組んで書く面のJSは webview のテンプレート文字列の中にあって
 * `import` が効かない**。あちらへは文字列を埋め込むしかない。
 *
 * そこで、上の正規表現から `source`（本体の文字列）を取り出して配る。
 * **写しを書かない**——同じ規則を2か所に書けば、片方だけが直る日が
 * 必ず来る（`core/manuscriptRender.ts` の `NOTATION_RULES` が仲介する）。
 *
 * 捕獲の番号まで含めて意味があるので、**組み合わせるときは順番を変えない**。
 */

/**
 * 拡張機能の記法 `{漢字|かんじ}`・`{{強調}}`。Word の取り込みが、本文の
 * `{ } |` が記法として読まれてしまう箇所を探すのに使う（`docxToMarkdown.ts`、
 * 設計書6.85）。**変換と同じ規則で探さないと、変換で消える箇所を見落とす**
 */
export const INTERNAL_RUBY_SOURCE = INTERNAL.source;
export const INTERNAL_EMPHASIS_SOURCE = EMPHASIS_INTERNAL.source;

/** `｜漢字《かんじ》`。捕獲は［親文字, 読み］の2つ */
export const SITE_RUBY_BAR_SOURCE = SITE_BAR.source;

/** `漢字《かんじ》`（縦線なし）。捕獲は［親文字, 読み］の2つ */
export const SITE_RUBY_BARE_SOURCE = SITE_BARE.source;

/** `《《強調》》`（カクヨム・ネオページ）。捕獲は［中の文字］の1つ */
export const SITE_EMPHASIS_SOURCE = EMPHASIS_KAKUYOMU.source;

/** 傍点の代わりに使うルビの読み（文字数ぶんの中黒） */
function dotsFor(base: string): string {
  return "・".repeat(Array.from(base).length);
}

/** 貼り付け先のサイト。傍点の書き方だけが変わる */
export type EmphasisSite = "kakuyomu" | "narou";

export interface EmphasisSiteChoice {
  id: EmphasisSite;
  label: string;
  detail: string;
}

/**
 * 傍点があるときに選んでもらう先。
 *
 * **サイト名で並べる。** 記法で並べると、作者は自分の貼り付け先が
 * どちらなのかを記号から逆算することになる。
 */
export const EMPHASIS_SITES: EmphasisSiteChoice[] = [
  {
    id: "kakuyomu",
    label: "カクヨム・ネオページ",
    detail: "傍点を 《《強調》》 で出します（この2つは同じ記法です）",
  },
  {
    id: "narou",
    label: "小説家になろう・アルファポリス",
    detail:
      "傍点の記法が無いため、ルビで代用します（｜強調《・・》）。ルビはそのままです",
  },
];

export interface RubyStyle {
  /**
   * `paren` は**括弧書き**（`漢字（かんじ）`）。
   *
   * noteにはルビの記法が無いので、読みを本文の中へ落とす（設計書6.68.3）。
   * **`RUBY_STYLES` には入れない**——投稿キットがサイトから選ぶもので、
   * 「どの形で書き出しますか」で作者に選ばせる場面が無い。
   */
  id: "site" | "alphapolis-hash" | "html" | "paren";
  label: string;
  detail: string;
}

/**
 * 出せる記法。
 *
 * **1つ目で足りることを、作者に伝わる言葉で書く。**
 * 選択肢が並ぶと「どれを選べばいいのか」で手が止まる。
 */
export const RUBY_STYLES: RubyStyle[] = [
  {
    id: "site",
    label: "投稿サイト用（｜漢字《かんじ》）",
    detail:
      "なろう・カクヨム・アルファポリスのいずれでも、そのまま貼り付けられます",
  },
  {
    id: "alphapolis-hash",
    label: "アルファポリスの別記法（#漢字__かんじ__#）",
    detail: "上の記法で不都合があったときだけ使ってください",
  },
  {
    id: "html",
    label: "HTML（<ruby>）",
    detail: "自分のサイトやEPUBへ持っていく場合",
  },
];

/**
 * 傍点とルビを1つの規則で見る。**傍点を先に置く**——`{{強調}}` はルビの
 * 規則にも当たるので、後回しにすると `{強調}` というルビに読めてしまう
 * （`manuscriptRender.ts` の `NOTATION_PATTERN` と同じ並びの理由）。
 *
 * **投稿サイトの記法も見る**（作者の裁定、2026-09-15。0.64.6）。
 * `.txt` の本文には `｜漢字《かんじ》` で振ってあるので、内部記法だけを
 * 見ていると**既にあるルビを見つけられず、「重ねられません」と断って
 * しまう**。`《《強調》》`（カクヨムの傍点）を先に置くのは、内部の傍点と
 * 同じ理由——後回しにすると `《強調》` というルビに読めてしまう。
 *
 * 捕獲は［1=傍点の中身, 2=親文字, 3=読み, 4=サイト傍点の中身,
 * 5=サイト親文字(縦線あり), 6=サイト読み, 7=サイト親文字(縦線なし),
 * 8=サイト読み］。
 */
const NOTATION_EITHER = new RegExp(
  [
    EMPHASIS_INTERNAL.source,
    INTERNAL.source,
    EMPHASIS_KAKUYOMU.source,
    SITE_BAR.source,
    SITE_BARE.source,
  ].join("|"),
  "g"
);

/** どの書き方で振ってあるか。**直すときは、元の書き方のまま戻す** */
export type RubyNotation =
  /** `{漢字|かんじ}`（`.md`） */
  | "internal"
  /** `｜漢字《かんじ》`（投稿サイト。`.txt` の既定） */
  | "site-bar"
  /** `漢字《かんじ》`（縦線を省いた形） */
  | "site-bare";

/** その場所にあるルビ（記法そのものの範囲と中身） */
export interface RubyAt {
  /** 記法の始まりの位置 */
  start: number;
  /** 記法の終わりの次の位置 */
  end: number;
  base: string;
  reading: string;
  /**
   * どの書き方で振ってあったか。
   *
   * **直すときは、元の書き方のまま戻す**（`rubyEditReplacement`）。
   * `.txt` の `｜漢字《かんじ》` を `{漢字|かんじ}` へ書き換えると、
   * **投稿サイトへ貼ったときにルビにならない**（作者の原稿が壊れる）。
   */
  notation: RubyNotation;
  /**
   * 選択がこの記法の内側に収まっているか（両端を含む）。
   *
   * **はみ出す選択を編集にすると、選んだ平文が黙って消える。**
   * `あ{漢字|かんじ}い` を丸ごと選んで「ルビを振る」と、記法だけが
   * 書き換わって「あ」「い」は無かったことになる。かといって新規に
   * すると記法が入れ子になる。**呼ぶ側は、これが false なら断る。**
   */
  contained: boolean;
}

/**
 * その範囲に重なっているルビを1つ返す（設計書6.34.2）。
 *
 * **すでにルビが振ってある語を選んで「ルビを振る」を押す作者は、
 * 重ねたいのではなく直したい。** 断るのではなく、いまの読みを入れた
 * 入力欄を出すために、どの記法を指しているかをここで決める。
 *
 * - 空の選択（カーソルだけ）は、記法の**内側と両端**を当たりとする
 *   ——記法の直後にカーソルを置くのが、いちばん自然な指し方である
 * - **2つ以上に重なるときは返さない。** どちらを直したいのかが決められない
 * - 傍点（`{{強調}}`）は対象外。作者の依頼はルビの編集である
 *
 * **重なっただけでは編集にしない。** 記法からはみ出す選択は `contained`
 * が false で返る。そのまま編集にすると、選んだ平文（`あ{漢字|かんじ}い`
 * の「あ」「い」）が黙って消えるためで、呼ぶ側はそこで断る。返す値を
 * undefined にしないのは、**断る文言を出すのに「重なっている」ことを
 * 知る必要がある**から（新規として振ると記法が入れ子になる）。
 *
 * 判定はここ1か所に置く。組んで書く面・打つ面・素のエディタの3つが
 * 同じ答えを使う（写しを置けば、片方だけが直る日が来る）。
 */
export function findRubyAt(
  text: string,
  start: number,
  end: number
): RubyAt | undefined {
  const from = Math.min(start, end);
  const to = Math.max(start, end);
  let found: RubyAt | undefined;
  NOTATION_EITHER.lastIndex = 0;
  for (const match of text.matchAll(NOTATION_EITHER)) {
    const hit = rubyCaptureOf(match);
    // 傍点に当たったぶんは飛ばす（親文字の捕獲が無い）
    if (!hit) continue;
    const at = match.index ?? 0;
    const stop = at + match[0].length;
    const touches =
      from === to ? at <= from && from <= stop : at < to && stop > from;
    if (!touches) continue;
    if (found) return undefined;
    found = {
      start: at,
      end: stop,
      base: hit.base,
      reading: hit.reading,
      notation: hit.notation,
      // 空の選択が端にあるとき（`at` の直前・`stop` の直後）も内側と数える
      contained: at <= from && to <= stop,
    };
  }
  return found;
}

/**
 * 当たった1件が、どの書き方のルビか。
 *
 * **捕獲の番号で見分ける。** `NOTATION_EITHER` は5つの規則を `|` で
 * つないでいるので、どの規則に当たったかは「どの捕獲が埋まっているか」で
 * しか分からない。**順番を変えたら、ここも直す**（番号の対応が崩れる）。
 *
 * 傍点（内部・カクヨム）は親文字の捕獲が無いので undefined を返す。
 */
function rubyCaptureOf(
  match: RegExpMatchArray
): { base: string; reading: string; notation: RubyNotation } | undefined {
  if (match[2] !== undefined) {
    return { base: match[2], reading: match[3] ?? "", notation: "internal" };
  }
  if (match[5] !== undefined) {
    return { base: match[5], reading: match[6] ?? "", notation: "site-bar" };
  }
  if (match[7] !== undefined) {
    return { base: match[7], reading: match[8] ?? "", notation: "site-bare" };
  }
  return undefined;
}

/**
 * ルビと傍点の記法を外した文と、その1字ずつが元のどこに当たるか。
 *
 * 言葉を照らすときに使う（`wordMeaningScan.ts`）。外した文で探し、見つけた所は
 * `offsets` で元の文の範囲へ戻す。**記法ごと1つと数える**——親文字の一部だけに
 * 当たっても、元の範囲は記法の頭から終わりまでになる（記法の途中で切らない）。
 * 読み仮名は落とす。
 */
export function plainTextWithOffsets(text: string): {
  plain: string;
  offsets: ReadonlyArray<{ start: number; end: number }>;
} {
  let plain = "";
  const offsets: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  const copy = (until: number): void => {
    for (; cursor < until; cursor++) {
      plain += text[cursor];
      offsets.push({ start: cursor, end: cursor + 1 });
    }
  };
  for (const match of text.matchAll(NOTATION_EITHER)) {
    const start = match.index ?? 0;
    copy(start);
    const end = start + match[0].length;
    const shown = rubyCaptureOf(match)?.base ?? match[1] ?? match[4] ?? "";
    for (const char of shown.split("")) {
      plain += char;
      offsets.push({ start, end });
    }
    cursor = end;
  }
  copy(text.length);
  return { plain, offsets };
}

/**
 * ルビを直したあとの文字列。
 *
 * **読みを空にして確定したら、ルビを外す**（親文字だけを残す）。
 * 「ルビを消す」という別の操作を覚えなくてよいし、記法だけが消えて
 * 本文の字は残るので、取り消しの見当もつきやすい。
 *
 * **元の書き方のまま戻す**（作者の裁定、2026-09-15。0.64.6）。
 * `.txt` の `｜漢字《かんじ》` を `{漢字|かんじ}` へ書き換えると、
 * **投稿サイトへ貼ったときにルビにならない**。直したつもりが壊している、
 * といういちばん困る形になる。
 *
 * **縦線を省いた形（`漢字《かんじ》`）は、縦線を足して戻す。** 省けるのは
 * 親文字が漢字だけのときで、読みを直すうちに条件を外れることがある
 * （ひらがなを足す等）。縦線があれば、どのサイトでも必ずルビになる。
 */
export function rubyEditReplacement(
  base: string,
  reading: string,
  notation: RubyNotation = "internal"
): string {
  const trimmed = reading.trim();
  if (!trimmed) return base;
  return notation === "internal"
    ? `{${base}|${trimmed}}`
    : `｜${base}《${trimmed}》`;
}

/**
 * 新しくルビを振るとき、どの書き方で書くか。
 *
 * **ファイルの種類で決める**（作者の裁定、2026-09-15）。`.md` は
 * この拡張機能の書き方、`.txt` は投稿サイトの書き方——`.txt` へ
 * 内部記法を混ぜると、**投稿サイトへ貼ったときにそのまま波括弧が出る**。
 */
export function rubyNotationFor(filePath: string): RubyNotation {
  return filePath.toLowerCase().endsWith(".md") ? "internal" : "site-bar";
}

/** ルビの中身を1件ずつ取り出す */
export function findRuby(text: string): Array<{ base: string; reading: string }> {
  const found: Array<{ base: string; reading: string }> = [];
  for (const match of text.matchAll(INTERNAL)) {
    found.push({ base: match[1], reading: match[2] });
  }
  return found;
}

/**
 * 傍点が入っているか。
 *
 * 貼り付け先を訊くかどうかには使わない（2026-09-06 の作者の裁定で、傍点の
 * 有無にかかわらず1度だけ訊く。`postingCopyTargets.ts`）。いまは傍点の
 * 記法が無い note へ渡すときに、印を外したと断るのに使う
 * （`noteMarkdown.ts`・`features/postingKit.ts`）
 */
export function hasEmphasis(text: string): boolean {
  EMPHASIS_INTERNAL.lastIndex = 0;
  return EMPHASIS_INTERNAL.test(text);
}

/** 傍点の中身を1件ずつ取り出す */
export function findEmphasis(text: string): string[] {
  return [...text.matchAll(EMPHASIS_INTERNAL)].map((match) => match[1]);
}

/** 本文の中の傍点1つ（記法そのものの範囲と、中の字） */
export interface EmphasisSpan {
  /** 記法の始まりの位置 */
  start: number;
  /** 記法の終わりの次の位置 */
  end: number;
  base: string;
}

/**
 * 傍点を探すときの規則。**組んで見せる規則（`manuscriptRender.ts`）と同じ
 * 並びにする**——作者に傍点と見えているものだけを外し、見えていないものに
 * 触らない。ルビの規則も並べるのは、`{{強調}}` を `{強調}` というルビに、
 * `彼《《強調》》` を縦線なしのルビに読み違えないため（捕獲1が傍点の中身）。
 *
 * `.txt` のなろう式（`｜強調《・・》`）は画面でもルビとして組まれるので、
 * ここでは拾わない（ルビの読みを空にすれば外れる）。
 */
const EMPHASIS_SCAN: Record<"curly" | "site", RegExp> = {
  curly: new RegExp([EMPHASIS_INTERNAL.source, INTERNAL.source].join("|"), "g"),
  site: new RegExp(
    [EMPHASIS_KAKUYOMU.source, SITE_BAR.source, SITE_BARE.source].join("|"),
    "g"
  ),
};

/**
 * 選んだ範囲に掛かっている傍点（作者の裁定、2026-10-03。設計書6.34.2）。
 *
 * **1字でも掛かっていれば、その傍点まるごとを返す。** 呼ぶ側は、1つでも
 * 返れば「外す」、空なら「付ける」と読む。一部だけの選択を「外す」側へ倒す
 * のは、外しても字は1つも消えないが、付ける側へ倒すと記法が入れ子になって
 * 原稿が壊れるため。記法の途中で切れた選択も、記法の端まで広げて外す
 * （半分だけ外すと、記法の片割れが本文に残る）。
 *
 * カーソルだけ（範囲が空）のときは、記法の内側と両端を当たりとする
 * （`findRubyAt` と同じ。記法の直後に置くのが自然な指し方）。
 *
 * @param mode `.md` は "curly"、`.txt` は "site"（`notationModeFor` と同じ分け方）
 */
export function findEmphasisSpans(
  text: string,
  start: number,
  end: number,
  mode: "curly" | "site"
): EmphasisSpan[] {
  const from = Math.min(start, end);
  const to = Math.max(start, end);
  const found: EmphasisSpan[] = [];
  const pattern = EMPHASIS_SCAN[mode];
  pattern.lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    // ルビに当たったぶんは飛ばす（捕獲1が空）
    if (match[1] === undefined) continue;
    const at = match.index ?? 0;
    const stop = at + match[0].length;
    const touches =
      from === to ? at <= from && from <= stop : at < to && stop > from;
    if (touches) found.push({ start: at, end: stop, base: match[1] });
  }
  return found;
}

/** 傍点の記法だけを外した文字列（字は残す）。`spans` は前から並んでいること */
export function removeEmphasisText(text: string, spans: EmphasisSpan[]): string {
  let result = "";
  let last = 0;
  for (const span of spans) {
    result += text.slice(last, span.start) + span.base;
    last = span.end;
  }
  return result + text.slice(last);
}

/**
 * `{漢字|かんじ}` と `{{強調}}` を投稿サイトの記法へ。
 *
 * @param site 傍点の書き方だけがこれで変わる。ルビは変わらない
 */
export function toSiteNotation(
  text: string,
  style: RubyStyle["id"] = "site",
  site: EmphasisSite = "kakuyomu"
): string {
  return text
    .replace(EMPHASIS_INTERNAL, (_, base: string) => emphasisIn(base, style, site))
    .replace(INTERNAL, (_, base: string, reading: string) => rubyIn(base, reading, style));
}

/** 傍点1つを、貼り先の書き方にする */
function emphasisIn(base: string, style: RubyStyle["id"], site: EmphasisSite): string {
  switch (style) {
    case "site":
      return site === "kakuyomu" ? `《《${base}》》` : `｜${base}《${dotsFor(base)}》`;
    case "alphapolis-hash":
      // アルファポリスには傍点の記法が無いので、ルビでの代用に揃える
      return `#${base}__${dotsFor(base)}__#`;
    case "paren":
      // 傍点は印だけを落として文字を残す（ルビでの代用も効かないため。「印は本文ではない」）
      return base;
    case "html":
      return `<span style="text-emphasis: filled dot; -webkit-text-emphasis: filled dot;">${escapeHtml(base)}</span>`;
  }
}

/** ルビ1つを、貼り先の書き方にする。読みが空なら親文字だけを残す */
function rubyIn(base: string, reading: string, style: RubyStyle["id"]): string {
  switch (style) {
    case "site":
      return reading ? `｜${base}《${reading}》` : base;
    case "alphapolis-hash":
      return reading ? `#${base}__${reading}__#` : base;
    case "paren":
      /*
        **noteにはルビの記法が無い**（設計書6.68.3）。`｜漢字《かんじ》` を
        そのまま貼れば、読者の目の前に記号が並ぶ。読みは括弧に入れて
        本文の中へ落とす
      */
      return reading ? `${base}（${reading}）` : base;
    case "html":
      return reading
        ? `<ruby>${escapeHtml(base)}<rt>${escapeHtml(reading)}</rt></ruby>`
        : escapeHtml(base);
  }
}

/** 読み仮名が中黒だけ（＝傍点の代わり。`EMPHASIS_AS_RUBY` と同じ見分け） */
const ONLY_DOTS = /^[・･]+$/;

/** かなだけの読み。縦線の無い `漢字《…》` は、括弧として使った《》と見分けが付かない */
const KANA_READING = /^[\u3041-\u309F\u30A0-\u30FF\uFF65-\uFF9F \u3000]+$/;

/**
 * 1回の走査で全部の書き方を読む。順に置き換えると、前の置き換えの答えを次の規則がまた読む。
 * 捕獲は［サイトの傍点］［拡張機能の傍点］［拡張機能のルビ 2つ］［縦線ありのルビ 2つ］
 * ［# のルビ 2つ］［縦線なしのルビ 2つ］
 */
const ANY_NOTATION = new RegExp(
  [EMPHASIS_KAKUYOMU, EMPHASIS_INTERNAL, INTERNAL, SITE_BAR, SITE_HASH, SITE_BARE].map((one) => one.source).join("|"),
  "g"
);

/**
 * 投稿用のコピーの本文を、貼り先の書き方にする（設計書6.12.4）。
 *
 * `toSiteNotation` は拡張機能の書き方だけを直す。`.txt` の本文には投稿サイトの書き方が
 * 入っているので、こちらはそれも直す——カクヨムから取り込んだ `《《強調》》` を
 * アルファポリスへ貼ると、記号のまま公開される。
 *
 * **貼り先でそのまま通る書き方は、1字も変えない**（`｜漢字《かんじ》`・`漢字《かんじ》` は
 * どのサイトでも通る）。原稿は書き換えない。丸括弧のルビ `漢字(かんじ)` は、
 * ふつうの括弧と見分けが付かないので触らない。
 */
export function toPostingNotation(
  text: string,
  style: RubyStyle["id"] = "site",
  site: EmphasisSite = "kakuyomu"
): string {
  const same = style === "site";
  return text.replace(ANY_NOTATION, (whole: string, ...found: Array<string | undefined>) => {
    const [siteDots, dots, base, reading, barBase, barReading, hashBase, hashReading, bareBase, bareReading] = found;
    const emphasized = siteDots ?? dots;
    if (emphasized !== undefined) return emphasisIn(emphasized, style, site);
    if (base !== undefined) return rubyIn(base, reading ?? "", style);
    if (barBase !== undefined && barReading !== undefined) {
      if (ONLY_DOTS.test(barReading)) {
        return same && site === "narou" ? whole : emphasisIn(barBase, style, site);
      }
      if (same || !barReading) return whole;
      // 表の区切りの縦線（`| 港《みなと》`）は残し、その後ろだけを読み直す
      if (/^\s/.test(barBase)) return whole[0] + toPostingNotation(whole.slice(1), style, site);
      return rubyIn(barBase, barReading, style);
    }
    if (hashBase !== undefined && hashReading !== undefined) {
      if (style === "alphapolis-hash" || !hashReading) return whole;
      return ONLY_DOTS.test(hashReading) ? emphasisIn(hashBase, style, site) : rubyIn(hashBase, hashReading, style);
    }
    if (bareBase === undefined || bareReading === undefined) return whole;
    // 中黒だけなら、縦線があるときと同じ扱い（カクヨムでは `漢字《・・》` が傍点にならない）
    if (ONLY_DOTS.test(bareReading)) return same && site === "narou" ? whole : emphasisIn(bareBase, style, site);
    return same || !KANA_READING.test(bareReading) ? whole : rubyIn(bareBase, bareReading, style);
  });
}

/** 傍点があるか（投稿サイトの書き方も数える。コピーの断りのため） */
export function hasPostingEmphasis(text: string): boolean {
  const isDots = (one: RegExpMatchArray) => ONLY_DOTS.test(one[2]);
  return (
    [EMPHASIS_INTERNAL, EMPHASIS_KAKUYOMU, EMPHASIS_AS_RUBY].some((one) => text.search(one) >= 0) ||
    [SITE_HASH, SITE_BARE].some((one) => [...text.matchAll(one)].some(isDots))
  );
}

/** 拡張機能のルビか、縦線ありのサイトの記法。どちらに当たったかは1つ目の捕獲で見分ける */
const INTERNAL_OR_DOTS = new RegExp(`${INTERNAL.source}|${EMPHASIS_AS_RUBY.source}`, "g");
const INTERNAL_OR_BAR = new RegExp(`${INTERNAL.source}|${SITE_BAR.source}`, "g");

/**
 * 縦線ありのサイトの記法を置き換える。
 *
 * **拡張機能のルビは先に読み飛ばす。** `{剣|つるぎ}の名は《グラム》だ` の縦線をルビの始まりと
 * 読むと、`{剣{つるぎ}の名は|グラム}だ` になって原稿が崩れる。
 * 縦線のすぐ後ろが空白のもの（表の `| 港《みなと》`）も、ルビの始まりではない。
 */
function replaceBar(text: string, pattern: RegExp, to: (base: string, reading: string) => string): string {
  return text.replace(
    pattern,
    (whole: string, internal: string | undefined, _reading: string | undefined, base: string, reading: string) =>
      internal !== undefined || /^\s/.test(base) ? whole : to(base, reading)
  );
}

/**
 * 投稿サイトの記法を `{漢字|かんじ}` へ戻す。
 *
 * **すでに投稿した原稿を取り込むときに使う。** 縦線ありを先に処理する。
 * 先に縦線なしを当てると、`｜漢字《かんじ》` の縦線が置いてけぼりになる。
 */
export function fromSiteNotation(text: string): string {
  // **傍点を先に読む。** 中黒だけの読み仮名をルビとして取り込むと、
  // 傍点だったものが「・・」というルビになって残る
  const dotted = replaceBar(
    text.replace(EMPHASIS_KAKUYOMU, (_, base: string) => `{{${base}}}`),
    INTERNAL_OR_DOTS,
    (base) => `{{${base}}}`
  );
  const inner = (_: string, base: string, reading: string) =>
    ONLY_DOTS.test(reading) ? `{{${base}}}` : `{${base}|${reading}}`;
  return replaceBar(dotted, INTERNAL_OR_BAR, (base, reading) => `{${base}|${reading}}`)
    .replace(SITE_HASH, inner)
    .replace(SITE_BARE, inner);
}

/**
 * 投稿の印（`postingBodyHash.ts` の `v3:`）のための、1.37 までの寄せ方。**直さない。**
 *
 * 印は記録に残っているので、寄せ方を変えると、直していない話まで「投稿のあとに直した」になる。
 * 原稿を書き換える所では使わない（`fromSiteNotation` を使う）。
 */
export function siteNotationForPostingHash(text: string): string {
  return (
    text
      // **傍点を先に読む。** 中黒だけの読み仮名をルビとして取り込むと、
      // 傍点だったものが「・・」というルビになって残る
      .replace(EMPHASIS_KAKUYOMU, (_, base: string) => `{{${base}}}`)
      .replace(EMPHASIS_AS_RUBY, (_, base: string) => `{{${base}}}`)
      .replace(SITE_BAR, (_, base, reading) => `{${base}|${reading}}`)
      .replace(SITE_HASH, (_, base, reading) => `{${base}|${reading}}`)
      .replace(SITE_BARE, (_, base, reading) => `{${base}|${reading}}`)
  );
}

/**
 * 投稿サイトの記法が入っているか（取り込む価値があるか）。
 *
 * **`.txt` を `.md` にするとき、中に既にルビや傍点があれば直す**
 * （設計書6.12.4）。名前を変えただけでは、プレビューでもルビとして
 * 表示されず、「ルビを振る」の対象にもならない。
 */
export function countSiteNotation(text: string): {
  ruby: number;
  emphasis: number;
} {
  // 数えた分は消す（傍点をルビとして、縦線ありを縦線なしとして二重に数えない）。
  // 読み方は `fromSiteNotation` と同じ部品
  let emphasis = [...text.matchAll(EMPHASIS_KAKUYOMU)].length;
  const withoutEmphasis = replaceBar(text.replace(EMPHASIS_KAKUYOMU, ""), INTERNAL_OR_DOTS, () => {
    emphasis++;
    return "";
  });
  let ruby = 0;
  const add = (found: RegExpMatchArray) => void (ONLY_DOTS.test(found[2]) ? emphasis++ : ruby++);
  [...withoutEmphasis.matchAll(SITE_HASH)].forEach(add);
  const withoutBar = replaceBar(withoutEmphasis, INTERNAL_OR_BAR, () => {
    ruby++;
    return "";
  });
  [...withoutBar.matchAll(SITE_BARE)].forEach(add);
  return { ruby, emphasis };
}

/** プレビュー用のHTML。ルビ以外はそのまま返す（呼ぶ側で escape 済みを想定しない） */
export function rubyToHtml(text: string): string {
  return toSiteNotation(text, "html");
}

/**
 * ルビを取り除いて、本文だけにする。
 *
 * **投稿サイトは読み仮名を字数に数えない**ので、文字数の計測でも使う。
 */
export function stripRuby(text: string): string {
  // 傍点の印も落とす。**印は本文ではない**ので、字数に数えない
  return text.replace(EMPHASIS_INTERNAL, "$1").replace(INTERNAL, "$1");
}

/**
 * 傍点として正しい形か。理由が分かる文字列を返す（問題なければ null）。
 *
 * **読み仮名が無いぶん、ルビより条件はゆるい。** それでも記号は弾く
 * ——`}` が混ざると、そこで印が閉じてしまう。
 */
export function validateEmphasis(base: string): string | null {
  if (!base.trim()) return "傍点を付ける文字がありません。";
  if (spansLines(base)) return EMPHASIS_MULTILINE_NOTE;
  if (/[{}|｜《》#]/u.test(base)) {
    return "傍点に使えない記号（{ } | ｜ 《 》 #）が入っています。";
  }
  if (Array.from(base).length > 30) {
    return "傍点を付ける文字が長すぎます（30文字まで）。";
  }
  return null;
}

/**
 * 見つかった件数を、作者に読める言葉にする。
 *
 * **ルビと傍点で言い分ける。** 「12件のルビ」とだけ出ていると、
 * 傍点まで直されることに気づけない。
 */
export function describeSiteNotation(text: string): string {
  const { ruby, emphasis } = countSiteNotation(text);
  const parts: string[] = [];
  if (ruby > 0) parts.push(`ルビ${ruby}件`);
  if (emphasis > 0) parts.push(`傍点${emphasis}件`);
  return parts.length > 0 ? parts.join("と") : "投稿サイトの記法";
}

/**
 * 選ばれた文字が、行をまたいでいるか。
 *
 * **記法は行をまたげない。** `{漢字|かんじ}` も `{{強調}}` も、途中に改行が
 * 入ると記法として読めなくなる。
 */
function spansLines(text: string): boolean {
  return /[\r\n]/u.test(text);
}

/**
 * 行をまたいで選ばれたときの断り（0.51.4。0.47.7 の積み残し⑥）。
 *
 * **理由を取り違えて伝えていた。** これまでは改行も「使えない記号」の
 * 一組に混ぜて弾いていたので、複数行を選んだ作者に
 * 「ルビに使えない記号（{ } | ｜ 《 》 #）が入っています」と出ていた。
 * 選んだところにそんな記号は無いので、何を直せばよいのか分からない。
 */
export const RUBY_MULTILINE_NOTE =
  "行をまたいで選ばれています。ルビは1行の中にしか振れません" +
  "（記法が行をまたげないためです）。";

export const EMPHASIS_MULTILINE_NOTE =
  "行をまたいで選ばれています。傍点は1行の中にしか付けられません" +
  "（記法が行をまたげないためです）。";

/**
 * ルビとして正しい形か。理由が分かる文字列を返す（問題なければ null）。
 */
export function validateRuby(base: string, reading: string): string | null {
  if (!base.trim()) return "ルビを振る文字がありません。";
  if (!reading.trim()) return "読み仮名がありません。";
  if (spansLines(base) || spansLines(reading)) return RUBY_MULTILINE_NOTE;
  if (/[{}|｜《》#]/u.test(base) || /[{}|｜《》#]/u.test(reading)) {
    return "ルビに使えない記号（{ } | ｜ 《 》 #）が入っています。";
  }
  if (base.length > 30) return "ルビを振る文字が長すぎます（30文字まで）。";
  if (reading.length > 30) return "読み仮名が長すぎます（30文字まで）。";
  return null;
}
