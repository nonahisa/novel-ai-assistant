import { beforeEach, describe, expect, test, vi } from "vitest";
import { window, workspace } from "../support/vscodeStub";
import {
  AIError,
  type AIProvider,
  type GenerateParams,
  type GenerateResult,
  type ProviderId,
} from "../../../src/ai/types";

/**
 * AIチューニング「仕事に近い形で測る」の走らせ方（設計書6.49.9。作者の判断、
 * 2026-09-26）。
 *
 * 守ること：
 *
 * 1. **製品の誤字脱字と同じ形で送る**（プロンプト・形式の強制・機能名）
 * 2. **測った値を台帳へ覚える**——1000字あたりの秒数と考えるモデルかは
 *    押さなくても、待ち時間と読める長さは「反映」を押したときだけ
 * 3. **手元のAIは読み込みの1回を測りから外す**
 * 4. **失敗から学習しない**（規則5）——止める指定の回が失敗しても「効かない」と
 *    書かない。断られた文から読んだ長さも、収まる要求が通ってから
 * 5. **壊れた台帳は直さない**（規則2）
 * 6. **有料AIでは、測る前に回数を示す**
 * 7. **同梱より作者の実測が勝つ**
 */

const confirmCalls = vi.hoisted(() => ({
  list: [] as Array<{ calls?: number; more?: readonly string[] }>,
  answer: true,
}));

vi.mock("../../../src/features/aiConnectivity", () => ({
  confirmPaidUsage: vi.fn(
    async (provider: { isPaid: boolean }, options: { calls?: number; more?: readonly string[] }) => {
      // 無料のAIには確認を出さない（製品と同じ）
      if (!provider.isPaid) return true;
      confirmCalls.list.push(options);
      return confirmCalls.answer;
    }
  ),
  confirmProviderReachable: vi.fn(async () => true),
  ollamaEndpoint: vi.fn(() => "http://127.0.0.1:11434"),
}));

vi.mock("../../../src/views/progress", () => ({
  withCancellableProgress: vi.fn(
    async (
      _title: string,
      task: (
        progress: { report: (value: unknown) => void },
        token: {
          isCancellationRequested: boolean;
          onCancellationRequested: (listener: () => void) => void;
        }
      ) => Promise<unknown>
    ) =>
      task(
        { report: () => {} },
        { isCancellationRequested: false, onCancellationRequested: () => {} }
      )
  ),
}));

import {
  runTuningStages,
  runWorkTuning,
  type StageContext,
} from "../../../src/features/tuningStageRunners";
import {
  modelTuningKey,
  modelTuningRaw,
  recommendTimeoutFromWorkRate,
  resolveContextWindow,
  LOCAL_MAX_TIMEOUT_SECONDS,
} from "../../../src/core/modelTuning";
import {
  TUNING_WORK_FEATURE,
  plannedCallCount,
  plannedStages,
} from "../../../src/core/tuningStages";
import {
  TUNING_WORK_LONG,
  TUNING_WORK_PARAGRAPHS,
  TUNING_WORK_SHORT,
  TUNING_WORK_WARMUP,
} from "../../../src/core/tuningWorkSample";
import {
  TYPO_CHECK_SCHEMA,
  TYPO_CHECK_SYSTEM_PROMPT,
  TYPO_CHECK_SYSTEM_PROMPT_SMALL,
  TYPO_CHECK_VERSION,
  TYPO_CHECK_VERSION_SMALL,
} from "../../../src/prompts/typoCheck";
import { TUNING_WORK_PLANTED_TYPOS } from "../../../src/core/tuningWorkSample";
import { SAKURA_CONTEXT_WINDOW } from "../../../src/ai/sakuraProvider";
import {
  tuningWrites,
  useBrokenTuningStore,
  useMemoryTuningStore,
} from "../support/tuningStore";

