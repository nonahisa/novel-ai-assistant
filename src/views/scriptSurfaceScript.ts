/**
 * 脚本の面（入口「原稿（脚本）」。設計書6.70.3、作者の決定 2026-11-18・2026-12-06）の
 * 画面の部品。原稿エディターの画面（`manuscriptEditorHtml.ts`）へ、**脚本の面の印が
 * あるときだけ**埋め込む。印が無ければ何も埋めない（ほかの入口の HTML は1バイトも
 * 変わらない。`test/unit/views/scriptSurfaceScript.test.ts` が見張る）。
 *
 * - 案A：上の列の［柱］［ト書き］［台詞］［音・転換］・Alt+1〜4・空の行の頭の Tab・
 *   台詞の役名の候補・迷いの行の波線・音・転換の行の色
 * - 案F：役名を揃えて「「」を同じ列に（行の class だけ）、役名ごとの色（CSS Custom
 *   Highlight API）と行の端の線（行の class）
 * - 案E：柱ごとの札と、引きずって場面を移す
 *
 * ## 組んで書く面に要素を足さない（設計書6.70.2）
 *
 * 行の入れ物に付けるのは class だけ、役名の色は Highlight だけ。要素を1つでも足すと
 * 本文への直列化がずれて原稿が壊れる。札・品書きは面の外（#surface の外）に置く。
 *
 * ## 書き換えは打った字と同じ道で送る
 *
 * 行の種類の切り替え・役名の差し込み・場面の移しは、拡張機能に「どう替えるか」を訊き
 * （`features/scriptSurfaceHost.ts` → `core/scriptSurface.ts`）、返ってきた本文を画面で
 * 組み直してから、打った字と同じ `composeSend`／`send`（→ `postEdit`）で送る。文書へは
 * 変わった所だけが当たり、保存は VS Code、Ctrl+Z 1回で戻る。
 *
 * 答えを当てるのは、**訊いたときと本文が同じで、変換中でないときだけ**。変換中に押した
 * キー（Tab・Alt+数字・Enter）は日本語入力へ渡す（`imeEnterGuardScript.ts` と同じ考え方）。
 *
 * ## 文字列の決まり
 *
 * 台本は呼び側のテンプレートリテラルへ埋めるので、バッククォートも、ドル記号と波かっこの
 * 並びも置かない（`String.raw` で書いてあるので、`\n` はそのまま JavaScript の改行の書き方）。
 */

import { THEME_ORANGE } from "../core/themeOrange";
import { SCRIPT_LINE_CLASSES, SCRIPT_ROLE_MAX } from "../core/scriptLines";
import {
  SCRIPT_ALIGN_MAX,
  SCRIPT_BLANK_LINE_PATTERN,
  SCRIPT_ROLE_COLOR_SLOTS,
} from "../core/scriptSurface";
import { SCRIPT_ALT_KEY_KINDS } from "../core/scriptReading";

/** 種類のボタンの名前（上の列の並びは Alt+1〜4 と同じ） */
const KIND_LABELS: Record<string, string> = {
  hashira: "柱",
  togaki: "ト書き",
  serifu: "台詞",
  cue: "音・転換",
};

/**
 * 役名の色（枠の数は `SCRIPT_ROLE_COLOR_SLOTS`）。テーマの図表の色を借りる
 * （明るいテーマでも暗いテーマでも読める色を VS Code が選んでいる）
 */
const ROLE_COLORS: readonly string[] = [
  "var(--vscode-charts-blue, #3794ff)",
  "var(--vscode-charts-yellow, #cca700)",
  "var(--vscode-charts-purple, #b180d7)",
  "var(--vscode-charts-green, #89d185)",
  THEME_ORANGE,
  "var(--vscode-charts-red, #f14c4c)",
  "var(--vscode-terminal-ansiCyan, #11a8cd)",
  "var(--vscode-terminal-ansiMagenta, #bc3fbc)",
];

/** 揃えの列ごとの規則（案F）。列 W に、役名 N 字（N ≤ W）の台詞の「「」を置く */
function alignCss(): string {
  const rules: string[] = [];
  for (let width = 1; width <= SCRIPT_ALIGN_MAX; width++) {
    const at = `body[data-script-align="${width}"] #compose`;
    for (let cells = 1; cells <= width; cells++) {
      // 1行目は (W−N) 字の所から始まり、「「」が W 字目に来る。折り返しは W+1 字目（台詞の1字目の下）
      rules.push(
        `${at} .script-serifu.script-role-${cells} { padding-inline-start: ${width + 1}em; text-indent: -${cells + 1}em; }`
      );
    }
    // ト書きは台詞の頭の列から（本文の全角空白1字の後ろが W+1 字目）
    rules.push(`${at} .script-togaki { padding-inline-start: ${width}em; }`);
    rules.push(`${at} .script-togaki.script-bare { padding-inline-start: ${width + 1}em; }`);
  }
  return rules.join("\n");
}

