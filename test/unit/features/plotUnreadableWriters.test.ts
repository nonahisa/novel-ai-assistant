import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { window, workspace } from "../support/vscodeStub";
import { heldByOtherApp, realDiskFs, type RealDiskHooks } from "../support/realDiskFs";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorkEntry } from "../../../src/models/types";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * **「どの節が空いているか」を見てから plot.md に書く道**が、1回読めなかっただけで
 * 作者の節を置き換えないこと（本物のディスク）。
 *
 * どれも `readPlotText`（読めなければ空文字）で読んでいたので、読めなかった回は
 * すべての節が空いていることになり、作者の文を確かめずに書き換えていた。
 */

vi.mock("../../../src/features/formatFitPrompt", () => ({ confirmFormatFit: async () => true }));
vi.mock("../../../src/features/aiConnectivity", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  confirmProviderReachable: async () => true,
}));
vi.mock("../../../src/views/notify", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  confirmRun: async () => true,
}));
const ai = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../../../src/ai/registry", () => ({
  ensureConfigured: async () => ({
    model: "gemma4:26b",
    provider: {
      id: "ollama",
      displayName: "Ollama",
      isPaid: false,
      generate: async () => {
        ai.calls += 1;
        return { text: JSON.stringify({ logline: "AIのログライン", theme: "AIのテーマ" }) };
      },
    },
  }),
}));

const { setOneStepReplaceForTests } = await import("../../../src/core/atomicWrite");
const { generatePlot } = await import("../../../src/features/generatePlot");
const { WorkChatPanel } = await import("../../../src/features/workChatPanel");
const { openPlotMode } = await import("../../../src/features/plotModePanel");

const AUTHOR = "作者が書いた、裏方の仕事の話";
const PLOT = `# 鉛の海\n\n## テーマ\n${AUTHOR}\n`;

let folder = "";
let plotFile = "";
let work: WorkEntry;
let hooks: RealDiskHooks;
let notices: string[];
const original = {
  fs: workspace.fs,
  warning: window.showWarningMessage,
  error: window.showErrorMessage,
  webview: window.createWebviewPanel,
};

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "plotWrite_"));
  plotFile = join(folder, "設定", "plot.md");
  await mkdir(join(folder, "設定"), { recursive: true });
  await mkdir(join(folder, "本文"), { recursive: true });
  await writeFile(plotFile, PLOT);
  work = { id: `w-${basename(folder)}`, title: "鉛の海", folderPath: folder, registeredAt: "2026-12-24T00:00:00.000Z" };
  hooks = {};
  workspace.fs = realDiskFs(hooks);
  // 製品と同じ1手の置き換えで流す（下ごしらえは2手に固定している）
  setOneStepReplaceForTests(undefined);
  workspace.textDocuments.length = 0;
  notices = [];
  const keep = (async (message: string) => {
    notices.push(message);
    return undefined;
  }) as unknown as typeof window.showWarningMessage;
  window.showWarningMessage = keep;
  window.showErrorMessage = keep;
  ai.calls = 0;
});

afterEach(async () => {
  setOneStepReplaceForTests(false);
  workspace.fs = original.fs;
  window.showWarningMessage = original.warning;
  window.showErrorMessage = original.error;
  window.createWebviewPanel = original.webview;
  await removeTempFolderAsync(folder);
});

function holdPlot(times: number): void {
  let left = times;
  hooks.readFile = (file) => {
    if (basename(file) === "plot.md" && left > 0) {
      left -= 1;
      throw heldByOtherApp(file);
    }
  };
}

