import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createExtractHarness, type ExtractHarness } from "../support/extractHarness";
import { answerConfirms, type ConfirmPicker } from "../support/confirmPicker";
import { commands, statusBarMessages, workspace } from "../support/vscodeStub";
import { settleLogWrites } from "../../../src/core/logger";
import { registerProgressCancelCommand } from "../../../src/views/progress";
import { hashEpisode, type ExtractedIndex } from "../../../src/core/extractedIndex";
import { CHUNK_SIZE_MODE_MANUAL } from "../../../src/core/chunker";
import { ChunkCache } from "../../../src/core/chunkCache";
import { hashText } from "../../../src/core/hash";
import { characterExtractCacheKey } from "../../../src/core/knownCharacterNames";
import { BASE_SYSTEM_PROMPT, buildCharacterExtractPrompt } from "../../../src/prompts/characterExtract";
import { emptyCharacter, type Character } from "../../../src/models/character";

/**
 * 「設定一括抽出（この話）」（作者の頼み 2026-12-23「統合のエディターに、設定一括抽出が
 * いりますね」。範囲は「この話だけ」。設計書6.17.2）。
 *
 * **1話だけを回すと黙って壊れうる所**を、本物の台帳・本物の塊の切り方で見張る。偽物は AI だけ。
 *
 * - AI へ送る本文は、この話だけ。語り手は今までどおり全話から決める
 * - ほかの話から取った登場話数・値が、資料からも**承認待ちからも**消えない
 * - 作者の欄（作者メモ・確定させた人物・固定した呼称）を変えない
 */

let harness: ExtractHarness;
let confirms: ConfirmPicker;
/** 分けた記録の取り下げを持ちかけた回数（全話を読み切ったときだけ呼んでよい） */
const retraction = vi.hoisted(() => ({ calls: 0 }));

vi.mock("../../../src/ai/registry", () => ({
  ensureConfigured: async () => harness.resolved(),
}));
vi.mock("../../../src/features/offerSeparationRetraction", () => ({
  offerSeparationRetraction: async () => {
    retraction.calls += 1;
  },
}));

const { extractCharacters } = await import("../../../src/features/extractCharacters");

/** 話ごとの目印。**送った文に、どの話の本文が入ったか**をこれで見る */
const mark = (chapter: number): string => `しるし${"壱弐参肆伍陸漆捌玖"[chapter - 1]}の石`;

/** 1話ぶんの本文。`who` が地の文の一人称 */
function episodeText(chapter: number, extra = "", who = "俺"): string {
  return (
    `${who}は長い坂を歩いた。${mark(chapter)}を${who}は拾って、ふところへ入れた。\n` +
    `「行こう」と${who}は言った。\n灯が手を振った。\n${extra}` +
    `${who}は橋のたもとで足を止め、遠くの山に雪が残っているのをしばらく見ていた。\n`.repeat(4)
  );
}

const episodeFile = (chapter: number): string => `本文/00${chapter}.txt`;
const pathOf = (relative: string): string => nodePath.join(harness.root, relative);

/** 話ごとの答え。送った文に入っている目印の話だけを、話の順に返す */
let answers: Record<number, Record<string, unknown[]>>;

function answerByMark(userPrompt: string): unknown {
  const merged: Record<string, unknown[]> = { characters: [] };
  for (const [chapter, answer] of Object.entries(answers)) {
    if (!userPrompt.includes(mark(Number(chapter)))) continue;
    for (const [key, list] of Object.entries(answer)) {
      merged[key] = [...(merged[key] ?? []), ...list];
    }
  }
  return merged;
}

const WAVE = "灯が手を振った。";

/** 台帳へ直に置く人物 */
function person(id: string, name: string, patch: Partial<Character> = {}): Character {
  return { ...emptyCharacter(id, name), ...patch };
}

async function putLedger(character: Character): Promise<string> {
  const relative = `設定/characters/${character.id}_${character.name}.json`;
  await harness.put(relative, `${JSON.stringify(character, null, 2)}\n`);
  return relative;
}

async function putPending(
  character: Character,
  wrap?: { source?: string; reason?: string }
): Promise<void> {
  await harness.put(
    `.aiwriter/pending-characters/${character.id}.json`,
    `${JSON.stringify(wrap ? { ...wrap, character } : character, null, 2)}\n`
  );
}

async function readPending(
  id: string
): Promise<(Character & { character?: Character; source?: string; reason?: string }) | undefined> {
  return harness.readJson(`.aiwriter/pending-characters/${id}.json`);
}

/** 台帳の人物を全部読む（名前 → 中身） */
async function readLedger(): Promise<Record<string, Character>> {
  const files = await harness.list("設定/characters");
  const people: Record<string, Character> = {};
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const character = await harness.readJson<Character>(file);
    if (character?.name) people[character.name] = character;
  }
  return people;
}

