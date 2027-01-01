import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { OllamaProvider } from "../../../src/ai/ollamaProvider";
import { setStreamingSettingReader } from "../../../src/ai/ollamaStream";
import { ndjson } from "../support/aiResponses";
import { useMemoryTuningStore } from "../support/tuningStore";

/**
 * 送る長さが段（4,096）の境目をまたいで行き来しても、モデルを読み込み直さない（設計書6.53.5）。
 *
 * 性格の要約の実測（2027-01-01、26b）で、1人ごとに 12,288 と 16,384 を行き来し、そのたびに
 * 読み込み直しの約30秒が入った（答えを書く時間は約3秒）。
 */

const MODEL = "some-model";
let sent: number[];
let failAt: number | undefined;

beforeEach(async () => {
  sent = [];
  failAt = undefined;
  await useMemoryTuningStore({});
  setStreamingSettingReader(() => true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/show")) {
        const info = { "general.architecture": "test", "test.context_length": 131_072 };
        return new Response(JSON.stringify({ model_info: info }), { status: 200 });
      }
      const { num_ctx } = (JSON.parse(String(init?.body)) as { options: { num_ctx: number } }).options;
      sent.push(num_ctx);
      if (num_ctx === failAt) return new Response("error loading model: vector", { status: 500 });
      const lines = [{ message: { content: "{}" }, done: false }, { done: true, done_reason: "stop" }];
      return new Response(ndjson(lines), { status: 200 });
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** 当て推量（0.7字/トークン）で、8,192 を出力に見込む */
const ask = (provider: OllamaProvider, chars: number, more: { numCtx?: number } = {}): Promise<unknown> =>
  provider.generate({
    systemPrompt: "",
    userPrompt: "あ".repeat(chars),
    model: MODEL,
    temperature: 0,
    plannedOutputTokens: 8_192,
    ...more,
  });

test("1段だけ短い回は、前の長さのまま送る", async () => {
  const provider = new OllamaProvider();
  for (const chars of [1_500, 2_800, 1_500, 2_800, 1_500]) await ask(provider, chars);
  expect(sent).toEqual([12_288, 16_384, 16_384, 16_384, 16_384]);
});

test("2段以上短い回は、縮める（長い回のあとのメモリーを持ち続けない）", async () => {
  const provider = new OllamaProvider();
  await ask(provider, 8_000);
  await ask(provider, 1_500);
  expect(sent[0]).toBeGreaterThan(16_384);
  expect(sent[1]).toBe(12_288);
});

test("5分たてばモデルは下ろされているので、送る長さから決め直す", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const provider = new OllamaProvider();
  await ask(provider, 2_800);
  vi.setSystemTime(Date.now() + 6 * 60_000);
  await ask(provider, 1_500);
  expect(sent).toEqual([16_384, 12_288]);
});

test("載せられなかった長さは覚えない。呼び出し側が決めた長さは変えない", async () => {
  failAt = 16_384;
  const provider = new OllamaProvider();
  await expect(ask(provider, 2_800)).rejects.toThrow();
  sent = [];
  await ask(provider, 1_500);
  expect(sent).toEqual([12_288]);
  failAt = undefined;
  await ask(provider, 2_800);
  await ask(provider, 1_500, { numCtx: 12_288 });
  expect(sent.slice(-1)).toEqual([12_288]);
});
