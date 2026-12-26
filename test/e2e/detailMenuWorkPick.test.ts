/**
 * 詳細メニューの操作は、作品を訊かずに「選んだ作品」で動く（画面の自動テスト、設計書6.124.5・6.104・6.113）。
 *
 * 簡単ステップメニュー・詳細メニュー・作品一覧・相談は、同じ1つの選んだ作品を読む。詳細メニューは見出しの右に
 * その作品名を出し、そこで動く（作者の決定 2026-12-25）。作品を2つ（作品A＝画面テストの作品、作品B）置いて見張ること：
 *
 * 1. 「執筆データ」→「執筆統計」が、見出しの右に出ている作品で訊かずに開く。作品が替わるのは、別の作品の話を開いたとき・
 *    作品一覧で作品を選んだとき・見出しの［作品選択］で選んだとき。原稿へ戻っただけ・作品一覧の右クリックでは替わらない
 *    （右クリックの「執筆統計」は、右クリックした作品で開く）
 * 2. 作品を選んでいないとき（見出しは「作品未選択」）だけ、作品を選ぶ窓が出る。書いている原稿の作品が
 *    「いま書いている原稿」として先頭に来て、原稿を閉じると登録した順に戻る（作者の判断 2026-11-02）。窓で
 *    選ぶと、それがいまの作品になり、次からは訊かれない
 * 3. 相談の答えが**簡単ステップメニューに無い**項目（「人物相関図」）を光らせると、光った行は訊かずに選んだ作品で開く。
 *    光らせたあとで作品を選び直せば、コマンドパレットからでも詳細メニューの行からでも、選び直した作品で開く
 *    （作者の判断 2026-11-01）
 * 4. 簡単ステップメニューの「AIに相談（大きく開く）」を押すと、大きい相談の画面が選んだ作品で開く
 *
 * 選ぶ窓の2番目に来る「作品一覧で選んでいる作品」は見ない。作品一覧で選ぶとそれが選んだ作品になり、窓そのものが
 * 出ないため（並べ方は単体テスト `likelyWorkOrder` が見ている）。
 *
 * **本物の AI は呼ばない。** 偽の Ollama が「人物相関図」を名指しした答えを返す。実機の AI が項目を
 * 名指しするかは作者の手に残す。
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Locator, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { SEARCH_TERMS_SYSTEM_PROMPT } from "../../src/prompts/searchTerms";
import { chatAnswer, SEARCH_TERMS_ANSWER } from "./support/chatAnswerButtons";
import { sendChatQuestion } from "./support/chatInput";
import { describeFakeRequests, fakeOllamaLaunch, passLocalAiGate, startFakeOllama, type FakeOllama, type FakeOllamaRequest } from "./support/fakeOllama";
import { openEpisode } from "./support/manuscriptFrame";
import { runCommand } from "./support/quickInput";
import { CHOOSE_WORK_TITLE, chooseWorkByCommand, chooseWorkFromStepMenu, detailHeaderText, sidebarPane, waitDetailHeader } from "./support/selectedWork";
import { SIDEBAR_LAUNCH, collapseSidebarPane, showSidebar, treeContextMenu, treeRow } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  activateTab,
  activeTabNames,
  clearNotifications,
  editorGroupTabs,
  notificationTexts,
  pickQuickPickRow,
  pressWorkbenchKey,
  quickInputWaitContext,
  quickPickRows,
  quickPickTitle,
  tabNamesInclude,
  waitForQuickPick,
} from "./support/workbenchDom";

const OTHER_TITLE = "作品B";
const OTHER_EPISODE = "001_別の作品.txt";
const OTHER_TEXT = "　別の作品の本文。灯台の明かりが揺れた。\n";
const REGISTER_OTHER_KEY = "ctrl+alt+shift+b";
const REGISTER_OTHER_PRESS = "Control+Alt+Shift+KeyB";
const OPEN_LARGE_KEY = "ctrl+alt+shift+h";
const OPEN_LARGE_PRESS = "Control+Alt+Shift+KeyH";

/** 選ぶ画面の題（`resolveWork` の既定。執筆統計も人物相関図も題を渡さない） */
const PICK_TITLE = "作品を選択";

