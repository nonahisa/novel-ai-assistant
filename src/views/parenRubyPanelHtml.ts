import { reportFocusWithoutPointerScript } from "./focusReportScript";

/**
 * 丸括弧ルビ一覧の画面（設計書6.12.9。見本は作者の決定 D0255）。
 *
 * 語ごとにまとめ、1か所ずつ「ルビにする」「そのまま」を選ぶ。**選んだだけでは原稿は変わらない。**
 * 原稿の字は HTML に埋めず、`postMessage` で受けて `textContent` で出す
 */
export function buildParenRubyPanelHtml(nonce: string, cspSource: string): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>丸括弧ルビ一覧</title>
<style nonce="${nonce}">
* { box-sizing: border-box; }
body { margin: 0; padding: 0 16px 24px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
main { max-width: 860px; }
#bar { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; padding: 12px 0; background: var(--vscode-editor-background); border-bottom: 1px solid var(--vscode-panel-border); }
#sum { flex: 1 1 auto; }
button { font: inherit; padding: 4px 12px; cursor: pointer; border: 1px solid var(--vscode-button-border, transparent); color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
button:disabled { opacity: 0.5; cursor: default; }
button.main, button[aria-pressed="true"] { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
.word { padding: 10px 0; border-bottom: 1px solid var(--vscode-panel-border); }
.top, .row { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 4px 12px; align-items: center; padding: 3px 0; }
.dim { color: var(--vscode-descriptionForeground); margin-left: 8px; }
.go { text-align: left; border: 0; padding: 3px 6px 3px 16px; color: inherit; background: none; overflow-wrap: anywhere; }
.go:hover, .go.on { background: var(--vscode-list-hoverBackground); }
.go i { font-style: normal; color: var(--vscode-textLink-foreground); margin-right: 8px; }
mark { color: inherit; background: var(--vscode-editor-findMatchHighlightBackground); }
.pair { display: flex; gap: 4px; }
#note { white-space: pre-line; margin: 12px 0 0; padding: 6px 10px; border: 1px solid var(--vscode-inputValidation-warningBorder); background: var(--vscode-inputValidation-warningBackground, transparent); }
@media (max-width: 520px) { .row { grid-template-columns: 1fr; } .row .pair { padding-left: 16px; } }
</style>
</head>
<body>
<main>
  <div id="bar">
    <span id="sum" role="status">読み込み中</span>
    <button id="hira" type="button" disabled>ひらがなの語をまとめて選ぶ</button>
    <button id="undo" type="button" hidden>元に戻す</button>
    <button id="apply" type="button" class="main" disabled>原稿に反映</button>
  </div>
  <p id="note" role="alert" hidden></p>
  <div id="list"></div>
</main>
<script nonce="${nonce}">
(function () {
  var vscode = acquireVsCodeApi();
  ${reportFocusWithoutPointerScript("vscode")}
  var rows = [], files = [];
  // 選んだ所。「ルビにする」はこの画面だけで覚える（反映すれば一覧から消える）
  var ruby = new Set();
  // 「そのまま」。拡張機能が作品ごとに覚える。語の全部と、その行だけの2通り
  var keptWords = new Set(), keptLines = new Set();
  var selected = "", busy = false;
  var $ = function (id) { return document.getElementById(id); };

  function lineKey(row) { return JSON.stringify([row.word, row.lineText]); }
  function idOf(row) { return JSON.stringify([row.file, row.word, row.lineText, row.nth, row.of]); }
  function answer(row) {
    if (ruby.has(idOf(row))) return "ruby";
    return keptWords.has(row.word) || keptLines.has(lineKey(row)) ? "keep" : "";
  }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function keep(on, words) {
    if (words.length === 0) return;
    words.forEach(function (one) {
      var set = one.lineText === undefined ? keptWords : keptLines;
      var key = one.lineText === undefined ? one.word : JSON.stringify([one.word, one.lineText]);
      if (on) set.add(key); else set.delete(key);
    });
    vscode.postMessage({ type: "keep", on: on, words: words });
  }
  /** 語の全部を選ぶ・外す（value が空なら、まだ選んでいない形へ戻す） */
  function chooseWord(mine, value) {
    mine.forEach(function (row) { if (value === "ruby") ruby.add(idOf(row)); else ruby.delete(idOf(row)); });
    var word = mine[0].word, lines = [];
    mine.forEach(function (row) { if (keptLines.has(lineKey(row))) lines.push({ word: word, lineText: row.lineText }); });
    keep(false, lines);
    if (value === "keep") keep(true, [{ word: word }]);
    else if (keptWords.has(word)) keep(false, [{ word: word }]);
  }
  function chooseRow(row, mine, value) {
    if (mine.length === 1) { chooseWord(mine, value); return; }
    // 語の全部を「そのまま」にしたあとで1か所だけ変えるときは、残りを行ごとの「そのまま」に直す
    if (keptWords.has(row.word) && value !== "keep") {
      keep(false, [{ word: row.word }]);
      keep(true, mine.filter(function (one) { return lineKey(one) !== lineKey(row) && !ruby.has(idOf(one)); }).map(function (one) { return { word: one.word, lineText: one.lineText }; }));
    }
    if (value === "ruby") ruby.add(idOf(row)); else ruby.delete(idOf(row));
    if (value === "keep") keep(true, [{ word: row.word, lineText: row.lineText }]);
    else if (keptLines.has(lineKey(row)) && value === "") keep(false, [{ word: row.word, lineText: row.lineText }]);
  }
  function pair(name, value, choose) {
    var box = el("div", "pair");
    [["ruby", "ルビにする"], ["keep", "そのまま"]].forEach(function (one) {
      var button = el("button", "", one[1]);
      button.type = "button";
      button.setAttribute("aria-pressed", String(value === one[0]));
      button.setAttribute("aria-label", name + "を" + one[1]);
      button.disabled = busy;
      button.addEventListener("click", function () { choose(value === one[0] ? "" : one[0]); render(); });
      box.appendChild(button);
    });
    return box;
  }
  function groups() {
    var out = new Map();
    rows.forEach(function (row) { if (!out.has(row.word)) out.set(row.word, []); out.get(row.word).push(row); });
    return out;
  }
  function render() {
    var active = document.activeElement && document.activeElement.getAttribute("aria-label");
    var left = rows.filter(function (row) { return answer(row) === ""; }).length;
    var chosen = rows.filter(function (row) { return answer(row) === "ruby"; });
    $("sum").textContent = rows.length === 0 ? "漢字のあとの丸括弧に、かなだけが入った所はありません。"
      : rows.length + "か所（" + (left ? "まだ選んでいない所 " + left : "全部選びました") + "）";
    $("apply").textContent = "原稿に反映" + (chosen.length ? "（" + chosen.length + "か所）" : "");
    $("apply").disabled = busy || chosen.length === 0;
    $("hira").disabled = busy || !rows.some(isHiraLeft);
    $("undo").disabled = busy;
    var list = document.createDocumentFragment();
    groups().forEach(function (mine, word) {
      var box = el("section", "word"), top = el("div", "top"), name = el("div");
      name.appendChild(el("b", "", word));
      top.appendChild(name);
      if (mine.length > 1) {
        name.appendChild(el("span", "dim", mine.length + "か所"));
        var answers = new Set(mine.map(answer));
        top.appendChild(pair(word + "の全部", answers.size === 1 ? answer(mine[0]) : "", function (value) { chooseWord(mine, value); }));
      }
      box.appendChild(top);
      mine.forEach(function (row, at) {
        var line = el("div", "row"), go = el("button", "go" + (selected === idOf(row) ? " on" : "")), file = files[row.file];
        go.type = "button";
        go.appendChild(el("i", "", file.label));
        go.appendChild(document.createTextNode(row.before));
        go.appendChild(el("mark", "", row.mark));
        go.appendChild(document.createTextNode(row.after));
        if (file.posted) go.appendChild(el("span", "dim", "投稿済み"));
        go.setAttribute("aria-label", file.label + " " + row.line + "行目の" + word + "へ飛ぶ " + (at + 1));
        go.addEventListener("click", function () { selected = idOf(row); vscode.postMessage({ type: "open", file: row.file, line: row.line }); render(); });
        line.appendChild(go);
        line.appendChild(pair(file.label + " " + row.line + "行目の" + word + (at + 1), answer(row), function (value) { chooseRow(row, mine, value); }));
        box.appendChild(line);
      });
      list.appendChild(box);
    });
    $("list").textContent = "";
    $("list").appendChild(list);
    // 作り直すと焦点が外れる。キーで選んでいる人が、頭から送り直さずに済むようにする
    if (active) Array.prototype.some.call(document.querySelectorAll("#list button"), function (button) {
      if (button.getAttribute("aria-label") !== active) return false;
      button.focus();
      return true;
    });
  }
  function isHiraLeft(row) { return answer(row) === "" && /^.*（[ぁ-ゖゝゞー・]+）$/.test(row.word); }

  $("hira").addEventListener("click", function () { rows.filter(isHiraLeft).forEach(function (row) { ruby.add(idOf(row)); }); render(); });
  $("undo").addEventListener("click", function () { busy = true; render(); vscode.postMessage({ type: "undo" }); });
  $("apply").addEventListener("click", function () {
    var chosen = rows.filter(function (row) { return answer(row) === "ruby"; }).map(function (row) {
      return { file: row.file, word: row.word, lineText: row.lineText, nth: row.nth, of: row.of };
    });
    busy = true;
    render();
    vscode.postMessage({ type: "apply", chosen: chosen });
  });
  window.addEventListener("message", function (event) {
    var message = event.data;
    if (message.type === "list") {
      // 話の並びが変わると添字もずれるので、選んだ所は話の場所で引き直す
      var old = files.map(function (file) { return file.key; });
      var place = new Map(message.files.map(function (file, at) { return [file.key, at]; }));
      var moved = new Set();
      ruby.forEach(function (id) {
        var parts = JSON.parse(id), at = place.get(old[parts[0]]);
        if (at !== undefined) { parts[0] = at; moved.add(JSON.stringify(parts)); }
      });
      files = message.files; rows = message.rows; ruby = moved;
      keptWords = new Set(message.keptWords); keptLines = new Set(message.keptLines);
      busy = false;
      $("undo").hidden = !message.canUndo;
      $("note").textContent = message.note || "";
      $("note").hidden = !message.note;
      render();
    }
    if (message.type === "idle") { busy = false; render(); }
  });
  vscode.postMessage({ type: "ready" });
})();
</script>
</body>
</html>`;
}
