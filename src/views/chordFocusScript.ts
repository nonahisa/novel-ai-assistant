/**
 * Mac で、⌘B で左の列を開いたあとの入力の直後に、原稿が焦点を失ったら、打つ欄へ戻す小さな部品（2026-12-28）。
 *
 * ここが返すのは **WebView の中へ埋める JavaScript の文字列**（`pressFocusScript.ts` と同じ置き方）。
 * 文字列の中にはバッククォートも `${` も置かない。
 *
 * Mac で、原稿が焦点を持ったまま ⌘B で左の列を開くと（初めて出る列に WebView の区画が開いているとき）、次の入力の
 * 2〜6ミリ秒あとに焦点が外れ、どの画面も持っていない状態になる。押さずに打ち続けると2字目から、原稿を押して打つと
 * 1字目から入らない。画面の中から打つ欄へ渡すと戻る。
 *
 * **Mac のときだけ入れる**（呼ぶ側の `manuscriptEditorHtml.ts` が見分ける）。Windows では起きず、直す物が無い。
 * 焦点を持っていなかった画面を押した形は `pressFocusScript.ts` が受け持つ（どの OS でも働く）。
 *
 * **見張るのは、⌘B・Ctrl+B のあとの入力だけ。** いつも見張ると、打った直後に相談の入力欄や別の話を押したとき、続きの字を
 * 原稿へ取り返した（外れ方だけでは、作者が移したのかを見分けられない）。
 * 窓や別の画面を開くことがあるもの（ボタン・リンク・修飾キーつき・右クリック・Tab・Esc・F キー）は触らない。
 * マウスが原稿の外へ出たときも見張りをやめる。出た知らせは遅れて届くことがあるので、戻す直前にも見る
 */

/** 押してから、これより後に外れた焦点は、作者が移したものとして触らない（Mac の測りでは4ミリ秒） */
export const HELD_FOCUS_WINDOW_MS = 60;
/** 字を打ってから、これより後に外れた焦点は触らない（Mac の測りでは2〜6ミリ秒。打つ間に出た窓から取り返さないよう短くする） */
export const TYPE_FOCUS_WINDOW_MS = 40;
/** ⌘B のあと、この間の入力は全部、過ぎていれば最初の1つだけを見張る（列が出来るまでに何字か打てるため） */
export const CHORD_WATCH_MS = 1500;
/** 外れてから戻すまでの間。続けて届く焦点の行き来が済むのを待つ */
export const CHORD_FOCUS_BACK_MS = 30;

export const KEEP_CHORD_FOCUS_SOURCE = `
function keepChordFocus(win, onBack) {
  const doc = win.document;
  let pressedAt = null;
  let left = false;
  let field = null;
  let typedAt = null;
  let typedField = null;
  let chordAt = null;
  // ⌘B のあとの入力か。間があいていれば、この入力で見張りを使い切る
  function afterChord() {
    if (chordAt === null) return false;
    if (win.performance.now() - chordAt >= ${CHORD_WATCH_MS}) chordAt = null;
    return true;
  }
  // 焦点を失った画面の setTimeout は、約1秒おきに間引かれることがある（Mac で1回、1字も入らなかった）。間引かれない便で待つ
  function afterWait(run) {
    const from = win.performance.now();
    const channel = new win.MessageChannel();
    channel.port1.onmessage = function () {
      if (win.performance.now() - from < ${CHORD_FOCUS_BACK_MS}) {
        channel.port2.postMessage(0);
        return;
      }
      channel.port1.close();
      run();
    };
    channel.port2.postMessage(0);
  }
  function writable(target) {
    if (!target || !target.tagName) return false;
    // 右の線の欄（#rline）は contenteditable でなく、EditContext の付いた div
    return target.isContentEditable === true || !!target.editContext || target.tagName === 'TEXTAREA' ||
      (target.tagName === 'INPUT' && (target.type === 'text' || target.type === 'search'));
  }
  // 打つ欄の中だけで済むキーか（変換中の字は Process で届く）。1行の欄の Enter は、探す・決めるで別の画面が開くことがある
  function typesInto(key, active) {
    return typeof key === 'string' && (key.length === 1 || key === 'Process' || key === 'Backspace' || key === 'Delete' ||
      (key === 'Enter' && !(active && active.tagName === 'INPUT')) || key.indexOf('Arrow') === 0);
  }
  // 焦点のある打つ欄の、字の所を押したか。リンクや絵などの部品は、別の画面を開くことがあるので外す
  function heldField(target) {
    const active = doc.activeElement;
    if (!writable(active) || !target || !active.contains(target)) return null;
    return target.closest && target.closest('a, button, img, [contenteditable="false"]') ? null : active;
  }
  win.addEventListener('pointerdown', function (event) {
    const plain = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const watched = afterChord();
    field = plain && watched && doc.hasFocus() ? heldField(event.target) : null;
    pressedAt = field ? win.performance.now() : null;
    left = false;
  }, true);
  win.addEventListener('pointerout', function (event) {
    if (!event.relatedTarget) left = true;
  }, true);
  win.addEventListener('focus', function (event) {
    if (event.target !== win) field = writable(event.target) ? event.target : null;
  }, true);
  win.addEventListener('keydown', function (event) {
    const active = doc.activeElement;
    // 日本語入力が入っていると、key は B にならない
    if ((event.ctrlKey || event.metaKey) && (event.code === 'KeyB' || event.key === 'b' || event.key === 'B')) chordAt = win.performance.now();
    const watched = !event.ctrlKey && !event.metaKey && event.key !== 'Shift' && afterChord();
    const types = !event.ctrlKey && !event.metaKey && !event.altKey && typesInto(event.key, active);
    // 窓や別の画面を開くキーかもしれない。ただの字なら、そのまま見張る
    if (!types) pressedAt = null;
    typedField = types && watched && doc.hasFocus() && writable(active) ? active : null;
    typedAt = typedField ? win.performance.now() : null;
    if (typedField && pressedAt === null) left = false;
  }, true);
  win.addEventListener('blur', function (event) {
    if (event.target !== win) return;
    const now = win.performance.now();
    const pressed = pressedAt !== null && now - pressedAt < ${HELD_FOCUS_WINDOW_MS};
    const typed = typedAt !== null && now - typedAt < ${TYPE_FOCUS_WINDOW_MS};
    const back = pressed ? field : typed ? typedField : null;
    pressedAt = null;
    typedAt = null;
    if (!back || left) return;
    afterWait(function () {
      if (left || doc.hasFocus() || !back.isConnected || doc.visibilityState === 'hidden') return;
      back.focus({ preventScroll: true });
      onBack();
    });
  });
}
`;
