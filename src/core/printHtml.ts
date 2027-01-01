import {
  escapeHtml,
  tokenizeLine,
  type NotationMode,
} from "./manuscriptRender";
import { stripMemoLines, type MemoMarkers } from "./sceneMemo";
import { hostKeyOs, keysInText, type KeyOs } from "./keyLabels";
import { kindLayoutCss, kindLineClass, kindLineCss, kindUsesScriptLayout } from "./kindLines";
import type { WorkKindKey } from "./workKind";
import { PRINT_PAGINATE_SCRIPT } from "./printPaginate";
import { tcyRuns } from "./tateChuYoko";
import { closingAfterRuby, DEFAULT_RUBY_LAYOUT, rubyElement, rubyLayoutCss, type RubyLayout } from "./rubyLayout";
import { dashRuns, MARK_FONT_GOTHIC, markFontFor, PRINT_DASH_CHARS } from "./markFont";
import {
  SCRIPT_GOTHIC_FONT_FAMILY,
  SCRIPT_LINE_CLASSES,
  SCRIPT_NAMED_CLASS,
  splitSerifu,
} from "./scriptLines";

/**
 * 印刷用に組版したHTMLを作る（PDF出力のもと）。
 *
 * ## なぜPDFを直接作らないのか
 *
 * **日本語の縦書き・ルビ・傍点・禁則を正しく組めるPDF生成ライブラリが、
 * 実質存在しない。** 自前で組めば、行頭の句読点が飛び出したり、ルビが
 * 親文字からずれたりしたまま、直す当てのない大工事になる。
 *
 * 一方、**ブラウザの組版エンジンはこれを全部やる**。縦書き
 * （`writing-mode: vertical-rl`）も、`<ruby>` も、圏点（`text-emphasis`）も、
 * 禁則処理も、日本語のために作り込まれている。そこで、
 *
 *   組版済みのHTMLを作る → ブラウザで開く → 作者が印刷（Ctrl+P）で
 *   「PDFに保存」を選ぶ
 *
 * という形にした。**組版の品質をブラウザに任せる**ぶん、こちらは
 * 「どう組むか」の指定だけを持てばよい。作者の手が1つ増えるが、
 * その代わりに文庫本らしい仕上がりが最初から出る。
 *
 * ## ここは vscode に触らない
 *
 * 組み立てだけを持つので単体テストできる。ファイルの書き出しと
 * ブラウザを開くところは `features/exportPdf.ts` が行う。
 *
 * ## 本文は「逃がしてから、記法を組む」
 *
 * 作者の本文に `<script>` や `&` が書かれていても、**必ず文字として
 * 印字される**ようにする。`ruby.ts` の `rubyToHtml` は記法の外側を
 * 素通しするため、ここでは使えない。代わりに、読む面（`manuscriptRender.ts`）
 * が持っている記法の切り分け（`tokenizeLine`）を借りて、平文・ルビ・傍点の
 * どれも `escapeHtml` を通してから組み立てる。**記法の定義を増やさない。**
 */

/** 紙の大きさと組み方の組み合わせ */
export type PrintPreset = "bunko-vertical" | "a5-vertical" | "a4-horizontal";

/**
 * 上下の余白（ヘッダー・フッター）に刷るもの（設計書6.33.5 の2）。
 *
 * 中身を入れるのは面に割るスクリプト（`printPaginate.ts` の `marginText`）。
 * ページ番号と「その面がどの話か」は面に割ってみないと決まらないため。
 */
export type MarginContent = "title" | "episode" | "author" | "page" | "none";

/** 選ぶ画面に並べる順と名前 */
export const MARGIN_CONTENTS: readonly {
  id: MarginContent;
  label: string;
  detail: string;
}[] = [
  { id: "title", label: "題名", detail: "作品の題を、どのページにも刷ります" },
  { id: "episode", label: "話の見出し", detail: "そのページが入っている話の見出し（「第3話　雨」など）" },
  { id: "author", label: "作者名", detail: "筆名を刷ります。公募では名前を出さない決まりのこともあります" },
  { id: "page", label: "ページ番号", detail: "扉を数えず、本文の1ページ目を1とします" },
  { id: "none", label: "なし", detail: "何も刷りません" },
];

/** ヘッダー（またはフッター）1本の、左・中央・右の3つの枠 */
export interface MarginRow {
  left: MarginContent;
  center: MarginContent;
  right: MarginContent;
}

/** 1つの面の上（ヘッダー）と下（フッター） */
export interface PageMargins {
  top: MarginRow;
  bottom: MarginRow;
}

/**
 * 上下の余白に刷るものの置き方（作者の裁定、2026-10-17）。
 *
 * **奇数ページと偶数ページで別々に、ヘッダー・フッターの左・中央・右へ置く。**
 * 奇数・偶数はページ番号で数える（扉は数えず、本文の1ページ目が1＝奇数）。
 * 左・右は紙の物理的な左右（縦書きの紙でも、頭と足は横書きで刷る）。
 */
export interface HeaderFooter {
  odd: PageMargins;
  even: PageMargins;
}

/** 枠の名前（左・中央・右）。選ぶ画面と案内帯で使う */
export const MARGIN_COLUMNS: readonly { id: keyof MarginRow; label: string }[] = [
  { id: "left", label: "左" },
  { id: "center", label: "中央" },
  { id: "right", label: "右" },
];

/** 上（ヘッダー）と下（フッター） */
export const MARGIN_ROWS: readonly { id: keyof PageMargins; label: string }[] = [
  { id: "top", label: "ヘッダー" },
  { id: "bottom", label: "フッター" },
];

