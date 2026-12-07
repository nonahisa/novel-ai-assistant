import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { window } from "../support/vscodeStub";
import { suiteAiDeps } from "../../../src/features/suiteAiReadiness";
import { PROOFREADING_CHECKS } from "../../../src/core/proofreadingSuite";
import { FINISH_STEPS, type FinishStepId } from "../../../src/core/finishNewWork";
import { FINISH_ASSIGNED_FEATURE } from "../../../src/features/finishNewWork";
import { AiReachabilityStore, aiGrayReasonFor } from "../../../src/core/aiReachability";
import type { AIRegistry } from "../../../src/ai/registry";
import type { AIProvider, ConnectionTestResult } from "../../../src/ai/types";

/*
  ［Ollamaを起動］の見せ方を試すための見せかけ。ブラウザ版（外のプロセスを
  起こせない）かどうかと、起こす部品が呼ばれたかを差し替える
*/
const runtimeState = vi.hoisted(() => ({ canRun: true }));
const startOllama = vi.hoisted(() => ({ calls: 0, result: true }));
vi.mock("../../../src/core/runtime", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/core/runtime")>();
  return { ...real, canRunProcesses: () => runtimeState.canRun };
});
vi.mock("../../../src/features/aiConnectivity", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../src/features/aiConnectivity")>();
  return {
    ...real,
    startOllamaWithProgress: async () => {
      startOllama.calls += 1;
      return startOllama.result;
    },
  };
});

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

  test("全工程実行の表を渡せば、資料・あらすじの段も確かめて範囲を持つ（1.14.1）", async () => {
    const { registry } = registryWith({
      ok: false,
      kind: "authentication_failed",
      message: "鍵が正しくありません",
    });
    const settings = FINISH_STEPS.find((step) => step.id === "settings")!;
    const synopsis = FINISH_STEPS.find((step) => step.id === "synopsis")!;
    const deps = suiteAiDeps<FinishStepId>(registry, FINISH_ASSIGNED_FEATURE);

    expect(await deps.check([settings, synopsis])).toEqual([
      { id: "settings", reason: "keyRejected", aiName: "Claude" },
      { id: "synopsis", reason: "keyRejected", aiName: "Claude" },
    ]);
    expect(deps.stepScope(settings).features).toEqual(["extract"]);
    // 校正の表のままでは資料の段は表に無く、確かめも範囲も空になる
    expect(suiteAiDeps(registry).stepScope(settings as never).features).toEqual([]);
  });
});

describe("届かないときの［Ollamaを起動］", () => {
  function ollamaRegistry(): AIRegistry {
    const provider = {
      id: "ollama",
      displayName: "Ollama",
      isPaid: false,
    } as unknown as AIProvider;
    return {
      reachability: new AiReachabilityStore(),
      resolve: () => ({ provider, model: "gemma" }),
      grayReasonOf: () => "unreachable",
    } as unknown as AIRegistry;
  }

  beforeEach(() => {
    runtimeState.canRun = true;
    startOllama.calls = 0;
    startOllama.result = true;
  });

  test("手元の Ollama に届かない段があれば［Ollamaを起動］を返し、押すと起動の部品を呼ぶ", async () => {
    const deps = suiteAiDeps(ollamaRegistry());

    expect(await deps.startLabel?.([{ id: "typos", reason: "unreachable" }])).toBe(
      "Ollamaを起動"
    );
    expect(await deps.start?.()).toBe(true);
    expect(startOllama.calls).toBe(1);
  });

  test("ブラウザ版では出さない（起こせない）", async () => {
    runtimeState.canRun = false;
    const deps = suiteAiDeps(ollamaRegistry());

    expect(await deps.startLabel?.([{ id: "typos", reason: "unreachable" }])).toBeUndefined();
  });

  test("届かないのでなければ出さない。Ollama 以外の AI にも出さない", async () => {
    expect(
      await suiteAiDeps(ollamaRegistry()).startLabel?.([{ id: "typos", reason: "keyRejected" }])
    ).toBeUndefined();
    const { registry } = registryWith({ ok: false, message: "" });
    expect(
      await suiteAiDeps(registry).startLabel?.([{ id: "typos", reason: "unreachable" }])
    ).toBeUndefined();
  });
});
