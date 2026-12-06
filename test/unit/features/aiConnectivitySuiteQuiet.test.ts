import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { window } from "../support/vscodeStub";
import { confirmProviderReachable } from "../../../src/features/aiConnectivity";
import { beginQuietAiStep, type AiBlockSignal } from "../../../src/core/suiteAiSignals";

/*
  実行前の確認（`confirmProviderReachable`）は、校正のまとめ実行の段のあいだは
  知らせを出して待たず、理由をまとめ実行へ渡す（設計書6.120.7）。段の外では今までどおり知らせる。
*/

const stub = window as unknown as Record<string, unknown>;
const originalWarning = stub.showWarningMessage;
const originalWithProgress = stub.withProgress;
let warned: string[] = [];

beforeEach(() => {
  warned = [];
  stub.showWarningMessage = async (message: string) => {
    warned.push(message);
    return undefined;
  };
  stub.withProgress = async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>) =>
    task({ report: () => undefined }, undefined);
});
afterEach(() => {
  stub.showWarningMessage = originalWarning;
  stub.withProgress = originalWithProgress;
});

const rejected = {
  id: "claude" as const,
  displayName: "Claude",
  testConnection: async () => ({
    ok: false,
    kind: "authentication_failed" as const,
    message: "鍵が正しくありません",
  }),
};

describe("実行前の確認と、まとめ実行の段", () => {
  test("段のプロバイダなら、知らせを出さずに「鍵が使えない」を渡して止める", async () => {
    const got: AiBlockSignal[] = [];
    const leave = beginQuietAiStep({
      features: new Set(["typo"]),
      providerIds: new Set(["claude"]),
      onBlocked: (signal) => got.push(signal),
    });
    let ok: boolean;
    try {
      ok = await confirmProviderReachable(rejected, "誤字脱字の検知");
    } finally {
      leave();
    }

    expect(ok).toBe(false);
    expect(warned).toEqual([]);
    expect(got).toEqual([{ reason: "keyRejected", aiName: "Claude", during: false }]);
  });

  test("段の外なら、今までどおり知らせる", async () => {
    const ok = await confirmProviderReachable(rejected, "誤字脱字の検知");

    expect(ok).toBe(false);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("鍵が使えません");
  });
});
