import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 校正・メモパネルが、開いている話に連動する（作者の頼み 2026-12-06「校正メモパネルですが、
 * 開いたエディターに連動しないですね」。選んだ形は「自動で追う＋固定のピン」。設計書6.40.4）。
 *
 * 見張ること：
 * - 話が替わると、パネルの出す話が替わる（原稿の画面・文字の画面のどちらの道でも）
 * - 原稿の画面は `activeTextEditor` を持たないので、原稿エディターの「前に出ている原稿」から辿る
 * - ［この話に固定］を入れると替わらない。外すと、いま前の話へ追いつく
 * - 作品をまたいだら、その作品の話へ替える（ほかのパネルと同じ作品に重ねない）
 * - **焦点を動かす呼び出しをしない**（パネルを前に出さない・新しく作らない・コマンドを撃たない）
 */

interface FakePanel {
  title: string;
  viewColumn: number | undefined;
  webview: {
    html: string;
    options: Record<string, unknown>;
    cspSource: string;
    onDidReceiveMessage: (handler: (message: unknown) => void) => { dispose: () => void };
    postMessage: (message: { type: string; data?: Record<string, unknown> }) => Promise<boolean>;
  };
  onDidDispose: (handler: () => void) => { dispose: () => void };
  reveal: ReturnType<typeof vi.fn>;
  dispose: () => void;
  received?: (message: unknown) => void;
  disposed: boolean;
  disposeHandlers: Array<() => void>;
  posted: Array<{ type: string; data?: Record<string, unknown> }>;
}

function fakePanel(title: string): FakePanel {
  const panel: FakePanel = {
    title,
    viewColumn: 2,
    disposed: false,
    disposeHandlers: [],
    posted: [],
    webview: {
      html: "",
      options: {},
      cspSource: "vscode-webview:",
      onDidReceiveMessage: (handler) => {
        panel.received = handler;
        return { dispose: () => undefined };
      },
      postMessage: (message) => {
        panel.posted.push(message);
        return Promise.resolve(true);
      },
    },
    onDidDispose: (handler) => {
      panel.disposeHandlers.push(handler);
      return { dispose: () => undefined };
    },
    reveal: vi.fn(),
    dispose: () => {
      if (panel.disposed) return;
      panel.disposed = true;
      for (const handler of panel.disposeHandlers) handler();
    },
  };
  return panel;
}

const created: FakePanel[] = [];

vi.mock("vscode", () => {
  const noop = () => undefined;
  class TabInputWebview {}
  class TabInputText {}
  class TabInputCustom {}
  /** 台帳（メモの印・指摘の置き場など）が「まだ無い」ことを、製品と同じ形で返す */
  class FileSystemError extends Error {
    constructor(
      message: string,
      readonly code: string
    ) {
      super(message);
    }
  }
  return {
    FileSystemError,
    commands: { executeCommand: vi.fn() },
    TabInputWebview,
    TabInputText,
    TabInputCustom,
    window: {
      showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
      showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
      showErrorMessage: vi.fn(),
      activeTextEditor: undefined,
      activeColorTheme: { kind: 1 },
      createOutputChannel: () => ({ appendLine: noop, show: noop, dispose: noop }),
      createWebviewPanel: vi.fn((_type: string, title: string) => {
        const panel = fakePanel(title);
        created.push(panel);
        return panel;
      }),
      registerWebviewPanelSerializer: () => ({ dispose: noop }),
      tabGroups: { all: [], close: vi.fn(async () => true) },
    },
    workspace: {
      getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
      fs: {
        readFile: vi.fn(async (uri: { fsPath: string }) => {
          throw new FileSystemError(uri.fsPath, "FileNotFound");
        }),
        writeFile: vi.fn(async () => undefined),
        createDirectory: vi.fn(async () => undefined),
      },
    },
    Uri: { file: (p: string) => ({ fsPath: p }) },
    ViewColumn: { One: 1, Two: 2, Beside: -2 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3 },
  };
});

import { absPath } from "../support/osPath";

