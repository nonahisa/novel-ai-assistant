import { describe, expect, test } from "vitest";
import {
  gpuText,
  nothingLoadedMessage,
  parseLmStudioLoadedInstances,
  parseOllamaLoadedModels,
  readLoadedModels,
  requestUnload,
  targetHeading,
  unloadResultMessage,
  type LoadedModel,
  type UnloadFetch,
} from "../../../src/core/localModelUnload";

/** 決めた道だけに答える。**決めていない道は落とす**（本物へ頼みを送らない） */
function fakeFetch(routes: Record<string, { status?: number; body: unknown } | Error>) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  const fetcher: UnloadFetch = async (url, init) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      ...(typeof init.body === "string" ? { body: JSON.parse(init.body) } : {}),
    });
    const route = routes[new URL(url).pathname];
    if (!route) throw new Error(`決めていない宛先: ${url}`);
    if (route instanceof Error) throw route;
    const text = typeof route.body === "string" ? route.body : JSON.stringify(route.body);
    return new Response(text, { status: route.status ?? 200 });
  };
  return { fetcher, calls };
}

const OLLAMA = "http://localhost:11434";
const LMSTUDIO = "http://localhost:1234/v1";
const GB = 1024 ** 3;

describe("載っているモデルの読み", () => {
  test("Ollama：GPU に全部載っていれば量を出し、分けて載せていれば量を出さない（申告が当てにならない）", async () => {
    const { fetcher } = fakeFetch({
      "/api/ps": {
        body: {
          models: [
            { name: "gemma4:e4b", size: 5.9 * GB, size_vram: 5.9 * GB },
            { name: "gemma4:26b", size: 1227557434, size_vram: 902960248 },
          ],
        },
      },
    });
    const reading = await readLoadedModels("ollama", `${OLLAMA}/`, fetcher);
    expect(reading.kind).toBe("ok");
    const models = reading.kind === "ok" ? reading.models : [];
    expect(models.map((m) => [m.id, gpuText(m)])).toEqual([
      ["gemma4:e4b", "GPU に約5.9GB"],
      ["gemma4:26b", "GPU と CPU に分けて搭載"],
    ]);
  });

  test("LM Studio：`loaded_instances` の id を拾い、載っていないモデルは並べない", async () => {
    const { fetcher, calls } = fakeFetch({
      "/api/v1/models": {
        body: {
          models: [
            { type: "llm", key: "google/gemma-4", loaded_instances: [{ id: "google/gemma-4" }, { id: "google/gemma-4:2" }] },
            { type: "embedding", key: "nomic", loaded_instances: [] },
          ],
        },
      },
    });
    const reading = await readLoadedModels("lmstudio", LMSTUDIO, fetcher);
    expect(reading).toEqual({
      kind: "ok",
      models: [
        { target: "lmstudio", name: "google/gemma-4", id: "google/gemma-4" },
        { target: "lmstudio", name: "google/gemma-4:2", id: "google/gemma-4:2" },
      ],
    });
    expect(calls.map((c) => c.url)).toEqual(["http://localhost:1234/api/v1/models"]);
  });

  test.each([
    ["404", { status: 404, body: { error: "not found" } }],
    ["200 で知らない口への返事", { body: { error: "Unexpected endpoint or method" } }],
  ])("LM Studio の古いバージョン（%s）：前の口で読み、こちらからは下ろせない印を付ける", async (_name, v1) => {
    const { fetcher } = fakeFetch({
      "/api/v1/models": v1,
      "/api/v0/models": {
        body: { data: [{ id: "a", state: "loaded" }, { id: "b", state: "not-loaded" }] },
      },
    });
    expect(await readLoadedModels("lmstudio", LMSTUDIO, fetcher)).toEqual({
      kind: "ok",
      models: [{ target: "lmstudio", name: "a", id: "a", manual: true }],
    });
  });

  test("届かないときは unreachable。断られたとき・形が違うときは unreadable（どちらも「無い」にしない）", async () => {
    const down = fakeFetch({ "/api/ps": new Error("ECONNREFUSED"), "/api/v1/models": new Error("ECONNREFUSED") });
    expect((await readLoadedModels("ollama", OLLAMA, down.fetcher)).kind).toBe("unreachable");
    expect((await readLoadedModels("lmstudio", LMSTUDIO, down.fetcher)).kind).toBe("unreachable");
    // 届かないときに前の口まで叩かない
    expect(down.calls.filter((c) => c.url.includes("1234"))).toHaveLength(1);

    const denied = fakeFetch({ "/api/v1/models": { status: 401, body: {} }, "/api/ps": { body: { data: [] } } });
    expect(await readLoadedModels("lmstudio", LMSTUDIO, denied.fetcher)).toEqual({ kind: "unreadable", reason: "HTTP 401" });
    expect((await readLoadedModels("ollama", OLLAMA, denied.fetcher)).kind).toBe("unreadable");

    const html = fakeFetch({ "/api/ps": { body: "<html>" } });
    expect((await readLoadedModels("ollama", OLLAMA, html.fetcher)).kind).toBe("unreadable");
  });

  test("行はあるのに名前が読めない答えを、「載っていない」にしない", () => {
    expect(parseOllamaLoadedModels({ models: [{}] })).toBeUndefined();
    expect(parseOllamaLoadedModels({ models: [] })).toEqual([]);
    expect(parseLmStudioLoadedInstances({ models: [{ key: "x", loaded_instances: [{}] }] })).toEqual([
      { target: "lmstudio", name: "x", id: "x", manual: true },
    ]);
  });
});

