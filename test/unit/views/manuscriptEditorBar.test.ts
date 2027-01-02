import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import { MANUSCRIPT_POSTING_ACTIONS, postingActionCommand } from "../../../src/core/manuscriptKeys";

/**
 * 原稿エディターの上の列を多段にする（作者の決定 2026-11-08。設計書6.25）。
 *
 * 1段目の左は［入力］［出力］［補助］［表示］、右は話の移動・字数・保存（前の下の段から移した。
 * 設計書6.124.4）。左を押すと、読み上げの段と同じく
 * 下に2段目が開く。開くのは1つずつで、同じ言葉を押し直すと閉じ、ほかの言葉を
 * 押すと切り替わる。**今ある機能は並べ替えるだけ**（ボタンの id も動きも変えない）。
 * テキストファイルと Word は 0.147.0 から、バックアップと PDF（この話）は 0.150.0 から動く
 * （押すと拡張機能へ入口を送る）。次の版で作る入口（button.soon）は、いまは1つも無い。
 *
 * 画面へ渡る本物の HTML とスクリプトを切り出して確かめる
 * （manuscriptEditorProofMenu.test.ts と同じやり方）。
 */

const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
const code = html.slice(html.indexOf("<script"));
const markup = html.slice(html.indexOf("<body"), html.indexOf("<script"));

/** `<div id="…">` から、行頭の `</div>` までの中身 */
function block(id: string): string {
  const match = new RegExp(`<div id="${id}"[^>]*>([\\s\\S]*?)\\n</div>`).exec(markup);
  expect(match, `<div id="${id}"> が見つからない`).not.toBeNull();
  return match ? match[1] : "";
}

/** 中のボタンを並び順に（id と字） */
function buttons(source: string): Array<[string, string]> {
  return [...source.matchAll(/<button id="([^"]+)"[^>]*>([^<]*)<\/button>/g)].map((m) => [m[1], m[2]]);
}

function markedBlock(name: string): string {
  const start = code.indexOf(`/* ${name}:start */`);
  const end = code.indexOf(`/* ${name}:end */`);
  expect(start, `${name} の区切りが画面に無い`).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return code.slice(start, end);
}

function functionSource(name: string, until: string): string {
  const start = code.indexOf(`function ${name}(`);
  const end = code.indexOf(until, start);
  expect(start, `${name} が見つからない`).toBeGreaterThan(0);
  expect(end, `${name} の終わりが見つからない`).toBeGreaterThan(start);
  return code.slice(start, end);
}

describe("上の列（1段目）", () => {
  it("左に［入力］［出力］［補助］［表示］の4つだけ、右に話の移動・字数・保存が並ぶ", () => {
    const bar = block("bar");
    const right = bar.indexOf('<div id="barRight">');
    expect(right).toBeGreaterThan(0);
    expect(buttons(bar.slice(0, right)).map(([, label]) => label)).toEqual(["入力", "出力", "補助", "表示"]);
    const ids = [...bar.slice(right).matchAll(/<button id="([^"]+)"/g)].map((m) => m[1]);
    // 保存はいちばん右。最新話は、話の一覧に入るまで前と次の話の間に置く
    expect(ids).toEqual(["prev", "latest", "next", "countsButton", "saveCheck"]);
  });

  it("前の話・次の話は絵だけにし、名前を title と aria-label で持つ", () => {
    for (const [id, sign, name] of [
      ["prev", "‹", "前の話"],
      ["next", "›", "次の話"],
    ]) {
      const tag = new RegExp(`<button id="${id}"[^>]*>[^<]*</button>`).exec(block("bar"))?.[0] ?? "";
      expect(tag, id).toContain(`>${sign}<`);
      expect(tag, id).toMatch(new RegExp(`title="${name}`));
      expect(tag, id).toContain(`aria-label="${name}"`);
    }
  });

  it("どの言葉も、開く段を名乗る（読み上げソフトにも開いているかが伝わる）", () => {
    for (const [id, tray] of [
      ["trayInput", "input"],
      ["trayOutput", "output"],
      ["trayAssist", "assist"],
      ["trayView", "view"],
    ]) {
      const tag = new RegExp(`<button id="${id}"[^>]*>`).exec(block("bar"))?.[0] ?? "";
      expect(tag, id).toContain(`data-tray="${tray}"`);
      expect(tag, id).toContain('aria-expanded="false"');
      // 段の中身の一覧は、開けばボタンが並ぶので title では言わない（設計書6.82.1）
      expect(tag, id).not.toContain("title=");
    }
  });
});

