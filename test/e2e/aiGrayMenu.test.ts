/**
 * AI が無いときの AI の項目の灰色（画面の自動テスト、設計書6.120・6.113。作者の決め 2026-11-30
 * 「灰色で残し、押すと理由と次の操作」）。
 *
 * 何を見張るか：
 * - AI を何も選んでいない状態で起こすと、詳細メニュー「自己校正」→「校正・校閲」の「誤字脱字検知」の
 *   名前の右に「AI未設定」が出る（灰色の印）。AI を使わない「表記ゆれ検知」には出ない（対照）
 * - 灰色でも押せて、押すと「誤字脱字検知に使う AI がありません。」の知らせに［AIの設定］が付いて出る。
 *   作品を選ぶ画面・確認の窓へは進まない
 *
 * **本物の AI は呼ばない。** AI を選ばないので、確かめに行く先も無い。［AIの設定］は押さない
 * （押すと AI の選び方の窓が出て、モデル一覧を引く通信を伴う）。
 */
import type { Locator, Page } from "playwright-core";
import { expect, test } from "vitest";
import { SIDEBAR_LAUNCH, collapseSidebarPane, showSidebar } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { clearNotifications, dialogText, notificationTexts, quickPickTitle } from "./support/workbenchDom";

const AI_UNSET = "AI未設定";
const NOTICE = "誤字脱字検知に使う AI がありません。";
const SETTINGS_BUTTON = "AIの設定";

/** 詳細メニューの区画（簡単ステップメニューにも同じ名前の行があるので、区画の中だけで探す） */
function detailPane(page: Page): Locator {
  return page.locator(".pane", { has: page.locator(".pane-header", { hasText: "詳細メニュー" }) }).first();
}

/** 詳細メニューの中で、名前（aria-label）が `head` で始まる行を、描かれるまで区画を下へ送って探す */
async function detailRow(page: Page, head: string): Promise<Locator> {
  const pane = detailPane(page);
  const row = pane.locator(`.monaco-list-row[aria-label^="${head}"]`).first();
  for (let attempt = 0; attempt < 30 && (await row.count()) === 0; attempt++) {
    const box = await pane.locator(".pane-body").first().boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.75);
      await page.mouse.wheel(0, 120);
    }
    await page.waitForTimeout(150);
  }
  if ((await row.count()) === 0) {
    const labels = await pane.locator(".monaco-list-row").evaluateAll((rows) => rows.map((node) => node.getAttribute("aria-label") ?? ""));
    throw new Error(`詳細メニューに「${head}」の行が見つかりません（いまの行：${labels.join(" / ")}）`);
  }
  await row.scrollIntoViewIfNeeded();
  return row;
}

async function expandDetailGroup(page: Page, head: string): Promise<void> {
  const row = await detailRow(page, head);
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await waitUntil(async () => (await row.getAttribute("aria-expanded")) === "true", `詳細メニューの「${head}」が開く`, 10_000);
}

/** 行に出ている字（名前と、名前の右の薄字） */
async function rowText(row: Locator): Promise<string> {
  return (await row.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
}

test("AI を選んでいないと、詳細メニューの AI の項目に「AI未設定」が出て、押すと理由の知らせと［AIの設定］が出る", async () => {
  await withVsCode(
    "AI が無いときの灰色",
    [{ name: "001_駅.txt", text: "　朝の駅は静かだった。\n" }],
    async (session) => {
      const { page } = session;
      await showSidebar(page, E2E_WORK_TITLE);
      // 木の区画を高くする（横の相談と簡単ステップメニューを畳む）
      await collapseSidebarPane(page, "AIに相談");
      await collapseSidebarPane(page, "簡単ステップメニュー");

      /* ── 灰色の印：AI の項目には理由、AI を使わない項目には出ない ── */
      await expandDetailGroup(page, "自己校正");
      await expandDetailGroup(page, "校正・校閲");
      let typoText = "";
      await waitUntil(
        async () => (typoText = await rowText(await detailRow(page, "誤字脱字検知"))).includes(AI_UNSET),
        "「誤字脱字検知」の名前の右に「AI未設定」が出る",
        20_000
      ).catch((error: unknown) => {
        throw new Error(`${String(error)}（行の字：${JSON.stringify(typoText)}）`);
      });

      // 対照は同じ「校正・校閲」の中の AI を使わない項目（執筆データの大分類は詳細メニューに出ないため）
      const statsText = await rowText(await detailRow(page, "表記ゆれ検知"));
      expect(statsText, "AI を使わない項目に AI の理由が出た").not.toContain(AI_UNSET);

      /* ── 押せる：押すと理由の知らせと［AIの設定］。先へは進まない ── */
      await clearNotifications(page);
      await (await detailRow(page, "誤字脱字検知")).click();
      let toasts: string[] = [];
      await waitUntil(
        async () => (toasts = await notificationTexts(page)).some((text) => text.includes(NOTICE)),
        "押すと「誤字脱字検知に使う AI がありません。」の知らせが出る",
        20_000
      ).catch((error: unknown) => {
        throw new Error(`${String(error)}（出ている知らせ：${JSON.stringify(toasts)}）`);
      });
      const notice = toasts.find((text) => text.includes(NOTICE)) ?? "";
      expect(notice, "知らせに［AIの設定］が無い").toContain(SETTINGS_BUTTON);
      // AI が無いときは再試行しても変わらないので［再試行］は出さない
      expect(notice, "AI が無いのに［再試行］が出た").not.toContain("再試行");

      await holdsFor(
        async () => (await quickPickTitle(page)) === undefined && (await dialogText(page)) === undefined,
        "知らせのあと、作品を選ぶ画面も確認の窓も出ないこと",
        2_000
      );
    },
    SIDEBAR_LAUNCH
  );
}, 180_000);
