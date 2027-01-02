import { reportFocusWithoutPointerScript } from "./focusReportScript";

/**
 * なろうの前書き・後書きを打つ画面（設計書6.79.10）。
 *
 * 字は HTML に埋めず、画面が読み込めてから `postMessage` で渡す（`</script>` などを含む字で
 * 壊れないように）。**欄へ書くのはその1回だけ**で、あとは画面から送るだけにする
 * ——日本語の変換中に欄へ書き戻すと、変換が切れる。
 */
export function buildNarouNotesPanelHtml(nonce: string, cspSource: string, maxChars: number): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>前書き・後書き</title>
<style nonce="${nonce}">
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 16px;
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  color: var(--vscode-foreground);
  background: var(--vscode-editor-background);
}
main { max-width: 720px; display: flex; flex-direction: column; gap: 16px; }
.head { display: flex; justify-content: space-between; margin-bottom: 4px; }
textarea {
  width: 100%;
  min-height: 160px;
  resize: vertical;
  padding: 8px;
  font: inherit;
  line-height: 1.7;
  color: var(--vscode-input-foreground);
  background: var(--vscode-input-background);
  border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
}
textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
.over, #trouble { color: var(--vscode-errorForeground); }
button {
  align-self: flex-start;
  padding: 6px 16px;
  font: inherit;
  border: none;
  cursor: pointer;
  color: var(--vscode-button-foreground);
  background: var(--vscode-button-background);
}
</style>
</head>
<body>
<main>
  <div>
    <div class="head"><label for="preface">前書き</label><span id="prefaceCount"></span></div>
    <textarea id="preface" disabled></textarea>
  </div>
  <div>
    <div class="head"><label for="postscript">後書き</label><span id="postscriptCount"></span></div>
    <textarea id="postscript" disabled></textarea>
  </div>
  <div id="trouble" role="alert" hidden>下書きを保存できませんでした。閉じるとこの文章が残らないことがあるため、別の場所へコピーしておいてください。</div>
  <button id="close" type="button">投稿の案内に戻る</button>
</main>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
${reportFocusWithoutPointerScript("vscode")}
const MAX = ${maxChars};
const fields = ['preface', 'postscript'].map(function (id) {
  return { id: id, area: document.getElementById(id), count: document.getElementById(id + 'Count') };
});
let filled = false;
// 読み込みの終わりに前書きへ焦点を入れる。この画面に焦点が無ければ、前にいるかを訊いてから入れる——読み込む間に
// 作者が原稿へ戻っていると、裏の欄が焦点を取り、本文の字がここへ入る（manuscriptEditorHtml.ts の enterSurface と同じ）
let focusWanted = false;
function giveWantedFocus() {
  if (!focusWanted) return;
  focusWanted = false;
  const now = document.activeElement;
  if (!now || now === document.body) fields[0].area.focus();
}
window.addEventListener('focus', function (event) {
  if (event.target === window) giveWantedFocus();
});

function showCount(field) {
  const length = Array.from(field.area.value).length;
  field.count.textContent = length.toLocaleString('ja-JP') + ' / ' + MAX.toLocaleString('ja-JP') + '字';
  field.count.className = length > MAX ? 'over' : '';
}

function send() {
  vscode.postMessage({ type: 'notes', preface: fields[0].area.value, postscript: fields[1].area.value });
}

fields.forEach(function (field) {
  field.area.addEventListener('input', function () {
    showCount(field);
    send();
  });
});
document.getElementById('close').addEventListener('click', function () {
  vscode.postMessage({ type: 'close' });
});
window.addEventListener('message', function (event) {
  const message = event.data;
  if (message.type === 'fill' && !filled) {
    filled = true;
    fields.forEach(function (field) {
      field.area.value = message[field.id];
      field.area.disabled = false;
      showCount(field);
    });
    focusWanted = true;
    if (document.hasFocus()) giveWantedFocus();
    else vscode.postMessage({ type: 'askFront' });
  }
  if (message.type === 'front' && message.on) giveWantedFocus();
  if (message.type === 'saved') document.getElementById('trouble').hidden = message.ok;
});
vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}
