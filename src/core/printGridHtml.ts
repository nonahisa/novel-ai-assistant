import { escapeHtml } from "./manuscriptRender";
import {
  buildPrintGuide,
  emptyHeaderFooter,
  marginsAttribute,
  pageSheetCss,
  PRINT_DASH_CHARS,
  PRINT_DASH_FONT_FAMILY,
  PRINT_DASH_GOTHIC_FONT_FAMILY,
  PRINT_FONT_FAMILY,
  PRINT_GOTHIC_FONT_FAMILY,
  renderDashes,
  type HeaderFooter,
  type PrintEpisode,
} from "./printHtml";
import { PRINT_PAGINATE_SCRIPT } from "./printPaginate";
import {
  cellChars,
  gridGeometry,
  layoutGrid,
  type GridLine,
  type GridOptions,
  type GridPage,
  type GridUnit,
} from "./manuscriptGrid";
import type { WorkKindKey } from "./workKind";

/**
 * 公募の納品用の組版を、印刷用HTMLにする（設計書6.33.5 の3）。
 *
 * 行とページは `manuscriptGrid.ts` が決め、ここは**決まったマスを並べる
 * だけ**である。面（紙1枚）もここで組んで渡すので、ブラウザの中の
 * スクリプトは割り直さず、上下の余白を埋めてページを数えるだけにする
 * （`body[data-grid="1"]`）。
 *
 * 面の見せ方（灰色の机・白い面・案内帯・印刷では帯を消す）は、ふつうの紙
 * （`printHtml.ts`）と同じ部品を使う。
 *
 * VS Code API に依存しない。
 */

/** 公募で使う紙 */
export type GridPaper = "a4-landscape" | "a4-portrait";

export interface GridPaperInfo {
  id: GridPaper;
  label: string;
  /** mm */
  width: number;
  /** mm */
  height: number;
}

export const GRID_PAPERS: readonly GridPaperInfo[] = [
  { id: "a4-landscape", label: "A4横置き", width: 297, height: 210 },
  { id: "a4-portrait", label: "A4縦置き", width: 210, height: 297 },
];

export function gridPaper(id: GridPaper): GridPaperInfo {
  const found = GRID_PAPERS.find((paper) => paper.id === id);
  if (!found) throw new Error(`知らない紙です: ${id}`);
  return found;
}

/**
 * 紙の端から本文までの余白（mm）の既定（「普通」）。
 *
 * ふつうの紙（15mm）より広くとる。公募の原稿は綴じたり書き込んだりされる
 * ことがあり、上下の余白にはページ番号も入る。
 */
export const GRID_MARGIN_MM = 20;

/**
 * 選べる余白（作者の裁定、2026-10-09）。**既定は先頭の「普通」。**
 *
 * A4縦置きの縦書き40×40は、行送りで字の大きさが決まり約8ptになる。
 * 余白を狭くすると本文の範囲が広がって約9ptになる。10mm より狭くしないのは、
 * 家庭用のプリンターが紙の端の数mmに刷れないため。
 */
export const GRID_MARGINS: readonly { id: "normal" | "narrow"; label: string; mm: number }[] = [
  { id: "normal", label: "普通", mm: GRID_MARGIN_MM },
  { id: "narrow", label: "狭く", mm: 10 },
];

/**
 * 上下の帯の字の大きさ（マスに対する比）。`printHtml.ts` の `pageSheetCss` の
 * `.page-head, .page-foot { font-size: 0.8em }` と同じ値（升目では1em＝1マス）。
 */
const HEAD_FOOT_EM = 0.8;

/**
 * 横書きの行の上へ出るルビ・傍点の高さ（マスに対する比）。下の CSS の
 * `.rt`（0.5em の字で -1.05em）・傍点（0.5em の字で -1.1em）のうち大きいほう。
 */
const MARK_REACH_EM = 0.55;

