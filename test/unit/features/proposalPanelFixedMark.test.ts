import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 提案パネルの［直した］の灰色（作者の知らせ 2026-12-06「矛盾部分を書き換えましたが、
 * パネルから消えません」。設計書6.96.5）。
 *
 * - 保存のたびの照らし直し（`noteManuscriptEdited`）が、矛盾・逸脱の行も照らす。
 *   引いた文（`excerpt`）が本文から無くなったら、消さずに［直した］の灰色にして下へ寄せる
 * - 引いた文が残っていても、作者が［直した］を押せば灰色。置き場（findings.jsonl）へ
 *   判断の行を足し、照らし直しでも検知のやり直しでも戻さない（実装ルール2）
 * - 灰色の行は［元に戻す］で戻せ、［再チェック］で AI に見直させられる（AI は偽物）
 *
 * 本文は作り物（作者の作品は読まない）。
 */

/** 偽の本文 */
let text = "";
const files = new Map<string, Uint8Array>();
const posted: Array<{ type: string; items?: Array<Record<string, unknown>> }> = [];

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

const writeSpy = vi.fn(async () => ({ ok: true }));

vi.mock("../../../src/core/textFile", () => ({
  readTextFile: vi.fn(async () => ({ text, hash: "h", encoding: "utf8", eol: "\n", bom: false })),
  sameFilePath: () => false,
  writeTextFilePreservingFormat: () => writeSpy(),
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

/** 再チェックに渡ったもの（AI は呼ばない。結果はここで決める） */
const recheckCalls: Array<{ force?: boolean; item: { original: string } }> = [];
let nextOutcome: { kind: string; reason?: string } = { kind: "resolved", reason: "直っています" };
vi.mock("../../../src/features/recheckProposal", () => ({
  recheckProposal: vi.fn(async (request: (typeof recheckCalls)[number]) => {
    recheckCalls.push(request);
    return nextOutcome;
  }),
}));

/** 有料の確認に渡った remember の id（承知したことにして返す） */
const paidAsked: string[] = [];
let paid = false;
vi.mock("../../../src/features/aiConnectivity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/aiConnectivity")>()),
  confirmLocalAiDestination: vi.fn(async () => true),
  confirmPaidUsage: vi.fn(async (_provider: unknown, options: { remember?: { id: string } }) => {
    paidAsked.push(options.remember?.id ?? "");
    return true;
  }),
}));

import { ProposalPanel } from "../../../src/features/proposalPanel";
import type { ContradictionViewItem } from "../../../src/features/proposalPanel";
import { FindingStore } from "../../../src/features/findingStore";
import type { WorkEntry } from "../../../src/models/types";

const work: WorkEntry = {
  id: "w1",
  title: "灯台の話",
  folderPath: "C:/小説/灯台の話",
  registeredAt: "2026-12-06T00:00:00.000Z",
};

const FILE = "C:/小説/灯台の話/本文/002.txt";
const EXCERPT = "　ミナは左手で灯りを掲げた。";
const ORIGINAL_TEXT = `　夜の港は静かだった。\n${EXCERPT}\n　波の音だけが聞こえた。\n`;

const contradiction = {
  filePath: FILE,
  chunkHash: "c1",
  line: 2,
  excerpt: EXCERPT,
  category: "人物" as const,
  settingSays: "ミナは左手を怪我している",
  textSays: "左手で灯りを掲げた",
  note: "",
  confidence: "high" as const,
  severity: "high" as const,
};

function fakeView() {
  return {
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: (message: { type: string; items?: Array<Record<string, unknown>> }) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    },
    onDidDispose: () => ({ dispose: () => undefined }),
  };
}

function fakeRegistry() {
  return {
    resolve: () => ({ provider: { id: "ollama", isPaid: paid, generate: vi.fn() }, model: "gemma4:e4b" }),
  };
}

function newPanel(): ProposalPanel {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const panel = new ProposalPanel(fakeRegistry() as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  panel.resolveWebviewView(fakeView() as any);
  return panel;
}

function contradictionsOf(panel: ProposalPanel): ContradictionViewItem[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (panel as any).contradictions as ContradictionViewItem[];
}

/** 画面へ最後に送った一覧 */
function shownItems(): Array<Record<string, unknown>> {
  const last = [...posted].reverse().find((message) => message.type === "issues");
  return last?.items ?? [];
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
  posted.length = 0;
  recheckCalls.length = 0;
  paidAsked.length = 0;
  paid = false;
  nextOutcome = { kind: "resolved", reason: "直っています" };
  writeSpy.mockClear();
});

