/**
 * 編集者モードのメニューの手順を上から順に押して、校閲を終えて返すまで進む（画面の自動テスト、設計書5.6.6・6.113。
 * 作者の指示 2026-11-05 夜「編集者用のメニューは専用のものを表示するようにして、上から順番に処理したら
 * 終わるようにしたほうがよさそうです」）。
 *
 * 見張ること：
 * 1. 編集者モードで起こすと、メニューの並びは 作品名・状態の行（校閲中の話・置いた提案・作者の採否・受け取り）・
 *    手順1〜7・ヘルプ・作者モードへ切替。作品の欄を開くと「校閲を終えた作品の登録解除」「招待から作品を追加」がある
 * 2. 受け取り待ちが無ければ「1」が済み、「2」が次はここ
 * 3. 「2. 校閲範囲の選択」を押して範囲を選ぶと、鍵の台帳が書かれ、「2」が済み・「3」が次はここ
 * 4. 「4」の「修正提案」で提案を置くと、「4」が済み・「5」が次はここ。状態の行に
 *    「この回 1件（まだ返していません）」
 * 5. 「6. 校閲終了・作者へ返却」を押して［返す］と、送り先（手元の裸の置き場）へ台帳が届き、
 *    「2」〜「6」が済み、「7」は作者の返事待ち
 * 6. 「7. 作者の採否」を押すと「まだ届いていません」と出る
 *
 * **GitHub は呼ばない。** 作品フォルダーを本物の git の置き場にし、送り先は同じ一時フォルダーの中の
 * 裸の置き場（`addLocalRemote`）。編集用の写しの印（`.aiwriter/editor-share-manifest.json`）を置いて、
 * 登録のときに `.gitignore` が書かれないようにする（写しの `.gitignore` は作者のもの。5.7.5.9）。
 * **AI は呼ばない。**
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { addLocalRemote, git, initRepoWithFirstCommit } from "./support/gitFixture";
import { hasMenuRow, menuRows, openMenuGroup, pressMenuRow } from "./support/menuRows";
import { answerInput, waitForQuickInput } from "./support/quickInput";
import { waitMenuWork } from "./support/selectedWork";
import { SIDEBAR_LAUNCH, setSidebarPane } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  clearNotifications,
  dialogText,
  focusTextEditor,
  notificationTexts,
  pressDialogButton,
  pickQuickPickRow,
  pressWorkbenchKey,
  quickInputWaitContext,
  quickOpen,
  quickPickTitle,
  textEditorVisibleText,
  waitForQuickPick,
} from "./support/workbenchDom";
import { EDITOR_TOP_PRESS } from "./support/keys";

const EPISODE = "001_駅.txt";
const TEXT = ["　終電を逃した駅のホームに、雨の音だけが残っていた。", ""].join("\n");

const STEPS = [
  "1. 最新原稿の受け取り",
  "2. 校閲範囲の選択",
  "3. 機械による検出",
  "4. 修正提案・メモ（意見）",
  "5. 置いた提案の見直し",
  "6. 校閲終了・作者へ返却",
  "7. 作者の採否",
];

/** 作者の環境で整えられた `.gitignore` の行（`src/core/workRegistry.ts` の `IGNORED_PATHS` の写し。見本なので写してよい） */
const AUTHOR_GITIGNORE = [
  ".aiwriter/cache/",
  ".aiwriter/logs/",
  ".aiwriter/exports/",
  ".aiwriter/generated/",
  ".aiwriter/reports/",
  ".aiwriter/external-access.json",
  ".aiwriter/history/spotlight.jsonl",
  ".aiwriter/ai-instruction-usage.json",
  ".novelai-recovery/",
  "exports/",
];

const LAUNCH: LaunchOptions = {
  settings: {
    ...SIDEBAR_LAUNCH.settings,
    "novelai.mode": "editor",
    "workbench.editorAssociations": { "*.txt": "default", "*.md": "default" },
  },
  keybindings: SIDEBAR_LAUNCH.keybindings,
  prepareWork: async ({ workFolder }) => {
    await mkdir(path.join(workFolder, ".aiwriter"), { recursive: true });
    await writeFile(path.join(workFolder, ".aiwriter", "editor-share-manifest.json"), "{}\n", "utf8");
    /*
      作者の作品から切り出した写しには、作者の環境で拡張機能が整えた `.gitignore` が入っている
      （ログ・キャッシュなどを記録しない。`workRegistry.ts` の `IGNORED_PATHS`）。写しの側では書かないので、
      ここで同じ形を置く。無いと、返したあとに書かれるログが「記録していない変更」に数えられる
    */
    await writeFile(path.join(workFolder, ".gitignore"), `${AUTHOR_GITIGNORE.join("\n")}\n`, "utf8");
    await initRepoWithFirstCommit(workFolder);
    await addLocalRemote(workFolder, path.join(path.dirname(path.dirname(workFolder)), "editing-remote.git"));
  },
};