describe("2段目の中身", () => {
  it("入力：テキストファイルから・バックアップから・Word から・口述（［整える］［やめる］は口述中だけ）", () => {
    expect(buttons(block("rowInput"))).toEqual([
      ["importText", "テキストファイルから"],
      ["importBackup", "バックアップから"],
      ["importWord", "Word から"],
      ["dictate", "口述"],
      ["dictateClean", "整える"],
      ["dictateCancel", "やめる"],
    ]);
    // 口述中だけ出す動きは今のまま
    expect(block("rowInput")).toMatch(/<button id="dictateClean" class="dictate-on"/);
    expect(html).toContain("body.dictating .dictate-on { display: inline-block; }");
  });

  it("出力：投稿・読み上げ・PDF・音声に書き出す（読み上げを押すと、今の読み上げの段が開く）", () => {
    expect(buttons(block("rowOutput"))).toEqual([
      ["posting", "投稿"],
      ["aloudToggle", "読み上げ"],
      ["exportPagePdf", "PDF（この話）"],
      ["exportVoice", "音声に書き出す"],
    ]);
    expect(block("rowOutput")).toMatch(/<button id="posting" aria-haspopup="menu"/);
    // 読み上げの段は今のまま（［音声に書き出す］も含む）
    expect(block("aloud")).toContain('id="aloudVoiceExport"');
  });

  it("補助：校正・単話プロット・設定一括抽出・ルビ・傍点", () => {
    expect(buttons(block("rowAssist"))).toEqual([
      ["proof", "校正"],
      ["episodePlot", "単話プロット"],
      // 開いている話だけの抽出（設計書6.17.2。作者の答え 2026-12-24）。並びの2つと同じで説明は付けない
      ["extractEpisode", "設定一括抽出"],
      ["ruby", "ルビ"],
      ["emph", "傍点"],
    ]);
    expect(new RegExp('<button id="extractEpisode"[^>]*>').exec(markup)?.[0]).not.toContain("title=");
  });

  it("表示：縦書き／横書き・書体・ー・＋・note風・貼り付け後（note の2つは note の作品のときだけ）", () => {
    expect(buttons(block("rowView")).map(([id]) => id)).toEqual([
      "dir",
      "font",
      "smaller",
      "bigger",
      "findingLines",
      "noteStyle",
      "notePv",
      "noteFace",
    ]);
    // 書く画面の切り替えは、拡張機能が出すと決めるまで隠しておく（設計書6.69）
    expect(block("rowView")).toContain('<button id="noteFace" hidden>note の画面で書く</button>');
    expect(block("rowView")).toMatch(/<button id="noteStyle" class="note-only"/);
    expect(block("rowView")).toMatch(/<button id="notePv" class="note-only"/);
  });

  it("今ある操作のボタンは、どれか1つの段に1回だけある（なくしても、2つにもしない）", () => {
    const rows = ["rowInput", "rowOutput", "rowAssist", "rowView"].map(block).join("\n");
    for (const id of [
      "dir", "ruby", "emph", "aloudToggle", "episodePlot", "extractEpisode", "proof", "noteStyle", "notePv",
      "font", "smaller", "bigger", "dictate", "dictateClean", "dictateCancel",
    ]) {
      expect(markup.split(`<button id="${id}"`).length - 1, id).toBe(1);
      expect(rows, id).toContain(`<button id="${id}"`);
    }
  });

  it("段は畳んで始まり、狭い窓では折り返す（はみ出さない）", () => {
    expect(html).toMatch(/\.tray \{[^}]*display: none;[^}]*flex-wrap: wrap;/);
    expect(html).toContain(".tray.open { display: flex; }");
    // 区切りの線も段の中で引く
    expect(html).toMatch(/#bar \.sep,\s*\.tray \.sep \{/);
  });
});

