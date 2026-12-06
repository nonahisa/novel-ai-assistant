/**
 * note の面（入口「原稿（note）」。作者の決定 2026-12-06。設計書6.69）の画面の部品。
 * 原稿エディターの画面（`manuscriptEditorHtml.ts`）へ、**note の面の印があるときだけ**
 * 埋め込む。印が無ければ何も埋めない（ほかの入口の HTML は1バイトも変わらない。
 * `test/unit/views/noteSurfaceScript.test.ts` が見張る）。
 *
 * - 上の列：note と同じ書き方のボタン（押すと Markdown の記法を入れる）と［貼り付け後］
 * - ［貼り付け後］の面（#notepv）に、画像・目次・埋め込みカードの見た目を足す
 *   （組むのは `core/notePreview.ts`。ここは見た目の CSS だけ）
 * - 書く面は今の note風の組み方（中央620px・行間1.8・ゴシック）を常に当てる。
 *   ［縦書きにする］と［note風］の切り替えは使わない（note は横書きの読み物）
 *
 * ## 組んで書く面に要素を足さない（設計書6.70.2）
 *
 * 画像・目次・カードは［貼り付け後］の面にだけ出す。書く面へ要素を足すと、本文への
 * 直列化がずれて原稿が壊れる。
 *
 * ## 書き換えは打った字と同じ道で送る
 *
 * ボタンを押すと、拡張機能に「どう入れるか」を訊き（`features/noteSurfaceHost.ts` →
 * `core/noteSurface.ts` の `applyNoteFormat`）、返ってきた本文を画面で組み直してから、
 * 打った字と同じ `composeSend`／`send` で送る。文書へは変わった所だけが当たり、
 * 保存は VS Code、Ctrl+Z 1回で戻る（脚本の面と同じ道）。答えを当てるのは、訊いたときと
 * 本文が同じで、変換中でなく、返事待ちの便が無いときだけ。
 *
 * ## 文字列の決まり
 *
 * 呼び側のテンプレートリテラルへ埋めるので、バッククォートも、ドル記号と波かっこの
 * 並びも置かない（`String.raw` で書いてあるので、`\n` はそのまま JavaScript の書き方）。
 */

import { NOTE_FORMAT_ACTIONS, type NoteFormatAction } from "../core/noteSurface";

/** ボタンの名前（名詞の形。note の編集画面の呼び方に寄せる） */
const ACTION_LABELS: Record<NoteFormatAction, string> = {
  heading2: "大見出し",
  heading3: "小見出し",
  bold: "太字",
  strike: "取り消し線",
  quote: "引用",
  bullet: "箇条書き",
  numbered: "番号つき",
  rule: "区切り線",
  link: "リンク",
  code: "コード",
  toc: "目次",
};

/** 区切りを入れる所（見出し｜字の飾り｜かたまり｜1行で意味を持つもの） */
const GROUP_ENDS = new Set<NoteFormatAction>(["heading3", "strike", "numbered", "code"]);

