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
import { expect, test } from "vitest";
import { foldMenu, menuRowText, openMenuGroup, pressMenuRow } from "./support/menuRows";
import { SIDEBAR_LAUNCH, collapseSidebarPane, showSidebar } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { clearNotifications, dialogText, notificationTexts, quickPickTitle } from "./support/workbenchDom";

const AI_UNSET = "AI未設定";
const NOTICE = "誤字脱字検知に使う AI がありません。";
const SETTINGS_BUTTON = "AIの設定";

test("AI を選んでいないと、詳細メニューの AI の項目に「AI未設定」が出て、押すと理由の知らせと［AIの設定］が出る", async () => {
  await withVsCode(
    "AI が無いときの灰色",
    [{ name: "001_駅.txt", text: "　朝の駅は静かだった。\n" }],
    async (session) => {
      const { page } = session;
      await showSidebar(page, E2E_WORK_TITLE);
      // 木の区画を高くする（横の相談と簡単ステップメニューを畳む）
      await collapseSidebarPane(page, "AIに相談");
      await foldMenu(page, "steps", "menu");

      /* ── 灰色の印：AI の項目には理由、AI を使わない項目には出ない ── */
      await openMenuGroup(page, "detail", "自己校正");
      await openMenuGroup(page, "detail", "校正・校閲");
      let typoText = "";
      await waitUntil(
        async () => (typoText = await menuRowText(page, "detail", "誤字脱字検知")).includes(AI_UNSET),
        "「誤字脱字検知」の名前の右に「AI未設定」が出る",
        20_000
      ).catch((error: unknown) => {
        throw new Error(`${String(error)}（行の字：${JSON.stringify(typoText)}）`);
      });

      // 対照は同じ「校正・校閲」の中の AI を使わない項目（執筆データの大分類は詳細メニューに出ないため）
      const statsText = await menuRowText(page, "detail", "表記ゆれ検知");
      expect(statsText, "AI を使わない項目に AI の理由が出た").not.toContain(AI_UNSET);

      /* ── 押せる：押すと理由の知らせと［AIの設定］。先へは進まない ── */
      await clearNotifications(page);
      await pressMenuRow(page, "detail", "誤字脱字検知");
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
