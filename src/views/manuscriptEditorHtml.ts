/**
 * 原稿エディタの画面（設計書6.25）。
 *
 * 値はすべて postMessage で渡し、HTMLへ文字列として埋め込まない
 * （本文の引用符や `<` で画面が壊れるのを防ぐ）。提案パネルと同じ作法。
 *
 * ## 面は2つ——「組んで書く」（既定）と「書く」（設計書6.25・6.34）
 *
 * - **組んで書く面**は `contenteditable` に組み立てた見た目へ直接打ち込む。
 *   ルビ・傍点・用語の色分けが出たまま打てる。作者の指定（2026-08-29）で
 *   こちらが標準である
 * - **書く面**は `<textarea>`。IMEは何も細工しなくても確実に効く。
 *   縦書きは `writing-mode` で効かせる（textareaにも効く）
 *
 * 書く面を残すのは、`contenteditable` が**日本語の入力（IME）の変換中に
 * 差し替えると壊れうる作り**だからである（確定前の文字が消えたり二重に
 * 入ったりする）。ここは作者が1日じゅう触るところで、**壊れたときの被害が
 * 原稿そのもの**なので、組んで書く面が開けない・組み直せないときは
 * 書く面へ落ちる（安全弁）。かつてあった「読む」「並べる」の面は今は無い。
 *
 * 組んで書く面でいちばん危ないのは、DOMから記法テキストへ戻すところである。
 * ずれた瞬間に本文が壊れるので、
 *
 * - 面に入るとき **`記法→DOM→記法` が元の本文と一致するかを確かめる**
 *   （一致しなければ入らない）
 * - 貼り付けは**平文だけ**を入れる（外のHTMLが混ざると直列化が壊れる）
 * - 用語の色付けは **CSS Custom Highlight API**（DOMを書き換えない）
 *
 * を守る。
 */

import {
  CHOSEN_FONT_LINE_HEIGHT,
  DEFAULT_LINE_HEIGHT,
  DEFAULT_MANUSCRIPT_FONT,
  MANUSCRIPT_FONTS,
} from "../core/manuscriptFonts";
import { MANUSCRIPT_SIZE_DEFAULT } from "../core/manuscriptAppearance";
import { NOTATION_RULES } from "../core/manuscriptRender";
import { DEFAULT_MEMO_MARKERS, MEMO_TAG_CLASS_MAP } from "../core/sceneMemo";
import { TCY_RUN_PATTERN } from "../core/tateChuYoko";
import {
  kindLayoutCss,
  kindLineCss,
  kindLineRules,
  kindUsesScriptLayout,
} from "../core/kindLines";
import { SCRIPT_ROLE_MAX } from "../core/scriptLines";
import type { WorkKindKey } from "../core/workKind";
import { findAction } from "./actionList";
import { OBSERVE_VISIBLE_WIDTH_SOURCE } from "./visibleWidthScript";
import { IME_ENTER_GUARD_SOURCE } from "./imeEnterGuardScript";
import { SAVE_STATE_SOURCE } from "./saveStateScript";
import {
  scriptSurfaceBarHtml,
  SCRIPT_SURFACE_CARDS_HTML,
  SCRIPT_SURFACE_CSS,
  SCRIPT_SURFACE_SOURCE,
} from "./scriptSurfaceScript";
import {
  NOTE_COMPOSE_SOURCE,
  NOTE_HOOKS,
  NOTE_SURFACE_BAR_HTML,
  NOTE_SURFACE_CSS,
  NOTE_SURFACE_SOURCE,
} from "./noteSurfaceScript";
import { LAST_LINE_NEWLINE_SOURCE } from "./lastLineNewlineScript";
import { KEEP_PRESS_FOCUS_SOURCE } from "./pressFocusScript";
import { KEY_LABEL_SCRIPT } from "../core/keyLabels";
import { RIGHT_IME_LINE_SOURCE } from "../core/rightImeLineScript";
import { FINDING_LINE_LAYER_SCRIPT, findingLineLayerCss } from "./findingLineLayerScript";
import {
  EDITOR_COMPOSE_RULES_SOURCE,
  EDITOR_EMPHASIS_RULES_SOURCE,
  EDITOR_RESCUE_RULES_SOURCE,
  RESCUE_MAX_AGE_MS,
} from "../core/editorRules";

/**
 * 測る書体の名前。
 *
 * **一覧は `core/manuscriptFonts.ts` が持つ。** ここへ写すと、
 * 書体を1つ足すたびに2か所を直すことになる（片方が必ず古くなる）。
 *
 * 値をHTMLへ埋め込まない決まりの例外にあたるが、これは**作者の書いたもので
 * はなく、こちらが決めた定数**である（引用符や `<` は入らない）。
 */
const PROBE_FONT_NAMES = MANUSCRIPT_FONTS.map((font) => font.probe).filter(
  (name): name is string => name !== undefined
);

/**
 * 右クリックの「再開用資料」の名前（設計書6.36・6.25。0.76.7）。
 *
 * **メニューの項目から引く。** ここへ写すと、メニュー名を付け替えたときに
 * 右クリックだけが古い名前で残る。木から消えていたら（コマンドIDを
 * 変えたとき）空になり、項目ごと出さない——押しても何も起きない項目を
 * 置くより、無いほうがよい。**こちらが決めた定数**なので、PROBE_FONT_NAMES と
 * 同じく埋め込んでよい（作者の書いたものではない）。
 */
const RESUME_WRITING_LABEL = findAction("novelai.resumeWriting")?.label ?? "";

export function buildManuscriptEditorHtml(
  nonce: string,
  cspSource: string,
  /**
   * この原稿の作品の種類（設計書6.70・6.109）。**小説以外で組み方が変わる**
   * （台本の柱・ト書き・台詞、漫画の原作のページ・コマ、エッセイの見出し、
   * 歌詞の節の札）。
   *
   * 省略できるようにしてあるのは、作品を引けなかったときのためで、
   * そのときはこれまでどおりの画面になる。**小説では、出来上がる
   * HTMLが1バイトも変わらない**（test/unit/cross/composeFace.test.ts が見張る）。
   */
  kind?: WorkKindKey,
  /**
   * いまの環境でできること（設計書5.8.16）。**外部プロセスを起動できない（ブラウザ版）
   * ときは「PDF（この話）」を隠す**——作品の［PDF出力］を隠しているのと同じ理由
   * （印刷用のファイルをブラウザへ渡せない）。省けば手元の VS Code（隠さない）で、
   * そのときの HTML は以前と1バイトも変わらない
   */
  options: {
    readonly canRunProcesses?: boolean;
    /**
     * 続くダッシュの字の間を詰めるか（Mac だけ。core/markFont.ts の
     * tightenDashesFor。設計書6.34.5）。省けば詰めない——印の DOM は以前と同じ
     */
    readonly tightenDashes?: boolean;
    /**
     * 脚本の面の印（入口「原稿（脚本）」。設計書6.70.3）。上の列の［柱］［ト書き］［台詞］
     * ［音・転換］・役名の揃えと色・場面の札を足す（部品は views/scriptSurfaceScript.ts）。
     * 省けば何も足さない——**ほかの入口の HTML は以前と1バイトも変わらない**
     */
    readonly scriptSurface?: boolean;
    /** 脚本の面の上の列に［台本の書式への変換］を出すか（台本の作品だけ。設計書6.70.4） */
    readonly scriptConvert?: boolean;
    /**
     * note の面の印（入口「原稿（note）」。設計書6.69）。上の列の記法のボタンと、
     * ［貼り付け後］の画像・目次・カードの見た目を足し、画像を読めるように CSP へ
     * img-src を足す（部品は views/noteSurfaceScript.ts）。
     * 省けば何も足さない——**ほかの入口の HTML は以前と1バイトも変わらない**
     */
    readonly noteSurface?: boolean;
  } = {}
): string {
  const pdfHidden = options.canRunProcesses === false ? " hidden" : "";
  /*
    note の面の部品。印が無ければ全部空文字（脚本の面と同じ作り）。
    画像は作品フォルダーの中のもの（webview の場所）と、拡張機能が取って data: にした
    カードの絵だけ。画面から外の http へは出ない
  */
  const noteSurface = options.noteSurface === true;
  const noteImgCsp = noteSurface ? ` img-src ${cspSource} data:;` : "";
  const noteCss = noteSurface ? NOTE_SURFACE_CSS : "";
  const noteBodyClass = noteSurface ? " note-surface" : "";
  const noteBarHtml = noteSurface ? NOTE_SURFACE_BAR_HTML : "";
  const noteSource = noteSurface ? NOTE_SURFACE_SOURCE : "";
  // 書く面の見たまま（設計書6.69「書く面の見たまま編集」）。組み立ては compose の印の中、ほかは決まった所へ1行ずつ
  const noteComposeSource = noteSurface ? NOTE_COMPOSE_SOURCE : "";
  const noteHook = (name: keyof typeof NOTE_HOOKS): string => (noteSurface ? NOTE_HOOKS[name] : "");
  /*
    脚本の面の部品。印が無ければ全部空文字で、埋め込む所の前後の字も変えない
    （改行ごと部品の側に持たせてある）
  */
  const surface = options.scriptSurface === true;
  const surfaceCss = surface ? SCRIPT_SURFACE_CSS : "";
  const surfaceBodyClass = surface ? " script-surface" : "";
  const surfaceBarHtml = surface ? scriptSurfaceBarHtml(options.scriptConvert === true) : "";
  const surfaceCardsHtml = surface ? SCRIPT_SURFACE_CARDS_HTML : "";
  const surfaceSource = surface ? SCRIPT_SURFACE_SOURCE : "";
  /**
   * 種類ごとの組み方。**値は `core/kindLines.ts` の1か所**から借りる
   * （PDF・EPUBも同じ文字列を埋め込む。写しを置かない）。
   *
   * 小説なら空文字＝**規則が1つも増えない**。行頭の改行ごと
   * 空にしてあるので、小説のHTMLは以前と1文字も変わらない。
   */
  const kindCss = kindLineCss(kind);
  /*
    台本と漫画の原作だけ、台詞のぶら下げを「「」の位置にそろえる印と、ト書き・柱
    （漫画の原作では絵の説明とページ・コマ）のゴシックを足す（作者の裁定、2026-10-17。
    紙と同じ `kindLayoutCss`）。台詞と人物名は、作者が選んだ書体
    （novelai.manuscriptEditor.fontFamily。既定はゴシック）のまま。
    ゴシックは選んだ書体に関わらず固定の並び（選んだ書体がゴシックなら
    全部ゴシックに見えるだけで、困ることはない）
  */
  const layoutCss = kindUsesScriptLayout(kind) ? `\n${kindLayoutCss(kind)}` : "";
  const scriptCss = kindCss ? `\n${kindCss}${layoutCss}` : "";
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';${noteImgCsp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>原稿</title>
<style nonce="${nonce}">
* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0;
  display: flex;
  flex-direction: column;
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  color: var(--vscode-foreground);
  background: var(--vscode-editor-background);
}

/* ── 上の帯 ───────────────────────────── */
#bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--vscode-panel-border);
  flex: 0 0 auto;
  flex-wrap: wrap;
  /* 字数のボタンの幅を、帯の幅で決めるため（#countsButton） */
  container: novelai-bar / inline-size;
}
button {
  font-family: inherit;
  font-size: 12px;
  padding: 3px 9px;
  border: 1px solid var(--vscode-button-border, transparent);
  border-radius: 3px;
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
  cursor: pointer;
}
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.on {
  background: var(--vscode-button-background);
  color: var(--vscode-button-foreground);
}
/* **使えないものは消さずに、押せなくして薄くする**（設計書5.8、
   core/processAvailability.ts と同じ考え方）。消してしまうと
   「あるはずのものが無い」に見え、なぜ使えないのかが分からない。
   理由は隣に文で出す（読み上げなら #aloudNote） */
button:disabled { opacity: 0.45; cursor: default; }
button:disabled:hover { background: var(--vscode-button-secondaryBackground); }
#bar .sep,
.tray .sep {
  width: 1px;
  align-self: stretch;
  background: var(--vscode-panel-border);
  margin: 0 2px;
}

/* ── 上の1行の右のまとまり（設計書6.124.4） ───────────────
   話の移動・字数・保存。前は本文の下の2段に分かれていた。下の段が無くなったぶん、本文が高くなる。
   **狭いときは、まとまりごと次の段へ落ちる**（親の flex-wrap）。まとまりより狭ければ、
   ボタンの単位で折り返す。字の途中では折り返さない */
#barRight {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex-wrap: wrap;
  margin-left: auto;
}
#barRight button { white-space: nowrap; }
/* 絵だけのボタン。字の大きさのままでは小さくて押す所が分かりにくい */
#prev, #next {
  font-size: 16px;
  line-height: 1;
  padding: 2px 9px 4px;
}
/* 数が届く前と、桁が増えたときに、左の［最新話］などが動かない幅。足りないと、狭い窓で桁が増えた瞬間に
   帯が1段増え、本文の組みが変わる。「99,999字・今日 +9,999 ✓」まで入る幅を先に取る */
#countsButton {
  min-width: 14.5em;
  font-variant-numeric: tabular-nums;
}
/* 帯の中がその幅（14.5em＝174px）より狭い列では、先に取る幅を減らす。取ったままだと、まとまりごと
   窓の外へ出て、［›］・字数・保存の右端が切れる（窓の端で切れた列は 161px しか無い） */
@container novelai-bar (max-width: 174px) {
  #countsButton { min-width: 11em; }
}
#countsToday.reached { color: var(--vscode-testing-iconPassed, inherit); }
/* **幅は、いちばん長い「保存できていません」に合わせて固定する。** 字が替わるたびに
   幅が変わると、隣のボタンが動いて押し間違える */
#saveCheck { width: calc(9em + 24px); }
#saveCheck[data-state="saved"] { opacity: 0.7; }
#saveCheck[data-state="failed"] {
  color: var(--vscode-errorForeground, #f14c4c);
  font-weight: 600;
}
/* **同期先のある作品だけ、ボタンは［保存・同期］で固定し、状態を左の小さな字で見せる**
   （作者の決定 2026-12-28。設計書6.124.4）。無い作品では箱が無いのと同じ並び（contents）にして、
   見た目を変えない。状態の字も、いちばん長い9字の幅で固定する（字が替わっても何も動かない）。
   箱より列が狭ければ、状態の字がボタンの上の段へ落ちる */
#saveBox { display: contents; }
#saveState { display: none; }
#barRight.sync-target #saveBox {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex-wrap: wrap;
}
#barRight.sync-target #saveState {
  display: block;
  width: 9.5em;
  /* 字が無い間も同じ高さを取る（段が分かれた狭い列で、字が出たときにボタンが下がらない） */
  min-height: 1.4em;
  line-height: 1.4;
  font-size: 0.85em;
  text-align: right;
  white-space: nowrap;
  opacity: 0.8;
}
#barRight.sync-target #saveState[data-state="failed"] {
  color: var(--vscode-errorForeground, #f14c4c);
  font-weight: 600;
  opacity: 1;
}
#barRight.sync-target #saveCheck {
  width: calc(5em + 24px);
  color: var(--vscode-button-secondaryForeground);
  font-weight: inherit;
  opacity: 1;
}

/* ── 2段目（作者の決定 2026-11-08。設計書6.25） ─────────────
   上の列は［入力］［出力］［補助］［表示］の4つだけにし、押すと下にその段が開く。
   **開くのは1つずつ**（台本の trays）。読み上げの列（#aloud）と同じ形で、
   使わないあいだは段ごと畳む。狭い窓ではボタンの単位で次の行へ折り返す */
.tray {
  display: none;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--vscode-panel-border);
  flex: 0 0 auto;
  flex-wrap: wrap;
}
.tray.open { display: flex; }
.tray button { white-space: nowrap; }

/* ── 読み上げの列（音読推敲。設計書6.42） ─────────────
   **道具箱とは別の列にする。** 読み上げは「いま何をしているところか」が
   続いている操作（読んでいる・止めている・引っかかった）なので、上の帯へ
   混ぜると、押すたびに他のボタンの中から探すことになる。
   使わないあいだは列ごと畳んでおく */
#aloud {
  display: none;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--vscode-panel-border);
  flex: 0 0 auto;
  flex-wrap: wrap;
  font-size: 12px;
}
body.aloud #aloud { display: flex; }
#aloud .pick {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  opacity: 0.85;
}
#aloud select {
  font-family: inherit;
  font-size: 12px;
  padding: 2px 4px;
  border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border));
  border-radius: 3px;
  background: var(--vscode-dropdown-background, var(--vscode-editor-background));
  color: var(--vscode-dropdown-foreground, var(--vscode-foreground));
  /* 声の名前は長い（Microsoft Nanami Online … のような形）。列を折らない */
  max-width: 220px;
}
/* 使えない理由と、その場で起きたこと（声が止まった等）を出す */
#aloudNote { opacity: 0.85; }
/* 人物の声（設計書6.42.3）。選んでいる読み方の操作だけを出す */
#aloud .engine-only { display: none; }
body.aloudengine #aloud .engine-only { display: inline-block; }
/* 編集者モードで隠す［音声に書き出す］（設計書6.42.4）。上の inline-block に負けないように */
body.aloudengine #aloud .engine-only[hidden] { display: none; }
body.aloudengine #aloud .os-only { display: none; }
#aloudCast { opacity: 0.85; }

/* ── 本文を探す列（Ctrl+F。作者の裁定、2026-10-02。設計書6.25） ─────
   読み上げの列と同じく、使わないあいだは列ごと畳む */
#find {
  display: none;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--vscode-panel-border);
  flex: 0 0 auto;
  font-size: 12px;
}
body.finding #find { display: flex; }
#findInput {
  font-family: inherit;
  font-size: 12px;
  padding: 2px 6px;
  width: 16em;
  border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
  border-radius: 3px;
  background: var(--vscode-input-background, var(--vscode-editor-background));
  color: var(--vscode-input-foreground, var(--vscode-foreground));
}
#findCount { opacity: 0.85; min-width: 5em; }
/* **見つけた所の塗りは、読み上げの層（#aloudmarks）を借りる**（打つ面）。
   選択にも焦点にも触らずに色を置けるのはこの層だけである。
   組んで書く面と覚えた見た目の面（notepv）では出さない */
body.findmark:not(.compose):not(.notepv) #aloudmarks { display: block; }
#aloudmarks .mark-find {
  /* 読み上げ（水色）・用語（文字色）・メモ（黄）と見分けがつく橙。
     半透明にして、明るいテーマでも暗いテーマでも字が読めるようにする */
  background-color: rgba(255, 140, 0, 0.4);
}
/* 組んで書く面。**規則を分ける**——::highlight を知らない環境では、
   同じ規則に並べたほかの選択子まで丸ごと捨てられる */
::highlight(novelai-find) {
  background-color: rgba(255, 140, 0, 0.4);
}
/* **飛んだ行の光り**（作者の裁定、2026-10-03。設計書6.25.11）。数秒で消える。
   打つ面は探すと同じ層（#aloudmarks）を借りる。
   色は**テーマの焦点の枠の色**（focusBorder。VS Code が「いまここ」を示す
   青）。字の下を薄く塗るだけでは、短い行やメモの行（蛍光黄色の帯）の上で
   ほとんど見えなかった（画面の自動テストの写真で確かめた）ので、**枠で囲む**。
   color-mix を知らない環境のために、先に透けた青を置く */
body.revealmark:not(.compose):not(.notepv) #aloudmarks { display: block; }
#aloudmarks .mark-reveal {
  background-color: rgba(0, 120, 215, 0.25);
  background-color: color-mix(in srgb, var(--vscode-focusBorder, #0078d4) 25%, transparent);
  outline: 2px solid var(--vscode-focusBorder, #0078d4);
  border-radius: 2px;
}
/* 組んで書く面。**規則を分ける**（上の novelai-find と同じ理由）。
   ::highlight には枠が描けないので、枠は行の入れ物（.reveal-line）に付ける */
::highlight(novelai-reveal) {
  background-color: rgba(0, 120, 215, 0.25);
  background-color: color-mix(in srgb, var(--vscode-focusBorder, #0078d4) 25%, transparent);
}
/* 右傍線の入力欄（1字ずつの箱）。箱ごとに枠を引くと格子になるので、列の両脇に線を引いて
   行の枠の代わりにする（この欄は縦書きだけ）。影は組みを動かさない */
#rline .rl-find { background-color: rgba(255, 140, 0, 0.4); }
/* 読み上げている文・付箋の行。色はほかの面と同じ（#aloudmarks .mark-reading、#marks .memo-line） */
#rline .rl-reading { background-color: rgba(64, 160, 255, 0.28); }
#rline .rl-memo {
  background-color: var(--novelai-memo-marker, rgba(255, 235, 59, 0.45));
  /* 付箋は本文より小さく（組んで書く面の .memo と同じ） */
  font-size: 0.88em;
}
/* タグの色の丸。組んで書く面は行の入れ物の ::before に描くが、この欄に行の入れ物は無いので、
   行の頭の字の ::before に描く（字の箱の大きさは変わらない。色は .memo-todo などと同じ変数） */
#rline .rl-memo-head { position: relative; }
#rline .rl-memo-head::before {
  content: "";
  position: absolute;
  top: -0.75em;
  left: calc(50% - 0.21em);
  width: 0.42em;
  height: 0.42em;
  border-radius: 50%;
  background: var(--novelai-memo-other, #6b6b6b);
}
#rline .memo-todo::before { background: var(--novelai-memo-todo, #c01c28); }
#rline .memo-check::before { background: var(--novelai-memo-check, #9a6700); }
#rline .memo-foreshadow::before { background: var(--novelai-memo-foreshadow, #1a5fb4); }
#rline .memo-idea::before { background: var(--novelai-memo-idea, #1c7c3c); }
#rline .rl-reveal {
  background-color: rgba(0, 120, 215, 0.25);
  background-color: color-mix(in srgb, var(--vscode-focusBorder, #0078d4) 25%, transparent);
  box-shadow: 2px 0 0 0 var(--vscode-focusBorder, #0078d4), -2px 0 0 0 var(--vscode-focusBorder, #0078d4);
}
#compose p.reveal-line, #compose div.reveal-line {
  outline: 2px solid var(--vscode-focusBorder, #0078d4);
  outline-offset: 1px;
  border-radius: 2px;
}

/* ── 本文の面 ─────────────────────────── */
/* 口述モード（設計書6.83）。**入っているあいだだけ「整える」「やめる」を出す**
   ——押す前から並べても、何を整えるのかがまだ決まっていない */
.dictate-on { display: none; }
body.dictating .dictate-on { display: inline-block; }
body.dictating #dictate { display: none; }
#surface {
  flex: 1 1 auto;
  position: relative;
  overflow: hidden;
}
#write, #marks, #compose, #aloudmarks {
  position: absolute;
  inset: 0;
  padding: 24px 28px;
  overflow: auto;
  line-height: var(--novelai-line, ${DEFAULT_LINE_HEIGHT});
  font-size: var(--novelai-size, 16px);
  /* **既定は投稿サイトに寄せたゴシック・行間1.8**（作者の決定 2026-11-18。設計書6.25.3）。
     VS Code の編集用フォント（等幅の欧文書体）は縦書きの日本語を想定していないので、
     既定にしない。設定 novelai.manuscriptEditor.fontFamily で変えられ、選んだ人の
     行間は今までの 1.9（--novelai-line） */
  font-family: var(--novelai-font, ${DEFAULT_MANUSCRIPT_FONT});
}
/* **打つ面に重ねる用語の色**（設計書6.25.6）。
   打つ面と同じ字送りで同じ本文を置き、用語のところだけ色を付ける。
   用語以外の文字は透明のまま——見えている字は textarea のものである。

   ## なぜ「上」に重ねるのか（作者の依頼、2026-08-28）
   マーカー（背景の塗り）ではなく**文字色**にしてほしい、という指示による。
   背景なら裏に敷けば足りたが、色は文字そのものに乗せないと出ない。
   同じ字形が同じ位置に重なるので、色の付いた字が黒字の上へぴったり載り、
   「その語だけ色が変わった」ように見える。

   ## なぜ textarea 側の字を透明にしないのか
   **変換中（IME）の文字は textarea にしか無い。** 打っている最中の文字は
   まだ本文へ入っておらず、こちらの目印にも現れない。textarea を透明に
   すると、**打っている字が見えなくなる。** */
#marks {
  color: transparent;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  tab-size: 4;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  /* 打つ面より上へ。DOMの並びでは textarea が後ろにいるので、明示する */
  z-index: 2;
}
${findingLineLayerCss()}
/* 打っている間は隠す。**位置のずれた目印を出さない**——
   本文が変わってから新しい目印が届くまでの間、古い位置のまま残るため */
#marks.stale { visibility: hidden; }

/* **いま読み上げている文**（打つ面。設計書6.42。レビュー指摘、2026-08-29）。

   ## textarea の選択で追わない
   はじめの実装は setSelectionRange で文を選んでいた。**選択は「次に打った
   字が置き換える範囲」**なので、読み上げ中にうっかり空白を打つと、
   **一文がまるごと空白1字に置き換わる**（原稿が壊れる）。
   さらに selectionchange が飛んでカーソルの記憶（lastCaret）が読み上げ
   位置へ動き、あとの「ここにメモを追加」が作者の居た場所に刺さらない。

   そこで、用語の重ね敷き（#marks）と同じ手で**背景だけを塗る層**を1枚
   足した。**選択にもカーソルにも触らない。**

   ## 打つ面の「下」に敷く
   #marks（用語の色）は上に重ねるが、こちらは背景を塗るので上に置くと
   textarea の字を覆う。DOMの並びで #write より前に置き、z-index も
   与えない（＝下に敷かれる）。textarea の背景は透明なので、塗りが透ける。

   ## 色は組んで書く面と同じ
   面が変わったら色も変わる、では追いにくい（下の .mark-reading） */
#aloudmarks {
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  /* 字は出さない（見えている字は textarea のもの）。塗りの位置だけを持つ */
  color: transparent;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  tab-size: 4;
  display: none;
}
body.aloud #aloudmarks { display: block; }
/* 色は組んで書く面（::highlight(novelai-reading)）と同じ薄い水色にする。
   面が変わったら色も変わる、では追いにくい */
#aloudmarks .mark-reading {
  background-color: rgba(64, 160, 255, 0.28);
  border-radius: 2px;
}
/* **色は組んで書く面と同じ変数から取る**（画面ごとに違う色にしない）。
   角丸は塗りのためのものだったので、色にした今は要らない */
.mark-character { color: var(--novelai-character); }
.mark-location { color: var(--novelai-location); }
.mark-ability { color: var(--novelai-ability); }
.mark-organization { color: var(--novelai-organization); }
.mark-world { color: var(--novelai-world, var(--novelai-character)); }
/* 用語が1件も無い作品では、重ねた字を出さない（透明のまま） */
body.plain .mark { color: transparent; }
/* **シーンメモの蛍光ペン**（設計書6.40.3。作者の指示、2026-08-29
   「シーンメモした場所は、蛍光黄色でマーカーしてください」）。

   打つ面（textarea）の**上**に重なる層なので、**半透明の背景だけ**を置く。
   不透明に塗ると、下で打っている字が隠れる。字には触らない（透明のまま）
   ので、変換中の文字もそのまま見える。

   色は core/sceneMemo.ts の1か所（MEMO_MARKER_COLOR）から
   CSS変数で届く。明暗の切り替えは拡張機能側がテーマを見て選ぶ */
#marks .memo-line {
  background: var(--novelai-memo-marker, rgba(255, 235, 59, 0.45));
  border-radius: 2px;
}
/* 用語が無い作品でも、メモの色は消さない（body.plain は用語の話） */
body.plain #marks .memo-line .mark { color: transparent; }
#write {
  border: none;
  resize: none;
  width: 100%;
  height: 100%;
  color: var(--vscode-editor-foreground);
  background: transparent;
  outline: none;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  tab-size: 4;
}
/* 縦書き。**行の高さを「幅」として持つ**ので、指定はそのまま効く。
   **#marks（打つ面に重ねる用語の色）も必ず同じ向きにする。** 0.22.24まで
   ここから漏れており、縦書きのとき重ねる面だけ横書きで組まれて、色が
   本文と無関係な場所（空白）に浮いていた（実機の報告、2026-08-27） */
body.vertical #write, body.vertical #marks,
body.vertical #compose, body.vertical #aloudmarks {
  writing-mode: vertical-rl;
  /* **upright にしない。** 全部を立てると、英数字が1文字ずつ縦に
     積まれる（2026 が4行になる）。既定の mixed は日本語の組版と
     同じ扱いで、英数字のまとまりを横に寝かせる */
  text-orientation: mixed;
  /*
    **傍線は行の右へ。**（作者の指示、2026-08-24。同じ依頼が2026-08-28にも）

    ただし**変換中の線には効かなかった**（実機で確認、設計書6.25.2）。
    あの線を引いているのは日本語入力の層で、本文の下線とは別の道を通る。
    ここに残してあるのは、本文へ下線を引く日が来たときのためである。

    **この指定は打つ面（#write）と組んで書く面（#compose）の両方に
    かかっている**（下のセレクタに両方が並んでいる）。0.19.3 で確かめたのは
    textarea の側だけなので、contenteditable の側（#compose）で効くかは
    実機で見るまで分からない——描いているのが同じ層なら、やはり効かない。

    縦書きの日本語では、傍線（下線）は行の右側に引く。変換中に日本語入力が
    引く線もこれに従う。既定（auto）では左に出ることがあり、**打っている
    文字の左に線が付くと、隣の行に付いているように見える。**

    横書きのときは、この指定は無視される（左右の別が無いため）ので、
    縦書きの指定の中だけに置けばよい。
  */
  text-underline-position: right;
  /* 縦書きでは上下の余白が「行頭・行末」になる */
  padding: 28px 24px;
}
/* 縦書きのときだけ、行の長さを紙のように区切る */
body.vertical.paged #surface { padding: 0; }

/* ── 組んで書く（既定の面。設計書6.34） ─────────────
   **この面だけを出す。** 打ちながらルビ・傍点が組まれて見える代わりに、
   contenteditable の地雷（変換中のDOM書き換え・カーソルの崩壊）を踏む
   可能性があるので、**いつでも「書く」面（打つ面）へ戻れる**ことを優先する。
   面はこの2つだけ（読む面は 0.24.14 で外した）。「（実験）」の呼び名は
   2026-10-24 夜の作者の裁定で外した */
#compose {
  display: none;
  outline: none;
  /* **空白を潰さない。** 原稿の字下げ（全角空白）や連続した空白がそのまま
     見えることに加え、pre-wrap では**打った空白がそのまま空白で入る**——
     潰れる指定だと、ブラウザが代わりに &nbsp;（U+00A0）を差し込む */
  white-space: pre-wrap;
  overflow-wrap: break-word;
  tab-size: 4;
  color: var(--vscode-editor-foreground);
}
/* **行末の約物を詰めて押し込まない**（作者の実機報告 2026-10-27、裁定 2026-10-28）。

   既定（normal）は、行末の「」」を半角に詰めれば収まるとき詰めて収める。
   **Chromium 150（VS Code 1.141〜1.143 の Electron）は、詰めても収まらないと
   直前のテキストノードの境目まで戻って折り返す。** 組んで書く面は1〜2桁の
   半角数字を縦中横の印（span.tcy）で包むので、その直後に境目ができ、
   「……しています。30｜人全員が……か？」」と、行の右を15字ほど空けて折れた
   （縦書きでも同じ。禁則そのものは正しく働いている。Chromium 153 以降では起きない）。
   詰めるのをやめれば、ふつうの禁則で「思います｜か？」」と折り返す。
   約物の対（。」・、「）の幅は normal と変わらない（游明朝・游ゴシック・ＭＳ 明朝で確かめた）。

   **打つ面と重ねる2枚の層も揃える。** textarea と重ね層で詰め方が違うと、
   行末で折り返しがずれ、用語の色が別の字に乗る */
#write, #marks, #aloudmarks, #compose { text-spacing-trim: space-all; }
body.compose #compose { display: block; }
/* 打つ面（と重ねる2枚の層）は、この面が出ている間は隠す（描かせない）。
   組んで書く面の読み上げは Highlight API で塗るので、層は要らない */
body.compose #write, body.compose #marks,
body.compose #aloudmarks { display: none; }
/* ── 右傍線の入力欄（設定「変換中の線」が右のとき・縦書きだけ。設計書6.25.2。テスト中） ──
   字と変換中の線をこの画面が描く（EditContext）。線の向きは text-underline-position で決まる
   ——打つ面では日本語入力の層が線を引くので効かなかった指定が、ここでは効く。
   出ている間は、打つ面・組んで書く面・重ねる2枚の層を描かせない。打つ面の値は裏で揃えておく
   （字数・控え・未送信の見回りがその値を読む） */
#rline {
  display: none;
  position: absolute;
  inset: 0;
  padding: 24px 28px;
  overflow: auto;
  line-height: var(--novelai-line, ${DEFAULT_LINE_HEIGHT});
  font-size: var(--novelai-size, 16px);
  font-family: var(--novelai-font, ${DEFAULT_MANUSCRIPT_FONT});
  white-space: pre-wrap;
  overflow-wrap: break-word;
  tab-size: 4;
  text-spacing-trim: space-all;
  color: var(--vscode-editor-foreground);
  outline: none;
  cursor: text;
  /* ブラウザのカーソルは文の頭に残るので隠す（カーソルは .rl-caret で描く） */
  caret-color: transparent;
}
body.rline #rline { display: block; }
body.rline #write, body.rline #marks,
body.rline #aloudmarks, body.rline #compose { display: none; }
body.vertical #rline {
  writing-mode: vertical-rl;
  text-orientation: mixed;
  padding: 28px 24px;
}
#rline .rl-comp {
  text-decoration-line: underline;
  text-decoration-color: currentColor;
  text-decoration-thickness: 1px;
  /* 線と字の間。4px では字から離れすぎて見えた（作者の選択 2026-12-06。メイリオ16pxで約3px空く） */
  text-underline-offset: 2px;
  text-underline-position: right;
}
#rline .rl-comp.rl-thick { text-decoration-thickness: 3px; }
#rline .rl-comp.rl-dotted { text-decoration-style: dotted; }
#rline .rl-comp.rl-dashed { text-decoration-style: dashed; }
#rline .rl-comp.rl-wavy { text-decoration-style: wavy; }
/* カーソル：縦書きは、見えない字を1つ入れた箱の上の線（線が列の真ん中に来る。モバイル版と同じ） */
#rline .rl-caret {
  display: inline;
  border-top: 2px solid var(--vscode-editorCursor-foreground, currentColor);
  /* 線の太さのぶんを戻す。残すと、カーソルのある列だけ字が2pxずれ、いっぱいの列では末の字が次の列へ落ちる */
  margin-bottom: -2px;
  animation: rl-blink 1s steps(1) infinite;
}
/* カーソルの印と次の字の入れ物。間で折り返させない（rlRenderHtml の但し書き） */
#rline .rl-stick { white-space: pre; }
#rline .rl-caret[data-box] { display: inline-block; }
#rline:not(:focus) .rl-caret { visibility: hidden; }
/* 選んだ範囲。字の箱に色を敷く。選んでいる間、カーソルは出さない（ほかの面と同じ） */
#rline .rl-sel { background-color: var(--vscode-editor-selectionBackground, rgba(38, 121, 217, 0.4)); }
#rline.rl-ranged .rl-caret { visibility: hidden; }
/* ブラウザの選択は、この欄の選択（EditContext）と関わりが無い。押して引いたときに二重に見せない */
#rline::selection, #rline *::selection { background-color: transparent; }
@keyframes rl-blink { 50% { opacity: 0; } }
/* 行の段落。**打っている間に増える入れ物にも効かせる**——改行で作られる
   入れ物は環境によって p と div のどちらにもなりうる（直列化の側は
   どちらも行の切れ目として読む） */
#compose p, #compose div {
  margin: 0;
  min-height: 1.9em;
}
body.vertical #compose p, body.vertical #compose div {
  min-width: 1.9em;
  min-height: 0;
}
/* **シーンメモの行（付箋）**（設計書6.40.3）。

   ## かたまりにしない
   contenteditable="false" を付けないのは、**中身を普通に打てる**ことが
   要るからである。行頭の印を消せばただの本文へ戻り、本文へ印を足せば
   付箋になる。往復（記法↔DOM）にも一切関わらない——見た目だけを変える。

   ## 背景は蛍光黄色ひとつ（作者の指示、2026-08-29）
   タグごとに背景を変えない。作者が求めているのは「メモの場所が
   一目で分かる」ことなので、**種類は行頭の小さな丸**で示す。
   丸は ::before（DOMに出ない）で描く——本文のノードを増やすと
   直列化が1文字ずれる */
#compose p.memo, #compose div.memo {
  position: relative;
  background: var(--novelai-memo-marker, rgba(255, 235, 59, 0.45));
  border-radius: 2px;
  /* 付箋は本文より小さく。読み流すときに邪魔をしない */
  font-size: 0.88em;
}
#compose .memo::before {
  content: "";
  position: absolute;
  /* 横書きでは行の左、縦書きでは行の上に置く（下の vertical で差し替える） */
  left: -0.75em;
  top: 0.65em;
  width: 0.42em;
  height: 0.42em;
  border-radius: 50%;
  background: var(--novelai-memo-other, #6b6b6b);
}
body.vertical #compose .memo::before {
  left: auto;
  top: -0.75em;
  right: 0.65em;
}
/* 種類の色。**色の値は core/sceneMemo.ts から変数で届く**（写しを置かない） */
#compose .memo-todo::before { background: var(--novelai-memo-todo, #c01c28); }
#compose .memo-check::before { background: var(--novelai-memo-check, #9a6700); }
#compose .memo-foreshadow::before {
  background: var(--novelai-memo-foreshadow, #1a5fb4);
}
#compose .memo-idea::before { background: var(--novelai-memo-idea, #1c7c3c); }${scriptCss}${surfaceCss}${noteCss}
/* **かたまり（ルビ・傍点）は編集不可**（設計書6.34.2）。中の文字を直接
   直せないので、消すときは1単位で消える。選んだときに1文字のように
   振る舞わせるため、余計な余白は付けない */
#compose ruby[data-src], #compose .emphasis[data-src] {
  /* 選択の見た目を、ふつうの文字と揃える */
  border-radius: 2px;
}
/* **三点リーダを行の中央に寄せる**（作者の依頼、2026-08-28）。
   横書き：欧文フォントに落ちると「…」が下に沈むので、中央を明示する。
   縦書き：横書きの向きに固定してから90度回す。フォントが縦用の字形
   （縦3点）を持つかに依存せず、同じ見た目になる。
   書く面（textarea）は文字単位の調整ができないため、フォントの形のまま。

   **この形は、かつて読む面（#read .ellipsis）で作者が確かめたもの**である
   （0.24.1）。読む面そのものは0.25.2で消したが、確かめた値はここに残る
   ——組み立て側も素の span にしてある。0.24.12 は編集不可のかたまりに
   しており、CSSは同じなのに縦書きで「……」の間に隙間が出た（実機報告、
   2026-08-28） */
#compose .ellipsis {
  vertical-align: middle;
  /* **三点リーダが欧文へ落ちるのを防ぐ**（実機の報告、2026-08-29）。
     選んだ書体が「…」を持たないと欧文へ落ち、欧文の三点リーダは下寄りの
     字形なので、中央指定をしても沈んで見える。

     **作者の書体を先頭に置く**（実機の報告、2026-09-15。0.64.4で直した）。
     以前は和文明朝を名指しで固定していたが、**作者が別の明朝
     （BIZ UDMincho）を選ぶと、そこだけ游明朝になって字面が変わる**——
     作者には「最終行に打ち足した文字だけ書体が違う」と見えた。
     書体の引き当ては、持っていない字だけ次へ落ちる仕組みなので、
     **作者の書体が「…」を持っていればそれで描かれ、持っていなければ
     和文明朝へ落ちる。** 名指しの固定より、この順のほうが両方を満たす

     **先頭は印だけの書体（--novelai-mark-font）にする**（実機の報告、
     2026-09-21。0.74.12で直した）。字を持ってはいるのに形が合わない書体
     （游明朝・ＭＳ 明朝・游ゴシック・VS Codeの等幅）があり、CSSの引き当ては
     そこで後ろへ落ちてくれない。**どの書体を印に使うかは拡張機能側が決め**
     （core/markFont.ts）、困らない書体のときは作者の書体そのものが入る */
  font-family: var(--novelai-mark-font, var(--novelai-font, "Meiryo", "Hiragino Kaku Gothic ProN")),
    var(--novelai-font, "Meiryo", "Hiragino Kaku Gothic ProN"), "Yu Mincho", "YuMincho",
    "Hiragino Mincho ProN", "MS Mincho", serif;
}
/* **箱を1em角の正方形に固定する**（実機の報告、2026-08-28）。
   寸法を決めないと箱の高さが行の高さ（約1.5文字分）になり、連続した
   「……」の間に隙間があく。また縦横比が崩れるため、フォントサイズを
   変えると回転の中心が柱からずれる。1em角なら送りは1文字分で、
   中心はフォントサイズに追従する */
body.vertical #compose .ellipsis {
  writing-mode: horizontal-tb;
  display: inline-block;
  width: 1em;
  height: 1em;
  line-height: 1em;
  text-align: center;
  transform: rotate(90deg);
  transform-origin: center;
  vertical-align: baseline;
}
/* **ダッシュが欧文へ落ちるのを防ぐ**（作者の実機報告、2026-08-29
   「主従の悪だくみが始まった――」の2本のあいだに隙間が見える）。
   選んだ書体が「―」を持たないと欧文へ落ち、欧文のダッシュは字送りより
   線が短いので、隣り合わせても**線がつながらず隙間になる**。
   和文書体のダッシュは字送りいっぱいに引かれるので、並べると1本に見える。

   **作者の書体を先頭に置く**（実機の報告、2026-09-15。0.64.4で直した。
   三点リーダと同じ理由——名指しで固定すると、別の明朝を選んだ作者の
   本文の中で**そこだけ書体が変わる**）。

   **縦書きの回転も1em角の固定も付けない**（三点リーダとはここが違う）。
   和文書体はダッシュの縦用の字形を持っているので、縦書きでは何もしなくても
   正しく立つ。回すと、かえって字が切れる。

   **先頭は印だけの書体（--novelai-mark-font）にする**（作者の実機報告、
   2026-09-21。0.74.12で直した）。書体を替えて「――」を見たところ、
   **游明朝・ＭＳ 明朝・游ゴシックだけ隙間が出た**——この3つは縦用の
   ダッシュが字送りより短い。字は持っているので、ここを作者の書体のままに
   していると後ろへ落ちない。倒し先は core/markFont.ts が決める。

   **字送りを広げない**（作者の実機報告、2026-09-22「――――」が真ん中で
   切れる）。続くダッシュは**1つの span にまとめて**あるので、ここで
   letter-spacing が効くと span の中で隙間が開く。テーマや上位の指定が
   値を持ち込んでも、印の中だけは 0 に留める。

   **2本以上続くときだけ、字の間を少し詰めて線を重ねる**（作者の答え、
   2026-12-06「字の間を詰めて直す」）。Mac の標準の書体（ヒラギノ角ゴ ProN・
   Hiragino Sans・ヒラギノ明朝 ProN・Osaka・ヒラギノ丸ゴ ProN）は、横でも縦でも
   「――」の字の境目に字送りの約6〜13%の切れ目が出る（Mac の写真。30画素の
   線に2〜4画素）。

   3つを組み合わせる（本数 n・詰める量 t。t は単位の無い数で、em に掛けて使う）：
   - 字の間を詰める：letter-spacing を -t em（最後の字の後ろにも付く）
   - 場所（後ろの字の位置）を戻す：末尾の余白を n×t em。印の幅は n em のまま
   - 線の長さを戻す：印を inline-block にして、字の進む向きにだけ
     n ÷ (n − (n−1)×t) 倍に伸ばす。詰めたあとの線は、最初の字の頭から最後の字の
     終わりまで n − (n−1)×t 字ぶんなので、伸ばすとちょうど n 字ぶんになる。
     伸ばすのは字の進む向きだけなので線の太さは変わらない。transform は場所を
     動かさないので、後ろの字の位置は余白で保たれる
   伸ばしをかけないと、線が (n−1)×t 字ぶん短くなり、線のあとに空きが出る
   （4本・0.14 で 0.42 字。もとから繋がるメイリオでも見えた）。

   t は 0.14：いちばん広い切れ目（約13%）を埋めて少し重なる量。伸ばすと
   重なりも同じ倍率で伸びるので、埋まったまま残る。

   本数は組む側（composeDashFit）が印へ --novelai-dash-count として入れ、
   目印に data-joined を付ける。1本には付けない（境目が無い）。
   **style 属性は使わない**（この画面の CSP は style 属性を許さない。
   CSSOM の setProperty は通る）。

   **inline-block の印は途中で折り返さない。** 行末に長い続きが来ると、
   印ごと次の行へ送られる。

   **右傍線の入力欄（#rline）は、三点リーダもダッシュも書体だけを替える**（rl-mark）。
   1字ずつの箱で場所を読む欄なので、箱を回す・まとめて伸ばす組みは持ち込まない（箱にすると
   行頭に「…」が来るようになり、付箋の黄色と変換中の線がその字だけ細く・横向きになる）。
   印の書体は縦用の字形を持つので、縦書きのこの欄では書体だけで行の中央に立つ。1字ずつの箱では切れる書体のときは、「―」だけ別の書体にする（.rl-bar）。
   Mac の標準の書体に残る切れ目（上の「詰める」）は、この欄ではそのまま */
/* 1字ずつの箱では切れる書体のときだけ、和文の「―」を繋がる書体にする（core/markFont.ts の rlineBarFontFor）。
   変数が無ければ、下の .rl-mark と同じ書体になる */
#rline .rl-mark.rl-bar {
  font-family: var(--novelai-rline-bar-font, var(--novelai-mark-font, var(--novelai-font, "Meiryo"))),
    var(--novelai-mark-font, var(--novelai-font, "Meiryo", "Hiragino Kaku Gothic ProN")),
    "Yu Mincho", "YuMincho", "Hiragino Mincho ProN", "MS Mincho", serif;
}
#rline .rl-mark,
#compose .dash {
  font-family: var(--novelai-mark-font, var(--novelai-font, "Meiryo", "Hiragino Kaku Gothic ProN")),
    var(--novelai-font, "Meiryo", "Hiragino Kaku Gothic ProN"), "Yu Mincho", "YuMincho",
    "Hiragino Mincho ProN", "MS Mincho", serif;
  letter-spacing: 0;
  --novelai-dash-tighten: 0.14;
}
#compose .dash[data-joined] {
  display: inline-block;
  letter-spacing: calc(-1em * var(--novelai-dash-tighten));
  padding-inline-end: calc(1em * var(--novelai-dash-count) * var(--novelai-dash-tighten));
  transform: scaleX(calc(var(--novelai-dash-count) /
    (var(--novelai-dash-count) - (var(--novelai-dash-count) - 1) * var(--novelai-dash-tighten))));
  transform-origin: left center;
}
/* 縦書きは字が上から下へ進むので、伸ばすのは縦（scaleY）、起点は上。
   回転は付けない（和文書体の縦用の字形がそのまま立つ。上の但し書き） */
body.vertical #compose .dash[data-joined] {
  transform: scaleY(calc(var(--novelai-dash-count) /
    (var(--novelai-dash-count) - (var(--novelai-dash-count) - 1) * var(--novelai-dash-tighten))));
  transform-origin: center top;
}
/* **半角数字の縦中横**（作者の依頼、2026-09-12
   「半角数字1、2文字は縦書き時縦中横にしてほしい。3文字以降は現行通り」）。

   縦書きは text-orientation: mixed で組んでいるので、半角のまとまりは
   横に寝る。1〜2文字の数字は、寝かせずに1文字ぶんの幅へ立てる。
   どこを立てるかは core/tateChuYoko.ts が決める（3文字以上と型番は外れる）。

   **横書きには何も当たらない。** 印の span は横書きのときにも付くが、
   text-combine-upright は縦組みでしか効かないので見た目は変わらない
   （面の向きを切り替えるたびに組み直さなくてよい）。 */
body.vertical .tcy { text-combine-upright: all; }
/* 圏点は読み物と同じ出し方（em.emph と同じ指定を分け合う） */
#compose .emphasis, #rline .rl-em {
  font-style: normal;
  text-emphasis: filled dot;
  -webkit-text-emphasis: filled dot;
  text-emphasis-position: over right;
  -webkit-text-emphasis-position: over right;
}
/* **用語の色付けは CSS Custom Highlight API で行う**（設計書6.34.3）。
   重ね敷き（#marks）も印の要素も使わないので、色を付けてもDOMは変わらず、
   カーソルも取り消し履歴も動かない。使えない環境では色が出ないだけ */
::highlight(novelai-term-character) { color: var(--novelai-character); }
::highlight(novelai-term-location) { color: var(--novelai-location); }
::highlight(novelai-term-ability) { color: var(--novelai-ability); }
::highlight(novelai-term-organization) { color: var(--novelai-organization); }
/* **いま読み上げている文**（設計書6.42）。同じ仕掛け（CSS Custom Highlight
   API）で置くので、DOMは変わらず、カーソルも取り消し履歴も動かない。

   **用語は文字色、シーンメモは蛍光黄色**なので、こちらは薄い水色の背景に
   する（3つが同時に載っても、どれがどれか分かる）。半透明にしてあるのは、
   明るいテーマでも暗いテーマでも下地を透かして字が読めるようにするため
   ——不透明に塗ると、暗いテーマで字が沈む */
::highlight(novelai-reading) {
  background-color: rgba(64, 160, 255, 0.28);
}
/* **変換中（IME）の字には色を置かない**（作者の依頼、2026-09-24。設計書6.34.5）。
   0.74.10〜0.83.4 は、縦書きで変換中に出る線（日本語入力の層が描くので消せない）の
   代わりに、変換中の範囲へ薄い黄の下地を置いていた。ノートPCの実機で下地が
   字とずれ（変換中の後ろの字に届かない）、作者から「入力の反応がわずかに
   悪い気がするので、色替えはいらない」と言われて取り除いた。
   **変換中に走る処理を増やさないこと**が、この面の決まりである */

/* ── SNS記事のnote風（設計書6.69） ─────────────────
   **ここから下は、すべて body.note / body.notepv の中に閉じ込める。**
   小説の原稿の見え方を1pxも変えないための決まりで、
   test/unit/views/manuscriptEditorNote.test.ts が規則の見出しを見張っている。

   ## 編集面は、テーマに馴染ませたまま「組み方」だけをnoteに寄せる
   紙面を白く塗らないのは、**重ね敷きの色が全部テーマ由来**だからである
   （用語の文字色・シーンメモの蛍光ペン・読み上げの塗りは、
   features/manuscriptEditor.ts の colorsFor() が明暗を見て選んでいる）。
   暗いテーマのまま紙面だけ白くすると、暗い地に合わせて選ばれた
   明るい文字色が白地に載って読めなくなる。それに、ここは作者が一日じゅう
   打つ面である。**noteの読み味のうち、字の並び方（幅・行間・書体）だけを
   借りる。** 白い紙面が要る場面は、下のプレビュー面が受け持つ。

   ## 縦書きには当てない
   noteは横書きの読み物で、縦書きに620pxの段を作っても行が短くなるだけ */
body.note:not(.vertical) #write,
body.note:not(.vertical) #marks,
body.note:not(.vertical) #compose,
body.note:not(.vertical) #aloudmarks {
  /* **4枚まとめて同じ padding にする。** 1枚でも折り返し幅が違うと、
     重ねた色が本文と無関係な場所へ浮く（0.22.24で直した不具合の再発） */
  padding-left: max(28px, calc((100% - 620px) / 2));
  padding-right: max(28px, calc((100% - 620px) / 2));
  line-height: 1.8;
  /* noteの本文はゴシック。作者が書体を選んでいれば、そちらを立てる */
  font-family: var(--novelai-font, "Hiragino Kaku Gothic ProN", "Yu Gothic",
    "YuGothic", "Meiryo", sans-serif);
}

/* ── note風プレビュー（「貼ったときの見た目」） ─────────
   **ここは書く面ではなく、確かめる面である。** だから紙面はテーマに
   合わせず、noteの読み味（明るい地に濃い字）で固定する。重ね敷きの層は
   載らないので、色が読めなくなる心配もない */
#notepv {
  position: absolute;
  inset: 0;
  display: none;
  overflow: auto;
  padding: 32px 28px 64px;
  background: #ffffff;
  color: #333333;
  font-family: "Hiragino Kaku Gothic ProN", "Yu Gothic", "YuGothic",
    "Meiryo", sans-serif;
  /* 字の大きさだけは道具箱の ＋／ー に従う（押して何も起きないと壊れて見える） */
  font-size: var(--novelai-size, 16px);
  line-height: 2;
}
body.notepv #notepv { display: block; }
/* **ほかの面は描かせない。** 二重に見えるうえ、重ね敷きは位置を測り続ける */
body.notepv #write, body.notepv #marks,
body.notepv #compose, body.notepv #aloudmarks { display: none; }
#notepv .note-page {
  max-width: 620px;
  margin: 0 auto;
  /* 注意の印を左のガターへ置くための基準 */
  position: relative;
}
#notepv p, #notepv h1, #notepv h2, #notepv h3,
#notepv ul, #notepv ol, #notepv blockquote {
  position: relative;
  margin: 0 0 2em;
}
/* 空行は、そのまま間隔として残す（noteは空行が1つの塊になる） */
#notepv .note-empty { margin: 0 0 2em; min-height: 2em; }
/* noteの見出しは2段しかない（大見出し＝## ・小見出し＝### ）。
   貼るときも同じ段へ丸めるので（core/noteMarkdown.ts）、大きさも2つで足りる
   ——3段目を残しておくと、いつか誰かが3段に見えるプレビューを作る */
#notepv .note-h1 { font-size: 1.6em; line-height: 1.5; font-weight: 700; margin: 1.7em 0 0.5em; }
#notepv .note-h2 { font-size: 1.12em; line-height: 1.5; font-weight: 700; margin: 1.95em 0 1em; }
/* コード・画像の印・埋め込みの枠（設計書6.84）。620pxの幅に収める */
/* 引用とコードの空き・色・字の大きさは、2026-12-30 に作者が撮った本物の note の画面から
   測った比（本文18pxのとき、引用16px・コード12px・内側の空き36px）。
   pre と code の両方に当てる——VS Code の既定の見た目が code に赤い字と大きさを付けるため */
#notepv .note-code {
  white-space: pre-wrap; overflow-wrap: anywhere;
  background: #f5f8fa; padding: 2em; margin: 2em 0; line-height: 1;
}
#notepv .note-code code {
  display: block; padding: 0; background: none; color: inherit;
  font-family: Consolas, "Courier New", monospace; font-size: 0.67em; line-height: 1.5;
}
#notepv .note-image {
  border: 1px dashed #b0b0b0; padding: 1em; margin: 1em 0; text-align: center; color: #666;
}
#notepv .note-embed {
  border: 1px solid #d0d0d0; border-radius: 6px; padding: 0.8em 1em; margin: 1em 0;
  background: #fafafa; overflow-wrap: anywhere;
}
#notepv .note-embed-label { display: block; font-size: 0.8em; color: #888; margin-top: 0.3em; }
#notepv .note-link { color: inherit; text-decoration: underline; cursor: default; }
#notepv .note-quote {
  font-size: 0.89em; line-height: 2.25;
  /* 左の線は VS Code の既定の見た目にもあるので、消す */
  border: none; background: #f5f8fa; color: inherit; padding: 1.5em 2.25em;
}
/* 引用の出典（引用の最後の行「出典：…」）。note と同じく枠の右下へ小さく */
#notepv .note-quote-figure { margin: 0 0 2em; }
#notepv .note-quote-figure .note-quote { margin: 0; }
#notepv .note-quote-source {
  position: relative; margin-top: 0.4em; text-align: right; font-size: 0.78em; color: #787c7b;
}
#notepv .note-hr {
  border: none;
  border-top: 1px solid #dcdcdc;
  margin: 2em 0;
}
#notepv .note-list { padding-left: 1.5em; }
#notepv .note-item { margin: 0 0 0.5em; }
#notepv .note-item .note-list { margin: 0.5em 0 0; }
/* **リンクは下線だけ。** 押しても開かない（飛び先そのものを持たせていない） */
#notepv .note-link { text-decoration: underline; }
/* noteに無い記法の印（設計書6.69）。
   **うるさくしない。** 行の左のガターへ小さく置き、理由はホバーで出す
   ——書いている手を止めるほどの知らせではない */
#notepv .note-warn {
  position: absolute;
  left: -1.4em;
  color: #c07000;
  font-size: 0.8em;
  opacity: 0.75;
  cursor: help;
  user-select: none;
}
/* リストの項目と引用の中では、印がガターからはみ出さないよう内側に寄せる */
#notepv .note-item .note-warn { left: -1.2em; }
/* 引用の中の段落（段落が2つ以上のとき、最後のほかは p で包む）は、引用の字下げの分だけ外へ出す
   （引用の線に重ねない）。SNS記事の［貼り付け後］でも要るので、note の面の部品ではなくここに置く */
#notepv .note-quote p .note-warn { left: -2.6em; }

/* 道具箱のnote用のボタンは、SNS記事のときだけ出す
   （小説の道具箱にボタンを増やさない） */
.note-only { display: none; }
body.notelike button.note-only { display: inline-block; }
body.notelike .sep.note-only { display: block; }
/* 書く画面の切り替え。出すか・どちらへ替えるかは拡張機能が決めて送る（noteFace） */
#noteFaceSep[hidden], #noteFace[hidden] { display: none; }

/* ── ルビ ─────────────────────────── */
/* 組んで書く面は、本物の ruby 要素を組む（#compose ruby[data-src]） */
ruby > rt {
  font-size: 0.5em;
  opacity: 0.85;
  user-select: none;
}
/*
  **用語の印（.term）と圏点（em.emph）の指定は消した**（0.25.2）。
  この2つを出していたのは core/manuscriptRender.ts の renderManuscript で、
  行き先は「読む」面だった。面ごと消したので、当たる要素がもう作られない。
  いまの色分けは、打つ面が重ね敷き（.mark-*）、組んで書く面が
  CSS Custom Highlight API（::highlight）、右傍線の入力欄（#rline）が字の span の
  クラス（.mark-*。縦書きの1字を ::highlight で塗ると字の左側が欠けるため）である。
*/

/* ── ホバーのチップ（組んで書く面。作者の依頼、2026-08-28） ───── */
#tip {
  position: fixed;
  z-index: 15;
  max-width: 280px;
  padding: 6px 10px;
  border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border));
  background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
  color: var(--vscode-foreground);
  font-size: 12px;
  line-height: 1.5;
  /* 縦書きの面の上でも、チップは横書きで読む */
  writing-mode: horizontal-tb;
  display: none;
  /* チップ自身がマウスの当たりを奪うと、外れた瞬間に点滅する */
  pointer-events: none;
  white-space: pre-wrap;
}
#tip.open { display: block; }
#tip .tip-name { font-weight: bold; }
#tip .tip-kind { opacity: 0.7; margin-left: 6px; font-size: 11px; }

/* ── 右クリックの品書き ───────────────── */
#menu {
  position: fixed;
  z-index: 20;
  min-width: 190px;
  /* 幅は縁取りまで含めて数える。置く側（placeMenu）が最大幅を面の幅に合わせるので、
     縁取りの 1px ずつで面の外へ出ないようにする */
  box-sizing: border-box;
  padding: 4px 0;
  border: 1px solid var(--vscode-menu-border, var(--vscode-panel-border));
  border-radius: 4px;
  background: var(--vscode-menu-background, var(--vscode-editor-background));
  color: var(--vscode-menu-foreground, var(--vscode-foreground));
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  display: none;
}
#menu.open { display: block; }
#menu .item {
  padding: 5px 14px;
  font-size: 12px;
  cursor: pointer;
  /* 広い面では1行に収まる（箱は字の幅まで広がる）。面が品書きより狭いときだけ折り返し、
     字を切らずに読めて押せるままにする */
  white-space: normal;
  overflow-wrap: anywhere;
}
#menu .item:hover {
  background: var(--vscode-menu-selectionBackground);
  color: var(--vscode-menu-selectionForeground);
}
#menu .item.disabled { opacity: 0.45; cursor: default; }
#menu .item.disabled:hover { background: transparent; color: inherit; }
#menu .rule {
  height: 1px;
  margin: 4px 0;
  background: var(--vscode-menu-separatorBackground, var(--vscode-panel-border));
}
/* ── 字数の内訳（上の字数を押すと出る。設計書6.124.4） ───────────
   **本文に重ねて出す。** 場所を取ると本文の面の大きさが変わり、書いている行が動く。
   高さ0の入れ物（#overlayTop）を本文の面のすぐ上に置き、そこからぶら下げる——
   面（#surface）の子の並びは、重ねた色の層の位置の計算が見ているので足さない。

   色分けの凡例は**作者の指示で外した**（2026-08-28「文字の色分け説明は不要です」）。
   色の意味は設定資料パネルのタブが同じ色で示す（views/settingsPanelHtml.ts） */
#overlayTop {
  flex: 0 0 auto;
  position: relative;
  height: 0;
}
#countsPanel {
  display: none;
  position: absolute;
  top: 4px;
  right: 8px;
  z-index: 10;
  max-width: calc(100% - 16px);
  padding: 8px 12px;
  border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border));
  border-radius: 4px;
  background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
  color: var(--vscode-foreground);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  font-size: 12px;
  line-height: 1.7;
}
#countsPanel.open { display: block; }
#counts { font-variant-numeric: tabular-nums; }
/* 1つの数を1行に。狭い列でも数字の途中では切らない（keep-all は「5,563」と「字」を
   離さない。anywhere は、それでも収まらないときの最後の逃げ道——右で切れるよりは読める） */
#counts > span {
  display: block;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
/* 目標に届いた日の一言（設計書6.3.8）。**書いている最中の画面は動かさない**ので、
   上では今日の数を緑にするだけにし、文は内訳のいちばん上に出す。その日の間だけ出る */
#cheer { color: var(--vscode-testing-iconPassed, inherit); }
#cheer:empty { display: none; }

/* ── 本文の下の知らせ（設計書6.124.2・6.124.4） ──────────────
   **赤字の2つは場所を取り、#note の一言は本文に重ねる。** 赤字を重ねると縦書きの行の
   終わりが隠れ、一言に場所を取ると出入りのたびに縦書きの全部の行が組み直される。

   #notices が取る高さは台本（notices の区切り）が #alerts の高さに合わせて入れる。
   中身（#alerts）が入れ物の下の端に付いた重ね敷きなのは、**変換中に出入りしても
   本文の面の大きさを変えない**ため（変換が終わるまでは本文に重ねておく） */
#notices {
  flex: 0 0 auto;
  position: relative;
  height: 0;
}
#alerts {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 10;
  font-size: 12px;
  background: var(--vscode-editor-background);
}
#note {
  position: absolute;
  left: 10px;
  bottom: 8px;
  max-width: calc(100% - 20px);
  padding: 4px 10px;
  border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border));
  border-radius: 4px;
  background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
  color: var(--vscode-notificationsInfoIcon-foreground, inherit);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  /* 押すと消える（台本の notices の区切り） */
  cursor: pointer;
}
/* 字が無ければ出さない。出し入れをここ1か所で決めるので、言う側は字を入れるだけでよい */
#note:empty { display: none; }
/* ── 打った字が原稿ファイルに届いていないときの知らせ（設計書6.25.9） ──
   **普段は出ない。** 送った本文に「入った」という返事が来ないまま待ちが
   過ぎたとき（または入れられなかったと返ってきたとき）だけ出る。
   字が画面にだけ残っていることを、閉じる前に作者の目へ入れるためのもの
   なので、#note の控えめな色ではなく**赤字**で出す。

   色は VS Code のテーマの「エラーの字の色」から取る（明るいテーマでも
   暗いテーマでも読める色をテーマ側が選んでいる）。目立つ色の背景は塗らない */
/* 保存できなかった知らせ（#saveFail）も同じ出し方にする（作者の裁定、2026-10-01） */
#saveFail,
#unsent {
  display: none;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  padding: 4px 10px;
  border-top: 1px solid var(--vscode-panel-border);
  font-weight: 600;
  color: var(--vscode-errorForeground, #f14c4c);
}
#unsent.open, #saveFail.open { display: flex; }
/* 狭い列では、文を潰さずにボタンを次の行へ落とす */
#alerts .alert-text {
  flex: 1 1 14em;
  max-width: max-content;
}
/* 出ている間は、本文に重ねる #note（古い一言が残っていることがある）を隠す */
#unsent.open + #note { display: none; }
#saveFail.open ~ #note { display: none; }
#unsent button, #saveFail button {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: normal;
  padding: 0 6px;
}
#unsent button[hidden] { display: none; }
/* ── 前回、原稿に入らなかった字の案内（設計書6.25.9） ──
   **開いた直後にだけ出る**（打っている最中には出ないので、本文が押し
   下がっても書いている行は動かない）。黙って書き戻さず、作者に選ばせる。
   作者の目へ確実に入れたいので、本文の下ではなく上に置く */
#rescue {
  display: none;
  flex: 0 0 auto;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--vscode-errorForeground, #f14c4c);
  border-bottom: 1px solid var(--vscode-panel-border);
}
#rescue.open { display: flex; }
#rescue span { font-weight: 600; }
#rescue button {
  flex: 0 0 auto;
  font-size: 11px;
  padding: 0 6px;
}
/* ── 編集者が校閲中の話（設計書6.25.12。作者の裁定 2026-11-07） ──
   枠も色も変わらないと、作者には「書けた」ように見えた。書く面（縦書き・横書きとも）の
   枠を赤くし、本文の上に帯を出す。**枠は #surface の印で付ける**——#compose の中身は
   本文が届くたびに組み直されるので、面そのものに印を置くと消えることがある */
#reviewLock {
  display: none;
  flex: 0 0 auto;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--vscode-errorForeground, #f14c4c);
  border-bottom: 1px solid var(--vscode-errorForeground, #f14c4c);
}
#reviewLock.open { display: flex; }
#reviewLock span { font-weight: 600; }
#reviewLock button {
  flex: 0 0 auto;
  font-size: 11px;
  padding: 0 6px;
}
/* 打とうとしたら一度光らせる（打てないことに気づいてもらう） */
#reviewLock.flash { animation: novelai-review-flash 0.6s ease-out 1; }
@keyframes novelai-review-flash {
  0% { background: var(--vscode-inputValidation-errorBackground, rgba(241, 76, 76, 0.35)); }
  100% { background: transparent; }
}
#surface.review-locked #write,
#surface.review-locked #compose,
#surface.review-locked #rline {
  outline: 2px solid var(--vscode-errorForeground, #f14c4c);
  outline-offset: -2px;
}
</style>
</head>
<body class="vertical${surfaceBodyClass}${noteBodyClass}">
<div id="bar">
  <button id="trayInput" class="tray-toggle" data-tray="input" aria-expanded="false" aria-controls="rowInput">入力</button>
  <button id="trayOutput" class="tray-toggle" data-tray="output" aria-expanded="false" aria-controls="rowOutput">出力</button>
  <button id="trayAssist" class="tray-toggle" data-tray="assist" aria-expanded="false" aria-controls="rowAssist">補助</button>
  <button id="trayView" class="tray-toggle" data-tray="view" aria-expanded="false" aria-controls="rowView">表示</button>
  <div id="barRight">
    <button id="prev" title="前の話" aria-label="前の話">‹</button>
    <button id="latest" title="いちばん新しい話を開きます。白紙でなければ、次の話を作って開きます">最新話</button>
    <button id="next" title="次の話（最終話に本文があれば、次の話を作って開きます）" aria-label="次の話">›</button>
    <button id="countsButton" title="字数の内訳" aria-expanded="false" aria-controls="countsPanel"><span id="countsMain">字数</span><span id="countsToday"></span></button>
    <span id="saveBox"><span id="saveState"></span><button id="saveCheck" data-keys>保存</button></span>
  </div>
</div>${surfaceBarHtml}${noteBarHtml}

<div id="rowInput" class="tray" data-tray="input">
  <button id="importText">テキストファイルから</button>
  <button id="importBackup">バックアップから</button>
  <button id="importWord">Word から</button>
  <div class="sep"></div>
  <button id="dictate">口述</button>
  <button id="dictateClean" class="dictate-on">整える</button>
  <button id="dictateCancel" class="dictate-on">やめる</button>
</div>

<div id="rowOutput" class="tray" data-tray="output">
  <button id="posting" aria-haspopup="menu">投稿</button>
  <button id="aloudToggle">読み上げ</button>
  <button id="exportPagePdf"${pdfHidden}>PDF（この話）</button>
  <button id="exportVoice"${pdfHidden} title="本文は書き換えません">音声に書き出す</button>
</div>

<div id="rowAssist" class="tray" data-tray="assist">
  <button id="proof" aria-haspopup="menu">校正</button>
  <button id="episodePlot">単話プロット</button>
  <button id="extractEpisode">設定一括抽出</button>
  <div class="sep"></div>
  <button id="ruby" title="選んだ文字にルビを振ります">ルビ</button>
  <button id="emph">傍点</button>
</div>

<div id="rowView" class="tray" data-tray="view">
  <button id="dir" title="縦書きと横書きを切り替えます">横書きにする</button>
  <div class="sep"></div>
  <button id="font" title="本文の書体を選びます">書体</button>
  <button id="smaller" title="文字を小さく">ー</button>
  <button id="bigger" title="文字を大きく">＋</button>
  <div class="sep"></div>
  <button id="findingLines" class="on" aria-pressed="true" title="校正の指摘がある所に、種類ごとの色の波線を引きます（原稿には残りません）">校正の波線</button>
  <div class="sep note-only"></div>
  <button id="noteStyle" class="note-only">note風</button>
  <button id="notePv" class="note-only">貼り付け後</button>
  <div id="noteFaceSep" class="sep" hidden></div>
  <button id="noteFace" hidden>note の画面で書く</button>
</div>

<div id="aloud">
  <button id="aloudPlay">▶ 読む</button>
  <button id="aloudStop">■ 終える</button>
  <label class="pick">速さ
    <select id="aloudRate" title="読み上げの速さ。変えると次の文から効きます（設定には残しません）">
      <option value="0.5">0.5</option>
      <option value="0.7">0.7</option>
      <option value="0.85">0.85</option>
      <option value="1">1</option>
      <option value="1.15">1.15</option>
      <option value="1.3">1.3</option>
      <option value="1.5">1.5</option>
      <option value="2">2</option>
    </select>
  </label>
  <label class="pick">声
    <select id="aloudEngine" title="OSの声で読むか、手元の音声合成のエンジン（AivisSpeech か VOICEVOX）で人物ごとに声を変えて読むかを選びます">
      <option value="os">OSの声</option>
      <option value="aivisspeech">人物の声（AivisSpeech）【試作・テスト中】</option>
      <option value="voicevox">人物の声（VOICEVOX）【試作・テスト中】</option>
    </select>
  </label>
  <label class="pick os-only">
    <select id="aloudVoice" title="読み上げに使う声。この端末に入っている日本語の声だけが並びます"></select>
  </label>
  <button id="aloudVoiceAssign" class="engine-only">声の割り当て</button>
  <button id="aloudCastRun" class="engine-only" title="本文は書き換えません">台詞の話者と感情（AI）</button>
  <button id="aloudCastOpen" class="engine-only">台詞の一覧</button>
  <button id="aloudVoiceExport" class="engine-only" title="本文は書き換えません">音声に書き出す</button>
  <span id="aloudCast" class="engine-only"></span>
  <button id="aloudMark">⚑ 引っかかった</button>
  <button id="aloudDictRun" title="本文は書き換えません">読みを確かめる（AI）</button>
  <button id="aloudDictOpen">読みの一覧</button>
  <span id="aloudDict"></span>
  <span id="aloudNote"></span>
</div>

<div id="find" role="search">
  <input id="findInput" data-keys type="text" placeholder="本文を探す" title="探す語。Enter で次、Shift+Enter で前、Esc で閉じて見つけた所へ戻ります" />
  <button id="findPrev" data-keys title="前を探す（Shift+Enter）">↑ 前</button>
  <button id="findNext" title="次を探す（Enter）">↓ 次</button>
  <span id="findCount"></span>
  <button id="findClose" title="閉じて、見つけた所を選びます（Esc）">閉じる</button>
</div>

<div id="rescue" role="alert">
  <span id="rescueText"></span>
  <button id="rescueRestore" title="前回原稿に入らなかった本文を、いまの原稿へ戻します">戻す</button>
  <button id="rescueDiscard" title="一時保存した内容を破棄します。原稿はいまのままです">捨てる</button>
  <button id="rescueCopy" title="一時保存した本文をすべてクリップボードにコピーします">本文をコピー</button>
</div>

<div id="reviewLock" role="alert">
  <span id="reviewLockText"></span>
  <button id="reviewLockRevoke" title="編集者との連携を解除します。解除すると、校閲中の話も編集できるようになります（確認してから解除します）">連携を解除…</button>
</div>${surfaceCardsHtml}

<div id="overlayTop">
  <div id="countsPanel" role="region" aria-label="字数の内訳">
    <div id="cheer"></div>
    <div id="counts"></div>
  </div>
</div>

<div id="surface">
  <div id="aloudmarks" aria-hidden="true"></div>
  <div id="marks" aria-hidden="true"></div>
  <textarea id="write" spellcheck="false" wrap="soft"></textarea>
  <div id="compose" spellcheck="false"></div>
  <div id="rline" spellcheck="false" lang="ja" aria-label="原稿の本文"></div>
  <div id="notepv"></div>
  <svg id="prooflines" aria-hidden="true"></svg>
</div>

<div id="notices">
  <div id="alerts">
    <span id="saveFail" role="alert">
      <span id="saveFailText" data-keys class="alert-text"></span>
      <button id="saveFailCopy" title="この画面の本文をすべてクリップボードにコピーします。テキストエディットやメモ帳などに貼り付けて保存してください">本文をコピー</button>
    </span>
    <span id="unsent" role="alert">
      <span id="unsentText" data-keys class="alert-text">入力した文字が、まだ原稿ファイルに入っていません。このまま閉じると消えます。</span>
      <button id="unsentCopy" title="この画面の本文をすべてクリップボードにコピーします。テキストエディットやメモ帳などに貼り付けて保存してください">本文をコピー</button>
      <button id="unsentReopen" hidden disabled title="この原稿を原稿エディターで開き直します。先に「本文をコピー」でコピーし、別の場所に保存してください（開き直すと、この画面の文字は消えます）">開き直す</button>
    </span>
    <span id="note" data-keys role="status"></span>
  </div>
</div>

<div id="menu"></div>
<div id="tip"></div>

<script nonce="${nonce}">
${KEY_LABEL_SCRIPT}
// HTML に書いたキーの案内（data-keys の付いた所）を、Mac なら ⌘ の書き方へ（core/keyLabels.ts）
novelaiApplyKeyLabels(document);
(function () {
  const vscode = acquireVsCodeApi();
  const write = document.getElementById("write");
  /** 打つ面に重ねる用語の色（設計書6.25.6） */
  const marks = document.getElementById("marks");
  /**
   * 読み上げている文の塗り（設計書6.42）。
   *
   * **打つ面の「下」に敷く別の層。** 用語の色（#marks）と同じ字送りで
   * 同じ本文を置き、読んでいる文のところだけ背景を塗る。
   * 枠合わせと転がしは #marks と一緒に行う（下の alignMarksBox）。
   */
  const aloudMarks = document.getElementById("aloudmarks");
${FINDING_LINE_LAYER_SCRIPT}
  /** 用語の位置。右クリックで「どの用語の上か」を引くのに使う */
  let termSpans = [];
  /**
   * 届いた目印と、その元になった本文。**照合してから出す。**
   * 変換中は本文の適用が待たされるのに、目印だけ即座に出すと、
   * 古い本文向けの塗りが新しい本文の上に浮く（0.22.25で塞いだ競合）
   */
  let latestMarks = null;
  const menu = document.getElementById("menu");
  const note = document.getElementById("note");
  /** 打った字が原稿ファイルに届いていないときの知らせ（本文の下に赤字。設計書6.25.9） */
  const unsentBar = document.getElementById("unsent");
  const unsentText = document.getElementById("unsentText");
  const unsentCopyButton = document.getElementById("unsentCopy");
  const unsentReopenButton = document.getElementById("unsentReopen");
  /** 前回、原稿に入らなかった字の案内（本文の上。設計書6.25.9） */
  const rescueBar = document.getElementById("rescue");
  const rescueText = document.getElementById("rescueText");
  const rescueRestoreButton = document.getElementById("rescueRestore");
  const rescueDiscardButton = document.getElementById("rescueDiscard");
  const rescueCopyButton = document.getElementById("rescueCopy");
  /** 字数の内訳（作品／このファイル／この話で今日／表示倍率。上の字数を押すと出る） */
  const countsLabel = document.getElementById("counts");
  /** 目標に届いた日の一言（設計書6.3.8）。字数と一緒に届く */
  const cheerLabel = document.getElementById("cheer");
  const dirButton = document.getElementById("dir");
  /** 組んで書く（実験。設計書6.34） */
  const compose = document.getElementById("compose");
  /* ── SNS記事のnote風（設計書6.69） ── */
  const noteStyleButton = document.getElementById("noteStyle");
  const notePvButton = document.getElementById("notePv");
  /** 「noteに貼ったときの見た目」の面 */
  const notepv = document.getElementById("notepv");

  /* ── 窓の外へはみ出した分を、上の1行と本文の下の知らせだけ見える幅へ詰める（実機確認リスト 4544、
     作者の裁定 2026-10-09）。VS Code の編集の列には最小の幅（220px）があり、
     窓が狭いと右の列の端が窓の外へ出て、ボタンや知らせが右で切れていた。
     見える幅の測り方は提案パネルと共通（views/visibleWidthScript.ts）。
     打つ面・本文の幅には触らない（打鍵・変換・縦書きの切り替えへ影響させない）。
     切れていないとき（広いとき）は何もしない ── */
${OBSERVE_VISIBLE_WIDTH_SOURCE}
  /**
   * 見えている幅（面の左端0から数えた幅）のうち、その要素に使ってよい幅。
   * **要素の左端の位置を引く。** VS Code は WebView の body に左右20pxの余白を
   * 入れるので、要素は20pxから始まる。見えている幅をそのまま最大幅にすると、
   * 右端が20pxぶん窓の外へ出る（本文の面の画面の自動テストで測って分かった）
   */
  function clippedWidthFor(el, clippedWidth) {
    if (clippedWidth <= 0) return "";
    const left = Math.max(0, el.getBoundingClientRect().left);
    return Math.max(0, Math.floor(clippedWidth - left)) + "px";
  }
  observeVisibleWidth(function (clippedWidth) {
    // #overlayTop は字数の内訳、#notices は赤字と一言の入れ物（どちらも本文の面の外）
    ["bar", "overlayTop", "notices"].forEach(function (id) {
      const el = document.getElementById(id);
      if (!el) return;
      const next = clippedWidthFor(el, clippedWidth);
      if (el.style.maxWidth !== next) el.style.maxWidth = next;
    });
    // 本文の面も同じ幅へ詰める（下の fitSurfaceToVisible。見ていた場所を保つ手順があるので分けた）
    const surface = document.getElementById("surface");
    if (surface) fitSurfaceToVisible(clippedWidthFor(surface, clippedWidth));
  });

  /** いま画面が持っている本文。拡張機能から来たものと比べるために持つ */
  let current = "";
  /**
   * 最後に自分が送った本文。
   *
   * **これと同じものが返ってきたら、打っている面には触らない。**
   * 自分の書き換えが文書へ入ると、拡張機能はその文書を送り返してくる。
   * それを入れ直すと、カーソルが飛び、変換中なら変換そのものが壊れる。
   */
  let lastSent = null;
  /**
   * 最近自分が送った本文（新しい順、最大16件）。
   *
   * **最後の1件だけでは足りなかった**（作者の報告、2026-09-06「変換時に
   * 入力が消える。文字の下に点線が残る」）。拡張機能は文書の変更を
   * 120ミリ秒まとめてから**その時点の文書**を送り返す。語Aを送ったあと、
   * その返事が届く前に語Bを確定して送ると、lastSent はBなのに届くのはAで、
   * 「外からの書き換え」と見なして打つ面をAへ戻していた——Bが消える。
   * 変換中に届けば pending に溜まり、次の確定のあとに同じことが起きる
   * （確定した語が消え、IMEの下線だけが残る）。
   *
   * 自分が送ったものは、**いくつか前のものでも**返事として扱う。
   * 16件は「往復のあいだに確定できる語の数」よりずっと多い。
   */
  const sentHistory = [];
  function rememberSent(text) {
    lastSent = text;
    sentHistory.unshift(text);
    if (sentHistory.length > 16) sentHistory.length = 16;
  }
  /**
   * いま届いた本文は、この画面が送った便を**全部**裁き終えたあとのものか（本体が添える handledSeq）。
   * 番号の無い本文（古い本体）と、断られて画面にしか無い字があるときは立てない
   */
  let incomingHasAllEdits = false;
  /**
   * 届いた本文が、最近自分が送ったものの返事か。
   *
   * **全部の便を裁き終えた本文が、最後に送った本文でなく古いほうと同じなら、返事ではない**
   * （設計書6.25.8。2026-12-27）。本体は120ミリ秒ぶんの変更を1つにまとめて返すので、打ってすぐ
   * 元に戻すと、最後の便の返事が来ないまま、1つ前に送った本文だけが届く。返事と取り違えると、
   * 画面だけが戻らず、次の1打鍵で取り消した字を書き戻す。
   *
   * **当たったら、その1件とそれより古いものを忘れる**（レビューの指摘、
   * 2026-09-06）。返事は送った順に届くので、当たった1件より古い返事は
   * もう来ない。忘れないと、別の窓の取り消しや過去の版への復元で
   * **本当に外から同じ文へ戻された**ときまで「自分の返事」と見なして
   * 画面を古いままにし、次の1打鍵で外の変更を書き戻してしまう。
   */
  function isOwnEcho(text) {
    const at = sentHistory.indexOf(text);
    if (at === -1) return false;
    if (at > 0 && incomingHasAllEdits) return false;
    /*
      **先頭より後ろに当たったら記録する**（実機の再現用、0.64.5）。

      Ctrl+Z は「**過去と同じ本文**」を送り返すので、中身だけで照合する
      ここでは**新しいほうに当たり**、splice が古い控えを全部捨てる。
      捨てたあとに届く正当な返事は「外から来た」と誤判定され、画面を
      組み直す——**組み直せばカーソルは飛ぶ**。

      作者の「大きい作品で Ctrl+Z を押すとカーソルが飛ぶ」が、この経路かを
      確かめるために入れた。**これが出た直後に組み直しの記録が続いていれば、
      経路が確定する。**
    */
    if (at > 0) {
      vscode.postMessage({
        type: "log",
        text:
          "原稿エディタ：送った控えの" +
          (at + 1) +
          "件目に当たったので、それより古い" +
          (sentHistory.length - at) +
          "件を捨てます（控えは" +
          sentHistory.length +
          "件ありました）。取り消し（Ctrl+Z）で同じ本文が戻ったときに起きます",
      });
    }
    sentHistory.splice(at);
    return true;
  }
  /** 外からの本文を受け入れたら、以後の返事の照合はやり直す */
  function forgetSent() {
    sentHistory.length = 0;
  }
  /**
   * 外から届いた本文で画面を組み直す直前に記録する（実機の再現用、0.64.5）。
   *
   * **カーソルが飛ぶのは組み直したときだけ**なので、飛んだ瞬間にこれが
   * 出ていれば経路が確定する。出ていなければ、飛ばしているのは別の場所である。
   *
   * **控えが0件なら、isOwnEcho が捨てた直後**という筋が濃い
   * （上の断り書き）。届いた字数と画面の字数を添えるのは、
   * 「1打鍵ぶんの差」なのか「まったく別の本文」なのかを分けるためである。
   *
   * **この画面に焦点が無いときは書かない**（0.81.4）。同じ原稿を普通の
   * エディタでも開き、そちらで打つと、**1文字ごとに**本文が届いて組み直す
   * ——操作ログが1打鍵1行で埋まっていた。カーソルが飛んで困るのは、この
   * 画面で打っているときだけである。よそで打っている間の組み直しは起きて
   * 当然なので、手がかりにならない。
   */
  function logRebuildFromIncoming(where, text, currentLength) {
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return;
    vscode.postMessage({
      type: "log",
      text:
        "原稿エディタ（" +
        where +
        "）：外から届いた本文で組み直します。届いた字数=" +
        text.length +
        "／画面の字数=" +
        currentLength +
        "／送った控え=" +
        sentHistory.length +
        "件",
    });
  }
  /** 変換中に外から届いた本文。確定してから片づける */
  let pending = null;

  /**
   * その書体が、この端末に入っているか。
   *
   * **document.fonts.check は当てにならない。** 入っていない書体名でも
   * 逃げ先で描けてしまうため true を返す。**幅を測って見分ける**——
   * 入っていなければ逃げ先と同じ形で描かれ、幅が一致する。
   *
   * 逃げ先を2つ（serif と monospace）試すのは、**まれに逃げ先そのものと
   * 同じ幅になる**ためである。片方でも違えば、その書体で描かれている。
   */
  function fontInstalled(name) {
    const canvas = fontInstalled.canvas || (fontInstalled.canvas =
      document.createElement("canvas"));
    const context = canvas.getContext("2d");
    if (!context) return true;
    // 仮名と漢字と欧文を混ぜる。欧文だけだと、和文書体の違いが出ない
    const sample = "あ亜Aｱ漢";
    const width = (family) => {
      context.font = '16px ' + family;
      return context.measureText(sample).width;
    };
    return ["serif", "monospace"].some(
      (fallback) =>
        width('"' + name + '", ' + fallback) !== width(fallback)
    );
  }

  /** この端末に入っている書体（測るのは押されたときだけ） */
  function installedFonts(names) {
    try {
      return names.filter(fontInstalled);
    } catch (error) {
      // 測れなかったときは**何も渡さない**。
      // 「測れない」を「入っていない」と読み替えると、選べるものが消える
      return undefined;
    }
  }

  /** 測る書体。**一覧は core/manuscriptFonts.ts が持つ**（写さない） */
  const PROBE_FONTS = ${JSON.stringify(PROBE_FONT_NAMES)};

  /**
   * 開くときの見た目を、もう当てたか（当てるのは開いた1回だけ）。
   *
   * **2回目以降の update で当て直さない。** 本文が届くたびに当てると、
   * そのあと作者が変えた向きや大きさを打鍵のたびに押し戻す。
   */
  let appearanceApplied = false;

  const saved = vscode.getState() || {};
  /**
   * はじめの向き。
   *
   * **決めるのは拡張機能側**（設計書6.25.5。覚えていた値・前の話から
   * 持って来た値・入口の向き・設定の既定を突き合わせる）。ここに入れて
   * おくのは、最初の update が届くまでの見せ方を、覚えていた値へ寄せる
   * ため——届けば当たる。
   */
  let vertical = saved.vertical;
  /*
    **「読む」面と「並べる」面は消した**（0.25.2）。

    0.24.14で「組んで書く」が標準になり、切り替えのボタンを外した時点で
    **この2つの面へ入る道が無くなっていた**（面を表す2つのフラグが、
    どこからも true にならない）。仕掛けだけが約200行残っていたので、
    面・CSS・追いかけ・覚えていた状態ごと消してある。
    組んで書く面の安全弁が落ちる先は、いまも打つ面（textarea）である。
  */

  /**
   * 組んで書く面にいるか（設計書6.34）。
   *
   * **覚えていても、すぐには開かない。** この面は本文から組み立てるので、
   * 最初の update が届くまで中身が無い。届いてから開く（composeWanted）。
   */
  let composeOn = false;
  /**
   * **組んで書くを標準にする**（作者の指定、2026-08-29。.txt も .md も）。
   * はじめて開く原稿は組んで書くから始め、覚えた値が false の原稿
   * だけ（saved.compose === false）そのまま「書く」で開く。抜けるボタンは
   * もう無い（下の composeLeave の注記）ので、false になるのは安全弁で
   * 「書く」へ落ちた原稿と、ボタンがあった頃に抜けた原稿である。
   */
  let composeWanted = saved.compose !== false;
  let size = saved.size || 16;

  /**
   * この原稿はSNS記事か（設計書6.69）。**決めるのは拡張機能側**
   * ——作品の形式（プロットの「形式」の節）を知っているのは向こうである。
   */
  let noteLike = false;
  /**
   * 編集者モードか（設計書5.6.1.1）。右クリックに「直しを提案する」を出す。
   * **決めるのは拡張機能側**で、本文の便（update）に添えて届く
   */
  let reviewMode = false;
  /**
   * note風の組版で見せるか。
   *
   * **SNS記事では既定で入れる**（作者の依頼、2026-09-04）。押せばいつもの
   * 表示へ戻り、その原稿ではそれを覚える。小説の原稿では noteLike が false
   * なので、この値が何であっても効かない。
   */
  let noteStyle = ${noteSurface ? "true" : "saved.noteStyle !== false"};
  /**
   * 「貼ったときの見た目」の面を開いているか。
   *
   * **覚えない。** 開き直したときは書く面から始めたい（確かめる面は、
   * 確かめたいときに開くもの）。
   */
  let notePv = false;

  /**
   * 左右に並べた同じ話の、面ごとの向きか。決めるのは拡張機能側で、ここは控えに入れて持つだけ
   * ——ウィンドウを読み込み直すと、拡張機能側の覚えは消える（設計書6.25.5）
   */
  let ownDirection = saved.ownDirection === true;

  /** chosen は、作者が変えた欄（"vertical"・"size"）。作品の種類の覚えになる。開いた・当てただけなら無し */
  function remember(chosen) {
    // **まだ開いていないだけの状態を、閉じたことにしない**（composeWanted）。
    // 消した面（reading・split）は書かない——古い state に残っていても読まない
    // 名前は composeState（compose は組んで書く面の要素。隠さない）
    const composeState = composeOn || composeWanted;
    /*
      **原稿に入らなかった字の控え（rescue）は持ち越す**（設計書6.25.9）。
      覚え直すたびに丸ごと書き換えるので、ここで拾わないと、見た目を
      変えただけで控えが消える
    */
    // 控えの置き場は2つ（未送信の字＝rescue、帯の控え＝rescueBands）。どちらも拾う
    const kept = vscode.getState() || {};
    vscode.setState({ vertical, size, compose: composeState, ownDirection: ownDirection,
      noteStyle: noteStyle, rescue: kept.rescue, rescueBands: kept.rescueBands });
    /*
      **拡張機能にも知らせる**（作者の依頼、2026-09-12。設計書6.25.5）。
      「← 前の話」「次の話 →」は新しい画面を開くので、覚えた state は
      引き継がれない。次の話を開くときに同じ見た目で出すため、向こうに
      最新の値を持たせておく。**見た目が変わる場所は、どれも remember を
      通る**ので、ここ1か所から出せば取りこぼさない。
    */
    vscode.postMessage({
      type: "appearance",
      // まだ設定が届いていない間の undefined を、そのまま送らない
      vertical: vertical !== false,
      size: size,
      compose: composeState,
      chosen: chosen,
    });
  }

  function paint() {
    // 設定がまだ届いていない間は縦書きとして見せる（body の初期値と揃える）
    document.body.classList.toggle("vertical", vertical !== false);
    document.body.classList.toggle("compose", composeOn);
    /* ── SNS記事のnote風（設計書6.69） ──
       **小説の原稿では noteLike が false なので、どの札も付かない。**
       ボタンそのものも出ない（.note-only） */
    document.body.classList.toggle("notelike", noteLike);
    document.body.classList.toggle("note", noteLike && noteStyle);
    document.body.classList.toggle("notepv", noteLike && notePv);
    noteStyleButton.classList.toggle("on", noteLike && noteStyle);
    notePvButton.classList.toggle("on", noteLike && notePv);
    /*
      **縦書きでは、組版のボタンは押せなくして理由を出す**
      （消さない。core/processAvailability.ts と同じ考え方）。noteは横書きの
      読み物なので、縦書きに620pxの段を作っても行が短くなるだけである。
      押しても何も起きないボタンは、壊れているようにしか見えない。
    */
    noteStyleButton.disabled = vertical !== false;
    noteStyleButton.title =
      vertical !== false
        ? "note風の組版は横書きのときだけ効きます（noteは横書きの読み物です）"
        : "noteの読み味に近い組版（幅・行間・書体）で表示します。" +
          "もう一度押すと、いつもの表示に戻ります";
    document.documentElement.style.setProperty("--novelai-size", size + "px");
    // **大きさも向きもここで変わる。** どちらも折り返し幅を変えるので、
    // 重ねた色の枠を測り直す（実機の報告、2026-08-28）
    scheduleAlignMarks();
    /*
      **内訳の表示倍率もここで出し直す。** 字の大きさを変える道（＋／－・
      キー・ホイール・Ctrl+0・開いたときの見た目・前の話からの引き継ぎ）は
      どれも paint を通るので、ここ1か所なら更新を取りこぼさない
    */
    paintCounts();
    dirButton.textContent = vertical !== false ? "横書きにする" : "縦書きにする";
    dirButton.classList.toggle("on", vertical !== false);
    /*
      **面の説明はここで出さない**（作者の指示、2026-08-29）。
      切り替えのボタンを外したので、「もう一度押して戻してください」は
      押す先が無い案内になる。#note は、その場で起きたこと（安全弁で面へ
      入れなかった、ルビを振る場所が無い）を伝えるためだけに使う。
    */
  }

  dirButton.addEventListener("click", function () {
    // **向きを変える前に、見ていた場所を字で控える**（view-anchor。
    // 組み直すとスクロールが先頭へ戻る）
    const anchor = viewTakePress();
    vertical = vertical === false;
    // **向きを変えたら読み上げを止める**（設計書6.42）。組み直しで光っている
    // 場所の測り直しが要るうえ、切り替えの最中に声だけが続くと落ち着かない
    aloudFinish();
    paint();
    // 右傍線の入力欄は縦書きのときだけ（横書きにしたら今までの面へ戻す。設計書6.25.2）。
    // **面を選び直してから戻す。** 欄へ出入りすると、出入りの道（rlEnter／rlLeave）が
    // カーソルの所へ送るので、そのあとで控えた字へ送り直す（右傍線でも同じ規則にする）
    rlRefresh();
    viewRestore(anchor, true);
    remember("vertical");
  });

  /* ── SNS記事のnote風の切り替え（設計書6.69） ──
     **既存の切り替えと同じ流儀**（帯のボタン1つ、押されている間は .on）。
     note風は見せ方だけの話なので、本文には一切触らない */
  noteStyleButton.addEventListener("click", function () {
    // 折り返し幅が変わると、見えている字もずれる。控えてから組み直す
    const anchor = viewTakePress();
    noteStyle = !noteStyle;
    // 折り返し幅が変わる。重ねた色の枠を測り直す（向き・大きさと同じ理由）
    paint();
    viewRestore(anchor);
    remember();
  });

  /**
   * 貼り付け後の面を開く前に控えた場所。**開いている間は書く面が隠れて
   * 測れない**うえ、隠れた面はスクロールを失うので、閉じたときに戻す
   */
  let viewBeforeNotePv = null;

  notePvButton.addEventListener("click", function () {
    const anchor = viewTakePress();
    if (!notePv) viewBeforeNotePv = anchor;
    notePv = !notePv;
    /*
      **開いているあいだだけ組ませる。** 本文ぜんたいをHTMLへ組むのは、
      0.25.2で一度やめた道である（打つたびに千の段落を組んでいた）。
      閉じているときは、拡張機能側にも作らせない。
    */
    vscode.postMessage({ type: "notePreview", on: notePv });
    // 面を出し入れすると、打つ面の折り返し幅が変わる（枠を測り直す）
    paint();
    // 閉じたら、開く前に見ていた場所へ戻す（開いた側は書く面が隠れている）
    if (!notePv) {
      viewRestore(viewBeforeNotePv || anchor);
      viewBeforeNotePv = null;
    }
  });

  document.getElementById("latest").addEventListener("click", function () {
    vscode.postMessage({ type: "openLatest" });
  });

  /*
    前後の話へ移る（作者の指示、2026-08-29）。
    **どの話なのかを決めるのは拡張機能側**——画面はファイルの並びを
    知らない（走査の結果を持っているのは向こうである）。
  */
  /*
    **カーソルの行を添える。** 合本（1ファイルに全話）を開いていると、
    いま何話目に居るかは位置でしか分からない（設計書6.25.5）。
    合本でなければ拡張機能側が黙って捨てる。
  */
  function openNeighbor(direction) {
    vscode.postMessage({
      type: "openNeighbor",
      direction: direction,
      line: caretLine(),
    });
  }
  document.getElementById("prev").addEventListener("click", function () {
    openNeighbor("prev");
  });
  document.getElementById("next").addEventListener("click", function () {
    openNeighbor("next");
  });

  /*
    マウスの戻る・進むボタン（作者の依頼、2026-09-10）。

    WebView の中では VS Code 本体の割り当て（エディタの行き来）が効かない
    ので、この画面で受けて**前の話・次の話**に結ぶ。

    **押した時点（mousedown）で動かし、離したとき（mouseup・auxclick）は既定を
    止めるだけにする**（2026-10-04 に改めた。人物相関図と同じ形。設計書6.25.5）。
    0.98.6 までは mouseup で受けていたが、作者の画面では mouseup が届かず効いて
    いない疑いがあった。VS Code 1.138 の本体の横のボタン（エディターの行き来）も、
    押した時点で動かし、離したときは止めるだけにしている。動かすのを1か所に
    絞るのは、同じ押下で mousedown・mouseup・auxclick が全部来るため——
    2か所で動かすと1回押しただけで2話ぶん動く。

    既定を止めるのは、入れ子の枠へ「戻る」（履歴の行き来）が伝わらないように
    するため。外へも伝えない（stopPropagation）——WebView の器が拾って本体の
    「戻る」まで動かすと、原稿のタブから離れてしまう。どれも捕獲の段で受ける
    （本文の中の受け口より先に受け、止める）。
  */
  function isSideButton(event) {
    return event.button === 3 || event.button === 4;
  }
  function stopSideButton(event) {
    event.preventDefault();
    event.stopPropagation();
  }
  document.addEventListener("mousedown", function (event) {
    if (!isSideButton(event)) return;
    stopSideButton(event);
    openNeighbor(event.button === 3 ? "prev" : "next");
  }, true);
  document.addEventListener("mouseup", function (event) {
    if (isSideButton(event)) stopSideButton(event);
  }, true);
  document.addEventListener("auxclick", function (event) {
    if (isSideButton(event)) stopSideButton(event);
  }, true);

  /* ── 口述筆記（設計書6.83） ───────────────── */
  /*
    **拡張機能はマイクに触らない。** 声を文字にするのはOSの音声入力
    （Windows：Win+H／Mac：音声入力のキー。初めは fnキーを2回）で、OSは面へ文字を入れるだけである。
    この画面がしているのは「どこから話し始めたか」を覚えることだけで、
    モード中もこれまでどおり手で打てる。
  */
  /** 口述を始めた位置（記法の位置）。null なら口述モードに入っていない */
  let dictationFrom = null;
  /**
   * ボタンを押す直前のカーソル位置。
   *
   * **組んで書く面では、押した瞬間に選択が外れている**（contenteditable の
   * 選択は画面じゅうで1つしかない）。右クリックの品書き（composeMenuAt）と
   * 同じ理由で、mousedown の時点で拾っておく。
   */
  let dictationCaretAtPress = null;

  /** いまのカーソル位置（記法の位置）。読めなければ null */
  function dictationCaretNow() {
    if (composeOn) {
      const at = composeSelectionNow();
      return at ? at.start : null;
    }
    return write.selectionStart;
  }

  /** いまの面の本文。範囲の末尾を決めるのに使う */
  function dictationTextNow() {
    return composeOn ? composeTextNow() : write.value;
  }

  /** 押す前に拾った位置を優先する（組んで書く面では、押した後は読めない） */
  function dictationCaretForPress() {
    return dictationCaretAtPress !== null
      ? dictationCaretAtPress
      : dictationCaretNow();
  }

  /** 押したあとは本文へ戻す。1回ごとに手で選び直させない */
  function dictationRefocus(at) {
    dictationCaretAtPress = null;
    if (composeOn) {
      compose.focus();
      if (typeof at === "number") composeRestoreCaret({ start: at, end: at });
    } else if (rlOn) {
      // カーソルは欄が覚えている。焦点を戻さないと、声の字の入る先が無い
      rlFocus();
    } else {
      write.focus();
    }
  }

  const dictateButton = document.getElementById("dictate");
  const dictateCleanButton = document.getElementById("dictateClean");
  const dictateCancelButton = document.getElementById("dictateCancel");

  dictateButton.addEventListener("mousedown", function () {
    dictationCaretAtPress = dictationCaretNow();
  });
  dictateCleanButton.addEventListener("mousedown", function () {
    dictationCaretAtPress = dictationCaretNow();
  });

  dictateButton.addEventListener("click", function () {
    const at = dictationCaretForPress();
    if (at === null) {
      note.textContent =
        "本文の中にカーソルを置いてから「口述」を押してください";
      dictationCaretAtPress = null;
      return;
    }
    dictationFrom = at;
    document.body.classList.add("dictating");
    note.textContent =
      "OSの音声入力を始めてください（Windows：Win+H／Mac：音声入力のキー。初めは fnキーを2回）。" +
      "話し終えたら「整える」を押します";
    dictationRefocus(at);
  });

  dictateCancelButton.addEventListener("click", function () {
    // **開始位置を捨てるだけ。** 書き取った本文には触らない
    dictationFrom = null;
    document.body.classList.remove("dictating");
    note.textContent = "口述モードを終えました（本文はそのままです）";
    dictationRefocus();
  });

  dictateCleanButton.addEventListener("click", function () {
    if (dictationFrom === null) return;
    const caret = dictationCaretForPress();
    /*
      **カーソルが読めなければ中止する**（「口述」ボタンと同じ扱い）。
      読めないまま文末までを範囲にすると、口述したところより後ろの本文まで
      AIへ送って書き換えることになる。口述モードは抜けない——本文の中を
      押し直して、もう一度「整える」を押せばよい。
    */
    if (caret === null) {
      note.textContent =
        "カーソルの位置が分かりません。本文の中を押してから「整える」を押してください";
      dictationCaretAtPress = null;
      return;
    }
    /*
      **文末までのフォールバックは、巻き戻したときだけ。** 話している最中に
      前のほうを直すことがあり、そのときカーソルは開始位置より手前にある
      ——逆さの範囲をそのまま送ると、何も整えられないまま終わる。
    */
    const from = dictationFrom;
    const text = dictationTextNow();
    const to = caret > from ? caret : text.length;
    dictationFrom = null;
    document.body.classList.remove("dictating");
    note.textContent = "";
    dictationRefocus();
    /*
      **範囲の本文も一緒に送る。** 打鍵が文書へ届くのは少し遅れるので、
      話し終えてすぐ押すと位置だけが先に着く——拡張機能側は文書の中身と
      突き合わせ、違っていれば触らない。

      **範囲が足りているかを決めるのは拡張機能側**（入口が2つあるので、
      境目の字数を画面にも持たせない）。
    */
    vscode.postMessage({
      type: "dictationClean",
      from: from,
      to: to,
      text: text.slice(from, to)
    });
  });

  document.getElementById("font").addEventListener("click", function () {
    // **押されたときだけ測る。** 開くたびに測ると、その分だけ表示が遅れる
    vscode.postMessage({
      type: "pickFont",
      installed: installedFonts(PROBE_FONTS),
    });
  });

  /*
    字の大きさを変えると、行の長さも行の数も変わり、同じスクロール量が
    別の字を指す。向きの切り替えと同じく、字で控えてから組み直す（view-anchor）
  */
  // **キー（Ctrl+＋／Ctrl+－）・Ctrl+ホイールと同じ道**（sizeSet。下の keys）
  /* sizeButtons:start */
  document.getElementById("bigger").addEventListener("click", function () {
    sizeSet(size + 1);
  });
  document.getElementById("smaller").addEventListener("click", function () {
    sizeSet(size - 1);
  });
  /* sizeButtons:end */
  /* 校正の波線の入り切り（設計書6.25.15）。覚えるのは拡張機能の側で、開いている原稿が全部そろう */
  const findingLinesButton = document.getElementById("findingLines");
  function showFindingLinesState(shown) {
    findingLinesButton.classList.toggle("on", shown);
    findingLinesButton.setAttribute("aria-pressed", shown ? "true" : "false");
  }
  findingLinesButton.addEventListener("click", function () {
    vscode.postMessage({ type: "findingLines", shown: !findingLinesButton.classList.contains("on") });
  });

  document.getElementById("ruby").addEventListener("click", function () {
    askRuby();
  });
  document.getElementById("emph").addEventListener("click", function () {
    askEmphasis();
  });
  /* 書く画面の切り替え（設計書6.69）。打ちかけの字を先に渡す（替える前に保存するため） */
  document.getElementById("noteFace").addEventListener("click", function () {
    flushUnsent("画面を替える");
    vscode.postMessage({ type: "noteFace" });
  });
  /*
    単話プロットを右の列に開く（設計書6.25・6.36。作者の依頼、2026-09-23
    「エディターから単話プロット参照したいです」）。**カーソルの行を添える**
    ——合本ではどの話かが位置でしか分からない（「次の話」と同じ）
  */
  document.getElementById("episodePlot").addEventListener("click", function () {
    vscode.postMessage({ type: "openEpisodePlot", line: caretLine() });
  });
  /*
    開いている話だけの設定一括抽出（設計書6.17.2。作者の答え 2026-12-24）。
    打ちかけの字を先に渡す（保存してから読むので、渡しておかないと最後の数文字が
    抽出に入らない）。**カーソルの行を添える**——合本ではどの話かが位置でしか分からない。
    範囲と料金は、押したあとの確認の窓が言う
  */
  /* extractButton:start */
  document.getElementById("extractEpisode").addEventListener("click", function () {
    keyHandOver();
    vscode.postMessage({ type: "extractThisEpisode", line: caretLine() });
  });
  /* extractButton:end */
  /*
    上の列の［校正］（作者の判断 2026-11-02「校正ボタンで校正パネルがひらけるように」）。
    押すと右クリックと同じ品書きの箱（#menu）に、校正の4つと校正・メモパネルを出す。
    **押した瞬間の click は document まで上がって品書きを閉じる**ので、ここで止める
  */
  document.getElementById("proof").addEventListener("click", function (event) {
    event.stopPropagation();
    if (menu.classList.contains("open") && menuOwner === "proof") {
      closeMenu();
      return;
    }
    openProofMenu(event.currentTarget.getBoundingClientRect());
  });
  /*
    ［出力］の段の［投稿］（作者の決定 2026-11-08）。［校正］と同じ品書きの箱に、
    投稿ヘルパーへ渡す・コピー（投稿サイト用）・投稿サイト設定などを出す。
    **押した瞬間の click は document まで上がって品書きを閉じる**ので、ここで止める
  */
  document.getElementById("posting").addEventListener("click", function (event) {
    event.stopPropagation();
    if (menu.classList.contains("open") && menuOwner === "posting") {
      closeMenu();
      return;
    }
    openPostingMenu(event.currentTarget.getBoundingClientRect());
  });

  /*
    上の列の段の出し入れ（作者の決定 2026-11-08。設計書6.25）。
    **画面の中だけで終える**——拡張機能へ送るのは、段の中のボタンが機能を呼ぶときだけ。
    開くのは1つずつで、同じ言葉を押し直すと閉じ、ほかの言葉を押すと切り替わる。
  */
  /* trays:start */
  const trayToggles = Array.prototype.slice.call(document.querySelectorAll("#bar .tray-toggle"));
  const trayRows = Array.prototype.slice.call(document.querySelectorAll(".tray"));
  /** いま開いている段（"" は閉じている） */
  let trayOpen = "";
  function trayShow(name) {
    /*
      **出力の段を離れるときは、読み上げの段も畳む**（畳めば読み上げも止まる）。
      読み上げの段は出力の段の［読み上げ］で出し入れするので、出力を閉じたまま
      残すと、止めるボタンが見えないまま声が続く（今の［読み上げ］で畳むときと同じ理由）
    */
    if (trayOpen === "output" && name !== "output" && document.body.classList.contains("aloud")) {
      aloudCloseRow();
    }
    trayOpen = name;
    for (const toggle of trayToggles) {
      const on = toggle.dataset.tray === name;
      toggle.classList.toggle("on", on);
      toggle.setAttribute("aria-expanded", on ? "true" : "false");
    }
    for (const row of trayRows) row.classList.toggle("open", row.dataset.tray === name);
    // **段のぶんだけ本文の面の高さが変わる。** 読み上げの列を出し入れするときと同じく、
    // 重ね敷きの枠を測り直す（測り直さないと、用語の色が1行ずつずれる）
    scheduleAlignMarks();
  }
  for (const toggle of trayToggles) {
    toggle.addEventListener("click", function () {
      trayShow(trayOpen === toggle.dataset.tray ? "" : toggle.dataset.tray);
    });
  }
  /* trays:end */

  /*
    ［入力］の取り込み（テキストファイル・Word。作者の決定 2026-11-08。設計書6.25.13）。
    ファイルを選ぶ窓も、空か・何を訊くかも拡張機能の側が持つ。ここは入口を送るだけ。
    **打ちかけの字を先に送る**（keyHandOver）——本文が空かを、作者が画面で見ている
    中身で決めるため（［投稿］の品書きと同じ）
  */
  /* importButtons:start */
  // 「バックアップから」（0.150.0）も同じ入口で送る（足す先の決まりが同じ）
  for (const id of ["importText", "importWord", "importBackup"]) {
    const importButton = document.getElementById(id);
    importButton.addEventListener("click", function () {
      keyHandOver();
      vscode.postMessage({
        type: "importEpisode",
        source: id === "importWord" ? "word" : id === "importBackup" ? "backup" : "text",
      });
    });
  }
  /* importButtons:end */

  /*
    ［出力］→「PDF（この話）」（0.150.0）。**カーソルの行を添える**——合本ではどの話かが
    位置でしか分からない（単話プロット・投稿用コピーと同じ）。打ちかけの字は先に渡す
    （保存してから組むので、渡しておかないと最後の数文字が紙に出ない）
  */
  /* pdfButton:start */
  document.getElementById("exportPagePdf").addEventListener("click", function () {
    keyHandOver();
    vscode.postMessage({ type: "exportEpisodePdf", line: caretLine() });
  });
  /* pdfButton:end */

  /*
    次の版で作る入口（作者の決定 2026-11-08。いまは1つも無い——バックアップと PDF は
    0.150.0 で動くようにした。仕組みは次の予定のために残す）。
    **押しても拡張機能へは何も送らない**——似た名前の今ある命令（作品の登録・作品全体の
    PDF）を代わりに呼ぶと、作者が思ったのと違うことが起きる。本文の下に一言だけ出す
  */
  /* soonButtons:start */
  for (const button of Array.prototype.slice.call(document.querySelectorAll("button.soon"))) {
    button.addEventListener("click", function () {
      note.textContent = "この機能は次のバージョンで入ります（" + button.textContent + "）。";
    });
  }
  /* soonButtons:end */

  /**
   * 作者が本文の面で押した・打った・カーソルを動かした回数と、ルビ・傍点を頼んだときのその数。
   *
   * **頼んだあとに手が動いていたら、届いた選び直し（select）は捨てる**（2026-12-27）。遅い機械では、
   * 付けた語の真ん中を作者が押したあとに選び直しが届く。当てると語ぜんたいが選ばれ、次に打った字が
   * **語を置き換えて**原稿から消していた（画面の試験でわざと重ねて確かめた）
   *
   * **右の線の欄（#rline）は、打った字をここで数えられない。** 字と変換は EditContext に届いて beforeinput が
   * 立たず、Enter や消すキーは欄が自前で入れる。それぞれの受け口で数える（rlMount・欄の keydown）
   *
   * **貼り付け・切り取り・落とすも数える。** 組んで書く面と右の線の欄は、これを自前で受けて字を入れるので、
   * beforeinput が立たない
   *
   * **原稿（note）・脚本の面のキーとボタンも、押した所で数える**（それぞれの面の部品の中）。打鍵を止めて
   * 本文を自前で作るので、beforeinput が立たない（2026-12-28。Ctrl+Z の直後の Enter のあと、カーソルが連れ戻された）。
   * 本文を当てる所では数えない——画像が届いて足した行まで、作者の手になる
   */
  let handActs = 0;
  let notationAskedAt = 0;
  /** ルビ・傍点の頼みの番号。続けて頼んだとき、前の頼みの選び直しを後の頼みの分と取り違えない */
  let notationAsk = 0;
  for (const kind of ["mousedown", "beforeinput", "compositionstart", "keydown", "paste", "cut", "drop"]) {
    document.addEventListener(kind, function (event) {
      if (kind === "keydown") noteUndoKey(event);
      if (kind === "keydown" && !/^(Arrow|Home$|End$|Page)/.test(event.key || "")) return;
      if (kind === "mousedown" && onOwnScrollBar(event)) return;
      // 取り消しのキーに続けてブラウザが出す知らせは、作者の次の手ではない
      if (kind === "beforeinput" && /^history/.test(event.inputType || "")) return;
      if (event.target === write || compose.contains(event.target) || (rline && rline.contains(event.target))) handActs++;
    }, true);
  }

  /** 面のスクロールバーを押したか（カーソルは動かないので、手が動いたと数えない） */
  function onOwnScrollBar(event) {
    const face = event.target;
    if (face !== write && face !== compose && face !== rline) return false;
    const box = face.getBoundingClientRect();
    const x = event.clientX - box.left - face.clientLeft;
    const y = event.clientY - box.top - face.clientTop;
    return x < 0 || y < 0 || x >= face.clientWidth || y >= face.clientHeight;
  }

  /**
   * 取り消し・やり直しのキーを押したときの handActs と時刻。戻った本文が届く前に作者が押した・打ったら、
   * 戻した所へカーソルを連れ戻さない（連れ戻すと、押した所でない所へ字が入る。2026-12-27）
   */
  let undoKeyed = null;
  function noteUndoKey(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (event.code !== "KeyZ" && event.code !== "KeyY") return;
    undoKeyed = { acts: handActs, at: Date.now() };
    // 取り消したあとに届く、前のルビ・傍点の選び直しは当てない
    notationAskedAt = -1;
  }
  /**
   * 取り消しで戻した所へ置いてよいか。キーでない道（メニュー）や、古いキーは見ない。
   * **見たあとも消さない**——続けて2回取り消すと本文も2つ届き、1つ目で消すと2つ目が作者のカーソルを連れ戻す。
   * 時刻だけで古くし、次のキーで上書きする
   */
  function undoCaretFits() {
    const keyed = undoKeyed;
    return keyed === null || Date.now() - keyed.at > 5000 || keyed.acts === handActs;
  }

  /** ルビ・傍点を頼むときに呼ぶ。返した番号を頼みに付ける（拡張機能が選び直しに付けて返す） */
  function notationAskMark() {
    notationAskedAt = handActs;
    notationAsk++;
    return notationAsk;
  }

  /** 届いた選び直しを当ててよいか。当てると、選んだ語が次に打つ字で置き換わる */
  function notationSelectFits(message) {
    if (composing || handActs !== notationAskedAt) return false;
    if (message.ask !== undefined && message.ask !== notationAsk) return false;
    // 探す欄などへ手が移っていたら、焦点を奪わない
    const at = document.activeElement;
    return !at || at === write || at === rline || !/^(INPUT|TEXTAREA)$/.test(at.tagName);
  }

  /** 選んでいる文字。組んで書く面では選択範囲、書く面では textarea の選択 */
  function selectionText() {
    if (composeOn) return String(window.getSelection() || "");
    return write.value.slice(write.selectionStart, write.selectionEnd);
  }

  function askRuby() {
    if (composeOn) {
      composeAskNotation("ruby");
      return;
    }
    const text = selectionText();
    vscode.postMessage({
      type: "ruby",
      ask: notationAskMark(),
      text: text,
      start: write.selectionStart,
      end: write.selectionEnd,
    });
  }

  /*
    ── 傍点の付け外し（作者の裁定、2026-10-03。設計書6.34.2） ──
    選んだ範囲に傍点が1字でも掛かっていれば外す、無ければ付ける。
    外すのは拡張機能側（core/ruby.ts の findEmphasisSpans が同じ決まりで探す）。
    ここで決めるのは「外す頼みか」と、右クリックの品書きの名前だけ。
  */

  /**
   * 本文（記法のまま）の、その範囲に掛かる傍点の範囲。無ければ null。
   * 記法はいま組んでいるもの（composeNotation）。決まりは core/editorRules.ts の
   * emphasisRangeFor（下に埋め込む。ルビ・傍点を重ねてよいかの notationOverlapAllowed も）
   */
  function emphasisRangeIn(text, start, end) {
    return emphasisRangeFor(text, start, end, composeNotation);
  }
${EDITOR_EMPHASIS_RULES_SOURCE}

  /** いまの選択（組んで書く面では品書きを開いた時点の選択も）に掛かる傍点 */
  function emphasisTarget() {
    if (composeOn) {
      const at = composeTargetRange();
      if (!at) return null;
      let text = "";
      for (const atom of composeCurrentAtoms()) text += atom.text;
      return emphasisRangeIn(text, at.start, at.end);
    }
    return emphasisRangeIn(write.value, write.selectionStart, write.selectionEnd);
  }

  /** 傍点を外す頼み。範囲は傍点の記法の位置（拡張機能が掛かる傍点を探し直す） */
  function askEmphasisOff(range) {
    vscode.postMessage({
      type: "emphasis",
      ask: notationAskMark(),
      text: "",
      start: range.start,
      end: range.end,
    });
  }

  function askEmphasis() {
    // 傍点が掛かっていれば外す（付け外しの切り替え）
    const on = emphasisTarget();
    if (on) {
      askEmphasisOff(on);
      return;
    }
    if (composeOn) {
      composeAskNotation("emphasis");
      return;
    }
    const text = selectionText();
    vscode.postMessage({
      type: "emphasis",
      ask: notationAskMark(),
      text: text,
      start: write.selectionStart,
      end: write.selectionEnd,
    });
  }

  /* ── 打たれたら、変わったことだけを伝える ── */
  write.addEventListener("input", function (event) {
    // **目印は本文が変わった時点でずれる。** 新しいものが届くまで隠す。
    // 出したままにすると、1文字打つたびに色が横へずれて見える
    marks.classList.add("stale");
    // **変換中は送らない。** 確定前の文字を本文へ入れると、
    // 確定のたびに二重に入る（印が立ったままなら、ここで下ろす）
    if (holdForComposition(event, "打つ")) return;
    send();
  });

  /**
   * 見えている場所を、打つ面から重ね敷きへ写す。**ずれると色が別の字に付く。**
   *
   * 層は2枚ある——用語の色（#marks）と、読み上げている文の塗り（#aloudmarks）。
   * **どちらも同じ値で動かす**（片方だけだと、読み上げ中に転がしたときに
   * 塗りだけが取り残される）。
   */
  function syncMarksScroll() {
    marks.scrollTop = write.scrollTop;
    marks.scrollLeft = write.scrollLeft;
    aloudMarks.scrollTop = write.scrollTop;
    aloudMarks.scrollLeft = write.scrollLeft;
  }

  write.addEventListener("scroll", syncMarksScroll);

  /* ── 縦書きを、ホイールで送る（設計書6.25.4） ─────────────

     縦書き（vertical-rl）では行が右から左へ並ぶので、読み進める向きは
     この要素の scrollLeft である。ところがブラウザはホイールの縦回転を
     scrollTop にしか渡さず、縦書きの面は縦に溢れていないため、
     **回しても何も起きなかった**（作者の報告、2026-09-10）。

     ここで縦回転を横の送りへ写す。付ける先は、すでに scrollLeft を
     動かしている面そのもの（打つ面・組んで書く面・右傍線の入力欄）——
     重ね敷き（#marks・#aloudmarks）は pointer-events:none で、転がすのは
     打つ面の scroll の知らせ（syncMarksScroll）なので、触らなくてよい。
     **縦書きの面を足したら、ここにも足す**（右傍線の入力欄を忘れて、設定
     「変換中の線」が右の作者の画面が動かなかった。2026-12-24）。右傍線の
     入力欄は後ろで作るので、付けるのは rline の塊の中。
  */

  /**
   * ホイールの1目盛りが何ピクセルか。
   *
   * deltaMode は環境によって画素・行・画面のどれでも来る。行単位のときに
   * 生の値（3など）を足すと、1目盛りで3ピクセルしか動かない。
   */
  function wheelStep(face, mode) {
    if (mode === 1) {
      const styles = getComputedStyle(face);
      // 行送りは、縦書きでは「行の幅」にあたる（line-height がそのまま効く）
      const line = parseFloat(styles.lineHeight);
      if (line > 0) return line;
      // line-height が normal だと数で取れない。文字の大きさから見積もる
      const font = parseFloat(styles.fontSize);
      return font > 0 ? font * ${DEFAULT_LINE_HEIGHT} : 29;
    }
    // 画面単位。縦書きの「1画面」は幅のぶん（少し重ねて、読む場所を見失わせない）
    if (mode === 2) return Math.max(face.clientWidth - 40, 40);
    return 1;
  }

  /**
   * 縦書きのとき、ホイールの縦回転をその面の横の送りへ写す。
   *
   * **scrollLeft の符号。** vertical-rl の巻き始めは右端で、そこが 0。
   * 読み進むほど左、つまり**負**へ進む（CSSOM View の決めごとで、
   * Chromium も85から従う。VS Code の WebView はこれより新しい）。
   * だから「手前へ回す＝読み進める」は scrollLeft を**減らす**。
   * 端はブラウザが止めるので、こちらで挟み込まない。
   */
  function attachVerticalWheel(face) {
    face.addEventListener(
      "wheel",
      function (event) {
        // 横書きは何もしない。上下に溢れているので、既定のままで送れる
        if (vertical === false) return;
        // 修飾キー付きは既定にまかせる——Shiftは横送り、Ctrlはズーム。
        // ここで奪うと、拡大したいのに行が飛ぶ
        if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
          return;
        }
        // 横回転が主（トラックパッドの横なぞり）のときも既定のまま。
        // それはもともと行送りとして効いている
        if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
        if (!event.deltaY) return;
        face.scrollLeft -= event.deltaY * wheelStep(face, event.deltaMode);
        // **横の送りに変えたときだけ止める。** 上で抜けた分は既定へ渡す
        event.preventDefault();
      },
      // 既定を止めるので、勝手に受け身（passive）扱いにさせない
      { passive: false }
    );
  }

  attachVerticalWheel(write);
  attachVerticalWheel(compose);

  /*
    **止まったところで、もう一度写す。** scroll の知らせは間引かれることが
    あり（慣性のある動き・ホイールの連打）、最後の1回を取りこぼすと目印だけが
    半端な位置で止まる。**この知らせを持たない環境では、いままでどおり**
    ——無くても scroll のたびに写しているので、取りこぼしたときだけ効く。
  */
  if ("onscrollend" in write) {
    write.addEventListener("scrollend", syncMarksScroll);
  }

  let composing = false;
  /**
   * 確定の合図（compositionend）から、確定した字を送るまでの1周の間か。
   *
   * 変換中ではないが、まだ送っていない字がある。この間に外の本文を入れると、確定した語が
   * 黙って消える（2026-12-24。打つ面・組んで書く面・右の面の3つとも起きた）ので、変換中と同じに溜める
   */
  let settling = false;
  /* composing-heal:start */
  /**
   * 打鍵を「変換中」として待たせるか。**印が立ったまま戻らないときは下ろす**
   * （設計書6.25.9。作者の報告、2026-09-28）。
   *
   * 印は compositionstart で立ち、compositionend で下りる。**終わりの合図が
   * 落ちると、以後の打鍵はすべて「変換中」として捨てられる**——画面には字が
   * 見えているのに、文書へは1字も届かない。窓の切り替え・スリープ・焦点の
   * 移動の最中に変換していると、合図が来ないことがある。
   *
   * 打鍵の知らせ（input）は、自分が変換中かどうかを isComposing で持っている。
   * **それが「変換中ではない」と言うなら、合図を取りこぼしている。** 印を
   * 下ろして送る。isComposing を持たない知らせ（古い環境）は、これまでどおり
   * 待たせる（本当に変換中なら、送ると二重に入る）。
   *
   * 変換中に外から届いて溜めていた本文は捨てる。確定のあとに片づける決まり
   * （compositionend）と同じで、**打った本文のほうを優先する**。
   *
   * @param where 記録に出す面の名前
   * @returns 待たせるなら true
   */
  function holdForComposition(event, where) {
    if (!composing) return false;
    if (!event || event.isComposing !== false) return true;
    composing = false;
    pending = null;
    composePending = null;
    vscode.postMessage({
      type: "log",
      text:
        "原稿エディタ（" + where + "）：変換の終わりの合図（compositionend）が届かないまま" +
        "打鍵が続いたので、変換中の印を下ろして送ります",
    });
    return false;
  }
  /* composing-heal:end */
  write.addEventListener("compositionstart", function () { composing = true; });
  write.addEventListener("compositionend", function () {
    composing = false;
    settling = true;
    /*
      **確定した文字が入るのは、この直後のことがある。**
      compositionend が先に起き、確定ぶんの input があとから来る組み合わせ
      （Windowsの日本語入力）では、ここで読むとまだ確定前の中身である。
      1周まわしてから読む。
    */
    setTimeout(function () {
      settling = false;
      send();
      // 変換中に外から届いていた書き換えは、ここで片づける
      flushPending();
    }, 0);
  });

  /* ime-reading:start */
  /**
   * IMEで打った読みを拾う（設計書6.42.2）。MS-IME・Google 日本語入力・ATOK の
   * どれでも、変換中の字（data）は「かなだけ」から「漢字まじり」へ変わる。
   * **最後にかなだけだった字**が作者の打った読みである。
   *
   * **変換中は変数を覚えるだけにする**（設計書6.34.5。変換中の1字ごとに全文を
   * 数え直して入力が重くなり、作者の依頼で外した過去がある）。全文を数える・
   * 画面の要素に触る処理をここへ足さない。拡張機能へ知らせるのは、確定の
   * ときに1回だけ。名前かどうかの引き当ては拡張機能の側（core/imeReading.ts）。
   *
   * 確定の字が空なら取り消し（Esc）なので知らせない。確定の知らせが字を
   * 持たない環境では、最後に変換中だった字を確定とみる。
   */
  /*
    **姓と名を分けて確定する打ち方**（作者の実機確認、2026-10-24。「しらかば」→白樺、
    「あかり」→灯）。直前の確定を覚えておき、次の確定がそのすぐ後ろへ間を置かずに
    続いたら、前の確定も添えて送る。つないで名前と照らすのは拡張機能の側
    （core/imeReading.ts の captureJoinedImeReading）。つなぐのは2回まで。

    間の長さは core の IME_JOIN_GAP_MS の写し（画面へは import できない。揃って
    いることはテストが見張る）。根拠もそちらに書いた。
  */
  const IME_JOIN_GAP_MS = 15000;
  let imePrevious = null;
  /*
    **「続いているか」は、変換を始めた所で確かめる**（作者の実機、2026-10-24 22:44。
    MS-IME・組んで書く面で、0.111.6 ではつながらなかった）。

    0.111.6 は確定の知らせ（compositionend）の瞬間にカーソルを読んでいた。ところが
    Windows の日本語入力（TSF）は、確定の知らせの瞬間の選択を IME が置いた形のまま
    残すことがある——確定した字の範囲が選ばれたまま、カーソルが行の要素の上、など。
    字の直後へカーソルが動くのは知らせのあとになる。どれも「取れない」側へ倒れて、
    灯だけを拾った（画面の外の Chromium では、確定の瞬間のカーソルは字の直後に
    畳まれていて再現しない）。

    変換の始まり（compositionstart）なら、前の確定はもう本文へ落ち着いていて、
    カーソルは「これから打つ所」にある。そこで1回だけ、カーソルの直前の字と位置を
    覚える。**変換中（compositionupdate）では何も読まない**決まりは変えない
    （設計書6.34.5）。読むのはカーソルのある1行の中だけで、全文は数えない
  */
  /** カーソルの直前に見えている字の、見る長さ（名前2つぶんより十分に長い） */
  const IME_BEFORE_MAX = 130;
  /**
   * 拡張機能へ添える直前の字の長さ。core の IME_WORD_BEFORE_MAX の写し（画面へは
   * import できない。揃っていることはテストが見張る）
   */
  const IME_WORD_BEFORE_MAX = 12;
  /**
   * 変換を始めた所（変換の始まりに1回だけ読む）。**取れなければ null**
   * ——選択に幅があるなら、つながない側に倒す。
   *
   * - 書く面：カーソルの位置と、その直前の字
   * - 組んで書く面：カーソルのある行（段落の要素）と、その行の中でカーソルより
   *   前に見えている字。ルビ・傍点・印（三点リーダなど）の要素や、分かれた
   *   テキストノードをまたいで、後ろから辿って集める。行の外へは出ない
   */
  function imeCaretContext(face) {
    if (face === write) {
      const end = write.selectionEnd;
      if (typeof end !== "number" || write.selectionStart !== end) return null;
      if (typeof write.value !== "string") return null;
      return {
        line: null,
        pos: end,
        before: write.value.slice(Math.max(0, end - IME_BEFORE_MAX), end),
      };
    }
    const selection = window.getSelection();
    if (!selection || !selection.isCollapsed) return null;
    const node = selection.focusNode;
    if (!node) return null;
    // カーソルのある行（面の直下の段落）。面そのものの上なら行が決まらない
    let line = node;
    while (line && line !== compose && line.parentNode !== compose) line = line.parentNode;
    if (!line || line === compose) return null;
    let before = "";
    if (node.nodeType === 3) {
      if (typeof node.data !== "string") return null;
      before = node.data.slice(0, selection.focusOffset);
    } else {
      // 要素の上のカーソル：focusOffset 番目の子の手前にいる
      const children = node.childNodes || [];
      for (let i = Math.min(selection.focusOffset, children.length) - 1; i >= 0; i--) {
        before = (children[i].textContent || "") + before;
        if (before.length >= IME_BEFORE_MAX) break;
      }
    }
    // カーソルのノードから行まで上りながら、手前の兄弟の字を足す
    for (let at = node; at && at !== line && before.length < IME_BEFORE_MAX; at = at.parentNode) {
      for (
        let sibling = at.previousSibling;
        sibling && before.length < IME_BEFORE_MAX;
        sibling = sibling.previousSibling
      ) {
        before = (sibling.textContent || "") + before;
      }
    }
    return { line: line, pos: null, before: before.slice(-IME_BEFORE_MAX) };
  }
  /**
   * いまの変換が、前の確定のすぐ後ろから始まったか。どちらも変換の始まりで覚えた
   * 所で比べる——前の確定の始まりの直前の字＋前の確定が、いまの始まりの直前の字と
   * 続いていること。書く面は位置の数も合わせ（同じ字が本文の別の所にあっても、
   * そこへ動いて打ったものをつながない）、組んで書く面は同じ行であることを見る
   */
  function imeFollows(previous, face, start, now) {
    if (!previous || previous.face !== face) return false;
    if (now - previous.at > IME_JOIN_GAP_MS) return false;
    if (!start || !previous.start) return false;
    if (!start.before.endsWith(previous.committed)) return false;
    if (face === write) {
      return start.pos === previous.start.pos + previous.committed.length;
    }
    return start.line === previous.start.line;
  }
  let imeKana = "";
  let imeLast = "";
  let imeStart = null;
  function imeReadingStart(face) {
    imeKana = "";
    imeLast = "";
    imeStart = imeCaretContext(face);
  }
  function imeReadingUpdate(event) {
    const data = event ? event.data : undefined;
    if (typeof data !== "string") return;
    imeLast = data;
    if (/^[ぁ-ゖー]+$/.test(data)) imeKana = data;
  }
  function imeReadingEnd(event, face) {
    const committed = event && typeof event.data === "string" ? event.data : imeLast;
    const kana = imeKana;
    const start = imeStart;
    imeKana = "";
    imeLast = "";
    imeStart = null;
    const previous = imePrevious;
    imePrevious = null;
    // 取り消し（Esc）・かなを打たない確定は、前の確定とのつながりも切る
    if (!kana || !committed) return;
    if (kana.length > 64 || committed.length > 64) return;
    const now = Date.now();
    // 確定の瞬間のカーソルは読まない（上の但し書き。IME の置いた形のままのことがある）
    const joined = imeFollows(previous, face, start, now) ? previous : null;
    // かなのままの確定（助詞など）も、次の確定とつなぐために覚える
    imePrevious = {
      face: face,
      kana: kana,
      committed: committed,
      at: now,
      start: start,
    };
    // かなのままの確定は、それだけでは名前に当たらないので、つなぐときだけ送る
    if (committed === kana && !joined) return;
    const message = { type: "imeReading", kana: kana, committed: committed };
    if (joined) message.previous = { kana: joined.kana, committed: joined.committed };
    /*
      名前以外の語を読みの辞書への提案にするとき（core/imeWordReading.ts）、本文に
      同じ確定の字が2か所以上あっても打った所の句を選べるよう、変換の始まりで
      読み済みの直前の字の末尾を添える。新しく読む所は増やさない。行頭なら空の
      字を送る（行頭で打った印）。所が読めなければ添えない
    */
    if (start) message.before = start.before.slice(-IME_WORD_BEFORE_MAX);
    vscode.postMessage(message);
  }
  for (const face of [write, compose]) {
    face.addEventListener("compositionstart", function () {
      imeReadingStart(face);
    });
    face.addEventListener("compositionupdate", imeReadingUpdate);
    face.addEventListener("compositionend", function (event) {
      imeReadingEnd(event, face);
    });
  }
  /* ime-reading:end */

  /**
   * 打たれた本文を、そのまま文書へ返す。
   *
   * **待たせない。** 以前は200ミリ秒まとめていたが、
   *
   * - 打った直後に Ctrl+S を押すと、**最後の数文字が保存されない**
   * - 待っている間に届いた書き換えと、打った内容がぶつかる
   *
   * 日本語入力では input は変換中にも起きるが、そこは送らない。
   * **実際に送るのは「変換を確定したとき」＝語ごと**なので、
   * 打鍵のたびに送ることにはならない。
   */
  function send(force) {
    // force：同じ本文でも送り直す（返事の来ない便の送り直し。設計書6.25.9）
    if (!force && write.value === current) return;
    /*
      **打った字を送るなら、変換中に溜めた本文は使わない**（組んで書く面と同じ決まり）。いま打った字を
      知らない本文なので、それで入れ直すと字が画面から一度消え、返事が届く前に次を打つと同じ所へ
      2つの字が入ったことになって、次の字が原稿に入らずに帯へ回った（2026-12-24）。拡張機能は、打った所を
      外の変更のあとの本文へ当て直し、両方の入った本文を送り返してくる
    */
    pending = null;
    current = write.value;
    rememberSent(current);
    postEdit(current);
    updateCount();
  }

  /* unsent:start */
  /*
    ── 打った字が文書へ届いたかを確かめる（設計書6.25.9） ──

    作者の報告（2026-09-28、ノートPC）：「×ボタンで消したら400文字ぐらいが
    消えました。自動保存がきいていません」。打った字は画面にだけあり、
    文書（VS Code が保存するもの）は空のままだった。**画面は送りっぱなしで、
    届いたかを知る道が無かった**——届かなくても何も出ないので、作者は
    保存できていると思ったまま閉じた。

    そこで便に番号を付け、拡張機能から「入った／入れられなかった」を
    返してもらう（editApplied）。返事の来ない便があるまま待ちが過ぎたら、
    **赤字の知らせを出して送り直す**。知らせには「本文をコピー」を置く——
    拡張機能の側が動いていないと、送り直しても届かないためである。

    **知らせは段階で出す**（作者の裁定、2026-10-01「段階で出す」）。
    0.94.0 で、拡張機能ホストが起動し直したあと約100字が一度も届かなかった
    （受け取る相手がいなかった）。知らせとコピーは出ていたが、作者の声は
    「消えない。製品版だとどう対処するのか。ユーザーが対応に迷いそう」。
    1段目は「送り直しています（N秒）」——たいていはここで片づく。
    30秒たっても片づかなければ2段目「入りません」へ変え、控えてから
    開き直す道（［開き直す］）を並べる。

    **返事の来ない本文は、画面の状態（vscode.setState）へ控える。**
    VS Code はウィンドウの再読み込みや再起動のとき、開いていた原稿エディターの
    状態を保存して作り直した画面へ渡す（カスタムエディターの直列化が
    webview の state を持ち越す。1.138 の本体で確かめた）。作り直された
    画面は控えを見つけ、黙って書き戻さずに「戻す／捨てる」を訊く。
  */
  /** 返事を待つ長さ。ふだんの往復は0.1秒に満たないので、ここまで来たら異常 */
  const UNSENT_WAIT_MS = 4000;
  /** 知らせを出してから、2段目（入りません・開き直す）へ変えるまでの長さ */
  const UNSENT_ESCALATE_MS = 30000;
  /** ［開き直す］を頼んでから、拡張機能の返事を待つ長さ */
  const REOPEN_WAIT_MS = 3000;
  /** これより古い控えは出さない（何の字か作者が覚えていない） */
  const RESCUE_MAX_AGE_MS = ${RESCUE_MAX_AGE_MS};
  /** 知らせの段。0＝出ていない／1＝送り直し中／2＝入らない（開き直す） */
  let unsentStage = 0;
  /**
   * 拡張機能が「原稿が読み取り専用なので入らない」と返した（editApplied の reason。
   * 作者の裁定、2026-10-15 23時。設計書6.25.9）。立っている間は秒を数えず、
   * 2段目（開き直す）へも変えない——送り直しても開き直しても入らないため。
   * 段（unsentStage）とは別に持つ（窓の札の stage の意味を変えない）
   */
  let unsentReadonly = false;
  /** 読み取り専用のときの文（作者向けに短く。どうすればよいかだけを書く） */
  const UNSENT_READONLY_TEXT =
    "この原稿は読み取り専用のため、入力した文字は保存されません。［本文をコピー］でコピーし、別の場所に保存してください。";
  /** 秒の数え上げの予約 */
  let unsentTick = null;
  /**
   * 知らせが出てから「本文をコピー」で写したか。**写すまで［開き直す］を
   * 押させない**——開き直すと、この画面にしか無い字が消える
   */
  let unsentCopied = false;
  /** ［開き直す］を頼んだ（文言を秒の数え上げで上書きしない） */
  let reopenAsked = false;
  let reopenTimer = null;
  /** 最後に付けた便の番号 */
  let editSeq = 0;
  /**
   * 返事を待っている便。since は**返事の来ない最初の便を送った時刻**で、
   * 打ち続けても延ばさない（延ばすと、打っている間はいつまでも知らせない）。
   */
  let unconfirmed = null;
  let unsentTimer = null;
  /**
   * 打った合図のあと、まだ便を送っていないか。上の［保存］の字が読む（設計書6.124.4）。
   * 立てるのは打鍵の受け口、下ろすのは postEdit（便に載せた）
   */
  let typedWaiting = false;
  /** 便・知らせの出入りを、上の［保存］の字へ伝える相手（saveButton の区切りが入れる） */
  let saveStateListener = null;
  function saveStateChanged() {
    if (saveStateListener !== null) saveStateListener();
  }

  /*
    ── 未送信の状態を拡張機能へ知らせる（作者の裁定、2026-10-01） ──
    MCP の windows.list の窓の札に載せ、外のセッションが「どの原稿で、
    何段目の知らせが何秒出ているか」を読めるようにする。2026-10-01 ノートPCで、
    拡張機能ホストが起動し直したあと約100字が届かず、作者が気づくまで
    外から分からなかったため。
    **送るのは、知らせの出し下げ・段・控えの有無が変わったときだけ**（打鍵の
    たびには送らない）。続けて変わったとき（控えを消してから知らせを下ろす等）は
    1周まわしてまとめる。**本文は送らない**——数と真偽だけ。
    受け手が居ない（ホストが起動し直した）ときは、この知らせも届かない。
    そのことは拡張機能の側が「最後に届いた時刻」とタブの一覧から推し量る。
  */
  /** 「入った」と返事の来た便のうち、いちばん新しい番号 */
  let lastAckedSeq = 0;
  /** 最後に送った状態の鍵（段と控えの有無）。同じなら送らない */
  let statusSentKey = "0|false";
  let statusTimer = null;

  function scheduleUnsentStatus() {
    if (statusTimer !== null) return;
    statusTimer = setTimeout(deliverUnsentStatus, 0);
  }

  function deliverUnsentStatus() {
    statusTimer = null;
    // 控えの置き場は2つ。どちらかにあれば「控えがある」
    const keptState = vscode.getState() || {};
    const rescueKept =
      !!keptState.rescue ||
      (Array.isArray(keptState.rescueBands) && keptState.rescueBands.length > 0);
    const key = unsentStage + "|" + rescueKept;
    if (key === statusSentKey) return;
    statusSentKey = key;
    vscode.postMessage({
      type: "unsentStatus",
      status: {
        unsent: unsentStage > 0,
        stage: unsentStage,
        shownMs: unsentShownAt === null ? null : Date.now() - unsentShownAt,
        pendingEdits: unconfirmed === null ? 0 : Math.max(0, editSeq - lastAckedSeq),
        lengthGap: lastDocText === null ? null : screenText().length - lastDocText.length,
        rescueKept: rescueKept,
      },
    });
  }

  /*
    ── 便の元の本文（設計書6.25.9。作者の裁定「塞ぐ」、2026-10-04） ──
    本体の側で文書が変わってから、その本文が画面へ届くまで（本体は120ミリ秒
    まとめてから送る）に打つと、画面の全文はまだその変更を知らない。全文の差を
    そのまま当てると、本体の変更（傍点を外した・提案を当てた等）が戻っていた。

    そこで便に「どの本文を元にしたか」の指紋（base）を添える。元は、
    **直前に自分が送った本文**か、**最後に取り込んだ本体の本文**（画面の字が
    それと同じになったとき）。本体は元が今の文書と違えば、打った所だけを
    当て直す（core/screenEditRebase.ts）。

    **変換中に届いて取り込まなかった本文は元にしない**（pending・composePending を
    捨てた道）。取り込んでいない本文を元にすると、本体の変更を画面が「消した」
    ことになる。
  */
  /** いまの画面の字の元になった本文（null＝まだ何も届いていない） */
  let editBase = null;
  /** その指紋（本体の textFingerprint と同じ計算：FNV-1a 32ビット＋字数） */
  let editBaseKey = null;

  function setEditBase(text) {
    if (text === editBase) return;
    editBase = text;
    editBaseKey = textHash(text) + ":" + text.length;
  }

  /**
   * 送ったが、入った返事の来ていない便（本文と、その元の本文）。重なって入らなかった字が、
   * 続けて打った便で入ったかを見分けるのに使う（settleLandedConflicts）。古いものから捨てる
   * ——捨てた分は見分けられず、帯が残るだけ
   */
  let sentEdits = [];
  const SENT_EDITS_MAX = 32;

  /** 打った本文を文書へ送る。**送るのは必ずここを通す** */
  function postEdit(text) {
    editSeq += 1;
    if (unconfirmed === null) unconfirmed = { seq: editSeq, since: Date.now() };
    else unconfirmed.seq = editSeq;
    sentEdits.push({ seq: editSeq, text: text, base: editBase });
    if (sentEdits.length > SENT_EDITS_MAX) sentEdits.shift();
    const message = { type: "edit", text: text, seq: editSeq };
    // 元が分からない（本体の本文がまだ届いていない）便は、今までどおり差を当ててもらう
    if (editBaseKey !== null) message.base = editBaseKey;
    vscode.postMessage(message);
    // 次の便の元は、いま送った本文
    setEditBase(text);
    typedWaiting = false;
    saveStateChanged();
    // 知らせが出ている間は、打ち足した字も控えに入れる（届いていないので）
    if (unsentStage > 0) keepRescue(text);
    // 見回りが予約済みなら延ばさない（最初の便から数える）
    if (unsentTimer === null) {
      armUnsentCheck(UNSENT_WAIT_MS - (Date.now() - unconfirmed.since));
    }
  }

  function armUnsentCheck(ms) {
    if (unsentTimer !== null) clearTimeout(unsentTimer);
    unsentTimer = setTimeout(checkUnsent, Math.max(0, ms));
  }

  /* refusedEdit:start */
  /** 断られて、画面にしか無い字があるか（送り直して入れば下りる） */
  let editRefused = false;
  /**
   * その本文は、この画面が送った字を全部知っているか（isOwnEcho が見る）。断られた便も裁き終えた
   * 番号に入るが、本文に打った字は無い。知っていると見ると、画面から字を消して送り直せなくなる
   */
  function holdsAllEdits(handledSeq, sentSeq) {
    return typeof handledSeq === "number" && handledSeq >= sentSeq && !editRefused;
  }
  /**
   * 届いた本文で画面を描き直す前に、**断られて画面にしか無い字を帯へ控える**（設計書6.25.9。
   * 2026-12-23）。断られた便は裁き終えた番号に入るので、次に届く本文は門（updateBehindTyping）を
   * 通り、描き直すと打った字がどこにも残らない。
   * 変換中は描き直さないので、控えない（確定前の字を拾わない）
   */
  function keepRefusedText(incoming) {
    if (!editRefused || unconfirmed === null || composing) return;
    editRefused = false;
    const typed = screenText();
    if (typed.replace(/\\r\\n?/g, "\\n") === incoming.replace(/\\r\\n?/g, "\\n")) return;
    offerConflict(typed);
  }
  /* refusedEdit:end */

  /** 拡張機能から届いた「入った／入れられなかった」 */
  function takeEditApplied(message) {
    hearFromHost();
    if (typeof message.seq !== "number") return;
    /*
      **打った所が、まだ届いていない本体の変更と重なって入らなかった**
      （設計書6.25.9）。届いたことには変わりないので送り直さない（送り直しても
      同じ理由で入らない）。打った本文を控えて帯で知らせ、［戻す］で選べるようにする。
      **控えは返事の扱いより先に置く**——全部届いたときの片づけ（dropRescue）は、
      帯を出している控えを消さない
    */
    if (message.conflict === true && typeof message.text === "string") {
      offerConflict(message.text);
    }
    if (!message.ok) {
      const readonly = message.reason === "readonly";
      if (readonly && !unsentReadonly) {
        unsentReadonly = true;
        /*
          「送り直しています」が先に出ていたら、読み取り専用の文へ描き直す。コピー後の文
          （［開き直す］へ誘う）も残さない
        */
        unsentCopied = false;
        if (unsentBar.classList.contains("open")) {
          vscode.postMessage({
            type: "log",
            text: "原稿が読み取り専用だと返ってきたので、知らせを読み取り専用の文に変えました（便" + message.seq + "）",
          });
        }
      }
      // 入れられなかった。**待たずに知らせる**（送り直しは見回りに任せる）
      showUnsent(
        readonly
          ? "拡張機能が「原稿が読み取り専用なので入らない」と返した（便" + message.seq + "）"
          : "拡張機能が「入れられなかった」と返した（便" + message.seq + "）"
      );
      if (readonly) paintUnsent();
      // 読み取り専用の字は、文書（メモリの上）と拡張機能の控えに在る。どこにも無いのは断られた字だけ
      else editRefused = true;
      // 返事をくれた相手はいる。知らせを出した時刻より後に聞いたことにする
      // （同じ瞬間でも時計が1ms進むと「相手がいない」側に倒れるため）
      hearFromHost();
      if (unconfirmed !== null) armUnsentCheck(UNSENT_WAIT_MS);
      return;
    }
    if (message.seq > lastAckedSeq) lastAckedSeq = message.seq;
    if (message.conflict !== true) settleLandedConflicts(message.seq);
    if (unconfirmed === null) return;
    if (message.seq >= unconfirmed.seq) {
      unconfirmed = null;
      editRefused = false;
      if (unsentTimer !== null) {
        clearTimeout(unsentTimer);
        unsentTimer = null;
      }
      // 全部届いた。控えはもう要らない
      dropRescue();
      hideUnsent(message.seq);
      return;
    }
    // 古い便に返事が来た＝道は通っている。新しい便は往復の途中なので待ち直す
    unconfirmed.since = Date.now();
    armUnsentCheck(UNSENT_WAIT_MS);
  }

  /** 見回り。返事の来ない便が待ちを過ぎていたら、知らせを出して送り直す */
  function checkUnsent() {
    unsentTimer = null;
    if (unconfirmed === null) return;
    const waited = Date.now() - unconfirmed.since;
    if (waited < UNSENT_WAIT_MS) {
      armUnsentCheck(UNSENT_WAIT_MS - waited);
      return;
    }
    showUnsent(
      "返事が" + Math.round(waited / 1000) + "秒来ない（便" + unconfirmed.seq + "まで未確認）"
    );
    /*
      **本当に変換中なら送り直さない**（確定前の字が二重に入る）。確定すれば
      そのとき送られる。印が立ちっぱなしのときは、打鍵か焦点の移動で下りる
    */
    if (composing) {
      armUnsentCheck(UNSENT_WAIT_MS);
      return;
    }
    // 同じ本文でも送り直す（前の便が途中で落ちたかもしれない）
    if (composeOn) composeSend(true);
    else send(true);
    armUnsentCheck(UNSENT_WAIT_MS);
  }

  /*
    **出したとき・下ろしたときに、拡張機能の記録（操作ログ）へ1行残す**
    （作者の依頼、2026-10-01）。画面の知らせは消えれば跡が残らず、実機で
    「いつ出たか・どれだけ出ていたか」を後から確かめられなかった。
    **出たままの間は書き足さない**——見回りは4秒ごとに送り直すので、
    そのたびに書くと記録が埋まる。焦点の有無でも止めない（まれにしか
    起きず、起きたときこそ跡が要る）。
  */
  /** 知らせを出した時刻（下ろしたときに、出ていた長さを添える） */
  let unsentShownAt = null;

  /*
    **拡張機能から最後に何か届いた時刻**（作者の画面、2026-10-02 21:4x）。
    拡張機能ホストが起動し直すと、この画面は受け手を失う（新しい拡張機能へは
    つながらない）。そのとき2段目に［開き直す］を出しても、拡張機能に頼む
    作りなので押しても動かない。「開き直してください」だけの文を読んだ作者は
    タブを閉じて開き直し、画面の控え（rescue）まで失う。
    知らせを出してから何も届いていなければ「相手がいない」と見て、
    ［開き直す］を出さずにウィンドウの再読み込みを案内する。
  */
  let hostHeardAt = null;

  function hearFromHost() {
    hostHeardAt = Date.now();
  }

  /** 知らせを出してから、拡張機能から何も届いていないか */
  function hostSilent() {
    if (unsentShownAt === null) return false;
    return hostHeardAt === null || hostHeardAt < unsentShownAt;
  }

  /** 相手がいないときの2段目の文（タブを閉じる道へ誘わない） */
  const UNSENT_NO_HOST_TEXT =
    "入力した文字が原稿に入りません。拡張機能の更新や再起動で、接続が切れた可能性があります。" +
    "［本文をコピー］でコピーし、別の場所に保存してから、Ctrl+Shift+P →「開発者: ウィンドウの再読み込み」を" +
    "してください（タブは閉じないでください。開き直したときに［戻す］で取り戻せます）。";

  function showUnsent(reason) {
    if (unsentBar.classList.contains("open")) return;
    unsentBar.classList.add("open");
    saveStateChanged();
    unsentShownAt = Date.now();
    unsentStage = 1;
    unsentCopied = false;
    reopenAsked = false;
    vscode.postMessage({
      type: "log",
      text: "打った字が原稿に入っていない知らせを出しました。理由：" + reason,
    });
    // 画面が作り直されても取り戻せるように、いまの本文を控える
    keepRescue(screenText());
    scheduleUnsentStatus();
    paintUnsent();
    if (unsentTick !== null) clearTimeout(unsentTick);
    unsentTick = setTimeout(tickUnsent, 1000);
  }

  /** 秒の数え上げ。出ている間だけ1秒ごとに描き直す */
  function tickUnsent() {
    unsentTick = null;
    if (unsentStage === 0) return;
    paintUnsent();
    unsentTick = setTimeout(tickUnsent, 1000);
  }

  /** いまの段に合わせて、知らせの文と［開き直す］を描く */
  function paintUnsent() {
    if (unsentStage === 0) return;
    /*
      **読み取り専用では秒を数えず、2段目へも変えない**（作者の裁定、2026-10-15 23時）。
      ［開き直す］も出さない（開き直しても入らない）。送り直しは止めない——設定を
      外せば、送り直しで入って知らせが下りる
    */
    if (unsentReadonly) {
      unsentReopenButton.hidden = true;
      if (!unsentCopied) unsentText.textContent = UNSENT_READONLY_TEXT;
      return;
    }
    const shown = unsentShownAt === null ? 0 : Date.now() - unsentShownAt;
    if (unsentStage === 1 && shown >= UNSENT_ESCALATE_MS) {
      unsentStage = 2;
      vscode.postMessage({
        type: "log",
        text:
          "打った字が" + Math.round(shown / 1000) + "秒たっても原稿に入らないので、" +
          "知らせを開き直す案内に変えました",
      });
      scheduleUnsentStatus();
    }
    // 相手がいないときは［開き直す］を出さない（押しても動かない。hostSilent）
    unsentReopenButton.hidden = unsentStage !== 2 || hostSilent();
    unsentReopenButton.disabled = !unsentCopied || reopenAsked;
    // 写したあとの文・開き直しの経過は、数え上げで上書きしない
    if (unsentCopied || reopenAsked) return;
    unsentText.textContent =
      unsentStage === 1
        ? "入力した文字を原稿へ送信し直しています（" + Math.floor(shown / 1000) + "秒）"
        : hostSilent()
          ? UNSENT_NO_HOST_TEXT
          : "入力した文字が原稿に入りません。［本文をコピー］でコピーし、別の場所に保存してから、［開き直す］を押してください" +
            "（タブは閉じないでください。閉じると一時保存した内容が消えます）。";
  }

  function hideUnsent(seq) {
    if (!unsentBar.classList.contains("open")) return;
    unsentBar.classList.remove("open");
    saveStateChanged();
    unsentStage = 0;
    unsentReadonly = false;
    unsentCopied = false;
    reopenAsked = false;
    if (unsentTick !== null) {
      clearTimeout(unsentTick);
      unsentTick = null;
    }
    if (reopenTimer !== null) {
      clearTimeout(reopenTimer);
      reopenTimer = null;
    }
    unsentReopenButton.hidden = true;
    unsentReopenButton.disabled = true;
    const shownFor =
      unsentShownAt === null ? null : Math.round((Date.now() - unsentShownAt) / 1000);
    unsentShownAt = null;
    scheduleUnsentStatus();
    vscode.postMessage({
      type: "log",
      text:
        "打った字が原稿に入ったので、知らせを下ろしました（便" + seq + "まで入った" +
        (shownFor === null ? "" : "／出ていた長さ" + shownFor + "秒") + "）",
    });
    unsentText.textContent =
      "入力した文字が、まだ原稿ファイルに入っていません。このまま閉じると消えます。";
    note.textContent = "入力した文字が原稿に入りました";
  }

  /* quietSend:start */
  /*
    ── 打鍵の知らせ無しに送る字を記録する（作者の報告、2026-10-04 23時） ──
    「// 」が2行続く所の1行が、作者の操作なしに原稿から消え、自動保存された
    （確認用コピーの第1話。同期の28秒後）。操作ログには画面からの記録が
    何も無く、どの道で送られたかを後から追えなかった。

    打った字は input のたびにすぐ送るので、焦点が外れたとき・保存を頼んだときに
    画面の字が原稿（current）と違っているのは、**変換中でなければ起きないはず**の
    ことである。違っていたら、送る前に1行残す。**本文は書かない**——行数と、
    最初に違う行の番号だけ（次に起きたとき、どの行がどう変わったかを差分で追える）。
    送るかどうかは変えない（記録だけ。送らないと作者の打った字を失う恐れがある）。
  */
  /**
   * 原稿と画面の字の違いを、行の数で短く言う。同じなら null。
   * 純粋な関数にしてある（test/unit/views/manuscriptQuietSend.test.ts）。
   */
  function quietSendSummary(before, after) {
    if (before === after) return null;
    const a = before.split("\\n");
    const b = after.split("\\n");
    let first = 0;
    while (first < a.length && first < b.length && a[first] === b[first]) first++;
    return { beforeLines: a.length, afterLines: b.length, firstLine: first + 1 };
  }
  /* quietSend:end */

  function noteQuietSend(reason) {
    const shown = composeOn ? composeDomToNotation(compose) : write.value;
    const summary = quietSendSummary(current, shown);
    if (summary === null) return;
    vscode.postMessage({
      type: "log",
      text:
        "打鍵の知らせ無しに、画面の字が原稿と違っていました（" + reason +
        "とき／" + (composeOn ? "組んで書く" : "打つ") + "面／行数 " +
        summary.beforeLines + "→" + summary.afterLines + "／最初に違う行 " +
        summary.firstLine + "行目）。画面の字を送ります",
    });
  }

  /**
   * **画面を離れる前に、未送信の字を送る**（設計書6.25.9）。
   *
   * タブの×を押すと、押した瞬間に焦点が画面の外へ出る（blur）。その時点で
   * 送れば、閉じる前に文書へ入り、VS Code の保存（自動保存・閉じる前の確認）に
   * 乗る。**変換中の印が立ったままでも下ろして送る**——焦点が外れれば
   * 日本語入力の変換は終わっている。
   */
  function flushUnsent(reason) {
    // 変換中の字が残っていたなら、画面と原稿が違うのは当たり前（記録しない）
    if (!composing) noteQuietSend(reason);
    if (composing) {
      composing = false;
      pending = null;
      composePending = null;
      vscode.postMessage({
        type: "log",
        text:
          "原稿エディタ：" + reason + "とき、変換中の印が立ったままでした。" +
          "印を下ろして送ります",
      });
    }
    if (composeOn) composeSend();
    else {
      // 右傍線の入力欄は、変換中の字と確定の直後の字を、まだ打つ面の値へ揃えていない。
      // 送らずに閉じると消えるので、欄に見えている字を送る（変換中でも。上の但し書きと同じ）
      if (rlOn) rlSendShown();
      send();
    }
  }

  window.addEventListener("blur", function () {
    flushUnsent("焦点が画面の外へ出た");
  });

  /*
    **押さずに焦点を受けたら、拡張機能へ知らせる**（2026-11-13）。
    窓（範囲の窓）が閉じると、VS Code 本体が焦点をこの画面へ戻す。戻す便の
    処理が遅れると（遅い機械の縦書きの組み直し）、続けて出た実行の確認の窓から
    焦点を取ってしまい、Enter が窓へ届かない。窓が出ていれば、拡張機能が窓へ
    戻す（views/pickerFocus.ts）。**作者が押して移した焦点は知らせない**——
    押している間（pointerdown から pointerup まで）に受けた焦点は作者のもの
  */
  ${KEEP_PRESS_FOCUS_SOURCE}
  keepPressFocus(window, function () {
    vscode.postMessage({ type: "log", text: "原稿エディタ：押した直後に焦点が外れたので、打つ欄へ戻しました" });
  });

  let pointerPressing = false;
  window.addEventListener(
    "pointerdown",
    function () {
      pointerPressing = true;
    },
    true
  );
  window.addEventListener(
    "pointerup",
    function () {
      // 押し終わりの直後に届く焦点（クリックで受けるもの）も作者のものにする
      setTimeout(function () {
        pointerPressing = false;
      }, 0);
    },
    true
  );
  window.addEventListener("focus", function (event) {
    if (event.target !== window || pointerPressing) return;
    vscode.postMessage({ type: "focusWithoutPointer" });
  });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") {
      flushUnsent("画面が隠れた");
      keepIfUnconfirmed();
    }
  });
  window.addEventListener("pagehide", function () {
    flushUnsent("画面を閉じる");
    keepIfUnconfirmed();
  });

  /**
   * 隠れる・閉じる瞬間に、まだ返事の来ていない便があれば控える。
   *
   * 見回り（4秒）より先に画面が消えると、控える機会が無い。焦点が外れる
   * たび（blur）には控えない——ふだんは返事がすぐ来るので、そのたびに
   * 本文を丸ごと写して消すだけになる。
   */
  function keepIfUnconfirmed() {
    if (unconfirmed !== null) keepRescue(screenText());
  }
  /*
    **Ctrl+S の前に送る。** 保存は VS Code が文書に対して行うので、画面にしか
    無い字は保存されない（作者の「コントロールSしても文字が変わらなかった」）。
    VS Code の受け口は窓（window）で聞いているので、文書（document）で
    先に受けて送っておく。**変換中の Ctrl+S は日本語入力に任せる**
  */
  document.addEventListener(
    "keydown",
    function (event) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key !== "s" && event.key !== "S") return;
      if (event.isComposing) return;
      flushUnsent("保存する");
    },
    true
  );

  /**
   * 知らせの「本文をコピー」。**拡張機能を通さずに写す**——届かないときは、
   * 拡張機能の側が動いていないことがあるため（頼んでも返事が来ない）。
   */
  function copyForRescue() {
    const rescue = rescueCopyText();
    const text = rescue.text;
    const copied = copyTextDirect(text);
    if (copied) unsentCopied = true;
    unsentText.textContent = copied
      ? "本文（" + text.length + "字）をクリップボードにコピーしました。" +
        (rescue.withShown
          ? "本文と画面の文字が食い違っていたため、画面に見えていた文字も後ろに付けてあります。"
          : "") +
        /*
          **「この画面を閉じて開き直す」とは書かない**（2026-10-02）。タブを
          閉じると画面の控え（rescue）が消える。相手がいなければ再読み込み、
          いれば［開き直す］（控えを新しい画面へ持って行く）へ案内する
        */
        // 読み取り専用では、開き直しても再読み込みしても入らない。控えるところまで
        (unsentReadonly
          ? "テキストエディットやメモ帳などに貼り付けて保存してください。"
          : hostSilent()
            ? "テキストエディットやメモ帳などに貼り付けて保存してから、Ctrl+Shift+P →「開発者: ウィンドウの再読み込み」を" +
              "してください（タブは閉じないでください）。"
            : "テキストエディットやメモ帳などに貼り付けて保存してから、［開き直す］を押してください。")
      : "コピーできませんでした。本文を選択して Ctrl+C でコピーしてください。";
    paintUnsent();
  }

  /**
   * 「本文をコピー」で写すもの（作者の実機報告、2026-10-01）。
   *
   * ふだんは記法つきの本文だけ。組んで書く面で、**本文の字数と画面の字数が
   * 食い違っていたら、画面に見えている字（記法なし）も後ろに付ける**——
   * 本文の組み立てがまだ知らない形で字を落としても、写しからは失わない。
   */
  function rescueCopyText() {
    const text = screenText();
    if (!composeOn) return { text: text, withShown: false };
    const mismatch = composePlainMismatch(compose, text, composeNotation);
    if (!mismatch) return { text: text, withShown: false };
    vscode.postMessage({
      type: "log",
      text:
        "原稿エディタ（組んで書く）：本文をコピーしたとき、本文の字数（" +
        mismatch.builtCount + "字）と画面の字数（" + mismatch.shownCount +
        "字）が食い違っていたので、画面の字も一緒に写しました",
    });
    return {
      text:
        text + "\\n\\n――ここから下は、画面に見えていた字（ルビ・傍点の記法なし）――\\n" +
        mismatch.shown,
      withShown: true,
    };
  }
  unsentCopyButton.addEventListener("click", copyForRescue);
  /*
    **自分で Ctrl+C で写したときも、控えたことにする。** 「本文をコピー」が
    断られた環境では、手で写すしかない。そのまま［開き直す］が押せないと、
    知らせの中で行き止まりになる
  */
  document.addEventListener("copy", function () {
    if (unsentStage === 0 || unsentCopied) return;
    unsentCopied = true;
    paintUnsent();
  });

  /** いま画面にある本文（記法のまま。組んで書く面でも打つ面でも） */
  function screenText() {
    if (rlOn) return rlSession.state().text;
    return composeOn ? composeDomToNotation(compose) : write.value;
  }

  /** 拡張機能を通さずにクリップボードへ写す。写せたら true */
  function copyTextDirect(text) {
    const box = document.createElement("textarea");
    box.value = text;
    box.style.position = "fixed";
    box.style.opacity = "0";
    document.body.appendChild(box);
    box.select();
    let copied = false;
    try {
      copied = document.execCommand("copy") === true;
    } catch (error) {
      copied = false;
    }
    document.body.removeChild(box);
    return copied;
  }

  /*
    ── ［開き直す］ ──
    拡張機能が生きていれば、同じ文書を原稿エディターで開き直してもらう。
    **タブを閉じて開き直すと、画面の状態（控え）は新しい画面へ引き継がれない**
    ので、控えを便に添えて渡し、拡張機能から新しい画面へ持って行ってもらう。

    拡張機能へ届かない状態では頼んでも動かない。届いたかは返事
    （reopenAccepted）で判断し、来なければ自分で開き直す手順を文で出す。
    案内するのは**ウィンドウの再読み込み**——タブを閉じる道と違い、VS Code が
    画面の状態を持ち越すので、開き直した画面に取り戻しの案内が出る。
  */
  function askReopen() {
    if (!unsentCopied || reopenAsked) return;
    reopenAsked = true;
    keepRescue(screenText());
    const state = vscode.getState() || {};
    // 帯の控えも一緒に預ける（タブを閉じると画面の状態は引き継がれない）
    vscode.postMessage({
      type: "reopen",
      rescue: state.rescue || null,
      bands: Array.isArray(state.rescueBands) ? state.rescueBands : [],
    });
    unsentText.textContent = "開き直しを頼んでいます…";
    paintUnsent();
    if (reopenTimer !== null) clearTimeout(reopenTimer);
    reopenTimer = setTimeout(reopenNoAnswer, REOPEN_WAIT_MS);
  }
  unsentReopenButton.addEventListener("click", askReopen);

  function reopenNoAnswer() {
    reopenTimer = null;
    unsentText.textContent =
      "拡張機能に接続できません。コピーした本文が保存されているのを確認してから、" +
      "コマンドパレット（Ctrl+Shift+P）で「開発者: ウィンドウの再読み込み」を" +
      "実行してください。開き直した画面で、入力した文字を戻せます。";
    vscode.postMessage({
      type: "log",
      text:
        "開き直しを頼みましたが、" + Math.round(REOPEN_WAIT_MS / 1000) +
        "秒たっても拡張機能から返事がありません。再読み込みを案内しました",
    });
  }

  /** 拡張機能から届いた、開き直しの返事 */
  function takeReopenReply(message) {
    hearFromHost();
    if (reopenTimer !== null) {
      clearTimeout(reopenTimer);
      reopenTimer = null;
    }
    if (message.type === "reopenAccepted") {
      unsentText.textContent =
        "開き直しています…（保存するかどうかの確認が表示されたら、選んでください）";
      return;
    }
    // reopenResult：開き直せなかった（保存の確認で取りやめた等）
    if (message.ok === false) {
      reopenAsked = false;
      unsentText.textContent =
        "開き直せませんでした。コピーした本文が保存されているのを確認してから、もう一度［開き直す］を押してください。";
      paintUnsent();
    }
  }

  /*
    ── 控え（rescue）──
    中身：docKey（どの文書か）・text（画面の本文）・at（控えた時刻）・
    baseLength と baseHash（**その本文の元になった文書**＝最後に拡張機能
    から届いた本文の字数とハッシュ）。戻すときに今の文書と比べ、控えた
    あとで原稿が外で変わっていないかを確かめるのに使う。

    **置き場は2つ**（作者の裁定、2026-10-04。設計書6.25.9）。
    - rescue … 未送信の字の控え（返事の来ない便があるときの画面の字）。keepRescue が書き、
      全部届けば dropRescue が消す
    - rescueBands … 帯の控え（重なって原稿に入らなかった字・開いたときの「前回の控え」）。
      出している帯と、その後ろに待っている帯を順に並べる。戻す・捨てるで1つずつ減る
    0.98.6 までは置き場が1つで、帯が開いている間は未送信の字を控えられなかった
    （帯の控えを守るため）。分けたので、帯が開いていても届かなかった字を控え、
    開き直したときに両方を順に見せる。
  */
  /** いま開いている文書の鍵（拡張機能が update に添える） */
  let docKey = null;
  /** 最後に拡張機能から届いた本文 */
  let lastDocText = null;
  /** ハッシュは本文が変わったときだけ計算し直す（4万字を打つたびに数えない） */
  let hashedText = null;
  let hashedValue = "";
  /** 最後に控えた本文（同じなら書き直さない） */
  let rescueSavedText = null;
  /** 開いたときの判断を済ませたか（判断は1回きり） */
  let rescueChecked = false;
  /** 出している案内の控え */
  let rescueOffer = null;
  /** 出している帯の後ろで待っている控え（片づいたら順に出す） */
  let rescueWaiting = [];
  /** 「外で変わっています」の確かめを出しているか */
  let rescueConfirming = false;

  /** 本文の指紋（FNV-1a 32ビット）。照合だけに使うので、これで足りる */
  function textHash(text) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return ("0000000" + hash.toString(16)).slice(-8);
  }

  function docHash() {
    if (lastDocText === null) return "";
    if (hashedText !== lastDocText) {
      hashedText = lastDocText;
      hashedValue = textHash(lastDocText);
    }
    return hashedValue;
  }

  function writeRescue(rescue) {
    const next = Object.assign({}, vscode.getState() || {});
    if (rescue) next.rescue = rescue;
    else delete next.rescue;
    vscode.setState(next);
    // 控えの有無が変わったかは、送る側で確かめる（同じなら送らない）
    scheduleUnsentStatus();
  }

  /**
   * 帯の控え（出している帯と、待っている帯）を画面の状態へ書く。
   * 未送信の字の控え（rescue）とは別の欄なので、互いに上書きしない
   */
  function writeBands() {
    const next = Object.assign({}, vscode.getState() || {});
    const bands = [];
    if (rescueOffer !== null) bands.push(rescueOffer);
    for (const offer of rescueWaiting) bands.push(offer);
    if (bands.length > 0) next.rescueBands = bands;
    else delete next.rescueBands;
    vscode.setState(next);
    scheduleUnsentStatus();
  }

  /**
   * 返事の来ていない本文を控える（未送信の字の欄。設計書6.25.9）。
   *
   * **帯が開いていても控える**（作者の裁定、2026-10-04）。帯の控えは別の欄
   * （rescueBands）にあるので、ここで書いても消えない。0.98.6 までは欄が1つで、
   * 帯を守るために帯が開いている間はここを止めており、その間に届かなかった字を
   * 再読み込みで取り戻せなかった
   */
  function keepRescue(text) {
    // どの文書のものか分からない控えは、取り戻すときに照合できない
    if (docKey === null) return;
    if (text === rescueSavedText) return;
    rescueSavedText = text;
    writeRescue({
      docKey: docKey,
      text: text,
      at: Date.now(),
      baseLength: lastDocText === null ? -1 : lastDocText.length,
      baseHash: docHash(),
    });
  }

  /**
   * 全部届いたので、未送信の字の控えを消す。
   *
   * 帯の控え（作者がまだ「戻す／捨てる」を選んでいないもの）は別の欄なので、
   * ここでは消えない。打ち始めた字が届いただけで帯の控えを消すと、もう一度
   * 画面が作り直されたときに取り戻せない。
   */
  function dropRescue() {
    rescueSavedText = null;
    const state = vscode.getState();
    if (!state || !state.rescue) return;
    writeRescue(null);
  }

  /**
   * 控えを使えるか（いま開いている文書・いまの時刻で）。決まりは core/editorRules.ts の
   * rescueUsableAt。控えの選び方（rescueOffers）と違いの長さ（diffLength）も下に埋め込む
   */
  function rescueUsable(rescue) {
    return rescueUsableAt(rescue, docKey, Date.now(), RESCUE_MAX_AGE_MS);
  }
${EDITOR_RESCUE_RULES_SOURCE}

  /**
   * 拡張機能から本文が届いた（update）。文書の鍵と本文を覚え、
   * **開いて最初の1回だけ**、控えから取り戻すかを判断する。
   */
  function rescueTakeUpdate(message) {
    hearFromHost();
    if (typeof message.docKey === "string") docKey = message.docKey;
    if (typeof message.text === "string") lastDocText = message.text;
    if (rescueChecked || lastDocText === null) return;
    rescueChecked = true;
    const state = vscode.getState() || {};
    const savedBands = Array.isArray(state.rescueBands) ? state.rescueBands : [];
    const saved = state.rescue;
    /*
      拡張機能が持って来た控え（［開き直す］で新しい画面になったとき。タブを閉じると
      画面の状態は引き継がれないので、拡張機能が預かって渡す）。rescues は帯の控えと
      未送信の字の控えを並べたもの。rescue は 0.98.6 までの1つだけの形
    */
    const carried = Array.isArray(message.rescues)
      ? message.rescues
      : message.rescue
        ? [message.rescue]
        : [];
    /*
      **両方あれば両方を見せる**（作者の裁定、2026-10-04。設計書6.25.9）。順は
      帯の控え（出していた順）→ 未送信の字の控え → 拡張機能が持って来たもの。
      同じ本文は1つにまとめ、文書と同じもの（もう入っている）・別の文書・古いものは除く
    */
    const offers = rescueOffers(
      savedBands.concat([saved], carried),
      docKey,
      lastDocText,
      Date.now(),
      RESCUE_MAX_AGE_MS
    );
    if (offers.length === 0) {
      // 使えない控え（別の文書・古い・もう入っている）は片づける
      if (saved || savedBands.length > 0) {
        const next = Object.assign({}, state);
        delete next.rescue;
        delete next.rescueBands;
        vscode.setState(next);
        scheduleUnsentStatus();
      }
      return;
    }
    rescueOffer = offers[0];
    rescueWaiting = offers.slice(1);
    rescueConfirming = false;
    /*
      **見せる控えは全部、帯の欄へ移し、未送信の字の欄を空ける**。空けないと、
      このあと届かなかった字を控えたときに、帯で訊いている控えが消える
      （0.98.6 までの、欄が1つだった失敗と同じ）
    */
    const next = Object.assign({}, state);
    delete next.rescue;
    vscode.setState(next);
    rescueSavedText = null;
    writeBands();
    paintRescue();
    vscode.postMessage({
      type: "log",
      text:
        "前回原稿に入らなかった字の控えが見つかりました（" + offers.length + "件。" +
        "最初の控えの本文" + rescueOffer.text.length + "字／文書" + lastDocText.length +
        "字）。戻すかを順に訊いています",
    });
  }

  /**
   * 打った所が、まだ届いていない本体の変更と重なって原稿に入らなかった
   * （設計書6.25.9）。**黙って捨てない**——打った本文を控えて帯を出し、
   * ［戻す］（本体の変更は消える。確かめを1段挟む）・［捨てる］・［本文をコピー］を
   * 選ばせる。画面の字は、このあと届く本体の本文に置き換わる。
   *
   * 帯が出ているときは押しのけず、後ろへ並べて、片づいてから出す（帯の欄にも
   * 並べて置くので、再読み込みしても順に出る）。
   */
  function offerConflict(text) {
    const offer = {
      docKey: docKey,
      text: text,
      at: Date.now(),
      // 元の文書は控えない：［戻す］は必ず「それでも戻す」の確かめを通す
      baseLength: -1,
      baseHash: "",
      conflict: true,
    };
    const queued =
      (rescueOffer !== null && rescueOffer.text === text) ||
      rescueWaiting.some(function (waiting) {
        return waiting.text === text;
      });
    if (rescueOffer !== null) {
      // 同じ本文がもう並んでいれば、二重に並べない
      if (!queued) rescueWaiting.push(offer);
      if (docKey !== null) writeBands();
      paintRescue();
      vscode.postMessage({
        type: "log",
        text:
          "打った字（" + text.length + "字）が原稿に入らなかったので控えました。" +
          "控えの帯が出ているので、片づいてから出します",
      });
      return;
    }
    rescueOffer = offer;
    rescueConfirming = false;
    // 画面が作り直されても取り戻せるように、画面の状態へも置く
    if (docKey !== null) writeBands();
    paintRescue();
    vscode.postMessage({
      type: "log",
      text:
        "打った字が、まだ届いていない変更と重なって原稿に入らなかったので、" +
        "控えて帯を出しました（控えの本文" + text.length + "字）",
    });
  }

  /** before に字を足しただけで after になるか（消した・替えた字があれば偽） */
  function onlyAddedTo(before, after) {
    if (after.length < before.length) return false;
    let head = 0;
    while (head < before.length && before[head] === after[head]) head++;
    let tail = 0;
    while (tail < before.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
    return head + tail === before.length;
  }

  /**
   * 便 seq が、重ならずに原稿へ入った。**重なって入らなかった控えの字も一緒に入ったと言い切れる
   * ときだけ、帯を下ろす**（2026-12-26）。本体は、入れなかった便の次の便を、入らなかった分も
   * まとめて当て直すので（core/screenEditRebase.ts の「鎖」）、続けて打つと同じ字が入る。
   * 帯だけ残すと、［戻す］→［それでも戻す］で、続きの字と本体の変更が消える。
   *
   * 言い切れるのは、控えた本文の便から seq の便まで、どの便も直前の便を元にしていて、字を足した
   * だけのとき。途中で字を消した・画面が本体の本文で組み直されたら、鎖が切れて帯は残る
   */
  function settleLandedConflicts(seq) {
    const chain = sentEdits.filter(function (edit) { return edit.seq <= seq; });
    sentEdits = sentEdits.filter(function (edit) { return edit.seq > seq; });
    if (rescueOffer === null || chain.length === 0 || chain[chain.length - 1].seq !== seq) return;
    const landed = [];
    for (let k = chain.length - 1; k >= 0; k--) {
      landed.push(chain[k].text);
      if (k > 0 && !(chain[k].base === chain[k - 1].text && onlyAddedTo(chain[k - 1].text, chain[k].text))) break;
    }
    const gone = function (offer) { return offer.conflict === true && landed.indexOf(offer.text) >= 0; };
    const done = [rescueOffer].concat(rescueWaiting).filter(gone);
    if (done.length === 0) return;
    // 拡張機能の側の控えも片づける（校閲中に断られた字など。同じ本文のときだけ消える）
    for (const offer of done) settleRescue(offer);
    rescueWaiting = rescueWaiting.filter(function (offer) { return !gone(offer); });
    vscode.postMessage({
      type: "log",
      text: "重なって控えた字（" + done.length + "件）が、続けて打った便" + seq + "で原稿に入ったので、控えの帯を下ろしました",
    });
    note.textContent = "一時保存していた文字も、続きと一緒に原稿に入りました";
    if (gone(rescueOffer)) {
      rescueOffer = null;
      rescueConfirming = false;
      showNextBand();
      return;
    }
    writeBands();
    paintRescue();
  }

  /** 帯が片づいたあと、後ろで待っていた控えを出す（無ければ帯を閉じたまま） */
  function showNextBand() {
    if (rescueWaiting.length > 0) {
      rescueOffer = rescueWaiting.shift();
      rescueConfirming = false;
      vscode.postMessage({
        type: "log",
        text: "待っていた控えの帯を出しました（控えの本文" + rescueOffer.text.length + "字）",
      });
    }
    writeBands();
    paintRescue();
  }

  function paintRescue() {
    paintRescueBody();
    // 後ろに待っている帯があることも知らせる（片づけると次が出る）
    if (rescueOffer !== null && rescueWaiting.length > 0) {
      rescueText.textContent += "（一時保存した内容はあと" + rescueWaiting.length + "件あります）";
    }
  }

  function paintRescueBody() {
    if (rescueOffer === null) {
      rescueBar.classList.remove("open");
      return;
    }
    rescueBar.classList.add("open");
    if (rescueOffer.conflict) {
      rescueRestoreButton.title = "入力した文字のほうへ原稿を戻します（拡張機能が先に入れた変更は消えます）";
      if (rescueConfirming) {
        rescueText.textContent =
          "戻すと、拡張機能が先に入れた変更（傍点を外す・提案の適用など）が消えます。";
        rescueRestoreButton.textContent = "それでも戻す";
        return;
      }
      rescueText.textContent =
        "入力した文字が、拡張機能の変更（傍点を外す・提案の適用など）と同じ箇所に重なったため、" +
        "原稿へ入れずに一時保存しました（" +
        diffLength(rescueOffer.text, lastDocText === null ? "" : lastDocText) +
        "字の差）。［戻す］で入力した文字のほうへ戻せます。";
      rescueRestoreButton.textContent = "戻す";
      return;
    }
    rescueRestoreButton.title = "前回原稿に入らなかった本文を、いまの原稿へ戻します";
    if (rescueConfirming) {
      rescueText.textContent =
        "一時保存したあとで原稿が変わっています。戻すと、その変更が消えるかもしれません。";
      rescueRestoreButton.textContent = "それでも戻す";
      return;
    }
    rescueText.textContent =
      "前回、原稿に入らなかった文字があります（" +
      diffLength(rescueOffer.text, lastDocText === null ? "" : lastDocText) +
      "字の差）。";
    rescueRestoreButton.textContent = "戻す";
  }

  /**
   * 帯の控えを［戻す］か［捨てる］で片づけたことを拡張機能へ知らせる。拡張機能は、
   * 同じ本文の控えを作業場の覚えに持っていれば消す（読み取り専用の原稿の控え。
   * 設計書6.25.9）。本文が違えば消さないので、どの帯でも知らせてよい
   */
  function settleRescue(offer) {
    vscode.postMessage({ type: "rescueSettled", docKey: offer.docKey, text: offer.text });
  }

  /** ［戻す］。**ふだんの打鍵と同じ便（postEdit）で送る** */
  function rescueRestore() {
    if (rescueOffer === null) return;
    const now = lastDocText === null ? "" : lastDocText;
    const unchanged =
      rescueOffer.baseLength === now.length && rescueOffer.baseHash === textHash(now);
    if (!unchanged && !rescueConfirming) {
      // 控えたあとで外から変わった。押した瞬間には戻さず、確かめる
      rescueConfirming = true;
      paintRescue();
      return;
    }
    const text = rescueOffer.text;
    const conflict = rescueOffer.conflict === true;
    /*
      拡張機能の側の控え（読み取り専用の原稿。作者の裁定、2026-10-15 23時）も片づける。
      **戻す便より先に知らせる**——戻した字がまた読み取り専用で入らなければ、拡張機能は
      その便で控えを置き直す（知らせが後に着くと、置き直した控えを消してしまう）
    */
    settleRescue(rescueOffer);
    rescueOffer = null;
    rescueConfirming = false;
    writeBands();
    paintRescue();
    /*
      **戻すのは作者が選んだ全文**なので、元は最後に届いた本体の本文にする
      （設計書6.25.9）。打っていた本文の鎖を元にすると、本体は「打った所だけ」を
      当て直そうとして、選んだ全文にならない
    */
    if (lastDocText !== null) setEditBase(lastDocText);
    write.value = text;
    if (composeOn) composeApplyText(text);
    // 右傍線の入力欄は、返事を待たずにここで揃える
    if (rlOn) rlAdoptWrite();
    if (composeOn) composeSend(true);
    else send(true);
    note.textContent = conflict ? "入力した文字のほうへ戻しました" : "前回入らなかった文字を戻しました";
    vscode.postMessage({
      type: "log",
      text:
        "控えから戻しました（" + text.length + "字" +
        (unchanged ? "" : "。控えたあとで原稿が変わっていたのを確かめたうえで") + "）",
    });
    showNextBand();
  }
  rescueRestoreButton.addEventListener("click", rescueRestore);

  rescueDiscardButton.addEventListener("click", function () {
    if (rescueOffer === null) return;
    const length = rescueOffer.text.length;
    settleRescue(rescueOffer);
    rescueOffer = null;
    rescueConfirming = false;
    writeBands();
    paintRescue();
    vscode.postMessage({
      type: "log",
      text: "原稿に入らなかった字の控え（" + length + "字）を捨てました",
    });
    showNextBand();
  });

  rescueCopyButton.addEventListener("click", function () {
    if (rescueOffer === null) return;
    const copied = copyTextDirect(rescueOffer.text);
    rescueText.textContent = copied
      ? "一時保存した本文（" + rescueOffer.text.length + "字）をクリップボードにコピーしました。"
      : "コピーできませんでした。";
  });
  /* unsent:end */

  /* saveButton:start */
  /*
    ── ［保存］：保存できたかを確かめる（作者の裁定、2026-10-01。設計書6.25.9） ──
    拡張機能ホストが起動し直すと、画面は生きたまま受け手を失い、打った字が
    届かないまま残る（2026-10-01 ノートPCで約100字）。画面には自分でファイルを
    書く力が無いので、無理やり書くことはできない。代わりに、**保存できたかを
    確実に知らせる**。

    押すと、いまの本文を postEdit（ふだんの打鍵と同じ便）で送り（本文が
    変わっていて、または返事の来ていない便があるときだけ。askSave）、続けて
    最後の便の番号で保存を頼む（saveRequest）。拡張機能はその番号までの便を当て
    終わってから保存し、成否と字数を返す（saveResult）。3秒たっても返事が
    無ければ、受け手が居ないと見て赤字で知らせる。

    届かなかった知らせ（#unsent）の関数には手を入れない。写す処理
    （copyTextDirect）・画面の本文（screenText）・控え（keepRescue）は同じ物を使う。
    Ctrl+S も同じ askSave を呼ぶ（下の keydown。0.95.7）。
  */
  /*
    **返事は2段で待つ**（本体の判断、2026-10-01）。拡張機能は頼みを受け取った
    その場で受付（saveAccepted）を返し、保存が済んでから結果（saveResult）を
    返す。1段で3秒待つと、保存そのものに時間がかかったとき（大きい原稿・
    ブラウザ版の遠いファイル）に、届いているのに「届いていません」と出て
    しまうため。受付が3秒来なければ届いていない、受付のあと30秒結果が
    来なければ保存の返事が無い、と分けて知らせる。
  */
  /** 受付を待つ長さ。ふだんの往復は0.1秒に満たない */
  const SAVE_ACCEPT_WAIT_MS = 3000;
  /** 受付のあと、結果を待つ長さ */
  const SAVE_RESULT_WAIT_MS = 30000;
  const saveButton = document.getElementById("saveCheck");
  const saveFailBar = document.getElementById("saveFail");
  const saveFailText = document.getElementById("saveFailText");
  const saveFailCopyButton = document.getElementById("saveFailCopy");
  /** いま返事を待っている保存の番号（押すたびに新しい便を送るので、回ごとに違う） */
  let saveAskedSeq = null;
  /** 受付か結果を待つ予約。**入っている間が「保存しています…」**（上の字。paintSaveState） */
  let saveTimer = null;
  /**
   * 出している赤字の種類。"unreached"（受付が来ない）・"noResult"（結果が来ない）・
   * "failed"（保存できなかったと返った）。打った字が届いた返事で下ろせるのは
   * unreached だけ——届いたのは拡張機能が動いている証拠だが、保存できた証拠ではない
   */
  let saveFailKind = null;
  const saveSideText = document.getElementById("saveState");
  const saveBarRight = document.getElementById("barRight");
  /** この作品に同期先があるか（拡張機能の syncTarget）。知らせが来るまでは無いものとして［保存］ */
  let hasSyncTarget = false;
  /** 返事を待っている保存が、［保存・同期］を押したものか */
  let saveSyncAsked = false;

  /** 案内の文に出す、右端のボタンの名前 */
  function saveButtonName() {
    return hasSyncTarget ? "［保存・同期］" : "［保存］";
  }

  /** wantSync は［保存・同期］を押したときだけ true（Ctrl+S は保存だけ。設計書6.124.4） */
  function askSave(wantSync) {
    // 名前を変えている間は保存を始めない。変えなかったら、戻したところで頼み直す。
    // 変わったら、拡張機能が新しい名前の原稿を保存する（この面は閉じる）
    if (typeof renameHeld !== "undefined" && renameHeld) {
      renameSaveAsked = true;
      if (wantSync) renameSyncAsked = true;
      vscode.postMessage({ type: "renameSave", sync: wantSync });
      return;
    }
    /*
      **同じ本文を送り直すのは、返事の来ていない便があるときだけ**（force）。
      前の便が受け手の居ないところへ消えていても、ここで送った便が届けば入る。

      **返事が全部来ているなら、本文が変わったときだけ送る**（作者の裁定
      「調べて直す」、2026-10-03。設計書6.25.9）。本体の側で文書が変わった
      直後（Ctrl+Alt+K で強調を外した・Ctrl+/ でメモの行を足した等）は、
      その送り直しが画面へ届くまで120ミリ秒ほどかかる。そこで無条件に送ると、
      **画面に残った古い字を本体が「打った字」として当て、変わった所を戻して
      から保存する**（E2E で3回とも再現。押す直前の画面には外したはずの傍点が
      残り、操作ログには何も打っていないのに「便1まで入れてから」と出た）。
      画面に新しく伝えることが無いなら、文書のほうが新しいか同じである。

      変換中は送らない——確定前の字が二重に入る。確定すれば、そのとき送られる
    */
    if (!composing) {
      noteQuietSend("保存を頼んだ");
      const resend = unconfirmed !== null;
      // 右傍線の入力欄：確定の直後で、まだ打つ面の値へ揃えていない字も入れてから保存する
      if (rlOn && !rlSession.isComposing()) rlSendShown();
      if (composeOn) composeSend(resend);
      else send(resend);
    }
    const seq = editSeq;
    // 届かなかったときに、ウィンドウの再読み込みで取り戻せるように控える
    keepRescue(screenText());
    saveAskedSeq = seq;
    if (wantSync) saveSyncAsked = true;
    vscode.postMessage(wantSync ? { type: "saveRequest", seq: seq, sync: true } : { type: "saveRequest", seq: seq });
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNoAnswer, SAVE_ACCEPT_WAIT_MS);
    paintSaveState();
  }
  saveButton.addEventListener("click", function () {
    askSave(hasSyncTarget);
  });
  /*
    **Ctrl+S でも同じ道を通す**（作者の報告、2026-10-02「コントロールSで反応が
    ありません」）。VS Code 本体の保存は画面に何も出さないので、押しても
    効いたか分からなかった。本体の保存はそのまま走らせ（preventDefault しない）、
    こちらは保存を頼んで、結果を上の［保存］の字に出す。変換中は日本語入力に任せる
  */
  document.addEventListener(
    "keydown",
    function (event) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key !== "s" && event.key !== "S") return;
      if (event.isComposing) return;
      /*
        名前を変えている間の保存は、本体へも渡さない。古い名前の保存があとから走ると、
        消えたはずの古い名前のファイルが戻ってくる（本体の Ctrl+S は未変更でも書く）
      */
      if (typeof renameHeld !== "undefined" && renameHeld) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      askSave(false);
    },
    true
  );

  function showSaveFail(kind, text) {
    saveFailKind = kind;
    saveFailText.textContent = text;
    saveFailBar.classList.add("open");
    paintSaveState();
  }

  function hideSaveFail() {
    saveFailKind = null;
    saveFailBar.classList.remove("open");
    paintSaveState();
  }

  /** 待ちきれなかった。保存があとで済んでも、同期は始めさせない（保存できたと分かってからだけ） */
  function cancelSaveSync() {
    if (saveSyncAsked) vscode.postMessage({ type: "saveSyncCancel" });
  }

  function saveNoAnswer() {
    saveTimer = null;
    cancelSaveSync();
    keepRescue(screenText());
    showSaveFail(
      "unreached",
      "保存できませんでした（拡張機能に接続できません）。［本文をコピー］でコピーし、別の場所に保存してから、" +
        "コマンドパレット（Ctrl+Shift+P）で「開発者: ウィンドウの再読み込み」を" +
        "実行してください。開き直した画面で、入力した文字を戻せます" +
        "（タブを閉じると、一時保存した内容は消えます）。"
    );
    // 受け手が居なければ届かないが、届けば記録に残る（遅れて戻ったときの手がかり）
    vscode.postMessage({
      type: "log",
      text:
        saveButtonName() + "を押しましたが、" + Math.round(SAVE_ACCEPT_WAIT_MS / 1000) +
        "秒たっても拡張機能から返事がありません（便" + saveAskedSeq + "）。再読み込みを案内しました",
    });
  }

  /** 受付が届いた。ここからは保存の結果を長めに待つ */
  function takeSaveAccepted(message) {
    if (typeof message.seq !== "number" || message.seq !== saveAskedSeq) return;
    if (saveTimer !== null) clearTimeout(saveTimer);
    // 遅れて受付が来た（3秒を過ぎた）なら、「届いていません」は誤りだったので下ろす
    if (saveFailKind === "unreached") hideSaveFail();
    saveTimer = setTimeout(saveNoResult, SAVE_RESULT_WAIT_MS);
  }

  function saveNoResult() {
    saveTimer = null;
    cancelSaveSync();
    keepRescue(screenText());
    showSaveFail(
      "noResult",
      "保存の返事がありません。もう一度" + saveButtonName() + "を押すか、Ctrl+S を試してください。"
    );
    vscode.postMessage({
      type: "log",
      text:
        "［保存］の受付のあと、" + Math.round(SAVE_RESULT_WAIT_MS / 1000) +
        "秒たっても保存の結果が返りません（便" + saveAskedSeq + "）",
    });
  }

  /** 拡張機能から届いた保存の結果（待ちが切れたあとに届いても受け取る） */
  function takeSaveResult(message) {
    // 同期が始まった。あとから Ctrl+S を押して番号が進んでいても、「同期はしていません」と言わない
    if (message.syncing === true) saveSyncAsked = false;
    if (typeof message.seq !== "number" || message.seq !== saveAskedSeq) return;
    saveAskedSeq = null;
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const syncAsked = saveSyncAsked;
    saveSyncAsked = false;
    if (message.ok !== true) {
      const reason = typeof message.reason === "string" ? message.reason : "理由が分かりません";
      showSaveFail(
        "failed",
        "保存できませんでした：" + reason + "。［本文をコピー］でコピーし、別の場所に保存してから、" +
          "もう一度" + saveButtonName() + "を押すか、Ctrl+S を試してください。"
      );
      return;
    }
    hideSaveFail();
    // ［保存・同期］を押したのに保存だけで終わった（待ちきれなかったあとに保存できた・同期先が
    // 無くなった）。黙ると、送ったと読まれる
    if (syncAsked) {
      note.textContent = hasSyncTarget
        ? "まだ同期していません。もう一度［保存・同期］を押してください。保存は完了しています"
        : "同期はしていません。保存は完了しています";
    }
    // 済んだことは上の［保存済み］で分かる。文では出さない（字数は内訳にある。設計書6.124.4）
  }

  saveFailCopyButton.addEventListener("click", function () {
    const text = screenText();
    saveFailText.textContent = copyTextDirect(text)
      ? "本文（" + text.length + "字）をクリップボードにコピーしました。テキストエディットやメモ帳などに貼り付けて" +
        "保存してから、「開発者: ウィンドウの再読み込み」を実行してください" +
        "（タブを閉じると、一時保存した内容は消えます）。"
      : "コピーできませんでした。本文を選択して Ctrl+C でコピーしてください。";
  });

  /**
   * 「届いていません」を出したあとで、打った字が届いた返事（editApplied の ok）が
   * 来たら、拡張機能は動いている。赤字を下ろし、押し直しを促す。
   * **届いた返事の受け口（takeEditApplied）には手を入れず、ここで別に聞く**
   */
  function saveHearEditApplied(message) {
    if (message.ok !== true || saveFailKind !== "unreached") return;
    hideSaveFail();
    note.textContent = "拡張機能に届くようになりました。もう一度" + saveButtonName() + "を押してください";
  }

  /*
    ［保存］の返事の振り分け。本体の受け口（window の message）から呼ぶ。
    受け口を2つにしないのは、受け口が1つだと決めて確かめているテストが
    あるため（最初の message の受け口を本体のものとして読む）
  */
  function takeSaveMessage(message) {
    if (message.type === "saveAccepted") takeSaveAccepted(message);
    else if (message.type === "saveResult") takeSaveResult(message);
    else if (message.type === "docState") docUnsaved = typeof message.unsaved === "boolean" ? message.unsaved : null;
    else if (message.type === "syncTarget") hasSyncTarget = message.has === true;
    else if (message.type === "editApplied") saveHearEditApplied(message);
    paintSaveState();
  }

  /*
    ── 上の［保存］の字（設計書6.124.4） ──
    決め方は views/saveStateScript.ts（旗だけで決める。総当たりの単体テストがある）。
    ここは旗を集めて描くだけ。**本文を直列化して比べるのは、打った合図があったのに便に
    載っていないとき（typedWaiting）だけ**——ふだんは打った合図のすぐあとに便を送るので
    通らない。打つたびに比べると、長い話で打鍵が重くなる。
  */
${SAVE_STATE_SOURCE}
  /** 文書に未保存があるか（拡張機能の docState）。**null は「まだ知らせが無い」** */
  let docUnsaved = null;
  /** いま出している字（替わるときだけ描く） */
  let saveStateShown = null;
  /** ［保存・同期］の形で描いてあるか */
  let saveTargetShown = false;
  let saveStateTimer = null;
  /** 変換が終わったかを見直す間隔。終わりの合図は落ちることがあるので、合図だけでは待たない */
  const SAVE_STATE_COMPOSING_MS = 300;

  /** 打ったのに、まだ便に載せていない字があるか */
  function typedStillWaiting() {
    if (!typedWaiting) return false;
    const shown = rlOn
      ? rlSession.state().text
      : composeOn ? composeDomToNotation(compose) : write.value;
    if (shown === current) typedWaiting = false;
    return typedWaiting;
  }

  function paintSaveState() {
    if (saveStateTimer !== null) clearTimeout(saveStateTimer);
    saveStateTimer = null;
    const composingNow = composing || settling || (rlOn && rlSession.isComposing());
    const state = saveStateOf({
      unsentShown: unsentBar.classList.contains("open"),
      saveFailShown: saveFailBar.classList.contains("open"),
      saveWaiting: saveTimer !== null,
      docUnsaved: docUnsaved,
      awaitingReply: unconfirmed !== null,
      textWaiting: !composingNow && typedStillWaiting(),
      composing: composingNow,
    });
    if (state !== saveStateShown || hasSyncTarget !== saveTargetShown) {
      saveStateShown = state;
      const face = saveFaceOf(state, hasSyncTarget);
      saveButton.dataset.state = state;
      saveButton.textContent = face.button;
      if (hasSyncTarget) {
        saveSideText.dataset.state = state;
        saveSideText.textContent = face.side;
        saveBarRight.classList.add("sync-target");
        saveButton.title = "この作品を保存・同期";
        // 状態の字はボタンの外にあるので、読み上げの名前にも添える
        saveButton.setAttribute("aria-label", face.button + (face.side === "" ? "" : "（" + face.side + "）"));
      } else if (saveTargetShown) {
        saveSideText.textContent = "";
        saveBarRight.classList.remove("sync-target");
        saveButton.removeAttribute("title");
        saveButton.removeAttribute("aria-label");
      }
      saveTargetShown = hasSyncTarget;
    }
    if (composingNow) saveStateLater(SAVE_STATE_COMPOSING_MS);
  }

  function saveStateLater(ms) {
    if (saveStateTimer !== null) clearTimeout(saveStateTimer);
    saveStateTimer = setTimeout(paintSaveState, ms);
  }
  /** 打った合図。印だけ立て、面の受け口が便を送ったあとで見る */
  function saveStateTyped() {
    typedWaiting = true;
    saveStateLater(0);
  }
  saveStateListener = paintSaveState;
  // 打つ面・組んで書く面の合図（右傍線の入力欄は rlNoteEdit と rlCompositionWatchers から）。
  // 面の受け口より先に受ける（便を送った postEdit が印を下ろす）
  for (const type of ["input", "compositionstart", "compositionend"]) {
    document.addEventListener(type, function (event) {
      if (event.target !== write && !compose.contains(event.target)) return;
      if (type === "input") saveStateTyped();
      else saveStateLater(0);
    }, true);
  }
  // 開いた直後の字（ほかの旗がそろってから見る）
  saveStateLater(0);
  /* saveButton:end */

  /**
   * 拡張機能から届いた本文を、打っている面へ入れるかどうか決める。
   *
   * **触ってよい場面のほうが少ない。** 次の3つは触らない。
   *
   * 1. **変換中**（IME）。値を入れ直すと変換そのものが壊れる——
   *    確定前の文字が消える、二重に入る、変換が途中で止まる。
   *    作者が実機で当たったのはこれである（2026-08-24）
   * 2. **自分が送った本文が返ってきただけのとき。** 打つたびに
   *    文書が変わり、その文書がそのまま送り返される。入れ直すと
   *    カーソルが飛ぶ
   * 3. すでに同じ中身のとき
   */
  function takeIncoming(text, undoCaret) {
    // 自分の書き換えの返事は、いつ届いても触らない（変換中なら溜めもしない）
    if (isOwnEcho(text)) return;
    if (composing || settling) {
      // 確定するまで覚えておく。**いま入れると変換が壊れる**（確定した字を送るまでも同じ）
      if (text !== write.value) pending = text;
      // 確定した字と同じ本文が届いた＝もう取り込んである。次の便の元にする（しないと、続けて打った字が重なったことになる）
      else if (settling) setEditBase(text);
      return;
    }
    // 画面の字が届いた本文と同じ＝取り込んだ。次の便の元にする（設計書6.25.9）
    if (write.value === text) { setEditBase(text); return; }
    logRebuildFromIncoming("打つ", text, write.value.length);
    forgetSent();
    replaceKeepingCaret(text, undoCaret);
    setEditBase(text);
  }

  /**
   * 鏡の描ける幅を、打つ面の実測に合わせる。
   *
   * 打つ面には**スクロールバーがあり、その分だけ本文の幅が狭い**。
   * 鏡は overflow:hidden でバーが無く、そのままだと全幅で折り返して
   * 1行の字数が変わり、**色の付く字が1行ずつずれる**
   * （実機の報告、2026-08-27。横書きで確認された）。
   * 縦書きでは横のバーの高さぶんが同じ理由でずれる。両方を合わせる。
   *
   * **測り直す機会が足りていなかった**（実機の報告、2026-08-28
   * 「文字サイズを変えるとマーカーが追随しません」）。ここを呼んでいたのは
   * 目印が届いたときだけで、目印が届くのは**本文が変わったとき**である。
   * 文字の大きさを変えるとスクロールバーが出たり消えたりして折り返し幅が
   * 変わるのに、本文は変わらないので測り直されなかった。
   */
  function alignMarksBox() {
    const right = (write.offsetWidth - write.clientWidth) + "px";
    const bottom = (write.offsetHeight - write.clientHeight) + "px";
    marks.style.right = right;
    marks.style.bottom = bottom;
    // **読み上げの塗りも同じ枠にする**（設計書6.42）。折り返し幅がずれると、
    // 塗られる字が1行ずつずれる（用語の色と同じ事情）
    aloudMarks.style.right = right;
    aloudMarks.style.bottom = bottom;
  }

  /**
   * 測り直しの予約。**1フレームに1回**へまとめる。
   *
   * 大きさ・向き・本文の伸び縮み・窓の大きさと、きっかけが4つあって
   * 同じ瞬間に重なる（向きを変えれば本文の折り返しも変わる）。
   * まとめずに呼ぶと、1回の操作で何度も採寸が走る。
   *
   * **フレームまで待つのにも意味がある。** クラスや CSS 変数を変えた直後は、
   * まだ新しい大きさで組み直されていないことがある。
   */
  let alignTimer = null;
  function scheduleAlignMarks() {
    if (alignTimer !== null) return;
    alignTimer = requestAnimationFrame(function () {
      alignTimer = null;
      plSchedule();
      alignMarksBox();
      syncMarksScroll();
    });
  }

  /**
   * 目印を、いまの本文と一致するときだけ出す。
   *
   * ## 一致しないときは、必ず隠す
   *
   * 作者の実機報告（2026-08-29）「スクロールされるとたまに文字がズレます」。
   * 目印の中身は、打った直後から新しいものが届くまで（往復で120ミリ秒＋）
   * **古い本文のまま**である。0.24.11までは背景の淡い塗りだったので
   * 目立たなかったが、**0.24.12で文字色にしたため、古い位置に色の付いた字が
   * そのまま描かれる**ようになった。動かした拍子にそれが見えると、
   * 「字がズレた」「二重に見える」として読める。
   *
   * ここは長らく**当てるときの照合しか持っていなかった**（一致しなければ
   * 何もせずに戻る）ので、いったん出したものが古くなっても隠す道が無かった。
   * **一致しないと分かった時点で隠す。**
   *
   * 打っている間は色が一瞬（往復のあいだ）消えるが、**ズレた字が見えるより
   * 軽い。** 色は「その語が何か」を教えるためのもので、位置が違えば
   * 教える相手を間違えている。
   */
  function applyMarksIfMatch() {
    if (!latestMarks || latestMarks.forText !== write.value) {
      marks.classList.add("stale");
      return;
    }
    alignMarksBox();
    marks.innerHTML = latestMarks.html;
    syncMarksScroll();
    marks.classList.remove("stale");
    plChanged();
  }

  // 窓の大きさが変わるとスクロールバーの有無も変わりうる。合わせ直す
  window.addEventListener("resize", scheduleAlignMarks);

  /**
   * その要素が入れ物からはみ出している量。中に入っていれば 0。
   *
   * **scrollIntoView を使わない。** あれは上の入れ物まで動かすことがあり、
   * #surface は overflow:hidden なので、動くと戻す手立てが無い。
   * はみ出しを足し引きするだけなら、縦書き（左右に流れる）でも
   * 横書き（上下に流れる）でも同じ式で足りる——**割合ではなく差**なので、
   * 縦書きでスクロール値の数え方が違っても効く。
   */
  function offRect(container, rect) {
    const box = container.getBoundingClientRect();
    // ぎりぎりに寄せると次の行が見えない。少しだけ内側へ入れる
    const slack = 24;
    let left = 0;
    if (rect.left < box.left) left = rect.left - box.left - slack;
    else if (rect.right > box.right) left = rect.right - box.right + slack;
    let top = 0;
    if (rect.top < box.top) top = rect.top - box.top - slack;
    else if (rect.bottom > box.bottom) top = rect.bottom - box.bottom + slack;
    return { left: left, top: top };
  }

  /* view-anchor:start */
  /*
    ── 見た目を切り替えても、見ていた場所を保つ（作者の依頼、2026-10-01） ──

    縦書き⇔横書き・字の大きさ・note風・貼り付け後・書体を変えると、
    paint() で組み直され、見えている場所が先頭へ戻っていた（向きを変えると
    スクロールの意味そのものが変わる——縦書きでは左右、横書きでは上下）。
    長い話の途中で切り替えると、書いていた場所を探し直すことになる。

    そこで、切り替える前に**本文の何文字目を見ていたか**を控え、組み直した
    あとにその字が見える所へ動かす。**ピクセルではなく字で控える**のは、
    向きや字の大きさが変わるとピクセルの位置は別の字を指すためである。

    - カーソルが画面に見えていれば、カーソルの字を控える（戻すときは
      見える所まで動かすだけ。offRect と同じ「はみ出しぶんだけ」）
    - 見えていなければ、画面の先頭に見えていた字を控え、戻すときも
      画面の先頭側へ置く（読んでいた続きが、同じ向きに並ぶように）
    - 焦点と選択は、どちらの場合も元へ戻す（カーソルは画面の外のままでよい）

    採寸（字の箱を測る）は下の view-measure にある。ここは測った箱から
    どこへ動かすかを決めるだけ。
  */
  /** 押した瞬間に控えたもの。押したあとは焦点がボタンへ移り、組んで書く面では選択も外れる */
  let viewAtPress = null;
  /** 押した瞬間の控えを使ってよい長さ。押したまま離れた古い控えを、次の切り替えで使わない */
  const VIEW_PRESS_FRESH_MS = 5000;
  /** 書体は選ぶ画面を経て届くので、控えを長めに持つ */
  const VIEW_FONT_FRESH_MS = 120000;
  /** 書体のボタンを押した瞬間の控え（書体が変わった知らせが届いたときに使う） */
  let viewAtFontPress = null;
  /** いま当たっている書体（本文と一緒に毎回届くので、変わったときだけ控えて戻す） */
  let viewFontApplied = null;
  /**
   * 画面の先頭側へ置くときに空ける幅。**縁にほぼ付ける。** 余白を広く取ると、
   * その手前の行がまるごと見えてしまい、次に控えるときはその行が先頭になる
   * ——字の大きさを続けて押すたびに、1行ずつ前へずれていく。
   * 0にしないのは、測れる字の箱が字形より少し狭く、縁に付けると字の端が
   * 欠けて見えるため（実機に近い画面で確かめた）。行の送り（最小で約17px）
   * より十分小さいので、手前の行がまるごと入ることはない
   */
  const VIEW_LEAD = 8;

  /*
    **右傍線の入力欄（#rline）も面の1つとして控える**（2026-11-30。モバイル版と同じ直し）。
    欄を出している間は打つ面が隠れて測れず、控えが取れなかった。そのため縦→横は
    カーソルの所へ、横→縦は欄がいつもカーソルへ送り、カーソルの見えない所を読んで
    いたときに読んでいた所から跳んだ。欄は打つ面と同じ本文（write.value）を1字ずつ
    並べるので、位置の意味は打つ面と同じ
  */
  function viewFace() {
    if (rlOn) return rline;
    return composeOn ? compose : write;
  }

  function viewFaceName() {
    if (rlOn) return "rline";
    return composeOn ? "compose" : "write";
  }

  /**
   * 控えた面と、いまの面とで位置を読み替えてよいか。同じ面ならよい。
   * 向きの切り替え（across）で右傍線の欄に出入りしたときもよい——欄は打つ面と同じ
   * 本文を並べる。打つ面⇔組んで書く面は今までどおり読み替えない
   */
  function viewFaceFits(anchor, across) {
    const now = viewFaceName();
    if (anchor.face === now) return true;
    return !!across && (anchor.face === "rline" || now === "rline");
  }

  /** いまの選択（記法の位置）。組んで書く面で本文の外にあれば null */
  function viewSelection() {
    if (rlOn) {
      return rlSession ? rlRangeOf(rlSession.state()) : null;
    }
    if (composeOn) return composeSelectionNow();
    return { start: write.selectionStart, end: write.selectionEnd };
  }

  /**
   * いまの面の本文の長さ。組んで書く面は null（数えるには本文全体の位置の表を
   * 作り直すので、変換の始まりには数えない。下の viewNoteCompositionStart）
   */
  function viewTextLength() {
    if (rlOn) return rlSession ? rlSession.state().text.length : null;
    if (composeOn) return null;
    return write.value.length;
  }

  /** 変換中か（どの面でも） */
  function viewComposing() {
    if (rlOn) return !!rlSession && rlSession.isComposing();
    return composing;
  }

  /*
    **変換中に向きなどを切り替えたとき**（作者の決め、モバイル版 2026-11-30）：その場で
    確定して切り替え、確定した字はカーソルの所へ1度だけ入り、カーソルはそのうしろに置く。
    控えは押した瞬間（mousedown）に取るので、そのときの選択は変換中の字の中
    （注目の文節が範囲で選ばれていることもある）を指す。確定したあとにそれを戻すと、
    カーソルが確定語の途中に行くか、範囲が選ばれたまま残り、次に打った字で確定語が
    置き換わる。そこで変換を始めたときに「カーソルのうしろに何字あったか」を控え、
    確定したあとは本文の末からその字数だけ手前へカーソルを置く（うしろの字は変換で
    変わらないので、確定語の長さによらずに確定語のすぐうしろを指す）。
    **組んで書く面では控えない**——変換の始まりに位置を読む処理を足さない（設計書6.34.5。
    作者が入力の反応の悪さを感じて外した）。組んで書く面は、確定したあとも選択が確定語の
    範囲に残るので、押したとき（click）の選択の終わりを使う
  */
  /** 変換を始めたとき、カーソル（選択の終わり）のうしろにあった字数と、その面 */
  let viewCompositionTail = null;

  /** 打つ面と右傍線の欄の変換の始まりに呼ぶ（どちらも本文の長さを数えずに読める） */
  function viewNoteCompositionStart() {
    viewCompositionTail = null;
    try {
      const selection = viewSelection();
      const length = viewTextLength();
      if (selection && length !== null) {
        viewCompositionTail = { face: viewFaceName(), tail: length - selection.end };
      }
    } catch (error) {
      viewCompositionTail = null;
    }
  }

  /** 変換中に取った控えの選択を、確定したあとの「確定語のすぐうしろ」へ置き直す */
  function viewAfterComposition(anchor) {
    if (!anchor || !anchor.composing || !anchor.selection) return anchor;
    // 押した面から切り替わる前に呼ぶ（押した面の本文の長さで数える）
    if (viewFaceName() !== anchor.face) return anchor;
    try {
      const noted = viewCompositionTail;
      let at = null;
      if (noted && noted.face === anchor.face) {
        const length = viewTextLength();
        if (length !== null) at = Math.max(0, Math.min(length, length - noted.tail));
      }
      if (at === null) {
        const now = viewSelection();
        if (now) at = now.end;
      }
      if (at === null) return anchor;
      return {
        face: anchor.face,
        offset: anchor.kind === "caret" ? at : anchor.offset,
        kind: anchor.kind,
        selection: { start: at, end: at },
        focus: anchor.focus,
        composing: false,
      };
    } catch (error) {
      return anchor;
    }
  }

  /** test を満たす最初の位置（test は位置について単調）。無ければ length */
  function viewSearchFirst(length, test) {
    let low = 0;
    let high = length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (test(middle)) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  /**
   * 画面の先頭に見えている最初の字。
   *
   * **縁で半分切れている行は数えない。** 半分の行を先頭として控えると、
   * 戻すときにその行を余白ぶん内側へ置くので、押すたびに1行弱ずつ
   * 前へずれていく（字の大きさを続けて押すと目に見えてずれた）。
   */
  function viewFirstVisible(measure) {
    const box = measure.container.getBoundingClientRect();
    const found = viewSearchFirst(measure.length, function (at) {
      const rect = measure.rectAt(at);
      if (!rect) return false;
      // 縦書きは行が右から左へ並ぶ。右端の内側に収まった最初の行が先頭
      return measure.vertical ? rect.right <= box.right + 1 : rect.top >= box.top - 1;
    });
    return Math.max(0, Math.min(found, Math.max(0, measure.length - 1)));
  }

  /** 見ていた場所を控える。面が隠れていて測れなければ null */
  function viewHold() {
    const face = viewFace();
    const measure = viewMeasure(face);
    if (!measure) return null;
    try {
      const selection = viewSelection();
      let offset = null;
      let kind = "top";
      if (selection) {
        const rect = measure.rectAt(selection.start);
        const off = rect ? offRect(measure.container, rect) : null;
        if (off && off.left === 0 && off.top === 0) {
          offset = selection.start;
          kind = "caret";
        }
      }
      if (offset === null) offset = viewFirstVisible(measure);
      return {
        face: viewFaceName(),
        offset: offset,
        kind: kind,
        selection: selection
          ? { start: selection.start, end: selection.end }
          : null,
        focus: document.activeElement === face,
        // 変換中に取った選択は、確定したあとに置き直す（viewAfterComposition）
        composing: viewComposing(),
      };
    } catch (error) {
      // 測れなければ控えない（切り替えそのものは続ける）
      return null;
    } finally {
      measure.done();
    }
  }

  /** 控えた字が見える所へ動かす */
  function viewScrollTo(anchor, across) {
    if (!viewFaceFits(anchor, across)) return;
    const measure = viewMeasure(viewFace());
    if (!measure) return;
    try {
      const rect = measure.rectAt(anchor.offset);
      if (!rect) return;
      let left = 0;
      let top = 0;
      if (anchor.kind === "caret") {
        const off = offRect(measure.container, rect);
        left = off.left;
        top = off.top;
      } else {
        const box = measure.container.getBoundingClientRect();
        // 先頭側の縁から VIEW_LEAD だけ内側へ。縦書きの先頭は右、横書きは上
        if (measure.vertical) left = rect.right - box.right + VIEW_LEAD;
        else top = rect.top - box.top - VIEW_LEAD;
      }
      if (left !== 0 || top !== 0) measure.scrollBy(left, top);
    } catch (error) {
      /* 測れなければ動かさない（本文は壊れない） */
    } finally {
      measure.done();
    }
  }

  /**
   * 組み直したあとに、控えた場所・焦点・選択を戻す。
   * across：向きの切り替えで右傍線の欄に出入りした（面が替わっても位置を読み替えてよい）
   */
  function viewRestore(anchor, across) {
    if (!anchor) return;
    // 面が入れ替わっていたら（打つ面⇔組んで書く面）、位置の意味が違う
    if (!viewFaceFits(anchor, across)) return;
    const face = viewFace();
    if (anchor.focus) {
      try {
        face.focus({ preventScroll: true });
      } catch (error) {
        /* 焦点を戻せなくても、場所は戻す */
      }
    }
    if (anchor.selection) {
      if (rlOn) {
        // 同じ所なら置き直さない（描き直しを省く）
        const now = viewSelection();
        if (now && (now.start !== anchor.selection.start || now.end !== anchor.selection.end)) {
          rlSession.select(anchor.selection.start, anchor.selection.end);
        }
      } else if (composeOn) composeRestoreCaret(anchor.selection);
      else {
        try {
          write.setSelectionRange(anchor.selection.start, anchor.selection.end);
        } catch (error) {
          /* 範囲外なら諦める */
        }
      }
    }
    viewScrollTo(anchor, across);
    /*
      **1拍あとにもう一度合わせる。** 書体の読み込みや採寸の予約
      （scheduleAlignMarks）で、組みがもう一度動くことがある。すでに
      見えていれば動かない（はみ出しぶんだけ足すので）。
    */
    requestAnimationFrame(function () {
      viewScrollTo(anchor, across);
    });
  }

  /** 押した瞬間の控えを取り出す。無い・古いときは今の場所を控える */
  function viewTakePress() {
    const pressed = viewAtPress;
    viewAtPress = null;
    if (pressed && Date.now() - pressed.at <= VIEW_PRESS_FRESH_MS) {
      return viewAfterComposition(pressed.anchor);
    }
    return viewHold();
  }

  function viewHoldOnPress() {
    viewAtPress = { anchor: viewHold(), at: Date.now() };
  }

  for (const button of [
    dirButton,
    noteStyleButton,
    notePvButton,
    document.getElementById("bigger"),
    document.getElementById("smaller"),
  ]) {
    button.addEventListener("mousedown", viewHoldOnPress);
  }
  document.getElementById("font").addEventListener("mousedown", function () {
    viewAtFontPress = { anchor: viewHold(), at: Date.now() };
  });

  /** 書体が変わった知らせのときの控え（押した瞬間のものが新しければそれ） */
  function viewTakeFontPress() {
    const pressed = viewAtFontPress;
    viewAtFontPress = null;
    if (pressed && Date.now() - pressed.at <= VIEW_FONT_FRESH_MS) return pressed.anchor;
    return viewHold();
  }
  /**
   * 名前が変わって開き直した面を、前の面で見ていた所へ戻す（設計書6.69「記事の題をファイル名へ」）。
   * 開いた直後は面の大きさがあとで決まり直すので、カーソルがその場所にある間だけ合わせ直す（revealLine と同じ）
   */
  function takeRestorePlace(anchor) {
    if (!anchor || typeof anchor !== "object") return;
    viewRestore(anchor);
    for (const wait of [150, 500]) {
      setTimeout(function () {
        try {
          const now = viewSelection();
          const want = anchor.selection;
          if (want && (!now || now.start !== want.start || now.end !== want.end)) return;
          viewScrollTo(anchor);
        } catch (error) {
          /* 面が閉じた・作り直されたあとは何もしない（本文には触らない） */
        }
      }, wait);
    }
  }
  /* view-anchor:end */
  // 変換を始めたときのカーソルのうしろの字数を控える（viewNoteCompositionStart）。
  // 組んで書く面では控えない（設計書6.34.5）。右傍線の欄の合図は EditContext に届くので、
  // rline:end のあとで別に受ける
  write.addEventListener("compositionstart", viewNoteCompositionStart);

  /*
    ── 本文の面を、窓の中で見えている幅へ詰める（作者の裁定、2026-10-09。設計書6.11.7） ──

    窓が狭いと、VS Code の編集の列（最小幅220px）の右端が窓の外へ出る。面の中からは
    自分の幅が220pxに見えるので、本文はその幅で組まれ、**見えている幅より右の字が
    窓の外へ隠れていた。** 縦書き（vertical-rl）は右端から書き始めるので、1行目の頭
    そのものが窓の外に出る。

    詰めるのは #surface の最大幅だけにする。打つ面・重ねる2枚の層・組んで書く面・
    貼り付け後の面は、どれも #surface いっぱいに張った絶対配置なので、5枚が同じ幅で
    組み直される（1枚でも折り返し幅が違うと、重ねた色が本文と無関係な所へ浮く）。
    横書きは見えている幅で折り返し、縦書きは見えている右端から書き始める。

    **本文にも DOM にも触らない**（幅を変えるだけ）。だから選択・焦点・変換中の字は
    そのまま残る。動かすのはスクロールだけで、viewRestore は使わない——あれは焦点と
    選択を置き直すので、変換中に当たると日本語入力が壊れる。幅を変える前に見ていた
    場所を字で控え（viewHold）、組み直したあとにその字が見える所へ動かす。
    変換中は控えも動かしもしない（打つ面の採寸は写しの面を一時的に足すので、変換の
    最中に DOM を動かさない。幅だけは詰めるので、字が窓の外へ隠れることはない）。

    切れていないとき（広いとき）は最大幅を空にする＝何も変えない。
  */
  function fitSurfaceToVisible(next) {
    const surface = document.getElementById("surface");
    if (!surface || surface.style.maxWidth === next) return;
    // 窓の大きさが変わった直後なら、変わる前に控えた場所を使う（下の viewSettled）
    const anchor = viewComposing() ? null : viewResizeAnchor();
    surface.style.maxWidth = next;
    // この切り落としは WebView の窓の大きさが変わらないまま起きることがある
    // （サイドバーの出し入れなど）。resize の知らせを待たずに、重ねる層の枠を合わせ直す
    scheduleAlignMarks();
    viewKeepThroughResize(anchor);
  }

  /*
    ── 窓の大きさが変わっても、見ていた場所を保つ ──

    窓の大きさが変わると、面の幅が変わって組み直される。横書きは行の折り返しが
    変わり、縦書きは右端を起点に左側が削られる（または増える）。どちらも、
    スクロールの値はそのままなので、**カーソルのあった行が画面の外へ出る**ことがある
    （狭い窓⇔広い窓を行き来する画面の自動テストで、縦書きで踏んだ）。

    ところが resize の知らせは**変わったあと**に来る。そこで、スクロール・カーソルの
    移動・打鍵のたびに（組んで書く面は次の描画で、打つ面は止まって少し後に）見ていた
    場所を字で控えておき（viewSettled）、大きさが変わったらその字が見える所へ動かす。
    控えるのは位置を測るだけで、本文・選択・焦点には触らない。変換中は控えない。
    大きさが変わっている間（続けて知らせが来る間）は控え直さない——動かした結果を
    「見ていた場所」として覚え直すと、少しずつずれていく。
  */
  /** 落ち着いていたときに控えた、見ていた場所（viewHold の形） */
  let viewSettled = null;
  /**
   * 控えたときの本文。**違えば控えを使わない。** 外から本文が届いた（ほかの話へ
   * 移った・外で書き換えられた）あとは、控えた字の位置が別の字を指す
   */
  let viewSettledText = null;
  let viewSettleTimer = null;
  let viewSettleFrame = null;
  /** 窓の大きさが変わっている最中か（このあいだは控え直さない） */
  let viewResizing = false;
  /** 大きさの知らせの通し番号（最後の知らせだけが「変わり終えた」を決める） */
  let viewResizeGeneration = 0;
  /**
   * 打つ面（textarea）で控えるまでの間。打つ面の採寸は本文全体の写しを組むので、
   * 打鍵のたびには測らず、止まってから測る
   */
  const VIEW_SETTLE_WRITE_MS = 250;

  function viewSettleNow() {
    if (viewComposing()) return;
    // 大きさが変わっている最中は控えない（いま測ると、組み直しの途中を覚える）。
    // 変わり終えたときに控え直す（viewKeepThroughResize）
    if (viewResizing) return;
    viewSettled = viewHoldForResize();
    viewSettledText = current;
  }

  /**
   * 控え直しの予約。**組んで書く面は次の描画で控える**——間を空けると、カーソルを
   * 動かしてすぐ窓の大きさを変えたとき（その間に控えが無い）に、変わったあとの
   * 組みで測ることになり、カーソルが画面の外へ出る（画面の自動テストで踏んだ）。
   * 組んで書く面の採寸は、本文の DOM の位置を引くだけなので、描画ごとでも軽い
   */
  function viewScheduleSettle() {
    if (composeOn) {
      if (viewSettleFrame !== null) return;
      viewSettleFrame = requestAnimationFrame(function () {
        viewSettleFrame = null;
        viewSettleNow();
      });
      return;
    }
    if (viewSettleTimer !== null) clearTimeout(viewSettleTimer);
    viewSettleTimer = setTimeout(function () {
      viewSettleTimer = null;
      viewSettleNow();
    }, VIEW_SETTLE_WRITE_MS);
  }

  /**
   * 大きさが変わるときの控え。viewHold と同じだが、**カーソルそのものが見えていれば
   * カーソルを控える。** viewHold は「カーソルの次の字」の箱で見えているかを測るので、
   * 行の終わりにカーソルがあると次の字は次の行にあり、狭い面ではそれが画面の外に
   * 出ている（縦書きの狭い窓で、カーソルが見えているのに画面の先頭を控えて、
   * 戻したらカーソルが画面の外へ出た）。打つ面（textarea）はカーソルの箱を
   * 直接は測れないので、viewHold のまま
   */
  function viewHoldForResize() {
    const anchor = viewHold();
    if (!anchor || anchor.kind === "caret" || !anchor.selection || !composeOn) return anchor;
    try {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return anchor;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return anchor;
      const off = offRect(compose, rect);
      if (off.left !== 0 || off.top !== 0) return anchor;
      return {
        face: anchor.face,
        offset: anchor.selection.start,
        kind: "caret",
        selection: anchor.selection,
        focus: anchor.focus,
      };
    } catch (error) {
      return anchor;
    }
  }

  /** 大きさが変わったときに使う控え。使えなければ、いまの場所を控える */
  function viewResizeAnchor() {
    if (
      viewSettled &&
      viewSettledText === current &&
      viewSettled.face === viewFaceName()
    ) {
      return viewSettled;
    }
    return viewHoldForResize();
  }

  /**
   * 控えた字が見える所へ動かし、2枚あとの描画で控え直しに戻る。
   *
   * **終わりをタイマーで決めない。** 画面の外に置いた窓（画面の自動テスト）では
   * タイマーが大きく遅れ、「変わっている最中」のまま控え直しが止まって、次に大きさが
   * 変わったときに古い場所へ戻した。描画の区切りなら遅れない
   */
  function viewKeepThroughResize(anchor) {
    viewResizing = true;
    const generation = ++viewResizeGeneration;
    if (anchor) {
      // 戻した場所が、作者が次に触るまでの「見ていた場所」。続けて大きさが変わったとき
      // （広げてすぐ狭めた等）も、控え直しを待たずにこれを使う
      viewSettled = anchor;
      viewSettledText = current;
      // 選択と焦点は置き直さない（変換中の字を壊さない）。動かすのはスクロールだけ
      viewScrollTo(anchor);
    }
    requestAnimationFrame(function () {
      // 採寸の予約（scheduleAlignMarks）や書体の読み込みで、組みがもう一度動くことがある
      if (anchor) viewScrollTo(anchor);
      requestAnimationFrame(function () {
        // あとから別の知らせが来ていれば、そちらが終わりを決める
        if (generation !== viewResizeGeneration) return;
        viewResizing = false;
        viewScheduleSettle();
      });
    });
  }

  compose.addEventListener("scroll", viewScheduleSettle);
  write.addEventListener("scroll", viewScheduleSettle);
  document.addEventListener("selectionchange", function () {
    // カーソルが動いたら、前の控えはもう「見ていた場所」ではない。控え直すまでの間に
    // 大きさが変わったら、その場で控える（古い控えへ戻すと、カーソルが画面の外へ出る。
    // 起動直後の控えが残っていて、画面の自動テストで横書きが3回に1回落ちた）。
    // 大きさの変化ではスクロールしか動かさないので、この知らせは作者の操作か、
    // ほかの機能がカーソルを置いたときに来る（どちらも前の控えは古い）
    viewSettled = null;
    viewScheduleSettle();
  });
  window.addEventListener("resize", function () {
    if (viewComposing()) return;
    // 続けて知らせが来る間は、最初に使った控えのまま動かす
    viewKeepThroughResize(viewResizeAnchor());
  });

  /* view-measure:start */
  /*
    字の箱を測る道具。面ごとに測り方が違う。

    - 組んで書く面：本文がDOMにあるので、記法の位置を DOM の位置へ直し、
      範囲の箱を測る（composeNudgeIntoView と同じ）
    - 打つ面（textarea）：中の字の位置は測れない。**同じ組み方の写しの面**を
      一時的に作り、同じだけ転がして字の箱を測る。写しは見えない
      （visibility:hidden）ので、画面はちらつかない。測り終えたら外す
    - 右傍線の入力欄（#rline）：欄が1字ずつ span（data-i が本文の位置）で描くので、
      その span の箱を測る（rlReadBoxes と同じ字の箱）
  */
  function viewMeasure(face) {
    if (!face || face.getClientRects().length === 0) return null;
    const vertical =
      String(getComputedStyle(face).writingMode).indexOf("vertical") === 0;
    if (face === rline) return viewMeasureRline(vertical);
    return face === compose
      ? viewMeasureCompose(vertical)
      : viewMeasureWrite(vertical);
  }

  function viewMeasureRline(vertical) {
    if (!rlSession) return null;
    const length = rlSession.state().text.length;
    return {
      vertical: vertical,
      length: length,
      container: rline,
      rectAt: function (at) {
        if (length === 0) return null;
        const clamped = Math.max(0, Math.min(at, length - 1));
        /*
          改行の字は箱の大きさが0で返る環境がある（rlCaretFromPoint と同じ事情）。
          そのときは手前の字の箱で代える——同じ行（縦書きは列）の終わりなので、
          見えているかの判定も、送る先も変わらない
        */
        for (let i = clamped; i >= 0 && i >= clamped - 2; i--) {
          const span = rlSpanAt(i);
          if (!span) continue;
          const rect = span.getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) return rect;
        }
        return null;
      },
      scrollBy: function (left, top) {
        rline.scrollLeft += left;
        rline.scrollTop += top;
      },
      done: function () {},
    };
  }

  function viewMeasureCompose(vertical) {
    const atoms = composeCurrentAtoms();
    const length = atoms.length === 0 ? 0 : atoms[atoms.length - 1].end;
    return {
      vertical: vertical,
      length: length,
      container: compose,
      rectAt: function (at) {
        if (length === 0) return null;
        const head = composeOffsetToPoint(atoms, Math.max(0, Math.min(at, length)));
        if (!head) return null;
        const range = document.createRange();
        range.setStart(head.node, head.offset);
        // 字1つぶんの箱にする（幅0の箱は、行の頭や空行で測れないことがある）
        if (head.node.nodeType === 3 && head.offset < head.node.nodeValue.length) {
          range.setEnd(head.node, head.offset + 1);
        } else {
          range.setEnd(head.node, head.offset);
        }
        let rect = range.getBoundingClientRect();
        if (!rect || (rect.width === 0 && rect.height === 0)) {
          const host = head.node.nodeType === 1 ? head.node : head.node.parentElement;
          if (!host) return null;
          rect = host.getBoundingClientRect();
        }
        return rect;
      },
      scrollBy: function (left, top) {
        compose.scrollLeft += left;
        compose.scrollTop += top;
      },
      done: function () {},
    };
  }

  /** 写しの面に写す組み方。**折り返し幅が1つでも違うと、別の字を測る** */
  const VIEW_MIRROR_STYLES = [
    "writingMode", "textOrientation", "direction", "fontFamily", "fontSize",
    "fontWeight", "fontStyle", "fontVariant", "fontFeatureSettings", "fontKerning",
    "letterSpacing", "wordSpacing", "lineHeight", "textIndent", "textAlign",
    "textTransform", "whiteSpace", "overflowWrap", "wordBreak", "lineBreak",
    "tabSize", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  ];

  function viewMeasureWrite(vertical) {
    const styles = getComputedStyle(write);
    const mirror = document.createElement("div");
    for (const name of VIEW_MIRROR_STYLES) mirror.style[name] = styles[name];
    mirror.style.position = "absolute";
    mirror.style.left = write.offsetLeft + "px";
    mirror.style.top = write.offsetTop + "px";
    mirror.style.boxSizing = "border-box";
    mirror.style.margin = "0";
    mirror.style.border = "0";
    // スクロールバーのぶんを除いた幅と高さ（alignMarksBox と同じ事情）
    mirror.style.width = write.clientWidth + "px";
    mirror.style.height = write.clientHeight + "px";
    mirror.style.overflow = "hidden";
    mirror.style.visibility = "hidden";
    mirror.style.pointerEvents = "none";
    mirror.setAttribute("aria-hidden", "true");
    const text = write.value;
    const node = document.createTextNode(text);
    mirror.appendChild(node);
    write.parentNode.appendChild(mirror);
    mirror.scrollLeft = write.scrollLeft;
    mirror.scrollTop = write.scrollTop;
    const length = text.length;
    /** 改行の上では幅のある箱が取れない。近くの改行でない字で測る */
    function charAt(at) {
      if (at < length && text[at] !== "\\n") return at;
      if (at > 0 && text[at - 1] !== "\\n") return at - 1;
      let next = at;
      while (next < length && text[next] === "\\n") next++;
      return next < length ? next : -1;
    }
    return {
      vertical: vertical,
      length: length,
      container: mirror,
      rectAt: function (at) {
        const index = charAt(Math.max(0, Math.min(at, length)));
        if (index < 0) return null;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        return range.getBoundingClientRect();
      },
      scrollBy: function (left, top) {
        write.scrollLeft += left;
        write.scrollTop += top;
        mirror.scrollLeft = write.scrollLeft;
        mirror.scrollTop = write.scrollTop;
        // 打つ面を動かしたので、重ね敷きの見えている場所も合わせる
        syncMarksScroll();
      },
      done: function () {
        if (mirror.parentNode) mirror.parentNode.removeChild(mirror);
      },
    };
  }
  /* view-measure:end */

  /**
   * 取り消し・やり直しで戻した所（カーソル）が画面の外なら、見える所まで動かす。見えていれば動かさない
   * （作者 2026-12-27「画像を消去したあと、CTRL+Zで消去を取り消すと、カーソルがスクロールアウトして見失います」）。
   * **取り消し・やり直しのときだけ呼ぶ**：ほかの窓や AI の書き換えで動かすと、読んでいる所から飛ぶ
   */
  function revealUndone() {
    if (composing || settling) return;
    if (rlOn) {
      if (rlSession && !rlSession.isComposing()) rlRevealCaret();
      return;
    }
    if (composeOn) {
      const at = composeSelectionNow();
      if (at) composeNudgeIntoView(at.end);
      return;
    }
    const measure = viewMeasure(write);
    if (!measure) return;
    try {
      const rect = measure.rectAt(write.selectionEnd);
      const off = rect ? offRect(write, rect) : null;
      if (off && (off.left !== 0 || off.top !== 0)) measure.scrollBy(off.left, off.top);
    } finally {
      measure.done();
    }
  }

  /** 変換が確定したあとに、待たせていた書き換えを片づける */
  function flushPending() {
    const text = pending;
    pending = null;
    if (text === null) return;
    // **打った内容のほうを優先する。** 変換している間に外から
    // 書き換えが来たなら、確定した文字を捨てるより送り直すほうがよい
    if (write.value !== current) { send(); return; }
    takeIncoming(text);
    // 待たせていた本文が入ったので、目印も出せるようになったかもしれない
    applyMarksIfMatch();
  }

  /**
   * 打つ面で、ルビ・傍点を入れたあとに選び直したい範囲。**位置は、まだ届いていない本文のもの**
   * （知らせはすぐ、本文は少しまとめてから届く）なので、その本文（指紋 forText）が届くまで待つ。
   * 届く前の本文に当てると、別の字を選んでしまう
   */
  let writeWantSelect = null;

  /**
   * 外からの書き換えを当てる。**カーソルの位置をできるだけ保つ。**
   *
   * 打っていた行の同じ所へ置く（決まりは core/caretFollow.ts。3つの面で同じ）
   */
  function replaceKeepingCaret(text, undoCaret) {
    const before = write.value;
    const start = write.selectionStart;
    const end = write.selectionEnd;
    /*
      **取り消し・やり直しなら、戻した箇所へ置く**（設計書6.25.8。
      作者の実機報告、2026-09-15）。

      下の見比べてずらす形は、**別の窓で前に文字が足された**
      ときには正しい——同じ文字を指し続けるからである。しかし
      **取り消しでは二重に動く**：ブラウザ／VS Code が戻した時点で
      カーソルは既に正しい場所にあり、そこへさらに増減分を足してしまう。

      作者の言葉：「カーソルが復元する箇所より後ろでだけ起きています。
      復元で増えた文字数分、後ろにうごいている印象です」——
      **共通部分より前なら動かないことと、後ろなら増減分を足すことが、
      そのまま観察と一致する。**

      **ファイルの大きさとは関係がない**（100字でも起きた）。
    */
    const place =
      typeof undoCaret === "number"
        ? Math.max(0, Math.min(text.length, undoCaret))
        : null;
    /*
      ルビ・傍点のあとの選び直しは、入れた本文より先に届く（writeWantSelect の説明）。
      待っていた本文が届き、作者がカーソルを動かしていなければ、そこを選ぶ
    */
    const want = writeWantSelect;
    writeWantSelect = null;
    const wanted =
      want !== null && handActs === notationAskedAt && start === want.shownStart && end === want.shownEnd && textHash(text) === want.forText;
    const kept =
      place !== null
        ? { start: place, end: place }
        : wanted
          ? { start: want.start, end: want.end }
          : caretRangeAcross(before, text, start, end);
    /*
      **見ている場所も保つ。** 縦書きでは行が右から左へ並ぶので、
      本文が短くなると左端（＝いちばん新しい行）の位置がずれ、
      値を入れ直しただけで画面が飛ぶ（作者の指摘、2026-08-24）。
    */
    const left = write.scrollLeft;
    const top = write.scrollTop;
    write.value = text;
    try {
      write.setSelectionRange(kept.start, kept.end);
    } catch (e) {
      /* 範囲外なら諦める */
    }
    write.scrollLeft = left;
    write.scrollTop = top;
  }

  function updateCount() {
    // 数え方は拡張機能側に合わせる（ルビの読み仮名は数えない）
    vscode.postMessage({ type: "count", text: write.value });
  }

  /* ── 字数（作者の指示、2026-08-29。置き場所は設計書6.124.4） ─────────────
     上の1行に「◯,◯◯◯字・今日 +◯◯◯」、押すと内訳
     （作品 ◯◯,◯◯◯字／このファイル ◯,◯◯◯字／この話で今日 +◯◯◯字／表示倍率）。

     **数えるのは拡張機能側**（画面は受けて出すだけ）。純／総の設定も
     ルビの扱いも向こうが持っているので、ここで数え直すと食い違う
     ——同じ画面に違う字数が2つ出るのがいちばん困る。 */

  /* counts:start */
  /** このファイルの字数（拡張機能が数えた値） */
  let footFile = null;
  /**
   * 種類ごとの目安（設計書6.109。台本なら「約12分」）。**数えるのは
   * 拡張機能側**で、字数と同じ知らせに乗って届く。小説では届かない
   */
  let footMeasure = "";
  /**
   * 作品の合計。**開いたときと保存したときにしか測らない。**
   * 1打鍵ごとに全話を走査すると、打つ手が止まる。
   */
  let footWorkTotal = null;
  /** その合計を測ったときの、このファイルの字数（差を足すための基準） */
  let footWorkBase = null;
  /** このファイルで今日書いた量（純文字数。マイナスもある） */
  let footToday = null;

  function groupDigits(value) {
    return value.toLocaleString("ja-JP");
  }

  function paintCounts() {
    const parts = [];
    if (footWorkTotal !== null) {
      // 測ったときからの増減を足して見せる。**このファイルの増減しか
      // 分からない**が、いま打っているのはこのファイルなので足りる
      const grown =
        footFile !== null && footWorkBase !== null ? footFile - footWorkBase : 0;
      parts.push("作品 " + groupDigits(footWorkTotal + grown) + "字");
    }
    if (footFile !== null) {
      // 種類ごとの目安（台本の分数など。設計書6.109）は字数のすぐ後ろに添える
      parts.push(
        "このファイル " + groupDigits(footFile) + "字" +
          (footMeasure ? "（" + footMeasure + "）" : "")
      );
    }
    if (footToday !== null) {
      /*
        増えた日は符号を付ける（減った日は数字そのものに − が付く）。
        **「この話で」と断る**——数えているのはこのファイルで今日書いた量で、
        作品全体の今日の量ではない。「今日 0字」の隣に「2日連続で目標に
        届きました」が並ぶと、書いていないのに届いたと読めた（別の話で
        書いた分で届いていた。ノートPCの実機確認、2026-09-25）
      */
      parts.push(
        "この話で今日 " + (footToday > 0 ? "+" : "") + groupDigits(footToday) + "字"
      );
    }
    /*
      **字の拡大率は、字数が届く前から出す**（作者の依頼、2026-10-03）。
      ＋／－やCtrl+ホイールで変えても、いまどれだけ大きくしているかが
      画面のどこにも出ていなかった。字数と違って画面側だけで決まる値なので、
      届くのを待たない。基準は Ctrl+0 で戻る既定の大きさ（＝100%）。
      表題は「表示倍率」（作者の指示、2026-10-03。「字」だけでは何の数字か
      分からなかった）
    */
    parts.push("表示倍率 " + Math.round((size / ${MANUSCRIPT_SIZE_DEFAULT}) * 100) + "%");
    /*
      数を1つずつ span の塊にする（1行に1つ。CSS の #counts > span）。
      塊の間に普通の空白を置くのは、字だけを読んだときに数がつながらないようにするため
    */
    const pieces = [];
    parts.forEach(function (part, index) {
      if (index > 0) pieces.push(document.createTextNode(" "));
      const piece = document.createElement("span");
      piece.textContent = part;
      pieces.push(piece);
    });
    countsLabel.replaceChildren(...pieces);

    /*
      上の1行には、この話の字数と今日の量だけを出す（設計書6.124.4）。
      記録を止めている作者には今日の量が届かない。そのときは「今日」を出さない（0 とも書かない）。
      目標に届いた日は、今日の量を緑にして「✓」を付けるだけ（文は内訳の #cheer）
    */
    const reached = footToday !== null && cheerLabel.textContent !== "";
    const today = document.getElementById("countsToday");
    document.getElementById("countsMain").textContent =
      (footFile !== null ? groupDigits(footFile) + "字" : "字数") + (footToday !== null ? "・" : "");
    today.textContent =
      footToday !== null
        ? "今日 " + (footToday > 0 ? "+" : "") + groupDigits(footToday) + (reached ? " ✓" : "")
        : "";
    if (reached) today.classList.add("reached");
    else today.classList.remove("reached");
  }
  /* counts:end */

  /*
    書く欄へ焦点を入れる所は、外に焦点が無くても入れる。開いた話の焦点が VS Code の側でどこにも入らないことがあり
    （本体の BODY。2027-01-01）、作者がパレットへ移ったのと見分けられない。控えると、打った字がどこにも入らない
  */
  /*
    **打鍵がこの画面に入る間だけ「持っている」と知らせる。** 持っている画面を拡張機能が前に出し直すと、
    焦点がいったん外枠へ移り、その間の打鍵が消える（features/manuscriptEditor.ts の bringManuscriptForward）
  */
  /*
    **焦点が画面の外枠に残っているか。** この画面の知らせは、VS Code の外枠（同じ出どころの親の枠）から届く。
    外枠にも無ければ、作者がコマンドパレットなどへ移っている。そこから取り返すと、パレットが閉じ、
    パレットへ打った字が原稿に入る。確かめられないときも取らない（押し直せば打てる。原稿は汚さない）
  */
  let outerFrame = null;
  const outerHoldsFocus = function (outer) {
    try {
      return Boolean(outer && outer !== window && outer.document.hasFocus());
    } catch (error) {
      return false;
    }
  };
  /*
    **裏に回っている間は、書く欄へ焦点を入れない。** 裏の画面も焦点を取れてしまい、作者が前の画面で打った字が
    この話に入る（2027-01-02）。別のタブ・別の列へ移ったことは画面の中からは分からないので、拡張機能から
    もらう（front）。欄の focus を1か所で包む——入れる所は多く、どれか1つの見張り忘れで字が別の話に入る
  */
  let behind = false;
  let focusWanted = false;
  const holdFocusWhileBehind = function (surface) {
    const native = surface.focus;
    surface.focus = function (options) {
      // 外枠に焦点があれば、VS Code がもうこの画面へ移している（飛ぶ知らせは「前に出た」より先に届くことがある）
      if (behind && !document.hasFocus() && !outerHoldsFocus(outerFrame)) {
        focusWanted = true;
        return;
      }
      focusWanted = false;
      native.call(surface, options);
    };
  };
  holdFocusWhileBehind(write);
  holdFocusWhileBehind(compose);
  holdFocusWhileBehind(document.getElementById("rline"));
  /** 控えていた焦点を、いま出している面へ入れる。作者がほかの欄にいれば触らない */
  const giveWantedFocus = function () {
    if (!focusWanted) return;
    focusWanted = false;
    const surface = rlOn ? rline : composeOn ? compose : write;
    const now = document.activeElement;
    if (now && now !== document.body && now !== surface) return;
    if (rlOn) rlFocus();
    else surface.focus();
  };
  const takeFront = function (on) {
    behind = !on;
    if (on) giveWantedFocus();
  };
  /**
   * 読み込みの終わりに、面へ焦点を入れる。この画面にも外枠にも焦点が無ければ、**まだ前にいるかを訊いてから**入れる
   * ——読み込んでいる間に作者が別のタブへ移っていることがある。前にいれば入れる（焦点がどこにも無い形。控えると
   * 打った字が消える。2027-01-01）
   */
  const enterSurface = function (surface) {
    if (document.hasFocus() || outerHoldsFocus(outerFrame)) {
      if (surface === rline) rlFocus();
      else surface.focus();
      return;
    }
    focusWanted = true;
    vscode.postMessage({ type: "askFront" });
  };
  window.addEventListener("focus", function (event) {
    if (event.target !== window) return;
    // 画面のどこかを押して入ったのなら、押した所のまま
    if (pointerPressing) focusWanted = false;
    else giveWantedFocus();
  });
  const reportPaneFocus = function (on) {
    vscode.postMessage({ type: "paneFocus", on: on });
  };
  window.addEventListener("focus", function (event) {
    if (event.target === window) reportPaneFocus(true);
  });
  window.addEventListener("blur", function (event) {
    if (event.target === window) reportPaneFocus(false);
  });
  if (document.hasFocus()) reportPaneFocus(true);

  /* revealLine:start */
  /*
    ── 飛んだ行の光り（作者の裁定、2026-10-03。設計書6.25.11） ──

    F8 やパネルの行から飛んだあと、**どこへ来たのかが分からない**
    （カーソルの細い線しか無い）。飛んだ行をしばらく塗って見せる。

    **選択では見せない。** 選択は「次に打った字が置き換える範囲」なので、
    行を選んだまま打つとメモの行や本文の1行が消える（0.97.1 まで実際に
    そうなっていた）。塗りは読み上げ・探すと同じく、選択にも取り消しの
    履歴にも触らない層で置く——打つ面は #aloudmarks、組んで書く面は
    CSS Custom Highlight API（novelai-reveal）。

    **打ち始めたら消す。** 打つ面の層は本文の写しなので、字が増えると
    塗りが別の字の上へずれる。組んで書く面も同じ見え方にそろえる。
  */
  /** 光らせておく長さ（ミリ秒）。目で追える長さで、打ち始める前には消える */
  const REVEAL_FLASH_MS = 2500;
  let revealFlashTimer = null;
  /** 打つ面で塗った span。層がまだこちらのものかを確かめるのに使う */
  let revealFlashSpan = null;
  /** 組んで書く面で光らせているか */
  let revealFlashLit = false;
  /**
   * 組んで書く面で枠を付けた行の入れ物。**class しか触らない**——ノードを
   * 足し引きすると記法への直列化がずれる（composeRepaintMemos と同じ決まり）
   */
  let revealFlashLine = null;
  /** 右傍線の入力欄で光らせているか（印は rlShowMark） */
  let revealFlashRline = false;

  /** 右傍線の入力欄で、start〜end をしばらく光らせる */
  function revealFlashRlineOn(start, end) {
    revealFlashClear();
    rlShowMark("rl-reveal", start, end);
    revealFlashRline = true;
    revealFlashTimer = setTimeout(revealFlashClear, REVEAL_FLASH_MS);
  }

  function revealFlashClear() {
    if (
      !revealFlashRline &&
      revealFlashTimer === null &&
      revealFlashSpan === null &&
      !revealFlashLit &&
      revealFlashLine === null
    ) return;
    if (revealFlashTimer !== null) {
      clearTimeout(revealFlashTimer);
      revealFlashTimer = null;
    }
    if (revealFlashRline) {
      revealFlashRline = false;
      rlClearMark("rl-reveal");
    }
    if (revealFlashSpan !== null) {
      // **層が別の塗り（読み上げ・探す）に替わっていたら消さない。**
      // 消すと、読んでいる文や見つけた所の色まで落ちる
      if (revealFlashSpan.parentNode === aloudMarks) aloudClearWriteMark();
      revealFlashSpan = null;
    }
    document.body.classList.remove("revealmark");
    if (revealFlashLine !== null) {
      revealFlashLine.classList.remove("reveal-line");
      revealFlashLine = null;
    }
    if (revealFlashLit) {
      revealFlashLit = false;
      try {
        CSS.highlights.delete("novelai-reveal");
      } catch (error) {
        /* 消せなくても本文は変わらない */
      }
    }
  }

  /* revealScroll:start */
  /*
    ── 飛んだ段落を、まるごと見える所へ転がす（作者の実機確認、2026-10-04） ──
    縦書きで［本文へ］から飛ぶと、段落が2列以上に折り返しているとき、
    **2列目が左端で半分隠れた**。それまでは段落の頭（カーソルの位置）だけを
    見える所へ入れていたので、頭の列が左端ぎりぎりに来ると、続きの列が
    画面の外へ出る。横書きでも、頭の行が下端に来ると続きの行が下に切れる。

    そこで段落の**全体の箱**と**頭の箱**を測り、
    - 全体が入るなら、全体が入るところまで（はみ出しぶんだけ）動かす
    - 入らないなら、**頭を流れの始まりの側**（縦書きは右端・横書きは上端）へ
      寄せる。続きの列（行）は、入るだけ後ろへ並ぶ
    流れと直交する向き（縦書きの上下・横書きの左右）は、頭の箱だけを見る。

    中央へは寄せない（composeNudgeIntoView の但し書きと同じ。飛ぶたびに画面が
    大きく動くと目が付いていけない）。**純粋な関数**にして、転がす量の決め方を
    単体テストで見張る（test/unit/views/manuscriptRevealScroll.test.ts）。
  */
  /** 端からどれだけ内側へ入れるか（offRect と同じ量） */
  const REVEAL_SLACK = 24;

  /**
   * 区間 [a, b] を [lo, hi] に入れるために足す量（スクロール値の増分）。
   * スクロールを d 増やすと、中身は画面の上で -d 動く。
   *
   * @param headHigh 区間が入りきらないとき、頭をどちらの端へ寄せるか。
   *   true＝高いほう（縦書きの右端）／false＝低いほう（横書きの上端）。
   *   headA・headB は頭の箱の区間
   */
  function revealAxisDelta(a, b, lo, hi, headA, headB, headHigh) {
    const slack = REVEAL_SLACK;
    // 入るためにとれる増分の範囲（この間なら全体が見える）
    const least = b - hi;
    const most = a - lo;
    if (least <= most) {
      if (least <= 0 && 0 <= most) return 0;
      // はみ出しぶん＋少しだけ内側へ。内側へ入れすぎて反対側が出ないように留める
      if (least > 0) return Math.min(least + slack, most);
      return Math.max(most - slack, least);
    }
    // 入りきらない：頭を流れの始まりの側へ寄せる
    return headHigh ? headB - (hi - slack) : headA - (lo + slack);
  }

  /**
   * 段落をまるごと見せるために、入れ物のスクロールへ足す量。
   *
   * @param box 入れ物（転がる要素）の箱
   * @param whole 段落の全体の箱
   * @param head 段落の頭（最初の列・行）の箱
   * @param isVertical 縦書きか（列は右から左へ並ぶ）
   * @returns { left, top } scrollLeft・scrollTop へ足す量
   */
  function revealScrollDelta(box, whole, head, isVertical) {
    if (isVertical) {
      return {
        left: revealAxisDelta(
          whole.left, whole.right, box.left, box.right, head.left, head.right, true
        ),
        top: revealAxisDelta(
          head.top, head.bottom, box.top, box.bottom, head.top, head.bottom, false
        ),
      };
    }
    return {
      left: revealAxisDelta(
        head.left, head.right, box.left, box.right, head.left, head.right, false
      ),
      top: revealAxisDelta(
        whole.top, whole.bottom, box.top, box.bottom, head.top, head.bottom, false
      ),
    };
  }
  /* revealScroll:end */

  /**
   * 段落の箱（全体と頭）を測って、入れ物をまるごと見える所へ転がす。
   * 測れなければ false（呼んだ側が別の手で動かす）。
   */
  function revealScrollTo(container, whole, head) {
    if (!whole || (whole.width === 0 && whole.height === 0)) return false;
    const usableHead = head && !(head.width === 0 && head.height === 0) ? head : whole;
    const delta = revealScrollDelta(
      container.getBoundingClientRect(), whole, usableHead, vertical
    );
    if (delta.left !== 0) container.scrollLeft += delta.left;
    if (delta.top !== 0) container.scrollTop += delta.top;
    return true;
  }

  /**
   * 組んで書く面で、start の行（段落）をまるごと見える所へ転がす。
   * 段落の入れ物は compose の直下の子（1行＝1段落）。頭の箱は、段落の中身の
   * 最初の断片（縦書きなら右端の列、横書きなら最初の行）で測る。
   */
  function composeRevealParagraph(start) {
    try {
      const atoms = composeCurrentAtoms();
      const head = composeOffsetToPoint(atoms, start);
      if (!head) return false;
      let line = head.node;
      while (line && line.parentNode !== compose) line = line.parentNode;
      if (!line || !line.getBoundingClientRect) return false;
      const range = document.createRange();
      range.selectNodeContents(line);
      const pieces = range.getClientRects();
      const first = pieces && pieces.length > 0 ? pieces[0] : null;
      return revealScrollTo(compose, line.getBoundingClientRect(), first);
    } catch (error) {
      return false;
    }
  }

  /** 打つ面で、start〜end を光らせて見えるところまで転がす */
  function revealFlashWrite(start, end) {
    const text = write.value;
    while (aloudMarks.firstChild) {
      aloudMarks.removeChild(aloudMarks.firstChild);
    }
    aloudMarks.appendChild(document.createTextNode(text.slice(0, start)));
    const span = document.createElement("span");
    span.className = "mark-reveal";
    span.textContent = text.slice(start, end);
    aloudMarks.appendChild(span);
    aloudMarks.appendChild(document.createTextNode(text.slice(end)));
    revealFlashSpan = span;
    // 層を出してから測る（隠れたままだと位置が0で返る）
    document.body.classList.add("revealmark");
    alignMarksBox();
    syncMarksScroll();
    // 段落をまるごと見せる（revealScroll の但し書き）。空の行など測れなければ頭だけ
    let moved = false;
    try {
      const pieces = span.getClientRects();
      moved = revealScrollTo(
        write,
        span.getBoundingClientRect(),
        pieces && pieces.length > 0 ? pieces[0] : null
      );
    } catch (error) {
      moved = false;
    }
    if (moved) syncMarksScroll();
    else aloudNudgeWriteIntoView(span);
  }

  /** 組んで書く面で、start〜end を光らせる */
  function revealFlashCompose(start, end) {
    try {
      const atoms = composeCurrentAtoms();
      const head = composeOffsetToPoint(atoms, start);
      const tail = composeOffsetToPoint(atoms, end);
      if (!head || !tail) return;
      // 行の入れ物（compose の直下の子）に枠。空の行でも枠は見える
      let line = head.node;
      while (line && line.parentNode !== compose) line = line.parentNode;
      if (line && line.classList) {
        line.classList.add("reveal-line");
        revealFlashLine = line;
      }
      if (!composeHighlightsUsable()) return;
      const range = document.createRange();
      range.setStart(head.node, head.offset);
      range.setEnd(tail.node, tail.offset);
      CSS.highlights.set("novelai-reveal", new Highlight(range));
      revealFlashLit = true;
    } catch (error) {
      /* 光らせられなくても、カーソルは置けている */
    }
  }

  // 2つの面のどちらで打っても消す（面ごとの打鍵の受け口とは別に足す）
  [write, compose].forEach(function (face) {
    face.addEventListener("input", revealFlashClear);
  });

  /** その行（1始まり。拡張機能側の指摘と同じ数え方）の、頭と末尾の位置 */
  function revealLineRange(text, line) {
    const wanted = Math.max(0, (typeof line === "number" ? line : 1) - 1);
    let start = 0;
    for (let seen = 0; seen < wanted; seen++) {
      const at = text.indexOf("\\n", start);
      // 指摘より本文が短いことがある（外で削られたあと）。末尾で止める
      if (at < 0) {
        start = text.length;
        break;
      }
      start = at + 1;
    }
    let end = text.indexOf("\\n", start);
    if (end < 0) end = text.length;
    return { start: start, end: end };
  }

  /**
   * その行を示す（提案パネル・校正・メモパネル・F8 の「飛ぶ」。作者の依頼、2026-08-28）。
   *
   * **カーソルを置くだけで、選ばない**（作者の裁定、2026-10-03）。行の頭に置く。
   * caret が "end" のときだけ行の末尾に置く——メモの行を足した直後
   * （Ctrl+/）は、印のあとから打ち始めるため。どこへ来たかは光りで見せる。
   *
   * 打つ面は**焦点を当て直す**。Chromium は焦点を受け取るときに、カーソルの
   * あるところまで面を転がす。光りを置けたときは、塗った span を測って
   * はみ出しぶんも動かす（探すの findPaint と同じ。縦書き・横書きで式を
   * 分けずに済む）。
   */
  function revealLine(line, caret) {
    /*
      **右傍線の入力欄が出ていれば、その欄で動かす**（設計書6.25.2。2026-12-24）。打つ面は隠れて
      いるので、下の道では焦点もカーソルも移らず、押しても何も起きなかった。位置は、変換中の字を
      確定したあとの本文で数える
    */
    if (rlOn) {
      rlMoveWhenSettled(function () {
        const range = revealLineRange(rlSession.state().text, line);
        rlLandOn(range.start, range.end, caret === "end" ? range.end : range.start);
      });
      return;
    }
    const range = revealLineRange(write.value, line);
    const start = range.start;
    const end = range.end;
    const at = caret === "end" ? end : start;

    revealFlashClear();
    if (composeOn) {
      // 組んで書く面には textarea が無い。**記法の位置は同じ**なので、
      // カーソルの置き直しはこちらの道具（設計書6.34）をそのまま使う
      compose.focus();
      composeRestoreCaret({ start: at, end: at });
      revealFlashCompose(start, end);
      /*
        **選択を置くだけでは、画面が転がらない**（作者の報告、2026-08-29
        「誤字脱字パネルから本文に飛びません」）。打つ面（textarea）は
        焦点を入れ直せばブラウザが選択のところまで送ってくれるが、
        contenteditable ではそれが起きない——カーソルは移っているのに、
        見えている場所は元のままである。**指した行が画面の外なら、
        はみ出したぶんだけ動かす**（中央には寄せない。1行動くたびに画面が
        真ん中まで動くと、目が付いていけない）。
      */
      // 段落をまるごと見せる（revealScroll の但し書き）。測れなければ頭だけ
      if (!composeRevealParagraph(start) && !composeNudgeIntoView(start)) {
        vscode.postMessage({
          type: "log",
          text: "組んで書く：" + line + "行目の位置を測れず、画面を動かせませんでした",
        });
      }
      /*
        **開いた直後は、あとでもう一度転がす**（VS Code 1.147 の画面テスト、2026-11-19）。
        開いていない話へ飛ぶと、行を見せたあとで面の大きさが決まり直し、見えている所が
        1行目へ戻っていた（カーソルは指摘の行にあるのに、画面は動いていない）。面が落ち着いて
        から、カーソルがまだその場所にあるときだけ転がし直す（作者が動かしたら触らない）
      */
      for (const wait of [150, 500]) {
        setTimeout(() => {
          try {
            const now = composeSelectionNow();
            if (now && now.start === at && now.end === at) composeRevealParagraph(start);
          } catch (error) {
            /* 面が閉じた・作り直されたあとは何もしない（本文には触らない） */
          }
        }, wait);
      }
    } else {
      write.focus();
      try {
        write.setSelectionRange(at, at);
      } catch (e) {
        /* 範囲外なら諦める（本文は壊れない） */
      }
      // 焦点を入れ直して、カーソルのところまで転がしてもらう
      if (document.activeElement === write) {
        write.blur();
        write.focus();
      }
      // 読み上げ・探すが層を使っているあいだは借りない（その色を消してしまう）
      if (!aloudOn && !findIsOpen) revealFlashWrite(start, end);
    }
    if (revealFlashSpan !== null || revealFlashLit || revealFlashLine !== null) {
      revealFlashTimer = setTimeout(revealFlashClear, REVEAL_FLASH_MS);
    }
  }
  /* revealLine:end */

  /* menu-clipboard:start */
  /*
    ── 右クリックの「切り取り」「コピー」「貼り付け」（作者の裁定、2026-09-28） ──

    品書きは自前なので、ブラウザの品書きにある3つが無かった。

    **本文を変えるのは、打鍵と同じ道だけ。** 消すのも入れるのも
    execCommand（delete・insertText）で面を変え、その input の知らせが
    いつもの送り（send・composeSend → postEdit）に乗る。届いたかの返事・
    離れる前の送り（6.25.9）もそのまま効き、Ctrl+Z の履歴からも外れない。

    **切り取りは execCommand("cut") を使わない。** Ctrl+X の直し（0.90.2）と
    同じ落とし穴で、切り取りの知らせの最中の delete は入れ子として断られる。
    ここでは「写す（copy）→ 終わってから消す（delete）」を順に呼ぶ。

    **貼り付けは拡張機能にクリップボードを読んでもらう。** 画面の中から
    クリップボードを読むことは許されていない（execCommand("paste") は断られる）。
  */

  /** 品書きを開いた時点の選択（LF空間）。カーソルだけなら start と end が同じ */
  function menuRange() {
    if (composeOn) return composeMenuAt;
    const start = write.selectionStart;
    const end = write.selectionEnd;
    if (typeof start !== "number" || typeof end !== "number") return null;
    return { start: start, end: end };
  }

  /**
   * 面へ焦点を戻し、品書きを開いた時点の選択を置き直す。
   *
   * 品書きを押すと焦点が面から外れる（組んで書く面は選択まで外れる）。
   * 戻さないと、execCommand が面ではないところへ効く。
   */
  function menuRefocus(at) {
    if (composeOn) {
      compose.focus();
      composeRestoreCaret(at);
      return;
    }
    write.focus();
    if (at) write.setSelectionRange(at.start, at.end);
  }

  /** いまの面の本文（貼り付けを待つ間に変わったかを見る） */
  function menuFaceText() {
    return composeOn ? composeTextNow() : write.value;
  }

  /**
   * 画面の中で写す。写せたら true。
   *
   * execCommand("copy") は Ctrl+C と同じ copy の知らせを立てるので、
   * 組んで書く面では同じ3つの形（字・ルビつき・記法）が載る。
   */
  function menuCopyHere(at) {
    if (rlOn) return rlCopyText(menuFaceText().slice(at.start, at.end));
    menuRefocus(at);
    try {
      return document.execCommand("copy") === true;
    } catch (error) {
      return false;
    }
  }

  /** 画面の中で写せなかったときに、拡張機能へ頼む字（字だけ） */
  function menuPlainOf(at) {
    const source = menuFaceText().slice(at.start, at.end);
    return composeOn
      ? composeCopyPayloads(source, composeNotation, composeCopyEmphasis).plain
      : source;
  }

  /** 拡張機能への「写して」の便の番号。返事（clipboardWritten）と突き合わせる */
  let clipboardWriteSeq = 0;

  function menuAskWrite(text) {
    clipboardWriteSeq += 1;
    vscode.postMessage({ type: "clipboardWrite", text: text, id: clipboardWriteSeq });
    return clipboardWriteSeq;
  }

  function menuCopy() {
    const at = menuRange();
    if (!at || at.end <= at.start) return;
    if (menuCopyHere(at)) return;
    const text = menuPlainOf(at);
    if (!text) {
      note.textContent = "選んだところをコピーできませんでした。Ctrl+C を試してください";
      return;
    }
    // コピーだけなら返事を待たない（写せなくても本文は変わらない）
    menuAskWrite(text);
  }

  /** 拡張機能が写し終わるのを待つ長さ。ふだんの往復は0.1秒に満たない */
  const CUT_WAIT_MS = 4000;
  const CUT_FAILED =
    "切り取れませんでした（字は消していません）。" +
    "Ctrl+C のあと Delete キー（Mac は delete）で削除してください";
  /** 拡張機能に写してもらっている切り取り。返事が来るまで消さない */
  let menuCutWanted = null;

  function menuCut() {
    const at = menuRange();
    if (!at || at.end <= at.start) return;
    if (menuCopyHere(at)) {
      // execCommand は写し終えてから戻るので、すぐ消してよい
      menuDeleteRange(at);
      return;
    }
    /*
      **画面の中で写せなかったら、拡張機能が写し終わったと返すまで消さない。**
      写せなかったのに消すと、字がクリップボードにも原稿にも残らない
      （実装ルール1）。返事が来ない・失敗したときは消さずに知らせる。
    */
    const text = menuPlainOf(at);
    if (!text) {
      note.textContent = CUT_FAILED;
      return;
    }
    if (menuCutWanted) clearTimeout(menuCutWanted.timer);
    const id = menuAskWrite(text);
    menuCutWanted = {
      id: id,
      at: at,
      before: menuFaceText(),
      timer: setTimeout(function () {
        if (!menuCutWanted || menuCutWanted.id !== id) return;
        // 待ちが過ぎたら諦める。消していないと知らせた後なので、遅れて届いた返事でも消さない
        menuCutWanted = null;
        note.textContent = CUT_FAILED;
      }, CUT_WAIT_MS),
    };
  }

  /** 拡張機能が写し終わったか（clipboardWritten）。写せていれば、そこで消す */
  function takeClipboardWritten(message) {
    const wanted = menuCutWanted;
    if (!wanted || !message || message.id !== wanted.id) return;
    menuCutWanted = null;
    clearTimeout(wanted.timer);
    // 待つ間に本文が変わっていたら、控えた位置は当てにならない
    if (message.ok !== true || menuFaceText() !== wanted.before) {
      note.textContent = CUT_FAILED;
      return;
    }
    menuDeleteRange(wanted.at);
  }

  /** 写し終わった範囲を消す。消すのは打鍵と同じ道（delete → input の知らせ → 送る） */
  function menuDeleteRange(at) {
    // 校閲中の切り取りは、写すだけにする（6.25.12）
    if (refuseWhileReviewLocked()) return;
    if (rlOn) {
      // 変換が始まっていたら触らない（写すことはできているので、字は消えていない）
      if (rlSession.isComposing()) {
        note.textContent = CUT_FAILED;
        return;
      }
      rlAdoptWrite();
      rlFocus();
      rlSession.select(at.start, at.end);
      rlSession.key("delete");
      return;
    }
    // copy の知らせや待ちの間に選択が外れることがあるので、置き直してから消す
    menuRefocus(at);
    if (composeOn) {
      if (composeTryDelete()) return;
      note.textContent =
        "切り取った文字を削除できませんでした（コピーはできています）。" +
        "Delete キー（Mac は delete）で削除してください";
      return;
    }
    let deleted = false;
    try {
      deleted = document.execCommand("delete") === true;
    } catch (error) {
      deleted = false;
    }
    if (deleted) return;
    // 断られたら直接消す。input の知らせは立たないので、ここで送る
    write.setRangeText("", at.start, at.end, "end");
    send();
  }

  /** 拡張機能にクリップボードを読んでもらっている間の、貼る場所 */
  let menuPasteWanted = null;

  function menuPaste() {
    menuPasteWanted = { at: menuRange(), before: menuFaceText() };
    vscode.postMessage({ type: "clipboardRead" });
  }

  /** 拡張機能が読んだクリップボードの字（clipboardText）を、面へ入れる */
  function takeClipboardText(message) {
    // 右の入力欄の Ctrl+V の受けが頼んだ分（rlTakeClipboardPaste。rline の塊。
    // 塊を切り出して動かす試験では無いので、あるときだけ呼ぶ）
    if (typeof rlTakeClipboardPaste === "function" && rlTakeClipboardPaste(message)) return;
    const wanted = menuPasteWanted;
    menuPasteWanted = null;
    if (!wanted) return;
    // 校閲中は貼らない（setRangeText は readOnly でも入るので、ここで止める。6.25.12）
    if (refuseWhileReviewLocked()) return;
    const text = message && typeof message.text === "string" ? message.text : "";
    if (!text) {
      note.textContent = "クリップボードに貼れる字がありません";
      return;
    }
    /*
      待つ間に本文が変わっていたら、控えた位置は当てにならない。いまのカーソルへ入れる。
      **いま選んでいる字は替えない**——貼り付けを頼んだあとに選んだ語で、貼る字に替えるつもりの
      選びではない（モバイル版で、遅れて入れた空白が選んだ語と替わった。2026-12-11）。
      選びの後ろへ入れる
    */
    let at = menuFaceText() === wanted.before ? wanted.at : null;
    if (!at) {
      const now = composeOn
        ? composeSelectionNow()
        : { start: write.selectionStart, end: write.selectionEnd };
      if (now) at = { start: now.end, end: now.end };
    }
    if (composeOn) {
      if (!at) {
        note.textContent = "貼る場所が分からなくなりました。もう一度貼り付けてください";
        return;
      }
      menuRefocus(at);
      // 平文として入れる（Ctrl+V と同じ入れ方。送るのも同じ）
      composeInsertPlain(text);
      return;
    }
    // textarea の本文はLF空間。CRLF のまま入れると、送る本文の位置がずれる
    const plain = text.split("\\r\\n").join("\\n").split("\\r").join("\\n");
    if (rlOn) {
      rlPasteWhenSettled(plain, wanted);
      return;
    }
    menuRefocus(at);
    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, plain) === true;
    } catch (error) {
      inserted = false;
    }
    if (inserted) return;
    write.setRangeText(plain, write.selectionStart, write.selectionEnd, "end");
    send();
  }
  /* menu-clipboard:end */

  /* ── 右クリック ────────────────────── */
  let menuTerm = null;
  /** いま開いている品書きの出どころ（右クリック／上の列の［校正］）。［校正］を押し直したら閉じるため */
  let menuOwner = "";

  function closeMenu() {
    menu.classList.remove("open");
    menuOwner = "";
    menuTerm = null;
  }

  /**
   * 上の列の［校正］の品書き（作者の判断 2026-11-02）。
   *
   * **命令はキー（Ctrl+Alt+T／P／H／A）と同じもの**を、拡張機能側が押した原稿の
   * 作品・話で呼ぶ（訊き直さない）。誤字脱字はこの話だけ、推敲は範囲を選ぶ窓の
   * 先頭（Enter）が「この話だけ」。表記ゆれは作品の中で揃えるものなので、
   * キーと同じく作品全体を見る（名前でそう言う）。「校正一括実行（この話）」は選んだ校正を
   * この話だけで回す（作者の答え 2026-11-27。作品全体のまとめ実行は詳細メニューに残る）。
   * 右クリックの品書きと同じ箱を使う——見た目も閉じ方（外を押す・Esc）も揃う
   */
  function openProofMenu(anchor) {
    menu.innerHTML = "";
    menuTerm = null;
    menuOwner = "proof";
    function add(label, title, onClick) {
      const item = document.createElement("div");
      item.className = "item";
      item.textContent = label;
      item.title = title;
      item.addEventListener("click", function () {
        closeMenu();
        onClick();
      });
      menu.appendChild(item);
    }
    function run(check) {
      return function () {
        // **先に打ちかけの字とカーソルの行を送る**（キーの道の keyHandOver と同じ）。
        // 送り損ねたまま保存・検知へ進むと、最後に打った字が検知に入らない
        keyHandOver();
        vscode.postMessage({ type: "runProofCheck", check: check });
      };
    }
    add("誤字脱字（この話）", "この話の誤字脱字をAIが探します", run("typos"));
    add("推敲", "範囲を選ぶ窓が出ます。先頭（Enter）が「この話だけ」です", run("proofread"));
    add("表記ゆれ（作品全体）", "作品の中で表記が揺れている語を探します（統一するのは作品全体のため、この話だけには絞りません）", run("notation"));
    add("校正一括実行（この話）", "選んだ校正を順にこの話で実行します", run("suite"));
    const r = document.createElement("div");
    r.className = "rule";
    menu.appendChild(r);
    add("校正・メモパネルを開く", "この話の校正・メモパネルを横に開きます", function () {
      vscode.postMessage({ type: "openMemos" });
    });
    // ボタンの下に出す。狭い窓では面の中へ収める（右クリックと同じ収め方）
    placeMenu(anchor.left, anchor.bottom + 2);
  }

  /**
   * ［出力］の段の［投稿］の品書き（作者の決定 2026-11-08。設計書6.25）。
   *
   * **呼ぶ命令は作品一覧の右クリックと同じ**（core/manuscriptKeys.ts の
   * MANUSCRIPT_POSTING_ACTIONS）。作品と話は、押した原稿のものを拡張機能側が引く。
   * 「コピー（投稿サイト用）」だけは、前の上の列の［コピー］と同じ便で送る
   * ——合本（1ファイルに全話）ではどの話かがカーソルの位置でしか分からない（設計書6.12.1）
   */
  function openPostingMenu(anchor) {
    menu.innerHTML = "";
    menuTerm = null;
    menuOwner = "posting";
    function add(label, title, onClick) {
      const item = document.createElement("div");
      item.className = "item";
      item.textContent = label;
      item.title = title;
      item.addEventListener("click", function () {
        closeMenu();
        onClick();
      });
      menu.appendChild(item);
    }
    function run(action) {
      return function () {
        // **先に打ちかけの字を送る**（［校正］と同じ）。投稿の案内は保存してから
        // 本文を読むので、送り損ねると最後に打った字が投稿欄へ渡らない
        keyHandOver();
        vscode.postMessage({ type: "runPosting", action: action });
      };
    }
    add(
      "投稿ヘルパーへ渡す",
      "この話を投稿する案内を開きます（変換→コピー→投稿ページ→記録）。投稿ヘルパー（ブラウザ拡張）へ渡す形のコピーも選べます",
      run("helper")
    );
    add("コピー（投稿サイト用）", "投稿サイトの記法に直してコピーします", function () {
      vscode.postMessage({ type: "copyForPosting", line: caretLine() });
    });
    const r = document.createElement("div");
    r.className = "rule";
    menu.appendChild(r);
    add(
      "投稿サイト設定",
      "この作品を出すサイト・投稿ページのURL・作品情報を登録します",
      run("settings")
    );
    add(
      "投稿と読者の反応…",
      "新話投稿・順位や読者の反応の記録など、投稿まわりの操作を選びます",
      run("readers")
    );
    placeMenu(anchor.left, anchor.bottom + 2);
  }

  /**
   * 右クリックの「AIに相談」を灰色にする理由（設計書6.120）。null なら押せる。
   * **決めるのは拡張機能側**（AI に届くかの見張り）で、変わったときに aiReach の便で届く
   */
  let aiChatGray = null;

  /**
   * @param emphasisOn 右クリックした所（か選択）に掛かる傍点の範囲。あれば
   *   「傍点付与」の代わりに「傍点消去」を出す
   */
  function openMenu(x, y, term, hasSelection, emphasisOn) {
    menu.innerHTML = "";
    menuOwner = "context";
    menuTerm = term;

    function add(label, onClick, enabled) {
      const item = document.createElement("div");
      item.className = "item" + (enabled === false ? " disabled" : "");
      item.textContent = label;
      if (enabled !== false) {
        item.addEventListener("click", function () {
          closeMenu();
          onClick();
        });
      }
      menu.appendChild(item);
      return item;
    }
    function rule() {
      const r = document.createElement("div");
      r.className = "rule";
      menu.appendChild(r);
    }

    // **先頭は設定資料**（作者の依頼、2026-09-28「設定資料は一番上に上げてください」）。
    // 用語の上で右クリックしたときだけ出る
    if (term) {
      // **用語の名前は出さない**（作者の依頼、2026-08-28
      // 「右クリックで出てくるメニューの一番上に名称はいりません」）。
      // 右クリックした語は本人がいちばんよく分かっているので、
      // 品書きの上から1行ぶん奪うほどの手がかりではない
      add("設定資料を見る", function () {
        vscode.postMessage({ type: "openTerm", id: term.id, kind: term.kind });
      });
      rule();
    }

    // **その次に切り取り・コピー・貼り付け**（作者の裁定、2026-09-28）。
    // ブラウザの品書きと同じ並び。選んでいなければ前の2つは押せない
    add("切り取り", menuCut, hasSelection);
    add("コピー", menuCopy, hasSelection);
    add("貼り付け", menuPaste);
    rule();

    // **編集者モードの柱**（設計書5.6.1.1。作者の指示 2026-11-01）。選んだ所への
    // 直しを、本文に書かず提案として置く。校閲する人がいちばん使うので上に置く
    if (reviewMode) {
      add("修正提案", sendProposeEdit, hasSelection).title =
        "選んだ所の修正案と理由を書いて、作者への提案として置きます（本文は変わりません）";
      rule();
    }

    // **ルビは選んでいなくても押せる。** 選択が無ければ拡張機能側が
    // 直前の漢字のまとまりを拾う（傍点は選んだ範囲そのものに付けるので、
    // 選択が要る）
    // 名前はコマンドの題（「ルビ付与」「傍点付与」）に揃える（作者の裁定、2026-10-03）
    add("ルビ付与", askRuby);
    // **傍点の上では「傍点消去」**（作者の指示、2026-10-03。名前も指示どおり）。
    // 選んでいなくても押せる——右クリックした傍点そのものを外す
    if (emphasisOn) {
      add("傍点消去", function () {
        askEmphasisOff(emphasisOn);
      });
    } else {
      add("傍点付与", askEmphasis, hasSelection);
    }
    rule();
    add("コピー（投稿サイト用）", function () {
      // **品書きから使う行を渡す。** 組んで書く面では、押した瞬間には
      // 選択が外れている（設計書6.12.1）
      //
      // **選んでいれば、その範囲だけ**（作者の裁定、2026-09-21）。
      // 選ばずに押せば、これまでどおり話ぜんぶ。全体は品書きから消さない
      // ——押す場所はメニューとツールバーにもある
      const at = menuSelection();
      vscode.postMessage({
        type: "copyForPosting",
        line: menuCaretLine(),
        start: at ? at.start : -1,
        end: at ? at.end : -1
      });
    }).title =
      // 名前は作品一覧の右クリック・コマンドと揃えてある（2026-10-03）ので、
      // 何を写すかは説明で言う
      "選んだ範囲（選んでいなければこの話ぜんぶ）を、投稿サイトの記法に直してコピーします";
    // **コピー（記法のまま）**（設計書6.12.8）。
    // 普通のコピー（Ctrl+C）は貼り先に合わせて形が変わるので、素の
    // VS Code エディタへ貼ると字だけになる。記法で貼りたいときの逃げ道
    add("コピー（記法のまま）", function () {
      const text = menuSelectedNotation();
      if (!text) return;
      vscode.postMessage({ type: "copyNotation", text: text });
    }, hasSelection);
    // 名前は命令の名前（「AIに相談」）にそろえる（作者の判断 2026-11-02）
    // **AI に届かないときは灰色で押せない**（設計書6.120）。理由はホバーで出す
    const chatItem = add("AIに相談（選んだ所）", function () {
      // 組んで書く面では、品書きを開いた時点の選択を使う。
      // **押した瞬間には選択が消えている**（画面の他所を押すと外れる）ので、
      // textarea のように押されてから読むことができない
      const at = composeOn ? composeMenuAt : null;
      vscode.postMessage({
        type: "chat",
        start: composeOn ? (at ? at.start : -1) : write.selectionStart,
        end: composeOn ? (at ? at.end : -1) : write.selectionEnd,
      });
    }, hasSelection && !aiChatGray);
    if (aiChatGray) chatItem.title = aiChatGray;

    /* ── シーンメモ（設計書6.40.3・6.40.4） ── */
    rule();
    // 名前は命令の題（Ctrl+/ の「ここにメモを追加」）と同じ（作者の判断 2026-11-02）。
    // 「メモ追加」は作品メモ（作品一覧）の名前なので、同じ名前だと取り違える
    add("ここにメモを追加", function () {
      // **カーソル行の「上」に挿す**（設計書6.40.3）。いま書いている行の
      // 下に入ると、続きを打つたびに付箋が押し下げられる。
      // 編集者モードでは、拡張機能側が行を挿さずに提案として置く（設計書5.6.1.1）
      vscode.postMessage({ type: "addMemo", line: menuCaretLine() });
    }).title = reviewMode
      ? "この行への意見を、作者への提案として置きます（本文は変わりません）"
      : "";
    add("校正・メモパネルを開く", function () {
      vscode.postMessage({ type: "openMemos" });
    });
    // 単話プロット（設計書6.36）も「横に資料を開く」項目なので、同じ区切りに置く
    add("単話プロットを開く", function () {
      vscode.postMessage({ type: "openEpisodePlot", line: menuCaretLine() });
    });
${RESUME_WRITING_LABEL ? `
    /* ── 執筆再開の資料（設計書6.36。作者の依頼、2026-09-23） ──
       シーンメモと同じく「横に資料を開く」項目なので、同じ区切りに置く。
       作品は開いている原稿のものを使う（extension.ts の繋ぎが引く） */
    add(${JSON.stringify(RESUME_WRITING_LABEL)}, function () {
      vscode.postMessage({ type: "resumeWriting" });
    });
` : ""}
    placeMenu(x, y);
  }

  /**
   * 品書きの箱を開き、面の中へ収めて置く（右クリックと［校正］で共通）。
   *
   * **縁取りまで面の中に収める**（作者の裁定 2026-11-02「直す」）。幅 400px の窓では面が約 188px と
   * 品書きの最小幅 190px より狭く、左端へ寄せても右の縁取りが外に出ていた。そこで最大幅（と最小幅）を
   * 面の幅から余白を引いた値に合わせ、項目の字は折り返させる（CSS の #menu .item）。
   * 測る前に左上へ戻すのは、前に開いた位置が残っていると、残りの幅で字が折り返したまま測ってしまうため
   */
  function placeMenu(x, y) {
    const room = Math.max(0, document.documentElement.clientWidth - 8);
    menu.style.left = "0px";
    menu.style.top = "0px";
    menu.style.maxWidth = room + "px";
    menu.style.minWidth = Math.min(190, room) + "px";
    menu.classList.add("open");
    const box = menu.getBoundingClientRect();
    const left = Math.min(x, document.documentElement.clientWidth - box.width - 4);
    const top = Math.min(y, window.innerHeight - box.height - 4);
    menu.style.left = Math.max(0, left) + "px";
    menu.style.top = Math.max(0, top) + "px";
  }

  /**
   * 打つ面で、カーソルの位置にある用語。
   *
   * **当たり判定を要素で取れない**（textarea の中に要素は無い）。
   * 右クリックするとカーソルがそこへ移るので、その文字位置から引く。
   */
  function termAtCaret() {
    const at = write.selectionStart;
    if (typeof at !== "number") return null;
    for (const span of termSpans) {
      // 端は含めない。用語の直後で右クリックして隣の資料が開くと分かりにくい
      if (at >= span.start && at < span.end) {
        return { id: span.id, kind: span.kind, name: span.name };
      }
    }
    return null;
  }

  /**
   * 打つ面で、選択範囲に重なる用語（作者の依頼、2026-08-28）。
   *
   * 点（カーソル位置）だけだと、範囲を選んでから右クリックしたときに
   * 選んだ語の資料が引けない。選択があるときは、範囲に重なる最初の
   * 用語を対象にする（選択内の右クリックは選択を保つので、この順で効く）。
   */
  function termInSelection() {
    const start = write.selectionStart;
    const end = write.selectionEnd;
    if (typeof start !== "number" || typeof end !== "number" || end <= start) {
      return null;
    }
    for (const span of termSpans) {
      if (span.start < end && span.end > start) {
        return { id: span.id, kind: span.kind, name: span.name };
      }
    }
    return null;
  }

  function termFrom(target) {
    // 打つ面には要素が無いので、カーソルの位置から引く。
    // 範囲を選んでいれば、範囲に重なる用語を優先する
    if (target === write) return termInSelection() || termAtCaret();
    const el = target && target.closest ? target.closest(".term") : null;
    if (!el) return null;
    return {
      id: el.getAttribute("data-term-id"),
      kind: el.getAttribute("data-term-kind"),
      name: el.getAttribute("data-term-name"),
    };
  }

  document.addEventListener("contextmenu", function (event) {
    if (event.target === menu || menu.contains(event.target)) return;
    event.preventDefault();
    // **選択は、押された時点で読んでおく**（組んで書く面。上の相談・ルビで使う）
    if (composeOn) composeMenuAt = composeSelectionNow();
    /*
      **右の入力欄（設定「変換中の線」＝右）にいる間は、押された字から引く**（2026-12-12 夜
      作者の報告「右クリックで資料が開かない」）。欄にいる間は組んで書く面から出ている
      （composeOn が偽）ので、打つ面の termFrom へ行き、欄の字は textarea でも .term でもなく
      引けなかった。打つ面・組んで書く面は隠れているので、どちらの引き方も当たらない
    */
    const term = rlOn
      ? rlTermFromTarget(event.target)
      : composeOn
      ? composeTermAt(event.clientX, event.clientY)
      : termFrom(event.target);
    // **右クリックそのもので、開いている資料パネルを追従させる**
    // （作者の指示、2026-08-28「右クリックした場合で、すでに設定資料
    // パネルが開いている場合は、該当項目の設定資料を表示」）。
    // パネルが開いていなければ拡張機能側が黙って何もしない——開くのは、
    // 品書きの「設定資料を見る」を押したときだけ
    if (term) {
      vscode.postMessage({ type: "previewTerm", id: term.id, kind: term.kind });
    }
    openMenu(
      event.clientX,
      event.clientY,
      term,
      selectionText().length > 0,
      emphasisAtMenu(event.target)
    );
  });

  /**
   * 右クリックした所の傍点。**組んで書く面では、押された傍点の要素から引く**
   * （右クリックではカーソルが動かないことがあり、選択だけでは傍点の上かが
   * 分からない）。打つ面には要素が無いので、選択かカーソルの位置で見る
   */
  function emphasisAtMenu(target) {
    if (composeOn) {
      const el = target && target.closest ? target.closest(".emphasis") : null;
      if (el) {
        for (const atom of composeCurrentAtoms()) {
          if (atom.kind === "chunk" && atom.node === el) {
            return { start: atom.start, end: atom.end };
          }
        }
      }
      // 傍点の外で右クリックしたときは、選んだ範囲に掛かるときだけ。
      // カーソルが傍点の隣にあるだけで「傍点消去」に変わると、押した所と食い違う
      if (selectionText() === "") return null;
    }
    return emphasisTarget();
  }

  document.addEventListener("click", function (event) {
    if (!menu.contains(event.target)) closeMenu();
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeMenu();
  });

  /* ── カーソルの行（シーンメモ。設計書6.40.4） ────────── */

  /** 本文の位置（LF空間）を、1始まりの行番号へ。読めなければ 0 */
  function lineOfOffset(text, offset) {
    if (typeof offset !== "number" || offset < 0) return 0;
    return text.slice(0, offset).split("\\n").length;
  }

  /** 組んで書く面の本文。**位置を数えたのと同じものから作る** */
  function composeTextNow() {
    let text = "";
    for (const atom of composeCurrentAtoms()) text += atom.text;
    return text;
  }

  /** いまカーソルのある行（1始まり）。読めなければ 0 */
  function caretLine() {
    if (composeOn) {
      const at = composeSelectionNow();
      return at ? lineOfOffset(composeTextNow(), at.start) : 0;
    }
    return lineOfOffset(write.value, write.selectionStart);
  }

  /**
   * 品書きから使う行。
   *
   * **組んで書く面では、品書きを開いた時点の選択を使う。** 押した瞬間には
   * 選択が外れている（contenteditable の選択は画面じゅうで1つしかない）。
   */
  function menuCaretLine() {
    if (composeOn) {
      const at = composeMenuAt || composeSelectionNow();
      return at ? lineOfOffset(composeTextNow(), at.start) : 0;
    }
    return lineOfOffset(write.value, write.selectionStart);
  }

  /**
   * 品書きを開いた時点の選択（LF空間）。選んでいなければ null。
   *
   * **組んで書く面では、押した瞬間には選択が外れている**（設計書6.12.1）。
   * 品書きを開いたときに控えた 「composeMenuAt」 を使う。
   */
  function menuSelection() {
    if (composeOn) {
      const at = composeMenuAt;
      return at && at.end > at.start ? at : null;
    }
    const start = write.selectionStart;
    const end = write.selectionEnd;
    if (typeof start !== "number" || typeof end !== "number") return null;
    return end > start ? { start: start, end: end } : null;
  }

  /** 選んだところを、**記法のまま**取り出す。選んでいなければ空文字 */
  function menuSelectedNotation() {
    const at = menuSelection();
    if (!at) return "";
    // 打つ面の値はもともと記法そのもの。組んで書く面は数え直して取る
    const text = composeOn ? composeTextNow() : write.value;
    return text.slice(at.start, at.end);
  }

  /**
   * 選んだ所への「直しを提案する」を送る（編集者モード。設計書5.6.1.1）。
   *
   * 品書きからは開いた時点の選択を、コマンドからの頼み（fromCommand）では
   * いまの選択を使う。選んでいなければ -1 を送り、拡張機能側が一言出す
   */
  function sendProposeEdit(fromCommand) {
    let at = null;
    if (fromCommand === true) {
      const now = composeOn
        ? composeSelectionNow()
        : { start: write.selectionStart, end: write.selectionEnd };
      at = now && now.end > now.start ? now : null;
    } else {
      at = menuSelection();
    }
    vscode.postMessage({
      type: "proposeEdit",
      start: at ? at.start : -1,
      end: at ? at.end : -1
    });
  }

  /*
    カーソルが動いたことを、横のパネルへ知らせる（設計書6.40.4）。

    **200ミリ秒まとめる。** 打鍵のたびに送ると、パネルは1文字ごとに
    いちばん近い付箋を数え直すことになる。少し遅れて光っても困らない。

    **片方向である。** パネルは受けて光らせるだけで、本文は動かさない
    （本文が動くのは、パネルの行を押したときだけ）。

    **変換中（IME）は数えない**（作者の依頼、2026-09-24）。selectionchange は
    変換中も1字ごとに起き、組んで書く面では打鍵で捨てた位置の一覧を全文から
    数え直すことになる（4万字で重い）。変換中に行は変わらないので、確定の
    あとの知らせ（keyup・selectionchange）で足りる。
  */
  let caretTimer = null;
  let lastCaretLine = 0;
  function notifyCaret() {
    if (caretTimer !== null) return;
    caretTimer = setTimeout(function () {
      caretTimer = null;
      // 変換中は数えない（全文を数え直すと打つ手に効く。設計書6.34.5）
      if (composing || (rlOn && rlSession.isComposing())) return;
      const line = caretLine();
      // 同じ行に居るあいだは送らない（パネルの光る行は変わらない）
      if (line <= 0 || line === lastCaretLine) return;
      lastCaretLine = line;
      vscode.postMessage({ type: "caret", line: line });
    }, 200);
  }
  // textarea と contenteditable で拾える知らせが違うので、両方に付ける
  document.addEventListener("selectionchange", notifyCaret);
  write.addEventListener("click", notifyCaret);
  write.addEventListener("keyup", notifyCaret);
  compose.addEventListener("click", notifyCaret);
  compose.addEventListener("keyup", notifyCaret);

  /* ── ホバーのチップ（作者の依頼、2026-08-28） ── */
  const tip = document.getElementById("tip");
  const TIP_KIND_LABELS = {
    character: "人物",
    location: "場所",
    ability: "能力",
    organization: "組織",
    // 付箋のチップ（設計書6.40.3）。行の中では小さく出ているので、
    // 全文はここで読む
    memo: "メモ",
  };

  /**
   * チップの中身を作って出す。
   *
   * 呼ぶのは組んで書く面（設計書6.34）だけになったが、**組み立てはここに
   * 置いたままにする**——用語の見せ方（名前・種別・紹介の一文）は面が
   * 増えても同じものにしたい。
   */
  function fillTip(name, kind, summary) {
    tip.innerHTML = "";
    const head = document.createElement("div");
    const nameEl = document.createElement("span");
    nameEl.className = "tip-name";
    nameEl.textContent = name || "";
    const kindEl = document.createElement("span");
    kindEl.className = "tip-kind";
    kindEl.textContent = TIP_KIND_LABELS[kind] || "";
    head.appendChild(nameEl);
    head.appendChild(kindEl);
    tip.appendChild(head);
    const body = document.createElement("div");
    // 紹介が無くても名前と種別だけのチップを出す（クリックで資料を開ける）
    body.textContent = summary || "（紹介はまだありません）";
    tip.appendChild(body);
    tip.classList.add("open");
  }

  /** 用語の近くに出し、画面の外へはみ出さないよう収める */
  function placeTip(rect) {
    const box = tip.getBoundingClientRect();
    const left = Math.min(rect.left, window.innerWidth - box.width - 8);
    const below = rect.bottom + 6;
    const top =
      below + box.height > window.innerHeight
        ? rect.top - box.height - 6
        : below;
    tip.style.left = Math.max(4, left) + "px";
    tip.style.top = Math.max(4, top) + "px";
  }

  /* staleUpdate:start */
  /*
    ── 打った字より古い本文は、描き直しに使わない（設計書6.25.9。2026-11-02） ──
    画面の自動テストの揺れを調べて見つかった。字を打った直後に面を押して前へ
    出すと、本体は「表示に戻った」として本文を送り直す（onDidChangeViewState）。
    その本文を読んだのが**打った字の便を当てる前**だと、画面には打つ前の本文が
    届く。画面はそれを外からの変更と見て描き直し、打った字が0.1〜0.2秒消えて
    から戻った（戻る前に打った字は、帯へ回るおそれがあった）。

    本体は update に「その本文を読んだとき、この画面の便を何番まで裁き終えて
    いたか」（handledSeq）を添える。**画面が送った便のうち返事の来ていないものが
    あり、その番号が裁き終えた番号より新しければ、その本文は打った字を知らない。**
    描き直しにも、次の便の元にも使わない。本体の変更が混ざっていても失われない
    ——本体は便を当てるとき、その変更のあとの本文へ打った所だけを当て直し
    （core/screenEditRebase.ts）、当てたあとの本文を改めて送ってくる。

    - 番号が添えられていない update（古い本体）は今までどおり取り込む
    - 返事が全部来ていれば取り込む（拡張機能ホストが起動し直して番号が0へ
      戻っても、そこで固まらない）
    - 最初の1便は必ず取り込む（開いた直後の見た目・控えが添えてある）
  */
  function updateBehindTyping(handledSeq, sentSeq, waiting, firstTaken) {
    if (!firstTaken || !waiting) return false;
    if (typeof handledSeq !== "number") return false;
    return handledSeq < sentSeq;
  }
  /* staleUpdate:end */
  /** 本体の本文を一度でも取り込んだか（最初の1便は門を通さない） */
  let updateTaken = false;

  /* review-lock:start */
  /*
    ── 編集者が校閲中の話（設計書6.25.12。作者の裁定 2026-11-07） ──
    拡張機能が { type: "reviewLock", locked, text } を送ってくる（開いたとき・鍵が届いたとき・
    外れたとき）。帯と赤い枠を出し、字が入らないようにする。カーソルの移動と選択は残す。

    - **面は読み取り専用にしない**（0.141.1。Mac の実機でキャレットが見えなかった）。readOnly の
      textarea も contenteditable="false" の面も、Chromium はキャレットを描かない。読む人が
      どこを見ているか分からなくなるので、**打鍵のほうを止める**：書き換える打鍵（beforeinput）、
      字・改行・消す・Tab のキー（keydown）、貼る・切り取る・落とす。どれも両方の面で、ほかの
      受け口より先に（capture で）止め、下の受け口（自前で入れる composeInsertPlain など）へ行かせない
    - **変換（insertCompositionText）は取り消せない**ので止めない。確定した字は拡張機能へ届き、
      拡張機能が文書へ入れずに本文を送り直す——それで面が元へ戻る（最後の守り。manuscriptEditor.ts の
      applyScreenEdit）。変換を確定する Enter も止めない（止めると変換が壊れる）
    - **変換の途中で鍵が届いたら、確定するまで止めない。** 変換中に止め方を切り替えると、確定前の
      字が消えたり二重に入ったりする（冒頭の注意）。帯と枠だけ先に出す
  */
  const reviewLockBand = document.getElementById("reviewLock");
  const reviewLockText = document.getElementById("reviewLockText");
  const reviewLockSurface = document.getElementById("surface");
  /** いま打鍵を止めているか */
  let reviewLocked = false;
  /** 変換が終わったら当てる状態（null なら待っていない） */
  let reviewLockWanted = null;

  function takeReviewLock(message) {
    const locked = message.locked === true;
    reviewLockText.textContent = locked && typeof message.text === "string" ? message.text : "";
    reviewLockBand.classList.toggle("open", locked);
    reviewLockSurface.classList.toggle("review-locked", locked);
    if (!locked) reviewLockBand.classList.remove("flash");
    if (composing) {
      reviewLockWanted = locked;
      return;
    }
    setReviewLocked(locked);
  }

  function setReviewLocked(locked) {
    reviewLockWanted = null;
    // 名前を変えている間（renameHold）は、校閲の状態が変わっても止めたままにする
    reviewLocked = locked || renameHeld;
  }

  /*
    ── 名前を変える間だけ、打つのを止める（設計書6.69「記事の題をファイル名へ」） ──
    名前を変えると面が新しい名前のものに替わる。その間に打った字は古い名前の文書へ入り、あとで
    保存すると同じ話が2つのファイルに割れる。校閲中と同じ止め方（打鍵を止め、カーソルは残す）を
    帯を出さずに使う。変換中は止めない（変換が壊れる）。拡張機能は少し待って頼み直す
  */
  let renameHeld = false;
  let renameHoldTimer = null;
  /** 止めている間に保存を押したか */
  let renameSaveAsked = false;
  /** そのとき押したのが［保存・同期］か */
  let renameSyncAsked = false;
  /** 頼んだ拡張機能が返事をしないまま消えても、打てないままにしない */
  const RENAME_HOLD_MAX_MS = 15000;

  function takeRenameHold(message) {
    if (message.on !== true) {
      releaseRenameHold();
      return;
    }
    if (composing || (rlOn && rlSession.isComposing())) {
      vscode.postMessage({ type: "renameHeld", id: message.id, ok: false });
      return;
    }
    const anchor = viewHold();
    flushUnsent("ファイル名を変える");
    renameHeld = true;
    setReviewLocked(reviewLockBand.classList.contains("open"));
    if (renameHoldTimer !== null) clearTimeout(renameHoldTimer);
    renameHoldTimer = setTimeout(releaseRenameHold, RENAME_HOLD_MAX_MS);
    vscode.postMessage({ type: "renameHeld", id: message.id, ok: true, anchor: anchor });
  }

  function releaseRenameHold() {
    if (renameHoldTimer !== null) clearTimeout(renameHoldTimer);
    renameHoldTimer = null;
    renameHeld = false;
    setReviewLocked(reviewLockBand.classList.contains("open"));
    // 押された保存を捨てない。上限で戻した道でも頼む——名前がもう変わっていれば、拡張機能が
    // 新しい名前のほうを保存する。拡張機能が居なければ、保存できていないと本文の下に出る
    if (!renameSaveAsked) return;
    renameSaveAsked = false;
    const wantSync = renameSyncAsked;
    renameSyncAsked = false;
    askSave(wantSync);
  }

  /** 変換が終わったあとに、待たせていた状態を当てる（確定ぶんの input を待つため1周まわす） */
  function settleReviewLock() {
    if (reviewLockWanted === null || composing) return;
    setReviewLocked(reviewLockWanted);
  }
  /*
    受け口は reviewListen で張る。ほかの受け口（compositionend・beforeinput の本体）を
    文字列で切り出して確かめるテストがあり、同じ書き方の受け口が先に来ると取り違えるため
  */
  function reviewListen(owner, type, fn, capture) {
    owner.addEventListener(type, fn, capture === true);
  }
  reviewListen(write, "compositionend", function () {
    setTimeout(settleReviewLock, 0);
  });
  reviewListen(compose, "compositionend", function () {
    setTimeout(settleReviewLock, 0);
  });

  /** 打とうとしたときに帯を一度光らせる（光らせ直すため、印を外して描き直させてから付ける） */
  function flashReviewLock() {
    if (!reviewLockBand.classList.contains("open")) return;
    reviewLockBand.classList.remove("flash");
    void reviewLockBand.offsetWidth;
    reviewLockBand.classList.add("flash");
  }

  /** 校閲中で、この打鍵を止めるか（止めるなら帯を光らせて true） */
  function refuseWhileReviewLocked() {
    settleReviewLock();
    if (!reviewLocked) return false;
    flashReviewLock();
    return true;
  }

  /** 字を打つキーか（カーソルの移動・選択・写すは通す） */
  function reviewTypingKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    const key = event.key || "";
    if (key === "Process") return true;
    if (key === "Enter" || key === "Backspace" || key === "Delete" || key === "Tab") return true;
    return key.length === 1;
  }

  /** 止めた打鍵を、ほかの受け口へも行かせない */
  function reviewSwallow(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  for (const face of [write, compose]) {
    reviewListen(face, "keydown", function (event) {
      if (!reviewTypingKey(event)) return;
      if (!refuseWhileReviewLocked()) return;
      /*
        変換の途中のキー（確定の Enter など）と、変換を始めるキー（Process）は止めない。
        止めると変換が壊れる。確定した字は拡張機能が戻す
      */
      if (event.isComposing || composing || event.key === "Process") return;
      reviewSwallow(event);
    }, true);
    reviewListen(face, "beforeinput", function (event) {
      if (!refuseWhileReviewLocked()) return;
      // 取り消せない打鍵（変換の字）は、ふだんどおり通す。拡張機能が送り直して戻す
      if (!event.cancelable) return;
      // 下の受け口（傍点の語の中へ自前で入れる composeTypeIntoChunk など）まで行かせない
      reviewSwallow(event);
    }, true);
    // 貼る・切り取る・落とすは、組んで書く面では自前の受け口が字を入れる（beforeinput を通らない）
    for (const type of ["paste", "cut", "drop"]) {
      reviewListen(face, type, function (event) {
        if (!refuseWhileReviewLocked()) return;
        reviewSwallow(event);
      }, true);
    }
  }

  reviewLockBand.addEventListener("animationend", function () {
    reviewLockBand.classList.remove("flash");
  });
  document.getElementById("reviewLockRevoke").addEventListener("click", function () {
    vscode.postMessage({ type: "revokeEditorAccess" });
  });
  /* review-lock:end */

  /* ── 拡張機能からの知らせ ──────────── */
  window.addEventListener("message", function (event) {
    const message = event.data;
    if (event.source) outerFrame = event.source;
    // 何か届けば、拡張機能はつながっている（2段目の案内の出し分け。hostSilent）
    hearFromHost();
    // 右クリックの AI の項目の状態（設計書6.120）。次に品書きを開いたときに効く
    if (message.type === "aiReach") {
      aiChatGray = typeof message.chat === "string" ? message.chat : null;
      return;
    }
    if (
      message.type === "update" &&
      updateBehindTyping(message.handledSeq, editSeq, unconfirmed !== null, updateTaken)
    ) {
      /*
        打った字の便より古い本文。**current も元も動かさずに捨てる**（current を
        古い本文にすると、焦点が外れたときの送りが「原稿と違う」と誤って記録する）。
        本文は書かない（字数と番号だけ）
      */
      vscode.postMessage({
        type: "log",
        text:
          "原稿エディタ：打った字の便（" + editSeq + "）を当てる前の本文（" +
          (typeof message.text === "string" ? message.text.length : 0) +
          "字、便" + message.handledSeq + "まで）が届いたので、描き直しに使いませんでした",
      });
      return;
    }
    if (message.type === "front") {
      takeFront(message.on);
      return;
    }
    if (message.type === "update") {
      if (typeof message.front === "boolean") takeFront(message.front);
      updateTaken = true;
      incomingHasAllEdits = holdsAllEdits(message.handledSeq, editSeq);
      keepRefusedText(message.text);
      /*
        **開くときの見た目を当てる**（設計書6.25.5）。
        向き・大きさ・面の決め方は拡張機能側（core/manuscriptAppearance.ts）
        にあり、ここは決まった結果を当てるだけ——規則の写しを持たない。

        **組んで書くを開く前に当てる**（下の composeWanted）。あとに置くと、
        引き継いだ面の指定が1拍遅れて効き、開いた直後に面が入れ替わる。
      */
      if (message.initialAppearance && !appearanceApplied) {
        appearanceApplied = true;
        vertical = message.initialAppearance.vertical;
        size = message.initialAppearance.size;
        // 組んで書くは本文が届いてから開く決まりなので、望みだけ立てる
        composeWanted = message.initialAppearance.compose;
        paint();
        // **当てた見た目は、この原稿の覚えにする**（前の話から引き継いだ
        // ときも、以後はその原稿が覚えている値として扱う）
        remember();
      }
      current = message.text;
      /*
        **作品のメモの印も、組み立てるより先に受け取る**（設計書6.40.8）。切り替えたあとは
        本文が同じでも送られてくるので、組んである行の印だけを付け直す
      */
      if (message.memoMarkers) {
        const changedMarkers = JSON.stringify(message.memoMarkers) !== JSON.stringify(MEMO_MARKERS);
        MEMO_MARKERS = message.memoMarkers;
        if (changedMarkers && composeOn) composeRepaintMemos();
        if (changedMarkers && rlOn) rlRender(true);
      }
      /*
        **記法は、組み立てるより先に受け取る**（設計書6.12）。
        .txt は投稿サイトの記法（｜漢字《かんじ》）で書かれているので、
        取り違えると記法が生のまま出るか、平文が記法として畳まれる。
      */
      const notation =
        typeof message.notation === "string" ? message.notation : "curly";
      const notationChanged = notation !== composeNotation;
      composeNotation = notation;
      // 写すときの傍点の書き方（届かなければ前の値のまま）
      if (message.copyEmphasis === "kakuyomu" || message.copyEmphasis === "narou") {
        composeCopyEmphasis = message.copyEmphasis;
      }
      /*
        **取り消し・やり直しで戻ったときは、置く場所が添えてある**
        （設計書6.25.8）。添えてあれば差分からずらすのをやめ、そこへ置く
        ——**取り消しは「外からの書き換え」ではない。** 戻した箇所へ
        カーソルが行くのが、ふつうのエディタと同じ振る舞いである。
      */
      const undoCaret =
        typeof message.undoCaret === "number" && undoCaretFits() ? message.undoCaret : null;
      if (composeOn) {
        // 記法そのものが変わったときは、本文が同じでも組み直す
        // （面を開いたまま原稿の種類が変わるのは稀だが、変わったら組みも変わる）
        if (notationChanged) {
          composeApplyText(message.text);
          // 届いた本文で組み直した（次の便の元。設計書6.25.9）
          setEditBase(message.text);
        } else composeTakeIncoming(message.text, undoCaret);
      } else if (rlOn) rlTakeIncoming(message.text, undoCaret);
      else takeIncoming(message.text, undoCaret);
      if (undoCaret !== null) revealUndone();
      /*
        **設定「変換中の線」を受け取り、入力欄を選び直す**（設計書6.25.2）。本文を当てたあとに
        見る——右の入力欄は打つ面の値から始めるので。組んで書くを開く前に見る——右の入力欄へ
        入るなら、組んで書くは開かずに望みだけ残す（rlEnter）。左のままなら何もしない
      */
      if (typeof message.compositionLine === "string") rlSetting = message.compositionLine;
      rlRefresh();
      // 覚えていた「組んで書く」は、本文が届いてから開く。
      // **一度きりにする**——安全弁で断られたときに、届くたび試し直さない
      // 右傍線の入力欄にいる間は開かない（望みは残し、出るときに開く。設計書6.25.2）
      if (composeWanted && !composeOn && !rlOn) {
        composeWanted = false;
        composeEnter();
      }
      /*
        **前回、原稿に入らなかった字の控えを見る**（設計書6.25.9）。
        面を組み終えてから見る——［戻す］は組んだ面へ当てるので、面が
        決まる前に案内を出すと、押した先がまだ無いことがある
      */
      rescueTakeUpdate(message);
      if (typeof message.marks === "string") {
        latestMarks = { forText: message.text, html: message.marks };
        applyMarksIfMatch();
        // 本文が伸び縮みするとスクロールバーが出入りする。
        // **当てられなかったときにも測り直す**（次に出すときのため）
        scheduleAlignMarks();
      }
      if (message.findingLines) {
        showFindingLinesState(message.findingLines.shown);
        plTake(message.text, message.findingLines.lines);
      }
      if (Array.isArray(message.terms)) {
        termSpans = message.terms;
        /*
          **どの本文に対する位置なのかを覚えておく**（組んで書く面の色付け）。
          打った直後は本文のほうが先に進んでいるので、そのまま色を置くと
          1文字ずれた場所が塗られる。打つ面の目印（applyMarksIfMatch）と
          同じ考え方で、一致するときだけ出す
        */
        termsForText = message.text;
        composeScheduleHighlight();
        // 右の入力欄（設定「変換中の線」＝右）にも置く。自分が送った本文の返事では欄を
        // 描き直さないので、用語の便で置き直さないと、打ったあと色が消えたままになる
        rlScheduleHighlight();
      }
      if (typeof message.fontFamily === "string") {
        /*
          **書体が変わったときだけ、見ていた場所を控えて戻す**（view-anchor）。
          書体の名前は本文が届くたびに添えてくるので、同じなら何もしない
          ——打鍵のたびに画面を動かすことになる。最初の1回（まだ何も
          当てていない）は開いたところなので、戻す場所が無い。
          **空は「既定へ戻した」**。変数ごと外さないと、前に選んだ書体が
          開き直すまで残る。選んだ人の行間は今までの値、既定は CSS の既定
          （設計書6.25.3）
        */
        const fontChanged =
          viewFontApplied !== null && viewFontApplied !== message.fontFamily;
        const anchor = fontChanged ? viewTakeFontPress() : null;
        viewFontApplied = message.fontFamily;
        if (message.fontFamily) {
          document.documentElement.style.setProperty(
            "--novelai-font",
            message.fontFamily
          );
          document.documentElement.style.setProperty("--novelai-line", "${CHOSEN_FONT_LINE_HEIGHT}");
        } else {
          document.documentElement.style.removeProperty("--novelai-font");
          document.documentElement.style.removeProperty("--novelai-line");
        }
        if (anchor) viewRestore(anchor);
      }
      /* **印（ダッシュ・三点リーダ）の書体は別に受ける**（設計書6.34）。
         空で届くことがある（既定にまかせる設定）ので、そのときは変数ごと
         外す——残したままにすると、前の書体が印にだけ残り続ける */
      if (typeof message.markFontFamily === "string") {
        if (message.markFontFamily) {
          document.documentElement.style.setProperty(
            "--novelai-mark-font",
            message.markFontFamily
          );
        } else {
          document.documentElement.style.removeProperty("--novelai-mark-font");
        }
      }
      if (typeof message.rlineBarFontFamily === "string") {
        if (message.rlineBarFontFamily) {
          document.documentElement.style.setProperty("--novelai-rline-bar-font", message.rlineBarFontFamily);
        } else {
          document.documentElement.style.removeProperty("--novelai-rline-bar-font");
        }
      }
      if (message.colors) {
        for (const key of Object.keys(message.colors)) {
          document.documentElement.style.setProperty(
            "--novelai-" + key,
            message.colors[key]
          );
        }
      }
      document.body.classList.toggle("plain", message.hasTerms === false);
      // 編集者モードか（右クリックの出し分けだけに使う。設計書5.6.1.1）
      if (typeof message.editorMode === "boolean") reviewMode = message.editorMode;
      // 設定資料を書き換えるのは作者の操作（設計書5.6）。編集者モードでは出さない（命令の側でも断る）
      const extractEpisodeButton = document.getElementById("extractEpisode");
      if (extractEpisodeButton) extractEpisodeButton.hidden = reviewMode;
      // 音声に書き出すのは作者の機能（設計書6.42.4）。編集者モードでは出さない（拡張機能の側でも断る）
      const voiceExportButton = document.getElementById("aloudVoiceExport");
      if (voiceExportButton) voiceExportButton.hidden = reviewMode;
      // ［出力］の同じボタン。ブラウザ版で隠してあるもの（initial の hidden）を編集者モードの解除で出さない
      const voiceExportTrayButton = document.getElementById("exportVoice");
      if (voiceExportTrayButton) voiceExportTrayButton.hidden = reviewMode || ${JSON.stringify(options.canRunProcesses === false)};
      if (typeof message.noteFace === "string") {
        const faceButton = document.getElementById("noteFace");
        faceButton.textContent = message.noteFace === "plain" ? "ふつうの原稿の画面で書く" : "note の画面で書く";
        faceButton.hidden = message.noteFace === "none";
        document.getElementById("noteFaceSep").hidden = faceButton.hidden;
      }
      /* ── SNS記事のnote風（設計書6.69） ── */
      if (typeof message.noteLike === "boolean" && message.noteLike !== noteLike) {
        noteLike = message.noteLike;
        // SNS記事でなくなったら、確かめる面は閉じる（開いたままにしない）
        if (!noteLike) notePv = false;
        paint();
      }
      if (typeof message.notePreview === "string") {
        /*
          **紙面の入れ物は画面側で被せる。** 中身（かたまりの並び）を
          組むのは core/notePreview.ts で、そちらは「noteに貼ったときの
          見た目」だけを知っていればよい。
        */
        notepv.innerHTML =
          '<div class="note-page">' + message.notePreview + "</div>";
      }
      /* ── 読み上げ（設計書6.42） ── */
      if (typeof message.readAloudRate === "number") {
        aloudApplyRate(message.readAloudRate);
      }
      // 覚えている声は、こちらがまだ何も持っていないときだけ受け取る
      // （作者がその場で選び直したものを、あとから来た update で戻さない）
      if (
        aloudVoiceName === null &&
        typeof message.readAloudVoice === "string"
      ) {
        aloudVoiceName = message.readAloudVoice;
        aloudPaintVoices();
      }
      // 人物の声（設計書6.42.3）。使えるかは毎回、覚えている選択は最初の1回だけ受ける
      if (message.voiceEngine && typeof message.voiceEngine === "object") {
        voiceTakeUsable(message.voiceEngine, message.readAloudEngine);
      }
      /*
        **本文が変わったら、計画を取り直す。** 位置が動いたまま読み続けると、
        光る場所が本文とずれる（「引っかかった」でメモの行が1つ増えるのも、
        ここで吸収される）。

        **読み始めを待っている間（aloudStartAt）も取り直す。** 頼んでから
        返るまでに打つと、届いた計画は長さが合わずに捨てられる。ここで
        頼み直さないと、押したのに読み始めないまま終わる。

        **本文が前に頼んだときと同じなら、読んでいる最中は取り直さない**
        （2026-11-08）。ほかのパネルを押す・面が前から外れるだけでも本文は
        送り直される（拡張機能の onDidChangeViewState）。そのたびに取り直すと、
        人物の声は今の文の頭から鳴らし直す（aloudTakePlan の末尾）ので、
        読みが巻き戻っていた。
      */
      if (aloudStartAt !== null || (aloudOn && aloudTextNow() !== aloudPlannedText)) aloudAskPlan();
    } else if (message.type === "reviewLock") {
      // 編集者が校閲中か（設計書6.25.12）。帯・赤い枠・読むだけを切り替える
      takeReviewLock(message);
    } else if (message.type === "editApplied") {
      // 送った便が文書へ入ったか（設計書6.25.9）
      takeEditApplied(message);
      // 「届いていません」の赤字を、届いた返事で下ろす（［保存］。設計書6.25.9）
      takeSaveMessage(message);
    } else if (
      message.type === "saveAccepted" || message.type === "saveResult" ||
      message.type === "docState" || message.type === "syncTarget"
    ) {
      // ［保存］の受付と結果・文書に未保存があるか（設計書6.25.9・6.124.4）
      takeSaveMessage(message);
    } else if (message.type === "renameHold") {
      takeRenameHold(message);
    } else if (message.type === "restorePlace") {
      takeRestorePlace(message.anchor);
    } else if (message.type === "reopenAccepted" || message.type === "reopenResult") {
      // ［開き直す］の返事（設計書6.25.9）
      takeReopenReply(message);
    } else if (message.type === "clipboardText") {
      // 右クリックの「貼り付け」で頼んだクリップボードの字
      takeClipboardText(message);
    } else if (message.type === "clipboardWritten") {
      // 右クリックの「切り取り」で、拡張機能に写してもらった返事
      takeClipboardWritten(message);
    } else if (message.type === "readingPlan") {
      aloudTakePlan(message);
    } else if (message.type === "readingMarkSkipped") {
      aloudTakeMarkSkipped();
    } else if (message.type === "readingDictionaryStatus") {
      aloudDictTakeStatus(message);
    } else if (message.type === "useOsVoice") {
      voiceUseOsVoice();
    } else if (message.type === "useOtherEngine") {
      voiceUseOtherEngine(message.engine);
    } else if (message.type === "voiceAudio") {
      voiceTakeAudio(message);
    } else if (message.type === "voiceCastStatus") {
      voiceTakeCastStatus(message);
    } else if (message.type === "showReading") {
      // 詳細メニューの「原稿を読み上げる」。**列を出すだけ**（設計書6.42）
      aloudOpenRow();
    } else if (message.type === "count") {
      // 上の［字数］と、内訳の「このファイル」が使う
      if (typeof message.value === "number") {
        footFile = message.value;
        footMeasure = typeof message.measure === "string" ? message.measure : "";
        paintCounts();
      }
    } else if (message.type === "counts") {
      // 作品の合計と「今日この話で書いた量」。開いたときと保存したときに届く
      if (typeof message.workTotal === "number") {
        footWorkTotal = message.workTotal;
        footWorkBase =
          typeof message.fileAtBase === "number" ? message.fileAtBase : footFile;
      }
      // 記録を止めている作者には届かない。そのときは出さない（0と書かない）
      footToday = typeof message.today === "number" ? message.today : null;
      // 届いた日だけ一言が来る。来なければ消す（日が替われば出ない）
      cheerLabel.textContent = typeof message.cheer === "string" ? message.cheer : "";
      paintCounts();
    } else if (message.type === "applyAppearance") {
      /*
        **前の話から持って来た見た目を当てる**（設計書6.25.5）。
        開くときの initialAppearance は立ち上がりに1回しか取れないので、
        既に開いている画面にはこちらから送ってもらう。規則は持たない
        ——決めるのは拡張機能側で、ここは当てるだけである。
      */
      vertical = message.appearance.vertical;
      size = message.appearance.size;
      paint();
      // 右傍線の入力欄にいる間は、組んで書くの望みだけ受け取る（出るときに当てる。設計書6.25.2）
      if (rlOn) composeWanted = message.appearance.compose === true;
      else if (message.appearance.compose && !composeOn) composeEnter();
      else if (!message.appearance.compose && composeOn) composeLeave();
      rlRefresh();
      // 当てた見た目は、この原稿の覚えにする（開き直しても残す）
      remember();
    } else if (message.type === "ownDirection") {
      ownDirection = message.on === true;
      // 見た目は変わらないので、控えだけを書く（拡張機能へは知らせない）
      vscode.setState(Object.assign({}, vscode.getState() || {}, { vertical: vertical, ownDirection: ownDirection }));
    } else if (message.type === "askNotation") {
      /*
        **本体のキー割り当て（傍点の Ctrl+Alt+K）から届く頼み**（設計書6.25.10）。
        選んでいる語はこの画面にしか無いので、キーの道（keyNotation：
        選んでいなければ一言出す）を通して、右クリックと同じ頼みを送る。
        変換中は触らない（キーの受け口と同じ決まり）
      */
      if (composing) return;
      keyNotation(message.kind === "ruby" ? "ruby" : "emphasis");
    } else if (message.type === "askProposeEdit") {
      // コマンド「直しを提案する」から届く頼み（選んでいる所はこの画面にしか無い）
      sendProposeEdit(true);
    } else if (message.type === "takeFocus") {
      // 前に出したのに、焦点が外枠に残った・本文の欄だけ外れた（bringManuscriptForward）。どこかの欄に
      // 入っていれば触らない。カーソルは動かさない
      const was = document.activeElement;
      const nowhere = !was || was === document.body;
      const away = !document.hasFocus();
      if (away && !outerHoldsFocus(event.source)) {
        vscode.postMessage({ type: "log", text: "原稿エディタ：前に出したあと、焦点は画面の外へ移っていたので、そのままにしました" });
      } else if (nowhere || away) {
        vscode.postMessage({ type: "log", text: "原稿エディタ：前に出したあと、焦点が本文に戻っていなかったので戻しました" });
        const back = nowhere ? (rlOn ? rline : composeOn ? compose : write) : was;
        if (back === rline) rlFocus();
        else back.focus();
      }
    } else if (message.type === "findingLines") {
      // 指摘が変わった・入り切りした（本文は替えない。数えた本文は、線をずらす元にだけ使う）
      showFindingLinesState(message.shown);
      plTake(message.text, message.lines);
    } else if (message.type === "revealLine") {
      revealLine(message.line, message.caret);
    } else if (message.type === "select" && !notationSelectFits(message)) {
      // 頼んだあとに作者が押した・打った・ほかの語で頼んだ。置いたカーソルのほうを保つ（handActs の説明）
      composeWantSelect = null;
      composeWantSelectShown = null;
      writeWantSelect = null;
      vscode.postMessage({ type: "log", text: "原稿エディタ：ルビ・傍点のあとの選び直しは、先にカーソルが動いていたので当てませんでした" });
    } else if (message.type === "select" && composeOn) {
      /*
        ルビを入れたあと、入れた場所を選び直す（組んで書く面）。
        **組み直しはこのあとに届く**（文書の書き換えが返ってくるのは少し先）
        ので、覚えておいて、その本文（forText）で組み直したあとに当てる。届く前の本文に当てると、
        別の字を選んでしまう（writeWantSelect と同じ）
      */
      composeWantSelect = { start: message.start, end: message.end, forText: message.forText };
      if (textHash(composeDomToNotation(compose)) === message.forText) composeRestoreCaret(composeWantSelect);
      // 当てた直後の選択を覚える（組み直すまでに作者が動かしたかを見分ける。composeApplyText）
      composeWantSelectShown = composeSelectionNow();
    } else if (message.type === "select" && rlOn) {
      /*
        右傍線の入力欄でも、入れた場所を選び直す。本文がまだなら、届いたときに当てる
        （rlTakeIncoming。それまでに作者が動かした・打ったら当てない）
      */
      rlWantSelect = {
        start: message.start, end: message.end, forText: message.forText, shown: rlSession.state(),
      };
      rlApplyWantSelect();
    } else if (message.type === "select") {
      // ルビを入れたあと、入れた場所を選び直す
      write.focus();
      if (textHash(write.value) === message.forText) {
        try { write.setSelectionRange(message.start, message.end); } catch (e) { /* 範囲外 */ }
      } else {
        writeWantSelect = {
          start: message.start, end: message.end, forText: message.forText,
          shownStart: write.selectionStart, shownEnd: write.selectionEnd,
        };
      }
    }
  });

  /* ══ 組んで書く（実験。設計書6.34） ══════════════════════ */

  /**
   * 打つ面そのものに、ルビ・傍点が組まれて出る面。
   *
   * **いちばん危ないのは DOM→記法の直列化である。** ここが1文字でも
   * ずれると本文が壊れるので、
   *
   * 1. 面に入るとき、**記法→DOM→記法 が元の本文と一致するか**を確かめる
   *    （一致しなければ入らない）
   * 2. 貼り付けは**平文だけ**（外のHTMLが入ると直列化が壊れる）
   * 3. 用語の色付けは **CSS Custom Highlight API**（DOMを書き換えない）
   *
   * を守る。**取り消し（Ctrl+Z）はブラウザ任せ**——自分の入力では組み直さ
   * ないので素の履歴が効くはずで、**これが実験の検証項目**である。
   */

  /** 品書きを開いた時点の選択（押した瞬間には外れているので、先に読む） */
  let composeMenuAt = null;
  /** 組み直したあとに選び直したい範囲（ルビを入れた直後） */
  let composeWantSelect = null;
  /**
   * 拡張機能の選び直し（select）を当てた直後の選択（記法の位置）。
   *
   * **組み直すまでに作者がカーソルを動かしていたら、選び直しは捨てる**
   * （2026-10-04、画面の自動テストで見つけた。実装ルール1）。傍点を外した直後に
   * End で行末へ動いて打つと、あとから届いた本文で組み直すときに選び直しが
   * 当て直され、選択が外した語へ戻って、打った字が**その語を置き換えて**原稿へ
   * 入っていた。遅い機械ほど本文が届くまでが長く、毎回起きた。
   * 取り消しの置き場所（undoCaret）で選び直すときは null（そちらは必ず当てる）
   */
  let composeWantSelectShown = null;
  /** 届いている用語の位置（termSpans）が、どの本文に対するものか */
  let termsForText = null;
  /** 変換中に外から届いた本文。確定してから片づける */
  let composePending = null;
  /**
   * いま組んでいる記法（設計書6.12）。**拡張機能側が原稿の種類で決める**
   * （.md は "curly"、.txt は "site"）。最初の update で届く。
   *
   * 届く前に組むことは無い（この面は本文が届いてから開く）が、
   * 万一のときは .md の記法として扱う——.txt の本文に波括弧が
   * 出てくることは稀で、取り違えても平文として素通りする側だから。
   */
  let composeNotation = "curly";
  /**
   * 写すときの傍点の書き方（素のテキストの側。設計書6.12.8）。
   * **拡張機能側が作品の投稿先で決める**（.md のときだけ効く）。届く前に
   * 写したときはカクヨムの書き方——ルビの記法はどのサイトでも同じで、
   * 違うのは傍点だけである。
   */
  let composeCopyEmphasis = "kakuyomu";

  /* compose:start */
  /**
   * ルビ・傍点の記法。**定義は core/manuscriptRender.ts の1つだけ**で、
   * ここへはその文字列がそのまま埋め込まれる（写しを置かない）。
   *
   * モードが2つある（設計書6.12）。
   *
   * - curly … {漢字|かんじ} と {{強調}}（.md）
   * - site  … ｜漢字《かんじ》 と 《《強調》》（.txt。投稿サイトの形）
   *
   * **どの捕獲番号が親文字なのかもモードで違う**（site は縦線ありと
   * 縦線なしの2通りのルビを持つ）ので、番号も一緒に受け取る。
   */
  const COMPOSE_NOTATION_RULES = ${JSON.stringify(NOTATION_RULES)};

  /**
   * シーンメモの記法とタグの色分け（設計書6.40）。
   *
   * **定義は core/sceneMemo.ts の1つだけ。** ルビの記法と同じで、
   * ここへはその文字列がそのまま埋め込まれる（写しを置くと、
   * 拡張機能側と画面側で「どれがメモか」が食い違う日が来る）。
   */
  /*
    **どの印をメモと読むかは作品ごとに違う**（設計書6.40.8）。拡張機能が作品の印の組
    （core/memoMarkers.ts の MemoMarkers。字の並びと真偽だけ）を、本文と一緒に
    update で送ってくる。届くまでは既定（// と ／／）
  */
  let MEMO_MARKERS = ${JSON.stringify(DEFAULT_MEMO_MARKERS)};
  const MEMO_TAG_CLASSES = ${JSON.stringify(MEMO_TAG_CLASS_MAP)};

  /**
   * 縦中横にする半角数字の見つけ方（作者の依頼、2026-09-12）。
   *
   * **定義は core/tateChuYoko.ts の1つだけ。** 記法・シーンメモと同じで、
   * ここへはその規則がそのまま埋め込まれる（写しを置くと、表記ゆれ検知が
   * 「半角1文字」と数えるものと、この面が立てるものが食い違う）。
   */
  const TCY_RUN_PATTERN = ${JSON.stringify(TCY_RUN_PATTERN)};

  /** タグとして読む語の長さの上限（core/sceneMemo.ts と同じ理由・同じ値） */
  const MEMO_TAG_MAX = 12;

  /**
   * 種類ごとの行の見分け方（設計書6.70・6.109。台本の柱・ト書き・台詞など）。
   *
   * **定義は core/kindLines.ts の1つだけ**（台本の規則は core/scriptLines.ts）。
   * 記法・シーンメモと同じで、ここへはその規則がそのまま埋め込まれる
   * （画面と紙で組み方が食い違わないようにするため）。
   *
   * **小説では、規則は空**である。判定の道は残るが、
   * どの行にも当たらないので印は付かない。
   */
  const KIND_LINE_RULES = ${JSON.stringify(kindLineRules(kind))};

  /** 行ごとに作り直さない（打つたびに全行を見るので、行数ぶん効く） */
  const SCRIPT_LINE_MATCHERS = KIND_LINE_RULES.map(function (rule) {
    return { cls: rule.cls, re: new RegExp(rule.pattern) };
  });

  /** その行に付ける種別の印。当たらなければ空文字 */
  function scriptLineClass(line) {
    for (const matcher of SCRIPT_LINE_MATCHERS) {
      if (matcher.re.test(line)) return matcher.cls;
    }
    return "";
  }

  /**
   * 行の入れ物に付ける class。
   *
   * **組み立て（composeBuildLine）と当て直し（composeRepaintMemos）で
   * 同じものを使う。** 別々に組み立てると、打った瞬間に片方の印だけが
   * 消える（付箋を打ったら脚本の印が落ちる、という形で必ず出る）。
   */
  function composeLineClass(line, element, memoClass) {
    let names = "line";
    // 囲み（<!-- ～ -->）の中の行は1行だけでは分からないので、全行から決めた印を受け取る
    const memo = memoClass === undefined ? memoClassFor(line) : memoClass;
    if (memo) names += " " + memo;
    const script = scriptLineClass(line);
    if (script) names += " " + script;
    if (SCRIPT_ROLE_MAX > 0 && script === "script-serifu" && element) {
      const role = composeRoleClass(element);
      if (role) names += " " + role;
    }
    return ${surface ? "scriptSurfaceLineClass(line, element, names)" : "names"};
  }

  /** 行の入れ物の class を、変わるときだけ付け直す（同じ値でも書くと、画面の配置の計算が増える） */
  function composeSetLineClass(element, names) {
    if (element.getAttribute("class") !== names) element.setAttribute("class", names);
  }

  /**
   * 台本と漫画の原作の台詞の、ぶら下げの幅の印（script-role-N。作者の裁定、2026-10-17）。
   *
   * 折り返した行を「「」の次の字（台詞の1字目）の下にそろえるため、**その行の「「」
   * までの字数**を数える（下げ幅は core/scriptLines.ts の SCRIPT_SPEECH_HANG を足した
   * 値で、SCRIPT_LAYOUT_CSS の側が持つ）。
   * 数えるのは画面に見えている字（ルビは親文字だけ。読みは数えない）。
   * **印（class）を足すだけで、要素は足さない**——人物名を要素で包むと、打っている
   * 最中にカーソルと変換の位置がずれる。そのため紙のような「人物名の欄」は作らず、
   * 行ごとの「「」の位置でぶら下げる。台本と漫画の原作のほかは 0 で、印を付けない
   * （当てる種類は core/kindLines.ts の kindUsesScriptLayout）
   */
  const SCRIPT_ROLE_MAX = ${kindUsesScriptLayout(kind) ? SCRIPT_ROLE_MAX : 0};

  function composeRoleClass(element) {
    const visible = composeVisibleText(element);
    const at = visible.indexOf("「");
    if (at <= 0) return "";
    const cells = Math.min(SCRIPT_ROLE_MAX, Array.from(visible.slice(0, at)).length);
    return "script-role-" + cells;
  }

  /** 行の入れ物の、画面に見えている字（ルビの読み〔rt・rp〕を除く） */
  function composeVisibleText(node) {
    let out = "";
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        out += child.nodeValue || "";
      } else if (
        child.nodeType === 1 &&
        child.nodeName !== "RT" &&
        child.nodeName !== "RP"
      ) {
        out += composeVisibleText(child);
      }
    }
    return out;
  }

  /*
    ── 付箋の行の判定（core/sceneMemo.ts の scanMemoLines・stripMemoMark の写し） ──
    画面のスクリプトは import できないので写してある。**同じ見本で同じ答えになることは
    test/unit/cross/composeFace.test.ts が見張る**（新しい印・囲みの1行と複数行・閉じ忘れ・
    // を外した組）。決まりを変えたら、core と出先のページ（media/outbox/editor.html）も直す
  */
  function memoLeadLength(line) {
    const m = /^[ \\t\\u3000]*/.exec(line);
    return m ? m[0].length : 0;
  }

  function memoCommentEnd(lines, start, from) {
    for (let k = start; k < lines.length; k++) {
      const text = k === start ? lines[k].slice(from) : lines[k];
      const at = text.indexOf("-->");
      if (at < 0) continue;
      return /^[ \\t\\u3000]*$/.test(text.slice(at + 3)) ? k : null;
    }
    return null;
  }

  /** 行の並びの、行ごとのメモの印と、メモ1件ずつの範囲（囲みは囲み全体で1件） */
  function memoScanLines(lines, markers) {
    const memo = lines.map(function () { return false; });
    const blocks = [];
    let unclosedLine = null;
    let commentOn = !!markers.comment;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lead = memoLeadLength(line);
      const rest = line.slice(lead);
      if (commentOn && rest.startsWith("<!--")) {
        const end = memoCommentEnd(lines, i, lead + 4);
        if (end === null) {
          unclosedLine = i;
          commentOn = false;
          continue;
        }
        for (let k = i; k <= end; k++) memo[k] = true;
        blocks.push({ start: i, end: end, comment: true });
        i = end;
        continue;
      }
      if (markers.prefixes.some(function (prefix) { return rest.startsWith(prefix); })) {
        memo[i] = true;
        blocks.push({ start: i, end: i, comment: false });
      }
    }
    return { memo: memo, blocks: blocks, unclosedLine: unclosedLine };
  }

  /** 付箋の行から印を外した中身（囲みの最初の行なら <!-- と、1行で閉じていれば --> も） */
  function memoStripMark(line, markers) {
    const rest = line.slice(memoLeadLength(line));
    if (markers.comment && rest.startsWith("<!--")) {
      const inner = rest.slice(4);
      const close = inner.indexOf("-->");
      return close >= 0 ? inner.slice(0, close) : inner;
    }
    const prefix = markers.prefixes.find(function (candidate) { return rest.startsWith(candidate); });
    return prefix ? rest.slice(prefix.length) : rest;
  }

  /** その1行だけで付箋か。**行の先頭だけを見る**（途中の // はURL・会話文） */
  function memoIsLine(line) {
    return memoScanLines([line], MEMO_MARKERS).memo[0];
  }

  /**
   * 行ごとの付箋の class（付箋でない行は空文字）。**囲みの中の行は、囲みの最初の行の
   * タグで塗る**（1件の付箋は1つの色）
   */
  function memoClassesOf(lines) {
    const classes = lines.map(function () { return ""; });
    const scan = memoScanLines(lines, MEMO_MARKERS);
    for (const block of scan.blocks) {
      const extra = MEMO_TAG_CLASSES[memoPartsOf(lines[block.start]).tag];
      const name = extra ? "memo " + extra : "memo";
      for (let k = block.start; k <= block.end; k++) classes[k] = name;
    }
    return classes;
  }

  /**
   * 付箋の行を、タグと本文に分ける。
   *
   * **分け方は core/sceneMemo.ts の parseMemos と同じにする。** 画面の
   * チップに出るタグと、横のパネルに並ぶタグが食い違うと、同じ行が
   * 別のものに見える。日本語には語の切れ目に空白が無いので、
   * **語が1つだけならタグではない**（それが本文である）。
   */
  function memoPartsOf(line) {
    /* 変数を body と名付けない——消したはずの「並べる」面のCSS class
       （body に続けて split と書く形）と同じ並びになり、
       それが残っていないかを見張る試験に当たってしまう */
    const rest = memoStripMark(line, MEMO_MARKERS).replace(/^[\\s　]+/, "").replace(/[\\s　]+$/, "");
    const words = rest.split(/[\\s　]+/).filter(function (word) {
      return word.length > 0;
    });
    if (words.length === 0) return { tag: "メモ", text: "" };
    const head = words[0];
    if (words.length === 1) {
      // 印とタグだけ書いて、あとから中身を足す書き方がある
      if (MEMO_TAG_CLASSES[head]) return { tag: head, text: "" };
      return { tag: "メモ", text: rest };
    }
    // 長い先頭語はタグではない（文の途中で空けただけ）
    if (head.length > MEMO_TAG_MAX) return { tag: "メモ", text: rest };
    return { tag: head, text: rest.slice(head.length).replace(/^[\\s　]+/, "") };
  }

  /**
   * 付箋の行に付けるクラス。
   *
   * **色分けは読み替え表にある語だけで決める。** 表に無いタグは memo
   * だけになり、灰色の丸が付く（作者が自由に付けたタグを弾かない）。
   */
  function memoClassFor(line) {
    if (!memoIsLine(line)) return "";
    const extra = MEMO_TAG_CLASSES[memoPartsOf(line).tag];
    return extra ? "memo " + extra : "memo";
  }

  /*
    記法と塊の行き来・揺れの戻し・字数の突き合わせ・矢印の向き（DOM に触らない決まり）。
    **定義は core/editorRules.ts の1つだけ**で、ここへはその文字列がそのまま埋め込まれる
    （モバイル版も同じ文字列を使う。設計書6.25.14）
  */
${EDITOR_COMPOSE_RULES_SOURCE}${noteComposeSource}

  /**
   * 三点リーダ「…」の印（作者の依頼、2026-08-28）。
   *
   * 位置はフォント任せで、横書きでは下に沈み、縦書きでは縦用の字形を
   * 持たないフォントで横倒しのまま出る。印を付けてCSSで行の中央へ寄せる。
   *
   * **飾りを持たない素の span にする**（作者の実機報告、2026-08-28
   * 「組んで書くの三点リーダーはまだ変です。間を開けないでください」）。
   * 0.24.12 では contenteditable="false" の**かたまり**にしていたが、
   * 編集できない要素は編集領域の中で1文字ぶんの箱として扱われず、
   * 縦書きで「……」の点列のあいだに隙間が出た。**CSSを写しただけでは
   * 同じに見えない**——DOMの作りまで同じにする必要がある。
   *
   * かたまりを外した代わりに、**打鍵の直前にカーソルを span の外へ出す**
   * （composeEscapeEllipsis）。span の中で打つと、回した書式が次の字へ
   * 伝染するためである。伝染しても本文は正しいままで、面を組み直せば直る
   * ので、**常に見える隙間より軽い**という順序で選んだ。
   *
   * **1文字ずつ包む。** 「……」をまとめて回すと、回転の中心が2文字の
   * 真ん中になり、縦書きで点列が柱からはみ出す（読む面と同じ理由）。
   */
  function composeBuildEllipsis(doc) {
    const span = doc.createElement("span");
    span.setAttribute("class", "ellipsis");
    // data-src は付けない。直列化は**中の文字を拾う**経路（知らない要素と
    // 同じ扱い）で「…」に戻る。付けるとかたまりとして数えられてしまう
    span.appendChild(doc.createTextNode("…"));
    return span;
  }

  /**
   * ダッシュに使われる2つの文字。
   *
   * **見た目はほとんど同じだが、別の文字である**（欧文の U+2014 EM DASH と
   * 和文の U+2015 HORIZONTAL BAR）。ソースに直に書くと、どちらを書いたのか
   * 読む人にも分からなくなるので、符号から作る。
   */
  const DASH_CHARS = String.fromCodePoint(0x2014) + String.fromCodePoint(0x2015);

  /**
   * 続くダッシュの字の間を詰めるか（拡張機能の側が OS を見て決める。Mac だけ。
   * composeDashFit の但し書き）。詰めないときは印に何も足さず、DOM は以前と同じ
   */
  const COMPOSE_TIGHTEN_DASHES = ${JSON.stringify(options.tightenDashes === true)};

  /**
   * ダッシュの印（作者の実機報告、2026-08-29
   * 「主従の悪だくみが始まった――」の2本のあいだに隙間が見える）。
   *
   * 隙間の正体は**書体の取り違え**である。選んだ書体が「―」を持たないと
   * 欧文へ落ち、欧文のダッシュは字送りより線が短いので、並べても
   * つながらない。CSSで和文の明朝に固定するために印を付ける。
   *
   * **入っていた字をそのまま入れる**（U+2014 なら U+2014 のまま）。
   * ここで字を揃えてしまうと、**打っただけで本文が書き換わる**——
   * 字を揃えるのは、作法チェック（core/writingStyleCheck.ts）の提案を
   * 作者が承認したときだけである。
   *
   * **続くダッシュは、まとめて1つの span へ入れる**（作者の実機報告、
   * 2026-09-22「『――』は繋がったが『――――』は真ん中に切れ目」）。
   * 1文字ずつ包んでいたときは、ダッシュ1本ごとに別のインライン箱になり、
   * **線が繋がるかどうかが「箱の置き場所の丸め」任せ**になっていた。
   * 字送りに端数があると、箱の左端は累積した端数を丸めた位置に置かれる
   * ので、端数が半分を越えたところで1ピクセル右へずれる——2本なら境目が
   * 1つしか無くて出ないが、4本なら真ん中あたりの境目でずれが表に出る。
   * 1つの span に入れてしまえば**箱の境目が中に無くなる**ので、
   * 何本並べても同じに見える。
   *
   * **かたまりにはしない**（contenteditable も data-src も付けない。
   * composeBuildEllipsis の但し書きがそのまま当てはまる）。中の字はそのまま
   * 残すので、直列化すれば元の並びへ戻る。
   */
  function composeBuildDash(doc, run) {
    const span = doc.createElement("span");
    span.setAttribute("class", "dash");
    // data-src は付けない（三点リーダと同じ。中の文字を拾う経路で元へ戻る）
    span.appendChild(doc.createTextNode(run));
    composeDashFit(span, run.length);
    return span;
  }

  /**
   * 続くダッシュの字の間を詰めて線を重ね、場所と線の長さは元へ戻す
   * （作者の答え、2026-12-06「字の間を詰めて直す」。式は CSS の
   * #compose .dash[data-joined] にあり、ここは本数を渡すだけ）。
   *
   * **1本のときは何も付けない。** 境目が無いので埋める切れ目も無い。
   *
   * **Mac でなければ何もしない**（COMPOSE_TIGHTEN_DASHES）。メイリオは元から
   * 繋がっていて、詰めると細い線のぼかしが重なった所だけ濃くなり、粒の並びに
   * 見えた（2026-12-06 の写真）。
   *
   * 本数は CSSOM（style.setProperty）で入れる——この画面の CSP は
   * style 属性を許さない。class も data-src も触らないので、印の判定
   * （composeMarkIsStale）と直列化（中の文字を拾う経路）は変わらない。
   *
   * 打って本数が変わったら、composeUnwrapStaleMarks が数え直して付け直す
   * （3本の印に2本分の余白のままだと、後ろの字がずれる）。
   */
  function composeDashFit(span, count) {
    if (!COMPOSE_TIGHTEN_DASHES) return;
    const style = span.style;
    if (!style || !style.setProperty) return;
    if (count >= 2) {
      span.setAttribute("data-joined", "");
      style.setProperty("--novelai-dash-count", String(count));
    } else {
      if (span.removeAttribute) span.removeAttribute("data-joined");
      style.removeProperty("--novelai-dash-count");
    }
  }

  /**
   * 縦中横にする半角数字の位置（core/tateChuYoko.ts の tcyRuns と同じ規則）。
   *
   * 規則そのものは TCY_RUN_PATTERN で届く。ここがやるのは、当たった
   * 場所を並べることだけである。
   */
  function composeTcyRuns(value) {
    const runs = [];
    if (!value) return runs;
    const re = new RegExp(TCY_RUN_PATTERN, "g");
    for (;;) {
      const match = re.exec(value);
      if (match === null) break;
      runs.push({ start: match.index, end: match.index + match[0].length });
    }
    return runs;
  }

  /**
   * 縦中横の印（作者の依頼、2026-09-12
   * 「半角数字1、2文字は縦書き時縦中横にしてほしい。3文字以降は現行通り」）。
   *
   * 縦書きは text-orientation: mixed なので、半角数字のまとまりは横に寝る。
   * 1〜2文字なら CSS の text-combine-upright で1文字ぶんの幅へ立てられる。
   * **横書きのときは何も当たらない**ので、印が付いていても見た目は変わらない。
   *
   * 三点リーダ・ダッシュと同じく、**data-src を持たない素の span** にする。
   * 直列化は「知らない要素は中の文字を拾う」経路を通るので、中の数字が
   * そのまま本文へ戻る（かたまりにすると縦書きで隙間が出るうえ、
   * 中の字を直せなくなる）。
   *
   * **まとまりごと1つの span に入れる**（三点リーダのように1文字ずつには
   * しない）。text-combine-upright は「span の中身をまとめて1文字ぶんに
   * 収める」指定なので、1文字ずつ包むと「12」が縦に2つ並んでしまう。
   */
  function composeBuildTcy(doc, run) {
    const span = doc.createElement("span");
    span.setAttribute("class", "tcy");
    span.appendChild(doc.createTextNode(run));
    return span;
  }

  /**
   * 縦中横に**ちょうど当たる**中身か（前後の文脈が無い状態での判定）。
   *
   * TCY_RUN_PATTERN は前後を見る言明（「直前・直後が半角文字なら立てない」）を
   * 持っているが、**文字列の端では必ず通る**ので、両端を留めればそのまま
   * 「この中身だけで規則に当たるか」の判定になる。写しの正規表現は書かない。
   */
  const COMPOSE_TCY_EXACT = new RegExp("^(?:" + TCY_RUN_PATTERN + ")$");

  /**
   * 字を揃えるための印（三点リーダ・ダッシュ・縦中横）の中身が、
   * **もう規則に合わなくなっているか**。
   *
   * 作者の実機報告（2026-09-21）「11の前に『あ』を入力したら縦中横への
   * 巻き込みが発生しました」。打つ前にカーソルを印の外へ逃がしている
   * （composeEscapeEllipsis）が、**印のすぐ手前の境目では Chromium が
   * 結局 span の中へ字を入れる。** その結果「あ11」が1文字ぶんの幅へ
   * 詰め込まれて読めなくなる。
   *
   * 逃がしきれない以上、**打ったあとに外す**しかない。外す相手を決めるのが
   * この判定で、画面の外から試せるように純粋な関数にしてある。
   *
   * **本文は変わらない**（直列化は素の span の中身をそのまま拾う）。
   * これは見た目だけの手当てで、面を組み直せばどのみち正しい印が付く。
   */
  function composeMarkIsStale(name, value) {
    if (name === "tcy") return !COMPOSE_TCY_EXACT.test(value);
    if (name === "ellipsis") return value !== "…";
    // ダッシュは2つの文字（U+2014 / U+2015）のどちらでもよい。
    // 入っていた字はそのまま残す決まりなので、片方へ寄せて判定しない。
    // **続きはまとめて1つの印**なので、長さでは測らない——中身が
    // ダッシュだけで出来ていれば、何本でも正しい印である
    if (name === "dash") {
      if (value.length === 0) return true;
      for (let i = 0; i < value.length; i++) {
        if (DASH_CHARS.indexOf(value[i]) < 0) return true;
      }
      return false;
    }
    return false;
  }

  /**
   * 平文を段落へ入れる。
   *
   * **三点リーダ・ダッシュ・半角数字（縦中横）は、揃えるための印で包む。**
   * どれも素の span で、直列化では中の文字がそのまま拾われる。
   */
  function composeAppendText(parent, value, doc) {
    const runs = composeTcyRuns(value);
    let next = 0;
    let last = 0;
    for (let i = 0; i < value.length; i++) {
      // 縦中横は1文字ではなく run（1〜2文字）なので、始まりの位置で包む
      if (next < runs.length && runs[next].start === i) {
        const run = runs[next];
        next++;
        if (i > last) {
          parent.appendChild(doc.createTextNode(value.slice(last, i)));
        }
        parent.appendChild(
          composeBuildTcy(doc, value.slice(run.start, run.end))
        );
        last = run.end;
        // 次の回で run の直後から見る（for の i++ と合わせて run.end になる）
        i = run.end - 1;
        continue;
      }
      const char = value[i];
      const isEllipsis = char === "…";
      const isDash = DASH_CHARS.indexOf(char) >= 0;
      if (!isEllipsis && !isDash) continue;
      if (i > last) parent.appendChild(doc.createTextNode(value.slice(last, i)));
      if (isEllipsis) {
        parent.appendChild(composeBuildEllipsis(doc));
        last = i + 1;
        continue;
      }
      // **続くダッシュは1つの印にまとめる**（composeBuildDash の但し書き）。
      // 三点リーダは1文字ずつのまま——あちらは1em角へ入れて回すので、
      // まとめると回転の中心がずれる
      let end = i + 1;
      while (end < value.length && DASH_CHARS.indexOf(value[end]) >= 0) end++;
      parent.appendChild(composeBuildDash(doc, value.slice(i, end)));
      last = end;
      // 次の回は run の直後から見る（for の i++ と合わせて end になる）
      i = end - 1;
    }
    if (last < value.length) {
      parent.appendChild(doc.createTextNode(value.slice(last)));
    }
  }

  /**
   * 1行ぶんの段落を作る。**かたまり（ルビ・傍点）は編集不可**（設計書6.34.2）。
   *
   * doc を引数で受けるのは、**画面の外から試せるようにする**ためである
   * （test/unit/cross/composeFace.test.ts が偽の document を渡して往復を確かめる）。
   */
  function composeBuildLine(line, doc, mode, memoClass) {
    const p = doc.createElement("p");
    // 付箋の行（設計書6.40.3）と脚本の行（設計書6.70）は、**見た目だけ**を
    // 変える。**かたまりにはしない**——中身は普通に打てて、印を消せば本文へ戻る
    p.setAttribute("class", composeLineClass(line, undefined, memoClass));
    const parts = composeParts(line, mode);
    if (parts.length === 0) {
      // 空行。高さを保つための詰め物（読む面の br と同じ役目）
      p.appendChild(doc.createElement("br"));
      return p;
    }
    for (const part of parts) {
      if (part.kind === "text") {
        composeAppendText(p, part.src, doc);
      } else if (part.kind === "ruby") {
        const ruby = doc.createElement("ruby");
        ruby.setAttribute("contenteditable", "false");
        ruby.setAttribute("data-src", part.src);
        ruby.appendChild(doc.createTextNode(part.base));
        const rt = doc.createElement("rt");
        rt.appendChild(doc.createTextNode(part.reading));
        ruby.appendChild(rt);
        p.appendChild(ruby);
      } else {
        const em = doc.createElement("span");
        em.setAttribute("class", "emphasis");
        em.setAttribute("contenteditable", "false");
        em.setAttribute("data-src", part.src);
        em.appendChild(doc.createTextNode(part.base));
        p.appendChild(em);
      }
    }
    // 中身を組んでから付け直す（台詞のぶら下げの幅は、見えている字で数えるため）
    p.setAttribute("class", composeLineClass(line, p, memoClass));
    return p;
  }

  /** 本文まるごとを、行の段落へ組む（渡す本文は改行を揃えてあること） */
  function composeBuildFragment(text, doc, mode) {
    const fragment = doc.createDocumentFragment();
    const lines = text.split("\\n");
    const memoClasses = memoClassesOf(lines);${noteHook("fragment")}
    lines.forEach(function (line, index) {
      fragment.appendChild(composeBuildLine(line, doc, mode, memoClasses[index]));
    });
    return fragment;
  }

  /** 行の切れ目になる入れ物か */
  function composeIsBlock(name) {
    return name === "P" || name === "DIV" || name === "LI" || name === "SECTION";
  }

  function composePutBreak(atoms, state, node, parent, index) {
    atoms.push({
      kind: "break",
      node: node,
      parent: parent,
      index: index,
      text: "\\n",
      start: state.at,
      end: state.at + 1,
    });
    state.at += 1;
    state.open = true;
  }

  function composePutText(atoms, state, node, parent, index) {
    const raw = node.nodeValue === undefined || node.nodeValue === null
      ? ""
      : node.nodeValue;
    const text = composeNormalizeText(raw);
    if (text === "") return;
    atoms.push({
      kind: "text",
      node: node,
      parent: parent,
      index: index,
      text: text,
      start: state.at,
      end: state.at + text.length,
    });
    state.at += text.length;
    state.open = true;
  }

  /** 節点の中の素の字（テキスト節点をつないだもの。正規化済み） */
  function composePlainOf(node) {
    if (node.nodeType === 3) {
      const raw = node.nodeValue === undefined || node.nodeValue === null
        ? ""
        : node.nodeValue;
      return composeNormalizeText(raw);
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return "";
    const kids = node.childNodes;
    if (!kids) return "";
    let value = "";
    for (let i = 0; i < kids.length; i++) value += composePlainOf(kids[i]);
    return value;
  }

  /**
   * かたまりの記法（data-src）を部品へ戻す。どちらの記法で書かれたかは
   * かたまり自身は持っていないので、**両方で読んで、1つのかたまりとして
   * 丸ごと当たったほう**を使う。当たらなければ null（判断できない）。
   */
  function composeChunkOriginal(src, isRuby) {
    const want = isRuby ? "ruby" : "emphasis";
    const modes = ["curly", "site"];
    for (const mode of modes) {
      const parts = composeParts(src, mode);
      if (parts.length === 1 && parts[0].kind === want && parts[0].src === src) {
        return { part: parts[0], mode: mode };
      }
    }
    return null;
  }

  /** 組み直した記法が、狙ったとおりの1つのかたまりとして読めるか */
  function composeChunkReads(value, mode, isRuby, base, reading) {
    const parts = composeParts(value, mode);
    if (parts.length !== 1 || parts[0].src !== value) return false;
    if (parts[0].kind !== (isRuby ? "ruby" : "emphasis")) return false;
    if (parts[0].base !== base) return false;
    return !isRuby || parts[0].reading === reading;
  }

  /**
   * かたまり（ルビ・傍点）が本文として出す字（作者の実機報告、2026-10-01）。
   *
   * **ふだんは data-src（記法そのもの）を出す。** 組んだときのままなら、
   * 中の字は記法と同じものだからである。
   *
   * ところが contenteditable は、編集できないかたまりの**中へ**字を入れる
   * ことがある（行末のルビの後ろで変換したとき、ruby 要素の最後の子として
   * 字が入る。rt の後ろの字は**ルビの付かない普通の字と同じに見える**）。
   * 0.94.0 までは中を見ずに data-src を出していたので、**画面に見えている
   * 字が本文にもコピーにも入らなかった**（縦書きで打った約100字が消えた）。
   *
   * そこで、**中の字が組んだときと違えば、見えている字から記法を組み直す。**
   *
   * - 親文字・読み仮名の側に字が増減した → 記法の中の親文字・読み仮名を
   *   見えている字に置き換える（記法の書き方は元のまま）
   * - ルビの読み仮名（rt）より後ろに置かれた節点 → ルビの後ろの普通の字
   *   として、呼び出し側で読む（afterFrom）
   * - 組み直した記法が1つのかたまりとして読めない（記法の印が混ざった等）→
   *   **素の字のまま平文で出す**。記法は崩れても、字は失わない
   * - 中身が丸ごと空 → 元の記法を出す（見えないものを消したことにしない）
   *
   * @returns text … 本文として出す字、repaired … 組み直したか、
   *   afterFrom … ルビの後ろとして読む最初の子の番号（無ければ -1）
   */
  function composeChunkText(node, src) {
    const isRuby = node.nodeName === "RUBY";
    const kids = node.childNodes ? node.childNodes : [];
    let base = "";
    // 読み仮名。変数名を reading にしない（消した「読む」面の印と同じ綴りに
    // なり、manuscriptEditorHtml.test.ts の見張りに掛かる）
    let kana = "";
    let seenRt = false;
    let afterFrom = -1;
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      const name = kid.nodeName;
      if (isRuby && name === "RP") continue; // 括弧は ruby が組めない環境の飾り
      if (isRuby && name === "RT") {
        kana += composePlainOf(kid);
        seenRt = true;
        continue;
      }
      if (isRuby && seenRt) {
        afterFrom = i;
        break;
      }
      base += composePlainOf(kid);
    }
    const intact = { text: src, repaired: false, afterFrom: afterFrom };
    if (base === "" && kana === "") {
      /*
        **開いた傍点のかたまり（data-open）が空になったのは、作者が中の字を
        消し切ったから**（設計書6.25.9）。元の記法を出すと、消した語が戻る
      */
      if (node.getAttribute && node.getAttribute("data-open") === "1") {
        return { text: "", repaired: true, afterFrom: afterFrom };
      }
      return intact;
    }
    const original = composeChunkOriginal(src, isRuby);
    if (original === null) return intact;
    const part = original.part;
    if (base === part.base && (!isRuby || kana === part.reading)) return intact;

    const repaired = { text: "", repaired: true, afterFrom: afterFrom };
    const at = src.indexOf(part.base);
    if (at >= 0) {
      let next = src.slice(0, at) + base;
      let rest = src.slice(at + part.base.length);
      if (isRuby) {
        const readAt = rest.lastIndexOf(part.reading);
        if (readAt >= 0) {
          rest = rest.slice(0, readAt) + kana + rest.slice(readAt + part.reading.length);
        } else {
          rest = null;
        }
      }
      if (rest !== null) {
        next += rest;
        if (composeChunkReads(next, original.mode, isRuby, base, kana)) {
          repaired.text = next;
          return repaired;
        }
      }
    }
    // .txt の縦線なしルビは親文字が漢字だけのときしか読めない。縦線を付けて試す
    if (isRuby && original.mode === "site") {
      const piped = "｜" + base + "《" + kana + "》";
      if (composeChunkReads(piped, "site", true, base, kana)) {
        repaired.text = piped;
        return repaired;
      }
    }
    repaired.text = base + kana;
    return repaired;
  }

  function composeCollect(node, atoms, state) {
    composeCollectFrom(node, 0, atoms, state);
  }

  function composeCollectFrom(node, from, atoms, state) {
    const kids = node.childNodes;
    if (!kids) return;
    for (let i = from; i < kids.length; i++) {
      const kid = kids[i];
      if (kid.nodeType === 3) {
        composePutText(atoms, state, kid, node, i);
        continue;
      }
      if (kid.nodeType !== 1) continue;
      const src = kid.getAttribute ? kid.getAttribute("data-src") : null;
      if (src !== null && src !== undefined && src !== "") {
        // かたまり（ルビ・傍点）。ふだんは記法そのもの（data-src）を出す。
        // 中の字が組んだときと違うときだけ組み直す（composeChunkText）。
        // 三点リーダはかたまりではない（素の span なので、下の
        // 「知らない要素は中の文字を拾う」経路で平文として数えられる）
        const chunk = composeChunkText(kid, src);
        atoms.push({
          kind: "chunk",
          node: kid,
          parent: node,
          index: i,
          text: chunk.text,
          start: state.at,
          end: state.at + chunk.text.length,
          repaired: chunk.repaired,
        });
        state.at += chunk.text.length;
        state.open = true;
        // ルビの読み仮名より後ろに入った字は、ルビの後ろの普通の字として読む
        if (chunk.afterFrom >= 0) composeCollectFrom(kid, chunk.afterFrom, atoms, state);
        continue;
      }
      if (kid.nodeName === "BR") {
        /*
          **入れ物の最後の br は詰め物**である。ブラウザが空の行の高さを
          保つために置くもので、本文の改行ではない。数えると、行を打つたびに
          空行が増えていく
        */
        if (i === kids.length - 1) continue;
        composePutBreak(atoms, state, kid, node, i);
        continue;
      }
      if (composeIsBlock(kid.nodeName)) {
        // 2つめ以降の入れ物の手前が、行の切れ目にあたる
        if (state.open) composePutBreak(atoms, state, kid, node, i);
        state.open = true;
        composeCollect(kid, atoms, state);
        continue;
      }
      composeCollect(kid, atoms, state);
    }
  }

  /**
   * DOMの中身を「かたまり（atom）」の並びへ割る。
   *
   * **直列化と位置の対応を、同じ1つの走査から作る。** 別々に書くと、
   * 片方だけが正しい状態（本文は合っているのに色が1文字ずれる、
   * カーソルが別の行へ飛ぶ）が生まれる。
   *
   * - text  … テキストノード（中身は正規化済み）
   * - chunk … ルビ・傍点。**data-src の文字数ぶんを占める**
   * - break … 行の切れ目。改行1文字ぶん
   */
  function composeAtoms(root) {
    const atoms = [];
    composeCollect(root, atoms, { at: 0, open: false });
    return atoms;
  }

  /** DOM → 記法テキスト。**本文の正しさは、この関数がすべて背負う** */
  function composeDomToNotation(root) {
    let text = "";
    for (const atom of composeAtoms(root)) text += atom.text;
    return text;
  }

  /** その atom の終わりを指す DOM の位置 */
  function composeEndPoint(atom) {
    if (atom.kind === "text") {
      return { node: atom.node, offset: atom.text.length };
    }
    if (atom.kind === "chunk") {
      return { node: atom.parent, offset: atom.index + 1 };
    }
    return composeAfterBreak(atom);
  }

  /** 行の切れ目の直後（＝次の行の頭） */
  function composeAfterBreak(atom) {
    if (atom.node.nodeName === "BR") {
      return { node: atom.parent, offset: atom.index + 1 };
    }
    return { node: atom.node, offset: 0 };
  }

  /**
   * 記法の位置 → DOM の位置。
   *
   * **かたまりの中へは入らない**（編集できないので、手前か後ろの境目へ寄せる）。
   */
  function composeOffsetToPoint(atoms, offset) {
    let lastAtom = null;
    for (const atom of atoms) {
      const previous = lastAtom;
      lastAtom = atom;
      if (offset >= atom.end) continue;
      const at = offset < atom.start ? atom.start : offset;
      if (atom.kind === "text") {
        return { node: atom.node, offset: at - atom.start };
      }
      if (atom.kind === "chunk") {
        return at <= atom.start
          ? { node: atom.parent, offset: atom.index }
          : { node: atom.parent, offset: atom.index + 1 };
      }
      /*
        行の切れ目そのもの。**改行の手前は「前の行の終わり」である。**
        次の行の頭へ置くと、行末で組み直すたびにカーソルが1行下がる
      */
      if (at === atom.start && previous !== null) return composeEndPoint(previous);
      /*
        **文書の先頭の行が空のとき**は、手前に atom が無い。切れ目の手前の入れ物（1行目）の
        中へ置く。次の行の頭へ置くと、組み直すたびに1行目のカーソルが2行目へ移る
      */
      if (at === atom.start && atom.node.nodeName !== "BR" && atom.index > 0) {
        return { node: atom.parent.childNodes[atom.index - 1], offset: 0 };
      }
      return composeAfterBreak(atom);
    }
    if (lastAtom === null) return null;
    return composeEndPoint(lastAtom);
  }

  /** その節点を含んでいるか（親をたどれない偽のDOMでも動くように、子から探す） */
  function composeContains(ancestor, node) {
    if (ancestor === node) return true;
    const kids = ancestor.childNodes;
    if (!kids) return false;
    for (let i = 0; i < kids.length; i++) {
      if (composeContains(kids[i], node)) return true;
    }
    return false;
  }

  /**
   * DOM の位置 → 記法の位置。
   *
   * 当たらない位置（かたまりの中、空の行）は**手前の境目へ寄せる**。
   * カーソルの置き直しに使うので、**外すより寄せるほうがよい**。
   */
  function composePointToOffset(atoms, node, offset) {
    if (!node || atoms.length === 0) return 0;
    if (node.nodeType === 3) {
      for (const atom of atoms) {
        if (atom.kind === "text" && atom.node === node) {
          const within = offset > atom.text.length ? atom.text.length : offset;
          return atom.start + within;
        }
      }
    }
    /*
      かたまり（ルビ・傍点）そのもの、またはその中（親文字・読み仮名）を
      指されている。**かたまりの頭へ寄せる。**

      caretRangeFromPoint は、contenteditable="false" のルビの上でも
      **中の文字ノード**を返してくる。そこを拾えないと、下の逃げ道
      （入れ物の最後尾）まで落ちて**本文の末尾**が返り、右クリックも
      チップも見当違いの場所を引いていた（作者の実機報告、2026-09-21
      「ルビの付いた人物名で設定資料が出ない」）。
    */
    for (const atom of atoms) {
      if (atom.kind !== "chunk") continue;
      if (composeContains(atom.node, node)) return atom.start;
    }

    // 要素の「何番目の子の手前か」で指されている
    const kids = node.childNodes;
    if (kids && offset < kids.length) {
      const target = kids[offset];
      for (const atom of atoms) {
        if (composeContains(target, atom.node)) return atom.start;
      }
    }
    // その先に atom が無い。入れ物の中の最後尾へ
    let end = null;
    for (const atom of atoms) {
      if (composeContains(node, atom.node)) end = atom.end;
    }
    if (end !== null) return end;
    const gap = composeOffsetAtGap(atoms, node);
    if (gap !== null) return gap;
    return offset > 0 ? atoms[atoms.length - 1].end : 0;
  }

  /**
   * 字も行の切れ目も持たない所（空の行の中の空の印・空の1行目）の位置。
   * **並びで手前にあるものの終わり**を返す。面の外・比べられない節点なら null。
   *
   * 「……」「――」・半角数字で終わる行で Enter を押すと、ブラウザは新しい行に空の印
   * （<span class="ellipsis"><br></span>）を写す。ここを 0 と数えると、印を外したあとの
   * カーソルが原稿の頭へ移り、次の字が1行目へ入る（2026-12-20）
   */
  function composeOffsetAtGap(atoms, node) {
    let end = 0;
    for (const atom of atoms) {
      if (!atom.node.compareDocumentPosition) return null;
      const where = atom.node.compareDocumentPosition(node);
      // 1：別の木　8：node のほうが外側（面そのものか、その外）
      if (where & 9) return null;
      // 4：node が後ろ（行の切れ目は次の行の入れ物が持つので、その中も 4 になる）
      if (where & 4) end = atom.end;
    }
    return end;
  }

  /**
   * その範囲に、かたまり（ルビ・傍点）が重なっているか。
   *
   * 三点リーダは**かたまりではない**（素の span で、平文として数えられる）
   * ので、ここには当たらない。「そう……」に傍点、のような使い方は通る。
   */
  function composeSelectionChunks(atoms, start, end) {
    const found = [];
    for (const atom of atoms) {
      if (atom.kind !== "chunk") continue;
      if (atom.start < end && atom.end > start) found.push(atom);
    }
    return found;
  }

  function composeSelectionHasChunk(atoms, start, end) {
    return composeSelectionChunks(atoms, start, end).length > 0;
  }

  /**
   * そのかたまりがルビか（傍点か）。
   *
   * **組んだ要素の種類で見る。** ルビは ruby 要素、傍点は
   * class="emphasis" の span で組んである（composeBuildLine）。
   * 記法の文字列から見分けると、.md（中括弧）と .txt（投稿サイトの記法）で
   * 判定を2つ持つことになる。
   */
  function composeChunkIsRuby(atom) {
    return !!atom && !!atom.node && atom.node.nodeName === "RUBY";
  }

  /* ── かたまりの中にある用語（作者の実機報告、2026-09-21） ──
     用語の位置（collectTermSpans）は**記法つきの本文**で数えてあるので、
     ルビの記法の中に書かれた人物名も、記法の位置のまま入っている。
     ところがこの面の位置の変換はかたまりの中へ入らない（編集できないため
     手前か後ろの境目へ寄せる）ので、そのまま使うと色は潰れた範囲になって
     出ず、右クリックは記法の括弧の位置＝用語の外を引いていた。
     **かたまりの中にある用語は、かたまりごと扱う。** */

  /** その位置を含むかたまり。端（終わりちょうど）は含めない */
  function composeChunkAt(atoms, offset) {
    if (offset === null || offset === undefined) return null;
    for (const atom of atoms) {
      if (atom.kind !== "chunk") continue;
      if (offset >= atom.start && offset < atom.end) return atom;
    }
    return null;
  }

  /**
   * かたまりの親文字（ルビなら漢字の側、傍点なら点を打つ字）のテキスト節点。
   *
   * **組んだ形で見る**——ルビは ruby の直下に親文字、その後ろに rt（読み
   * 仮名）を置いてある（composeBuildLine）ので、**最初のテキスト節点**が
   * 親文字である。記法の文字列から数えると、.md と .txt で数え方を2つ
   * 持つことになる。
   */
  function composeChunkBaseNode(atom) {
    if (!atom || !atom.node) return null;
    const kids = atom.node.childNodes;
    if (!kids) return null;
    for (let i = 0; i < kids.length; i++) {
      if (kids[i].nodeType === 3) return kids[i];
    }
    return null;
  }

  function composeNodeValue(node) {
    if (!node) return "";
    const raw = node.nodeValue;
    return raw === undefined || raw === null ? "" : raw;
  }

  /**
   * かたまりの記法のうち、親文字が占めている範囲。
   *
   * **読み仮名の側に当たった用語を引かない**ために使う（かな書きの別名が
   * 登録されていると、読み仮名に当たってしまう）。記法の書き方の違い
   * （.md の中括弧・.txt の投稿サイト記法）に耐えるよう、**記法の文字列の
   * 中から親文字を探す**。見つからなければ、かたまり全体を親文字とみなす。
   */
  function composeChunkBaseRange(atom) {
    const value = composeNodeValue(composeChunkBaseNode(atom));
    const at = value === "" ? -1 : atom.text.indexOf(value);
    if (at < 0) return { start: atom.start, end: atom.end };
    return { start: atom.start + at, end: atom.start + at + value.length };
  }

  /** その用語をまるごと呑み込んでいるかたまり。無ければ null */
  function composeChunkCovering(atoms, span) {
    for (const atom of atoms) {
      if (atom.kind !== "chunk") continue;
      if (atom.start <= span.start && span.end <= atom.end) return atom;
    }
    return null;
  }

  /**
   * 用語へ色を置く DOM の範囲（head・tail）。置けなければ null。
   *
   * かたまりの中の用語は、**親文字のテキスト節点だけ**を塗る——読み仮名まで
   * 塗ると、色の付いた読み仮名が本文の一部のように見える。親文字が取れない
   * ときだけ、かたまりを丸ごと囲む。
   */
  function composeSpanPoints(atoms, span) {
    const chunk = composeChunkCovering(atoms, span);
    if (chunk) {
      const range = composeChunkBaseRange(chunk);
      /*
        **読み仮名にだけ当たった用語は塗らない**（かな書きの別名が
        登録されていると起きる）。引けない（右クリックもチップも出ない）
        のに色だけ付くと、押せるはずだと誤解させる
      */
      if (span.start >= range.end || span.end <= chunk.start) return null;
      const base = composeChunkBaseNode(chunk);
      if (base) {
        return {
          head: { node: base, offset: 0 },
          tail: { node: base, offset: composeNodeValue(base).length },
        };
      }
      return {
        head: { node: chunk.parent, offset: chunk.index },
        tail: { node: chunk.parent, offset: chunk.index + 1 },
      };
    }
    const head = composeOffsetToPoint(atoms, span.start);
    const tail = composeOffsetToPoint(atoms, span.end);
    if (!head || !tail) return null;
    return { head: head, tail: tail };
  }

  /**
   * その位置にある用語。**かたまりの中なら、そのかたまりに当たる用語**。
   *
   * かたまりの中では位置が1点に定まらない（変換が境目へ寄せる）ので、
   * かたまりの範囲に重なるかどうかで引く。ただし**親文字の終わりまで**で
   * 見る——読み仮名にだけ当たった用語は、その字が本文に無いのと同じである。
   *
   * @param atoms 位置の一覧（渡さなければ、今までどおり位置だけで引く）
   */
  function composeTermForOffset(atoms, offset, spans) {
    if (offset === null || offset === undefined) return null;
    const chunk = atoms ? composeChunkAt(atoms, offset) : null;
    if (chunk) {
      const base = composeChunkBaseRange(chunk);
      for (const span of spans) {
        if (span.start < base.end && span.end > chunk.start) return span;
      }
      return null;
    }
    // **端は含めない。** 用語の直後で右クリックして隣の資料が開くと分かりにくい
    for (const span of spans) {
      if (offset >= span.start && offset < span.end) return span;
    }
    return null;
  }

  /**
   * 右クリックで開く品書きが、どの用語を指すか。
   *
   * ## なぜ純粋な関数にしてあるか
   *
   * 判定を間違えると**別人の設定資料が開く**。実機でしか動かない部品
   * （画面の座標→本文の位置、選択範囲）を引数で受け取る形にして、
   * 判定そのものを画面の外から試せるようにした。
   *
   * ## 直した不具合（作者の実機報告、2026-08-29）
   *
   * 「用語の上で右クリックしても設定資料パネルが切り替わらない」。
   * ログには**同じ人物が6回続けて**送られていた。
   *
   * 原因は**残っている選択**である。誤字脱字パネルから本文へ飛ぶと
   * （revealLine）、その行がまるごと選ばれたままになっていた（2026-10-03 からは
   * 行を選ばずカーソルだけ置くが、作者が選んだ範囲は残りうる）。以前の判定は
   * 「選択が空でなければ、選択に重なる最初の用語」だったので、
   * **その行に人物が1人いると、以後どこを押してもその人物**になった。
   *
   * ## 決め方
   *
   * 1. 押した位置が**選択の中**なら、選択に重なる最初の用語
   *    （「選んでから右クリック」を守る）
   * 2. そうでなければ、**押した位置**の用語
   * 3. 押した位置が分からないとき（座標を本文の位置に直せない環境。
   *    縦書きで起きているらしい）は、**カーソルの位置**で引く——
   *    右クリックはカーソルを押したところへ動かすので、選択が縮退して
   *    いれば、その start が押した位置である
   *
   * @param clickOffset 画面の座標から求めた本文の位置（求まらなければ null）
   * @param selection いまの選択（{ start, end }。無ければ null）
   * @param spans 用語の位置の一覧
   * @param atoms 位置の一覧。**渡すと、かたまり（ルビ・傍点）の中の用語も
   *   引ける**（2026-09-21）。3段の決め方そのものは変えていない
   */
  function pickMenuTerm(clickOffset, selection, spans, atoms) {
    const hasRange =
      selection && typeof selection.end === "number" &&
      selection.end > selection.start;

    // 1. 押したところが選択の中なら、選んだものを引く
    if (hasRange && clickOffset !== null &&
        clickOffset >= selection.start && clickOffset <= selection.end) {
      for (const span of spans) {
        if (span.start < selection.end && span.end > selection.start) {
          return span;
        }
      }
      // 選択の中に用語が無いなら、押した位置で引き直す（下へ落ちる）
    }

    // 2・3. 押した位置。取れなければカーソル（縮退した選択）の位置
    let offset = clickOffset;
    if (offset === null && selection && selection.end === selection.start) {
      offset = selection.start;
    }
    if (offset === null) return null;

    return composeTermForOffset(atoms, offset, spans);
  }

  /* ── 写す・貼る（設計書6.12.8） ────────────────── */

  /**
   * 自前のクリップボードの形。**記法をそのまま載せる箱**である。
   *
   * 貼り先がこの形を読めるのは、この画面（と、同じ拡張機能の別の窓）だけ。
   * ほかの場所へ貼ると、その場所が読める形（投稿サイトの記法つきの素のテキスト／
   * HTML）が使われる。
   */
  const COMPOSE_NOTATION_FLAVOR = "application/x-novelai-notation";

  /** HTMLへ載せる前に、記号を逃がす（& を先にしないと二重に逃げる） */
  function composeEscapeHtml(text) {
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  /**
   * 写すときの3つの形（作者の裁定、2026-09-21。素のテキストは 2026-09-25 朝）。
   *
   * 作者の言葉：「通常のコピー」＝「text とルビ等を持ったコピーで、
   * ルビが可能なエディターに貼り付けたらルビごと」。**貼り先が選べるように、
   * 3つ同時に載せる。**
   *
   * - plain（text/plain）……**投稿サイトの記法つき**（｜漢字《かんじ》）。
   *   メモ帳・素のエディタへ貼ったときに、ルビが記法ごと入る。
   *   2026-09-21 から 09-25 までは「字だけ」にしていたが、素のエディタへ
   *   貼るとルビが消えるので、作者の答え「記法ごと貼りたい」で改めた
   *   （実機確認リスト F-27）。**拡張機能の中だけの記法（{漢字|かんじ}）は
   *   外へ出さない**——0.74.12 より前はそれがメモ帳へそのまま入っていた
   * - html（text/html）……ruby 要素と em.emphasis。
   *   ルビを組めるエディタ（Word・note など）へ貼ると、ルビごと入る。
   *   HTML を読める貼り先は html のほうを取るので、plain を変えても変わらない
   * - notation（自前の形）……記法のまま。この面へ貼り戻すと元に戻る。
   *   **貼り付けはこちらを先に読む**ので、plain が記法つきでも二重にならない
   *
   * **.txt（投稿サイトの記法）は、書いてあるとおりに載せる。** 縦線の有無も
   * 傍点の書き方も作者が選んだ形で、.txt はその形を保つ決まりである。
   * **.md は投稿サイトの記法へ直す。** 傍点だけはサイトで書き方が違うので、
   * 作品の投稿先（投稿状態の台帳）から拡張機能側が決めて渡す
   * （「composeCopyEmphasis」。変換の規則は core/ruby.ts の toSiteNotation と同じ）。
   *
   * @param notation 選んだ範囲の**記法のままの文字列**
   * @param mode "curly"（.md）か "site"（.txt）
   * @param emphasis 傍点の書き方。"kakuyomu"（《《強調》》）か "narou"（｜強調《・・》）
   */
  function composeCopyPayloads(notation, mode, emphasis) {
    const source = composeNormalizeNewlines(notation);
    const plain = [];
    const html = [];
    for (const line of source.split("\\n")) {
      let marked = "";
      let rich = "";
      for (const part of composeParts(line, mode)) {
        if (part.kind === "ruby") {
          marked += "｜" + part.base + "《" + part.reading + "》";
          rich +=
            "<ruby>" + composeEscapeHtml(part.base) +
            "<rt>" + composeEscapeHtml(part.reading) + "</rt></ruby>";
        } else if (part.kind === "emphasis") {
          marked +=
            emphasis === "narou"
              ? "｜" + part.base + "《" +
                "・".repeat(Array.from(part.base).length) + "》"
              : "《《" + part.base + "》》";
          rich +=
            '<em class="emphasis">' + composeEscapeHtml(part.base) + "</em>";
        } else {
          // **書きかけの記法は、記法のまま残す。**
          // composeParts が平文へ落とすのは「読み仮名が空のルビ」などで、
          // 本文を消さないための扱いである。ここで畳むと字が減る
          marked += part.src;
          rich += composeEscapeHtml(part.src);
        }
      }
      plain.push(marked);
      html.push(rich);
    }
    return {
      // .txt は組み直さない（書いてある記法がそのまま作品の記法）
      plain: mode === "site" ? source : plain.join("\\n"),
      html: html.join("<br>"),
      notation: source
    };
  }

  /**
   * 貼り付けで使う文字列を選ぶ。
   *
   * **自前の形を先に読む**（記法が戻る）。無ければ今までどおり字だけ。
   * 外から来たものは記法を持っていないので、平文として入る。
   */
  function composePastePick(data) {
    if (!data) return "";
    // getData は、その形が無ければ空文字を返す（例外は投げない）
    const own = data.getData(COMPOSE_NOTATION_FLAVOR);
    if (own) return own;
    return data.getData("text/plain");
  }

  /**
   * 字を揃えるための印（縦中横・三点リーダ・ダッシュ）のうち、その節点が
   * 入っているものが占める範囲（記法の位置）を返す。入っていなければ null。
   *
   * **親をたどらずに atom から探す。** 印は素の span なので、中の文字は
   * text の atom として数えられ、その atom は親（＝印の span）を覚えている。
   * 親をたどる版（composeEllipsisAncestor）は本物の DOM でしか動かないが、
   * こちらは位置の一覧だけで決まるので、そのまま測れる。
   */
  function composeMarkRangeOf(atoms, node) {
    let span = null;
    for (const atom of atoms) {
      if (atom.kind !== "text" || atom.node !== node) continue;
      const parent = atom.parent;
      const name =
        parent && parent.getAttribute ? parent.getAttribute("class") : null;
      if (name !== "ellipsis" && name !== "dash" && name !== "tcy") return null;
      span = parent;
      break;
    }
    if (span === null) return null;
    /*
      **印の中が複数の節点に割れていることがある**（中で打った直後など）。
      端の境目を知りたいので、同じ印に属する atom を全部見て外側を取る
    */
    let start = null;
    let end = null;
    for (const atom of atoms) {
      if (atom.parent !== span) continue;
      if (start === null || atom.start < start) start = atom.start;
      if (end === null || atom.end > end) end = atom.end;
    }
    return start === null ? null : { start: start, end: end };
  }

  /**
   * 矢印で動いたあと、カーソルが**字を揃えるための印**の中に入って
   * しまっていたら、印を丸ごと跨いでどちら側へ出すかを返す。
   * 出す必要がなければ null。
   *
   * **なぜ要るか**（作者の実機報告、2026-09-22）——「原稿エディター縦書きで
   * 矢印でカーソル移動をしている際、縦中横の文字を通ると、縦移動と横移動が
   * 変わります。下を押しているのに左に動きます」。span.tcy は
   * text-combine-upright で中が**横組み**になるので、カーソルがその中へ
   * 入った瞬間、ブラウザは次の矢印を横書きとして解釈する。
   *
   * **向きは、押した鍵ではなく動いた実績で決める。** 縦書きでの矢印の
   * 解釈はブラウザ任せなので、自前で真似すると必ずどこかで食い違う。
   * 動く前と後の位置を比べれば、どちらへ進んでいたかは確かに分かる。
   * 比べられないとき（動けなかったとき）だけ、鍵から当てる。
   *
   * @param atoms composeAtoms(compose)
   * @param at { node, offset, before, key, vertical }
   *   node/offset … 動いた**あと**のカーソル（Shift つきなら focus 側）
   *   before … 動く**前**の記法の位置（数えられなければ null）
   * @returns "before"（手前の境目へ）／"after"（後ろの境目へ）／null
   */
  function composeEscapeAfterArrow(atoms, at) {
    if (!at || !at.node) return null;
    const mark = composeMarkRangeOf(atoms, at.node);
    if (mark === null) return null;
    const now = composePointToOffset(atoms, at.node, at.offset);
    const before = at.before;
    const forward =
      typeof before === "number" && before !== now
        ? before < now
        : composeArrowGoesForward(at.key, at.vertical === true);
    return forward ? "after" : "before";
  }

  /* ── 字の見張り（作者の実機報告、2026-10-01） ──
     画面には見えていた約100字が、本文にもコピーにも入らなかった。直列化
     （composeDomToNotation）の読み落としは直したが、**まだ知らない形が
     あるかもしれない**。そこで、組み立てた本文と画面の字を**別々の道で**
     数えて突き合わせる。食い違ったら記録を残し、「本文をコピー」は画面の
     字も一緒に写す（記法が崩れても字は失わない）。 */

  /**
   * 画面に見えている素の字（ルビの読み仮名も見えているので含める）。
   * 行の入れ物と途中の br で改行する（写したものを作者が読めるように）。
   * **かたまりも中の字を読む**——記法（data-src）には頼らない。
   */
  function composeShownPlainText(root) {
    const out = { text: "", open: false };
    composeShownWalk(root, out);
    return out.text;
  }

  function composeShownWalk(node, out) {
    const kids = node.childNodes;
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      if (kid.nodeType === 3) {
        out.text += composePlainOf(kid);
        out.open = true;
        continue;
      }
      if (kid.nodeType !== 1) continue;
      if (kid.nodeName === "RP") continue;
      if (kid.nodeName === "BR") {
        if (i !== kids.length - 1) out.text += "\\n";
        continue;
      }
      if (composeIsBlock(kid.nodeName)) {
        if (out.open) out.text += "\\n";
        out.open = true;
      }
      composeShownWalk(kid, out);
    }
  }

  /**
   * 組み立てた本文と画面の字を突き合わせる。画面の字を DOM から読むのはここ、
   * 突き合わせの決まりは core/editorRules.ts（composePlainCountMismatch）。
   *
   * @returns 食い違っていなければ null。食い違っていれば両方の字数と画面の字
   */
  function composePlainMismatch(root, notation, mode) {
    return composePlainCountMismatch(composeShownPlainText(root), notation, mode);
  }
  /* compose:end */

  /**
   * 位置の一覧は、変わるまで使い回す。
   *
   * 4万字の原稿ではかたまりが数千になる。マウスを動かすたび・色を置くたびに
   * 数え直すと、**打つ手より先に画面が重くなる**。DOMを変えるのは入力と
   * 組み直しだけなので、そこで捨てれば古いものは残らない。
   */
  let composeAtomsCache = null;
  function composeCurrentAtoms() {
    if (composeAtomsCache === null) composeAtomsCache = composeAtoms(compose);
    return composeAtomsCache;
  }
  function composeInvalidate() {
    composeAtomsCache = null;
  }

  /* ── 面の出し入れ ──────────────────────────── */

  /** 中身を空にする（innerHTML を使わない。組み立ては節点で行う） */
  function composeClear() {
    while (compose.firstChild) compose.removeChild(compose.firstChild);
  }

  /**
   * **安全弁。** 記法→DOM→記法 が元の本文と一致するときだけ、組んだものを返す。
   *
   * 一致しないまま面へ入れると、次に打った瞬間に**壊れた本文が文書へ入る**。
   * 一致しないのは、この面が扱えない文字（U+00A0 など）が原稿にあるとき。
   * **黙って直さずに、入らない。**
   */
  function composeBuildChecked(text) {
    const wanted = composeNormalizeNewlines(text);
    // **記法は原稿の種類で決まる**（.txt は投稿サイトの記法で組む）。
    // 安全弁は記法によらず同じ——組み直したものが元と1文字でも違えば入らない
    const built = composeBuildFragment(wanted, document, composeNotation);
    if (composeDomToNotation(built) !== wanted) return null;
    return { fragment: built, text: wanted };
  }

  function composeEnter() {
    const built = composeBuildChecked(write.value);
    if (!built) {
      note.textContent =
        "組んで書くは、この原稿では開けませんでした。" +
        "組み直したものが元の本文と一致しないため、書き換わる恐れがあります" +
        "（「書く」面はこれまでどおり使えます）";
      vscode.postMessage({
        type: "log",
        text: "組んで書く：記法→DOM→記法 の往復が一致しないため開きませんでした",
      });
      return;
    }
    // **面を変えるときは読み上げを止める**（設計書6.42）。光らせる仕掛けが
    // 面ごとに違う（打つ面は選択、こちらは Highlight API）ので、跨がせない
    aloudFinish();
    // カーソルは、打つ面で見ていたところから続ける
    const at = write.selectionStart;
    composeOn = true;
    compose.setAttribute("contenteditable", "true");
    try {
      // 改行で作られる入れ物を p に揃える（既定は環境によって違う）
      document.execCommand("defaultParagraphSeparator", false, "p");
    } catch (error) {
      /* 効かない環境でも、直列化の側で入れ物の違いを吸収する */
    }
    composeClear();
    compose.appendChild(built.fragment);
    composeInvalidate();
    paint();
    remember();
    enterSurface(compose);
    composeRestoreCaret({ start: at, end: at });
    composeScheduleHighlight();
  }

  /**
   * 打つ面へ戻す。**実験が転んでも、いままでの書き方は無傷で残る**
   *
   * place は、届いた本文で戻るときのカーソル（届いた本文の位置）。無ければいまの選択
   */
  function composeLeave(place) {
    if (!composeOn) return;
    // 面が変わると、読んでいる文の光らせ方も変わる（設計書6.42）
    aloudFinish();
    const at = place ? place : composeSelectionNow();
    composeOn = false;
    composeMenuAt = null;
    composeWantSelect = null;
    composeWantSelectShown = null;
    composePending = null;
    composeClearHighlights();
    compose.setAttribute("contenteditable", "false");
    composeClear();
    paint();
    remember();
    /*
      **打つ面の目印は、この面にいる間ずっと古いままだった**（組んで書く面は
      目印を使わないので、更新もされない）。出し直す前に、いまの本文と
      合っているかを確かめる——合っていなければ隠れたままになる
    */
    applyMarksIfMatch();
    write.focus();
    if (at) {
      try {
        write.setSelectionRange(at.start, at.end);
      } catch (error) {
        /* 範囲外なら諦める */
      }
    }
  }

  /*
    **組んで書くをやめるボタンも外した**（作者の指示、2026-08-29。
    組んで書くが標準）。composeLeave は残す——安全弁が届いた本文を
    組み直せないと判断したとき（composeApplyText）に、この面から
    「書く」面へ落とすのに要る。落ちた先の textarea では、これまでどおり
    普通に打てる。
  */

  /* ── 本文の往復 ────────────────────────────── */

  /**
   * 打たれた本文を、そのまま文書へ返す（打つ面の send と同じ流儀）。
   *
   * **打つ面の値も揃えておく。** 面を出たあと、そのまま続けて打てるように
   * するためで、字数の数え直し（updateCount）もこの値を見ている。
   */
  /**
   * 前に記録した食い違い。**同じ食い違いを打鍵のたびに記録しない**
   * （組み直したかたまりの数と、両方の字数で見分ける）
   */
  let composeWatchLast = "";

  /**
   * 本文の字と画面の字を見張る（作者の実機報告、2026-10-01）。
   *
   * - ルビ・傍点の中に字が入っていて、見えている字で記法を組み直した
   * - 組み立てた本文の字数と、画面に見えている字数が食い違った
   *
   * のどちらかなら、操作ログへ1行残す。**本文は変えない**（組み直しは
   * 直列化の側で済んでいる。ここは記録だけ）。
   */
  function composeWatchPlain(text) {
    const atoms = composeCurrentAtoms();
    let repaired = 0;
    for (const atom of atoms) {
      if (atom.repaired) repaired++;
    }
    const mismatch = composePlainMismatch(compose, text, composeNotation);
    const key = repaired + "/" +
      (mismatch ? mismatch.builtCount + "/" + mismatch.shownCount : "");
    if (key === composeWatchLast) return;
    composeWatchLast = key;
    if (repaired > 0) {
      vscode.postMessage({
        type: "log",
        text:
          "原稿エディタ（組んで書く）：ルビ・傍点の中に字が入っていたので、" +
          "見えている字で記法を組み直しました（" + repaired + "か所）",
      });
    }
    if (mismatch) {
      vscode.postMessage({
        type: "log",
        text:
          "原稿エディタ（組んで書く）：本文の字数（" + mismatch.builtCount +
          "字）と画面に見えている字数（" + mismatch.shownCount +
          "字）が食い違っています（空白・改行を除く）。" +
          "「本文をコピー」では画面の字も一緒に写します",
      });
    }
  }

  function composeSend(force) {
    // DOMは打たれるたびに変わる。**位置の一覧は必ず数え直す**
    composeInvalidate();
    const text = composeDomToNotation(compose);
    // **送らずに戻る前に見張る。** 字が本文へ入らないときは本文が変わらず、
    // 下の「同じ本文なら送らない」で黙って戻ってしまう（2026-10-01の症状）
    composeWatchPlain(text);
    // force：同じ本文でも送り直す（返事の来ない便の送り直し。設計書6.25.9）
    if (!force && text === current) return;
    current = text;
    rememberSent(text);
    write.value = text;
    postEdit(text);
    updateCount();
  }

  /**
   * 外から届いた本文を当てる。
   *
   * **自分の書き換えが返ってきたら触らない。** 組み直すとカーソルが飛び、
   * ブラウザの取り消し履歴（Ctrl+Z）まで壊れる。
   */
  function composeTakeIncoming(text, undoCaret) {
    // 自分の書き換えの返事は、いつ届いても触らない（打つ面と同じ理由。
    // 変換中に溜めると、確定のあとに古い本文で組み直して確定した語が消える）
    if (isOwnEcho(text)) return;
    if (composing || settling) {
      // 確定するまで覚えておく。**いま組み直すと変換が壊れる**（確定した字を送るまでも同じ）
      composePending = text;
      if (settling && composeNormalizeNewlines(text) === composeDomToNotation(compose)) setEditBase(text);
      return;
    }
    const shown = composeDomToNotation(compose);
    // 画面の字が届いた本文と同じ＝取り込んだ。次の便の元にする（設計書6.25.9）
    if (composeNormalizeNewlines(text) === shown) { setEditBase(text); return; }
    logRebuildFromIncoming("組んで書く", text, shown.length);
    forgetSent();
    write.value = text;
    /*
      **取り消し・やり直しなら、戻した箇所へ置く**（設計書6.25.8）。
      この面は組み直すたびにカーソルを置き直すので、置く先を指定できる。
      指定しなければ今までどおり（いまの選択をそのまま戻す）。
    */
    if (typeof undoCaret === "number") {
      const at = Math.max(0, Math.min(text.length, undoCaret));
      composeWantSelect = { start: at, end: at };
      composeWantSelectShown = null;
    }
    composeApplyText(text);
    // 届いた本文で組み直した（組めずに打つ面へ戻ったときも、打つ面がこの本文になる）
    setEditBase(text);
  }

  /**
   * 組み直す。**カーソルは記法の位置で覚えて、位置で戻す**（最善努力）。
   *
   * ルビの前後や行の頭など、同じ位置に戻せないことはある。完全でなくてよい
   * ——**外からの書き換えは頻繁には来ない**（AIの適用・別の窓での編集）。
   */
  function composeApplyText(text) {
    const wanted = composeWantSelect;
    const at = composeCaretForRebuild(text);
    const built = composeBuildChecked(text);
    if (!built) {
      // 組み直せない本文が届いた。**この面に留まらない**
      composeLeave(at);
      note.textContent =
        "組んで書くを閉じました。届いた本文をそのまま組み直せないため、" +
        "「書く」面へ戻しています";
      vscode.postMessage({
        type: "log",
        text: "組んで書く：届いた本文の往復が一致しないため面を閉じました",
      });
      return;
    }
    // 取り消しで戻した所・選び直す所が決まっているときは、前のカーソルの語へ戻さない
    const restoreInside = composeKeepInside(text, wanted !== null && at === wanted);
    composeClear();
    compose.appendChild(built.fragment);
    composeInvalidate();
    composeRestoreCaret(at);
    restoreInside();
    composeScheduleHighlight();
  }

  /**
   * 組み直したあとに置くカーソル（記法の位置。届いた本文 text の側）。
   * 選び直したい範囲があればそれ、無ければいまの選択。
   */
  function composeCaretForRebuild(text) {
    // 選び直しは、その位置の本文が届いたときだけ当てる（ほかの本文では、別の字を選ぶ）
    const other =
      composeWantSelect !== null && composeWantSelect.forText !== undefined && textHash(text) !== composeWantSelect.forText;
    let at = other ? null : composeWantSelect;
    if (at === null) {
      /*
        **いまの選択は、画面の本文（届く前）の位置。** そのまま戻すと、上に行が増えただけで別の行に
        ずれ、続けて打った字がそこへ入った（2026-12-23）
      */
      const now = composeSelectionNow();
      if (now !== null) at = caretRangeAcross(composeDomToNotation(compose), text, now.start, now.end);
    }
    if (at === composeWantSelect && composeWantSelect !== null && composeWantSelectShown !== null) {
      /*
        **選び直しを当てたあとで作者が動かしていたら、作者のカーソルを保つ**
        （composeWantSelectShown の説明）。選び直しの位置は届いた本文の位置だが、
        いまのカーソルは画面の本文（届く前）の位置なので、同じ行の同じ所へ移す
      */
      const now = composeSelectionNow();
      const moved =
        now === null ||
        // 傍点の語の中はどこも「語の頭」と数えるので、位置だけでは語の中を押したことが分からない
        handActs !== notationAskedAt ||
        now.start !== composeWantSelectShown.start ||
        now.end !== composeWantSelectShown.end;
      if (moved && now !== null) {
        at = caretRangeAcross(composeDomToNotation(compose), text, now.start, now.end);
        vscode.postMessage({
          type: "log",
          text:
            "原稿エディタ（組んで書く）：選び直しのあとで動かしたカーソルを、" +
            "届いた本文で組み直したあとも保ちました",
        });
      }
    }
    composeWantSelect = null;
    composeWantSelectShown = null;
    return at;
  }

  compose.addEventListener("input", function (event) {
    composeInvalidate();
    // **変換中は送らない**（確定前の文字を本文へ入れると二重に入る）。
    // 変換の終わりの合図を取りこぼして印が立ったままなら、ここで下ろす
    if (holdForComposition(event, "組んで書く")) return;
    // 打った字が、字を揃えるための印の中へ入ってしまっていたら外す
    composeUnwrapStaleMarks();
    composeSend();
    composeScheduleHighlight();
    composeRepaintMemos();${noteHook("typed")}
  });

  /**
   * 中身が規則に合わなくなった印（縦中横・三点リーダ・ダッシュ）を外す。
   *
   * **打つ前に逃がすだけでは足りなかった**（composeEscapeEllipsis）。
   * 印のすぐ手前の境目にカーソルがあるとき、外へ出したつもりでも
   * Chromium は打った字を span の中へ入れる——作者の実機報告、2026-09-21
   * 「11の前に『あ』を入力したら縦中横への巻き込みが発生しました」。
   * 「あ11」が縦中横のかたまりとして1文字ぶんの幅へ詰め込まれ、読めなくなる。
   *
   * そこで**打ったあとに直す。** どれを外すかは composeMarkIsStale が決める。
   *
   * **本文は変わらない。** 直列化（composeDomToNotation）は素の span の
   * 中身をそのまま拾うので、印が付いていてもいなくても同じ文字列になる。
   * これは見た目だけの手当てで、面を組み直せば正しい印が付き直る。
   *
   * **かたまり（ルビ・傍点）には触らない**（data-src を持つ別物で、
   * そもそも中へカーソルが入らない）。
   */
  function composeUnwrapStaleMarks() {
    // **変換中は DOM を触らない。** 触ると変換そのものが壊れる（設計書6.34）
    if (composing) return;
    const marks = compose.querySelectorAll("span.tcy, span.ellipsis, span.dash");
    const stale = [];
    for (const span of marks) {
      const name = span.getAttribute("class");
      const value = span.textContent || "";
      if (composeMarkIsStale(name, value)) {
        stale.push(span);
      } else if (name === "dash") {
        // 印の中でダッシュを打ち足した・消したときは本数が変わる。
        // 詰めた分と返す余白を数え直さないと、後ろの字がずれる
        composeDashFit(span, value.length);
      }
    }
    if (stale.length === 0) return;
    /*
      外すと DOM が変わるので、**位置は記法で覚えて、記法で戻す。**
      印は本文の字数を1文字も占めないため、外す前後で記法の位置は動かない
      ——つまりカーソルは打った字の直後に残る
    */
    // 位置の一覧は、いまの DOM から数え直す（確定直後は古い控えが残る）
    composeInvalidate();
    const at = composeSelectionNow();
    const touched = [];
    for (const span of stale) {
      const parent = span.parentNode;
      if (!parent) continue;
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      parent.removeChild(span);
      touched.push(parent);
    }
    /*
      隣り合ったテキストノードを1つにまとめる。並んだまま残すと、
      次に打つ字がどちらのノードへ入るかで位置の数え方が変わる
    */
    for (const parent of touched) {
      if (parent.normalize) parent.normalize();
    }
    composeInvalidate();
    composeRestoreCaret(at);
  }

  /**
   * 行の付箋らしさ（設計書6.40.3）と、脚本の行の種別（設計書6.70）を
   * 付け直す。
   *
   * **脚本の種別も、打つほど変わる**（行頭に柱の記号を足した瞬間に柱になり、
   * 役名を書いた瞬間にセリフになる）。付箋とまったく同じ事情なので、
   * 道を分けずにここへ乗せる。
   *
   * **class 属性しか触らない。** ノードを足したり消したりすると
   * DOM→記法の直列化がずれる（＝本文が壊れる）。見た目だけを変える。
   *
   * **打たれるたびに呼ぶ。** 組み直し（composeApplyText）は、打った本文が
   * 返ってきたときには走らない（往復が一致するので早く戻る）ので、
   * ここで当て直さないと、印を打っても色が付かないまま残る。
   *
   * **変換中は呼ばない**（呼び出し側が確定を待つ）。確定前の文字を含む
   * 行の属性を書き換えると、変換そのものに障ることがある。
   */
  function composeRepaintMemos() {
    const rows = [];
    for (const element of compose.querySelectorAll("p, div")) {
      // 行の入れ物だけを見る（ルビの中の要素は行ではない）
      if (element.parentNode !== compose) continue;
      rows.push(element);
    }${noteHook("repaint")}
    // 囲み（<!-- ～ -->）は前後の行で決まるので、全行から一度に決める
    const texts = rows.map(function (element) { return element.textContent || ""; });
    const memoClasses = memoClassesOf(texts);
    rows.forEach(function (element, index) {
      composeSetLineClass(element, composeLineClass(texts[index], element, memoClasses[index]));
    });
  }

  // 印を立てる受け口（すぐ下）より先に張る。選んでいなければすぐ抜ける
  compose.addEventListener("compositionstart", composeCutAcrossLines);
  /*
    **変換中は印を立てるだけにする**（作者の依頼、2026-09-24。設計書6.34.5）。
    0.74.10〜0.83.4 は、変換中の範囲へ色を置くために compositionstart で位置を
    読み、compositionupdate（1字ごと）で全文の位置一覧を数え直していた。
    作者が入力の反応の悪さを感じたので、色ごと取り除いた。ここへ処理を
    足すと、変換中の1字ごとに走る
  */
  compose.addEventListener("compositionstart", function () {
    composing = true;
  });

  /**
   * 変換の始まりに、**行をまたいで選んだ範囲を先に自前で消す**（2026-12-20。設計書6.34.5）。
   *
   * 始まりの合図は、ブラウザが選んだ字を消すより先に来る。ブラウザに任せると、行の入れ物を
   * つなぎながら変換の途中の字を2つの行へ置き、確定したあとも片方が原稿に残った
   * （「木⏎次の」を選んで「か→書く」と変換すると、余分な「か」が次の行に残る）。
   * 1行の中の範囲はブラウザに任せる（今までどおり）。**DOM を触るのはここだけで、変換の途中は触らない**
   */
  function composeCutAcrossLines() {
    if (!composeOn || reviewLocked || rlOn || composeOpenChunks.length > 0) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    composeInvalidate();
    const at = composeSelectionNow();
    if (!at || at.start >= at.end) return;
    const text = composeDomToNotation(compose);
    if (text.slice(at.start, at.end).indexOf("\\n") < 0) return;
    composeWantSelect = { start: at.start, end: at.start };
    composeWantSelectShown = null;
    composeApplyText(text.slice(0, at.start) + text.slice(at.end));
    // 組み直せずに打つ面へ戻ったときは、打つ面の本文で送る（原稿（note）の noteApplyText と同じ）
    if (composeOn) composeSend();
    else send();
  }
  compose.addEventListener("compositionend", function () {
    composing = false;
    settling = true;
    // 確定ぶんが入るのは、この直後のことがある（打つ面と同じ理由）
    setTimeout(function () {
      settling = false;
      /*
        **この面から出たあとなら何もしない**（2026-11-30）。変換中にボタンを押して面を
        替えると、終わりの合図は出る前に来るが、この1周あとは出たあとに走る。出るときに
        面の中身は空にしてある（composeLeave）ので、ここで送ると**空の本文が文書へ入る**
        （右傍線で変換中に縦書きにして、画面の自動テストで踏んだ）。出る道が先に送る（rlEnter）
      */
      if (!composeOn) return;
      // **確定した字が印の中へ入っていたら、ここで外す**（変換中は触れない）
      composeUnwrapStaleMarks();
      composeSend();
      const waiting = composePending;
      composePending = null;
      /*
        **打った内容のほうを優先する**（打つ面の flushPending と同じ決まり。
        実機確認 2026-09-08「変換を確定するとカーソルが語の途中に残る」）。
        変換中に溜めた本文は、いま確定した語を含まない**古い本文**である。
        それで面を組み直すと、確定した語が画面から一度消え、カーソルは
        古い本文の中へ落ちる（次の返事で語は戻るが、カーソルは戻らない）。
        いま送った本文の返事がすぐ届いて画面と文書を揃えるので、
        溜めた分は捨ててよい。捨てたことは記録に残す（外からの書き換えが
        本当にあった場合の手がかり）。
      */
      if (waiting !== null) {
        if (composeNormalizeNewlines(waiting) !== composeDomToNotation(compose)) {
          vscode.postMessage({
            type: "log",
            text:
              "組んで書く：変換中に届いた本文（" + waiting.length + "字）は、" +
              "確定した語を含まないので使わず、いま打った本文を優先しました",
          });
        }
      }
      composeScheduleHighlight();
      // 変換で確定した行が付箋になったかもしれない（設計書6.40.3）
      composeRepaintMemos();
    }, 0);
  });

  /**
   * カーソルが**字を揃えるための印**の中にいるなら、その印を返す。
   *
   * 印は3種類ある——三点リーダ（span.ellipsis）・ダッシュ（span.dash）・
   * 縦中横の半角数字（span.tcy）。**どれも素の span なので、中へカーソルが
   * 入る**（かたまりにすると縦書きで隙間が出るうえ、中の字を直せなくなる）。
   * 逃がす扱いは3つとも同じでよい。
   *
   * **縦中横は特に効く。** 「12」の span の中で「3」を打つと、
   * 3文字が1文字ぶんの幅へ詰め込まれて読めなくなる（打った本文は
   * 正しいままで、面を組み直せば「123」は横倒しに戻る）。
   */
  function composeEllipsisAncestor(node) {
    let at = node;
    while (at && at !== compose) {
      const name =
        at.nodeType === 1 && at.getAttribute ? at.getAttribute("class") : null;
      if (name === "ellipsis" || name === "dash" || name === "tcy") return at;
      at = at.parentNode;
    }
    return null;
  }

  /**
   * 打つ前に、カーソルを**字を揃えるための印**（三点リーダ・ダッシュ）の
   * 外へ出す。
   *
   * どちらも素の span で出している（かたまりにすると縦書きで隙間が出る。
   * composeBuildEllipsis 参照）。素の span は中へカーソルが入るので、
   * **そこで打った字が、印に掛けた書式（回転・書体）を受け継ぐ。**
   *
   * 打った字が本文として正しいことは変わらない（直列化は中の文字も拾う）
   * ので、**これは見た目だけの話**で、面を組み直せば直る。それでも、
   * 打つたびに字が横倒しになるのは目障りなので、先に外へ逃がしておく。
   *
   * **変換中（IME）は触らない。** 変換の途中で選択を動かすと、日本語入力の
   * 側が持っている位置とずれて、変換そのものが壊れる。
   */
  function composeEscapeEllipsis(kind) {
    if (composing) return;
    // 文字を入れる操作だけ。消す操作でずらすと、消える字が変わってしまう
    if (kind.indexOf("insert") !== 0) return;
    if (kind === "insertCompositionText") return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!range.collapsed) return;
    const span = composeEllipsisAncestor(range.startContainer);
    if (!span || !span.parentNode) return;
    // 先頭にいるなら手前へ、それ以外は後ろへ出す（打った字が同じ側に残る）
    const atHead =
      range.startOffset === 0 &&
      (range.startContainer === span ||
        range.startContainer === span.firstChild);
    const moved = document.createRange();
    if (atHead) moved.setStartBefore(span);
    else moved.setStartAfter(span);
    moved.collapse(true);
    selection.removeAllRanges();
    selection.addRange(moved);
  }

  /**
   * 矢印で**字を揃えるための印**の中へ入ってしまったカーソルを、外へ出す。
   *
   * 打つ前の逃がし（composeEscapeEllipsis）は beforeinput の打鍵しか
   * 見ていないので、矢印では呼ばれない。そのため縦中横（span.tcy）の中で
   * カーソルが止まり、**そこから先の矢印が横書きとして解釈される**
   * ——作者の実機報告、2026-09-22「下を押しているのに左に動きます」。
   *
   * **既定の動きを止めない。** 縦書きでの矢印の解釈を自前で作り直すと、
   * 行を跨ぐときや折り返しで必ず食い違う。ブラウザに動かさせてから、
   * 入り込んでいたら置き直す（setTimeout(0) は、既定の移動が済んだあと）。
   *
   * @param before 動く前の記法の位置
   * @param key 押された矢印
   * @param extend Shift つきか（選んだ範囲を伸ばす）
   */
  function composeEscapeArrowNow(before, key, extend) {
    // **変換中は触らない**（選択を動かすと変換そのものが壊れる）
    if (composing) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const node = selection.focusNode;
    if (!node || !compose.contains(node)) return;
    const side = composeEscapeAfterArrow(composeCurrentAtoms(), {
      node: node,
      offset: selection.focusOffset,
      before: before,
      key: key,
      vertical: document.body.classList.contains("vertical"),
    });
    if (side === null) return;
    /*
      **出す先は DOM の境目で取る**（記法の位置から引き直さない）。
      印が行の終わりにあると、記法の位置からは印の中の末尾しか作れず、
      外へ出たことにならない
    */
    const span = composeEllipsisAncestor(node);
    if (!span || !span.parentNode) return;
    const moved = document.createRange();
    if (side === "before") moved.setStartBefore(span);
    else moved.setStartAfter(span);
    moved.collapse(true);
    try {
      if (extend) {
        // **選び直さない。** anchor（選び始め）は据え置き、focus だけ動かす
        selection.extend(moved.startContainer, moved.startOffset);
        return;
      }
      selection.removeAllRanges();
      selection.addRange(moved);
    } catch (error) {
      /* 置けなければ諦める（最善努力。本文は壊れない） */
    }
  }

  /** 見張る矢印。修飾つき（Ctrl+→ の語送りなど）でも入り込みは起きる */
  const COMPOSE_ARROW_KEYS = {
    ArrowUp: true,
    ArrowDown: true,
    ArrowLeft: true,
    ArrowRight: true,
  };

  /* lineBoundary:start */
  /*
    ── Home／End は自前で動かす（作者の実機報告、2026-10-04。設計書6.25.9） ──
    行にルビ（編集できないかたまり）があると、Chromium の End は行末へ行かず、
    **そのルビの直後で止まった**（縦書きでも横書きでも。E2E で確かめた）。作者は
    傍点を付けた直後に End を押して「い」を打ち、字が行末でなく前のほうのルビの
    直後に入った。かたまりを開いてから動かしても、今度は読み仮名の中へ入った。

    そこで、**見えている行（折り返した1行。縦書きでは1列）の端**を、字の位置から
    自分で求めて置く。字とかたまりを順に並べ、カーソルのある行と同じ行に並ぶ
    最後（Home なら最初）の要素の外側へ置く。同じ行かは、横書きなら字の高さの
    中ほど、縦書きなら字の幅の中ほどが、行の字と半分以上ずれていないかで見る。
    Shift つきは選択を伸ばす。Ctrl つき（文書の頭・尻）はブラウザに任せる。
    もう見えている行の端にいるときは、段落（原稿の1行）の端へ動く（2回目の End／Home。
    作者の裁定 2026-10-04、VS Code と同じ）。
  */
  /** 段落の中の字とかたまりを、本文の順に並べる（位置と見た目の箱つき） */
  function composeLineItems(line) {
    const items = [];
    const walk = function (node) {
      const kids = node.childNodes;
      for (let i = 0; i < kids.length; i++) {
        const kid = kids[i];
        if (kid.nodeType === 3) {
          const value = kid.nodeValue || "";
          for (let k = 0; k < value.length; k++) {
            const range = document.createRange();
            range.setStart(kid, k);
            range.setEnd(kid, k + 1);
            items.push({
              rect: range.getBoundingClientRect(),
              start: { node: kid, offset: k },
              end: { node: kid, offset: k + 1 },
            });
          }
          continue;
        }
        if (kid.nodeType !== 1 || kid.nodeName === "BR") continue;${noteHook("lineItems")}
        if (kid.getAttribute && kid.getAttribute("data-src")) {
          // かたまりは1つの要素として並べる。箱は親文字の側（読み仮名を除く）
          let rect = kid.getBoundingClientRect();
          for (const part of kid.childNodes) {
            if (part.nodeType === 3 && (part.nodeValue || "") !== "") {
              const range = document.createRange();
              range.selectNodeContents(part);
              rect = range.getBoundingClientRect();
              break;
            }
          }
          items.push({
            rect: rect,
            start: { node: node, offset: i },
            end: { node: node, offset: i + 1 },
          });
          continue;
        }
        walk(kid);
      }
    };
    walk(line);
    return items;
  }

  /**
   * Home／End で、見えている行の端へ動かす。
   * @returns 自分で動かしたか（false ならブラウザに任せる）
   */
  function composeMoveToLineBoundary(toEnd, extend) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    const focusNode = selection.focusNode;
    if (!focusNode || !compose.contains(focusNode)) return false;
    let line = focusNode;
    while (line && line.parentNode !== compose) line = line.parentNode;
    if (!line || line.nodeType !== 1) return false;
    const items = composeLineItems(line);
    if (items.length === 0) return false;
    const caret = document.createRange();
    try {
      caret.setStart(focusNode, selection.focusOffset);
    } catch (error) {
      return false;
    }
    caret.collapse(true);
    // カーソルの後ろの最初の要素
    let next = items.length;
    for (let i = 0; i < items.length; i++) {
      if (caret.comparePoint(items[i].start.node, items[i].start.offset) >= 0) {
        next = i;
        break;
      }
    }
    // どの行にいるか：End は手前の字の行、Home は後ろの字の行（押し直しても動かない）
    let anchorIndex = toEnd ? next - 1 : next;
    if (anchorIndex < 0) anchorIndex = 0;
    if (anchorIndex >= items.length) anchorIndex = items.length - 1;
    const vertical = document.body.classList.contains("vertical");
    const center = function (rect) {
      return vertical ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
    };
    const span = function (rect) {
      return vertical ? rect.width : rect.height;
    };
    const anchorRect = items[anchorIndex].rect;
    const sameLine = function (rect) {
      const tolerance = Math.max(span(anchorRect), span(rect)) / 2;
      return Math.abs(center(rect) - center(anchorRect)) < tolerance;
    };
    let target = anchorIndex;
    if (toEnd) {
      while (target + 1 < items.length && sameLine(items[target + 1].rect)) target++;
    } else {
      while (target - 1 >= 0 && sameLine(items[target - 1].rect)) target--;
    }
    /*
      **もう見えている行の端にいれば、段落（原稿の1行）の端へ**（作者の裁定 2026-10-04。
      VS Code と同じ）。1回目は見えている行（縦書きでは列）の端、2回目で段落の端。
      折り返しの無い行なら、見えている行の端＝段落の端なので1回で着く
    */
    const atRowEnd = toEnd && next - 1 >= 0 && target === next - 1;
    const atRowHead = !toEnd && next < items.length && target === next;
    if (atRowEnd) target = items.length - 1;
    if (atRowHead) target = 0;
    const point = toEnd ? items[target].end : items[target].start;
    try {
      if (extend) selection.extend(point.node, point.offset);
      else selection.collapse(point.node, point.offset);
    } catch (error) {
      return false;
    }
    return true;
  }

  compose.addEventListener("keydown", function (event) {
    if (composing || event.isComposing) return;
    if (event.key !== "End" && event.key !== "Home") return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (composeMoveToLineBoundary(event.key === "End", event.shiftKey === true)) {
      event.preventDefault();
    }
  });
  /* lineBoundary:end */

  /* macCommandArrow:start */
  /*
    ── Mac の ⌘＋矢印（2027-01-01 に本物の打鍵で確かめた。設計書6.25.9） ──
    **縦書きの編集欄では、ブラウザが4つとも動かさない**（打鍵は届くが、編集の命令が起きない。横書きでは動く）。
    縦書きは自前で動かす。行き先は右の線の欄（rlKeyKind）と同じで、↑↓ が話の端、←→ が行の端。
    組んで書く面の ←→ は横書きでも自前で受ける。ブラウザに任せると、End と同じくルビの直後で止まる
  */
  function macCommandArrow(event) {
    if (!RL_MAC || composing || event.isComposing || event.keyCode === 229) return false;
    if (!event.metaKey || event.ctrlKey || event.altKey) return false;
    return COMPOSE_ARROW_KEYS[event.key] === true;
  }

  compose.addEventListener("keydown", function (event) {
    if (!macCommandArrow(event)) return;
    const toEnd = event.key === "ArrowDown" || event.key === "ArrowRight";
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      if (composeMoveToLineBoundary(toEnd, event.shiftKey === true)) event.preventDefault();
      return;
    }
    if (vertical === false) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !compose.contains(selection.focusNode)) return;
    const at = toEnd ? composeTextNow().length : 0;
    const point = composeOffsetToPoint(composeCurrentAtoms(), at);
    if (!point) return;
    event.preventDefault();
    if (event.shiftKey) selection.extend(point.node, point.offset);
    else selection.collapse(point.node, point.offset);
    composeNudgeIntoView(at);
  });

  write.addEventListener("keydown", function (event) {
    if (vertical === false || !macCommandArrow(event)) return;
    const selection = window.getSelection();
    if (!selection) return;
    event.preventDefault();
    const toEnd = event.key === "ArrowDown" || event.key === "ArrowRight";
    const ofText = event.key === "ArrowUp" || event.key === "ArrowDown";
    selection.modify(
      event.shiftKey ? "extend" : "move",
      toEnd ? "forward" : "backward",
      ofText ? "documentboundary" : "lineboundary"
    );
    // 自前で動かしたので、ブラウザは送ってくれない（縦書きは左へ進むので、終わりは負の向き）
    if (ofText) write.scrollLeft = toEnd ? -write.scrollWidth : 0;
  });
  /* macCommandArrow:end */

  /* lastLineNewline:start */
  /*
    ── 最後の行で「次の行へ進むキー」を押したら、改行を1つ足す（作者の依頼、2026-11-15。設計書6.25） ──
    横書きは ↓、縦書きは ←。カーソルが文書の末尾にあるときだけ足し、末尾の空行が2行になったら、それ以上は足さない。
    判定（行の数え方・最後の行か・足すか）は lastLineNewlineScript.ts の部品。
    **改行はふつうに打った Enter と同じ道で入れる**（execCommand。取り消し〔Ctrl+Z〕に乗り、
    input が起きて文書の改行の種類に合わせた書き戻しへ流れる）。ファイルへ直に書かない。
    動かす矢印の受け口（下の composeEscapeArrowNow）より先に張り、足したときはそちらへ行かせない
  */
${LAST_LINE_NEWLINE_SOURCE}
  /**
   * 組んで書く面：カーソルが文書の末尾にあるか（選んだ範囲なし・足してよい本文のときだけ true）。
   * 末尾にあるときだけ足す（1.0.11。最後の行の途中で足すと行を割って字を押し出したため）
   */
  function lastLineNewlineWantedOnCompose() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return false;
    if (!selection.focusNode || !compose.contains(selection.focusNode)) return false;
    const at = composeSelectionNow();
    if (!at) return false;
    return lastLineNewlineAllowed(composeTextNow(), at.start, at.end);
  }

  /** 打つ面：同じ判定 */
  function lastLineNewlineWantedOnWrite() {
    return lastLineNewlineAllowed(write.value, write.selectionStart, write.selectionEnd);
  }

  function lastLineNewlinePress(event, onCompose) {
    // 変換中・変換を確定する打鍵は日本語入力に任せる
    if (composing || event.isComposing || event.keyCode === 229) return;
    // Shift（範囲を伸ばす）・Ctrl・Alt・Meta つきは、ふだんの動きのまま
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    const isVertical = vertical !== false;
    if (event.key !== lastLineNewlineKey(isVertical)) return;
    // 校閲中は字を入れない（改行も字のうち）
    if (reviewLocked) return;
    if (onCompose ? !lastLineNewlineWantedOnCompose() : !lastLineNewlineWantedOnWrite()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (onCompose) {
      // execCommand は beforeinput を起こさないので、Enter が通る逃がしだけここで当てる
      composeEscapeEllipsis("insertParagraph");
      document.execCommand("insertParagraph");
      return;
    }
    const at = write.selectionStart;
    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, "\\n");
    } catch (error) {
      /* 使えない環境では、下の手で入れる */
    }
    if (!inserted) {
      write.setRangeText("\\n", at, at, "end");
      write.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  compose.addEventListener("keydown", function (event) {
    lastLineNewlinePress(event, true);
  });
  write.addEventListener("keydown", function (event) {
    lastLineNewlinePress(event, false);
  });
  /* lastLineNewline:end */

  compose.addEventListener("keydown", function (event) {
    if (composing) return;
    // 傍点の語の中へ自前で入れた矢印は、置いた所を動かさない
    if (event.defaultPrevented) return;
    if (COMPOSE_ARROW_KEYS[event.key] !== true) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    if (!selection.focusNode || !compose.contains(selection.focusNode)) return;
    // 動く前の位置を控える（どちらへ進んだかは、あとで比べて決める）
    const before = composePointToOffset(
      composeCurrentAtoms(),
      selection.focusNode,
      selection.focusOffset
    );
    const key = event.key;
    const extend = event.shiftKey === true;
    setTimeout(function () {
      composeEscapeArrowNow(before, key, extend);
    }, 0);
  });

  /* emphasisInside:start */
  /*
    ── 傍点の語の中で打つ（作者の裁定、2026-10-04。設計書6.25.9） ──
    傍点のかたまりは編集できない（contenteditable="false"）。ブラウザの矢印はかたまりを
    1単位で飛び越えるが（中へは下の composeStepIntoEmphasis が入れる）、**マウスで語の真ん中を
    押すと、カーソルがかたまりの中の字に置かれる**。そこで打つと beforeinput だけが起きて字が入らず、
    画面にも原稿にも残らなかった（E2E で確かめた。語の一部をマウスで引いて選んだ
    ときも同じ）。

    そこで、**選択の端がかたまりの中に来たら、そのかたまりだけ編集できるように
    開く**。打った字はブラウザがかたまりの字の中へ入れ、直列化（composeChunkText）が
    見えている字から《《強あ調》》のように記法を組み直す——傍点はそのまま、語に字が
    増える。カーソルが離れたら閉じ直す（外にいるあいだは、今までどおり1単位で消える）。
    打つ瞬間に開くのでなく**選択が来た時点で開く**のは、日本語入力（変換）の字は
    beforeinput で止めて差し込み直せないため。変換中は開け閉めしない（DOM を触ると
    変換が壊れる）。

    端（語の頭・尻）に置かれた選択の端は、かたまりの外の境目へ出す。語をまるごと
    選んだときはかたまり全体を選んだことになり（本体の選び直しと同じ形）、打てば語ごと
    置き換わる。

    ルビ（ruby）は開かない——読み仮名（rt）の中へ字が入ると、親文字か読みかが
    決められないため。ルビの中に置かれた選択の端は、近いほうの外の境目へ出す
    （親文字の前半なら手前、後半と読み仮名なら後ろ）。中で打った字が捨てられないように。

    **マウスで押した所は、押した点から取り直す**（作者の実機報告、2026-10-04。縦書きで
    Ctrl+Alt+K で付けた直後の傍点の語の真ん中を押すと、カーソルが出ず字が入らなかった）。
    傍点を付けた直後は本体の選び直しで語ぜんたいが選ばれており、選ばれている所の中の
    編集できないかたまりを押すと、Chromium は選択を行の頭へ畳んでいた（E2E で確かめた。
    横書きでも同じ）。押した点（caretRangeFromPoint）を mousedown で控え、押し終えたあとの
    選択が引いて選んだものでなく、控えた点と違えば、控えた点へ置き直す。
  */
  /** 開いている傍点のかたまり */
  let composeOpenChunks = [];
  /** マウスの釦を押しているあいだは選択を動かさない（引いて選ぶ手と取り合う） */
  let composeMouseDown = false;
  /** かたまりの上で釦を押した点（押し終えたあと、そこへカーソルを置き直す） */
  let composeMouseHit = null;

  /** かたまり（傍点・ルビ）の要素か */
  function composeIsChunk(element, kind) {
    if (!element || element.nodeType !== 1 || !element.getAttribute) return false;
    if (!element.getAttribute("data-src")) return false;
    if (kind === "ruby") return element.nodeName === "RUBY";
    return !!(element.classList && element.classList.contains("emphasis"));
  }

  /** その節点を含むかたまり（傍点を先に、無ければルビ。どちらも無ければ null） */
  function composeChunkOf(node) {
    let at = node;
    while (at && at !== compose) {
      if (composeIsChunk(at, "emphasis")) return { span: at, ruby: false };
      if (composeIsChunk(at, "ruby")) return { span: at, ruby: true };
      at = at.parentNode;
    }
    return null;
  }

  /**
   * 選択の端がかたまりのどこにあるか。頭（head）・尻（tail）・中（inside）。
   * かたまりの外なら null。ルビは中（inside）を返さず、近いほうの端にする
   */
  function composeChunkEdge(node, offset) {
    const found = composeChunkOf(node);
    if (!found) return null;
    const span = found.span;
    const head = document.createRange();
    head.setStart(span, 0);
    try {
      head.setEnd(node, offset);
    } catch (error) {
      return null;
    }
    const before = head.toString().length;
    if (found.ruby) {
      // 親文字の字数（rt を除く）。読み仮名の中・後ろは尻
      let base = 0;
      for (const kid of span.childNodes) {
        if (kid.nodeName === "RT" || kid.nodeName === "RP") continue;
        base += (kid.textContent || "").length;
      }
      return { span: span, edge: before * 2 < base ? "head" : "tail" };
    }
    const total = (span.textContent || "").length;
    if (before <= 0) return { span: span, edge: "head" };
    if (before >= total) return { span: span, edge: "tail" };
    return { span: span, edge: "inside" };
  }

  /** かたまりの外の境目（頭なら手前、尻なら後ろ） */
  function composeChunkOutside(found) {
    const span = found.span;
    const parent = span.parentNode;
    let index = 0;
    while (index < parent.childNodes.length && parent.childNodes[index] !== span) index++;
    return found.edge === "head"
      ? { node: parent, offset: index }
      : { node: parent, offset: index + 1 };
  }

  function composeSetChunkOpen(span, open) {
    if (open) {
      span.setAttribute("contenteditable", "true");
      span.setAttribute("data-open", "1");
    } else {
      span.setAttribute("contenteditable", "false");
      span.removeAttribute("data-open");
    }
  }

  /**
   * 選択に合わせて、傍点のかたまりを開け閉めする（端は外へ出す）。
   * @param force マウスの釦を押していても行う（打つ瞬間の念押し）
   * @returns 選択を動かしたか、かたまりを新しく開いたか
   */
  function composeFitChunkSelection(force) {
    if (composing) return false;
    if (composeMouseDown && !force) return false;
    const selection = window.getSelection();
    let anchorNode = selection && selection.rangeCount > 0 ? selection.anchorNode : null;
    let focusNode = selection && selection.rangeCount > 0 ? selection.focusNode : null;
    const inCompose =
      anchorNode && focusNode && compose.contains(anchorNode) && compose.contains(focusNode);
    const keep = [];
    let changed = false;
    if (inCompose) {
      let anchorOffset = selection.anchorOffset;
      let focusOffset = selection.focusOffset;
      const anchor = composeChunkEdge(anchorNode, anchorOffset);
      const focus = composeChunkEdge(focusNode, focusOffset);
      let moved = false;
      if (anchor) {
        if (anchor.edge === "inside") keep.push(anchor.span);
        else {
          const out = composeChunkOutside(anchor);
          anchorNode = out.node;
          anchorOffset = out.offset;
          moved = true;
        }
      }
      if (focus) {
        if (focus.edge === "inside") keep.push(focus.span);
        else {
          const out = composeChunkOutside(focus);
          focusNode = out.node;
          focusOffset = out.offset;
          moved = true;
        }
      }
      if (moved) {
        try {
          selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
          changed = true;
        } catch (error) {
          /* 置けなければ諦める（本文は壊れない） */
        }
      }
    }
    // 開いているかたまりのうち、もう選択の端が無いものを閉じる
    const still = [];
    for (const span of composeOpenChunks) {
      if (keep.indexOf(span) >= 0 && compose.contains(span)) still.push(span);
      else if (compose.contains(span)) composeSetChunkOpen(span, false);
    }
    for (const span of keep) {
      if (still.indexOf(span) >= 0) continue;
      composeSetChunkOpen(span, true);
      still.push(span);
      changed = true;
    }
    composeOpenChunks = still;
    return changed;
  }

  /**
   * 傍点の語の中の点を、組み直したあとも同じ字の間へ戻せるように控える（語の記法と、語の頭から何字目か）。
   * 記法の位置（composeSelectionNow）は語の中をぜんぶ語の頭と読むので、それだけで戻すと、
   * 打った字が語の外・行の頭へ入った（2026-12-27、画面の試験でわざと重ねて確かめた）
   */
  function composeInsideMemo(node, offset) {
    if (!node || !compose.contains(node)) return null;
    const found = composeChunkEdge(node, offset);
    if (!found || found.edge !== "inside") return null;
    const head = document.createRange();
    head.setStart(found.span, 0);
    head.setEnd(node, offset);
    for (const atom of composeCurrentAtoms()) {
      if (atom.kind === "chunk" && atom.node === found.span) {
        return { start: atom.start, text: atom.text, inner: head.toString().length };
      }
    }
    return null;
  }

  /** 控えた点を、組み直した画面で探す。同じ語が同じ所に無ければ null（記法の位置に任せる） */
  function composeInsidePoint(memo, before, after) {
    if (memo === null) return null;
    const start = caretAcross(before, after, memo.start);
    for (const atom of composeCurrentAtoms()) {
      if (atom.kind !== "chunk" || atom.start !== start || atom.text !== memo.text) continue;
      const walker = document.createTreeWalker(atom.node, NodeFilter.SHOW_TEXT);
      let left = memo.inner;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = (node.nodeValue || "").length;
        if (left <= length) return { node: node, offset: left };
        left -= length;
      }
      return null;
    }
    return null;
  }

  /** 傍点が外れて語が字だけになったときの、控えた点の記法の位置。その字が在る所と違えば null */
  function composeInsideBare(memo, before, after) {
    if (memo === null || memo.text.slice(0, 2) !== "{{" || memo.text.slice(-2) !== "}}") return null;
    const bare = memo.text.slice(2, -2);
    const start = caretAcross(before, after, memo.start);
    return after.slice(start, start + bare.length) === bare ? start + memo.inner : null;
  }

  /** 組み直しの前に呼ぶ。返した関数を、組み直して記法の位置へ置いたあとに呼ぶ */
  function composeKeepInside(after, placed) {
    const selection = window.getSelection();
    const caret =
      !placed && selection && selection.rangeCount > 0 && selection.isCollapsed
        ? composeInsideMemo(selection.anchorNode, selection.anchorOffset)
        : null;
    // 置く所が決まっているのに、押した点への取り直しが残っていると、すぐ引き戻される
    if (placed) composeMouseFix = null;
    // 押した直後の取り直しを待っている点も、消える画面の節点のままにしない
    const hit = composeMouseHit;
    const fix = composeMouseFix;
    const hitMemo = hit === null ? null : composeInsideMemo(hit.node, hit.offset);
    const fixMemo = fix === null ? null : composeInsideMemo(fix.node, fix.offset);
    if (caret === null && hitMemo === null && fixMemo === null) return function () {};
    const before = composeDomToNotation(compose);
    return function () {
      const spot = composeInsidePoint(caret, before, after);
      const hitSpot = composeInsidePoint(hitMemo, before, after);
      const fixSpot = composeInsidePoint(fixMemo, before, after);
      if (hitSpot !== null) composeMouseHit = Object.assign({}, hit, hitSpot);
      if (fixSpot !== null) composeMouseFix = fixSpot;
      if (spot === null) {
        const bare = composeInsideBare(caret, before, after);
        if (bare !== null) composeRestoreCaret({ start: bare, end: bare });
        return;
      }
      window.getSelection().collapse(spot.node, spot.offset);
      composeFitChunkSelection(true);
    };
  }

  document.addEventListener("selectionchange", function () {
    composeFitChunkSelection(false);
  });

  /** カーソルのすぐ隣（進む・戻る向き）にある傍点のかたまり。間に字や別の部品があれば null */
  function composeEmphasisBeside(node, offset, forward) {
    let beside = null;
    if (node.nodeType === 3) {
      if (forward ? offset < node.nodeValue.length : offset > 0) return null;
      beside = forward ? node.nextSibling : node.previousSibling;
    } else {
      beside = node.childNodes[forward ? offset : offset - 1] || null;
    }
    // 字を消したあとに残る空の節点は、見た目に何も無いので読み飛ばす
    while (beside && beside.nodeType === 3 && beside.nodeValue === "") {
      beside = forward ? beside.nextSibling : beside.previousSibling;
    }
    return composeIsChunk(beside, "emphasis") ? beside : null;
  }

  /**
   * **矢印でも傍点の語の中へ1字ずつ入れる**（作者の実機確認、2026-12-29）。ブラウザは編集できない
   * かたまりを1単位で飛び越えるので、語のすぐ外にいるときだけ、語を開いて1字ぶん中へ置く。中では
   * ブラウザが1字ずつ動かし、語の端に着けば外の境目へ出る（composeFitChunkSelection）。
   * 1字だけの語には中が無いので任せる。ルビは開かない決まりなので、今までどおり飛び越える。
   * @returns 自分で動かしたか
   */
  function composeStepIntoEmphasis(forward) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return false;
    if (!selection.focusNode || !compose.contains(selection.focusNode)) return false;
    const span = composeEmphasisBeside(selection.focusNode, selection.focusOffset, forward);
    if (!span) return false;
    const inner = span.firstChild;
    // 中がただの字1つのときだけ。縦中横などの部品が入っていれば、置く所を決めきれないので任せる
    if (!inner || inner.nodeType !== 3 || span.childNodes.length !== 1) return false;
    const letters = Array.from(new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(inner.nodeValue));
    if (letters.length < 2) return false;
    composeSetChunkOpen(span, true);
    if (composeOpenChunks.indexOf(span) < 0) composeOpenChunks.push(span);
    selection.collapse(inner, forward ? letters[1].index : letters[letters.length - 1].index);
    // 前にいた語を閉じる
    composeFitChunkSelection(true);
    // 自前で動かしたので、画面の外へ出ていてもブラウザは送ってくれない
    const at = composePointToOffset(composeCurrentAtoms(), inner, selection.focusOffset);
    if (typeof at === "number") composeNudgeIntoView(at);
    return true;
  }
  compose.addEventListener("keydown", function (event) {
    if (composing || event.isComposing || event.keyCode === 229 || reviewLocked) return;
    // Shift（語をまるごと選ぶ）・修飾つき（語ごとの移動）は、ふだんの動きのまま
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    const upright = document.body.classList.contains("vertical");
    const forward = event.key === (upright ? "ArrowDown" : "ArrowRight");
    if (!forward && event.key !== (upright ? "ArrowUp" : "ArrowLeft")) return;
    if (composeStepIntoEmphasis(forward)) event.preventDefault();
  });
  compose.addEventListener("mousedown", function (event) {
    composeMouseDown = true;
    composeMouseHit = null;
    // 前の押しの見張りを持ち越さない（2回押しで選んだ語を、1回目の点へ畳まない）
    composeMouseFix = null;
    // 左の釦の1回押しだけ（Shift で伸ばす・2回押しで語を選ぶのはブラウザに任せる）
    if (event.button !== 0 || event.shiftKey || event.detail > 1) return;
    if (!document.caretRangeFromPoint) return;
    const range = document.caretRangeFromPoint(event.clientX, event.clientY);
    if (!range || !composeChunkOf(range.startContainer)) return;
    composeMouseHit = { node: range.startContainer, offset: range.startOffset, x: event.clientX, y: event.clientY };
  });
  /**
   * 押し終えたあと、押した点へ置き直すのを待っているもの。
   * **Chromium が選択を畳むのは click のあと、少し遅れてから**（E2E の記録で 2〜11 ミリ秒。
   * click の時点ではまだ前の選択のまま）なので、決まった時間の後に1回見るのでは
   * 間に合わないことがある。押し終えてから短いあいだ、選択の知らせを見張る
   */
  let composeMouseFix = null;
  const COMPOSE_MOUSE_FIX_MS = 400;

  /** 押した点と違う所へ畳まれていたら、押した点へ置き直す（置き直したら見張りを終える） */
  function composeApplyMouseFix() {
    const fix = composeMouseFix;
    if (fix === null || composing) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return;
    if (!compose.contains(fix.node)) {
      composeMouseFix = null;
      return;
    }
    if (selection.anchorNode === fix.node && selection.anchorOffset === fix.offset) return;
    composeMouseFix = null;
    try {
      selection.collapse(fix.node, fix.offset);
      vscode.postMessage({
        type: "log",
        text:
          "組んで書く：ルビ・傍点の上を押したのに、カーソルが押した所に来なかったので、" +
          "押した所へ置き直しました",
      });
    } catch (error) {
      /* 置けなければ諦める（本文は壊れない） */
    }
  }

  document.addEventListener("selectionchange", composeApplyMouseFix);
  // 動かすキーが来たら見張りをやめる（作者が矢印で動かした先を押した点へ戻さない）
  compose.addEventListener("keydown", function (event) {
    if (/^(Arrow|Home$|End$|Page)/.test(event.key || "")) composeMouseFix = null;
  }, true);

  document.addEventListener("mouseup", function (event) {
    if (!composeMouseDown) return;
    composeMouseDown = false;
    const hit = composeMouseHit;
    composeMouseHit = null;
    if (hit === null) {
      composeFitChunkSelection(false);
      return;
    }
    composeMouseFix = { node: hit.node, offset: hit.offset };
    /*
      **押し終えたその場で開く。** 選択の知らせを待って開くと、それまで（速い機械で12ミリ秒、混んだ機械では
      もっと）に届いた字は、編集できない所へ打ったことになり、beforeinput も起きずに捨てられた
      （2026-12-27。画面の試験で、押してすぐ打って確かめた）。引いて選んだときは、選んだ範囲のまま開く
    */
    const dragged = Math.abs(event.clientX - hit.x) > 4 || Math.abs(event.clientY - hit.y) > 4;
    if (!dragged && !composing && compose.contains(hit.node)) window.getSelection().collapse(hit.node, hit.offset);
    composeFitChunkSelection(true);
    setTimeout(function () {
      composeApplyMouseFix();
      composeFitChunkSelection(false);
    }, 0);
    setTimeout(function () {
      composeMouseFix = null;
    }, COMPOSE_MOUSE_FIX_MS);
  });
  // 変換を確定したあと（確定の字が入ったあと）に開け閉めを見直す
  compose.addEventListener("compositionend", function () {
    setTimeout(function () {
      composeFitChunkSelection(false);
    }, 0);
  });

  /**
   * 傍点のかたまりの中での打鍵（変換でないもの）。まだ閉じたかたまりの中に選択が
   * あれば開き、**字を自分で差し込む・消す**。
   *
   * 既定の動きにも execCommand にも任せない——開いた直後に任せると、Chromium は
   * 選択を編集できる最初の位置（**行の頭**）へ寄せ直して、そこへ字を入れた
   * （E2E で確かめた。押してすぐ打つと起きる）。自前で差し込むので、傍点の語の中で
   * 打った字は取り消し（Ctrl+Z）の履歴に載らない。
   * @returns 自分で打ち直したか
   */
  function composeTypeIntoChunk(event, kind) {
    if (composing || kind === "insertCompositionText") return false;
    let value = null;
    if (kind === "insertText" || kind === "insertReplacementText") {
      value = event.data;
      if ((value === null || value === undefined) && event.dataTransfer) {
        value = event.dataTransfer.getData("text/plain");
      }
      if (value === null || value === undefined || value === "") return false;
    } else if (kind !== "deleteContentBackward" && kind !== "deleteContentForward") {
      return false;
    }
    composeFitChunkSelection(true);
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    /*
      開いたかたまりの中の打鍵は、**いつも自前で差し込む**。開いた直後（押してすぐ打つ）は、
      選択の知らせで開いたあとでも Chromium が編集できると見なす前で、既定の動きに任せると
      行の頭へ入った（E2E で確かめた）。選択が開いたかたまりの外なら（端を外へ出しただけ）、
      既定の動きに任せる
    */
    const inOpen = function (node) {
      const found = composeChunkOf(node);
      return !!found && composeOpenChunks.indexOf(found.span) >= 0;
    };
    if (!inOpen(range.startContainer) && !inOpen(range.endContainer)) return false;
    event.preventDefault();
    if (!range.collapsed) {
      /*
        消したあとは、選び始めの位置へ戻す。選び始めがかたまりの中で、選び終わりが
        かたまりの外のとき、Range は消したあとの位置を**かたまりの後ろ**へ寄せるので、
        そのままでは打った字が傍点の外へ出る
      */
      const startNode = range.startContainer;
      const startOffset = range.startOffset;
      range.deleteContents();
      if (startNode.nodeType === 3 && compose.contains(startNode)) {
        selection.collapse(startNode, Math.min(startOffset, startNode.nodeValue.length));
      }
    } else if (value === null) {
      // 1字消す（カーソルが字の節点の中にあるときだけ。端なら何もしない）
      const node = range.startContainer;
      if (node.nodeType === 3) {
        const at = range.startOffset;
        if (kind === "deleteContentBackward" && at > 0) {
          node.deleteData(at - 1, 1);
          selection.collapse(node, at - 1);
        } else if (kind === "deleteContentForward" && at < node.nodeValue.length) {
          node.deleteData(at, 1);
          selection.collapse(node, at);
        }
      }
    }
    if (value !== null) {
      const plain = composeNormalizeText(value);
      const now = selection.getRangeAt(0);
      const node = now.startContainer;
      if (node.nodeType === 3) {
        const at = now.startOffset;
        node.insertData(at, plain);
        selection.collapse(node, at + plain.length);
      } else {
        const text = document.createTextNode(plain);
        now.insertNode(text);
        selection.collapse(text, plain.length);
      }
    }
    // input の受け口と同じ後始末（自前で差し込んだので input は起きない）
    composeInvalidate();
    composeSend();
    composeScheduleHighlight();
    composeRepaintMemos();
    return true;
  }
  /* emphasisInside:end */

  /**
   * **装飾のコマンドは通さない。** Ctrl+B などは記法に無いものを
   * DOMへ入れる（太字の要素）ので、直列化がそこで崩れる。
   */
  compose.addEventListener("beforeinput", function (event) {
    const kind = event.inputType || "";
    if (kind.indexOf("format") === 0) {
      event.preventDefault();
      return;
    }
    /*
      押してすぐ打つと、選択の知らせより先に打鍵が来る（Chromium が押した選択を行の頭へ
      畳んだまま、知らせはまだ届いていない）。押した点への置き直しを、ここでも先に当てる
    */
    if (kind.indexOf("insert") === 0) {
      composeApplyMouseFix();
      // 打ったら見張りは終わり（次の字のときに、打つ前の点へ戻さない）
      composeMouseFix = null;
    }
    if (composeTypeIntoChunk(event, kind)) return;
    composeEscapeEllipsis(kind);
  });

  /**
   * **貼り付けは平文だけ。** 外のHTMLがDOMへ入ると直列化が壊れる
   * （色・書体・表・画像は、この面が扱えるものではない）。
   */
  function composeInsertPlain(text) {
    if (!text) return;
    // 校閲中は貼らない（execCommand は beforeinput を起こさないので、ここで止める。6.25.12）
    if (refuseWhileReviewLocked()) return;
    const plain = composeNormalizeText(text);${noteHook("plain")}
    try {
      // **execCommand を使う。** 自前で節点を差し込むと、
      // ブラウザの取り消し履歴（Ctrl+Z）から外れる
      if (document.execCommand("insertText", false, plain)) {
        composeShowPasted();
        return;
      }
    } catch (error) {
      /* 使えない環境では、下の手で入れる */
    }
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    range.insertNode(document.createTextNode(plain));
    selection.collapseToEnd();
    composeSend();
    composeShowPasted();
  }

  /** 貼った字の終わり（カーソル）を見える所へ送る。長い平文では、ブラウザは送ってくれない */
  function composeShowPasted() {
    const at = composeSelectionNow();
    if (at) composeNudgeIntoView(at.end);
  }

  compose.addEventListener("paste", function (event) {
    event.preventDefault();
    // **自前の形（記法）があればそれを入れる**（設計書6.12.8）。
    // この面から写したものを貼り戻すと、ルビと傍点が記法のまま戻る
    composeInsertPlain(composePastePick(event.clipboardData));
  });
  compose.addEventListener("drop", function (event) {
    // 落とされたものも同じ（HTMLのまま入れない）
    event.preventDefault();
    composeInsertPlain(composePastePick(event.dataTransfer));
  });

  /**
   * **写すときは、3つの形を同時に載せる**（設計書6.12.8）。
   *
   * 見えている字をそのまま写すと、ルビは「親文字＋読み仮名」の並びになる
   * （組んで見せているだけで、間に区切りが無い）。それを貼り戻すと
   * **読み仮名が本文へ混ざる**。かたまりは記法（data-src）で写す。
   *
   * かつては記法だけを text/plain へ載せていた。作者の裁定
   * （2026-09-21）で「通常のコピー」＝**貼り先に合わせて変わるコピー**に
   * 改めた——ルビの組めるエディタへ貼ればルビごと、この面へ貼り戻せば
   * 記法のまま。どれを使うかは貼り先が選ぶ。メモ・素のエディタへ貼ったときの
   * 形は、2026-09-25 朝の裁定で「字だけ」から「投稿サイトの記法つき」に改めた。
   */
  function composeCopyNotation(event, andDelete) {
    const at = composeSelectionNow();
    if (!at || at.end <= at.start) return;
    const data = event.clipboardData;
    if (!data) return;
    event.preventDefault();
    let text = "";
    for (const atom of composeCurrentAtoms()) text += atom.text;
    const payloads = composeCopyPayloads(
      text.slice(at.start, at.end),
      composeNotation,
      composeCopyEmphasis
    );
    data.setData("text/plain", payloads.plain);
    data.setData("text/html", payloads.html);
    data.setData(COMPOSE_NOTATION_FLAVOR, payloads.notation);
    if (!andDelete) return;
    // 校閲中の切り取りは、写すだけにする（6.25.12）
    if (refuseWhileReviewLocked()) return;
    // 消すのはブラウザに任せる（自前で消すと取り消し履歴から外れる）
    if (composeTryDelete()) return;
    /*
      **切り取りの知らせが終わってから、もう一度消す**（作者の報告、
      2026-09-28「Ctrl+Xができません」）。VS Code の中では Ctrl+X が
      document.execCommand("cut") として画面へ届き、この知らせはその**最中**に
      来る。ここで execCommand("delete") を呼ぶと、Chromium は入れ子の
      execCommand として黙って断る（false）——写すだけで字が消えなかった。
      1周まわせば入れ子ではなくなる。選択は写したときのものへ戻してから消す
    */
    setTimeout(function () {
      composeRestoreCaret(at);
      if (composeTryDelete()) return;
      note.textContent =
        "切り取った文字を削除できませんでした（コピーはできています）。" +
        "Delete キー（Mac は delete）で削除してください";
    }, 0);
  }

  /** 選んでいるところを消す。断られたら false（本文は壊れない） */
  function composeTryDelete() {
    try {
      return document.execCommand("delete") === true;
    } catch (error) {
      return false;
    }
  }

  compose.addEventListener("copy", function (event) {
    composeCopyNotation(event, false);
  });
  compose.addEventListener("cut", function (event) {
    composeCopyNotation(event, true);
  });

  /* ── カーソルと選択 ───────────────────────── */

  /** いまの選択を、記法の位置で返す */
  function composeSelectionNow() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!compose.contains(range.startContainer)) return null;
    const atoms = composeCurrentAtoms();
    const start = composePointToOffset(
      atoms,
      range.startContainer,
      range.startOffset
    );
    const end = composePointToOffset(atoms, range.endContainer, range.endOffset);
    return start <= end ? { start: start, end: end } : { start: end, end: start };
  }

  /** 記法の位置で、選択を置き直す */
  function composeRestoreCaret(at) {
    if (!at) return;
    const atoms = composeCurrentAtoms();
    const head = composeOffsetToPoint(atoms, at.start);
    const tail = composeOffsetToPoint(atoms, at.end);
    if (!head || !tail) return;${noteHook("restore")}
    try {
      const range = document.createRange();
      range.setStart(head.node, head.offset);
      range.setEnd(tail.node, tail.offset);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } catch (error) {
      /* 置けなければ諦める（最善努力。本文は壊れない） */
    }
  }

  /**
   * 組んで書く面を、その位置が見えるところまで動かす。
   *
   * **#compose 自身が転がる入れ物**（position:absolute + overflow:auto）
   * なので、動かすのはこの要素の scrollLeft/scrollTop である。
   * 縦書き（左右に流れる）と横書き（上下に流れる）で式を分けないのは、
   * **割合ではなく「はみ出した差」だけを足す**ためである（offRect）。
   *
   * 動かせたら true。位置を測れなければ false（呼んだ側が記録に残す）。
   */
  function composeNudgeIntoView(offset) {
    const atoms = composeCurrentAtoms();
    const head = composeOffsetToPoint(atoms, offset);
    if (!head) return false;
    try {
      const range = document.createRange();
      range.setStart(head.node, head.offset);
      range.setEnd(head.node, head.offset);
      let rect = range.getBoundingClientRect();
      // 幅も高さも0で返る場面がある（行の頭・空行）。入れ物の側で測り直す
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        /*
          **見えている入れ物まで親をたどる。** 隠した記号（原稿（note）の箇条書きの「- 」など）の
          中を指していると、入れ物の箱も 0 で、画面の左上の角と読んで逆へ流れる（2026-12-20）
        */
        let host =
          head.node.nodeType === 1 ? head.node : head.node.parentElement;
        while (host && host !== compose) {
          rect = host.getBoundingClientRect();
          if (rect.width !== 0 || rect.height !== 0) break;
          host = host.parentElement;
        }
        if (!host || host === compose) return false;
      }
      const off = offRect(compose, rect);
      if (off.left !== 0) compose.scrollLeft += off.left;
      if (off.top !== 0) compose.scrollTop += off.top;
      return true;
    } catch (error) {
      return false;
    }
  }

  /* ── 用語の色付け（CSS Custom Highlight API。設計書6.34.3） ── */

  const COMPOSE_HIGHLIGHTS = [
    "character",
    "location",
    "ability",
    "organization",
  ];

  function composeHighlightsUsable() {
    return (
      typeof CSS !== "undefined" &&
      CSS.highlights &&
      typeof Highlight !== "undefined"
    );
  }

  function composeClearHighlights() {
    if (!composeHighlightsUsable()) return;
    try {
      for (const kind of COMPOSE_HIGHLIGHTS) {
        CSS.highlights.delete("novelai-term-" + kind);
      }
    } catch (error) {
      /* 消せなくても入力は動く */
    }
  }

  /**
   * 用語のところへ色を置く。**DOMは書き換えない**（設計書6.34.3）。
   *
   * 重ね敷き方式（打つ面の #marks）は textarea の制約から生まれた迂回であり、
   * この面では要らない。印の要素を入れる方式だと、色を付け直すたびに
   * カーソルが飛び、取り消し履歴も汚れる。
   *
   * **位置が今の本文のものだと確かめてから置く**（打つ面の
   * applyMarksIfMatch と同じ）。ずれた色は、無い色より分かりにくい。
   */
  function composeApplyHighlights() {
    if (!composeOn) return;
    if (!composeHighlightsUsable()) return;
    try {
      /*
        **同じ本文に対する位置でなければ、色を出さない。** 改行の種類まで
        含めて見るのは、位置が文書の本文（CRLFならCRLF）で数えられている
        ためで、揃えて比べると1行ごとに1文字ずつずれた色が出る
      */
      if (termsForText === null || termsForText !== composeDomToNotation(compose)) {
        composeClearHighlights();
        return;
      }
      const atoms = composeCurrentAtoms();
      const buckets = {};
      for (const kind of COMPOSE_HIGHLIGHTS) buckets[kind] = [];
      for (const span of termSpans) {
        const bucket = buckets[span.kind];
        if (!bucket) continue;
        /*
          **かたまりの中にある用語は、かたまり（できれば親文字）を塗る。**
          位置をそのまま DOM へ直すと、かたまりの中へは入れないので
          head も tail も「かたまりの後ろ」になり、潰れた範囲＝色なしに
          なっていた（作者の実機報告、2026-09-21）
        */
        const points = composeSpanPoints(atoms, span);
        if (!points) continue;
        const range = document.createRange();
        range.setStart(points.head.node, points.head.offset);
        range.setEnd(points.tail.node, points.tail.offset);
        bucket.push(range);
      }
      for (const kind of COMPOSE_HIGHLIGHTS) {
        const ranges = buckets[kind];
        if (ranges.length === 0) {
          CSS.highlights.delete("novelai-term-" + kind);
          continue;
        }
        CSS.highlights.set("novelai-term-" + kind, new Highlight(...ranges));
      }
    } catch (error) {
      // **色が出ないだけで、入力は動く。** ここで止めない
      composeClearHighlights();
    }
  }

  /** 色付けは1フレームに1回へまとめる（打鍵のたびに数千の範囲を作らない） */
  let composeHighlightTimer = null;
  function composeScheduleHighlight() {
    if (!composeOn) return;
    plChanged();
    if (composeHighlightTimer !== null) return;
    composeHighlightTimer = requestAnimationFrame(function () {
      composeHighlightTimer = null;
      composeApplyHighlights();${surface ? "\n      scriptApplyHighlights();" : ""}
    });
  }

  /* ── 設定資料の操作（作者の指定。設計書6.34.3） ────── */

  /** 画面の座標 → 記法の位置。用語の当たり判定に使う */
  function composeOffsetAtPoint(x, y) {
    let node = null;
    let offset = 0;
    if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(x, y);
      if (!range) return null;
      node = range.startContainer;
      offset = range.startOffset;
    } else if (document.caretPositionFromPoint) {
      const position = document.caretPositionFromPoint(x, y);
      if (!position) return null;
      node = position.offsetNode;
      offset = position.offset;
    } else {
      return null;
    }
    if (!node || !compose.contains(node)) return null;
    return composePointToOffset(composeCurrentAtoms(), node, offset);
  }

  /**
   * その位置にある用語（端は含めない。打つ面の termAtCaret と同じ扱い）。
   *
   * **かたまりの中も引ける**ように、位置の一覧を渡す——ホバーのチップも
   * 右クリックと同じ引き方にしておかないと、色は付いているのに載せても
   * 何も出ない、という食い違いが起きる。
   */
  function composeTermSpanAt(offset) {
    return composeTermForOffset(composeCurrentAtoms(), offset, termSpans);
  }

  /**
   * 押されたところの用語。**決め方は pickMenuTerm が持つ**（試せる形）。
   *
   * ここがやるのは、実機でしか取れない2つ——画面の座標を本文の位置に
   * 直すことと、いまの選択を読むこと——を渡すところまでである。
   */
  function composeTermAt(x, y) {
    const clickOffset = composeOffsetAtPoint(x, y);
    if (clickOffset === null) {
      /*
        **縦書きで座標を本文の位置に直せない**という報告がある
        （作者の実機報告、2026-08-29「右クリックしても設定資料を見るが
        出ない」）。caretRangeFromPoint の縦書きでの振る舞いは実機でしか
        確かめられないので、切り分けの手がかりを残す。

        出るのは品書きを開く1回につき1行だけで、**正常なら出ない**ので
        記録が溢れることはない。
      */
      vscode.postMessage({
        type: "log",
        text:
          "原稿エディタ：右クリックの位置を本文の位置に直せませんでした（縦書き=" +
          (vertical !== false) + "）",
      });
    }
    return pickMenuTerm(
      clickOffset,
      composeMenuAt,
      termSpans,
      composeCurrentAtoms()
    );
  }

  /**
   * 読む面と同じチップを出す。**引き方だけが違う**——この面には用語の要素が
   * 無いので（色は Highlight API で置いている）、位置から引く。
   *
   * **1フレームに1回にまとめる。** マウスを動かすたびに本文じゅうの位置を
   * 数え直すと、指の動きに画面が付いてこない。
   */
  let composeTipTimer = null;
  let composeTipAt = null;
  compose.addEventListener("mousemove", function (event) {
    if (!composeOn) return;
    composeTipAt = { x: event.clientX, y: event.clientY };
    if (composeTipTimer !== null) return;
    composeTipTimer = requestAnimationFrame(function () {
      composeTipTimer = null;
      const at = composeTipAt;
      if (!at) return;
      /*
        **付箋を先に見る**（設計書6.40.3）。付箋の行は小さい字で組んで
        いるので、長いメモは行内で読み切れない。載せたら全文をチップに出す。
        こちらは要素があるので、位置ではなく当たり判定で引ける。
      */
      const memo = memoElementAt(at.x, at.y);
      if (memo) {
        const parts = memoPartsOf(memo.textContent || "");
        fillTip(parts.tag, "memo", parts.text || "（メモの中身がありません）");
        placeTip({ left: at.x, right: at.x, top: at.y, bottom: at.y });
        return;
      }
      const span = composeTermSpanAt(composeOffsetAtPoint(at.x, at.y));
      if (!span) {
        tip.classList.remove("open");
        return;
      }
      fillTip(span.name, span.kind, span.summary);
      // 要素が無いので、指の先を用語の箱の代わりにする
      placeTip({ left: at.x, right: at.x, top: at.y, bottom: at.y });
    });
  });

  /** その座標にある付箋の行。無ければ null */
  function memoElementAt(x, y) {
    const target = document.elementFromPoint(x, y);
    if (!target || !target.closest) return null;
    const found = target.closest(".memo");
    // 組んで書く面の外（品書き・帯）に .memo は無いが、念のため囲いを確かめる
    return found && compose.contains(found) ? found : null;
  }
  compose.addEventListener("mouseleave", function () {
    composeTipAt = null;
    tip.classList.remove("open");
  });
  compose.addEventListener("scroll", function () {
    tip.classList.remove("open");
  });

  /**
   * ルビ・傍点を振る先。
   *
   * **品書きから押されたときは、開いた時点の選択を使う。** 品書きを押した
   * 瞬間に選択は外れているので、いまの選択だけを見ると「選んでいない」に
   * なってしまう（textarea は焦点が移っても選択を覚えているが、
   * contenteditable の選択は画面じゅうで1つしかない）。
   */
  function composeTargetRange() {
    const live = composeSelectionNow();
    if (live && live.end > live.start) return live;
    if (composeMenuAt && composeMenuAt.end > composeMenuAt.start) {
      return composeMenuAt;
    }
    return live || composeMenuAt;
  }

  /**
   * ルビ・傍点を、この面から振る。**振るのは打つ面と同じ道**である
   * （記法の位置で頼み、入れるのは拡張機能側）。
   *
   * **かたまりの上には重ねない。** ルビの中へルビを入れると記法が入れ子に
   * なり、読む面でも投稿サイトでも壊れる。
   */
  function composeAskNotation(kind) {
    const label = kind === "ruby" ? "ルビ" : "傍点";
    const at = composeTargetRange();
    if (!at) {
      note.textContent = label + "を振る場所を、この面で選んでください";
      return;
    }
    const atoms = composeCurrentAtoms();
    const chunks = composeSelectionChunks(atoms, at.start, at.end);
    /*
      **ルビ1つだけに重なっているなら、断らずに頼む**（設計書6.34.2）。
      位置はいまと同じ——かたまりの範囲へ広げる必要はない（向こうが記法の端まで
      見つける）。重ねてよいかの決まりは core/editorRules.ts の notationOverlapAllowed
    */
    const onlyChunkIsRuby =
      kind === "ruby" && chunks.length === 1 && composeChunkIsRuby(chunks[0]);
    if (!notationOverlapAllowed(kind, chunks.length, onlyChunkIsRuby)) {
      note.textContent =
        "傍点の上や、複数のルビにまたがる範囲には重ねられません。" +
        "ルビを1つだけ選ぶと読みを直せます";
      return;
    }
    // **位置を数えたのと同じものから本文を作る**（切り出す先がずれない）
    let text = "";
    for (const atom of atoms) text += atom.text;
    vscode.postMessage({
      type: kind,
      ask: notationAskMark(),
      text: text.slice(at.start, at.end),
      start: at.start,
      end: at.end,
    });
  }

  /* keys:start */
  /*
    ── キーで呼ぶ操作（作者の裁定、2026-10-02。設計書6.25） ──
      Ctrl+F            本文を探す（下の find）
      Alt+↑／Alt+↓     前の話・次の話
      Ctrl+Alt+R／K     ルビ／傍点。**ここでは受けない**——下の Ctrl+Alt+文字と
                        同じく本体の割当（package.json）で受け、本体から
                        askNotation が届く（2026-10-03。前は Ctrl+Shift+R・K を
                        ここで受けていた）
      Ctrl+/・F8・Shift+F8   メモを足す・次・前。本体の割当で受ける（同じ日。
                        同時押しを減らした）。渡す前に打ちかけの字と行を送る
      Ctrl+ホイール・Ctrl+＋／Ctrl+－・Ctrl+0   本文の字の大きさ
      Ctrl+Alt+文字     ここでは受けず、本体のキー割り当てへ渡す（設計書6.25.10）

    ## 受け方
    **文書（document）で、先に（capture）受けて、既定の動きと伝わりの両方を
    止める。** VS Code は画面の中のキーを窓（window）で拾って本体へ送り、
    本体の割当（Ctrl+＝の全体の拡大など）を走らせる。既定を止めるだけでは
    本体へ送られてしまうので、窓へ届く前に止める。

    ## 奪わないもの
    - **変換中のキーは一切奪わない**（isComposing／composing）。
      F6・F7・F9・F10（日本語入力の変換）も、本体の F1・F5・F11・F12・Ctrl+P・
      Ctrl+Shift+P も使わない。F8 だけはメモの「次へ」に使う（作者の裁定）ので、
      変換中の F8 は本体へ渡さない（下の keyHoldImeF8。半角カナへの変換は止めない）。
      F2（サブタイトルの付け直し）も本体の割当で受け、変換中は本体へ渡さない
    - Ctrl+S（保存を頼む）と Esc（品書きを閉じる）は、それぞれの受け口のまま。
      ここでは見ない
    - 素の矢印・Shift+矢印は、組んで書く面の矢印の扱い（入り込みの見張り）のまま
  */
  /** 字の大きさの範囲。core/manuscriptAppearance.ts の SIZE_MIN／SIZE_MAX と揃える */
  const KEY_SIZE_MIN = 9;
  const KEY_SIZE_MAX = 40;
  /** Ctrl+0 で戻す大きさ（core/manuscriptAppearance.ts の既定と同じ値が入る） */
  const KEY_SIZE_DEFAULT = ${MANUSCRIPT_SIZE_DEFAULT};
  /**
   * ホイールを何ぶん回したら1つ変えるか。ふつうのマウスは1目盛りで100が来る。
   * トラックパッドのつまむ動きは細かい値が続けて来るので、溜めてから1つ動かす
   * （来るたびに動かすと、少しつまんだだけで最大まで飛ぶ）
   */
  const KEY_WHEEL_STEP = 100;
  let keyWheelCarry = 0;

  /**
   * 字の大きさを変える。**ボタン（＋／ー）もキーもホイールも、ここを通る。**
   * 字で見ていた場所を控えてから組み直し（view-anchor）、作品の種類ごとに覚えて
   * 次の話へも持って行く（remember。設計書6.25.5）
   */
  function sizeSet(next) {
    const clamped = Math.max(KEY_SIZE_MIN, Math.min(KEY_SIZE_MAX, next));
    if (clamped === size) return;
    const anchor = viewTakePress();
    size = clamped;
    paint();
    viewRestore(anchor);
    remember("size");
  }

  function keyStop(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  /**
   * 本体のキー割り当てへ渡す前に、打ちかけの字（検知が画面と違う本文を
   * 読まないように）とカーソルの行（メモを足す・次へ進む起点。ふだんは
   * 少し遅れて送っているので、押した瞬間の行とずれうる）を送っておく
   */
  function keyHandOver() {
    flushUnsent("キー操作を本体へ渡す");
    const line = caretLine();
    if (line > 0) vscode.postMessage({ type: "caret", line: line });
  }

  /**
   * Ctrl+Alt で、刻印と違う字が出ているか（AltGr の字）。刻印の分かる
   * 文字・数字のキーだけを見る（記号のキーは配列ごとに刻印が違い、決められない）
   */
  function keyAltGrText(key, code) {
    if (key.length !== 1) return false;
    const stamp = /^(?:Key|Digit)(.)$/.exec(code);
    if (!stamp) return false;
    return key.toLowerCase() !== stamp[1].toLowerCase();
  }

  /** 入力欄・選び欄の中か（検索の欄・読み上げの速さなど） */
  function keyInField(event) {
    const tag = event.target && event.target.tagName;
    return tag === "INPUT" || tag === "SELECT";
  }

  /**
   * ルビ・傍点をキーで頼む。**選んでいなければ頼まずに一言出す。**
   * ボタンからの道（askRuby／askEmphasis）はそのまま通す——
   * 選んでいない打つ面でも拡張機能へ頼みが行き、向こうで案内が出る
   */
  function keyNotation(kind) {
    if (selectionText() === "") {
      note.textContent =
        kind === "ruby"
          ? "ルビを振る文字を選んでから押してください"
          : "傍点を付ける文字を選んでから押してください";
      return;
    }
    if (kind === "ruby") askRuby();
    else askEmphasis();
  }

  /**
   * 変換中に押されたキーか。右の線の欄（EditContext）では、変換中でもキーの知らせの isComposing が立たない
   */
  function keyWhileComposing(event) {
    return event.isComposing || composing || Boolean(rlOn && rlSession && rlSession.isComposing());
  }

  document.addEventListener(
    "keydown",
    function (event) {
      if (keyWhileComposing(event)) return;
      const key = String(event.key || "");
      const code = String(event.code || "");
      const ctrl = event.ctrlKey || event.metaKey;

      /*
        **前の話・次の話。** 開く前に、まだ届いていない打鍵を送る
        （flushUnsent。焦点が外れるときと同じ作法）。キーからは最終話の先へ
        新しい話を作らない（noCreate。拡張機能側の planNeighborStep）。
        選び欄の中の Alt+↓ は、その欄を開く操作なので奪わない
      */
      if (
        event.altKey &&
        !ctrl &&
        !event.shiftKey &&
        (key === "ArrowUp" || key === "ArrowDown") &&
        !keyInField(event)
      ) {
        keyStop(event);
        flushUnsent("前後の話へ移る");
        vscode.postMessage({
          type: "openNeighbor",
          direction: key === "ArrowUp" ? "prev" : "next",
          line: caretLine(),
          noCreate: true,
        });
        return;
      }

      /*
        **Ctrl+Alt+文字は、本体（VS Code）のキー割り当てへ渡す**（作者の裁定、
        2026-10-02。設計書6.25.10）。誤字脱字・推敲・シーンメモなどは
        package.json の割り当てで受けるので、作者が「キーボード ショートカット」
        で変えられる。ここでは**止めずに**、渡す前に2つだけ送っておく。
        - 打ちかけの字（flushUnsent）——検知が画面と違う本文を読まないように
        - カーソルの行——シーンメモを足す・次へ進むときの起点。ふだんは少し
          遅れて送っている（notifyCaret）ので、押した瞬間の行とずれうる
        作者が別の文字へ変えても効くよう、文字を決め打ちしない。
        見るのは**字のキー（key が1字）だけ**——Ctrl・Alt そのもの、矢印や
        F キーは今までどおり素通り（Ctrl+Alt+→ は本体の「隣のグループへ」）
      */
      if (ctrl && event.altKey && key.length === 1) {
        /*
          **AltGr で字が出る配列（独・波など）では、字を優先する。** Windows では
          AltGr が Ctrl+Alt として届き、本体へ渡すと字を打っただけで検知が
          始まる。字（key）がキーの刻印（code）と違えば AltGr の字とみなし、
          本体へは渡さない（字は入れるので既定の動きは止めない）。
          mac の Cmd+Option は Option で字が変わっても打たれないので見ない
        */
        if (event.ctrlKey && !event.metaKey && keyAltGrText(key, code)) {
          event.stopPropagation();
          return;
        }
        keyHandOver();
        return;
      }

      /*
        **メモのキー（Ctrl+/・F8・Shift+F8）も本体の割り当てで受ける**
        （作者の裁定、2026-10-03「同時押しを減らす」）。Ctrl+Alt+文字と同じく
        止めずに渡し、渡す前に打ちかけの字とカーソルの行を送る——送らないと、
        メモが押す前の行へ足され、次のメモを探す起点もずれる
      */
      if (
        (ctrl && !event.altKey && !event.shiftKey && (code === "Slash" || key === "/")) ||
        (!ctrl && !event.altKey && (code === "F8" || key === "F8")) ||
        // F2（サブタイトルの付け直し）も、名前を変える前に打ちかけの字を送る
        (!ctrl && !event.altKey && !event.shiftKey && (code === "F2" || key === "F2"))
      ) {
        keyHandOver();
        return;
      }

      if (!ctrl || event.altKey) return;

      if (!event.shiftKey && (key === "f" || key === "F" || code === "KeyF")) {
        keyStop(event);
        findOpen();
        return;
      }

      /*
        **字の大きさ。** 日本語の配列では「＋」が「;」の Shift 側にあるので、
        Shift の有無を問わず ; = + を「大きく」にする（英語配列の Ctrl+= も
        同じキー）。テンキーの＋－も来る
      */
      if (key === "+" || key === "=" || key === ";" || code === "NumpadAdd") {
        keyStop(event);
        sizeSet(size + 1);
        return;
      }
      if (key === "-" || key === "_" || code === "NumpadSubtract") {
        keyStop(event);
        sizeSet(size - 1);
        return;
      }
      if (!event.shiftKey && (key === "0" || code === "Numpad0")) {
        keyStop(event);
        sizeSet(KEY_SIZE_DEFAULT);
      }
    },
    true
  );

  /*
    **変換中の F8 は本体へ渡さない**（keyHoldImeF8）。F8 は日本語入力で
    「半角カナにする」キーでもあり、そのまま本体へ届くと、変換しただけで
    次のメモへ飛ぶ。既定の動き（変換）は止めず、伝わりだけを止める。
    変換中は key が "Process" で来ることがあるので code で見る。
    先に受ける（capture）側で止めると、打つ面・組んで書く面そのものの受け口まで
    届かなくなるので、ここは後で受ける（bubble）側に置く。本体へ送る窓（window）
    より先に文書（document）を通るので、ここで止めれば本体へは届かない
  */
  document.addEventListener("keydown", function keyHoldImeF8(event) {
    if (!(keyWhileComposing(event) || event.keyCode === 229)) return;
    // F2 も同じ（変換中に押して、名前の変更が始まらないように。2026-11-22）
    const imeCode = String(event.code || "");
    /*
      右の線の欄では、Ctrl+/（メモの追加）も止める。届くと、足した行を示すために変換がその場で切られ、
      読みが本文に残ったまま、カーソルが行の終わりへ移る（2026-12-26）。押したことは覚えておき、
      変換を確定したあとに足す（memoAfterCommit）
    */
    const memoKey = rlOn && imeCode === "Slash" && (event.ctrlKey || event.metaKey);
    if (imeCode !== "F8" && imeCode !== "F2" && !memoKey) return;
    if (memoKey && rlSession && !event.altKey && !event.shiftKey) rlSession.memoAfterCommit();
    event.stopPropagation();
  });

  /*
    **Ctrl+ホイールも本文の字の大きさだけを変える。** そのままにすると、
    画面の中の拡大（字だけでなく道具の帯まで大きくなる）や、VS Code 全体の
    拡大へ渡る。受け身（passive）扱いだと既定を止められないので明示する
  */
  document.addEventListener(
    "wheel",
    function (event) {
      if (!(event.ctrlKey || event.metaKey)) return;
      keyStop(event);
      // 行・頁の単位で来る環境（deltaMode 1・2）は、画素へ直してから溜める
      const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1;
      const delta = (Number(event.deltaY) || 0) * unit;
      if (delta === 0) return;
      // 向きが変わったら、溜めていた分は捨てる（戻したのに反対へ動かない）
      if ((delta < 0) !== (keyWheelCarry < 0)) keyWheelCarry = 0;
      keyWheelCarry += delta;
      // 手前へ回す（deltaY が負）と大きく。ふつうのズームと同じ向き
      while (keyWheelCarry <= -KEY_WHEEL_STEP) {
        keyWheelCarry += KEY_WHEEL_STEP;
        sizeSet(size + 1);
      }
      while (keyWheelCarry >= KEY_WHEEL_STEP) {
        keyWheelCarry -= KEY_WHEEL_STEP;
        sizeSet(size - 1);
      }
    },
    { capture: true, passive: false }
  );
  /* keys:end */

  /* find:start */
  /*
    ── 本文を探す（Ctrl+F。作者の裁定、2026-10-02。設計書6.25） ──
    **VS Code の検索の小窓（enableFindWidget）は使わない。** 打つ面には、
    用語の色を重ねるために本文の透明な写し（#marks）が載っており、ブラウザの
    検索はこれも本文として数える——同じ所が2回ずつ当たり、写しの側へ当たると
    写しだけが転がって、色の重ねが本文とずれる。そこで探すのは自前で行う。

    - 探すのは**記法の本文**（打つ面の値・組んで書く面の記法）。どちらの面も
      同じ位置で数えるので、面を替えても同じ所が当たる
    - **探している間は、原稿の選択にも焦点にも触らない。** 選んだまま
      Enter を押すと、見つけた語が改行に置き換わる（原稿が壊れる）。
      見つけた所は塗るだけにして（読み上げと同じ層・同じ仕掛け）、
      閉じたときに初めて、そこを選んで原稿へ戻る
    - 縦書きでも横書きでも、塗った所が見えるまで面を転がす
      （読み上げの aloudNudgeWriteIntoView／composeNudgeIntoView）
  */
  const findInput = document.getElementById("findInput");
  const findCountLabel = document.getElementById("findCount");
  let findIsOpen = false;
  /** 探し始めた位置（開いたときのカーソル）。打つたびにここから探し直す */
  let findFrom = 0;
  /** いま塗っている所（記法の位置）。無ければ null */
  let findHit = null;

  /** いま面が持っている本文（記法） */
  function findTextNow() {
    if (rlOn) return rlSession.state().text;
    return composeOn ? composeTextNow() : write.value;
  }

  function findCaretNow() {
    if (rlOn) return rlSession.state().selection;
    if (composeOn) {
      const at = composeSelectionNow();
      return at ? at.start : 0;
    }
    return typeof write.selectionStart === "number" ? write.selectionStart : 0;
  }

  /**
   * 選んでいる語を**記法のまま**取る。組んで書く面の画面の字（getSelection）は
   * ルビの読みまで混ざる（「漢字かんじ」）ので、記法の位置で切り出す
   */
  function findPickedNow() {
    if (composeOn) {
      const at = composeSelectionNow();
      return at && at.end > at.start ? composeTextNow().slice(at.start, at.end) : "";
    }
    return selectionText();
  }

  /** 当たる所の頭をすべて。重ならないように語の長さずつ進む */
  function findAll(text, word) {
    const hits = [];
    if (!word) return hits;
    let at = text.indexOf(word);
    while (at >= 0) {
      hits.push(at);
      at = text.indexOf(word, at + word.length);
    }
    return hits;
  }

  function findClearMark() {
    rlClearMark("rl-find");
    aloudClearWriteMark();
    if (composeHighlightsUsable()) {
      try {
        CSS.highlights.delete("novelai-find");
      } catch (error) {
        /* 消せなくても本文は変わらない */
      }
    }
  }

  /** 見つけた所を塗って、見えるところまで転がす。選択と焦点には触らない */
  function findPaint(start, end) {
    findClearMark();
    if (rlOn) {
      rlShowMark("rl-find", start, end);
      rlScrollToRange(start, end);
      return;
    }
    if (composeOn) {
      if (composeHighlightsUsable()) {
        try {
          const atoms = composeCurrentAtoms();
          const head = composeOffsetToPoint(atoms, start);
          const tail = composeOffsetToPoint(atoms, end);
          if (head && tail) {
            const range = document.createRange();
            range.setStart(head.node, head.offset);
            range.setEnd(tail.node, tail.offset);
            CSS.highlights.set("novelai-find", new Highlight(range));
          }
        } catch (error) {
          /* 色が置けなくても、転がすことはできる */
        }
      }
      composeNudgeIntoView(start);
      return;
    }
    const text = write.value;
    while (aloudMarks.firstChild) {
      aloudMarks.removeChild(aloudMarks.firstChild);
    }
    aloudMarks.appendChild(document.createTextNode(text.slice(0, start)));
    const span = document.createElement("span");
    span.className = "mark-find";
    span.textContent = text.slice(start, end);
    aloudMarks.appendChild(span);
    aloudMarks.appendChild(document.createTextNode(text.slice(end)));
    // 塗る前に枠と位置を合わせておかないと、下の採寸が別の場所を測る
    alignMarksBox();
    syncMarksScroll();
    aloudNudgeWriteIntoView(span);
  }

  /**
   * 探す。step は 0（開いた位置から探し直す）・1（次）・-1（前）。
   * 端まで来たら反対の端へ回る
   */
  function findGo(step) {
    const word = findInput.value;
    findClearMark();
    if (!word) {
      findHit = null;
      findCountLabel.textContent = "";
      return;
    }
    const hits = findAll(findTextNow(), word);
    if (hits.length === 0) {
      findHit = null;
      findCountLabel.textContent = "見つかりません";
      return;
    }
    let index = -1;
    if (step === 0 || findHit === null) {
      index = hits.findIndex(function (at) { return at >= findFrom; });
      if (index < 0) index = 0;
    } else if (step > 0) {
      index = hits.findIndex(function (at) { return at > findHit.start; });
      if (index < 0) index = 0;
    } else {
      for (let i = hits.length - 1; i >= 0; i--) {
        if (hits[i] < findHit.start) {
          index = i;
          break;
        }
      }
      if (index < 0) index = hits.length - 1;
    }
    findHit = { start: hits[index], end: hits[index] + word.length };
    findCountLabel.textContent = index + 1 + "／" + hits.length;
    findPaint(findHit.start, findHit.end);
  }

  function findOpen() {
    if (!findIsOpen) {
      // 読み上げと同じ塗りの層を使うので、読み上げは終える（向きを変えたときと同じ）
      if (aloudOn) aloudFinish();
      findIsOpen = true;
      findFrom = findCaretNow();
      findHit = null;
      // 列（finding）と塗りの層（findmark）は別の札にする。閉じるときに、
      // 列を畳んだあとの組みで、もう一度塗って測るため（findClose）
      document.body.classList.add("finding");
      document.body.classList.add("findmark");
      // 1行の短い語を選んでいれば、それを探す語にする（ブラウザの検索と同じ）
      const picked = findPickedNow();
      if (picked && picked.length <= 100 && picked.indexOf(String.fromCharCode(10)) < 0) {
        findInput.value = picked;
      }
      if (findInput.value) findGo(0);
    }
    findInput.focus();
    findInput.select();
  }

  /** 閉じる。見つけた所があれば、そこを選んで原稿へ戻る */
  function findClose() {
    if (!findIsOpen) return;
    findIsOpen = false;
    document.body.classList.remove("finding");
    findClearMark();
    const hit = findHit;
    findHit = null;
    /*
      **列を畳むと面の高さが変わり、縦書きでは行が組み直される**——見えていた
      所が画面の外へ出ることがある。さらに打つ面は、焦点を入れて選び直すと
      転がりが先頭へ戻ることがある（どちらも右の枠の Chromium で確かめた）。
      そこで、選んだあとに**もう一度塗って測り、そこまで転がしてから塗りを外す**
      （塗りの層は findmark の間だけ出ている）
    */
    if (rlOn) {
      document.body.classList.remove("findmark");
      // 見つけた語の頭にカーソルを置き、語をしばらく光らせる（選ばない。続けて打った字と替わらないように）
      rlMoveWhenSettled(function () {
        if (hit) rlLandOn(hit.start, hit.end, hit.start);
        else rlFocus();
      });
      return;
    }
    if (composeOn) {
      compose.focus();
      if (hit) {
        composeRestoreCaret(hit);
        composeNudgeIntoView(hit.start);
      }
      document.body.classList.remove("findmark");
      return;
    }
    write.focus();
    if (hit) {
      try {
        write.setSelectionRange(hit.start, hit.end);
      } catch (error) {
        /* 範囲外なら置かない（本文は壊れない） */
      }
      findPaint(hit.start, hit.end);
      findClearMark();
    }
    document.body.classList.remove("findmark");
  }

  /*
    **変換中の Enter は、語を確定するためのもの。** ここで探すと、
    確定した瞬間に次へ飛ぶ。isComposing と 229 だけでは、compositionend の
    あとに届く確定の Enter をすり抜ける（見分け方は imeEnterGuardScript.ts）
  */
${IME_ENTER_GUARD_SOURCE}
  const isFindImeEnter = watchImeEnter(findInput);
  findInput.addEventListener("keydown", function (event) {
    // 変換中のキーは Esc も含めて日本語入力に任せる（これまでどおり）
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      if (isFindImeEnter(event)) return;
      event.preventDefault();
      findGo(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      findClose();
    }
  });
  // 打つたびに探し直す。変換中は確定を待つ（候補を出している間は動かさない）
  findInput.addEventListener("input", function (event) {
    if (event.isComposing) return;
    findGo(0);
  });
  findInput.addEventListener("compositionend", function () {
    findGo(0);
  });
  document.getElementById("findNext").addEventListener("click", function () {
    findGo(1);
  });
  document.getElementById("findPrev").addEventListener("click", function () {
    findGo(-1);
  });
  document.getElementById("findClose").addEventListener("click", findClose);
  /*
    **本文が変わったら塗りを外す。** 塗りは本文を写して作っているので、
    打ったあとも残すと別の字に色が付く。次を押せば今の本文で探し直す
  */
  function findOnEdit() {
    if (findIsOpen && findHit !== null) {
      findClearMark();
      findHit = null;
    }
  }
  write.addEventListener("input", findOnEdit);
  compose.addEventListener("input", findOnEdit);
  /* find:end */

  /* rline:start */
  /*
    ── 右傍線の入力欄（設計書6.25.2 の【裁定】2026-11-16 夜。テスト中） ──
    設定「変換中の線」が右で、縦書きで、EditContext があるときだけ、打つ面の代わりに出す。
    中身の決まり（送る間合い・溜め方・返事の見分け方）は core/rightImeLineScript.ts。
    **本文の送受は打つ面と同じ道を通る**：打つ面の値（write.value）を揃えて send を呼ぶので、
    current・返事の履歴（rememberSent／isOwnEcho）・便の番号と元（postEdit）・字数・控えは
    打つ面のものをそのまま使う。拡張機能の側の受け取りと書き戻しも同じ。
    組んで書く面のルビの組みは持ち込まない（地の文の字を記法のまま並べる。テスト中の制限）
  */
${RIGHT_IME_LINE_SOURCE}
  const rline = document.getElementById("rline");

  /**
   * 右傍線の欄へ焦点を入れる。**rline.focus() を直に呼ばない**——この欄はブラウザのカーソルを持たないので、
   * 画面が話の頭まで流れる（作者の報告 2027-01-01。コピー・切り取りで飛んだ）。見せたい所へは呼ぶ側が流す
   */
  function rlFocus() {
    rline.focus({ preventScroll: true });
  }

  /** 設定「変換中の線」（"left"／"right"。本文の便に添えて届く） */
  let rlSetting = "left";
  /** 右の入力欄を出しているか */
  let rlOn = false;
  /** 右の入力欄の受け持ち（rlCreateSession）と、いまの EditContext */
  let rlSession = null;
  let rlContext = null;
  /** ←→ で列を渡るときに覚えておく高さ（at はそのときのカーソル。動かされたら使わない） */
  let rlGoal = null;
  /** EditContext が無いことを、もう知らせたか（知らせは1回だけ） */
  let rlUnsupportedNoted = false;
  /** 確定の合図を、確定の Enter の見分け（watchImeEnter）へも渡す受け口 */
  const rlCompositionWatchers = { compositionstart: [], compositionend: [] };
  /*
    **確定の Enter を改行にしない**（設計書6.25.2）。探す欄と同じ watchImeEnter を通す。
    合図（compositionstart／compositionend）は EditContext に届き、キーは欄に届くので、
    受け口を分けて渡す
  */
  const rlIsImeEnter = watchImeEnter({
    addEventListener: function (type, listener) {
      if (type === "compositionstart" || type === "compositionend") {
        rlCompositionWatchers[type].push(listener);
      } else {
        rline.addEventListener(type, listener);
      }
    },
  });

  /** 前に割った本文と、その塊（カーソルを動かすだけの描き直しで、全部の行を割り直さない） */
  let rlChunked = { text: "", notation: "", chunks: [] };
  /** 組んで見せるルビ・傍点の並び。記法の読み分けは組んで書く面と同じ composeParts を使い、写しを置かない */
  function rlChunks(text) {
    if (rlChunked.text !== text || rlChunked.notation !== composeNotation) {
      const partsOf = function (line) { return composeParts(line, composeNotation); };
      rlChunked = { text: text, notation: composeNotation, chunks: rlChunksOf(text, partsOf) };
    }
    return rlChunked.chunks;
  }

  /** 押した所・列の移動の行き先。塊の中なら外の端へ（rlOutOfChunk） */
  function rlOutside(at) {
    return at === undefined ? at : rlOutOfChunk(rlChunks(rlSession.state().text), at);
  }

  /** 指の指す位置。もう記法に戻してある塊の中は、字の並びがずれないのでそのまま使う。ほかの塊は外の端へ */
  function rlPointed(at) {
    if (at === undefined) return at;
    const state = rlSession.state();
    const chunk = rlChunkAt(rlChunks(state.text), at);
    return chunk && chunk === rlChunkAt(rlChunks(state.text), state.anchor) ? at : rlOutside(at);
  }

  /**
   * ルビ・傍点の上を押して離したときに、カーソルを入れる位置。塊の上でなければ null。
   * 読みを押したら読みの頭、親文字を押したらその字のそば（矢印で入ったときと同じく、そこで直せる）
   */
  function rlTapInside(target, x, y) {
    const hit = target && target.closest ? target : null;
    const own = hit && (hit.closest("[data-i]") || (hit.closest("ruby") || hit).querySelector("ruby [data-i]"));
    if (!own || !rline.contains(own)) return null;
    const first = Number(own.dataset.i);
    const chunk = rlChunkAt(rlChunks(rlSession.state().text), first + 0.5);
    if (chunk === null) return null;
    if (hit.closest("rt")) return chunk.baseEnd + 1;
    const r = own.getBoundingClientRect();
    const before = vertical !== false ? y < (r.top + r.bottom) / 2 : x < (r.left + r.right) / 2;
    const at = first + (before ? 0 : Number(own.dataset.n || "1"));
    return Math.min(chunk.baseEnd, Math.max(chunk.baseStart, at));
  }

  /** 縦中横にする字の並び（縦書きのときだけ）。規則は組んで書く面と同じ composeTcyRuns を使い、写しを置かない */
  function rlTcyRuns(text) {
    return vertical !== false ? rlRunsOutside(composeTcyRuns(text), rlChunks(text)) : [];
  }

  /** どの面を使うかを選び直す。左のまま（既定）なら何もしない */
  function rlRefresh() {
    if (!rline) return;
    const want = rlChoosePane(rlSetting, vertical !== false, "EditContext" in window);
    if (want === "unsupported" && !rlUnsupportedNoted) {
      rlUnsupportedNoted = true;
      note.textContent =
        "変換中の線を右に出す入力欄は、この画面では使えません。今までの入力欄で書きます";
      vscode.postMessage({
        type: "log",
        text: "原稿エディタ：設定「変換中の線」が右ですが、EditContext が無いので今までの入力欄で開きました",
      });
    }
    if (want === "rline" && !rlOn) rlEnter();
    else if (want !== "rline" && rlOn) rlLeave();
  }

  /** 打つ面の値と、右の入力欄の字が食い違っていれば揃える（品書きなど、欄の外の書き換え） */
  function rlAdoptWrite() {
    if (rlOn && rlSession) rlSession.adopt(write.value);
  }

  /**
   * カーソルと選んだ範囲を、打つ面にも置く。カーソルの行・品書き・ルビと傍点の頼み・付箋・相談は、
   * 打つ面の選択を読む
   */
  function rlSyncWriteCaret() {
    if (!rlSession) return;
    const at = rlRangeOf(rlSession.state());
    try {
      if (write.selectionStart !== at.start || write.selectionEnd !== at.end) write.setSelectionRange(at.start, at.end);
    } catch (error) {
      /* 範囲外なら置かない（本文は壊れない） */
    }
  }

  /** 欄と、カーソルの場所を EditContext へ返す（候補の窓を出す場所） */
  function rlReportBounds() {
    if (!rlContext) return;
    rlContext.updateControlBounds(rline.getBoundingClientRect());
    const caret = rline.querySelector(".rl-caret");
    if (caret) rlContext.updateSelectionBounds(caret.getBoundingClientRect());
  }

  /**
   * カーソルを見える所へ（この欄は字を自分で描くので、ブラウザは送ってくれない）。**見えていれば動かさない。**
   * partly なら、列の端が少し隠れているだけでも動かさない
   */
  function rlRevealCaret(partly) {
    const caret = rline.querySelector(".rl-caret");
    if (!caret) return;
    const delta = rlRevealDelta(caret.getBoundingClientRect(), rline.getBoundingClientRect(), 24, partly === true);
    if (delta.x !== 0) rline.scrollLeft += delta.x;
    if (delta.y !== 0) rline.scrollTop += delta.y;
  }

  /** カーソルの箱が、少しでも読める幅で見えているか */
  function rlCaretSeen() {
    const caret = rline.querySelector(".rl-caret");
    if (!caret) return false;
    const off = rlRevealDelta(caret.getBoundingClientRect(), rline.getBoundingClientRect(), 0, true);
    return off.x === 0 && off.y === 0;
  }

  /** 前に描いたときの、カーソルの列の場所（流した量によらない） */
  let rlCaretColumn = null;

  /** outside は、打ったのでなく外から届いた中身で描き直すとき */
  function rlRender(outside) {
    if (!rlSession) return;
    // 読み返している間に外で変わっても、カーソルの所へ飛ばさない（ほかの2面と同じ）。見えていたときだけ追う
    const follow = outside !== true || rlCaretSeen();
    const state = rlSession.state();
    rline.innerHTML = rlRenderHtml(state, rlTcyRuns(state.text), rlMemoRanges(state.text), rlChunks(state.text));
    const picked = rlRangeOf(state);
    rline.classList.toggle("rl-ranged", picked.start !== picked.end);
    rlRepaintMark();
    rlSyncWriteCaret();
    /*
      **カーソルの行を校正・メモパネルへ知らせる**（設計書6.40.4）。ほかの2面は、選択の知らせ
      （selectionchange）と click・keyup で知らせる。この欄の選択は EditContext のもので、画面の
      選択は動かないので、描き直したここから頼む（200ミリ秒まとめ、同じ行なら送らない）
    */
    if (!rlSession.isComposing()) notifyCaret();
    /*
      **同じ列にいる間は、列の端が少し隠れていても寄せない**（受付 T0094。押した・打ち直した所が動く）。
      別の列へ移ったときは、まるごと見える所へ寄せる。**変換中も同じ**——確定まで待つと、次の列へ出た字が
      見えないまま打つことになり、確定でまとめて動く。
      押して引いている間は寄せない——指の下の字がずれて、選んでいない所まで伸びる
      （欄の端の外まで引いたときだけ、rlDragScroll が送る）
    */
    const caret = rline.querySelector(".rl-caret");
    const column = caret
      ? caret.getBoundingClientRect().right - rline.getBoundingClientRect().right + rline.scrollLeft
      : null;
    const stayed = column !== null && rlCaretColumn !== null && Math.abs(column - rlCaretColumn) < 2;
    rlCaretColumn = column;
    if (follow && document.activeElement === rline && rlDrag === null) rlRevealCaret(stayed);
    // 候補の窓は、寄せたあとの場所に出す
    rlReportBounds();
    // 描き直すと字の span が作り直され、色のクラスも消える。次のフレーム（描く前）で付け直す
    rlScheduleHighlight();
    plChanged();
  }

  /* ── 印（探す・飛んだ行。設計書6.25.2） ──
     打つ面の重ね敷き（#aloudmarks）も組んで書く面の Custom Highlight も、この欄には届かない。
     用語の色と同じく、描いた字の箱にクラスを付ける。**組みも本文も動かさない** */
  /** いま付けている印：クラス・範囲・そのときの本文。無ければ null */
  let rlMark = null;
  let rlMarkSpans = [];

  /** start〜end に掛かる字の箱（縦中横は2字で1つの箱） */
  function rlSpansIn(start, end) {
    return Array.prototype.filter.call(rline.querySelectorAll("[data-i]"), function (span) {
      const at = Number(span.dataset.i);
      return at < end && at + Number(span.dataset.n || "1") > start;
    });
  }

  /** その位置の字を受け持つ箱。縦中横のうしろの字・組んだ塊の印は、手前の箱が持つ。無ければ null */
  function rlSpanAt(at) {
    return rline.querySelector('[data-i="' + at + '"]') || rlSpansIn(at, at + 1)[0] || null;
  }

  function rlPaintMark() {
    rlMarkSpans = rlSpansIn(rlMark.start, rlMark.end);
    for (const span of rlMarkSpans) span.classList.add(rlMark.name);
  }

  function rlShowMark(name, start, end) {
    if (!rlOn || !rlSession) return;
    if (rlMark !== null) rlClearMark(rlMark.name);
    rlMark = { name: name, start: start, end: end, text: rlSession.state().text };
    rlPaintMark();
  }

  /** その名前の印が付いていれば外す（探すと飛んだ行の光りが、互いの印を消さない） */
  function rlClearMark(name) {
    if (rlMark === null || rlMark.name !== name) return;
    for (const span of rlMarkSpans) span.classList.remove(name);
    rlMark = null;
    rlMarkSpans = [];
  }

  /** 描き直しで字の箱が作り直されたあと。**本文が変わっていたら付け直さない**（別の字に付く） */
  function rlRepaintMark() {
    if (rlMark === null) return;
    rlMarkSpans = [];
    if (rlSession.state().text === rlMark.text) rlPaintMark();
    else rlMark = null;
  }

  /** 飛んだ先の前後に、少なくとも何行ぶん見せるか（これに REVEAL_SLACK が足されて2〜3行になる） */
  const RL_LANDING_LINES = 2;

  /**
   * その箱を、前後の行も見える所へ送る。端ぎりぎりだと次の行が半分隠れ、どこへ来たのか分かりにくい
   * （2026-12-24 の写真）。打つ面は焦点を入れ直すときに Chromium が余裕を取って送るが、この欄は
   * 自分で送る。長い段落で余裕が入りきらなければ、段落が入る所まで余裕を減らす。話の端はブラウザが止める
   */
  function rlScrollToBox(whole, head) {
    const pane = rline.getBoundingClientRect();
    const upright = vertical !== false;
    const free = upright
      ? pane.right - pane.left - (whole.right - whole.left)
      : pane.bottom - pane.top - (whole.bottom - whole.top);
    const room = Math.max(0, Math.min(wheelStep(rline, 1) * RL_LANDING_LINES, free / 2));
    const inner = {
      left: pane.left + (upright ? room : 0),
      right: pane.right - (upright ? room : 0),
      top: pane.top + (upright ? 0 : room),
      bottom: pane.bottom - (upright ? 0 : room),
    };
    const delta = revealScrollDelta(inner, whole, head, upright);
    if (delta.left !== 0) rline.scrollLeft += delta.left;
    if (delta.top !== 0) rline.scrollTop += delta.top;
  }

  /** start〜end をまるごと見える所へ送る（入りきらなければ頭を。revealScroll の但し書き）。測れなければ false */
  function rlScrollToRange(start, end) {
    const rects = rlSpansIn(start, end)
      .map(function (span) { return span.getBoundingClientRect(); })
      .filter(function (r) { return r.right > r.left && r.bottom > r.top; });
    if (rects.length === 0) return false;
    const whole = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const r of rects) {
      whole.left = Math.min(whole.left, r.left);
      whole.top = Math.min(whole.top, r.top);
      whole.right = Math.max(whole.right, r.right);
      whole.bottom = Math.max(whole.bottom, r.bottom);
    }
    rlScrollToBox(whole, rects[0]);
    return true;
  }

  /** 焦点を入れてカーソルを at に置き、start〜end を見せて、しばらく光らせる（飛ぶ・探すを閉じたとき） */
  function rlLandOn(start, end, at) {
    revealFlashClear();
    rlFocus();
    rlSession.moveCaret(at);
    // 読み上げ・探すの印を出しているあいだは借りない（打つ面と同じ）
    if (!aloudOn && !findIsOpen) revealFlashRlineOn(start, end);
    const text = rlSession.state().text;
    const placed = rlSession.state().selection;
    const show = function () {
      // 空の行など、字の箱が無ければカーソルの箱で送る
      if (!rlScrollToRange(start, end)) {
        const caret = rline.querySelector(".rl-caret");
        if (caret) rlScrollToBox(caret.getBoundingClientRect(), caret.getBoundingClientRect());
      }
      // 長い段落の終わりに置いたときは、カーソルを優先する
      if (at !== start) rlRevealCaret();
    };
    show();
    // **開いた直後は、あとでもう一度送る**（面の大きさが決まり直す。revealLine の但し書き）。
    // 作者がカーソルを動かした・打ったあとは触らない
    for (const wait of [150, 500]) {
      setTimeout(function () {
        if (!rlOn || !rlSession || rlSession.isComposing()) return;
        const now = rlSession.state();
        if (now.text === text && now.selection === placed) show();
      }, wait);
    }
  }

  /** 変換の終わりを待っている移動（飛ぶ・探すを閉じたとき）。無ければ null */
  let rlMoveWaiting = null;
  /** 変換の終わりの合図を待つ長さ（ミリ秒） */
  const RL_MOVE_WAIT_MS = 1000;

  /** 欄の字を、打つ面の値へ揃えて送る（まだ送っていない字があるときだけ送る） */
  function rlSendShown() {
    // **先に打つ面の値へ揃える。** 欄の外の操作（品書きなど）が打つ面の値を変えて送った
    // あとなら、そちらが新しい。揃えは変換中・未送信の字があるときは触らないので、
    // このあと食い違いが残るのは、欄に送っていない字があるときだけ
    rlAdoptWrite();
    const shown = rlSession.state().text;
    if (shown === write.value) return;
    write.value = shown;
    // 値を入れると打つ面のカーソルは末尾へ飛ぶ。すぐあとでカーソルの行を読む所がある（keyHandOver）
    rlSyncWriteCaret();
    send();
  }

  /**
   * カーソルを離れた所へ移す前に、**変換中の字をその場で確定して送る**（作者の決め 2026-11-30
   * 「変換中に切り替えたら、その場で確定して切り替える」に合わせる）。変換の途中で EditContext の
   * カーソルを動かすと、日本語入力の持っている範囲とずれて、字が別の所へ入る。
   * 焦点を外すと確定するので、合図（compositionend）と確定ぶんの字を待ってから動かす。
   * 合図が来なければ動かさない（字には触らない）。外した焦点は欄へ戻す——どこにも無いままだと、
   * 続けて打った字の入る先が無い。待つ間に作者がほかへ移っていれば取り返さない
   *
   * @param notDone 合図が来なかったときに出す文（省けば「移っていません」）
   */
  function rlMoveWhenSettled(move, notDone) {
    if (!rlOn || !rlSession) return;
    if (!rlSession.isComposing()) {
      rlMoveWaiting = null;
      rlSendShown();
      move();
      return;
    }
    rlMoveWaiting = move;
    rline.blur();
    setTimeout(function () {
      if (rlMoveWaiting !== move) return;
      rlMoveWaiting = null;
      note.textContent =
        notDone || "変換の途中のため、その場所へ移っていません。変換を確定してから、もう一度お試しください";
      const focused = document.activeElement;
      // 待つ間に作者がパレットなどへ移っていたら、取り返さない
      if (rlOn && document.hasFocus() && (!focused || focused === document.body)) rlFocus();
    }, RL_MOVE_WAIT_MS);
  }

  /**
   * 拡張機能が読んだクリップボードの字を、頼んだときの所（wanted：at と、そのときの本文 before）へ入れる。
   * 待つ間に本文が変わっていたら、いまの選びの後ろへ入れる——頼んだあとに選んだ字は替えない
   * （takeClipboardText と同じ決まり）。入れられなければ黙って捨てずに言う
   */
  function rlPasteWhenSettled(plain, wanted) {
    rlMoveWhenSettled(function () {
      rlFocus();
      const now = rlSession.state();
      if (wanted.at && now.text === wanted.before) rlSession.select(wanted.at.start, wanted.at.end);
      else rlSession.moveCaret(rlRangeOf(now).end);
      // 拡張機能から届いた字なので、貼り付けの知らせは立っていない（handActs の説明）
      handActs++;
      rlSession.insert(plain);
    }, "変換の途中のため、貼り付けていません。変換を確定してから、もう一度貼り付けてください");
  }

  /** 変換の終わりの合図のあと。確定ぶんの字を受けて送る1周のあとで、待たせた移動をする */
  function rlRunWaitingMove() {
    const move = rlMoveWaiting;
    if (move === null) return;
    setTimeout(function () {
      if (rlMoveWaiting !== move || !rlOn || !rlSession || rlSession.isComposing()) return;
      rlMoveWaiting = null;
      rlSendShown();
      move();
    }, 0);
  }

  /** 欄で本文が打たれた。古い本文の印と、探すで見つけた所を捨てる（打つ面・組んで書く面の input と同じ） */
  function rlNoteEdit() {
    saveStateTyped();
    revealFlashClear();
    findOnEdit();
  }

  /*
    **設定資料の用語の色を、この欄の字にも置く**（2026-12-09 作者の報告「縦書きで設定資料の
    ハイライトが全く付かない」。設定「変換中の線」＝右のとき）。この欄は字を自分で描くので、
    打つ面の重ね敷き（#marks）も組んで書く面の色付けも届かず、色が1つも出ていなかった。
    **色は字の span のクラス（.mark-種類。打つ面の重ね敷きと同じ規則）で付ける**（2026-12-12
    作者の指摘「文字が切れてますね」）。1.15.7 では組んで書く面と同じ Custom Highlight で重ねたが、
    縦書きで1字ずつの span を丸ごと塗ると、Chromium が字の左側（隣の行の側）を縦に約2割削った。
    クラスは字の色だけを変えるので、字の箱も候補の窓の位置（rlReportBounds）も動かない。
    付けるのは描いたあと（描き直しの次のフレーム・用語の便のあと）。描き直しなしで便だけ届く
    ことがある（自分が送った本文の返事では描き直さない）ので、毎回、前に付けた字から外してから付ける。
    **位置が欄の本文のものだと確かめてから付ける**（rlTermUnits。違えば外すだけ）——打った直後や
    変換中は欄の字が先へ進んでいて、そのまま付けると別の字が塗られる
  */
  let rlHighlightTimer = null;
  /** 前に色のクラスを付けた字（外すときにこれだけをなめる） */
  let rlMarkedSpans = [];
  function rlClearTermClasses() {
    for (const span of rlMarkedSpans) {
      span.classList.remove("mark-character", "mark-location", "mark-ability", "mark-organization");
    }
    rlMarkedSpans = [];
  }
  function rlApplyHighlights() {
    if (!rlOn || !rlSession) return;
    try {
      rlClearTermClasses();
      const text = rlSession.state().text;
      const units =
        termSpans.length === 0 ? [] : rlTermUnits(text, termsForText, termSpans, COMPOSE_HIGHLIGHTS);
      const classes = rlTermClassMap(text, units);
      if (Object.keys(classes).length > 0) {
        /*
          描いた字を1回だけなめて、表で引く。用語ごとに querySelector で探すと、
          4万字の話では用語の数だけ全部の字をなめることになる
        */
        const drawn = rline.querySelectorAll("[data-i]");
        for (let k = 0; k < drawn.length; k++) {
          // 縦中横は2字で1つの span なので、中のどの字に付く色でも拾う（用語がうしろの字から始まることがある）
          const at = Number(drawn[k].dataset.i);
          const count = Number(drawn[k].dataset.n || "1");
          let name = classes[at];
          for (let j = 1; name === undefined && j < count; j++) name = classes[at + j];
          if (name === undefined) continue;
          drawn[k].classList.add(name);
          rlMarkedSpans.push(drawn[k]);
        }
      }
    } catch (error) {
      // **色が出ないだけで、入力は動く。** ここで止めない
      rlClearTermClasses();
    }
  }

  /** 色付けは1フレームに1回へまとめる（変換中の描き直しのたびに付け直さない） */
  function rlScheduleHighlight() {
    if (!rlOn) return;
    if (rlHighlightTimer !== null) return;
    rlHighlightTimer = requestAnimationFrame(function () {
      rlHighlightTimer = null;
      rlApplyHighlights();
    });
  }

  /**
   * 付箋（シーンメモ）の行の範囲（前から順）。打つ面と同じ黄色で塗る（設計書6.40.3）。行の見分けは
   * ほかの面と同じ memoScanLines で、行の頭に出す丸の色（head）も組んで書く面と同じ memoClassesOf から取る。
   * **クラスは字と一緒に描く**（rlRenderHtml）。描いたあとで付けていたときは、1字打つたびに話の字を
   * もう一度なめ、塗り直しも2度になって、付箋のある3万字の話で打つのが遅くなった（2026-12-24）
   */
  function rlMemoRanges(text) {
    const lines = text.split("\\n");
    const memo = memoClassesOf(lines);
    const ranges = [];
    let at = 0;
    for (let k = 0; k < lines.length; k++) {
      if (memo[k] !== "" && lines[k].length > 0) {
        // "memo memo-todo" の後ろだけを使う。色の決まっていないタグは灰色（memo-other）
        ranges.push({ start: at, end: at + lines[k].length, head: memo[k].slice(5) || "memo-other" });
      }
      at += lines[k].length + 1;
    }
    return ranges;
  }

  /**
   * 押された要素（右クリック・ホバー）にある用語。字の span（data-i＝本文の位置）から引く。
   * 決め方は rlTermAt（core/rightImeLineScript.ts）。欄にいないときと、字でない所は null
   */
  function rlTermFromTarget(target) {
    if (!rlOn || !rlSession) return null;
    const el = target && target.closest ? target.closest("[data-i]") : null;
    if (!el || !rline.contains(el)) return null;
    // 縦中横は2字で1つの span。色（rlApplyHighlights）と同じく、中のどの字に掛かる用語でも引く
    const at = Number(el.dataset.i);
    const count = Number(el.dataset.n || "1");
    let found = null;
    for (let j = 0; !found && j < count; j++) {
      found = rlTermAt(rlSession.state().text, termsForText, termSpans, at + j);
    }
    return found;
  }

  /*
    **ホバーのチップも出す**（組んで書く面と同じ。色は付いているのに、載せても何も出ない、
    という食い違いを作らない）。字は要素なので、指の下の字の箱をチップの位置に使う
  */
  rline.addEventListener("mousemove", function (event) {
    const span = rlTermFromTarget(event.target);
    if (!span) {
      tip.classList.remove("open");
      return;
    }
    fillTip(span.name, span.kind, span.summary);
    placeTip(event.target.closest("[data-i]").getBoundingClientRect());
  });
  rline.addEventListener("mouseleave", function () {
    tip.classList.remove("open");
  });
  rline.addEventListener("scroll", function () {
    tip.classList.remove("open");
  });

  /** 描いた字（data-i の span）の四隅 */
  function rlReadBoxes() {
    return Array.prototype.map.call(rline.querySelectorAll("[data-i]"), function (span) {
      const r = span.getBoundingClientRect();
      return {
        i: Number(span.dataset.i),
        n: Number(span.dataset.n || "1"),
        newline: span.textContent === "\\n",
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
      };
    });
  }

  function rlMount(text, at) {
    const Ctor = window.EditContext;
    const context = new Ctor({ text: text, selectionStart: at, selectionEnd: at });
    rlContext = context;
    rline.editContext = context;
    rline.tabIndex = 0;
    rline.setAttribute("role", "textbox");
    rline.setAttribute("aria-multiline", "true");
    rlSession = rlCreateSession(text, {
      // 打つ面の send と同じ道で送る（同じ本文なら送らない・送ったら返事の履歴に覚える）
      commit: function (next) {
        // 欄から出たあとに遅れて届いた送り（確定の1周あと）は捨てる。出るときに送り済み
        // （rlLeave）で、そのあとの打つ面・組んで書く面の値を古い欄の字で上書きしない
        if (rlContext !== context) return;
        if (write.value !== next) {
          write.value = next;
          rlNoteEdit();
        }
        rlSyncWriteCaret();
        send();
      },
      isOwnEcho: isOwnEcho,
      forgetSent: forgetSent,
      /*
        **欄へ入れた本文は、打つ面の値にも入れる。** 変換中に溜めた本文は、欄の中で確定のあとに
        入る（rlTakeIncoming を通らない）。打つ面の値を古いまま残すと、次のキー・焦点の揃え
        （rlAdoptWrite）が古い本文を欄へ戻し、しかも元（editBase）は新しいほうなので、
        **外の変更が黙って元に戻った**（2026-12-24）
      */
      setEditBase: function (text) {
        if (rlContext !== context) return;
        if (write.value !== text) write.value = text;
        rlSyncWriteCaret();
        setEditBase(text);
      },
      current: function () { return current; },
      defer: function (fn) { setTimeout(fn, 0); },
      tellContext: function (start, end, inserted, selection) {
        if (rlContext !== context) return;
        context.updateText(start, end, inserted);
        context.updateSelection(selection, selection);
      },
      tellSelection: function (start, end) {
        if (rlContext !== context) return;
        context.updateSelection(start, end);
      },
      render: rlRender,
      // 変換中に押したメモの追加（Ctrl+/）。確定した字を送ったあとに、右クリックの「ここにメモを追加」と同じ便で頼む
      addMemo: function (outsideChanged) {
        if (rlContext !== context) return;
        if (outsideChanged) {
          // 届いていない行の増減があるおそれがあり、別の行の上へ入りかねない
          note.textContent =
            novelaiKeys("変換の間に、この原稿がほかの場所で変わったため、メモの行は追加していません。もう一度 Ctrl+/ を押すと追加できます");
          return;
        }
        keyHandOver();
        const line = caretLine();
        if (line > 0) vscode.postMessage({ type: "addMemo", line: line });
      },
      tcyRuns: rlTcyRuns,
    });
    context.addEventListener("textupdate", function (event) {
      if (rlContext !== context) return;
      handActs++;
      rlNoteEdit();
      rlSession.textUpdate({
        start: event.updateRangeStart,
        end: event.updateRangeEnd,
        text: event.text,
        selection: event.selectionStart,
      });
    });
    context.addEventListener("textformatupdate", function (event) {
      if (rlContext !== context) return;
      const formats = event.getTextFormats().map(function (f) {
        return { start: f.rangeStart, end: f.rangeEnd, style: String(f.underlineStyle), thickness: String(f.underlineThickness) };
      });
      rlSession.formatUpdate(formats);
    });
    context.addEventListener("compositionstart", function (event) {
      if (rlContext !== context) return;
      handActs++;
      rlSession.compositionStart();
      rlCompositionWatchers.compositionstart.forEach(function (listener) { listener(event); });
    });
    context.addEventListener("compositionend", function (event) {
      if (rlContext !== context) return;
      rlSession.compositionEnd();
      rlCompositionWatchers.compositionend.forEach(function (listener) { listener(event); });
      rlRunWaitingMove();
    });
    // 候補の窓を変換中の字の横に出すため、字の場所を返す
    context.addEventListener("characterboundsupdate", function (event) {
      if (rlContext !== context) return;
      const rects = [];
      for (let i = event.rangeStart; i < event.rangeEnd; i++) {
        // 引けないと画面の左上の空の箱を返し、候補の窓が飛ぶ
        const span = rlSpanAt(i);
        rects.push(span ? span.getBoundingClientRect() : new DOMRect());
      }
      context.updateCharacterBounds(event.rangeStart, rects);
    });
    rlSession.moveCaret(at);
  }

  /** 右の入力欄へ入る。組んで書く面にいたら、望みを残して出る */
  function rlEnter() {
    // 本文がまだ届いていなければ待つ（届いた便で選び直す）
    if (!updateTaken) return;
    /*
      **組んで書く面にまだ送っていない字があれば、出る前に送る**（作者の決め、モバイル版
      2026-11-30：変換中に切り替えたら、その場で確定して切り替える）。ボタンを押すと焦点が
      外れて変換は確定するが、面が送るのは1周あと（compositionend の setTimeout）で、押した
      処理のほうが先に走る。送らずに出ると、欄は確定前の本文で組まれ、確定した字が消える
    */
    if (composeOn) {
      composeUnwrapStaleMarks();
      composeSend();
    }
    const composeAt = composeOn ? composeSelectionNow() : null;
    const at = composeAt ? composeAt.start : write.selectionStart || 0;
    /*
      **組んで書く面にいたら、望み（composeWanted）にして出る。** composeLeave の remember より
      先に立てる——覚えを false にすると、拡張機能にも送られて、左へ戻したときや次の話で
      組んで書く面で開かなくなる。右の入力欄にいる間も、組んで書くを覚えたままにする
    */
    if (composeOn) {
      composeWanted = true;
      composeLeave();
    }
    aloudFinish();
    rlOn = true;
    document.body.classList.add("rline");
    rlMount(write.value, Math.max(0, Math.min(write.value.length, at)));
    enterSurface(rline);
    rlRevealCaret();
    vscode.postMessage({
      type: "log",
      text: "原稿エディタ：変換中の線を右に出す入力欄に切り替えました（テスト中）",
    });
  }

  /** 右の入力欄から出る。入る前に組んで書く面にいたら、そこへ戻す */
  function rlLeave() {
    if (!rlOn) return;
    /*
      **欄にまだ送っていない字があれば、ここで確定して送る**（作者の決め、モバイル版 2026-11-30：
      変換中に切り替えたら、その場で確定して切り替える）。ボタンを押すと欄から焦点が外れて
      変換の終わりの合図は来るが、欄が送るのは1周あと（setTimeout）で、押した処理（click）の
      ほうが先に走る。そのまま出ると、打つ面の値は変換前の本文のまま組み直され、確定した字が
      画面から消えたうえに、1周あとで文書へだけ送られて、画面と文書が食い違った（画面の自動
      テストで踏んだ）。欄の字は打つ面と同じ本文に打った字なので、打った内容を優先して送る
      （flushPending と同じ考え）
    */
    if (rlSession) rlSendShown();
    rlMoveWaiting = null;
    rlWantSelect = null;
    rlDragEnd();
    rlMark = null;
    rlMarkSpans = [];
    const at = rlSession ? Math.min(rlSession.state().selection, write.value.length) : write.selectionStart;
    rline.editContext = null;
    rlContext = null;
    rlSession = null;
    rline.innerHTML = "";
    rlOn = false;
    document.body.classList.remove("rline");
    /*
      **欄の色の予約を捨てる。** 色のクラスは字ごと消えた（上の innerHTML）。組んで書く面の色
      （Custom Highlight）には触らない——この欄はもう登録簿を使わず、組んで書く面の色は
      その面に入る composeEnter が置き直す。予約が残っていても、発火したときに欄にいなければ何もしない
    */
    if (rlHighlightTimer !== null) {
      cancelAnimationFrame(rlHighlightTimer);
      rlHighlightTimer = null;
    }
    rlMarkedSpans = [];
    const resume = composeWanted;
    composeWanted = false;
    write.focus();
    try {
      write.setSelectionRange(at, at);
    } catch (error) {
      /* 範囲外なら置かない */
    }
    if (resume) composeEnter();
  }

  /** ルビ・傍点を入れたあとに選び直す所（本文が届くのを待つ間だけ）。無ければ null */
  let rlWantSelect = null;
  /** 届いた本文が頼みのものなら選ぶ。頼みのあとに作者が動かした・打ったなら捨てる */
  function rlApplyWantSelect() {
    if (rlWantSelect === null || rlSession.isComposing()) return;
    if (textHash(rlSession.state().text) !== rlWantSelect.forText) return;
    const want = rlWantSelect;
    rlWantSelect = null;
    rlSession.select(want.start, want.end);
  }

  /** 外から届いた本文（打つ面の takeIncoming の代わり。順は同じ） */
  function rlTakeIncoming(text, undoCaret) {
    // 選び直しの頼みを受けてから、カーソルが動いた・字が入ったなら当てない（状態は動くたびに作り直される）
    if (rlWantSelect !== null && rlWantSelect.shown !== rlSession.state()) rlWantSelect = null;
    const shownLength = rlSession.state().text.length;
    const result = rlSession.incoming(text, typeof undoCaret === "number" ? undoCaret : undefined);
    if (result === "applied") {
      logRebuildFromIncoming("右傍線", text, shownLength);
      write.value = text;
      rlSyncWriteCaret();
      rlApplyWantSelect();
      if (rlWantSelect !== null) rlWantSelect.shown = rlSession.state();
    } else if (result === "echo") {
      // 欄の外の操作（品書きの貼り付けなど）が打つ面の値を変えて送った返事なら、ここで揃える
      rlAdoptWrite();
    }
  }

  /** Mac か（語ごとのキーの修飾が違う。rlKeyKind） */
  const RL_MAC = /mac/i.test(String(navigator.platform || ""));

  rline.addEventListener("keydown", function (event) {
    if (!rlOn || !rlSession) return;
    rlAdoptWrite();
    if (rlSession.isComposing()) return;
    const kind = rlKeyKind(event, vertical !== false, rlIsImeEnter, RL_MAC);
    if (kind === null) return;
    /*
      **校閲中は、書き換えるキーを止める**（6.25.12。打つ面と同じく、カーソルの移動は通す）。
      打った字（EditContext の textupdate）は止められないが、拡張機能が文書へ入れずに本文を
      送り直すので、欄は元へ戻る（最後の守り）
    */
    if (!rlIsMoveKind(kind) && refuseWhileReviewLocked()) {
      event.preventDefault();
      return;
    }
    // Enter・消すキーは欄が自前で入れるので、beforeinput も textupdate も立たない（handActs の説明）
    handActs++;
    // Shift と一緒に動かすキーは、範囲を伸ばす
    const extend = event.shiftKey && rlIsMoveKind(kind);
    /*
      **話の終わりで次の列へのキーを押したら、改行を1つ足す**（作者の依頼 2026-11-15。上の
      lastLineNewline と同じ決まり）。改行は、この欄の Enter と同じ道で入れる
    */
    if (kind === "nextLine" && !event.shiftKey && !reviewLocked) {
      const now = rlSession.state();
      const picked = rlRangeOf(now);
      if (lastLineNewlineAllowed(now.text, picked.start, picked.end)) {
        rlSession.key("newline");
        event.preventDefault();
        return;
      }
    }
    if (kind === "textStart" || kind === "textEnd") {
      rlSession.moveCaret(kind === "textStart" ? 0 : rlSession.state().text.length, 0, extend);
      event.preventDefault();
      return;
    }
    if (kind === "lineStart" || kind === "lineEnd") {
      const caretMark = rline.querySelector(".rl-caret");
      if (caretMark) {
        const now = rlSession.state();
        rlSession.moveCaret(
          rlColumnEdge(
            rlReadBoxes(), caretMark.getBoundingClientRect(), now.text, now.selection, vertical !== false, kind === "lineEnd"
          ),
          0,
          extend
        );
      }
      event.preventDefault();
      return;
    }
    if (kind === "nextLine" || kind === "prevLine" || kind === "nextPage" || kind === "prevPage") {
      /*
        **隣の列へ**（縦書きの ←→。作者の答え 2026-12-05：ほかの面と同じ動き）。字をこの欄が
        描くので、描いた字の場所から列を選ぶ。続けて押したときは最初の高さを覚えておく
        （覚えはカーソルが動かされていないときだけ使う）
      */
      const caretMark = rline.querySelector(".rl-caret");
      if (caretMark) {
        // 1画面ぶんは、窓に入る列の数より1つ少なく進む（端の列を見失わない）
        const paged = kind === "nextPage" || kind === "prevPage";
        const page = Math.max(1, Math.floor(rline.clientWidth / wheelStep(rline, 1)) - 1);
        const step = (kind === "nextLine" || kind === "nextPage" ? 1 : -1) * (paged ? page : 1);
        const at = rlSession.state().selection;
        const moved = rlCaretAcross(
          rlReadBoxes(),
          caretMark.getBoundingClientRect(),
          rlSession.state().text.length,
          vertical !== false,
          step,
          rlGoal && rlGoal.at === at ? rlGoal.along : null
        );
        rlSession.moveCaret(rlOutside(moved.to), 0, extend);
        rlGoal = { at: rlSession.state().selection, along: moved.goal };
      }
      event.preventDefault();
      return;
    }
    rlSession.key(kind, extend);
    if (kind === "prevParagraph" || kind === "nextParagraph") {
      const landed = rlSession.state().selection;
      if (rlOutside(landed) !== landed) rlSession.moveCaret(rlOutside(landed), 0, extend);
    }
    event.preventDefault();
  });

  /* ── 押して引いて選ぶ ──
     字をこの欄が描くので、ブラウザの選択は使えない（字の箱を描き直すたびに外れる）。押した所から
     引いた所までを、キーの選びと同じ select・moveCaret で選ぶ */
  /** 引いている間：押した指（id）と、いまの指の場所。引いていなければ null */
  let rlDrag = null;
  /** 欄の端の外まで引いたときに、面を送る間隔（ミリ秒） */
  const RL_DRAG_SCROLL_MS = 60;

  /** 指の下の字（data-i の span）。無ければ null。全部の字を測らずに済むので、引いている間に使う */
  function rlCharUnder(x, y) {
    const hit = document.elementFromPoint(x, y);
    const span = hit && hit.closest ? hit.closest("[data-i]") : null;
    return span && rline.contains(span) ? span : null;
  }

  /** 点から、カーソルを置く位置。字の無い所は、いちばん近い列のその位置 */
  function rlPlaceAt(x, y) {
    const upright = vertical !== false;
    const span = rlCharUnder(x, y);
    if (span && span.textContent !== "\\n") {
      const r = span.getBoundingClientRect();
      const before = upright ? y < (r.top + r.bottom) / 2 : x < (r.left + r.right) / 2;
      return rlPointed(Number(span.dataset.i) + (before ? 0 : Number(span.dataset.n || "1")));
    }
    return rlPointed(rlCaretFromPoint(rlReadBoxes(), x, y, upright));
  }

  function rlDragStep() {
    if (rlDrag === null) return;
    rlDrag.frame = 0;
    if (!rlOn || !rlSession || rlSession.isComposing()) {
      rlDragEnd();
      return;
    }
    const to = rlPlaceAt(rlDrag.x, rlDrag.y);
    if (to !== undefined && to !== rlSession.state().selection) rlSession.moveCaret(to, 0, true);
  }

  /** 指が欄の端の外（縦書きは左右、横書きは上下）にある間、面を1行ずつ送って伸ばす */
  function rlDragScroll() {
    if (rlDrag === null) return;
    const pane = rline.getBoundingClientRect();
    const upright = vertical !== false;
    const at = upright ? rlDrag.x : rlDrag.y;
    const way = at <= (upright ? pane.left : pane.top) ? -1 : at >= (upright ? pane.right : pane.bottom) ? 1 : 0;
    if (way === 0) return;
    const step = way * wheelStep(rline, 1);
    if (upright) rline.scrollLeft += step;
    else rline.scrollTop += step;
    rlDragStep();
  }

  function rlDragEnd() {
    if (rlDrag === null) return;
    clearInterval(rlDrag.timer);
    if (rlDrag.frame) cancelAnimationFrame(rlDrag.frame);
    rlDrag = null;
  }

  rline.addEventListener("pointermove", function (event) {
    if (rlDrag === null || event.pointerId !== rlDrag.id) return;
    // 窓の外で離したときは、離した知らせが来ないことがある
    if (!(event.buttons & 1)) {
      rlDragEnd();
      return;
    }
    rlDrag.x = event.clientX;
    rlDrag.y = event.clientY;
    if (!rlDrag.frame) rlDrag.frame = requestAnimationFrame(rlDragStep);
  });
  /** 塊の上を押している間：押した点と、離したらカーソルを入れる位置。塊の上でなければ null */
  let rlTap = null;
  /** 前に押して開いた塊と、押した点（2回押しの2回目は、開いて字がずれたあとに届く） */
  let rlOpened = null;
  /** 押したまま動いても、引いたと見ない幅（px） */
  const RL_TAP_SLOP = 4;
  rline.addEventListener("pointerup", function (event) {
    // 描く前に離しても、離した所まで選ぶ
    if (rlDrag !== null && rlDrag.frame) rlDragStep();
    rlDragEnd();
    const tap = rlTap;
    rlTap = null;
    if (tap === null || !rlOn || !rlSession || rlSession.isComposing()) return;
    const range = rlRangeOf(rlSession.state());
    const still = Math.abs(event.clientX - tap.x) <= RL_TAP_SLOP && Math.abs(event.clientY - tap.y) <= RL_TAP_SLOP;
    if (!still || range.start !== range.end || rlSession.state().text !== tap.text) return;
    rlOpened = { x: tap.x, y: tap.y, at: tap.at, time: event.timeStamp };
    rlSession.moveCaret(tap.at);
  });
  rline.addEventListener("pointercancel", function () {
    rlTap = null;
    rlDragEnd();
  });
  rline.addEventListener("lostpointercapture", rlDragEnd);
  // 字を引いて別の所へ落とす動きは、この欄からは始めない（引くのは選ぶため）
  rline.addEventListener("dragstart", function (event) { event.preventDefault(); });
  // 2回続けて押すと語、3回で段落。押した数（detail）は mousedown で届く
  rline.addEventListener("mousedown", function (event) {
    if (!rlOn || !rlSession || rlSession.isComposing()) return;
    if (event.button !== 0 || event.detail < 2 || event.shiftKey || onOwnScrollBar(event)) return;
    const span = rlCharUnder(event.clientX, event.clientY);
    const at = span ? Number(span.dataset.i) : rlPlaceAt(event.clientX, event.clientY);
    if (at === undefined) return;
    // 指のわずかなぶれで、選んだ語が縮まないように、引く動きにはしない
    rlDragEnd();
    const text = rlSession.state().text;
    // ルビ・傍点の上なら、塊をまるごと（頭の字は塊の頭の位置を持つ）
    const near = rlOpened !== null && event.timeStamp - rlOpened.time < 1000 && Math.abs(event.clientX - rlOpened.x) <= RL_TAP_SLOP && Math.abs(event.clientY - rlOpened.y) <= RL_TAP_SLOP;
    const chunk = rlChunkAt(rlChunks(text), near ? rlOpened.at : span ? at + 0.5 : at);
    rlTap = null;
    const range = event.detail === 2 ? chunk || rlWordAround(text, at) : rlParagraphAround(text, at);
    rlSession.select(range.start, range.end);
  });

  rline.addEventListener("pointerdown", function (event) {
    if (!rlOn || !rlSession || rlSession.isComposing()) return;
    // 面を流そうとしただけなので、カーソルは動かさない（動かすと、次に打つ字が離れた所へ入る）
    if (onOwnScrollBar(event)) return;
    rlAdoptWrite();
    // 字の無い所（列の下の端の先など）を押しても、いちばん近い列のその位置へ置く
    const to = rlPointed(rlCaretFromPoint(rlReadBoxes(), event.clientX, event.clientY, vertical !== false));
    if (to === undefined) return;
    // 押して離しただけなら塊の中へ入れる。引き始めるかもしれないので、離すまで開かない
    const inside = event.button === 0 && !event.shiftKey ? rlTapInside(event.target, event.clientX, event.clientY) : null;
    rlTap = inside === null || rlPointed(inside) === inside ? null
      : { x: event.clientX, y: event.clientY, at: inside, text: rlSession.state().text };
    // 右クリック（Mac は Control+クリックも）は、選んだ範囲の上なら選びを残す（品書きがその範囲に効く）
    if (event.button === 2 || (RL_MAC && event.ctrlKey)) {
      const range = rlRangeOf(rlSession.state());
      if (range.start === range.end || to < range.start || to > range.end) rlSession.moveCaret(to);
      return;
    }
    // 指で触ったときは、面を流す動きと区別が付かないので、引いて選ばない
    if (event.button === 0 && event.pointerType !== "touch") {
      rlDragEnd();
      rlDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, frame: 0, timer: setInterval(rlDragScroll, RL_DRAG_SCROLL_MS) };
      try {
        // 欄の外まで引いても、続きを受け取る
        rline.setPointerCapture(event.pointerId);
      } catch (error) {
        /* 受け取れなくても、欄の中では選べる */
      }
    }
    rlSession.moveCaret(to, 0, event.shiftKey);
  });

  /* ── 切り取り・コピー ──
     本文の字を記法のまま写す（この欄に見えているとおり。打つ面と同じ） */
  /** 選んでいる字。選んでいなければ空 */
  function rlPicked() {
    const state = rlSession.state();
    const range = rlRangeOf(state);
    return state.text.slice(range.start, range.end);
  }

  /** 知らせ（copy・cut）を使わずに写す。写せたら true。焦点は欄へ戻す */
  function rlCopyText(text) {
    const copied = copyTextDirect(text);
    rlFocus();
    return copied;
  }

  /** 写し終わった字を消す（切り取り）。校閲中は写すだけにする（6.25.12） */
  function rlDeletePicked() {
    if (refuseWhileReviewLocked()) return;
    handActs++;
    rlSession.key("delete");
  }

  /** 写す・切り取るの知らせが欄に届いたか（下の execCommand の受けが見る） */
  let rlCopySeen = false;
  for (const type of ["copy", "cut"]) {
    rline.addEventListener(type, function (event) {
      if (!rlOn || !rlSession || rlSession.isComposing() || !event.clipboardData) return;
      const picked = rlPicked();
      if (picked === "") return;
      rlCopySeen = true;
      event.preventDefault();
      event.clipboardData.setData("text/plain", picked);
      if (type === "cut") rlDeletePicked();
    });
  }
  rline.addEventListener("paste", function (event) {
    // 貼り付けの知らせが欄に届いた印（下の execCommand の受けが、拡張機能へ頼むかを決める）
    rlPasteSeen = true;
    if (!rlOn || !rlSession || rlSession.isComposing()) return;
    event.preventDefault();
    // 校閲中は貼らない（6.25.12）
    if (refuseWhileReviewLocked()) return;
    const text = event.clipboardData ? event.clipboardData.getData("text/plain") : "";
    if (text) rlSession.insert(text.replace(/\\r\\n?/g, "\\n"));
  });
  /*
    **ほかの画面から字を落とす**（2026-12-26）。落とした点へ、貼り付けと同じ道で入れる。
    受けるのは字だけ（ファイルは受けない）。**いつも写しとして受ける**（dropEffect）——移動で受けると、
    変換の途中などで入れられなかったときも、元の画面から字が消える
  */
  rline.addEventListener("dragover", function (event) {
    if (!rlOn || !rlSession || !event.dataTransfer) return;
    if (Array.from(event.dataTransfer.types || []).indexOf("text/plain") < 0) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = reviewLocked ? "none" : "copy";
  });
  rline.addEventListener("drop", function (event) {
    if (!rlOn || !rlSession || !event.dataTransfer) return;
    const plain = event.dataTransfer.getData("text/plain");
    if (!plain) return;
    event.preventDefault();
    // 校閲中は入れない（6.25.12）
    if (refuseWhileReviewLocked()) return;
    rlAdoptWrite();
    const before = rlSession.state().text;
    const spot = rlOutside(rlCaretFromPoint(rlReadBoxes(), event.clientX, event.clientY, vertical !== false));
    rlMoveWhenSettled(function () {
      rlFocus();
      // 変換を確定して字が増減していたら、落とした点の字について行く
      if (spot !== undefined) rlSession.moveCaret(caretAcross(before, rlSession.state().text, spot));
      rlSession.insert(plain.replace(/\\r\\n?/g, "\\n"));
    }, "変換の途中のため、ドロップした文字を入れていません。変換を確定してから、もう一度ドロップしてください");
  });

  /*
    **VS Code の Ctrl+V が右の入力欄へ字を運ばないときの受け**（2026-12-05。作者の手の確かめで
    「縦書きと横書きを切り替えると入らなくなりました」、画面の自動テスト
    e2e/manuscriptPasteAfterDirection で確かめた）。

    VS Code の WebView の中の Ctrl+V は、WebView が止めて VS Code へ送り、VS Code が WebView の
    中で document.execCommand("paste") を呼ぶ。組んで書く面（contenteditable）ではこれで
    貼り付けの知らせが立つが、**EditContext の欄では、戻り値は成功なのに知らせが立たない**
    （横書きから縦書きへ切り替えて欄に入ったとき。窓の焦点を外して戻すと、VS Code は別の道で
    貼るので入る。欄の焦点を付け直しても直らなかった）。

    そこで execCommand("paste") の呼び出しを受け、**欄に焦点があって知らせが立たなかったときだけ**、
    右クリックの「貼り付け」と同じく拡張機能にクリップボードを読んでもらって欄へ入れる。
    知らせが立ったとき（ふだんの道で入ったとき）は頼まないので、二重には入らない。
    知らせは execCommand の中で同期して立つので、呼び終えた時点で見分けられる
  */
  let rlPasteSeen = false;
  /** 頼んだときの選びと本文（rlPasteWhenSettled）。頼んでいなければ null */
  let rlPasteWanted = null;
  if (rline && typeof document.execCommand === "function") {
    const nativeExecCommand = document.execCommand.bind(document);
    document.execCommand = function (command, showUi, value) {
      /*
        **Ctrl+C・Ctrl+X・Ctrl+A も、VS Code は同じ道で送ってくる。** この欄の選択はブラウザの選択では
        ないので、知らせが立たないことがある。立たなければ、ここで写す・消す・選ぶ
      */
      if (rlOn && rlSession && document.activeElement === rline && !rlSession.isComposing()) {
        if (command === "selectAll") return rlSession.key("selectAll");
        if ((command === "copy" || command === "cut") && rlPicked() !== "") {
          rlCopySeen = false;
          const done = nativeExecCommand(command, showUi, value);
          if (rlCopySeen) return done;
          // 切り取りは、写せなかったら消さない道（menuCut）に任せる
          if (command === "copy") menuCopy();
          else menuCut();
          return true;
        }
      }
      if (command !== "paste" || !rlOn || !rlSession || document.activeElement !== rline) {
        return nativeExecCommand(command, showUi, value);
      }
      rlPasteSeen = false;
      const result = nativeExecCommand(command, showUi, value);
      if (!rlPasteSeen && !rlSession.isComposing() && !refuseWhileReviewLocked()) {
        rlPasteWanted = { at: rlRangeOf(rlSession.state()), before: rlSession.state().text };
        vscode.postMessage({ type: "clipboardRead" });
      }
      return result;
    };
  }

  /** 上で頼んだクリップボードの字を欄へ入れる。頼んでいなければ false（右クリックの貼り付けの分） */
  function rlTakeClipboardPaste(message) {
    if (rlPasteWanted === null) return false;
    const wanted = rlPasteWanted;
    rlPasteWanted = null;
    if (!rlOn || !rlSession || refuseWhileReviewLocked()) return true;
    const text = message && typeof message.text === "string" ? message.text : "";
    if (!text) {
      note.textContent = "クリップボードに貼れる字がありません";
      return true;
    }
    // 頼んでから届くまでの間に変換を始めていたら、確定してから入れる
    rlPasteWhenSettled(text.replace(/\\r\\n?/g, "\\n"), wanted);
    return true;
  }

  // 縦書きのホイール（設計書6.25.4）。打つ面・組んで書く面と同じ受け口を付ける
  attachVerticalWheel(rline);
  rline.addEventListener("focus", rlAdoptWrite);
  rline.addEventListener("blur", function () {
    if (rlSession) rlSession.dropMemo();
  });
  rline.addEventListener("scroll", rlReportBounds);
  window.addEventListener("resize", rlReportBounds);
  /* rline:end */
  // 変換を始めたときのカーソルのうしろの字数を控える（view-anchor の viewNoteCompositionStart）
  rlCompositionWatchers.compositionstart.push(viewNoteCompositionStart);
  // 窓の大きさが変わる前に見ていた所を控える（viewKeepThroughResize。ほかの2面と同じ）
  rline.addEventListener("scroll", viewScheduleSettle);
  // 上の［保存］の字（変換中は「保存」）。この欄の合図は EditContext に届くので、ここで渡す
  rlCompositionWatchers.compositionstart.push(function () { saveStateLater(0); });
  rlCompositionWatchers.compositionend.push(function () { saveStateLater(0); });

  /* countsPanel:start */
  /*
    ── 字数の内訳の開け閉め（設計書6.124.4） ──
    もう一度押す・Esc・外を押すと閉じる。**焦点・選択・スクロールには触らない**——
    書いている途中に字数を見て、そのまま続きを打てるようにする。だから押したときの
    既定の動き（焦点をボタンへ移す）を止める。
  */
  const countsButton = document.getElementById("countsButton");
  const countsPanel = document.getElementById("countsPanel");
  let countsOpen = false;
  function countsShow(open) {
    countsOpen = open;
    if (open) countsPanel.classList.add("open");
    else countsPanel.classList.remove("open");
    countsButton.setAttribute("aria-expanded", open ? "true" : "false");
  }
  for (const element of [countsButton, countsPanel]) {
    element.addEventListener("mousedown", function (event) {
      event.preventDefault();
    });
  }
  countsButton.addEventListener("click", function () {
    countsShow(!countsOpen);
  });
  document.addEventListener("pointerdown", function (event) {
    if (!countsOpen) return;
    // ボタンの上では閉じない（続く click が閉じる。ここで閉じると、click がまた開く）
    if (countsButton.contains(event.target) || countsPanel.contains(event.target)) return;
    countsShow(false);
  }, true);
  /*
    **Esc は、ほかに使う相手がいればそちらに任せる。** 探す欄は自分で受けて止める
    （ここまで届かない）。変換中の Esc は変換の取り消しなので、内訳は閉じない。
    既定の動きも止めない
  */
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape" || !countsOpen) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (composing || (rlOn && rlSession.isComposing())) return;
    countsShow(false);
  });
  /* countsPanel:end */

  /* notices:start */
  /*
    ── 本文の下の知らせ（設計書6.124.2・6.124.4） ──
    **一言（#note）の出し入れは、ここ1か所で決める。** 言う側（何十か所もある）は
    字を入れるだけでよい。字が入ったら出し、10秒たつか押したら消す。空なら出ない（CSS）。
  */
  /** 一言を出しておく長さ */
  const NOTE_SHOW_MS = 10000;
  let noteTimer = null;
  function noteWritten() {
    if (noteTimer !== null) clearTimeout(noteTimer);
    noteTimer = null;
    if (note.textContent === "") return;
    noteTimer = setTimeout(noteDismiss, NOTE_SHOW_MS);
  }
  function noteDismiss() {
    if (noteTimer !== null) clearTimeout(noteTimer);
    noteTimer = null;
    note.textContent = "";
  }
  new MutationObserver(noteWritten).observe(note, { childList: true, characterData: true, subtree: true });
  // 押して消すときも、打っている面の焦点は動かさない
  note.addEventListener("mousedown", function (event) {
    event.preventDefault();
  });
  note.addEventListener("click", noteDismiss);

  /*
    **赤字の2つ（#unsent・#saveFail）は場所を取る。** 重ねたままだと縦書きの行の終わりが
    隠れる。取る高さは、赤字の入れ物（#alerts）の高さが変わったときに合わせる
    （文が2段目に変わって折り返したときも含む）。
    **変換中は合わせない**——本文の面の大きさが変わると、変換中の行が組み直される。
    それまでは本文の下の端に重なって見えていて、変換が終わったところで場所を取る。
  */
  const noticesBox = document.getElementById("notices");
  const alertsBox = document.getElementById("alerts");
  /** いま取っている高さ */
  let noticesHeight = 0;
  let noticesTimer = null;
  /** 変換が終わったかを見直す間隔。終わりの合図は落ちることがあるので、合図では待たない */
  const NOTICES_RETRY_MS = 100;

  function noticesFit() {
    const want = Math.ceil(alertsBox.getBoundingClientRect().height);
    if (want === noticesHeight) return;
    if (composing || settling || (rlOn && rlSession.isComposing())) {
      if (noticesTimer !== null) return;
      noticesTimer = setTimeout(function () {
        noticesTimer = null;
        noticesFit();
      }, NOTICES_RETRY_MS);
      return;
    }
    const keepPlace = noticesHoldPlace();
    noticesHeight = want;
    noticesBox.style.height = want + "px";
    // 面の高さが変わったので、重ねた色の枠を測り直す
    scheduleAlignMarks();
    keepPlace();
  }

  /**
   * 面の高さを変える前に、見ていた場所を控える。返す関数を、変えたあとに呼ぶ。
   * **カーソルが見えていれば、変えたあとも見える所に保つ。** 見えていなければ
   * （読み返しているとき）、読んでいた所に保つ。動かすのはスクロールだけ
   */
  function noticesHoldPlace() {
    if (!rlOn) {
      const anchor = viewResizeAnchor();
      return function () { viewKeepThroughResize(anchor); };
    }
    // 右傍線の入力欄は、描いたカーソルの箱を直接測れる（大きさの変化では控えない面なので別に扱う）
    const caret = rline.querySelector(".rl-caret");
    const off = caret
      ? rlRevealDelta(caret.getBoundingClientRect(), rline.getBoundingClientRect(), 0)
      : null;
    const seen = off !== null && off.x === 0 && off.y === 0;
    const anchor = seen ? null : viewHold();
    function back() {
      if (!rlOn) return;
      if (seen) rlRevealCaret();
      else if (anchor) viewScrollTo(anchor);
    }
    return function () {
      back();
      requestAnimationFrame(back);
    };
  }

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(noticesFit).observe(alertsBox);
  }
  /* notices:end */

  /* ══ 読み上げ（音読推敲。設計書6.42） ═══════════════════ */

  /**
   * 声は OS のもの（Web Speech API の speechSynthesis）を使う。
   * **AIもネットワークも使わない**ので、料金がかからず原稿も外へ出ない。
   *
   * ## 本文へ書くのは1か所だけ
   *
   * この仕掛けが原稿に触るのは「引っかかった」でシーンメモの行を1行
   * 挿すときだけである（拡張機能側の readingMark）。声へ渡す文字列は
   * 原文の**写し**で、本文には戻らない。
   *
   * ## 文へ割るのは拡張機能側
   *
   * core/readAloud.ts が作った計画（文の位置と、声へ渡す文字列）を受け取って
   * 読むだけにする。**画面に写しを置かない**——ルビの記法は原稿の種類で
   * 違うので、2か所に書けば片方だけが直る日が来る（記法の規則と同じ事情）。
   */

  const aloudToggle = document.getElementById("aloudToggle");
  const aloudPlay = document.getElementById("aloudPlay");
  const aloudStop = document.getElementById("aloudStop");
  const aloudRate = document.getElementById("aloudRate");
  const aloudVoice = document.getElementById("aloudVoice");
  const aloudMark = document.getElementById("aloudMark");
  const aloudNote = document.getElementById("aloudNote");

  /** 拡張機能が作った文の並び。まだ頼んでいなければ null */
  let aloudPlan = null;
  /** いま読んでいる文の添字。読んでいなければ -1 */
  let aloudAt = -1;
  /** その文の speech。本文が変わって計画を取り直したとき、同じ文を探す鍵 */
  let aloudSpeech = null;
  /** 読み上げ中（一時停止も含む） */
  let aloudOn = false;
  /** 一時停止中 */
  let aloudPaused = false;
  /**
   * **自分で止めた**という旗。
   *
   * speechSynthesis.cancel() は Chromium で onerror(interrupted) を起こす。
   * それを理由の欄に出すと「止めただけなのに壊れたように見える」ので、
   * 旗を立てて黙って捨てる。
   */
  let aloudSelfStop = false;
  /** いま読ませている声。**古い声の知らせを聞き分ける**ために持つ */
  let aloudUtterance = null;
  /** この端末に入っている日本語の声 */
  let aloudVoices = [];
  /** 覚えている声の名前（拡張機能から届くか、作者がその場で選ぶ） */
  let aloudVoiceName = null;
  /** 計画が届いたら、この位置の文から読み始める（読み始めの予約） */
  let aloudStartAt = null;
  /**
   * 最後に計画を頼んだときの本文。**本文が変わっていない update では取り直さない**
   * ために覚える（作者の実機、2026-11-08「校正パネルをクリックすると音声が
   * その文の最初に巻き戻ります」。ほかのパネルを押すと面の出入りで本文が
   * 送り直され、取り直した人物の声が今の文の頭から鳴り直していた）
   */
  let aloudPlannedText = null;
  /**
   * 読む範囲（題と本文。拡張機能が計画に添えて送る）。**null は全部を読む原稿**。
   * カーソルが範囲の外（頭の欄・前書き・後書き）なら、題から読み始める（設計書6.42）
   */
  let aloudReadable = null;
  /** 速さを作者が触ったか。触ったら、設定が届いても上書きしない */
  let aloudRateTouched = false;
  /**
   * 「引っかかった」を押したあと、次の計画が届くまで押せなくする。
   *
   * **連打すると、1つ上の行にもう1枚メモが刺さる。** 挿した行が本文へ入り、
   * 計画を取り直すまでの間、こちらが持っている行番号は1つ古いためである。
   */
  let aloudMarking = false;
  /** その場で起きたことの短い理由。無ければ空 */
  let aloudProblem = "";
  /**
   * 声の世代。**止めるたびに1つ進める。**
   *
   * 読み始めは60ミリ秒遅らせている（aloudSpeakSoon）ので、待っている間に
   * もう一度飛んだり終えたりすることがある。世代を見れば、**古い予約が
   * 目を覚ましたときに黙って引き返せる。**
   */
  let aloudGeneration = 0;
  /** 遅らせてある「読み始め」。止めるときに取り消す */
  let aloudTimer = null;

  /**
   * この環境で声を出せるか（ブラウザ版・音声合成の無い環境では出せない）。
   * 人物の声で読むときは、OSの声ではなく音を鳴らす仕組み（Web Audio）があるかを見る
   */
  function aloudUsable() {
    if (voiceMode) return voiceAudioUsable();
    return aloudOsUsable();
  }

  /** OSの声（speechSynthesis）があるか */
  function aloudOsUsable() {
    return (
      !!window.speechSynthesis &&
      typeof window.SpeechSynthesisUtterance === "function"
    );
  }

  /**
   * 日本語の声だけを拾う。
   *
   * **日本語以外の声で無理に読まない。** 英語の声へ日本語を渡すと、
   * 仮名を1字ずつ綴るか、まったく音にならない。読めない声で読むより、
   * 「日本語の声がありません」と言うほうがよい。
   *
   * **一覧は非同期に揃う**ので、voiceschanged でも呼び直す。
   */
  function aloudLoadVoices() {
    if (!aloudOsUsable()) {
      aloudPaintState();
      return;
    }
    let all = [];
    try {
      all = window.speechSynthesis.getVoices() || [];
    } catch (error) {
      all = [];
    }
    aloudVoices = [];
    for (const voice of all) {
      const lang =
        voice && typeof voice.lang === "string" ? voice.lang.toLowerCase() : "";
      if (lang.indexOf("ja") === 0) aloudVoices.push(voice);
    }
    aloudPaintVoices();
    aloudPaintState();
  }

  /** 声の一覧を並べ直す。覚えている声があれば、それを選んでおく */
  function aloudPaintVoices() {
    const wanted = aloudVoice.value || aloudVoiceName;
    aloudVoice.innerHTML = "";
    for (const voice of aloudVoices) {
      const option = document.createElement("option");
      option.value = voice.name;
      option.textContent = voice.name;
      aloudVoice.appendChild(option);
    }
    if (!wanted) return;
    for (const option of aloudVoice.options) {
      if (option.value !== wanted) continue;
      aloudVoice.value = wanted;
      return;
    }
  }

  /** いま選ばれている声。**一覧は日本語だけ**なので、外れの声は返らない */
  function aloudVoiceNow() {
    for (const voice of aloudVoices) {
      if (voice.name === aloudVoice.value) return voice;
    }
    return aloudVoices.length > 0 ? aloudVoices[0] : null;
  }

  /** いまの速さ（列で選んだもの。**設定へは書き戻さない**——その場限り） */
  function aloudRateNow() {
    const value = Number(aloudRate.value);
    return isFinite(value) && value > 0 ? value : 1;
  }

  /**
   * 設定の速さを、列の選択へ当てる。**いちばん近いものを選ぶ**
   * （設定には 1.2 のような、列に無い値も書ける）。
   *
   * 作者がこの場で選び直したあとは当てない——その場の選択が勝つ。
   */
  function aloudApplyRate(value) {
    if (aloudRateTouched) return;
    if (typeof value !== "number" || !isFinite(value)) return;
    let best = null;
    for (const option of aloudRate.options) {
      const at = Number(option.value);
      if (best === null || Math.abs(at - value) < Math.abs(best - value)) {
        best = at;
      }
    }
    if (best !== null) aloudRate.value = String(best);
  }

  /**
   * 押せるものと、押せない理由を出し直す。
   *
   * **使えないときは、消さずに押せなくして理由を書く**
   * （core/processAvailability.ts と同じ考え方）。消すと「あるはずのものが
   * 無い」に見え、なぜ使えないのかが分からない。
   */
  function aloudPaintState() {
    let reason = "";
    if (voiceMode) {
      // 人物の声：エンジンに届く環境か・音を鳴らせるか（声の一覧はエンジンの側）
      if (!voiceUsable) reason = voiceReason || "この環境では人物の声が使えません";
      else if (!voiceAudioUsable()) reason = "この環境では音を鳴らせません";
    } else if (!aloudUsable()) {
      reason = "この環境では読み上げが使えません";
    } else if (aloudVoices.length === 0) {
      // 画面は作者の OS を知っている（キーの札と同じ印）ので、合うほうの手順だけを出す。
      // 台本を切り出して動かす試験では印が無いので、無ければ Windows の手順にする
      reason =
        typeof NOVELAI_KEY_MAC !== "undefined" && NOVELAI_KEY_MAC
          ? "日本語の声が見つかりません。Mac では アップルメニュー → システム設定 → アクセシビリティ → " +
            "読み上げコンテンツ（macOS 27 では「リーダーと読み上げ」） → システムの声 で日本語の声を入れると使えます"
          : "日本語の声が見つかりません。Windows では 設定 → 時刻と言語 → 音声 → " +
            "音声を追加 で日本語を入れると使えます";
    }
    const ready = reason === "";
    aloudNote.textContent = reason || aloudProblem;
    aloudPlay.disabled = !ready;
    aloudStop.disabled = !ready || !aloudOn;
    // 印を打った直後は、計画が届くまで押せない（連打で二重に刺さる）
    aloudMark.disabled = !ready || !aloudOn || aloudMarking;
    aloudVoice.disabled = !ready;
    if (!aloudOn) aloudPlay.textContent = "▶ 読む";
    else if (aloudPaused) aloudPlay.textContent = "▶ 続ける";
    else aloudPlay.textContent = "❚❚ 止める";
    aloudPlay.classList.toggle("on", aloudOn && !aloudPaused);
  }

  /**
   * その文を読ませて、読み終えたら次の文へ進む。
   *
   * **1文ずつ声を作る。** 全文を1つの声に渡すと、どこを読んでいるのかを
   * 追えないし、途中で止めることもできない。
   */
  function aloudSpeak(index) {
    if (!aloudPlan || index < 0 || index >= aloudPlan.length) {
      aloudFinish();
      return;
    }
    // 人物の声は、拡張機能に作らせた音を続けて鳴らす（設計書6.42.3）
    if (voiceMode) {
      voiceSpeakFrom(index);
      return;
    }
    const sentence = aloudPlan[index];
    aloudAt = index;
    aloudSpeech = sentence.speech;
    aloudOn = true;
    aloudPaused = false;
    aloudSelfStop = false;
    aloudShow(sentence);

    const utterance = new SpeechSynthesisUtterance(sentence.speech);
    utterance.lang = "ja-JP";
    utterance.rate = aloudRateNow();
    const voice = aloudVoiceNow();
    if (voice) utterance.voice = voice;
    utterance.onend = function () {
      // **古い声の知らせは捨てる。** cancel の直後に届くことがある
      if (utterance !== aloudUtterance) return;
      if (!aloudOn || aloudPaused) return;
      aloudSpeak(aloudAt + 1);
    };
    utterance.onerror = function (event) {
      if (utterance !== aloudUtterance) return;
      const kind = event && event.error ? String(event.error) : "";
      // 自分で止めたぶんは黙って終わる（cancel は必ずこれを起こす）
      if (aloudSelfStop || kind === "interrupted" || kind === "canceled") return;
      // **理由は終えたあとに置く。** aloudFinish は前の理由を消すので、
      // 先に書くと自分で消してしまう
      aloudFinish();
      aloudProblem = "読み上げが止まりました（" + kind + "）";
      aloudPaintState();
    };
    aloudUtterance = utterance;
    aloudPaintState();
    try {
      window.speechSynthesis.speak(utterance);
    } catch (error) {
      aloudFinish();
      aloudProblem = "読み上げを始められませんでした";
      aloudPaintState();
    }
  }

  /**
   * 声を止める。**speechSynthesis.cancel() を呼ぶのは、ここ1か所だけ。**
   *
   * 終える・別の文へ飛ぶ・一時停止の3つとも、この関数を通す。cancel() は
   * 呼ぶたびに onerror(interrupted) を起こすので、あちこちから呼ぶと
   * 「自分で止めたのか、壊れたのか」の見分けが付かなくなる。旗を立てる
   * ところと、遅らせてある読み始めを取り消すところも、ここへ集める。
   */
  function aloudCancel() {
    // **世代を進める。** 待っている読み始めがあれば、目を覚ましても引き返す
    aloudGeneration++;
    if (aloudTimer !== null) {
      clearTimeout(aloudTimer);
      aloudTimer = null;
    }
    // 先に主を降ろす。古い声の知らせ（interrupted）を新しい声と取り違えない
    aloudUtterance = null;
    aloudSelfStop = true;
    voiceStopAll();
    if (!aloudOsUsable()) return;
    try {
      window.speechSynthesis.cancel();
    } catch (error) {
      /* 止められない環境でも、画面の側は必ず初めの姿へ戻す */
    }
  }

  /**
   * 少し置いてから読み始める。
   *
   * **60ミリ秒待つ。** Chromium には、cancel() の直後に speak() を呼ぶと
   * **新しい声が出ない**という癖がある（止めている最中の待ち行列へ積むと、
   * そのまま捨てられる）。押しても無音になるより、人の耳には分からない
   * ぐらいの間を置くほうがよい。
   *
   * 待っている間にもう一度飛んだ・止めたときのために、世代を見る
   * （aloudCancel が進めるので、古い予約は何もせずに終わる）。
   */
  function aloudSpeakSoon(index) {
    const generation = aloudGeneration;
    aloudTimer = setTimeout(function () {
      aloudTimer = null;
      if (generation !== aloudGeneration) return;
      aloudSpeak(index);
    }, 60);
  }

  /** 別の文へ飛ぶ（読み始めと「ここから」） */
  function aloudJump(index) {
    if (!aloudUsable()) return;
    if (!aloudPlan || index < 0 || index >= aloudPlan.length) {
      aloudFinish();
      return;
    }
    aloudCancel();
    // 声が出るまでの間、押した手応えだけは先に画面へ出しておく
    aloudOn = true;
    aloudPaused = false;
    aloudPaintState();
    aloudSpeakSoon(index);
  }

  /** 読み上げを終える。**列は初めの姿へ戻す** */
  function aloudFinish() {
    aloudCancel();
    aloudAt = -1;
    aloudSpeech = null;
    aloudOn = false;
    aloudPaused = false;
    aloudStartAt = null;
    aloudMarking = false;
    // **前に起きたことの理由も消す。** 終えたあとにも残っていると、
    // 次に読み始めたときに古い断りが出たままになる
    aloudProblem = "";
    aloudClearHighlight();
    aloudPaintState();
  }

  /**
   * 一時停止。**その文を覚えたまま、声だけを止める。**
   *
   * speechSynthesis の pause()／resume() は使わない。Windows の Chromium は
   * 端末に入っている声（SAPI）で pause() が効かないことがあり、**押しても
   * 声が止まらない。** cancel() なら必ず止まる。1つの文は短いので、
   * 続けるときに頭から読み直しても聞き直しにはならない。
   */
  function aloudPause() {
    if (!aloudOn || aloudPaused) return;
    aloudCancel();
    aloudPaused = true;
    aloudPaintState();
  }

  /** 続ける。**止めた文の頭から**読み直す */
  function aloudResume() {
    if (!aloudOn || !aloudPaused) return;
    if (aloudAt < 0) {
      aloudFinish();
      return;
    }
    aloudPaused = false;
    aloudPaintState();
    aloudSpeakSoon(aloudAt);
  }

  /**
   * 読んでいる文を光らせて、画面の中へ入れる。
   *
   * - 組んで書く面 … CSS Custom Highlight API（DOMを変えない。設計書6.34.3）
   * - 打つ面 … textarea の選択。**選択は見えるうえ、自分で転がってくれる**
   */
  function aloudShow(sentence) {
    if (composeOn) {
      aloudComposeHighlight(sentence);
      composeNudgeIntoView(sentence.start);
      return;
    }
    if (rlOn) {
      rlShowMark("rl-reading", sentence.start, sentence.end);
      rlScrollToRange(sentence.start, sentence.end);
      return;
    }
    aloudPaintWriteMark(sentence);
  }

  /**
   * 打つ面で、読んでいる文の背景を塗る（レビュー指摘、2026-08-29）。
   *
   * **選択にもカーソルにも触らない。** textarea の選択は「次に打った字が
   * 置き換える範囲」なので、選んだまま空白を打つと**一文が空白1字に
   * 置き換わる**（原稿が壊れる）。焦点も動かさない——動かすと
   * selectionchange が飛び、カーソルの記憶（lastCaret）が読み上げ位置へ
   * ずれて、あとの「ここにメモを追加」が作者の居た場所に刺さらない。
   *
   * 塗るのは、用語の重ね敷きと同じ手（同じ本文を同じ字送りで置き、
   * その範囲だけ背景を付ける）である。**節点は3つだけ**——前・文・後ろ。
   * 後ろも入れるのは、層の高さを打つ面と揃えるためで、短いと転がしたときに
   * 位置が合わなくなる。
   */
  function aloudPaintWriteMark(sentence) {
    const text = write.value;
    const start = Math.max(0, Math.min(sentence.start, text.length));
    const end = Math.max(start, Math.min(sentence.end, text.length));
    while (aloudMarks.firstChild) {
      aloudMarks.removeChild(aloudMarks.firstChild);
    }
    aloudMarks.appendChild(document.createTextNode(text.slice(0, start)));
    const span = document.createElement("span");
    span.className = "mark-reading";
    span.textContent = text.slice(start, end);
    aloudMarks.appendChild(span);
    aloudMarks.appendChild(document.createTextNode(text.slice(end)));
    // 塗る前に枠と位置を合わせておかないと、下の採寸が別の場所を測る
    alignMarksBox();
    syncMarksScroll();
    aloudNudgeWriteIntoView(span);
  }

  /**
   * 読んでいる文が画面の外なら、打つ面をそこまで転がす。
   *
   * **focus() も setSelectionRange() も使わない**（上の理由）。
   * 塗った span の位置を測って、はみ出したぶんだけ動かす——組んで書く面の
   * composeNudgeIntoView と同じ考え方で、縦書き（左右に流れる）と
   * 横書き（上下に流れる）で式を分けずに済む（offRect）。
   */
  function aloudNudgeWriteIntoView(span) {
    try {
      const rect = span.getBoundingClientRect();
      // 空の文（幅も高さも0）では測れない。動かさずに諦める
      if (!rect || (rect.width === 0 && rect.height === 0)) return;
      const off = offRect(write, rect);
      if (off.left !== 0) write.scrollLeft += off.left;
      if (off.top !== 0) write.scrollTop += off.top;
      // 打つ面を動かしたので、重ね敷きの見えている場所も合わせ直す
      syncMarksScroll();
    } catch (error) {
      /* 測れなければ動かさない（読み上げは続く） */
    }
  }

  /** 打つ面の塗りを消す（読み終えたとき・面を変えたとき） */
  function aloudClearWriteMark() {
    rlClearMark("rl-reading");
    while (aloudMarks.firstChild) {
      aloudMarks.removeChild(aloudMarks.firstChild);
    }
  }

  function aloudComposeHighlight(sentence) {
    if (!composeHighlightsUsable()) return;
    try {
      const atoms = composeCurrentAtoms();
      const head = composeOffsetToPoint(atoms, sentence.start);
      const tail = composeOffsetToPoint(atoms, sentence.end);
      if (!head || !tail) return;
      const range = document.createRange();
      range.setStart(head.node, head.offset);
      range.setEnd(tail.node, tail.offset);
      CSS.highlights.set("novelai-reading", new Highlight(range));
    } catch (error) {
      // **色が出ないだけで、声は続く。** ここで止めない
      aloudClearHighlight();
    }
  }

  /** 光らせているものを、両方の面ぶん消す */
  function aloudClearHighlight() {
    aloudClearWriteMark();
    if (!composeHighlightsUsable()) return;
    try {
      CSS.highlights.delete("novelai-reading");
    } catch (error) {
      /* 消せなくても声は出る */
    }
  }

  /** いま画面が持っている本文（面によって出どころが違う） */
  function aloudTextNow() {
    return composeOn ? composeDomToNotation(compose) : write.value;
  }

  /**
   * 文の計画を頼む。
   *
   * **自分が持っている本文をそのまま送る。** 拡張機能の文書は120ミリ秒
   * 遅れて追いつく（scheduleSend）ので、向こうの本文で作られた計画は、
   * 打った直後の本文とずれる。
   */
  function aloudAskPlan(start) {
    const text = aloudTextNow();
    aloudPlannedText = text;
    vscode.postMessage({
      type: "readingPlan", text: text, voiced: voiceMode,
      engine: voiceEngineName,
      // 読み始めの頼みか（割り当てた声が引けなかった一言は、読み始めにだけ出す）
      start: start === true,
    });
  }

  /**
   * 「引っかかった」の印を拡張機能側が挿さなかった（同じ文の上にもうある・
   * 挿せなかった）。本文が変わらないので次の計画は届かない。ここで［⚑］を
   * 押せる形へ戻す（戻さないと、読み終えるまで押せないままになる）
   */
  function aloudTakeMarkSkipped() {
    aloudMarking = false;
    aloudPaintState();
  }

  /**
   * 届いた計画を受け取る。
   *
   * 読み上げ中に本文が変わって取り直したときは、**同じ文から続ける**。
   * 「引っかかった」でメモの行が1つ増えるのも、この道で吸収される
   * （メモの行は文にならないので、たいていは添字が動かない）。
   */
  function aloudTakePlan(message) {
    /*
      **頼んだときの本文と、いまの本文が違えば捨てる**（レビュー指摘、
      2026-08-29）。頼んでから返るまでの間に打たれると、届いた位置は
      1文字ずつずれている。**ずれた場所を光らせるくらいなら、光らせない。**
      打てば update が来るので、そこで頼み直される（aloudStartAt は残す）。
    */
    if (
      typeof message.textLength === "number" &&
      message.textLength !== aloudTextNow().length
    ) {
      return;
    }
    // 読み方を切り替える前に頼んだ計画は使わない（声の単位の切り方が違う）
    if (!!message.voiced !== voiceMode) return;
    // エンジンを替える前に頼んだ計画も使わない（声の番号は別のエンジンのもの）
    if (voiceMode && message.engine !== voiceEngineName) return;
    aloudPlan =Array.isArray(message.sentences) ? message.sentences : [];
    aloudReadable = Array.isArray(message.readable) ? message.readable : null;
    // 印を打ったぶんが本文へ入った。もう一度押してよい
    aloudMarking = false;
    voicePlanId = typeof message.planId === "number" ? message.planId : 0;
    if (voiceMode && typeof message.voiceProblem === "string") {
      // エンジンに繋がらない等。**止めて理由を出す**（OSの声の道は［声］で残る）
      aloudFinish();
      aloudProblem = message.voiceProblem;
      aloudPaintState();
      return;
    }

    if (aloudStartAt !== null) {
      const at = aloudStartAt;
      aloudStartAt = null;
      if (aloudPlan.length === 0) {
        aloudProblem = "読み上げるところがありません";
        aloudPaintState();
        return;
      }
      aloudProblem = "";
      aloudJump(aloudIndexAt(at));
      return;
    }

    if (!aloudOn) return;
    const same = aloudSameSentence();
    if (same < 0) {
      aloudFinish();
      return;
    }
    aloudAt = same;
    aloudSpeech = aloudPlan[same].speech;
    // 位置が動いているので、光らせ直す（声はそのまま続いている）
    aloudShow(aloudPlan[same]);
    /*
      **人物の声は、その文の頭から鳴らし直す。** 先に予約した音は古い計画の
      番号で並んでいて、新しい計画とは数え方がずれうる。作った音は控えに
      あるので、鳴らし直しはすぐ始まる
    */
    if (voiceMode && !aloudPaused) aloudJump(same);
  }

  /**
   * 取り直した計画の中で、いま読んでいる文はどれか。
   *
   * **前の添字から外向きに探す**（i、i-1、i+1、i-2、i+2 …。レビュー指摘、
   * 2026-08-29）。以前は「前の添字以降で最初」だったので、**前の文を
   * 消したとき**——添字が1つ手前へずれる——に、同じ言い回しの後ろの文へ
   * 当たって、あいだを飛ばして読み進めることがあった。
   * 本文の直しは読んでいるところの近くで起きるので、近い順に探す。
   */
  function aloudSameSentence() {
    if (aloudPlan.length === 0) return -1;
    const from = aloudAt < 0 ? 0 : Math.min(aloudAt, aloudPlan.length - 1);
    if (aloudSpeech === null) return from;
    for (let step = 0; step < aloudPlan.length; step++) {
      const back = from - step;
      if (back >= 0 && aloudPlan[back].speech === aloudSpeech) return back;
      const forward = from + step;
      if (
        forward < aloudPlan.length &&
        aloudPlan[forward].speech === aloudSpeech
      ) {
        return forward;
      }
    }
    // 見つからなければ同じ添字のまま（末尾を越えていたら最後の文）
    return from;
  }

  /**
   * その位置を含む文の添字。無ければ次の文（末尾なら最後）。
   *
   * **文の分け方は写さない**（core/readAloud.ts の findSentenceAt が持つ）。
   * ここにあるのは、届いた並びを引くだけの探索である。
   */
  function aloudIndexAt(offset) {
    if (!aloudPlan || aloudPlan.length === 0) return -1;
    if (typeof offset !== "number") return 0;
    /*
      **飛ばす欄の中なら、題（無ければ本文の頭）から**（2026-11-08 作者の答え）。
      計画には題と本文の文しか無いので、後書きの中のカーソルは、このままだと
      最後の文に当たる。範囲の終わりちょうど（行の末尾）は範囲の内に数える
    */
    if (
      Array.isArray(aloudReadable) &&
      !aloudReadable.some(function (range) {
        return offset >= range.start && offset <= range.end;
      })
    ) {
      return 0;
    }
    for (let i = 0; i < aloudPlan.length; i++) {
      if (offset < aloudPlan[i].end) return i;
    }
    return aloudPlan.length - 1;
  }

  /** いまカーソルのある位置（本文の位置。読めなければ先頭） */
  function aloudCaretOffset() {
    if (composeOn) {
      const at = composeSelectionNow();
      return at ? at.start : 0;
    }
    const at = write.selectionStart;
    return typeof at === "number" ? at : 0;
  }

  /**
   * 読み始める。**カーソルのある文から。**
   *
   * 計画は毎回作り直す（打ったあとの本文で読ませたい）。届いてから声を
   * 出すので、ここでは頼んで予約するだけである。
   */
  function aloudStart() {
    if (voiceMode) {
      if (!voiceUsable || !voiceAudioUsable()) return;
    } else if (!aloudUsable() || aloudVoices.length === 0) {
      return;
    }
    aloudProblem = "";
    aloudStartAt = aloudCaretOffset();
    aloudAskPlan(true);
  }

  /**
   * 読み上げの列を出す（道具箱のボタンと、詳細メニューの showReading）。
   *
   * **自動では読み始めない。** 声の一覧は非同期に揃うので、開いた瞬間に
   * 読ませようとすると、声がまだ無い状態で始めることになる。
   * 押すのは作者である。
   */
  function aloudOpenRow() {
    // 詳細メニューの「原稿を読み上げる」から来たときも、畳む［読み上げ］が見えるよう
    // 出力の段を開く（上の列の段の出し入れ。trays）
    if (trayOpen !== "output") trayShow("output");
    document.body.classList.add("aloud");
    aloudToggle.classList.add("on");
    aloudLoadVoices();
    // 辞書の様子（件数・本文に見当たらない数）を出す
    aloudDictAsk("status");
    if (voiceMode) voiceCastAsk("status");
    // **列のぶんだけ本文の面が縮む。** 折り返し幅が変わるので、重ね敷きの
    // 枠を測り直す（測り直さないと、用語の色が1行ずつずれる）
    scheduleAlignMarks();
  }

  /**
   * 読み上げの列を畳む（道具箱のボタンと、出力の段を離れたとき）。
   */
  function aloudCloseRow() {
    document.body.classList.remove("aloud");
    aloudToggle.classList.remove("on");
    // 畳むときは必ず止める（見えない列が声を出し続けると、止め方が無い）
    aloudFinish();
    // 畳んだぶん本文の面が広がる。開くときと同じ理由で測り直す
    scheduleAlignMarks();
  }

  aloudToggle.addEventListener("click", function () {
    if (!document.body.classList.contains("aloud")) {
      aloudOpenRow();
      return;
    }
    aloudCloseRow();
  });

  aloudPlay.addEventListener("click", function () {
    if (!aloudOn) {
      aloudStart();
      return;
    }
    if (aloudPaused) {
      aloudResume();
      return;
    }
    aloudPause();
  });

  aloudStop.addEventListener("click", function () {
    aloudFinish();
  });

  aloudMark.addEventListener("click", function () {
    if (!aloudOn || !aloudPlan || aloudMarking) return;
    if (aloudAt < 0 || aloudAt >= aloudPlan.length) return;
    /*
      **行を伝えるだけ。** 本文へ書くのは拡張機能側（readingMark）で、
      読み上げが原稿に触るのはここ1か所だけである。
    */
    vscode.postMessage({ type: "readingMark", line: aloudPlan[aloudAt].line });
    // **次の計画が届くまで押せなくする。** 押した行はもう1つ下へずれており、
    // 続けて押すと1つ上の行にもう1枚刺さる
    aloudMarking = true;
    // 引っかかったから印を打つので、そのまま読み進めても頭に入らない
    aloudPause();
  });

  /*
    **読みの辞書**（設計書6.42.1）。AIに作らせるのも、一覧で直すのも
    拡張機能側で、ここは頼むだけである。辞書は計画を頼むたびに向こうで
    読み直されるので、作った・直したあとの［▶ 読む］からそのまま効く。
    **本文は画面が持っているものを送る**（句はこの本文から探す）。
  */
  const aloudDictRun = document.getElementById("aloudDictRun");
  const aloudDictOpen = document.getElementById("aloudDictOpen");
  const aloudDict = document.getElementById("aloudDict");

  function aloudDictAsk(action) {
    vscode.postMessage({
      type: "readingDictionary",
      action: action,
      text: aloudTextNow(),
    });
  }

  /** 様子が届いた（操作が終わった）。ボタンを押せる形へ戻す */
  function aloudDictTakeStatus(message) {
    aloudDictRun.disabled = false;
    aloudDictOpen.disabled = false;
    aloudDict.textContent = typeof message.note === "string" ? message.note : "";
  }

  aloudDictRun.addEventListener("click", function () {
    // **終わるまで押せなくする。** 続けて押すと、同じ話を2回送る
    aloudDictRun.disabled = true;
    aloudDictOpen.disabled = true;
    aloudDict.textContent = "読みを確認しています…";
    aloudDictAsk("run");
  });

  aloudDictOpen.addEventListener("click", function () {
    aloudDictRun.disabled = true;
    aloudDictOpen.disabled = true;
    aloudDictAsk("open");
  });

  /* ── 人物の声で朗読する（AivisSpeech／VOICEVOX。設計書6.42.3） ── */

  /**
   * 音は拡張機能が作る（この画面から 127.0.0.1 のエンジンは CORS で叩けない）。
   * ここは番号で音を頼み、届いた WAV を Web Audio で**続けて鳴らす**だけである。
   *
   * ## 途切れずに鳴らす
   *
   * 1文ずつ「鳴り終わったら次を頼む」と、作るあいだ黙る。そこで、いま鳴らす文の
   * 後ろも先に頼んでおき（拡張機能の側でも先読みする）、届いた音を
   * AudioContext の時計で**前の音が終わる時刻に予約**する。文と文の間は
   * 計画に添えてある gapMs（語り↔台詞は少し長め）。
   *
   * ## 止め方はこれまでと同じ
   *
   * 止める・飛ぶ・一時停止は aloudCancel を通る（そこから voiceStopAll）。
   * 続けるのは今の文の頭から。光らせ方も OS の声と同じ aloudShow を使う。
   */
  const aloudEngine = document.getElementById("aloudEngine");
  const aloudVoiceAssign = document.getElementById("aloudVoiceAssign");
  const aloudCastRun = document.getElementById("aloudCastRun");
  const aloudCastOpen = document.getElementById("aloudCastOpen");
  const aloudVoiceExport = document.getElementById("aloudVoiceExport");
  const aloudCast = document.getElementById("aloudCast");
  /** 先に頼んでおく文の数（いま鳴らす文を含む） */
  const VOICE_AHEAD = 3;

  /** 人物の声で読む */
  let voiceMode = false;
  /**
   * 人物の声のエンジン（"aivisspeech"・"voicevox"。0.146.0）。OSの声のときは最後に選んだ側を
   * 残す（拡張機能へ送る頼みは voiceMode が真のときだけ使う）
   */
  let voiceEngineName = "aivisspeech";
  /** ［声］の欄の値がエンジンの名前か */
  function voiceIsEngine(value) {
    return value === "aivisspeech" || value === "voicevox";
  }
  /** この環境で人物の声が使えるか（拡張機能が決めて送る） */
  let voiceUsable = false;
  let voiceReason = "";
  /** 覚えている選択を受け取ったか（受けるのは最初の1回だけ） */
  let voiceModeTaken = false;
  /** 届いた計画の番号（音を頼むときに添える） */
  let voicePlanId = 0;
  /** 音を鳴らす入れ物。最初に鳴らすときに作る */
  let voiceCtx = null;
  /** 鳴らす世代。**止めるたびに進める**（古い音の答えを捨てる目印） */
  let voiceGen = 0;
  /** 予約した音 */
  let voiceSources = [];
  /** 届いて、まだ予約していない音（文の添字 → AudioBuffer） */
  let voiceBuffers = new Map();
  /** 頼んだ文の添字 */
  let voiceRequested = new Set();
  /** 次に予約する文の添字 */
  let voiceNext = -1;
  /** 最後に予約した音が終わる時刻（AudioContext の時計。0 なら未予約） */
  let voiceEndAt = 0;
  /** 光らせる合図（音の始まりに合わせる） */
  let voiceTimers = [];

  function voiceAudioUsable() {
    return typeof window.AudioContext === "function";
  }

  /** 使えるかを受け取る。使えなければ選択肢を押せなくして理由を出す */
  function voiceTakeUsable(state, remembered) {
    voiceUsable = state.ok === true;
    voiceReason = typeof state.reason === "string" ? state.reason : "";
    // エンジンの選択肢は2つとも押せなくする（どちらも手元のエンジンに届かない理由は同じ）
    const options = aloudEngine.querySelectorAll('option[value="aivisspeech"], option[value="voicevox"]');
    for (const option of options) option.disabled = !voiceUsable;
    aloudEngine.title = voiceUsable
      ? "OSの声で読むか、手元の音声合成のエンジン（AivisSpeech か VOICEVOX）で人物ごとに声を変えて読むかを選びます"
      : voiceReason;
    if (!voiceModeTaken) {
      voiceModeTaken = true;
      // 覚えている選択は "os"・"aivisspeech"・"voicevox"（前の版の「人物の声」は拡張機能が読み替えて送る）
      if (voiceIsEngine(remembered) && voiceUsable) voiceSetMode(remembered, false);
    }
    if (!voiceUsable && voiceMode) voiceSetMode("os", false);
    aloudPaintState();
  }

  /**
   * 読み方を切り替える（"os"・"aivisspeech"・"voicevox"）。**読んでいる途中なら止める**
   * （切り方も声も変わる。エンジンを替えると声の番号も変わる）
   */
  function voiceSetMode(choice, remember) {
    let on = voiceIsEngine(choice);
    if (on && !voiceUsable) on = false;
    if (aloudOn || aloudStartAt !== null) aloudFinish();
    voiceMode = on;
    if (on) voiceEngineName = choice;
    aloudPlan = null;
    aloudEngine.value = on ? voiceEngineName : "os";
    document.body.classList.toggle("aloudengine", on);
    if (remember) vscode.postMessage({ type: "readingEngine", engine: on ? voiceEngineName : "os" });
    if (on && document.body.classList.contains("aloud")) voiceCastAsk("status");
    aloudPaintState();
    // 列のボタンが変わって折り返し幅が変わる（重ね敷きの枠を測り直す）
    scheduleAlignMarks();
  }

  /**
   * エンジンに届かなかった窓で［OSの声で読む］が押された。OSの声へ切り替えて、
   * いまの場所から読み始める。**覚えている選択は変えない**（エンジンを起こせば次は人物の声で読める）
   */
  function voiceUseOsVoice() {
    voiceSetMode("os", false);
    aloudStart();
  }

  /**
   * 選んだエンジンに届かず、もう片方のエンジンが動いていた窓で［〇〇で読む］が押された（0.146.0）。
   * **［声］の選択をそちらへ切り替えて覚え**、いまの場所から読み始める
   */
  function voiceUseOtherEngine(engine) {
    if (!voiceIsEngine(engine)) return;
    voiceSetMode(engine, true);
    aloudStart();
  }

  aloudEngine.addEventListener("change", function () {
    voiceSetMode(aloudEngine.value, true);
  });

  /** 予約した音を全部止める。**aloudCancel からだけ呼ぶ**（止め方を1つに集める） */
  function voiceStopAll() {
    voiceGen++;
    for (const timer of voiceTimers) clearTimeout(timer);
    voiceTimers = [];
    for (const source of voiceSources) {
      try {
        source.onended = null;
        source.stop();
      } catch (error) {
        /* 鳴り終わっていれば止めるものが無い */
      }
    }
    voiceSources = [];
    voiceBuffers = new Map();
    voiceRequested = new Set();
    voiceNext = -1;
    voiceEndAt = 0;
  }

  /** その文から鳴らし始める（aloudSpeak から。止めたあと＝世代は進んでいる） */
  function voiceSpeakFrom(index) {
    const sentence = aloudPlan[index];
    aloudAt = index;
    aloudSpeech = sentence.speech;
    aloudOn = true;
    aloudPaused = false;
    aloudShow(sentence);
    try {
      if (!voiceCtx) voiceCtx = new AudioContext();
      // 押した手応えの中で起こす（自動再生の決まりで止まっていることがある）
      if (voiceCtx.state === "suspended") voiceCtx.resume();
    } catch (error) {
      aloudFinish();
      aloudProblem = "音を鳴らす準備ができませんでした";
      aloudPaintState();
      return;
    }
    voiceNext = index;
    voiceEndAt = 0;
    for (let i = index; i < index + VOICE_AHEAD; i++) voiceRequest(i);
    aloudPaintState();
  }

  function voiceRequest(index) {
    if (!aloudPlan || index < 0 || index >= aloudPlan.length) return;
    if (voiceRequested.has(index)) return;
    voiceRequested.add(index);
    vscode.postMessage({
      type: "voiceAudio",
      planId: voicePlanId,
      index: index,
      rate: aloudRateNow(),
      gen: voiceGen,
    });
  }

  /** base64 の WAV を、decodeAudioData に渡せる形へ */
  function voiceBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }

  /** 音が届いた。**古い世代・古い計画の音は捨てる** */
  function voiceTakeAudio(message) {
    if (message.gen !== voiceGen || message.planId !== voicePlanId) return;
    if (!voiceMode || !aloudOn || aloudPaused || !voiceCtx) return;
    if (typeof message.problem === "string") {
      // 理由は終えたあとに置く（aloudFinish は前の理由を消す）
      aloudFinish();
      aloudProblem = message.problem;
      aloudPaintState();
      return;
    }
    if (typeof message.wav !== "string" || typeof message.index !== "number") return;
    const gen = voiceGen;
    const index = message.index;
    let data;
    try {
      data = voiceBytes(message.wav);
    } catch (error) {
      return;
    }
    voiceCtx.decodeAudioData(data).then(
      function (buffer) {
        if (gen !== voiceGen) return;
        voiceBuffers.set(index, buffer);
        voiceSchedule();
      },
      function () {
        if (gen !== voiceGen) return;
        aloudFinish();
        aloudProblem = "届いた音を鳴らせませんでした";
        aloudPaintState();
      }
    );
  }

  /**
   * 届いた音を、**前の音が終わる時刻**に予約する（順番どおりに、続けて）。
   * 光らせるのは音が鳴り始める時刻で、その文の後ろをもう1つ頼む。
   */
  function voiceSchedule() {
    const gen = voiceGen;
    while (voiceNext >= 0 && voiceBuffers.has(voiceNext)) {
      const index = voiceNext;
      const buffer = voiceBuffers.get(index);
      voiceBuffers.delete(index);
      const sentence = aloudPlan[index];
      const gap =
        voiceEndAt === 0 ? 0 : (typeof sentence.gapMs === "number" ? sentence.gapMs : 0) / 1000;
      const startAt = Math.max(voiceCtx.currentTime + 0.03, voiceEndAt + gap);
      const source = voiceCtx.createBufferSource();
      source.buffer = buffer;
      source.connect(voiceCtx.destination);
      source.start(startAt);
      voiceSources.push(source);
      voiceEndAt = startAt + buffer.duration;
      const last = index === aloudPlan.length - 1;
      source.onended = function () {
        voiceSources = voiceSources.filter(function (s) { return s !== source; });
        if (last && gen === voiceGen && aloudOn && !aloudPaused) aloudFinish();
      };
      const wait = Math.max(0, (startAt - voiceCtx.currentTime) * 1000);
      voiceTimers.push(
        setTimeout(function () {
          if (gen !== voiceGen || !aloudPlan || index >= aloudPlan.length) return;
          aloudAt = index;
          aloudSpeech = aloudPlan[index].speech;
          aloudShow(aloudPlan[index]);
          voiceRequest(index + VOICE_AHEAD);
        }, wait)
      );
      voiceNext = index + 1;
    }
  }

  function voiceCastAsk(action) {
    // 割り当てと書き出しは［声］で選んだエンジンで行う（拡張機能の側で形を確かめる）
    vscode.postMessage({ type: "voiceCast", action: action, text: aloudTextNow(), engine: voiceEngineName });
  }

  function voiceCastBusy(busy) {
    aloudVoiceAssign.disabled = busy;
    aloudCastRun.disabled = busy;
    aloudCastOpen.disabled = busy;
    aloudVoiceExport.disabled = busy;
    const tray = document.getElementById("exportVoice");
    if (tray) tray.disabled = busy;
  }

  /** 様子が届いた（操作が終わった）。ボタンを押せる形へ戻す */
  function voiceTakeCastStatus(message) {
    voiceCastBusy(false);
    aloudCast.textContent = typeof message.note === "string" ? message.note : "";
  }

  aloudVoiceAssign.addEventListener("click", function () {
    // 選び直した声は次の［▶ 読む］から。読んでいる途中の音は古い声のまま
    voiceCastBusy(true);
    voiceCastAsk("assign");
  });
  aloudCastRun.addEventListener("click", function () {
    // **終わるまで押せなくする。** 続けて押すと、同じ話を2回送る
    voiceCastBusy(true);
    aloudCast.textContent = "台詞の話者と感情を推定しています…";
    voiceCastAsk("run");
  });
  aloudCastOpen.addEventListener("click", function () {
    voiceCastBusy(true);
    voiceCastAsk("open");
  });
  aloudVoiceExport.addEventListener("click", function () {
    // **終わるまで押せなくする。** 続けて押すと、同じ話を2回書き出す（確認の窓は拡張機能の側）
    voiceCastBusy(true);
    voiceCastAsk("export");
  });
  /*
    ［出力］の［音声に書き出す］。上の読み上げの段のボタンと**同じ道**（同じ確認の窓・同じ書き出し）。
    読み上げの段が閉じていても押せる。人物の声を選んでいないときは、エンジンを添えずに送り、
    拡張機能の側が「［声］で選んでから」と答える
  */
  const exportVoiceTray = document.getElementById("exportVoice");
  if (exportVoiceTray) {
    exportVoiceTray.addEventListener("click", function () {
      voiceCastBusy(true);
      vscode.postMessage({
        type: "voiceCast",
        action: "export",
        text: aloudTextNow(),
        engine: voiceMode ? voiceEngineName : "",
      });
    });
  }

  aloudRate.addEventListener("change", function () {
    // その場限り。**設定へは書き戻さない**（速さは読み方で変わる）
    aloudRateTouched = true;
  });

  aloudVoice.addEventListener("change", function () {
    aloudVoiceName = aloudVoice.value;
    vscode.postMessage({ type: "readingVoice", name: aloudVoiceName });
  });

  /**
   * 読んでいる最中に本文を押したら、そこから読み直す（「ここから」）。
   *
   * **読んでいないときは何もしない。** 押しただけで声が出ると驚く。
   */
  function aloudJumpToClick() {
    if (!aloudOn || !aloudPlan) return;
    const index = aloudIndexAt(aloudCaretOffset());
    if (index < 0) return;
    aloudJump(index);
  }
  write.addEventListener("click", aloudJumpToClick);
  compose.addEventListener("click", aloudJumpToClick);
  rline.addEventListener("click", aloudJumpToClick);

  if (aloudUsable()) {
    /*
      **声の一覧は非同期に揃う。** 開いた直後の getVoices() は空で返ることが
      あり、そこだけを見て「日本語の声が無い」と決めると、入っているのに
      使えないことになる。
    */
    try {
      window.speechSynthesis.addEventListener("voiceschanged", aloudLoadVoices);
    } catch (error) {
      window.speechSynthesis.onvoiceschanged = aloudLoadVoices;
    }
  }
  aloudLoadVoices();

  /*
    **画面を離れたら止める。** タブを切り替えたあとも声だけが続くと、
    どこを読んでいるのか分からない幽霊になる（止める列も見えていない）。
  */
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) aloudFinish();
  });
  window.addEventListener("pagehide", function () {
    aloudFinish();
  });
${surfaceSource}${noteSource}
  paint();
  /*
    **覚えていた見た目を添えて名乗る**（設計書6.25.5）。開くときの向き・
    大きさ・面を決めるのは拡張機能側で、こちらは決まった結果
    （initialAppearance）を受け取って当てる。前の話から持って来た値・
    入口で決まった向き・設定の既定を突き合わせる規則を、画面に写さない。
  */
  vscode.postMessage({ type: "ready", saved: saved });
})();
</script>
</body>
</html>`;
}
