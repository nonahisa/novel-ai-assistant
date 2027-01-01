/**
 * 「復元」を、作品が2つある置き場（書庫）で押して、最後まで済む（画面の自動テスト、設計書5.5.10）。
 *
 * 1.32.2 までは、`git diff` が置き場の根からの道で両方の作品ぶんを返すので、本文を書き戻したあと、
 * あとで書いた話を消す所で止まり、「復元できませんでした」と出て話が残った（2026-12-24 に見つかった）。
 * git だけの動きは `test/unit/features/gitRestoreRealGit.test.ts` が見る。ここは、作者の押す順で
 * 窓の件数・知らせ・ディスクの中身まで見る。
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { gitWhileRunning, initRepoWithFirstCommit, porcelainLines } from "./support/gitFixture";
import { describeNotices, waitForNotice } from "./support/noticeRecord";
import { runCommand } from "./support/quickInput";
import { E2E_WORK_TITLE, withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { clearNotifications, dialogText, pickQuickPickRow, pressDialogButton, quickInputWaitContext, quickPickTitle } from "./support/workbenchDom";

const FIRST = "001_はじまり.txt";
const LATER = "002_あとで書いた話.txt";
const OTHER_TITLE = "B 隣の作品";
const OLD_DATE = "2026-12-01T10:00:00+09:00";

test("書庫の作品で「復元」を押すと、前の版の本文に戻り、あとで書いた話が消え、隣の作品は変わらない", async () => {
  await withVsCode(
    "書庫の復元",
    [{ name: FIRST, text: "　はじめの本文。\n" }],
    async (session) => {
      const { page, workFolder, manuscriptFolder } = session;
      const library = path.dirname(workFolder);
      const other = path.join(library, OTHER_TITLE, "本文", "001_となり.txt");

      // 戻す先の版。作品の登録で増えた印（.aiwriter・.gitignore）も入れておく
      await gitWhileRunning(library, ["add", "-A"]);
      await gitWhileRunning(library, ["commit", "--quiet", "--allow-empty", "--date", OLD_DATE, "-m", "登録のあと"]);

      // 前の版のあとで、両方の作品を直し、こちらに話を1つ足す
      await writeFile(path.join(manuscriptFolder, FIRST), "　書き直して失敗した本文。\n", "utf8");
      await writeFile(path.join(manuscriptFolder, LATER), "　あとで書いた話。\n", "utf8");
      await writeFile(other, "　隣の作品も直した。\n", "utf8");
      await gitWhileRunning(library, ["add", "-A"]);
      await gitWhileRunning(library, ["commit", "--quiet", "-m", "あとの直し"]);
      await clearNotifications(page);

      const since = Date.now();
      await runCommand(page, "復元（以前の状態）");
      const titleHas = (text: string) => async (): Promise<boolean> => ((await quickPickTitle(page)) ?? "").includes(text);
      await waitUntil(async () => (await quickPickTitle(page)) !== undefined, "「復元」で選ぶ画面が出る", 30_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}${await quickInputWaitContext(page)}（${await describeNotices(session)}）`);
      });
      if (!(await titleHas("いつの状態に戻しますか")())) await pickQuickPickRow(page, E2E_WORK_TITLE);
      await waitUntil(titleHas("いつの状態に戻しますか"), "版を選ぶ画面が出る", 30_000);
      await pickQuickPickRow(page, "2026-12-01 10:00");

      await waitUntil(async () => /の状態に戻しますか/.test((await dialogText(page)) ?? ""), "確認の窓が出る", 30_000);
      const asked = (await dialogText(page)) ?? "";
      // 件数は、この作品のファイルだけ
      expect(asked).toContain("1 個のファイルが削除されます");
      expect(asked).toContain(LATER);
      expect(asked).not.toContain("となり");
      await pressDialogButton(page, "戻す");

      await waitForNotice(session, (message) => /の状態に戻しました。/.test(message), "戻したことの知らせ", { since, timeoutMs: 60_000 });
      expect(await readFile(path.join(manuscriptFolder, FIRST), "utf8")).toBe("　はじめの本文。\n");
      expect(existsSync(path.join(manuscriptFolder, LATER)), "あとで書いた話は消えている").toBe(false);
      expect(await readFile(other, "utf8")).toBe("　隣の作品も直した。\n");
      // 戻したことが記録に残り、本文に書きかけの形が残らない
      expect((await porcelainLines(library)).filter((line) => line.includes("本文"))).toEqual([]);
    },
    {
      prepareWork: async ({ workFolder }) => {
        const library = path.dirname(workFolder);
        await mkdir(path.join(library, OTHER_TITLE, "本文"), { recursive: true });
        await writeFile(path.join(library, OTHER_TITLE, "本文", "001_となり.txt"), "　隣の作品の本文。\n", "utf8");
        await initRepoWithFirstCommit(library);
      },
    }
  );
}, 240_000);
