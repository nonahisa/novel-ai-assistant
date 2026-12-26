/**
 * 相談の答えで光らせた項目は、画面に出ている作品で走る（画面の自動テスト、設計書6.104・6.113・6.124.5。
 * 実機確認リスト 0.116.1 の 300 行を機械へ移した。作者の報告 2026-10-31「相談の作品は教科書チートだったのに、
 * 光らせた簡単ステップメニューの項目を押すと別の作品で走った」）。
 *
 * 相談もメニューも同じ1つの「選んだ作品」を読む。見張ること：
 * - 作品が2つある環境で、簡単ステップメニューの最上段で作品A（設定資料あり）を選び、次に作品B（設定資料なし）を選ぶと、
 *   相談の対象も作品Bになる。「矛盾を調べたいのですが、どこから？」と訊き、答えが「矛盾検知」を名指しすると、答えの下に
 *   ［▶ 光らせる：矛盾検知］があり、押しても最上段は作品Bのまま
 * - 光った「矛盾検知」の行を押すと**作品Bで走る**：作品Bには設定資料が無いので「「矛盾検知」には「設定資料」が
 *   要ります」の選ぶ画面で止まる（作品Aで走れば設定資料があるので、この画面は出ない。これで取り違えを見分ける）。
 *   コマンドパレットから動かしても同じ作品Bで走る
 * - 答えのあとで簡単ステップメニューの作品を作品Aへ選び直すと、**相談の対象も作品Aへ替わり**、同じ行を押しても
 *   コマンドパレットから動かしても、光らせたときの作品Bではなく作品Aで走る（「設定資料が要ります」では止まらない）
 *
 * - 作品Bで問い、**答えを待つ間に**作品Aへ選び直すと、答えが「矛盾検知」を光らせても選んだ作品は作品Aのままで、押すと
 *   作品Aで走る（前は、光らせたとたんに作品Bへ勝手に戻った）。答えと違う作品で動くことは、会話に1行出る。
 *   選び直していない回には、この1行は出ない
 *
 * **本物の AI は呼ばない。** 偽の Ollama が「矛盾検知」を名指しした答えを返す。実機の AI が項目を名指しするかは
 * 作者の手に残す。項目の「確認の窓に作品名」は、作品Bに設定資料が無いと確認の窓まで進まないため、
 * 走った作品を前提の関所の出方で見分けている（同じことを別の形で見ている）。
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { emptyCharacter } from "../../src/models/character";
import { SEARCH_TERMS_SYSTEM_PROMPT } from "../../src/prompts/searchTerms";
import { chatAnswer, SEARCH_TERMS_ANSWER } from "./support/chatAnswerButtons";
import { sendChatQuestion } from "./support/chatInput";
import { describeFakeRequests, fakeOllamaLaunch, passLocalAiGate, startFakeOllama, type FakeOllama, type FakeOllamaRequest } from "./support/fakeOllama";
import { runCommand } from "./support/quickInput";
import { chooseWorkFromStepMenu, sidebarPane, stepTopLabel } from "./support/selectedWork";
import { defaultCharactersFolder, writeCharactersTo } from "./support/settingsFixture";
import { SIDEBAR_LAUNCH, showSidebar } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { clearNotifications, notificationTexts, pressWorkbenchKey, quickInputWaitContext, quickPickTitle } from "./support/workbenchDom";

const OTHER_TITLE = "作品B";
const REGISTER_OTHER_KEY = "ctrl+alt+shift+b";
const REGISTER_OTHER_PRESS = "Control+Alt+Shift+KeyB";
const OPEN_LARGE_KEY = "ctrl+alt+shift+h";
const OPEN_LARGE_PRESS = "Control+Alt+Shift+KeyH";

const QUESTION = "矛盾を調べたいのですが、どこから？";
const REPLY = "偽のAIの答えです：「矛盾検知」で、設定資料と本文の食い違いを調べられます。";
const ANSWER = chatAnswer({ reply: REPLY });
/** 答えを待つ間に作品を選び直す回の問い */
const LATE_QUESTION = "食い違いを探すには、何を押しますか？";
const LATE_REPLY = "偽のAIの2つめの答えです：「矛盾検知」を押してください。";
const OTHER_WORK_NOTE = `この答えは「${OTHER_TITLE}」についてのものです。光らせた操作は、いま選んでいる「${E2E_WORK_TITLE}」で動きます。`;
const GATE_TITLE = "「矛盾検知」には「設定資料」が要ります";

function isSearchTermsRequest(request: FakeOllamaRequest): boolean {
  return request.system.includes(SEARCH_TERMS_SYSTEM_PROMPT.split("\n")[0]) || request.user.startsWith("次の質問に合う場面を");
}

