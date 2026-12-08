/**
 * 相談パネルの「使い方の補足」（画面の自動テスト、設計書6.27.9・6.113）。
 *
 * 「AIに相談」は、製品の使い方を訊く問いを受けたとき、頼みの本文の末尾に
 * 【使い方の補足】（よくある質問の写しから、問いに合う項）と【最近足した機能】を足し、
 * system には「その節は使い方の問いにだけ使う」という行を足す（`core/helpMaterials.ts`）。
 * 写しは約10万字あり、パネルは相談を送るときに動的 import で読む（`features/workChatPanel.ts`）。
 * 単体テストと MCP の道では確かめたが、**本物の拡張機能ホストのパネルの道で、写しが読めて
 * AI への頼みに入ること**はここで初めて見る。
 *
 * 1. 使い方の問い：偽の AI が受け取った相談の本体の頼みの user に、見出しと、問いに合う項の見出しが入り、
 *    system に「使い方の補足」を指す行が入る
 * 2. 創作の相談：同じ形で送っても、user にも system にも見出しが入らない
 *    （創作の相談が使い方の答えにすり替わらないこと）
 *
 * **本物の AI は呼ばない。** 偽の Ollama が相談の答えの形で決まった答えを返す。答えの中身は見ない。
 */
import type { Frame, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { HELP_FAQ_HEADING, HELP_FEATURES_HEADING } from "../../src/core/helpMaterials";
import { SEARCH_TERMS_SYSTEM_PROMPT } from "../../src/prompts/searchTerms";
import { describeFakeRequests, fakeOllamaLaunch, passLocalAiGate, startFakeOllama, type FakeOllama, type FakeOllamaRequest } from "./support/fakeOllama";
import { E2E_WORK_TITLE, withVsCode } from "./support/vscodeApp";
import { sendChatQuestion } from "./support/chatInput";
import { waitUntil } from "./support/wait";
import { pressWorkbenchKey } from "./support/workbenchDom";

const EPISODE = "001_はじまり.txt";
const BODY = ["　朝の駅は静かだった。", "　改札の横で、リナは古い切符を握りしめていた。", ""].join("\n");

const OPEN_SIDE_KEY = "ctrl+alt+shift+c";
const OPEN_SIDE_PRESS = "Control+Alt+Shift+KeyC";

const HELP_QUESTION = "起動するとステータスバーに「同期を確かめています…」と出ます。何をしているのですか？";
const HELP_ANSWER = "偽のAIの答えです：同期の様子を確かめている表示です。";
/** よくある質問の項の見出し（`data/helpFaq.ts`）に含まれる、問いに合う部分 */
const HELP_ITEM_TITLE_PART = "同期を確かめています";
/** system の「使い方の補足」の行（`prompts/workChat.ts` の HELP_MATERIALS_LINES）を指す字。見出しの字は import で持つ */
const HELP_SYSTEM_PART = "使い方の補足";

const CREATIVE_QUESTION = "主人公と親友がどちらも「僕」なので、読者が地の文の語り手を見失わないか心配です。書き方の工夫はありますか";
const CREATIVE_ANSWER = "偽のAIの答えです：呼び分けの工夫を足すと読みやすくなります。";

/** 相談の答えの形（`prompts/workChat.ts` の WORK_CHAT_SCHEMA の全項目） */
function chatAnswer(reply: string): string {
  return JSON.stringify({
    reply,
    options: [],
    needFiles: null,
    edit: null,
    run: null,
    locate: null,
    reloadRecord: null,
    profileSignals: null,
    writerStyleSignals: null,
  });
}

/** 場面探しの検索語づくり（P-22）の頼みか。`chatLocateAndMain` と同じ見分け方 */
function isSearchTermsRequest(request: FakeOllamaRequest): boolean {
  return request.system.includes(SEARCH_TERMS_SYSTEM_PROMPT.split("\n")[0]) || request.user.startsWith("次の質問に合う場面を");
}

let fake: FakeOllama;
beforeAll(async () => {
  fake = await startFakeOllama((request) => {
    if (request.user.includes(CREATIVE_QUESTION)) return chatAnswer(CREATIVE_ANSWER);
    return chatAnswer(HELP_ANSWER);
  });
});
afterAll(async () => {
  await fake.close();
});

/** 相談パネルの面（横。`#context-what` と `#to-main` を持つ） */
async function sideChatFrame(page: Page): Promise<Frame | undefined> {
  for (const frame of page.frames()) {
    const isSide = await frame
      .evaluate(() => document.getElementById("context-what") !== null && document.getElementById("to-main") !== null && document.getElementById("to-sub") === null)
      .catch(() => false);
    if (isSide) return frame;
  }
  return undefined;
}

async function logText(frame: Frame): Promise<string> {
  return frame.evaluate(() => document.getElementById("log")?.innerText ?? "").catch(() => "");
}

/** 横の相談パネルを開き、相談の対象に作品名が出るまで待つ */
async function openSideChat(page: Page): Promise<Frame> {
  await pressWorkbenchKey(page, OPEN_SIDE_PRESS);
  await waitUntil(async () => (await sideChatFrame(page)) !== undefined, "横の相談パネルが開く", 30_000);
  const side = (await sideChatFrame(page)) as Frame;
  await waitUntil(
    async () => (await side.evaluate(() => document.getElementById("context-what")?.textContent ?? "")).includes(E2E_WORK_TITLE),
    "相談の対象に作品名が出る",
    30_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（いまの対象：${JSON.stringify(await side.evaluate(() => document.getElementById("context-what")?.textContent ?? ""))}）`);
  });
  return side;
}

/** 問いを送り、答えが会話に出るまで待ち、そのあいだに偽の AI へ届いた相談の本体の頼み（検索語づくりを除く）を返す */
async function askAndCapture(page: Page, side: Frame, question: string, answer: string): Promise<{ main: FakeOllamaRequest | undefined; sent: string }> {
  const before = fake.requests.length;
  await sendChatQuestion(side, question, "横の相談パネル");
  await waitUntil(
    async () => {
      await passLocalAiGate(page);
      return (await logText(side)).includes(answer);
    },
    "横の相談パネルに答えが出る",
    60_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（会話：${JSON.stringify((await logText(side)).slice(-400))}／${describeFakeRequests(fake.requests, before)}）`);
  });
  const main = fake.requests.slice(before).find((request) => request.user.includes(question) && !isSearchTermsRequest(request));
  return { main, sent: describeFakeRequests(fake.requests, before) };
}

