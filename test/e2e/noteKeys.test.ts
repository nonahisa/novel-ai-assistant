/**
 * 原稿（note）の書く面のキー（作者の頼み 2026-12-20「ショートカットなどの操作が模倣されていません」
 * 「コントロールBも効いてませんでした」「箇条書きでctrl＋エンターでの改行が効きませんでした」。
 * 設計書6.69「書式のキー」「段落の中の改行」）。
 *
 * 当て方（どのキーがどの書式か）は単体テストが見る。ここで見るのは、本物の VS Code の中で
 * **画面の受け口が本体より先に打鍵を取れるか**——取り損ねると、Ctrl+B は横の列を開け閉めし、
 * Ctrl+Alt+字は本体へ渡る。
 *
 * 見張ること：
 * 1. 字を選んで Ctrl+B → 保存で `**字**`。VS Code の横の列は開いたまま（閉じていたなら閉じたまま）
 * 2. Ctrl+Alt+2 で大見出し、Ctrl+Alt+0 で見出しが外れる
 * 3. 箇条書きの中で Ctrl+Enter → 字を打つ → 保存で `- 一つ目<br>続き`。行は1つのまま、見た目が2行
 * 4. そのあと Ctrl+Z → 保存で、元と1バイトも違わない
 * 5. 改行の直後で日本語の変換を確定しても次の行に入り、直後の Backspace で改行だけが消える
 * 6. 改行の前後で Enter を押しても、改行が増えも消えもしない
 *
 * **AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CDPSession, Frame } from "playwright-core";
import { expect, test } from "vitest";
import { openEpisode, placeCaretAfter, placeCaretBefore, selectText } from "./support/manuscriptFrame";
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

/* ── 段落の中の改行（作者の頼み 2026-12-20「箇条書きでctrl＋エンターでの改行が効きませんでした」） ── */

/** 変換を1回：途中の字を見せてから確定する（日本語入力の合図の順番） */
async function composeOnce(cdp: CDPSession, text: string): Promise<void> {
  await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await new Promise((resolve) => setTimeout(resolve, 80));
  await cdp.send("Input.insertText", { text });
  await new Promise((resolve) => setTimeout(resolve, 200));
}

/** 書く面の、段落の中の改行の数と字（改行は textContent に出ないので、数を別に見る） */
async function shownNow(frame: Frame): Promise<string> {
  return frame.evaluate(() => {
    const compose = document.getElementById("compose");
    return `${compose?.querySelectorAll("br[data-src]").length ?? -1}：${compose?.textContent ?? ""}`;
  });
}

/** その字を含む行の高さ（画素） */
async function rowHeight(frame: Frame, needle: string): Promise<number> {
  return frame.evaluate((text) => {
    const row = Array.from(document.querySelectorAll("#compose p")).find((p) => (p.textContent ?? "").includes(text));
    return row ? row.getBoundingClientRect().height : 0;
  }, needle);
}

test("箇条書きの中で Ctrl+Enter を押すと段落の中の改行になり、Ctrl+Z で元と1バイトも違わない", async () => {
  await withVsCode(
    "原稿（note）のキー：段落の中の改行",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      const bytesBefore = await readFile(path.join(session.manuscriptFolder, EPISODE));
      const shownBefore = await shownNow(frame);
      const oneLine = await rowHeight(frame, "一つ目");
      await placeCaretAfter(frame, "一つ目");
      await page.keyboard.press("ControlOrMeta+Enter");
      await waitUntil(
        async () => (await frame.locator("#compose p.nl-bullet br[data-src]").count()) === 1,
        "箇条書きの行の中に改行が入る",
        10_000
      );
      await page.keyboard.insertText("続き");
      // 行（段落）は増えず、見た目が2行になる
      expect(await frame.locator("#compose p.nl-bullet").count(), "箇条書きの行の数").toBe(1);
      expect(await rowHeight(frame, "一つ目"), "改行した行の高さ").toBeGreaterThan(oneLine * 1.6);
      await saveUntil(session, ORIGINAL.replace("- 一つ目", "- 一つ目<br>続き"), "行の中に <br> で入る");

      for (let i = 0; i < 8 && (await shownNow(frame)) !== shownBefore; i++) {
        await page.keyboard.press("ControlOrMeta+KeyZ");
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      expect(await shownNow(frame), "Ctrl+Z で戻した画面").toBe(shownBefore);
      await saveUntil(session, ORIGINAL, "取り消して保存すると元の字");
      const bytesAfter = await readFile(path.join(session.manuscriptFolder, EPISODE));
      expect(bytesAfter.equals(bytesBefore), "取り消して保存したファイルのバイト列が元と違います").toBe(true);
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("改行の直後で変換を確定すると次の行に入り、直後の Backspace で改行だけが消える", async () => {
  await withVsCode(
    "原稿（note）のキー：改行の直後の変換と1字消し",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      await placeCaretAfter(frame, "駅前の");
      await page.keyboard.press("Shift+Enter");
      const cdp = await page.context().newCDPSession(page);
      await composeOnce(cdp, "古い");
      await saveUntil(
        session,
        ORIGINAL.replace("駅前の商店街", "駅前の<br>古い商店街"),
        "変換した字が改行の後ろに入る"
      );
      await placeCaretBefore(frame, "古い");
      await page.keyboard.press("Backspace");
      await saveUntil(session, ORIGINAL.replace("駅前の商店街", "駅前の古い商店街"), "改行だけが消える");
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("改行の前後で Enter を押しても、改行が増えも消えもしない", async () => {
  await withVsCode(
    "原稿（note）のキー：改行のそばの Enter",
    [{ name: EPISODE, text: ORIGINAL.replace("ふつうの行", "ふつうの行<br>二行目") }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      await placeCaretBefore(frame, "二行目");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText("あ");
      await saveUntil(session, ORIGINAL.replace("ふつうの行", "ふつうの行<br>\nあ二行目"), "改行の直後で段落を割る");
      await placeCaretAfter(frame, "ふつうの行");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText("い");
      await saveUntil(session, ORIGINAL.replace("ふつうの行", "ふつうの行\nい<br>\nあ二行目"), "改行の直前で段落を割る");
    },
    NOTE_LAUNCH
  );
}, 180_000);
