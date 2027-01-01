import { beforeEach, describe, expect, test, vi } from "vitest";
import { window } from "../support/vscodeStub";
import { memoryCharacterStore } from "../support/memoryCharacterStore";
import type { AIRegistry } from "../../../src/ai/registry";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";

/** 読み・容姿の補完の流れ（設計書6.126、P-16・P-17）。AI は作り物 */

interface PickItem { label: string; detail: string; picked: boolean }
const state = vi.hoisted(() => ({
  store: undefined as unknown,
  replies: [] as Array<string | Error>,
  sent: [] as string[],
  cache: new Map<string, unknown>(),
  sources: [] as Array<{ label: string; text: string }>,
  /** 選ぶ窓での選び方。undefined なら閉じる */
  pick: undefined as undefined | ((items: PickItem[]) => PickItem[]),
  shown: [] as PickItem[][],
}));

vi.mock("../../../src/core/characterStore", () => ({
  CharacterStore: function CharacterStore() {
    return state.store;
  },
}));
vi.mock("../../../src/core/manuscriptSources", () => ({ loadExcerptSources: vi.fn(async () => ({ sources: state.sources, conflicted: [] })) }));
vi.mock("../../../src/core/chunkCache", () => ({
  ChunkCache: class {
    async load() {}
    async save() {}
    get(hash: string, base: object) { return state.cache.get(JSON.stringify([hash, base])); }
    async set(hash: string, base: object, value: unknown) { state.cache.set(JSON.stringify([hash, base]), value); }
  },
}));
vi.mock("../../../src/ai/registry", () => ({
  ensureConfigured: vi.fn(async () => ({
    provider: {
      id: "ollama",
      displayName: "Ollama",
      isPaid: false,
      async generate(request: { userPrompt: string }) {
        state.sent.push(request.userPrompt);
        const reply = state.replies.shift() ?? "{}";
        if (reply instanceof Error) throw reply;
        return { text: reply, truncated: false, elapsedMs: 1 };
      },
    },
    model: "test-model",
  })),
}));
vi.mock("../../../src/features/aiConnectivity", () => ({ confirmProviderReachable: vi.fn(async () => true) }));
vi.mock("../../../src/views/notify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/views/notify")>()),
  confirmRun: vi.fn(async () => true),
}));
vi.mock("../../../src/views/pickerFocus", () => ({
  showQuickPickKeepingFocus: vi.fn(async (items: PickItem[]) => {
    state.shown.push(items);
    return state.pick?.(items);
  }),
}));
vi.mock("../../../src/features/aiTurn", () => ({
  withAiTurnProgress: async (_title: string, _options: unknown, task: (progress: unknown, token: unknown) => Promise<void>) =>
    task({ report: vi.fn() }, { isCancellationRequested: false, onCancellationRequested: vi.fn() }),
}));
vi.mock("../../../src/core/logger", () => ({
  logStep: vi.fn(),
  logFailure: vi.fn(),
  logLine: vi.fn(),
  useLogFile: vi.fn(),
  responseExcerptForLog: (text: string) => text.slice(0, 40),
  workLog: vi.fn(() => ({ line: vi.fn(), step: vi.fn(), failure: vi.fn() })),
}));

const { fillCharacterDetails } = await import("../../../src/features/fillCharacterDetails");
const { AIError } = await import("../../../src/ai/types");

const work: WorkEntry = { id: "w1", title: "見本の作品", folderPath: "C:/works/w", registeredAt: "2027-01-01T00:00:00.000Z" };
const run = () => fillCharacterDetails(work, {} as unknown as AIRegistry, async () => {});
const READINGS = JSON.stringify({ readings: [{ number: 1, reading: "みほんはなこ" }] });
const LOOKS = JSON.stringify({ hair: { value: "長い黒髪", evidence: "花子は長い黒髪を結んだ" }, eyes: { value: "青い目", evidence: "花子は青い目で見た" } });

let store: ReturnType<typeof memoryCharacterStore>;
beforeEach(() => {
  store = memoryCharacterStore([
    { ...emptyCharacter("char_001", "見本花子"), aliases: ["花子"] },
    // 読みがあり、外見も書いていない人物は訊かない
    { ...emptyCharacter("char_002", "見本次郎"), reading: "みほんじろう" },
    { ...emptyCharacter("char_003", "通行人"), isMob: true },
  ]);
  Object.assign(state, {
    store, replies: [READINGS, LOOKS], sent: [], cache: new Map(), pick: undefined, shown: [],
    sources: [{ label: "第1話", text: "　花子は長い黒髪を結んだ。\n　次郎が笑った。" }],
  });
  window.showInformationMessage = vi.fn(async () => undefined) as never;
});

