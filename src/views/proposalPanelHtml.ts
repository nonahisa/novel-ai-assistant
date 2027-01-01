import { OBSERVE_VISIBLE_WIDTH_SOURCE } from "./visibleWidthScript";
import { reportFocusWithoutPointerScript } from "./focusReportScript";

/**
 * 提案パネル（誤字脱字など）の中身。既定はエディターの右の列に開き、
 * 設定で下段にも出せる（`features/proposalPanel.ts` の `reveal`）。
 *
 * 設定資料パネルと同じく、値はすべて postMessage で渡し、
 * HTMLへ文字列として埋め込まない（本文の引用符で画面が壊れるのを防ぐ）。
 */
export function buildProposalPanelHtml(
  nonce: string,
  cspSource: string
): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>提案</title>
<style nonce="${nonce}">
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 0;
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  color: var(--vscode-foreground);
  background: var(--vscode-editor-background);
}
#toolbar {
  display: flex;
  align-items: center;
  /* 右の列は幅が狭いので、はみ出さずに折り返す（ボタンを画面の外へ逃がさない） */
  flex-wrap: wrap;
  gap: 12px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--vscode-panel-border);
  position: sticky;
  top: 0;
  background: var(--vscode-editor-background);
}
#toolbar .title { font-weight: bold; }
/*
  分類の切り替え（設計書6.11.3）。**検知を走らせても前の結果は消えない**ので、
  どこに何件残っているかを出して、戻れるようにする。
  1つしか無いときは出さない（下段は狭い）
*/
/*
  作品の切り替え（設計書6.11.3）。**2つの作品で同時に検知を走らせられる**ので、
  後から届いた結果で画面を奪わない代わりに、ここで移れるようにする。
  1作品しか無いときは出さない（下段は狭い）
*/
#works {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px 0;
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
}
#works:empty { display: none; }
#works label { display: flex; align-items: center; gap: 6px; }
#works select {
  background: var(--vscode-dropdown-background);
  color: var(--vscode-dropdown-foreground);
  border: 1px solid var(--vscode-dropdown-border, transparent);
  border-radius: 2px;
  padding: 1px 4px;
  font-family: inherit;
  font-size: inherit;
  max-width: 60%;
}
#tabs {
  display: flex;
  gap: 4px;
  padding: 4px 10px 0;
  flex-wrap: wrap;
}
#tabs:empty { display: none; }
#tabs .tab {
  background: none;
  color: var(--vscode-foreground);
  border: 1px solid transparent;
  border-radius: 3px;
  padding: 2px 8px;
  opacity: 0.75;
}
#tabs .tab:hover { background: var(--vscode-toolbar-hoverBackground); }
#tabs .tab.active {
  opacity: 1;
  font-weight: bold;
  border-color: var(--vscode-focusBorder);
  background: var(--vscode-toolbar-activeBackground, transparent);
}
#tabs .tab .n {
  margin-left: 4px;
  color: var(--vscode-descriptionForeground);
  font-weight: normal;
}
#toolbar .count { color: var(--vscode-descriptionForeground); }
/*
  検知の進み具合（作者の報告、2026-08-29）。**一覧に前の結果が出ている
  ときは、ここへ小さく出す**——読んでいる指摘の場所を奪わない。
  一覧が空のときは #empty の側へ出す（そちらのほうがよく見える）
*/
#toolbar .running { color: var(--vscode-descriptionForeground); font-size: 12px; }
#running:empty { display: none; }
#toolbar label { display: flex; align-items: center; gap: 4px; margin-left: auto; }
/*
  ボタンは押しやすい大きさにする（作者の指摘、2026-09-06）。

  「適用／見送る／今後直さない／再チェック／戻す」が小さく詰まっていて、
  押し間違えやすかった。**押し間違いが原稿を書き換える**場所なので、
  見た目より当てやすさを取る。
*/
button {
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
  border: none;
  border-radius: 2px;
  padding: 4px 10px;
  min-height: 28px;
  cursor: pointer;
  font-size: inherit;
}
button:hover { background: var(--vscode-button-hoverBackground); }
button.secondary {
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
}
button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
button:disabled { opacity: 0.5; cursor: default; }
#empty {
  padding: 24px 16px;
  color: var(--vscode-descriptionForeground);
}
#list { padding: 4px 0; }
.issue {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--vscode-panel-border);
}
/* ほかの画面から示された行（場所の略図の赤い線から） */
.issue.focused { outline: 2px solid var(--vscode-focusBorder); outline-offset: -2px; }
.issue.low { display: none; }
body.show-low .issue.low { display: flex; }
/* 済んだ指摘は薄く出す。ただし薄くするのは中身だけで、押せる操作は
   そのままにする。以前は .issue.applied 全体を薄くしており、
   「戻す」が押せないように見えていた（2026-08-21、作者の指摘）。
   opacity は親に付けると子で戻せないので、対象を絞る */
.issue.applied .meta,
.issue.applied .diff,
.issue.applied .quote,
.issue.applied .reason,
.issue.applied .location { opacity: 0.55; }
.issue.dismissed { display: none; }
/* 再チェックで解消が確かめられたものは、見送ったものと同じく一覧から外す。
   本文は既に作者が直しており、この行にもう作業は残っていない */
.issue.resolved { display: none; }
/* 直した印の行（設計書6.96.5。作者の選んだ形 2026-12-06）。消さずに灰色で一覧の下へ寄せる。
   薄くするのは中身だけで、［元に戻す］［再チェック］は押せる色のまま（適用済みと同じ考え方） */
.issue.fixed .issue-head,
.issue.fixed .details,
.issue.fixed .diff,
.issue.fixed .quote,
.issue.fixed > .reason { opacity: 0.5; }
/* 再チェックの結果。**status-detail（赤）とは分ける。**
   あちらは適用に失敗した理由で、こちらは確かめた結果である */
.recheck-note {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  border-left: 2px solid var(--vscode-focusBorder);
  padding-left: 8px;
}
/* AIに訊いた答え（設計書6.73）。**再チェックの結果とは分ける**——
   あちらは「直ったか」で、こちらは「どちらに揃えるとよいか」の助言である。
   どちらも不具合ではないので赤で出さない */
