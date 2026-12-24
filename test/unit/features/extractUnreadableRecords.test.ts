import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createExtractHarness, type ExtractHarness } from "../support/extractHarness";
import { answerConfirms, type ConfirmPicker } from "../support/confirmPicker";
import { settleLogWrites } from "../../../src/core/logger";
import { emptyLocation } from "../../../src/models/location";
import { addForeshadow, createForeshadowStore } from "../../../src/core/foreshadowStore";
import { emptyForeshadow } from "../../../src/models/foreshadow";

/**
 * 読めない資料があるときに新しい資料を足すと、**同じ番号が2つできる**（2026-12-24 の点検）。
 * 番号は「読めた資料のいちばん大きい番号の次」で決めるので、読めない1件の番号をもう一度使う。
 * 人物と同じく、AI を呼ぶ前に止める（設計書5.5.5.1）。
 */

let harness: ExtractHarness;
let confirms: ConfirmPicker;
vi.mock("../../../src/ai/registry", () => ({ ensureConfigured: async () => harness.resolved() }));
vi.mock("../../../src/features/offerSeparationRetraction", () => ({
  offerSeparationRetraction: async () => undefined,
}));
const { extractCharacters } = await import("../../../src/features/extractCharacters");

const messages = (): string => harness.notices.map((notice) => notice.message).join("\n");
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

beforeEach(async () => {
  harness = await createExtractHarness();
  confirms = answerConfirms("実行");
  await harness.put("本文/001.txt", "灯は青い橋を渡った。\n".repeat(5));
  harness.answer = () => ({
    characters: [{ name: "灯", entityType: "person", evidence: "灯は青い橋を渡った。" }],
    locations: [{ name: "青い橋", kind: "橋", description: "町の境の橋", evidence: "灯は青い橋を渡った。" }],
  });
});

afterEach(async () => {
  confirms.restore();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await settleLogWrites();
  await harness.dispose();
});

describe("設定資料の抽出", () => {
  test("読めない場所の資料があれば、AI を呼ぶ前に止める（loc_002 をもう1つ作らない）", async () => {
    await harness.put("設定/locations/loc_001_城.json", json(emptyLocation("loc_001", "城")));
    await harness.put("設定/locations/loc_002_市場.json", "{ 壊れている");

    expect(await extractCharacters(harness.work, harness.registry())).toBe("failed");

    expect(harness.sent).toEqual([]);
    expect((await harness.list("設定/locations")).sort()).toEqual([
      "設定/locations/loc_001_城.json",
      "設定/locations/loc_002_市場.json",
    ]);
    expect(messages()).toContain("loc_002_市場.json");
  });

  test("人物だけの抽出は、場所の資料を読めなくても止めない（場所には足さないため）", async () => {
    await harness.put("設定/locations/loc_002_市場.json", "{ 壊れている");
    expect(
      await extractCharacters(harness.work, harness.registry(), { kinds: ["characters"] })
    ).toBe("done");
  });

  test("AI の答えを待つ間に読めなくなったら、場所は1件も足さず、足していないことを言う", async () => {
    await harness.put("設定/locations/loc_001_城.json", json(emptyLocation("loc_001", "城")));
    const reply = harness.answer;
    let broken: Promise<string> | undefined;
    harness.answer = (prompt) => {
      broken = harness.put("設定/locations/loc_002_市場.json", "{ 壊れている");
      return reply(prompt);
    };

    await extractCharacters(harness.work, harness.registry());
    await broken;

    expect(await harness.list("設定/locations")).toHaveLength(2);
    expect(messages()).toContain("能力・場所は保存できませんでした");
    expect(messages()).toContain("loc_002_市場.json");
  });
});

describe("伏線を足す", () => {
  test("読めない伏線があれば足さない（foreshadow_002 をもう1つ作らない）", async () => {
    const store = createForeshadowStore(harness.work);
    const first = await addForeshadow(harness.work, { label: "銀の懐中時計", source: "author" });
    await store.loadAll();
    const second = { ...emptyForeshadow("foreshadow_002", "欠けた月"), source: "author" as const };
    await store.saveAll([second]);
    const files = (await harness.list("設定/foreshadows")).sort();
    const held = files.find((file) => file.includes("foreshadow_002")) as string;
    await harness.put(held, "{ 壊れている");
    expect(first.id).toBe("foreshadow_001");

    await expect(addForeshadow(harness.work, { label: "赤い糸", source: "author" })).rejects.toThrow(
      held.split("/").at(-1)
    );
    expect((await harness.list("設定/foreshadows")).sort()).toEqual(files);
  });

  test("全部読めれば、今までどおり次の番号で足す", async () => {
    await addForeshadow(harness.work, { label: "銀の懐中時計", source: "author" });
    expect((await addForeshadow(harness.work, { label: "赤い糸", source: "author" })).id).toBe("foreshadow_002");
  });
});
