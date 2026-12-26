import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { novelDetect } from "../../../src/mcp/tools/features";
import { scanWordMeanings } from "../../../src/mcp/tools/proofread";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 意味を取り違えやすい言葉を、外から拾う（設計書6.9.5）。
 * 製品と同じ関数を通す。ここで見るのは、作品フォルダーから読んで返すまでの配線。
 */

const SEEDED = nodePath.join(__dirname, "../../fixtures/seeded/proofread");
const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) removeTempFolder(folder);
});

function copyWith(files: Record<string, string>): string {
  const folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "word-meaning-"));
  made.push(folder);
  fs.cpSync(SEEDED, folder, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    const file = nodePath.join(folder, name);
    fs.mkdirSync(nodePath.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return folder;
}

const A = "本文/098_試し.txt";
const B = "本文/099_試し.txt";

describe("意味を取り違えやすい言葉（MCP）", () => {
  it("ファイルの行番号・札・出典つきの説明で返す", () => {
    const folder = copyWith({ [A]: "朝だ。\n破天荒な男だ。\n" });
    expect(scanWordMeanings(folder, A)).toEqual([
      {
        filePath: A,
        line: 2,
        original: "破天荒な男だ。",
        target: "破天荒",
        reason: "言葉の意味",
        explanation: expect.stringContaining("世論調査"),
      },
    ]);
  });

  it("1話に絞れ、「直さない語」は出さない", () => {
    const folder = copyWith({
      [A]: "破天荒な男だ。\n",
      [B]: "失笑した。割愛する。\n",
      "設定/keep_words.json": JSON.stringify({
        schemaVersion: 1,
        words: [{ word: "失笑", note: "", addedAt: "2026-12-10" }],
      }),
    });
    expect(scanWordMeanings(folder, B).map((hit) => hit.target)).toEqual(["割愛"]);
  });

  it("novel.detect の推敲に、語り手の名前と並べて載る", async () => {
    const folder = copyWith({ [A]: "破天荒な男だ。\n" });
    const result = JSON.stringify(await novelDetect({ folder, feature: "proofread" } as never));
    expect(result).toContain("wordMeanings");
    expect(result).toContain("破天荒");
    expect(result).toContain("slips");
  });
});
