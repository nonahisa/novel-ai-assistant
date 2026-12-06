import { beforeEach, describe, expect, test, vi } from "vitest";

/*
  送ってから鍵を断られたら、校正のまとめ実行の段へ伝える（設計書6.120.7）。
  **種別だけで決める**（文から当てない）。時間切れは伝えない（1チャンクだけのことがある）。
*/

vi.mock("../../../src/core/usageLog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/core/usageLog")>();
  return { ...actual, appendUsageLog: () => undefined };
});

const { MeteredProvider } = await import("../../../src/ai/meteredProvider");
const { AIError } = await import("../../../src/ai/types");
const { resetAiSequence } = await import("../../../src/core/aiSequence");
const { beginQuietAiStep } = await import("../../../src/core/suiteAiSignals");
import type { AIProvider } from "../../../src/ai/types";
import type { AiBlockSignal } from "../../../src/core/suiteAiSignals";

function failingProvider(kind: ConstructorParameters<typeof AIError>[1]): AIProvider {
  return {
    id: "claude",
    displayName: "Claude",
    isPaid: true,
    isConfigured: async () => true,
    testConnection: async () => ({ ok: true, message: "" }),
    listModels: async () => [],
    getModel: async () => ({ id: "m1", displayName: "m1", contextWindow: 200_000 }),
    generate: async () => {
      throw new AIError("断られました", kind);
    },
  } as unknown as AIProvider;
}

async function sendWithin(
  providerIds: string[],
  kind: ConstructorParameters<typeof AIError>[1]
): Promise<AiBlockSignal[]> {
  const got: AiBlockSignal[] = [];
  const leave = beginQuietAiStep({
    features: new Set(["typo"]),
    providerIds: new Set(providerIds),
    onBlocked: (signal) => got.push(signal),
  });
  try {
    await new MeteredProvider(failingProvider(kind))
      .generate({ systemPrompt: "あ", userPrompt: "い", model: "m1", temperature: 0 })
      .catch(() => undefined);
  } finally {
    leave();
  }
  return got;
}

beforeEach(() => resetAiSequence());

describe("送信の鍵の失敗をまとめ実行の段へ伝える", () => {
  test("鍵を断られたら「途中で鍵が使えない」を伝える", async () => {
    expect(await sendWithin(["claude"], "authentication_failed")).toEqual([
      { reason: "keyRejected", aiName: "Claude", during: true },
    ]);
  });

  test("時間切れは伝えない", async () => {
    expect(await sendWithin(["claude"], "timeout")).toEqual([]);
  });

  test("段のプロバイダでなければ伝えない", async () => {
    expect(await sendWithin(["gemini"], "permission_denied")).toEqual([]);
  });
});
