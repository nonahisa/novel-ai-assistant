import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import { noteHtmlToMarkdown } from "../../../src/core/noteHtmlToMarkdown";
import { noteLineRules } from "../../../src/core/noteLines";
import { noteCardFace, type NoteCardFace } from "../../../src/core/noteSurface";

/**
 * 原稿（note）の面の、書く面の見たまま（設計書6.69「書く面の見たまま編集」）。
 *
 * 記号は字のまま DOM に残し、隠すのは CSS。だから**直列化した字が元と1字も違わない**
 * ことが、この作りのいちばん大事な約束である（違えば、打っただけで原稿が書き換わる）。
 * `composeFace.test.ts` と同じく、配られる HTML（note の面の印つき）から `compose` の印の
 * 間を切り出し、偽の document で本物の関数を動かす。
 */

const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:", undefined, { noteSurface: true });
const code = html.slice(html.indexOf("<script"));
const source = code.slice(code.indexOf("/* compose:start */"), code.indexOf("/* compose:end */"));

/* ── 偽の document（composeFace.test.ts と同じ形。行の差し替えのため replaceChild を持つ） ── */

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
  replaceChild?(next: FakeNode, old: FakeNode): FakeNode;
  style?: {
    props: Record<string, string>;
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
}

function withKids(node: FakeNode): FakeNode {
  node.appendChild = (child: FakeNode) => {
    node.childNodes.push(child);
    return child;
  };
  node.replaceChild = (next: FakeNode, old: FakeNode) => {
    const at = node.childNodes.indexOf(old);
    if (at < 0) throw new Error("replaceChild: 子ではない");
    node.childNodes[at] = next;
    return old;
  };
  return node;
}

function element(name: string): FakeNode {
  const attributes: Record<string, string> = {};
  const props: Record<string, string> = {};
  return withKids({
    nodeType: 1,
    nodeName: name.toUpperCase(),
    childNodes: [],
    attributes,
    getAttribute: (key) => (Object.prototype.hasOwnProperty.call(attributes, key) ? attributes[key] : null),
    setAttribute: (key, value) => {
      attributes[key] = value;
    },
    removeAttribute: (key) => {
      delete attributes[key];
    },
    style: {
      props,
      setProperty: (key, value) => {
        props[key] = value;
      },
      removeProperty: (key) => {
        delete props[key];
      },
    },
  });
}

function text(value: string): FakeNode {
  return { nodeType: 3, nodeName: "#text", nodeValue: value, childNodes: [] };
}

const fakeDoc = {
  createElement: (name: string) => element(name),
  createTextNode: (value: string) => text(value),
  createDocumentFragment: () => withKids({ nodeType: 11, nodeName: "#document-fragment", childNodes: [] }),
};

type Mode = "curly" | "site";

interface Point {
  node: FakeNode;
  offset: number;
}

interface Api {
  composeBuildFragment(value: string, doc: unknown, mode?: Mode): FakeNode;
  composeDomToNotation(root: FakeNode): string;
  composeAtoms(root: FakeNode): unknown[];
  composeOffsetToPoint(atoms: unknown[], offset: number): Point | null;
  composePointToOffset(atoms: unknown[], node: FakeNode, offset: number): number;
  composePlainMismatch(root: FakeNode, notation: string, mode?: Mode): unknown;
  composeNormalizeNewlines(value: string): string;
  noteFixPoint(root: FakeNode, point: Point): boolean;
  noteRefreshRows(root: FakeNode, rows: FakeNode[], notation: string, doc: unknown, mode?: Mode): string;
  setNoteImages(map: Record<string, string>): void;
  setNoteTitle(from: number, hint: string): void;
  /** 画面の受け口（noteTakeCards）へ、拡張機能からの便を渡す */
  takeCards(message: unknown): void;
}

/** 便の受け口は compose の印の外にあるので、配られる台本からその関数だけを切り出す */
const takeFrom = code.indexOf("  function noteTakeCards(message) {");
const takeSource = code.slice(takeFrom, code.indexOf("\n  }\n", takeFrom) + 4);

const api = new Function(
  source +
    // 受け口が使う、画面の側の名前（書く面が開いていない扱いにして、控えだけを更新させる）
    "\nconst composing = false, composeOn = false, noteCardCountNow = function () { return 0; };" +
    "\nlet noteCardCount = 0;\n" +
    takeSource +
    "\nreturn { takeCards: noteTakeCards, composeBuildFragment, composeDomToNotation, composeAtoms, composeOffsetToPoint," +
    " composePointToOffset, composePlainMismatch, composeNormalizeNewlines, noteFixPoint, noteRefreshRows," +
    " setNoteImages: function (m) { noteImageUris = m; }," +
    " setNoteTitle: function (f, h) { noteTitleFrom = f; noteTitleHint = h; } };"
)() as Api;

