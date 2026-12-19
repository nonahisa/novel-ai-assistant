/**
 * 矛盾検知（事実の照合）の［これは意図的］と見送りの記憶を、画面から押して通す
 * （画面の自動テスト、設計書6.88.8・6.113）。実機確認リスト「1.16.0 矛盾検知（事実の照合）の
 * ［これは意図的］」の3項目と、「1.15.6」の見送り済みの1項目を移した（作者の指示 2026-12-19）。
 *
 * 見張ること：
 * 1. 提案パネルの「矛盾（事実の照合）」の1件で［これは意図的］を押すと、行が「意図的」の灰色になって
 *    下へ寄り、校正・メモパネルからも消える。もう一度走らせると、その1件は出ず、完了の知らせに
 *    「意図的と登録済みの 1件は出していません」と出る
 * 2. 「指摘対象外管理」の一覧に、語の下へ「〇〇の△△」と両側の値が並び、選んで外せる。
 *    外してもう一度走らせると、その1件がまた出る
 * 3. 押したときの知らせが、髪の色では「別の話でも出しません」、死亡後の登場では
 *    「効くのはこの場面（第〇話と第〇話の組）だけ」と出て、一覧の「どの話でも」「この場面だけ」と合う
 * 4. 出た指摘を［見送る］で1件退け、VS Code を起こし直してもう一度走らせると、提案パネルにも
 *    校正・メモパネルにも未処理で並ばず、完了の知らせに「見送り済みの 1件は出していません」と出る
 *
 * **本物の AI は呼ばない。** 偽の Ollama が、頼みの種類（事実の取り出し／確かめ）を system の文で
 * 見分けて決まった答えを返す（形は単体テスト `checkFactContradictionsFlow.test.ts` から写した）。
 * 取り出す事実：文佳の髪の色（第1話 銀髪／第3話 黒髪）と、春人の死亡（第2話）・その後の登場（第4話）。
 * 機械の照合が「髪の色（どの話でも）」と「死亡後の登場（この場面だけ）」の2件を挙げる。
 * 答えの出来は見えない（それは AI の測定の仕事）。ここで見るのは、押した道の配線と画面と台帳。
 *
 * 確かめる順は、ファイル（`設定/allowed_fact_contradictions.json`・`.aiwriter/findings.jsonl`）→ 画面。
 * 2回目以降の検知はチャンクの覚えが効いて偽の AI へ頼まないことがあるので、頼みの数は
 * 件の頭からの増えた分だけを失敗の文に添える（数では確かめない）。
 *
 * 手元の Strata の行き先は誰もいない港へ向ける（作者の Strata へ問い合わせない）。
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { DEFAULT_SETTINGS_DIR } from "../../src/models/types";
import {
  describeFakeRequests,
  fakeOllamaLaunch,
  passLocalAiGate,
  startFakeOllama,
  type FakeOllama,
  type FakeOllamaRequest,
} from "./support/fakeOllama";
import { readListedJson } from "./support/fileSettle";
import { memoPanelFrame } from "./support/manuscriptFrame";
import { recordedNotices } from "./support/noticeRecord";
import { runCommand } from "./support/quickInput";
import { OPEN_PROPOSALS_LAUNCH, OPEN_PROPOSALS_PRESS, proposalPanelFrame } from "./support/sampleFinding";
import { restartVsCode, withVsCode, type E2ESession, type FixtureEpisode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  clearNotifications,
  dialogText,
  notificationTexts,
  pickQuickPickRow,
  pressDialogButton,
  pressWorkbenchKey,
  quickInputWaitContext,
  quickPickRows,
  quickPickTitle,
  quickPickWidgetText,
  statusBarTexts,
} from "./support/workbenchDom";

/** 4つの話。事実は下の `FACTS` が決める（本文の行を探して行番号を付ける） */
const EPISODES: FixtureEpisode[] = [
  { name: "001_出会い.txt", text: "　出会い。\n　文佳の髪は銀髪だった。\n　春人は港で待っていた。\n" },
  { name: "002_嵐.txt", text: "　嵐。\n　春人は嵐の海で息を引き取った。\n" },
  { name: "003_再会.txt", text: "　再会。\n　文佳の髪は黒髪だった。\n" },
  { name: "004_朝.txt", text: "　朝。\n　春人は笑って手を振った。\n" },
];

