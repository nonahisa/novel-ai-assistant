import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { commands, window } from "../support/vscodeStub";
import type { WorkEntry } from "../../../src/models/types";
import { FINISH_STEPS, type FinishStepId } from "../../../src/core/finishNewWork";
import { passAiGate } from "../../../src/features/aiReachabilityWatch";
import {
  AiReachabilityStore,
  aiGrayReasonFor,
} from "../../../src/core/aiReachability";
import { reportAiCallFailure, reportStepStopped } from "../../../src/core/suiteAiSignals";
import type { AIRegistry } from "../../../src/ai/registry";
import { AIError, type AIProvider } from "../../../src/ai/types";

/**
 * 支援機能全工程実行で、AI の鍵が使えなかったとき（設計書6.120.7。校正のまとめ
 * 実行で直したこと（1.12.1）を全工程実行にも入れる）。
 *
 * 1.14.0 までは、段の入口の関所・実行前の確認が右下に知らせを出して答えを待ち、
 * 閉じると命令の包みが何も返さず（＝走り切った扱い）、結果の紙には提案パネルの
 * 残りが「できました（指摘 ◯件）」と並んだ。**作者にはその段が動いたように見えた。**
 *
 * 見るのは：始める前に分かったとき・段の入口の関所で分かったとき・送ってから
 * 鍵を断られたとき。どれも**結果の紙に走らなかった段と理由が並び、残りの段は
 * 走る**こと。
 */

const state = vi.hoisted(() => ({
  present: [] as string[],
  report: "",
}));

vi.mock("../../../src/views/progress", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withProgress: async (
    _title: string,
    task: (progress: { report: (value: unknown) => void }) => Promise<unknown>
  ) => await task({ report: () => undefined }),
}));

vi.mock("../../../src/views/openDocument", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openGeneratedMarkdown: async (_kind: string, content: string) => {
    state.report = content;
  },
}));

vi.mock("../../../src/features/prerequisiteGate", () => ({
  collectPresentPrerequisites: async () => new Set(state.present),
}));

const finish = await import("../../../src/features/finishNewWork");
const { offerSkippedSuiteRerun } = await import("../../../src/features/proofreadingSuite");

const work: WorkEntry = {
  id: "w1",
  title: "試しの作品",
  folderPath: "C:/works/試しの作品",
  registeredAt: "2026-09-05T00:00:00.000Z",
};

interface Block {
  readonly id: FinishStepId;
  readonly reason: "keyRejected" | "unreachable" | "unset";
  readonly aiName?: string;
}

/** 全工程実行が AI の登録簿に頼む所の代役（`suiteAiDeps` と同じ形） */
interface FakeAi {
  check(items: readonly { readonly id: FinishStepId }[]): Promise<readonly Block[]>;
  fix(reason: string): Promise<void>;
  stepScope(item: { readonly id: FinishStepId }): {
    readonly features: readonly string[];
    readonly providerIds: readonly string[];
    readonly aiName?: string;
  };
  readonly fixed: string[];
}

/** 機能の割り当て（段の範囲）。表記ゆれだけが AI を使わない */
const FEATURE_OF: Partial<Record<FinishStepId, string>> = {
  settings: "extract",
  synopsis: "generate",
  plot: "generate",
  blurb: "generate",
  catchphrase: "generate",
  typos: "typo",
  proofread: "proofread",
  opening: "generate",
  deviations: "deviation",
  contradictions: "contradiction",
  foreshadows: "foreshadow",
  chapters: "generate",
};

function fakeAi(blocks: Block[], afterFix: Block[] = blocks): FakeAi {
  let current = blocks;
  const fixed: string[] = [];
  return {
    fixed,
    check: async (items) =>
      current.filter((block) => items.some((item) => item.id === block.id)),
    fix: async (reason) => {
      fixed.push(reason);
      current = afterFix;
    },
    stepScope: (item) => {
      const feature = FEATURE_OF[item.id];
      return feature
        ? { features: [feature], providerIds: ["claude"], aiName: "Claude" }
        : { features: [], providerIds: [] };
    },
  };
}

let calls: string[] = [];
let warned: string[] = [];
let warnButtons: string[][] = [];
let confirmed: string[] = [];
let confirmButtons: string[][] = [];
let confirmAnswers: string[] = [];
let commandBehavior: Record<string, () => Promise<unknown>> = {};

const stub = window as unknown as Record<string, unknown>;
const originalInfo = stub.showInformationMessage;
const originalWarning = stub.showWarningMessage;

function titleOf(item: unknown): string {
  return typeof item === "string" ? item : String((item as { title?: unknown }).title);
}