test("使い方の問いを横の相談パネルで送ると、頼みの末尾に【使い方の補足】と問いに合う項が入り、system にもその節を指す行が入る", async () => {
  await withVsCode(
    "相談の使い方の補足",
    [{ name: EPISODE, text: BODY }],
    async (session) => {
      const { page } = session;
      const side = await openSideChat(page);
      const { main, sent } = await askAndCapture(page, side, HELP_QUESTION, HELP_ANSWER);

      expect(main, `相談の本体が偽のAIへ届いていません（${sent}）`).toBeDefined();
      expect(main?.user, `頼みに${HELP_FAQ_HEADING}が入っていません（写しが読めていない可能性）（${sent}）`).toContain(HELP_FAQ_HEADING);
      const faqPart = (main?.user ?? "").slice((main?.user ?? "").indexOf(HELP_FAQ_HEADING));
      expect(faqPart, `${HELP_FAQ_HEADING}に問いに合う項（${HELP_ITEM_TITLE_PART}）がありません（${sent}）`).toContain(HELP_ITEM_TITLE_PART);
      expect(main?.system, `system に「${HELP_SYSTEM_PART}」を指す行がありません（${sent}）`).toContain(HELP_SYSTEM_PART);
    },
    fakeOllamaLaunch(fake, { keybindings: [{ key: OPEN_SIDE_KEY, command: "novelai.openChat" }] })
  );
});

test("創作の相談を横の相談パネルで送ると、頼みにも system にも【使い方の補足】・【最近足した機能】が入らない", async () => {
  await withVsCode(
    "相談の創作は補足なし",
    [{ name: EPISODE, text: BODY }],
    async (session) => {
      const { page } = session;
      const side = await openSideChat(page);
      const { main, sent } = await askAndCapture(page, side, CREATIVE_QUESTION, CREATIVE_ANSWER);

      expect(main, `相談の本体が偽のAIへ届いていません（${sent}）`).toBeDefined();
      for (const heading of [HELP_FAQ_HEADING, HELP_FEATURES_HEADING]) {
        expect(main?.user, `創作の相談の頼みに${heading}が入っています（使い方の答えにすり替わる）（${sent}）`).not.toContain(heading);
        expect(main?.system, `創作の相談の system に${heading}が入っています（${sent}）`).not.toContain(heading);
      }
      expect(main?.system, `創作の相談の system に「${HELP_SYSTEM_PART}」を指す行が入っています（${sent}）`).not.toContain(HELP_SYSTEM_PART);
    },
    fakeOllamaLaunch(fake, { keybindings: [{ key: OPEN_SIDE_KEY, command: "novelai.openChat" }] })
  );
});