const rules = noteLineRules();
const FENCE = "```";

function build(value: string, mode: Mode = "curly"): FakeNode {
  return api.composeBuildFragment(value, fakeDoc, mode);
}

function classOf(node: FakeNode): string {
  return node.getAttribute?.("class") ?? "";
}

/** 見たままの見本。どれも「直列化した字が元と1字も違わない」こと */
const SAMPLES: string[] = [
  "## 大見出し",
  "### 小見出し",
  "# 題",
  "#### 更に小さい",
  "> 引用の行",
  "> 引用\n>\n> 続き",
  "- 箇条書き\n- 二つ目",
  "* 星の箇条書き",
  "1. 一つ目\n2. 二つ目",
  "- ご\n  ろく\n- ",
  "1. 番\n   **続き**と{漢字|かんじ}\n  \n後",
  "12) 十二",
  "前**太字**後",
  "前~~取り消し~~後",
  "[リンク](https://note.com/)",
  "![猫](画像 001.png)",
  "![](a.png)",
  "[目次]",
  "---",
  `${FENCE}js\n## 見出しではない\n**太字でもない**\n${FENCE}`,
  // くせのある形
  "#見出しではない",
  "**片方だけ",
  "***太字斜体***",
  "**{漢字|かんじ}**",
  "前**あ{漢字|かんじ}い**後",
  "**~~入れ子~~**",
  "**a~~b**c~~",
  "// メモの行 **太字**",
  "## 見出し\n// メモ\n本文",
  "<!-- 囲みの\n## メモ -->",
  "- ",
  "## ",
  "1. ",
  "> ",
  "",
  "\n\n",
  "## 見出し\n\n本文の行\n- 項目\n\n![絵](e.png)\n\n**太字**の文",
  "## 見出しの中の**太字**と{{傍点}}",
  "**12**と……と――",
  "**あ𠮷い**",
];

describe("記法→DOM→記法 が元と1字も違わない", () => {
  // 合わない本文を当てると、書く面を閉じて「書く」面へ戻ってしまう（composeBuildChecked）。nbsp などを残さない
  it("書式つきの貼り付けで直した字も、組んで戻すと同じ", () => {
    const html =
      "<p>一&nbsp;&nbsp;二&#13;&#1;\u2028三<br>&nbsp;<b>太&nbsp;</b><ruby>漢&nbsp;<rt>かん</rt></ruby></p><p>&nbsp;</p>" +
      '<ul><li>あ<br>&nbsp;い</li></ul><pre>a&nbsp;b\tc</pre><p><a href="https://a.example/&nbsp;x">リ&nbsp;ンク</a></p>';
    const text = noteHtmlToMarkdown(html).text;
    expect(text).toContain("**太**");
    expect(api.composeDomToNotation(build(text))).toBe(text);
    expect(text).not.toMatch(/[\u00a0\r]/);
  });

  it.each(SAMPLES)("%j", (sample) => {
    for (const mode of ["curly", "site"] as const) {
      const root = build(sample, mode);
      expect(api.composeDomToNotation(root), mode).toBe(sample);
      // 字数の見張り（composePlainCountMismatch）も食い違わない
      expect(api.composePlainMismatch(root, sample, mode), mode).toBeNull();
    }
  });

  it("CRLF の本文も、改行をそろえた本文として往復する（安全弁と同じ扱い）", () => {
    const crlf = "## 見出し\r\n- 項目\r\n**太字**\r\n";
    const wanted = api.composeNormalizeNewlines(crlf);
    expect(api.composeDomToNotation(build(wanted))).toBe(wanted);
  });

  it(".txt の記法（投稿サイトの形）のルビが太字の中にあっても往復する", () => {
    const sample = "**｜漢字《かんじ》**と《《傍点》》";
    expect(api.composeDomToNotation(build(sample, "site"))).toBe(sample);
  });
});

