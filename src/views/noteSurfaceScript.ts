/**
 * note の面（入口「原稿（note）」。作者の決定 2026-12-06。設計書6.69）の画面の部品。
 * 原稿エディターの画面（`manuscriptEditorHtml.ts`）へ、**note の面の印があるときだけ**
 * 埋め込む。印が無ければ何も埋めない（ほかの入口の HTML は1バイトも変わらない。
 * `test/unit/views/noteSurfaceScript.test.ts` が見張る）。
 *
 * - 上の列：note と同じ書き方のボタン（押すと Markdown の記法を入れる）と［貼り付け後］
 * - ［貼り付け後］の面（#notepv）に、画像・目次・埋め込みカードの見た目を足す
 *   （組むのは `core/notePreview.ts`。ここは見た目の CSS だけ）
 * - 書く面は今の note風の組み方（中央620px・行間1.8・ゴシック）を常に当てる。
 *   ［縦書きにする］と［note風］の切り替えは使わない（note は横書きの読み物）
 *
 * ## 書く面は見たまま（作者の決定 2026-12-12。設計書6.69「書く面の見たまま編集」）
 *
 * 記号（`## `・`> `・`- `・`1. `・`**`・`~~`・`![説明](場所)`）は**字のまま DOM に残し**、
 * 隠すのは CSS。行は `p.line` 1つのまま、行の class と**素の span**（`contenteditable` も
 * `data-src` も持たない）で見た目を変える。直列化（`composeDomToNotation`）は変えない。
 * 決まり（行の種類・隠す字・キー）は `core/noteLines.ts`、組み立ては `NOTE_COMPOSE_SOURCE`
 * （`compose` の印の中）、打ったあとの組み直しとキーは `SURFACE_BODY`。
 *
 * 字の入る所は素の span だけ（設計書6.70.2）。目次は今までどおり［貼り付け後］の面にだけ出す。
 * 画像だけの行は、行の `::after` に背景画像で出す（節を足さない）。
 *
 * ## URL だけの行のカード（作者の決定 2026-12-15。設計書6.69「書く面のカード」）
 *
 * 字は URL のまま見せ、カードは行の `::before`（絵とサイトの名前）と `::after`（題名）で出す。
 * 節も行の中身も変えず、足すのは行の class・属性・CSSOM の変数だけ。**高さはいつも同じ**なので、
 * 題名や絵があとから届いても字は1px も動かない。どの行がカードかは画面が決め（`noteLineInfos` の
 * url）、カードに出す字と絵は拡張機能が送る（`noteCardFace`。［貼り付け後］と同じもの）。
 *
 * ## 書き換えは打った字と同じ道で送る
 *
 * ボタンを押すと、拡張機能に「どう入れるか」を訊き（`features/noteSurfaceHost.ts` →
 * `core/noteSurface.ts` の `applyNoteFormat`）、返ってきた本文を画面で組み直してから、
 * 打った字と同じ `composeSend`／`send` で送る。文書へは変わった所だけが当たり、
 * 保存は VS Code、Ctrl+Z 1回で戻る（脚本の面と同じ道）。答えを当てるのは、訊いたときと
 * 本文が同じで、変換中でなく、返事待ちの便が無いときだけ。
 *
 * ## 文字列の決まり
 *
 * 呼び側のテンプレートリテラルへ埋めるので、バッククォートも、ドル記号と波かっこの
 * 並びも置かない（`String.raw` で書いてあるので、`\n` はそのまま JavaScript の書き方）。
 */

import {
  NOTE_CARD_MARKS,
  NOTE_FORMAT_ACTIONS,
  type NoteCardKind,
  type NoteFormatAction,
} from "../core/noteSurface";
import { NOTE_HTML_SOURCE } from "../core/noteHtmlToMarkdown";
import { NOTE_LINES_SOURCE, NOTE_LIST_DEPTH_MAX } from "../core/noteLines";

/**
 * 段落の間の空行の高さ（ふつうの1行の何倍か。作者の決定 2026-12-26「段落の間だけ、広く空ける」）。
 * **広さを変えるのはここだけ。** 1 で今までと同じ高さ
 */
export const NOTE_PARAGRAPH_GAP = 1.5;
import { noteFormatKeyLabel, NOTE_KEYS_SOURCE } from "../core/noteKeys";
import {
  NOTE_COVER_BUTTON_HTML,
  NOTE_COVER_CSS,
  NOTE_COVER_PANEL_HTML,
  NOTE_COVER_SOURCE,
} from "./noteCoverScript";
import {
  NOTE_COVER_PICK_HTML,
  NOTE_IMAGE_BOX_HTML,
  NOTE_IMAGE_BUTTON_HTML,
  NOTE_IMAGE_CSS,
  NOTE_IMAGE_SOURCE,
} from "./noteImageScript";

/** ボタンの名前（名詞の形。note の編集画面の呼び方に寄せる） */
const ACTION_LABELS: Record<NoteFormatAction, string> = {
  heading2: "大見出し",
  heading3: "小見出し",
  bold: "太字",
  strike: "取り消し線",
  quote: "引用",
  bullet: "箇条書き",
  numbered: "番号つき",
  rule: "区切り線",
  link: "リンク",
  code: "コード",
  toc: "目次",
};

/** 区切りを入れる所（見出し｜字の飾り｜かたまり｜1行で意味を持つもの） */
const GROUP_ENDS = new Set<NoteFormatAction>(["heading3", "strike", "numbered", "code"]);

/** 書く面のカードの絵の所の色（［貼り付け後］の .note-card-thumb と同じ） */
const CARD_COLORS: Record<NoteCardKind, string> = {
  x: "#111111",
  youtube: "#c4302b",
  note: "#41c9b4",
  other: "#8a8f98",
};

/**
 * 書く面のカードの、絵が無いときの印。疑似要素は2つしか無く、字はサイトの名前と題名で使い切るので、
 * 印は小さな SVG の背景画像で出す（中身はここの定数だけ。CSP の img-src の data: の中）
 */
function cardMarkRule(kind: NoteCardKind): string {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 150 100"><text x="75" y="50" font-size="32"' +
    ` font-family="sans-serif" fill="#ffffff" text-anchor="middle" dominant-baseline="central">${NOTE_CARD_MARKS[kind]}</text></svg>`;
  return (
    `body.note-surface #compose p.nl-card[data-nl-card-kind="${kind}"] { --nl-card-mark: url("data:image/svg+xml,${encodeURIComponent(svg)}"); ` +
    `--nl-card-color: ${CARD_COLORS[kind]}; }`
  );
}