/** 脚本の面の見た目。印が無いときは埋めない */
export const SCRIPT_SURFACE_CSS = [
  "",
  "/* ── 脚本の面（入口「原稿（脚本）」。設計書6.70.3。定義は views/scriptSurfaceScript.ts） ── */",
  "body.script-surface {",
  ...ROLE_COLORS.map((color, slot) => `  --novelai-role-${slot}: ${color};`),
  "}",
  "#scriptBar {",
  "  display: flex;",
  "  align-items: center;",
  "  gap: 6px;",
  "  padding: 4px 8px;",
  "  border-bottom: 1px solid var(--vscode-panel-border);",
  "  flex: 0 0 auto;",
  "  flex-wrap: wrap;",
  "}",
  "#scriptBar .sep { width: 1px; align-self: stretch; background: var(--vscode-panel-border); margin: 0 2px; }",
  "#scriptBar .key { margin-inline-start: 5px; opacity: 0.6; font-size: 11px; }",
  "#scriptUnsure { font-size: 12px; opacity: 0.8; }",
  "#scriptCards {",
  "  display: flex;",
  "  gap: 10px;",
  "  padding: 8px;",
  "  overflow-x: auto;",
  "  border-bottom: 1px solid var(--vscode-panel-border);",
  "  flex: 0 0 auto;",
  "}",
  "#scriptCards:empty { display: none; }",
  "body.script-cards-off #scriptCards { display: none; }",
  ".script-card {",
  "  position: relative;",
  "  flex: 0 0 190px;",
  "  padding: 6px 9px;",
  "  border: 1px solid var(--vscode-panel-border);",
  "  border-radius: 4px;",
  "  background: var(--vscode-editorWidget-background, rgba(127, 127, 127, 0.08));",
  "  font-size: 12px;",
  "  line-height: 1.5;",
  "  cursor: grab;",
  "  user-select: none;",
  "  touch-action: none;",
  "}",
  ".script-card.head { cursor: default; opacity: 0.7; }",
  ".script-card.current { border-color: var(--vscode-focusBorder); }",
  ".script-card.dragging { opacity: 0.55; cursor: grabbing; }",
  ".script-card .title { font-weight: bold; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
  ".script-card .roles { opacity: 0.85; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
  ".script-card .first { opacity: 0.8; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }",
  ".script-card .chars { opacity: 0.6; font-size: 11px; }",
  ".script-card .badge {",
  "  position: absolute;",
  "  inset-block-start: -9px;",
  "  inset-inline-end: 6px;",
  "  padding: 0 6px;",
  "  border-radius: 3px;",
  "  font-size: 11px;",
  "  background: var(--vscode-badge-background);",
  "  color: var(--vscode-badge-foreground);",
  "}",
  ".script-card.drop-before::before, .script-card.drop-after::after {",
  "  content: \"\";",
  "  position: absolute;",
  "  top: 0;",
  "  bottom: 0;",
  "  width: 3px;",
  "  background: var(--vscode-focusBorder);",
  "}",
  ".script-card.drop-before::before { left: -7px; }",
  ".script-card.drop-after::after { right: -7px; }",
  "#scriptPick {",
  "  display: none;",
  "  position: fixed;",
  "  z-index: 20;",
  "  min-width: 150px;",
  "  padding: 4px;",
  "  border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border));",
  "  border-radius: 4px;",
  "  background: var(--vscode-editorWidget-background, var(--vscode-editor-background));",
  "  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);",
  "}",
  "#scriptPick.open { display: block; }",
  "#scriptPickInput { width: 100%; margin-bottom: 4px; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); }",
  "#scriptPickList div { padding: 2px 8px; cursor: pointer; border-radius: 2px; }",
  "#scriptPickList div.on { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }",
  /*
    行の端の線（案F）。**全部の行に透明の線を引いておき、台詞の行だけ色を替える**——色の
    付いた行にだけ線を足すと、その行だけ 3px ずれて「「」の列がそろわない
  */
  "body.script-surface #compose > p, body.script-surface #compose > div { border-inline-start: 3px solid transparent; }",
  ...ROLE_COLORS.map(
    (_, slot) =>
      `body.script-surface #compose > .script-color-${slot} { border-inline-start-color: var(--novelai-role-${slot}); }`
  ),
  ...ROLE_COLORS.map(
    (_, slot) => `::highlight(novelai-role-${slot}) { color: var(--novelai-role-${slot}); }`
  ),
  // 音・転換（ＳＥ・Ｍ・×××）はト書きと同じ字下げで、色だけ変える（作者の答え 2026-11-18）
  "body.script-surface #compose .script-cue { color: var(--vscode-textLink-foreground, #3794ff); }",
  // 字下げの無いト書き（候補の読み）は、全角空白1字ぶんを足して揃える
  "body.script-surface #compose .script-togaki.script-bare { padding-inline-start: 3em; }",
  // 読み分けに迷った行（勝手に決めずに見せる。作者の答え 2026-11-18）
  "body.script-surface #compose .script-unsure {",
  "  text-decoration-line: underline;",
  "  text-decoration-style: wavy;",
  "  text-decoration-color: var(--vscode-editorWarning-foreground, #cca700);",
  "  text-underline-offset: 3px;",
  // 縦書きでは行の右（日本語の傍線の側）。横書きでは効かない（下のまま）
  "  text-underline-position: right;",
  "}",
  alignCss(),
].join("\n");

/** 上の列（案A）。#bar のすぐ下に置く */
export const SCRIPT_SURFACE_BAR_HTML = [
  "",
  "",
  '<div id="scriptBar" role="toolbar" aria-label="台本">',
  ...SCRIPT_ALT_KEY_KINDS.map(
    ({ key, kind }) =>
      `  <button class="script-kind" data-kind="${kind}">${KIND_LABELS[kind]}<span class="key" data-keys>Alt+${key}</span></button>`
  ),
  '  <div class="sep"></div>',
  '  <button id="scriptCardsToggle" class="on" aria-pressed="true">場面カード</button>',
  '  <span id="scriptUnsure"></span>',
  "</div>",
].join("\n");

/** 上の列の［台本の書式への変換］（設計書6.70.4） */
const SCRIPT_CONVERT_BUTTON_HTML =
  '  <button id="scriptConvert">台本の書式への変換</button>\n';

/**
 * 上の列を、その画面に合わせて組む。［台本の書式への変換］は台本の作品のときだけ足す
 * （ほかの種類の話をこの入口で開いても、押せないボタンを見せない）
 */
export function scriptSurfaceBarHtml(convert: boolean): string {
  if (!convert) return SCRIPT_SURFACE_BAR_HTML;
  const before = '  <span id="scriptUnsure">';
  return SCRIPT_SURFACE_BAR_HTML.replace(before, SCRIPT_CONVERT_BUTTON_HTML + before);
}