describe("組み上がりの形", () => {
  it("見出し：頭の記号は隠す入れ物、行は大見出しの印", () => {
    const row = build("## 見出し").childNodes[0];
    expect(row.nodeName).toBe("P");
    expect(classOf(row)).toContain("nl-h2");
    expect(classOf(row.childNodes[0])).toBe("nmk nmk-head");
    expect(row.childNodes[0].childNodes[0].nodeValue).toBe("## ");
    expect(row.childNodes[1].nodeValue).toBe("見出し");
    expect(classOf(build("#### 小").childNodes[0])).toContain("nl-h3");
  });

  it("隠す入れ物・飾りの入れ物は素の span（contenteditable も data-src も持たない）", () => {
    const root = build("## 前**太字**と~~線~~");
    const spans: FakeNode[] = [];
    const walk = (node: FakeNode) => {
      for (const kid of node.childNodes) {
        if (kid.nodeName === "SPAN") spans.push(kid);
        walk(kid);
      }
    };
    walk(root);
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) {
      expect(span.getAttribute?.("contenteditable")).toBeNull();
      expect(span.getAttribute?.("data-src")).toBeNull();
    }
    // 行は p 1つのまま（h2・blockquote・li を使わない）
    expect(root.childNodes.map((node) => node.nodeName)).toEqual(["P"]);
  });

  it("太字の中のルビは、太字の入れ物の中のかたまり", () => {
    const row = build("**{漢字|かんじ}**").childNodes[0];
    expect(row.childNodes.map(classOf)).toEqual(["nmk", "nb", "nmk"]);
    expect(row.childNodes[1].childNodes[0].nodeName).toBe("RUBY");
  });

  it("項目の続き：頭の空白は書いてある数のまま隠し、行の印は nl-cont（「・」の無い行）", () => {
    const [, row, empty] = build("- ご\n   ろく\n  ").childNodes;
    expect(classOf(row)).toContain("nl-cont");
    expect(classOf(row)).not.toContain("nl-bullet");
    expect(classOf(row.childNodes[0])).toBe("nmk nmk-head");
    expect(row.childNodes[0].childNodes[0].nodeValue).toBe("   ");
    // 中身の無い続きは、カーソルの置き場所に詰め物の br
    expect(empty.childNodes.map((kid) => kid.nodeName)).toEqual(["SPAN", "BR"]);
  });

  it("箇条書きの段：2段目から nl-d1〜nl-d4 の印（続きの行も同じ段。いちばん外では付かない）", () => {
    const rows = build("- 親\n  - 子\n    続き\n    1. 孫").childNodes;
    expect(rows.map((row) => /nl-d\d/.exec(classOf(row))?.[0])).toEqual([undefined, "nl-d1", "nl-d1", "nl-d2"]);
  });

  it("見える中身の無い行は、最後に詰め物の br", () => {
    api.setNoteImages({ "a.png": "https://file.vscode-resource.example/a.png" });
    for (const sample of ["## ", "- ", "![猫](a.png)"]) {
      const row = build(sample).childNodes[0];
      expect(row.childNodes[row.childNodes.length - 1].nodeName, sample).toBe("BR");
    }
    api.setNoteImages({});
  });

  it("番号つきは書いてある番号を印に持つ", () => {
    const row = build("3) 三つ目").childNodes[0];
    expect(classOf(row)).toContain("nl-num");
    expect(row.getAttribute?.("data-nl-num")).toBe("3)");
  });

  it("画像の行：在り処が届いていれば字を隠して CSSOM の変数で入れ、届いていなければ字のまま見せる", () => {
    api.setNoteImages({});
    const none = build("![猫](a.png)").childNodes[0];
    // 届いていない：ふつうの行（字が見える。空の枠も出さない）
    expect(classOf(none)).toBe("line");
    expect(none.style?.props["--nl-img"]).toBeUndefined();
    expect(none.childNodes.map((node) => node.nodeName)).toEqual(["#text"]);
    api.setNoteImages({ "a.png": "https://file.vscode-resource.example/a.png" });
    const shown = build("![猫](a.png)").childNodes[0];
    expect(classOf(shown)).toContain("nl-image");
    expect(classOf(shown.childNodes[0])).toBe("nmk nmk-head");
    expect(shown.style?.props["--nl-img"]).toBe('url("https://file.vscode-resource.example/a.png")');
    // url("…") を閉じる字を含む場所は、届いていないのと同じ（字のまま見せる）
    api.setNoteImages({ "a.png": 'x")' });
    const broken = build("![猫](a.png)").childNodes[0];
    expect(classOf(broken)).toBe("line");
    expect(broken.style?.props["--nl-img"]).toBeUndefined();
    api.setNoteImages({});
  });

  it("画像の場所があとから届いたら、行を組み直して字を隠す（届かなくなったら字を見せる）", () => {
    api.setNoteImages({});
    const value = "前\n![猫](a.png)\n後";
    const root = build(value);
    expect(classOf(root.childNodes[1])).toBe("line");
    // update の本文で組んだあとに、画像の場所が届く（本体のリスナーが先に組むため）
    api.setNoteImages({ "a.png": "https://file.vscode-resource.example/a.png" });
    expect(api.noteRefreshRows(root, root.childNodes.slice(), value, fakeDoc, "curly")).toBe("rebuilt");
    expect(classOf(root.childNodes[1])).toContain("nl-image");
    expect(api.composeDomToNotation(root)).toBe(value);
    // 届かなくなった（ファイルが消えた等）：字のまま見せる行へ戻す
    api.setNoteImages({});
    expect(api.noteRefreshRows(root, root.childNodes.slice(), value, fakeDoc, "curly")).toBe("rebuilt");
    expect(classOf(root.childNodes[1])).toBe("line");
    expect(api.composeDomToNotation(root)).toBe(value);
  });

  it("飾りの無い行は、今までと同じ組み方（見たままの印を持たない）", () => {
    const row = build("ふつうの{行|ぎょう}").childNodes[0];
    expect(classOf(row)).toBe("line");
    expect(row.getAttribute?.("data-nl-sig")).toBeNull();
  });

  it("コードの囲みの中の ## は隠さない", () => {
    const root = build(`${FENCE}\n## 見出しではない\n${FENCE}`);
    expect(classOf(root.childNodes[1])).toContain("nl-code");
    expect(root.childNodes[1].childNodes.map((node) => node.nodeName)).toEqual(["#text"]);
  });

  it("メモの行は飾らない", () => {
    const row = build("// メモ **太字**").childNodes[0];
    expect(classOf(row)).toContain("memo");
    expect(classOf(row)).not.toContain("nl-");
    expect(row.getAttribute?.("data-nl-sig")).toBeNull();
  });
});

