import { escapeHtml } from "../core/htmlEscape";
import { reportFocusWithoutPointerScript } from "./focusReportScript";

/**
 * メニューの画面（設計書6.124.5 の 2-2 イ）。左の列の1つのビューに出す。
 *
 * **画面は、受け取った物を描くだけにする。** 並びも、押せるかも、わけの文も、拡張機能が
 * 決めて渡す（`core/mainMenuView.ts`）。ここが自分で持つのは、見え方の覚えだけ——
 * 開いた分類と手順・作品の一覧の開き閉じ・打ちかけの探す字・焦点。
 *
 * ## 作り直さず、替わった所だけを直す
 *
 * 件数や種類が届くたびに中身を作り直すと、押そうとした所が動き、焦点が外れ、変換中の字が
 * 壊れる。そこで `patch` が前の中身と比べて違う所だけを書き換える。探す欄は最初から HTML に
 * 置き、描き直しの相手にしない。
 *
 * ## 作者の字は、字としてだけ入れる
 *
 * 作品の題や説明を HTML として流し込まない（`textContent` と `setAttribute` だけを使う）。
 *
 * 台本は文字列なので、中にバッククォートも `${` も置かない。
 */
export function buildMainMenuHtml(
  nonce: string,
  cspSource: string,
  options: {
    /** 絵（codicon）の CSS を `asWebviewUri` で変えた URI。無ければ絵が出ないだけで、押せる */
    codiconsCssUri?: string;
  } = {}
): string {
  const codicons = options.codiconsCssUri
    ? `<link rel="stylesheet" href="${escapeHtml(options.codiconsCssUri)}">\n`
    : "";
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}'; font-src ${cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>メニュー</title>
${codicons}<style nonce="${nonce}">${MAIN_MENU_CSS}</style>
</head>
<body>
<div id="top">
  <div id="pick"></div>
  <div id="notice" role="status"></div>