/** 本文の字の大きさ（pt）。選ぶ画面に出す */
export function gridFontSizePt(paper: GridPaper, grid: GridOptions, marginMm: number): number {
  const info = gridPaper(paper);
  return (gridGeometry(info.width, info.height, marginMm, grid).cell * 72) / 25.4;
}

/**
 * 上下の帯の字（題名・作者名・ページ番号）と、本文の範囲から余白へはみ出すものが
 * 重ならないか（作者の裁定、2026-10-09「重ならないことを確かめる」）。
 *
 * - 帯の字は、高さ＝余白の帯の真ん中に、0.8マスの高さで置かれる
 * - 縦書き：ぶら下げた句読点が、行の長さのあまりを越えて**下の余白へ1マス**出る
 * - 横書き：いちばん上の行のルビ・傍点が、行間のあまりを越えて**上の余白へ**出る
 *   （ぶら下げは右の余白へ出るので、帯には届かない）
 *
 * 字の形（「。」は縦書きではマスの右上に寄る）までは見ず、マスいっぱいとして
 * 厳しめに測る。
 */
export function gridMarginClear(paper: GridPaper, grid: GridOptions, marginMm: number): boolean {
  const info = gridPaper(paper);
  const geometry = gridGeometry(info.width, info.height, marginMm, grid);
  const reach = grid.vertical
    ? grid.hanging
      ? geometry.cell - geometry.inlineOffset
      : 0
    : MARK_REACH_EM * geometry.cell - (geometry.pitch - geometry.cell) / 2;
  const room = marginMm / 2 - (HEAD_FOOT_EM / 2) * geometry.cell;
  return reach < room;
}

/**
 * 公募の上下の余白の既定：上は何も刷らず、下の中央にページ番号（奇数・偶数とも）。
 * 公募によってはページ番号の位置に指定があるので、読む紙と同じく枠ごとに選べる
 * （作者の裁定、2026-10-17）。
 *
 * **作者名は既定に入れない。** 公募には、審査の公平のため原稿に名前を
 * 出さない決まりのものがある。
 *
 * 呼ぶたびに新しい箱を返す（既定を共有して、どこかで書き換えられないように）。
 */
export function gridHeaderFooter(): HeaderFooter {
  const margins = emptyHeaderFooter();
  margins.odd.bottom.center = "page";
  margins.even.bottom.center = "page";
  return margins;
}

export interface GridPrintHtmlInput {
  workTitle: string;
  episodes: readonly PrintEpisode[];
  paper: GridPaper;
  grid: GridOptions;
  /** 省略なら `gridHeaderFooter()` */
  headerFooter?: HeaderFooter;
  author?: string;
  /** 紙の端から本文までの余白（mm）。省略なら普通（`GRID_MARGIN_MM`） */
  marginMm?: number;
  /**
   * 作品の種類。**台本と漫画の原作だけ、行の種類で組み方を変える**：ト書き（漫画の
   * 原作では絵の説明）の3字下げ（作者の裁定、2026-10-09）、台詞の人物名の欄と「「」の
   * 次の字の下へのぶら下げ、ト書きと柱（漫画の原作ではページ・コマ）のゴシック
   * （2026-10-17。`manuscriptGrid.ts` の `linesOfParagraph`）。
   * ほかの種類はいまのまま（本文をそのまま升目に置く）
   */
  kind?: WorkKindKey;
}

/** 案内帯と選ぶ画面に出す、組み方の説明 */
export function describeGrid(
  paper: GridPaper,
  grid: GridOptions,
  marginMm: number = GRID_MARGIN_MM
): string {
  const info = gridPaper(paper);
  return (
    `公募の納品用・${grid.vertical ? "縦書き" : "横書き"}・${grid.columns}字×${grid.rows}行・` +
    `句読点のぶら下げ${grid.hanging ? "あり" : "なし"}` +
    `（${info.label} ${info.width}mm × ${info.height}mm・余白${marginMm}mm）`
  );
}

