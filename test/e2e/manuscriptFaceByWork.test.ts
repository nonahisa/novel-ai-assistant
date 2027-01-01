/**
 * 原稿を開く画面を、作品ごとに記録する（作者の声 2027-01-01「何回エディター直しても縦書きで出ます」、
 * 台帳 D0286・D0289〜D0292。設計書6.25.5）。
 *
 * - 「エディターを再度開く」で選ぶと、右下で知らせ、次の話も同じ画面で開く。［元に戻す］で前の画面へ戻る
 * - 並べて見ている片方だけを替えた・ウィンドウを読み込み直しただけでは、記録しない
 * - note の作品をふつうの原稿の画面で書くのはその場だけ。note をやめるのは「原稿（縦書）」などを選んだとき
 *
 * 見分けは VS Code がタブを閉じる・面をつなぐ順番に頼るので、本物で確かめる（単体は `reopenedFace.test.ts`）。
 * AI・GitHub は呼ばない。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, composeText, frameLayer, frontFrameShowing, manuscriptFrames, openEpisode, waitForManuscriptFrame } from "./support/manuscriptFrame";
import { isVerticalFace } from "./support/verticalFace";
import { E2E_WORK_TITLE, withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { collapseSidebarPane, expandTreeRow, showSidebar, SIDEBAR_LAUNCH, treeRow, waitTreeSettled } from "./support/sidebar";
import { notificationTexts, pickQuickPickRow, pressNoticeButton, pressWorkbenchKey, quickPickRows } from "./support/workbenchDom";

const REOPEN_PRESS = "Control+Alt+Shift+F6";
const RELOAD_PRESS = "Control+Alt+Shift+F7";
const SPLIT_PRESS = "Control+Alt+Shift+KeyO";
const LAUNCH = {
  settings: SIDEBAR_LAUNCH.settings,
  keybindings: [
    ...SIDEBAR_LAUNCH.keybindings,
    { key: "ctrl+alt+shift+f6", command: "workbench.action.reopenWithEditor" },
    { key: "ctrl+alt+shift+f7", command: "workbench.action.reloadWindow" },
    { key: "ctrl+alt+shift+o", command: "workbench.action.splitEditorRight" },
  ],
};
const EPISODES = [1, 2, 3].map((number) => ({ name: `第${number}話_題.md`, text: `${number}話目の本文。\n` }));
const FIRST = "1話目の本文";

interface FaceConfig {
  noteArticles?: boolean;
  manuscriptFace?: { face: string; chosenAt: string };
}

const config = async (session: E2ESession): Promise<FaceConfig> =>
  JSON.parse(await readFile(path.join(session.workFolder, ".aiwriter", "config.json"), "utf8")) as FaceConfig;

const faceRecorded = async (session: E2ESession): Promise<string | undefined> => (await config(session)).manuscriptFace?.face;

/** 「エディターを再度開く」で `label` を選ぶ */
async function reopenAs(session: E2ESession, label: string): Promise<void> {
  const { page } = session;
  await pressWorkbenchKey(page, REOPEN_PRESS);
  await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label.includes(label)), `「${label}」が並ぶ`);
  await pickQuickPickRow(page, label);
}

/** 作品一覧の話の行を押して開く（製品の道。クイックオープンは VS Code の割り当てで開くので、入口の決め方を通らない） */
async function pressRow(session: E2ESession, head: string): Promise<void> {
  const { page } = session;
  await showSidebar(page, E2E_WORK_TITLE);
  await collapseSidebarPane(page, "AIに相談");
  await expandTreeRow(page, E2E_WORK_TITLE);
  await waitTreeSettled(page);
  await treeRow(page, head).click();
}

