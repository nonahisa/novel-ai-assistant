import { beforeEach, describe, expect, test } from "vitest";
import { editNarouNotes } from "../../../src/features/narouNotesPanel";
import { readNarouNotes, usePostingPublishMemory } from "../../../src/features/postingPublishMemory";
import { buildNarouNotesPanelHtml } from "../../../src/views/narouNotesPanelHtml";
import { window } from "../support/vscodeStub";

/** なろうの前書き・後書きを打つ画面（設計書6.79.10）の、拡張機能の側 */
const target = { episodePath: "本文/001.txt" };
const TRICKY = "</script><b>`${x}` \"引用\"\u2028\n二行目";

let posted: Array<Record<string, unknown>> = [];
let listeners: Array<(message: unknown) => void> = [];
let dispose: () => void = () => undefined;
let created = 0;
const send = (message: unknown): void => listeners.forEach((listener) => listener(message));
let stored: Map<string, unknown>;
let failing: boolean;

beforeEach(() => {
  posted = [];
  listeners = [];
  created = 0;
  stored = new Map();
  failing = false;
  usePostingPublishMemory({
    get: <T,>(key: string, fallback: T): T => (stored.has(key) ? (stored.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => {
      if (failing) throw new Error("書けない");
      if (value === undefined) stored.delete(key);
      else stored.set(key, value);
    },
  });
  window.createWebviewPanel = () => {
    created++;
    let onDispose: () => void = () => undefined;
    dispose = () => onDispose();
    return {
      webview: {
        html: "",
        cspSource: "vscode-resource:",
        postMessage: async (message: Record<string, unknown>) => void posted.push(message),
        onDidReceiveMessage: (listener: (message: unknown) => void) => {
          listeners.push(listener);
          return { dispose: () => undefined };
        },
      },
      reveal: () => undefined,
      active: true,
      onDidChangeViewState: () => ({ dispose: () => undefined }),
      onDidDispose: (listener: () => void) => {
        onDispose = listener;
        return { dispose: () => undefined };
      },
      dispose: () => onDispose(),
    };
  };
});

const open = (notes = { preface: "", postscript: "" }) => editNarouNotes({ workId: "w", target, label: "第1話", notes });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("前書き・後書きの画面", () => {
  test("字は HTML に埋めず、画面の用意ができてから渡す", async () => {
    const closed = open({ preface: TRICKY, postscript: "" });
    expect(posted).toEqual([]);
    send({ type: "ready" });
    expect(posted).toEqual([{ type: "fill", preface: TRICKY, postscript: "" }]);
    dispose();
    expect(await closed).toEqual({ preface: TRICKY, postscript: "" });
  });

  test("打つたびに下書きへ入り、閉じると最後の字を返す。両方空にすると下書きも消える", async () => {
    const closed = open();
    send({ type: "notes", preface: "あ", postscript: "" });
    send({ type: "notes", preface: "あい", postscript: TRICKY });
    await settle();
    expect(readNarouNotes("w", target)).toEqual({ preface: "あい", postscript: TRICKY });
    expect(readNarouNotes("w", { episodePath: "本文/002.txt" }).preface).toBe("");
    send({ type: "notes", preface: "", postscript: "" });
    send({ type: "close" });
    expect(await closed).toEqual({ preface: "", postscript: "" });
    expect(stored.size).toBe(0);
  });

  test("保存できなければ画面に言い、打った字は返す", async () => {
    const warned: string[] = [];
    Object.assign(window, { showWarningMessage: async (message: string) => void warned.push(message) });
    failing = true;
    const closed = open();
    send({ type: "notes", preface: "消えない字", postscript: "" });
    await settle();
    expect(posted.at(-1)).toEqual({ type: "saved", ok: false });
    dispose();
    expect((await closed).preface).toBe("消えない字");
    expect(warned.join("")).toContain("保存できませんでした");
  });

  test("同じ話の画面は1つだけ", async () => {
    const first = open();
    const second = open();
    expect(created).toBe(1);
    dispose();
    await Promise.all([first, second]);
  });

  test("崩れた下書き・崩れた便は無いのと同じ", async () => {
    stored.set("novelai.postingNarouNotes.v1.w." + JSON.stringify([target.episodePath, null]), [1, 2]);
    expect(readNarouNotes("w", target)).toEqual({ preface: "", postscript: "" });
    const closed = open();
    send(null);
    send({ type: "notes", preface: 5 });
    dispose();
    expect(await closed).toEqual({ preface: "", postscript: "" });
  });
});

/** 画面の台本を作り物の部品で動かす（変換中に欄へ書き戻さないこと） */
test("欄へ書くのは初めの1回だけ。打つたびに送り、字数はコードポイントで数える", () => {
  const html = buildNarouNotesPanelHtml("N", "c", 20);
  const script = /<script nonce="N">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
  const writes: string[] = [];
  const elements = new Map<string, Record<string, unknown> & { on: Record<string, () => void> }>();
  const element = (id: string) => {
    const found = elements.get(id);
    if (found) return found;
    let value = "";
    const on: Record<string, () => void> = {};
    const made = {
      on,
      textContent: "",
      className: "",
      focus: () => undefined,
      addEventListener: (type: string, listener: () => void) => void (on[type] = listener),
    } as unknown as Record<string, unknown> & { on: Record<string, () => void>; typed(text: string): void };
    Object.defineProperty(made, "value", {
      get: () => value,
      set: (next: string) => {
        value = next;
        writes.push(id);
      },
    });
    made.typed = (text: string) => {
      value = text;
      on.input();
    };
    elements.set(id, made);
    return made;
  };
  const sent: Array<Record<string, unknown>> = [];
  const onWindow: Record<string, Array<(event: unknown) => void>> = {};
  new Function("acquireVsCodeApi", "document", "window", script)(
    () => ({ postMessage: (message: Record<string, unknown>) => void sent.push(message) }),
    { getElementById: element, hasFocus: () => true, activeElement: null },
    { addEventListener: (type: string, listener: (event: unknown) => void) => void (onWindow[type] ??= []).push(listener) }
  );
  const receive = (data: object): void => onWindow.message.forEach((listener) => listener({ data }));

  // 焦点を持って始まった画面は、前にいるかも訊く（frontFocusScript.ts）
  expect(sent.filter((message) => message.type !== "askFront")).toEqual([{ type: "ready" }]);
  receive({ type: "fill", preface: "𠮷野", postscript: "" });
  expect(element("prefaceCount").textContent).toBe("2 / 20字");
  expect(writes).toEqual(["preface", "postscript"]);

  (element("preface") as unknown as { typed(text: string): void }).typed("へんかんちゅう");
  receive({ type: "saved", ok: true });
  receive({ type: "fill", preface: "前の字", postscript: "" });
  expect(writes).toEqual(["preface", "postscript"]);
  expect(sent.at(-1)).toEqual({ type: "notes", preface: "へんかんちゅう", postscript: "" });

  receive({ type: "saved", ok: false });
  expect(element("trouble").hidden).toBe(false);
});
