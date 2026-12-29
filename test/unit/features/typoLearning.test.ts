import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 誤字脱字の学習用データが、提案パネルの［適用］［無視］［戻す］で貯まる（設計書6.8.22）。
 * 本物の提案パネルを通し、置き場は一時フォルダーに置く
 */

/** 偽の本文。書き込みのたびに置き換わる */
let text = "";
/** 偽のディスク（`findings.jsonl` と `ai-verdicts.jsonl` はここに溜まる） */
const files = new Map<string, Uint8Array>();

const shared = vi.hoisted(() => ({ on: true, editor: false, agree: true, asked: [] as string[], pick: "", focused: true }));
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
      get state() {
        return { focused: shared.focused };
      },
      createOutputChannel: () => ({
        appendLine: noop,
        show: noop,
        dispose: noop,
      }),
    },
    workspace: {
      getConfiguration: () => ({
        get: (k: string, d?: unknown) => (k === "typoLearning.collect" ? shared.on : d),
        update: async (_k: string, value: boolean) => void (shared.on = value),
      }),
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
    ConfigurationTarget: { Global: 1 },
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
  isEditorMode: () => shared.editor,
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

vi.mock("../../../src/views/notify", async (original) => ({
  ...(await original<object>()),
  confirmRun: async (message: string) => {
    shared.asked.push(message);
    return shared.agree;
  },
  notifyDone: () => undefined,
}));
vi.mock("../../../src/views/pickerFocus", async (original) => ({
  ...(await original<object>()),
  showQuickPickKeepingFocus: async (items: Array<{ label: string }>, options: { placeHolder: string }) => {
    shared.asked.push(options.placeHolder);
    return items.find((item) => item.label.includes(shared.pick));
  },
}));

import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { parseTypoLearning } from "../../../src/core/typoLearning";
import {
  configureTypoLearning,
  manageTypoLearning,
  reconcileTypoLearningConsent,
} from "../../../src/features/typoLearning";
import { ProposalPanel, type ProposalViewItem } from "../../../src/features/proposalPanel";
import {
  applyFindingFromMemo,
  undoFindingFromMemo,
} from "../../../src/features/primeFindings";
import { FindingStore } from "../../../src/features/findingStore";
import { findingId, type Finding } from "../../../src/models/finding";
import type { WorkEntry } from "../../../src/models/types";

const work: WorkEntry = {
  id: "w1",
  title: "いじめられっ子",
  folderPath: "C:/小説/いじめられっ子",
  registeredAt: "2026-10-03T00:00:00.000Z",
};

const FILE = "本文/003.txt";
const FILE_PATH = "C:/小説/いじめられっ子/本文/003.txt";
const original = "　彼は走つた。\n　夜が明けた。\n";

/** 置き場に残っている誤字脱字の1件（校正・メモパネルが並べる形） */
function typoFinding(): Finding & { line: number; filePath: string } {
  return {
    id: findingId(FILE, "　彼は走つた。", "走つた", "走った", "typo", "誤字脱字"),
    time: new Date().toISOString(),
    file: FILE,
    hintLine: 1,
    original: "　彼は走つた。",
    target: "走つた",
    suggestion: "走った",
    before: "",
    after: "",
    message: "促音の誤り",
    category: "typo",
    label: "誤字脱字",
    // 採った数を、出したモデルへ数えるため（6.49.7）
    producer: { providerId: "ollama", model: "gemma4:e4b" },
    line: 1,
    filePath: FILE_PATH,
  };
}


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

/** その分類の行（表示中でなくても、作品の置き場から引く） */
function rowsOf(panel: ProposalPanel, category: string): ProposalViewItem[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const internal = panel as any;
  if (internal.category === category) return internal.items as ProposalViewItem[];
  for (const entry of internal.buckets.values()) {
    const bucket = entry.categories.get(category);
    if (bucket) return bucket.items as ProposalViewItem[];
  }
  return [];
}


async function settle(): Promise<void> {
  for (let round = 0; round < 20; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

let root = "";
const pairsPath = () => nodePath.join(root, "typo-learning", "pairs.jsonl");
const rows = () => (fs.existsSync(pairsPath()) ? parseTypoLearning(fs.readFileSync(pairsPath(), "utf8")) : []);
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

beforeEach(async () => {
  text = original;
  files.clear();
  notified.length = 0;
  writes.count = 0;
  Object.assign(shared, { on: true, editor: false, agree: true, pick: "", focused: true });
  shared.asked.length = 0;
  root = fs.mkdtempSync(nodePath.join(os.tmpdir(), "typo-learning-"));
  configureTypoLearning(root);
  await reconcileTypoLearningConsent();
  // 置き場には、検知が残した指摘が1件ある
  const { line: _line, filePath: _filePath, ...stored } = typoFinding();
  await new FindingStore(work).record([stored]);
});

async function dismissInPanel(panel: ProposalPanel): Promise<void> {
  panel.showResults(work, [
    {
      filePath: FILE_PATH, chunkHash: "h1", line: 1, original: "　彼は走つた。", target: "走つた",
      suggestion: "走った", reason: "促音の誤り", confidence: "high",
    },
  ]);
  await settle();
  const [row] = rowsOf(panel, "誤字脱字");
  // 製品では、届いたときに割り当てのモデルが付く（`stampProducer`）
  row.producedBy = { providerId: "ollama", model: "gemma4:e4b" };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (panel as any).handleMessage({ type: "dismiss", id: row.id });
  await settle();
}

describe("貯める", () => {
  test("［適用］した直す前後の字と前後の文を、出したモデルと一緒に残す。題名とファイル名は残さない", async () => {
    await applyFindingFromMemo(work, newPanel(), typoFinding());
    expect(rows()).toEqual([
      expect.objectContaining({
        kind: "pair", origin: "ai", decision: "applied", workId: "w1",
        providerId: "ollama", model: "gemma4:e4b", target: "走つた", suggestion: "走った",
        paragraph: "　彼は走つた。", at: 3, before: "", after: "　夜が明けた。",
      }),
    ]);
    const body = fs.readFileSync(pairsPath(), "utf8");
    expect(body).not.toContain(work.title);
    expect(body).not.toContain("003");
    // 作品フォルダーの側に書いた物に、置き場の名前も貯めた形も出てこない
    for (const [name, bytes] of files) {
      expect(name).not.toContain("typo-learning");
      expect(new TextDecoder().decode(bytes)).not.toContain("paragraph");
    }
  });

  test("［戻す］で打ち消しの行が足され、件数から引かれる。止めたあとでも打ち消す", async () => {
    const panel = newPanel();
    await applyFindingFromMemo(work, panel, typoFinding());
    shared.on = false;
    const outcome = await undoFindingFromMemo(work, panel, typoFinding());
    expect(outcome).toEqual({ ok: true });
    expect(rows().map((row) => row.kind)).toEqual(["pair", "undo"]);
    await manageTypoLearning();
    expect(shared.asked.join("\n")).toContain("適用 0件・無視 0件");
  });

  test("［無視］した指摘も、直し案と一緒に残す", async () => {
    await dismissInPanel(newPanel());
    expect(text).toBe(original);
    expect(rows()).toEqual([
      expect.objectContaining({ decision: "dismissed", target: "走つた", suggestion: "走った", at: 3 }),
    ]);
  });

  test.each<[string, () => void]>([
    ["設定がオフ", () => void (shared.on = false)],
    ["編集者モード", () => void (shared.editor = true)],
    ["［貯める］を押していない", () => fs.rmSync(nodePath.join(root, "typo-learning", "consent.json"))],
  ])("%s なら1件も残さない", async (_, change) => {
    change();
    await applyFindingFromMemo(work, newPanel(), typoFinding());
    await dismissInPanel(newPanel());
    expect(rows()).toEqual([]);
  });

  test("置き場に書けなくても、適用は済む", async () => {
    fs.mkdirSync(pairsPath(), { recursive: true });
    expect(await applyFindingFromMemo(work, newPanel(), typoFinding())).toEqual({ ok: true });
    expect(text).toContain("走った");
  });
});

describe("確認の窓とメニュー", () => {
  const consent = () => fs.existsSync(nodePath.join(root, "typo-learning", "consent.json"));

  test("設定から直にオンにしても訊き、［やめる］ならオフへ戻す。オフにすると、次にまた訊く", async () => {
    expect(shared.asked[0]).toContain("GitHub・Google ドライブ・編集部には送りません");
    shared.on = false;
    await reconcileTypoLearningConsent();
    expect(consent()).toBe(false);
    Object.assign(shared, { on: true, agree: false });
    await reconcileTypoLearningConsent();
    expect(shared.asked).toHaveLength(2);
    expect(shared.on).toBe(false);
    expect(consent()).toBe(false);
  });

  test("前に出ていない窓では訊かない（押すまで残さない）", async () => {
    shared.on = false;
    await reconcileTypoLearningConsent();
    Object.assign(shared, { on: true, focused: false });
    await reconcileTypoLearningConsent();
    expect(shared.asked).toHaveLength(1);
    expect(consent()).toBe(false);
  });

  test("［記録の停止］は貯めた分を残し、［すべて削除］は確かめてから消す", async () => {
    await applyFindingFromMemo(work, newPanel(), typoFinding());
    shared.pick = "記録の停止";
    await manageTypoLearning();
    expect(shared.on).toBe(false);
    expect(consent()).toBe(false);
    expect(rows()).toHaveLength(1);
    Object.assign(shared, { pick: "すべて削除", agree: false });
    await manageTypoLearning();
    expect(rows()).toHaveLength(1);
    shared.agree = true;
    await manageTypoLearning();
    expect(fs.existsSync(pairsPath())).toBe(false);
  });
});
