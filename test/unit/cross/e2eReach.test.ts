import * as fs from "fs";
import * as path from "path";
import { expect, test } from "vitest";
import { SRC, chainTo, walkStaticImports } from "../support/importGraph";

/**
 * 画面の自動テスト（E2E）は、製品のファイルを**素の Node** で読む。静的 import が `vscode` へ
 * 届くと、読み込んだ瞬間に落ちて、その試験は1件も走らない（2026-12-30、`git.ts` の先に
 * `paths.ts` が混ざり、同期の25ファイルが止まった。製品と単体テストの中では起きない）。
 *
 * 落ちたら：`core/paths.ts` を読んでいる所を `core/pathText.ts` へ替えるか、`vscode` を使う
 * 部分を別のファイルへ分ける。
 */
const E2E = path.join(SRC, "..", "test", "e2e");

function filesIn(folder: string): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return filesIn(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

function chainsToVscode(entry: string): string[] {
  const reach = walkStaticImports([entry]);
  return reach.bare.filter((bare) => bare.spec === "vscode").map((bare) => `${chainTo(reach, bare.file)} -> vscode`);
}

test("git.ts から、静的 import で vscode へ届かない", () => {
  expect(chainsToVscode(path.join(SRC, "core", "git.ts"))).toEqual([]);
});

test("画面の自動テストから、静的 import で vscode へ届かない", () => {
  const entries = filesIn(E2E);
  // たどる先を書き間違えて空振りしていないこと
  expect(entries.length).toBeGreaterThan(50);
  expect(walkStaticImports(entries).files.has(path.join(SRC, "core", "git.ts"))).toBe(true);
  expect([...new Set(entries.flatMap(chainsToVscode))].sort()).toEqual([]);
}, 120_000);