const A1 = absPath("小説", "駅の話", "本文", "001.txt");
const A2 = absPath("小説", "駅の話", "本文", "002.txt");
const A_SETTINGS = absPath("小説", "駅の話", "設定", "人物.json");
const B1 = absPath("小説", "海の話", "本文", "001.txt");
const C1 = absPath("小説", "山の話", "本文", "001.txt");

/** 作品ごとの話（走査の代役が返す） */
const EPISODES: Record<string, Array<{ filePath: string; fileName: string; hasConflictMarkers: boolean }>> = {
  a: [
    { filePath: A1, fileName: "001.txt", hasConflictMarkers: false },
    { filePath: A2, fileName: "002.txt", hasConflictMarkers: false },
  ],
  b: [{ filePath: B1, fileName: "001.txt", hasConflictMarkers: false }],
  c: [{ filePath: C1, fileName: "001.txt", hasConflictMarkers: false }],
};

/** 話の題（見出しに出す） */
const TITLES: Record<string, string> = { [A1]: "終電", [A2]: "始発", [B1]: "潮騒", [C1]: "尾根" };

vi.mock("../../../src/core/scanner", () => ({
  scanWork: vi.fn(async (work: { id: string }) => ({ episodes: EPISODES[work.id] ?? [] })),
}));

vi.mock("../../../src/core/textFile", () => ({
  readTextFile: vi.fn(async () => ({
    text: "一行目。\n// メモ\n三行目。\n",
    hash: "h0",
    encoding: "utf8",
    eol: "\n",
    bom: false,
  })),
  writeTextFilePreservingFormat: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../../../src/core/workFormatStore", () => ({
  readWorkFormat: vi.fn(async () => ({})),
}));

vi.mock("../../../src/core/episodeLabel", () => ({
  collectedLabelIndex: () => ({ labelAt: () => "第1話" }),
  episodeTitle: (file: { filePath: string }) => TITLES[file.filePath] ?? "",
  formatChapterLabel: (file: { fileName: string }) => (file.fileName === "002.txt" ? "第2話" : "第1話"),
  isCollectedFile: () => false,
}));

vi.mock("../../../src/features/manuscriptEditor", () => ({
  lastManuscriptCaret: () => undefined,
  removeMemoLineInOpenManuscript: vi.fn(async () => ({ kind: "not_open" })),
  restoreMemoLineInOpenManuscript: vi.fn(async () => ({ kind: "not_open" })),
}));

vi.mock("../../../src/features/revealLocation", () => ({
  revealTextLocation: vi.fn(async () => undefined),
}));

vi.mock("../../../src/views/openDocument", () => ({
  openGeneratedMarkdown: vi.fn(async () => undefined),
}));

import * as vscode from "vscode";
import {
  followSceneMemoEpisode,
  isCaretFromFrontText,
  noteSceneMemoCaret,
  openSceneMemoPanel,
  watchSceneMemoFollow,
  type SceneMemoDeps,
  type SceneMemoFollowSources,
} from "../../../src/features/sceneMemoPanel";
import type { WorkEntry } from "../../../src/models/types";
import { scanWork } from "../../../src/core/scanner";

const WORK_A = { id: "a", title: "駅の話", folderPath: absPath("小説", "駅の話") } as unknown as WorkEntry;
const WORK_B = { id: "b", title: "海の話", folderPath: absPath("小説", "海の話") } as unknown as WorkEntry;
const WORK_C = { id: "c", title: "山の話", folderPath: absPath("小説", "山の話") } as unknown as WorkEntry;

/** 本文の道から作品を引く代役（製品では extension.ts が登録簿から引く） */
function findWork(filePath: string): WorkEntry | undefined {
  return [WORK_A, WORK_B, WORK_C].find((work) => filePath.startsWith(work.folderPath));
}

const deps: SceneMemoDeps = { revealInManuscript: vi.fn(async () => true) };

