/**
 * 提案パネルの［直した］の灰色（画面の自動テスト、設計書6.96.5・6.113）。
 *
 * 作者の知らせ（2026-12-06）：「矛盾部分を書き換えましたが、パネルから消えません」。
 * 直し：保存のたびの照らし直し（作品フォルダーの見張り → `ProposalPanel.noteManuscriptEdited`）が
 * 矛盾の行も照らし、引いた文が本文から無くなったら消さずに［直した］の灰色にして一覧の下へ寄せる。
 * 引いた文が残る行は、作者が［直した］を押して灰色にでき、［元に戻す］で戻せる。
 *
 * 見張ること（1件）：
 * 1. 矛盾の指摘2件が並ぶ（置き場へ見本を置く。AI は呼ばない）
 * 2. 1件目の引いた文を書き換えて本文のファイルを保存すると、その行が灰色（.fixed）になり一覧のいちばん下へ寄る
 * 3. 2件目の［直した］を押すと灰色になり、置き場に「採った＋覚え書き」の判断の行が足される
 * 4. 2件目の［元に戻す］を押すと灰色が外れて［直した］が戻り、置き場に「戻した」の行が足される
 *
 * 書き換えは外からファイルへ書く（素のエディター・原稿エディターの保存も同じ見張りの知らせを通る。
 * 打って保存する道は typoFixedByAuthor.test.ts が見ている）。
 * **画面の字は改行を含む innerText で待たない。** 行の印（class）とボタンの data-action で見る。
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import {
  OPEN_PROPOSALS_KEY,
  OPEN_PROPOSALS_PRESS,
  proposalPanelFrame,
  readJsonLines,
  sampleFindingId,
  writeSampleFindings,
  type SampleFinding,
} from "./support/sampleFinding";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { clearNotifications, pressWorkbenchKey } from "./support/workbenchDom";

const EPISODE = "001_灯台.txt";
const LEFT_HAND = "　ミナは左手で灯りを掲げた。";
const RIGHT_HAND = "　ミナは右手で灯りを掲げた。";
const CLOCK = "　ホームの時計が、零時を指していた。";
const TEXT = ["　夜の港は静かだった。", LEFT_HAND, "　波の音だけが聞こえた。", CLOCK, ""].join("\n");

/** 1件目：引いた文を作者が書き換える */
const HAND: SampleFinding = {
  episode: EPISODE,
  text: TEXT,
  original: LEFT_HAND,
  target: "",
  suggestion: "",
  message: "設定ではミナは左手を怪我しています",
  category: "contradiction",
  label: "矛盾",
};
/** 2件目：引いた文は残る（設定資料の側を直した想定）。作者が［直した］を押す */
const TIME: SampleFinding = {
  episode: EPISODE,
  text: TEXT,
  original: CLOCK,
  target: "",
  suggestion: "",
  message: "第1話では終電の時刻を二十三時としています",
  category: "contradiction",
  label: "矛盾",
};

/** 一覧の行の様子（引いた文・灰色か・押せるボタン）。innerText の改行に頼らず、DOM から読む */
interface RowState {
  quote: string;
  fixed: boolean;
  actions: string[];
}

/** 置き場の行。書き込みの途中に読んで JSON が割れたら、空として読み直しを待つ */
async function storeLines(file: string): Promise<Array<Record<string, unknown>>> {
  return readJsonLines(file).catch(() => []);
}

async function rowStates(frame: Frame): Promise<RowState[]> {
  return frame.evaluate(() =>
    Array.from(document.querySelectorAll("#list .issue.contradiction")).map((row) => ({
      quote: (row.querySelector(".quote")?.textContent ?? "").trim(),
      fixed: row.classList.contains("fixed"),
      actions: Array.from(row.querySelectorAll("button[data-action]")).map(
        (button) => (button as HTMLElement).dataset.action ?? ""
      ),
    }))
  );
}

function rowOf(states: readonly RowState[], quote: string): RowState | undefined {
  return states.find((state) => state.quote === quote.trim());
}

async function describeRows(frame: Frame | undefined): Promise<string> {
  return frame ? JSON.stringify(await rowStates(frame).catch(() => [])) : "（提案パネルが無い）";
}

