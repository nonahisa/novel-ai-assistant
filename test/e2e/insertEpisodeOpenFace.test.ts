/**
 * 話を開いたまま、その前に新しい話を挿入しても、開いていた画面は新しい話数のファイルへ付いて行く
 * （受付 T0107。設計書6.67.2）。
 *
 * 挿入のあと、元の名前の場所には新しい話が来る。元の名前の画面が残っていると、そこで打って保存したときに、
 * 前の名前のファイルがまたできる（または、新しい話の中身が前の話の本文に替わる）。話数の付け替えは面を閉じない
 * （`closeRenamedManuscript` を通らない）ので、VS Code がタブを移すことに頼っている。単体テストでは写せない。
 *
 * 原稿エディターと、VS Code の標準の文字の画面の両方で見る。AI・GitHub は呼ばない。
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { frontFrameShowing, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { answerInput, waitForQuickInput } from "./support/quickInput";
import { collapseSidebarPane, expandTreeRow, showSidebar, SIDEBAR_LAUNCH, treeContextMenu, waitTreeSettled } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  activateTab,
  dialogText,
  editorGroupTabs,
  focusTextEditor,
  pressDialogButton,
  pressWorkbenchKey,
  tabIsDirty,
  tabNamesInclude,
  textEditorVisibleText,
} from "./support/workbenchDom";

const EPISODES = [
  { name: "第1話_はじまり.txt", text: "一話の本文。\n" },
  { name: "第2話_つづき.txt", text: "二話の本文。\n" },
  { name: "第3話_山場.txt", text: "三話の本文。\n" },
];
const OLD_NAME = "第2話_つづき.txt";
const NEW_NAME = "第3話_つづき.txt";
const MARKER = "二話の本文。";
const TYPED = "あとから足した字";

const AS_TEXT_PRESS = "Control+Alt+Shift+F6";
const LAUNCH = {
  ...SIDEBAR_LAUNCH,
  keybindings: [...SIDEBAR_LAUNCH.keybindings, { key: "ctrl+alt+shift+f6", command: "workbench.action.reopenTextEditor" }],
};

const names = async (session: E2ESession): Promise<string[]> =>
  (await readdir(session.manuscriptFolder)).filter((name) => name.endsWith(".txt")).sort();
const textOf = (session: E2ESession, name: string): Promise<string> =>
  readFile(path.join(session.manuscriptFolder, name), "utf8").catch(() => "");

/** 第2話の前に「割り込み」を挿入し、ファイルがそろうまで待つ */
async function insertBeforeSecond(session: E2ESession): Promise<void> {
  const { page } = session;
  await showSidebar(page, E2E_WORK_TITLE);
  await collapseSidebarPane(page, "AIに相談");
  await expandTreeRow(page, E2E_WORK_TITLE);
  await waitTreeSettled(page);
  await treeContextMenu(page, "第2話", "この話の前に挿入");
  await waitForQuickInput(page, "この話の前に挿入", 30_000);
  await answerInput(page, "割り込み");
  await waitUntil(async () => ((await dialogText(page)) ?? "").includes("話数を付け替えます"), "付け替えの確認の窓が出る", 20_000);
  await pressDialogButton(page, "付け替える");
  await waitUntil(async () => (await names(session)).join() === ["第1話_はじまり.txt", "第2話_割り込み.txt", NEW_NAME, "第4話_山場.txt"].sort().join(), "付け替えと新しい話がそろう", 20_000);
}

/** 打って保存したあと、字は新しい名前のファイルだけに入り、前の名前のファイルはできない */
async function expectOnlyMoved(session: E2ESession): Promise<void> {
  await waitUntil(async () => (await textOf(session, NEW_NAME)).includes(TYPED), "打った字が、新しい話数のファイルに入る", 15_000);
  await holdsFor(async () => !(await names(session)).includes(OLD_NAME), "前の名前のファイルができないまま", 3_000);
  expect(await textOf(session, "第2話_割り込み.txt")).not.toContain("二話");
  expect(await names(session)).toHaveLength(4);
}

test("原稿エディターで開いている話の前に挿入すると、画面は新しい話数へ付いて行き、打った字もそこへ入る", async () => {
  await withVsCode(
    "挿入と開いている原稿エディター",
    EPISODES,
    async (session) => {
      const { page } = session;
      await openEpisode(page, OLD_NAME, MARKER);
      await insertBeforeSecond(session);
      const tabs = async (): Promise<string[]> => (await editorGroupTabs(page)).flat();
      await waitUntil(async () => tabNamesInclude(await tabs(), NEW_NAME), "開いていたタブが新しい名前になる", 15_000);
      expect(tabNamesInclude(await tabs(), OLD_NAME), `前の名前のタブが残った：${(await tabs()).join(" / ")}`).toBe(false);

      await activateTab(page, NEW_NAME);
      const frame = await frontFrameShowing(page, MARKER, "新しい名前のタブが本文を描く");
      await placeCaretAfter(frame, MARKER);
      await page.keyboard.insertText(TYPED);
      await waitUntil(() => tabIsDirty(page, NEW_NAME), "未保存の印が付く");
      await page.keyboard.press("ControlOrMeta+KeyS");
      await expectOnlyMoved(session);
    },
    LAUNCH
  );
}, 180_000);

test("標準の文字の画面で開いている話の前に挿入しても、打った字は新しい話数のファイルへ入る", async () => {
  await withVsCode(
    "挿入と開いている文字の画面",
    EPISODES,
    async (session) => {
      const { page } = session;
      await openEpisode(page, OLD_NAME, MARKER);
      await pressWorkbenchKey(page, AS_TEXT_PRESS);
      await waitUntil(async () => (await textEditorVisibleText(page)).includes(MARKER), "文字の画面に替わる", 15_000);
      await insertBeforeSecond(session);
      const tabs = async (): Promise<string[]> => (await editorGroupTabs(page)).flat();
      await waitUntil(async () => tabNamesInclude(await tabs(), NEW_NAME), "開いていたタブが新しい名前になる", 15_000);
      expect(tabNamesInclude(await tabs(), OLD_NAME), `前の名前のタブが残った：${(await tabs()).join(" / ")}`).toBe(false);

      await activateTab(page, NEW_NAME);
      await waitUntil(async () => (await textEditorVisibleText(page)).includes(MARKER), "新しい名前のタブに本文が出る", 15_000);
      await focusTextEditor(page);
      await page.keyboard.press("ControlOrMeta+Home");
      await page.keyboard.insertText(TYPED);
      await waitUntil(() => tabIsDirty(page, NEW_NAME), "未保存の印が付く");
      await page.keyboard.press("ControlOrMeta+KeyS");
      await expectOnlyMoved(session);
    },
    LAUNCH
  );
}, 180_000);
