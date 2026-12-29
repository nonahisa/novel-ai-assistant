/**
 * 誤字の学習用データ（画面の自動テスト。設計書6.8.22・6.113。作者の答え 2026-12-29、D0150）。
 *
 * 見張るのは次のとおり。AI は呼ばない（指摘は、製品が読む形で置く）。
 * - 初めは「停止中」。「記録の開始」で確認の窓が出て、［貯める］のあとで記録が始まる
 * - 指摘を1件適用・1件見送ると、同じメニューの件数が1件ずつ増える。［戻す］で適用の分が減る
 * - 「記録の停止」のあとに適用しても増えない
 * - 「すべて削除」で0件になり、適用した本文は変わらない
 */
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { readFileWhenPresent } from "./support/fileSettle";
import { runCommand, waitQuickInputClosed } from "./support/quickInput";
import {
  OPEN_PROPOSALS_LAUNCH,
  OPEN_PROPOSALS_PRESS,
  proposalPanelFrame,
  writeSampleFindings,
  type SampleFinding,
} from "./support/sampleFinding";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  clearNotifications,
  closeQuickPick,
  pickQuickPickRow,
  pressWorkbenchKey,
  quickPickPlaceholder,
  quickPickTitle,
  waitForQuickPick,
} from "./support/workbenchDom";

const EPISODE = "001_駅.txt";
const TEXT = ["　男は以外にも若かった。", "　彼は灯台を見上げけて、息を吐いた。", "　雨の音がが残っていた。", ""].join("\n");
const typo = (original: string, target: string, suggestion: string): SampleFinding => ({
  episode: EPISODE,
  text: TEXT,
  original,
  target,
  suggestion,
  message: "誤字です",
  producer: { providerId: "ollama", model: "e2e-fake:1b" },
});
const APPLIED = typo("　男は以外にも若かった。", "以外", "意外");
const DISMISSED = typo("　彼は灯台を見上げけて、息を吐いた。", "見上げけて", "見上げて");
const AFTER_STOP = typo("　雨の音がが残っていた。", "音がが", "音が");

const MENU = "誤字の学習用データ";

/** メニューを開き、題名と件数の行を確かめる。窓は開いたまま */
async function expectMenu(page: Page, state: "記録中" | "停止中", count: string): Promise<string[]> {
  await runCommand(page, MENU);
  const rows = await waitForQuickPick(page, `${MENU}（${state}）`);
  expect(await quickPickPlaceholder(page)).toContain(`貯まった件数：${count}`);
  return rows.map((row) => row.label);
}

/** 確認の窓で押す */
async function agree(page: Page, label: string, message: string): Promise<void> {
  await waitUntil(
    async () => ((await quickPickTitle(page)) ?? "").includes(message),
    `「${message}」の確認の窓が出る`,
    15_000
  );
  await pickQuickPickRow(page, label);
}

const row = (frame: Frame, needle: string) => frame.locator("#list .issue", { hasText: needle }).first();

async function pressRow(frame: Frame, needle: string, button: string, done: string): Promise<void> {
  await row(frame, needle).getByRole("button", { name: button, exact: true }).click();
  await waitUntil(async () => (await row(frame, needle).innerText().catch(() => "")).includes(done), `「${needle}」が「${done}」になる`, 15_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（行：${await row(frame, needle).innerText().catch(() => "無し")}）`);
    }
  );
}

test("誤字の学習用データ：記録の開始のあとの適用・見送りだけが貯まり、戻す・停止・すべて削除が効く", async () => {
  await withVsCode(
    "誤字の学習用データ",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      await writeSampleFindings(session.workFolder, [APPLIED, DISMISSED, AFTER_STOP]);
      const fileText = async () => (await readFileWhenPresent(path.join(session.manuscriptFolder, EPISODE))).replace(/\r\n/g, "\n");

      const first = await expectMenu(page, "停止中", "適用 0件・無視 0件");
      expect(first).toContain("記録の開始");
      expect(first).not.toContain("すべて削除");
      await pickQuickPickRow(page, "記録の開始");
      await agree(page, "貯める", "原稿の文の一部を");
      await waitQuickInputClosed(page, "確認の窓が閉じる");

      await clearNotifications(page);
      await pressWorkbenchKey(page, OPEN_PROPOSALS_PRESS);
      let panel: Frame | undefined;
      await waitUntil(
        async () => (panel = await proposalPanelFrame(page)) !== undefined && (await panel.locator("#list .issue").count()) === 3,
        "提案パネルに誤字が3件並ぶ",
        20_000
      );
      const proposals = panel!;
      await pressRow(proposals, "以外", "適用", "戻す");
      await pressRow(proposals, "見上げけて", "見送る", "見送りました");
      expect(await fileText()).toBe(TEXT.replace("以外", "意外"));
      await expectMenu(page, "記録中", "適用 1件・無視 1件");
      await closeQuickPick(page);

      await pressRow(proposals, "以外", "戻す", "適用");
      await waitUntil(async () => (await fileText()) === TEXT, "［戻す］で本文が戻る", 15_000);
      expect(await expectMenu(page, "記録中", "適用 0件・無視 1件")).toContain("記録の停止");
      await pickQuickPickRow(page, "記録の停止");
      await waitQuickInputClosed(page, "メニューが閉じる");

      await pressRow(proposals, "音がが", "適用", "戻す");
      const fixed = TEXT.replace("音がが", "音が");
      await waitUntil(async () => (await fileText()) === fixed, "停止のあとも適用はできる", 15_000);
      await expectMenu(page, "停止中", "適用 0件・無視 1件");

      await pickQuickPickRow(page, "すべて削除");
      await agree(page, "すべて削除", "貯めた 1件をすべて削除します");
      await waitQuickInputClosed(page, "確認の窓が閉じる");
      expect(await expectMenu(page, "停止中", "適用 0件・無視 0件")).not.toContain("すべて削除");
      await closeQuickPick(page);
      expect(await fileText(), "適用した本文は変わらない").toBe(fixed);
    },
    OPEN_PROPOSALS_LAUNCH
  );
}, 300_000);