/** 段の出し入れの仕掛け（trays の区切り）を、偽の部品で動かす */
function trayHarness(options: { aloudOpen?: boolean } = {}) {
  const env = {
    aligned: 0,
    aloudClosed: 0,
    bodyClasses: new Set<string>(options.aloudOpen ? ["aloud"] : []),
    toggles: [] as Array<{ tray: string; on: boolean; expanded: string; click: () => void }>,
    rows: [] as Array<{ tray: string; open: boolean }>,
  };
  for (const tray of ["input", "output", "assist", "view"]) {
    env.toggles.push({ tray, on: false, expanded: "false", click: () => undefined });
    env.rows.push({ tray, open: false });
  }
  const api = new Function(
    "env",
    `
    function scheduleAlignMarks() { env.aligned += 1; }
    function aloudCloseRow() { env.aloudClosed += 1; env.bodyClasses.delete("aloud"); }
    const document = {
      body: { classList: { contains(name) { return env.bodyClasses.has(name); } } },
      querySelectorAll(selector) {
        if (selector === "#bar .tray-toggle") {
          return env.toggles.map((toggle) => ({
            dataset: { tray: toggle.tray },
            classList: { toggle(name, on) { if (name === "on") toggle.on = on; } },
            setAttribute(name, value) { if (name === "aria-expanded") toggle.expanded = value; },
            addEventListener(type, fn) { if (type === "click") toggle.click = fn; },
          }));
        }
        if (selector === ".tray") {
          return env.rows.map((row) => ({
            dataset: { tray: row.tray },
            classList: { toggle(name, on) { if (name === "open") row.open = on; } },
          }));
        }
        return [];
      },
    };
    ${markedBlock("trays")}
    return { trayShow, opened: () => trayOpen };
    `
  )(env) as { trayShow: (name: string) => void; opened: () => string };
  const press = (tray: string) => env.toggles.find((toggle) => toggle.tray === tray)?.click();
  const openRows = () => env.rows.filter((row) => row.open).map((row) => row.tray);
  return { env, api, press, openRows };
}

describe("段の出し入れ", () => {
  it("押すと開き、同じ言葉をもう一度押すと閉じる", () => {
    const { env, press, openRows } = trayHarness();
    press("assist");
    expect(openRows()).toEqual(["assist"]);
    expect(env.toggles.find((t) => t.tray === "assist")).toMatchObject({ on: true, expanded: "true" });
    press("assist");
    expect(openRows()).toEqual([]);
    expect(env.toggles.find((t) => t.tray === "assist")).toMatchObject({ on: false, expanded: "false" });
  });

  it("ほかの言葉を押すと切り替わる（開くのは1つずつ）", () => {
    const { env, press, openRows } = trayHarness();
    press("input");
    press("view");
    expect(openRows()).toEqual(["view"]);
    expect(env.toggles.filter((t) => t.on).map((t) => t.tray)).toEqual(["view"]);
  });

  it("開け閉めのたびに用語の色の位置を測り直す（本文の面の高さが変わるため）", () => {
    const { env, press } = trayHarness();
    press("input");
    press("input");
    press("view");
    expect(env.aligned).toBe(3);
  });

  it("出力の段を離れるとき、読み上げの段も畳む（見えない段が声を出し続けないように）", () => {
    const { env, press } = trayHarness({ aloudOpen: true });
    press("output");
    expect(env.aloudClosed).toBe(0);
    press("view");
    expect(env.aloudClosed).toBe(1);
  });

  it("読み上げが開いていなければ、出力を離れても何も止めない", () => {
    const { env, press } = trayHarness();
    press("output");
    press("output");
    expect(env.aloudClosed).toBe(0);
  });

  it("拡張機能へは何も送らない（段の出し入れは画面の中で終える）", () => {
    expect(markedBlock("trays")).not.toContain("postMessage");
  });
});