/** 奇数・偶数 */
export const MARGIN_PARITIES: readonly { id: keyof HeaderFooter; label: string }[] = [
  { id: "odd", label: "奇数ページ" },
  { id: "even", label: "偶数ページ" },
];

export function marginContentLabel(id: MarginContent): string {
  return MARGIN_CONTENTS.find((item) => item.id === id)?.label ?? id;
}

/** 何も刷らない置き方。ここから必要な枠だけを埋める */
export function emptyHeaderFooter(): HeaderFooter {
  const row = (): MarginRow => ({ left: "none", center: "none", right: "none" });
  return {
    odd: { top: row(), bottom: row() },
    even: { top: row(), bottom: row() },
  };
}

/**
 * 枠ごとに中身を置き換えた、新しい置き方を返す（元は書き換えない。既定を
 * 共有している箱を、選ぶ画面や外部AIの依頼で壊さないため）。
 */
export function mapHeaderFooter(
  margins: HeaderFooter,
  replace: (content: MarginContent) => MarginContent
): HeaderFooter {
  const row = (source: MarginRow): MarginRow => ({
    left: replace(source.left),
    center: replace(source.center),
    right: replace(source.right),
  });
  return {
    odd: { top: row(margins.odd.top), bottom: row(margins.odd.bottom) },
    even: { top: row(margins.even.top), bottom: row(margins.even.bottom) },
  };
}

/** 置き方のどこかに、その中身があるか（作者名を訊くかどうかを決める） */
export function headerFooterUses(margins: HeaderFooter, content: MarginContent): boolean {
  return MARGIN_PARITIES.some((parity) =>
    MARGIN_ROWS.some((row) =>
      MARGIN_COLUMNS.some((column) => margins[parity.id][row.id][column.id] === content)
    )
  );
}

/**
 * 置き方を1行の文にする（選ぶ画面の既定の説明・案内帯・外部AIの知らせで共用）。
 *
 * 「奇数ページ：ヘッダー中央に話の見出し・ヘッダー右にページ番号／偶数ページ：…」。
 * **奇数と偶数が同じなら1つにまとめる**（公募の既定のように左右を分けない紙で、
 * 同じ文を2回読ませない）。何も刷らないときは「なし」。
 */
export function describeHeaderFooter(margins: HeaderFooter): string {
  const side = (page: PageMargins): string => {
    const parts: string[] = [];
    for (const row of MARGIN_ROWS) {
      for (const column of MARGIN_COLUMNS) {
        const content = page[row.id][column.id];
        if (content === "none") continue;
        parts.push(`${row.label}${column.label}に${marginContentLabel(content)}`);
      }
    }
    return parts.length > 0 ? parts.join("・") : "なし";
  };
  const odd = side(margins.odd);
  const even = side(margins.even);
  if (odd === even) return `奇数・偶数ページとも：${odd}`;
  return `奇数ページ：${odd}／偶数ページ：${even}`;
}

/**
 * 読む紙（文庫・A5・A4）の既定（作者の裁定、2026-10-17）。
 * 奇数ページはページ番号をヘッダーの右、偶数ページはヘッダーの左。章（話）の題は
 * ヘッダーの中央（奇数・偶数とも）。それ以外は刷らない。
 */
function readingHeaderFooter(): HeaderFooter {
  const margins = emptyHeaderFooter();
  margins.odd.top = { left: "none", center: "episode", right: "page" };
  margins.even.top = { left: "page", center: "episode", right: "none" };
  return margins;
}

export interface PrintPresetInfo {
  id: PrintPreset;
  /** 選ぶ画面に出す名前 */
  label: string;
  /** どういうときに選ぶか、1行で */
  detail: string;
  /** `@page` の `size`（幅 高さ） */
  size: string;
  /** 縦書きか */
  vertical: boolean;
  /**
   * 本文の大きさ。
   *
   * **紙が小さいほど小さくする。** 文庫（105mm）でA4と同じ大きさの字を
   * 組むと、1行に10字ほどしか入らず、行替えだらけの紙になる。
   */
  fontSize: string;
  /**
   * 上下の余白に刷るものの既定（作者が選ばなかったとき）。
   *
   * 3つの紙とも同じ（作者の裁定、2026-10-17。`readingHeaderFooter`）：
   * ページ番号は奇数ページのヘッダー右・偶数ページのヘッダー左、話の見出しは
   * ヘッダーの中央。
   */
  headerFooter: HeaderFooter;
}

/**
 * 選べる版。**紙の名前で並べる。**
 *
 * 「105mm × 148mm」だけでは、それが何なのか作者には分からない。
 * 逆に寸法を書かないと、印刷の設定と突き合わせられない。両方を出す。
 */
export const PRINT_PRESETS: readonly PrintPresetInfo[] = [
  {
    id: "bunko-vertical",
    label: "文庫サイズ・縦書き",
    detail: "105mm × 148mm（A6）。市販の文庫本に近い形です",
    size: "105mm 148mm",
    vertical: true,
    fontSize: "9pt",
    headerFooter: readingHeaderFooter(),
  },
  {
    id: "a5-vertical",
    label: "A5・縦書き",
    detail: "148mm × 210mm。同人誌でよく使われる大きさです",
    size: "148mm 210mm",
    vertical: true,
    fontSize: "10pt",
    headerFooter: readingHeaderFooter(),
  },
  {
    id: "a4-horizontal",
    label: "A4・横書き",
    detail: "210mm × 297mm。ご自宅のプリンターで印刷して読み返すのに向きます",
    size: "210mm 297mm",
    vertical: false,
    fontSize: "10.5pt",
    headerFooter: readingHeaderFooter(),
  },
];

