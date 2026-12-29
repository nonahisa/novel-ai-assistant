import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createExtractHarness, type ExtractHarness } from "../support/extractHarness";
import { answerConfirms, type ConfirmPicker } from "../support/confirmPicker";
import { window } from "../support/vscodeStub";
import { cancelItem } from "../../../src/views/dialogs";
import { settleLogWrites } from "../../../src/core/logger";
import { CHUNK_SIZE_MODE_MANUAL } from "../../../src/core/chunker";
import { emptyCharacter } from "../../../src/models/character";

/**
 * 作品全体の設定一括抽出を、始めるときに「速く」（短い話をまとめて送る）と「ていねいに」（1話ずつ送る）から
 * そのつど選ぶ（作者の答え 2026-12-24。設計書6.17.2「速く／ていねいに」）。
 */

let harness: ExtractHarness;
let confirms: ConfirmPicker;
/** 送り方の窓で選ぶ名前。undefined は Esc */
let pace: string | undefined;
/** 送り方の窓に出た行（出た回ごと） */
let asked: { label: string; description?: string; detail?: string }[][];
let providerPatch: object;
const originalPick = window.showQuickPick;

vi.mock("../../../src/ai/registry", () => ({
  ensureConfigured: async () => {
    const resolved = harness.resolved() as { provider: object };
    return { ...resolved, provider: Object.assign(resolved.provider, providerPatch) };
  },
}));
vi.mock("../../../src/features/offerSeparationRetraction", () => ({ offerSeparationRetraction: async () => undefined }));

const { extractCharacters } = await import("../../../src/features/extractCharacters");

const mark = (chapter: number): string => `しるし${"壱弐参肆伍"[chapter - 1]}の石`;
const episodeFile = (chapter: number): string => `本文/00${chapter}.txt`;
const episodeText = (chapter: number): string =>
  `旅人は長い坂を歩いた。${mark(chapter)}を拾って、ふところへ入れた。\n灯が手を振った。\n` +
  "旅人は橋のたもとで足を止め、遠くの山に雪が残っているのをしばらく見ていた。\n".repeat(4);
/** 送った回ごとに、入っていた話の番号 */
const sentEpisodes = (): number[][] =>
  harness.sent.map(({ userPrompt }) => [1, 2, 3, 4, 5].filter((chapter) => userPrompt.includes(mark(chapter))));
const run = (options: object = {}) => extractCharacters(harness.work, harness.registry(), options);
const EACH = [[1], [2], [3], [4], [5]];
const ALL = [[1, 2, 3, 4, 5]];

beforeEach(async () => {
  harness = await createExtractHarness();
  harness.answer = () => ({ characters: [] });
  pace = "ていねいに";
  asked = [];
  providerPatch = {};
  window.showQuickPick = (async (items: unknown) => {
    asked.push(items as { label: string }[]);
    return (items as { label: string }[]).find((item) => item.label === pace);
  }) as never;
  confirms = answerConfirms("実行");
  for (let chapter = 1; chapter <= 5; chapter++) await harness.put(episodeFile(chapter), episodeText(chapter));
});

afterEach(async () => {
  confirms.restore();
  window.showQuickPick = originalPick;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await settleLogWrites();
  await harness.dispose();
});

describe("作品全体の抽出を始めるときに、送り方を選ぶ", () => {
  test("「ていねいに」は1話ずつ、「速く」はこれまでどおりまとめて送る", async () => {
    expect(await run()).toBe("done");
    expect(sentEpisodes()).toEqual(EACH);

    await fsp.rm(nodePath.join(harness.root, ".aiwriter/cache"), { recursive: true });
    harness.sent.length = 0;
    pace = "速く";
    expect(await run()).toBe("done");
    expect(sentEpisodes()).toEqual(ALL);
    // そのつど選ぶ
    expect(asked).toHaveLength(2);
  });

  test("2つの行に、それぞれの時間の目安が出る。手元のAIでは回数を言わない", async () => {
    await run();
    expect(asked[0].slice(0, 2).map((item) => item.label)).toEqual(["速く", "ていねいに"]);
    for (const item of asked[0].slice(0, 2)) {
      expect(item.description).toMatch(/目安 \d+ 分程度/u);
      expect(item.description).not.toContain("回送");
    }
  });

  test("クラウドのAIなら、送る回数も出る", async () => {
    providerPatch = { id: "gemini", displayName: "Gemini" };
    await run();
    expect(asked[0][0].description).toContain("1回送信");
    expect(asked[0][1].description).toContain("5回送信");
  });

  test.each([
    { how: "Esc で閉じる", label: () => undefined },
    { how: "［取りやめる］を選ぶ", label: () => cancelItem().label },
  ])("$how と、何も送らず、取りやめになる", async ({ label }) => {
    pace = label();
    expect(await run()).toBe("cancelled");
    expect(harness.sent).toHaveLength(0);
    expect(confirms.shown).toHaveLength(0);
    await settleLogWrites();
    expect((await harness.read(".aiwriter/logs/actions.log")) ?? "").not.toContain("抽出を開始");
  });

  test("処理量の確認と操作の記録に、選んだ送り方が出る", async () => {
    await run();
    expect(JSON.stringify(confirms.shown[0])).toContain("ていねいに（1話ずつ）");
    await settleLogWrites();
    expect(await harness.read(".aiwriter/logs/actions.log")).toMatch(/抽出を開始.*ていねいに（1話ずつ）/u);
  });

  test("前に送った分は送り直さない。どちらで済んでいるかが行に出る", async () => {
    await run();
    await harness.put(episodeFile(6), "旅人は帰った。\n".repeat(20));
    harness.sent.length = 0;
    await run();
    expect(harness.sent).toHaveLength(1);
    await run();
    expect(harness.sent).toHaveLength(1);
    expect(asked[2][1].description).toContain("処理済み");
    expect(asked[2][0].description).not.toContain("処理済み");
  });

  test("1ファイルに全話が入っている原稿も、「ていねいに」なら1話ずつ送る", async () => {
    for (let chapter = 1; chapter <= 5; chapter++) await fsp.rm(nodePath.join(harness.root, episodeFile(chapter)));
    const collected = [1, 2, 3, 4, 5]
      .map(
        (chapter) =>
          `------------------------- エピソード${chapter}開始 -------------------------\n` +
          `【エピソードタイトル】\n第${chapter}話　題\n\n【本文】\n${episodeText(chapter)}`
      )
      .join("\n\n");
    await harness.put("本文/全話.txt", collected);
    await run();
    expect(sentEpisodes()).toEqual(EACH);
  });
});

