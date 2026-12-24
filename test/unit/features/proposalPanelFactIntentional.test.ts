import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 事実の照合の［これは意図的］（設計書6.88.8）。
 *
 * 本物のパネルで押し、**ボタンが実際に書くもの**（容認リストの1件と、置き場の判断の行）を
 * 見る。片方だけを手で仕込んだ試験では、押したあとに置き場の番号が同じ行の別の
 * 食い違いまで隠す形を見落とす（番号は引用だけから作る）。本文は作り物。
 */

const FILE_NAME = "003.txt";
let text = "";
/** 偽のディスク（容認リストと `findings.jsonl`） */
const files = vi.hoisted(() => new Map<string, Uint8Array>());
/** 容認リストの書き込みを失敗させるか */
const broken = vi.hoisted(() => ({ rename: false }));
const shown = vi.hoisted(() => ({ errors: [] as string[] }));

vi.mock("vscode", async () => {
  const stub = await vi.importActual<typeof import("../support/vscodeStub")>(
    "../support/vscodeStub"
  );
  const { memoryFs } = await vi.importActual<typeof import("../support/memoryDisk")>(
    "../support/memoryDisk"
  );
  const fs = memoryFs(files);
  const noop = () => undefined;
  return {
    ...stub,
    workspace: { ...stub.workspace, fs, textDocuments: [] },
    commands: { executeCommand: async () => undefined },
    window: {
      showWarningMessage: async () => undefined,
      showInformationMessage: async () => undefined,
      showErrorMessage: async (message: string) => {
        shown.errors.push(message);
      },
      setStatusBarMessage: () => ({ dispose: noop }),
      visibleTextEditors: [],
      createOutputChannel: () => ({ appendLine: noop, show: noop, dispose: noop }),
    },
  };
});

vi.mock("../../../src/core/textFile", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readTextFile: vi.fn(async () => ({ text, hash: "h", encoding: "utf8", eol: "\n", bom: false })),
}));

vi.mock("../../../src/core/actorContext", () => ({
  isEditorMode: () => false,
  manualActor: () => "author",
  recordEdit: vi.fn(async () => undefined),
}));

vi.mock("../../../src/features/sceneMemoPanel", () => ({
  refreshSceneMemoFindings: vi.fn(async () => undefined),
}));

vi.mock("../../../src/core/atomicWrite", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../src/core/atomicWrite")>();
  return {
    ...original,
    atomicWriteFile: async (...args: Parameters<typeof original.atomicWriteFile>) => {
      if (broken.rename) throw new Error("書き込めません");
      return original.atomicWriteFile(...args);
    },
    // 在るファイルの書き換えは、置き場に共通のこちらの口を通る
    replaceKeepingRecovery: async (...args: Parameters<typeof original.replaceKeepingRecovery>) => {
      if (broken.rename) throw new original.KeepingReplaceError("書き込めません", "placing");
      return original.replaceKeepingRecovery(...args);
    },
  };
});

import { ProposalPanel } from "../../../src/features/proposalPanel";
import type { ContradictionViewItem } from "../../../src/features/proposalPanel";
import { FindingStore } from "../../../src/features/findingStore";
import { primeSavedFindings } from "../../../src/features/primeFindings";
import { AllowedFactContradictionStore } from "../../../src/core/allowedFactContradictionStore";
import { factContradictionFindingId } from "../../../src/core/findingSource";
import { FACT_CONTRADICTION_CATEGORY } from "../../../src/core/factContradiction";
import type { WorkEntry } from "../../../src/models/types";
import { absPath } from "../support/osPath";

const work: WorkEntry = {
  id: "w1",
  title: "灯台の話",
  folderPath: absPath("小説", "灯台の話"),
  registeredAt: "2026-12-10T00:00:00.000Z",
};
const FILE = absPath("小説", "灯台の話", "本文", FILE_NAME);
const EXCERPT = "　十六歳のミナは黒髪をなびかせた。";

function issueOf(predicate: string, before: string, after: string) {
  const fingerprint = `fp-${predicate}`;
  return {
    filePath: FILE,
    line: 2,
    chunkHash: fingerprint,
    excerpt: EXCERPT,
    category: "設定",
    settingSays: `第1話：${predicate}＝${before}`,
    textSays: `第3話：${predicate}＝${after}`,
    note: "",
    confidence: "high" as const,
    fact: {
      key: fingerprint,
      scope: "value" as const,
      type: "設定",
      subject: "ミナ",
      predicate,
      before,
      after,
      beforeChapter: 1,
      afterChapter: 3,
    },
  };
}
const hair = issueOf("髪の色", "銀髪", "黒髪");
/** **同じ行**から出た別の食い違い */
const age = issueOf("年齢", "二十歳", "十六歳");

