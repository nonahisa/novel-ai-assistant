/**
 * .txt の記事を、［表示］の「note の画面で書く」で原稿（note）へ移す
 * （画面の自動テスト。作者の頼み 2026-12-26、台帳 D0081。設計書6.69）。
 *
 * - わけを出して1回確かめ、同じ中身の .md に替えて原稿（note）で開く。.txt は残らない
 * - 押す直前に打った（保存していない）字も、ルビの記号も、投稿の記録も残る
 * - note の画面を選んだ作品では、VS Code のファイル一覧の道（クイックオープン）から開いても原稿（note）
 * - 「ふつうの原稿の画面で書く」で戻せる
 *
 * 写真：環境変数 NOVELAI_NOTE_SHOTS に置き場を渡す。AI・GitHub は呼ばない。
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, frontFrameShowing, openEpisode, openToolTray, placeCaretAfter } from "./support/manuscriptFrame";
import { shootNoteFace } from "./support/noteFaceShots";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { countTabsNamed, dialogText, editorGroupTabs, notificationTexts, pressDialogButton } from "./support/workbenchDom";

const OLD = "2026-12-26.txt";
const NEW = "2026-12-26.md";
const OTHER = "2026-12-25.md";
const TEXT = "朝の記事です。\n\n｜珈琲《コーヒー》を飲む。\n";
const WANT = "朝の記事です。続き。\n\n｜珈琲《コーヒー》を飲む。\n";
const POSTING = ["設定", "投稿状態.json"];

async function names(session: E2ESession): Promise<string[]> {
  return (await readdir(session.manuscriptFolder)).filter((name) => /\.(txt|md)$/u.test(name)).sort();
}

async function situation(session: E2ESession): Promise<string> {
  const { page } = session;
  return JSON.stringify({
    本文: await names(session),
    タブ: await editorGroupTabs(page),
    窓: await dialogText(page),
    知らせ: await notificationTexts(page),
  });
}

async function waitWith(session: E2ESession, check: () => Promise<boolean>, label: string): Promise<void> {
  await waitUntil(check, label, 30_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（${await situation(session)}）`);
  });
}

/** 数える前に面が入れ替わると「Frame was detached」で投げる。待つ側では、まだ決まらない（undefined）として待ち直す */
const isNote = async (frame: Frame): Promise<boolean | undefined> =>
  frame.locator("#noteBar").count().then(
    (count) => count === 1,
    () => undefined
  );

test(".txt の記事 →「note の画面で書く」→ note の画面。字と投稿の記録が残る", async () => {
  await withVsCode(
    "txt から note の画面へ",
    [
      { name: OLD, text: TEXT },
      { name: OTHER, text: "きのうの記事です。\n" },
    ],
    async (session) => {
      const { page } = session;
      const plain = await openEpisode(page, OLD, "朝の記事です");
      expect(await isNote(plain)).toBe(false);
      await openToolTray(plain, "view");
      await plain.locator("#noteFace").waitFor({ state: "visible", timeout: 15_000 });
      expect(await plain.locator("#noteFace").innerText()).toBe("note の画面で書く");
      await shootNoteFace(page, "3-表示を開いた所");

      // 保存せずに、打った直後に押す
      await placeCaretAfter(plain, "朝の記事です。");
      await page.keyboard.insertText("続き。");
      await clickToolButton(plain, "noteFace");
      await waitWith(session, async () => ((await dialogText(page)) ?? "").includes("本文は1字も変えません"), "わけを出して確かめる");
      expect(await names(session), "押すまで替えない").toEqual([OTHER, OLD].sort());
      await shootNoteFace(page, "4-替える前に確かめる窓");
      await pressDialogButton(page, "替えて開く");

      // 替える前の面も同じ字を出しているので、1枚をつかんだまま待たず、そのとき前にある面を見る
      await waitWith(
        session,
        async () => {
          const frame = await frontFrameShowing(page, "朝の記事です", "原稿（note）が前に出る", 5_000).catch(() => undefined);
          return frame !== undefined && (await isNote(frame)) === true;
        },
        "note の画面で開く"
      );
      // 閉じた面が「開いている原稿」に残ると、note の面を2枚目と数える（2027-01-02 に 1.40.0 の開発中で起きた）
      const log = await readFile(path.join(session.workFolder, ".aiwriter", "logs", "actions.log"), "utf8").catch(() => "");
      console.log(`noteFaceSwitch：同じ原稿の面がもう1枚：${(log.match(/同じ原稿の面がもう1枚開かれました/gu) ?? []).length}回`);
      expect(log, "面を2枚と数えない").not.toContain("同じ原稿の面がもう1枚開かれました");
      await waitWith(session, async () => (await notificationTexts(page)).some((text) => text.includes("これから note で開きます")), "作品の開く画面が替わったことを知らせる");
      await shootNoteFace(page, "5-noteの画面で開いた所");

      expect((await readFile(path.join(session.manuscriptFolder, NEW), "utf8")).replace(/\r\n/g, "\n")).toBe(WANT);
      await holdsFor(async () => !(await names(session)).includes(OLD), "古い名前のファイルが戻ってきた", 5_000);
      const tabs = (await editorGroupTabs(page)).flat();
      expect(countTabsNamed(tabs, NEW), JSON.stringify(tabs)).toBe(1);
      expect(countTabsNamed(tabs, OLD), JSON.stringify(tabs)).toBe(0);
      const posting = JSON.parse(await readFile(path.join(session.workFolder, ...POSTING), "utf8")) as { posts: Array<Record<string, unknown>> };
      expect(posting.posts).toEqual([expect.objectContaining({ episodePath: `本文/${NEW}`, site: "note", siteEpisodeId: "n123" })]);

      // 割り当ては開いているフォルダーの設定に1行だけ。ファイル一覧の道から開いても note の画面
      const settings = path.join(path.dirname(session.workFolder), ".vscode", "settings.json");
      await waitWith(
        session,
        async () => (await readFile(settings, "utf8").catch(() => "")).includes("novelai.manuscriptEditorNote"),
        "作品フォルダーの設定に割り当てが足される"
      );
      const other = await openEpisode(page, OTHER, "きのうの記事です");
      await waitWith(session, async () => (await isNote(other)) === true, "ほかの記事も note の画面で開く");

      // 戻す道
      await clickToolButton(other, "noteFace");
      await waitWith(
        session,
        async () => {
          const frame = await frontFrameShowing(page, "きのうの記事です", "前の面", 5_000).catch(() => undefined);
          return frame !== undefined && (await isNote(frame)) === false;
        },
        "ふつうの原稿の画面へ戻る"
      );
      expect(countTabsNamed((await editorGroupTabs(page)).flat(), OTHER)).toBe(1);
    },
    {
      prepareWork: async ({ workFolder }) => {
        await mkdir(path.join(workFolder, POSTING[0]), { recursive: true });
        await writeFile(
          path.join(workFolder, ...POSTING),
          JSON.stringify({
            schemaVersion: "1",
            posts: [{ episodePath: `本文/${OLD}`, site: "note", postedAt: "2026-12-26T00:00:00.000Z", siteEpisodeId: "n123" }],
          })
        );
      },
    }
  );
}, 240_000);
