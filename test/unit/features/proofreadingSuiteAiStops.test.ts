import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, window } from "../support/vscodeStub";
import type { WorkEntry } from "../../../src/models/types";
import {
  offerSkippedSuiteRerun,
  runProofreadingSuite,
  type SuiteAiDeps,
} from "../../../src/features/proofreadingSuite";
import {
  callWithRateLimitWait,
  newRateLimitRetryState,
} from "../../../src/features/rateLimitRetry";
import {
  reportAiCallFailure,
  reportStepStopped,
} from "../../../src/core/suiteAiSignals";
import {
  AI_GRAY_HINTS,
  grayReasonOfFailure,
} from "../../../src/core/aiReachability";
import { AIError, isFatalProviderFailure } from "../../../src/ai/types";

/**
 * 校正のまとめ実行で、残高切れ・回数の上限・モデルを読み込めないで機能が止まったとき
 * （設計書6.120.7）。
 *
 * 1.14.2 までは鍵の失敗だけを拾っており、残高切れで誤字脱字が途中で止まっても、
 * まとめは「誤字脱字◯件」と走り切ったように並んだ。拾うのは送信の口ではなく
 * **機能が止めると決めた所**（`reportStepStopped`）——回数の上限は待って通る
 * ことがあり、送信の口ではあきらめたかどうかが分からないため。
 *
 * 機能の代役は、実物（`checkTypos.ts` など）と同じ形にする：本物の
 * `callWithRateLimitWait` で送り、投げられたら `isFatalProviderFailure` の種別で
 * 止めると決めて `reportStepStopped` を呼ぶ。
 */

const work: WorkEntry = {
  id: "w1",
  title: "試しの作品",
  folderPath: "C:/works/試しの作品",
  registeredAt: "2026-09-05T00:00:00.000Z",
};

let calls: string[] = [];
let announced: string[] = [];
let warned: string[] = [];
let warnButtons: string[][] = [];
let remaining: Record<string, number> = {};
let commandBehavior: Record<string, () => Promise<unknown>> = {};
/** 選ぶ画面で選ぶ機能 */
let selection: string[] = ["typos"];

const stub = window as unknown as Record<string, unknown>;
const originalWithProgress = stub.withProgress;
const originalShowQuickPick = stub.showQuickPick;
const originalInfo = stub.showInformationMessage;
const originalWarning = stub.showWarningMessage;

function titleOf(item: unknown): string {
  return typeof item === "string" ? item : String((item as { title?: unknown }).title);
}

function fakeAi(): SuiteAiDeps & { fixed: string[]; checks: number } {
  const ai: SuiteAiDeps & { fixed: string[]; checks: number } = {
    fixed: [],
    checks: 0,
    check: async () => {
      ai.checks += 1;
      return [];
    },
    fix: async (reason) => void ai.fixed.push(reason),
    stepScope: (check) =>
      check.usesAI
        ? {
            features: [check.id === "typos" ? "typo" : check.id],
            providerIds: ["claude"],
            aiName: "Claude",
          }
        : { features: [], providerIds: [] },
  };
  return ai;
}

async function run(
  ai: SuiteAiDeps | undefined,
  extra: { rerun?: (ids: readonly string[]) => Promise<void> } = {}
): Promise<void> {
  await runProofreadingSuite(work, {
    memento: {
      // 前回の選択：誤字脱字だけ
      get: <T,>(_key: string, defaultValue: T): T => defaultValue,
      update: async () => undefined,
    },
    remainingIn: (category) => remaining[category] ?? 0,
    estimate: async () => ({
      totalChars: 41000,
      chunkCount: 12,
      providerNames: ["Claude"],
      isPaid: true,
    }),
    ai,
    rerun: extra.rerun as never,
  });
}

beforeEach(() => {
  calls = [];
  announced = [];
  warned = [];
  warnButtons = [];
  remaining = {};
  commandBehavior = {};
  selection = ["typos"];

  stub.withProgress = async (
    _options: unknown,
    task: (progress: unknown, token: unknown) => Promise<unknown>
  ) => task({ report: () => undefined }, undefined);
  stub.showQuickPick = async (items: { id: string }[]) =>
    items.filter((item) => selection.includes(item.id));
  const isModal = (options: unknown): boolean =>
    options !== null && typeof options === "object" && "modal" in (options as object);
  const confirm = (rest: unknown[]): unknown =>
    rest.slice(1).find((item) => titleOf(item) === "実行");
  stub.showInformationMessage = async (message: string, ...rest: unknown[]) => {
    if (isModal(rest[0])) return confirm(rest);
    announced.push(message);
    return undefined;
  };
  stub.showWarningMessage = async (message: string, ...rest: unknown[]) => {
    if (isModal(rest[0])) return confirm(rest);
    warned.push(message);
    warnButtons.push(rest.map(titleOf));
    return undefined;
  };

  Object.assign(commands, {
    executeCommand: async (command: string) => {
      calls.push(command);
      return commandBehavior[command]?.();
    },
  });
});

