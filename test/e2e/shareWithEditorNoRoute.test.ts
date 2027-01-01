/**
 * 送れないときの［サインインする］（1.4.0。設計書5.5.11.2。実機確認リスト「送れないときの［サインインする］」の前半）。
 *
 * 何を見張るか：
 * - GitHub のサインインも gh も無い機械で、まだ渡していない作品を「編集者へ受け渡し」で渡し、
 *   VS Code の GitHub のサインインの窓を閉じると、右下の知らせが「…まだ編集者へ送っていません」と
 *   名乗り、［サインインする］が付く
 * - ［サインインする］を押すと、渡す確認の窓がもう一度出る（ここで閉じる。［渡す］は押さない）
 *
 * 見張れないもの（作者の手）：サインインして本当に送れるか（試験の VS Code にサインインを持ち込めない）。
 *
 * **GitHub には触れない。** gh の鍵は切り離して起こし（`envWithoutGh`）、サインインの窓では［許可］を
 * 押さずに閉じる。どの窓でも［許可］系のボタンは押さない。編集用フォルダーは手元に作られるだけ。
 */
import { expect, test } from "vitest";
import { envWithoutGh } from "./support/noGithubEnv";
import { describeNotices, waitForNotice } from "./support/noticeRecord";
import { answerInput, waitForQuickInput } from "./support/quickInput";
import { E2E_WORK_TITLE, withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { closeDialog, dialogText, pressDialogButton, pressWorkbenchKey } from "./support/workbenchDom";

const SHARE_KEY = "ctrl+alt+shift+f";
const SHARE_PRESS = "Control+Alt+Shift+KeyF";
const LOGIN_TITLE = "編集者の GitHub ユーザー名";
const CONFIRM = `「${E2E_WORK_TITLE}」を編集者へ渡します。`;
const NO_ROUTE = "まだ編集者へ送信していません";
const SIGN_IN = "サインインする";

const LAUNCH: LaunchOptions = {
  env: envWithoutGh(),
  settings: { "novelai.git.autoResend": false, "novelai.git.autoFetch": false },
  keybindings: [{ key: SHARE_KEY, command: "novelai.shareWithEditor" }],
};

/** 編集者の名前は空のまま進め（あとで招く）、渡す確認の窓が出るまで待って、その文を返す */
async function reachConfirm(session: E2ESession, since: number): Promise<string> {
  const { page } = session;
  await waitForQuickInput(page, LOGIN_TITLE, 30_000);
  await answerInput(page, "");
  let shown = "";
  await waitUntil(async () => (shown = (await dialogText(page)) ?? "").includes(CONFIRM), "渡す確認の窓が出る", 30_000).catch(
    async (error: unknown) => {
      if ((await dialogText(page)) !== undefined) await closeDialog(page);
      throw new Error(`${String(error)}（いまの窓：${JSON.stringify(shown)}／${await describeNotices(session, since - 1_000)}）`);
    }
  );
  return shown;
}

test("サインインも gh も無い機械で渡し、サインインの窓を閉じると［サインインする］付きの知らせが出て、押すと確認の窓がもう一度出る", async () => {
  await withVsCode(
    "送れないときのサインイン",
    [{ name: "001_はじまり.txt", text: "　一話の本文。\n" }],
    async (session) => {
      const { page } = session;
      const since = Date.now();
      await pressWorkbenchKey(page, SHARE_PRESS);
      const first = await reachConfirm(session, since);
      expect(first, "サインインが要ると先に断る").toContain("VS Code の許可");
      await pressDialogButton(page, "渡す");

      // VS Code の GitHub のサインインの窓（拡張機能がサインインしようとしている）。［許可］は押さずに閉じる
      let signInText = "";
      const signInShown = await waitUntil(
        async () => {
          signInText = (await dialogText(page)) ?? "";
          return signInText !== "" && !signInText.includes(CONFIRM);
        },
        "GitHub のサインインの窓が出る",
        30_000
      )
        .then(() => true)
        .catch(() => false);
      if (signInShown) await closeDialog(page);

      const notice = await waitForNotice(session, (text) => text.includes(NO_ROUTE), "送れていないと名乗る知らせが出る", {
        since,
        timeoutMs: 60_000,
      });
      expect(signInShown, `サインインの窓が出なかった（知らせ：${notice}）`).toBe(true);
      expect(signInText, "出た窓は GitHub のサインイン").toMatch(/GitHub/);
      expect(notice).toContain(`「${E2E_WORK_TITLE}」は、${NO_ROUTE}`);

      // 右下の知らせの［サインインする］を押す → 渡す確認の窓がもう一度
      const button = page.locator(".notification-toast", { hasText: NO_ROUTE }).locator(".monaco-button", { hasText: SIGN_IN });
      await waitUntil(async () => (await button.count()) > 0, `知らせに［${SIGN_IN}］がある`, 10_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（${await describeNotices(session, since - 1_000)}）`);
      });
      const again = Date.now();
      await button.first().click();
      const second = await reachConfirm(session, again);
      // ［渡す］は押さない
      await closeDialog(page);
      expect(second).toContain(CONFIRM);
    },
    LAUNCH
  );
}, 240_000);
