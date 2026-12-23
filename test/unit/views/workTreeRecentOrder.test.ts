import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 作品一覧を、最近更新した作品が上になるように並べる（作者の頼み 2026-12-04
 * 「モバイル版拡張機能版同様ですが、更新したものを上に並べてください」）。
 * 当てるのは根に並ぶ作品と、書庫の段の中の作品。書庫の段どうしは名前順のまま。
 * 「更新」は、作品の話の本文がいちばん新しく変わった時刻（`stats.lastEditedAt`）。
 */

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
      stat: async () => {
        throw Object.assign(new Error("無い"), { code: "FileNotFound" });
      },
    },
  },
}));

/** 作品ID -> 本文がいちばん新しく変わった時刻（無ければ分からない） */
let edited: Record<string, number | undefined> = {};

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

function work(id: string, folderPath: string, title = id): WorkEntry {
  return { id, title, folderPath, registeredAt: "2026-10-19T00:00:00.000Z" };
}

const TOTALS = { gross: 10, net: 9, lines: 1, paragraphs: 1, manuscriptLines: 1 };

function makeProvider(works: WorkEntry[], snapshotEdited?: Record<string, number>) {
  const registry = {
    // 登録簿は題の順で返す（`WorkRegistry.list` と同じ）
    list: () => [...works].sort((a, b) => a.title.localeCompare(b.title, "ja")),
    onDidChange: () => ({ dispose() {} }),
  } as unknown as WorkRegistry;
  const data = new Map<string, unknown>();
  if (snapshotEdited) {
    data.set(
      WORK_LIST_SNAPSHOT_KEY,
      buildWorkListSnapshot(
        works.map((w) => ({
          id: w.id,
          folderPath: w.folderPath,
          fileCount: 1,
          totals: TOTALS,
          conflictedCount: 0,
          ...(snapshotEdited[w.id] !== undefined
            ? { lastEditedAt: snapshotEdited[w.id] }
            : {}),
        })),
        "t"
      )
    );
  }
  const store = {
    get: (key: string) => data.get(key),
    update: async (key: string, value: unknown) => void data.set(key, value),
  };
  return {
    provider: new WorkTreeProvider(
      registry,
      undefined,
      undefined,
      undefined,
      undefined,
      { snapshot: snapshotEdited ? store : undefined }
    ),
    data,
  };
}

/** 描き直しの合図だけ（作品IDの文字列は、走査が済んだ知らせなので除く） */
function redraws(): unknown[] {
  return fired.filter((value) => typeof value !== "string");
}

function describeTop(nodes: TreeNode[]): string[] {
  return nodes.map((n) =>
    n instanceof LibraryNode
      ? `[${n.library.name}] ${n.works.map((w) => w.work.id).join(",")}`
      : (n as WorkNode).work.id
  );
}

beforeEach(() => {
  fired.length = 0;
  edited = {};
  scanWork.mockReset();
  scanWork.mockImplementation(async (w: WorkEntry) => ({
    episodes: [],
    stats: {
      fileCount: 1,
      totals: TOTALS,
      conflictedCount: 0,
      ...(edited[w.id] !== undefined ? { lastEditedAt: edited[w.id] } : {}),
    },
    manuscriptDir: "本文",
    timing: {
      files: 1, prepMs: 1, readMs: 1, countMs: 1, parseMs: 1, otherMs: 1,
      totalMs: 5, slowestFile: "001.txt", slowestMs: 1,
    },
  }));
});