afterEach(() => {
  stub.withProgress = originalWithProgress;
  stub.showQuickPick = originalShowQuickPick;
  stub.showInformationMessage = originalInfo;
  stub.showWarningMessage = originalWarning;
});

function summary(): string {
  return [...announced, ...warned].join("\n");
}

/**
 * 機能の代役。実物と同じく、本物の `callWithRateLimitWait` で送り、投げられたら
 * 止めると決めた所で `reportStepStopped` を呼ぶ。待ちは即座に済ませる
 */
function sendLikeFeature(
  feature: string,
  state = newRateLimitRetryState()
): (call: () => Promise<string>) => Promise<string | undefined> {
  return async (call) => {
    try {
      return await callWithRateLimitWait(call, state, { sleep: async () => true });
    } catch (error) {
      if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
        reportStepStopped(feature, error, "Claude");
      }
      return undefined;
    }
  };
}

const rateLimited = (retryAfterMs?: number): AIError =>
  new AIError("回数の上限です", "rate_limited", undefined, retryAfterMs);

describe("回数の上限", () => {
  test("待って通った 429 は止まった扱いにしない", async () => {
    remaining = { 誤字脱字: 2 };
    commandBehavior["novelai.checkTypos"] = async () => {
      const send = sendLikeFeature("typo");
      let tries = 0;
      await send(async () => {
        tries += 1;
        if (tries === 1) throw rateLimited(10);
        return "ok";
      });
      return undefined;
    };

    await run(fakeAi());

    expect(summary()).toContain("誤字脱字2件");
    expect(summary()).not.toContain("止まりました");
    expect(summary()).not.toContain("実行しませんでした");
  });

  test("待ち時間の示されない 429 で機能が止めたら止まった扱い。ボタンは出さない", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      await sendLikeFeature("typo")(async () => {
        throw rateLimited();
      });
      return undefined;
    };

    await run(fakeAi(), { rerun: async () => undefined });

    expect(summary()).toContain(
      "誤字脱字は実行しませんでした（Claude の回数の上限に達したため）"
    );
    // 次の一手は種別から（recoveryForAIError の文）
    expect(summary()).toContain("しばらく待ってから");
    expect(summary()).not.toContain("誤字脱字0件");
    expect(warnButtons).toEqual([[]]);
  });

  test("同時に送った片方があきらめ、もう片方があとで通っても、止まった扱いのまま", async () => {
    remaining = { 誤字脱字: 4 };
    commandBehavior["novelai.checkTypos"] = async () => {
      const send = sendLikeFeature("typo");
      let release: (() => void) | undefined;
      const late = new Promise<void>((resolve) => (release = resolve));
      await Promise.all([
        send(async () => {
          await late;
          return "ok";
        }),
        send(async () => {
          // こちらがあきらめてから、もう片方が通る
          setTimeout(() => release?.(), 0);
          throw rateLimited();
        }),
      ]);
      return undefined;
    };

    await run(fakeAi());

    expect(summary()).toContain(
      "誤字脱字は途中で止まりました（Claude の回数の上限に達したため）。ここまでの指摘 4件"
    );
    expect(summary()).not.toContain("誤字脱字4件");
  });

  test("範囲の外（割り込み）の 429 では段を止まった扱いにしない", async () => {
    remaining = { 誤字脱字: 1 };
    commandBehavior["novelai.checkTypos"] = async () => {
      // 段の最中に、相談（別の機能の割り当て）が回数の上限で止まった
      reportStepStopped("chat", rateLimited(), "Claude");
      // 送信の口は鍵の失敗しか拾わない（同じプロバイダでも）
      reportAiCallFailure("claude", "rate_limited", "Claude");
      return undefined;
    };

    await run(fakeAi());

    expect(summary()).toContain("誤字脱字1件");
    expect(summary()).not.toContain("止まりました");
  });
});

