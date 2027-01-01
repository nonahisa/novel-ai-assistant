import { describe, expect, test } from "vitest";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ijiDokunChunkIdOf,
  ijiDokunPrompt,
  ijiDokunRun,
  ijiDokunValidate,
} from "../../../src/mcp/tools/ijiDokun";
import { filePathOfChunkId } from "../../../scripts/measureScoring.mjs";
import { IJI_DOKUN_SOURCE_URL } from "../../../src/core/ijiDokunTable";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * 異字同訓の外からの口（設計書6.9.4、P-55）。測定の台本が製品と同じ道で回せることを
 * 見る。AI は呼ばない（runner: claude はプロンプトを返すだけ。答えは手で書く）。
 */

const FOLDER = path.join(__dirname, "..", "..", "fixtures", "seeded", "ijiDokun");
const FILE = "本文/001_峠の朝.txt";

describe("novel.prompt（feature: ijiDokun）", () => {
  test("1話の拾った文を回に分け、回ごとのプロンプトを返す", () => {
    const prompt = ijiDokunPrompt({ folder: FOLDER, filePath: FILE });
    // 1段目で拾う10文のうち、作品（3話）の中で字が混ざっていない組の4文は訊かない
    // （製品と同じ絞り。設計書6.9.4。内訳は `cross/ijiDokunNarrowing.test.ts`）
    expect(prompt.candidateCount).toBe(6);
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

describe("［この字で通す］の控え（設定/iji_dokun_choices.json）が壊れているとき", () => {
  test("先頭の BOM は壊れているとみなさない（メモ帳などで手で直すと付く）", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "iji-bom-"));
    try {
      await cp(FOLDER, folder, { recursive: true });
      await mkdir(path.join(folder, "設定"), { recursive: true });
      await writeFile(
        path.join(folder, "設定", "iji_dokun_choices.json"),
        String.fromCharCode(0xfeff) + '{ "schemaVersion": 1, "choices": [] }',
        "utf8"
      );
      expect(() => ijiDokunPrompt({ folder, filePath: FILE })).not.toThrow();
    } finally {
      await removeTempFolderAsync(folder);
    }
  });

  test("空として扱わず、止めて理由を返す（作者が外した字への提案を黙って戻さない）", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "iji-broken-"));
    try {
      await cp(FOLDER, folder, { recursive: true });
      await mkdir(path.join(folder, "設定"), { recursive: true });
      await writeFile(path.join(folder, "設定", "iji_dokun_choices.json"), '{ "schemaVersion": 1, "choices": [', "utf8");
      expect(() => ijiDokunPrompt({ folder, filePath: FILE })).toThrow(/iji_dokun_choices\.json を読み込めませんでした/);
    } finally {
      await removeTempFolderAsync(folder);
    }
  });
});

describe("novel.validate（feature: ijiDokun）", () => {
  test("製品と同じ検算を通し、出典つきの提案を返す", () => {
    const chunkId = ijiDokunChunkIdOf(FILE, 0);
    // 問い1 は「砂糖の重さを計って」、問い2 は「味噌汁を暖め」（絞ったあとの並び順。
    // あつい は作品の中で「熱」しか使っていないので訊かない）
    const result = ijiDokunValidate({
      folder: FOLDER,
      chunkId,
      response: JSON.stringify({
        answers: [
          { id: 1, kanji: "量", quote: "重さを計って" },
          { id: 3, kanji: "そのまま", quote: "秒数を計って" },
          { id: 2, kanji: "量", quote: "味噌汁を暖め" },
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
    expect(outcome.candidateCount).toBe(6);
  });
});
