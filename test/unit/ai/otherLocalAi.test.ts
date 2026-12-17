import { afterEach, describe, expect, it, vi } from "vitest";
import { workspace } from "../support/vscodeStub";
import {
  isLocalProvider,
  noteOtherLocalAiRunning,
  otherLocalAis,
} from "../../../src/ai/otherLocalAi";
import { bindStrataKeyStore } from "../../../src/ai/strataProvider";

/**
 * **2つの推論エンジンが同じメモリを取り合う状況は、こちらが作っている**
 * （設計書6.62.2）。機能別割当で「誤字脱字はLM Studio、抽出はOllama」と
 * 分けられる作りなので、両方が同時に載ることがある。
 *
 * 作者のログ（2026-09-01）では、LM Studio が12Bを文脈131,072で保持している
 * 最中に Ollama が18GBのモデルを載せにいって落ちた。それなのに案内は
 * 「より小さいモデルを選ぶか、文脈を短く」だけで、**いちばん効く一手
 * （もう一方を終了する）を言っていなかった。**
 */
describe("もう一方の手元AI", () => {
  afterEach(() => {
    workspace.getConfiguration = () => ({
      get: <T>(_key: string, defaultValue: T): T => defaultValue,
    });
  });

  it("手元で動くのは Ollama と LM Studio と Strata", () => {
    expect(isLocalProvider("ollama")).toBe(true);
    expect(isLocalProvider("lmstudio")).toBe(true);
    expect(isLocalProvider("strata")).toBe(true);
    expect(isLocalProvider("sakura")).toBe(false);
    expect(isLocalProvider("claude")).toBe(false);
  });

  it("失敗した側から見た相手を、ほかの手元AIの全部で返す（Strata を足して3つ）", () => {
    const names = (id: Parameters<typeof otherLocalAis>[0]) =>
      otherLocalAis(id).map((other) => other.name);
    expect(names("ollama")).toEqual(["LM Studio", "Strata"]);
    expect(names("lmstudio")).toEqual(["Ollama", "Strata"]);
    expect(names("strata")).toEqual(["Ollama", "LM Studio"]);
  });

  it("**失敗した側と同じ接続先のものは相手に数えない**（LM Studio の欄を llama-server の 8080 へ向けたとき）", () => {
    // Strata の既定（127.0.0.1:8080）と同じサーバーを指すと、自分自身へ終了を勧めてしまう
    workspace.getConfiguration = () => ({
      get: <T>(key: string, defaultValue: T): T =>
        key === "lmstudio.endpoint" ? ("http://localhost:8080/v1" as T) : defaultValue,
    });
    expect(otherLocalAis("lmstudio").map((other) => other.name)).toEqual(["Ollama"]);
    expect(otherLocalAis("strata").map((other) => other.name)).toEqual(["Ollama"]);
  });

  it("**相手どうしが同じ接続先なら1つにまとめる**（Ollama が失敗し、LM Studio の欄が Strata と同じ 8080）", () => {
    workspace.getConfiguration = () => ({
      get: <T>(key: string, defaultValue: T): T =>
        key === "lmstudio.endpoint" ? ("http://127.0.0.1:8080/v1" as T) : defaultValue,
    });
    expect(otherLocalAis("ollama").map((other) => other.name)).toEqual(["LM Studio"]);
  });

  it("**8080 に別のサーバーが答えても、OpenAI の形の一覧が返らなければ Strata を数えない**", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = String(input);
        // 8080 では別物（OpenAI の形でない答え）。1234 の LM Studio は止まっている
        if (url.includes(":8080")) return new Response("<html>ほかのアプリ</html>", { status: 200 });
        return Promise.reject(new TypeError("fetch failed"));
      })
    );
    try {
      expect(await noteOtherLocalAiRunning("ollama")).toBe("");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("OpenAI の形の一覧が返れば、Strata を動いていると数える", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) =>
        String(input) === "http://127.0.0.1:8080/v1/models"
          ? new Response(JSON.stringify({ data: [{ id: "m" }] }), { status: 200 })
          : Promise.reject(new TypeError("fetch failed"))
      )
    );
    try {
      const note = await noteOtherLocalAiRunning("ollama");
      expect(note).toContain("Strata");
      expect(note).not.toContain("LM Studio");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("クラウドのAIには相手がいない（メモリを取り合わない）", () => {
    expect(otherLocalAis("sakura")).toEqual([]);
    expect(otherLocalAis("gemini")).toEqual([]);
  });

  it("動いているものだけを名前に出す", async () => {
    const note = await noteOtherLocalAiRunning("strata", async (endpoint) =>
      endpoint.includes("11434")
    );
    expect(note).toContain("Ollama");
    expect(note).not.toContain("LM Studio");
  });

  it("相手が動いていれば、終了を勧める一文を返す", async () => {
    const note = await noteOtherLocalAiRunning("ollama", async () => true);
    expect(note).toContain("LM Studio");
    expect(note).toContain("取り合");
  });

  it("**動いていなければ何も言わない**", async () => {
    // 心当たりの無い助言を並べると、本当に効く助言まで読み飛ばされる
    expect(await noteOtherLocalAiRunning("ollama", async () => false)).toBe("");
  });

  it("クラウドのAIでは何も言わない", async () => {
    const probe = vi.fn(async () => true);
    expect(await noteOtherLocalAiRunning("claude", probe)).toBe("");
    // 相手がいないので、確かめにも行かない
    expect(probe).not.toHaveBeenCalled();
  });

  it("確かめられなくても、元の失敗の報告を妨げない", async () => {
    const note = await noteOtherLocalAiRunning("lmstudio", async () => {
      throw new Error("繋がらない");
    });
    expect(note).toBe("");
  });
});

describe("Strata の APIキー（2026-12-18）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    bindStrataKeyStore(undefined);
  });

  it("**Strata を確かめるときだけ Strata の鍵を付ける**（鍵を作った Strata も動いていると数える。LM Studio へは送らない）", async () => {
    const key = "strata-fake-key-0123456789";
    bindStrataKeyStore({
      get: async () => key,
      store: async () => undefined,
      delete: async () => undefined,
    });
    const seen: Array<{ url: string; auth: string | undefined }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        seen.push({ url, auth });
        if (url === "http://127.0.0.1:8080/v1/models") {
          return auth === `Bearer ${key}`
            ? new Response(JSON.stringify({ data: [{ id: "m" }] }), { status: 200 })
            : new Response("{}", { status: 401 });
        }
        return Promise.reject(new TypeError("fetch failed"));
      })
    );
    expect(await noteOtherLocalAiRunning("ollama")).toContain("Strata");
    expect(seen.find((s) => s.url.includes(":1234"))?.auth).toBeUndefined();
    expect(seen.find((s) => s.url.includes(":8080"))?.auth).toBe(`Bearer ${key}`);
  });
});
