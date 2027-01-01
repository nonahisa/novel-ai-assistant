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

// メモの印を読めないときの道を試すため、readMemoMarkers だけ差し替えられる形にする
vi.mock("../../../src/core/memoMarkerStore", async () => {
  const stub = await import("../support/memoMarkerStoreStub");
  return { ...stub, readMemoMarkers: vi.fn(stub.readMemoMarkers) };
});

vi.mock("vscode", () => {
  const noop = () => undefined;
  return {
    commands: { executeCommand: vi.fn(async () => undefined) },
    window: {
      showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
      // 手で書く提案の入力欄（置く→採るの往復の試しで答えを入れる）
      showInputBox: vi.fn(async () => undefined),
      setStatusBarMessage: vi.fn(() => ({ dispose: noop })),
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
          if (!bytes) throw Object.assign(new Error("FileNotFound"), { code: "FileNotFound" });
          return bytes;
        }),
        writeFile: vi.fn(async (uri: { fsPath: string }, bytes: Uint8Array) => {
          files.set(uri.fsPath, bytes);
        }),
        createDirectory: vi.fn(async () => undefined),
        stat: vi.fn(async (uri: { fsPath: string }) => {
          if (!files.has(uri.fsPath)) throw Object.assign(new Error("FileNotFound"), { code: "FileNotFound" });
          return { type: 1, size: files.get(uri.fsPath)?.length ?? 0 };
        }),
      },
    },
    Uri: { file: (p: string) => ({ fsPath: p }) },
    EventEmitter: class {
      event = () => ({ dispose: noop });
      fire = noop;
    },
    FileSystemError: class extends Error {},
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

/** `failNext` を立てると、次の書き込みを1回だけ断る（外で書き換えられた、と同じ返り） */
const writes = vi.hoisted(() => ({ count: 0, failNext: false }));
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
    if (writes.failNext) {
      writes.failNext = false;
      return { ok: false, reason: "changed" };
    }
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

