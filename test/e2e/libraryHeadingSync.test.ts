/**
 * 書庫の見出しに、置き場ぜんぶの同期の札と最後に記録した日が出る（画面の自動テスト、設計書6.97.7。
 * 2026-11-30、モバイル版とそろえた）。
 *
 * 何を見張るか：
 * - 書庫が1つだけでも見出しの段が出る（作者の答え 2026-11-30「1つでも出す」）
 * - 書き足して記録していないファイルができると、見出しの説明が「［記録待ち1］11/29」の形になる。
 *   日付は置き場の最後の記録の日（`git log -1` の日付と同じ）
 *
 * **GitHub は呼ばない。** 送り先は同じ一時フォルダーの中の裸の置き場（`support/gitFixture.ts` の
 * `addLocalRemote`）。書庫のフォルダーそのものを置き場にするので、1つ上に `.git` がある作品＝書庫になる。
 *
 * 作品を登録すると製品が作品の印（`.aiwriter/config.json`・`.gitignore`）を書くので、起こした直後は
 * それが「未記録」に数えられる。登録のあとでその分を記録・送信してから（作者の操作ではない準備として、
 * git を直に打つ）、数え始める。
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { describeNotices } from "./support/noticeRecord";
import { addLocalRemote, gitWhileRunning, initRepoWithFirstCommit, porcelainLines } from "./support/gitFixture";
import { SIDEBAR_LAUNCH, showSidebar, treeRow } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_はじまり.txt";
const LIBRARY_NAME = "書庫";

/** 書庫の見出しの行の説明（description）。行が無ければ undefined */
async function headingDescription(page: Page): Promise<string | undefined> {
  const row = treeRow(page, LIBRARY_NAME);
  if ((await row.count()) === 0) return undefined;
  return ((await row.locator(".label-description").first().textContent().catch(() => "")) ?? "").trim();
}

/** 置き場の最後の記録の日を、製品と同じ「月/日」で（年が違えば年も） */
async function lastCommitDay(repo: string): Promise<string> {
  const iso = (await gitWhileRunning(repo, ["log", "-1", "--format=%cI"])).trim();
  const at = new Date(iso);
  const monthDay = `${at.getMonth() + 1}/${at.getDate()}`;
  return at.getFullYear() === new Date().getFullYear() ? monthDay : `${at.getFullYear()}/${monthDay}`;
}

/** 登録で増えた作品の印を記録して送り、`git status` が空の状態から始める（作者の操作ではない準備） */
async function settleBaseline(repo: string): Promise<void> {
  await gitWhileRunning(repo, ["add", "-A"]);
  if ((await gitWhileRunning(repo, ["status", "--porcelain"])).trim() !== "") {
    await gitWhileRunning(repo, ["commit", "--quiet", "-m", "作品の登録の印"]);
  }
  await gitWhileRunning(repo, ["push", "--quiet"]);
  const left = await porcelainLines(repo);
  if (left.length > 0) throw new Error(`準備の記録のあとも git status が空になりません：${JSON.stringify(left)}`);
}

async function describeHeading(session: E2ESession, repo: string): Promise<string> {
  const label = (await treeRow(session.page, LIBRARY_NAME).getAttribute("aria-label").catch(() => null)) ?? "（見出しの行なし）";
  return (
    `見出し：${label}／説明：${JSON.stringify(await headingDescription(session.page))}` +
    `／git status：${JSON.stringify(await porcelainLines(repo).catch((error: unknown) => [String(error)]))}` +
    `／${await describeNotices(session)}`
  );
}

test("書庫が1つでも見出しが出て、説明に置き場ぜんぶの札と最後に記録した日が出る", async () => {
  await withVsCode(
    "書庫の見出しの札と日付",
    [{ name: EPISODE, text: "　一話の本文。\n" }],
    async (session) => {
      const { page } = session;
      const library = path.dirname(session.workFolder);
      await settleBaseline(library);
      await showSidebar(page, LIBRARY_NAME);
      // 作品の行は見出しの中にそのまま並ぶ（既定で開いている）
      await waitUntil(
        async () => (await page.locator(`.monaco-list-row[aria-label*="${E2E_WORK_TITLE}"]`).count()) > 0,
        "見出しの中に作品の行が出る",
        30_000
      );

      // 日付は置き場の最後の記録（いま準備で記録した分）の日。
      // **「日付だけ」の形はここでは見ない**——準備の記録は .git の中だけが変わるので見張りが
      // 数え直さず、登録の印の「記録待ち」が残ったままになりうる（「日付だけ」は単体テストが見る）
      const day = await lastCommitDay(library);

      // 記録していないファイルを足すと、置き場ぜんぶの「記録待ち」が見出しに出る（見張りが数え直す）
      await writeFile(path.join(session.workFolder, "本文", "002_つづき.txt"), "　二話の本文。\n", "utf8");
      await waitUntil(
        async () => (await headingDescription(page)) === `［記録待ち1］${day}`,
        `見出しの説明が「［記録待ち1］${day}」になる`,
        30_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（${await describeHeading(session, library)}）`);
      });
      expect(await porcelainLines(library)).toHaveLength(1);
    },
    {
      settings: { ...SIDEBAR_LAUNCH.settings },
      keybindings: [...SIDEBAR_LAUNCH.keybindings],
      prepareWork: async ({ workFolder }) => {
        // 書庫そのものを1つの置き場にする（作品の1つ上に .git がある＝書庫。作品は1つだけ）
        const libraryFolder = path.dirname(workFolder);
        await initRepoWithFirstCommit(libraryFolder);
        await addLocalRemote(libraryFolder, path.join(path.dirname(libraryFolder), "送り先.git"));
      },
    }
  );
}, 300_000);
