import { TERM_COLORS } from "../core/termColors";
import { CHAPTER_RANGE_SLIDER_CSS, CHAPTER_RANGE_SLIDER_SCRIPT, chapterRangeSliderHtml } from "./chapterRangeSlider";
import { reportFocusWithoutPointerScript } from "./focusReportScript";
import { ZOOM_LIMITS } from "../core/relationGraphViewport";
import { KEY_LABEL_SCRIPT } from "../core/keyLabels";

/**
 * 人物相関図の画面（設計書6.38.4）。
 *
 * 外部ライブラリを使わず、自前のSVGで描く（執筆量パネル・名前の点検と
 * 同じ判断）。WebView は既定で外部への通信を禁じており、描画ライブラリを
 * 同梱してCSPを緩めるほどの絵は要らない。
 *
 * 値はすべて postMessage で渡し、HTMLへ文字列として埋め込まない
 * （人物名の引用符で画面が壊れるのを防ぐ）。
 *
 * 置き方の計算はしない。図の組み立て（`core/relationGraph.ts`）も置き方
 * （`core/relationGraphScene.ts`）も拡張機能側で済ませてある。ここは欄の大きさを知らせ、
 * 受け取った場所へ札を動かし、押したことを拡張機能へ返す。
 *
 * この画面は関係・呼称・所属を書き換えない（設計書6.38.5）。
 */

/**
 * 用語の色を、CSSの変数として差し込む。
 *
 * 人物のノードは人物の色、所属の帯は組織の色（設計書6.38.2）。16進は
 * `core/termColors.ts` にしか無い——ここへ写すと、本文の色を変えた日に
 * 図だけが古い色のまま残る（`test/unit/core/termColors.test.ts` が見張る）。
 *
 * 明るいほうを既定に置き、暗いテーマだけを上書きする。VS Code が body へ
 * class を付けない場面でも色が消えないようにするため（設定資料パネルと
 * 同じ受け方）。
 */
function termColorVariables(): string {
  const light = Object.entries(TERM_COLORS)
    .map(([kind, color]) => `  --novelai-${kind}: ${color.light};`)
    .join("\n");
  const dark = Object.entries(TERM_COLORS)
    .map(([kind, color]) => `  --novelai-${kind}: ${color.dark};`)
    .join("\n");
  return `:root {
${light}
}
body.vscode-dark, body.vscode-high-contrast {
${dark}
}`;
}

export function buildRelationGraphPanelHtml(
  nonce: string,
  cspSource: string
): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>人物相関図</title>
<style nonce="${nonce}">
${termColorVariables()}
* { box-sizing: border-box; }
body {
  margin: 0;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  color: var(--vscode-foreground);
  background: var(--vscode-editor-background);
}
header {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 16px;
  border-bottom: 1px solid var(--vscode-panel-border);
}
h1 { font-size: 1.15em; margin: 0; flex: 1; }
button {
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
  border: none;
  border-radius: 2px;
  padding: 4px 12px;
  cursor: pointer;
  font-size: inherit;
  font-family: inherit;
}
button:hover:enabled { background: var(--vscode-button-secondaryHoverBackground); }
button:disabled { opacity: 0.45; cursor: default; }
button.on {
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
}
/* min-height: 0 が無いと、図の高さに引きずられて縮まなくなる */
#layout { display: flex; flex: 1; min-height: 0; }
#filters {
  width: 210px;
  min-width: 170px;
  padding: 12px;
  overflow-y: auto;
  border-right: 1px solid var(--vscode-panel-border);
}
/* 図は欄いっぱいに広げ、見せる範囲は viewBox で決める（拡大・縮小と移動。
   設計書6.38.2）。欄そのものはスクロールさせない——スクロールと図の移動が
   2つあると、どちらで動いているのか作者に分からなくなる。
   材料が無いときの案内（.empty）は margin:auto で真ん中へ置く */
#canvas { flex: 1; min-width: 0; min-height: 0; overflow: hidden; position: relative; display: flex; }
#side {
  width: 280px;
  min-width: 220px;
  padding: 12px;
  overflow-y: auto;
  border-left: 1px solid var(--vscode-panel-border);
}
.filter { margin-bottom: 16px; }
.filter-title {
  display: block;
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  margin-bottom: 4px;
}
.filter label { display: block; font-size: 12px; margin: 2px 0; cursor: pointer; }
${CHAPTER_RANGE_SLIDER_CSS}
.filter input[type="search"] {
  width: 100%;
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border: 1px solid var(--vscode-input-border, transparent);
  border-radius: 2px;
  padding: 3px 6px;
  font-family: inherit;
  font-size: inherit;
}
.sub { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 4px; line-height: 1.5; }
.empty {
  margin: auto;
  padding: 32px 16px;
  color: var(--vscode-descriptionForeground);
  line-height: 1.8;
  max-width: 34em;
}
h2 { font-size: 1em; margin: 0 0 8px; }
h3 {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  margin: 14px 0 4px;
  font-weight: normal;
}
.pair { line-height: 1.7; }
.pair .who { font-weight: 600; }
.side-row { padding: 3px 0; line-height: 1.6; }
.person-link {
  background: none;
  border: none;
  color: var(--vscode-textLink-foreground);
  padding: 0;
  text-align: left;
  cursor: pointer;
  font-family: inherit;
  font-size: inherit;
}
.person-link:hover { text-decoration: underline; }
footer {
  padding: 6px 16px;
  border-top: 1px solid var(--vscode-panel-border);
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  min-height: 26px;
}
/* 欄いっぱいに広げる（設計書6.38.4）。図の大きさは viewBox が決めるので、
   最小の幅・高さも、幅・高さの属性も持たない（以前は最小280画素と
   欄のスクロールで小ささをしのいでいたが、拡大できるようになって要らなくなった）。
   viewBox の縦横比は欄に揃えるので、preserveAspectRatio は保険として残す。
   touch-action: none は、タッチやペンで引いたときにブラウザのスクロールへ
   取られないため */
svg {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;
  touch-action: none;
  cursor: grab;
  user-select: none;
}
svg.dragging { cursor: grabbing; }
/* 拡大・縮小のボタン。図に重ねると、下の列の人が押せなくなる */
#zoom { display: flex; align-items: center; gap: 4px; margin-left: auto; }
#zoom button { padding: 2px 10px; }
#zoomValue {
  min-width: 3.6em;
  text-align: center;
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
}
/* 図の中の見た目。書き出したSVGにも同じ規則を写すので、
   目印として class の頭を g- で揃えてある（script の svgCss を参照） */