/** 位置が隠した字の中なら、見えている境目のどちら側に寄るか（noteFixPoint の決まり） */
function expectedAfterFix(value: string, offset: number): number {
  const lines = value.split("\n");
  const infos = rules.noteLineInfos(lines);
  let lineStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const end = lineStart + lines[i].length;
    if (offset <= end) {
      const layout = rules.noteLineLayout(lines[i], infos[i], "curly");
      const k = offset - lineStart;
      if (layout.head > 0 && k <= layout.head) return lineStart + layout.head;
      // ルビ・傍点のかたまりの中は、どの面でも境目へ寄る（ここでは見ない）
      if (/\{[^}]*$/.test(lines[i].slice(0, k)) && lines[i].slice(k).includes("}")) return -1;
      for (const range of layout.ranges) {
        for (const [s, e] of [
          [range.start, range.start + range.open],
          [range.end - range.close, range.end],
        ]) {
          if (s < k && k < e) return lineStart + e;
        }
      }
      return offset;
    }
    lineStart = end + 1;
  }
  return offset;
}

describe("カーソル（記法の位置 ↔ DOM の位置）", () => {
  const values = [
    "前\n## 見出し\n後",
    "## \n次",
    "前**太字**後\n- 項目\n1. 番号",
    "**{漢字|かんじ}**と~~線~~",
    "![猫](a.png)\n本文",
  ];

  it.each(values)("組み直したあと、同じ記法の位置へ戻る（隠した字の中は見えている側へ）：%j", (value) => {
    const root = build(value);
    const atoms = api.composeAtoms(root);
    for (let offset = 0; offset <= value.length; offset++) {
      const point = api.composeOffsetToPoint(atoms, offset);
      expect(point, String(offset)).not.toBeNull();
      if (point === null) continue;
      api.noteFixPoint(root, point);
      const expected = expectedAfterFix(value, offset);
      if (expected < 0) continue;
      expect(api.composePointToOffset(atoms, point.node, point.offset), String(offset)).toBe(expected);
    }
  });

  it("行の頭の記号の手前に置かれたカーソルは、記号の後ろ（見えている頭）へ出す", () => {
    const root = build("## 見出し");
    const row = root.childNodes[0];
    const point = { node: row, offset: 0 };
    expect(api.noteFixPoint(root, point)).toBe(true);
    expect(point).toEqual({ node: row, offset: 1 });
  });

  it("矢印で隠した記号の中へ入ったら、記号の頭なら手前・それ以外は後ろへ出す", () => {
    const root = build("前**太字**後");
    const row = root.childNodes[0];
    const open = row.childNodes[1];
    expect(classOf(open)).toBe("nmk");
    const inside = { node: open.childNodes[0], offset: 1 };
    api.noteFixPoint(root, inside);
    expect(inside).toEqual({ node: row, offset: 2 });
    const atHead = { node: open.childNodes[0], offset: 0 };
    api.noteFixPoint(root, atHead);
    expect(atHead).toEqual({ node: row, offset: 1 });
  });

  /**
   * 行の尻の太字の、閉じの記号の手前。P の中の位置（記号の手前）に置くと、Chromium は変換の途中の字を
   * 見失い、途中の字が原稿に残ったまま確定の字も入った（「か」→「書く」で「太字か書く」。画面を出さない
   * Edge で、行のどの位置でも変換が1つだけ入るかを総当たりして見つけた。2026-12-20）
   */
  it("行の尻の閉じの記号の手前は、見えている字の節点の尻へ置く（変換の途中の字が残らないように）", () => {
    const at = (value: string, offset: number) => {
      const root = build(value);
      const atoms = api.composeAtoms(root);
      const point = api.composeOffsetToPoint(atoms, offset);
      if (point === null) throw new Error("置けない");
      api.noteFixPoint(root, point);
      return { point, offset: api.composePointToOffset(atoms, point.node, point.offset) };
    };
    const bold = at("**太字**", 4);
    expect(bold.point.node.nodeValue).toBe("太字");
    expect(bold.point.offset).toBe(2);
    expect(bold.offset).toBe(4);
    // 入れ子：内側の記号の手前・記号と記号のあいだ（見た目は同じ所）とも
    expect(at("**~~字~~**", 5).point.node.nodeValue).toBe("字");
    expect(at("**~~字~~**", 7).point.node.nodeValue).toBe("字");
    // 中身がルビで終わるときは、太字の入れ物の尻
    const ruby = at("**{漢字|かんじ}**", 10);
    expect(classOf(ruby.point.node)).toBe("nb");
    expect(ruby.offset).toBe(10);
    // 後ろに見える字がある・記号のいちばん後ろなら、今までどおり
    expect(at("**太字**後", 4).point.node.nodeName).toBe("P");
    expect(at("**太字**", 6)).toMatchObject({ offset: 6 });
  });

  it("見えている所のカーソルは動かさない", () => {
    const root = build("前**太字**後");
    const visible = root.childNodes[0].childNodes[2].childNodes[0];
    const point = { node: visible, offset: 1 };
    expect(api.noteFixPoint(root, point)).toBe(false);
    expect(point.node).toBe(visible);
  });
});

