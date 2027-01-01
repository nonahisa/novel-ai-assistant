import { describe, expect, test } from "vitest";
import { readFileSync, statSync } from "node:fs";

/**
 * Marketplace へ出せる形になっているか（設計書8.4）。
 *
 * **`vsce publish` は、足りないものがあるとその場で止まる。** 気づくのが
 * 配布の直前になると、締切のある作業の途中で手が止まる。ここで先に見る。
 *
 * **publisher だけは決められない。** Marketplace で先に作る必要があり、
 * 世界で1つしか取れない名前なので、作者が決めるまで置き換えない。
 */
const pkg = JSON.parse(readFileSync("package.json", "utf-8")) as Record<
  string,
  unknown
>;

describe("Marketplace の必須項目", () => {
  test("`private` が付いていない", () => {
    // npm 向けの印だが、**vsce も publish を拒む**
    expect(pkg.private).toBeUndefined();
  });

  test("アイコンはPNGを指している", () => {
    // **Marketplace はSVGを受け付けない。** アクティビティバーの
    // アイコン（SVG）とは別に要る
    expect(pkg.icon).toBe("media/icon.png");
  });

  test("アイコンが128px以上ある", () => {
    // 下限は128×128。`scripts/buildIcon.mjs` が作る
    const png = readFileSync("media/icon.png");
    expect(png.subarray(1, 4).toString("ascii"), "PNGではない").toBe("PNG");

    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    expect(width).toBeGreaterThanOrEqual(128);
    expect(height).toBeGreaterThanOrEqual(128);
    expect(width, "正方形にする").toBe(height);
  });

  test("アイコンが大きすぎない", () => {
    // 一覧の読み込みを重くしない
    expect(statSync("media/icon.png").size).toBeLessThan(200 * 1024);
  });

  test.each([
    "name",
    "displayName",
    "description",
    "version",
    "publisher",
    "license",
    "repository",
    "engines",
    "categories",
  ])("`%s` がある", (key) => {
    expect(pkg[key]).toBeDefined();
  });

  test("リポジトリのURLが書かれている", () => {
    // **無いと vsce が止まる。** READMEの相対リンク（LICENSE など）を
    // どこへ向けるか決められないため
    expect((pkg.repository as { url?: string }).url).toMatch(
      /^https:\/\/github\.com\/.+\.git$/
    );
  });

  test("無料であることを書く", () => {
    // 書かないと一覧に「不明」と出る
    expect(pkg.pricing).toBe("Free");
  });
});

/** Open VSX だけが落ちた回の上げ直し（2027-01-01）。公開は取り消せないので、飛ばす段がずれないかを見る */
test("Open VSX だけを上げ直す入力は、Marketplace の段だけを飛ばし、照合は飛ばさない", () => {
  const flow = readFileSync(".github/workflows/publish-marketplace.yml", "utf8");
  const steps = flow.slice(flow.indexOf("    steps:")).split(/\r?\n(?= {6}- )/);
  const skipped = steps.filter((step) => /^ {8}if:/m.test(step));
  expect(skipped).toHaveLength(1);
  expect(skipped[0]).toContain("vsce publish");
  expect(skipped[0]).toContain("if: ${{ !inputs.only_openvsx }}");
  const order = ["SHA-256 と照らす", "VSIX の中の版を確かめる", "ovsx publish"].map((word) => steps.findIndex((step) => step.includes(word)));
  expect(order.every((at) => at >= 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(flow).toMatch(/only_openvsx:[\s\S]*?default: false/);
});

describe("配布前に気づきたいこと", () => {
  // publisher が仮のままかは、ここでは見ない。
  // **決めるまで `npm run check` が赤になってしまう。**
  // Marketplace への公開は GitHub Actions の publish-marketplace.yml で行う

  test("説明が長すぎない", () => {
    // 一覧のカードで途中から切れる
    expect(String(pkg.description).length).toBeLessThanOrEqual(400);
  });
});
