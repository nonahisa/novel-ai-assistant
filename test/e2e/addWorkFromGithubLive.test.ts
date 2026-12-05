/**
 * GitHub の一覧から取り寄せる（本物の GitHub につなぐ画面の自動テスト。1.2.0。設計書5.5.11.2。
 * 実機確認リスト「GitHub の一覧から取り寄せる」）。
 *
 * **流すのは `NOVELAI_E2E_LIVE_GITHUB=1` のときだけ。** 試験の VS Code が、この機械の gh の鍵を借りて
 * 作者の本物の GitHub の一覧を引き、非公開の確認用リポジトリを1つ一時フォルダーへ取り寄せる。
 * GitHub へは書かない（一覧を読むのと clone だけ）。取り寄せたフォルダーは終わったら消す。
 *
 * 何を見張るか：
 * - 一覧の窓の先頭に［URL を貼り付ける］が出る
 * - もう手元にある作品のリポジトリ（作品の origin）の行に「取り寄せ済み」と出る
 * - 非公開のリポジトリを選び、置き場所とフォルダー名・作品名を決めると、取り寄せて登録の知らせが出て、
 *   フォルダーに中身と origin がある
 * - ［URL を貼り付ける］を選ぶと、これまでの URL の入力欄が出る
 *
 * 見張れないもの：gh の無い機械で VS Code の GitHub のサインインだけで通るか（試験の VS Code は
 * まっさらな利用者の置き場で、サインインを持ち込めない）。取り寄せは一覧を引いた鍵で通す道
 * （`cloneWithListToken`）なので、鍵の出どころが違うだけの道は通っている。
 *
 * 行の名前は、ここで名指しする確認用の2つのほかは記録に書かない（作者のリポジトリの名前を残さない）。
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { pickFileInDialog } from "./support/importFlow";
import { describeNotices } from "./support/noticeRecord";
import { answerInput, fillInput, waitForQuickInput } from "./support/quickInput";
import { withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  closeQuickPick,
  pickQuickPickRow,
  pressWorkbenchKey,
  quickInputWaitContext,
  quickPickRows,
  quickPickTitle,
  quickPickWidgetText,
  statusBarTexts,
} from "./support/workbenchDom";

const LIVE = process.env.NOVELAI_E2E_LIVE_GITHUB === "1";

const ADD_KEY = "ctrl+alt+shift+g";
const ADD_PRESS = "Control+Alt+Shift+KeyG";

const TITLE = "GitHubから作品を取り寄せる";
const URL_PROMPT = "リポジトリのURLを貼り付けてください";
const PASTE = "URL を貼り付ける";
const PLACE_DIALOG_TITLE = "作品フォルダを置く場所を選択";

/** 試験の作品の origin にする確認用リポジトリ（一覧で「取り寄せ済み」と出るはず） */
const PRESENT_REPO = "novelai-field-test-20261023-b";
/** 取り寄せる非公開の確認用リポジトリ（作品1つ・数KB） */
const CLONE_REPO = "mobile-sync-kakuninyou";
const FOLDER = "取り寄せの試し";
const WORK_TITLE = "取り寄せの試しの作品";

function ghLogin(): string {
  return execFileSync("gh", ["api", "user", "--jq", ".login"], { encoding: "utf8" }).trim();
}

/** 一覧の窓で、絞り込みの字を打ち、`repo` の行が出るまで待って返す */
async function filterTo(page: Parameters<typeof quickPickRows>[0], repo: string) {
  await fillInput(page, repo);
  let rows = await quickPickRows(page);
  await waitUntil(
    async () => {
      rows = await quickPickRows(page);
      return rows.some((row) => row.label.endsWith(`/${repo}`));
    },
    `一覧に「${repo}」の行が出る`,
    10_000
  );
  return rows.filter((row) => row.label.endsWith(`/${repo}`));
}

