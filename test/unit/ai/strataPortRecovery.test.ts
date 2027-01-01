import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StrataProvider, bindStrataKeyStore, type StrataKeyStore } from "../../../src/ai/strataProvider";
import {
  bindStrataLogSource,
  forgetStrataPortSearch,
  type StrataLogSource,
} from "../../../src/ai/strataPortRecovery";
import { AIError } from "../../../src/ai/types";
import { clearSecrets } from "../../../src/core/logger";
import { ConfigurationTarget, window, workspace } from "../support/vscodeStub";
import { jsonResponse } from "../support/aiResponses";

/**
 * Strata の港が変わったとき、起動の記録から今の口を探して宛先を直す
 * （作者の頼み 2026-12-18「港が変わる件も直してください」→ 答え「統合が自動で探す」）。
 *
 * **本物の記録は読まない。** 記録を読む口は作り物に差し替える（`bindStrataLogSource`）。
 * 口（fetch）も作り物で、港ごとに「動いていない」「Strata」「ほかのサーバー」を返し分ける。
 */

const OLD = "http://127.0.0.1:8080/v1";
const NEW_PORT = 47831;
const NEW = `http://127.0.0.1:${NEW_PORT}/v1`;
const HOST_LINE = (port: number) => `[host] strata host  ·  http://127.0.0.1:${port}`;

/** 本物の Strata の一覧の形 */
const STRATA_MODELS = {
  data: [{ id: "qwen4-35b-a3b-compact", owned_by: "strata", status: { value: "loaded" }, context_length: 131072 }],
};

const chatOk = {
  choices: [{ message: { content: "{\"ok\":true}" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 3 },
};

const params = {
  systemPrompt: "system",
  userPrompt: "user",
  model: "qwen4-35b-a3b-compact",
  temperature: 0.2,
};

const noOthers = async (): Promise<string[]> => [];

/** 設定の作り物。`update` で書いた値が次の `get` に効く。書いた先を溜める */
let settings: Record<string, unknown>;
let updates: { key: string; value: unknown; target: unknown }[];
let notices: string[];

function stubSettings(initial: Record<string, unknown>): void {
  settings = { ...initial };
  updates = [];
  workspace.getConfiguration = (() => ({
    get: <T>(key: string, defaultValue: T): T => (key in settings ? (settings[key] as T) : defaultValue),
    update: async (key: string, value: unknown, target: unknown) => {
      updates.push({ key, value, target });
      settings[key] = value;
    },
  })) as unknown as typeof workspace.getConfiguration;
}

interface Sent {
  url: string;
  authorization?: string;
}

/**
 * 港ごとに答えを返す fetch の作り物。
 * `ports` に無い港は「動いていない」（接続を断られた）
 */
function stubPorts(ports: Record<number, (url: string) => Response>): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      sent.push({ url, authorization: headers.Authorization });
      const port = Number(new URL(url).port);
      const respond = ports[port];
      if (!respond) throw new TypeError("fetch failed");
      return respond(url);
    })
  );
  return sent;
}

/** 本物の Strata：一覧は Strata の形、生成は通る、/props は無い */
const strataAt = (url: string): Response =>
  url.endsWith("/models")
    ? jsonResponse(STRATA_MODELS)
    : url.endsWith("/chat/completions")
      ? jsonResponse(chatOk)
      : jsonResponse({}, 404);

function logSource(texts: string[]): ReturnType<typeof vi.fn<StrataLogSource>> {
  return vi.fn<StrataLogSource>(async () => ({ ok: true, texts }));
}

beforeEach(() => {
  stubSettings({});
  notices = [];
  window.showInformationMessage = (async (message: string) => {
    notices.push(message);
    return undefined;
  }) as typeof window.showInformationMessage;
  forgetStrataPortSearch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  bindStrataLogSource(undefined);
  bindStrataKeyStore(undefined);
  forgetStrataPortSearch();
  clearSecrets();
  window.showInformationMessage = (async () => undefined) as typeof window.showInformationMessage;
});