</div>
<div id="works" data-nav="works" role="group" aria-label="作品" hidden></div>
<div id="quick" class="chips" data-nav="quick" role="group" aria-label="よく使う操作"></div>
<div id="editor" data-nav="editor" role="group" aria-label="校閲の手順"></div>
<input id="q" type="search" placeholder="操作を探す" aria-label="操作を探す" autocomplete="off" spellcheck="false" maxlength="200">
<div id="found" data-nav="found" role="group" aria-label="探した操作" hidden></div>
<div id="cats" data-nav="cats" role="group" aria-label="分類"></div>
<div id="list" data-nav="list" role="group" aria-label="操作"></div>
<div id="live" role="status"></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
${reportFocusWithoutPointerScript("vscode")}
${MAIN_MENU_SCRIPT}
</script>
</body>
</html>`;
}

/*
  色は VS Code のテーマの変数だけ（明るい・暗い・高いコントラスト）。大きさは試作に合わせる。
  200px の幅でも横に送らせないため、どの箱も min-width: 0 にし、長い字は省くか折り返す。
*/
export const MAIN_MENU_CSS = `
* { box-sizing: border-box; min-width: 0; }
[hidden] { display: none !important; }
:root {
  --line: var(--vscode-contrastBorder, var(--vscode-panel-border, var(--vscode-widget-border, var(--vscode-disabledForeground))));
  --dim: var(--vscode-descriptionForeground, var(--vscode-foreground));
}
body {
  margin: 0;
  padding: 0 6px 12px;
  overflow-x: hidden;
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  line-height: 1.5;
  color: var(--vscode-sideBar-foreground, var(--vscode-foreground));
  background: var(--vscode-sideBar-background);
}
button {
  font: inherit;
  color: inherit;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 0 7px;
  cursor: pointer;
  text-align: start;
  scroll-margin: 48px 0 12px;
}
button:hover { background: var(--vscode-list-hoverBackground); }
button:focus { outline: none; }
button:focus-visible, #q:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.codicon { flex: none; }
/* 作品名は、並びをどこまで送っても見える所に置く。操作は、ここに出ている作品で動く */
#top { position: sticky; top: 0; z-index: 1; padding: 4px 0; background: var(--vscode-sideBar-background); }
#pick { display: flex; align-items: center; gap: 2px; }
.big { flex: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 0 6px; min-height: 30px; border-color: var(--line); font-weight: 600; }
.nm { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ib { flex: none; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; }
.box { border: 1px solid var(--line); border-radius: 4px; padding: 6px 8px; margin: 4px 0; overflow-wrap: anywhere; }
.box p { margin: 0; }
.why { flex-basis: 100%; }
#notice > .box { border-color: var(--vscode-focusBorder); }
#works { border: 1px solid var(--line); border-radius: 4px; padding: 3px 0; margin-bottom: 6px; }
.row { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 26px; border-radius: 0; }
.small { flex: none; font-size: 0.85em; color: var(--dim); }
/* 見分けの字は長いことがある。題を押し出さないよう、一覧では幅の半分まで、選んだ作品では次の行に出す
   （違う所は字の頭に来るので、終わりを省く） */
.big > .small, .row > .small { max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; }
.big > .small { order: 1; flex: 0 0 100%; max-width: 100%; padding: 0 0 3px 22px; }
.rule { border-top: 1px solid var(--line); margin-top: 3px; padding-top: 3px; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; }
.chip { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0 5px; max-width: 100%; min-height: 24px; border-color: var(--line); overflow-wrap: anywhere; }
.ai, .suffix, .hint { font-size: 0.8em; color: var(--dim); }
.count {
  font-size: 0.8em;
  line-height: 1.4;
  padding: 0 5px;
  border-radius: 8px;
  color: var(--vscode-badge-foreground);
  background: var(--vscode-badge-background);
  border: 1px solid var(--vscode-contrastBorder, transparent);
}
.gray > .t, .gray > .codicon { color: var(--vscode-disabledForeground, var(--dim)); }
.gray { border-style: dashed; }
.cap { margin: 6px 2px 2px; font-size: 0.9em; color: var(--dim); overflow-wrap: anywhere; }
#q {
  width: 100%;
  height: 28px;
  margin: 8px 0 4px;
  padding: 0 8px;
  font: inherit;
  color: var(--vscode-input-foreground);
  background: var(--vscode-input-background);
  border: 1px solid var(--vscode-input-border, var(--line));
  border-radius: 4px;
}
#q::placeholder { color: var(--vscode-input-placeholderForeground); }
.hit { display: block; width: 100%; padding: 4px 6px; border-radius: 0; border-bottom-color: var(--line); overflow-wrap: anywhere; }
.hit > * { margin-inline-end: 6px; }
.hit .sum { display: block; margin: 0; font-size: 0.85em; color: var(--dim); }
/* 幅が足りなければ段を増やす。分類が横へはみ出して見えなくなることが無いように */
#cats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(28px, 1fr));
  gap: 1px;
  margin: 8px 0 4px;
  padding: 3px 0;
  border-block: 1px solid var(--line);
}
.cat { position: relative; display: grid; place-items: center; height: 28px; padding: 0; }
.cat[aria-expanded="true"] {
  color: var(--vscode-list-activeSelectionForeground, inherit);
  background: var(--vscode-list-activeSelectionBackground);
  border-color: var(--vscode-contrastActiveBorder, transparent);
}
.cat .count { position: absolute; top: 0; right: 0; padding: 0 3px; font-size: 9px; }
h2 { margin: 4px 2px; font-size: 1em; font-weight: 600; overflow-wrap: anywhere; }
.line { display: flex; align-items: flex-start; gap: 6px; margin: 2px 4px; font-size: 0.9em; color: var(--dim); overflow-wrap: anywhere; }
.step { display: flex; align-items: flex-start; gap: 6px; width: 100%; padding: 3px 4px; overflow-wrap: anywhere; }
.step .t { display: block; }
.step .small { display: block; }
.step .grow { flex: 1; }
.done { color: var(--vscode-testing-iconPassed, var(--vscode-foreground)); }
.next { color: var(--vscode-charts-blue, var(--vscode-foreground)); }
.in { padding: 2px 0 6px 22px; }
#live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
/* 光らせた物の印は、消えずに残す。瞬くのは目を引くためで、動きを減らす設定では瞬かない */
.lit { outline: 2px solid var(--vscode-focusBorder) !important; outline-offset: 0; background: var(--vscode-list-hoverBackground); }
@keyframes lit0 { 50% { outline-color: transparent; background: transparent; } }
@keyframes lit1 { 50% { outline-color: transparent; background: transparent; } }
@media (prefers-reduced-motion: no-preference) {
  .lit0 { animation: lit0 0.35s ease-in-out 2; }
  .lit1 { animation: lit1 0.35s ease-in-out 2; }
}
`;

export const MAIN_MENU_SCRIPT = `
const $ = function (id) { return document.getElementById(id); };
const q = $('q');
let view = null;
let found = null;
/* 最後に知らせた探す字。答えは、これと同じ字のものだけを出す */
let query = '';
let composing = false;
let worksOpen = false;
/* 拡張機能が「開いて見せる」と言った物を最後に受けた形。替わったときだけ従い、作者の開け閉めを残す */
let worksAsked = false;
let why = '';
let lit = null;
let litTurn = 0;
let waitingSpot = null;
let refusal = null;
/* 覚えておく見え方。cat は開いた分類の名前で、空なら作者が閉じた。まだ触っていなければ null */
const saved = vscode.getState() || {};
const ui = {
  cat: typeof saved.cat === 'string' ? saved.cat : null,
  steps: saved.steps && typeof saved.steps === 'object' ? saved.steps : {}
};
/* 並びごとに、Tab で入ったときに焦点を受ける物 */
const stops = {};

