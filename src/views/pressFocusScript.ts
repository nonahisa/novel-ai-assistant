/**
 * 打つ欄を押した直後・字を打った直後に、画面が焦点を失ったら、打つ欄へ戻す小さな部品（2026-12-28）。
 *
 * ここが返すのは **WebView の中へ埋める JavaScript の文字列**（`focusReportScript.ts` と同じ置き方）。
 * 文字列の中にはバッククォートも `${` も置かない。
 *
 * Mac で、左の列を開いたあと「どの画面も焦点を持っていない」状態になり、そこで原稿を押すと、受けた焦点が
 * 1〜3ミリ秒で外れた。外側からは原稿の枠が焦点を持って見えるのに、打った字が1つも入らない（もう一度押すと入る）。
 * VS Code の側から枠へ焦点を渡し直しても戻らず、**画面の中から打つ欄へ渡すと戻る**（Mac で18回中18回）。
 *
 * 原稿が焦点を持ったまま Ctrl+B（⌘B）で左の列を開いたときも、次に原稿を押すと同じように外れる（Mac で8回中8回）。
 * この形では、画面が焦点を受け直す合図は来ない。
 *
 * 戻すのは、押してすぐに外れたときの1回だけ。もとから焦点を持っていた画面では、打つ欄の字の所を押したときに限る。ボタンやリンク・修飾キーつき・右クリックは、
 * 押した先で窓や別の画面が開くことがあるので触らない
 *
 * **押さずにそのまま打ち続けたときも外れる**（Mac。Ctrl+B で初めて出る列に WebView の区画が開いているとき。1字目を打った
 * 2〜6ミリ秒あとに外れ、2字目から入らない）。字を打つキーの直後に外れたときも、1回だけ戻す。字を打つキーは窓も別の画面も
 * 開かないので、直後に外れたのは作者が移したのではない。Tab・Esc・F キー・修飾キーつきは、移すことがあるので触らない
 */

/** 押してから、これより後に外れた焦点は、作者が移したものとして触らない */
export const PRESS_FOCUS_WINDOW_MS = 200;
/** 字を打ってから、これより後に外れた焦点は触らない（Mac の測りでは2〜6ミリ秒。打つ間に出た窓から取り返さないよう短くする） */
export const TYPE_FOCUS_WINDOW_MS = 60;
/** 外れてから戻すまでの間。続けて届く焦点の行き来が済むのを待つ */
export const PRESS_FOCUS_BACK_MS = 30;

export const KEEP_PRESS_FOCUS_SOURCE = `
function keepPressFocus(win, onBack) {
  const doc = win.document;
  let pressedAt = null;
  let arrived = false;
  let field = null;
  let typedAt = null;
  let typedField = null;
  function writable(target) {
    if (!target || !target.tagName) return false;
    // 右の線の欄（#rline）は contenteditable でなく、EditContext の付いた div
    return target.isContentEditable === true || !!target.editContext || target.tagName === 'TEXTAREA' ||
      (target.tagName === 'INPUT' && (target.type === 'text' || target.type === 'search'));
  }
  // 打つ欄の中だけで済むキーか（変換中の字は Process で届く）。1行の欄の Enter は、探す・決めるで別の画面が開くことがある
  function typesInto(key, active) {
    return typeof key === 'string' && (key.length === 1 || key === 'Process' || key === 'Backspace' || key === 'Delete' ||
      (key === 'Enter' && active.tagName !== 'INPUT') || key.indexOf('Arrow') === 0);
  }
  // もとから焦点のある打つ欄の、字の所を押したか。リンクや絵などの部品は、別の画面を開くことがあるので外す
  function heldField(target) {
    const active = doc.activeElement;
    if (!writable(active) || !target || !active.contains(target)) return null;
    return target.closest && target.closest('a, button, img, [contenteditable="false"]') ? null : active;
  }
  win.addEventListener('pointerdown', function (event) {
    const plain = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const had = doc.hasFocus();
    field = had ? heldField(event.target) : null;
    arrived = had;
    pressedAt = plain && (!had || field) ? win.performance.now() : null;
  }, true);
  win.addEventListener('focus', function (event) {
    if (event.target === win) arrived = true;
    else if (writable(event.target)) field = event.target;
    else field = null;
  }, true);
  win.addEventListener('keydown', function (event) {
    // 窓や別の画面を開くキーかもしれない。ただの字なら、そのまま見張る
    const chord = event.ctrlKey || event.metaKey || event.altKey;
    if (chord) pressedAt = null;
    const active = doc.activeElement;
    typedField = !chord && doc.hasFocus() && writable(active) && typesInto(event.key, active) ? active : null;
    typedAt = typedField ? win.performance.now() : null;
  }, true);
  win.addEventListener('blur', function (event) {
    if (event.target !== win) return;
    const now = win.performance.now();
    const pressed = pressedAt !== null && arrived && now - pressedAt < ${PRESS_FOCUS_WINDOW_MS};
    const typed = typedAt !== null && now - typedAt < ${TYPE_FOCUS_WINDOW_MS};
    const back = pressed ? field : typed ? typedField : null;
    pressedAt = null;
    typedAt = null;
    if (!back) return;
    win.setTimeout(function () {
      if (doc.hasFocus() || !back.isConnected || doc.visibilityState === 'hidden') return;
      back.focus({ preventScroll: true });
      onBack();
    }, ${PRESS_FOCUS_BACK_MS});
  });
}
`;