const posted: Array<{ type: string; items?: Array<Record<string, unknown>> }> = [];

function newPanel(): ProposalPanel {
  const registry = {
    resolve: () => ({
      provider: { id: "ollama", isPaid: false, generate: vi.fn() },
      model: "gemma4:e4b",
    }),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const panel = new ProposalPanel(registry as any);
  panel.resolveWebviewView({
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: (message: { type: string }) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    },
    onDidDispose: () => ({ dispose: () => undefined }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  return panel;
}

const rowOf = (panel: ProposalPanel, predicate: string): ContradictionViewItem => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (panel as any).contradictions as ContradictionViewItem[];
  const row = rows.find((item) => item.fact?.predicate === predicate);
  if (!row) throw new Error(`行が無い: ${predicate}`);
  return row;
};
const press = async (panel: ProposalPanel, type: string, id: string): Promise<void> => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (panel as any).handleMessage({ type, id });
  await settle();
};
async function settle(): Promise<void> {
  for (let round = 0; round < 60; round++) await new Promise((done) => setImmediate(done));
}
const allowedNow = async (): Promise<string[]> =>
  (await new AllowedFactContradictionStore(work).load()).entries.map((entry) => entry.key);
const lastItems = () =>
  [...posted].reverse().find((message) => message.type === "issues")?.items ?? [];
/** 校正・メモパネルに並ぶ（未処理の）指摘の項目 */
const pendingInStore = async (): Promise<Array<string | undefined>> =>
  (await new FindingStore(work).load())
    .filter((finding) => finding.status === "pending")
    .map((finding) => finding.fact?.predicate);

beforeEach(() => {
  text = `　夜の港は静かだった。\n${EXCERPT}\n　波の音だけが聞こえた。\n`;
  files.clear();
  posted.length = 0;
  shown.errors.length = 0;
  broken.rename = false;
});

describe("［これは意図的］を押す", () => {
  test("容認リストに指紋と中身が入り、行は灰色の「意図的」で残って残りから外れる", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [hair]);
    await settle();
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);

    const [entry] = (await new AllowedFactContradictionStore(work).load()).entries;
    expect(entry).toMatchObject(hair.fact);
    expect(entry.decidedAt).toMatch(/^\d{4}-/);
    expect(rowOf(panel, "髪の色").status).toBe("dismissed");
    expect(lastItems()[0]).toMatchObject({ fixedMark: "intentional" });
    expect(panel.remainingIn(work, FACT_CONTRADICTION_CATEGORY)).toBe(0);
    // 校正・メモパネルからも下がる
    expect(await pendingInStore()).toEqual([]);
  });

  test("置き場の判断は、次の実行の番号での抑えに数えない（同じ行の別の食い違いを隠さない）", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [hair]);
    await settle();
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);

    // 2つは同じ行なので、置き場の番号は同じ
    expect(factContradictionFindingId(work.folderPath, age)).toBe(
      factContradictionFindingId(work.folderPath, hair)
    );
    expect(await new FindingStore(work).dismissedIds()).toEqual(new Set());

    // 次の実行で、同じ行の別の食い違いが届く：提案パネルにも校正・メモパネルにも並ぶ
    panel.showFactContradictions(work, [age]);
    await settle();
    expect(rowOf(panel, "年齢").status).toBe("pending");
    expect(await pendingInStore()).toEqual(["年齢"]);
  });

  test("同じ行に2つ並んでいるとき、片方だけが片付き、もう片方は両方の画面に残る", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [age, hair]);
    await settle();
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);

    expect(await allowedNow()).toEqual(["fp-髪の色"]);
    expect(rowOf(panel, "年齢").status).toBe("pending");
    expect(await pendingInStore()).toEqual(["年齢"]);
  });

  test("書けなければ理由を出し、指摘は未処理のまま残す", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [hair]);
    await settle();
    broken.rename = true;
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);

    expect(shown.errors.join("")).toContain("allowed_fact_contradictions.json");
    expect(rowOf(panel, "髪の色")).toMatchObject({ status: "pending", busy: false });
  });

  test("食い違いの中身を持たない行では何もしない", async () => {
    const panel = newPanel();
    const { fact: _fact, ...withoutFact } = hair;
    panel.showFactContradictions(work, [withoutFact]);
    await settle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [row] = (panel as any).contradictions as ContradictionViewItem[];
    await press(panel, "markIntentional", row.id);

    expect(row.status).toBe("pending");
    expect(await allowedNow()).toEqual([]);
  });
});

