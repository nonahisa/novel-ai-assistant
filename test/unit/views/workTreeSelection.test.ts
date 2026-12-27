import { describe, expect, test } from "vitest";
import { SelectedWork } from "../../../src/core/selectedWork";
import {
  linkWorkTreeSelection,
  type WorkTreeSelectionDeps,
} from "../../../src/views/workTreeSelection";

/**
 * 作品一覧の行の選択と、選んだ作品をつなぐ（設計書6.124.5）。
 *
 * VS Code の `TreeView` を写した台で見る。写してある決まりは2つ：
 * すでに選ばれている行を押しても知らせは来ない／`reveal` の知らせは遅れて届く。
 */
type Row = { type: string; work: { id: string } };
const rowA: Row = { type: "work", work: { id: "a" } };
const rowB: Row = { type: "work", work: { id: "b" } };
const rowC: Row = { type: "work", work: { id: "c" } };
const rows = new Map([rowA, rowB, rowC].map((row) => [row.work.id, row]));

function setup(options: { selectable?: string[]; visible?: boolean } = {}) {
  const selectable = options.selectable ?? ["a", "b", "c"];
  const selected = new SelectedWork<{ id: string }>({
    works: () => selectable.map((id) => ({ id })),
    workIdOfFile: () => undefined,
  });
  let onSelection: ((event: { selection: Row[] }) => void) | undefined;
  const revealed: Row[] = [];
  let picked = 0;
  const pending: (() => void)[] = [];
  const view = {
    visible: options.visible ?? true,
    selection: [] as Row[],
    onDidChangeSelection: (listener: typeof onSelection) => {
      onSelection = listener;
      return { dispose: () => undefined };
    },
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
    reveal: (row: Row) => {
      revealed.push(row);
      return new Promise<void>((resolve) => {
        pending.push(() => {
          view.selection = [row];
          onSelection?.({ selection: [row] });
          resolve();
        });
      });
    },
  };
  linkWorkTreeSelection({
    view: view as unknown as WorkTreeSelectionDeps["view"],
    workRow: (id) => rows.get(id) as never,
    selected,
    picked: () => void (picked += 1),
  });
  return {
    selected,
    picked: () => picked,
    view,
    revealed,
    click: (row: Row) => {
      if (view.selection[0] === row) return;
      view.selection = [row];
      onSelection?.({ selection: [row] });
    },
    settleOne: async () => {
      pending.shift()?.();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

describe("作品一覧の行と、選んだ作品", () => {
  test("作品の行を押すと、選んだ作品になる", () => {
    const h = setup();
    h.click(rowB);
    expect(h.selected.id()).toBe("b");
  });

  test("作者が押した行だけを、押したと知らせる。こちらから移した行では知らせない（焦点の戻し先に使う）", async () => {
    const h = setup();
    h.click(rowA);
    expect(h.picked()).toBe(1);
    h.selected.select("b");
    await h.settleOne();
    expect(h.view.selection).toEqual([rowB]);
    expect(h.picked()).toBe(1);
    h.click({ type: "episode", work: { id: "b" } });
    expect(h.picked()).toBe(2);
  });

  test("話の行では替えない（開いたファイルが前に出たときに替わる）", () => {
    const h = setup();
    h.click({ type: "episode", work: { id: "b" } });
    expect(h.selected.id()).toBeUndefined();
  });

  test("ほかの所で替わったら行も移るので、前の作品の行をもう一度押せる", async () => {
    const h = setup();
    h.click(rowA);
    h.selected.select("b");
    expect(h.revealed).toEqual([rowB]);
    await h.settleOne();
    h.click(rowA);
    expect(h.selected.id()).toBe("a");
  });

  test("続けて替えても、遅れて届いた前の行の知らせで前の作品へ戻らない", async () => {
    const h = setup();
    h.click(rowA);
    h.selected.select("b");
    h.selected.select("c");
    await h.settleOne();
    expect(h.selected.id()).toBe("c");
    await h.settleOne();
    await h.settleOne();
    expect(h.selected.id()).toBe("c");
    expect(h.view.selection).toEqual([rowC]);
  });

  test("同じ作品の中の行を見ているとき・何も選んでいないとき・隠れているときは動かさない", () => {
    const inside = setup();
    inside.click({ type: "episode", work: { id: "b" } });
    inside.selected.select("b");
    expect(inside.revealed).toEqual([]);

    const none = setup();
    none.selected.select("b");
    expect(none.revealed).toEqual([]);

    const hidden = setup({ visible: false });
    hidden.view.selection = [rowA];
    hidden.selected.select("b");
    expect(hidden.revealed).toEqual([]);
  });

  test("選べない作品（編集者モードの自分の作品）の行では替えない", () => {
    const h = setup({ selectable: ["b", "c"] });
    h.selected.select("b");
    h.click(rowA);
    expect(h.selected.id()).toBe("b");
  });
});
