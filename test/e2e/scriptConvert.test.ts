/**
 * 台本の書式への変換（設計書6.70.4。作者の依頼 2026-12-09・置き場の答え 2026-12-10）。
 *
 * 見張ること：台本の作品の話を右クリック →「台本の書式への変換」→ 差分が頭の行から見え、残し方は
 * 右下の知らせのボタンで選ぶ（差分を隠さない・差分を触っても選べる）。差分を閉じたら何も書かれず、
 * もう一度走らせられる。「以前のバージョンを残して上書き」で、原稿が台本の書式に変わり、「以前の
 * バージョン」フォルダーに元のままの写しができ、作品一覧の話が増えない。
 *
 * 読み分け・書き込みの守り（打ちかけの字・校閲のロック・文字コード・写しの失敗）は単体テスト
 * （`unit/core/scriptConvert.test.ts`・`unit/features/scriptConvertWrite.test.ts`）が見ている。
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { readFileWhenPresent } from "./support/fileSettle";
import { composeText, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { expandTreeRow, SIDEBAR_LAUNCH, showSidebar, treeContextMenu, treeRowLabels } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { CLOSE_ACTIVE_EDITOR_PRESS } from "./support/keys";
import { holdsFor, waitUntil } from "./support/wait";
import {
  editorGroupTabs,
  clearNotifications,
  notificationTexts,
  pickQuickPickRow,
  pressNoticeButton,
  quickPickTitle,
  tabIsDirty,
  textEditorVisibleText,
  waitForQuickPick,
} from "./support/workbenchDom";

const COMMAND = "台本の書式への変換";
const EPISODE = "第1話_駅前.txt";
const PREVIOUS = "以前のバージョン";
/** 改行は CRLF（書き換えても、写しでも変わらないことを見る） */
const ORIGINAL = [
  "◯駅前（夜）",
  "二人、並んで歩く。",
  "太郎「やあ」",
  "太郎：行こう",
  "「だれ」",
  "",
].join("\r\n");
const CONVERTED = [
  "○駅前（夜）",
  "　二人、並んで歩く。",
  "太郎「やあ」",
  "太郎「行こう」",
  "「だれ」",
  "",
].join("\r\n");
/** 残し方を訊く知らせの文の頭 */
const ASK = `「${EPISODE}」：直す行 3・迷った行 1`;
const KEEP = "残して上書き";

/** 種類が「台本」の作品として置く（登録は、設定ファイルがあればそのまま使う） */
const prepareScriptWork: LaunchOptions["prepareWork"] = async ({ workFolder }) => {
  await mkdir(path.join(workFolder, ".aiwriter"), { recursive: true });
  await writeFile(
    path.join(workFolder, ".aiwriter", "config.json"),
    JSON.stringify(
      {
        schemaVersion: "1.0",
        workTitle: E2E_WORK_TITLE,
        manuscriptDir: "本文",
        settingsDir: "設定",
        createdAt: "2026-12-10T00:00:00.000Z",
        kind: "script",
      },
      null,
      2
    ),
    "utf8"
  );
};

