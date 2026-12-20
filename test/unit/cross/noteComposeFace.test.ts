import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import { noteLineRules } from "../../../src/core/noteLines";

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
}

const api = new Function(
  source +
    "\nreturn { composeBuildFragment, composeDomToNotation, composeAtoms, composeOffsetToPoint," +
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
  // 段落の中の改行（設計書6.69「段落の中の改行」）。読む形・字の大文字小文字は書いてあるまま
  "雨が降る。<br>傘はない。",
  "**一<br>二**",
  "**一<br>**",
  "**~~一<br>~~**",
  "- 一つ目<br>続き",
  "> 引用<br>続き",
  "1. 一<br>二",
  "## 見出し<br>続き",
  "# 題<br>続き",
  "一<br>",
  "<br>",
  "<br>字",
  "- <br>",
  "一<br><br>二",
  "一<br><br>",
  "{漢字|かんじ}<br>{{傍点}}<br>**{漢字|かんじ}**",
  "一<BR/>二<br />三",
  "一<br>\n\n二<br>三",
  "```\n一<br>二\n```",
  "// メモ<br>続き",
  "{あ<br>い|よみ}",
  "| 一<br>二 | 三 |",
  "12<br>……<br>――",
];

describe("記法→DOM→記法 が元と1字も違わない", () => {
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

  /** 行の中の改行（記法の字を data-src に持つ BR）の字。前から順に、入れ子の中まで */
  function breaksOf(node: FakeNode): string[] {
    return node.childNodes.flatMap((kid) => {
      const src = kid.nodeName === "BR" ? (kid.getAttribute?.("data-src") ?? null) : null;
      return src === null ? breaksOf(kid) : [src];
    });
  }

  it("段落の中の改行：行は p 1つのまま、本物の BR に書いてある字を持たせる", () => {
    const root = build("一<br>二<BR />三");
    expect(root.childNodes.map((node) => node.nodeName)).toEqual(["P"]);
    const row = root.childNodes[0];
    expect(row.childNodes.map((node) => node.nodeName)).toEqual(["#text", "BR", "#text", "BR", "#text"]);
    expect(breaksOf(row)).toEqual(["<br>", "<BR />"]);
  });

  it("段落の中の改行：太字の途中なら太字の入れ物の中に置く", () => {
    const row = build("**一<br>二**").childNodes[0];
    expect(row.childNodes.map(classOf)).toEqual(["nmk", "nb", "nmk"]);
    expect(row.childNodes[1].childNodes.map((node) => node.nodeName)).toEqual(["#text", "BR", "#text"]);
  });

  it("段落の中の改行：行の尻なら、その後ろに詰め物（data-src の無い br）を置く", () => {
    for (const sample of ["一<br>", "**一<br>**", "- <br>", "<br>"]) {
      const kids = build(sample).childNodes[0].childNodes;
      const last = kids[kids.length - 1];
      expect(last.nodeName, sample).toBe("BR");
      expect(last.getAttribute?.("data-src"), sample).toBeNull();
      expect(breaksOf(build(sample)), sample).toEqual(["<br>"]);
    }
    const kids = build("一<br>二").childNodes[0].childNodes;
    expect(kids[kids.length - 1].nodeName).toBe("#text");
  });

  it("段落の中の改行：すぐ後ろのルビ・傍点だけ入れ物（nl-lead）で包む。ほかの字が入ったら組み直す", () => {
    const value = "一<br>{漢字|かんじ}二{{傍点}}";
    const root = build(value);
    const lead = root.childNodes[0].childNodes[2];
    expect(classOf(lead)).toBe("nl-lead");
    expect(lead.childNodes.map((node) => node.nodeName)).toEqual(["RUBY"]);
    // 入れ物は素の span（編集できないかたまりにも、直列化の印にもならない）
    expect(lead.getAttribute?.("contenteditable")).toBeNull();
    expect(lead.getAttribute?.("data-src")).toBeNull();
    expect(root.childNodes[0].childNodes.filter((node) => classOf(node) === "nl-lead")).toHaveLength(1);
    // 入れ物の中へ打った字は、組み直して外へ出す（入れ物は折り返さない）
    lead.childNodes.push(text("い"));
    const typed = api.composeDomToNotation(root);
    expect(typed).toBe("一<br>{漢字|かんじ}い二{{傍点}}");
    expect(api.noteRefreshRows(root, root.childNodes.slice(), typed, fakeDoc, "curly")).toBe("rebuilt");
    expect(root.childNodes[0].childNodes[2].childNodes).toHaveLength(1);
    expect(api.composeDomToNotation(root)).toBe(typed);
  });

  it("コードの囲みの中・メモの行・ルビの中の <br> は字のまま", () => {
    for (const sample of [`${FENCE}\n一<br>二\n${FENCE}`, "// メモ<br>続き", "{あ<br>い|よみ}"]) {
      expect(breaksOf(build(sample)), sample).toEqual([]);
    }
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
      // 段落の中の改行の字の途中は、かたまりと同じく後ろの境目へ寄る（字の中に置き場所が無い）
      for (const span of rules.noteBreakRanges(lines[i], infos[i], "curly")) {
        if (span.start < k && k < span.end) return lineStart + span.end;
      }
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
    "雨が降る。<br>傘はない。\n後",
    "**一<br>二**<br>\n- 一<br><br>続き",
    "<br>\n**一<br>**\n{漢字|かんじ}<br>と",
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

  it("行の入れ物と本文の行が対にならないときは触らない（画面は全文を組み直す。noteAfterRepaint）", () => {
    const root = build("## 見出し\n本文");
    expect(api.noteRefreshRows(root, [root.childNodes[0]], "## 見出し\n本文", fakeDoc, "curly")).toBe("skipped");
  });

  it("段落の中の改行：字で <br> と打ち終えたら改行に組み直し、打つだけなら組み直さない", () => {
    const root = build("一二");
    root.childNodes[0].childNodes[0].nodeValue = "一<br>二";
    const notation = api.composeDomToNotation(root);
    expect(api.noteRefreshRows(root, rowsOf(root), notation, fakeDoc, "curly")).toBe("rebuilt");
    const row = root.childNodes[0];
    expect(row.childNodes.map((node) => node.nodeName)).toEqual(["#text", "BR", "#text"]);
    expect(api.composeDomToNotation(root)).toBe("一<br>二");
    // 改行の前で1字打つ：改行の要素は画面にあるので、行を差し替えない
    row.childNodes[0].nodeValue = "一あ";
    expect(api.noteRefreshRows(root, rowsOf(root), "一あ<br>二", fakeDoc, "curly")).toBe("same");
    expect(root.childNodes[0]).toBe(row);
  });

  it("段落の中の改行：数は同じでも、画面の側が字のままなら組み直す（貼り付けで置き換えたとき）", () => {
    const root = build("一<br>二");
    const row = root.childNodes[0];
    row.childNodes.splice(0, row.childNodes.length, text("三<br>四"));
    expect(api.noteRefreshRows(root, rowsOf(root), "三<br>四", fakeDoc, "curly")).toBe("rebuilt");
    expect(root.childNodes[0].childNodes.map((node) => node.nodeName)).toEqual(["#text", "BR", "#text"]);
  });

  it("段落の中の改行：行の尻になったら詰め物を足し、尻でなくなったら外し、消えたらふつうの行へ戻す", () => {
    const root = build("一<br>二");
    const row = root.childNodes[0];
    // 「二」が消えた（Enter で割れた・1字消した）
    row.childNodes.pop();
    expect(api.composeDomToNotation(root)).toBe("一<br>");
    expect(api.noteRefreshRows(root, rowsOf(root), "一<br>", fakeDoc, "curly")).toBe("rebuilt");
    expect(root.childNodes[0].childNodes.map((node) => node.nodeName)).toEqual(["#text", "BR", "BR"]);
    // 改行の後ろで打った（詰め物の手前に字が入る）
    root.childNodes[0].childNodes.splice(2, 0, text("三"));
    expect(api.composeDomToNotation(root)).toBe("一<br>三");
    expect(api.noteRefreshRows(root, rowsOf(root), "一<br>三", fakeDoc, "curly")).toBe("rebuilt");
    expect(root.childNodes[0].childNodes.map((node) => node.nodeName)).toEqual(["#text", "BR", "#text"]);
    // 改行が消えた
    root.childNodes[0].childNodes.splice(1, 1);
    expect(api.noteRefreshRows(root, rowsOf(root), "一三", fakeDoc, "curly")).toBe("rebuilt");
    expect(root.childNodes[0].getAttribute?.("data-nl-sig")).toBeNull();
    expect(classOf(root.childNodes[0])).toBe("line");
  });

  it("p の中の素の br・直下の字は skipped になり、そのあと全文を組み直すと往復する", () => {
    // p の中の素の br（data-src の無いもの。貼り付けなど）：行の入れ物は1つ、本文の行は2つ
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

describe("ほかの入口の組み立ては変わらない", () => {
  it("印の無い HTML の compose の中に、見たままの部品が無い", () => {
    const plain = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
    for (const word of ["noteBuildInto", "noteFixPoint", "noteLineInfos", "nl-sig", "noteAfterRepaint", "nmk"]) {
      expect(plain, word).not.toContain(word);
    }
  });
});