describe("つながらないとき、起動の記録から今の口を探して直す", () => {
  test("生成：記録の港が Strata の形で答えれば、宛先を書き換え、知らせを1回出し、1回だけ試し直して通る", async () => {
    const source = logSource([`[shell] Strata desktop 0.2.33 starting\n${HOST_LINE(NEW_PORT)}`]);
    bindStrataLogSource(source);
    const sent = stubPorts({ [NEW_PORT]: strataAt });

    const result = await new StrataProvider(noOthers).generate(params);

    expect(result.text).toBe("{\"ok\":true}");
    expect(updates).toEqual([{ key: "strata.endpoint", value: NEW, target: ConfigurationTarget.Global }]);
    expect(notices).toEqual([
      "Strata のポート番号が変わっていたため、接続先を http://127.0.0.1:8080 から http://127.0.0.1:47831 に変更しました。",
    ]);
    // 古い港へ1回 → 確かめ1回 → 新しい港へ1回
    expect(sent.map((entry) => entry.url)).toEqual([
      `${OLD}/chat/completions`,
      `${NEW}/models`,
      `${NEW}/chat/completions`,
    ]);
    expect(source).toHaveBeenCalledTimes(1);
  });

  test("接続の確認（AIの設定で選んだとき）：一覧の読み取りがつながらなくても、探して直して通る", async () => {
    bindStrataLogSource(logSource([HOST_LINE(NEW_PORT)]));
    stubPorts({ [NEW_PORT]: strataAt });

    const result = await new StrataProvider(noOthers).testConnection();

    expect(result.ok).toBe(true);
    expect(result.modelCount).toBe(1);
    expect(settings["strata.endpoint"]).toBe(NEW);
    expect(notices).toHaveLength(1);
  });

  test("鍵を作ってある Strata（確かめで 401）も Strata とみなす。確かめには作者の鍵を付けない", async () => {
    const key = "strata-fake-key-0123456789";
    const map = new Map([["novelai.strata.apiKey", key]]);
    const store: StrataKeyStore = {
      get: async (name) => map.get(name),
      store: async (name, value) => {
        map.set(name, value);
      },
      delete: async (name) => {
        map.delete(name);
      },
    };
    bindStrataKeyStore(store);
    bindStrataLogSource(logSource([HOST_LINE(NEW_PORT)]));
    const sent = stubPorts({
      [NEW_PORT]: (url) => {
        // 鍵を作ってある Strata：正しい鍵でなければ断る
        // 送られた見出しは、溜めた最後の1つ（呼ばれるのは送ったあと）
        const last = sent.at(-1);
        if (last?.authorization !== `Bearer ${key}`) return jsonResponse({ error: "unauthorized" }, 401);
        return strataAt(url);
      },
    });

    const result = await new StrataProvider(noOthers).generate(params);

    expect(result.text).toBe("{\"ok\":true}");
    const probe = sent.find((entry) => entry.url === `${NEW}/models`);
    expect(probe?.authorization).toBe("Bearer none");
    const retried = sent.filter((entry) => entry.url === `${NEW}/chat/completions`);
    expect(retried).toHaveLength(1);
    expect(retried[0].authorization).toBe(`Bearer ${key}`);
  });

  test("記録の港がほかのサーバー（Strata の形で答えない）なら書き換えず、見つからなかった旨を添える", async () => {
    bindStrataLogSource(logSource([HOST_LINE(NEW_PORT)]));
    stubPorts({ [NEW_PORT]: () => jsonResponse({ data: [{ id: "m", owned_by: "organization_owner" }] }) });

    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;

    expect(error).toBeInstanceOf(AIError);
    expect(error.kind).toBe("not_running");
    expect(error.message).toContain(`Strata が動いていません（${OLD}）`);
    expect(error.message).toContain("起動の記録からも今の口を見つけられませんでした。");
    expect(updates).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("記録の港も動いていなければ（アプリを閉じた）、書き換えず、見つからなかった旨を添える", async () => {
    bindStrataLogSource(logSource([HOST_LINE(NEW_PORT)]));
    stubPorts({});

    const result = await new StrataProvider(noOthers).testConnection();

    expect(result.ok).toBe(false);
    expect(result.kind).toBe("not_running");
    expect(result.message).toContain("起動の記録からも今の口を見つけられませんでした。");
    expect(updates).toEqual([]);
  });

  test("記録を読めない（置き場が無い・Windows 以外）なら、見つからなかった旨を添える", async () => {
    bindStrataLogSource(async () => ({ ok: false, reason: "起動の記録（desktop-*.log）がありません。" }));
    stubPorts({});

    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;

    expect(error.message).toContain("起動の記録からも今の口を見つけられませんでした。");
  });

  test("記録の港が今の宛先と同じなら、確かめずに見つからなかった扱い（localhost と 127.0.0.1 は同じ）", async () => {
    stubSettings({ "strata.endpoint": "http://localhost:8080/v1" });
    bindStrataLogSource(logSource([HOST_LINE(8080)]));
    const sent = stubPorts({});

    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;

    expect(error.message).toContain("起動の記録からも今の口を見つけられませんでした。");
    expect(sent.map((entry) => entry.url)).toEqual(["http://localhost:8080/v1/chat/completions"]);
  });

  test("書き換えた先でもつながらなければ、試し直しは1回だけ。知らせは書き換えた宛先で出す", async () => {
    bindStrataLogSource(logSource([HOST_LINE(NEW_PORT)]));
    // 一覧は答えるが、生成は落ちる（確かめのあとでアプリを閉じた）
    let probed = false;
    const sent = stubPorts({
      [NEW_PORT]: (url) => {
        if (url.endsWith("/models") && !probed) {
          probed = true;
          return jsonResponse(STRATA_MODELS);
        }
        throw new TypeError("fetch failed");
      },
    });

    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;

    expect(error.kind).toBe("not_running");
    expect(error.message).toContain(`Strata が動いていません（${NEW}）`);
    expect(error.message).not.toContain("起動の記録からも");
    expect(sent.filter((entry) => entry.url.endsWith("/chat/completions"))).toHaveLength(2);
  });

  test("同じ回の中で何度も探さない：並んだ依頼は探しを1つ共有し、書き換えと知らせは1回", async () => {
    const source = logSource([HOST_LINE(NEW_PORT)]);
    bindStrataLogSource(source);
    stubPorts({ [NEW_PORT]: strataAt });
    const provider = new StrataProvider(noOthers);

    const results = await Promise.all([provider.generate(params), provider.generate(params), provider.generate(params)]);

    expect(results.map((result) => result.text)).toEqual(Array(3).fill("{\"ok\":true}"));
    expect(source).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    expect(notices).toHaveLength(1);
  });

  test("見つからなかったあと、続けて失敗した依頼でも記録を読み直さない", async () => {
    const source = logSource([HOST_LINE(NEW_PORT)]);
    bindStrataLogSource(source);
    stubPorts({});
    const provider = new StrataProvider(noOthers);

    for (let i = 0; i < 4; i++) {
      const error = (await provider.generate(params).catch((e: unknown) => e)) as AIError;
      expect(error.message).toContain("起動の記録からも今の口を見つけられませんでした。");
    }
    expect(source).toHaveBeenCalledTimes(1);
  });
});

describe("探さないとき", () => {
  test("宛先がほかのパソコンを指していれば、探さず・書き換えない", async () => {
    stubSettings({ "strata.endpoint": "http://192.168.1.20:8080/v1" });
    const source = logSource([HOST_LINE(NEW_PORT)]);
    bindStrataLogSource(source);
    stubPorts({ [NEW_PORT]: strataAt });

    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;

    expect(error.kind).toBe("not_running");
    expect(error.message).toContain("接続先のパソコン");
    expect(source).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  test("つながらない以外の失敗（鍵で断られた・5xx）では探さない", async () => {
    const source = logSource([HOST_LINE(NEW_PORT)]);
    bindStrataLogSource(source);
    stubPorts({ 8080: () => jsonResponse({ error: "unauthorized" }, 401), [NEW_PORT]: strataAt });
    const rejected = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;
    expect(rejected.kind).toBe("authentication_failed");

    stubPorts({ 8080: () => jsonResponse({ error: "boom" }, 500), [NEW_PORT]: strataAt });
    const failed = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;
    expect(failed.kind).toBe("bad_response");

    expect(source).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  test("使えるかの確かめ（はじめての起動の声かけが全部のAIを回して呼ぶ）では探さない", async () => {
    const source = logSource([HOST_LINE(NEW_PORT)]);
    bindStrataLogSource(source);
    stubPorts({ [NEW_PORT]: strataAt });
    expect(await new StrataProvider(noOthers).isConfigured()).toBe(false);
    expect(source).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  test("記録を読む口が繋がっていなければ（試験・拡張機能の起動前）探さず、見つからなかった旨も添えない", async () => {
    stubPorts({ [NEW_PORT]: strataAt });
    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;
    expect(error.message).toContain("Strata が動いていません");
    expect(error.message).not.toContain("起動の記録");
    expect(updates).toEqual([]);
  });

  test("設定を書き換えられなければ、試し直さず、見つからなかった扱い", async () => {
    bindStrataLogSource(logSource([HOST_LINE(NEW_PORT)]));
    const sent = stubPorts({ [NEW_PORT]: strataAt });
    workspace.getConfiguration = (() => ({
      get: <T>(_key: string, defaultValue: T): T => defaultValue,
      update: async () => {
        throw new Error("書けない");
      },
    })) as unknown as typeof workspace.getConfiguration;

    const error = (await new StrataProvider(noOthers).generate(params).catch((e: unknown) => e)) as AIError;

    expect(error.message).toContain("起動の記録からも今の口を見つけられませんでした。");
    expect(sent.filter((entry) => entry.url.endsWith("/chat/completions"))).toHaveLength(1);
    expect(notices).toEqual([]);
  });
});
