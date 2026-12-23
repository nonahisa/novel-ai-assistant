import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 作品一覧を書庫ごとに分けて出す（設計書6.97.7）。
 * 書庫の段は書庫が2つ以上か、1つでも git の置き場なら出す（作者の答え 2026-11-30）。
 * 控えから先に出す回も同じ分け方になる。
 */

/** `.git` が在るフォルダー（スラッシュ区切りの末尾）。stat が成功する道 */
let gitPaths: string[] = [];
/** 撃たれた描き直し（引数ごと） */
const fired: unknown[] = [];

vi.mock("vscode", () => ({
  TreeItem: class {
    description?: string;
    tooltip?: unknown;
    id?: string;
    contextValue?: string;
    constructor(
      public label: string,
      public collapsibleState?: number
    ) {}
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ThemeIcon: class {
    constructor(public id: string) {}
  },
  ThemeColor: class {},
  MarkdownString: class {
    constructor(public value: string) {}
  },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire(arg?: unknown) {
      fired.push(arg);
    }
  },
  Uri: { file: (p: string) => ({ fsPath: p, path: p, toString: () => p }) },
  workspace: {
    getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }),
    fs: {
      stat: async (uri: { fsPath: string }) => {
        const target = uri.fsPath.replace(/\\/g, "/").toLowerCase();
        if (gitPaths.some((p) => target === p.toLowerCase())) return {};
        throw Object.assign(new Error("無い"), { code: "FileNotFound" });
      },
    },
  },
}));

const scanWork = vi.fn();
vi.mock("../../../src/core/scanner", async () => {
  const actual =
    await vi.importActual<typeof import("../../../src/core/scanner")>(
      "../../../src/core/scanner"
    );
  return { ...actual, scanWork: (...args: unknown[]) => scanWork(...args) };
});

import {
  WorkTreeProvider,
  WorkNode,
  LibraryNode,
  type TreeNode,
} from "../../../src/views/workTree";
import {
  WORK_LIST_SNAPSHOT_KEY,
  buildWorkListSnapshot,
} from "../../../src/core/workListSnapshot";
import type { WorkEntry } from "../../../src/models/types";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { GitSyncStatus } from "../../../src/core/git";

function work(id: string, folderPath: string): WorkEntry {
  return { id, title: id, folderPath, registeredAt: "2026-10-19T00:00:00.000Z" };
}

const WORKS = [
  work("solo", "C:/solo/S"),
  work("b1", "C:/lib/B/b1"),
  work("a1", "C:/lib/A/a1"),
  work("a2", "C:/lib/A/a2"),
  work("b2", "C:/lib/B/b2"),
];

function makeProvider(
  works: WorkEntry[],
  withSnapshot = false,
  syncStatus?: (workId: string) => GitSyncStatus | undefined,
  syncChecking?: () => boolean
) {
  const registry = {
    list: () => works,
    onDidChange: () => ({ dispose() {} }),
  } as unknown as WorkRegistry;
  const data = new Map<string, unknown>();
  if (withSnapshot) {
    data.set(
      WORK_LIST_SNAPSHOT_KEY,
      buildWorkListSnapshot(
        works.map((w) => ({
          id: w.id,
          folderPath: w.folderPath,
          fileCount: 1,
          totals: { gross: 10, net: 9, lines: 1, paragraphs: 1, manuscriptLines: 1 },
          conflictedCount: 0,
        })),
        "t"
      )
    );
  }
  const store = {
    get: (key: string) => data.get(key),
    update: async (key: string, value: unknown) => void data.set(key, value),
  };
  return new WorkTreeProvider(
    registry,
    undefined,
    undefined,
    undefined,
    undefined,
    { snapshot: withSnapshot ? store : undefined },
    syncStatus,
    syncChecking
  );
}

function describeTop(nodes: TreeNode[]): string[] {
  return nodes.map((n) =>
    n instanceof LibraryNode
      ? `[${n.library.name}] ${n.works.map((w) => w.work.id).join(",")}`
      : (n as WorkNode).work.id
  );
}

beforeEach(() => {
  gitPaths = [];
  fired.length = 0;
  scanWork.mockReset();
  scanWork.mockImplementation(async () => ({
    episodes: [],
    stats: {
      fileCount: 1,
      totals: { gross: 10, net: 9, lines: 1, paragraphs: 1, manuscriptLines: 1 },
      conflictedCount: 0,
    },
    manuscriptDir: "本文",
    timing: {
      files: 1, prepMs: 1, readMs: 1, countMs: 1, parseMs: 1, otherMs: 1,
      totalMs: 5, slowestFile: "001.txt", slowestMs: 1,
    },
  }));
});