/** 作り物のAIの振る舞い */
interface FakeBehavior {
  /** 思考を止める指定を送らないとき考えるか */
  thinks: boolean;
  /** 止める指定が効くか */
  offWorks: boolean;
  /** 1回ごとに決まってかかるミリ秒 */
  fixedMs: number;
  /** 本文1字あたりのミリ秒 */
  perCharMs: number;
  /** 読める長さ（出力の上限がこれを超えたら断る）。無ければ断らない */
  declaredLimit?: number;
  /** 確かめの回も断るか（読み違いの再現） */
  rejectConfirm?: boolean;
  /** 先頭から数えて何回目までを失敗させるか、その失敗 */
  failFirst?: { count: number; error: () => AIError };
  /** 止める指定を送った回だけ失敗させる */
  failWhenThinkingOff?: () => AIError;
  /** 1回目だけ、この時間がかかる（読み込みの再現） */
  firstCallMs?: number;
  /** 精度の段（4段落すべてを送る回）だけ、この答えを返す */
  accuracyAnswer?: { text: string; truncated?: boolean };
}

/** 精度の段の回か（4段落すべてが入っている） */
function isAccuracyCall(params: GenerateParams): boolean {
  return TUNING_WORK_PARAGRAPHS.every((paragraph) => params.userPrompt.includes(paragraph));
}

const LLM_JP_TEXT =
  "This model's maximum context length is 4096 tokens and your request has 16 input tokens (11264 > 4096 - 16).";

function fakeProvider(
  id: ProviderId,
  isPaid: boolean,
  behavior: FakeBehavior,
  calls: GenerateParams[]
): AIProvider {
  return {
    id,
    displayName: id,
    isPaid,
    isConfigured: async () => true,
    testConnection: async () => ({ ok: true, message: "" }),
    listModels: async () => [],
    generate: async (params: GenerateParams): Promise<GenerateResult> => {
      calls.push(params);
      const index = calls.length;
      if (behavior.failFirst && index <= behavior.failFirst.count) {
        throw behavior.failFirst.error();
      }
      // 読める長さの申告の回
      if (params.userPrompt.includes("「はい」とだけ")) {
        const limit = behavior.declaredLimit;
        const asked = params.maxOutputTokens ?? 0;
        const isConfirm = asked < 2_000_000;
        if (limit !== undefined && (asked > limit || (isConfirm && behavior.rejectConfirm))) {
          // llm-jp の実際の文の形で、数字だけこのAIの長さにする
          throw new AIError(
            "読める長さを超えました。",
            "context_overflow",
            LLM_JP_TEXT.replaceAll("4096", String(limit))
          );
        }
        return { text: "はい", truncated: false, elapsedMs: 100 };
      }
      if (params.disableThinking && behavior.failWhenThinkingOff) {
        throw behavior.failWhenThinkingOff();
      }
      if (behavior.accuracyAnswer !== undefined && isAccuracyCall(params)) {
        return {
          text: behavior.accuracyAnswer.text,
          truncated: behavior.accuracyAnswer.truncated === true,
          elapsedMs: 1000,
        };
      }
      // 長い回は2〜4段落目、読み込ませる回は3段落目だけ、短い回は1段落目
      const body = params.userPrompt.includes(TUNING_WORK_PARAGRAPHS[1])
        ? TUNING_WORK_LONG
        : params.userPrompt.includes(TUNING_WORK_WARMUP)
          ? TUNING_WORK_WARMUP
          : TUNING_WORK_SHORT;
      const thinking =
        behavior.thinks && (!params.disableThinking || !behavior.offWorks)
          ? "考えています。".repeat(200)
          : undefined;
      const answer = '{"issues":[{"line":1,"original":"名前を読んだ","target":"読んだ","suggestion":"呼んだ","reason":"誤変換","confidence":"high"}]}';
      const elapsedMs =
        index === 1 && behavior.firstCallMs !== undefined
          ? behavior.firstCallMs
          : behavior.fixedMs + behavior.perCharMs * body.length;
      return {
        text: answer,
        ...(thinking !== undefined ? { thinking } : {}),
        usage: {
          inputTokens: 1000,
          outputTokens: answer.length + (thinking?.length ?? 0),
        },
        truncated: false,
        elapsedMs,
      };
    },
  };
}

