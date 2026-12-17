/**
 * 作品一覧の書庫の行を右クリック →［新規作品］で、名前と種類を1つの窓で訊いて、その書庫に作る
 * （画面の自動テスト、設計書6.97.9。作者の頼み「作品の追加をもっと簡単に」と答え「案3」2026-12-13）。
 *
 * 何を見張るか：
 * - 書庫（1つ上に `.git` がある置き場に作品が2つ）の行の右クリックに［新規作品］が出て、押すと
 *   「「書庫」に作ります」の窓が出る（置き場は訊かない）。名前を打って種類を選び Enter で、
 *   **その書庫の下に**作品フォルダーができ（設定ファイルに種類）、作品一覧に行が出て、第1話が
 *   原稿エディターで開く。形式・始め方は訊かない（窓は1枚だけ）
 * - 矢印で種類を選んでから名前を打ち足しても、選んだ種類のまま作られる（VS Code は字が変わるたびに
 *   選び位置を先頭へ戻す。製品が選んだ種類へ戻す）。名前が種類の名前に当たっても、
 *   選んだ種類（小説）で作られる（作品名「シナリオ」は「台本（脚本・シナリオ）」の行に当たり、その行が上へ並び替わる）
 * - 書庫にもうある名前を打つと、窓の題に断りが出て、Enter を押しても決まらない（数秒見続けて、
 *   窓が開いたまま・フォルダーが増えない）。Esc で閉じれば何もできない
 *
 * 見張れないもの：日本語入力の本物の変換（確定の Enter で窓が決まらないか）は作者の目で確かめる。
 * **AI・GitHub は呼ばない**（置き場は手元の git だけ。送り先も無い）。
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { describeNotices } from "./support/noticeRecord";
import { initRepoWithFirstCommit } from "./support/gitFixture";
import { fillInput, waitForQuickInput, waitQuickInputClosed } from "./support/quickInput";
import { SIDEBAR_LAUNCH, treeContextMenu, treeRow, treeRowLabels } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  clearNotifications,
  editorGroupTabs,
  pressWorkbenchKey,
  quickInputWaitContext,
  quickPickRows,
  quickPickTitle,
  tabNamesInclude,
} from "./support/workbenchDom";

const EPISODE = "001_はじまり.txt";
/** 見本の書庫の名前（`support/vscodeApp.ts` が作品を「書庫」の中に作る） */
const LIBRARY_NAME = "書庫";
/** 窓の題（`features/newWorkHome.ts` の `libraryHomeFromNode`） */
const DIALOG_TITLE = `「${LIBRARY_NAME}」に作ります`;
/** 書庫のもう1つの作品 */
const OTHER_TITLE = "B 隣の作品";

const REGISTER_OTHER_KEY = "ctrl+alt+shift+b";
const REGISTER_OTHER_PRESS = "Control+Alt+Shift+KeyB";
const SHOW_SIDEBAR_PRESS = "Control+Alt+Shift+KeyJ";

/** 起こし方：左の列を出すキーと、もう1つの作品を登録するキー。書庫を git の置き場にする */
function launch(): LaunchOptions {
  const registerOther: Record<string, unknown> = {
    key: REGISTER_OTHER_KEY,
    command: "novelai.addWork",
    args: { folderPath: "", title: OTHER_TITLE },
  };
  return {
    settings: { ...SIDEBAR_LAUNCH.settings },
    keybindings: [...SIDEBAR_LAUNCH.keybindings, registerOther],
    prepareWork: async ({ workFolder }) => {
      const library = path.dirname(workFolder);
      const otherFolder = path.join(library, OTHER_TITLE);
      await mkdir(path.join(otherFolder, "本文"), { recursive: true });
      await writeFile(path.join(otherFolder, "本文", "001_となり.txt"), "　隣の作品の本文。\n", "utf8");
      // keybindings.json はこの準備のあとに書かれるので、置き場の道はここで args へ入れる
      registerOther.args = { folderPath: otherFolder, title: OTHER_TITLE };
      // 1つ上に .git がある＝書庫（設計書6.97.7）
      await initRepoWithFirstCommit(library);
    },
  };
}

