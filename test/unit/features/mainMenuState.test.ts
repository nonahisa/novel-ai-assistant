import { beforeEach, describe, expect, test, vi } from "vitest";
import { isJoinedWork } from "../../../src/core/editorWorks";
import type { EditorProgressFacts } from "../../../src/core/editorProgress";
import { buildMainMenuView } from "../../../src/core/mainMenuView";
import type { WorkEntry } from "../../../src/models/types";

/**
 * メニューの並びを決める「いまの状態」の読み集め（設計書6.124.5）。
 *
 * 前の3つのメニューが別々に読んでいた物（形式・種類・件数・編集者の台帳）が、漏れなく1つに
 * 集まること。読めない物が1つあっても、ほかの操作まで消えないこと。
 */
const { failures } = vi.hoisted(() => ({ failures: [] as Array<[string, Record<string, unknown>]> }));
vi.mock("../../../src/core/logger", () => ({
  logFailure: (what: string, detail: Record<string, unknown>) => void failures.push([what, detail]),
}));
const { createMainMenuStateReader } = await import("../../../src/features/mainMenuState");
type Deps = Parameters<typeof createMainMenuStateReader>[0];

const work = (id: string, title: string, over: Partial<WorkEntry> = {}): WorkEntry => ({
  id,
  title,
  folderPath: `C:/works/${id}`,
  registeredAt: "2026-12-25T00:00:00.000Z",
  ...over,
});
const A = work("a", "雨の駅");
const B = work("b", "月の舟");
const clean: EditorProgressFacts = {
  sync: { behind: 0, ahead: 0, dirty: 0 },
  myLocks: [],
  myProposals: [],
  seenDecisions: new Set(),
};

function setup(over: Partial<Deps> = {}) {
  const deps = {
    readJoinedWorks: vi.fn(async () => undefined),
    selectableWorks: () => [A, B],
    selectedWork: () => A as WorkEntry | undefined,
    mode: () => "author" as "author" | "editor",
    runtimeAllowsProcesses: () => true,
    countOfWork: (id: string) => (id === "a" ? 2 : 24),
    version: "1.36.0",
    readFacts: vi.fn(async () => ({ facts: clean })),
    readFormat: vi.fn(async () => undefined),
    readKind: vi.fn(async () => undefined),
    ...over,
  } as Deps;
  return { deps, read: createMainMenuStateReader(deps) };
}
const listed = async (over: Partial<Deps>): Promise<string[]> =>
  buildMainMenuView(await setup(over).read()).categories.flatMap((category) =>
    category.sections.flatMap((section) => section.items.filter((item) => !item.unfit).map((item) => item.command))
  );

beforeEach(() => void failures.splice(0));

describe("作者モード", () => {
  test("作品の並び・選んだ作品・バージョン・件数がそろう。校閲の台帳は読まない", async () => {
    const { deps, read } = setup();
    const state = await read();
    expect(state).toMatchObject({ mode: "author", selectedId: "a", version: "1.36.0", works: [{ id: "a", title: "雨の駅" }, { id: "b" }] });
    // 件数は選んだ作品の分だけ（全作品の合計は、選んだ作品の件数に見える。作者の実機報告、2026-09-05）
    expect(state.counts?.("mergeCandidates")).toBe(2);
    expect(state.editor).toBeUndefined();
    expect(deps.readFacts).not.toHaveBeenCalled();
    expect(deps.readJoinedWorks).not.toHaveBeenCalled();
  });

  test("題が同じ作品には、見分けの付くフォルダー名を添える。同じなら上の階層も", async () => {
    const works = [
      work("1", "雨の駅", { folderPath: "C:/書庫/雨の駅" }),
      work("2", "雨の駅", { folderPath: "D:\\控え\\雨の駅" }),
      work("3", "雨の駅", { folderPath: "C:/書庫/雨の駅 改稿" }),
      B,
    ];
    const state = await setup({ selectableWorks: () => works, selectedWork: () => works[1] }).read();
    expect(state.works).toEqual([
      { id: "1", title: "雨の駅", note: "書庫/雨の駅" },
      { id: "2", title: "雨の駅", note: "控え/雨の駅" },
      { id: "3", title: "雨の駅", note: "雨の駅 改稿" },
      { id: "b", title: "月の舟" },
    ]);
    // 選んだあとの、いちばん上の作品名でも見分けられる
    expect(buildMainMenuView(state).works).toMatchObject({ title: "雨の駅", note: "控え/雨の駅" });
  });

  test("場所の片方がもう片方の終わりと同じでも、見分けの付くところまで添える", async () => {
    const works = [work("1", "雨の駅", { folderPath: "/雨の駅" }), work("2", "雨の駅", { folderPath: "/書庫/雨の駅" })];
    const notes = (await setup({ selectableWorks: () => works }).read()).works.map((one) => one.note);
    expect(new Set(notes).size).toBe(2);
  });

  test("形式と種類を読んで絞る（読み終える前の並びを渡さない）", async () => {
    // 合わない操作は灰色で並ぶので、「使う操作」だけを見る（作者の決定 2026-12-26、台帳 D0084）
    expect(await listed({ readFormat: async () => "memo" })).not.toContain("novelai.checkForeshadows");
    expect(await listed({ readKind: async () => "essay" })).not.toContain("novelai.checkForeshadows");
    expect(await listed({})).toContain("novelai.checkForeshadows");
  });

  test("毎回読み直す（形式・種類の覚えは、ここには持たない）", async () => {
    let format: "memo" | "long" = "memo";
    const { read } = setup({ readFormat: async () => format });
    expect((await read()).column).toBe("memo");
    format = "long";
    expect((await read()).column).toBe("novel");
  });

  test("作品を選んでいなければ、作品の物は何も読まない", async () => {
    const { deps, read } = setup({ selectedWork: () => undefined });
    const state = await read();
    expect(state.selectedId).toBeUndefined();
    expect(state.counts).toBeUndefined();
    expect(deps.readFormat).not.toHaveBeenCalled();
    expect(deps.readKind).not.toHaveBeenCalled();
  });

  test("読んでいる間に作品が替わっても、前の作品の形式を新しい作品の名前で渡さない", async () => {
    let now = A;
    let release: (value: "memo") => void = () => undefined;
    const { read } = setup({
      selectedWork: () => now,
      readFormat: () => new Promise((resolve) => (release = resolve)),
    });
    const reading = read();
    await Promise.resolve();
    now = B;
    release("memo");
    // 渡すのは「a の形式」のまま。食い違いはパネルが見つけて読み直す（`mainMenuPanel.test.ts`）
    expect(await reading).toMatchObject({ selectedId: "a", column: "memo" });
  });
});

