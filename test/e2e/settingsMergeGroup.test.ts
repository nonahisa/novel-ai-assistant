/**
 * 同じ人のまとまりを1回でまとめる（画面の自動テスト、設計書6.5.4・6.113。D0166）。
 *
 * 実機確認リスト 1.37.0 の2項目を機械へ移したもの：
 *
 * 1. 設定資料パネルの登場人物タブに「この5人は同じ人ですか」が出て、［5人をまとめる］で1人になり、
 *    ［戻す］で5人に戻る。結果はファイルで見る
 * 2. 設定資料の抽出の完了の知らせに［重複の候補を見る］が出て、押すと候補の欄が開く
 *
 * 環境変数 `NOVELAI_GROUP_CHARACTERS` に人物のフォルダーを渡すと、1 をその人物の**写し**でも通す
 * （元のフォルダーには書かない）。**AI は呼ばない**（2 はチャンクの覚えだけで通す。
 * 覚えの置き方は `separationRetraction.test.ts` と同じ）。
 */
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { ChunkCacheStore } from "../../src/core/chunkCacheStore";
import { mergeAdjacentChunks } from "../../src/core/chunker";
import { chunksOfEpisodeFile } from "../../src/core/episodeChunks";
import { characterExtractCacheKey } from "../../src/core/knownCharacterNames";
import { emptyCharacter, type Character } from "../../src/models/character";
import { FAKE_OLLAMA_MODEL, fakeOllamaLaunch, startFakeOllama, type FakeOllama } from "./support/fakeOllama";
import { charactersFolder, defaultCharactersFolder, openSettingsTidy, settingsPanelFrame, writeCharactersTo } from "./support/settingsFixture";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { clearNotifications, notificationTexts, pressWorkbenchKey } from "./support/workbenchDom";

const SETTINGS = { key: "ctrl+alt+shift+f1", press: "Control+Alt+Shift+F1" };
const EXTRACT = { key: "ctrl+alt+shift+f2", press: "Control+Alt+Shift+F2" };
const EPISODE = { name: "001_館.txt", text: "館の主は窓辺に立っていた。\n「父上」とイントは呼んだ。\n" };
const REAL = process.env.NOVELAI_GROUP_CHARACTERS?.trim();

let fake: FakeOllama;
beforeAll(async () => {
  fake = await startFakeOllama(() => "{}");
});
afterAll(async () => {
  await fake.close();
});

/** 「どれもイントの父」で、父の5人が1つのまとまりになる顔ぶれ */
function cast(): Character[] {
  const names = ["ヴォイド・コンストラクタ", "父上", "ヴォイド", "館の主", "領主様"];
  return [
    { ...emptyCharacter("char_001", "イント"), appearedChapters: [1], relations: names.map((name) => ({ name, relation: "父" })) },
    ...names.map((name, index) => ({ ...emptyCharacter(`char_00${index + 2}`, name), appearedChapters: [index + 1] })),
  ];
}

function launch(prepareWork: NonNullable<LaunchOptions["prepareWork"]>): LaunchOptions {
  return fakeOllamaLaunch(fake, {
    keybindings: [
      { key: SETTINGS.key, command: "novelai.openSettingsPanel" },
      { key: EXTRACT.key, command: "novelai.extractSettings" },
    ],
    prepareWork,
  });
}

async function openSettings(session: E2ESession): Promise<Frame> {
  let panel: Frame | undefined;
  await waitUntil(async () => (panel = await settingsPanelFrame(session)) !== undefined, "設定資料パネルが開く", 30_000);
  if (!panel) throw new Error("設定資料パネルの面が見つかりません");
  return panel;
}

async function files(session: E2ESession): Promise<string[]> {
  return (await readdir(await charactersFolder(session))).filter((name) => name.endsWith(".json")).sort();
}

