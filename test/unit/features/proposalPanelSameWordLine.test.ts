import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 同じ語が1行に3つ並ぶ行の、表記ゆれと名前の付け替え（設計書6.8.9・6.37.3・6.96.5）。
 *
 * 指摘の窓（`original`）は、3つめの語を指すとき手前の2つめまで含む。窓の中で最初に
 * 出る語を替えていたので、**狙いと違う前の語が書き換わっていた**。本物の提案パネルを
 * 通して、狙った1か所だけが替わる・戻ることを見る（置き場を通したあとも）。
 */

/** 偽の本文。書き込みのたびに置き換わる */
let text = "";
/** 偽のディスク（`findings.jsonl` と `ai-verdicts.jsonl` はここに溜まる） */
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

const writes = vi.hoisted(() => ({ count: 0 }));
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
    writes.count += 1;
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

vi.mock("../../../src/core/actorContext", () => ({
  isEditorMode: () => false,
  manualActor: () => "author",
  recordEdit: vi.fn(async () => undefined),
}));

/** 校正・メモパネルへ判断が届いたか */
const notified: string[] = [];
vi.mock("../../../src/features/sceneMemoPanel", () => ({
  refreshSceneMemoFindings: vi.fn(async (workId: string) => {
    notified.push(workId);
  }),
}));

import * as vscode from "vscode";
import { ProposalPanel, type ProposalViewItem } from "../../../src/features/proposalPanel";
import type { TypoCheckIssue } from "../../../src/features/checkTypos";
import { validateTypoIssues } from "../../../src/core/typoCheckValidation";
import { buildNotationIssue } from "../../../src/features/checkNotation";
import { renameIssuesOf } from "../../../src/features/nameRename";
import { buildMisreadFindings, type MisreadFinding } from "../../../src/core/readingMisread";
import { detectNotationVariants } from "../../../src/core/notationVariants";
import {
  applyFindingFromMemo,
  primeSavedFindings,
  undoFindingFromMemo,
} from "../../../src/features/primeFindings";
import { findingHeadline } from "../../../src/core/sceneMemoRows";
import { visibleFindings } from "../../../src/core/findingPanelState";
import { applyFindingToText } from "../../../src/core/findingApply";
import { locateFindingsCarrying, sessionLineEdits } from "../../../src/core/lineEditJournal";
import { FindingStore } from "../../../src/features/findingStore";
import type { WorkEntry } from "../../../src/models/types";
import { absPath } from "../support/osPath";

const work: WorkEntry = {
  id: "w1",
  title: "いじめられっ子",
  folderPath: absPath("小説", "いじめられっ子"),
  registeredAt: "2026-10-03T00:00:00.000Z",
};

const FILE_PATH = absPath("小説", "いじめられっ子", "本文", "003.txt");
const RENAME = "名前の付け替え";
const NOTATION = "表記ゆれ";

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
  const panel = new ProposalPanel();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  panel.resolveWebviewView(fakeView() as any);
  return panel;
}

function itemsOf(panel: ProposalPanel): ProposalViewItem[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (panel as any).items as ProposalViewItem[];
}

async function press(
  panel: ProposalPanel,
  type: "apply" | "undo" | "applyAll" | "dismiss",
  id?: string
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (panel as any).handleMessage(id === undefined ? { type } : { type, id });
}