beforeEach(() => {
  state.present = [];
  state.report = "";
  calls = [];
  warned = [];
  warnButtons = [];
  confirmed = [];
  confirmButtons = [];
  confirmAnswers = [];
  commandBehavior = {};

  const isModal = (options: unknown): boolean =>
    options !== null && typeof options === "object" && "modal" in (options as object);
  const answer = (message: string, rest: unknown[]): unknown => {
    const detail = (rest[0] as { detail?: string }).detail ?? "";
    confirmed.push(`${message}\n${detail}`);
    const items = rest.slice(1);
    confirmButtons.push(items.map(titleOf));
    // 尽きたら「実行」（ふだんの確認を押した体）
    const want = confirmAnswers.shift() ?? "実行";
    return items.find((item) => titleOf(item) === want);
  };
  stub.showInformationMessage = async (message: string, ...rest: unknown[]) =>
    isModal(rest[0]) ? answer(message, rest) : undefined;
  stub.showWarningMessage = async (message: string, ...rest: unknown[]) => {
    if (isModal(rest[0])) return answer(message, rest);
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
  stub.showInformationMessage = originalInfo;
  stub.showWarningMessage = originalWarning;
});

async function run(
  ai: FakeAi | undefined,
  extra: {
    remaining?: Record<string, number>;
    rerun?: (ids: readonly string[]) => Promise<void>;
    retryIds?: readonly string[];
  } = {}
): Promise<void> {
  await finish.runFinishNewWork(work, {
    remainingIn: (category: string) => extra.remaining?.[category] ?? 0,
    ai: ai as never,
    rerun: extra.rerun as never,
    retryIds: extra.retryIds as never,
  } as Parameters<typeof finish.runFinishNewWork>[1]);
}

/** 関所が見る登録簿の代役。鍵は断られる */
function keyRejectedRegistry(): AIRegistry {
  const reachability = new AiReachabilityStore();
  const provider = {
    id: "claude",
    displayName: "Claude",
    isPaid: true,
    isConfigured: async () => true,
    testConnection: async () => ({
      ok: false,
      kind: "authentication_failed",
      message: "鍵が正しくありません",
    }),
    listModels: async () => [],
    generate: async () => {
      throw new Error("確かめで文章を送ってはいけない");
    },
  } as unknown as AIProvider;
  const resolve = () => ({ provider, model: "m1" });
  return {
    reachability,
    resolve,
    grayReasonOf: () => aiGrayReasonFor(resolve(), reachability.outcomeOf("claude")),
  } as unknown as AIRegistry;
}

/** 命令の包みと同じ形：関所が false なら何も返さない */
function gatedBy(registry: AIRegistry, feature: "typo" | "extract"): () => Promise<unknown> {
  return async () => {
    await registry.reachability.check("claude", async () => ({
      ok: false,
      reason: "keyRejected",
    }));
    await passAiGate(registry, [feature]);
    return undefined;
  };
}

describe("段の入口の関所で、鍵が使えないと分かったとき", () => {
  test("知らせを出して待たず、紙に「走りませんでした」と並べ、件数を出さない。残りは走らせる", async () => {
    const registry = keyRejectedRegistry();
    commandBehavior["novelai.checkTypos"] = gatedBy(registry, "typo");

    await run(fakeAi([]), { remaining: { 誤字脱字: 5, 推敲: 2 } });

    expect(warned.filter((message) => message.includes("鍵が使えません"))).toEqual([]);
    expect(calls).toEqual(FINISH_STEPS.map((step) => step.command));
    expect(state.report).toContain("| 誤字脱字 | 走りませんでした（Claude の鍵が使えないため） |");
    expect(state.report).not.toContain("| 誤字脱字 | できました");
    expect(state.report).toContain("| 推敲 | できました（指摘 2件） |");
  });

  test("止まった段が取りやめ（cancelled）を返しても、全工程を止めない", async () => {
    // 資料の段は、実行前の確認で止まると「取りやめ」を返す
    const registry = keyRejectedRegistry();
    commandBehavior["novelai.extractSettings"] = async () => {
      await gatedBy(registry, "extract")();
      return { kind: "cancelled" };
    };

    await run(fakeAi([]));

    expect(calls).toEqual(FINISH_STEPS.map((step) => step.command));
    expect(state.report).toContain("| 一括抽出 | 走りませんでした（Claude の鍵が使えないため） |");
    expect(state.report).not.toContain("途中で中止したため");
  });
});

describe("送ってから鍵を断られたとき", () => {
  test("紙に「途中で止まりました」と並べ、件数を出さない", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      reportAiCallFailure("claude", "authentication_failed", "Claude");
      return undefined;
    };

    await run(fakeAi([]), { remaining: { 誤字脱字: 4 } });

    expect(state.report).toContain("| 誤字脱字 | 途中で止まりました（Claude の鍵が使えないため） |");
    expect(state.report).not.toContain("指摘 4件");
  });

  test("時間切れ1つでは段ごと止まったと言わない（種別だけで決める）", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      reportAiCallFailure("claude", "timeout", "Claude");
      return undefined;
    };

    await run(fakeAi([]), { remaining: { 誤字脱字: 1 } });

    expect(state.report).toContain("| 誤字脱字 | できました（指摘 1件） |");
    expect(state.report).not.toContain("止まりました");
  });
});