function remember() { vscode.setState({ cat: ui.cat, steps: ui.steps }); }

/* ── 描く部品。h で形を作り、patch が今の中身との違いだけを直す ── */
function h(tag, attrs, inside) {
  const node = { tag: tag, attrs: attrs || {}, text: null, kids: [] };
  if (typeof inside === 'string') node.text = inside;
  else if (inside) node.kids = inside.filter(Boolean);
  return node;
}
function icon(name, extra) {
  const safe = /^[a-z0-9-]+$/.test(name) ? name : 'blank';
  return h('i', { 'class': 'codicon codicon-' + safe + (extra ? ' ' + extra : ''), 'aria-hidden': 'true' });
}
function span(cls, text) { return h('span', { 'class': cls }, text); }

function patch(el, node) {
  const before = el.menuAttrs || [];
  const names = Object.keys(node.attrs).filter(function (name) {
    return node.attrs[name] !== null && node.attrs[name] !== undefined && node.attrs[name] !== false;
  });
  before.forEach(function (name) { if (names.indexOf(name) < 0) el.removeAttribute(name); });
  names.forEach(function (name) {
    const value = String(node.attrs[name]);
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  });
  el.menuAttrs = names;
  if (node.text !== null) {
    if (el.textContent !== node.text) el.textContent = node.text;
  } else {
    patchKids(el, node.kids);
  }
}

function keyOf(node, index) {
  return node.tag + '|' + (node.attrs['data-key'] || node.attrs['data-part'] || '#' + index);
}

function patchKids(parent, nodes) {
  const old = new Map();
  Array.prototype.slice.call(parent.childNodes).forEach(function (el) {
    if (el.menuKey && !old.has(el.menuKey)) old.set(el.menuKey, el);
    else parent.removeChild(el);
  });
  const next = nodes.map(function (node, index) {
    const key = keyOf(node, index);
    const el = old.get(key) || document.createElement(node.tag);
    old.delete(key);
    el.menuKey = key;
    patch(el, node);
    return el;
  });
  /* 要らない物を先に外す。残した物を動かさずに済み、焦点が外れにくい */
  old.forEach(function (el) { parent.removeChild(el); });
  next.forEach(function (el, index) {
    if (parent.childNodes[index] !== el) parent.insertBefore(el, parent.childNodes[index] || null);
  });
}

/* ── 探す（作者の字の入った名前で探すので、セレクターの文字列は組まない） ── */
function walk(el, visit) {
  Array.prototype.slice.call(el.childNodes).forEach(function (kid) {
    if (kid.nodeType !== 1) return;
    visit(kid);
    walk(kid, visit);
  });
}
function byKey(key) {
  let hit = null;
  walk(document.body, function (el) { if (!hit && el.getAttribute('data-key') === key) hit = el; });
  return hit;
}
function buttonsIn(el) {
  const list = [];
  walk(el, function (kid) { if (kid.tagName === 'BUTTON') list.push(kid); });
  return list;
}
function up(el, test) {
  for (let one = el; one && one.nodeType === 1; one = one.parentNode) if (test(one)) return one;
  return null;
}
function focusKey(key) {
  const el = byKey(key);
  if (el) el.focus();
  return !!el;
}