let fake: FakeOllama;

const QUESTION = "人物の関係を図で見たいのですが、どこから？";
const REPLY = "偽のAIの答えです：「人物相関図」で、人物どうしの関係を図で見られます。";

function isSearchTermsRequest(request: FakeOllamaRequest): boolean {
  return request.system.includes(SEARCH_TERMS_SYSTEM_PROMPT.split("\n")[0]) || request.user.startsWith("次の質問に合う場面を");
}

beforeAll(async () => {
  fake = await startFakeOllama((request) => {
    if (isSearchTermsRequest(request)) return SEARCH_TERMS_ANSWER;
    if (request.user.includes(QUESTION)) return chatAnswer({ reply: REPLY });
    return "{}";
  });
});
afterAll(async () => {
  await fake.close();
});

/** 作品B（画面テストの作品と同じ書庫の中）を起こしたあとで登録するキーと、相談を大きく開くキー */
function launchOptions(): LaunchOptions {
  const registerOther: Record<string, unknown> = { key: REGISTER_OTHER_KEY, command: "novelai.addWork", args: { folderPath: "", title: OTHER_TITLE } };
  return fakeOllamaLaunch(fake, {
    settings: SIDEBAR_LAUNCH.settings,
    keybindings: [...SIDEBAR_LAUNCH.keybindings, registerOther, { key: OPEN_LARGE_KEY, command: "novelai.openChatPanel" }],
    prepareWork: async ({ workFolder }) => {
      const otherFolder = path.join(path.dirname(workFolder), OTHER_TITLE);
      await mkdir(path.join(otherFolder, "本文"), { recursive: true });
      await writeFile(path.join(otherFolder, "本文", OTHER_EPISODE), OTHER_TEXT, "utf8");
      registerOther.args = { folderPath: otherFolder, title: OTHER_TITLE };
    },
  });
}

async function registerOtherWork(page: Page): Promise<void> {
  // 原稿エディターを開いたあとでも届くよう、焦点を本体へ戻してから押す
  await pressWorkbenchKey(page, REGISTER_OTHER_PRESS);
  await waitUntil(async () => (await page.locator(".notification-toast", { hasText: "登録" }).count()) > 0, "作品Bを登録した知らせが出る", 30_000);
  await clearNotifications(page);
  await showSidebar(page, E2E_WORK_TITLE);
  await waitUntil(async () => (await treeRow(page, OTHER_TITLE).count()) > 0, "作品一覧に作品Bの行が出る", 15_000);
}

/** 詳細メニューの区画 */
function detailPane(page: Page): Locator {
  return sidebarPane(page, "詳細メニュー");
}

/**
 * 詳細メニューの区画の中で、名前（aria-label）が `head` で始まる行を、描かれるまで区画を下へ送って探す。
 * **簡単ステップメニューにも同じ名前の行がある**（執筆統計）ので、区画の中だけで探す
 */
async function detailRow(page: Page, head: string): Promise<Locator> {
  const pane = detailPane(page);
  const row = pane.locator(`.monaco-list-row[aria-label^="${head}"]`).first();
  for (let attempt = 0; attempt < 30 && (await row.count()) === 0; attempt++) {
    const box = await pane.locator(".pane-body").first().boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.75);
      await page.mouse.wheel(0, 120);
    }
    await page.waitForTimeout(150);
  }
  if ((await row.count()) === 0) {
    const labels = await pane.locator(".monaco-list-row").evaluateAll((rows) => rows.map((node) => node.getAttribute("aria-label") ?? ""));
    throw new Error(`詳細メニューに「${head}」の行が見つかりません（いまの行：${labels.join(" / ")}）`);
  }
  await row.scrollIntoViewIfNeeded();
  return row;
}

