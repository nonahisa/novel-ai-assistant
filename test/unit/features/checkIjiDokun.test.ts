import { beforeEach, describe, expect, test, vi } from "vitest";
import { window } from "../support/vscodeStub";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 異字同訓の機能の流れ（設計書6.9.4）。AI は作り物。見張ること：
 * - 送るのは拾った文だけで、本文全体は送らない
 * - 検算を通った答えだけが、出典つきの提案になる（指示の言葉・出力例が返っても出さない）
 * - 控えにある問いは送らず、控えの答えも毎回検算を通す
 * - 競合マーカーのある話・直さない語は訊かない
 */

const state = vi.hoisted(() => ({
  sent: [] as Array<{ userPrompt: string; schema: unknown }>,
  /** 呼ばれるたびに返す答え（無ければ空の answers） */
  replies: [] as Array<string | Error>,
  sources: {} as Record<string, string>,
  conflicts: new Set<string>(),
  keepWords: [] as string[],
  cache: new Map<string, unknown>(),
  confirms: 0,
}));

vi.mock("../../../src/core/memoMarkerStore", () => import("../support/memoMarkerStoreStub"));

vi.mock("../../../src/ai/registry", () => ({
  ensureConfigured: vi.fn(async () => ({
    provider: {
      id: "ollama",
      displayName: "Ollama",
      isPaid: false,
      async generate(request: { userPrompt: string; jsonSchema: unknown }) {
        state.sent.push({ userPrompt: request.userPrompt, schema: request.jsonSchema });
        const reply = state.replies.shift() ?? '{"answers":[]}';
        if (reply instanceof Error) throw reply;
        return {
          text: reply,
          truncated: false,
          elapsedMs: 1,
        };
      },
    },
    model: "test-model",
  })),
}));

vi.mock("../../../src/features/aiConnectivity", () => ({
  confirmProviderReachable: vi.fn(async () => true),
}));

vi.mock("../../../src/views/notify", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/views/notify")>();
  return {
    ...actual,
    confirmRun: vi.fn(async () => {
      state.confirms++;
      return true;
    }),
  };
});

vi.mock("../../../src/core/scanner", () => ({
  scanWork: vi.fn(async () => ({
    episodes: Object.keys(state.sources).map((filePath, index) => ({
      filePath,
      fileName: filePath.split("/").pop(),
      chapterStart: index + 1,
      chapterEnd: index + 1,
      hasConflictMarkers: state.conflicts.has(filePath),
    })),
  })),
}));

vi.mock("../../../src/core/textFile", () => ({
  readTextFile: vi.fn(async (filePath: string) => ({
    text: state.sources[filePath] ?? "",
    hasConflictMarkers: false,
  })),
}));

vi.mock("../../../src/core/keepWordStore", () => ({
  KeepWordStore: class {
    async loadWords() {
      return state.keepWords.map((word) => ({ word }));
    }
  },
}));

vi.mock("../../../src/core/chunkCache", () => ({
  ChunkCache: class {
    async load() {}
    get(key: string) {
      return state.cache.get(key);
    }
    async set(key: string, _base: unknown, value: unknown) {
      state.cache.set(key, value);
    }
    async save() {}
  },
}));

vi.mock("../../../src/features/aiTurn", () => ({
  withAiTurnProgress: async (
    _title: string,
    _options: unknown,
    task: (
      progress: { report: () => void },
      token: {
        isCancellationRequested: boolean;
        onCancellationRequested: (listener: () => void) => void;
      }
    ) => Promise<void>
  ) =>
    task(
      { report: vi.fn() },
      { isCancellationRequested: false, onCancellationRequested: vi.fn() }
    ),
}));

vi.mock("../../../src/core/logger", () => ({
  logStep: vi.fn(),
  logFailure: vi.fn(),
  useLogFile: vi.fn(),
  responseExcerptForLog: (text: string) => text.slice(0, 40),
  workLog: vi.fn(() => ({ line: vi.fn(), step: vi.fn(), failure: vi.fn() })),
}));

const { checkIjiDokun } = await import("../../../src/features/checkIjiDokun");
const { AIError } = await import("../../../src/ai/types");
const { IJI_DOKUN_SOURCE_URL } = await import("../../../src/core/ijiDokunTable");
const { IJI_DOKUN_JUDGE_EXAMPLE } = await import("../../../src/prompts/ijiDokunJudge");