/** note の面の見た目。印が無いときは埋めない */
export const NOTE_SURFACE_CSS = [
  "",
  "/* ── note の面（入口「原稿（note）」。設計書6.69。定義は views/noteSurfaceScript.ts） ── */",
  "#noteBar {",
  "  display: flex;",
  "  align-items: center;",
  "  gap: 6px;",
  "  padding: 4px 8px;",
  "  border-bottom: 1px solid var(--vscode-panel-border);",
  "  flex: 0 0 auto;",
  "  flex-wrap: wrap;",
  "}",
  "#noteBar .sep { width: 1px; align-self: stretch; background: var(--vscode-panel-border); margin: 0 2px; }",
  // 向きと note風の切り替えは使わない（いつも横書きの note風）
  "body.note-surface #noteStyle { display: none; }",
  "#notepv .note-figure { margin: 1em 0 1.4em; }",
  "#notepv .note-img { display: block; max-width: 100%; height: auto; margin: 0 auto; border-radius: 4px; }",
  "#notepv .note-figure figcaption { text-align: center; font-size: 0.85em; color: #888888; margin-top: 0.4em; }",
  "#notepv .note-tip {",
  "  display: block;",
  "  width: fit-content;",
  "  font-size: 0.75em;",
  "  line-height: 1.6;",
  "  color: #2b7a3d;",
  "  background: #eef7ef;",
  "  border-radius: 4px;",
  "  padding: 0.15em 0.5em;",
  "  margin: 0.4em 0 1.2em;",
  "}",
  "#notepv .note-toc {",
  "  border: 1px solid #e3e3e3;",
  "  border-radius: 8px;",
  "  padding: 0.9em 1.2em 0.2em;",
  "  margin: 1em 0 1.6em;",
  "  background: #fcfcfc;",
  "}",
  "#notepv .note-toc-title { font-weight: 700; font-size: 0.95em; margin-bottom: 0.3em; }",
  "#notepv .note-toc-list { margin: 0; padding-left: 1.4em; }",
  "#notepv .note-toc-list li { font-size: 0.95em; color: #0a66c2; margin: 0; }",
  "#notepv .note-toc-h3 { list-style: none; margin-left: 1em; }",
  "#notepv .note-toc-empty { font-size: 0.9em; color: #888888; margin: 0; }",
  "#notepv .note-card {",
  "  display: flex;",
  "  border: 1px solid #dadada;",
  "  border-radius: 10px;",
  "  overflow: hidden;",
  "  margin: 1em 0 0.4em;",
  "}",
  "#notepv .note-card-thumb {",
  "  width: 150px;",
  "  min-height: 90px;",
  "  flex: none;",
  "  display: flex;",
  "  align-items: center;",
  "  justify-content: center;",
  "  font-size: 2em;",
  "  color: #ffffff;",
  "  background: #8a8f98;",
  "}",
  "#notepv .note-card-x .note-card-thumb { background: #111111; }",
  "#notepv .note-card-youtube .note-card-thumb { background: #c4302b; }",
  "#notepv .note-card-note .note-card-thumb { background: #41c9b4; }",
  "#notepv .note-card-img { width: 100%; height: 100%; object-fit: cover; }",
  "#notepv .note-card-meta { padding: 0.7em 1em; min-width: 0; }",
  "#notepv .note-card-site { font-size: 0.75em; color: #888888; }",
  "#notepv .note-card-title { font-weight: 700; font-size: 0.95em; }",
  "#notepv .note-card-url { font-size: 0.75em; color: #999999; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
].join("\n");

/** 上の列。#bar のすぐ下に置く */
export const NOTE_SURFACE_BAR_HTML = [
  "",
  "",
  '<div id="noteBar" role="toolbar" aria-label="note の書き方">',
  ...NOTE_FORMAT_ACTIONS.flatMap((action) => [
    `  <button class="note-format" data-note-format="${action}">${ACTION_LABELS[action]}</button>`,
    ...(GROUP_ENDS.has(action) ? ['  <div class="sep"></div>'] : []),
  ]),
  '  <div class="sep"></div>',
  '  <button id="notePvMirror" aria-pressed="false">貼り付け後</button>',
  "</div>",
].join("\n");

/**
 * 画面の台本（原稿エディターの台本の閉じた関数の中、最後の paint() の前へ埋める）。
 * 原稿エディターの中の名前（compose・write・composeOn・composing・composeSend・send・
 * composeApplyText・composeSelectionNow・unconfirmed・note・vscode・dirButton・
 * notePvButton など）を使う。
 */
