import { afterEach, describe, expect, test, vi } from "vitest";
import { window } from "vscode";
import {
  checkProvidersInUse,
  passAiCommandGate,
  passAiGate,
  probeProvider,
} from "../../../src/features/aiReachabilityWatch";
import { AiReachabilityStore, aiGrayReasonFor } from "../../../src/core/aiReachability";
import type { AIRegistry } from "../../../src/ai/registry";
import type { AIProvider, ConnectionTestResult } from "../../../src/ai/types";

/*
  AI に届くかの見張りと、灰色の項目を押したときの関所（設計書6.120）。

  **灰色になる場合と黒の場合の両方を見る。** 押したときは「その場で確かめ直し、
  届けば始める・届かなければ理由とボタン」（作者の決め 2026-11-30）。
*/

interface FakeProvider {
  provider: AIProvider;
  testConnection: ReturnType<typeof vi.fn>;
  generate: ReturnType<typeof vi.fn>;
}

function fakeProvider(
  id: string,
  displayName: string,
  answers: ConnectionTestResult[],
  getModel?: (id: string) => Promise<unknown>
): FakeProvider {
  let i = 0;
  const testConnection = vi.fn(async () => answers[Math.min(i++, answers.length - 1)]);
  const generate = vi.fn(async () => {
    throw new Error("確かめで文章を送ってはいけない");
  });
  return {
    testConnection,
    generate,
    provider: {
      id,
      displayName,
      isPaid: false,
      isConfigured: async () => true,
      testConnection,
      listModels: async () => [],
      generate,
      ...(getModel ? { getModel } : {}),
    } as unknown as AIProvider,
  };
}

/** 登録簿の代役（関所が使う所だけ。判定は本物の表を通す） */
function fakeRegistry(provider: AIProvider | undefined, model = "m1"): AIRegistry {
  const reachability = new AiReachabilityStore();
  const resolve = () => (provider ? { provider, model } : undefined);
  return {
    reachability,
    resolve,
    grayReasonOf: () => {
      const resolved = resolve();
      return aiGrayReasonFor(
        resolved,
        resolved ? reachability.outcomeOf(resolved.provider.id) : undefined
      );
    },
  } as unknown as AIRegistry;
}

const originalWarning = window.showWarningMessage;
afterEach(() => {
  window.showWarningMessage = originalWarning;
});

describe("確かめ（probeProvider）は文章を送らない", () => {
  test("届けば ok。generate は呼ばない", async () => {
    const fake = fakeProvider("claude", "Claude", [{ ok: true, message: "", modelCount: 3 }]);
    expect(await probeProvider(fake.provider, ["m1"])).toEqual({ ok: true });
    expect(fake.generate).not.toHaveBeenCalled();
  });

  test("届かない種別は「AIに届かない」、鍵の種別は「鍵が使えない」", async () => {
    const down = fakeProvider("ollama", "Ollama", [
      { ok: false, message: "x", kind: "not_running" },
    ]);
    expect(await probeProvider(down.provider, [])).toEqual({ ok: false, reason: "unreachable" });
    const key = fakeProvider("gemini", "Gemini", [
      { ok: false, message: "x", kind: "authentication_failed" },
    ]);
    expect(await probeProvider(key.provider, [])).toEqual({ ok: false, reason: "keyRejected" });
  });

  test("Ollama で選んだモデルが入っていなければ、そのモデルを「無い」と覚える", async () => {
    const fake = fakeProvider(
      "ollama",
      "Ollama",
      [{ ok: true, message: "", modelCount: 1 }],
      async (id) => (id === "gemma4:e4b" ? { id } : undefined)
    );
    expect(await probeProvider(fake.provider, ["gemma4:e4b", "消えた:1b"])).toEqual({
      ok: true,
      modelMissing: ["消えた:1b"],
    });
  });

  test("一覧に無くても使えるプロバイダ（OpenAI 互換・さくら）では「無い」と言わない", async () => {
    const fake = fakeProvider(
      "sakura",
      "さくらのAI Engine",
      [{ ok: true, message: "", modelCount: 1 }],
      async () => undefined
    );
    expect(await probeProvider(fake.provider, ["手入力のモデル"])).toEqual({ ok: true });
  });
});

