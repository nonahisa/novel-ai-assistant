/**
 * 原稿（note）の書く面のキー（作者の頼み 2026-12-20「ショートカットなどの操作が模倣されていません」
 * 「コントロールBも効いてませんでした」。設計書6.69「書式のキー」）。
 *
 * 当て方（どのキーがどの書式か）は単体テストが見る。ここで見るのは、本物の VS Code の中で
 * **画面の受け口が本体より先に打鍵を取れるか**——取り損ねると、Ctrl+B は横の列を開け閉めし、
 * Ctrl+Alt+字は本体へ渡る。
 *
 * 見張ること：
 * 1. 字を選んで Ctrl+B → 保存で `**字**`。VS Code の横の列は開いたまま（閉じていたなら閉じたまま）
 * 2. Ctrl+Alt+2 で大見出し、Ctrl+Alt+0 で見出しが外れる
 *
 * **AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { test } from "vitest";
import { openEpisode, placeCaretAfter, selectText } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { sidebarBox } from "./support/workbenchDom";

const EPISODE = "001_キーの試し.md";
const ORIGINAL = [
  "# キーの試し",
  "",
  "駅前の商店街",
  "",
  "- 一つ目",
  "",
  "ふつうの行",
  "",
].join("\n");

const NOTE_LAUNCH: LaunchOptions = {
  settings: {
    "workbench.editorAssociations": {
      "*.md": "novelai.manuscriptEditorNote",
    },
  },
};

async function fileText(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n");
}

/** 保存して、ファイルが want になるのを待つ（保存の押し損じに備えて3回まで押し直す） */
async function saveUntil(session: E2ESession, want: string, label: string): Promise<void> {
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    await session.page.keyboard.press("ControlOrMeta+KeyS");
    try {
      // 書き戻しの途中はファイルが一瞬無い（退避 → 作り直し）。読めなければ次の回で見る
      await waitUntil(
        async () => (last = await fileText(session).catch(() => last)) === want,
        `${label}（${attempt}回目）`,
        8_000
      );
      return;
    } catch {
      /* 押し直す */
    }
  }
  throw new Error(`${label}：ファイルが望みの字になりません（ファイル：${JSON.stringify(last)}）`);
}

async function openNote(session: E2ESession): Promise<Frame> {
  const frame = await openEpisode(session.page, EPISODE, "ふつうの行");
  await waitUntil(
    async () => (await frame.locator("#compose p.nl-bullet").count()) >= 1,
    "書く面の箇条書きが見たままに組まれる",
    15_000
  );
  return frame;
}

test("字を選んで Ctrl+B を押すと太字になり、VS Code の横の列は動かない", async () => {
  await withVsCode(
    "原稿（note）のキー：太字",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      const openBefore = (await sidebarBox(page)) !== undefined;
      await selectText(frame, "駅前");
      await page.keyboard.press("ControlOrMeta+KeyB");
      await waitUntil(
        async () => (await frame.locator("#compose span.nb").allInnerTexts()).includes("駅前"),
        "選んだ字が太字で出る",
        10_000
      );
      await holdsFor(
        async () => ((await sidebarBox(page)) !== undefined) === openBefore,
        "Ctrl+B で VS Code の横の列が開け閉めされない",
        2_000
      );
      await saveUntil(session, ORIGINAL.replace("駅前の商店街", "**駅前**の商店街"), "選んだ字が ** で囲まれる");
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("Ctrl+Alt+2 で大見出しになり、Ctrl+Alt+0 で外れる", async () => {
  await withVsCode(
    "原稿（note）のキー：見出し",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      const headings = async () => frame.locator("#compose p.nl-h2").count();
      const before = await headings();
      await placeCaretAfter(frame, "駅前の商店街");
      await page.keyboard.press("ControlOrMeta+Alt+Digit2");
      await waitUntil(async () => (await headings()) === before + 1, "押した行が大見出しになる", 10_000);
      await saveUntil(session, ORIGINAL.replace("駅前の商店街", "## 駅前の商店街"), "見出しの印が入る");
      await page.keyboard.press("ControlOrMeta+Alt+Digit0");
      await waitUntil(async () => (await headings()) === before, "見出しが外れる", 10_000);
      await saveUntil(session, ORIGINAL, "見出しを外すと元の字");
    },
    NOTE_LAUNCH
  );
}, 180_000);
