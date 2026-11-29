import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { OllamaProvider } from "../../../src/ai/ollamaProvider";
import { LmStudioProvider } from "../../../src/ai/lmstudioProvider";
import { setStreamingSettingReader } from "../../../src/ai/ollamaStream";
import { OUTPUT_RESERVE_TOKENS } from "../../../src/ai/contextGuard";
import { resolveMaxOutputTokens } from "../../../src/ai/outputLimit";
import { toOpenAIJsonSchema } from "../../../src/ai/jsonSchema";
import { buildOllamaChatBody, decideNumCtx } from "../../../src/core/ollamaChat";
import { buildLmStudioChatBody } from "../../../src/core/lmstudioChat";
import { modelTuning } from "../../../src/core/modelTuning";
import { useMemoryTuningStore } from "../support/tuningStore";
import { jsonResponse } from "../support/aiResponses";
import type { GenerateParams } from "../../../src/ai/types";

/**
 * パソコン版の provider が送る体と、モバイル版と分け合う部品
 * （`core/ollamaChat.ts`・`core/lmstudioChat.ts`）が組む体が同じになるか。
 *
 * **同じ入力で、provider が実際に送った本文を捕まえて比べる。** 部品だけを
 * 試すと、provider の側で鍵を足したり落としたりしても気づけない。
 * 鍵の並びまで（`JSON.stringify` の文字列で）分ける前と同じであることも見る。
 */

const MODEL = "same-body-model";
const SCHEMA = { type: "object", properties: { issues: { type: "array" } }, required: ["issues"] };
const IMAGE = { mimeType: "image/png", base64: "QUJD" } as const;

beforeEach(async () => {
  await useMemoryTuningStore({});
});

afterEach(() => {
  setStreamingSettingReader(undefined);
  vi.unstubAllGlobals();
});

/** Ollama の口を立て、`/api/chat` へ送った本文を集める */
function stubOllama(): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/show")) {
        return jsonResponse({ model_info: { "test.context_length": 131_072 } });
      }
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return jsonResponse({
        message: { content: "{\"issues\":[]}" },
        done_reason: "stop",
        eval_count: 3,
        prompt_eval_count: 9,
      });
    })
  );
  return bodies;
}

describe("Ollama：provider が送る体と buildOllamaChatBody が同じ", () => {
  test("スキーマ・写真・思考を切る・出力の上限つき（流さない道）", async () => {
    setStreamingSettingReader(() => false);
    const bodies = stubOllama();
    const params: GenerateParams = {
      systemPrompt: "指示",
      userPrompt: "本文",
      model: MODEL,
      temperature: 0,
      jsonSchema: SCHEMA,
      images: [IMAGE],
      disableThinking: true,
      numCtx: 16_384,
      capOutputTokens: true,
      maxOutputTokens: 2048,
    };
    await new OllamaProvider().generate(params);
    const expected = buildOllamaChatBody({
      model: MODEL,
      system: "指示",
      user: "本文",
      images: [IMAGE],
      schema: SCHEMA,
      temperature: 0,
      numCtx: 16_384,
      numPredict: 2048,
      think: false,
    });
    expect(bodies[0]).toEqual(expected);
    // 分ける前の provider が組んでいた形（鍵の並びまで）
    expect(JSON.stringify(bodies[0])).toBe(
      JSON.stringify({
        model: MODEL,
        stream: false,
        messages: [
          { role: "system", content: "指示" },
          { role: "user", content: "本文", images: ["QUJD"] },
        ],
        options: { temperature: 0, num_ctx: 16_384, num_predict: 2048 },
        format: SCHEMA,
        think: false,
      })
    );
  });

  test("num_ctx を渡さない回は、provider と decideNumCtx が同じ長さを選ぶ", async () => {
    setStreamingSettingReader(() => false);
    const bodies = stubOllama();
    const params: GenerateParams = {
      systemPrompt: "指示".repeat(500),
      userPrompt: "本文".repeat(5000),
      model: MODEL,
      temperature: 0.3,
      plannedOutputTokens: 3000,
    };
    await new OllamaProvider().generate(params);
    const numCtx = decideNumCtx({
      promptChars: params.systemPrompt.length + params.userPrompt.length,
      contextWindow: 131_072,
      plannedOutputTokens: 3000,
      outputReserve: OUTPUT_RESERVE_TOKENS,
      measured: modelTuning("ollama", MODEL),
    });
    expect(bodies[0]).toEqual(
      buildOllamaChatBody({
        model: MODEL,
        system: params.systemPrompt,
        user: params.userPrompt,
        temperature: 0.3,
        numCtx,
      })
    );
    expect((bodies[0].options as Record<string, unknown>).num_ctx).toBe(numCtx);
  });

  test("流す道では stream だけが true に変わる（ほかは同じ）", async () => {
    setStreamingSettingReader(() => true);
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(
          [
            JSON.stringify({ message: { content: "答え" }, done: false }),
            JSON.stringify({ done: true, done_reason: "stop", eval_count: 1 }),
          ].join("\n") + "\n",
          { status: 200 }
        );
      })
    );
    await new OllamaProvider().generate({
      systemPrompt: "指示",
      userPrompt: "本文",
      model: MODEL,
      temperature: 0,
      disableThinking: true,
      numCtx: 8192,
    });
    expect(bodies[0]).toEqual({
      ...buildOllamaChatBody({
        model: MODEL,
        system: "指示",
        user: "本文",
        temperature: 0,
        numCtx: 8192,
        think: false,
      }),
      stream: true,
    });
  });
});

