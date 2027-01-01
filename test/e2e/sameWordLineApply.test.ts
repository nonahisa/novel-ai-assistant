/**
 * 同じ語・同じ記号が1行に並ぶ行で、提案パネルの［適用］・［戻す］が「指した所だけ」に効く
 * （画面の自動テスト、設計書6.8.9・6.96.5・6.113。1.17.2 の直し）。
 *
 * 指摘の原文（`original`）は、同じ語が並ぶ行では手前の語を含む窓になる。当てる側が窓の中で
 * 最初に出る語を替えていたので、3つめの指摘が1つめの語を書き換え、「え……あ…」の後ろの「…」が
 * 正しい「……」を「………」に崩していた。単体テストは本文の読み書きを偽物にしているので、
 * 本物の拡張機能ホスト・本物のファイルで見張る。
 *
 * 1. 表記ゆれ：「よい、よい、よい」の行を本物の検知（Ctrl+Alt+H）にかけ、提案パネルの
 *    「（この行の3つめ）」の行だけ［適用］→ 3つめだけが替わる。続けて1つめ→ 2つめだけが元のまま。
 *    3つめの［戻す］→ 3つめだけが戻る
 * 2. 文章作法（「…」の数）：「え……あ…」の行の、後ろの「…」の指摘だけ［適用］→「え……あ……」。
 *    前の「……」は変わらない
 *
 * **AI は呼ばない。** 1 は規則だけの検知。2 の検知は誤字脱字の検知（AI を呼ぶ）の中で走るので、
 * 見本の指摘を `findings.jsonl` へ製品と同じ形で置く。同じ行に同じ記号があるので、行ぜんたいを
 * 原文にして位置の欄を付けた形（`models/targetOffset.ts`。ファイルには `targetAt` で書く）。
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Locator, Page } from "playwright-core";
import { expect, test } from "vitest";
import { findingId } from "../../src/models/finding";
import { STORED_TARGET_PLACEHOLDER } from "../../src/models/targetOffset";
import { CHECK_NOTATION_PRESS } from "./support/keys";
import { openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { OPEN_PROPOSALS_LAUNCH, OPEN_PROPOSALS_PRESS, proposalPanelFrame } from "./support/sampleFinding";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import {
  acceptQuickPick,
  activeTabNames,
  clearNotifications,
  dialogText,
  notificationTexts,
  pickQuickPickRow,
  pressWorkbenchKey,
  quickPickRows,
  quickPickTitle,
  toggleQuickPickRow,
  waitForQuickPick,
} from "./support/workbenchDom";

/** 本文のファイルを読む（`\r\n` は `\n` に揃える。書き換えの合間で無いときは空） */
async function fileText(session: E2ESession, episode: string): Promise<string> {
  const raw = await readFile(path.join(session.manuscriptFolder, episode), "utf8").catch(() => "");
  return raw.replace(/\r\n/g, "\n");
}

/** 失敗の文へ添える、パネルの行・ボタン・知らせ・本文 */
async function detail(page: Page, panel: Frame | undefined, session: E2ESession, episode: string): Promise<string> {
  const rows = panel ? await panel.locator("#list .issue").allInnerTexts().catch(() => [] as string[]) : [];
  const buttons = panel ? await panel.locator("#list button").allInnerTexts().catch(() => [] as string[]) : [];
  return (
    `（パネルの行：${JSON.stringify(rows.map((row) => row.replace(/\s+/g, " ")))}` +
    `／ボタン：${JSON.stringify(buttons.map((text) => text.trim()))}` +
    `／知らせ：${JSON.stringify(await notificationTexts(page).catch(() => []))}` +
    `／窓：${JSON.stringify(await dialogText(page).catch(() => undefined))}` +
    `／本文：${JSON.stringify(await fileText(session, episode))}）`
  );
}

/** 本文が `expected` になるのを待つ。落ちたときは、何が替わったかが分かるよう実際の本文を添える */
async function expectText(page: Page, panel: Frame | undefined, session: E2ESession, episode: string, expected: string, what: string): Promise<void> {
  await waitUntil(async () => (await fileText(session, episode)) === expected, `${what}：本文のファイルが ${JSON.stringify(expected)} になる`, 15_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}${await detail(page, panel, session, episode)}`);
    }
  );
}

/** 提案パネルのタブはあるのに、前に出ているのが別のタブか */
async function proposalsBehind(page: Page): Promise<boolean> {
  return !(await activeTabNames(page)).some((name) => name.includes("提案"));
}

/** 提案パネルを開き、［適用］が `count` 個並ぶまで待って面を返す */
async function openProposals(page: Page, session: E2ESession, episode: string, count: number): Promise<Frame> {
  await clearNotifications(page);
  await pressWorkbenchKey(page, OPEN_PROPOSALS_PRESS);
  let found: Frame | undefined;
  /*
    検知のあとに開く校正・メモパネルが、こちらより遅れて前へ出ることがある（遅いノートPC。2027-01-01）。
    裏に回った画面は押せないので、作者と同じくもう一度開き、1秒のあいだ前に居続けるのを見てから進む
  */
  let frontSince: number | undefined;
  await waitUntil(
    async () => {
      found = await proposalPanelFrame(page);
      const apply = found?.locator('#list button[data-action="apply"]');
      if (!apply || (await apply.count()) !== count) return false;
      if (!(await apply.first().isVisible())) {
        if (frontSince !== undefined || (await proposalsBehind(page))) await pressWorkbenchKey(page, OPEN_PROPOSALS_PRESS);
        frontSince = undefined;
        return false;
      }
      frontSince ??= Date.now();
      return Date.now() - frontSince >= 1_000;
    },
    `提案パネルに［適用］が ${count} 個並ぶ`,
    20_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}${await detail(page, found, session, episode)}`);
  });
  if (!found) throw new Error("提案パネルが見つかりません");
  return found;
}