/** 髪の色の食い違いの引用（後ろの話の行）と、死亡後の登場の引用（後ろの話の行） */
const HAIR_QUOTE = "文佳の髪は黒髪だった";
const DEATH_QUOTE = "春人は笑って手を振った";

interface FactSpec {
  needle: string;
  subject: string;
  predicate: string;
  value: string;
  kind: "static" | "state" | "event";
}

const FACTS: FactSpec[] = [
  { needle: "文佳の髪は銀髪", subject: "文佳", predicate: "髪の色", value: "銀髪", kind: "static" },
  { needle: "文佳の髪は黒髪", subject: "文佳", predicate: "髪の色", value: "黒髪", kind: "static" },
  { needle: "春人は嵐の海で息を引き取った", subject: "春人", predicate: "死亡", value: "息を引き取った", kind: "event" },
  { needle: "春人は笑って手を振った", subject: "春人", predicate: "表情", value: "笑っていた", kind: "state" },
];

/** 見送りの件は、髪の色の1件だけを出す（死亡の話を置かない） */
const HAIR_ONLY_EPISODES: FixtureEpisode[] = [EPISODES[0], EPISODES[2]];
const HAIR_ONLY_FACTS = FACTS.slice(0, 2);

const VERIFY_ADOPT = JSON.stringify({
  verdict: "採用",
  reason: "",
  explanation: "どちらも地の文で、両立しない",
  confidence: "high",
});

/**
 * 偽の AI の答え。事実の取り出しは、送られた本文（行番号つき）から語を含む行を探して組む
 * （行番号を決め打ちしない。話ごとに切られても、まとめて送られても同じ答えになる）
 */
function answerWith(facts: readonly FactSpec[]): (request: FakeOllamaRequest) => string {
  return (request) => {
    if (request.system.includes("本文にこう書いてある")) {
      const lines = request.user.split("\n");
      const found = facts.flatMap((spec) => {
        const line = lines.find((text) => /^\d+: /.test(text) && text.includes(spec.needle));
        if (line === undefined) return [];
        const number = parseInt(line.split(":")[0], 10);
        return [
          {
            line_start: number,
            line_end: number,
            subject: spec.subject,
            predicate: spec.predicate,
            value: spec.value,
            kind: spec.kind,
            story_time: null,
            modality: "narration",
            pov: null,
            speaker: null,
            topic: null,
          },
        ];
      });
      return JSON.stringify({ facts: found });
    }
    if (request.system.includes("突き合わせる校閲者")) return VERIFY_ADOPT;
    // ほかの頼み（来ないはず）。落ちた文で見えるよう、空の答えを返す
    return "{}";
  };
}

let fake: FakeOllama;
let fakeHairOnly: FakeOllama;
beforeAll(async () => {
  fake = await startFakeOllama(answerWith(FACTS));
  fakeHairOnly = await startFakeOllama(answerWith(HAIR_ONLY_FACTS));
});
afterAll(async () => {
  await fake.close();
  await fakeHairOnly.close();
});

/** 手元の Strata の行き先を誰もいない港へ（作者の Strata へ問い合わせない） */
const NO_STRATA = { "novelai.strata.endpoint": "http://127.0.0.1:9/v1" };

function launchFor(ai: FakeOllama) {
  return fakeOllamaLaunch(ai, { ...OPEN_PROPOSALS_LAUNCH, settings: NO_STRATA });
}

const allowedFile = (session: E2ESession): string =>
  path.join(session.workFolder, DEFAULT_SETTINGS_DIR, "allowed_fact_contradictions.json");

interface AllowedEntry {
  key: string;
  scope: string;
  subject: string;
  predicate: string;
  before: string;
  after: string;
  beforeChapter: number | null;
  afterChapter: number | null;
}

