/**
 * 修行の千本ノック（設計書6.110.3）の、原稿エディターの下の欄の部品。画面（`manuscriptEditorHtml.ts`）へ、
 * **修行の1本を開いたときだけ**埋め込む。印が無ければ何も埋めない（ふつうの原稿の HTML は
 * 1バイトも変わらない。`test/unit/views/practiceFootScript.test.ts` が見張る）。
 *
 * - 残り時間（過ぎたら、過ぎた長さ）と［書き終える］
 * - 今の字数は、もとからある「このファイル ◯字」（見出しは数えない）
 * - 作品の話を行き来するボタン（前の話・次の話・最新話）は、修行には行き先が無いので出さない
 *
 * **時間が来ても、変わるのはこの欄の字だけ。** 窓・音・色は出さず、打つ面にも触らない。
 *
 * 残り時間は、拡張機能から届いた「始めてからの長さ」と画面の時計の差から毎回出す。1秒ごとの
 * 仕掛けは描き直しの合図で、回数は数えない（眠っていた PC が起きても合う）。
 *
 * 呼び側のテンプレートリテラルへ埋めるので、バッククォートも、ドル記号と波かっこの並びも置かない。
 */

export const PRACTICE_FOOT_CSS = [
  "",
  "/* ── 修行の1本（設計書6.110.3。定義は views/practiceFootScript.ts） ── */",
  "#practice { display: none; align-items: center; gap: 8px; white-space: nowrap; }",
  "#practice.open { display: flex; }",
  "#practiceTime { font-variant-numeric: tabular-nums; }",
  "#prev, #next, #latest, #bottom .sep { display: none; }",
].join("\n");

export const PRACTICE_FOOT_HTML = [
  "",
  '  <span id="practice">',
  '    <span id="practiceTime"></span>',
  '    <button id="practiceDone">書き終える</button>',
  "  </span>",
].join("\n");

export const PRACTICE_FOOT_SOURCE = String.raw`
  /* ── 修行の千本ノック（設計書6.110.3。views/practiceFootScript.ts） ── */
  const practiceBox = document.getElementById("practice");
  const practiceTime = document.getElementById("practiceTime");
  const practiceDone = document.getElementById("practiceDone");
  /** 始めた時刻（この画面の時計で）と、決めた長さ。書いている途中でなければ null */
  let practiceClock = null;
  let practiceTimer = null;

  function practiceSpan(ms) {
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }

  function practicePaint() {
    if (practiceClock === null) return;
    const left = practiceClock.startedAt + practiceClock.limitMs - Date.now();
    // 残りは切り上げる（始めた瞬間が「9:59」に見えない・0:00 と時間切れが同時に来る）
    practiceTime.textContent =
      left > 0
        ? "残り " + practiceSpan(Math.ceil(left / 1000) * 1000)
        : "時間切れ +" + practiceSpan(-left);
  }

  function practiceStop() {
    practiceClock = null;
    if (practiceTimer !== null) clearInterval(practiceTimer);
    practiceTimer = null;
    practiceBox.classList.remove("open");
  }

  function practiceStart(message) {
    practiceStop();
    if (typeof message.elapsedMs !== "number" || typeof message.limitMs !== "number") return;
    practiceClock = { startedAt: Date.now() - message.elapsedMs, limitMs: message.limitMs };
    practicePaint();
    practiceBox.classList.add("open");
    practiceTimer = setInterval(practicePaint, 1000);
  }

  practiceDone.addEventListener("click", function () {
    // 保存は［保存］と同じ道（打った字を入れ終わってから保存し、できなければ下の欄に赤字）。
    // 拡張機能は、この番号の保存ができたときだけ記録する
    askSave();
    vscode.postMessage({ type: "practiceFinish", seq: saveAskedSeq });
  });

  window.addEventListener("message", function (event) {
    const message = event.data;
    if (!message || typeof message.type !== "string") return;
    if (message.type === "practiceClock") practiceStart(message);
    else if (message.type === "practiceFinished") practiceStop();
  });
`;
