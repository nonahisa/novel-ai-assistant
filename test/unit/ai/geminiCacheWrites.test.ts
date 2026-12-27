import { afterEach, describe, expect, test, vi } from "vitest";
import { GeminiProvider, shouldStopGeminiCacheWrites } from "../../../src/ai/geminiProvider";

/** Gemini 4 は 2027-01-12 から、キャッシュへ書いた分に1.25倍がかかる（設計書6.27.8） */
function context() {
  const state = new Map<string, unknown>();
  return {
    secrets: { get: async () => "test-key" },
    globalState: {
      get: (key: string) => state.get(key),
      update: async (key: string, value: unknown) => void state.set(key, value),
    },
  } as unknown as ConstructorParameters<typeof GeminiProvider>[0];
}

const OK = { candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] };
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function stubFetch(answer: (body: Record<string, unknown>) => Response) {
  const sent: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    sent.push(body);
    return answer(body);
  }));
  return sent;
}

const params = (model: string, feature: string) => ({
  systemPrompt: "s", userPrompt: "u", model, temperature: 0, meta: { feature },
});

afterEach(() => vi.unstubAllGlobals());

describe("Gemini のキャッシュの書き込みを止める", () => {
  test.each([
    ["gemini-4-neon", "typo_check", true],
    ["gemini-flash-lite-latest", "typo_check", true],
    ["gemini-4-neon", "work_chat", false],
    ["gemini-4-neon", "deviation_check", false],
    ["gemini-4-neon", "settings_chat", false],
    ["gemini-4-neon", "plot_advice", false],
    ["gemini-4-neon", "plot_dialogue", false],
    ["gemini-3.8-flash", "typo_check", false],
    ["gemini-2.5-pro", "typo_check", false],
  ])("%s の %s は %s", (model, feature, stops) => {
    expect(shouldStopGeminiCacheWrites(model, feature)).toBe(stops);
  });

  test("要求の一番外側に付け、思考・スキーマの設定には混ぜない", async () => {
    const sent = stubFetch(() => reply(200, OK));
    await new GeminiProvider(context()).generate(params("gemini-4-neon", "typo_check"));
    expect(sent).toHaveLength(1);
    expect(sent[0].cacheControl).toEqual({ mode: "OFF" });
    expect(sent[0].generationConfig).not.toHaveProperty("cacheControl");
  });

  test("相談では付けない", async () => {
    const sent = stubFetch(() => reply(200, OK));
    await new GeminiProvider(context()).generate(params("gemini-4-neon", "work_chat"));
    expect(sent[0]).not.toHaveProperty("cacheControl");
  });

  test("断るモデルでは外して送り直し、次からは付けない", async () => {
    const sent = stubFetch((body) =>
      "cacheControl" in body
        ? reply(400, { error: { status: "INVALID_ARGUMENT", message: "Request contains an invalid argument." } })
        : reply(200, OK)
    );
    const provider = new GeminiProvider(context());
    await provider.generate(params("gemini-4-neon", "typo_check"));
    await provider.generate(params("gemini-4-neon", "typo_check"));
    expect(sent.map((body) => "cacheControl" in body)).toEqual([true, false, false]);
  });
});