/** 隣の話とまとめずに送る設定（全体の1話ぶんと、この話だけを1対1で比べるとき） */
function sendEachEpisode(): void {
  Object.assign(harness.settings, {
    chunkSizeMode: CHUNK_SIZE_MODE_MANUAL,
    chunkChars: 6000,
    mergeChunkChars: 0,
  });
}

const runEpisode = (relative: string, line?: number, options: object = {}) =>
  extractCharacters(harness.work, harness.registry(), {
    ...options,
    episode: { filePath: pathOf(relative), line },
  });

/** 作品全体。送り方は「速く」（まとめて送る、前からの形）。選ぶ窓は `extractPace.test.ts` が見る */
const runWhole = () => extractCharacters(harness.work, harness.registry(), { pace: "fast" });

const messages = (): string => harness.notices.map((notice) => notice.message).join("\n");

async function actionLog(): Promise<string> {
  await settleLogWrites();
  return (await harness.read(".aiwriter/logs/actions.log")) ?? "";
}

beforeEach(async () => {
  harness = await createExtractHarness();
  harness.answer = answerByMark;
  answers = {};
  retraction.calls = 0;
  confirms = answerConfirms("実行");
});

afterEach(async () => {
  confirms.restore();
  // 完了のあとに裏で動くもの（取り下げの持ちかけ・記録）を待ってから片づける
  await new Promise((resolve) => setTimeout(resolve, 0));
  await settleLogWrites();
  await harness.dispose();
});

describe("AI へ送るのは、この話の本文だけ", () => {
  beforeEach(async () => {
    for (let chapter = 1; chapter <= 5; chapter++) {
      await harness.put(episodeFile(chapter), episodeText(chapter, "", chapter === 3 ? "余" : "俺"));
    }
    await putLedger(
      person("char_001", "アジャーノ", { firstPerson: { default: "俺", variants: [] } })
    );
  });

  test("ほかの話の本文が1字も入らない（作品全体なら5話まとめて送る設定でも）", async () => {
    expect(await runEpisode(episodeFile(3))).toBe("done");

    expect(harness.sent).toHaveLength(1);
    const { userPrompt } = harness.sent[0];
    expect(userPrompt).toContain(mark(3));
    for (const other of [1, 2, 4, 5]) expect(userPrompt).not.toContain(mark(other));
    // ほかの話の地の文は「俺」。この話の本文の欄に混ざっていないことも見る
    expect(userPrompt).not.toContain("俺は長い坂を歩いた");
  });

  test("語り手は全話から決める。頼み方の文は、全体を1話ずつ送ったときの3話目と同じ", async () => {
    sendEachEpisode();
    expect(await runWhole()).toBe("done");
    const whole = harness.sent.map((entry) => entry.userPrompt);
    expect(whole).toHaveLength(5);
    // 3話目だけ地の文が「余」。1話の本文だけで決めると「余」の人の作品になり、この断りが消える
    expect(whole[2]).toContain("【地の文の語り手についての注意】");

    await fsp.rm(pathOf(".aiwriter/cache"), { recursive: true });
    harness.sent.length = 0;
    expect(await runEpisode(episodeFile(3))).toBe("done");

    expect(harness.sent.map((entry) => entry.userPrompt)).toEqual([whole[2]]);
  });

  test("鍵も同じ。1話だけで1回に送ってあった答えは、AI を呼ばずに使い回す", async () => {
    sendEachEpisode();
    await runWhole();
    harness.sent.length = 0;

    expect(await runEpisode(episodeFile(3))).toBe("done");

    expect(harness.sent).toHaveLength(0);
    expect(messages()).toContain("設定資料の抽出（この話：第3話）");
    expect(messages()).toContain("AIは呼ばず");
  });

  test("隣とまとめて送った答えは使えない（この話を1回送る）", async () => {
    await runWhole();
    expect(harness.sent).toHaveLength(1);
    harness.sent.length = 0;

    await runEpisode(episodeFile(3));

    expect(harness.sent).toHaveLength(1);
  });

  test("1話が長ければ、その話だけを分けて送る", async () => {
    Object.assign(harness.settings, {
      chunkSizeMode: CHUNK_SIZE_MODE_MANUAL,
      chunkChars: 1500,
      mergeChunkChars: 1500,
    });
    await harness.put(
      episodeFile(3),
      episodeText(3) + "余は歩き続けた。日が暮れても余は足を止めなかった。\n".repeat(120)
    );

    await runEpisode(episodeFile(3));

    expect(harness.sent.length).toBeGreaterThan(1);
    for (const { userPrompt } of harness.sent) {
      for (const other of [1, 2, 4, 5]) expect(userPrompt).not.toContain(mark(other));
    }
  });
});

