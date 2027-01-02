/**
 * 校正の波線（画面の自動テスト、設計書6.25.15）。
 *
 * 1. 置いてある指摘の所に、種類の色の線が出る（横書きの組んで書く面・縦書きの右傍線の欄）
 * 2. 校正・メモパネルの［修正する］で直すと、その線だけが消え、［戻す］でまた出る
 * 3. ［表示］の［校正の波線］で消え、もう1度押すと出る。本文は変わらない
 * 4. 線の付いた語の前に打つと、線は語について動く
 *
 * 線の場所は、字の箱と突き合わせる。**AI は呼ばない**（指摘は見本を置く）。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { OPEN_SCENE_MEMOS_PRESS } from "./support/keys";
import { memoPanelFrame, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { OPEN_PROPOSALS_LAUNCH, writeSampleFindings, type SampleFinding } from "./support/sampleFinding";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_駅.txt";
const TEXT = ["　終電を逃した駅のホームに、雨の音だけが残っていた。", "　近づいてみると、男は以外にも若かった。", "　ホームの時計が、零時を指していた。", ""].join("\n");

const TYPO: SampleFinding = {
  episode: EPISODE,
  text: TEXT,
  original: "男は以外にも若かった。",
  target: "以外",
  suggestion: "意外",
  message: "「思いのほか」の意味なら「意外」です",
};
const CONTRADICTION: SampleFinding = {
  episode: EPISODE,
  text: TEXT,
  original: "ホームの時計が、零時を指していた。",
  target: "",
  suggestion: "",
  message: "終電の時刻と合いません",
  category: "contradiction",
  label: "矛盾",
};

/** その色の線が、その語の字の右（横書きは下）に付いているか。無ければ "無い"、ずれていれば "ずれ" */
async function lineAt(frame: Frame, tone: string, word: string): Promise<"合う" | "無い" | "ずれ"> {
  return frame.evaluate(
    ([toneName, text]) => {
      const d = document.querySelector(`#prooflines .pl-finding-${toneName}`)?.getAttribute("d") ?? "";
      if (d === "") return "無い" as const;
      const upright = document.body.classList.contains("vertical");
      const face = document.getElementById(document.body.classList.contains("rline") ? "rline" : "compose");
      const layer = document.getElementById("prooflines")?.getBoundingClientRect();
      if (!face || !layer) return "無い" as const;
      const nodes: { at: number; node: Node }[] = [];
      let all = "";
      const walker = document.createTreeWalker(face, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        nodes.push({ at: all.length, node });
        all += node.nodeValue ?? "";
      }
      const start = all.indexOf(text);
      if (start < 0) return "ずれ" as const;
      const runs = d.split("M").slice(1).map((part) => {
        const points = part.split("L").map((point) => point.trim().split(" ").map(Number));
        const xs = points.map((point) => point[0] + layer.left);
        const ys = points.map((point) => point[1] + layer.top);
        return upright
          ? { side: Math.min(...xs), from: Math.min(...ys), to: Math.max(...ys) }
          : { side: Math.min(...ys), from: Math.min(...xs), to: Math.max(...xs) };
      });
      for (let at = start; at < start + text.length; at++) {
        const owner = [...nodes].reverse().find((one) => one.at <= at);
        if (!owner) return "ずれ" as const;
        const range = document.createRange();
        range.setStart(owner.node, at - owner.at);
        range.setEnd(owner.node, at - owner.at + 1);
        const box = range.getBoundingClientRect();
        const side = upright ? box.right : box.bottom;
        const middle = upright ? (box.top + box.bottom) / 2 : (box.left + box.right) / 2;
        if (!runs.some((run) => Math.abs(run.side - side) < 4 && run.from <= middle && run.to >= middle)) return "ずれ" as const;
      }
      return "合う" as const;
    },
    [tone, word] as const
  );
}

async function waitLine(frame: Frame, tone: string, word: string, want: "合う" | "無い", what: string): Promise<void> {
  await waitUntil(async () => (await lineAt(frame, tone, word)) === want, what, 15_000);
}

async function fileText(session: E2ESession): Promise<string> {
  const raw = await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "");
  return raw.replace(/\r\n/g, "\n");
}

async function openMemos(page: Page): Promise<Frame> {
  await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
  let memo: Frame | undefined;
  await waitUntil(
    async () => {
      memo = await memoPanelFrame(page);
      return memo !== undefined && (await memo.locator('button[data-act="fix"]').count()) > 0;
    },
    "校正・メモパネルに指摘が並ぶ",
    30_000
  );
  if (!memo) throw new Error("校正・メモパネルが見つかりません");
  return memo;
}

test("指摘の所に線が出て、修正すると消え、戻すとまた出る。［表示］で消せて、本文は変わらない", async () => {
  await withVsCode(
    "校正の波線（横書き）",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      await writeSampleFindings(session.workFolder, [TYPO, CONTRADICTION]);
      const frame = await openEpisode(page, EPISODE, "零時を指していた");
      await waitLine(frame, "typo", "以外", "合う", "誤字脱字の線が語の下に出る");
      await waitLine(frame, "contradiction", CONTRADICTION.original, "合う", "矛盾の線が文の全体に出る");

      await frame.evaluate(() => document.getElementById("findingLines")?.click());
      await waitLine(frame, "typo", "以外", "無い", "［校正の波線］で線が消える");
      await frame.evaluate(() => document.getElementById("findingLines")?.click());
      await waitLine(frame, "typo", "以外", "合う", "もう1度押すと線が出る");
      expect(await fileText(session)).toBe(TEXT);

      await placeCaretAfter(frame, "終電を逃した");
      const memo = await openMemos(page);
      await memo.locator('button[data-act="fix"]').first().click();
      await waitUntil(async () => (await fileText(session)).includes("男は意外にも"), "直した字がファイルに入る");
      await waitLine(frame, "typo", "意外", "無い", "直した所の線が消える");
      await waitLine(frame, "contradiction", CONTRADICTION.original, "合う", "ほかの線は残る");
      await memo.locator("#undoFix").click();
      await waitUntil(async () => (await fileText(session)) === TEXT, "本文が元へ戻る");
      await waitLine(frame, "typo", "以外", "合う", "戻すと線がまた出る");

      await placeCaretAfter(frame, "近づいてみると、");
      await page.keyboard.type("aa");
      await waitLine(frame, "typo", "以外", "合う", "前に打つと、線は語について動く");
      await waitUntil(async () => !(await lineAt(frame, "contradiction", CONTRADICTION.original)).includes("ずれ"), "ほかの線もずれない");
    },
    OPEN_PROPOSALS_LAUNCH
  );
});

test("縦書きの右傍線の欄でも、字の右に線が出る", async () => {
  await withVsCode(
    "校正の波線（縦書き・右）",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const { page } = session;
      await writeSampleFindings(session.workFolder, [TYPO, CONTRADICTION]);
      const frame = await openEpisode(page, EPISODE, "零時を指していた");
      await frame.evaluate(() => {
        if (!document.body.classList.contains("vertical")) document.getElementById("dir")?.click();
      });
      await waitUntil(async () => frame.evaluate(() => document.body.classList.contains("rline")), "右傍線の欄に入る", 15_000);
      await waitLine(frame, "typo", "以外", "合う", "誤字脱字の線が語の右に出る");
      await waitLine(frame, "contradiction", CONTRADICTION.original, "合う", "矛盾の線が文の全体に出る");
      expect(await fileText(session)).toBe(TEXT);
    },
    { ...OPEN_PROPOSALS_LAUNCH, settings: { "novelai.compositionLine": "right" } }
  );
});