const SURFACE_BODY = String.raw`
  /* ══ note の面（入口「原稿（note）」。設計書6.69。部品は views/noteSurfaceScript.ts） ══ */

  /** 記法の頼み（番号 → 頼んだときの本文） */
  var noteAsks = {};
  var noteAskSeq = 0;

  const noteBar = document.getElementById("noteBar");
  const notePvMirror = document.getElementById("notePvMirror");

  /*
    **縦書きにはしない**（note は横書きの読み物）。押せなくして理由を出す
    （消さない。core/processAvailability.ts と同じ考え方）
  */
  dirButton.disabled = true;
  dirButton.title = "原稿（note）は横書きだけです（note は横書きの読み物です）";

  /** 記法を入れてよいか。だめなら理由を出して false */
  function noteCanEdit() {
    if (composing) return false;
    if (rlOn) {
      note.textContent = "右傍線の入力欄では、記法のボタンは使えません";
      return false;
    }
    if (reviewLockSurface.classList.contains("review-locked")) {
      note.textContent = "編集者が校閲中のため、この話は書き換えられません";
      return false;
    }
    return true;
  }

  /** いまの本文と選択（本文の中の位置） */
  function noteCaretNow() {
    if (composeOn) {
      composeInvalidate();
      const at = composeSelectionNow();
      return { text: composeDomToNotation(compose), start: at ? at.start : -1, end: at ? at.end : -1 };
    }
    return { text: write.value, start: write.selectionStart, end: write.selectionEnd };
  }

  /** 組み直した本文を、打った字と同じ道で送る。選択は start〜end へ */
  function noteApplyText(text, start, end) {
    if (composeOn) {
      composeWantSelect = { start: start, end: end };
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
      try { write.setSelectionRange(start, end); } catch (error) { /* 範囲外 */ }
      send();
    }
  }

  /**
   * ボタンを押した。**返事待ちの打った字の便が残っている間は頼まない**（脚本の面と同じ。
   * 返事待ちの便の返事は、入れた記法を戻しうる）。押した時点の本文と選択を控え、
   * 待つ間に本文が変わったら入れずに理由を出す
   */
  function noteFormatAsk(action, tries, pinned) {
    if (!noteCanEdit()) return;
    let at = pinned;
    if (!at) {
      at = noteCaretNow();
      if (at.start < 0) {
        note.textContent = "記法を入れる所にカーソルを置いてください";
        return;
      }
    }
    if (composeOn) composeSend();
    else send();
    const waited = typeof tries === "number" ? tries : 0;
    if (unconfirmed !== null) {
      if (waited >= 20) {
        note.textContent = "打った字がまだ原稿に入っていないので、記法は入れていません";
        return;
      }
      setTimeout(function () { noteFormatAsk(action, waited + 1, at); }, 100);
      return;
    }
    const now = noteCaretNow();
    if (now.text !== at.text) {
      note.textContent = "押す間に本文が変わったので、記法は入れていません";
      return;
    }
    noteAskSeq += 1;
    noteAsks[noteAskSeq] = { text: now.text };
    vscode.postMessage({
      type: "noteFormat",
      seq: noteAskSeq,
      action: action,
      text: now.text,
      start: at.start,
      end: at.end,
    });
  }

  function noteTakeFormatted(message) {
    const ask = noteAsks[message.seq];
    delete noteAsks[message.seq];
    if (!ask || typeof message.text !== "string") return;
    if (composing || unconfirmed !== null || noteCaretNow().text !== ask.text) {
      note.textContent = "入れる間に本文が変わったので、記法は入れていません";
      return;
    }
    noteApplyText(message.text, message.start, message.end);
  }

  for (const button of noteBar.querySelectorAll("button.note-format")) {
    // 押しても面から焦点を取らない（取るとカーソルの位置が分からなくなる）
    button.addEventListener("mousedown", function (event) { event.preventDefault(); });
    button.addEventListener("click", function () {
      noteFormatAsk(button.getAttribute("data-note-format"), 0);
    });
  }

  /* ［貼り付け後］は［表示］の列の同じボタンを押す（開く・閉じるの道を1つにする） */
  notePvMirror.addEventListener("click", function () {
    notePvButton.click();
    const on = document.body.classList.contains("notepv");
    notePvMirror.classList.toggle("on", on);
    notePvMirror.setAttribute("aria-pressed", on ? "true" : "false");
  });
  notePvButton.addEventListener("click", function () {
    const on = document.body.classList.contains("notepv");
    notePvMirror.classList.toggle("on", on);
    notePvMirror.setAttribute("aria-pressed", on ? "true" : "false");
  });

  window.addEventListener("message", function (event) {
    const message = event.data;
    if (!message || typeof message.type !== "string") return;
    if (message.type === "noteFormatted") noteTakeFormatted(message);
  });
`;

/** 画面の台本 */
export const NOTE_SURFACE_SOURCE = SURFACE_BODY;
