import { describe, expect, test } from "vitest";
import path from "node:path";
import {
  ijiDokunChunkIdOf,
  ijiDokunPrompt,
  ijiDokunRun,
  ijiDokunValidate,
} from "../../../src/mcp/tools/ijiDokun";
import { filePathOfChunkId } from "../../../scripts/measureScoring.mjs";
import { IJI_DOKUN_SOURCE_URL } from "../../../src/core/ijiDokunTable";

/**
 * 異字同訓の外からの口（設計書6.9.5、P-55）。測定の台本が製品と同じ道で回せることを
 * 見る。AI は呼ばない（runner: claude はプロンプトを返すだけ。答えは手で書く）。
 */

const FOLDER = path.join(__dirname, "..", "..", "fixtures", "seeded", "ijiDokun");
const FILE = "本文/001_峠の朝.txt";

describe("novel.prompt（feature: ijiDokun）", () => {
  test("1話の拾った文を回に分け、回ごとのプロンプトを返す", () => {
    const prompt = ijiDokunPrompt({ folder: FOLDER, filePath: FILE });
    expect(prompt.candidateCount).toBe(10);
    expect(prompt.batchCount).toBe(1);
    expect(prompt.chunks).toHaveLength(1);
    expect(prompt.chunks[0].chunkId).toBe(ijiDokunChunkIdOf(FILE, 0));
    expect(prompt.chunks[0].userPrompt).toContain("【計って】");
    expect(prompt.promptVersion).toBeTruthy();
  });

  test("chunkId から話の道が取り出せる（測定の台本の切り方と同じ）", () => {
    expect(filePathOfChunkId(ijiDokunChunkIdOf(FILE, 3))).toBe(FILE);
  });
});

describe("novel.validate（feature: ijiDokun）", () => {
  test("製品と同じ検算を通し、出典つきの提案を返す", () => {
    const chunkId = ijiDokunChunkIdOf(FILE, 0);
    // 問い2 は「砂糖の重さを計って」（1段目の並び順）
    const result = ijiDokunValidate({
      folder: FOLDER,
      chunkId,
      response: JSON.stringify({
        answers: [
          { id: 2, kanji: "量", quote: "重さを計って" },
          { id: 1, kanji: "そのまま", quote: "熱い" },
          { id: 3, kanji: "量", quote: "湯は熱い" },
        ],
      }),
    });
    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0]).toMatchObject({ line: 2, target: "計って", suggestion: "量って" });
    expect(result.accepted[0].explanation).toContain(IJI_DOKUN_SOURCE_URL);
    expect(result.keptCount).toBe(1);
    expect(result.rejected.map((r) => r.reason)).toEqual(["not_in_group"]);
  });

  test("形の違う chunkId は断る", () => {
    expect(() =>
      ijiDokunValidate({ folder: FOLDER, chunkId: FILE, response: "{}" })
    ).toThrow(/chunkId/);
  });
});

describe("novel.run（runner: claude）", () => {
  test("プロンプトだけを返し、AI は呼ばない", async () => {
    const outcome = await ijiDokunRun({ folder: FOLDER, filePath: FILE, runner: "claude" });
    expect(outcome.runner).toBe("claude");
    expect(outcome.candidateCount).toBe(10);
  });
});
