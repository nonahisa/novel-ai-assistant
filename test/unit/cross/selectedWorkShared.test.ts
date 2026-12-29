import { describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import { findWorkForFile } from "../../../src/core/workRegistry";
import { SelectedWork } from "../../../src/core/selectedWork";
import type { WorkEntry } from "../../../src/models/types";
import { searchMenu } from "../../../src/core/mainMenuModel";
import type { MenuToScreen } from "../../../src/core/mainMenuView";
import type { WorkFormatKey } from "../../../src/core/workFormat";

/**
 * **選んだ作品は、どの画面から見ても1つ**（設計書6.124.5）。
 *
 * メニューと相談が別々に作品を覚えていたので、メニューで選び直しても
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
const { MainMenuPanel } = await import("../../../src/features/mainMenuPanel");
const { createMainMenuStateReader } = await import("../../../src/features/mainMenuState");

function work(id: string, title: string): WorkEntry {
  return { id, title, folderPath: `C:/works/${title}` } as WorkEntry;
}
const A = work("work-a", "灯台");
const B = work("work-b", "港町");

function setup(
  saved: string | undefined = A.id,
  loadFormat: (work: WorkEntry) => Promise<WorkFormatKey | undefined> = async () => undefined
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
  // `extension.ts` と同じつなぎ
  const menu = new MainMenuPanel({
    extensionUri: vscode.Uri.parse("file:///ext"),
    readState: createMainMenuStateReader({
      readJoinedWorks: async () => undefined,
      selectableWorks: () => registry.list(),
      selectedWork: () => selected.work(),
      mode: () => "author",
      runtimeAllowsProcesses: () => true,
      countOfWork: () => 0,
      readFacts: async () => {
        throw new Error("この試験では読まない");
      },
      readFormat: loadFormat,
      readKind: async () => undefined,
    }),
    currentWorkId: () => selected.id(),
    currentMode: () => "author",
    runCommand: async () => undefined,
    selectWork: (id) => selected.select(id),
    closeWork: () => selected.close(),
    search: searchMenu,
    openView: async () => undefined,
  });
  selected.onDidChange(() => void menu.refresh());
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
  return { selected, menu, panel };
}

/** メニューの画面を開いた形にする。`shown()` は、画面にいま出ている作品 */
async function openMenu(h: ReturnType<typeof setup>) {
  const posted: MenuToScreen[] = [];
  let receive: (message: unknown) => void = () => undefined;
  h.menu.resolveWebviewView({
    visible: true,
    show: () => undefined,
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
    onDidDispose: () => ({ dispose: () => undefined }),
    webview: {
      options: {},
      html: "",
      cspSource: "csp",
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        receive = listener;
        return { dispose: () => undefined };
      },
      postMessage: (message: MenuToScreen) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    },
  } as unknown as vscode.WebviewView);
  const views = () => posted.flatMap((message) => (message.type === "view" ? [message.view] : []));
  const send = async (message: unknown): Promise<void> => {
    receive(message);
    await settle();
  };
  await send({ type: "ready", fresh: true, query: "" });
  return { views, send, shown: () => views().at(-1)?.works.selectedId };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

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
  test("メニューで選ぶと、相談の作品も替わる", async () => {
    const h = setup();
    const menu = await openMenu(h);
    await menu.send({ type: "selectWork", id: B.id });
    expect(h.panel.currentWorkId()).toBe(B.id);
    expect(menu.shown()).toBe(B.id);
  });

  test("別の作品のファイルが前に出ると、メニューの作品も替わる", async () => {
    const h = setup();
    const menu = await openMenu(h);
    h.panel.trackEditor(editorOf("C:/works/港町/001.txt"));
    await settle();
    expect(menu.shown()).toBe(B.id);
  });

  test("ファイルを開いたまま別の作品を選ぶと、相談の作品も選んだほうになる", async () => {
    const h = setup();
    const menu = await openMenu(h);
    h.panel.trackEditor(editorOf("C:/works/灯台/001.txt"));
    await menu.send({ type: "selectWork", id: B.id });
    expect(h.panel.currentWorkId()).toBe(B.id);
  });

  test("メニューの［×］で閉じると、どの画面も選んでいない状態になる", async () => {
    const h = setup();
    const menu = await openMenu(h);
    await menu.send({ type: "closeWork", workId: A.id });
    expect(menu.shown()).toBeNull();
    expect(h.panel.currentWorkId()).toBeUndefined();
  });

  test("原稿の範囲を渡して相談すると、その原稿の作品を選ぶ", async () => {
    const h = setup();
    const menu = await openMenu(h);
    h.panel.trackDocument(editorOf("C:/works/港町/001.txt").document, undefined);
    await settle();
    expect(menu.shown()).toBe(B.id);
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

  test("メニュー：読んでいる間に替わったら、前の作品の並びを新しい作品の名前の下へ出さない", async () => {
    const finish = new Map<string, (format: WorkFormatKey) => void>();
    const h = setup(A.id, (target) => new Promise((resolve) => finish.set(target.id, resolve)));
    const menu = await openMenu(h);
    h.selected.select(B.id);
    finish.get(A.id)!("memo");
    await settle();
    expect(menu.views()).toEqual([]);
    finish.get(B.id)!("long");
    await settle();
    expect(menu.views().map((view) => view.works.selectedId)).toEqual([B.id]);
    const labels = menu.views()[0].categories.flatMap((category) =>
      category.sections.flatMap((section) => section.items.map((item) => item.label))
    );
    // A は創作メモ集なので、A の形式で絞ると伏線検知が消える
    expect(labels).toContain("伏線検知");
  });
});
