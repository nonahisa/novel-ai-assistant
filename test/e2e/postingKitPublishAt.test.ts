/**
 * 公開日時と割り込みの番号を、最初のコピーより前に確かめて封筒へ入れる（画面の自動テスト。
 * 設計書6.79.10・6.113。作者の答え 2026-12-27）。
 *
 * 見張ること：
 * 1. WEB連載の予定のある作品で、ヘルパー用のコピーを覚えたサイトへ出すと、**コピーより前に**予定日の
 *    入った入力欄が出る。そのまま Enter で、クリップボードの封筒が版2・日時入りになる
 * 2. 空にして Enter なら、版1・日時なしの封筒になる
 * 3. なろうで、もう出した話の手前の話を出すと、割り込みの番号の案が出る。Enter で番号入りの封筒になる
 *
 * 日付は実行の日に左右されないよう、**連載の開始日を30日先**に置き、期待する日もその開始日から組む。
 * 外のブラウザは開かせない。クリップボードは本物の OS のものを通るので、走らせたあと前の中身へ戻す。
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { answerInput, runCommand, waitForQuickInput } from "./support/quickInput";
import { schedule, serialRule, writeScheduleFile } from "./support/scheduleFixture";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { dialogText, pickQuickPickRow, pressDialogButton, quickPickPlaceholder, quickPickRows, quickPickTitle } from "./support/workbenchDom";

const EPISODES = [
  { name: "第1話_はじまり.txt", text: "　朝の駅は静かだった。\n" },
  { name: "第2話_つづき.txt", text: "　昼の駅は混んでいた。\n" },
  { name: "第3話_おわり.txt", text: "　夜の駅は暗かった。\n" },
];
const MARK = "公開日時の試験の前の中身";

/** 日本時間で今日から `days` 日先（`YYYY-MM-DD`） */
function japanDay(days: number): string {
  return new Date(Date.now() + (days * 24 + 9) * 3_600_000).toISOString().slice(0, 10);
}

function launch(input: {
  ledger: object;
  startDate?: string;
  helperSites: string[];
}): LaunchOptions {
  return {
    globalState: {
      "novelai.siteLink.browserGuideShown": true,
      "novelai.postingHelperSites.v1": input.helperSites,
    },
    prepareWork: async ({ workFolder }) => {
      const settings = path.join(workFolder, "設定");
      await mkdir(settings, { recursive: true });
      await writeFile(path.join(settings, "投稿状態.json"), `${JSON.stringify(input.ledger, null, 2)}\n`, "utf8");
      if (input.startDate === undefined) return;
      const serial = schedule({
        id: "serial_publish_at",
        kind: "webSerial",
        name: "連載",
        steps: [],
        milestone: input.startDate,
        serial: serialRule({ time: "18:00" }),
      });
      await writeScheduleFile(workFolder, [serial]);
    },
  };
}

const post = (name: string, site: string) => ({
  episodePath: `本文/${name}`,
  site,
  postedAt: "2026-10-01T00:00:00.000Z",
});

async function clipboard(session: E2ESession): Promise<string> {
  return session.app.evaluate(({ clipboard: c }) => c.readText());
}

async function envelope(session: E2ESession): Promise<Record<string, unknown>> {
  const text = await clipboard(session);
  expect(text.startsWith("{"), `クリップボードが封筒でない：${text.slice(0, 80)}`).toBe(true);
  return JSON.parse(text) as Record<string, unknown>;
}