describe("残高切れ・モデルを読み込めない", () => {
  test("数チャンク通ったあとの残高切れは「途中で止まりました…ここまでの指摘 N件」", async () => {
    remaining = { 誤字脱字: 3 };
    commandBehavior["novelai.checkTypos"] = async () => {
      const send = sendLikeFeature("typo");
      await send(async () => "ok");
      await send(async () => "ok");
      await send(async () => {
        throw new AIError("残高が足りません", "insufficient_credit");
      });
      return undefined;
    };

    await run(fakeAi(), { rerun: async () => undefined });

    expect(summary()).toContain(
      "誤字脱字は途中で止まりました（Claude の残高が足りないため）。ここまでの指摘 3件"
    );
    expect(summary()).toContain("請求画面");
    expect(summary()).toContain("提案パネルで確認できます");
    expect(summary()).not.toContain("手を付ける指摘は残っていません");
    // 残高切れだけの回は、終わりの知らせにボタンを出さない
    expect(warnButtons).toEqual([[]]);
  });

  test("モデルを読み込めずに止まったら、そう言う", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      await sendLikeFeature("typo")(async () => {
        throw new AIError("載りません", "model_load_failed");
      });
      return undefined;
    };

    await run(fakeAi());

    expect(summary()).toContain(
      "誤字脱字は実行しませんでした（Claude のモデルを読み込めなかったため）"
    );
  });

  test("時間切れ1つでは今までどおり（止まった扱いにしない）", async () => {
    remaining = { 誤字脱字: 1 };
    commandBehavior["novelai.checkTypos"] = async () => {
      reportStepStopped("typo", new AIError("時間切れ", "timeout"), "Claude");
      return undefined;
    };

    await run(fakeAi());

    expect(summary()).toContain("誤字脱字1件");
    expect(summary()).not.toContain("止まりました");
  });

  test("残高切れで止まった段は、鍵を登録し直したあとの問いの覚えに入れない", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      reportStepStopped("typo", new AIError("残高", "insufficient_credit"), "Claude");
      return undefined;
    };
    const ai = fakeAi();
    await run(ai);
    const checksBefore = ai.checks;

    const reran: unknown[] = [];
    await offerSkippedSuiteRerun(ai, async (...args) => void reran.push(args));

    expect(reran).toEqual([]);
    // 覚えが無いので、確かめ直しもしない
    expect(ai.checks).toBe(checksBefore);
  });
});

describe("止まったあとの中止", () => {
  test("止まった段のあとで作者が中止したら、残りの機能は走らせない", async () => {
    selection = ["typos", "proofread"];
    remaining = { 誤字脱字: 2 };
    commandBehavior["novelai.checkTypos"] = async () => {
      reportStepStopped("typo", new AIError("残高", "insufficient_credit"), "Claude");
      return { kind: "cancelled" };
    };

    await run(fakeAi());

    expect(calls).toEqual(["novelai.checkTypos"]);
    expect(summary()).toContain(
      "誤字脱字は途中で止まりました（Claude の残高が足りないため）。ここまでの指摘 2件"
    );
    expect(summary()).toContain("推敲");
  });
});

describe("重なり", () => {
  test("同じ段に残高切れと鍵の失敗が届いたら、鍵を優先して出す（ボタンも鍵のもの）", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      reportStepStopped("typo", new AIError("残高", "insufficient_credit"), "Claude");
      reportAiCallFailure("claude", "authentication_failed", "Claude");
      return undefined;
    };

    await run(fakeAi(), { rerun: async () => undefined });

    expect(summary()).toContain("誤字脱字は途中で止まりました（Claude の鍵が使えないため）");
    expect(summary()).not.toContain("残高");
    expect(warnButtons).toEqual([["鍵を直して、実行しなかった分だけ実行"]]);
  });

  test("鍵の失敗のあとに残高切れが届いても、鍵のまま", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      reportAiCallFailure("claude", "authentication_failed", "Claude");
      reportStepStopped("typo", new AIError("残高", "insufficient_credit"), "Claude");
      return undefined;
    };

    await run(fakeAi());

    expect(summary()).toContain("（Claude の鍵が使えないため）");
    expect(summary()).not.toContain("残高");
  });
});

describe("メニューの灰色の理由は変えない", () => {
  test("灰色の理由は3つのまま。残高切れ・回数の上限・読み込めないは灰色にしない", () => {
    expect(Object.keys(AI_GRAY_HINTS).sort()).toEqual(
      ["keyRejected", "unreachable", "unset"].sort()
    );
    for (const kind of ["insufficient_credit", "rate_limited", "model_load_failed"]) {
      expect(grayReasonOfFailure({ kind })).toBeUndefined();
    }
  });
});
