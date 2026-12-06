import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { commands, window } from "../support/vscodeStub";
import type { WorkEntry } from "../../../src/models/types";
import {
  offerSkippedSuiteRerun,
  runProofreadingSuite,
  type SuiteAiBlock,
  type SuiteAiDeps,
} from "../../../src/features/proofreadingSuite";
import { passAiGate } from "../../../src/features/aiReachabilityWatch";
import {
  AiReachabilityStore,
  aiGrayReasonFor,
} from "../../../src/core/aiReachability";
import { reportAiCallFailure } from "../../../src/core/suiteAiSignals";
import type { AIRegistry } from "../../../src/ai/registry";
import type { AIProvider } from "../../../src/ai/types";

/**
 * 校正のまとめ実行で、AI の鍵が使えなかったとき（設計書6.120.7。作者の頼み
 * 2026-12-06「こういうことが起こらないようにしてください」）。
 *
 * 1.10.0 の作者の PC で起きたこと：まとめ実行の途中に右下へ「誤字脱字検知に
 * 使う AI の鍵が使えません。」が出て、誤字脱字は走らなかった。命令の包みの
 * 関所は何も返さず（＝走り切った扱い）、終わりのまとめには提案パネルの残りが
 * 「誤字脱字◯件」と並んだ。**作者は誤字脱字が動いたと思っていた。**
 *
 * 見るのは3つの道：始める前に分かったとき・段の入口の関所で分かったとき・
 * 送ってから鍵を断られたとき。どれも**終わりのまとめに走らなかった機能と
 * 理由が並ぶ**こと。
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
let confirmed: string[] = [];
/** 確認の窓に並んだボタン（文字） */
let confirmButtons: string[][] = [];
/** 確認の窓で押すもの（順に使う）。尽きたら取りやめ */
let confirmAnswers: string[] = [];
let selection: string[] | undefined;
let remaining: Record<string, number> = {};
let commandBehavior: Record<string, () => Promise<unknown>> = {};

const stub = window as unknown as Record<string, unknown>;
const originalWithProgress = stub.withProgress;
const originalShowQuickPick = stub.showQuickPick;
const originalInfo = stub.showInformationMessage;
const originalWarning = stub.showWarningMessage;

function titleOf(item: unknown): string {
  return typeof item === "string" ? item : String((item as { title?: unknown }).title);
}

/** 始める前の確かめ。`blocks` を返し、［鍵を直す］が押されたら `afterFix` に替える */
function fakeAi(
  blocks: SuiteAiBlock[],
  afterFix: SuiteAiBlock[] = blocks
): SuiteAiDeps & { fixed: string[] } {
  let current = blocks;
  const fixed: string[] = [];
  return {
    fixed,
    check: async (checks) =>
      current.filter((block) => checks.some((check) => check.id === block.id)),
    fix: async (reason) => {
      fixed.push(reason);
      current = afterFix;
    },
    stepScope: (check) =>
      check.usesAI
        ? {
            features: [check.id === "typos" ? "typo" : check.id],
            providerIds: ["claude"],
            aiName: "Claude",
          }
        : { features: [], providerIds: [] },
  };
}

