/**
 * 台本の書式への変換（設計書6.70.4。作者の依頼 2026-12-09・置き場の答え 2026-12-10）。
 *
 * 見張ること：台本の作品の話を右クリック →「台本の書式への変換」→ 差分の画面が出て、差分を触っても
 * 選ぶ窓が消えない →「以前のバージョンを残して上書き」で、原稿が台本の書式に変わり、「以前の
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
import { holdsFor, waitUntil } from "./support/wait";
import {
  editorGroupTabs,
  notificationTexts,
  pickQuickPickRow,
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
const PICK_TITLE = `${EPISODE}：直す行 3・迷った行 1`;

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

      const rows = await waitForQuickPick(page, PICK_TITLE, 30_000);
      expect(rows.map((row) => row.label)).toEqual(
        expect.arrayContaining(["以前のバージョンを残して上書き", "そのまま上書き", "変換しない", "5行目"])
      );
      const tabs = (await editorGroupTabs(page)).flat();
      expect(tabs.some((name) => name.includes("今の原稿 ↔ 変換後")), `差分のタブが出る（${tabs.join(" / ")}）`).toBe(true);
      await waitUntil(
        async () => {
          const shown = await textEditorVisibleText(page);
          return shown.includes("◯駅前（夜）") && shown.includes("○駅前（夜）");
        },
        "差分の左に今の原稿、右に変換後が出る"
      );

      // 差分を触っても、選ぶ窓は消えない（消えると、読み比べたあとに選べない）
      await page.locator(".monaco-diff-editor .editor.modified .view-lines").first().click({ position: { x: 20, y: 60 } });
      await holdsFor(
        async () => (await quickPickTitle(page)) === PICK_TITLE,
        "差分を触っても、選ぶ窓が出たまま",
        3_000
      );
      expect(await readFileWhenPresent(path.join(manuscriptFolder, EPISODE)), "選ぶ前に原稿が変わりました").toBe(ORIGINAL);
      expect(existsSync(path.join(workFolder, PREVIOUS)), "選ぶ前に写しができました").toBe(false);

      await pickQuickPickRow(page, "以前のバージョンを残して上書き");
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
      // 写しは話ではない（遅れて一覧に出ないことまで、しばらく見る）
      await holdsFor(
        async () => {
          const labels = await treeRowLabels(page);
          return (
            labels.filter((label) => label.startsWith("第1話 ")).length === 1 &&
            !labels.some((label) => label.includes("変換前"))
          );
        },
        "作品一覧の話が増えない",
        4_000
      );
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
      await waitForQuickPick(page, PICK_TITLE, 30_000);
      await pickQuickPickRow(page, "以前のバージョンを残して上書き");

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