.advice-note {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  border-left: 2px solid var(--vscode-textLink-foreground);
  padding-left: 8px;
}
.issue-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
}
.location {
  color: var(--vscode-textLink-foreground);
  cursor: pointer;
}
.location:hover { text-decoration: underline; }
.badge {
  border-radius: 10px;
  padding: 0 8px;
  font-size: 11px;
  border: 1px solid var(--vscode-panel-border);
}
.badge.high { border-color: var(--vscode-testing-iconPassed, #4caf50); }
.badge.medium { border-color: var(--vscode-editorWarning-foreground, #cca700); }
.badge.low { border-color: var(--vscode-descriptionForeground); }
.diff { font-family: var(--vscode-editor-font-family, monospace); }
/*
  かつては行まるごとを赤で消し、まるごと緑で出していた。誤字は直す語が
  短いので気にならなかったが、推敲の指摘は文まるごとが対象になるため
  どこが変わるのか目で追えなかった（作者の指摘）。塗るのは違うところだけ。
  地の文は普段どおりの色で置く
*/
.diff .from, .diff .to { color: var(--vscode-foreground); }
/* mark は既定で黄色地に黒字になるので、必ず上書きする */
.diff mark { color: inherit; background: none; border-radius: 2px; padding: 0 1px; }
.diff mark.del {
  background-color: var(--vscode-diffEditor-removedTextBackground, rgba(255, 90, 90, 0.28));
  text-decoration: line-through;
}
.diff mark.ins {
  background-color: var(--vscode-diffEditor-insertedTextBackground, rgba(76, 175, 80, 0.28));
}
/* 設定資料の更新。項目ごとに「現在 / 更新案」を上下に並べる */
.change { margin: 6px 0; }
.change .side {
  display: inline-block;
  min-width: 4.5em;
  color: var(--vscode-descriptionForeground);
  font-size: 12px;
}
/*
  更新案の中の1つずつ（作者の依頼、2026-09-12）。

  「呼称にハヤブサ先生があり、これが間違いです。この画面でここだけ
  消したりできないでしょうか？」——1つだけ落とせるよう、葉ごとに枠を付ける。
  **足される値にだけ ✕ を出す**ので、そこだけ色を変えて見分けられるようにする。
*/
.entries { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.entry {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 0 2px 0 4px;
  border-radius: 3px;
  border: 1px solid transparent;
}
.entry.added {
  background-color: var(--vscode-diffEditor-insertedTextBackground, rgba(76, 175, 80, 0.28));
}
.entry.removed {
  background-color: var(--vscode-diffEditor-removedTextBackground, rgba(255, 90, 90, 0.28));
  text-decoration: line-through;
}
/* 落とす印。押した葉は入らない——見れば分かるよう、薄くして線を引く */
.entry.dropped {
  background: none;
  border-color: var(--vscode-panel-border);
  color: var(--vscode-descriptionForeground);
  text-decoration: line-through;
}
.entry button.drop {
  padding: 0 4px;
  min-height: 0;
  line-height: 1.4;
  font-size: 11px;
  background: none;
  border: none;
  color: var(--vscode-descriptionForeground);
  cursor: pointer;
}
.entry button.drop:hover { color: var(--vscode-foreground); }
/* 出典の長い URL は切れ目が無く、折り返さないとパネルの横へはみ出して読めない（2026-12-23） */
.reason { color: var(--vscode-descriptionForeground); font-size: 12px; overflow-wrap: anywhere; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
/* 移す案の移し先（設計書6.5.12）。選び口は本文の下、ボタンの上に置く */
.move-choice { margin: 4px 0; }
.move-choice select { max-width: 100%; }
/*
  「今後直さない」だけ隣から離す（作者の指摘、2026-09-06）。

  **取り消しにくい判断だから**である。押すとその語を今後どの話でも
  指摘しなくなるので、「見送る」の隣に同じ間隔で並んでいると、
  1つ押し間違えただけで指摘が二度と出なくなる。
*/
.actions .keep-word { margin-inline-start: 16px; }
.status-detail { font-size: 12px; color: var(--vscode-errorForeground); }
/*
  バックアップとの違い（設計書6.99.7）。**行ごと並べる。** 段落の増減が
  あるので、1行の矢印では何が足されて何が消えるのかが見えない。
  字下げ（行頭の全角空白）の違いも見えるよう、空白をそのまま出す
*/
.block-side { margin: 4px 0; font-size: 13px; }
.block-side .side-label { font-size: 11px; color: var(--vscode-descriptionForeground); }
.block-side .lines {
  white-space: pre-wrap;
  font-family: var(--vscode-editor-font-family, monospace);
  border-left: 3px solid var(--vscode-panel-border);
  padding-left: 8px;
}
.block-side.local .lines {
  border-left-color: var(--vscode-diffEditor-removedTextBackground, rgba(255, 90, 90, 0.6));
}
.block-side.backup .lines {
  border-left-color: var(--vscode-diffEditor-insertedTextBackground, rgba(76, 175, 80, 0.6));
}
.block-side .none { opacity: 0.7; font-style: italic; }
.issue.applied .block-side { opacity: 0.55; }
/* 矛盾。置き換えではなく食い違いを並べる */
.contradiction .quote {
  font-size: 12px;
  opacity: 0.85;
  border-left: 2px solid var(--vscode-panel-border);
  padding-left: 8px;
  margin: 4px 0;
}
.contradiction .compare { font-size: 13px; line-height: 1.7; }
.contradiction .side {
  display: inline-block;
  min-width: 4.5em;
  color: var(--vscode-descriptionForeground);
  font-size: 12px;
}
.contradiction .note {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  margin-top: 4px;
}
/*
  **説明が長くても、ボタン列を枠の中に残す**（作者の指摘、2026-09-06）。

  矛盾は「設定では／本文では」の対比に加えて4行の説明が付くので、
  既定の高さの提案パネルでは1件だけでも
  「本文を見る／設定資料を見る／見送る／伏線として登録／再チェック」が
  下へはみ出し、**初見では「ボタンが無い」に見えた。**

  説明のほうを畳むのではなく（読まずに押されると困る）、説明の塊だけを
  スクロールさせる。パネルの高さに対する割合で切るので、パネルを広げれば
  そのぶん多く読める。ボタン列は塊の外にあるので、常に見えている。
*/
.contradiction .details {
  max-height: 40vh;
  overflow-y: auto;
}
/* 縮まないと、上の塊に押し出されて結局はみ出す */
.issue .actions { flex-shrink: 0; }
.badge.cat { border-color: var(--vscode-focusBorder); }
/* 外から置かれた指摘（2026-10-01）。中のAIの指摘と見分けるための札。
   色は文字の色のまま、枠だけ変える（確信度の札と色で取り違えないように） */
.badge.origin { border-style: dashed; border-color: var(--vscode-textLink-foreground); }
/* 外から置かれた指摘への添え書き。当てられないという意味ではないので赤にしない */
.origin-note {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
  border-left: 2px dashed var(--vscode-textLink-foreground);
  padding-left: 8px;
}
/*
  当てたもの（作者の裁定 2026-10-04）。**未処理の一覧の下に、畳んで置く。**
  開いて見るのは「戻したい」ときだけなので、普段は見出し1行ぶんしか取らない
*/
#appliedBox {
  border-top: 1px solid var(--vscode-panel-border);
  padding: 6px 10px;
}
#appliedBox summary {
  cursor: pointer;
  color: var(--vscode-descriptionForeground);
  font-size: 12px;
}
.applied-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 0;
  border-bottom: 1px solid var(--vscode-panel-border);
}
.applied-row:last-child { border-bottom: none; }
.applied-row .applied-head {
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
}
.applied-row .applied-fix { font-family: var(--vscode-editor-font-family, monospace); }
</style>
</head>
<body>
<div id="works"></div>
<div id="tabs"></div>
<!--
  **本文を書き換える一括のボタン（まとめて適用）を、右の端に置かない**
  （ノートPCの実機、0.76.1、2026-09-23。2回報告あり）。

  VS Code の通知は画面の右下に出る。下段に開いていたころ、ツールバーの右の端は
  ちょうど通知の真下にあり、通知の［表示する］を押そうとしたら通知が先に消え、
  下の［まとめて適用］を押しかけた（確認の窓が出たので止まった）。
  見出しと件数のすぐ後ろ（左寄り）に置く。右の端には本文を書き換えない
  ものだけを残す。確認の窓はそのまま出す。
-->
<div id="toolbar">
  <span class="title" id="category">誤字脱字</span>
  <span class="count" id="count">0件</span>
  <button class="secondary" id="applyAll">まとめて適用</button>
  <button class="secondary" id="approveExternal">外部AIの提案をまとめて確かめる</button>
  <span class="running" id="running"></span>
  <label><input type="checkbox" id="showLow"> 確信度が低いものも表示</label>
  <button class="secondary" id="clear" title="この分類の一覧を空にします（本文は書き換わりません）">一覧を空にする</button>
</div>
<!--
  **分類の名前を書かない。** この案内は誤字脱字・表記ゆれ・推敲・矛盾・
  プロット逸脱…どのタブでも同じものが出る。以前は「誤字脱字を検知」「表記ゆれを
  検知」の2つだけを挙げていたため、矛盾検知を走らせた直後に0件だった作者へ
  「別の機能を実行してください」と言っているように読めた（実機確認 2026-09-05）。
  分類ごとの対応表を持つと、分類が増えるたびに更新漏れが起きるので持たない。
-->
<div id="empty">指摘はありません</div>
<div id="list"></div>
<!--
  当てたもの（作者の裁定 2026-10-04）。出先で当てた分も、パソコンで当てた分も、
  ここの［戻す］で戻せる。**未処理の一覧の件数・見え方には入れない**（別の欄）。
  無ければ欄ごと隠す（script が決める。属性の style は CSP に止められる）
-->
<details id="appliedBox">
  <summary id="appliedTitle">当てたもの</summary>
  <div id="appliedList"></div>
</details>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
${reportFocusWithoutPointerScript("vscode")}
const listEl = document.getElementById('list');
const emptyEl = document.getElementById('empty');
const countEl = document.getElementById('count');
const showLowEl = document.getElementById('showLow');
const applyAllEl = document.getElementById('applyAll');
const approveExternalEl = document.getElementById('approveExternal');
// 最初は隠す。**属性の style は CSP に止められる**ので、ここで消す
approveExternalEl.style.display = 'none';
const tabsEl = document.getElementById('tabs');
const worksEl = document.getElementById('works');
const clearEl = document.getElementById('clear');
const runningEl = document.getElementById('running');
const appliedBoxEl = document.getElementById('appliedBox');
const appliedTitleEl = document.getElementById('appliedTitle');
const appliedListEl = document.getElementById('appliedList');
// 最初は隠す（中身が届いてから出す）
appliedBoxEl.style.display = 'none';

/*
  **窓の外へはみ出した分を、見える幅に詰める**（実機確認リスト 4544、作者の裁定 2026-10-09）。

  窓を狭くすると、分類のタブの3つ目と「確信度が低いものも表示」などの文が右端で
  切れていた。パネルの組み方のせいではない。VS Code の編集の列には最小の幅
  （220px）があり、左の列・サイドバーと足して窓に収まらないと、**右の列の端が
  窓の外へ出て切り落とされる**（640px の窓で 18px）。パネルの中からは自分の幅が
  220px に見えるので、折り返しが起きない。

  そこで、パネルの中から「実際に見えている幅」を測る。最上位の窓に対する交差を
  返す IntersectionObserver（root を渡さない）は、窓の端と途中の切り落としを
  含めた幅を返す。見える幅が自分の幅より狭いときだけ、本文の幅をそこへ詰める
  ——タブは2段に、文は見える幅で折り返す。**広いとき（切れていないとき）は何も
  しない**ので、見た目は変わらない。

  見える幅が0のとき（タブを切り替えてパネルが隠れたとき）は詰めない。詰めると
  戻ってきたときに幅0の面が一瞬見える。
*/
${OBSERVE_VISIBLE_WIDTH_SOURCE}
observeVisibleWidth(function (clippedWidth) {
  // 切れているときだけ本文の幅を見える幅へ詰める。広いときは空のまま（見た目を変えない）。
  // **本文の左端の位置を引く**（原稿エディターと同じ形）。VS Code は WebView の body に
  // 左右20pxの余白を入れ、原稿エディターではそのぶん右端が窓の外へ出ていた。この画面は
  // body の余白を0にしているので今は0を引くだけだが、余白を戻したときに同じずれを起こさない
  // （画面の自動テスト proposalPanelNarrow が本文の右端を見張る。2026-10-10）
  const left = Math.max(0, document.body.getBoundingClientRect().left);
  const next = clippedWidth > 0 ? Math.max(0, Math.floor(clippedWidth - left)) + 'px' : '';
  if (document.body.style.maxWidth !== next) document.body.style.maxWidth = next;
});

/**
 * 当てたもの（作者の裁定 2026-10-04）。
 *
 * **畳んだ・開いたは作者のまま残す。** 欄（details）は描き直さず、中身だけを
 * 入れ替える——描き直すたびに閉じると、［戻す］を押した直後に欄が閉じる。
 *
 * ボタンは \`data-action\` を使わない。一覧の［戻す］（\`data-action="undo"\`）と
 * 別の押し口で、送るのは置き場での番号（findingId）である。
 */
function renderApplied(rows, title) {
  if (!rows || rows.length === 0) {
    appliedBoxEl.style.display = 'none';
    appliedListEl.innerHTML = '';
    return;
  }
  appliedBoxEl.style.display = '';
  appliedTitleEl.textContent = (title || '当てたもの') + '　' + rows.length + '件';
  appliedListEl.innerHTML = rows.map(function (row) {
    const disabled = row.busy ? ' disabled' : '';
    return '<div class="applied-row">' +
      '<div class="applied-head">' + escapeHtml(row.fileName) + ' ' + row.line + '行目　' +
        escapeHtml(row.appliedBy) + '</div>' +
      '<div class="applied-fix">' + escapeHtml(row.target) + ' → ' + escapeHtml(row.suggestion) + '</div>' +
      (row.note ? '<div class="status-detail">' + escapeHtml(row.note) + '</div>' : '') +
      '<div class="actions">' +
        '<button class="secondary" data-applied-undo="' + escapeHtml(row.findingId) + '"' + disabled +
          ' title="本文をこの直しの前へ戻します">' + (row.busy ? '戻しています…' : '戻す') + '</button>' +
      '</div>' +
    '</div>';
  }).join('');
  appliedListEl.querySelectorAll('[data-applied-undo]').forEach(function (el) {
    el.addEventListener('click', function () {
      vscode.postMessage({ type: 'undoApplied', findingId: el.dataset.appliedUndo });
    });
  });
}

/**
 * 検知の進み具合（作者の報告、2026-08-29）。
 *
 * 「下に動いているときのチャンク数がでないですね」。走っている間、
 * このパネルには何も出ていなかった（右下の通知にしか出ていない）。
 *
 * **止まった／終わったときは必ず消す。** 「3/12」が出たまま残ると、
 * まだ走っているように見える。消す道は2つ——結果が届いたとき（issues）と、
 * 中止・失敗のとき（runningDone）である。
 */
let runningState = null;
/** 一覧が空のときに出ている案内。進み具合を出す間だけ差し替える */
const emptyDefault = emptyEl.textContent;
/** 直近に描いた件数。進み具合をどちらへ出すかの判断に使う */
let lastItemCount = 0;
/**
 * 落とす印の付いた葉（作者の依頼、2026-09-12）。レコードidごとの鍵の集合。
 *
 * **画面の中だけの話である。** 押した時点では何も書き換えず、
 * 「反映する」を押したときに鍵の一覧を添えて送る。
 * 描き直しで消えないよう、一覧の外に持つ。
 */
const droppedEntries = new Map();
/** 直近に描いた一覧。✕ を押したときに、同じものを描き直すために持つ */
let lastItems = [];
/** 直近に描いた一覧の作品と分類。押した操作に添える */
let shownSource = {};
let lastWorkTitle = '';

function paintRunning() {
  /*
    **別の作品の検知なら、作品名を頭に付ける。**

    書庫では、作品Aの結果を読みながら作品Bを検知できる。以前は表示中と
    違う作品の進みを送らずに捨てていたため、2作品目では進みが一切
    出なかった。作品名があれば、見えている件数と関係のない数だと分かる。
  */
  /*
    **飛ばした数を添える**（作者の指摘、2026-09-06）。分母はAIへ送る数だけに
    したので、7チャンク中6件がキャッシュに当たった実行は「1/1」と出る。
    そのままだと本文の量に対して分母が小さすぎ、一部しか見ていないように
    読める。0のときは何も書かない（毎回「0件はスキップ」は邪魔なだけ）
  */
  const skippedText = runningState && runningState.skipped > 0
    ? '（処理済み ' + runningState.skipped + '件はスキップ）'
    : '';
  /*
    **残り時間の見当を添える**（設計書6.8.19。作者の指摘、2026-09-20）。

    219話の矛盾検知は6時間規模になる。「42/210チャンク」だけでは、あと
    10分なのか6時間なのかが読めない。**まだ言えないうちは空文字**——
    数チャンク進むまでは実測が足りないので、当てずっぽうを出さない。
  */
  const remainingText = runningState && runningState.remaining
    ? '（残り' + runningState.remaining + '）'
    : '';
  const text = runningState
    ? (runningState.workTitle ? '〈' + runningState.workTitle + '〉' : '') +
      runningState.label + 'しています… ' +
      runningState.done + '/' + runningState.total + runningState.unit +
      remainingText +
      skippedText
    : '';

  // 一覧が空のときは、いちばん目に入るところへ出す
  if (text && lastItemCount === 0) {
    emptyEl.textContent = text;
    emptyEl.style.display = 'block';
    runningEl.textContent = '';
    return;
  }
  emptyEl.textContent = emptyDefault;
  emptyEl.style.display = lastItemCount === 0 ? 'block' : 'none';
  runningEl.textContent = text;
}

showLowEl.addEventListener('change', () => {
  document.body.classList.toggle('show-low', showLowEl.checked);
});
applyAllEl.addEventListener('click', () => {
  vscode.postMessage(fromShown(applyAllMessage()));
});
// 外部AIの提案だけを束ねる（設計書6.87.18）。✕ の印は「まとめて適用」と同じく添える
approveExternalEl.addEventListener('click', () => {
  const message = applyAllMessage();
  vscode.postMessage(fromShown({ type: 'approveExternal', drops: message.drops }));
});

clearEl.addEventListener('click', () => {
  vscode.postMessage({ type: 'clearCategory' });
});

/**
 * 1行への操作で送る中身。**いま見えている行**の作品・分類・印を添える——描き直しと入れ違いに
 * 押すと、同じ番号が別の指摘を指していることがある。
 */
function rowMessage(type, id) {
  const row = lastItems.find(function (item) { return item.id === id; }) || {};
  return fromShown({ type: type, id: id, rowKey: row.rowKey, rowAim: row.rowAim });
}

/** いま見えている一覧の作品と分類を添える */
function fromShown(message) {
  message.workId = shownSource.workId;
  message.category = shownSource.category;
  return message;
}

/**
 * 「まとめて適用」で送る中身（設計書6.32）。
 *
 * **✕ の印は、まとめて押したときも効かせる。** 印を見ていたのは1件ずつの
 * 「反映する」だけで、まとめて押すと作者が落としたはずの値が黙って
 * 入っていた（0.50.1 で修正）。レコードごとに、落とす鍵を添える。
 *
 * **印の無いレコードは添えない。** ✕ を一度押して戻すと空の集合が残るので、
 * そのまま送ると受け側が「印がある」と読み違える形になる。
 */
function applyAllMessage() {
  const drops = [];
  droppedEntries.forEach(function (set, id) {
    if (set.size > 0) drops.push({ id: id, dropKeys: Array.from(set) });
  });
  return { type: 'applyAll', drops: drops };
}

/**
 * 分類のタブを並べる。
 *
 * **残りの件数を添える。** どれを見に行けばよいかは、名前だけでは決まらない。
 * 空になった分類も残す——「さっき走らせたのに消えた」と思わせないため。
 */
function renderTabs(categories) {
  if (!categories || categories.length === 0) {
    tabsEl.innerHTML = '';
    return;
  }
  tabsEl.innerHTML = categories.map(function (entry) {
    const count = entry.remaining > 0
      ? '<span class="n">' + entry.remaining + '</span>'
      : (entry.total > 0 ? '<span class="n">済</span>' : '');
    return '<button class="tab' + (entry.active ? ' active' : '') +
      '" data-category="' + escapeHtml(entry.name) + '">' +
      escapeHtml(entry.name) + count + '</button>';
  }).join('');

  tabsEl.querySelectorAll('.tab').forEach(function (el) {
    el.addEventListener('click', function () {
      vscode.postMessage({ type: 'selectCategory', category: el.dataset.category });
    });
  });
}

/**
 * 作品の切り替え口。
 *
 * **2作品以上のときだけ出す。** 1作品なら選ぶものが無く、これまでと同じ
 * 見た目のままにする。
 *
 * 誤字脱字を2つの作品で同時に走らせると、両方の結果が溜まる。**届いた
 * 結果は画面を奪わない**ので、移りたいときはここで選んでもらう
 * （適用・見送りは、表示中の作品の指摘にしか効かない）。
 */
function renderWorks(works) {
  if (!works || works.length < 2) {
    worksEl.innerHTML = '';
    return;
  }
  // 名前は label で結び付ける（読み上げのとき、何の選択かが分かるように）
  worksEl.innerHTML = '<label>作品<select>' +
    works.map(function (entry) {
      const count = entry.remaining > 0 ? '（' + entry.remaining + '件）' : '';
      return '<option value="' + escapeHtml(entry.id) + '"' +
        (entry.active ? ' selected' : '') + '>' +
        escapeHtml(entry.title) + count + '</option>';
    }).join('') + '</select></label>';

  worksEl.querySelector('select').addEventListener('change', function (event) {
    vscode.postMessage({ type: 'switchWork', workId: event.target.value });
  });
}

const CONFIDENCE_LABEL = { high: '確信度: 高', medium: '確信度: 中', low: '確信度: 低' };
const STATUS_LABEL = {
  applied: '適用済み',
  // 押すボタンの名前（［見送る］）にそろえる（作者の判断 2026-11-02）
  dismissed: '見送りました',
  failed: '失敗',
  resolved: '解消を確認しました',
};
/* 直した印の行の札。本文から引いた文が無くなった行も、作者が押した行も同じ名前にする
   （押すボタンの名前にそろえる。作者の選んだ形 2026-12-06） */
const FIXED_LABEL = '直した';

/**
 * 直した印の行の押し口（設計書6.96.5）。［元に戻す］と、出せる行なら［再チェック］
 */
function renderFixedActions(item, disabled) {
  return '<div class="actions">' +
    '<button class="secondary" data-action="unmarkFixed" data-id="' + item.id + '"' + disabled + '>元に戻す</button>' +
    (item.canRecheck
      ? '<button class="secondary" data-action="recheck" data-id="' + item.id + '"' + disabled + '>' +
        (item.busy ? '再チェック中…' : '再チェック') + '</button>'
      : '') +
    '</div>';
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function render(workTitle, items) {
  // **「残り」を出す。** 以前は「見送っていないもの」を数えており、
  // 全部を適用しても件数が減らなかった。タブの印と同じ数え方にする
  const remaining = items.filter(
    (item) => item.status === 'pending' || item.status === 'failed'
  );
  countEl.textContent = remaining.length + '件';
  lastItemCount = items.length;
  // ✕ を押したときに、同じものを描き直すために控える
  lastItems = items;
  lastWorkTitle = workTitle;
  forgetDropsOf(items);
  // 案内を出すか、進み具合を出すかは1か所で決める（両方が同じ場所を使う）
  paintRunning();
  listEl.innerHTML = items.map(renderItem).join('');

  listEl.querySelectorAll('[data-action]').forEach((el) => {
    el.addEventListener('click', () => {
      // **葉の ✕ は、まだ何も決めていない。** 送らずに印を付け替えるだけ
      if (el.dataset.action === 'dropEntry') {
        toggleDrop(el.dataset.id, el.dataset.key);
        return;
      }
      // 反映のときだけ、落とす印の付いた鍵を添える（設計書6.32）
      const message = rowMessage(el.dataset.action, el.dataset.id);
      if (el.dataset.action === 'apply') {
        message.dropKeys = Array.from(dropSetOf(el.dataset.id));
      }
      vscode.postMessage(message);
    });
  });
  // 移す案の移し先。選んだら描き直す（「反映する」を押せるようになる）
  listEl.querySelectorAll('select[data-move-for]').forEach((el) => {
    el.addEventListener('change', () => {
      setMoveChoice(el.dataset.moveFor, el.value);
      render(lastWorkTitle, lastItems);
    });
  });
}

/**
 * 済んだレコードの ✕ の印を片付ける（設計書6.32）。
 *
 * **レコードidは承認待ちのファイルパスである。** 印を持ち続けると、
 * 同じパスで次の承認待ちができたときに、前に付けた印が残ったまま描かれる
 * ——作者は何も押していないのに、値が落ちて見える。
 *
 * **失敗（failed）は残す。** まだ片付いておらず、押し直すときに
 * 印を付け直させるのは筋が違う。
 */
function forgetDropsOf(items) {
  items.forEach(function (item) {
    if (item.status === 'applied' || item.status === 'dismissed') {
      droppedEntries.delete(item.id);
    }
  });
}

/** そのレコードで落とす印の付いた鍵の集合。無ければ作る */
function dropSetOf(id) {
  let set = droppedEntries.get(id);
  if (!set) {
    set = new Set();
    droppedEntries.set(id, set);
  }
  return set;
}

/** ✕ を押した／もう一度押した。画面の中だけで塗り替える */
function toggleDrop(id, key) {
  const set = dropSetOf(id);
  if (set.has(key)) {
    set.delete(key);
  } else {
    set.add(key);
  }
  render(lastWorkTitle, lastItems);
}

/**
 * 矛盾の1件。
 *
 * **適用ボタンを出さない。** 誤字脱字と違い、設定と本文のどちらが
 * 正しいかは作者にしか決められない（設定側が古いことがある）。
 * 「設定ではこう／本文ではこう」を並べ、見に行く先を2つ出すだけにする。
 */
/**
 * 設定資料の更新の1件。
 *
 * **何がどう変わるかを、全部並べる。** 折り畳むと読まずに押される。
 * 作者が確定させた記述を書き換える提案なので、そこは省かない。
 */
/**
 * 設定資料の更新を「項目 / 現在 / 更新案」で並べ、違うところだけを塗る。
 *
 * **紹介文は長い。** 前後をまるごと並べると、変わるのがひと言でも
 * 全部を読み比べることになる。
 * 項目ごとに分けたものが無ければ、説明の行をそのまま並べる。
 */
function renderRecordChanges(item) {
  if (!item.changeParts || item.changeParts.length === 0) {
    return item.changes.map(function (line) {
      return escapeHtml(line);
    }).join('<br>');
  }

  // **設定資料は矢印で1行に並べない。** 紹介文は本文の直しより長く、
  // 横に繋ぐと折り返して読めなくなる。上下に並べて、頭に何かを書く
  return item.changeParts.map(function (part) {
    // 名前の並ぶ項目（呼称・関係・別名）は、1つずつ落とせる形で出す
    const updated = (part.entries && part.entries.length > 0)
      ? renderEntries(item, part)
      : '<span class="to">' + diffSide(part.diff, 'to', part.after) + '</span>';
    return '<div class="change">' +
      '<div class="reason">' + escapeHtml(part.label) + '</div>' +
      '<div class="diff">' +
      '<div><span class="side">現在</span>' +
      '<span class="from">' + diffSide(part.diff, 'from', part.before) + '</span></div>' +
      '<div><span class="side">更新案</span>' + updated + '</div>' +
      '</div>' +
      '</div>';
  }).join('');
}

/**
 * 更新案を、落とせる葉の並びとして出す（作者の依頼、2026-09-12）。
 *
 * **✕ を出すのは「足される値」だけ。** 消える値を引き止める仕掛けは
 * 別の話なので、ここでは作らない（押せるのに何も起きないボタンにしない）。
 */
function renderEntries(item, part) {
  const dropped = dropSetOf(item.id);
  return '<span class="entries">' + part.entries.map(function (entry) {
    const classes = ['entry', entry.state];
    if (dropped.has(entry.key)) classes.push('dropped');
    return '<span class="' + classes.join(' ') + '">' +
      escapeHtml(entry.text) +
      (entry.state === 'added'
        ? '<button class="drop" data-action="dropEntry" data-id="' +
          escapeHtml(item.id) + '" data-key="' + escapeHtml(entry.key) +
          '" title="この値は入れない">✕</button>'
        : '') +
      '</span>';
  }).join('') + '</span>';
}

/**
 * 反映を押せるか。
 *
 * **足される値を全部落としたら押せなくする。** 何も足さない反映は、
 * 見送るのと同じである。
 *
 * **ただし、葉に分かれない変更まで道連れにしない**（0.50.1）。更新案は
 * 「呼称の追加＋登場話の追記」のように、葉に分かれる項目と分かれない項目を
 * 併せ持つことが多い。呼称を全部 ✕ にしただけで押せなくなると、
 * 登場話の追記まで見送るしかなくなる。押せなくするのは、
 * **その更新案の変更が葉だけで、その葉が全部 ✕ になったとき**に限る。
 */
function canApplyRecordUpdate(item) {
  // 移す案は、移し先（「外すだけ」を含む）を選ぶまで押せない（作者の裁定 2026-10-10。
  // 既定では選ばない）
  if (item.moveChoice) return moveChoiceOf(item.id) !== null;
  const parts = item.changeParts || [];
  // 葉に分かれない変更が1つでも残っていれば、入るものがある
  const hasPlainChange = parts.length === 0 || parts.some(function (part) {
    return !part.entries || part.entries.length === 0;
  });
  if (hasPlainChange) return true;

  const added = [];
  parts.forEach(function (part) {
    part.entries.forEach(function (entry) {
      if (entry.state === 'added') added.push(entry.key);
    });
  });
  if (added.length === 0) return true;
  const dropped = dropSetOf(item.id);
  return added.some(function (key) { return !dropped.has(key); });
}

/**
 * 済んだときの言い方。
 *
 * ボタンの言葉をそのまま埋めると「反映するました」になるので、文の側で
 * 活用させる（拡張機能側の conjugate と同じ規則。WebViewからは
 * 読み込めないため、ここに同じ1行を置いている）。
 */
function doneLabel(item) {
  const label = item.applyLabel || '反映する';
  return (label.endsWith('する') ? label.slice(0, -2) : label) + 'しました';
}

function renderRecordUpdate(item) {
  const classes = ["issue"];
  if (item.status === "applied") classes.push("applied");
  if (item.status === "dismissed") classes.push("dismissed");
  const canAct = item.status === "pending" || item.status === "failed";

  return (
    '<div class="' + classes.join(' ') + '">' +
    '<div class="meta"><span class="reason">' + escapeHtml(item.name) + '</span>' +
    // 名前と出どころの間に全角空白（作者の裁定 2026-10-10。くっついて読めなかった）
    (item.source ? '　<span class="conf">' + escapeHtml(item.source) + '</span>' : '') +
    (item.status === "applied" ? '<span class="reason">' + escapeHtml(doneLabel(item))+ '</span>' : '') +
    (item.status === "failed" ? '<span class="reason">' + escapeHtml(item.statusDetail || "失敗") + '</span>' : '') +
    '</div>' +
    '<div class="quote">' + renderRecordChanges(item) + '</div>' +
    (canAct && item.moveChoice ? renderMoveChoice(item) : '') +
    (canAct
      ? '<div class="actions">' +
        // **押した結果が何になるかで呼び名が変わる**（設計書6.35.2）。
        // 設定資料は「反映する」だが、伏線の候補は「登録」、
        // 回収の候補は「回収済みにする」である
        // 足される値を全部落としたら押せなくする（何も足さない反映は、
        // 見送ると同じ）。押せないだけで、見送る道は残す
        '<button data-action="apply" data-id="' + item.id + '"' +
        (canApplyRecordUpdate(item) ? '' : ' disabled') + '>' +
        escapeHtml(item.applyLabel || '反映する') + '</button>' +
        '<button class="secondary" data-action="dismiss" data-id="' + item.id + '">見送る</button>' +
        '</div>'
      : '') +
    '</div>'
  );
}

/**
 * 移す案の移し先（語り手の取り違え。設計書6.5.12、0.102.3）。
 *
 * **選びは ✕ の印と同じ集合に「moveTo:」の頭で入れる。** 1件ずつの「反映する」も
 * 「まとめて適用」も、その集合をそのまま送るので、どちらの道でも選んだ移し先が届く。
 * 描き直し（✕ を押したとき）でも集合から選びを戻すので、選んだものが消えない。
 * 名指しできた案は、その人を最初から選んでおく（作者が選び直せる）。
 */
const MOVE_PREFIX = 'moveTo:';
const MOVE_REMOVE_ONLY = '-';

/** その行で選んである移し先（「外すだけ」は '-'）。選んでいなければ null */
function moveChoiceOf(id) {
  let found = null;
  dropSetOf(id).forEach(function (key) {
    if (key.indexOf(MOVE_PREFIX) === 0) found = key.slice(MOVE_PREFIX.length);
  });
  return found;
}

function setMoveChoice(id, value) {
  const set = dropSetOf(id);
  Array.from(set).forEach(function (key) {
    if (key.indexOf(MOVE_PREFIX) === 0) set.delete(key);
  });
  if (value) set.add(MOVE_PREFIX + value);
}

function renderMoveChoice(item) {
  if (moveChoiceOf(item.id) === null && item.moveChoice.selected) {
    setMoveChoice(item.id, item.moveChoice.selected);
  }
  const chosen = moveChoiceOf(item.id);
  const option = function (value, label) {
    return '<option value="' + escapeHtml(value) + '"' +
      (chosen === value ? ' selected' : '') + '>' + escapeHtml(label) + '</option>';
  };
  return '<div class="move-choice"><label>移し先 <select data-move-for="' +
    escapeHtml(item.id) + '">' +
    (chosen === null ? '<option value="" selected disabled>（選んでください）</option>' : '') +
    item.moveChoice.options.map(function (entry) {
      return option(entry.id, entry.name);
    }).join('') +
    option(MOVE_REMOVE_ONLY, '外すだけ（どこへも移さない）') +
    '</select></label></div>';
}

// 外から置かれた指摘の札（2026-10-01）。中のAIの指摘には何も出さない
function renderOriginBadge(item) {
  return item.originLabel
    ? '<span class="badge origin" title="拡張機能の外のAIが置いた指摘です">' + escapeHtml(item.originLabel) + '</span>'
    : '';
}

function renderOriginNote(item) {
  return item.originNote
    ? '<div class="origin-note">' + escapeHtml(item.originNote) + '</div>'
    : '';
}

function renderContradiction(item) {
  const classes = ['issue', 'contradiction'];
  if (item.confidence === 'low') classes.push('low');
  // ［これは意図的］の行は退けた扱いだが、外さず灰色で残す（設計書6.88.8）
  if (item.status === 'dismissed' && !item.fixedMark) classes.push('dismissed');
  // 再チェックで解消が確かめられたものは、見送ったものと同じく一覧から外す。
  // 本文は既に作者が直しており、この行にもう作業は残っていない。
  // **直した印の行は外さず灰色で残す**（設計書6.96.5。2026-12-06）
  if (item.fixedMark) classes.push('fixed');
  else if (item.status === 'resolved') classes.push('resolved');

  const canAct = item.status === 'pending';
  const note = item.note
    ? '<div class="note">' + escapeHtml(item.note) + '</div>'
    : '';
  // 再チェックの結果。確かめた結果であって不具合ではないので、赤で出さない
  const recheckNote = item.recheckNote
    ? '<div class="recheck-note">' + escapeHtml(item.recheckNote) + '</div>'
    : '';
  // **再チェック中はこの行の操作を全部止める。** AIの答えは数秒〜数十秒
  // かかる。その間に本文や設定資料を直されると、確かめている最中の本文が変わる
  const disabled = item.busy ? ' disabled' : '';

  return (
    '<div class="' + classes.join(' ') + '">' +
    '<div class="issue-head">' +
    '<span class="location" data-action="jump" data-id="' + item.id + '">' +
    // 本文の行を持たない行（場所の資料を開く行。設計書6.93.9）は行番号を出さない
    (item.headLabel ? escapeHtml(item.headLabel) : escapeHtml(item.fileName) + ' ' + item.line + '行目') + '</span>' +
    '<span class="badge cat">' + escapeHtml(item.category) + '</span>' +
    '<span class="badge ' + item.confidence + '">' + CONFIDENCE_LABEL[item.confidence] + '</span>' +
    renderOriginBadge(item) +
    // **片付いた理由は1つではない**（設計書6.35.4）。伏線として登録した
    // ものは「見送りました」ではない。理由が添えてあればそちらを出す
    (item.status === 'dismissed' && !item.fixedMark
      ? '<span class="reason">' + escapeHtml(item.dismissReason || STATUS_LABEL.dismissed) + '</span>'
      : '') +
    (item.fixedMark
      ? '<span class="reason">' + (item.fixedMark === 'intentional' ? '意図的' : FIXED_LABEL) + '</span>'
      : '') +
    '</div>' +
    // **説明はひと塊にして、そこだけスクロールさせる。** 4行の説明で
    // ボタン列が枠の下へ押し出され、「ボタンが無い」に見えていた
    // （作者の指摘、2026-09-06）。畳まないのは、読まずに押されないため
    '<div class="details">' +
    '<div class="quote">' + escapeHtml(item.excerpt) + '</div>' +
    '<div class="compare">' +
    // **中身の無い側は、見出しごと出さない。** 置き場から戻した指摘
    // （設計書6.96.4）は、並べる2つに分けずに1文で残してあるので
    // 片側が空になる。見出しだけが浮くと、読めない何かが欠けたように見える
    (item.settingSays
      ? '<div><span class="side">' + escapeHtml(item.leftLabel || '設定では') + '</span>' + escapeHtml(item.settingSays) + '</div>'
      : '') +
    (item.textSays
      ? '<div><span class="side">' + escapeHtml(item.rightLabel || '本文では') + '</span>' + escapeHtml(item.textSays) + '</div>'
      : '') +
    '</div>' +
    note +
    renderOriginNote(item) +
    recheckNote +
    '</div>' +
    (canAct
      ? '<div class="actions">' +
        // **飛び先に合った名前を出す。** 単話プロットの検査（P-27）は
        // 本文を見ていないので、押すと開くのは単話プロットである
        '<button data-action="jump" data-id="' + item.id + '"' + disabled + '>' + escapeHtml(item.jumpLabel || '本文を見る') + '</button>' +
        // 照らす相手が無い指摘（P-27）では、このボタンごと出さない
        (item.openTarget === 'none'
          ? ''
          : '<button class="secondary" data-action="openSettings" data-id="' + item.id + '"' + disabled + '>' + escapeHtml(item.openLabel || (item.openTarget === 'plot' ? 'プロットを見る' : '設定資料を見る')) + '</button>') +
        '<button class="secondary" data-action="dismiss" data-id="' + item.id + '"' + disabled + '>見送る</button>' +
        // 事実の照合の行だけ（設計書6.88.8）。次の検知からこの食い違いを出さない
        (item.fact
          ? '<button class="secondary" data-action="markIntentional" data-id="' + item.id + '" title="この食い違いを意図的なものとして登録し、次の検知から出しません（本文は変わりません）"' + disabled + '>これは意図的</button>'
          : '') +
        // **矛盾ではなく伏線だった、という道**（設計書6.35.4）。
        // 矛盾検知は「意図した違和感」も食い違いとして拾うので、
        // そこから伏線の台帳へ移せるようにする。プロット逸脱には出ない
        (item.canRegisterForeshadow
          ? '<button class="secondary" data-action="registerForeshadow" data-id="' + item.id + '"' + disabled + '>伏線として登録</button>'
          : '') +
        // **本文を直したあと、食い違いが残っているかを確かめる**（作者の依頼、
        // 2026-08-27）。矛盾には修正案が無いので、直したかどうかは
        // 作者の手元でしか分からない
        (item.canRecheck
          // **「本文を」に限る。** 設定資料のほうを直した場合、本文は
          // 変わっていないので「本文が変わっていません」と返る（引用照合が
          // 本文だけを見るため）。できないことを謳うと、直したのに
          // 直っていないと言われた形になる。設定側の解決を見るには
          // 再チェックへ現在の設定を添える改修（P-23の変更）が要る
          ? '<button class="secondary" data-action="recheck" data-id="' + item.id + '"' + disabled + '>' +
            (item.busy ? '再チェック中…' : '再チェック') + '</button>'
          : '') +
        // **引いた文の外や設定資料の側を直したら、作者が押して灰色にする**
        // （作者の選んだ形 2026-12-06。照らし直しは引いた文しか見られない）
        '<button class="secondary" data-action="markFixed" data-id="' + item.id + '"' + disabled + '>直した</button>' +
        '</div>'
      : '') +
    (item.fixedMark ? renderFixedActions(item, disabled) : '') +
    '</div>'
  );
}

/**
 * 片側（消える側か、足す側か）を組み立て、違うところだけを塗る。
 *
 * 区間分けは拡張機能側（core/inlineDiff.ts）で済ませてある。ここは
 * 受け取ったものを組み立てるだけにして、判断を持たせない。
 * **添えられていなければ、まるごと出す**（古い作りへ素直に落ちる）。
 *
 * @param side 'from' なら消える側、'to' なら足す側
 */
function diffSide(segments, side, fallback) {
  if (!segments || segments.length === 0) return escapeHtml(fallback);

  let out = '';
  for (const segment of segments) {
    const text = escapeHtml(segment.text);
    if (segment.kind === 'equal') {
      out += text;
    } else if (segment.kind === 'removed' && side === 'from') {
      out += '<mark class="del">' + text + '</mark>';
    } else if (segment.kind === 'added' && side === 'to') {
      out += '<mark class="ins">' + text + '</mark>';
    }
  }
  return out;
}

/** 本文の置き換え。短いので、矢印で1行に並べる */
function renderDiff(item) {
  return '<span class="from">' + diffSide(item.diff, 'from', item.target) + '</span> → ' +
    '<span class="to">' + diffSide(item.diff, 'to', item.suggestion) + '</span>' +
    // 同じ行に同じ見た目の指摘が並ぶときだけ付く「この行の何番目か」
    (item.ordinalLabel ? '<span class="reason">' + escapeHtml(item.ordinalLabel) + '</span>' : '');
}

function renderItem(item) {
  // 矛盾は形が違う。並べるものが「置き換え」ではなく「食い違い」である
  if (item.excerpt !== undefined) return renderContradiction(item);
  // バックアップとの違いも形が違う。1行の中の置き換えではなく、行ごとの置き換え
  if (item.lineBlock) return renderBlock(item);
  // 設定資料の更新も形が違う。行と文字ではなくレコードと項目である
  if (item.changes !== undefined) return renderRecordUpdate(item);

  const classes = ['issue'];
  if (item.confidence === 'low') classes.push('low');
  if (item.status === 'applied') classes.push('applied');
  if (item.status === 'dismissed') classes.push('dismissed');
  // 本文で直された行は外さず灰色で残す（設計書6.96.5。2026-12-06）
  if (item.fixedMark) classes.push('fixed');
  else if (item.status === 'resolved') classes.push('resolved');

  // **修正案の無い指摘がある**（推敲）。長すぎる文をどう割るかは
  // 文体の書き換えになるので、直し方は作者が決める。
  // 押しても何も起きないボタンを出さない
  const hasFix = Boolean(item.suggestion);
  // **編集者の「意見だけ」の提案**（直した案が空。作者の指示 2026-11-01）。
  // 直し方は作者が決めるので［適用］は出さず、［読んだ］で片づけられるようにする
  const opinion = Boolean(item.proposalId) && !hasFix;
  const canAct = item.status === 'pending' || item.status === 'failed';
  // 意見を読んだものは「適用済み」と書かない（本文には何も当てていない）
  const statusLabel = item.fixedMark
    ? FIXED_LABEL
    : opinion && item.status === 'applied' ? '読みました' : STATUS_LABEL[item.status];
  const statusText = statusLabel
    ? '<span class="reason">' + statusLabel + '</span>'
    : '';
  const statusDetail = item.statusDetail
    ? '<div class="status-detail">' + escapeHtml(item.statusDetail) + '</div>'
    : '';
  // 再チェックの結果。確かめた結果であって不具合ではないので、赤で出さない
  const recheckNote = item.recheckNote
    ? '<div class="recheck-note">' + escapeHtml(item.recheckNote) + '</div>'
    : '';
  // AIに訊いた答え（設計書6.73）。**助言であって、本文には何もしていない**
  const adviceNote = item.adviceNote
    ? '<div class="advice-note">' + escapeHtml(item.adviceNote) + '</div>'
    : '';
  // **AIに問い合わせている間も、この行の操作を全部止める。** 答えを待つ間に
  // 「適用」を押されると、どちらに揃えるかを訊いている最中の本文が変わる
  const disabled = (item.busy || item.askingAdvice) ? ' disabled' : '';

  // 「冗長」の一語だけでは、何と何の話なのか分からない。説明を添える
  const explain = [item.reason, item.detail].filter(Boolean).join('：');

  // **原文をもう一度出さない。**
  //
  // 誤字脱字は、直す語（target）が行の一部なので、行まるごと（original）を
  // 添えると前後が分かって役に立つ。**推敲は一文まるごとが target** なので、
  // 同じ文が差分のすぐ下にもう一度並んでいた（2026-08-22、作者の指摘）。
  // 前後を足せるときだけ足す
  const addsContext = item.original && item.original !== item.target;

  const body = hasFix
    ? '<div class="diff">' + renderDiff(item) + '</div>' +
      '<div class="reason">' +
      (addsContext ? escapeHtml(item.original) + '（' + escapeHtml(explain) + '）'
                   : escapeHtml(explain)) +
      '</div>'
    : '<div class="quote">' + escapeHtml(item.original) + '</div>' +
      '<div class="reason">' + escapeHtml(explain) +
      (opinion ? '（編集者の意見です。本文は変わりません）' : '（直し方は作者が決めてください）') +
      '</div>';

  return (
    '<div class="' + classes.join(' ') + '">' +
    '<div class="issue-head">' +
    '<span class="location" data-action="jump" data-id="' + item.id + '">' +
    escapeHtml(item.fileName) + ' ' + item.line + '行目</span>' +
    '<span class="badge ' + item.confidence + '">' + CONFIDENCE_LABEL[item.confidence] + '</span>' +
    renderOriginBadge(item) +
    statusText +
    '</div>' +
    body +
    renderOriginNote(item) +
    statusDetail +
    recheckNote +
    adviceNote +
    (canAct
      ? '<div class="actions">' +
        (hasFix
          ? '<button data-action="apply" data-id="' + item.id + '"' + disabled + '>適用</button>'
          : (opinion
              ? '<button data-action="apply" data-id="' + item.id + '" title="意見を読んだ印を付けて片づけます（本文は変わりません）"' + disabled + '>読んだ</button>'
              : '') +
            '<button' + (opinion ? ' class="secondary"' : '') + ' data-action="jump" data-id="' + item.id + '"' + disabled + '>本文を見る</button>') +
        '<button class="secondary" data-action="dismiss" data-id="' + item.id + '"' + disabled + '>見送る</button>' +
        // 異字同訓（設計書6.9.4）は「今後直さない」の代わりに［この字で通す］を出す。
        // 「今後直さない」は語の部分一致で誤字脱字・推敲・表記ゆれにも効くので、
        // 字を1つ通すだけの判断には広すぎる。どちらも取り消しにくいので隣から離す
        (item.ijiDokun
          ? '<button class="secondary keep-word" data-action="keepIjiDokunKanji" data-id="' + item.id + '" title="この作品では、この字への提案を今後出しません"' + disabled + '>この字で通す</button>'
          : canKeep(item)
            // **隣から離して置く**（.keep-word）。取り消しにくい判断なので、
            // 「見送る」と同じ間隔で並べない
            ? '<button class="secondary keep-word" data-action="keepWord" data-id="' + item.id + '" title="この語を今後どの話でも指摘しません"' + disabled + '>今後直さない</button>'
            : '') +
        // **どちらに揃えるかは、機械には決められない**（設計書6.73）。
        // 揺れの組の材料を持っている指摘（表記ゆれ）にだけ出す。
        // 答えは下に出るだけで、本文は書き換わらない
        (item.notation
          ? '<button class="secondary" data-action="askNotation" data-id="' + item.id + '" title="どちらの表記に統一するとよいかをAIに問い合わせます（本文は書き換わりません）"' + disabled + '>' +
            (item.askingAdvice ? 'AIに問い合わせ中…' : 'AIに訊く') + '</button>'
          : '') +
        // **本文を手で書き直したあと、解消したかを確かめる**（作者の依頼）。
        // 修正案の有無を問わず出す——誤字脱字でも「そうじゃない」直し方を
        // することがあり、そのときも解消したかどうかは知りたい
        (item.canRecheck
          ? '<button class="secondary" data-action="recheck" data-id="' + item.id + '"' + disabled + '>' +
            (item.busy ? '再チェック中…' : '再チェック') + '</button>'
          : '') +
        '</div>'
      : '') +
    // **適用したあとに気が変わることがある**（作者の指摘）。
    // 直した箇所を、元の語へ戻せるようにする
    // 意見だけの提案は本文を変えていないので、戻すものが無い
    (item.status === 'applied' && !opinion
      ? '<div class="actions">' +
        '<button class="secondary" data-action="undo" data-id="' + item.id + '">戻す</button>' +
        '</div>'
      : '') +
    (item.fixedMark ? renderFixedActions(item, disabled) : '') +
    '</div>'
  );
}

/**
 * バックアップとの違い1か所（設計書6.99.7）。
 *
 * **確信度は出さない。** 機械の見立てではなく、2つの原稿の違いそのもので
 * ある。押せるのは「バックアップを採る」「見送る」と、採ったあとの
 * 「手元の文に戻す」だけ（再チェックも「今後直さない」も、この形には意味が無い）。
 */
function renderBlock(item) {
  const block = item.lineBlock;
  const classes = ['issue', 'block'];
  if (item.status === 'applied') classes.push('applied');
  if (item.status === 'dismissed') classes.push('dismissed');
  const canAct = item.status === 'pending' || item.status === 'failed';
  const statusText = item.status === 'applied'
    ? '<span class="reason">バックアップを採りました</span>'
    : item.status === 'failed' ? '<span class="reason">' + STATUS_LABEL.failed + '</span>' : '';
  const statusDetail = item.statusDetail
    ? '<div class="status-detail">' + escapeHtml(item.statusDetail) + '</div>'
    : '';
  // 1行を1行へ置き換えるときだけ、違うところを塗る（拡張機能側で区間分け済み）
  const single = item.diff && block.local.length === 1 && block.replacement.length === 1;
  const side = (kind, label, lines, diffKind) =>
    '<div class="block-side ' + kind + '"><div class="side-label">' + label + '</div>' +
    '<div class="lines">' +
    (lines.length === 0
      ? '<span class="none">（行なし）</span>'
      : single ? diffSide(item.diff, diffKind, lines[0])
               : lines.map((line) => escapeHtml(line)).join('\\n')) +
    '</div></div>';
  return (
    '<div class="' + classes.join(' ') + '">' +
    '<div class="issue-head">' +
    '<span class="location" data-action="jump" data-id="' + item.id + '">' +
    escapeHtml(item.fileName) + ' ' + item.line + '行目</span>' +
    '<span class="reason">' + escapeHtml(item.reason) + '</span>' +
    statusText +
    '</div>' +
    side('local', '手元', block.local, 'from') +
    side('backup', 'バックアップ', block.replacement, 'to') +
    '<div class="reason">' + escapeHtml(item.detail || '') + '</div>' +
    statusDetail +
    (canAct
      ? '<div class="actions">' +
        '<button data-action="apply" data-id="' + item.id + '" title="この1か所だけ、原稿をバックアップの文にします">バックアップを採る</button>' +
        '<button class="secondary" data-action="dismiss" data-id="' + item.id + '" title="原稿はこのままにします（バックアップの文は採りません）">見送る</button>' +
        '</div>'
      : '') +
    (item.status === 'applied'
      ? '<div class="actions">' +
        '<button class="secondary" data-action="undo" data-id="' + item.id + '" title="バックアップを採ったのを取り消し、原稿をこの1か所だけ手元の文へ戻します">手元の文に戻す</button>' +
        '</div>'
      : '') +
    '</div>'
  );
}

// **方言や口癖は、指摘を見たその場で守れるのがいちばん自然。**
// 語として登録できる長さのときだけ出す（推敲は一文まるごとを指すので出ない）
function canKeep(item) {
  const word = (item.target || '').trim();
  return word.length >= 2 && word.length <= 20;
}

/**
 * 直前に表示していた一覧の主（作品id＋分類）。
 *
 * **同じ一覧の描き直しでは、読んでいた位置を保つ**（0.22.24の積み残し）。
 * 別作品の結果が届く・1件適用する、のたびに全体を描き直すため、
 * そのままだと読んでいた位置が先頭へ戻ってしまう。
 * 別の作品・分類へ切り替わったときは先頭へ戻す（別の一覧を
 * 途中から見せられても、どこを見ているのか分からない）。
 */
let lastListKey = '';

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message.type === 'running') {
    runningState = {
      label: message.label || '検知',
      done: message.done || 0,
      total: message.total || 0,
      unit: message.unit || 'チャンク',
      // 処理済みで飛ばした数。分母がそのぶん小さくなっている断り
      skipped: message.skipped || 0,
      // 残り時間の見当。まだ言えないうちは空文字（設計書6.8.19）
      remaining: message.remaining || '',
      // 表示中の作品の検知なら空。別の作品なら題名が入る
      workTitle: message.workTitle || '',
    };
    paintRunning();
    return;
  }
  if (message.type === 'runningDone') {
    runningState = null;
    paintRunning();
    return;
  }
  if (message.type === 'focusRow') {
    // **ほかの画面から、この行を示す**（場所の略図の赤い線から。設計書6.93.10）。
    // 番号に記号が入るので、属性の選び方ではなく1つずつ比べて探す
    const head = Array.from(document.querySelectorAll('.location[data-id]'))
      .find((node) => node.getAttribute('data-id') === message.id);
    const row = head ? head.closest('.issue') : null;
    if (row) {
      row.scrollIntoView({ block: 'center' });
      row.classList.add('focused');
      setTimeout(() => row.classList.remove('focused'), 2000);
    }
    return;
  }
  if (message.type === 'issues') {
    // **結果が届いたら、進み具合は消す。** 走り終えているのに数字が
    // 残っていると、まだ動いているように見える
    runningState = null;
    const listKey = (message.workId || '') + '/' + (message.category || '');
    const keepScroll = listKey === lastListKey;
    const scrollY = window.scrollY;
    lastListKey = listKey;
    // 見出しは検知の種類で変わる（誤字脱字／表記ゆれ）
    document.getElementById('category').textContent = message.category || '誤字脱字';
    // 矛盾には「まとめて適用」が無い。どちらが正しいか決められないため
    applyAllEl.style.display = message.canApplyAll === false ? 'none' : '';
    // 外部AIから来た未判断の案があるときだけ出す
    approveExternalEl.style.display = message.canApproveExternal ? '' : 'none';
    // 空の分類に「空にする」を出しても押すものが無い
    clearEl.style.display = message.items.length > 0 ? '' : 'none';
    renderWorks(message.works);
    renderTabs(message.categories);
    shownSource = { workId: message.workId, category: message.category };
    render(message.workTitle, message.items);
    renderApplied(message.applied, message.appliedTitle);
    // 描き直しが終わってから戻す（先に戻すと、描き直しで打ち消される）
    window.scrollTo(0, keepScroll ? scrollY : 0);
  }
});

/*
  **「準備できた」と伝える**（0.45.2、設計書6.11.6）。

  この面は作者の知らないところで組み直される（窓の大きさを変える、
  下段のタブを行き来する）。組み直されると script は最初から走り直し、
  画面は空に戻るが、**組み直しの直前・直後に送られた中身は、聞く人が
  いないまま捨てられる**。窓を元の大きさに戻すと分類タブの行がまるごと
  消え、印だけが前の数のまま残っていたのはこれである（実機、2026-09-11）。

  聞ける状態になってから声をかけ、送り直してもらう。**いちばん最後に
  置く**——これより上で組み立てに失敗していたら、送ってもらっても
  受け取れない。
*/
vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}
