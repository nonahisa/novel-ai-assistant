/**
 * 選んだ作品の種類では使わない操作が、メニューに灰色で並び、押すとわけが出る
 * （画面の自動テスト、設計書6.124.5。作者の決定 2026-12-26、台帳 D0084「並べてグレーアウト。クリックで理由が出る」）。
 *
 * 1. 種類が決まっていない作品では、「伏線一覧」（AI を使わない操作）はふつうに押せる形で並ぶ
 * 2. 「歌詞・詩」に替えると、同じ所に灰色で残る。わけは名前の横には出ない
 * 3. 押すと、わけと戻し方がメニューの中に出る。確認の窓も知らせも出ない（操作は始まらない）
 *
 * 並びと灰色の決め方の全部は単体（mainMenuModel・mainMenuHtml）で見る。**AI は呼ばない。**
 */
import { expect, test } from "vitest";
import { menuRowText, openMenuGroup, pressMenuRow, revealMenuRow } from "./support/menuRows";
import { runCommand, waitForQuickInput } from "./support/quickInput";
import { SIDEBAR_LAUNCH, collapseSidebarPane, showSidebar } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { dialogText, pickQuickPickRow, quickPickTitle } from "./support/workbenchDom";

const ITEM = "伏線一覧";
const REASON = "この作品では使いません";

test("作品の種類を歌詞にすると、伏線一覧が灰色で残り、押すとわけと戻し方が出る", async () => {
  await withVsCode(
    "種類に合わない操作の灰色",
    [{ name: "001_歌.txt", text: "　一行目の歌詞。\n" }],
    async ({ page }) => {
      await showSidebar(page, E2E_WORK_TITLE);
      await collapseSidebarPane(page, "AIに相談");
      await openMenuGroup(page, "detail", "自己校正");
      await openMenuGroup(page, "detail", "校正・校閲");
      const disabled = async (): Promise<string | null> =>
        (await revealMenuRow(page, "detail", ITEM)).getAttribute("aria-disabled");
      expect(await disabled(), "種類を決める前から灰色です").toBeNull();

      await runCommand(page, "作品の種類（小説・台本など）");
      await waitForQuickInput(page, "の種類");
      await pickQuickPickRow(page, "歌詞・詩");
      await waitUntil(async () => (await disabled()) === "true", "「伏線一覧」が灰色になって残る", 30_000);
      expect(await menuRowText(page, "detail", ITEM), "わけが名前の横に出ています").not.toContain(REASON);

      await pressMenuRow(page, "detail", ITEM);
      const frame = (await (await revealMenuRow(page, "detail", ITEM)).elementHandle())?.ownerFrame();
      const menu = await frame;
      const text = async (): Promise<string> => (await menu?.evaluate(() => document.body.innerText)) ?? "";
      await waitUntil(async () => (await text()).includes(REASON), "押すと、わけがメニューの中に出る", 10_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（メニューの字：${JSON.stringify((await text()).slice(0, 600))}）`);
      });
      expect(await text(), "戻し方がありません").toContain("「作品の種類」で変えられます");
      expect(await quickPickTitle(page), "選ぶ画面が出ました（操作が始まっています）").toBeUndefined();
      expect(await dialogText(page), "確認の窓が出ました（操作が始まっています）").toBeUndefined();
    },
    SIDEBAR_LAUNCH
  );
}, 180_000);
