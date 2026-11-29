import { describe, expect, test } from "vitest";
import {
  UNKNOWN_CONTEXT_WINDOW,
  buildOllamaChatBody,
  decideNumCtx,
  effectiveContextWindow,
  isGenerationModel,
  isModelLoadFailure,
  numCtxFromSetting,
  parseOllamaChatResponse,
  parseOllamaShow,
  parseOllamaTags,
  thinkOptionFor,
  willStreamChatWith,
} from "../../../src/core/ollamaChat";
import { contextSizeForPrompt } from "../../../src/core/contextSize";
import { REPEATED_ELEMENT_LIMIT } from "../../../src/core/repeatedElements";
import { ndjson } from "../support/aiResponses";

/**
 * モバイル版と分け合う Ollama の部品（`core/ollamaChat.ts`）。
 *
 * パソコン版と同じ体になることは `test/unit/ai/ollamaChatBodySame.test.ts` が、
 * vscode などへ届かないことは `test/unit/cross/localLlmCoreReach.test.ts` が見る。
 * ここは部品そのものの主な道。
 */

describe("buildOllamaChatBody", () => {
  const base = { model: "gemma4:e4b", system: "指示", user: "本文", numCtx: 16_384 };

  test("num_ctx を必ず options に入れ、stream は既定で false", () => {
    const body = buildOllamaChatBody(base);
    expect(body.stream).toBe(false);
    expect((body.options as Record<string, unknown>).num_ctx).toBe(16_384);
    expect(body.messages).toEqual([
      { role: "system", content: "指示" },
      { role: "user", content: "本文" },
    ]);
  });

  test("スキーマは format へ、think:false はそのまま、num_predict と num_batch は渡したときだけ", () => {
    const schema = { type: "object", properties: { a: { type: "string" } } };
    const body = buildOllamaChatBody({
      ...base,
      schema,
      think: false,
      numPredict: 2048,
      numBatch: 2048,
      temperature: 0,
    });
    expect(body.format).toBe(schema);
    expect(body.think).toBe(false);
    expect(body.options).toEqual({
      temperature: 0,
      num_ctx: 16_384,
      num_batch: 2048,
      num_predict: 2048,
    });
    const plain = buildOllamaChatBody(base);
    expect("format" in plain).toBe(false);
    expect("think" in plain).toBe(false);
    expect("num_predict" in (plain.options as object)).toBe(false);
    expect("num_batch" in (plain.options as object)).toBe(false);
  });

  test("写真は images に base64 で、空の道具は送らない", () => {
    const body = buildOllamaChatBody({
      ...base,
      images: [{ mimeType: "image/png", base64: "QUJD" }],
      tools: [],
    });
    expect((body.messages as unknown[])[1]).toEqual({
      role: "user",
      content: "本文",
      images: ["QUJD"],
    });
    expect("tools" in body).toBe(false);
  });
});

describe("thinkOptionFor・willStreamChatWith", () => {
  test("流さない道では disableThinking が think:false になる", () => {
    expect(thinkOptionFor({ disableThinking: true }, false)).toBe(false);
    expect(thinkOptionFor({}, false)).toBeUndefined();
  });

  test("流せて思考を受け取る口があるときは切らない", () => {
    expect(thinkOptionFor({ disableThinking: true, onThinking: () => {} }, true)).toBeUndefined();
  });

  test("流すかどうかは設定の値と disableStreaming で決まる", () => {
    expect(willStreamChatWith(true, {})).toBe(true);
    expect(willStreamChatWith(true, { disableStreaming: true })).toBe(false);
    expect(willStreamChatWith(false, {})).toBe(false);
  });
});

