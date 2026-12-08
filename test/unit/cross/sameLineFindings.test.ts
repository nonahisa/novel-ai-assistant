import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 同じ行に指摘・提案が2件あるとき、片方を先に採っても、もう片方が当たる
 * （作者の決定 2026-12-08「本体と合わせて直す」。モバイル版が実機で見つけた。設計書6.96.5）。
 *
 * 起きたこと：同じ行に、編集者の提案「姉→兄」と AI の指摘「がが→が」がある。
 * 提案を先に採ると、AI の指摘の原文（その行の一文）が本文から消え、指摘が外れて
 * 本文に「がが」が残る。
 *
 * **作者が実際に押す入口から通す**——校正・メモパネルの［直す］［採る］と、並べ直し
 * （置き場・台帳はディスクの元の原文を毎回読み直す）。提案パネルの行だけで確かめると、
 * 写し直しがその行のメモリーにしか無いことを見逃す。
 */

/** 偽の本文。書き込みのたびに置き換わる */
let text = "";
/** 偽のディスク（置き場・台帳はここに溜まる） */
const files = new Map<string, Uint8Array>();
const posted: Array<{ type: string; data?: Record<string, unknown> }> = [];
let receive: ((message: unknown) => void) | undefined;

vi.mock("../../../src/core/memoMarkerStore", () => import("../support/memoMarkerStoreStub"));

vi.mock("vscode", () => {
  const noop = () => undefined;
  return {
    commands: { executeCommand: vi.fn(async () => undefined) },
    window: {
      showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
      showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
      showErrorMessage: vi.fn(),
      showTextDocument: vi.fn(),
      visibleTextEditors: [],
      activeTextEditor: undefined,
      activeColorTheme: { kind: 1 },
      createOutputChannel: () => ({ appendLine: noop, show: noop, dispose: noop }),
      createWebviewPanel: () => ({
        webview: {
          html: "",
          cspSource: "vscode-webview:",
          onDidReceiveMessage: (handler: (message: unknown) => void) => {
            receive = handler;
            return { dispose: noop };
          },
          postMessage: (message: { type: string; data?: Record<string, unknown> }) => {
            posted.push(message);
            return Promise.resolve(true);
          },
        },
        onDidDispose: () => ({ dispose: noop }),
        reveal: noop,
        dispose: noop,
      }),
    },
    workspace: {
      getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
      textDocuments: [],
      fs: {
        readFile: vi.fn(async (uri: { fsPath: string }) => {
          const bytes = files.get(uri.fsPath);
          if (!bytes) throw new Error("FileNotFound");
          return bytes;
        }),
        writeFile: vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
          files.set(uri.fsPath, bytes);
        }),
        createDirectory: vi.fn(async () => undefined),
        stat: vi.fn(async (uri: { fsPath: string }) => {
          if (!files.has(uri.fsPath)) throw new Error("FileNotFound");
          return { type: 1, size: files.get(uri.fsPath)?.length ?? 0 };
        }),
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
    ViewColumn: { One: 1, Beside: -2 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3 },
  };
});

/**
 * 作品フォルダーは試しごとに変える。当てた書き換えの控え（`sessionLineEdits`）は
 * 起動のあいだ1つなので、同じ場所だと前の試しの控えが混ざる
 */
const current = vi.hoisted(() => ({ folder: "" }));

vi.mock("../../../src/core/scanner", async () => {
  const nodePath = await import("node:path");
  return {
    scanWork: vi.fn(async () => ({
      episodes: [
        {
          filePath: nodePath.join(current.folder, "本文", "003.txt"),
          fileName: "003.txt",
          hasConflictMarkers: false,
        },
      ],
    })),
  };
});

const writes = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../../src/core/textFile", () => ({
  readTextFile: vi.fn(async () => ({
    text,
    hash: `h${text.length}:${text}`,
    encoding: "utf8",
    eol: "\n",
    bom: false,
  })),
  sameFilePath: () => false,
  writeTextFilePreservingFormat: vi.fn(async (_path: string, next: string) => {
    writes.count += 1;
    text = next;
    return { ok: true };
  }),
}));

vi.mock("../../../src/core/workFormatStore", () => ({
  readWorkFormat: vi.fn(async () => ({})),
}));

vi.mock("../../../src/core/episodeLabel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/core/episodeLabel")>();
  return {
    ...actual,
    collectedLabelIndex: () => ({ labelAt: () => "第3話" }),
    episodeTitle: () => "",
    formatChapterLabel: () => "第3話",
    isCollectedFile: () => false,
  };
});