const work: WorkEntry = {
  id: "w1",
  title: "試しの作品",
  folderPath: "C:/works/w",
  registeredAt: "2026-12-06T00:00:00.000Z",
};
const registry = {} as unknown as AIRegistry;
const FILE = "C:/works/w/001.txt";
const BODY = [
  "　長い前置きの段落がここにある。".repeat(10),
  "　朝、砂糖の重さを計ってから鍋に入れた。",
  "　八月の午後はひどく熱い。",
].join("\n");

beforeEach(() => {
  state.sent = [];
  state.replies = [];
  state.sources = { [FILE]: BODY };
  state.conflicts = new Set();
  state.keepWords = [];
  state.cache = new Map();
  state.confirms = 0;
  Object.assign(window, {
    showInformationMessage: vi.fn(async () => undefined),
    showWarningMessage: vi.fn(async () => undefined),
    showErrorMessage: vi.fn(async () => undefined),
  });
});

describe("異字同訓：拾った文だけを送り、検算を通った答えを出典つきで出す", () => {
  test("送るのは該当する文だけ。通った答えは字だけを替えた提案になる", async () => {
    state.replies = [
      JSON.stringify({
        answers: [
          { id: 1, kanji: "量", quote: "重さを計って" },
          { id: 2, kanji: "暑", quote: "ひどく熱い" },
        ],
      }),
    ];
    const result = await checkIjiDokun(work, registry);

    expect(state.sent).toHaveLength(1);
    expect(state.sent[0].userPrompt).toContain("【計って】");
    // 本文全体（前置きの段落）は送らない
    expect(state.sent[0].userPrompt).not.toContain("長い前置き");
    expect(result?.candidateCount).toBe(2);
    expect(result?.issues.map((i) => [i.line, i.target, i.suggestion])).toEqual([
      [2, "計って", "量って"],
      [3, "熱い", "暑い"],
    ]);
    for (const issue of result?.issues ?? []) {
      expect(issue.filePath).toBe(FILE);
      expect(issue.explanation).toContain(IJI_DOKUN_SOURCE_URL);
      expect(issue.confidence).toBe("medium");
    }
  });

  test("出力例や指示の言葉が返ってきても、提案にしない", async () => {
    state.replies = [
      IJI_DOKUN_JUDGE_EXAMPLE,
    ];
    const echoed = await checkIjiDokun(work, registry);
    expect(echoed?.issues).toEqual([]);

    state.cache = new Map();
    state.replies = [
      JSON.stringify({
        answers: [
          { id: 1, kanji: "答えない", quote: "重さを計って" },
          { id: 2, kanji: "そのまま", quote: "ひどく熱い" },
        ],
      }),
    ];
    const words = await checkIjiDokun(work, registry);
    expect(words?.issues).toEqual([]);
    expect(words?.rejectedCount).toBe(1);
  });

  test("控えにある問いは送らず、控えの答えから提案を組み直す", async () => {
    state.replies = [
      JSON.stringify({ answers: [{ id: 1, kanji: "量", quote: "重さを計って" }] }),
    ];
    await checkIjiDokun(work, registry);
    expect(state.sent).toHaveLength(1);

    const again = await checkIjiDokun(work, registry);
    expect(state.sent).toHaveLength(1);
    expect(state.confirms).toBe(1);
    expect(again?.issues.map((i) => i.suggestion)).toEqual(["量って"]);
  });

  test("競合マーカーのある話と、直さない語を含む文は訊かない", async () => {
    state.keepWords = ["重さを計"];
    const kept = await checkIjiDokun(work, registry);
    expect(kept?.candidateCount).toBe(1);

    state.conflicts = new Set([FILE]);
    state.sent = [];
    const blocked = await checkIjiDokun(work, registry);
    expect(blocked?.candidateCount).toBe(0);
    expect(state.sent).toHaveLength(0);
  });

  test("レート上限は、示された時間だけ待って同じ回をやり直す（さくらで2回目から当たる）", async () => {
    state.replies = [
      // 待ち時間0秒を示す 429（待つのは余裕の1秒だけ）
      new AIError("レート上限", "rate_limited", undefined, 0),
      JSON.stringify({ answers: [{ id: 1, kanji: "量", quote: "重さを計って" }] }),
    ];
    const result = await checkIjiDokun(work, registry);
    expect(state.sent).toHaveLength(2);
    expect(state.sent[1].userPrompt).toBe(state.sent[0].userPrompt);
    expect(result?.failedBatches).toBe(0);
    expect(result?.issues.map((i) => i.suggestion)).toEqual(["量って"]);
  });

  test("読めない答えは失敗として数え、控えに置かない", async () => {
    state.replies = ["わかりません"];
    const result = await checkIjiDokun(work, registry);
    expect(result?.failedBatches).toBe(1);
    expect(state.cache.size).toBe(0);
  });
});