describe("decideNumCtx", () => {
  test("呼び出し側 → 作者の設定（0は無し）→ 見積もり の順", () => {
    const common = { promptChars: 1000, outputReserve: 8192, contextWindow: 131_072 };
    expect(decideNumCtx({ ...common, callerNumCtx: 4096, configuredNumCtx: 8192 })).toBe(4096);
    expect(decideNumCtx({ ...common, configuredNumCtx: 8192 })).toBe(8192);
    expect(decideNumCtx({ ...common, configuredNumCtx: 0 })).toBe(
      contextSizeForPrompt({ promptChars: 1000, outputTokens: 8192, contextWindow: 131_072 })
    );
  });

  test("出力の見込みは 見込み → 実上限 → 予備 の順で読む", () => {
    const common = { promptChars: 30_000, outputReserve: 8192, contextWindow: 262_144 };
    const expected = (outputTokens: number) =>
      contextSizeForPrompt({ promptChars: 30_000, outputTokens, contextWindow: 262_144 });
    expect(decideNumCtx({ ...common, plannedOutputTokens: 2000, maxOutputTokens: 60_000 })).toBe(
      expected(2000)
    );
    expect(decideNumCtx({ ...common, maxOutputTokens: 60_000 })).toBe(expected(60_000));
    expect(decideNumCtx({ ...common })).toBe(expected(8192));
  });

  test("モデルの上限が分からなければ 8192 で頭打ちにする", () => {
    expect(UNKNOWN_CONTEXT_WINDOW).toBe(8192);
    expect(decideNumCtx({ promptChars: 200_000, outputReserve: 8192 })).toBe(8192);
  });

  test("設定の値の読み方と、実効の上限", () => {
    expect(numCtxFromSetting(0)).toBeUndefined();
    expect(numCtxFromSetting(undefined)).toBeUndefined();
    expect(numCtxFromSetting(8192)).toBe(8192);
    expect(effectiveContextWindow(262_144, 8192)).toBe(8192);
    expect(effectiveContextWindow(8192, 262_144)).toBe(8192);
    expect(effectiveContextWindow(8192, undefined)).toBe(8192);
  });
});

describe("parseOllamaShow・parseOllamaTags・モデルの見分け", () => {
  test("/api/show の長さ・大きさ・対応機能・部品の内訳を API の答えから読む", () => {
    const shown = parseOllamaShow({
      capabilities: ["completion", "vision"],
      details: { parameter_size: "8.0B" },
      model_info: {
        "general.architecture": "gemma4",
        "gemma4.context_length": 131_072,
        "gemma4.expert_count": 128,
        "gemma4.expert_used_count": 8,
      },
    });
    expect(shown?.contextLength).toBe(131_072);
    expect(shown?.parameterSize).toBe("8.0B");
    expect(shown?.capabilities).toEqual(["completion", "vision"]);
    expect(shown?.imageInput).toBe(true);
    expect(shown?.experts).toBeDefined();
  });

  test("長さが読めなければ 4096、申告が無ければ写真は「分からない」", () => {
    const shown = parseOllamaShow({});
    expect(shown?.contextLength).toBe(4096);
    expect(shown?.parameterSize).toBeNull();
    expect(shown && "imageInput" in shown).toBe(false);
    expect(parseOllamaShow("壊れた")).toBeUndefined();
  });

  test("/api/tags は名前のある行だけを読む", () => {
    expect(
      parseOllamaTags({
        models: [
          { name: "gemma4:e4b", details: { parameter_size: "8.0B" }, capabilities: ["completion"] },
          { size: 1 },
        ],
      })
    ).toEqual([{ name: "gemma4:e4b", parameterSize: "8.0B", capabilities: ["completion"] }]);
    expect(parseOllamaTags(null)).toEqual([]);
  });

  test("埋め込みモデルとモデルを載せられなかった応答を見分ける", () => {
    expect(isGenerationModel("bge-m3", ["embedding"])).toBe(false);
    expect(isGenerationModel("gemma4", ["completion"])).toBe(true);
    expect(isGenerationModel("nomic-embed-text", undefined)).toBe(false);
    expect(isModelLoadFailure("llama-server process has terminated: error loading model")).toBe(true);
    expect(isModelLoadFailure("HTTP 500")).toBe(false);
  });
});