export function buildGridPrintHtml(input: GridPrintHtmlInput): string {
  const paper = gridPaper(input.paper);
  const title = escapeHtml(input.workTitle.trim() || "無題");
  const margins = input.headerFooter ?? gridHeaderFooter();
  const author = escapeHtml((input.author ?? "").trim());
  const marginMm = input.marginMm ?? GRID_MARGIN_MM;
  const pages = layoutGrid(input.episodes, input.grid, input.kind);

  return [
    "<!DOCTYPE html>",
    '<html lang="ja">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${title}</title>`,
    "<style>",
    buildGridStyle(paper, input.grid, marginMm),
    "</style>",
    "</head>",
    `<body data-grid="1" data-vertical="${input.grid.vertical ? "1" : "0"}" ${marginsAttribute(margins)} data-title="${title}" data-author="${author}">`,
    buildPrintGuide(escapeHtml(describeGrid(input.paper, input.grid, marginMm)), margins),
    '<div id="print-pages">',
    // 扉（題だけ）。上下の余白には何も刷らない（スクリプトが飛ばす）
    `<div class="page page-cover"><div class="page-head"></div><div class="page-body"><h1 class="cover-title">${renderDashes(input.workTitle.trim() || "無題")}</h1></div><div class="page-foot"></div></div>`,
    ...pages.map(renderPage),
    "</div>",
    "<script>",
    PRINT_PAGINATE_SCRIPT,
    "</script>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

function renderPage(page: GridPage): string {
  return (
    `<div class="page grid-page" data-heading="${escapeHtml(page.heading)}">` +
    '<div class="page-head"></div><div class="page-body">\n' +
    page.lines.map(renderLine).join("\n") +
    '\n</div><div class="page-foot"></div></div>'
  );
}

function renderLine(line: GridLine): string {
  // 字下げ（台本のト書き）は空のマスとして並べる。マスの寸法は字と同じなので、
  // 下げた行の字も升目の列に揃う
  const indent = "<i></i>".repeat(line.indent ?? 0);
  const cells = line.units.map(renderUnit).join("");
  // ぶら下げは最後のマスのあとに置く。行の枠からはみ出して、余白に出る
  const hang = line.hang ? renderUnit(line.hang) : "";
  // 台本のト書きと柱、漫画の原作の絵の説明とページ・コマはゴシック（`GridLine.gothic`）。
  // マスの寸法は変わらない
  return `<div class="${line.gothic ? "gl g" : "gl"}">${indent}${cells}${hang}</div>`;
}

/**
 * 1つの部品を、マスの札にする。**文字は必ず逃がす。**
 *
 * 札を短くしてある（`<i>` がマス、`<b>` がルビのかたまり）。4万字の作品で
 * マスが4万個並ぶので、`<span class="…">` にするとファイルが倍になる。
 */
function renderUnit(unit: GridUnit): string {
  if (unit.kind === "ruby") {
    const base = cellChars(unit.text).map((ch) => `<i>${escapeHtml(ch)}</i>`).join("");
    return `<b>${base}<span class="rt">${escapeHtml(unit.reading ?? "")}</span></b>`;
  }
  const names: string[] = [];
  if (unit.kind === "tcy") names.push("t");
  if (unit.kind === "half") names.push("h");
  if (unit.emphasis) names.push("e");
  // ダッシュのマスだけ、繋がる書体へ（設計書6.33.6。ふつうの紙と同じ列）。
  // マスの寸法は変わらないので、行とページの割り（manuscriptGrid.ts）には響かない
  if (unit.kind === "char" && unit.text.length === 1 && PRINT_DASH_CHARS.includes(unit.text)) {
    names.push("d");
  }
  const attr = names.length > 0 ? ` class="${names.join(" ")}"` : "";
  return `<i${attr}>${escapeHtml(unit.text)}</i>`;
}

function buildGridStyle(paper: GridPaperInfo, grid: GridOptions, marginMm: number): string {
  // 字の大きさを決める寸法と、面の余白・上下の帯は**同じ値**から作る
  // （片方だけ変わると、升目が帯に食い込むか、余白が余る）
  const geometry = gridGeometry(paper.width, paper.height, marginMm, grid);
  const width = `${paper.width}mm`;
  const height = `${paper.height}mm`;
  const margin = `${marginMm}mm`;
  const vertical = grid.vertical
    ? [
        ".page-body { writing-mode: vertical-rl; }",
        ".page-head, .page-foot { writing-mode: horizontal-tb; }",
        // 3字以上の半角は1字ずつ立てる（縦中横にしない並び）
        ".gl i.h { text-orientation: upright; }",
      ]
    : [];

  return [
    // 面は組み上がっているので、印刷の余白は初めから0
    `@page { size: ${width} ${height}; margin: 0; }`,
    "html, body { margin: 0; padding: 0; }",
    "body {",
    `  font-family: ${PRINT_FONT_FAMILY};`,
    // 本文の字の大きさ＝1マス。上下の余白の字もこれを元に決まる
    `  font-size: ${geometry.cell}mm;`,
    "  line-height: 1;",
    "  color: #000;",
    "  background: #fff;",
    "}",
    ...vertical,
    "h1 { margin: 0; padding: 0; font-weight: normal; }",
    ".page-cover .page-body { text-align: center; }",
    ".cover-title { font-size: 2em; letter-spacing: 0.25em; margin-block-start: 25%; }",
    ...pageSheetCss(width, height, margin),
    // ぶら下げた句読点は本文の範囲の外（余白）に出るので、切り落とさない
    ".grid-page .page-body { overflow: visible; }",
    /*
      1行＝1つの箱。行送りの幅を持ち、マスを行の向きに並べる。
      マスは1字ぶんの正方形で、縮めも伸ばしもしない（字数が指定どおりに揃う）
    */
    `.gl { display: flex; align-items: center; block-size: ${geometry.pitch}mm; margin-inline-start: ${geometry.inlineOffset}mm; white-space: nowrap; }`,
    ".gl i, .gl b { font-style: normal; font-weight: normal; }",
    ".gl i { display: block; flex: none; inline-size: 1em; block-size: 1em; line-height: 1; text-align: center; }",
    ".gl i.t { text-combine-upright: all; -webkit-text-combine: horizontal; }",
    // 台本のト書きと柱（作者の裁定、2026-10-17）。台詞と人物名は明朝のまま
    `.gl.g { font-family: ${PRINT_GOTHIC_FONT_FAMILY}; }`,
    // ダッシュのマス（紙の明朝・ゴシックとも先頭の游はダッシュが繋がらない）
    `.gl i.d { font-family: ${PRINT_DASH_FONT_FAMILY}; }`,
    // 扉の題と上下の帯（面に割るスクリプトが包む）のダッシュ。ふつうの紙と同じ指定
    `.dash { font-family: ${PRINT_DASH_FONT_FAMILY}; letter-spacing: 0; line-height: 0; }`,
    `.gl.g i.d { font-family: ${PRINT_DASH_GOTHIC_FONT_FAMILY}; }`,
    /*
      傍点：マスの外側（ルビと同じ側）にゴマ点を置く。**圏点（text-emphasis）は
      使わない**——1字ぶんの高さのマスでは、圏点が行の高さを押し広げて字が
      マスの下へずれる（ヘッドレスの Edge の横書きで確かめた）
    */
    ".gl i.e { position: relative; }",
    '.gl i.e::after { content: "\\FE45"; position: absolute; inset-inline-start: 0; inset-inline-end: 0; inset-block-start: -1.1em; font-size: 0.5em; line-height: 1; text-align: center; }',
    // ルビ：親文字のマスの外側（縦書きなら右、横書きなら上）に、半分の大きさで。
    // 読みが親文字より長くても、親文字の中央に揃えて左右（上下）へはみ出させる
    ".gl b { display: flex; flex: none; position: relative; }",
    ".gl b .rt { position: absolute; inset-inline-start: 0; inset-inline-end: 0; inset-block-start: -1.05em; display: flex; justify-content: center; font-size: 0.5em; line-height: 1; white-space: nowrap; }",
  ].join("\n");
}
