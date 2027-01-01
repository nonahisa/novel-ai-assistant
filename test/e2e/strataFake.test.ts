/**
 * 手元の推論エンジン Strata まわりの画面の道（画面の自動テスト、設計書6.123・6.76.2 の11番・6.113）。
 *
 * 本物の Strata・Ollama は使わない。口は作り物（`support/fakeStrata.ts`・`support/fakeOllama.ts`）、
 * 「エンジンが居る」は node を `strata.exe` の名前で眠らせて作る。本物につなぐ件は
 * `real/strataConnect.real.ts` にあり、そちらは手で流す。
 *
 * 何を見張るか：
 * 1. Strata が載せたまま Ollama で誤字脱字検知を始めると関所の窓が出て、［このまま送る］で Ollama へ
 *    送られ、検知が終わる
 * 2. ［待つ］のあいだは送らず、エンジンが居なくなると送る（見直しは15秒ごと）
 * 3. 逆向き：Ollama が載せたまま Strata で検知を始めると、Ollama の名前で同じ窓が出る
 * 4. **Strata が自動で下ろしたあと**（口は loaded と答え続けるが、エンジンが居ない）は、窓を出さずに送る
 *    （2026-12-19 の不具合。前は送るたびに窓が出て、［待つ］も終わらなかった）
 * 5. 鍵：断られたら伏せ字の窓で訊く → 違う鍵なら「受け付けませんでした」→ 正しい鍵でつながる →
 *    「キーの削除」でまた訊かれる。**鍵の値がログ・知らせの記録・設定に出ない**
 * 6. 止まっているとき：「届きません」か「動いていません（宛先）」の知らせが出て、宛先の設定は変わらない
 * 7. 生成が 500 で失敗し、Ollama も動いているとき、失敗の知らせに「閉じてメモリを空けると…」が付く。
 *    **誤字脱字検知はチャンクの失敗の文を画面に出さない**ので、失敗の文を出す「冒頭診断」で見る
 *
 * 窓・知らせの文は製品の関数から作って比べる（字を写すと、文を直したときに片方だけ残る）。
 *
 * **作者の本物に触れないための3つ**：
 * - 3つの手元AIの宛先をすべて書く（書かないと、関所や失敗の案内が既定の港にいる本物へ訊く）
 * - `LOCALAPPDATA` を使い捨てのフォルダーへ向ける。つながらないとき製品は Strata のアプリの起動の記録を
 *   読み、そこにある港へ問い合わせて宛先を書き換えるため。件6 は、向けた先の記録が読まれたことまで見る
 * - 本物の `strata.exe` が動いているときは、「居ない」ことを見る件（2と4）を飛ばす
 *
 * GPU の負荷の窓（同じ題）は機械の様子しだいで出る。**`passLocalAiGate` は使わない**——題だけを見て
 * 押すので、ここで見たい窓まで消す。文で分けて、GPU の窓だけを通す。
 */
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, expect, test, type TestContext } from "vitest";
import { aiUnavailableMessage } from "../../src/core/aiReachability";
import { peerLoadWarning } from "../../src/core/localAiPeerLoad";
import {
  strataApiKeyAskPrompt,
  strataKeyRejectedMessage,
  strataMemoryHint,
  strataNotRunningMessage,
} from "../../src/core/strataChat";
import { strataEndpointOrigin } from "../../src/core/strataPortDiscovery";
import { WRITER_WELCOME_KEY } from "../../src/core/writerProfileStore";
import { recordLaunch, stopLaunch } from "./support/cleanup";
import { describeFakeRequests, FAKE_OLLAMA_MODEL, fakeOllamaLaunch, startFakeOllama, type FakeOllama } from "./support/fakeOllama";
import {
  FAKE_STRATA_MODEL,
  startFakeStrata,
  startFakeStrataEngine,
  strataEnginePids,
  unusedPorts,
  type FakeStrata,
  type FakeStrataChat,
  type FakeStrataEngine,
} from "./support/fakeStrata";
import { CHECK_TYPOS_PRESS } from "./support/keys";
import { openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { describeNotices, waitForNotice } from "./support/noticeRecord";
import { answerInput, quickInputMessage, runCommand, waitForQuickInput, waitQuickInputClosed } from "./support/quickInput";
import { e2eTmpRoot, withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  activateTab,
  clearNotifications,
  dialogText,
  notificationTexts,
  pickQuickPickRow,
  pressDialogButton,
  quickPickRows,
  quickPickTitle,
  statusBarTexts,
  waitForQuickPick,
} from "./support/workbenchDom";

const EPISODE = "001_はじまり.txt";
const TEXT = "　朝の駅は静かだった。\n　改札を抜けて、白い息を吐いた。\n";

/** 誰も応えない番地（discard のポート）。作者の Ollama・LM Studio に触れない */
const DEAD_OLLAMA = "http://127.0.0.1:9";
const DEAD_LMSTUDIO = "http://127.0.0.1:9/v1";

const STRATA_ROW = "Strata（ローカル）";
const PROVIDER_TITLE = "使用するAIを選んでください（1つで構いません）";
const MODEL_TITLE = "使用するモデルを選んでください";
const KEY_TITLE = "Strata の APIキー";
const KEY_KEPT_TITLE = `${STRATA_ROW}のAPIキーは登録済みです`;
const TYPO_END = "誤字脱字検知を終了:";
const PEER_LINE = "手元のAIへ送る前の相手：";
const PEER_CHOICE_LINE = "もう一方の手元のAIの警告：";
const PEER_FREE_LINE = "もう一方の手元のAIが空いたので送ります";

/** 検知（構造化）は指摘0件、生成の試しは「はい」 */
function answerFor(request: { structured: boolean }): string {
  return request.structured ? JSON.stringify({ issues: [] }) : "はい";
}

/** VS Code へ渡す `LOCALAPPDATA`。Strata のアプリの記録の置き場だけを、この下に作ることがある */
let localAppData: string;
/** 起こしたエンジン。件の途中で落ちても止めるため、件の外で覚える */
let engine: FakeStrataEngine | undefined;

beforeAll(async () => {
  localAppData = await mkdtemp(path.join(e2eTmpRoot(), "novelai-e2e-localappdata-"));
  await recordLaunch({ root: localAppData });
});
afterEach(async () => {
  await engine?.stop();
  engine = undefined;
});
afterAll(async () => {
  await stopLaunch({ root: localAppData });
});

/** 起こし方の共通の部分。宛先3つと `LOCALAPPDATA` は必ず入る（上の「触れないための3つ」） */
function launchWith(
  endpoints: { strata: string; ollama?: string },
  provider: "ollama" | "strata" | undefined
): LaunchOptions {
  return {
    env: { LOCALAPPDATA: localAppData },
    settings: {
      "novelai.strata.endpoint": endpoints.strata,
      "novelai.ollama.endpoint": endpoints.ollama ?? DEAD_OLLAMA,
      "novelai.lmstudio.endpoint": DEAD_LMSTUDIO,
    },
    globalState: {
      // 作風診断の声かけは AI の案内より先に出て答えを待つので、済んだことにして起こす
      [WRITER_WELCOME_KEY]: "done",
      ...(provider === undefined
        ? {}
        : {
            "novelai.ai.provider": provider,
            "novelai.ai.model": provider === "strata" ? FAKE_STRATA_MODEL : FAKE_OLLAMA_MODEL,
          }),
    },
  };
}

/** 「エンジンが居ない」ことを見る件は、Windows 以外と、本物の Strata が動いているあいだは飛ばす */
async function skipUnlessEngineCanBeAbsent(context: TestContext): Promise<void> {
  if (process.platform !== "win32") {
    context.skip("エンジンのプロセス（strata.exe）を見るのは Windows だけです");
  }
  const real = await strataEnginePids();
  if (real.length > 0) {
    const note = `本物の Strata のエンジン（strata.exe、PID ${real.join("・")}）が動いているので、「居ない」を作れません。モデルを下ろしてから流してください`;
    console.warn(`strataFake を飛ばします：${note}`);
    context.skip(note);
  }
}

/* ── 画面と記録の読み取り ── */

const squeeze = (text: string): string => text.replace(/\s+/g, "");

/** 出ている関所の窓。題が同じ GPU の負荷の窓とは、相手のモデルを名乗る文で分ける */
async function gateWindow(page: Page): Promise<{ kind: "peer" | "gpu"; text: string } | undefined> {
  const text = squeeze((await dialogText(page).catch(() => undefined)) ?? "");
  if (!text.includes("手元のAIへ送信する前に確認してください")) return undefined;
  return { kind: /がモデル（.+?）を読み込んでいます/.test(text) ? "peer" : "gpu", text };
}

/** GPU の負荷の窓だけを［このまま送る］で通す（相手の窓には触らない） */
async function passGpuWindow(page: Page): Promise<void> {
  if ((await gateWindow(page))?.kind === "gpu") await pressDialogButton(page, "このまま送る").catch(() => undefined);
}

/**
 * 製品が字で残した記録の全部（作品の操作ログ・保管庫のログと知らせの記録・出力の窓の記録・設定）。
 * 行がどのログへ書かれるかは「いま向いている作品」で変わるので、置き場を決め打ちしない。
 * `state.vscdb` は見ない（SQLite。鍵は VS Code が暗号にして置く）
 */
async function recordedTexts(session: E2ESession): Promise<Array<{ file: string; text: string }>> {
  const found: Array<{ file: string; text: string }> = [];
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (/\.(log|json|jsonl|md|txt)$/i.test(entry.name)) {
        found.push({ file: full, text: await readFile(full, "utf8").catch(() => "") });
      }
    }
  };
  await walk(path.join(session.root, "user-data", "logs"));
  await walk(path.join(session.root, "user-data", "User"));
  await walk(path.join(session.workFolder, ".aiwriter"));
  return found;
}