function context(provider: AIProvider, model: string): StageContext {
  return {
    provider,
    model,
    target: {
      providerId: provider.id,
      local: provider.id === "ollama" || provider.id === "lmstudio",
    },
    signal: new AbortController().signal,
    report: () => {},
  };
}

function answerWith(answer: string | undefined): ReturnType<typeof vi.fn> {
  const showInformationMessage = vi.fn(async () => answer);
  Object.assign(window, {
    showInformationMessage,
    showWarningMessage: vi.fn(async () => undefined),
    showErrorMessage: vi.fn(async () => undefined),
  });
  return showInformationMessage;
}

beforeEach(async () => {
  confirmCalls.list = [];
  confirmCalls.answer = true;
  // 作者は何も設定に書いていない（`inspect` が値を返さない）。書いてあると
  // 読み順で設定が同梱より先に来るので、同梱と実測の比べにならない
  workspace.getConfiguration = () =>
    ({
      get: <T>(_key: string, defaultValue: T): T => defaultValue,
      inspect: () => ({}),
    }) as unknown as ReturnType<typeof workspace.getConfiguration>;
  await useMemoryTuningStore({});
});

describe("製品の誤字脱字と同じ形で送る", () => {
  test("指示・形式の強制・機能名が製品と同じ", async () => {
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "ollama",
      false,
      { thinks: false, offWorks: true, fixedMs: 1000, perCharMs: 5 },
      calls
    );
    await runTuningStages(context(provider, "gemma4:e4b"));
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      /*
        **どの段も、製品と同じく大きさで頼み方を選ぶ**（手元の、大きさの
        分からない e4b は小さい側＝P-09 1.1）。0.89.16 までは時間の段と
        思考の段が小さいモデルにも 1.2 を送っており、製品の誤字脱字と
        答えの長さの種類がずれていた
      */
      expect(call.systemPrompt).toBe(TYPO_CHECK_SYSTEM_PROMPT_SMALL);
      expect(call.jsonSchema).toBe(TYPO_CHECK_SCHEMA);
      // 関所は素通りさせない（製品と同じ検査を通す）
      expect(call.meta?.feature).toBe(TUNING_WORK_FEATURE);
      expect(call.userPrompt).toContain("誤字・脱字・変換ミス");
      // 作者の作品ではなく、同梱の文を送る
      expect(call.userPrompt).toContain("澪");
    }
  });

  test("時間の段も、20B 以上と分かっているモデルには大きいモデル向けで送る", async () => {
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "ollama",
      false,
      { thinks: false, offWorks: true, fixedMs: 1000, perCharMs: 5 },
      calls
    );
    await runTuningStages(
      { ...context(provider, "gemma4:26b"), modelInfo: { parameterSize: "25.2B", tier: "standard" } },
      plannedStages({ providerId: "ollama", local: true }).filter((stage) => stage.id === "work")
    );
    // 読み込ませる1回＋短い回＋長い回
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.systemPrompt).toBe(TYPO_CHECK_SYSTEM_PROMPT);
    }
  });

  test("時間の段は、20B 未満と分かっているモデルには小さいモデル向けで送る（クラウドでも）", async () => {
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "sakura",
      false,
      { thinks: false, offWorks: true, fixedMs: 1000, perCharMs: 5 },
      calls
    );
    await runTuningStages(
      {
        ...context(provider, "llm-jp-3.1-8x13b-instruct4"),
        modelInfo: { parameterSize: "8B", tier: "standard" },
      },
      plannedStages({ providerId: "sakura", local: false }).filter((stage) => stage.id === "work")
    );
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.systemPrompt).toBe(TYPO_CHECK_SYSTEM_PROMPT_SMALL);
    }
  });

  test("時間の段は、大きさの分からないクラウドのモデルには大きいモデル向けで送る（製品と同じ）", async () => {
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "sakura",
      false,
      { thinks: false, offWorks: true, fixedMs: 1000, perCharMs: 5 },
      calls
    );
    await runTuningStages(
      context(provider, "preview/Kimi-K2.6"),
      plannedStages({ providerId: "sakura", local: false }).filter((stage) => stage.id === "work")
    );
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.systemPrompt).toBe(TYPO_CHECK_SYSTEM_PROMPT);
    }
  });
});

