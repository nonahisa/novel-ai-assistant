/**
 * 「選んだ作品」を画面から選び、画面から読む（設計書6.124.5）。
 *
 * いまの作品は拡張機能の1か所だけが持ち、簡単ステップメニューの最上段・詳細メニューの見出し・
 * 作品一覧・相談が同じものを読む。ここには、その選び方と読み方だけを置く。
 */
import type { Locator, Page } from "playwright-core";
import { runCommand } from "./quickInput";
import { treeRow } from "./sidebar";
import { waitUntil } from "./wait";
import { pickQuickPickRow, waitForQuickPick } from "./workbenchDom";

/** 作品を選ぶ窓（「作品選択」）の題 */
export const CHOOSE_WORK_TITLE = "作品選択";

/** 左の列の区画（見出しと中身） */
export function sidebarPane(page: Page, title: string): Locator {
  return page.locator(".pane", { has: page.locator(".pane-header", { hasText: title }) }).first();
}

/** 詳細メニューの見出しの字（名前と、右の「作品名　バージョン」）。見出しは畳んでも、木を送っても隠れない */
export async function detailHeaderText(page: Page): Promise<string> {
  const header = page.locator(".pane-header", { hasText: "詳細メニュー" }).first();
  return ((await header.textContent({ timeout: 5_000 }).catch(() => "")) ?? "").trim();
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

/**
 * 簡単ステップメニューの最上段（作品を選ぶ行。木の0番目）の名前。
 * 光らせると木が下へ送られ、最上段が描かれなくなる（木は見えている行しか描かない）ので、
 * 描かれていなければ区画の上でホイールを上へ回して戻す
 */
export async function stepTopLabel(page: Page): Promise<string> {
  const read = () =>
    page.evaluate(() => {
      const pane = Array.from(document.querySelectorAll(".pane")).find((node) =>
        (node.querySelector(".pane-header")?.textContent ?? "").includes("簡単ステップメニュー")
      );
      const top = Array.from(pane?.querySelectorAll(".monaco-list-row") ?? []).find((row) => (row as HTMLElement).dataset.index === "0");
      return top ? (top.querySelector(".label-name")?.textContent ?? top.getAttribute("aria-label") ?? "").trim() : undefined;
    });
  for (let attempt = 0; attempt < 10; attempt++) {
    const label = await read();
    if (label !== undefined) return label;
    const box = await sidebarPane(page, "簡単ステップメニュー").locator(".pane-body").first().boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -600);
    }
    await page.waitForTimeout(150);
  }
  return "（最上段が描かれていません）";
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
  await treeRow(page, top).click();
  await waitForQuickPick(page, CHOOSE_WORK_TITLE, 15_000);
  await pickQuickPickRow(page, title);
  await waitStepTop(page, title, `最上段で「${title}」を選ぶと`);
}