describe("矛盾の引用を書き換えて保存すると、灰色になって下へ寄る", () => {
  test("再現：引いた文を書き換えて保存すると、灰色（［直した］）になり残りから外れる", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    expect(panel.remainingIn(work, "矛盾")).toBe(1);

    text = ORIGINAL_TEXT.replace(EXCERPT, "　ミナは右手で灯りを掲げた。");
    await panel.noteManuscriptEdited(work);

    const [row] = contradictionsOf(panel);
    expect(row.status).toBe("resolved");
    expect(row.fixedInText).toBe(true);
    expect(panel.remainingIn(work, "矛盾")).toBe(0);
    // 消さずに画面へ送る（灰色の印つき）
    expect(shownItems()).toHaveLength(1);
    expect(shownItems()[0]).toMatchObject({ fixedMark: "text" });
    // 本文には書かない（実装ルール1）
    expect(writeSpy).not.toHaveBeenCalled();
  });
});

describe("照らし直しの灰色", () => {
  test("引いた文が戻れば、未処理へ戻る", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    text = ORIGINAL_TEXT.replace(EXCERPT, "　ミナは右手で灯りを掲げた。");
    await panel.noteManuscriptEdited(work);
    text = ORIGINAL_TEXT;
    await panel.noteManuscriptEdited(work);

    expect(contradictionsOf(panel)[0].status).toBe("pending");
    expect(panel.remainingIn(work, "矛盾")).toBe(1);
  });

  /**
   * 検知の検証は全文を空白・改行抜きで照らすので、2行を改行なしでつないだ引用も通る。
   * 照らし直しが行ごとにしか探さないと、触っていないのに最初の保存で灰色になる
   */
  test("2行を改行なしでつないだ引用は、触っていなければ灰色にしない", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [
      { ...contradiction, line: 1, excerpt: `　夜の港は静かだった。${EXCERPT.trim()}` },
    ]);
    text = text + "　追記。\n";
    await panel.noteManuscriptEdited(work);

    expect(contradictionsOf(panel)[0].status).toBe("pending");

    text = ORIGINAL_TEXT.replace(EXCERPT, "　ミナは右手で灯りを掲げた。");
    await panel.noteManuscriptEdited(work);
    expect(contradictionsOf(panel)[0].status).toBe("resolved");
  });

  test("上に1行足しただけでは灰色にしない（引いた文は別の行に在る）", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    text = "　朝だった。\n" + ORIGINAL_TEXT;
    await panel.noteManuscriptEdited(work);

    expect(contradictionsOf(panel)[0].status).toBe("pending");
  });

  test("灰色の行は一覧の下へ寄る（未処理が上）", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [
      contradiction,
      { ...contradiction, line: 3, excerpt: "　波の音だけが聞こえた。", textSays: "波の音" },
    ]);
    text = ORIGINAL_TEXT.replace(EXCERPT, "　ミナは右手で灯りを掲げた。");
    await panel.noteManuscriptEdited(work);

    expect(shownItems().map((item) => item.fixedMark ?? "")).toEqual(["", "text"]);
    expect(shownItems()[1]).toMatchObject({ excerpt: EXCERPT });
  });

  test("［元に戻す］で未処理へ戻り、次の保存でまた灰色にならない", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    text = ORIGINAL_TEXT.replace(EXCERPT, "　ミナは右手で灯りを掲げた。");
    await panel.noteManuscriptEdited(work);

    await press(panel, "unmarkFixed", contradictionsOf(panel)[0].id);
    expect(contradictionsOf(panel)[0].status).toBe("pending");

    text = text + "　追記。\n";
    await panel.noteManuscriptEdited(work);
    expect(contradictionsOf(panel)[0].status).toBe("pending");
    expect(panel.remainingIn(work, "矛盾")).toBe(1);
  });

  test("置き場（findings.jsonl）へ判断の行を足さない", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    await settleWrites();
    text = ORIGINAL_TEXT.replace(EXCERPT, "　ミナは右手で灯りを掲げた。");
    await panel.noteManuscriptEdited(work);
    await settleWrites();

    const saved = await new FindingStore(work).load();
    expect(saved).toHaveLength(1);
    expect(saved[0].decisions ?? []).toHaveLength(0);
  });

  test("場所の位置関係の照合（機械の行）は灰色にしない", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [], undefined, [
      {
        kind: "direction",
        filePath: FILE,
        line: 2,
        excerpt: EXCERPT,
        category: "場所",
        settingSays: "港は北",
        textSays: "港は南",
        note: "",
        confidence: "high",
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any,
    ]);
    text = ORIGINAL_TEXT.replace(EXCERPT, "　別の文。");
    await panel.noteManuscriptEdited(work);

    expect(contradictionsOf(panel)[0].status).toBe("pending");
  });

  test("事実の照合は、引いた文が本文に在ると一度確かめるまで灰色にしない", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [
      { ...contradiction, excerpt: "ミナ：左手を怪我している（設定資料）" },
    ]);
    await panel.noteManuscriptEdited(work);

    expect(contradictionsOf(panel)[0].status).toBe("pending");
  });

  test("誤字脱字も、本文で直されたら消さずに灰色で残る", async () => {
    const panel = newPanel();
    panel.showResults(work, [
      {
        filePath: FILE,
        chunkHash: "t1",
        line: 3,
        original: "　波の音だけが聞こえた。",
        target: "だけが",
        suggestion: "ばかりが",
        reason: "言い換え",
        confidence: "high",
      },
    ]);
    text = ORIGINAL_TEXT.replace("　波の音だけが聞こえた。", "　波の音しか聞こえなかった。");
    await panel.noteManuscriptEdited(work);

    expect(shownItems()).toHaveLength(1);
    expect(shownItems()[0]).toMatchObject({
      status: "resolved",
      fixedMark: "text",
      canRecheck: true,
    });
    expect(panel.remainingIn(work, "誤字脱字")).toBe(0);
  });
});