vi.mock("../../../src/features/manuscriptEditor", () => ({
  lastManuscriptCaret: () => undefined,
  removeMemoLineInOpenManuscript: vi.fn(async () => ({ kind: "notOpen" })),
  restoreMemoLineInOpenManuscript: vi.fn(async () => ({ kind: "not_open" })),
}));

vi.mock("../../../src/features/revealLocation", () => ({
  revealTextLocation: vi.fn(async () => undefined),
}));

vi.mock("../../../src/views/openDocument", () => ({
  openGeneratedMarkdown: vi.fn(async () => undefined),
}));

vi.mock("../../../src/features/reloadAfterWrite", () => ({
  reloadOpenDocumentAfterWrite: vi.fn(async () => undefined),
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

vi.mock("../../../src/core/gitAttribution", () => ({
  tryGitUserName: vi.fn(async () => "作者"),
}));

vi.mock("../../../src/features/authorGithubLogin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/features/authorGithubLogin")>();
  return { ...actual, authorGithubLogin: vi.fn(async () => undefined) };
});

vi.mock("../../../src/features/editingSite", () => ({
  editorLoginForProposal: vi.fn(async () => undefined),
}));

// 送り返しは git を使うので、ここでは走らせない（台帳の採否の行だけを見る）
vi.mock("../../../src/core/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/core/runtime")>();
  return { ...actual, canRunProcesses: () => false };
});

import * as vscode from "vscode";
import { ProposalPanel } from "../../../src/features/proposalPanel";
import { applyFindingFromMemo, undoFindingFromMemo } from "../../../src/features/primeFindings";
import { openSceneMemoPanel } from "../../../src/features/sceneMemoPanel";
import {
  decideEditorProposal,
  loadEditorProposalsForMemo,
} from "../../../src/features/reviewProposals";
import { FindingStore } from "../../../src/features/findingStore";
import { ProposalStore } from "../../../src/core/proposalStore";
import { findingId, type Finding } from "../../../src/models/finding";
import type { WorkEntry } from "../../../src/models/types";
import { absPath } from "../support/osPath";

const FILE = "本文/003.txt";
const LINE = "　姉ががそう言った。";
const BODY = `${LINE}\n　夜が明けた。\n`;

function aiFinding(target: string, suggestion: string, message = "誤字"): Finding {
  return {
    id: findingId(FILE, LINE, target, suggestion, "typo", "誤字脱字"),
    time: new Date().toISOString(),
    file: FILE,
    hintLine: 1,
    original: LINE,
    target,
    suggestion,
    before: "",
    after: "　夜が明けた。",
    message,
    category: "typo",
    label: "誤字脱字",
  };
}

function editorProposal(id: string, target: string, suggestion: string) {
  return {
    id,
    time: "2026-12-08T01:00:00.000Z",
    proposer: "編集者",
    file: FILE,
    line: 1,
    original: LINE,
    target,
    suggestion,
    reason: "呼び方",
    category: "誤字脱字",
  };
}

/** AI：がが→が */
const typoGaga = aiFinding("がが", "が");
/** AI：言った→告げた（AI→AI の組の2件目） */
const typoSaid = aiFinding("言った", "告げた", "語の選び");
/** AI：姉が→兄は（重なる組。提案「姉→兄」の直す語にかぶる） */
const typoOverlap = aiFinding("姉が", "兄は", "呼び方");

let workCount = 0;
function newWork(): WorkEntry {
  workCount += 1;
  current.folder = absPath("小説", `姉と兄${workCount}`);
  return {
    id: `sl${workCount}`,
    title: "姉と兄",
    folderPath: current.folder,
    registeredAt: "2026-12-08T00:00:00.000Z",
  };
}

const context = { subscriptions: [] as unknown[] };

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