function libraryOf(session: E2ESession): string {
  return path.dirname(session.workFolder);
}

/** もう1つの作品を登録する（作品の印ができるまで押し直す。同じ場所の二重の登録は製品が断る） */
async function registerOther(session: E2ESession): Promise<void> {
  const { page } = session;
  const config = path.join(libraryOf(session), OTHER_TITLE, ".aiwriter", "config.json");
  const until = Date.now() + 60_000;
  for (;;) {
    await pressWorkbenchKey(page, REGISTER_OTHER_PRESS);
    const done = await waitUntil(() => existsSync(config), `${config} ができる`, 5_000)
      .then(() => true)
      .catch(() => false);
    if (done) break;
    if (Date.now() > until) throw new Error(`「${OTHER_TITLE}」を登録できません（${await describeNotices(session)}）`);
  }
  await page.waitForTimeout(2_500);
  await clearNotifications(page);
}

/** 左の列を出し、書庫の見出しと2つの作品の行が並ぶまで待つ（印が付くと行の名前の頭が変わるので含むで探す） */
async function showLibrary(session: E2ESession): Promise<void> {
  const { page } = session;
  await pressWorkbenchKey(page, SHOW_SIDEBAR_PRESS);
  await waitUntil(async () => (await treeRow(page, LIBRARY_NAME).count()) > 0, `作品一覧に書庫「${LIBRARY_NAME}」の見出しが出る`, 30_000);
  for (const title of [E2E_WORK_TITLE, OTHER_TITLE]) {
    await waitUntil(
      async () => (await treeRowLabels(page)).some((label) => label.includes(title)),
      `作品一覧に「${title}」の行が出る`,
      30_000
    );
  }
}

/** 書庫の行を右クリック →［新規作品］で、名前と種類の窓を出す */
async function openNewWorkDialog(session: E2ESession): Promise<void> {
  const { page } = session;
  await treeContextMenu(page, LIBRARY_NAME, "新規作品");
  await waitForQuickInput(page, DIALOG_TITLE, 20_000);
  // 種類の行（WORK_KINDS の順）と「取りやめる」が並ぶまで待つ
  await waitUntil(
    async () => {
      const labels = (await quickPickRows(page)).map((row) => row.label);
      return labels.includes("小説") && labels.includes("台本（脚本・シナリオ）") && labels.some((label) => label.includes("取りやめる"));
    },
    "名前と種類の窓に、種類の行と「取りやめる」が並ぶ",
    10_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（行：${JSON.stringify(await quickPickRows(page))}${await quickInputWaitContext(page)}）`);
  });
}

/**
 * 書庫の中のフォルダーの名前（`.git` を除く）。**フォルダーだけを数える**——作品を作る話の外で
 * 製品や git が書庫の直下にファイルを置いても、見たいこと（作品フォルダーが増えたか）を取り違えない
 */
async function libraryEntries(session: E2ESession): Promise<string[]> {
  return (await readdir(libraryOf(session), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name !== ".git")
    .map((entry) => entry.name)
    .sort();
}

/** 作品の設定ファイル（`.aiwriter/config.json`）ができるまで待って読む */
async function readCreatedConfig(session: E2ESession, title: string): Promise<{ kind?: string; workTitle?: string }> {
  const config = path.join(libraryOf(session), title, ".aiwriter", "config.json");
  await waitUntil(() => existsSync(config), `書庫の下に「${title}」の作品フォルダーができる`, 30_000).catch(async (error: unknown) => {
    throw new Error(
      `${String(error)}（書庫の中：${JSON.stringify(await libraryEntries(session))}／${await describeNotices(session)}${await quickInputWaitContext(session.page)}）`
    );
  });
  // 書き込みの途中（一時ファイルから置き換える一瞬）を読まないよう、読めるまで待つ
  let parsed: { kind?: string; workTitle?: string } | undefined;
  await waitUntil(
    async () => {
      parsed = await readFile(config, "utf8")
        .then((text) => JSON.parse(text) as { kind?: string; workTitle?: string })
        .catch(() => undefined);
      return parsed !== undefined;
    },
    `「${title}」の設定ファイルが読める`,
    10_000
  );
  return parsed ?? {};
}

/** 本文フォルダーに第1話ができるまで待ち、その名前を返す（書き込み途中の一時ファイルは拾わない） */
async function firstEpisodeOf(session: E2ESession, title: string): Promise<string> {
  const manuscript = path.join(libraryOf(session), title, "本文");
  let names: string[] = [];
  await waitUntil(
    async () => {
      names = (await readdir(manuscript).catch(() => [] as string[])).filter((name) => !name.includes(".novelai-") && !name.endsWith(".tmp"));
      return names.length === 1;
    },
    `「${title}」の本文フォルダーに第1話が1つできる`,
    30_000
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}（本文フォルダーの中：${JSON.stringify(names)}）`);
  });
  return names[0];
}

