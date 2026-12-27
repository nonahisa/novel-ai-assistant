import { beforeEach, describe, expect, test } from "vitest";
import { tuningStoreContents, useMemoryTuningStore } from "../support/tuningStore";
import { MeteredProvider } from "../../../src/ai/meteredProvider";
import { resetAiSequence } from "../../../src/core/aiSequence";
import {
  MIN_FEATURE_OUTPUT_SAMPLES,
  featureOutputKey,
} from "../../../src/core/featureOutputTokens";
import { estimateCallsTimeFor } from "../../../src/ai/runTimeEstimate";
import { CONTEXT_GUARD_EXEMPT_FEATURE } from "../../../src/ai/contextGuard";
import type {
  AIProvider,
  GenerateParams,
  GenerateResult,
} from "../../../src/ai/types";

/**
 * **実測を記録する道**（設計書6.77の第3段）。
 *
 * 出力に見込むトークン数を実測から決めるには、まず実測が貯まらなければ
 * ならない。`usage.completion_tokens` は毎回返ってきており、`usage.md` へは
 * 書いていたが、**次の見込みには使っていなかった。**
 *
 * 採る場所は関所（`MeteredProvider`）の1か所である。速さ・字/トークンと
 * まったく同じ理由で、**全プロバイダ・全機能がここを通る**——機能側に
 * 書くと、新しい機能を足した人が書き忘れる。
 */

function fakeProvider(result: () => GenerateResult): AIProvider {
  return {
    id: "sakura",
    displayName: "さくらのAI",
    isPaid: true,
    isConfigured: async () => true,
    testConnection: async () => ({ ok: true, message: "" }),
    listModels: async () => [],
    generate: async () => result(),
  };
}

/** 台帳の鍵になる、この試験のプロバイダとモデル（`fakeProvider` と揃える） */
const PROVIDER = "sakura";
const MODEL = "gpt-oss-120b";

function params(feature: string): GenerateParams {
  return {
    systemPrompt: "あ".repeat(100),
    userPrompt: "い".repeat(1_000),
    model: MODEL,
    temperature: 0,
    meta: { feature },
  };
}

function reply(outputTokens: number, truncated = false): GenerateResult {
  return {
    text: "{}",
    truncated,
    elapsedMs: 500,
    usage: { inputTokens: 1_000, outputTokens },
  };
}

/** その機能の行（無ければ空）。**鍵はモデルまで含む**（0.71.6） */
function entryOf(feature: string): Record<string, unknown> {
  const row = tuningStoreContents()[featureOutputKey(feature, PROVIDER, MODEL)];
  return typeof row === "object" && row !== null
    ? (row as Record<string, unknown>)
    : {};
}

beforeEach(async () => {
  await useMemoryTuningStore({});
  resetAiSequence();
});