describe("読み・容姿の補完", () => {
  test("要る分だけ訊き、選ぶまで資料は変わらない", async () => {
    const before = [...store.files.values()];
    // 目の答えは本文に無い引用なので落ちる
    expect(await run()).toMatchObject({ proposals: 2, failed: 0 });
    expect(state.sent).toHaveLength(2);
    expect(state.sent[0]).toContain("1. 見本花子");
    expect(state.sent[0]).not.toContain("次郎");
    expect([...store.files.values()]).toEqual(before);
  });

  test("もう一度押すと、訊き直さずに選ぶ窓が開く。推定の読みは、初めは選ばれていない", async () => {
    await run();
    await run();
    expect(state.sent).toHaveLength(2);
    expect(state.shown[0].map((one) => [one.label, one.picked])).toEqual([
      ["見本花子　読み：みほんはなこ", false],
      ["見本花子　髪：長い黒髪", true],
    ]);
    expect(state.shown[0][1].detail).toContain("第1話「花子は長い黒髪を結んだ」");
    // 閉じただけなら、次も同じ案が出る
    await run();
    expect(state.shown[1]).toHaveLength(2);
  });

  test("2人の同じ項目が本文の同じ所を根拠にしていれば、どちらも初めは選ばず、そう書く", async () => {
    state.sources = [{ label: "第1話", text: "　花子は長い黒髪を結び、次郎が笑った。" }];
    const look = (evidence: string) => JSON.stringify({ hair: { value: "長い黒髪", evidence } });
    state.replies = [READINGS, look("花子は長い黒髪を結び"), look("長い黒髪を結び、次郎が笑った")];
    store = memoryCharacterStore([
      { ...emptyCharacter("char_001", "見本花子"), aliases: ["花子"] },
      { ...emptyCharacter("char_002", "見本次郎"), aliases: ["次郎"], reading: "みほんじろう" },
    ]);
    state.store = store;
    await run();
    await run();
    const hair = state.shown[0].filter((one) => one.label.includes("髪"));
    expect(hair.map((one) => one.picked)).toEqual([false, false]);
    expect(hair[0].detail).toContain("ほかの人物の案も同じ箇所です");
  });

  test("選んだ分だけを入れ、作者が確定させた印は付けない。外した案はもう出さない", async () => {
    await run();
    state.pick = (items) => items.filter((one) => one.picked);
    await run();
    const saved = store.read("char_001")!;
    expect(saved.physical?.hair).toBe("長い黒髪");
    expect(saved.reading).toBeNull();
    expect(saved.autoGenerated).toBe(true);
    await run();
    expect(state.shown).toHaveLength(1);
    expect(state.sent).toHaveLength(2);
  });

  test("選んでいる間に作者が書いた所は替えない", async () => {
    await run();
    state.pick = (items) => {
      store.tamper("char_001", { reading: "けんぽんはなこ" });
      return items;
    };
    await run();
    expect(store.read("char_001")).toMatchObject({ reading: "けんぽんはなこ", physical: { hair: "長い黒髪" } });
  });

  test.each(["{見本花子|みほんはなこ}", "見本花子《みほんはなこ》", "｜見本花子《みほんはなこ》"])("ルビで決まる読みは AI に訊かない：%s", async (ruby) => {
    state.sources = [{ label: "第1話", text: `　${ruby}が来た。` }];
    await run();
    expect(state.sent).toHaveLength(0);
    expect(state.shown[0]).toMatchObject([{ label: "見本花子　読み：みほんはなこ", detail: "本文のルビ", picked: true }]);
  });

  test("1回の失敗で全体を止めず、失敗した分は次に訊き直す", async () => {
    state.replies = [new AIError("時間切れ", "timeout"), LOOKS, READINGS];
    expect(await run()).toMatchObject({ proposals: 1, failed: 1 });
    expect(await run()).toMatchObject({ proposals: 2, failed: 0 });
    expect(state.sent).toHaveLength(3);
  });

  test("埋める所が無ければ、AI を呼ばない", async () => {
    state.sources = [];
    store = memoryCharacterStore([{ ...emptyCharacter("char_001", "見本花子"), reading: "みほんはなこ" }]);
    state.store = store;
    expect(await run()).toBeUndefined();
    expect(state.sent).toHaveLength(0);
  });
});