/** note の面の見た目。印が無いときは埋めない */
export const NOTE_SURFACE_CSS = [
  "",
  "/* ── note の面（入口「原稿（note）」。設計書6.69。定義は views/noteSurfaceScript.ts） ── */",
  "#noteBar {",
  "  display: flex;",
  "  align-items: center;",
  "  gap: 6px;",
  "  padding: 4px 8px;",
  "  border-bottom: 1px solid var(--vscode-panel-border);",
  "  flex: 0 0 auto;",
  "  flex-wrap: wrap;",
  "}",
  "#noteBar .sep { width: 1px; align-self: stretch; background: var(--vscode-panel-border); margin: 0 2px; }",
  // 向きと note風の切り替えは使わない（いつも横書きの note風）
  "body.note-surface #noteStyle { display: none; }",
  "#notepv .note-figure { margin: 1em 0 1.4em; }",
  "#notepv .note-img { display: block; max-width: 100%; height: auto; margin: 0 auto; border-radius: 4px; }",
  "#notepv .note-figure figcaption { text-align: center; font-size: 0.85em; color: #888888; margin-top: 0.4em; }",
  "#notepv .note-tip {",
  "  display: block;",
  "  width: fit-content;",
  "  font-size: 0.75em;",
  "  line-height: 1.6;",
  "  color: #2b7a3d;",
  "  background: #eef7ef;",
  "  border-radius: 4px;",
  "  padding: 0.15em 0.5em;",
  "  margin: 0.4em 0 1.2em;",
  "}",
  "#notepv .note-toc {",
  "  border: 1px solid #e3e3e3;",
  "  border-radius: 8px;",
  "  padding: 0.9em 1.2em 0.2em;",
  "  margin: 1em 0 1.6em;",
  "  background: #fcfcfc;",
  "}",
  "#notepv .note-toc-title { font-weight: 700; font-size: 0.95em; margin-bottom: 0.3em; }",
  "#notepv .note-toc-list { margin: 0; padding-left: 1.4em; }",
  "#notepv .note-toc-list li { font-size: 0.95em; color: #0a66c2; margin: 0; }",
  "#notepv .note-toc-h3 { list-style: none; margin-left: 1em; }",
  "#notepv .note-toc-empty { font-size: 0.9em; color: #888888; margin: 0; }",
  "#notepv .note-card {",
  "  display: flex;",
  "  border: 1px solid #dadada;",
  "  border-radius: 10px;",
  "  overflow: hidden;",
  "  margin: 1em 0 0.4em;",
  "}",
  "#notepv .note-card-thumb {",
  "  width: 150px;",
  "  min-height: 90px;",
  "  flex: none;",
  "  display: flex;",
  "  align-items: center;",
  "  justify-content: center;",
  "  font-size: 2em;",
  "  color: #ffffff;",
  "  background: #8a8f98;",
  "}",
  "#notepv .note-card-x .note-card-thumb { background: #111111; }",
  "#notepv .note-card-youtube .note-card-thumb { background: #c4302b; }",
  "#notepv .note-card-note .note-card-thumb { background: #41c9b4; }",
  "#notepv .note-card-img { width: 100%; height: 100%; object-fit: cover; }",
  "#notepv .note-card-meta { padding: 0.7em 1em; min-width: 0; }",
  "#notepv .note-card-site { font-size: 0.75em; color: #888888; }",
  "#notepv .note-card-title { font-weight: 700; font-size: 0.95em; }",
  "#notepv .note-card-url { font-size: 0.75em; color: #999999; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  /*
    書く面の見たまま（設計書6.69「書く面の見たまま編集」）。隠す記号は display: none（字は DOM に残り、直列化は
    そのまま拾う）。見出しの大きさ・太字・引用の線・箇条書きの「・」・番号は、行の class と
    疑似要素で出す（節を足さない）。名前は nl-（［貼り付け後］の note- と分ける）
  */
  "body.note-surface #compose .nmk { display: none; }",
  "body.note-surface #compose .nb { font-weight: 700; }",
  "body.note-surface #compose .ns { text-decoration: line-through; }",
  "body.note-surface #compose p.nl-h2 { font-size: 1.5em; font-weight: 700; line-height: 1.5; margin: 1.2em 0 0.4em; }",
  "body.note-surface #compose p.nl-h3 { font-size: 1.2em; font-weight: 700; line-height: 1.5; margin: 1em 0 0.3em; }",
  /*
    題の行（本文の頭の「# 題」。設計書6.69「書く面の題と扉絵の場所」）。行は本文の1行目のまま、大きな題の欄に見せる。
    空のときは「題」と、代わりに使う題（data-nl-hint）を薄く出す（疑似要素なので本文の字にならない）
  */
  "body.note-surface #compose p.nl-title { font-size: 2em; font-weight: 700; line-height: 1.4; margin: 0 0 0.8em; }",
  "body.note-surface #compose p.nl-title-empty { position: relative; }",
  'body.note-surface #compose p.nl-title-empty::before { content: "題"; position: absolute; left: 0; color: rgba(127, 127, 127, 0.6); pointer-events: none; }',
  "body.note-surface #compose p.nl-title-empty::after { content: attr(data-nl-hint); display: block; font-size: 0.42em; font-weight: 400; line-height: 1.6; color: #999999; }",
  /*
    段落の間の空行。1行の高さは行間の設定（1lh）と #compose p の min-height の大きいほうなので、その何倍かで
    決める（字の大きさ・行間を変えればついてくる）。**字の下に空きを足す**（箱の高さだけを増やす）——行の高さ（line-height）で増やすと、空行に
    打ち始めた字とカーソルが下へずれ、変換が終わった所で戻る
  */
  `body.note-surface #compose p.nl-gap { min-height: calc(max(1lh, 1.9em) * ${NOTE_PARAGRAPH_GAP}); }`,
  "body.note-surface #compose p.nl-quote { border-left: 3px solid #d5d5d5; padding-left: 1em; color: #555555; }",
  "body.note-surface #compose p.nl-bullet, body.note-surface #compose p.nl-num { position: relative; padding-left: 1.6em; }",
  // 項目の続き（箇条書きの中の改行）：字の頭を箇条書きの字にそろえる。「・」や番号は出さない
  "body.note-surface #compose p.nl-cont { padding-left: 1.6em; }",
  // 箇条書きの段（いちばん外では付かない）。段ごとに、印の幅だけ右へ寄せる
  ...Array.from({ length: NOTE_LIST_DEPTH_MAX }, (_, i) => `body.note-surface #compose p.nl-d${i + 1} { margin-left: ${((i + 1) * 1.6).toFixed(1)}em; }`),
  'body.note-surface #compose p.nl-bullet::before { content: "・"; position: absolute; left: 0.2em; }',
  'body.note-surface #compose p.nl-num::before { content: attr(data-nl-num); position: absolute; left: 0; min-width: 1.4em; text-align: right; }',
  "body.note-surface #compose p.nl-rule { color: #b0b0b0; text-align: center; letter-spacing: 0.3em; }",
  "body.note-surface #compose p.nl-toc { display: inline-block; border: 1px solid #e3e3e3; border-radius: 8px; padding: 0 0.8em; color: #0a66c2; }",
  "body.note-surface #compose p.nl-fence { font-family: var(--vscode-editor-font-family, monospace); color: #999999; font-size: 0.9em; }",
  "body.note-surface #compose p.nl-code { font-family: var(--vscode-editor-font-family, monospace); background: rgba(127, 127, 127, 0.1); font-size: 0.9em; }",
  /*
    画像だけの行。在り処は CSSOM の変数（--nl-img。CSP が style 属性を許さないため
    style.setProperty で入れる。composeDashFit と同じ前例）。高さは読めた縦横比
    （--nl-img-ratio）で決め、読めるまでは 16:9 の枠。高すぎる絵は画面の7割に収める
  */
  'body.note-surface #compose p.nl-image::after { content: ""; display: block; width: 100%; max-height: 70vh; aspect-ratio: var(--nl-img-ratio, 16 / 9); background: var(--nl-img, none) center / contain no-repeat; border-radius: 4px; }',
  /*
    絵の上と下は、1行より狭い同じ隙間にする（作者の決定 2026-12-27）。下は行の余白で、絵が続くときは
    次の絵の上の隙間だけにする。上の隙間はカーソルの置き場所（詰め物の br）の行なので、
    縦棒は見せず、カーソルが来たら絵のほうを選んだ形（枠）にする。変換の途中だけは、打っている字が読めるように
    1行の高さへ戻す（data-nl-typing）
  */
  "body.note-surface #compose p.nl-image { min-height: 0; line-height: 0.6em; padding-bottom: 0.6em; caret-color: transparent; }",
  "body.note-surface #compose p.nl-image:has(+ p.nl-image) { padding-bottom: 0; }",
  "body.note-surface #compose:focus p.nl-image[data-nl-picked]::after { outline: 3px solid var(--vscode-focusBorder, #0a66c2); outline-offset: -3px; }",
  "body.note-surface #compose[data-nl-typing] p.nl-image[data-nl-picked] { line-height: inherit; caret-color: auto; }",
  "body.note-surface #compose[data-nl-typing] p.nl-image[data-nl-picked]::after { outline: none; }",
  /*
    URL だけの行のカード（設計書6.69「書く面のカード」）。行の下の余白に重ねて置く。
    - URL の字は薄くするだけで、大きさは変えない（打っている途中で URL になった瞬間に字が縮むと目障り）
    - 高さは決め打ち（題は2行まで）。題名や絵が届いても動かない
    - ::before の中身の箱を絵の幅だけにして、背景（絵）をそこで切り取る。サイトの名前は text-indent で
      絵の右へ出す（疑似要素が足りないため）
  */
  "body.note-surface #compose p.nl-card { position: relative; padding-bottom: 7.6em; color: var(--vscode-descriptionForeground, #888888); }",
  'body.note-surface #compose p.nl-card::before { content: attr(data-nl-card-site); position: absolute; left: 0; right: 0; bottom: 0.8em; box-sizing: border-box; font-size: 0.75em; height: calc(6.4em / 0.75); line-height: 2.9; padding-right: calc(100% - 9.4em / 0.75); text-indent: calc(10.4em / 0.75); white-space: nowrap; overflow: hidden; color: var(--vscode-descriptionForeground, #888888); border: 1px solid rgba(127, 127, 127, 0.4); border-radius: 10px; background: var(--nl-card-img, var(--nl-card-mark, none)) center / cover no-repeat content-box content-box, linear-gradient(var(--nl-card-color, #8a8f98), var(--nl-card-color, #8a8f98)) content-box content-box; pointer-events: none; }',
  'body.note-surface #compose p.nl-card::after { content: attr(data-nl-card-title); position: absolute; left: calc(10.4em / 0.95); right: 1em; bottom: calc(1.6em / 0.95); height: 3em; font-size: 0.95em; line-height: 1.5; font-weight: 700; color: var(--vscode-editor-foreground); white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; pointer-events: none; }',
  ...(Object.keys(NOTE_CARD_MARKS) as NoteCardKind[]).map(cardMarkRule),
  /*
    書く面の頭（扉絵の枠と、題の行が無いときの題の欄）。#compose の中には置けない（行の入れ物と本文の行が
    対にならなくなる）ので、#surface の上に重ね、書く面の上の余白をその高さだけ空けて、書く面と一緒に流す
    （--note-head-h と transform は台本が CSSOM で入れる。CSP が style 属性を許さないため）。
    組んで書く面のときだけ出す（「書く」面・貼り付け後・右傍線の欄では出さない）
  */
  "#noteHead { display: none; }",
  "body.note-surface.compose:not(.notepv):not(.rline) #noteHead { display: block; position: absolute; top: 0; left: 0; right: 0; z-index: 3; box-sizing: border-box; padding: 24px max(28px, calc((100% - 620px) / 2)) 0; pointer-events: none; font-family: var(--novelai-font, \"Hiragino Kaku Gothic ProN\", \"Yu Gothic\", \"YuGothic\", \"Meiryo\", sans-serif); font-size: var(--novelai-size, 16px); line-height: 1.8; }",
  "#noteHead > * { pointer-events: auto; }",
  "body.note-surface.compose:not(.notepv):not(.rline) #compose, body.note-surface.compose:not(.notepv):not(.rline) #aloudmarks { padding-top: var(--note-head-h, 24px); }",
  "#noteCoverFrame { display: block; box-sizing: border-box; width: 100%; min-height: 72px; margin: 0 0 16px; padding: 0; border: 1px dashed rgba(127, 127, 127, 0.5); border-radius: 8px; background: transparent; color: var(--vscode-descriptionForeground, #888888); font: inherit; font-size: 0.95em; cursor: pointer; }",
  "#noteCoverFrame.has { border-style: none; aspect-ratio: 1280 / 670; overflow: hidden; }",
  "#noteCoverFrame img { display: block; width: 100%; height: 100%; object-fit: cover; border-radius: 8px; }",
  // 上の display: block が hidden の既定（display: none）を打ち消すので、隠すときを明示する
  "#noteCoverFrame img[hidden], #noteCoverFrame span[hidden] { display: none; }",
  "#noteCoverFrame:disabled { cursor: default; opacity: 0.6; }",
  "#noteTitleInput { box-sizing: border-box; width: 100%; padding: 0; border: none; outline: none; background: transparent; color: var(--vscode-editor-foreground); font: inherit; font-size: 2em; font-weight: 700; line-height: 1.4; }",
  "#noteTitleInput::placeholder { color: rgba(127, 127, 127, 0.6); }",
  "#noteTitleHint { color: #999999; font-size: 0.84em; margin: 0 0 0.8em; }",
  // 扉絵の窓（設計書6.122。部品は views/noteCoverScript.ts）
  NOTE_COVER_CSS,
  // 作者の画像を入れる口（設計書6.69。部品は views/noteImageScript.ts）
  NOTE_IMAGE_CSS,
].join("\n");

/**
 * 書く面の見たままの組み立て（原稿エディターの `compose` の印の中、
 * `EDITOR_COMPOSE_RULES_SOURCE` のすぐ後ろへ、note の面の印があるときだけ埋める）。
 * **偽の document でも動く**（試験 `test/unit/cross/noteComposeFace.test.ts` が往復を見る）。
 * 原稿エディターの `composeParts`・`composeAppendText`・`composeBuildLine`・`composeLineClass`・
 * `memoClassesOf`・`composeContains`・`composeDomToNotation` を使う。
 */