describe("書庫の段", () => {
  test("書庫が2つあれば、書庫の段が名前順に並び、単独の作品はその後ろに並ぶ", async () => {
    const provider = makeProvider(WORKS);
    const top = await provider.getChildren();
    expect(describeTop(top)).toEqual(["[A] a1,a2", "[B] b1,b2", "solo"]);

    const item = provider.getTreeItem(top[0]);
    expect(item.contextValue).toBe("library");
    expect(item.collapsibleState).toBe(2);
    expect(String((item.tooltip as { value: string }).value)).toContain("2作品");
    // 段の子は作品の行そのもの
    const children = await provider.getChildren(top[0]);
    expect(children.every((c) => c.type === "work")).toBe(true);
  });

  test("git の無い書庫が1つなら段を出さず、作品だけが名前の順に並ぶ（時刻が分からないとき）", async () => {
    const provider = makeProvider([WORKS[0], WORKS[2], WORKS[3]]);
    const top = await provider.getChildren();
    expect(describeTop(top)).toEqual(["a1", "a2", "solo"]);
  });

  test("書庫が1つでも、1つ上に .git があれば段を出す", async () => {
    gitPaths = ["C:/lib/A/.git"];
    const provider = makeProvider([WORKS[0], WORKS[2], WORKS[3]]);
    const top = await provider.getChildren();
    expect(describeTop(top)).toEqual(["[A] a1,a2", "solo"]);
  });

  test("書庫が1つでも、見張りの控えで git の置き場と分かれば段を出す", async () => {
    const provider = makeProvider([WORKS[0], WORKS[2], WORKS[3]], false, (id) =>
      id === "a1" || id === "a2" ? { kind: "no_remote", root: "C:/lib", dirty: 0, dirtyHere: 0 } : undefined
    );
    const top = await provider.getChildren();
    expect(describeTop(top)).toEqual(["[A] a1,a2", "solo"]);
  });

  test("控えが後から付いて git の置き場と分かったら、丸ごと並べ直す", async () => {
    let known = false;
    const provider = makeProvider([WORKS[0], WORKS[2], WORKS[3]], false, (id) =>
      known && id === "a1" ? { kind: "no_remote", root: "C:/lib", dirty: 0, dirtyHere: 0 } : undefined
    );
    expect(describeTop(await provider.getChildren())).toEqual(["a1", "a2", "solo"]);
    known = true;
    fired.length = 0;
    provider.redrawIfChanged();
    expect(fired).toEqual([undefined]);
    expect(describeTop(await provider.getChildren())).toEqual(["[A] a1,a2", "solo"]);
  });

  test("書庫が無ければ段を出さず、作品だけが名前の順に並ぶ（時刻が分からないとき）", async () => {
    const provider = makeProvider([WORKS[0], work("p", "C:/p/P")]);
    const top = await provider.getChildren();
    expect(describeTop(top)).toEqual(["p", "solo"]);
  });

  test("控えから先に出す回も、同じ分け方になる", async () => {
    const provider = makeProvider(WORKS, true);
    const top = await provider.getChildren();
    expect(describeTop(top)).toEqual(["[A] a1,a2", "[B] b1,b2", "solo"]);
    const inside = (top[0] as LibraryNode).works[0];
    expect(inside.snapshot).toBe("stale");
  });

  test("作品フォルダー自身に .git が在る作品は単独に並ぶ", async () => {
    gitPaths = ["C:/lib/A/a1/.git", "C:/lib/B/.git"];
    const provider = makeProvider(WORKS);
    const top = await provider.getChildren();
    // A は a2 だけが残り、.git も無いので書庫でない。B だけが書庫（1つでも段は出る）
    // 時刻が分からないので、書庫と1作品だけのものが混ざって名前の順（6.97.8）
    expect(describeTop(top)).toEqual(["a1", "a2", "[B] b1,b2", "solo"]);
  });

  test("書庫の中の作品の行も、1作品だけ読み直す相手として覚えている", async () => {
    const provider = makeProvider(WORKS);
    await provider.getChildren();
    provider.refresh("a2");
    await provider.settled();
    // 段の外へ追い出されず、同じ段の中に残る
    const top = await provider.getChildren();
    expect(describeTop(top)[0]).toBe("[A] a1,a2");
  });
});

describe("書庫の見出しの説明（設計書6.97.7）", () => {
  const lastCommitAt = new Date(new Date().getFullYear(), 10, 29, 21, 40).toISOString();
  function trackedA(dirty: number): GitSyncStatus {
    return {
      kind: "tracked",
      root: "C:/lib/A",
      branch: "main",
      upstream: "origin/main",
      behind: 0,
      ahead: 2,
      behindHere: 0,
      aheadHere: 1,
      dirty,
      dirtyHere: 0,
      unmerged: 0,
      lastCommitAt,
    };
  }

  test("置き場ぜんぶの札と最後に記録した日を出す（状態は見張りの控えを読むだけ）", async () => {
    let status = trackedA(3);
    const asked: string[] = [];
    const provider = makeProvider([WORKS[2], WORKS[3]], false, (id) => {
      asked.push(id);
      return status;
    });
    const top = await provider.getChildren();
    const item = provider.getTreeItem(top[0]);
    expect(item.description).toBe("［記録待ち3・送信待ち2］11/29");

    // 記録して置き場の数が変わったら、見出しの段だけを撃ち直す
    provider.redrawIfChanged(); // 作品の印の初回（丸ごと描き直し）
    fired.length = 0;
    status = trackedA(0);
    provider.redrawIfChanged();
    expect(fired).toHaveLength(1);
    expect(fired[0]).toEqual([top[0]]);
    expect(provider.getTreeItem(top[0]).description).toBe("［送信待ち2］11/29");

    // 変わらなければ撃たない
    fired.length = 0;
    provider.redrawIfChanged();
    expect(fired).toHaveLength(0);
  });

  test("状態がまだ無ければ説明を付けない", async () => {
    gitPaths = ["C:/lib/A/.git"];
    const provider = makeProvider([WORKS[2], WORKS[3]], false, () => undefined);
    const top = await provider.getChildren();
    expect(provider.getTreeItem(top[0]).description).toBeUndefined();
  });

  test("開いたときの点検の最中で状態がまだ無ければ「同期を確かめています…」。終われば外す（作者の要望 2026-12-05）", async () => {
    gitPaths = ["C:/lib/A/.git"];
    let checking = true;
    const provider = makeProvider([WORKS[2], WORKS[3]], false, () => undefined, () => checking);
    const top = await provider.getChildren();
    expect(provider.getTreeItem(top[0]).description).toBe("同期を確かめています…");
    provider.redrawIfChanged();
    fired.length = 0;
    checking = false;
    provider.redrawIfChanged();
    expect(fired).toContainEqual([top[0]]);
    expect(provider.getTreeItem(top[0]).description).toBeUndefined();
  });
});
