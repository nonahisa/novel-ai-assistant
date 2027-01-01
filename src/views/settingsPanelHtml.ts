import { TERM_COLORS } from "../core/termColors";
import { reportFocusWithoutPointerScript } from "./focusReportScript";
import {
  settingsEditBarMarkup,
  settingsReaderMarkup,
  settingsReaderScript,
  settingsReaderStyles,
} from "./settingsReader";

/**
 * 設定資料パネルの中身（HTML / CSS / スクリプト）。
 *
 * 値はすべて postMessage で渡し、HTMLへ文字列として埋め込まない。
 * 作品には作者が書いた任意の文字列が入るため、
 * 埋め込むと引用符ひとつで画面が壊れる。
 *
 * 色はVS Codeのテーマ変数を使う。作者のテーマに合わせるため。
 * **例外は用語の色分け**（`core/termColors.ts`）。本文で人物が何色に
 * 見えるかはテーマ変数では表せないので、そこだけ16進を差し込む。
 */

/**
 * タブの色分け（作者の指示、2026-08-28）。
 *
 * 原稿エディタの下段に出していた凡例（■登場人物 ■場所 …）を外した
 * 代わりに、**設定資料パネルのタブを本文と同じ色にする。** 色の意味は
 * 「そのタブの種類の色」として画面から読み取れる。
 *
 * VS Code の WebView は body に `vscode-light` / `vscode-dark` /
 * `vscode-high-contrast` を付ける。**明るいほうを既定に置き、暗いテーマ
 * だけを上書きする**——class が付かない場面でも色が消えないようにする。
 * 高コントラストは暗いほうに寄せる（`termHighlight.ts` の扱いと同じ）。
 */
function termColorStyles(): string {
  const light = Object.entries(TERM_COLORS)
    .map(([kind, color]) => `  --novelai-${kind}: ${color.light};`)
    .join("\n");
  const dark = Object.entries(TERM_COLORS)
    .map(([kind, color]) => `  --novelai-${kind}: ${color.dark};`)
    .join("\n");
  const tabs = Object.keys(TERM_COLORS)
    .map(
      (kind) =>
        `#tabs button[data-kind="${kind}"] { color: var(--novelai-${kind}); }`
    )
    .join("\n");
  return `:root {
${light}
}
body.vscode-dark, body.vscode-high-contrast {
${dark}
}
/* **色を付けるのはタブ名の文字色**（本文の用語と同じ表し方に揃える）。
   作品情報・世界観は本文の色分けに無いので、色を付けない。

   選んでいるタブも色は変えない。**選択の印（下の線と太字）と種類の印
   （色）は別のもの**で、選択のときだけ色を消すと、いま見ている種類が
   何色なのか分からなくなる。色は明暗どちらのテーマでも読める濃さを
   選んであるので、太字にしても沈まない */
${tabs}`;
}

export function buildSettingsPanelHtml(nonce: string, cspSource: string): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>設定資料</title>
<style nonce="${nonce}">
* { box-sizing: border-box; }
/*
 * 画面全体をページごとスクロールさせない。
 *
 * 以前は #layout に 100vh を与えたうえで #status をその下に置いていたため、
 * 合計が画面より高くなり、ページ全体が縦にずれていた。
 * タブや一覧が上へ隠れるうえ、下端の入力欄を押すと同時に画面が動いて
 * 狙った場所に当たらないことがある。
 * スクロールするのは中身（#detail と一覧）だけにする。
 */
body {
  margin: 0;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  color: var(--vscode-foreground);
  background: var(--vscode-editor-background);
}
/* min-height: 0 が無いと、中身の高さに引きずられて縮まなくなる */
#layout { display: flex; flex: 1; min-height: 0; }
#sidebar {
  width: 260px;
  min-width: 200px;
  border-right: 1px solid var(--vscode-panel-border);
  display: flex;
  flex-direction: column;
}
/*
 * 一覧は畳めるようにする（作者の要望、2026-08-16）。
 * 種類が6つになってタブが詰まり、資料そのものを読む幅も狭かった。
 * 畳むと右側が全幅になる。
 */
body.collapsed #sidebar { display: none; }
#sidebar-toggle {
  border: none;
  background: transparent;
  color: var(--vscode-foreground);
  cursor: pointer;
  padding: 6px 8px;
  font-size: 12px;
  text-align: left;
  opacity: 0.85;
}
#sidebar-toggle:hover { opacity: 1; background: var(--vscode-list-hoverBackground); }
/* 畳んでいるときの戻すボタン。詳細の左上に小さく出す */
#reopen { display: none; }
body.collapsed #reopen { display: block; }
/*
 * **タブは折り返す。** 6種類を1行へ押し込むと1つ40字幅ほどになり、
 * 「登場人／物(84)」のように語の途中で改行されていた（実機で発覚）。
 */
#tabs {
  display: flex;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--vscode-panel-border);
}
#tabs button {
  flex: 1 1 auto;
  min-width: 78px;
  padding: 6px 4px;
  border: none;
  background: transparent;
  color: var(--vscode-foreground);
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
}
#tabs button.active {
  border-bottom: 2px solid var(--vscode-focusBorder);
  font-weight: bold;
}
${termColorStyles()}
/*
 * 幅は margin のぶんを引く。下の input 全般の width: 100% をそのまま受けると、
 * box-sizing: border-box は margin を含まないため、右へ 16px はみ出す
 * （作者の報告、2026-08-27）。
 */
#search { margin: 8px; padding: 4px 6px; width: calc(100% - 16px); }
/*
 * 入力欄は必ず枠線を見せる。
 *
 * --vscode-input-border はテーマによっては定義されておらず、
 * 明るいテーマでは「白地に透明の枠」＝ただの余白にしか見えなくなる。
 * 実際に「入力フォームと分からない」という報告があった。
 * 定義があればそれを使い、無ければパネルの境界線で代用する。
 */
input, textarea, select {
  width: 100%;
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
  /* 角を丸くする（作者の依頼、2026-08-28。入力欄すべて）。
     前はここに 2px があり、後から足した 4px が後勝ちで負けていた */
  border-radius: 4px;
  padding: 4px 6px;
  font-family: inherit;
  font-size: inherit;
}
/* 今どこに書いているかが分かるようにする */
input:focus, textarea:focus, select:focus {
  outline: none;
  border-color: var(--vscode-focusBorder);
}
/* 高さを中身に合わせて広げる欄があるので、下限は小さくしておく */
textarea { resize: vertical; min-height: 32px; }
#list { flex: 1; overflow-y: auto; }
/*
 * 一覧の下に置く操作。**いま選んでいる1件ではなく、資料ぜんぶに効く**ので、
 * 一覧の中へ混ぜず、区切って下に据える
 */