describe("始める前に、鍵が使えないと分かったとき", () => {
  test("確認の窓に「走りません」と出し、［使える分だけ走らせる］なら鍵の要る段を走らせない", async () => {
    const ai = fakeAi([
      { id: "typos", reason: "keyRejected", aiName: "Claude" },
      { id: "proofread", reason: "keyRejected", aiName: "Claude" },
    ]);
    confirmAnswers = ["使える分だけ走らせる"];

    await run(ai, { remaining: { 誤字脱字: 3 } });

    expect(confirmed[0]).toContain("誤字脱字・推敲は Claude の鍵が使えないので走りません。");
    expect(confirmButtons[0]).toEqual(["鍵を直す", "使える分だけ走らせる", "やめる"]);
    expect(calls).not.toContain("novelai.checkTypos");
    expect(calls).not.toContain("novelai.checkProofread");
    expect(calls).toContain("novelai.checkNotation");
    expect(state.report).toContain("| 誤字脱字 | 走りませんでした（Claude の鍵が使えないため） |");
    expect(state.report).not.toContain("指摘 3件");
  });

  test("［やめる］なら1段も走らせない", async () => {
    confirmAnswers = ["やめる"];

    await run(fakeAi([{ id: "typos", reason: "keyRejected", aiName: "Claude" }]));

    expect(calls).toEqual([]);
  });

  test("［鍵を直す］で直れば、ふだんの確認を経て全部を走らせる", async () => {
    const ai = fakeAi([{ id: "typos", reason: "keyRejected", aiName: "Claude" }], []);
    confirmAnswers = ["鍵を直す", "実行"];

    await run(ai);

    expect(ai.fixed).toEqual(["keyRejected"]);
    expect(confirmed).toHaveLength(2);
    expect(confirmed[1]).not.toContain("鍵が使えないので");
    expect(calls).toEqual(FINISH_STEPS.map((step) => step.command));
  });
});

describe("終わりのまとめ", () => {
  test("走らなかった段があれば警告の知らせに理由と［鍵を直して、走らなかった分だけ走らせる］を出す", async () => {
    const ai = fakeAi([{ id: "typos", reason: "keyRejected", aiName: "Claude" }]);
    confirmAnswers = ["使える分だけ走らせる"];
    const reran: (readonly string[])[] = [];
    let pick: ((value: unknown) => void) | undefined;
    stub.showWarningMessage = (message: string, ...rest: unknown[]) => {
      warned.push(message);
      warnButtons.push(rest.map(titleOf));
      return new Promise((resolve) => (pick = resolve));
    };

    await run(ai, { rerun: async (ids) => void reran.push(ids) });

    expect(warned[0]).toContain("誤字脱字は走りませんでした（Claude の鍵が使えないため）");
    expect(warnButtons[0]).toEqual(["鍵を直して、走らなかった分だけ走らせる"]);
    pick?.("鍵を直して、走らなかった分だけ走らせる");
    await vi.waitFor(() => expect(reran).toEqual([["typos"]]));
    expect(ai.fixed).toEqual(["keyRejected"]);
  });

  test("走らせ直しは「さっき走らなかった…を走らせますか」と訊き、その段だけを走らせる", async () => {
    await run(fakeAi([]), { retryIds: ["typos", "settings"] });

    expect(confirmed[0]).toContain("さっき走らなかった一括抽出・誤字脱字を走らせますか。");
    expect(calls).toEqual(["novelai.extractSettings", "novelai.checkTypos"]);
  });

  test("鍵を登録し直したら一度だけ訊く。覚えは校正のまとめ実行と1つで、窓を2つ出さない", async () => {
    const ai = fakeAi([{ id: "typos", reason: "keyRejected", aiName: "Claude" }]);
    confirmAnswers = ["使える分だけ走らせる"];
    await run(ai);

    const reran: { work: WorkEntry; ids: readonly string[] }[] = [];
    const suiteReran: unknown[] = [];
    // まだ鍵が通らない：訊かない
    await finish.offerSkippedFinishRerun(ai as never, async (target, ids) =>
      void reran.push({ work: target, ids })
    );
    expect(reran).toEqual([]);

    // 通るようになった：全工程実行のほうだけ、1回だけ
    (ai as { check: FakeAi["check"] }).check = async () => [];
    await offerSkippedSuiteRerun(ai as never, async (...args) => void suiteReran.push(args));
    await finish.offerSkippedFinishRerun(ai as never, async (target, ids) =>
      void reran.push({ work: target, ids })
    );
    await finish.offerSkippedFinishRerun(ai as never, async (target, ids) =>
      void reran.push({ work: target, ids })
    );
    expect(suiteReran).toEqual([]);
    expect(reran).toEqual([{ work, ids: ["typos"] }]);
  });

  test("走った段が無く、走らなかった段だけでも、紙を出す（「1段も実行せずに」と言わない）", async () => {
    const registry = keyRejectedRegistry();
    commandBehavior["novelai.extractSettings"] = gatedBy(registry, "extract");
    // 2段目で作者が中止した
    commandBehavior["novelai.generateSynopses"] = async () => ({ kind: "cancelled" });

    await run(fakeAi([]));

    expect(state.report).toContain("| 一括抽出 | 走りませんでした（Claude の鍵が使えないため） |");
  });
});

