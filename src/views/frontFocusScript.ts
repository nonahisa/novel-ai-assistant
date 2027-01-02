/**
 * 裏に回った画面（WebView）が焦点を取り、前の画面で打った字がそこへ入るのを防ぐ部品（設計書6.25.11）。
 *
 * 焦点を取る道は2つある（2026-2027 の年明けに、本物の VS Code で両方起きた）。
 * 1. 画面の台本が、読み込みの終わりに欄へ焦点を入れる
 * 2. **VS Code が入れる。** 話を開くと VS Code は「焦点を入れて」の便を出すが、画面の用意ができるまで溜める。
 *    作者が別のタブへ移ったあとに届くと、裏の画面（の外枠）が焦点を取る。外枠にいる間の打鍵はどこにも入らない
 *
 * 前にいるかは画面の中からは分からないので、拡張機能に訊く（`askFront` → `front`。受け口は `frontFocus.ts`）。
 * 裏なのに焦点を持っていたら、拡張機能が前の画面へ返す。**作者が押して入ったときは、訊かずに前とみなす。**
 */
export function frontFocusScript(apiName: string): string {
  return `
const frontFocus = (function () {
  // true＝前、false＝裏、null＝まだ聞いていない
  let front = null;
  let wanted = null;
  let pressing = false;
  const nativeFocus = window.focus;
  const outerHolds = function () {
    try { return window.parent !== window && window.parent.document.hasFocus(); } catch (error) { return false; }
  };
  const holds = function () { return document.hasFocus() || outerHolds(); };
  const ask = function () { ${apiName}.postMessage({ type: "askFront", holds: holds() }); };
  const give = function () {
    const run = wanted;
    wanted = null;
    if (run) run();
  };
  // 焦点が来た。作者が押したのでなければ、前にいるかを確かめる
  const arrived = function () {
    if (pressing) { wanted = null; return; }
    if (front === true) give();
    else ask();
  };
  window.addEventListener("pointerdown", function () { pressing = true; front = true; }, true);
  window.addEventListener("pointerup", function () { setTimeout(function () { pressing = false; }, 0); }, true);
  window.addEventListener("focus", function (event) { if (event.target === window) arrived(); });
  try {
    if (window.parent !== window) window.parent.addEventListener("focus", function () { if (!document.hasFocus()) arrived(); });
  } catch (error) { /* 外枠を見られなければ、拡張機能の知らせだけで動く */ }
  // VS Code の外枠は、この画面の window.focus() で中へ焦点を移す。裏にいる間は受けない
  window.focus = function () {
    if (front === false && !pressing) {
      if (!wanted) wanted = function () { nativeFocus.call(window); };
      return;
    }
    nativeFocus.call(window);
  };
  // 台本が動く前に、外枠が焦点を取っていることがある
  if (holds()) ask();
  return {
    /** 拡張機能からの便。front なら true を返す */
    take: function (message) {
      if (!message || message.type !== "front") return false;
      front = message.on === true;
      if (front) give();
      // 裏に回ったのに焦点が残っている。答えとして届いたときは、拡張機能がもう返している
      else if (!message.answer && holds()) ask();
      return true;
    },
    /** 本文の便などに添えて届いた前後 */
    know: function (on) { front = on === true; if (front) give(); },
    /** 欄の focus を包む。裏にいる間は控え、前に戻ったら run を呼ぶ */
    guard: function (element, run) {
      const native = element.focus;
      element.focus = function (options) {
        if (front === false && !pressing) {
          wanted = run;
          if (holds()) ask();
          return;
        }
        wanted = null;
        native.call(element, options);
      };
    },
    /** 読み込みの終わりに焦点を入れる。焦点がここに無ければ、前にいるかを訊いてから入れる */
    enter: function (run) {
      if (front !== false && document.hasFocus()) { run(); return; }
      wanted = run;
      ask();
    }
  };
})();
`;
}
