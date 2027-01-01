import { TERM_COLORS } from "../core/termColors";
import { reportFocusWithoutPointerScript } from "./focusReportScript";

/**
 * 場所の略図の画面（設計書6.93.10）。
 *
 * 人物相関図（`relationGraphPanelHtml.ts`）と同じく、外部ライブラリを使わず
 * 自前の SVG で描く。値はすべて postMessage で受け取り、HTML へ文字列として
 * 埋め込まない（場所の名前の引用符で画面が壊れるのを防ぐ）。文字は
 * textContent で入れる。
 *
 * **計算はしない。** 置き方は拡張機能側（`core/locationSketch.ts`）で済ませて
 * ある。ここで変えるのは、作者が点を引っ張っている間の見た目だけで、
 * 離したら位置を拡張機能へ返して保存してもらう。
 *
 * 画面は2枚ある（6.93.11）：外の図（町・土地・建物。SVG）と、建物ごとの中の図（階の段と敷地。
 * HTML の札）。中の図の札を別の段へ引くと、階と建物を作者の答えとして保存してもらう。
 *
 * 見た目は決まった位置と決まらない位置を分けることだけに使う：
 * 決まった位置は塗った点、仮に置いた位置は点線の丸、作者が置いた点には
 * 小さな四角の印。線は決まった線だけ実線で、食い違いは赤。
 */

/** 地名の色（`core/termColors.ts` にしか16進を置かない。相関図と同じ受け方） */
function locationColorVariables(): string {
  const color = TERM_COLORS.location;
  return `:root { --novelai-location: ${color.light}; }
body.vscode-dark, body.vscode-high-contrast { --novelai-location: ${color.dark}; }`;
}

export function buildLocationSketchPanelHtml(nonce: string, cspSource: string): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>場所の略図</title>
<style nonce="${nonce}">
${locationColorVariables()}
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
label.inline { font-size: 12px; color: var(--vscode-descriptionForeground); }
select {
  background: var(--vscode-dropdown-background);
  color: var(--vscode-dropdown-foreground);
  border: 1px solid var(--vscode-dropdown-border, transparent);
  font-family: inherit;
  font-size: inherit;
  padding: 2px 4px;
}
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
#layout { display: flex; flex: 1; min-height: 0; }
#canvas { flex: 1; min-width: 0; overflow: hidden; position: relative; display: flex; }
#side {
  width: 300px;
  min-width: 220px;
  padding: 12px;
  overflow-y: auto;
  border-left: 1px solid var(--vscode-panel-border);
  font-size: 12px;
  line-height: 1.6;
}
h2 { font-size: 1em; margin: 0 0 6px; }
h3 {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  margin: 14px 0 4px;
  font-weight: normal;
}
.empty {
  margin: auto;
  padding: 32px 16px;
  color: var(--vscode-descriptionForeground);
  line-height: 1.8;
  max-width: 34em;
}
.side-row { padding: 2px 0; }
.sub { color: var(--vscode-descriptionForeground); }
.link {
  background: none;
  border: none;
  color: var(--vscode-textLink-foreground);
  padding: 0;
  text-align: left;
  cursor: pointer;
}
.link:hover { text-decoration: underline; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0 4px; }
table.legend { border-collapse: collapse; }
table.legend td { padding: 1px 8px 1px 0; vertical-align: middle; }
/* 狭い窓では右の欄を図の下へ回し、図の幅を残す（字は縮めないので、図の欄が
   細いと名前どうしが重なる） */
