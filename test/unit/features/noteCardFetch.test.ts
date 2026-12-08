import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { createNoteCardInfoSource } from "../../../src/features/noteCardFetch";

/**
 * 原稿（note）のカードの題名と絵の通信の中身（作者の答え 2026-12-08。設計書6.69）。
 *
 * 転送（リダイレクト）は1回ずつ行き先を確かめて自分で追う。転送先・ページが指す絵の
 * 置き場が http や家の中なら、そこへは1回も問い合わせず、カードは URL の形のまま。
 *
 * 本物の `fetch` の代わりに、行き先の表を持つ偽物を置く。偽物は `redirect` が
 * `"manual"` でなければ、本物と同じく Location を自分で追う（行き先を確かめずに
 * 家の中まで飛ぶ、直す前の形を写すため）。訪ねた URL はすべて記録する。
 */

type Route =
  | { status: number; location: string }
  | { status: 200; type: string; body: string | Uint8Array };

const originalGetConfiguration = vscode.workspace.getConfiguration;

let visited: string[];
let routes: Record<string, Route>;

function respond(url: string): Response {
  const route = routes[url];
  if (!route) return new Response("無い", { status: 404 });
  if ("location" in route) {
    return new Response(null, { status: route.status, headers: { location: route.location } });
  }
  return new Response(route.body, { status: 200, headers: { "content-type": route.type } });
}

const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  let url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  for (let hop = 0; hop < 20; hop++) {
    visited.push(url);
    const response = respond(url);
    const location = response.headers.get("location");
    if (init?.redirect === "manual" || response.status < 300 || response.status >= 400 || !location) {
      return response;
    }
    url = new URL(location, url).toString();
  }
  throw new Error("転送が多すぎる");
};

/** 名前を引く口の偽物（本物の DNS を引かせない） */
function resolver(table: Record<string, string[]>) {
  return async (name: string): Promise<string[]> => table[name] ?? ["93.184.216.34"];
}

function enableSetting(): void {
  (vscode.workspace as { getConfiguration: unknown }).getConfiguration = () => ({
    get: <T>(key: string, defaultValue: T): T =>
      (key === "noteEditor.fetchCardInfo" ? true : defaultValue) as T,
  });
}

beforeEach(() => {
  visited = [];
  routes = {};
  vi.stubGlobal("fetch", fakeFetch);
  enableSetting();
});