/** 動作の記録（`actions.log`）の行。同じ行が出力の窓の記録にも並ぶので、数えるときはこちらを見る */
async function actionLines(session: E2ESession): Promise<string[]> {
  return (await recordedTexts(session))
    .filter(({ file }) => path.basename(file) === "actions.log")
    .flatMap(({ text }) => text.split(/\r?\n/));
}

interface Fakes {
  ollama?: FakeOllama;
  strata?: FakeStrata;
}

/** 落ちたときに添える様子 */
async function describeState(session: E2ESession, fakes: Fakes): Promise<string> {
  const { page } = session;
  const rows = await quickPickRows(page).catch(() => []);
  return (
    `いまの画面：「${(await quickPickTitle(page).catch(() => undefined)) ?? "なし"}」 行：${JSON.stringify(rows.map((row) => row.label).slice(0, 8))}` +
    `\n真ん中の窓：${JSON.stringify((await dialogText(page).catch(() => undefined)) ?? null)}` +
    `\n${await describeNotices(session)}` +
    `\nステータスバー：${JSON.stringify(await statusBarTexts(page))}` +
    `\n居る strata.exe：${JSON.stringify(await strataEnginePids().catch(() => []))}（偽の PID：${engine?.pid ?? "なし"}）` +
    (fakes.strata ? `\n偽の Strata：一覧${fakes.strata.modelRequests.length}回・生成${fakes.strata.chats.length}回` : "") +
    (fakes.ollama ? `\n${describeFakeRequests(fakes.ollama.requests)}` : "") +
    `\n動作の記録の終わり：\n${(await actionLines(session)).slice(-20).join("\n")}`
  );
}