const actor = vi.hoisted(() => ({ editor: false }));
vi.mock("../../../src/core/actorContext", () => ({
  // 手で書く提案を置く間だけ編集者モードにする（置く→採るの往復の試し）
  isEditorMode: () => actor.editor,
  manualActor: () => (actor.editor ? "editor" : "author"),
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
import { DEFAULT_MEMO_MARKERS, memoMarkersOf, type MemoMarkers } from "../../../src/core/memoMarkers";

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
  writes.failNext = false;
  actor.editor = false;
  vi.mocked(vscode.window.showWarningMessage).mockClear();
});

async function seed(
  work: WorkEntry,
  findings: Finding[],
  proposals: Array<ReturnType<typeof editorProposal> & { lineText?: string; bodyLine?: number; bodyLineAt?: number }>
) {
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
    **届いたときの行の文（`lineText`）を持たない古い提案は、今までどおり断る**
    （作者の答え 2026-12-09。1.15.8）。台帳の行番号でしか照らせないので、上に付箋の行が
    入ると採れない。行の文を持つ提案は下の「行の文で探す」で採れる
  */
  test("組6：同じ行の上にメモの行が入ったあと、行の文を持たない古い提案は採らずに理由を出す", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [editorProposal("p1", "姉", "兄")]);
    await openMemo(work);

    // 「ここにメモを追加」で、その行の上に付箋の行が入った
    const withMemo = `// TODO 呼び方を確かめる\n${BODY}`;
    text = withMemo;
    const { refreshSceneMemoFindings } = await import("../../../src/features/sceneMemoPanel");
    await refreshSceneMemoFindings(work.id);
    await settle();

    await pressAccept("p1");
    expect(text).toBe(withMemo);
    expect(warnings().join("\n")).toContain(
      "提案が届いてから本文が変わっているため、この提案の位置を特定できませんでした。"
    );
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

/**
 * 届いたときの行の文（`lineText`）と、提案の行より上のメモでない行の数（`bodyLine`）を持つ提案
 * （1.15.8〜）。`bodyLine` を渡さなければ「届いたとき上にメモの行が無かった」として `line - 1`
 */
function withLineText<T extends { line: number }>(
  proposal: T,
  lineText: string = LINE,
  bodyLine: number = proposal.line - 1
): T & { lineText: string; bodyLine: number } {
  return { ...proposal, lineText, bodyLine };
}

/** 本文を置き換えて校正・メモパネルを並べ直す（見張りの知らせで読み直すのと同じ） */
async function replaceText(work: WorkEntry, next: string): Promise<void> {
  text = next;
  const { refreshSceneMemoFindings } = await import("../../../src/features/sceneMemoPanel");
  await refreshSceneMemoFindings(work.id);
  await settle();
}

const NOT_LOCATED = "提案が届いてから本文が変わっているため、この提案の位置を特定できませんでした。";
/** 採るときにメモの印（作品の設定）が読めずに断ったときの文（作者の決定 2026-12-10。本文が変わったとは言わない） */
const CONFIG_UNREADABLE =
  "作品の設定ファイル（.aiwriter/config.json）が読み込めないため、この提案を採れませんでした。設定ファイルを直してから、もう一度［採る］を押してください。";

describe("行の文で探す（届いたときの行の文を持つ提案。作者の答え 2026-12-09）", () => {
  test("上にメモの行を足して1行ずれても、編集者の提案を採れる", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [withLineText(editorProposal("p1", "姉", "兄"))]);
    await openMemo(work);
    await replaceText(work, `// TODO 呼び方を確かめる\n${BODY}`);

    await pressAccept("p1");
    expect(text).toBe("// TODO 呼び方を確かめる\n　兄ががそう言った。\n　夜が明けた。\n");
    expect(warnings()).toEqual([]);
    const decided = (await new ProposalStore(work).load()).find((view) => view.id === "p1");
    expect(decided?.status).toBe("accepted");
  });

  test("ずれた先で提案を採ったあと、同じ行の AI の指摘も直せる", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [withLineText(editorProposal("p1", "姉", "兄"))]);
    await openMemo(work);
    await replaceText(work, `// TODO 呼び方を確かめる\n${BODY}`);

    await pressAccept("p1");
    await pressFix(typoGaga.id);
    expect(text).toBe("// TODO 呼び方を確かめる\n　兄がそう言った。\n　夜が明けた。\n");
  });

  test("原文が1字の提案で、ずれて提案の行に来た別の行に同じ字があっても、その行は書き換えず本当の行に当てる", async () => {
    const work = newWork();
    // 届いたとき：1行目「姉が来た」、2行目「あれは姉だ」の「姉」への提案
    const proposal = withLineText(
      { ...editorProposal("p1", "姉", "妹"), line: 2, original: "姉" },
      "　あれは姉だ。"
    );
    await seed(work, [], [proposal]);
    await openMemo(work);
    await replaceText(work, "// メモ\n　姉が来た。\n　あれは姉だ。\n");

    await pressAccept("p1");
    expect(text).toBe("// メモ\n　姉が来た。\n　あれは妹だ。\n");
    expect(warnings()).toEqual([]);
  });

  test("ずれたうえで同じ文の行が話に2つあれば、どちらへも当てずに断る（7回目のレビュー）", async () => {
    const work = newWork();
    const proposal = withLineText(
      { ...editorProposal("p1", "姉", "妹"), line: 2, original: "姉" },
      "　あれは姉だ。"
    );
    await seed(work, [], [proposal]);
    await openMemo(work);
    await replaceText(work, "// メモ\n　姉が来た。\n　あれは姉だ。\n　あれは姉だ。\n");

    await pressAccept("p1");
    expect(text).toBe("// メモ\n　姉が来た。\n　あれは姉だ。\n　あれは姉だ。\n");
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("同じ文の行が2つあっても、上のメモでない行の数が合う行が無ければ、どちらへも当てず、ずれて来た行も書き換えない", async () => {
    const work = newWork();
    const proposal = withLineText(
      { ...editorProposal("p1", "姉", "妹"), line: 2, original: "姉" },
      "　あれは姉だ。"
    );
    await seed(work, [], [proposal]);
    await openMemo(work);
    const twice = "// メモ\n　朝。\n　姉が来た。\n　あれは姉だ。\n　あれは姉だ。\n";
    await replaceText(work, twice);

    await pressAccept("p1");
    expect(text).toBe(twice);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("届く前からあるメモの行の下で、提案の行を消したとき、写しの行へ当てない（穴1）", async () => {
    const work = newWork();
    const said = "　「そうね」と姉は言った。";
    // 届いたとき：// a／// b／（3行目・提案）／　夜。／（写し）。上のメモでない行は0
    const proposal = withLineText({ ...editorProposal("p1", "姉", "兄"), line: 3, original: "姉" }, said, 0);
    await seed(work, [], [proposal]);
    await openMemo(work);
    const deleted = `// a\n// b\n　夜。\n${said}\n`;
    await replaceText(work, deleted);

    await pressAccept("p1");
    expect(text).toBe(deleted);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("届く前からあるメモの行の下で、提案の行を書き直したとき、写しの行へ当てない（穴1）", async () => {
    const work = newWork();
    const said = "　「そうね」と姉は言った。";
    const proposal = withLineText({ ...editorProposal("p1", "姉", "兄"), line: 3, original: "姉" }, said, 0);
    await seed(work, [], [proposal]);
    await openMemo(work);
    const rewritten = `// a\n// b\n　黙っていた。\n　夜。\n${said}\n`;
    await replaceText(work, rewritten);

    await pressAccept("p1");
    expect(text).toBe(rewritten);
  });

  test("メモを足したあと同じ行の AI の指摘を直してから採っても、ずれて来た上の行へ当てない（穴2）", async () => {
    const work = newWork();
    const said = "　姉ががそう言った。";
    // 届いたとき：1行目「姉が来た」、2行目が提案の行（姉→兄）
    const proposal = withLineText({ ...editorProposal("p1", "姉", "兄"), line: 2, original: "姉" }, said);
    const gaga = findingAt(said, 2, "がが", "が");
    text = `　姉が来た。\n${said}\n`;
    await seed(work, [gaga], [proposal]);
    await openMemo(work);
    await replaceText(work, `// TODO\n　姉が来た。\n${said}\n`);

    await pressFix(gaga.id);
    const fixed = "// TODO\n　姉が来た。\n　姉がそう言った。\n";
    expect(text).toBe(fixed);
    await pressAccept("p1");
    expect(text).toBe(fixed);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("台帳の行の文の行末に CR があっても、ずれた先の行に当てる（穴3）", async () => {
    const work = newWork();
    await seed(work, [], [withLineText(editorProposal("p1", "姉", "兄"), `${LINE}\r`)]);
    await openMemo(work);
    await replaceText(work, `// TODO\n${BODY}`);

    await pressAccept("p1");
    expect(text).toBe("// TODO\n　兄ががそう言った。\n　夜が明けた。\n");
  });

  test("上のメモでない行の数を持たない提案（行の文だけ）は移さず、ずれて来た行が似ていなければ断る", async () => {
    const work = newWork();
    await seed(work, [], [{ ...editorProposal("p1", "姉", "兄"), original: "姉", lineText: LINE }]);
    await openMemo(work);
    const body = `// TODO\n${BODY}`;
    await replaceText(work, body);

    await pressAccept("p1");
    expect(text).toBe(body);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("メモの印が読めないとき、提案の行が行の文に似ていなければ断る", async () => {
    const work = newWork();
    await seed(work, [], [withLineText({ ...editorProposal("p1", "姉", "妹"), line: 2, original: "姉" }, "　あれは姉だ。")]);
    await openMemo(work);
    const body = "// メモ\n　姉が来た。\n　あれは姉だ。\n";
    await replaceText(work, body);

    const { readMemoMarkers } = await import("../../../src/core/memoMarkerStore");
    vi.mocked(readMemoMarkers).mockImplementation(async () => {
      throw new Error("作品の設定が壊れている");
    });
    try {
      await pressAccept("p1");
    } finally {
      vi.mocked(readMemoMarkers).mockImplementation(async () => DEFAULT_MEMO_MARKERS);
    }
    expect(text).toBe(body);
    expect(warnings().join("\n")).toContain(CONFIG_UNREADABLE);
  });

  /*
    置くとき同じ文の写しがある話（2026-12-09 2回目のレビュー）。置く側は core の `arrivalLineOf` を
    通すので、その結果を台帳へ載せて採る（置く側の2か所と同じ値になる）
  */
  async function placedAt(arrival: string, line: number, markers: MemoMarkers = DEFAULT_MEMO_MARKERS) {
    const { arrivalLineOf } = await import("../../../src/core/proposalLineShift");
    return { ...editorProposal("p1", "姉", "兄"), line, original: "姉", ...arrivalLineOf(arrival, line, markers) };
  }

  test("D1：置いたとき同じ文の写しがある提案でも、頭にメモを足したあと、ずれて来た上の行へ当てない", async () => {
    const work = newWork();
    const said = "　あれは姉だ。";
    const placed = {
      ...(await placedAt(`　姉が来た。\n${said}\n　夜。\n${said}\n`, 2)),
      suggestion: "兄",
    };
    await seed(work, [], [placed]);
    await openMemo(work);
    const now = `// m\n　姉が来た。\n${said}\n　夜。\n${said}\n`;
    await replaceText(work, now);

    await pressAccept("p1");
    expect(text).toBe(now);
  });

  test("穴A：置いたとき同じ文の写しがあり、前の本文の行と提案の行を消して頭にメモを足しても、写しへ当てない", async () => {
    const work = newWork();
    const placed = await placedAt(`　朝。\n　兄が来た。\n${LINE}\n　夜。\n${LINE}\n`, 3);
    expect(placed.lineText).toBe(LINE);
    expect(placed).not.toHaveProperty("bodyLine");
    await seed(work, [], [placed]);
    await openMemo(work);
    const now = `// m\n　兄が来た。\n　夜。\n${LINE}\n`;
    await replaceText(work, now);

    await pressAccept("p1");
    expect(text).toBe(now);
  });

  test("穴B：囲みのメモを使う作品で、置いたとき同じ文の写しがあり、囲みを閉じてメモを足し提案の行を消しても、写しへ当てない", async () => {
    const withComment = memoMarkersOf(["slash", "comment"]);
    const work = newWork();
    const placed = await placedAt(`<!-- 開いたまま\n${LINE}\n　ア。\n${LINE}\n`, 2, withComment);
    expect(placed.lineText).toBe(LINE);
    expect(placed).not.toHaveProperty("bodyLine");
    await seed(work, [], [placed]);
    const { readMemoMarkers } = await import("../../../src/core/memoMarkerStore");
    vi.mocked(readMemoMarkers).mockImplementation(async () => withComment);
    try {
      await openMemo(work);
      const now = `<!-- 開いたまま -->\n// m\n　ア。\n${LINE}\n`;
      await replaceText(work, now);
      await pressAccept("p1");
      expect(text).toBe(now);
    } finally {
      vi.mocked(readMemoMarkers).mockImplementation(async () => DEFAULT_MEMO_MARKERS);
    }
  });

  /*
    4回目のレビュー（2026-12-10）。提案の行に来た行が行の文に「似ている」・行の文と同じ（写し）だと、
    台帳の行のまま照らして別の行を書き換えていた。どれも、置いたときの「上のメモでない行の数」と
    いまの提案の行の数が合わないので、移せなければ断る
  */
  test("N1(a)：置いたとき同じ文の写しがある話で頭にメモを足すと、ずれて来た似た行（姉は笑った）を書き換えない", async () => {
    const work = newWork();
    const arrival = "　姉は笑った。\n　姉は泣いた。\n　夜。\n　姉は泣いた。\n";
    await seed(work, [], [await placedAt(arrival, 2)]);
    await openMemo(work);
    const now = `// m\n${arrival}`;
    await replaceText(work, now);

    await pressAccept("p1");
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("N1(b)：頭にメモを足し、ずれた本当の行で同じ行の AI の指摘を先に直してから採っても、上の似た行を書き換えない", async () => {
    const work = newWork();
    const real = "　姉はひどく泣いた。";
    const arrival = `　姉はひどく笑った。\n${real}\n`;
    const placed = await placedAt(arrival, 2);
    const hidoku = findingAt(real, 2, "ひどく", "とても");
    text = arrival;
    await seed(work, [hidoku], [placed]);
    await openMemo(work);
    await replaceText(work, `// m\n${arrival}`);

    await pressFix(hidoku.id);
    const fixed = "// m\n　姉はひどく笑った。\n　姉はとても泣いた。\n";
    expect(text).toBe(fixed);
    await pressAccept("p1");
    expect(text).toBe(fixed);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("N1(c)：頭にメモを足し、本当の行を手で直してから採っても、上の似た行を書き換えない", async () => {
    const work = newWork();
    const arrival = "　姉は笑った。\n　姉は泣いた。\n";
    await seed(work, [], [await placedAt(arrival, 2)]);
    await openMemo(work);
    const now = "// m\n　姉は笑った。\n　姉はわっと泣いた。\n";
    await replaceText(work, now);

    await pressAccept("p1");
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("N2：下の写しに置いた提案は、頭にメモを足したあと、提案の行に来た上の写しを書き換えない", async () => {
    const work = newWork();
    const arrival = "　夜。\n　姉は泣いた。\n　姉は泣いた。\n";
    await seed(work, [], [await placedAt(arrival, 3)]);
    await openMemo(work);
    const now = `// m\n${arrival}`;
    await replaceText(work, now);

    await pressAccept("p1");
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("N2：上の写しに置いた提案は、上のメモを消したあと、提案の行に来た下の写しを書き換えない", async () => {
    const work = newWork();
    const arrival = "// 済\n　姉は泣いた。\n　姉は泣いた。\n";
    await seed(work, [], [await placedAt(arrival, 2)]);
    await openMemo(work);
    const now = "　姉は泣いた。\n　姉は泣いた。\n";
    await replaceText(work, now);

    await pressAccept("p1");
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  /*
    5回目のレビュー（2026-12-10）。提案の行に来た行が行の文に「似ている」と、上のメモでない行の数が
    合っていても別の行だった（行を書き足す・消す・入れ替える）。作者の決定（2026-12-10）で、
    行の文が一字違わず同じ行か、移す先が決まる行でしか採らない。ほかは断る（作者の手直しした行への
    提案も、製品が先に同じ行を直したあとの提案も断る。控えで説明できれば採る道は、行の足し消しで
    別の行を書き換えたので外した——6回目のレビュー）
  */
  test("組3（行の文つき）：AI の指摘を先に［直す］と、同じ行の提案は断る（本文は［直す］のまま）", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [withLineText(editorProposal("p1", "姉", "兄"))]);
    await openMemo(work);
    await pressFix(typoGaga.id);
    await pressAccept("p1");
    expect(text).toBe("　姉がそう言った。\n　夜が明けた。\n");
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("組4（行の文つき）：同じ行の提案2件を順に［採る］と、2件目は断る（本文は1件目のまま）", async () => {
    const work = newWork();
    await seed(work, [], [withLineText(editorProposal("p1", "姉", "兄")), withLineText(editorProposal("p2", "言った", "告げた"))]);
    await openMemo(work);
    await pressAccept("p1");
    await pressAccept("p2");
    expect(text).toBe("　兄ががそう言った。\n　夜が明けた。\n");
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("組3で直したあと作者が同じ行を手で直しても、提案は断る", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [withLineText(editorProposal("p1", "姉", "兄"))]);
    await openMemo(work);
    await pressFix(typoGaga.id);
    const edited = "　姉がそう呟いた。\n　夜が明けた。\n";
    await replaceText(work, edited);
    await pressAccept("p1");
    expect(text).toBe(edited);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  /*
    6回目のレビュー（2026-12-10）。製品が先に同じ行を直した控えで採る道が、行の足し消しで同じ行番号に
    来た別の行を書き換えていた（控えは「何行目を直したか」しか覚えない）。作者の答えで道ごと外した
  */
  async function placedSmile(arrival: string, line: number, time?: string) {
    const placed = await placedAt(arrival, line);
    return { ...placed, target: "笑った", suggestion: "泣いた", original: "笑った", ...(time ? { time } : {}) };
  }

  test("R1：［直す］のあと上の本文の行を消しても、提案の行に来た下の同じ文の行を書き換えない", async () => {
    const work = newWork();
    const arrival = "　朝。\n　昼。\n　姉は笑った。\n　兄は笑った。\n";
    text = arrival;
    const fix = findingAt("　姉は笑った。", 3, "姉", "兄");
    await seed(work, [fix], [await placedSmile(arrival, 3)]);
    await openMemo(work);
    await pressFix(fix.id);
    const now = "　昼。\n　兄は笑った。\n　兄は笑った。\n";
    await replaceText(work, now);
    await pressAccept("p1");
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("R2：届く前に直した行の上に足した行へ提案が届き、その行を消しても、直した行を書き換えない", async () => {
    const work = newWork();
    text = "　朝。\n　昼。\n　姉は笑った。\n　夜。\n";
    const fix = findingAt("　姉は笑った。", 3, "姉", "兄");
    await seed(work, [fix], []);
    await openMemo(work);
    await pressFix(fix.id);
    const arrival = "　朝。\n　昼。\n　姉は笑った。\n　兄は笑った。\n　夜。\n";
    await replaceText(work, arrival);
    await seed(work, [], [await placedSmile(arrival, 3, new Date().toISOString())]);
    await replaceText(work, arrival);
    const now = "　朝。\n　昼。\n　兄は笑った。\n　夜。\n";
    await replaceText(work, now);
    await pressAccept("p1");
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("R9：メモでずらして写しの上の行を直し、提案の行を消してメモを本文の行に替えても、直した行を書き換えない", async () => {
    const work = newWork();
    const arrival = "　朝。\n　姉は笑った。\n　姉は笑った。\n　夜。\n";
    text = arrival;
    const fix = findingAt("　姉は笑った。", 3, "姉", "兄");
    await seed(work, [fix], [await placedSmile(arrival, 3)]);
    await openMemo(work);
    await replaceText(work, `// m\n${arrival}`);
    await pressFix(fix.id);
    const now = "　足した。\n　朝。\n　兄は笑った。\n　夜。\n";
    await replaceText(work, now);
    await pressAccept("p1");
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  /*
    7回目のレビュー（2026-12-10）。届いたあとに作者が同じ文の行を書き足すと、上のメモでない行の数の
    合う行が写しのほうになり、本当の行があるのに写しへ移っていた
  */
  test("W1：届いたあと、すぐ下に同じ文を足して上の本文の行をメモにしても、写しへ当てない", async () => {
    const now = "// 　姉は笑った。\n　姉は泣いた。\n　姉は泣いた。\n";
    expect(await placeThenAccept("　姉は笑った。\n　姉は泣いた。\n", 2, now)).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("W2：届いたあと、上のメモの前に同じ文を足しても、写しへ当てない", async () => {
    const now = "　姉は笑った。\n// m\n　姉は笑った。\n";
    expect(await placeThenAccept("// m\n　姉は笑った。\n", 2, now)).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("P1：2行目への提案のあと、間に似た行を書き足すと、提案の行に来た似た行（姉は怒った）を書き換えない", async () => {
    const now = "　姉は笑った。\n　姉は怒った。\n　姉は泣いた。\n";
    expect(await placeThenAccept("　姉は笑った。\n　姉は泣いた。\n", 2, now)).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("P2：提案の行を消して、下の似た行（姉は泣いていた）が上がっても書き換えない", async () => {
    const now = "　姉は笑った。\n　姉は泣いていた。\n";
    expect(await placeThenAccept("　姉は笑った。\n　姉は泣いた。\n　姉は泣いていた。\n", 2, now)).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("P9：2行を入れ替えても、提案の行に来た似た行（姉は笑った）を書き換えない", async () => {
    const now = "　姉は泣いた。\n　姉は笑った。\n";
    expect(await placeThenAccept("　姉は笑った。\n　姉は泣いた。\n", 2, now)).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("P5b：置くときにメモの印が読めなかった提案（数を持たない）は、頭にメモを足すと、ずれて来た似た行を書き換えない", async () => {
    const arrival = "　姉は笑った。\n　姉は泣いた。\n";
    const { arrivalLineOf } = await import("../../../src/core/proposalLineShift");
    const work = newWork();
    text = arrival;
    await seed(work, [], [{ ...editorProposal("p1", "姉", "兄"), line: 2, original: "姉", ...arrivalLineOf(arrival, 2, undefined) }]);
    await openMemo(work);
    const now = `// m\n${arrival}`;
    await replaceText(work, now);
    await pressAccept("p1");
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("P3：採るときにメモの印が読めず、下の写しに置いた提案のあと頭にメモを足しても、上の写しを書き換えない", async () => {
    const arrival = "　夜。\n　姉は泣いた。\n　姉は泣いた。\n";
    const work = newWork();
    text = arrival;
    await seed(work, [], [await placedAt(arrival, 3)]);
    await openMemo(work);
    const now = `// m\n${arrival}`;
    await replaceText(work, now);
    const { readMemoMarkers } = await import("../../../src/core/memoMarkerStore");
    vi.mocked(readMemoMarkers).mockImplementation(async () => {
      throw new Error("作品の設定が壊れている");
    });
    try {
      await pressAccept("p1");
    } finally {
      vi.mocked(readMemoMarkers).mockImplementation(async () => DEFAULT_MEMO_MARKERS);
    }
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(CONFIG_UNREADABLE);
  });

  /** 置いて（`arrivalLineOf`）、本文を `now` にしてから採り、採ったあとの本文を返す */
  async function placeThenAccept(arrival: string, line: number, now: string): Promise<string> {
    const work = newWork();
    text = arrival;
    await seed(work, [], [await placedAt(arrival, line)]);
    await openMemo(work);
    await replaceText(work, now);
    await pressAccept("p1");
    return text;
  }

  test("4回目・5回目の直しのあとも、作者のふつうの操作では採れる（O1〜O4・O6）", async () => {
    const arrival = "　姉は笑った。\n　姉は泣いた。\n　夜。\n";
    // O1：提案の行のすぐ上にメモ
    expect(await placeThenAccept(arrival, 2, "　姉は笑った。\n// m\n　姉は泣いた。\n　夜。\n")).toBe(
      "　姉は笑った。\n// m\n　兄は泣いた。\n　夜。\n"
    );
    // O2：話の頭にメモ
    expect(await placeThenAccept(arrival, 2, `// m\n${arrival}`)).toBe("// m\n　姉は笑った。\n　兄は泣いた。\n　夜。\n");
    // O3：離れた上にメモ
    const longer = "　朝。\n　昼。\n　姉は笑った。\n　姉は泣いた。\n";
    expect(await placeThenAccept(longer, 4, "　朝。\n// m\n　昼。\n　姉は笑った。\n　姉は泣いた。\n")).toBe(
      "　朝。\n// m\n　昼。\n　姉は笑った。\n　兄は泣いた。\n"
    );
    // O4：上のメモを済みにして消す
    expect(await placeThenAccept(`// TODO\n${arrival}`, 3, arrival)).toBe("　姉は笑った。\n　兄は泣いた。\n　夜。\n");
    // O6：何も触らない
    expect(await placeThenAccept(arrival, 2, arrival)).toBe("　姉は笑った。\n　兄は泣いた。\n　夜。\n");
    expect(warnings()).toEqual([]);
  });

  test("その場で手直しした行への提案は断る（作者の決定 2026-12-10「厳しくする」。作者が提案を見て自分で直す）", async () => {
    const arrival = "　姉は笑った。\n　姉は泣いた。\n　夜。\n";
    const edited = "　姉は笑った。\n　姉はわっと泣いた。\n　夜。\n";
    expect(await placeThenAccept(arrival, 2, edited)).toBe(edited);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("置くときにメモの印が読めなかった提案（上の行の数が無い）は、何も触らなければ今までどおり採れる", async () => {
    const arrival = "　夜。\n　姉は泣いた。\n";
    const { arrivalLineOf } = await import("../../../src/core/proposalLineShift");
    const unread = arrivalLineOf(arrival, 2, undefined);
    expect(unread).toEqual({ lineText: "　姉は泣いた。" });
    const work = newWork();
    text = arrival;
    await seed(work, [], [{ ...editorProposal("p1", "姉", "兄"), line: 2, original: "姉", ...unread }]);
    await openMemo(work);
    await pressAccept("p1");
    expect(text).toBe("　夜。\n　兄は泣いた。\n");
  });

  // 作者の決定（2026-12-10「設定が読めないときは断る」）：数を持つ提案は、印が読めないと数を確かめられないので、
  // 何も触っていなくても断る（P3 の同じ文の写しと見分けられないため）
  test("採るときにメモの印が読めなければ、置いたときの数を持つ提案は、何も触っていなくても断る", async () => {
    const arrival = "　夜。\n　姉は泣いた。\n　姉は泣いた。\n";
    const work = newWork();
    text = arrival;
    await seed(work, [], [await placedAt(arrival, 3)]);
    await openMemo(work);
    const { readMemoMarkers } = await import("../../../src/core/memoMarkerStore");
    vi.mocked(readMemoMarkers).mockImplementation(async () => {
      throw new Error("作品の設定が壊れている");
    });
    try {
      await pressAccept("p1");
    } finally {
      vi.mocked(readMemoMarkers).mockImplementation(async () => DEFAULT_MEMO_MARKERS);
    }
    expect(text).toBe(arrival);
    expect(warnings().join("\n")).toContain(CONFIG_UNREADABLE);
  });

  test("置く→台帳に書く→読む→採るの往復：手で書く提案の口から置き、頭にメモを足しても本当の行で採る", async () => {
    const arrival = "　姉は笑った。\n　姉は泣いた。\n　夜。\n";
    const work = newWork();
    text = arrival;
    const filePath = absPath("小説", `姉と兄${workCount}`, "本文", "003.txt");
    const lines = arrival.split("\n");
    const document = {
      uri: vscode.Uri.file(filePath),
      lineCount: lines.length,
      lineAt: (at: number) => ({ text: lines[at] ?? "" }),
    } as unknown as vscode.TextDocument;
    // 2行目の「姉」を選んで「兄」にする提案
    const answers = ["兄", "呼び方"];
    vi.mocked(vscode.window.showInputBox).mockImplementation(async () => answers.shift());
    const selection = { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } } as unknown as vscode.Range;
    const { proposeByHand } = await import("../../../src/features/handProposal");
    actor.editor = true;
    try {
      expect(await proposeByHand(work, document, selection, "edit")).toBe(true);
    } finally {
      actor.editor = false;
      vi.mocked(vscode.window.showInputBox).mockImplementation(async () => undefined);
    }

    // 台帳の行に移す用・確かめ用の数が書かれ、読むとそのまま戻る
    const ledger = [...files.entries()].find(([key]) => key.replace(/\\/g, "/").endsWith("proposals/proposals.jsonl"));
    const raw = JSON.parse(new TextDecoder().decode(ledger?.[1]).trim());
    expect(raw).toMatchObject({ line: 2, lineText: "　姉は泣いた。", bodyLine: 1, bodyLineAt: 1 });
    const [view] = await new ProposalStore(work).load();
    expect(view).toMatchObject({ lineText: "　姉は泣いた。", bodyLine: 1, bodyLineAt: 1 });

    await openMemo(work);
    await replaceText(work, `// m\n${arrival}`);
    await pressAccept(view.id);
    expect(text).toBe("// m\n　姉は笑った。\n　兄は泣いた。\n　夜。\n");
    expect(warnings()).toEqual([]);
  });

  test("往復：手で書く提案の口から置き、頭にメモを足すと、ずれて来た似た行（姉は笑った）は書き換えず断る", async () => {
    const arrival = "　姉は笑った。\n　姉は泣いた。\n　夜。\n　姉は泣いた。\n";
    const work = newWork();
    text = arrival;
    const filePath = absPath("小説", `姉と兄${workCount}`, "本文", "003.txt");
    const lines = arrival.split("\n");
    const document = {
      uri: vscode.Uri.file(filePath),
      lineCount: lines.length,
      lineAt: (at: number) => ({ text: lines[at] ?? "" }),
    } as unknown as vscode.TextDocument;
    const answers = ["兄", "呼び方"];
    vi.mocked(vscode.window.showInputBox).mockImplementation(async () => answers.shift());
    const selection = { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } } as unknown as vscode.Range;
    const { proposeByHand } = await import("../../../src/features/handProposal");
    actor.editor = true;
    try {
      expect(await proposeByHand(work, document, selection, "edit")).toBe(true);
    } finally {
      actor.editor = false;
      vi.mocked(vscode.window.showInputBox).mockImplementation(async () => undefined);
    }
    const [view] = await new ProposalStore(work).load();
    // 同じ文が2つなので移す用の数は無く、確かめ用の数だけが台帳から戻る
    expect(view).toMatchObject({ lineText: "　姉は泣いた。", bodyLineAt: 1 });
    expect(view).not.toHaveProperty("bodyLine");

    await openMemo(work);
    const now = `// m\n${arrival}`;
    await replaceText(work, now);
    await pressAccept(view.id);
    expect(text).toBe(now);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  // 作者の決定（2026-12-10）：数を持たない提案でも、印が読めないときは行の文と一字違わず同じときだけ採る。
  // 前は似ていれば（手直し）提案の行で当てていた
  test("メモの印が読めないとき、数を持たない提案の行が行の文に似ているだけ（手直し）なら断る", async () => {
    const work = newWork();
    await seed(work, [], [{ ...editorProposal("p1", "姉", "兄"), original: "姉", lineText: LINE }]);
    await openMemo(work);
    const edited = "　姉はそう言った。\n　夜が明けた。\n";
    await replaceText(work, edited);

    const { readMemoMarkers } = await import("../../../src/core/memoMarkerStore");
    vi.mocked(readMemoMarkers).mockImplementation(async () => {
      throw new Error("作品の設定が壊れている");
    });
    try {
      await pressAccept("p1");
    } finally {
      vi.mocked(readMemoMarkers).mockImplementation(async () => DEFAULT_MEMO_MARKERS);
    }
    expect(text).toBe(edited);
    expect(warnings().join("\n")).toContain(CONFIG_UNREADABLE);
  });

  // 作者の決定（2026-12-10「厳しくする」）：手で直した行へは当てない（前は提案の行で当てていた）
  test("提案の行を手で直し（原文の字は残る）、同じ文の写しが別の行にあるとき、写しへも提案の行へも当てずに断る", async () => {
    const work = newWork();
    await seed(work, [], [withLineText({ ...editorProposal("p1", "姉", "兄"), original: "姉" })]);
    await openMemo(work);
    const edited = `　姉はそう言った。\n　夜が明けた。\n${LINE}\n`;
    await replaceText(work, edited);

    await pressAccept("p1");
    expect(text).toBe(edited);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("ずれたあと、同じ行に当てた控えがあれば（同じ文の写しが残っていても）写しへ当てない", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [withLineText({ ...editorProposal("p2", "姉", "妹"), original: "姉" })]);
    await openMemo(work);
    await replaceText(work, `// TODO\n${LINE}\n　夜が明けた。\n${LINE}\n`);
    // 本当の行の「がが」を直した（控えに「書き換える前＝届いたときの行の文」が残る）。もう1行は元の文のまま
    await pressFix(typoGaga.id);
    const fixed = text;
    expect(fixed.split("\n").filter((line) => line === LINE)).toHaveLength(1);

    await pressAccept("p2");
    // 写し（元の文のまま残る行）へは当てない
    expect(text).toBe(fixed);
  });

  test("上に本文の行を足して（メモの行でない）ずれたとき、原文が1字でも、提案の行に来た別の行は書き換えずに断る", async () => {
    const work = newWork();
    const proposal = withLineText(
      { ...editorProposal("p1", "姉", "妹"), line: 2, original: "姉" },
      "　あれは姉だ。"
    );
    await seed(work, [], [proposal]);
    await openMemo(work);
    const body = "　朝。\n　姉が来た。\n　あれは姉だ。\n";
    await replaceText(work, body);

    await pressAccept("p1");
    expect(text).toBe(body);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("提案の行に来たメモの行が、届いたときの行の文を引いていても、メモの行へは書かず本当の行に当てる", async () => {
    const work = newWork();
    await seed(work, [], [withLineText(editorProposal("p1", "姉", "兄"))]);
    await openMemo(work);
    await replaceText(work, `// 「${LINE}」の呼び方\n${BODY}`);

    await pressAccept("p1");
    expect(text).toBe(`// 「${LINE}」の呼び方\n　兄ががそう言った。\n　夜が明けた。\n`);
  });

  test("行の文を持っていても、時刻の無い提案はずれを探さない", async () => {
    const work = newWork();
    await seed(work, [], [withLineText({ ...editorProposal("p1", "姉", "兄"), time: "" })]);
    await openMemo(work);
    const body = `// TODO\n${BODY}`;
    await replaceText(work, body);

    await pressAccept("p1");
    expect(text).toBe(body);
  });
});

describe("行のずれ：写しの方へ当てない（行の文を持つ提案。2026-12-09 のレビューで見つかった形）", () => {
  /** 本文を置き、並べ直してから、必要なら AI の指摘を直し、提案を採る。直したあとの本文を返す */
  async function acceptAfter(
    body: string,
    proposals: Array<ReturnType<typeof editorProposal> & { lineText?: string }>,
    accept: string[],
    findings: Finding[] = [],
    fixFirst?: string
  ): Promise<string> {
    const work = newWork();
    await seed(work, findings, proposals);
    await openMemo(work);
    await replaceText(work, body);
    if (fixFirst) await pressFix(fixFirst);
    const before = text;
    for (const id of accept) await pressAccept(id);
    return before;
  }

  const shortGaga = (id: string, target: string, suggestion: string, line = 1) =>
    withLineText({ ...editorProposal(id, target, suggestion), original: "姉がが", line });

  test("穴1：ずれた行で先に AI の指摘を直すと、別の行の同じ句へ提案を当てない", async () => {
    const before = await acceptAfter(
      "// TODO\n　姉ががそう言った。\n　夜が明けた。\n　姉ががいた。\n",
      [shortGaga("p1", "姉", "兄")],
      ["p1"],
      [typoGaga],
      typoGaga.id
    );
    expect(before).toBe("// TODO\n　姉がそう言った。\n　夜が明けた。\n　姉ががいた。\n");
    expect(text).toBe(before);
  });

  test("穴1'：写しが本当の行より上にあっても、先に当てた直しで原文が消えたなら当てない", async () => {
    const gagaAt4: Finding = { ...typoGaga, hintLine: 4 };
    const before = await acceptAfter(
      "// a\n// b\n　姉ががいた。\n　姉ががそう言った。\n",
      [shortGaga("p1", "姉", "兄")],
      ["p1"],
      [gagaAt4],
      gagaAt4.id
    );
    expect(before).toBe("// a\n// b\n　姉ががいた。\n　姉がそう言った。\n");
    expect(text).toBe(before);
  });

  test("穴2：ずれた行で提案を採ったあと、重なる2件目の提案を別の行の同じ句へ当てない", async () => {
    const work = newWork();
    await seed(work, [], [withLineText(editorProposal("p1", "姉", "兄")), shortGaga("p2", "がが", "が")]);
    await openMemo(work);
    await replaceText(work, "// TODO\n　姉ががそう言った。\n　夜が明けた。\n　姉ががいた。\n");
    await pressAccept("p1");
    expect(text).toBe("// TODO\n　兄ががそう言った。\n　夜が明けた。\n　姉ががいた。\n");
    await pressAccept("p2");
    expect(text).toBe("// TODO\n　兄ががそう言った。\n　夜が明けた。\n　姉ががいた。\n");
  });

  test("穴3：メモの行を足し、本当の行を手で直したあと、下の写しへ当てない", async () => {
    const body = "// TODO\n　姉がそう言った。\n　夜が明けた。\n　姉ががいた。\n";
    await acceptAfter(body, [shortGaga("p1", "姉", "兄")], ["p1"]);
    expect(text).toBe(body);
  });

  test("穴4：行を消して上へずれたときは、写しへ当てない", async () => {
    const body = "　姉がそう言った。\n　夜が明けた。\n　姉ががいた。\n";
    await acceptAfter(body, [shortGaga("p1", "姉", "兄", 2)], ["p1"]);
    expect(text).toBe(body);
  });

  test("穴5：メモの行が無いのに同じ文が別の行にあるときは、ずれとみない（提案の行を書き換えた形）", async () => {
    const body = `　彼女は黙った。\n　夜が明けた。\n${LINE}\n`;
    await acceptAfter(body, [withLineText(editorProposal("p1", "姉", "兄"))], ["p1"]);
    expect(text).toBe(body);
  });

  test("穴6：メモの行に引いた原文は、当てる所に数えない", async () => {
    const body = `// TODO\n// 「${LINE}」の呼び方を確かめる\n　姉がそう言った。\n　夜が明けた。\n`;
    await acceptAfter(body, [withLineText(editorProposal("p1", "姉", "兄"))], ["p1"]);
    expect(text).toBe(body);
  });

  test("メモの行の数より大きくずれていれば、ずれとみない", async () => {
    const body = `// TODO\n　朝。\n　昼。\n${LINE}\n`;
    await acceptAfter(body, [withLineText(editorProposal("p1", "姉", "兄"))], ["p1"]);
    expect(text).toBe(body);
  });

  test("穴A：前からあるメモが上にあり、提案の行を手で直したあと、すぐ下の写しへ当てない", async () => {
    const body = "// 前からのメモ\n　姉がそう言った。\n　姉ががいた。\n";
    await acceptAfter(body, [shortGaga("p1", "姉", "兄", 2)], ["p1"]);
    expect(text).toBe(body);
  });

  test("穴C：1字の原文で、提案の行を手で直したあと、別の行の同じ字へ当てない", async () => {
    const body = "// メモ\n　兄が来た。\n　あれは姉だ。\n";
    await acceptAfter(
      body,
      [withLineText({ ...editorProposal("p1", "姉", "妹"), line: 2, original: "姉" }, "　姉が来た。")],
      ["p1"]
    );
    expect(text).toBe(body);
  });

  test("組6：提案の行を手で直したあと、同じ文が別の行に残っていても、そちらを書き換えない", async () => {
    const edited = `　姉はそう言った。\n　夜が明けた。\n${LINE}\n`;
    await acceptAfter(edited, [withLineText(editorProposal("p1", "姉", "兄"))], ["p1"]);
    expect(text).toBe(edited);
    expect(warnings().join("\n")).toContain(NOT_LOCATED);
  });

  test("組6：同じ行の AI の指摘を直したあと（起動し直して控えが無い）、別の行の同じ文へ提案を当てない", async () => {
    const fixedBefore = `　姉がそう言った。\n　夜が明けた。\n${LINE}\n`;
    await acceptAfter(fixedBefore, [withLineText(editorProposal("p1", "姉", "兄"))], ["p1"]);
    expect(text).toBe(fixedBefore);
  });
});

/* ── 2026-12-09 のレビューで見つかった穴（どれも原稿を壊さない側に倒す） ── */

function findingAt(original: string, line: number, target: string, suggestion: string): Finding {
  return {
    id: findingId(FILE, `${line}:${original}`, target, suggestion, "typo", "誤字脱字"),
    time: new Date(Date.now() - 60_000).toISOString(),
    file: FILE,
    hintLine: line,
    original,
    target,
    suggestion,
    before: "",
    after: "",
    message: "誤字",
    category: "typo",
    label: "誤字脱字",
  };
}

function proposalAt(id: string, line: number, original: string, target: string, suggestion: string) {
  return { ...editorProposal(id, target, suggestion), line, original };
}

describe("同じ文が2つの行にあるとき", () => {
  test("1行目・2行目の提案を順に採っても、2行目の AI の指摘は1行目へ当たらず、「直した」にもならない", async () => {
    text = `${LINE}\n${LINE}\n`;
    const work = newWork();
    // 検知したときの前後の行（どちらの行の指摘かは、これで決まる）
    const second = { ...findingAt(LINE, 2, "がが", "が"), before: LINE, after: "" };
    await seed(work, [second], [proposalAt("p1", 1, LINE, "姉", "兄"), proposalAt("p2", 2, LINE, "姉", "兄")]);
    const panel = await openMemo(work);
    const { primeSavedFindings } = await import("../../../src/features/primeFindings");
    await primeSavedFindings(work, panel);

    await pressAccept("p1");
    await panel.noteManuscriptEdited(work);
    await pressAccept("p2");
    await panel.noteManuscriptEdited(work);
    expect(text).toBe("　兄ががそう言った。\n　兄ががそう言った。\n");
    expect(panel.remainingIn(work, "誤字脱字")).toBe(1);

    await pressFix(second.id);
    expect(text).toBe("　兄ががそう言った。\n　兄がそう言った。\n");
  });
});

describe("同じ行の前に同じ句ができたとき（原文はまだ在る）", () => {
  const SENTENCE = "　兄が来て、姉が笑った。";

  test("編集者の提案「2つ目の姉→姉さん」は、前にできた「姉」へ当てずに理由を出す", async () => {
    text = `${SENTENCE}\n`;
    const work = newWork();
    const brother = findingAt(SENTENCE, 1, "兄", "姉");
    await seed(work, [brother], [proposalAt("q", 1, "姉", "姉", "姉さん")]);
    await openMemo(work);

    await pressFix(brother.id);
    expect(text).toBe("　姉が来て、姉が笑った。\n");
    await pressAccept("q");
    expect(text).toBe("　姉が来て、姉が笑った。\n");
    expect(warnings().join("\n")).toMatch(/重なる|どれか決められません/u);
  });

  test("AI の指摘でも同じ（校正・メモパネルの［直す］）", async () => {
    text = `${SENTENCE}\n`;
    const work = newWork();
    const brother = findingAt(SENTENCE, 1, "兄", "姉");
    // 検知したときは、行に「姉」は1つだけ（原文を広げずに一意だった）
    const sister = findingAt("姉", 1, "姉", "姉さん");
    await seed(work, [brother, sister], []);
    await openMemo(work);

    await pressFix(brother.id);
    await pressFix(sister.id);
    expect(text).toBe("　姉が来て、姉が笑った。\n");
    expect(warnings().join("\n")).toMatch(/重なる|どれか決められません/u);
  });

  test("提案パネルの［適用］は、写せなかった印が立っていれば、原文が在っても止める", async () => {
    text = `${SENTENCE}\n`;
    const work = newWork();
    const panel = await openMemo(work);
    const filePath = (await import("node:path")).join(work.folderPath, "本文", "003.txt");
    const row = (target: string, suggestion: string, original = SENTENCE) => ({
      filePath,
      chunkHash: "h1",
      line: 1,
      original,
      target,
      suggestion,
      reason: "誤字",
      confidence: "high" as const,
    });
    // B の原文は「姉」1字（検知したときは一意）。A「兄→姉」で前に同じ字ができる
    panel.showResults(work, [row("兄", "姉"), row("姉", "姉さん", "姉")]);
    await settle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const items = (panel as any).items as Array<{ id: string; status: string; originalBrokenByApply?: boolean }>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (panel as any).handleMessage({ type: "apply", id: items[0].id });
    expect(items[1].originalBrokenByApply).toBe(true);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (panel as any).handleMessage({ type: "apply", id: items[1].id });
    expect(text).toBe("　姉が来て、姉が笑った。\n");
    expect(items[1].status).toBe("failed");
  });
});

describe("検知したばかりの提案パネルの行も、ほかの道の書き換えを控えから見る", () => {
  test("提案パネルに並べたあと、同じ行の編集者の提案「兄→姉」を採ると、2つ目の「姉」への指摘は当てずに理由を出す", async () => {
    const SENTENCE = "　兄が来て、姉が笑った。";
    text = `${SENTENCE}\n`;
    const work = newWork();
    await seed(work, [], [proposalAt("p1", 1, SENTENCE, "兄", "姉")]);
    const panel = await openMemo(work);
    const filePath = (await import("node:path")).join(work.folderPath, "本文", "003.txt");
    panel.showResults(work, [
      {
        filePath,
        chunkHash: "h1",
        line: 1,
        original: "姉",
        target: "姉",
        suggestion: "姉さん",
        reason: "呼び方",
        confidence: "high",
      },
    ]);
    await settle();

    await pressAccept("p1");
    expect(text).toBe("　姉が来て、姉が笑った。\n");

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const internal = panel as any;
    internal.activate("誤字脱字");
    const item = (internal.items as Array<{ id: string; status: string; statusDetail?: string }>)[0];
    await internal.handleMessage({ type: "apply", id: item.id });
    expect(text).toBe("　姉が来て、姉が笑った。\n");
    expect(item.status).toBe("failed");
    expect(item.statusDetail).toContain("重なる");
  });
});

describe("検知より前の控えと、検知のあとの控え（3回目のレビュー）", () => {
  test("10:03 兄→姉 → 10:05 に1つ目の「姉は」を検知 → 10:10 兄→姉を戻す → ［直す］は2つ目へ当てずに断る", async () => {
    const SENTENCE = "兄は来た。姉は言う。";
    text = `${SENTENCE}\n`;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-09T10:00:00.000Z"));
      const work = newWork();
      const brother = { ...findingAt(SENTENCE, 1, "兄", "姉"), time: "2026-12-09T09:59:00.000Z" };
      await seed(work, [brother], []);
      await openMemo(work);

      vi.setSystemTime(new Date("2026-12-09T10:03:00.000Z"));
      await pressFix(brother.id);
      expect(text).toBe("姉は来た。姉は言う。\n");

      // 検知は書き換えのあとの本文を読み、1つ目の「姉は」を指して 10:05 に書いた
      vi.setSystemTime(new Date("2026-12-09T10:05:00.000Z"));
      const first = {
        ...findingAt("姉は", 1, "姉", "姉さん"),
        id: "f_first",
        time: "2026-12-09T10:05:00.000Z",
      };
      await new FindingStore(work).record([first]);

      vi.setSystemTime(new Date("2026-12-09T10:10:00.000Z"));
      receive?.({ type: "undoFix" });
      await settle();
      expect(text).toBe(`${SENTENCE}\n`);

      await pressFix(first.id);
      expect(text).toBe(`${SENTENCE}\n`);
      expect(warnings().join("\n")).toMatch(/重なる|どれか決められません|どの語の指摘か決められない/u);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("提案パネルの［適用］から編集者の提案を採る道（4回目のレビュー）", () => {
  const SENTENCE = "　兄が来て、姉が笑った。";

  test("同じ行の「兄→姉」のあと、2つ目の「姉」への提案を提案パネルの［適用］で採っても、前の「姉」へ当てずに理由を出す", async () => {
    text = `${SENTENCE}\n`;
    const work = newWork();
    const brother = findingAt(SENTENCE, 1, "兄", "姉");
    await seed(work, [brother], [proposalAt("q", 1, "姉", "姉", "姉さん")]);
    const panel = await openMemo(work);
    await pressFix(brother.id);
    expect(text).toBe("　姉が来て、姉が笑った。\n");

    // 提案パネルに並んだ提案の行（台帳の番号を持つ）
    const filePath = (await import("node:path")).join(work.folderPath, "本文", "003.txt");
    panel.showResults(work, [
      {
        filePath,
        chunkHash: "",
        line: 1,
        original: "姉",
        target: "姉",
        suggestion: "姉さん",
        reason: "呼び方",
        confidence: "high",
      },
    ]);
    await settle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const internal = panel as any;
    internal.activate("誤字脱字");
    const item = (
      internal.items as Array<{
        id: string;
        target: string;
        status: string;
        statusDetail?: string;
        proposalId?: string;
        proposalTime?: string;
      }>
    ).find((row) => row.target === "姉")!;
    item.proposalId = "q";
    item.proposalTime = "2026-12-08T01:00:00.000Z";

    await internal.handleMessage({ type: "apply", id: item.id });
    expect(text).toBe("　姉が来て、姉が笑った。\n");
    expect(item.status).toBe("failed");
    expect(item.statusDetail).toContain("重なる");
  });

  test("時刻の無い提案でも、原文が在るときの照合は飛ばさない（acceptProposal を直に）", async () => {
    text = `${SENTENCE}\n`;
    const work = newWork();
    const brother = findingAt(SENTENCE, 1, "兄", "姉");
    await seed(work, [brother], [proposalAt("q", 1, "姉", "姉", "姉さん")]);
    await openMemo(work);
    await pressFix(brother.id);

    const { acceptProposal } = await import("../../../src/features/reviewProposals");
    const outcome = await acceptProposal(work, {
      id: "q",
      file: FILE,
      line: 1,
      original: "姉",
      target: "姉",
      suggestion: "姉さん",
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toContain("重なる");
    expect(text).toBe("　姉が来て、姉が笑った。\n");
  });

  test("時刻の無い提案は、原文が消えたときに控えから写さない", async () => {
    const work = newWork();
    await seed(work, [], [editorProposal("p1", "姉", "兄")]);
    await openMemo(work);
    await pressAccept("p1");
    expect(text).toBe("　兄ががそう言った。\n　夜が明けた。\n");

    const { acceptProposal } = await import("../../../src/features/reviewProposals");
    const outcome = await acceptProposal(work, {
      id: "p2",
      file: FILE,
      line: 1,
      original: LINE,
      target: "がが",
      suggestion: "が",
    });
    expect(outcome.ok).toBe(false);
    expect(text).toBe("　兄ががそう言った。\n　夜が明けた。\n");
  });
});

describe("書き込みが通らなかったとき", () => {
  test("［採る］の書き込みが断られたら控えない（あとで作者が手で同じ字にしても、写さない）", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [editorProposal("p1", "姉", "兄")]);
    await openMemo(work);

    writes.failNext = true;
    await pressAccept("p1");
    expect(text).toBe(BODY);

    // 作者が手で同じ直しをした（控えにはならない）→ 作者が直したと読み、今までどおり外れる
    text = "　兄ががそう言った。\n　夜が明けた。\n";
    const { refreshSceneMemoFindings } = await import("../../../src/features/sceneMemoPanel");
    await refreshSceneMemoFindings(work.id);
    await settle();
    expect(findingRow(typoGaga.id)).toBeUndefined();
  });

  test("提案パネルの［適用］が写した原文で当てようとして書き込みに失敗したら、行の原文と番号は元のまま", async () => {
    const work = newWork();
    await seed(work, [typoGaga], [editorProposal("p1", "姉", "兄")]);
    const panel = await openMemo(work);
    const { primeSavedFindings } = await import("../../../src/features/primeFindings");
    await primeSavedFindings(work, panel);
    await pressAccept("p1");

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const internal = panel as any;
    internal.activate("誤字脱字");
    const item = (internal.items as Array<{ id: string; original: string; findingId?: string; status: string }>)[0];
    const before = { original: item.original, findingId: item.findingId };
    writes.failNext = true;
    await internal.handleMessage({ type: "apply", id: item.id });

    expect(item.status).toBe("failed");
    expect({ original: item.original, findingId: item.findingId }).toEqual(before);
  });
});