/** LM Studio の口を立て、`/chat/completions` へ送った本文を集める */
function stubLmStudio(): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("/chat/completions")) {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return jsonResponse({
          choices: [{ message: { content: "答え" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        });
      }
      return jsonResponse({ error: "Unexpected endpoint" }, 404);
    })
  );
  return bodies;
}

describe("LM Studio：provider が送る体と buildLmStudioChatBody が同じ", () => {
  test("スキーマ・写真・思考を切る・見込みの上限つき", async () => {
    const bodies = stubLmStudio();
    const result = await new LmStudioProvider().generate({
      systemPrompt: "指示",
      userPrompt: "本文",
      model: MODEL,
      temperature: 0,
      jsonSchema: SCHEMA,
      images: [IMAGE],
      disableThinking: true,
      maxOutputTokens: 4096,
    });
    expect(result.text).toBe("答え");
    expect(bodies[0]).toEqual(
      buildLmStudioChatBody({
        model: MODEL,
        system: "指示",
        user: "本文",
        images: [IMAGE],
        schema: SCHEMA,
        temperature: 0,
        maxTokens: 4096,
        disableThinking: true,
      })
    );
    // 分ける前の provider が組んでいた形（鍵の並びまで）
    expect(JSON.stringify(bodies[0])).toBe(
      JSON.stringify({
        model: MODEL,
        messages: [
          { role: "system", content: "指示" },
          {
            role: "user",
            content: [
              { type: "text", text: "本文" },
              { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
            ],
          },
        ],
        temperature: 0,
        max_tokens: 4096,
        stream: false,
        response_format: {
          type: "json_schema",
          json_schema: { name: "novelai_result", strict: true, schema: toOpenAIJsonSchema(SCHEMA) },
        },
        chat_template_kwargs: { enable_thinking: false },
        reasoning_effort: "none",
      })
    );
  });

  test("上限を渡さない回は、設定の上限で送る", async () => {
    const bodies = stubLmStudio();
    await new LmStudioProvider().generate({
      systemPrompt: "指示",
      userPrompt: "本文",
      model: MODEL,
      temperature: 0.5,
    });
    expect(bodies[0]).toEqual(
      buildLmStudioChatBody({
        model: MODEL,
        system: "指示",
        user: "本文",
        temperature: 0.5,
        maxTokens: resolveMaxOutputTokens(),
      })
    );
  });
});
