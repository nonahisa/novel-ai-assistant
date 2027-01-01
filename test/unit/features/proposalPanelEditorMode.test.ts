import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 編集者モードでは本文を書き換えない（設計書5.6の柱）。
 *
 * `applyIssue` は `isEditorMode()` が真なら `proposeIssue` へ回し、
 * 本文には触らず提案の台帳（`.aiwriter/proposals/proposals.jsonl`）へ
 * 積むだけの作りになっている。ところが `isEditorMode` を差し替えている
 * 既存テストは全部 `() => false`（作者モード）で固定されており、
 * `() => true`（編集者モード）を通す既存テストが無かった。
 *
 * **編集部は本文を書き換えず、提案として置く**——この柱が崩れていないかを
 * 直に確かめる。作者モード側（書き込みが起きること）は
 * `proposalPanelUndo.test.ts` などが既に見ている。
 */

/** 偽の本文。書き込みが起きればここが変わるはずだが、編集者モードでは変わらない */
let text = "";
/** 偽のディスク（`proposals.jsonl` はここに溜まる） */
const files = new Map<string, Uint8Array>();

vi.mock("vscode", () => {
  const noop = () => undefined;
  return {
    commands: { executeCommand: vi.fn() },
    window: {
      showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
      showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
      showErrorMessage: vi.fn(),
      showTextDocument: vi.fn(),
      visibleTextEditors: [],
      createOutputChannel: () => ({
        appendLine: noop,
        show: noop,
        dispose: noop,
      }),
    },
    workspace: {
      getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
      textDocuments: [],
      fs: {
        readFile: vi.fn(async (uri: { fsPath: string }) => {
          const bytes = files.get(uri.fsPath);
          if (!bytes) throw Object.assign(new Error("FileNotFound"), { code: "FileNotFound" });
          return bytes;
        }),
        writeFile: vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
          files.set(uri.fsPath, bytes);
        }),
        createDirectory: vi.fn(async () => undefined),
      },
    },
    Uri: { file: (p: string) => ({ fsPath: p }) },
    EventEmitter: class {
      event = () => ({ dispose: noop });
      fire = noop;
    },
    ThemeIcon: class {},
    ThemeColor: class {},
    MarkdownString: class {},
    Range: class {},
    Position: class {},
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    ViewColumn: { One: 1 },
  };
});

// **本文の書き込みは `writeTextFilePreservingFormat` だけを通る**（規則1）。
// 編集者モードでは1回も呼ばれないことを、このモックで確かめる
// 作品の設定ファイルを読まずに既定のメモの印で数える（台帳の bodyLine。設計書6.96.5）
vi.mock("../../../src/core/memoMarkerStore", async () => {
  const stub = await import("../support/memoMarkerStoreStub");
  return { ...stub, readMemoMarkers: vi.fn(stub.readMemoMarkers) };
});

vi.mock("../../../src/core/textFile", () => ({
  readTextFile: vi.fn(async () => ({
    text,
    hash: "h",
    encoding: "utf8",
    eol: "\n",
    bom: false,
  })),
  sameFilePath: () => false,
  writeTextFilePreservingFormat: vi.fn(async (_path: string, next: string) => {
    text = next;
    return { ok: true };
  }),
}));

vi.mock("../../../src/core/fileLockStore", () => ({
  FileLockStore: class {
    async lockFor(): Promise<undefined> {
      return undefined;
    }
  },
}));

/** 編集履歴。ここでは「誰が」「何を」提案したかだけを見る */
const edits: Array<{ actor: string; action: string; detail?: string }> = [];
vi.mock("../../../src/core/actorContext", () => ({
  isEditorMode: () => true,
  manualActor: () => "editor",
  recordEdit: vi.fn(
    async (
      _work: unknown,
      entry: { actor: string; action: string; detail?: string }
    ) => {
      edits.push(entry);
    }
  ),
}));

// gitの実行に環境依存させない（記名は固定値でよい）
vi.mock("../../../src/core/gitAttribution", () => ({
  tryGitUserName: vi.fn(async () => "編集部"),
}));

