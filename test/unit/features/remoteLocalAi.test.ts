import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { workspace } from "../support/vscodeStub";
import {
  checkRegisteredRemoteLocalAi,
  registerRemoteLocalAi,
  unregisterRemoteLocalAi,
  type RemoteLocalAiDeps,
} from "../../../src/features/remoteLocalAi";
import {
  forgetLocalAiHost,
  isLocalAiHostApproved,
  rememberLocalAiHost,
  rememberLocalAiHostApproval,
} from "../../../src/features/localAiHostApproval";
import {
  localAiDestinationLine,
  localAiDestinationNotice,
  withLocalAiDestinationLine,
} from "../../../src/features/localAiDestination";
import type { LocalAiKind } from "../../../src/core/remoteLocalAi";

/**
 * ［パソコンの登録］［接続の確認］［登録の解除］（設計書6.78の18。作者の答え「代わりに使う」）。
 * 登録は宛先の設定を書き換え、登録の確認で答えたホストを覚える（最初の送信でもう一度訊かない）。
 */

const STORAGE_KEY = "novelai.localAiRemoteHosts";

let stored: Record<string, unknown> = {};
let settings: Partial<Record<LocalAiKind, string>> = {};
let fetched: Array<{ url: string; init: RequestInit }> = [];
let confirms: Array<{ message: string; detail: string }> = [];
let infos: string[] = [];
let errors: string[] = [];

const DEFAULTS: Record<LocalAiKind, string> = {
  ollama: "http://localhost:11434",
  lmstudio: "http://localhost:1234/v1",
  strata: "http://127.0.0.1:8080/v1",
};

function deps(input: {
  kind?: LocalAiKind;
  address?: string;
  answer?: boolean;
  reachable?: boolean;
}): RemoteLocalAiDeps {
  return {
    readEndpoint: (kind) => settings[kind] ?? DEFAULTS[kind],
    writeEndpoint: async (kind, value) => {
      if (value === undefined) delete settings[kind];
      else settings[kind] = value;
    },
    fetcher: async (url, init) => {
      fetched.push({ url, init });
      if (input.reachable === false) throw new TypeError("fetch failed");
      const body = url.endsWith("/api/tags") ? { models: [{ name: "gemma4:e4b" }] } : { data: [{ id: "m" }] };
      return new Response(JSON.stringify(body), { status: 200 });
    },
    pickKind: async (kinds) => (input.kind && kinds.includes(input.kind) ? input.kind : kinds[0]),
    inputAddress: async () => input.address,
    confirm: async (message, detail) => {
      confirms.push({ message, detail });
      return input.answer ?? true;
    },
    info: (message) => infos.push(message),
    error: (message) => errors.push(message),
    progress: (_title, task) => task(),
    rememberHost: rememberLocalAiHost,
    forgetHost: forgetLocalAiHost,
  };
}

const originalConfig = workspace.getConfiguration;

beforeEach(() => {
  stored = {};
  settings = {};
  fetched = [];
  confirms = [];
  infos = [];
  errors = [];
  rememberLocalAiHostApproval({
    get: <T>(key: string) => stored[key] as T | undefined,
    update: async (key: string, value: unknown) => {
      stored[key] = value;
    },
    keys: () => Object.keys(stored),
  } as never);
  workspace.getConfiguration = (() => ({
    get: <T>(key: string, defaultValue: T): T => {
      if (key === "ollama.endpoint") return (settings.ollama ?? DEFAULTS.ollama) as T;
      if (key === "lmstudio.endpoint") return (settings.lmstudio ?? DEFAULTS.lmstudio) as T;
      if (key === "strata.endpoint") return (settings.strata ?? DEFAULTS.strata) as T;
      return defaultValue;
    },
    inspect: () => undefined,
  })) as unknown as typeof workspace.getConfiguration;
});

afterEach(() => {
  workspace.getConfiguration = originalConfig;
});