describe("打ったあとの行の組み直し（noteRefreshRows）", () => {
  function rowsOf(root: FakeNode): FakeNode[] {
    return root.childNodes.slice();
  }

  it("打ち終えた「## 」で、行が見出しに組み直される（字は1字も変わらない）", () => {
    const root = build("前\nふつう");
    const row = root.childNodes[1];
    row.childNodes[0].nodeValue = "## ふつう";
    const notation = api.composeDomToNotation(root);
    expect(api.noteRefreshRows(root, rowsOf(root), notation, fakeDoc, "curly")).toBe("rebuilt");
    expect(api.composeDomToNotation(root)).toBe("前\n## ふつう");
    expect(classOf(root.childNodes[1])).toContain("nl-h2");
    expect(classOf(root.childNodes[1].childNodes[0])).toBe("nmk nmk-head");
  });

  it("閉じの ** を打ち終えたら、太字に組み直される", () => {
    const root = build("前**太字");
    root.childNodes[0].childNodes[0].nodeValue = "前**太字**";
    const notation = api.composeDomToNotation(root);
    expect(api.noteRefreshRows(root, rowsOf(root), notation, fakeDoc, "curly")).toBe("rebuilt");
    expect(root.childNodes[0].childNodes.map(classOf)).toEqual(["", "nmk", "nb", "nmk"]);
    expect(api.composeDomToNotation(root)).toBe("前**太字**");
  });

  it("隠した入れ物に字が入ったら、組み直して字を見える所へ出す", () => {
    const root = build("## 見出し");
    const hidden = root.childNodes[0].childNodes[0];
    hidden.childNodes[0].nodeValue = "## あ";
    const notation = api.composeDomToNotation(root);
    expect(notation).toBe("## あ見出し");
    expect(api.noteRefreshRows(root, rowsOf(root), notation, fakeDoc, "curly")).toBe("rebuilt");
    const row = root.childNodes[0];
    expect(row.childNodes[0].childNodes[0].nodeValue).toBe("## ");
    expect(api.composeDomToNotation(root)).toBe("## あ見出し");
  });

  it("Enter で写された印（class と data-nl-sig）の行は、本文に合わせて組み直す", () => {
    const root = build("> 引用\n後半");
    const second = root.childNodes[1];
    second.setAttribute?.("class", classOf(root.childNodes[0]));
    second.setAttribute?.("data-nl-sig", root.childNodes[0].getAttribute?.("data-nl-sig") ?? "");
    const notation = api.composeDomToNotation(root);
    expect(api.noteRefreshRows(root, rowsOf(root), notation, fakeDoc, "curly")).toBe("rebuilt");
    expect(classOf(root.childNodes[1])).toBe("line");
    expect(root.childNodes[1].getAttribute?.("data-nl-sig")).toBeNull();
  });

  it("合っている行は組み直さず、外された見たままの印だけ付け直す", () => {
    const root = build("## 見出し\n本文");
    const row = root.childNodes[0];
    row.setAttribute?.("class", "line");
    const notation = api.composeDomToNotation(root);
    expect(api.noteRefreshRows(root, rowsOf(root), notation, fakeDoc, "curly")).toBe("same");
    expect(root.childNodes[0]).toBe(row);
    expect(classOf(row)).toContain("nl-h2");
  });

  /**
   * 1打ごとに全部の行から見たままの印を外して付け直すと、外れているあいだに見出しの行が縮み、
   * 書く面が飛ぶ（2026-12-20 作者「改行などの操作で画面が大きくずれます」）。
   */
  it("合っている行の class は書き直さない（付け直しのあいだに見出しが縮んで、書く面が飛ばない）", () => {
    const root = build("## 見出し\n本文\n- 項目\n> 引用\nhttps://example.com/a");
    const written: string[] = [];
    for (const row of root.childNodes) {
      const set = row.setAttribute;
      row.setAttribute = (name, value) => {
        if (name === "class") written.push(value);
        set?.(name, value);
      };
    }
    const notation = api.composeDomToNotation(root);
    expect(api.noteRefreshRows(root, rowsOf(root), notation, fakeDoc, "curly")).toBe("same");
    expect(written).toEqual([]);
    // 台本の付け直し（composeRepaintMemos）は、見たままの印を知らない class を書く前に返る
    const from = code.indexOf("function composeRepaintMemos(");
    const repaint = code.slice(from, code.indexOf("\n  }\n", from));
    const left = repaint.indexOf("if (noteAfterRepaint(rows)) return;");
    expect(left).toBeGreaterThan(0);
    expect(repaint.slice(0, left)).not.toMatch(/setAttribute|composeSetLineClass/);
    expect(code).toMatch(/function noteAfterRepaint\(rows\) \{[\s\S]{0,600}?return true;\n {2}\}/);
  });

  it("行の入れ物と本文の行が対にならないときは触らない（画面は全文を組み直す。noteAfterRepaint）", () => {
    const root = build("## 見出し\n本文");
    expect(api.noteRefreshRows(root, [root.childNodes[0]], "## 見出し\n本文", fakeDoc, "curly")).toBe("skipped");
  });

  it("p の中の br（Shift+Enter）・直下の字は skipped になり、そのあと全文を組み直すと往復する", () => {
    // p の中の br：行の入れ物は1つ、本文の行は2つ
    const root = build("本文");
    const row = root.childNodes[0];
    row.childNodes.push(element("br"), text("## 次"));
    const notation = api.composeDomToNotation(root);
    expect(notation).toBe("本文\n## 次");
    expect(api.noteRefreshRows(root, rowsOf(root), notation, fakeDoc, "curly")).toBe("skipped");
    expect(api.composeDomToNotation(build(notation))).toBe(notation);
    // 直下の字：行の入れ物は0、本文の行は1つ
    const bare = withKids({ nodeType: 11, nodeName: "#document-fragment", childNodes: [text("## 打った")] });
    const bareNotation = api.composeDomToNotation(bare);
    expect(api.noteRefreshRows(bare, [], bareNotation, fakeDoc, "curly")).toBe("skipped");
    expect(api.composeDomToNotation(build(bareNotation))).toBe(bareNotation);
  });
});

