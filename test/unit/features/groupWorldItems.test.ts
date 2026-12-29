import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorldGroupDraft } from "../../../src/core/worldGrouping";
import type { WorkEntry } from "../../../src/models/types";
import { emptyWorldItem, type WorldItem } from "../../../src/models/world";
import { window } from "../support/vscodeStub";

/** 世界観をまとめる案を作る流れ（設計書6.5.14）。AI は作り物。画面で選ぶ所は `test/e2e/worldGrouping.test.ts` */

const state = vi.hoisted(() => ({
  items: [] as unknown[],
  draft: { proposals: [], declined: [] } as unknown,
  written: 0,
  replies: [] as Array<string | Error>,
  sent: [] as string[],
  during: undefined as undefined | (() => void),
}));

vi.mock("../../../src/core/abilityStore", () => ({
  createWorldStore: () => ({ loadAll: async () => ({ records: state.items, errors: [] }) }),
}));
vi.mock("../../../src/core/worldGroupDraftStore", () => ({
  readWorldGroupDraft: async () => state.draft,
  writeWorldGroupDraft: async (_work: unknown, draft: unknown) => {
    state.draft = draft;
    state.written++;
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
        state.during?.();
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
vi.mock("../../../src/features/aiTurn", () => ({
  withAiTurnProgress: async (
    _title: string,
    _options: unknown,
    task: (progress: unknown, token: unknown) => Promise<void>
  ) => task({ report: vi.fn() }, { isCancellationRequested: false, onCancellationRequested: vi.fn() }),
}));
vi.mock("../../../src/core/logger", () => ({
  logStep: vi.fn(),
  logFailure: vi.fn(),
  logLine: vi.fn(),
  useLogFile: vi.fn(),
  responseExcerptForLog: (text: string) => text.slice(0, 40),
  workLog: vi.fn(() => ({ line: vi.fn(), step: vi.fn(), failure: vi.fn() })),
}));

const { groupWorldItems } = await import("../../../src/features/groupWorldItems");
const { AIError } = await import("../../../src/ai/types");

const work: WorkEntry = { id: "w1", title: "見本の作品", folderPath: "C:/works/w", registeredAt: "2026-12-30T00:00:00.000Z" };
const run = () => groupWorldItems(work, {} as unknown as AIRegistry);
const item = (id: number, name: string, category: WorldItem["category"] = "society"): WorldItem =>
  emptyWorldItem(`world_00${id}`, name, category);
const reply = (heading: string, items: number[]) => JSON.stringify({ groups: [{ heading, items }] });
const draft = () => state.draft as WorldGroupDraft;

beforeEach(() => {
  state.items = [item(1, "塩不足"), item(2, "塩の値段"), item(3, "塩田"), item(4, "祭り", "culture"), item(5, "夏祭り", "culture")];
  state.draft = { proposals: [], declined: [] };
  state.written = 0;
  state.replies = [];
  state.sent = [];
  state.during = undefined;
  window.showInformationMessage = vi.fn(async () => undefined) as never;
  window.showErrorMessage = vi.fn(async () => undefined) as never;
});

describe("世界観まとめ", () => {
  test("分類ごとに1回訊き、案だけを置く", async () => {
    state.replies = [reply("塩", [1, 2]), reply("祭り", [1, 2])];
    expect(await run()).toMatchObject({ proposals: 2, waiting: false, failed: 0, cancelled: false });
    expect(state.sent).toHaveLength(2);
    expect(draft().proposals.map((one) => [one.category, one.heading, one.ids])).toEqual([
      ["society", "塩", ["world_001", "world_002"]],
      ["culture", "祭り", ["world_004", "world_005"]],
    ]);
  });

  test("まだ選んでいない案があれば、AI に訊かない", async () => {
    state.draft = { proposals: [{ category: "society", heading: "塩", ids: ["world_001", "world_002"] }], declined: [] };
    expect(await run()).toMatchObject({ proposals: 1, waiting: true });
    expect(state.sent).toEqual([]);
  });

  test("読めない答えは数えて次へ進み、できた分の案は残す", async () => {
    state.replies = ["こわれた答え", reply("祭り", [1, 2])];
    expect(await run()).toMatchObject({ proposals: 1, failed: 1 });
    expect(draft().proposals).toHaveLength(1);
  });

  test("AIが使えない失敗なら、そこで止める", async () => {
    state.replies = [new AIError("鍵が違います", "authentication_failed"), reply("祭り", [1, 2])];
    expect(await run()).toMatchObject({ proposals: 0, failed: 1 });
    expect(state.sent).toHaveLength(1);
    expect(state.written).toBe(0);
    expect(window.showErrorMessage).toHaveBeenCalledTimes(1);
  });

  test("待つ間に作者が直した項目は、案に入れない", async () => {
    state.replies = [reply("塩", [1, 2, 3])];
    state.during = () => {
      state.items = (state.items as WorldItem[]).map((one) => (one.id === "world_002" ? { ...one, autoGenerated: false } : one));
    };
    await run();
    expect(draft().proposals[0].ids).toEqual(["world_001", "world_003"]);
  });

  test("まとめる項目が無ければ、そう知らせて終わる", async () => {
    state.items = [{ ...item(1, "塩不足"), autoGenerated: false }];
    expect(await run()).toBeUndefined();
    expect(window.showInformationMessage).toHaveBeenCalledTimes(1);
  });
});