export function printPreset(id: PrintPreset): PrintPresetInfo {
  const found = PRINT_PRESETS.find((preset) => preset.id === id);
  if (!found) throw new Error(`知らない印刷の種類です: ${id}`);
  return found;
}

export interface PrintEpisode {
  /** 話の見出し。「第1話　夜の駅」など。空なら見出しを出さない */
  heading: string;
  /** 本文。ルビ・傍点の記法はそのまま渡す（ここで組む） */
  body: string;
  /**
   * その話の記法（`core/manuscriptRender.ts` の `notationModeFor`）。
   *
   * **話ごとに持たせる。** 1つの作品に `.md` と `.txt` が混ざることがあり
   * （投稿サイトからDLした話と、こちらで書き足した話）、作品でひとまとめに
   * すると片方の記法が生のまま紙に出る。**省略できないようにしてある**
   * ——新しく呼ぶ人に、どちらなのかを必ず決めさせるため。
   */
  notation: NotationMode;
}

export interface PrintHtmlInput {
  workTitle: string;
  episodes: readonly PrintEpisode[];
  preset: PrintPreset;
  /**
   * 作品の種類（設計書6.109。台本は 6.70 から）。**小説以外で組み方が変わる**
   * （台本の柱・ト書き・台詞、漫画の原作のページ・コマ、エッセイの見出し、
   * 歌詞の節の札）。
   *
   * 省略・小説なら、これまでどおりの組み方になる（1バイトも変わらない）。
   */
  kind?: WorkKindKey;
  /** その作品のメモの印（設計書6.40.8）。省くと既定（`//` と `／／`） */
  memoMarkers?: MemoMarkers;
  /**
   * 上下の余白に刷るもの（設計書6.33.5 の2）。省略なら紙の既定
   * （`PrintPresetInfo.headerFooter`）。
   */
  headerFooter?: HeaderFooter;
  /**
   * 作者名。上下のどちらかに「作者名」を選んだときだけ刷られる。
   * 省略・空なら、そこは何も刷らない。
   */
  author?: string;
  /** ルビの組み方（設計書6.33.7）。省略なら既定（肩付き）。`buildEpub` にも同じものを渡す */
  rubyLayout?: RubyLayout;
}

/**
 * 印刷用のHTMLを1枚に組む。
 *
 * **外のものを一切読み込まない。** 書き出したファイルを別のPCへ写しても、
 * ネットに繋がっていなくても、同じ組み上がりで開ける。
 */