/** 一覧がその分類になっているか（分類が1つだけのときはタブが出ないので、見出しで見る） */
async function expectCategory(frame: Frame, category: string): Promise<void> {
  let heading = "";
  await waitUntil(
    async () => (heading = (await frame.locator("#category").innerText().catch(() => "")).trim()) === category,
    `提案パネルの見出しが「${category}」になる`,
    10_000
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}（見出し：${JSON.stringify(heading)}）`);
  });
}

/** ［適用］がまだ押せる行（上から数えて最初の1つ）。「当てたもの」の行は［戻す］なので入らない */
function firstApplicable(panel: Frame): Locator {
  return panel.locator("#list .issue").filter({ has: panel.locator('button[data-action="apply"]') }).first();
}

/* ───────────── 1. 表記ゆれ ───────────── */

const NOTATION_EPISODE = "001_朝.txt";
/**
 * 「よい」が1行に3つ。揃える先の「良い」は別の行に3つ（多いほう）。
 * 組は「良い ↔ よい」の1組だけになる語を選んだ（単体テスト `proposalPanelSameWordLine.test.ts` の
 * 表記ゆれと同じ組。`core/notationVariants.ts` の `KANA_KANJI_PAIRS` の「良い／よい」）
 */
const NOTATION_LINE = "　よい、よい、よい";
const NOTATION_TEXT = [NOTATION_LINE, "　良い朝だった。", "　良い風が吹いた。", "　良い夢を見た。", ""].join("\n");

/** 表記ゆれを検知し、「良い」に揃える指摘を作る（本文は書き換わらない） */
async function runNotationCheck(page: Page, frame: Frame): Promise<void> {
  await placeCaretAfter(frame, "良い朝");
  await page.keyboard.press(CHECK_NOTATION_PRESS);
  await waitUntil(async () => ((await quickPickTitle(page)) ?? "").startsWith("表記ゆれが"), "表記ゆれの組を選ぶ画面が出る", 20_000).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（選ぶ画面：${JSON.stringify(await quickPickTitle(page))}／知らせ：${JSON.stringify(await notificationTexts(page))}）`);
  });
  await waitUntil(async () => (await quickPickRows(page)).length > 0, "組の行が出る", 10_000);
  const rows = await quickPickRows(page);
  const row = rows.find((candidate) => candidate.label.includes("よい") && candidate.label.includes("良い"));
  if (!row) throw new Error(`「良い ↔ よい」の組が出ていません（行：${JSON.stringify(rows)}）`);
  await toggleQuickPickRow(page, row.label);
  await acceptQuickPick(page);
  await waitForQuickPick(page, `${row.label} — どちらに統一しますか`);
  await pickQuickPickRow(page, "「良い」に揃える");
}