describe("作品全体の一括抽出は変わらない", () => {
  test("5話まとめた1つの塊で、頼み方の文も控えの鍵も、これまでと同じ組み方", async () => {
    const texts: string[] = [];
    for (let chapter = 1; chapter <= 5; chapter++) {
      texts.push(episodeText(chapter));
      await harness.put(episodeFile(chapter), texts[chapter - 1]);
    }
    const narrator = person("char_001", "アジャーノ", {
      firstPerson: { default: "俺", variants: [] },
    });
    await putLedger(narrator);

    await runWhole();

    const body = texts.join("\n\n");
    expect(harness.sent).toEqual([
      {
        systemPrompt: BASE_SYSTEM_PROMPT,
        userPrompt: buildCharacterExtractPrompt({
          chunkText: body,
          chapterLabel: "第1話〜第5話（5話）",
          knownCharacterNames: ["アジャーノ"],
        }),
      },
    ]);
    const cache = new ChunkCache(harness.work);
    await cache.load();
    expect(cache.size).toBe(1);
    expect(
      cache.get(hashText(body), characterExtractCacheKey("ollama", "test-model", [narrator]))
    ).toEqual({ characters: [] });
  });
});

describe("登場話数・初出・別名が崩れない", () => {
  /** 5話まで抽出してあって、承認も済んだ人物 */
  const upTo = (chapters: number[], patch: Partial<Character> = {}): Character =>
    person("char_001", "灯", {
      appearedChapters: chapters,
      summary: "坂の町の案内人",
      relations: [{ name: "アジャーノ", relation: "友人", firstChapter: chapters[0] }],
      ...patch,
    });

  beforeEach(async () => {
    for (let chapter = 1; chapter <= 7; chapter++) {
      await harness.put(episodeFile(chapter), episodeText(chapter));
      answers[chapter] = {
        characters: [{ name: "灯", affiliation: `組${chapter}`, evidence: WAVE }],
      };
    }
  });

  test("1〜5話を抽出済みの作品で第3話だけを回し直しても、ほかの話の登場話数が消えない", async () => {
    const file = await putLedger(upTo([1, 2, 3, 4, 5]));
    const before = await harness.read(file);

    expect(await runEpisode(episodeFile(3))).toBe("done");

    // 台帳は書き換えない（既にいる人物の変更は承認待ち）
    expect(await harness.read(file)).toBe(before);
    const pending = await readPending("char_001");
    expect(pending?.appearedChapters).toEqual([1, 2, 3, 4, 5]);
    expect(pending?.affiliation).toBe("組3");
    expect(pending?.summary).toBe("坂の町の案内人");
  });

  test("まだ承認していない更新案があっても、その中の話と値が消えない", async () => {
    // 全体の抽出のあと、作者が承認する前に第3話だけを回し直した形。
    // 更新案のファイルは人物ごとに1つなので、台帳だけから作り直すと先の案を上書きで消す
    await putLedger(upTo([1]));
    await putPending(
      upTo([1, 2, 3, 4, 5], {
        appearance: "赤い外套",
        addressTerms: [
          {
            targetName: "アジャーノ",
            targetId: null,
            forms: [
              {
                term: "アジャ",
                category: null,
                context: null,
                firstChapter: 5,
                lastChapter: 5,
                status: "current",
                evidence: null,
              },
            ],
            authorLocked: false,
          },
        ],
      })
    );

    await runEpisode(episodeFile(3));

    const pending = await readPending("char_001");
    expect(pending?.appearedChapters).toEqual([1, 2, 3, 4, 5]);
    expect(pending?.appearance).toBe("赤い外套");
    expect(pending?.addressTerms[0]?.forms[0]?.term).toBe("アジャ");
    // この話で読んだ分は入っている
    expect(pending?.affiliation).toBe("組3");
  });

  test("第6話を足して第6話だけ回すと、登場話数に6が足され、初出は変わらない", async () => {
    await putLedger(upTo([1, 2, 3, 4, 5]));

    await runEpisode(episodeFile(6));

    const pending = await readPending("char_001");
    expect(pending?.appearedChapters).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Math.min(...(pending?.appearedChapters ?? []))).toBe(1);
    expect(pending?.relations).toEqual([
      { name: "アジャーノ", relation: "友人", firstChapter: 1 },
    ]);
  });

  test("承認しないまま第6話・第7話と続けて回しても、両方が残る", async () => {
    await putLedger(upTo([1, 2, 3, 4, 5]));

    await runEpisode(episodeFile(6));
    await runEpisode(episodeFile(7));

    const pending = await readPending("char_001");
    expect(pending?.appearedChapters).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const affiliations = pending?.changes
      .filter((change) => change.field === "affiliation")
      .map((change) => change.value);
    expect(affiliations).toEqual(["組6", "組7"]);
  });

  test("第1話を後から回すと、初出が正しくなる（関係と呼称の始まりの話も）", async () => {
    await putLedger(
      upTo([2, 3], {
        addressTerms: [
          {
            targetName: "アジャーノ",
            targetId: null,
            forms: [
              {
                term: "アジャ",
                category: null,
                context: null,
                firstChapter: 2,
                lastChapter: 3,
                status: "current",
                evidence: null,
              },
            ],
            authorLocked: false,
          },
        ],
      })
    );
    await harness.put(episodeFile(1), episodeText(1, "「アジャ、待って」と灯は言った。\n"));
    answers[1] = {
      characters: [
        {
          name: "灯",
          evidence: WAVE,
          relations: [{ name: "アジャーノ", relation: "友人" }],
          addressTerms: [
            { targetName: "アジャーノ", term: "アジャ", evidence: "「アジャ、待って」と灯は言った。" },
          ],
        },
      ],
    };

    await runEpisode(episodeFile(1));

    const pending = await readPending("char_001");
    expect(pending?.appearedChapters).toEqual([1, 2, 3]);
    expect(pending?.relations[0]).toMatchObject({ relation: "友人", firstChapter: 1 });
    expect(pending?.addressTerms[0]?.forms[0]).toMatchObject({ firstChapter: 1, lastChapter: 3 });
  });

  test("別名で返ってきた人物を、新しい人物にしない", async () => {
    await putLedger(person("char_001", "月島 灯", { aliases: ["灯"], appearedChapters: [1, 2] }));

    await runEpisode(episodeFile(3));

    expect(Object.keys(await readLedger())).toEqual(["月島 灯"]);
    const pending = await readPending("char_001");
    expect(pending?.name).toBe("月島 灯");
    expect(pending?.aliases).toEqual(["灯"]);
    expect(pending?.appearedChapters).toEqual([1, 2, 3]);
  });

  test("名前を直す案が承認待ちにあっても、その案を残したまま同じ人物に足す", async () => {
    // プロットモードで選んだ名前へ直す案（役名「案内人」→「灯」）。役名でも新しい名前でも同じ人
    await putLedger(person("char_001", "案内人", { appearedChapters: [1] }));
    await putPending(person("char_001", "灯", { appearedChapters: [1], role: "案内人" }), {
      source: "plot",
      reason: "プロットモードで選んだ名前に直します",
    });

    await runEpisode(episodeFile(3));

    expect(Object.keys(await readLedger())).toEqual(["案内人"]);
    const pending = await readPending("char_001");
    expect(pending?.source).toBe("plot");
    expect(pending?.reason).toBe("プロットモードで選んだ名前に直します");
    expect(pending?.character?.name).toBe("灯");
    expect(pending?.character?.role).toBe("案内人");
    expect(pending?.character?.appearedChapters).toEqual([1, 3]);
    // 引き当てのために足した呼び名を、案に残さない
    expect(pending?.character?.aliases).toEqual([]);
  });

  test("読めない更新案は上書きせず、そのことを言う", async () => {
    await putLedger(upTo([1, 2]));
    await harness.put(".aiwriter/pending-characters/char_001.json", "{ 壊れている");

    await runEpisode(episodeFile(3));

    expect(await harness.read(".aiwriter/pending-characters/char_001.json")).toBe("{ 壊れている");
    // 届いていないことを、件数より先に、警告で言う
    const notice = harness.notices.find((entry) => entry.message.includes("読み込めない更新案"));
    expect(notice?.kind).toBe("warning");
    expect(notice?.message).toMatch(/の結果\n灯 の変更は承認待ちにしていません。/);
  });

  test("合わせる直前に人物設定が読めなくなったら、保存せずに理由を言う", async () => {
    await putLedger(upTo([1, 2]));
    const answer = harness.answer;
    harness.answer = (prompt) => {
      writeNow("設定/characters/char_009_澪.json", "{ 壊れている");
      return answer(prompt);
    };

    expect(await runEpisode(episodeFile(3))).toBe("failed");

    expect(await readPending("char_001")).toBeUndefined();
    expect(messages()).toContain("結果は保存していません");
    expect(messages()).toContain("char_009_澪.json");
  });

  test("AI を待つあいだに作者が承認した分を、古い台帳へ戻さない", async () => {
    await putLedger(upTo([1, 2]));
    const answer = harness.answer;
    harness.answer = (prompt) => {
      const approved = JSON.stringify(upTo([1, 2, 4, 5], { role: "案内人" }), null, 2);
      // 答えを作っているあいだに、台帳が新しくなった
      writeNow("設定/characters/char_001_灯.json", approved);
      return answer(prompt);
    };

    await runEpisode(episodeFile(3));

    const pending = await readPending("char_001");
    expect(pending?.appearedChapters).toEqual([1, 2, 3, 4, 5]);
    expect(pending?.role).toBe("案内人");
  });
});

