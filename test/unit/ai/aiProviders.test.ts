import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import "../support/sweepTimeout";
import type { ExtensionContext } from "vscode";
import { OllamaProvider } from "../../../src/ai/ollamaProvider";
import {
  ClaudeProvider,
  toClaudeAIError,
} from "../../../src/ai/claudeProvider";
import { OpenAIProvider } from "../../../src/ai/openaiProvider";
import { GeminiProvider } from "../../../src/ai/geminiProvider";
import { LmStudioProvider } from "../../../src/ai/lmstudioProvider";
import { AIError, isRefusalError, recoveryForAIError } from "../../../src/ai/types";
import { setStreamingSettingReader } from "../../../src/ai/ollamaStream";
import { workspace } from "../support/vscodeStub";
import { jsonResponse } from "../support/aiResponses";

const ollamaParams = {
  systemPrompt: "system",
  userPrompt: "user",
  model: "test-model",
  temperature: 0.2,
  numCtx: 16384,
};

function ollamaResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      message: { content },
      done_reason: "stop",
      prompt_eval_count: 100,
      eval_count: 20,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

function claudeContext(): ExtensionContext {
  // モデルごとの対応状況を覚える置き場。テストごとに独立させる
  const stored = new Map<string, unknown>();
  return {
    secrets: {
      get: async () => "test-api-key",
      store: async () => undefined,
      delete: async () => undefined,
    },
    globalState: {
      get: (key: string) => stored.get(key),
      update: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
    },
  } as unknown as ExtensionContext;
}

const claudeModel = {
  id: "test-model",
  type: "model",
  display_name: "Test model",
  created_at: "2026-01-01T00:00:00Z",
  max_input_tokens: 200000,
  max_tokens: 8192,
  capabilities: {
    batch: { supported: false },
    citations: { supported: false },
    code_execution: { supported: false },
    context_management: {
      supported: false,
      clear_thinking_20251015: null,
      clear_tool_uses_20250919: null,
      compact_20260112: null,
    },
    effort: {
      supported: false,
      high: { supported: false },
      medium: { supported: false },
      low: { supported: false },
      max: { supported: false },
      xhigh: null,
    },
    image_input: { supported: false },
    pdf_input: { supported: false },
    structured_outputs: { supported: false },
    thinking: {
      supported: true,
      types: {
        adaptive: { supported: true },
        enabled: { supported: true },
      },
    },
  },
};