async function allowedEntries(session: E2ESession): Promise<AllowedEntry[]> {
  const parsed = await readListedJson<{ entries?: AllowedEntry[] }>(allowedFile(session));
  return parsed?.entries ?? [];
}

/** 画面のどこかに出ている知らせの文（ステータスバー・右下・記録）。`since` より後の分 */
async function visibleNotices(session: E2ESession, since: number): Promise<string[]> {
  const recorded = (await recordedNotices(session))
    .filter((entry) => Date.parse(entry.at) >= since - 1_000)
    .map((entry) => entry.message);
  return [...(await statusBarTexts(session.page)), ...(await notificationTexts(session.page)), ...recorded];
}

/**
 * `includes` の字を含む知らせが出るまで待って、その文を返す。
 * **完了の知らせ（`notifyDone`）はステータスバーに6秒だけ出る**ので、間を空けずに見る
 */
async function waitForText(session: E2ESession, includes: string, label: string, since: number): Promise<string> {
  let found = "";
  await waitUntil(
    async () => {
      found = (await visibleNotices(session, since)).find((text) => text.includes(includes)) ?? "";
      return found !== "";
    },
    label,
    30_000
  ).catch(async (error: unknown) => {
    const seen = (await visibleNotices(session, since)).map((text) => text.replace(/\s+/g, " ").slice(0, 200));
    throw new Error(`${String(error)}（探した字：「${includes}」／出ていた知らせ：${JSON.stringify(seen)}）`);
  });
  return found;
}

/**
 * 「矛盾検知（事実の照合）」を走らせ、確認の窓を通して、完了の知らせの文を返す。
 * 手元のAIの関所と、処理量の確認（［実行］）は、出たら通す
 */
async function runFactCheck(session: E2ESession, since: { fake: FakeOllama }): Promise<string> {
  const { page } = session;
  await clearNotifications(page);
  const started = Date.now();
  const before = since.fake.requests.length;
  await runCommand(page, "矛盾検知（事実の照合）");
  let notice = "";
  await waitUntil(
    async () => {
      await passLocalAiGate(page);
      const title = await quickPickTitle(page);
      if (title !== undefined) {
        const rows = await quickPickRows(page);
        if (rows.some((row) => row.label === "実行")) await pickQuickPickRow(page, "実行");
      }
      const toasts = await notificationTexts(page);
      const recorded = (await recordedNotices(session))
        .filter((entry) => Date.parse(entry.at) >= started - 1_000)
        .map((entry) => entry.message);
      notice =
        [...toasts, ...[...recorded].reverse()].find(
          (text) => text.includes("矛盾検知（事実の照合）が完了しました") || text.includes("矛盾検知（事実の照合）は一部を処理できませんでした")
        ) ?? "";
      return notice !== "";
    },
    "矛盾検知（事実の照合）の完了の知らせが出る",
    120_000
  ).catch(async (error: unknown) => {
    throw new Error(
      `${String(error)}（${describeFakeRequests(since.fake.requests, before)}／${await quickInputWaitContext(page)}／` +
        `知らせ：${JSON.stringify((await visibleNotices(session, started)).map((text) => text.slice(0, 200)))}）`
    );
  });
  // 知らせの記録は1秒まとめて書かれる。書き終わるまで待たないと、次の回の「前から有る数」に
  // この回の知らせが入らず、次の回がこの回の知らせを自分のものと取り違える
  await waitUntil(
    async () => (await recordedNotices(session)).some((entry) => entry.message === notice),
    "完了の知らせが記録ファイルへ書かれる",
    30_000
  );
  if (notice.includes("一部を処理できませんでした")) {
    throw new Error(`矛盾検知（事実の照合）が一部失敗しました：${notice.slice(0, 400)}（${describeFakeRequests(since.fake.requests, before)}）`);
  }
  return notice;
}