const COMPOSE_BODY = String.raw`
  /* ══ 原稿（note）の見たまま編集の組み立て（部品は views/noteSurfaceScript.ts。設計書6.69「書く面の見たまま編集」） ══ */

  /** 画像の在り処 → 画面で読める場所（拡張機能が update で送る。作品フォルダーの中に在るものだけ） */
  let noteImageUris = {};
  /** 読めた画像の縦横比（"幅 / 高さ"） */
  const noteImageRatios = {};
  /**
   * 題の行を探し始める行（拡張機能が update で送る。頭書きの後ろ。core/noteTitle.ts の noteTitleSlotOf）。
   * -1 は合本（題の行を見分けない）
   */
  let noteTitleFrom = 0;
  /** 題が空のときに代わりに使う題の知らせ（拡張機能が送る） */
  let noteTitleHint = "";
  /** カードに出す字（URL → { kind, site, title }。拡張機能が送る。core/noteSurface.ts の noteCardFace） */
  let noteCardFaces = {};
  /** 取ってある絵（URL → data: の絵。届いたときに形を確かめてある） */
  const noteCardImages = {};

  /** 題の行に印（title）を付けた行ごとの種類を返す（設計書6.69「書く面の題と扉絵の場所」） */
  function noteInfosWithTitle(lines, memo) {
    const infos = noteLineInfos(lines, memo, noteImageShown);
    const at = noteTitleRowOf(lines, infos, noteTitleFrom);
    if (at >= 0) infos[at].title = true;
    noteMarkGaps(lines, infos);
    return infos;
  }

  /** 隠した記号の入れ物か */
  function noteIsHiddenMark(node) {
    if (!node || node.nodeType !== 1 || !node.getAttribute) return false;
    return (" " + (node.getAttribute("class") || "") + " ").indexOf(" nmk ") >= 0;
  }

  /** 隠した記号の入れ物（素の span。中は記号の字だけ。tcy などで包まない） */
  function noteHiddenMark(doc, value, head) {
    const span = doc.createElement("span");
    span.setAttribute("class", head ? "nmk nmk-head" : "nmk");
    span.appendChild(doc.createTextNode(value));
    return span;
  }

  /** かたまり（ルビ・傍点）。composeBuildLine と同じ形 */
  function noteBuildChunk(part, doc) {
    if (part.kind === "ruby") {
      const ruby = doc.createElement("ruby");
      ruby.setAttribute("contenteditable", "false");
      ruby.setAttribute("data-src", part.src);
      ruby.appendChild(doc.createTextNode(part.base));
      const rt = doc.createElement("rt");
      rt.appendChild(doc.createTextNode(part.reading));
      ruby.appendChild(rt);
      return ruby;
    }
    const em = doc.createElement("span");
    em.setAttribute("class", "emphasis");
    em.setAttribute("contenteditable", "false");
    em.setAttribute("data-src", part.src);
    em.appendChild(doc.createTextNode(part.base));
    return em;
  }

  /** 行の class（付箋・脚本の印に、見たままの種類を足す） */
  function noteRowClass(line, element, memoClass, info) {
    let names = composeLineClass(line, element, memoClass);
    if (info && info.url) names += " nl-card";
    if (info && info.gap) names += " nl-gap";
    if (!info || noteIsPlainKind(info.kind)) return names;
    const kind = names + " nl-" + info.kind + (info.depth ? " nl-d" + info.depth : "");
    if (!info.title) return kind;
    // 題の行（頭の「# 題」）。字が無ければ「題」と代わりの題を薄く出す（CSS の疑似要素）
    return line.slice(info.head).trim() === "" ? kind + " nl-title nl-title-empty" : kind + " nl-title";
  }

  /** 在り処の画面の場所。使えなければ空文字（url("…") の中を閉じる字・改行を含む場所は使わない） */
  function noteImageUriOf(src) {
    const uri = Object.prototype.hasOwnProperty.call(noteImageUris, src) ? noteImageUris[src] : "";
    if (typeof uri !== "string" || uri === "" || /["\\\n\r]/.test(uri)) return "";
    return uri;
  }

  /**
   * 画面の場所が届いた画像か（core/noteLines.ts の noteLineInfos へ渡す）。
   * 届いていない画像の行は字を隠さない。組み立て・組み直し・キーの3か所で同じものを渡す
   */
  function noteImageShown(src) {
    return noteImageUriOf(src) !== "";
  }

  /** 画像の行に、画像の場所と縦横比を CSSOM で入れる（読めない在り処なら外す） */
  function noteImageDress(p, src) {
    const style = p.style;
    if (!style || !style.setProperty) return;
    const uri = noteImageUriOf(src);
    if (uri === "") {
      style.removeProperty("--nl-img");
      style.removeProperty("--nl-img-ratio");
      return;
    }
    style.setProperty("--nl-img", 'url("' + uri + '")');
    const ratio = noteImageRatios[uri];
    if (ratio) style.setProperty("--nl-img-ratio", ratio);
    else {
      style.removeProperty("--nl-img-ratio");
      if (typeof noteImageWant === "function") noteImageWant(uri);
    }
  }

  /** 自分の持ち物だけを引く（URL の字が constructor などでも取り違えない） */
  function noteOwn(map, key) {
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
  }

  /**
   * カードの行に、サイトの名前・題名（属性）と絵（CSSOM の変数）を持たせる。カードでない行からは外す
   * （Enter で割ると、Chromium が class・属性・style ごと次の行へ写すため）。**節には触らない。**
   *
   * まだ字が届いていない URL は、前に着せたものがあればそのままにする（打つたびに空へ戻して
   * ちらつかせない。打つ手が止まれば拡張機能がすぐ送ってくる）。無ければ空の枠。
   * 着せたものの控え（data-nl-card）が同じなら何もしない（絵は長い字なので、打つたびに入れ直さない）
   */
  function noteCardDress(row, info) {
    if (!row.getAttribute || !row.removeAttribute) return;
    const had = row.getAttribute("data-nl-card");
    const url = info && info.url ? info.url : "";
    const style = row.style && row.style.setProperty ? row.style : null;
    if (url === "") {
      if (had === null) return;
      for (const name of ["data-nl-card", "data-nl-card-kind", "data-nl-card-site", "data-nl-card-title"]) {
        row.removeAttribute(name);
      }
      if (style) style.removeProperty("--nl-card-img");
      return;
    }
    const face = noteOwn(noteCardFaces, url);
    if (face === null && had !== null) return;
    const image = noteOwn(noteCardImages, url);
    const key = face === null ? "" : JSON.stringify([url, face.kind, face.site, face.title, image !== null]);
    if (had === key) return;
    row.setAttribute("data-nl-card", key);
    row.setAttribute("data-nl-card-kind", face === null ? "other" : face.kind);
    row.setAttribute("data-nl-card-site", face === null ? "" : face.site);
    row.setAttribute("data-nl-card-title", face === null ? "" : face.title);
    if (style) {
      if (image === null) style.removeProperty("--nl-card-img");
      else style.setProperty("--nl-card-img", 'url("' + image + '")');
    }
  }

  /**
   * 1行を見たままに組む。**飾りの無い行は composeBuildLine のまま**（今までと同じ DOM）。
   *
   * 隠す記号は span.nmk、太字・取り消し線の中身は span.nb・span.ns（どれも素の span）。
   * 見える中身が無い行（「## 」だけ・画像だけ）は、最後に詰め物の br を置く——カーソルの
   * 置き場所が隠した字の中しか無くなるのを防ぐ（最後の br は直列化で数えない）
   */
  function noteBuildLine(line, doc, mode, memoClass, info) {
    const layout = noteLineLayout(line, info, mode);
    const kind = info ? info.kind : "text";
    if (noteIsPlainKind(kind) && layout.ranges.length === 0) {
      const plain = composeBuildLine(line, doc, mode, memoClass);
      if (info && (info.url || info.gap)) {
        plain.setAttribute("class", noteRowClass(line, plain, memoClass, info));
        noteCardDress(plain, info);
      }
      return plain;
    }
    const p = doc.createElement("p");
    p.setAttribute("class", "line");
    const hidden = noteHiddenSpans(layout);
    const hiddenAt = function (i) {
      for (const span of hidden) if (span.start <= i && i < span.end) return span;
      return null;
    };
    const styleAt = function (i) {
      const names = [];
      for (const range of layout.ranges) {
        if (range.start + range.open <= i && i < range.end - range.close && names.indexOf(range.kind) < 0) {
          names.push(range.kind);
        }
      }
      return names.sort().join(" ");
    };
    let styled = null;
    let styledKey = "";
    const holder = function (key) {
      if (key === "") { styled = null; return p; }
      const kids = p.childNodes;
      if (styled !== null && styledKey === key && kids[kids.length - 1] === styled) return styled;
      styled = doc.createElement("span");
      styled.setAttribute("class", key);
      styledKey = key;
      p.appendChild(styled);
      return styled;
    };
    if (layout.head > 0) p.appendChild(noteHiddenMark(doc, line.slice(0, layout.head), true));
    let at = layout.head;
    for (const part of composeParts(line.slice(layout.head), mode)) {
      const from = at;
      at += part.src.length;
      if (part.kind !== "text") {
        holder(styleAt(from)).appendChild(noteBuildChunk(part, doc));
        continue;
      }
      let i = from;
      while (i < at) {
        const mark = hiddenAt(i);
        if (mark !== null) {
          const end = Math.min(mark.end, at);
          p.appendChild(noteHiddenMark(doc, line.slice(i, end), false));
          styled = null;
          i = end;
          continue;
        }
        const key = styleAt(i);
        let j = i + 1;
        while (j < at && hiddenAt(j) === null && styleAt(j) === key) j++;
        composeAppendText(holder(key), line.slice(i, j), doc);
        i = j;
      }
    }
    if (line.length === layout.head) p.appendChild(doc.createElement("br"));
    p.setAttribute("class", noteRowClass(line, p, memoClass, info));
    p.setAttribute("data-nl-sig", noteLineSig(line, info, mode));
    if (kind === "num") p.setAttribute("data-nl-num", info.num);
    if (info && info.title) p.setAttribute("data-nl-hint", noteTitleHint);
    if (kind === "image") {
      p.setAttribute("data-nl-image", info.src);
      noteImageDress(p, info.src);
    }
    return p;
  }

  /** 本文まるごとを見たままに組む（composeBuildFragment から呼ぶ） */
  function noteBuildInto(fragment, lines, doc, mode, memoClasses) {
    const infos = noteInfosWithTitle(lines, memoClasses);
    lines.forEach(function (line, index) {
      fragment.appendChild(noteBuildLine(line, doc, mode, memoClasses[index], infos[index]));
    });
    return true;
  }

  /** 行の入れ物の直下にある、隠した記号の字（前から順に） */
  function noteHiddenTextsOf(row) {
    const out = [];
    const kids = row.childNodes || [];
    for (let i = 0; i < kids.length; i++) {
      if (noteIsHiddenMark(kids[i])) out.push(composePlainOf(kids[i]));
    }
    return out;
  }

  /**
   * 打ったあと、行の見た目が本文に合っているかを見て、合わない行だけ組み直す。
   *
   * 合っているとは：行に控えた印（data-nl-sig）が、その行の字から作り直した印と同じで、
   * 隠した入れ物の中身が隠すべき記号と同じ（記号以外の字が紛れ込んでいない）こと。
   * 打ち終えた「## 」「**…**」・Enter で Chromium が写した class と印・隠した入れ物へ
   * 入った字は、ここで合わなくなって組み直される。
   *
   * **組み直す前に、新しい行の直列化が元の行と同じかを確かめる**（違えば差し替えない）。
   * 合っている行は class だけを見て、違うときだけ1回で付け直す。**見たままの印を外してから付け直す
   * 形にしない**——外れているあいだに配置が計算されると見出しの行が縮み、書く面がその分だけ飛ぶ
   * （1打ごとに、上にある見出しの数だけ。2026-12-20 作者「改行などの操作で画面が大きくずれます」）。
   *
   * @param rows 行の入れ物（root の直下）
   * @param notation いまの本文（root から直列化したもの）
   * @returns "same"（組み直さなかった）・"rebuilt"・"skipped"（行と本文の行が対にならない）・
   *   "failed"（組み直した行が元の行に戻らない。差し替えていない）
   */
  function noteRefreshRows(root, rows, notation, doc, mode) {
    const lines = notation.split("\n");
    if (lines.length !== rows.length) return "skipped";
    const memo = memoClassesOf(lines);
    const infos = noteInfosWithTitle(lines, memo);
    const redo = [];
    rows.forEach(function (row, index) {
      const line = lines[index];
      const sig = noteLineSig(line, infos[index], mode);
      const have = row.getAttribute ? row.getAttribute("data-nl-sig") || "" : "";
      const want = JSON.stringify(noteHiddenTexts(line, infos[index], mode));
      if (sig !== have || want !== JSON.stringify(noteHiddenTextsOf(row))) {
        redo.push(index);
        return;
      }
      composeSetLineClass(row, noteRowClass(line, row, memo[index], infos[index]));
      noteCardDress(row, infos[index]);
    });
    if (redo.length === 0) return "same";
    const fresh = [];
    for (const index of redo) {
      const built = noteBuildLine(lines[index], doc, mode, memo[index], infos[index]);
      if (composeDomToNotation(built) !== lines[index]) return "failed";
      fresh.push(built);
    }
    redo.forEach(function (index, k) {
      root.replaceChild(fresh[k], rows[index]);
    });
    return "rebuilt";
  }

  /**
   * カーソルの置き場所が隠した記号の中（か、行の頭の記号の手前）なら、外の境目へ移す。
   * 打った字が隠した記号の中へ入ると、見えないまま原稿に残る。
   *
   * - 行の頭の記号（見出し・引用・箇条書き・番号つき・項目の続きの空白・画像の行）→ 記号の後ろ（見えている頭）
   * - 文の中の記号（** ・~~）→ 記号の頭にいれば手前、それ以外は後ろ
   *
   * @param point { node, offset }（書き換える）
   * @returns 移したか
   */
  function noteFixPoint(root, point) {
    if (!point || !point.node) return false;
    const rows = root.childNodes || [];
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const kids = row.childNodes || [];
      for (let i = 0; i < kids.length; i++) {
        const kid = kids[i];
        if (!noteIsHiddenMark(kid)) continue;
        const head = (" " + kid.getAttribute("class") + " ").indexOf(" nmk-head ") >= 0;
        if (head && point.node === row && point.offset === i) {
          point.offset = i + 1;
          return true;
        }
        if (!composeContains(kid, point.node)) continue;
        const first = kid.childNodes && kid.childNodes.length > 0 ? kid.childNodes[0] : null;
        const atStart = point.offset === 0 && (point.node === kid || point.node === first);
        point.node = row;
        point.offset = head || !atStart ? i + 1 : i;
        if (!head) noteIntoShownTail(row, point);
        return true;
      }
    }
    return false;
  }

  /**
   * 置き場所の後ろが隠した記号だけ（行の尻の太字の、閉じの記号の手前）なら、見えている字の節点の
   * 尻へ置き直す。
   *
   * **行の入れ物の中の位置のままだと、変換の途中の字が原稿に残る。** Chromium は変換の範囲を
   * 字の節点で覚えるが、後ろに見える字が無いと見失い、次の途中の字・確定の字を別の字として足す
   * （「か」→「書く」で「か書く」。2026-12-20 に画面を出さない Edge で確かめた。後ろに字があれば起きない）
   * @param point 行の入れ物の中の位置（書き換える）
   */
  function noteIntoShownTail(row, point) {
    const kids = row.childNodes;
    if (point.offset >= kids.length) return;
    for (let i = point.offset; i < kids.length; i++) if (!noteIsHiddenMark(kids[i])) return;
    let last = point.offset - 1;
    while (last >= 0 && noteIsHiddenMark(kids[last])) last--;
    if (last < 0) return;
    let node = kids[last];
    const inner = node.childNodes || [];
    // 太字・取り消し線の入れ物の尻が字なら、その字の節点。ルビや縦中横で終わるなら入れ物の尻
    if (node.nodeType === 1) {
      if (!/^n[bs]( ns)?$/.test(node.getAttribute("class") || "")) return;
      if (inner.length > 0 && inner[inner.length - 1].nodeType === 3) node = inner[inner.length - 1];
    }
    point.node = node;
    point.offset = node.nodeType === 3 ? (node.nodeValue || "").length : inner.length;
  }
`;