describe("測った値を覚える", () => {
  test("1000字あたりの秒数と考えるモデルかは、押さなくても台帳へ入る", async () => {
    const calls: GenerateParams[] = [];
    // 1回ごとに5秒＋1字あたり10ミリ秒（＝1000字あたり10秒）
    const provider = fakeProvider(
      "ollama",
      false,
      { thinks: true, offWorks: true, fixedMs: 5000, perCharMs: 10 },
      calls
    );
    const result = await runTuningStages(context(provider, "gemma4:e4b"));

    const ledger = modelTuningRaw("ollama", "gemma4:e4b");
    expect(ledger?.workFixedSeconds).toBe(5);
    expect(ledger?.workSecondsPer1000Chars).toBe(10);
    expect(ledger?.thinkingSeen).toBe(true);
    expect(ledger?.thinkingOffWorks).toBe(true);
    expect(ledger?.thinkingOverheadTokens).toBeUndefined();
    // 待ち時間は**提案だけ**で、台帳にはまだ入っていない
    expect(ledger?.timeoutSeconds).toBeUndefined();
    expect(result.proposal.timeoutSeconds).toBe(
      recommendTimeoutFromWorkRate(
        { fixedSeconds: 5, secondsPer1000Chars: 10 },
        LOCAL_MAX_TIMEOUT_SECONDS
      )
    );
    expect(result.recorded).toBe(true);
    // 思考の見分け2回＋測る形で読み込ませる1回＋短い・長い2回＋精度1回
    expect(calls).toHaveLength(6);
  });

  test("止める指定が効かないモデルは、思考のぶんを台帳に残す", async () => {
    const provider = fakeProvider(
      "sakura",
      false,
      { thinks: true, offWorks: false, fixedMs: 3000, perCharMs: 2 },
      []
    );
    await runTuningStages(context(provider, "preview/Kimi-K2.6"));
    const ledger = modelTuningRaw("sakura", "preview/Kimi-K2.6");
    expect(ledger?.thinkingOffWorks).toBe(false);
    expect(ledger?.thinkingOverheadTokens).toBeGreaterThan(0);
  });

  test("効くと分かったら、前に残した「効かない」と思考のぶんは消える", async () => {
    await useMemoryTuningStore({
      [modelTuningKey("sakura", "preview/Qwen3.6-35B-A3B")]: {
        thinkingSeen: true,
        thinkingOffWorks: false,
        thinkingOverheadTokens: 2560,
      },
    });
    const provider = fakeProvider(
      "sakura",
      false,
      { thinks: true, offWorks: true, fixedMs: 3000, perCharMs: 2 },
      []
    );
    await runTuningStages(context(provider, "preview/Qwen3.6-35B-A3B"));
    const ledger = modelTuningRaw("sakura", "preview/Qwen3.6-35B-A3B");
    expect(ledger?.thinkingOffWorks).toBe(true);
    expect(ledger?.thinkingOverheadTokens).toBeUndefined();
  });
});

/**
 * 誤字脱字の精度の目安（設計書6.49.9。作者の承認、2026-09-25）。
 *
 * **製品と同じ道で送り、検算を通した指摘だけを、当たりと誤検出の両方で数える。**
 */
