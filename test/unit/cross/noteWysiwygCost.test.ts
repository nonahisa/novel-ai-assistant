import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import { noteLineRules } from "../../../src/core/noteLines";

/**
 * 原稿（note）の見たまま編集の重さの測り（設計書6.69「書く面の見たまま編集」）。
 *
 * 4万字ほどの note の原稿（見出し・箇条書き・番号つき・引用・太字・取り消し線を混ぜた作り物）で、
 * 1打ごとに走る見直しと、箇条書きの Enter のあとの全文の組み直しにかかる時間を測って出す。
 * **時間の上限は決めない**（機械で変わる）。見るのは、出た数字と、答えが正しいことだけ。
 *
 * 画面の DOM は偽物（noteComposeFace.test.ts と同じ形）なので、本物の DOM の組み立て・描画の
 * 時間は入らない。全文の組み直し（composeApplyText）は、組み立て（composeBuildFragment）と
 * 直列化（composeDomToNotation）の分だけを測る。
 */

const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:", undefined, { noteSurface: true });
const code = html.slice(html.indexOf("<script"));
const source = code.slice(code.indexOf("/* compose:start */"), code.indexOf("/* compose:end */"));

interface FakeNode {
  nodeType: number;
  nodeName: string;
  nodeValue?: string;
  childNodes: FakeNode[];
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  appendChild?(child: FakeNode): FakeNode;
  replaceChild?(next: FakeNode, old: FakeNode): FakeNode;
  style?: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
}

function withKids(node: FakeNode): FakeNode {
  node.appendChild = (child) => {
    node.childNodes.push(child);
    return child;
  };
  node.replaceChild = (next, old) => {
    node.childNodes[node.childNodes.indexOf(old)] = next;
    return old;
  };
  return node;
}

function element(name: string): FakeNode {
  const attributes: Record<string, string> = {};
  return withKids({
    nodeType: 1,
    nodeName: name.toUpperCase(),
    childNodes: [],
    getAttribute: (key) => (Object.prototype.hasOwnProperty.call(attributes, key) ? attributes[key] : null),
    setAttribute: (key, value) => {
      attributes[key] = value;
    },
    style: { setProperty: () => undefined, removeProperty: () => undefined },
  });
}

const fakeDoc = {
  createElement: (name: string) => element(name),
  createTextNode: (value: string): FakeNode => ({ nodeType: 3, nodeName: "#text", nodeValue: value, childNodes: [] }),
  createDocumentFragment: () => withKids({ nodeType: 11, nodeName: "#document-fragment", childNodes: [] }),
};

interface Api {
  composeBuildFragment(value: string, doc: unknown, mode?: string): FakeNode;
  composeDomToNotation(root: FakeNode): string;
  noteRefreshRows(root: FakeNode, rows: FakeNode[], notation: string, doc: unknown, mode?: string): string;
  memoClassesOf(lines: string[]): unknown[];
}

const api = new Function(
  source + "\nreturn { composeBuildFragment, composeDomToNotation, noteRefreshRows, memoClassesOf };"
)() as Api;

const rules = noteLineRules();

/** 4万字ほどの作り物の note の原稿 */
function sampleText(): string {
  const lines: string[] = [];
  let n = 0;
  while (lines.join("\n").length < 40000) {
    n += 1;
    lines.push(`## 第${n}節の見出し`);
    lines.push("");
    lines.push(`本文の段落${n}。ここに**太字の語**があり、~~取り消した語~~もある。{漢字|かんじ}のルビも入れておく。`);
    lines.push(`続けて書く地の文。夕方の商店街を歩きながら、主人公は**昔の約束**を思い出していた。`);
    lines.push("");
    lines.push(`- 箇条書きの一つ目（${n}）`);
    lines.push(`- 二つ目には**太字**を入れる`);
    lines.push(`- 三つ目`);
    lines.push("");
    lines.push(`1. 番号つきの一つ目`);
    lines.push(`2. 番号つきの二つ目`);
    lines.push("");
    lines.push(`> 引用の行。誰かの言葉を**そのまま**置く。`);
    lines.push("");
    lines.push(`### 小見出し${n}`);
    lines.push(`地の文の続き。とくに飾りの無い、ふつうの行が多いのが小説の原稿である。`);
    lines.push("");
  }
  return lines.join("\n");
}

/** 何回か走らせて、最初の1回（組み立ての準備を含む）を捨てた中央値（ミリ秒） */
function median(run: () => void, times = 7): number {
  run();
  const spans: number[] = [];
  for (let i = 0; i < times; i++) {
    const start = performance.now();
    run();
    spans.push(performance.now() - start);
  }
  spans.sort((a, b) => a - b);
  return spans[Math.floor(spans.length / 2)];
}

describe("4万字の note の原稿での重さ（数字を出すだけ。上限は決めない）", () => {
  const text = sampleText();
  const lines = text.split("\n");

  it("1打のあとの見直し・箇条書きの Enter・全文の組み直し", () => {
    const root = api.composeBuildFragment(text, fakeDoc, "curly");
    expect(api.composeDomToNotation(root)).toBe(text);

    // 1打のあとの見直しの中身（noteRefreshRows がする、全行の印と隠す字の作り直し）
    const sigOnly = median(() => {
      const infos = rules.noteLineInfos(lines, api.memoClassesOf(lines));
      for (let i = 0; i < lines.length; i++) {
        rules.noteLineSig(lines[i], infos[i], "curly");
        rules.noteHiddenTexts(lines[i], infos[i], "curly");
      }
    });
    // 1打のあと（noteAfterRepaint）：全文の直列化＋ noteRefreshRows（どの行も合っている）
    let refreshed = "";
    const afterRepaint = median(() => {
      const notation = api.composeDomToNotation(root);
      refreshed = api.noteRefreshRows(root, root.childNodes.slice(), notation, fakeDoc, "curly");
    });
    expect(refreshed).toBe("same");

    // 箇条書きの Enter：noteKeyEdit（全行の種類を決め直す）
    const bullet = text.indexOf("- 三つ目") + "- 三つ目".length;
    let edited = "";
    const enterEdit = median(() => {
      const edit = rules.noteKeyEdit("Enter", text, bullet, bullet, api.memoClassesOf(lines), "curly");
      edited = edit ? edit.text : "";
    });
    expect(edited.slice(bullet, bullet + 3)).toBe("\n- ");

    // 箇条書きの Enter のあとの全文の組み直し（composeApplyText の組み立て＋確かめの直列化の分）
    const rebuild = median(() => {
      const fresh = api.composeBuildFragment(edited, fakeDoc, "curly");
      expect(api.composeDomToNotation(fresh)).toBe(edited);
    }, 5);

    console.log(
      [
        `原稿：${text.length}字・${lines.length}行`,
        `全行の印と隠す字（noteLineSig・noteHiddenTexts）：${sigOnly.toFixed(1)}ms`,
        `1打のあとの見直し（直列化＋noteRefreshRows）：${afterRepaint.toFixed(1)}ms`,
        `箇条書きの Enter の本文づくり（noteKeyEdit）：${enterEdit.toFixed(1)}ms`,
        `全文の組み直し（composeBuildFragment＋直列化）：${rebuild.toFixed(1)}ms`,
      ].join("\n")
    );
  });
});
