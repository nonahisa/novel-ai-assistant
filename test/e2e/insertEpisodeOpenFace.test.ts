/**
 * 話を開いたまま、その前に新しい話を挿入しても、開いていた画面は新しい話数のファイルへ付いて行く
 * （受付 T0107。設計書6.67.2）。
 *
 * 挿入のあと、元の名前の場所には新しい話が来る。元の名前の画面が残っていると、そこで打って保存したときに、
 * 前の名前のファイルがまたできる（または、新しい話の中身が前の話の本文に替わる）。話数の付け替えは面を閉じない
 * （`closeRenamedManuscript` を通らない）ので、VS Code がタブを移すことに頼っている。単体テストでは写せない。
 *
 * 原稿エディターと、VS Code の標準の文字の画面の両方で見る。標準の文字の画面は、名前が変わると VS Code が
 * ファイルの種類の割り当ての画面（原稿エディター）で開き直すので、そちらの試験では割り当てを外して起こす。
 * 題の無い名前（`002.txt`）は、別の話が空けた名前へ移るので、別に見る。話の名前を変える道（標準の文字の画面）と、付け替えの
 * 途中で一覧の古い行を押した場合（新しい名前の話が開く）も見る。AI・GitHub は呼ばない。
 */
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { composeText, frameLayer, frontFrameShowing, manuscriptFrames, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { answerInput, waitForQuickInput } from "./support/quickInput";
import { collapseSidebarPane, expandTreeRow, showSidebar, SIDEBAR_LAUNCH, treeContextMenu, treeRow, waitTreeSettled } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import type { Frame } from "playwright-core";
import {
  activateTab,
  activeTabNames,
  dialogText,
  editorGroupTabs,
  focusTextEditor,
  notificationTexts,
  pressDialogButton,
  pickQuickPickRow,
  pressWorkbenchKey,
  quickOpen,
  quickPickRows,
  readTabState,
  tabIsDirty,
  tabNamesInclude,
  textEditorVisibleText,
} from "./support/workbenchDom";

const EPISODES = [
  { name: "第1話_はじまり.txt", text: "一話の本文。\n" },
  { name: "第2話_つづき.txt", text: "二話の本文。\n" },
  { name: "第3話_山場.txt", text: "三話の本文。\n" },
];
const OLD_NAME = "第2話_つづき.txt";
const NEW_NAME = "第3話_つづき.txt";
const UNKNOWN_NAME = "第9話_無い話.txt";
const MARKER = "二話の本文。";
const TYPED = "あとから足した字";

const REOPEN_PRESS = "Control+Alt+Shift+F7";
const LAUNCH = {
  ...SIDEBAR_LAUNCH,
  keybindings: [...SIDEBAR_LAUNCH.keybindings, { key: "ctrl+alt+shift+f7", command: "workbench.action.reopenWithEditor" }],
};

/** ファイルの種類の割り当てを外す。VS Code は名前の変わったタブを割り当ての画面で開き直すので、外さないと文字の画面のまま見られない */
const AS_TEXT_LAUNCH = { ...LAUNCH, settings: { ...SIDEBAR_LAUNCH.settings, "workbench.editorAssociations": {} } };

const names = async (session: E2ESession): Promise<string[]> =>
  (await readdir(session.manuscriptFolder)).filter((name) => name.endsWith(".txt")).sort();
const textOf = (session: E2ESession, name: string): Promise<string> =>
  readFile(path.join(session.manuscriptFolder, name), "utf8").catch(() => "");

/** 第2話の前に「割り込み」を挿入し、ファイルがそろうまで待つ */
async function insertBeforeSecond(session: E2ESession, onRenaming?: () => Promise<void>): Promise<void> {
  const { page } = session;
  await showSidebar(page, E2E_WORK_TITLE);
  await collapseSidebarPane(page, "AIに相談");
  await expandTreeRow(page, E2E_WORK_TITLE);
  await waitTreeSettled(page);
  await treeContextMenu(page, "第2話", "この話の前に挿入");
  await waitForQuickInput(page, "この話の前に挿入", 30_000);
  await answerInput(page, "割り込み");
  await waitUntil(async () => ((await dialogText(page)) ?? "").includes("話数を付け替えます"), "付け替えの確認の窓が出る", 20_000);
  await pressDialogButton(page, "付け替える");
  await onRenaming?.();
  await waitUntil(async () => (await names(session)).join() === ["第1話_はじまり.txt", "第2話_割り込み.txt", NEW_NAME, "第4話_山場.txt"].sort().join(), "付け替えと新しい話がそろう", 20_000);
}

/** 前に出ている `marker` の画面の、末尾に `typed` を打って保存する（原稿エディターでも、標準の文字の画面でも） */
async function typeIn(session: E2ESession, name: string, marker: string, typed: string): Promise<void> {
  const { page } = session;
  await activateTab(page, name);
  let frame: Frame | undefined;
  let asText = false;
  const look = async (): Promise<boolean> => {
    asText = (await textEditorVisibleText(page)).includes(marker);
    frame = undefined;
    for (const one of await manuscriptFrames(page)) {
      if (!(await composeText(one).catch(() => "")).includes(marker)) continue;
      if ((await frameLayer(page, one).catch(() => undefined))?.inFront) frame = one;
    }
    return asText || frame !== undefined;
  };
  await waitUntil(look, `「${name}」の画面に本文が出る`, 30_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（タブ：${JSON.stringify(await readTabState(page))}）`);
  });
  console.log(`T0107：「${name}」は${asText ? "標準の文字の画面" : "原稿エディター"}で出ている`);
  if (frame) await placeCaretAfter(frame, marker);
  else {
    await focusTextEditor(page);
    await page.keyboard.press("ControlOrMeta+End");
  }
  await page.keyboard.insertText(typed);
  await waitUntil(() => tabIsDirty(page, name), "未保存の印が付く");
  await page.keyboard.press("ControlOrMeta+KeyS");
}

/** 新しい話が前に出て、古い名前のタブが無くなるまで待つ（出る前に別のタブを押すと、あとから前を奪われる） */
async function waitInsertedInFront(session: E2ESession): Promise<void> {
  const { page } = session;
  const all = async (): Promise<string[]> => (await editorGroupTabs(page)).flat();
  await waitUntil(async () => tabNamesInclude(await activeTabNames(page), "第2話_割り込み.txt"), "挿入した話が前に出る", 30_000);
  await waitUntil(async () => tabNamesInclude(await all(), NEW_NAME), "開いていたタブが新しい名前になる", 15_000);
  expect(tabNamesInclude(await all(), OLD_NAME), `前の名前のタブが残った：${(await all()).join(" / ")}`).toBe(false);
}

/** 打って保存したあと、字は新しい名前のファイルだけに入り、前の名前のファイルはできない */
async function expectOnlyMoved(session: E2ESession): Promise<void> {
  await waitUntil(async () => (await textOf(session, NEW_NAME)).includes(TYPED), "打った字が、新しい話数のファイルに入る", 15_000);
  await holdsFor(async () => !(await names(session)).includes(OLD_NAME), "前の名前のファイルができないまま", 3_000);
  expect(await textOf(session, "第2話_割り込み.txt")).not.toContain("二話");
  expect(await names(session)).toHaveLength(4);
}

test("原稿エディターで開いている話の前に挿入すると、画面は新しい話数へ付いて行き、打った字もそこへ入る", async () => {
  await withVsCode(
    "挿入と開いている原稿エディター",
    EPISODES,
    async (session) => {
      const { page } = session;
      await openEpisode(page, OLD_NAME, MARKER);
      await insertBeforeSecond(session);
      await waitInsertedInFront(session);
      await typeIn(session, NEW_NAME, MARKER, TYPED);
      await expectOnlyMoved(session);
    },
    LAUNCH
  );
}, 180_000);

test("標準の文字の画面で開いている話の前に挿入しても、打った字は新しい話数のファイルへ入る", async () => {
  await withVsCode(
    "挿入と開いている文字の画面",
    EPISODES,
    async (session) => {
      const { page } = session;
      await quickOpen(page, OLD_NAME);
      await waitUntil(async () => (await textEditorVisibleText(page)).includes(MARKER), "文字の画面に替わる", 15_000);
      await insertBeforeSecond(session);
      await waitInsertedInFront(session);
      await typeIn(session, NEW_NAME, MARKER, TYPED);
      await expectOnlyMoved(session);
    },
    AS_TEXT_LAUNCH
  );
}, 180_000);

test("標準の文字の画面で開いている話の名前を変えても、打った字は新しい名前のファイルへ入る", async () => {
  const from = "第1話_旧題.txt";
  const to = "第1話_はじまり.txt";
  await withVsCode(
    "名前変更と開いている文字の画面",
    [{ name: from, text: "【タイトル】\nはじまり\n\n【本文】\n　朝の駅は静かだった。\n" }],
    async (session) => {
      const { page } = session;
      await quickOpen(page, from);
      await waitUntil(async () => (await textEditorVisibleText(page)).includes("朝の駅"), "文字の画面に替わる", 15_000);
      await showSidebar(page, E2E_WORK_TITLE);
      await collapseSidebarPane(page, "AIに相談");
      await expandTreeRow(page, E2E_WORK_TITLE);
      await waitTreeSettled(page);
      await treeContextMenu(page, "第1話", "ファイル名にサブタイトル付与");
      await waitUntil(async () => ((await dialogText(page)) ?? "").includes("ファイル名を変えます"), "名前を変える確認の窓が出る", 20_000);
      await pressDialogButton(page, "変える");
      await waitUntil(async () => (await names(session)).join() === to, "名前が変わる", 20_000);
      await waitUntil(async () => tabNamesInclude((await editorGroupTabs(page)).flat(), to), "開いていたタブが新しい名前になる", 15_000);

      await typeIn(session, to, "朝の駅は静かだった", TYPED);
      await waitUntil(async () => (await textOf(session, to)).includes(TYPED), "打った字が、新しい名前のファイルに入る", 15_000);
      await holdsFor(async () => (await names(session)).join() === to, "前の名前のファイルができないまま", 3_000);
    },
    AS_TEXT_LAUNCH
  );
}, 180_000);

test("付け替えのあとに前の名前の行で開くと、新しい名前の話が開く。分からない名前は知らせて、空のタブを残さない", async () => {
  await withVsCode(
    "付け替えの途中で古い行を押す",
    EPISODES,
    async (session) => {
      const { page } = session;
      let seen = 0;
      await insertBeforeSecond(session, async () => {
        // 一覧が読み直されるまで、古い名前の行を続けて押す
        for (let i = 0; i < 15; i++) {
          await treeRow(page, "第2話_つづき").first().click({ timeout: 200 }).catch(() => undefined);
          if (tabNamesInclude((await editorGroupTabs(page)).flat(), OLD_NAME)) seen++;
          await page.waitForTimeout(30);
        }
      });
      /*
        一覧を押すのは間に合わないことがある（ノートPCで 0/15）。一覧の行が持つのと同じ命令を、古い名前で必ず1回走らせる。
        フォルダーの場所は起動するまで決まらないので、キーの割り当てをここで足す（VS Code は書き換えを読み直す）
      */
      const keys = path.join(session.root, "user-data", "User", "keybindings.json");
      const bound = JSON.parse(await readFile(keys, "utf8")) as unknown[];
      const uriOf = (name: string) => ({ $mid: 1, scheme: "file", path: decodeURIComponent(pathToFileURL(path.join(session.manuscriptFolder, name)).pathname) });
      const open = (key: string, name: string) => ({ key, command: "novelai.openEpisode", args: uriOf(name) });
      await writeFile(keys, JSON.stringify([...bound, open("ctrl+alt+shift+f5", OLD_NAME), open("ctrl+alt+shift+f4", UNKNOWN_NAME)]), "utf8");
      await page.waitForTimeout(2_000);
      await waitUntil(async () => tabNamesInclude(await activeTabNames(page), "第2話_割り込み.txt"), "挿入した話が前に出る", 30_000);
      await pressWorkbenchKey(page, "Control+Alt+Shift+F5");
      await frontFrameShowing(page, MARKER, "新しい名前の話が前に出る", 20_000);
      expect(tabNamesInclude(await activeTabNames(page), NEW_NAME), "前に出たのは新しい名前のタブ").toBe(true);

      await pressWorkbenchKey(page, "Control+Alt+Shift+F4");
      await waitUntil(
        async () => (await notificationTexts(page)).some((text) => text.includes(UNKNOWN_NAME) && text.includes("見つかりません")),
        "分からない名前は、見つからないと知らせる",
        15_000
      );
      await page.waitForTimeout(2_000);
      const tabs = (await editorGroupTabs(page)).flat();
      console.log(`T0107：一覧の古い行を押して古い名前のタブが見えた回数 ${seen}/15、終わりのタブ ${tabs.join(" / ")}`);
      // 保存の守りはここでは見ていない（打っていない）。下の「前の名前のファイルが外から戻って、また消えた」の2件で見る
      expect(tabNamesInclude(tabs, OLD_NAME), "前の名前の空のタブが残った").toBe(false);
      expect(tabNamesInclude(tabs, UNKNOWN_NAME), "分からない名前の空のタブが残った").toBe(false);
      await holdsFor(async () => !(await names(session)).includes(OLD_NAME), `前の名前のファイルができないまま（タブ：${tabs.join(" / ")}）`, 4_000);
      expect(await names(session)).toHaveLength(4);
    },
    LAUNCH
  );
}, 180_000);

/*
  前の名前の画面から保存する場面（`features/movedManuscripts.ts`）。保存は止めず、どちらに入ったかを知らせる。製品が名前を変えただけでは、前の名前の書ける画面は残らなかった
  （上の4件）。**前の名前のファイルが外から一度戻り（同期など）、開いて打っている間にまた消えた**ときは、VS Code が
  消えたファイルのタブを閉じないので、前の名前の画面が未保存の字を抱えて残る
*/
const RETURNED = "外から戻った本文。";
/** 2つになったことと、どちらに入ったかの知らせが出ているか */
const toldWhere = async (page: E2ESession["page"]): Promise<boolean> =>
  (await notificationTexts(page)).some(
    (text) => text.includes(`前の名前の「${OLD_NAME}」に入りました`) && text.includes("同じ話が2つのファイルにあります") && text.includes(NEW_NAME)
  );
/** 前の名前のファイルを外から戻し、開いて打ち、外から消す。前の名前の画面が未保存で残った所まで */
async function typeInReturnedThenRemoved(session: E2ESession, open: () => Promise<void>): Promise<void> {
  const { page } = session;
  const old = path.join(session.manuscriptFolder, OLD_NAME);
  await insertBeforeSecond(session);
  await waitUntil(async () => tabNamesInclude(await activeTabNames(page), "第2話_割り込み.txt"), "挿入した話が前に出る", 30_000);
  await writeFile(old, `${RETURNED}\n`, "utf8");
  await open();
  await waitUntil(() => tabIsDirty(page, OLD_NAME), "未保存の印が付く", 15_000);
  await rm(old);
  // 消えたことが VS Code に届くのを待つ。タブが残らなければ、守りの働く場面になっていない
  await page.waitForTimeout(4_000);
  expect(tabNamesInclude(await activeTabNames(page), OLD_NAME), "前の名前の画面が残っていない（守りを確かめられない）").toBe(true);
  expect(await tabIsDirty(page, OLD_NAME), "未保存の字が残っていない（守りを確かめられない）").toBe(true);
}

test("前の名前のファイルが外から戻って、また消えた：原稿エディターの Ctrl+S は保存でき、どちらに入ったかを知らせる", async () => {
  await withVsCode(
    "前の名前の原稿エディターから保存する",
    EPISODES,
    async (session) => {
      const { page } = session;
      let frame: Frame | undefined;
      await typeInReturnedThenRemoved(session, async () => {
        frame = await openEpisode(page, OLD_NAME, RETURNED);
        await placeCaretAfter(frame, RETURNED);
        await page.keyboard.insertText(TYPED);
      });
      const before = await textOf(session, NEW_NAME);
      await placeCaretAfter(frame!, TYPED);
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitUntil(async () => (await textOf(session, OLD_NAME)).includes(TYPED), "打った字がファイルに入る", 15_000);
      await waitUntil(() => toldWhere(page), "どちらに入ったかを知らせる", 15_000);
      await holdsFor(async () => !(await frame!.locator("#saveFail").isVisible()), "保存できているのに「保存できませんでした」と出た", 4_000);
      expect(await tabIsDirty(page, OLD_NAME), "未保存の印が残った").toBe(false);
      expect(await composeText(frame!), "打った字が画面に残る").toContain(TYPED);
      expect(await textOf(session, NEW_NAME), "新しい名前のほうは変わらない").toBe(before);
      console.log("T0107：前の名前の原稿エディターから保存し、知らせが出た");
    },
    LAUNCH
  );
}, 180_000);

test("前の名前のファイルが外から戻って、また消えた：標準の文字の画面でも、2つになったと知らせて、どちらも消さない", async () => {
  await withVsCode(
    "前の名前へ保存されたら知らせる",
    EPISODES,
    async (session) => {
      const { page } = session;
      await typeInReturnedThenRemoved(session, async () => {
        await quickOpen(page, OLD_NAME);
        await waitUntil(async () => (await textEditorVisibleText(page)).includes(RETURNED), "文字の画面に本文が出る", 15_000);
        await focusTextEditor(page);
        await page.keyboard.press("ControlOrMeta+Home");
        await page.keyboard.insertText(TYPED);
      });
      const before = await textOf(session, NEW_NAME);
      await focusTextEditor(page);
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitUntil(async () => (await textOf(session, OLD_NAME)).includes(TYPED), "打った字がファイルに入る", 15_000);
      await waitUntil(() => toldWhere(page), "2つになったことを知らせる", 15_000);
      expect(await textOf(session, NEW_NAME), "新しい名前のほうは変わらない").toBe(before);
      console.log("T0107：前の名前の文字の画面から保存し、知らせが出た");
    },
    AS_TEXT_LAUNCH
  );
}, 180_000);

test("題の無い名前の2話を開いたまま挿入しても、字はそれぞれの話に入り、作品の開く画面は替わらない", async () => {
  const two = "二話の本文。";
  const three = "三話の本文。";
  await withVsCode(
    "題の無い名前の付け替え",
    [
      { name: "001.txt", text: "一話の本文。\n" },
      { name: "002.txt", text: `${two}\n` },
      { name: "003.txt", text: `${three}\n` },
    ],
    async (session) => {
      const { page } = session;
      const face = async (): Promise<string | undefined> =>
        (JSON.parse(await readFile(path.join(session.workFolder, ".aiwriter", "config.json"), "utf8")) as { manuscriptFace?: { face?: string } })
          .manuscriptFace?.face;
      await openEpisode(page, "003.txt", three);
      await pressWorkbenchKey(page, REOPEN_PRESS);
      await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label.includes("原稿（縦書）")), "「原稿（縦書）」が並ぶ");
      await pickQuickPickRow(page, "原稿（縦書）");
      await waitUntil(async () => (await face()) === "vertical", "作品に縦書を記録する", 15_000);
      // クイックオープンは VS Code の割り当て（横書の入口）で開くので、2話の入口が分かれる
      await openEpisode(page, "002.txt", two);

      await showSidebar(page, E2E_WORK_TITLE);
      await collapseSidebarPane(page, "AIに相談");
      await expandTreeRow(page, E2E_WORK_TITLE);
      await waitTreeSettled(page);
      await treeContextMenu(page, "第2話", "この話の前に挿入");
      await waitForQuickInput(page, "この話の前に挿入", 30_000);
      await answerInput(page, "割り込み");
      await waitUntil(async () => ((await dialogText(page)) ?? "").includes("話数を付け替えます"), "付け替えの確認の窓が出る", 20_000);
      await pressDialogButton(page, "付け替える");
      await waitUntil(async () => (await names(session)).length === 4 && (await textOf(session, "004.txt")).includes(three), "付け替えと新しい話がそろう", 20_000);
      const added = (await names(session)).find((name) => !["001.txt", "003.txt", "004.txt"].includes(name)) ?? "";
      await waitUntil(async () => tabNamesInclude(await activeTabNames(page), added), `挿入した話「${added}」が前に出る`, 30_000);

      await typeIn(session, "003.txt", two, "二話に足した字");
      await typeIn(session, "004.txt", three, "三話に足した字");
      await waitUntil(async () => (await textOf(session, "004.txt")).includes("三話に足した字"), "三話の字が 004.txt に入る", 15_000);
      const [third, fourth] = [await textOf(session, "003.txt"), await textOf(session, "004.txt")];
      expect(third).toContain("二話に足した字");
      expect(third).not.toContain("三話");
      expect(fourth).not.toContain("二話");
      expect(await textOf(session, added)).not.toMatch(/[二三]話/u);
      expect(await names(session)).toHaveLength(4);
      expect(await face(), "話を移しただけで、作品の開く画面が替わった").toBe("vertical");
    },
    LAUNCH
  );
}, 240_000);