describe("題の行（設計書6.69「書く面の題と扉絵の場所」）", () => {
  const HINT = "題が空なら「サブタイトル：雨」を使います";
  const reset = () => api.setNoteTitle(0, "");

  it("本文の頭の「# 題」は、本文の1行目のまま大きな題の欄（記号は隠し、字は1字も変わらない）", () => {
    api.setNoteTitle(0, HINT);
    try {
      const sample = "# 雨の日\n\n本文の行\n# 二つ目の段1";
      for (const mode of ["curly", "site"] as const) {
        const root = build(sample, mode);
        expect(api.composeDomToNotation(root), mode).toBe(sample);
        expect(api.composePlainMismatch(root, sample, mode), mode).toBeNull();
        const title = root.childNodes[0];
        expect(classOf(title)).toContain("nl-h2");
        expect(classOf(title)).toContain("nl-title");
        expect(classOf(title)).not.toContain("nl-title-empty");
        expect(title.getAttribute?.("data-nl-hint")).toBe(HINT);
        expect(classOf(title.childNodes[0])).toBe("nmk nmk-head");
        // 2つ目の「# 」は題ではない（ふつうの大見出し）
        expect(classOf(root.childNodes[3])).toContain("nl-h2");
        expect(classOf(root.childNodes[3])).not.toContain("nl-title");
      }
    } finally {
      reset();
    }
  });

  it("「# 」だけの題の行は空の題の欄（字は「# 」のまま往復する）", () => {
    api.setNoteTitle(0, HINT);
    try {
      const root = build("# \n本文");
      expect(api.composeDomToNotation(root)).toBe("# \n本文");
      expect(classOf(root.childNodes[0])).toContain("nl-title nl-title-empty");
    } finally {
      reset();
    }
  });

  it("頭書きの後ろから探す（from）。合本（-1）では題の行を見分けない", () => {
    const sample = "【タイトル】\n雨\n【本文】\n# 題\n本文";
    try {
      api.setNoteTitle(3, HINT);
      const root = build(sample);
      expect(api.composeDomToNotation(root)).toBe(sample);
      expect(classOf(root.childNodes[3])).toContain("nl-title");
      api.setNoteTitle(-1, "");
      expect(classOf(build(sample).childNodes[3])).not.toContain("nl-title");
    } finally {
      reset();
    }
  });

  it("題の前に字の行・「## 」があれば、題の行は無い", () => {
    for (const sample of ["本文\n# 見出し", "## 大見出し\n# 見出し"]) {
      const root = build(sample);
      expect(api.composeDomToNotation(root)).toBe(sample);
      for (const row of root.childNodes) expect(classOf(row)).not.toContain("nl-title");
    }
  });

  it("探し始める行が変わったら、組み直しで題の印が付け外しされる（行は差し替えず、字は変わらない）", () => {
    const sample = "# 題\n本文";
    try {
      const root = build(sample);
      const rows = [...root.childNodes];
      expect(classOf(rows[0])).toContain("nl-title");
      api.setNoteTitle(1, "");
      expect(api.noteRefreshRows(root, rows, sample, fakeDoc)).toBe("same");
      expect(root.childNodes[0]).toBe(rows[0]);
      expect(classOf(root.childNodes[0])).not.toContain("nl-title");
      api.setNoteTitle(0, "");
      expect(api.noteRefreshRows(root, rows, sample, fakeDoc)).toBe("same");
      expect(classOf(root.childNodes[0])).toContain("nl-title");
      expect(api.composeDomToNotation(root)).toBe(sample);
    } finally {
      reset();
    }
  });
});

