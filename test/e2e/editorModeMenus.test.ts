/**
 * 作者モード／編集者モードで、左の列のメニューに描かれる並び（画面の自動テスト、設計書5.6・6.113。
 * 実機確認リスト 0.119.0〜0.121.0 の 317・320・321・325・326・333 行のうち、メニューと押して起きることを
 * 機械へ移した。作者の判断 2026-11-01「作者の段は作者の操作だけ」「同期の入口は保存・同期1つ」）。
 *
 * メニューの並びの決まりは単体テスト `mainMenuModel.test.ts`・`mainMenuEntrances.test.ts`・
 * `stepMenuEditorMode.test.ts` が見ている。ここで見るのは、**本物の VS Code に描かれた並び**と、
 * **モードを切り替えた瞬間に描き直されるか**（再読み込みなしで）である。
 *
 * 1. 作者モードで作品を選んでいるとき（333・317・321）：校閲の手順は出ず、「作品管理」→「編集者連携」は作者の
 *    操作だけ（「編集者提案取込」「編集者提案確認」「校閲開始／終了」「修正提案」「校閲終了・返却」は、探しても無い）。
 *    作品を閉じると、どの作品にも関わる操作（「作者／編集者切替」「編集者として参加」と Google の2つ）が並ぶ。
 *    作品一覧の見出しのボタンは「保存・同期」。どこにも「編集部」が残っていない（320）
 * 2. 編集者モードへ切り替えた瞬間（326。設計書5.6.6）：メニューに校閲の手順（「1. 最新原稿の受け取り」〜
 *    「7. 作者の採否」）が出る。作者モードで登録した自分の作品は選べず、「招待から作品を追加」が出る。
 *    探すと「校閲開始／終了」「修正提案」「校閲終了・返却」「編集者提案確認」が見つかり、参加した作品が無いので
 *    灰色でわけが付く。「編集者の提案一覧」は見つからない（333・317）。「修正提案」（325）：本文を選ばずに
 *    動かすと「修正したい所を本文で選んでから押してください（右クリックからも出せます）。」、素のエディターで
 *    選んでから動かすと入力欄「修正提案（1/2）：修正案」へ進む。素のエディターの右クリックにも「修正提案」が出る（320）。
 *    参加した作品でメニューから押すのは `editorMenuFlow`・`editorModeProposeFromManuscript` が見ている
 * 3. 「作者モードへ切替」で戻すと、手順が消えて分類が元の並びに戻り（再読み込みなし）、
 *    「修正提案」のコマンドを直に呼ぶと「編集者モードで使う操作です」と理由が出る（325）
 *
 * **このテストでは .txt を素のテキストエディターで開く**（`workbench.editorAssociations`）。原稿エディターから
 * 「修正提案」へ進む道は作者の手に残す。GitHub は呼ばない（同期の窓・「未記録 N」を押したときの窓は見ない）。
 * **AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { findAction } from "../../src/core/actionTree";
import {
  allSidebarRowNames,
  hasMenuRow,
  isMenuShown,
  menuCategories,
  menuGroupItems,
  menuRows,
  menuRowText,
  menuWorkChoices,
  openMenuGroup,
  pressMenuRow,
  searchMenu,
} from "./support/menuRows";
import { quickInputMessage, runCommand, waitForQuickInput } from "./support/quickInput";
import { chooseWorkFromMenu, closeWorkFromMenu, NO_WORK_CHOSEN, waitMenuWork } from "./support/selectedWork";
import { SIDEBAR_LAUNCH, setSidebarPane, showSidebar } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  clearNotifications,
  dialogText,
  dismissWorkbenchHover,
  focusTextEditor,
  notificationTexts,
  pressDialogButton,
  pressWorkbenchKey,
  quickInputWaitContext,
  quickOpen,
  statusBarTexts,
  textEditorVisibleText,
} from "./support/workbenchDom";
import { EDITOR_TOP_PRESS, keysInTextFor } from "./support/keys";

const EPISODE = "001_駅.txt";
const TEXT = ["　終電を逃した駅のホームに、雨の音だけが残っていた。", ""].join("\n");

/** 作者モードで「修正提案」をコマンドとして直に押すキー（メニューからは消えるので） */
const PROPOSE_KEY = { key: "ctrl+alt+shift+y", command: "novelai.proposeEditByHand" };
const PROPOSE_PRESS = "Control+Alt+Shift+KeyY";