@media (max-width: 760px) {
  #layout { flex-direction: column; }
  #canvas { min-height: 0; }
  #side {
    width: auto;
    min-width: 0;
    max-height: 38%;
    border-left: none;
    border-top: 1px solid var(--vscode-panel-border);
  }
}
footer {
  padding: 6px 16px;
  border-top: 1px solid var(--vscode-panel-border);
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  min-height: 26px;
}
svg#sketch {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
  cursor: grab;
  user-select: none;
}
svg#sketch.panning { cursor: grabbing; }
/* 図の中の見た目。class の頭を s- で揃える */
/* 線と枠と点の縁は、図を縮めても同じ太さで描く（字と同じく、細って消えないように） */
.s-frame, .s-line, .s-conflict-hit, .s-dot { vector-effect: non-scaling-stroke; }
.s-frame { fill: none; stroke: var(--novelai-location); stroke-opacity: 0.45; stroke-width: 1.2; }
.s-frame-label { fill: var(--novelai-location); font-size: calc(13px * var(--u, 1)); opacity: 0.9; }
.s-line { stroke: var(--vscode-foreground); stroke-opacity: 0.55; stroke-width: 1.4; fill: none; }
.s-line.s-dashed { stroke-dasharray: 6 4; }
.s-line.s-adjacent { stroke-dasharray: 2 3; stroke-opacity: 0.7; }
.s-line.s-conflict { stroke: var(--vscode-errorForeground, #d33); stroke-opacity: 0.95; stroke-width: 2; }
.s-line-label { fill: var(--vscode-descriptionForeground); font-size: calc(12px * var(--u, 1)); }
.s-conflict-label { fill: var(--vscode-errorForeground, #d33); font-size: calc(12px * var(--u, 1)); cursor: pointer; text-decoration: underline; }
.s-conflict-hit { stroke: transparent; stroke-width: 12; fill: none; cursor: pointer; }
.s-mismatch { fill: var(--vscode-editorWarning-foreground, #c90); }
.s-mismatch-text { fill: var(--vscode-editor-background); font-size: calc(10px * var(--u, 1)); font-weight: 700; }
.s-point { cursor: move; }
.s-dot { fill: var(--novelai-location); }
.s-dot.s-unsettled {
  fill: var(--vscode-editor-background);
  stroke: var(--novelai-location);
  stroke-width: 1.5;
  stroke-dasharray: 3 2;
}
.s-dot.s-shelf { fill: var(--vscode-editor-background); stroke: var(--vscode-descriptionForeground); stroke-width: 1.2; }
.s-author-mark { fill: var(--vscode-foreground); }
.s-name { fill: var(--vscode-foreground); font-size: calc(15px * var(--u, 1)); }
.s-name.s-unsettled { fill: var(--vscode-descriptionForeground); }
.s-point.s-selected .s-dot { stroke: var(--vscode-focusBorder); stroke-width: 2.5; stroke-dasharray: none; }
.s-shelf-label { fill: var(--vscode-descriptionForeground); font-size: calc(13px * var(--u, 1)); }
.s-dot.s-terrain { fill-opacity: 0.45; }
/* 建物の中の図 */
#inside { flex: 1; overflow: auto; padding: 14px 16px; display: none; }
#inside.shown { display: block; }
.i-cols { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
.i-house { flex: 3 1 320px; min-width: 0; border: 1.5px solid var(--novelai-location); border-radius: 6px; overflow: hidden; }
.i-grounds { flex: 1 1 180px; min-width: 0; border: 1.5px dashed var(--novelai-location); border-radius: 6px; }
.i-row { display: flex; border-top: 1px solid var(--vscode-panel-border); min-height: 52px; }
.i-row:first-child { border-top: none; }
.i-floor { width: 6.5em; flex: none; padding: 10px 8px; color: var(--vscode-descriptionForeground); border-right: 1px solid var(--vscode-panel-border); overflow-wrap: anywhere; }
.i-rooms { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 8px; padding: 9px; align-content: flex-start; }
.i-row.i-over, .i-grounds.i-over { background: var(--vscode-list-hoverBackground); }
.i-title { padding: 8px 9px 0; color: var(--vscode-descriptionForeground); }
button.i-chip {
  background: var(--vscode-editor-background);
  color: var(--vscode-foreground);
  border: 1.2px solid var(--novelai-location);
  border-radius: 4px;
  padding: 5px 10px;
  cursor: grab;
  touch-action: none;
  max-width: 100%;
  overflow-wrap: anywhere;
}
button.i-chip:hover:enabled { background: var(--vscode-list-hoverBackground); }
button.i-chip.i-guessed { border-style: dashed; }
button.i-chip.i-selected { outline: 2px solid var(--vscode-focusBorder); outline-offset: 1px; }
button.i-chip.i-moving { opacity: 0.75; position: relative; z-index: 2; pointer-events: none; cursor: grabbing; }
.i-shelf { margin-top: 16px; }
.i-shelf .i-rooms { padding: 6px 0; }
.form-row { display: flex; align-items: center; gap: 6px; margin: 4px 0; }
.form-row label { width: 3.5em; flex: none; color: var(--vscode-descriptionForeground); }
.form-row select, .form-row input { flex: 1; min-width: 0; }
input[type="text"] {
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
  font-family: inherit;
  font-size: inherit;
  padding: 2px 4px;
}
.s-shelf-line { stroke: var(--vscode-panel-border); stroke-dasharray: 2 4; }
</style>
</head>
<body>
<header>
  <h1 id="title">場所の略図</h1>
  <button id="outside">外の図へ</button>
  <label class="inline" for="place">建物の中</label>
  <select id="place" title="中の図を見る建物"></select>
  <label class="inline" for="origin" id="originLabel">起点</label>
  <select id="origin" title="図の起点にする場所。関係のいちばん多い場所が既定です"></select>
  <button id="fit" title="図の全体が欄にちょうど収まる大きさへ戻します">全体を合わせる</button>
</header>
<div id="layout">
  <main id="canvas">
    <div class="empty" id="empty"></div>
    <svg id="sketch" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet"></svg>
    <div id="inside"></div>
  </main>
  <aside id="side">
    <div id="selected"></div>
    <div id="unplaced"></div>
    <div id="conflicts"></div>
    <div id="legend"></div>
    <div id="unused"></div>
  </aside>
</div>
<footer id="notice"></footer>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
${reportFocusWithoutPointerScript("vscode")}
const SVG_NS = "http://www.w3.org/2000/svg";
/** 棚を図の下にどれだけ離して置くか・棚の点の間 */
const SHELF_GAP = 90;
const SHELF_STEP = 110;

/** 拡張機能から届いた図。画面はこれを描くだけ */
let view = null;
/** 選んでいる点 */
let selectedId = null;
/** 中の図を見ている建物。null は外の図 */
let insideId = null;
const KIND_NAMES = [
  ["area", "町・土地"],
  ["building", "建物"],
  ["inside", "建物の中"],
  ["grounds", "敷地の中"],
  ["terrain", "地形"],
  ["none", "図に出さない"],
];
/** いま見せている範囲。null は全体を合わせる */
let viewBox = null;
/** 引っ張っている途中の点の位置（離すまで画面だけで動かす） */
let dragging = null;
let panning = null;
/** 保存を頼んで、まだ読み直した図が届いていない点（届くまで置いた所に見せる） */
let pending = null;
/** 種類・建物・階の選びかけ（決めるまで。図は保存のあとにもう一度、遅れて届くことがある） */
let draft = null;
/** 右の「選んでいる場所」の欄に、いま出している中身。同じなら作り直さない */
let shownSelected = null;
/** 札を引いている途中か。途中で作り直すと、手の中の札が消える */
let holdingChip = false;
/** 札を引いている間に届いた図（離してから描く） */
let waiting = null;

const el = {
  title: document.getElementById("title"),
  origin: document.getElementById("origin"),
  fit: document.getElementById("fit"),
  svg: document.getElementById("sketch"),
  outside: document.getElementById("outside"),
  place: document.getElementById("place"),
  originLabel: document.getElementById("originLabel"),
  inside: document.getElementById("inside"),
  unplaced: document.getElementById("unplaced"),
  empty: document.getElementById("empty"),
  selected: document.getElementById("selected"),
  conflicts: document.getElementById("conflicts"),
  legend: document.getElementById("legend"),
  unused: document.getElementById("unused"),
  notice: document.getElementById("notice"),
};

function svgEl(tag, attrs, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const key of Object.keys(attrs || {})) node.setAttribute(key, String(attrs[key]));
  if (text !== undefined) node.textContent = text;
  return node;
}

function htmlEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 棚の点の位置（図の下に横一列） */
function shelfPositions() {
  const result = new Map();
  if (!view) return result;
  const bounds = view.sketch.bounds;
  const y = (view.sketch.points.length > 0 ? bounds.maxY : 0) + SHELF_GAP;
  const left = view.sketch.points.length > 0 ? bounds.minX : 0;
  view.sketch.shelf.forEach(function (entry, index) {
    result.set(entry.id, { x: left + index * SHELF_STEP, y: y });
  });
  return result;
}

function positionOf(id) {
  if (dragging && dragging.id === id) return { x: dragging.x, y: dragging.y };
  if (pending && pending.id === id) return { x: pending.x, y: pending.y };
  const point = view.sketch.points.find(function (p) { return p.id === id; });
  if (point) return { x: point.x, y: point.y };
  return shelfPositions().get(id) || null;
}

function fullBox() {
  const bounds = view.sketch.bounds;
  let minX = bounds.minX, minY = bounds.minY, maxX = bounds.maxX, maxY = bounds.maxY;
  if (view.sketch.points.length === 0) { minX = 0; minY = 0; maxX = 0; maxY = 0; }
  const shelf = shelfPositions();
  shelf.forEach(function (pos) {
    minX = Math.min(minX, pos.x); maxX = Math.max(maxX, pos.x);
    minY = Math.min(minY, pos.y - 30); maxY = Math.max(maxY, pos.y);
  });
  // 前に描いたときの字の範囲も入れる（字は画素で大きさが決まるので、点だけで
  // 合わせると端の名前が欄の外へ切れる）
  let pad = 70;
  if (textBounds) {
    minX = Math.min(minX, textBounds.minX); minY = Math.min(minY, textBounds.minY);
    maxX = Math.max(maxX, textBounds.maxX); maxY = Math.max(maxY, textBounds.maxY);
    pad = 20;
  }
  return { x: minX - pad, y: minY - pad, w: Math.max(maxX - minX + pad * 2, 200), h: Math.max(maxY - minY + pad * 2, 160) };
}

/** 前に描いたときの、字と点の箱の範囲（全体を合わせるときに入れる） */
let textBounds = null;

/**
 * 全体を合わせて描く。字の範囲は描いてみないと分からず、範囲が変わると字の
 * 大きさ（図の単位）も変わるので、2回描いて落ち着かせる
 */
function drawFitted() {
  textBounds = null;
  draw();
  if (!viewBox) draw();
}

/**
 * 図の1単位が、画面の何画素ぶんか（の逆数）。**字は縮めない**（作者の裁定 2026-10-10）——
 * 図を窓に合わせて縮めても、名前と線の字は同じ画素で描く。縮むのは点の間と線だけ。
 * 字の大きさ・字の置き場の隙間は、この値を掛けて図の単位へ直す
 */
let unit = 1;

function applyViewBox() {
  const box = viewBox || fullBox();
  el.svg.setAttribute("viewBox", box.x + " " + box.y + " " + box.w + " " + box.h);
  const rect = el.svg.getBoundingClientRect();
  // preserveAspectRatio="meet" なので、縦横のうち余計に縮むほうで決まる
  unit = rect.width > 0 && rect.height > 0 ? Math.max(box.w / rect.width, box.h / rect.height) : 1;
  el.svg.style.setProperty("--u", String(unit));
}

/** 画面の画素を図の単位へ */
function px(value) {
  return value * unit;
}

/** 字の幅の見積もり（全角を1字＝字の大きさ、半角を半分） */
function textWidth(text, size) {
  let width = 0;
  for (const char of text) width += char.charCodeAt(0) < 0x2e80 ? size * 0.55 : size;
  return width;
}

/**
 * 字の置き場を、すでに置いたものと重ならない所から選ぶ（最小限の避け方）。
 * 候補を順に試し、どれも重なるなら最初の候補に置く（字を消しはしない）
 */
function placeText(occupied, candidates, width, size) {
  // 候補は字の並びの基準線（左端）。字の箱は基準線の上に字の大きさ、下に少し
  const boxOf = function (candidate) {
    return { x: candidate.x, y: candidate.y - size, w: width, h: size * 1.3 };
  };
  const fits = function (box) {
    return !occupied.some(function (other) {
      return box.x < other.x + other.w && other.x < box.x + box.w && box.y < other.y + other.h && other.y < box.y + box.h;
    });
  };
  let chosen = candidates[0];
  for (const candidate of candidates) {
    if (fits(boxOf(candidate))) { chosen = candidate; break; }
  }
  occupied.push(boxOf(chosen));
  return chosen;
}

/** 点のまわりの、名前を置く候補（右下 → 右上 → 左下 → 左上 → 真下 → 真上） */
function nameCandidates(pos, width, size) {
  const gap = px(10);
  return [
    { x: pos.x + gap, y: pos.y + size + px(2) },
    { x: pos.x + gap, y: pos.y - px(6) },
    { x: pos.x - gap - width, y: pos.y + size + px(2) },
    { x: pos.x - gap - width, y: pos.y - px(6) },
    { x: pos.x - width / 2, y: pos.y + size + px(10) },
    { x: pos.x - width / 2, y: pos.y - px(12) },
  ];
}

/** 線の中ほどの、線の字を置く候補 */
function lineCandidates(mx, my, width, size) {
  return [
    { x: mx + px(4), y: my - px(4) },
    { x: mx + px(4), y: my + size + px(2) },
    { x: mx - px(4) - width, y: my - px(4) },
    { x: mx - px(4) - width, y: my + size + px(2) },
    { x: mx - width / 2, y: my - size - px(6) },
    { x: mx - width / 2, y: my + size * 2 + px(4) },
  ];
}

function nameOf(id) {
  const entry = view.locations.find(function (l) { return l.id === id; });
  return entry ? entry.name : id;
}

function draw() {
  el.svg.textContent = "";
  if (!view) return;
  const sketch = view.sketch;
  if (insideId) return;
  const nothing = sketch.points.length === 0 && sketch.shelf.length === 0;
  el.empty.textContent = view.emptyMessage ||
    "外の図に出す場所がありません。「建物の中」で建物を選ぶか、右の一覧から場所を選んで種類を決めてください。";
  el.empty.style.display = nothing ? "block" : "none";
  el.svg.style.display = nothing ? "none" : "block";
  applyViewBox();

  const layerFrames = svgEl("g", {});
  const layerLines = svgEl("g", {});
  const layerPoints = svgEl("g", {});
  el.svg.appendChild(layerFrames);
  el.svg.appendChild(layerLines);
  el.svg.appendChild(layerPoints);

  // 字の大きさ（図の単位）。画面の上では、窓に合わせて縮めても同じ画素になる
  const NAME_SIZE = px(15);
  const LINE_SIZE = px(12);
  const FRAME_SIZE = px(13);
  /** 置いた字と点の箱（重ならない置き場を選ぶため） */
  const occupied = [];
  // 場所が少ないと図が拡大される。点だけが名前より大きくならないように、画面での大きさに上限を置く
  const dotRadius = Math.min(Math.max(7, px(5)), px(8));

  for (const frame of sketch.frames) {
    layerFrames.appendChild(svgEl("rect", {
      class: "s-frame", x: frame.x, y: frame.y, width: frame.width, height: frame.height, rx: 8,
      "data-id": frame.id,
    }));
  }

  // 点（棚も）の位置を先に決め、点そのものの箱を塞いでおく
  const shelf = shelfPositions();
  const pointsToDraw = [];
  for (const point of sketch.points) {
    pointsToDraw.push({ id: point.id, name: point.name, pos: positionOf(point.id), point: point, onShelf: false });
  }
  for (const entry of sketch.shelf) {
    pointsToDraw.push({ id: entry.id, name: entry.name, pos: positionOf(entry.id), point: null, onShelf: true });
  }
  for (const item of pointsToDraw) {
    occupied.push({ x: item.pos.x - dotRadius, y: item.pos.y - dotRadius, w: dotRadius * 2, h: dotRadius * 2 });
  }
  // 枠の名前（枠の内側の左上 → 枠の上 → 枠の内側の右上）。点に重ねない
  for (const frame of sketch.frames) {
    const width = textWidth(frame.name, FRAME_SIZE);
    const at = placeText(occupied, [
      { x: frame.x + px(6), y: frame.y + FRAME_SIZE + px(2) },
      { x: frame.x + px(6), y: frame.y - px(4) },
      { x: frame.x + frame.width - px(6) - width, y: frame.y + FRAME_SIZE + px(2) },
    ], width, FRAME_SIZE);
    layerFrames.appendChild(svgEl("text", { class: "s-frame-label", x: at.x, y: at.y }, frame.name));
  }
  // 名前を先に置く（線の字より名前を読めることを優先する）
  for (const item of pointsToDraw) {
    // 中に場所がある建物は、名前の後ろに数を添える（押すと中の図へ移る）
    const inner = insideCount(item.id);
    item.shown = inner > 0 ? item.name + "（中 " + inner + "）" : item.name;
    const width = textWidth(item.shown, NAME_SIZE);
    item.label = placeText(occupied, nameCandidates(item.pos, width, NAME_SIZE), width, NAME_SIZE);
  }

  for (const line of sketch.lines) {
    const a = positionOf(line.from);
    const b = positionOf(line.to);
    if (!a || !b) continue;
    const classes = ["s-line"];
    if (line.kind === "adjacent") classes.push("s-adjacent");
    else if (line.dashed) classes.push("s-dashed");
    if (line.conflict) classes.push("s-conflict");
    const group = svgEl("g", { class: "s-line-group", "data-from": line.from, "data-to": line.to });
    const shape = svgEl("line", { class: classes.join(" "), x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    const tip = svgEl("title", {}, line.statements.join("\\n"));
    shape.appendChild(tip);
    group.appendChild(shape);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    if (line.label) {
      const width = textWidth(line.label, LINE_SIZE);
      const at = placeText(occupied, lineCandidates(mx, my, width, LINE_SIZE), width, LINE_SIZE);
      group.appendChild(svgEl("text", { class: "s-line-label", x: at.x, y: at.y }, line.label));
    }
    if (line.conflict) {
      const index = line.conflict.index;
      const hit = svgEl("line", { class: "s-conflict-hit", x1: a.x, y1: a.y, x2: b.x, y2: b.y, "data-conflict": index });
      hit.appendChild(svgEl("title", {}, "押すと提案パネルの「矛盾」の同じ行と、本文の同じ箇所を開きます"));
      group.appendChild(hit);
      const width = textWidth(line.conflict.label, LINE_SIZE);
      const at = placeText(occupied, lineCandidates(mx, my + LINE_SIZE * 1.4, width, LINE_SIZE), width, LINE_SIZE);
      group.appendChild(svgEl("text", { class: "s-conflict-label", x: at.x, y: at.y, "data-conflict": index }, line.conflict.label));
    }
    if (line.authorMismatch) {
      const mark = svgEl("g", { class: "s-mismatch-mark" });
      mark.appendChild(svgEl("circle", { class: "s-mismatch", cx: mx - px(10), cy: my, r: px(6) }));
      mark.appendChild(svgEl("text", { class: "s-mismatch-text", x: mx - px(12), y: my + px(3.5) }, "!"));
      mark.appendChild(svgEl("title", {}, "作者が置いた位置が、資料の方角と食い違っています（位置はそのまま残します）"));
      group.appendChild(mark);
    }
    layerLines.appendChild(group);
  }

  if (sketch.shelf.length > 0) {
    const first = shelf.get(sketch.shelf[0].id);
    const shelfText = "位置未定の棚（手がかりの無い場所。引っ張って図へ置けます）";
    const at = { x: first.x - px(10), y: first.y - px(22) };
    occupied.push({ x: at.x, y: at.y - px(13), w: textWidth(shelfText, px(13)), h: px(13) * 1.3 });
    layerLines.appendChild(svgEl("text", { class: "s-shelf-label", x: at.x, y: at.y }, shelfText));
  }

  for (const item of pointsToDraw) {
    const point = item.point;
    const authorPlaced = point ? point.authorPlaced : false;
    const settled = point ? point.settled || point.authorPlaced : false;
    const classes = item.onShelf ? "s-shelf" : !point.settled && !point.authorPlaced ? "s-unsettled" : "";
    const tip = item.onShelf
      ? item.name + "（位置の手がかりがありません）"
      : point.authorPlaced
        ? item.name + "（作者が置いた位置）"
        : point.settled
          ? item.name + "（方角と距離で決まった位置）"
          : item.name + "（仮に置いた位置）";
    const group = svgEl("g", {
      class: "s-point" + (selectedId === item.id ? " s-selected" : ""),
      "data-id": item.id,
      "data-kind": item.onShelf ? "shelf" : "point",
    });
    const kind = placeOf(item.id).kind;
    const building = buildingOf(item.id);
    if (building) {
      group.appendChild(svgEl("rect", {
        class: "s-dot s-building " + classes, x: item.pos.x - dotRadius, y: item.pos.y - dotRadius,
        width: dotRadius * 2, height: dotRadius * 2, rx: dotRadius * 0.25,
      }));
    } else {
      group.appendChild(svgEl("circle", {
        class: "s-dot " + (kind === "terrain" ? "s-terrain " : "") + classes, cx: item.pos.x, cy: item.pos.y, r: dotRadius,
      }));
    }
    if (authorPlaced) {
      group.appendChild(svgEl("rect", {
        class: "s-author-mark", x: item.pos.x + dotRadius - px(1), y: item.pos.y - dotRadius - px(4), width: px(5), height: px(5),
      }));
    }
    group.appendChild(svgEl("text", { class: "s-name" + (settled ? "" : " s-unsettled"), x: item.label.x, y: item.label.y }, item.shown));
    group.appendChild(svgEl("title", {}, tip));
    layerPoints.appendChild(group);
  }

  textBounds = occupied.length === 0 ? null : {
    minX: Math.min.apply(null, occupied.map(function (box) { return box.x; })),
    minY: Math.min.apply(null, occupied.map(function (box) { return box.y; })),
    maxX: Math.max.apply(null, occupied.map(function (box) { return box.x + box.w; })),
    maxY: Math.max.apply(null, occupied.map(function (box) { return box.y + box.h; })),
  };
}

function placeOf(id) {
  return view.arrangement.places.find(function (p) { return p.id === id; }) || { id: id, kind: null, floor: null, building: null, guessed: true };
}

function buildingOf(id) {
  return view.arrangement.buildings.find(function (b) { return b.id === id; }) || null;
}

function insideCount(id) {
  return view.arrangement.places.filter(function (p) { return p.building === id; }).length;
}

function openInside(id) {
  insideId = id;
  selectedId = id;
  drawAll();
}

function openOutside() {
  insideId = null;
  viewBox = null;
  drawAll();
}

/** 場所の札。押すと選び、引くと段を移せる */
function chip(place) {
  const node = htmlEl("button", "i-chip" + (place.guessed ? " i-guessed" : "") + (selectedId === place.id ? " i-selected" : ""), place.name);
  node.setAttribute("data-id", place.id);
  node.title = place.guessed ? "名前と関係からの見立てです。引っ張って別の段へ移すと、その場所に決まります" : "作者が決めた場所です。引っ張って別の段へ移せます";
  let start = null;
  const clear = function () {
    for (const over of el.inside.querySelectorAll(".i-over")) over.classList.remove("i-over");
  };
  const targetAt = function (event) {
    const under = document.elementFromPoint(event.clientX, event.clientY);
    return under && under.closest ? under.closest("[data-drop]") : null;
  };
  const stop = function () {
    start = null;
    node.classList.remove("i-moving");
    node.style.transform = "";
    clear();
    holdingChip = false;
    // 離した先を送り終えてから描く
    if (waiting) setTimeout(receiveWaiting, 0);
  };
  node.addEventListener("pointerdown", function (event) {
    if (event.button !== 0) return;
    start = { x: event.clientX, y: event.clientY, moved: false };
    holdingChip = true;
    node.setPointerCapture(event.pointerId);
  });
  node.addEventListener("pointermove", function (event) {
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!start.moved && Math.abs(dx) + Math.abs(dy) <= 4) return;
    start.moved = true;
    node.classList.add("i-moving");
    node.style.transform = "translate(" + dx + "px, " + dy + "px)";
    clear();
    const target = targetAt(event);
    if (target) target.classList.add("i-over");
  });
  node.addEventListener("pointerup", function (event) {
    if (!start) return;
    const moved = start.moved;
    const target = moved ? targetAt(event) : null;
    stop();
    if (!moved) return;
    node.setAttribute("data-dragged", "1");
    if (!target) return;
    const grounds = target.getAttribute("data-drop") === "grounds";
    const floor = target.getAttribute("data-floor");
    const kind = grounds ? "grounds" : "inside";
    if (place.kind === kind && place.building === insideId && (grounds || (place.floor || "") === floor)) return;
    selectedId = place.id;
    vscode.postMessage({ type: "place", id: place.id, kind: kind, floor: grounds ? null : floor || null, building: insideId });
  });
  node.addEventListener("pointercancel", stop);
  // 押した（キーの Enter も）ときは選ぶだけ。引いたあとに続く click では選び直さない
  node.addEventListener("click", function () {
    if (node.getAttribute("data-dragged")) { node.removeAttribute("data-dragged"); return; }
    selectedId = selectedId === place.id ? null : place.id;
    drawInside();
    drawSide();
    const again = el.inside.querySelector('[data-id="' + place.id + '"]');
    if (again) again.focus();
  });
  return node;
}

function drawInside() {
  el.inside.textContent = "";
  const building = insideId ? buildingOf(insideId) : null;
  if (!building) return;
  const cols = htmlEl("div", "i-cols");
  const house = htmlEl("div", "i-house");
  const addRow = function (floor, label) {
    const row = htmlEl("div", "i-row");
    row.setAttribute("data-drop", "floor");
    row.setAttribute("data-floor", floor.label || "");
    const head = htmlEl("div", "i-floor");
    if (floor.locationId) {
      const link = htmlEl("button", "link", label);
      link.addEventListener("click", function () { selectedId = floor.locationId; drawInside(); drawSide(); });
      head.appendChild(link);
    } else head.textContent = label;
    row.appendChild(head);
    const rooms = htmlEl("div", "i-rooms");
    for (const room of floor.rooms) rooms.appendChild(chip(room));
    row.appendChild(rooms);
    house.appendChild(row);
  };
  let hasUnknown = false;
  for (const floor of building.floors) {
    if (!floor.label) hasUnknown = true;
    addRow(floor, floor.label || "階が不明");
  }
  // 札を戻す先が要るので、空でも置く
  if (!hasUnknown) addRow({ label: null, locationId: null, rooms: [] }, "階が不明");
  cols.appendChild(house);
  const grounds = htmlEl("div", "i-grounds");
  grounds.setAttribute("data-drop", "grounds");
  grounds.appendChild(htmlEl("div", "i-title", "敷地"));
  const outdoor = htmlEl("div", "i-rooms");
  for (const place of building.grounds) outdoor.appendChild(chip(place));
  grounds.appendChild(outdoor);
  cols.appendChild(grounds);
  el.inside.appendChild(cols);
  if (view.arrangement.homeless.length > 0) {
    const shelf = htmlEl("div", "i-shelf");
    shelf.appendChild(htmlEl("div", "sub", "どの建物か不明（引っ張って、この建物の段か敷地へ置けます）"));
    const rooms = htmlEl("div", "i-rooms");
    for (const place of view.arrangement.homeless) rooms.appendChild(chip(place));
    shelf.appendChild(rooms);
    el.inside.appendChild(shelf);
  }
}

function drawPlaces() {
  const outdoors = !insideId;
  el.outside.style.display = outdoors ? "none" : "";
  el.originLabel.style.display = el.origin.style.display = el.fit.style.display = outdoors ? "" : "none";
  el.svg.style.display = outdoors ? "block" : "none";
  if (!outdoors) el.empty.style.display = "none";
  el.inside.classList.toggle("shown", !outdoors);
  el.place.textContent = "";
  const none = document.createElement("option");
  none.value = "";
  none.textContent = view.arrangement.buildings.length === 0 ? "建物がありません" : "選んでください";
  el.place.appendChild(none);
  for (const building of view.arrangement.buildings) {
    const option = document.createElement("option");
    option.value = building.id;
    option.textContent = building.name + "（" + insideCount(building.id) + "）";
    el.place.appendChild(option);
  }
  el.place.disabled = view.arrangement.buildings.length === 0;
  el.place.value = insideId || "";
}

/** 種類・建物・階を決める欄。選びかけがあれば、その続きから出す */
function placementForm(id) {
  const place = placeOf(id);
  const now = draft || { kind: place.kind || "", building: place.building || "", floor: place.floor || "" };
  const box = htmlEl("div");
  box.appendChild(htmlEl("h3", "", place.guessed ? "種類（名前と関係からの見立て。まだ確認していません）" : "種類（作者が決めた）"));
  const field = function (label, control, key) {
    const row = htmlEl("div", "form-row");
    control.id = "place-" + key;
    const name = htmlEl("label", "", label);
    name.setAttribute("for", control.id);
    row.appendChild(name);
    row.appendChild(control);
    box.appendChild(row);
    return row;
  };
  const choose = function (entries, value) {
    const select = document.createElement("select");
    for (const entry of entries) {
      const option = document.createElement("option");
      option.value = entry[0];
      option.textContent = entry[1];
      select.appendChild(option);
    }
    select.value = value;
    return select;
  };
  const kind = choose((place.kind ? [] : [["", "分かりません"]]).concat(KIND_NAMES), now.kind);
  field("種類", kind, "kind");
  const building = choose([["", "分かりません"]].concat(
    view.arrangement.buildings.filter(function (b) { return b.id !== id; }).map(function (b) { return [b.id, b.name]; })
  ), now.building);
  // 選んでいた建物が無くなっていれば「分かりません」に戻す
  if (building.selectedIndex < 0) building.value = "";
  const buildingRow = field("建物", building, "building");
  const floor = document.createElement("input");
  floor.type = "text";
  floor.value = now.floor;
  floor.placeholder = "三階、屋上、地下など";
  const floorRow = field("階", floor, "floor");
  const actions = htmlEl("div", "actions");
  const save = htmlEl("button", "", "この種類に決定");
  save.addEventListener("click", function () {
    draft = null;
    vscode.postMessage({ type: "place", id: id, kind: kind.value, floor: floor.value || null, building: building.value || null });
  });
  actions.appendChild(save);
  if (!place.guessed) {
    const reset = htmlEl("button", "", "見立てに戻す");
    reset.addEventListener("click", function () {
      draft = null;
      vscode.postMessage({ type: "resetPlacement", id: id });
    });
    actions.appendChild(reset);
  }
  box.appendChild(actions);
  const refresh = function () {
    buildingRow.style.display = kind.value === "inside" || kind.value === "grounds" ? "" : "none";
    floorRow.style.display = kind.value === "inside" ? "" : "none";
    save.disabled = kind.value === "";
  };
  const keep = function () {
    draft = { id: id, kind: kind.value, building: building.value, floor: floor.value };
  };
  kind.addEventListener("change", function () { keep(); refresh(); });
  building.addEventListener("change", keep);
  floor.addEventListener("input", keep);
  refresh();
  return box;
}

/** 外の図にも中の図にも出ない場所。ここから選んで種類を決める */
function drawUnplaced() {
  el.unplaced.textContent = "";
  const list = function (title, places) {
    if (places.length === 0) return;
    el.unplaced.appendChild(htmlEl("h3", "", title + "（" + places.length + "件）"));
    for (const place of places) {
      const row = htmlEl("div", "side-row");
      const link = htmlEl("button", "link", place.name);
      link.setAttribute("data-unplaced", place.id);
      link.addEventListener("click", function () { selectedId = place.id; draw(); drawInside(); drawSide(); });
      row.appendChild(link);
      el.unplaced.appendChild(row);
    }
  };
  if (!insideId) list("どの建物か不明", view.arrangement.homeless);
  list("図に出さない場所", view.arrangement.omitted);
}

function drawAll() {
  drawPlaces();
  if (insideId) drawInside();
  else drawFitted();
  drawSide();
}

function drawSide() {
  drawSelected();
  drawRest();
}

/**
 * 選んでいる場所の欄。**中身が変わったときだけ作り直す**（保存のあとの図は2回届く。遅れて届いた2回めで
 * 作り直すと、その間に選んだ種類や、変換中の字が消える）。
 */
function drawSelected() {
  const sketch = view.sketch;
  if (draft && draft.id !== selectedId) draft = null;
  const point = sketch.points.find(function (p) { return p.id === selectedId; });
  const onShelf = sketch.shelf.find(function (s) { return s.id === selectedId; });
  const chosen = view.locations.find(function (l) { return l.id === selectedId; });
  const content = JSON.stringify([
    selectedId, insideId, chosen, placeOf(selectedId), Boolean(buildingOf(selectedId)), Boolean(onShelf),
    point ? [point.authorPlaced, point.settled] : null,
    view.arrangement.buildings.map(function (b) { return [b.id, b.name]; }),
  ]);
  if (content === shownSelected) return;
  shownSelected = content;
  // 打っている途中で作り直すときは、同じ欄の同じ所へ戻す
  const typing = document.activeElement;
  const held = draft && typing && el.selected.contains(typing) && typing.id
    ? { id: typing.id, start: typing.selectionStart, end: typing.selectionEnd } : null;
  el.selected.textContent = "";
  if (chosen) {
    el.selected.appendChild(htmlEl("h2", "", chosen.name));
    if (!insideId && (point || onShelf)) el.selected.appendChild(htmlEl("div", "sub",
      point ? (point.authorPlaced ? "作者が置いた位置です。" : point.settled ? "方角と距離で決まった位置です。" : "仮に置いた位置です（方角か距離が足りません）。")
        : "位置の手がかりがありません。引っ張って図へ置けます。"));
    const actions = htmlEl("div", "actions");
    const open = htmlEl("button", "", "場所の資料を開く");
    open.addEventListener("click", function () { vscode.postMessage({ type: "openRecord", id: selectedId }); });
    actions.appendChild(open);
    if (!insideId && buildingOf(selectedId)) {
      const enter = htmlEl("button", "", "建物の中を見る");
      enter.addEventListener("click", function () { openInside(selectedId); });
      actions.appendChild(enter);
    }
    if (point && !insideId) {
      const origin = htmlEl("button", "", "ここを起点にする");
      origin.addEventListener("click", function () { vscode.postMessage({ type: "origin", id: selectedId }); });
      actions.appendChild(origin);
    }
    if (point && point.authorPlaced && !insideId) {
      const reset = htmlEl("button", "", "置いた位置を外す");
      reset.title = "作者が置いた位置を外し、関係から決めた位置へ戻します";
      reset.addEventListener("click", function () { vscode.postMessage({ type: "resetPosition", id: selectedId }); });
      actions.appendChild(reset);
    }
    el.selected.appendChild(actions);
    el.selected.appendChild(placementForm(selectedId));
    if (chosen.relations.length > 0) {
      el.selected.appendChild(htmlEl("h3", "", "位置関係"));
      for (const text of chosen.relations) el.selected.appendChild(htmlEl("div", "side-row", text));
    }
  }
  const again = held && document.getElementById(held.id);
  if (again) {
    again.focus();
    if (typeof held.start === "number") again.setSelectionRange(held.start, held.end);
  }
}

function drawRest() {
  const sketch = view.sketch;
  drawUnplaced();

  // 食い違い
  el.conflicts.textContent = "";
  if (sketch.conflicts.length > 0) {
    el.conflicts.appendChild(htmlEl("h3", "", "位置関係の食い違い（押すと提案パネルの行へ）"));
    for (const conflict of sketch.conflicts) {
      const row = htmlEl("div", "side-row");
      const link = htmlEl("button", "link", conflict.summary);
      link.setAttribute("data-conflict", String(conflict.index));
      link.addEventListener("click", function () { vscode.postMessage({ type: "conflict", index: conflict.index }); });
      row.appendChild(link);
      row.appendChild(htmlEl("div", "sub", conflict.label));
      el.conflicts.appendChild(row);
    }
  }

  // 凡例
  el.legend.textContent = "";
  el.legend.appendChild(htmlEl("h3", "", "見方"));
  const rows = insideId ? [
    ["点線の枠", "名前と関係からの見立て（まだ確認していない）"],
    ["実線の枠", "作者が決めた場所"],
    ["敷地", "建物の外で、敷地の中にある場所"],
  ] : [
    ["四角", "建物（中に場所があれば、押すと中の図へ）"],
    ["薄い点", "地形"],
    ["塗った点", "方角と距離で決まった位置"],
    ["点線の丸", "仮に置いた位置（方角か距離が足りない・換算した）"],
    ["点の右上の四角", "作者が引っ張って置いた位置"],
    ["実線", "方角と距離がそろった関係"],
    ["点線", "方角だけ（距離未定）・距離だけ（向き未定）・換算した距離"],
    ["（縮めて描画）", "ほかとかけ離れた距離を、図に収まる長さで描いた線（比のままではない）"],
    ["細かい点線", "隣接（近くへ寄せただけ）"],
    ["枠", "含む関係（枠の中にある）"],
    ["赤い線", "資料の位置関係が食い違っている組"],
    ["「!」の印", "作者が置いた位置が、資料の方角と食い違う"],
  ];
  const table = htmlEl("table", "legend");
  for (const row of rows) {
    const tr = htmlEl("tr");
    tr.appendChild(htmlEl("td", "", row[0]));
    tr.appendChild(htmlEl("td", "sub", row[1]));
    table.appendChild(tr);
  }
  el.legend.appendChild(table);
  el.unused.textContent = "";
  el.notice.textContent = view.warning || "";
  if (insideId) return;
  el.legend.appendChild(htmlEl("div", "sub",
    "関係で結ばれていない場所どうしは、離れた塊（島）として横に並べています。島どうしの距離や向きには意味がありません。"));
  if (sketch.conversions) {
    el.legend.appendChild(htmlEl("h3", "", "乗り物の換算（乗り物が混ざる所だけ）"));
    const speeds = htmlEl("table", "legend");
    for (const entry of sketch.conversions) {
      const tr = htmlEl("tr");
      tr.appendChild(htmlEl("td", "", entry.mode));
      tr.appendChild(htmlEl("td", "sub", "時速" + entry.kmh + "km"));
      speeds.appendChild(tr);
    }
    el.legend.appendChild(speeds);
  }

  // 使えなかった関係
  if (sketch.unused.length > 0) {
    el.unused.appendChild(htmlEl("h3", "", "略図に使えなかった関係"));
    for (const entry of sketch.unused) {
      const row = htmlEl("div", "side-row");
      row.appendChild(htmlEl("div", "", entry.text));
      row.appendChild(htmlEl("div", "sub", entry.reason));
      el.unused.appendChild(row);
    }
  }
}

function drawOrigin() {
  const current = view.origin || "";
  el.origin.textContent = "";
  const auto = document.createElement("option");
  auto.value = "";
  auto.textContent = "関係のいちばん多い場所";
  el.origin.appendChild(auto);
  // 起点にできるのは、外の図に出ている場所だけ
  for (const entry of view.sketch.points) {
    const option = document.createElement("option");
    option.value = entry.id;
    option.textContent = entry.name;
    el.origin.appendChild(option);
  }
  el.origin.value = current;
}

/** 画面の座標を図の座標へ */
function toSketch(event) {
  const matrix = el.svg.getScreenCTM();
  if (!matrix) return { x: 0, y: 0 };
  const point = el.svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const result = point.matrixTransform(matrix.inverse());
  return { x: result.x, y: result.y };
}

el.svg.addEventListener("pointerdown", function (event) {
  if (!view) return;
  const conflictTarget = event.target.closest && event.target.closest("[data-conflict]");
  if (conflictTarget) {
    vscode.postMessage({ type: "conflict", index: Number(conflictTarget.getAttribute("data-conflict")) });
    return;
  }
  const pointTarget = event.target.closest && event.target.closest(".s-point");
  if (pointTarget) {
    const id = pointTarget.getAttribute("data-id");
    const start = toSketch(event);
    const pos = positionOf(id);
    dragging = { id: id, x: pos.x, y: pos.y, dx: pos.x - start.x, dy: pos.y - start.y, moved: false, startX: event.clientX, startY: event.clientY };
    el.svg.setPointerCapture(event.pointerId);
    return;
  }
  const start = toSketch(event);
  if (!viewBox) viewBox = fullBox();
  panning = { x: start.x, y: start.y };
  el.svg.classList.add("panning");
  el.svg.setPointerCapture(event.pointerId);
});

el.svg.addEventListener("pointermove", function (event) {
  if (dragging) {
    if (Math.abs(event.clientX - dragging.startX) + Math.abs(event.clientY - dragging.startY) > 3) dragging.moved = true;
    if (!dragging.moved) return;
    // 引っ張っている間は見せる範囲を止める（点が逃げないように）
    if (!viewBox) viewBox = fullBox();
    const at = toSketch(event);
    dragging.x = at.x + dragging.dx;
    dragging.y = at.y + dragging.dy;
    draw();
    return;
  }
  if (panning && viewBox) {
    const at = toSketch(event);
    viewBox = { x: viewBox.x - (at.x - panning.x), y: viewBox.y - (at.y - panning.y), w: viewBox.w, h: viewBox.h };
    applyViewBox();
  }
});

el.svg.addEventListener("pointerup", function () {
  if (dragging) {
    const done = dragging;
    dragging = null;
    if (done.moved) {
      // 離したら保存を頼む。保存して読み直した図が届くまで、置いた所に見せておく
      selectedId = done.id;
      vscode.postMessage({ type: "move", id: done.id, x: done.x, y: done.y });
      pending = done;
    } else if (insideCount(done.id) > 0) {
      openInside(done.id);
      return;
    } else {
      selectedId = selectedId === done.id ? null : done.id;
    }
    draw();
    drawSide();
    return;
  }
  panning = null;
  el.svg.classList.remove("panning");
});



el.svg.addEventListener("wheel", function (event) {
  if (!view) return;
  event.preventDefault();
  if (!viewBox) viewBox = fullBox();
  const at = toSketch(event);
  const factor = event.deltaY > 0 ? 1.15 : 1 / 1.15;
  viewBox = {
    x: at.x - (at.x - viewBox.x) * factor,
    y: at.y - (at.y - viewBox.y) * factor,
    w: viewBox.w * factor,
    h: viewBox.h * factor,
  };
  draw();
}, { passive: false });

el.fit.addEventListener("click", function () {
  viewBox = null;
  drawFitted();
});

// 窓の大きさが変わると、図の1単位の画素も変わる。字の大きさを保つために描き直す
window.addEventListener("resize", function () {
  if (view && !insideId) drawFitted();
});

el.outside.addEventListener("click", openOutside);
el.place.addEventListener("change", function () {
  if (el.place.value) openInside(el.place.value);
  else openOutside();
});

el.origin.addEventListener("change", function () {
  vscode.postMessage({ type: "origin", id: el.origin.value || null });
});

window.addEventListener("message", function (event) {
  const message = event.data;
  if (!message || message.type !== "sketch") return;
  if (holdingChip) {
    // どこを示すかの頼みは1回しか来ないので、次の図で上書きしても残す
    if (waiting && waiting.focusId && !message.data.focusId) message.data.focusId = waiting.focusId;
    waiting = message.data;
    return;
  }
  receive(message.data);
});

function receiveWaiting() {
  if (holdingChip || !waiting) return;
  const data = waiting;
  waiting = null;
  receive(data);
}

function receive(data) {
  view = data;
  pending = null;
  if (view.focusId) {
    selectedId = view.focusId;
    // 建物の中の場所なら、その建物の中の図を開いて示す
    insideId = placeOf(selectedId).building;
  }
  if (insideId && !buildingOf(insideId)) insideId = null;
  if (selectedId && !view.locations.some(function (l) { return l.id === selectedId; })) selectedId = null;
  el.title.textContent = view.title;
  drawOrigin();
  drawAll();
}

vscode.postMessage({ type: "ready" });
</script>
</body>
</html>`;
}
