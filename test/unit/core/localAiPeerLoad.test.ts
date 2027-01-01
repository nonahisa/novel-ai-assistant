import { describe, expect, test } from "vitest";
import {
  loadedPeers,
  lmStudioReading,
  ollamaReading,
  peerLoadSummary,
  peerLoadWarning,
  peersToWatch,
  readJsonWith,
  readLmStudioLoaded,
  readOllamaLoaded,
  readStrataLoaded,
  settleStrataReading,
  strataEngineRunning,
  type PeerLoad,
} from "../../../src/core/localAiPeerLoad";
import { parseOllamaPs } from "../../../src/core/gpuLoad";

/**
 * もう一方の手元AIがモデルを載せているかの読み分け（設計書6.76.2 の続き。
 * 作者の指示 2026-12-18「ollamaとstrataが同時に使われないよう札の管理を拡大させてください」）。
 *
 * 作者の PC は VRAM 8GB で、Strata が qwen4-35b-a3b-compact（約6.6GB）を載せている間に
 * Ollama の gemma4:26b を頼むと「CUDA error: out of memory」で読み込めなかった。
 */

/** アプリ版の Strata の `/v1/models`（作者の PC の形。2026-12-18） */
const STRATA_LOADED = {
  object: "list",
  data: [
    {
      id: "qwen4-35b-a3b-compact",
      object: "model",
      owned_by: "strata",
      status: { value: "loaded" },
    },
  ],
};

describe("Strata の /v1/models を読む", () => {
  test("Strata の形で loaded なら、載せているモデルの名前を返す", () => {
    expect(readStrataLoaded(STRATA_LOADED)).toEqual({
      kind: "loaded",
      models: ["qwen4-35b-a3b-compact"],
    });
  });

  test("複数載っていれば全部返す", () => {
    const json = {
      data: [
        { id: "a", owned_by: "strata", status: { value: "loaded" } },
        { id: "b", owned_by: "strata", status: { value: "loaded" } },
      ],
    };
    expect(readStrataLoaded(json)).toEqual({ kind: "loaded", models: ["a", "b"] });
  });

  test("loaded 以外（下ろした・読み込み中など）は数えない", () => {
    const json = {
      data: [
        { id: "a", owned_by: "strata", status: { value: "unloaded" } },
        { id: "b", owned_by: "strata", status: { value: "loading" } },
      ],
    };
    expect(readStrataLoaded(json)).toEqual({ kind: "idle" });
  });

  test("status の無い Strata の行は数えない", () => {
    const json = { data: [{ id: "a", owned_by: "strata" }] };
    expect(readStrataLoaded(json)).toEqual({ kind: "idle" });
  });

  test("Strata でない 8080（llama.cpp の server など）は、loaded の印があっても数えない", () => {
    const json = {
      data: [
        { id: "gemma", owned_by: "llamacpp", status: { value: "loaded" } },
        { id: "x", object: "model" },
      ],
    };
    const reading = readStrataLoaded(json);
    expect(reading.kind).toBe("unreadable");
  });

  test("Strata の行とほかの行が混じれば、Strata の行だけを数える", () => {
    const json = {
      data: [
        { id: "other", owned_by: "llamacpp", status: { value: "loaded" } },
        { id: "mine", owned_by: "Strata", status: { value: "loaded" } },
      ],
    };
    expect(readStrataLoaded(json)).toEqual({ kind: "loaded", models: ["mine"] });
  });

  test("空の一覧は載せていない", () => {
    expect(readStrataLoaded({ data: [] })).toEqual({ kind: "idle" });
  });

  test("形の違う JSON は読めない扱い（載せていないとみなす側）", () => {
    expect(readStrataLoaded(null).kind).toBe("unreadable");
    expect(readStrataLoaded("text").kind).toBe("unreadable");
    expect(readStrataLoaded({ models: [] }).kind).toBe("unreadable");
  });
});

/**
 * tasklist の出力は `latin1` で受ける（日本語の Windows では CP932 で返るため）。
 * 見るのは CSV の行だけなので、「情報: …」の字が化けても読み分けは変わらない。
 */