describe("バックアップから・PDF（この話）（0.150.0）", () => {
  it("2つとも入口の印（soon）が外れ、何が起きるかを説明に書く", () => {
    for (const id of ["importBackup", "exportPagePdf"]) {
      const tag = new RegExp(`<button id="${id}"[^>]*>`).exec(markup)?.[0] ?? "";
      expect(tag, id).not.toContain('class="soon"');
      expect(tag, id).not.toContain("次の版で入ります");
    }
    // 何が起きるかは、押したあとの窓で言う。ボタンの title は置かない（設計書6.82.1）
    expect(new RegExp('<button id="importBackup"[^>]*>').exec(markup)?.[0]).not.toContain("title=");
    expect(new RegExp('<button id="exportPagePdf"[^>]*>').exec(markup)?.[0]).not.toContain("title=");
    // 次の版で作る入口は、いまは1つも無い
    expect(markup).not.toContain('class="soon"');
  });

  it("「PDF（この話）」は、打ちかけの字を送ってからカーソルの行を添えて送る（合本ではどの話かを行で知る）", () => {
    const env = { posted: [] as unknown[], clicks: {} as Record<string, () => void> };
    new Function(
      "env",
      `
      const vscode = { postMessage(message) { env.posted.push(message); } };
      function keyHandOver() { env.posted.push("handOver"); }
      function caretLine() { return 12; }
      const document = {
        getElementById(id) {
          return { addEventListener(type, fn) { if (type === "click") env.clicks[id] = fn; } };
        },
      };
      ${markedBlock("pdfButton")}
      `
    )(env);
    env.clicks.exportPagePdf?.();
    expect(env.posted).toEqual(["handOver", { type: "exportEpisodePdf", line: 12 }]);
  });

  it("ブラウザ版（外部プロセスを起動できない）では「PDF（この話）」を隠す。手元では HTML が変わらない", () => {
    const browser = buildManuscriptEditorHtml("NONCE123", "vscode-resource:", undefined, {
      canRunProcesses: false,
    });
    expect(new RegExp('<button id="exportPagePdf"[^>]*>').exec(browser)?.[0]).toMatch(/ hidden\b/);
    // 人物の声は手元のエンジンへ繋ぐので、［出力］の［音声に書き出す］もブラウザ版では隠す（実装ルール7）
    expect(new RegExp('<button id="exportVoice"[^>]*>').exec(browser)?.[0]).toMatch(/ hidden\b/);
    expect(new RegExp('<button id="exportVoice"[^>]*>').exec(html)?.[0]).not.toContain("hidden");
    // バックアップからはブラウザ版でも使える（番号ずらしだけを中で並べない。0.147.0 と同じ）
    expect(new RegExp('<button id="importBackup"[^>]*>').exec(browser)?.[0]).not.toContain("hidden");
    const desktop = buildManuscriptEditorHtml("NONCE123", "vscode-resource:", undefined, {
      canRunProcesses: true,
    });
    expect(desktop).toBe(html);
  });
});

/**
 * ［補助］→［設定一括抽出］（作者の答え 2026-12-24。設計書6.17.2「この話だけの抽出」）。
 * 右クリックには置かない。
 */