/** 詳細メニューの段を開く（開いていれば何もしない） */
async function expandDetailGroup(page: Page, head: string): Promise<void> {
  const row = await detailRow(page, head);
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await waitUntil(async () => (await row.getAttribute("aria-expanded")) === "true", `詳細メニューの「${head}」が開く`, 10_000);
}

/** いま作品を訊かれているか（作品を選ぶ窓が出ているか）を添えて、`tab` が前に出るまで待つ */
async function waitActiveTab(page: Page, tab: string, when: string): Promise<void> {
  await waitUntil(
    async () => tabNamesInclude(await activeTabNames(page), tab) || (await quickPickTitle(page)) !== undefined,
    `${when}、「${tab}」が前に出る`,
    20_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（タブ：${JSON.stringify(await editorGroupTabs(page))}／知らせ：${JSON.stringify(await notificationTexts(page))}）${await quickInputWaitContext(page)}`);
  });
  expect(await quickPickTitle(page), `${when}、訊かずに動くはずなのに選ぶ画面が出ました（行：${JSON.stringify(await quickPickRows(page))}）`).toBeUndefined();
}

/** 詳細メニューの行を押す */
async function pressDetail(page: Page, head: string): Promise<void> {
  await (await detailRow(page, head)).click();
}

/* ── 1. 詳細メニューは訊かずに、見出しの右に出ている作品で動く ── */

test("詳細メニューの「執筆統計」は作品を訊かずに、見出しの右に出ている作品で開く（原稿を開く・作品一覧で選ぶ・見出しの［作品選択］で替わり、原稿へ戻っただけ・右クリックでは替わらない）", async () => {
  await withVsCode(
    "詳細メニューの選んだ作品",
    [{ name: "001_港.txt", text: "　港の娘は朝早く起きた。\n" }],
    async (session) => {
      const { page } = session;
      const statsA = `執筆統計: ${E2E_WORK_TITLE}`;
      const statsB = `執筆統計: ${OTHER_TITLE}`;
      await registerOtherWork(page);
      await chooseWorkByCommand(page, E2E_WORK_TITLE);

      // 別の作品（作品B）の話を開くと、選んだ作品も作品Bになる
      await openEpisode(page, OTHER_EPISODE, "灯台の明かり");
      await showSidebar(page, E2E_WORK_TITLE);
      await waitDetailHeader(page, OTHER_TITLE, "作品Bの話を開くと");
      // 木の区画を高くする（横の相談と簡単ステップメニューを畳む）
      await collapseSidebarPane(page, "AIに相談");
      await collapseSidebarPane(page, "簡単ステップメニュー");
      await expandDetailGroup(page, "執筆データ");
      await pressDetail(page, "執筆統計");
      await waitActiveTab(page, statsB, "作品Bの話を開いてから押すと");

      // 作品一覧で作品Aを選ぶと、作品Bの原稿を開いたままでも作品Aで動く
      await treeRow(page, E2E_WORK_TITLE).click();
      await waitDetailHeader(page, E2E_WORK_TITLE, "作品一覧で作品Aを選ぶと");
      expect(tabNamesInclude((await editorGroupTabs(page)).flat(), OTHER_EPISODE), `作品Bの原稿のタブがありません：${JSON.stringify(await editorGroupTabs(page))}`).toBe(true);
      await pressDetail(page, "執筆統計");
      await waitActiveTab(page, statsA, "作品一覧で作品Aを選んでから押すと");

      // 作品Bの原稿へ戻っただけでは、選び直した作品Aから替わらない
      await activateTab(page, OTHER_EPISODE);
      await holdsFor(async () => (await detailHeaderText(page)).includes(`${E2E_WORK_TITLE}　v`), "作品Bの原稿へ戻っただけなのに、見出しの作品Aが替わらない", 3_000);

      // 見出しの［作品選択］で作品Bへ選び直す
      const header = page.locator(".pane-header", { hasText: "詳細メニュー" }).first();
      await header.hover();
      await header.locator(`.action-label[aria-label="${CHOOSE_WORK_TITLE}"]`).first().click();
      await waitForQuickPick(page, CHOOSE_WORK_TITLE);
      await pickQuickPickRow(page, OTHER_TITLE);
      await waitDetailHeader(page, OTHER_TITLE, "見出しの［作品選択］で作品Bを選ぶと");
      await pressDetail(page, "執筆統計");
      await waitActiveTab(page, statsB, "見出しの［作品選択］で作品Bを選んでから押すと");

      // 作品一覧の作品Aの右クリックからは、訊かれずに作品Aで開き、選んだ作品は作品Bのまま
      await treeContextMenu(page, E2E_WORK_TITLE, "執筆統計");
      await waitActiveTab(page, statsA, "作品Aの右クリックから押すと");
      await holdsFor(async () => (await detailHeaderText(page)).includes(`${OTHER_TITLE}　v`), "右クリックしただけなのに、選んだ作品（作品B）が替わらない", 2_000);
    },
    launchOptions()
  );
}, 300_000);

/* ── 2. 作品を選んでいないときだけ訊く ── */

test("作品を選んでいないときは、詳細メニューの「執筆統計」で作品を選ぶ窓が出て、書いている原稿の作品Bが「いま書いている原稿」として先頭に来る（原稿を閉じると登録した順に戻る）。窓で選ぶとそれがいまの作品になり、次からは訊かれない", async () => {
  await withVsCode(
    "作品を選んでいないときの詳細メニュー",
    [{ name: "001_港.txt", text: "　港の娘は朝早く起きた。\n" }],
    async (session) => {
      const { page } = session;
      /*
        原稿を開くとその作品が選ばれるので、「選んでいないのに原稿が前に出ている」のは、
        登録していない作品の原稿を開いたまま、その作品を登録したとき
      */
      await openEpisode(page, OTHER_EPISODE, "灯台の明かり");
      await registerOtherWork(page);
      await waitDetailHeader(page, "作品未選択", "作品を選ばないまま2つめの作品を登録すると");
      await collapseSidebarPane(page, "AIに相談");
      await collapseSidebarPane(page, "簡単ステップメニュー");
      await expandDetailGroup(page, "執筆データ");

      await pressDetail(page, "執筆統計");
      const rows = await waitForQuickPick(page, PICK_TITLE, 20_000);
      expect(rows[0]?.label, `先頭の行：${JSON.stringify(rows)}`).toBe(OTHER_TITLE);
      expect(rows[0]?.description, `先頭の行の説明：${JSON.stringify(rows)}`).toMatch(/^いま書いている原稿/);
      expect(rows[1]?.label, `2番目の行：${JSON.stringify(rows)}`).toBe(E2E_WORK_TITLE);
      await page.keyboard.press("Escape");
      await waitUntil(async () => (await quickPickTitle(page)) === undefined, "選ぶ画面が閉じる", 5_000);
      expect(await detailHeaderText(page), "取りやめたのに作品が選ばれました").toContain("作品未選択");

      /* ── 対照：原稿を閉じて押し直すと、登録した順（作品Aが先頭）で、理由は付かない ── */
      await pressWorkbenchKey(page, "ControlOrMeta+KeyW");
      await waitUntil(async () => !tabNamesInclude((await editorGroupTabs(page)).flat(), OTHER_EPISODE), "作品Bの原稿のタブが閉じる", 10_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（タブ：${JSON.stringify(await editorGroupTabs(page))}）`);
      });
      await pressDetail(page, "執筆統計");
      const again = await waitForQuickPick(page, PICK_TITLE, 20_000);
      expect(again[0]?.label, `原稿を閉じたあとの先頭の行：${JSON.stringify(again)}`).toBe(E2E_WORK_TITLE);
      expect(JSON.stringify(again), "原稿を閉じたのに「いま書いている原稿」の行があります").not.toContain("いま書いている原稿");

      /* ── 窓で選ぶと、それがいまの作品になり、次からは訊かれない ── */
      await pickQuickPickRow(page, OTHER_TITLE);
      const statsB = `執筆統計: ${OTHER_TITLE}`;
      await waitActiveTab(page, statsB, "選ぶ窓で作品Bを選ぶと");
      await waitDetailHeader(page, OTHER_TITLE, "選ぶ窓で作品Bを選ぶと");
      await pressWorkbenchKey(page, "ControlOrMeta+KeyW");
      await waitUntil(async () => !tabNamesInclude((await editorGroupTabs(page)).flat(), statsB), "作品Bの執筆統計のタブが閉じる", 10_000);
      await pressDetail(page, "執筆統計");
      await waitActiveTab(page, statsB, "選んだあとにもう一度押すと");
    },
    launchOptions()
  );
}, 300_000);