test.skipIf(!LIVE)(
  "本物の GitHub：一覧の先頭に［URL を貼り付ける］、手元の作品に「取り寄せ済み」、非公開を選ぶと取り寄せて登録できる",
  async () => {
    const owner = ghLogin();
    const parent = await mkdtemp(path.join(os.tmpdir(), "novelai-e2e-clone-"));
    const launch: LaunchOptions = {
      keybindings: [{ key: ADD_KEY, command: "novelai.addWorkFromGithub" }],
      settings: { "files.simpleDialog.enable": true },
      // 試験の作品を、確認用リポジトリを origin に持つ git の作品にする（「取り寄せ済み」の印の元）
      prepareWork: async ({ workFolder }) => {
        execFileSync("git", ["init", "-q"], { cwd: workFolder });
        execFileSync("git", ["remote", "add", "origin", `https://github.com/${owner}/${PRESENT_REPO}.git`], { cwd: workFolder });
      },
    };
    try {
      await withVsCode(
        "GitHubの一覧から取り寄せる",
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
          // 一覧の行が出るまで待つ（出ずに入力欄になったら、鍵が届いていない）
          await waitUntil(
            async () => (await quickPickRows(page)).length > 1 || (await quickPickWidgetText(page)).includes(URL_PROMPT),
            "一覧の行か入力欄が出る",
            20_000
          );
          const first = await quickPickRows(page);
          expect(first.length, "一覧の窓でなく入力欄が出た（gh の鍵が届いていない）").toBeGreaterThan(1);
          expect(first[0]?.label ?? "", "先頭の行").toContain(PASTE);

          // 手元の作品のリポジトリには印
          const present = await filterTo(page, PRESENT_REPO);
          expect(present[0]?.description, `${PRESENT_REPO} の行の印`).toBe("取り寄せ済み");
          // 取り寄せるほうには印が無い
          const target = await filterTo(page, CLONE_REPO);
          expect(target[0]?.description ?? "", `${CLONE_REPO} の行の印`).toBe("");

          // 選ぶ → 置き場所 → フォルダー名 → 作品名
          await pickQuickPickRow(page, `${owner}/${CLONE_REPO}`);
          await pickFileInDialog(page, PLACE_DIALOG_TITLE, parent);
          await waitForQuickInput(page, "フォルダー名", 20_000);
          await answerInput(page, FOLDER);
          await waitForQuickInput(page, "作品名", 120_000);
          await answerInput(page, WORK_TITLE);
          // 済みの知らせはステータスバーに出る（`notifyDone`）
          const done = `「${WORK_TITLE}」を取り寄せて登録しました`;
          await waitUntil(async () => (await statusBarTexts(page)).some((text) => text.includes(done)), "取り寄せて登録の知らせが出る", 60_000).catch(
            async (error: unknown) => {
              throw new Error(`${String(error)}（ステータスバー：${JSON.stringify(await statusBarTexts(page))}／${await describeNotices(session, since - 1_000)}）`);
            }
          );

          const destination = path.join(parent, FOLDER);
          expect(existsSync(path.join(destination, ".git")), "取り寄せたフォルダーが git の作品").toBe(true);
          expect(existsSync(path.join(destination, "本文")), "中身（本文のフォルダー）が届いている").toBe(true);
          const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd: destination, encoding: "utf8" }).trim();
          expect(origin.toLowerCase()).toContain(`${owner}/${CLONE_REPO}`.toLowerCase());
          // 鍵を URL に埋め込んでいない
          expect(origin).not.toMatch(/@github\.com/);

          // ［URL を貼り付ける］を選ぶと、これまでの入力欄
          await pressWorkbenchKey(page, ADD_PRESS);
          await waitUntil(async () => (await quickPickRows(page)).length > 1, "もう一度一覧が出る", 30_000);
          await pickQuickPickRow(page, PASTE);
          await waitUntil(async () => (await quickPickWidgetText(page)).includes(URL_PROMPT), "URL の入力欄が出る", 10_000);
          await closeQuickPick(page);
        },
        launch
      );
    } finally {
      await rm(parent, { recursive: true, force: true }).catch(() => undefined);
    }
  },
  300_000
);
