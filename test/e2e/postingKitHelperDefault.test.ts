/**
 * ヘルパー用にコピーすると覚えたサイトは、次の「新話投稿」で画面を開く前にその形にする（画面の自動テスト、
 * 設計書6.68.3・6.113。作者が選んだ「操作手順を減らす案」）。
 *
 * 見張ること：
 * 1. 選んだことの無い人は、案内が出た時点のクリップボードが本文だけ（今までどおり）
 * 2. ［ヘルパーへ渡す形でコピー］を選んで中止し、もう一度「新話投稿」を押すと、**案内が出た時点で**封筒が入っている
 * 3. ［本文だけコピー］を選んで中止し、もう一度押すと、本文だけに戻る
 *
 * 外のブラウザは開かせない。本物のサイトへは何も送らない。クリップボードは本物の OS のものを通るので、
 * 走らせたあと前の中身へ戻す。AI は呼ばない。
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { startPostingWithoutRecords } from "./support/postingStart";
import { runCommand } from "./support/quickInput";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { dialogText, pickQuickPickRow, pressDialogButton, quickPickPlaceholder, quickPickRows, quickPickTitle } from "./support/workbenchDom";

const EPISODES = [{ name: "第1話_はじまり.txt", text: "　朝の駅は静かだった。\n" }];
const BODY = "朝の駅は静かだった。";
const WORK_ID = "1177354054934574437";

const LEDGER = {
  schemaVersion: "1",
  sites: [{ site: "kakuyomu", newEpisodeUrl: `https://kakuyomu.jp/my/works/${WORK_ID}/episodes/new` }],
  siteProfiles: [{ site: "kakuyomu", workId: WORK_ID }],
  posts: [],
};

const LAUNCH: LaunchOptions = {
  globalState: { "novelai.siteLink.browserGuideShown": true },
  prepareWork: async ({ workFolder }) => {
    await mkdir(path.join(workFolder, "設定"), { recursive: true });
    await writeFile(path.join(workFolder, "設定", "投稿状態.json"), `${JSON.stringify(LEDGER, null, 2)}\n`, "utf8");
  },
};

async function blockBrowser(session: E2ESession): Promise<void> {
  await session.app.evaluate(({ shell }) => {
    (shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = async () => undefined;
  });
}

async function waitGuide(page: Page, what: string): Promise<void> {
  await waitUntil(
    async () => {
      const dialog = await dialogText(page);
      if (dialog?.includes("open the external website")) {
        await pressDialogButton(page, "Open").catch(() => undefined);
        return false;
      }
      return (await quickPickTitle(page))?.includes("を カクヨム へ") === true;
    },
    what,
    30_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（いまの題：${JSON.stringify(await quickPickTitle(page))}／行：${JSON.stringify((await quickPickRows(page).catch(() => [])).map((row) => row.label))}）`);
  });
}

async function clipboard(session: E2ESession): Promise<string> {
  return session.app.evaluate(({ clipboard }) => clipboard.readText());
}

/**
 * コピーのあとは案内がいったん閉じて出し直されるので、出し直された案内の薄い字を待つ。
 * 待たずに Esc を押すと、閉じている間に当たってエディターへ届き、案内が残った（2026-12-25、ノートPC）
 */
async function waitGuideAgain(page: Page, said: string): Promise<void> {
  await waitUntil(async () => (await quickPickPlaceholder(page))?.includes(said) === true, `「${said}」の案内が出直す`, 10_000);
}

async function closeGuide(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await waitUntil(async () => (await quickPickTitle(page)) === undefined, "案内が閉じる", 10_000);
}

test("［ヘルパーへ渡す形でコピー］を選ぶと覚えて次ははじめから封筒になり、［本文だけコピー］で元へ戻る", async () => {
  await withVsCode(
    "投稿のヘルパー用コピーの覚え",
    EPISODES,
    async (session) => {
      const { page } = session;
      const before = await clipboard(session).catch(() => "");
      try {
        await blockBrowser(session);

        /* ── 1. 覚えの無い回は本文だけ ── */
        await startPostingWithoutRecords(page);
        await waitGuide(page, "案内が出る");
        expect(await clipboard(session)).toContain(BODY);
        expect((await clipboard(session)).startsWith("{")).toBe(false);
        await pickQuickPickRow(page, "ヘルパーへ渡す形でコピー");
        await waitUntil(async () => (await clipboard(session)).startsWith("{"), "封筒が入る", 10_000);
        await waitGuideAgain(page, "ヘルパーへ渡す形でコピーしました");
        await closeGuide(page);

        /* ── 2. 次の回は、案内が出た時点で封筒 ── */
        await session.app.evaluate(({ clipboard: c }) => c.writeText("前の中身"));
        await runCommand(page, "新話投稿");
        await waitGuide(page, "2回目の案内が出る");
        expect((await clipboard(session)).startsWith("{"), "案内が出た時点で封筒になっていない").toBe(true);
        const rows = (await quickPickRows(page)).map((row) => row.label);
        expect(rows.some((label) => label.includes("本文だけコピー")), `行：${JSON.stringify(rows)}`).toBe(true);
        await pickQuickPickRow(page, "本文だけコピー");
        await waitUntil(async () => !(await clipboard(session)).startsWith("{"), "本文だけが入る", 10_000);
        await waitGuideAgain(page, "コピーし直しました");
        await closeGuide(page);

        /* ── 3. 覚えが消えて本文だけに戻る ── */
        await session.app.evaluate(({ clipboard: c }) => c.writeText("前の中身"));
        await runCommand(page, "新話投稿");
        await waitGuide(page, "3回目の案内が出る");
        expect(await clipboard(session)).toContain(BODY);
        expect((await clipboard(session)).startsWith("{")).toBe(false);
        await closeGuide(page);
      } finally {
        await session.app.evaluate(({ clipboard: c }, value) => c.writeText(value), before).catch(() => undefined);
      }
    },
    LAUNCH
  );
}, 240_000);