const LAUNCH = {
  settings: {
    ...SIDEBAR_LAUNCH.settings,
    "workbench.editorAssociations": { "*.txt": "default", "*.md": "default" },
  },
  keybindings: [...SIDEBAR_LAUNCH.keybindings, PROPOSE_KEY],
};

function labelOf(command: string): string {
  const label = findAction(command)?.label;
  if (!label) throw new Error(`actionTree に ${command} がありません`);
  return label;
}

/** 探す欄で、名前がちょうど `label` の操作が見つかるか */
async function foundInMenu(page: Page, label: string): Promise<boolean> {
  await searchMenu(page, label);
  return hasMenuRow(page, "detail", { exact: label });
}

/** 左の列に描かれているすべての行と、出ている知らせのうち「編集部」を含むもの */
async function editorialWords(page: Page): Promise<string[]> {
  return [...(await allSidebarRowNames(page)), ...(await notificationTexts(page))].filter((text) => text.includes("編集部"));
}

async function waitDialog(page: Page, includes: string, label: string): Promise<void> {
  let text = "";
  await waitUntil(async () => (text = (await dialogText(page)) ?? "").includes(includes), label, 20_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（いまの窓：${JSON.stringify(text)}／右下の知らせ：${JSON.stringify(await notificationTexts(page))}）${await quickInputWaitContext(page)}`);
  });
}

/** 素のテキストエディターで話を開き、本文が見えるまで待つ */
async function openPlain(session: E2ESession): Promise<void> {
  await quickOpen(session.page, EPISODE);
  await waitUntil(async () => (await textEditorVisibleText(session.page)).includes("終電を逃した"), "素のテキストエディターに本文が出る", 20_000);
}

/** 作品を選んでいるときの分類（画面の並びの順） */
const AUTHOR_CATEGORIES = ["執筆データ", "作品管理", "新作構想", "作品執筆", "自己校正", "投稿脱稿", "電子出版等", "資料管理", "環境設定", "ヘルプ"];
const EDITOR_STEPS = [
  "1. 最新原稿の受け取り",
  "2. 校閲範囲の選択",
  "3. 機械による検出",
  "4. 修正提案・メモ（意見）",
  "5. 置いた提案の見直し",
  "6. 校閲終了・作者へ返却",
  "7. 作者の採否",
  "ヘルプ",
];

/** 校閲の手順の行（「1. …」とヘルプ）を並びの順に */
async function editorMenuLabels(page: Page): Promise<string[]> {
  return (await menuRows(page, "editor"))
    .map((row) => row.label)
    .filter((label) => /^\d\. /.test(label) || label === "ヘルプ");
}
const EDITOR_ONLY = ["校閲開始／終了", "修正提案", "校閲終了・返却"];

test("作者モードのメニューは作者の操作だけで、編集者モードへ切り替えた瞬間に校閲の手順へ描き直され、「修正提案」は選ばずに押すと案内・選んで押すと修正案の入力へ進み、作者モードへ戻すと元の並びに戻る", async () => {
  await withVsCode(
    "作者と編集者のメニュー",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page, root } = session;
      await showSidebar(page, E2E_WORK_TITLE);

      await setSidebarPane(page, "AIに相談", false, { ifShown: true });

      /* ── 1. 作者モード：作品を選んでいるとき ── */
      await waitMenuWork(page, E2E_WORK_TITLE, "作品が1つだけなら");
      expect(await menuCategories(page)).toEqual(AUTHOR_CATEGORIES);
      expect(await isMenuShown(page, "editor"), "作者モードで校閲の手順が出ています").toBe(false);
      await openMenuGroup(page, "detail", "作品管理");
      expect(await menuGroupItems(page, "detail", "GitHub作品管理"), "「GitHub作品管理」の並び").toEqual(["GitHub初期設定", "保存・同期", "送り先の切り替え", "復元"]);
      expect(await menuGroupItems(page, "detail", "編集者連携"), "作者の「編集者連携」の並び").toEqual(["編集者へ受け渡し", "編集者の提案一覧", "編集者連携を解除", "リポジトリ削除"]);
      expect(await editorialWords(page), "作者モードのメニューに「編集部」が残っています").toEqual([]);
      for (const gone of ["編集者提案取込", "編集者提案確認", ...EDITOR_ONLY]) {
        expect(await foundInMenu(page, gone), `作者モードのメニューで探すと「${gone}」が出ます`).toBe(false);
      }
      await searchMenu(page, "");
      const posting = await menuGroupItems(page, "detail", "投稿脱稿");
      expect(posting, `「投稿脱稿」に「編集者へ受け渡し」があります：${JSON.stringify(posting)}`).not.toContain("編集者へ受け渡し");

      /* ── 1. 作者モード：作品を閉じたとき ── */
      await closeWorkFromMenu(page);
      await openMenuGroup(page, "detail", "作品管理");
      expect(await menuGroupItems(page, "detail", "GitHub作品管理"), "作品を閉じたときの「GitHub作品管理」の並び").toEqual(["保存・同期", "Google接続設定", "Googleログアウト"]);
      expect(await menuGroupItems(page, "detail", "編集者連携"), "作品を閉じたときの「編集者連携」の並び").toEqual(["作者／編集者切替", "編集者として参加"]);

      /* ── 1. 作品一覧の見出しのボタンは「保存・同期」 ── */
      await setSidebarPane(page, "作品一覧", true);
      const worksHeader = page.locator(".pane-header", { hasText: "作品一覧" }).first();
      await worksHeader.hover();
      const headerActions = await worksHeader.evaluate((node) =>
        Array.from(node.querySelectorAll(".actions .action-label")).map((el) => el.getAttribute("aria-label") ?? el.getAttribute("title") ?? "")
      );
      expect(headerActions.some((label) => label.startsWith("保存・同期")), `作品一覧の見出しのボタン：${JSON.stringify(headerActions)}`).toBe(true);
      for (const gone of ["全作品同期", "分岐合流", "競合解決"]) {
        expect(headerActions.some((label) => label.includes(gone)), `作品一覧の見出しに「${gone}」があります：${JSON.stringify(headerActions)}`).toBe(false);
      }
      expect(await editorialWords(page), "作者モードのメニューに「編集部」が残っています").toEqual([]);

      /* ── 2. 編集者モードへ切り替える ── */
      await clearNotifications(page);
      await pressMenuRow(page, "detail", labelOf("novelai.switchMode"));
      await waitDialog(page, "この環境を「編集者」として使いますか。", "「編集者」として使うかの確認の窓が出る");
      await pressDialogButton(page, "編集者にする");
      const settingsFile = path.join(root, "user-data", "User", "settings.json");
      await waitUntil(async () => /"novelai\.mode"\s*:\s*"editor"/.test(await readFile(settingsFile, "utf8").catch(() => "")), "設定 novelai.mode が editor になる", 15_000);

      // 再読み込みせずに、校閲の手順が出る（設計書5.6.6）
      await waitUntil(async () => JSON.stringify(await editorMenuLabels(page)) === JSON.stringify(EDITOR_STEPS), "校閲の手順が並ぶ", 15_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（いまの手順：${JSON.stringify(await editorMenuLabels(page))}）`);
        }
      );
      /*
        この作品は作者モードで登録した自分の作品なので、編集者モードでは選べない（作者の指示 2026-11-05 夜
        「編集モードだと自分の作品を出さないようにしてください」。`core/editorWorks.ts`）。参加の口が出る
      */
      await waitMenuWork(page, NO_WORK_CHOSEN, "参加した作品が無いまま編集者モードにすると");
      expect(await menuWorkChoices(page), "自分の作品がメニューの作品の一覧に出ています").toEqual([]);
      expect(await hasMenuRow(page, "detail", { exact: "招待から作品を追加" }), "参加の口がありません").toBe(true);

      for (const shown of [...EDITOR_ONLY, "編集者提案確認"]) {
        expect(await foundInMenu(page, shown), `編集者モードのメニューで探しても「${shown}」がありません`).toBe(true);
        expect(await menuRowText(page, "detail", { exact: shown }), `「${shown}」に灰色のわけがありません`).toContain("作品を受け取ると使えます");
      }
      expect(await foundInMenu(page, "編集者の提案一覧"), "編集者モードのメニューで探すと「編集者の提案一覧」が出ます").toBe(false);
      await searchMenu(page, "");
      expect(await editorialWords(page), "編集者モードのメニュー・知らせに「編集部」が残っています").toEqual([]);

      /* ── 2. 「修正提案」（325・320） ── */
      // 選ばずに動かす → 案内
      await clearNotifications(page);
      await openPlain(session);
      await runCommand(page, "修正提案");
      await waitUntil(
        // Mac では製品が「右クリック（Mac は control＋クリック）」と添える（keysForHost。2026-11-13 Mac の全件で落ちた）
        async () => (await notificationTexts(page)).some((text) => text.includes(keysInTextFor("修正したい所を本文で選んでから押してください（右クリックからも出せます）。"))),
        "選ばずに押すと、本文で選んでから押す案内が出る",
        15_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}／ステータスバー：${JSON.stringify(await statusBarTexts(page))}／窓：${JSON.stringify(await dialogText(page))}）${await quickInputWaitContext(page)}`);
      });
      await clearNotifications(page);

      // 素のエディターで1行を選んでから、右クリックにも「修正提案」があることを見る
      await focusTextEditor(page);
      await page.keyboard.press(EDITOR_TOP_PRESS);
      await page.keyboard.press("Shift+End");
      await dismissWorkbenchHover(page);
      await page.locator(".monaco-editor .view-lines").first().click({ button: "right", position: { x: 40, y: 8 } });
      const menuItem = page.locator(".monaco-menu .action-label", { hasText: "修正提案" }).first();
      await waitUntil(async () => (await menuItem.count()) > 0 && (await menuItem.isVisible()), "素のエディターの右クリックに「修正提案」が出る", 10_000);
      await page.keyboard.press("Escape");

      // 選び直してから動かす → 修正案の入力へ進む
      await focusTextEditor(page);
      await page.keyboard.press(EDITOR_TOP_PRESS);
      await page.keyboard.press("Shift+End");
      await runCommand(page, "修正提案");
      await waitForQuickInput(page, "修正提案（1/2）：修正案", 15_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}／入力欄の文：${JSON.stringify(await quickInputMessage(page))}）`);
      });
      await page.keyboard.press("Escape");
      // 取りやめたので、本文も提案も変わらない
      expect((await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n")).toBe(TEXT);

      /* ── 3. 作者モードへ戻す ── */
      await clearNotifications(page);
      await pressMenuRow(page, "editor", { exact: "作者モードへ切替" });
      await waitDialog(page, "この環境を「作者」に戻しますか。", "「作者」に戻すかの確認の窓が出る");
      await pressDialogButton(page, "作者に戻す");
      await waitUntil(async () => !(await isMenuShown(page, "editor")), "作者モードへ戻すと校閲の手順が消える", 15_000);
      await chooseWorkFromMenu(page, E2E_WORK_TITLE);
      await waitUntil(async () => JSON.stringify(await menuCategories(page)) === JSON.stringify(AUTHOR_CATEGORIES), "作品を選ぶと元の並びに戻る", 15_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（いまの分類：${JSON.stringify(await menuCategories(page))}）`);
        }
      );

      // 作者モードで「修正提案」を直に呼ぶと、理由が出る
      await clearNotifications(page);
      await openPlain(session);
      await pressWorkbenchKey(page, PROPOSE_PRESS);
      await waitUntil(
        async () => (await notificationTexts(page)).some((text) => text.includes("「修正提案」は、編集者モードで使う操作です。")),
        "作者モードで押すと「編集者モードで使う操作です」と理由が出る",
        15_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}）`);
      });
    },
    LAUNCH
  );
}, 300_000);
