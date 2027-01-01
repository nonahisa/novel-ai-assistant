import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as vscode from "vscode";
import { startLocalAiGate } from "../../../src/features/localAiGate";
import { localAiGate } from "../../../src/core/localAiGate";
import { AiQueueAbortError, resetAiSequence } from "../../../src/core/aiSequence";
import { setLocalFetchForTests } from "../../../src/ai/fetchTimeouts";
import * as logger from "../../../src/core/logger";
import { removeTempFolder } from "../support/tempFolder";

/*
  **本物の nvidia-smi を呼ばない。** 相手が載せていないときは GPU の負荷の道へ進むので、
  「入っていない」と答えさせる（作者の機械の GPU の様子で試験の結果を変えない）
*/
const nvidiaSmi = vi.hoisted(() => ({ calls: 0 }));
/*
  **プロセスの一覧（tasklist）も本物を呼ばない。** 作者の PC で Strata が動いているかで
  試験の結果を変えない。既定は「エンジンが動いている」
*/
const ENGINE_RUNNING = '"strata.exe","4242","Console","1","14,321,004 K"\r\n';
const strataEngine = vi.hoisted(() => ({
  windows: true,
  calls: 0,
  result: { kind: "ok", stdout: "" } as
    | { kind: "ok"; stdout: string }
    | { kind: "failed"; reason: string },
}));
vi.mock("../../../src/core/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/core/runtime")>()),
  isWindowsHost: () => strataEngine.windows,
}));
vi.mock("../../../src/core/localAiLeaseNode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/core/localAiLeaseNode")>()),
  runNvidiaSmi: async () => {
    nvidiaSmi.calls += 1;
    return { kind: "missing" as const };
  },
  listStrataEngine: async () => {
    strataEngine.calls += 1;
    return strataEngine.result;
  },
}));

/** 門の最初の通過（Node の部品の読み込みと札の作成）を含む待ち。重い機械の全件でも足りるように */
const WAIT_MS = 10_000;

/**
 * 送る前に、もう一方の手元AI（Ollama と Strata）がモデルを載せていないかを見る
 * （設計書6.76.2 の11番。作者の指示 2026-12-18「ollamaとstrataが同時に使われないよう
 * 札の管理を拡大させてください」）。
 *
 * **作者の機械の本物を読まない。** 手元の口（`localFetch`）は差し替え、相手の窓で
 * 終わる道だけを通す（相手の窓を出した回は GPU の負荷を見ないので、nvidia-smi も
 * 本物の Ollama も呼ばない）。設定は試験の既定（Ollama は localhost:11434、
 * Strata は 127.0.0.1:8080/v1、LM Studio は localhost:1234/v1）。
 */

let storage: string;
let dispose: (() => void) | undefined;
let fetched: string[];

