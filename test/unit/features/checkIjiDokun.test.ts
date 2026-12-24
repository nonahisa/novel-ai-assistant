import { beforeEach, describe, expect, test, vi } from "vitest";
import { window, workspace } from "../support/vscodeStub";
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
  /** 一覧にはあるのに、開けない話 */
  unreadable: new Set<string>(),
  keepWords: [] as string[],
  /** 作者が［この字で通す］と決めた字（設計書6.9.4） */
  choices: [] as Array<{ group: string; kanji: string }>,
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
  readTextFile: vi.fn(async (filePath: string) => {
    if (state.unreadable.has(filePath)) throw new Error("EBUSY");
    return { text: state.sources[filePath] ?? "", hasConflictMarkers: false };
  }),
}));

vi.mock("../../../src/core/keepWordStore", () => ({
  KeepWordStore: class {
    async loadWords() {
      return state.keepWords.map((word) => ({ word }));
    }
  },
}));

vi.mock("../../../src/core/ijiDokunChoiceStore", () => ({
  IjiDokunChoiceStore: class {
    async load() {
      return { schemaVersion: 1, choices: state.choices };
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
/**
 * 同じ作品の別の話。「量る」「暑い」を書いているので、はかる・あつい の組は
 * 作品の中で字が混ざっている（A の絞りを通る。設計書6.9.4）
 */
const OTHER = "C:/works/w/000.txt";
const OTHER_BODY = "　体重を量った。\n　今日も暑い。";
/** 001.txt だけを見る（000.txt は字が混ざっているかを数える材料にだけなる） */
const ONLY_FILE = { filePaths: [FILE] };

beforeEach(() => {
  state.sent = [];
  state.replies = [];
  state.sources = { [OTHER]: OTHER_BODY, [FILE]: BODY };
  state.choices = [];
  state.conflicts = new Set();
  state.unreadable = new Set();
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
    const result = await checkIjiDokun(work, registry, ONLY_FILE);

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
    const echoed = await checkIjiDokun(work, registry, ONLY_FILE);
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
    const words = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(words?.issues).toEqual([]);
    expect(words?.rejectedCount).toBe(1);
  });

  test("控えにある問いは送らず、控えの答えから提案を組み直す", async () => {
    state.replies = [
      JSON.stringify({ answers: [{ id: 1, kanji: "量", quote: "重さを計って" }] }),
    ];
    await checkIjiDokun(work, registry, ONLY_FILE);
    expect(state.sent).toHaveLength(1);

    const again = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(state.sent).toHaveLength(1);
    expect(state.confirms).toBe(1);
    expect(again?.issues.map((i) => i.suggestion)).toEqual(["量って"]);
  });

  test("競合マーカーのある話と、直さない語を含む文は訊かない", async () => {
    state.keepWords = ["重さを計"];
    const kept = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(kept?.candidateCount).toBe(1);

    state.conflicts = new Set([FILE]);
    state.sent = [];
    const blocked = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(blocked?.candidateCount).toBe(0);
    expect(state.sent).toHaveLength(0);
  });

  test("レート上限は、示された時間だけ待って同じ回をやり直す（さくらで2回目から当たる）", async () => {
    state.replies = [
      // 待ち時間0秒を示す 429（待つのは余裕の1秒だけ）
      new AIError("レート上限", "rate_limited", undefined, 0),
      JSON.stringify({ answers: [{ id: 1, kanji: "量", quote: "重さを計って" }] }),
    ];
    const result = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(state.sent).toHaveLength(2);
    expect(state.sent[1].userPrompt).toBe(state.sent[0].userPrompt);
    expect(result?.failedBatches).toBe(0);
    expect(result?.issues.map((i) => i.suggestion)).toEqual(["量って"]);
  });

  test("A：作品の中でいつも同じ字で書いている組は訊かない（範囲が1話でも作品全体で数える）", async () => {
    // 000.txt を外すと、はかる（計だけ）・あつい（熱だけ）はどちらも混ざっていない
    state.sources = { [FILE]: BODY };
    const result = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(result?.candidateCount).toBe(0);
    expect(state.sent).toHaveLength(0);

    // 混ざっている話が範囲の外にあっても、作品全体で数えるので訊く
    state.sources = { [OTHER]: OTHER_BODY, [FILE]: BODY };
    const mixed = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(mixed?.candidateCount).toBe(2);
  });

  test("A を設定で切ると（novelai.ijiDokun.onlyMixed）、いつも同じ字の組も訊く", async () => {
    state.sources = { [FILE]: BODY };
    const original = workspace.getConfiguration;
    const asked: string[] = [];
    workspace.getConfiguration = (() => ({
      get: <T>(key: string, defaultValue: T): T => {
        asked.push(key);
        return (key === "ijiDokun.onlyMixed" ? false : defaultValue) as T;
      },
    })) as typeof workspace.getConfiguration;
    try {
      const result = await checkIjiDokun(work, registry, ONLY_FILE);
      expect(asked).toContain("ijiDokun.onlyMixed");
      expect(result?.candidateCount).toBe(2);
      expect(state.sent[0].userPrompt).toContain("【計って】");
    } finally {
      workspace.getConfiguration = original;
    }
  });

  test("A：「見る」は手がかりの語で絞る前に数える（診と混ざっていれば訊く）", async () => {
    // 手がかりの語（医者など）の無い文の「見」は2段目へ送らないが、混ざりの数えには入る
    state.sources = {
      [OTHER]: "　庭の花を見た。",
      [FILE]: "　医者が患者の喉を見て、薬を出した。\n　母の具合を医師が診た。",
    };
    const result = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(result?.candidateCount).toBe(2);

    // 「診」が無ければ、見だけ＝混ざっていない
    state.sources = {
      [OTHER]: "　庭の花を見た。",
      [FILE]: "　医者が患者の喉を見て、薬を出した。",
    };
    const unmixed = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(unmixed?.candidateCount).toBe(0);
  });

  test("B：［この字で通す］と決めた組と字は訊かない（同じ組の別の字は訊く）", async () => {
    state.choices = [{ group: "hakaru", kanji: "計" }];
    const result = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(result?.candidateCount).toBe(1);
    expect(state.sent[0].userPrompt).not.toContain("【計って】");
    expect(state.sent[0].userPrompt).toContain("【熱い】");
  });

  test("指摘は組と字を持つ（提案パネルの［この字で通す］が使う）", async () => {
    state.replies = [
      JSON.stringify({ answers: [{ id: 1, kanji: "量", quote: "重さを計って" }] }),
    ];
    const result = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(result?.issues[0]?.ijiDokun).toEqual({ groupId: "hakaru", kanji: "計" });
  });

  test("読めない答えは失敗として数え、控えに置かない", async () => {
    state.replies = ["わかりません"];
    const result = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(result?.failedBatches).toBe(1);
    expect(state.cache.size).toBe(0);
  });
});

describe("本文を読めなかった話（2026-12-24 の点検）", () => {
  test("飛ばした数を返す（黙ると「指摘 0件」と区別できない）", async () => {
    state.unreadable = new Set([FILE]);
    const result = await checkIjiDokun(work, registry);
    expect(result?.unreadableEpisodes).toBe(1);
  });

  test("字の混ざりを数えるためだけに読む話は、見ていない話に数えない", async () => {
    state.unreadable = new Set([OTHER]);
    const result = await checkIjiDokun(work, registry, ONLY_FILE);
    expect(result?.unreadableEpisodes).toBe(0);
  });
});