describe("誤字脱字の精度の目安", () => {
  /** 置いた誤りのうち、先頭から n 件を正しく直し、誤りでない所へ fp 件を指摘する答え */
  function answer(n: number, fp: number, ungrounded = 0): string {
    const issues = [
      ...TUNING_WORK_PLANTED_TYPOS.slice(0, n).map((typo) => ({
        line: typo.paragraph + 1,
        original: typo.target,
        target: typo.target,
        suggestion: typo.suggestion,
        reason: "誤変換",
        confidence: "high",
      })),
      ...Array.from({ length: fp }, () => ({
        line: 3,
        original: "古い海図",
        target: "古い",
        suggestion: "古びた",
        reason: "誤変換",
        confidence: "low",
      })),
      // 本文に無い引用（検算が捨てる。作者の画面に出ないので誤検出に数えない）
      ...Array.from({ length: ungrounded }, () => ({
        line: 2,
        original: "本文に無い文",
        target: "無い",
        suggestion: "ない",
        reason: "誤変換",
        confidence: "high",
      })),
    ];
    return JSON.stringify({ issues });
  }

  test("当たりと誤検出を数え、頼み方の版と一緒に台帳へ残す（押さなくても）", async () => {
    const provider = fakeProvider(
      "ollama",
      false,
      {
        thinks: false,
        offWorks: true,
        fixedMs: 1000,
        perCharMs: 1,
        accuracyAnswer: { text: answer(5, 1, 2) },
      },
      []
    );
    const result = await runTuningStages(context(provider, "gemma4:e4b"));

    const ledger = modelTuningRaw("ollama", "gemma4:e4b");
    expect(ledger?.typoAccuracyHits).toBe(5);
    expect(ledger?.typoAccuracyTotal).toBe(TUNING_WORK_PLANTED_TYPOS.length);
    // 検算が捨てた2件は数えない（作者の画面には出ない）
    expect(ledger?.typoAccuracyFalsePositives).toBe(1);
    // 手元の、大きさの分からないモデルは小さい側（製品と同じ選び分け）
    expect(ledger?.typoAccuracyPromptVersion).toBe(TYPO_CHECK_VERSION_SMALL);
    expect(ledger?.typoAccuracySmallPrompt).toBe(true);
    const text = result.summaries.join("");
    expect(text).toContain("目安");
    expect(text).toContain("誤りでない箇所への指摘は1件");
  });

  test("20B 以上と分かっているモデルには、大きいモデル向けの頼み方で測る", async () => {
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "ollama",
      false,
      { thinks: false, offWorks: true, fixedMs: 1000, perCharMs: 1 },
      calls
    );
    await runTuningStages({
      ...context(provider, "gemma4:26b"),
      modelInfo: { parameterSize: "25.2B", tier: "standard" },
    });
    const accuracy = calls.filter(isAccuracyCall);
    expect(accuracy).toHaveLength(1);
    expect(accuracy[0].systemPrompt).toBe(TYPO_CHECK_SYSTEM_PROMPT);
    expect(modelTuningRaw("ollama", "gemma4:26b")?.typoAccuracyPromptVersion).toBe(
      TYPO_CHECK_VERSION
    );
  });

  test("何も指摘しないモデルは 0件 と残る（満点にならない）", async () => {
    const provider = fakeProvider(
      "sakura",
      false,
      {
        thinks: false,
        offWorks: true,
        fixedMs: 1000,
        perCharMs: 1,
        accuracyAnswer: { text: '{"issues":[]}' },
      },
      []
    );
    await runTuningStages(context(provider, "preview/gemma-4-31B-it"));
    const ledger = modelTuningRaw("sakura", "preview/gemma-4-31B-it");
    expect(ledger?.typoAccuracyHits).toBe(0);
    expect(ledger?.typoAccuracyFalsePositives).toBe(0);
  });

  test("答えが切れた・読めなかった回は覚えない（測れなかったことを 0件 にしない）", async () => {
    for (const accuracyAnswer of [
      { text: '{"issues":[{"line":1', truncated: true },
      { text: "ここに誤りはありません。" },
    ]) {
      await useMemoryTuningStore({});
      const provider = fakeProvider(
        "sakura",
        false,
        { thinks: false, offWorks: true, fixedMs: 1000, perCharMs: 1, accuracyAnswer },
        []
      );
      const result = await runTuningStages(context(provider, "preview/Kimi-K2.6"));
      expect(modelTuningRaw("sakura", "preview/Kimi-K2.6")?.typoAccuracyHits).toBeUndefined();
      expect(result.summaries.join("")).toContain("数えられませんでした");
    }
  });
});