/** 書く面の見たままの決まりと組み立て（`compose` の印の中へ埋める） */
export const NOTE_COMPOSE_SOURCE = NOTE_LINES_SOURCE + COMPOSE_BODY;

/**
 * 原稿エディターの台本の決まった所へ、note の面のときだけ足す1行（どれも頭の改行を持つ）。
 * 印が無いときは空文字（ほかの入口の HTML は変わらない）
 */
export const NOTE_HOOKS = {
  /** composeBuildFragment：見たままで組む */
  fragment: "\n    /* note */ if (noteBuildInto(fragment, lines, doc, mode, memoClasses)) return fragment;",
  /** composeRestoreCaret：隠した記号の中へカーソルを置かない */
  restore: "\n    /* note */ noteFixPoint(compose, head); noteFixPoint(compose, tail);",
  /** composeLineItems（Home・End）：隠した記号は数えない（箱の大きさが 0 で、行の端を取り違える） */
  lineItems: "\n        /* note */ if (noteIsHiddenMark(kid)) continue;",
  /** composeRepaintMemos：打ったあと、合わない行を組み直す。行の class もここで決めるので、ふつうの付け直しはしない */
  repaint: "\n    /* note */ if (noteAfterRepaint(rows)) return;",
  /** 書く面の input の終わり：打った所が画面の外に残らないようにする */
  typed: "\n    /* note */ noteKeepTypedInView();",
  /** composeInsertPlain：画像の行へ貼った・落とした字 */
  plain: "\n    /* note */ if (notePlainOnImage(plain)) return;",
} as const;

/**
 * ボタンの表題にキーを添える（名前だけのボタンには付けない）。字は Windows の書き方で置き、
 * Mac では data-keys の仕掛け（`core/keyLabels.ts`）が ⌘ の書き方へ直す
 */
function actionTitle(action: NoteFormatAction): string {
  const key = noteFormatKeyLabel(action);
  // 出典の書き方は、見ただけでは分からない（引用の中の1行なので）。ここでだけ言う
  const more = action === "quote" ? "。最後の行に「出典：…」と書くと、note の出典の欄に入ります" : "";
  return key === undefined ? "" : ` data-keys title="${ACTION_LABELS[action]}（${key}）${more}"`;
}

/** 上の列。#bar のすぐ下に置く */
export const NOTE_SURFACE_BAR_HTML = [
  "",
  "",
  '<div id="noteBar" role="toolbar" aria-label="note の書き方">',
  ...NOTE_FORMAT_ACTIONS.flatMap((action) => [
    `  <button class="note-format"${actionTitle(action)} data-note-format="${action}">${ACTION_LABELS[action]}</button>`,
    ...(GROUP_ENDS.has(action) ? ['  <div class="sep"></div>'] : []),
  ]),
  // 画像を選んで文中へ（設計書6.69「画像を入れる口」）
  NOTE_IMAGE_BUTTON_HTML,
  '  <div class="sep"></div>',
  '  <button id="notePvMirror" aria-pressed="false">貼り付け後</button>',
  // 扉絵（設計書6.122）。押すと原稿エディターの中に窓が開く
  NOTE_COVER_BUTTON_HTML,
  "</div>",
  NOTE_COVER_PANEL_HTML,
  /*
    書く面の頭：扉絵の枠 → 題の欄（題の行が無いときだけ）→ 代わりの題の知らせ。
    台本が #surface の中へ移す（設計書6.69「書く面の題と扉絵の場所」）
  */
  '<div id="noteHead">',
  '  <button id="noteCoverFrame" aria-label="扉絵"><img id="noteCoverImg" alt="扉絵" hidden><span id="noteCoverFrameEmpty">＋ 扉絵</span></button>',
  NOTE_COVER_PICK_HTML,
  '  <div id="noteTitleSlot" hidden><input id="noteTitleInput" type="text" placeholder="題" aria-label="記事の題" spellcheck="false"></div>',
  '  <div id="noteTitleHint" hidden></div>',
  "</div>",
  NOTE_IMAGE_BOX_HTML,
].join("\n");

/**
 * 画面の台本（原稿エディターの台本の閉じた関数の中、最後の paint() の前へ埋める）。
 * 原稿エディターの中の名前（compose・write・composeOn・composing・composeSend・send・
 * composeApplyText・composeSelectionNow・unconfirmed・note・vscode・dirButton・
 * notePvButton など）を使う。
 */