/* ── 押せる物 ── */
function litClass(key) { return lit && lit.key === key ? ' lit lit' + (litTurn % 2) : ''; }
function buttonAttrs(b, cls) {
  const blocked = b.state === 'blocked';
  return {
    type: 'button',
    'class': cls + (b.state === 'ready' ? '' : ' gray') + litClass(b.key),
    'data-key': b.key,
    'data-act': blocked ? 'why' : 'run',
    'data-command': b.command,
    'aria-disabled': blocked ? 'true' : null,
    'aria-expanded': blocked ? String(why === b.key) : null,
    'aria-label': b.name,
    title: b.tip
  };
}
function marks(b, noAi) {
  return [
    b.suffix ? span('suffix', b.suffix) : null,
    b.usesAI && !noAi ? span('ai', 'AI') : null,
    b.count > 0 ? span('count', String(b.count)) : null,
    b.hint && !b.unfit ? span('hint', b.hint) : null
  ];
}
/* わけと次にすることは、押した物のすぐ下に出す */
function whyBox(b) {
  if (b.state !== 'blocked' || why !== b.key) return null;
  return h('div', { 'class': 'box why', 'data-part': 'why:' + b.key }, [
    h('p', { 'data-part': 'hint' }, b.hint || ''),
    b.nextStep ? h('p', { 'data-part': 'next' }, b.nextStep) : null
  ]);
}
/* 絵つきの4つには AI の印を付けない（名前が「AIに相談」で、印と重なる） */
function chips(items, withIcon) {
  const out = [];
  items.forEach(function (b) {
    out.push(h('button', buttonAttrs(b, 'chip'), [withIcon ? icon(b.icon) : null, span('t', b.label)].concat(marks(b, withIcon))));
    out.push(whyBox(b));
  });
  return out.filter(Boolean);
}

/* ── 組み立て ── */
function openCategory() {
  if (!view || ui.cat === '') return null;
  const hit = view.categories.filter(function (c) { return c.label === ui.cat; })[0];
  /* 覚えた分類がいまの並びに無いときは先頭を出す。覚えは消さず、また並んだら戻す */
  return hit || view.categories[0] || null;
}
function stepOpen(step) {
  return typeof ui.steps[step.key] === 'boolean' ? ui.steps[step.key] : step.open === true;
}

function drawPick() {
  const w = view.works;
  patchKids($('pick'), [
    h('button', {
      type: 'button', 'class': 'big' + litClass(w.key), 'data-key': w.key, 'data-act': 'works',
      'aria-expanded': String(worksOpen), 'aria-controls': 'works', 'aria-label': '作品：' + w.title + (w.note ? '（' + w.note + '）' : ''), title: w.title
    }, [icon('book'), span('nm', w.title), w.note ? span('small', w.note) : null, icon(worksOpen ? 'chevron-up' : 'chevron-down')]),
    w.selectedId !== null
      ? h('button', { type: 'button', 'class': 'ib', 'data-key': 'close', 'data-act': 'close', 'aria-label': '作品を閉じる', title: '作品を閉じる' }, [icon('close')])
      : null
  ].filter(Boolean));

  $('works').hidden = !worksOpen;
  const rows = w.rows.map(function (work) {
    const on = work.id === w.selectedId;
    return h('button', {
      type: 'button', 'class': 'row', 'data-key': 'pick:' + work.id, 'data-act': 'pick', 'data-id': work.id,
      'aria-current': on ? 'true' : null, title: work.title + (work.note ? '（' + work.note + '）' : '')
    }, [icon(on ? 'check' : 'blank'), span('nm', work.title), work.note ? span('small', work.note) : null]);
  });
  if (w.empty) rows.push(h('p', { 'class': 'cap', 'data-part': 'empty' }, w.empty));
  const below = [];
  if (w.selectedId !== null) {
    below.push(h('button', { type: 'button', 'class': 'row', 'data-key': 'pick-close', 'data-act': 'close' }, [icon('blank'), span('nm', '作品を閉じる')]));
  }
  w.actions.forEach(function (b) {
    below.push(h('button', buttonAttrs(b, 'row'), [icon(b.icon), span('t', b.label)].concat(marks(b))));
    below.push(whyBox(b));
  });
  if (below.length > 0) rows.push(h('div', { 'class': 'rule', 'data-part': 'below' }, below));
  patchKids($('works'), worksOpen ? rows : []);
}

function drawNotice() {
  patchKids($('notice'), refusal ? [h('div', { 'class': 'box', 'data-part': 'refusal' }, [
    h('p', { 'data-part': 'title' }, refusal.title),
    refusal.nextStep ? h('p', { 'data-part': 'next' }, refusal.nextStep) : null
  ])] : []);
}

