import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { STORY_FACT_EXTRACT_SYSTEM_PROMPT } from "../../../src/prompts/storyFactExtract";
import { removeTempFolder } from "../support/tempFolder";

/**
 * 事実の照合の容認リスト（設計書6.88.8）を、MCP の口でも効かせる。
 *
 * 製品と同じファイル（`設定/allowed_fact_contradictions.json`）を同じ読み方で読み、
 * 同じ指紋の候補を判定のAIへ送る前に落とす。AIは作り物。
 */

/** 判定（P-12b）を呼んだ回数 */
let verifyCalls = 0;
let extractCalls = 0;

vi.mock("../../../src/mcp/tools/ollama", () => ({
  ollamaGenerate: vi.fn(async (input: { systemPrompt: string; userPrompt: string }) => {
    if (input.systemPrompt !== STORY_FACT_EXTRACT_SYSTEM_PROMPT) {
      verifyCalls += 1;
      return {
        text: JSON.stringify({ verdict: "採用", explanation: "作り物の判定", confidence: "high" }),
        model: "fake",
      };
    }
    extractCalls += 1;
    const lines = input.userPrompt.split("\n");
    const facts = ["銀髪", "黒髪"].flatMap((value) => {
      const found = lines.find((line) => /^\d+: /.test(line) && line.includes(value));
      if (!found) return [];
      const line = parseInt(found, 10);
      return [
        {
          line_start: line,
          line_end: line,
          subject: "文佳",
          predicate: "髪の色",
          value,
          kind: "static",
          story_time: null,
          modality: "narration",
          pov: null,
          speaker: null,
          topic: null,
        },
      ];
    });
    return { text: JSON.stringify({ facts }), model: "fake" };
  }),
}));

import { factContradictionRun } from "../../../src/mcp/tools/factContradiction";

let folder = "";
const allowedPath = () => nodePath.join(folder, "設定", "allowed_fact_contradictions.json");

beforeEach(() => {
  verifyCalls = 0;
  extractCalls = 0;
  folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "nai-allowed-"));
  fs.mkdirSync(nodePath.join(folder, "本文"));
  fs.mkdirSync(nodePath.join(folder, "設定"));
  fs.writeFileSync(nodePath.join(folder, "本文", "001_出会い.txt"), "銀髪が揺れた。\n", "utf8");
  fs.writeFileSync(nodePath.join(folder, "本文", "002_別れ.txt"), "黒髪が揺れた。\n", "utf8");
});

afterEach(() => {
  removeTempFolder(folder);
});

async function run() {
  const outcome = await factContradictionRun({
    folder,
    runner: "ollama",
    model: "fake",
    numCtx: 32768,
  });
  if (outcome.runner === "claude") throw new Error("検算まで通る道のはず");
  return outcome;
}

describe("容認リスト（MCP の口）", () => {
  it("登録すると、同じ食い違いは判定へ送らず、落とした件数を返す", async () => {
    const first = await run();
    const accepted = first.results.flatMap((result) => result.accepted);
    expect(accepted).toHaveLength(1);
    expect(first.stages.allowedSkipped).toBe(0);

    fs.writeFileSync(
      allowedPath(),
      JSON.stringify({ schemaVersion: 1, entries: [{ ...accepted[0].fact, decidedAt: "" }] }),
      "utf8"
    );
    verifyCalls = 0;
    const second = await run();

    expect(second.results.flatMap((result) => result.accepted)).toEqual([]);
    expect(second.stages.candidates).toBe(0);
    expect(second.stages.allowedSkipped).toBe(1);
    expect(second.note).toContain("作者が意図的と登録した候補 1件は出していません");
    expect(verifyCalls).toBe(0);
  });

  it("値の言い回しが変わって外れた登録があれば、似ていると添えて出す（製品と同じ）", async () => {
    const [{ fact }] = (await run()).results.flatMap((result) => result.accepted);
    fs.writeFileSync(
      allowedPath(),
      JSON.stringify({ schemaVersion: 1, entries: [{ ...fact, key: "前の値の鍵", after: "艶のある黒い髪", decidedAt: "" }] }),
      "utf8"
    );
    const outcome = await run();
    const [again] = outcome.results.flatMap((result) => result.accepted);
    expect(again.note).toContain("前に意図的とした物に似ています");
    expect(again.note).toContain("第1話：銀髪 ／ 第2話：艶のある黒い髪");
    expect(outcome.stages.allowedSkipped).toBe(0);
  });

  it("先頭に BOM が付いていても読める（メモ帳などで手で直すと付く）", async () => {
    const body = JSON.stringify({ schemaVersion: 1, entries: [] });
    fs.writeFileSync(allowedPath(), String.fromCharCode(0xfeff) + body, "utf8");
    await expect(run()).resolves.toMatchObject({ stages: { allowedSkipped: 0 } });
  });

  it("壊れた一覧は空として扱わず、AIへ送る前に断る", async () => {
    fs.writeFileSync(allowedPath(), "{ 壊れた", "utf8");
    await expect(run()).rejects.toThrow(/allowed_fact_contradictions\.json/);
    expect(extractCalls).toBe(0);
  });
});
