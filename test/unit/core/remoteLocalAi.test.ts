import { describe, expect, test } from "vitest";
import {
  LOCAL_AI_ONLY_TAILSCALE,
  checkRemoteLocalAi,
  endpointForRegistered,
  parseTailscaleAddress,
  registeredAddressOf,
  remoteCheckText,
  replacementNotice,
} from "../../../src/core/remoteLocalAi";

/**
 * 別のパソコンの手元のAIを Tailscale の住所で登録する決まり（設計書6.78の18。モバイル版と同じ）。
 */

describe("住所の検査", () => {
  test("Tailscale の https の住所は通る（港の番号も・大文字と末の / は整える）", () => {
    expect(parseTailscaleAddress(" https://MyPC.tail1234.ts.net/ ")).toEqual({
      ok: true,
      url: "https://mypc.tail1234.ts.net",
      host: "mypc.tail1234.ts.net",
    });
    expect(parseTailscaleAddress("https://mypc.tail1234.ts.net:8443")).toMatchObject({
      ok: true,
      url: "https://mypc.tail1234.ts.net:8443",
    });
  });

  test.each([
    ["http", "http://mypc.tail1234.ts.net"],
    ["ユーザー情報", "https://user:pw@mypc.tail1234.ts.net"],
    ["パス", "https://mypc.tail1234.ts.net/v1"],
    ["問い合わせ文字列", "https://mypc.tail1234.ts.net/?a=1"],
    ["ほかのホスト", "https://example.com"],
    ["番地", "https://100.64.0.1"],
    ["tailnet の無い名前", "https://mypc.ts.net"],
    ["URL でない", "mypc"],
  ])("%s は断る", (_name, input) => {
    expect(parseTailscaleAddress(input)).toEqual({ ok: false, reason: LOCAL_AI_ONLY_TAILSCALE });
  });

  test("断る文はモバイル版と同じ", () => {
    expect(LOCAL_AI_ONLY_TAILSCALE).toBe("Tailscale のアドレス（https://〜.ts.net）だけ登録できます");
  });
});

describe("設定に書く値と、登録かどうかの読み", () => {
  test("LM Studio は /v1 を付け、読むときは外す", () => {
    expect(endpointForRegistered("ollama", "https://a.b.ts.net")).toBe("https://a.b.ts.net");
    expect(endpointForRegistered("lmstudio", "https://a.b.ts.net")).toBe("https://a.b.ts.net/v1");
    expect(registeredAddressOf("lmstudio", "https://a.b.ts.net/v1")).toBe("https://a.b.ts.net");
    expect(registeredAddressOf("ollama", "https://a.b.ts.net/")).toBe("https://a.b.ts.net");
  });

  test("この PC・手で書いた http の宛先は登録とは読まない（そのまま使える）", () => {
    expect(registeredAddressOf("ollama", "http://localhost:11434")).toBeUndefined();
    expect(registeredAddressOf("ollama", "http://192.168.1.20:11434")).toBeUndefined();
    expect(registeredAddressOf("lmstudio", undefined)).toBeUndefined();
  });
});

describe("入れ替わりの知らせ", () => {
  test("前に登録した別の住所なら「登録してある 〇〇 と入れ替わります」", () => {
    expect(replacementNotice("ollama", "https://old.tail1.ts.net", "https://new.tail1.ts.net")).toBe(
      "登録してある Ollama（old.tail1.ts.net） と入れ替わります"
    );
  });

  test("手で書いた外の宛先も、黙って消さずに言う", () => {
    expect(replacementNotice("ollama", "http://192.168.1.20:11434", "https://new.tail1.ts.net")).toBe(
      "いまの宛先 192.168.1.20:11434 と入れ替わります"
    );
  });

  test("この PC・同じ住所なら言わない", () => {
    expect(replacementNotice("ollama", "http://localhost:11434", "https://new.tail1.ts.net")).toBeUndefined();
    expect(
      replacementNotice("lmstudio", "https://new.tail1.ts.net/v1", "https://new.tail1.ts.net")
    ).toBeUndefined();
    expect(replacementNotice("ollama", undefined, "https://new.tail1.ts.net")).toBeUndefined();
  });
});