#tidy { display: none; }
body.tidying #tidy { display: block; }
body.tidying #tabs, body.tidying #search, body.tidying #tidy-open { display: none; }
#tidy h3 { margin: 4px 10px 8px; border: none; }
#tidy-open, #tidy-close {
  border: none;
  background: none;
  color: var(--vscode-foreground);
  padding: 7px 10px;
  text-align: left;
  cursor: pointer;
  font: inherit;
}
#tidy-open { border-top: 1px solid var(--vscode-panel-border); }
#tidy-open:hover, #tidy-close:hover { background: var(--vscode-list-hoverBackground); }
#apply-ruby {
  margin: 6px 8px 8px;
  padding: 4px 8px;
  border: none;
  border-radius: 2px;
  cursor: pointer;
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
  font-size: inherit;
}
#apply-ruby:hover { background: var(--vscode-button-secondaryHoverBackground); }
/* 反映待ちの更新の入口。hidden 属性を display で打ち消さないよう、出すときだけ flex にする */
#duplicate-ids:not([hidden]),
#pending-updates:not([hidden]) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 6px 8px;
  padding: 6px 8px;
  border-radius: 4px;
  background: var(--vscode-inputValidation-infoBackground, var(--vscode-editorWidget-background));
  border: 1px solid var(--vscode-inputValidation-infoBorder, var(--vscode-focusBorder));
}
#duplicate-ids-open,
#pending-updates-open {
  padding: 2px 8px;
  border: none;
  border-radius: 2px;
  cursor: pointer;
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
  font-size: inherit;
}
#duplicate-ids-open:hover,
#pending-updates-open:hover { background: var(--vscode-button-hoverBackground); }
/*
  重複の候補（設計書6.5.4。作者の依頼 2026-10-19 夜）。登場人物の一覧の上に置く。
  一覧の行と見分けが付くよう、枠で囲んで地の色を変える
*/
#list .merge-block {
  margin: 6px 8px 8px;
  padding: 6px 8px;
  border-radius: 4px;
  border: 1px solid var(--vscode-inputValidation-warningBorder, var(--vscode-focusBorder));
  background: var(--vscode-editorWidget-background);
}
#list .merge-title { font-size: 12px; font-weight: bold; margin-bottom: 4px; }
#list .merge-card {
  padding: 6px 0;
  border-top: 1px solid var(--vscode-panel-border);
}
#list .merge-card:first-of-type { border-top: none; }
#list .merge-names { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
/* 名前は押すと中身が開く。見比べるための口なので、押せると分かる形にする */
#list .merge-name {
  border: none;
  background: none;
  padding: 0;
  color: var(--vscode-textLink-foreground);
  text-decoration: underline;
  cursor: pointer;
  font-size: inherit;
  font-family: inherit;
}
#list .merge-ask { font-size: 12px; margin-bottom: 4px; }
#list .merge-person { display: flex; gap: 6px; align-items: baseline; margin: 2px 0; }
#list .merge-person input { flex: none; width: auto; margin: 0; }
#list .merge-person .merge-name { text-align: left; font-size: 12px; }
#list .merge-chapters { font-size: 11px; opacity: 0.75; white-space: nowrap; margin-left: auto; }
#list .merge-keep { display: block; font-size: 11px; margin: 4px 0; }
#list .merge-keep select {
  max-width: 100%;
  font-size: 11px;
  background: var(--vscode-dropdown-background);
  color: var(--vscode-dropdown-foreground);
  border: 1px solid var(--vscode-dropdown-border);
}
#list .merge-reason { font-size: 11px; opacity: 0.75; margin: 2px 0 4px; }
/* ボタンは折り返す（一覧の幅は260pxほどしかない） */
#list .merge-actions { display: flex; flex-wrap: wrap; gap: 4px; }
#list .merge-actions button {
  padding: 2px 8px;
  border: none;
  border-radius: 2px;
  cursor: pointer;
  font-size: 11px;
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
}
#list .merge-actions button:hover:enabled { background: var(--vscode-button-secondaryHoverBackground); }
#list .merge-actions button:disabled { opacity: 0.5; cursor: default; }
#list .merge-refusal { font-size: 11px; opacity: 0.75; }
/* 押した直後の帯。何をしたかと戻す道。次の操作で入れ替わる */
#list .merge-band {
  margin: 6px 8px;
  padding: 6px 8px;
  border-radius: 4px;
  font-size: 12px;
  background: var(--vscode-inputValidation-infoBackground, var(--vscode-editorWidget-background));
  border: 1px solid var(--vscode-inputValidation-infoBorder, var(--vscode-focusBorder));
}
#list .merge-band button {
  margin-top: 4px;
  padding: 1px 8px;
  border: none;
  border-radius: 2px;
  cursor: pointer;
  font-size: 11px;
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
}
#list .item {
  padding: 6px 10px;
  cursor: pointer;
  border-left: 3px solid transparent;
}
#list .item:hover { background: var(--vscode-list-hoverBackground); }
#list .item.selected {
  background: var(--vscode-list-activeSelectionBackground);
  color: var(--vscode-list-activeSelectionForeground);
  border-left-color: var(--vscode-focusBorder);
}
#list .item .kept { opacity: 1; color: var(--vscode-editorWarning-foreground); }
#list .item .sub {
  font-size: 11px;
  opacity: 0.7;
}
/* モブ・集団の区切り。一覧の一部だと分かる程度に控えめにする */
#list .group {
  padding: 6px 10px;
  margin-top: 4px;
  font-size: 11px;
  opacity: 0.75;
  border-top: 1px solid var(--vscode-panel-border);
  user-select: none;
}
#list .group.clickable { cursor: pointer; }
/* 世界観のまとまり（設計書6.5.14）。見出しと、その下に1段下げた項目 */
#list .world-group { display: flex; gap: 6px; align-items: baseline; }
#list .world-group .world-heading { flex: 1; font-size: 12px; }
#list .world-group button { border: none; background: none; padding: 0; cursor: pointer; font-size: 11px; color: var(--vscode-textLink-foreground); }
#list .item.in-group { padding-left: 24px; }
#list .world-title { display: flex; justify-content: space-between; cursor: pointer; user-select: none; }
#list .world-card input.world-name {
  width: 100%;
  box-sizing: border-box;
  font-size: 12px;
  padding: 2px 4px;
  background: var(--vscode-input-background);
  color: var(--vscode-input-foreground);
  border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
}
#list .group.clickable:hover { background: var(--vscode-list-hoverBackground); }
/* チェックボックスの項目。入力欄と違い、ラベルを右に置く */
.field.check { display: flex; align-items: center; gap: 6px; }
.field.check input { width: auto; }
.field.check label { margin: 0; }
#detail { flex: 1; overflow-y: auto; padding: 16px 20px; }
h2 { margin: 0 0 4px; font-size: 18px; }
/* 編集の区分（設計書6.125）。隠すだけで、欄は残す */
.record-head { display: flex; align-items: center; gap: 10px; max-width: 760px; }
.record-head h2 { flex: 1; min-width: 0; }
.section-tabs { display: flex; flex-wrap: wrap; margin: 6px 0 14px; max-width: 760px; border-bottom: 1px solid var(--vscode-panel-border); }
.section-tab {
  border: none;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--vscode-foreground);
  padding: 4px 12px;
  cursor: pointer;
  font: inherit;
}
.section-tab.active { border-bottom-color: var(--vscode-focusBorder); font-weight: bold; }
.section-tab:focus-visible, summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
.section-tab.news::after { content: "（答えあり）"; color: var(--vscode-editorWarning-foreground); }
.pane { display: none; max-width: 760px; }
#detail[data-section="basic"] .pane.basic,
#detail[data-section="check"] .pane.check,
#detail[data-section="ai"] .pane.ai,
#detail[data-section="other"] .pane.other { display: block; }
.pane > h3:first-child { margin-top: 8px; }
/* 保存の帯は「基本」の下に置く。変更が残っているあいだは、ほかの区分でも見せる */
#detail:not([data-section="basic"]) .row.saverow:not(.dirty) { display: none; }
.main-fields { display: flex; flex-wrap: wrap; gap: 0 12px; }
.main-fields .field { flex: 1 1 100%; min-width: 0; }
.main-fields .field.short { flex: 1 1 140px; }
summary { cursor: pointer; }
summary .now { margin-left: 12px; opacity: 0.7; }
.field-fold { border-top: 1px solid var(--vscode-panel-border); padding: 7px 0; }
.field-fold > div { padding: 8px 0 0 16px; }
.field-fold.changed > summary .now::after { content: "（変更あり）"; color: var(--vscode-focusBorder); margin-left: 4px; }
.reference-fold { border-bottom: 1px solid var(--vscode-panel-border); padding: 5px 0; }
.reference-fold .fold-body { padding: 6px 0 4px 16px; }
.check-card { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 8px 12px; margin-bottom: 10px; }
.check-card button, .fold-body button { margin: 4px 4px 0 0; }
.check-card .k, .check-card .v, .fold-body .v { display: block; }
h3 {
  margin: 24px 0 8px;
  font-size: 13px;
  text-transform: none;
  border-bottom: 1px solid var(--vscode-panel-border);
  padding-bottom: 4px;
}
/* 作品情報（紹介文・キャッチコピー・各話あらすじ）。読むための区画 */
.work-body p {
  margin: 0 0 12px;
  white-space: pre-wrap;
  line-height: 1.7;
}
.work-body h3:first-of-type { margin-top: 12px; }
.field { margin-bottom: 10px; }
.field label { display: block; font-size: 12px; opacity: 0.8; margin-bottom: 3px; }
/* 書き換えた項目に印を付ける。**何が保存されるのか**を見えるようにする */
.field.changed > input, .field.changed > textarea, .field.changed > select {
  border-color: var(--vscode-focusBorder);
}
.field.changed > label::after {
  content: "（変更あり）";
  color: var(--vscode-focusBorder);
  margin-left: 4px;
}
/* 項目の下に添える短い説明。改行を活かす（関係欄の「相手側の記録」は1件1行） */
.hint { font-size: 11px; opacity: 0.7; margin: 3px 0 0; white-space: pre-line; }
/*
  別名を選ぶ札（設計書6.5.6）。
  **datalist はChromiumでは何の印も出ない**ので、作者からは
  「ドロップダウンが出ない」としか見えなかった（2026-08-24の指摘）。
  押せるものを、押せる形で並べる。
*/
.chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.chips .chiplabel { font-size: 11px; opacity: 0.7; align-self: center; }
button.chip {
  font-size: 11px;
  padding: 1px 8px;
  border-radius: 10px;
  border: 1px solid var(--vscode-panel-border);
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
  cursor: pointer;
}
button.chip:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.chip.on {
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
}
/*
  保存の帯。**変更があるときだけ下へ貼り付く。**
  人物の項目は10以上あり、名前を直しても保存ボタンが画面の外にあった
*/
.row.saverow.dirty {
  position: sticky;
  /* 詳細の下の余白まで覆う。0 だと、帯の下から欄の字がのぞく */
  bottom: -16px;
  z-index: 5;
  background: var(--vscode-editor-background);
  border-top: 1px solid var(--vscode-focusBorder);
  padding: 8px 0 14px;
  margin-top: 8px;
}
.readonly { font-size: 12px; opacity: 0.85; margin-bottom: 6px; }
.readonly .k { opacity: 0.7; margin-right: 6px; }
/*
  呼び合い（設計書6.92）。
  行が何十と並ぶので、区切りの見出しは本文より控えめにする
*/
.address-group { font-size: 11px; opacity: 0.7; margin: 10px 0 4px; }
.address-line { margin-bottom: 4px; }
/* 要確認の理由。人物名の前に置いて、何が疑わしいのかを先に読ませる */
.address-line .issue {
  display: inline-block;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--vscode-badge-background);
  color: var(--vscode-badge-foreground);
  margin-right: 6px;
}
/* 畳んだ要確認の見出し。件数を出したまま畳む（モブの区画と同じ考え方） */
.address-fold {
  font-size: 12px;
  margin: 12px 0 4px;
  cursor: pointer;
  user-select: none;
  opacity: 0.85;
}
.address-fold:hover { text-decoration: underline; }
button.action {
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
  border: none;
  padding: 5px 12px;
  border-radius: 2px;
  cursor: pointer;
}
button.action:hover { background: var(--vscode-button-hoverBackground); }
/* 上の「重ねたとき」は button.secondary より強い。背景だけが替わると、明るい配色で字が読めない */
button.action.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.action:disabled { opacity: 0.5; cursor: default; }
button.secondary {
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
}
/* 取り下げ。押し間違えると困るので、他のボタンと同じ見た目にしない */
button.danger {
  background: transparent;
  color: var(--vscode-errorForeground);
  border: 1px solid var(--vscode-errorForeground);
}
button.danger:hover {
  background: var(--vscode-inputValidation-errorBackground);
}
.row { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
.note {
  border: 1px solid var(--vscode-panel-border);
  border-radius: 3px;
  padding: 8px 10px;
  margin-bottom: 8px;
}
.note .meta { font-size: 11px; opacity: 0.7; margin-bottom: 4px; }
.note .body { white-space: pre-wrap; }
/* Markdownを整形した部分。改行はタグで表すので pre-wrap を外す */
.rendered { white-space: normal; }
.rendered p { margin: 0 0 8px; }
.rendered p:last-child { margin-bottom: 0; }
.rendered ul { margin: 0 0 8px; padding-left: 20px; }
.rendered li { margin-bottom: 3px; }
.rendered code {
  background: var(--vscode-textCodeBlock-background);
  padding: 1px 4px;
  border-radius: 2px;
}
.draft { border-color: var(--vscode-focusBorder); }
.proposal { border-color: var(--vscode-focusBorder); }
.proposal .field-row {
  border-top: 1px solid var(--vscode-panel-border);
  padding: 8px 0;
}
.proposal .field-row:first-of-type { border-top: none; }
/*
 * 見出しの行。左から チェック → 項目名 → 注意書き の順に詰める。
 *
 * 以前は下の .proposal input がチェックにも効いて幅100%になり、
 * チェックが横いっぱいに広がって項目名が右端へ押し出されていた。
 * 幅の狭いパネルでは項目名が縦書きのように折り返され、
 * どのチェックがどの項目のものか読み取れなかった。
 */
.proposal .head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.proposal .head input[type="checkbox"] {
  width: auto;
  margin: 0;
  flex: 0 0 auto;
}
.proposal .head label {
  font-weight: bold;
  cursor: pointer;
  /* 項目名は折り返さず、左に置く */
  flex: 0 0 auto;
  white-space: nowrap;
}
.proposal .before {
  font-size: 12px;
  opacity: 0.7;
  white-space: pre-wrap;
  margin: 4px 0;
}
.proposal .before .k { opacity: 0.7; margin-right: 4px; }
/* 入力欄は全幅に戻す。字下げすると、幅の狭いパネルで折り返しが増える */
.proposal .field-row textarea, .proposal .field-row > input { width: 100%; }
.proposal .overwrite {
  font-size: 11px;
  color: var(--vscode-notificationsWarningIcon-foreground, #cca700);
}
/* 一括操作の行。項目が多いと下まで送るのが手間になるので上にも置く */
.proposal .bulk {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.draft .banner {
  font-size: 12px;
  margin-bottom: 6px;
  color: var(--vscode-notificationsWarningIcon-foreground, #cca700);
}
.chat-turn { margin-bottom: 10px; }
.chat-turn .who { font-size: 11px; opacity: 0.7; margin-bottom: 2px; }
/*
 * 済んだやり取りは「読むだけ」だと分かる形にする。
 *
 * 以前は作者の発言を「透明の地＋全周の枠線」で描いていたため、
 * 入力欄と見分けが付かなかった（実際に取り違えられた）。
 * 枠で囲わず、地の色と左の帯で示す。
 */
.chat-turn .body {
  white-space: pre-wrap;
  padding: 6px 10px;
  border-radius: 0 3px 3px 0;
  background: var(--vscode-textBlockQuote-background);
  border-left: 3px solid var(--vscode-textBlockQuote-border, var(--vscode-focusBorder));
}
.chat-turn.author .body {
  border-left-color: var(--vscode-panel-border);
  opacity: 0.85;
}
/* 観点を指定しなかった場合の但し書き。作者が書いた文ではないと分かるように */
.chat-turn .body.unspecified { font-style: italic; opacity: 0.7; }
#status {
  padding: 6px 20px;
  font-size: 12px;
  min-height: 26px;
  /* 高さが変わると上の領域が押し上げられるので、縮まないようにする */
  flex: 0 0 auto;
  border-top: 1px solid var(--vscode-panel-border);
}
#status.error { color: var(--vscode-errorForeground); }
.empty { opacity: 0.6; padding: 20px; }
.badge {
  display: inline-block;
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--vscode-badge-background);
  color: var(--vscode-badge-foreground);
  margin-left: 6px;
}
${settingsReaderStyles}
</style>
</head>
<body class="reading">
${settingsEditBarMarkup}
<div id="layout">
  <div id="sidebar">
    <button id="sidebar-toggle" type="button" title="一覧を畳む">◀ 一覧を畳む</button>
    <!--
      同じ番号の資料が2つあるときと、その直しが途中で止まったままのときに出す
      （設計書5.5.5.1）。どのタブの資料でも出すのでタブの上
    -->
    <div id="duplicate-ids" hidden>
      <span id="duplicate-ids-text"></span>
      <button id="duplicate-ids-open" type="button">番号の重なりの修正</button>
    </div>
    <!--
      資料の整理（設計書6.125）。選んでいる1件ではなく、作品の資料ぜんぶに効く物を集めた列。
      一覧と入れ替えて出し、右の1件はそのまま残す（候補の名前を押して、中身を見比べるため）。
      重複の候補と、世界観のまとまりの案は、下の一覧の場所に並ぶ
    -->
    <div id="tidy">
      <button id="tidy-close" type="button">← 一覧</button>
      <h3>資料の整理</h3>
      <!-- 件数は拡張側が数えて文ごと送る。0件なら隠す（出しっぱなしの「0件」は読まれない） -->
      <div id="pending-updates" hidden>
        <span id="pending-updates-text"></span>
        <button id="pending-updates-open" type="button"
          title="提案パネルで1件ずつ確認して反映します">確かめて反映</button>
      </div>
      <!-- 資料の読み仮名を、本文のルビにする（設計書6.12.5） -->
      <button id="apply-ruby" type="button"
        title="資料の読み仮名を、本文にルビとして振ります（対象の話は次の画面で選べます）">ルビを追加</button>
    </div>
    <div id="tabs"></div>
    <input id="search" type="text" placeholder="名前で絞り込む">
    <div id="list"></div>
    <button id="tidy-open" type="button">資料の整理</button>
  </div>
  <div id="detail">
    <button id="reopen" class="action secondary" type="button" title="一覧を出す">▶ 一覧を出す</button>
    <div id="detail-empty" class="empty">左の一覧から選んでください。</div>
  </div>
</div>
${settingsReaderMarkup}
<div id="status"></div>
<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  ${reportFocusWithoutPointerScript("vscode")}
  // 組織は場所の手前に置く。人物の所属から辿る流れに合わせる。
  // 世界観は末尾。個々の設定を見たあとに読むもので、探し物としては開かれにくい
  const KINDS = ["character", "ability", "organization", "location", "world"];
  const KIND_LABELS = {
    character: "登場人物",
    ability: "能力",
    organization: "組織",
    location: "場所",
    world: "世界観",
  };

  let groups = {};
  let activeKind = "character";
  let selected = null;
  let detail = null;
  /** 開いている1件へ、後から届いた欄を足す口（renderDetail が作る。無ければ null） */
  let addLateFields = null;
  /**
   * いま描いてある1件。描き直しても、同じ1件なら打ちかけの字をここから引き継ぐ（carryTyped）。
   * detail：描いた物そのもの／inputs：欄／sent：［保存］で送った欄／settled：書けた［保存］で送った字
   * （保存で形が整う欄は、書けた値と違う。打ちかけに数えない）
   */
  let shown = null;
  /**
   * 欄の「見ていた値」の番号（field.seen）。欄に出す値が、この画面の［保存］によらずに替わるたびに変わる。
   * ［保存］に添え、拡張側は「前の［保存］で書いた字を知ったうえで打った」と言えるかを、この番号で見分ける。
   * 画面が作り直されても重ならないよう時刻から始める
   */
  let seenCount = Date.now();
  /** 同じ1件を、いまの内容で開き直す（打ちかけが無いか、作者が［書きかけを捨てる］を押した） */
  let reopening = false;
  /**
   * 開いていない資料の書きかけ。別の資料へ移っても消さず、戻ったら続きから書けるようにする（shelve・unshelve）。
   * kind・id・name：どの資料か／drawing：描いてあった1件（shown の形。打ちかけが無ければ null）／question・notes・
   * draft・proposal・chatLog：その資料の相談の欄／answered：移ったあとにAIの答えが届いた／
   * stray：どの資料の物か、もう言えない（欄へは戻せない）。このとき id は必ず空（setAdrift）——番号を残すと、
   * いまの持ち主への操作（追記・取り下げ・まとめ）が、番号の一致でこちらにも効く
   */
  let kept = [];
  /** ［書きかけを捨てる］を押した資料。いまの内容が届いたら開き直す */
  let dropping = null;
  /** 捨てた書きかけ（shown の形）。押し間違えたとき、同じ資料を開いているあいだは戻せる */
  let discarded = null;
  /** 編集の画面で見えている区分（SECTIONS）。別の1件を開いたら「基本」に戻す */
  let section = "basic";
  /** 開いてある畳み（欄の見出しと、確認の行）。描き直しで閉じると、打っている欄が隠れる */
  const openFolds = new Set();
  /** 打っている途中にAIの答えが届いた。「AI」の見出しに印を付けてある */
  let answerWaiting = false;
  /** 次にこの資料を描くとき見せる区分（読む画面の「確認すること N件」から来た） */
  let wantSection = null;
  /** 変換の途中に描き直すと、欄が作り替わって変換が切れる。終わるまで待たせる */
  let composing = false;
  /** 詳細の中を押している（離すまでの番号。0 なら押していない）。ボタンを作り替えると、離しても効かない */
  let pressing = 0;
  let pressCount = 0;
  let redrawWaiting = false;
  let draft = null;
  let proposal = null;
  let chatLog = [];
  let busy = false;
  /**
   * 作品情報タブ。**宣言を忘れないこと。**
   *
   * この2つはかつて宣言が無かった。workInfo は受信時の代入で
   * 暗黙のグローバルになり動いて見えたが、workSelected は
   * 選ぶまで代入されず、一覧描画の最初の読み取りで ReferenceError
   * になって「作品情報が何も表示されない」（実機の報告、2026-08-27）。
   * タブの件数は workInfo しか読まないため (2) と出続け、
   * 壊れているのは一覧だけという見え方になる。
   */
  let workSelected = null;
  let workInfo = {};
  /**
   * 相談欄に書きかけの文章。
   *
   * renderDetail() は詳細欄をまるごと作り直すので、
   * 入力欄も毎回作り直される。ここに控えておかないと、
   * AIの応答・保存・進捗の通知が届いた瞬間に書きかけが消え、
   * 作者からは「入力できない」ようにしか見えない。
   */
  let questionText = "";
  /**
   * 再読込の留意点に書きかけの文章（設計書6.31.1）。
   * 質問欄と同じ理由で控える。書きかけが消えると入力できないのと同じ。
   */
  let notesText = "";

  /** 相談欄に出す例。質問の形と、観点だけを書く形の両方を見せる */
  const CHAT_EXAMPLES = {
    character:
      "例：第12話で嘘をついた理由は本文から読み取れますか？／生い立ち",
    ability:
      "例：この力を使ったあと何が起きていますか？／代償はどこまで描かれているか",
    organization:
      "例：この組織は何を目的に動いていますか？／内部の力関係",
    location:
      "例：この場所はどんな雰囲気で描かれていますか？／誰が出入りしているか",
    world:
      "例：この決まりは誰にでも当てはまりますか？／例外が描かれている場面",
  };
  /**
   * モブの区画を開いているか。
   * 既定は閉じる。ネームドキャラを探すときに間へ挟まると目当ての名前を見つけにくい。
   */
  let mobsOpen = false;
  /**
   * 重複の候補（設計書6.5.4）。拡張機能がいまの人物から組んで、一覧の知らせごとに送る。
   * **画面では1組ずつ消さない**——押したあとに届く一覧が正しい残りである
   */
  let mergeCandidates = [];
  /** 候補はあるのに出せないときの断り（読み込めない人物のファイルがある） */
  let mergeBlocked = "";
  /** 押した直後の帯（何をしたかと戻す道） */
  let mergeBand = "";
  /**
   * 帯に［戻す］を出すか。拡張機能が直近の1手を持っているときだけ立つ（設計書6.5.4）。
   * 次の帯が届くと入れ替わる
   */
  let mergeUndoable = false;
  /** ［戻す］を押して返事を待っているか。続けて押されないように押せなくする */
  let mergeUndoPending = false;
  /**
   * 押して返事を待っている組（id を2つつないだ鍵）。返事が来るまでボタンを押せなくする。
   * 続けて押すと、1回目の書き換えの途中に2回目が同じ人物を退避しにいく
   */
  const mergePending = new Set();
  /** 3人以上のまとまりで、作者がいま選んでいる物（外した人と、残す名前）。描き直しても消えないように持つ */
  const mergeChoices = new Map();
  /** 世界観のまとまりの案（設計書6.5.14）。作者が外した項目と直した見出しは、描き直しても消えないように持つ */
  let worldGroups = [];
  const worldChoices = new Map();
  let worldBlockOpen = true;
  /** 一覧で開いているまとまり。初めは畳んでおく */
  const openWorldGroups = new Set();
  let worldBand = "";
  let worldUndoable = false;
  /** 押して返事を待っている間は、続けて押せなくする */
  let worldPending = false;
  /** 左の列に、一覧の代わりに「資料の整理」を出しているか */
  let tidying = false;

  const el = {
    tabs: document.getElementById("tabs"),
    search: document.getElementById("search"),
    list: document.getElementById("list"),
    detail: document.getElementById("detail"),
    status: document.getElementById("status"),
    toggle: document.getElementById("sidebar-toggle"),
    reopen: document.getElementById("reopen"),
    // **一覧の下の「ルビを追加」**（設計書6.12.5）。ここへ入れ忘れていたため、
    // ボタンとスタイルはあるのに押しても何も起きなかった（実機確認 2026-09-06）
    applyRuby: document.getElementById("apply-ruby"),
    // 反映待ちの更新の入口（2026-09-23）。**クリックの登録まで対で書く**——
    // 「ルビを追加」は要素を取り忘れて、押しても何も起きなかった
    pendingUpdates: document.getElementById("pending-updates"),
    pendingUpdatesText: document.getElementById("pending-updates-text"),
    pendingUpdatesOpen: document.getElementById("pending-updates-open"),
    tidyOpen: document.getElementById("tidy-open"),
    tidyClose: document.getElementById("tidy-close"),
    duplicateIds: document.getElementById("duplicate-ids"),
    duplicateIdsText: document.getElementById("duplicate-ids-text"),
    duplicateIdsOpen: document.getElementById("duplicate-ids-open"),
  };

  /**
   * 反映待ちの件数を映す。文は拡張側が組んで送る（画面では数えない）。
   * 空なら隠す。**知らせに件数が無い（古い形）ときは触らない**
   */
  function renderPendingUpdates(text) {
    if (typeof text !== "string") return;
    el.pendingUpdatesText.textContent = text;
    el.pendingUpdates.hidden = text === "";
    describeTidy();
  }

  /** 「資料の整理」の入口に、何が待っているかを出す */
  function describeTidy() {
    const waiting = [
      el.pendingUpdates.hidden ? "" : "反映待ち",
      mergeCandidates.length > 0 ? "重複の候補" + mergeCandidates.length : "",
      worldGroups.length > 0 ? "まとまりの案" + worldGroups.length : "",
    ].filter(Boolean);
    el.tidyOpen.textContent = "資料の整理" + (waiting.length > 0 ? "（" + waiting.join("・") + "）" : "");
  }

  function scrollToBlock(id) {
    const block = document.getElementById(id);
    if (block && block.scrollIntoView) block.scrollIntoView({ block: "start" });
  }

  function setTidying(value) {
    tidying = value;
    document.body.classList.toggle("tidying", value);
    renderList();
    el.list.scrollTop = 0;
  }
  el.tidyOpen.addEventListener("click", function () { setTidying(true); });
  el.tidyClose.addEventListener("click", function () { setTidying(false); });

  el.pendingUpdatesOpen.addEventListener("click", function () {
    vscode.postMessage({ type: "openPendingUpdates" });
  });

  /** 番号の重なりの入口を出し入れする。知らせに印が無いときは触らない */
  function renderDuplicateIds(has, stopped) {
    if (typeof has !== "boolean") return;
    el.duplicateIds.hidden = !has && !stopped;
    el.duplicateIdsText.textContent = stopped
      ? "番号の重なりの修正が、途中で止まっています"
      : "同じ番号の資料が2つ以上あります";
  }

  el.duplicateIdsOpen.addEventListener("click", function () {
    vscode.postMessage({ type: "repairDuplicateIds" });
  });

  /**
   * 一覧を畳む（作者の要望、2026-08-16）。
   *
   * **戻すボタンは詳細の外に置けない。** 詳細は選び直すたびに
   * replaceChildren で作り直されるので、中へ入れると消える。
   * body の class で出し分け、ボタンは describeDetail の外に持っておく。
   */
  function setCollapsed(value) {
    document.body.classList.toggle("collapsed", value);
    el.toggle.textContent = "◀ 一覧を畳む";
    // 畳んだ状態は覚える。開くたびに畳み直すのは手間になる
    vscode.setState(Object.assign({}, vscode.getState() || {}, {
      collapsed: value,
    }));
  }

  el.toggle.addEventListener("click", function () { setCollapsed(true); });
  el.reopen.addEventListener("click", function () { setCollapsed(false); });
  setCollapsed(Boolean((vscode.getState() || {}).collapsed));

  // **資料ぜんぶに効く操作なので、選んでいる1件には触らない**（設計書6.12.5）。
  // 対象の話を選ぶ画面は、拡張側の applySettingsRuby が出す
  el.applyRuby.addEventListener("click", function () {
    vscode.postMessage({ type: "applyRuby" });
  });

  function setStatus(text, isError) {
    el.status.textContent = text || "";
    el.status.className = isError ? "error" : "";
  }

  /**
   * 拡張側へ送る。開いている1件への操作には、**開いたときの名前**を添える
   * （設計書5.5.5.1。番号の持ち主が入れ替わっていたら、拡張側が断る）。
   * 選び直し（select）と読む画面の読み込み（read）は、いまの持ち主を開く操作なので添えない。提案と下書きは、
   * 作ったあとに別の資料を開いていることがあるので、作ったときの名前を自分で添えて来る
   */
  function post(type, payload) {
    const message = Object.assign({ type: type }, payload || {});
    if (type !== "select" && type !== "read" && message.openedName === undefined) {
      // 描き直しを待つあいだに押されたら、detail はもう次に描く物になっている。押した1件（shown）を先に見る
      const open = [shown && shown.detail, detail].find(function (one) {
        return one && message.kind === one.kind && message.id === one.id;
      });
      if (open) message.openedName = open.name;
    }
    vscode.postMessage(message);
  }

  /**
   * 番号の重なりを直したあとの番号（設計書5.5.5.1）。直しに入っていなければそのまま。
   * 同じ名前どうしで決まらなければ空にする（空の番号へは送らない）
   */
  function renumberedId(records, held) {
    const same = records.filter(function (record) {
      return record.kind === held.kind && record.oldId === held.id;
    });
    if (same.length === 0) return held.id;
    const mine = same.filter(function (record) { return record.name === held.name; });
    return mine.length === 1 ? mine[0].newId : "";
  }

  /**
   * 作品全体の資料（紹介文・キャッチコピー・各話あらすじ）の見出し。
   * **人物などのレコードとは別扱い**で、読むだけの区画である。
   */
  const WORK_ITEMS = [
    { id: "blurb", name: "作品紹介文" },
    { id: "catchphrase", name: "キャッチコピー" },
    { id: "episodes", name: "各話あらすじ" },
    /*
      呼び合い（設計書6.92）。**作品情報に置く。**

      誰が誰をどう呼ぶかは1件のレコードのものではなく作品ぜんたいに
      かかる資料で、しかも読むだけである。種別タブ（人物・能力…）の
      並びへ足すと、レコードでないものが一覧に混ざる。
    */
    { id: "addresses", name: "呼び合い" },
  ];

  /** 呼び合いの一覧。拡張機能側で組んだものをそのまま並べる */
  function addressView() {
    return workInfo.addresses || {
      summary: "",
      usable: [],
      needsCheckLabel: "",
      needsCheck: [],
      needsCheckHint: "",
      emptyNote: "",
      toggle: { label: "", all: false },
    };
  }

  function workItemCount() {
    let n = 0;
    if (workInfo.blurb) n++;
    if (workInfo.catchphrase) n++;
    if ((workInfo.episodes || []).length > 0) n++;
    if (addressView().usable.length > 0) n++;
    return n;
  }

  function renderTabs() {
    el.tabs.replaceChildren();
    // 作品全体のものを先頭に置く。作品を開いてまず見るのはここ
    const entries = [{ kind: "work", label: "作品情報", count: workItemCount() }];
    for (const kind of KINDS) {
      entries.push({
        kind: kind,
        label: KIND_LABELS[kind],
        count: (groups[kind] || []).length,
      });
    }
    for (const entry of entries) {
      const button = document.createElement("button");
      button.textContent = entry.label + "(" + entry.count + ")";
      // 本文の用語と同じ色をタブ名に付ける（CSSが data-kind で引く）。
      // 色分けの無い種類（作品情報・世界観）は当たる規則が無いだけ
      button.setAttribute("data-kind", entry.kind);
      if (entry.kind === activeKind) button.className = "active";
      button.addEventListener("click", function () {
        activeKind = entry.kind;
        renderTabs();
        renderList();
      });
      el.tabs.appendChild(button);
    }
  }

  /** 資料の整理の列。帯は、直前に何をしたかと戻す道 */
  function renderTidy() {
    el.list.replaceChildren();
    // まとめて無くなった人物に打ってあった字は、ここで見せないと気づけない
    for (const one of strayOnes()) el.list.appendChild(strayBlock(one));
    if (mergeBand) el.list.appendChild(mergeBandRow());
    if (mergeCandidates.length > 0) el.list.appendChild(mergeBlock());
    else if (mergeBlocked) {
      const blockedRow = document.createElement("div");
      blockedRow.className = "merge-block";
      blockedRow.textContent = mergeBlocked;
      el.list.appendChild(blockedRow);
    }
    if (worldBand) el.list.appendChild(worldBandRow());
    if (worldGroups.length > 0) el.list.appendChild(worldBlock());
  }

  function renderList() {
    describeTidy();
    // 一覧が届いた・増えたあとも、右側の案内を合わせる
    const note = document.getElementById("detail-empty");
    if (note) note.textContent = emptyDetailText();
    if (tidying) {
      renderTidy();
      return;
    }
    if (activeKind === "work") {
      renderWorkList();
      return;
    }
    const keyword = el.search.value.trim();
    const items = (groups[activeKind] || []).filter(function (item) {
      if (!keyword) return true;
      return (item.name + " " + (item.sub || "") + " " + (item.group ? item.group.heading : "")).indexOf(keyword) !== -1;
    });
    const named = items.filter(function (item) { return !item.isMob; });
    const mobs = items.filter(function (item) { return item.isMob; });

    el.list.replaceChildren();
    for (const one of strayOnes()) el.list.appendChild(strayBlock(one));
    // まとまりは一覧の見出しからも外せる。戻す道は、押した所に出す
    if (activeKind === "world" && worldBand) el.list.appendChild(worldBandRow());
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "該当がありません。";
      el.list.appendChild(empty);
      return;
    }

    // まとまりのある項目は、最初の1件の所に見出しを置いて集める
    const members = new Map();
    for (const item of named) {
      if (item.group) members.set(item.group.key, (members.get(item.group.key) || []).concat([item]));
    }
    for (const item of named) {
      if (!item.group) {
        el.list.appendChild(listRow(item));
        continue;
      }
      const group = members.get(item.group.key);
      if (group[0] !== item) continue;
      // 絞り込み中と、開いている項目が中にあるときは畳まない（モブの区画と同じ。どこにあるか分からなくなる）
      const forced = keyword !== "" || group.some(function (one) { return selected && selected.id === one.id; });
      const open = forced || openWorldGroups.has(item.group.key);
      el.list.appendChild(worldGroupHeader(item.group, group.length, open, forced));
      if (!open) continue;
      for (const one of group) {
        const row = listRow(one);
        row.classList.add("in-group");
        el.list.appendChild(row);
      }
    }

    if (mobs.length === 0) return;
    // 絞り込み中は畳まない。探しているものが隠れると、
    // 出ていないのか無いのかが作者に区別できなくなる
    const searching = keyword !== "";
    const open = mobsOpen || searching;
    el.list.appendChild(mobHeader(mobs.length, open, searching));
    if (open) {
      for (const item of mobs) el.list.appendChild(listRow(item));
    }
  }

  function smallButton(label, title, run) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = title;
    button.disabled = worldPending;
    button.addEventListener("click", function (event) {
      event.stopPropagation();
      run();
    });
    return button;
  }

  function selectedWorldId() {
    return selected && selected.kind === "world" ? selected.id : undefined;
  }

  function sendWorld(type, message) {
    worldPending = true;
    renderList();
    post(type, message);
  }

  /** まとまりの見出し。押すと開き、［外す］でいつでも元の並びへ戻せる */
  function worldGroupHeader(group, count, open, forced) {
    const row = document.createElement("div");
    row.className = "group world-group";
    const heading = document.createElement("span");
    heading.className = "world-heading";
    heading.textContent = (forced ? "" : (open ? "▼ " : "▶ ")) + group.heading + "（" + count + "件・" + group.category + "）";
    row.appendChild(heading);
    row.appendChild(smallButton("外す", "このまとまりを外します。項目は消えません", function () {
      const at = group.key.indexOf("|");
      sendWorld("clearWorldGroup", {
        category: group.key.slice(0, at),
        heading: group.heading,
        selectedId: selectedWorldId(),
      });
    }));
    if (!forced) {
      row.classList.add("clickable");
      row.addEventListener("click", function () {
        if (open) openWorldGroups.delete(group.key);
        else openWorldGroups.add(group.key);
        renderList();
      });
    }
    return row;
  }

  function worldBandRow() {
    const band = document.createElement("div");
    band.className = "merge-band world-band";
    const text = document.createElement("div");
    text.textContent = worldBand;
    band.appendChild(text);
    if (worldUndoable) {
      const undo = smallButton("戻す", "いまの操作の前に戻します", function () {
        sendWorld("undoWorldGroups", { selectedId: selectedWorldId() });
      });
      undo.className = "world-undo";
      band.appendChild(undo);
      band.appendChild(document.createTextNode(" "));
    }
    band.appendChild(smallButton("閉じる", "", function () {
      worldBand = "";
      renderList();
    }));
    return band;
  }

  function worldKey(proposal) {
    return proposal.category + "|" + proposal.heading;
  }

  function worldChoice(proposal) {
    const key = worldKey(proposal);
    if (!worldChoices.has(key)) worldChoices.set(key, { off: new Set(), heading: proposal.heading });
    return worldChoices.get(key);
  }

  /** 送る形。残した項目が無い組・見出しを空にした組は送らない */
  function worldChoicesOf(proposals) {
    return proposals.flatMap(function (proposal) {
      const choice = worldChoice(proposal);
      const heading = choice.heading.trim();
      if (!heading || proposal.ids.every(function (id) { return choice.off.has(id); })) return [];
      return [{
        category: proposal.category,
        from: proposal.heading,
        heading: heading,
        ids: proposal.ids,
        off: Array.from(choice.off),
      }];
    });
  }

  /** 世界観のまとまりの案（設計書6.5.14）。組ごとに見出しを直し、合わない項目の印を外して選ぶ */
  function worldBlock() {
    const block = document.createElement("div");
    block.className = "merge-block";
    block.id = "world-groups";
    const title = document.createElement("div");
    title.className = "merge-title world-title";
    title.textContent = (worldBlockOpen ? "▼ " : "▶ ") + "まとまりの案 " + worldGroups.length + "組";
    title.addEventListener("click", function () {
      worldBlockOpen = !worldBlockOpen;
      renderList();
    });
    block.appendChild(title);
    if (!worldBlockOpen) return block;
    const hint = document.createElement("div");
    hint.className = "merge-reason";
    hint.textContent = "合わない項目は印を外してください。見出しは書き直せます。項目の中身は変わりません。";
    block.appendChild(hint);
    const all = document.createElement("div");
    all.className = "merge-actions";
    all.appendChild(smallButton("すべてまとめる", "残りの" + worldGroups.length + "組を、いまの印のまままとめます", function () {
      sendWorld("takeWorldGroups", { choices: worldChoicesOf(worldGroups), selectedId: selectedWorldId() });
    }));
    all.appendChild(smallButton("すべて見送る", "残りの" + worldGroups.length + "組を見送ります", function () {
      sendWorld("declineWorldGroups", {
        targets: worldGroups.map(function (one) { return { category: one.category, heading: one.heading }; }),
      });
    }));
    block.appendChild(all);
    for (const proposal of worldGroups) block.appendChild(worldCard(proposal));
    return block;
  }

  function worldCard(proposal) {
    const choice = worldChoice(proposal);
    const card = document.createElement("div");
    card.className = "merge-card world-card";
    card.setAttribute("data-group", worldKey(proposal));
    const about = document.createElement("div");
    about.className = "merge-reason";
    about.textContent = proposal.categoryLabel + "・" + proposal.items.length + "件" +
      (proposal.joins ? "（いまあるまとまりに足します）" : "");
    card.appendChild(about);
    const name = document.createElement("input");
    name.type = "text";
    name.className = "world-name";
    name.value = choice.heading;
    name.disabled = worldPending;
    name.setAttribute("aria-label", "見出し");
    // 打っている間は描き直さない（変換の途中の字が消える）
    name.addEventListener("input", function () { choice.heading = name.value; });
    card.appendChild(name);
    for (const item of proposal.items) {
      const row = document.createElement("div");
      row.className = "merge-person";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !choice.off.has(item.id);
      box.disabled = worldPending;
      box.setAttribute("aria-label", item.name + " を入れる");
      box.addEventListener("change", function () {
        if (box.checked) choice.off.delete(item.id);
        else choice.off.add(item.id);
      });
      row.appendChild(box);
      const link = document.createElement("button");
      link.type = "button";
      link.className = "merge-name";
      link.textContent = item.name;
      link.title = item.description;
      link.addEventListener("click", function () {
        activeKind = "world";
        selected = { kind: "world", id: item.id };
        renderTabs();
        renderList();
        post("select", { kind: "world", id: item.id });
      });
      row.appendChild(link);
      card.appendChild(row);
    }
    const actions = document.createElement("div");
    actions.className = "merge-actions";
    actions.appendChild(smallButton("まとめる", "印の付いた項目を、この見出しの下にまとめます", function () {
      const choices = worldChoicesOf([proposal]);
      if (choices.length === 0) {
        setStatus("見出しと、まとめる項目を残してください。まとめないときは［見送る］を押してください。", true);
        return;
      }
      sendWorld("takeWorldGroups", { choices: choices, selectedId: selectedWorldId() });
    }));
    actions.appendChild(smallButton("見送る", "この組は、次からも案に出しません", function () {
      sendWorld("declineWorldGroups", { targets: [{ category: proposal.category, heading: proposal.heading }] });
    }));
    card.appendChild(actions);
    return card;
  }

  /**
   * 押した直後の帯。［戻す］で直近の1手を戻し、［閉じる］で下げる（次の操作でも入れ替わる）。
   * 時間では消さない（校正・メモパネルの［済み］の［戻す］と同じ。設計書6.40.4）
   */
  function mergeBandRow() {
    const band = document.createElement("div");
    band.className = "merge-band";
    const text = document.createElement("div");
    text.textContent = mergeBand;
    band.appendChild(text);
    if (mergeUndoable) {
      const undo = document.createElement("button");
      undo.type = "button";
      undo.className = "merge-undo";
      undo.textContent = "戻す";
      undo.title = "いまの操作の前に戻します（記録がその後に書き換えられていたら、戻さずに理由を出します）";
      undo.disabled = mergeUndoPending;
      undo.addEventListener("click", function () {
        mergeUndoPending = true;
        renderList();
        post("undoPairDecision", { selectedId: selectedCharacterId() });
      });
      band.appendChild(undo);
      band.appendChild(document.createTextNode(" "));
    }
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "閉じる";
    close.addEventListener("click", function () {
      mergeBand = "";
      renderList();
    });
    band.appendChild(close);
    return band;
  }

  /**
   * 重複の候補の欄（作者の依頼 2026-10-19 夜「一回ごとにメニューが出るのはツライ」）。
   *
   * 1組ごとに両方の名前と手掛かりを出し、［「A」を残してまとめる］［「B」を残してまとめる］
   * ［別人］を並べる。**押してもパネルは閉じず、確認の窓も出ない**（拡張機能が書いて、
   * 残りの候補と帯を返す）。名前を押すと、その人物の中身が右に開く（見比べるため）。
   */
  function mergeBlock() {
    const block = document.createElement("div");
    block.className = "merge-block";
    block.id = "merge-candidates";
    const title = document.createElement("div");
    title.className = "merge-title";
    title.textContent = "重複の候補 " + mergeCandidates.length + "組";
    block.appendChild(title);
    const hint = document.createElement("div");
    hint.className = "merge-reason";
    // 2人の組にしか無いボタンの説明は、2人の組があるときだけ
    hint.textContent =
      (mergeCandidates.some(function (candidate) { return candidate.ids.length === 2; })
        ? "2人の組は、同じ人物なら残す名前のほうを押してください（もう一方は別名になります）。"
        : "") + "名前を押すと中身を見比べられます。";
    block.appendChild(hint);
    for (const candidate of mergeCandidates) {
      block.appendChild(candidate.ids.length > 2 ? mergeGroupCard(candidate) : mergeCard(candidate));
    }
    return block;
  }

  function mergeCard(candidate) {
    const key = candidate.ids[0] + "|" + candidate.ids[1];
    const pending = mergePending.has(key);
    const card = document.createElement("div");
    card.className = "merge-card";
    card.setAttribute("data-pair", key);

    const names = document.createElement("div");
    names.className = "merge-names";
    for (let i = 0; i < 2; i++) {
      if (i === 1) {
        const plus = document.createElement("span");
        plus.textContent = "＋";
        names.appendChild(plus);
      }
      const name = document.createElement("button");
      name.type = "button";
      name.className = "merge-name";
      name.textContent = candidate.labels[i];
      name.title = candidate.names[i] + " の中身を開きます";
      const id = candidate.ids[i];
      name.addEventListener("click", function () { selectCharacter(id); });
      names.appendChild(name);
    }
    card.appendChild(names);

    appendMergeReasons(card, candidate);

    const actions = document.createElement("div");
    actions.className = "merge-actions";
    for (let i = 0; i < 2; i++) {
      const keepId = candidate.ids[i];
      const absorbId = candidate.ids[1 - i];
      const unify = document.createElement("button");
      unify.type = "button";
      unify.textContent = "「" + candidate.labels[i] + "」を残してまとめる";
      unify.title =
        "「" + candidate.names[1 - i] + "」を「" + candidate.names[i] +
        "」にまとめます（「" + candidate.names[1 - i] + "」は別名になります）";
      unify.disabled = pending;
      unify.addEventListener("click", function () {
        if (refuseTypedAbsorb(absorbId, candidate.names[1 - i])) return;
        mergePending.add(key);
        renderList();
        post("unifyPair", { keepId: keepId, absorbId: absorbId, selectedId: selectedCharacterId() });
      });
      actions.appendChild(unify);
    }
    if (candidate.distinctRefusal) {
      // 別人にできない組（同じ名前の2人）は札を出さず、理由を出す（押せない札を並べない）
      const refusal = document.createElement("div");
      refusal.className = "merge-refusal";
      refusal.textContent = candidate.distinctRefusal;
      actions.appendChild(refusal);
    } else {
      const distinct = document.createElement("button");
      distinct.type = "button";
      distinct.textContent = "別人";
      distinct.title = "この2人は別人だと記録します（次の抽出でもまとめ直されず、候補にも出なくなります）";
      distinct.disabled = pending;
      distinct.addEventListener("click", function () {
        mergePending.add(key);
        renderList();
        post("distinctPair", { ids: candidate.ids, selectedId: selectedCharacterId() });
      });
      actions.appendChild(distinct);
    }
    card.appendChild(actions);
    return card;
  }

  function appendMergeReasons(card, candidate) {
    for (const text of candidate.reasons) {
      const reason = document.createElement("div");
      reason.className = "merge-reason";
      reason.textContent = text;
      card.appendChild(reason);
    }
  }

  /** まとめると無くなる側に書きかけがあれば、断って true。残す側の欄へは移せない（別の人物の欄になる） */
  function refuseTypedAbsorb(absorbId, name) {
    const typedOpen = shown && shown.detail.kind === "character" && shown.detail.id === absorbId && hasTyped(shown);
    const typedAway = kept.some(function (one) {
      return one.kind === "character" && one.id === absorbId && one.drawing && hasTyped(one.drawing);
    });
    if (!typedOpen && !typedAway) return false;
    setStatus("「" + name + "」に、保存していない文字があります。まとめると保存先がなくなるため、" +
      "まとめていません。「" + name + "」を開いて［保存］か［書きかけを捨てる］を押してから、" +
      "もう一度お試しください。", true);
    return true;
  }

  /**
   * 3人以上のまとまり（作者の答え 2026-12-29「この5人は同じ人ですか」。違う人だけ外して押す）。
   * 印は初めから全員に付ける。外した人は、残した人とは別人だと覚える
   */
  function mergeGroupCard(candidate) {
    const key = candidate.ids.join("|");
    const pending = mergePending.has(key);
    let choice = mergeChoices.get(key);
    if (!choice) {
      choice = { off: new Set(), keepId: candidate.keepId };
      mergeChoices.set(key, choice);
    }
    const on = candidate.ids.filter(function (id) { return !choice.off.has(id); });
    // 残す名前の人を外したら、残っている人から選び直す
    if (on.length > 0 && choice.off.has(choice.keepId)) choice.keepId = on[0];

    const card = document.createElement("div");
    card.className = "merge-card";
    card.setAttribute("data-group", key);
    const ask = document.createElement("div");
    ask.className = "merge-ask";
    ask.textContent = "この" + candidate.ids.length + "人は同じ人ですか。違う人は印を外してください。";
    card.appendChild(ask);

    candidate.ids.forEach(function (id, index) {
      const row = document.createElement("div");
      row.className = "merge-person";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !choice.off.has(id);
      box.disabled = pending;
      box.setAttribute("aria-label", candidate.labels[index] + " は同じ人");
      box.addEventListener("change", function () {
        if (box.checked) choice.off.delete(id);
        else choice.off.add(id);
        renderList();
      });
      row.appendChild(box);
      const name = document.createElement("button");
      name.type = "button";
      name.className = "merge-name";
      name.textContent = candidate.labels[index];
      name.title = candidate.names[index] + " の中身を開きます";
      name.addEventListener("click", function () { selectCharacter(id); });
      row.appendChild(name);
      const chapters = document.createElement("span");
      chapters.className = "merge-chapters";
      chapters.textContent = candidate.chapters[index];
      row.appendChild(chapters);
      card.appendChild(row);
    });
    appendMergeReasons(card, candidate);

    const keepRow = document.createElement("label");
    keepRow.className = "merge-keep";
    keepRow.appendChild(document.createTextNode("残す名前 "));
    const keep = document.createElement("select");
    keep.disabled = pending || on.length < 2;
    for (const id of on) {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = candidate.labels[candidate.ids.indexOf(id)];
      keep.appendChild(option);
    }
    keep.value = choice.keepId;
    keep.addEventListener("change", function () { choice.keepId = keep.value; });
    keepRow.appendChild(keep);
    card.appendChild(keepRow);

    const actions = document.createElement("div");
    actions.className = "merge-actions";
    const unify = document.createElement("button");
    unify.type = "button";
    unify.className = "merge-unify";
    unify.textContent = on.length + "人をまとめる";
    unify.title = choice.off.size > 0
      ? "印のある人を1人にまとめ、印を外した人は別人だと記録します"
      : "全員を1人にまとめます（残す名前のほかは別名になります）";
    unify.disabled = pending || on.length < 2;
    unify.addEventListener("click", function () {
      const absorbIds = on.filter(function (id) { return id !== choice.keepId; });
      for (const id of absorbIds) {
        if (refuseTypedAbsorb(id, candidate.names[candidate.ids.indexOf(id)])) return;
      }
      mergePending.add(key);
      const message = {
        keepId: choice.keepId,
        absorbIds: absorbIds,
        otherIds: candidate.ids.filter(function (id) { return choice.off.has(id); }),
        selectedId: selectedCharacterId(),
      };
      renderList();
      post("unifyGroup", message);
    });
    actions.appendChild(unify);
    const distinct = document.createElement("button");
    distinct.type = "button";
    distinct.className = "merge-distinct";
    distinct.textContent = "全員別人";
    distinct.title = "どの2人も別人だと記録します（次の抽出でもまとめ直されず、候補にも出なくなります）";
    distinct.disabled = pending;
    distinct.addEventListener("click", function () {
      mergePending.add(key);
      renderList();
      post("distinctGroup", { ids: candidate.ids, selectedId: selectedCharacterId() });
    });
    actions.appendChild(distinct);
    card.appendChild(actions);
    return card;
  }

  /** いま右に開いている人物の id（開いていなければ空）。拡張機能は選択を覚えていない */
  function selectedCharacterId() {
    return selected && selected.kind === "character" ? selected.id : "";
  }

  /** 人物を1人選んで右に開く（一覧の行を押したときと同じ） */
  function selectCharacter(id) {
    // 整理の列は、どの種類のタブからでも開ける。戻ったときの一覧も、選んだ1件に合わせる
    activeKind = "character";
    selected = { kind: "character", id: id };
    renderTabs();
    renderList();
    post("select", { kind: "character", id: id });
  }

  /**
   * モブの区画の見出し。件数を必ず出す。
   * 畳んだまま件数が分からないと、そこに何かあること自体に気づけない。
   */
  function mobHeader(count, open, searching) {
    const row = document.createElement("div");
    row.className = "group";
    row.textContent =
      (searching ? "" : (open ? "▼ " : "▶ ")) + "モブ・集団（" + count + "件）";
    // 絞り込み中は開いたままなので、押しても何も起きないボタンにしない
    if (!searching) {
      row.classList.add("clickable");
      row.addEventListener("click", function () {
        mobsOpen = !mobsOpen;
        renderList();
      });
    }
    return row;
  }

  function listRow(item) {
    const row = document.createElement("div");
    row.className = "item" + (selected && selected.id === item.id ? " selected" : "");
    const name = document.createElement("div");
    name.textContent = item.name;
    row.appendChild(name);
    if (item.sub) {
      const sub = document.createElement("div");
      sub.className = "sub";
      sub.textContent = item.sub;
      row.appendChild(sub);
    }
    const waiting = keptMark(item.id);
    if (waiting) {
      const mark = document.createElement("div");
      mark.className = "sub kept";
      mark.textContent = waiting;
      row.appendChild(mark);
    }
    row.addEventListener("click", function () {
      // 書きかけは、届いた詳細を描くとき（renderDetail）に資料ごとにしまう
      selected = { kind: activeKind, id: item.id };
      renderList();
      post("select", { kind: activeKind, id: item.id });
    });
    return row;
  }

  function labelled(labelText, control) {
    const wrap = document.createElement("div");
    wrap.className = "field";
    const label = document.createElement("label");
    label.textContent = labelText;
    wrap.appendChild(label);
    wrap.appendChild(control);
    return wrap;
  }

  /** 入・切の項目。ラベルはチェックの右に置き、押しても切り替わるようにする */
  function checkbox(labelText, box) {
    const wrap = document.createElement("div");
    wrap.className = "field check";
    const label = document.createElement("label");
    label.textContent = labelText;
    label.addEventListener("click", function () {
      box.checked = !box.checked;
    });
    wrap.appendChild(box);
    wrap.appendChild(label);
    return wrap;
  }

  function heading(text) {
    const node = document.createElement("h3");
    node.textContent = text;
    return node;
  }

  /*
    別名の読みの欄（1行に1つ「別名=読み」。設計書6.42.2）の行を扱う。
    区切りは拡張機能側（parseAliasReadingsEdit）と同じく、最初の「=」か「＝」。
    **改行は文字コードから作る**——この台本は TS のテンプレート文字列の中にあり、
    文字列に改行の書き方を置くと本物の改行に化けて台本が壊れる
  */
  const ALIAS_READING_NEWLINE = String.fromCharCode(10);
  function splitAliasReadingLine(line) {
    const half = line.indexOf("=");
    const full = line.indexOf("＝");
    const at = half < 0 ? full : full < 0 ? half : Math.min(half, full);
    if (at < 0) return null;
    return { alias: line.slice(0, at).trim(), reading: line.slice(at + 1).trim() };
  }
  /** その別名の行の読み（行が無い・読みが空なら空の文字列） */
  function aliasReadingLineOf(text, alias) {
    const lines = text.split(ALIAS_READING_NEWLINE);
    for (let i = 0; i < lines.length; i++) {
      const parsed = splitAliasReadingLine(lines[i].trim());
      if (parsed && parsed.alias === alias) return parsed.reading;
    }
    return "";
  }
  /** その別名の行を「別名=読み」にする（無ければ末尾に足す）。ほかの行は触らない */
  function withAliasReadingLine(text, alias, reading) {
    const lines = text.trim() === "" ? [] : text.split(ALIAS_READING_NEWLINE);
    let found = false;
    const next = lines.map(function (line) {
      const parsed = splitAliasReadingLine(line.trim());
      if (!found && parsed && parsed.alias === alias) {
        found = true;
        return alias + "=" + reading;
      }
      return line;
    });
    if (!found) next.push(alias + "=" + reading);
    return next.join(ALIAS_READING_NEWLINE);
  }

  /**
   * 中身の量に合わせて高さを変える入力欄。
   *
   * 行数を固定していたため、紹介文のように少し長い文章が
   * 途中で隠れていた。書いたものが全部見えないと、
   * 直すために毎回スクロールすることになる。
   */
  let pendingGrow = [];
  function growWithContent(area) {
    area.rows = 1;
    // 高さを中身に合わせるので、内側でスクロールさせない（上限を超えたときだけ
    // fitHeight が戻す）。行数を固定した他の欄（相談・下書き）はこれまでどおりスクロールする
    area.style.overflowY = "hidden";
    // 幅が変わったときに測り直せるよう、印を付けておく。
    // 参照を配列で抱えると、描き直しで捨てた古い欄まで残る
    area.dataset.grow = "1";
    area.addEventListener("input", function () {
      fitHeight(area);
    });
    // 画面に載せる前は高さを測れないので、あとでまとめて合わせる
    pendingGrow.push(area);
    return area;
  }
  /*
    伸びるのは6行ほどまで（作者の要望、2026-10-02「性格の欄が大きすぎます」）。
    まとめ直した性格のような長い文で、欄が画面の何倍にも伸びていた。
    超えた分は欄の中で転がせるようにする（はみ出した行を読めなくしない）
  */
  const GROW_MAX_LINES = 6;
  function growMaxPx(area) {
    const style = getComputedStyle(area);
    let line = parseFloat(style.lineHeight);
    // "normal" のときは数値が取れないので、字の大きさから見積もる
    if (!(line > 0)) line = (parseFloat(style.fontSize) || 13) * 1.5;
    const pad =
      (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    // 容姿の細目は項目が8つ並ぶ。隠れると、書ける項目が在ることに気づけない
    const lines = area.dataset.field === "looks" ? 9 : GROW_MAX_LINES;
    return Math.round(line * lines + pad);
  }
  function fitHeight(area) {
    area.style.height = "auto";
    const want = area.scrollHeight + 2;
    const max = growMaxPx(area);
    const over = want > max;
    area.style.height = (over ? max : want) + "px";
    area.style.overflowY = over ? "auto" : "hidden";
  }
  function applyPendingGrow() {
    for (const area of pendingGrow) fitHeight(area);
    pendingGrow = [];
  }
  /*
    幅が変わったら測り直す。

    パネルを狭めると同じ文章がより多くの行に折り返されるが、
    高さは広かったときのpx値で固定されている。内側のスクロールは
    切ってあるので、**はみ出した行はどこからも読めなくなる。**
  */
  window.addEventListener("resize", refitFields);
  /** 隠れているあいだの欄は高さを測れない。区分や畳みを替えて見えたときにも呼ぶ */
  function refitFields() {
    // 印の有無だけで引く（値まで見ると、検査が代入と読み違える）
    const areas = el.detail.querySelectorAll("textarea[data-grow]");
    for (const area of areas) fitHeight(area);
  }

  /** 作品情報の一覧。3つ固定なので絞り込みは要らない */
  function renderWorkList() {
    el.list.replaceChildren();
    for (const item of WORK_ITEMS) {
      const row = document.createElement("div");
      row.className = "item" + (workSelected === item.id ? " selected" : "");
      const name = document.createElement("div");
      name.className = "name";
      name.textContent = item.name;
      row.appendChild(name);

      const sub = document.createElement("div");
      sub.className = "sub";
      sub.textContent = describeWorkItem(item.id);
      row.appendChild(sub);

      row.addEventListener("click", function () {
        workSelected = item.id;
        renderWorkList();
        renderDetail();
      });
      el.list.appendChild(row);
    }
  }

  /** 一覧の各行に添える、中身の有無 */
  function describeWorkItem(id) {
    if (id === "blurb") {
      return workInfo.blurb ? workInfo.blurb.length + "字" : "まだありません";
    }
    if (id === "catchphrase") {
      return workInfo.catchphrase || "まだありません";
    }
    if (id === "addresses") {
      const view = addressView();
      // 要確認しか無いときも「まだありません」とは言わない。
      // 畳んだ中に材料があることに気づけなくなる
      if (view.usable.length > 0) return view.usable.length + "組";
      return view.needsCheck.length > 0
        ? "要確認 " + view.needsCheck.length + "件"
        : "まだありません";
    }
    const count = (workInfo.episodes || []).length;
    return count > 0 ? count + "話分" : "まだありません";
  }

  /**
   * 作品情報の中身。**読むだけにする。**
   *
   * 紹介文は「作品紹介文」、あらすじは「各話あらすじ」が
   * 真実の在り処を持っている。ここで書き換えられると、
   * どちらが正しいのか分からなくなる。
   */
  /**
   * 呼び合いの1行（設計書6.92）。
   *
   * **textContent で入れる。** 人物名は作者が自由に付けられるので
   * 「<」や「&」が入りうる。innerHTML で入れると、そこだけが画面を壊す
   * 抜け道になる（ここでHTMLを組む理由も無い）。
   */
  function addressRow(line) {
    const row = document.createElement("div");
    row.className = "readonly address-line";
    if (line.issue) {
      const issue = document.createElement("span");
      issue.className = "issue";
      issue.textContent = line.issue;
      row.appendChild(issue);
    }
    row.appendChild(document.createTextNode(line.text));
    return row;
  }

  /** 小さな断り書き（絞り込みの断り・要確認の読み方） */
  function addressNote(text) {
    const note = document.createElement("div");
    note.className = "address-group";
    note.textContent = text;
    return note;
  }

  /**
   * 話での絞りを切り替える札（作者の依頼、2026-09-13）。
   *
   * 開いている1件を添えて送る。一覧だけ切り替わって人物詳細の節が
   * 前のままだと、同じ画面に別の絞りの結果が並ぶ。
   */
  function addressToggle(toggle, target) {
    if (!toggle || !toggle.label) return null;
    const row = document.createElement("div");
    row.className = "row";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "action secondary";
    button.textContent = toggle.label;
    button.addEventListener("click", function () {
      const payload = { all: toggle.all };
      if (target) {
        payload.kind = target.kind;
        payload.id = target.id;
      }
      post("addressScope", payload);
    });
    row.appendChild(button);
    return row;
  }

  /*
    呼び合いの一覧の話数のつまみ（作者の答え 2026-11-10）。人物相関図の
    つまみと同じ作り：2本の range を並べ、動かしている最中は数字だけ直し、
    放したときに拡張機能へ送る。数字の読み方は core/chapterRange.ts の
    chapterRangeText と同じ形で、2本が追い越していても小さいほうから読む。
    出すかどうか・初めの位置は拡張機能（addressPairsView）が決める
  */
  function addressRangeRow(slider) {
    if (!slider) return null;
    const row = document.createElement("div");
    row.className = "row address-range";
    const title = document.createElement("span");
    title.textContent = "話数";
    const from = document.createElement("input");
    const to = document.createElement("input");
    const value = document.createElement("span");
    for (const input of [from, to]) {
      input.type = "range";
      input.min = "1";
      input.max = String(slider.last);
    }
    from.value = String(slider.from);
    to.value = String(slider.to);
    from.setAttribute("aria-label", "何話から");
    to.setAttribute("aria-label", "何話まで");
    value.textContent = slider.text;
    function show() {
      const a = Math.min(Number(from.value), Number(to.value));
      const b = Math.max(Number(from.value), Number(to.value));
      value.textContent = a === b ? "第" + a + "話" : "第" + a + "話〜第" + b + "話";
    }
    function send() {
      post("addressRange", { from: Number(from.value), to: Number(to.value) });
    }
    from.addEventListener("input", show);
    to.addEventListener("input", show);
    from.addEventListener("change", send);
    to.addEventListener("change", send);
    row.appendChild(title);
    row.appendChild(from);
    row.appendChild(to);
    row.appendChild(value);
    return row;
  }

  /**
   * 要確認は畳んで出す（作者の裁定、2026-09-13）。
   *
   * **黙って捨てない。** 実データでは31組のうち18組が要確認で、
   * 混ぜて並べると3行に2行が意味を成さない。かといって捨てると、
   * 抽出が壊れていることに気づく機会まで消える。
   */
  let addressChecksOpen = false;
  function addressChecks(view, box, redraw) {
    if (!view.needsCheckLabel) return;
    const head = document.createElement("div");
    head.className = "address-fold";
    head.textContent =
      (addressChecksOpen ? "▼ " : "▶ ") + view.needsCheckLabel;
    head.addEventListener("click", function () {
      addressChecksOpen = !addressChecksOpen;
      redraw();
    });
    box.appendChild(head);
    if (!addressChecksOpen) return;
    if (view.needsCheckHint) box.appendChild(addressNote(view.needsCheckHint));
    for (const line of view.needsCheck) box.appendChild(addressRow(line));
  }

  function renderWorkDetail() {
    el.detail.replaceChildren(el.reopen);

    const item = WORK_ITEMS.find(function (x) { return x.id === workSelected; });
    if (!item) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "左の一覧から選んでください。";
      el.detail.appendChild(empty);
      return;
    }

    const title = document.createElement("h2");
    title.textContent = item.name;
    el.detail.appendChild(title);

    const body = document.createElement("div");
    body.className = "work-body";

    if (item.id === "addresses") {
      const view = addressView();
      const summary = document.createElement("div");
      summary.className = "readonly";
      summary.textContent = view.summary;
      body.appendChild(summary);

      const toggleRow = addressToggle(view.toggle, null);
      if (toggleRow) body.appendChild(toggleRow);
      const rangeRow = addressRangeRow(view.rangeSlider);
      if (rangeRow) body.appendChild(rangeRow);

      if (view.emptyNote) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = view.emptyNote;
        body.appendChild(empty);
      }
      for (const line of view.usable) body.appendChild(addressRow(line));
      addressChecks(view, body, renderDetail);
      el.detail.appendChild(body);
      return;
    }

    if (item.id === "episodes") {
      const episodes = workInfo.episodes || [];
      if (episodes.length === 0) {
        body.appendChild(missingNote("資料管理 → 資料抽出 → 各話あらすじ"));
      } else {
        for (const episode of episodes) {
          const heading = document.createElement("h3");
          heading.textContent = episode.label;
          body.appendChild(heading);
          const text = document.createElement("p");
          text.textContent = episode.synopsis;
          body.appendChild(text);
        }
      }
    } else {
      const value = item.id === "blurb" ? workInfo.blurb : workInfo.catchphrase;
      if (!value) {
        body.appendChild(
          missingNote(
            "投稿脱稿 → 広報支援 → " +
              (item.id === "blurb" ? "作品紹介文" : "キャッチコピー案")
          )
        );
      } else {
        const text = document.createElement("p");
        text.textContent = value;
        body.appendChild(text);
        const count = document.createElement("div");
        count.className = "sub";
        count.textContent = value.length + "字";
        body.appendChild(count);
      }
    }

    el.detail.appendChild(body);
  }

  /** まだ無いときは、どこで作れるかまで書く */
  function missingText(action) {
    return "まだありません。メニューの「" + action + "」で作れます。";
  }

  function missingNote(action) {
    const note = document.createElement("div");
    note.className = "empty";
    note.textContent = missingText(action);
    return note;
  }

  /** 資料を1件も開いていないときの右側。選ぶ物が無い作品では、作る場所を案内する */
  function emptyDetailText() {
    const any = KINDS.some(function (kind) { return (groups[kind] || []).length > 0; });
    return any ? "左の一覧から選んでください。" : missingText("資料管理 → 資料抽出");
  }

  el.detail.addEventListener("compositionstart", function () { composing = true; });
  el.detail.addEventListener("compositionend", function () {
    composing = false;
    // 終わりの知らせの中で欄を外さない（ブラウザがまだこの欄を見ている）
    setTimeout(drawWaiting, 0);
  });
  function drawWaiting() {
    if (redrawWaiting) renderDetail();
  }

  /*
    ボタンを押すと、変換は離す前に終わる。そこで描き直すとボタンが作り替わり、1回目が効かない。
    離したあと、click が済んでから描き直す
  */
  el.detail.addEventListener("pointerdown", function () { pressing = ++pressCount; });
  function release() {
    const mine = pressing;
    if (!mine) return;
    setTimeout(function () {
      // 待つあいだに、もう一度押されている
      if (pressing !== mine) return;
      pressing = 0;
      drawWaiting();
    }, 0);
  }
  // 窓の外や、選ぶ欄の一覧の上で離すと、離した知らせ（pointerup）が来ないことがある。待ったままにしないよう、
  // 次に動いたとき・打ったとき・窓が前でなくなったときにも離したとみなす
  for (const type of ["pointerup", "pointercancel", "keydown"]) window.addEventListener(type, release, true);
  // こちらは捕まえる側で聞かない（欄から焦点が外れた知らせまで届き、ボタンを押した途端に離したことになる）
  window.addEventListener("blur", release);
  window.addEventListener("pointermove", function (event) { if (!event.buttons) release(); }, true);

  /** 画面を通ると改行が LF にそろう。欄の字と比べるときに使う */
  function plainLines(text) {
    return text.replace(/\\r\\n?/g, "\\n");
  }

  /** 欄にいま入っている字。チェックは value ではなく入・切の状態 */
  function textNow(control) {
    return control.type === "checkbox" ? (control.checked ? "1" : "") : control.value;
  }

  /** 欄の字。書けた［保存］で送ったままなら、書けた値（initial）とみなす。drawing は描いた1件（shown の形） */
  function textOf(drawing, key) {
    const control = drawing.inputs[key];
    const now = textNow(control);
    return now === drawing.settled[key] ? control.dataset.initial : now;
  }

  /** 打ちかけか（見ていた値から変えてあるか） */
  function isTyped(drawing, key) {
    return textOf(drawing, key) !== drawing.inputs[key].dataset.initial;
  }

  function hasTyped(drawing) {
    return Object.keys(drawing.inputs).some(function (key) { return isTyped(drawing, key); });
  }

  /** 開いている1件に、まだどこにも残っていない字があるか。相談と留意点の欄も、別の資料へは持って行けない */
  function hasUnsaved() {
    return Boolean((shown && hasTyped(shown)) || questionText.trim() || notesText.trim());
  }

  /** 詳細を閉じる（drawRecord の中の detail は、描いた1件の物） */
  function closeRecord() {
    detail = null;
    selected = null;
    renderList();
    renderDetail();
  }

  /** 開いている1件の行き先が無くなった。書いた字は残し、番号だけを外して［保存］の行き先を無くす */
  function keepWithoutId(reason) {
    const text = reason + "ここからは保存できません。書きかけは消していません。入力した文字をコピーしてから、一覧で選び直してください。";
    for (const one of new Set(sameAsShown() ? [shown.detail, detail] : [detail])) {
      one.id = "";
      one.orphan = text;
    }
    selected = null;
    setStatus(text, true);
  }

  function sameRecord(one, other) {
    return one.kind === other.kind && one.id === other.id && one.name === other.name;
  }

  /** 次に描く1件が、いま描いてあるものと同じか。番号の持ち主が替わっていれば名前が違う */
  function sameAsShown() {
    return Boolean(shown && detail && sameRecord(shown.detail, detail));
  }

  /**
   * 同じ1件を描き直す前に、打ちかけの字を取り出す。
   *
   * **字は、打ったときに見ていた値（field.value）と組で運ぶ。** 新しい値と組にすると、外で変わっていても
   * ［保存］の前に訊けず、黙って上書きする。新しい値は latest に置き、欄が打ちかけでなくなったときに出す
   */
  function carryTyped() {
    const before = {};
    for (const field of shown.detail.fields) before[field.key] = field;
    const texts = {};
    for (const field of detail.fields) {
      const old = before[field.key];
      if (!old || !shown.inputs[field.key]) {
        field.seen = ++seenCount;
        continue;
      }
      const latest = field === old && old.latest !== undefined ? old.latest : field.value;
      const text = isTyped(shown, field.key) ? textOf(shown, field.key) : undefined;
      if (text !== undefined && text !== plainLines(latest)) {
        texts[field.key] = text;
        field.value = old.value;
        field.seen = old.seen;
        field.latest = latest;
        continue;
      }
      // これから欄に出すのは書けた値。送った字の控えを残すと、このあと消した字まで「見ずに打った」と読む
      delete shown.settled[field.key];
      field.seen = latest === old.value ? old.seen : ++seenCount;
      field.value = latest;
      delete field.latest;
    }
    return texts;
  }

  /** しまってある1件から番号を外す。番号の持ち主が替わったか、どちらの資料か決められない */
  function setAdrift(one) {
    one.stray = true;
    one.id = "";
    if (one.drawing) one.drawing.detail.id = "";
    if (one.draft) one.draft.target.id = "";
    if (one.proposal) one.proposal.id = "";
  }

  /** その資料の、まだどこにも保存していない字（見出しと中身の組） */
  function unsavedTexts(one) {
    const texts = [];
    if (one.drawing) {
      for (const field of one.drawing.detail.fields) {
        const control = one.drawing.inputs[field.key];
        if (!control || !isTyped(one.drawing, field.key)) continue;
        const text = textOf(one.drawing, field.key);
        texts.push({
          label: field.label,
          text: control.type === "checkbox" ? (text === "1" ? "印を付けた" : "印を外した") : text,
        });
      }
    }
    if (one.question.trim()) texts.push({ label: "聞きたいこと", text: one.question });
    if (one.notes.trim()) texts.push({ label: "留意点", text: one.notes });
    if (one.draft) texts.push({ label: "追記の下書き", text: one.draft.text });
    return texts;
  }

  /** 一覧の行に添える印。開いていない資料に、続きがあるとき */
  function keptMark(id) {
    for (const one of kept) {
      if (one.stray || one.kind !== activeKind || one.id !== id) continue;
      if (unsavedTexts(one).length > 0) return "書きかけ（保存していません）";
      if (one.answered) return "AIの答えあり";
    }
    return "";
  }

  function hasKeptMark() {
    return kept.some(function (one) { return one.answered || strayTexts(one).length > 0; });
  }

  /** 戻す先の無い書きかけ（資料が無くなった・番号の持ち主が別の資料に替わった） */
  function strayOnes() {
    return kept.filter(function (one) {
      const listed = (groups[one.kind] || []).some(function (item) { return item.id === one.id; });
      if (!one.stray && listed) return false;
      // 移ったあとに届いた答えは、作者がまだ読んでいない。答えだけでも出す
      return strayTexts(one).length > 0 || (one.answered && one.chatLog.length > 0);
    });
  }

  /** 写せる形で出す字。開き直して見ることができないので、反映していない提案も並べる */
  function strayTexts(one) {
    const texts = unsavedTexts(one);
    if (!one.proposal) return texts;
    for (const item of one.proposal.proposals) texts.push({ label: "提案：" + item.label, text: item.after });
    for (const item of one.proposal.misattributed || []) {
      if (!item.placed || !item.placed.ok) texts.push({ label: "提案からはじいた記述", text: item.value });
    }
    return texts;
  }

  /** 戻す先の無い書きかけを、写せる形で出す。別の資料の欄へは入れない */
  function strayBlock(one) {
    const block = document.createElement("div");
    block.className = "note";
    const head = document.createElement("div");
    head.textContent = "「" + one.name + "」の、まだ保存していない文字があります。資料が見つからなくなったか、" +
      "番号が別の資料のものになったため、欄には戻せません。必要な文字は、コピーしてから片づけてください。";
    block.appendChild(head);
    const answers = one.chatLog.filter(function (turn) { return turn.role === "assistant"; });
    for (const entry of strayTexts(one).concat(answers.map(function (turn) { return { label: "AIの答え", text: turn.text }; }))) {
      const area = document.createElement("textarea");
      area.readOnly = true;
      area.rows = 3;
      area.value = entry.text;
      block.appendChild(labelled(entry.label, area));
    }
    const done = document.createElement("button");
    done.type = "button";
    done.textContent = "片づける";
    done.addEventListener("click", function () {
      kept = kept.filter(function (other) { return other !== one; });
      renderList();
    });
    block.appendChild(done);
    return block;
  }

  /**
   * 開いていた資料の書きかけをしまい、次に開く資料の書きかけを出す。出した字は、このあと carryTyped が、
   * 打ったときに見ていた値と組で欄へ戻す（留守のあいだに外で変わっていれば、［保存］の前に訊く）。
   * 戻す字があれば true
   */
  function changeRecord() {
    if (shown && !shown.gone) {
      kept.push({
        kind: shown.detail.kind, id: shown.detail.id, name: shown.detail.name,
        drawing: hasTyped(shown) ? shown : null,
        question: questionText, notes: notesText, draft: draft, proposal: proposal, chatLog: chatLog,
        section: section,
      });
      if (!shown.detail.id) setAdrift(kept[kept.length - 1]);
    }
    const back = kept.find(function (one) { return detail && !one.stray && sameRecord(one, detail); });
    kept = kept.filter(function (one) { return one !== back; });
    // 番号が同じで名前が違う。外の改名なら、拡張側が先に知らせて名前を合わせてある（written の was）
    for (const one of kept) if (detail && detail.id && one.kind === detail.kind && one.id === detail.id) setAdrift(one);
    shown = back ? back.drawing : null;
    questionText = back ? back.question : "";
    notesText = back ? back.notes : "";
    draft = back ? back.draft : null;
    proposal = back ? back.proposal : null;
    chatLog = back ? back.chatLog : [];
    discarded = null;
    // 移っているあいだに届いた答えは、まだ読まれていない。書きかけがあれば、書いていた区分へ戻す
    section = back && back.answered ? "ai" : back && unsavedTexts(back).length > 0 ? back.section || "basic" : "basic";
    answerWaiting = false;
    return Boolean(shown);
  }

  /**
   * 開いていない資料へ届いた物の置き場。開いている資料の物なら null。
   * 番号が空の物は、どの資料の物か拡張側にも決められない（待つ間に番号の持ち主が替わったなど）。頼んだ資料を
   * 開いたままでなければ、いまの欄に混ぜず、写せる形で出す
   */
  function keptFor(message) {
    if (!shown) return null;
    const mine = message.id ? shown.detail.id === message.id : shown.detail.name === message.name;
    if (shown.detail.kind === message.kind && mine) return null;
    let one = kept.find(function (item) {
      if (item.kind !== message.kind) return false;
      return message.id ? !item.stray && item.id === message.id : item.name === message.name;
    });
    if (!one) {
      one = { kind: message.kind, id: message.id, name: message.name, drawing: null, section: "ai",
        question: "", notes: "", draft: null, proposal: null, chatLog: [] };
      kept.push(one);
    }
    one.answered = true;
    if (!message.id) setAdrift(one);
    return one;
  }

  /** この操作で使い終わった下書き・提案を片づける。ほかの資料の物は残す */
  function closeUsed(about, closes) {
    // 開いている1件は、操作の途中で番号が外れていることがある。そのときは名前で見る
    function used(target) {
      return target && target.kind === about.kind && (target.id ? target.id === about.id : target.name === about.name);
    }
    /* しまってある物は、番号の合う物だけ。外れた物は写してもらうために残してある */
    function usedAway(target) { return target && target.id && used(target); }
    if (closes === "draft") {
      if (draft && used(draft.target)) draft = null;
      for (const one of kept) if (one.draft && usedAway(one.draft.target)) one.draft = null;
    }
    if (closes === "proposal") {
      if (used(proposal)) proposal = closedProposal(proposal);
      for (const one of kept) if (usedAway(one.proposal)) one.proposal = closedProposal(one.proposal);
    }
  }

  /** 取り下げた資料の書きかけは残さない（取り下げる前に、残らないことを確かめてある） */
  function forget(about) {
    kept = kept.filter(function (one) { return one.kind !== about.kind || one.id !== about.id; });
    if (shown && shown.detail.kind === about.kind && shown.detail.id === about.id) shown.gone = true;
  }

  /**
   * 前の提案から、拡張側の控えが要る物（はじいた記述の行き先・移す案）を外す。拡張側が覚えているのは
   * いちばん新しい提案の分だけで、前の提案から押すと、番号の合う別の記述が入る
   */
  function withoutPlaces(old) {
    if (!old) return null;
    const proposals = old.proposals.filter(function (item) { return !item.destinations; });
    return proposals.length > 0 ? Object.assign({}, old, { proposals: proposals, misattributed: [] }) : null;
  }

  /** 打っている場所。画面に焦点が無いときに欄へ焦点を当てると、作者の打っている所から奪う */
  function typingPlace() {
    const place = { top: el.detail.scrollTop, slot: "" };
    const active = document.activeElement;
    if (!active || !active.dataset || !active.dataset.slot || !document.hasFocus() || !el.detail.contains(active)) {
      return place;
    }
    place.slot = active.dataset.slot;
    place.start = active.selectionStart;
    place.end = active.selectionEnd;
    place.direction = active.selectionDirection;
    place.inner = active.scrollTop;
    return place;
  }

  function returnToPlace(place) {
    if (place.slot) {
      for (const control of el.detail.querySelectorAll("[data-slot]")) {
        if (control.dataset.slot !== place.slot) continue;
        control.focus({ preventScroll: true });
        // 選ぶ欄とチェックには、選んだ範囲が無い
        if (typeof place.start === "number") control.setSelectionRange(place.start, place.end, place.direction);
        control.scrollTop = place.inner;
        break;
      }
    }
    el.detail.scrollTop = place.top;
  }

  /**
   * 詳細を描き直す。**打ちかけの字は残る**（同じ1件なら焦点と位置も。別の1件へ移るなら、前の1件の分を
   * しまう）ので、知らせを受けた側は字のことを考えずに呼んでよい。いまの内容で開き直すときは、先に
   * reopening を立てる
   */
  function renderDetail() {
    // 待っているあいだに別の1件へ替わっていたら、開き直しではない（前の1件の物は、いつもどおりしまう）
    const again = reopening && sameAsShown();
    let same = !again && sameAsShown();
    if (pressing || (same && composing)) {
      redrawWaiting = true;
      return;
    }
    composing = false;
    redrawWaiting = false;
    addLateFields = null;
    if (activeKind === "work") {
      // 描いてあった1件は捨てない（タブを戻したときに、打ちかけの字を引き継ぐ）
      renderWorkDetail();
      return;
    }
    // 作品情報を見ているあいだは、ここへ来ない。戻ったときに開き直す
    if (again) shown = null;
    reopening = false;
    const place = same ? typingPlace() : null;
    let returned = false;
    if (!same && !again) {
      const before = hasKeptMark();
      same = returned = changeRecord();
      if (before || hasKeptMark()) renderList();
    }
    if (detail && detail.addNotes) {
      if (!notesText.includes(detail.addNotes)) {
        notesText = detail.addNotes + (notesText.trim() ? "\\n" + notesText : "");
      }
      delete detail.addNotes;
      section = "ai";
    }
    if (wantSection && detail && wantSection.kind === detail.kind && wantSection.id === detail.id) {
      section = wantSection.key;
      wantSection = null;
    }
    const carried = same ? carryTyped() : {};
    if (!same && detail) for (const field of detail.fields) field.seen = ++seenCount;
    shown = detail && {
      detail: detail,
      inputs: {},
      // 欄を引き継いでも、前に送った［保存］はまだ着いていないかもしれない
      sent: same ? shown.sent : new Set(),
      settled: same ? shown.settled : {},
      // 取り下げた資料。移った先が届くまで描き直しても、書きかけはしまわない
      gone: same && shown.gone,
    };
    // 戻すボタンは作り直さない。中身だけ入れ替える
    el.detail.replaceChildren(el.reopen);
    if (!detail) {
      const empty = document.createElement("div");
      empty.id = "detail-empty";
      empty.className = "empty";
      empty.textContent = emptyDetailText();
      el.detail.appendChild(empty);
      return;
    }
    drawRecord(shown, carried);
    // 高さは画面に載せてからでないと測れない
    applyPendingGrow();
    if (place) returnToPlace(place);
    if (returned && hasTyped(shown)) {
      setStatus("「" + detail.name + "」に書いて、保存していない文字を戻しました。［保存］を押すまで反映されません。");
    }
  }

  /**
   * 編集の画面の区分（設計書6.125）。**見せる入れ物を替えるだけで、欄は作り直さず、消しもしない**
   * ——打ちかけの字と変換中の字は、隠れているあいだもそのまま残る。
   */
  const SECTIONS = [["basic", "基本"], ["check", "確認"], ["ai", "AI"], ["other", "その他"]];
  /** ふだん直さない欄。畳んでおき、いまの中身は見出しに出す */
  const FIELD_FOLDS = [
    { key: "name", title: "名前と読み", fields: ["name", "reading", "aliases", "aliasReadings"] },
    { key: "looks", title: "容姿の細目", fields: ["looks"] },
    { key: "marks", title: "人物の印", fields: ["isProtagonist", "isMob", "narrates", "narratesChapters", "dwellings"] },
    { key: "memo", title: "メモ", fields: ["authorNotes", "exportNote"] },
  ];

  function setSection(key) {
    section = key;
    if (key === "ai") answerWaiting = false;
    el.detail.dataset.section = key;
    for (const button of el.detail.querySelectorAll("button.section-tab")) {
      const on = button.dataset.tab === key;
      button.classList.toggle("active", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
      if (on && key === "ai") button.classList.remove("news");
    }
    refitFields();
  }

  /** 区分の見出しと入れ物を置く。main は「基本」のうち、畳まない欄の置き場 */
  function sectionPanes(detail) {
    const tabs = document.createElement("div");
    tabs.className = "section-tabs";
    tabs.setAttribute("role", "tablist");
    el.detail.appendChild(tabs);
    const panes = {};
    for (const [key, label] of SECTIONS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "section-tab";
      button.dataset.tab = key;
      button.setAttribute("role", "tab");
      button.textContent = label + (key === "check" && detail.checks ? " " + detail.checks : "");
      if (key === "ai" && answerWaiting) button.classList.add("news");
      button.addEventListener("click", function () {
        setSection(key);
        el.detail.scrollTop = 0;
      });
      tabs.appendChild(button);
      panes[key] = document.createElement("div");
      panes[key].className = "pane " + key;
      el.detail.appendChild(panes[key]);
    }
    panes.main = document.createElement("div");
    panes.main.className = "main-fields";
    panes.basic.appendChild(panes.main);
    for (const button of tabs.querySelectorAll("button.section-tab")) {
      button.classList.toggle("active", button.dataset.tab === section);
      button.setAttribute("aria-selected", button.dataset.tab === section ? "true" : "false");
    }
    el.detail.dataset.section = section;
    return panes;
  }

  /** 畳んで置く入れ物。開いたかどうかは、描き直しても、別の資料へ移っても覚えておく */
  function foldBox(key, title) {
    const box = document.createElement("details");
    box.open = openFolds.has(key);
    const summary = document.createElement("summary");
    const name = document.createElement("span");
    name.className = "k";
    name.textContent = title;
    summary.appendChild(name);
    const now = document.createElement("span");
    now.className = "now";
    summary.appendChild(now);
    box.appendChild(summary);
    box.addEventListener("toggle", function () {
      if (box.open) openFolds.add(key);
      else openFolds.delete(key);
      // 畳んであるあいだは高さを測れていない
      refitFields();
    });
    return { box: box, now: now };
  }

  function fieldFolds(detail, parent) {
    return FIELD_FOLDS.map(function (one) {
      const made = foldBox(one.key, one.title);
      made.box.className = "field-fold";
      // 欄が1つも無い種類では、見出しごと出さない
      made.box.hidden = true;
      const body = document.createElement("div");
      if (one.key === "marks") {
        // 一人称と宿りは、下の印を付けるときの手がかりになる
        for (const entry of detail.readOnly) body.appendChild(referenceLine(entry));
      }
      made.box.appendChild(body);
      parent.appendChild(made.box);
      return { key: one.key, fields: one.fields, box: made.box, now: made.now, body: body };
    });
  }

  /** 畳んだ見出しに、いまの中身を出す。打ちかけがあれば、畳んでいても分かるようにする */
  function describeFolds(folds, drawing) {
    const inputs = drawing.inputs;
    function has(key) { return Boolean(inputs[key] && textNow(inputs[key]).trim()); }
    for (const fold of folds) {
      let words = [];
      if (fold.key === "name") {
        const aliases = has("aliases") ? inputs.aliases.value.split("、").filter(function (one) { return one.trim(); }).length : 0;
        words = [has("reading") ? inputs.reading.value.trim() : "読みなし", aliases > 0 ? "別名" + aliases : ""];
        if (drawing.detail.fields.some(function (field) {
          return field.imeReading || (field.imeAliasReadings && field.imeAliasReadings.length > 0);
        })) words.push("IMEの読みあり");
      } else if (fold.key === "looks") {
        // 欄には項目の名前がいつも並ぶ。値のある行の名前だけを出す
        words = (inputs.looks ? textNow(inputs.looks) : "").split("\\n").map(function (line) {
          const at = line.search(/[：:=＝]/);
          return at > 0 && line.slice(at + 1).trim() ? line.slice(0, at).trim() : "";
        });
      } else if (fold.key === "marks") {
        words = [has("isProtagonist") ? "主人公" : "", has("isMob") ? "モブ・集団" : "",
          has("narrates") ? "地の文の語り手" : "", has("dwellings") ? "心と体が別の人物" : ""];
      } else {
        words = [has("authorNotes") ? "作者メモ" : "", has("exportNote") ? "資料用の補足" : ""];
      }
      fold.now.textContent = words.filter(Boolean).join("・") || "なし";
      fold.box.classList.toggle("changed", fold.fields.some(function (key) { return inputs[key] && isTyped(drawing, key); }));
    }
  }

  /** 確認の区分。判断を待っている物を先に出し、何十件も積もる変化と面は1行へ畳む */
  function drawChecks(pane, detail) {
    const entries = detail.reference || [];
    function of(group) {
      return entries.filter(function (entry) { return (entry.group || "") === group; });
    }
    const checks = of("check");
    if (checks.length === 0) pane.appendChild(addressNote("確認することはありません。"));
    for (const entry of checks) {
      const card = referenceLine(entry);
      card.className = "readonly check-card";
      pane.appendChild(card);
    }
    if (detail.addressNote) pane.appendChild(addressNote(detail.addressNote));
    for (const [group, title] of [["change", "作中での変化"], ["facet", "抽出で見えた面"], ["", "抽出の記録"]]) {
      const lines = of(group);
      if (lines.length === 0) continue;
      pane.appendChild(heading(title));
      for (const entry of lines) pane.appendChild(entry.brief ? referenceFold(entry) : referenceLine(entry));
    }
  }

  function referenceFold(entry) {
    const made = foldBox("reference:" + entry.label, entry.label);
    made.box.className = "readonly reference-fold";
    made.now.textContent = entry.brief;
    const line = referenceLine({ label: "", value: entry.value, action: entry.action, valueActions: entry.valueActions });
    line.className = "fold-body";
    made.box.appendChild(line);
    return made.box;
  }

  function referenceLine(entry) {
    const detail = shown.detail;
    const line = document.createElement("div");
    line.className = "readonly";
    const key = document.createElement("span");
    key.className = "k";
    key.textContent = entry.label;
    if (entry.label) line.appendChild(key);
    const value = document.createElement("span");
    value.className = "v";
    value.textContent = entry.value;
    line.appendChild(value);
    // 行に添える操作は6種類ある（DetailView の reference.action）。
    // **どれかは kind で決まる。** 見出しの文言から当てない
    if (entry.action) {
      const field = entry.action.field;
      const messageType = entry.action.kind || "promoteConflict";
      const button = document.createElement("button");
      button.className = "action secondary";
      button.textContent = entry.action.label;
      button.addEventListener("click", () => {
        post(messageType, {
          kind: detail.kind,
          id: detail.id,
          field: field,
        });
      });
      line.appendChild(button);
    }
    // 値ごとの操作（2026-09-26）。食い違いの値の1つを「こちらは誤り」
    // として一度で落とす札と、落とした値の「誤りの印を外す」札。
    // **どちらかは kind で決まる**（送る種別をそのまま使う）。
    // **送る値は拡張機能側が組んだものをそのまま返す**
    // （札の文字から切り出すと、頭だけ見せた長い値で取り違える）
    for (const valueAction of entry.valueActions || []) {
      const valueButton = document.createElement("button");
      valueButton.className = "action secondary value-action";
      valueButton.textContent = valueAction.label;
      valueButton.title = valueAction.title;
      valueButton.addEventListener("click", () => {
        post(valueAction.kind, {
          kind: detail.kind,
          id: detail.id,
          field: valueAction.field,
          value: valueAction.value,
        });
      });
      line.appendChild(valueButton);
    }
    return line;
  }

  /**
   * AIの答えが届いた。答えの出る区分を見せる。**欄に打っているときは替えない**
   * ——打っている欄が隠れて、続きの字がどこにも入らなくなる。見出しに印だけを付ける
   */
  function showAnswer() {
    if (section === "ai") return;
    const at = document.activeElement;
    if (at && at.dataset && at.dataset.slot && el.detail.contains(at) && document.hasFocus()) answerWaiting = true;
    else section = "ai";
  }

  /**
   * 1件を描く。**ボタンの中では、描いた1件（ここの detail）を使う**——描き直しを待つあいだに押されると、
   * 外側の detail は次に描く物になっていて、見えていない資料へ効いてしまう
   */
  function drawRecord(drawing, carried) {
    const detail = drawing.detail;
    if (detail.orphan) {
      const note = document.createElement("div");
      note.className = "note";
      note.textContent = detail.orphan;
      el.detail.appendChild(note);
    }
    const title = document.createElement("h2");
    title.textContent = detail.name;
    if (!detail.autoGenerated) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = "作者が確定";
      title.appendChild(badge);
    }
    const head = document.createElement("div");
    head.className = "record-head";
    head.appendChild(title);
    /*
      人物には相関図、場所には略図への入口を置く（設計書6.38.3・6.93.10）。その資料を開いているときに
      周りを見たくなる。押すと、その人物・場所を中心にした図が開く
    */
    const map = { character: ["相関図", "relationGraph", "を中心にした人物相関図を開きます"],
      location: ["略図", "locationSketch", "を選んだ状態で場所の略図を開きます"] }[detail.kind];
    if (map) {
      const mapButton = document.createElement("button");
      mapButton.type = "button";
      mapButton.className = "action secondary";
      mapButton.textContent = map[0];
      mapButton.title = detail.name + " " + map[2];
      mapButton.addEventListener("click", function () {
        post(map[1], { kind: detail.kind, id: detail.id });
      });
      head.appendChild(mapButton);
    }
    el.detail.appendChild(head);
    const panes = sectionPanes(detail);
    const folds = fieldFolds(detail, panes.basic);
    /** 欄を置く場所。ふだん直さない欄は、畳んだ見出しの下へ */
    function fieldParent(field) {
      const fold = folds.find(function (one) { return one.fields.indexOf(field.key) >= 0; });
      if (!fold) return panes.main;
      fold.box.hidden = false;
      return fold.body;
    }
    const inputs = drawing.inputs;
    /*
      **書き換えたことを、その場で見えるようにする**（設計書6.5.7）。

      人物の項目は10以上あり、保存ボタンはその下にある。名前を直しても
      ボタンが画面の外にあり、作者から「どうやったら保存できるか
      わからない」と言われた（2026-08-24）。変えたら帯が下に貼り付く。
    */
    let saveRow = null;
    let saveHint = null;
    let dropButton = null;
    let undropButton = null;
    function markChanged() {
      for (const key of Object.keys(inputs)) {
        const control = inputs[key];
        const wrap = control.closest ? control.closest(".field") : null;
        if (wrap) wrap.classList.toggle("changed", isTyped(drawing, key));
      }
      const dirty = hasTyped(drawing);
      describeFolds(folds, drawing);
      if (saveRow) saveRow.classList.toggle("dirty", dirty);
      if (dropButton) dropButton.hidden = !dirty;
      // 打ち始めたあとに戻すと、いま打った字が消える
      if (undropButton) undropButton.hidden = dirty || !discarded || !sameRecord(discarded.detail, detail);
      // 退けた記録から外すと詳細を読み直すので、保存前の書き換えが消える。
      // 書き換えのあるあいだは押させない
      const forgets = el.detail.querySelectorAll("button.forget-rejected");
      for (let i = 0; i < forgets.length; i++) {
        forgets[i].disabled = busy || dirty;
      }
      if (saveHint) {
        saveHint.textContent = dirty
          ? "変更があります。「保存」を押すまで反映されません。"
          : "保存すると、以後この項目は抽出で上書きされなくなります。";
      }
    }
    for (const field of detail.fields) {
      if (field.check) {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = field.value === "1";
        inputs[field.key] = box;
        fieldParent(field).appendChild(checkbox(field.label, box));
        continue;
      }
      // 決まった値から選ぶ項目は選択肢で出す。手入力にすると
      // 綴りの揺れた値が保存され、読み込み時の検証で落ちる
      if (field.choices) {
        const select = document.createElement("select");
        for (const choice of field.choices) {
          const option = document.createElement("option");
          option.value = choice.value;
          option.textContent = choice.label;
          if (choice.value === field.value) option.selected = true;
          select.appendChild(option);
        }
        inputs[field.key] = select;
        fieldParent(field).appendChild(labelled(field.label, select));
        continue;
      }
      const control = document.createElement(field.multiline ? "textarea" : "input");
      control.value = field.value;
      // 中身の量に合わせて高さを変える。固定の行数だと、
      // 紹介文のように少し長い文章が途中で隠れてしまう
      if (field.multiline) growWithContent(control);
      inputs[field.key] = control;
      // 裏で埋まった読みを、描き直さずにこの欄へ映すための目印（readingFilled）
      control.dataset.field = field.key;
      const wrap = labelled(field.label, control);
      // 短い3つは横に並べる
      if (["gender", "affiliation", "role"].indexOf(field.key) >= 0) wrap.classList.add("short");

      /*
        **押せるものを、押せる形で出す**（設計書6.5.6）。

        以前は datalist で候補を出していたが、Chromiumでは入力欄に
        何の印も出ない——作者からは「ドロップダウンが出ない」としか
        見えなかった（2026-08-24の指摘）。別名を札にして並べる。

        **手で書く道は残す。** 札だけにすると、まだ別名に無い名前へ
        変えられなくなる。
      */
      if (field.suggestions && field.suggestions.length > 0) {
        const chips = document.createElement("div");
        chips.className = "chips";
        const chipLabel = document.createElement("span");
        chipLabel.className = "chiplabel";
        chipLabel.textContent = "別名から選ぶ：";
        chips.appendChild(chipLabel);
        for (const suggestion of field.suggestions) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "chip";
          chip.textContent = suggestion;
          chip.title = suggestion + " を名前にします（いまの名前は別名へ移ります）";
          chip.addEventListener("click", function () {
            control.value = suggestion;
            markChanged();
            control.focus();
          });
          chips.appendChild(chip);
        }
        wrap.appendChild(chips);
      }
      if (field.hint) {
        const hint = document.createElement("p");
        hint.className = "hint";
        hint.textContent = field.hint;
        wrap.appendChild(hint);
      }
      /*
        IMEで打った読みの提案（設計書6.42.2。作者の裁定、2026-10-24）。
        作者が作った項目・別の読みが入っている項目には自動で書かないので、
        ここで見せて、押したら読みの欄へ入れる。**保存は作者が押す**——別名の札と
        同じく欄へ入れるだけにして、ほかの欄の書きかけを読み直しで消さない
      */
      if (field.imeReading) {
        const ime = document.createElement("div");
        ime.className = "chips";
        const imeLabel = document.createElement("span");
        imeLabel.className = "chiplabel";
        imeLabel.textContent = "IMEでは『" + field.imeReading + "』と打っています";
        ime.appendChild(imeLabel);
        const useIme = document.createElement("button");
        useIme.type = "button";
        useIme.className = "chip";
        useIme.textContent = "この読みにする";
        useIme.title = "読みの欄へ入れます（「保存」を押すと設定資料に入ります）";
        useIme.addEventListener("click", function () {
          control.value = field.imeReading;
          markChanged();
          control.focus();
        });
        ime.appendChild(useIme);
        wrap.appendChild(ime);
      }
      /*
        IMEで別名を打った読みの提案（設計書6.42.2）。名前の読みの提案と同じく、
        押したら別名の読みの欄のその別名の行へ入れるだけ。**保存は作者が押す**
      */
      if (field.imeAliasReadings && field.imeAliasReadings.length > 0) {
        for (const entry of field.imeAliasReadings) {
          const imeAlias = document.createElement("div");
          imeAlias.className = "chips";
          const aliasLabel = document.createElement("span");
          aliasLabel.className = "chiplabel";
          aliasLabel.textContent =
            "IMEでは『" + entry.alias + "』を『" + entry.reading + "』と打っています";
          imeAlias.appendChild(aliasLabel);
          const useAlias = document.createElement("button");
          useAlias.type = "button";
          useAlias.className = "chip";
          useAlias.textContent = "この読みにする";
          useAlias.title =
            "別名の読みの欄へ入れます（「保存」を押すと設定資料に入ります）";
          useAlias.addEventListener("click", function () {
            control.value = withAliasReadingLine(control.value, entry.alias, entry.reading);
            markChanged();
            control.focus();
          });
          imeAlias.appendChild(useAlias);
          wrap.appendChild(imeAlias);
        }
      }
      /*
        退けた関係（作者の裁定、2026-09-23）。関係欄の下に並べ、
        1件ずつ「退けた記録から外す」を押せるようにする。
        **外すのは記録だけで、関係そのものは戻さない**（戻すなら上の欄に書いて保存）。
        保存していない書き換えがあると、押したあとの読み直しで消えるので、
        そのあいだは押せなくする
      */
      if (field.rejected && field.rejected.length > 0) {
        const box = document.createElement("div");
        box.className = "rejected-relations";
        const title = document.createElement("p");
        title.className = "hint";
        title.textContent =
          "退けた関係（次の抽出と外部AIの提案は、これと同じ関係を足しません）：";
        box.appendChild(title);
        for (const entry of field.rejected) {
          const row = document.createElement("div");
          row.className = "row";
          const text = document.createElement("span");
          text.className = "sub";
          text.textContent = entry.target + "=" + entry.relation + "（" + entry.note + "）";
          row.appendChild(text);
          const forget = document.createElement("button");
          forget.type = "button";
          forget.className = "action secondary forget-rejected";
          forget.textContent = "退けた記録から外す";
          forget.disabled = busy;
          forget.title =
            "次の抽出や外部AIの提案が、この関係を足してよいことにします（関係そのものは戻しません）";
          forget.addEventListener("click", function () {
            post("forgetRejectedRelation", {
              kind: detail.kind,
              id: detail.id,
              target: entry.target,
              relation: entry.relation,
            });
          });
          row.appendChild(forget);
          box.appendChild(row);
        }
        wrap.appendChild(box);
      }
      fieldParent(field).appendChild(wrap);
    }

    drawing.mark = markChanged;
    saveRow = document.createElement("div");
    saveRow.className = "row saverow";
    const saveButton = document.createElement("button");
    saveButton.className = "action";
    saveButton.textContent = "保存";
    saveButton.disabled = busy;
    saveButton.addEventListener("click", function () {
      /*
        **変えた欄だけを、開いたときの値を添えて送る。** 開いている間に同期などで届いた直しは
        この画面に出ていないので、全部の欄を送ると、触っていない欄まで古い内容に戻してしまう
      */
      const edits = {};
      const bases = {};
      const seen = {};
      // 書けた字の続きを打った欄の、前に送った字。書けた値（bases）は、まだ画面に出していない
      const sentBefore = {};
      const fields = detail.fields;
      function send(field, text) {
        edits[field.key] = text;
        bases[field.key] = field.value;
      }
      // 番号は全部の欄の分を送る（名前の保存が別名を動かすように、送らない欄が変わることもある）
      for (const field of fields) seen[field.key] = field.seen;
      // 前の［保存］で送った欄は、開き直すまで毎回送る。元の字へ戻してもう一度押したときに
      // 「変えていない」と見て送らないと、前の［保存］の字がファイルに残る
      for (const field of fields) {
        if (!inputs[field.key] || (!isTyped(drawing, field.key) && !drawing.sent.has(field.key))) continue;
        drawing.sent.add(field.key);
        send(field, textOf(drawing, field.key));
        if (field.key in drawing.settled && isTyped(drawing, field.key)) {
          sentBefore[field.key] = drawing.settled[field.key];
        }
      }
      // 語り手の範囲は、印が付いていて初めて効く。印が外で外れていたら訊けるように、一緒に送る
      const narrates = fields.find(function (field) { return field.key === "narrates"; });
      if (narrates && inputs.narrates && "narratesChapters" in edits && !("narrates" in edits)) {
        send(narrates, inputs.narrates.checked ? "1" : "");
      }
      post("save", {
        kind: detail.kind, id: detail.id, openedName: detail.name,
        edits: edits, bases: bases, seen: seen, sentBefore: sentBefore,
      });
    });
    saveRow.appendChild(saveButton);
    dropButton = document.createElement("button");
    dropButton.className = "action secondary";
    dropButton.textContent = "書きかけを捨てる";
    dropButton.title = "上の欄を、いまの設定資料の内容に戻します";
    dropButton.addEventListener("click", function () {
      if (!detail.id) {
        // 行き先の無くなった1件。開き直す資料が無いので閉じる。捨てるのは欄の字だけで、相談の物は一覧の上に出す
        for (const key of Object.keys(drawing.inputs)) drawing.settled[key] = textNow(drawing.inputs[key]);
        closeRecord();
        return;
      }
      dropping = { kind: detail.kind, id: detail.id, name: detail.name };
      post("select", { kind: detail.kind, id: detail.id });
    });
    saveRow.appendChild(dropButton);
    undropButton = document.createElement("button");
    undropButton.className = "action secondary";
    undropButton.textContent = "捨てた書きかけを戻す";
    undropButton.addEventListener("click", function () {
      if (!discarded) return;
      shown = discarded;
      discarded = null;
      renderDetail();
    });
    saveRow.appendChild(undropButton);
    saveHint = document.createElement("span");
    saveHint.className = "sub";
    saveHint.style.fontSize = "11px";
    saveHint.style.opacity = "0.7";
    saveHint.textContent = "保存すると、以後この項目は抽出で上書きされなくなります。";
    saveRow.appendChild(saveHint);
    el.detail.appendChild(saveRow);

    // 初めの値を控えておく。**「変えた」かどうかは、これと比べて決める**。引き継いだ字は、そのあとで入れる
    for (const key of Object.keys(inputs)) {
      const control = inputs[key];
      const check = control.type === "checkbox";
      control.dataset.initial = check ? (control.checked ? "1" : "") : control.value;
      control.dataset.slot = "field:" + key;
      if (key in carried) {
        if (check) control.checked = carried[key] === "1";
        else control.value = carried[key];
      }
      control.addEventListener("input", markChanged);
      control.addEventListener("change", markChanged);
    }
    markChanged();

    /*
      判定が済んでから届く欄（地の文の語り手の印。2026-12-06）を、描き直さずに足す。
      描き直すと、作者がほかの欄に書きかけていた値が消える。足した欄も保存と
      変更の印は同じ inputs で扱う
    */
    addLateFields = function (fields) {
      for (const field of fields) {
        if (inputs[field.key]) continue;
        const control = document.createElement("input");
        if (field.check) {
          control.type = "checkbox";
          control.checked = field.value === "1";
          fieldParent(field).appendChild(checkbox(field.label, control));
        } else {
          control.value = field.value;
          fieldParent(field).appendChild(labelled(field.label, control));
        }
        inputs[field.key] = control;
        control.dataset.initial = field.check ? (control.checked ? "1" : "") : control.value;
        control.dataset.slot = "field:" + field.key;
        control.addEventListener("input", markChanged);
        control.addEventListener("change", markChanged);
        field.seen = ++seenCount;
        drawing.detail.fields.push(field);
      }
      markChanged();
    };

    /*
      ── AIで再読込（設計書6.31.1。承認制）

      もとは「AIで項目を充実させる」。実データで、別人の場面の記述が
      混ざった記録ができていたため、**書き足すだけでなく読み直せる**
      操作にした。作者は留意点を添えられる（空でも押せる）。
    */
    panes.ai.appendChild(heading("AIで再読込"));
    const enrichHint = document.createElement("div");
    enrichHint.className = "readonly";
    enrichHint.textContent =
      "本文を読み直して、上の各項目に入れる内容を提案させます。反映するかは項目ごとに選べます。" +
      "気になることがあれば、下の留意点に書いてください。";
    panes.ai.appendChild(enrichHint);

    const notes = document.createElement("textarea");
    notes.placeholder =
      "例：他の登場人物〇〇の情報が混入しています。（空のままでも実行できます）";
    // 中身の量に合わせて高さを変える。何行書いたか見えないと直せない
    growWithContent(notes);
    // 書きかけを復元する。再描画で消えると入力できないのと同じ
    notes.dataset.slot = "notes";
    notes.value = notesText;
    notes.addEventListener("input", function () {
      notesText = notes.value;
    });
    panes.ai.appendChild(labelled("留意点（空欄でも押せます）", notes));

    const enrichRow = document.createElement("div");
    enrichRow.className = "row";
    const enrichButton = document.createElement("button");
    enrichButton.className = "action";
    enrichButton.textContent = "AIで再読込";
    enrichButton.disabled = busy;
    enrichButton.addEventListener("click", function () {
      post("enrich", {
        kind: detail.kind,
        id: detail.id,
        notes: notes.value.trim(),
      });
    });
    enrichRow.appendChild(enrichButton);
    panes.ai.appendChild(enrichRow);

    if (proposal) panes.ai.appendChild(renderProposal());

    // ── AIに相談する（質問と掘り下げを1つにまとめたもの）
    panes.ai.appendChild(heading("AIに相談する"));
    const chatHint = document.createElement("div");
    chatHint.className = "readonly";
    chatHint.textContent =
      "質問にも、掘り下げたい観点にも使えます。空欄で押すと全体的に掘り下げます。" +
      "答えは項目には入らず、残したいものだけメモとして追記できます。";
    panes.ai.appendChild(chatHint);

    for (const turn of chatLog) panes.ai.appendChild(renderTurn(turn));
    if (draft) panes.ai.appendChild(renderDraft());

    const question = document.createElement("textarea");
    // 例は種別ごとに変える。能力を見ているのに「嘘をついた理由」と出ると、
    // 何を聞ける機能なのか伝わらない
    question.placeholder = CHAT_EXAMPLES[detail.kind] || CHAT_EXAMPLES.character;
    question.rows = 2;
    // 書きかけを復元する。再描画で消えると入力できないのと同じ
    question.dataset.slot = "question";
    question.value = questionText;
    question.addEventListener("input", function () {
      questionText = question.value;
    });
    // 上の項目と同じく見出しを付ける。
    // 見出しの無い入力欄は、直前のやり取りの続きに見えて気づかれない
    panes.ai.appendChild(labelled("聞きたいこと（空欄でも押せます）", question));

    const askRow = document.createElement("div");
    askRow.className = "row";
    const askButton = document.createElement("button");
    askButton.className = "action";
    askButton.textContent = "AIに聞く";
    askButton.disabled = busy;
    askButton.addEventListener("click", function () {
      const text = question.value.trim();
      // 空欄のまま押されたら全体的な掘り下げとして扱う。
      // そのとき出す文は作者が書いたものではないので、
      // 何を頼んだのかが読んで分かる文にし、字体でも区別する
      chatLog.push({
        role: "author",
        text: text || "観点を指定せず、全体的に掘り下げるよう頼みました。",
        unspecified: text === "",
      });
      post("chat", { kind: detail.kind, id: detail.id, question: text });
      questionText = "";
      renderDetail();
    });
    askRow.appendChild(askButton);
    panes.ai.appendChild(askRow);

    drawChecks(panes.check, detail);

    // ── 別人に分ける（設計書6.5.8）
    // **取り下げの真上に置く。** どちらも「この記録そのものを直す」操作なので
    // 並べる。ただし分けるのは消す操作ではないので、danger にはしない。
    //
    // **押せるものを、押せる形で出す**（6.5.6と同じ。datalistは使わない）
    if (detail.separable && detail.separable.length > 0) {
      panes.other.appendChild(heading("別の人物に分ける"));
      const sepHint = document.createElement("div");
      sepHint.className = "readonly";
      sepHint.textContent =
        "同じ人の別の呼び方ではなく、別人だった呼び名を選んでください。" +
        "名前だけの人物ができます。紹介や登場話はこちらに残るため、" +
        "「設定資料を抽出」をもう一度実行すると本文から入ります。";
      panes.other.appendChild(sepHint);

      const sepChips = document.createElement("div");
      sepChips.className = "chips";
      const sepLabel = document.createElement("span");
      sepLabel.className = "chiplabel";
      sepLabel.textContent = "別人にする呼び名：";
      sepChips.appendChild(sepLabel);
      for (const alias of detail.separable) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "chip";
        chip.textContent = alias;
        chip.disabled = busy;
        chip.title = alias + " を別の人物として切り出します";
        chip.addEventListener("click", function () {
          // 確認は拡張機能側で出す。WebViewのconfirmは使えない
          post("separate", { kind: detail.kind, id: detail.id, alias: alias });
        });
        sepChips.appendChild(chip);
      }
      panes.other.appendChild(sepChips);
    }

    // ── 取り下げ
    // **いちばん下に置く。** AIの抽出は誤った記録を作る（名前が「null」の
    // 組織が実データにできていた）ので消せる手段は要るが、
    // 編集欄や相談の近くにあると押し間違える
    panes.other.appendChild(heading("この記録を取り下げる"));
    const retireHint = document.createElement("div");
    retireHint.className = "readonly";
    retireHint.textContent =
      "一覧から消します。ファイルは消さず、回復用の場所へ移すのであとから戻せます。" +
      "AIが作った中身の無い記録を片づけるためのものです。";
    panes.other.appendChild(retireHint);

    const retireRow = document.createElement("div");
    retireRow.className = "row";
    const retireButton = document.createElement("button");
    retireButton.className = "action danger";
    retireButton.textContent = "取り下げる";
    retireButton.disabled = busy;
    retireButton.addEventListener("click", function () {
      // 確認は拡張機能側で出す。WebViewのconfirmは使えない
      post("retire", { kind: detail.kind, id: detail.id, unsaved: hasUnsaved() });
    });
    retireRow.appendChild(retireButton);
    panes.other.appendChild(retireRow);
  }

  function renderProposal() {
    const box = document.createElement("div");
    box.className = "note proposal";

    const banner = document.createElement("div");
    banner.className = "banner";
    banner.textContent =
      "提案です。まだ保存していません。反映する項目にチェックを入れてください。";
    box.appendChild(banner);

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = proposal.model;
    box.appendChild(meta);

    // 照合で除いたものがあれば、そのことを先に出す。
    // 黙って減らすと、出なかったのが「無かった」のか分からない
    if (proposal.notice) {
      const notice = document.createElement("div");
      notice.className = "readonly";
      notice.textContent = proposal.notice;
      box.appendChild(notice);
    }

    const controls = [];

    // 提案が1件も無いことがある（混入の指摘だけが返った場合）。
    // 押しても何も起きないボタンを出さない
    if (proposal.proposals.length === 0) {
      if ((proposal.misattributed || []).length > 0) {
        box.appendChild(renderMisattributed());
      }
      return box;
    }

    // 項目が多いと、反映のたびに下まで送ることになる。上にも同じ操作を置く
    box.appendChild(bulkRow(controls));
    for (const item of proposal.proposals) {
      const row = document.createElement("div");
      row.className = "field-row";

      const head = document.createElement("div");
      head.className = "head";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = item.selected;
      check.id = "prop-" + item.key;
      head.appendChild(check);
      const label = document.createElement("label");
      label.textContent = item.label;
      label.htmlFor = check.id;
      head.appendChild(label);
      if (item.before && !item.destinations) {
        // 既にある内容を置き換える提案は、目立たせて既定で選ばない
        const warn = document.createElement("span");
        warn.className = "overwrite";
        warn.textContent = "現在の内容を置き換えます";
        head.appendChild(warn);
      }
      row.appendChild(head);

      if (item.before) {
        const before = document.createElement("div");
        before.className = "before";
        const key = document.createElement("span");
        key.className = "k";
        key.textContent = "現在:";
        before.appendChild(key);
        before.appendChild(document.createTextNode(item.before));
        row.appendChild(before);
      }

      // なぜその案なのか（移す案の「ほかの語り手の場面だけの話」）
      if (item.note) {
        const note = document.createElement("div");
        note.className = "readonly";
        note.textContent = item.note;
        row.appendChild(note);
      }

      // 移す案は、入力欄の代わりに移し先を選ばせる（値は人物の id。空は外すだけ）
      let editor;
      if (item.destinations) {
        editor = document.createElement("select");
        for (const destination of item.destinations) {
          const option = document.createElement("option");
          option.value = destination.id;
          option.textContent = destination.name;
          editor.appendChild(option);
        }
        editor.value = item.after;
        editor.addEventListener("change", function () {
          item.after = editor.value;
        });
      } else {
        editor = document.createElement(item.multiline ? "textarea" : "input");
        editor.value = item.after;
        // 提案は長いことが多い。隠れていると、何を反映するのか読めない
        if (item.multiline) growWithContent(editor);
        // 選択と手直しを提案側へ書き戻す。再描画で元へ戻さないため
        editor.addEventListener("input", function () {
          item.after = editor.value;
        });
      }
      editor.dataset.slot = "proposal:" + item.key;
      check.addEventListener("change", function () {
        item.selected = check.checked;
      });
      row.appendChild(editor);

      controls.push({ key: item.key, check: check, editor: editor });
      box.appendChild(row);
    }

    box.appendChild(bulkRow(controls));
    if ((proposal.misattributed || []).length > 0) {
      box.appendChild(renderMisattributed());
    }
    return box;
  }

  /**
   * はじいた記述の行き先（設計書6.31.2）。
   *
   * **捨てない。** AIが「これは別人のものだ」と分けた記述を、
   * 本来のレコードへ入れるか、新しいレコードを起こすかで残す。
   * どちらも**押すまで何も書かない。**
   */
  function renderMisattributed() {
    const box = document.createElement("div");
    box.className = "note";

    const banner = document.createElement("div");
    banner.className = "banner";
    banner.textContent =
      "はじいた情報の行き先です。押すまで何も書き込みません。";
    box.appendChild(banner);

    const hint = document.createElement("div");
    hint.className = "readonly";
    hint.textContent = proposal.placeable
      ? "この記録のものではないと判断された記述です。行き先を選ぶと、そちらへ入ります。" +
        "「破棄」を押すとこの一覧も消えます（もう一度「AIで再読込」を押せば作り直せます）。"
      : "この記録のものではないと判断された記述です。登場人物のほかは行き先を選べないため、" +
        "ここでは内容の確認だけできます。";
    box.appendChild(hint);

    for (const item of proposal.misattributed) {
      const row = document.createElement("div");
      row.className = "field-row";

      const head = document.createElement("div");
      head.className = "head";
      const label = document.createElement("label");
      label.textContent = item.belongsTo + " の「" + item.fieldLabel + "」";
      // 項目名だけの見出しと違って長くなる。折り返さないと、
      // 幅の狭いパネルで名前が枠からはみ出す
      label.style.whiteSpace = "normal";
      head.appendChild(label);
      row.appendChild(head);

      const value = document.createElement("div");
      value.className = "before";
      const valueKey = document.createElement("span");
      valueKey.className = "k";
      valueKey.textContent = "内容:";
      value.appendChild(valueKey);
      value.appendChild(document.createTextNode(item.value));
      row.appendChild(value);

      const evidence = document.createElement("div");
      evidence.className = "before";
      const evidenceKey = document.createElement("span");
      evidenceKey.className = "k";
      evidenceKey.textContent = "根拠:";
      evidence.appendChild(evidenceKey);
      evidence.appendChild(document.createTextNode(item.evidence));
      row.appendChild(evidence);

      if (proposal.placeable) {
        const actions = document.createElement("div");
        actions.className = "row";
        const place = document.createElement("button");
        place.className = "action secondary";
        place.textContent =
          item.destination.kind === "existing"
            ? "「" + item.destination.name + "」へ挿入する"
            : "新しいレコードを起こす";
        // 一度書き込んだものは押し直させない。二重に入る
        place.disabled = busy || Boolean(item.placed && item.placed.ok);
        place.addEventListener("click", function () {
          post("placeMisattributed", { index: item.index });
        });
        actions.appendChild(place);
        row.appendChild(actions);

        if (item.destination.kind === "new") {
          const newHint = document.createElement("div");
          newHint.className = "readonly";
          newHint.textContent =
            "「" + item.belongsTo + "」に当たる記録が見つかりませんでした。" +
            "押すと、この1項目だけを持つ記録ができます。";
          row.appendChild(newHint);
        }
      }

      // 押した結果は、その行に出す。どれが済んだのか分からなくなるため
      if (item.placed) {
        const result = document.createElement("div");
        result.className = item.placed.ok ? "readonly" : "overwrite";
        result.textContent = item.placed.message;
        row.appendChild(result);
      }

      box.appendChild(row);
    }
    return box;
  }

  /**
   * 提案の一括操作。上下の両方に同じものを置く。
   *
   * controls は行を作りながら push される配列で、
   * 押された時点の中身を見る。上の行を先に作れるのはそのため。
   */
  function bulkRow(controls) {
    // 描き直しを待つあいだに押されても、見えていた提案へ効かせる
    const held = proposal;
    const row = document.createElement("div");
    row.className = "bulk";

    const selectAll = document.createElement("button");
    selectAll.className = "action secondary";
    selectAll.textContent = "すべて選ぶ";
    selectAll.addEventListener("click", function () {
      // 現在の内容を置き換える提案も含めて選ぶ。
      // 押した本人の意思なので、ここで勝手に除かない
      for (const item of held.proposals) item.selected = true;
      renderDetail();
    });
    row.appendChild(selectAll);

    const clearAll = document.createElement("button");
    clearAll.className = "action secondary";
    clearAll.textContent = "選択を解除";
    clearAll.addEventListener("click", function () {
      for (const item of held.proposals) item.selected = false;
      renderDetail();
    });
    row.appendChild(clearAll);

    const apply = document.createElement("button");
    apply.className = "action";
    apply.textContent = "選んだ項目を反映";
    apply.disabled = busy;
    apply.addEventListener("click", function () {
      const values = {};
      // 案を作ったときの値。いまの資料と違えば、拡張側が訊いてから書く
      const bases = {};
      let count = 0;
      for (const control of controls) {
        if (!control.check.checked) continue;
        values[control.key] = control.editor.value;
        const made = held.proposals.find(function (item) { return item.key === control.key; });
        if (made) bases[control.key] = made.before;
        count++;
      }
      if (count === 0) {
        setStatus("反映する項目が選ばれていません。", true);
        return;
      }
      if (!held.id) {
        setStatus("同じ名前の資料が2件あるか、番号が別の資料のものになったため、反映していません。" +
          "一覧で選び直してから、もう一度［AIで再読込］を押してください。", true);
        return;
      }
      post("applyProposal", {
        kind: held.kind,
        id: held.id,
        openedName: held.name,
        values: values,
        bases: bases,
      });
    });
    row.appendChild(apply);

    const discard = document.createElement("button");
    discard.className = "action secondary";
    discard.textContent = "破棄";
    discard.addEventListener("click", function () {
      if (proposal === held) proposal = null;
      setStatus("提案を破棄しました。保存はしていません。");
      renderDetail();
    });
    row.appendChild(discard);
    return row;
  }

  function renderDraft() {
    // 描き直しを待つあいだに押されても、見えていた下書きへ効かせる
    const held = draft;
    const box = document.createElement("div");
    box.className = "note draft";

    const banner = document.createElement("div");
    banner.className = "banner";
    banner.textContent = "下書きです。まだ保存していません。内容を確認し、必要なら直してから追記してください。";
    box.appendChild(banner);

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = (draft.topic || "全体") + " / " + draft.model;
    box.appendChild(meta);

    const body = document.createElement("textarea");
    body.dataset.slot = "draft";
    body.value = draft.text;
    body.rows = 8;
    // 手直しした内容を draft 側へ書き戻す。
    // 再描画で作者の直しが元へ戻るのは、AIの文章より惜しい
    body.addEventListener("input", function () {
      held.text = body.value;
    });
    box.appendChild(body);

    const row = document.createElement("div");
    row.className = "row";
    const approve = document.createElement("button");
    approve.className = "action";
    approve.textContent = "追記する";
    approve.disabled = busy;
    approve.addEventListener("click", function () {
      if (!held.target.id) {
        setStatus("同じ名前の資料が2件あるか、番号が別の資料のものになったため、追記していません。" +
          "入力した文字をコピーしてから、一覧で選び直してください。", true);
        return;
      }
      post("approveNote", {
        kind: held.target.kind,
        id: held.target.id,
        openedName: held.target.name,
        topic: held.topic,
        text: body.value,
        source: held.source,
      });
    });
    row.appendChild(approve);

    const discard = document.createElement("button");
    discard.className = "action secondary";
    discard.textContent = "破棄";
    discard.addEventListener("click", function () {
      if (draft === held) draft = null;
      setStatus("下書きを破棄しました。保存はしていません。");
      renderDetail();
    });
    row.appendChild(discard);
    box.appendChild(row);
    return box;
  }

  function renderNote(note) {
    const open = detail;
    const box = document.createElement("div");
    box.className = "note";
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent =
      (note.source === "chat" ? "質問への回答" : "掘り下げ") +
      " / " + (note.topic || "全体") +
      " / " + note.model +
      " / " + (note.createdAt || "").slice(0, 10);
    box.appendChild(meta);

    const body = document.createElement("div");
    // html は拡張機能側で無害化・整形済み（core/markdownLite.ts）
    body.className = "body rendered";
    body.innerHTML = note.html;
    box.appendChild(body);

    const row = document.createElement("div");
    row.className = "row";
    const remove = document.createElement("button");
    remove.className = "action secondary";
    remove.textContent = "削除";
    remove.disabled = busy;
    remove.addEventListener("click", function () {
      post("deleteNote", { kind: open.kind, id: open.id, noteId: note.id });
    });
    row.appendChild(remove);
    box.appendChild(row);
    return box;
  }

  function renderTurn(turn) {
    const box = document.createElement("div");
    box.className = "chat-turn " + turn.role;
    const who = document.createElement("div");
    who.className = "who";
    // 「あなた」だけでは何の欄か分からない、という指摘があった。
    // 何を見ているのかが読んで分かる見出しにする
    who.textContent = turn.role === "author" ? "聞いたこと" : "AIの回答";
    box.appendChild(who);
    const body = document.createElement("div");
    body.className = "body";
    if (turn.role === "author" && turn.unspecified) {
      body.classList.add("unspecified");
    }
    if (turn.role === "assistant" && turn.html) {
      // AIの応答はMarkdownで返ってくる。記号のまま見せない。
      // html は拡張機能側で無害化・整形済み
      body.classList.add("rendered");
      body.innerHTML = turn.html;
    } else {
      body.textContent = turn.text;
    }
    box.appendChild(body);

    if (turn.role === "assistant") {
      const row = document.createElement("div");
      row.className = "row";
      const keep = document.createElement("button");
      keep.className = "action secondary";
      keep.textContent = "この回答をメモにする";
      keep.disabled = busy;
      keep.addEventListener("click", function () {
        // すぐには保存せず、手直しできる下書きにする。
        // AIの文章をそのまま残したいとは限らない
        draft = {
          topic: turn.question || "",
          text: turn.text,
          model: turn.model || "",
          source: "chat",
          target: turn.target,
        };
        setStatus("下書きにしました。内容を確認して「追記する」を押してください。");
        renderDetail();
      });
      row.appendChild(keep);
      box.appendChild(row);
    }
    return box;
  }

  /**
   * 反映した提案を片づける。**はじいた記述の行き先は残す**——丸ごと消すと、項目を反映した拍子に行き先の
   * 一覧が消え、もう一度AIを呼ばないと選べなくなる（設計書6.31.2）
   */
  function closedProposal(used) {
    return (used.misattributed || []).length > 0 ? Object.assign({}, used, { proposals: [] }) : null;
  }

  /**
   * 操作のあとに別の資料へ移っていたら、開いている資料はそのままにして、一覧だけを新しくする。
   * 元の資料へ引き戻すと、移った先で打ち始めた字が消える
   */
  function savedElsewhere(message) {
    // 取り下げの答えには詳細が無い。取り下げた1件が添えてある
    const about = message.detail || message.retired;
    if (!about) return false;
    // 行き先が無くなって番号を外した1件（orphan）は、一覧で何も選ばれていない。写してもらう字があるうちは残す
    const stranded = !selected && detail && detail.orphan && (hasUnsaved() || draft || proposal);
    if (!selected && !stranded) return false;
    if (selected && selected.id === about.id && selected.kind === about.kind) return false;
    if (!stranded && !message.bySaveButton && !message.retired) {
      // 別の資料への追記・反映なら、その資料を見せる。作者が自分で移ったか、書きかけの字があれば動かさない
      const arriving = !detail || detail.id !== selected.id || detail.kind !== selected.kind;
      if (!arriving && !hasUnsaved()) return false;
    }
    groups = message.groups;
    receiveMergeCandidates(message);
    if (message.workInfo) workInfo = message.workInfo;
    if (message.retired) forget(message.retired);
    closeUsed(about, message.closes);
    renderTabs();
    renderList();
    renderPendingUpdates(message.pendingUpdates);
    renderDuplicateIds(message.duplicateIds, message.repairStopped);
    renderDetail();
    setStatus(message.bySaveButton ? "「" + message.detail.name + "」を保存しました。" : message.notice);
    return true;
  }

  /** 開いている1件の欄。描いてある物と次に描く物が別なら、両方（変換の終わりを待っているあいだ） */
  function openFields(key) {
    const details = shown && shown.detail !== detail ? [detail, shown.detail] : [detail];
    return details.flatMap(function (one) {
      return one.fields.filter(function (field) { return field.key === key; });
    });
  }

  /**
   * 1件の名前が、この画面の保存で変わった。持ち越す提案と相談の答えも新しい名前で覚え直す。
   * **保存の前に開いていた名前と同じものだけ**——番号だけで合わせると、番号の持ち主が替わったあとの保存で、
   * 別の資料への答えにいまの名前が付き、行き先の確かめを通ってしまう
   */
  function followName(record, name, proposal, chatLog) {
    for (const held of [proposal].concat(chatLog.map(function (turn) { return turn.target; }))) {
      if (held && held.kind === record.kind && held.id === record.id && held.name === record.name) {
        held.name = name;
      }
    }
  }

  /** 書けた［保存］の値を、描いてある1件の「見ていた値」にする。1つでも当てはまれば true */
  function takeWritten(drawing, message) {
    let matched = false;
    for (const field of drawing.detail.fields) {
      const entry = message.values[field.key];
      const control = drawing.inputs[field.key];
      // 番号が違えば、送ったあとに別の値を見せている。そこから打った字は、拡張側に訊かせる
      if (!entry || !control || entry.seen !== field.seen) continue;
      matched = true;
      field.value = entry.now;
      delete field.latest;
      control.dataset.initial = plainLines(entry.now);
      drawing.settled[field.key] = entry.sent;
    }
    return matched;
  }

  /**
   * 一覧の知らせに添えて届く重複の候補を受け取る。**知らせに無ければ触らない**（古い形）。
   * 届いたら、押して待っていたボタンを戻す（届いた一覧が正しい残りである）
   */
  function receiveMergeCandidates(message) {
    if (!Array.isArray(message.mergeCandidates)) return;
    mergeCandidates = message.mergeCandidates;
    mergeBlocked = message.mergeBlocked || "";
    mergePending.clear();
    // もう無いまとまりの選びかけは捨てる（［戻す］でまた出たときは、初めの形から）
    const alive = new Set(mergeCandidates.map(function (candidate) { return candidate.ids.join("|"); }));
    for (const key of Array.from(mergeChoices.keys())) if (!alive.has(key)) mergeChoices.delete(key);
    worldGroups = message.worldGroups || [];
    worldPending = false;
    const keptGroups = new Set(worldGroups.map(worldKey));
    for (const key of Array.from(worldChoices.keys())) if (!keptGroups.has(key)) worldChoices.delete(key);
  }

  el.search.addEventListener("input", renderList);
