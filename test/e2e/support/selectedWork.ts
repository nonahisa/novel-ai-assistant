/**
 * 「選んだ作品」を画面から選び、画面から読む（設計書6.124.5）。
 *
 * いまの作品は拡張機能の1か所だけが持ち、簡単ステップメニューの最上段・詳細メニューの見出し・
 * 作品一覧・相談が同じものを読む。ここには、その選び方と読み方だけを置く。
 */
import type { Page } from "playwright-core";
import { menuHeaderText, menuTopRowLabel, pressMenuRow } from "./menuRows";
import { runCommand } from "./quickInput";
import { waitUntil } from "./wait";
import { pickQuickPickRow, waitForQuickPick } from "./workbenchDom";

/** 作品を選ぶ窓（「作品選択」）の題 */
export const CHOOSE_WORK_TITLE = "作品選択";

/** 詳細メニューの見出しの字（名前と、右の「作品名　バージョン」） */
export async function detailHeaderText(page: Page): Promise<string> {
  return menuHeaderText(page, "detail");
}

/** 詳細メニューの見出しの右に `name`（作品名か「作品未選択」）が出るまで待つ */
export async function waitDetailHeader(page: Page, name: string, when: string): Promise<void> {
  await waitUntil(async () => (await detailHeaderText(page)).includes(`${name}　v`), `${when}、詳細メニューの見出しの右に「${name}」が出る`, 15_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（いまの見出し：${JSON.stringify(await detailHeaderText(page))}）`);
    }
  );
}

/** コマンドパレットの「作品選択」で作品を選び、詳細メニューの見出しが替わるまで待つ（左の列を出しておく） */
export async function chooseWorkByCommand(page: Page, title: string): Promise<void> {
  await runCommand(page, CHOOSE_WORK_TITLE);
  await waitForQuickPick(page, CHOOSE_WORK_TITLE);
  await pickQuickPickRow(page, title);
  await waitDetailHeader(page, title, `「作品選択」で「${title}」を選ぶと`);
}

/** 簡単ステップメニューの最上段（作品を選ぶ行）の名前 */
export async function stepTopLabel(page: Page): Promise<string> {
  return menuTopRowLabel(page, "steps");
}

/** 簡単ステップメニューの最上段が「選択作品：〜」になるまで待つ */
export async function waitStepTop(page: Page, title: string, when: string): Promise<void> {
  await waitUntil(async () => (await stepTopLabel(page)) === `選択作品：${title}`, `${when}、簡単ステップメニューの最上段が「選択作品：${title}」になる`, 15_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（いまの最上段：${JSON.stringify(await stepTopLabel(page))}）`);
    }
  );
}

/** 簡単ステップメニューの最上段を押して、作品を選ぶ */
export async function chooseWorkFromStepMenu(page: Page, title: string): Promise<void> {
  const top = await stepTopLabel(page);
  await pressMenuRow(page, "steps", top);
  await waitForQuickPick(page, CHOOSE_WORK_TITLE, 15_000);
  await pickQuickPickRow(page, title);
  await waitStepTop(page, title, `最上段で「${title}」を選ぶと`);
}
