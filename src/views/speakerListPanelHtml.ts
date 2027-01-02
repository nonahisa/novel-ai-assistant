import { THEME_ORANGE } from "../core/themeOrange";
import { reportFocusWithoutPointerScript } from "./focusReportScript";

/**
 * 台詞の話者の画面（設計書6.42.6。見本は作者の答え D0270「A：本文の順だけ」）。
 *
 * 台詞を本文の順に並べ、話した人の名前と色を付ける。**原稿は変わらない。**
 * 原稿の字は HTML に埋めず、`postMessage` で受けて `textContent` で出す
 */
export function buildSpeakerListPanelHtml(nonce: string, cspSource: string): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>台詞の話者</title>
<style nonce="${nonce}">
* { box-sizing: border-box; }
body { margin: 0; padding: 0 16px 24px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
main { max-width: 960px; }
#bar { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 12px 0; background: var(--vscode-editor-background); border-bottom: 1px solid var(--vscode-panel-border); }
#sum { flex: 1 1 auto; }
button { font: inherit; padding: 4px 12px; cursor: pointer; border: 1px solid var(--vscode-button-border, transparent); color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
button:disabled { opacity: 0.5; cursor: default; }
button.main { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button[aria-pressed="true"] { outline: 1px solid var(--vscode-focusBorder); }
h2 { font-size: inherit; margin: 14px 0 4px; }
.row { display: grid; grid-template-columns: 9em minmax(0,1fr) auto; gap: 2px 12px; align-items: center; padding: 2px 0; }
.row.open { background: var(--vscode-inputValidation-warningBackground, var(--vscode-list-hoverBackground)); }
.gap { grid-column: 2 / 4; padding-left: 6px; color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
.who, .go { text-align: left; border: 0; padding: 3px 6px; color: inherit; background: none; overflow-wrap: anywhere; }
.who { border-left: 4px solid var(--vscode-descriptionForeground); }
.who:hover, .go:hover { background: var(--vscode-list-hoverBackground); }
.c1 .who { border-color: var(--vscode-charts-blue); }
.c2 .who { border-color: var(--vscode-charts-purple); }
.c3 .who { border-color: var(--vscode-charts-green); }
.c4 .who { border-color: ${THEME_ORANGE}; }
.c5 .who { border-color: var(--vscode-charts-red); }
.open .who { border-color: var(--vscode-charts-yellow); }
.side { display: flex; gap: 4px; justify-content: flex-end; color: var(--vscode-descriptionForeground); }
.skip { color: var(--vscode-descriptionForeground); padding-left: 9em; }
#note { white-space: pre-line; margin: 12px 0 0; padding: 6px 10px; border: 1px solid var(--vscode-inputValidation-warningBorder); background: var(--vscode-inputValidation-warningBackground, transparent); }
@media (max-width: 560px) { .row { grid-template-columns: 6em minmax(0,1fr); } .side { grid-column: 2; justify-content: flex-start; } .gap { grid-column: 2; } }
</style>
</head>
<body>
<main>
  <div id="bar">
    <span id="sum" role="status">読み込み中</span>
    <button id="open" type="button" aria-pressed="false">不明だけ</button>
    <button id="all" type="button" aria-pressed="false">すべて</button>
    <button id="run" type="button" class="main" disabled>話者の推定</button>
  </div>
  <p id="note" role="alert" hidden></p>
  <div id="list"></div>
</main>
<script nonce="${nonce}">
(function () {
  var vscode = acquireVsCodeApi();
  ${reportFocusWithoutPointerScript("vscode")}
  var sections = [], mode = "", running = false, last = "";
  // 「不明だけ」で出す行。選んでも、切り替えるか読み直すまでは消さない（押した所が動くと、続けて押せない）
  var shown = [];
  var colors = new Map();
  var $ = function (id) { return document.getElementById(id); };
  // 200話の作品は台詞が1万を越える。近づいた話だけ行を作る
  var near = new IntersectionObserver(function (seen) {
    seen.forEach(function (one) { if (one.isIntersecting) { near.unobserve(one.target); fill(one.target); } });
  }, { rootMargin: "1200px 0px" });

  function isOpen(row) { return row.state === "unknown" || row.state === "unasked"; }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(cls, text, label, act) {
    var node = el("button", cls, text);
    node.type = "button";
    if (label) node.setAttribute("aria-label", label);
    node.addEventListener("click", act);
    return node;
  }
  /** 近くで話している人物（近い順に2人まで）。会話は2人で続くことが多い */
  function nearby(rows, at) {
    var found = [];
    for (var far = 1; far <= 8 && found.length < 2; far++) [at - far, at + far].forEach(function (one) {
      var row = rows[one];
      if (row && row.speakerId && found.length < 2 && !found.some(function (before) { return before.speakerId === row.speakerId; })) found.push(row);
    });
    return found;
  }
  function rowNode(s, at) {
    var row = sections[s].rows[at], open = isOpen(row);
    var name = row.speakerName || (row.state === "unasked" ? "未推定" : "不明");
    var node = el("div", "row" + (open ? " open" : row.speakerId && colors.has(row.speakerId) ? " c" + colors.get(row.speakerId) : ""));
    node.dataset.at = at;
    var where = row.line + "行目の台詞";
    if (row.gap) node.appendChild(el("div", "gap", row.gap));
    node.appendChild(button("who", name, where + "の話者：" + name + "。選び直す", function () { vscode.postMessage({ type: "pick", section: s, row: at }); }));
    node.appendChild(button("go", row.quote, where + "へ飛ぶ " + row.quote, function () { vscode.postMessage({ type: "open", section: s, row: at }); }));
    var side = el("div", "side");
    if (open) {
      nearby(sections[s].rows, at).forEach(function (one) {
        side.appendChild(button("", one.speakerName, where + "の話者を" + one.speakerName + "にする", function () {
          vscode.postMessage({ type: "set", section: s, row: at, speakerId: one.speakerId });
        }));
      });
      side.appendChild(button("", "ほか…", where + "の話者を選ぶ", function () { vscode.postMessage({ type: "pick", section: s, row: at }); }));
    } else if (row.state === "author") side.textContent = "自分で決めた";
    else if (row.state === "text") side.textContent = "本文に名前あり";
    node.appendChild(side);
    return node;
  }
  function visible(s) {
    return mode === "all" ? sections[s].rows.map(function (_, at) { return at; }) : shown[s];
  }
  function fill(box) {
    var s = Number(box.dataset.section), before = -1;
    visible(s).forEach(function (at) {
      if (before >= 0 && at !== before + 1) box.appendChild(el("div", "skip", "⋮"));
      before = at;
      box.appendChild(rowNode(s, at));
    });
    box.style.minHeight = "";
    box.dataset.filled = "1";
  }
  function summary() {
    var count = 0, unknown = 0, unasked = 0;
    sections.forEach(function (section) { section.rows.forEach(function (row) {
      count++;
      if (row.state === "unknown") unknown++;
      if (row.state === "unasked") unasked++;
    }); });
    $("sum").textContent = count === 0 ? "台詞（「」）がありません。"
      : sections.length + "話・台詞 " + count.toLocaleString("ja-JP") + "／不明 " + unknown.toLocaleString("ja-JP") + (unasked ? "／未推定 " + unasked.toLocaleString("ja-JP") : "");
    $("run").disabled = running || count === 0;
    $("run").textContent = running ? "推定しています" : "話者の推定";
    $("open").setAttribute("aria-pressed", String(mode === "open"));
    $("all").setAttribute("aria-pressed", String(mode === "all"));
  }
  /** 不明の台詞と、その前2つ・後ろ1つ。1行だけでは誰の台詞か読み取れない */
  function choose() {
    shown = sections.map(function (section) {
      return section.rows.map(function (_, at) { return at; }).filter(function (at) {
        return [at, at + 1, at + 2, at - 1].some(function (one) { return section.rows[one] && isOpen(section.rows[one]); });
      });
    });
  }
  function render() {
    near.disconnect();
    var list = document.createDocumentFragment();
    sections.forEach(function (section, s) {
      var rows = visible(s);
      if (rows.length === 0) return;
      var box = el("section");
      box.dataset.section = s;
      box.style.minHeight = rows.length * 48 + "px";
      box.appendChild(el("h2", "", section.label));
      list.appendChild(box);
      near.observe(box);
    });
    $("list").textContent = "";
    $("list").appendChild(list);
    if (mode === "open" && !$("list").firstChild && sections.length) $("list").appendChild(el("p", "", "決まっていない台詞はありません。"));
    summary();
  }
  function paint() {
    var counts = new Map();
    sections.forEach(function (section) { section.rows.forEach(function (row) {
      if (row.speakerId) counts.set(row.speakerId, (counts.get(row.speakerId) || 0) + 1);
    }); });
    // 色は台詞の多い5人だけ。それより多いと、似た色を別の人と読み違える
    colors = new Map(Array.from(counts).sort(function (a, b) { return b[1] - a[1]; }).slice(0, 5).map(function (one, at) { return [one[0], at + 1]; }));
  }
  function change(to) { mode = to; choose(); render(); window.scrollTo(0, 0); }
  $("open").addEventListener("click", function () { change("open"); });
  $("all").addEventListener("click", function () { change("all"); });
  $("run").addEventListener("click", function () { vscode.postMessage({ type: "run" }); });

  window.addEventListener("message", function (event) {
    var message = event.data;
    if (message.type === "list") {
      $("note").textContent = message.note || "";
      $("note").hidden = !message.note;
      var now = JSON.stringify(message.sections);
      // 原稿から戻っただけなら、見ていた所のまま置く
      if (now === last) return summary();
      last = now;
      sections = message.sections;
      var any = sections.some(function (section) { return section.rows.some(function (row) { return row.speakerId; }); });
      if (!mode) mode = any ? "open" : "all";
      var top = window.scrollY;
      paint(); choose(); render();
      window.scrollTo(0, top);
    }
    if (message.type === "row") {
      var section = sections[message.section];
      if (!section || !section.rows[message.row]) return;
      section.rows[message.row] = message.value;
      last = JSON.stringify(sections);
      var active = document.activeElement && document.activeElement.closest && document.activeElement.closest(".row");
      var box = document.querySelector('section[data-section="' + message.section + '"]');
      // 隣の台詞の候補も変わるので、その話の行だけ作り直す
      if (box && box.dataset.filled) box.querySelectorAll(".row").forEach(function (old) {
        var next = rowNode(message.section, Number(old.dataset.at));
        var had = old === active;
        old.replaceWith(next);
        if (had) next.querySelector(".who").focus();
      });
      summary();
    }
    if (message.type === "running") { running = message.on; summary(); }
  });
  vscode.postMessage({ type: "ready" });
})();
</script>
</body>
</html>`;
}
