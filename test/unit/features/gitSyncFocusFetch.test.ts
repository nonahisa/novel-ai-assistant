import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import type { GitSyncStatus } from "../../../src/core/git";
import type { WorkEntry } from "../../../src/models/types";
import { absPath } from "../support/osPath";

/**
 * 窓に焦点が戻ったときの自動取得（設計書5.5。作者の依頼 2026-11-30「拡張機能版も同じ
 * 動作が可能にしてください」。モバイル版とそろえた）。
 *
 * 取りに行くだけで取り込まない。いまの自動取得の間引き（設定・間隔）をそのまま通し、
 * 書庫は置き場ごとに1回。編集者モード・ブラウザ版・設定 off・取り込みの最中は何もしない。
 */

vi.mock("../../../src/core/workFolderPresence", () => ({
  isWorkFolderPresent: async () => true,
  findMissingWorks: async () => [],
}));

vi.mock("../../../src/core/logger", () => ({
  logFailure: vi.fn(),
  logStep: vi.fn(),
  logLine: vi.fn(),
  useLogFile: vi.fn(),
  showLog: vi.fn(),
}));

let processes = true;
vi.mock("../../../src/core/runtime", async (original) => ({
  ...(await original<typeof import("../../../src/core/runtime")>()),
  canRunProcesses: () => processes,
}));

let editorMode = false;
vi.mock("../../../src/core/actorContext", async (original) => ({
  ...(await original<typeof import("../../../src/core/actorContext")>()),
  isEditorMode: () => editorMode,
}));

const readSyncStatus = vi.fn<(cwd: string) => Promise<GitSyncStatus>>();
/** 取りに行った作品フォルダー */
const fetched: string[] = [];
let fetchGate: Promise<void> | undefined;
vi.mock("../../../src/core/git", async (original) => ({
  ...(await original<typeof import("../../../src/core/git")>()),
  readSyncStatus: (cwd: string) => readSyncStatus(cwd),
  fetchRemote: async (cwd: string) => {
    fetched.push(cwd);
    if (fetchGate) await fetchGate;
    return { ok: true };
  },
  headCommit: async () => undefined,
}));

const { GitSyncMonitor } = await import("../../../src/features/gitSync");

const ROOT = absPath("novels", "library");
function work(id: string, folderPath: string): WorkEntry {
  return { id, title: id, folderPath, registeredAt: "2026-11-30T00:00:00.000Z" };
}
const A = work("a", absPath("novels", "library", "a"));
const B = work("b", absPath("novels", "library", "b"));
const SOLO = work("solo", absPath("novels", "solo"));
const PLAIN = work("plain", absPath("novels", "plain"));

function tracked(root: string): GitSyncStatus {
  return {
    kind: "tracked",
    root,
    branch: "main",
    upstream: "origin/main",
    behind: 0,
    ahead: 0,
    behindHere: 0,
    aheadHere: 0,
    dirty: 0,
    dirtyHere: 0,
    unmerged: 0,
  };
}

function statusFor(cwd: string): GitSyncStatus {
  if (cwd === PLAIN.folderPath) return { kind: "not_a_repo" };
  if (cwd === SOLO.folderPath) return tracked(SOLO.folderPath);
  return tracked(ROOT);
}

function makeMonitor(works: WorkEntry[]) {
  const registry = {
    list: () => works,
    get: (id: string) => works.find((w) => w.id === id),
    onDidChange: () => ({ dispose() {} }),
  };
  return new GitSyncMonitor(registry as never);
}

/** 起動時と同じく、取りに行かずに控えだけ作る */
async function primed(works: WorkEntry[]) {
  const monitor = makeMonitor(works);
  await monitor.refreshAll({ fetch: false });
  return monitor;
}

const originalConfig = vscode.workspace.getConfiguration;
function setConfig(values: Record<string, unknown>): void {
  vscode.workspace.getConfiguration = (() => ({
    get: <T>(key: string, fallback: T): T => (key in values ? (values[key] as T) : fallback),
  })) as typeof vscode.workspace.getConfiguration;
}