/** 待つ。GPU の負荷の窓が出たら通す。時間切れには様子を添える */
async function waitFor(session: E2ESession, fakes: Fakes, condition: () => Promise<boolean>, what: string, timeoutMs: number): Promise<void> {
  await waitUntil(
    async () => {
      await passGpuWindow(session.page);
      return condition();
    },
    what,
    timeoutMs
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}\n${await describeState(session, fakes)}`);
  });
}

/** 知らせを待つ。GPU の負荷の窓が出たら通す。時間切れには様子を添える */
async function noticeWith(session: E2ESession, fakes: Fakes, matches: (message: string) => boolean, what: string, since: number): Promise<string> {
  const poll = setInterval(() => void passGpuWindow(session.page).catch(() => undefined), 500);
  try {
    return await waitForNotice(session, matches, what, { since, timeoutMs: 60_000 });
  } catch (error) {
    throw new Error(`${String(error)}\n${await describeState(session, fakes)}`);
  } finally {
    clearInterval(poll);
  }
}

/* ── 操作 ── */

/** 原稿を開いて Ctrl+Alt+T（この話の誤字脱字を検知）を押す */
async function pressTypoCheck(session: E2ESession): Promise<void> {
  const { page } = session;
  await clearNotifications(page);
  await activateTab(page, EPISODE).catch(() => undefined);
  const frame = await openEpisode(page, EPISODE, "改札を抜けて");
  await placeCaretAfter(frame, "静かだった。");
  await page.keyboard.press(CHECK_TYPOS_PRESS);
}

/** 検知を押し、量の確認を［実行］で進める */
async function startTypoCheck(session: E2ESession, fakes: Fakes): Promise<void> {
  const { page } = session;
  await pressTypoCheck(session);
  let first = "";
  await waitFor(
    session,
    fakes,
    async () => {
      const rows = await quickPickRows(page);
      first = rows[0]?.label ?? "";
      return [(await quickPickTitle(page)) ?? "", ...rows.map((row) => row.label)].join("\n").includes("件を処理します");
    },
    "誤字脱字の量の確認（件を処理します）が出る",
    30_000
  );
  expect(first, "確認の先頭は［実行］（Enter でそのまま走る）").toContain("実行");
  await page.keyboard.press("Enter");
}

/** 相手の窓が出るまで待って、その文を返す */
async function waitPeerWindow(session: E2ESession, fakes: Fakes): Promise<string> {
  let text = "";
  await waitFor(
    session,
    fakes,
    async () => {
      const window = await gateWindow(session.page);
      if (window?.kind !== "peer") return false;
      text = window.text;
      return true;
    },
    "もう一方の手元AIが載せている旨の窓が出る",
    60_000
  );
  return text;
}

async function waitTypoEnd(session: E2ESession, fakes: Fakes): Promise<void> {
  await waitFor(
    session,
    fakes,
    async () => (await actionLines(session)).some((line) => line.includes(TYPO_END) && line.includes("（失敗 0件")),
    "動作の記録に「誤字脱字検知を終了（失敗 0件）」が書かれる",
    60_000
  );
}

/** 「AI設定」を開いて Strata を選ぶ */
async function chooseStrata(session: E2ESession): Promise<void> {
  const { page } = session;
  await clearNotifications(page);
  await runCommand(page, "AI設定");
  await waitForQuickInput(page, PROVIDER_TITLE, 20_000);
  await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label.includes(STRATA_ROW)), `AIの選ぶ画面に「${STRATA_ROW}」が並ぶ`, 10_000);
  await pickQuickPickRow(page, STRATA_ROW);
}

/** 鍵の入力の窓を待ち、伏せ字の欄であることと、説明の文を確かめる */
async function waitKeyWindow(session: E2ESession, prompt: string): Promise<void> {
  const { page } = session;
  await waitForQuickInput(page, KEY_TITLE, 30_000);
  const type = await page.locator(".quick-input-widget input").first().getAttribute("type");
  expect(type, "鍵の入力欄が伏せ字（password）でない").toBe("password");
  expect(squeeze(await quickInputMessage(page)), "鍵の窓の説明").toContain(squeeze(prompt));
}

/* ── 件1〜4：取り合いの窓 ── */

test("取り合いの窓［このまま送る］：Strata が載せたまま Ollama で誤字脱字検知を始めると窓が出て、押すと Ollama へ送られて検知が終わる", async () => {
  const ollama = await startFakeOllama(answerFor);
  const strata = await startFakeStrata(answerFor);
  const fakes = { ollama, strata };
  try {
    engine = await startFakeStrataEngine();
    await withVsCode(
      "Strataを載せたままOllama（このまま送る）",
      [{ name: EPISODE, text: TEXT }],
      async (session) => {
        await startTypoCheck(session, fakes);
        const text = await waitPeerWindow(session, fakes);
        const expected = peerLoadWarning("ollama", [{ peer: "strata", models: [FAKE_STRATA_MODEL] }]);
        expect(text, "窓の本文").toContain(squeeze(expected.detail));
        for (const button of ["待つ", "このまま送る", "やめる"]) expect(text, `窓に［${button}］が無い`).toContain(button);
        expect(ollama.requests, "答える前に Ollama へ送った").toHaveLength(0);

        await pressDialogButton(session.page, "このまま送る");
        await waitTypoEnd(session, fakes);
        expect(ollama.requests.length, "［このまま送る］のあと Ollama へ届いていない").toBeGreaterThan(0);
        expect(strata.chats, "Strata へ生成を頼んだ").toHaveLength(0);
        const lines = await actionLines(session);
        expect(lines.some((line) => line.includes(`${PEER_CHOICE_LINE}「このまま送る」`)), "選んだ答えが記録に無い").toBe(true);
      },
      fakeOllamaLaunch(ollama, launchWith({ strata: strata.endpoint, ollama: ollama.endpoint }, "ollama"))
    );
  } finally {
    await engine?.stop();
    await strata.close();
    await ollama.close();
  }
});

test("取り合いの窓［待つ］：エンジンが居るあいだは送らず、居なくなると（口が loaded のままでも）Ollama へ送られて検知が終わる", async (context) => {
  await skipUnlessEngineCanBeAbsent(context);
  const ollama = await startFakeOllama(answerFor);
  const strata = await startFakeStrata(answerFor);
  const fakes = { ollama, strata };
  try {
    engine = await startFakeStrataEngine();
    await withVsCode(
      "Strataを載せたままOllama（待つ）",
      [{ name: EPISODE, text: TEXT }],
      async (session) => {
        await startTypoCheck(session, fakes);
        await waitPeerWindow(session, fakes);
        await pressDialogButton(session.page, "待つ");

        // 見直し（15秒ごと）を1回はさんでも、エンジンが居るうちは送らない
        const asked = strata.modelRequests.length;
        await waitFor(session, fakes, async () => strata.modelRequests.length > asked, "待っているあいだに Strata を見直す", 40_000);
        await holdsFor(
          async () => ollama.requests.length === 0 && (await dialogText(session.page)) === undefined,
          "待っているのに Ollama へ送ったか、窓がまた出た",
          3_000
        ).catch(async (error: unknown) => {
          throw new Error(`${String(error)}\n${await describeState(session, fakes)}`);
        });

        await engine?.stop();
        await waitFor(session, fakes, async () => ollama.requests.length > 0, "エンジンが居なくなったら Ollama へ送る", 60_000);
        await waitTypoEnd(session, fakes);
        const lines = await actionLines(session);
        expect(lines.some((line) => line.includes(PEER_FREE_LINE)), "待ちが明けた1行が記録に無い").toBe(true);
      },
      fakeOllamaLaunch(ollama, launchWith({ strata: strata.endpoint, ollama: ollama.endpoint }, "ollama"))
    );
  } finally {
    await engine?.stop();
    await strata.close();
    await ollama.close();
  }
}, 300_000);

test("逆向き：Ollama が載せたまま Strata で誤字脱字検知を始めると Ollama の名前で窓が出て、［このまま送る］で Strata へ送られる", async () => {
  const ollama = await startFakeOllama(answerFor, { loadedModels: [FAKE_OLLAMA_MODEL] });
  const strata = await startFakeStrata(answerFor);
  const fakes = { ollama, strata };
  try {
    await withVsCode(
      "Ollamaを載せたままStrata",
      [{ name: EPISODE, text: TEXT }],
      async (session) => {
        await startTypoCheck(session, fakes);
        const text = await waitPeerWindow(session, fakes);
        const expected = peerLoadWarning("strata", [{ peer: "ollama", models: [FAKE_OLLAMA_MODEL] }]);
        expect(text, "窓の本文").toContain(squeeze(expected.detail));
        expect(strata.chats, "答える前に Strata へ送った").toHaveLength(0);

        await pressDialogButton(session.page, "このまま送る");
        await waitTypoEnd(session, fakes);
        expect(strata.chats.filter((chat) => chat.structured).length, "検知の頼みが Strata へ届いていない").toBeGreaterThan(0);
        expect(ollama.requests, "Ollama へ生成を頼んだ").toHaveLength(0);
      },
      launchWith({ strata: strata.endpoint, ollama: ollama.endpoint }, "strata")
    );
  } finally {
    await strata.close();
    await ollama.close();
  }
});

test("Strata が自動で下ろしたあと（口は loaded と答えるが、エンジンが居ない）は、取り合いの窓を出さずに Ollama へ送る", async (context) => {
  await skipUnlessEngineCanBeAbsent(context);
  const ollama = await startFakeOllama(answerFor);
  const strata = await startFakeStrata(answerFor);
  const fakes = { ollama, strata };
  try {
    await withVsCode(
      "Strataが自動で下ろしたあとのOllama",
      [{ name: EPISODE, text: TEXT }],
      async (session) => {
        await startTypoCheck(session, fakes);
        await waitFor(
          session,
          fakes,
          async () => {
            const window = await gateWindow(session.page);
            if (window?.kind === "peer") throw new Error(`下ろしたあとなのに窓が出ました：${window.text}`);
            return (await actionLines(session)).some((line) => line.includes(TYPO_END) && line.includes("（失敗 0件"));
          },
          "窓を出さずに誤字脱字検知が終わる",
          60_000
        );
        expect(ollama.requests.length, "Ollama へ届いていない").toBeGreaterThan(0);
        // 「相手を見なかったから窓が出なかった」を通さない：loaded と答える口を読んだうえで、載せていないとみなしている
        const lines = await actionLines(session);
        const peerLines = lines.filter((line) => line.includes(PEER_LINE));
        expect(peerLines.some((line) => line.includes("Strata は載せていません") && line.includes("strata.exe")), `相手を見た記録：${JSON.stringify(peerLines)}`).toBe(true);
        expect(strata.modelRequests.length, "関所が Strata の口を読んでいない").toBeGreaterThan(0);
        expect(lines.filter((line) => line.includes(PEER_CHOICE_LINE)), "取り合いの窓が出た記録がある").toEqual([]);
      },
      fakeOllamaLaunch(ollama, launchWith({ strata: strata.endpoint, ollama: ollama.endpoint }, "ollama"))
    );
  } finally {
    await strata.close();
    await ollama.close();
  }
});

/* ── 件5：鍵 ── */

test("鍵：断られると伏せ字の窓で訊き、違う鍵は「受け付けませんでした」、正しい鍵でつながり、「キーの削除」でまた訊かれる。鍵の値は記録に出ない", async () => {
  // 作り物の鍵。製品が接頭辞で伏せる形（sk- など）を避け、「入れた鍵そのもの」を伏せる道を見る
  const rightKey = "e2eRightKey7Q4m2Zx81";
  const wrongKey = "e2eWrongKey5T9b3Lc60";
  let rejectChat = false;
  const strata = await startFakeStrata(
    (chat: FakeStrataChat) =>
      rejectChat ? { status: 401, body: JSON.stringify({ error: { message: `invalid api key: ${chat.authorization}` } }) } : answerFor(chat),
    { apiKey: rightKey }
  );
  const fakes = { strata };
  try {
    await withVsCode(
      "Strataの鍵",
      [{ name: EPISODE, text: TEXT }],
      async (session) => {
        const { page } = session;

        /* ── 鍵を入れていない → 断られて、伏せ字の窓が出る → 違う鍵 → 受け付けなかった知らせ ── */
        let since = Date.now();
        await chooseStrata(session);
        await waitKeyWindow(session, strataApiKeyAskPrompt(false));
        expect(strata.modelRequests.at(-1), "鍵が無いあいだの見出し").toBe("Bearer none");
        await answerInput(page, wrongKey);
        await noticeWith(session, fakes, (message) => message.includes(strataKeyRejectedMessage(true, 401)), "違う鍵で「受け付けませんでした」の知らせが出る", since);
        expect(strata.modelRequests.at(-1), "入れた鍵で試し直していない").toBe(`Bearer ${wrongKey}`);

        /* ── 選び直すと3つから選べる → 入力し直す → 正しい鍵でモデルの一覧へ進み、設定が済む ── */
        await chooseStrata(session);
        const kept = (await waitForQuickPick(page, KEY_KEPT_TITLE, 20_000)).map((row) => row.label);
        for (const label of ["登録済みのキーを使う", "キーを入力し直す", "キーの削除"]) expect(kept, "鍵の扱いの並び").toContain(label);
        await pickQuickPickRow(page, "キーを入力し直す");
        await waitForQuickInput(page, KEY_TITLE, 20_000);
        await answerInput(page, rightKey);
        await waitFor(
          session,
          fakes,
          async () => (await quickPickTitle(page)) === MODEL_TITLE && (await quickPickRows(page)).some((row) => row.label === FAKE_STRATA_MODEL),
          "正しい鍵でモデルの一覧が出る",
          30_000
        );
        await pickQuickPickRow(page, FAKE_STRATA_MODEL);
        const done = `${STRATA_ROW} / ${FAKE_STRATA_MODEL} を設定しました。`;
        await waitFor(
          session,
          fakes,
          async () => [...(await statusBarTexts(page)), ...(await notificationTexts(page))].some((text) => text.includes(done)),
          `「${done}」が出る`,
          60_000
        );
        expect(strata.chats.at(-1)?.authorization, "生成の試しの鍵").toBe(`Bearer ${rightKey}`);

        /*
          ── 鍵の値が記録に出ないか。**いちばん出やすい形を作る**：一覧は通り、生成だけ断られ、断りの本文に
          鍵がそのまま入っている（製品は断りの本文をログへ残す。実装ルール5）
        */
        rejectChat = true;
        since = Date.now();
        await clearNotifications(page);
        await runCommand(page, "AI接続確認");
        await noticeWith(session, fakes, (message) => message.includes("実際の生成に失敗しました"), "接続確認で、生成が断られた知らせが出る", since);
        rejectChat = false;
        await waitFor(session, fakes, async () => (await actionLines(session)).some((line) => line.includes("invalid api key")), "断りの本文が動作の記録に残る", 15_000);

        /* ── キーの削除 → 鍵なしに戻り、また訊かれる → 取りやめると「まだ入っていません」の知らせ ── */
        since = Date.now();
        await chooseStrata(session);
        await waitForQuickPick(page, KEY_KEPT_TITLE, 20_000);
        await pickQuickPickRow(page, "キーの削除");
        await waitKeyWindow(session, strataApiKeyAskPrompt(false));
        expect(strata.modelRequests.at(-1), "消したあとも鍵を送っている").toBe("Bearer none");
        await page.keyboard.press("Escape");
        await waitQuickInputClosed(page, "鍵の窓が閉じる");
        await noticeWith(session, fakes, (message) => message.includes(strataKeyRejectedMessage(false, 401)), "鍵が入っていない旨の知らせが出る", since);

        // 知らせの記録は1秒まとめて書かれるので、書き終わりを待ってから読む
        await page.waitForTimeout(2_000);
        const records = await recordedTexts(session);
        expect(records.length, "読む記録が無い").toBeGreaterThan(0);
        for (const key of [rightKey, wrongKey]) {
          const leaked = records.filter(({ text }) => text.includes(key)).map(({ file }) => path.relative(session.root, file));
          expect(leaked, "鍵の値が残っている記録").toEqual([]);
        }
      },
      launchWith({ strata: strata.endpoint }, undefined)
    );
  } finally {
    await strata.close();
  }
}, 300_000);

/* ── 件6：止まっている ── */

test("止まっている：宛先に誰もいないと「届きません」か「Strata が動いていません」の知らせが出て、記録の港も死んでいれば宛先の設定は変わらない", async () => {
  const [port, loggedPort] = await unusedPorts(2);
  const endpoint = `http://127.0.0.1:${port}/v1`;
  const loggedOrigin = `http://127.0.0.1:${loggedPort}`;
  // Strata のアプリの起動の記録（作り物）。この港にも誰もいない
  const logs = path.join(localAppData, "Strata", "logs");
  await mkdir(logs, { recursive: true });
  await writeFile(path.join(logs, "desktop-e2e.log"), `[host] strata host  ·  ${loggedOrigin}\n`, "utf8");

  await withVsCode(
    "止まっているStrata",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const settingsFile = path.join(session.root, "user-data", "User", "settings.json");
      const savedEndpoint = async (): Promise<unknown> =>
        (JSON.parse(await readFile(settingsFile, "utf8")) as Record<string, unknown>)["novelai.strata.endpoint"];

      /* ── 機能から：検知を押すと、送る前に止まって知らせが出る ── */
      let since = Date.now();
      await pressTypoCheck(session);
      const unreachable = squeeze(aiUnavailableMessage("", STRATA_ROW, "unreachable"));
      await noticeWith(
        session,
        {},
        (message) => squeeze(message).includes(unreachable) || message.includes("Strata が動いていません"),
        "「…に届きません」か「Strata が動いていません」の知らせが出る",
        since
      );

      /* ── 接続の確認から：宛先と、記録から探した旨が出る ── */
      since = Date.now();
      await clearNotifications(session.page);
      await runCommand(session.page, "AI接続確認");
      const expected = squeeze(strataNotRunningMessage(endpoint, true, true));
      await noticeWith(session, {}, (message) => squeeze(message).includes(expected), "「Strata が動いていません（宛先）」の知らせが出る", since);

      if (process.platform === "win32") {
        // 作者の本物の記録でなく、上で置いた記録を読んだ（`LOCALAPPDATA` の付け替えが届いている）
        await waitFor(
          session,
          {},
          async () => (await recordedTexts(session)).some(({ text }) => text.includes(`起動の記録の口（${strataEndpointOrigin(loggedOrigin)}）`)),
          "置いた記録の港を確かめた1行が残る",
          15_000
        );
      }
      await holdsFor(async () => (await savedEndpoint()) === endpoint, `宛先の設定（${endpoint}）`, 3_000);
    },
    launchWith({ strata: endpoint }, "strata")
  );
});

