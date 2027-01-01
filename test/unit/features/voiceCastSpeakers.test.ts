import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AIRegistry } from "../../../src/ai/registry";
import { AIError } from "../../../src/ai/types";
import type { CastEntry, CastFile } from "../../../src/core/voiceCast";
import { absentFromEpisode } from "../../../src/core/voiceCastSpeakers";
import type { WorkEntry } from "../../../src/models/types";

/**
 * 台詞の話者を全部の話へ付ける（設計書6.42.6）。
 *
 * 動いたと言える条件：
 * 1. 話者の段だけを訊き、話ごとに保存する（気持ちは訊かない）
 * 2. 1話の失敗で止まらず、失敗した話の記録は変えない。やり直すと残りだけを送る
 * 3. 中止しても、済んだ話は残る
 * 4. 作者が直した行は、走っている間に直した分も残る
 */
const state = vi.hoisted(() => ({
  generate: vi.fn(),
  confirmRun: vi.fn(async (_message: string) => true),
  texts: new Map<string, string>(),
  conflicted: new Set<string>(),
  broken: new Set<string>(),
  cast: new Map<string, CastFile>(),
  chunkCache: new Map<string, unknown>(),
  people: [] as Array<{ id: string; name: string; aliases: string[]; speechStyle: string | null; narrates?: object }>,
  warnings: [] as string[],
  done: [] as string[],
  reported: [] as unknown[],
  cancel: undefined as (() => void) | undefined,
}));

vi.mock("../../../src/core/memoMarkerStore", () => import("../support/memoMarkerStoreStub"));
vi.mock("../../../src/ai/registry", () => ({
  AIRegistry: class {},
  ensureConfigured: async () => ({
    provider: { id: "ollama", displayName: "Ollama", isPaid: false, generate: state.generate },
    model: "gemma4:26b",
  }),
}));
vi.mock("../../../src/features/aiConnectivity", () => ({ confirmPaidUsage: vi.fn(), confirmProviderReachable: async () => true }));
vi.mock("../../../src/features/reportAIError", () => ({ reportAIError: (_l: string, error: unknown) => state.reported.push(error) }));
vi.mock("../../../src/features/aiTurn", () => ({
  withAiTurnProgress: async (_t: string, _o: unknown, task: (p: unknown, t: unknown) => Promise<void>) => {
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: (fn: () => void) => {
        state.cancel = () => {
          token.isCancellationRequested = true;
          fn();
        };
        return { dispose: () => undefined };
      },
    };
    await task({ report: () => undefined }, token);
  },
}));
vi.mock("../../../src/views/notify", () => ({
  confirmRun: state.confirmRun,
  notifyDone: (message: string) => state.done.push(message),
  warnWithLog: async (message: string) => void state.warnings.push(message),
  rememberLabel: () => "",
}));
vi.mock("../../../src/core/logger", () => ({
  logFailure: vi.fn(),
  logStep: vi.fn(),
  logLine: vi.fn(),
  responseExcerptForLog: (text: string) => text,
  useLogFile: vi.fn(),
}));
vi.mock("../../../src/core/scanner", () => ({
  scanWork: async () => ({
    episodes: [...state.texts.keys()].map((filePath) => ({
      filePath,
      fileName: filePath.split("/").pop(),
      hasConflictMarkers: state.conflicted.has(filePath),
    })),
  }),
}));
vi.mock("../../../src/core/textFile", () => ({ readTextFile: async (file: string) => ({ text: state.texts.get(file) }) }));
vi.mock("../../../src/core/chunkCache", () => ({
  ChunkCache: class {
    async load(): Promise<void> {}
    async save(): Promise<void> {}
    get(hash: string, base: unknown): unknown {
      return state.chunkCache.get(JSON.stringify([base, hash]));
    }
    async set(hash: string, base: unknown, value: unknown): Promise<void> {
      state.chunkCache.set(JSON.stringify([base, hash]), value);
    }
  },
}));
vi.mock("../../../src/core/characterStore", () => ({
  CharacterStore: class {
    async loadAll() {
      return { characters: state.people, errors: [] };
    }
  },
}));
vi.mock("../../../src/core/voiceCastStore", () => ({
  loadVoiceCast: async (_w: unknown, file: string) => {
    if (state.broken.has(file)) throw new Error("読めません");
    return { file: state.cast.get(file) ?? { version: 1, episode: file, entries: [] }, hash: "h" };
  },
  saveVoiceCast: async (_w: unknown, file: string, value: CastFile) => {
    state.cast.set(file, value);
    return "h";
  },
}));