async function descriptionOf(page: Page, label: string): Promise<string> {
  return (await menuRows(page, "editor")).find((row) => row.label === label)?.description ?? "";
}

/** 手順の行の説明に `word` が出るまで待つ（台帳を書いたあと、読み直して描き直すまでの間がある） */
async function waitMark(page: Page, label: string, word: string, timeoutMs = 20_000): Promise<void> {
  await waitUntil(async () => (await descriptionOf(page, label)).includes(word), `「${label}」が「${word}」になる`, timeoutMs).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（メニューの行：${JSON.stringify(await menuRows(page, "editor"))}）`);
    }
  );
}

/**
 * 名前がちょうど `label` の行を押す。**含むだけの行は押さない**：手順4の名前
 * 「4. 修正提案・メモ（意見）」が中の「修正提案」を含むので、含むだけで探すと
 * 手順4の行を押して段が畳まれ、入力欄が出なかった（2026-11-30、名詞化のあと）
 */
async function clickRow(page: Page, label: string): Promise<void> {
  await pressMenuRow(page, "editor", { exact: label });
}

test("編集者モードのメニューの手順を上から順に押すと、範囲を選び・提案を置き・作者へ返すまで進み、各手順の印が「済み」「次はここ」に替わる", async () => {
  await withVsCode(
    "編集者の手順を上から順に",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page, root, workFolder } = session;
      /*
        左の列を出す（`SIDEBAR_LAUNCH` のキー）。作品一覧の行は「［記録待ち1］…」と頭に印が付く
        （登録で書かれる設定が記録待ちになる）ので、`showSidebar` の「行が作品名で始まる」では待たず、
        メニューのいちばん上の作品名で待つ
      */
      await pressWorkbenchKey(page, "Control+Alt+Shift+KeyJ");
      await waitMenuWork(page, E2E_WORK_TITLE, "編集者モードで起こすと");
      // ほかの区画を畳んでメニューの背を高くする
      await setSidebarPane(page, "AIに相談", false);
      await setSidebarPane(page, "作品一覧", false);
      // 同期の見張りが最初に状態を読むまで（起動の混み具合で数十秒かかる）、受け取りの印は「まだ」
      await waitMark(page, STEPS[0], "済み", 90_000);

      /* ── 1. 並び ── */
      await waitUntil(() => hasMenuRow(page, "editor", { exact: STEPS[6] }), "メニューに手順が並ぶ", 20_000);
      const labels = (await menuRows(page, "editor")).map((row) => row.label);
      expect(labels.slice(0, 2)).toEqual([E2E_WORK_TITLE, "作品を閉じる"]);
      expect(labels.slice(2, 6).map((label) => label.split("：")[0])).toEqual(["校閲中の話", "置いた提案", "作者の採否", "受け取り"]);
      expect(labels.slice(6, 13)).toEqual(STEPS);
      expect(labels.slice(13)).toEqual(["ヘルプ", "作者モードへ切替"]);
      // 作品を増やす・減らす操作は、作品の欄を開いた中にある
      await pressMenuRow(page, "editor", { exact: E2E_WORK_TITLE });
      for (const label of ["校閲を終えた作品の登録解除", "招待から作品を追加"]) {
        await waitUntil(() => hasMenuRow(page, "editor", { exact: label }), `作品の欄に「${label}」が出る`, 5_000);
      }
      await page.keyboard.press("Escape");
      await waitUntil(async () => !(await hasMenuRow(page, "editor", { exact: "招待から作品を追加" })), "Esc で作品の欄が閉じる", 5_000);

      /* ── 2. 受け取り待ちが無ければ1が済み（上で待った）、2が次はここ ── */
      await waitMark(page, STEPS[1], "次はここ");

      /* ── 3. 校閲する話を選ぶ ── */
      await clearNotifications(page);
      await clickRow(page, STEPS[1]);
      // 行が出揃ってから決める（題だけ出て行がまだのときに Enter を押すと、何も選ばずに閉じる）
      await waitForQuickPick(page, "校閲する範囲：始めの話を選びます");
      await pickQuickPickRow(page, EPISODE);
      await waitForQuickPick(page, "校閲する範囲：終わりの話を選びます");
      await pickQuickPickRow(page, EPISODE);
      await waitForQuickPick(page, "何をしているかを、作者へ伝えます");
      await pickQuickPickRow(page, "校閲中");
      await waitUntil(
        async () => (await readFile(path.join(workFolder, ".aiwriter", "locks", "locks.jsonl"), "utf8").catch(() => "")).includes("acquire"),
        "校閲の鍵の台帳に、押さえた記録が入る",
        15_000
      );
      await waitMark(page, STEPS[1], "済み");
      await waitMark(page, STEPS[2], "次はここ");

      /* ── 4. 直しを提案する ── */
      await quickOpen(page, EPISODE);
      await waitUntil(async () => (await textEditorVisibleText(page)).includes("終電を逃した"), "素のテキストエディターに本文が出る", 20_000);
      await focusTextEditor(page);
      await page.keyboard.press(EDITOR_TOP_PRESS);
      await page.keyboard.press("Shift+End");
      await openMenuGroup(page, "editor", STEPS[3]);
      await waitUntil(() => hasMenuRow(page, "editor", { exact: "修正提案" }), "「4」を開くと「修正提案」が並ぶ", 10_000);
      await focusTextEditor(page);
      await page.keyboard.press(EDITOR_TOP_PRESS);
      await page.keyboard.press("Shift+End");
      await clickRow(page, "修正提案");
      await waitForQuickInput(page, "修正提案（1/2）：修正案", 15_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}）`);
      });
      await answerInput(page, "　終電を逃した駅のホームに、雨音だけが残っていた。");
      await waitForQuickInput(page, "修正提案（2/2）：理由・意見");
      await answerInput(page, "言い方を短く");
      const ledger = path.join(workFolder, ".aiwriter", "proposals", "proposals.jsonl");
      await waitUntil(async () => (await readFile(ledger, "utf8").catch(() => "")).includes("言い方を短く"), "提案の台帳に置いた提案が入る", 15_000);
      // 本文は書き換わらない
      expect((await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n")).toBe(TEXT);
      await waitMark(page, STEPS[3], "済み");
      await waitMark(page, STEPS[4], "次はここ");
      await waitUntil(
        async () => (await menuRows(page, "editor")).some((row) => row.label === "置いた提案：この回 1件（まだ返していません）"),
        "状態の行に「この回 1件（まだ返していません）」が出る",
        15_000
      );

      /* ── 5. 校閲を終えて作者へ返す ── */
      await clearNotifications(page);
      await clickRow(page, STEPS[5]);
      let dialog = "";
      await waitUntil(async () => (dialog = (await dialogText(page)) ?? "").includes("校閲を終えて、作者へ返します"), "返す前の確認の窓が出る", 20_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（窓：${JSON.stringify(dialog)}／知らせ：${JSON.stringify(await notificationTexts(page))}）${await quickInputWaitContext(page)}`);
        }
      );
      await pressDialogButton(page, "返す");
      const remote = path.join(root, "editing-remote.git");
      await waitUntil(
        async () => (await git(remote, ["show", "main:.aiwriter/proposals/proposals.jsonl"]).catch(() => "")).includes("言い方を短く"),
        "送り先に置いた提案が届く",
        30_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}）`);
      });
      for (const step of STEPS.slice(1, 6)) await waitMark(page, step, "済み");
      await waitMark(page, STEPS[6], "返事待ち");

      /* ── 6. 作者の採否を見る ── */
      await clearNotifications(page);
      await clickRow(page, STEPS[6]);
      await waitUntil(
        async () => (await notificationTexts(page)).some((text) => text.includes("作者の採否は、まだ届いていません")),
        "採否がまだ届いていないと出る",
        15_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}／選ぶ画面：${JSON.stringify(await quickPickTitle(page))}）`);
      });
    },
    LAUNCH
  );
}, 300_000);
