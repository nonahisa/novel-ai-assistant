/**
 * モデルを替えた直後に Ollama が読み込みで失敗したときだけ、1回だけ送り直す
 * （作者の答え 2026-12-06「要る」。2026-12-05 の測りで見つけ、2026-12-06 に再現した）。
 *
 * 再現（Ollama 0.40.21、gemma4 の e4b→26b、26b→31b）：前のモデルを外した直後に次のモデルへ
 * 送ると、4回のうち2回 HTTP 500 で落ちた。中身は「llama-server process has terminated:
 * exit status 0xc0000409」と「llama-server reported out-of-memory during startup」。
 * どちらも同じ要求をもう一度送ると通った。
 *
 * 何を見張るか：
 * - 読み込みの失敗（`isModelLoadFailure`）のときだけ、1回だけ送り直して答えを返す
 * - 2回続けて失敗したら、今までどおり model_load_failed で止める（何度も送らない）
 * - 読み込みと関係のない 500 は送り直さない
 * - 流す道（既定）でも、まとめて受け取る道でも同じ
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { OllamaProvider } from "../../../src/ai/ollamaProvider";
import { isModelLoadFailure } from "../../../src/core/ollamaChat";
import { setStreamingSettingReader } from "../../../src/ai/ollamaStream";
import { workspace } from "../support/vscodeStub";

const params = {
  systemPrompt: "system",
  userPrompt: "user",
  model: "test-model",
  temperature: 0.2,
  numCtx: 16384,
};

/** 再現で返った本文（2026-12-06、この PC の Ollama 0.40.21） */
const CRASH =
  '{"error":"llama-server process has terminated: exit status 0xc0000409: The system detected an overrun of a stack-based buffer in this application."}';
const STARTUP_OOM =
  '{"error":"llama-server startup failed before projector CPU offload retry: llama-server reported out-of-memory during startup: ggml_backend_cpu_buffer_type_alloc_buffer: failed to allocate buffer of size 1234"}';

function okBody(streaming: boolean): Response {
  const done = { message: { content: "はい" }, done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 2 };
  return new Response(streaming ? `${JSON.stringify(done)}\n` : JSON.stringify(done), {
    status: 200,
    headers: { "Content-Type": streaming ? "application/x-ndjson" : "application/json" },
  });
}

/** /api/chat だけ数え、ほかの道（/api/show・/api/ps）は空の返事で通す */
function fakeOllama(chatReplies: Array<() => Response>) {
  let chats = 0;
  const fetchMock = vi.fn(async (url: string) => {
    if (!String(url).endsWith("/api/chat")) return new Response("{}", { status: 200 });
    const reply = chatReplies[Math.min(chats, chatReplies.length - 1)];
    chats++;
    return reply();
  });
  vi.stubGlobal("fetch", fetchMock);
  return { chats: () => chats };
}

beforeEach(() => {
  workspace.getConfiguration = () => ({
    get: <T>(_key: string, defaultValue: T): T => defaultValue,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setStreamingSettingReader(undefined);
});

describe("再現で返った本文を、読み込みの失敗と判る", () => {
  test("0xc0000409 で落ちた・起動中のメモリ不足", () => {
    expect(isModelLoadFailure(CRASH)).toBe(true);
    expect(isModelLoadFailure(STARTUP_OOM)).toBe(true);
  });
});

for (const streaming of [false, true]) {
  describe(`読み込みの失敗のときだけ1回送り直す（${streaming ? "流す道" : "まとめて受け取る道"}）`, () => {
    beforeEach(() => setStreamingSettingReader(() => streaming));

    test("1回目が読み込みの失敗なら、送り直して答えを返す", async () => {
      const ollama = fakeOllama([() => new Response(CRASH, { status: 500 }), () => okBody(streaming)]);
      const result = await new OllamaProvider().generate(params);
      expect(result.text).toBe("はい");
      expect(ollama.chats()).toBe(2);
    });

    test("起動中のメモリ不足も同じ", async () => {
      const ollama = fakeOllama([() => new Response(STARTUP_OOM, { status: 500 }), () => okBody(streaming)]);
      const result = await new OllamaProvider().generate(params);
      expect(result.text).toBe("はい");
      expect(ollama.chats()).toBe(2);
    });

    test("2回続けて失敗したら、送り直しは1回で止め、読み込みの失敗として返す", async () => {
      const ollama = fakeOllama([() => new Response(CRASH, { status: 500 })]);
      await expect(new OllamaProvider().generate(params)).rejects.toMatchObject({ kind: "model_load_failed" });
      expect(ollama.chats()).toBe(2);
    });

    test("読み込みと関係のない 500 は送り直さない", async () => {
      const ollama = fakeOllama([() => new Response('{"error":"invalid options: num_predict"}', { status: 500 })]);
      await expect(new OllamaProvider().generate(params)).rejects.toMatchObject({ kind: "bad_response" });
      expect(ollama.chats()).toBe(1);
    });
  });
}