/** 答えを作る途中（待てない所）で書く */
function writeNow(relative: string, text: string): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("node:fs") as typeof import("node:fs");
  fs.writeFileSync(pathOf(relative), text, "utf8");
}

describe("作者の書いた欄を変えない", () => {
  beforeEach(async () => {
    for (let chapter = 1; chapter <= 3; chapter++) {
      await harness.put(
        episodeFile(chapter),
        episodeText(chapter, "「アジャーノ様」と灯は言った。\n")
      );
    }
    answers[3] = {
      characters: [
        {
          name: "灯",
          affiliation: "組3",
          evidence: WAVE,
          addressTerms: [
            {
              targetName: "アジャーノ",
              term: "アジャーノ様",
              evidence: "「アジャーノ様」と灯は言った。",
            },
          ],
        },
      ],
    };
  });

  const locked = {
    targetName: "アジャーノ",
    targetId: null,
    forms: [
      {
        term: "先輩",
        category: null,
        context: null,
        firstChapter: 1,
        lastChapter: 2,
        status: "current" as const,
        evidence: null,
      },
    ],
    authorLocked: true,
  };

  test("作者メモ・書き出しの備考・固定した呼称は、更新案でもそのまま", async () => {
    const file = await putLedger(
      person("char_001", "灯", {
        appearedChapters: [1, 2],
        authorNotes: "実は姉",
        exportNote: "絵師さんへ：赤で",
        addressTerms: [locked],
      })
    );
    const before = await harness.read(file);

    await runEpisode(episodeFile(3));

    expect(await harness.read(file)).toBe(before);
    const pending = await readPending("char_001");
    expect(pending?.affiliation).toBe("組3");
    expect(pending?.authorNotes).toBe("実は姉");
    expect(pending?.exportNote).toBe("絵師さんへ：赤で");
    expect(pending?.addressTerms).toEqual([locked]);
  });

  test("更新案を積んだあとに作者が書いた欄・固定した呼称は、いまの台帳のものを使う", async () => {
    await putLedger(
      person("char_001", "灯", {
        appearedChapters: [1, 2],
        authorNotes: "あとから書いたメモ",
        exportNote: "あとから書いた備考",
        addressTerms: [locked],
      })
    );
    await putPending(
      person("char_001", "灯", {
        appearedChapters: [1, 2],
        role: "案内人",
        addressTerms: [{ ...locked, authorLocked: false, forms: [] }],
      })
    );

    await runEpisode(episodeFile(3));

    const pending = await readPending("char_001");
    expect(pending?.role).toBe("案内人");
    expect(pending?.authorNotes).toBe("あとから書いたメモ");
    expect(pending?.exportNote).toBe("あとから書いた備考");
    expect(pending?.addressTerms).toEqual([locked]);
  });

  test("作者が確定させた人物は、登場話数の追記だけ", async () => {
    const author = person("char_001", "灯", {
      autoGenerated: false,
      affiliation: "作者の決めた組",
      appearedChapters: [1, 2],
    });
    const file = await putLedger(author);
    const before = await harness.read(file);

    await runEpisode(episodeFile(3));

    expect(await harness.read(file)).toBe(before);
    expect(await readPending("char_001")).toEqual({ ...author, appearedChapters: [1, 2, 3] });
  });

  test("確定させる前の抽出の案が残っていても、AI の値を持ち越さない（話数だけ合わせる）", async () => {
    const author = person("char_001", "灯", {
      autoGenerated: false,
      affiliation: "作者の決めた組",
      appearedChapters: [1],
    });
    await putLedger(author);
    await putPending(
      person("char_001", "灯", { affiliation: "AI の読んだ組", appearedChapters: [1, 2] })
    );

    await runEpisode(episodeFile(3));

    expect(await readPending("char_001")).toEqual({ ...author, appearedChapters: [1, 2, 3] });
  });
});

