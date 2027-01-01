import { describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import { SelectedWork } from "../../../src/core/selectedWork";
import { findWorkForFile } from "../../../src/core/workRegistry";
import type { WorkEntry } from "../../../src/models/types";

/**
 * **相談は、選んだ作品で話す**（設計書6.124.5）。
 *
 * 前は相談パネルが自分の作品を持ち、別の鍵へ覚えていた（残課題 R7、2026-10-01）。
 * いまは `core/selectedWork.ts` の1つを読むだけになった。覚え方そのものは
 * `selectedWork.test.ts` が見る。ここで見るのは、相談が選んだ作品とどう付き合うか。
 *
 * 1. 覚えた作品・登録から外れた作品の扱いが、選んだ作品と同じになる
 * 2. 相談から作品を決めたときも、同じ1つが替わる
 * 3. 材料には、選んだ作品のファイルだけを使う
 * 4. 答えを待つ間に作品が替わっても、会話は始めたときの作品のもの
 */

const response = vi.hoisted(() => ({
  next: undefined as Promise<{ text: string }> | undefined,
}));

vi.mock("../../../src/core/logger", () => ({
  logFailure: () => undefined,
  logStep: () => undefined,
  logLine: () => undefined,
  useLogFile: () => undefined,
  workLog: () => ({
    line: () => undefined,
    step: () => undefined,
    failure: () => undefined,
  }),
}));
vi.mock("../../../src/core/chatLog", () => ({
  appendChatLog: () => undefined,
  summarizeMaterials: () => [],
}));
vi.mock("../../../src/features/aiConnectivity", () => ({
  confirmProviderReachable: async () => true,
  confirmPaidUsage: async () => true,
}));

const { WorkChatPanel } = await import("../../../src/features/workChatPanel");

function work(id: string, title: string): WorkEntry {
  return { id, title, folderPath: `C:/works/${title}` } as WorkEntry;
}

const A = work("work-a", "灯台");
const B = work("work-b", "港町");

interface Posted {
  type: string;
  message?: string;
  label?: string;
}

function setup(saved?: string) {
  const write = vi.fn((id: string) => void (saved = id));
  const selected = new SelectedWork<WorkEntry>({
    works: () => [A, B],
    workIdOfFile: (filePath) => findWorkForFile([A, B], filePath)?.id,
    memory: { read: () => saved, write },
  });
  const ai = {
    onDidChangeSelection: () => ({ dispose: () => undefined }),
    resolve: () => ({
      provider: {
        id: "ollama",
        displayName: "Ollama",
        isPaid: false,
        generate: () => response.next,
      },
      model: "gemma4:26b",
    }),
  };
  const panel = new WorkChatPanel(
    { list: () => [A, B] } as never,
    ai as never,
    { run: async () => undefined } as never,
    undefined,
    undefined,
    undefined,
    selected
  );
  const posted: Posted[] = [];
  panel.resolveWebviewView({
    visible: true,
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: (message: Posted) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    },
    onDidDispose: () => ({ dispose: () => undefined }),
  } as never);
  return { panel, selected, write, posted };
}

const editorOf = (filePath: string): vscode.TextEditor =>
  ({
    document: { uri: vscode.Uri.file(filePath), lineCount: 1, getText: () => "本文" },
    selection: { active: { line: 0 } },
  }) as unknown as vscode.TextEditor;

describe("相談の作品は、選んだ作品", () => {
  test("覚えていた作品で始まる", () => {
    expect(setup(B.id).panel.currentWorkId()).toBe(B.id);
  });

  test("登録から外れた作品は使わない", () => {
    expect(setup("removed-work").panel.currentWorkId()).toBeUndefined();
  });

  test("相談の側で作品を決めたとき（作品を作った直後など）も、同じ1つが替わる", async () => {
    const h = setup();
    await h.panel.focusWork(B);
    expect(h.selected.id()).toBe(B.id);
    expect(h.write.mock.calls).toEqual([[B.id]]);
  });

  test("同じ作品なら、書き直さず知らせない", async () => {
    const h = setup(A.id);
    const changed = vi.fn();
    h.selected.onDidChange(changed);
    await h.panel.focusWork(A);
    expect(h.write).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  test("作品が替わると、上に出す相談の対象も替わる", async () => {
    const h = setup(A.id);
    h.selected.select(B.id);
    await vi.waitFor(() =>
      expect(
        h.posted.filter((message) => message.type === "context").at(-1)?.label
      ).toContain(B.title)
    );
  });
});

describe("作品の資料が読めないとき", () => {
  test("前の作品の名前を残さず、選んだ作品の名前と読めなかったことを出す", async () => {
    const h = setup(A.id);
    (h.panel as unknown as { resolveContext(): Promise<never> }).resolveContext =
      async () => {
        throw new Error("作品設定を読み込めません");
      };
    h.selected.select(B.id);
    await vi.waitFor(() =>
      expect(
        h.posted.filter((message) => message.type === "context").at(-1)?.label
      ).toBe(`${B.title}（作品の資料を読み込めませんでした）`)
    );
  });
});

describe("材料は、選んだ作品のものだけ", () => {
  test("別の作品の原稿が前に残っていても、その本文を使わない", async () => {
    const h = setup(A.id);
    h.panel.trackEditor(editorOf("C:/works/灯台/001.txt"));
    h.selected.select(B.id);
    const inner = h.panel as unknown as {
      resolveContext(): Promise<{ work: WorkEntry; kind: string; excerpt: string }>;
    };
    const context = await inner.resolveContext();
    expect(context.work.id).toBe(B.id);
    expect(context.kind).toBe("workOnly");
    expect(context.excerpt).toBe("");
  });
});

describe("答えを待っている間に作品が替わったとき", () => {
  test("会話は始めたときの作品のもの。替わった先の作品へは反映しない", async () => {
    const h = setup(A.id);
    let answer: (value: { text: string }) => void = () => undefined;
    response.next = new Promise((resolve) => {
      answer = resolve;
    });
    const inner = h.panel as unknown as {
      ask(question: string): Promise<void>;
      findRelated: unknown;
      historyWorkId: string | undefined;
      isHistoryAbout(work: WorkEntry, action: string): boolean;
    };
    let askedWork: WorkEntry | undefined;
    inner.findRelated = async (target: WorkEntry) => {
      askedWork = target;
      return { reference: [], searchTerms: [], materials: [] };
    };
    const asking = inner.ask("主人公の動機は？");
    await vi.waitFor(() => expect(askedWork?.id).toBe(A.id));
    h.selected.select(B.id);
    answer({
      text: JSON.stringify({ reply: "故郷を守ることです。", options: [], needFiles: [] }),
    });
    await asking;

    expect(h.panel.currentWorkId()).toBe(B.id);
    expect(inner.historyWorkId).toBe(A.id);
    expect(inner.isHistoryAbout(A, "反映")).toBe(true);
    expect(inner.isHistoryAbout(B, "反映")).toBe(false);
    expect(h.posted.at(-1)?.message).toContain(
      `この会話は「${A.title}」についてのものです。その作品を選んでから反映してください`
    );
  });
});
