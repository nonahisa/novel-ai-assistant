import { describe, expect, test, vi } from "vitest";
import { ManuscriptEditorProvider, manuscriptRenameFaces } from "../../../src/features/manuscriptEditor";
import { TabInputCustom, Uri, window, workspace } from "../support/vscodeStub";

/**
 * 原稿の画面の立ち上がり（設計書6.25.11）。`resolveCustomTextEditor` をそのまま走らせる。
 *
 * 名前が変わると、VS Code が元の入口の画面を新しい名前で開き、製品がすぐ閉じる。**立ち上がりの途中で閉じた画面が
 * 「開いている原稿」に残る**と、2枚開いていることになり、答えの来ない画面を待って名前の変更もできなくなる
 * （2027-01-02、画面の自動テストの動作の記録で見つけた）。
 */
type Listener = (value: never) => unknown;

// 作り物の VS Code に無い「変わったら知らせる」口は、何も知らせない形で足す
const silent = () => ({ dispose: () => undefined });
for (const [api, names] of [
  [window, ["onDidChangeActiveColorTheme", "onDidChangeActiveTextEditor", "onDidChangeWindowState", "onDidChangeTextEditorSelection"]],
  [
    workspace,
    ["onDidChangeTextDocument", "onDidSaveTextDocument", "onWillSaveTextDocument", "onDidCloseTextDocument", "onDidChangeConfiguration", "onDidRenameFiles"],
  ],
] as const) {
  for (const name of names) (api as unknown as Record<string, unknown>)[name] ??= silent;
}
(workspace as unknown as Record<string, unknown>).createFileSystemWatcher ??= () => ({
  onDidChange: silent,
  onDidCreate: silent,
  onDidDelete: silent,
  dispose: () => undefined,
});

function makePanel(onHtml: () => void = () => undefined) {
  let gone = false;
  const closing: Listener[] = [];
  const receiving: Listener[] = [];
  let html = "";
  const sent: Array<{ type: string }> = [];
  const alive = (): void => {
    if (gone) throw new Error("Webview is disposed");
  };
  const on = (list: Listener[]) => (listener: Listener) => {
    // 閉じたあとに付けた受け口へは、もう何も届かない（VS Code と同じ）
    if (!gone) list.push(listener);
    return { dispose: () => void list.splice(list.indexOf(listener), 1) };
  };
  const nothing = () => ({ dispose: () => undefined });
  return {
    sent,
    receiving,
    hasHtml: () => html !== "",
    close: () => {
      gone = true;
      for (const one of closing.splice(0)) one(undefined as never);
    },
    panel: {
      viewType: "novelai.manuscriptEditor",
      viewColumn: 1,
      active: true,
      visible: true,
      onDidDispose: on(closing),
      onDidChangeViewState: nothing,
      webview: {
        cspSource: "vscode-webview:",
        options: {},
        asWebviewUri: (uri: unknown) => uri,
        get html() {
          return html;
        },
        set html(value: string) {
          alive();
          html = value;
          onHtml();
        },
        onDidReceiveMessage: on(receiving),
        postMessage: async (message: { type: string }) => {
          alive();
          sent.push(message);
          return true;
        },
      },
    },
  };
}

function start(name: string, panel: unknown, workOf: () => unknown = () => undefined) {
  const provider = new ManuscriptEditorProvider(
    { workOf, highlighter: { indexFor: async () => undefined } } as never,
    "setting",
    "novelai.manuscriptEditor"
  );
  const filePath = `C:/書庫/作品/本文/${name}`;
  const document = {
    uri: Uri.file(filePath),
    fileName: filePath,
    isDirty: false,
    version: 1,
    languageId: "markdown",
    lineCount: 1,
    eol: 1,
    getText: () => "朝の記事です。",
  };
  return { filePath, opened: provider.resolveCustomTextEditor(document as never, panel as never, {} as never) };
}

const WORK = { id: "w", title: "作品", folderPath: "C:/書庫/作品" };