describe("作者が押す［直した］", () => {
  test("引いた文が残っていても灰色になり、置き場へ判断の行（採った＋覚え書き）を足す", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    await settleWrites();

    await press(panel, "markFixed", contradictionsOf(panel)[0].id);
    await settleWrites();

    const [row] = contradictionsOf(panel);
    expect(row.status).toBe("resolved");
    expect(row.fixedByAuthor).toBe(true);
    expect(panel.remainingIn(work, "矛盾")).toBe(0);
    expect(shownItems()[0]).toMatchObject({ fixedMark: "author" });

    const [saved] = await new FindingStore(work).load();
    expect(saved.status).toBe("accepted");
    expect(saved.decision?.note).toBe("提案パネルで直したと印を付けた");
  });

  /**
   * ［直した］は「作者が自分で直した」で、「提案を本文へ当てた（採用）」ではない（リーダーの指示
   * 2026-12-06）。採った率（history/ai-verdicts.jsonl）に数えない
   */
  test("［直した］・［元に戻す］・再チェックの「まだ当てはまる」は、採った率に数えない", async () => {
    const verdictLines = () =>
      [...files.entries()]
        .filter(([file]) => file.includes("ai-verdicts"))
        .flatMap(([, bytes]) => new TextDecoder().decode(bytes).split("\n").filter(Boolean));
    const panel = newPanel();
    panel.showContradictions(work, [
      contradiction,
      { ...contradiction, line: 3, excerpt: "　波の音だけが聞こえた。", textSays: "波の音" },
    ]);
    await settleWrites();

    await press(panel, "markFixed", contradictionsOf(panel)[0].id);
    await press(panel, "unmarkFixed", contradictionsOf(panel)[0].id);
    await press(panel, "markFixed", contradictionsOf(panel)[0].id);
    nextOutcome = { kind: "unresolved", reason: "まだです" };
    await press(panel, "recheck", contradictionsOf(panel)[0].id);
    await settleWrites();
    expect(verdictLines()).toEqual([]);

    // 対照：［見送る］は今までどおり数える（出したAIが控えてあることの確かめ）
    await press(panel, "dismiss", contradictionsOf(panel)[1].id);
    await settleWrites();
    expect(verdictLines()).toHaveLength(1);
  });

  test("保存のたびの照らし直しは、作者の［直した］を戻さない（引いた文が残っていても）", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    await press(panel, "markFixed", contradictionsOf(panel)[0].id);

    text = text + "　追記。\n";
    await panel.noteManuscriptEdited(work);

    expect(contradictionsOf(panel)[0].status).toBe("resolved");
    expect(contradictionsOf(panel)[0].fixedByAuthor).toBe(true);
  });

  test("同じ矛盾をもう一度検知しても、灰色のまま（未処理を並べ直さない）", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    await press(panel, "markFixed", contradictionsOf(panel)[0].id);

    panel.showContradictions(work, [contradiction]);
    panel.showContradictions(work, [{ ...contradiction, chunkHash: "c2" }]);

    expect(contradictionsOf(panel).map((row) => row.status)).toEqual(["resolved"]);
    expect(panel.remainingIn(work, "矛盾")).toBe(0);
  });

  test("［元に戻す］で未処理へ戻り、置き場へ「戻した」の行を足す", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    await settleWrites();
    await press(panel, "markFixed", contradictionsOf(panel)[0].id);
    await settleWrites();

    await press(panel, "unmarkFixed", contradictionsOf(panel)[0].id);
    await settleWrites();

    expect(contradictionsOf(panel)[0].status).toBe("pending");
    expect(contradictionsOf(panel)[0].fixedByAuthor).toBeUndefined();
    expect(panel.remainingIn(work, "矛盾")).toBe(1);
    const [saved] = await new FindingStore(work).load();
    expect(saved.status).toBe("pending");
    expect(saved.decisions?.map((decision) => decision.status)).toEqual([
      "accepted",
      "pending",
    ]);
  });
});

