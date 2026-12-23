import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands, window } from "../support/vscodeStub";
import type { WorkEntry } from "../../../src/models/types";
import {
  runProofreadingSuite,
  type ProofreadingSuiteDeps,
  type SelectionMemento,
} from "../../../src/features/proofreadingSuite";
import {
  PROOFREADING_CONFIRMED_AI_KEY,
  PROOFREADING_EPISODE_SELECTION_KEY,
  PROOFREADING_SUITE_SELECTION_KEY,
  CONFIRMED_AI_MAX_SCOPES,
  aiSignature,
  confirmedAiScope,
  parseConfirmedAi,
} from "../../../src/core/proofreadingSuite";

/**
 * 「前回と同じ組で実行」（設計書6.80）。選ぶ窓の先頭の行にチェックがあるまま決めると、
 * 実行の窓を出さずに走る。**いちばん見張るのは、有料の断りが抜けないこと**——
 * AI が替わった・無料から有料になった・はじめて・未保存がある・AI が使えない、は窓を出す。
 */

const work: WorkEntry = {
  id: "w1",
  title: "試しの作品",
  folderPath: "C:/works/試しの作品",
  registeredAt: "2026-09-05T00:00:00.000Z",
};

const SELECTION = ["typos", "proofread"];

const sig = (model: string, isPaid: boolean, name = "AI") =>
  aiSignature({ providerId: isPaid ? "gemini" : "ollama", model, isPaid, name });

interface Item {
  id: string;
  label: string;
  description?: string;
  detail?: string;
  picked?: boolean;
}

let stored: Map<string, unknown>;
let calls: string[];
let modals: string[];
let offered: Item[];
let modalAnswer: string | undefined;
/** 選ぶ画面で決めるもの。`undefined` なら、はじめからチェックのあるものをそのまま決める */
let choose: ((items: Item[]) => Item[]) | undefined;

const stub = window as unknown as Record<string, unknown>;
const originalWithProgress = stub.withProgress;
const originalShowQuickPick = stub.showQuickPick;

const memento: SelectionMemento = {
  get: <T,>(key: string, fallback: T): T => (stored.has(key) ? (stored.get(key) as T) : fallback),
  update: async (key: string, value: unknown) => {
    stored.set(key, value);
  },
};

interface Now {
  typo: string | undefined;
  proofread: string | undefined;
  isPaid: boolean;
}

async function run(
  now: Now,
  extra: Partial<ProofreadingSuiteDeps> = {},
  target: WorkEntry = work
): Promise<void> {
  await runProofreadingSuite(target, {
    memento,
    remainingIn: () => 0,
    estimate: async () => ({
      totalChars: 41000,
      chunkCount: 12,
      providerNames: [now.isPaid ? "Gemini" : "Ollama"],
      isPaid: now.isPaid,
      aiByFeature: {
        ...(now.typo ? { typo: now.typo } : {}),
        ...(now.proofread ? { proofread: now.proofread } : {}),
      },
    }),
    ...extra,
  });
}

const free: Now = { typo: sig("e4b", false), proofread: sig("e4b", false), isPaid: false };
const paid: Now = { typo: sig("flash", true), proofread: sig("flash", true), isPaid: true };

/** その作品・範囲で確かめ済みの控え */
const confirmedOf = (now: Now, episode = false, workId = work.id) => [
  {
    scope: confirmedAiScope(workId, episode),
    ai: { typos: now.typo, proofread: now.proofread } as Record<string, string | undefined>,
  },
];

beforeEach(() => {
  stored = new Map<string, unknown>([[PROOFREADING_SUITE_SELECTION_KEY, SELECTION]]);
  calls = [];
  modals = [];
  offered = [];
  modalAnswer = "実行";
  choose = undefined;
  stub.withProgress = async (
    _options: unknown,
    task: (progress: unknown, token: unknown) => Promise<unknown>
  ) => task({ report: () => undefined }, undefined);
  stub.showQuickPick = async (items: Item[]) => {
    offered = items;
    return choose ? choose(items) : items.filter((item) => item.picked);
  };
  Object.assign(commands, {
    executeCommand: async (command: string) => {
      calls.push(command);
      return undefined;
    },
  });
  window.showInformationMessage = (async (message: string, options?: unknown) => {
    if (options && typeof options === "object" && "modal" in options) {
      modals.push(`${message}\n${(options as { detail?: string }).detail ?? ""}`);
      return modalAnswer;
    }
    return undefined;
  }) as typeof window.showInformationMessage;
});

afterEach(() => {
  stub.withProgress = originalWithProgress;
  stub.showQuickPick = originalShowQuickPick;
});

const RAN = ["novelai.checkTypos", "novelai.checkProofread"];