describe("手元のAIは、読み込みの1回を測りから外す", () => {
  test("前の段が載せていても、測る形の1回を先に入れる（読み込み直しを測りに混ぜない）", async () => {
    // 実接続（gemma4:e4b）では、思考の段の「止めない回」と文脈の長さが違い、
    // 時間の段の1回目で読み込み直しが起きて17秒かかった。その再現
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "ollama",
      false,
      { thinks: true, offWorks: true, fixedMs: 5000, perCharMs: 10 },
      calls
    );
    const original = provider.generate.bind(provider);
    provider.generate = async (params) => {
      const result = await original(params);
      // 3回目（思考の段のあと、最初の止める指定ありの回）だけ読み込み直しで遅い
      return calls.length === 3 ? { ...result, elapsedMs: 17_000 } : result;
    };
    await runTuningStages(context(provider, "gemma4:e4b"));
    const ledger = modelTuningRaw("ollama", "gemma4:e4b");
    expect(ledger?.workFixedSeconds).toBe(5);
    expect(ledger?.workSecondsPer1000Chars).toBe(10);
    // 読み込ませる回（3回目）は、測る回（4・5回目）と本文が違う
    // （同じだと読み込みの使い回しで、測る回の時間から読み込みが消える）
    expect(calls[2].userPrompt).not.toBe(calls[3].userPrompt);
    expect(calls[2].userPrompt).not.toBe(calls[4].userPrompt);
  });

  test("クラウドには読み込みの1回を入れない（回数を増やさない）", async () => {
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "sakura",
      false,
      { thinks: false, offWorks: true, fixedMs: 3000, perCharMs: 2 },
      calls
    );
    await runTuningStages(context(provider, "preview/gemma-4-31B-it"));
    const typoCalls = calls.filter((call) => call.userPrompt.includes("誤字・脱字"));
    // 思考の見分け2回＋短い・長い2回＋精度1回
    expect(typoCalls).toHaveLength(5);
  });

  test("前の段が失敗して載っていなければ、時間の段が1回読み込ませてから測る", async () => {
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "ollama",
      false,
      {
        thinks: false,
        offWorks: true,
        fixedMs: 5000,
        perCharMs: 10,
        // 思考の見分けの2回が失敗（続けられる失敗）
        failFirst: {
          count: 2,
          error: () => new AIError("形式が不正です", "bad_response"),
        },
      },
      calls
    );
    // 3回目（＝時間の段の読み込み）だけ60秒かかる
    const slowFirst = provider.generate.bind(provider);
    let seen = 0;
    provider.generate = async (params) => {
      const result = await slowFirst(params);
      seen += 1;
      return seen === 1 ? { ...result, elapsedMs: 60_000 } : result;
    };

    await runTuningStages(context(provider, "gemma4:26b"));
    // 思考2（失敗）＋読み込み1＋短い・長い2＋精度1
    expect(calls).toHaveLength(6);
    const ledger = modelTuningRaw("ollama", "gemma4:26b");
    // 読み込みの60秒は混ざっていない
    expect(ledger?.workFixedSeconds).toBe(5);
    expect(ledger?.workSecondsPer1000Chars).toBe(10);
  });
});