afterEach(() => {
  vi.unstubAllGlobals();
  (vscode.workspace as { getConfiguration: unknown }).getConfiguration = originalGetConfiguration;
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

describe("カードの問い合わせ：転送と絵の置き場の行き先を確かめる", () => {
  it("https の外のサイトは今までどおり取る（転送も追う）", async () => {
    routes = {
      "https://example.com/a": { status: 301, location: "https://www.example.com/a" },
      "https://www.example.com/a": {
        status: 200,
        type: "text/html",
        body: '<meta property="og:title" content="記事の題"><meta property="og:image" content="https://cdn.example.net/t.png">',
      },
      "https://cdn.example.net/t.png": { status: 302, location: "/t2.png" },
      "https://cdn.example.net/t2.png": { status: 200, type: "image/png", body: PNG },
    };
    const logs: string[] = [];
    const source = createNoteCardInfoSource((t) => logs.push(t), { resolveHost: resolver({}) });
    source.want(["https://example.com/a"], () => undefined);
    await source.settled();
    expect(source.known("https://example.com/a")).toEqual({
      title: "記事の題",
      image: "data:image/png;base64,iVBORw==",
    });
    expect(visited).toEqual([
      "https://example.com/a",
      "https://www.example.com/a",
      "https://cdn.example.net/t.png",
      "https://cdn.example.net/t2.png",
    ]);
  });

  it("転送先が家の中・http なら、そこへは問い合わせず URL の形のまま", async () => {
    for (const target of [
      "https://127.0.0.1/admin",
      "http://www.example.com/a",
      "https://192.168.1.1/",
      "https://2130706433/",
      "https://[::1]/",
      "https://printer.local/",
    ]) {
      visited = [];
      routes = {
        "https://example.com/a": { status: 302, location: target },
        [new URL(target).toString()]: {
          status: 200,
          type: "text/html",
          body: '<meta property="og:title" content="家の中">',
        },
      };
      const logs: string[] = [];
      const source = createNoteCardInfoSource((t) => logs.push(t), { resolveHost: resolver({}) });
      source.want(["https://example.com/a"], () => undefined);
      await source.settled();
      expect(visited, target).toEqual(["https://example.com/a"]);
      expect(source.known("https://example.com/a"), target).toBeUndefined();
      expect(logs.join("\n"), target).toContain("https://example.com/a");
    }
  });

  it("ページが指す絵（とその転送先）が家の中・http なら、絵は取らず題名だけ", async () => {
    for (const [image, extra] of [
      ["https://10.0.0.5/t.png", {}],
      ["http://cdn.example.net/t.png", {}],
      [
        "https://cdn.example.net/t.png",
        { "https://cdn.example.net/t.png": { status: 302, location: "https://169.254.169.254/x" } },
      ],
    ] as Array<[string, Record<string, Route>]>) {
      visited = [];
      routes = {
        "https://example.com/a": {
          status: 200,
          type: "text/html",
          body: `<meta property="og:title" content="記事の題"><meta property="og:image" content="${image}">`,
        },
        "https://10.0.0.5/t.png": { status: 200, type: "image/png", body: PNG },
        "http://cdn.example.net/t.png": { status: 200, type: "image/png", body: PNG },
        "https://169.254.169.254/x": { status: 200, type: "image/png", body: PNG },
        ...extra,
      };
      const source = createNoteCardInfoSource(() => undefined, { resolveHost: resolver({}) });
      source.want(["https://example.com/a"], () => undefined);
      await source.settled();
      expect(source.known("https://example.com/a"), image).toEqual({ title: "記事の題" });
      expect(
        visited.filter((u) => /10\.0\.0\.5|^http:|169\.254/.test(u)),
        image
      ).toEqual([]);
    }
  });

  it("名前を引いた先が家の中の番地なら問い合わせない", async () => {
    routes = {
      "https://rebind.example.org/a": {
        status: 200,
        type: "text/html",
        body: '<meta property="og:title" content="家の中">',
      },
    };
    const source = createNoteCardInfoSource(() => undefined, {
      resolveHost: resolver({ "rebind.example.org": ["93.184.216.34", "127.0.0.1"] }),
    });
    source.want(["https://rebind.example.org/a"], () => undefined);
    await source.settled();
    expect(visited).toEqual([]);
    expect(source.known("https://rebind.example.org/a")).toBeUndefined();
  });

  it("名前を引けないときは、名前と番地の判定だけで進める", async () => {
    routes = {
      "https://example.com/a": {
        status: 200,
        type: "text/html",
        body: '<meta property="og:title" content="記事の題">',
      },
    };
    const source = createNoteCardInfoSource(() => undefined, {
      resolveHost: async () => {
        throw new Error("引けない");
      },
    });
    source.want(["https://example.com/a"], () => undefined);
    await source.settled();
    expect(source.known("https://example.com/a")).toEqual({ title: "記事の題" });
  });

  it("manual を守らずに転送を追ってしまう実行環境では、取れた中身を使わない", async () => {
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      visited.push(String(input));
      const response = new Response('<meta property="og:title" content="家の中">', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
      // 途中で家の中へ転送されたかもしれないのに、こちらには行き先が見えなかった形
      Object.defineProperty(response, "redirected", { value: true });
      return response;
    });
    const logs: string[] = [];
    const source = createNoteCardInfoSource((t) => logs.push(t), { resolveHost: resolver({}) });
    source.want(["https://example.com/a"], () => undefined);
    await source.settled();
    expect(source.known("https://example.com/a")).toBeUndefined();
    expect(logs.join("\n")).toContain("転送の行き先を確かめられない");
  });

  it("転送が多すぎるときは、途中でやめて URL の形のまま", async () => {
    routes = {};
    for (let i = 0; i < 10; i++) {
      routes[`https://example.com/${i}`] = { status: 302, location: `https://example.com/${i + 1}` };
    }
    routes["https://example.com/10"] = {
      status: 200,
      type: "text/html",
      body: '<meta property="og:title" content="遠い">',
    };
    const logs: string[] = [];
    const source = createNoteCardInfoSource((t) => logs.push(t), { resolveHost: resolver({}) });
    source.want(["https://example.com/0"], () => undefined);
    await source.settled();
    expect(source.known("https://example.com/0")).toBeUndefined();
    expect(visited.length).toBeLessThanOrEqual(6);
  });
});