/** 場面の札（案E）と、役名の候補の窓（案A）。#surface のすぐ上に置く */
export const SCRIPT_SURFACE_CARDS_HTML = [
  "",
  "",
  '<div id="scriptCards" aria-label="場面カード"></div>',
  '<div id="scriptPick" role="dialog" aria-label="役名">',
  '  <input id="scriptPickInput" type="text" placeholder="役名" autocomplete="off" spellcheck="false" />',
  '  <div id="scriptPickList" role="listbox"></div>',
  "</div>",
].join("\n");

/** 台本の決まりの定数（拡張機能の側と同じ値を JSON で埋める） */
function constantsSource(): string {
  const altKinds: Record<string, string> = {};
  for (const { key, kind } of SCRIPT_ALT_KEY_KINDS) altKinds[`Digit${key}`] = kind;
  return [
    "",
    "  const SCRIPT_BLANK_LINE = new RegExp(" + JSON.stringify(SCRIPT_BLANK_LINE_PATTERN) + ");",
    "  const SCRIPT_ALT_CODES = " + JSON.stringify(altKinds) + ";",
    "  const SCRIPT_SURFACE_CLASSES = " + JSON.stringify(SCRIPT_LINE_CLASSES) + ";",
    "  const SCRIPT_SURFACE_ROLE_MAX = " + String(SCRIPT_ROLE_MAX) + ";",
    "  const SCRIPT_SURFACE_COLOR_SLOTS = " + String(SCRIPT_ROLE_COLOR_SLOTS) + ";",
    "  const SCRIPT_KIND_LABELS = " + JSON.stringify(KIND_LABELS) + ";",
  ].join("\n");
}

/**
 * 画面の台本（原稿エディターの台本の閉じた関数の中、最後の paint() の前へ埋める）。
 * 原稿エディターの中の名前（compose・write・composeOn・composing・composeSend・send・
 * composeApplyText・composeSelectionNow・revealLine・note・vscode など）を使う。
 *
 * 状態は var で持つ——composeLineClass（行の class を組む）から呼ばれる関数が、
 * この台本の let より先に走っても落ちないように（var は宣言の前でも undefined で読める）。
 */