describe("［設定一括抽出］（この話だけの抽出）", () => {
  function pressWith(caret: number): unknown[] {
    const env = { posted: [] as unknown[], clicks: {} as Record<string, () => void> };
    new Function(
      "env",
      "caret",
      `
      const vscode = { postMessage(message) { env.posted.push(message); } };
      function keyHandOver() { env.posted.push("handOver"); }
      function caretLine() { return caret; }
      const document = {
        getElementById(id) {
          return { addEventListener(type, fn) { if (type === "click") env.clicks[id] = fn; } };
        },
      };
      ${markedBlock("extractButton")}
      `
    )(env, caret);
    env.clicks.extractEpisode?.();
    return env.posted;
  }

  it("打ちかけの字を送ってから、カーソルの行を添えて頼む（合本ではどの話かを行で知る）", () => {
    expect(pressWith(12)).toEqual(["handOver", { type: "extractThisEpisode", line: 12 }]);
  });

  it("行が分からないとき（0）も、そのまま送る。1話目とみなすのは画面の仕事ではない", () => {
    expect(pressWith(0)).toEqual(["handOver", { type: "extractThisEpisode", line: 0 }]);
  });

  it("ブラウザ版でも隠さない（［校正］［単話プロット］と同じ）", () => {
    const browser = buildManuscriptEditorHtml("NONCE123", "vscode-resource:", undefined, {
      canRunProcesses: false,
    });
    for (const id of ["proof", "episodePlot", "extractEpisode"]) {
      expect(new RegExp(`<button id="${id}"[^>]*>`).exec(browser)?.[0], id).not.toMatch(/ hidden\b/);
    }
  });

  it("編集者モードでは隠す（資料を書き換えるのは作者の操作。設計書5.6）", () => {
    expect(code).toMatch(/getElementById\("extractEpisode"\);[\s\S]{0,120}\.hidden = reviewMode;/);
  });

  it("右クリックには置かない", () => {
    const menu = functionSource("openMenu", "\n  }\n");
    expect(menu).not.toContain("extractThisEpisode");
    expect(menu).not.toContain("設定一括抽出");
  });
});

describe("［入力］の取り込み（テキストファイル・Word。0.147.0）", () => {
  function importHarness() {
    const env = {
      posted: [] as unknown[],
      clicks: {} as Record<string, () => void>,
    };
    new Function(
      "env",
      `
      const vscode = { postMessage(message) { env.posted.push(message); } };
      function keyHandOver() { env.posted.push("handOver"); }
      const document = {
        getElementById(id) {
          return { addEventListener(type, fn) { if (type === "click") env.clicks[id] = fn; } };
        },
      };
      ${markedBlock("importButtons")}
      `
    )(env);
    return env;
  }

  it("押すと、打ちかけの字を送ってから入口（text／word／backup）を拡張機能へ送る", () => {
    const env = importHarness();
    env.clicks.importText?.();
    env.clicks.importWord?.();
    env.clicks.importBackup?.();
    expect(env.posted).toEqual([
      "handOver",
      { type: "importEpisode", source: "text" },
      "handOver",
      { type: "importEpisode", source: "word" },
      "handOver",
      { type: "importEpisode", source: "backup" },
    ]);
  });

  it("入口の印（soon）は外れ、何が起きるかを説明に書く", () => {
    for (const id of ["importText", "importWord"]) {
      const tag = new RegExp(`<button id="${id}"[^>]*>`).exec(markup)?.[0] ?? "";
      expect(tag, id).not.toContain('class="soon"');
      expect(tag, id).not.toContain("次の版で入ります");
      // 上書きの確認は押したあとの窓で訊く。ボタンの title は置かない（設計書6.82.1）
      expect(tag, id).not.toContain("title=");
    }
  });
});