import { uniqueTargetOf } from "../../../src/core/uniqueContext";
import { ProposalStore } from "../../../src/core/proposalStore";
import { ProposalPanel } from "../../../src/features/proposalPanel";
import { writeTextFilePreservingFormat } from "../../../src/core/textFile";
import type { WorkEntry } from "../../../src/models/types";
import { readMemoMarkers } from "../../../src/core/memoMarkerStore";
import { DEFAULT_MEMO_MARKERS } from "../../../src/core/memoMarkers";

const work: WorkEntry = {
  id: "w1",
  title: "いじめられっ子",
  folderPath: "C:/小説/いじめられっ子",
  registeredAt: "2026-09-06T00:00:00.000Z",
};

const line = "　彼女が走った。彼は走つた。";
const original = `${line}\n　夜が明けた。\n`;

const typo = {
  filePath: "C:/小説/いじめられっ子/本文/003.txt",
  chunkHash: "h1",
  line: 1,
  original: "彼は走つた。",
  target: "走つた",
  suggestion: "走った",
  reason: "促音の誤り",
  confidence: "high" as const,
};

function fakeView() {
  return {
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: () => Promise.resolve(true),
    },
    onDidDispose: () => ({ dispose: () => undefined }),
  };
}

function panelWithItem(): ProposalPanel {
  const panel = new ProposalPanel();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  panel.resolveWebviewView(fakeView() as any);
  panel.showResults(work, [typo]);
  return panel;
}

function firstId(panel: ProposalPanel): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (panel as any).items[0].id as string;
}

function firstItem(panel: ProposalPanel): { status: string; statusDetail?: string } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (panel as any).items[0];
}

async function press(panel: ProposalPanel, type: "apply"): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (panel as any).handleMessage({ type, id: firstId(panel) });
}

beforeEach(() => {
  text = original;
  files.clear();
  edits.length = 0;
  vi.mocked(writeTextFilePreservingFormat).mockClear();
});

