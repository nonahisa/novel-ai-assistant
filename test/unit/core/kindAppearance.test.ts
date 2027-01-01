import { describe, expect, test } from "vitest";
import { KIND_APPEARANCE_KEY, KindAppearanceStore, parseKindAppearances } from "../../../src/core/kindAppearance";
import { resolveInitialAppearance } from "../../../src/core/manuscriptAppearance";
import { GLOBAL_STATE_SYNC_KEYS } from "../../../src/features/syncedWorkList";

/** 原稿の画面の見た目を、作品の種類ごとに覚える（作者の決定、台帳 D0028） */
function memory(first: unknown = {}) {
  let value = first;
  return {
    get: <T>(_key: string, defaultValue: T): T => (value === undefined ? defaultValue : (value as T)),
    patch: async <T>(_key: string, _default: T, change: (current: T) => T): Promise<T> => (value = change(value as T)) as T,
  };
}

describe("種類ごとの覚え", () => {
  test("種類ごとに別々に覚え、変えた欄だけを書き換える", async () => {
    const store = new KindAppearanceStore(memory());
    await store.save("novel", { vertical: true });
    await store.save("novel", { size: 22 });
    await store.save("script", { fontFamily: "" });
    expect(store.of("novel")).toEqual({ vertical: true, size: 22 });
    // 「既定の書体」を選んだことと、まだ選んでいないことは別
    expect(store.of("script")).toEqual({ fontFamily: "" });
    expect(store.of("essay")).toEqual({});
  });

  test("undefined を渡した欄は、まだ変えたことの無い形へ戻る（［元に戻す］）", async () => {
    const store = new KindAppearanceStore(memory({ novel: { vertical: true, size: 20 } }));
    await store.save("novel", { vertical: undefined });
    expect(store.of("novel")).toStrictEqual({ size: 20 });
  });

  test("形の合わない欄だけを無かったことにする", () => {
    expect(parseKindAppearances({ novel: { vertical: "縦", size: 20 }, script: 3, 知らない種類: { size: 20 } })).toEqual({ novel: { size: 20 } });
    expect(parseKindAppearances({ novel: { vertical: false, size: 400 } })).toEqual({ novel: { vertical: false } });
    expect(parseKindAppearances(null)).toEqual({});
  });

  test("変わった種類と、変えた画面を知らせる", async () => {
    const store = new KindAppearanceStore(memory());
    const heard: unknown[] = [];
    const panel = {};
    const listening = store.onDidChange((kind, source) => heard.push([kind, source === panel]));
    await store.save("novel", { size: 20 }, panel);
    listening.dispose();
    await store.save("novel", { size: 21 }, panel);
    expect(heard).toEqual([["novel", true]]);
  });

  test("何が変わったかも知らせる（大きさを変えただけで、ほかの面の向きまで当て直さないため）", async () => {
    const store = new KindAppearanceStore(memory({ novel: { vertical: false } }));
    const heard: unknown[] = [];
    store.onDidChange((_kind, _source, change) => heard.push(change));
    await store.save("novel", { size: 20 });
    expect(heard).toEqual([{ size: 20 }]);
  });

  test("PC ごとの覚えなので、同期の対象に入れない", () => {
    expect(GLOBAL_STATE_SYNC_KEYS).not.toContain(KIND_APPEARANCE_KEY);
  });
});

describe("開くときの見た目", () => {
  const saved = { vertical: false, size: 24, compose: false };

  test("原稿ごとに覚えた値や、横書きの入口があっても、種類の覚えにそろえる", () => {
    expect(resolveInitialAppearance({ saved, kind: { vertical: true, size: 20 }, forceVertical: false, verticalDefault: false })).toEqual({
      vertical: true,
      size: 20,
      // 組んで書くの入切は、いまのまま原稿ごと
      compose: false,
    });
  });

  test("種類に覚えの無い欄は、いままでどおり", () => {
    expect(resolveInitialAppearance({ saved, kind: { size: 20 }, verticalDefault: true })).toEqual({ vertical: false, size: 20, compose: false });
    expect(resolveInitialAppearance({ saved, kind: {}, verticalDefault: true })).toEqual(saved);
  });

  test("前の話から持って来た見た目は、種類の覚えより強い", () => {
    const carry = { vertical: false, size: 18, compose: true };
    expect(resolveInitialAppearance({ saved, carry, kind: { vertical: true, size: 20 }, verticalDefault: true })).toEqual(carry);
  });

  test("「縦書きで開く」を選んだときは、種類の覚えが横書きでも縦で開く", () => {
    expect(resolveInitialAppearance({ chosenVertical: true, kind: { vertical: false, size: 20 }, verticalDefault: false })).toMatchObject({ vertical: true, size: 20 });
  });
});