describe("［投稿］の品書き", () => {
  function runOpenPostingMenu() {
    const env = { items: [] as Array<{ kind: string; label: string; title: string; click?: () => void }>, posted: [] as unknown[] };
    const open = new Function(
      "env",
      `
      const vscode = { postMessage(message) { env.posted.push(message); } };
      let menuTerm = null;
      let menuOwner = "";
      function closeMenu() {}
      function keyHandOver() { env.posted.push("handOver"); }
      function caretLine() { return 7; }
      function placeMenu() {}
      const menu = {
        set innerHTML(value) { env.items.length = 0; },
        appendChild(node) { env.items.push(node.item); },
      };
      const document = {
        createElement() {
          const item = { kind: "item", label: "", title: "" };
          return {
            item,
            set className(value) { if (value === "rule") item.kind = "rule"; },
            set textContent(value) { item.label = value; },
            set title(value) { item.title = value; },
            addEventListener(type, fn) { if (type === "click") item.click = fn; },
          };
        },
      };
      ${functionSource("openPostingMenu", "function openMenu(")}
      return openPostingMenu;
      `
    )(env) as (anchor: { left: number; bottom: number }) => void;
    open({ left: 10, bottom: 30 });
    return env;
  }

  it("投稿ヘルパーへ渡す・コピー（投稿サイト用）・投稿サイト設定・投稿と読者の反応が選べる", () => {
    const { items } = runOpenPostingMenu();
    expect(items.map((item) => (item.kind === "rule" ? "―" : item.label))).toEqual([
      "投稿ヘルパーへ渡す",
      "コピー（投稿サイト用）",
      "―",
      "投稿サイト設定",
      "投稿と読者の反応…",
    ]);
    for (const item of items.filter((entry) => entry.kind === "item")) {
      expect(item.title, item.label).not.toBe("");
    }
  });

  it("コピーは今のボタンと同じ便（copyForPosting にカーソルの行を添える）", () => {
    const env = runOpenPostingMenu();
    env.items.find((item) => item.label === "コピー（投稿サイト用）")?.click?.();
    expect(env.posted).toEqual([{ type: "copyForPosting", line: 7 }]);
  });

  it("ヘルパー・設定・読者の反応は、打ちかけの字を送ってから名前で頼む", () => {
    const env = runOpenPostingMenu();
    for (const label of ["投稿ヘルパーへ渡す", "投稿サイト設定", "投稿と読者の反応…"]) {
      env.items.find((item) => item.label === label)?.click?.();
    }
    expect(env.posted).toEqual([
      "handOver",
      { type: "runPosting", action: "helper" },
      "handOver",
      { type: "runPosting", action: "settings" },
      "handOver",
      { type: "runPosting", action: "readers" },
    ]);
  });

  it("押した click で品書きがすぐ閉じないよう、ボタンでは伝わりを止める", () => {
    const start = code.indexOf('getElementById("posting").addEventListener("click"');
    expect(start).toBeGreaterThan(0);
    expect(code.slice(start, start + 300)).toContain("event.stopPropagation()");
  });

  it("画面から届く名前は表で命令へ直し、知らない名前は受け取らない", () => {
    expect(MANUSCRIPT_POSTING_ACTIONS).toEqual({
      helper: "novelai.postThisEpisode",
      settings: "novelai.configurePostingSites",
      readers: "novelai.postingAndReaders",
    });
    expect(postingActionCommand("helper")).toBe("novelai.postThisEpisode");
    expect(postingActionCommand("toString")).toBeUndefined();
    expect(postingActionCommand(undefined)).toBeUndefined();
  });
});