describe("編集者モードでは本文を書き換えず、提案として置く（設計書5.6）", () => {
  test("『適用』を押しても本文は変わらず、台帳へ提案が積まれる", async () => {
    const panel = panelWithItem();

    await press(panel, "apply");

    // **本文への書き込みが1回も呼ばれない。** 編集部は本文を触らない
    expect(writeTextFilePreservingFormat).not.toHaveBeenCalled();
    expect(text).toBe(original);

    // 提案の台帳（proposals.jsonl）へ積まれている
    const written = [...files.entries()].find(([path]) =>
      path.endsWith("proposals.jsonl")
    );
    expect(written).toBeDefined();
    const [, bytes] = written!;
    const saved = new TextDecoder().decode(bytes);
    expect(saved).toContain('"kind":"proposal"');
    expect(saved).toContain(typo.suggestion);
    // 届いたときの行の文（保存してある本文のその行）を持たせる（設計書6.96.5。1.15.8〜）
    expect(JSON.parse(saved.trim().split("\n")[0]).lineText).toBe(line);
    expect(JSON.parse(saved.trim().split("\n")[0]).bodyLine).toBe(0);
    expect(JSON.parse(saved.trim().split("\n")[0]).bodyLineAt).toBe(0);

    // 画面上も「適用済み」ではなく「提案として送った」旨になる
    expect(firstItem(panel).status).toBe("applied");
    expect(firstItem(panel).statusDetail).toBe("提案として作者へ送信しました。");

    // 編集履歴には「提案した」が残る（本文を「反映した」とは書かない）
    expect(edits).toHaveLength(1);
    expect(edits[0].actor).toBe("editor");
    expect(edits[0].action).toContain("提案した");
  });

  test("保存してある本文のその行に原文が無ければ（検知のあとで変わった）、行の文も上の行の数も持たせない", async () => {
    const panel = panelWithItem();
    // 検知のあとで作者が1行目を書き換えた（「彼は走つた。」が無い）
    text = "　彼女が歩いた。\n　夜が明けた。\n";

    await press(panel, "apply");

    const written = [...files.entries()].find(([path]) => path.endsWith("proposals.jsonl"));
    expect(written).toBeDefined();
    const row = JSON.parse(new TextDecoder().decode(written![1]).trim().split("\n")[0]);
    expect(row.kind).toBe("proposal");
    expect(row).not.toHaveProperty("lineText");
    expect(row).not.toHaveProperty("bodyLine");
    expect(row).not.toHaveProperty("bodyLineAt");
  });

  test("同じ文の行が話に2つあれば、移す用の数（bodyLine）は持たせず、確かめ用の数（bodyLineAt）は持たせる", async () => {
    const panel = panelWithItem();
    text = `${line}\n　夜が明けた。\n${line}\n`;

    await press(panel, "apply");

    const row = ledgerRow();
    expect(row.kind).toBe("proposal");
    expect(row.lineText).toBe(line);
    expect(row).not.toHaveProperty("bodyLine");
    expect(row.bodyLineAt).toBe(0);
  });

  test("同じ語が1行に並ぶ行の指摘は、直す語の位置も台帳へ渡す。要らない指摘には欄を書かない", async () => {
    text = "よい、よい、よい\n";
    const panel = panelWithItem();
    panel.showResults(work, [
      { ...typo, chunkHash: "h2", original: "よい、よい、よい", target: "よい", targetOffset: 6, suggestion: "良い" },
    ], "表記ゆれ");
    await press(panel, "apply");
    expect(ledgerRow()).toMatchObject({ original: "よい、よい、よい", targetAt: { offset: 6, target: "よい" } });

    files.clear();
    text = original;
    await press(panelWithItem(), "apply");
    expect(ledgerRow()).not.toHaveProperty("targetAt");
  });

  test("その作品の印が読めないときは、上の行の数を2つとも持たせない", async () => {
    const panel = panelWithItem();
    vi.mocked(readMemoMarkers).mockImplementation(async () => {
      throw new Error("作品の設定が壊れている");
    });
    try {
      await press(panel, "apply");
    } finally {
      vi.mocked(readMemoMarkers).mockImplementation(async () => DEFAULT_MEMO_MARKERS);
    }

    const row = ledgerRow();
    expect(row.lineText).toBe(line);
    expect(row).not.toHaveProperty("bodyLine");
    expect(row).not.toHaveProperty("bodyLineAt");
  });
});

/** 台帳（proposals.jsonl）の最初の行 */
function ledgerRow(): Record<string, unknown> {
  const written = [...files.entries()].find(([path]) => path.endsWith("proposals.jsonl"));
  expect(written).toBeDefined();
  return JSON.parse(new TextDecoder().decode(written![1]).trim().split("\n")[0]) as Record<string, unknown>;
}

test("同じ語が並ぶ行の1つめと2つめを送ると、番号の違う2件が台帳に並ぶ", async () => {
  files.clear();
  text = "よい、よい。\n良い朝だ。\n";
  const panel = new ProposalPanel();
  const issue = (column: number) => ({
    ...typo, ...uniqueTargetOf("よい、よい。", column, 2, undefined, "良い"), suggestion: "良い", reason: "表記ゆれ（「良い」に揃える）。",
  });
  panel.showResults(work, [issue(0), issue(3)], "表記ゆれ");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = [...(panel as any).items];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await Promise.all(rows.map((row) => (panel as any).handleMessage({ type: "apply", id: row.id })));
  const views = await new ProposalStore(work).load();
  expect(views.map((view) => view.original).sort()).toEqual(["、よい。", "よい"].sort());

  // 検知のあとに行が変わっていたら、次の語への提案として届かないよう送らない
  files.clear();
  const later = new ProposalPanel();
  later.showResults(work, [issue(0)], "表記ゆれ");
  text = "素敵、よい。\n良い朝だ。\n";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [row] = (later as any).items;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (later as any).handleMessage({ type: "apply", id: row.id });
  expect(row.status).toBe("failed");
  expect(await new ProposalStore(work).load()).toEqual([]);
});