describe("URL だけの行のカード（設計書6.69「書く面のカード」）", () => {
  const NOTE = "https://note.com/author/n/n123";
  const OTHER = "https://a.example/x";
  const PNG = "data:image/png;base64,iVBORw0KGgo=";

  function send(faces: Record<string, NoteCardFace>, images?: Record<string, unknown>): void {
    api.takeCards({ noteCards: faces, ...(images ? { noteCardImages: images } : {}) });
  }
  function attr(node: FakeNode, name: string): string | null {
    return node.getAttribute?.("data-nl-card" + name) ?? null;
  }
  function refresh(root: FakeNode, value: string): void {
    expect(api.noteRefreshRows(root, root.childNodes, value, fakeDoc, "curly")).toBe("same");
  }

  it("字は URL のまま見え、節は増えない。サイトの名前と題名は属性、絵は CSSOM の変数", () => {
    const value = `前の行\n${NOTE}\n後の行`;
    send({ [NOTE]: noteCardFace(NOTE, { title: "雨の日" }) }, { [NOTE]: PNG });
    const root = build(value);
    const [before, card, after] = root.childNodes;
    expect(classOf(card)).toBe("line nl-card");
    expect(JSON.stringify(card.childNodes.map((node) => node.nodeValue))).toBe(JSON.stringify([NOTE]));
    expect([attr(card, "-kind"), attr(card, "-site"), attr(card, "-title")]).toEqual(["note", "note", "雨の日"]);
    expect(card.style?.props["--nl-card-img"]).toBe(`url("${PNG}")`);
    for (const row of [before, after]) {
      expect(classOf(row)).toBe("line");
      expect(attr(row, "")).toBeNull();
    }
    expect(api.composeDomToNotation(root)).toBe(value);
  });

  it("字がまだ届いていなくても枠は出る（届いても高さが動かない）。届いたら行を作り直さずに着せる", () => {
    send({});
    const root = build(OTHER);
    const card = root.childNodes[0];
    expect(classOf(card)).toBe("line nl-card");
    expect([attr(card, "-kind"), attr(card, "-site"), attr(card, "-title")]).toEqual(["other", "", ""]);
    send({ [OTHER]: noteCardFace(OTHER, undefined) });
    refresh(root, OTHER);
    expect(root.childNodes[0]).toBe(card);
    expect([attr(card, "-site"), attr(card, "-title")]).toEqual(["a.example", "リンクのカード"]);
    send({ [OTHER]: noteCardFace(OTHER, { title: "題" }) });
    refresh(root, OTHER);
    expect(attr(card, "-title")).toBe("題");
  });

  it("題名の引用符・円記号・改行・とても長い字は、属性にそのまま入る（CSS の字としては組み立てない）", () => {
    const title = 'a"b\\c\nd</style><script>' + "長".repeat(5000);
    send({ [OTHER]: noteCardFace(OTHER, { title }) });
    const card = build(OTHER).childNodes[0];
    expect(attr(card, "-title")).toBe(title);
    expect(JSON.stringify(card.style?.props)).toBe("{}");
  });

  it("絵は data: の base64 だけ。url() を閉じる字・改行・外の場所は使わない。種類の分からないカードはそのほか", () => {
    const bad = [
      'data:image/png;base64,AAAA"); background: red; --x: url("',
      "data:image/png;base64,AA\nAA",
      "data:image/png;base64,AA\\22",
      "data:text/html;base64,AAAA",
      "data:image/svg+xml,<svg/>",
      "https://a.example/x.png",
      "javascript:alert(1)",
      7,
      null,
    ];
    for (const [i, image] of bad.entries()) {
      const url = `https://bad.example/${i}`;
      api.takeCards({ noteCards: { [url]: { kind: "constructor", site: "s", title: "t" } }, noteCardImages: { [url]: image } });
      const card = build(url).childNodes[0];
      expect(card.style?.props, String(image)).toEqual({});
      expect(attr(card, "-kind")).toBe("other");
    }
    // 形の違う便は無視する
    api.takeCards({ noteCards: { [OTHER]: { kind: "x", site: 1, title: "t" }, [NOTE]: null }, noteCardImages: "x" });
    expect(attr(build(OTHER).childNodes[0], "-site")).toBe("");
  });

  it("Enter で写された印と絵は、カードでない行から外れる", () => {
    const value = `${NOTE}\n続き`;
    send({ [NOTE]: noteCardFace(NOTE, { title: "題" }) }, { [NOTE]: PNG });
    const root = build(value);
    const [card, next] = root.childNodes;
    // Chromium は行を割るとき、class・属性・style をそのまま次の行へ写す
    for (const [key, held] of Object.entries(card.attributes ?? {})) next.setAttribute?.(key, held);
    next.style?.setProperty("--nl-card-img", "写し");
    refresh(root, value);
    expect(classOf(next)).toBe("line");
    expect(Object.keys(next.attributes ?? {})).toEqual(["class"]);
    expect(next.style?.props).toEqual({});
    expect(attr(card, "-title")).toBe("題");
  });

  it("打っている途中の、まだ字の届いていない URL では、前に着せたものを残す（打つたびに空へ戻さない）", () => {
    send({ [NOTE]: noteCardFace(NOTE, { title: "題" }) });
    const root = build(NOTE);
    const card = root.childNodes[0];
    card.childNodes[0].nodeValue = NOTE + "4";
    refresh(root, NOTE + "4");
    expect(attr(card, "-title")).toBe("題");
    card.childNodes[0].nodeValue = NOTE + "4 と";
    refresh(root, NOTE + "4 と");
    expect(classOf(card)).toBe("line");
    expect(attr(card, "")).toBeNull();
  });

  it("コード・メモ・引用・項目の続き・文の中の URL はカードにしない", () => {
    const value = [FENCE, OTHER, FENCE, `// ${OTHER}`, `> ${OTHER}`, "- 項目", `  ${OTHER}`, `前 ${OTHER}`].join("\n");
    const root = build(value);
    expect(root.childNodes.map((row) => attr(row, ""))).toEqual(root.childNodes.map(() => null));
    expect(root.childNodes.some((row) => classOf(row).includes("nl-card"))).toBe(false);
    expect(api.composeDomToNotation(root)).toBe(value);
  });
});