describe("値の食い違いの扱い（設計書6.18）は、作品全体のときと同じ", () => {
  /**
   * 第1話：黒髪・紹介A／第2話：銀髪（違う話＝作中の変化）・紹介B／
   * 第3話：同じ話の中で所属が2つ（食い違い）・場所と世界観
   */
  beforeEach(async () => {
    sendEachEpisode();
    for (let chapter = 1; chapter <= 3; chapter++) {
      await harness.put(
        episodeFile(chapter),
        episodeText(
          chapter,
          "灯の髪は黒かった。灯の髪は銀色だった。灯は北の砦の兵だった。灯は南の砦の兵だった。" +
            "霧の谷は一年中霧が出る。魔石は夜に光る。\n"
        )
      );
    }
    answers = {
      1: {
        characters: [{ name: "灯", appearance: "黒髪", summary: "坂の町の娘", evidence: "灯の髪は黒かった。" }],
        locations: [{ name: "霧の谷", description: "霧の深い谷", evidence: "霧の谷は一年中霧が出る。" }],
      },
      2: {
        characters: [
          { name: "灯", appearance: "銀色の髪", summary: "砦に仕える兵士", evidence: "灯の髪は銀色だった。" },
        ],
        locations: [{ name: "霧の谷", region: "北方", evidence: "霧の谷は一年中霧が出る。" }],
      },
      3: {
        characters: [
          { name: "灯", affiliation: "北の砦", evidence: "灯は北の砦の兵だった。" },
          { name: "灯", affiliation: "南の兵団", evidence: "灯は南の砦の兵だった。" },
        ],
        locations: [{ name: "霧の谷", evidence: "霧の谷は一年中霧が出る。" }],
      },
    };
  });

  /** 比べない欄（書いた時刻） */
  const comparable = (record: object | undefined): unknown =>
    JSON.parse(JSON.stringify(record ?? null), (key, value) =>
      key === "updatedAt" || key === "createdAt" ? undefined : value
    );

  const readLocation = async (): Promise<object | undefined> => {
    const file = (await harness.list("設定/locations")).find((entry) => entry.endsWith(".json"));
    return file ? harness.readJson(file) : undefined;
  };

  test("1話ずつ3回回した結果が、まとめて1回回した結果と同じ", async () => {
    await runWhole();
    const wholePerson = (await readLedger())["灯"];
    const wholeLocation = await readLocation();
    // 前提：この材料で、変化と食い違いの両方が実際に起きている
    expect(wholePerson.appearance).toBe("銀色の髪");
    expect(wholePerson.changes.filter((change) => change.field === "appearance")).toHaveLength(2);
    expect(wholePerson.conflicts.map((conflict) => conflict.field)).toContain("affiliation");

    await fsp.rm(pathOf("設定"), { recursive: true });
    await fsp.rm(pathOf(".aiwriter"), { recursive: true });
    for (const chapter of [1, 2, 3]) expect(await runEpisode(episodeFile(chapter))).toBe("done");

    // 1話目で新しく作られ、2・3話目の変更は承認待ちに重なっている
    const pending = await readPending("char_001");
    expect(comparable(pending)).toEqual(comparable(wholePerson));
    expect(comparable(await readLocation())).toEqual(comparable(wholeLocation));
  });

  test("話の順に回さなくても、本体の値はいちばん後ろの話のもの", async () => {
    for (const chapter of [2, 1]) await runEpisode(episodeFile(chapter));

    const pending = await readPending("char_001");
    expect(pending?.appearedChapters).toEqual([1, 2]);
    expect(pending?.appearance).toBe("銀色の髪");
    expect(
      pending?.changes
        .filter((change) => change.field === "appearance")
        .map((change) => [change.value, change.chapters])
    ).toEqual(
      expect.arrayContaining([
        ["黒髪", [1]],
        ["銀色の髪", [2]],
      ])
    );
  });
});

