/**
 * 打つ欄を押した直後に、画面が焦点を失ったら、打つ欄へ戻す小さな部品（2026-12-28）。
 *
 * ここが返すのは **WebView の中へ埋める JavaScript の文字列**（`focusReportScript.ts` と同じ置き方）。
 * 文字列の中にはバッククォートも `${` も置かない。
 *
 * Mac で、左の列を開いたあと「どの画面も焦点を持っていない」状態になり、そこで原稿を押すと、受けた焦点が
 * 1〜3ミリ秒で外れた。外側からは原稿の枠が焦点を持って見えるのに、打った字が1つも入らない（もう一度押すと入る）。
 * VS Code の側から枠へ焦点を渡し直しても戻らず、**画面の中から打つ欄へ渡すと戻る**（Mac で18回中18回）。
 *
 * 戻すのは、この押しで画面が焦点を受け、すぐに外れたときの1回だけ。ボタンやリンク・修飾キーつき・右クリックは、
 * 押した先で窓や別の画面が開くことがあるので触らない
 */

/** 押してから、これより後に外れた焦点は、作者が移したものとして触らない */
export const PRESS_FOCUS_WINDOW_MS = 200;
/** 外れてから戻すまでの間。続けて届く焦点の行き来が済むのを待つ */
export const PRESS_FOCUS_BACK_MS = 30;

export const KEEP_PRESS_FOCUS_SOURCE = `
function keepPressFocus(win, onBack) {
  const doc = win.document;
  let pressedAt = null;
  let arrived = false;
  let field = null;
  function writable(target) {
    if (!target || !target.tagName) return false;
    // 右の線の欄（#rline）は contenteditable でなく、EditContext の付いた div
    return target.isContentEditable === true || !!target.editContext || target.tagName === 'TEXTAREA' ||
      (target.tagName === 'INPUT' && (target.type === 'text' || target.type === 'search'));
  }
  win.addEventListener('pointerdown', function (event) {
    const plain = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    pressedAt = plain && !doc.hasFocus() ? win.performance.now() : null;
    arrived = false;
    field = null;
  }, true);
  win.addEventListener('focus', function (event) {
    if (event.target === win) arrived = true;
    else if (writable(event.target)) field = event.target;
    else field = null;
  }, true);
  win.addEventListener('keydown', function (event) {
    // 窓や別の画面を開くキーかもしれない。ただの字なら、そのまま見張る
    if (event.ctrlKey || event.metaKey || event.altKey) pressedAt = null;
  }, true);
  win.addEventListener('blur', function (event) {
    if (event.target !== win) return;
    const back = field;
    const quick = pressedAt !== null && arrived && win.performance.now() - pressedAt < ${PRESS_FOCUS_WINDOW_MS};
    pressedAt = null;
    if (!quick || !back) return;
    win.setTimeout(function () {
      if (doc.hasFocus() || !back.isConnected || doc.visibilityState === 'hidden') return;
      back.focus({ preventScroll: true });
      onBack();
    }, ${PRESS_FOCUS_BACK_MS});
  });
}
`;
