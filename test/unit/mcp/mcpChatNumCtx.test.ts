import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { decideNumCtx, UNKNOWN_CONTEXT_WINDOW } from "../../../src/core/ollamaChat";
import { OUTPUT_RESERVE_TOKENS } from "../../../src/ai/contextGuard";
import { removeTempFolder } from "../support/tempFolder";

/**
 * MCP の相談を手元の Ollama で撃つときの num_ctx（設計書6.27.9）。
 *
 * - 製品の相談と同じ関数（`decideNumCtx`）で、送る字数から決め、モデルの上限で押さえる
 * - 上限が取れなければ、製品と同じ `UNKNOWN_CONTEXT_WINDOW` で押さえる
 * - 材料を求められた2回目は、1回目に決めた値を下回らない（読み込み直しを避ける）
 * - 呼び手の numCtx が勝つ
 *
 * Ollama は撃たない（`./ollama` を差し替える）。
 */

const sent: Array<{ numCtx: number; userPrompt: string }> = [];
let declared: number | null = 131072;
let replies: string[] = [];

vi.mock("../../../src/mcp/tools/ollama", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/mcp/tools/ollama")>()),
  ollamaContextLength: async () => declared,
  ollamaGenerate: async (input: { numCtx: number; userPrompt: string }) => {
    sent.push({ numCtx: input.numCtx, userPrompt: input.userPrompt });
    return { text: replies[Math.min(sent.length - 1, replies.length - 1)] };
  },
}));

const { chatRun, mcpChatNumCtx } = await import("../../../src/mcp/tools/chat");
const { setExternalClientName } = await import("../../../src/mcp/tools/accessLog");

const CLIENT = "試験のクライアント";
const temporary: string[] = [];

function answer(reply: string, needFiles: string[] = []): string {
  return JSON.stringify({
    reply,
    options: [],
    needFiles,
    edit: null,
    run: null,
    locate: null,
    reloadRecord: null,
    profileSignals: null,
    writerStyleSignals: null,
  });
}

function work(): string {
  const folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), "novelai-chat-numctx-"));
  temporary.push(folder);
  fs.mkdirSync(nodePath.join(folder, ".aiwriter"), { recursive: true });
  fs.writeFileSync(
    nodePath.join(folder, ".aiwriter", "external-access.json"),
    JSON.stringify({
      clients: [
        { name: CLIENT, tools: ["*"], sampling: false, decidedAt: "2026-12-08T00:00:00.000Z", decidedOn: "テスト", note: "" },
      ],
    }),
    "utf8"
  );
  fs.mkdirSync(nodePath.join(folder, "本文"), { recursive: true });
  // 2回目の本文を長くして、1回目より大きい段が要る形にする
  fs.writeFileSync(nodePath.join(folder, "本文", "001_はじまり.txt"), "灯台の下で。\n".repeat(3000), "utf8");
  return folder;
}

beforeEach(() => {
  sent.length = 0;
  declared = 131072;
  setExternalClientName(CLIENT);
});

afterEach(() => {
  setExternalClientName("");
  for (const folder of temporary.splice(0)) removeTempFolder(folder);
});

describe("mcpChatNumCtx", () => {
  test("製品と同じ decideNumCtx の値（モデルの上限で押さえる）", () => {
    expect(mcpChatNumCtx(16779, 131072)).toBe(
      decideNumCtx({ promptChars: 16779, contextWindow: 131072, outputReserve: OUTPUT_RESERVE_TOKENS })
    );
    // 上限が小さいモデルは上限まで
    expect(mcpChatNumCtx(16779, 8192)).toBe(8192);
  });

  // 使い方の問いは約12,000トークンある。8192 へ落とすと入力が黙って切られる（実装ルール6）。
  // 以前の固定の 16384 では入力は収まっていたので、上限が分からないときはそれを下回らせない
  test("上限が取れなければ、以前の 16384 を下回らない（UNKNOWN_CONTEXT_WINDOW へ落とさない）", () => {
    expect(mcpChatNumCtx(16779, null)).toBe(16384);
    expect(mcpChatNumCtx(16779, null)).toBeGreaterThan(UNKNOWN_CONTEXT_WINDOW);
    expect(mcpChatNumCtx(100, null, 36864)).toBe(36864);
  });

  test("2回目は1回目の値を下回らない（上限は超えない）", () => {
    expect(mcpChatNumCtx(100, 131072, 36864)).toBe(36864);
    expect(mcpChatNumCtx(100, 8192, 36864)).toBe(8192);
  });
});

describe("chatRun（runner: ollama）", () => {
  test("材料を求められた2回目は、1回目以上の段で送る。呼び手の値を渡さなければ送る字数から決める", async () => {
    replies = [answer("第1話を見たいです。", ["本文/001_はじまり.txt"]), answer("読みました。")];
    await chatRun({ folder: work(), question: "第1話の書き出しを講評してください", runner: "ollama", model: "gemma4:e4b" });
    expect(sent).toHaveLength(2);
    expect(sent[0].numCtx).toBeGreaterThan(16384);
    expect(sent[1].numCtx).toBeGreaterThanOrEqual(sent[0].numCtx);
    expect(sent[1].numCtx).toBeLessThanOrEqual(131072);
  });

  test("呼び手の numCtx が勝つ", async () => {
    replies = [answer("どうぞ。")];
    await chatRun({ folder: work(), question: "どうですか", runner: "ollama", model: "gemma4:e4b", numCtx: 16384 });
    expect(sent.map((s) => s.numCtx)).toEqual([16384]);
  });
});