export function buildPrintHtml(input: PrintHtmlInput): string {
  const preset = printPreset(input.preset);
  // 題が空の作品はふつう無いが、`<title>` が空だとタブが場所の文字列になる
  const title = escapeHtml(input.workTitle.trim() || "無題");
  const margins = input.headerFooter ?? preset.headerFooter;
  const author = escapeHtml((input.author ?? "").trim());
  const rubyLayout = input.rubyLayout ?? DEFAULT_RUBY_LAYOUT;

  return [
    "<!DOCTYPE html>",
    '<html lang="ja">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${title}</title>`,
    "<style>",
    buildStyle(preset, input.kind, rubyLayout),
    "</style>",
    "</head>",
    // 縦書きかどうかは、面に割るスクリプトが「どちらへはみ出したか」を
    // 測るのに使う（縦書きは左へ、横書きは下へはみ出す）
    // 上下の余白に何を刷るかと、その材料（題名・作者名）もスクリプトへ渡す。
    // 中身を入れるのはスクリプト（ページ番号と話は面に割るまで決まらない）
    `<body data-vertical="${preset.vertical ? "1" : "0"}" ${marginsAttribute(margins)} data-title="${title}" data-author="${author}">`,
    buildGuide(preset, margins),
    // 紙1枚ずつの面は、ここへスクリプトが並べる（設計書6.33.5 の1）
    '<div id="print-pages"></div>',
    // 流し込みの本文。面に割るもとであり、スクリプトが動かなかったときの
    // 紙でもある（そのときは以前と同じ刷り上がりになる）
    '<div class="sheet" id="print-source">',
    // 1ページ目は題だけの扉。ここで改ページして本文へ移る
    // 題の数字も縦中横にする（`<title>` と data-title は文字のまま）
    `<section class="cover"><h1 class="cover-title">${renderPlain(
      input.workTitle.trim() || "無題",
      preset.vertical
    )}</h1></section>`,
    ...input.episodes.map((episode) =>
      renderEpisode(episode, input.kind, preset.vertical, input.memoMarkers, rubyLayout)
    ),
    "</div>",
    // 本文のあとに置く。先に置くと、割る相手がまだ読み込まれていない
    "<script>",
    PRINT_PAGINATE_SCRIPT,
    "</script>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/**
 * 画面の上に出す、印刷のしかたの案内（紙には刷らない）。
 *
 * **ブラウザの「ヘッダーとフッター」を外させる。** 入れたままだと、
 * 日付とファイルの場所（`file:///C:/Users/…`）が紙の端に刷られる。
 * 作者の「不安になる」の一因がここにある（設計書6.33.5 の2）。
 *
 * 紙の大きさを書くのは、印刷の画面の「用紙サイズ」と突き合わせられるように
 * するため（Firefox は `@page` の大きさを見ないので、手で合わせることになる）。
 */
function buildGuide(preset: PrintPresetInfo, margins: HeaderFooter): string {
  const [width, height] = paperSize(preset);
  return buildPrintGuide(`${escapeHtml(preset.label)}（${width} × ${height}）`, margins);
}

/**
 * 案内帯の本体。`paper` は紙の説明（**逃がし済みの**HTML）。
 * 公募の納品用の組版（`printGridHtml.ts`）も同じ帯を出す。
 */
export function buildPrintGuide(paper: string, margins: HeaderFooter, os: KeyOs = hostKeyOs()): string {
  return [
    '<div class="print-guide">',
    `<p class="print-guide-lead">この画面の白い面が、そのまま紙1枚ずつになります（<span id="print-page-count">面に分けています…</span>）。` +
      `紙：${paper}。` +
      `上下の余白：${escapeHtml(describeHeaderFooter(margins))}</p>`,
    keysInText("<p>Ctrl+P で印刷の画面を開き、送信先を「PDF に保存」にしてください。", os) +
      "「詳細設定」の「ヘッダーとフッター」のチェックを外してください（入れたままだと、日付とファイルの場所が紙の端に印刷されます）。" +
      "用紙サイズ・余白・倍率は「既定」のままにしてください。" +
      "印刷の画面の並びや名前は、ブラウザの種類やバージョンによって少し違うことがあります。</p>",
    PRINT_DIALOG_FIGURE,
    "</div>",
  ].join("\n");
}

/**
 * 案内帯の中に描く、印刷の画面（Chrome・Edge）の図。触る所に番号と色の印を付ける。
 *
 * 文だけの案内では「メニューが独特でわかりにくい」（作者の声、2026-10-17）。
 * 名前を読んで探すより、画面のどのあたりかを先に見せたほうが迷わない。
 *
 * - **HTML と CSS の箱で描く。** 画像を読み込むと、書き出したファイルを別の
 *   PC へ写したときに図が欠ける。インラインの SVG は名前空間の URL を書きたく
 *   なり、「外のものを読み込まない」の見張り（`http://` を含まない）とぶつかる
 * - 右の設定の列は Chrome の並び（送信先 → ページ → … → 詳細設定を開くと
 *   オプション）。Edge は名前が違う所があるので、手順の側に書き添える
 * - **既定で開いておく。** わかりにくいと言われた作者に、まず閉じた札を探させない。
 *   開いている間は帯を上に貼り付けない（`:has` の規則）ので、面を読み進めると
 *   図は上へ流れて消え、面を覆わない
 * - 定義はここ1か所。読む紙と公募の納品用（`printGridHtml.ts`）の両方が
 *   `buildPrintGuide` を通して同じ図を出す
 */
export const PRINT_DIALOG_FIGURE = [
  '<details class="print-figure" open>',
  "<summary>印刷の画面のどこを触るか（図。押すと開け閉めできます）</summary>",
  '<div class="pf-body">',
  '<div class="pf-dialog">',
  // 左：紙の見本が並ぶ所（触らない）
  '<div class="pf-preview"><div class="pf-sheet"></div><div class="pf-sheet"></div></div>',
  // 右：設定の列
  '<div class="pf-panel">',
  '<div class="pf-title">印刷</div>',
  '<div class="pf-row pf-hit"><span class="pf-mark">①</span><span class="pf-label">送信先</span><span class="pf-field">PDF に保存 ▼</span></div>',
  '<div class="pf-row"><span class="pf-label">ページ</span><span class="pf-field">すべて ▼</span></div>',
  '<div class="pf-row"><span class="pf-label">レイアウト</span><span class="pf-field">縦 ▼</span></div>',
  '<div class="pf-row pf-hit"><span class="pf-mark">②</span><span class="pf-label">詳細設定 ▼</span></div>',
  '<div class="pf-more">',
  '<div class="pf-row pf-keep"><span class="pf-label">用紙サイズ</span><span class="pf-field">既定のまま</span></div>',
  '<div class="pf-row pf-keep"><span class="pf-label">余白</span><span class="pf-field">既定のまま</span></div>',
  '<div class="pf-row pf-keep"><span class="pf-label">倍率</span><span class="pf-field">既定のまま</span></div>',
  '<div class="pf-row"><span class="pf-label">オプション</span></div>',
  '<div class="pf-row pf-hit"><span class="pf-mark">③</span><span class="pf-check">☐</span> ヘッダーとフッター</div>',
  '<div class="pf-row"><span class="pf-check">☐</span> 背景のグラフィック</div>',
  "</div>",
  '<div class="pf-buttons"><span class="pf-button pf-save pf-hit"><span class="pf-mark">④</span>保存</span><span class="pf-button">キャンセル</span></div>',
  "</div>",
  "</div>",
  // 図の横（狭い窓では下）に、番号の順の手順
  '<ol class="pf-steps">',
  "<li><span class=\"pf-mark\">①</span>「送信先」で「PDF に保存」を選ぶ<small>Edge では「プリンター」で「PDF として保存」</small></li>",
  "<li><span class=\"pf-mark\">②</span>「詳細設定」を押して開く<small>Edge では「その他の設定」</small></li>",
  "<li><span class=\"pf-mark\">③</span>「ヘッダーとフッター」のチェックを外す<small>入れたままだと、日付とファイルの場所が紙の端に印刷されます</small></li>",
  "<li><span class=\"pf-mark\">④</span>「保存」を押して、保存先を選ぶ</li>",
  '<li class="pf-dont">灰色の「用紙サイズ」「余白」「倍率」は既定のまま（触りません）</li>',
  "</ol>",
  "</div>",
  "</details>",
].join("\n");

/**
 * 印刷の画面の図の見た目（`pageSheetCss` の `@media screen` の中に入る。紙には
 * 帯ごと刷らない）。触る所は橙の枠と番号、触らない所は灰色。
 */
const PRINT_FIGURE_CSS = [
  // 図を開いている間は帯を上に貼り付けない（面を覆わないように）。
  // `:has` を知らないブラウザでは貼り付いたままになるだけで、図は閉じられる
  ".print-guide:has(.print-figure[open]) { position: static; }",
  ".print-figure { margin-top: 6px; }",
  ".print-figure > summary { cursor: pointer; font-weight: bold; color: #7a4a00; }",
  ".pf-body { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 10px 24px; margin: 8px 0 4px; }",
  ".pf-dialog { display: flex; flex: 0 1 440px; max-width: 100%; border: 1px solid #999; border-radius: 6px; background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.2); font-size: 12px; line-height: 1.4; overflow: hidden; }",
  ".pf-preview { flex: 1 1 120px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 12px; background: #e6e6e6; }",
  ".pf-sheet { width: 48px; height: 68px; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3); }",
  ".pf-panel { flex: 0 0 250px; padding: 8px 10px; }",
  ".pf-title { font-size: 14px; font-weight: bold; margin-bottom: 4px; }",
  ".pf-row { display: flex; align-items: center; gap: 6px; min-height: 22px; margin: 1px 0; padding: 0 4px; border: 2px solid transparent; border-radius: 4px; }",
  ".pf-label { min-width: 5em; }",
  ".pf-field { flex: 1; padding: 0 4px; border: 1px solid #bbb; border-radius: 3px; background: #fafafa; }",
  ".pf-more { margin-left: 10px; padding-left: 6px; border-left: 2px solid #ddd; }",
  ".pf-keep { color: #999; }",
  ".pf-keep .pf-field { border-style: dashed; }",
  ".pf-hit { border-color: #e8590c; background: #fff0e0; }",
  ".pf-mark { color: #e8590c; font-weight: bold; font-size: 15px; line-height: 1; }",
  ".pf-check { font-size: 15px; line-height: 1; }",
  ".pf-buttons { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }",
  ".pf-button { display: inline-flex; align-items: center; gap: 4px; padding: 1px 10px; border: 2px solid #bbb; border-radius: 4px; }",
  ".pf-button.pf-save { background: #1a73e8; color: #fff; }",
  ".pf-button.pf-save.pf-hit { border-color: #e8590c; }",
  ".pf-button.pf-save .pf-mark { color: #fff; }",
  ".pf-steps { flex: 1 1 260px; margin: 0; padding: 0; list-style: none; }",
  ".pf-steps li { margin: 0 0 6px; }",
  ".pf-steps .pf-mark { margin-right: 4px; }",
  ".pf-steps small { display: block; color: #666; margin-left: 1.5em; }",
  ".pf-steps .pf-dont { color: #777; }",
];

/**
 * 上下の余白の置き方を、面に割るスクリプトへ渡す属性（`data-margins`）。
 *
 * **JSON を逃がして1つの属性に入れる。** 枠が12あり、属性を12並べると読み書きの
 * どちらかで1つ取り違えても気づきにくい。`getAttribute` が実体参照を戻すので、
 * スクリプトはそのまま `JSON.parse` で読める。公募の納品用（`printGridHtml.ts`）も同じ。
 */
export function marginsAttribute(margins: HeaderFooter): string {
  return `data-margins="${escapeHtml(JSON.stringify(margins))}"`;
}

/** `@page` の `size`（幅 高さ）を、幅と高さに分ける */
function paperSize(preset: PrintPresetInfo): [string, string] {
  const [width = "", height = ""] = preset.size.split(/\s+/);
  return [width, height];
}

/**
 * 面の余白（紙の端から本文までの空き）。
 *
 * **以前の `@page` の余白と同じ値にしてある。** 面に割れなかったときの紙
 * （`@page` の余白で組む）と、面に割れたときの紙で、本文の載る範囲が
 * 変わらないようにするため。
 */
const PAGE_MARGIN = "15mm";

/** 紙の書体。明朝を先に置く（公募の納品用の組版も同じ） */
export const PRINT_FONT_FAMILY =
  '"Yu Mincho", "游明朝", "Hiragino Mincho ProN", "MS Mincho", serif';

/** 紙のゴシック（台本のト書きと柱）。定義は `scriptLines.ts`（原稿エディターと同じ） */
export const PRINT_GOTHIC_FONT_FAMILY = SCRIPT_GOTHIC_FONT_FAMILY;

/**
 * ダッシュの印に当てる明朝（設計書6.33.6）。紙の明朝の先頭は游明朝で、
 * ダッシュが繋がらない。原稿エディターと同じ判定（`markFontFor`）で倒し先を引く
 * ——写しの列を持たない。公募の納品用の組版も同じものを使う
 */
export const PRINT_DASH_FONT_FAMILY = markFontFor(PRINT_FONT_FAMILY);

/**
 * ゴシックの行（台本のト書きと柱・漫画の原作のページとコマ）のダッシュに当てる列。
 * 紙のゴシックの先頭は游ゴシック Medium で、これもダッシュが繋がらない
 * （`markFontFor` の一覧は「Yu Gothic」の綴りだけを見るので、ここは名指しで引く）
 */
export const PRINT_DASH_GOTHIC_FONT_FAMILY = MARK_FONT_GOTHIC;

/** 紙で印に包むダッシュの字（定義と理由は `markFont.ts`）。公募の納品用の組版も同じ */
export { PRINT_DASH_CHARS };

/** 1話ぶん。**話ごとに改ページする**（本の体裁に合わせる） */
function renderEpisode(
  episode: PrintEpisode,
  kind: WorkKindKey | undefined,
  vertical: boolean,
  memoMarkers: MemoMarkers | undefined,
  rubyLayout: RubyLayout
): string {
  // 見出しの「第1話」の数字も、縦書きなら立てる（公募の升目と揃える）。
  // 面の頭と足に刷る話の見出しは、スクリプトが textContent で拾うので札は混ざらない
  const heading = renderPlain(episode.heading.trim(), vertical);
  return [
    '<section class="episode">',
    ...(heading ? [`<h2 class="episode-heading">${heading}</h2>`] : []),
    ...renderBody(episode.body, episode.notation, kind, vertical, memoMarkers, rubyLayout),
    "</section>",
  ].join("\n");
}

/**
 * 本文を段落へ割る。
 *
 * **1行が1段落**である。小説の本文は行の途中で折り返さないので、
 * 改行はそのまま段落の切れ目になる。
 *
 * **空行は、段落と段落のあいだの空きにする。** 日本語の小説では段落の
 * あいだを空けないので（字下げで見分ける）、空行を捨ててしまうと
 * 場面の切り替わりが消える。空行のあとの段落にだけ空きを付ける。
 *
 * **小説以外の種類では、行の種別を印として付ける**（設計書6.70・6.109）。
 * 判定も組み方も `core/kindLines.ts` が持っており、原稿エディタと
 * 同じものが当たる——画面で見た形のまま紙になる。
 */
function renderBody(
  body: string,
  notation: NotationMode,
  kind: WorkKindKey | undefined,
  vertical: boolean,
  memoMarkers: MemoMarkers | undefined,
  rubyLayout: RubyLayout
): string[] {
  const paragraphs: string[] = [];
  let afterBlank = false;

  // **シーンメモは紙に出さない**（設計書6.40.2）。作者の付箋であって
  // 読者へ渡す文章ではない。**行ごと落とす**——空行にすると、そこで
  // 段落の空きが入って場面が切れたように読める
  for (const line of stripMemoLines(body, memoMarkers).replace(/\r\n?/g, "\n").split("\n")) {
    if (line.trim() === "") {
      afterBlank = true;
      continue;
    }
    const names: string[] = [];
    // 先頭の空きは、扉との境目で既に付いている
    if (afterBlank && paragraphs.length > 0) names.push("gap");
    const lineClass = kindLineClass(kind, line);
    if (lineClass) names.push(lineClass);
    // 台本と漫画の原作の台詞は、人物名を決まった幅の欄に入れて「「」の高さをそろえる
    // （作者の裁定、2026-10-17。公募の納品用と同じ幅 `SCRIPT_ROLE_WIDTH`。長い名前は欄の
    // 中で折り返す。組み方は `SCRIPT_LAYOUT_CSS` の `.script-named`）。台詞の印が付いた
    // 行だけを分ける——漫画のコマの行（`□コマ1「看板」`）は「「」を含んでも台詞ではない
    const serifu =
      lineClass === SCRIPT_LINE_CLASSES.serifu && kindUsesScriptLayout(kind)
        ? splitSerifu(line)
        : undefined;
    if (serifu) names.push(SCRIPT_NAMED_CLASS);
    const attr = names.length > 0 ? ` class="${names.join(" ")}"` : "";
    const inner = serifu
      ? `<span class="script-role">${renderInline(serifu.role, notation, vertical, rubyLayout)}</span>${renderInline(serifu.speech, notation, vertical, rubyLayout)}`
      : renderInline(line, notation, vertical, rubyLayout);
    paragraphs.push(`<p${attr}>${inner}</p>`);
    afterBlank = false;
  }
  return paragraphs;
}

/**
 * 1行を、ルビ・傍点・平文へ組む。
 *
 * **どの経路も `escapeHtml` を通る。** ここを1つでも抜かすと、本文に
 * 書いた記号がタグとして読まれる。
 */
function renderInline(
  line: string,
  notation: NotationMode,
  vertical: boolean,
  rubyLayout: RubyLayout
): string {
  return tokenizeLine(line, notation)
    .map((token, index, tokens) => {
      // **ルビには縦中横を当てない**（親文字も読みも）。読みを割ると
      // `<rt>` の中に札が混ざり、ルビの組み方が崩れる
      if (token.kind === "ruby") {
        const next = tokens[index + 1];
        return rubyElement(
          token.base,
          token.reading,
          rubyLayout,
          escapeHtml,
          next?.kind === "plain" ? next.text : ""
        );
      }
      if (token.kind === "emphasis") {
        // 縦中横の区間だけ札を分ける（`emphasis tcy`）。1本の span の中に
        // 入れ子にすると、面に割るスクリプトが傍点を1字ずつにほどくときに
        // 縦中横が消える
        return segmentsForTcy(token.text, vertical)
          .map((segment) =>
            segment.tcy
              ? `<span class="emphasis tcy">${escapeHtml(segment.text)}</span>`
              : `<span class="emphasis">${escapeHtml(segment.text)}</span>`
          )
          .join("");
      }
      const prev = tokens[index - 1];
      if (prev?.kind !== "ruby") return renderPlain(token.text, vertical);
      const closing = closingAfterRuby(prev, token.text, rubyLayout, escapeHtml);
      return closing.html + renderPlain(closing.rest, vertical);
    })
    .join("");
}

/**
 * 記法を含まない文字列を、縦中横つきで逃がす（見出し・扉の題にも使う）。
 * 横書きの紙では、ただ逃がすだけ。
 */
function renderPlain(text: string, vertical: boolean): string {
  return segmentsForTcy(text, vertical)
    .map((segment) =>
      segment.tcy
        ? `<span class="tcy">${escapeHtml(segment.text)}</span>`
        : renderDashes(segment.text)
    )
    .join("");
}

/**
 * 続いたダッシュを印（`span.dash`）で包んで逃がす（設計書6.33.6）。
 *
 * 紙の書体（游明朝が先頭）のダッシュは字送りより線が短く、「――」が割れて
 * 見える（作者の実機の報告、2026-10-19）。印にだけ繋がる明朝を当てる
 * （`buildStyle` の `.dash`）。**続きは1つの span にまとめる**（`dashRuns`）。
 *
 * 面に割るスクリプトは、この印を1字ずつの部品にほどいて数える
 * （`printPaginate.ts` の `atomsOf`）。包んでも面の切れ目は変わらない。
 */
export function renderDashes(text: string): string {
  let html = "";
  let at = 0;
  for (const run of dashRuns(text, PRINT_DASH_CHARS)) {
    html += escapeHtml(text.slice(at, run.start));
    html += `<span class="dash">${escapeHtml(text.slice(run.start, run.end))}</span>`;
    at = run.end;
  }
  return html + escapeHtml(text.slice(at));
}

/**
 * 縦中横の区間で切る（作者の裁定、2026-10-09。規則は `tateChuYoko.ts` の
 * `tcyRuns`——原稿エディター・公募の升目・EPUB と同じ）。
 *
 * **逃がす前の生の字で切ってから、区間ごとに逃がす。** EPUB は逃がしたあとの
 * 文字列に正規表現を当てるので、`&#8230;` のような実体参照の中の数字を
 * 除けている。こちらは順番を逆にしたので、実体参照の中を割ることがそもそも
 * 起きない（`&` は半角なので、隣の数字は規則どおり寝たまま）。
 */
function segmentsForTcy(
  text: string,
  vertical: boolean
): Array<{ text: string; tcy: boolean }> {
  if (!vertical) return text ? [{ text, tcy: false }] : [];
  const segments: Array<{ text: string; tcy: boolean }> = [];
  let at = 0;
  for (const run of tcyRuns(text)) {
    if (run.start > at) segments.push({ text: text.slice(at, run.start), tcy: false });
    segments.push({ text: text.slice(run.start, run.end), tcy: true });
    at = run.end;
  }
  if (at < text.length) segments.push({ text: text.slice(at), tcy: false });
  return segments;
}

/**
 * 組み方の指定。
 *
 * **`break-before` と `page-break-before` を両方書く。** 新しい書き方
 * （`break-*`）だけを見るブラウザと、古い書き方だけを見るブラウザが
 * どちらも現役である。取り違えると、話の境目で改ページされない。
 */
function buildStyle(
  preset: PrintPresetInfo,
  kind: WorkKindKey | undefined,
  rubyLayout: RubyLayout
): string {
  /*
    **縦に組むのは本文だけ。** 以前は html・body ごと縦書きにしていたが、
    それでは紙1枚ずつの面が右から左へ横に並び、画面を横へ送らないと
    次の面が見えない。面は上から下へ積み、面の中と流し込みの本文だけを
    縦に組む。頭と足（ヘッダー・フッター）は横書きのまま
  */
  const vertical = preset.vertical
    ? [
        "#print-source { writing-mode: vertical-rl; }",
        ".page-body { writing-mode: vertical-rl; }",
        ".page-head, .page-foot { writing-mode: horizontal-tb; }",
        // 半角数字1〜2字の縦中横（作者の裁定、2026-10-09）。公募の升目と同じ指定
        ".tcy { text-combine-upright: all; -webkit-text-combine: horizontal; }",
      ]
    : [];
  const [width, height] = paperSize(preset);
  const margin = PAGE_MARGIN;
  /*
    種類ごとの組み方（設計書6.70・6.109）。**値は原稿エディタと同じものを
    埋め込む**——`core/kindLines.ts` の1か所にあり、こちらへ写しは置かない。
    小説の紙は、これまでと1バイトも変わらない
  */
  const kindCss = kindLineCss(kind);
  // 台本と漫画の原作だけ、人物名の欄と書体（台詞は明朝・ト書きと柱、漫画のページと
  // コマはゴシック）を足す（作者の裁定、2026-10-17。原稿エディターと同じ `kindLayoutCss`）
  const layoutCss = kindLayoutCss(kind);
  const script = [
    ...(kindCss ? [kindCss] : []),
    ...(layoutCss
      ? [
          layoutCss,
          // ゴシックの行の中のダッシュは、ゴシックの繋がる列へ（明朝の印のままだと
          // そこだけ字面が変わる）。行の書体の指定より後ろに置いて勝たせる
          `.script-hashira .dash, .script-togaki .dash, .manga-page .dash, .manga-panel .dash { font-family: ${PRINT_DASH_GOTHIC_FONT_FAMILY}; }`,
        ]
      : []),
  ];

  return [
    // 面に割れたら、スクリプトが余白を0にする（面の中に余白を持つため）。
    // ここに書いた余白は、割れなかったときの流し込みの紙のためのもの
    `@page { size: ${preset.size}; margin: ${margin}; }`,
    "html, body { margin: 0; padding: 0; }",
    "body {",
    // 明朝を先に置く。ゴシックで組んだ小説は、紙にすると読み疲れる
    `  font-family: ${PRINT_FONT_FAMILY};`,
    `  font-size: ${preset.fontSize};`,
    // ルビが親文字にぶつからない程度に空ける
    "  line-height: 1.8;",
    // 面の中の折り返しはブラウザ任せなので、厳しい禁則（小さい仮名・長音を
    // 行頭に置かない）を指定する。面の切れ目は `printPaginate.ts` が
    // `kinsoku.ts` の厳しい側で割る（作者の裁定、2026-10-09）
    "  line-break: strict;",
    "  color: #000;",
    "  background: #fff;",
    "}",
    ...vertical,
    "h1, h2, p { margin: 0; padding: 0; font-weight: normal; }",
    // 扉。`text-align` は行の向きに沿って効くので、縦書きなら上下の中央、
    // 横書きなら左右の中央へ題が寄る（1つの指定で両方に効く）
    // **改ページの指定は流し込みの本文にだけ当てる。** 面の中へ写した札に
    // 付いていると、面の途中で紙が切れて白紙が挟まる
    "#print-source .cover { break-after: page; page-break-after: always; }",
    ".cover, .page-cover .page-body { text-align: center; }",
    // もう一方の向きは、余白で真ん中へ寄せる。**割合で書く。**
    // 割合の余白は紙の「行の長さ」を基準に決まるので、文庫でもA4でも
    // だいたい同じ位置に落ちる（`em` で書くと紙ごとにずれる）
    ".cover-title { font-size: 2em; letter-spacing: 0.25em; margin-block-start: 25%; }",
    "#print-source .episode { break-before: page; page-break-before: always; }",
    ".episode-heading { font-size: 1.3em; letter-spacing: 0.1em; margin-block-end: 2.5em; }",
    // 段落のあいだは空けない。字下げ（全角空白）で見分けるのが日本語の組み方
    "p { margin: 0; }",
    "p.gap { margin-block-start: 1.5em; }",
    // ダッシュの印だけ、繋がる明朝へ（設計書6.33.6）。**字送りを広げない**——
    // 見出しと扉の題は letter-spacing を持っており、印の中で効くと線が割れる
    `.dash { font-family: ${PRINT_DASH_FONT_FAMILY}; letter-spacing: 0; line-height: 0; }`,
    ...script,
    ...rubyLayoutCss(rubyLayout),
    "rt { font-size: 0.5em; letter-spacing: 0; }",
    // 傍点は圏点（ゴマ点）で出す。位置の指定は既定のまま
    // （縦書きなら右、横書きなら上へ、ブラウザが振り分ける）
    ".emphasis { text-emphasis: filled sesame; -webkit-text-emphasis: filled sesame; }",
    ...pageSheetCss(width, height, margin),
  ].join("\n");
}

/**
 * 紙1枚ずつの面と、画面・印刷の見せ方の指定（設計書6.33.5 の1）。
 * 公募の納品用の組版（`printGridHtml.ts`）も同じものを使う。
 *
 * 面は**紙と同じ寸法の箱**で、余白の内側に本文の箱を置く。印刷のときは
 * `@page` の余白が0になり、箱1つが紙1枚に刷られる。箱の外へははみ出させない
 * （はみ出したら次の面へ送ってある）。
 */
export function pageSheetCss(
  width: string,
  height: string,
  margin: string
): string[] {
  return [
    `.page { position: relative; box-sizing: border-box; width: ${width}; height: ${height}; overflow: hidden; background: #fff; break-after: page; page-break-after: always; }`,
    ".page:last-child { break-after: auto; page-break-after: auto; }",
    `.page-body { position: absolute; top: ${margin}; right: ${margin}; bottom: ${margin}; left: ${margin}; overflow: hidden; }`,
    // 頭と足（ヘッダー・フッター）は上下の余白の中ほどに置く。
    // 中は左・中央・右の3つの枠（作者の裁定、2026-10-17）。**格子で
    // 「1fr auto 1fr」に割る**——flex の両端寄せだと、左右の字の長さが違うとき
    // 中央の枠が紙の真ん中からずれる。左右の枠は同じ幅を分け合い、中央は字の分だけ取る
    `.page-head, .page-foot { position: absolute; left: ${margin}; right: ${margin}; height: ${margin}; display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); column-gap: 1em; align-items: center; font-size: 0.8em; line-height: 1; white-space: nowrap; overflow: hidden; }`,
    ".page-head { top: 0; }",
    ".page-foot { bottom: 0; }",
    ".margin-left, .margin-center, .margin-right { overflow: hidden; }",
    ".margin-left { text-align: left; }",
    ".margin-center { text-align: center; }",
    ".margin-right { text-align: right; }",
    // 段落が面をまたいだとき、続きの頭には場面転換の空きを付けない
    "p.cont { margin-block-start: 0; }",
    ".paginating #print-source, .paginated #print-source { display: none; }",
    // 画面で見たときだけ：面を灰色の机に並べ、本文の載る範囲を薄い線で見せる
    // （余白がどれだけあるかが分かる）。**紙には刷らない**
    "@media screen {",
    "  body { background: #d8d4cc; }",
    '  .print-guide { position: sticky; top: 0; z-index: 1; margin: 0; padding: 10px 16px; background: #fff8dc; border-bottom: 1px solid #c8b560; font-family: "Yu Gothic UI", "Meiryo", "Hiragino Sans", sans-serif; font-size: 14px; line-height: 1.6; }',
    "  .print-guide p { margin: 0; }",
    "  .print-guide-lead { font-weight: bold; }",
    ...PRINT_FIGURE_CSS.map((rule) => `  ${rule}`),
    "  #print-pages { padding: 24px 16px; }",
    "  .page { margin: 0 auto 24px; box-shadow: 0 2px 12px rgba(0, 0, 0, 0.25); }",
    "  .page-body { outline: 1px dashed rgba(0, 0, 0, 0.15); }",
    "  #print-source { margin: 24px; background: #fff; padding: 24px 32px; box-shadow: 0 2px 12px rgba(0, 0, 0, 0.2); }",
    "}",
    "@media print {",
    "  .print-guide { display: none; }",
    "  body { background: #fff; }",
    "}",
  ];
}
