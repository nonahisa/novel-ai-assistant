/**
 * 同期の退避に残った文を、今の本文と並べて見て、戻したい所だけ戻す（設計書5.5.18 ①。作者の決定 D0080、2026-12-26）。
 *
 * 何を見張るか：
 * - 知らせの［退避の文を見る］→ 話を選ぶ → **素の差分の画面**が開く（.txt の話でも、原稿エディターの並びにならない）
 * - 差分の矢印を押すと、その所だけ退避の文になり、ほかの違いは今の本文のまま。保存するまでファイルは変わらない
 * - ［別ファイルに取り出す］で「以前のバージョン」に新しいファイルができ、今の本文と退避は変わらない
 *
 * 右を読むだけにする形・名前の番号・Shift_JIS は単体テスト（`unit/features/strandedDraftCompare.test.ts`）が見ている。
 *
 * 退避は、起こす前に git で作る（前のバージョンの取り込みが残した形）。知らせは「全作品同期」のあとに出す。
 * 送り先は同じ一時フォルダーの裸の置き場で、GitHub は呼ばない。
 */
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { readFileWhenPresent } from "./support/fileSettle";
import { addLocalRemote, git, gitWhileRunning, initRepoWithFirstCommit } from "./support/gitFixture";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  dialogText,
  editorGroupTabs,
  notificationTexts,
  pickQuickPickRow,
  pressDialogButton,
  pressNoticeButton,
  pressWorkbenchKey,
  textEditorVisibleText,
  waitForQuickPick,
} from "./support/workbenchDom";

const EPISODE = "第1話_はじまり.txt";
const NAME = "第1話_はじまり";
const body = (second: string, sixth: string): string => ["一行目。", second, "三行目。", "四行目。", "五行目。", sixth, ""].join("\n");
const NOW = body("今の二行目。", "今の六行目。");
const DRAFT = body("退避の二行目。", "退避の六行目。");
const PREVIOUS = "以前のバージョン";
const SYNC_ALL_KEY = "ctrl+alt+shift+f";
const SYNC_ALL_PRESS = "Control+Alt+Shift+KeyF";

const lf = (text: string): string => text.replace(/\r\n/g, "\n");

test("退避の文を今の本文と並べ、矢印を押した所だけ戻す。別のファイルにも取り出せる", async () => {
  await withVsCode(
    "退避の文の画面",
    [{ name: EPISODE, text: NOW }],
    async (session) => {
      const { page, workFolder, manuscriptFolder } = session;
      const file = path.join(manuscriptFolder, EPISODE);
      const stashes = (): Promise<string> => gitWhileRunning(workFolder, ["stash", "list", "--format=%H %gs"]);
      const kept = await stashes();

      await pressWorkbenchKey(page, SYNC_ALL_PRESS);
      await waitUntil(async () => ((await dialogText(page)) ?? "").includes("か所を同期します"), "同期の確認の窓が出る", 30_000);
      await pressDialogButton(page, "同期する");
      await pressNoticeButton(page, "退避の文を見る", 60_000);
      const rows = await waitForQuickPick(page, "退避の文");
      expect(rows.map((row) => row.label).filter((label) => !label.includes("取りやめる"))).toEqual([NAME]);
      await pickQuickPickRow(page, NAME);

      const title = `${NAME}：退避の文 ↔ 今の本文`;
      await waitUntil(async () => (await editorGroupTabs(page)).flat().some((name) => name.includes(title)), "差分のタブが出る", 30_000);
      await waitUntil(
        async () => {
          const shown = await textEditorVisibleText(page);
          return shown.includes("退避の二行目。") && shown.includes("今の二行目。");
        },
        "素の差分の画面に、退避の文と今の本文が並ぶ"
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}）`);
      });

      // 1つ目の違いの矢印。並べた形では右向き、窓が狭くて1列のときは「元に戻す」の絵になる
      await page.locator(".monaco-diff-editor .editor.modified .view-line", { hasText: "今の二行目。" }).first().hover();
      await page
        .locator(".monaco-diff-editor .gutterItem .codicon-arrow-right, .monaco-diff-editor .gutterItem .codicon-discard")
        .first()
        .click();
      const modified = page.locator(".monaco-diff-editor .editor.modified .view-lines").first();
      await waitUntil(async () => (await modified.innerText()).includes("退避の二行目。"), "矢印を押した所が退避の文になる");
      expect(await modified.innerText(), "押していない所は今の本文のまま").toContain("今の六行目。");
      expect(lf(await readFile(file, "utf8")), "保存するまでファイルは変わらない").toBe(NOW);

      await modified.click({ position: { x: 20, y: 10 } });
      await page.keyboard.press("ControlOrMeta+s");
      const restored = body("退避の二行目。", "今の六行目。");
      await waitUntil(async () => lf(await readFile(file, "utf8")) === restored, "保存すると、その所だけが戻った本文になる");

      await pressNoticeButton(page, "別ファイルに取り出す");
      const folder = path.join(workFolder, PREVIOUS);
      await waitUntil(
        async () => existsSync(folder) && (await readdir(folder)).some((name) => name.endsWith("）.txt")),
        "「以前のバージョン」に取り出したファイルができる"
      );
      const copies = (await readdir(folder)).filter((name) => name.endsWith(".txt"));
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatch(/^第1話_はじまり（退避の文 \d{4}-\d{2}-\d{2} \d{4}）\.txt$/);
      expect(lf(await readFileWhenPresent(path.join(folder, copies[0])))).toBe(DRAFT);
      expect(lf(await readFile(file, "utf8")), "取り出しは今の本文を変えない").toBe(restored);
      expect(await stashes(), "退避は消えない").toBe(kept);
    },
    {
      keybindings: [{ key: SYNC_ALL_KEY, command: "novelai.syncAllWorks" }],
      prepareWork: async ({ workFolder, manuscriptFolder }) => {
        await initRepoWithFirstCommit(workFolder);
        await addLocalRemote(workFolder, path.join(path.dirname(path.dirname(workFolder)), "送り先.git"));
        await writeFile(path.join(manuscriptFolder, EPISODE), DRAFT, "utf8");
        const id = (await git(workFolder, ["stash", "create", "autostash"])).trim();
        await git(workFolder, ["checkout", "--", ":/"]);
        await git(workFolder, ["stash", "store", "-m", "autostash", id]);
      },
    }
  );
}, 240_000);
