import { describe, expect, test, vi } from "vitest";
import { CLOSED_WORK, SelectedWork } from "../../../src/core/selectedWork";

/**
 * 選んだ作品（設計書6.124.5）。
 *
 * メニュー・相談・作品一覧が別々に「いまの作品」を持っていて食い違ったので、1か所に
 * まとめた。ここでは持ち主の決まり——替わる条件・覚えを消さない条件——を見る。
 */
interface Item {
  id: string;
  folder: string;
}
const A: Item = { id: "a", folder: "C:/works/灯台" };
const B: Item = { id: "b", folder: "C:/works/港町" };

function setup(options: { saved?: string; legacy?: string; works?: Item[] } = {}) {
  let works = options.works ?? [A, B];
  let saved = options.saved;
  const write = vi.fn((value: string) => {
    saved = value;
  });
  const deps = {
    works: () => works,
    workIdOfFile: (filePath: string) =>
      [A, B].find((one) => filePath.startsWith(`${one.folder}/`))?.id,
    memory: { read: () => saved, readLegacy: () => options.legacy, write },
  };
  const selected = new SelectedWork<Item>(deps);
  const heard: string[] = [];
  selected.onDidChange((reason) => heard.push(`${reason}:${selected.id() ?? "なし"}`));
  return {
    selected,
    write,
    heard,
    saved: () => saved,
    setWorks: (next: Item[]) => {
      works = next;
      selected.worksChanged();
    },
    reopen: () => new SelectedWork<Item>(deps),
  };
}

