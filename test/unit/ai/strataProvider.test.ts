import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  StrataProvider,
  bindStrataKeyStore,
  strataAuthHeaders,
  strataEndpoint,
  type StrataKeyStore,
} from "../../../src/ai/strataProvider";
import { AIError, isApiKeyProvider } from "../../../src/ai/types";
import { clearSecrets, redactSecrets } from "../../../src/core/logger";
import { workspace } from "../support/vscodeStub";
import { jsonResponse } from "../support/aiResponses";

/**
 * Strata（手元の推論エンジン。2026-12-17）を、作り物の口で試す。
 *
 * **本物の Strata には繋いでいない**（この PC に入っていない）。口の細部は記事に無いので、
 * 「OpenAI 互換の口が立つ」ことだけを前提に、長さや形式の強制が効かない場合も通す。
 */

function urlOf(input: Parameters<typeof fetch>[0]): string {
  return input instanceof Request ? input.url : String(input);
}

/** 設定を差し替える（無い鍵は既定のまま） */
function stubSettings(values: Record<string, unknown>): void {
  workspace.getConfiguration = () => ({
    get: <T>(key: string, defaultValue: T): T =>
      key in values ? (values[key] as T) : defaultValue,
  });
}

interface Sent {
  url: string;
  body?: Record<string, unknown>;
  headers: Record<string, string>;
}

/** 道ごとに答えを返す fetch の作り物。送ったものを溜める */
function stubFetch(respond: (url: string, body?: Record<string, unknown>) => Response | Promise<Response>): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = urlOf(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      sent.push({ url, body, headers: (init?.headers ?? {}) as Record<string, string> });
      return respond(url, body);
    })
  );
  return sent;
}

