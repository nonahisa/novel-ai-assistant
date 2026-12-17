import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runSetupWizard } from "../../../src/ai/registry";
import { StrataProvider, bindStrataKeyStore } from "../../../src/ai/strataProvider";
import type { AIProvider, ModelInfo } from "../../../src/ai/types";
import type { AIRegistry } from "../../../src/ai/registry";
import { commands, window } from "../support/vscodeStub";

const model: ModelInfo = {
  id: "model-1",
  displayName: "Model 1",
  contextWindow: 8192,
  parameterSize: "8B",
  capabilities: ["JSON"],
  tier: "standard",
};

describe("AI設定ウィザード", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  test("接続成功後に選択したプロバイダとモデルを保存する", async () => {
    const provider: AIProvider = {
      id: "ollama",
      displayName: "Ollama",
      // 手元で動く Ollama は呼んでも課金されない。ここで測るのは設定の
      // 手順そのものなので、実行前の費用の確認へは入らない値にしておく
      isPaid: false,
      isConfigured: vi.fn(async () => true),
      testConnection: vi.fn(async () => ({
        ok: true,
        message: "connected",
        modelCount: 1,
      })),
      listModels: vi.fn(async () => [model]),
      generate: vi.fn(),
    };
    const select = vi.fn(async () => undefined);
    const registry = {
      listProviders: () => [provider],
      getProvider: () => provider,
      select,
    } as unknown as AIRegistry;
    const quickPick = vi
      .fn()
      .mockResolvedValueOnce({ providerId: "ollama" })
      .mockResolvedValueOnce({ model });
    Object.assign(window, {
      showQuickPick: quickPick,
      withProgress: vi.fn(async (_options, task) => task()),
      showInformationMessage: vi.fn(async () => undefined),
      showWarningMessage: vi.fn(async () => undefined),
      showErrorMessage: vi.fn(async () => undefined),
    });

    await expect(runSetupWizard(registry)).resolves.toBe(true);
    expect(provider.testConnection).toHaveBeenCalledOnce();
    expect(provider.listModels).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledWith("ollama", "model-1");
  });

  /**
   * **Ollamaだけは扱いが違う**（2026-08-19、作者の指示）。
   *
   * 「設定を開く」と言われても、**まだ何も入れていない人は何もできない。**
   * 何が要るのかを一覧で見せる道（`novelai.setupOllama`）へ案内する。
   * クラウドのAIは鍵の入力で先に躓くので、この分岐へは来ない。
   */
  test("Ollamaにつながらなければ、セットアップの案内へ繋ぐ", async () => {
    const provider: AIProvider = {
      id: "ollama",
      displayName: "Ollama",
      isPaid: false,
      isConfigured: vi.fn(async () => true),
      testConnection: vi.fn(async () => ({
        ok: false,
        message: "Ollamaに接続できません。",
      })),
      listModels: vi.fn(async () => []),
      generate: vi.fn(),
    };
    const registry = {
      listProviders: () => [provider],
      getProvider: () => provider,
      select: vi.fn(async () => undefined),
    } as unknown as AIRegistry;
    const executeCommand = vi.fn(async () => undefined);
    Object.assign(commands, { executeCommand });
    Object.assign(window, {
      showQuickPick: vi.fn(async () => ({ providerId: "ollama" })),
      withProgress: vi.fn(async (_options, task) => task()),
      showErrorMessage: vi.fn(async () => "設定を開く"),
      showWarningMessage: vi.fn(async () => "セットアップを始める"),
      showInformationMessage: vi.fn(async () => undefined),
    });

    await expect(runSetupWizard(registry)).resolves.toBe(false);
    expect(executeCommand).toHaveBeenCalledWith("novelai.setupOllama");
    expect(provider.listModels).not.toHaveBeenCalled();
  });

  test("利用可能なモデルが0件なら保存せず明確に通知する", async () => {
    const provider: AIProvider = {
      id: "ollama",
      displayName: "Ollama",
      isPaid: false,
      isConfigured: vi.fn(async () => true),
      testConnection: vi.fn(async () => ({
        ok: true,
        message: "接続しました。",
        modelCount: 1,
      })),
      listModels: vi.fn(async () => []),
      generate: vi.fn(),
    };
    const select = vi.fn(async () => undefined);
    const registry = {
      listProviders: () => [provider],
      getProvider: () => provider,
      select,
    } as unknown as AIRegistry;
    const showWarningMessage = vi.fn(async () => undefined);
    Object.assign(window, {
      showQuickPick: vi.fn(async () => ({ providerId: "ollama" })),
      withProgress: vi.fn(async (_options, task) => task()),
      showErrorMessage: vi.fn(async () => undefined),
      showWarningMessage,
      showInformationMessage: vi.fn(async () => undefined),
    });

    await expect(runSetupWizard(registry)).resolves.toBe(false);
    expect(showWarningMessage).toHaveBeenCalledWith(
      "利用可能なモデルが見つかりませんでした。"
    );
    expect(select).not.toHaveBeenCalled();
  });
});

/**
 * Strata の APIキー（任意。作者の頼み 2026-12-18「StrataのAPIキーの欄を足してください」）。
 * AIの設定の流れを、本物の StrataProvider と作り物の口・窓で通す。
 */