/** 提案パネルを前に出して、矛盾の行が並んだ面を返す。`quotes` の引用がそろうまで待つ */
async function openProposalsWith(session: E2ESession, quotes: readonly string[]): Promise<Frame> {
  const { page } = session;
  let panel: Frame | undefined;
  await waitUntil(
    async () => {
      // 後ろへ回った面の部品は押せないので、毎回、前へ出す
      await pressWorkbenchKey(page, OPEN_PROPOSALS_PRESS);
      panel = await proposalPanelFrame(page);
      if (!panel) return false;
      const shown = await excerptsInOrder(panel);
      return quotes.every((quote) => shown.some((text) => text.includes(quote)));
    },
    `提案パネルに矛盾の行（${quotes.join("・")}）が並ぶ`,
    30_000
  ).catch(async (error: unknown) => {
    const text = panel ? await panel.evaluate(() => document.body.innerText).catch(() => "") : "（提案パネルが開いていません）";
    throw new Error(`${String(error)}（提案パネル：${JSON.stringify(text.replace(/\s+/g, " ").slice(0, 600))}）`);
  });
  if (!panel) throw new Error("提案パネルが見つかりません");
  return panel;
}

/** 提案パネルの矛盾の行の引用を、並んだ順に */
async function excerptsInOrder(panel: Frame): Promise<string[]> {
  return panel.evaluate(() =>
    Array.from(document.querySelectorAll(".issue.contradiction")).map((row) => row.querySelector(".quote")?.textContent ?? "")
  );
}

/**
 * 登録済みの行は、提案パネルに灰色（fixed・「意図的」）で残るのが正しい。
 * 「行が無い」ではなく、未処理として並んでいない（［これは意図的］［見送る］が無い）ことを見る
 */
async function expectStillGrey(panel: Frame, quote: string, name: string): Promise<void> {
  const card = cardOf(panel, quote);
  if ((await card.count()) === 0) return;
  expect(await card.first().getAttribute("class"), `${name}が灰色（fixed）でなく未処理で並んでいます`).toContain("fixed");
  expect(await card.locator('button[data-action="markIntentional"]').count(), `${name}に［これは意図的］が残っています`).toBe(0);
  expect(await card.locator('button[data-action="dismiss"]').count(), `${name}に［見送る］が残っています`).toBe(0);
}

function cardOf(panel: Frame, quote: string) {
  return panel.locator(".issue.contradiction", { has: panel.locator(".quote", { hasText: quote }) });
}

/** 校正・メモパネルの面（開いていなければ「校正・メモパネルを開く」で開く） */
async function memoFrame(session: E2ESession): Promise<Frame> {
  let memo = await memoPanelFrame(session.page);
  if (!memo) {
    await runCommand(session.page, "校正・メモパネルを開く");
    await waitUntil(async () => (memo = await memoPanelFrame(session.page)) !== undefined, "校正・メモパネルが開く", 30_000);
  }
  if (!memo) throw new Error("校正・メモパネルが見つかりません");
  return memo;
}

/** 校正・メモパネルに並んだ［これは意図的］つきの行（＝事実の照合の未処理の行）の数 */
async function memoFactRows(memo: Frame): Promise<number> {
  return memo.evaluate(() => document.querySelectorAll('button[data-act="markIntentional"]').length);
}

/** 校正・メモパネルの未処理の事実の照合の行が `count` 件になるまで待つ */
async function waitMemoFactRows(session: E2ESession, count: number, label: string): Promise<void> {
  let memo: Frame | undefined;
  let last = -1;
  await waitUntil(
    async () => {
      memo = await memoFrame(session);
      last = await memoFactRows(memo);
      return last === count;
    },
    label,
    30_000
  ).catch(async (error: unknown) => {
    const text = memo ? await memo.evaluate(() => document.body.innerText).catch(() => "") : "";
    throw new Error(`${String(error)}（いまの行数：${last}／校正・メモパネル：${JSON.stringify(text.replace(/\s+/g, " ").slice(0, 500))}）`);
  });
}

