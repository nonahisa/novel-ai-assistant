import { afterEach, expect, test, vi } from "vitest";
import type { ExtensionContext } from "vscode";
import { GeminiProvider } from "../../../src/ai/geminiProvider";
import { jsonResponse } from "../support/aiResponses";

/**
 * Gemini の一覧から、会話に使えないモデルを外す（2026-12-03）。
 *
 * Gemini の一覧は `supportedGenerationMethods` に generateContent があるかで
 * 絞っていたが、読み上げ（TTS）や画像を作るモデルも generateContent を名乗る。
 * 一覧に並ぶと機能別AI割当などで選べてしまい、選んだあとで初めて失敗する。
 * OpenAI と同じく、名前の中の用途の語で外す。
 */

function context(): ExtensionContext {
  const stored = new Map<string, unknown>();
  return {
    secrets: {
      get: async () => "test-api-key",
      store: async () => undefined,
      delete: async () => undefined,
    },
    globalState: {
      get: (key: string) => stored.get(key),
      update: async (key: string, value: unknown) => {
        stored.set(key, value);
      },
    },
  } as unknown as ExtensionContext;
}

function model(name: string, methods: string[] = ["generateContent"]) {
  return {
    name: `models/${name}`,
    displayName: name,
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    supportedGenerationMethods: methods,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("TTS・画像・音声のモデルは generateContent を名乗っても一覧に出さず、会話のモデルは残す", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonResponse({
        models: [
          model("gemini-3-pro"),
          model("gemini-2.5-flash"),
          model("gemini-2.5-flash-preview-tts"),
          model("gemini-2.5-pro-preview-tts"),
          model("gemini-2.5-flash-image"),
          model("imagen-4.0-generate-001", ["predict"]),
          model("gemini-2.5-flash-native-audio-preview", ["generateContent", "bidiGenerateContent"]),
          model("gemini-embedding-001", ["embedContent"]),
        ],
      })
    )
  );

  const ids = (await new GeminiProvider(context()).listModels()).map((m) => m.id);

  expect(ids).toEqual(["gemini-2.5-flash", "gemini-3-pro"]);
});