/**
 * 同じ行の別の食い違いは置き場の番号が同じで、効くのは最後の1行だけである。
 * 意図的の登録・取り消しの行を上から足すと、もう片方の［見送る］が消えていた
 */
describe("同じ行の別の指摘の［見送る］を打ち消さない", () => {
  const dismissed = async () => [...(await new FindingStore(work).dismissedIds())];
  const lineId = () => factContradictionFindingId(work.folderPath, age);

  test("片方を見送ったあとで、もう片方を意図的にする", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [age, hair]);
    await settle();
    await press(panel, "dismiss", rowOf(panel, "年齢").id);
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);

    expect(await dismissed()).toEqual([lineId()]);
    expect(rowOf(panel, "髪の色").intentional).toBe(true);
  });

  test("意図的にしたあとで、もう片方を見送り、意図的を戻す", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [age, hair]);
    await settle();
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);
    await press(panel, "dismiss", rowOf(panel, "年齢").id);
    await press(panel, "unmarkFixed", rowOf(panel, "髪の色").id);

    expect(await dismissed()).toEqual([lineId()]);
    expect(await allowedNow()).toEqual([]);
    expect(rowOf(panel, "髪の色").status).toBe("pending");
  });
});

describe("取り消す", () => {
  test("［元に戻す］で容認リストからも外れ、両方の画面で未処理へ戻る", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [hair]);
    await settle();
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);
    await press(panel, "unmarkFixed", rowOf(panel, "髪の色").id);

    expect(await allowedNow()).toEqual([]);
    expect(rowOf(panel, "髪の色").status).toBe("pending");
    expect(await pendingInStore()).toEqual(["髪の色"]);
  });

  test("同じ行の2つを両方登録して片方だけ戻すと、戻したほうが校正・メモパネルに並ぶ", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [age, hair]);
    await settle();
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);
    await press(panel, "markIntentional", rowOf(panel, "年齢").id);
    expect(await pendingInStore()).toEqual([]);
    await press(panel, "unmarkFixed", rowOf(panel, "髪の色").id);

    expect(await allowedNow()).toEqual(["fp-年齢"]);
    expect(await pendingInStore()).toEqual(["髪の色"]);
  });

  test("外せなければ灰色のまま（画面だけ戻さない）", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [hair]);
    await settle();
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);
    broken.rename = true;
    await press(panel, "unmarkFixed", rowOf(panel, "髪の色").id);

    expect(rowOf(panel, "髪の色").intentional).toBe(true);
    expect(shown.errors).not.toEqual([]);
  });

  test("「指摘対象外管理」で外したものがまた挙がったら、灰色の行も未処理へ戻る", async () => {
    const panel = newPanel();
    panel.showFactContradictions(work, [hair]);
    await settle();
    await press(panel, "markIntentional", rowOf(panel, "髪の色").id);
    await new AllowedFactContradictionStore(work).remove("fp-髪の色");

    panel.showFactContradictions(work, [hair]);
    await settle();
    expect(rowOf(panel, "髪の色").status).toBe("pending");
    expect(await pendingInStore()).toEqual(["髪の色"]);
  });
});

test("開き直して置き場から戻した行でも押せる", async () => {
  const first = newPanel();
  first.showFactContradictions(work, [hair]);
  await settle();

  const reopened = newPanel();
  expect(await primeSavedFindings(work, reopened)).toBe(1);
  await press(reopened, "markIntentional", rowOf(reopened, "髪の色").id);

  expect(await allowedNow()).toEqual(["fp-髪の色"]);
  expect(await pendingInStore()).toEqual([]);
});

test("校正・メモパネルから押しても、提案パネルの同じ行が片付く", async () => {
  const panel = newPanel();
  panel.showFactContradictions(work, [hair]);
  await settle();
  const [finding] = await new FindingStore(work).load();

  const outcome = await panel.markIntentional(work, {
    fact: finding.fact!,
    filePath: FILE,
    line: finding.hintLine,
    excerpt: finding.original,
    findingId: finding.id,
  });

  expect(outcome.ok).toBe(true);
  expect(rowOf(panel, "髪の色").intentional).toBe(true);
  expect(await pendingInStore()).toEqual([]);
});