describe("狭い列", () => {
  it("右のまとまりが次の段へ落ち、まとまりより狭ければボタンの単位で折り返す（字の途中では折り返さない）", () => {
    expect(html).toMatch(/#bar \{[^}]*flex-wrap: wrap;/);
    expect(html).toMatch(/#barRight \{[^}]*flex-wrap: wrap;[^}]*margin-left: auto;/);
    expect(html).toContain("#barRight button { white-space: nowrap; }");
  });

  it("列の右端が窓の外へ出たときに見える幅へ詰める相手は、上の1行・内訳・本文の下の知らせ", () => {
    expect(code).toContain('["bar", "overlayTop", "notices"].forEach');
  });
});

/* ── 字数の内訳（設計書6.124.4） ── */

interface CountsPanel {
  press(target: string): boolean;
  key(init?: Record<string, unknown>): { prevented: boolean };
  open(): boolean;
  expanded(): string;
  setComposing(value: boolean): void;
}

function countsPanel(): CountsPanel {
  const env = {
    handlers: {} as Record<string, Array<(event: Record<string, unknown>) => void>>,
    classes: new Set<string>(),
    expanded: "false",
  };
  const api = new Function(
    "env",
    `
    let composing = false;
    const rlOn = false;
    function element(id) {
      return {
        id,
        contains: (target) => target === id,
        setAttribute: (name, value) => { if (name === "aria-expanded") env.expanded = value; },
        classList: {
          add: (name) => env.classes.add(id + "." + name),
          remove: (name) => env.classes.delete(id + "." + name),
        },
        addEventListener: (type, fn) => { (env.handlers[id + ":" + type] ??= []).push(fn); },
      };
    }
    const document = {
      getElementById: element,
      addEventListener: (type, fn) => { (env.handlers["document:" + type] ??= []).push(fn); },
    };
    ${markedBlock("countsPanel")}
    return { setComposing: (value) => { composing = value; } };
    `
  )(env) as { setComposing(value: boolean): void };
  const fire = (key: string, event: Record<string, unknown>) => {
    for (const fn of env.handlers[key] ?? []) fn(event);
  };
  return {
    /** 本物と同じ順（pointerdown → mousedown → click）で押す。焦点を移す既定の動きを止めたかを返す */
    press(target) {
      let prevented = false;
      const event = { target, preventDefault: () => { prevented = true; } };
      fire("document:pointerdown", event);
      fire(`${target}:mousedown`, event);
      fire(`${target}:click`, event);
      return prevented;
    },
    key(init = {}) {
      const result = { prevented: false };
      fire("document:keydown", {
        key: "Escape",
        isComposing: false,
        keyCode: 27,
        preventDefault: () => { result.prevented = true; },
        ...init,
      });
      return result;
    },
    open: () => env.classes.has("countsPanel.open"),
    expanded: () => env.expanded,
    setComposing: (value) => api.setComposing(value),
  };
}

describe("字数の内訳の開け閉め", () => {
  it("押すと開き、もう一度押すと閉じ、また押すと開く。焦点は動かさない", () => {
    const h = countsPanel();
    expect(h.press("countsButton"), "焦点を移す既定の動きを止めていない").toBe(true);
    expect(h.open()).toBe(true);
    expect(h.expanded()).toBe("true");
    h.press("countsButton");
    expect(h.open()).toBe(false);
    expect(h.expanded()).toBe("false");
    h.press("countsButton");
    expect(h.open()).toBe(true);
  });

  it("外を押すと閉じる。内訳の中を押しても閉じず、焦点も動かさない", () => {
    const h = countsPanel();
    h.press("countsButton");
    expect(h.press("countsPanel")).toBe(true);
    expect(h.open()).toBe(true);
    // 本文を押したときは、カーソルを置く既定の動きを止めない
    expect(h.press("compose")).toBe(false);
    expect(h.open()).toBe(false);
  });

  it("Esc で閉じる。変換中の Esc は変換の取り消しに任せ、既定の動きも止めない", () => {
    const h = countsPanel();
    h.press("countsButton");
    expect(h.key({ isComposing: true }).prevented).toBe(false);
    h.key({ keyCode: 229 });
    h.setComposing(true);
    h.key();
    expect(h.open(), "変換中の Esc で閉じてしまう").toBe(true);
    h.setComposing(false);
    expect(h.key().prevented).toBe(false);
    expect(h.open()).toBe(false);
  });

  it("Esc の受け口は泡の段に張る（探す欄が自分で受けて止める Esc を横取りしない）", () => {
    expect(markedBlock("countsPanel")).toMatch(/addEventListener\("keydown", function \(event\) \{[\s\S]*?\n {2}\}\);/);
  });

  it("本文の面の外に置き、場所を取らない（開け閉めで本文の面の大きさが変わらない）", () => {
    const surface = block("surface");
    expect(surface).not.toContain("countsPanel");
    expect(surface).not.toContain('id="note"');
    expect(html).toMatch(/#overlayTop \{[^}]*height: 0;/);
    expect(html).toMatch(/#countsPanel \{[^}]*position: absolute;/);
  });
});