function context(): vscode.ExtensionContext {
  return { subscriptions: [] } as unknown as vscode.ExtensionContext;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** パネルへ最後に届いた一覧の中身 */
function lastData(panel: FakePanel): Record<string, unknown> {
  const memos = panel.posted.filter((message) => message.type === "memos");
  if (memos.length === 0) throw new Error("一覧がまだ届いていない");
  return memos[memos.length - 1]!.data!;
}

function shownFile(panel: FakePanel): unknown {
  return (lastData(panel).restore as { currentFile: unknown }).currentFile;
}

async function openPanel(work: WorkEntry, filePath: string): Promise<FakePanel> {
  const before = created.length;
  await openSceneMemoPanel(context(), work, deps, { filePath });
  const panel = created[before];
  if (!panel) throw new Error("パネルが作られていない");
  panel.received!({ type: "ready" });
  await settle();
  return panel;
}

beforeEach(() => {
  // 前の試しで開いたパネルを閉じる（作品ごとに1枚の約束があるため）
  for (const panel of created.splice(0)) panel.dispose();
  vi.mocked(vscode.commands.executeCommand).mockClear();
  vi.mocked(vscode.window.createWebviewPanel).mockClear();
});

describe("話が替わると、パネルの出す話が替わる", () => {
  test("同じ作品の別の話が前に出たら、その話へ替え、見出しに作品名と話の題を出す", async () => {
    const panel = await openPanel(WORK_A, A1);
    expect(shownFile(panel)).toBe(A1);
    expect(lastData(panel).showing).toContain("第1話");

    await followSceneMemoEpisode(A2, undefined, findWork);
    await settle();

    expect(shownFile(panel)).toBe(A2);
    const showing = String(lastData(panel).showing);
    expect(showing).toContain("駅の話");
    expect(showing).toContain("第2話");
    expect(showing).toContain("始発");
  });

  test("話でないファイル（設定資料）や、作品の分からない文書では替えない", async () => {
    const panel = await openPanel(WORK_A, A1);
    await followSceneMemoEpisode(A_SETTINGS, undefined, findWork);
    await followSceneMemoEpisode(absPath("どこか", "メモ.txt"), undefined, findWork);
    await settle();
    expect(shownFile(panel)).toBe(A1);
  });

  test("作品をまたいだら、その作品の話へ替える（タブの題と控えの作品も替わる）", async () => {
    const panel = await openPanel(WORK_A, A1);
    await followSceneMemoEpisode(B1, undefined, findWork);
    await settle();

    expect(shownFile(panel)).toBe(B1);
    expect(panel.title).toBe("校正・メモパネル: 海の話");
    expect((lastData(panel).restore as { workId: string }).workId).toBe("b");
    expect(String(lastData(panel).showing)).toContain("海の話");

    // 替えたあとも、その作品の話の切り替えに追いつく（作品の鍵が付け替わっている）
    await followSceneMemoEpisode(A2, undefined, findWork);
    await settle();
    expect(shownFile(panel)).toBe(A2);
  });

  test("ピンの無いパネルが2枚あっても、別の作品へ移るのは1枚だけ", async () => {
    const panelA = await openPanel(WORK_A, A1);
    const panelC = await openPanel(WORK_C, C1);
    await followSceneMemoEpisode(B1, undefined, findWork);
    await settle();
    const shown = [shownFile(panelA), shownFile(panelC)];
    expect(shown.filter((file) => file === B1)).toHaveLength(1);
  });

  test("作品を替える読み込みの途中にカーソルの知らせが重なっても、走査は1回で、最後にその話を出す", async () => {
    const panel = await openPanel(WORK_A, A1);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scan = vi.mocked(scanWork);
    scan.mockClear();
    scan.mockImplementationOnce(async (work) => {
      await gate;
      return { episodes: EPISODES[(work as { id: string }).id] ?? [] } as unknown as Awaited<ReturnType<typeof scanWork>>;
    });

    const first = followSceneMemoEpisode(B1, 1, findWork);
    noteSceneMemoCaret(B1, 2);
    noteSceneMemoCaret(B1, 3);
    await settle();
    release();
    await first;
    await settle();

    const scansOfB = scan.mock.calls.filter(([work]) => (work as { id: string }).id === "b");
    expect(scansOfB).toHaveLength(1);
    expect(shownFile(panel)).toBe(B1);
  });

  test("出している話がその作品の話でなければ、見出しは作品名だけで、固定は押せない", async () => {
    // 作品一覧から開いたときは、最後の原稿のカーソル（別の作品のことがある）が話になる
    const panel = await openPanel(WORK_A, B1);
    expect(lastData(panel).showing).toBe("駅の話");
    expect(lastData(panel).canPin).toBe(false);
    panel.received!({ type: "pin", pinned: true });
    await settle();
    expect(lastData(panel).pinned).toBe(false);
  });

  test("原稿のカーソルの知らせでも、同じ決め方で替わる", async () => {
    const panel = await openPanel(WORK_A, A1);
    noteSceneMemoCaret(A2, 1);
    await settle();
    expect(shownFile(panel)).toBe(A2);
  });
});

describe("［この話に固定］", () => {
  test("入れている間は替わらない。外すと、いま前の話へ追いつく", async () => {
    const panel = await openPanel(WORK_A, A1);
    panel.received!({ type: "pin", pinned: true });
    await settle();
    expect(lastData(panel).pinned).toBe(true);

    await followSceneMemoEpisode(A2, undefined, findWork);
    noteSceneMemoCaret(A2, 3);
    await followSceneMemoEpisode(B1, undefined, findWork);
    await settle();
    expect(shownFile(panel)).toBe(A1);
    expect(panel.title).toBe("校正・メモパネル: 駅の話");

    panel.received!({ type: "pin", pinned: false });
    await settle();
    expect(lastData(panel).pinned).toBe(false);
    expect(shownFile(panel)).toBe(B1);
  });
});

describe("前に出た原稿を知る道（watchSceneMemoFollow）", () => {
  /** 文字の画面の知らせが渡す editor の形（`SceneMemoFollowSources` の言い分） */
  type EditorLike = Parameters<Parameters<SceneMemoFollowSources["onDidChangeActiveTextEditor"]>[0]>[0];

  function sources(front: { filePath: string; active: boolean } | undefined) {
    let fireFront: () => void = () => undefined;
    let fireEditor: (editor: EditorLike) => void = () => undefined;
    const current = { front };
    return {
      current,
      fireFront: () => fireFront(),
      fireEditor: (editor: unknown) => fireEditor(editor as EditorLike),
      given: {
        onDidChangeFrontManuscript: (listener: () => void) => {
          fireFront = listener;
          return { dispose: () => undefined };
        },
        frontManuscript: () => current.front,
        onDidChangeActiveTextEditor: (listener: (editor: EditorLike) => void) => {
          fireEditor = listener;
          return { dispose: () => undefined };
        },
        findWork,
      },
    };
  }

  test("原稿の画面が前に出たら、activeTextEditor が無くても原稿エディターの側から辿る", async () => {
    const panel = await openPanel(WORK_A, A1);
    const s = sources({ filePath: A2, active: true });
    const watcher = watchSceneMemoFollow(s.given);
    s.fireFront();
    await settle();
    expect(shownFile(panel)).toBe(A2);
    watcher.dispose();
  });

  test("原稿の画面が後ろへ回った知らせ（active でない）では替えない", async () => {
    const panel = await openPanel(WORK_A, A1);
    const s = sources({ filePath: A2, active: false });
    const watcher = watchSceneMemoFollow(s.given);
    s.fireFront();
    await settle();
    expect(shownFile(panel)).toBe(A1);
    watcher.dispose();
  });

  test("文字の画面が前に出たら替える。焦点がパネルへ移った（editor が無い）ときは替えない", async () => {
    const panel = await openPanel(WORK_A, A1);
    const s = sources(undefined);
    const watcher = watchSceneMemoFollow(s.given);
    s.fireEditor({ document: { uri: { fsPath: A2, scheme: "file", toString: () => `file:///${A2}` } } });
    await settle();
    expect(shownFile(panel)).toBe(A2);
    s.fireEditor(undefined);
    await settle();
    expect(shownFile(panel)).toBe(A2);
    watcher.dispose();
  });
});

/*
  裏に回った原稿の面から遅れて届いたカーソルの知らせで、パネルが前の話へ戻らない
  （2026-12-07、E2E memoPanelFollowEpisode が続けて流した回に1度だけ落ちた。2話目が前なのに
  見出しが第1話のまま）。原稿の画面はカーソルを 200ms まとめて送るので、話を替えた直後に
  前の面の知らせが追い越して届くことがある。
*/
describe("裏に回った原稿の面から遅れて届いたカーソルの知らせ", () => {
  type EditorLike = Parameters<Parameters<SceneMemoFollowSources["onDidChangeActiveTextEditor"]>[0]>[0];

  function sources(front: { filePath: string; active: boolean } | undefined) {
    let fireFront: () => void = () => undefined;
    let fireEditor: (editor: EditorLike) => void = () => undefined;
    const current = { front };
    return {
      current,
      fireFront: () => fireFront(),
      fireEditor: (editor: unknown) => fireEditor(editor as EditorLike),
      given: {
        onDidChangeFrontManuscript: (listener: () => void) => {
          fireFront = listener;
          return { dispose: () => undefined };
        },
        frontManuscript: () => current.front,
        onDidChangeActiveTextEditor: (listener: (editor: EditorLike) => void) => {
          fireEditor = listener;
          return { dispose: () => undefined };
        },
        findWork,
      },
    };
  }

  // 期待が落ちても見張りを外す（控えが残ると、後ろの試しのカーソルの知らせを捨てる）
  const watchers: Array<{ dispose(): void }> = [];
  function watch(given: SceneMemoFollowSources): void {
    watchers.push(watchSceneMemoFollow(given));
  }
  afterEach(() => {
    for (const watcher of watchers.splice(0)) watcher.dispose();
  });

  function textEditorOf(filePath: string): unknown {
    return { document: { uri: { fsPath: filePath, scheme: "file", toString: () => `file:///${filePath}` } } };
  }

  test("2話目の原稿が前に出たあと、1話目の面から遅れたカーソルが来ても、2話目のまま", async () => {
    const panel = await openPanel(WORK_A, A1);
    const s = sources({ filePath: A2, active: true });
    watch(s.given);
    s.fireFront();
    await settle();
    expect(shownFile(panel)).toBe(A2);

    noteSceneMemoCaret(A1, 2);
    await settle();
    expect(shownFile(panel)).toBe(A2);
    expect(String(lastData(panel).showing)).toContain("第2話");
  });

  test("前に出た知らせより先に、いま前の原稿からのカーソルが届いたら追う", async () => {
    const panel = await openPanel(WORK_A, A1);
    const s = sources({ filePath: A1, active: true });
    watch(s.given);
    s.fireFront();
    await settle();
    // 前に出た知らせより先に、いま前の原稿（A2）のカーソルが届いた形。比べる相手は
    // その時点の前の原稿なので追う（合本では前の原稿とカーソルの本文が同じファイルになる）
    s.current.front = { filePath: A2, active: true };
    noteSceneMemoCaret(A2, 1);
    await settle();
    expect(shownFile(panel)).toBe(A2);
  });

  test("焦点がパネルへ移っていても（前の原稿は active でない）、その原稿からのカーソルは追い、裏の原稿からは追わない", async () => {
    const panel = await openPanel(WORK_A, A1);
    const s = sources({ filePath: A2, active: true });
    watch(s.given);
    s.fireFront();
    await settle();
    s.current.front = { filePath: A2, active: false };

    noteSceneMemoCaret(A1, 3);
    await settle();
    expect(shownFile(panel)).toBe(A2);

    noteSceneMemoCaret(A2, 3);
    await settle();
    expect(shownFile(panel)).toBe(A2);
    expect(String(lastData(panel).showing)).toContain("第2話");
  });

  test("文字の画面で2話目を前に出したあと、最後の原稿の面（1話目）から遅れたカーソルが来ても、2話目のまま", async () => {
    const panel = await openPanel(WORK_A, A1);
    // 原稿の面は1話目だったが、いまは文字の画面が前（frontManuscript は最後の面を返す）
    const s = sources({ filePath: A1, active: false });
    watch(s.given);
    s.fireEditor(textEditorOf(A2));
    await settle();
    expect(shownFile(panel)).toBe(A2);

    noteSceneMemoCaret(A1, 2);
    await settle();
    expect(shownFile(panel)).toBe(A2);
  });

  test("文字の画面のあとで原稿の面（1話目）を前へ戻せば、その面のカーソルをまた追う", async () => {
    const panel = await openPanel(WORK_A, A1);
    const s = sources({ filePath: A1, active: false });
    watch(s.given);
    s.fireEditor(textEditorOf(A2));
    await settle();
    s.current.front = { filePath: A1, active: true };
    s.fireFront();
    await settle();
    expect(shownFile(panel)).toBe(A1);
    noteSceneMemoCaret(A1, 3);
    await settle();
    expect(shownFile(panel)).toBe(A1);
  });

  test("ピンを入れている間に遅れたカーソルが来ても、外したときは前の話（2話目）へ追いつく", async () => {
    const panel = await openPanel(WORK_A, A1);
    panel.received!({ type: "pin", pinned: true });
    await settle();
    const s = sources({ filePath: A2, active: true });
    watch(s.given);
    s.fireFront();
    noteSceneMemoCaret(A1, 2);
    await settle();
    expect(shownFile(panel)).toBe(A1);

    panel.received!({ type: "pin", pinned: false });
    await settle();
    expect(shownFile(panel)).toBe(A2);
  });

  /*
    同じ判定を、右の単話プロットの追従と原稿エディターの「最後のカーソル」へ渡す口（1.14.10）。
    見張りの控え（文字の画面で前に出た本文）まで含めて、パネルと同じ答えを返すこと
  */
  test("渡す口：2話目の原稿が前に出たあとの1話目の知らせは前の本文ではなく、2話目のものは前の本文", () => {
    const s = sources({ filePath: A2, active: true });
    watch(s.given);
    s.fireFront();
    expect(isCaretFromFrontText(A1)).toBe(false);
    expect(isCaretFromFrontText(A2)).toBe(true);
  });

  test("渡す口：文字の画面で2話目を前に出したあとは、最後の原稿の面（1話目）の知らせを前の本文としない", () => {
    const s = sources({ filePath: A1, active: false });
    watch(s.given);
    s.fireEditor(textEditorOf(A2));
    expect(isCaretFromFrontText(A1)).toBe(false);
  });

  test("渡す口：焦点がパネルへ移った直後も、最後に前へ出た原稿の知らせは前の本文", () => {
    const s = sources({ filePath: A1, active: true });
    watch(s.given);
    s.fireFront();
    s.current.front = { filePath: A1, active: false };
    expect(isCaretFromFrontText(A1)).toBe(true);
  });

  test("渡す口：見張りが立っていなければ、今までどおり全部追う", () => {
    expect(isCaretFromFrontText(A1)).toBe(true);
  });
});

describe("焦点を奪わない", () => {
  test("追うときは、パネルを前に出さず・作らず・コマンドも撃たない", async () => {
    const panel = await openPanel(WORK_A, A1);
    panel.reveal.mockClear();
    vi.mocked(vscode.window.createWebviewPanel).mockClear();

    await followSceneMemoEpisode(A2, 1, findWork);
    noteSceneMemoCaret(A2, 2);
    await followSceneMemoEpisode(B1, 1, findWork);
    await settle();

    expect(shownFile(panel)).toBe(B1);
    expect(panel.reveal).not.toHaveBeenCalled();
    expect(vscode.window.createWebviewPanel).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });
});