async function settle(): Promise<void> {
  for (let round = 0; round < 20; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** 名前の付け替え（アリア→ミナ）の指摘。`features/nameRename.ts` が渡す形 */
function renameIssues(body: string) {
  return renameIssuesOf(FILE_PATH, "c1", body, [
    { from: "アリア", to: "ミナ", kind: "full", enabled: true },
  ]);
}

/** 表記ゆれ（よい→良い）の指摘。`checkNotation` が組む形 */
function notationIssues(body: string) {
  const [group] = detectNotationVariants([{ filePath: FILE_PATH, body, startLine: 1 }], {
    properNouns: [],
  }).filter(
    (candidate) => candidate.forms.some((form) => form.surface === "よい")
  );
  const form = group.forms.find((candidate) => candidate.surface === "よい");
  return (form?.occurrences ?? []).map((occurrence) =>
    buildNotationIssue(group, occurrence, "よい", "良い", { label: group.label, forms: [] })
  );
}

/** 3つ並ぶ行。`at(0)` なら1つめだけを替えた形 */
const cases = [
  {
    name: "名前の付け替え",
    category: RENAME,
    body: "アリア、アリア、アリア\n　夜が明けた。\n",
    issues: renameIssues,
    swapped: (picked: readonly number[]) =>
      [0, 1, 2].map((at) => (picked.includes(at) ? "ミナ" : "アリア")).join("、") +
      "\n　夜が明けた。\n",
  },
  {
    name: "表記ゆれ",
    category: NOTATION,
    body: "よい、よい、よい\n良い朝だ。\n",
    issues: notationIssues,
    swapped: (picked: readonly number[]) =>
      [0, 1, 2].map((at) => (picked.includes(at) ? "良い" : "よい")).join("、") +
      "\n良い朝だ。\n",
  },
];

beforeEach(() => {
  files.clear();
  notified.length = 0;
  writes.count = 0;
  vi.mocked(vscode.window.showWarningMessage).mockReset();
  vi.mocked(vscode.window.showWarningMessage).mockImplementation(() => Promise.resolve(undefined));
});

describe.each(cases)("$name：同じ語が1行に3つ", ({ category, body, issues, swapped }) => {
  function open(): { panel: ProposalPanel; rows: ProposalViewItem[] } {
    text = body;
    const panel = newPanel();
    panel.showResults(work, issues(body), category);
    const rows = itemsOf(panel);
    expect(rows).toHaveLength(3);
    return { panel, rows };
  }

  test.each([0, 1, 2])("%i 番目だけを当てると、そこだけが替わり、［戻す］でそこだけが戻る", async (at) => {
    const { panel, rows } = open();
    await press(panel, "apply", rows[at].id);
    expect(text).toBe(swapped([at]));
    await press(panel, "undo", rows[at].id);
    expect(text).toBe(body);
  });

  test.each([
    [[0, 1, 2]],
    [[2, 1, 0]],
    [[1, 2, 0]],
  ])("1件ずつ %j の順に当てると、3つとも替わる", async (order) => {
    const { panel, rows } = open();
    const done: number[] = [];
    for (const at of order) {
      await press(panel, "apply", rows[at].id);
      await panel.noteManuscriptEdited(work);
      done.push(at);
      expect(text).toBe(swapped(done));
    }
    expect(rows.map((row) => row.status)).toEqual(["applied", "applied", "applied"]);
  });

  test("途中の1つを飛ばすと、飛ばした所は替わらない", async () => {
    const { panel, rows } = open();
    await press(panel, "apply", rows[0].id);
    await press(panel, "apply", rows[2].id);
    expect(text).toBe(swapped([0, 2]));
  });

  test("3つとも当てたあと、2つめだけを戻すと、そこだけが戻る", async () => {
    const { panel, rows } = open();
    for (const row of rows) await press(panel, "apply", row.id);
    await press(panel, "undo", rows[1].id);
    expect(text).toBe(swapped([0, 2]));
    // 間に別の直しが入っていても、戻したときに指す所を決め直すので、もう一度当てられる
    await press(panel, "apply", rows[1].id);
    expect(rows[1].status).toBe("applied");
    expect(text).toBe(swapped([0, 1, 2]));
  });

  test("3つめを当てたあとに1つめを当てても、3つめの［戻す］は3つめだけを戻す", async () => {
    const { panel, rows } = open();
    await press(panel, "apply", rows[2].id);
    await press(panel, "apply", rows[0].id);
    await press(panel, "undo", rows[2].id);
    expect(text).toBe(swapped([0]));
  });

  test("2つめを当ててから戻しても、3つめは狙った所へ当たる", async () => {
    const { panel, rows } = open();
    await press(panel, "apply", rows[1].id);
    await press(panel, "undo", rows[1].id);
    await press(panel, "apply", rows[2].id);
    expect(text).toBe(swapped([2]));
  });

  test("まとめて適用で、3つとも替わる", async () => {
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (() => Promise.resolve("適用する")) as any
    );
    const { panel, rows } = open();
    await press(panel, "applyAll");
    expect(rows.map((row) => row.status)).toEqual(["applied", "applied", "applied"]);
    expect(text).toBe(swapped([0, 1, 2]));
  });
});

describe("名前の付け替え：もう新しい名前で書いてある所（2026-12-24）", () => {
  const show = (panel: ProposalPanel, from: string, to: string): ProposalViewItem[] => {
    panel.showResults(work, renameIssuesOf(FILE_PATH, "c1", text, [{ from, to, kind: "full", enabled: true }]), RENAME);
    return itemsOf(panel).filter((item) => item.status === "pending");
  };
  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (() => Promise.resolve("適用する")) as any
    );
  });

  test("まとめて適用しても「春野ユイカカ」にならず、出し直しても並ばない", async () => {
    text = "春野ユイカは笑う。春野ユイも笑う。\n春野ユイカの兄。\n";
    const after = "春野ユイカは笑う。春野ユイカも笑う。\n春野ユイカの兄。\n";
    const panel = newPanel();
    expect(show(panel, "春野ユイ", "春野ユイカ")).toHaveLength(1);
    await press(panel, "applyAll");
    expect(text).toBe(after);
    expect(show(newPanel(), "春野ユイ", "春野ユイカ")).toEqual([]);
  });

  test("字だけで決められない所は、まとめて適用に入らず、1件ずつなら当たる", async () => {
    text = "ゆきの手。\nゆきは笑う。\n";
    const panel = newPanel();
    const [hand] = show(panel, "ゆき", "ゆきの");
    expect(hand.confidence).toBe("low");
    expect(hand.reason).toContain("もう新しい名前で書いてある所かもしれません");
    await press(panel, "applyAll");
    expect(text).toBe("ゆきの手。\nゆきのは笑う。\n");
    await press(panel, "apply", hand.id);
    expect(text).toBe("ゆきのの手。\nゆきのは笑う。\n");
    expect(show(newPanel(), "ゆき", "ゆきの")).toEqual([]);
  });
});