describe("全話が1ファイルの原稿は、カーソルのある話だけ", () => {
  const FILE = "本文/全話.txt";
  /** 区切り行と頭書きのある合本 */
  const collected = (chapters: number[]): string =>
    chapters
      .map(
        (chapter) =>
          `------------------------- エピソード${chapter}開始 -------------------------\n` +
          `【エピソードタイトル】\n第${chapter}話　題\n\n【本文】\n${episodeText(chapter)}`
      )
      .join("\n");

  const lineOf = (text: string, needle: string): number =>
    text.slice(0, text.indexOf(needle)).split("\n").length;

  beforeEach(() => {
    for (let chapter = 1; chapter <= 3; chapter++) {
      answers[chapter] = { characters: [{ name: "灯", evidence: WAVE }] };
    }
  });

  test("カーソルのある話だけを送り、登場話数もその話になる", async () => {
    const text = collected([1, 2, 3]);
    await harness.put(FILE, text);

    expect(await runEpisode(FILE, lineOf(text, mark(2)))).toBe("done");

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].userPrompt).toContain(mark(2));
    expect(harness.sent[0].userPrompt).not.toContain(mark(1));
    expect(harness.sent[0].userPrompt).not.toContain(mark(3));
    expect((await readLedger())["灯"].appearedChapters).toEqual([2]);
    expect(messages()).toContain("第2話");
  });

  test.each(["エピソード2開始", "【エピソードタイトル】\n第2話", "第2話　題", "【本文】\n俺は長い坂を歩いた。しるし弐の石"])(
    "話の頭（%j）にカーソルがあれば、前の話ではなくその下の話を送る",
    async (needle) => {
      const text = collected([1, 2, 3]);
      expect(text).toContain(needle);
      await harness.put(FILE, text);

      expect(await runEpisode(FILE, lineOf(text, needle))).toBe("done");

      expect(harness.sent).toHaveLength(1);
      expect(harness.sent[0].userPrompt).toContain(mark(2));
      expect(harness.sent[0].userPrompt).not.toContain(mark(1));
      expect(messages()).toContain("第2話");
    }
  );

  test("前の話の終わりの行（区切りの1つ上）は、前の話のまま。1話目の頭より上は1話目", async () => {
    const text = `【タイトル】\n見本の作品\n\n${collected([1, 2, 3])}`;
    await harness.put(FILE, text);

    expect(await runEpisode(FILE, lineOf(text, "エピソード2開始") - 1)).toBe("done");
    expect(harness.sent[0].userPrompt).toContain(mark(1));
    expect(await runEpisode(FILE, 1)).toBe("done");
    expect(messages()).not.toContain("第2話");
  });

  test.each([undefined, 0, -1])("カーソルの行が %s なら、送らずに理由を言って止める", async (line) => {
    await harness.put(FILE, collected([1, 2, 3]));

    expect(await runEpisode(FILE, line)).toBe("failed");

    expect(harness.sent).toHaveLength(0);
    expect(confirms.shown).toHaveLength(0);
    expect(messages()).toContain("全話.txt");
    expect(messages()).toContain("カーソル");
  });

  test("未保存で行がずれていても、確認に出る話と送る話が同じ", async () => {
    // 作者が第1話の頭に長く書き足して、まだ保存していない。ディスクの行で数えると第3話に見える
    const saved = collected([1, 2, 3]);
    const file = await harness.put(FILE, saved);
    const typed = saved.replace(mark(1), `${"書き足した行。\n".repeat(12)}${mark(1)}`);
    const line = lineOf(typed, mark(2));
    const document = {
      uri: { fsPath: file },
      isDirty: true,
      getText: () => typed,
    };
    workspace.textDocuments = [document];
    const presave = {
      count: 1,
      save: async () => {
        await harness.put(FILE, typed);
        document.isDirty = false;
        return true;
      },
    };

    expect(await runEpisode(FILE, line, { presave })).toBe("done");

    expect(confirms.shown).toHaveLength(1);
    expect(confirms.shown[0].flat).toContain("第2話");
    expect(confirms.shown[0].flat).toContain("未保存の 1 件を保存してから実行します");
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].userPrompt).toContain(mark(2));
    expect(harness.sent[0].userPrompt).not.toContain(mark(1));
  });

  test("取り込んだ話の記録には書かない（ほかの話まで済んだことになるため）", async () => {
    const text = collected([1, 2, 3]);
    await harness.put(FILE, text);
    const index: ExtractedIndex = { version: 1, files: { "本文/全話.txt": "前の指紋" } };
    await harness.put(".aiwriter/extracted.json", JSON.stringify(index));

    await runEpisode(FILE, lineOf(text, mark(2)));

    expect(await harness.readJson(".aiwriter/extracted.json")).toEqual(index);
  });
});