describe("Strata のエンジン（strata.exe）のプロセスの一覧を読む", () => {
  const ENGINE = '"strata.exe","4242","Console","1","14,321,004 K"\r\n';

  test("strata.exe の行があれば動いている（大文字小文字は見ない）", () => {
    expect(strataEngineRunning(ENGINE)).toBe(true);
    expect(strataEngineRunning('"Strata.EXE","7","Services","0","1 K"\r\n')).toBe(true);
  });

  test("「情報: 指定された条件…」だけなら動いていない（CP932 を latin1 で読んだ形・英語の Windows の形）", () => {
    // 実測（2026-12-19）：CP932 の「情報: 指定された条件に一致するタスクは…」の頭
    const bytes = [0x8f, 0xee, 0x95, 0xf1, 0x3a, 0x20, 0x8e, 0x77, 0x92, 0xe8, 0x0d, 0x0a];
    expect(strataEngineRunning(String.fromCharCode(...bytes))).toBe(false);
    expect(
      strataEngineRunning("INFO: No tasks are running which match the specified criteria.\r\n")
    ).toBe(false);
  });

  test("空の答えは分からない（動いていないとは決めない）", () => {
    expect(strataEngineRunning("")).toBeUndefined();
    expect(strataEngineRunning("\r\n")).toBeUndefined();
  });

  test("別名のプロセス（strata-desktop.exe・strata-vision.exe など）は数えない", () => {
    const others =
      '"strata-desktop.exe","33872","Console","1","29,192 K"\r\n' +
      '"strata-vision.exe","33873","Console","1","900 K"\r\n' +
      '"mystrata.exe","33874","Console","1","900 K"\r\n';
    expect(strataEngineRunning(others)).toBe(false);
    expect(strataEngineRunning(others + ENGINE)).toBe(true);
  });
});

describe("一覧の答えとエンジンの有無を合わせる", () => {
  const loaded = { kind: "loaded", models: ["qwen4-35b-a3b-compact"] } as const;

  test("loaded でもエンジンが居なければ、載せていない（自動で下ろしたあと）", () => {
    const reading = settleStrataReading(loaded, false);
    expect(reading.kind).toBe("idle");
    expect(peerLoadSummary([{ peer: "strata", reading }])).toBe(
      "Strata は載せていません（一覧は載せていると答えましたが、エンジンの strata.exe が動いていないので、自動で下ろしたあととみなします）"
    );
    expect(loadedPeers([{ peer: "strata", reading }])).toEqual([]);
  });

  test("エンジンが居る・分からないときは、一覧の答えのまま", () => {
    expect(settleStrataReading(loaded, true)).toEqual(loaded);
    expect(settleStrataReading(loaded, undefined)).toEqual(loaded);
  });

  test("loaded でない答えは変えない", () => {
    expect(settleStrataReading({ kind: "idle" }, false)).toEqual({ kind: "idle" });
    const unreadable = { kind: "unreadable", reason: "HTTP 401" } as const;
    expect(settleStrataReading(unreadable, false)).toEqual(unreadable);
  });
});

describe("Ollama の /api/ps を読む", () => {
  test("空なら載せていない", () => {
    expect(readOllamaLoaded({ models: [] })).toEqual({ kind: "idle" });
  });

  test("載っているモデルの名前を返す", () => {
    const json = {
      models: [
        { name: "gemma4:26b", size: 1227557434, size_vram: 902960248 },
        { model: "gemma4:e4b", size_vram: 3_000_000_000 },
      ],
    };
    expect(readOllamaLoaded(json)).toEqual({
      kind: "loaded",
      models: ["gemma4:26b", "gemma4:e4b"],
    });
  });

  test("形が違えば読めない扱い", () => {
    expect(readOllamaLoaded({}).kind).toBe("unreadable");
    expect(readOllamaLoaded(null).kind).toBe("unreadable");
  });

  test("ollamaReading は readOllamaPsWith の答え（読めなければ undefined）を受ける", () => {
    expect(ollamaReading(undefined).kind).toBe("unreadable");
    expect(ollamaReading(parseOllamaPs({ models: [{ name: "q" }] }))).toEqual({
      kind: "loaded",
      models: ["q"],
    });
  });
});

describe("LM Studio の /api/v0/models を読む", () => {
  test("state が loaded のものだけを数える", () => {
    const json = {
      data: [
        { id: "gemma-4-12b-qat", type: "llm", state: "loaded" },
        { id: "qwen3-8b", type: "llm", state: "not-loaded" },
      ],
    };
    expect(readLmStudioLoaded(json)).toEqual({ kind: "loaded", models: ["gemma-4-12b-qat"] });
  });

  test("埋め込みのモデルは小さいので数えない", () => {
    const json = {
      data: [{ id: "text-embedding-nomic-embed-text-v1.5", type: "embeddings", state: "loaded" }],
    };
    expect(readLmStudioLoaded(json)).toEqual({ kind: "idle" });
  });

  test("形が違えば読めない扱い", () => {
    expect(readLmStudioLoaded({ object: "list" }).kind).toBe("unreadable");
    expect(lmStudioReading(undefined).kind).toBe("unreadable");
  });
});