async function openProposals(page: Page): Promise<Frame> {
  await clearNotifications(page);
  await pressWorkbenchKey(page, OPEN_PROPOSALS_PRESS);
  let proposals: Frame | undefined;
  await waitUntil(
    async () => {
      proposals = await proposalPanelFrame(page);
      if (!proposals) return false;
      const states = await rowStates(proposals);
      return states.length === 2 && states.every((state) => state.actions.includes("markFixed"));
    },
    "提案パネルに矛盾の指摘が2件、［直した］つきで並ぶ",
    20_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（行：${await describeRows(proposals)}）`);
  });
  if (!proposals) throw new Error("提案パネルが見つかりません");
  return proposals;
}

/** 行のボタンを data-action で押す */
async function pressRowAction(frame: Frame, quote: string, action: string): Promise<void> {
  await frame
    .locator("#list .issue.contradiction", { has: frame.locator(".quote", { hasText: quote.trim() }) })
    .first()
    .locator(`button[data-action="${action}"]`)
    .click();
}

test("矛盾の引いた文を書き換えて保存すると灰色になって下へ寄り、［直した］で灰色・［元に戻す］で戻る", async () => {
  await withVsCode(
    "提案パネルの直した印",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      const findingsFile = path.join(session.workFolder, ".aiwriter", "findings.jsonl");
      await writeSampleFindings(session.workFolder, [HAND, TIME]);
      const proposals = await openProposals(page);

      /* ── 2. 引いた文を書き換えて保存 → 灰色で下へ ── */
      await writeFile(path.join(session.manuscriptFolder, EPISODE), TEXT.replace(LEFT_HAND, RIGHT_HAND), "utf8");
      await waitUntil(
        async () => {
          const states = await rowStates(proposals);
          const hand = rowOf(states, LEFT_HAND);
          return states.length === 2 && hand?.fixed === true && states[states.length - 1] === hand;
        },
        "書き換えた矛盾の行が灰色になり、一覧のいちばん下へ寄る",
        20_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（行：${await describeRows(proposals)}）`);
      });
      const greyHand = rowOf(await rowStates(proposals), LEFT_HAND);
      expect(greyHand?.actions, "灰色の行のボタン").toEqual(expect.arrayContaining(["unmarkFixed"]));
      expect(greyHand?.actions, "灰色の行には［直した］［見送る］を出さない").not.toEqual(
        expect.arrayContaining(["markFixed"])
      );

      /* ── 3. 引いた文が残る行の［直した］ ── */
      await pressRowAction(proposals, CLOCK, "markFixed");
      await waitUntil(
        async () => rowOf(await rowStates(proposals), CLOCK)?.fixed === true,
        "［直した］を押した行が灰色になる",
        10_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（行：${await describeRows(proposals)}）`);
      });
      await waitUntil(
        async () =>
          (await storeLines(findingsFile)).some(
            (line) =>
              line.kind === "decision" &&
              line.findingId === sampleFindingId(TIME) &&
              line.status === "accepted" &&
              line.note === "提案パネルで直したと印を付けた"
          ),
        "置き場に［直した］の判断の行（採った＋覚え書き）が足される",
        10_000
      );

      /* ── 4. ［元に戻す］ ── */
      await pressRowAction(proposals, CLOCK, "unmarkFixed");
      await waitUntil(
        async () => {
          const time = rowOf(await rowStates(proposals), CLOCK);
          return time?.fixed === false && time.actions.includes("markFixed");
        },
        "［元に戻す］で灰色が外れ、［直した］が戻る",
        10_000
      ).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（行：${await describeRows(proposals)}）`);
      });
      await waitUntil(
        async () => {
          const decisions = (await storeLines(findingsFile)).filter(
            (line) => line.kind === "decision" && line.findingId === sampleFindingId(TIME)
          );
          return decisions.length === 2 && decisions[1].status === "pending";
        },
        "置き場に「戻した」の判断の行が足される",
        10_000
      );
      // 書き換えた行は灰色のまま（作者の判断の行は書いていない）
      expect(rowOf(await rowStates(proposals), LEFT_HAND)?.fixed).toBe(true);
    },
    { keybindings: [{ key: OPEN_PROPOSALS_KEY, command: "novelai.openProposals" }] }
  );
}, 180_000);