describe("下ろす頼みの形（公式の文書のとおり）", () => {
  test("Ollama は model と keep_alive: 0 だけ、LM Studio は instance_id だけ", async () => {
    const { fetcher, calls } = fakeFetch({
      "/api/generate": { body: { done: true } },
      "/api/v1/models/unload": { body: { instance_id: "m" } },
    });
    const model = (target: "ollama" | "lmstudio"): LoadedModel => ({ target, name: "m", id: "m" });
    expect(await requestUnload(model("ollama"), OLLAMA, fetcher)).toEqual({ ok: true });
    expect(await requestUnload(model("lmstudio"), LMSTUDIO, fetcher)).toEqual({ ok: true });
    expect(calls).toEqual([
      { url: `${OLLAMA}/api/generate`, method: "POST", body: { model: "m", keep_alive: 0 } },
      { url: "http://localhost:1234/api/v1/models/unload", method: "POST", body: { instance_id: "m" } },
    ]);
  });
});

describe("画面の文", () => {
  test("別のパソコンの手元のAIは、見出しで分かる", () => {
    expect(targetHeading("ollama", OLLAMA)).toBe("Ollama（このパソコン）");
    expect(targetHeading("lmstudio", "https://mypc.tail1234.ts.net/v1")).toBe(
      "LM Studio（別のパソコン：mypc.tail1234.ts.net）"
    );
  });

  test("載っていないときは見た場所を言い、届かない相手があれば先に言う", () => {
    const endpoints = { ollama: OLLAMA, lmstudio: LMSTUDIO };
    const none = { kind: "ok", models: [] } as const;
    const down = { kind: "unreachable", reason: "答えませんでした" } as const;
    expect(nothingLoadedMessage({ ollama: none, lmstudio: none }, endpoints)).toBe(
      "読み込まれているモデルはありません。確認した接続先は、Ollama は localhost:11434、LM Studio は localhost:1234 です。" +
        "接続先は、メニューの「環境設定」→「設定管理」で変更できます。"
    );
    expect(nothingLoadedMessage({ ollama: none, lmstudio: down }, endpoints)).toMatch(
      /^LM Studio には接続できませんでした（答えませんでした）。Ollama に読み込まれているモデルはありません。/
    );
    expect(nothingLoadedMessage({ ollama: down, lmstudio: down }, endpoints)).not.toContain("読み込まれているモデルはありません");
  });

  test("できなかったことを、できたことより先に書く", () => {
    const m = (name: string): LoadedModel => ({ target: "ollama", name, id: name });
    const { text, failed } = unloadResultMessage([
      { model: m("a"), result: "done" },
      { model: m("b"), result: "remaining" },
    ]);
    expect(failed).toBe(true);
    expect(text.indexOf("「b」（Ollama）を解放できませんでした")).toBe(0);
    expect(text).toContain("「a」（Ollama）を解放しました。");
  });

  test("断られたモデルには訳だけを言い、「使っている途中なら」と言わない", () => {
    const model: LoadedModel = { target: "ollama", name: "c", id: "c" };
    expect(unloadResultMessage([{ model, result: "remaining", reason: "HTTP 400" }]).text).toBe(
      "「c」（Ollama）を解放できませんでした（HTTP 400）。"
    );
  });
});
