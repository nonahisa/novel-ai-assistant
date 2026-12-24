/**
 * 原稿エディターの［補助］→［設定一括抽出］（画面の自動テスト、設計書6.17.2「この話だけの抽出」・6.113。
 * 作者の頼み 2026-12-23「統合のエディターに、設定一括抽出がいりますね」、置き場の答え 2026-12-24）。
 *
 * 何を見張るか：
 * 1. ボタンを押すと、確認の窓が出て、その題にどの話か（「この話：第2話」）が書いてある
 * 2. ［実行］で AI へ送られるのは、開いている話の本文だけ（ほかの話の字は1字も入らない）
 * 3. 答えの人物が、設定資料（`設定/characters/`）に入る
 *
 * **本物の AI は呼ばない。** 偽の Ollama が、抽出（P-04a）のスキーマに合う答えを返す。
 * 見ているのは、ボタン → 確認 → 送信 → 保存の配線で、答えの出来は見えない。
 * どの話かの決め方・登場話数・承認待ちの重ね方は、単体テスト（`features/extractThisEpisode.test.ts`・
 * `features/frontEpisode.test.ts`）が見ている。
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { Character } from "../../src/models/character";
import {
  describeFakeRequests,
  fakeOllamaLaunch,
  passLocalAiGate,
  startFakeOllama,
  type FakeOllama,
} from "./support/fakeOllama";
import { clickToolButton, openEpisode } from "./support/manuscriptFrame";
import { describeNotices } from "./support/noticeRecord";
import { charactersFolder } from "./support/settingsFixture";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  clearNotifications,
  pickQuickPickRow,
  quickInputWaitContext,
  quickPickRows,
  quickPickTitle,
} from "./support/workbenchDom";

/** 開かない話。ここの字が AI へ届いたら、範囲が守られていない */
const OTHER = { name: "001_駅.txt", text: "　白瀬灯は終電を逃した駅で、雨の音を聞いていた。\n" };
const HERE = {
  name: "002_灯台.txt",
  text: "　黒川湊は灯台を見上げて、静かに息を吐いた。\n「やっと着いた」\n",
};

/** 人物抽出（P-04a）のスキーマに合う答え。required の鍵は null でも全部入れる */
const ANSWER = JSON.stringify({
  characters: [
    {
      name: "黒川湊",
      entityType: "person",
      aliases: [],
      isMob: false,
      reading: null,
      summary: "灯台を訪ねてきた人物。",
      gender: null,
      affiliation: null,
      role: null,
      personality: null,
      appearance: null,
      speechStyle: null,
      speechEvidence: null,
      firstPerson: null,
      defaultSecondPerson: null,
      addressTerms: [],
      relations: [],
      evidence: "黒川湊は灯台を見上げて",
    },
  ],
  abilities: [],
  organizations: [],
  locations: [],
  worldview: [],
  abilitySystem: { abilityTerm: null, description: null, rules: [] },
  confidence: "high",
});

let fake: FakeOllama;
beforeAll(async () => {
  fake = await startFakeOllama(() => ANSWER);
});
afterAll(async () => {
  await fake.close();
});

/** 人物の置き場にある記録（保存の途中で読めない一瞬は、無いものとして次の回に読み直す） */
async function savedCharacters(session: E2ESession): Promise<Character[]> {
  const folder = await charactersFolder(session);
  const names = (await readdir(folder).catch(() => [] as string[])).filter((file) => file.endsWith(".json"));
  const found: Character[] = [];
  for (const name of names) {
    const raw = await readFile(path.join(folder, name), "utf8").catch(() => "");
    if (raw) found.push(JSON.parse(raw) as Character);
  }
  return found;
}

test("［補助］→［設定一括抽出］を押すと、どの話かを言う確認が出て、開いている話だけが AI へ送られ、人物が設定資料に入る", async () => {
  const before = fake.requests.length;
  await withVsCode(
    "原稿エディターからの設定一括抽出",
    [OTHER, HERE],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, HERE.name, "灯台を見上げて");
      await clearNotifications(page);
      const pressed = Date.now();
      await clickToolButton(frame, "extractEpisode");

      // ── 確認：どの話を送るか
      let confirm = "";
      await waitUntil(
        async () => {
          await passLocalAiGate(page);
          const title = (await quickPickTitle(page)) ?? "";
          const rows = await quickPickRows(page);
          const words = [title, ...rows.map((row) => row.label)].join(" ");
          if (!rows.some((row) => row.label === "実行") || !words.includes("チャンク中")) return false;
          confirm = words;
          return true;
        },
        "［設定一括抽出］を押すと、処理量の確認が出る",
        60_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（${await describeNotices(session, pressed - 1_000)}）${await quickInputWaitContext(page)}`);
      });
      expect(confirm, "確認の窓に、どの話を送るかが書かれていません").toContain("この話：第2話");
      expect(fake.requests.length, "［実行］の前に AI が呼ばれています").toBe(before);
      await pickQuickPickRow(page, "実行");

      // ── 資料：答えの人物が入る
      let saved: Character[] = [];
      await waitUntil(
        async () => {
          await passLocalAiGate(page);
          saved = await savedCharacters(session);
          return saved.some((character) => character.name === "黒川湊");
        },
        "人物「黒川湊」が設定資料に入る",
        120_000
      ).catch(async (error: unknown) => {
        throw new Error(
          `${String(error)}（人物：${JSON.stringify(saved.map((character) => character.name))}／` +
            `${describeFakeRequests(fake.requests, before)}／${await describeNotices(session, pressed - 1_000)}）` +
            (await quickInputWaitContext(page))
        );
      });
      const minato = saved.find((character) => character.name === "黒川湊");
      expect(minato?.appearedChapters, "登場話が、開いている話になっていません").toEqual([2]);

      // ── 送ったもの：この話だけ
      const sent = fake.requests.slice(before);
      expect(
        sent.some((request) => request.structured && request.user.includes("灯台を見上げて")),
        `開いている話の本文が届いていません（${describeFakeRequests(fake.requests, before)}）`
      ).toBe(true);
      expect(
        sent.filter((request) => `${request.system}\n${request.user}`.includes("終電を逃した駅")),
        `開いていない話の本文が送られています（${describeFakeRequests(fake.requests, before)}）`
      ).toEqual([]);
    },
    fakeOllamaLaunch(fake)
  );
});
