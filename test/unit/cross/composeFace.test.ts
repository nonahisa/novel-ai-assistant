import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import {
  NOTATION_PATTERN,
  NOTATION_RULES,
  SITE_NOTATION_PATTERN,
  collectTermSpans,
} from "../../../src/core/manuscriptRender";
// 用語の位置は**製品と同じ道**で作る（写した位置で測ると、実機で外れる）
import { TermIndex, type TermEntry } from "../../../src/core/termIndex";
// 面が送る位置が、拡張機能側の判定に当たるかを同じ本文で確かめる
import { findRubyAt } from "../../../src/core/ruby";
import { SCRIPT_LAYOUT_CSS } from "../../../src/core/scriptLines";
import { memoMarkersOf, type MemoMarkers } from "../../../src/core/memoMarkers";
import { MEMO_MARKER_SAMPLES } from "../support/memoMarkerSamples";
import {
  DEFAULT_MEMO_MARKERS,
  scanMemoLines,
  stripMemoMark,
  MEMO_TAG_CLASS_MAP,
  memoTagClass,
  parseMemos,
} from "../../../src/core/sceneMemo";

/**
 * 組んで書く面（設計書6.34）。
 *
 * この面でいちばん危ないのは **DOM→記法の直列化**である。1文字でもずれた
 * まま打つと、**壊れた本文が文書へ入る**。そこで、
 *
 * 1. `記法→DOM→記法` が元と**完全に一致する**こと（往復）
 * 2. contenteditable が作る揺れ（&nbsp;・入れ物の違い・詰め物の br）を
 *    正しく畳むこと
 * 3. 位置の対応（記法のオフセット ↔ DOMの位置）が往復すること
 *
 * を、**実際に画面へ渡る関数そのもの**で確かめる。
 *
 * ## 画面のJSを、画面の外から動かす
 *
 * 画面のJSは webview のテンプレート文字列の中にしか無い（`src/core` へ
 * 写すと、**片方だけが直る日が必ず来る**）。そこで、配られるHTMLから
 * 印（`compose:start` 〜 `compose:end`）の間を切り出し、`new Function` で
 * 動かす——**試しているのは、そのまま画面へ渡る本物**である。
 *
 * DOMの実装はこの環境に無いので、**組み立てに使う document を差し替える**
 * （画面側の関数は `doc` を引数で受け取るように書いてある）。
 */

const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
const code = html.slice(html.indexOf("<script"));

const source = code.slice(
  code.indexOf("/* compose:start */"),
  code.indexOf("/* compose:end */")
);

/* ── 偽の document ─────────────────────────────── */

