import { describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import { findWorkForFile } from "../../../src/core/workRegistry";
import { SelectedWork } from "../../../src/core/selectedWork";
import type { WorkEntry } from "../../../src/models/types";
import { StepMenuProvider } from "../../../src/views/stepMenu";
import { EditorMenuProvider } from "../../../src/views/editorMenu";

/**
 * **選んだ作品は、どの画面から見ても1つ**（設計書6.124.5）。
 *
 * 簡単ステップメニューと相談が別々に作品を覚えていたので、メニューで選び直しても
 * 相談は前の作品のまま答え、別の作品の原稿を開いてもメニューは前の作品で動いた。
 * ここでは製品と同じ1つの「選んだ作品」につないだ画面どうしが、食い違わないことを見る。
 */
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

const { WorkChatPanel } = await import("../../../src/features/workChatPanel");

function work(id: string, title: string): WorkEntry {
  return { id, title, folderPath: `C:/works/${title}` } as WorkEntry;
}
const A = work("work-a", "灯台");
const B = work("work-b", "港町");

function setup(
  saved: string | undefined = A.id,
  loadFormat: (work: WorkEntry) => Promise<undefined> = async () => undefined,
  loadFacts: (work: WorkEntry) => Promise<never> = async () => {
    throw new Error("この試験では読まない");
  }
) {
  const registry = {
    list: () => [A, B],
    onDidChange: () => ({ dispose: () => undefined }),
  };
  const selected = new SelectedWork<WorkEntry>({
    works: () => registry.list(),
    workIdOfFile: (filePath) => findWorkForFile(registry.list(), filePath)?.id,
    memory: { read: () => saved, write: (id) => void (saved = id) },
  });
  const store = {
    get: () => selected.saved(),
    set: (id: string | undefined) =>
      id === undefined ? selected.close() : selected.select(id),
  };
  const step = new StepMenuProvider(
    registry as never,
    store,
    undefined,
    undefined,
    loadFormat,
    async () => undefined
  );
  const editor = new EditorMenuProvider(registry as never, store, loadFacts);
  const ai = {
    onDidChangeSelection: () => ({ dispose: () => undefined }),
    resolve: () => undefined,
  };
  const panel = new WorkChatPanel(
    registry as never,
    ai as never,
    { run: async () => undefined } as never,
    undefined,
    undefined,
    undefined,
    selected
  );
  return { selected, step, editor, panel };
}

const editorOf = (filePath: string): vscode.TextEditor =>
  ({
    document: {
      uri: vscode.Uri.file(filePath),
      lineCount: 1,
      getText: () => "本文",
      positionAt: () => new vscode.Position(0, 0),
    },
    selection: { active: { line: 0 } },
  }) as unknown as vscode.TextEditor;

describe("選んだ作品は、どの画面から見ても1つ", () => {
  test("メニューで選ぶと、相談の作品も替わる", () => {
    const h = setup();
    h.step.selectWork(B.id);
    expect(h.panel.currentWorkId()).toBe(B.id);
    expect(h.editor.selectedWork()?.id).toBe(B.id);
  });

  test("別の作品のファイルが前に出ると、メニューの作品も替わる", () => {
    const h = setup();
    h.panel.trackEditor(editorOf("C:/works/港町/001.txt"));
    expect(h.step.selectedWork()?.id).toBe(B.id);
    expect(h.editor.selectedWork()?.id).toBe(B.id);
  });

  test("ファイルを開いたまま別の作品を選ぶと、相談の作品も選んだほうになる", () => {
    const h = setup();
    h.panel.trackEditor(editorOf("C:/works/灯台/001.txt"));
    h.step.selectWork(B.id);
    expect(h.panel.currentWorkId()).toBe(B.id);
  });

  test("作品を閉じると、どの画面も選んでいない状態になる", () => {
    const h = setup();
    h.selected.close();
    expect(h.step.selectedWork()).toBeUndefined();
    expect(h.editor.selectedWork()).toBeUndefined();
    expect(h.panel.currentWorkId()).toBeUndefined();
  });

  test("原稿の範囲を渡して相談すると、その原稿の作品を選ぶ", () => {
    const h = setup();
    h.panel.trackDocument(editorOf("C:/works/港町/001.txt").document, undefined);
    expect(h.step.selectedWork()?.id).toBe(B.id);
  });
});

describe("続けて切り替えたとき、遅い前の作品の結果を出さない", () => {
  test("相談：前の作品の材料が後から組み上がっても、新しい作品の表示のまま", async () => {
    const h = setup();
    const labels: string[] = [];
    h.panel.resolveWebviewView({
      visible: true,
      webview: {
        options: {},
        html: "",
        cspSource: "vscode-webview:",
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: { type: string; label?: string }) => {
          if (message.type === "context") labels.push(message.label ?? "");
          return Promise.resolve(true);
        },
      },
      onDidDispose: () => ({ dispose: () => undefined }),
    } as never);
    const finish = new Map<string, () => void>();
    const inner = h.panel as unknown as {
      resolveContext(): Promise<unknown>;
      readerProfileFor(): Promise<undefined>;
    };
    inner.readerProfileFor = async () => undefined;
    inner.resolveContext = () => {
      const now = h.selected.work()!;
      return new Promise((resolve) =>
        finish.set(now.id, () =>
          resolve({ work: now, kind: "workOnly", label: now.title })
        )
      );
    };
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };

    h.selected.select(B.id);
    h.selected.select(A.id);
    finish.get(A.id)!();
    await flush();
    finish.get(B.id)!();
    await flush();

    expect(labels).toHaveLength(1);
    expect(labels[0]).toContain(A.title);
  });

  test("編集者メニュー：読んでいる間に替わったら、替わったあとの作品を読み終えてから並べる", async () => {
    const finish = new Map<string, () => void>();
    const h = setup(A.id, undefined, (target) =>
      // 読めなかった作品は「何も済んでいない」扱いで並ぶ（ここでは順番だけを見る）
      new Promise((_resolve, reject) =>
        finish.set(target.id, () => reject(new Error("読めない")))
      )
    );
    let done = false;
    const rows = h.editor.getChildren().then((result) => {
      done = true;
      return result;
    });
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    await settle();
    h.selected.select(B.id);
    finish.get(A.id)!();
    await settle();
    expect(done).toBe(false);
    finish.get(B.id)!();
    await rows;
    expect(h.editor.progressOf(B.id)).toBeDefined();
  });

  test("簡単ステップメニュー：読んでいる間に替わったら、替わったあとの作品を読み終えてから並べる", async () => {
    const asked: string[] = [];
    const finish = new Map<string, () => void>();
    const h = setup(A.id, (target) => {
      asked.push(target.id);
      return new Promise((resolve) => finish.set(target.id, () => resolve(undefined)));
    });
    let done = false;
    const rows = h.step.getChildren().then((result) => {
      done = true;
      return result;
    });
    h.selected.select(B.id);
    finish.get(A.id)!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toEqual([A.id, B.id]);
    expect(done).toBe(false);
    finish.get(B.id)!();
    expect((await rows)[0]).toEqual({ type: "selector" });
  });
});
