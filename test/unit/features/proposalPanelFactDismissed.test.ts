import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 矛盾検知（事実の照合）で作者が［無視］した指摘の番号（設計書6.88.8）。
 *
 * 次の実行は、置き場（findings.jsonl）で退けた番号の候補を判定の前に落とす
 * （`checkFactContradictions` の `skipDismissed`。番号は `factContradictionFindingId`）。
 * **パネルが［無視］で書く番号と、検知の側が作る番号が同じでなければ、何も抑えない**
 * ——しかも画面では「また並んだ」としか見えない。ここでは本物のパネルで［無視］を押し、
 * 置き場に書かれた番号を、検知の側の式で作った番号と突き合わせる。
 *
 * 本文は作り物（作者の作品は読まない）。
 */

/** 偽の本文 */
let text = "";
/** 偽のディスク（`findings.jsonl` はここに溜まる） */
const files = new Map<string, Uint8Array>();

vi.mock("vscode", () => {
  const noop = () => undefined;
  return {
    commands: { executeCommand: vi.fn(async () => undefined) },
    window: {
      showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
      showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
      showErrorMessage: vi.fn(),
      showTextDocument: vi.fn(),
      setStatusBarMessage: vi.fn(() => ({ dispose: noop })),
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

vi.mock("../../../src/core/textFile", () => ({
  readTextFile: vi.fn(async () => ({ text, hash: "h", encoding: "utf8", eol: "\n", bom: false })),
  sameFilePath: () => false,
  writeTextFilePreservingFormat: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../../../src/core/fileLockStore", () => ({
  FileLockStore: class {
    async lockFor(): Promise<undefined> {
      return undefined;
    }
  },
}));

vi.mock("../../../src/core/actorContext", () => ({
  isEditorMode: () => false,
  manualActor: () => "author",
  recordEdit: vi.fn(async () => undefined),
}));

vi.mock("../../../src/features/sceneMemoPanel", () => ({
  refreshSceneMemoFindings: vi.fn(async () => undefined),
}));

import { ProposalPanel } from "../../../src/features/proposalPanel";
import type { ContradictionViewItem } from "../../../src/features/proposalPanel";
import { FindingStore } from "../../../src/features/findingStore";
import { factContradictionFindingId } from "../../../src/core/findingSource";
import type { WorkEntry } from "../../../src/models/types";

const work: WorkEntry = {
  id: "w1",
  title: "灯台の話",
  folderPath: "C:/小説/灯台の話",
  registeredAt: "2026-12-09T00:00:00.000Z",
};

const FILE = "C:/小説/灯台の話/本文/003.txt";
const EXCERPT = "　ミナは黒髪をなびかせた。";
const ORIGINAL_TEXT = `　夜の港は静かだった。\n${EXCERPT}\n　波の音だけが聞こえた。\n`;

/** 提案パネルへ渡す1件（`checkFactContradictions` の結果の形） */
const issue = {
  filePath: FILE,
  line: 2,
  chunkHash: "fp-髪の色",
  excerpt: EXCERPT,
  category: "設定",
  settingSays: "ミナの髪の色は銀髪",
  textSays: "ミナの髪の色は黒髪",
  note: "同じ人物の髪の色が食い違っています（確信度: 高）",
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

function newPanel(): ProposalPanel {
  const registry = {
    resolve: () => ({ provider: { id: "ollama", isPaid: false, generate: vi.fn() }, model: "gemma4:e4b" }),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const panel = new ProposalPanel(registry as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  panel.resolveWebviewView(fakeView() as any);
  return panel;
}

function contradictionsOf(panel: ProposalPanel): ContradictionViewItem[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (panel as any).contradictions as ContradictionViewItem[];
}

async function press(panel: ProposalPanel, type: string, id: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (panel as any).handleMessage({ type, id });
}

/** 指摘の記録（待たない作り）が書き終わるまで待つ */
async function settleWrites(): Promise<void> {
  for (let round = 0; round < 20; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

beforeEach(() => {
  text = ORIGINAL_TEXT;
  files.clear();
});

describe("［無視］で書く番号と、次の実行が落とす番号", () => {
  test("提案パネルの［無視］が置き場へ書く番号は、検知の側が作る番号と同じ", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [issue]);
    await settleWrites();
    const [row] = contradictionsOf(panel);

    await press(panel, "dismiss", row.id);
    await settleWrites();

    const dismissed = await new FindingStore(work).dismissedIds();
    expect(dismissed).toEqual(new Set([factContradictionFindingId(work.folderPath, issue)]));
  });

  test("置き場へ書かれた指摘の番号（校正・メモパネルの［見送る］が指す番号）も、検知の側が作る番号と同じ", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [issue]);
    await settleWrites();

    const recorded = await new FindingStore(work).load();
    expect(recorded.map((finding) => finding.id)).toEqual([
      factContradictionFindingId(work.folderPath, issue),
    ]);
  });

  test("行がずれて画面の行の番号が変わっても、検知の側の番号は変わらない", () => {
    // 画面の行の番号は `f:チャンク:行:並び` なので、行がずれると別の行になる。置き場の番号は行を含まない
    expect(factContradictionFindingId(work.folderPath, { ...issue, line: 9 })).toBe(
      factContradictionFindingId(work.folderPath, issue)
    );
  });

  test("資料の側の書き方が引用の候補（本文に無い引用）でも、［無視］の番号と揃う", async () => {
    // 後ろ側が資料由来だと、引用は資料の書き方になり本文に無い。置き場は指摘の行を書かず、判断の行だけが残る
    const fromRecord = { ...issue, excerpt: "ミナ：髪の色は銀髪（設定資料）" };
    const panel = newPanel();
    panel.showFactContradictions(work, [fromRecord]);
    await settleWrites();
    const [row] = contradictionsOf(panel);

    await press(panel, "dismiss", row.id);
    await settleWrites();

    expect(await new FindingStore(work).load()).toEqual([]);
    expect(await new FindingStore(work).dismissedIds()).toEqual(
      new Set([factContradictionFindingId(work.folderPath, fromRecord)])
    );
  });
});