describe("選ぶ・閉じる", () => {
  test("選ぶと覚え、1回だけ知らせる。同じ作品を選び直しても書かず、知らせない", () => {
    const h = setup();
    h.selected.select("b");
    h.selected.select("b");
    expect(h.selected.work()).toBe(B);
    expect(h.write.mock.calls).toEqual([["b"]]);
    expect(h.heard).toEqual(["chosen:b"]);
  });

  test("「閉じた」と「まだ何も覚えていない」を区別する", () => {
    // 1作品しか無ければ、覚えていないうちは自動で選ぶ。閉じたあとは選ばない
    const only = setup({ works: [A] });
    expect(only.selected.id()).toBe("a");
    only.selected.close();
    expect(only.selected.id()).toBeUndefined();
    expect(only.saved()).toBe(CLOSED_WORK);
    // VS Code を開き直しても、閉じたまま
    expect(only.reopen().id()).toBeUndefined();
  });

  test("作品が1つだけなら、選ばなくても対象になる。閉じたときは選ばない", () => {
    expect(setup({ works: [A] }).selected.id()).toBe("a");
    expect(setup({ works: [A], saved: "b" }).selected.id()).toBe("a");
    expect(setup({ works: [A], saved: CLOSED_WORK }).selected.id()).toBeUndefined();
    expect(setup({ works: [A, B] }).selected.id()).toBeUndefined();
  });

  test("やめた聞き手には知らせない", () => {
    const h = setup();
    const listener = vi.fn();
    h.selected.onDidChange(listener).dispose();
    h.selected.select("b");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("前の覚えの引き継ぎ", () => {
  test("メニューの覚えがあれば、相談の覚えは見ない", () => {
    expect(setup({ saved: "a", legacy: "b" }).selected.id()).toBe("a");
  });

  test("メニューの覚えが空のときだけ、相談の覚えを読む。読むだけでは書かない", () => {
    const h = setup({ legacy: "b" });
    expect(h.selected.id()).toBe("b");
    expect(h.write).not.toHaveBeenCalled();
  });

  test("一度閉じたら、相談の覚えが戻ってこない", () => {
    const h = setup({ legacy: "b" });
    h.selected.close();
    expect(h.reopen().id()).toBeUndefined();
  });
});

describe("登録の増減", () => {
  test("選んだ作品が登録から外れたら、選んでいない状態になって知らせる", () => {
    const C: Item = { id: "c", folder: "C:/works/峠" };
    const h = setup({ saved: "a", works: [A, B, C] });
    h.setWorks([B, C]);
    expect(h.selected.id()).toBeUndefined();
    expect(h.heard).toEqual(["list:なし"]);
  });

  test("起動の直後で一覧がまだ空でも、覚えを消さない（一覧がそろえば選択が戻る）", () => {
    const h = setup({ saved: "b", works: [] });
    expect(h.selected.id()).toBeUndefined();
    h.setWorks([]);
    expect(h.write).not.toHaveBeenCalled();
    expect(h.saved()).toBe("b");
    h.setWorks([A, B]);
    expect(h.selected.id()).toBe("b");
    expect(h.heard).toEqual(["list:b"]);
  });

  test("一覧が変わっても、選んだ作品が同じなら知らせない", () => {
    const h = setup({ saved: "a" });
    h.setWorks([A]);
    expect(h.heard).toEqual([]);
  });

  test("一覧に載る前の作品を選んだら、載ったときに選んだ作品になる", () => {
    const h = setup({ works: [A], saved: "a" });
    // 編集者として参加した直後は、選べる作品の一覧があとから追いつく
    h.selected.select("b");
    h.setWorks([A, B]);
    expect(h.selected.id()).toBe("b");
  });
});

describe("前に出たファイルに合わせる", () => {
  test("別の作品のファイルが前に出たら替わる。同じ作品の中では知らせない", () => {
    const h = setup({ saved: "a" });
    h.selected.frontFile("C:/works/灯台/001.txt");
    h.selected.frontFile("C:/works/港町/001.txt");
    h.selected.frontFile("C:/works/港町/002.txt");
    expect(h.heard).toEqual(["file:b"]);
  });

  test("作品の外のファイルでは替わらない", () => {
    const h = setup({ saved: "a" });
    h.selected.frontFile("C:/memo.txt");
    expect(h.selected.id()).toBe("a");
  });

  test("作者が選び直したあと、同じ原稿へ戻っただけでは元の作品へ戻さない", () => {
    const h = setup({ saved: "a" });
    h.selected.frontFile("C:/works/灯台/001.txt");
    h.selected.select("b");
    h.selected.frontFile("C:/works/灯台/001.txt");
    expect(h.selected.id()).toBe("b");
    // その作品の別の話を開いたら、開いたほうへ合わせる
    h.selected.frontFile("C:/works/灯台/002.txt");
    expect(h.selected.id()).toBe("a");
  });

  test("作品を閉じたあと、前に出ているファイルが同じままなら閉じたまま", () => {
    const h = setup({ saved: "a" });
    h.selected.frontFile("C:/works/灯台/001.txt");
    h.selected.close();
    h.selected.frontFile("C:/works/灯台/001.txt");
    expect(h.selected.id()).toBeUndefined();
    h.selected.frontFile("C:/works/灯台/002.txt");
    expect(h.selected.id()).toBe("a");
  });

  test("閉じたまま VS Code を開き直し、同じ原稿が前に戻っても、閉じたまま", () => {
    const h = setup({ saved: CLOSED_WORK });
    h.selected.frontFile("C:/works/灯台/001.txt", { restored: true });
    h.selected.frontFile("C:/works/灯台/001.txt");
    expect(h.selected.id()).toBeUndefined();
  });

  test("選べない作品（編集者モードの自分の作品）のファイルでは替わらない", () => {
    const h = setup({ saved: "b", works: [B] });
    h.selected.frontFile("C:/works/灯台/001.txt");
    expect(h.selected.id()).toBe("b");
    expect(h.write).not.toHaveBeenCalled();
  });

  test("一覧がそろう前に前へ出たファイルは、そろったあとで戻ったときに合わせる", () => {
    const h = setup({ saved: "b", works: [] });
    h.selected.frontFile("C:/works/灯台/001.txt");
    h.setWorks([A, B]);
    h.selected.frontFile("C:/works/灯台/001.txt");
    expect(h.selected.id()).toBe("a");
  });
});