function stepRow(step, head, inside) {
  const opened = stepOpen(step);
  return [
    h('button', {
      type: 'button', 'class': 'step' + litClass(step.key), 'data-key': step.key, 'data-act': 'step',
      'aria-expanded': String(opened), title: step.tip
    }, head.concat([icon(opened ? 'chevron-down' : 'chevron-right')])),
    opened ? h('div', { 'class': 'in chips', 'data-part': 'in:' + step.key }, inside) : null
  ];
}
function drawEditor() {
  const e = view.editor;
  $('editor').hidden = !e;
  if (!e) { patchKids($('editor'), []); return; }
  let out = e.status.map(function (line) {
    return h('div', { 'class': 'line', 'data-part': 'line:' + line.label }, [icon(line.icon), span('t', line.label + '：' + line.value)]);
  });
  e.steps.forEach(function (step) {
    const words = h('span', { 'class': 'grow' }, [
      span('t', step.label),
      span('small', step.markText + (step.button && step.button.hint ? '・' + step.button.hint : ''))
    ]);
    const head = [icon(step.markIcon, step.mark), words];
    if (!step.button) { out = out.concat(stepRow(step, head, chips(step.items, false))); return; }
    const attrs = buttonAttrs(step.button, 'step');
    /* 進み具合は、ほかの物には無いので読み上げにも足す */
    attrs['aria-label'] = step.button.name + '、' + step.markText;
    out.push(h('button', attrs, head));
    out.push(whyBox(step.button));
  });
  out = out.concat(stepRow({ key: e.help.key, tip: e.help.label }, [icon('question'), h('span', { 'class': 'grow' }, e.help.label)], chips(e.help.items, false)));
  out.push(h('button', buttonAttrs(e.back, 'step'), [icon(e.back.icon), h('span', { 'class': 'grow' }, e.back.label)]));
  patchKids($('editor'), out.filter(Boolean));
}

function drawFound() {
  const searching = query !== '';
  $('found').hidden = !searching;
  $('cats').hidden = searching;
  $('list').hidden = searching;
  const out = [];
  if (searching && found) {
    found.items.forEach(function (b) {
      out.push(h('button', buttonAttrs(b, 'hit'), [span('t', b.label)].concat(marks(b)).concat([span('sum', b.summary)])));
      out.push(whyBox(b));
    });
    if (found.note) out.push(h('p', { 'class': 'cap', 'data-part': 'note' }, found.note));
  }
  patchKids($('found'), out.filter(Boolean));
}

function drawCategories() {
  const now = openCategory();
  patchKids($('cats'), view.categories.map(function (c) {
    return h('button', {
      type: 'button', 'class': 'cat', 'data-key': 'cat:' + c.label, 'data-act': 'cat', 'data-cat': c.label,
      'aria-expanded': String(c === now), 'aria-controls': 'list',
      'aria-label': c.label + (c.count > 0 ? '、' + c.count + '件' : ''), title: c.label
    }, [icon(c.icon), c.count > 0 ? span('count', String(c.count)) : null]);
  }));
  const name = now ? now.label : '操作';
  if ($('list').getAttribute('aria-label') !== name) $('list').setAttribute('aria-label', name);
  const out = [];
  if (now) {
    out.push(h('h2', { 'data-part': 'head' }, now.label));
    now.sections.forEach(function (section, index) {
      if (section.label) out.push(h('p', { 'class': 'cap', 'data-part': 'cap:' + now.label + '/' + section.label }, section.label));
      out.push(h('div', { 'class': 'chips', 'data-part': 'sec:' + now.label + '/' + (section.label || index) }, chips(section.items, false)));
    });
  }
  patchKids($('list'), out);
}

/* 並びごとに Tab で止まるのは1つだけにする。中は矢印で移る */
function syncStops() {
  ['works', 'quick', 'editor', 'found', 'cats', 'list'].forEach(function (id) {
    const all = buttonsIn($(id));
    const has = function (key) { return all.some(function (b) { return b.getAttribute('data-key') === key; }); };
    const now = openCategory();
    let stop = stops[id];
    if (!stop || !has(stop)) stop = id === 'cats' && now ? 'cat:' + now.label : '';
    if (!has(stop)) stop = all[0] ? all[0].getAttribute('data-key') : '';
    all.forEach(function (b) {
      const value = b.getAttribute('data-key') === stop ? '0' : '-1';
      if (b.getAttribute('tabindex') !== value) b.setAttribute('tabindex', value);
    });
  });
}

