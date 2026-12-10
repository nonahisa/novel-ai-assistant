/**
 * 修行の千本ノック（設計書6.110。第1段）。
 *
 * 見張ること：型 → 時間（既定が選ばれている）→ お題 → 書庫の「修行」に1本でき、原稿エディターが
 * 見出しの下から打てる形で開く／下の欄に残り時間と［書き終える］が出て、作品の話を行き来するボタンは
 * 出ない／時間が来ても下の欄の字が変わるだけで、窓も知らせも出ず、続けて書ける／［書き終える］で保存と
 * 記録がされ、知らせが1つだけ出て、［もう1本］でお題の窓から始まる／作品一覧に「修行」が出ない。
 *
 * お題の組み合わせ・字数の計算・記録の守り・開き直したときの続きは単体テスト（`practicePrompts`・
 * `practiceRecord`・`practiceRecordStore`・`practiceSession`・`practiceKnock`）が見ている。
 */
import { execFileSync } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { PRACTICE_DIR, PRACTICE_RECORD_FILE } from "../../src/core/practiceFile";
import type { PracticeEntry } from "../../src/models/practiceRecord";
import { readFileWhenPresent, readJsonWhenPresent } from "./support/fileSettle";
import { footText, frontFrameShowing } from "./support/manuscriptFrame";
import { SIDEBAR_LAUNCH, showSidebar, treeRowLabels } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  clearNotifications,
  dialogText,
  notificationTexts,
  pickQuickPickRow,
  pressNoticeButton,
  pressWorkbenchKey,
  quickPickTitle,
  waitForQuickPick,
} from "./support/workbenchDom";

const COMMAND = "novelai.practiceKnock";
const START_KEY = "ctrl+alt+shift+3";
const START_PRESS = "Control+Alt+Shift+Digit3";
/** 時間が来るところを見るための短い1本（コマンドの引数は［もう1本］が使うもの） */
const SHORT_KEY = "ctrl+alt+shift+4";
const SHORT_PRESS = "Control+Alt+Shift+Digit4";

const EPISODES = [{ name: "001_はじまり.txt", text: "　一話の本文。\n" }];

const LAUNCH: LaunchOptions = {
  ...SIDEBAR_LAUNCH,
  keybindings: [
    ...(SIDEBAR_LAUNCH.keybindings ?? []),
    { key: START_KEY, command: COMMAND },
    { key: SHORT_KEY, command: COMMAND, args: { kind: "opening", minutes: 0.4 } },
  ],
  // 作品が1つだけなので、書庫を git の置き場にしておく（そうでなければ置き場を訊く窓が出る）
  prepareWork: async ({ workFolder }) => {
    execFileSync("git", ["init", "-q"], { cwd: path.dirname(workFolder) });
  },
};

const quickPickTitleStartsWith = async (page: Page, head: string): Promise<string> => {
  let title = "";
  await waitUntil(async () => {
    title = (await quickPickTitle(page)) ?? "";
    return title.startsWith(head);
  }, `選ぶ画面「${head}…」が出る`);
  await waitForQuickPick(page, title);
  return title;
};

const practiceTime = (frame: Frame): Promise<string> =>
  frame.evaluate(() => document.getElementById("practiceTime")?.textContent ?? "");

const visibleIds = (frame: Frame, ids: readonly string[]): Promise<string[]> =>
  frame.evaluate(
    (wanted) => wanted.filter((id) => (document.getElementById(id)?.getClientRects().length ?? 0) > 0),
    [...ids]
  );

/**
 * 写真の置き場。環境変数 `NOVELAI_E2E_PHOTOS`（フォルダーの道）を付けたときだけ撮る。
 * 置く名前は `practiceKnock-お題の窓.png`・`-お題の窓-縛りが長い.png`・`-下の欄.png`・`-下の欄-時間切れ.png`
 */
const PHOTO_DIR = process.env.NOVELAI_E2E_PHOTOS;
/** 縛りの長いお題を探して引き直す回数（写真を撮るときだけ） */
const PHOTO_REDRAWS = 40;

const photo = async (page: Page, name: string): Promise<void> => {
  if (!PHOTO_DIR) return;
  await mkdir(PHOTO_DIR, { recursive: true });
  await page.screenshot({ path: path.join(PHOTO_DIR, `practiceKnock-${name}.png`) });
};

/** いま出ているお題の縛り（［このお題で始める］の下の行） */
const shownConstraints = async (page: Page): Promise<string> => {
  const row = page
    .locator(".quick-input-widget .quick-input-list .monaco-list-row", { hasText: "このお題で始める" })
    .first();
  return ((await row.textContent()) ?? "").trim().replace("このお題で始める", "").trim();
};

/** ［引き直す］を押し、別のお題に替わるまで待つ */
const redraw = async (page: Page, before: string): Promise<string> => {
  await pickQuickPickRow(page, "引き直す");
  await waitUntil(async () => {
    const now = await quickPickTitle(page);
    return now !== undefined && now.startsWith("お題：") && now !== before;
  }, "引き直すと別のお題になる");
  return quickPickTitleStartsWith(page, "お題：");
};

const practiceMarkdown = async (folder: string): Promise<string[]> =>
  (await readdir(folder).catch(() => [] as string[])).filter((name) => name.endsWith(".md")).sort();