/* ── 3. 相談で光らせた、詳細メニューだけの項目 ── */

/** 大きい相談画面の面 */
async function largeChatFrame(page: Page): Promise<Frame | undefined> {
  for (const frame of page.frames()) {
    const large = await frame
      .evaluate(() => document.getElementById("context-what") !== null && document.getElementById("to-sub") !== null)
      .catch(() => false);
    if (large) return frame;
  }
  return undefined;
}

async function logText(frame: Frame): Promise<string> {
  return frame.evaluate(() => document.getElementById("log")?.textContent ?? "");
}

async function chatTarget(frame: Frame): Promise<string> {
  return frame.evaluate(() => document.getElementById("context-what")?.textContent ?? "");
}

/** 大きい相談画面を開き（開いていれば前に出し）、相談の対象が `title` になった面を返す */
async function openLargeChat(page: Page, title: string): Promise<Frame> {
  await pressWorkbenchKey(page, OPEN_LARGE_PRESS);
  return waitLargeChat(page, title);
}

async function waitLargeChat(page: Page, title: string): Promise<Frame> {
  let large: Frame | undefined;
  await waitUntil(
    async () => {
      large = await largeChatFrame(page);
      return large !== undefined && (await large.locator("#send").isVisible().catch(() => false)) && (await chatTarget(large)).includes(title);
    },
    `大きい相談画面が開き、相談の対象に「${title}」が出る`,
    30_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（相談の対象：${JSON.stringify(large ? await chatTarget(large) : undefined)}）${await quickInputWaitContext(page)}`);
  });
  return large as Frame;
}

test("相談の答えが詳細メニューだけの「人物相関図」を光らせると、光った行は訊かずに選んだ作品Bで開く。光らせたあとで作品Aへ選び直せば、コマンドパレットからでも詳細メニューの行からでも作品Aで開く", async () => {
  await withVsCode(
    "相談で光らせた詳細メニューの項目の作品",
    [{ name: "001_港.txt", text: "　港の娘は朝早く起きた。\n" }],
    async (session) => {
      const { page } = session;
      const graphA = `人物相関図: ${E2E_WORK_TITLE}`;
      const graphB = `人物相関図: ${OTHER_TITLE}`;
      await registerOtherWork(page);
      await collapseSidebarPane(page, "簡単ステップメニュー");
      await chooseWorkByCommand(page, E2E_WORK_TITLE);
      await chooseWorkByCommand(page, OTHER_TITLE);

      const sentBefore = fake.requests.length;
      const chat = await openLargeChat(page, OTHER_TITLE);
      await sendChatQuestion(chat, QUESTION, "大きい相談画面");
      await waitUntil(
        async () => {
          await passLocalAiGate(page);
          return (await logText(chat)).includes(REPLY);
        },
        "答えが会話に出る",
        60_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（会話：${JSON.stringify((await logText(chat)).slice(-400))}／${describeFakeRequests(fake.requests, sentBefore)}）`);
      });
      const spotlight = (frame: Frame) => frame.locator("button.option", { hasText: "光らせる：人物相関図" }).first();
      await waitUntil(async () => (await spotlight(chat).count()) > 0, "答えの下に［▶ 光らせる：人物相関図］が出る", 10_000);
      await page.waitForTimeout(1_500);
      expect(await logText(chat), "相談とメニューは同じ作品なのに、作品が違うときの1行が会話に出ました").not.toContain("詳細メニューの項目は、相談の作品");

      /* ── 光った行を押すと、作品を訊かずに作品Bで開く ── */
      await pressDetail(page, "人物相関図");
      await waitActiveTab(page, graphB, "光った行を押すと");
      expect(tabNamesInclude((await editorGroupTabs(page)).flat(), graphA), "作品Aの人物相関図が開きました").toBe(false);

      /* ── 光らせ直してから押さずに作品Aへ選び直すと、コマンドパレットからでも作品Aで開く（光らせたときの作品Bは使わない） ── */
      await spotlight(await openLargeChat(page, OTHER_TITLE)).click();
      await page.waitForTimeout(1_500);
      await chooseWorkByCommand(page, E2E_WORK_TITLE);
      await waitLargeChat(page, E2E_WORK_TITLE);
      await runCommand(page, "人物相関図");
      await waitActiveTab(page, graphA, "光らせたあとで作品Aへ選び直し、コマンドパレットから動かすと");

      /* ── 詳細メニューの行も、選び直すたびにその作品で開く ── */
      await chooseWorkByCommand(page, OTHER_TITLE);
      await pressDetail(page, "人物相関図");
      await waitActiveTab(page, graphB, "作品Bへ選び直して詳細メニューの行を押すと");
      await chooseWorkByCommand(page, E2E_WORK_TITLE);
      await pressDetail(page, "人物相関図");
      await waitActiveTab(page, graphA, "作品Aへ選び直して詳細メニューの行を押すと");
    },
    launchOptions()
  );
}, 300_000);