test("表記ゆれ：同じ語が1行に3つ並ぶ行で、「3つめ」の［適用］は3つめだけ、続く1つめの［適用］は1つめだけを替え、3つめの［戻す］は3つめだけを戻す", async () => {
  await withVsCode(
    "同じ語が並ぶ行の表記ゆれの適用",
    [{ name: NOTATION_EPISODE, text: NOTATION_TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, NOTATION_EPISODE, "良い夢");
      await clearNotifications(page);
      await runNotationCheck(page, frame);

      const panel = await openProposals(page, session, NOTATION_EPISODE, 3);
      await expectCategory(panel, "表記ゆれ");
      // 一覧は行の中の位置の順。3つめはいちばん下（印の字では選ばない——印の無かった 1.17.1 でも、
      // 「違う語が替わった」ことで落ちるように）
      const third = panel.locator("#list .issue").last();
      const thirdText = await third.innerText();
      expect(await fileText(session, NOTATION_EPISODE), "検知だけでは本文は書き換わらない").toBe(NOTATION_TEXT);

      // 3つめだけ［適用］：「よい、よい、良い」
      await third.locator('button[data-action="apply"]').click();
      const afterThird = NOTATION_TEXT.replace(NOTATION_LINE, "　よい、よい、良い");
      await expectText(page, panel, session, NOTATION_EPISODE, afterThird, "3つめを［適用］したあと（1つめ・2つめは元のまま）");
      expect(thirdText, "何番目の語かが添えられていません").toContain("この行の3つめ");

      // 続けて1つめ（まだ［適用］が押せる行のうち上から1つ目）も［適用］：「良い、よい、良い」。2つめは元のまま
      await firstApplicable(panel).locator('button[data-action="apply"]').click();
      const afterFirst = NOTATION_TEXT.replace(NOTATION_LINE, "　良い、よい、良い");
      await expectText(page, panel, session, NOTATION_EPISODE, afterFirst, "1つめも［適用］したあと（2つめだけが元のまま）");

      // 3つめの［戻す］：「良い、よい、よい」。1つめは替わったまま
      const undoButtons = panel.locator('#list .issue button[data-action="undo"]');
      await waitUntil(async () => (await undoButtons.count()) === 2, "当てた2行に［戻す］が出る", 10_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}${await detail(page, panel, session, NOTATION_EPISODE)}`);
      });
      // 当てた行のうち、3つめは1つめよりあとの行（一覧は行の中の位置の順）
      await undoButtons.last().click();
      const afterUndo = NOTATION_TEXT.replace(NOTATION_LINE, "　良い、よい、よい");
      await expectText(page, panel, session, NOTATION_EPISODE, afterUndo, "3つめを［戻す］したあと（1つめは替わったまま）");
      expect(await dialogText(page), "思いがけず確認の窓が出ています").toBeUndefined();
    },
    OPEN_PROPOSALS_LAUNCH
  );
}, 240_000);

/* ───────────── 2. 文章作法（…の数） ───────────── */

const STYLE_EPISODE = "002_声.txt";
/** 前の「……」は偶数で正しい。後ろの「…」だけが奇数 */
const STYLE_LINE = "　え……あ…";
const STYLE_TEXT = ["　夜の廊下は静かだった。", STYLE_LINE, "　足音が遠ざかっていった。", ""].join("\n");
const STYLE_REASON =
  "文章作法：三点リーダー「…」は偶数個続けて使う書き方が一般的です。意図的な表現であれば無視してください。";

/**
 * 後ろの「…」の指摘を `findings.jsonl` へ置く。
 * 同じ行に「…」の連なりが2つあるので、行ぜんたいを原文にして、後ろの「…」の位置（行の中の5字め）を付ける。
 * ファイルへ書く形（`toStoredTarget`）は、`target` に代わりの文を置き、本当の語と位置を `targetAt` へ置く
 */
async function writeEllipsisFinding(session: E2ESession): Promise<void> {
  const offset = STYLE_LINE.lastIndexOf("…");
  const file = `本文/${STYLE_EPISODE}`;
  const line = JSON.stringify({
    kind: "finding",
    id: findingId(file, STYLE_LINE, "…", "……", "typo", "誤字脱字", offset),
    time: new Date().toISOString(),
    file,
    hintLine: STYLE_TEXT.slice(0, STYLE_TEXT.indexOf(STYLE_LINE)).split("\n").length,
    original: STYLE_LINE,
    target: STORED_TARGET_PLACEHOLDER,
    targetAt: { offset, target: "…" },
    suggestion: "……",
    before: "",
    after: "",
    message: STYLE_REASON,
    category: "typo",
    label: "誤字脱字",
  });
  const folder = path.join(session.workFolder, ".aiwriter");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "findings.jsonl"), `${line}\n`, "utf8");
}

test("文章作法：「え……あ…」の後ろの「…」の［適用］は後ろだけを「……」にし、前の「……」は変わらない", async () => {
  await withVsCode(
    "同じ記号が並ぶ行の文章作法の適用",
    [{ name: STYLE_EPISODE, text: STYLE_TEXT }],
    async (session) => {
      const { page } = session;
      await writeEllipsisFinding(session);
      await openEpisode(page, STYLE_EPISODE, "遠ざかっていった");

      const panel = await openProposals(page, session, STYLE_EPISODE, 1);
      await expectCategory(panel, "誤字脱字");
      expect(await fileText(session, STYLE_EPISODE), "検知の見本を置いただけでは本文は書き換わらない").toBe(STYLE_TEXT);

      await panel.locator('#list button[data-action="apply"]').first().click();
      // 「え……あ……」になる。「………あ…」（前の「……」が崩れる）・「え……あ…」のまま（当たらない）は落ちる
      await expectText(page, panel, session, STYLE_EPISODE, STYLE_TEXT.replace(STYLE_LINE, "　え……あ……"), "後ろの「…」を［適用］したあと（前の「……」は変わらない）");
      expect(await dialogText(page), "思いがけず確認の窓が出ています").toBeUndefined();
    },
    OPEN_PROPOSALS_LAUNCH
  );
}, 240_000);