describe("押したときの関所", () => {
  test("黒（まだ確かめていない）なら、確かめずにそのまま始める", async () => {
    const fake = fakeProvider("claude", "Claude", [{ ok: true, message: "" }]);
    const registry = fakeRegistry(fake.provider);
    expect(await passAiGate(registry, ["typo"])).toBe(true);
    expect(fake.testConnection).not.toHaveBeenCalled();
  });

  test("灰色でも、その場で確かめ直して届けばそのまま始める（5分の間あけを無視）", async () => {
    const fake = fakeProvider("claude", "Claude", [
      { ok: false, message: "x", kind: "not_running" },
      { ok: true, message: "" },
    ]);
    const registry = fakeRegistry(fake.provider);
    await checkProvidersInUse(registry, true);
    expect(registry.grayReasonOf("typo")).toBe("unreachable");

    const warn = vi.fn(async () => undefined);
    window.showWarningMessage = warn as typeof window.showWarningMessage;
    expect(await passAiGate(registry, ["typo"], "誤字脱字検知")).toBe(true);
    expect(fake.testConnection).toHaveBeenCalledTimes(2);
    expect(warn).not.toHaveBeenCalled();
  });

  test("届かないままなら、理由の知らせと［再試行］［AIの設定］を出して止める", async () => {
    const fake = fakeProvider("claude", "Claude", [
      { ok: false, message: "x", kind: "not_running" },
    ]);
    const registry = fakeRegistry(fake.provider);
    const warn = vi.fn(async () => undefined);
    window.showWarningMessage = warn as typeof window.showWarningMessage;
    await checkProvidersInUse(registry, true);

    expect(await passAiGate(registry, ["typo"], "誤字脱字検知")).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      "誤字脱字検知に使う AI（Claude）に届きません。",
      "再試行",
      "AIの設定"
    );
    expect(fake.generate).not.toHaveBeenCalled();
  });

  test("［再試行］で届けば始める", async () => {
    const fake = fakeProvider("claude", "Claude", [
      { ok: false, message: "x", kind: "timeout" },
      { ok: false, message: "x", kind: "timeout" },
      { ok: true, message: "" },
    ]);
    const registry = fakeRegistry(fake.provider);
    await checkProvidersInUse(registry, true);
    window.showWarningMessage = vi.fn(async () => "再試行") as typeof window.showWarningMessage;
    expect(await passAiGate(registry, ["typo"])).toBe(true);
  });

  test("鍵が使えない：文と［AIの設定］だけ", async () => {
    const fake = fakeProvider("gemini", "Gemini", [
      { ok: false, message: "x", kind: "permission_denied" },
    ]);
    const registry = fakeRegistry(fake.provider);
    await checkProvidersInUse(registry, true);
    const warn = vi.fn(async () => undefined);
    window.showWarningMessage = warn as typeof window.showWarningMessage;
    expect(await passAiGate(registry, ["typo"], "誤字脱字検知")).toBe(false);
    expect(warn).toHaveBeenCalledWith("誤字脱字検知に使う AI の鍵が使えません。", "AIの設定");
  });

  test("AI が割り当てられていない：文と［AIの設定］だけ", async () => {
    const registry = fakeRegistry(undefined);
    const warn = vi.fn(async () => undefined);
    window.showWarningMessage = warn as typeof window.showWarningMessage;
    expect(await passAiCommandGate(registry, "novelai.checkTypos", "誤字脱字検知")).toBe(false);
    expect(warn).toHaveBeenCalledWith("誤字脱字検知に使う AI がありません。", "AIの設定");
  });

  test("手元の Ollama に届かないときは［Ollamaを起動］を先頭に出す", async () => {
    const fake = fakeProvider("ollama", "Ollama", [
      { ok: false, message: "x", kind: "not_running" },
    ]);
    const registry = fakeRegistry(fake.provider);
    await checkProvidersInUse(registry, true);
    const warn = vi.fn(async () => undefined);
    window.showWarningMessage = warn as typeof window.showWarningMessage;
    expect(await passAiGate(registry, ["typo"], "誤字脱字検知")).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      "誤字脱字検知に使う AI（Ollama）に届きません。",
      "Ollamaを起動",
      "再試行",
      "AIの設定"
    );
  });

  test("AI を使わないコマンドは関所を素通りする", async () => {
    const registry = fakeRegistry(undefined);
    const warn = vi.fn(async () => undefined);
    window.showWarningMessage = warn as typeof window.showWarningMessage;
    expect(await passAiCommandGate(registry, "novelai.refreshWorks")).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("裏の確かめ", () => {
  test("間あけの内は確かめ直さず、設定の変更（force）では待たない", async () => {
    const fake = fakeProvider("claude", "Claude", [{ ok: true, message: "" }]);
    const registry = fakeRegistry(fake.provider);
    await checkProvidersInUse(registry, false);
    await checkProvidersInUse(registry, false);
    expect(fake.testConnection).toHaveBeenCalledTimes(1);
    await checkProvidersInUse(registry, true);
    expect(fake.testConnection).toHaveBeenCalledTimes(2);
  });
});