describe("読めない物があっても、並びは出す", () => {
  const broken = async (): Promise<never> => {
    throw new Error("読めません");
  };

  test("形式・種類が読めなければ、絞らずに出し、ログに残す（同じ失敗は1回だけ）", async () => {
    const { read } = setup({ readFormat: broken, readKind: broken });
    await read();
    const state = await read();
    expect(state.column).toBeUndefined();
    expect(state.kind).toBeUndefined();
    expect(failures.map(([what]) => what)).toEqual(["メニュー：作品の形式の読み取り", "メニュー：作品の種類の読み取り"]);
  });

  test("校閲の台帳が読めなければ、手順は全部「まだ」で並ぶ", async () => {
    const { read } = setup({ mode: () => "editor", readFacts: broken });
    const view = buildMainMenuView(await read());
    expect(view.editor?.steps).toHaveLength(7);
    expect(view.editor?.steps.some((step) => step.mark === "done")).toBe(false);
    expect(failures).toHaveLength(1);
  });

  test("1つの項目が組み立てられなければ、どの操作かをログに残す（何度描いても1回）", async () => {
    const { read } = setup();
    for (let i = 0; i < 3; i++) {
      const state = await read();
      buildMainMenuView({
        ...state,
        aiGray: (command) => {
          if (command === "novelai.checkTypos") throw new Error("調べられない");
          return undefined;
        },
      });
    }
    expect(failures).toHaveLength(1);
    expect(failures[0][0]).toBe("メニューの項目");
    expect(failures[0][1]).toMatchObject({ 対象: "novelai.checkTypos" });
  });
});

/**
 * 編集者モードでは、自分の作品を出さない（作者の指示 2026-11-05 夜。設計書5.6.6）。
 * 見分けは `core/editorWorks.ts`。ここでは、選ばせる作品にそれが効くことを見る。
 */
describe("編集者モード", () => {
  const own = work("own", "氷の街");
  const joined = work("new", "砂の塔", { joinedAsEditor: true });
  const legacy = work("old", "たゆたう鉛", { folderPath: "C:\\Users\\kmizu\\Documents\\編集部\\tayutau" });

  test("参加した作品を読み直してから、その作品だけを並べ、進み具合を読む", async () => {
    let selectable: WorkEntry[] = [];
    const { deps, read } = setup({
      mode: () => "editor",
      readJoinedWorks: async () => {
        selectable = [own, joined, legacy].filter((one) => isJoinedWork(one, "absent"));
      },
      selectableWorks: () => selectable,
      selectedWork: () => selectable[0],
    });
    const state = await read();
    expect(state.works.map((one) => one.id)).toEqual(["new", "old"]);
    expect(state.selectedId).toBe("new");
    expect(deps.readFacts).toHaveBeenCalledWith(joined);
    const steps = buildMainMenuView(state).editor!.steps;
    // 受け取りが済み、次は範囲を決める（前の編集者メニューと同じ印）
    expect(steps[0]).toMatchObject({ key: "step:receive", mark: "done" });
    expect(steps[1]).toMatchObject({ key: "step:range", mark: "next" });
    expect(state.editor?.lines.map((line) => line.label)).toHaveLength(4);
  });

  test("参加した作品が1つも無ければ、「招待から作品を追加」を見える所に出す", async () => {
    const state = await setup({ mode: () => "editor", selectableWorks: () => [], selectedWork: () => undefined }).read();
    expect(buildMainMenuView(state).quick.map((button) => button.label)).toEqual(["招待から作品を追加"]);
  });
});
