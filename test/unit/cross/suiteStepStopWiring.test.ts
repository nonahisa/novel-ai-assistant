import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 段になる AI の機能は、止めると決めた所で `reportStepStopped` を呼ぶ
 * （設計書6.120.7）。
 *
 * 校正のまとめ実行と支援機能全工程実行は、残高切れ・回数の上限・モデルを
 * 読み込めないで機能が止まったことを、**機能の側からの知らせでしか知れない**
 * （送信の口では、待って通る 429 とあきらめた 429 を見分けられない）。呼び忘れた
 * 機能は、止まっても「走り切った」と件数つきで並ぶ——1.14.2 までの全部がそうだった。
 *
 * 渡す名前は、その段の範囲（`ASSIGNED_FEATURE`・`FINISH_ASSIGNED_FEATURE`）と
 * 同じ機能の割り当てでなければ、黙って捨てられる。機能を1つずつ動かすのは重い
 * ので、ソースの字で繋がりを見る。
 */

const SRC = resolve(__dirname, "../../../src/features");
const read = (file: string): string => readFileSync(resolve(SRC, file), "utf8");

/** ファイルと、そこで渡す機能の割り当て */
const WIRED: Readonly<Record<string, string>> = {
  "checkTypos.ts": "typo",
  "checkProofread.ts": "proofread",
  // 異字同訓は推敲の割り当てを借りる
  "checkIjiDokun.ts": "proofread",
  "checkForeshadows.ts": "foreshadow",
  "checkContradictions.ts": "contradiction",
  "checkFactContradictions.ts": "factExtract",
  "extractCharacters.ts": "extract",
  "checkDeviations.ts": "deviation",
  "generateSynopses.ts": "generate",
  "generatePlot.ts": "generate",
  "generateBlurb.ts": "generate",
  "checkOpening.ts": "generate",
  "proposeChapters.ts": "generate",
};

describe("段になる AI の機能は、止まったことを段へ渡す", () => {
  test.each(Object.entries(WIRED))("%s は %s の名前で渡す", (file, feature) => {
    expect(read(file)).toContain(`reportStepStopped("${feature}"`);
  });

  test.each(
    Object.keys(WIRED).filter((file) => read(file).includes("isFatalProviderFailure("))
  )("%s は isFatalProviderFailure で止めるすべての所で渡す", (file) => {
    const lines = read(file).split("\n");
    const sites = lines.flatMap((line, index) =>
      /isFatalProviderFailure\(/.test(line) && !/^\s*import\b/.test(line) ? [index] : []
    );
    expect(sites.length).toBeGreaterThan(0);
    for (const at of sites) {
      const near = lines.slice(at, at + 6).join("\n");
      expect(near, `${file}:${at + 1}`).toContain("reportStepStopped(");
    }
  });
});