/* ── 件7：メモリの案内 ── */

test("メモリの案内：Strata の生成が 500 で失敗し、Ollama も動いていると、失敗の知らせに「閉じてメモリを空けると動くことがあります」が付く", async () => {
  const ollama = await startFakeOllama(answerFor);
  const strata = await startFakeStrata(() => ({ status: 500, body: JSON.stringify({ error: { message: "e2e failure" } }) }));
  const fakes = { ollama, strata };
  try {
    await withVsCode(
      "Strataの失敗とメモリの案内",
      [{ name: EPISODE, text: TEXT }],
      async (session) => {
        const since = Date.now();
        await clearNotifications(session.page);
        await runCommand(session.page, "冒頭診断");
        const notice = await noticeWith(session, fakes, (message) => message.includes("冒頭診断に失敗しました"), "「冒頭診断に失敗しました」の知らせが出る", since);
        expect(squeeze(notice), "失敗の知らせにメモリの案内が無い").toContain(squeeze(strataMemoryHint(["Ollama"])));
        expect(notice, "状態番号が無い").toContain("HTTP 500");
        expect(strata.chats.length, "生成が Strata へ届いていない").toBeGreaterThan(0);
        expect(ollama.requests, "Ollama へ生成を頼んだ").toHaveLength(0);
      },
      launchWith({ strata: strata.endpoint, ollama: ollama.endpoint }, "strata")
    );
  } finally {
    await strata.close();
    await ollama.close();
  }
});
