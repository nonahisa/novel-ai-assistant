import { READER_STATS_VISIBLE_ROWS, type ReaderSiteTab } from "../core/postingSiteRecords";
import { reportFocusWithoutPointerScript } from "./focusReportScript";
import { POSTING_SITES } from "../models/posting";

/** HTMLへ埋める字を逃がす（画面の中の escapeHtml と同じ4つ） */
function escapeMarkup(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 執筆量パネルの中身（設計書6.3）。
 *
 * **グラフは外部ライブラリを使わずSVGで組み立てる。** 棒グラフと目標線しか
 * 要らないうえ、WebViewは既定で外部への通信を禁じているため、ライブラリを
 * 使うなら同梱してCSPを緩める必要がある。配布物を重くするだけの利点しかない。
 *
 * 値はすべて postMessage で渡し、HTMLへ文字列として埋め込まない
 * （タイトルの引用符で画面が壊れるのを防ぐ）。
 *
 * **全作品の執筆量パネルとこのHTMLを共有する。** グラフ・カード・
 * 内訳テーブルの組み方は1作品でも全作品でも同じで、違うのは
 * 「話ごと」とサイトのタブの有無（全作品では話数の単位が作品ごとに
 * バラバラで意味を持たず、投稿サイトの台帳も作品ごとにしか無い）だけ。
 * 別ファイルに複製すると、グラフの目盛り間引きのような細かい修正が
 * 2箇所に必要になる。
 *
 * **タブは1段**（作者の指示、2026-11-01「タブを有効活用して分け」。設計書6.3.9）。
 * 以前は「執筆量」の1面に公募・数の札・目標・達成・グラフ・端末・サイトの記録が
 * 縦に詰め込まれ、開くたびに長く送らないと目当ての所へ着かなかった。
 * - 概要：締切・数の札・目標への入口・達成（開いたときに最初に見える所）
 * - 執筆の推移：粒度の切り替え・グラフ・グラフの注記・端末ごとの内訳
 * - 話ごと：話ごとの文字数（全作品では出さない。**0話の作品でも出し**、中身に
 *   「まだ話がありません」と言う。作者の判断 2026-11-01）
 * - 〈サイト〉の反応（「カクヨムの反応」「アルファの反応」…「なろうの反応」）：そのサイトの記録・
 *   増減・AIの助言。**配信しているサイトの分だけ**、なろうは最後尾（全作品では出さない。
 *   作者の指示 2026-11-01「読者の反応は二段のタブとせず」。0.119.0 は「読者の反応」の中に
 *   サイトのタブを持つ二段だった）。配信しているサイトが無ければ、概要に取り込み方の案内を1行
 *
 * サイトのタブは**組み立てるときと、統計が届くたびの両方で**揃える。組み立てるときに出して
 * おくのは、前に見ていたサイトのタブで開いたとき概要がちらつかないように。届くたびに揃え直す
 * のは、開いたまま「投稿サイト設定」で投稿先を足したとき、そのサイトのタブが現れるように。
 *
 * **開くタブは、その作品で前に見ていたタブ**（作者の判断 2026-11-01）。覚えるのは拡張機能の
 * 側（`core/writingStatsTabMemory.ts`）で、ここへは `initialTab` で届く。
 */
export function buildWritingStatsPanelHtml(
  nonce: string,
  cspSource: string,
  options: {
    hasEpisodesTab?: boolean;
    /**
     * サイトのタブ（と、配信しているサイトが無いときの概要の案内）を持つ画面か。
     * 全作品の画面では持たない（投稿サイトの台帳は作品ごとにしか無い）
     */
    hasReadersTab?: boolean;
    unitNoun?: string;
    /** 開いたときに選ぶタブ（前に見ていたタブ）。その画面に無い・知らない鍵なら概要 */
    initialTab?: string;
    /**
     * 開いたときに出しておくサイトのタブ（`readerSiteTabs` の並び）。統計が届けば揃え直す
     */
    readerSites?: readonly ReaderSiteTab[];
    /**
     * 画面の部品の束（`dist/webview-elements.js`）を `asWebviewUri` で変えた URI。
     * ボタン（`vscode-button`）と折りたたみ（`vscode-collapsible`）の中身はここにある
     * （作者の決定 2026-11-15）。**パネルは必ず渡す**（`writingStatsPanel.ts`・
     * `allWorksWritingStatsPanel.ts`）。渡さない呼び出し（台本だけを読む単体テスト）では
     * 読み込みの行を出さない——部品が無くても押せること・字が読めることは変わらない
     */
    elementsScriptUri?: string;
    /**
     * ボタンのアイコン（codicon）の CSS を `asWebviewUri` で変えた URI（作者の決定 2026-11-15
     * 「アイコン有り」）。部品 vscode-icon が id `vscode-codicon-stylesheet` の link を探して読む。
     * 渡さなければ link を出さない（アイコンの所が空になるだけで、押せることは変わらない）
     */
    codiconsCssUri?: string;
  } = {}
): string {
  const hasEpisodesTab = options.hasEpisodesTab ?? true;
  const hasReadersTab = options.hasReadersTab ?? true;
  // SNS記事は「話」ではなく「投稿」。数えるものが違えば呼び方も違う
  const unitNoun = options.unitNoun ?? "話";
  /*
    サイトのタブは知っているサイトの鍵だけを通す（HTMLの属性へ埋めるので）。名前は core が
    決めた字面を、念のため逃がしてから埋める
  */
  const readerSites = hasReadersTab
    ? (options.readerSites ?? []).filter((tab) => POSTING_SITES.some((info) => info.id === tab.site))
    : [];
  // data-page の鍵は画面の自動テストが探すので変えない（episodes は以前からの鍵）
  const tabs: Array<{ key: string; label: string; site?: string }> = [
    { key: "overview", label: "概要" },
    { key: "trend", label: "執筆の推移" },
    ...(hasEpisodesTab ? [{ key: "episodes", label: `${unitNoun}ごと` }] : []),
    // 鍵の形は core/writingStatsTabMemory.ts の siteTabKey と同じ（覚える側と揃える）
    ...readerSites.map((tab) => ({
      key: `site-${tab.site}`,
      label: escapeMarkup(tab.tabLabel),
      site: tab.site,
    })),
  ];
  /*
    **HTMLの属性へ埋めるので、知っている鍵だけを通す**（値はふつう postMessage で渡すが、
    タブは開いた瞬間に選んでおきたい——概要が一瞬見えてから切り替わると、ちらつく）
  */
  const initialTab = tabs.some((tab) => tab.key === options.initialTab)
    ? (options.initialTab as string)
    : "overview";
  const pageClass = (key: string): string => (key === initialTab ? "page active" : "page");
  /*
    部品の束は nonce を付けて読む。CSP の script-src は nonce だけを許しているので、
    在りか（手元では vscode-resource、ブラウザ版では vscode-cdn）を足さずに通る。
    **属性は nonce を先に書く**——単体テストは `<script nonce="…">` で台本の本体を取り出すので、
    この行がそちらに当たらないように（src を持つ行は `">` で閉じない）。
    在りかは HTML の属性へ埋めるので、引用符を逃がす
  */
  /*
    アイコンの CSS は束より先に置く（部品は描くときにこの link を探す）。style-src は cspSource を
    許しているので通る。CSS が読むフォントのために、CSP の font-src にも cspSource を足した
  */
  const codiconsLink = options.codiconsCssUri
    ? `<link rel="stylesheet" id="vscode-codicon-stylesheet" href="${escapeMarkup(options.codiconsCssUri)}">\n`
    : "";
  const elementsScript = options.elementsScriptUri
    ? `<script nonce="${nonce}" src="${escapeMarkup(options.elementsScriptUri)}"></script>\n`
    : "";
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}'; font-src ${cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>執筆量</title>
<style nonce="${nonce}">
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 0 0 24px;
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  color: var(--vscode-foreground);
  background: var(--vscode-editor-background);
}
/*
  見た目の整理（作者の指示、2026-11-01「シンプルかつおしゃれに」）。
  **色はテーマの変数だけで作る**——明るい・暗い・ハイコントラストのどれでも
  読めるように、固定の色は足さない（達成の緑のような意味の色は既存のまま）。
  段の間隔は1つの値（--gap）にそろえ、見出しは小さく、数字は大きくする。
*/
:root { --gap: 20px; }
header {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--vscode-editor-background);
  border-bottom: 1px solid var(--vscode-panel-border);
  padding: 12px 16px 0;
}
h1 { font-size: 1.05em; font-weight: 600; margin: 0 0 4px; }
/*
  タブは下線だけで今のタブを示す、軽い形にする（ボタンのような枠にしない）。
  狭い窓（エディターの横に並べた 360px ほど）では折り返し、横に送らせない。
  サイトのタブを1段に並べたので（2026-11-01）最大7つになる。間を少し詰め、折り返した段どうしが
  くっつかないよう縦にも少し空ける
*/
.tabs { display: flex; flex-wrap: wrap; gap: 2px 16px; }
.tab {
  padding: 6px 0 7px;
  margin-bottom: -1px;
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
  border-bottom: 2px solid transparent;
  color: var(--vscode-descriptionForeground);
}
.tab:hover { color: var(--vscode-foreground); }
.tab.active {
  color: var(--vscode-foreground);
  border-bottom-color: var(--vscode-panelTitle-activeBorder, var(--vscode-focusBorder));
}
.tab:focus { outline: none; }
.tab:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
main { padding: var(--gap) 16px; }
section.page { display: none; }
/*
  面の中は縦に積み、段の間隔を gap の1つで決める。中身の無い段（締切の無い
  作品の #contest など）は消して、空いた隙間が残らないようにする
*/
section.page.active { display: flex; flex-direction: column; gap: var(--gap); }
section.page > * { margin: 0; min-width: 0; }
section.page > :empty { display: none; }
/* 節の頭は、サイトの面の小見出し（.site-sub）と同じ見た目にそろえる（2026-11-15） */
h3 {
  font-size: 13px;
  font-weight: 600;
  color: var(--vscode-foreground);
  margin: 0 0 8px;
}
/*
  数の札は同じ大きさのカードを並べ、狭い窓では折り返す（横に送らせない）。
  grid にすると、同じ行の札は高さもそろう
*/
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 10px;
}
/* 締切の帯。応募作ではここが最初に目に入る場所になる */
.contest {
  border-left: 3px solid var(--vscode-focusBorder);
  border-radius: 0 4px 4px 0;
  padding: 10px 14px;
  background: var(--vscode-textBlockQuote-background, rgba(127,127,127,0.08));
}
.contest.warn { border-left-color: var(--vscode-errorForeground); }
.contest-head { font-size: 1.05em; font-weight: 600; margin-bottom: 4px; }
.contest-detail { font-size: 12px; color: var(--vscode-descriptionForeground); line-height: 1.6; }
.card {
  border: 1px solid var(--vscode-panel-border);
  border-radius: 6px;
  padding: 12px 14px;
  min-width: 0;
}
.card .label { font-size: 12px; color: var(--vscode-descriptionForeground); }
.card .value {
  font-size: 1.7em;
  font-weight: 600;
  line-height: 1.25;
  margin-top: 4px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.card .sub { font-size: 12px; color: var(--vscode-descriptionForeground); margin-top: 2px; line-height: 1.5; overflow-wrap: anywhere; }
.card.achieved .value { color: var(--vscode-testing-iconPassed, #4caf50); }
.bar-outer {
  height: 6px;
  border-radius: 3px;
  background: var(--vscode-panel-border);
  margin-top: 6px;
  overflow: hidden;
}
/* 棒の中身は SVG（meterSvg）。style 属性の幅は CSP に捨てられるため */
.meter { display: block; }
.meter-fill { fill: var(--vscode-charts-blue, #3794ff); }
.meter-fill.achieved { fill: var(--vscode-testing-iconPassed, #4caf50); }
/*
  ボタンは VS Code の部品（vscode-button。作者の決定 2026-11-15）。色・角・押したときの枠は
  部品が VS Code の変数から取る。粒度の切り替えは、選んでいるものだけを主のボタン、
  ほかを控えめなボタン（secondary）にして、どれを見ているかを色で示す
*/
.controls { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.chart-wrap { overflow-x: auto; }
svg { display: block; }
.axis { stroke: var(--vscode-panel-border); stroke-width: 1; }
.bar { fill: var(--vscode-charts-blue, #3794ff); }
.bar.negative { fill: var(--vscode-charts-red, #f14c4c); }
.bar.today { fill: var(--vscode-charts-green, #89d185); }
.goal-line { stroke: var(--vscode-charts-orange, #d18616); stroke-dasharray: 4 3; stroke-width: 1; }
/* 読者の反応のグラフ（2026-09-23）。棒は執筆量と同じ .bar、基準の話だけ色を変える */
.bar.mark { fill: var(--vscode-charts-orange, #d18616); }
.line { fill: none; stroke: var(--vscode-charts-blue, #3794ff); stroke-width: 1.5; }
.dot { fill: var(--vscode-charts-blue, #3794ff); }
/*
  順位の推移（作者の指示 2026-11-02）。**幅に合わせて縮む**（viewBox＋width:100%）ので、
  狭い幅でも横に送らない。線の色は種別ごとに VS Code のグラフの色（暗いテーマでも読める）
*/
/*
  幅は 560px まで（2026-11-15）。760px まで広げると縦も比例して伸び、順位のグラフだけで
  面の上半分を取って、下の最新の反応が見えなかった。ほかのグラフ（話ごとのPV）とも幅がそろう
*/
.rank-chart svg { width: 100%; height: auto; max-width: 560px; }
.rank-line { fill: none; stroke: var(--rank-color); stroke-width: 1.8; }
.rank-dot { fill: var(--rank-color); }
.rank-s0 { --rank-color: var(--vscode-charts-blue, #3794ff); }
.rank-s1 { --rank-color: var(--vscode-charts-orange, #d18616); }
.rank-s2 { --rank-color: var(--vscode-charts-green, #89d185); }
.rank-s3 { --rank-color: var(--vscode-charts-purple, #b180d7); }
.rank-s4 { --rank-color: var(--vscode-charts-red, #f14c4c); }
.rank-s5 { --rank-color: var(--vscode-charts-yellow, #cca700); }
.rank-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; margin: 4px 0 0; }
.rank-key { display: inline-flex; align-items: center; gap: 6px; }
.rank-swatch { display: inline-block; width: 14px; height: 3px; background: var(--rank-color); }
/* なろうAPIの欄。同意のチェックが入るまでボタンは押せない */
.narou-api { margin: 8px 0 12px; padding: 8px 10px; border: 1px solid var(--vscode-panel-border); border-radius: 4px; }
.narou-api label { display: inline-flex; align-items: center; gap: 6px; }
.narou-api .row { margin: 4px 0; }
/* 枠の中の頭の見出しは、節の頭の広い余白（.site-sub）を取らない。枠の上に空きが出るため */
.narou-api > .site-sub:first-child { margin-top: 0; }
.narou-api label.disabled { color: var(--vscode-disabledForeground, var(--vscode-descriptionForeground)); }
/* 率の表は3行しかない。画面幅いっぱいに広げると、率と式が左右に離れて読みにくい */
table.reader-rates { width: auto; }
/*
  順位・反応・内訳の表も同じ（2026-11-15「執筆統計を見やすく」）。列が3〜4本しかないのに幅いっぱいに
  広げると、日時と順位が画面の両端に離れ、行を目で追えなかった。中身の幅に合わせ、列の間だけ空ける。
  **話ごとの表（#episode-table）は幅いっぱいのまま**——題の列が長く、幅で吸収する作りのため
*/
.site table, #devices table { width: auto; min-width: min(100%, 360px); }
.site th, .site td, #devices th, #devices td { padding-right: 20px; }
.tick { fill: var(--vscode-descriptionForeground); font-size: 10px; }
table { border-collapse: collapse; width: 100%; }
th, td { padding: 5px 8px; text-align: left; border-bottom: 1px solid var(--vscode-panel-border); }
th { color: var(--vscode-descriptionForeground); font-weight: normal; font-size: 12px; }
/*
  種類の目安の列（「読了 約12分」）。表が幅いっぱいなので、題の列に幅を
  取られると1字ずつ縦に折れて読めなかった（ノートPCの実機確認、2026-09-25）
*/
.measure { white-space: nowrap; }
/*
  話・純文字数・原稿用紙・平均比の列も同じ理由で折らない（ブラウザ版の実機
  確認、2026-09-25。「約15枚」が「約15／枚」、「第10話」が2行に折れた）。
  **題の列だけは折れてよい**——長い題があり、表の幅はそこで吸収する
*/
.nowrap { white-space: nowrap; }
/*
  折らない列を増やした分、狭い画面では表が画面の幅を超えうる。そのときは
  表の入れ物だけを横に送る（画面全体を横にずらさない）
*/
.table-scroll { overflow-x: auto; }
/*
  題の列は折れてよいが、細りすぎないようにする。折らない列が幅を取ると、
  狭い画面（420px で確かめた）では題が1字ずつ縦に並び、1行が700px を
  超えた。題に最低の幅を持たせ、足りない分は上の横送りで見せる
*/
.episode-title { min-width: 8em; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
tr.clickable { cursor: pointer; }
tr.clickable:hover { background: var(--vscode-list-hoverBackground); }
.flag { font-size: 11px; border-radius: 10px; padding: 0 8px; border: 1px solid var(--vscode-panel-border); }
.flag.short { border-color: var(--vscode-editorWarning-foreground, #cca700); }
.flag.long { border-color: var(--vscode-charts-blue, #3794ff); }
.mini { height: 8px; background: var(--vscode-panel-border); border-radius: 4px; min-width: 60px; overflow: hidden; }
.note { color: var(--vscode-descriptionForeground); font-size: 12px; margin: 12px 0; line-height: 1.6; }
/*
  注記の1行が長すぎると読みにくい（広い窓では 1行 70字を超えた。2026-11-15）。
  行の長さだけを詰め、字はそのまま
*/
.note, .site-foot, .contest-detail { max-width: 64em; }
/* サイトの記録（設計書6.68.5）。作品情報の1行と、その下に順位の履歴 */
.site { margin-bottom: var(--gap); }
/* サイトが並ぶときは、細い線1本で区切る */
.site + .site { border-top: 1px solid var(--vscode-panel-border); padding-top: var(--gap); }
.site-head { display: flex; flex-wrap: wrap; gap: 10px; align-items: baseline; }
/* サイトの名前は面の題。下の小見出しより一段大きくする（2026-11-15） */
.site-name { font-weight: 600; font-size: 1.15em; }
.site-meta { font-size: 12px; color: var(--vscode-descriptionForeground); }
.site-latest { font-size: 12px; }
/*
  サイトのタグ（作者の指示 2026-11-01）。サイトの画面と見比べられるよう並びのまま、
  1つずつ細い枠で囲む。食い違いや付け替えは文字の色だけで目立たせすぎない
*/
.site-tags { display: flex; flex-wrap: wrap; gap: 4px 6px; margin: 2px 0 0; }
.site-tag {
  font-size: 12px;
  padding: 0 6px;
  border: 1px solid var(--vscode-panel-border);
  border-radius: 3px;
}
.facts-warn { color: var(--vscode-editorWarning-foreground, var(--vscode-foreground)); }
/*
  順位の表と読者の反応の表を見分けるための小見出し（設計書6.79.7）。
  **節の頭として読めるように**（2026-11-15「執筆統計を見やすく」）。以前は 12px の薄い字で、
  下の注記と同じ見た目だったため、順位・最新の反応・率・助言・グラフ・表が1本の流れに見えた。
  字を地の色・太字にし、節の上を広く空けて、まとまりを余白で分ける
*/
.site-sub {
  font-size: 13px;
  font-weight: 600;
  color: var(--vscode-foreground);
  margin: 28px 0 8px;
}
.site-head + .site-sub, .site > .site-sub:first-child { margin-top: 16px; }
/*
  最新の反応（設計書6.79.7）。**数字を先に読めるように**、ラベルは小さく薄く、
  数字は通常の大きさで並べる。1本の長い文字列だと読む気にならない
  （作者の言葉「サイトの記録が読みにくいです」、2026-09-22）
*/
.reader-latest { margin: 28px 0 2px; }
/* 「最新の反応」の見出しも、ほかの節の頭（.site-sub）とそろえる */
.reader-latest-head { font-size: 13px; font-weight: 600; color: var(--vscode-foreground); margin-bottom: 8px; }
/*
  折り返しは flex に任せる。狭い画面では縦に積むだけで読める。
  **最新の数はこの面でいちばん知りたい数**なので、数字を一段大きく太くする（2026-11-15）。
  名前は数字の上に小さく置き、横に並ぶ数どうしが見比べやすいようにする
*/
.reader-values { display: flex; flex-wrap: wrap; gap: 8px 28px; }
.reader-value { display: flex; flex-direction: column; gap: 0; font-variant-numeric: tabular-nums; }
.reader-value > .v { font-size: 1.35em; font-weight: 600; line-height: 1.3; }
.reader-value > .k { font-size: 11px; color: var(--vscode-descriptionForeground); }
/*
  古い記録・話ごとの記録は畳んでおく（開いた状態は覚えない）。折りたたみは VS Code の部品
  （vscode-collapsible。作者の決定 2026-11-15）。部品の既定は横の欄（サイドバー）の色なので、
  地の色を透かしてエディターの地に馴染ませる。見出しは部品が描く（属性 heading）
*/
vscode-collapsible.fold {
  margin: 4px 0 0;
  --vscode-sideBar-background: transparent;
  --vscode-sideBarSectionHeader-background: transparent;
  --vscode-sideBarTitle-foreground: var(--vscode-descriptionForeground);
}
/*
  部品の束が届く前（と、届かなかったとき）も押せて読めるように、素の要素として最低限の形を付ける。
  届けば :defined になり、部品の見た目に替わる
*/
vscode-button:not(:defined) {
  display: inline-block;
  padding: 2px 12px;
  border-radius: 4px;
  cursor: pointer;
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
}
vscode-button:not(:defined)[disabled] { opacity: 0.4; cursor: default; pointer-events: none; }
vscode-collapsible:not(:defined)::before {
  content: attr(heading);
  display: block;
  font-size: 12px;
  color: var(--vscode-descriptionForeground);
}
/* 届かなかったときに中身を隠すと二度と読めないので、畳まずに見せる（束は head で先に読むので、ふだんはこの形にならない） */
.site-foot { font-size: 12px; color: var(--vscode-descriptionForeground); margin: 4px 0 0; }
/* 読者の反応の助言（設計書6.79.7.3）。AIの答えを1件ずつ左に線を引いて、率の表と見分ける */
.advice-item { margin: 6px 0 8px; padding-left: 8px; border-left: 2px solid var(--vscode-panel-border); line-height: 1.6; }
.advice-title { font-weight: 600; font-size: 12px; }
ul.advice-list { margin: 2px 0; padding-left: 18px; }
.advice-ask-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 4px 0; }
.advice-summary { margin: 6px 0; line-height: 1.6; }
/* 記録に無い話数・材料に無い数字の印。読み違いかもしれないことを目立たせる */
.advice-mark { color: var(--vscode-editorWarning-foreground, #cca700); font-size: 12px; }
/* AIへ渡す材料。送る文そのものなので、改行を保って見せる */
.advice-material { white-space: pre-wrap; font-size: 12px; line-height: 1.5; max-height: 320px; overflow: auto; padding: 6px 8px; background: var(--vscode-textBlockQuote-background, rgba(127,127,127,0.08)); }
a, .link {
  color: var(--vscode-textLink-foreground);
  cursor: pointer;
  text-decoration: none;
}
a:hover, .link:hover { text-decoration: underline; }
.empty { padding: 24px 0; color: var(--vscode-descriptionForeground); line-height: 1.7; }
.conflicted { color: var(--vscode-editorWarning-foreground, #cca700); }
/* 達成の記録（設計書6.3.8）。どの目標をいつ達成したかを、控えめに並べる */
.achievements { margin: 0; }
/* 見出しはほかの節の頭とそろえる。最長の連続（.best）は薄いまま添える（2026-11-15） */
.achievements-head { font-size: 13px; font-weight: 600; color: var(--vscode-foreground); margin: 0 0 6px; }
.achievements-head .best { font-weight: normal; font-size: 12px; color: var(--vscode-descriptionForeground); }
.achievement-row { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 12px; padding: 2px 0; }
.achievement-row .mark {
  color: var(--vscode-testing-iconPassed, #4caf50);
  border: 1px solid var(--vscode-testing-iconPassed, #4caf50);
  border-radius: 10px;
  padding: 0 7px;
  font-size: 11px;
}
.achievement-row .day { color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; }
.achievement-row .streak { color: var(--vscode-descriptionForeground); }
.achievements-head .best { margin-left: 10px; }
/*
  祝い（設計書6.3.8）。**画面の操作を妨げない**——重ねる層は pointer-events: none
  にして、下のボタンやグラフはそのまま押せるようにする。数秒で消える。
*/
.celebrate-layer { position: fixed; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; z-index: 20; }
.celebrate-banner {
  position: fixed;
  top: 72px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 32px);
  pointer-events: none;
  z-index: 21;
  padding: 8px 16px;
  border-radius: 6px;
  border: 1px solid var(--vscode-testing-iconPassed, #4caf50);
  background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
  text-align: center;
  line-height: 1.6;
  transition: opacity 0.6s;
}
.celebrate-banner .head { font-weight: 600; color: var(--vscode-testing-iconPassed, #4caf50); }
.celebrate-banner.fade { opacity: 0; }
/* 動きを減らす設定では、動かさずに「達成」の印だけを出す */
@media (prefers-reduced-motion: reduce) {
  .celebrate-banner { transition: none; }
}
</style>
${codiconsLink}${elementsScript}</head>
<body data-initial-tab="${initialTab}">
<header>
  <h1 id="title">執筆量</h1>
  <div class="tabs" id="tabs" role="tablist" aria-label="執筆統計の表示">
    ${tabs.map((tab) => `<div class="tab${tab.key === initialTab ? ' active' : ''}" role="tab" id="tab-${tab.key}" data-page="${tab.key}"${tab.site ? ` data-site="${tab.site}"` : ''} aria-controls="page-${tab.key}" aria-selected="${tab.key === initialTab ? 'true' : 'false'}" tabindex="${tab.key === initialTab ? '0' : '-1'}">${tab.label}</div>`).join('\n    ')}
  </div>
</header>
<main>
  <section class="${pageClass("overview")}" id="page-overview" role="tabpanel" aria-labelledby="tab-overview">
    <div id="contest"></div>
    <div class="cards" id="cards"></div>
    <div class="note" id="goal-link"></div>
    <div class="note" id="work-facts"></div>
    ${hasReadersTab ? '<div class="note" id="reader-guide"></div>' : ''}
    <div id="achievements"></div>
  </section>
  <section class="${pageClass("trend")}" id="page-trend" role="tabpanel" aria-labelledby="tab-trend">
    <div class="controls" id="granularity"></div>
    <div class="chart-wrap"><svg id="chart" width="100%" height="240"></svg></div>
    <div class="note" id="chart-note"></div>
    <div id="devices"></div>
  </section>
  ${hasEpisodesTab ? `<section class="${pageClass("episodes")}" id="page-episodes" role="tabpanel" aria-labelledby="tab-episodes">
    <div class="cards" id="episode-cards"></div>
    <div id="episode-table" class="table-scroll"></div>
  </section>` : ''}
  ${hasReadersTab ? `<div id="site-records">${readerSites.map((tab) => `<section class="${pageClass(`site-${tab.site}`)}" id="page-site-${tab.site}" data-site-page="${tab.site}" role="tabpanel" aria-labelledby="tab-site-${tab.site}"></section>`).join('')}</div>` : ''}
</main>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
${reportFocusWithoutPointerScript("vscode")}
let state = null;
let granularity = 'daily';
/**
 * グラフを右端（いちばん新しい日）に合わせ続けるか（pinChartToLatest）。
 * 作者が左へ送ると外れ、右端まで戻すとまた合わせる
 */
let chartFollowLatest = true;
/*
  サイトごとのAIの助言（設計書6.79.7.3）。**画面を描き直しても消えないよう、
  統計の中身（state）とは別に持つ**——本文を保存するたびに統計は送り直される。
*/
const readerAdviceOutcomes = {};
const readerAdviceBusy = {};
/* なろうAPIの取得（2026-11-02）。助言と同じく、描き直しても消えないよう別に持つ */
let narouApiOutcome = null;
let narouApiBusy = false;

const GRANULARITY_LABELS = { daily: '日次', weekly: '週次', monthly: '月次', yearly: '年次' };
/*
  ボタンのアイコン（codicon の名前。作者の決定 2026-11-15「アイコン有り」。見比べの写真②の右の形）。
  名前の字が主で、アイコンは見分けの助け。アイコンが読めなくても字で押せる
*/
const GRANULARITY_ICONS = { daily: 'calendar', weekly: 'graph', monthly: 'graph-line', yearly: 'history' };

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatCount(value) {
  return Number(value).toLocaleString('ja-JP');
}

// 目盛りの間引き幅を決めるための概算。全角（漢字・全角スペース等）は
// 半角の倍近い幅になるため、文字種で分けないと「2025年10月」のような
// ラベルの必要幅を大きく見誤り、間引きが効かず重なって表示される
function estimateLabelWidth(label) {
  let width = 0;
  for (const ch of String(label)) {
    width += /[　-鿿＀-￯]/.test(ch) ? 10 : 6;
  }
  return width;
}

/**
 * 執筆量の言い方（作者の指定、2026-09-06）。
 *
 * **減った日を「−12字」と出さない。** 推敲で削った日は「書かなかった日」
 * ではないのに、負の数は「マイナス＝良くないこと」と読めてしまう。
 * 記号ではなく言葉で「削った 12字」と言う。
 *
 * 中身は core/writingAmountText.ts の describeWrittenAmount と同じである
 * （WebViewの中からは呼べないので、同じ言い方をここにも置く）。
 * 食い違っていないことは writingStatsPanelHtml.test.ts が見張る。
 * ここはテンプレート文字列の中なので、引用にバッククォートを使わない。
 */
function amount(value) {
  if (value < 0) return '削った ' + formatCount(-value) + '字';
  return (value > 0 ? '+' : '') + formatCount(value) + '字';
}

/**
 * タブを選ぶ（設計書6.3.9）。
 *
 * **作品ごとに、前に見ていたタブを覚える**（作者の判断 2026-11-01。同じ日の朝の
 * 「作品ごとでなくてよい」を改めた）。覚えるのは拡張機能の側で、ここは押されたことを
 * 知らせるだけ——WebView の中の記憶（setState）は画面を閉じると消えるので、
 * 開き直すと概要へ戻っていた。無いタブの鍵が届いたら、先頭の「概要」へ戻す。
 *
 * @param page 選ぶタブの data-page
 * @param focus 真ならそのタブへ焦点を移す（矢印キーで移ったとき）
 * @param remember 真なら拡張機能へ知らせて覚えてもらう（作者が押したとき）。開いたときの
 *   選び直しでは知らせない（覚えている値で開いたところなので、送り返しても同じ）
 */
function selectTab(page, focus, remember) {
  const tabs = Array.from(document.querySelectorAll('.tab'));
  const target = tabs.find((el) => el.dataset.page === page) || tabs[0];
  if (!target) return;
  const chosen = target.dataset.page;
  tabs.forEach((el) => {
    const on = el === target;
    el.classList.toggle('active', on);
    el.setAttribute('aria-selected', on ? 'true' : 'false');
    // 焦点で巡るのは選んでいるタブだけ（ほかは矢印キーで移る。タブの並びの作法）
    el.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll('.page').forEach((el) => {
    el.classList.toggle('active', el.id === 'page-' + chosen);
  });
  if (focus) target.focus();
  if (remember) vscode.postMessage({ type: 'tabSelected', tab: chosen });
  // 隠れていたあいだは横の送りが効かない（幅が0）ので、見えたところで合わせ直す
  if (chosen === 'trend') pinChartToLatest();
}

/**
 * 矢印キーで移る先（何番目のタブか）。端から先は反対の端へ回る。
 * 関係の無いキーには -1 を返す（そのキーは画面の既定の動きに任せる）
 */
function tabIndexAfterKey(key, current, count) {
  if (count <= 0) return -1;
  if (key === 'ArrowRight') return (current + 1) % count;
  if (key === 'ArrowLeft') return (current - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return -1;
}

/*
  **タブの並びで受ける**（タブ1つずつに付けない）。サイトのタブは統計が届くたびに
  揃え直すので（renderSiteRecords）、タブに直接付けると作り直したタブで効かなくなる
*/
(() => {
  const bar = document.getElementById('tabs');
  if (!bar) return;
  const tabOf = (event) => event.target && event.target.closest ? event.target.closest('.tab') : null;
  bar.addEventListener('click', (event) => {
    const tab = tabOf(event);
    if (tab) selectTab(tab.dataset.page, false, true);
  });
  bar.addEventListener('keydown', (event) => {
    const tab = tabOf(event);
    if (!tab) return;
    const tabs = Array.from(document.querySelectorAll('.tab'));
    const next = tabIndexAfterKey(event.key, tabs.indexOf(tab), tabs.length);
    if (next < 0) {
      // Enter・空白でも選べるようにする（焦点はもうそのタブにある）
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectTab(tab.dataset.page, false, true);
      }
      return;
    }
    event.preventDefault();
    selectTab(tabs[next].dataset.page, true, true);
  });
})();

// 作者が自分で横へ送ったかどうかを覚える（右端から離れたら、描き直しで引き戻さない）
(() => {
  const chartSvg = document.getElementById('chart');
  const chartWrap = chartSvg && chartSvg.parentElement;
  if (!chartWrap) return;
  chartWrap.addEventListener('scroll', () => {
    // 隠れているあいだ（幅が0）の知らせでは判断しない
    if (chartWrap.clientWidth === 0) return;
    chartFollowLatest =
      chartWrap.scrollLeft + chartWrap.clientWidth >= chartWrap.scrollWidth - 4;
  });
})();

// 前に見ていたタブから始める（拡張機能が覚えている値。覚えていなければ概要）
selectTab(document.body.dataset.initialTab || 'overview', false, false);

function renderGranularity() {
  const host = document.getElementById('granularity');
  host.innerHTML = Object.keys(GRANULARITY_LABELS)
    .map((key) =>
      // 選んでいる刻みだけ主のボタン、ほかは控えめに（secondary）。印の class="active" も残す
      '<vscode-button data-granularity="' + key + '" icon="' + GRANULARITY_ICONS[key] + '"' +
      (key === granularity ? ' class="active"' : ' secondary') + '>' +
      GRANULARITY_LABELS[key] + '</vscode-button>'
    )
    .join('');
  host.querySelectorAll('[data-granularity]').forEach((el) => {
    el.addEventListener('click', () => {
      granularity = el.dataset.granularity;
      // 別の刻みに切り替えたら、まずいちばん新しい期間から見せる
      chartFollowLatest = true;
      renderGranularity();
      renderChart();
    });
  });
}

/**
 * 締切のある作品の帯。
 *
 * **いちばん上に出す。** 応募作を書いているとき、まず知りたいのは
 * 「あと何日で、あと何字か」である。グラフより先に目に入る場所に置く。
 */
function renderContest() {
  const box = document.getElementById('contest');
  const contest = state && state.contest;
  if (!contest) {
    box.innerHTML = '';
    return;
  }

  const rows = [];
  rows.push('<div class="contest-head">' + escapeHtml(contest.headline) + '</div>');

  const detail = [];
  detail.push('締切 ' + escapeHtml(contest.deadline));
  if (contest.targetChars !== null) {
    detail.push('目標 ' + formatCount(contest.targetChars) + '字');
  }
  detail.push('現在 ' + formatCount(contest.written) + '字');
  if (contest.neededPerDay !== null) {
    detail.push('1日 ' + formatCount(contest.neededPerDay) + '字');
  }
  rows.push('<div class="contest-detail">' + detail.join(' ／ ') + '</div>');

  // 募集要項は変わることがある。作者が確かめ直せるように残す。
  // 公募の一覧から入れた応募先は、いつの情報かを添える（設計書6.3.6.1）
  const links = [];
  if (contest.url) {
    // **拡張機能側へ頼んで開く**（openExternal）。画面の中から直接どこかへ繋がない
    links.push(
      '<a href="#" class="contest-link" data-contest-url="' + escapeHtml(contest.url) + '">募集要項を開く</a>'
    );
  }
  if (contest.asOf) {
    links.push(escapeHtml(contest.asOf) + '（応募の前に募集要項で確認してください）');
  }
  if (links.length > 0) {
    rows.push('<div class="contest-detail">' + links.join(' ／ ') + '</div>');
  }

  const state2 = contest.overdue || contest.overMax ? ' warn' : '';
  box.innerHTML = '<div class="contest' + state2 + '">' + rows.join('') + '</div>';
  box.querySelectorAll('[data-contest-url]').forEach((el) => {
    el.addEventListener('click', (event) => {
      event.preventDefault();
      vscode.postMessage({ type: 'openExternal', url: el.dataset.contestUrl });
    });
  });
}

function renderCards() {
  if (!state) return;
  const today = state.today;
  const month = state.month;
  const cards = [];

  cards.push(card(
    '今日', amount(today.progress.written),
    today.progress.goal > 0
      ? (today.progress.achieved
          ? '目標 ' + formatCount(today.progress.goal) + '字を達成'
          : 'あと ' + formatCount(today.progress.remaining) + '字')
      : '目標は未設定',
    today.progress
  ));

  cards.push(card(
    '今月', amount(month.progress.written),
    month.progress.goal > 0
      ? (month.progress.achieved
          ? '目標 ' + formatCount(month.progress.goal) + '字を達成'
          : 'あと ' + formatCount(month.progress.remaining) + '字' +
            (month.paceNeeded ? '（1日 ' + formatCount(month.paceNeeded) + '字ずつ）' : ''))
      : month.activeDays + '日書きました',
    month.progress
  ));

  cards.push(card(
    '連続', state.streak + '日',
    state.streak > 0 ? '書き続けています' : '今日から数え直します',
    null
  ));

  cards.push(card(
    state.totalsCardLabel || '作品の総量', formatCount(state.totals.net) + '字',
    '原稿用紙 約' + formatCount(state.totals.pages) + '枚 / ' + state.totals.files + 'ファイル' +
      (state.totals.workCount !== undefined ? ' / ' + state.totals.workCount + '作品' : '') +
      // 「作品の文字数を表示」を畳んだぶん、あちらにしか無かった2つを添える。
      // 全作品の合計では渡らないので、あるときだけ出す
      (state.totals.gross !== undefined
        ? ' / 総文字数 ' + formatCount(state.totals.gross) + '字'
        : '') +
      (state.totals.paragraphs !== undefined
        ? ' / ' + formatCount(state.totals.paragraphs) + '段落'
        : '') +
      // 種類の目安（設計書6.109.7。読了 約12分・2ページ・3コマなど）。小説では来ない
      (state.totals.measure ? ' / ' + state.totals.measure : ''),
    null
  ));

  document.getElementById('cards').innerHTML = cards.join('');

  // 1日・1か月の目標を決める入口（作者の指摘、2026-09-23。設定画面で探させない）。
  // **拡張機能側へ頼んで開く**（画面の中で設定を書かない。書き先はユーザー全体の設定）
  const hasGoal = today.progress.goal > 0 || month.progress.goal > 0;
  const goalLink = document.getElementById('goal-link');
  goalLink.innerHTML =
    '<a href="#" data-common-goals="1">' +
    (hasGoal ? '1日・1か月の目標を変える' : '目標を決める（1日・1か月）') +
    '</a>（全作品共通）';
  goalLink.querySelectorAll('[data-common-goals]').forEach((el) => {
    el.addEventListener('click', (event) => {
      event.preventDefault();
      vscode.postMessage({ type: 'editCommonGoals' });
    });
  });
}

/**
 * 割合の棒（0〜100）。**幅を SVG の属性で持たせる。**
 *
 * この画面の CSP は style-src が nonce だけなので、HTML に書いた
 * style 属性（幅の指定）は捨てられる。0.83.4 まではそのせいで、今日の欄の棒が
 * 割合に関係なくいつも満杯の青に描かれ、話ごとの一覧の棒は何も出ていなかった
 * （ノートPCの実機確認、2026-09-23〜24。今日0字・あと10字で満杯）。
 * SVG の width 属性は CSP の対象外なので、呼ぶ側が後から幅を付け直す
 * 必要も無い（付け忘れれば同じ不具合に戻る）。
 *
 * @param percent 塗る割合。0未満は0、100超は100で止める
 * @param extraClass 塗りに足す class（達成の色など）
 */
function meterSvg(percent, extraClass) {
  const value = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  return (
    '<svg class="meter" viewBox="0 0 100 1" preserveAspectRatio="none" width="100%" height="100%">' +
    '<rect class="meter-fill' + (extraClass ? ' ' + extraClass : '') +
    '" x="0" y="0" width="' + value + '" height="1"></rect></svg>'
  );
}

function card(label, value, sub, progress) {
  const achieved = progress && progress.achieved;
  const bar = progress && progress.goal > 0
    ? '<div class="bar-outer">' + meterSvg(progress.rate, achieved ? 'achieved' : '') + '</div>'
    : '';
  return (
    '<div class="card' + (achieved ? ' achieved' : '') + '">' +
    '<div class="label">' + escapeHtml(label) + '</div>' +
    '<div class="value">' + escapeHtml(value) + '</div>' +
    '<div class="sub">' + escapeHtml(sub) + '</div>' +
    bar +
    '</div>'
  );
}

/**
 * 目標の線の札（「目標 10」）をどこに置くか。
 *
 * 左の縦軸の位置が既定だが、**縦軸の数字と同じ高さに来ると重なって読めない**
 * （ノートPCの実機確認、2026-09-23〜24。目標10字で、どの日も10字未満だと
 * 目標の線がいちばん上になり、「目標 10」と「10字」が重なった）。
 * 目標が小さく0の線に近いときも同じことが起きる。
 * そのときと、札が左の余白に収まらない長さのときは、**棒の並びの右の外へ
 * 出す**。グラフの幅を札のぶん広げ、目標の線の端に添える。
 *
 * 以前は右端へ寄せて線の上に載せていたが、札はグラフの右端から左へ
 * 伸びるので、**いちばん右の棒（今日）の上に載って「目標」が読めなかった**
 * （ノートPCの実機確認、2026-09-25）。棒の並びの外なら、どの棒とも重ならない。
 *
 * @param input.goalY 目標の線の高さ
 * @param input.occupiedYs 左に既に置いてある数字の高さ（文字の下端）
 * @param input.padLeft 左の余白（縦軸の数字の置き場）
 * @param input.barsRight 棒の並びの右端（最後の棒の右）
 * @param input.labelWidth 札の幅の見積もり（estimateLabelWidth）
 * @returns 置き場所と、そのためにグラフの右へ足す幅（extraRight）
 */
function goalLabelPlacement(input) {
  const leftY = input.goalY + 3;
  // 目盛りの字は10px。上下12px以内なら重なって見える
  const collides = input.occupiedYs.some((y) => Math.abs(y - leftY) < 12);
  const fits = 4 + input.labelWidth <= input.padLeft - 2;
  if (!collides && fits) return { x: 4, y: leftY, anchor: 'start', extraRight: 0 };
  return {
    x: input.barsRight + 4,
    y: leftY,
    anchor: 'start',
    extraRight: input.labelWidth + 8,
  };
}

/**
 * 日ごとのグラフを、いちばん新しい側（右端）から見せる。
 *
 * グラフは古い日から左へ並ぶので、横に長いと今日の棒は横へ送らないと
 * 見えなかった（ノートPCの実機確認、2026-09-25）。**作者が自分で左へ
 * 送って見ているあいだは引き戻さない**——保存のたびに描き直すので、
 * そのたびに右端へ飛ぶと過去の日を見ていられない。
 */
function pinChartToLatest() {
  const svg = document.getElementById('chart');
  const wrap = svg && svg.parentElement;
  if (!wrap) return;
  if (!chartFollowLatest) return;
  // 行き過ぎた値はブラウザが右端に丸める
  wrap.scrollLeft = wrap.scrollWidth;
}

function renderChart() {
  const svg = document.getElementById('chart');
  const note = document.getElementById('chart-note');
  if (!state) return;
  const buckets = state.buckets[granularity] || [];

  const barWidth = 26;
  const gap = 6;
  const padLeft = 56;
  const padRight = 12;
  const padTop = 12;
  const padBottom = 34;
  const plotHeight = 180;
  // 棒の並びの右端（最後の棒の右の隙間まで）
  const barsRight = padLeft + buckets.length * (barWidth + gap);
  const height = padTop + plotHeight + padBottom;

  // 目標線は日次のときだけ意味がある（週次以降は目標の単位が変わる）
  const goal = granularity === 'daily' ? state.goal.daily : 0;
  const values = buckets.map((b) => b.net);
  const maxValue = Math.max(goal, 0, ...values);
  const minValue = Math.min(0, ...values);
  const span = maxValue - minValue || 1;
  const zeroY = padTop + (maxValue / span) * plotHeight;
  const scale = (value) => (Math.abs(value) / span) * plotHeight;

  const topLabelY = padTop + 8;
  const zeroLabelY = zeroY + 3;
  const goalY = goal > 0 ? padTop + ((maxValue - goal) / span) * plotHeight : 0;
  const goalText = '目標 ' + formatCount(goal);
  // 札の置き場所は、グラフの幅より先に決める（棒の右へ出すなら、その分だけ広げる）
  const goalSpot = goal > 0
    ? goalLabelPlacement({
        goalY: goalY,
        occupiedYs: [topLabelY, zeroLabelY],
        padLeft: padLeft,
        barsRight: barsRight,
        labelWidth: estimateLabelWidth(goalText),
      })
    : null;
  const width = barsRight + padRight + (goalSpot ? goalSpot.extraRight : 0);

  const parts = [];
  // 0の線。消した日を下向きに出すため、上端固定にはしない
  parts.push('<line class="axis" x1="' + padLeft + '" y1="' + zeroY + '" x2="' + width + '" y2="' + zeroY + '" />');

  if (goal > 0) {
    // 札を棒の右へ出したときは、線を札の手前で止める（札に線が貫かない）
    const goalLineEnd = goalSpot && goalSpot.extraRight > 0 ? barsRight : width;
    parts.push('<line class="goal-line" x1="' + padLeft + '" y1="' + goalY + '" x2="' + goalLineEnd + '" y2="' + goalY + '" />');
  }
  parts.push('<text class="tick" x="4" y="' + topLabelY + '">' + formatCount(maxValue) + '字</text>');
  parts.push('<text class="tick" x="4" y="' + zeroLabelY + '">0</text>');

  // 目盛りが詰まると読めない。本数に応じて間引くだけでなく、
  // ラベルの実際の幅（「2025年10月」のような全角混じりの文字列）も
  // 考慮しないと、本数が少なくても文字が重なって表示される
  // （実機で発覚：月次12件でも重なって読めなかった。2026-08-13）
  const maxLabelWidth = Math.max(1, ...buckets.map((b) => estimateLabelWidth(b.label)));
  const stepByCount = Math.ceil(buckets.length / 12);
  const stepByWidth = Math.ceil((maxLabelWidth + 8) / (barWidth + gap));
  const step = Math.max(stepByCount, stepByWidth, 1);

  // 最新の期間（右端）は常に見せたい。先頭からではなく**末尾から**
  // step間隔で選ぶと、間隔がすべて揃ったまま右端も必ず含められる
  // （先頭基準だと、右端だけ間隔が変わって不揃いに見えていた。2026-08-13）
  const shownIndices = [];
  for (let i = buckets.length - 1; i >= 0; i -= step) shownIndices.push(i);
  const shownSet = new Set(shownIndices);

  buckets.forEach((bucket, index) => {
    const x = padLeft + index * (barWidth + gap);
    const barHeight = Math.max(bucket.net === 0 ? 0 : 1, scale(bucket.net));
    const y = bucket.net >= 0 ? zeroY - barHeight : zeroY;
    const classes = ['bar'];
    if (bucket.net < 0) classes.push('negative');
    if (bucket.key === state.currentBucketKey[granularity]) classes.push('today');
    parts.push(
      '<rect class="' + classes.join(' ') + '" x="' + x + '" y="' + y +
      '" width="' + barWidth + '" height="' + barHeight + '" rx="2">' +
      '<title>' + escapeHtml(bucket.label + '  ' + amount(bucket.net)) + '</title>' +
      '</rect>'
    );
    if (shownSet.has(index)) {
      parts.push(
        '<text class="tick" x="' + (x + barWidth / 2) + '" y="' + (padTop + plotHeight + 16) +
        '" text-anchor="middle">' + escapeHtml(bucket.label) + '</text>'
      );
    }
  });

  // 目標の札は**棒のあとに描く**（置き場所が変わっても、棒に隠れないように）
  if (goalSpot) {
    parts.push(
      '<text class="tick goal-label" x="' + goalSpot.x + '" y="' + goalSpot.y +
      '" text-anchor="' + goalSpot.anchor + '">' + escapeHtml(goalText) + '</text>'
    );
  }

  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  svg.innerHTML = parts.join('');
  pinChartToLatest();

  const total = buckets.reduce((sum, bucket) => sum + bucket.net, 0);
  const active = buckets.reduce((sum, bucket) => sum + bucket.activeDays, 0);
  note.textContent =
    GRANULARITY_LABELS[granularity] + 'の合計 ' + amount(total) +
    '（書いた日 ' + active + '日）。' + state.notice;
}

function renderDevices() {
  const host = document.getElementById('devices');
  if (!state || !state.devices || state.devices.length <= 1) {
    host.innerHTML = '';
    return;
  }
  const title = state.devicesTitle || '環境ごとの内訳';
  const column = state.devicesColumn || '環境';
  host.innerHTML =
    '<h3>' + escapeHtml(title) + '</h3><table><thead><tr><th>' + escapeHtml(column) +
    '</th><th class="num">字数</th><th class="num">書いた日</th></tr></thead><tbody>' +
    state.devices
      .map((device) =>
        '<tr><td>' + escapeHtml(device.label) + '</td>' +
        '<td class="num">' + amount(device.net) + '</td>' +
        '<td class="num">' + device.activeDays + '</td></tr>'
      )
      .join('') +
    '</tbody></table>';
}

/**
 * 読者の反応（設計書6.68.5・6.79.7。旧「サイトの記録」）。
 *
 * **サイトごとに外側のタブを1つ**（「カクヨムの反応」など。作者の指示 2026-11-01「読者の反応は
 * 二段のタブとせず」）。どのサイトを出すか・並び・名前は core が決めて \`state.readerSites\` で
 * 渡す（\`readerSiteTabs\`）。**サイトが1つでもタブを出す**——どのサイトの数かが一目で分かるように。
 * 統計が届くたびに、タブの並びを届いたサイトに揃え直す（\`syncSiteTabs\`）。
 *
 * サイトをまたぐ事柄（タグの食い違い・連載の状態の食い違い）は、**そのサイトのタブへ振り分ける**。
 * どのサイトにも属さない「台帳を読めなかった」知らせと、配信しているサイトが無いときの案内は
 * 「概要」に1行で出す（\`#reader-guide\`）。
 *
 * 作品ページは**拡張機能側へ頼んで開く**（openExternal）。画面の中から
 * 直接どこかへ繋ぐことはしない。
 */
function renderSiteRecords() {
  const host = document.getElementById('site-records');
  const guide = document.getElementById('reader-guide');
  // 全作品の画面にはどちらも無い（投稿サイトの台帳は作品ごとにしか無い）
  if (!host && !guide) return;
  const records = (state && state.siteRecords) || [];
  const sites = (state && state.readerSites) || [];
  /*
    **台帳を読めなかったことは、画面で言う**（設計書6.79.7、0.33.9）。
    以前はログへ残すだけだったので、作者からは読者の反応が理由も
    分からず消えたようにしか見えなかった。ほかの統計は従来どおり出す。
  */
  const failure = (state && state.siteRecordsError) || '';
  if (guide) {
    /*
      配信しているサイトが無ければタブが1つも出ないので、**何をすればタブが出るか**を概要で
      短く言う（空の面を見せない。名前はメニューの字面に揃える）
    */
    guide.innerHTML = failure
      ? '読者の反応の記録を読み込めませんでした：' + escapeHtml(failure)
      : sites.length === 0
        ? '読者の反応はまだありません。「投稿サイト設定」で投稿先を登録するか、' +
          '「読者反応自動取込」で取り込むと、サイトごとのタブ（「カクヨムの反応」など）が出ます。'
        : '';
  }
  syncSiteTabs(sites);
  if (!host) return;
  if (sites.length === 0) {
    host.innerHTML = '';
    return;
  }

  const blockOf = (record) => {
    const meta = [];
    if (record.workId) meta.push('作品ID ' + escapeHtml(record.workId));
    if (record.genre) meta.push('ジャンル ' + escapeHtml(record.genre));
    if (!record.registered) meta.push('いまは投稿先から外しています');
    // そのサイトの画面に出ていた連載の状態（届いた印。作品の印は概要に出す）
    if (record.completionLabel) {
      // 呼び方は core が渡す（休載を足したとき、ここに二択の分岐が残っていた。2026-11-01）
      meta.push('サイトでは' + escapeHtml(record.completionLabel));
    }
    if (record.note) meta.push(escapeHtml(record.note));

    const head = ['<div class="site-name">' + escapeHtml(record.label) + '</div>'];
    if (meta.length > 0) {
      head.push('<div class="site-meta">' + meta.join(' ／ ') + '</div>');
    }
    const links = [];
    if (record.workUrl) {
      links.push(
        '<span class="link" data-url="' + escapeHtml(record.workUrl) +
        '">作品ページを開く</span>'
      );
    }
    /*
      なろうの分析リンク（設計書6.79.7）。**なろうの行にしか入らない。**
      なろうは規約でAPI以外の自動収集を禁じているので、こちらから読みに
      いく代わりに、公認データの分析サイトへ作者が飛べるようにする。
      ——開くのは作者のブラウザで、このリンクで拡張機能がページを読むことはない
      （拡張機能が通信するのは、同意して押したときのなろうAPIだけ。設計書6.79.7.4）。
    */
    if (record.analysisUrl) {
      links.push(
        '<span class="link" data-url="' + escapeHtml(record.analysisUrl) +
        '">分析（Narou.fun）を開く</span>'
      );
    }
    if (links.length > 0) {
      head.push('<div class="site-meta">' + links.join(' ／ ') + '</div>');
    }
    if (record.latest) {
      head.push(
        '<div class="site-latest">最新 ' + escapeHtml(record.latest.board) + ' ' +
        formatCount(record.latest.rank) + '位' +
        '（' + escapeHtml(formatWhen(record.latest.recordedAt)) + '）</div>'
      );
    }
    const rows = record.history.map((row) =>
      '<tr><td>' + escapeHtml(formatWhen(row.recordedAt)) + '</td>' +
      '<td>' + escapeHtml(row.board) + '</td>' +
      '<td class="num">' + formatCount(row.rank) + '</td>' +
      '<td>' + escapeHtml(row.note || '') + '</td></tr>'
    );
    /*
      順位の推移のグラフ（作者の指示 2026-11-02）。**表はそのまま、グラフの下に残す**。
      順位が1つも無いサイトでは、グラフの代わりに1行の案内
    */
    const table = renderRankChart(record.rankChart) + (rows.length > 0
      ? '<table><thead><tr><th>日時</th><th>種別</th><th class="num">順位</th>' +
        '<th>メモ</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>'
      : '');

    /*
      読者の反応（設計書6.79.7）。**あるものだけが並んだ値**が届く
      （どの欄が読めたか・どの列が要るかの判断は core 側が持つ）。
    */
    const reader = renderSiteTags(record) +
      renderReaderLatest(record.readerLatest) +
      renderReaderRates(record.readerRates) +
      renderReaderAdvice(record.site, record.readerAdvice,
        readerAdviceOutcomes[record.site], readerAdviceBusy[record.site] === true) +
      renderReaderCharts(record.readerCharts) +
      renderReaderStatsTable(record.readerWork, '読者の反応', true) +
      renderReaderEpisodes(record.readerEpisodes);

    // 但し書きもサイトごと（そのサイトに順位・反応・分析リンクがあるときだけ言う）
    const note = siteRecordsNote([record]) +
      // 取った数を出す所に出典（作者が運営へ約束した書き方。2026-11-02）
      (record.apiAttribution ? escapeHtml(record.apiAttribution) : '');
    return '<div class="site"><div class="site-head">' + head.join('') + '</div>' +
      renderSiteCrossNotes(record.site) +
      table + reader +
      // 言うことが無ければ、空の但し書きを置かない（作品情報だけの作品）
      (note ? '<div class="note">' + note + '</div>' : '') +
      '</div>';
  };

  // 前に見ていたタブ（統計を送り直しても、見ているサイトのタブから動かさない）
  const current = activeTabKey();
  const pages = sites.map((tab) => {
    const record = records.find((entry) => entry.site === tab.site);
    const key = escapeHtml(tab.site);
    /*
      登録しただけで、まだ何も記録の無いサイト。空の面にせず、何をすれば並ぶかを言う
      （配信しているのに数が無い、と分かるのも作者の材料）
    */
    const body = (tab.site === 'narou' ? renderNarouApi(state && state.narouApi) : '') + (record
      ? blockOf(record)
      : '<div class="empty">' + escapeHtml(tab.label) + 'の記録はまだありません。<br>' +
        '「ランキング記録」で順位を書き足すか、「読者反応自動取込」で読者の反応を取り込むと、ここに並びます。</div>');
    return '<section class="page' + ('site-' + tab.site === current ? ' active' : '') +
      '" id="page-site-' + key + '" data-site-page="' + key + '" role="tabpanel" aria-labelledby="tab-site-' +
      key + '">' + body + '</section>';
  });
  host.innerHTML = pages.join('');

  host.querySelectorAll('[data-url]').forEach((el) => {
    el.addEventListener('click', () => {
      vscode.postMessage({ type: 'openExternal', url: el.dataset.url });
    });
  });
  /*
    なろうAPIの欄（作者の指示 2026-11-02）。ガイドラインは**拡張機能の側で開く**
    （開けたときだけ、チェックを押せるようになる）。チェックと取得も拡張機能へ頼む
  */
  host.querySelectorAll('[data-narou-guideline]').forEach((el) => {
    el.addEventListener('click', () => {
      vscode.postMessage({ type: 'narouOpenGuideline' });
    });
  });
  host.querySelectorAll('[data-narou-agree]').forEach((el) => {
    el.addEventListener('change', () => {
      vscode.postMessage({ type: 'narouAgree', checked: el.checked === true });
    });
  });
  host.querySelectorAll('[data-narou-fetch]').forEach((el) => {
    el.addEventListener('click', () => {
      /*
        押せない印は属性で見る。部品（vscode-button）が届く前や届かなかったときは
        el.disabled が undefined になり、同意の前でも取りに行ってしまう
      */
      if (narouApiBusy || el.hasAttribute('disabled')) return;
      narouApiBusy = true;
      renderSiteRecords();
      vscode.postMessage({ type: 'narouFetch' });
    });
  });
  // 「AIに助言をもらう」（設計書6.79.7.3）。**押したときだけ**頼む
  host.querySelectorAll('[data-advice-site]').forEach((el) => {
    el.addEventListener('click', () => {
      const site = el.dataset.adviceSite;
      if (readerAdviceBusy[site]) return;
      readerAdviceBusy[site] = true;
      renderSiteRecords();
      vscode.postMessage({
        type: 'askReaderAdvice',
        site: site,
        force: el.dataset.force === '1',
      });
    });
  });
}

/**
 * なろうAPIによる作品情報取得の欄（作者の指示 2026-11-02）。
 *
 * - ブラウザ版：ボタンを出さず「パソコンの VS Code で使えます」の1行
 * - Nコードが無い：「投稿サイト設定で Nコードを登録すると使えます」
 * - それ以外：ガイドラインへのリンク・同意のチェック・ボタン。**ガイドラインを開くまで
 *   チェックは押せず、チェックが入るまでボタンは押せない**（既定はチェックなし）
 */
function renderNarouApi(api) {
  if (!api) return '';
  const head = '<div class="site-sub">なろうAPIによる作品情報取得</div>';
  if (api.status === 'web') {
    return '<div class="narou-api">' + head +
      '<div class="site-meta">なろうAPIによる作品情報取得は、パソコンの VS Code で使えます。</div></div>';
  }
  if (api.status === 'no-ncode') {
    return '<div class="narou-api">' + head +
      '<div class="site-meta">投稿サイト設定で Nコードを登録すると使えます。</div></div>';
  }
  const parts = [head];
  parts.push('<div class="row"><span class="link" data-narou-guideline="1">なろうデベロッパー利用ガイドライン</span>' +
    '<span class="site-meta">（押すとブラウザで開きます）</span></div>');
  const agree = '<input type="checkbox" data-narou-agree="1"' +
    (api.agreed ? ' checked' : '') + (api.opened ? '' : ' disabled') + '>';
  parts.push('<div class="row"><label' + (api.opened ? '' : ' class="disabled"') + '>' + agree +
    'ガイドラインを読み、これに従って使うことに同意します</label>' +
    (api.opened
      ? (api.agreed && api.agreedAt
        ? '<span class="site-meta">（' + escapeHtml(formatWhen(api.agreedAt)) + ' に同意。外すといつでも取り消せます）</span>'
        : '')
      : '<span class="site-meta">先にガイドラインを開いてください</span>') +
    '</div>');
  const label = narouApiBusy ? '取得しています…' : 'なろうAPIによる作品情報取得';
  parts.push('<div class="row"><vscode-button secondary data-narou-fetch="1" icon="cloud-download"' +
    (api.agreed && !narouApiBusy ? '' : ' disabled') + '>' + escapeHtml(label) + '</vscode-button></div>');
  parts.push('<div class="site-meta">Nコード ' + escapeHtml(api.ncode || '') +
    ' の作品の数と順位を1回取ります（同じ作品は' + escapeHtml(String(api.intervalMinutes)) +
    '分に1回・1日' + escapeHtml(String(api.dailyLimit)) +
    '回まで）。取った数は作品フォルダーの投稿の記録にだけ書き、AIには渡しません。</div>');
  if (narouApiOutcome && narouApiOutcome.message) {
    parts.push('<div class="note">' + escapeHtml(narouApiOutcome.message).split(String.fromCharCode(10)).join('<br>') + '</div>');
  }
  parts.push('<div class="site-foot">' + escapeHtml(api.attribution || '') + '</div>');
  return '<div class="narou-api">' + parts.join('') + '</div>';
}

/** 圏外（null）で線を切った、続いている点のまとまり */
function rankSegments(points) {
  const segments = [];
  let current = [];
  (points || []).forEach((point) => {
    if (point.rank === null || point.rank === undefined) {
      if (current.length > 0) segments.push(current);
      current = [];
      return;
    }
    current.push(point);
  });
  if (current.length > 0) segments.push(current);
  return segments;
}

/** 日付（YYYY-MM-DD）を数に。横軸は日付の間隔どおりに置く */
function rankDayTime(day) {
  return Date.parse(day + 'T00:00:00Z');
}

/**
 * 順位の縦の位置。**上下を逆にする**——順位は小さいほど上なので、いちばん良い順位
 * （best）をいちばん上（top）に置く
 */
function rankY(rank, best, worst, top, height) {
  const span = worst - best;
  if (span === 0) return top + height / 2;
  return top + ((rank - best) / span) * height;
}

/**
 * 順位の推移（作者の指示 2026-11-02「順位もグラフにしてください」）。
 *
 * 種別ごとに線を分け、色と凡例を付ける。圏外（null）で線を切り、0や大きな数で埋めない。
 * 増減のグラフ（renderReaderCharts）には今までどおり混ぜない——向きが逆で読み違えるため。
 */
function renderRankChart(chart) {
  const title = '<div class="site-sub">順位の推移（上ほど上位）</div>';
  if (!chart || !chart.series || chart.series.length === 0) {
    return title + '<div class="site-meta">「ランキング記録」で順位を残すと、ここに推移が出ます。</div>';
  }
  const width = 640;
  const padLeft = 52;
  const padRight = 16;
  const padTop = 14;
  const padBottom = 30;
  const plotHeight = 150;
  const plotWidth = width - padLeft - padRight;
  const height = padTop + plotHeight + padBottom;
  const first = rankDayTime(chart.firstDay);
  const last = rankDayTime(chart.lastDay);
  const xOf = (day) => last === first
    ? padLeft + plotWidth / 2
    : padLeft + ((rankDayTime(day) - first) / (last - first)) * plotWidth;
  const yOf = (rank) => rankY(rank, chart.best, chart.worst, padTop, plotHeight);

  const parts = [];
  parts.push('<line class="axis" x1="' + padLeft + '" y1="' + (padTop + plotHeight) + '" x2="' + (width - padRight) +
    '" y2="' + (padTop + plotHeight) + '" />');
  parts.push('<text class="tick" x="4" y="' + (padTop + 4) + '">' + formatCount(chart.best) + '位</text>');
  if (chart.worst !== chart.best) {
    parts.push('<text class="tick" x="4" y="' + (padTop + plotHeight + 4) + '">' + formatCount(chart.worst) + '位</text>');
  }
  parts.push('<text class="tick" x="' + padLeft + '" y="' + (height - 8) + '">' + escapeHtml(chart.firstDay) + '</text>');
  if (chart.lastDay !== chart.firstDay) {
    parts.push('<text class="tick" x="' + (width - padRight) + '" y="' + (height - 8) +
      '" text-anchor="end">' + escapeHtml(chart.lastDay) + '</text>');
  }
  const legend = [];
  chart.series.forEach((line, index) => {
    const cls = 'rank-s' + (index % 6);
    rankSegments(line.points).forEach((segment) => {
      if (segment.length < 2) return;
      parts.push('<polyline class="rank-line ' + cls + '" points="' +
        segment.map((point) => xOf(point.day) + ',' + yOf(point.rank)).join(' ') + '" />');
    });
    line.points.forEach((point) => {
      if (point.rank === null || point.rank === undefined) return;
      parts.push('<circle class="rank-dot ' + cls + '" cx="' + xOf(point.day) + '" cy="' + yOf(point.rank) +
        '" r="3"><title>' + escapeHtml(line.label + '  ' + point.day + '  ' + formatCount(point.rank) + '位') +
        '</title></circle>');
    });
    legend.push('<span class="rank-key ' + cls + '"><span class="rank-swatch"></span>' + escapeHtml(line.label) + '</span>');
  });
  return title + '<div class="rank-chart"><svg viewBox="0 0 ' + width + ' ' + height +
    '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="順位の推移">' + parts.join('') + '</svg></div>' +
    '<div class="rank-legend">' + legend.join('') + '</div>' +
    // 線が多すぎるときは直近に順位のある線だけを描く（core/rankSeries.ts の RANK_CHART_MAX_SERIES）
    (chart.hiddenLabels && chart.hiddenLabels.length > 0
      ? '<div class="site-meta">ほかに' + chart.hiddenLabels.length + '本の線（' +
        escapeHtml(chart.hiddenLabels.slice(0, 3).join('・')) + (chart.hiddenLabels.length > 3 ? 'など' : '') +
        '）は、下の順位の表で確認できます。</div>'
      : '') +
    '<div class="site-foot">線が切れている箇所は、その種別で順位が無かった（圏外）。</div>';
}

/**
 * 最新の反応を、表の外で大きく見せる（設計書6.79.7）。
 *
 * **数字を先に読めるようにする。** 以前は「最新の反応 PV 1,053,339／
 * ブックマーク 2,814／…（作品全体・その時点 2026/09/22 12:20）」の1行で、
 * 長すぎて読む気にならなかった（作者の言葉、2026-09-22）。
 */
function renderReaderLatest(latest) {
  if (!latest) return '';
  const values = (latest.snapshotValues || []).map((value) =>
    readerValue(value.label, escapeHtml(value.value) + escapeHtml(value.unit || ''))
  );
  // **今日・今月は同じ塊に入れる**（以前は表の別の行に散っていた）
  if (latest.day) values.push(readerValue('今日', escapeHtml(latest.day)));
  if (latest.month) values.push(readerValue('今月', escapeHtml(latest.month)));
  // 年・累計は粒度の名前がすでに入っているので、ラベルを重ねない
  if (latest.other) values.push(readerValue('', escapeHtml(latest.other)));
  if (values.length === 0) return '';

  const head = ['最新の反応'];
  // 範囲は、話ごとのときだけ言う（作品全体は既定なので書かない）
  if (latest.isEpisode) head.push(escapeHtml(latest.scope));
  return '<div class="reader-latest"><div class="reader-latest-head">' +
    head.join(' ') + '（' + escapeHtml(formatWhen(latest.readAt)) + '・' +
    escapeHtml(latest.source) + '）</div>' +
    '<div class="reader-values">' + values.join('') + '</div></div>';
}

/**
 * 離脱率・ブックマーク率・評価率（作者の依頼、2026-09-23）。
 *
 * **式と実際の数を一緒に出す**（「611 ÷ 23,299 = 2.6%」）。率だけだと、
 * どの数を割ったのかを作者が確かめられない。**出せない率は理由を言う**
 * ——0% と出すと、読めなかったのか本当に0なのか区別が付かない。
 *
 * 計算は core 側（readerRates.ts）が済ませてある。ここは並べるだけ。
 */
function renderReaderRates(rates) {
  if (!rates) return '';
  const rows = [rates.dropout, rates.bookmark, rates.rating].map((rate) => {
    const value = rate.percent ? escapeHtml(rate.percent) : '—';
    const detail = rate.expression
      ? escapeHtml(rate.expression)
      : escapeHtml(rate.missing || '');
    // 話ごとと違う回の数を使ったときだけ、いつの数かを添える
    const when = (rate.operands || [])
      .filter((operand) => operand.readAt)
      .map((operand) =>
        escapeHtml(operand.label) + 'は ' +
        escapeHtml(formatWhen(operand.readAt)) + ' の取り込み'
      );
    return '<tr><td>' + escapeHtml(rate.label) + '</td>' +
      '<td class="num">' + value + '</td>' +
      '<td>' + detail +
      '<div class="site-meta">' + escapeHtml(rate.formula) +
      (when.length > 0 ? '（' + when.join('、') + '）' : '') +
      '</div></td></tr>';
  });

  const foot = [];
  if (rates.base) {
    // 3日の境目は「更新から、読んだ時点まで」で見ている。読んだ時点も言う
    foot.push('離脱率の基準は第' + formatCount(rates.base.episode) + '話（' +
      escapeHtml(formatWhen(rates.base.updatedAt)) + ' 更新。' +
      escapeHtml(formatWhen(rates.base.updatedReadAt)) +
      ' に読んだ時点で更新から3日以上たっていた話のうち、いちばん新しい話）。');
  } else if (rates.baseMissing) {
    foot.push('離脱率の基準の話を決められません：' +
      escapeHtml(rates.baseMissing) + '。');
  }
  const sourcesText = readerEpisodeSourcesText(rates.episodeSources || []);
  if (sourcesText) foot.push(sourcesText);
  return '<div class="site-sub">率</div>' +
    '<table class="reader-rates"><tbody>' + rows.join('') + '</tbody></table>' +
    (foot.length > 0 ? '<div class="site-foot">' + foot.join('') + '</div>' : '');
}

/**
 * 読者の反応の助言（残課題 B9。設計書6.79.7.3）。**率のすぐ下に置く**
 * ——助言は率の値から出ているので、離れた場所に置くと何の話か分からない。
 *
 * **決め打ちの助言文は出さない**（作者の方針転換、2026-09-23 朝「これは
 * むしろ例示だけでAIには自由に答えてほしい」）。ここにあるのは
 * 「AIに助言をもらう」のボタンと、その答え、AIへ渡す材料（畳んで）だけ。
 * **押したときだけAIを呼ぶ**——押す前の料金と所要時間の確認は拡張機能側が出す。
 *
 * 答えは core 側（readerAdviceValidation.ts）が確かめ済みのものが届く。
 * 記録に無い話数・材料に無い数字には印が付いてくるので、そのまま並べる。
 */
function renderReaderAdvice(site, advice, outcome, busy) {
  if (!advice) return '';
  const answered = outcome && outcome.kind === 'answer';
  const label = busy
    ? 'AIに聞いています…'
    : (answered ? 'AIに聞き直す' : 'AIに助言をもらう');
  const button = '<vscode-button secondary icon="sparkle" class="advice-ask" data-advice-site="' + escapeHtml(site) + '"' +
    (answered ? ' data-force="1"' : '') + (busy ? ' disabled' : '') + '>' +
    escapeHtml(label) + '</vscode-button>';

  const parts = ['<div class="site-sub">助言</div>'];
  parts.push('<div class="advice-ask-row">' + button +
    '<span class="site-meta">押すとAIを1回呼びます。先に料金と所要時間の目安を出します。</span></div>');

  if (outcome && outcome.kind === 'failed') {
    parts.push('<div class="note">' + escapeHtml(outcome.message || '') + '</div>');
  }
  if (answered) parts.push(renderReaderAdviceAnswer(outcome));

  parts.push('<vscode-collapsible class="fold" heading="AIへ渡す材料">' +
    '<div class="advice-material">' + escapeHtml(advice.materialText || '') + '</div>' +
    readerAdviceSources(advice.sources) + '</vscode-collapsible>');
  return parts.join('');
}

/**
 * AIの答え（見立て・良いところ・見てほしい所）。
 *
 * 良いところを見てほしい所より先に出し、折りたたまない（プロンプト設計書1.9、
 * 作者の方針 2026-09-24「ほめることができる場所は、省略せずきちんとほめて」）。
 * 見てほしい所が0件なら、そう明記する——空の欄を黙って消すと、
 * AIが答えなかったのか、直す所が無いのかが作者に分からない。
 */
function renderReaderAdviceAnswer(outcome) {
  const answer = outcome.answer || {};
  const parts = [];
  if (answer.summary) {
    parts.push('<div class="advice-summary">' + escapeHtml(answer.summary) +
      readerAdviceMarks(answer.summaryMarks) + '</div>');
  }
  const strengths = answer.strengths || [];
  if (strengths.length > 0) {
    parts.push('<div class="advice-title">良いところ</div>');
    strengths.forEach((item) => {
      parts.push('<div class="advice-item advice-strength">' +
        (item.title ? '<div class="advice-title">' + escapeHtml(item.title) + '</div>' : '') +
        '<div>' + escapeHtml(item.body) + '</div></div>');
    });
  }
  const points = answer.points || [];
  parts.push('<div class="advice-title">確認してほしい箇所</div>');
  if (points.length === 0) {
    parts.push('<div class="advice-item">直すべき所は見当たりません。</div>');
  }
  points.forEach((point) => {
    parts.push('<div class="advice-item">' +
      (point.title ? '<div class="advice-title">' + escapeHtml(point.title) + '</div>' : '') +
      '<div>' + escapeHtml(point.body) + '</div>' +
      readerAdviceMarks(point.marks) + '</div>');
  });
  const foot = ['AI（' + escapeHtml(outcome.provider || '') + ' / ' +
    escapeHtml(outcome.model || '') + '）の答えです。'];
  if (outcome.fromCache) {
    foot.push('材料が前と同じため、前の答えを表示しています。');
  }
  (answer.notes || []).forEach((note) => foot.push(escapeHtml(note)));
  parts.push('<div class="site-foot">' + foot.join('') + '</div>');
  return parts.join('');
}

/** 照合で見つかったこと（記録に無い話数・材料に無い数字） */
function readerAdviceMarks(marks) {
  if (!marks || marks.length === 0) return '';
  return '<ul class="advice-list advice-mark">' + marks.map((mark) =>
    '<li>' + escapeHtml(mark) + '</li>'
  ).join('') + '</ul>';
}

/** 例示として渡す記事（題と日付）。開けるリンクにする */
function readerAdviceSources(sources) {
  if (!sources || sources.length === 0) return '';
  return '<div class="site-meta">例示として渡す記事：' + sources.map((source) =>
    '<span class="link" data-url="' + escapeHtml(source.url) + '">' +
    escapeHtml(source.label) + '</span>'
  ).join('、') + '</div>';
}

/**
 * 話ごとの数が、いつの取り込みのものか（2026-09-23）。
 *
 * 話ごとの数は**各話の最新の記録**から拾うので、アクセス数ページ（50話ずつ）を
 * あとから取り込むと、話によって取り込みの回が違う。**黙って混ぜない**——
 * 1回ぶんならその日時だけ、複数回にまたがるなら「最新の取り込み（第1〜50話）、
 * それ以前（第51〜219話）」のように、どの話がいつの数かを言う。
 */
function readerEpisodeSourcesText(sources) {
  if (sources.length === 0) return '';
  if (sources.length === 1) {
    return '話ごとの数は ' + escapeHtml(formatWhen(sources[0].readAt)) + ' の取り込み。';
  }
  const parts = sources.map((source, index) =>
    (index === 0 ? '最新の取り込み' : 'それ以前') + '（' +
    escapeHtml(formatWhen(source.readAt)) + '。' + escapeHtml(source.episodes) + '）'
  );
  return '話ごとの数は、' + parts.join('、') + ' のものです。';
}

/**
 * PVのグラフ（作者の依頼、2026-09-23）。**材料のあるグラフだけを出す。**
 *
 * どれも無ければ見出しごと出さない（空の枠を並べない）。年ごとはカクヨムが
 * 出さないので、ふつうは出ない。
 */
function renderReaderCharts(charts) {
  if (!charts) return '';
  const blocks = [];
  if (charts.episodes) {
    const marked = charts.episodes.points.some((point) => point.marked);
    blocks.push(readerChartBlock('話ごとのPV（各話の最新の記録。横は話数）',
      readerBarChart(charts.episodes.points),
      marked ? '色の違う棒が、離脱率の基準の話。' : ''));
  }
  if (charts.day) {
    blocks.push(readerChartBlock('日ごとのPV（作品全体）', readerBarChart(charts.day.points), ''));
  }
  if (charts.month) {
    blocks.push(readerChartBlock('月ごとのPV（作品全体）', readerBarChart(charts.month.points), ''));
  }
  if (charts.year) {
    blocks.push(readerChartBlock('年ごとのPV（作品全体）', readerBarChart(charts.year.points), ''));
  }
  if (charts.total) {
    blocks.push(readerChartBlock('作品全体のPV（取り込みごとの累計）',
      readerLineChart(charts.total.points), ''));
  }
  /*
    ブックマーク・評価ポイントの増減（残課題 B11 の続き。Narou.fun の日ごとの表から）。
    **減った日は0の線より下へ、赤で描く**（執筆量のグラフの「削った日」と同じ描き方）。
    数には符号を付ける——増減のグラフで「1」と書くと、増えたのか減ったのか読めない。
  */
  const periodNames = { day: '日', month: '月', year: '年' };
  (charts.changes || []).forEach((chart) => {
    const name = periodNames[chart.period] || '';
    const suffix = chart.unit ? chart.unit : ' ' + chart.label;
    const fell = chart.points.some((point) => point.value < 0);
    blocks.push(readerChartBlock(name + 'ごとの' + chart.label + 'の増減（作品全体）',
      readerBarChart(chart.points, suffix, true),
      fell ? '0の線より下の赤い棒は、前の' + name + 'より減った' + name + '。' : ''));
  });
  return blocks.join('');
}

/** 増減の数に符号を付ける（「+2」「−1」「0」）。負の記号は全角の幅で読みやすいマイナス */
function readerSignedCount(value) {
  if (value > 0) return '+' + formatCount(value);
  if (value < 0) return '−' + formatCount(-value);
  return '0';
}

function readerChartBlock(title, svgHtml, note) {
  return '<div class="site-sub">' + escapeHtml(title) + '</div>' + svgHtml +
    (note ? '<div class="site-foot">' + escapeHtml(note) + '</div>' : '');
}

/**
 * 目盛りを出す位置。**執筆量のグラフ（renderChart）と同じ間引き方**
 * ——本数とラベルの幅の両方で決め、右端（いちばん新しい点）から数える。
 */
function readerTickIndices(points, slot) {
  const maxLabelWidth = Math.max(1, ...points.map((point) => estimateLabelWidth(point.label)));
  const step = Math.max(
    Math.ceil(points.length / 12),
    Math.ceil((maxLabelWidth + 8) / slot),
    1
  );
  const shown = new Set();
  for (let i = points.length - 1; i >= 0; i -= step) shown.add(i);
  return shown;
}

/**
 * 棒グラフ。**執筆量のグラフと同じ作り**（.chart-wrap・.bar・.axis・.tick）。
 *
 * 話ごとは219本になることがあるので、本数が多いときは棒を細くする
 * （はみ出たぶんは .chart-wrap が横に送れる）。
 *
 * **負の値も描ける**（残課題 B11 の続き。ブックマークの増減）。負の棒は0の線より
 * 下へ、赤（.bar.negative）で描き、0の線はその分だけ上がる。負が無ければ0の線は
 * 下端のままで、PVのグラフはこれまでと同じ見た目になる。
 *
 * @param suffix 数のあとに付ける文字（既定は「 PV」）
 * @param signed 真なら数に符号を付ける（増減のグラフ）
 */
function readerBarChart(points, suffix, signed) {
  const count = points.length;
  const barWidth = count > 60 ? 4 : count > 30 ? 10 : 26;
  const gap = count > 60 ? 1 : count > 30 ? 3 : 6;
  const slot = barWidth + gap;
  const padLeft = 56;
  const padRight = 12;
  const padTop = 16;
  const padBottom = 34;
  const plotHeight = 140;
  const width = padLeft + padRight + count * slot;
  const height = padTop + plotHeight + padBottom;
  const values = points.map((point) => point.value);
  const minValue = Math.min(0, ...values);
  // 負の無いグラフは、これまでどおり上端を1以上にする（0だけの日に高さ0で割らない）
  const maxValue = Math.max(minValue < 0 ? 0 : 1, ...values);
  const span = maxValue - minValue || 1;
  const baseY = padTop + plotHeight;
  // 0の線。負の日があれば、その分だけ上がる
  const zeroY = padTop + (maxValue / span) * plotHeight;
  const tail = suffix === undefined ? ' PV' : suffix;
  const show = (value) => (signed ? readerSignedCount(value) : formatCount(value));

  const parts = [];
  parts.push('<line class="axis" x1="' + padLeft + '" y1="' + zeroY + '" x2="' + width + '" y2="' + zeroY + '" />');
  if (maxValue > 0) {
    parts.push('<text class="tick" x="4" y="' + (padTop + 8) + '">' + show(maxValue) + '</text>');
  }
  parts.push('<text class="tick" x="4" y="' + (zeroY + 3) + '">0</text>');
  if (minValue < 0) {
    parts.push('<text class="tick" x="4" y="' + (baseY + 3) + '">' + show(minValue) + '</text>');
  }

  const shown = readerTickIndices(points, slot);
  points.forEach((point, index) => {
    const x = padLeft + index * slot;
    const barHeight = Math.max(point.value === 0 ? 0 : 1, (Math.abs(point.value) / span) * plotHeight);
    const y = point.value >= 0 ? zeroY - barHeight : zeroY;
    parts.push(
      '<rect class="bar' + (point.value < 0 ? ' negative' : '') + (point.marked ? ' mark' : '') +
      '" x="' + x + '" y="' + y +
      '" width="' + barWidth + '" height="' + barHeight + '" rx="1">' +
      '<title>' + escapeHtml(point.label + '  ' + show(point.value) + tail) + '</title>' +
      '</rect>'
    );
    // 基準の話は、目盛りの間引きに関係なく棒の上へ名前を出す
    if (point.marked) {
      parts.push(
        '<text class="tick" x="' + (x + barWidth / 2) + '" y="' + Math.max(10, y - 3) +
        '" text-anchor="middle">' + escapeHtml(point.label) + '</text>'
      );
    }
    if (shown.has(index)) {
      parts.push(
        '<text class="tick" x="' + (x + barWidth / 2) + '" y="' + (baseY + 16) +
        '" text-anchor="middle">' + escapeHtml(point.label) + '</text>'
      );
    }
  });
  return '<div class="chart-wrap"><svg width="' + width + '" height="' + height +
    '" viewBox="0 0 ' + width + ' ' + height + '">' + parts.join('') + '</svg></div>';
}

/**
 * 折れ線（作品全体のPVの伸び）。**縦軸は最小から最大まで**を使う——累計は
 * 0から引くと、伸びがほとんど平らに見える。上下の端に実際の数を書く。
 */
function readerLineChart(points) {
  const slot = 32;
  const padLeft = 72;
  const padRight = 12;
  const padTop = 12;
  const padBottom = 34;
  const plotHeight = 140;
  const width = padLeft + padRight + points.length * slot;
  const height = padTop + plotHeight + padBottom;
  const values = points.map((point) => point.value);
  const maxValue = Math.max(...values);
  const minValue = Math.min(...values);
  const span = maxValue - minValue || 1;
  const baseY = padTop + plotHeight;
  const xOf = (index) => padLeft + index * slot + slot / 2;
  const yOf = (value) => baseY - ((value - minValue) / span) * plotHeight;

  const parts = [];
  parts.push('<line class="axis" x1="' + padLeft + '" y1="' + baseY + '" x2="' + width + '" y2="' + baseY + '" />');
  parts.push('<text class="tick" x="4" y="' + (padTop + 8) + '">' + formatCount(maxValue) + '</text>');
  if (minValue !== maxValue) {
    parts.push('<text class="tick" x="4" y="' + (baseY + 3) + '">' + formatCount(minValue) + '</text>');
  }
  if (points.length > 1) {
    parts.push('<polyline class="line" points="' +
      points.map((point, index) => xOf(index) + ',' + yOf(point.value)).join(' ') + '" />');
  }
  const shown = readerTickIndices(points, slot);
  points.forEach((point, index) => {
    parts.push(
      '<circle class="dot" cx="' + xOf(index) + '" cy="' + yOf(point.value) + '" r="3">' +
      '<title>' + escapeHtml(formatWhen(point.key) + '  ' + formatCount(point.value) + ' PV') + '</title>' +
      '</circle>'
    );
    if (shown.has(index)) {
      parts.push(
        '<text class="tick" x="' + xOf(index) + '" y="' + (baseY + 16) +
        '" text-anchor="middle">' + escapeHtml(point.label) + '</text>'
      );
    }
  });
  return '<div class="chart-wrap"><svg width="' + width + '" height="' + height +
    '" viewBox="0 0 ' + width + ' ' + height + '">' + parts.join('') + '</svg></div>';
}

/** ラベル（小さく薄く）と数字の組。ラベルが空なら数字だけ置く */
function readerValue(label, valueHtml) {
  return '<div class="reader-value">' +
    (label ? '<span class="k">' + escapeHtml(label) + '</span>' : '') +
    '<span class="v">' + valueHtml + '</span></div>';
}

/**
 * 読者の反応の表（設計書6.79.7）。**1回の取り込み＝1行。**
 *
 * **見出しを付ける。** 順位の表と2つ並ぶので、どちらの数字なのかが
 * 列名だけでは分からない。
 *
 * **出す列は core 側が決める**（readerStatsColumns）。全行が同じ値の列は
 * 幅を食うだけで何も伝えず、表を折り返させていた。
 *
 * @param fold 古い記録を畳むか。話ごとの表は1回ぶんしか無いので畳まない
 */
function renderReaderStatsTable(table, title, fold) {
  if (!table || !table.rows || table.rows.length === 0) return '';
  const columns = table.columns || {};
  const head = ['<th>日時</th>'];
  if (columns.scope) head.push('<th>範囲</th>');
  // 粒度の列を無くしたので、「その時点」は見出しに1回だけ書く
  if (columns.snapshot) head.push('<th>反応（その時点）</th>');
  if (columns.day) head.push('<th>今日</th>');
  if (columns.month) head.push('<th>今月</th>');
  if (columns.other) head.push('<th>その他</th>');
  if (columns.source) head.push('<th>出どころ</th>');
  if (columns.note) head.push('<th>メモ</th>');

  const body = table.rows.map((row) => {
    const cells = ['<td>' + escapeHtml(formatWhen(row.readAt)) + '</td>'];
    if (columns.scope) cells.push('<td>' + escapeHtml(row.scope) + '</td>');
    if (columns.snapshot) cells.push('<td>' + escapeHtml(row.snapshot) + '</td>');
    if (columns.day) cells.push('<td>' + escapeHtml(row.day) + '</td>');
    if (columns.month) cells.push('<td>' + escapeHtml(row.month) + '</td>');
    if (columns.other) cells.push('<td>' + escapeHtml(row.other) + '</td>');
    if (columns.source) cells.push('<td>' + escapeHtml(row.source) + '</td>');
    if (columns.note) cells.push('<td>' + escapeHtml(row.note) + '</td>');
    return '<tr>' + cells.join('') + '</tr>';
  });

  const shown = fold ? body.slice(0, ${READER_STATS_VISIBLE_ROWS}) : body;
  const rest = fold ? body.slice(${READER_STATS_VISIBLE_ROWS}) : [];
  let html = title ? '<div class="site-sub">' + escapeHtml(title) + '</div>' : '';
  html += readerTableOf(head, shown);
  if (rest.length > 0) {
    html += '<vscode-collapsible class="fold" heading="これまでの記録（あと ' +
      formatCount(rest.length) + ' 件）">' +
      readerTableOf(head, rest) + '</vscode-collapsible>';
  }
  // 出どころが1種類なら、列にせず表の下へ1回だけ書く
  if (columns.onlySource) {
    html += '<div class="site-foot">すべて' + escapeHtml(columns.onlySource) +
      'で取り込んだものです。</div>';
  }
  return html;
}

function readerTableOf(head, body) {
  return '<table><thead><tr>' + head.join('') + '</tr></thead><tbody>' +
    body.join('') + '</tbody></table>';
}

/**
 * 話ごとの記録（設計書6.79.7）。**作品全体とは別の表にして、既定で畳む。**
 *
 * アクセス数のページは1回で50話ぶん入る（219話なら250行）ので、作品全体の
 * 行と混ぜると読めなくなる。**まだ1件も無ければ、この節ごと出さない。**
 */
function renderReaderEpisodes(table) {
  if (!table || !table.rows || table.rows.length === 0) return '';
  // 見出しは属性（heading）へ入れるので、逃がした字だけを使う
  return '<vscode-collapsible class="fold" heading="話ごとの記録（' +
    formatCount(table.rows.length) + '話・最新 ' +
    escapeHtml(formatWhen(table.rows[0].readAt)) + '）">' +
    renderReaderStatsTable(table, '', false) + '</vscode-collapsible>';
}

/**
 * 表の下の注記。**あるものについてだけ言う**（0.33.9のレビュー）。
 *
 * 順位を1件も記録していない作品でも「順位は…」で始まっていたので、反応だけを
 * 記録している作者には身に覚えのない説明になっていた。どの但し書きも
 * 「サイトから自動で取ってこない」ことを言うためにある（6.68.1の線）。
 */
function siteRecordsNote(records) {
  const notes = [];
  if (records.some((record) => (record.history || []).length > 0)) {
    // 名前はメニューの字面に揃える（0.75.8）。メニューで探すときに
    // 見つからない名前を案内に書くと、押す場所が分からなくなる
    notes.push(records.some((record) => record.apiAttribution)
      // なろうAPIで取った順位がある（2026-11-02）。自動では取らないことは変わらない
      ? '順位は「ランキング記録」で書き足した値と、ボタンを押したときだけなろう殿堂入りAPIから取った値。' +
        '自動では取ってこない。'
      : '順位は「ランキング記録」で書き足した値。' +
        'サイトから自動で取ってこない。');
  }
  if (records.some((record) => record.readerLatest)) {
    notes.push('読者の反応は、手入力か、ご自身で開いた管理画面から' +
      '貼り付けたものだけ。');
  }
  // 分析リンクも「開くだけ」であることを、その場で言う（6.79.7）
  if (records.some((record) => record.analysisUrl)) {
    notes.push('分析（Narou.fun）はブラウザで開くだけ。' +
      '中身は読み取らない。');
  }
  return notes.join('');
}

/** 記録した日時。読めない値はそのまま出す（作者が手で書いたかもしれない） */
function formatWhen(value) {
  const when = new Date(value);
  if (Number.isNaN(when.getTime())) return String(value);
  const pad = (number) => String(number).padStart(2, '0');
  return when.getFullYear() + '/' + pad(when.getMonth() + 1) + '/' +
    pad(when.getDate()) + ' ' + pad(when.getHours()) + ':' + pad(when.getMinutes());
}

function renderEpisodes() {
  if (!state || !state.episodes) return;
  const summary = state.episodes.summary;
  document.getElementById('episode-cards').innerHTML = [
    card('話数', formatCount(summary.countedFiles) + '話',
      summary.conflictedFiles > 0 ? '競合 ' + summary.conflictedFiles + '件は未集計' : '合計 ' + formatCount(summary.totalChars) + '字', null),
    card('平均', formatCount(summary.averageChars) + '字',
      '中央値 ' + formatCount(summary.medianChars) + '字', null),
    card('いちばん長い話', summary.longest ? formatCount(summary.longest.chars) + '字' : '—',
      summary.longest ? (summary.longest.chapterLabel || summary.longest.fileName) : '', null),
    card('いちばん短い話', summary.shortest ? formatCount(summary.shortest.chars) + '字' : '—',
      summary.shortest ? (summary.shortest.chapterLabel || summary.shortest.fileName) : '', null),
  ].concat(
    // 種類の目安（設計書6.109.7）。小説では来ないので、カードは4枚のまま
    summary.totalMeasureShort
      ? [card('種類の目安', summary.totalMeasureShort, summary.totalMeasure || '', null)]
      : []
  ).join('');

  const rows = state.episodes.rows;
  const maxNet = rows.reduce((max, row) => Math.max(max, row.chars), 0) || 1;
  // 列の見出しは、数えた数え方に合わせる（J1。作品一覧・下の帯と同じ設定）
  const countHead = summary.countMode === 'gross' ? '総文字数' : '純文字数';
  const table = document.getElementById('episode-table');
  if (rows.length === 0) {
    // 0話の作品でもタブは隠さず、ここで言う（作者の判断 2026-11-01）
    table.innerHTML = '<div class="empty">まだ${unitNoun}がありません。</div>';
    return;
  }
  // **数字の出どころを黙って変えない。** 合本（1ファイルに複数話）は
  // 中の全話の合計なので平均・中央値から外してあり、そのことをその場で断る
  const collectedNote = summary.collectedFiles > 0
    ? '<div class="note">合本の ' + summary.collectedFiles +
      '件は、1話分の長さではないため平均・中央値・長短の印から外しています' +
      '（合計字数には入っています）。</div>'
    : '';
  // 種類の目安の列（設計書6.109.7）。**どの話にも目安が無ければ列ごと出さない**
  // ——小説の一覧は、これまでと同じ列のまま
  const hasMeasure = rows.some((row) => row.measure);
  table.innerHTML = collectedNote +
    '<table><thead><tr>' +
    '<th class="nowrap">話</th><th class="episode-title">タイトル</th><th class="num nowrap">' + countHead + '</th><th class="num nowrap">原稿用紙</th>' +
    (hasMeasure ? '<th class="num measure">目安</th>' : '') +
    '<th class="num nowrap">平均比</th><th>長さ</th></tr></thead><tbody>' +
    rows.map((row) => {
      if (row.conflicted) {
        return '<tr class="clickable" data-path="' + escapeHtml(row.filePath) + '">' +
          '<td class="nowrap">' + escapeHtml(row.chapterLabel || '—') + '</td>' +
          '<td class="episode-title">' + escapeHtml(row.title || row.fileName) + '</td>' +
          '<td class="num conflicted" colspan="' + (hasMeasure ? 5 : 4) + '">⚠ 残す文が決まっていません（未集計）</td></tr>';
      }
      const flag = row.flag === 'short'
        ? '<span class="flag short">短い</span>'
        : row.flag === 'long' ? '<span class="flag long">長い</span>' : '';
      const collected = row.collectedCount !== null
        ? ' <span class="flag">' + row.collectedCount + '話分</span>' : '';
      return '<tr class="clickable" data-path="' + escapeHtml(row.filePath) + '">' +
        '<td class="nowrap">' + escapeHtml(row.chapterLabel || '—') + '</td>' +
        '<td class="episode-title">' + escapeHtml(row.title || row.fileName) + collected + '</td>' +
        '<td class="num nowrap">' + formatCount(row.chars) + '</td>' +
        '<td class="num nowrap">約' + formatCount(row.pages) + '枚</td>' +
        (hasMeasure ? '<td class="num measure">' + escapeHtml(row.measure || '—') + '</td>' : '') +
        '<td class="num nowrap">' + Math.round(row.ratio * 100) + '%</td>' +
        '<td><div class="mini">' + meterSvg(Math.round((row.chars / maxNet) * 100), '') +
        '</div>' + flag + '</td></tr>';
    }).join('') +
    '</tbody></table>';

  table.querySelectorAll('[data-path]').forEach((el) => {
    el.addEventListener('click', () => {
      vscode.postMessage({ type: 'open', filePath: el.dataset.path });
    });
  });
}

/* ── 目標の達成を祝う（設計書6.3.8） ── */

/**
 * 作品の連載中／完結の印と、サイトの印との食い違い（作者の指示 2026-11-01）。
 * **概要に控えめに1行だけ**出す。印も届いた印も無い作品では何も出さない（静かにする）。
 *
 * 作品の印は作者が決めた値で、ここからは書き換えない。［切り替える］は拡張機能側の
 * 「連載状態切替」へ頼むだけ（画面の中で台帳を書かない）。
 * 全作品の画面には届かない（state.workFacts が無い）ので、そのときは何も描かない。
 */
function renderWorkFacts() {
  const host = document.getElementById('work-facts');
  if (!host) return;
  const facts = state && state.workFacts;
  if (!facts) {
    host.innerHTML = '';
    return;
  }
  const parts = [];
  if (facts.completion) {
    parts.push('連載の状態：' + escapeHtml(facts.completion.label));
  } else if (facts.suggestion) {
    // 決めていない作品。届いた印は提案として言うだけ
    parts.push('連載の状態：まだ決めていません（サイトでは' +
      escapeHtml(facts.suggestion.label) + '）');
  }
  if (facts.notice) {
    parts.push('<span class="facts-warn">' + escapeHtml(facts.notice) + '</span>');
  }
  if (parts.length === 0) {
    host.innerHTML = '';
    return;
  }
  parts.push('<span class="link" data-work-completion="1">切り替える</span>');
  host.innerHTML = parts.join('　');
  host.querySelectorAll('[data-work-completion]').forEach((el) => {
    el.addEventListener('click', () => {
      vscode.postMessage({ type: 'setWorkCompletion' });
    });
  });
}

/**
 * サイトのタグと付け替えの記録（作者の指示 2026-11-01）。そのサイトのタブ（「カクヨムの反応」など）に出す。
 *
 * タグは**画面の並びのまま**（サイトの画面と見比べられるように）。0個と分かったときは
 * 「なし」、まだ届いていないときは出さない（分からないのと0個は別のこと）。
 * 付け替えは古い記録ほど要らないので畳む。
 */
function renderSiteTags(record) {
  let html = '';
  if (record.tags) {
    html += '<div class="site-sub">タグ' +
      (record.tagsAt ? '（' + escapeHtml(formatWhen(record.tagsAt)) + ' に読んだもの）' : '') +
      '</div>';
    html += record.tags.length > 0
      ? '<div class="site-tags">' + record.tags.map((tag) =>
          '<span class="site-tag">' + escapeHtml(tag) + '</span>').join('') + '</div>'
      : '<div class="site-meta">なし</div>';
  }
  const history = record.tagHistory || [];
  if (history.length > 0) {
    const rows = history.map((change) => {
      const removed = change.before.filter((tag) => change.after.indexOf(tag) < 0);
      const added = change.after.filter((tag) => change.before.indexOf(tag) < 0);
      // 足しも外しもしていなければ、並べ替えただけ
      const what = removed.length === 0 && added.length === 0
        ? '並べ替え'
        : [
            added.length > 0 ? '足した：' + added.map(escapeHtml).join('・') : '',
            removed.length > 0 ? '外した：' + removed.map(escapeHtml).join('・') : '',
          ].filter((text) => text).join(' ／ ');
      return '<tr><td>' + escapeHtml(formatWhen(change.changedAt)) + '</td>' +
        '<td>' + what + '</td>' +
        '<td>' + (change.before.length > 0 ? change.before.map(escapeHtml).join('・') : 'なし') + '</td></tr>';
    });
    html += '<vscode-collapsible class="fold" heading="タグの付け替え（' +
      formatCount(history.length) + '回）">' +
      '<table><thead><tr><th>気づいた日時</th><th>変えたところ</th><th>前のタグ</th></tr></thead>' +
      '<tbody>' + rows.join('') + '</tbody></table>' +
      '<div class="site-foot">日時は、付け替えたあとの画面を読んだときのものです（サイトで付け替えた時刻ではありません）。</div>' +
      '</vscode-collapsible>';
  }
  return html;
}

/**
 * サイトどうしのタグの食い違い（作者の使い道「サイトごとの食い違いを見る」）。
 * 片方にしか無いタグを、サイトごとに1行で言う。並びの違いは食い違いにしない（core が決める）
 */
function renderSiteCrossNotes(site) {
  /*
    サイトのタブに分けたので（2026-11-01）、**そのサイトに関わる分だけ**をそのタブで言う。
    以前は「読者の反応」の頭に全サイトぶんを1行で並べていた
  */
  const facts = state && state.workFacts;
  const notes = [];
  const difference = ((facts && facts.tagDifferences) || []).find((entry) => entry.site === site);
  if (difference) {
    notes.push('ほかのサイトに無いタグ：' + difference.only.map(escapeHtml).join('・'));
  }
  const mismatch = ((facts && facts.mismatches) || []).find((entry) => entry.site === site);
  if (mismatch && facts.completion) {
    notes.push('<span class="facts-warn">作品は' + escapeHtml(facts.completion.label) +
      'にしてありますが、このサイトでは' + escapeHtml(mismatch.completionLabel) + 'です。</span>');
  }
  return notes.length > 0 ? '<div class="note">' + notes.join('<br>') + '</div>' : '';
}

/** いま選んでいるタブの鍵（まだ選んでいなければ、開いたときのタブ） */
function activeTabKey() {
  const active = document.querySelector('.tab.active');
  return active ? active.dataset.page : (document.body.dataset.initialTab || 'overview');
}

/**
 * サイトのタブを、届いたサイトの並びに揃える（作者の指示 2026-11-01「二段のタブとせず」）。
 *
 * 外側のタブの並びの後ろに、サイトのタブ（data-site を持つもの）だけを足し引きする。
 * 並びが同じなら触らない——統計は本文を保存するたびに届くので、そのたびに作り直すと
 * 焦点が外れる。押したときの動き（クリック・矢印キー）はタブの並びで受けているので、
 * 作り直したタブでもそのまま効く。
 *
 * **見ていたサイトのタブが無くなったら「概要」へ**（投稿先から外し、記録も無いサイト）。
 * このときは覚え直さない（作者が押したのではない）。
 */
function syncSiteTabs(sites) {
  const bar = document.getElementById('tabs');
  if (!bar) return;
  const want = sites.map((tab) => 'site-' + tab.site);
  const shown = Array.from(bar.querySelectorAll('.tab[data-site]'));
  if (shown.map((el) => el.dataset.page).join(',') === want.join(',')) return;
  const current = activeTabKey();
  shown.forEach((el) => el.remove());
  bar.insertAdjacentHTML('beforeend', sites.map((tab) => {
    const key = escapeHtml(tab.site);
    return '<div class="tab" role="tab" id="tab-site-' + key + '" data-page="site-' + key +
      '" data-site="' + key + '" aria-controls="page-site-' + key +
      '" aria-selected="false" tabindex="-1">' + escapeHtml(tab.tabLabel || tab.label) + '</div>';
  }).join(''));
  const keep = current.indexOf('site-') !== 0 || want.indexOf(current) >= 0;
  selectTab(keep ? current : 'overview', false, false);
}

/**
 * 達成の記録。**どの目標をいつ達成したか**を残す。
 * 風船は数秒で消えるが、この印は残る（動きを減らす設定では、印だけになる）。
 */
function renderAchievements() {
  const host = document.getElementById('achievements');
  const rows = (state && state.achievements) || [];
  if (rows.length === 0) {
    host.innerHTML = '';
    return;
  }
  const best = streakHeadline(state.achievementStreaks);
  host.innerHTML =
    '<div class="achievements"><div class="achievements-head">達成の記録' +
    (best ? '<span class="best">' + escapeHtml(best) + '</span>' : '') +
    '</div>' +
    rows.map((row) =>
      '<div class="achievement-row"><span class="mark">達成</span>' +
      '<span class="day">' + escapeHtml(row.day) + '</span>' +
      '<span>' + escapeHtml(row.text) + '</span>' +
      (row.streak ? '<span class="streak">' + escapeHtml(row.streak) + '</span>' : '') +
      '</div>'
    ).join('') +
    '</div>';
}

/**
 * 最長の連続（1日・1か月）。**途切れたことは言わない**——いまの連続ではなく
 * これまでの最長だけを出す（作者の裁定、2026-09-23）。拡張機能は2以上のときだけ送る。
 */
function streakHeadline(streaks) {
  if (!streaks) return '';
  const parts = [];
  if (typeof streaks.dailyBest === 'number') parts.push('最長 ' + streaks.dailyBest + '日連続');
  if (typeof streaks.monthlyBest === 'number') parts.push('最長 ' + streaks.monthlyBest + 'か月連続');
  return parts.join('・');
}

/**
 * 上げ終えた祝いの鍵。**同じ祝いを二度上げない。** 保存が続くと、
 * 「見せ終えた」が拡張機能へ届く前に同じ祝いがもう一度送られてくることがある。
 */
const playedCelebrations = new Set();
/** 風船と花火を出しておく長さ。数秒で消え、書く手を待たせない */
const CELEBRATION_MS = 4500;
const CELEBRATION_COLORS = ['#f25f5c', '#ffcf3f', '#4cc9a0', '#4ea8ff', '#b983ff', '#ff8c42'];

function reducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function celebrate(payload) {
  if (!payload || !Array.isArray(payload.ids)) return;
  const fresh = payload.ids.filter((id) => !playedCelebrations.has(id));
  if (fresh.length === 0) return;
  fresh.forEach((id) => playedCelebrations.add(id));
  showCelebrationBanner(Array.isArray(payload.lines) ? payload.lines : []);
  if (!reducedMotion()) runCelebration(payload.size, payload.balloons);
  vscode.postMessage({ type: 'celebrated', ids: payload.ids });
}

/** 何を達成したかの札。動きを減らす設定でも出す（これが「達成」の印になる） */
function showCelebrationBanner(lines) {
  const banner = document.createElement('div');
  banner.className = 'celebrate-banner';
  banner.setAttribute('role', 'status');
  const head = document.createElement('div');
  head.className = 'head';
  head.textContent = 'おめでとうございます';
  banner.appendChild(head);
  lines.forEach((line) => {
    const row = document.createElement('div');
    row.textContent = line;
    banner.appendChild(row);
  });
  document.body.appendChild(banner);
  setTimeout(() => banner.classList.add('fade'), CELEBRATION_MS);
  setTimeout(() => banner.remove(), CELEBRATION_MS + 800);
}

/** 終わり際は全体を薄くして消す（ぱっと消えると、かえって目が引かれる） */
function celebrationAlpha(elapsed) {
  return elapsed > CELEBRATION_MS - 600
    ? Math.max(0, (CELEBRATION_MS - elapsed) / 600)
    : 1;
}

/**
 * 描く風船の数。拡張機能から届いた数を使い、届かない・壊れていれば
 * 大きさから決める（size === 'small' ? 5 : 12。連続を数える前の版と同じ）。
 * **40個で止める**——拡張機能側の上限（1日24個・1か月30個）より余裕を持たせた
 * 画面側の歯止めで、届いた値がどうであれ画面を埋め尽くさない。
 */
function balloonCountFor(size, balloons) {
  if (typeof balloons !== 'number' || !Number.isFinite(balloons)) {
    return size === 'small' ? 5 : 12;
  }
  return Math.max(1, Math.min(40, Math.round(balloons)));
}

/**
 * 風船（と花火）を描く。**外部のライブラリは使わず Canvas で描く**
 * （WebView の CSP を緩めずに済み、配布物も重くならない）。
 *
 * - small（1日の目標）：風船を少し
 * - balloons（1か月の目標）：風船をたくさん
 * - fireworks（作品の文字量・締切、連続の節目・最長を超えた日）：風船に花火を足す
 *
 * 風船の数は拡張機能が決めて送る（連続が続くほど増える。core/celebrationStreaks.ts）。
 */
function runCelebration(size, balloons) {
  const canvas = document.createElement('canvas');
  canvas.className = 'celebrate-layer';
  canvas.setAttribute('aria-hidden', 'true');
  const width = window.innerWidth;
  const height = window.innerHeight;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  document.body.appendChild(canvas);
  ctx.scale(ratio, ratio);

  const pick = () => CELEBRATION_COLORS[Math.floor(Math.random() * CELEBRATION_COLORS.length)];
  const balloonCount = balloonCountFor(size, balloons);
  const flock = [];
  for (let index = 0; index < balloonCount; index++) {
    const radius = 14 + Math.random() * 10;
    flock.push({
      x: (width * (index + 0.5)) / balloonCount + (Math.random() - 0.5) * 40,
      y: height + radius * 2 + Math.random() * height * 0.35,
      radius,
      // 画面の下から上まで、3〜4秒ほどで抜ける速さ
      speed: (height + 200) / (3000 + Math.random() * 1200),
      phase: Math.random() * Math.PI * 2,
      color: pick(),
    });
  }

  const bursts = [];
  /*
    grand（順位で1位に入った。2026-11-02）は大きな花火：数を増やし、火花も多くする。
    区切りは拡張機能の側（core/rankCelebrations.ts）が決めて送る
  */
  const grand = size === 'grand';
  if (size === 'fireworks' || grand) {
    for (let index = 0; index < (grand ? 12 : 5); index++) {
      bursts.push({
        at: 250 + index * 550,
        x: width * (0.2 + Math.random() * 0.6),
        y: height * (0.15 + Math.random() * 0.3),
        color: pick(),
        done: false,
      });
    }
  }
  const sparks = [];

  const start = performance.now();
  let last = start;
  function frame(now) {
    const elapsed = now - start;
    const step = Math.min(50, now - last);
    last = now;
    ctx.clearRect(0, 0, width, height);
    const alpha = celebrationAlpha(elapsed);
    ctx.globalAlpha = alpha;

    flock.forEach((balloon) => {
      const y = balloon.y - balloon.speed * elapsed;
      const x = balloon.x + Math.sin(elapsed / 650 + balloon.phase) * 12;
      const r = balloon.radius;
      // 糸
      ctx.strokeStyle = 'rgba(127, 127, 127, 0.7)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y + r * 1.15);
      ctx.quadraticCurveTo(x + Math.sin(elapsed / 300 + balloon.phase) * 5, y + r * 1.15 + 18, x, y + r * 1.15 + 36);
      ctx.stroke();
      // 風船
      ctx.fillStyle = balloon.color;
      ctx.beginPath();
      ctx.ellipse(x, y, r * 0.85, r * 1.1, 0, 0, Math.PI * 2);
      ctx.fill();
      // 結び目
      ctx.beginPath();
      ctx.moveTo(x - 3, y + r * 1.18);
      ctx.lineTo(x + 3, y + r * 1.18);
      ctx.lineTo(x, y + r * 1.05);
      ctx.fill();
      // 光
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.beginPath();
      ctx.ellipse(x - r * 0.3, y - r * 0.4, r * 0.18, r * 0.3, -0.5, 0, Math.PI * 2);
      ctx.fill();
    });

    bursts.forEach((burst) => {
      if (burst.done || elapsed < burst.at) return;
      burst.done = true;
      const count = grand ? 64 : 36;
      for (let index = 0; index < count; index++) {
        const angle = (Math.PI * 2 * index) / count;
        const power = 0.12 + Math.random() * 0.08;
        sparks.push({
          x: burst.x,
          y: burst.y,
          vx: Math.cos(angle) * power,
          vy: Math.sin(angle) * power,
          born: elapsed,
          life: 1100 + Math.random() * 500,
          color: Math.random() < 0.7 ? burst.color : pick(),
        });
      }
    });
    for (let index = sparks.length - 1; index >= 0; index--) {
      const spark = sparks[index];
      const age = elapsed - spark.born;
      if (age > spark.life) {
        sparks.splice(index, 1);
        continue;
      }
      spark.vy += 0.00012 * step;
      spark.x += spark.vx * step;
      spark.y += spark.vy * step;
      ctx.globalAlpha = Math.min(alpha, 1 - age / spark.life);
      ctx.fillStyle = spark.color;
      ctx.beginPath();
      ctx.arc(spark.x, spark.y, 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (elapsed < CELEBRATION_MS) {
      requestAnimationFrame(frame);
    } else {
      canvas.remove();
    }
  }
  requestAnimationFrame(frame);
}

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message.type === 'celebrate') {
    celebrate(message.payload);
    return;
  }
  if (message.type === 'readerAdvice') {
    delete readerAdviceBusy[message.site];
    // 取りやめたときは、前の答えをそのまま残す（消すと見ていたものが消える）
    if (message.outcome && message.outcome.kind !== 'cancelled') {
      readerAdviceOutcomes[message.site] = message.outcome;
    }
    renderSiteRecords();
    return;
  }
  if (message.type === 'narouApi') {
    narouApiBusy = false;
    narouApiOutcome = message.outcome || null;
    renderSiteRecords();
    return;
  }
  if (message.type !== 'stats') return;
  state = message.data;
  document.getElementById('title').textContent = state.title;
  renderGranularity();
  renderContest();
  renderCards();
  renderWorkFacts();
  renderAchievements();
  renderChart();
  renderDevices();
  renderSiteRecords();
  renderEpisodes();
});

vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}