describe("プロットの逆算（generatePlot）", () => {
  beforeEach(async () => {
    await writeFile(join(folder, "本文", "第1話.txt"), "灯は配線をたどった。\n");
    await writeFile(
      join(folder, "設定", "chapter_synopses.json"),
      JSON.stringify({
        schemaVersion: "0.1",
        episodes: [{ chapter: 1, fileName: "第1話.txt", synopsis: "灯が配線をたどる" }],
      })
    );
  });

  test("一瞬だけ読めなくても、作者の書いた節を「空いている」と数えない", async () => {
    holdPlot(1);
    await generatePlot(work, {} as AIRegistry);
    expect(ai.calls).toBe(1);
    const after = await readFile(plotFile, "utf8");
    expect(after).toContain(AUTHOR);
    expect(after).toContain("AIのログライン");
  });

  test("読めないままなら、AIを呼ぶ前に止めて知らせる", async () => {
    holdPlot(Infinity);
    await generatePlot(work, {} as AIRegistry);
    expect(ai.calls).toBe(0);
    expect(notices.join("\n")).toContain("プロット（plot.md）を読み込めないため");
    expect(await readFile(plotFile, "utf8")).toBe(PLOT);
  });
});

describe("相談の「対話でプロットを作る」の書き込み", () => {
  /** 画面なしで、問答の書き込みだけを呼ぶ */
  async function write(): Promise<string[]> {
    const posted: string[] = [];
    const panel = new WorkChatPanel(
      { list: () => [work] } as never,
      { onDidChangeSelection: () => ({ dispose: () => undefined }), resolve: () => undefined } as never,
      { run: async () => undefined } as never
    );
    const inside = panel as unknown as {
      postAll: (message: { message?: string }) => void;
      writePlotSections: (dialogue: unknown, contents: ReadonlyMap<string, string>, note: string) => Promise<void>;
    };
    inside.postAll = (message) => {
      if (message.message) posted.push(message.message);
    };
    await inside.writePlotSections(
      { work, written: new Map(), decisions: [], asked: [] },
      new Map([["theme", "問答で決まったテーマ"]]),
      "決まったこと"
    );
    return posted;
  }

  test("一瞬だけ読めなくても、作者の書いた項目は上書きしない", async () => {
    holdPlot(1);
    const posted = await write();
    expect(await readFile(plotFile, "utf8")).toBe(PLOT);
    expect(posted.join("\n")).toContain("上書きしませんでした");
  });

  test("読めないままなら書かずに、決まったことの中身ごと知らせる", async () => {
    holdPlot(Infinity);
    const posted = await write();
    expect(await readFile(plotFile, "utf8")).toBe(PLOT);
    expect(posted.join("\n")).toContain("プロット（plot.md）を読み込めないため");
    // 決まったことを黙って捨てない
    expect(posted.join("\n")).toContain("問答で決まったテーマ");
  });
});

describe("プロットモードで見出しを足す", () => {
  async function openPanel(): Promise<(message: unknown) => Promise<void>> {
    let handler: ((message: unknown) => void) | undefined;
    window.createWebviewPanel = (() => ({
      webview: {
        html: "",
        cspSource: "vscode-webview:",
        onDidReceiveMessage: (listener: (message: unknown) => void) => {
          handler = listener;
          return { dispose: () => undefined };
        },
        postMessage: async () => true,
      },
      onDidDispose: () => ({ dispose: () => undefined }),
      onDidChangeViewState: () => ({ dispose: () => undefined }),
      reveal: () => undefined,
      dispose: () => undefined,
    })) as unknown as typeof window.createWebviewPanel;
    await openPlotMode({ subscriptions: [] } as never, work);
    return async (message) => {
      handler?.(message);
      // 書き終わりを待つ（見出しが入るか、断りが出るまで）
      for (let i = 0; i < 100; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        // 1手の置き換えなので、書いている間も「無い」瞬間は無い（在れば、ここで落ちる）
        if (notices.length > 0 || (await readFile(plotFile, "utf8")) !== PLOT) return;
      }
    };
  }

  test("一瞬だけ読めなくても、作者の節を残して見出しだけを足す", async () => {
    const send = await openPanel();
    holdPlot(1);
    await send({ type: "addSection", key: "logline" });
    const after = await readFile(plotFile, "utf8");
    expect(after).toContain(AUTHOR);
    expect(after).toContain("## ログライン");
  });

  test("読めないままなら、書かずに知らせる", async () => {
    const send = await openPanel();
    holdPlot(Infinity);
    await send({ type: "addSection", key: "logline" });
    expect(await readFile(plotFile, "utf8")).toBe(PLOT);
    expect(notices.join("\n")).toContain("プロット（plot.md）を読み込めないため");
  });
});