/* ── 4. メニューの「AIに相談」は、選んだ作品で開く ── */

test("簡単ステップメニューの最上段で作品Aから作品Bへ選び直して「AIに相談」（大きく開く）を押すと、訊かれずに大きい相談の画面が作品Bで開く", async () => {
  await withVsCode(
    "簡単ステップメニューの相談の作品",
    [{ name: "001_港.txt", text: "　港の娘は朝早く起きた。\n" }],
    async (session) => {
      const { page } = session;
      await registerOtherWork(page);
      await collapseSidebarPane(page, "AIに相談");
      await chooseWorkFromStepMenu(page, E2E_WORK_TITLE);
      await chooseWorkFromStepMenu(page, OTHER_TITLE);

      // 簡単ステップメニューの「AIに相談（大きく開く）」を、段を開きながら探す
      const pane = sidebarPane(page, "簡単ステップメニュー");
      const chatRow = pane.locator('.monaco-list-row[aria-label^="AIに相談"]').first();
      const closed = pane.locator('.monaco-list-row[aria-expanded="false"]');
      for (let attempt = 0; attempt < 30 && (await chatRow.count()) === 0; attempt++) {
        if ((await closed.count()) > 0) {
          await closed.first().click();
          await page.waitForTimeout(300);
          continue;
        }
        const box = await pane.locator(".pane-body").first().boundingBox();
        if (box) {
          await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.75);
          await page.mouse.wheel(0, 120);
        }
        await page.waitForTimeout(150);
      }
      expect(await chatRow.count(), "簡単ステップメニューに「AIに相談」が見つかりません").toBe(1);
      expect((await chatRow.getAttribute("aria-label")) ?? "", "押す行が「大きく開く」の相談ではありません").toContain("大きく開く");
      await chatRow.scrollIntoViewIfNeeded();
      await chatRow.click();

      await waitLargeChat(page, OTHER_TITLE);
      expect(await quickPickTitle(page), "大きく開くのに作品を訊かれました").toBeUndefined();
    },
    launchOptions()
  );
}, 300_000);