describe("ほかの入口の組み立ては変わらない", () => {
  it("印の無い HTML の compose の中に、見たままの部品が無い", () => {
    const plain = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
    for (const word of ["noteBuildInto", "noteFixPoint", "noteLineInfos", "nl-sig", "noteAfterRepaint", "nmk"]) {
      expect(plain, word).not.toContain(word);
    }
  });
});

describe("段落の間の空行を広く見せる（設計書6.69）", () => {
  it("組んだとき・打ったあとに印を付け替える。行は組み直さず、字も変えない", () => {
    const value = "あ\n\nう";
    const root = build(value);
    expect(root.childNodes.map(classOf)).toEqual(["line", "line nl-gap", "line"]);
    expect(api.composeDomToNotation(root)).toBe(value);
    // 空行に字が入り、段落の中の行になった
    const typed = build("あ\nい\nう");
    typed.childNodes[1].setAttribute?.("class", "line nl-gap");
    expect(api.noteRefreshRows(typed, typed.childNodes.slice(), "あ\nい\nう", fakeDoc, "curly")).toBe("same");
    expect(typed.childNodes.map(classOf)).toEqual(["line", "line", "line"]);
  });

  it("小説の画面には、印も見た目も載らない", () => {
    const plain = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
    expect(html).toContain("p.nl-gap");
    expect(plain).not.toContain("nl-gap");
  });
});
