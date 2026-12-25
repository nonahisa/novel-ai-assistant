import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 回収予定の話を書く口と、ほかの口が回収予定を消さないこと（設計書6.35）。
 *
 * **作者だけが書く項目である**（`authorNotes` と同じ扱い）。AIの回収確認は
 * `saveOrUpdateForeshadow` を通るので、そこで予定が消えると、作者が決めた
 * ことがAIの1回の確認で黙って失われる。
 *
 * `SettingsStore` を差し替えて、台帳の中身だけを持つ作り物で確かめる
 * （`foreshadowStoreQueue.test.ts` と同じ作り）。
 */

vi.mock("vscode", () => {
  const noop = () => undefined;
  return {
    window: {
      createOutputChannel: () => ({ appendLine: noop, show: noop, dispose: noop }),
    },
    workspace: {
      getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
      fs: { readFile: vi.fn(), writeFile: vi.fn(), createDirectory: vi.fn() },
    },
    Uri: { file: (p: string) => ({ fsPath: p }) },
    EventEmitter: class {
      event = () => ({ dispose: noop });
      fire = noop;
    },
  };
});

let stored: Array<Record<string, unknown>> = [];

vi.mock("../../../src/core/settingsStore", () => ({
  SettingsStore: class {
    async loadAll(): Promise<{ records: unknown[]; errors: unknown[] }> {
      return { records: stored.map((record) => ({ ...record })), errors: [] };
    }
    async saveAll(records: Array<Record<string, unknown>>): Promise<void> {
      for (const record of records) {
        const at = stored.findIndex((entry) => entry.id === record.id);
        if (at >= 0) stored[at] = record;
        else stored.push(record);
      }
    }
  },
}));

import {
  saveOrUpdateForeshadow,
  setForeshadowPlannedResolve,
} from "../../../src/core/foreshadowStore";
import { emptyForeshadow, type Foreshadow } from "../../../src/models/foreshadow";
import type { WorkEntry } from "../../../src/models/types";

const work: WorkEntry = {
  id: "w1",
  title: "試験の作品",
  folderPath: "/works/w1",
} as WorkEntry;

/** 画面で見せた伏線（書く口には番号でなくこれを渡す） */
const shown = (over: Partial<Foreshadow> = {}): Foreshadow => ({ ...(stored[0] as unknown as Foreshadow), ...over });

beforeEach(() => {
  stored = [
    {
      ...emptyForeshadow("foreshadow_001", "銀の懐中時計"),
      plantedChapter: 3,
      authorNotes: "作者のメモ",
    },
  ];
});

describe("回収予定の話を決める", () => {
  test("話数を書く。ほかの項目には触らない", async () => {
    const saved = await setForeshadowPlannedResolve(work, shown(), 12);
    expect(saved.plannedResolveChapter).toBe(12);
    expect(stored[0].plannedResolveChapter).toBe(12);
    expect(stored[0].authorNotes).toBe("作者のメモ");
    expect(stored[0].plantedChapter).toBe(3);
    expect(stored[0].status).toBe("open");
  });

  test("null で未定に戻せる", async () => {
    stored[0].plannedResolveChapter = 12;
    await setForeshadowPlannedResolve(work, shown(), null);
    expect(stored[0].plannedResolveChapter).toBeNull();
  });

  test("無い伏線は作り直さずに止める", async () => {
    await expect(
      setForeshadowPlannedResolve(work, shown({ id: "foreshadow_999" }), 3)
    ).rejects.toThrow(/見つかりません/);
    expect(stored).toHaveLength(1);
  });
});

describe("状態を変えても、回収予定は消えない", () => {
  test("回収済みにしても（AIの回収確認と同じ口）予定は残る", async () => {
    stored[0].plannedResolveChapter = 12;
    await saveOrUpdateForeshadow(work, shown(), {
      status: "resolved",
      resolvedChapter: 11,
      resolvedQuote: "",
    });
    expect(stored[0].plannedResolveChapter).toBe(12);
    expect(stored[0].status).toBe("resolved");
  });
});

/**
 * 案や窓を出したまま、番号の重なりを直した（または直した結果が同期で届いた）とき。
 * 番号は別の伏線のものになっているので、番号だけで書くと別の伏線が回収済みになる。
 */
describe("見せた伏線と、いまその番号の伏線が違うとき", () => {
  const before = { createdAt: "2026-12-01T00:00:00.000Z", plantedQuote: "時計は止まっていた。" };
  const resolve = (target: Foreshadow) =>
    saveOrUpdateForeshadow(work, target, { status: "resolved", resolvedChapter: 11, resolvedQuote: "針が動いた。" });

  test.each<[string, Partial<Foreshadow>]>([
    ["別の伏線になった", { label: "錠前", createdAt: "2026-12-05T00:00:00.000Z", plantedQuote: "鍵は無い。" }],
    ["同じ名前で、別のパソコンで作った伏線になった", { createdAt: "2026-12-05T00:00:00.000Z" }],
    ["同じ時刻に作った、別の伏線になった", { label: "錠前", plantedQuote: "鍵は無い。" }],
  ])("%sら、書かずに断る", async (_, now) => {
    Object.assign(stored[0], before);
    const target = shown();
    stored = [{ ...stored[0], ...now }, { ...stored[0], id: "foreshadow_002" }];
    const kept = structuredClone(stored);
    await expect(resolve(target)).rejects.toThrow(/「銀の懐中時計」/);
    await expect(setForeshadowPlannedResolve(work, target, 12)).rejects.toThrow(/「銀の懐中時計」/);
    expect(stored).toEqual(kept);
  });

  test.each<[string, Partial<Foreshadow>]>([
    ["名前だけを直した", { label: "止まった懐中時計" }],
    ["引用とメモを直した", { plantedQuote: "時計は、止まっていた。", authorNotes: "直したメモ" }],
    ["作った時刻の無い古い記録", { createdAt: "" }],
    ["人物名の付け替えで、名前と引用の両方が変わった", { label: "止まった時計", plantedQuote: "時計は壊れた。" }],
  ])("%s伏線には、今までどおり書く", async (_, now) => {
    Object.assign(stored[0], before);
    const target = shown();
    Object.assign(stored[0], now);
    await resolve(target);
    expect(stored[0]).toMatchObject({ ...now, status: "resolved" });
  });
});