describe("最近更新した作品を上に並べる", () => {
  test("単独の作品は、本文がいちばん新しく変わった作品から並ぶ", async () => {
    edited = { あ: 100, い: 300, う: 200 };
    const { provider } = makeProvider([
      work("あ", "C:/x/あ"),
      work("い", "C:/y/い"),
      work("う", "C:/z/う"),
    ]);
    expect(describeTop(await provider.getChildren())).toEqual(["い", "う", "あ"]);
  });

  test("時刻の分からない作品は後ろへ、同じ時刻どうしは題の順", async () => {
    edited = { か: 500, き: undefined, く: 500, け: 900 };
    const { provider } = makeProvider([
      work("か", "C:/a/か"),
      work("き", "C:/b/き"),
      work("く", "C:/c/く"),
      work("け", "C:/d/け"),
    ]);
    expect(describeTop(await provider.getChildren())).toEqual(["け", "か", "く", "き"]);
  });

  test("書庫の中も新しい順。書庫（中のいちばん新しい作品の時刻）と1作品だけのものは混ぜて新しい順", async () => {
    edited = { a1: 10, a2: 50, b1: 40, b2: 20, solo: 45 };
    const { provider } = makeProvider([
      work("solo", "C:/solo/S"),
      work("b1", "C:/lib/B/b1"),
      work("a1", "C:/lib/A/a1"),
      work("a2", "C:/lib/A/a2"),
      work("b2", "C:/lib/B/b2"),
    ]);
    expect(describeTop(await provider.getChildren())).toEqual([
      "[A] a2,a1",
      "solo",
      "[B] b1,b2",
    ]);
  });

  test("時刻の分からない書庫と作品は後ろへ、名前の順で混ざる", async () => {
    edited = { c1: 5 };
    const { provider } = makeProvider([
      work("c1", "C:/lib/C/c1"),
      work("c2", "C:/lib/C/c2"),
      work("b1", "C:/lib/B/b1"),
      work("b2", "C:/lib/B/b2"),
      work("ab", "C:/s/ab"),
    ]);
    expect(describeTop(await provider.getChildren())).toEqual([
      "[C] c1,c2",
      "ab",
      "[B] b1,b2",
    ]);
  });

  test("書庫の中の作品を保存して、その書庫がいちばん新しくなったら並べ直す", async () => {
    edited = { a1: 10, a2: 20, solo: 30 };
    const { provider } = makeProvider([
      work("a1", "C:/lib/A/a1"),
      work("a2", "C:/lib/A/a2"),
      work("solo", "C:/s/solo"),
    ]);
    // 書庫が1つで git が無いので段は出ない（6.97.7）。根の並びとして上がる
    expect(describeTop(await provider.getChildren())).toEqual(["solo", "a2", "a1"]);
    edited.a1 = 40;
    fired.length = 0;
    provider.refresh("a1");
    await provider.settled();
    expect(redraws()).toEqual([undefined]);
    expect(describeTop(await provider.getChildren())).toEqual(["a1", "solo", "a2"]);
  });

  test("起動の直後に控えから出す一覧も、控えた時刻の新しい順", async () => {
    const { provider } = makeProvider(
      [work("あ", "C:/x/あ"), work("い", "C:/y/い"), work("う", "C:/z/う")],
      { あ: 3, い: 1, う: 2 }
    );
    expect(describeTop(await provider.getChildren())).toEqual(["あ", "う", "い"]);
  });

  test("走査の時刻は控えに残り、次の起動の並びに使われる", async () => {
    edited = { あ: 1, い: 2 };
    const { provider, data } = makeProvider([work("あ", "C:/x/あ"), work("い", "C:/y/い")], {});
    // 控えの行を先に出し、裏の走査が終わったら控えを書き直す
    await provider.getChildren();
    await vi.waitFor(() => {
      const saved = data.get(WORK_LIST_SNAPSHOT_KEY) as {
        works: { id: string; lastEditedAt?: number }[];
      };
      expect(Object.fromEntries(saved.works.map((w) => [w.id, w.lastEditedAt]))).toEqual({
        あ: 1,
        い: 2,
      });
    });
  });

  test("下の作品を保存して一番新しくなったら、一覧を並べ直す", async () => {
    edited = { あ: 100, い: 200 };
    const { provider } = makeProvider([work("あ", "C:/x/あ"), work("い", "C:/y/い")]);
    expect(describeTop(await provider.getChildren())).toEqual(["い", "あ"]);
    edited.あ = 300;
    fired.length = 0;
    provider.refresh("あ");
    await provider.settled();
    // 行だけを撃つのでは並びが変わらないので、丸ごと描き直す
    expect(redraws()).toEqual([undefined]);
    expect(describeTop(await provider.getChildren())).toEqual(["あ", "い"]);
  });

  test("いちばん上の作品を保存しただけなら、その行だけを撃つ（並びは変わらない）", async () => {
    edited = { あ: 100, い: 200 };
    const { provider } = makeProvider([work("あ", "C:/x/あ"), work("い", "C:/y/い")]);
    const top = await provider.getChildren();
    edited.い = 300;
    fired.length = 0;
    provider.refresh("い");
    await provider.settled();
    expect(redraws()).toEqual([top[0]]);
  });
});
