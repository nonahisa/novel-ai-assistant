/**
 * 「選んだ作品」を画面から選び、画面から読む（設計書6.124.5）。
 *
 * いまの作品は拡張機能の1か所だけが持ち、メニューのいちばん上・作品一覧・相談が同じものを読む。
 * ここには、その選び方と読み方だけを置く。
 */
import type { Page } from "playwright-core";
import { closeMenuWork, menuWorkTitle, pickMenuWork } from "./menuRows";
import { runCommand } from "./quickInput";
import { waitUntil } from "./wait";
import { pickQuickPickRow, waitForQuickPick } from "./workbenchDom";

/** 作品を選ぶ窓（「作品選択」）の題 */
export const CHOOSE_WORK_TITLE = "作品選択";

/** 作品を選んでいないとき、メニューのいちばん上のボタンに出る字 */
export const NO_WORK_CHOSEN = "作品選択";

/** メニューのいちばん上に `title`（作品名か `NO_WORK_CHOSEN`）が出るまで待つ */
export async function waitMenuWork(page: Page, title: string, when: string): Promise<void> {
  await waitUntil(async () => (await menuWorkTitle(page)) === title, `${when}、メニューのいちばん上に「${title}」が出る`, 15_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（いまの字：${JSON.stringify(await menuWorkTitle(page))}）`);
  });
}

/** コマンドパレットの「作品選択」で作品を選び、メニューのいちばん上が替わるまで待つ（左の列を出しておく） */
export async function chooseWorkByCommand(page: Page, title: string): Promise<void> {
  await runCommand(page, CHOOSE_WORK_TITLE);
  await waitForQuickPick(page, CHOOSE_WORK_TITLE);
  await pickQuickPickRow(page, title);
  await waitMenuWork(page, title, `「作品選択」で「${title}」を選ぶと`);
}

/** メニューのいちばん上のボタンから、作品を選ぶ */
export async function chooseWorkFromMenu(page: Page, title: string): Promise<void> {
  await pickMenuWork(page, title);
  await waitMenuWork(page, title, `メニューのいちばん上で「${title}」を選ぶと`);
}

/** メニューの［作品を閉じる］を押し、選んでいない形になるまで待つ */
export async function closeWorkFromMenu(page: Page): Promise<void> {
  await closeMenuWork(page);
  await waitMenuWork(page, NO_WORK_CHOSEN, "［作品を閉じる］を押すと");
}