describe("灰色の行の［再チェック］", () => {
  test("作者の［直した］の行は、引いた文が残っていても AI に見直させる", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    await press(panel, "markFixed", contradictionsOf(panel)[0].id);

    await press(panel, "recheck", contradictionsOf(panel)[0].id);

    expect(recheckCalls).toHaveLength(1);
    expect(recheckCalls[0].force).toBe(true);
  });

  /** 普通の再チェックの確認は「書き直されていなければ AI は呼ばない」と断っている。それで素通りさせない */
  test("有料の AI では、普通の再チェックを承知したあとでも［直した］の行の再チェックで改めて訊く", async () => {
    paid = true;
    const panel = newPanel();
    panel.showContradictions(work, [
      contradiction,
      { ...contradiction, line: 3, excerpt: "　波の音だけが聞こえた。", textSays: "波の音" },
    ]);
    nextOutcome = { kind: "unchanged" };
    await press(panel, "recheck", contradictionsOf(panel)[1].id);
    await press(panel, "markFixed", contradictionsOf(panel)[0].id);
    nextOutcome = { kind: "resolved", reason: "直っています" };
    await press(panel, "recheck", contradictionsOf(panel)[0].id);

    expect(paidAsked).toEqual(["ai.paid.proposalPanel", "ai.paid.proposalPanelForce"]);
    // 同じパネルでもう一度押しても、続けては訊かない（今までの1度だけと同じ）
    await press(panel, "markFixed", contradictionsOf(panel)[1].id);
    await press(panel, "recheck", contradictionsOf(panel)[1].id);
    expect(paidAsked).toHaveLength(2);
  });

  test("照らし直しの灰色は、今までどおりの道（force なし）", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    text = ORIGINAL_TEXT.replace(EXCERPT, "　ミナは右手で灯りを掲げた。");
    await panel.noteManuscriptEdited(work);

    await press(panel, "recheck", contradictionsOf(panel)[0].id);

    expect(recheckCalls).toHaveLength(1);
    expect(recheckCalls[0].force).toBe(false);
  });

  test("「まだ当てはまる」なら未処理へ戻り、［直した］の判断も打ち消す", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    await settleWrites();
    await press(panel, "markFixed", contradictionsOf(panel)[0].id);
    nextOutcome = { kind: "unresolved", reason: "左手のままです" };

    await press(panel, "recheck", contradictionsOf(panel)[0].id);
    await settleWrites();

    const [row] = contradictionsOf(panel);
    expect(row.status).toBe("pending");
    expect(row.fixedByAuthor).toBeUndefined();
    expect(row.recheckNote).toContain("まだ当てはまります");
    const [saved] = await new FindingStore(work).load();
    expect(saved.status).toBe("pending");
  });

  test("「解消」なら灰色の印を外し、今までどおり一覧から外れる", async () => {
    const panel = newPanel();
    panel.showContradictions(work, [contradiction]);
    await press(panel, "markFixed", contradictionsOf(panel)[0].id);

    await press(panel, "recheck", contradictionsOf(panel)[0].id);

    const [row] = contradictionsOf(panel);
    expect(row.status).toBe("resolved");
    expect(row.fixedByAuthor).toBeUndefined();
    expect(shownItems()[0].fixedMark).toBeUndefined();
  });
});
