import { expect, test } from "vitest";
import { applyCharacterGroup, undoCharacterGroup } from "../../../src/core/characterGroupDecision";
import { emptyCharacter, type Character } from "../../../src/models/character";
import type { PendingUpdate } from "../../../src/core/pendingReview";
import { memoryCharacterStore, memoryPendingStore } from "../support/memoryCharacterStore";

/** 3人以上のまとまりを1回で片づけ、1回で戻す（D0166。設計書6.5.4） */

const person = (id: string, name: string, overrides: Partial<Character> = {}): Character => ({
  ...emptyCharacter(id, name),
  ...overrides,
});
const cast = () => [
  person("c1", "ヴォイド・コンストラクタ", { appearedChapters: [1] }),
  person("c2", "父上", { appearedChapters: [2], authorNotes: "父のメモ" }),
  person("c3", "クソ親父", { appearedChapters: [3], aliases: ["ヴォイド・コンストラクタ"] }),
  person("c4", "お館様", { appearedChapters: [4], aliases: ["ヴォイド・コンストラクタ"] }),
];
const waiting = (character: Character): PendingUpdate => ({
  character: { ...character, summary: "更新案" },
  filePath: `pending/${character.id}.json`,
});
const choice = { keepId: "c1", absorbIds: ["c2", "c3"], otherIds: ["c4"] };

function setup(updates: PendingUpdate[] = []) {
  const store = memoryCharacterStore(cast());
  const pending = memoryPendingStore(updates);
  const live = () =>
    Object.fromEntries([...store.files].filter(([path]) => !path.includes(".novelai-recovery")));
  const discardPending = async (id: string) => {
    const found = (await pending.loadAll()).updates.filter((update) => update.character.id === id);
    for (const update of found) await pending.discard(update.filePath);
    return found;
  };
  return { store, pending, live, apply: () => applyCharacterGroup(store, choice, { pending, discardPending }) };
}

test("印の付いた人は1人にまとまり、外した人は別人と覚える", async () => {
  const { store, apply } = setup();
  const applied = await apply();
  expect(applied.failure).toBeUndefined();
  expect(applied.merged).toEqual(["父上", "クソ親父"]);
  expect(applied.distinct).toEqual(["お館様"]);
  const kept = store.read("c1");
  expect(kept?.aliases).toEqual(["父上", "クソ親父"]);
  expect(kept?.appearedChapters).toEqual([1, 2, 3]);
  expect(kept?.authorNotes).toContain("父のメモ");
  expect(kept?.distinctFrom).toEqual([{ id: "c4", name: "お館様" }]);
  expect(store.read("c2")).toBeUndefined();
  expect(store.read("c3")).toBeUndefined();
  // 別人にした人の別名に、残した人の名前が残らない（次の抽出で引き寄せられる）
  expect(store.read("c4")?.aliases).toEqual([]);
});

test.each([
  ["反映待ちなし", []],
  ["全員に反映待ちがある", ["c1", "c2", "c3", "c4"]],
])("［戻す］の1回で、押す前の4人と反映待ちに戻る：%s", async (_, ids) => {
  const { store, pending, live, apply } = setup(
    cast().filter((one) => ids.includes(one.id)).map(waiting)
  );
  const before = live();
  const waitingBefore = [...pending.files].sort();
  const { tickets } = await apply();
  const { outcome, remaining } = await undoCharacterGroup(store, pending, tickets);
  expect(outcome).toMatchObject({ kind: "done" });
  expect(remaining).toEqual([]);
  expect(live()).toEqual(before);
  expect([...pending.files].sort()).toEqual(waitingBefore);
});

test("途中で止まったら、まとめ終わった人までを残し、別人の記録は書かない。その分は戻せる", async () => {
  const { store, pending, live, apply } = setup();
  const before = live();
  const save = store.saveOrUpdate;
  let saves = 0;
  store.saveOrUpdate = async (character) => {
    if (++saves === 2) throw new Error("書けません");
    await save(character);
  };
  const applied = await apply();
  store.saveOrUpdate = save;
  expect(applied.merged).toEqual(["父上"]);
  expect(applied.distinct).toEqual([]);
  expect(applied.failure).toMatchObject({ absorbName: "クソ親父" });
  expect(store.read("c3")).toBeDefined();
  expect(store.read("c4")?.distinctFrom).toEqual([]);
  expect((await undoCharacterGroup(store, pending, applied.tickets)).outcome.kind).toBe("done");
  expect(live()).toEqual(before);
});

test("戻す途中で断られたら、戻した数を言い、残りの札でもう一度押せる", async () => {
  const { store, pending, live, apply } = setup();
  const before = live();
  const { tickets } = await apply();
  // 1手目は「別人」の取り消し（書き直し）。その次の、まとめた手の戻しで止める
  store.failRestore(1);
  const first = await undoCharacterGroup(store, pending, tickets);
  expect(first.outcome.kind).toBe("blocked");
  expect(first.outcome).toMatchObject({ message: expect.stringContaining("3人分のうち 1人分は元に戻しました") });
  expect(first.remaining).toHaveLength(2);
  store.failRestore(0);
  expect((await undoCharacterGroup(store, pending, first.remaining)).outcome.kind).toBe("done");
  expect(live()).toEqual(before);
});

test("あとから書き換えられていたら、何も戻さずに断る", async () => {
  const { store, pending, apply } = setup();
  const { tickets } = await apply();
  store.tamper("c1", { summary: "作者が書いた" });
  const { outcome } = await undoCharacterGroup(store, pending, tickets);
  expect(outcome).toMatchObject({ kind: "refused", band: expect.stringContaining("何も書き換えていません") });
  expect(store.read("c1")?.summary).toBe("作者が書いた");
});