/** 前に出ている `marker` の面が、`check` の形になるまで待つ */
async function waitFace(
  session: E2ESession,
  marker: string,
  check: (frame: Frame) => Promise<boolean>,
  label: string
): Promise<void> {
  await waitUntil(
    async () => {
      const frame = await frontFrameShowing(session.page, marker, label, 3_000).catch(() => undefined);
      return frame !== undefined && (await check(frame).catch(() => false));
    },
    label,
    30_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（記録：${JSON.stringify(await config(session))}、知らせ：${JSON.stringify(await notificationTexts(session.page))}）`);
  });
}

const upright = isVerticalFace;
/** 横書きで本文が出ている（組み上がる前の面を、横書きと読まない） */
const sideways = async (frame: Frame): Promise<boolean> => (await composeText(frame)).includes("本文") && !(await isVerticalFace(frame));
const isNote = async (frame: Frame): Promise<boolean> => (await frame.locator("#noteBar").count()) === 1;

/** 前に出ている `marker` の面の向きを、左から（縦書きなら true）。同じ話を2枚並べると、1枚だけを探す道では列を選べない */
async function directionsFromLeft(page: Page, marker: string): Promise<boolean[]> {
  const found: Array<{ vertical: boolean; x: number }> = [];
  for (const frame of await manuscriptFrames(page)) {
    if (!(await composeText(frame).catch(() => "")).includes(marker)) continue;
    const layer = await frameLayer(page, frame).catch(() => undefined);
    const box = layer?.inFront ? await (await frame.frameElement()).boundingBox() : null;
    if (box) found.push({ vertical: await isVerticalFace(frame), x: box.x });
  }
  return found.sort((a, b) => a.x - b.x).map((face) => face.vertical);
}

const waitDirections = (page: Page, wanted: boolean[], label: string): Promise<void> =>
  waitUntil(async () => JSON.stringify(await directionsFromLeft(page, FIRST).catch(() => [])) === JSON.stringify(wanted), label, 30_000);

const waitNotice = (session: E2ESession, text: string): Promise<void> =>
  waitUntil(async () => (await notificationTexts(session.page)).some((one) => one.includes(text)), `「${text}」と知らせる`, 15_000);

test("縦書きで開いた話を「原稿（横書）」で開き直すと、知らせて、次の話もその画面で開く。［元に戻す］で縦書きへ戻る", async () => {
  await withVsCode(
    "開く画面を作品ごとに記録する",
    EPISODES,
    async (session) => {
      const { page } = session;
      const first = await openEpisode(page, EPISODES[0].name, FIRST);
      await clickToolButton(first, "dir");
      await waitUntil(() => isVerticalFace(first), "縦書きになる");
      await waitUntil(async () => (await faceRecorded(session)) === "vertical", "［縦書きにする］で、作品に縦書を記録する");
      expect((await notificationTexts(page)).join()).not.toContain("これから");

      // 一覧から開く話は、縦書きの入口で開く
      await pressRow(session, "第2話");
      await waitFace(session, "2話目の本文", upright, "次の話は縦書きで開く");

      await reopenAs(session, "原稿（横書）");
      await waitFace(session, "2話目の本文", sideways, "選んだ横書きで出る");
      await waitNotice(session, "これから横書で開きます");
      expect(await faceRecorded(session)).toBe("horizontal");
      await pressRow(session, "第3話");
      await waitFace(session, "3話目の本文", sideways, "別の話も横書きで開く");

      await pressNoticeButton(page, "元に戻す");
      await waitUntil(async () => (await faceRecorded(session)) === "vertical", "前の画面の記録へ戻る");
    },
    LAUNCH
  );
}, 240_000);

test("並べた片方だけを替えても、ウィンドウを読み込み直しても、作品の記録は替わらない", async () => {
  await withVsCode(
    "その面だけの選択は記録しない",
    EPISODES,
    async (session) => {
      const { page } = session;
      await openEpisode(page, EPISODES[0].name, FIRST);
      await pressWorkbenchKey(page, SPLIT_PRESS);
      await waitDirections(page, [false, false], "右にも横書きで並ぶ");
      await reopenAs(session, "原稿（縦書）");
      await waitDirections(page, [false, true], "右だけ縦書きになる");
      await holdsFor(async () => (await faceRecorded(session)) === undefined, "並べた片方の選択が、作品に記録された", 4_000);

      const old = await frontFrameShowing(page, FIRST, "読み込み直す前の面");
      await pressWorkbenchKey(page, RELOAD_PRESS);
      await waitUntil(() => old.isDetached(), "再読み込みで古い面が外れる", 30_000);
      await waitForManuscriptFrame(page, FIRST, "再読み込みのあと、面が本文を描く");
      await holdsFor(async () => (await faceRecorded(session)) === undefined, "復元しただけで、作品に記録された", 6_000);
      expect((await notificationTexts(page)).join()).not.toContain("これから");
    },
    LAUNCH
  );
}, 240_000);

test("note を選ぶと次の記事も note で開く。「ふつうの原稿の画面で書く」はその場だけで、やめるのは「原稿（縦書）」", async () => {
  await withVsCode(
    "note を選ぶ・やめる",
    EPISODES,
    async (session) => {
      const { page } = session;
      await openEpisode(page, EPISODES[0].name, FIRST);
      await reopenAs(session, "原稿（note）");
      await waitFace(session, FIRST, isNote, "note の画面で開く");
      await waitNotice(session, "これから note で開きます");
      expect(await config(session)).toMatchObject({ noteArticles: true, manuscriptFace: { face: "note" } });
      await pressRow(session, "第2話");
      await waitFace(session, "2話目の本文", isNote, "次の記事も note の画面で開く");

      await clickToolButton(await frontFrameShowing(page, "2話目の本文", "note の面"), "noteFace");
      await waitFace(session, "2話目の本文", async (frame) => !(await isNote(frame)) && sideways(frame), "ふつうの原稿の画面へ替わる");
      await holdsFor(async () => (await faceRecorded(session)) === "note", "その場だけの切り替えで、記録が替わった", 4_000);
      await pressRow(session, "第3話");
      await waitFace(session, "3話目の本文", isNote, "ほかの記事は note のまま");

      await reopenAs(session, "原稿（縦書）");
      await waitFace(session, "3話目の本文", async (frame) => !(await isNote(frame)) && upright(frame), "縦書きの画面へ替わる");
      await waitNotice(session, "これから縦書で開きます");
      expect(await config(session)).toMatchObject({ noteArticles: false, manuscriptFace: { face: "vertical" } });
    },
    LAUNCH
  );
}, 240_000);