/** 外のブラウザを開かせず、クリップボードを試験のあとで戻す */
async function guarded(session: E2ESession, body: () => Promise<void>): Promise<void> {
  const before = await clipboard(session).catch(() => "");
  try {
    await session.app.evaluate(({ shell }) => {
      (shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = async () => undefined;
    });
    await session.app.evaluate(({ clipboard: c }, value) => c.writeText(value), MARK);
    await body();
  } finally {
    await session.app.evaluate(({ clipboard: c }, value) => c.writeText(value), before).catch(() => undefined);
  }
}

async function waitGuide(page: Page, siteLabel: string): Promise<void> {
  await waitUntil(
    async () => {
      const dialog = await dialogText(page);
      if (dialog?.includes("open the external website")) {
        await pressDialogButton(page, "Open").catch(() => undefined);
        return false;
      }
      return (await quickPickTitle(page))?.includes(`を ${siteLabel} へ`) === true;
    },
    `${siteLabel}の案内が出る`,
    30_000
  ).catch(async (error: unknown) => {
    throw new Error(
      `${String(error)}（いまの題：${JSON.stringify(await quickPickTitle(page))}／行：${JSON.stringify((await quickPickRows(page).catch(() => [])).map((row) => row.label))}）`
    );
  });
}

async function closeGuide(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await waitUntil(async () => (await quickPickTitle(page)) === undefined, "案内が閉じる", 10_000);
}

async function inputValue(page: Page): Promise<string> {
  return page.locator(".quick-input-widget input").first().inputValue();
}

test("予定のある作品では、コピーの前に予定日の入った欄が出る。Enter で日時入り、空なら日時なしの封筒になる", async () => {
  const startDate = japanDay(30);
  // 毎日更新の第2話なので、開始日の翌日
  const expected = `${japanDay(31)} 18:00`;
  await withVsCode(
    "投稿の公開日時",
    EPISODES,
    async (session) => {
      const { page } = session;
      await guarded(session, async () => {
        /* ── 1. そのまま Enter ── */
        await runCommand(page, "新話投稿");
        await waitForQuickInput(page, "公開日時", 30_000);
        expect(await inputValue(page)).toBe(expected);
        expect(await clipboard(session), "確かめる前にコピーした").toBe(MARK);
        await page.keyboard.press("Enter");
        await waitGuide(page, "カクヨム");
        expect(await envelope(session)).toMatchObject({
          "novelai-post": 2,
          site: "kakuyomu",
          publishAt: `${expected.replace(" ", "T")}+09:00`,
        });
        expect(await quickPickPlaceholder(page)).toContain("すぐ公開されます");
        expect((await quickPickRows(page)).some((row) => row.label.includes("公開日時"))).toBe(true);
        await closeGuide(page);

        /* ── 2. 空にして Enter ── */
        await session.app.evaluate(({ clipboard: c }, value) => c.writeText(value), MARK);
        await runCommand(page, "新話投稿");
        await waitForQuickInput(page, "公開日時", 30_000);
        await answerInput(page, "");
        await waitGuide(page, "カクヨム");
        const plain = await envelope(session);
        expect(plain["novelai-post"]).toBe(1);
        expect("publishAt" in plain).toBe(false);
        await closeGuide(page);
      });
    },
    launch({
      startDate,
      helperSites: ["kakuyomu"],
      ledger: {
        schemaVersion: "1",
        sites: [{ site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/1177354054934574437/episodes/new" }],
        posts: [post(EPISODES[0].name, "kakuyomu")],
      },
    })
  );
}, 240_000);

test("なろうで、もう出した話の手前の話を出すと、割り込みの番号の案が出て、Enter で番号入りの封筒になる", async () => {
  await withVsCode(
    "なろうの割り込みの番号",
    EPISODES,
    async (session) => {
      const { page } = session;
      await guarded(session, async () => {
        await runCommand(page, "新話投稿");
        // 後ろの話に記録があるので、先に「もう出していますか」が出る
        await waitForQuickInput(page, "投稿済みですか", 30_000);
        await pickQuickPickRow(page, "まだ出していない");
        await waitForQuickInput(page, "割り込みの番号", 30_000);
        expect(await inputValue(page)).toBe("2");
        expect(await clipboard(session), "確かめる前にコピーした").toBe(MARK);
        await page.keyboard.press("Enter");
        // なろうは、ブラウザを開く前にヘルパーのアイコンの案内を出す（T0105。カクヨムは出さない）
        // 中央の窓ではなく、上の選ぶ窓に出る（confirmRun）。［開く］は［開く（以降は訊かない）］より上に並ぶ
        await waitForQuickInput(page, "小説家になろうの投稿画面を開きます", 30_000);
        expect((await quickPickRows(page))[0]?.label, "いちばん上の行が［開く］").toMatch(/開く$/);
        await pickQuickPickRow(page, "開く");
        await waitGuide(page, "小説家になろう");
        expect(await envelope(session)).toMatchObject({ "novelai-post": 2, site: "narou", insertAt: 2 });
        await closeGuide(page);
      });
    },
    launch({
      helperSites: ["narou"],
      ledger: {
        schemaVersion: "1",
        sites: [{ site: "narou", newEpisodeUrl: "https://syosetu.com/usernoveldatamanage/top/ncode/2468101/noveltype/1/" }],
        posts: [post(EPISODES[0].name, "narou"), post(EPISODES[2].name, "narou")],
      },
    })
  );
}, 240_000);
