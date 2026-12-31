/**
 * 投稿先はあるのに投稿の記録が1件も無い作品で、公開済みの話を名指しして投稿を始めたとき（画面の自動テスト、
 * 設計書6.68.3。作者の実機 2026-12-24）。
 *
 * 何を見張るか：
 * - 新しい話のページを開く前に「どの話まで投稿済みですか」を訊く。閉じたら、何も開かず記録も付けない
 * - 名指しした話まで投稿済みと答えると、出し直しへ進んで作品の管理画面を開く
 * - まとめて付けた「投稿済み」が第1話だけの作品では、第2話を新しい話として開く前に、1回だけ訊く（2027-01-01）
 *
 * **作者のブラウザは開かない**（`shell.openExternal` を差し替え、行き先だけを読む）。
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { runCommand } from "./support/quickInput";
import { SIDEBAR_LAUNCH, collapseSidebarPane, expandTreeRow, showSidebar, treeContextMenu, waitTreeSettled } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { dialogText, pickQuickPickRow, pressDialogButton, quickPickRows, quickPickTitle } from "./support/workbenchDom";
import { readJsonWhenPresent } from "./support/fileSettle";

const NEW_PAGE = "https://kakuyomu.jp/my/works/1177354054934574437/episodes/new";
const MANAGE_PAGE = "https://kakuyomu.jp/my/works/1177354054934574437";
const LEDGER = { schemaVersion: "1", sites: [{ site: "kakuyomu", newEpisodeUrl: NEW_PAGE }], posts: [] };
const LAUNCH = {
  ...SIDEBAR_LAUNCH,
  globalState: { "novelai.siteLink.browserGuideShown": true },
  prepareWork: async ({ workFolder }: { workFolder: string }) => {
    await mkdir(path.join(workFolder, "設定"), { recursive: true });
    await writeFile(path.join(workFolder, "設定", "投稿状態.json"), `${JSON.stringify(LEDGER, null, 2)}\n`, "utf8");
  },
};

async function blockBrowser(session: E2ESession): Promise<void> {
  await session.app.evaluate(({ shell }) => {
    const target = globalThis as unknown as { __e2eOpened?: string[] };
    target.__e2eOpened = [];
    (shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = async (url: string) => {
      target.__e2eOpened?.push(url);
    };
  });
}

async function openedUrls(session: E2ESession): Promise<string[]> {
  return session.app.evaluate(() => (globalThis as unknown as { __e2eOpened?: string[] }).__e2eOpened ?? []);
}

async function posts(session: E2ESession): Promise<Array<{ episodePath: string }>> {
  return (await readJsonWhenPresent<{ posts: Array<{ episodePath: string }> }>(path.join(session.workFolder, "設定", "投稿状態.json"), 10_000)).posts;
}

/** 選ぶ画面の題が `needle` を含むまで待つ。VS Code 自身の「外のサイトを開きますか」は［Open］で進める */
async function waitTitle(page: Page, needle: string, what: string): Promise<string> {
  let title: string | undefined;
  await waitUntil(
    async () => {
      const dialog = await dialogText(page);
      if (dialog?.includes("open the external website")) {
        await pressDialogButton(page, "Open").catch(() => undefined);
        return false;
      }
      title = await quickPickTitle(page);
      return title !== undefined && title.includes(needle);
    },
    what,
    30_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（いまの題：${JSON.stringify(title)}／行：${JSON.stringify((await quickPickRows(page).catch(() => [])).map((row) => row.label))}）`);
  });
  return title ?? "";
}

test("投稿の記録が無い作品で公開済みの話の投稿を始めると、新しい話のページを開く前に、どの話まで出したかを訊く", async () => {
  await withVsCode(
    "投稿の記録が無い作品",
    [
      { name: "第1話_はじまり.txt", text: "　朝の駅は静かだった。\n" },
      { name: "第2話_つづき.txt", text: "　二話の本文。\n" },
    ],
    async (session) => {
      const { page } = session;
      const before = await session.app.evaluate(({ clipboard }) => clipboard.readText()).catch(() => "");
      try {
        await blockBrowser(session);
        await showSidebar(page, E2E_WORK_TITLE);
        await collapseSidebarPane(page, "AIに相談");
        await expandTreeRow(page, E2E_WORK_TITLE);
        await waitTreeSettled(page);

        await treeContextMenu(page, "第2話", "この話の投稿");
        await waitTitle(page, "どの話まで投稿済みですか", "先に、どの話まで出したかを訊く");
        await page.keyboard.press("Escape");
        await waitUntil(async () => (await quickPickTitle(page)) === undefined, "閉じると終わる", 10_000);
        expect(await openedUrls(session), "答えていないのに画面を開きました").toEqual([]);
        expect(await posts(session)).toEqual([]);

        await treeContextMenu(page, "第2話", "この話の投稿");
        await waitTitle(page, "どの話まで投稿済みですか", "もう一度始めると、また訊く");
        await pickQuickPickRow(page, "第2話");
        await waitTitle(page, "修正版を出し直すサイト", "出し直しへ進む");
        await page.keyboard.press("Enter");
        await waitTitle(page, "の修正版を カクヨム へ", "出し直しの案内が出る");
        expect(await openedUrls(session)).toEqual([MANAGE_PAGE]);
        expect(await posts(session)).toHaveLength(2);
        await pickQuickPickRow(page, "中止する");
      } finally {
        await session.app.evaluate(({ clipboard }, value) => clipboard.writeText(value), before).catch(() => undefined);
      }
    },
    LAUNCH
  );
});

test("「投稿済み」が第1話だけの作品で新話投稿を始めると、第2話のページを開く前に訊き、公開済みなら「どの話まで」を選び直せる", async () => {
  const held = {
    ...LEDGER,
    posts: [{ episodePath: "本文/第1話_はじまり.txt", site: "kakuyomu", postedAt: "2026-12-27T00:00:00.000Z", importedBaseline: true }],
  };
  await withVsCode(
    "投稿済みが1話だけの作品",
    [
      { name: "第1話_はじまり.txt", text: "　朝の駅は静かだった。\n" },
      { name: "第2話_つづき.txt", text: "　二話の本文。\n" },
      { name: "第3話_おわり.txt", text: "　三話の本文。\n" },
    ],
    async (session) => {
      const { page } = session;
      const before = await session.app.evaluate(({ clipboard }) => clipboard.readText()).catch(() => "");
      try {
        await blockBrowser(session);
        await runCommand(page, "新話投稿");
        // 訊いているのが第2話であることまで見る（用意した記録の道が違うと、第1話を訊く場面になる）
        expect(await waitTitle(page, "もう出していますか", "開く前に訊く")).toContain("第2話");
        expect(await openedUrls(session), "訊く前に開きました").toEqual([]);
        await page.keyboard.press("Escape");
        await waitUntil(async () => (await quickPickTitle(page)) === undefined, "閉じると終わる", 10_000);
        expect(await openedUrls(session), "答えていないのに開きました").toEqual([]);
        expect(await posts(session)).toHaveLength(1);

        await runCommand(page, "新話投稿");
        expect(await waitTitle(page, "もう出していますか", "もう一度始めると、また訊く")).toContain("第2話");
        await pickQuickPickRow(page, "もう公開している");
        await waitTitle(page, "どの話まで投稿済みですか", "どの話まで公開したかの一覧へ進む");
        expect(await openedUrls(session), "一覧より先に開きました").toEqual([]);
        await pickQuickPickRow(page, "第3話");
        await waitUntil(async () => (await posts(session)).length === 3, "3話とも投稿済みになる", 20_000);
        expect(await openedUrls(session), "全話が公開済みなのに、新しい話のページを開きました").toEqual([]);
      } finally {
        await session.app.evaluate(({ clipboard }, value) => clipboard.writeText(value), before).catch(() => undefined);
      }
    },
    {
      ...LAUNCH,
      prepareWork: async ({ workFolder }: { workFolder: string }) => {
        await mkdir(path.join(workFolder, "設定"), { recursive: true });
        await writeFile(path.join(workFolder, "設定", "投稿状態.json"), `${JSON.stringify(held, null, 2)}\n`, "utf8");
      },
    }
  );
});