describe("残高切れ・回数の上限で機能が止まったとき（設計書6.120.7）", () => {
  test("数チャンク通ったあとの残高切れは、紙に「途中で止まりました…ここまでの指摘 N件」。ボタンは出さない", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      reportStepStopped("typo", new AIError("残高", "insufficient_credit"), "Claude");
      return undefined;
    };

    await run(fakeAi([]), {
      remaining: { 誤字脱字: 3 },
      rerun: async () => undefined,
    });

    expect(state.report).toContain(
      "| 誤字脱字 | 途中で止まりました（Claude の残高が足りないため）。ここまでの指摘 3件 |"
    );
    expect(state.report).not.toContain("| 誤字脱字 | できました");
    expect(state.report).toContain("合わせて 3件です。");
    expect(warned[0]).toContain(
      "誤字脱字は途中で止まりました（Claude の残高が足りないため）。ここまでの指摘 3件"
    );
    expect(warned[0]).toContain("請求画面");
    expect(warnButtons[0]).toEqual([]);
  });

  test("1回きりの呼び出し（紹介文）が回数の上限で止まったら「走りませんでした」", async () => {
    commandBehavior["novelai.generateWorkBlurb"] = async () => {
      reportStepStopped("generate", new AIError("上限", "rate_limited"), "Claude", {
        partial: false,
      });
      return undefined;
    };

    await run(fakeAi([]));

    expect(state.report).toContain(
      "| 作品紹介文 | 走りませんでした（Claude の回数の上限に達したため） |"
    );
  });

  test("1回きりの呼び出し（章立て）で止まったら、パネルの前の残りを件数にしない", async () => {
    commandBehavior["novelai.proposeChapters"] = async () => {
      reportStepStopped("generate", new AIError("上限", "rate_limited"), "Claude", {
        partial: false,
      });
      return undefined;
    };

    await run(fakeAi([]), { remaining: { 章立て: 2 } });

    expect(state.report).toContain(
      "| 章立て提案 | 走りませんでした（Claude の回数の上限に達したため） |"
    );
    expect(state.report).not.toContain("ここまでの指摘 2件");
    expect(state.report).not.toContain("合わせて 2件");
  });

  test("止まった段のあとで作者が中止したら、残りの段は走らせない", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      reportStepStopped("typo", new AIError("残高", "insufficient_credit"), "Claude");
      return { kind: "cancelled" };
    };

    await run(fakeAi([]), { remaining: { 誤字脱字: 1 } });

    expect(calls).toContain("novelai.checkTypos");
    expect(calls).not.toContain("novelai.checkProofread");
    expect(state.report).toContain("| 誤字脱字 | 途中で止まりました（Claude の残高が足りないため）。ここまでの指摘 1件 |");
    expect(state.report).toContain("| 推敲 | 走らせていません（途中で中止したため） |");
  });

  test("時間切れ1つでは今までどおり", async () => {
    commandBehavior["novelai.checkTypos"] = async () => {
      reportStepStopped("typo", new AIError("時間切れ", "timeout"), "Claude");
      return undefined;
    };

    await run(fakeAi([]), { remaining: { 誤字脱字: 1 } });

    expect(state.report).toContain("| 誤字脱字 | できました（指摘 1件） |");
    expect(state.report).not.toContain("止まりました");
  });
});
