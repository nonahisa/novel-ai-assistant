/**
 * 「校正一括実行（この話）」の「前回と同じ組で実行」（画面の自動テスト、設計書6.80・6.113。
 * 作者が選んだ「操作手順を減らす案」）。
 *
 * 1. はじめての回は行が無く、組を選んで OK → 確認の窓 →［実行］（今まで通り）
 * 2. もう一度押すと、先頭に「前回と同じ組で実行」がチェックつきで並ぶ。**Enter 1回**で、
 *    確認の窓を出さずに走り、開いている話の本文が AI へ届く
 *
 * 本物の AI は呼ばない。偽の Ollama（指摘0件）。有料の AI の断りは、偽の AI では出せないので
 * 単体テスト（`test/unit/features/proofreadingSuiteSameAsLast.test.ts`）が見る。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { describeFakeRequests, fakeOllamaLaunch, passLocalAiGate, startFakeOllama, type FakeOllama } from "./support/fakeOllama";
import { clickToolButton, openEpisode } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  acceptQuickPick,
  dialogText,
  notificationTexts,
  pressDialogButton,
  statusBarTexts,
  toggleQuickPickRow,
  waitForQuickPick,
} from "./support/workbenchDom";

const EPISODE = "001_灯台.txt";
const MARK = "灯台守の朝";

let fake: FakeOllama;
beforeAll(async () => {
  fake = await startFakeOllama(() => JSON.stringify({ issues: [] }));
});
afterAll(async () => {
  await fake.close();
});

async function pickProofItem(frame: Frame, label: string): Promise<void> {
  await clickToolButton(frame, "proof");
  await waitUntil(
    () => frame.evaluate(() => document.getElementById("menu")?.classList.contains("open") ?? false),
    "［校正］の品書きが開く",
    5_000
  );
  await frame.locator("#menu .item", { hasText: label }).first().click();
}

async function waitFinished(session: E2ESession, what: string): Promise<void> {
  await waitUntil(
    async () => {
      await passLocalAiGate(session.page);
      const texts = [...(await notificationTexts(session.page)), ...(await statusBarTexts(session.page))];
      return texts.some((text) => text.includes("校正一括実行（この話）が済みました"));
    },
    what,
    90_000
  );
}

async function actionLog(session: E2ESession): Promise<string> {
  return readFile(path.join(session.workFolder, ".aiwriter", "logs", "actions.log"), "utf8").catch(() => "");
}

test("2回目の「校正一括実行（この話）」は、先頭の「前回と同じ組で実行」を Enter で決めると、確認の窓を出さずに走る", async () => {
  await withVsCode(
    "校正の前回と同じ組",
    [{ name: EPISODE, text: `　${MARK}は早い。\n` }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, MARK);
      const title = `校正一括実行（この話）：${EPISODE}`;

      /* ── 1. はじめての回：行は無い ── */
      await pickProofItem(frame, "校正一括実行（この話）");
      const first = await waitForQuickPick(page, title, 20_000);
      expect(first.map((row) => row.label)).not.toContain("前回と同じ組で実行");
      for (const row of first) {
        if (row.checked !== (row.label === "誤字脱字")) await toggleQuickPickRow(page, row.label);
      }
      await acceptQuickPick(page);
      await waitUntil(async () => ((await dialogText(page)) ?? "").includes("実行するもの"), "確認の窓が出る", 30_000);
      await pressDialogButton(page, "実行");
      await waitFinished(session, "1回目が走り終わる");

      /* ── 2. 2回目：先頭の行を Enter で決める ── */
      const from = fake.requests.length;
      // 1回目の「済みました」の知らせが残っていても取り違えないよう、操作の記録の行で待つ
      await pickProofItem(frame, "校正一括実行（この話）");
      const second = await waitForQuickPick(page, title, 20_000);
      expect(second[0]?.label, `行：${JSON.stringify(second)}`).toBe("前回と同じ組で実行");
      expect(second[0]?.checked).toBe(true);
      await page.keyboard.press("Enter");
      await waitUntil(
        async () => {
          await passLocalAiGate(page);
          return (await actionLog(session)).includes("前回と同じ組のため実行の確認を省略");
        },
        "2回目が確認の窓を省いて走り出す",
        60_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（いまの窓：${JSON.stringify(await dialogText(page))}／${describeFakeRequests(fake.requests, from)}）`);
      });
      await holdsFor(async () => !((await dialogText(page)) ?? "").includes("実行するもの"), "確認の窓が出ない", 2_000);
    },
    fakeOllamaLaunch(fake)
  );
}, 240_000);