test("書庫の行を右クリック →［新規作品］で、名前と種類を1つの窓で訊き、その書庫に作って一覧に出し、第1話を原稿エディターで開く", async () => {
  await withVsCode(
    "書庫の右クリックから新規作品",
    [{ name: EPISODE, text: "　一話の本文。\n" }],
    async (session) => {
      const { page } = session;
      await registerOther(session);
      await showLibrary(session);
      const before = await libraryEntries(session);

      await openNewWorkDialog(session);
      const title = "新しい港町";
      await fillInput(page, title);
      // 種類は2つ目の「台本」へ（名前を打ち終えてから矢印で選ぶ）
      await page.waitForTimeout(500);
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(500);
      await page.keyboard.press("Enter");
      // 窓は1枚だけ。形式・始め方の窓は続かない
      await waitQuickInputClosed(page, "名前と種類の窓が閉じる");

      // ── ファイル：その書庫の下に作品フォルダーができ、種類が設定ファイルに入る ──
      const config = await readCreatedConfig(session, title);
      expect(config.kind, "選んだ種類（台本）が設定ファイルに無い").toBe("script");
      expect(config.workTitle).toBe(title);
      // 押した書庫の直下に1つ増える（ほかの作品のフォルダーは消えない）
      expect(await libraryEntries(session)).toEqual([...before, title].sort());
      // 形式は「いまは決めない」——プロット（設定/plot.md）は作らない
      expect(existsSync(path.join(libraryOf(session), title, "設定", "plot.md")), "訊いていない形式のプロットができた").toBe(false);
      const episode = await firstEpisodeOf(session, title);

      // ── 画面：作品一覧に行が出て、第1話が原稿エディターで開く ──
      await waitUntil(
        async () => (await treeRowLabels(page)).some((label) => label.includes(title)),
        `作品一覧に「${title}」の行が出る`,
        30_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（一覧：${JSON.stringify(await treeRowLabels(page))}）`);
      });
      await waitUntil(
        async () => (await editorGroupTabs(page)).some((tabs) => tabNamesInclude(tabs, episode)),
        `第1話「${episode}」のタブが開く`,
        30_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（タブ：${JSON.stringify(await editorGroupTabs(page))}／${await describeNotices(session)}）`);
      });
      // 窓はもう出ていない（続けて形式・始め方を訊かない）
      await holdsFor(async () => (await quickPickTitle(page)) === undefined, "作ったあと、次の問いの窓が出ない", 2_000);
    },
    launch()
  );
}, 300_000);