describe("立ち上がりの途中で閉じた画面", () => {
  test("（台の確かめ）閉じなければ「開いている原稿」に載り、閉じれば外れる", async () => {
    const face = makePanel();
    const { filePath, opened } = start("開いたまま.md", face.panel, () => WORK);
    await opened;
    expect(manuscriptRenameFaces(filePath).count).toBe(1);
    face.close();
    expect(manuscriptRenameFaces(filePath).count).toBe(0);
  });

  test("どの段で閉じても「開いている原稿」に残らない", async () => {
    for (let steps = 0; steps < 60; steps++) {
      const face = makePanel();
      const { filePath, opened } = start(`閉じる${steps}.md`, face.panel, () => WORK);
      const settled = opened.catch(() => undefined);
      for (let i = 0; i < steps; i++) await Promise.resolve();
      face.close();
      await settled;
      expect(manuscriptRenameFaces(filePath).count, `${steps}段目で閉じた`).toBe(0);
    }
  });

  test("画面の中身を渡したら、待たずに受け口を付ける（画面の最初の知らせを取りこぼさない）", async () => {
    let heardAfter: number | undefined;
    const face = makePanel(() => queueMicrotask(() => (heardAfter = face.receiving.length)));
    await start("受け口.md", face.panel, () => WORK).opened;
    await vi.waitFor(() => expect(heardAfter).toBeDefined());
    expect(heardAfter).toBe(1);
    face.close();
  });
});

/**
 * ［note の画面で書く］：VS Code が元の入口のまま新しい名前へ移した画面を閉じてから、note で開く。
 * 閉じるまでの短い間に打った字を、画面と一緒に消さない。
 */
describe("移ってきた画面を閉じる前に、打った字を確かめる", () => {
  const NOTE = "novelai.manuscriptEditorNote";

  async function closeMoved(name: string, answer: "止めた" | "変換の途中" | "まだ動いていない") {
    const face = makePanel();
    const { filePath, opened } = start(name, face.panel, () => WORK);
    await opened;
    const tab = { input: new TabInputCustom(Uri.file(filePath) as never, "novelai.manuscriptEditor") };
    const tabs = [tab];
    const closedTabs: unknown[] = [];
    const before = (window as unknown as Record<string, unknown>).tabGroups;
    (window as unknown as Record<string, unknown>).tabGroups = {
      all: [{ tabs, viewColumn: 1, activeTab: tab }],
      close: async (one: unknown) => {
        closedTabs.push(one);
        tabs.splice(0);
        face.close();
        return true;
      },
    };
    const tell = (message: unknown): void => face.receiving.forEach((one) => void one(message as never));
    face.panel.webview.postMessage = async (message: { type: string; id?: number; on?: boolean }) => {
      face.sent.push(message);
      if (message.type === "renameHold" && message.on) tell({ type: "renameHeld", id: message.id, ok: answer === "止めた" });
      return true;
    };
    try {
      if (answer !== "まだ動いていない") tell({ type: "unsentStatus", status: {} });
      const started = Date.now();
      await manuscriptRenameFaces("C:/書庫/作品/本文/前の名前.txt").moved(filePath, NOTE);
      return { closed: closedTabs.length, released: face.sent.some((one) => one.type === "renameHold" && (one as { on?: boolean }).on === false), took: Date.now() - started };
    } finally {
      (window as unknown as Record<string, unknown>).tabGroups = before;
      if (closedTabs.length === 0) face.close();
    }
  }

  test("打つのを止められて、残りが無ければ閉じる", async () => {
    expect((await closeMoved("止めた.md", "止めた")).closed).toBe(1);
  });

  test("変換の途中なら閉じずに、打てる形へ戻す", async () => {
    expect(await closeMoved("変換中.md", "変換の途中")).toMatchObject({ closed: 0, released: true });
  });

  test("まだ動いていない画面は、答えを待たずに閉じる", async () => {
    const result = await closeMoved("動く前.md", "まだ動いていない");
    expect(result.closed).toBe(1);
    expect(result.took).toBeLessThan(1_000);
  });
});