async function run(
  ai: SuiteAiDeps | undefined,
  extra: { retryIds?: readonly string[]; rerun?: (ids: readonly string[]) => Promise<void> } = {}
): Promise<void> {
  await runProofreadingSuite(work, {
    memento: {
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
    retryIds: extra.retryIds as never,
    rerun: extra.rerun as never,
  });
}

beforeEach(() => {
  calls = [];
  announced = [];
  warned = [];
  confirmed = [];
  confirmButtons = [];
  confirmAnswers = [];
  selection = undefined;
  remaining = {};
  commandBehavior = {};

  stub.withProgress = async (
    _options: unknown,
    task: (progress: unknown, token: unknown) => Promise<unknown>
  ) => task({ report: () => undefined }, undefined);
  stub.showQuickPick = async (items: { id: string }[]) =>
    selection === undefined ? undefined : items.filter((item) => selection?.includes(item.id));

  const answer = (message: string, rest: unknown[]): unknown => {
    const options = rest[0];
    if (options !== null && typeof options === "object" && "modal" in (options as object)) {
      const detail = (options as { detail?: string }).detail ?? "";
      confirmed.push(`${message}\n${detail}`);
      const items = rest.slice(1);
      confirmButtons.push(items.map(titleOf));
      const want = confirmAnswers.shift();
      return items.find((item) => titleOf(item) === want);
    }
    return undefined;
  };
  const isModal = (options: unknown): boolean =>
    options !== null && typeof options === "object" && "modal" in (options as object);
  stub.showInformationMessage = async (message: string, ...rest: unknown[]) => {
    if (isModal(rest[0])) return answer(message, rest);
    announced.push(message);
    return undefined;
  };
  stub.showWarningMessage = async (message: string, ...rest: unknown[]) => {
    if (isModal(rest[0])) return answer(message, rest);
    warned.push(message);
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

/** 終わりのまとめ（非modalの知らせ）。走らなかった機能があれば警告で出る */
function summary(): string {
  return [...announced, ...warned].join("\n");
}

describe("始める前に、鍵が使えないと分かったとき", () => {
  test("確認の窓に「走りません」と出し、［使える分だけ走らせる］なら鍵の要る機能を走らせない", async () => {
    selection = ["notation", "typos", "proofread"];
    remaining = { 誤字脱字: 3, 推敲: 1 };
    const ai = fakeAi([
      { id: "typos", reason: "keyRejected", aiName: "Claude" },
      { id: "proofread", reason: "keyRejected", aiName: "Claude" },
    ]);
    confirmAnswers = ["使える分だけ走らせる"];

    await run(ai);

    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toContain("誤字脱字・推敲は Claude の鍵が使えないので走りません。");
    expect(confirmButtons[0]).toEqual(["鍵を直す", "使える分だけ走らせる", "やめる"]);
    expect(calls).toEqual(["novelai.checkNotation"]);
    // 前の実行の残り（誤字脱字3件）を今回の結果として並べない
    expect(summary()).toContain("誤字脱字・推敲は走りませんでした（Claude の鍵が使えないため）");
    expect(summary()).not.toContain("誤字脱字3件");
  });

  test("［やめる］なら1つも走らせない", async () => {
    selection = ["notation", "typos"];
    confirmAnswers = ["やめる"];

    await run(fakeAi([{ id: "typos", reason: "keyRejected", aiName: "Claude" }]));

    expect(calls).toEqual([]);
  });

  test("［鍵を直す］で直れば、ふだんの確認を経て全部を走らせる", async () => {
    selection = ["typos", "proofread"];
    const ai = fakeAi([{ id: "typos", reason: "keyRejected", aiName: "Claude" }], []);
    confirmAnswers = ["鍵を直す", "実行"];

    await run(ai);

    expect(ai.fixed).toEqual(["keyRejected"]);
    expect(confirmed).toHaveLength(2);
    expect(confirmed[1]).not.toContain("鍵が使えないので");
    expect(calls).toEqual(["novelai.checkTypos", "novelai.checkProofread"]);
  });

  test("鍵の要る機能しか選んでいなければ［使える分だけ走らせる］は出さない", async () => {
    selection = ["typos"];
    confirmAnswers = ["やめる"];

    await run(fakeAi([{ id: "typos", reason: "keyRejected", aiName: "Claude" }]));

    expect(confirmButtons[0]).toEqual(["鍵を直す", "やめる"]);
  });

  test("届かない・未設定は、理由ごとに言い分ける", async () => {
    selection = ["typos", "contradictions"];
    confirmAnswers = ["やめる"];

    await run(
      fakeAi([
        { id: "typos", reason: "unreachable", aiName: "Ollama" },
        { id: "contradictions", reason: "unset" },
      ])
    );

    expect(confirmed[0]).toContain("誤字脱字は Ollama に届かないので走りません。");
    expect(confirmed[0]).toContain("矛盾は使う AI が設定されていないので走りません。");
  });
});

describe("段の入口の関所で、鍵が使えないと分かったとき（1.10.0 で起きた道）", () => {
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
      grayReasonOf: () =>
        aiGrayReasonFor(resolve(), reachability.outcomeOf("claude")),
    } as unknown as AIRegistry;
  }

  test("知らせを出して待たず、まとめに「走りませんでした」と並べ、残りは走らせる", async () => {
    selection = ["typos", "proofread"];
    remaining = { 誤字脱字: 5, 推敲: 2 };
    const registry = keyRejectedRegistry();
    // 始める前の確かめは通った（そのあとで灰色になった）
    const ai = fakeAi([]);
    confirmAnswers = ["実行"];
    // 命令の包みと同じ形：関所が false なら何も返さない
    commandBehavior["novelai.checkTypos"] = async () => {
      await registry.reachability.check("claude", async () => ({
        ok: false,
        reason: "keyRejected",
      }));
      return (await passAiGate(registry, ["typo"])) ? undefined : undefined;
    };

    await run(ai);

    expect(warned.filter((message) => message.includes("鍵が使えません"))).toEqual([]);
    expect(calls).toEqual(["novelai.checkTypos", "novelai.checkProofread"]);
    expect(summary()).toContain("誤字脱字は走りませんでした（Claude の鍵が使えないため）");
    expect(summary()).not.toContain("誤字脱字5件");
    expect(summary()).toContain("推敲2件");
  });
});

describe("送ってから鍵を断られたとき", () => {
  test("まとめに「途中で止まりました」と並べ、0件と言わない", async () => {
    selection = ["typos"];
    confirmAnswers = ["実行"];
    commandBehavior["novelai.checkTypos"] = async () => {
      reportAiCallFailure("claude", "authentication_failed", "Claude");
      return undefined;
    };

    await run(fakeAi([]));

    expect(summary()).toContain("誤字脱字は途中で止まりました（Claude の鍵が使えないため）");
    expect(summary()).not.toContain("誤字脱字0件");
  });

  test("時間切れ1つでは段ごと止まったと言わない（種別だけで決める）", async () => {
    selection = ["typos"];
    confirmAnswers = ["実行"];
    remaining = { 誤字脱字: 1 };
    commandBehavior["novelai.checkTypos"] = async () => {
      reportAiCallFailure("claude", "timeout", "Claude");
      return undefined;
    };

    await run(fakeAi([]));

    expect(summary()).toContain("誤字脱字1件");
    expect(summary()).not.toContain("止まりました");
  });

  test("別のプロバイダの失敗は、この段のものにしない", async () => {
    selection = ["typos"];
    confirmAnswers = ["実行"];
    commandBehavior["novelai.checkTypos"] = async () => {
      reportAiCallFailure("gemini", "authentication_failed", "Gemini");
      return undefined;
    };

    await run(fakeAi([]));

    expect(summary()).not.toContain("止まりました");
  });
});

describe("走らなかった分の走らせ直し", () => {
  test("まとめに［鍵を直して、走らなかった分だけ走らせる］を出し、押すと直して走らなかった分だけ走らせ直す", async () => {
    selection = ["notation", "typos"];
    const ai = fakeAi([{ id: "typos", reason: "keyRejected", aiName: "Claude" }]);
    confirmAnswers = ["使える分だけ走らせる"];
    const reran: (readonly string[])[] = [];
    let pick: ((value: unknown) => void) | undefined;
    const buttons: string[][] = [];
    stub.showWarningMessage = (message: string, ...rest: unknown[]) => {
      warned.push(message);
      buttons.push(rest.map(titleOf));
      return new Promise((resolve) => (pick = resolve));
    };

    await run(ai, { rerun: async (ids) => void reran.push(ids) });

    expect(buttons[0]).toEqual(["鍵を直して、走らなかった分だけ走らせる"]);
    pick?.("鍵を直して、走らなかった分だけ走らせる");
    await vi.waitFor(() => expect(reran).toEqual([["typos"]]));
    expect(ai.fixed).toEqual(["keyRejected"]);
  });

  test("走らせ直しの確認は「さっき走らなかった…を走らせますか」と訊き、選ぶ画面を出さない", async () => {
    selection = undefined; // 選ぶ画面が出たら取りやめになる
    confirmAnswers = ["実行"];

    await run(fakeAi([]), { retryIds: ["typos"] });

    expect(confirmed[0]).toContain("さっき走らなかった誤字脱字を走らせますか。");
    expect(confirmed[0]).toContain("本文 41,000字");
    expect(calls).toEqual(["novelai.checkTypos"]);
  });

  test("鍵を登録し直したら一度だけ訊く。まだ使えなければ訊かずに覚えておく", async () => {
    selection = ["notation", "typos"];
    confirmAnswers = ["使える分だけ走らせる"];
    const ai = fakeAi([{ id: "typos", reason: "keyRejected", aiName: "Claude" }]);
    await run(ai);

    const reran: { work: WorkEntry; ids: readonly string[] }[] = [];
    const rerun = async (target: WorkEntry, ids: readonly string[]) =>
      void reran.push({ work: target, ids });

    // まだ鍵が通らない：訊かない
    await offerSkippedSuiteRerun(ai, rerun);
    expect(reran).toEqual([]);

    // 通るようになった：1回だけ
    await ai.fix("keyRejected");
    (ai as { check: SuiteAiDeps["check"] }).check = async () => [];
    await offerSkippedSuiteRerun(ai, rerun);
    await offerSkippedSuiteRerun(ai, rerun);
    expect(reran).toEqual([{ work, ids: ["typos"] }]);
  });
});

describe("Ollama に届かないときの［Ollamaを起動］", () => {
  /** 届かない Ollama。`startLabel` が無いのはブラウザ版（起こせない）の形 */
  function ollamaAi(
    blocks: SuiteAiBlock[],
    options: { canStart: boolean; afterStart?: SuiteAiBlock[] }
  ): SuiteAiDeps & { started: number } {
    const base = fakeAi(blocks);
    let current = blocks;
    const ai: SuiteAiDeps & { started: number } = {
      ...base,
      started: 0,
      check: async (checks) =>
        current.filter((block) => checks.some((check) => check.id === block.id)),
    };
    if (options.canStart) {
      ai.startLabel = async (list) =>
        list.some((block) => block.reason === "unreachable") ? "Ollamaを起動" : undefined;
      ai.start = async () => {
        ai.started += 1;
        current = options.afterStart ?? current;
        return true;
      };
    }
    return ai;
  }

  test("始める前の窓に［Ollamaを起動］を出し、押すと起こして確かめ直す（届けばふだんの確認）", async () => {
    selection = ["notation", "typos"];
    const ai = ollamaAi([{ id: "typos", reason: "unreachable", aiName: "Ollama" }], {
      canStart: true,
      afterStart: [],
    });
    confirmAnswers = ["Ollamaを起動", "実行"];

    await run(ai);

    expect(confirmButtons[0]).toEqual([
      "Ollamaを起動",
      "再試行",
      "使える分だけ走らせる",
      "やめる",
    ]);
    expect(ai.started).toBe(1);
    expect(confirmed).toHaveLength(2);
    expect(confirmed[1]).not.toContain("届かないので");
    expect(calls).toEqual(["novelai.checkNotation", "novelai.checkTypos"]);
  });

  test("起こせない（ブラウザ版）なら［Ollamaを起動］を出さない", async () => {
    selection = ["notation", "typos"];
    confirmAnswers = ["やめる"];

    await run(
      ollamaAi([{ id: "typos", reason: "unreachable", aiName: "Ollama" }], { canStart: false })
    );

    expect(confirmButtons[0]).toEqual(["再試行", "使える分だけ走らせる", "やめる"]);
  });

  test("終わりのまとめにも［Ollamaを起動］を添え、押すと起こしてから走らなかった分だけ走らせる", async () => {
    selection = ["notation", "typos"];
    const ai = ollamaAi([{ id: "typos", reason: "unreachable", aiName: "Ollama" }], {
      canStart: true,
    });
    confirmAnswers = ["使える分だけ走らせる"];
    const reran: (readonly string[])[] = [];
    let pick: ((value: unknown) => void) | undefined;
    const buttons: string[][] = [];
    stub.showWarningMessage = (message: string, ...rest: unknown[]) => {
      warned.push(message);
      buttons.push(rest.map(titleOf));
      return new Promise((resolve) => (pick = resolve));
    };

    await run(ai, { rerun: async (ids) => void reran.push(ids) });

    expect(buttons[0]).toEqual(["Ollamaを起動", "走らなかった分だけ走らせる"]);
    pick?.("Ollamaを起動");
    await vi.waitFor(() => expect(reran).toEqual([["typos"]]));
    expect(ai.started).toBe(1);
  });

  test("起こせない（ブラウザ版）なら、まとめのボタンは今までどおり1つ", async () => {
    selection = ["notation", "typos"];
    confirmAnswers = ["使える分だけ走らせる"];
    const buttons: string[][] = [];
    stub.showWarningMessage = async (message: string, ...rest: unknown[]) => {
      warned.push(message);
      buttons.push(rest.map(titleOf));
      return undefined;
    };

    await run(
      ollamaAi([{ id: "typos", reason: "unreachable", aiName: "Ollama" }], { canStart: false }),
      { rerun: async () => undefined }
    );

    expect(buttons[0]).toEqual(["走らなかった分だけ走らせる"]);
  });
});