const SURFACE_BODY = String.raw`
  /* ══ note の面（入口「原稿（note）」。設計書6.69。部品は views/noteSurfaceScript.ts） ══ */

  /** 記法の頼み（番号 → 頼んだときの本文） */
  var noteAsks = {};
  var noteAskSeq = 0;

  const noteBar = document.getElementById("noteBar");
  const notePvMirror = document.getElementById("notePvMirror");

  /*
    **縦書きにはしない**（note は横書きの読み物）。押せなくして理由を出す
    （消さない。core/processAvailability.ts と同じ考え方）
  */
  dirButton.disabled = true;
  dirButton.title = "原稿（note）は横書きだけです（note は横書きの読み物です）";

  /** 記法を入れてよいか。だめなら理由を出して false */
  function noteCanEdit() {
    // 名前を変えている間（renameHold。すぐ済む）は、ボタンでも本文を変えない
    if (composing || (typeof renameHeld !== "undefined" && renameHeld)) return false;
    if (rlOn) {
      note.textContent = "右傍線の入力欄では、記法のボタンは使えません";
      return false;
    }
    if (reviewLockSurface.classList.contains("review-locked")) {
      note.textContent = "編集者が校閲中のため、この話は書き換えられません";
      return false;
    }
    return true;
  }

  /** いまの本文と選択（本文の中の位置） */
  function noteCaretNow() {
    if (composeOn) {
      composeInvalidate();
      const at = composeSelectionNow();
      return { text: composeDomToNotation(compose), start: at ? at.start : -1, end: at ? at.end : -1 };
    }
    return { text: write.value, start: write.selectionStart, end: write.selectionEnd };
  }

  /*
    ── 太字・取り消し線から抜けた控え（作者の頼み 2026-12-20。設計書6.69「書式のキー」） ──

    抜けると、カーソルは本文の上では閉じの記号の後ろにいる。ところが記号は隠してあるので、Chromium は
    打った字を記号の手前（太字の中）へ入れる（画面を出さない Edge で、打つ・変換のどちらでも確かめた）。
    そこで「抜けた」を1つだけ控え、次に入った字が記号の手前にあれば、後ろへ移した本文に直す。
    どの字を移すかの確かめは core/noteLines.ts の noteLeftFix（足されただけでなければ何もしない）。

    カーソルを動かした・別の所を書き換えた・焦点が外れたら捨てる。**変換中は DOM を触らない**ので、
    変換は確定のあとで直す。原稿に見えない字（ゼロ幅の字）を入れて置き場所を作る手は使わない
  */
  /** 控え：抜けたときの本文・抜ける前と後の位置・カーソルを置いた所。無ければ null */
  var noteLeft = null;

  /** 抜けたときのカーソルから動いていないか */
  function noteLeftStays() {
    const selection = window.getSelection();
    return (
      noteLeft !== null && composeOn && !!selection && selection.isCollapsed &&
      selection.focusNode === noteLeft.node && selection.focusOffset === noteLeft.offset
    );
  }

  function noteLeftKeep(text, from, to) {
    const selection = window.getSelection();
    noteLeft = composeOn && selection && selection.focusNode
      ? { text: text, from: from, to: to, node: selection.focusNode, offset: selection.focusOffset }
      : null;
  }

  /**
   * 字が入ったあとに、記号の後ろへ移す。**送るより先に直す**（原稿エディターの受け口が、直した本文を
   * 1回で送る）。呼ぶ所は、打鍵の input と、変換を確定したあと
   */
  function noteLeftMove() {
    if (noteLeft === null || composing || !composeOn) return;
    composeInvalidate();
    const now = composeDomToNotation(compose);
    // 変換を取りやめた：まだ何も入っていないので、控えは残す
    if (now === noteLeft.text) return;
    const fixed = noteLeftFix(noteLeft.text, noteLeft.from, noteLeft.to, now);
    noteLeft = null;
    if (fixed === null) return;
    composeWantSelect = { start: fixed.start, end: fixed.end };
    composeWantSelectShown = null;
    composeApplyText(fixed.text);
  }
  // 原稿エディターの受け口（compose）より先に受ける
  compose.parentNode.addEventListener("input", function (event) {
    if (!compose.contains(event.target)) return;
    noteLeftMove();
    if ((event.inputType || "").indexOf("insert") === 0) noteImageRowMend(event);
  }, true);
  compose.parentNode.addEventListener("compositionend", function (event) {
    if (!compose.contains(event.target)) return;
    if (noteComposed !== null) noteComposed.value = composeNormalizeText(event.data || "");
    // 原稿エディターの受け口も1周まわしてから送る。先に張るので、先に直る
    if (noteLeft !== null || noteComposed !== null || noteImageRowNow() !== null) {
      setTimeout(function () {
        noteComposedMend();
        noteLeftMove();
        noteImageRowMend(null);
        noteImagePick();
      }, 0);
    }
  }, true);

  /*
    ── 変換の間に消えた記号を戻す（作者の決定 2026-12-20。設計書6.69「書く面の見たまま編集」） ──

    隠した記号の隣で変換すると、Chromium が記号の入れ物まで消すことがある。変換中は DOM を触れないので、
    始まる前の本文と位置を控え、終わったあとで、消えたのが記号だけと確かめられたときだけ戻す
    （確かめは core/noteLines.ts の noteComposedFix）
  */
  /** 控え：始まる前の本文・入れる位置・確定した字（終わるまで null）。無ければ null */
  var noteComposed = null;

  /** 選択の端のどちらかが、隠した記号のある行か（変換のたびに本文の全体を作り直さないための下見） */
  function noteNearHidden() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    for (const end of [range.startContainer, range.endContainer]) {
      let row = end;
      while (row && row.parentNode !== compose) row = row.parentNode;
      if (row && row.nodeType === 1 && row.querySelector(".nmk")) return true;
    }
    return false;
  }

  /** カーソルのある画像の行。無ければ null。打った直後は、行の class がまだ打つ前のまま（組み直しはこのあと） */
  function noteImageRowNow() {
    const selection = window.getSelection();
    let row = composeOn && selection && selection.isCollapsed ? selection.anchorNode : null;
    while (row && row.parentNode !== compose) row = row.parentNode;
    return row && row.nodeType === 1 && row.classList.contains("nl-image") ? row : null;
  }
  /**
   * カーソルのある画像の行に印（data-nl-picked）を付ける。絵を選んだ枠は、この印で出す。
   * **変換中は触らない**（始まりに付けた data-nl-typing も、終わってから外す）
   */
  function noteImagePick() {
    if (composing) return;
    compose.removeAttribute("data-nl-typing");
    const now = noteImageRowNow();
    for (const row of compose.querySelectorAll("p[data-nl-picked]")) if (row !== now) row.removeAttribute("data-nl-picked");
    if (now !== null) now.setAttribute("data-nl-picked", "");
  }
  document.addEventListener("selectionchange", noteImagePick);

  /** 画像の行で打った字を、画像の上の行へ入れる（core/noteLines.ts の noteImageRowSplit）。変換中は触らない */
  function noteImageRowMend(event) {
    if (composing || reviewLocked || rlOn || noteImageRowNow() === null) return;
    composeInvalidate();
    const at = composeSelectionNow();
    const edit = at === null ? null : noteImageRowSplit(composeDomToNotation(compose), at.end, noteImageShown);
    if (edit === null) return;
    composeWantSelect = { start: edit.start, end: edit.end };
    composeWantSelectShown = null;
    composeApplyText(edit.text);
    if (composeOn) {
      noteKeepTypedInView();
      return;
    }
    // 組み直せずに打つ面へ戻った（composeApplyText の安全弁）。空にした書く面を、このあと送らせない
    if (event) event.stopImmediatePropagation();
    write.value = edit.text;
    send();
  }
  /** 画像の行へ貼った・落とした字を、画像の上の行へ入れる。入れたら true（原稿エディターの受け口は何もしない） */
  function notePlainOnImage(plain) {
    if (composing || rlOn || noteImageRowNow() === null) return false;
    const now = noteCaretNow();
    if (now.start < 0) return false;
    const from = now.text.lastIndexOf("\n", now.start - 1) + 1;
    noteApplyText(now.text.slice(0, from) + plain + "\n" + now.text.slice(from), from + plain.length, from + plain.length);
    return true;
  }
  // 確定してすぐのキー（下の行へ・改行・1字消し）は、行の直しを済ませてから受ける
  compose.parentNode.addEventListener("keydown", function (event) {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (noteComposed !== null && noteComposed.image) noteComposedMend(true);
  }, true);

  /** @param early 1周まわす前か（確定した字がまだ本文に無いことがある。直せなければ、控えを残して1周あとに任せる） */
  function noteComposedMend(early) {
    if (noteComposed === null || noteComposed.value === null || composing || !composeOn) return;
    const kept = noteComposed;
    noteComposed = null;
    composeInvalidate();
    const at = kept.image ? composeSelectionNow() : null;
    const fixed = kept.image ? noteImageRowComposed(
      kept.text, kept.at, kept.value, composeDomToNotation(compose), at === null ? -1 : at.end, noteImageShown
    ) : noteComposedFix(
      kept.text, kept.at, kept.value, composeDomToNotation(compose), memoClassesOf, composeNotation, noteImageShown
    );
    if (fixed === null) {
      if (early === true) noteComposed = kept;
      return;
    }
    composeWantSelect = { start: fixed.start, end: fixed.end };
    composeWantSelectShown = null;
    composeApplyText(fixed.text);
  }

  /**
   * 選んだ範囲を自前で消した（insert に置き換えた）本文。ブラウザに任せてよければ null
   * @param starts 変換の始まりか（行をまたぐ範囲はいつも自前で消す。core/noteLines.ts の noteRangeEdit）
   */
  function noteRangeNow(insert, starts) {
    if (!composeOn || composing || reviewLocked || rlOn || composeOpenChunks.length > 0) return null;
    // 選んでいなければすぐ抜ける（1字打つたびに本文の全体を作り直さない）
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const now = noteCaretNow();
    if (now.start < 0) return null;
    return noteRangeEdit(now.text, now.start, now.end, insert, memoClassesOf, composeNotation, noteImageShown, starts);
  }

  /*
    変換の始まり。始まりの合図は、ブラウザが選んだ字を消すより先に来る。隠した記号に掛かる範囲は
    ここで自前で消してから変換を始めさせる（変換の途中は DOM を触らない）
  */
  compose.parentNode.addEventListener("compositionstart", function (event) {
    if (!compose.contains(event.target)) return;
    // 続けて変換を始めた：前の変換の直しがまだなら、先に済ませる
    noteComposedMend();
    const edit = noteRangeNow("", true);
    if (edit !== null) noteApplyText(edit.text, edit.start, edit.end);
    noteComposed = null;
    // 絵を選んだまま変換を始めた：打っている字が読めるように、隙間を1行の高さにする（行の中は触らない）
    if (noteImageRowNow() !== null) compose.setAttribute("data-nl-typing", "");
    if (!composeOn || rlOn || reviewLocked || composeOpenChunks.length > 0 || !noteNearHidden()) return;
    const now = noteCaretNow();
    if (now.start < 0) return;
    const left = noteLeftStays() && now.text === noteLeft.text;
    noteComposed = {
      text: now.text.slice(0, now.start) + now.text.slice(now.end),
      at: left ? noteLeft.to : now.start,
      value: null,
      // 画像の行なら、終わったあとの直し方が違う（カーソルが移っていても、この行を直す）
      image: noteImageRowNow() !== null,
    };
  }, true);
  // 選んだ範囲の上に貼る・切り取る（どちらも beforeinput が来ない）。原稿エディターの受け口より先に見る
  compose.parentNode.addEventListener("paste", function (event) {
    if (!compose.contains(event.target)) return;
    if (notePasteRich(event.clipboardData)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const edit = noteRangeNow("");
    if (edit !== null) noteApplyText(edit.text, edit.start, edit.end);
  }, true);
  compose.parentNode.addEventListener("cut", function (event) {
    if (!compose.contains(event.target)) return;
    const edit = noteRangeNow(null);
    if (edit === null) return;
    composeCopyNotation(event, false);
    event.stopImmediatePropagation();
    noteApplyText(edit.text, edit.start, edit.end);
  }, true);
  /*
    ── 書式つきの貼り付け（作者の決定 2026-12-20。設計書6.69「書式つきの貼り付け」） ──

    text/html を core/noteHtmlToMarkdown.ts で記法に直し、打った字と同じ道（noteApplyText）で送る。
    **画面の中で、貼り付けの出来事のうちに直し終える。** 拡張機能に頼むと、返事を待つ間に打った字や
    返事待ちの便と競って、貼った字が入らないことがある。

    自前の形（原稿エディターから写した記法）があるとき・直しても字が無いとき・コードの囲みの中・
    傍点の語の中は受けず、今までどおり字だけを貼る
  */
  /** 字を1行に（題の行へ貼るとき。改行は空白1つ） */
  function noteOneLine(text) {
    return text.split(/\r\n?|\n/).map(function (line) { return line.trim(); })
      .filter(function (line) { return line !== ""; }).join(" ");
  }
  /** 自分で貼ったら true（false なら原稿エディターの受け口に任せる） */
  function notePasteRich(data) {
    // 校閲中の守りは原稿エディターの受け口が持つ（ここより後に走る）
    if (!data || !composeOn || composing || reviewLocked || rlOn || composeOpenChunks.length > 0) return false;
    const own = data.getData(COMPOSE_NOTATION_FLAVOR);
    const html = own ? "" : data.getData("text/html");
    const plain = own || data.getData("text/plain");
    if (!html && !/[\r\n]/.test(plain)) return false;
    const now = noteCaretNow();
    if (now.start < 0) return false;
    const spot = notePasteSpot(now.text, now.start, now.end, memoClassesOf, composeNotation, noteImageShown, noteTitleFrom);
    if (spot === "code") return false;
    const asTitle = spot === "title";
    if (!asTitle && !html) return false;
    const read = html ? noteHtmlRead(html, asTitle) : { text: "", lost: [] };
    const insert = read.text !== "" || !asTitle ? read.text : noteOneLine(composeNormalizeText(plain));
    if (insert === "") return false;
    if (!notePlainOnImage(insert)) {
      const edit = notePasteEdit(
        now.text, now.start, now.end, insert, asTitle, memoClassesOf, composeNotation, noteImageShown
      );
      noteApplyText(edit.text, edit.start, edit.end);
    }
    const notice = asTitle ? "" : noteHtmlLostNotice(read.lost);
    if (notice !== "") note.textContent = notice;
    return true;
  }

  /*
    ── 書式なしの貼り付け（Ctrl+Shift+V。作者の決定 2026-12-20。設計書6.69「書式のキー」） ──

    VS Code は WebView の Ctrl+Shift+V に貼り付けを割り当てていないので、待っていても何も起きない。
    画面はクリップボードを読めないため、右クリックの［貼り付け］と同じく拡張機能に読んでもらい、
    同じ道（takeClipboardText）で入れる。設定「キーの優先」には左右されない（書式のキーではなく、
    VS Code 側の動きも無い）
  */
  /** 頼んだときの選択と本文。頼んでいなければ null */
  var notePlainWanted = null;
  /** いまの面の選択（本文の中の位置。取れなければ null） */
  function notePlainAt() {
    const now = noteCaretNow();
    return now.start < 0 ? null : { start: now.start, end: now.end };
  }
  function notePlainPasteKeyDown(event) {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (!noteIsPlainPasteKey(event) || !noteKeyTarget(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat || refuseWhileReviewLocked()) return;
    handActs++;
    // 右傍線の入力欄には、その欄の受け口が入れる
    if (rlOn) rlPasteWanted = true;
    else notePlainWanted = { at: notePlainAt(), before: menuFaceText() };
    vscode.postMessage({ type: "clipboardRead" });
  }
  window.addEventListener("keydown", notePlainPasteKeyDown, true);

  /** 拡張機能が読んだ字を入れる */
  function notePlainTake(message) {
    const wanted = notePlainWanted;
    notePlainWanted = null;
    if (wanted === null) return;
    if (composing) {
      note.textContent = "変換の途中だったため、貼り付けていません";
      return;
    }
    let text = typeof message.text === "string" ? message.text : "";
    let at = wanted.at;
    // 傍点の語の中（押して開いたかたまり）：本文の中の位置は語の頭としか分からないので、いまのカーソルへ入れる
    if (composeOn && composeOpenChunks.length > 0 && text !== "" && menuFaceText() === wanted.before) {
      composeInsertPlain(text);
      return;
    }
    // 待つ間に本文が変わったら、いまの選択の後ろへ（takeClipboardText と同じ決まり）
    if (menuFaceText() !== wanted.before) {
      at = notePlainAt();
      if (at) at = { start: at.end, end: at.end };
    }
    if (composeOn && at && text !== "" && !reviewLocked) {
      const now = { text: menuFaceText(), start: at.start, end: at.end };
      const spot = notePasteSpot(now.text, now.start, now.end, memoClassesOf, composeNotation, noteImageShown, noteTitleFrom);
      if (spot === "title") text = noteOneLine(text);
      // 隠した記号に掛かる範囲は、先に自前で消す（Ctrl+V と同じ）
      menuRefocus(at);
      const edit = noteRangeNow("");
      if (edit !== null) {
        noteApplyText(edit.text, edit.start, edit.end);
        at = { start: edit.start, end: edit.end };
      }
    }
    menuPasteWanted = { at: at, before: menuFaceText() };
    takeClipboardText({ text: text });
  }

  document.addEventListener("selectionchange", function () {
    if (noteLeft === null || composing || noteLeftStays()) return;
    // 字が入って動いただけなら、上の受け口が直す（ここで捨てない）
    composeInvalidate();
    if (composeDomToNotation(compose) === noteLeft.text) noteLeft = null;
  });
  compose.addEventListener("blur", function () { noteLeft = null; });

  /**
   * 組み直した本文を、打った字と同じ道で送る。選択は start〜end へ。
   * @param quiet 真なら焦点も画面の流れも動かさない（作者がほかの所を打っている間に、画像の行を足すとき）。
   *   start が負なら、選択にも触らない
   */
  function noteApplyText(text, start, end, quiet) {
    noteLeft = null;
    // 改行・書式・貼り付けも作者の書き換え（input が来ない）。画像を待つ間のカーソルの扱いに使う
    notePicTouched();
    if (composeOn) {
      composeWantSelect = quiet && start < 0 ? null : { start: start, end: end };
      composeWantSelectShown = null;
      if (!quiet) compose.focus();
      composeApplyText(text);
      if (composeOn) {
        composeSend();
        composeRepaintMemos();
        composeScheduleHighlight();
      } else {
        // 組み直せずに打つ面へ戻った（composeApplyText の安全弁）。打つ面の本文で送る
        send();
      }
    } else {
      if (!quiet) write.focus();
      write.value = text;
      try { write.setSelectionRange(start, end); } catch (error) { /* 範囲外 */ }
      send();
    }
    // 組み直すだけでは面が流れない（Enter・貼り付け・書式のあと、カーソルが画面の外に残る）
    if (!quiet) noteKeepTypedInView();
  }

  /**
   * ボタンかキーを押した。**返事待ちの打った字の便が残っている間は頼まない**（脚本の面と同じ。
   * 返事待ちの便の返事は、入れた記法を戻しうる）。押した時点の本文と選択を控え、
   * 待つ間に本文が変わったら入れずに理由を出す
   */
  function noteFormatAsk(action, tries, pinned) {
    if (!noteCanEdit()) return;
    // 押したときだけ数える（待ち直しと、答えが届いたときは数えない。handActs の説明）
    if (!tries) handActs++;
    let at = pinned;
    if (!at) {
      at = noteCaretNow();
      // 抜けたばかりなら、カーソルは閉じの記号の後ろ（見た目は同じ所なので、DOM からは手前とも読める）
      if (noteLeftStays() && at.text === noteLeft.text) at = { text: at.text, start: noteLeft.to, end: noteLeft.to };
      if (at.start < 0) {
        note.textContent = "記法を入れる所にカーソルを置いてください";
        return;
      }
    }
    if (composeOn) composeSend();
    else send();
    const waited = typeof tries === "number" ? tries : 0;
    if (unconfirmed !== null) {
      if (waited >= 20) {
        note.textContent = "入力した文字がまだ原稿に入っていないため、記法は入れていません";
        return;
      }
      setTimeout(function () { noteFormatAsk(action, waited + 1, at); }, 100);
      return;
    }
    const now = noteCaretNow();
    if (now.text !== at.text) {
      note.textContent = "押す間に本文が変わったため、記法は入れていません";
      return;
    }
    noteAskSeq += 1;
    noteAsks[noteAskSeq] = { text: now.text };
    const ask = {
      type: "noteFormat",
      seq: noteAskSeq,
      action: action,
      text: now.text,
      start: at.start,
      end: at.end,
    };
    // 選ばずに押したときは、その行の隠している対を添える（抜けるか入るかを決める。core/noteSurface.ts）
    if (at.start === at.end) {
      const memo = memoClassesOf(now.text.split("\n"));
      ask.pairs = notePairsAt(now.text, at.start, memo, composeNotation, noteImageShown);
    }
    vscode.postMessage(ask);
  }

  function noteTakeFormatted(message) {
    const ask = noteAsks[message.seq];
    delete noteAsks[message.seq];
    if (!ask) return;
    if (ask.title) noteTitlePending = false;
    // 拡張機能が断った（題が空・合本など）。何も当てずに理由を出す
    if (typeof message.note === "string") {
      note.textContent = message.note;
      return;
    }
    if (typeof message.text !== "string") return;
    if (composing || unconfirmed !== null || noteCaretNow().text !== ask.text) {
      note.textContent = ask.title
        ? "入れる間に本文が変わったため、題は入れていません"
        : "入れる間に本文が変わったため、記法は入れていません";
      return;
    }
    // 題の欄は空けてから当てる（当てると焦点が本文へ移り、欄の blur でもう一度頼まないように）
    if (ask.title) noteTitleInput.value = "";
    noteApplyText(message.text, message.start, message.end);
    if (typeof message.leftFrom === "number") noteLeftKeep(message.text, message.leftFrom, message.start);
  }

  for (const button of noteBar.querySelectorAll("button.note-format")) {
    // 押しても面から焦点を取らない（取るとカーソルの位置が分からなくなる）
    button.addEventListener("mousedown", function (event) { event.preventDefault(); });
    button.addEventListener("click", function () {
      noteFormatAsk(button.getAttribute("data-note-format"), 0);
    });
  }

  /* noteFormatKeys:start */
  /*
    ── 書式のキー（作者の頼み 2026-12-20。設計書6.69「書式のキー」。表は core/noteKeys.ts） ──

    **窓（window）で、先に（capture）受ける。** 原稿エディターのキーの受け口（文書の capture）は
    Ctrl+Alt+字を止めずに本体（VS Code）へ渡すので、そこより先に見ないと Ctrl+Alt+2 などが取れない。

    当たったら**既定の動きと伝わりの両方を止める**。伝わりだけを止めると Chromium が書く面に自前の
    太字を入れようとし、既定だけを止めると VS Code の Ctrl+B（横の列の開け閉め）などへ渡る。
    押し続け（repeat）も止めるが、書き換えは押し始めの1回だけ（何度も付いたり外れたりしない）。

    効くのは本文を打つ所に焦点があるときだけ（探す欄・題の欄・扉絵の窓では、その欄の動きのまま）。
    変換中の打鍵は日本語入力のものなので、止めもしない
  */
  function noteKeyTarget(target) {
    if (rlOn) return !!target && target === rline;
    if (composeOn) return !!target && compose.contains(target);
    return target === write;
  }
  /** 設定「キーの優先」が VS Code か（拡張機能が update で送る。設計書6.69「書式のキー」） */
  var noteKeysToVsCode = false;
  /**
   * 設定を受け取る。VS Code を優先するときは、書式のキーを一切受けず（使えないと知らせるキーも）、
   * ボタンの表題からキーを外す（効かないキーを案内しない）。戻したら表題も戻す
   */
  function noteTakeKeyPriority(value) {
    noteKeysToVsCode = value === "vscode";
    for (const button of noteBar.querySelectorAll("button.note-format")) {
      const title = button.getAttribute("title") || button.getAttribute("data-note-title");
      if (!title) continue;
      button.setAttribute("data-note-title", title);
      if (noteKeysToVsCode) button.removeAttribute("title");
      else button.setAttribute("title", title);
    }
  }
  function noteFormatKeyDown(event) {
    if (noteKeysToVsCode) return;
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (!noteKeyTarget(event.target)) return;
    const typesText = keyAltGrText(String(event.key || ""), String(event.code || ""));
    const action = noteFormatKeyOf(event, typesText);
    if (action === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    if (action === "unusable") {
      note.textContent = NOTE_UNUSABLE_NOTICE;
      return;
    }
    // 校閲中・右傍線の欄では、ボタンと同じ理由を出して書き換えない（noteCanEdit）
    noteFormatAsk(action, 0);
  }
  window.addEventListener("keydown", noteFormatKeyDown, true);
  /* noteFormatKeys:end */

  /* noteIndentKeys:start */
  /*
    ── 箇条書きの段のキー（D0123。設計書6.69「箇条書きの階層」。当て方は core/noteKeys.ts の noteIndentStepOf） ──

    書式のキーと同じく窓の capture で受ける（VS Code の側の「行のインデント」へ渡さない）。
    **止めるのは、カーソルか選んだ範囲に項目があるときだけ**。ほかの行では今までどおり素通しにする。
    項目の行なら、動かせないとき（いちばん外を上げるなど）も打鍵は止める——通すと、Tab で焦点が面の外へ出る。
    設定「キーの優先」が VS Code のときは Ctrl+]・Ctrl+[ を受けない。Tab は VS Code と取り合うキーでは
    ないので、どちらの設定でも効く（Enter と同じ扱い）
  */
  function noteIndentKeyDown(event) {
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (rlOn || !noteKeyTarget(event.target)) return;
    const step = noteIndentStepOf(event);
    if (step === 0 || (noteKeysToVsCode && event.key !== "Tab")) return;
    const now = noteCaretNow();
    if (now.start < 0) return;
    const edit = noteIndentEdit(now.text, now.start, now.end, step, memoClassesOf, noteImageShown);
    if (edit === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat || !noteCanEdit()) return;
    handActs++;
    if (edit.text !== now.text) noteApplyText(edit.text, edit.start, edit.end);
  }
  window.addEventListener("keydown", noteIndentKeyDown, true);
  /* noteIndentKeys:end */

  /* ［貼り付け後］は［表示］の列の同じボタンを押す（開く・閉じるの道を1つにする） */
  notePvMirror.addEventListener("click", function () {
    notePvButton.click();
    const on = document.body.classList.contains("notepv");
    notePvMirror.classList.toggle("on", on);
    notePvMirror.setAttribute("aria-pressed", on ? "true" : "false");
  });
  notePvButton.addEventListener("click", function () {
    const on = document.body.classList.contains("notepv");
    notePvMirror.classList.toggle("on", on);
    notePvMirror.setAttribute("aria-pressed", on ? "true" : "false");
  });

  /* ── 書く面の見たまま：打ったあとの組み直し・カーソル・キー・画像（設計書6.69「書く面の見たまま編集」） ── */

  /**
   * 打ったあと（composeRepaintMemos）に、合わない行だけ組み直す。
   * **変換中は触らない**（DOM を変えると変換が壊れる）。組み直したらカーソルを
   * 記法の位置で戻す。組み直した全文が元と違えば、全文を組み直す（組めなければ
   * 今までどおり「書く」面へ戻る。composeApplyText の安全弁）。
   *
   * **行の入れ物と本文の行が対にならないとき（skipped）も、全文を組み直す。**
   * p の中の br（Shift+Enter は自前で受けるが、ほかの道で入ることがある）・複数行の貼り付け・
   * 全部消してから打った直下の字で起きる。
   * 放っておくと、見たままの印が本文に合わないまま残り、隠した入れ物へ
   * 入った字も見えないまま残る
   */
  function noteAfterRepaint(rows) {
    noteAfterRepaintRows(rows);
    noteImagePick();
    noteCardKeepCaret();
    // 題の行の有る無しで、頭の題の欄を出し入れする（変換中は触らない）
    if (!composing) noteTitleDress();
    // 行の class は決め終えた。ふつうの付け直しに進むと見たままの印が外れ、面が飛ぶ（noteRefreshRows の説明）
    return true;
  }

  /** 前に見たときの、カードの行の数（var で置く：初めの組み立てから呼ばれうる） */
  var noteCardCount = 0;
  function noteCardCountNow() {
    return compose.querySelectorAll("p.nl-card").length;
  }
  /**
   * 書いていてカードの行が増えたら、カーソルが画面の外へ押し出されていないかを見て、出ていれば戻す
   * （URL を含む何行かを貼ったときなど。カードの高さはいつも同じなので、題名や絵が届いたときは動かない）
   */
  function noteCardKeepCaret() {
    if (composing) return;
    const count = noteCardCountNow();
    const grew = count > noteCardCount;
    noteCardCount = count;
    if (!grew || !composeOn || document.activeElement !== compose) return;
    composeInvalidate();
    const at = composeSelectionNow();
    if (at) composeNudgeIntoView(at.end);
  }

  function noteAfterRepaintRows(rows) {
    if (!composeOn || composing) return;
    composeInvalidate();
    const notation = composeDomToNotation(compose);
    const at = composeSelectionNow();
    const result = noteRefreshRows(compose, rows, notation, document, composeNotation);
    if (result === "same") return;
    composeInvalidate();
    if (result !== "rebuilt" || composeDomToNotation(compose) !== notation) {
      vscode.postMessage({
        type: "log",
        text:
          result === "skipped"
            ? "原稿（note）：行の入れ物と本文の行が対にならないので、本文から全体を組み直します"
            : "原稿（note）：見たままの行を組み直せなかったので、本文から全体を組み直します",
      });
      composeWantSelect = at;
      composeWantSelectShown = null;
      composeApplyText(notation);
      return;
    }
    composeRestoreCaret(at);
  }

  /**
   * 打ったあと、カーソルが書く面の外にはみ出していれば、はみ出した分だけ流す。
   *
   * Enter で増えた行は組み直して差し替える（noteAfterRepaintRows）ので、ブラウザは打った所を
   * 見失い、画面の下の端で改行すると新しい行が隠れたままになる（2026-12-20）。
   * **打ったときだけ呼ぶ**：画像やカードが届いたときの付け直しで流すと、離れた所を読んでいる作者の画面が動く
   */
  function noteKeepTypedInView() {
    if (!composeOn || composing) return;
    const at = composeSelectionNow();
    if (at) composeNudgeIntoView(at.end);
  }

  /**
   * change の前後で、見ている所の画面の上の高さを変えない：カーソルが見えていればその行、
   * 見えていなければ、いちばん上に見えている行。
   * @param moved 前の本文の中の位置を、変わったあとの位置へ直す関数（本文が変わらないなら null）
   */
  function noteKeepSteady(change, moved) {
    const topAt = function (offset) {
      const measure = viewMeasure(viewFace());
      if (!measure) return null;
      try {
        const rect = measure.rectAt(offset);
        return rect ? { top: rect.top, scrollBy: measure.scrollBy } : null;
      } finally {
        measure.done();
      }
    };
    composeInvalidate();
    const held = viewHold();
    const before = held ? topAt(held.offset) : null;
    change();
    if (before === null) return;
    composeInvalidate();
    const after = topAt(moved === null ? held.offset : moved(held.offset));
    if (after !== null && after.top !== before.top) after.scrollBy(0, after.top - before.top);
  }

  /** いまのカーソルが隠した記号の中なら、外の境目へ移す */
  function noteKeepCaretVisible() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return;
    if (!selection.focusNode || !compose.contains(selection.focusNode)) return;
    const point = { node: selection.focusNode, offset: selection.focusOffset };
    if (!noteFixPoint(compose, point)) return;
    try {
      selection.collapse(point.node, point.offset);
    } catch (error) {
      /* 置けなければ諦める（本文は壊れない。打ったあとの組み直しで見た目は戻る） */
    }
  }

  /*
    矢印・クリック・組み直しのあとにカーソルが隠した記号の中へ入っていたら出す
    （composeEscapeAfterArrow と同じ考え。既定の動きは止めず、動いたあとで置き直す）。
    変換中と、マウスで引いて選んでいる間は触らない
  */
  document.addEventListener("selectionchange", function () {
    if (!composeOn || composing || composeMouseDown) return;
    noteKeepCaretVisible();
  });
  // 打つ直前にも見る（選択の知らせより先に打鍵が来ることがある）
  compose.addEventListener("beforeinput", function (event) {
    const kind = event.inputType || "";
    if (event.defaultPrevented || composing || kind === "insertCompositionText") return;
    // 選んだ範囲の上に打つ：隠した記号が関わるなら自前で置き換える
    if (kind === "insertText" && typeof event.data === "string") {
      const edit = noteRangeNow(event.data);
      if (edit !== null) {
        event.preventDefault();
        noteApplyText(edit.text, edit.start, edit.end);
        return;
      }
    }
    if (kind.indexOf("delete") === 0) noteDeleteAsked(event);
    if (kind.indexOf("insert") === 0) noteKeepCaretVisible();
  });
  /**
   * 語ごと・行の端まで消すキー（Ctrl+Backspace など）。消す範囲はブラウザに訊き、隠した記号が
   * 関わるなら自前で消す。1字消しと選んだ範囲は、下の打鍵の受け口が先に受ける
   */
  function noteDeleteAsked(event) {
    if (!composeOn || reviewLocked || rlOn || composeOpenChunks.length > 0 || !noteNearHidden()) return;
    const ranges = event.getTargetRanges ? event.getTargetRanges() : [];
    if (ranges.length === 0) return;
    const now = noteCaretNow();
    const atoms = composeCurrentAtoms();
    const a = composePointToOffset(atoms, ranges[0].startContainer, ranges[0].startOffset);
    const b = composePointToOffset(atoms, ranges[0].endContainer, ranges[0].endOffset);
    const edit = noteRangeEdit(now.text, Math.min(a, b), Math.max(a, b), null, memoClassesOf, composeNotation, noteImageShown);
    if (edit === null) return;
    event.preventDefault();
    noteApplyText(edit.text, edit.start, edit.end);
  }

  /*
    Enter・Backspace・Delete。隠した記号が関わるときだけ、本文を core/noteLines.ts の
    noteKeyEdit で作り、打った字と同じ道（noteApplyText）で送る。関わらないときは
    ブラウザに任せる（今までどおりの打ち心地と取り消し）。変換を確定する Enter は
    日本語入力のもの。校閲中・右傍線の入力欄では何もしない。
    段落の中の改行（Shift+Enter・Ctrl+Enter・Cmd+Enter）は、どの行でも noteBreakPress が受ける
  */
  function noteRouteOf(event) {
    return noteKeyRoute(event.key, {
      shift: event.shiftKey === true,
      ctrl: event.ctrlKey === true,
      alt: event.altKey === true,
      meta: event.metaKey === true,
    });
  }

  /**
   * 段落の中の改行（設計書6.69「改行の形」）。**打鍵はいつも止める**——止めないと、ブラウザが行の中に
   * 素の br を入れて見えている行と本文の行の数が合わなくなるか、VS Code の同じキーの割り当てへ渡る。
   * 入れられないときは理由を1行出す
   */
  function noteBreakPress(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!noteCanEdit()) return;
    // 傍点の語の中（押して開いたかたまり）：本文の中の位置が語の頭としか分からないので、入れない
    if (composeOn && composeOpenChunks.length > 0) {
      note.textContent = "傍点の語の中では、段落の中の改行は使えません";
      return;
    }
    const now = noteCaretNow();
    if (now.start < 0) return;
    const edit = noteKeyEdit("Break", now.text, now.start, now.end, memoClassesOf, composeNotation, noteImageShown);
    if (edit === null || edit.refused) {
      note.textContent = "この位置では、次の行の頭が別の書式になってしまうため、改行は入れていません";
      return;
    }
    handActs++;
    noteApplyText(edit.text, edit.start, edit.end);
  }
  // 打つ面（組んで書く面を開けなかったとき）でも、段落の中の改行は同じキーで入る
  write.addEventListener("keydown", function (event) {
    if (composeOn || composing || event.isComposing || event.keyCode === 229) return;
    if (noteRouteOf(event) === "Break") noteBreakPress(event);
  });

  compose.addEventListener("keydown", function (event) {
    if (!composeOn || composing || event.isComposing || event.keyCode === 229) return;
    const key = noteRouteOf(event);
    if (key === null) return;
    if (key === "Break") {
      noteBreakPress(event);
      return;
    }
    if (reviewLocked || rlOn) return;
    /*
      傍点の語の中（押して開いたかたまり）の1字消しは、かたまりの受け口（composeTypeIntoChunk）に任せる。
      ここから見える位置は語の頭なので、語の前の字を消してしまう
    */
    if (composeOpenChunks.length > 0) return;
    composeInvalidate();
    const at = composeSelectionNow();
    if (!at) return;
    const text = composeDomToNotation(compose);
    const edit = noteKeyEdit(key, text, at.start, at.end, memoClassesOf, composeNotation, noteImageShown);
    if (edit === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    handActs++;
    if (edit.text === text) {
      composeRestoreCaret({ start: edit.start, end: edit.end });
      return;
    }
    noteApplyText(edit.text, edit.start, edit.end);
  });

  /* 画像の縦横比を読む（読めたら画像の行を着せ直す。CSP の img-src の中だけ） */
  const noteImageLoading = {};
  function noteImageWant(uri) {
    if (noteImageRatios[uri] || noteImageLoading[uri]) return;
    noteImageLoading[uri] = true;
    const image = new Image();
    image.onload = function () {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        noteImageRatios[uri] = image.naturalWidth + " / " + image.naturalHeight;
        // 枠の高さが変わる。上のほうの画像で、打っている行・読んでいる行を動かさない
        noteKeepSteady(noteImageRedress, null);
      }
    };
    image.src = uri;
  }

  function noteImageRedress() {
    for (const row of compose.querySelectorAll("p.nl-image")) {
      noteImageDress(row, row.getAttribute("data-nl-image") || "");
    }
  }

  /**
   * 拡張機能が送る画像の場所（在り処 → 画面の場所。文字列だけ受け取る）。
   *
   * **届いた場所が変わったら、行を組み直す。** 届いていない画像の行は字のまま見せる決まりで、
   * update の本文は本体の受け取り（このリスナーより先）が組むので、開いた直後の行は
   * 「どれも届いていない」で組まれている。合わない行だけを組み直す道（noteAfterRepaint）を通す。
   * 変換中は触らない（打ち終えたあとの組み直しで追いつく）
   */
  function noteTakeImages(value) {
    if (!value || typeof value !== "object") return;
    const next = {};
    for (const key of Object.keys(value)) {
      if (typeof value[key] === "string") next[key] = value[key];
    }
    const changed = JSON.stringify(next) !== JSON.stringify(noteImageUris);
    noteImageUris = next;
    noteImageRedress();
    if (changed && composeOn && !composing) composeRepaintMemos();
  }

  /**
   * 拡張機能が送るカードの字と絵（core/noteSurface.ts の noteCardFace。［貼り付け後］と同じもの）。
   * 字はいまの本文のぶんが毎回まるごと、絵は新しく取れたものだけが届く。**外のサイトの字と絵なので、
   * 形を確かめてから使う**（絵は data: の base64 だけ。url("…") の中を閉じる字が入り込まない）。
   *
   * 変換中は DOM に触らず、打ち終えたあとの組み直し（composeRepaintMemos）で着せる
   */
  function noteTakeCards(message) {
    let changed = false;
    if (message.noteCards && typeof message.noteCards === "object") {
      const next = {};
      for (const url of Object.keys(message.noteCards)) {
        const face = message.noteCards[url];
        if (!face || typeof face.site !== "string" || typeof face.title !== "string") continue;
        const kind = face.kind === "x" || face.kind === "youtube" || face.kind === "note" ? face.kind : "other";
        next[url] = { kind: kind, site: face.site, title: face.title };
      }
      changed = JSON.stringify(next) !== JSON.stringify(noteCardFaces);
      noteCardFaces = next;
    }
    if (message.noteCardImages && typeof message.noteCardImages === "object") {
      for (const url of Object.keys(message.noteCardImages)) {
        const image = message.noteCardImages[url];
        if (typeof image !== "string" || !/^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/]+=*$/.test(image)) continue;
        noteCardImages[url] = image;
        changed = true;
      }
    }
    // 外から届いた本文で増えたカードは、書いて増えたのではない（読んでいる所からカーソルへ飛ばさない）
    if (!composing) noteCardCount = noteCardCountNow();
    if (changed && composeOn && !composing) composeRepaintMemos();
  }

  /** カードの所（行の字より下）を押したか。押した行の入れ物を返す */
  function noteCardAt(event) {
    const row = event.target && event.target.closest ? event.target.closest("p.nl-card") : null;
    if (!row || row.parentNode !== compose) return null;
    const bottom = row.getBoundingClientRect().bottom - parseFloat(getComputedStyle(row).paddingBottom);
    return event.clientY >= bottom ? row : null;
  }
  /*
    カードの所を押したら、その行の尻へカーソルを置く（画像の行と同じ）。ブラウザに任せると、押した横の
    位置に近い URL の途中へ入る。URL は開かない。変換中（押すと確定する）・Shift（範囲を伸ばす）は任せる
  */
  compose.addEventListener("mousedown", function (event) {
    if (event.button !== 0 || event.shiftKey || composing || !composeOn) return;
    const row = noteCardAt(event);
    if (row === null) return;
    event.preventDefault();
    compose.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(row);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });

  /* ── 書く面の頭：扉絵の枠と題の欄（設計書6.69「書く面の題と扉絵の場所」） ── */

  /*
    var で置く：打ったあとの組み直し（noteAfterRepaint）は、ここより前の初めの組み立てから
    呼ばれうる。const だとその時点で触ると止まる（まだ無ければ noteTitleDress が何もしない）
  */
  var noteHead = document.getElementById("noteHead");
  var noteCoverFrame = document.getElementById("noteCoverFrame");
  var noteCoverImg = document.getElementById("noteCoverImg");
  var noteCoverFrameEmpty = document.getElementById("noteCoverFrameEmpty");
  var noteTitleSlot = document.getElementById("noteTitleSlot");
  var noteTitleInput = document.getElementById("noteTitleInput");
  var noteTitleHintBox = document.getElementById("noteTitleHint");
  /** 題の欄の頼みの返事を待っているか（待つ間に blur でもう一度頼まない） */
  var noteTitlePending = false;

  /*
    頭は #surface の中へ移し、書く面の上に重ねる（#compose の直下には置けない。行の入れ物と
    本文の行が対にならなくなる）。書く面の上の余白を頭の高さだけ空け、書く面と一緒に流す
  */
  document.getElementById("surface").appendChild(noteHead);
  function noteHeadMeasure() {
    const height = noteHead.offsetHeight;
    document.body.style.setProperty("--note-head-h", (height > 0 ? height + 8 : 24) + "px");
  }
  function noteHeadFollow() {
    noteHead.style.transform = "translateY(" + (-compose.scrollTop) + "px)";
  }
  compose.addEventListener("scroll", noteHeadFollow);
  /*
    頭は書く面の兄弟なので、頭の上でホイールを回しても書く面は流れない。書く面へ渡す
    （扉絵があると上の3分の1ほどが効かなくなる）
  */
  noteHead.addEventListener("wheel", function (event) {
    if (event.ctrlKey) return;
    compose.scrollTop += event.deltaY;
    event.preventDefault();
  }, { passive: false });
  if (typeof ResizeObserver === "function") new ResizeObserver(noteHeadMeasure).observe(noteHead);
  noteHeadMeasure();

  /** 枠を押すと上の列の［扉絵］と同じ窓を開く（道を1つにする。編集者モードでは押せない） */
  noteCoverFrame.addEventListener("click", function () {
    const open = document.getElementById("noteCoverOpen");
    if (!open || open.hidden || noteCoverFrame.disabled) return;
    open.click();
  });

  /** 枠の絵（拡張機能が送る画面の場所。空なら「＋ 扉絵」の空の枠） */
  function noteCoverShow(uri) {
    if (uri === "") {
      noteCoverImg.hidden = true;
      noteCoverImg.removeAttribute("src");
      noteCoverFrameEmpty.hidden = false;
      noteCoverFrame.classList.remove("has");
      return;
    }
    if (noteCoverImg.getAttribute("src") !== uri) noteCoverImg.setAttribute("src", uri);
    noteCoverImg.hidden = false;
    noteCoverFrameEmpty.hidden = true;
    noteCoverFrame.classList.add("has");
  }

  /**
   * 題の行の有る無しで、頭の題の欄を出し入れし、題の行に代わりの題の知らせを持たせる。
   * 題の行があれば、それが大きな題の欄（本文の1行目のまま）。無いときだけ本文の外の欄を出す
   */
  function noteTitleDress() {
    if (!noteTitleSlot || !noteTitleHintBox) return;
    const rows = compose.querySelectorAll("p.nl-title");
    for (const row of rows) {
      if (row.getAttribute("data-nl-hint") !== noteTitleHint) row.setAttribute("data-nl-hint", noteTitleHint);
    }
    const want = rows.length === 0 && noteTitleFrom >= 0;
    noteTitleSlot.hidden = !want;
    noteTitleHintBox.textContent = noteTitleHint;
    noteTitleHintBox.hidden = !want || noteTitleHint === "";
    noteHeadMeasure();
  }

  /**
   * 題の欄に打った字を、本文の頭の「# 題」の行として足す（拡張機能に訊き、返った全文を打った字と
   * 同じ道で当てる。記法のボタンと同じ守り：変換中・返事待ちの便・待つ間に本文が変わったら当てない）
   */
  function noteTitleAsk(tries) {
    const title = noteTitleInput.value.trim();
    if (title === "" || noteTitlePending) return;
    if (!noteCanEdit()) return;
    if (composeOn) composeSend();
    else send();
    const waited = typeof tries === "number" ? tries : 0;
    if (unconfirmed !== null) {
      if (waited >= 20) {
        note.textContent = "入力した文字がまだ原稿に入っていないため、題は入れていません";
        return;
      }
      setTimeout(function () { noteTitleAsk(waited + 1); }, 100);
      return;
    }
    const now = noteCaretNow();
    noteTitlePending = true;
    noteAskSeq += 1;
    noteAsks[noteAskSeq] = { text: now.text, title: true };
    vscode.postMessage({ type: "noteTitle", seq: noteAskSeq, text: now.text, title: title });
  }

  noteTitleInput.addEventListener("keydown", function (event) {
    /*
      Enter だけ原稿エディターのキーの受け口へ渡さない（本文に改行を入れない）。ほかのキー
      （Ctrl+S など）は止めない。変換を確定する Enter は日本語入力のもの
    */
    if (event.key !== "Enter") return;
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    noteTitleAsk(0);
  });
  noteTitleInput.addEventListener("blur", function () {
    noteTitleAsk(0);
  });

  window.addEventListener("message", function (event) {
    const message = event.data;
    if (!message || typeof message.type !== "string") return;
    if (message.type === "noteFormatted") noteTakeFormatted(message);
    if (message.type === "clipboardText") notePlainTake(message);
    if (message.type === "update" && message.noteImages) noteTakeImages(message.noteImages);
    if (message.type === "update" || message.type === "noteCards") noteTakeCards(message);
    if (message.type === "update") noteTakeHead(message);
    if (message.type === "update" && typeof message.noteKeyPriority === "string") {
      noteTakeKeyPriority(message.noteKeyPriority);
    }
    if (message.type === "update" && typeof message.undoCaret === "number") noteRevealUndone();
  });

  /**
   * 取り消し・やり直しで戻した所を見せる、2回目（revealUndone の続き）。画像の行は、画像の場所が届いてから
   * 絵の高さに広がるので、広がったあとでもう一度見る。カーソルのある絵は、絵の全部を見せる
   */
  function noteRevealUndone() {
    const row = noteImageRowNow();
    if (row === null || composing) {
      revealUndone();
      return;
    }
    const off = offRect(compose, row.getBoundingClientRect());
    if (off.top !== 0) compose.scrollTop += off.top;
  }

  /** update の便の、扉絵の枠と題の欄の手がかり（文字列と数だけ受け取る） */
  function noteTakeHead(message) {
    if (typeof message.noteCover === "string") noteCoverShow(message.noteCover);
    if (typeof message.editorMode === "boolean") noteCoverFrame.disabled = message.editorMode;
    const slot = message.noteTitle;
    if (slot && typeof slot === "object") {
      const from = typeof slot.from === "number" && Number.isInteger(slot.from) ? slot.from : 0;
      const hint = typeof slot.hint === "string" ? slot.hint : "";
      const changed = from !== noteTitleFrom;
      noteTitleFrom = from;
      noteTitleHint = hint;
      // 探し始める行が変わったら（頭書きを足した・消した）、題の行の見分けを組み直す
      if (changed && composeOn && !composing) composeRepaintMemos();
    }
    if (!composing) noteTitleDress();
  }
`;

/** 画面の台本（書式のキーの表と貼り付けの直しを頭に、扉絵の窓と画像を入れる口の台本を末尾に足す） */
export const NOTE_SURFACE_SOURCE =
  NOTE_KEYS_SOURCE + NOTE_HTML_SOURCE + SURFACE_BODY + NOTE_COVER_SOURCE + NOTE_IMAGE_SOURCE;