interface FakeNode {
  nodeType: number;
  nodeName: string;
  nodeValue?: string;
  childNodes: FakeNode[];
  attributes?: Record<string, string>;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  appendChild?(child: FakeNode): FakeNode;
  /** CSSOM で入れた style（ダッシュの詰め。CSP が style 属性を許さないため） */
  style?: {
    props: Record<string, string>;
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
}

function element(
  name: string,
  children: FakeNode[] = [],
  attributes: Record<string, string> = {}
): FakeNode {
  const node: FakeNode = {
    nodeType: 1,
    // 本物の HTML 文書では大文字で返る。同じにしておく
    nodeName: name.toUpperCase(),
    childNodes: children.slice(),
    attributes: { ...attributes },
    getAttribute(key: string) {
      const found = node.attributes as Record<string, string>;
      return Object.prototype.hasOwnProperty.call(found, key)
        ? found[key]
        : null;
    },
    setAttribute(key: string, value: string) {
      (node.attributes as Record<string, string>)[key] = value;
    },
    removeAttribute(key: string) {
      delete (node.attributes as Record<string, string>)[key];
    },
    appendChild(child: FakeNode) {
      node.childNodes.push(child);
      return child;
    },
    style: {
      props: {},
      setProperty(key: string, value: string) {
        (node.style as { props: Record<string, string> }).props[key] = value;
      },
      removeProperty(key: string) {
        delete (node.style as { props: Record<string, string> }).props[key];
      },
    },
  };
  return node;
}

function text(value: string): FakeNode {
  return { nodeType: 3, nodeName: "#text", nodeValue: value, childNodes: [] };
}

function fragment(children: FakeNode[] = []): FakeNode {
  const node: FakeNode = {
    nodeType: 11,
    nodeName: "#document-fragment",
    childNodes: children.slice(),
    appendChild(child: FakeNode) {
      node.childNodes.push(child);
      return child;
    },
  };
  return node;
}

/**
 * 偽の節点に、本物の DOM と同じ compareDocumentPosition を付ける（並びの前後と、入れ子）。
 * 返す値は DOM の決まりのとおり（1 別の木・2 前・4 後ろ・8 含む・16 含まれる）
 */
function withOrder(root: FakeNode): FakeNode {
  const span = new Map<FakeNode, [number, number]>();
  let at = 0;
  const walk = (node: FakeNode): void => {
    const from = at++;
    node.childNodes.forEach(walk);
    span.set(node, [from, at]);
  };
  walk(root);
  for (const [node, [from, to]] of span) {
    Object.assign(node, {
      compareDocumentPosition(other: FakeNode): number {
        if (other === node) return 0;
        const found = span.get(other);
        if (!found) return 1;
        if (found[0] < from) return found[1] >= to ? 10 : 2;
        return found[1] <= to ? 20 : 4;
      },
    });
  }
  return root;
}

const fakeDoc = {
  createElement: (name: string) => element(name),
  createTextNode: (value: string) => text(value),
  createDocumentFragment: () => fragment(),
};

/* ── 切り出した本物の関数 ───────────────────── */

interface ComposeAtom {
  kind: "text" | "chunk" | "break";
  node: FakeNode;
  parent: FakeNode;
  index: number;
  text: string;
  start: number;
  end: number;
}

interface ComposePart {
  kind: "text" | "ruby" | "emphasis";
  src: string;
  base: string;
  reading: string;
}

/** 記法のモード（.md は curly、.txt は site。設計書6.12） */
type Mode = "curly" | "site";

interface ComposeApi {
  composeParts(line: string, mode?: Mode): ComposePart[];
  composePartsToNotation(parts: ComposePart[]): string;
  composeNormalizeText(value: string): string;
  composeNormalizeNewlines(value: string): string;
  composeBuildLine(line: string, doc: unknown, mode?: Mode): FakeNode;
  composeBuildFragment(value: string, doc: unknown, mode?: Mode): FakeNode;
  composeAtoms(root: FakeNode): ComposeAtom[];
  composeDomToNotation(root: FakeNode): string;
  composeOffsetToPoint(
    atoms: ComposeAtom[],
    offset: number
  ): { node: FakeNode; offset: number } | null;
  composePointToOffset(
    atoms: ComposeAtom[],
    node: FakeNode,
    offset: number
  ): number;
  composeSelectionHasChunk(
    atoms: ComposeAtom[],
    start: number,
    end: number
  ): boolean;
  composeSelectionChunks(
    atoms: ComposeAtom[],
    start: number,
    end: number
  ): ComposeAtom[];
  composeChunkIsRuby(atom: ComposeAtom): boolean;
  /** かたまりの中の用語（作者の実機報告、2026-09-21） */
  composeChunkAt(atoms: ComposeAtom[], offset: number | null): ComposeAtom | null;
  composeChunkBaseNode(atom: ComposeAtom): FakeNode | null;
  composeChunkBaseRange(atom: ComposeAtom): { start: number; end: number };
  composeChunkCovering(
    atoms: ComposeAtom[],
    span: { start: number; end: number }
  ): ComposeAtom | null;
  composeSpanPoints(
    atoms: ComposeAtom[],
    span: { start: number; end: number }
  ): {
    head: { node: FakeNode; offset: number };
    tail: { node: FakeNode; offset: number };
  } | null;
  composeTermForOffset(
    atoms: ComposeAtom[] | null,
    offset: number | null,
    spans: MenuSpan[]
  ): MenuSpan | null;
  pickMenuTerm(
    clickOffset: number | null,
    selection: { start: number; end: number } | null,
    spans: MenuSpan[],
    atoms?: ComposeAtom[]
  ): MenuSpan | null;
  /** 自前のクリップボードの形の名前（記法をそのまま載せる箱） */
  COMPOSE_NOTATION_FLAVOR: string;
  /** 写すときの3つの形（設計書6.12.8。0.74.12） */
  composeCopyPayloads(
    notation: string,
    mode?: Mode,
    emphasis?: "kakuyomu" | "narou"
  ): { plain: string; html: string; notation: string };
  /** 貼り付けで使う文字列を選ぶ（自前の形を先に読む） */
  composePastePick(data: {
    getData(flavor: string): string;
  } | null): string;
  /** シーンメモ（設計書6.40.3） */
  memoIsLine(line: string): boolean;
  memoPartsOf(line: string): { tag: string; text: string };
  memoClassFor(line: string): string;
  memoScanLines(lines: string[], markers: MemoMarkers): { memo: boolean[]; blocks: unknown[]; unclosedLine: number | null };
  memoStripMark(line: string, markers: MemoMarkers): string;
  setMemoMarkers(markers: MemoMarkers): void;
  /** 字を揃えるための印が、規則から外れたか（作者の実機報告、2026-09-21） */
  composeMarkIsStale(name: string, value: string): boolean;
  /** 印が占める範囲（作者の実機報告、2026-09-22。設計書6.34.5） */
  composeMarkRangeOf(
    atoms: ComposeAtom[],
    node: FakeNode
  ): { start: number; end: number } | null;
  /** 矢印で印の中へ入ったカーソルを、どちら側へ出すか */
  composeEscapeAfterArrow(
    atoms: ComposeAtom[],
    at: {
      node: FakeNode;
      offset: number;
      before: number | null;
      key: string;
      vertical?: boolean;
    }
  ): "before" | "after" | null;
  /** 字の見張り（作者の実機報告、2026-10-01） */
  composeShownPlainText(root: FakeNode): string;
  composePlainMismatch(
    root: FakeNode,
    notation: string,
    mode?: Mode
  ): { shown: string; shownCount: number; builtCount: number } | null;
}

/** 用語の位置（`collectTermSpans` が渡してくるもののうち、判定が見る分だけ） */
interface MenuSpan {
  start: number;
  end: number;
  id: string;
}

const api = new Function(
  source +
    "\nreturn { composeParts, composePartsToNotation, composeNormalizeText," +
    " composeNormalizeNewlines, composeBuildLine, composeBuildFragment," +
    " composeAtoms, composeDomToNotation, composeOffsetToPoint," +
    " composePointToOffset, composeSelectionHasChunk, composeSelectionChunks," +
    " composeChunkIsRuby, composeChunkAt, composeChunkBaseNode," +
    " composeChunkBaseRange, composeChunkCovering, composeSpanPoints," +
    " composeTermForOffset, pickMenuTerm," +
    " composeCopyPayloads, composePastePick, COMPOSE_NOTATION_FLAVOR," +
    " memoIsLine, memoPartsOf, memoClassFor, memoScanLines, memoStripMark, composeMarkIsStale," +
    " setMemoMarkers: function (m) { MEMO_MARKERS = m; }," +
    " composeMarkRangeOf, composeEscapeAfterArrow," +
    " composeShownPlainText, composePlainMismatch };"
)() as ComposeApi;

/**
 * Mac で組んだ画面（続くダッシュを詰める。設計書6.34.5）の組み立て。
 * 既定の HTML（上の api）は詰めない側——Windows・Linux・ブラウザ版
 */
const tightSource = (() => {
  const tightHtml = buildManuscriptEditorHtml("NONCE123", "vscode-resource:", undefined, {
    tightenDashes: true,
  });
  const tightCode = tightHtml.slice(tightHtml.indexOf("<script"));
  return tightCode.slice(tightCode.indexOf("/* compose:start */"), tightCode.indexOf("/* compose:end */"));
})();
const tightApi = new Function(
  tightSource + "\nreturn { composeBuildFragment, composeDomToNotation };"
)() as Pick<ComposeApi, "composeBuildFragment" | "composeDomToNotation">;

/** 記法から組み立てたDOM（偽。Mac の組み方） */
function buildTight(value: string): FakeNode {
  return tightApi.composeBuildFragment(value, fakeDoc);
}

/** 記法から組み立てたDOM（偽） */
function build(value: string, mode?: Mode): FakeNode {
  return api.composeBuildFragment(value, fakeDoc, mode);
}

/** 記法→DOM→記法 */
function round(value: string, mode?: Mode): string {
  return api.composeDomToNotation(build(value, mode));
}

describe("切り出し", () => {
  it("印で挟んであり、切り出せる", () => {
    expect(source).toContain("function composeParts(");
    expect(source).toContain("function composeDomToNotation(");
  });

  /**
   * **記法の定義は core/manuscriptRender.ts の1つだけ。** 画面側へは
   * その文字列がそのまま埋め込まれる（写しを置くと片方だけが直る）。
   *
   * **モードのぶんだけ見張る。** `.txt`（投稿サイトの記法）を足したとき、
   * 片方の埋め込みを忘れると、その原稿だけ記法が生のまま出る。
   */
  it("記法の定義は、読む面と同じものが埋め込まれている", () => {
    expect(source).toContain(JSON.stringify(NOTATION_PATTERN));
    expect(source).toContain(JSON.stringify(SITE_NOTATION_PATTERN));
    // 捕獲の番号まで含めて、丸ごと同じものが渡っている
    expect(source).toContain(JSON.stringify(NOTATION_RULES));
  });

  /**
   * シーンメモの記法も、**定義は core/sceneMemo.ts の1つだけ**である
   * （設計書6.40）。画面側に写しを置くと、拡張機能側と画面側で
   * 「どれがメモか」が食い違う日が来る。
   */
  it("シーンメモの記法とタグの表も、写しではなく埋め込まれている", () => {
    expect(source).toContain(JSON.stringify(DEFAULT_MEMO_MARKERS));
    expect(source).toContain(JSON.stringify(MEMO_TAG_CLASS_MAP));
  });
});

/**
 * **この作品でいちばん重い決まりは「作者の原稿を壊さない」である。**
 * 組んで書く面は、打つたびに DOM から本文を作り直して文書へ返す。
 * 往復が一致しなければ、打っただけで本文が書き換わる。
 */
/**
 * ダッシュに使われる2つの文字。
 *
 * **見た目でも編集画面でも見分けが付かない**ので、符号から作る
 * （直に書くと、試験が何を試しているのか誰にも分からなくなる）。
 */
/** 欧文のダッシュ（U+2014 EM DASH） */
const DASH_EM = String.fromCodePoint(0x2014);
/** 和文のダッシュ（U+2015 HORIZONTAL BAR） */
const DASH_BAR = String.fromCodePoint(0x2015);

describe("記法→DOM→記法 が完全に一致する", () => {
  const cases = [
    "",
    "あ",
    "あいうえお",
    "\n",
    "\n\n",
    "あ\nい",
    "あ\n\nい",
    "\nあ",
    "あ\n",
    "あ\n\n\nい",
    "{漢字|かんじ}",
    "あ{漢字|かんじ}い",
    "{漢字|かんじ}あ",
    "あ{漢字|かんじ}",
    "{漢字|かんじ}{名前|なまえ}",
    "{{強調}}",
    "あ{{強調}}い",
    "{{強調}}{{再度}}",
    "{漢字|かんじ}と{{強調}}",
    "{{強調}}と{漢字|かんじ}",
    // 読み仮名が空。**記法のまま平文で残す**（書きかけを消さない）
    "{漢字|}",
    "あ{漢字|}い",
    "{漢字| }",
    // 記法に見えるが、規則に当たらないもの
    "{a|",
    "|}",
    "}{",
    "{a|b|c}",
    "{{a}",
    "{ }",
    "{}",
    "{{}}",
    "波{括弧|かっこ}は{",
    // 傍点はルビの規則にも当たる。先に見ていないと化ける
    "{{a|b}}",
    // 空白・全角空白・タブ
    "　あ",
    "あ  い",
    "あ\tい",
    "あ 　\nい",
    // 実データに近い形
    "「{灯|あかり}」と、{{はっきり}}言った。\n\n　だが返事は無い。",
    "第一話\n\n　{白瀬|しらせ}{澪|みお}は{{ただ}}立っていた。\n",
    "…………",
    "──{彼女|かのじょ}は、",
    /*
      三点リーダは「…」1文字ずつのかたまりになる（作者の依頼、2026-08-28）。
      **かたまりにした以上、往復が崩れれば本文が壊れる。** 前後・連続・
      ルビとの並び・行頭行末を並べる
    */
    "…",
    "……",
    "あ…",
    "…あ",
    "あ…い",
    "あ……い",
    "…\n…",
    "…{漢字|かんじ}…",
    "{{強調}}…",
    "「そう……」と{彼女|かのじょ}は言った。\n\n　……返事は無い。",
    /*
      ダッシュも1文字ずつのかたまりになる（作者の実機報告、2026-08-29）。
      **入っていた字をそのまま戻すこと**が肝心で、ここで字を揃えてしまうと
      **打っただけで本文が書き換わる。** 欧文（U+2014）と和文（U+2015）が
      混ざった並びを必ず含める——作者の原稿で実際に混ざっていた形である。
    */
    DASH_EM,
    DASH_BAR,
    DASH_BAR + DASH_BAR,
    DASH_EM + DASH_BAR,
    DASH_BAR + DASH_EM,
    "あ" + DASH_BAR + "い",
    "主従の悪だくみが始まった" + DASH_EM + DASH_BAR,
    DASH_BAR + "{彼女|かのじょ}は、",
    DASH_BAR + "\n" + DASH_EM,
    "…" + DASH_BAR + "…",
    /*
      縦中横の半角数字も素の span で包む（作者の依頼、2026-09-12）。
      **包むのは1〜2文字だけ**なので、包む・包まないの境目（2文字と3文字）と、
      ルビ・三点リーダ・行頭行末との並びを揃えて確かめる。**ここが崩れると、
      数字を含む行を開いて打っただけで本文が書き換わる。**
    */
    "3",
    "12",
    "123",
    "3月5日",
    "2026年",
    "12月",
    "F5",
    "A-13",
    "第1話",
    "1\n2",
    "1{漢字|かんじ}2",
    "{{強調}}12",
    "…12…",
    "あ1い22う333え",
    "　2026年3月5日、12時。",
  ];

  it("すべての場合で、1文字も変わらない", () => {
    for (const value of cases) {
      expect(round(value), JSON.stringify(value)).toBe(value);
    }
  });

  /** 行の数（＝改行の数）も変わらない */
  it("行の数が変わらない", () => {
    for (const value of cases) {
      expect(round(value).split("\n")).toHaveLength(value.split("\n").length);
    }
  });

  /**
   * **U+00A0（&nbsp;）が入っている原稿は、往復が一致しない。**
   * ここは安全弁が「入らない」と判断するところである（黙って直さない）。
   */
  it("扱えない文字（U+00A0）は、一致しないと分かる", () => {
    expect(round("あ い")).not.toBe("あ い");
    expect(round("あ い")).toBe("あ い");
  });
});

/**
 * `.txt` の原稿（投稿サイトの記法。設計書6.12）。
 *
 * **`.txt` は投稿サイトから持ってきた形をそのまま保つ**決まりで、この面から
 * ルビを振ることはできない（拡張機能側が断る）。それでも**打つたびに本文を
 * 作り直す**のはこの面の作りそのものなので、往復が一致しなければ、
 * ルビを振らなくても**本文が書き換わる**。curly と同じだけ並べて確かめる。
 *
 * **`fromSiteNotation`（波括弧の記法への変換）は、この経路では絶対に
 * 呼ばない。** 変換した文字列を data-src に入れると、直列化した時点で
 * 原稿が別の記法へ書き換わる。
 */
describe("投稿サイトの記法でも、記法→DOM→記法 が完全に一致する", () => {
  const cases = [
    "",
    "あ",
    "\n",
    "あ\nい",
    // 縦線ありのルビ
    "｜漢字《かんじ》",
    "あ｜漢字《かんじ》い",
    "｜漢字《かんじ》あ",
    "あ｜漢字《かんじ》",
    "｜漢字《かんじ》｜名前《なまえ》",
    // 半角の縦線も通る（どのサイトも両方を受ける）
    "半角|漢字《かんじ》",
    // 縦線なしのルビ（漢字の直後だけ）
    "漢字《かんじ》",
    "あ漢字《かんじ》い",
    "漢字《かんじ》名前《なまえ》",
    "漢字《かんじ》｜名前《なまえ》",
    // 傍点（カクヨム・ネオページ）
    "《《強調》》",
    "あ《《強調》》い",
    "《《強調》》《《再度》》",
    "｜漢字《かんじ》と《《強調》》",
    "《《強調》》と漢字《かんじ》",
    // **漢字の直後の傍点。** ルビとして読むと親文字「彼」・読み「《強調」に化ける
    "彼《《強調》》",
    "｜彼《《強調》》",
    // 読み仮名が空。**記法のまま平文で残す**（書きかけを消さない）
    "｜漢字《》",
    "漢字《》",
    "｜漢字《 》",
    // 記法に見えるが、規則に当たらないもの
    "《》",
    "｜《》",
    "《序章》がはじまる",
    "｜",
    "《",
    "》《",
    "あ》》",
    // 閉じ忘れ
    "｜漢字《かん",
    "《《あ》",
    "《《あ",
    "漢字《かんじ",
    // 傍点の中の《》らしきもの
    "《《強調》》》",
    "《《《強調》》",
    // なろう・アルファポリスの、ルビで代用する傍点（ルビとして組まれる）
    "｜強調《・・》",
    // 空白・全角空白・タブ
    "　あ",
    "あ  い",
    "あ\tい",
    // 三点リーダ・縦中横との混在（どちらも素の span になる経路）
    "…｜漢字《かんじ》…",
    "3月12日、｜第一話《だいいちわ》",
    "2026年は123日",
    "そう……と彼女《かのじょ》は言った",
    "《《ただ》》……",
    // 実データに近い形（カクヨム）
    "「｜灯《あかり》」と、《《はっきり》》言った。\n\n　だが返事は無い。",
    "第一話\n\n　｜白瀬《しらせ》｜澪《みお》は《《ただ》》立っていた。\n",
    "　その日、彼女《かのじょ》は｜図書塔《としょとう》へ向かった。\n" +
      "　《《誰も》》知らない道を、｜灯《あかり》だけが知っていた。",
  ];

  it("すべての場合で、1文字も変わらない", () => {
    for (const value of cases) {
      expect(round(value, "site"), JSON.stringify(value)).toBe(value);
    }
  });

  it("行の数が変わらない", () => {
    for (const value of cases) {
      expect(round(value, "site").split("\n")).toHaveLength(
        value.split("\n").length
      );
    }
  });

  /**
   * **モードは混ぜない**（設計書6.12）。`.txt` でルビを振ることはできない
   * ので、`.txt` の中の波括弧を記法として畳むと、**外せない印**になる。
   */
  it("モードを取り違えない", () => {
    // .txt の中の波括弧は平文（かたまりを1つも作らない）
    const site = api.composeAtoms(build("{漢字|かんじ}と{{強調}}", "site"));
    expect(site.filter((atom) => atom.kind === "chunk")).toEqual([]);
    expect(round("{漢字|かんじ}と{{強調}}", "site")).toBe(
      "{漢字|かんじ}と{{強調}}"
    );

    // .md の中の《》は平文
    const curly = api.composeAtoms(build("｜漢字《かんじ》と《《強調》》"));
    expect(curly.filter((atom) => atom.kind === "chunk")).toEqual([]);
    expect(round("｜漢字《かんじ》と《《強調》》")).toBe(
      "｜漢字《かんじ》と《《強調》》"
    );
  });

  /** 知らないモードでも、本文を壊さない側（今までの記法）へ倒す */
  it("モードを渡さなければ、いままでの記法で組む", () => {
    expect(round("{漢字|かんじ}")).toBe("{漢字|かんじ}");
    expect(api.composeParts("{漢字|かんじ}")[0].kind).toBe("ruby");
  });
});

describe("投稿サイトの記法の部品とDOM", () => {
  /** **かたまりが持つのは、記法そのもの**（縦線を含む） */
  it("縦線ありのルビは、縦線ごと1つのかたまりになる", () => {
    const parts = api.composeParts("あ｜漢字《かんじ》", "site");
    expect(parts).toHaveLength(2);
    expect(parts[1]).toEqual({
      kind: "ruby",
      src: "｜漢字《かんじ》",
      base: "漢字",
      reading: "かんじ",
    });
  });

  it("縦線なしのルビも、同じ形の部品になる", () => {
    expect(api.composeParts("漢字《かんじ》", "site")[0]).toEqual({
      kind: "ruby",
      src: "漢字《かんじ》",
      base: "漢字",
      reading: "かんじ",
    });
  });

  it("傍点は中の文字だけを持つ", () => {
    expect(api.composeParts("《《強調》》", "site")[0]).toEqual({
      kind: "emphasis",
      src: "《《強調》》",
      base: "強調",
      reading: "",
    });
  });

  it("読みの無いルビは平文（記法のまま）", () => {
    expect(api.composeParts("｜漢字《》", "site")).toEqual([
      { kind: "text", src: "｜漢字《》", base: "｜漢字《》", reading: "" },
    ]);
  });

  it("部品を並べ直すと元の行になる", () => {
    for (const line of [
      "あ｜漢字《かんじ》い《《強調》》う",
      "漢字《》のこり",
      "ただの文",
      "",
    ]) {
      expect(api.composePartsToNotation(api.composeParts(line, "site"))).toBe(
        line
      );
    }
  });

  /** 出す形は `.md` と同じ（同じ本文が面によって違って見えないこと） */
  it("ルビ・傍点は編集不可のかたまりで、記法そのものを持つ", () => {
    const line = build("あ｜漢字《かんじ》い《《強調》》", "site").childNodes[0];
    const ruby = line.childNodes[1];
    expect(ruby.nodeName).toBe("RUBY");
    expect(ruby.getAttribute?.("contenteditable")).toBe("false");
    // **元の文字列そのまま**（波括弧の記法へ変換したものを入れない）
    expect(ruby.getAttribute?.("data-src")).toBe("｜漢字《かんじ》");
    expect(ruby.childNodes[0].nodeValue).toBe("漢字");
    expect(ruby.childNodes[1].childNodes[0].nodeValue).toBe("かんじ");

    const emphasis = line.childNodes[3];
    expect(emphasis.nodeName).toBe("SPAN");
    expect(emphasis.getAttribute?.("class")).toBe("emphasis");
    expect(emphasis.getAttribute?.("data-src")).toBe("《《強調》》");
    expect(emphasis.childNodes[0].nodeValue).toBe("強調");
  });

  /** かたまりは**記法の文字数ぶん**を占める（縦線もカーソルの通り道になる） */
  it("かたまりは、記法の文字数ぶんを占める", () => {
    const atoms = api.composeAtoms(build("あ｜漢字《かんじ》い", "site"));
    const chunks = atoms.filter((atom) => atom.kind === "chunk");
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toBe("｜漢字《かんじ》");
    expect(chunks[0].start).toBe(1);
    expect(chunks[0].end).toBe(1 + "｜漢字《かんじ》".length);
  });

  /** 三点リーダの扱いは、記法によらず同じ */
  it("三点リーダは、どちらの記法でも素の span", () => {
    const line = build("あ……い", "site").childNodes[0];
    expect(line.childNodes).toHaveLength(4);
    expect(line.childNodes[1].getAttribute?.("class")).toBe("ellipsis");
    expect(line.childNodes[1].getAttribute?.("data-src")).toBeNull();
  });

  /**
   * **位置の往復。** カーソルの置き直しと用語の色付けがここに乗っている。
   */
  it("すべての位置で、記法→DOM→記法 が同じ位置に戻る", () => {
    for (const sample of [
      "あ｜漢字《かんじ》い",
      "漢字《かんじ》",
      "《《強調》》\n漢字《かんじ》",
      "あ……｜漢字《かんじ》",
    ]) {
      const atoms = api.composeAtoms(build(sample, "site"));
      for (let offset = 0; offset <= sample.length; offset++) {
        const point = api.composeOffsetToPoint(atoms, offset);
        expect(point, sample + " の " + offset).not.toBeNull();
        const back = api.composePointToOffset(atoms, point!.node, point!.offset);
        const chunk = atoms.find(
          (atom) =>
            atom.kind === "chunk" && offset > atom.start && offset < atom.end
        );
        expect(back, sample + " の " + offset).toBe(
          chunk ? chunk.end : offset
        );
      }
    }
  });
});

describe("部品への割り方", () => {
  it("部品を並べ直すと元の行になる", () => {
    const lines = [
      "あ{漢字|かんじ}い{{強調}}う",
      "{漢字|}のこり",
      "ただの文",
      "",
    ];
    for (const line of lines) {
      expect(api.composePartsToNotation(api.composeParts(line))).toBe(line);
    }
  });

  it("ルビは親文字と読みに分かれる", () => {
    const parts = api.composeParts("あ{漢字|かんじ}");
    expect(parts).toHaveLength(2);
    expect(parts[1]).toEqual({
      kind: "ruby",
      src: "{漢字|かんじ}",
      base: "漢字",
      reading: "かんじ",
    });
  });

  it("傍点は中の文字だけを持つ", () => {
    const parts = api.composeParts("{{強調}}");
    expect(parts[0].kind).toBe("emphasis");
    expect(parts[0].base).toBe("強調");
    expect(parts[0].src).toBe("{{強調}}");
  });

  /** 読みが空のルビは、まだ書きかけ。**記法のまま平文で残す** */
  it("読みの無いルビは平文（記法のまま）", () => {
    const parts = api.composeParts("{漢字|}");
    expect(parts).toEqual([
      { kind: "text", src: "{漢字|}", base: "{漢字|}", reading: "" },
    ]);
  });

  it("平文は1つにまとめる（テキストノードを増やさない）", () => {
    const parts = api.composeParts("あ{漢字|}い");
    expect(parts).toHaveLength(1);
    expect(parts[0].src).toBe("あ{漢字|}い");
  });
});

describe("組み立てたDOMの形", () => {
  it("行は p.line、空行には詰め物の br が入る", () => {
    const root = build("あ\n");
    expect(root.childNodes).toHaveLength(2);
    const first = root.childNodes[0];
    expect(first.nodeName).toBe("P");
    expect(first.getAttribute?.("class")).toBe("line");
    const second = root.childNodes[1];
    expect(second.childNodes[0].nodeName).toBe("BR");
  });

  /** **かたまりの中は編集できない**（設計書6.34.2） */
  it("ルビ・傍点は編集不可のかたまりで、記法そのものを持つ", () => {
    const root = build("あ{漢字|かんじ}い{{強調}}");
    const line = root.childNodes[0];
    const ruby = line.childNodes[1];
    expect(ruby.nodeName).toBe("RUBY");
    expect(ruby.getAttribute?.("contenteditable")).toBe("false");
    expect(ruby.getAttribute?.("data-src")).toBe("{漢字|かんじ}");
    expect(ruby.childNodes[0].nodeValue).toBe("漢字");
    expect(ruby.childNodes[1].nodeName).toBe("RT");
    expect(ruby.childNodes[1].childNodes[0].nodeValue).toBe("かんじ");

    const emphasis = line.childNodes[3];
    expect(emphasis.nodeName).toBe("SPAN");
    expect(emphasis.getAttribute?.("class")).toBe("emphasis");
    expect(emphasis.getAttribute?.("contenteditable")).toBe("false");
    expect(emphasis.getAttribute?.("data-src")).toBe("{{強調}}");
  });

  /**
   * 三点リーダ（作者の依頼、2026-08-28「三点リーダは行中央にしてください」）。
   *
   * **読む面とまったく同じ素の span にする**（作者の実機報告、2026-08-28
   * 「組んで書くの三点リーダーはまだ変です。間を開けないでください」）。
   * 0.24.12 は `contenteditable="false"` のかたまりにしており、CSSは
   * 読む面から写してあったのに**縦書きで「……」の間に隙間が出た**。
   * 編集できない要素は編集領域の中で1文字ぶんの箱として扱われないためで、
   * **CSSを揃えるだけでは足りず、DOMの作りまで同じにする必要がある。**
   */
  it("三点リーダは、読む面と同じ素の span（かたまりにしない）", () => {
    const root = build("あ……い");
    const line = root.childNodes[0];
    expect(line.childNodes).toHaveLength(4);
    for (const index of [1, 2]) {
      const dots = line.childNodes[index];
      expect(dots.nodeName).toBe("SPAN");
      expect(dots.getAttribute?.("class")).toBe("ellipsis");
      // かたまりの印は付けない。付けると編集領域の中で箱として扱われる
      expect(dots.getAttribute?.("contenteditable")).toBeNull();
      expect(dots.getAttribute?.("data-src")).toBeNull();
      expect(dots.childNodes[0].nodeValue).toBe("…");
    }
  });

  /**
   * ダッシュ（作者の実機報告、2026-08-29「主従の悪だくみが始まった――」の
   * 2本のあいだに隙間が見える）。
   *
   * 隙間の正体は**書体の取り違え**で、この行は欧文の U+2014 と和文の
   * U+2015 が1本ずつだった。欧文のダッシュは字送りより線が短いので、
   * 並べてもつながらない。CSSで和文の明朝へ固定するために印を付ける。
   *
   * **入っていた字をそのまま入れること。** ここで字を揃えると、
   * **面を開いただけで本文が書き換わる**——字を揃えるのは作法チェックの
   * 提案を作者が承認したときだけである。
   */
  it("ダッシュは、字をそのままにした素の span", () => {
    // 1本だけのダッシュ。字はそのまま、飾りは付けない
    const line = build("あ" + DASH_EM + "い" + DASH_BAR + "う").childNodes[0];
    expect(line.childNodes).toHaveLength(5);

    // 入っていた順に、入っていた字のまま
    for (const [index, char] of [
      [1, DASH_EM],
      [3, DASH_BAR],
    ] as const) {
      const dash = line.childNodes[index];
      expect(dash.nodeName).toBe("SPAN");
      expect(dash.getAttribute?.("class")).toBe("dash");
      // かたまりの印は付けない（三点リーダと同じ。付けると隙間が出る）
      expect(dash.getAttribute?.("contenteditable")).toBeNull();
      expect(dash.getAttribute?.("data-src")).toBeNull();
      expect(dash.childNodes[0].nodeValue).toBe(char);
    }
  });

  /**
   * 続くダッシュを1つの印にまとめる（作者の実機報告、2026-09-22
   * 「『――』は繋がったが『――――』は真ん中に切れ目」）。
   *
   * 1文字ずつ包んでいたときは、ダッシュ1本ごとに別のインライン箱になり、
   * **繋がるかどうかが「箱の置き場所の丸め」任せ**だった。字送りに端数が
   * あると、累積した端数が半分を越えたところで箱が1ピクセル右へずれる
   * ——2本なら境目が1つしか無くて出ないが、4本なら真ん中あたりで出る。
   * 1つの span へ入れれば**箱の境目が中に無くなる**ので、何本でも同じに見える。
   */
  it("続くダッシュは1つの印にまとめる（何本でも1本に見せる）", () => {
    const run = DASH_BAR + DASH_BAR + DASH_BAR + DASH_BAR;
    const line = build("あ" + run + "い").childNodes[0];
    // 「あ」／印／「い」の3つ。印は4つに割れない
    expect(line.childNodes).toHaveLength(3);

    const dash = line.childNodes[1];
    expect(dash.nodeName).toBe("SPAN");
    expect(dash.getAttribute?.("class")).toBe("dash");
    // かたまりにはしない（中の字は直せるまま）
    expect(dash.getAttribute?.("contenteditable")).toBeNull();
    expect(dash.getAttribute?.("data-src")).toBeNull();
    // **中の文字は4つとも残る**（数も並びも変えない）
    expect(dash.childNodes).toHaveLength(1);
    expect(dash.childNodes[0].nodeValue).toBe(run);

    // 直列化すれば元の本文へ戻る
    expect(round("あ" + run + "い")).toBe("あ" + run + "い");
  });

  it("まとめても、2つの文字が混ざった並びはそのまま残る", () => {
    // U+2014 と U+2015 は別の文字。**片方へ寄せない**（寄せると、
    // 面を開いただけで本文が書き換わる）
    const run = DASH_EM + DASH_BAR + DASH_EM;
    const line = build(run).childNodes[0];
    expect(line.childNodes).toHaveLength(1);
    expect(line.childNodes[0].childNodes[0].nodeValue).toBe(run);
    expect(round(run)).toBe(run);
  });

  /**
   * 続くダッシュの字の間を詰める（作者の答え、2026-12-06「字の間を詰めて直す」）。
   *
   * Mac の標準の書体は「――」の字の境目に切れ目が出る。字送りを詰めて線を
   * 重ね、詰めた分を末尾の余白で返し、線は字の進む向きに伸ばして元の長さへ
   * 戻す（式は CSS の #compose .dash[data-joined]）。組む側が渡すのは
   * **本数と目印だけ**。
   */
  it("続くダッシュは、本数と目印を印へ渡す", () => {
    for (const count of [2, 4]) {
      const run = DASH_BAR.repeat(count);
      const dash = buildTight("あ" + run + "い").childNodes[0].childNodes[1];
      // class は "dash" のまま（印の判定と逃がしは class を名前で見る）
      expect(dash.getAttribute?.("class")).toBe("dash");
      expect(dash.getAttribute?.("data-joined")).toBe("");
      expect(dash.getAttribute?.("data-src")).toBeNull();
      expect(dash.style?.props).toEqual({ "--novelai-dash-count": String(count) });
      // **字は変わらない**（style は見た目だけ。直列化は中の文字を拾う）
      expect(dash.childNodes[0].nodeValue).toBe(run);
      expect(tightApi.composeDomToNotation(buildTight("あ" + run + "い"))).toBe("あ" + run + "い");
      // style を付けても、印は「古い」と判定されない
      expect(api.composeMarkIsStale("dash", run)).toBe(false);
    }
  });

  /**
   * 1本は詰めない。境目が無いので埋める切れ目が無く、付ければ
   * カーソルの位置（印の中の末尾／印の後ろ）が余白の分だけ離れる。
   */
  it("1本だけのダッシュは詰めない", () => {
    for (const char of [DASH_EM, DASH_BAR]) {
      const dash = buildTight("あ" + char + "い").childNodes[0].childNodes[1];
      expect(dash.getAttribute?.("class")).toBe("dash");
      expect(dash.getAttribute?.("data-joined")).toBeNull();
      expect(dash.style?.props).toEqual({});
      expect(round("あ" + char + "い")).toBe("あ" + char + "い");
    }
  });

  /** 2つの文字が混ざった続きも、本数で数える（字は寄せない） */
  it("混ざった続きも本数どおりに詰める", () => {
    const run = DASH_EM + DASH_BAR + DASH_EM;
    const dash = buildTight(run).childNodes[0].childNodes[0];
    expect(dash.style?.props["--novelai-dash-count"]).toBe("3");
    expect(tightApi.composeDomToNotation(buildTight(run))).toBe(run);
  });

  /**
   * **Mac でなければ詰めない**（Windows・Linux・ブラウザ版。設計書6.34.5）。
   * メイリオは元から繋がり、詰めると線が粒の並びに見えた（2026-12-06 の写真）。
   * 印の DOM は詰める前と同じ（目印も本数も付かない）
   */
  it("Mac でなければ、続くダッシュにも何も付けない", () => {
    for (const count of [2, 4]) {
      const run = DASH_BAR.repeat(count);
      const dash = build("あ" + run + "い").childNodes[0].childNodes[1];
      expect(dash.getAttribute?.("class")).toBe("dash");
      expect(dash.getAttribute?.("data-joined")).toBeNull();
      expect(dash.style?.props).toEqual({});
      expect(dash.childNodes[0].nodeValue).toBe(run);
    }
  });

  it("詰めるかどうかは画面を組み立てるときの値で決まる", () => {
    expect(html).toContain("const COMPOSE_TIGHTEN_DASHES = false;");
    expect(
      buildManuscriptEditorHtml("NONCE123", "vscode-resource:", undefined, { tightenDashes: true })
    ).toContain("const COMPOSE_TIGHTEN_DASHES = true;");
  });

  it("三点リーダはまとめない（1em角へ入れて回すので中心がずれる）", () => {
    const line = build("……").childNodes[0];
    expect(line.childNodes).toHaveLength(2);
    for (const dots of line.childNodes) {
      expect(dots.getAttribute?.("class")).toBe("ellipsis");
      expect(dots.childNodes[0].nodeValue).toBe("…");
    }
  });

  it("ダッシュも平文として数える（かたまりは1つも作らない）", () => {
    const atoms = api.composeAtoms(build("あ" + DASH_EM + DASH_BAR + "い"));
    expect(atoms.filter((atom) => atom.kind === "chunk")).toEqual([]);
    expect(
      atoms.map((atom) => [atom.kind, atom.text, atom.start, atom.end])
    ).toEqual([
      ["text", "あ", 0, 1],
      // 続きは1つの印なので、平文としても1つのまとまりで届く
      ["text", DASH_EM + DASH_BAR, 1, 3],
      ["text", "い", 3, 4],
    ]);
  });

  /**
   * かたまりではなくなったので、**位置の一覧では平文と同じ扱いに戻る。**
   * 直列化は「知らない要素は中の文字を拾う」経路で「…」に戻す。
   */
  it("三点リーダは平文として数える（かたまりは1つも作らない）", () => {
    const atoms = api.composeAtoms(build("あ……い"));
    expect(atoms.filter((atom) => atom.kind === "chunk")).toEqual([]);
    expect(
      atoms.map((atom) => [atom.kind, atom.text, atom.start, atom.end])
    ).toEqual([
      ["text", "あ", 0, 1],
      ["text", "…", 1, 2],
      ["text", "…", 2, 3],
      ["text", "い", 3, 4],
    ]);
  });

  /**
   * 縦中横の半角数字（作者の依頼、2026-09-12
   * 「半角数字1、2文字は縦書き時縦中横にしてほしい。3文字以降は現行通り」）。
   *
   * **まとまりごと1つの span に入れる**（三点リーダのように1文字ずつには
   * しない）。text-combine-upright は span の中身をまとめて1文字ぶんへ
   * 収める指定なので、1文字ずつ包むと「12」が縦に2つ並ぶ。
   */
  it("半角数字1〜2文字は、まとまりごと素の span（tcy）", () => {
    const line = build("あ12い").childNodes[0];
    expect(line.childNodes).toHaveLength(3);

    const tcy = line.childNodes[1];
    expect(tcy.nodeName).toBe("SPAN");
    expect(tcy.getAttribute?.("class")).toBe("tcy");
    // かたまりの印は付けない（三点リーダ・ダッシュと同じ。中の字は直せる）
    expect(tcy.getAttribute?.("contenteditable")).toBeNull();
    expect(tcy.getAttribute?.("data-src")).toBeNull();
    expect(tcy.childNodes).toHaveLength(1);
    expect(tcy.childNodes[0].nodeValue).toBe("12");
  });

  it("3文字以上と記号で繋がった並びは包まない（現行どおり横倒し）", () => {
    // 「F5」は 0.74.8（作者の裁定、2026-09-21）から立つ側。ここは寝る側だけを見る
    for (const value of ["2026年", "abc", "A-13", "No.1"]) {
      const line = build(value).childNodes[0];
      // 平文のテキストノード1つだけ。span は作らない
      expect(line.childNodes, value).toHaveLength(1);
      expect(line.childNodes[0].nodeValue, value).toBe(value);
    }
  });

  it("縦中横も平文として数える（かたまりは1つも作らない）", () => {
    const atoms = api.composeAtoms(build("3月12日"));
    expect(atoms.filter((atom) => atom.kind === "chunk")).toEqual([]);
    expect(
      atoms.map((atom) => [atom.kind, atom.text, atom.start, atom.end])
    ).toEqual([
      ["text", "3", 0, 1],
      ["text", "月", 1, 2],
      ["text", "12", 2, 4],
      ["text", "日", 4, 5],
    ]);
  });

  it("かたまりは data-src をそのまま出す（中の字が組んだときのままなら）", () => {
    const line = element("p", [
      text("あ"),
      element("ruby", [text("漢"), element("rt", [text("かん")])], {
        "data-src": "{漢|かん}",
      }),
    ]);
    expect(api.composeDomToNotation(fragment([line]))).toBe("あ{漢|かん}");
  });

  /**
   * 0.94.0 までは「中の字を書き換えても記法が本文」だった。それでは
   * **画面に見えている字が本文から落ちる**（作者の実機報告、2026-10-01）。
   * 中の字が記法と違えば、見えている字で記法を組み直す
   */
  it("中の字が記法と違えば、見えている字で記法を組み直す", () => {
    const line = element("p", [
      text("あ"),
      element("ruby", [text("別"), element("rt", [text("べつ")])], {
        "data-src": "{漢|かん}",
      }),
    ]);
    expect(api.composeDomToNotation(fragment([line]))).toBe("あ{別|べつ}");
  });
});

/**
 * contenteditable は、こちらが組んだ形を保ってくれない。
 * **入ってくる揺れを、原稿の文字へ戻す。**
 */
describe("contenteditable が作る揺れを畳む", () => {
  it("&nbsp;（U+00A0）は普通の空白に戻す", () => {
    const line = element("p", [text("あ い")]);
    expect(api.composeDomToNotation(fragment([line]))).toBe("あ い");
  });

  it("改行で入れ物が div になっても、行として読む", () => {
    const root = fragment([
      element("div", [text("あ")]),
      element("div", [text("い")]),
    ]);
    expect(api.composeDomToNotation(root)).toBe("あ\nい");
  });

  it("入れ物が混ざっていても読む（p と div）", () => {
    const root = fragment([
      element("p", [text("あ")], { class: "line" }),
      element("div", [text("い")]),
      element("p", [text("う")], { class: "line" }),
    ]);
    expect(api.composeDomToNotation(root)).toBe("あ\nい\nう");
  });

  /** 空の行の高さを保つための詰め物。数えると空行が増え続ける */
  it("入れ物の最後の br は詰め物として捨てる", () => {
    const root = fragment([element("p", [text("あ"), element("br")])]);
    expect(api.composeDomToNotation(root)).toBe("あ");
  });

  it("途中の br は行の切れ目として数える", () => {
    const root = fragment([
      element("p", [text("あ"), element("br"), text("い")]),
    ]);
    expect(api.composeDomToNotation(root)).toBe("あ\nい");
  });

  it("空の入れ物は空行になる", () => {
    const root = fragment([
      element("p", [element("br")]),
      element("p", [text("あ")]),
      element("p", []),
    ]);
    expect(api.composeDomToNotation(root)).toBe("\nあ\n");
  });

  it("入れ子の入れ物も、行の切れ目として読む", () => {
    const root = fragment([
      element("p", [text("あ"), element("div", [text("い")])]),
    ]);
    expect(api.composeDomToNotation(root)).toBe("あ\nい");
  });

  /** 貼り付けの取りこぼしなどで、飾りの要素が混ざったとき */
  it("知らない要素は、中の文字だけを拾う", () => {
    const root = fragment([
      element("p", [text("あ"), element("b", [text("い")]), text("う")]),
    ]);
    expect(api.composeDomToNotation(root)).toBe("あいう");
  });

  it("改行コードの違い（CR・CRLF）は LF に揃える", () => {
    const root = fragment([element("p", [text("あ\r\nい\rう")])]);
    expect(api.composeDomToNotation(root)).toBe("あ\nい\nう");
    expect(api.composeNormalizeNewlines("あ\r\nい")).toBe("あ\nい");
    expect(api.composeNormalizeText("あ い")).toBe("あ い");
  });

  it("中身が空なら、空の本文になる", () => {
    expect(api.composeDomToNotation(fragment([]))).toBe("");
  });
});

/**
 * 位置の対応。**カーソルの置き直しと、用語の色付けがここに乗る。**
 * ずれると、色が隣の字に付き、組み直すたびにカーソルが飛ぶ。
 */
describe("記法の位置とDOMの位置", () => {
  const value = "あ{漢字|かんじ}い\nう{{強調}}\n\nえ";

  it("かたまりは data-src の文字数ぶんを占める", () => {
    const atoms = api.composeAtoms(build(value));
    const chunks = atoms.filter((atom) => atom.kind === "chunk");
    expect(chunks).toHaveLength(2);
    expect(chunks[0].text).toBe("{漢字|かんじ}");
    expect(chunks[0].start).toBe(1);
    expect(chunks[0].end).toBe(1 + "{漢字|かんじ}".length);
  });

  it("かたまりの中へは入らず、境目へ寄せる", () => {
    const root = build("あ{漢字|かんじ}い");
    const atoms = api.composeAtoms(root);
    const line = root.childNodes[0];
    // かたまりの先頭 → かたまりの手前
    expect(api.composeOffsetToPoint(atoms, 1)).toEqual({
      node: line,
      offset: 1,
    });
    // かたまりの途中 → かたまりの後ろ（中は編集できない）
    expect(api.composeOffsetToPoint(atoms, 4)).toEqual({
      node: line,
      offset: 2,
    });
  });

  /**
   * **位置を往復できること。** カーソルを覚えて戻すのも、用語へ色を置くのも
   * この往復に乗っている。
   */
  it("すべての位置で、記法→DOM→記法 が同じ位置に戻る", () => {
    for (const sample of [
      "あいう",
      "あ{漢字|かんじ}い",
      "あ\nい",
      "あ\n\nい",
      // 先頭の行が空（2026-12-20。組み直すとカーソルが2行目へ移っていた）
      "\nい",
      "\n\nい",
      value,
      "{{強調}}\n{漢字|かんじ}",
      // 三点リーダも1文字ぶんのかたまり。カーソルはこれを1文字として跨ぐ
      "あ……い",
      "…{漢字|かんじ}…",
      "あ…\n…い",
      // 縦中横も印だけ（かたまりではない）。2文字の run の**途中**にも
      // カーソルは置ける——「12」の間で打てなければ、数字を直せない
      "　3月12日、第1話。",
      "1{漢字|かんじ}22",
    ]) {
      const atoms = api.composeAtoms(build(sample));
      for (let offset = 0; offset <= sample.length; offset++) {
        const point = api.composeOffsetToPoint(atoms, offset);
        expect(point, sample + " の " + offset).not.toBeNull();
        const back = api.composePointToOffset(
          atoms,
          point!.node,
          point!.offset
        );
        // かたまりの中は境目へ寄る。それ以外は同じ位置に戻る
        const inChunk = atoms.some(
          (atom) =>
            atom.kind === "chunk" && offset > atom.start && offset < atom.end
        );
        if (inChunk) expect(back).toBe(offsetAfterChunk(atoms, offset));
        else expect(back, sample + " の " + offset).toBe(offset);
      }
    }
  });

  function offsetAfterChunk(atoms: ComposeAtom[], offset: number): number {
    const chunk = atoms.find(
      (atom) =>
        atom.kind === "chunk" && offset > atom.start && offset < atom.end
    );
    return chunk ? chunk.end : offset;
  }

  it("中身が空なら、置き先が無いと分かる", () => {
    expect(api.composeOffsetToPoint(api.composeAtoms(build("")), 0)).toBeNull();
    expect(api.composePointToOffset([], element("p"), 0)).toBe(0);
  });

  /**
   * 「……」「――」・半角数字で終わる行で Enter を押すと、ブラウザは新しい行に**空の印**
   * （<span class="ellipsis"><br></span>）を写す。印を外す前に読むカーソルの位置が 0 になり、
   * 原稿の頭へ飛んで、次の字が1行目へ入った（2026-12-20）。
   */
  it("空の行の中の、空の印を指す位置は、その行の頭になる（原稿の頭へ飛ばない）", () => {
    for (const mark of ["ellipsis", "dash", "tcy"]) {
      const empty = element("span", [element("br")], { class: mark });
      const root = withOrder(
        element("div", [
          element("p", [text("一行目")]),
          element("p", [text("二行目")]),
          element("p", [empty]),
          element("p", [text("四行目")]),
        ])
      );
      expect(api.composeDomToNotation(root)).toBe("一行目\n二行目\n\n四行目");
      expect(api.composePointToOffset(api.composeAtoms(root), empty, 0)).toBe("一行目\n二行目\n".length);
    }
  });

  it("字のある行の中の、空の印を指す位置は、手前の字の終わりになる", () => {
    const empty = element("span", [], { class: "tcy" });
    const root = withOrder(
      element("div", [element("p", [text("一行目")]), element("p", [text("二行"), empty, text("目")])])
    );
    expect(api.composePointToOffset(api.composeAtoms(root), empty, 0)).toBe("一行目\n二行".length);
  });

  it("空の1行目の尻を指す位置は、原稿の頭のまま（原稿の尻へ飛ばない）", () => {
    const first = element("p", [element("br")]);
    const root = withOrder(element("div", [first, element("p", [text("二行目")])]));
    expect(api.composePointToOffset(api.composeAtoms(root), first, 1)).toBe(0);
  });

  it("範囲にかたまりが重なっているかを見分ける", () => {
    const atoms = api.composeAtoms(build("あ{漢字|かんじ}い"));
    // 「{漢字|かんじ}」は記法のまま8文字ぶんを占める（1〜9）
    // 「あ」だけ
    expect(api.composeSelectionHasChunk(atoms, 0, 1)).toBe(false);
    // 「い」だけ
    expect(api.composeSelectionHasChunk(atoms, 9, 10)).toBe(false);
    // ルビにかかる
    expect(api.composeSelectionHasChunk(atoms, 0, 2)).toBe(true);
    expect(api.composeSelectionHasChunk(atoms, 2, 10)).toBe(true);
    // 端どうしは重ならない（かたまりの直後から選び始めたとき）
    expect(api.composeSelectionHasChunk(atoms, 1, 1)).toBe(false);
  });

  /**
   * すでにあるルビの上で「ルビ」を押したときは、断らずに拡張機能へ頼む
   * （設計書6.34.2。作者の報告、2026-09-12）。
   *
   * **ここで確かめたいのは、面が送る位置が拡張機能側で記法に当たるか**
   * である。面は記法テキストの上の位置を送り、拡張機能は `findRubyAt` で
   * 記法の端を探す。2つの部品の境目がずれていないことを、同じ本文で見る。
   */
  it("ルビのかたまりは見分けられ、送る位置が記法に当たる", () => {
    const line = "あ{漢字|かんじ}い";
    const atoms = api.composeAtoms(build(line));
    const chunks = api.composeSelectionChunks(atoms, 2, 4);
    expect(chunks).toHaveLength(1);
    expect(api.composeChunkIsRuby(chunks[0])).toBe(true);

    // 面が送るのは、この位置（かたまりの範囲へは広げない）
    let text = "";
    for (const atom of atoms) text += atom.text;
    expect(text).toBe(line);
    const found = findRubyAt(text, 2, 4);
    expect(found).toEqual({
      start: chunks[0].start,
      end: chunks[0].end,
      base: "漢字",
      reading: "かんじ",
      // 0.64.6 で、どの書き方かを持つようになった（.txt のサイト記法も
      // 見るようになったため。直すときは元の書き方のまま戻す）
      notation: "internal",
      contained: true,
    });

    /*
      **面は「ルビ1つに重なるなら送る」ままでよい。**
      前後の平文まで選んだときも面は送るが、拡張機能側が `contained` で
      見て断る（断る判断を1か所に寄せてある）。ここはその境目の確かめ。
    */
    expect(api.composeSelectionChunks(atoms, 0, line.length)).toHaveLength(1);
    expect(findRubyAt(text, 0, line.length)?.contained).toBe(false);
  });

  it("傍点のかたまりはルビと見分けられる（編集の対象にしない）", () => {
    const atoms = api.composeAtoms(build("あ{{大事}}い"));
    const chunks = api.composeSelectionChunks(atoms, 1, 3);
    expect(chunks).toHaveLength(1);
    expect(api.composeChunkIsRuby(chunks[0])).toBe(false);
  });

  it("2つのルビにまたがる範囲は、かたまりが2つ返る", () => {
    const atoms = api.composeAtoms(build("{朝|あさ}と{夜|よる}"));
    expect(api.composeSelectionChunks(atoms, 0, 20)).toHaveLength(2);
  });

  it("三点リーダは妨げにしない（かたまりではないので当たらない）", () => {
    // 「そう……」に傍点、のような使い方を塞がないため（0.24.12）。
    // 三点リーダは見た目のための印で、記法（ルビ・傍点）ではない
    const atoms = api.composeAtoms(build("そう……だ"));
    // 「…」（2〜4）を含む範囲でも false（振ってよい）
    expect(api.composeSelectionHasChunk(atoms, 0, 4)).toBe(false);
    expect(api.composeSelectionHasChunk(atoms, 2, 5)).toBe(false);
    // 行ぜんぶを選んでも通る
    expect(api.composeSelectionHasChunk(atoms, 0, 5)).toBe(false);
  });
});

/**
 * 見た目やDOMの振る舞いは、この環境（DOM実装なし）では動かせない。
 * **約束が画面のJSに入っているか**だけを見る。
 */
describe("画面の約束", () => {
  it("スクリプトは構文として読める", () => {
    const body = code.slice(
      code.indexOf(">") + 1,
      code.lastIndexOf("</script>")
    );
    expect(() => new Function(body)).not.toThrow();
  });

  /**
   * **切り替えのボタンは外した**（作者の指示、2026-08-29。組んで書くが標準）。
   * 面そのものと、覚えた状態から開く道（composeWanted）は残っている。
   */
  it("組んで書く面があり、開いた時点で入る", () => {
    expect(html).toContain('<div id="compose"');
    expect(html).not.toContain('id="composeMode"');
    expect(code).toContain("composeWanted");
    expect(code).toContain("composeEnter()");
  });

  /**
   * **安全弁。** 往復が一致しないまま入ると、打った瞬間に本文が書き換わる。
   * 一致しないときは入らず、理由を出し、ログにも残す。
   */
  it("往復が一致しなければ、面に入らない", () => {
    expect(code).toContain("function composeBuildChecked(");
    expect(code).toContain(
      "if (composeDomToNotation(built) !== wanted) return null;"
    );
    const enter = code.slice(code.indexOf("function composeEnter("));
    expect(enter.slice(0, 900)).toContain("if (!built)");
    expect(enter.slice(0, 900)).toContain('type: "log"');
  });

  /**
   * 外のHTMLがDOMへ入ると、直列化が壊れる。
   *
   * **0.74.12で、入れる文字列の選び方だけが変わった**（設計書6.12.8）。
   * 自前の形（記法）があればそれ、無ければこれまでどおり平文
   * ——どちらも**文字列として**入れるので、HTMLがDOMへ入らないことは
   * 変わらない（選び方は composePastePick が持ち、上で測ってある）。
   */
  it("貼り付けは、文字列だけを入れる（HTMLを入れない）", () => {
    const paste = code.slice(code.indexOf('compose.addEventListener("paste"'));
    expect(paste.slice(0, 300)).toContain("event.preventDefault();");
    expect(paste.slice(0, 300)).toContain("composeInsertPlain(composePastePick(");
    expect(code).toContain('compose.addEventListener("drop"');
    // getData("text/html") をDOMへ入れる道が、どこにも無いこと
    expect(code).not.toContain('getData("text/html")');
  });

  /**
   * 見えている字をそのまま写すと、ルビは「親文字＋読み仮名」の並びになる。
   * それを貼り戻すと、読み仮名が本文へ混ざる。
   */
  it("写すときは記法で写す", () => {
    expect(code).toContain("function composeCopyNotation(");
    expect(code).toContain('compose.addEventListener("copy"');
    expect(code).toContain('compose.addEventListener("cut"');
    expect(code).toContain('data.setData("text/plain"');
  });

  /** 太字などは記法に無いものをDOMへ入れる */
  it("装飾のコマンドは通さない", () => {
    expect(code).toContain('compose.addEventListener("beforeinput"');
    expect(code).toContain('kind.indexOf("format") === 0');
  });

  /**
   * **用語の色付けは CSS Custom Highlight API**（設計書6.34.3）。
   * DOMを書き換えないので、色を付けてもカーソルも取り消し履歴も動かない。
   */
  it("用語の色は、DOMを書き換えずに置く", () => {
    expect(code).toContain("CSS.highlights.set(");
    expect(code).toContain("new Highlight(");
    expect(html).toContain("::highlight(novelai-term-character)");
    // 使えない環境では色が出ないだけ（入力は動く）
    expect(code).toContain("function composeHighlightsUsable(");
    expect(code).toContain('typeof Highlight !== "undefined"');
  });

  /** 位置がいまの本文のものだと確かめてから置く（ずれた色は出さない） */
  it("色は、いまの本文と一致するときだけ置く", () => {
    const apply = code.slice(code.indexOf("function composeApplyHighlights("));
    expect(apply.slice(0, 700)).toContain("termsForText");
  });

  it("色付けは1フレームに1回へまとめる", () => {
    expect(code).toContain("function composeScheduleHighlight(");
    expect(code).toContain("composeHighlightTimer");
  });

  /** 自分の書き換えが返ってきたら触らない（カーソルと取り消し履歴を守る） */
  it("自分が送った本文が返ってきただけなら、組み直さない", () => {
    const take = code.slice(code.indexOf("function composeTakeIncoming("));
    // 最後の1件ではなく、最近送ったもの全部を返事として扱う（打つ面と同じ）。
    // **composing の判定より前**——変換中に溜めると、確定のあとに古い本文で
    // 組み直して確定した語が消える（作者の報告、2026-09-06）
    const head = take.slice(0, 600);
    expect(head).toContain("if (isOwnEcho(text)) return;");
    expect(head).toContain("if (composing || settling)");
    expect(head.indexOf("isOwnEcho(text)")).toBeLessThan(head.indexOf("if (composing || settling)"));
  });

  /**
   * 変換を確定した直後に、変換中に溜めた**古い本文**で面を組み直さない
   * （実機確認 2026-09-08、0.43.1）。作者の報告「変換を確定するとカーソルが
   * 語の途中に残る」——溜めた本文は確定した語を含まないので、それで
   * 組み直すと語が一度消え、カーソルは古い本文の中へ落ちる。
   * 打つ面の flushPending と同じく、打った内容を優先する。
   */
  it("確定の直後に、変換中に溜めた古い本文で組み直さない", () => {
    const code = html.slice(html.indexOf("<script"));
    const start = code.indexOf('compose.addEventListener("compositionend"');
    const block = code.slice(start, code.indexOf("composeScheduleHighlight();", start));
    expect(start).toBeGreaterThan(0);
    expect(block).toContain("composeSend();");
    expect(block).not.toContain("composeTakeIncoming(waiting)");
    expect(block).toContain("いま打った本文を優先しました");
  });

  it("変換中は本文を送らない", () => {
    expect(code).toContain('compose.addEventListener("compositionstart"');
    expect(code).toContain('compose.addEventListener("compositionend"');
    const input = code.slice(code.indexOf('compose.addEventListener("input"'));
    // 印が立ったまま戻らないときに下ろす判定を通す（設計書6.25.9。
    // 動きは test/unit/views/manuscriptEditorUnsent.test.ts が確かめる）
    expect(input.slice(0, 400)).toContain(
      'if (holdForComposition(event, "組んで書く")) return;'
    );
  });

  /** 右クリック・ホバーは、位置から用語を引く（この面に用語の要素は無い） */
  it("右クリックとホバーが、位置から用語を引く", () => {
    expect(code).toContain("function composeOffsetAtPoint(");
    expect(code).toContain("document.caretRangeFromPoint");
    expect(code).toContain("document.caretPositionFromPoint");
    expect(code).toContain("function composeTermAt(");
    expect(code).toContain('vscode.postMessage({ type: "openTerm"');
  });

  /** チップの中身は読む面と分け合う（同じ見た目が別々に育たないように） */
  it("チップは読む面と同じものを出す", () => {
    expect(code).toContain("function fillTip(");
    expect(code).toContain("function placeTip(");
    expect(code).toContain("fillTip(span.name, span.kind, span.summary)");
  });

  /**
   * ルビの上にルビを重ねると、記法が入れ子になって壊れる。
   *
   * **ただし、ルビ1つだけに重なるときは断らない**（0.47.7）。作者が
   * そうするのは重ねたいからではなく直したいからで、拡張機能側が
   * 「読みを直す」画面を出す（設計書6.34.2）。
   */
  it("傍点・複数のかたまりの上には重ねず、ルビ1つなら頼む", () => {
    const ask = code.slice(code.indexOf("function composeAskNotation("));
    const head = ask.slice(0, 1200);
    expect(head).toContain("composeSelectionChunks(");
    expect(head).toContain("composeChunkIsRuby(");
    expect(head).toContain("傍点の上や、複数のルビにまたがる範囲には重ねられません");
  });

  /**
   * 三点リーダの見た目は、**0.24.1で作者が読む面で確かめた形**である。
   * 読む面そのものは0.25.2で消したが、確かめた値はここに残っている。
   */
  it("三点リーダを行の中央に寄せる指定がある", () => {
    expect(html).toContain("#compose .ellipsis {");
    expect(html).toContain("body.vertical #compose .ellipsis {");
    // 縦書きは「横書きに固定してから90度回す」（フォントの字形に頼らない）
    const vertical = html.slice(
      html.indexOf("body.vertical #compose .ellipsis {")
    );
    expect(vertical.slice(0, 300)).toContain("writing-mode: horizontal-tb");
    expect(vertical.slice(0, 300)).toContain("transform: rotate(90deg)");
    // 1em角に固定しないと、「……」の間に隙間があく
    expect(vertical.slice(0, 300)).toContain("width: 1em");
    expect(vertical.slice(0, 300)).toContain("height: 1em");
  });

  /**
   * **作者が確かめた値そのものを、ここで押さえる。**
   *
   * 0.25.2まではもう1つ「読む」面（`#read .ellipsis`）があり、この2つの
   * ブロックが1文字も違わないことを比べていた——作者が確かめて「これで
   * よい」と言ったのは読む面の形だったので、片方だけ直すと同じ本文が面に
   * よって違って見えたからである。読む面を消して比べる相手が無くなったので、
   * **値を直に書いて押さえる**。とくに欧文フォールバックの字形（下寄りの
   * 三点リーダ）へ落ちないよう、和文の明朝を指定する行は落とせない
   * （実機の報告、2026-08-29）。
   */
  it("三点リーダのCSSに、作者が確かめた指定がそろっている", () => {
    /** そのセレクタの { } の中身（前後の空白は落とす） */
    function block(selector: string): string {
      const head = html.indexOf(selector + " {");
      expect(head, selector + " が無い").toBeGreaterThanOrEqual(0);
      const open = html.indexOf("{", head);
      const close = html.indexOf("}", open);
      return html.slice(open + 1, close).trim();
    }

    const flat = block("#compose .ellipsis");
    expect(flat).toContain("vertical-align: middle");
    // 選んだ書体が「…」を持たないと欧文へ落ち、下寄りの字形で沈んで見える
    expect(flat).toContain('"Yu Mincho"');

    const vertical = block("body.vertical #compose .ellipsis");
    expect(vertical).toContain("writing-mode: horizontal-tb");
    expect(vertical).toContain("transform: rotate(90deg)");
    // 1em角に固定しないと、「……」の間に隙間があく
    expect(vertical).toContain("width: 1em");
    expect(vertical).toContain("height: 1em");
  });

  /**
   * ダッシュの書体（作者の実機報告、2026-08-29）。
   *
   * 欧文のダッシュは字送りより線が短いので、和文書体を持たない環境へ
   * 落ちると**線がつながらず隙間になる。** 和文の明朝へ固定して防ぐ。
   *
   * **回転と1em角は付けない**（三点リーダとはここが違う）。和文書体は
   * ダッシュの縦用の字形を持っているので、縦書きでは何もしなくても
   * 正しく立つ。回すと、かえって字が切れる。
   */
  it("ダッシュは和文の明朝に固定し、縦書きでは回さない", () => {
    function block(selector: string): string {
      const head = html.indexOf(selector + " {");
      expect(head, selector + " が無い").toBeGreaterThanOrEqual(0);
      const open = html.indexOf("{", head);
      const close = html.indexOf("}", open);
      return html.slice(open + 1, close).trim();
    }

    expect(block("#compose .dash")).toContain('"Yu Mincho"');
    // 縦書きで回す規則は置かない（縦書き向けは、続きを縦に伸ばす規則だけ）
    expect(html).not.toContain("body.vertical #compose .dash {");
    // **字送りを広げない**（続きは1つの span なので、letter-spacing が
    // 効くと印の中で隙間が開く。作者の実機報告、2026-09-22）
    expect(block("#compose .dash")).toContain("letter-spacing: 0");
    // 詰める量は変数1つ（単位の無い数。em に掛けて使う）
    expect(block("#compose .dash")).toMatch(/--novelai-dash-tighten: 0\.[0-9]+;/);
    // 2本以上の印：詰める・余白で返す・字の進む向きにだけ伸ばす
    const joined = block("#compose .dash[data-joined]");
    expect(joined).toContain("display: inline-block");
    expect(joined).toContain("letter-spacing: calc(-1em * var(--novelai-dash-tighten))");
    expect(joined).toContain(
      "padding-inline-end: calc(1em * var(--novelai-dash-count) * var(--novelai-dash-tighten))"
    );
    expect(joined).toContain("transform: scaleX(");
    expect(joined).toContain("transform-origin: left center");
    // 縦書きは縦に伸ばし、起点は上。回さない
    const vertical = block("body.vertical #compose .dash[data-joined]");
    expect(vertical).toContain("transform: scaleY(");
    expect(vertical).toContain("transform-origin: center top");
    expect(vertical).not.toContain("rotate");
  });

  /**
   * 縦中横（作者の依頼、2026-09-12）。
   *
   * **縦書きのときだけ効かせる。** 印の span は横書きでも付くが、
   * text-combine-upright は縦組みでしか効かないので見た目は変わらない
   * （向きを切り替えるたびに面を組み直さなくてよい）。
   */
  it("縦中横は、縦書きのときだけ効く", () => {
    expect(html).toContain("body.vertical .tcy { text-combine-upright: all; }");
    // 横書きにも当たる規則を置かない（付いている印は見えないままでよい）
    expect(html).not.toContain("#compose .tcy { text-combine-upright");
  });

  /**
   * 素の span にした代わりの手当て（0.24.13）。
   *
   * span の中で打つと、回した書式が打った字へ伝染する。打つ直前に
   * カーソルを span の外へ逃がす。**変換中（IME）は触らない**——変換の
   * 途中で選択を動かすと、日本語入力の側が持つ位置とずれて変換が壊れる。
   */
  /*
    Home／End は自前で動かす（作者の実機報告 2026-10-04。行にルビがあると Chromium の End が
    ルビの直後で止まった）。動き方そのものは E2E の composeLineEnd.test.ts が見る。ここでは、
    変換中と Ctrl つきには手を出さないことを見る
  */
  it("Home／End の受け口は、変換中と Ctrl つきには手を出さない", () => {
    const block = code.slice(code.indexOf("/* lineBoundary:start */"), code.indexOf("/* lineBoundary:end */"));
    expect(block).toContain("if (composing || event.isComposing) return;");
    expect(block).toContain("if (event.ctrlKey || event.altKey || event.metaKey) return;");
    // 動かせたときだけ既定の動きを止める（動かせなければブラウザに任せる）
    expect(block).toMatch(/if \(composeMoveToLineBoundary\([^)]*\)\) \{\s*event\.preventDefault\(\);/);
    // もう見えている行の端なら、段落の端へ（2回目。作者の裁定 2026-10-04）
    expect(block).toContain("if (atRowEnd) target = items.length - 1;");
    expect(block).toContain("if (atRowHead) target = 0;");
  });

  it("傍点の語の中の打鍵は、変換の字には手を出さず、打つ前に押した点への置き直しを当てる", () => {
    const block = code.slice(code.indexOf("/* emphasisInside:start */"), code.indexOf("/* emphasisInside:end */"));
    expect(block).toContain('if (composing || kind === "insertCompositionText") return false;');
    const before = code.slice(code.indexOf('compose.addEventListener("beforeinput"'));
    const applyAt = before.indexOf("composeApplyMouseFix()");
    const typeAt = before.indexOf("composeTypeIntoChunk(event, kind)");
    expect(applyAt).toBeGreaterThan(0);
    expect(typeAt).toBeGreaterThan(applyAt);
  });

  it("三点リーダ・ダッシュ・縦中横の中で打つ前に、カーソルを外へ出す", () => {
    expect(code).toContain("function composeEscapeEllipsis(");
    expect(code).toContain("function composeEllipsisAncestor(");

    /*
      **ダッシュの印にも効かせる**（0.25.2）。三点リーダと同じ素の span で
      出しているので、中で打つと掛けた書体を受け継ぐ問題も同じである。
      印を1種類しか見ていないと、ダッシュの中で打った字だけが化ける。
    */
    /*
      **縦中横の印にも効かせる**（作者の依頼、2026-09-12）。「12」の span の
      中で「3」を打つと、3文字が1文字ぶんの幅へ詰め込まれて読めなくなる。
    */
    const ancestor = code.slice(
      code.indexOf("function composeEllipsisAncestor(")
    );
    expect(ancestor.slice(0, 700)).toContain(
      'name === "ellipsis" || name === "dash" || name === "tcy"'
    );

    const escape = code.slice(code.indexOf("function composeEscapeEllipsis("));
    expect(escape.slice(0, 900)).toContain("if (composing) return;");
    expect(escape.slice(0, 900)).toContain(
      'if (kind === "insertCompositionText") return;'
    );
    expect(escape.slice(0, 900)).toContain("setStartBefore(span)");
    expect(escape.slice(0, 900)).toContain("setStartAfter(span)");
    // beforeinput から呼ぶ（打ち込みが起きる前でないと逃がせない）
    const before = code.slice(
      code.indexOf('compose.addEventListener("beforeinput"')
    );
    // 傍点の語の中の打鍵（composeTypeIntoChunk）を先に見るので、受け口の中ほどにある
    expect(before.slice(0, 1200)).toContain("composeEscapeEllipsis(kind)");
  });

  /**
   * 矢印で印を通ると向きが入れ替わる（作者の実機報告、2026-09-22
   * 「原稿エディター縦書きで矢印でカーソル移動をしている際、縦中横の文字を
   * 通ると、縦移動と横移動が変わります。下を押しているのに左に動きます」）。
   *
   * span.tcy は text-combine-upright で中が横組みになるので、カーソルが
   * その中に止まると、そこから先の矢印が**横書きとして**解釈される。
   * 打つ前の逃がし（composeEscapeEllipsis）は打鍵しか見ていないため、
   * 矢印では呼ばれない。
   *
   * **向きは動いた実績で決める。** 縦書きでの矢印の解釈を自前で真似すると
   * 折り返しや行跨ぎで必ず食い違うので、動く前と後の位置を比べる。
   */
  describe("矢印で印の中へ入ったカーソルを外へ出す", () => {
    /** 「あ12い」の「12」は縦中横の印。記法の位置では 1〜3 を占める */
    function tcyFace(): { atoms: ComposeAtom[]; inside: FakeNode; plain: FakeNode } {
      const fragment = build("あ12い");
      const line = fragment.childNodes[0];
      return {
        atoms: api.composeAtoms(fragment),
        inside: line.childNodes[1].childNodes[0],
        plain: line.childNodes[0],
      };
    }

    it("印の範囲は、印の中の節点から引ける", () => {
      const face = tcyFace();
      expect(api.composeMarkRangeOf(face.atoms, face.inside)).toEqual({
        start: 1,
        end: 3,
      });
      // 印の外の字からは引けない（＝逃がす相手ではない）
      expect(api.composeMarkRangeOf(face.atoms, face.plain)).toBeNull();
    });

    it("印の中なら、進んでいた向きの境目へ出す", () => {
      const face = tcyFace();
      // 「1」と「2」の間（記法では 2）。手前（1）から進んできた＝先へ
      expect(
        api.composeEscapeAfterArrow(face.atoms, {
          node: face.inside,
          offset: 1,
          before: 1,
          key: "ArrowDown",
        })
      ).toBe("after");
      // 後ろ（3）から戻ってきた＝手前へ
      expect(
        api.composeEscapeAfterArrow(face.atoms, {
          node: face.inside,
          offset: 1,
          before: 3,
          key: "ArrowUp",
        })
      ).toBe("before");
    });

    it("印の外なら、何もしない", () => {
      const face = tcyFace();
      expect(
        api.composeEscapeAfterArrow(face.atoms, {
          node: face.plain,
          offset: 0,
          before: 1,
          key: "ArrowDown",
        })
      ).toBeNull();
    });

    /**
     * 動けなかったとき（前と後が同じ位置）だけ、押した鍵から当てる。
     * **縦書きでは左右が入れ替わる**——行は右から左へ積むので、左が次の行。
     */
    it("動いた向きが測れなければ、鍵から当てる（縦書きは左右が逆）", () => {
      const face = tcyFace();
      function side(key: string, vertical: boolean) {
        return api.composeEscapeAfterArrow(face.atoms, {
          node: face.inside,
          offset: 1,
          before: 2,
          key,
          vertical,
        });
      }
      expect(side("ArrowLeft", true)).toBe("after");
      expect(side("ArrowRight", true)).toBe("before");
      expect(side("ArrowRight", false)).toBe("after");
      expect(side("ArrowLeft", false)).toBe("before");
      // 上下はどちらの向きでも変わらない（下が先）
      expect(side("ArrowDown", true)).toBe("after");
      expect(side("ArrowUp", false)).toBe("before");
    });

    it("既定の動きを止めず、動いたあとに直す", () => {
      // 矢印を見張る受け口（keydown の受け口はほかにもある：Home／End・押した点の見張り）
      const keydown = code.slice(
        code.lastIndexOf(
          'compose.addEventListener("keydown"',
          code.indexOf("COMPOSE_ARROW_KEYS[event.key] !== true")
        )
      );
      const body = keydown.slice(0, 900);
      // **変換中は触らない**（選択を動かすと変換そのものが壊れる）
      expect(body).toContain("if (composing) return;");
      expect(body).toContain("COMPOSE_ARROW_KEYS[event.key] !== true");
      // 既定の移動を止めない（preventDefault を呼ばない）
      expect(body).not.toContain("preventDefault");
      // 済んでから直す
      expect(body).toContain("setTimeout(");
      expect(body).toContain("composeEscapeArrowNow(before, key, extend)");
    });

    /**
     * Shift つきは**選び始め（anchor）を動かさない。** 選び直すと、
     * 伸ばしている途中の範囲が印のところで崩れる。
     */
    it("Shift つきは anchor を動かさず、focus だけ動かす", () => {
      const now = code.slice(code.indexOf("function composeEscapeArrowNow("));
      const body = now.slice(0, 1600);
      expect(body).toContain("if (composing) return;");
      expect(body).toContain("selection.extend(");
      expect(body).toContain("setStartBefore(span)");
      expect(body).toContain("setStartAfter(span)");
      // Shift つきのときは選び直さない（removeAllRanges の手前で戻る）
      expect(body.indexOf("selection.extend(")).toBeLessThan(
        body.indexOf("selection.removeAllRanges()")
      );
    });
  });

  it("面の状態を覚える", () => {
    // 0.47.9で、同じ値を拡張機能へも知らせるようになった（見た目の
    // 引き継ぎ。設計書6.25.5）ので、式そのものは名前を持つ
    expect(code).toContain("const composeState = composeOn || composeWanted;");
    expect(code).toContain("compose: composeState");
  });

  /**
   * 実験が転んでも、いままでの書き方が無傷で残ること。
   *
   * **ボタンは無くなったが、落ちる道は残す**（作者の指示、2026-08-29）。
   * 届いた本文を組み直せないと分かったら、この面から「書く」面へ落とす。
   * 落ちた先の textarea では、これまでどおり普通に打てる。
   */
  it("組み直せない本文が届いたら、打つ面へ落ちる", () => {
    expect(code).toContain("function composeLeave(");
    const apply = code.slice(code.indexOf("function composeApplyText("));
    expect(apply.slice(0, 700)).toContain("composeLeave(at);");
  });
});

/**
 * 右クリックが指す用語（作者の実機報告、2026-08-29）。
 *
 * 「用語の上で右クリックしても設定資料パネルが切り替わらない」——記録には
 * **同じ人物が6回続けて**送られていた。
 *
 * 犯人は**残っている選択**である。誤字脱字パネルから本文へ飛ぶと
 * （revealLine）、その行がまるごと選ばれたままになる。以前の判定は
 * 「選択が空でなければ、選択に重なる最初の用語」だったので、その行に
 * 人物が1人いると、**以後どこを押してもその人物**になった。
 *
 * 判定は `pickMenuTerm` に切り出してある——実機でしか動かない部分
 * （座標→本文の位置）を引数で受け取るので、ここから直に動かせる。
 */
describe("右クリックが指す用語", () => {
  /** 「あ<コリンナ>うえ<図書塔>き」のような並び */
  const spans = [
    { start: 2, end: 6, id: "char_002" },
    { start: 10, end: 13, id: "loc_001" },
  ];

  it("選択の中を押したら、選んだものを引く", () => {
    // 「選んでから右クリック」は、これまでどおり効く
    const found = api.pickMenuTerm(4, { start: 2, end: 6 }, spans);
    expect(found?.id).toBe("char_002");
  });

  /**
   * **これが直った不具合そのものである。**
   * 行をまるごと選んだ状態（ジャンプの直後）で、選択の外を押したとき。
   */
  it("選択があっても、その外を押したら押した位置のものを引く", () => {
    // 0〜8 が選ばれている（その中に char_002 がいる）が、押したのは 11
    const found = api.pickMenuTerm(11, { start: 0, end: 8 }, spans);
    expect(found?.id).toBe("loc_001");
  });

  it("選択の外で、用語の無いところを押したら何も指さない", () => {
    expect(api.pickMenuTerm(9, { start: 0, end: 8 }, spans)).toBeNull();
  });

  /**
   * 縦書きで座標を本文の位置に直せない環境があるらしい（実機の報告）。
   * 右クリックはカーソルを押したところへ動かすので、**選択が縮退して
   * いれば、その start が押した位置**である。
   */
  it("押した位置が分からなければ、カーソルの位置で引く", () => {
    const found = api.pickMenuTerm(null, { start: 11, end: 11 }, spans);
    expect(found?.id).toBe("loc_001");
  });

  it("押した位置も選択も取れなければ、何も指さない", () => {
    expect(api.pickMenuTerm(null, null, spans)).toBeNull();
    // 範囲のある選択は「押した位置」の代わりにならない（どこを押したか不明）
    expect(api.pickMenuTerm(null, { start: 2, end: 6 }, spans)).toBeNull();
  });

  /** 用語の直後で右クリックして隣の資料が開くと分かりにくい */
  it("用語の終わりちょうどは含めない", () => {
    expect(api.pickMenuTerm(6, null, spans)).toBeNull();
    // 始まりちょうどは含める
    expect(api.pickMenuTerm(2, null, spans)?.id).toBe("char_002");
  });

  /**
   * 選択の中に用語が無いなら、押した位置で引き直す。
   * **選んだだけで、押したところの資料が引けなくなるのは困る。**
   */
  it("選択の中に用語が無ければ、押した位置で引き直す", () => {
    // 6〜9 を選んだ状態で、選択の端（用語のある 10〜13 の手前）ではなく
    // 選択の中の 8 を押した。選択には用語が無いので、押した位置で引く
    expect(api.pickMenuTerm(8, { start: 6, end: 9 }, spans)).toBeNull();
    // 選択の中を押していて、そこに用語があれば引ける
    expect(api.pickMenuTerm(11, { start: 9, end: 13 }, spans)?.id).toBe(
      "loc_001"
    );
  });
});

/**
 * ルビ・傍点の中にある用語（作者の実機報告、2026-09-21）。
 *
 * 「組んで書く面で、**ルビの付いた人物名**（`{三門太志|みかどたいし}`）は
 * 色が付かず、右クリックしても設定資料が出ない。ホバーのチップも出ない」。
 *
 * 用語の位置（`collectTermSpans`）は**記法つきの本文**で数えてあるので、
 * 「三門太志」は `{` の次から入っている。ところがこの面の位置の変換は
 * かたまりの中へ入らない（編集できないので境目へ寄せる）ため、
 *
 * - 色 … head も tail も「かたまりの後ろ」になり、**潰れた範囲**で色が出ない
 * - 右クリック … 押した位置が `{` の位置になり、**用語の外**で引けない
 *
 * という2つが同時に起きていた。**かたまりの中にある用語は、かたまりごと
 * 扱う**（塗るのは親文字だけ。読み仮名までは塗らない）。
 */
describe("ルビの中にある用語", () => {
  function entry(text: string, id: string): TermEntry {
    return { text, kind: "character", id, canonicalName: text };
  }

  /** 製品と同じ道で位置を作る（親文字と、読み仮名にだけ当たる別名） */
  const index = new TermIndex([
    entry("三門太志", "char_001"),
    entry("みかどたいし", "char_002"),
    entry("結衣", "char_003"),
  ]);

  function spansOf(value: string) {
    return collectTermSpans(value, index);
  }

  const curly = "そこへ{三門太志|みかどたいし}と結衣が来た。";
  const site = "そこへ｜三門太志《みかどたいし》と結衣が来た。";

  for (const [label, value, mode] of [
    [".md（中括弧）", curly, "curly"],
    [".txt（投稿サイトの記法）", site, "site"],
  ] as [string, string, Mode][]) {
    describe(label, () => {
      const root = build(value, mode);
      const atoms = api.composeAtoms(root);
      const spans = spansOf(value);
      const base = spans.find((span) => span.id === "char_001")!;
      const reading = spans.find((span) => span.id === "char_002")!;
      const outside = spans.find((span) => span.id === "char_003")!;

      it("用語の位置は、記法の中を指している（不具合の前提）", () => {
        expect(value.slice(base.start, base.end)).toBe("三門太志");
        const chunk = atoms.find((atom) => atom.kind === "chunk")!;
        expect(chunk.start).toBeLessThan(base.start);
        expect(base.end).toBeLessThan(chunk.end);
      });

      it("色の範囲が、かたまりの親文字を包む（潰れていない）", () => {
        const points = api.composeSpanPoints(atoms, base)!;
        expect(points).not.toBeNull();
        // 同じ節点の同じ位置＝潰れた範囲＝色が出ない、では困る
        const collapsed =
          points.head.node === points.tail.node &&
          points.head.offset === points.tail.offset;
        expect(collapsed).toBe(false);
        // 親文字のテキスト節点だけを塗る（読み仮名は塗らない）
        expect(points.head.node.nodeValue).toBe("三門太志");
        expect(points.head.offset).toBe(0);
        expect(points.tail.node).toBe(points.head.node);
        expect(points.tail.offset).toBe(4);
      });

      it("かたまりの中を押したら、その用語を引く", () => {
        // 親文字の上、読み仮名の上、記法の括弧の上——かたまりの中はどこでも
        const chunk = api.composeChunkAt(atoms, base.start)!;
        for (let at = chunk.start; at < chunk.end; at++) {
          expect(api.pickMenuTerm(at, null, spans, atoms)?.id, "位置 " + at).toBe(
            "char_001"
          );
        }
      });

      it("読み仮名にだけ当たる用語は引かないし、色も付けない", () => {
        // 「みかどたいし」は読み仮名の側にしか無い＝本文には現れていない
        expect(api.composeSpanPoints(atoms, reading)).toBeNull();
        const only = spans.filter((span) => span.id === "char_002");
        expect(api.pickMenuTerm(reading.start, null, only, atoms)).toBeNull();
      });

      it("かたまりの外の用語は、今までどおり", () => {
        const points = api.composeSpanPoints(atoms, outside)!;
        expect(points.head).toEqual(api.composeOffsetToPoint(atoms, outside.start));
        expect(points.tail).toEqual(api.composeOffsetToPoint(atoms, outside.end));
        expect(api.pickMenuTerm(outside.start, null, spans, atoms)?.id).toBe(
          "char_003"
        );
        // かたまりの直後（用語のないところ）は、やはり何も指さない
        const chunk = api.composeChunkAt(atoms, base.start)!;
        expect(api.pickMenuTerm(chunk.end, null, spans, atoms)).toBeNull();
      });

      /**
       * caretRangeFromPoint は、contenteditable="false" のルビの上でも
       * **中の文字ノード**を返してくる。そこを拾えないと、本文の末尾へ
       * 落ちて見当違いの場所を引く。
       */
      it("かたまりの中の文字ノードを指されたら、かたまりの頭へ寄せる", () => {
        const chunk = api.composeChunkAt(atoms, base.start)!;
        const baseNode = api.composeChunkBaseNode(chunk)!;
        expect(api.composePointToOffset(atoms, baseNode, 2)).toBe(chunk.start);
        // かたまりの要素そのものを指された場合も同じ
        expect(api.composePointToOffset(atoms, chunk.node, 1)).toBe(chunk.start);
      });
    });
  }

  /** 傍点のかたまりも同じ扱い（親文字がそのまま本文に出る） */
  it("傍点の中の用語も引ける", () => {
    const value = "そこへ{{結衣}}が来た。";
    const atoms = api.composeAtoms(build(value));
    const spans = spansOf(value);
    const span = spans.find((found) => found.id === "char_003")!;
    const points = api.composeSpanPoints(atoms, span)!;
    expect(points.head.node.nodeValue).toBe("結衣");
    expect(points.tail.offset).toBe(2);
    expect(api.pickMenuTerm(span.start, null, spans, atoms)?.id).toBe("char_003");
  });

  /**
   * **ホバーのチップも同じ引き方にする。** 片方だけ直すと、色は付いて
   * いるのに載せても何も出ない、という食い違いが残る。
   */
  it("ホバーのチップも、かたまりを見る同じ関数を通る", () => {
    const at = code.slice(code.indexOf("function composeTermSpanAt("));
    expect(at.slice(0, 400)).toContain(
      "composeTermForOffset(composeCurrentAtoms(), offset, termSpans)"
    );
  });

  /** 位置の一覧を渡さなければ、今までどおり位置だけで引く（後方互換） */
  it("位置の一覧を渡さなければ、これまでの引き方のまま", () => {
    const spans = [{ start: 2, end: 6, id: "char_001" }];
    expect(api.pickMenuTerm(3, null, spans)?.id).toBe("char_001");
    expect(api.pickMenuTerm(6, null, spans)).toBeNull();
  });
});

/**
 * 位置を本文へ直せなかったことを記録する（縦書きの切り分け。実機の報告）。
 *
 * **正常なら1行も出ない。** 出るなら、その環境では座標→本文の位置の変換が
 * 効いていないということで、そこから先の当たり判定は全部あてにならない。
 */
describe("右クリックの位置が取れなかったときの記録", () => {
  const code = html.slice(html.indexOf("<script"));

  it("品書きを開く1回につき1行だけ、縦横とともに残す", () => {
    const at = code.slice(code.indexOf("function composeTermAt("));
    expect(at.slice(0, 900)).toContain("if (clickOffset === null) {");
    expect(at.slice(0, 900)).toContain(
      "右クリックの位置を本文の位置に直せませんでした"
    );
    // 縦書きかどうかが分からないと、切り分けにならない
    expect(at.slice(0, 900)).toContain("(vertical !== false)");
    // 判定そのものは切り出した関数に任せる（ここで二重に持たない）。
    // **位置の一覧も渡す**——かたまり（ルビ・傍点）の中の用語を引くため
    expect(at.slice(0, 900)).toContain("pickMenuTerm(");
    expect(at.slice(0, 900)).toContain("composeMenuAt,");
    expect(at.slice(0, 900)).toContain("termSpans,");
    expect(at.slice(0, 900)).toContain("composeCurrentAtoms()");
  });
});

/**
 * シーンメモの付箋（設計書6.40.3）。
 *
 * **いちばん大事なのは、往復が変わらないこと**である。付箋は見た目だけを
 * 変えるもので、DOM→記法の直列化には一切関わらない。ここが崩れると、
 * メモを1つ書いただけで本文が壊れる。
 */
describe("シーンメモの付箋", () => {
  it("メモの行があっても、記法→DOM→記法 は完全に一致する", () => {
    const text = [
      "　彼女は港を見下ろしていた。",
      "// TODO ここに潮の匂いの{描写|びょうしゃ}を足す",
      "／／ 伏線 銀の時計→第12話で回収",
      "　風が吹いた。",
    ].join("\n");
    expect(round(text)).toBe(text);
  });

  /**
   * **中身の無いメモの行が続いても、1行も畳まない**（作者の報告、2026-10-04 23時。
   * 「// 」が2行続く所の1行が、同期のあと保存で消えていた）。読み込み→直列化の
   * 往復はここで、本物の Chromium（headless Edge）でも一致することを確かめた。
   * 消えた経路はこの往復ではない（報告の「確かめたこと」）が、同じ型の取りこぼしが
   * 入らないように、似た形の行をまとめて見張る。
   */
  it("中身の無いメモの行・空白だけの行が続いても、往復で1行も変わらない", () => {
    const cases = [
      "「こんにちは」\n\n// \n// \n　僕が挨拶をすると",
      "あ\n// \n// \n// \nい",
      "// \n// ",
      "あ\n//\n//\nい",
      "あ\n／／ \n／／ \nい",
      "あ\n// 　\n// 　\nい",
      "あ\n \n \nい",
      "あ\n　\n　\nい",
      "あ\n\n\n\nい",
      "あ  \nい　\n// メモ  \n",
      "\n\n// \n",
    ];
    for (const value of cases) {
      expect(round(value)).toBe(value);
      // 行の入れ物の数＝行の数（畳まれていれば減る）
      expect(build(value).childNodes).toHaveLength(value.split("\n").length);
    }
  });

  it("メモの行の段落に、付箋のクラスとタグのクラスが付く", () => {
    const root = build("あ\n// TODO ここ\n／／ 伏線 そこ\n// 推敲 あれ");
    expect(root.childNodes[0].getAttribute?.("class")).toBe("line");
    expect(root.childNodes[1].getAttribute?.("class")).toBe(
      "line memo memo-todo"
    );
    expect(root.childNodes[2].getAttribute?.("class")).toBe(
      "line memo memo-foreshadow"
    );
    // 読み替え表に無いタグは、灰色（クラスは memo だけ）
    expect(root.childNodes[3].getAttribute?.("class")).toBe("line memo");
  });

  /**
   * **かたまりにしない**（設計書6.40.3）。中身は普通に打てて、
   * 行頭の印を消せばただの本文へ戻る。
   */
  it("メモの行は編集不可のかたまりにしない", () => {
    const line = build("// TODO ここ").childNodes[0];
    expect(line.getAttribute?.("contenteditable")).toBeNull();
    expect(line.getAttribute?.("data-src")).toBeNull();
    expect(line.childNodes[0].nodeValue).toBe("// TODO ここ");
  });

  it("印を消せば、ただの本文の行に戻る", () => {
    expect(build("TODO ここ").childNodes[0].getAttribute?.("class")).toBe(
      "line"
    );
  });

  /**
   * **タグの分け方が拡張機能側と食い違わない。** 画面のチップに出るタグと、
   * 横のパネルに並ぶタグが違うと、同じ行が別のものに見える。
   */
  it("タグの分け方は、core/sceneMemo.ts と同じ答えになる", () => {
    const lines = [
      "// TODO 潮の匂いを足す",
      "／／ 要確認 距離が合わない",
      "// 潮の匂いを足す",
      "// TODO",
      "// 伏線 銀の時計",
    ];
    for (const line of lines) {
      const expected = parseMemos(line)[0];
      expect(api.memoPartsOf(line)).toEqual({
        tag: expected.tag,
        text: expected.text,
      });
      // クラスの決め方も同じ（表に無いタグは memo だけ）
      const kindClass = memoTagClass(expected.tag);
      expect(api.memoClassFor(line)).toBe(
        kindClass === "memo-other" ? "memo" : `memo ${kindClass}`
      );
    }
  });

  it("行の途中の // は付箋にしない。字下げした // は付箋にする", () => {
    expect(api.memoIsLine("　彼は https://example.com を開いた。")).toBe(false);
    // 字下げしていてもメモ（作者の裁定、2026-09-08。判定は core の
    // 既定の印の組で、画面もそれを受け取って使う）
    expect(api.memoIsLine("　// 字下げのある行")).toBe(true);
  });

  /**
   * 作品ごとの印（設計書6.40.8）。画面の判定は core の写しなので、**同じ見本で同じ答え**に
   * なることを見張る（新しい印・囲みの1行と複数行・閉じ忘れ・// を外した組）。
   */
  it("作品ごとの印の判定は、core/sceneMemo.ts と同じ答えになる", () => {
    for (const sample of MEMO_MARKER_SAMPLES) {
      const expected = scanMemoLines(sample.lines, sample.markers);
      const actual = api.memoScanLines(sample.lines, sample.markers);
      expect(actual, sample.name).toEqual(expected);
      for (const line of sample.lines) {
        expect(api.memoStripMark(line, sample.markers), `${sample.name}：${line}`).toBe(
          stripMemoMark(line, sample.markers)
        );
      }
    }
  });

  it("`%%` をオンにした作品では、`%%` の行と囲みが付箋の色で組まれる", () => {
    try {
      api.setMemoMarkers(memoMarkersOf(["percent", "comment"]));
      const root = build("%% TODO 足す\n本文\n<!-- 伏線 一\n二 -->\n// 本文の斜線");
      const classes = root.childNodes.map((node) => node.getAttribute?.("class"));
      expect(classes).toEqual(["line memo memo-todo", "line", "line memo memo-foreshadow", "line memo memo-foreshadow", "line"]);
    } finally {
      api.setMemoMarkers(DEFAULT_MEMO_MARKERS);
    }
  });

  /**
   * 打った瞬間に色を当て直す（設計書6.40.3）。
   *
   * **組み直し（composeApplyText）は、打った本文が返ってきたときには
   * 走らない**（往復が一致するので早く戻る）。当て直しが無いと、
   * 印を打っても色が付かないまま残る。
   */
  it("打たれたら、class だけを当て直す", () => {
    const code = html.slice(html.indexOf("<script"));
    const repaint = code.slice(code.indexOf("function composeRepaintMemos("));
    expect(repaint.slice(0, 900)).toContain("composeSetLineClass(element, composeLineClass(");
    expect(code).toContain('if (element.getAttribute("class") !== names) element.setAttribute("class", names);');
    // ノードを足したり消したりしない（直列化がずれる）
    expect(repaint.slice(0, 500)).not.toContain("appendChild");
    expect(repaint.slice(0, 500)).not.toContain("removeChild");
    // 打たれたら呼ばれる
    const input = code.slice(code.indexOf('compose.addEventListener("input"'));
    expect(input.slice(0, 500)).toContain("composeRepaintMemos();");
  });
});

/**
 * 脚本の行の組み方（設計書6.70）。
 *
 * **判定は core/scriptLines.ts の1か所**にあり、画面側へはその規則が
 * そのまま埋め込まれる（写しを置くと、画面と紙で組み方が食い違う）。
 * 印は class だけで、DOMの形は変えない——組んで書く面でノードを増やすと、
 * 直列化（DOM→記法）が1文字ずれて**本文が壊れる**。
 */
describe("脚本の行（組んで書く面）", () => {
  /** 脚本の作品として組んだ画面 */
  const scriptHtml = buildManuscriptEditorHtml(
    "NONCE123",
    "vscode-resource:",
    "script"
  );
  const scriptCode = scriptHtml.slice(scriptHtml.indexOf("<script"));
  const scriptSource = scriptCode.slice(
    scriptCode.indexOf("/* compose:start */"),
    scriptCode.indexOf("/* compose:end */")
  );
  const scriptApi = new Function(
    scriptSource +
      "\nreturn { composeBuildLine, composeBuildFragment," +
      " composeDomToNotation, composeLineClass };"
  )() as {
    composeBuildLine(line: string, doc: unknown, mode?: Mode): FakeNode;
    composeBuildFragment(value: string, doc: unknown, mode?: Mode): FakeNode;
    composeDomToNotation(root: FakeNode): string;
    composeLineClass(line: string): string;
  };

  function classOf(line: string): string {
    const node = scriptApi.composeBuildLine(line, fakeDoc);
    return (node.attributes ?? {}).class ?? "";
  }

  it("柱・ト書き・セリフに、それぞれの印が付く", () => {
    expect(classOf("○駅前・夜")).toBe("line script-hashira");
    expect(classOf("　太郎、ドアを開ける。")).toBe("line script-togaki");
    expect(classOf("太郎「行こう」")).toBe("line script-serifu script-role-2");
  });

  /**
   * 台詞の折り返しを「「」の下にそろえる（作者の裁定、2026-10-17）。**印を足すだけで、
   * 要素は足さない**（人物名を包むと、打っている最中にカーソルと変換がずれる）。
   * 印の数字はその行の「「」までの字数で、ルビは親文字だけを数える。
   */
  it("台詞には「「」までの字数の印が付く（ルビは親文字だけ数える）", () => {
    expect(classOf("密倉家の会長「来たか」")).toBe("line script-serifu script-role-6");
    expect(classOf("{太志|たいし}「はい」")).toBe("line script-serifu script-role-2");
  });

  it("台詞の印を足しても、行の中の要素は増えない", () => {
    const node = scriptApi.composeBuildLine("太郎「行こう」", fakeDoc);
    expect(node.childNodes.map((child) => child.nodeName)).toEqual(["#text"]);
  });

  it("ト書き・柱はゴシック、台詞のぶら下げは行ごとの印で決まる（台本と漫画の原作の画面）", () => {
    expect(scriptHtml).toContain(SCRIPT_LAYOUT_CSS);
    // 折り返しは「「」の次の字の下（「「」の位置＋1字。作者の裁定、2026-10-17）
    expect(scriptHtml).toContain(".script-serifu.script-role-2 { padding-inline-start: 3em; text-indent: -3em; }");
    // ページ・コマのゴシックは漫画の原作の画面だけ
    expect(scriptHtml).not.toContain(".manga-page, .manga-panel { font-family");
    // それ以外の種類には当てない
    const essay = buildManuscriptEditorHtml("NONCE123", "vscode-resource:", "essay");
    expect(essay).not.toContain(SCRIPT_LAYOUT_CSS);
    expect(essay).toContain("const SCRIPT_ROLE_MAX = 0;");
  });

  /**
   * 漫画の原作にも台本と同じ組み方を当てる（作者の裁定、2026-10-17）。台詞には「「」までの
   * 字数の印、ページ（■）・コマ（□）の行は「「」を含んでいても台詞にしない
   */
  it("漫画の原作の画面でも、台詞に「「」までの字数の印が付き、ページ・コマはゴシック", () => {
    const mangaHtml = buildManuscriptEditorHtml("NONCE123", "vscode-resource:", "manga");
    expect(mangaHtml).toContain(SCRIPT_LAYOUT_CSS);
    expect(mangaHtml).toContain(".manga-page, .manga-panel { font-family:");
    const code = mangaHtml.slice(mangaHtml.indexOf("<script"));
    const source = code.slice(code.indexOf("/* compose:start */"), code.indexOf("/* compose:end */"));
    const api = new Function(source + "\nreturn { composeBuildLine };")() as {
      composeBuildLine(line: string, doc: unknown, mode?: Mode): FakeNode;
    };
    const classOfManga = (line: string) => (api.composeBuildLine(line, fakeDoc).attributes ?? {}).class ?? "";
    expect(classOfManga("太郎「行こう」")).toBe("line script-serifu script-role-2");
    expect(classOfManga("□コマ1「看板の文字」")).toBe("line manga-panel");
    expect(classOfManga("　教室の全景。")).toBe("line script-togaki");
  });

  it("どれにも当たらない行には、印を付けない", () => {
    expect(classOf("太郎は駅へ向かった。")).toBe("line");
    expect(classOf("")).toBe("line");
  });

  /** 付箋（シーンメモ）と重なっても、両方の印が残る */
  it("付箋の印と一緒に付く", () => {
    expect(classOf("//「銀の時計」を出す")).toBe("line memo script-serifu script-role-2");
  });

  /** **印を付けても、本文は1文字も変わらない**（往復が一致する） */
  it("記法→DOM→記法 は、脚本でも一致する", () => {
    const body = ["○駅前・夜", "", "　{太郎|たろう}、ドアを開ける。", "太郎「行こう」"].join(
      "\n"
    );
    expect(
      scriptApi.composeDomToNotation(
        scriptApi.composeBuildFragment(body, fakeDoc)
      )
    ).toBe(body);
  });

  /**
   * 打った瞬間に当て直す（付箋と同じ道に乗せる）。行の種別は打つほど
   * 変わる（`○` を足した瞬間に柱になる）ので、組み立てのときだけでは足りない。
   */
  it("打たれたら、種別の印も当て直す", () => {
    const repaint = scriptCode.slice(
      scriptCode.indexOf("function composeRepaintMemos(")
    );
    expect(repaint.slice(0, 600)).toContain("composeLineClass(");
    // 当て直しでも、見えている字で数えるため行の入れ物を渡す（読み仮名を数えない）
    expect(repaint.slice(0, 800)).toContain("composeLineClass(texts[index], element, memoClasses[index])");
  });

  /** 脚本でない作品の画面は、これまでと変わらない */
  it("脚本以外では、印が付かない", () => {
    const node = api.composeBuildLine("○駅前・夜", fakeDoc);
    expect((node.attributes ?? {}).class ?? "").toBe("line");
  });

  it("小説の画面は、種類を渡さないときと1バイトも変わらない", () => {
    expect(
      buildManuscriptEditorHtml("NONCE123", "vscode-resource:", "novel")
    ).toBe(html);
  });
});

/**
 * 字を揃えるための印への巻き込み（作者の実機報告、2026-09-21
 * 「11の前に『あ』を入力したら縦中横への巻き込みが発生しました」）。
 *
 * 打つ前にカーソルを印の外へ逃がしていても、印のすぐ手前の境目では
 * Chromium が打った字を span の中へ入れる。**打ったあとに外す**しかなく、
 * どれを外すかを決めるのがこの判定である。
 */
describe("規則から外れた印を見つける", () => {
  const EM_DASH = String.fromCodePoint(0x2014);
  const BAR = String.fromCodePoint(0x2015);

  it("縦中横は、1〜2文字の半角のままなら外さない", () => {
    expect(api.composeMarkIsStale("tcy", "1")).toBe(false);
    expect(api.composeMarkIsStale("tcy", "11")).toBe(false);
    expect(api.composeMarkIsStale("tcy", "A5")).toBe(false);
  });

  it("**手前に字が巻き込まれたら外す**", () => {
    expect(api.composeMarkIsStale("tcy", "あ11")).toBe(true);
    expect(api.composeMarkIsStale("tcy", "11あ")).toBe(true);
  });

  it("3文字になったら外す（そもそも立てない長さ）", () => {
    expect(api.composeMarkIsStale("tcy", "123")).toBe(true);
  });

  it("空になっても外す", () => {
    expect(api.composeMarkIsStale("tcy", "")).toBe(true);
  });

  it("三点リーダは「…」1文字のときだけ残す", () => {
    expect(api.composeMarkIsStale("ellipsis", "…")).toBe(false);
    expect(api.composeMarkIsStale("ellipsis", "…あ")).toBe(true);
    expect(api.composeMarkIsStale("ellipsis", "あ…")).toBe(true);
    expect(api.composeMarkIsStale("ellipsis", "……")).toBe(true);
  });

  /** **2つの文字のどちらでもよい**（入っていた字をそのまま残す決まり） */
  it("ダッシュは U+2014 でも U+2015 でも残す", () => {
    expect(api.composeMarkIsStale("dash", EM_DASH)).toBe(false);
    expect(api.composeMarkIsStale("dash", BAR)).toBe(false);
    expect(api.composeMarkIsStale("dash", BAR + "あ")).toBe(true);
    expect(api.composeMarkIsStale("dash", "あ" + BAR)).toBe(true);
    expect(api.composeMarkIsStale("dash", "")).toBe(true);
  });

  /**
   * **続きは1つの印**（0.75.1）。以前は「1文字でなければ外す」だったので、
   * 4本続きの印を組んだ端から外していた（組み直すたびに1文字ずつへ戻る）。
   */
  it("ダッシュの続きは、何本でもそのまま残す", () => {
    expect(api.composeMarkIsStale("dash", BAR + BAR)).toBe(false);
    expect(api.composeMarkIsStale("dash", BAR + BAR + BAR + BAR)).toBe(false);
    expect(api.composeMarkIsStale("dash", EM_DASH + BAR)).toBe(false);
    // 途中にダッシュでない字が入ったら外す（打った字を巻き込んでいる）
    expect(api.composeMarkIsStale("dash", BAR + "あ" + BAR)).toBe(true);
  });

  /** かたまり（ルビ・傍点）や行の印には関わらない */
  it("知らない印には手を出さない", () => {
    expect(api.composeMarkIsStale("emphasis", "あ")).toBe(false);
    expect(api.composeMarkIsStale("line", "あ")).toBe(false);
  });

  it("規則の写しを作らず、TCY_RUN_PATTERN から組む", () => {
    expect(source).toContain('new RegExp("^(?:" + TCY_RUN_PATTERN + ")$")');
  });
});

/**
 * **変換中（IME）の字に色を置かない**（作者の依頼、2026-09-24。0.74.11 で
 * 入れた塗りを取り除いた。設計書6.34.5）。
 *
 * ノートPCの実機（0.82.6）で、横書きの変換中に置いた黄色の下地が字とずれた
 * （「あいうえおかき」を変換中、黄色が「あいうえお」までで「かき」に届かない）。
 * 作者「入力の反応がわずかに悪い気がするので、文字の変換時の色替えはいらない。
 * やめましょう」。
 *
 * 塗りを消すだけでなく、**変換中に走る処理そのものを残さない**ことを見張る
 * ——反応の悪さは、compositionupdate の度に全文の位置一覧を数え直していた
 * ことが効いていた可能性がある。用語の色付け・読み上げの塗りは残す。
 */
describe("変換中の字に色を置かない（作者の依頼、2026-09-24）", () => {
  it("変換中の塗りの定義が無い", () => {
    expect(html).not.toContain("novelai-composing");
    expect(html).not.toContain("rgba(255, 200, 0, 0.35)");
  });

  it("用語の色付けと読み上げの塗りは残っている", () => {
    expect(html).toContain("::highlight(novelai-term-character)");
    expect(html).toContain("::highlight(novelai-reading)");
  });

  /**
   * 変換の途中の出来事を拾わない（拾えば、1字打つたびに何かが走る）。
   *
   * **例外はIMEの読みを覚える1か所だけ**（設計書6.42.2。2026-10-24）。そこは
   * 変換中の字が「かなだけ」なら変数へ覚えるだけで、全文を数えず画面の要素にも
   * 触らない（中身は manuscriptEditorImeReading.test.ts が見張る）。カーソルの所を
   * 読むのは変換の始まりの1回だけで、それもカーソルのある1行の中に限る。ほかの所で
   * 拾い始めたら、ここが落ちる
   */
  it("compositionupdate を拾うのは、IMEの読みを覚える1か所だけ", () => {
    const start = html.indexOf("/* ime-reading:start */");
    const end = html.indexOf("/* ime-reading:end */");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = html.slice(start, end);
    const outside = html.slice(0, start) + html.slice(end);
    expect(outside).not.toMatch(/addEventListener\(\s*"compositionupdate"/);
    expect(block.match(/addEventListener\(\s*"compositionupdate"/g)).toHaveLength(1);
  });

  /**
   * 語の読みの提案（設計書6.42.2。2026-10-25）で直前の字を添えるようにしても、
   * **変換中（compositionupdate）では何も読まない**決まりは変えない。直前の字は
   * 変換の始まりの1回で読んだものを、確定のときに添えるだけ
   */
  it("直前の字を添えるのは確定のときで、変換中には読まない", () => {
    const start = html.indexOf("/* ime-reading:start */");
    const end = html.indexOf("/* ime-reading:end */");
    const block = html.slice(start, end);
    const update = block.slice(
      block.indexOf("function imeReadingUpdate("),
      block.indexOf("function imeReadingEnd(")
    );
    expect(update).not.toMatch(/before|getSelection|imeCaretContext|textContent/);
    const commit = block.slice(block.indexOf("function imeReadingEnd("));
    expect(commit).toContain("message.before = start.before");
  });

  /** 変換の始まりでは印を立てるだけ（位置を読む・数える処理を置かない） */
  it("変換の始まりでは、変換中の印を立てるだけ", () => {
    const start = html.slice(
      html.indexOf('compose.addEventListener("compositionstart"')
    );
    const body = start.slice(0, start.indexOf("});"));
    expect(body).toContain("composing = true;");
    // 下請けの関数へ回していれば、その先で何をしていても同じこと
    expect(body).not.toMatch(/compose[A-Z]\w*\(/);
    for (const heavy of [
      "getSelection",
      "composeAtoms",
      "createRange",
      "CSS.highlights",
    ]) {
      expect(body).not.toContain(heavy);
    }
  });

  it("変換の終わりに、消すべき塗りを探していない", () => {
    const end = html.slice(
      html.indexOf('compose.addEventListener("compositionend"')
    );
    expect(end.slice(0, 400)).toContain("composing = false;");
    expect(html).not.toContain("composeClearComposing");
    expect(html).not.toContain("composeComposingStart");
  });

  /**
   * **カーソルの行の知らせも、変換中は数えない。** selectionchange は変換中も
   * 字が動くたびに起き、組んで書く面ではそのたびに（打鍵で捨てられた）
   * 位置の一覧を全文から数え直す。4万字の原稿では打つ手に効く。
   * 行は変換中に変わらないので、確定のあとの知らせで足りる。
   */
  it("カーソルの行を知らせる処理は、変換中は数えずに見送る", () => {
    const notify = html.slice(html.indexOf("function notifyCaret("));
    const body = notify.slice(0, notify.indexOf("caretLine()"));
    // 右傍線の入力欄の変換中も数えない（この欄の変換は composing に立たない）
    expect(body).toContain("if (composing || (rlOn && rlSession.isComposing())) return;");
  });
});

/** 巻き込まれた印を外す道が、打鍵と確定の両方に繋がっているか */
describe("巻き込まれた印を、打ったあとに外す", () => {
  it("打たれたら外す（変換中を除く）", () => {
    const listener = html.slice(
      html.indexOf('compose.addEventListener("input", function (event) {')
    );
    const body = listener.slice(0, 500);
    expect(body).toContain('if (holdForComposition(event, "組んで書く")) return;');
    expect(body).toContain("composeUnwrapStaleMarks();");
    // 変換中に触らないことは、関数の側でも念を押してある
    const unwrap = html.slice(html.indexOf("function composeUnwrapStaleMarks("));
    expect(unwrap.slice(0, 400)).toContain("if (composing) return;");
  });

  it("確定したあとにも1回やる", () => {
    const end = html.slice(
      html.indexOf('compose.addEventListener("compositionend"')
    );
    expect(end.slice(0, 700)).toContain("composeUnwrapStaleMarks();");
  });

  /** 外すと DOM が変わる。**カーソルは記法の位置で覚えて、位置で戻す** */
  it("カーソルを覚えてから外し、戻す", () => {
    const unwrap = html.slice(html.indexOf("function composeUnwrapStaleMarks("));
    const body = unwrap.slice(0, 1800);
    expect(body).toContain("const at = composeSelectionNow();");
    expect(body).toContain("composeRestoreCaret(at);");
    expect(body).toContain("composeInvalidate();");
  });
});

/**
 * 写す・貼る（設計書6.12.8。0.74.12、素のテキストの形は 2026-09-25 朝の裁定）。
 *
 * 作者の裁定（2026-09-21）：「通常のコピー」＝「text とルビ等を持った
 * コピーで、メモにコピーしたら字だけ、ルビが可能なエディターに貼り付けたら
 * ルビごと」。**クリップボードに3つ同時に載せ、貼り先が選ぶ。**
 *
 * **素のテキスト（text/plain）の形は 2026-09-25 朝に改めた。** 字だけに
 * すると、素のテキストエディターへ貼ったときにルビが消える（実機確認リスト
 * F-27）。作者の答えは「記法（｜漢字《かんじ》）ごと貼りたい」。
 * `{漢字|かんじ}`（拡張機能の中だけの記法）ではなく、**投稿サイトの記法**で
 * 載せる——0.74.12 より前は `{漢字|かんじ}` がメモ帳へそのまま入っていた。
 */
describe("写すときの3つの形", () => {
  const line = "　{灯|あかり}は{{確かに}}見た。";

  it("記法つきの素のテキスト・HTML・記法の3つが、同時に載る", () => {
    const payloads = api.composeCopyPayloads(line);

    // ① 素のテキスト。投稿サイトの記法で、ルビも傍点も残る（メモ帳・素のエディタへ貼る形）
    expect(payloads.plain).toBe("　｜灯《あかり》は《《確かに》》見た。");
    // ② HTML。ルビを組めるエディタ（Word など）へ貼ると、これまでどおりルビごと入る
    expect(payloads.html).toBe(
      "　<ruby>灯<rt>あかり</rt></ruby>は" +
        '<em class="emphasis">確かに</em>見た。'
    );
    // ③ 記法。この面へ貼り戻すと、元どおりになる
    expect(payloads.notation).toBe(line);
  });

  it("読み仮名は、記法の中に収まる（本文へ地の文として混ざらない）", () => {
    // 「雪ゆき」と並ぶと、貼った先で読み仮名が本文になる
    const plain = api.composeCopyPayloads("{雪|ゆき}").plain;
    expect(plain).toBe("｜雪《ゆき》");
    expect(plain).not.toContain("雪ゆき");
  });

  it("傍点は、作品の投稿先の書き方に合わせる（なろう・アルファポリスはルビで代用）", () => {
    // 傍点だけはサイトによって書き方が違う（core/ruby.ts の toSiteNotation と同じ）
    expect(api.composeCopyPayloads(line, "curly", "narou").plain).toBe(
      "　｜灯《あかり》は｜確かに《・・・》見た。"
    );
    expect(api.composeCopyPayloads(line, "curly", "kakuyomu").plain).toBe(
      "　｜灯《あかり》は《《確かに》》見た。"
    );
  });

  it("投稿サイトの記法（.txt）は、書いてあるとおりに載る", () => {
    // .txt は投稿サイトの形をそのまま保つ決まり。縦線を省いたルビや傍点の
    // 書き方も作者が選んだものなので、書き換えない
    const site = "　｜灯《あかり》は《《確かに》》見た。漢字《かんじ》";
    const payloads = api.composeCopyPayloads(site, "site", "narou");

    expect(payloads.plain).toBe(site);
    expect(payloads.html).toContain("<ruby>灯<rt>あかり</rt></ruby>");
    expect(payloads.notation).toBe(site);
  });

  /**
   * 原稿エディター同士の貼り付け（2026-09-25 の裁定で確かめる2点目）。
   * **自前の形が先に読まれる**ので、素のテキストを記法つきにしても、
   * 記法が二重（｜｜灯《あかり》《あかり》など）にはならない。
   */
  it("この面へ貼り戻すと、記法が二重にならず元どおりになる", () => {
    for (const [value, mode] of [
      [line, "curly"],
      ["　｜灯《あかり》は《《確かに》》見た。", "site"],
    ] as const) {
      const payloads = api.composeCopyPayloads(value, mode);
      const clipboard = {
        getData: (flavor: string) =>
          ({
            [api.COMPOSE_NOTATION_FLAVOR]: payloads.notation,
            "text/plain": payloads.plain,
            "text/html": payloads.html,
          })[flavor] ?? "",
      };
      expect(api.composePastePick(clipboard)).toBe(value);
    }
  });

  /**
   * 傍点の書き方は拡張機能側が作品の投稿先から決めて送る（`copyEmphasisFor`）。
   * **送る側と受ける側と写す側の3か所が繋がっていないと、いつもカクヨムの形になる。**
   */
  it("傍点の書き方は、拡張機能側から届いたものを写すときに使う", () => {
    expect(html).toContain("composeCopyEmphasis = message.copyEmphasis;");
    const copy = html.slice(html.indexOf("function composeCopyNotation("));
    expect(copy.slice(0, 1600)).toContain("composeCopyEmphasis");
    const host = readFileSync("src/features/manuscriptEditor.ts", "utf8");
    expect(host).toContain("const emphasis = await copyEmphasis;");
    expect(host).toContain("copyEmphasis: emphasis,");
    expect(host).toContain(".then(copyEmphasisFor)");
  });

  it("複数行でも、行がずれない", () => {
    const value = "一行目。\n{二|に}行目。\n";
    const payloads = api.composeCopyPayloads(value);

    expect(payloads.plain).toBe("一行目。\n｜二《に》行目。\n");
    // HTMLの側は、行の区切りを br にする（貼り先で1行に潰れない）
    expect(payloads.html.split("<br>")).toHaveLength(3);
    expect(payloads.notation).toBe(value);
  });

  it("HTMLへ載せるとき、記号を逃がす", () => {
    // 本文に < や & が出るのは珍しくない。逃がさないと、貼り先で
    // 本文の一部がタグとして読まれる
    const payloads = api.composeCopyPayloads("a<b & c>d");

    expect(payloads.html).toBe("a&lt;b &amp; c&gt;d");
    // 字だけの側は本文そのまま（逃がさない）
    expect(payloads.plain).toBe("a<b & c>d");
  });

  it("書きかけの記法は、字だけの側にも記法のまま残る", () => {
    // 読み仮名が空のルビ。**字を減らさない**（composeParts と同じ扱い）
    expect(api.composeCopyPayloads("{漢字|}").plain).toBe("{漢字|}");
  });
});

describe("貼り付けは、自前の形を先に読む", () => {
  /** クリップボードの偽物。持っていない形には空文字を返す */
  const clipboard = (held: Record<string, string>) => ({
    getData: (flavor: string) => held[flavor] ?? "",
  });

  it("自前の形があれば、記法が戻る", () => {
    const picked = api.composePastePick(
      clipboard({
        [api.COMPOSE_NOTATION_FLAVOR]: "{灯|あかり}",
        "text/plain": "灯",
      })
    );

    expect(picked).toBe("{灯|あかり}");
  });

  it("自前の形が無ければ、これまでどおり平文", () => {
    // 外から来たものは記法を持っていない。平文として入る
    expect(api.composePastePick(clipboard({ "text/plain": "ふつうの字" }))).toBe(
      "ふつうの字"
    );
  });

  it("クリップボードが読めないときは空文字（本文を壊さない）", () => {
    expect(api.composePastePick(null)).toBe("");
  });
});

/**
 * **画面に見えている字は、必ず本文に入る**（作者の実機報告、2026-10-01）。
 *
 * 縦書きの組んで書く面で打った約100字（段落2つ）が、画面には見えていたのに
 * ファイルにも「本文をコピー」の写しにも入っていなかった。写しは
 * composeDomToNotation の結果そのものなので、**DOM の読み方が字を
 * 落としていないか**を、contenteditable・IME・スリープ明けが作りうる形を
 * 並べて確かめる。
 *
 * 比べるのは「見えている素の字」（テキスト節点をすべてつないだもの）と、
 * 「記法の本文を素の字へ戻したもの」（ルビは親文字＋読み仮名、傍点は
 * 親文字）。改行と空白は形によって揺れるので除いて比べる——ここで見たいのは
 * **字が落ちていないか**だけである。
 */
describe("見えている字は、記法の本文に必ず入る", () => {
  /** 見えている素の字（rt の読み仮名も画面に出ているので数える） */
  function shownPlain(node: FakeNode): string {
    if (node.nodeType === 3) return node.nodeValue ?? "";
    if (node.nodeType !== 1 && node.nodeType !== 11) return "";
    let value = "";
    for (const kid of node.childNodes) value += shownPlain(kid);
    return value;
  }

  /** 記法の本文を素の字へ戻す */
  function notationPlain(value: string, mode?: Mode): string {
    let plain = "";
    for (const line of value.split("\n")) {
      for (const part of api.composeParts(line, mode)) {
        if (part.kind === "text") plain += part.src;
        else if (part.kind === "ruby") plain += part.base + part.reading;
        else plain += part.base;
      }
    }
    return plain;
  }

  /** 改行と空白（&nbsp; を含む）を除く */
  function squash(value: string): string {
    return value.replace(/[\s ]/g, "");
  }

  function expectNoLoss(root: FakeNode, mode?: Mode): string {
    const notation = api.composeDomToNotation(root);
    expect(squash(notationPlain(notation, mode))).toBe(squash(shownPlain(root)));
    return notation;
  }

  const LONG_A =
    "夜明けの坂を上りきると、町の屋根がいっせいに光った。灯はそこで足を止め、" +
    "背負った荷を下ろして息を整えた。";
  const LONG_B =
    "風が変わった。遠くで鐘が鳴り、誰かが名前を呼んでいる気がした。" +
    "振り返っても、坂の下には朝靄しかなかった。";

  it("Enter で生まれた div が、段落の中に入れ子になっている", () => {
    const root = fragment([
      element("p", [
        text("前の行"),
        element("div", [text(LONG_A)]),
        element("div", [text(LONG_B)]),
      ]),
    ]);
    expect(expectNoLoss(root)).toBe("前の行\n" + LONG_A + "\n" + LONG_B);
  });

  it("div の中に p が入れ子になっている", () => {
    const root = fragment([
      element("div", [element("p", [text(LONG_A)]), element("p", [text(LONG_B)])]),
    ]);
    expectNoLoss(root);
  });

  it("br だけの行を挟んだ段落", () => {
    const root = fragment([
      element("p", [text(LONG_A)]),
      element("div", [element("br")]),
      element("div", [text(LONG_B), element("br")]),
    ]);
    expect(expectNoLoss(root)).toBe(LONG_A + "\n\n" + LONG_B);
  });

  it("確定した字が span（style 付き・data-* 無し）に包まれている", () => {
    const root = fragment([
      element("p", [
        text("あ"),
        element("span", [text(LONG_A)], { style: "font-size: 16px;" }),
        element("span", [element("span", [text(LONG_B)])]),
      ]),
    ]);
    expect(expectNoLoss(root)).toBe("あ" + LONG_A + LONG_B);
  });

  it("font・b・i・u・mark・未知のタグに包まれている", () => {
    const root = fragment([
      element("p", [
        element("font", [text("一")], { color: "#000" }),
        element("b", [text("二")]),
        element("i", [text("三")]),
        element("u", [text("四")]),
        element("mark", [text("五")]),
        element("x-unknown", [text("六")]),
      ]),
    ]);
    expect(expectNoLoss(root)).toBe("一二三四五六");
  });

  it("根の直下（入れ物の外）にテキスト節点がある", () => {
    const root = fragment([
      element("p", [text("あ")]),
      text(LONG_A),
      element("p", [text("い")]),
      text(LONG_B),
    ]);
    expectNoLoss(root);
  });

  it("根の直下のテキストだけ（入れ物が1つも無い）", () => {
    const root = fragment([text(LONG_A), element("br"), text(LONG_B)]);
    expect(expectNoLoss(root)).toBe(LONG_A + "\n" + LONG_B);
  });

  it("ルビ・傍点の外（前後）に打った字", () => {
    const line = api.composeBuildLine("あ{漢|かん}い{{強調}}う", fakeDoc);
    line.childNodes.push(text(LONG_A));
    line.childNodes.unshift(text(LONG_B));
    expect(expectNoLoss(fragment([line]))).toBe(
      LONG_B + "あ{漢|かん}い{{強調}}う" + LONG_A
    );
  });

  it("縦中横・三点リーダ・ダッシュの素の span の中に打った字", () => {
    const line = api.composeBuildLine("3月12日……――", fakeDoc);
    // 素の span（data-src なし）の中へ字が入った形
    for (const kid of line.childNodes) {
      if (kid.nodeType === 1) kid.childNodes.push(text("字"));
    }
    expectNoLoss(fragment([line]));
  });

  it("付箋の行の中に打った字", () => {
    const root = build("// あとで直す\nふつうの行");
    root.childNodes[0].childNodes.push(text(LONG_A));
    expectNoLoss(root);
  });

  it("コメント節点は見えないので数えない（落としてよい）", () => {
    const comment: FakeNode = {
      nodeType: 8,
      nodeName: "#comment",
      nodeValue: "見えない",
      childNodes: [],
    };
    const root = fragment([element("p", [text("あ"), comment, text("い")])]);
    expect(api.composeDomToNotation(root)).toBe("あい");
  });

  /* ── かたまり（ルビ・傍点）の中 ── */

  it("ルビの親文字の側（rt の手前）に字が入った", () => {
    const line = api.composeBuildLine("あ{漢|かん}い", fakeDoc);
    const ruby = line.childNodes[1];
    ruby.childNodes.splice(1, 0, text(LONG_A));
    expectNoLoss(fragment([line]));
  });

  it("ルビの読み仮名（rt）の中に字が入った", () => {
    const line = api.composeBuildLine("{漢|かん}", fakeDoc);
    const rt = line.childNodes[0].childNodes[1];
    rt.childNodes.push(text("じ"));
    expect(expectNoLoss(fragment([line]))).toBe("{漢|かんじ}");
  });

  it("ルビの後ろ（ruby 要素の最後の子）に字が入った", () => {
    const line = api.composeBuildLine("{漢|かん}", fakeDoc);
    line.childNodes[0].childNodes.push(text(LONG_A));
    // rt より後ろの字は、ルビの付かない普通の字に見える。ルビの後ろの平文になる
    expect(expectNoLoss(fragment([line]))).toBe("{漢|かん}" + LONG_A);
  });

  it("ルビの後ろに Enter の入れ物ごと入った（2段落）", () => {
    const line = api.composeBuildLine("{漢|かん}", fakeDoc);
    line.childNodes[0].childNodes.push(
      element("div", [text(LONG_A)]),
      element("div", [text(LONG_B)])
    );
    expect(expectNoLoss(fragment([line]))).toBe(
      "{漢|かん}\n" + LONG_A + "\n" + LONG_B
    );
  });

  it("傍点の中に字が入った", () => {
    const line = api.composeBuildLine("{{強調}}", fakeDoc);
    line.childNodes[0].childNodes.push(text("した"));
    expect(expectNoLoss(fragment([line]))).toBe("{{強調した}}");
  });

  it("傍点の中に長い字が入った（記法として読めなくても字は残す）", () => {
    const line = api.composeBuildLine("{{強調}}", fakeDoc);
    line.childNodes[0].childNodes.push(text(LONG_A));
    expectNoLoss(fragment([line]));
  });

  it("組み直したかたまりには印が付く（中の字が組んだときのままなら付かない）", () => {
    const line = api.composeBuildLine("{漢|かん}{{強調}}", fakeDoc);
    const before = api.composeAtoms(fragment([line]));
    expect(before.some((atom) => (atom as { repaired?: boolean }).repaired)).toBe(false);
    line.childNodes[1].childNodes.push(text("点"));
    const after = api.composeAtoms(fragment([line]));
    expect(after.map((atom) => (atom as { repaired?: boolean }).repaired)).toEqual([
      false,
      true,
    ]);
  });

  it("投稿サイトの記法（.txt）のルビ・傍点の中に字が入った", () => {
    const line = api.composeBuildLine("｜漢《かん》《《強調》》", fakeDoc, "site");
    line.childNodes[0].childNodes.splice(1, 0, text("字"));
    line.childNodes[1].childNodes.push(text("点"));
    expect(expectNoLoss(fragment([line]), "site")).toBe(
      "｜漢字《かん》《《強調点》》"
    );
  });

  /*
    傍点の語の中で打つために開いたかたまり（data-open。作者の裁定 2026-10-04、
    設計書6.25.9）。開いている間に作者が中の字を消し切ったら、語は消えたのであって、
    元の記法を出すと消した語が戻る
  */
  it("開いた傍点のかたまりの中の字を消し切ったら、語は本文から消える", () => {
    const line = api.composeBuildLine("あ{{強調}}い", fakeDoc);
    const emphasis = line.childNodes[1];
    emphasis.setAttribute?.("data-open", "1");
    emphasis.childNodes.splice(0, emphasis.childNodes.length);
    expect(api.composeDomToNotation(fragment([line]))).toBe("あい");
  });

  it("開いていないかたまりが空なのは見えないだけなので、元の記法を出す（今までどおり）", () => {
    const line = api.composeBuildLine("あ{{強調}}い", fakeDoc);
    const emphasis = line.childNodes[1];
    emphasis.childNodes.splice(0, emphasis.childNodes.length);
    expect(api.composeDomToNotation(fragment([line]))).toBe("あ{{強調}}い");
  });

  it("開いた傍点のかたまりの中に打った字は、傍点の語の中に増える", () => {
    const line = api.composeBuildLine("あ{{強調}}い", fakeDoc);
    const emphasis = line.childNodes[1];
    emphasis.setAttribute?.("data-open", "1");
    emphasis.childNodes[0].nodeValue = "強あ調";
    expect(api.composeDomToNotation(fragment([line]))).toBe("あ{{強あ調}}い");
  });

  it("かたまりの中が組んだときのままなら、記法をそのまま出す", () => {
    const value = "あ{漢|かん}い{{強調}}う\n｜x";
    expect(round(value)).toBe(value);
  });
});

/**
 * 字の見張り（作者の実機報告、2026-10-01）。直列化がまだ知らない形で字を
 * 落としても、**本文と画面の字数を別の道で数えて**気づけるようにする。
 */
describe("本文と画面の字数の見張り", () => {
  it("組んだときのままなら食い違わない（記法の印は数えない）", () => {
    const value = "あ{漢|かん}い{{強調}}う\n\n3月12日……――\n// メモ";
    const root = build(value);
    expect(api.composePlainMismatch(root, api.composeDomToNotation(root))).toBeNull();
    const site = "｜漢《かん》《《強調》》漢字《かんじ》";
    const siteRoot = build(site, "site");
    expect(
      api.composePlainMismatch(siteRoot, api.composeDomToNotation(siteRoot), "site")
    ).toBeNull();
  });

  it("かたまりの中に字が入っても、直列化が拾うので食い違わない", () => {
    const line = api.composeBuildLine("{漢|かん}", fakeDoc);
    line.childNodes[0].childNodes.push(text("見えている字"));
    const root = fragment([line]);
    expect(api.composePlainMismatch(root, api.composeDomToNotation(root))).toBeNull();
  });

  it("本文に入っていない字があれば、両方の字数と画面の字を返す", () => {
    const root = fragment([
      element("p", [text("あい")]),
      element("p", [element("br")]),
      element("div", [text("うえ"), element("br"), text("お")]),
    ]);
    // 直列化が「お」を落としたつもりの本文
    const found = api.composePlainMismatch(root, "あい\n\nうえ");
    expect(found).toEqual({
      shown: "あい\n\nうえ\nお",
      shownCount: 5,
      builtCount: 4,
    });
  });

  it("画面の字はかたまりの中も読む（読み仮名を含め、rp は除く）", () => {
    const root = fragment([
      element("p", [
        element(
          "ruby",
          [text("漢"), element("rp", [text("(")]), element("rt", [text("かん")])],
          { "data-src": "{漢|かん}" }
        ),
      ]),
    ]);
    expect(api.composeShownPlainText(root)).toBe("漢かん");
  });

  it("送る前と「本文をコピー」で見張る", () => {
    // 送る前：同じ本文なら送らずに戻るので、その手前で見張る
    const send = code.slice(code.indexOf("function composeSend("));
    const watchAt = send.indexOf("composeWatchPlain(text);");
    expect(watchAt).toBeGreaterThan(0);
    expect(watchAt).toBeLessThan(send.indexOf("if (!force && text === current) return;"));
    // 本文をコピー：食い違っていれば画面の字も写す
    expect(code).toContain("const rescue = rescueCopyText();");
    expect(code).toContain(
      "const mismatch = composePlainMismatch(compose, text, composeNotation);"
    );
  });
});