describe("どの相手を見るか", () => {
  const endpoints = {
    ollama: "http://localhost:11434",
    lmstudio: "http://localhost:1234/v1",
    strata: "http://127.0.0.1:47831/v1",
  };

  test("Ollama・LM Studio へ送る前は Strata を見る", () => {
    expect(peersToWatch("ollama", endpoints)).toEqual(["strata"]);
    expect(peersToWatch("lmstudio", endpoints)).toEqual(["strata"]);
  });

  test("Strata へ送る前は Ollama と LM Studio を見る", () => {
    expect(peersToWatch("strata", endpoints)).toEqual(["ollama", "lmstudio"]);
  });

  test("手元のAIでなければ見ない", () => {
    expect(peersToWatch("gemini", endpoints)).toEqual([]);
  });

  test("宛先と同じサーバーを指す相手は見ない（localhost と 127.0.0.1 は同じ）", () => {
    const same = { ...endpoints, lmstudio: "http://localhost:47831/v1" };
    expect(peersToWatch("strata", same)).toEqual(["ollama"]);
    expect(peersToWatch("lmstudio", same)).toEqual([]);
  });
});

describe("ログの1行と窓の文", () => {
  const strataLoaded: PeerLoad = {
    peer: "strata",
    reading: { kind: "loaded", models: ["qwen4-35b-a3b-compact"] },
  };

  test("ログの1行は相手ごとの結果を並べる", () => {
    expect(peerLoadSummary([strataLoaded])).toBe(
      "Strata が qwen4-35b-a3b-compact を載せています"
    );
    expect(
      peerLoadSummary([
        { peer: "ollama", reading: { kind: "idle" } },
        { peer: "lmstudio", reading: { kind: "unreadable", reason: "答えませんでした" } },
      ])
    ).toBe(
      "Ollama は載せていません／LM Studio は読めませんでした（答えませんでした）。載せていないとみなします"
    );
  });

  test("載せている相手だけを取り出す", () => {
    expect(
      loadedPeers([strataLoaded, { peer: "ollama", reading: { kind: "idle" } }])
    ).toEqual([{ peer: "strata", models: ["qwen4-35b-a3b-compact"] }]);
  });

  test("Ollama へ送る前に Strata が載せている窓の文", () => {
    expect(
      peerLoadWarning("ollama", [{ peer: "strata", models: ["qwen4-35b-a3b-compact"] }])
    ).toEqual({
      message: "手元のAIへ送信する前に確認してください。",
      detail:
        "Strata がモデル（qwen4-35b-a3b-compact）を読み込んでいます。" +
        "このまま Ollama へ送信すると、GPU のメモリが足りずにモデルを読み込めないことがあります。" +
        "Strata のアプリの［モデル］で［読み込み解除］を押すとメモリが空きます。",
    });
  });

  test("Strata へ送る前に Ollama が載せている窓の文", () => {
    expect(
      peerLoadWarning("strata", [{ peer: "ollama", models: ["gemma4:26b", "gemma4:e4b"] }]).detail
    ).toBe(
      "Ollama がモデル（gemma4:26b・gemma4:e4b）を読み込んでいます。" +
        "このまま Strata へ送信すると、GPU のメモリが足りずにモデルを読み込めないことがあります。" +
        "Ollama は使わずにいると、数分で自動的にモデルを解放します。"
    );
  });

  test("相手が2つなら、相手ごとの文と空け方を並べ、注意は1回だけ", () => {
    const detail = peerLoadWarning("strata", [
      { peer: "ollama", models: ["gemma4:26b"] },
      { peer: "lmstudio", models: ["gemma-4-12b-qat"] },
    ]).detail;
    expect(detail.split("このまま Strata へ送信すると").length - 1).toBe(1);
    expect(detail).toContain("Ollama がモデル（gemma4:26b）を読み込んでいます。");
    expect(detail).toContain("LM Studio がモデル（gemma-4-12b-qat）を読み込んでいます。");
    expect(detail).toContain("LM Studio のアプリ");
  });
});

describe("JSON を短い待ちで読む", () => {
  test("読めたら中身を返す", async () => {
    const result = await readJsonWith(async () => ({ ok: true, status: 200, json: async () => ({ a: 1 }) }));
    expect(result).toEqual({ ok: true, json: { a: 1 } });
  });

  test("断られたら状態番号を理由にする（Strata の鍵の 401 など）", async () => {
    const result = await readJsonWith(async () => ({ ok: false, status: 401, json: async () => ({}) }));
    expect(result).toEqual({ ok: false, reason: "HTTP 401" });
  });

  test("つながらない・JSON でないときも投げずに理由を返す", async () => {
    const refused = await readJsonWith(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(refused.ok).toBe(false);
    const broken = await readJsonWith(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
    }));
    expect(broken.ok).toBe(false);
  });

  test("待ちを越えたら中止の合図を出して諦める", async () => {
    const result = await readJsonWith(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
      20
    );
    expect(result.ok).toBe(false);
  });
});
