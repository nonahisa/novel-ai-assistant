/**
 * 「入口」の画面ショットを撮る（Discord の使い方の答えに添える。製品：Discord からの頼み 2026-11-05）。
 *
 * 左の端の「統合小説執筆環境」のアイコンと、メニューの見出しを赤い楕円で囲む。作者モード
 * （自分の作品を書く人の画面）で撮る。囲みは1枚に2つまで（`redRing.ts` の作者の決まり）。
 *
 * 見本の作品は手順書の撮影と同じ作り話（「春を待つ灯（見本）」）。作者の原稿・確認用コピーは使わない。
 * **AI・GitHub は呼ばない。** 製品のコードは変えない。
 *
 * 撮る枚数・出力の場所・囲みの説明は `src/core/entranceShots.ts` の一覧から取る（1280×720）。
 * 走らせ方：`npm run build` のあと
 * `npx vitest run --config vitest.manual.config.mts test/e2e/manual/menuEntrance.shots.ts`
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { ENTRANCE_SHOTS } from "../../../src/core/entranceShots";
import { menuHeaderTitle, unfoldMenu } from "../support/menuRows";
import { setSidebarPane, SIDEBAR_LAUNCH } from "../support/sidebar";
import { withVsCode, type FixtureEpisode } from "../support/vscodeApp";
import { clearNotifications, dismissWorkbenchHover, pressWorkbenchKey } from "../support/workbenchDom";
import { clearRings, drawRings } from "./support/redRing";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
// 撮るものは、ボットへ渡す一覧（`ENTRANCE_SHOTS`）から作る。ここで別に書くと、撮り直して
// 囲みを変えた日にボットの説明だけが古いまま残る
const SHOTS = ENTRANCE_SHOTS.map((shot) => {
  const [iconLabel, headerLabel] = shot.rings;
  if (shot.rings.length !== 2 || iconLabel === undefined || headerLabel === undefined) {
    throw new Error(`入口の画面ショット ${shot.file} の囲みは、アイコンと見出しの2つの前提で撮る`);
  }
  // 一覧の説明が前のメニューの名前のままなら、撮らない（絵と説明が食い違ったままボットへ渡るため）
  if (shot.menu !== "メニュー") throw new Error(`入口の画面ショット ${shot.file} のメニュー「${shot.menu}」は、いまの画面にありません（entranceShots.ts を直してから撮ります）`);
  return { out: path.join(repositoryRoot, ...shot.file.split("/")), iconLabel, headerLabel };
});

const SIZE = { width: 1280, height: 720 };
const WORK_TITLE = "春を待つ灯（見本）";
/** 区画を畳む・開くたびに、並びが落ち着くまで置く間（写真のため） */
const SETTLE = { settleMs: 300 };

const EPISODES: FixtureEpisode[] = [
  { name: "001_灯をともす.txt", text: ["　春を待つ町に、小さな灯がともった。", "　「足もとに気をつけてください」と、娘は言った。", ""].join("\n") },
  { name: "002_雪どけ.txt", text: ["　雪どけの道を、二人は並んで歩いた。", ""].join("\n") },
];

const SETTINGS: Record<string, unknown> = {
  ...SIDEBAR_LAUNCH.settings,
  "novelai.mode": "author",
  "workbench.colorTheme": "Default Light Modern",
  "workbench.tree.enableStickyScroll": false,
  "editor.minimap.enabled": false,
  "breadcrumbs.enabled": false,
  "window.commandCenter": false,
  "window.zoomLevel": 0,
};

test("入口の画面ショット（左端のアイコンと、メニューの見出し）を撮る", async () => {
  for (const shot of SHOTS) await mkdir(path.dirname(shot.out), { recursive: true });
  await withVsCode(
    "入口の画面ショット",
    EPISODES,
    async (session) => {
      const { page } = session;
      await clearNotifications(page);
      await pressWorkbenchKey(page, "Control+Alt+Shift+KeyJ");
      for (const title of ["AIに相談", "作品一覧"]) await setSidebarPane(page, title, false, SETTLE).catch(() => undefined);
      await unfoldMenu(page, SETTLE);
      await clearNotifications(page);
      await dismissWorkbenchHover(page).catch(() => undefined);
      await page.mouse.move(SIZE.width - 10, SIZE.height - 40);
      await page.waitForTimeout(600);
      const iconLocator = page.locator('.part.activitybar .action-item .action-label[aria-label*="統合小説執筆環境"]').first();
      for (const shot of SHOTS) {
        await dismissWorkbenchHover(page).catch(() => undefined);
        await page.mouse.move(SIZE.width - 10, SIZE.height - 40);
        await page.waitForTimeout(400);
        await drawRings(page, [
          { locator: iconLocator, label: shot.iconLabel },
          { locator: menuHeaderTitle(page), label: shot.headerLabel },
        ]);
        await page.waitForTimeout(150);
        await page.screenshot({ path: shot.out });
        await clearRings(page);
        process.stdout.write(`[入口] 撮った：${shot.out}\n`);
      }
    },
    { settings: SETTINGS, keybindings: SIDEBAR_LAUNCH.keybindings, windowSize: SIZE, workTitle: WORK_TITLE }
  );
}, 300_000);
