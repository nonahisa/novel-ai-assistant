/**
 * 設定資料の読む画面（設計書6.125。作者の決定 D0231・D0256）。
 *
 * 設定資料パネル（`settingsPanelHtml.ts`）と**同じタブの中に重ねて置く**。右上のボタンで
 * 読む画面と編集の画面を行き来し、隠れているほうも消さない——消すと、編集の欄の打ちかけの字が無くなる。
 *
 * 中身は `core/settingsReading.ts` が組む。ここは並べるだけで、名前から資料を探すことはしない。
 * スクリプトは編集の画面と同じ入れ物の中で動き、`post`・`el`・`missingNote`・`renumberedId` と
 * 呼び合いの一覧の部品（`addressRow` ほか）を分け合う。
 * 値は `textContent` で入れる（資料には作者の書いた任意の字が入る）
 */

export const settingsReaderStyles = `
body.reading #layout, body.reading #edit-bar { display: none; }
body:not(.reading) #reader { display: none; }
#edit-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--vscode-panel-border);
}
#edit-bar span { flex: 1; font-weight: bold; }
#reader { display: flex; flex: 1; min-height: 0; }
#reader-side {
  width: 220px;
  flex: none;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--vscode-panel-border);
}
body.collapsed #reader-side { display: none; }
#reader-tabs { display: flex; flex-wrap: wrap; padding: 6px 6px 0; }
#reader-tabs button {
  border: none;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--vscode-foreground);
  padding: 3px 7px;
  cursor: pointer;
  font: inherit;
  white-space: nowrap;
}
#reader-tabs button.active { border-bottom-color: var(--vscode-focusBorder); font-weight: bold; }
#reader-tabs small, #reader-main small, .reader-muted { color: var(--vscode-descriptionForeground); }
#reader-search { margin: 8px; width: calc(100% - 16px); }
#reader-list { flex: 1; overflow-y: auto; }
#reader-list button {
  display: block;
  width: 100%;
  border: none;
  background: none;
  color: var(--vscode-foreground);
  text-align: left;
  padding: 5px 12px;
  cursor: pointer;
  font: inherit;
}
#reader-list button:hover { background: var(--vscode-list-hoverBackground); }
#reader-list button.selected {
  background: var(--vscode-list-activeSelectionBackground);
  color: var(--vscode-list-activeSelectionForeground);
}
#reader-list small { margin-left: 8px; font-size: 11px; opacity: 0.75; }
#reader-list .reader-group {
  padding: 8px 12px 2px;
  font-size: 11px;
  color: var(--vscode-descriptionForeground);
}
#reader-main { flex: 1; min-width: 0; overflow-y: auto; padding: 12px 24px 48px; line-height: 1.65; }
#reader-main .page { max-width: 760px; }
.reader-nav { display: flex; gap: 6px; align-items: center; margin-bottom: 10px; }
.reader-nav .space { flex: 1; }
.reader-nav button:disabled { opacity: 0.4; cursor: default; }
#reader-main h1 { font-size: 22px; font-weight: 600; line-height: 1.35; margin: 0; }
#reader-main h1 small { font-size: 12px; font-weight: 400; margin-left: 10px; }
#reader-main h2 { font-size: 14px; font-weight: 600; margin: 24px 0 8px; }
#reader-main h2 small { font-weight: 400; margin-left: 10px; }
.reader-lead { font-size: 15px; margin: 6px 0 10px; }
.reader-text { white-space: pre-wrap; margin: 0; }
.reader-facts { display: flex; flex-wrap: wrap; gap: 2px 22px; }
.reader-facts .k { color: var(--vscode-descriptionForeground); margin-right: 7px; }
.reader-link {
  border: none;
  background: none;
  padding: 0;
  color: var(--vscode-textLink-foreground);
  cursor: pointer;
  font: inherit;
  text-align: left;
}
.reader-link:hover { text-decoration: underline; }
#reader button:focus-visible, #edit-bar button:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
.reader-strip { display: flex; gap: 1px; margin: 8px 0 0; max-width: 480px; }
.reader-strip div { flex: 1; height: 7px; background: var(--vscode-panel-border); }
.reader-strip div.on { background: var(--vscode-charts-blue, #5b8db8); }
.reader-checks {
  margin-top: 10px;
  padding: 2px 10px;
  border-radius: 3px;
  border: 1px solid var(--vscode-inputValidation-warningBorder, var(--vscode-focusBorder));
  background: var(--vscode-inputValidation-warningBackground, var(--vscode-editorWidget-background));
  color: var(--vscode-inputValidation-warningForeground, var(--vscode-foreground));
  cursor: pointer;
  font: inherit;
}
.reader-row { display: flex; gap: 12px; padding: 3px 0; }
.reader-row .k { flex: 0 0 6em; color: var(--vscode-descriptionForeground); }
.reader-row .v { flex: 1; min-width: 0; white-space: pre-wrap; }
.reader-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 8px; }
.reader-chips button {
  border: 1px solid var(--vscode-panel-border);
  border-radius: 12px;
  background: none;
  color: var(--vscode-foreground);
  padding: 1px 11px;
  cursor: pointer;
  font: inherit;
}
.reader-chips button.on {
  border-color: var(--vscode-focusBorder);
  background: var(--vscode-list-activeSelectionBackground);
  color: var(--vscode-list-activeSelectionForeground);
}
.reader-person {
  display: grid;
  grid-template-columns: 20px minmax(7em, 1.1fr) minmax(8em, 1.4fr) minmax(7em, 1fr) minmax(7em, 1fr);
  gap: 0 8px;
  padding: 5px 0;
  border-bottom: 1px solid var(--vscode-panel-border);
}
.reader-person.head { font-size: 12px; color: var(--vscode-descriptionForeground); }
.reader-person .short { display: none; }
.reader-open { border: none; background: none; padding: 0; color: var(--vscode-descriptionForeground); cursor: pointer; }
.reader-details { padding: 4px 0 8px 28px; border-bottom: 1px solid var(--vscode-panel-border); }
.reader-more { padding: 7px 0; }
.reader-change {
  display: flex;
  gap: 12px;
  width: 100%;
  border: none;
  border-bottom: 1px solid var(--vscode-panel-border);
  background: none;
  color: var(--vscode-foreground);
  padding: 6px 0;
  text-align: left;
  cursor: pointer;
  font: inherit;
}
.reader-change .k { flex: 0 0 5em; color: var(--vscode-descriptionForeground); }
.reader-change .v { flex: 1; min-width: 0; }
.reader-changes { padding: 2px 0 8px 20px; border-bottom: 1px solid var(--vscode-panel-border); }
.reader-changes .k { flex-basis: 7em; }
/* 本文の隣に並べた狭い幅。4列では1字ずつ折り返すので、1人を2段に組む */
@media (max-width: 640px) {
  #reader-main { padding: 10px 14px 40px; }
  #reader-side { width: 170px; }
  .reader-person { grid-template-columns: 20px 1fr 1.2fr; }
  .reader-person.head { display: none; }
  .reader-person .call { grid-column: 2 / -1; }
  .reader-person .call.none { display: none; }
  .reader-person .short { display: inline; color: var(--vscode-descriptionForeground); font-size: 12px; margin-right: 6px; }
}
`;

