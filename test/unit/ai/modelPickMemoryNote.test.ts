import { afterEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { OllamaProvider } from "../../../src/ai/ollamaProvider";
import { jsonResponse, ollamaShowResponse } from "../support/aiResponses";

/**
 * 機械のメモリを超える手元のモデルを、選ぶ窓で前もって知らせる（設計書6.76.4）。
 * 判定は `core/modelMemoryFit.ts`（試験は test/unit/core/modelMemoryFit.test.ts）。
 * ここでは、**材料（モデルの大きさ）が一覧に届くこと**と、**選ぶ窓が注意をつなぐこと**を見る。
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Ollama の一覧にモデルの大きさが載る", () => {
  test("/api/tags の size が sizeBytes になる（/api/show には大きさが無い）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Parameters<typeof fetch>[0]) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.endsWith("/api/tags")) {
          return jsonResponse({
            models: [
              { name: "big:latest", size: 7_500_000_000 },
              { name: "nosize:latest" },
            ],
          });
        }
        return ollamaShowResponse();
      })
    );
    const provider = new OllamaProvider();
    const models = await provider.listModels();
    expect(models.find((m) => m.id === "big:latest")?.sizeBytes).toBe(7_500_000_000);
    expect(models.find((m) => m.id === "nosize:latest")?.sizeBytes).toBeUndefined();
    // 2回目（キャッシュから出す道）でも大きさを落とさない
    const again = await provider.listModels();
    expect(again.find((m) => m.id === "big:latest")?.sizeBytes).toBe(7_500_000_000);
  });
});

describe("モデルを選ぶ窓が注意をつなぐ", () => {
  const registry = fs.readFileSync(
    path.join(__dirname, "..", "..", "..", "src", "ai", "registry.ts"),
    "utf8"
  );

  test("行の説明の頭に、モデルの大きさと機械のメモリから作った注意を置く", () => {
    expect(registry).toMatch(
      /withMemoryNote\(\s*machineMemoryNoteFor\(m\.sizeBytes, machineMemory\)/
    );
  });

  test("機械のメモリは Node 専用の部品を動的 import で読む（ブラウザ版で落ちない）", () => {
    expect(registry).toContain('await import("../core/machineMemoryNode.js")');
    expect(registry).not.toMatch(/^import[^;]*machineMemoryNode/m);
    // 確かめてから読む（CLAUDE.md 規則7）
    expect(registry).toMatch(/providerId !== "ollama" \|\| !canRunProcesses\(\)/);
  });
});