async function settle(): Promise<void> {
  for (let round = 0; round < 20; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function rows(): Array<Record<string, unknown>> {
  const memos = posted.filter((message) => message.type === "memos");
  return ((memos[memos.length - 1]?.data ?? {}).rows ?? []) as Array<Record<string, unknown>>;
}

function findingRow(id: string): Record<string, unknown> | undefined {
  return rows().find((row) => row.findingId === id);
}

/** 作者モードの校正・メモパネルを、製品と同じ口（extension.ts の繋ぎ方）で開く */
async function openMemo(work: WorkEntry): Promise<ProposalPanel> {
  const panel = new ProposalPanel();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  panel.resolveWebviewView(fakeView() as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await openSceneMemoPanel(context as any, work, {
    applyFinding: (w, finding) => applyFindingFromMemo(w, panel, finding),
    undoFindingFix: (w, finding) => undoFindingFromMemo(w, panel, finding),
    loadEditorProposals: (w) => loadEditorProposalsForMemo(w),
    decideEditorProposal: (w, proposal, decision) => decideEditorProposal(w, proposal, decision),
  });
  await settle();
  return panel;
}

async function pressFix(id: string): Promise<void> {
  receive?.({ type: "fix", findingId: id });
  await settle();
}

async function pressAccept(proposalId: string): Promise<void> {
  receive?.({ type: "decideProposal", proposalId, decision: "accept" });
  await settle();
}

function warnings(): string[] {
  return vi
    .mocked(vscode.window.showWarningMessage)
    .mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  text = BODY;
  files.clear();
  posted.length = 0;
  receive = undefined;
  writes.count = 0;
  vi.mocked(vscode.window.showWarningMessage).mockClear();
});

async function seed(work: WorkEntry, findings: Finding[], proposals: ReturnType<typeof editorProposal>[]) {
  if (findings.length > 0) await new FindingStore(work).record(findings);
  if (proposals.length > 0) await new ProposalStore(work).propose(proposals);
}

describe("同じ行の2件を、片方ずつ採る（校正・メモパネルから）", () => {
  test("組1：AI の指摘 → AI の指摘", async () => {
    const work = newWork();
    await seed(work, [typoGaga, typoSaid], []);
    await openMemo(work);

    await pressFix(typoGaga.id);
    expect(text).toBe("　姉がそう言った。\n　夜が明けた。\n");
    // 並べ直しても、同じ行のもう1件は消えない
    expect(findingRow(typoSaid.id)).toBeDefined();

    await pressFix(typoSaid.id);
    expect(text).toBe("　姉がそう告げた。\n　夜が明けた。\n");
    expect(warnings()).toEqual([]);
  });

  test("組2：編集者の提案 → AI の指摘（モバイル版で見つかった形）", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [editorProposal("p1", "姉", "兄")]);
    await openMemo(work);

    await pressAccept("p1");
    expect(text).toBe("　兄ががそう言った。\n　夜が明けた。\n");
    expect(findingRow(typoGaga.id)).toBeDefined();

    await pressFix(typoGaga.id);
    expect(text).toBe("　兄がそう言った。\n　夜が明けた。\n");
    expect(warnings()).toEqual([]);
  });

  test("組3：AI の指摘 → 編集者の提案", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [editorProposal("p1", "姉", "兄")]);
    await openMemo(work);

    await pressFix(typoGaga.id);
    expect(text).toBe("　姉がそう言った。\n　夜が明けた。\n");

    await pressAccept("p1");
    expect(text).toBe("　兄がそう言った。\n　夜が明けた。\n");
    expect(warnings()).toEqual([]);
    // 台帳の採否は、届いた提案の番号のまま
    const decided = (await new ProposalStore(work).load()).find((view) => view.id === "p1");
    expect(decided?.status).toBe("accepted");
  });

  test("組4：編集者の提案 → 編集者の提案（同じ行に2件）", async () => {
    const work = newWork();
    await seed(work, [], [editorProposal("p1", "姉", "兄"), editorProposal("p2", "言った", "告げた")]);
    await openMemo(work);

    await pressAccept("p1");
    await pressAccept("p2");
    expect(text).toBe("　兄ががそう告げた。\n　夜が明けた。\n");
    expect(warnings()).toEqual([]);
  });
});

describe("提案パネルに同じ行の行が並んでいるとき", () => {
  test("編集者の提案を採っても、提案パネルの見張りは同じ行の AI の指摘を「直した」にしない", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [editorProposal("p1", "姉", "兄")]);
    const panel = await openMemo(work);
    // 提案パネルを開いたときの読み込みで、置き場の指摘が一覧に並ぶ
    const { primeSavedFindings } = await import("../../../src/features/primeFindings");
    await primeSavedFindings(work, panel);
    expect(panel.remainingIn(work, "誤字脱字")).toBe(1);

    await pressAccept("p1");
    // 見張りが本文の変化を知らせる（実機では保存の 500ms 後に届く）
    await panel.noteManuscriptEdited(work);

    expect(panel.remainingIn(work, "誤字脱字")).toBe(1);
    await pressFix(typoGaga.id);
    expect(text).toBe("　兄がそう言った。\n　夜が明けた。\n");
  });
});