function draw() {
  drawNotice();
  if (!view) return;
  const page = document.scrollingElement;
  const top = page ? page.scrollTop : 0;
  const had = document.activeElement;
  const key = had && had.getAttribute ? had.getAttribute('data-key') : null;
  const area = had ? up(had, function (el) { return !!el.getAttribute('data-nav'); }) : null;
  drawPick();
  patchKids($('quick'), chips(view.quick, true));
  drawEditor();
  drawFound();
  drawCategories();
  syncStops();
  if (page && page.scrollTop !== top) page.scrollTop = top;
  /* 焦点のあった物が並べ直しで外れたときだけ戻す。消えていれば、その並びの入口へ */
  if (key && document.activeElement !== had && document.hasFocus()) {
    const back = byKey(key) || (area && !area.hidden ? buttonsIn(area).filter(function (b) { return b.getAttribute('tabindex') === '0'; })[0] : null);
    (back || byKey(view.works.key)).focus({ preventScroll: true });
  }
}

/* ── 作者の操作 ── */
function workId() { return view.works.selectedId; }
function setWorks(open) {
  worksOpen = open;
  draw();
  if (!open) { focusKey(view.works.key); return; }
  const on = workId();
  if (on !== null && focusKey('pick:' + on)) return;
  const first = buttonsIn($('works'))[0];
  if (first) first.focus();
}
function act(button) {
  const kind = button.getAttribute('data-act');
  const key = button.getAttribute('data-key');
  refusal = null;
  if (kind === 'works') { setWorks(!worksOpen); return; }
  if (kind === 'pick') {
    const id = button.getAttribute('data-id');
    /* 題は先に替えない。切り替えが断られることがあるので、替わった知らせを待つ */
    if (id !== workId()) vscode.postMessage({ type: 'selectWork', id: id });
    setWorks(false);
    return;
  }
  if (kind === 'close') {
    vscode.postMessage({ type: 'closeWork', workId: workId() });
    setWorks(false);
    return;
  }
  if (kind === 'cat') {
    const label = button.getAttribute('data-cat');
    const now = openCategory();
    ui.cat = now && now.label === label ? '' : label;
    remember();
  } else if (kind === 'step') {
    ui.steps[key] = button.getAttribute('aria-expanded') !== 'true';
    remember();
  } else if (kind === 'why') {
    why = why === key ? '' : key;
  } else if (kind === 'run') {
    why = '';
    vscode.postMessage({ type: 'run', command: button.getAttribute('data-command'), workId: workId() });
  }
  draw();
  if (kind === 'why' && why) {
    const box = up(button, function (el) { return !!el.getAttribute('data-nav'); });
    let text = '';
    walk(box, function (el) { if (el.getAttribute('data-part') === 'why:' + key) text = el.textContent; });
    $('live').textContent = text;
  }
}

document.addEventListener('click', function (event) {
  const button = up(event.target, function (el) { return el.tagName === 'BUTTON'; });
  if (button && view) act(button);
});

document.addEventListener('focusin', function (event) {
  const button = up(event.target, function (el) { return el.tagName === 'BUTTON'; });
  const area = button ? up(button, function (el) { return !!el.getAttribute('data-nav'); }) : null;
  if (!area) return;
  stops[area.id] = button.getAttribute('data-key');
  syncStops();
});

function focusCategory() {
  const now = openCategory();
  if (now && focusKey('cat:' + now.label)) return;
  const first = buttonsIn($('cats'))[0];
  if (first) first.focus();
}