test("当てたあとに同じ行の前の語を当てて位置がずれても、［戻す］は自分が入れた所だけを戻す", async () => {
  // 1つ替えるごとに3字（「ミナ、」と同じ長さ）縮むので、古い位置に次の「ミナ」が来る
  text = "アリアスタ、アリアスタ、アリアスタ、アリアスタ";
  const panel = newPanel();
  panel.showResults(
    work,
    renameIssuesOf(FILE_PATH, "c1", text, [
      { from: "アリアスタ", to: "ミナ", kind: "full", enabled: true },
    ]),
    RENAME
  );
  const rows = itemsOf(panel);
  for (const at of [1, 0, 2]) await press(panel, "apply", rows[at].id);
  expect(text).toBe("ミナ、ミナ、ミナ、アリアスタ");
  await press(panel, "undo", rows[1].id);
  expect(text).toBe("ミナ、アリアスタ、ミナ、アリアスタ");
});

describe("置き場（findings.jsonl）を通したあとの［直す］", () => {
  const { body, swapped } = cases[1];

  /** 検知して置き場へ残し、別のパネル（開き直したあと）で置き場の指摘を読む */
  async function stored() {
    text = body;
    newPanel().showResults(work, notationIssues(body), NOTATION);
    await settle();
    const findings = await new FindingStore(work).load();
    expect(findings).toHaveLength(3);
    return findings.map((finding) => ({ ...finding, line: finding.hintLine }));
  }

  test.each([0, 1, 2])("%i 番目の［直す］と［戻す］が、狙った所だけに効く", async (at) => {
    const findings = await stored();
    const panel = newPanel();
    expect(await applyFindingFromMemo(work, panel, findings[at])).toMatchObject({ ok: true });
    expect(text).toBe(swapped([at]));
    expect(await undoFindingFromMemo(work, panel, findings[at])).toMatchObject({ ok: true });
    expect(text).toBe(body);
  });

  test("読み間違いの見込み：3つめの［ここにルビを振る］と［戻す］が、3つめだけに効く", async () => {
    const line = "灯里、灯里、灯里";
    text = `${line}\n`;
    const at = 6;
    const found = {
      candidate: { sentence: 0, start: at, end: at + 2, line: 1, word: "灯里", readings: [], speech: "", corrected: [] },
      engineReading: "ヒ",
      expected: { written: "あかり", reading: "あかり", source: { kind: "settings" } },
    } as unknown as MisreadFinding;
    const time = new Date().toISOString();
    await new FindingStore(work).record(
      buildMisreadFindings(work.folderPath, FILE_PATH, text, "site", [found], time)
    );
    const [finding] = (await new FindingStore(work).load()).map((item) => ({ ...item, line: item.hintLine }));
    const panel = newPanel();
    expect(await applyFindingFromMemo(work, panel, finding)).toMatchObject({ ok: true });
    expect(text).toBe("灯里、灯里、｜灯里《あかり》\n");
    expect(await undoFindingFromMemo(work, panel, finding)).toMatchObject({ ok: true });
    expect(text).toBe(`${line}\n`);
  });

  test("上から順に3つとも［直す］で替わる", async () => {
    const findings = await stored();
    const panel = newPanel();
    for (const finding of findings) {
      expect(await applyFindingFromMemo(work, panel, finding)).toMatchObject({ ok: true });
    }
    expect(text).toBe(swapped([0, 1, 2]));
  });
});

