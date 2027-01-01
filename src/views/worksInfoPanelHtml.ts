import { WORK_COMPLETIONS, workCompletionLabel } from "../models/posting";
import { OWN_WORK_TO_FRAME } from "../core/ownWorksImport";
import { WORK_INFO_FIELD_LABELS } from "../core/worksInfo";
import { reportFocusWithoutPointerScript } from "./focusReportScript";

/**
 * 作品情報一覧の画面（設計書6.68.10）。一覧と作品の2つを、同じタブの中で入れ替える。
 *
 * 文字はすべて `textContent`・`value` で入れる（作品名に記号が入っても崩れない）。
 * 埋め込みのスクリプトにはテンプレート文字列を使わない（外側で展開されてしまう）。
 *
 * **打ちかけの字は `drafts` に持ち、届いた行では消さない。** 保存できた分だけを片づける。
 */
export function buildWorksInfoPanelHtml(nonce: string, cspSource: string): string {
  const completions = WORK_COMPLETIONS.map((value) => [value, workCompletionLabel(value)]);
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
:root { --line: var(--vscode-editorWidget-border, rgba(128,128,128,0.35)); --warn: var(--vscode-inputValidation-warningBorder, #b89500); --bad: var(--vscode-inputValidation-errorBorder, #be1100); --dim: var(--vscode-descriptionForeground); }
* { box-sizing: border-box; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size, 13px); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 16px 20px; max-width: 1000px; }
h1 { font-size: 1.4em; font-weight: 500; margin: 0 0 12px; overflow-wrap: anywhere; }
h2 { font-size: 1.05em; font-weight: 600; margin: 22px 0 8px; }
button { font: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 1px solid transparent; border-radius: 2px; padding: 4px 12px; cursor: pointer; }
button.sub { color: var(--vscode-button-secondaryForeground, var(--vscode-foreground)); background: var(--vscode-button-secondaryBackground, transparent); border-color: var(--line); }
button:disabled { opacity: 0.45; cursor: default; }
input, select { font: inherit; width: 100%; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--line)); padding: 5px 7px; }
input.empty { border-color: var(--warn); }
button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible, h2:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
.dim { color: var(--dim); }
.bar { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin-bottom: 10px; }
.bar input { width: 220px; } .bar select { width: auto; } .bar .push { margin-left: auto; }
.row { display: grid; grid-template-columns: minmax(0,1fr) 270px 72px 92px 190px; gap: 4px 14px; align-items: center; padding: 10px 6px; border-bottom: 1px solid var(--line); }
.row:hover { background: var(--vscode-list-hoverBackground); }
.row > * { min-width: 0; }
.row .wide { grid-column: 2 / -1; }
.name { color: var(--vscode-foreground); background: none; border: 0; padding: 0; text-align: left; font-size: 1.1em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name:hover { text-decoration: underline; }
.chips, .counts { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { color: inherit; background: none; border: 1px solid var(--line); border-radius: 10px; padding: 1px 8px; font-size: 0.92em; }
.chip:hover { border-color: var(--vscode-textLink-foreground); color: var(--vscode-textLink-foreground); }
.chip.fix { border: 1px dashed var(--warn); }
.missing { color: inherit; background: var(--vscode-inputValidation-warningBackground, transparent); border: 1px solid var(--warn); padding: 1px 8px; font-size: 0.92em; }
.unposted { color: var(--dim); background: none; border: 1px solid var(--line); padding: 1px 8px; font-size: 0.92em; }
.need { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 12px 0; padding: 8px 12px; border-left: 3px solid var(--warn); background: var(--vscode-inputValidation-warningBackground, transparent); }
.fields { display: grid; grid-template-columns: 100px minmax(0,1fr); gap: 8px 12px; align-items: center; max-width: 700px; }
.blurb { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.blurb span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
details { border: 1px solid var(--line); margin-bottom: 6px; }
summary { padding: 8px 12px; cursor: pointer; } summary b { display: inline-block; min-width: 92px; margin-right: 8px; }
details .fields { padding: 4px 14px 10px; }
.note { grid-column: 2; display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; padding: 6px 10px; border: 1px solid var(--warn); background: var(--vscode-inputValidation-warningBackground, transparent); overflow-wrap: anywhere; }
.note.bad { border-color: var(--bad); background: var(--vscode-inputValidation-errorBackground, transparent); }
.note.plain { border-color: var(--line); background: none; }
.note:empty { display: none; }
.narou input { width: auto; } .narou .note { white-space: pre-line; }
.act { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 0 14px 12px; }
.add { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; padding: 4px 0; } .add b { min-width: 104px; font-weight: 400; }
.pick { display: grid; grid-template-columns: 92px minmax(0,1fr) 300px; gap: 4px 14px; align-items: center; padding: 10px 6px; border-bottom: 1px solid var(--line); }
.pick > * { min-width: 0; overflow-wrap: anywhere; } .pick .dim { font-size: 0.92em; }
#import-note { white-space: pre-line; margin-top: 14px; } #import-apply { margin-top: 14px; }
@media (max-width: 720px) {
  .pick { grid-template-columns: 1fr; }
  body { padding: 12px 10px; }
  .row { grid-template-columns: auto auto 1fr; } .row .name, .row .chips, .row .wide { grid-column: 1 / -1; } .row .counts { justify-content: flex-end; }
  .fields { grid-template-columns: 1fr; gap: 3px; } .fields > :not(label) { margin-bottom: 7px; } .note { grid-column: 1; }
  .bar input { width: 100%; }
}
</style>
</head>
<body>
<main id="view"></main>
<script nonce="${nonce}">
(function () {
  var vscode = acquireVsCodeApi();
  ${reportFocusWithoutPointerScript("vscode")}
  var FIELDS = ${JSON.stringify(WORK_INFO_FIELD_LABELS)};
  var COMPLETIONS = ${JSON.stringify(completions)};
  var saved = vscode.getState() || {};
  var query = saved.query || "";
  var show = saved.show || "";
  var works = [];
  var rows = {};
  var current = null;
  var listTop = 0;
  // 打ちかけの字：作品 → サイト → 欄 → { from: 打ち始めたときに出ていた値, to: いまの字 }
  var drafts = {};
  var checks = {};
  var messages = {};
  var opened = {};
  // 保存を頼んで、答えを待っている分（送った字を控える）
  var saving = {};
  // 次に行が届いたら、打ちかけの出発点をいまの値へ合わせる分
  var rebase = {};
  var narou = null;
  var narouBusy = {};
  // ヘルパーから届いた一覧と、行ごとの選び（作者が触った行だけ）
  var FRAME = ${JSON.stringify(OWN_WORK_TO_FRAME)};
  var incoming = null;
  var picks = {};
  var importing = false;
  var importNote = null;
  var seq = 0;
  var composing = false;
  var renderLater = false;
  var view = document.getElementById("view");

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function button(text, cls, act) {
    var node = el("button", cls, text);
    node.type = "button";
    node.addEventListener("click", act);
    return node;
  }
  function post(message) { vscode.postMessage(message); }
  function ready(row) { return row && row.state === "ready"; }
  function keep() { vscode.setState({ query: query, show: show }); }
  function fieldId(site, field) { return "f-" + site + "-" + field; }

  /* ---- 一覧 ---- */
  function flagged(row) { return row.sites.some(function (site) { return !!site.check; }); }
  function fits(row, kind) {
    if (!kind) return true;
    // 読めない作品は、直すことがある側に入れる（絞り込みで見えなくしない）
    if (!ready(row)) return kind === "missing" && row && row.state === "error";
    return kind === "missing" ? row.missingCount > 0 || flagged(row) : row.unposted.length > 0;
  }
  function count(kind) { return works.filter(function (work) { return fits(rows[work.workId], kind); }).length; }

  function renderList() {
    current = null;
    view.textContent = "";
    view.appendChild(el("h1", "", "作品情報一覧"));
    var bar = el("div", "bar");
    var search = el("input");
    search.type = "search"; search.id = "search"; search.value = query;
    search.placeholder = "作品名で絞り込み"; search.setAttribute("aria-label", "作品名で絞り込み");
    search.addEventListener("input", function () { query = search.value; keep(); renderRows(); });
    var select = el("select");
    select.id = "show"; select.setAttribute("aria-label", "表示する作品");
    [["", "すべての作品"], ["missing", "未入力・要確認あり"], ["unposted", "未投稿のサイトあり"]].forEach(function (pair) {
      var option = el("option", "", pair[1]); option.value = pair[0]; select.appendChild(option);
    });
    select.addEventListener("change", function () { show = select.value; keep(); renderRows(); });
    bar.appendChild(search); bar.appendChild(select);
    var fromHelper = button("ヘルパーからまとめて登録", "sub push", function () { post({ type: "importRead" }); });
    fromHelper.id = "import"; bar.appendChild(fromHelper);
    view.appendChild(bar);
    var list = el("div"); list.id = "list"; view.appendChild(list);
    renderRows();
    window.scrollTo(0, listTop);
  }

  function renderRows() {
    var list = document.getElementById("list");
    if (!list) return;
    Array.prototype.forEach.call(document.getElementById("show").options, function (option) {
      option.textContent = option.textContent.replace(/（[0-9]+）$/, "") + "（" + count(option.value) + "）";
    });
    document.getElementById("show").value = show;
    var focused = document.activeElement && document.activeElement.getAttribute("data-key");
    list.textContent = "";
    var word = query.trim().toLowerCase();
    var shown = works.filter(function (work) {
      return fits(rows[work.workId], show) && work.title.toLowerCase().indexOf(word) >= 0;
    });
    shown.forEach(function (work) { list.appendChild(renderRow(work, rows[work.workId])); });
    if (shown.length === 0) list.appendChild(el("p", "dim", "当てはまる作品がありません。"));
    if (focused) {
      Array.prototype.some.call(list.querySelectorAll("[data-key]"), function (node) {
        if (node.getAttribute("data-key") !== focused) return false;
        node.focus(); return true;
      });
    }
  }

  function renderRow(work, row) {
    var line = el("div", "row");
    line.setAttribute("data-work", work.workId);
    function key(node, name) { node.setAttribute("data-key", work.workId + "/" + name); return node; }
    var name = key(button(work.title, "name", function () { openDetail(work.workId); }), "name");
    name.title = work.title;
    line.appendChild(name);
    if (!ready(row)) {
      line.appendChild(el("div", "wide dim", row && row.state === "error" ? "読み込めません。" + row.message : "読み込み中"));
      if (!row || row.state !== "error") name.disabled = true;
      return line;
    }
    var chips = el("div", "chips");
    row.sites.forEach(function (site) {
      var fine = !!site.openUrl;
      var chip = key(button((site.check ? "⚠ " : "") + site.label + (fine ? " ↗" : ""), fine ? "chip" : "chip fix", function () {
        if (fine) post({ type: "openPage", workId: work.workId, site: site.site });
        else openDetail(work.workId, fieldId(site.site, "workUrl"));
      }), site.site);
      chip.title = site.check ? "作品ページのURLを確認してください" : fine ? site.label + "の作品ページを開く" : "作品ページが未登録";
      chips.appendChild(chip);
    });
    if (row.sites.length === 0) chips.appendChild(el("span", "dim", "投稿先なし"));
    line.appendChild(chips);
    line.appendChild(el("span", row.completionLabel ? "" : "dim", row.completionLabel || "未定"));
    line.appendChild(el("span", "dim", row.lastPosted || "記録なし"));
    var counts = el("div", "counts");
    if (row.missingCount > 0) {
      counts.appendChild(key(button("未入力 " + row.missingCount, "missing", function () {
        openDetail(work.workId, missingOf(row)[0].id);
      }), "missing"));
    }
    if (row.unposted.length > 0) {
      counts.appendChild(key(button("未投稿サイト " + row.unposted.length, "unposted", function () { openDetail(work.workId, "unposted"); }), "unposted"));
    }
    line.appendChild(counts);
    return line;
  }

  /* ---- ヘルパーからまとめて登録 ---- */
  function onImport() { return !current && !!document.getElementById("import-view"); }
  function picked(row) { return picks[row.key] !== undefined ? picks[row.key] : row.initial; }
  function renderImport() {
    if (!current && !onImport()) listTop = window.scrollY;
    var top = onImport() ? window.scrollY : 0;
    var focusId = document.activeElement && document.activeElement.id;
    current = null;
    view.textContent = "";
    var bar = el("div", "bar"); bar.id = "import-view";
    var back = button("← 一覧へ戻る", "sub", function () { importNote = null; renderList(); }); back.id = "back";
    var more = button("クリップボードの一覧を追加", "sub push", function () { post({ type: "importRead" }); }); more.id = "import-more";
    bar.appendChild(back); bar.appendChild(more); view.appendChild(bar);
    view.appendChild(el("h1", "", "ヘルパーからまとめて登録"));
    if (incoming.hasMore) view.appendChild(el("p", "", "サイトの一覧には続きのページがあります。続きのページでもヘルパーで一覧を取り、「クリップボードの一覧を追加」を押してください。"));
    if (incoming.dropped > 0) view.appendChild(el("p", "", "番号か作品名を読み込めない" + incoming.dropped + "件は、除外しました。"));

    var groups = { choose: [], held: [], registered: [] };
    incoming.rows.forEach(function (row) { groups[row.state].push(row); });
    var fills = groups.registered.filter(function (row) { return row.changes.length > 0; });
    var apply = button(importing ? "登録しています…" : "登録", "", function () {
      importing = true; importNote = null;
      post({ type: "importApply", choices: groups.choose.map(function (row) { return { key: row.key, to: picked(row) }; }).filter(function (one) { return one.to; }) });
      renderImport();
    });
    apply.id = "import-apply";
    function refresh() {
      apply.disabled = importing || (fills.length === 0 && !groups.choose.some(function (row) { return picked(row); }));
    }

    if (groups.choose.length > 0) {
      view.appendChild(el("h2", "", "登録先を選ぶ作品（" + groups.choose.length + "）"));
      groups.choose.forEach(function (row, index) {
        var line = pickLine(row);
        var select = el("select"); select.id = "pick-" + index; select.disabled = importing;
        select.setAttribute("aria-label", row.title + "の登録先");
        function add(parent, value, text, off) { var option = el("option", "", text); option.value = value; option.disabled = !!off; parent.appendChild(option); }
        add(select, "", "登録しない");
        if (row.canFrame) add(select, FRAME, "「未登録の自分の作品」に並べる");
        [["おすすめ（作品名が近い）", true], ["作品", false]].forEach(function (pair) {
          var some = incoming.works.filter(function (work) { return (row.suggested.indexOf(work.workId) >= 0) === pair[1]; });
          if (some.length === 0) return;
          var group = el("optgroup"); group.label = pair[0];
          some.forEach(function (work) {
            var off = row.taken.indexOf(work.workId) >= 0;
            add(group, work.workId, work.title + (off ? "（別の番号を登録済み）" : ""), off);
          });
          select.appendChild(group);
        });
        select.value = picked(row);
        // 選んでいた作品が選べなくなった
        if (select.selectedIndex < 0 || select.options[select.selectedIndex].disabled) { delete picks[row.key]; select.value = row.initial; }
        select.addEventListener("change", function () { picks[row.key] = select.value; refresh(); });
        line.appendChild(select); view.appendChild(line);
      });
    }
    if (groups.held.length > 0) {
      view.appendChild(el("h2", "", "登録できない作品（" + groups.held.length + "）"));
      groups.held.forEach(function (row) { var line = pickLine(row); line.appendChild(el("span", "", row.message)); view.appendChild(line); });
    }
    if (groups.registered.length > 0) {
      view.appendChild(el("h2", "", "登録済みの作品（" + groups.registered.length + "）"));
      groups.registered.forEach(function (row) {
        var line = pickLine(row);
        line.appendChild(el("span", row.changes.length > 0 ? "" : "dim", "「" + row.workTitle + "」" + (row.changes.length > 0 ? "に追加：" + row.changes.join("・") : "　変更なし")));
        view.appendChild(line);
      });
    }
    var note = noteOf(importNote); note.id = "import-note"; view.appendChild(note);
    view.appendChild(apply);
    refresh();
    var again = focusId && document.getElementById(focusId);
    if (again) again.focus();
    window.scrollTo(0, top);
  }
  function pickLine(row) {
    var line = el("div", "pick"); line.setAttribute("data-key", row.key);
    line.appendChild(el("span", "", row.siteLabel));
    var name = el("div"); name.appendChild(el("div", "", row.title)); name.appendChild(el("div", "dim", row.number)); line.appendChild(name);
    return line;
  }

  /* ---- 作品 ---- */
  function missingOf(row) {
    var out = [];
    if (row.missingCompletion) out.push({ label: "状態", id: "completion" });
    if (row.missingBlurb) out.push({ label: "あらすじ", id: "blurb" });
    row.sites.forEach(function (site) {
      site.missing.forEach(function (field) { out.push({ label: site.label + "の" + FIELDS[field], id: fieldId(site.site, field) }); });
    });
    return out;
  }
  function draftsOf(workId, site) {
    var ofWork = drafts[workId] || (drafts[workId] = {});
    return ofWork[site] || (ofWork[site] = {});
  }
  function dirtySite(workId, site) {
    var held = (drafts[workId] || {})[site] || {};
    return Object.keys(held).some(function (field) { return held[field].from !== held[field].to; });
  }
  function dirty(workId) { return Object.keys(drafts[workId] || {}).some(function (site) { return dirtySite(workId, site); }); }
  function siteKey(workId, site) { return workId + "/" + site; }

  function leaveTo(to) {
    if (current && dirty(current)) { post({ type: "confirmLeave", to: to }); return; }
    go(to);
  }
  function go(to) {
    if (current) delete drafts[current];
    messages = {}; checks = {}; opened = {};
    if (to === "") renderList(); else if (to === "#import") renderImport(); else openDetail(to);
  }
  function openDetail(workId, focus) {
    if (!current) listTop = window.scrollY;
    if (current !== workId) { messages = {}; checks = {}; opened = {}; }
    current = workId;
    renderDetail();
    window.scrollTo(0, 0);
    if (focus) jump(focus);
  }
  function jump(id) {
    var node = document.getElementById(id);
    if (!node) return;
    var box = node.closest("details");
    if (box) box.open = true;
    node.scrollIntoView({ block: "center" });
    node.focus();
  }

  function renderDetail() {
    // 変換中に欄を作り直すと、打っている字が消える
    if (composing) { renderLater = true; return; }
    var row = rows[current];
    var at = works.findIndex(function (work) { return work.workId === current; });
    if (at < 0) { renderList(); return; }
    var active = document.activeElement;
    var focusId = active && active.id;
    var range = active && active.tagName === "INPUT" ? [active.selectionStart, active.selectionEnd] : null;
    var top = window.scrollY;
    view.textContent = "";

    var bar = el("div", "bar");
    var back = button("← 一覧へ戻る", "sub", function () { leaveTo(""); }); back.id = "back";
    var before = button("前の作品", "sub push", function () { leaveTo(works[(at + works.length - 1) % works.length].workId); }); before.id = "before";
    var after = button("次の作品", "sub", function () { leaveTo(works[(at + 1) % works.length].workId); }); after.id = "after";
    if (works.length < 2) { before.disabled = true; after.disabled = true; }
    bar.appendChild(back); bar.appendChild(before); bar.appendChild(after);
    view.appendChild(bar);
    view.appendChild(el("h1", "", works[at].title));

    if (!ready(row)) {
      view.appendChild(el("p", "", row && row.state === "error" ? "読み込めません。" + row.message : "読み込み中"));
    } else {
      renderWork(row);
    }
    var again = focusId && document.getElementById(focusId);
    if (again) {
      again.focus();
      if (range && range[0] !== null && again.setSelectionRange) again.setSelectionRange(range[0], range[1]);
    }
    window.scrollTo(0, top);
  }

  function renderWork(row) {
    view.appendChild(el("div", "dim", "最後の投稿 " + (row.lastPosted || "記録なし")));
    var missing = missingOf(row);
    if (missing.length > 0) {
      var need = el("div", "need"); need.appendChild(el("span", "", "未入力"));
      missing.forEach(function (item) { need.appendChild(button(item.label, "sub", function () { jump(item.id); })); });
      view.appendChild(need);
    }

    view.appendChild(el("h2", "", "作品"));
    var fields = el("div", "fields");
    var label = el("label", "", "状態"); label.htmlFor = "completion";
    var select = el("select"); select.id = "completion";
    var none = el("option", "", row.completionFromSite ? "未定（サイトでは" + row.completionLabel + "）" : "未定"); none.value = "";
    select.appendChild(none);
    COMPLETIONS.forEach(function (pair) { var option = el("option", "", pair[1]); option.value = pair[0]; select.appendChild(option); });
    select.value = row.completion || "";
    select.addEventListener("change", function () {
      post({ type: "saveCompletion", workId: row.workId, from: row.completion, to: select.value || null });
    });
    fields.appendChild(label); fields.appendChild(select);
    fields.appendChild(noteOf(messages[siteKey(row.workId, "completion")]));
    fields.appendChild(el("span", "", "あらすじ"));
    var blurb = el("div", "blurb");
    if (row.blurb) blurb.appendChild(el("span", "", row.blurb.split("\\n")[0]));
    var open = button(row.blurb ? "あらすじを開く" : "あらすじの生成", "sub", function () { post({ type: "openBlurb", workId: row.workId }); });
    open.id = "blurb"; blurb.appendChild(open); fields.appendChild(blurb);
    view.appendChild(fields);

    if (row.sites.length > 0) view.appendChild(el("h2", "", "投稿先"));
    row.sites.forEach(function (site) { view.appendChild(renderSite(row, site)); });

    if (row.unposted.length > 0) {
      var head = el("h2", "", "未投稿のサイト"); head.id = "unposted"; head.tabIndex = -1;
      view.appendChild(head);
      row.unposted.forEach(function (site) {
        var line = el("div", "add"); line.appendChild(el("b", "", site.label));
        var add = button("投稿先に追加", "sub", function () { post({ type: "configureSites", workId: row.workId }); });
        add.setAttribute("aria-label", site.label + "を投稿先に追加");
        line.appendChild(add);
        if (site.site === "neopage") {
          var copy = button("作品登録用にコピー ↗", "sub", function () { post({ type: "copyNewWork", workId: row.workId }); });
          copy.id = "copy-new-work"; line.appendChild(copy);
        }
        view.appendChild(line);
      });
    }
  }

  function noteOf(message) {
    var note = el("div", message && !message.ok ? "note bad" : "note plain", message ? message.text : "");
    note.setAttribute("role", "status");
    return note;
  }

  function renderSite(row, site) {
    var key = siteKey(row.workId, site.site);
    var held = draftsOf(row.workId, site.site);
    var box = el("details");
    box.setAttribute("data-site", site.site);
    box.open = opened[key] !== undefined ? opened[key] : site.missing.length > 0 || !!site.check;
    box.addEventListener("toggle", function () { opened[key] = box.open; });
    var summary = el("summary"); summary.appendChild(el("b", "", (site.check ? "⚠ " : "") + site.label));
    summary.appendChild(el("span", "dim", site.posted > 0 ? site.posted + "話を投稿済み　" + (site.lastPosted || "日付の記録なし") : "投稿の記録なし"));
    box.appendChild(summary);

    var fields = el("div", "fields");
    var inputs = {};
    var save = button("保存", "", function () {
      var patch = {};
      Object.keys(held).forEach(function (field) { if (held[field].from !== held[field].to) patch[field] = held[field]; });
      if (Object.keys(patch).length === 0) return;
      saving[key] = JSON.parse(JSON.stringify(patch));
      save.disabled = true;
      post({ type: "saveSite", workId: row.workId, site: site.site, patch: patch });
    });
    var urlNote = el("div", "note"); urlNote.setAttribute("role", "status");
    var status = noteOf(messages[key]);
    var idNote = el("div", "note"); idNote.setAttribute("role", "status");

    function put(field, text) {
      if (!held[field]) held[field] = { from: site.values[field], to: text };
      held[field].to = text;
      if (held[field].from === text) delete held[field];
      delete messages[key];
      refresh();
    }
    function ask(fill) {
      checks[key] = { seq: ++seq, fill: fill };
      post({ type: "checkUrl", workId: row.workId, site: site.site, seq: seq, url: inputs.workUrl.value, siteWorkId: inputs.workId.value });
    }
    function refresh() {
      var state = checks[key] || {};
      var check = state.done ? state.check : held.workUrl ? null : site.check;
      urlNote.textContent = ""; urlNote.className = "note" + (check && check.kind !== "authorOnly" ? " bad" : "");
      if (check) {
        urlNote.appendChild(el("span", "", check.message));
        if (check.readerUrl) {
          urlNote.appendChild(button("読者向けのURLに直す", "sub", function () {
            inputs.workUrl.value = check.readerUrl; put("workUrl", check.readerUrl); ask(true); inputs.workUrl.focus();
          }));
        }
      }
      idNote.textContent = "";
      if (state.done && state.siteWorkId && inputs.workId.value.trim() && inputs.workId.value.trim().toLowerCase() !== state.siteWorkId.toLowerCase()) {
        idNote.textContent = "作品ページのURLの番号は " + state.siteWorkId + " です。";
      }
      Object.keys(inputs).forEach(function (field) { inputs[field].classList.toggle("empty", site.missing.indexOf(field) >= 0 && !inputs[field].value.trim()); });
      status.textContent = messages[key] ? messages[key].text : "";
      status.className = messages[key] && !messages[key].ok ? "note bad" : "note plain";
      save.disabled = !!saving[key] || !dirtySite(row.workId, site.site) || !!(held.workUrl && check && check.kind !== "authorOnly");
    }
    function field(name, placeholder) {
      var label = el("label", "", FIELDS[name]); label.htmlFor = fieldId(site.site, name);
      var input = el("input"); input.type = "text"; input.id = label.htmlFor; input.spellcheck = false;
      input.value = held[name] ? held[name].to : site.values[name];
      input.placeholder = placeholder;
      input.addEventListener("input", function () {
        put(name, input.value);
        if (name === "workUrl") ask(true); else if (name === "workId") ask(false);
      });
      inputs[name] = input;
      fields.appendChild(label); fields.appendChild(input);
    }
    field("workUrl", site.values.workUrl ? "" : site.openUrl || "URL を貼ると、番号も入ります");
    fields.appendChild(urlNote);
    field("workId", "");
    fields.appendChild(idNote);
    field("genre", "");
    field("tags", "空白で区切る");
    if (site.siteTags) {
      var tagNote = el("div", "note plain"); tagNote.appendChild(el("span", "", (site.values.tags ? "サイトと違う：" : "サイトのタグ：") + site.siteTags));
      tagNote.appendChild(button("この値を入れる", "sub", function () { inputs.tags.value = site.siteTags; put("tags", site.siteTags); inputs.tags.focus(); }));
      fields.appendChild(tagNote);
    }
    box.appendChild(fields);
    // 届いた確かめの答えを当てる（欄を作り直さない。打っている字とカーソルを動かさないため）
    box.applyCheck = function (state) {
      if (state.fill && state.siteWorkId && !inputs.workId.value.trim()) {
        inputs.workId.value = state.siteWorkId; put("workId", state.siteWorkId);
      }
      refresh();
    };

    var act = el("div", "act"); act.appendChild(save);
    if (site.openUrl) act.appendChild(button("作品ページを開く ↗", "sub", function () { post({ type: "openPage", workId: row.workId, site: site.site }); }));
    act.appendChild(status);
    box.appendChild(act);
    if (site.site === "narou" && narou && !narou.web) box.appendChild(renderNarou(row));
    refresh();
    return box;
  }

  function renderNarou(row) {
    var part = el("div", "act narou");
    var guide = button("なろうデベロッパー利用ガイドラインを開く ↗", "sub", function () { post({ type: "narouGuideline" }); }); guide.id = "narou-guide";
    var agree = el("label"); var check = el("input"); check.type = "checkbox"; check.id = "narou-agree";
    check.checked = narou.agreed; check.disabled = !narou.opened;
    check.addEventListener("change", function () { post({ type: "narouAgree", checked: check.checked }); });
    agree.appendChild(check); agree.appendChild(document.createTextNode(" 読んで同意する"));
    var busy = !!narouBusy[row.workId];
    var get = button(busy ? "取得しています…" : "なろうAPIで取得", "sub", function () {
      narouBusy[row.workId] = true; delete messages[siteKey(row.workId, "narouApi")];
      post({ type: "narouFetch", workId: row.workId }); renderDetail();
    });
    get.id = "narou-fetch"; get.disabled = !narou.agreed || busy;
    if (!narou.agreed) { part.appendChild(guide); part.appendChild(agree); }
    part.appendChild(get);
    part.appendChild(el("span", "dim", narou.attribution));
    part.appendChild(noteOf(messages[siteKey(row.workId, "narouApi")]));
    return part;
  }

  document.addEventListener("compositionstart", function () { composing = true; });
  document.addEventListener("compositionend", function () {
    composing = false;
    // 確定の字が欄に入ってから描き直す
    if (renderLater) { renderLater = false; setTimeout(function () { if (current) renderDetail(); }, 0); }
  });

  function settle(row) {
    if (!ready(row)) return;
    row.sites.forEach(function (site) {
      var key = siteKey(row.workId, site.site);
      if (!rebase[key]) return;
      delete rebase[key];
      var held = draftsOf(row.workId, site.site);
      Object.keys(held).forEach(function (field) {
        held[field].from = site.values[field];
        if (held[field].from === held[field].to) delete held[field];
      });
    });
  }

  window.addEventListener("message", function (event) {
    var message = event.data || {};
    if (message.type === "works") {
      works = message.works;
      if (current) renderDetail(); else if (document.getElementById("list")) renderRows(); else if (!onImport()) renderList();
    } else if (message.type === "import") {
      incoming = message;
      // 作品の画面で打ちかけの字があれば、確かめてから移る
      if (message.show) { importNote = null; if (onImport()) renderImport(); else leaveTo("#import"); }
      else if (onImport()) renderImport();
    } else if (message.type === "importDone") {
      importing = false;
      importNote = { ok: message.ok, text: message.message };
      if (message.ok) picks = {};
      if (onImport()) renderImport();
    } else if (message.type === "row") {
      rows[message.row.workId] = message.row;
      settle(message.row);
      if (current === message.row.workId) renderDetail(); else if (!current) renderRows();
    } else if (message.type === "narou") {
      narou = message.state;
      if (current) renderDetail();
    } else if (message.type === "narouDone") {
      delete narouBusy[message.workId];
      messages[siteKey(message.workId, "narouApi")] = { ok: message.ok, text: message.message };
      if (current === message.workId) renderDetail();
    } else if (message.type === "leave") {
      go(message.to);
    } else if (message.type === "urlChecked") {
      var key = siteKey(message.workId, message.site);
      var state = checks[key];
      if (current !== message.workId || !state || state.seq !== message.seq) return;
      state.done = true; state.check = message.check; state.siteWorkId = message.siteWorkId;
      var box = view.querySelector("details[data-site=" + JSON.stringify(message.site) + "]");
      if (box) box.applyCheck(state);
    } else if (message.type === "saved") {
      var part = siteKey(message.workId, message.part);
      messages[part] = message.ok ? { ok: true, text: "保存しました。" } : { ok: false, text: message.message };
      var sent = saving[part];
      delete saving[part];
      if (message.part === "completion") return;
      // 保存を待つ間に打ち足した字は残す。欄の入れ物は画面が握っているので、作り直さず中だけを消す
      var held = draftsOf(message.workId, message.part);
      if (message.ok) {
        Object.keys(sent || {}).forEach(function (field) { if (held[field] && held[field].to === sent[field].to) delete held[field]; });
        delete checks[part];
      }
      if (message.ok || message.moved) rebase[part] = true;
    }
  });
  post({ type: "ready" });
})();
</script>
</body>
</html>`;
}
