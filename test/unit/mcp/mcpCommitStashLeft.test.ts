import * as os from "node:os";
import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 外部AIの抽出・各話あらすじの保存の終わり（2026-12-24 の点検）。
 *
 * - 資料へは書けたのに、貯め場所の後片づけだけ失敗したとき、**「保存できなかった」と返さない**。
 *   直す前は例外になり、呼んだ側は失敗と受け取った（書けた件数も、移す案も返らなかった）
 * - 書けなかった記録があるとき、**「保存しました」と返さない**
 */
const disk = vi.hoisted(() => ({ holdStash: false, holdWrite: "" }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const busy = (): Error => Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
  const rmSync = ((...args: Parameters<typeof actual.rmSync>) => {
    if (disk.holdStash && /external-(extract|synopsis)[^/\\]*\.json$/.test(String(args[0]))) throw busy();
    return actual.rmSync(...args);
  }) as typeof actual.rmSync;
  const writeFileSync = ((...args: Parameters<typeof actual.writeFileSync>) => {
    if (disk.holdWrite && String(args[0]).endsWith(disk.holdWrite)) throw busy();
    return actual.writeFileSync(...args);
  }) as typeof actual.writeFileSync;
  return { ...actual, default: { ...actual, rmSync, writeFileSync }, rmSync, writeFileSync };
});
const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
const { extractCommit } = await import("../../../src/mcp/tools/extractCommit");
const { extractStashFileOf } = await import("../../../src/mcp/tools/extractStash");
const { settingsPrompt, settingsValidate } = await import("../../../src/mcp/tools/settings");
const { synopsisCommit } = await import("../../../src/mcp/tools/synopsisCommit");
const { synopsisValidate } = await import("../../../src/mcp/tools/episode");

const EPISODE = "本文/001_嵐.txt";
let folder = "";

beforeEach(() => {
  folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-stash-left-"));
  fs.mkdirSync(nodePath.join(folder, "本文"));
  fs.writeFileSync(nodePath.join(folder, EPISODE), "　嵐の夜、漁師の岩男が港町へ戻ってきた。\n");
});
afterEach(() => {
  disk.holdStash = false;
  disk.holdWrite = "";
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function stashExtraction(): void {
  const [chunk] = settingsPrompt({ folder, filePath: EPISODE, numCtx: 32768 }).chunks;
  settingsValidate({
    folder,
    chunkId: chunk.chunkId,
    response: JSON.stringify({
      characters: [{ name: "岩男", aliases: [], entityType: "person", role: "漁師", evidence: "漁師の岩男が港町へ戻ってきた" }],
    }),
    stash: true,
  });
}

describe("novel.extract.commit", () => {
  test("貯め場所を消せなくても、書けた記録を返し、残ったことを言う", () => {
    stashExtraction();
    expect(nodePath.basename(extractStashFileOf(folder))).toMatch(/^external-extract/);
    disk.holdStash = true;
    const result = extractCommit({ folder });
    expect(result.created.character).toEqual(["岩男"]);
    expect(result.stashCleared).toBe(false);
    expect(result.nextStep).toContain("保存しました");
    expect(result.nextStep).toContain("貯めた答えを消せませんでした");
  });

  test("書けなかった記録があれば、「保存しました」と言わない", () => {
    stashExtraction();
    disk.holdWrite = "_岩男.json";
    const result = extractCommit({ folder });
    expect(result.failed).toHaveLength(1);
    expect(result.createdCount).toBe(0);
    expect(result.nextStep).not.toContain("新しい資料を保存しました");
    expect(result.nextStep).toContain("保存できなかった記録が1件あります");
  });

  test("何も書かなかった回にも、「保存しました」と言わない", () => {
    stashExtraction();
    extractCommit({ folder });
    stashExtraction();
    const result = extractCommit({ folder });
    expect(result.createdCount).toBe(0);
    expect(result.nextStep).not.toContain("新しい資料を保存しました");
  });
});

describe("novel.synopsis.commit", () => {
  test("貯め場所を消せなくても、足した話を返し、残ったことを言う", () => {
    synopsisValidate({
      folder,
      filePath: EPISODE,
      response: JSON.stringify({ synopsis: "嵐の夜、岩男が港町へ戻る。", subtitles: [], confidence: "high", emotion: null }),
      stash: true,
    });
    disk.holdStash = true;
    const result = synopsisCommit({ folder, kind: "episodes" });
    expect(result.createdCount).toBe(1);
    expect(fs.existsSync(nodePath.join(folder, "設定", "chapter_synopses.json"))).toBe(true);
    expect(result.stashCleared).toBe(false);
    expect(result.nextStep).toContain("保存しました");
    expect(result.nextStep).toContain("貯めた答えを消せませんでした");
  });
});
