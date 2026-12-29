import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createExtractHarness, type ExtractHarness } from "../support/extractHarness";
import { answerConfirms, type ConfirmPicker } from "../support/confirmPicker";
import { settleLogWrites } from "../../../src/core/logger";
import { AIError } from "../../../src/ai/types";

/**
 * 途中で止まった抽出（接続が切れた・上限に当たった）を、続きから始められる（設計書6.17.2）。
 *
 * 控えの鍵には、知っている人物の顔ぶれが入る。止まるまでに見つけた新しい人物は保存されるので鍵が変わり、
 * 「次回再利用されます」と言いながら、次は1話目から送り直していた（1日に使える回数の少ないAIほど響く）。
 */
let harness: ExtractHarness;
let confirms: ConfirmPicker;
vi.mock("../../../src/ai/registry", () => ({ ensureConfigured: async () => harness.resolved() }));
vi.mock("../../../src/features/offerSeparationRetraction", () => ({ offerSeparationRetraction: async () => undefined }));
const { extractCharacters } = await import("../../../src/features/extractCharacters");

const NAMES = ["灯", "澪", "凪", "楓", "雫"];
const line = (chapter: number): string => `${NAMES[chapter - 1]}が手を振った。`;
/** 送った話の番号 */
const chaptersOf = (): number[] =>
  harness.sent.map(({ userPrompt }) => NAMES.findIndex((_name, index) => userPrompt.includes(line(index + 1))) + 1);
/** あと何回、答えが返るか */
let left: number;
let stopKind: "authentication_failed" | "rate_limited" | "insufficient_credit";

beforeEach(async () => {
  harness = await createExtractHarness();
  confirms = answerConfirms("実行");
  stopKind = "insufficient_credit";
  for (let chapter = 1; chapter <= 5; chapter++) {
    await harness.put(`本文/00${chapter}.txt`, `${line(chapter)}\n` + "遠くの山に雪が残っているのをしばらく見ていた。\n".repeat(6));
  }
  harness.answer = (prompt) => {
    if (left <= 0) throw new AIError("今日はここまで", stopKind);
    left--;
    const name = NAMES.find((_one, index) => prompt.includes(line(index + 1))) ?? "";
    return { characters: [{ name, aliases: [], summary: "手を振る人", evidence: `${name}が手を振った。` }] };
  };
});
afterEach(async () => {
  confirms.restore();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await settleLogWrites();
  await harness.dispose();
});

const run = async (calls: number): Promise<number[]> => {
  left = calls;
  harness.sent.length = 0;
  await extractCharacters(harness.work, harness.registry(), { pace: "careful" });
  return chaptersOf();
};
const people = async (): Promise<number> => (await harness.list("設定/characters")).filter((file) => file.endsWith(".json")).length;

test("止まった所から始まり、済んだ話は送り直さない。新しい人物が保存されていても", async () => {
  expect(await run(2)).toEqual([1, 2, 3]);
  expect(await people()).toBe(2);
  expect(await run(2)).toEqual([3, 4, 5]);
  expect(await people()).toBe(4);
  expect(await run(9)).toEqual([5]);
  expect(await people()).toBe(5);
});

test("最後まで通った回のあとは、今までどおり。人物が増えていれば全話を読み直す", async () => {
  expect(await run(9)).toEqual([1, 2, 3, 4, 5]);
  expect(await run(9)).toEqual([1, 2, 3, 4, 5]);
  // 顔ぶれが変わらなければ、1話も送らない
  expect(await run(9)).toEqual([]);
});

test("止まったあとに作者が人物の名前を直したら、済んだ話も読み直す", async () => {
  await run(2);
  const file = (await harness.list("設定/characters")).find((one) => one.includes("灯")) ?? "";
  const person = await harness.readJson<Record<string, unknown>>(file);
  await harness.put(file, JSON.stringify({ ...person, name: "灯里" }));
  expect(await run(9)).toEqual([1, 2, 3, 4, 5]);
});