let fake: FakeOllama;
/** 2つめの問いが AI に届いた印と、答えを返してよい合図 */
let lateAsked = false;
let releaseLate: () => void = () => undefined;
const lateReleased = new Promise<void>((resolve) => {
  releaseLate = resolve;
});
beforeAll(async () => {
  fake = await startFakeOllama(async (request) => {
    if (isSearchTermsRequest(request)) return SEARCH_TERMS_ANSWER;
    // 2つめの問いには1つめの問いが履歴として付くことがあるので、先に見る
    if (request.user.includes(LATE_QUESTION)) {
      lateAsked = true;
      await lateReleased;
      return chatAnswer({ reply: LATE_REPLY });
    }
    if (request.user.includes(QUESTION)) return ANSWER;
    return "{}";
  });
});
afterAll(async () => {
  releaseLate();
  await fake.close();
});

function launchOptions(): LaunchOptions {
  const registerOther: Record<string, unknown> = { key: REGISTER_OTHER_KEY, command: "novelai.addWork", args: { folderPath: "", title: OTHER_TITLE } };
  return fakeOllamaLaunch(fake, {
    settings: SIDEBAR_LAUNCH.settings,
    keybindings: [...SIDEBAR_LAUNCH.keybindings, registerOther, { key: OPEN_LARGE_KEY, command: "novelai.openChatPanel" }],
    prepareWork: async ({ workFolder }) => {
      // 作品A（画面テストの作品）には設定資料（人物1人）を置く。作品Bには置かない
      await writeCharactersTo(defaultCharactersFolder(workFolder), [{ ...emptyCharacter("char_001", "港の娘"), appearedChapters: [1] }]);
      const otherFolder = path.join(path.dirname(workFolder), OTHER_TITLE);
      await mkdir(path.join(otherFolder, "本文"), { recursive: true });
      await writeFile(path.join(otherFolder, "本文", "001_別の作品.txt"), "　別の作品の本文。\n", "utf8");
      registerOther.args = { folderPath: otherFolder, title: OTHER_TITLE };
    },
  });
}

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

/** 簡単ステップメニューの「矛盾検知」の行を押す（詳細メニューの同じ名前の行と取り違えない） */
async function pressStepContradictions(page: Page): Promise<void> {
  const stepPane = sidebarPane(page, "簡単ステップメニュー");
  const row = stepPane.locator('.monaco-list-row[aria-label^="矛盾検知"]').first();
  for (let attempt = 0; attempt < 20 && (await row.count()) === 0; attempt++) {
    const box = await stepPane.locator(".pane-body").first().boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, 120);
    }
    await page.waitForTimeout(150);
  }
  expect(await row.count(), "簡単ステップメニューに「矛盾検知」の行が見つかりません").toBe(1);
  await row.scrollIntoViewIfNeeded();
  await row.click();
}

