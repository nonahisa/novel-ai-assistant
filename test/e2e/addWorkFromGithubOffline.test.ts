/**
 * GitHub につないでいない機械で「GitHubから追加」を押すと、リポジトリの一覧を出さずに、
 * これまでの URL の入力欄が出る（1.2.0。設計書5.5.11.2。実機確認リスト「GitHub につないでいない機械」）。
 *
 * 何を見張るか：
 * - 一覧は、窓を出さずに取れる鍵（VS Code の GitHub のサインイン、無ければ gh の鍵）で引く。
 *   どちらも無い機械では、一覧の窓を出さずに［URL を貼り付ける］を選んだのと同じ入力欄へ進む
 * - 単体テスト（`unit/features/githubRepoPicker.test.ts`「鍵が無ければ、窓を出さずに paste」）は部品を見ている。
 *   ここでは、本物の VS Code の命令から入力欄まで、一覧の窓が挟まらずに着くことを見る
 *
 * **gh の鍵を切り離して起こす**（`envWithoutGh`）。試験の VS Code はまっさらな利用者の置き場なので
 * VS Code のサインインは無い。gh の鍵も届かなければ「つないでいない機械」と同じ形になる。
 * 切り離しが効かずに一覧が出たら、行の中身（作者のリポジトリの名前）を書かずに閉じて落とす。
 * 入力欄では何も打たずに閉じる（取り寄せない）。
 */
import { expect, test } from "vitest";
import { envWithoutGh } from "./support/noGithubEnv";
import { describeNotices } from "./support/noticeRecord";
import { withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  closeQuickPick,
  pressWorkbenchKey,
  quickInputWaitContext,
  quickPickRows,
  quickPickTitle,
  quickPickWidgetText,
} from "./support/workbenchDom";

/** 「GitHubから追加」を押すキー（使い捨ての keybindings.json。製品の package.json に ctrl+alt+shift の割り当ては無い） */
const ADD_KEY = "ctrl+alt+shift+g";
const ADD_PRESS = "Control+Alt+Shift+KeyG";

/** 一覧の窓と URL の入力欄は、同じ題で出る（`githubRepoPicker.ts`・`addWorkFromGithub.ts`） */
const TITLE = "GitHubから作品を取り寄せる";
const URL_PROMPT = "リポジトリのURLを貼り付けてください";

const LAUNCH: LaunchOptions = {
  env: envWithoutGh(),
  keybindings: [{ key: ADD_KEY, command: "novelai.addWorkFromGithub" }],
};

test("GitHub のサインインも gh の鍵も無い機械で「GitHubから追加」を押すと、一覧を出さずに URL の入力欄が出る", async () => {
  await withVsCode(
    "GitHubにつないでいない機械の取り寄せ",
    [{ name: "001_はじまり.txt", text: "　一話の本文。\n" }],
    async (session) => {
      const { page } = session;
      const since = Date.now();
      await pressWorkbenchKey(page, ADD_PRESS);
      await waitUntil(async () => (await quickPickTitle(page)) === TITLE, `「${TITLE}」の窓が出る`, 30_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}${await quickInputWaitContext(page)}（${await describeNotices(session, since - 1_000)}）`);
        }
      );

      // 一覧なら行が並ぶ。入力欄なら行は無く、貼り付けの案内が出る。
      // 入力欄の案内が出るか、行が出るかのどちらかまで待つ（一覧の行は描かれるまで少し遅れる）
      let rows = await quickPickRows(page);
      await waitUntil(
        async () => {
          rows = await quickPickRows(page);
          return rows.length > 0 || (await quickPickWidgetText(page)).includes(URL_PROMPT);
        },
        "入力欄の案内か、一覧の行が出る",
        10_000
      );
      if (rows.length > 0) {
        const count = rows.length;
        await closeQuickPick(page);
        // 行の名前は書かない（gh の鍵が届いて、作者の本物のリポジトリが並んだおそれがある）
        throw new Error(`一覧の窓が出ました（${count}行）。gh の鍵の切り離しが効いていないおそれがあります`);
      }

      const text = await quickPickWidgetText(page);
      expect(text, "URL の入力欄の案内").toContain(URL_PROMPT);
      expect(text, "一覧の先頭の［URL を貼り付ける］は無い（一覧の窓ではない）").not.toContain("URL を貼り付ける");

      // 何も打たずに閉じる（取り寄せない）
      await closeQuickPick(page);
      await waitUntil(async () => (await quickPickTitle(page)) === undefined, "入力欄が閉じる", 5_000);
    },
    LAUNCH
  );
}, 180_000);