${settingsReaderScript}
  window.addEventListener("message", function (event) {
    const message = event.data;
    // 資料の一覧を替える知らせには、読む画面の一覧も添えてある
    receiveMessage(message);
    receiveReaderItems(message.readingItems);
  });

  function receiveMessage(message) {
    switch (message.type) {
      case "reading":
        receiveReaderPage(message);
        break;
      case "init":
        groups = message.groups;
        receiveMergeCandidates(message);
        if (message.workInfo) workInfo = message.workInfo;
        renderTabs();
        renderList();
        renderPendingUpdates(message.pendingUpdates);
        renderDuplicateIds(message.duplicateIds, message.repairStopped);
        setStatus(message.notice || "");
        break;
      case "detail":
        // 作者が一覧で選んだ。書きかけがあれば残し、無ければいまの内容で開き直す
        detail = message.detail;
        if (sameAsShown()) {
          const drop = Boolean(dropping && sameRecord(dropping, detail));
          reopening = drop || !hasTyped(shown);
          discarded = drop && hasTyped(shown) ? shown : null;
        }
        dropping = null;
        renderDetail();
        break;
      /*
        番号の重なりを直した（設計書5.5.5.1）。開いている1件が、直したあとのどれかを
        名前で決める。決まれば番号だけを合わせ、書きかけは残す。同じ名前どうしで
        決まらなければ閉じる——別の人物へ保存するより、選び直してもらうほうがよい。
        書きかけがあれば閉じずに残し、番号だけを外して［保存］の行き先を無くす。
        直す前に保存してもらうことはできない（重なっている間は保存も断られる）
      */
      case "renumbered": {
        renumberReader(message.records);
        for (const one of kept) {
          const nextId = one.id && renumberedId(message.records, one);
          if (one.proposal) one.proposal.id = renumberedId(message.records, one.proposal);
          // 相談の答えから作った下書きは、行き先を答えと分け合っている。2度は替えない
          for (const target of new Set([one.draft].concat(one.chatLog).map(function (held) { return held && held.target; }))) {
            if (target) target.id = renumberedId(message.records, target);
          }
          one.id = nextId;
          if (one.drawing) one.drawing.detail.id = nextId;
          // どちらの資料か決められない。欄へは戻さない
          if (!nextId) setAdrift(one);
        }
        // 捨てた書きかけと、答えを待っている［書きかけを捨てる］も、同じ資料を指し続ける
        if (discarded) discarded.detail.id = renumberedId(message.records, discarded.detail);
        if (dropping) dropping.id = renumberedId(message.records, dropping);
        if (kept.length > 0) renderList();
        // 提案と相談の答えは、別の資料を開いていても番号を合わせる
        if (proposal) proposal.id = renumberedId(message.records, proposal);
        const targets = new Set(chatLog.map(function (turn) { return turn.target; }));
        if (draft) targets.add(draft.target);
        for (const target of targets) {
          if (target) target.id = renumberedId(message.records, target);
        }
        // 描いてある1件と、次に描く1件が別の物のことがある（ボタンや変換が終わるのを待っているあいだ）
        const drawnSame = sameAsShown();
        if (shown && !drawnSame) shown.detail.id = renumberedId(message.records, shown.detail);
        if (!detail) break;
        const same = message.records.some(function (record) {
          return record.kind === detail.kind && record.oldId === detail.id;
        });
        if (!same) break;
        const nextId = renumberedId(message.records, detail);
        if (nextId) {
          detail.id = nextId;
          if (drawnSame) shown.detail.id = nextId;
          selected = { kind: detail.kind, id: detail.id };
        } else if (draft || proposal || (drawnSame && hasTyped(shown))) {
          keepWithoutId("同じ名前が2件あり、どちらを開いていたか分からないため、");
          renderList();
          renderDetail();
        } else {
          // 問いや留意点だけがあれば、番号を外してしまう（古い番号のままだと、いまの持ち主を開いたときに入る）
          if (drawnSame) shown.detail.id = "";
          detail = null;
          selected = null;
          renderDetail();
        }
        break;
      }
      /*
        原稿でIMEの読みを拾い、空だった読みを裏で埋めた（設計書6.42.2）。
        **開いている項目の読みの欄だけを書き換え、描き直さない**——描き直すと
        ほかの欄の書きかけが消える。映さないと、空のまま残った欄が次の［保存］で
        埋めた読みを消してしまう。作者が読みの欄に打ちかけていたら触らない
      */
      case "readingFilled": {
        if (!detail || detail.kind !== message.kind || detail.id !== message.id) break;
        // 別の1件を描くのを待っている。画面の欄は、まだ前の1件の物
        if (activeKind !== "work" && !sameAsShown()) break;
        /*
          別名の読みを裏で埋めたとき（設計書6.42.2）。名前の読みと同じ理由で、
          別名の読みの欄が書きかけでなければ、その別名の行だけを書き換える。
          作者がその別名に読みを書いていたら触らない
        */
        if (message.alias) {
          const aliasControl = el.detail.querySelector('[data-field="aliasReadings"]');
          if (!aliasControl || aliasControl.value !== aliasControl.dataset.initial) break;
          if (aliasReadingLineOf(aliasControl.value, message.alias) !== "") break;
          const next = withAliasReadingLine(aliasControl.value, message.alias, message.reading);
          aliasControl.value = next;
          aliasControl.dataset.initial = next;
          const seen = ++seenCount;
          for (const field of openFields("aliasReadings")) {
            field.value = next;
            field.seen = seen;
            if (field.imeAliasReadings) {
              field.imeAliasReadings = field.imeAliasReadings.filter(function (entry) {
                return entry.alias !== message.alias;
              });
            }
          }
          break;
        }
        const control = el.detail.querySelector('[data-field="reading"]');
        if (!control || control.value !== control.dataset.initial) break;
        if (control.value.trim() !== "") break;
        control.value = message.reading;
        control.dataset.initial = message.reading;
        const seen = ++seenCount;
        for (const field of openFields("reading")) {
          field.value = message.reading;
          field.seen = seen;
          delete field.imeReading;
        }
        break;
      }
      /*
        呼び合いの絞りを切り替えた結果（設計書6.92）。

        一覧（作品情報）と、開いている1件の節を**一緒に**入れ替える。
        片方だけだと、同じ画面に別の絞りの結果が並ぶ。
      */
      case "addresses":
        if (message.workInfo) workInfo = message.workInfo;
        // 押してから届くまでに別の資料へ移っていたら、開いている資料はそのままにする
        if (message.detail && detail && detail.kind === message.detail.kind && detail.id === message.detail.id) {
          detail = message.detail;
        }
        renderTabs();
        renderList();
        renderDetail();
        askReader();
        break;
      case "narratorFields": {
        // 一人称の作品と分かった（2026-12-06）。開いている人物に語り手の欄がまだ無ければ足す
        if (!detail || detail.kind !== "character" || !addLateFields) break;
        const late = message.fields[detail.id];
        const has = detail.fields.some(function (field) {
          return field.key === "narrates";
        });
        if (!late || has) break;
        // 描き直しを待っているなら、次に描く物にも足す（足さないと、付けた印が欄ごと消える）
        if (shown.detail !== detail) {
          detail.fields = detail.fields.concat(late.map(function (field) { return Object.assign({}, field); }));
        }
        if (sameAsShown()) addLateFields(late);
        break;
      }
      case "focus":
        // 本文で用語をクリックしたとき。種別タブと一覧の選択も合わせる
        activeKind = message.kind;
        selected = { kind: message.kind, id: message.id };
        // 相談から開いたときは、向こうで書いた留意点をそのまま映す
        // （何を添えて読み直したのかが見えないと、提案の理由が分からない）
        detail = Object.assign({}, message.detail, { addNotes: message.notes || "" });
        /*
          **本文の用語から来たときは、一覧を畳んで出す**（作者の依頼、
          2026-08-28）。本文の隣に並ぶ狭い幅を一覧に取られると、
          肝心の資料が読めない。

          **畳むのはここだけ。** 作者が自分で一覧を開いたら、次に用語から
          来るまではそのままにする（メニューなど他の入口から開いたときは、
          この印が付かないので、これまでどおり一覧が出る）。
        */
        if (message.collapseList) setCollapsed(true);
        renderTabs();
        renderList();
        renderDetail();
        el.detail.scrollTop = 0;
        // 行き先の指定が無いのは、本文のカーソルを追っているだけのとき。見えている画面のまま中身を替える
        if (message.view) setReading(message.view === "read");
        if (reading) openReader({ kind: message.kind, id: message.id, name: message.detail.name });
        break;
      case "draft":
        draft = {
          topic: message.topic,
          text: message.text,
          model: message.model,
          source: "deep_dive",
          target: { kind: detail.kind, id: detail.id, name: detail.name },
        };
        setStatus("下書きができました。まだ保存していません。");
        showAnswer();
        renderDetail();
        break;
      case "proposal": {
        const away = keptFor(message);
        proposal = withoutPlaces(proposal);
        for (const one of kept) one.proposal = withoutPlaces(one.proposal);
        if (away) away.proposal = message;
        else {
          proposal = message;
          showAnswer();
        }
        setStatus(
          (away ? "「" + message.name + "」に、" : "") +
            message.proposals.length + " 項目の提案ができました。まだ保存していません。" +
            ((message.misattributed || []).length > 0
              ? " はじいた情報が " + message.misattributed.length + " 件あります。"
              : "")
        );
        renderList();
        renderDetail();
        break;
      }
      case "misattributedPlaced":
        // 提案そのものは閉じない。はじいた記述は何件も並ぶので、
        // 1件入れるたびに一覧が消えると残りを入れられなくなる。押したあとに別の資料へ移っていることもある
        for (const made of [proposal].concat(kept.map(function (one) { return one.proposal; }))) {
          for (const item of (made && made.misattributed) || []) {
            if (item.index === message.index) {
              item.placed = { ok: message.ok, message: message.message };
            }
            // 行き先は引き直したものへ入れ替える。人物が増えたことを
            // 反映しないと、同じ相手の2件目がもう1つ記録を起こしてしまう
            for (const fresh of message.misattributed || []) {
              if (fresh.index === item.index) item.destination = fresh.destination;
            }
          }
        }
        if (message.groups) groups = message.groups;
        setStatus(message.message, !message.ok);
        renderTabs();
        renderList();
        renderDetail();
        break;
      case "chatAnswer": {
        const away = keptFor(message);
        (away ? away.chatLog : chatLog).push({
          role: "assistant",
          text: message.text,
          html: message.html,
          question: message.question,
          model: message.model,
          target: { kind: message.kind, id: message.id, name: message.name },
        });
        if (!away) showAnswer();
        renderList();
        renderDetail();
        break;
      }
      /*
        この画面の操作で書けた。欄の字には触らず、「見ていた値」だけを書けた値にする（打ち足した字を次に
        保存しても、自分の前の字のことでは訊かれない）。送った欄の印（sent）は残す——このあとの［保存］が
        届く途中かもしれず、いまの値へ戻して押したときに送らないと、途中の字がファイルに残る
      */
      case "written":
        for (const one of kept) {
          if (one.stray || one.kind !== message.kind || one.id !== message.id) continue;
          // 名前だけの知らせは、その名前でしまった物にだけ効く。［保存］の答えは、送った欄の番号で見分ける
          const known = message.was !== undefined ? message.was === one.name : message.name === one.name;
          const mine = Boolean(one.drawing && takeWritten(one.drawing, message));
          if (!known && !mine) continue;
          followName(one, message.name, one.proposal, one.chatLog);
          if (one.draft && one.draft.target.name === one.name) one.draft.target.name = message.name;
          if (one.drawing) one.drawing.detail.name = message.name;
          one.name = message.name;
        }
        // 答えを待っている［書きかけを捨てる］と、捨てた書きかけも、同じ資料を指し続ける
        for (const held of [dropping, discarded && discarded.detail]) {
          if (!held || held.kind !== message.kind || held.id !== message.id) continue;
          if (message.was === undefined ? sameAsShown() && held.name === detail.name : held.name === message.was) {
            held.name = message.name;
          }
        }
        // 次の1件を描くのを待っているあいだは、描いてある物が detail と違う。相談の物もそちらの物
        if (shown && !sameAsShown() && shown.detail.kind === message.kind && shown.detail.id === message.id &&
          (message.was === undefined || message.was === shown.detail.name)) {
          followName(shown.detail, message.name, proposal, chatLog);
          if (draft && draft.target.name === shown.detail.name) draft.target.name = message.name;
          takeWritten(shown, message);
          shown.detail.name = message.name;
          shown.mark();
        }
        if (!detail || detail.kind !== message.kind || detail.id !== message.id) break;
        // 外で名前が変わった知らせ。画面が前の名前で開いているときだけ、同じ資料の続きと見る
        if (message.was !== undefined && message.was !== detail.name) break;
        followName(detail, message.name, proposal, chatLog);
        if (sameAsShown()) {
          takeWritten(shown, message);
          shown.detail.name = message.name;
          shown.mark();
        }
        detail.name = message.name;
        break;
      case "saved": {
        if (savedElsewhere(message)) break;
        // 片づけるのは、この操作が使った下書き・提案だけ。ほかの操作の答えで片づけると、まだ追記・反映して
        // いない物が消える。別の1件へ替わるときは、前の1件の物はしまう（renderDetail）
        if (message.retired) forget(message.retired);
        if (message.detail) closeUsed(message.detail, message.closes);
        // 別の資料へ追記・反映すると、画面はその資料に替わる。一覧の選択も合わせる（元の資料のつもりで
        // 打たせない）
        if (message.detail && (!selected || selected.id !== message.detail.id || selected.kind !== message.detail.kind)) {
          activeKind = message.detail.kind;
          selected = { kind: message.detail.kind, id: message.detail.id };
        }
        detail = message.detail;
        groups = message.groups;
        receiveMergeCandidates(message);
        if (message.workInfo) workInfo = message.workInfo;
        renderTabs();
        renderList();
        renderDetail();
        renderPendingUpdates(message.pendingUpdates);
        renderDuplicateIds(message.duplicateIds, message.repairStopped);
        setStatus(message.notice || "保存しました。");
        break;
      }
      /*
        重複の候補の1組を片づけた（設計書6.5.4）。**詳細は、触った人物を開いていたときだけ
        入れ替える**（"detail" が付いて来る）。関係の無い人物の欄の書きかけは消さない。
        答えの前に別の1件へ移っていたら（selectedId と違う）、その1件のままにする
      */
      case "mergeResolved": {
        groups = message.groups;
        receiveMergeCandidates(message);
        if (message.workInfo) workInfo = message.workInfo;
        // 帯が届いたら［戻す］の有無ごと入れ替える（直近の1手だけを持つ）
        if (message.band) {
          mergeBand = message.band;
          mergeUndoable = !!message.undoable;
        }
        mergeUndoPending = false;
        let notice = message.notice || "";
        if ("detail" in message && selected && selected.kind === "character" && selected.id === message.selectedId) {
          const next = message.detail || null;
          if ((!next || next.id !== message.selectedId) && sameAsShown() && hasTyped(shown)) {
            // 押してから届くまでに、無くなる側へ打った字。残す側の欄へは移せない
            keepWithoutId("「" + detail.name + "」はほかの人物にまとめられたため、");
            notice = detail.orphan;
          } else {
            detail = next;
            if (!detail) selected = null;
            else selected = { kind: "character", id: detail.id };
          }
          renderDetail();
        }
        renderTabs();
        renderList();
        renderPendingUpdates(message.pendingUpdates);
        renderDuplicateIds(message.duplicateIds, message.repairStopped);
        setStatus(notice);
        break;
      }
      case "worldGroupsResolved": {
        const listTop = el.list.scrollTop;
        groups = message.groups;
        receiveMergeCandidates(message);
        if (message.workInfo) workInfo = message.workInfo;
        worldBand = message.band;
        worldUndoable = !!message.undoable;
        if (message.detail && selected && selected.kind === "world" && selected.id === message.detail.id) {
          detail = message.detail;
          renderDetail();
        }
        renderTabs();
        renderList();
        // 続けて次の組を選べるよう、見ていた所を保つ
        el.list.scrollTop = listTop;
        renderPendingUpdates(message.pendingUpdates);
        renderDuplicateIds(message.duplicateIds, message.repairStopped);
        if (message.band) setStatus(message.band);
        break;
      }
      case "showEditing":
        setReading(false);
        break;
      case "showWorldGroups":
        setReading(false);
        activeKind = "world";
        worldBlockOpen = true;
        setCollapsed(false);
        renderTabs();
        setTidying(true);
        scrollToBlock("world-groups");
        break;
      // 校正・メモパネルの［設定資料パネルで見る］から来た。登場人物タブの候補の欄を見せる
      case "showMergeCandidates":
        setReading(false);
        activeKind = "character";
        setCollapsed(false);
        renderTabs();
        setTidying(true);
        scrollToBlock("merge-candidates");
        break;
      case "busy":
        busy = message.busy;
        setStatus(message.label || "");
        renderDetail();
        break;
      // 断られた。何も変わっていないので、知らせだけを出す
      case "refused":
        setStatus(message.message, true);
        break;
      case "error":
        // 開き直せなかった。残しておくと、あとで同じ資料を開いただけで字を捨てる
        dropping = null;
        setStatus(message.message, true);
        busy = false;
        // 押して待っていた候補のボタンと帯の［戻す］を戻す（断られたら、もう一度押せるように）
        if (mergePending.size > 0 || mergeUndoPending) {
          mergePending.clear();
          mergeUndoPending = false;
          renderList();
        }
        renderDetail();
        break;
    }
  }

  post("ready");
}());
</script>
</body>
</html>`;
}