describe("写して当てた指摘を戻す", () => {
  test("組2のあと［戻す］→ また並び、もう一度［直す］で当たる", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [editorProposal("p1", "姉", "兄")]);
    await openMemo(work);

    await pressAccept("p1");
    await pressFix(typoGaga.id);
    expect(text).toBe("　兄がそう言った。\n　夜が明けた。\n");

    receive?.({ type: "undoFix" });
    await settle();
    expect(text).toBe("　兄ががそう言った。\n　夜が明けた。\n");
    expect(findingRow(typoGaga.id)).toBeDefined();

    await pressFix(typoGaga.id);
    expect(text).toBe("　兄がそう言った。\n　夜が明けた。\n");
    expect(warnings()).toEqual([]);
  });

  test("組1の2件目を戻しても、また並び、もう一度［直す］で当たる", async () => {
    const work = newWork();
    await seed(work, [typoGaga, typoSaid], []);
    await openMemo(work);

    await pressFix(typoGaga.id);
    await pressFix(typoSaid.id);
    receive?.({ type: "undoFix" });
    await settle();
    expect(text).toBe("　姉がそう言った。\n　夜が明けた。\n");
    expect(findingRow(typoSaid.id)).toBeDefined();

    await pressFix(typoSaid.id);
    expect(text).toBe("　姉がそう告げた。\n　夜が明けた。\n");
    expect(warnings()).toEqual([]);
  });
});

describe("当てない側に倒す（原稿を壊さない）", () => {
  test("組7：重なる組（提案「姉→兄」のあとの AI「姉が→兄は」）は当てず、残して理由を出す", async () => {
    const work = newWork();
    await seed(work, [typoOverlap], [editorProposal("p1", "姉", "兄")]);
    await openMemo(work);

    await pressAccept("p1");
    expect(text).toBe("　兄ががそう言った。\n　夜が明けた。\n");
    // 黙って外さない
    expect(findingRow(typoOverlap.id)).toBeDefined();

    const before = text;
    await pressFix(typoOverlap.id);
    expect(text).toBe(before);
    expect(warnings().join("\n")).toContain("重なる");
  });

  test("提案を採ったあと、作者が手でその文を書き換えたら、同じ行の AI の指摘は今までどおり外れる", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [editorProposal("p1", "姉", "兄")]);
    await openMemo(work);

    await pressAccept("p1");
    // 作者が手で文を書き換えた（「がが」は残したまま、別の所を直した）
    text = "　兄ががそう叫んだ。\n　夜が明けた。\n";
    receive?.({ type: "ready" });
    // 並べ直し（見張りの知らせで読み直すのと同じ）
    const { refreshSceneMemoFindings } = await import("../../../src/features/sceneMemoPanel");
    await refreshSceneMemoFindings(work.id);
    await settle();

    expect(findingRow(typoGaga.id)).toBeUndefined();
  });
});

describe("付箋（メモの行を足す）のあと", () => {
  /*
    **ここは再現だけ**（リーダーの指示 C：行番号のずれは同じ行の写し直しとは別の仕組み）。
    台帳の提案は届いたときの行番号でしか照らさない（`locateProposal`）ので、上に付箋の行が
    入ると、同じ行に限らず下の提案が採れなくなる。直すかどうかはリーダーが決める。
    直したら `test.fails` を `test` に戻す
  */
  test.fails("組6：同じ行の上にメモの行が入ったあと、編集者の提案を採る（行番号のずれ。未対応）", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [editorProposal("p1", "姉", "兄")]);
    await openMemo(work);

    // 「ここにメモを追加」で、その行の上に付箋の行が入った
    text = `// TODO 呼び方を確かめる\n${BODY}`;
    const { refreshSceneMemoFindings } = await import("../../../src/features/sceneMemoPanel");
    await refreshSceneMemoFindings(work.id);
    await settle();

    await pressAccept("p1");
    expect(text).toBe("// TODO 呼び方を確かめる\n　兄ががそう言った。\n　夜が明けた。\n");
  });

  test("組6：同じ行の上にメモの行が入ったあと、AI の指摘を直す", async () => {
    const work = newWork();
    await seed(work, [typoGaga], []);
    await openMemo(work);

    text = `// TODO 呼び方を確かめる\n${BODY}`;
    const { refreshSceneMemoFindings } = await import("../../../src/features/sceneMemoPanel");
    await refreshSceneMemoFindings(work.id);
    await settle();

    await pressFix(typoGaga.id);
    expect(text).toBe("// TODO 呼び方を確かめる\n　姉がそう言った。\n　夜が明けた。\n");
  });
});