describe("パソコンの登録", () => {
  test("確かめて［登録］で、宛先の設定と覚えたホストを書く。最初の送信でもう訊かない", async () => {
    const done = await registerRemoteLocalAi(deps({ kind: "ollama", address: "https://desk.tail1.ts.net" }));
    expect(done).toBe(true);
    expect(settings.ollama).toBe("https://desk.tail1.ts.net");
    expect(stored[STORAGE_KEY]).toEqual(["desk.tail1.ts.net"]);
    expect(
      isLocalAiHostApproved({ displayName: "Ollama", settingKey: "novelai.ollama.endpoint", endpoint: settings.ollama! })
    ).toBe(true);
    expect(confirms[0]?.message).toBe("Ollama（desk.tail1.ts.net） を登録しますか？");
    expect(confirms[0]?.detail).toContain("つながりました（モデル 1個）");
    // 接続の確認は一覧を訊くだけ
    expect(fetched.map((call) => call.url)).toEqual(["https://desk.tail1.ts.net/api/tags"]);
  });

  test("LM Studio は /v1 を付けて書き、確かめは /v1/models だけ", async () => {
    await registerRemoteLocalAi(deps({ kind: "lmstudio", address: "https://desk.tail1.ts.net:8443" }));
    expect(settings.lmstudio).toBe("https://desk.tail1.ts.net:8443/v1");
    expect(stored[STORAGE_KEY]).toEqual(["desk.tail1.ts.net:8443"]);
    expect(fetched.map((call) => call.url)).toEqual(["https://desk.tail1.ts.net:8443/v1/models"]);
    expect(fetched.every((call) => call.init.method === "GET" && call.init.body === undefined)).toBe(true);
  });

  test("もう登録があれば、確認で入れ替わると言い、前のホストの覚えを外す", async () => {
    await registerRemoteLocalAi(deps({ kind: "ollama", address: "https://old.tail1.ts.net" }));
    await registerRemoteLocalAi(deps({ kind: "ollama", address: "https://new.tail1.ts.net" }));
    expect(confirms[1]?.detail).toContain("登録してある Ollama（old.tail1.ts.net） と入れ替わります");
    expect(settings.ollama).toBe("https://new.tail1.ts.net");
    expect(stored[STORAGE_KEY]).toEqual(["new.tail1.ts.net"]);
  });

  test("Tailscale の住所でなければ断り、何も送らない・書かない", async () => {
    const done = await registerRemoteLocalAi(deps({ kind: "ollama", address: "http://192.168.1.20:11434" }));
    expect(done).toBe(false);
    expect(errors).toEqual(["Tailscale の住所（https://〜.ts.net）だけ登録できます"]);
    expect(fetched).toEqual([]);
    expect(settings.ollama).toBeUndefined();
  });

  test("つながらない・［登録］を押さないなら書かない", async () => {
    expect(
      await registerRemoteLocalAi(deps({ kind: "ollama", address: "https://desk.tail1.ts.net", reachable: false }))
    ).toBe(false);
    expect(errors[0]).toContain("つながりませんでした");
    expect(confirms).toEqual([]);
    expect(
      await registerRemoteLocalAi(deps({ kind: "ollama", address: "https://desk.tail1.ts.net", answer: false }))
    ).toBe(false);
    expect(settings.ollama).toBeUndefined();
    expect(stored[STORAGE_KEY]).toBeUndefined();
  });
});

