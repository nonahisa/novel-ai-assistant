import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { window } from "../support/vscodeStub";
import { suiteAiDeps } from "../../../src/features/suiteAiReadiness";
import { PROOFREADING_CHECKS } from "../../../src/core/proofreadingSuite";
import { AiReachabilityStore, aiGrayReasonFor } from "../../../src/core/aiReachability";
import type { AIRegistry } from "../../../src/ai/registry";
import type { AIProvider, ConnectionTestResult } from "../../../src/ai/types";

/**
 * まとめ実行の始める前の確かめ（設計書6.120.7）の実物。
 *
 * **確かめ直してから決める**（覚えが古いまま「使えない」と言わない）こと、
 * **文章を送らない**（料金を出さない）ことを見る。
 */

const stub = window as unknown as Record<string, unknown>;
const originalWithProgress = stub.withProgress;
beforeEach(() => {
  stub.withProgress = async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>) =>
    task({ report: () => undefined }, undefined);
});
afterEach(() => {
  stub.withProgress = originalWithProgress;
});

function registryWith(answer: ConnectionTestResult): {
  registry: AIRegistry;
  generate: ReturnType<typeof vi.fn>;
  testConnection: ReturnType<typeof vi.fn>;
} {
  const reachability = new AiReachabilityStore();
  const generate = vi.fn(async () => {
    throw new Error("確かめで文章を送ってはいけない");
  });
  const testConnection = vi.fn(async () => answer);
  const provider = {
    id: "claude",
    displayName: "Claude",
    isPaid: true,
    isConfigured: async () => true,
    testConnection,
    listModels: async () => [],
    generate,
  } as unknown as AIProvider;
  const resolve = () => ({ provider, model: "m1" });
  const registry = {
    reachability,
    resolve,
    grayReasonOf: () => aiGrayReasonFor(resolve(), reachability.outcomeOf("claude")),
  } as unknown as AIRegistry;
  return { registry, generate, testConnection };
}

const typos = PROOFREADING_CHECKS.find((check) => check.id === "typos")!;
const proofread = PROOFREADING_CHECKS.find((check) => check.id === "proofread")!;

describe("始める前の確かめ", () => {
  test("鍵が断られたら、機能ごとに「鍵が使えない」と AI の名前を返す。文章は送らない", async () => {
    const { registry, generate, testConnection } = registryWith({
      ok: false,
      kind: "authentication_failed",
      message: "鍵が正しくありません",
    });

    const blocks = await suiteAiDeps(registry).check([typos, proofread]);

    expect(blocks).toEqual([
      { id: "typos", reason: "keyRejected", aiName: "Claude" },
      { id: "proofread", reason: "keyRejected", aiName: "Claude" },
    ]);
    expect(testConnection).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
  });

  test("届けば何も返さない", async () => {
    const { registry } = registryWith({ ok: true, message: "", modelCount: 3 });

    expect(await suiteAiDeps(registry).check([typos])).toEqual([]);
  });

  test("段の範囲は、その段の機能の割り当てと使うプロバイダ", () => {
    const { registry } = registryWith({ ok: true, message: "" });
    const ijiDokun = PROOFREADING_CHECKS.find((check) => check.id === "ijiDokun")!;

    expect(suiteAiDeps(registry).stepScope(typos)).toEqual({
      features: ["typo"],
      providerIds: ["claude"],
      aiName: "Claude",
    });
    // 異字同訓は推敲の割り当てを借りる（`checkIjiDokun.ts`）
    expect(suiteAiDeps(registry).stepScope(ijiDokun).features).toEqual(["proofread"]);
  });
});