/** 矛盾検知を動かしたあとに出る最初の選ぶ画面の題を返し、閉じる */
async function firstPickAfterRun(page: Page, when: string): Promise<string> {
  let title = "";
  await waitUntil(
    async () => {
      await passLocalAiGate(page);
      title = (await quickPickTitle(page)) ?? "";
      return title !== "";
    },
    `${when}、矛盾検知の選ぶ画面が出る`,
    30_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（知らせ：${JSON.stringify(await notificationTexts(page))}）${await quickInputWaitContext(page)}`);
  });
  await page.keyboard.press("Escape");
  await waitUntil(async () => (await quickPickTitle(page)) === undefined, `${when}、出た選ぶ画面「${title}」が閉じる`, 5_000);
  return title;
}

test("メニューで作品Bを選ぶと相談の対象も作品Bになり、答えが光らせた「矛盾検知」は押してもコマンドパレットからでも作品Bで走り、答えのあとで作品Aへ選び直すと相談の対象も走る作品も作品Aに替わる", async () => {
  await withVsCode(
    "相談で光らせた項目の作品",
    [{ name: "001_港.txt", text: "　港の娘は朝早く起きた。\n" }],
    async (session) => {
      const { page } = session;
      await page.keyboard.press(REGISTER_OTHER_PRESS);
      await waitUntil(async () => (await page.locator(".notification-toast", { hasText: "登録" }).count()) > 0, "作品Bを登録した知らせが出る", 30_000);
      await clearNotifications(page);
      await showSidebar(page, E2E_WORK_TITLE);

      // 作品Aを選んでから、作品Bへ選び直す（はじめから作品Bだった、では替わったことにならない）
      await chooseWorkFromStepMenu(page, E2E_WORK_TITLE);
      await chooseWorkFromStepMenu(page, OTHER_TITLE);

      const sentBefore = fake.requests.length;
      await pressWorkbenchKey(page, OPEN_LARGE_PRESS);
      let large: Frame | undefined;
      await waitUntil(
        async () => {
          large = await largeChatFrame(page);
          return large !== undefined && (await large.locator("#send").isVisible().catch(() => false)) && (await chatTarget(large)).includes(OTHER_TITLE);
        },
        "大きい相談画面が開き、相談の対象に、メニューで選んだ作品Bが出る",
        30_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（相談の対象：${JSON.stringify(large ? await chatTarget(large) : undefined)}）`);
      });
      const chat = large as Frame;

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

      /* ── 光らせても作品は動かない。札を押しても光らせ直すだけ ── */
      const spotlightButton = chat.locator("button.option", { hasText: "光らせる：矛盾検知" });
      await waitUntil(async () => (await spotlightButton.count()) > 0, "答えの下に［▶ 光らせる：矛盾検知］が出る", 10_000);
      await spotlightButton.first().click();
      await page.waitForTimeout(1_500);
      expect(await stepTopLabel(page)).toBe(`選択作品：${OTHER_TITLE}`);
      expect(await logText(chat), "作品が食い違わないのに、別の作品で動くという1行が会話に出ました").not.toContain("で動きます");

      /* ── 光った「矛盾検知」の行を押すと、作品Bで走る（設定資料が無いので前提の関所で止まる） ── */
      await pressStepContradictions(page);
      expect(await firstPickAfterRun(page, "作品Bで光った行を押すと"), "光った行が作品B（設定資料なし）で走っていません").toBe(GATE_TITLE);
      await runCommand(page, "矛盾検知");
      expect(await firstPickAfterRun(page, "作品Bでコマンドパレットから動かすと"), "コマンドパレットからの矛盾検知が作品Bで走っていません").toBe(GATE_TITLE);

      /*
        ── 作品Aへ選び直すと、相談の対象も、走る作品も作品Aになる ──
        設定資料のある作品Aでは「設定資料が要ります」で止まらない。上の「関所で止まった」が
        どちらの作品でも起きる形でも通ってしまわないための対照も兼ねる
      */
      await chooseWorkFromStepMenu(page, E2E_WORK_TITLE);
      await waitUntil(async () => (await chatTarget(chat)).includes(E2E_WORK_TITLE), "メニューで作品Aへ選び直すと、相談の対象も作品Aになる", 15_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（相談の対象：${JSON.stringify(await chatTarget(chat))}）`);
      });
      await pressStepContradictions(page);
      expect(await firstPickAfterRun(page, "作品Aへ選び直して同じ行を押すと"), "選び直した作品A（設定資料あり）ではなく、作品Bで走りました").not.toBe(GATE_TITLE);
      await runCommand(page, "矛盾検知");
      expect(await firstPickAfterRun(page, "作品Aでコマンドパレットから動かすと"), "コマンドパレットからの矛盾検知が、選び直した作品Aで走っていません").not.toBe(GATE_TITLE);

      /* ── 作品Bで問い、答えを待つ間に作品Aへ選び直す ── */
      await chooseWorkFromStepMenu(page, OTHER_TITLE);
      await waitUntil(async () => (await chatTarget(chat)).includes(OTHER_TITLE), "作品Bへ戻すと、相談の対象も作品Bになる", 15_000);
      await sendChatQuestion(chat, LATE_QUESTION, "大きい相談画面");
      await waitUntil(
        async () => {
          await passLocalAiGate(page);
          return lateAsked;
        },
        "2つめの問いが AI に届く",
        60_000
      );
      await chooseWorkFromStepMenu(page, E2E_WORK_TITLE);
      releaseLate();
      await waitUntil(async () => (await logText(chat)).includes(OTHER_WORK_NOTE), "答えと違う作品で動くという1行が会話に出る", 60_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（会話：${JSON.stringify((await logText(chat)).slice(-600))}）`);
      });
      expect(await stepTopLabel(page), "答えを待つ間に選び直した作品が、勝手に戻されました").toBe(`選択作品：${E2E_WORK_TITLE}`);
      expect(await chatTarget(chat)).toContain(E2E_WORK_TITLE);
      await pressStepContradictions(page);
      expect(await firstPickAfterRun(page, "待つ間に作品Aへ選び直して光った行を押すと"), "選び直した作品Aではなく、作品Bで走りました").not.toBe(GATE_TITLE);
    },
    launchOptions()
  );
}, 300_000);