beforeEach(() => {
  processes = true;
  editorMode = false;
  fetched.length = 0;
  fetchGate = undefined;
  readSyncStatus.mockReset();
  readSyncStatus.mockImplementation(async (cwd) => statusFor(cwd));
});
afterEach(() => {
  vscode.workspace.getConfiguration = originalConfig;
});

describe("窓に戻ったときの自動取得", () => {
  test("置き場ごとに1回だけ取りに行く（書庫の2作品で1回・単独の作品で1回、git の無い作品は触らない）", async () => {
    const monitor = await primed([A, B, SOLO, PLAIN]);
    expect(await monitor.fetchOnFocus()).toBe(2);
    expect(fetched.sort()).toEqual([A.folderPath, SOLO.folderPath].sort());
  });

  test("間隔のうちにもう一度戻っても、取りに行かず git も起こさない", async () => {
    const monitor = await primed([A, B]);
    await monitor.fetchOnFocus();
    fetched.length = 0;
    const readsBefore = readSyncStatus.mock.calls.length;
    expect(await monitor.fetchOnFocus()).toBe(0);
    expect(fetched).toEqual([]);
    expect(readSyncStatus.mock.calls.length).toBe(readsBefore);
  });

  test("本文を開いたときの自動取得で取りに行ったばかりの置き場も見送る（間引きを分け合う）", async () => {
    const monitor = await primed([A, B]);
    await monitor.refresh(B, { fetch: true, notify: false });
    fetched.length = 0;
    expect(await monitor.fetchOnFocus()).toBe(0);
    expect(fetched).toEqual([]);
  });

  test("設定で自動取得を切っていれば何もしない", async () => {
    const monitor = await primed([A]);
    setConfig({ "git.autoFetch": false });
    expect(await monitor.fetchOnFocus()).toBe(0);
    expect(fetched).toEqual([]);
  });

  test("編集者モードでは何もしない", async () => {
    const monitor = await primed([A]);
    editorMode = true;
    expect(await monitor.fetchOnFocus()).toBe(0);
    expect(fetched).toEqual([]);
  });

  test("ブラウザ版（子プロセスを起こせない）では何もしない", async () => {
    const monitor = await primed([A]);
    processes = false;
    expect(await monitor.fetchOnFocus()).toBe(0);
    expect(fetched).toEqual([]);
  });

  test("取り込み・送信の最中は見送る", async () => {
    const monitor = await primed([A]);
    let inside = -1;
    await monitor.whileOperating(async () => {
      inside = await monitor.fetchOnFocus();
    });
    expect(inside).toBe(0);
    expect(fetched).toEqual([]);
  });

  test("走っている間にまた戻っても重ねて走らせない", async () => {
    const monitor = await primed([A, SOLO]);
    let open: () => void = () => undefined;
    fetchGate = new Promise((resolve) => (open = resolve));
    const first = monitor.fetchOnFocus();
    // 1つ目の置き場の取りに行きが止まっている間に、もう一度戻る
    await vi.waitFor(() => expect(fetched).toHaveLength(1));
    expect(await monitor.fetchOnFocus()).toBe(0);
    open();
    expect(await first).toBe(2);
    expect(fetched).toHaveLength(2);
  });

  test("窓の焦点の知らせを購読し、戻ったときだけ取りに行く（離れたときは何もしない）", async () => {
    const original = vscode.window.onDidChangeWindowState;
    let listener: ((state: { focused: boolean }) => void) | undefined;
    (vscode.window as { onDidChangeWindowState: unknown }).onDidChangeWindowState = (
      next: (state: { focused: boolean }) => void
    ) => {
      listener = next;
      return { dispose() {} };
    };
    try {
      const monitor = await primed([A]);
      expect(listener).toBeDefined();
      listener?.({ focused: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetched).toEqual([]);
      listener?.({ focused: true });
      await vi.waitFor(() => expect(fetched).toEqual([A.folderPath]));
      monitor.dispose();
    } finally {
      (vscode.window as { onDidChangeWindowState: unknown }).onDidChangeWindowState = original;
    }
  });

  test("まだ状態の無い作品には取りに行かない（起動の読みの前）", async () => {
    const monitor = makeMonitor([A]);
    expect(await monitor.fetchOnFocus()).toBe(0);
    expect(fetched).toEqual([]);
  });
});
