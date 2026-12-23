import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * 引継ぎ書は「いま」だけの短いファイルに保つ（作者の決定 2026-12-22）。
 *
 * 日付つきの記録を同じファイルに積んでいたら3万行になり、次のセッションが読めなくなった。
 * 記録は月ごとのファイル（docs/記録-YYYY-MM.md）へ足す。
 */
const HANDOVER = "docs/進捗と引継ぎ.md";
const text = readFileSync(HANDOVER, "utf-8");

describe("引継ぎ書の大きさ", () => {
  test("200行を超えない（超えたら、済んだことを月ごとの記録へ移す）", () => {
    expect(text.split(/\r?\n/).length).toBeLessThanOrEqual(200);
  });

  test("日付つきの記録（### 【…】）を持たない", () => {
    expect(text.match(/^### 【.*$/gm) ?? []).toEqual([]);
  });

  test("月ごとの記録を全部指していて、指した先がある", () => {
    const listed = [...text.matchAll(/\]\((記録-\d{4}-\d{2}\.md)\)/g)].map((m) => m[1]);
    const actual = readdirSync("docs").filter((name) => /^記録-\d{4}-\d{2}\.md$/.test(name));
    expect([...listed].sort()).toEqual(actual.sort());
    for (const name of listed) expect(existsSync(`docs/${name}`), name).toBe(true);
  });
});