const chatOk = (content: string) => ({
  choices: [{ message: { content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 3 },
});

const params = {
  systemPrompt: "system",
  userPrompt: "user",
  model: "qwen3.8-flash-next",
  temperature: 0.2,
  jsonSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
  disableThinking: true,
};

/** ほかの手元AIは動いていない（メモリの案内は「小さいモデル」になる） */
const noOthers = async (): Promise<string[]> => [];

beforeEach(() => {
  stubSettings({});
});

afterEach(() => {
  vi.unstubAllGlobals();
  bindStrataKeyStore(undefined);
  clearSecrets();
});

/** 作り物の鍵（本物ではない。伏せ字の対象になるよう8字以上） */
const FAKE_KEY = "strata-fake-key-0123456789";

/** 秘密の保管庫の作り物。中身は Map */
function fakeKeyStore(initial?: string): { map: Map<string, string>; store: StrataKeyStore } {
  const map = new Map<string, string>();
  if (initial !== undefined) map.set("novelai.strata.apiKey", initial);
  return {
    map,
    store: {
      get: async (key) => map.get(key),
      store: async (key, value) => {
        map.set(key, value);
      },
      delete: async (key) => {
        map.delete(key);
      },
    },
  };
}

describe("繋ぎ先の設定", () => {
  test("既定は 127.0.0.1:8080 の /v1", () => {
    expect(strataEndpoint()).toBe("http://127.0.0.1:8080/v1");
  });

  test("設定で変えられ、末尾の / は落とす", async () => {
    stubSettings({ "strata.endpoint": "http://127.0.0.1:9090/v1/" });
    expect(strataEndpoint()).toBe("http://127.0.0.1:9090/v1");
    const sent = stubFetch(() => jsonResponse({ data: [{ id: "m" }] }));
    await new StrataProvider(noOthers).listModels();
    expect(sent[0].url).toBe("http://127.0.0.1:9090/v1/models");
  });

  test("手引きどおり道の無い住所（http://127.0.0.1:8080）を書いたら /v1 を補う。道があれば触らない", () => {
    stubSettings({ "strata.endpoint": "http://127.0.0.1:8080" });
    expect(strataEndpoint()).toBe("http://127.0.0.1:8080/v1");
    stubSettings({ "strata.endpoint": "http://127.0.0.1:8080/" });
    expect(strataEndpoint()).toBe("http://127.0.0.1:8080/v1");
    stubSettings({ "strata.endpoint": "http://127.0.0.1:8080/openai/v1" });
    expect(strataEndpoint()).toBe("http://127.0.0.1:8080/openai/v1");
  });

  test("空にしたら既定へ戻る", () => {
    stubSettings({ "strata.endpoint": "  " });
    expect(strataEndpoint()).toBe("http://127.0.0.1:8080/v1");
  });

  test("鍵は記事の使い方と同じ \"none\" を見出しで送る", async () => {
    const sent = stubFetch(() => jsonResponse({ data: [{ id: "m" }] }));
    await new StrataProvider(noOthers).listModels();
    expect(sent[0].headers.Authorization).toBe("Bearer none");
  });
});

describe("モデル一覧の読み取り", () => {
  test("/v1/models の名前を並べ、埋め込み用は外す", async () => {
    stubFetch((url) =>
      url.endsWith("/models")
        ? jsonResponse({ data: [{ id: "qwen3.8-flash-next" }, { id: "text-embed-small" }, { id: "" }] })
        : jsonResponse({}, 404)
    );
    const models = await new StrataProvider(noOthers).listModels();
    expect(models.map((model) => model.id)).toEqual(["qwen3.8-flash-next"]);
  });

  test("**長さを教えない口なら、作者の設定（無ければ安全側の8192）で見積もる**", async () => {
    stubFetch((url) =>
      url.endsWith("/models") ? jsonResponse({ data: [{ id: "m" }] }) : jsonResponse({}, 404)
    );
    expect((await new StrataProvider(noOthers).listModels())[0].contextWindow).toBe(8192);

    stubSettings({ "strata.contextWindow": 32768 });
    expect((await new StrataProvider(noOthers).listModels())[0].contextWindow).toBe(32768);
  });

  test("llama.cpp の server と同じ形で長さを返せば、そちらを使う（学習時の最大は使わない）", async () => {
    stubSettings({ "strata.contextWindow": 4096 });
    stubFetch((url) =>
      url.endsWith("/models")
        ? jsonResponse({ data: [{ id: "m", meta: { n_ctx: 65536, n_ctx_train: 262144, n_params: 80_000_000_000 } }] })
        : jsonResponse({ default_generation_settings: { n_ctx: 32768 } })
    );
    const [model] = await new StrataProvider(noOthers).listModels();
    // /props のスロットあたりの長さが先
    expect(model.contextWindow).toBe(32768);
    expect(model.parameterSize).toBe("80.0B");
  });

  test("形式の強制が効くとは申告しない（確かめていない）", async () => {
    stubFetch((url) =>
      url.endsWith("/models") ? jsonResponse({ data: [{ id: "m" }] }) : jsonResponse({}, 404)
    );
    const [model] = await new StrataProvider(noOthers).listModels();
    expect(model.capabilities).not.toContain("JSON強制");
  });
});

describe("生成", () => {
  test("OpenAI 互換の口へ、形式の強制と思考を切る指定を付けて送り、答えを返す", async () => {
    const sent = stubFetch(() => jsonResponse(chatOk('{"ok":true}')));
    const result = await new StrataProvider(noOthers).generate(params);
    expect(sent[0].url).toBe("http://127.0.0.1:8080/v1/chat/completions");
    expect(sent[0].body?.response_format).toBeDefined();
    expect(sent[0].body?.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(result.text).toBe('{"ok":true}');
    expect(result.usage?.inputTokens).toBe(10);
  });

  test("**断られたら、任意の指定を1つずつ外して出し直す**（文から当てない。形式の強制は最後）", async () => {
    const sent = stubFetch((_url, body) =>
      body?.response_format !== undefined
        ? jsonResponse({ error: { message: "bad request" } }, 400)
        : jsonResponse(chatOk("ok"))
    );
    const result = await new StrataProvider(noOthers).generate(params);
    expect(result.text).toBe("ok");
    const keys = sent.map((s) =>
      ["reasoning_effort", "chat_template_kwargs", "temperature", "response_format"].filter(
        (key) => s.body?.[key] !== undefined
      )
    );
    expect(keys).toEqual([
      ["reasoning_effort", "chat_template_kwargs", "temperature", "response_format"],
      ["chat_template_kwargs", "temperature", "response_format"],
      ["temperature", "response_format"],
      ["response_format"],
      [],
    ]);
  });

  test("サーバーが名指しした指定は、先に外す", async () => {
    const sent = stubFetch((_url, body) =>
      body?.response_format !== undefined
        ? jsonResponse({ error: { message: "response_format is not supported" } }, 400)
        : jsonResponse(chatOk("ok"))
    );
    await new StrataProvider(noOthers).generate(params);
    expect(sent).toHaveLength(2);
    expect(sent[1].body?.response_format).toBeUndefined();
    expect(sent[1].body?.chat_template_kwargs).toBeDefined();
  });

  test("外しても断られ続けたら、元の失敗を返す（回数は外せる指定の数＋1まで）", async () => {
    const sent = stubFetch(() => jsonResponse({ error: { message: "nope" } }, 400));
    await expect(new StrataProvider(noOthers).generate(params)).rejects.toBeInstanceOf(AIError);
    expect(sent).toHaveLength(5);
  });

  test("**覚えない**——次の依頼ではまた全部を付けて送る", async () => {
    let first = true;
    const sent = stubFetch(() => {
      if (first) {
        first = false;
        return jsonResponse({ error: { message: "x" } }, 400);
      }
      return jsonResponse(chatOk("ok"));
    });
    const provider = new StrataProvider(noOthers);
    await provider.generate(params);
    sent.length = 0;
    await provider.generate(params);
    expect(sent[0].body?.reasoning_effort).toBeDefined();
    expect(sent[0].body?.response_format).toBeDefined();
  });

  test("**形式の強制を黙って無視して崩れた JSON が返っても、直さず捨てずにそのまま返す**（検証は呼ぶ側）", async () => {
    stubFetch(() => jsonResponse(chatOk('はい。{"ok": tru')));
    const result = await new StrataProvider(noOthers).generate(params);
    expect(result.text).toBe('はい。{"ok": tru');
  });

  test("答えの形が違えば bad_response", async () => {
    stubFetch(() => jsonResponse({ unexpected: true }));
    await expect(new StrataProvider(noOthers).generate(params)).rejects.toMatchObject({
      kind: "bad_response",
    });
  });

  test("サーバー側のエラー（5xx）では指定を外さない", async () => {
    const sent = stubFetch(() => jsonResponse({ error: "boom" }, 500));
    await expect(new StrataProvider(noOthers).generate(params)).rejects.toBeInstanceOf(AIError);
    expect(sent).toHaveLength(1);
  });
});

describe("口が無いとき（Strata が動いていない）", () => {
  test("接続の確認は「動いていません」と、アプリを起動する一手を1つ出す", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const result = await new StrataProvider(noOthers).testConnection();
    expect(result.ok).toBe(false);
    expect(result.kind).toBe("not_running");
    expect(result.message).toContain("Strata が動いていません（http://127.0.0.1:8080/v1）");
    expect(result.message).toContain("Strata のアプリを起動して、モデルを読み込んでから");
    expect(result.message).not.toContain("START-HERE.bat");
  });

  test("ほかのパソコンを指しているなら、起動ではなく宛先を確かめてもらう", async () => {
    stubSettings({ "strata.endpoint": "https://mypc.tail1234.ts.net/v1" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const result = await new StrataProvider(noOthers).testConnection();
    expect(result.message).not.toContain("アプリを起動");
    expect(result.message).toContain("接続先のパソコン");
  });

  test("生成でつながらないときも、Strata 向けの知らせにする（種別と詳細は保つ）", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;
    expect(error).toBeInstanceOf(AIError);
    expect(error.kind).toBe("not_running");
    expect(error.message).toContain("Strata が動いていません（http://127.0.0.1:8080/v1）");
    expect(error.detail).toContain("fetch failed");
  });

  test("つながればモデルの数を言う", async () => {
    stubFetch((url) =>
      url.endsWith("/models") ? jsonResponse({ data: [{ id: "a" }, { id: "b" }] }) : jsonResponse({}, 404)
    );
    const result = await new StrataProvider(noOthers).testConnection();
    expect(result.ok).toBe(true);
    expect(result.modelCount).toBe(2);
  });
});

describe("遅い・失敗したときのメモリの案内（作者 2026-12-17。VRAM 8GB で大きなモデルを試す）", () => {
  test("サーバー側のエラーで、ほかの手元AIが動いていれば、それを閉じる一手を添える", async () => {
    stubFetch(() => jsonResponse({ error: "boom" }, 500));
    const error = await new StrataProvider(async () => ["Ollama"])
      .generate(params)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AIError);
    // 種別と状態番号は変えない（次の一手と失敗の数え方は種別で決まる）
    expect(error).toMatchObject({ kind: "bad_response", status: 500 });
    expect((error as AIError).message).toContain("Ollamaを閉じてメモリを空ける");
    expect((error as AIError).message).not.toContain("小さいモデル");
    // まとめて送る処理の終わりの知らせは、文ではなくこちらを出す
    expect((error as AIError).nextStep).toContain("Ollamaを閉じてメモリを空ける");
  });

  test("ほかが動いていなければ、小さいモデルを選ぶ一手を添える", async () => {
    stubFetch(() => jsonResponse({ error: "boom" }, 503));
    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;
    expect(error.message).toContain("小さいモデルを選ぶ");
  });

  test("要求を断られた（4xx）・つながらないときは添えない（メモリと関係が薄い）", async () => {
    const probe = vi.fn(async () => ["Ollama"]);
    stubFetch(() => jsonResponse({ error: "nope" }, 400));
    const rejected = (await new StrataProvider(probe).generate(params).catch((e: unknown) => e)) as AIError;
    expect(rejected.message).not.toContain("メモリ");

    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const unreachable = (await new StrataProvider(probe).generate(params).catch((e: unknown) => e)) as AIError;
    expect(unreachable.kind).toBe("not_running");
    expect(unreachable.message).not.toContain("メモリ");
    expect(probe).not.toHaveBeenCalled();
  });

  /** Node の待ち時間で切れた失敗（`isFetchTimeout` が見る形） */
  function rejectWithNodeTimeout(): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }))
      )
    );
  }

  test("時間切れで、ほかの手元AIが動いていれば閉じる一手を添える", async () => {
    rejectWithNodeTimeout();
    const error = (await new StrataProvider(async () => ["LM Studio"])
      .generate(params)
      .catch((e: unknown) => e)) as AIError;
    expect(error.kind).toBe("timeout");
    expect(error.message).toContain("LM Studioを閉じてメモリを空ける");
  });

  test("**時間切れで、ほかが動いていなければ何も足さない**（「タイムアウトを延ばす」の一手と重ねない）", async () => {
    rejectWithNodeTimeout();
    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;
    expect(error.kind).toBe("timeout");
    expect(error.message).not.toContain("小さいモデル");
    expect(error.message).not.toContain("メモリ");
  });

  test("接続の確認が時間切れで、ほかが動いていれば、確認の文にも閉じる一手が出る", async () => {
    rejectWithNodeTimeout();
    const result = await new StrataProvider(async () => ["Ollama"]).testConnection();
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Ollamaを閉じて");
  });

  test("確かめに失敗しても、元の失敗は届く（小さいモデルの案内になる）", async () => {
    stubFetch(() => jsonResponse({ error: "boom" }, 500));
    const error = (await new StrataProvider(async () => {
      throw new Error("確かめられない");
    })
      .generate(params)
      .catch((e: unknown) => e)) as AIError;
    expect(error.kind).toBe("bad_response");
    expect(error.message).toContain("小さいモデル");
  });
});