document.addEventListener('keydown', function (event) {
  if (!view || event.isComposing || event.keyCode === 229) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const key = event.key;
  if (key === 'Escape' && worksOpen) { event.preventDefault(); setWorks(false); return; }
  if (event.target === q) {
    if (key !== 'ArrowDown' || composing) return;
    event.preventDefault();
    const first = query !== '' ? buttonsIn($('found'))[0] : null;
    if (first) first.focus();
    else if (query === '') focusCategory();
    return;
  }
  const button = up(event.target, function (el) { return el.tagName === 'BUTTON'; });
  if (!button) return;
  if (button.getAttribute('data-act') === 'works' && key === 'ArrowDown') { event.preventDefault(); setWorks(true); return; }
  const area = up(button, function (el) { return !!el.getAttribute('data-nav'); });
  if (!area) return;
  const all = buttonsIn(area);
  const at = all.indexOf(button);
  let to = null;
  if (key === 'Home') to = all[0];
  else if (key === 'End') to = all[all.length - 1];
  else if (area.id === 'cats') {
    /* 分類は横に並ぶので、左右で移り、下で開いて中へ入る */
    if (key === 'ArrowRight') to = all[at + 1];
    else if (key === 'ArrowLeft') to = all[at - 1];
    else if (key === 'ArrowUp') to = q;
    else if (key === 'ArrowDown') {
      event.preventDefault();
      if (button.getAttribute('aria-expanded') !== 'true') act(button);
      const first = buttonsIn($('list'))[0];
      if (first) first.focus();
      return;
    } else return;
  } else {
    const step = button.getAttribute('data-act') === 'step';
    const opened = button.getAttribute('aria-expanded') === 'true';
    if (step && ((key === 'ArrowRight' && !opened) || (key === 'ArrowLeft' && opened))) {
      event.preventDefault();
      act(button);
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowRight') to = all[at + 1];
    else if (key === 'ArrowUp' || key === 'ArrowLeft') {
      to = all[at - 1];
      if (!to && area.id === 'list') { event.preventDefault(); focusCategory(); return; }
      if (!to && area.id === 'found') to = q;
    } else return;
  }
  event.preventDefault();
  if (to) to.focus();
});

/* ── 探す欄。変換中は何も知らせず、欄にも触らない ── */
function sendQuery() {
  const now = q.value.trim();
  if (now === query) return;
  query = now;
  why = '';
  if (now === '') found = null;
  vscode.postMessage({ type: 'search', query: now });
  draw();
}
function endComposing() {
  composing = false;
  sendQuery();
  if (waitingSpot) { const spot = waitingSpot; waitingSpot = null; showSpot(spot); }
}
q.addEventListener('compositionstart', function () { composing = true; });
q.addEventListener('compositionend', endComposing);
q.addEventListener('input', function (event) {
  if (event.isComposing) return;
  /* 変換の終わりの知らせが落ちても、欄が効かなくなったままにしない */
  if (composing) { endComposing(); return; }
  sendQuery();
});
q.addEventListener('blur', function () { if (composing) endComposing(); });

/* ── 光らせる ── */
function showSpot(spot) {
  /* 欄の字を替えることになるので、変換が終わるまで待つ。並びがまだ無いときも待つ */
  if (composing || !view) { waitingSpot = spot; return; }
  lit = { key: spot.key };
  litTurn += 1;
  if (spot.found) {
    q.value = spot.found.query;
    query = spot.found.query;
    found = spot.found;
  } else if (spot.openCategory) {
    /* 探した答えが出ている間は分類が隠れている。光らせる物を見せるために、探すのをやめる */
    if (q.value !== '') { q.value = ''; sendQuery(); }
    ui.cat = spot.openCategory;
    remember();
  }
  if (spot.openStep) { ui.steps[spot.openStep] = true; remember(); }
  if (spot.openWorks) worksOpen = true;
  draw();
  const el = byKey(spot.key);
  if (el) el.scrollIntoView({ block: 'center' });
}

window.addEventListener('message', function (event) {
  const m = event.data;
  if (!m) return;
  if (m.type === 'view') {
    view = m.view;
    if (view.works.open !== worksAsked) { worksAsked = view.works.open; worksOpen = worksAsked; }
    draw();
    if (waitingSpot && !composing) { const spot = waitingSpot; waitingSpot = null; showSpot(spot); }
  } else if (m.type === 'found') {
    /* 打つより遅れて届いた、前の字の答えは出さない */
    if (m.found.query !== query) return;
    found = m.found;
    draw();
    $('live').textContent = found.note || found.items.length + '件';
  } else if (m.type === 'spotlight') {
    showSpot(m.spot);
  } else if (m.type === 'spotlightOff') {
    lit = null;
    waitingSpot = null;
    if (m.drop && !composing && q.value.trim() === m.drop) { q.value = ''; query = ''; found = null; }
    draw();
  } else if (m.type === 'refused') {
    refusal = m.refusal;
    draw();
  } else if (m.type === 'hello') {
    vscode.postMessage({ type: 'ready', fresh: false, query: query });
  }
});

vscode.postMessage({ type: 'ready', fresh: true, query: '' });
`;