function claudeMessage(
  content: string,
  stopReason: "end_turn" | "refusal" | "schema_enforcement_failed" | null = "end_turn"
) {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "test-model",
    content: content ? [{ type: "text", text: content }] : [],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("AIプロバイダ境界", () => {
  beforeEach(() => {
    workspace.getConfiguration = () => ({
      get: <T>(_key: string, defaultValue: T): T => defaultValue,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("Ollamaへコンテキスト長・JSONスキーマ・思考無効を送る", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.options.num_ctx).toBe(16384);
      expect(body.format).toEqual({ type: "object" });
      expect(body.think).toBe(false);
      return new Response(
        JSON.stringify({
          message: { content: '{"characters":[]}' },
          done_reason: "stop",
          prompt_eval_count: 100,
          eval_count: 20,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await new OllamaProvider().generate({
      systemPrompt: "system",
      userPrompt: "user",
      model: "test-model",
      temperature: 0.2,
      numCtx: 16384,
      jsonSchema: { type: "object" },
      disableThinking: true,
    });

    expect(result.text).toBe('{"characters":[]}');
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 20 });
    expect(result.truncated).toBe(false);
  });

  /**
   * 読み込みと書き出しの時間の内訳を拾う（設計書6.8.19。ノートPCの実機、
   * 2026-09-23）。CPUだけの機械では読み込みが時間の大半で、押す前の目安に
   * 要る。Ollama は**ナノ秒**で返すので、ミリ秒へ直して渡す。
   */
  test("Ollamaが申告した読み込み・書き出しの時間を、ミリ秒で拾う", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: { content: '{"characters":[]}' },
              done_reason: "stop",
              prompt_eval_count: 9_400,
              eval_count: 800,
              prompt_eval_duration: 361_500_000_000,
              eval_duration: 123_000_000_000,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
      )
    );

    const result = await new OllamaProvider().generate({
      systemPrompt: "system",
      userPrompt: "user",
      model: "test-model",
      temperature: 0.2,
      numCtx: 16384,
    });

    expect(result.usage).toEqual({
      inputTokens: 9_400,
      outputTokens: 800,
      inputDurationMs: 361_500,
      outputDurationMs: 123_000,
    });
  });

  test("時間の欄が壊れていても、応答は捨てない（内訳を置かないだけ）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: { content: '{"characters":[]}' },
              done_reason: "stop",
              prompt_eval_count: 100,
              eval_count: 20,
              prompt_eval_duration: "速い",
              eval_duration: 0,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
      )
    );

    const result = await new OllamaProvider().generate({
      systemPrompt: "system",
      userPrompt: "user",
      model: "test-model",
      temperature: 0.2,
      numCtx: 16384,
    });

    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 20 });
  });

  /**
   * 宛先の設定は、以前はワークスペース（作品リポジトリ）からも書けた。
   * `machine` スコープにして塞いだうえで、**万一差し替えられていたら
   * 作者の目に触れる**ようにしておく（保険）。
   */
  test("既定と違う宛先のときは、接続の知らせに宛先を出す", async () => {
    workspace.getConfiguration = () => ({
      get: <T>(key: string, defaultValue: T): T =>
        key === "ollama.endpoint" ? ("http://192.168.1.9:11434" as T) : defaultValue,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ models: [{ name: "test-model" }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
      )
    );

    const result = await new OllamaProvider().testConnection();

    expect(result.ok).toBe(true);
    expect(result.message).toContain("192.168.1.9");
  });

  test("既定の宛先なら、知らせに宛先を出さない（普段の画面を汚さない）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ models: [{ name: "test-model" }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          })
      )
    );

    const result = await new OllamaProvider().testConnection();

    expect(result.message).toBe("Ollamaに接続しました（モデル 1 件）");
  });

  /**
   * **`num_predict` は普段は送らない**（設計書6.58.2）。測定
   * （`features/measureContext.ts`）だけが例外で `capOutputTokens` を
   * 立てる（設計書6.65.14の4）。この2つを対で確かめないと、旗が
   * 実際には何も送っていないのに通った気になりかねない。
   */
  test("capOutputTokensが無ければ、num_predictを送らない（既定の生成）", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.options.num_predict).toBeUndefined();
      return ollamaResponse("ok");
    });
    vi.stubGlobal("fetch", fetchMock);

    await new OllamaProvider().generate({
      ...ollamaParams,
      maxOutputTokens: 4096,
    });

    expect(fetchMock).toHaveBeenCalled();
  });

  test("capOutputTokensを立てたときだけ、maxOutputTokensをnum_predictとして送る", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.options.num_predict).toBe(4096);
      return ollamaResponse("ok");
    });
    vi.stubGlobal("fetch", fetchMock);

    await new OllamaProvider().generate({
      ...ollamaParams,
      maxOutputTokens: 4096,
      capOutputTokens: true,
    });

    expect(fetchMock).toHaveBeenCalled();
  });

  test("capOutputTokensを立てても、maxOutputTokensが無ければnum_predictを送らない", async () => {
    // 送る値が無いのに 0 やNaNを送ると、モデルによっては0行で切られる
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.options.num_predict).toBeUndefined();
      return ollamaResponse("ok");
    });
    vi.stubGlobal("fetch", fetchMock);

    await new OllamaProvider().generate({
      ...ollamaParams,
      capOutputTokens: true,
    });

    expect(fetchMock).toHaveBeenCalled();
  });

  test("numCtxを渡さない呼び出しでも、プロンプトが収まる大きさを確保する", async () => {
    // generate の呼び出し15か所のうち11か所が numCtx を渡しておらず、
    // 既定の 8192 のまま送っていた（0.22.14で判明）。チャンクはモデル可変で
    // 20,000字になりうるので、入力が黙って切り捨てられる
    const longPrompt = "あ".repeat(30000);
    let sentNumCtx = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/api/show")) {
          return jsonResponse({ model_info: { "gemma4.context_length": 131072 } });
        }
        sentNumCtx = JSON.parse(String(init?.body)).options.num_ctx;
        return ollamaResponse("ok");
      })
    );

    await new OllamaProvider().generate({
      systemPrompt: "system",
      userPrompt: longPrompt,
      model: "test-model",
      temperature: 0.2,
    });

    // 日本語1文字あたり 1/0.7 トークンと見積もる。30,000字は約42,858トークン
    expect(sentNumCtx).toBeGreaterThanOrEqual(Math.ceil(30000 / 0.7));
    // モデルの上限は超えない（超えた分はモデル側で黙って切り捨てられる）
    expect(sentNumCtx).toBeLessThanOrEqual(131072);
  });

  test("numCtxを明示した呼び出しは、その値のまま送る（見積りへ回さない）", async () => {
    // 明示している4か所は送るものを分かったうえで決めている。
    // 見積りで上書きすると、そちらの積み上げが無意味になる
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/show")) {
        return jsonResponse({ model_info: { "gemma4.context_length": 131072 } });
      }
      expect(JSON.parse(String(init?.body)).options.num_ctx).toBe(16384);
      return ollamaResponse("ok");
    });
    vi.stubGlobal("fetch", fetchMock);

    await new OllamaProvider().generate({
      ...ollamaParams,
      userPrompt: "あ".repeat(30000),
    });

    // /api/show を引きにいかない。明示経路の挙動は一切変わらない
    expect(fetchMock.mock.calls.every(([url]) => !url.endsWith("/api/show"))).toBe(
      true
    );
  });

  test("モデル情報が取れないときは8192で頭打ちになる（従来と同じ）", async () => {
    // /api/show が失敗しても悪化はさせない。従来の固定値と同じ値に落ちる
    let sentNumCtx = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/api/show")) {
          return new Response("", { status: 500 });
        }
        sentNumCtx = JSON.parse(String(init?.body)).options.num_ctx;
        return ollamaResponse("ok");
      })
    );

    await new OllamaProvider().generate({
      systemPrompt: "system",
      userPrompt: "あ".repeat(30000),
      model: "test-model",
      temperature: 0.2,
    });

    expect(sentNumCtx).toBe(8192);
  });

  test("Ollamaは呼び出し元のキャンセルをabortedとして返す", async () => {
    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new DOMException("中止", "AbortError");
    }));

    await expect(
      new OllamaProvider().generate({ ...ollamaParams, signal: controller.signal })
    ).rejects.toMatchObject({ kind: "aborted" });
  });

  test("Ollamaは開始前に中止されたsignalをfetchへ中止済みで渡す", async () => {
    const controller = new AbortController();
    controller.abort();
    let receivedSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      receivedSignal = init?.signal ?? undefined;
      if (receivedSignal?.aborted) {
        throw new DOMException("中止", "AbortError");
      }
      return ollamaResponse("ok");
    }));

    await expect(
      new OllamaProvider().generate({ ...ollamaParams, signal: controller.signal })
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(receivedSignal?.aborted).toBe(true);
  });

  test("Ollamaは内部タイムアウトによる中止をtimeoutとして返す", async () => {
    // **0秒ではなく、いちばん短い正の秒数を使う。** 待ち時間の解決は
    // `core/modelTuning.ts` に寄せてあり、0や負や非数は「壊れた設定」として
    // 既定へ落とす（手で settings.json を書き換えて即失敗する状態を作れないように）。
    // ここで見たいのは「内側の時計が切れたらtimeoutを返す」ことなので、1ミリ秒でよい
    workspace.getConfiguration = () => ({
      get: <T>(key: string, defaultValue: T): T =>
        key === "ollama.timeoutSeconds" ? (0.001 as T) : defaultValue,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("中止", "AbortError"));
          });
        })
      )
    );

    await expect(new OllamaProvider().generate(ollamaParams)).rejects.toMatchObject({
      kind: "timeout",
    });
  });

  test("Ollamaはtimeout後の呼び出し元キャンセル競合でもtimeoutを返す", async () => {
    vi.useFakeTimers();
    workspace.getConfiguration = () => ({
      get: <T>(key: string, defaultValue: T): T =>
        key === "ollama.timeoutSeconds" ? (1 as T) : defaultValue,
    });
    const caller = new AbortController();
    const pending = deferred<Response>();
    let fetchSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
      fetchSignal = init?.signal ?? undefined;
      return pending.promise;
    }));

    const request = new OllamaProvider().generate({ ...ollamaParams, signal: caller.signal });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchSignal?.aborted).toBe(true);
    caller.abort();
    pending.reject(new DOMException("中止", "AbortError"));

    await expect(request).rejects.toMatchObject({ kind: "timeout" });
  });

  test("Ollamaは完了後にタイマーと呼び出し元のlistenerを解除する", async () => {
    vi.useFakeTimers();
    workspace.getConfiguration = () => ({
      get: <T>(key: string, defaultValue: T): T =>
        key === "ollama.timeoutSeconds" ? (1 as T) : defaultValue,
    });
    const caller = new AbortController();
    let fetchSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      fetchSignal = init?.signal ?? undefined;
      return ollamaResponse("ok");
    }));

    await expect(
      new OllamaProvider().generate({ ...ollamaParams, signal: caller.signal })
    ).resolves.toMatchObject({ text: "ok" });
    caller.abort();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchSignal?.aborted).toBe(false);
  });

  test.each([
    [404, "model_not_found"],
    [500, "bad_response"],
  ])("OllamaのHTTP %iを%sとして返す", async (status, kind) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("error", { status })));

    await expect(new OllamaProvider().generate(ollamaParams)).rejects.toMatchObject({ kind });
  });

  test("Ollamaは空白だけの応答をbad_responseとして返す", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ollamaResponse(" \n\t ")));

    await expect(new OllamaProvider().generate(ollamaParams)).rejects.toMatchObject({
      kind: "bad_response",
    });
  });

  test.each([
    ["壊れたJSON", new Response("{", { status: 200 })],
    ["nullの応答envelope", new Response("null", { status: 200 })],
  ])("Ollamaは%sをbad_responseとして返す", async (_label, response) => {
    vi.stubGlobal("fetch", vi.fn(async () => response));

    await expect(new OllamaProvider().generate(ollamaParams)).rejects.toMatchObject({
      kind: "bad_response",
    });
  });

  /**
   * **測定は、配布と同じ受け取り方で行う**（作者の報告「F5でAIチューニングが
   * 終わりません」2026-09-03）。
   *
   * 流して受け取る道（設計書6.63.1）は**断片が届くたびに
   * 待ち時間を数え直す**ので、繰り返しに崩れて延々と書き続けるモデルを
   * 永遠に待つ。測定は時間切れを「その量は書けない」と数えて前へ進む設計
   * なので、**絶対の締め切り**が要る。
   */
  describe("流し受信を断る旗", () => {
    afterEach(() => {
      // **必ず戻す。** 残ると、あとに走る試験が流す側だけを通ってしまう
      setStreamingSettingReader(undefined);
    });

    test("流し受信が入でも、disableStreaming の呼び出しは流す道を通らない", async () => {
      setStreamingSettingReader(() => true);
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        // まとめて受け取る道（`fetchJson`）は `stream: false` のまま送る
        expect(JSON.parse(String(init?.body)).stream).toBe(false);
        return ollamaResponse("はい");
      });
      vi.stubGlobal("fetch", fetchMock);

      const result = await new OllamaProvider().generate({
        ...ollamaParams,
        disableStreaming: true,
      });

      expect(result.text).toBe("はい");
      // 統計もまとめて受け取る道のものが返る
      expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 20 });
    });

    test("旗を立てなければ、流し受信が入のときは流す道を通る", async () => {
      // **配布する道だけを検査した気にならないための対**。旗の効き目は
      // 「流す道が生きている」ことと対で確かめないと意味がない
      setStreamingSettingReader(() => true);
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        expect(JSON.parse(String(init?.body)).stream).toBe(true);
        return new Response(
          '{"message":{"content":"はい"},"done":false}\n' +
            '{"done":true,"done_reason":"stop","eval_count":3,"prompt_eval_count":9}\n',
          { status: 200, headers: { "Content-Type": "application/x-ndjson" } }
        );
      });
      vi.stubGlobal("fetch", fetchMock);

      const result = await new OllamaProvider().generate(ollamaParams);

      expect(result.text).toBe("はい");
      expect(result.usage).toEqual({ inputTokens: 9, outputTokens: 3 });
    });

    test("空白だけの行が続いたら、上限を待たずに受け取りをやめる（残課題8）", async () => {
      // 実機（さくらのAI、2026-09-22）では、中身を書き終えたあと空白が
      // 出力上限まで続いた。流す道なら途中で気づいてやめられる
      setStreamingSettingReader(() => true);
      const encoder = new TextEncoder();
      const lineOf = (content: string) =>
        encoder.encode(
          JSON.stringify({ message: { content }, done: false }) + "\n"
        );
      let pulled = 0;
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(lineOf('{"deviations": [{"lineStart": 0}'));
        },
        pull(controller) {
          pulled += 1;
          // 打ち切らなければ、ここまで空白を流し続ける（上限の代わり）
          if (pulled > 100_000) {
            controller.close();
            return;
          }
          controller.enqueue(lineOf("\n        "));
        },
        cancel() {
          cancelled = true;
        },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(stream, { status: 200 }))
      );

      const result = await new OllamaProvider().generate(ollamaParams);

      expect(cancelled).toBe(true);
      // しきい値（2,000字）を超えたところでやめている。上限まで待っていない
      expect(pulled).toBeLessThan(1_000);
      // 書き切った応答ではないので、切り詰めの印を立てる（速さの台帳に採らせない）
      expect(result.truncated).toBe(true);
      // 中身は捨てない。救うのは機能の側
      expect(result.text).toContain('"deviations"');
    });
  });

  /**
   * `toClaudeAIError` は、公式SDKを外したので**もうSDKの型付き例外を
   * 見分けない**（設計書5.8.5）。HTTPの状態からAIErrorへ変換するのは
   * `httpClient.ts` の `toStatusError` の仕事で、そちらは
   * `aiProviderSchemas.test.ts` が別に確かめている。ここで見るのは
   * 「`fetchJson` が投げたAIErrorはそのまま通す」「それ以外（想定していない
   * 例外）は生の文言を漏らさず unknown へ丸める」の2つだけ。
   */
  test("fetchJsonが投げたAIErrorはそのまま通す", () => {
    const error = new AIError("Claudeのレート上限に達しました。", "rate_limited", "詳細");
    expect(toClaudeAIError(error)).toBe(error);
  });

  test.each([
    ["Error", new Error("gateway returned credential=secret-value")],
    ["SyntaxError", new SyntaxError("local programmer error")],
    ["文字列", "raw string thrown"],
  ])("想定していない例外（%s）は、生の文言を漏らさずunknownへ丸める", (_label, thrown) => {
    const result = toClaudeAIError(thrown);
    expect(result.kind).toBe("unknown");
    if (thrown instanceof Error) {
      expect(result.message).not.toContain(thrown.message);
    }
  });

  test("Claude接続確認はSDKの生エラーをUIメッセージに含めない", async () => {
    const rawMessage = "gateway returned credential=secret-value";
    vi.stubGlobal("fetch", vi.fn(async () =>
      jsonResponse(
        { type: "error", error: { type: "api_error", message: rawMessage } },
        500
      )
    ));

    const result = await new ClaudeProvider(claudeContext()).testConnection();

    expect(result.ok).toBe(false);
    expect(result.message).not.toContain(rawMessage);
  });

  test("Claudeは開始前の中止でメタデータ取得を始めない", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn(async () => jsonResponse(claudeModel));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      new ClaudeProvider(claudeContext()).generate({ ...ollamaParams, signal: controller.signal })
    ).rejects.toMatchObject({ kind: "aborted" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("Claudeはメタデータ取得中の中止を伝播してmessages作成を始めない", async () => {
    const controller = new AbortController();
    const modelRequest = deferred<Response>();
    const modelStarted = deferred<void>();
    let modelSignal: AbortSignal | undefined;
    let modelCalls = 0;
    let messageCalls = 0;
    vi.stubGlobal("fetch", vi.fn((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        modelCalls += 1;
        if (modelCalls > 1) {
          return Promise.resolve(jsonResponse(claudeModel));
        }
        modelSignal = init?.signal ?? undefined;
        modelStarted.resolve();
        return modelRequest.promise;
      }
      messageCalls += 1;
      return Promise.resolve(jsonResponse(claudeMessage("ok")));
    }));

    const provider = new ClaudeProvider(claudeContext());
    const request = provider.generate({
      ...ollamaParams,
      signal: controller.signal,
    });
    await modelStarted.promise;
    controller.abort();
    expect(modelSignal?.aborted).toBe(true);
    modelRequest.resolve(jsonResponse(claudeModel));

    await expect(request).rejects.toMatchObject({ kind: "aborted" });
    expect(messageCalls).toBe(0);
    await expect(provider.generate(ollamaParams)).resolves.toMatchObject({ text: "ok" });
    expect(modelCalls).toBe(2);
  });

  test("Claudeはrefusalをbad_responseとして返す", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      return jsonResponse(claudeMessage("", "refusal"));
    }));

    await expect(new ClaudeProvider(claudeContext()).generate(ollamaParams)).rejects.toMatchObject({
      kind: "bad_response",
    });
  });

  // Claude 5.6 から、決めた形で答えられなかったときの止まり方が増えた（2026-12-22 に公開）。
  // 知らない止まり方として「形式が不正な応答」になり、出力上限を確かめるよう案内していた。
  // 答えは空のことも、JSON の途中までのこともある（公式の文書）。どちらも答えとして渡さない
  test.each([
    ["空の答え", ""],
    ["途中までの答え", '{"items":[{"name":"灯"'],
  ])("Claudeが決めた形で答えられなかったとき（%s）、もう一度の実行を案内する", async (_label, text) => {
    let messages = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) return jsonResponse(claudeModel);
      messages++;
      return jsonResponse(claudeMessage(text, "schema_enforcement_failed"));
    }));

    const error = await new ClaudeProvider(claudeContext())
      .generate(ollamaParams)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AIError);
    if (!(error instanceof AIError)) return;
    expect(error.kind).toBe("bad_response");
    expect(error.message).toContain("決めた形");
    expect(error.message).not.toContain("形式が不正");
    expect(error.detail).toContain("schema_enforcement_failed");
    // 案内の文にサービスの名前を書かない・出力上限のせいにしない
    expect(recoveryForAIError(error)).toContain("もう一度");
    expect(recoveryForAIError(error)).not.toMatch(/Claude|出力上限/);
    expect(isRefusalError(error)).toBe(false);
    // 失敗にも料金がかかるので、黙って送り直さない
    expect(messages).toBe(1);
  });

  test("Claudeの知らない止まり方は、その名前を記録に残す", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) return jsonResponse(claudeModel);
      return jsonResponse({ ...claudeMessage("ok"), stop_reason: "brand_new_reason" });
    }));
    await expect(new ClaudeProvider(claudeContext()).generate(ollamaParams)).rejects.toMatchObject({
      kind: "bad_response",
      detail: expect.stringContaining("brand_new_reason") as unknown,
    });
  });

  // 読める長さの測定が「安全装置に止められた」と見分けるため（設計書6.49.10）。
  // 文面からではなく型で見分ける
  test("Claudeのrefusalは、種別を変えずに安全装置の拒否と見分けられる", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      return jsonResponse(claudeMessage("", "refusal"));
    }));

    const error = await new ClaudeProvider(claudeContext())
      .generate(ollamaParams)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AIError);
    expect(isRefusalError(error)).toBe(true);
  });

  // ChatGPT も同じ。測る側のプロバイダなので、見分けられないと拒否を
  // 「入らない」と数えて読める長さを学んでしまう（設計書6.49.10）
  test("ChatGPTのrefusalも、種別と文面を変えずに安全装置の拒否と見分けられる", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          choices: [
            {
              message: { content: null, refusal: "お手伝いできません" },
              finish_reason: "stop",
            },
          ],
        })
      )
    );

    const error = await new OpenAIProvider(claudeContext())
      .generate(ollamaParams)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AIError);
    expect(error).toMatchObject({ kind: "bad_response" });
    expect((error as Error).message).toContain("安全上の理由");
    expect(isRefusalError(error)).toBe(true);
  });

  test("Claudeは空白だけの応答をbad_responseとして返す", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      return jsonResponse(claudeMessage(" \n\t "));
    }));

    await expect(new ClaudeProvider(claudeContext()).generate(ollamaParams)).rejects.toMatchObject({
      kind: "bad_response",
    });
  });

  test.each([
    ["nullの成功応答", null],
    ["contentが配列ではない成功応答", { ...claudeMessage("ok"), content: {} }],
    ["stop_reasonがない成功応答", { ...claudeMessage("ok"), stop_reason: undefined }],
    ["stop_reasonが未対応の成功応答", { ...claudeMessage("ok"), stop_reason: "unknown" }],
  ])("Claudeは%sをbad_responseとして返す", async (_label, body) => {
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.includes("/v1/models/") ? jsonResponse(claudeModel) : jsonResponse(body);
    }));

    await expect(new ClaudeProvider(claudeContext()).generate(ollamaParams)).rejects.toMatchObject({
      kind: "bad_response",
    });
  });

  test.each([
    ["空のJSON HTTP本文", ""],
    ["壊れたJSON HTTP本文", "{"],
  ])("Claudeは%sのSDKデコード失敗をbad_responseとして返す", async (_label, body) => {
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }));

    await expect(new ClaudeProvider(claudeContext()).generate(ollamaParams)).rejects.toMatchObject({
      kind: "bad_response",
    });
  });

  test.each([
    ["end_turn", claudeMessage("ok", "end_turn")],
    ["null", claudeMessage("ok", null)],
  ])("Claudeは有効なstop_reason %sを受け入れる", async (_label, body) => {
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      return url.includes("/v1/models/") ? jsonResponse(claudeModel) : jsonResponse(body);
    }));

    await expect(new ClaudeProvider(claudeContext()).generate(ollamaParams)).resolves.toMatchObject({
      text: "ok",
    });
  });

  test("Claudeはthinking拒否時だけ1回だけ再試行する", async () => {
    let messageCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      messageCalls += 1;
      if (messageCalls === 1) {
        return jsonResponse(
          {
            type: "error",
            error: { type: "invalid_request_error", message: "thinking is unsupported" },
          },
          400
        );
      }
      return jsonResponse(claudeMessage("ok"));
    }));

    await expect(
      new ClaudeProvider(claudeContext()).generate({ ...ollamaParams, disableThinking: true })
    ).resolves.toMatchObject({ text: "ok" });
    expect(messageCalls).toBe(2);
  });

  /**
   * 上の件は呼んだ回数だけを見ている。**2回目で本当に思考の無効化を外したか**と、
   * 通った組み合わせを覚えて次から最初から外すかを、送った中身で見る
   * （実機確認リスト G 節「思考の無効化（disableThinking）で400が返ったとき、1回だけ外して
   * 再試行できるか」。2026-10-11 作者の指示「機械でできる実機確認」）。
   */
  test("Claudeは思考の無効化を400で断られたら、それだけを外して1回だけ送り直し、次からは外して送る", async () => {
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      sent.push(body);
      if ("thinking" in body) {
        return jsonResponse(
          {
            type: "error",
            error: { type: "invalid_request_error", message: "thinking is unsupported" },
          },
          400
        );
      }
      return jsonResponse(claudeMessage("ok"));
    }));

    const provider = new ClaudeProvider(claudeContext());
    await expect(
      provider.generate({ ...ollamaParams, disableThinking: true })
    ).resolves.toMatchObject({ text: "ok" });

    expect(sent).toHaveLength(2);
    expect(sent[0].thinking).toEqual({ type: "disabled" });
    expect(sent[1]).not.toHaveProperty("thinking");
    // 外したのは思考の無効化だけ（ほかの中身は同じ）
    expect(sent[1].messages).toEqual(sent[0].messages);
    expect(sent[1].model).toBe(sent[0].model);

    // 通った組み合わせを覚えたので、次の呼び出しは1回目から外して送り、断られない
    await expect(
      provider.generate({ ...ollamaParams, disableThinking: true })
    ).resolves.toMatchObject({ text: "ok" });
    expect(sent).toHaveLength(3);
    expect(sent[2]).not.toHaveProperty("thinking");
  });

  test("Claudeはthinking以外の失敗を再試行しない", async () => {
    let messageCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      messageCalls += 1;
      return jsonResponse(
        {
          type: "error",
          error: { type: "api_error", message: "temporary failure" },
        },
        500
      );
    }));

    await expect(new ClaudeProvider(claudeContext()).generate(ollamaParams)).rejects.toMatchObject({
      kind: "bad_response",
    });
    expect(messageCalls).toBe(1);
  });

  test("400が続いても、外せる指定を試し終えたら打ち切る", async () => {
    // 拒否された指定を1つずつ外して再試行するが、無限には試さない。
    // 課金されるプロバイダーなので、諦める条件を明確にしておく。
    // このモデルは effort 非対応で、この呼び出しはJSONスキーマも渡していない。
    // **送っていない指定は外す候補にしない**（外しても意味がないうえ、
    // 「非対応」と覚えてしまうと、次に必要になったとき使えなくなる）
    let messageCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      messageCalls += 1;
      return jsonResponse(
        {
          type: "error",
          error: { type: "invalid_request_error", message: "unsupported" },
        },
        400
      );
    }));

    await expect(
      new ClaudeProvider(claudeContext()).generate({ ...ollamaParams, disableThinking: true })
    ).rejects.toMatchObject({ kind: "bad_response" });
    // 初回 + 思考の無効化を外した1回だけ
    expect(messageCalls).toBe(2);
  });

  test("残高不足を要求の不備と取り違えない", async () => {
    // Anthropicは残高不足も400 invalid_request_error で返す。
    // 機能を外しても直らないうえ、外し続けると対応機能を失う
    let messageCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      messageCalls += 1;
      return jsonResponse(
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            message:
              "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
          },
        },
        400
      );
    }));

    await expect(
      new ClaudeProvider(claudeContext()).generate({
        ...ollamaParams,
        disableThinking: true,
      })
    ).rejects.toMatchObject({ kind: "insufficient_credit" });
    // 直らない再試行を繰り返さない
    expect(messageCalls).toBe(1);
  });

  test("失敗しただけでは対応状況を記憶しない", async () => {
    // 原因が残高不足でも、機能が未対応と覚えてしまうと
    // 支払ったあとも対応機能を使わなくなる
    const context = claudeContext();
    let failing = true;
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      if (failing) {
        return jsonResponse(
          {
            type: "error",
            error: { type: "invalid_request_error", message: "unsupported" },
          },
          400
        );
      }
      return jsonResponse(claudeMessage("ok"));
    }));

    const provider = new ClaudeProvider(context);
    await expect(provider.generate(ollamaParams)).rejects.toMatchObject({
      kind: "bad_response",
    });

    // 状況が変わって通るようになったら、最初の組み合わせから試し直せる
    failing = false;
    await expect(
      new ClaudeProvider(context).generate(ollamaParams)
    ).resolves.toMatchObject({ text: "ok" });
  });

  test("拒否された理由を捨てずにログへ残せる形にする", async () => {
    // 以前はステータスだけを詳細にしており、原因にたどり着けなかった
    vi.stubGlobal("fetch", vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/v1/models/")) {
        return jsonResponse(claudeModel);
      }
      return jsonResponse(
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "output_config.format: unsupported keyword maxLength",
          },
        },
        400
      );
    }));

    await expect(
      new ClaudeProvider(claudeContext()).generate(ollamaParams)
    ).rejects.toMatchObject({
      kind: "bad_response",
      detail: expect.stringContaining("maxLength"),
    });
  });

  /**
   * プロンプトキャッシュが効いているかを測れるようにする第1段。
   *
   * **効かせる工夫より先に、読むほうを入れる。** 数字が残っていなければ、
   * あとで工夫をしても前後を比べられない（設計書6.27.7「まず測る」）。
   *
   * ここで確かめるのは**応答から拾えているか**だけで、キャッシュを
   * 効かせる指定（Claudeの `cache_control`）はまだ送っていない。
   */
  describe("プロンプトキャッシュの効きを読む", () => {
    function openAiChat(usage: Record<string, unknown>) {
      return {
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        usage,
      };
    }

    function geminiChat(usageMetadata: Record<string, unknown>) {
      return {
        candidates: [
          { content: { parts: [{ text: "ok" }] }, finishReason: "STOP" },
        ],
        usageMetadata,
      };
    }

    test("OpenAI互換の cached_tokens を拾う", async () => {
      // さくらのAI・LM Studio も同じ形を読む（口がOpenAI互換のため）
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse(
            openAiChat({
              prompt_tokens: 12_000,
              completion_tokens: 300,
              prompt_tokens_details: { cached_tokens: 9_600 },
            })
          )
        )
      );

      const result = await new OpenAIProvider(claudeContext()).generate(
        ollamaParams
      );

      expect(result.usage).toEqual({
        inputTokens: 12_000,
        outputTokens: 300,
        cachedInputTokens: 9_600,
      });
    });

    test("OpenAI互換で内訳が返らなければ undefined のままにする", async () => {
      // **0で埋めない。** 0は「対応しているが効かなかった」に取っておく
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse(
            openAiChat({ prompt_tokens: 12_000, completion_tokens: 300 })
          )
        )
      );

      const result = await new OpenAIProvider(claudeContext()).generate(
        ollamaParams
      );

      expect(result.usage?.cachedInputTokens).toBeUndefined();
    });

    test("Geminiの cachedContentTokenCount を拾う", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse(
            geminiChat({
              promptTokenCount: 12_000,
              candidatesTokenCount: 300,
              cachedContentTokenCount: 9_600,
            })
          )
        )
      );

      const result = await new GeminiProvider(claudeContext()).generate(
        ollamaParams
      );

      expect(result.usage).toEqual({
        inputTokens: 12_000,
        outputTokens: 300,
        cachedInputTokens: 9_600,
      });
    });

    test("Geminiが数を返さなければ undefined のままにする", async () => {
      // 効かなかった回は項目ごと返らない。0と書くと記録の意味が変わる
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse(
            geminiChat({ promptTokenCount: 12_000, candidatesTokenCount: 300 })
          )
        )
      );

      const result = await new GeminiProvider(claudeContext()).generate(
        ollamaParams
      );

      expect(result.usage?.cachedInputTokens).toBeUndefined();
    });

    test("Claudeの cache_read_input_tokens を拾い、nullは undefined として扱う", async () => {
      // Anthropicはキャッシュを使っていない回に null を返すことがある。
      // そのまま渡すと、記録の欄に「対応しているのに効かなかった（0）」でも
      // 「数えられない（空欄）」でもないものが入る
      const withCache = {
        ...claudeMessage("ok"),
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 8,
          cache_creation_input_tokens: null,
        },
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: Parameters<typeof fetch>[0]) => {
          const url = input instanceof Request ? input.url : String(input);
          return url.includes("/v1/models/")
            ? jsonResponse(claudeModel)
            : jsonResponse(withCache);
        })
      );

      const result = await new ClaudeProvider(claudeContext()).generate(
        ollamaParams
      );

      expect(result.usage?.cachedInputTokens).toBe(8);
    });

    test("Claudeがキャッシュの数を返さない回は undefined のままにする", async () => {
      // いまは `cache_control` を送っていないので、これが通常の応答である
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: Parameters<typeof fetch>[0]) => {
          const url = input instanceof Request ? input.url : String(input);
          return url.includes("/v1/models/")
            ? jsonResponse(claudeModel)
            : jsonResponse(claudeMessage("ok"));
        })
      );

      const result = await new ClaudeProvider(claudeContext()).generate(
        ollamaParams
      );

      expect(result.usage?.cachedInputTokens).toBeUndefined();
    });
  });

  /**
   * LM Studioのコンテキスト長を、設定値ではなくLM Studio自身から読む
   * （作者の報告、2026-08-27：「8kと表示されていますが、LM Studioから見ると
   * もう少し多そうです」）。
   *
   * 応答の形は、この機械のLM Studio 0.4.21を実際に叩いて写したもの。
   */
  describe("LM Studioのコンテキスト長", () => {
    const loadedModel = {
      id: "google/gemma-4-e4b",
      object: "model",
      type: "vlm",
      state: "loaded",
      max_context_length: 131072,
      loaded_context_length: 131072,
    };

    const notLoadedModel = {
      id: "google/gemma-4-12b-qat",
      object: "model",
      type: "vlm",
      state: "not-loaded",
      // 未読込には loaded_context_length が無い。**この値は使ってはいけない**
      max_context_length: 262144,
    };

    // **名前に embed を含めていない。** 名前で弾く既存の網を通り抜けさせて、
    // 種別（type）で外せているかを確かめるため
    const embeddingModel = {
      id: "nomic-ai/nomic-text-v1.5",
      object: "model",
      type: "embeddings",
      state: "not-loaded",
      max_context_length: 2048,
    };

    /**
     * LM Studioの2つの口を立てる。
     *
     * `native` に undefined を渡すと、`/api/v0/models` を持たない古い版に
     * なる（404）。`/v1/models` は種別も読み込み状況も返さない
     */
    function stubLmStudio(
      native: unknown[] | undefined,
      ids: string[]
    ): ReturnType<typeof vi.fn> {
      const fetchMock = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith("/api/v0/models")) {
          return native === undefined
            ? jsonResponse({ error: "Unexpected endpoint" }, 404)
            : jsonResponse({ data: native });
        }
        return jsonResponse({
          data: ids.map((id) => ({ id, object: "model" })),
        });
      });
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    /** コンテキスト長の設定だけを差し替える（ほかは既定のまま） */
    function stubContextWindowSetting(value: number): void {
      workspace.getConfiguration = () => ({
        get: <T>(key: string, defaultValue: T): T =>
          key === "lmstudio.contextWindow" ? (value as T) : defaultValue,
      });
    }

    test("読み込み済みのモデルは、LM Studioが読み込んだ長さを使う", async () => {
      stubContextWindowSetting(8192);
      stubLmStudio([loadedModel], [loadedModel.id]);

      const provider = new LmStudioProvider();
      const models = await provider.listModels();

      expect(models).toHaveLength(1);
      // 設定値（8192）ではなく、実際に読み込んだ 131072 が出る
      expect(models[0].contextWindow).toBe(131072);

      // 一覧を引いたあと（キャッシュ経由）でも設定値へ戻らない。
      // ここが戻ると、モデル選択だけ正しく見えて実際の送信量は8kになる
      expect((await provider.getModel(loadedModel.id))?.contextWindow).toBe(
        131072
      );
    });

    test("未読込のモデルは設定値のまま（max_context_lengthを使わない）", async () => {
      // **実際より大きい想定は、入力が黙って切り捨てられるということ。**
      // 262144 は「対応できる最大」であって、読み込むときに何を指定されるかは
      // こちらからは分からない
      stubContextWindowSetting(32768);
      stubLmStudio([notLoadedModel], [notLoadedModel.id]);

      const provider = new LmStudioProvider();
      const models = await provider.listModels();

      expect(models[0].contextWindow).toBe(32768);
      expect(models[0].contextWindow).not.toBe(262144);
      expect((await provider.getModel(notLoadedModel.id))?.contextWindow).toBe(
        32768
      );
    });

    test("/api/v0/models が無い版でも、従来どおり設定値で動く", async () => {
      // 古いLM Studioにはこの口が無い。**読めなくても悪くならない**ことを、
      // 一覧が空にならない・例外にならないところまで確かめる
      stubContextWindowSetting(16384);
      stubLmStudio(undefined, ["some-model-7b"]);

      const provider = new LmStudioProvider();
      const models = await provider.listModels();

      expect(models.map((m) => m.id)).toEqual(["some-model-7b"]);
      expect(models[0].contextWindow).toBe(16384);
      expect((await provider.getModel("some-model-7b"))?.contextWindow).toBe(
        16384
      );
      // 導入案内の初期値も、取れないときは黙って undefined を返す
      expect(await provider.readLoadedContextWindow()).toBeUndefined();
    });

    test("種別が embeddings のモデルは一覧から外す", async () => {
      stubLmStudio(
        [loadedModel, embeddingModel],
        [loadedModel.id, embeddingModel.id]
      );

      const models = await new LmStudioProvider().listModels();

      expect(models.map((m) => m.id)).toEqual([loadedModel.id]);
    });

    test("読み込み状況と対応できる最大を、そのまま読み取れる", async () => {
      // 拡張機能がモデルを読み込む（`lmstudioModelLoad.ts`）ために要る。
      // 未読込かどうかと、どこまで指定できるかが分からないと決められない
      stubLmStudio(
        [loadedModel, notLoadedModel],
        [loadedModel.id, notLoadedModel.id]
      );
      const provider = new LmStudioProvider();

      expect(await provider.readModelLoadState(loadedModel.id)).toEqual({
        loaded: true,
        maxContextLength: 131072,
        loadedContextLength: 131072,
      });
      expect(await provider.readModelLoadState(notLoadedModel.id)).toEqual({
        loaded: false,
        maxContextLength: 262144,
        // 未読込には無い。**ここを埋めると、載ってもいない長さを実測と誤る**
        loadedContextLength: undefined,
      });
    });

    test("知らないモデルと、口の無い版では読み込み状況を返さない", async () => {
      // 分からないまま読み込ませない（JITに任せる）
      stubLmStudio([loadedModel], [loadedModel.id]);
      expect(
        await new LmStudioProvider().readModelLoadState("no/such-model")
      ).toBeUndefined();

      stubLmStudio(undefined, [loadedModel.id]);
      expect(
        await new LmStudioProvider().readModelLoadState(loadedModel.id)
      ).toBeUndefined();
    });

    test("一覧には、対応できる最大と読み込み状況を添える", async () => {
      // 表示を分けるために使う（`contextWindow` は分割に使う値なので変えない）
      stubContextWindowSetting(8192);
      stubLmStudio([notLoadedModel], [notLoadedModel.id]);

      const models = await new LmStudioProvider().listModels();

      expect(models[0].loaded).toBe(false);
      expect(models[0].maxContextWindow).toBe(262144);
      // 分割に使う値は、これまでどおり設定値のまま
      expect(models[0].contextWindow).toBe(8192);
    });

    test("読み込み状況が取れない版では、未読込と断じない", async () => {
      stubLmStudio(undefined, ["some-model-7b"]);

      const models = await new LmStudioProvider().listModels();

      expect(models[0].loaded).toBeUndefined();
      expect(models[0].maxContextWindow).toBeUndefined();
    });

    test("導入案内の初期値には、読み込み済みのうち短いほうを返す", async () => {
      // 設定値は全モデル共通の予備なので、長いほうに合わせると
      // 短いモデルを選んだときに入力が切り捨てられる
      const shorter = {
        ...notLoadedModel,
        state: "loaded",
        loaded_context_length: 8192,
      };
      stubLmStudio([loadedModel, shorter], [loadedModel.id, shorter.id]);

      expect(await new LmStudioProvider().readLoadedContextWindow()).toBe(8192);
    });
  });

  /**
   * モデルを読み込めなかったとき、LM Studioが言った理由をそのまま届ける
   * （作者の依頼、2026-08-29）。
   *
   * これまではHTTP 400を `bad_response` に丸めており、通知は
   * 「出力上限とモデル設定を確認してください」という**見当外れの案内**に
   * なっていた。実際の原因はメモリ不足で、それはLM Studio自身が
   * 具体的に言っている。
   */
  describe("LM Studioのモデル読み込み失敗", () => {
    /** この機械で `google/gemma-4-12b-qat` を要求して実際に返った本文（2026-08-29） */
    const loadFailureBody = {
      error: {
        message:
          'Failed to load model "google/gemma-4-12b-qat". Error: Model loading was stopped due to insufficient system resources. Under the current settings, this model requires approximately 44.87 GB of memory, and continuing to load it would likely overload your system and cause it to freeze. If you think this is incorrect, you can adjust the model loading guardrails in settings.',
        type: "invalid_request_error",
        param: "model",
        code: null,
      },
    };

    const params = {
      systemPrompt: "system",
      userPrompt: "user",
      model: "google/gemma-4-12b-qat",
      temperature: 0.2,
    };

    test("読み込み失敗は専用の種別にし、理由をそのまま伝える", async () => {
      const fetchMock = vi.fn(async () => jsonResponse(loadFailureBody, 400));
      vi.stubGlobal("fetch", fetchMock);

      const error = await new LmStudioProvider()
        .generate(params)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(AIError);
      const aiError = error as AIError;
      expect(aiError.kind).toBe("model_load_failed");
      // どのモデルで起きたのかが分からないと、選び直しようがない
      expect(aiError.message).toContain("google/gemma-4-12b-qat");
      expect(aiError.message).toContain("メモリ不足");
      // LM Studioの説明（必要なメモリ量）を捨てない
      expect(aiError.message).toContain("44.87 GB");
      expect(aiError.detail).toContain("Failed to load model");

      // 指定を外して出し直しても同じところで落ちる。1回で打ち切る
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test("読み込み失敗でない400は、これまでどおり扱う", async () => {
      // 何でも「モデルが載らない」と言い出さないことの確認
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse({ error: { message: "Invalid 'messages'." } }, 400)
        )
      );

      const error = await new LmStudioProvider()
        .generate(params)
        .catch((e: unknown) => e);

      expect((error as AIError).kind).toBe("bad_response");
    });
  });
});
