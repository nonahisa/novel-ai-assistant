/**
 * 原稿エディターの上の1行の［保存］に出す字の決め方（設計書6.124.4）。
 *
 * ここにあるのは **WebView の中へ埋める JavaScript の文字列**（`imeEnterGuardScript.ts` と
 * 同じ置き方）。画面の部品には触らず、渡された旗だけで決めるので、単体テストで全部の
 * 組み合わせを試せる。この文字列の中にはバッククォートも、ドル記号と波かっこの並びも
 * 置かない（埋め込む先のテンプレートリテラルを壊す）。
 *
 * **順番に意味がある。** 赤字が出ているのに上が「保存済み」だと、下の赤字を見落とす。
 * だから赤字がいちばん先で、「保存済み」は何も残っていないと分かったときの最後の1つだけ。
 *
 * - `unsentShown`・`saveFailShown`：本文の下の赤字（`#unsent`・`#saveFail`）が出ている
 * - `saveWaiting`：保存を頼んで、受付か結果を待っている
 * - `docUnsaved`：文書に未保存があるか。拡張機能の知らせ（`docState`）が正。
 *   **`null` は「まだ知らせが無い」で、保存済みとは言わない**
 * - `awaitingReply`：送った便の返事がまだ来ていない
 * - `textWaiting`：打ったのに、まだ便に載せていない字がある
 * - `composing`：日本語の変換中（確定した字を送るまでの間も含む）
 */
export const SAVE_STATE_SOURCE = `
  const SAVE_STATE_LABELS = {
    failed: "保存できていません",
    saving: "保存しています…",
    unsaved: "保存",
    saved: "保存済み",
  };
  function saveStateOf(now) {
    if (now.unsentShown || now.saveFailShown) return "failed";
    if (now.saveWaiting) return "saving";
    if (now.docUnsaved !== false) return "unsaved";
    if (now.awaitingReply || now.textWaiting || now.composing) return "unsaved";
    return "saved";
  }
`;
