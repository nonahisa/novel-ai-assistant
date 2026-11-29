import { describe, expect, test } from "vitest";
import {
  buildLmStudioChatBody,
  formatParameterCount,
  llamaServerModels,
  parseLmStudioChatResponse,
  parseLmStudioModels,
  parseLmStudioNativeModels,
  parseParameterSize,
} from "../../../src/core/lmstudioChat";
import { toOpenAIJsonSchema } from "../../../src/ai/jsonSchema";

/**
 * モバイル版と分け合う LM Studio の部品（`core/lmstudioChat.ts`）。
 * パソコン版と同じ体になることは `test/unit/ai/ollamaChatBodySame.test.ts` が見る。
 */

describe("buildLmStudioChatBody", () => {
  const base = { model: "google/gemma-4-e4b", system: "指示", user: "本文", maxTokens: 4096 };

  test("OpenAI 互換の形で、stream:false と max_tokens を入れる", () => {
    expect(buildLmStudioChatBody({ ...base, temperature: 0 })).toEqual({
      model: "google/gemma-4-e4b",
      messages: [
        { role: "system", content: "指示" },
        { role: "user", content: "本文" },
      ],
      temperature: 0,
      max_tokens: 4096,
      stream: false,
    });
  });

  test("スキーマは json_schema（toOpenAIJsonSchema を通す）、思考を切るときは2つ添える", () => {
    const schema = { type: "object", properties: { a: { type: "string" } } };
    const body = buildLmStudioChatBody({ ...base, schema, disableThinking: true });
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: { name: "novelai_result", strict: true, schema: toOpenAIJsonSchema(schema) },
    });
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(body.reasoning_effort).toBe("none");
    const plain = buildLmStudioChatBody(base);
    expect("response_format" in plain).toBe(false);
    expect("chat_template_kwargs" in plain).toBe(false);
  });
});

describe("parseLmStudioChatResponse", () => {
  test("本文・使った量・切れた見分けを読む", () => {
    expect(
      parseLmStudioChatResponse({
        choices: [{ message: { content: "答え" }, finish_reason: "length" }],
        usage: { prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } },
      })
    ).toEqual({
      ok: true,
      text: "答え",
      finishReason: "length",
      truncated: true,
      inputTokens: 10,
      outputTokens: 3,
      cachedInputTokens: 4,
    });
  });

  test("選択肢が無ければ malformed、本文が空なら empty（finish_reason を添える）", () => {
    expect(parseLmStudioChatResponse({ choices: [] })).toEqual({ ok: false, kind: "malformed" });
    expect(
      parseLmStudioChatResponse({ choices: [{ message: { content: null }, finish_reason: "length" }] })
    ).toEqual({ ok: false, kind: "empty", detail: "finish_reason=length" });
  });
});

describe("モデルの一覧（/v1/models と /api/v0/models）", () => {
  const v1 = {
    data: [{ id: "qwen3-30b-a3b" }, { id: "text-embedding-nomic" }, { id: "google/gemma-4-e4b" }, { id: "" }],
  };
  const nativeJson = {
    data: [
      { id: "google/gemma-4-e4b", type: "vlm", state: "loaded", max_context_length: 131_072, loaded_context_length: 32_768 },
      { id: "qwen3-30b-a3b", type: "llm", state: "not-loaded", max_context_length: 262_144 },
      { id: "text-embedding-nomic", type: "embeddings", state: "loaded" },
    ],
  };

  test("埋め込みを除き、名前の順に、読み込んだ長さ・大きさ・種別を読む", () => {
    const native = parseLmStudioNativeModels(nativeJson);
    expect(parseLmStudioModels(v1, native)).toEqual([
      {
        id: "google/gemma-4-e4b",
        // 名前の「e4b」から読む（パソコン版と同じ読み方）
        parameterSize: "4B",
        loadedContextLength: 32_768,
        maxContextWindow: 131_072,
        loaded: true,
        imageInput: true,
      },
      {
        id: "qwen3-30b-a3b",
        parameterSize: "30B",
        maxContextWindow: 262_144,
        loaded: false,
        imageInput: false,
      },
    ]);
  });

  test("native が読めなければ、長さも状況も「分からない」のまま", () => {
    expect(parseLmStudioModels(v1)).toEqual([
      { id: "google/gemma-4-e4b", parameterSize: "4B" },
      { id: "qwen3-30b-a3b", parameterSize: "30B" },
    ]);
  });

  test("llama-server の meta と /props から補う（別名の合うモデルだけにスロットの長さ）", () => {
    const models = {
      data: [
        { id: "a", meta: { n_ctx: 65_536, n_params: 25_233_142_046 } },
        { id: "b", meta: { n_ctx: 8192 } },
      ],
    };
    const map = llamaServerModels(models, {
      default_generation_settings: { n_ctx: 16_384 },
      model_alias: "a",
    });
    expect(map?.get("a")).toEqual({ id: "a", state: "loaded", loaded_context_length: 16_384, n_params: 25_233_142_046 });
    expect(map?.get("b")).toEqual({ id: "b", state: "loaded", loaded_context_length: 8192 });
    expect(llamaServerModels({ data: [{ id: "c" }] }, undefined)).toBeUndefined();
  });

  test("大きさの表記", () => {
    expect(formatParameterCount(25_233_142_046)).toBe("25.2B");
    expect(formatParameterCount(270_000_000)).toBe("270M");
    expect(formatParameterCount(undefined)).toBeNull();
    expect(parseParameterSize("preview/gemma-4-31B-it")).toBe("31B");
    expect(parseParameterSize("no-size")).toBeNull();
  });
});