describe("測ったときに載っていたモデルの印（Ollama）", () => {
  test("ほかのモデルが居たら印を付けて言う。下ろしはしない", async () => {
    const provider = fakeProvider(
      "ollama",
      false,
      { thinks: false, offWorks: true, fixedMs: 5000, perCharMs: 10 },
      []
    );
    const result = await runTuningStages({
      ...context(provider, "gemma4:12b"),
      readLoadedModels: async () => [
        // 測るモデルは GPU に入りきらず、CPU と分けて載っていた
        { name: "gemma4:12b", sizeBytes: 9_000_000_000, sizeVramBytes: 7_000_000_000 },
        // 前に使ったモデルが居残っていた
        { name: "gemma4:26b", sizeBytes: 1_200_000_000, sizeVramBytes: 900_000_000 },
      ],
    });
    const ledger = modelTuningRaw("ollama", "gemma4:12b");
    expect(ledger?.workOtherModelsLoaded).toBe(true);
    expect(ledger?.workSplitAcrossCpu).toBe(true);
    const text = result.summaries.join("");
    expect(text).toContain("gemma4:26b");
    expect(text).toContain("長めに");
    expect(text).toContain("解放していません");
    expect(text).toContain("CPU");
  });

  test("測るモデルだけが GPU に全部載っていれば、印は false（前の印は残さない）", async () => {
    await useMemoryTuningStore({
      [modelTuningKey("ollama", "gemma4:12b")]: {
        workOtherModelsLoaded: true,
        workSplitAcrossCpu: true,
      },
    });
    const provider = fakeProvider(
      "ollama",
      false,
      { thinks: false, offWorks: true, fixedMs: 5000, perCharMs: 10 },
      []
    );
    const result = await runTuningStages({
      ...context(provider, "gemma4:12b"),
      readLoadedModels: async () => [
        { name: "gemma4:12b", sizeBytes: 7_000_000_000, sizeVramBytes: 7_000_000_000 },
      ],
    });
    const ledger = modelTuningRaw("ollama", "gemma4:12b");
    expect(ledger?.workOtherModelsLoaded).toBe(false);
    expect(ledger?.workSplitAcrossCpu).toBe(false);
    expect(result.summaries.join("")).not.toContain("ほかのモデル");
  });

  test("見られなければ印を付けない（前の印も消す）", async () => {
    await useMemoryTuningStore({
      [modelTuningKey("ollama", "gemma4:12b")]: { workOtherModelsLoaded: true },
    });
    const provider = fakeProvider(
      "ollama",
      false,
      { thinks: false, offWorks: true, fixedMs: 5000, perCharMs: 10 },
      []
    );
    await runTuningStages({
      ...context(provider, "gemma4:12b"),
      readLoadedModels: async () => undefined,
    });
    expect(modelTuningRaw("ollama", "gemma4:12b")?.workOtherModelsLoaded).toBeUndefined();
  });
});

describe("失敗から学習しない（規則5）", () => {
  test("止める指定を送った回が失敗しても、「効かない」とは書かない", async () => {
    const provider = fakeProvider(
      "sakura",
      false,
      {
        thinks: true,
        offWorks: true,
        fixedMs: 3000,
        perCharMs: 2,
        failWhenThinkingOff: () => new AIError("400", "bad_response"),
      },
      []
    );
    await runTuningStages(context(provider, "preview/Qwen3.6-35B-A3B"));
    const ledger = modelTuningRaw("sakura", "preview/Qwen3.6-35B-A3B");
    expect(ledger?.thinkingSeen).toBe(true);
    expect(ledger?.thinkingOffWorks).toBeUndefined();
  });

  test("鍵が効かないような失敗では、残りの段を試さない", async () => {
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "sakura",
      true,
      {
        thinks: false,
        offWorks: true,
        fixedMs: 3000,
        perCharMs: 2,
        failFirst: {
          count: 99,
          error: () => new AIError("鍵が違います", "authentication_failed"),
        },
      },
      calls
    );
    const result = await runTuningStages(context(provider, "gpt-oss-120b"));
    expect(calls).toHaveLength(1);
    expect(result.fatal?.kind).toBe("authentication_failed");
    expect(modelTuningRaw("sakura", "gpt-oss-120b")).toBeUndefined();
  });
});

describe("壊れた台帳は直さない（規則2）", () => {
  test("書き込みを断られたら「記録できません」と言い、ファイルに触らない", async () => {
    await useBrokenTuningStore();
    const provider = fakeProvider(
      "ollama",
      false,
      { thinks: false, offWorks: true, fixedMs: 5000, perCharMs: 10 },
      []
    );
    const result = await runTuningStages(context(provider, "gemma4:e4b"));
    expect(result.recorded).toBe(false);
    expect(result.summaries.join("")).toContain("記録できませんでした");
    // 壊れた上から書くと、作者の実測がその場で消える
    expect(tuningWrites).toHaveLength(0);
  });
});