test("台本の話を変換し、以前のバージョンを残して上書きする（写しは元のまま・話は増えない）", async () => {
  await withVsCode(
    "台本の書式への変換",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page, workFolder, manuscriptFolder } = session;
      await showSidebar(page, E2E_WORK_TITLE);
      await expandTreeRow(page, E2E_WORK_TITLE);
      await waitUntil(
        async () => (await treeRowLabels(page)).some((label) => label.startsWith("第1話 ")),
        "作品一覧に第1話の行が出る"
      );

      await treeContextMenu(page, "第1話 ", COMMAND);

      const asked = async (): Promise<boolean> => (await notificationTexts(page)).some((text) => text.includes(ASK));
      await waitUntil(asked, "残し方を訊く知らせが右下に出る", 30_000);
      const tabs = (await editorGroupTabs(page)).flat();
      expect(tabs.some((name) => name.includes("今の原稿 ↔ 変換後")), `差分のタブが出る（${tabs.join(" / ")}）`).toBe(true);
      await waitUntil(
        async () => {
          const shown = await textEditorVisibleText(page);
          return shown.includes("◯駅前（夜）") && shown.includes("○駅前（夜）");
        },
        "差分の左に今の原稿、右に変換後が出る"
      );

      expect(await quickPickTitle(page), "差分の上に選ぶ窓が重なっています").toBeUndefined();

      // 差分を触っても、残し方を選べる
      const diff = page.locator(".monaco-diff-editor .editor.modified .view-lines").first();
      await diff.click({ position: { x: 20, y: 60 } });
      await holdsFor(asked, "差分を触っても、残し方を訊く知らせが出たまま", 2_000);

      // 迷った行は一覧で見て、選ぶと差分のその行を見せ、知らせに戻る
      // ボタンの字が切れると「変換し…」のように、する・しないのどちらとも読める
      const cut = await page
        .locator(".notification-toast .monaco-button")
        .evaluateAll((buttons) => buttons.filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent));
      expect(cut, "ボタンの字が切れています").toEqual([]);
      await pressNoticeButton(page, "迷った行 1");
      const rows = await waitForQuickPick(page, `${EPISODE}：迷った行 1（変えません）`);
      expect(rows.map((row) => row.label)).toContain("5行目");
      await pickQuickPickRow(page, "5行目");
      await waitUntil(asked, "迷った行を見せたあと、残し方を訊く知らせに戻る");

      // 差分を閉じたら「変換しない」。何も書かれず、もう一度走らせられる
      await diff.click({ position: { x: 20, y: 60 } });
      await page.keyboard.press(CLOSE_ACTIVE_EDITOR_PRESS);
      const diffShown = async (): Promise<boolean> =>
        (await editorGroupTabs(page)).flat().some((name) => name.includes("変換後"));
      await waitUntil(async () => !(await diffShown()), "差分のタブが閉じる");
      // 下の帯の「残し方を選ぶ」も一緒に消える（残っていると、閉じた変換がまだ生きているように見える）
      await waitUntil(
        async () => (await page.locator(".statusbar-item", { hasText: "台本の変換：残し方を選ぶ" }).count()) === 0,
        "差分を閉じると、下の帯の「台本の変換：残し方を選ぶ」も消える"
      );
      await clearNotifications(page);
      await treeContextMenu(page, "第1話 ", COMMAND);
      await waitUntil(diffShown, "もう一度走らせると、差分が出る", 30_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}）`);
      });
      await waitUntil(asked, "もう一度、残し方を訊く知らせが出る");
      expect(await readFileWhenPresent(path.join(manuscriptFolder, EPISODE)), "選ぶ前に原稿が変わりました").toBe(ORIGINAL);
      expect(existsSync(path.join(workFolder, PREVIOUS)), "選ぶ前に写しができました").toBe(false);

      // 知らせは10秒ほどで右下から消える。消えたあとも、下の帯から選べる
      await waitUntil(async () => !(await asked()), "読み比べている間に、知らせが右下から消える", 40_000);
      await page.locator(".statusbar-item", { hasText: "台本の変換：残し方を選ぶ" }).click();
      // 帯を押すと、右下の知らせ（.notification-toast）でなく通知の一覧が開く
      const listed = page.locator(".notifications-center .monaco-button", { hasText: KEEP });
      await waitUntil(async () => (await listed.count()) > 0 && (await listed.first().isVisible()), "通知の一覧に残し方のボタンが出る");
      await listed.first().click();
      let last = "";
      await waitUntil(
        async () => (last = await readFileWhenPresent(path.join(manuscriptFolder, EPISODE))) === CONVERTED,
        "原稿が台本の書式に変わる",
        20_000
      ).catch(async (error: unknown) => {
        throw new Error(
          `${String(error)}（ファイル：${JSON.stringify(last)}／知らせ：${JSON.stringify(await notificationTexts(page))}）`
        );
      });

      const copies = await readdir(path.join(workFolder, PREVIOUS));
      expect(copies, `写し：${copies.join(" / ")}`).toHaveLength(1);
      expect(copies[0]).toMatch(/^第1話_駅前（変換前 \d{4}-\d{2}-\d{2} \d{4}）\.txt$/);
      expect(await readFileWhenPresent(path.join(workFolder, PREVIOUS, copies[0]))).toBe(ORIGINAL);

      // 書き終わった差分のタブは残らない
      await waitUntil(
        async () => !(await editorGroupTabs(page)).flat().some((name) => name.includes("変換後")),
        "差分のタブが閉じる"
      );
      // 写しは話ではない（遅れて一覧に出ないことまで、しばらく見る）。`treeRowLabels` は右下の知らせの行も
      // 返し、その文に写しの名前（「変換前」）が入るので、知らせの行は除く
      const episodes = async (): Promise<string[]> =>
        (await treeRowLabels(page)).filter(
          (label) => !label.includes("notification") && (label.startsWith("第1話 ") || label.includes("変換前"))
        );
      await holdsFor(async () => (await episodes()).length <= 1, "作品一覧の話が増えない", 4_000);
      await waitUntil(async () => (await episodes()).length === 1, "作品一覧に第1話の行が1つある");
    },
    {
      ...SIDEBAR_LAUNCH,
      prepareWork: prepareScriptWork,
    }
  );
}, 180_000);

test("原稿（脚本）で開いて打ちかけの字がある話を、上の列から変換する（打った字ごと変わり、Ctrl+Z 1回で変換前へ戻る）", async () => {
  await withVsCode(
    "台本の書式への変換（開いた原稿）",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page, workFolder, manuscriptFolder } = session;
      const file = path.join(manuscriptFolder, EPISODE);
      const frame = await openEpisode(page, EPISODE, "並んで歩く");
      await placeCaretAfter(frame, "二人、並んで歩く");
      await page.keyboard.type("いた");
      await waitUntil(() => tabIsDirty(page, EPISODE), "打った字で、タブに未保存の印が付く");

      await frame.locator("#scriptConvert").click();
      await pressNoticeButton(page, KEEP);

      const typed = ORIGINAL.replace("歩く。", "歩くいた。");
      const converted = CONVERTED.replace("歩く。", "歩くいた。");
      let last = "";
      await waitUntil(async () => (last = await readFileWhenPresent(file)) === converted, "打った字ごと変換されて保存される", 20_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（ファイル：${JSON.stringify(last)}／知らせ：${JSON.stringify(await notificationTexts(page))}）`);
        }
      );
      const copies = await readdir(path.join(workFolder, PREVIOUS));
      expect(copies).toHaveLength(1);
      // 写しは、ディスクにあった原稿でなく、見せた原稿（打ちかけの字を含む）
      expect(await readFileWhenPresent(path.join(workFolder, PREVIOUS, copies[0]))).toBe(typed);
      await waitUntil(async () => (await composeText(frame)).includes("○駅前（夜）"), "原稿の画面も変換後になる");

      // 1回の取り消しで、変換の前（打った字は残る）へ戻る
      await placeCaretAfter(frame, "二人、並んで");
      await page.keyboard.press("ControlOrMeta+KeyZ");
      await waitUntil(
        async () => {
          const shown = await composeText(frame);
          return shown.includes("◯駅前（夜）") && shown.includes("太郎：行こう") && shown.includes("歩くいた。");
        },
        "Ctrl+Z 1回で、変換した行がみな戻る",
        10_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（画面：${JSON.stringify(await composeText(frame))}）`);
      });
    },
    {
      prepareWork: prepareScriptWork,
      settings: {
        "workbench.editorAssociations": { "*.txt": "novelai.manuscriptEditorScript" },
        "novelai.manuscriptEditor.vertical": false,
      },
    }
  );
}, 180_000);
