/**
 * 左の列を開いてすぐ原稿を押したら、あとから出来上がったメニュー（WebView）が焦点を取っても、
 * 打った字は原稿に入る（設計書6.124.5。2026-12-28、Mac の全件で見つかった）。
 *
 * VS Code は左の列を開くと、いちばん上の区画へ焦点を移す。区画が WebView で、まだ出来上がっていなければ、
 * 「焦点」の便を溜めておき、出来上がったときに渡す。渡すとき、作者がもう原稿を押しているかは見ない。
 * 速い機械では出来上がるほうが先に済んで重ならないので、**原稿を押したあとに、メニューの側から焦点を取らせる**
 */
import { expect, test } from "vitest";
import { composeText, openEpisode } from "./support/manuscriptFrame";
import { waitMenuFrame } from "./support/menuRows";
import { SIDEBAR_LAUNCH, treeRow } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { focusedWebviewPlace, pressWorkbenchKey } from "./support/workbenchDom";

const EPISODE = { name: "第1話_はじまり.txt", text: "一話の本文。\n" };

test("左の列を開いてすぐ原稿を押したら、メニューが遅れて焦点を取っても原稿へ戻り、打った字が入る", async () => {
  await withVsCode(
    "メニューに取られた焦点",
    [EPISODE],
    async ({ page }) => {
      const frame = await openEpisode(page, EPISODE.name, "一話の本文");
      await pressWorkbenchKey(page, "Control+Alt+Shift+KeyJ");
      const menu = await waitMenuFrame(page);
      const box = await (await frame.frameElement()).boundingBox();
      if (!box) throw new Error("原稿の画面の場所が読めません");
      await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
      const editor = async () => (await focusedWebviewPlace(page)).startsWith("workbench.parts.editor");
      await waitUntil(editor, "押した原稿に焦点が載る", 5_000);

      await menu.evaluate(() => window.focus());
      await waitUntil(editor, "メニューに取られた焦点が、原稿へ戻る", 5_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（焦点：${await focusedWebviewPlace(page)}）`);
      });
      await page.waitForTimeout(300);
      expect(await editor(), `焦点：${await focusedWebviewPlace(page)}`).toBe(true);
      await page.keyboard.type("abc");
      await waitUntil(async () => (await composeText(frame)).includes("abc"), "打った字が原稿に入る", 5_000);
    },
    SIDEBAR_LAUNCH
  );
}, 180_000);

test("左の列を開いてすぐ作品の行を押したら、メニューが遅れて焦点を取っても作品一覧へ戻る", async () => {
  await withVsCode(
    "メニューに取られた作品一覧の焦点",
    [EPISODE],
    async ({ page }) => {
      await openEpisode(page, EPISODE.name, "一話の本文");
      await pressWorkbenchKey(page, "Control+Alt+Shift+KeyJ");
      const menu = await waitMenuFrame(page);
      await treeRow(page, E2E_WORK_TITLE).click();
      const list = () => page.evaluate(() => document.activeElement?.closest(".part.sidebar .monaco-list") != null);
      await waitUntil(list, "押した作品一覧に焦点が載る", 5_000);
      // 押した知らせが拡張機能へ届く間を置く（届く前に取られた分は、見張れない）
      await page.waitForTimeout(200);
      await menu.evaluate(() => window.focus());
      await waitUntil(async () => (await focusedWebviewPlace(page)).includes("メニュー"), "メニューが焦点を取る", 2_000).catch(() => undefined);
      await waitUntil(list, "メニューに取られた焦点が、作品一覧へ戻る", 5_000);
      await page.waitForTimeout(300);
      expect(await list()).toBe(true);
    },
    SIDEBAR_LAUNCH
  );
}, 180_000);
