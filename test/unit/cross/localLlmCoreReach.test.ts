import * as fs from "fs";
import * as path from "path";
import { describe, expect, test } from "vitest";
import {
  SRC,
  chainTo,
  relativeName,
  walkStaticImports,
  type StaticReach,
} from "../support/importGraph";

/**
 * ローカルAI（Ollama・LM Studio）の部品が、モバイル版でも読み込めるか。
 *
 * `core/ollamaChat.ts`・`core/lmstudioChat.ts` はモバイル版（VS Code の外。
 * 通信は CapacitorHttp）と分け合う。**静的 import で1つでも `vscode`・`node:`・
 * `fs` などへ届くと、読み込んだ瞬間に落ちる**（`browserReach.test.ts` と同じ理屈）。
 * ログの置き場（`core/logger.ts`）も `vscode` の OutputChannel を持つので届かせない。
 * `process.env` の素読みも、ブラウザやモバイルの実行環境には `process` が無いので
 * 落ちる（読むなら `core/runtime.ts` 経由）。
 *
 * **起点を減らして通してはいけない。** 届いたら、経路の終わりに近いところで
 * 届く部分を別ファイルへ分ける。
 */

const ENTRIES = ["core/ollamaChat.ts", "core/lmstudioChat.ts"].map((name) =>
  path.join(SRC, name)
);

/** 届いてはいけないファイル（`src` からの相対名） */
const FORBIDDEN_FILES = ["core/logger.ts"];

/** `process.env` を素で読んでよいただ1つの場所 */
const PROCESS_ENV_OWNER = "core/runtime.ts";

/**
 * たどった先の違反を並べる。**何も無ければ空。**
 *
 * - 相対でない import（`vscode`・`node:fs`・`fs`・`path`・`undici` …）は**どれも**違反。
 *   名前で並べると、新しく足された部品（`os` など）を見落とすため
 * - 禁止のファイルへ届いた
 * - `process.env` を素で読んでいる（`core/runtime.ts` を除く）
 */
function violations(reach: StaticReach, forbiddenFiles: readonly string[]): string[] {
  const found: string[] = [];
  for (const bare of reach.bare) {
    found.push(`${chainTo(reach, bare.file)} -> ${bare.spec}`);
  }
  for (const file of reach.files) {
    const name = relativeName(file);
    if (forbiddenFiles.includes(name)) found.push(chainTo(reach, file));
    if (name === PROCESS_ENV_OWNER) continue;
    if (/\bprocess\.env\b/.test(fs.readFileSync(file, "utf8"))) {
      found.push(`${chainTo(reach, file)}（process.env を素で読んでいる）`);
    }
  }
  return [...new Set(found)].sort();
}

describe("ローカルAIの部品（core/ollamaChat・core/lmstudioChat）がモバイル版でも読み込める", () => {
  test("起点のファイルがすべて実在する", () => {
    // 名前を書き間違えると、走査が静かに空振りする
    expect(ENTRIES.filter((file) => !fs.existsSync(file)).map(relativeName)).toEqual([]);
  });

  test("静的 import で vscode・node: などの外の部品・core/logger.ts・process.env の素読みへ届かない", () => {
    for (const entry of ENTRIES) {
      expect(violations(walkStaticImports([entry]), FORBIDDEN_FILES)).toEqual([]);
    }
  });

  test("検査が空振りしていない（たどった先が十分ある）", () => {
    // たどり方が壊れて起点だけになっても、上の検査は通ってしまう
    const reach = walkStaticImports(ENTRIES);
    expect(reach.files.size).toBeGreaterThan(8);
    // 実際に頼っている部品まで届いている
    const names = [...reach.files].map(relativeName);
    expect(names).toContain("core/byteFallback.ts");
    expect(names).toContain("core/contextSize.ts");
    expect(names).toContain("ai/ollamaStream.ts");
    expect(names).toContain("ai/jsonSchema.ts");
  });

  test("禁止先を1つ足すと落ちる（実際に届くファイルを禁止にすると違反が出る）", () => {
    const reach = walkStaticImports(ENTRIES);
    const found = violations(reach, [...FORBIDDEN_FILES, "core/byteFallback.ts"]);
    expect(found.some((line) => line.endsWith("core/byteFallback.ts"))).toBe(true);
  });

  test("vscode を引く起点なら見つける（provider は vscode を引く）", () => {
    const reach = walkStaticImports([path.join(SRC, "ai/ollamaProvider.ts")]);
    const found = violations(reach, FORBIDDEN_FILES);
    expect(found.some((line) => line.endsWith("-> vscode"))).toBe(true);
    expect(found.some((line) => line.endsWith("core/logger.ts"))).toBe(true);
  });
});
