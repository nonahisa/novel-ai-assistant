/**
 * 作品全体の［一括抽出］を始めるときの「速く／ていねいに」（画面の自動テスト、設計書6.17.2「速く／ていねいに」。
 * 作者の答え 2026-12-24「始めるときに、そのつど選ぶ」）。
 *
 * 何を見張るか：
 * 1. 処理量の確認より先に、読み方を選ぶ窓が出る。2つの行に、時間の目安が付いている
 * 2. 「ていねいに」を選ぶと、確認の窓にその読み方が書いてあり、［実行］で**1話ずつ**AI へ送られる
 * 3. Esc で閉じると、何も送られない
 *
 * **本物の AI は呼ばない。** 偽の Ollama が空の答えを返す。拾い漏れが減るかは、本物のモデルで測る（月ごとの記録）。
 * 控えの使い回し・種別ごとの抽出・合本は、単体テスト（`features/extractPace.test.ts`）が見ている。
 */
import { afterAll, beforeAll, expect, test } from "vitest";
import { describeFakeRequests, fakeOllamaLaunch, passLocalAiGate, startFakeOllama, type FakeOllama } from "./support/fakeOllama";
import { runCommand } from "./support/quickInput";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  clearNotifications,
  pickQuickPickRow,
  quickInputWaitContext,
  quickPickRows,
  quickPickTitle,
} from "./support/workbenchDom";

const MARKS = ["雨の駅の改札", "灯台の螺旋階段", "港の古い倉庫"];
const EPISODES = MARKS.map((mark, index) => ({
  name: `00${index + 1}_話.txt`,
  text: `　白瀬灯は${mark}で足を止めた。\n「行こう」\n`,
}));
const EMPTY = JSON.stringify({
  characters: [],
  abilities: [],
  organizations: [],
  locations: [],
  worldview: [],
  abilitySystem: { abilityTerm: null, description: null, rules: [] },
  confidence: "high",
});

let fake: FakeOllama;
beforeAll(async () => {
  fake = await startFakeOllama(() => EMPTY);
});
afterAll(async () => {
  await fake.close();
});

test("［一括抽出］を押すと読み方を選ぶ窓が出て、「ていねいに」なら1話ずつ送られる。閉じれば何も送られない", async () => {
  await withVsCode(
    "一括抽出の読み方",
    EPISODES,
    async (session) => {
      const { page } = session;
      const before = fake.requests.length;
      const sent = (): string[][] =>
        fake.requests
          .slice(before)
          .map((request) => MARKS.filter((mark) => request.user.includes(mark)))
          .filter((marks) => marks.length > 0);
      const waitPacePick = async () => {
        await clearNotifications(page);
        await runCommand(page, "一括抽出");
        let rows: Awaited<ReturnType<typeof quickPickRows>> = [];
        await waitUntil(
          async () => {
            await passLocalAiGate(page);
            rows = await quickPickRows(page);
            return rows.some((row) => row.label === "ていねいに");
          },
          "読み方を選ぶ窓が出る",
          60_000
        ).catch(async (error: unknown) => {
          throw new Error(`${String(error)}${await quickInputWaitContext(page)}`);
        });
        return rows;
      };

      const rows = await waitPacePick();
      expect(rows.slice(0, 2).map((row) => row.label)).toEqual(["速く", "ていねいに"]);
      for (const row of rows.slice(0, 2)) expect(row.description, JSON.stringify(rows)).toContain("目安");
      expect(await quickPickTitle(page)).toContain("設定資料の抽出");

      // ── 閉じる：何も送られない
      await page.keyboard.press("Escape");
      await waitUntil(async () => (await quickPickTitle(page)) === undefined, "選ぶ窓が閉じる", 10_000);
      await page.waitForTimeout(1_500);
      expect(sent(), "選ばずに閉じたのに、本文が送られました").toEqual([]);

      // ── ていねいに：確認に読み方が出て、1話ずつ送られる
      await waitPacePick();
      await pickQuickPickRow(page, "ていねいに");
      let confirm = "";
      await waitUntil(
        async () => {
          await passLocalAiGate(page);
          const shown = await quickPickRows(page);
          if (!shown.some((row) => row.label === "実行")) return false;
          confirm = [(await quickPickTitle(page)) ?? "", ...shown.map((row) => row.label)].join(" ");
          return true;
        },
        "処理量の確認が出る",
        60_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}${await quickInputWaitContext(page)}`);
      });
      expect(confirm, "確認の窓に、選んだ読み方が書かれていません").toContain("ていねいに（1話ずつ）");
      await pickQuickPickRow(page, "実行");
      await waitUntil(
        async () => {
          await passLocalAiGate(page);
          return sent().length >= MARKS.length;
        },
        "3話ぶんが送られる",
        120_000
      ).catch((error: unknown) => {
        throw new Error(`${String(error)}（${describeFakeRequests(fake.requests, before)}）`);
      });
      expect(sent().slice(0, MARKS.length)).toEqual(MARKS.map((mark) => [mark]));
    },
    fakeOllamaLaunch(fake)
  );
}, 240_000);