describe("Strata の APIキー（2026-12-18）", () => {
  /** 鍵を作った Strata。入っている鍵が `accepted` と同じときだけ一覧を返す */
  function strataDeps(input: { accepted: string; stored?: string; typed?: string }) {
    let key = input.stored;
    const asked: LocalAiKind[] = [];
    const base = deps({ kind: "strata", address: "https://desk.tail1.ts.net" });
    const d: RemoteLocalAiDeps = {
      ...base,
      fetcher: async (url, init) => {
        fetched.push({ url, init });
        const auth = (init.headers as Record<string, string> | undefined)?.Authorization;
        return auth === `Bearer ${input.accepted}`
          ? new Response(JSON.stringify({ data: [{ id: "m" }] }), { status: 200 })
          : new Response("{}", { status: 401 });
      },
      authHeaders: async (kind) =>
        kind === "strata" ? { Authorization: `Bearer ${key ?? "none"}` } : undefined,
      askApiKey: async (kind) => {
        asked.push(kind);
        if (input.typed === undefined) return false;
        key = input.typed;
        return true;
      },
    };
    return { d, asked };
  }

  test("鍵が要る Strata は、断られたら鍵を訊き、入れたら確かめ直して登録する", async () => {
    const key = "strata-fake-key-0123456789";
    const { d, asked } = strataDeps({ accepted: key, typed: key });
    expect(await registerRemoteLocalAi(d)).toBe(true);
    expect(asked).toEqual(["strata"]);
    expect(fetched.map((call) => (call.init.headers as Record<string, string>).Authorization)).toEqual([
      "Bearer none",
      `Bearer ${key}`,
    ]);
    expect(settings.strata).toBe("https://desk.tail1.ts.net/v1");
  });

  test("鍵の窓を取りやめたら登録しない。知らせは鍵の文（Tailscale のせいにしない）", async () => {
    const { d } = strataDeps({ accepted: "strata-fake-key-0123456789" });
    expect(await registerRemoteLocalAi(d)).toBe(false);
    expect(settings.strata).toBeUndefined();
    expect(errors[0]).toContain("APIキー");
    expect(errors[0]).not.toContain("Tailscale");
  });

  test("入れてある鍵で通れば、訊かずにそのまま登録する", async () => {
    const key = "strata-fake-key-0123456789";
    const { d, asked } = strataDeps({ accepted: key, stored: key });
    expect(await registerRemoteLocalAi(d)).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe("登録の解除", () => {
  test("設定を消して既定（この PC）へ戻し、覚えたホストも外す", async () => {
    await registerRemoteLocalAi(deps({ kind: "ollama", address: "https://desk.tail1.ts.net" }));
    expect(await unregisterRemoteLocalAi(deps({}))).toBe(true);
    expect(settings.ollama).toBeUndefined();
    expect(stored[STORAGE_KEY]).toEqual([]);
  });

  test("もう一方の種類が同じホストを使っていれば、覚えは残す", async () => {
    await registerRemoteLocalAi(deps({ kind: "ollama", address: "https://desk.tail1.ts.net" }));
    await registerRemoteLocalAi(deps({ kind: "lmstudio", address: "https://desk.tail1.ts.net" }));
    await unregisterRemoteLocalAi(deps({ kind: "lmstudio" }));
    expect(settings.lmstudio).toBeUndefined();
    expect(settings.ollama).toBe("https://desk.tail1.ts.net");
    expect(stored[STORAGE_KEY]).toEqual(["desk.tail1.ts.net"]);
  });

  test("登録が無ければ「登録しているパソコンはありません」（手で書いた http の宛先は触らない）", async () => {
    settings.ollama = "http://192.168.1.20:11434";
    expect(await unregisterRemoteLocalAi(deps({}))).toBe(false);
    expect(infos).toEqual(["登録しているパソコンはありません"]);
    expect(settings.ollama).toBe("http://192.168.1.20:11434");
  });
});

describe("接続の確認", () => {
  test("登録した宛先へ一覧を訊くだけ", async () => {
    settings.lmstudio = "https://desk.tail1.ts.net/v1";
    await checkRegisteredRemoteLocalAi(deps({}));
    expect(fetched.map((call) => call.url)).toEqual(["https://desk.tail1.ts.net/v1/models"]);
    expect(infos).toEqual(["LM Studio（desk.tail1.ts.net）：つながりました（モデル 1個）"]);
  });

  test("登録が無ければ何も送らない", async () => {
    await checkRegisteredRemoteLocalAi(deps({}));
    expect(fetched).toEqual([]);
    expect(infos).toEqual(["登録しているパソコンはありません"]);
  });
});

describe("見積もりの宛先", () => {
  test("手元のAIがこの PC の外を指すときだけ添える", () => {
    expect(localAiDestinationNotice("ollama")).toBe("");
    settings.ollama = "https://desk.tail1.ts.net";
    expect(localAiDestinationNotice("ollama")).toBe("（宛先: desk.tail1.ts.net）");
    expect(localAiDestinationNotice("gemini")).toBe("");
  });

  test("Strata も、この PC の外を指すときだけ添える（2026-12-17）", () => {
    expect(localAiDestinationNotice("strata")).toBe("");
    settings.strata = "https://desk.tail1.ts.net/v1";
    expect(localAiDestinationNotice("strata")).toBe("（宛先: desk.tail1.ts.net）");
  });

  test("モデルの行の無い窓には1行で（出さないときは空・そのまま）", () => {
    expect(localAiDestinationLine("lmstudio")).toBe("");
    expect(withLocalAiDestinationLine("lmstudio", "本文")).toBe("本文");
    settings.lmstudio = "https://desk.tail1.ts.net/v1";
    expect(localAiDestinationLine("lmstudio")).toBe("宛先: desk.tail1.ts.net");
    expect(withLocalAiDestinationLine("lmstudio", "本文")).toBe("本文\n宛先: desk.tail1.ts.net");
  });
});