describe("AI設定ウィザード：Strata の APIキー", () => {
  const FAKE_KEY = "strata-fake-key-0123456789";

  function bindFakeStore(initial?: string): Map<string, string> {
    const map = new Map<string, string>();
    if (initial !== undefined) map.set("novelai.strata.apiKey", initial);
    bindStrataKeyStore({
      get: async (key) => map.get(key),
      store: async (key, value) => {
        map.set(key, value);
      },
      delete: async (key) => {
        map.delete(key);
      },
    });
    return map;
  }

  /** 鍵を作った Strata の作り物。`FAKE_KEY` の見出しのときだけ答える */
  function stubStrataWithKey(): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        if (auth !== `Bearer ${FAKE_KEY}`) {
          return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
        }
        if (url.endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "qwen-test" }] }), { status: 200 });
        }
        if (url.endsWith("/chat/completions")) {
          return new Response(
            JSON.stringify({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }] }),
            { status: 200 }
          );
        }
        return new Response("{}", { status: 404 });
      })
    );
  }

  function registryOf(provider: AIProvider, select = vi.fn(async () => undefined)): AIRegistry {
    return {
      listProviders: () => [provider],
      getProvider: () => provider,
      select,
    } as unknown as AIRegistry;
  }

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    bindStrataKeyStore(undefined);
  });

  test("鍵が無ければ選んでも訊かず、401 で断られたら伏せ字の窓で訊き、入れたら試し直して保存する", async () => {
    const stored = bindFakeStore();
    stubStrataWithKey();
    const provider = new StrataProvider(async () => []);
    const select = vi.fn(async () => undefined);
    const showInputBox = vi.fn(
      async (_options: { password?: boolean; prompt?: string }): Promise<string | undefined> => FAKE_KEY
    );
    const quickPick = vi
      .fn()
      .mockResolvedValueOnce({ providerId: "strata" })
      .mockImplementationOnce(async (items: Array<{ model?: ModelInfo }>) => items.find((item) => item.model));
    Object.assign(window, {
      showQuickPick: quickPick,
      showInputBox,
      withProgress: vi.fn(async (_options, task) => task()),
      showInformationMessage: vi.fn(async () => undefined),
      showWarningMessage: vi.fn(async () => undefined),
      showErrorMessage: vi.fn(async () => undefined),
    });

    await expect(runSetupWizard(registryOf(provider, select))).resolves.toBe(true);
    // 「登録済みのキー」の窓は出ていない（選ぶ窓はAIとモデルの2回だけ）
    expect(quickPick).toHaveBeenCalledTimes(2);
    expect(showInputBox).toHaveBeenCalledOnce();
    const options = showInputBox.mock.calls[0]?.[0];
    expect(options?.password).toBe(true);
    expect(options?.prompt).toContain("APIキーが設定されています");
    expect(options?.prompt).toContain("APIキーを作成");
    expect(stored.get("novelai.strata.apiKey")).toBe(FAKE_KEY);
    expect(select).toHaveBeenCalledWith("strata", "qwen-test");
  });

  test("鍵の窓を取りやめたら、保存も試し直しもせず止まる（今までどおり失敗を知らせる）", async () => {
    const stored = bindFakeStore();
    stubStrataWithKey();
    const provider = new StrataProvider(async () => []);
    const showErrorMessage = vi.fn(async (_message: string, ..._items: string[]) => undefined);
    Object.assign(window, {
      showQuickPick: vi.fn(async () => ({ providerId: "strata" })),
      showInputBox: vi.fn(async () => undefined),
      withProgress: vi.fn(async (_options, task) => task()),
      showInformationMessage: vi.fn(async () => undefined),
      showWarningMessage: vi.fn(async () => undefined),
      showErrorMessage,
    });

    await expect(runSetupWizard(registryOf(provider))).resolves.toBe(false);
    expect(stored.size).toBe(0);
    expect(String(showErrorMessage.mock.calls[0]?.[0])).toContain("APIキー");
    expect(String(showErrorMessage.mock.calls[0]?.[0])).not.toContain(FAKE_KEY);
  });

  test("鍵を入れてあれば「使う・入力し直す・キーの削除」を訊き、削除を選ぶとキー無しに戻る", async () => {
    const stored = bindFakeStore(FAKE_KEY);
    stubStrataWithKey();
    const provider = new StrataProvider(async () => []);
    const quickPick = vi
      .fn()
      .mockResolvedValueOnce({ providerId: "strata" })
      .mockImplementationOnce(async (items: Array<{ label: string; action?: string }>) => {
        expect(items.map((item) => item.label).slice(0, 3)).toEqual([
          "登録済みのキーを使う",
          "キーを入力し直す",
          "キーの削除",
        ]);
        return items.find((item) => item.action === "clear");
      });
    Object.assign(window, {
      showQuickPick: quickPick,
      // 削除のあとは鍵が無いので 401 になり、窓が出る。ここでは取りやめる
      showInputBox: vi.fn(async () => undefined),
      withProgress: vi.fn(async (_options, task) => task()),
      showInformationMessage: vi.fn(async () => undefined),
      showWarningMessage: vi.fn(async () => undefined),
      showErrorMessage: vi.fn(async () => undefined),
    });

    await expect(runSetupWizard(registryOf(provider))).resolves.toBe(false);
    expect(stored.has("novelai.strata.apiKey")).toBe(false);
  });
});