const { assignSpeakersToEpisodes } = await import("../../../src/features/voiceCastSpeakers");
const work = { id: "w", title: "作品", folderPath: "/w" } as WorkEntry;
const run = () => assignSpeakersToEpisodes(work, {} as AIRegistry);
const speakers = (file: string): Array<string | null> => (state.cast.get(file)?.entries ?? []).map((entry) => entry.speakerName);
const reply = (speaker: string) => ({ text: JSON.stringify({ lines: [{ number: 1, speaker }] }) });

beforeEach(() => {
  state.generate.mockReset().mockResolvedValue(reply("灯"));
  state.confirmRun.mockClear().mockResolvedValue(true);
  state.texts = new Map([
    ["/w/1.txt", "「一話の台詞」\r\n灯と蓮がいた。\r\n"],
    ["/w/2.txt", "「二話の台詞」\n灯と蓮がいた。\n"],
    ["/w/3.txt", "「三話の台詞」\n灯と蓮がいた。\n"],
    ["/w/4.txt", "台詞の無い話。\n"],
  ]);
  state.conflicted.clear();
  state.broken.clear();
  state.cast.clear();
  state.chunkCache.clear();
  state.people = [
    { id: "a", name: "灯", aliases: [], speechStyle: null },
    { id: "r", name: "蓮", aliases: [], speechStyle: null },
  ];
  state.warnings = [];
  state.done = [];
  state.reported = [];
});