describe("接続の確認は、モデルの一覧を GET で訊くだけ", () => {
  const recorder = (body: unknown, ok = true) => {
    const calls: Array<{ url: string; init: RequestInit; timeoutMs: number }> = [];
    const fetcher = async (url: string, init: RequestInit, timeoutMs: number) => {
      calls.push({ url, init, timeoutMs });
      return new Response(JSON.stringify(body), { status: ok ? 200 : 500 });
    };
    return { calls, fetcher };
  };

  test("Ollama は /api/tags、本文を持たない GET で10秒", async () => {
    const { calls, fetcher } = recorder({ models: [{ name: "gemma4:e4b" }, { name: "qwen3:8b" }] });
    const check = await checkRemoteLocalAi("ollama", "https://a.b.ts.net", fetcher);
    expect(check).toEqual({ kind: "ok", modelCount: 2 });
    expect(remoteCheckText(check)).toBe("接続しました（モデル 2個）");
    expect(calls).toEqual([{ url: "https://a.b.ts.net/api/tags", init: { method: "GET" }, timeoutMs: 10_000 }]);
  });

  test("LM Studio は /v1/models", async () => {
    const { calls, fetcher } = recorder({ data: [{ id: "gemma-4-12b" }] });
    const check = await checkRemoteLocalAi("lmstudio", "https://a.b.ts.net", fetcher);
    expect(check).toEqual({ kind: "ok", modelCount: 1 });
    expect(calls.map((call) => call.url)).toEqual(["https://a.b.ts.net/v1/models"]);
    expect(calls[0]?.init.body).toBeUndefined();
  });

  test("つながらないときは、確かめることを言う", async () => {
    const failing = async () => {
      throw new TypeError("fetch failed");
    };
    const check = await checkRemoteLocalAi("ollama", "https://a.b.ts.net", failing);
    expect(check).toEqual({ kind: "unreachable" });
    expect(remoteCheckText(check)).toContain("接続できませんでした");
    const { fetcher } = recorder({}, false);
    expect(await checkRemoteLocalAi("ollama", "https://a.b.ts.net", fetcher)).toEqual({ kind: "unreachable" });
  });
});

describe("Strata も別のパソコンのAIとして登録できる（2026-12-17）", () => {
  test("OpenAI 互換の口なので、LM Studio と同じく /v1 を付けて書き、外して読む", () => {
    expect(endpointForRegistered("strata", "https://a.b.ts.net")).toBe("https://a.b.ts.net/v1");
    expect(registeredAddressOf("strata", "https://a.b.ts.net/v1")).toBe("https://a.b.ts.net");
  });

  test("この PC の既定（127.0.0.1:8080）は登録ではなく、入れ替わりとも言わない", () => {
    expect(registeredAddressOf("strata", "http://127.0.0.1:8080/v1")).toBeUndefined();
    expect(replacementNotice("strata", "http://127.0.0.1:8080/v1", "https://a.b.ts.net")).toBeUndefined();
  });
});

describe("Strata の APIキー（2026-12-18）", () => {
  test("渡された鍵の見出しを付けて訊く。渡されなければ見出しを付けない（これまでどおり）", async () => {
    const calls: RequestInit[] = [];
    const fetcher = async (_url: string, init: RequestInit) => {
      calls.push(init);
      return new Response(JSON.stringify({ data: [{ id: "m" }] }), { status: 200 });
    };
    await checkRemoteLocalAi("strata", "https://a.b.ts.net", fetcher, { Authorization: "Bearer none" });
    await checkRemoteLocalAi("lmstudio", "https://a.b.ts.net", fetcher);
    expect(calls[0]).toEqual({ method: "GET", headers: { Authorization: "Bearer none" } });
    expect(calls[1]).toEqual({ method: "GET" });
  });

  test("Strata が 401・403 で断れば、つながらないではなく鍵の問題として返す（状態番号で分ける）", async () => {
    for (const status of [401, 403]) {
      const fetcher = async () => new Response("{}", { status });
      const check = await checkRemoteLocalAi("strata", "https://a.b.ts.net", fetcher, {
        Authorization: "Bearer none",
      });
      expect(check).toEqual({ kind: "keyRejected" });
      expect(remoteCheckText(check)).toContain("APIキー");
      expect(remoteCheckText(check)).not.toContain("Tailscale");
    }
  });

  test("Ollama・LM Studio の 401 はこれまでどおり「つながらない」", async () => {
    const fetcher = async () => new Response("{}", { status: 401 });
    expect(await checkRemoteLocalAi("ollama", "https://a.b.ts.net", fetcher)).toEqual({ kind: "unreachable" });
    expect(await checkRemoteLocalAi("lmstudio", "https://a.b.ts.net", fetcher)).toEqual({ kind: "unreachable" });
  });
});