/** 編集の画面の上に置く帯。閲覧へ戻るボタンだけを持つ */
export const settingsEditBarMarkup = `
<div id="edit-bar">
  <span>設定資料の編集</span>
  <button id="to-reader" class="action secondary" type="button">閲覧</button>
</div>`;

export const settingsReaderMarkup = `
<div id="reader">
  <div id="reader-side">
    <div id="reader-tabs"></div>
    <input id="reader-search" type="text" placeholder="すべての資料から探す" aria-label="すべての資料から探す">
    <div id="reader-list"></div>
  </div>
  <div id="reader-main"></div>
</div>`;

export const settingsReaderScript = `
  // ---------------------------------------------------------------- 読む画面（設計書6.125）

  /** 「人物」などの短い名前。読む画面は一覧が細いので、編集の画面の「登場人物」より短くする */
  const READER_LABELS = {
    character: "人物",
    ability: "能力",
    organization: "組織",
    location: "場所",
    world: "世界観",
  };
  /** 関係は、呼び方のある人と登場の多い人から8人。残りは押すと出る（作者の答え D0256） */
  const READER_PEOPLE = 8;
  const READER_CHANGES = 8;
  const readerEl = {
    tabs: document.getElementById("reader-tabs"),
    search: document.getElementById("reader-search"),
    list: document.getElementById("reader-list"),
    main: document.getElementById("reader-main"),
    fromEdit: document.getElementById("to-reader"),
  };
  /** いま見えているのは読む画面か（隠れているほうも、中身は残してある） */
  let reading = true;
  let readerItems = {};
  let readerTab = "character";
  /** 開いている資料。{ kind, id, name }。作品のページは kind が "work" */
  let readerNow = null;
  /** 届いた中身。頼んだ資料が無くなっていれば null */
  let readerPage = null;
  let readerMissing = false;
  let readerBack = [];
  let readerAhead = [];
  /** ページの中で作者が開いたもの。別の資料へ移ったら閉じる */
  let readerRelation = "";
  let readerEveryone = false;
  const readerOpened = new Set();
  /** 次に届いた中身は、いちばん上から見せる */
  let readerToTop = false;

  function setReading(value) {
    reading = value;
    document.body.classList.toggle("reading", value);
    if (value) return;
    refitFields();
  }

  function sameReaderTarget(one, other) {
    return Boolean(one && other && one.kind === other.kind && one.id === other.id);
  }

  /** 開いている資料の中身を頼む。作品のページは、手元の作品情報から描く */
  function askReader() {
    if (!readerNow) return;
    if (readerNow.kind === "work") {
      renderReaderPage();
      return;
    }
    post("read", { kind: readerNow.kind, id: readerNow.id });
  }

  function forgetReaderFolds() {
    readerRelation = "";
    readerEveryone = false;
    readerOpened.clear();
    readerToTop = true;
  }

  /** 別の資料へ移る。前の資料へは「←」で戻れる */
  function openReader(target) {
    if (!sameReaderTarget(readerNow, target)) {
      if (readerNow) readerBack.push(readerNow);
      readerAhead = [];
      forgetReaderFolds();
    }
    readerNow = target;
    readerTab = target.kind;
    renderReaderSide();
    askReader();
  }

  function stepReader(from, to) {
    if (from.length === 0) return;
    if (readerNow) to.push(readerNow);
    readerNow = from.pop();
    readerTab = readerNow.kind;
    forgetReaderFolds();
    renderReaderSide();
    askReader();
  }

  /**
   * 編集の画面へ移り、いま読んでいる資料を開く。もう開いてあれば頼み直さない
   * （頼み直すと、欄がいまの値で描き直される）
   */
  function readerToEdit() {
    setReading(false);
    const target = readerNow;
    if (!target || target.kind === "work" || readerMissing) return;
    if (activeKind === target.kind && sameReaderTarget(selected, target) && sameReaderTarget(detail, target)) return;
    activeKind = target.kind;
    selected = { kind: target.kind, id: target.id };
    renderTabs();
    renderList();
    post("select", { kind: target.kind, id: target.id });
  }

  /** 編集の画面の「確認」を開く */
  function readerToChecks() {
    wantSection = { kind: readerNow.kind, id: readerNow.id, key: "check" };
    readerToEdit();
    // もう開いてあれば、描き直しは来ない
    if (!sameReaderTarget(detail, wantSection) || !sameAsShown()) return;
    setSection("check");
    wantSection = null;
  }

  readerEl.fromEdit.addEventListener("click", function () {
    setReading(true);
    if (activeKind === "work") openReader({ kind: "work", id: "" });
    else if (selected && selected.id) {
      openReader({ kind: selected.kind, id: selected.id, name: detail && sameReaderTarget(detail, selected) ? detail.name : "" });
    } else askReader();
  });

  /** 一覧が届いた。開いている資料も、いまの内容で読み直す */
  function receiveReaderItems(items) {
    if (!items) return;
    readerItems = items;
    if (!readerNow) {
      const kind = KINDS.find(function (one) { return (readerItems[one] || []).length > 0; });
      if (kind) {
        const first = readerItems[kind][0];
        readerNow = { kind: kind, id: first.id, name: first.name };
        readerTab = kind;
      }
    }
    renderReaderSide();
    if (readerNow) askReader();
    else renderReaderPage();
  }

  function receiveReaderPage(message) {
    // 待つ間に別の資料へ移っていたら捨てる
    if (!sameReaderTarget(readerNow, message)) return;
    readerPage = message.page || null;
    readerMissing = !readerPage;
    if (readerPage) readerNow.name = readerPage.name;
    renderReaderPage();
  }

  /** 番号の重なりを直した（設計書5.5.5.1）。戻る先と進む先も、同じ資料を指し続ける */
  function renumberReader(records) {
    for (const one of readerBack.concat(readerAhead, readerNow ? [readerNow] : [])) {
      if (one.kind !== "work") one.id = renumberedId(records, one);
    }
    // どちらの資料か決められないものへは、戻らない
    const known = function (one) { return one.kind === "work" || one.id !== ""; };
    readerBack = readerBack.filter(known);
    readerAhead = readerAhead.filter(known);
    if (!readerNow || known(readerNow)) return;
    readerPage = null;
    readerMissing = true;
    renderReaderPage();
  }

  // ---- 部品

  function readerNode(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function readerButton(className, text, run) {
    const button = readerNode("button", className, text);
    button.type = "button";
    button.addEventListener("click", run);
    return button;
  }

  /** 押すと開閉するもの。描き直しても焦点が残るよう、鍵を付ける */
  function readerFold(className, key, run) {
    const button = readerButton(className, "", run);
    button.dataset.fold = key;
    button.setAttribute("aria-expanded", readerOpened.has(key) ? "true" : "false");
    return button;
  }

  function toggleReaderFold(key) {
    if (readerOpened.has(key)) readerOpened.delete(key);
    else readerOpened.add(key);
    redrawReader(key);
  }

  /** 開閉のあとの描き直し。見ていた位置と、押したボタンの焦点を保つ */
  function redrawReader(key) {
    renderReaderPage();
    const pressed = key && readerEl.main.querySelector('[data-fold="' + key + '"]');
    if (pressed) pressed.focus();
  }

  function putPieces(parent, pieces) {
    for (const piece of pieces) {
      if (!piece.link) {
        parent.appendChild(document.createTextNode(piece.text));
        continue;
      }
      parent.appendChild(readerButton("reader-link", piece.text, function () {
        readerEl.search.value = "";
        openReader({ kind: piece.link.kind, id: piece.link.id, name: piece.text });
      }));
    }
    return parent;
  }

  function readerHeading(title, count) {
    const heading = readerNode("h2", "", title);
    if (count) heading.appendChild(readerNode("small", "", count));
    return heading;
  }

  // ---- 左の一覧

  function renderReaderSide() {
    readerEl.tabs.replaceChildren();
    for (const kind of KINDS.concat(["work"])) {
      const button = readerButton(kind === readerTab ? "active" : "", kind === "work" ? "作品" : READER_LABELS[kind] + " ", function () {
        readerEl.search.value = "";
        if (kind === "work") {
          openReader({ kind: "work", id: "" });
          return;
        }
        // 開いている資料はそのままにして、一覧だけを替える
        readerTab = kind;
        renderReaderSide();
      });
      if (kind !== "work") button.appendChild(readerNode("small", "", String((readerItems[kind] || []).length)));
      readerEl.tabs.appendChild(button);
    }
    renderReaderList();
  }

  function renderReaderList() {
    const top = readerEl.list.scrollTop;
    readerEl.list.replaceChildren();
    const words = readerEl.search.value.trim().toLowerCase();
    let count = 0;
    // 探すときは、どの種類にあるか分からないので全部から引く
    for (const kind of words ? KINDS : [readerTab]) {
      const items = (readerItems[kind] || []).filter(function (item) {
        return !words || item.keys.toLowerCase().indexOf(words) !== -1;
      });
      count += items.length;
      if (words && items.length > 0) readerEl.list.appendChild(readerNode("div", "reader-group", READER_LABELS[kind]));
      let mobs = false;
      for (const item of items) {
        if (item.isMob && !mobs && !words) {
          mobs = true;
          readerEl.list.appendChild(readerNode("div", "reader-group", "モブ・集団"));
        }
        const target = { kind: kind, id: item.id, name: item.name };
        const here = sameReaderTarget(readerNow, target);
        const row = readerButton(here ? "selected" : "", item.name, function () { openReader(target); });
        if (here) row.setAttribute("aria-current", "true");
        if (item.sub) row.appendChild(readerNode("small", "", item.sub));
        readerEl.list.appendChild(row);
      }
    }
    if (count === 0 && (words || readerTab !== "work")) {
      readerEl.list.appendChild(readerNode("div", "empty", words ? "見つかりません。" : "まだありません。"));
    }
    readerEl.list.scrollTop = top;
  }

  readerEl.search.addEventListener("input", renderReaderList);

  // ---- 右のページ

  function readerNav() {
    const nav = readerNode("div", "reader-nav");
    const folded = document.body.classList.contains("collapsed");
    const list = readerButton("action secondary", "一覧", function () {
      setCollapsed(!folded);
      renderReaderPage();
    });
    list.title = folded ? "一覧を出す" : "一覧を畳む";
    list.setAttribute("aria-expanded", folded ? "false" : "true");
    nav.appendChild(list);
    const back = readerButton("action secondary", "←", function () { stepReader(readerBack, readerAhead); });
    back.title = "前に見た資料へ戻る";
    back.disabled = readerBack.length === 0;
    nav.appendChild(back);
    const ahead = readerButton("action secondary", "→", function () { stepReader(readerAhead, readerBack); });
    ahead.title = "戻る前の資料へ進む";
    ahead.disabled = readerAhead.length === 0;
    nav.appendChild(ahead);
    nav.appendChild(readerNode("span", "space"));
    if (readerPage && readerNow.kind === "character") {
      nav.appendChild(readerButton("action secondary", "相関図", function () { post("relationGraph", { kind: readerNow.kind, id: readerNow.id }); }));
    }
    if (readerPage && readerNow.kind === "location") {
      nav.appendChild(readerButton("action secondary", "略図", function () { post("locationSketch", { kind: readerNow.kind, id: readerNow.id }); }));
    }
    nav.appendChild(readerButton("action", "編集", readerToEdit));
    return nav;
  }

  function renderReaderPage() {
    const top = readerToTop ? 0 : readerEl.main.scrollTop;
    readerToTop = false;
    if (readerNow && readerNow.kind === "work") readerPage = null;
    const page = readerNode("div", "page");
    page.appendChild(readerNav());
    if (readerNow && readerNow.kind === "work") putReaderWork(page);
    else if (readerPage) putReaderRecord(page, readerPage);
    else if (readerMissing) page.appendChild(readerNode("div", "empty", "この資料は見つかりません。取り下げたか、ほかの資料にまとめられています。"));
    else if (!readerNow) page.appendChild(missingNote("資料管理 → 資料抽出"));
    readerEl.main.replaceChildren(page);
    readerEl.main.scrollTop = top;
  }

  function putReaderRecord(page, record) {
    const title = readerNode("h1", "", record.name);
    if (record.reading) title.appendChild(readerNode("small", "", record.reading));
    page.appendChild(title);
    if (record.lead) page.appendChild(readerNode("p", "reader-lead", record.lead));

    const facts = readerNode("div", "reader-facts");
    for (const fact of record.facts) {
      const item = readerNode("span");
      item.appendChild(readerNode("span", "k", fact.label));
      facts.appendChild(putPieces(item, fact.pieces));
    }
    page.appendChild(facts);

    if (record.strip.length > 0) {
      const strip = readerNode("div", "reader-strip");
      strip.setAttribute("role", "img");
      strip.setAttribute("aria-label", "登場する話");
      for (const cell of record.strip) {
        const mark = readerNode("div", cell.on ? "on" : "");
        mark.title = cell.title;
        strip.appendChild(mark);
      }
      page.appendChild(strip);
    }
    if (record.checks > 0) {
      page.appendChild(readerButton("reader-checks", "確認すること " + record.checks + "件", readerToChecks));
    }
    record.blocks.forEach(function (block, index) { putReaderBlock(page, block, String(index)); });
  }

  function putReaderBlock(page, block, key) {
    page.appendChild(readerHeading(block.title, block.count));
    if (block.type === "text") page.appendChild(readerNode("p", "reader-text", block.text));
    else if (block.type === "rows") {
      for (const row of block.rows) {
        const line = readerNode("div", "reader-row");
        line.appendChild(readerNode("div", "k", row.label));
        line.appendChild(putPieces(readerNode("div", "v"), row.pieces));
        page.appendChild(line);
      }
    } else if (block.type === "links") {
      for (const item of block.items) {
        const line = putPieces(readerNode("div"), item.pieces);
        if (item.note) line.appendChild(readerNode("small", "", "　" + item.note));
        page.appendChild(line);
      }
    } else if (block.type === "people") putReaderPeople(page, block.view, key);
    else if (block.type === "changes") {
      block.changes.forEach(function (change, index) { putReaderChange(page, change, key + "-" + index); });
    }
  }

  function putReaderPeople(page, view, key) {
    if (view.notice) page.appendChild(readerNode("div", "reader-muted", view.notice));
    const toggle = addressToggle(view.toggle, readerNow);
    if (toggle) page.appendChild(toggle);
    // 絞りを替えたあとに、その種類の人が1人もいなくなることがある
    if (!view.kinds.some(function (one) { return one.kind === readerRelation; })) readerRelation = "";

    if (view.kinds.length > 0 && view.people.length > READER_PEOPLE) {
      const chips = readerNode("div", "reader-chips");
      for (const one of [{ kind: "", label: "すべて" }].concat(view.kinds)) {
        const chip = readerButton(one.kind === readerRelation ? "on" : "", one.label, function () {
          readerRelation = one.kind;
          readerEveryone = false;
          redrawReader("kind-" + one.kind);
        });
        chip.dataset.fold = "kind-" + one.kind;
        chip.setAttribute("aria-pressed", one.kind === readerRelation ? "true" : "false");
        chips.appendChild(chip);
      }
      page.appendChild(chips);
    }

    const people = view.people.filter(function (one) { return !readerRelation || one.kind === readerRelation; });
    if (people.length === 0) return;
    const head = readerNode("div", "reader-person head");
    for (const text of ["", "相手", "関係", "呼ぶとき", "呼ばれるとき"]) head.appendChild(readerNode("div", "", text));
    page.appendChild(head);

    const shownPeople = readerEveryone ? people : people.slice(0, READER_PEOPLE);
    for (const person of shownPeople) {
      const fold = key + "-" + view.people.indexOf(person);
      const row = readerNode("div", "reader-person");
      const mark = readerNode("div");
      if (person.details.length > 0) {
        const button = readerFold("reader-open", fold, function () { toggleReaderFold(fold); });
        button.textContent = readerOpened.has(fold) ? "▾" : "▸";
        button.setAttribute("aria-label", person.who.text + "との関係と呼び方の内訳");
        mark.appendChild(button);
      }
      row.appendChild(mark);
      row.appendChild(putPieces(readerNode("div"), [person.who]));
      row.appendChild(readerNode("div", "", person.relation));
      for (const call of [["呼ぶ", person.calls], ["呼ばれる", person.calledBy]]) {
        const cell = readerNode("div", call[1] ? "call" : "call none");
        cell.appendChild(readerNode("span", "short", call[0]));
        cell.appendChild(document.createTextNode(call[1]));
        row.appendChild(cell);
      }
      page.appendChild(row);
      if (!readerOpened.has(fold)) continue;
      const details = readerNode("div", "reader-details");
      for (const text of person.details) details.appendChild(readerNode("div", "", text));
      page.appendChild(details);
    }
    if (shownPeople.length < people.length) {
      page.appendChild(readerButton("reader-link reader-more", "残り" + (people.length - shownPeople.length) + "人", function () {
        readerEveryone = true;
        redrawReader("");
      }));
    }
  }

  function putReaderChange(page, change, key) {
    const head = readerFold("reader-change", key, function () { toggleReaderFold(key); });
    const open = readerOpened.has(key);
    head.appendChild(readerNode("span", "", open ? "▾" : "▸"));
    head.appendChild(readerNode("span", "k", change.label));
    head.appendChild(readerNode("span", "v", change.latest.when + "　" + change.latest.value));
    head.appendChild(readerNode("small", "", change.items.length + "件"));
    page.appendChild(head);
    if (!open) return;
    const list = readerNode("div", "reader-changes");
    const everything = readerOpened.has(key + "-all");
    for (const item of everything ? change.items : change.items.slice(0, READER_CHANGES)) {
      const line = readerNode("div", "reader-row");
      line.appendChild(readerNode("div", "k", item.when));
      const value = readerNode("div", "v", item.value);
      if (item.unconfirmed) value.appendChild(readerNode("small", "", "　要確認"));
      line.appendChild(value);
      list.appendChild(line);
    }
    if (!everything && change.items.length > READER_CHANGES) {
      list.appendChild(readerButton("reader-link reader-more", "残り" + (change.items.length - READER_CHANGES) + "件", function () {
        toggleReaderFold(key + "-all");
      }));
    }
    page.appendChild(list);
  }

  /** 作品のページ。中身は編集の画面の「作品情報」と同じ物で、呼び合いの部品も分け合う */
  function putReaderWork(page) {
    page.appendChild(readerNode("h1", "", "作品情報"));
    if (workInfo.catchphrase) page.appendChild(readerNode("p", "reader-lead", workInfo.catchphrase));
    page.appendChild(readerHeading("作品紹介文", workInfo.blurb ? workInfo.blurb.length + "字" : ""));
    page.appendChild(workInfo.blurb ? readerNode("p", "reader-text", workInfo.blurb) : missingNote("投稿脱稿 → 広報支援 → 作品紹介文"));

    const episodes = workInfo.episodes || [];
    page.appendChild(readerHeading("各話あらすじ", episodes.length > 0 ? episodes.length + "話" : ""));
    if (episodes.length === 0) page.appendChild(missingNote("資料管理 → 資料抽出 → 各話あらすじ"));
    episodes.forEach(function (episode, index) {
      const key = "episode-" + index;
      const head = readerFold("reader-change", key, function () { toggleReaderFold(key); });
      const open = readerOpened.has(key);
      head.appendChild(readerNode("span", "", open ? "▾" : "▸"));
      head.appendChild(readerNode("span", "v", episode.label));
      page.appendChild(head);
      if (open) page.appendChild(readerNode("p", "reader-text reader-details", episode.synopsis));
    });

    const view = addressView();
    page.appendChild(readerHeading("呼び合い", view.summary));
    const toggle = addressToggle(view.toggle, null);
    if (toggle) page.appendChild(toggle);
    const range = addressRangeRow(view.rangeSlider);
    if (range) page.appendChild(range);
    if (view.emptyNote) page.appendChild(readerNode("div", "empty", view.emptyNote));
    for (const line of view.usable) page.appendChild(addressRow(line));
    addressChecks(view, page, renderReaderPage);
  }

  setReading(true);
`;