describe("止めるとき", () => {
  const CONFLICTED = `<<<<<<< HEAD\n${"俺は右へ行った。"}\n=======\n俺は左へ行った。\n>>>>>>> theirs\n`;

  beforeEach(async () => {
    for (let chapter = 1; chapter <= 3; chapter++) {
      await harness.put(episodeFile(chapter), episodeText(chapter));
    }
  });

  test("この話に競合の印があれば、送らずに止める", async () => {
    await harness.put(episodeFile(2), CONFLICTED);

    expect(await runEpisode(episodeFile(2))).toBe("failed");

    expect(harness.sent).toHaveLength(0);
    expect(confirms.shown).toHaveLength(0);
    expect(messages()).toContain("002.txt");
    expect(messages()).toContain("どちらの文を残すか決まっていない");
  });

  test("競合を直してまだ保存していないなら、［実行］の保存のあとで送る", async () => {
    const file = await harness.put(episodeFile(2), CONFLICTED);
    const fixed = episodeText(2);
    const document = { uri: { fsPath: file }, isDirty: true, getText: () => fixed };
    workspace.textDocuments = [document];
    const presave = {
      count: 1,
      save: async () => {
        await harness.put(episodeFile(2), fixed);
        document.isDirty = false;
        return true;
      },
    };

    expect(await runEpisode(episodeFile(2), undefined, { presave })).toBe("done");

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].userPrompt).toContain(mark(2));
  });

  test("ほかの話の競合では止めず、訊きもしない", async () => {
    await harness.put(episodeFile(2), CONFLICTED);

    expect(await runEpisode(episodeFile(3))).toBe("done");

    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0].userPrompt).not.toContain("俺は右へ行った");
    expect(messages()).not.toContain("競合が");
    expect(await actionLog()).toContain("残す文が決まっていない話 1件");
  });

  test("作品の話でないファイルなら、理由を言って止める", async () => {
    await harness.put("設定/plot.md", "# プロット\n灯が来る");

    expect(await runEpisode("設定/plot.md")).toBe("failed");

    expect(harness.sent).toHaveLength(0);
    expect(messages()).toContain("登録した作品の話として見つかりませんでした");
  });

  test("本文が空の話なら、理由を言って止める", async () => {
    await harness.put(episodeFile(2), "// 覚え書きだけ\n");

    expect(await runEpisode(episodeFile(2))).toBe("failed");

    expect(harness.sent).toHaveLength(0);
    expect(messages()).toContain("第2話");
    expect(messages()).toContain("本文がありません");
  });

  test("確認で取りやめたら、取りやめと返して何も書かない", async () => {
    confirms.restore();
    confirms = answerConfirms(undefined);

    expect(await runEpisode(episodeFile(2))).toBe("cancelled");

    expect(harness.sent).toHaveLength(0);
    expect(await harness.list("設定")).toEqual([]);
  });
});

