import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "./vitest.config.mts";

const config = mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      coverage: {
        provider: "v8",
        include: [
          "src/core/textFile.ts",
          "src/core/characterStore.ts",
          "src/core/characterMerge.ts",
          "src/core/characterExtractionValidation.ts",
        ],
        thresholds: {
          perFile: true,
          lines: 90,
          statements: 90,
          functions: 90,
          branches: 80,
        },
      },
    },
  })
);

/*
  **網羅率を測る4ファイルを直に試す所だけを流す**（2026-12-12）。全件を流していたころは、
  CI で単体テストの全件が1回のプッシュに3回走り、そのうち網羅率を測る回（いちばん遅い）で、
  本物の git を起こす試験が時間切れで落ちた。全件は `npm run check` が見る。
  `mergeConfig` は配列をつなぐので、あとから置き換える
*/
config.test = {
  ...config.test,
  include: ["test/unit/core/**/*.test.ts", "test/unit/prompts/characterExtract*.test.ts"],
};

export default config;