test("矢印で種類を選んでから名前を打ち足しても選んだ種類で作り、種類の名前を含む作品名でも選んだ種類のまま", async () => {
  await withVsCode(
    "新規作品の窓で選んだ種類を保つ",
    [{ name: EPISODE, text: "　一話の本文。\n" }],
    async (session) => {
      const { page } = session;
      await registerOther(session);
      await showLibrary(session);

      // ── 1件目：先に「台本」を選び、そのあと名前を打ち足す ──
      await openNewWorkDialog(session);
      await fillInput(page, "港町");
      await page.waitForTimeout(500);
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(800);
      await page.keyboard.insertText("の朝");
      await page.waitForTimeout(800);
      await page.keyboard.press("Enter");
      await waitQuickInputClosed(page, "名前と種類の窓が閉じる（1件目）");
      const first = await readCreatedConfig(session, "港町の朝");
      expect(first.kind, "名前を打ち足したら、選んだ「台本」から外れた").toBe("script");
      await firstEpisodeOf(session, "港町の朝");
      /*
        作った直後は作品一覧が丸ごと描き直される（並びが変わるため。設計書6.97.8）。その最中に
        書庫の行を右クリックすると、品書きが出ても押せずに消える（2026-12-18、単独で2回この形で落ちた）。
        新しい作品の行が一覧に出て、描き直しが落ち着いてから次の窓を開く
      */
      await waitUntil(
        async () => (await treeRowLabels(page)).some((label) => label.includes("港町の朝")),
        "作品一覧に「港町の朝」の行が出る",
        30_000
      );
      await page.waitForTimeout(3_000);
      await clearNotifications(page);
      await page.keyboard.press("Escape");
      await showLibrary(session);

      // ── 2件目：種類の名前を含む作品名。矢印は押さず、先頭の「小説」のまま ──
      await openNewWorkDialog(session);
      await fillInput(page, "シナリオ");
      await page.waitForTimeout(800);
      await page.keyboard.press("Enter");
      await waitQuickInputClosed(page, "名前と種類の窓が閉じる（2件目）");
      const second = await readCreatedConfig(session, "シナリオ");
      // 小説は設定ファイルに種類を書かない（これまでの作品と同じ形。設計書6.109.2）
      expect(second.kind, "作品名に当たった種類の行が選ばれた").toBeUndefined();
    },
    launch()
  );
}, 300_000);

test("書庫にもうある名前では Enter を押しても決まらず、窓の題に断りが出て、フォルダーも増えない", async () => {
  await withVsCode(
    "新規作品の窓で同じ名前を断る",
    [{ name: EPISODE, text: "　一話の本文。\n" }],
    async (session) => {
      const { page } = session;
      await registerOther(session);
      await showLibrary(session);
      const before = await libraryEntries(session);

      await openNewWorkDialog(session);
      await fillInput(page, OTHER_TITLE);
      const refusal = `「${LIBRARY_NAME}」に「${OTHER_TITLE}」がもうあります。別の名前にしてください`;
      await waitUntil(async () => (await quickPickTitle(page)) === refusal, "窓の題に同じ名前の断りが出る", 10_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（いまの題：${JSON.stringify(await quickPickTitle(page))}）`);
        }
      );
      await page.keyboard.press("Enter");
      let seen = "";
      await holdsFor(
        async () => {
          const titleNow = await quickPickTitle(page);
          const entries = await libraryEntries(session);
          seen = `題：${JSON.stringify(titleNow)}／書庫の中：${JSON.stringify(entries)}`;
          return titleNow === refusal && JSON.stringify(entries) === JSON.stringify(before);
        },
        "同じ名前で Enter を押したあと、窓が開いたままでフォルダーが増えない",
        3_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（${seen}／${await describeNotices(session)}）`);
      });

      // Esc で閉じれば何もできない
      await page.keyboard.press("Escape");
      await waitQuickInputClosed(page, "Esc で名前と種類の窓が閉じる");
      await holdsFor(
        async () => JSON.stringify(await libraryEntries(session)) === JSON.stringify(before),
        "取りやめたあと、書庫にフォルダーが増えない",
        2_000
      );
    },
    launch()
  );
}, 300_000);