.g-frame { fill: none; stroke: var(--novelai-organization); stroke-width: 1; opacity: 0.55; }
.g-frame-title { fill: var(--novelai-organization); }
.g-card-box { fill: var(--vscode-editor-background); stroke: var(--novelai-character); stroke-width: 1; }
.g-weight2 .g-card-box { stroke-width: 1.8; }
.g-weight3 .g-card-box { stroke-width: 2.8; }
.g-card { cursor: pointer; }
.g-card-name { fill: var(--vscode-foreground); }
.g-card-note { fill: var(--vscode-descriptionForeground); }
.g-provisional .g-card-box { stroke-dasharray: 4 3; }
.g-provisional .g-card-name { fill: var(--vscode-descriptionForeground); font-style: italic; }
.g-center .g-card-box { stroke: var(--vscode-focusBorder); stroke-width: 3; }
.g-center .g-card-name { font-weight: 700; }
.g-far .g-card-box { stroke: var(--vscode-panel-border); stroke-dasharray: 3 3; }
.g-far .g-card-name { fill: var(--vscode-descriptionForeground); }
.g-picked .g-card-box { stroke: var(--vscode-focusBorder); stroke-width: 3; }
.g-found .g-card-box { stroke: var(--vscode-charts-yellow, #d7ba7d); stroke-width: 4; }
.g-found .g-card-name { font-weight: 700; }
.g-edge { fill: none; stroke-width: 2; }
.g-edge.g-provisional { stroke-dasharray: 5 4; }
.g-edge.g-selected { stroke-width: 4; }
.g-edge-hit { stroke: transparent; stroke-width: 12; fill: none; cursor: pointer; }
.g-line-label { cursor: pointer; }
.g-line-label rect { fill: var(--vscode-editor-background); stroke-width: 1; }
.g-line-label text { fill: var(--vscode-foreground); }
/* 線の種類。画面では色、印刷では太さと破線（core/relationGraphPrint.ts） */
.g-kind-family { stroke: #d4537e; }
.g-kind-mentor { stroke: #7f77dd; }
.g-kind-fellow { stroke: #1d9e75; }
.g-kind-other { stroke: #878787; }
#scene .in { animation: appear 0.35s ease-out; }
@keyframes appear { from { opacity: 0; } to { opacity: 1; } }
.g-card:focus { outline: none; }
.g-card:focus-visible .g-card-box { stroke: var(--vscode-focusBorder); stroke-width: 3; }
#center { flex: 1; min-width: 0; display: flex; flex-direction: column; }
#bar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  align-items: center;
  min-height: 28px;
  padding: 4px 12px;
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
}
/* 案内は1行だけの段に置く。凡例と同じ段に入れると細く折り返し、マウスを人に載せて字が
   替わるたびに行数が変わって、図が上下にずれる（押した所が隣の人に外れる。2026-12-30） */
#status {
  flex: 1 0 100%;
  min-width: 0;
  height: 1.5em;
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#legend { display: flex; gap: 10px; }
#legend svg { position: static; display: inline-block; width: 18px; height: 8px; margin-right: 4px; vertical-align: middle; cursor: default; }
/* 狭い欄（スマホの幅）。線は出さず、中心の人の相手を上下に回して選ぶ（作者の答え 2026-12-29、D0171） */
#wheel { display: none; flex: 1; min-height: 0; flex-direction: column; gap: 8px; padding: 10px 12px; overflow-y: auto; }
#wheelHead { display: flex; align-items: center; gap: 8px; }
#wheelCenter { flex: 1; text-align: center; min-width: 0; }
#wheelName { font-size: 1.35em; font-weight: 600; }
#wheelSub, .wheel-word { font-size: 12px; color: var(--vscode-descriptionForeground); }
#wheelRows {
  position: relative;
  flex: none;
  height: 270px;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  cursor: grab;
  border: 1px solid var(--vscode-panel-border);
  border-radius: 6px;
}
#wheelRows:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
.wheel-row {
  position: absolute;
  left: 6px;
  right: 6px;
  top: 0;
  height: 50px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  border-radius: 6px;
  background: none;
  color: var(--vscode-foreground);
  text-align: left;
  transition: transform 0.18s, opacity 0.18s;
}
.wheel-row:hover:enabled { background: none; }
.wheel-row.on, .wheel-row.on:hover:enabled {
  background: var(--vscode-list-inactiveSelectionBackground, var(--vscode-button-secondaryBackground));
}
.wheel-row .who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.wheel-row .wheel-word { flex: none; max-width: 45%; }
#wheelDetail { min-height: 5em; font-size: 13px; }
/* 両脇で挟むと図が残らない幅では、絞り込みと詳細を左の1列に積む（受付 T0136） */
body.tight #layout { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
body.tight #filters, body.tight #side { grid-column: 1; width: 230px; min-width: 0; border-left: none; border-right: 1px solid var(--vscode-panel-border); }
body.tight #filters { grid-row: 1; max-height: 55vh; border-bottom: 1px solid var(--vscode-panel-border); }
body.tight #side { grid-row: 2; }
body.tight #center { grid-column: 2; grid-row: 1 / span 2; min-height: 0; }
body.narrow #canvas, body.narrow #bar, body.narrow #side, body.narrow #toAll, body.narrow #export, body.narrow #print { display: none; }
body.narrow #layout { flex-direction: column; overflow-y: auto; }
body.narrow #filters { width: auto; border-right: none; border-bottom: 1px solid var(--vscode-panel-border); overflow: visible; flex: none; }
body.narrow #wheel { display: flex; }
body.still #scene .in { animation: none; }
body.still .wheel-row { transition: none; }
@media (prefers-reduced-motion: reduce) {
  #scene .in { animation: none; }
  .wheel-row { transition: none; }
}
</style>
</head>
<body>
<header>
  <h1 id="title">人物相関図</h1>
  <button id="toAll" title="作品全体の相関図に戻ります">全体図へ</button>
  <button id="back" title="ひとつ前に見ていた人物へ戻ります（マウスの戻るボタンでも同じ）">戻る</button>
  <button id="forward" title="「戻る」で戻った分を進みます（マウスの進むボタンでも同じ）">進む</button>
  <button id="openRecord" title="中心の人物の設定資料を開きます">設定資料を開く</button>
  <button id="export" title="いま見えている図をSVGファイルとして書き出します">SVGを書き出す</button>
  <button id="print" title="渡す相手と話の範囲を選んで、A4横の印刷用の紙をブラウザで開きます">印刷</button>
  <button id="wide" title="左の絞り込みと右の詳細を畳んで、図を画面いっぱいに出します">図を広く</button>
</header>
<div id="layout">
  <aside id="filters">
    <div class="filter">
      <span class="filter-title">話数</span>
      ${chapterRangeSliderHtml("fromChapter", "upToChapter")}
      <div class="sub" id="upToChapterValue"></div>
    </div>
    <div class="filter">
      <span class="filter-title">出す線</span>
      <label><input type="checkbox" id="kindRelation" checked> 関係（師匠・兄など）</label>
      <label><input type="checkbox" id="kindAddress" checked> 呼称（呼び方）</label>
    </div>
    <div class="filter">
      <span class="filter-title">所属</span>
      <div id="affiliations"></div>
    </div>
    <div class="filter">
      <span class="filter-title">名前で探す</span>
      <input type="search" id="search" placeholder="名前の一部">
      <div class="sub" id="searchNote"></div>
    </div>
    <div class="filter">
      <label><input type="checkbox" id="showIsolated"> 関係の無い人も出す</label>
      <div class="sub" id="isolatedNote"></div>
    </div>
  </aside>
  <main id="center">
    <div id="bar"><span id="status" aria-live="polite"></span><span id="legend"></span>
    <div id="zoom">
      <button id="zoomOut" data-keys title="図を小さくします（Ctrl+－。Ctrl+ホイールを奥へ回しても同じ）">－</button>
      <span id="zoomValue" title="図の全体がちょうど収まる大きさを100%とした倍率です"></span>
      <button id="zoomIn" data-keys title="図を大きくします（Ctrl+＋。Ctrl+ホイールを手前へ回すと、マウスの位置を中心に大きくなります）">＋</button>
      <button id="zoomFit" data-keys title="図の全体が欄にちょうど収まる大きさへ戻します（Ctrl+0）">全体を合わせる</button>
    </div>
    </div>
    <div id="canvas">
    <div class="empty" id="empty"></div>
    <svg id="graph" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet"></svg>
    </div>
    <div id="wheel">
      <div id="wheelHead">
        <button id="wheelPrev" aria-label="前の人">‹</button>
        <div id="wheelCenter" aria-live="polite"><div id="wheelName"></div><div id="wheelSub"></div></div>
        <button id="wheelNext" aria-label="次の人">›</button>
      </div>
      <div id="wheelRows" tabindex="0" role="group" aria-label="相手を上下に回す"></div>
      <div id="wheelDetail" aria-live="polite"></div>
      <button id="wheelGo">この人を中心にする</button>
    </div>
  </main>
  <aside id="side"></aside>
</div>
<footer id="notice"></footer>
<script nonce="${nonce}">
${KEY_LABEL_SCRIPT}
// HTML に書いたキーの案内（data-keys の付いた所）を、Mac なら ⌘ の書き方へ（core/keyLabels.ts）
novelaiApplyKeyLabels(document);
const vscode = acquireVsCodeApi();
${reportFocusWithoutPointerScript("vscode")}
const SVG_NS = "http://www.w3.org/2000/svg";

/** 拡張機能から届いた図。画面はこれを描くだけで、作り替えはしない */
let data = null;
/** 押されている辺。右側に詳細を出す */
let selectedEdge = null;
/** 所属の絞り込みを組み直すかの判断に使う（毎回作り直すと選択が飛ぶ） */
let renderedAffiliations = "";
/**
 * 脇（左の絞り込み・右の詳細）を畳んでいるか（設計書6.38.4）。
 *
 * 設定資料の隣に開くと横幅が半分しか無い。畳めば図がその分だけ広がる。
 * 開き直しても保つよう、WebViewの state に控える。
 */
let sidesHidden = false;
/** 広い幅での畳み方。狭くすると自動で畳み、広げるとこれに戻す（作者の答え 2027-01-02、D0402） */
let wideHidden = false;
/** 欄の幅。0＝一覧になる狭さ、1＝両脇を1列に積む狭さ、2＝広い */
let room = 2;
/** 欄がスマホの幅か。図の代わりに、相手を上下に回す一覧を出す */
let narrow = false;
/** 畳んでいるあいだに線を押したので、右の詳細だけを仮に出している */
let sideTemporary = false;

/*
  拡大・縮小と移動（設計書6.38.2。作者の要望、2026-10-03）。
  見せる範囲は viewBox だけで決める。null は「まだ描いていない」。
*/
/** いま見せている範囲（図の座標） */
let viewBox = null;
/** 図の全体がちょうど収まる範囲。倍率はこれを1として数える */
let fitBox = null;
/** 図の全体（配置の枠と、実際に描いた名前のはみ出しを合わせたもの） */
let contentBox = null;
/** 欄の大きさ（画素）。マウスの位置を図の座標へ直すのに使う */
let canvasSize = { w: 0, h: 0 };
/**
 * 「全体を合わせる」に付いて行っているか。手で寄せたり動かしたり
 * するまでは、欄の大きさが変わるたびに合わせ直す
 */
let followFit = true;
/** どの図を見ているか。変わったときだけ「全体を合わせる」へ戻す */
let viewKey = "";

const el = {
  title: document.getElementById("title"),
  toAll: document.getElementById("toAll"),
  back: document.getElementById("back"),
  forward: document.getElementById("forward"),
  openRecord: document.getElementById("openRecord"),
  exportSvg: document.getElementById("export"),
  print: document.getElementById("print"),
  wide: document.getElementById("wide"),
  filters: document.getElementById("filters"),
  fromChapter: document.getElementById("fromChapter"),
  upToChapter: document.getElementById("upToChapter"),
  upToChapterValue: document.getElementById("upToChapterValue"),
  kindRelation: document.getElementById("kindRelation"),
  kindAddress: document.getElementById("kindAddress"),
  affiliations: document.getElementById("affiliations"),
  search: document.getElementById("search"),
  searchNote: document.getElementById("searchNote"),
  showIsolated: document.getElementById("showIsolated"),
  isolatedNote: document.getElementById("isolatedNote"),
  empty: document.getElementById("empty"),
  canvas: document.getElementById("canvas"),
  graph: document.getElementById("graph"),
  zoom: document.getElementById("zoom"),
  zoomIn: document.getElementById("zoomIn"),
  zoomOut: document.getElementById("zoomOut"),
  zoomFit: document.getElementById("zoomFit"),
  zoomValue: document.getElementById("zoomValue"),
  side: document.getElementById("side"),
  status: document.getElementById("status"),
  legend: document.getElementById("legend"),
  wheelName: document.getElementById("wheelName"),
  wheelSub: document.getElementById("wheelSub"),
  wheelRows: document.getElementById("wheelRows"),
  wheelDetail: document.getElementById("wheelDetail"),
  wheelPrev: document.getElementById("wheelPrev"),
  wheelNext: document.getElementById("wheelNext"),
  wheelGo: document.getElementById("wheelGo"),
  notice: document.getElementById("notice"),
};

function post(type, payload) {
  vscode.postMessage(Object.assign({ type: type }, payload || {}));
}

/** いま画面に出ている絞り込みを、そのまま拡張機能へ返す */
/*
  2本のつまみが追い越していたら、送る前に画面の側でも入れ替える。
  拡張機能は入れ替えた範囲を返すが、放したばかりのつまみには焦点が残って
  いて値を書き戻せない。そのままだと次にほかの絞りを触ったとき、追い越した
  ままの2本（例：8と8）を送り、範囲が勝手に狭まる
*/
function orderRangeSliders(from, to) {
  if (Number(from.value) > Number(to.value)) {
    const low = to.value;
    to.value = from.value;
    from.value = low;
  }
}

function sendFilter() {
  orderRangeSliders(el.fromChapter, el.upToChapter);
  const kinds = [];
  if (el.kindRelation.checked) kinds.push("relation");
  if (el.kindAddress.checked) kinds.push("address");
  const affiliations = [];
  const boxes = el.affiliations.querySelectorAll("input[type=checkbox]");
  for (const box of boxes) {
    if (box.checked) affiliations.push(box.dataset.key);
  }
  post("filter", {
    filter: {
      fromChapter: Number(el.fromChapter.value),
      upToChapter: Number(el.upToChapter.value),
      kinds: kinds,
      affiliations: affiliations,
      showIsolated: el.showIsolated.checked,
    },
  });
}

/** 畳んでいるかを画面へ反映する。詳細は、線を選んでいるあいだだけ仮に出す */
function applySides() {
  el.filters.hidden = sidesHidden;
  el.side.hidden = sidesHidden && !sideTemporary;
  el.wide.textContent = narrow
    ? (sidesHidden ? "絞り込みを出す" : "絞り込みをしまう")
    : (sidesHidden ? "絞り込みと詳細を出す" : "図を広く");
  el.wide.classList.toggle("on", sidesHidden);
}

el.wide.addEventListener("click", function () {
  sidesHidden = !sidesHidden;
  // 手で開き直したときは、仮出しの記憶を持ち越さない
  sideTemporary = false;
  // 狭いあいだの開け閉めは、広げたときの形を変えない
  if (room === 2) {
    wideHidden = sidesHidden;
    vscode.setState({ sidesHidden: wideHidden });
  }
  applySides();
});

el.toAll.addEventListener("click", function () { post("all"); });
el.back.addEventListener("click", function () { post("back"); });
el.forward.addEventListener("click", function () { post("forward"); });

/*
  マウスの戻る・進むボタン（作者の依頼、2026-09-10）。

  WebView の中では VS Code 本体の割り当てが効かないので、この画面で受けて
  中心の履歴に結ぶ。画面のボタンと**同じ用件を送るだけ**——行き先を決めて
  いるのは拡張機能側で、押せるかどうかも向こうが返す（canGoBack /
  canGoForward）。

  **押した時点（mousedown）で動かし、離したとき（mouseup・auxclick）は既定を
  止めるだけにする**（2026-10-04 に改めた。作者の実機確認「マウスの戻るボタンで
  反応が欲しいです」——0.45.0 から mouseup で受けていたが、作者の画面では
  反応しなかった）。VS Code 本体の横のボタン（エディターの行き来）が同じ形で、
  押した時点で動かし、離したときは止めるだけにしている。動かすのを1か所に
  絞るのは、同じ押下で mousedown・mouseup・auxclick が全部来るため——
  2か所で動かすと1回押しただけで2つぶん動く。

  既定を止めるのは、WebView のページが履歴で戻って図が白くならないようにするため。
  止めたうえで外へ伝えない（stopPropagation）——VS Code の WebView の器が拾って
  本体の「戻る」（エディターの行き来）まで動かすと、相関図のタブから離れてしまう。
  受けるのはこの画面（相関図のパネルの中）だけなので、ほかの画面の戻るは邪魔しない。
*/
function isSideButton(event) {
  return event.button === 3 || event.button === 4;
}
function stopSideButton(event) {
  event.preventDefault();
  event.stopPropagation();
}
document.addEventListener("mousedown", function (event) {
  if (!isSideButton(event)) return;
  stopSideButton(event);
  // 行き先が無いときは送らない（拡張機能側でも弾くが、往復を増やさない）
  const button = event.button === 3 ? el.back : el.forward;
  if (button.disabled) return;
  post(event.button === 3 ? "back" : "forward");
}, true);
document.addEventListener("mouseup", function (event) {
  if (isSideButton(event)) stopSideButton(event);
}, true);
document.addEventListener("auxclick", function (event) {
  if (isSideButton(event)) stopSideButton(event);
}, true);
el.openRecord.addEventListener("click", function () { post("openRecord"); });
el.print.addEventListener("click", function () { post("print"); });
el.exportSvg.addEventListener("click", function () { exportSvg(); });

// 動かしている最中は数字だけ直す。放したときに引き直す——
// つまみを動かすたびに図を作り直させると、拡張機能との往復が溢れる
// 2本のつまみは互いを追い越してよい（M＞N は拡張機能が入れ替える）。
// 数字は小さいほうから読む
${CHAPTER_RANGE_SLIDER_SCRIPT}
watchRange(el.fromChapter, el.upToChapter);
function showRangeText() {
  paintRange(el.fromChapter, el.upToChapter);
  el.upToChapterValue.textContent = chapterRangeText(
    Number(el.fromChapter.value),
    Number(el.upToChapter.value)
  );
}
el.fromChapter.addEventListener("input", showRangeText);
el.upToChapter.addEventListener("input", showRangeText);
el.fromChapter.addEventListener("change", sendFilter);
el.upToChapter.addEventListener("change", sendFilter);
el.kindRelation.addEventListener("change", sendFilter);
el.kindAddress.addEventListener("change", sendFilter);
el.showIsolated.addEventListener("change", sendFilter);
// 探すのは画面の中だけで済む。拡張機能へ聞き直さない
el.search.addEventListener("input", function () { renderGraph(); });

function escapeText(value) {
  return String(value === null || value === undefined ? "" : value);
}

function nodeById(id) {
  if (!data) return null;
  for (const node of data.graph.nodes) {
    if (node.id === id) return node;
  }
  return null;
}

function nameOf(id) {
  const node = nodeById(id);
  return node ? node.name : id;
}

/** 辺の言葉を、向きごとに読める文へ直す */
function describeLabel(label) {
  const from = nameOf(label.from);
  const to = nameOf(label.to);
  if (label.kind === "address") {
    return from + " → " + to + "「" + label.text + "」と呼ぶ";
  }
  return from + " → " + to + "「" + label.text + "」";
}

/** 線に指を置いたときの説明。関係は1つずつ、呼び方は詳細と同じ対で */
function edgeTitle(edge) {
  const lines = [];
  for (const label of edge.labels) {
    if (label.kind === "relation") lines.push(describeLabel(label));
  }
  if (data.filter.kinds.indexOf("address") !== -1) {
    const rows = addressPairRows(
      edge, edge.a, nameOf(edge.a), nameOf(edge.b), limitedUpTo()
    );
    for (const row of rows) lines.push(row);
  }
  return lines.join("\\n");
}

function render() {
  if (!data) return;
  el.title.textContent = data.title;
  el.toAll.disabled = data.mode !== "ego";
  el.back.disabled = !data.canGoBack;
  el.forward.disabled = !data.canGoForward;
  el.openRecord.disabled = !data.canOpenRecord;
  el.exportSvg.disabled = data.graph.nodes.length === 0;

  renderFilters();
  renderGraph();
  renderSide();
  renderWheel();

  const notes = [];
  if (data.unresolvedCount > 0) {
    notes.push(
      "資料に結べなかった相手 " + data.unresolvedCount + "人を点線で出しています" +
        "（抽出し直すと減ることがあります）。"
    );
  }
  // 「資料に無い」と「同じ名前が複数いる」は直し方が違う。
  // 抽出をやり直しても後者は減らないので、分けて出す
  if (data.ambiguousCount > 0) {
    notes.push(
      "うち " + data.ambiguousCount + "人は、同じ名前の人物が資料に複数いて" +
        "どちらか決められませんでした（別名の重なりを直すと結ばれます）。"
    );
  }
  if (data.hiddenIsolated.count > 0) {
    notes.push("関係の無い人 ほか " + data.hiddenIsolated.count + "人を畳んでいます。");
  }
  // 読めなかった資料があることは隠さない。0件の図を黙って出すと、
  // 関係が無いのか読めていないのかが作者に区別できない
  if (data.warning) notes.push(data.warning);
  el.notice.textContent = notes.join(" ");
  applySides();
}

/*
  つまみの数字の読み方（第M話〜第N話。1話だけなら第M話）。
  core/chapterRange.ts の chapterRangeText と同じ形。
  2本が追い越していても小さいほうから読む
*/
function chapterRangeText(a, b) {
  const from = Math.min(a, b);
  const to = Math.max(a, b);
  return from === to ? "第" + from + "話" : "第" + from + "話〜第" + to + "話";
}

function renderFilters() {
  const filter = data.filter;
  // 話数の記録が1つも無い作品では絞れない。消さずに押せなくして理由を出す
  const top = String(Math.max(1, data.lastChapter));
  for (const slider of [el.fromChapter, el.upToChapter]) {
    // 1話だけの作品でも、絞りようがない
    slider.disabled = data.lastChapter <= 1;
    slider.max = top;
  }
  if (document.activeElement !== el.fromChapter) {
    el.fromChapter.value = String(Math.max(1, filter.fromChapter));
  }
  if (document.activeElement !== el.upToChapter) {
    el.upToChapter.value = String(Math.max(1, filter.upToChapter));
  }
  el.upToChapterValue.textContent =
    data.lastChapter <= 0
      ? "登場話数の記録が無いため、話数では絞れません"
      : chapterRangeText(filter.fromChapter, filter.upToChapter);
  paintRange(el.fromChapter, el.upToChapter);
  el.kindRelation.checked = filter.kinds.indexOf("relation") !== -1;
  el.kindAddress.checked = filter.kinds.indexOf("address") !== -1;
  el.showIsolated.checked = Boolean(filter.showIsolated);
  el.isolatedNote.textContent =
    data.hiddenIsolated.count > 0
      ? "ほか " + data.hiddenIsolated.count + "人：" + data.hiddenIsolated.names.join("、")
      : "";

  // 所属の顔ぶれが変わったときだけ組み直す。毎回作り直すと、
  // チェックを入れた瞬間に押していた場所が消える
  const signature = JSON.stringify(data.affiliations.map(function (entry) {
    return [entry.key, entry.count];
  }));
  if (signature !== renderedAffiliations) {
    renderedAffiliations = signature;
    el.affiliations.replaceChildren();
    for (const entry of data.affiliations) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.dataset.key = entry.key;
      box.checked = filter.affiliations.indexOf(entry.key) !== -1;
      box.addEventListener("change", sendFilter);
      label.appendChild(box);
      label.appendChild(
        document.createTextNode(" " + entry.label + "（" + entry.count + "）")
      );
      el.affiliations.appendChild(label);
    }
  } else {
    const boxes = el.affiliations.querySelectorAll("input[type=checkbox]");
    for (const box of boxes) {
      box.checked = filter.affiliations.indexOf(box.dataset.key) !== -1;
    }
  }
}

function svgNode(name, attributes) {
  const node = document.createElementNS(SVG_NS, name);
  for (const key of Object.keys(attributes || {})) {
    node.setAttribute(key, String(attributes[key]));
  }
  return node;
}

function withTitle(node, text) {
  const title = document.createElementNS(SVG_NS, "title");
  title.textContent = text;
  node.appendChild(title);
  return node;
}

/*
  ── 図を描く ──────────────────────────────
  札は人ごとに1つ作り、前の図の場所から新しい場所まで動かす（作者の答え 2026-12-29、D0174）。
  行き先は拡張機能が決めてあるので、ここは近づけるだけ。いつも同じ所で止まる。
*/
/** 人ごとの札。{ card, node, x, y, tx, ty }。x・y は札の真ん中 */
const people = new Map();
/** いま図にある線。{ line, path, hit, label } */
let drawnLines = [];
let frame = 0;
let lastTime = 0;
/** 全体の図で、マウスを載せている・キーで選んでいる人 */
let hoverId = null;
/** 引いている札。{ id, pointer, x, y, moved } */
let held = null;

/** 動きを減らす設定の PC では、動かさずにすぐ並べる */
function isStill() {
  return document.body.classList.contains("vscode-reduce-motion") ||
    (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
}

/** 絞り込みと詳細が重なるほど狭ければ、図の代わりに一覧を出す */
function applyWidth() {
  const width = document.body.clientWidth;
  // 裏に回っていて幅が無いときに、狭くなったと読まない
  if (!(width > 0)) return;
  // 両脇（210＋280）を開いても、図に360画素は残る幅から「広い」とする
  const next = width < 560 ? 0 : width < 850 ? 1 : 2;
  if (next === 2) sidesHidden = wideHidden;
  else if (next < room) sidesHidden = true;
  room = next;
  narrow = room === 0;
  document.body.classList.toggle("narrow", narrow);
  document.body.classList.toggle("tight", room === 1);
  document.body.classList.toggle("still", isStill());
  applySides();
}

/** 欄の大きさを拡張機能へ知らせる（並びはそちらが決める）。続けて変わる間は、落ち着いてから1回 */
let sizeTimer = 0;
let sentSize = "";
function reportSize(size) {
  if (narrow || !(size.w > 0) || !(size.h > 0)) return;
  const key = Math.round(size.w) + "x" + Math.round(size.h);
  if (key === sentSize) return;
  clearTimeout(sizeTimer);
  sizeTimer = setTimeout(function () {
    sentSize = key;
    post("size", { width: size.w, height: size.h });
  }, sentSize === "" ? 0 : 120);
}

const KIND_LABELS = [["family", "家族"], ["mentor", "師弟"], ["fellow", "仲間"], ["other", "そのほか"]];
function renderLegend() {
  for (const entry of KIND_LABELS) {
    const item = document.createElement("span");
    const mark = svgNode("svg", { viewBox: "0 0 18 8", "aria-hidden": "true" });
    mark.appendChild(svgNode("line", {
      x1: 0, y1: 4, x2: 18, y2: 4, "stroke-width": 3, class: "g-kind-" + entry[0],
    }));
    item.appendChild(mark);
    item.appendChild(document.createTextNode(entry[1]));
    el.legend.appendChild(item);
  }
}

function drawCard(card, node) {
  const group = svgNode("g", { class: "g-card in", tabindex: "0", role: "button" });
  group.dataset.id = card.id;
  group.setAttribute("aria-label", node.name + (node.who ? "、" + node.who : ""));
  group.appendChild(svgNode("rect", {
    class: "g-card-box", rx: 6, x: -card.width / 2, y: -card.height / 2, width: card.width, height: card.height,
  }));
  const step = card.fontSize * 1.3;
  const noteStep = card.note ? card.noteFontSize * 1.4 : 0;
  let y = -(card.nameLines.length * step + noteStep) / 2;
  for (const line of card.nameLines) {
    const text = svgNode("text", {
      class: "g-card-name", x: 0, y: y + step / 2, "text-anchor": "middle", "dominant-baseline": "central",
      "font-size": card.fontSize,
    });
    text.textContent = line;
    group.appendChild(text);
    y += step;
  }
  if (card.note) {
    const text = svgNode("text", {
      class: "g-card-note", x: 0, y: y + noteStep / 2, "text-anchor": "middle", "dominant-baseline": "central",
      "font-size": card.noteFontSize,
    });
    text.textContent = card.note;
    group.appendChild(text);
  }
  withTitle(group, nodeTitle(node));
  group.addEventListener("click", function () { post("center", { id: card.id }); });
  group.addEventListener("keydown", function (event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    post("center", { id: card.id });
  });
  function enter() { hover(card.id); }
  function leave() { hover(null); }
  group.addEventListener("mouseenter", enter);
  group.addEventListener("mouseleave", leave);
  group.addEventListener("focus", enter);
  group.addEventListener("blur", leave);
  return group;
}

function selectEdge(edge) {
  selectedEdge = { a: edge.a, b: edge.b };
  // 畳んでいても、押したからには中身が見たいはず。閉じれば元の広さへ戻る
  if (sidesHidden) {
    sideTemporary = true;
    applySides();
  }
  renderGraph();
  renderSide();
}

function drawLine(line, edge, layer, labelLayer) {
  const classes = ["g-edge", "in", "g-kind-" + line.kind];
  if (isProvisional(line.a) || isProvisional(line.b)) classes.push("g-provisional");
  if (selectedEdge && selectedEdge.a === edge.a && selectedEdge.b === edge.b) classes.push("g-selected");
  const drawn = { line: line, path: svgNode("polyline", { class: classes.join(" ") }), hit: null, label: null };
  layer.appendChild(drawn.path);
  // 押しやすいように、透明の太い線を重ねる。細い線は狙えない
  drawn.hit = svgNode("polyline", { class: "g-edge-hit" });
  withTitle(drawn.hit, edgeTitle(edge));
  drawn.hit.addEventListener("click", function () { selectEdge(edge); });
  layer.appendChild(drawn.hit);
  if (line.label) {
    const label = svgNode("g", { class: "g-line-label in" });
    label.appendChild(svgNode("rect", {
      class: "g-kind-" + line.kind, rx: line.label.height / 2,
      x: -line.label.width / 2, y: -line.label.height / 2, width: line.label.width, height: line.label.height,
    }));
    const text = svgNode("text", {
      x: 0, y: 0, "text-anchor": "middle", "dominant-baseline": "central", "font-size": line.label.fontSize,
    });
    text.textContent = line.label.text;
    label.appendChild(text);
    withTitle(label, edgeTitle(edge));
    label.addEventListener("click", function () { selectEdge(edge); });
    labelLayer.appendChild(label);
    drawn.label = label;
  }
  return drawn;
}

/** 札と線を、いまの場所に置く */
function placeAll() {
  for (const person of people.values()) {
    person.node.setAttribute("transform", "translate(" + person.x.toFixed(1) + " " + person.y.toFixed(1) + ")");
  }
  for (const drawn of drawnLines) {
    let points = drawn.line.points;
    if (data.mode === "ego") {
      const from = people.get(drawn.line.a);
      const to = people.get(drawn.line.b);
      if (!from || !to) continue;
      points = [from, to];
      if (drawn.label) {
        const at = drawn.line.label.at;
        drawn.label.setAttribute("transform", "translate(" +
          (from.x + (to.x - from.x) * at).toFixed(1) + " " + (from.y + (to.y - from.y) * at).toFixed(1) + ")");
      }
    }
    const text = points.map(function (point) { return point.x.toFixed(1) + "," + point.y.toFixed(1); }).join(" ");
    drawn.path.setAttribute("points", text);
    drawn.hit.setAttribute("points", text);
  }
}

/** 引いている札に当たる人を、横へよける。離れれば行き先へ戻る */
function makeRoom() {
  if (held === null || !held.moved) return;
  const own = people.get(held.id);
  if (!own) return;
  for (const other of people.values()) {
    if (other === own) continue;
    const dx = other.x - own.x;
    const dy = other.y - own.y;
    const ox = (own.card.width + other.card.width) / 2 + 6 - Math.abs(dx);
    const oy = (own.card.height + other.card.height) / 2 + 6 - Math.abs(dy);
    if (ox <= 0 || oy <= 0) continue;
    if (ox < oy) other.x += dx < 0 ? -ox : ox;
    else other.y += dy < 0 ? -oy : oy;
  }
}

function tick(now) {
  frame = 0;
  // 裏に回っていた間のぶんを1回で進めない
  const elapsed = Math.min(50, Math.max(1, now - lastTime));
  lastTime = now;
  const pull = 1 - Math.exp(-elapsed / 110);
  let moving = held !== null && held.moved;
  for (const person of people.values()) {
    if (held !== null && held.moved && held.id === person.card.id) continue;
    const dx = person.tx - person.x;
    const dy = person.ty - person.y;
    if (Math.abs(dx) < 0.4 && Math.abs(dy) < 0.4) {
      person.x = person.tx;
      person.y = person.ty;
      continue;
    }
    person.x += dx * pull;
    person.y += dy * pull;
    moving = true;
  }
  makeRoom();
  placeAll();
  if (moving) frame = requestAnimationFrame(tick);
}

function startMoving() {
  if (isStill() && held === null) {
    settle();
    return;
  }
  if (frame) return;
  lastTime = performance.now();
  frame = requestAnimationFrame(tick);
}

/** 動きを終わらせて、行き先に置く */
function settle() {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  held = null;
  for (const person of people.values()) {
    person.x = person.tx;
    person.y = person.ty;
  }
  placeAll();
}

function startCardDrag(event) {
  if (data.mode !== "ego" || !event.target.closest) return false;
  const node = event.target.closest(".g-card");
  if (!node) return false;
  held = { id: node.dataset.id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  return true;
}

function moveCard(event) {
  if (held === null || event.pointerId !== held.pointer) return false;
  if (!held.moved) {
    if (Math.abs(event.clientX - held.x) < DRAG_THRESHOLD && Math.abs(event.clientY - held.y) < DRAG_THRESHOLD) return true;
    held.moved = true;
    try {
      el.graph.setPointerCapture(event.pointerId);
    } catch (error) {
      // 捕まえられなくても、欄の中で動かすぶんには困らない
    }
    el.graph.classList.add("dragging");
  }
  const person = people.get(held.id);
  const rect = el.canvas.getBoundingClientRect();
  if (person && viewBox !== null && rect.width > 0) {
    person.x = viewBox.x + ((event.clientX - rect.left) * viewBox.w) / rect.width;
    person.y = viewBox.y + ((event.clientY - rect.top) * viewBox.h) / rect.height;
  }
  startMoving();
  return true;
}

function dropCard(event) {
  if (held === null || event.pointerId !== held.pointer) return false;
  if (held.moved) dragMoved = true;
  held = null;
  el.graph.classList.remove("dragging");
  startMoving();
  return true;
}

/** 全体の図で人に載せたら、その人の線だけを出す */
function hover(id) {
  if (!data || data.mode === "ego" || hoverId === id) return;
  hoverId = id;
  showHover();
}

function showHover() {
  const layer = document.getElementById("lines");
  if (!layer || data.mode === "ego") return;
  layer.replaceChildren();
  drawnLines = [];
  const linked = new Set();
  if (hoverId !== null) {
    for (const line of data.scene.lines) {
      if (line.a !== hoverId && line.b !== hoverId) continue;
      const edge = findEdge(line.a, line.b);
      if (!edge) continue;
      drawnLines.push(drawLine(line, edge, layer, layer));
      linked.add(line.a === hoverId ? line.b : line.a);
    }
  }
  for (const person of people.values()) {
    person.node.classList.toggle("g-picked", linked.has(person.card.id) || person.card.id === hoverId);
  }
  placeAll();
  el.legend.style.visibility = hoverId === null ? "hidden" : "visible";
  const node = hoverId === null ? null : nodeById(hoverId);
  el.status.textContent = node
    ? node.name + (node.who ? "（" + node.who + "）" : "") + "：関係のある人 " + linked.size + "人"
    : "人を押すと、その人が中心の図へ移ります";
}

function renderGraph() {
  if (!data) return;
  const scene = data.scene;
  const root = el.graph;

  if (data.graph.nodes.length === 0) {
    root.replaceChildren();
    people.clear();
    drawnLines = [];
    el.empty.textContent = data.emptyMessage;
    el.empty.style.display = "block";
    root.style.display = "none";
    el.zoom.style.display = "none";
    el.status.textContent = "";
    return;
  }
  el.empty.style.display = "none";
  root.style.display = "block";
  el.zoom.style.display = "flex";

  const focused = document.activeElement && document.activeElement.closest
    ? document.activeElement.closest(".g-card") : null;
  const focusedId = focused ? focused.dataset.id : null;
  const before = new Map(people);
  people.clear();
  drawnLines = [];
  held = null;
  root.replaceChildren();
  const svg = svgNode("g", { id: "scene" });
  root.appendChild(svg);

  for (const box of scene.frames) {
    svg.appendChild(svgNode("rect", {
      class: "g-frame in", rx: 8, x: box.x, y: box.y, width: box.width, height: box.height,
    }));
    const title = svgNode("text", {
      class: "g-frame-title in", x: box.x + 10, y: box.y + box.titleHeight / 2, "dominant-baseline": "central",
      "font-size": box.fontSize,
    });
    title.textContent = box.title;
    withTitle(title, box.fullTitle);
    svg.appendChild(title);
  }
  const lineLayer = svgNode("g", { id: "lines" });
  const cardLayer = svgNode("g", {});
  const labelLayer = svgNode("g", {});
  svg.appendChild(lineLayer);
  svg.appendChild(cardLayer);
  svg.appendChild(labelLayer);

  if (data.mode === "ego") {
    for (const line of scene.lines) {
      const edge = findEdge(line.a, line.b) || findEdge(line.b, line.a);
      if (edge) drawnLines.push(drawLine(line, edge, lineLayer, labelLayer));
    }
  }

  const keyword = el.search.value.trim();
  let found = 0;
  for (const card of scene.cards) {
    const node = nodeById(card.id);
    if (!node) continue;
    const drawn = drawCard(card, node);
    drawn.classList.add("g-weight" + card.weight);
    if (card.provisional) drawn.classList.add("g-provisional");
    if (data.mode === "ego") drawn.classList.add("g-" + card.role);
    if (keyword && node.name.indexOf(keyword) !== -1) {
      drawn.classList.add("g-found");
      found++;
    }
    const tx = card.x + card.width / 2;
    const ty = card.y + card.height / 2;
    const old = before.get(card.id);
    if (old) drawn.classList.remove("in");
    people.set(card.id, { card: card, node: drawn, x: old ? old.x : tx, y: old ? old.y : ty, tx: tx, ty: ty });
    cardLayer.appendChild(drawn);
  }
  if (scene.more) {
    const more = svgNode("g", { class: "g-card g-far in", tabindex: "0", role: "button" });
    more.setAttribute("transform", "translate(" + scene.more.x + " " + scene.more.y + ")");
    more.appendChild(svgNode("rect", {
      class: "g-card-box", rx: 6, x: 0, y: 0, width: scene.more.width, height: scene.more.height,
    }));
    const text = svgNode("text", {
      class: "g-card-name", x: scene.more.width / 2, y: scene.more.height / 2, "text-anchor": "middle",
      "dominant-baseline": "central", "font-size": scene.more.fontSize,
    });
    text.textContent = "ほか" + scene.more.count + "人";
    more.appendChild(text);
    withTitle(more, "全体図へ戻ります");
    more.addEventListener("click", function () { post("all"); });
    more.addEventListener("keydown", function (event) {
      if (event.key === "Enter") post("all");
    });
    cardLayer.appendChild(more);
  }

  if (data.mode === "ego") {
    hoverId = null;
    el.legend.style.visibility = "visible";
    el.status.textContent = "線の上の言葉を押すと、お互いから見た関係が出ます";
  } else {
    if (hoverId !== null && !people.has(hoverId)) hoverId = null;
    showHover();
  }
  startMoving();
  if (focusedId !== null && people.has(focusedId)) people.get(focusedId).node.focus({ preventScroll: true });

  el.searchNote.textContent = keyword
    ? (found > 0 ? found + "人が当たりました" : "当たる人が居ません")
    : "";

  // 描き直しても見ている範囲は変えない（名前で探すたびに全体へ戻ると、
  // 寄せて探していた所を見失う）。戻すのは図そのものが変わったときだけ
  contentBox = measureContent();
  if (viewBox === null || followFit) {
    fitToCanvas();
  } else {
    canvasSize = measureCanvas();
    fitBox = fitViewBox(contentBox, canvasSize, FIT_MARGIN);
    applyViewBox();
  }
}

/* ── 狭い欄の、上下に回す一覧（作者の答え 2026-12-29、D0171）── */
const WHEEL_ROW = 52;
let wheelAt = 0;
let wheelKey = "";
let wheelDrag = null;
let wheelMoved = false;
let wheelTime = 0;

function renderWheel() {
  const wheel = data.wheel;
  const center = wheel ? nodeById(wheel.centerId) : null;
  const key = JSON.stringify([wheel && wheel.centerId, wheel && wheel.items]);
  if (key !== wheelKey) {
    wheelKey = key;
    wheelAt = 0;
    el.wheelRows.replaceChildren();
    (wheel ? wheel.items : []).forEach(function (item, index) {
      const row = document.createElement("button");
      row.className = "wheel-row";
      row.tabIndex = -1;
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = nameOf(item.id);
      const word = document.createElement("span");
      word.className = "wheel-word";
      word.textContent = item.word;
      row.appendChild(who);
      row.appendChild(word);
      row.addEventListener("click", function () {
        if (!wheelMoved) turnWheel(index - wheelAt);
      });
      el.wheelRows.appendChild(row);
    });
  }
  el.wheelName.textContent = center ? center.name : "";
  el.wheelSub.textContent = center
    ? [center.who, center.affiliation, "相手 " + wheel.items.length + "人"].filter(Boolean).join("・")
    : "";
  const single = !wheel || wheel.order.length < 2;
  el.wheelPrev.disabled = single;
  el.wheelNext.disabled = single;
  placeWheel();
}

function placeWheel() {
  const items = data && data.wheel ? data.wheel.items : [];
  wheelAt = Math.max(0, Math.min(items.length - 1, wheelAt));
  Array.prototype.forEach.call(el.wheelRows.children, function (row, index) {
    const away = index - wheelAt;
    const far = Math.abs(away);
    row.style.transform = "translateY(" + (110 + away * WHEEL_ROW) + "px) scale(" + (far ? Math.max(0.76, 0.94 - far * 0.07) : 1) + ")";
    row.style.opacity = far > 2 ? "0" : String(1 - far * 0.3);
    row.classList.toggle("on", away === 0);
  });
  el.wheelDetail.replaceChildren();
  const item = items[wheelAt];
  el.wheelGo.disabled = !item;
  if (!item) {
    el.wheelDetail.textContent = data && data.wheel ? "関係も呼称も見つかりません。" : (data ? data.emptyMessage : "");
    return;
  }
  const centerId = data.wheel.centerId;
  const edge = findEdge(centerId, item.id) || findEdge(item.id, centerId);
  const node = nodeById(item.id);
  const facts = [node.who, node.affiliation, node.provisional ? "資料に結べない相手" : node.chapterCount + "話に登場"];
  el.wheelDetail.appendChild(sideRow(node.name + "：" + facts.filter(Boolean).join("・")));
  if (!edge) return;
  for (const pair of [[centerId, item.id], [item.id, centerId]]) {
    const words = wordsFrom(edge, pair[0], "relation");
    if (words.length > 0) {
      el.wheelDetail.appendChild(sideRow(
        nameOf(pair[0]) + " から見て、" + nameOf(pair[1]) + " は" +
          words.map(function (word) { return "「" + word + "」"; }).join("")
      ));
    }
  }
  if (data.filter.kinds.indexOf("address") !== -1) {
    for (const text of addressPairRows(edge, centerId, nameOf(centerId), nameOf(item.id), limitedUpTo())) {
      el.wheelDetail.appendChild(sideRow(text));
    }
  }
}

function turnWheel(step) {
  wheelAt += step;
  placeWheel();
}
function turnCenter(step) {
  if (!data || !data.wheel || data.wheel.order.length === 0) return;
  const order = data.wheel.order;
  const at = order.indexOf(data.wheel.centerId);
  post("center", { id: order[(at + step + order.length) % order.length] });
}
function goWheel() {
  const item = data && data.wheel ? data.wheel.items[wheelAt] : null;
  if (item) post("center", { id: item.id });
}
el.wheelPrev.addEventListener("click", function () { turnCenter(-1); });
el.wheelNext.addEventListener("click", function () { turnCenter(1); });
el.wheelGo.addEventListener("click", goWheel);
el.wheelRows.addEventListener("pointerdown", function (event) {
  wheelDrag = event.clientY;
  wheelMoved = false;
});
window.addEventListener("pointermove", function (event) {
  if (wheelDrag === null) return;
  const steps = Math.trunc((event.clientY - wheelDrag) / 32);
  if (steps === 0) return;
  wheelMoved = true;
  wheelDrag += steps * 32;
  turnWheel(-steps);
});
function endWheelDrag() { wheelDrag = null; }
window.addEventListener("pointerup", endWheelDrag);
window.addEventListener("pointercancel", endWheelDrag);
el.wheelRows.addEventListener("wheel", function (event) {
  event.preventDefault();
  // 1回の回しで続けて届くので、間を空けて1つずつ送る
  if (event.deltaY === 0 || Date.now() - wheelTime < 90) return;
  wheelTime = Date.now();
  turnWheel(event.deltaY > 0 ? 1 : -1);
}, { passive: false });
el.wheelRows.addEventListener("keydown", function (event) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    turnWheel(event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    goWheel();
  }
});

function isProvisional(id) {
  const node = nodeById(id);
  return Boolean(node && node.provisional);
}

function findEdge(a, b) {
  for (const edge of data.graph.edges) {
    if (edge.a === a && edge.b === b) return edge;
  }
  return null;
}

/*
  ── 呼び合い（作者の要望、2026-10-03「人物相関図の説明に呼び合いも必要です」）──
  2人が互いを何と呼ぶかを、片方ずつではなく対で見せる。片方しか記録が
  無いときは「記録なし」と書く——1行だけ出すと、もう片方が抜けているのか
  見落としなのかが読めない。
  届いた辺は、第N話までの絞り込みを拡張機能側で済ませてある（呼び方は
  firstChapter が第N話までのものだけ）。ここは並べ方を決めるだけ。
  test/unit/views/relationGraphPanelHtml.test.ts がこの区切りを切り出して呼ぶ。
*/
/* pairs:start */
/** fromId から toId へ向かう言葉を、関係と呼び方に分けて集める */
function wordsFrom(edge, fromId, kind) {
  const out = [];
  for (const label of edge.labels) {
    if (label.kind === kind && label.from === fromId) out.push(label.text);
  }
  return out;
}

function otherEnd(edge, id) {
  return edge.a === id ? edge.b : edge.a;
}

/**
 * 呼び合いの2行。先に fromId から、次に相手から。
 * upTo は「第N話まで」に絞っているときの N（絞っていなければ null）。
 * どちらにも無ければ1行で済ませる（2行とも「記録なし」は読みにくい）
 */
function addressPairRows(edge, fromId, fromName, toName, upTo) {
  const toId = otherEnd(edge, fromId);
  const forward = wordsFrom(edge, fromId, "address");
  const backward = wordsFrom(edge, toId, "address");
  if (forward.length === 0 && backward.length === 0) {
    return [upTo === null
      ? "どちらからの呼び方も記録なし"
      : "どちらからの呼び方も第" + upTo + "話までに記録なし"];
  }
  function row(speaker, listener, words) {
    if (words.length === 0) {
      return upTo === null
        ? "（" + speaker + "からの呼び方は記録なし）"
        : "（" + speaker + "からの呼び方は第" + upTo + "話までに記録なし）";
    }
    return speaker + "は" + listener + "を" +
      words.map(function (word) { return "『" + word + "』"; }).join("") + "と呼ぶ";
  }
  return [row(fromName, toName, forward), row(toName, fromName, backward)];
}

/**
 * 「つながっている人」に置く、全部を並べたラベル。fromId から見て
 * →（fromId から相手へ）／←（相手から fromId へ）の対にする。
 * 関係はそのまま、呼び方は『』で囲む。
 * 図には使わない。図の線の上には、core の lineWord が選んだ1語だけを書く
 */
function pairLabel(edge, fromId) {
  const toId = otherEnd(edge, fromId);
  function half(id) {
    const relations = wordsFrom(edge, id, "relation");
    const addresses = wordsFrom(edge, id, "address");
    return relations.join("・") +
      addresses.map(function (word) { return "『" + word + "』"; }).join("");
  }
  const forward = half(fromId);
  const backward = half(toId);
  return "→" + (forward || "（記録なし）") + "／←" + (backward || "（記録なし）");
}
/* pairs:end */

/** 第N話までに絞っているときの N。最終話までなら null */
function limitedUpTo() {
  if (!data || data.lastChapter <= 0) return null;
  const upTo = data.filter.upToChapter;
  return upTo < data.lastChapter ? upTo : null;
}

function nodeTitle(node) {
  const lines = [node.name];
  if (node.affiliation) lines.push("所属：" + node.affiliation);
  if (node.provisional) {
    // 結べない理由は2通りある（資料に居ない／同じ名前が複数いる）。
    // 片方だけを書くと、居る人を「居ません」と言い切ることになる
    lines.push(
      "資料の人物に結べませんでした（名前が当たらないか、同じ名前が複数あります）"
    );
  } else {
    lines.push("登場話数：" + node.chapterCount);
  }
  return lines.join("\\n");
}

function heading(text) {
  const node = document.createElement("h3");
  node.textContent = text;
  return node;
}

function renderSide() {
  el.side.replaceChildren();
  if (!data) return;

  if (selectedEdge) {
    const edge = findEdge(selectedEdge.a, selectedEdge.b);
    if (edge) {
      const title = document.createElement("h2");
      title.textContent = nameOf(edge.a) + " と " + nameOf(edge.b);
      el.side.appendChild(title);
      appendLabels(edge, "relation", "関係");
      // 呼称を出さない絞り込みのときは、呼び合いの見出しごと出さない
      // （呼称が無いのではなく、見せていないだけなので「記録なし」と書けない）
      if (data.filter.kinds.indexOf("address") !== -1) {
        el.side.appendChild(heading("呼び合い"));
        const rows = addressPairRows(
          edge, edge.a, nameOf(edge.a), nameOf(edge.b), limitedUpTo()
        );
        for (const text of rows) el.side.appendChild(sideRow(text));
      }
      const close = document.createElement("button");
      close.textContent = "選択を外す";
      close.addEventListener("click", function () {
        selectedEdge = null;
        sideTemporary = false;
        applySides();
        renderGraph();
        renderSide();
      });
      el.side.appendChild(close);
      return;
    }
    selectedEdge = null;
  }

  if (data.mode === "ego" && data.centerId) {
    const center = nodeById(data.centerId);
    const title = document.createElement("h2");
    title.textContent = center ? center.name : data.centerName;
    el.side.appendChild(title);
    if (center && center.who) el.side.appendChild(sideRow(center.who));
    if (center && center.affiliation) {
      el.side.appendChild(sideRow("所属：" + center.affiliation));
    }
    if (center && !center.provisional) {
      el.side.appendChild(sideRow("登場話数：" + center.chapterCount));
    }
    el.side.appendChild(heading("つながっている人"));
    const centerName = center ? center.name : data.centerName;
    el.side.appendChild(sideRow(
      "→は" + centerName + "から相手へ、←は相手から" + centerName + "へ。『』は呼び方です。" +
        "図の線の上には、" + centerName + "から見た関係を1つだけ書きます（無いときは←を付けて相手から見た関係）。" +
        "全部はこの一覧か、線を押すと確認できます。"
    ));
    // 置き場が無くて線の上の言葉を省いたとき（相手のとても多い人）。省いたことを黙らない
    const omitted = Number(data.scene.omittedLabels) || 0;
    if (omitted > 0) {
      el.side.appendChild(sideRow(
        "図が混んでいるため、" + omitted + "本は線の上の言葉を省いています。この一覧か、線を押すと確認できます。"
      ));
    }
    const neighbours = neighboursOf(data.centerId);
    if (neighbours.length === 0) {
      el.side.appendChild(sideRow("関係も呼称も見つかりません。"));
    }
    for (const entry of neighbours) {
      const row = document.createElement("div");
      row.className = "side-row";
      const link = document.createElement("button");
      link.className = "person-link";
      link.textContent = nameOf(entry.id);
      link.addEventListener("click", function () {
        post("center", { id: entry.id });
      });
      row.appendChild(link);
      row.appendChild(document.createTextNode(" " + pairLabel(entry.edge, data.centerId)));
      el.side.appendChild(row);
    }
    return;
  }

  const title = document.createElement("h2");
  title.textContent = "この図について";
  el.side.appendChild(title);
  el.side.appendChild(sideRow("人物 " + data.graph.nodes.length + "人"));
  el.side.appendChild(sideRow("つながり " + data.graph.edges.length + "本"));
  el.side.appendChild(
    sideRow("人にマウスを載せると、その人の線が出ます。人を押すと、その人が中心の図へ移り、線の上に関係が出ます。")
  );
  el.side.appendChild(heading("呼び合いの見方"));
  el.side.appendChild(
    sideRow(
      "2人が互いを何と呼ぶかを「AはBを『〇〇』と呼ぶ／BはAを『△△』と呼ぶ」の対で並べます。" +
        "片方しか記録が無いときは「（Bからの呼び方は記録なし）」と出します。"
    )
  );
  el.side.appendChild(
    sideRow(
      "第N話までに絞っているときは、その話までに使い始めた呼び方だけを出します。"
    )
  );
}

function sideRow(text) {
  const row = document.createElement("div");
  row.className = "side-row";
  row.textContent = escapeText(text);
  return row;
}

function appendLabels(edge, kind, caption) {
  const labels = edge.labels.filter(function (label) { return label.kind === kind; });
  if (labels.length === 0) return;
  el.side.appendChild(heading(caption));
  for (const label of labels) {
    el.side.appendChild(sideRow(describeLabel(label)));
  }
}

function neighboursOf(id) {
  const out = [];
  for (const edge of data.graph.edges) {
    if (edge.a === id) out.push({ id: edge.b, edge: edge });
    else if (edge.b === id) out.push({ id: edge.a, edge: edge });
  }
  return out;
}

/*
  ── 拡大・縮小と移動の計算 ──────────────────────────────
  core/relationGraphViewport.ts の写し（このスクリプトは TypeScript を
  読めない）。離れていないことは test/unit/cross/relationGraphViewportCopy.test.ts
  が同じ入力で比べて見張る。直すときは core と両方を直す。
*/
/* viewport:start */
const ZOOM_LIMITS = ${JSON.stringify(ZOOM_LIMITS)};
const WHEEL_SENSITIVITY = 0.002;
const WHEEL_LINE_PX = 40;
const WHEEL_PAGE_PX = 800;

function fitViewBox(content, canvas, margin) {
  const w = content.w + margin * 2;
  const h = content.h + margin * 2;
  if (!(canvas.w > 0) || !(canvas.h > 0)) {
    return { x: content.x - margin, y: content.y - margin, w: w, h: h };
  }
  const unit = Math.max(w / canvas.w, h / canvas.h);
  const vw = canvas.w * unit;
  const vh = canvas.h * unit;
  return {
    x: content.x - margin - (vw - w) / 2,
    y: content.y - margin - (vh - h) / 2,
    w: vw,
    h: vh,
  };
}

function zoomOf(vb, fit) {
  if (!(vb.w > 0)) return 1;
  return fit.w / vb.w;
}

function zoomViewBoxAt(vb, factor, pointer, canvas, fit) {
  if (!(canvas.w > 0) || !(canvas.h > 0) || !(factor > 0)) return vb;
  const current = zoomOf(vb, fit);
  const target = Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, current * factor));
  if (Math.abs(target - current) < 1e-9) return vb;
  const w = fit.w / target;
  const h = (w * canvas.h) / canvas.w;
  const gx = vb.x + (pointer.x * vb.w) / canvas.w;
  const gy = vb.y + (pointer.y * vb.h) / canvas.h;
  return {
    x: gx - (pointer.x * w) / canvas.w,
    y: gy - (pointer.y * h) / canvas.h,
    w: w,
    h: h,
  };
}

function wheelZoomFactor(deltaY, deltaMode) {
  const unit = deltaMode === 1 ? WHEEL_LINE_PX : deltaMode === 2 ? WHEEL_PAGE_PX : 1;
  const delta = (Number(deltaY) || 0) * unit;
  if (delta === 0) return 1;
  return Math.exp(-delta * WHEEL_SENSITIVITY);
}

function clampViewBoxToContent(vb, content) {
  const cx = vb.x + vb.w / 2;
  const cy = vb.y + vb.h / 2;
  const nx = Math.min(content.x + content.w, Math.max(content.x, cx));
  const ny = Math.min(content.y + content.h, Math.max(content.y, cy));
  if (nx === cx && ny === cy) return vb;
  return { x: nx - vb.w / 2, y: ny - vb.h / 2, w: vb.w, h: vb.h };
}

function panViewBox(vb, dx, dy, canvas, content) {
  if (!(canvas.w > 0) || !(canvas.h > 0)) return vb;
  return clampViewBoxToContent(
    {
      x: vb.x - (dx * vb.w) / canvas.w,
      y: vb.y - (dy * vb.h) / canvas.h,
      w: vb.w,
      h: vb.h,
    },
    content
  );
}

function resizeViewBox(vb, before, after) {
  if (!(before.w > 0) || !(after.w > 0) || !(after.h > 0)) return vb;
  const unit = vb.w / before.w;
  const w = after.w * unit;
  const h = after.h * unit;
  const cx = vb.x + vb.w / 2;
  const cy = vb.y + vb.h / 2;
  return { x: cx - w / 2, y: cy - h / 2, w: w, h: h };
}
/* viewport:end */

/** 外周の名前が縁に貼り付かないための余白（図の単位） */
const FIT_MARGIN = 12;
/** ボタンとキーで1回に変える倍率 */
const ZOOM_STEP = 1.25;
/** これより動いたら「引いた」とみなし、点や線を押したことにしない（画素） */
const DRAG_THRESHOLD = 4;

/** 欄の大きさ。背面のタブでは0になる（そのときは計算を進めない） */
function measureCanvas() {
  const rect = el.canvas.getBoundingClientRect();
  return { w: rect.width, h: rect.height };
}

/** 図の全体。置き方は札の大きさまで決まっているので、測らずに分かる */
function measureContent() {
  return { x: 0, y: 0, w: data.scene.width, h: data.scene.height };
}

/** 欄よりずっと縦に長い図か（人の多い作品）。全体を合わせると字が読めない大きさになる */
const TALL_RATIO = 1.3;

/**
 * 開いたときに見せる範囲。縦に長い図は、幅に合わせて字の読める大きさで出す
 * （中心の図なら中心の人が真ん中、全体の図なら上から）
 */
function startView() {
  if (fitBox === null || contentBox === null || !(canvasSize.w > 0)) return fitBox;
  const w = contentBox.w + FIT_MARGIN * 2;
  const h = (w * canvasSize.h) / canvasSize.w;
  if (contentBox.h + FIT_MARGIN * 2 <= h * TALL_RATIO) return fitBox;
  let middle = h / 2 - FIT_MARGIN;
  if (data.mode === "ego") {
    for (const card of data.scene.cards) {
      if (card.role === "center") middle = card.y + card.height / 2;
    }
  }
  return { x: -FIT_MARGIN, y: middle - h / 2, w: w, h: h };
}

function applyViewBox() {
  if (viewBox === null || fitBox === null) return;
  el.graph.setAttribute(
    "viewBox",
    viewBox.x + " " + viewBox.y + " " + viewBox.w + " " + viewBox.h
  );
  el.zoomValue.textContent = Math.round(zoomOf(viewBox, fitBox) * 100) + "%";
  const zoom = zoomOf(viewBox, fitBox);
  el.zoomIn.disabled = zoom >= ZOOM_LIMITS.max - 1e-6;
  el.zoomOut.disabled = zoom <= ZOOM_LIMITS.min + 1e-6;
}

/** 欄の大きさに図がちょうど収まる倍率へ。whole が無ければ、開いたときの見せ方にする */
function fitToCanvas(whole) {
  if (!data || contentBox === null) return;
  canvasSize = measureCanvas();
  fitBox = fitViewBox(contentBox, canvasSize, FIT_MARGIN);
  viewBox = whole ? fitBox : startView();
  followFit = true;
  applyViewBox();
}

/** 欄の中の点（画素）を中心に、倍率を factor 倍する */
function zoomBy(factor, pointer) {
  if (viewBox === null || fitBox === null) return;
  const next = zoomViewBoxAt(viewBox, factor, pointer, canvasSize, fitBox);
  viewBox = clampViewBoxToContent(next, contentBox);
  followFit = false;
  applyViewBox();
}

function zoomAtCenter(factor) {
  zoomBy(factor, { x: canvasSize.w / 2, y: canvasSize.h / 2 });
}

function graphShown() {
  return Boolean(data) && data.graph.nodes.length > 0 && viewBox !== null;
}

el.zoomIn.addEventListener("click", function () { zoomAtCenter(ZOOM_STEP); });
el.zoomOut.addEventListener("click", function () { zoomAtCenter(1 / ZOOM_STEP); });
el.zoomFit.addEventListener("click", function () { fitToCanvas(true); });

/*
  ホイール。
  - Ctrl（Mac は Cmd）＋ホイール：マウスの位置を中心に拡大・縮小。
    トラックパッドのピンチも、Chromium では Ctrl 付きの wheel で届くので
    ここで一緒に効く。既定を止めないと VS Code 全体の拡大へ渡る
  - 素のホイール：図を動かす（縦。Shift を押すと横。トラックパッドの
    2本指は縦横そのまま）。欄にはもうスクロールが無いので、回しても
    何も起きないより、地図と同じく図が動くほうが迷わない
  受け身（passive）扱いだと既定を止められないので明示する。
*/
el.canvas.addEventListener(
  "wheel",
  function (event) {
    if (!graphShown()) return;
    event.preventDefault();
    const rect = el.canvas.getBoundingClientRect();
    if (event.ctrlKey || event.metaKey) {
      zoomBy(wheelZoomFactor(event.deltaY, event.deltaMode), {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
      return;
    }
    const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
    let dx = (Number(event.deltaX) || 0) * unit;
    let dy = (Number(event.deltaY) || 0) * unit;
    if (event.shiftKey && dx === 0) {
      dx = dy;
      dy = 0;
    }
    // 下へ回すと、ページを下へ送るのと同じく図は上へ動く
    viewBox = panViewBox(viewBox, -dx, -dy, canvasSize, contentBox);
    followFit = false;
    applyViewBox();
  },
  { passive: false }
);

/*
  ドラッグで図を動かす。
  点や線を押す操作を壊さないよう、少し（DRAG_THRESHOLD）動くまでは何も
  しない。動いたら「引いた」とし、離したあとに来る click を握りつぶす
  ——動かしただけで中心の人物が替わると、寄せた所から別の図へ飛ばされる。
  マウスの戻る・進むボタン（3・4）は上の mousedown が受けるので、左ボタン
  だけを見る。
*/
let drag = null;
let dragMoved = false;

el.graph.addEventListener("pointerdown", function (event) {
  dragMoved = false;
  if (event.button !== 0 || !graphShown()) return;
  // 中心の図の札は、札だけを引いて動かせる（離すと戻る）。図は動かさない
  if (startCardDrag(event)) return;
  drag = {
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    start: viewBox,
    moving: false,
  };
});

el.graph.addEventListener("pointermove", function (event) {
  if (moveCard(event)) return;
  if (drag === null || event.pointerId !== drag.id) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  if (!drag.moving) {
    if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
    drag.moving = true;
    // 引き始めてから捕まえる。押した直後に捕まえると、ただのクリックも
    // 図そのもの宛てになり、点や線の click が届かなくなる
    try {
      el.graph.setPointerCapture(event.pointerId);
    } catch (error) {
      // 捕まえられなくても、欄の中で動かすぶんには困らない
    }
    el.graph.classList.add("dragging");
  }
  viewBox = panViewBox(drag.start, dx, dy, canvasSize, contentBox);
  followFit = false;
  applyViewBox();
});

function endDrag(event) {
  if (dropCard(event)) return;
  if (drag === null || event.pointerId !== drag.id) return;
  if (drag.moving) dragMoved = true;
  drag = null;
  el.graph.classList.remove("dragging");
}
el.graph.addEventListener("pointerup", endDrag);
el.graph.addEventListener("pointercancel", endDrag);

// 引いたあとの click は、点にも線にも届かせない（捕獲の段で止める）
el.graph.addEventListener(
  "click",
  function (event) {
    if (!dragMoved) return;
    dragMoved = false;
    event.stopPropagation();
    event.preventDefault();
  },
  true
);

/*
  キー。原稿エディターの字の大きさ（Ctrl+＋／－／0）と同じ形にする。
  日本語の配列では「＋」が「;」の Shift 側にあるので、; = + を「大きく」。
  名前で探す欄やつまみで打っているあいだは、そちらに任せる
*/
document.addEventListener(
  "keydown",
  function (event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (!graphShown()) return;
    const target = event.target;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    const key = event.key;
    const code = event.code;
    if (key === "+" || key === "=" || key === ";" || code === "NumpadAdd") {
      event.preventDefault();
      event.stopPropagation();
      zoomAtCenter(ZOOM_STEP);
      return;
    }
    if (key === "-" || key === "_" || code === "NumpadSubtract") {
      event.preventDefault();
      event.stopPropagation();
      zoomAtCenter(1 / ZOOM_STEP);
      return;
    }
    if (!event.shiftKey && (key === "0" || code === "Numpad0")) {
      event.preventDefault();
      event.stopPropagation();
      fitToCanvas(true);
    }
  },
  true
);

/*
  欄の大きさが変わったとき（窓の大きさ・「図を広く」・脇の詳細の仮出し）。
  全体を合わせているあいだは合わせ直し、手で寄せているあいだは寄せ具合と
  見ている真ん中を保つ。
*/
if (typeof ResizeObserver === "function") {
  new ResizeObserver(function () {
    const next = measureCanvas();
    reportSize(next);
    if (!graphShown()) return;
    if (!(next.w > 0) || !(next.h > 0)) return;
    if (followFit) {
      fitToCanvas();
      return;
    }
    viewBox = resizeViewBox(viewBox, canvasSize, next);
    canvasSize = next;
    fitBox = fitViewBox(contentBox, canvasSize, FIT_MARGIN);
    applyViewBox();
  }).observe(el.canvas);
}

/**
 * どの図を見ているかの鍵。同じ図が届き直しただけ（資料の保存で引き直した
 * とき）なら、寄せていた所を保つ。全体図か個人中心図か・中心の人・
 * 絞り込み・2次の有無のどれかが変われば、別の図として「全体を合わせる」へ
 */
function viewKeyOf(next) {
  return JSON.stringify([
    next.mode,
    next.mode === "ego" ? next.centerId : null,
    next.filter,
  ]);
}

/**
 * 図の見た目の規則を集める。
 *
 * 書き出したSVGはこのページの外で開かれるので、規則を持って行かないと
 * 色も太さも失われる。写しを作らずに済むよう、いま効いている規則から
 * 集める（class の頭が g- のものが図の規則）。
 */
function svgCss() {
  const out = [];
  for (const sheet of document.styleSheets) {
    let rules = null;
    try {
      rules = sheet.cssRules;
    } catch (error) {
      continue;
    }
    if (!rules) continue;
    for (const rule of rules) {
      if (rule.selectorText && rule.selectorText.indexOf(".g-") !== -1) {
        out.push(rule.cssText);
      }
    }
  }
  return out.join("\\n");
}

/**
 * いま見えている図をSVGの文字列にして、拡張機能へ渡す。
 *
 * 色はVS Codeのテーマ変数で書いてあるので、そのまま出すと外では
 * 何色にもならない。書き出すときだけ、いまの値に置き換えて埋め込む。
 */
function exportSvg() {
  // 動いている途中や、引いている途中の形で書き出さない
  settle();
  const clone = el.graph.cloneNode(true);
  const computed = getComputedStyle(document.body);
  const names = [
    "--novelai-character",
    "--novelai-organization",
    "--vscode-foreground",
    "--vscode-descriptionForeground",
    "--vscode-panel-border",
    "--vscode-editor-background",
    "--vscode-focusBorder",
    "--vscode-charts-yellow",
  ];
  const variables = [];
  for (const name of names) {
    const value = computed.getPropertyValue(name).trim();
    if (value) variables.push(name + ": " + value + ";");
  }
  const style = document.createElementNS(SVG_NS, "style");
  style.textContent = "svg { " + variables.join(" ") +
    " background: var(--vscode-editor-background); }\\n" + svgCss();
  clone.insertBefore(style, clone.firstChild);
  clone.setAttribute("xmlns", SVG_NS);
  // 拡大して見ていても、書き出すのは図の全体（いま見えている切り抜きではない）。
  // 画面では欄いっぱいに広げているので、外で開いたときの大きさも付け直す
  const whole = contentBox !== null ? contentBox : {
    x: 0, y: 0, w: data.scene.width, h: data.scene.height,
  };
  const full = fitViewBox(whole, { w: 0, h: 0 }, FIT_MARGIN);
  clone.setAttribute("viewBox", full.x + " " + full.y + " " + full.w + " " + full.h);
  clone.setAttribute("width", String(Math.ceil(full.w)));
  clone.setAttribute("height", String(Math.ceil(full.h)));
  clone.removeAttribute("class");
  clone.removeAttribute("style");
  post("export", { svg: new XMLSerializer().serializeToString(clone) });
}

window.addEventListener("message", function (event) {
  const message = event.data;
  if (!message) return;
  if (message.type === "graph") {
    // 中心や絞り込みが変わると、選んでいた線は図に無いことがある
    data = message.data;
    // 別の図になったら「全体を合わせる」から（開いたとき・絞り込みを
    // 変えたとき・中心を替えたとき）。描き終えてから測るので、ここでは印だけ
    const key = viewKeyOf(data);
    if (key !== viewKey) {
      viewKey = key;
      followFit = true;
    }
    if (selectedEdge && !findEdge(selectedEdge.a, selectedEdge.b)) {
      selectedEdge = null;
      sideTemporary = false;
    }
    render();
  }
});

// 前回の畳み方を戻す。図の中身は拡張機能から届くが、脇の畳み方は画面側の好み
const savedState = vscode.getState();
if (savedState && typeof savedState.sidesHidden === "boolean") wideHidden = savedState.sidesHidden;
// 決めたことが無ければ、狭い欄では畳んで始める（両脇だけで490画素を取る）
else wideHidden = document.body.clientWidth < 1000;
applyWidth();
window.addEventListener("resize", applyWidth);
renderLegend();
reportSize(measureCanvas());

// HTMLを流し込んだ直後は受け手がまだ居ない。準備ができたと伝えてから送ってもらう
post("ready");
</script>
</body>
</html>`;
}