/** 画面へ送った行（提案パネルの WebView が受け取る形） */
async function shown(panel: ProposalPanel): Promise<ProposalViewItem[]> {
  const sent: Array<{ items?: ProposalViewItem[] }> = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const view = { ...fakeView(), webview: { ...fakeView().webview, postMessage: (m: any) => (sent.push(m), Promise.resolve(true)) } };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  panel.resolveWebviewView(view as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (panel as any).postItems();
  return sent.filter((message) => Array.isArray(message.items)).at(-1)?.items ?? [];
}

describe("AIの指摘で、直す語が文に2つ以上ある", () => {
  const BODY = "わたしわ行く。\n次の行。\n";
  const REASON = "直す字がこの文に2つ以上あり、どれか決められません。本文を自分で直してください。";
  const issue = (): TypoCheckIssue => ({
    ...validateTypoIssues(
      { issues: [{ line: 1, original: "わたしわ行く。", target: "わ", suggestion: "は", reason: "助詞の誤り", confidence: "high" }] },
      { filePath: FILE_PATH, index: 0, text: BODY, startLine: 0, chapterStart: 3, chapterEnd: 3, hash: "h1" },
      []
    ).accepted[0],
    filePath: FILE_PATH,
    chunkHash: "h1",
  });

  test("検知した直後も、開き直したあとも、直し方の読める形で並び、［適用］［直す］は理由を出して断る", async () => {
    text = BODY;
    const panel = newPanel();
    panel.showResults(work, [issue()]);
    const [row] = await shown(panel);
    expect(row).toMatchObject({ target: "わ", suggestion: "は", reason: "助詞の誤り" });
    expect(row.recheckNote).toBe(REASON);
    await press(panel, "apply", row.id);
    expect(itemsOf(panel)[0]).toMatchObject({ status: "failed", statusDetail: REASON });
    await settle();

    const reopened = newPanel();
    await primeSavedFindings(work, reopened);
    const [saved] = await shown(reopened);
    expect(saved).toMatchObject({ target: "わ", suggestion: "は", recheckNote: REASON });
    const [finding] = await new FindingStore(work).load();
    expect(await applyFindingFromMemo(work, reopened, { ...finding, line: 1 })).toEqual({ ok: false, reason: REASON });
    expect(text).toBe(BODY);
  });

  test("まとめて適用は掴まない。手で直せば灰色の「直した」になる", async () => {
    text = BODY;
    const panel = newPanel();
    panel.showResults(work, [issue()]);
    await press(panel, "applyAll");
    expect(itemsOf(panel)[0].status).toBe("pending");
    expect(text).toBe(BODY);

    text = BODY.replace("わたしわ", "わたしは");
    await panel.noteManuscriptEdited(work);
    expect(itemsOf(panel)[0].status).toBe("resolved");
  });
});

describe("行を手で直したあと・どの指摘かの見分け・古い記録", () => {
  const { body } = cases[1];

  test("行を1字直しても、直す語が残っていれば灰色の「直した」にせず、検知し直すよう添える。全部無くなれば灰色", async () => {
    text = body;
    const panel = newPanel();
    panel.showResults(work, notationIssues(body), NOTATION);
    const third = itemsOf(panel)[2];

    text = body.replace("よい、よい、よい", "善い、よい、よい");
    await panel.noteManuscriptEdited(work);
    expect(third.status).toBe("pending");
    const row = (await shown(panel)).find((item) => item.id === third.id);
    expect(row?.fixedMark).toBeUndefined();
    expect(row?.recheckNote).toContain("もう一度検知してください");

    const before = text;
    await press(panel, "apply", third.id);
    expect(third.status).toBe("failed");
    expect(third.statusDetail).toContain("やり直してください");
    expect(text).toBe(before);

    text = body.replace("よい、よい、よい", "善い、善い、善い");
    await panel.noteManuscriptEdited(work);
    expect(third.status).toBe("resolved");

    // 元に戻せば、また当てられる
    text = body;
    await panel.noteManuscriptEdited(work);
    expect(third.status).toBe("pending");
    await press(panel, "apply", third.id);
    expect(text).toBe(cases[1].swapped([2]));
  });

  test.each([0, 1])("%i 番目（位置の欄の付かない指摘）も、ほかの語を手で直したあとは、次の語へ当てない", async (at) => {
    text = body;
    const panel = newPanel();
    panel.showResults(work, notationIssues(body), NOTATION);
    await settle();
    const row = itemsOf(panel)[at];
    const edited = body.replace("よい、よい、よい", "素敵、よい、よい");
    text = edited;
    await panel.noteManuscriptEdited(work);
    expect((await shown(panel)).find((item) => item.id === row.id)?.recheckNote).toContain("もう一度検知してください");
    await press(panel, "apply", row.id);
    expect(row.status).toBe("failed");
    expect(text).toBe(edited);

    // 開き直して、置き場から読んだ行でも同じ
    const findings = await new FindingStore(work).load();
    const outcome = await applyFindingFromMemo(work, newPanel(), { ...findings[at], line: 1 });
    expect(outcome.ok).toBe(false);
    expect(text).toBe(edited);
  });

  test("同じ見た目の指摘に「この行の何番目か」を添える。保存される理由の文は変えない", async () => {
    text = "よい、よい、よい、よい\n良い朝だ。\n";
    const panel = newPanel();
    const issues = notationIssues(text);
    panel.showResults(work, issues, NOTATION);
    await settle();
    expect((await shown(panel)).map((item) => item.ordinalLabel)).toEqual([
      undefined, undefined, "（この行の3つめ）", "（この行の4つめ）",
    ]);
    const stored = await new FindingStore(work).load();
    expect(stored).toHaveLength(4);
    expect(stored.map(findingHeadline).slice(2)).toEqual([
      "「よい」→「良い」（この行の3つめ）", "「よい」→「良い」（この行の4つめ）",
    ]);
    for (const finding of stored) expect(finding.message).toBe(issues[0].reason);
  });

  test("開き直したとき：行が書き換わった指摘も消えずに並ぶ。1.17.1 までの言い切れない記録は並べて、当てない", async () => {
    text = body;
    const time = new Date().toISOString();
    const old = { time, file: "本文/003.txt", hintLine: 1, target: "よい", suggestion: "良い", before: "", after: "良い朝だ。", message: "表記ゆれ", category: "notation" as const, label: NOTATION };
    await new FindingStore(work).record([
      { ...old, id: "old2", original: "、よい、" },
      { ...old, id: "old3", original: "、よい、よい" },
      { ...old, id: "new3", original: "よい、よい、よい", targetOffset: 6 },
    ]);

    const panel = newPanel();
    await primeSavedFindings(work, panel);
    const row = (id: string) => itemsOf(panel).find((item) => item.findingId === id)!;
    await press(panel, "apply", row("old3").id);
    expect(row("old3").status).toBe("failed");
    expect(row("old3").statusDetail).toContain("どの語の指摘か決められない");
    expect(text).toBe(body);

    // 手で1字足してから開き直す
    text = body.replace("よい、よい、よい", "よい、よい、よいね");
    const reopened = newPanel();
    await primeSavedFindings(work, reopened);
    const changed = (await shown(reopened)).find((item) => item.findingId === "new3");
    expect(changed?.recheckNote).toContain("もう一度検知してください");
  });
});

describe("当てたあとに検知し直す", () => {
  const detect = (panel: ProposalPanel): void => {
    // 全部揃えたあとは、揺れが無いので何も届かない
    panel.showResults(work, text.includes("よい") ? notationIssues(text) : [], NOTATION);
  };
  const pendingOf = (panel: ProposalPanel) =>
    itemsOf(panel).filter((item) => item.status === "pending" || item.status === "failed");

  /** 行の中に残っている「よい」の数 */
  const left = (): number => text.split("\n")[0].split("よい").length - 1;

  test.each([2, 3, 4])("%iつ並ぶ行：どれを当ててから検知し直しても、残りが1件ずつ並び、全部当てられる", async (count) => {
    const problems: string[] = [];
    for (let picked = 1; picked < 1 << count; picked++) {
      files.clear();
      text = `${Array(count).fill("よい").join("、")}\n良い朝だ。\n`;
      const panel = newPanel();
      detect(panel);
      const rows = [...itemsOf(panel)];
      for (let at = 0; at < count; at++) if (picked & (1 << at)) await press(panel, "apply", rows[at].id);
      await settle();
      const name = `${count}つのうち${picked.toString(2)}`;
      detect(panel);
      await settle();
      if (pendingOf(panel).length !== left()) {
        problems.push(`${name}：残り${left()}に対して${pendingOf(panel).length}件`);
      }
      // 校正・メモパネル（置き場から読む側）でも同じ数
      const reopened = newPanel();
      await primeSavedFindings(work, reopened);
      if (itemsOf(reopened).length !== left()) {
        problems.push(`${name}：置き場からは残り${left()}に対して${itemsOf(reopened).length}件`);
      }
      const ids = itemsOf(panel).map((item) => item.id);
      if (new Set(ids).size !== ids.length) problems.push(`${name}：画面の番号が重なった`);
      for (const row of pendingOf(panel)) await press(panel, "apply", row.id);
      if (left() !== 0) {
        const why = itemsOf(panel).map((item) => item.statusDetail ?? item.status).join("・");
        problems.push(`${name}：当てきれず「${text.split("\n")[0]}」（${why}）`);
      }
    }
    expect(problems.length, problems.slice(0, 4).join(" ／ ")).toBe(0);
  });

  test("当て損ねた行は、検知し直した新しい指摘に替わる（古い理由のまま残らない）", async () => {
    text = "よい、よい\n良い朝だ。\n";
    const panel = newPanel();
    detect(panel);
    text = "よい、よいね\n良い朝だ。\n";
    await press(panel, "apply", itemsOf(panel)[0].id);
    expect(itemsOf(panel)[0].status).toBe("failed");
    detect(panel);
    expect(itemsOf(panel).map((item) => item.status)).toEqual(["pending", "pending"]);
    await press(panel, "apply", itemsOf(panel)[0].id);
    expect(text).toBe("良い、よいね\n良い朝だ。\n");
  });

  test("見送った行と同じ番号で、別の語の指摘が届いても落とさない。見送ったほうは戻さない", async () => {
    const both = "アリアとボブ";
    text = `${both}\n`;
    const mapping = [
      { from: "アリア", to: "ミナ", kind: "full" as const, enabled: true },
      { from: "ボブ", to: "ロブ", kind: "full" as const, enabled: true },
    ];
    const panel = newPanel();
    panel.showResults(work, renameIssuesOf(FILE_PATH, "c1", text, mapping), RENAME);
    await press(panel, "dismiss", itemsOf(panel)[0].id);
    panel.showResults(work, renameIssuesOf(FILE_PATH, "c1", text, [mapping[1]]), RENAME);
    expect(itemsOf(panel).filter((item) => item.status === "pending").map((item) => item.target)).toEqual(["ボブ"]);
    expect(itemsOf(panel).filter((item) => item.status === "dismissed").map((item) => item.target)).toEqual(["アリア"]);
    // 見送ったものがそのまま届いても、未処理へは戻さない
    panel.showResults(work, renameIssuesOf(FILE_PATH, "c1", text, [mapping[0]]), RENAME);
    expect(itemsOf(panel).filter((item) => item.target === "アリア").map((item) => item.status)).toEqual(["dismissed"]);
  });

  test("校正・メモパネルの［直す］で1つめを当て、検知し直して2つめを［直す］［戻す］しても、狙った所だけに効く", async () => {
    text = "よい、よい\n良い朝だ。\n";
    const panel = newPanel();
    detect(panel);
    await settle();
    const load = async () =>
      visibleFindings(await new FindingStore(work).load(), 3)
        .map((finding) => ({ ...finding, line: finding.hintLine }));
    await applyFindingFromMemo(work, panel, (await load())[0]);
    expect(text).toBe("良い、よい\n良い朝だ。\n");
    detect(panel);
    await settle();
    const [fresh, ...rest] = await load();
    expect(rest).toEqual([]);
    expect(await applyFindingFromMemo(work, panel, fresh)).toMatchObject({ ok: true });
    expect(text).toBe("良い、良い\n良い朝だ。\n");
    expect(await undoFindingFromMemo(work, panel, fresh)).toMatchObject({ ok: true });
    expect(text).toBe("良い、よい\n良い朝だ。\n");
  });
});

describe("同じ番号の行が提案パネルに2つあるときの、校正・メモパネルの［直す］［戻す］", () => {
  /** 校正・メモパネルが並べる形（置き場を読み、いまの本文で位置を決める） */
  async function memoList() {
    const findings = visibleFindings(await new FindingStore(work).load(), 3);
    return locateFindingsCarrying(
      findings,
      new Map(findings.map((finding) => [finding.file, text])),
      sessionLineEdits,
      () => FILE_PATH
    );
  }

  test.each([2, 3, 4])("%iつ並ぶ行：当てる→検知し直す→戻す、のあとも、並んでいる指摘の指す所だけが替わり、そこだけが戻る", async (count) => {
    const problems: string[] = [];
    let tried = 0;
    let done = 0;
    for (const between of ["。", "、", "と", "。ああ、"]) {
      for (let first = 0; first < count; first++) {
        for (let pick = 0; pick < count; pick++) {
          files.clear();
          text = `${Array(count).fill("よい").join(between)}${between}\n良い朝だ。\n`;
          const panel = newPanel();
          const detect = async () => {
            panel.showResults(work, notationIssues(text), NOTATION);
            for (let round = 0; round < 30; round++) await new Promise((resolve) => setImmediate(resolve));
          };
          await detect();
          const row = itemsOf(panel)[first];
          await press(panel, "apply", row.id);
          await detect();
          await press(panel, "undo", row.id);
          const finding = (await memoList())[pick];
          if (!finding) continue;
          const before = text;
          const aimed = applyFindingToText(text, finding);
          const expected = aimed.kind === "applied" ? aimed.text : before;
          tried += 1;
          const name = `「${between}」${first + 1}つめを当てて戻し、${pick + 1}件めを直す`;
          const outcome = await applyFindingFromMemo(work, panel, finding);
          if (text !== (outcome.ok ? expected : before)) problems.push(`${name}：「${text.split("\n")[0]}」`);
          if (!outcome.ok) {
            if (!outcome.reason) problems.push(`${name}：理由なし`);
            continue;
          }
          done += 1;
          await undoFindingFromMemo(work, panel, finding);
          if (text !== before) problems.push(`${name}→戻す：「${text.split("\n")[0]}」`);
        }
      }
    }
    expect(problems.length, `${tried}とおり中${problems.length}（当たった${done}）：${problems.slice(0, 4).join(" ／ ")}`).toBe(0);
    expect(done).toBe(tried);
  });
});

describe("当てたあとに手で直した行の［戻す］", () => {
  async function applied(body: string): Promise<{ panel: ProposalPanel; row: ProposalViewItem }> {
    text = body;
    const panel = newPanel();
    panel.showResults(work, notationIssues(body), NOTATION);
    const row = itemsOf(panel)[0];
    await press(panel, "apply", row.id);
    return { panel, row };
  }

  test("当てた語を作者が消していたら、隣の同じ語を戻さない", async () => {
    const { panel, row } = await applied("よい朝。良い夜。\n良い朝だ。\n");
    expect(text).toBe("良い朝。良い夜。\n良い朝だ。\n");
    text = "良い夜。\n良い朝だ。\n";
    await press(panel, "undo", row.id);
    expect(text).toBe("良い夜。\n良い朝だ。\n");
    expect(row.status).toBe("applied");
    expect(row.statusDetail).toContain("戻せませんでした");
  });

  test("上に行が足されて別の行が来ていたら、その行の同じ語を戻さない", async () => {
    const { panel, row } = await applied("よい朝。\n良い夜。\n");
    text = "良い夢。\n良い朝。\n良い夜。\n";
    await press(panel, "undo", row.id);
    expect(text).toBe("良い夢。\n良い朝。\n良い夜。\n");
  });

  test("行のほかの所を直しただけなら戻せる。同じ行のほかの指摘を当てたあとでも", async () => {
    const { panel, row } = await applied("よい朝。よい昼。\n良い朝だ。\n");
    text = "とても良い朝。よい昼。\n良い朝だ。\n";
    await press(panel, "undo", row.id);
    expect(text).toBe("とてもよい朝。よい昼。\n良い朝だ。\n");
  });
});