describe("台詞の話者を全部の話へ付ける", () => {
  test("話者の段だけを1区切り1回訊き、話ごとに保存する。2回目は送らず、書き直さない", async () => {
    expect(await run()).toMatchObject({ saved: 3, failedEpisodes: [], dialogues: 3, open: 0, cancelled: false });
    expect(state.generate).toHaveBeenCalledTimes(3);
    for (const [request] of state.generate.mock.calls) {
      expect(JSON.stringify(request.jsonSchema)).not.toContain("emotion");
      expect(request).toMatchObject({ disableThinking: true, temperature: 0 });
    }
    expect(state.confirmRun.mock.calls[0][0]).toContain("3話の台詞3個の話者を推定します。AIを3回呼びます");
    expect(state.cast.get("/w/1.txt")?.entries[0]).toMatchObject({ speakerName: "灯", source: "ai", emotionPending: true });
    expect(state.cast.has("/w/4.txt")).toBe(false);

    state.confirmRun.mockClear();
    expect(await run()).toMatchObject({ saved: 0, dialogues: 3 });
    expect(state.generate).toHaveBeenCalledTimes(3);
    expect(state.confirmRun).not.toHaveBeenCalled();
  });

  test("1話の失敗で止めない。その話は書かず、やり直すと残りだけを送る", async () => {
    state.generate.mockImplementation(async (request: { userPrompt: string }) =>
      request.userPrompt.includes("二話の台詞") ? { text: "ごめんなさい" } : reply("灯")
    );
    expect(await run()).toMatchObject({ saved: 2, failedEpisodes: ["/w/2.txt"] });
    expect(state.cast.has("/w/2.txt")).toBe(false);
    expect(state.warnings[0]).toMatch(/^1話で台詞の話者を推定できませんでした/);

    state.generate.mockReset().mockResolvedValue(reply("蓮"));
    expect(await run()).toMatchObject({ saved: 1, failedEpisodes: [] });
    expect(state.generate).toHaveBeenCalledTimes(1);
    expect(speakers("/w/2.txt")).toEqual(["蓮"]);
  });

  test("中止しても、済んだ話は残る", async () => {
    state.generate.mockImplementation(async (request: { userPrompt: string }) => {
      if (request.userPrompt.includes("二話の台詞")) {
        state.cancel?.();
        throw new AIError("中止", "aborted");
      }
      return reply("灯");
    });
    expect(await run()).toMatchObject({ saved: 1, cancelled: true, failedEpisodes: [] });
    expect(speakers("/w/1.txt")).toEqual(["灯"]);
    expect(state.generate).toHaveBeenCalledTimes(2);
  });

  test("鍵の失敗は1回で、繋がらない失敗は3回続いたら止め、知らせは1回だけ", async () => {
    state.generate.mockRejectedValue(new AIError("鍵", "authentication_failed"));
    await run();
    expect(state.generate).toHaveBeenCalledTimes(1);
    expect(state.reported).toHaveLength(1);

    state.texts.set("/w/5.txt", "「五話の台詞」");
    state.reported = [];
    state.generate.mockReset().mockRejectedValue(new AIError("届かない", "not_running"));
    await run();
    expect(state.generate).toHaveBeenCalledTimes(3);
    expect(state.reported).toHaveLength(1);
    expect(state.cast.size).toBe(0);
  });

  test("走っている間に作者が直した行も残す。全部を作者が決めた話は訊かない", async () => {
    const author: CastEntry = {
      quote: "「一話の台詞」", nth: 0, speakerId: "r", speakerName: "蓮", emotion: "平静", intensity: "中", source: "author",
    };
    const late: CastEntry = { ...author, quote: "「二話の台詞」" };
    state.cast.set("/w/1.txt", { version: 1, episode: "1.txt", entries: [author] });
    state.generate.mockImplementation(async (request: { userPrompt: string }) => {
      if (request.userPrompt.includes("二話の台詞")) state.cast.set("/w/2.txt", { version: 1, episode: "2.txt", entries: [late] });
      return reply("灯");
    });
    await run();
    expect(state.generate).toHaveBeenCalledTimes(2);
    expect(state.cast.get("/w/1.txt")?.entries).toEqual([author]);
    expect(state.cast.get("/w/2.txt")?.entries).toEqual([late]);
  });

  test("その話に名前も別名も出てこない人物は「不明」にする。語り手の印がある人物と、別名で出る人物は残す", async () => {
    state.texts = new Map([["/w/1.txt", "「一話の台詞」\n雨が降っていた。\n"]]);
    await run();
    expect(speakers("/w/1.txt")).toEqual([null]);
    // 控えは同じまま。検算は取り出すたびに行う
    state.people[0].narrates = {};
    await run();
    expect(speakers("/w/1.txt")).toEqual(["灯"]);
    delete state.people[0].narrates;
    state.texts.set("/w/1.txt", "「一話の台詞」\nあかりちゃんがいた。\n");
    state.people[0].aliases = ["あかりちゃん"];
    await run();
    expect(speakers("/w/1.txt")).toEqual(["灯"]);
  });

  test.each([["空白なし", "山田太郎が言った。"], ["姓だけ", "山田は言った。"], ["ルビ付き", "{山田|やまだ}{太郎|たろう}が言った。"], ["縦線のルビ", "｜山田《やまだ》は言った。"]])(
    "「山田 太郎」とだけ登録した人物は、本文の書き方が違っても出ているとみる：%s",
    (_name, text) => {
      expect(absentFromEpisode(text, { name: "山田 太郎", aliases: [] })).toBe(false);
      expect(absentFromEpisode("誰もいない。", { name: "山田 太郎", aliases: [] })).toBe(true);
    }
  );

  test("推定している間に話が差し込まれ、同じ名前のファイルが別の話になったら、書かない", async () => {
    state.generate.mockImplementationOnce(async () => {
      state.texts.set("/w/2.txt", "「差し込んだ話の台詞」\n灯と蓮がいた。\n");
      return reply("灯");
    });
    expect((await run())?.failedEpisodes).toEqual(["/w/2.txt"]);
    expect(state.cast.has("/w/2.txt")).toBe(false);
    expect(speakers("/w/3.txt")).toEqual(["灯"]);
    expect(state.warnings.join()).toContain("もう一度始める");
  });

  test("競合の印がある話・記録の壊れた話は訊く前に外し、外したことを先に言う", async () => {
    state.conflicted.add("/w/1.txt");
    state.broken.add("/w/2.txt");
    expect(await run()).toMatchObject({ saved: 1, skippedEpisodes: ["/w/1.txt", "/w/2.txt"] });
    expect(state.generate).toHaveBeenCalledTimes(1);
    expect(state.warnings[0]).toMatch(/2話は外しています/);
  });

  test("登場人物がいなければ訊かない。確認で取りやめたら何も書かない", async () => {
    state.confirmRun.mockResolvedValueOnce(false);
    expect(await run()).toBeUndefined();
    state.people = [];
    expect(await run()).toBeUndefined();
    expect(state.warnings[0]).toContain("登場人物が登録されていない");
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.cast.size).toBe(0);
  });
});