describe("読める長さを、断られた文から覚える", () => {
  test("有料AIでは測る前に回数を示し、反映を押すと読める長さと待ち時間が入る", async () => {
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "sakura",
      true,
      {
        thinks: false,
        offWorks: true,
        fixedMs: 3000,
        perCharMs: 2,
        declaredLimit: 4096,
      },
      calls
    );
    answerWith("設定に反映");
    await runWorkTuning(provider, "llm-jp-test");

    // 測る前に、回数の合計と内訳を示した
    const target = { providerId: "sakura", local: false };
    expect(confirmCalls.list).toHaveLength(1);
    expect(confirmCalls.list[0].calls).toBe(plannedCallCount(target));
    // 回数の合計は窓の3行目（calls）、段ごとの内訳は［詳しく］に入る
    expect((confirmCalls.list[0].more ?? []).join("\n")).toContain(
      `合わせて最大 ${plannedCallCount(target)} 回`
    );
    expect(plannedStages(target).map((stage) => stage.id)).toContain("declaredLimit");
    // 実際の回数は見せた数を超えない
    expect(calls.length).toBeLessThanOrEqual(plannedCallCount(target));

    const ledger = modelTuningRaw("sakura", "llm-jp-test");
    expect(ledger?.contextWindow).toBe(4096);
    expect(ledger?.contextDeclared).toContain("4096");
    expect(ledger?.timeoutSeconds).toBeGreaterThanOrEqual(180);
    // 断らせる回は関所を素通りし、確かめの回は読んだ長さに収まる上限で送った
    const declaredCalls = calls.filter((call) => call.userPrompt.includes("「はい」とだけ"));
    expect(declaredCalls).toHaveLength(2);
    expect(declaredCalls[1].maxOutputTokens).toBeLessThan(4096);
  });

  test("有料AIで確認を断れば、1回も送らない", async () => {
    confirmCalls.answer = false;
    const calls: GenerateParams[] = [];
    const provider = fakeProvider(
      "sakura",
      true,
      { thinks: false, offWorks: true, fixedMs: 3000, perCharMs: 2 },
      calls
    );
    answerWith(undefined);
    await runWorkTuning(provider, "gpt-oss-120b");
    expect(calls).toHaveLength(0);
  });

  test("反映を押さなければ、待ち時間も読める長さも入らない", async () => {
    const provider = fakeProvider(
      "sakura",
      true,
      { thinks: false, offWorks: true, fixedMs: 3000, perCharMs: 2, declaredLimit: 4096 },
      []
    );
    answerWith("そのままにする");
    await runWorkTuning(provider, "llm-jp-test");
    const ledger = modelTuningRaw("sakura", "llm-jp-test");
    expect(ledger?.contextWindow).toBeUndefined();
    expect(ledger?.timeoutSeconds).toBeUndefined();
    // 参考値（1000字あたり）は押さなくても入っている
    expect(ledger?.workSecondsPer1000Chars).toBeGreaterThan(0);
  });

  test("収まるはずの要求まで断られたら、読んだ長さを覚えない", async () => {
    const provider = fakeProvider(
      "sakura",
      true,
      {
        thinks: false,
        offWorks: true,
        fixedMs: 3000,
        perCharMs: 2,
        declaredLimit: 4096,
        rejectConfirm: true,
      },
      []
    );
    const showInformationMessage = answerWith("設定に反映");
    await runWorkTuning(provider, "llm-jp-test");
    expect(modelTuningRaw("sakura", "llm-jp-test")?.contextWindow).toBeUndefined();
    const shown = showInformationMessage.mock.calls.map((call) => String(call[0])).join("\n");
    expect(shown).toContain("記録しません");
  });

  test("同梱の初期値より、作者の機械で確かめた値が勝つ", async () => {
    // gpt-oss-120b の同梱は 138,597トークン。サーバーが 131,072 と述べた
    const provider = fakeProvider(
      "sakura",
      true,
      { thinks: false, offWorks: true, fixedMs: 3000, perCharMs: 2, declaredLimit: 131072 },
      []
    );
    expect(resolveContextWindow("sakura", "gpt-oss-120b", SAKURA_CONTEXT_WINDOW)).toBe(
      138597
    );
    answerWith("設定に反映");
    await runWorkTuning(provider, "gpt-oss-120b");
    expect(resolveContextWindow("sakura", "gpt-oss-120b", SAKURA_CONTEXT_WINDOW)).toBe(
      131072
    );
  });
});