describe("APIキー（任意。作者の頼み 2026-12-18「StrataのAPIキーの欄を足してください」）", () => {
  test("鍵の欄を持つが、無くても使える（AIの設定で選んだときに必ずは訊かない）", () => {
    const provider = new StrataProvider(noOthers);
    expect(isApiKeyProvider(provider)).toBe(true);
    expect(provider.optionalApiKey).toBeDefined();
    // 窓の説明に、キーを作る場所を書く
    expect(provider.apiKeyHelp.prompt).toContain("APIキーを作成");
  });

  test("保管庫に鍵が無ければ、これまでどおり Bearer none", async () => {
    bindStrataKeyStore(fakeKeyStore().store);
    const sent = stubFetch(() => jsonResponse({ data: [{ id: "m" }] }));
    await new StrataProvider(noOthers).listModels();
    expect(sent.every((s) => s.headers.Authorization === "Bearer none")).toBe(true);
    expect(await strataAuthHeaders()).toEqual({ Authorization: "Bearer none" });
  });

  test("鍵があれば、一覧・/props・生成の全部に Bearer <鍵> を付ける", async () => {
    bindStrataKeyStore(fakeKeyStore(FAKE_KEY).store);
    const sent = stubFetch((url) =>
      url.endsWith("/chat/completions") ? jsonResponse(chatOk("ok")) : jsonResponse({ data: [{ id: "m" }] })
    );
    const provider = new StrataProvider(noOthers);
    await provider.listModels();
    await provider.generate(params);
    expect(sent.map((s) => s.url)).toEqual([
      "http://127.0.0.1:8080/v1/models",
      "http://127.0.0.1:8080/props",
      "http://127.0.0.1:8080/v1/chat/completions",
    ]);
    expect(sent.every((s) => s.headers.Authorization === `Bearer ${FAKE_KEY}`)).toBe(true);
    expect(await strataAuthHeaders()).toEqual({ Authorization: `Bearer ${FAKE_KEY}` });
  });

  test("入れた鍵は前後の空白を落として保管庫へ置き、消せば Bearer none に戻る", async () => {
    const { map, store } = fakeKeyStore();
    bindStrataKeyStore(store);
    const provider = new StrataProvider(noOthers);
    await provider.setApiKey(`  ${FAKE_KEY}\n`);
    expect(map.get("novelai.strata.apiKey")).toBe(FAKE_KEY);
    expect(await provider.getApiKey()).toBe(FAKE_KEY);
    await provider.clearApiKey();
    expect(map.has("novelai.strata.apiKey")).toBe(false);
    expect(await strataAuthHeaders()).toEqual({ Authorization: "Bearer none" });
  });

  test("**鍵が無いのに 401 で断られたら、種別は鍵の問題**（文から当てない。状態番号で分ける）", async () => {
    bindStrataKeyStore(fakeKeyStore().store);
    stubFetch(() => jsonResponse({ error: { message: "Unauthorized" } }, 401));
    const result = await new StrataProvider(noOthers).testConnection();
    expect(result.ok).toBe(false);
    expect(result.kind).toBe("authentication_failed");
    expect(result.message).toContain("APIキーが設定されています");
    expect(result.message).not.toContain("想定外の応答");
  });

  test("鍵を入れてあって 403 で断られても、鍵の問題（請求設定の案内にしない）", async () => {
    bindStrataKeyStore(fakeKeyStore(FAKE_KEY).store);
    stubFetch(() => jsonResponse({ error: "forbidden" }, 403));
    const error = (await new StrataProvider(noOthers).listModels().catch((e: unknown) => e)) as AIError;
    expect(error).toBeInstanceOf(AIError);
    expect(error.kind).toBe("authentication_failed");
    expect(error.status).toBe(403);
    expect(error.message).toContain("受け付けませんでした");
  });

  test("生成で 401 なら、指定を外して出し直さず、メモリの案内も添えない", async () => {
    const probe = vi.fn(async () => ["Ollama"]);
    const sent = stubFetch(() => jsonResponse({ error: "unauthorized" }, 401));
    const error = (await new StrataProvider(probe).generate(params).catch((e: unknown) => e)) as AIError;
    expect(error.kind).toBe("authentication_failed");
    expect(sent).toHaveLength(1);
    expect(error.message).not.toContain("メモリ");
  });

  test("**鍵の値は知らせにもログにも出ない**（口が鍵を写し返しても）", async () => {
    bindStrataKeyStore(fakeKeyStore(FAKE_KEY).store);
    stubFetch(() => jsonResponse({ error: { message: `invalid key ${FAKE_KEY}` } }, 401));
    const provider = new StrataProvider(noOthers);
    const error = (await provider.listModels().catch((e: unknown) => e)) as AIError;
    expect(error.message).not.toContain(FAKE_KEY);
    // 詳細は口の言い分そのまま（ログへ行く）。ログの書き出しで伏せ字になる
    expect(redactSecrets(`${error.message} ${error.detail ?? ""}`)).not.toContain(FAKE_KEY);
    const result = await provider.testConnection();
    expect(result.message).not.toContain(FAKE_KEY);
  });
});