describe("送り方を替えて回し直したとき", () => {
  /** 既にいる人物「灯」の、承認待ちの更新案 */
  const pendingOf = () => harness.readJson<Record<string, unknown>>(".aiwriter/pending-characters/char_001.json");
  const wave = "灯が手を振った。";

  beforeEach(async () => {
    const person = { ...emptyCharacter("char_001", "灯"), appearedChapters: [1] };
    await harness.put("設定/characters/char_001_灯.json", `${JSON.stringify(person, null, 2)}\n`);
  });

  test.each([
    ["ていねいに", "速く"],
    ["速く", "ていねいに"],
  ])("「%s」で承認待ちになった値と登場話数が、「%s」で消えない", async (first, second) => {
    pace = first;
    harness.answer = () => ({ characters: [{ name: "灯", appearance: "赤い外套", evidence: wave }] });
    await run();
    const before = await pendingOf();
    expect(before).toMatchObject({ appearance: "赤い外套" });

    pace = second;
    harness.answer = () => ({ characters: [{ name: "灯", affiliation: "坂の町", evidence: wave }] });
    await run();
    const after = await pendingOf();
    expect(after).toMatchObject({ appearance: "赤い外套", affiliation: "坂の町" });
    expect(after?.appearedChapters).toEqual(expect.arrayContaining(before?.appearedChapters as number[]));
  });

  test("同じ答えで回し直しても、残っている承認待ちを知らせ、「提案を見る」を出す", async () => {
    const shown: unknown[][] = [];
    const original = window.showInformationMessage;
    window.showInformationMessage = (async (...args: unknown[]) => {
      shown.push(args);
      return undefined;
    }) as never;
    try {
      harness.answer = () => ({ characters: [{ name: "灯", appearance: "赤い外套", evidence: wave }] });
      await run();
      expect(shown.at(-1)?.[0]).toContain("既存人物への更新 1名は承認待ちです");
      const before = await pendingOf();
      await run();
      expect(await pendingOf()).toEqual(before);
      expect(shown.at(-1)?.[0]).toContain("前からの承認待ちが1名");
      expect(shown.at(-1)).toContain("提案を見る");
    } finally {
      window.showInformationMessage = original;
    }
  });

  test("片方で済んだ話を送り直すなら、そのことが行に出る", async () => {
    await run();
    await run();
    expect(asked[1][0].description).toContain("済んだ話も読み直します");
    expect(asked[1][1].description).not.toContain("済んだ話も読み直します");
    // はじめての回には出さない
    expect(asked[0].map((item) => item.description).join()).not.toContain("済んだ話");
  });

  test("未保存があるときは、「AIは呼びません」と言わない（保存した話は送り直す）", async () => {
    await run();
    await run({ presave: { count: 1, save: async () => true } });
    expect(asked[1][1].description).toContain("処理済み");
    expect(asked[1][1].description).not.toContain("AIは呼びません");
  });

  test("「速く」で覚えた「以降は訊かない」は、「ていねいに」の処理量の確認を素通りさせない", async () => {
    const ai = [{ providerId: "ollama", model: "test-model", paid: false }];
    harness.settings["confirm.remembered"] = { "ai.run.extractCharacters": { answer: "実行", ai } };
    pace = "速く";
    await run();
    expect(confirms.shown).toHaveLength(0);
    pace = "ていねいに";
    await run();
    expect(confirms.shown).toHaveLength(1);
  });
});

describe("送り方を訊かないとき", () => {
  test("まとめない設定（1話ずつと同じ）なら、選んでも変わらないので訊かない", async () => {
    Object.assign(harness.settings, { chunkSizeMode: CHUNK_SIZE_MODE_MANUAL, chunkChars: 6000, mergeChunkChars: 0 });
    expect(await run()).toBe("done");
    expect(asked).toHaveLength(0);
    expect(sentEpisodes()).toEqual(EACH);
  });

  test("この話だけの抽出では訊かない", async () => {
    await run({ episode: { filePath: nodePath.join(harness.root, episodeFile(3)) } });
    expect(asked).toHaveLength(0);
    expect(sentEpisodes()).toEqual([[3]]);
  });

  test("種別ごとの抽出は、どちらかで全話を読んであれば、その答えから取り出す（AIを呼ばない）", async () => {
    await run();
    harness.sent.length = 0;
    asked = [];
    expect(await run({ kinds: ["locations"] })).toBe("done");
    expect(asked).toHaveLength(0);
    expect(harness.sent).toHaveLength(0);
  });

  test("種別ごとの抽出でも、まだ読んでいなければ選ぶ", async () => {
    await run({ kinds: ["locations"] });
    expect(asked).toHaveLength(1);
    expect(sentEpisodes()).toEqual(EACH);
  });
});