describe("選ぶ窓の先頭の行", () => {
  test("前回の組が無いときは行が無く、今まで通り確認の窓が出る", async () => {
    stored.clear();
    await run(free);
    expect(offered.some((item) => item.id === "same")).toBe(false);
    expect(modals).toHaveLength(1);
  });

  test("先頭に「前回と同じ組で実行」が出て、量・AI・料金を同じ行に見せる（有料）", async () => {
    await run(paid);
    expect(offered[0]).toMatchObject({ id: "same", label: "前回と同じ組で実行", picked: true });
    expect(offered[0].description).toBe("誤字脱字・推敲");
    expect(offered[0].detail).toContain("有料");
    expect(offered[0].detail).toContain("使った量だけかかります");
    expect(offered[0].detail).toContain("Gemini");
    expect(offered[0].detail).toContain("41,000字");
    expect(offered[0].detail).toContain("24チャンク");
    expect(offered.slice(1).filter((item) => item.picked).map((item) => item.id)).toEqual(SELECTION);
  });

  test("無料の AI では料金の話をせず、目安の時間を出す", async () => {
    await run(free);
    expect(offered[0].detail).toContain("無料");
    expect(offered[0].detail).toContain("目安");
  });
});

describe("実行の窓を省くか", () => {
  const cases: Array<[string, ReturnType<typeof confirmedOf> | undefined, Now, number]> = [
    ["控えが無い（はじめて）：出す", undefined, free, 1],
    ["無料で同じ AI：省く", confirmedOf(free), free, 0],
    ["有料で同じ AI：省く", confirmedOf(paid), paid, 0],
    ["前回は無料、いまは有料：出す", confirmedOf(free), paid, 1],
    ["モデルが違う：出す", confirmedOf(paid), { ...paid, typo: sig("pro", true), proofread: sig("pro", true) }, 1],
    ["片方の校正だけ AI が違う：出す", confirmedOf(paid), { ...paid, proofread: sig("pro", true) }, 1],
    ["宛先が変わった（表示名が違う）：出す", confirmedOf(free), { ...free, typo: sig("e4b", false, "AI（宛先: mypc）") }, 1],
    ["いまの AI が分からない：出す", confirmedOf(free), { ...free, typo: undefined }, 1],
  ];
  test.each(cases)("%s", async (_name, confirmed, now, expected) => {
    if (confirmed) stored.set(PROOFREADING_CONFIRMED_AI_KEY, confirmed);
    await run(now);
    expect(modals).toHaveLength(expected);
    expect(calls).toEqual(RAN);
  });

  test("一度［実行］した AI は覚え、次の回は省く。取りやめた回は覚えない", async () => {
    modalAnswer = undefined;
    await run(paid);
    expect(calls).toEqual([]);
    modalAnswer = "実行";
    await run(paid);
    expect(modals).toHaveLength(2);
    await run(paid);
    expect(modals).toHaveLength(2);
    expect(calls).toEqual([...RAN, ...RAN]);
  });

  test("「この話」で確かめた有料の AI は、同じ作品の別の話にだけ効く。作品全体・別の作品では窓が出る", async () => {
    stored.set(PROOFREADING_EPISODE_SELECTION_KEY, SELECTION);
    const first = { episodeFile: "C:/works/試しの作品/本文/001.txt" };
    const second = { episodeFile: "C:/works/試しの作品/本文/002.txt" };
    const other: WorkEntry = { ...work, id: "w2", title: "別の作品" };

    await run(paid, first);
    expect(modals).toHaveLength(1);
    await run(paid, second);
    expect(modals).toHaveLength(1);
    // 同じ作品の全体
    modalAnswer = undefined;
    await run(paid);
    expect(modals).toHaveLength(2);
    // 別の作品の「この話」
    await run(paid, first, other);
    expect(modals).toHaveLength(3);
    // 別の作品の全体
    await run(paid, {}, other);
    expect(modals).toHaveLength(4);
  });

  test("作品全体で確かめた AI は、「この話」にも別の作品にも効かない", async () => {
    stored.set(PROOFREADING_EPISODE_SELECTION_KEY, SELECTION);
    await run(paid);
    expect(modals).toHaveLength(1);
    await run(paid);
    expect(modals).toHaveLength(1);
    modalAnswer = undefined;
    await run(paid, { episodeFile: "C:/works/試しの作品/本文/001.txt" });
    await run(paid, {}, { ...work, id: "w2" });
    expect(modals).toHaveLength(3);
  });

  test("作品と範囲を持たない前の形の控えは、確かめていない扱いにする", async () => {
    stored.set(PROOFREADING_CONFIRMED_AI_KEY, { typos: free.typo, proofread: free.proofread });
    await run(free);
    expect(modals).toHaveLength(1);
  });

  test("控えは上限を超えて溜まらない（古いものから捨てる）", async () => {
    stored.set(
      PROOFREADING_CONFIRMED_AI_KEY,
      Array.from({ length: CONFIRMED_AI_MAX_SCOPES }, (_, i) => confirmedOf(free, false, `old${i}`)[0])
    );
    await run(free);
    const entries = parseConfirmedAi(stored.get(PROOFREADING_CONFIRMED_AI_KEY));
    expect(entries).toHaveLength(CONFIRMED_AI_MAX_SCOPES);
    expect(entries[0].scope).toBe(confirmedAiScope(work.id, false));
    expect(entries.some((entry) => entry.scope === confirmedAiScope(`old${CONFIRMED_AI_MAX_SCOPES - 1}`, false))).toBe(false);
  });

  test("組を変えたら、今まで通り確認の窓が出る", async () => {
    stored.set(PROOFREADING_CONFIRMED_AI_KEY, confirmedOf(free));
    choose = (items) => items.filter((item) => item.id === "same" || item.id === "typos");
    await run(free);
    expect(modals).toHaveLength(1);
    expect(calls).toEqual(["novelai.checkTypos"]);
  });

  test("行のチェックを外して同じ組を決めたら、確認の窓が出る", async () => {
    stored.set(PROOFREADING_CONFIRMED_AI_KEY, confirmedOf(free));
    choose = (items) => items.filter((item) => SELECTION.includes(item.id));
    await run(free);
    expect(modals).toHaveLength(1);
  });

  test("機能を全部外して行だけを残すと、前回の組を走らせるが確認の窓は出る", async () => {
    stored.set(PROOFREADING_CONFIRMED_AI_KEY, confirmedOf(free));
    choose = (items) => items.filter((item) => item.id === "same");
    await run(free);
    expect(modals).toHaveLength(1);
    expect(calls).toEqual(RAN);
  });

  test("見積もりが取れない回は、同じ組でも窓が出る", async () => {
    stored.set(PROOFREADING_CONFIRMED_AI_KEY, confirmedOf(free));
    await run(free, { estimate: async () => undefined });
    expect(offered[0].detail).toContain("実行時に");
    expect(modals).toHaveLength(1);
  });

  test("「この話」の道でも、同じ組・同じ AI なら窓を省き、AI が替われば出る", async () => {
    stored.set(PROOFREADING_EPISODE_SELECTION_KEY, SELECTION);
    stored.set(PROOFREADING_CONFIRMED_AI_KEY, confirmedOf(free, true));
    const episode = { episodeFile: "C:/works/試しの作品/本文/001.txt" };
    await run(free, episode);
    expect(offered[0].id).toBe("same");
    expect(modals).toHaveLength(0);
    await run(paid, episode);
    expect(modals).toHaveLength(1);
  });

  test("AI が使えない窓のあと直して確かめ直しが通っても、実行の窓は省かない", async () => {
    stored.set(PROOFREADING_CONFIRMED_AI_KEY, confirmedOf(free));
    let checked = 0;
    // 使えない窓（ボタンは MessageItem）では直すボタンを、ふだんの確認（文字列）では［実行］を押す
    window.showInformationMessage = (async (message: string, options?: unknown, ...buttons: unknown[]) => {
      if (options && typeof options === "object" && "modal" in options) {
        modals.push(message);
        const first = buttons[0];
        return typeof first === "string" ? "実行" : first;
      }
      return undefined;
    }) as typeof window.showInformationMessage;
    await run(free, {
      ai: {
        check: async () =>
          checked++ === 0 ? [{ id: "typos", reason: "badKey", aiName: "Ollama" }] : [],
        fix: async () => undefined,
        stepScope: () => ({ features: [], providerIds: [] }),
      } as unknown as ProofreadingSuiteDeps["ai"],
    });
    expect(checked).toBe(2);
    // 使えない窓が1回、直ったあとの実行の窓が1回
    expect(modals).toHaveLength(2);
    expect(calls).toEqual(RAN);
  });

  test("未保存があるときは、同じ組でも今まで通り窓で保存を断る。保存できなければ走らせない", async () => {
    stored.set(PROOFREADING_CONFIRMED_AI_KEY, confirmedOf(free));
    let saved = 0;
    await run(free, {
      presave: {
        count: 1,
        save: async () => {
          saved++;
          return false;
        },
      },
    });
    expect(modals).toHaveLength(1);
    expect(modals[0]).toContain("未保存");
    expect(saved).toBe(1);
    expect(calls).toEqual([]);
  });

  test("AI が使えないときは、同じ組でも窓が出る", async () => {
    stored.set(PROOFREADING_CONFIRMED_AI_KEY, confirmedOf(free));
    modalAnswer = undefined;
    await run(free, {
      ai: {
        check: async () => [{ id: "typos", reason: "unreachable", aiName: "Ollama" }],
      } as unknown as ProofreadingSuiteDeps["ai"],
    });
    expect(calls).toEqual([]);
  });
});