/** アプリ版の Strata が載せているときの `/v1/models`（2026-12-18、作者の PC の形） */
const STRATA_LOADED = {
  data: [
    {
      id: "qwen4-35b-a3b-compact",
      owned_by: "strata",
      status: { value: "loaded" },
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** 宛先の道ごとに答えを決める。決めていない道は 404 */
function serve(routes: Record<string, unknown>): void {
  setLocalFetchForTests(async (url) => {
    fetched.push(url);
    for (const [suffix, body] of Object.entries(routes)) {
      if (url.endsWith(suffix)) return jsonResponse(body);
    }
    return jsonResponse({ error: "not found" }, 404);
  });
}

function stubProgress(): void {
  vi.spyOn(vscode.window, "withProgress").mockImplementation(((
    _options: unknown,
    task: (
      progress: { report(value: { message?: string }): void },
      token: { isCancellationRequested: boolean; onCancellationRequested(fn: () => void): void }
    ) => Thenable<unknown>
  ) =>
    task(
      { report: () => undefined },
      { isCancellationRequested: false, onCancellationRequested: () => undefined }
    )) as never);
}

beforeEach(() => {
  resetAiSequence();
  fetched = [];
  strataEngine.windows = true;
  strataEngine.calls = 0;
  strataEngine.result = { kind: "ok", stdout: ENGINE_RUNNING };
  storage = fs.mkdtempSync(path.join(os.tmpdir(), "novelai-gate-peer-"));
  const handle = startLocalAiGate({ globalStorageUri: vscode.Uri.file(storage) } as never);
  dispose = handle ? () => handle.dispose() : undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  setLocalFetchForTests(undefined);
  dispose?.();
  resetAiSequence();
  // 札の台帳やログが、試験の終わりと同じ頃に書かれることがある。消している間に増えたら、待ってやり直す
  // （単体の全件を並べて流したとき、ENOTEMPTY で2回落ちた。2026-12-24）
  removeTempFolder(storage);
});

describe("もう一方の手元AIが載せているときの窓", () => {
  test("Ollama へ送る前に Strata が載せていれば窓を出し、［やめる］で止める", async () => {
    serve({ "/v1/models": STRATA_LOADED });
    const shown: Array<{ message: string; detail: string | undefined; items: string[] }> = [];
    vi.spyOn(vscode.window, "showWarningMessage").mockImplementation((async (
      message: string,
      options: { detail?: string },
      ...items: string[]
    ) => {
      shown.push({ message, detail: options.detail, items });
      return "やめる";
    }) as never);

    await expect(
      localAiGate()!.enter({ providerId: "ollama", model: "gemma4:26b" })
    ).rejects.toBeInstanceOf(AiQueueAbortError);

    expect(shown).toHaveLength(1);
    expect(shown[0].message).toBe("手元のAIへ送信する前に確認してください。");
    expect(shown[0].detail).toBe(
      "Strata がモデル（qwen4-35b-a3b-compact）を読み込んでいます。" +
        "このまま Ollama へ送信すると、GPU のメモリが足りずにモデルを読み込めないことがあります。" +
        "Strata のアプリの［モデル］で［読み込み解除］を押すとメモリが空きます。"
    );
    expect(shown[0].items).toEqual(["待つ", "このまま送る", "やめる"]);
  });

  test("［このまま送る］なら送り、この回は GPU の負荷を見ない（窓を重ねない）", async () => {
    serve({ "/v1/models": STRATA_LOADED });
    const warn = vi
      .spyOn(vscode.window, "showWarningMessage")
      .mockImplementation((async () => "このまま送る") as never);

    const leave = await localAiGate()!.enter({ providerId: "ollama", model: "gemma4:26b" });
    leave();

    expect(warn).toHaveBeenCalledTimes(1);
    // GPU の負荷を見る道は Ollama の /api/ps を読む。この回は読んでいない
    expect(fetched.some((url) => url.endsWith("/api/ps"))).toBe(false);
    expect(fetched).toEqual(["http://127.0.0.1:8080/v1/models"]);
  });

  test("Strata へ送る前に Ollama が載せていれば、逆向きの文で窓を出す", async () => {
    serve({
      "/api/ps": { models: [{ name: "gemma4:26b", size: 1227557434, size_vram: 902960248 }] },
    });
    const details: Array<string | undefined> = [];
    vi.spyOn(vscode.window, "showWarningMessage").mockImplementation((async (
      _message: string,
      options: { detail?: string }
    ) => {
      details.push(options.detail);
      return "やめる";
    }) as never);

    await expect(
      localAiGate()!.enter({ providerId: "strata", model: "qwen4-35b-a3b-compact" })
    ).rejects.toBeInstanceOf(AiQueueAbortError);

    expect(details).toEqual([
      "Ollama がモデル（gemma4:26b）を読み込んでいます。" +
        "このまま Strata へ送信すると、GPU のメモリが足りずにモデルを読み込めないことがあります。" +
        "Ollama は使わずにいると、数分で自動的にモデルを解放します。",
    ]);
    // LM Studio の自前の口も聞くが、404（動いていない）は載せていないとみなす
    expect(fetched).toContain("http://localhost:1234/api/v0/models");
  });

  test("［待つ］は相手が下ろすまで待ち、下ろしたら送る", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      let unloaded = false;
      setLocalFetchForTests(async (url) => {
        fetched.push(url);
        if (url.endsWith("/v1/models")) {
          return jsonResponse(
            unloaded
              ? { data: [{ id: "qwen4-35b-a3b-compact", owned_by: "strata", status: { value: "unloaded" } }] }
              : STRATA_LOADED
          );
        }
        return jsonResponse({}, 404);
      });
      stubProgress();
      vi.spyOn(vscode.window, "showWarningMessage").mockImplementation(
        (async () => "待つ") as never
      );

      const entering = localAiGate()!.enter({ providerId: "ollama", model: "gemma4:26b" });
      // 窓が出て［待つ］が選ばれ、1回目の見直しの前で待っている
      await vi.waitFor(
        () => expect(fetched.filter((url) => url.endsWith("/v1/models")).length).toBe(1),
        { timeout: WAIT_MS }
      );
      await vi.advanceTimersByTimeAsync(15_000);
      // 2回目の見直しでもまだ載っている
      await vi.waitFor(
        () => expect(fetched.filter((url) => url.endsWith("/v1/models")).length).toBe(2),
        { timeout: WAIT_MS }
      );
      unloaded = true;
      await vi.advanceTimersByTimeAsync(15_000);
      const leave = await entering;
      leave();
      expect(fetched.filter((url) => url.endsWith("/v1/models")).length).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test("［待つ］のあいだも中止できる", async () => {
    serve({ "/v1/models": STRATA_LOADED });
    stubProgress();
    vi.spyOn(vscode.window, "showWarningMessage").mockImplementation(
      (async () => "待つ") as never
    );
    const controller = new AbortController();
    const entering = localAiGate()!.enter({
      providerId: "ollama",
      model: "gemma4:26b",
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(fetched.length).toBeGreaterThan(0), { timeout: WAIT_MS });
    controller.abort();
    await expect(entering).rejects.toBeInstanceOf(AiQueueAbortError);
  });
});

describe("相手が載せていない・読めないときは窓を出さずに送る", () => {
  /** 窓を一度も出さずに通り、GPU の負荷の道（Ollama の /api/ps を読む）へ進んだか */
  async function expectNoPeerWindow(): Promise<void> {
    const warn = vi
      .spyOn(vscode.window, "showWarningMessage")
      .mockImplementation((async () => "やめる") as never);
    const before = nvidiaSmi.calls;
    const leave = await localAiGate()!.enter({ providerId: "ollama", model: "gemma4:26b" });
    leave();
    expect(warn).not.toHaveBeenCalled();
    expect(fetched.some((url) => url.endsWith("/api/ps"))).toBe(true);
    // 差し替えた nvidia-smi が呼ばれた＝本物は呼んでいない
    expect(nvidiaSmi.calls).toBeGreaterThan(before);
  }

  test("Strata が答えない（404）", async () => {
    serve({ "/api/ps": { models: [] } });
    await expectNoPeerWindow();
  });

  test("Strata でないサーバーが 8080 で答えた（loaded の印があっても数えない）", async () => {
    serve({
      "/v1/models": { data: [{ id: "gemma", owned_by: "llamacpp", status: { value: "loaded" } }] },
      "/api/ps": { models: [] },
    });
    await expectNoPeerWindow();
  });

  test("Strata が下ろしている", async () => {
    serve({
      "/v1/models": {
        data: [{ id: "qwen4-35b-a3b-compact", owned_by: "strata", status: { value: "unloaded" } }],
      },
      "/api/ps": { models: [] },
    });
    await expectNoPeerWindow();
  });

  test("Strata の口へ投げると例外になる（つながらない）", async () => {
    setLocalFetchForTests(async (url) => {
      fetched.push(url);
      if (url.endsWith("/v1/models")) throw new TypeError("fetch failed");
      return jsonResponse({ models: [] });
    });
    await expectNoPeerWindow();
  });
});

/**
 * Strata は `idle_unload_s` でモデルを自動で下ろすが、下ろしたあとも `/v1/models` は loaded と
 * 答え続ける（2026-12-19、作者の PC のアプリ版 0.2.33）。残る違いは、エンジンのプロセス
 * strata.exe が居ないことだけ。前は窓が送るたびに出て、［待つ］も終わらなかった。
 */
describe("Strata が自動で下ろしたあと（一覧は loaded、エンジンは居ない）", () => {
  const NO_ENGINE = "INFO: No tasks are running which match the specified criteria.\r\n";

  test("窓を出さずに送り、ログの1行に見分けた理由が載る", async () => {
    strataEngine.result = { kind: "ok", stdout: NO_ENGINE };
    serve({ "/v1/models": STRATA_LOADED, "/api/ps": { models: [] } });
    const lines = vi.spyOn(logger, "logLine");
    const warn = vi
      .spyOn(vscode.window, "showWarningMessage")
      .mockImplementation((async () => "このまま送る") as never);

    const leave = await localAiGate()!.enter({ providerId: "ollama", model: "gemma4:26b" });
    leave();

    expect(warn).not.toHaveBeenCalled();
    expect(strataEngine.calls).toBe(1);
    expect(lines.mock.calls.map(([line]) => line)).toContain(
      "手元のAIへ送る前の相手：Strata は載せていません" +
        "（一覧は載せていると答えましたが、エンジンの strata.exe が動いていないので、自動で下ろしたあととみなします）"
    );
  });

  test("［待つ］は、一覧が loaded のままでもエンジンが居なくなれば抜ける", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const controller = new AbortController();
    const models = (): number => fetched.filter((url) => url.endsWith("/v1/models")).length;
    let sent = false;
    let entering: Promise<void> | undefined;
    try {
      serve({ "/v1/models": STRATA_LOADED });
      stubProgress();
      vi.spyOn(vscode.window, "showWarningMessage").mockImplementation(
        (async () => "待つ") as never
      );
      entering = localAiGate()!
        .enter({ providerId: "ollama", model: "gemma4:26b", signal: controller.signal })
        .then(
          (leave) => {
            sent = true;
            leave();
          },
          () => undefined
        );
      await vi.waitFor(() => expect(models()).toBe(1), { timeout: WAIT_MS });
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.waitFor(() => expect(models()).toBe(2), { timeout: WAIT_MS });
      expect(sent).toBe(false);

      strataEngine.result = { kind: "ok", stdout: NO_ENGINE };
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.waitFor(() => expect(models()).toBe(3), { timeout: WAIT_MS });
      await vi.waitFor(() => expect(sent).toBe(true), { timeout: 2_000 });
    } finally {
      // 落ちたときも待ちを残さない（次の件の関所を塞ぐ）
      controller.abort();
      vi.useRealTimers();
      await entering;
    }
  });

  /** 窓が出ること（［やめる］で止まること）を `times` 回ぶん確かめる */
  async function expectPeerWindow(times: number): Promise<void> {
    const warn = vi
      .spyOn(vscode.window, "showWarningMessage")
      .mockImplementation((async () => "やめる") as never);
    for (let count = 0; count < times; count += 1) {
      await expect(
        localAiGate()!.enter({ providerId: "ollama", model: "gemma4:26b" })
      ).rejects.toBeInstanceOf(AiQueueAbortError);
    }
    expect(warn).toHaveBeenCalledTimes(times);
  }

  test("プロセスの一覧が読めなければ、今までどおり一覧の答えで窓を出す。ログの同じ文は1度だけ", async () => {
    strataEngine.result = { kind: "failed", reason: "2秒で終わりませんでした" };
    serve({ "/v1/models": STRATA_LOADED });
    const lines = vi.spyOn(logger, "logLine");
    await expectPeerWindow(2);
    expect(strataEngine.calls).toBe(2);
    expect(
      lines.mock.calls.filter(([line]) => line.includes("2秒で終わりませんでした"))
    ).toHaveLength(1);
  });

  test("プロセスの一覧が空なら、居ないとは決めずに窓を出す", async () => {
    strataEngine.result = { kind: "ok", stdout: "" };
    serve({ "/v1/models": STRATA_LOADED });
    await expectPeerWindow(1);
  });

  test("Windows 以外では、プロセスを見ずに一覧の答えで窓を出す", async () => {
    strataEngine.windows = false;
    strataEngine.result = { kind: "ok", stdout: NO_ENGINE };
    serve({ "/v1/models": STRATA_LOADED });
    await expectPeerWindow(1);
    expect(strataEngine.calls).toBe(0);
  });

  test("一覧が loaded と答えなければ、プロセスは見ない", async () => {
    serve({
      "/v1/models": {
        data: [{ id: "qwen4-35b-a3b-compact", owned_by: "strata", status: { value: "unloaded" } }],
      },
      "/api/ps": { models: [] },
    });
    const leave = await localAiGate()!.enter({ providerId: "ollama", model: "gemma4:26b" });
    leave();
    expect(strataEngine.calls).toBe(0);
  });
});