test("型・時間・お題を選ぶと「修行」に1本でき、見出しの下から書いて、書き終えると記録に残る", async () => {
  await withVsCode(
    "千本ノックの1本",
    EPISODES,
    async ({ page, workFolder }) => {
      const folder = path.join(path.dirname(workFolder), PRACTICE_DIR);
      await pressWorkbenchKey(page, START_PRESS);
      await waitForQuickPick(page, "千本ノック");
      await pickQuickPickRow(page, "書き出し");
      const minutes = await waitForQuickPick(page, "千本ノック：書き出し");
      expect(minutes.map((row) => row.label).slice(0, 3)).toEqual(["5分", "10分", "15分"]);
      // 既定の10分が選ばれているので、Enter だけで決まる
      await page.keyboard.press("Enter");

      const first = await quickPickTitleStartsWith(page, "お題：");
      let title = await redraw(page, first);
      await photo(page, "お題の窓");
      for (let n = 0, longest = 0; PHOTO_DIR && n < PHOTO_REDRAWS; n += 1) {
        const length = (await shownConstraints(page)).length;
        if (length > longest) {
          longest = length;
          await photo(page, "お題の窓-縛りが長い");
        }
        title = await redraw(page, title);
      }
      const theme = title.slice("お題：".length);
      const constraints = await shownConstraints(page);
      expect(constraints).not.toBe("");
      await pickQuickPickRow(page, "このお題で始める");

      const frame = await frontFrameShowing(page, `【お題】${theme}`, "修行の1本が原稿エディターで開く", 30_000);
      await waitUntil(async () => /^残り (10:00|9:\d\d)$/.test(await practiceTime(frame)), "下の欄に残り時間が出る");
      expect(await visibleIds(frame, ["practiceDone", "prev", "next", "latest", "saveCheck"])).toEqual([
        "practiceDone",
        "saveCheck",
      ]);
      expect(await footText(frame, "counts")).toContain("このファイル 0字");

      // 開いたまま打つと、見出しの下（本文の欄）に入る
      await page.keyboard.insertText("鍵を拾った。");
      await waitUntil(async () => (await footText(frame, "counts")).includes("このファイル 6字"), "見出しを除いた字数が出る");
      await photo(page, "下の欄");

      await clearNotifications(page);
      await frame.locator("#practiceDone").click();
      await waitUntil(
        async () => (await notificationTexts(page)).some((text) => text.includes("1本目を書き終えました（時間内 6字・全部で 6字）")),
        "書き終えた知らせが出る"
      );
      // ほかの拡張機能（git など）の知らせは数えない
      expect((await notificationTexts(page)).filter((text) => text.includes("書き終えました"))).toHaveLength(1);
      expect(await visibleIds(frame, ["practice"])).toEqual([]);

      const [name] = await practiceMarkdown(folder);
      expect(name).toMatch(/^\d{4}-\d{2}-\d{2}_\d{4}_書き出し_.+\.md$/);
      const text = await readFileWhenPresent(path.join(folder, name));
      expect(text.replace(/\r\n/g, "\n").trimEnd()).toBe(
        [`【お題】${theme}`, "書き出し・10分", ...constraints.split("／"), "", "【本文】", "鍵を拾った。"].join("\n")
      );
      const record = await readJsonWhenPresent<{ entries: PracticeEntry[] }>(path.join(folder, PRACTICE_RECORD_FILE));
      expect(record.entries).toHaveLength(1);
      expect(record.entries[0]).toMatchObject({ fileName: name, theme, inTimeChars: 6, totalChars: 6 });
      expect(record.entries[0].finishedAt).not.toBeNull();

      await pressNoticeButton(page, "もう1本");
      await quickPickTitleStartsWith(page, "お題：");
      await page.keyboard.press("Escape");
      expect(await practiceMarkdown(folder)).toEqual([name]);

      // 書庫が git の置き場なので、作品の行は「［記録待ち1］…」で始まる（名前の頭では探せない）
      await showSidebar(page, path.basename(path.dirname(workFolder)));
      await waitUntil(
        async () => (await treeRowLabels(page)).some((label) => label.includes(E2E_WORK_TITLE)),
        "作品一覧に作品の行が出る"
      );
      expect((await treeRowLabels(page)).filter((label) => label.includes(PRACTICE_DIR))).toEqual([]);
    },
    LAUNCH
  );
});

test("時間が来ても下の欄の字が変わるだけで、窓も知らせも出ず、続けて書ける", async () => {
  await withVsCode(
    "千本ノックの時間切れ",
    EPISODES,
    async ({ page, workFolder }) => {
      const folder = path.join(path.dirname(workFolder), PRACTICE_DIR);
      await clearNotifications(page);
      await pressWorkbenchKey(page, SHORT_PRESS);
      await quickPickTitleStartsWith(page, "お題：");
      await pickQuickPickRow(page, "このお題で始める");
      const frame = await frontFrameShowing(page, "【お題】", "修行の1本が原稿エディターで開く", 30_000);
      await waitUntil(async () => (await practiceTime(frame)) !== "", "下の欄に時間が出る");
      await page.keyboard.insertText("四文字だ");

      await waitUntil(async () => (await practiceTime(frame)).startsWith("時間切れ +"), "時間切れに変わる", 40_000);
      await holdsFor(
        async () =>
          (await dialogText(page)) === undefined &&
          !(await notificationTexts(page)).some((text) => /時間|千本ノック|修行|書き終え/.test(text)),
        "時間が来ても、窓も知らせも出ない"
      );
      await page.keyboard.insertText("まだ書ける");
      await waitUntil(async () => (await footText(frame, "counts")).includes("このファイル 9字"), "続けて書ける");
      await photo(page, "下の欄-時間切れ");

      await frame.locator("#practiceDone").click();
      await waitUntil(
        async () => (await notificationTexts(page)).some((text) => text.includes("時間内 4字・全部で 9字")),
        "時間内の字数と全部の字数が分かれて出る"
      );
      const record = await readJsonWhenPresent<{ entries: PracticeEntry[] }>(path.join(folder, PRACTICE_RECORD_FILE));
      expect(record.entries[0]).toMatchObject({ inTimeChars: 4, totalChars: 9 });
    },
    LAUNCH
  );
});