describe("範囲が分かる字を出す", () => {
  beforeEach(async () => {
    for (let chapter = 1; chapter <= 3; chapter++) {
      await harness.put(episodeFile(chapter), episodeText(chapter));
      answers[chapter] = { characters: [{ name: "灯", evidence: WAVE }] };
    }
  });

  test("確認・進み具合・完了の知らせ・操作の記録の全部に、この話と分かる字が入る", async () => {
    await runEpisode(episodeFile(3));

    expect(confirms.shown).toHaveLength(1);
    expect(confirms.shown[0].flat).toContain("設定資料の抽出（この話：第3話）");
    expect(confirms.shown[0].flat).toContain("003.txt");
    // 量はこの話の分だけ
    expect(confirms.shown[0].flat).toContain("1 チャンク中 1 件を処理します");
    expect(harness.progressTitles.join("\n")).toContain("この話：第3話");
    expect(messages()).toContain("設定資料の抽出（この話：第3話）");
    const log = await actionLog();
    expect(log).toContain("抽出を開始: 氷の街（この話：第3話）");
    expect(log).toContain("設定資料の抽出（この話：第3話） → 新規 1名");
  });

  test("途中で止めた知らせと記録にも、この話と分かる字が入る", async () => {
    statusBarMessages.length = 0;
    // 答えを待っているあいだに、下の帯の［中止］を押した形（製品と同じ命令を通す）
    let pressCancel: () => void = () => undefined;
    Object.assign(commands, {
      registerCommand: (_id: string, run: () => void) => {
        pressCancel = run;
        return { dispose: () => undefined };
      },
    });
    registerProgressCancelCommand();
    harness.answer = (prompt) => {
      pressCancel();
      return answerByMark(prompt);
    };

    expect(await runEpisode(episodeFile(3))).toBe("cancelled");

    expect(statusBarMessages.map((entry) => entry.text).join("\n")).toContain(
      "設定資料の抽出（この話：第3話）を中止しました"
    );
    expect(await actionLog()).toContain("設定資料の抽出（この話：第3話） → 中止しました");
    expect(await harness.list("設定")).toEqual([]);
  });

  test("作品全体の抽出の字には「この話」が入らない（入れっぱなしで満点にしない）", async () => {
    await runWhole();

    expect(confirms.shown[0].flat).not.toContain("この話");
    expect(harness.progressTitles.join("\n")).not.toContain("この話");
    expect(messages()).not.toContain("この話");
    expect(await actionLog()).not.toContain("この話");
  });
});

describe("「以降は訊かない」の覚えは、作品全体と分ける", () => {
  const AI = { providerId: "ollama", model: "test-model", paid: false };
  const remember = (id: string): void => {
    harness.settings["confirm.remembered"] = { [id]: { answer: "実行", ai: [AI] } };
  };

  beforeEach(async () => {
    for (let chapter = 1; chapter <= 3; chapter++) {
      await harness.put(episodeFile(chapter), episodeText(chapter));
    }
  });

  test("この話で覚えた答えは、この話の回だけ素通りする。全話を送る回は必ず訊く", async () => {
    remember("ai.run.extractThisEpisode");

    await runEpisode(episodeFile(3));
    expect(confirms.shown).toHaveLength(0);

    await runWhole();
    expect(confirms.shown).toHaveLength(1);
  });

  test("作品全体で覚えた答えでは、この話の回を素通りさせない", async () => {
    remember("ai.run.extractCharacters");

    await runEpisode(episodeFile(3));
    expect(confirms.shown).toHaveLength(1);

    await runWhole();
    expect(confirms.shown).toHaveLength(1);
  });
});

describe("全話を読んだことにしない", () => {
  beforeEach(async () => {
    for (let chapter = 1; chapter <= 3; chapter++) {
      await harness.put(episodeFile(chapter), episodeText(chapter));
      answers[chapter] = { characters: [{ name: "灯", evidence: WAVE }] };
    }
  });

  test("取り込んだ話の記録は、この話の分だけ直す", async () => {
    const index: ExtractedIndex = {
      version: 1,
      files: { "本文/001.txt": "前の指紋", "本文/003.txt": "古い指紋" },
    };
    await harness.put(".aiwriter/extracted.json", JSON.stringify(index));

    await runEpisode(episodeFile(3));

    expect((await harness.readJson<ExtractedIndex>(".aiwriter/extracted.json"))?.files).toEqual({
      "本文/001.txt": "前の指紋",
      "本文/003.txt": hashEpisode(episodeText(3)),
    });
  });

  test("一度も全体を抽出していない作品では、記録を作らない（残りの話の催促が始まるため）", async () => {
    await runEpisode(episodeFile(3));

    expect(await harness.read(".aiwriter/extracted.json")).toBeUndefined();
  });

  test("分けた記録の取り下げは、作品全体のときだけ持ちかける", async () => {
    await runEpisode(episodeFile(3));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(retraction.calls).toBe(0);

    await runWhole();
    await vi.waitFor(() => expect(retraction.calls).toBe(1));
  });
});