describe("普段の呼び出しから、機能ごとの出力トークン数を採る", () => {
  test("応答の `completion_tokens` を、機能の行へ覚える", async () => {
    const metered = new MeteredProvider(fakeProvider(() => reply(9_100)));

    await metered.generate(params("typo_check"));

    expect(entryOf("typo_check").outputTokens).toBe(9_100);
    expect(entryOf("typo_check").outputTokenSamples).toBe(1);
  });

  test("覚えるのは最大値（小さい回で上書きしない）", async () => {
    // 字/トークンは最小値を覚えるが、こちらは逆である。**小さく見ると
    // 応答が切れて、そのチャンクが丸ごと捨てられる**
    const metered = new MeteredProvider(fakeProvider(() => reply(9_100)));
    await metered.generate(params("typo_check"));

    const small = new MeteredProvider(fakeProvider(() => reply(2_000)));
    await small.generate(params("typo_check"));

    expect(entryOf("typo_check").outputTokens).toBe(9_100);
    expect(entryOf("typo_check").outputTokenSamples).toBe(2);
  });

  test("切り詰められた回は、量ではなく印として残す", async () => {
    // 切られた回の `completion_tokens` は上限そのもので、要った量ではない
    const metered = new MeteredProvider(fakeProvider(() => reply(16_384, true)));

    await metered.generate(params("blurb"));

    expect(entryOf("blurb").outputTokens).toBeUndefined();
    expect(entryOf("blurb").outputTruncated).toBe(true);
  });

  test("空白だけの行で埋まって切られた回は、量も印も残さない（残課題8）", async () => {
    // 2026-09-22、さくらのAI `preview/gemma-4-31B-it` の逸脱検知で、応答が
    // 空白で出力上限まで埋まった。**上限が足りなかったのではない**ので、
    // 「上限以上に要る」の印を付けると、以後その機能は見込みを失い、
    // 設定値の大きな上限で送り続ける（空白で埋まる回がさらに長くなる）
    const metered = new MeteredProvider(
      fakeProvider(() => ({
        ...reply(12_288, true),
        text: '{"deviations": [{"lineStart": 0}' + "\n        ".repeat(3000),
      }))
    );

    await metered.generate(params("deviation_check"));

    expect(entryOf("deviation_check").outputTruncated).toBeUndefined();
    expect(entryOf("deviation_check").outputTokens).toBeUndefined();
  });

  test("同じ要素の繰り返しで止めた回も、量も印も残さない（2026-10-10）", async () => {
    // 印を付けると以後その機能には上限が送られなくなり、暴走の歯止めが外れる。
    // 量として残せば、繰り返しの量を「要った量」と覚える
    const metered = new MeteredProvider(
      fakeProvider(() => ({
        ...reply(11_264),
        stoppedEarly: { reason: "repetition", stoppedAt: 6, kept: 2 },
      }))
    );

    await metered.generate(params("typo_check"));

    expect(entryOf("typo_check").outputTruncated).toBeUndefined();
    expect(entryOf("typo_check").outputTokens).toBeUndefined();
  });

  test("読める長さの測定からは採らない（わざと上限を試す呼び出し）", async () => {
    const metered = new MeteredProvider(fakeProvider(() => reply(9_100)));

    await metered.generate(params(CONTEXT_GUARD_EXEMPT_FEATURE));

    expect(entryOf(CONTEXT_GUARD_EXEMPT_FEATURE).outputTokens).toBeUndefined();
  });

  test("最大が上がらない回も数える（0.71.5 で書き込みの抑制を外した）", async () => {
    // 0.71.4 までは「最大が上がらず、件数も足りているなら書かない」と
    // 抑えていた。**平均は毎回動くので、それでは追随できない**
    // ——短い回が何度続いても平均が下がらず、時間の目安が伸びたきり戻らない
    const metered = new MeteredProvider(fakeProvider(() => reply(9_100)));
    for (let i = 0; i < MIN_FEATURE_OUTPUT_SAMPLES + 5; i += 1) {
      await metered.generate(params("typo_check"));
    }

    // **呼び出しの回数そのもの**が入る
    expect(entryOf("typo_check").outputTokenSamples).toBe(
      MIN_FEATURE_OUTPUT_SAMPLES + 5
    );
  });

  test("普段の量（平均）も覚える。最大に引っ張られない", async () => {
    // 1回だけ長く書いて、あとは短い——という荒れ方が実際にある
    // （逸脱検知は中央値3,518に対して最大9,758。`core/bundledTuning.ts`）
    const long = new MeteredProvider(fakeProvider(() => reply(9_000)));
    await long.generate(params("deviation_check"));

    const short = new MeteredProvider(fakeProvider(() => reply(1_000)));
    for (let i = 0; i < 3; i += 1) {
      await short.generate(params("deviation_check"));
    }

    const entry = entryOf("deviation_check");
    // 容量の見積もりが見る側は、これまでどおり最大
    expect(entry.outputTokens).toBe(9_000);
    // 時間の目安が見る側は、普段の量（(9,000 + 1,000×3) ÷ 4 = 3,000）
    expect(entry.outputTokensAverage).toBe(3_000);
  });

  test("出力トークン数を返さないAIからは採らない（字数で見積もらない）", async () => {
    const metered = new MeteredProvider(
      fakeProvider(() => ({ text: "{}", truncated: false, elapsedMs: 500 }))
    );

    await metered.generate(params("typo_check"));

    expect(entryOf("typo_check").outputTokens).toBeUndefined();
  });
});

describe("送り方で書く量が違う機能（設定資料の抽出の「1話ずつ」）", () => {
  const FEATURE = "character_extract";
  const single = (): GenerateParams => ({ ...params(FEATURE), meta: { feature: FEATURE, outputGroup: "single" } });
  const estimate = (outputGroup?: string) =>
    estimateCallsTimeFor({ providerId: PROVIDER, model: MODEL, feature: FEATURE, outputGroup, inputChars: [1_000], fallbackSecondsPerCall: 20 });

  test("量を分けて覚え、時間の目安も送り方ごとに出る", async () => {
    for (let i = 0; i < MIN_FEATURE_OUTPUT_SAMPLES; i++) {
      await new MeteredProvider(fakeProvider(() => ({ ...reply(8_000), elapsedMs: 80_000 }))).generate(params(FEATURE));
    }
    // 1話ずつの実測がまだ無いうちは、機能の量で見る（前からの目安）
    expect(estimate("single")).toEqual(estimate());
    for (let i = 0; i < MIN_FEATURE_OUTPUT_SAMPLES; i++) {
      await new MeteredProvider(fakeProvider(() => ({ ...reply(1_000), elapsedMs: 10_000 }))).generate(single());
    }
    expect(entryOf(FEATURE).outputTokensAverage).toBe(8_000);
    expect(entryOf(`${FEATURE}:single`).outputTokensAverage).toBe(1_000);
    expect(estimate("single")!.ms).toBeLessThan(estimate()!.ms / 4);
  });

  test("切れた印は機能の行へ付ける（上限を決めるのはそちら）", async () => {
    await new MeteredProvider(fakeProvider(() => reply(4_000, true))).generate(single());
    expect(entryOf(FEATURE).outputTruncated).toBe(true);
    expect(entryOf(`${FEATURE}:single`)).toEqual({});
  });
});