/** 「指摘対象外管理」の一覧を開き、意図的とした食い違いの行が出るまで待つ。行を返す */
async function openKeepWords(page: Page): Promise<void> {
  await runCommand(page, "指摘対象外管理");
  await waitUntil(async () => ((await quickPickTitle(page)) ?? "").includes("指摘対象外の語"), "「指摘対象外管理」の一覧が出る", 15_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（${await quickInputWaitContext(page)}）`);
    }
  );
}

test("［これは意図的］で行が灰色になって下へ寄り、次の検知では出ず、一覧から外すとまた出る。知らせの範囲の文が一覧の範囲と合う", async () => {
  await withVsCode(
    "事実の照合の意図的",
    EPISODES,
    async (session) => {
      const { page } = session;

      /* ── 1回目の検知：髪の色と死亡後の登場の2件が提案パネルに並ぶ ── */
      await runFactCheck(session, { fake });
      let panel = await openProposalsWith(session, [HAIR_QUOTE, DEATH_QUOTE]);
      expect(await panel.locator("#category").innerText(), "提案パネルの分類が「矛盾」ではありません").toContain("矛盾");
      expect(await cardOf(panel, HAIR_QUOTE).locator('button[data-action="markIntentional"]').count(), "髪の色の行に［これは意図的］がありません").toBe(1);
      expect(await cardOf(panel, DEATH_QUOTE).locator('button[data-action="markIntentional"]').count(), "死亡後の登場の行に［これは意図的］がありません").toBe(1);
      // 校正・メモパネルにも2件並ぶ
      await waitMemoFactRows(session, 2, "校正・メモパネルに事実の照合の未処理の2件が並ぶ");

      /* ── 髪の色で［これは意図的］：知らせ（どの話でも）→ 台帳 → 画面 ── */
      const hairPressed = Date.now();
      panel = await openProposalsWith(session, [HAIR_QUOTE]);
      await cardOf(panel, HAIR_QUOTE).locator('button[data-action="markIntentional"]').click();
      const hairNotice = await waitForText(session, "文佳の髪の色」の食い違いを意図的として登録しました", "髪の色の［これは意図的］の知らせが出る", hairPressed);
      expect(hairNotice, "髪の色の知らせに「別の話でも出しません」がありません").toContain("別の話でも出しません");
      expect(hairNotice, "髪の色の知らせに死亡後の登場の文が混ざっています").not.toContain("効くのはこの場面");

      // 台帳（ファイル）が先
      await waitUntil(async () => (await allowedEntries(session)).length === 1, "台帳に1件の登録が書かれる", 15_000);
      const [hairEntry] = await allowedEntries(session);
      expect(hairEntry.scope, "髪の色の登録の範囲が「どの話でも（value）」ではありません").toBe("value");
      expect(hairEntry.subject).toBe("文佳");
      expect(hairEntry.predicate).toBe("髪の色");
      expect([hairEntry.before, hairEntry.after].sort(), "両側の値が台帳に残っていません").toEqual(["銀髪", "黒髪"]);

      // 画面：灰色の「意図的」・下へ寄る・校正・メモパネルから消える
      panel = await openProposalsWith(session, [HAIR_QUOTE, DEATH_QUOTE]);
      const hairCard = cardOf(panel, HAIR_QUOTE);
      await waitUntil(async () => (await hairCard.locator(".reason").allInnerTexts()).some((text) => text.includes("意図的")), "髪の色の行に灰色の「意図的」の印が出る", 15_000);
      expect(await hairCard.getAttribute("class"), "髪の色の行が灰色（fixed）になっていません").toContain("fixed");
      expect(await hairCard.locator('button[data-action="markIntentional"]').count(), "意図的にした行にまだ［これは意図的］が残っています").toBe(0);
      const order = await excerptsInOrder(panel);
      expect(order[order.length - 1], `意図的にした行が下へ寄っていません：${JSON.stringify(order)}`).toContain(HAIR_QUOTE);
      await waitMemoFactRows(session, 1, "校正・メモパネルから意図的にした行が消え、死亡後の登場の1件だけが残る");

      /* ── もう一度走らせる：その1件は出ず、完了の知らせに件数が出る ── */
      const second = await runFactCheck(session, { fake });
      expect(second, "完了の知らせに「意図的と登録済みの 1件は出していません」がありません").toContain("意図的と登録済みの 1件は出していません");
      panel = await openProposalsWith(session, [DEATH_QUOTE]);
      await expectStillGrey(panel, HAIR_QUOTE, "登録した髪の色の行");
      await waitMemoFactRows(session, 1, "2回目のあとも、校正・メモパネルは死亡後の登場の1件だけ");

      /* ── 死亡後の登場で［これは意図的］：知らせ（この場面だけ）→ 台帳 ── */
      const deathPressed = Date.now();
      await cardOf(panel, DEATH_QUOTE).locator('button[data-action="markIntentional"]').click();
      const deathNotice = await waitForText(session, "春人の死亡」の食い違いを意図的として登録しました", "死亡後の登場の［これは意図的］の知らせが出る", deathPressed);
      expect(deathNotice, "死亡後の登場の知らせに「効くのはこの場面（第2話と第4話の組）だけ」がありません").toContain("効くのはこの場面（第2話と第4話の組）だけ");
      expect(deathNotice, "死亡後の登場の知らせに髪の色の文が混ざっています").not.toContain("別の話でも出しません");
      await waitUntil(async () => (await allowedEntries(session)).length === 2, "台帳に2件目の登録が書かれる", 15_000);
      const deathEntry = (await allowedEntries(session)).find((entry) => entry.scope === "scene");
      expect(deathEntry, "死亡後の登場の登録の範囲が「この場面だけ（scene）」ではありません").toBeDefined();
      expect([deathEntry?.beforeChapter, deathEntry?.afterChapter]).toEqual([2, 4]);

      /* ── 「指摘対象外管理」：両側の値と範囲が並び、知らせの文と合う ── */
      await openKeepWords(page);
      const rows = await quickPickRows(page);
      const hairRow = rows.find((row) => row.label.includes("文佳の髪の色"));
      const deathRow = rows.find((row) => row.label.includes("春人の死亡"));
      expect(hairRow, `一覧に「文佳の髪の色」の行がありません：${JSON.stringify(rows)}`).toBeDefined();
      expect(deathRow, `一覧に「春人の死亡」の行がありません：${JSON.stringify(rows)}`).toBeDefined();
      expect(hairRow?.description, "髪の色の行が「どの話でも」になっていません").toContain("どの話でも");
      expect(deathRow?.description, "死亡後の登場の行が「この場面だけ」になっていません").toContain("この場面だけ");
      const listText = (await quickPickWidgetText(page)).replace(/\s+/g, " ");
      expect(listText, `髪の色の両側の値が並んでいません：${listText}`).toMatch(/第1話：銀髪 ／ 第3話：黒髪/);
      expect(listText, `死亡後の登場の両側が並んでいません：${listText}`).toContain("第2話：");
      expect(listText).toContain("第4話：");

      /* ── 髪の色を外す：確認の窓 → 台帳から消える → 検知し直すとまた出る ── */
      await pickQuickPickRow(page, "文佳の髪の色");
      await waitUntil(async () => ((await dialogText(page)) ?? "").includes("外しますか"), "外す確認の窓が出る", 10_000);
      await pressDialogButton(page, "外す");
      await waitUntil(async () => (await allowedEntries(session)).length === 1, "台帳から髪の色の登録が消える", 15_000);
      expect((await allowedEntries(session))[0].scope, "外したのが死亡後の登場のほうです").toBe("scene");
      // 一覧に戻っている（外した行が消えている）ので閉じる
      await waitUntil(async () => !(await quickPickRows(page)).some((row) => row.label.includes("文佳の髪の色")), "一覧から髪の色の行が消える", 15_000);
      await pickQuickPickRow(page, "閉じる");

      const third = await runFactCheck(session, { fake });
      // 死亡後の登場だけが、まだ登録済みで出ない
      expect(third, "完了の知らせに「意図的と登録済みの 1件は出していません」（死亡後の登場）がありません").toContain("意図的と登録済みの 1件は出していません");
      panel = await openProposalsWith(session, [HAIR_QUOTE]);
      const hairAgain = cardOf(panel, HAIR_QUOTE);
      expect(
        await hairAgain.locator('button[data-action="markIntentional"]').count(),
        `外したあとの検知で、髪の色の1件が未処理で並びません（行：${JSON.stringify((await hairAgain.first().evaluate((el) => `${el.className} ${el.textContent}`)).slice(0, 300))}）`
      ).toBe(1);
      await expectStillGrey(panel, DEATH_QUOTE, "登録したままの死亡後の登場の行");
      await waitMemoFactRows(session, 1, "外したあと、校正・メモパネルに髪の色の1件がまた並ぶ");

      /* ── 本文は書き換わらない ── */
      for (const episode of EPISODES) {
        const text = (await readFile(path.join(session.manuscriptFolder, episode.name), "utf8")).replace(/\r\n/g, "\n");
        expect(text, `${episode.name} が書き換わりました`).toBe(episode.text);
      }
    },
    launchFor(fake)
  );
});

test("見送った指摘は、VS Code を起こし直してからの検知でも、提案パネルにも校正・メモパネルにも出ず、完了の知らせに件数が出る", async () => {
  await withVsCode(
    "事実の照合の見送りの記憶",
    HAIR_ONLY_EPISODES,
    async (session) => {
      await runFactCheck(session, { fake: fakeHairOnly });
      let panel = await openProposalsWith(session, [HAIR_QUOTE]);

      // ［見送る］→ 置き場（ファイル）に退けた判断が書かれる → 画面
      await cardOf(panel, HAIR_QUOTE).locator('button[data-action="dismiss"]').click();
      const findingsFile = path.join(session.workFolder, ".aiwriter", "findings.jsonl");
      await waitUntil(
        async () => {
          const raw = await readFile(findingsFile, "utf8").catch(() => "");
          return raw.split("\n").some((line) => line.includes('"dismissed"'));
        },
        "置き場に［見送る］の判断が書かれる",
        20_000
      ).catch(async (error: unknown) => {
        const files = await readdir(path.join(session.workFolder, ".aiwriter")).catch(() => [] as string[]);
        throw new Error(`${String(error)}（.aiwriter の中：${JSON.stringify(files)}）`);
      });
      // 台帳に「意図的」の登録は無い（見送りと意図的を取り違えない）
      expect(await allowedEntries(session), "見送っただけなのに意図的の登録が入りました").toEqual([]);
      await waitMemoFactRows(session, 0, "見送ったあと、校正・メモパネルに未処理の事実の照合の行が無い");

      /* ── VS Code を起こし直す（同じ作品・同じ保管庫） ── */
      await restartVsCode(session);
      await clearNotifications(session.page);
      const notice = await runFactCheck(session, { fake: fakeHairOnly });
      expect(notice, "完了の知らせに「見送り済みの 1件は出していません」がありません").toContain("見送り済みの 1件は出していません");

      // 提案パネルに未処理の行が並ばない（パネルが開いても、髪の色の行に［見送る］の押し口が無い）
      // 起こし直したあとは古い page が使えない。session.page を読み直す
      const fresh = session.page;
      await pressWorkbenchKey(fresh, OPEN_PROPOSALS_PRESS);
      await waitUntil(async () => (await proposalPanelFrame(fresh)) !== undefined, "提案パネルが開く", 30_000);
      panel = (await proposalPanelFrame(fresh)) as Frame;
      expect(await cardOf(panel, HAIR_QUOTE).locator('button[data-action="dismiss"]').count(), "見送った指摘が提案パネルに未処理で並んでいます").toBe(0);
      await waitMemoFactRows(session, 0, "起こし直したあとも、校正・メモパネルに見送った指摘が並ばない");
    },
    launchFor(fakeHairOnly)
  );
});
