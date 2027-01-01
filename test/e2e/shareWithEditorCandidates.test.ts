/**
 * 前に招いた編集者を、「編集者へ受け渡し」の名前を訊く所で候補に出す（1.4.0。設計書5.5.11.2。
 * 作者の答え 2026-11-29「前に招いた編集者を候補に出す」。実機確認リスト「前に招いた編集者の候補」）。
 *
 * 何を見張るか：
 * - 編集者を外したことのある作品（`.aiwriter/editing.json` に `formerEditorLogin` だけが残った形）を
 *   もう一度渡すと、題「招く編集者」の選ぶ窓に、前の編集者の名前と作品名、［ほかの人の名前を入力する］
 *   ［あとで招く］が並ぶ
 * - 名前を選ぶと、渡す確認の窓に「〇〇 さんを共同編集者として招待します。」が出る
 * - 単体テスト（`unit/features/editorCandidates.test.ts`）は候補の集め方と窓の答えを見ている。
 *   ここでは、本物の VS Code の命令から確認の窓まで、記録の形から候補が出ることを見る
 *
 * **台の形は、製品の解除が書く形に合わせる。** 解除は `editorLogin` を `formerEditorLogin` へ写して消し
 * （`editingSite.ts` の `forgetEditorLogin`）、編集用リポジトリを消したときは `remoteUrl` も外す
 * （`forgetRemoteUrl`）。両方を済ませた作品の記録は `{ "formerEditorLogin": … }` だけになる。
 * 送り先も端末ごとの控え（`.aiwriter/cache/editing.json`）も無いので、新しく渡す道（`planShareSource` が
 * `create`）へ進む。
 *
 * **GitHub には触れない。** 名前を訊くまでと確認の窓までは、通信もサインインの窓も無い
 * （サインインの確かめは `silent`）。確認の窓の［渡す］は**押さず**に Esc で閉じる。
 * 念のため gh の鍵も切り離して起こし（`envWithoutGh`）、閉じたあと、作品の記録が変わらず、
 * 一時フォルダーに新しいフォルダー（編集用フォルダー）ができていないことも確かめる。
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { envWithoutGh } from "./support/noGithubEnv";
import { describeNotices, recordedNotices } from "./support/noticeRecord";
import { withVsCode, E2E_WORK_TITLE, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  closeDialog,
  closeQuickPick,
  dialogText,
  pickQuickPickRow,
  pressWorkbenchKey,
  waitForQuickPick,
} from "./support/workbenchDom";

const EPISODE = "001_はじまり.txt";

/** 「編集者へ受け渡し」を押すキー（使い捨ての keybindings.json。製品の package.json に ctrl+alt+shift の割り当ては無い） */
const SHARE_KEY = "ctrl+alt+shift+f";
const SHARE_PRESS = "Control+Alt+Shift+KeyF";

const FORMER_EDITOR = "e2e-former-editor";
const PICK_TITLE = "招待する編集者";
const INVITE_LINE = `${FORMER_EDITOR} さんを共同編集者として招待します。`;

/** 作品の記録（編集者を外し、編集用リポジトリも消したあとの形） */
const SITE_TEXT = `${JSON.stringify({ formerEditorLogin: FORMER_EDITOR }, null, 2)}\n`;

/** 一時フォルダーの根（書庫の1つ上）。作品は `<根>/書庫/<作品>` */
function rootOf(workFolder: string): string {
  return path.dirname(path.dirname(workFolder));
}

const LAUNCH: LaunchOptions = {
  env: envWithoutGh(),
  // 自動の送り返し・取りに行きは切る
  settings: { "novelai.git.autoResend": false, "novelai.git.autoFetch": false },
  keybindings: [{ key: SHARE_KEY, command: "novelai.shareWithEditor" }],
  prepareWork: async ({ workFolder }) => {
    const ledger = path.join(workFolder, ".aiwriter");
    await mkdir(ledger, { recursive: true });
    await writeFile(path.join(ledger, "editing.json"), SITE_TEXT, "utf8");
  },
};

test("編集者を外したことのある作品をもう一度渡すと、前の編集者が候補に並び、選ぶと確認の窓に招待の行が出る（［渡す］は押さない）", async () => {
  await withVsCode(
    "前に招いた編集者の候補",
    [{ name: EPISODE, text: "　一話の本文。\n" }],
    async (session) => {
      const { page } = session;
      const root = rootOf(session.workFolder);
      const sitePath = path.join(session.workFolder, ".aiwriter", "editing.json");
      const foldersBefore = await readdir(root);
      const since = Date.now();

      await pressWorkbenchKey(page, SHARE_PRESS);
      const rows = await waitForQuickPick(page, PICK_TITLE, 30_000).catch(async (error: unknown) => {
        // 名前を訊かずに確認の窓へ進んだら、押さずに閉じてから落とす
        if ((await dialogText(page)) !== undefined) await closeDialog(page);
        throw new Error(`${String(error)}（${await describeNotices(session, since - 1_000)}）`);
      });

      const candidate = rows.find((row) => row.label === FORMER_EDITOR);
      expect(candidate, `前の編集者の行（${JSON.stringify(rows)}）`).toBeDefined();
      expect(candidate?.description, "行の説明はその人に渡した作品の名前").toBe(E2E_WORK_TITLE);
      const labels = rows.map((row) => row.label);
      expect(labels, "名前を打つ道").toContain("ほかの人の名前を入力する");
      expect(labels, "あとで招く道").toContain("あとで招く");

      await pickQuickPickRow(page, FORMER_EDITOR);
      let shown: string | undefined;
      await waitUntil(
        async () => ((shown = await dialogText(page)) ?? "") !== "",
        "渡す確認の窓が出る",
        30_000
      ).catch(async (error: unknown) => {
        if ((await waitForQuickPick(page, PICK_TITLE, 1_000).catch(() => undefined)) !== undefined) {
          await closeQuickPick(page);
        }
        throw new Error(`${String(error)}（${await describeNotices(session, since - 1_000)}）`);
      });
      const text = shown ?? "";

      // ［渡す］は押さない。文を読んだら先に閉じてから確かめる（落ちても窓を残さない）
      await closeDialog(page);

      expect(text, "新しく渡す確認の窓（送り直しではない）").toContain(`「${E2E_WORK_TITLE}」を編集者へ渡します。`);
      expect(text, "選んだ人を招く行").toContain(INVITE_LINE);

      // 閉じたあと、何も始まっていない
      await page.waitForTimeout(2_000);
      expect(await readFile(sitePath, "utf8"), "作品の記録は変わらない").toBe(SITE_TEXT);
      // 根には試験の道具も書くので、全体ではなく「編集」を含む新しいフォルダーが無いことを見る
      const added = (await readdir(root)).filter((name) => !foldersBefore.includes(name));
      expect(added.filter((name) => name.includes("編集")), `編集用フォルダーはできていない（増えたもの：${added.join("・")}）`).toEqual([]);
      const after = (await recordedNotices(session)).filter((entry) => Date.parse(entry.at) >= since - 1_000);
      // 確認の窓（モーダル）の文「…を編集者へ渡します。」も知らせの記録に残るので、
      // 結果の知らせ（「渡しました」「渡せませんでした」）だけを拾う
      expect(
        after.filter((entry) => /編集者へ渡(しました|せ)/.test(entry.message)).map((entry) => entry.message),
        "渡した・渡せなかったの知らせは出ない"
      ).toEqual([]);
    },
    LAUNCH
  );
}, 180_000);