async function mergeFive(session: E2ESession): Promise<void> {
  await pressWorkbenchKey(session.page, SETTINGS.press);
  const panel = await openSettings(session);
  await openSettingsTidy(panel);
  const card = panel.locator("#merge-candidates .merge-card", { hasText: "この5人は同じ人ですか" });
  await waitUntil(async () => (await card.count()) === 1, "「この5人は同じ人ですか」が1つ出る", 20_000);
  const before = await files(session);

  await card.locator("button.merge-unify", { hasText: "5人をまとめる" }).click();
  await waitUntil(async () => (await files(session)).length === before.length - 4, "人物のファイルが4つ減る（5人が1人になる）", 20_000);
  await waitUntil(async () => (await card.count()) === 0, "まとめたあとは、もう訊かない", 15_000);

  await panel.locator("#list .merge-band button.merge-undo").click();
  await waitUntil(async () => JSON.stringify(await files(session)) === JSON.stringify(before), "［戻す］で元の人数に戻る", 20_000);
  await waitUntil(async () => (await card.count()) === 1, "戻すと、また「この5人は同じ人ですか」が出る", 15_000);
}

test("「この5人は同じ人ですか」の［5人をまとめる］で1人になり、［戻す］で5人に戻る", async () => {
  await withVsCode("同じ人のまとまり", [EPISODE], mergeFive, launch(async ({ workFolder }) => {
    await writeCharactersTo(defaultCharactersFolder(workFolder), cast());
  }));
});

test.skipIf(!REAL)("渡された人物の写しでも、［5人をまとめる］と［戻す］が通る", async () => {
  await withVsCode(
    "同じ人のまとまり・本物の人物の写し",
    [EPISODE],
    mergeFive,
    launch(async ({ workFolder }) => {
      const to = defaultCharactersFolder(workFolder);
      await mkdir(to, { recursive: true });
      for (const name of (await readdir(REAL!)).filter((one) => one.endsWith(".json"))) await cp(path.join(REAL!, name), path.join(to, name));
    })
  );
});

test("設定資料の抽出の完了の知らせで［重複の候補を見る］を押すと、候補の欄が開く", async () => {
  await withVsCode(
    "抽出の知らせから重複の候補へ",
    [EPISODE],
    async (session) => {
      const { page } = session;
      await clearNotifications(page);
      await pressWorkbenchKey(page, EXTRACT.press);
      const button = page.locator(".notification-toast .monaco-button", { hasText: "重複の候補を見る" });
      await waitUntil(async () => (await button.count()) > 0, "完了の知らせに［重複の候補を見る］が出る", 40_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}）`);
      });
      await button.first().click();
      const panel = await openSettings(session);
      await waitUntil(async () => panel.locator("#merge-candidates .merge-card").first().isVisible().catch(() => false), "候補の欄が見えている", 20_000);
      expect(await panel.locator("#tabs button.active").innerText()).toContain("登場人物");
      expect(fake.requests, "覚えで済むはずの抽出が AI を呼びました").toEqual([]);
    },
    launch(async ({ workFolder, manuscriptFolder }) => {
      await writeCharactersTo(defaultCharactersFolder(workFolder), cast());
      await seedExtraction(workFolder, path.join(manuscriptFolder, EPISODE.name));
    })
  );
});

/** 「この話に出るのは館の主」という答えを、製品と同じ鍵でチャンクの覚えへ置く */
async function seedExtraction(workFolder: string, episodePath: string): Promise<void> {
  const chunks = mergeAdjacentChunks(
    chunksOfEpisodeFile(episodePath, await readFile(episodePath, "utf8"), { chapterStart: 1, chapterEnd: 1 }, { maxChars: 20_000, memoMarkers: undefined }),
    { maxChars: 20_000 }
  );
  const store = new ChunkCacheStore(path.join(workFolder, ".aiwriter", "cache", "chunks.json"), {
    async read(target) {
      return existsSync(target) ? new Uint8Array(await readFile(target)) : undefined;
    },
    async write(target, bytes) {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    },
    log() {},
  });
  await store.load();
  await store.set(chunks[0].hash, characterExtractCacheKey("ollama", FAKE_OLLAMA_MODEL, cast()), {
    characters: [{ name: "館の主", entityType: "person", summary: "館に住む。", evidence: "館の主は窓辺に立っていた。" }],
  });
  await store.save();
}
