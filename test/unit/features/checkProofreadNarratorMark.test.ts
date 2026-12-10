import { beforeEach, describe, expect, test, vi } from "vitest";
import { window } from "../support/vscodeStub";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorkEntry } from "../../../src/models/types";
import { emptyCharacter, type Character, type NarratorMark } from "../../../src/models/character";

/**
 * 推敲（製品の側）が、作者の「地の文の語り手」の印を**話ごと**に使う（設計書6.5.9・6.9.2）。
 *
 * - 名前のよじれは、その話の印の語り手で見る
 * - AIの視点の札の検算も、まとめたチャンクの中の話ごとに語り手を引く
 * - **AIへ送る文は、印を付けても1文字も変わらない**（控えの鍵を変えない根拠）
 *
 * AIは偽物。チャンクの結合と検算は本物を通す。MCP の側は `mcpNarratorSlips.test.ts`。
 */

const state = vi.hoisted(() => ({
  sent: [] as string[],
  answer: "",
  logged: [] as string[],
  sources: {} as Record<string, string>,
  people: [] as unknown[],
  /** 控えの鍵（`ChunkCache.get` に渡されたもの） */
  keys: [] as string[],
}));

vi.mock("../../../src/core/memoMarkerStore", () => import("../support/memoMarkerStoreStub"));
vi.mock("../../../src/ai/registry", () => ({
  ensureConfigured: vi.fn(async () => ({
    provider: {
      id: "sakura",
      displayName: "さくらのAI Engine",
      isPaid: true,
      async testConnection() {
        return { ok: true };
      },
      async generate(request: { userPrompt: string }) {
        state.sent.push(request.userPrompt);
        return { text: state.answer, truncated: false, elapsedMs: 1 };
      },
    },
    model: "test-model",
  })),
}));
vi.mock("../../../src/features/aiConnectivity", () => ({
  confirmProviderReachable: vi.fn(async () => true),
}));
vi.mock("../../../src/features/chunkSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/features/chunkSettings")>();
  return {
    ...actual,
    resolveModelInfoOrWarn: vi.fn(async () => ({
      contextWindow: 32768,
      tier: "high",
      parameterSize: "120B",
    })),
    // 2話が必ず1つのチャンクにまとまる大きさ
    readChunkSettings: vi.fn(() => ({ chunk: { chars: 1000, from: "model" }, mergeChars: 5000 })),
    describeChunkSettings: vi.fn(() => "（テストの決め打ち）"),
  };
});
vi.mock("../../../src/views/notify", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/views/notify")>();
  return {
    ...actual,
    confirmRun: vi.fn(async () => true),
    notifyDone: vi.fn(),
    suggestAction: vi.fn(async () => "run"),
  };
});
vi.mock("../../../src/core/scanner", () => ({
  scanWork: vi.fn(async () => ({
    episodes: Object.keys(state.sources).map((filePath, index) => ({
      filePath,
      fileName: filePath.split("/").pop(),
      chapterStart: index + 2,
      chapterEnd: index + 2,
    })),
  })),
}));
vi.mock("../../../src/core/textFile", () => ({
  readTextFile: vi.fn(async (filePath: string) => ({
    text: state.sources[filePath] ?? "",
    hasConflictMarkers: false,
  })),
  hashText: (text: string) => `hash-${text.length}`,
}));
vi.mock("../../../src/core/characterStore", () => ({
  CharacterStore: class {
    async loadAll() {
      return { characters: state.people, errors: [] };
    }
  },
}));
vi.mock("../../../src/core/keepWordStore", () => ({
  KeepWordStore: class {
    async loadWords() {
      return [];
    }
  },
}));
vi.mock("../../../src/core/workStyle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/core/workStyle")>();
  return { ...actual, readNarrativePerson: vi.fn(async () => "") };
});
vi.mock("../../../src/core/chunkCache", () => ({
  ChunkCache: class {
    async load() {}
    get(hash: string, key: unknown) {
      state.keys.push(JSON.stringify([hash, key]));
      return undefined;
    }
    async set() {}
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
  logStep: vi.fn((message: string) => state.logged.push(message)),
  logLine: vi.fn((message: string) => state.logged.push(message)),
  logFailure: vi.fn(),
  showLog: vi.fn(),
  useLogFile: vi.fn(),
  responseExcerptForLog: (text: string) => text.slice(0, 40),
  workLog: vi.fn(() => {
    const write = (message: string): void => {
      state.logged.push(message);
    };
    return { line: write, step: write, failure: vi.fn() };
  }),
}));

const { checkProofread } = await import("../../../src/features/checkProofread");

const work: WorkEntry = {
  id: "w1",
  title: "試しの作品",
  folderPath: "C:/works/w",
  registeredAt: "2026-12-10T00:00:00.000Z",
};
const registry = {} as unknown as AIRegistry;

function person(id: string, name: string, narrates?: NarratorMark): Character {
  return {
    ...emptyCharacter(id, name),
    firstPerson: { default: "僕", variants: [] },
    ...(narrates ? { narrates } : {}),
  };
}

const SECOND = "C:/works/w/002.txt";
const THIRD = "C:/works/w/003.txt";
/** 主人公と後輩がどちらも「僕」。第3話に「蓬田は」のよじれが1か所 */
const PLAIN = [person("char_001", "相沢春人"), person("char_002", "蓬田")];
const MARKED = [
  person("char_001", "相沢春人", { untilChapter: 2 }),
  person("char_002", "蓬田", { fromChapter: 3, untilChapter: 10 }),
];

beforeEach(() => {
  state.sent = [];
  state.keys = [];
  state.logged = [];
  state.answer = JSON.stringify({ issues: [] });
  const body =
    "　僕は窓口で先輩の戻りを待っていた。\n　僕は釣り銭を数え、僕の湯呑みを片づけた。\n　蓬田は湯を沸かした。\n";
  state.sources = { [SECOND]: body, [THIRD]: body };
  Object.assign(window, {
    showInformationMessage: vi.fn(async () => undefined),
    showWarningMessage: vi.fn(async () => undefined),
    showErrorMessage: vi.fn(async () => undefined),
  });
});

describe("推敲：作者の印を話ごとに使う", () => {
  test("名前のよじれは、その話の印の語り手で見る。送る文と控えの鍵は印の有無で変わらない", async () => {
    state.people = PLAIN;
    const plain = await checkProofread(work, registry);
    expect(plain?.issues).toEqual([]);
    const before = { sent: state.sent, keys: state.keys };
    expect(before.sent).toHaveLength(1);
    expect(before.keys.length).toBeGreaterThan(0);

    state.sent = [];
    state.keys = [];
    state.people = MARKED;
    const marked = await checkProofread(work, registry);
    expect(marked?.issues).toMatchObject([
      { filePath: THIRD, line: 3, original: "蓬田は", suggestion: "僕は", reason: "視点" },
    ]);
    expect(state.logged.join("\n")).toContain("語り手（作者の指定した話だけ）の名前が地の文に出る所 1件");
    expect({ sent: state.sent, keys: state.keys }).toEqual(before);
  });

  test("AIの視点の札は、まとめたチャンクの中の話ごとの語り手で検算する", async () => {
    const quiet =
      "　相沢春人は坂を上る。\n　相沢春人は灯りを見た。\n　店長は内心、この無口な配達員を気に入っていた。\n";
    state.sources = { [SECOND]: quiet, [THIRD]: quiet };
    state.people = MARKED;
    const issue = (line: number) => ({
      line,
      original: "店長は内心、この無口な配達員を気に入っていた。",
      suggestion: "",
      reason: "視点",
      explanation: "語りの中に、店長の「内心」が言い切られています",
      confidence: "medium",
    });
    state.answer = JSON.stringify({ issues: Array.from({ length: 8 }, (_, index) => issue(index + 1)) });
    const result = await checkProofread(work, registry);
    expect(state.sent).toHaveLength(1);
    // 第2話の語り手は相沢春人なので三人称の場面として落ちる。第3話の語り手は蓬田
    expect(new Set(result?.issues.map((entry) => entry.filePath))).toEqual(new Set([THIRD]));
  });
});