describe("parseOllamaChatResponse", () => {
  test("JSON 1つ（stream:false）を読む", () => {
    const parsed = parseOllamaChatResponse(
      JSON.stringify({
        message: { content: "答え", thinking: "考え" },
        done_reason: "stop",
        eval_count: 3,
        prompt_eval_count: 9,
        eval_duration: 2_000_000,
      })
    );
    expect(parsed).toMatchObject({
      ok: true,
      text: "答え",
      thinking: "考え",
      doneReason: "stop",
      evalCount: 3,
      promptEvalCount: 9,
      truncated: false,
      outputDurationMs: 2,
    });
  });

  test("NDJSON（流す道の全部）を読み、思考は本文に混ぜない", () => {
    const parsed = parseOllamaChatResponse(
      ndjson([
        { message: { content: "", thinking: "考" }, done: false },
        { message: { content: "答" }, done: false },
        { message: { content: "え" }, done: false },
        { done: true, done_reason: "stop", eval_count: 2, prompt_eval_count: 5 },
      ])
    );
    expect(parsed).toMatchObject({
      ok: true,
      text: "答え",
      thinking: "考",
      doneReason: "stop",
      evalCount: 2,
      promptEvalCount: 5,
      truncated: false,
    });
  });

  test("上限で切れた答えは truncated（done_reason=length）", () => {
    const one = parseOllamaChatResponse(
      JSON.stringify({ message: { content: "途中まで" }, done_reason: "length" })
    );
    expect(one).toMatchObject({ ok: true, truncated: true, doneReason: "length" });
    const lines = parseOllamaChatResponse(
      ndjson([
        { message: { content: "途中" }, done: false },
        { done: true, done_reason: "length" },
      ])
    );
    expect(lines).toMatchObject({ ok: true, truncated: true, doneReason: "length" });
  });

  test("バイト表記のまま返った字を戻し、戻したことを notes に返す", () => {
    const parsed = parseOllamaChatResponse(
      JSON.stringify({ message: { content: "<0xE5><0x9B><0xAE>を置く" }, done_reason: "stop" })
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.text).toBe("囮を置く");
    expect(parsed.repairedBytes).toBe(1);
    expect(parsed.notes).toEqual(["バイト表記のまま返った文字を 1 箇所戻しました。"]);
  });

  test("上限まで同じ要素を繰り返した答えは、切り戻して閉じ、切れたことにしない", () => {
    const first = JSON.stringify({ line: 1, target: "いますい", suggestion: "います" });
    const repeated = JSON.stringify({ line: 2, target: "癇癪", suggestion: "癇嘶" });
    const items = [first, ...Array.from({ length: REPEATED_ELEMENT_LIMIT + 5 }, () => repeated)];
    const content = `{"issues":[${items.join(",")},{"line":2,"tar`;
    const parsed = parseOllamaChatResponse(
      JSON.stringify({ message: { content }, done_reason: "length", eval_count: 11264 })
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.truncated).toBe(false);
    expect(parsed.repetitionSalvaged).toBe(true);
    expect(parsed.stoppedEarly?.reason).toBe("repetition");
    const issues = (JSON.parse(parsed.text) as { issues: unknown[] }).issues;
    expect(issues[0]).toEqual(JSON.parse(first));
    expect(issues.length).toBeLessThan(items.length);
    expect(parsed.notes.length).toBe(1);
  });

  test("エラー文・無いモデル・空の本文・壊れた字を、それぞれの種類で返す", () => {
    expect(parseOllamaChatResponse(JSON.stringify({ error: "model 'x' not found" }))).toMatchObject({
      ok: false,
      kind: "model_not_found",
    });
    expect(parseOllamaChatResponse(JSON.stringify({ error: "boom" }))).toMatchObject({
      ok: false,
      kind: "error",
      detail: "boom",
    });
    expect(
      parseOllamaChatResponse(JSON.stringify({ message: { content: "  " }, done_reason: "stop" }))
    ).toMatchObject({ ok: false, kind: "empty" });
    expect(parseOllamaChatResponse("{壊れた")).toMatchObject({ ok: false, kind: "malformed" });
    expect(parseOllamaChatResponse("")).toMatchObject({ ok: false, kind: "malformed" });
  });
});