const SURFACE_BODY = String.raw`
  /* ══ 脚本の面（入口「原稿（脚本）」。設計書6.70.3。部品は views/scriptSurfaceScript.ts） ══ */

  /** 行の字 → 拡張機能の読み（core/scriptSurface.ts の readScriptSurface）。null はまだ届いていない */
  var scriptInfo = null;
  /** 札に載せる場面と、頭（最初の柱より前）の終わり */
  var scriptScenes = [];
  var scriptHeadEnd = 0;
  /** 読み分けを頼んだ番号（新しい答えだけを使う） */
  var scriptReadSeq = 0;
  var scriptReadTimer = null;
  /** 切り替え・候補・移しの頼み（番号 → 頼んだときの本文と行） */
  var scriptAsks = {};
  var scriptAskSeq = 0;
  /** 役名の候補の窓が開いている間の頼み（選んだ役名でもう一度頼む） */
  var scriptPicking = null;

  const scriptBar = document.getElementById("scriptBar");
  const scriptCards = document.getElementById("scriptCards");
  const scriptCardsToggle = document.getElementById("scriptCardsToggle");
  const scriptUnsure = document.getElementById("scriptUnsure");
  const scriptPick = document.getElementById("scriptPick");
  const scriptPickInput = document.getElementById("scriptPickInput");
  const scriptPickList = document.getElementById("scriptPickList");

  /**
   * 行の入れ物の class を、拡張機能の読みで組み直す（composeLineClass の最後から呼ばれる）。
   *
   * **class しか変えない**（要素は足さない。設計書6.70.2）。読みがまだ届いていない行は、
   * 今の組み方（行の字の形だけで決めた印）のまま。候補の読み（千尋：… ・◯・字下げの無い
   * ト書き）も、本文はそのままで、読んだ種類で組む（作者の答え 2026-11-18）。
   */
  function scriptSurfaceLineClass(line, element, names) {
    if (!scriptInfo) return names;
    // 当て直し（composeRepaintMemos）が渡す行の字は textContent（ルビの読みまで入る）なので、
    // 入れ物があればそこから記法の行を組み直して引く
    const info = scriptInfo.get(element ? scriptRowNotation(element) : line);
    if (!info) return names;
    if (info.k === "unsure") return names + " script-unsure";
    const kept = names.split(" ").filter(function (name) {
      return name !== "" && name.indexOf("script-") !== 0;
    });
    kept.push(SCRIPT_SURFACE_CLASSES[info.k]);
    if (info.k === "togaki") {
      if (info.c) kept.push("script-cue");
      if (line.charAt(0) !== "　") kept.push("script-bare");
    } else if (info.k === "serifu") {
      const cells = element ? scriptRoleCellsShown(element, info.d) : info.n;
      if (typeof cells === "number" && cells >= 1) {
        kept.push("script-role-" + Math.min(SCRIPT_SURFACE_ROLE_MAX, cells));
      }
      if (typeof info.col === "number") kept.push("script-color-" + info.col);
    }
    return kept.join(" ");
  }

  /**
   * 行の入れ物から、記法の行を組み直す（ルビ・傍点のかたまりは data-src、ほかは字のまま）。
   * 読みの鍵に使うだけで、本文へは使わない（本文は composeDomToNotation の1か所）
   */
  function scriptRowNotation(node) {
    let out = "";
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        out += child.nodeValue || "";
      } else if (child.nodeType === 1) {
        const src = child.getAttribute("data-src");
        if (src !== null) out += src;
        else if (child.nodeName !== "BR") out += scriptRowNotation(child);
      }
    }
    return out;
  }

  /** 台詞の役名の欄の、画面に見えている字数（ルビの読みは数えない）。区切りが無ければ undefined */
  function scriptRoleCellsShown(element, delimiter) {
    const visible = composeVisibleText(element);
    const at = visible.indexOf(delimiter || "「");
    if (at <= 0) return undefined;
    return Array.from(visible.slice(0, at)).length;
  }

  /* ── 拡張機能へ読みを頼む ── */

  /** 打つたび・本文が届くたびに呼ぶ。続けて来たら最後の1回だけ頼む */
  function scriptScheduleRead() {
    if (scriptReadTimer !== null) clearTimeout(scriptReadTimer);
    scriptReadTimer = setTimeout(function () {
      scriptReadTimer = null;
      // 変換中は全文を読まない（変換の1字ごとに走らせない。確定のあと compositionend が頼み直す）
      if (composing) return;
      scriptReadSeq += 1;
      vscode.postMessage({ type: "scriptRead", seq: scriptReadSeq, text: screenText() });
    }, 150);
  }

  function scriptTakeReading(message) {
    if (message.seq !== scriptReadSeq) return;
    // 変換中に届いた読みは使わない（揃えの列が替わると全行が組み直る）。確定のあと読み直す
    if (composing) return;
    scriptInfo = new Map(Array.isArray(message.lines) ? message.lines : []);
    scriptScenes = Array.isArray(message.scenes) ? message.scenes : [];
    scriptHeadEnd = typeof message.headEnd === "number" ? message.headEnd : 0;
    if (typeof message.align === "number" && message.align > 0) {
      document.body.setAttribute("data-script-align", String(message.align));
    } else {
      document.body.removeAttribute("data-script-align");
    }
    scriptUnsure.textContent = message.unsure > 0 ? "迷い " + message.unsure + "行" : "";
    if (composeOn) composeRepaintMemos();
    composeScheduleHighlight();
    scriptRenderCards();
    scriptPaintCurrent();
  }

  /* ── 役名の色（案F。CSS Custom Highlight API） ── */

  /**
   * 台詞の行の役名に色を置く。**DOM は書き換えない**（用語の色と同じ道。設計書6.34.3）。
   * 用語の色（人物）と重なるので、こちらを強くする（priority）。組み直すと範囲が切れるので、
   * 用語の色と同じ予約（composeScheduleHighlight）から毎回置き直す
   */
  function scriptApplyHighlights() {
    if (!composeHighlightsUsable()) return;
    const buckets = [];
    for (let slot = 0; slot < SCRIPT_SURFACE_COLOR_SLOTS; slot++) buckets.push([]);
    if (composeOn && scriptInfo) {
      for (const row of compose.children) {
        const info = scriptInfo.get(scriptRowNotation(row));
        if (!info || info.k !== "serifu" || typeof info.col !== "number") continue;
        const range = scriptRoleRange(row, info.d || "「");
        if (range && buckets[info.col]) buckets[info.col].push(range);
      }
    }
    try {
      buckets.forEach(function (ranges, slot) {
        const name = "novelai-role-" + slot;
        if (ranges.length === 0) {
          CSS.highlights.delete(name);
          return;
        }
        const highlight = new Highlight(...ranges);
        highlight.priority = 1;
        CSS.highlights.set(name, highlight);
      });
    } catch (error) {
      /* 色が出ないだけで、入力は動く */
    }
  }

  /** 行の頭から、区切りの字（「 か ：）の手前までの範囲。ルビの読みの中は見ない */
  function scriptRoleRange(row, delimiter) {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        const parent = node.parentNode;
        if (parent && (parent.nodeName === "RT" || parent.nodeName === "RP")) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node = walker.nextNode();
    while (node) {
      const at = (node.nodeValue || "").indexOf(delimiter);
      if (at >= 0) {
        if (at === 0 && node === row.firstChild) return null;
        const range = document.createRange();
        range.setStart(row, 0);
        range.setEnd(node, at);
        return range;
      }
      node = walker.nextNode();
    }
    return null;
  }

  /* ── 書き換えを当てる（打った字と同じ道） ── */

  /** 種類の切り替え・役名・場面の移しを、いま当ててよいか。だめなら理由を出して false */
  function scriptCanEdit() {
    if (composing) return false;
    if (rlOn) {
      note.textContent = "右傍線の入力欄では、行の種類の切り替えと場面の移しは使えません";
      return false;
    }
    if (reviewLockSurface.classList.contains("review-locked")) {
      note.textContent = "編集者が校閲中のため、この話は書き換えられません";
      return false;
    }
    return true;
  }

  /** いまの本文と、カーソルの位置（本文の中の位置） */
  function scriptCaretNow() {
    if (composeOn) {
      composeInvalidate();
      const at = composeSelectionNow();
      return { text: composeDomToNotation(compose), start: at ? at.start : -1, end: at ? at.end : -1 };
    }
    return { text: write.value, start: write.selectionStart, end: write.selectionEnd };
  }

  /** 本文の中の位置 → その行（番号・頭の位置・行の字・行の中の位置） */
  function scriptLineAt(text, offset) {
    const head = text.lastIndexOf("\n", offset - 1) + 1;
    let tail = text.indexOf("\n", offset);
    if (tail < 0) tail = text.length;
    return {
      index: text.slice(0, head).split("\n").length - 1,
      head: head,
      line: text.slice(head, tail),
      caret: offset - head,
    };
  }

  /**
   * 組み直した本文を、打った字と同じ道で送る。カーソルは caret（本文の中の位置）へ。
   * 組んで書く面は組み直してから送る（送るのは組み直した面から読んだ本文）
   */
  function scriptApplyText(text, caret) {
    if (composeOn) {
      composeWantSelect = { start: caret, end: caret };
      composeWantSelectShown = null;
      compose.focus();
      composeApplyText(text);
      if (composeOn) {
        composeSend();
        composeRepaintMemos();
        composeScheduleHighlight();
      } else {
        // 組み直せずに打つ面へ戻った（composeApplyText の安全弁）。打つ面の本文で送る
        send();
      }
    } else {
      write.focus();
      write.value = text;
      try { write.setSelectionRange(caret, caret); } catch (error) { /* 範囲外 */ }
      send();
    }
    scriptScheduleRead();
  }

  /* ── 行の種類の切り替え（案A） ── */

  /**
   * いまの行の種類を替える。台詞は役名の候補を出してから（選んだ役名でもう一度頼む）。
   * viaTab は空の行の頭の Tab（次の種類は拡張機能が決める）。
   *
   * **返事待ちの打った字の便が残っている間は頼まない**（場面の移しと同じ。tries は待った回数）。
   * 返事待ちの便の返事は、当てた行を戻しうるため。流してから片づくのを待ち、本文が原稿に
   * 入った後の本文で頼む（ノートPCの E2E で全角空白が見えなかった件は、E2E の待つ字の誤りだった。
   * 設計書6.70.3）。
   *
   * **当てる行は押した時点の行に固定する**（pinned。番号・頭の位置・行の字）。待つ間に
   * カーソルが動いても（矢印キー・本体から届いた本文での組み直し）、そのとき
   * カーソルのある行ではなく、押した行に当てる。待つ間にその行が変わった・無くなったときは
   * 当てずに理由を出す（別の行へ黙って当てない）
   */
  function scriptSwitchAsk(to, viaTab, role, tries, pinned) {
    if (!scriptCanEdit()) return;
    // 押したときだけ数える（待ち直しは数えない。原稿エディターの handActs の説明）
    if (!tries) handActs++;
    let at = pinned;
    if (!at) {
      const pressed = scriptCaretNow();
      if (pressed.start < 0) {
        note.textContent = "替える行にカーソルを置いてください";
        return;
      }
      at = scriptLineAt(pressed.text, pressed.start);
    }
    if (composeOn) composeSend();
    else send();
    const waited = typeof tries === "number" ? tries : 0;
    if (unconfirmed !== null) {
      if (waited >= 20) {
        note.textContent = "入力した文字がまだ原稿に入っていないため、行の種類はそのままにしました";
        scriptSwitchLog("待っても返事が来ないので頼みませんでした", at, null, waited);
        return;
      }
      setTimeout(function () { scriptSwitchAsk(to, viaTab, role, waited + 1, at); }, 100);
      return;
    }
    const now = scriptCaretNow();
    if (!scriptLineStillThere(now.text, at)) {
      note.textContent = "押した行が待つ間に変わったため、行の種類はそのままにしました";
      scriptSwitchLog("押した行が変わったので頼みませんでした", at, now, waited);
      return;
    }
    if (to === "serifu" && role === undefined && !viaTab) {
      scriptRolesAsk(now.text, at, "serifu", false);
      return;
    }
    scriptAskSeq += 1;
    scriptAsks[scriptAskSeq] = { text: now.text, at: at, to: to, viaTab: viaTab };
    scriptSwitchLog("頼みました（便" + scriptAskSeq + "）", at, now, waited);
    const message = { type: "scriptSwitch", seq: scriptAskSeq, line: at.line, to: to, caret: at.caret };
    if (viaTab) message.tab = true;
    if (role !== undefined) message.role = role;
    vscode.postMessage(message);
  }

  /** 押した時点の行が、いまの本文の同じ番号・同じ頭の位置に、同じ字のまま残っているか */
  function scriptLineStillThere(text, at) {
    if (at.head > text.length) return false;
    if (at.head > 0 && text.charAt(at.head - 1) !== "\n") return false;
    const line = scriptLineAt(text, at.head);
    return line.head === at.head && line.index === at.index && line.line === at.line;
  }

  /**
   * 切り替えの記録（ノートPCの E2E で、どの行に当たったかが読めなかったため）。
   * **行の番号と待った回数だけを残し、本文の字は残さない**
   */
  function scriptSwitchLog(what, at, now, waited) {
    let caretLine = "不明";
    if (now && now.start >= 0) caretLine = String(scriptLineAt(now.text, now.start).index + 1);
    vscode.postMessage({
      type: "log",
      text:
        "脚本の面：行の種類の切り替え：" + what + "（押した行=" + (at.index + 1) +
        "・頼んだ行=" + (at.index + 1) + "・いまのカーソルの行=" + caretLine +
        "・待った回数=" + waited + "）",
    });
  }

  function scriptTakeSwitched(message) {
    const ask = scriptAsks[message.seq];
    delete scriptAsks[message.seq];
    if (!ask) return;
    if (message.needsRole) {
      scriptRolesAsk(ask.text, ask.at, "serifu", ask.viaTab);
      return;
    }
    if (typeof message.after !== "string") return;
    // **訊いたときと本文が同じで、変換中でなく、返事待ちの便も無いときだけ当てる**
    // （場面の移しと同じ。返事待ちの便があれば、その返事が当てた行を戻しうる）
    if (composing || unconfirmed !== null || scriptCaretNow().text !== ask.text) {
      note.textContent = "替える間に本文が変わったため、行の種類はそのままにしました";
      return;
    }
    const text = ask.text;
    const next =
      text.slice(0, ask.at.head) + message.after + text.slice(ask.at.head + ask.at.line.length);
    const caret = ask.at.head + (typeof message.caret === "number" ? message.caret : message.after.length);
    scriptApplyText(next, caret);
    // 面に入ったのを確かめてから知らせる（入らなかったのに「〜にしました」を出さない）
    const applied = scriptCaretNow();
    if (applied.text !== next) {
      note.textContent = "行の種類を替えられませんでした。もう一度お試しください";
      scriptSwitchLog("答えが面に入りませんでした（便" + message.seq + "）", ask.at, applied, 0);
      return;
    }
    scriptSwitchLog("当てました（便" + message.seq + "・当てた行=" + (ask.at.index + 1) + "）", ask.at, applied, 0);
    if (message.to && SCRIPT_KIND_LABELS[message.to]) {
      note.textContent = "この行を" + SCRIPT_KIND_LABELS[message.to] + "にしました";
    }
  }

  /* ── 役名の候補（案A） ── */

  function scriptRolesAsk(text, at, to, viaTab) {
    scriptAskSeq += 1;
    scriptAsks[scriptAskSeq] = { text: text, at: at, to: to, viaTab: viaTab, roles: true };
    vscode.postMessage({ type: "scriptRoles", seq: scriptAskSeq, text: text, line: at.index });
  }

  function scriptTakeRoles(message) {
    const ask = scriptAsks[message.seq];
    delete scriptAsks[message.seq];
    if (!ask || composing) return;
    if (scriptCaretNow().text !== ask.text) return;
    scriptPicking = {
      ask: ask,
      names: Array.isArray(message.names) ? message.names : [],
      shown: [],
      on: typeof message.preferred === "number" ? message.preferred : 0,
      caretRect: scriptCaretRect(),
    };
    scriptPickInput.value = "";
    scriptPickRender();
    scriptPickPlace();
    scriptPick.classList.add("open");
    scriptPickInput.focus();
  }

  /** カーソルのある所の画面の位置（窓をその近くに出す）。測れなければ上の列の下 */
  function scriptCaretRect() {
    try {
      if (composeOn) {
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
          const rect = selection.getRangeAt(0).getBoundingClientRect();
          if (rect && (rect.width > 0 || rect.height > 0)) return rect;
        }
      }
    } catch (error) { /* 測れない */ }
    return scriptBar.getBoundingClientRect();
  }

  function scriptPickPlace() {
    const rect = scriptPicking.caretRect;
    const left = Math.max(4, Math.min(window.innerWidth - 180, rect.left - 170));
    const top = Math.max(4, Math.min(window.innerHeight - 220, rect.bottom + 4));
    scriptPick.style.left = left + "px";
    scriptPick.style.top = top + "px";
  }

  function scriptPickRender() {
    const typed = scriptPickInput.value.trim();
    const shown = scriptPicking.names.filter(function (name) {
      return typed === "" || name.indexOf(typed) >= 0;
    });
    if (typed !== "" && shown.indexOf(typed) < 0) shown.push(typed);
    if (scriptPicking.on >= shown.length) scriptPicking.on = 0;
    scriptPicking.shown = shown;
    while (scriptPickList.firstChild) scriptPickList.removeChild(scriptPickList.firstChild);
    shown.forEach(function (name, index) {
      const row = document.createElement("div");
      row.setAttribute("role", "option");
      row.textContent = name;
      if (index === scriptPicking.on) row.className = "on";
      row.addEventListener("mousedown", function (event) {
        event.preventDefault();
        scriptPickChoose(name);
      });
      scriptPickList.appendChild(row);
    });
  }

  function scriptPickClose(back) {
    scriptPick.classList.remove("open");
    scriptPicking = null;
    if (back) {
      if (composeOn) compose.focus();
      else write.focus();
    }
  }

  function scriptPickChoose(name) {
    const picking = scriptPicking;
    scriptPickClose(true);
    if (!picking || !name) return;
    if (!/^[^\s「」]{1,12}$/.test(name)) {
      note.textContent = "役名には空白と「」を使えません（12字まで）";
      return;
    }
    // 窓を開いている間に本文が変わっていないかは、答えを当てるときに確かめる
    if (composeOn) {
      composeWantSelect = { start: picking.ask.at.head + picking.ask.at.caret, end: picking.ask.at.head + picking.ask.at.caret };
      composeRestoreCaret(composeWantSelect);
      composeWantSelect = null;
    } else {
      try { write.setSelectionRange(picking.ask.at.head + picking.ask.at.caret, picking.ask.at.head + picking.ask.at.caret); } catch (error) { /* 範囲外 */ }
    }
    // 窓を出したときの行に当てる（待つ間にカーソルが動いても行を取り違えない）
    scriptSwitchAsk("serifu", picking.ask.viaTab, name, 0, picking.ask.at);
  }

  const scriptPickIsImeEnter = watchImeEnter(scriptPickInput);
  scriptPickInput.addEventListener("input", function () {
    if (scriptPicking) scriptPickRender();
  });
  scriptPickInput.addEventListener("keydown", function (event) {
    if (!scriptPicking) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      scriptPickClose(true);
      return;
    }
    // 変換中の ↑↓ と Enter は日本語入力のもの（候補を選ぶ・確定する）
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const count = scriptPicking.shown.length;
      if (count === 0) return;
      scriptPicking.on = (scriptPicking.on + (event.key === "ArrowDown" ? 1 : count - 1)) % count;
      scriptPickRender();
      return;
    }
    if (event.key === "Enter") {
      if (scriptPickIsImeEnter(event)) return;
      event.preventDefault();
      scriptPickChoose(scriptPicking.shown[scriptPicking.on]);
    }
  });
  scriptPickInput.addEventListener("blur", function () {
    // 窓の外を押した。何も替えない
    setTimeout(function () {
      if (scriptPicking && document.activeElement !== scriptPickInput) scriptPickClose(false);
    }, 0);
  });

  /* ── キーとボタン ── */

  /*
    Alt+1〜4 と、空の行の頭の Tab。**変換中は日本語入力へ渡す**（何もしない）。
    Alt+数字は字の刻印（event.code）で見る——Mac の Option は字を変える。止めると本体の
    Alt+数字（エディターを番号で選ぶ）へは渡らない（文書で止めれば窓へは届かない。keyHoldImeF8）
  */
  document.addEventListener(
    "keydown",
    function (event) {
      if (event.isComposing || composing || event.keyCode === 229) return;
      if (keyInField(event)) return;
      const inFace = event.target === compose || event.target === write ||
        (compose.contains(event.target));
      if (!inFace) return;
      const code = String(event.code || "");
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && SCRIPT_ALT_CODES[code]) {
        keyStop(event);
        scriptSwitchAsk(SCRIPT_ALT_CODES[code], false);
        return;
      }
      if (event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const now = scriptCaretNow();
        if (now.start < 0 || now.start !== now.end) return;
        const at = scriptLineAt(now.text, now.start);
        // 中身のある行では Tab を奪わない（今までどおりの動き）
        if (!SCRIPT_BLANK_LINE.test(at.line)) return;
        keyStop(event);
        // 押した時点の行（いま確かめた空の行）に当てる
        scriptSwitchAsk("togaki", true, undefined, 0, at);
      }
    },
    true
  );

  for (const button of scriptBar.querySelectorAll("button.script-kind")) {
    // 押しても面から焦点を取らない（取るとカーソルの行が分からなくなる）
    button.addEventListener("mousedown", function (event) { event.preventDefault(); });
    button.addEventListener("click", function () {
      scriptSwitchAsk(button.getAttribute("data-kind"), false);
    });
  }

  scriptCardsToggle.addEventListener("click", function () {
    const off = document.body.classList.toggle("script-cards-off");
    scriptCardsToggle.classList.toggle("on", !off);
    scriptCardsToggle.setAttribute("aria-pressed", off ? "false" : "true");
  });

  /* ── 台本の書式への変換（設計書6.70.4） ── */

  /**
   * 変換を拡張機能へ頼む。**打った字が原稿に入ってから頼む**（行の種類の切り替えと同じく、
   * 返事待ちの便が片づくのを待つ。tries は待った回数）。書き換えるのは拡張機能で、画面は
   * 原稿が変わった知らせで組み直すだけ
   */
  function scriptConvertAsk(tries) {
    if (composing) {
      note.textContent = "変換中の文字を確定してから、もう一度お試しください";
      return;
    }
    keyHandOver();
    if (unconfirmed !== null) {
      if (tries >= 20) {
        note.textContent = "入力した文字がまだ原稿に入っていないため、変換を始めていません";
        return;
      }
      setTimeout(function () { scriptConvertAsk(tries + 1); }, 100);
      return;
    }
    vscode.postMessage({ type: "scriptConvert", text: screenText() });
  }

  const scriptConvertButton = document.getElementById("scriptConvert");
  if (scriptConvertButton) {
    scriptConvertButton.addEventListener("mousedown", function (event) { event.preventDefault(); });
    scriptConvertButton.addEventListener("click", function () { scriptConvertAsk(0); });
  }

  /** いまの行の種類のボタンと、いまの場面の札を光らせる */
  let scriptPaintTimer = null;
  function scriptPaintCurrent() {
    if (scriptPaintTimer !== null) return;
    scriptPaintTimer = setTimeout(function () {
      scriptPaintTimer = null;
      // 変換中は全文を読み直さない（設計書6.34.5「変換中に処理を足さない」と同じ理由）
      if (composing) return;
      const now = scriptCaretNow();
      if (now.start < 0) return;
      const at = scriptLineAt(now.text, now.start);
      const info = scriptInfo ? scriptInfo.get(at.line) : null;
      let kind = info ? info.k : "";
      if (kind === "togaki" && info.c) kind = "cue";
      for (const button of scriptBar.querySelectorAll("button.script-kind")) {
        button.classList.toggle("on", button.getAttribute("data-kind") === kind);
      }
      for (const card of scriptCards.querySelectorAll(".script-card[data-index]")) {
        const scene = scriptScenes[Number(card.getAttribute("data-index"))];
        card.classList.toggle("current", !!scene && at.index >= scene.start && at.index < scene.end);
      }
    }, 80);
  }
  document.addEventListener("selectionchange", scriptPaintCurrent);
  write.addEventListener("keyup", scriptPaintCurrent);
  write.addEventListener("click", scriptPaintCurrent);

  /* ── 場面の札（案E） ── */

  function scriptRenderCards() {
    while (scriptCards.firstChild) scriptCards.removeChild(scriptCards.firstChild);
    if (scriptScenes.length === 0) return;
    if (scriptHeadEnd > 0) {
      const head = scriptCard("頭", "", scriptHeadEnd + "行（動かしません）", "");
      head.classList.add("head");
      scriptCards.appendChild(head);
    }
    scriptScenes.forEach(function (scene, index) {
      const card = scriptCard(
        "○" + scene.hashira,
        scene.roles.join("・"),
        scene.firstTogaki,
        scene.chars.toLocaleString() + "字"
      );
      card.setAttribute("data-index", String(index));
      scriptCards.appendChild(card);
    });
  }

  /** 札を1枚作る。作者の字は textContent で入れる（HTML として読ませない） */
  function scriptCard(title, roles, first, chars) {
    const card = document.createElement("div");
    card.className = "script-card";
    const parts = [["title", title], ["roles", roles], ["first", first], ["chars", chars]];
    for (const part of parts) {
      const line = document.createElement("div");
      line.className = part[0];
      line.textContent = part[1];
      card.appendChild(line);
    }
    return card;
  }

  /** 引きずっている札（押した所・動いたか・落とす隙間） */
  var scriptDrag = null;

  function scriptDragClear() {
    for (const card of scriptCards.querySelectorAll(".script-card")) {
      card.classList.remove("dragging", "drop-before", "drop-after");
      const badge = card.querySelector(".badge");
      if (badge) card.removeChild(badge);
    }
  }

  /** 指の位置から、落とす隙間（場面の番号。その場面の前へ。数と同じなら最後へ） */
  function scriptGapAt(x) {
    const cards = scriptCards.querySelectorAll(".script-card[data-index]");
    for (let index = 0; index < cards.length; index++) {
      const rect = cards[index].getBoundingClientRect();
      if (x < rect.left + rect.width / 2) return index;
    }
    return cards.length;
  }

  scriptCards.addEventListener("pointerdown", function (event) {
    if (event.button !== 0) return;
    const card = event.target.closest ? event.target.closest(".script-card[data-index]") : null;
    if (!card) return;
    scriptDrag = { card: card, index: Number(card.getAttribute("data-index")), x: event.clientX, y: event.clientY, moving: false, gap: -1 };
    try { card.setPointerCapture(event.pointerId); } catch (error) { /* 捕まえられなくても動く */ }
  });

  scriptCards.addEventListener("pointermove", function (event) {
    if (!scriptDrag) return;
    if (!scriptDrag.moving && Math.abs(event.clientX - scriptDrag.x) + Math.abs(event.clientY - scriptDrag.y) < 6) return;
    scriptDrag.moving = true;
    const gap = scriptGapAt(event.clientX);
    if (gap === scriptDrag.gap) return;
    scriptDrag.gap = gap;
    scriptDragClear();
    scriptDrag.card.classList.add("dragging");
    const scene = scriptScenes[scriptDrag.index];
    const cards = scriptCards.querySelectorAll(".script-card[data-index]");
    const moves = gap !== scriptDrag.index && gap !== scriptDrag.index + 1;
    if (moves) {
      if (gap < cards.length) cards[gap].classList.add("drop-before");
      else cards[cards.length - 1].classList.add("drop-after");
    }
    // **移す前に、移す行数を札の上に出す**（作者の案E。入れ替えは本文を大きく動かす）
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = moves && scene ? (scene.end - scene.start) + "行を移す" : "ここでは動きません";
    scriptDrag.card.appendChild(badge);
  });

  function scriptDragEnd(event, cancel) {
    const drag = scriptDrag;
    scriptDrag = null;
    scriptDragClear();
    if (!drag) return;
    try { drag.card.releasePointerCapture(event.pointerId); } catch (error) { /* 放してあった */ }
    if (cancel) return;
    const scene = scriptScenes[drag.index];
    if (!drag.moving) {
      // 押しただけ：その場面の柱の行へ
      if (scene) revealLine(scene.start + 1, "head");
      return;
    }
    if (drag.gap === drag.index || drag.gap === drag.index + 1 || drag.gap < 0) return;
    scriptMoveAsk(drag.index, drag.gap, 0);
  }
  scriptCards.addEventListener("pointerup", function (event) { scriptDragEnd(event, false); });
  scriptCards.addEventListener("pointercancel", function (event) { scriptDragEnd(event, true); });
  document.addEventListener("keydown", function (event) {
    if (scriptDrag && event.key === "Escape") scriptDragEnd(event, true);
  });

  /**
   * 場面を移すよう頼む。**返事待ちの打った字の便が残っている間は送らない**——本体は
   * 当てている間に届いた便を1つに畳むので、打った字と移しが1つの編集になり、Ctrl+Z
   * 1回で打った字まで戻ってしまう。少し待って、片づいてから頼む
   */
  function scriptMoveAsk(from, to, tries) {
    if (!scriptCanEdit()) return;
    if (composeOn) composeSend();
    else send();
    if (unconfirmed !== null) {
      if (tries >= 20) {
        note.textContent = "入力した文字がまだ原稿に入っていないため、場面は移していません";
        return;
      }
      setTimeout(function () { scriptMoveAsk(from, to, tries + 1); }, 100);
      return;
    }
    scriptAskSeq += 1;
    const text = scriptCaretNow().text;
    scriptAsks[scriptAskSeq] = { text: text, move: true };
    vscode.postMessage({ type: "scriptMove", seq: scriptAskSeq, text: text, from: from, to: to });
  }

  function scriptTakeMoved(message) {
    const ask = scriptAsks[message.seq];
    delete scriptAsks[message.seq];
    if (!ask || typeof message.text !== "string") return;
    if (composing || unconfirmed !== null || scriptCaretNow().text !== ask.text) {
      note.textContent = "移す間に本文が変わったため、場面は移していません";
      return;
    }
    const lines = message.text.split("\n");
    let caret = 0;
    for (let index = 0; index < message.start && index < lines.length; index++) caret += lines[index].length + 1;
    scriptApplyText(message.text, caret);
    note.textContent = novelaiKeys("場面を移しました（" + message.lines + "行）。Ctrl+Z で戻せます");
  }

  /* ── 拡張機能からの答え・本文の知らせ ── */

  window.addEventListener("message", function (event) {
    const message = event.data;
    if (!message || typeof message.type !== "string") return;
    if (message.type === "scriptReading") scriptTakeReading(message);
    else if (message.type === "scriptSwitched") scriptTakeSwitched(message);
    else if (message.type === "scriptRoleList") scriptTakeRoles(message);
    else if (message.type === "scriptMoved") scriptTakeMoved(message);
    // 本文が届いた（開いた・外で直された・取り消した）。組み終わってから読み直す
    else if (message.type === "update") setTimeout(scriptScheduleRead, 0);
  });
  write.addEventListener("input", scriptScheduleRead);
  compose.addEventListener("input", scriptScheduleRead);
  compose.addEventListener("compositionend", scriptScheduleRead);
`;

/** 画面の台本（定数の定義を含む） */
export const SCRIPT_SURFACE_SOURCE = constantsSource() + "\n" + SURFACE_BODY;
