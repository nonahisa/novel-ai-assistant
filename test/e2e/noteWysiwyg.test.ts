/**
 * 原稿（note）の面の、書く面の見たまま（作者の決定 2026-12-12「見たまま編集です」。設計書6.69「書く面の見たまま編集」）。
 *
 * 記号（`## `・`**` など）は字のまま DOM に残して CSS で隠す作りなので、**隠した字の隣で
 * 打った字・消した字が、見えている所と同じ所へ入るか**は Chromium の動き次第で、単体テストでは
 * 分からない。ここで確かめる（通らなければ「いつも隠す」をやめ、カーソルのある行だけ記号を
 * 出す案へ戻す。作者にそう伝えてある）。
 *
 * 見張ること：
 * 1. 隠した `## ` の直後で変換して確定すると、字は見出しの中身に入る（隠した字の中に入らない）
 * 2. 見出しの頭で Backspace を押すと、見出しの印（`## `）ごと外れる
 * 3. 矢印で隠した記号（`**`）をまたいでも、打った字は見えている所に入り、対は崩れない
 * 4. 行を上下に移っても、戻ったときに押した位置がずれない
 * 5. 画像の行に、作品フォルダーの中の画像が出る（CSP の img-src の下で読める）
 * 6. 打って保存するとファイルの字は打った分だけ変わり、Ctrl+Z → 保存で元と1バイトも違わない。
 *    行を組み直したあと（打ち終えた `## `）と、キーの道（箇条書きの Enter）のあとも同じ
 * 7. 打ち終えた `## ` で見出しになり、箇条書きの行の Enter で次の行にも `- ` が入る
 *
 * 画面の字を待つときは、改行を含む字を innerText で待たない（行は `<p class="line">`）。
 * **AI は呼ばない。**
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { CDPSession, Frame } from "playwright-core";
import { expect, test } from "vitest";
import { caretPosition, openEpisode, placeCaretAfter, placeCaretBefore } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { tabIsDirty } from "./support/workbenchDom";

const EPISODE = "001_見たままの試し.md";
const ORIGINAL = [
  "# 見たままの試し",
  "",
  "## 駅前の商店街",
  // 頭の字は、ほかの行に無い字にする（placeCaretAfter は最初に見つかった字へ置く。「前」は見出しの「駅前」に当たる）
  "左**太字**後の行。",
  "本文の行です。",
  "- 一つ目",
  "",
  "![アーケードの写真](images/arcade.png)",
  "",
  "ふつうの行",
  "",
].join("\n");

/** 1×1 の PNG（作り物の画像） */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

const NOTE_LAUNCH: LaunchOptions = {
  settings: {
    "workbench.editorAssociations": {
      "*.md": "novelai.manuscriptEditorNote",
    },
  },
  prepareWork: async ({ manuscriptFolder }) => {
    await mkdir(path.join(manuscriptFolder, "images"), { recursive: true });
    await writeFile(path.join(manuscriptFolder, "images", "arcade.png"), PNG_1X1);
  },
};

async function fileText(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n");
}

/** 保存して、ファイルが want になるのを待つ（保存の押し損じに備えて3回まで押し直す） */
async function saveUntil(session: E2ESession, want: string, label: string): Promise<void> {
  const { page } = session;
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    await page.keyboard.press("ControlOrMeta+KeyS");
    try {
      await waitUntil(async () => (last = await fileText(session)) === want, `${label}（${attempt}回目）`, 8_000);
      return;
    } catch {
      /* 押し直す */
    }
  }
  throw new Error(`${label}：ファイルが望みの字になりません（ファイル：${JSON.stringify(last)}）`);
}

/**
 * 保存したファイルが、元と1バイトも違わない。
 *
 * **1回の読みで決めない。** ファイルの字が1つ前の保存で元に戻っていると、saveUntil は保存が終わる前に返る。
 * すぐ読むと、VS Code が書いている途中のファイルを読む。本当に違えば、待っても違うままなので落ちる
 */
async function expectSameBytes(session: E2ESession, before: Buffer): Promise<void> {
  const reads: string[] = [];
  let same = false;
  let last = "";
  for (let i = 0; i < 10 && !same; i++) {
    const now = await readFile(path.join(session.manuscriptFolder, EPISODE)).catch(() => Buffer.alloc(0));
    same = now.equals(before);
    last = now.toString("utf8");
    reads.push(`${now.length}バイト`);
    if (!same) await new Promise((resolve) => setTimeout(resolve, 300));
  }
  const seen = `読み：${reads.join("・")}、元は${before.length}バイト`;
  if (reads.length > 1) console.log(`書いている途中の読みがありました（${seen}）`);
  expect(
    same,
    `取り消して保存したファイルのバイト列が元と違います（${seen}、最後の読み：${JSON.stringify(last)}）`
  ).toBe(true);
}

/** 変換を1回：途中の字を見せてから確定する（日本語入力の合図の順番） */
async function composeOnce(cdp: CDPSession, text: string): Promise<void> {
  await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await new Promise((resolve) => setTimeout(resolve, 80));
  await cdp.send("Input.insertText", { text });
  await new Promise((resolve) => setTimeout(resolve, 200));
}

/** 隠した記号の入れ物の字（前から順に）。字が紛れ込んでいないかを見る */
async function hiddenTexts(frame: Frame): Promise<string[]> {
  return frame.evaluate(() =>
    Array.from(document.querySelectorAll("#compose .nmk")).map((node) => node.textContent ?? "")
  );
}

/** カーソルが隠した記号の中にあるか */
async function caretInHidden(frame: Frame): Promise<boolean> {
  return frame.evaluate(() => {
    const node = window.getSelection()?.focusNode ?? null;
    const element = node && node.nodeType === 1 ? (node as Element) : node?.parentElement ?? null;
    return element !== null && element.closest(".nmk") !== null;
  });
}

async function openNote(session: E2ESession): Promise<Frame> {
  const frame = await openEpisode(session.page, EPISODE, "ふつうの行");
  await waitUntil(
    async () => (await frame.locator("#compose p.nl-h2").count()) >= 2,
    "書く面の見出しが見たままに組まれる",
    15_000
  );
  return frame;
}

test("隠した ## の直後で変換して確定すると、字は見出しの中身に入る", async () => {
  await withVsCode(
    "見たまま：隠した記号の隣で変換",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const frame = await openNote(session);
      await placeCaretBefore(frame, "駅前の商店街");
      expect(await caretInHidden(frame), "カーソルが隠した記号の中にあります").toBe(false);
      const cdp = await session.page.context().newCDPSession(session.page);
      await composeOnce(cdp, "雨の");
      await waitUntil(async () => tabIsDirty(session.page, EPISODE), "確定でタブに未保存の印が付く", 10_000);
      expect(await hiddenTexts(frame), "隠した記号の中に字が入りました").toContain("## ");
      await saveUntil(
        session,
        ORIGINAL.replace("## 駅前の商店街", "## 雨の駅前の商店街"),
        "変換した字が見出しの中身に入る"
      );
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("見出しの頭で Backspace を押すと、見出しの印ごと外れる", async () => {
  await withVsCode(
    "見たまま：見出しの頭で1字消し",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const frame = await openNote(session);
      await placeCaretBefore(frame, "駅前の商店街");
      await session.page.keyboard.press("Backspace");
      await waitUntil(
        async () => (await frame.locator("#compose p.nl-h2").count()) === 1,
        "見出しが1つ減る（ふつうの行になる）",
        10_000
      );
      await saveUntil(session, ORIGINAL.replace("## 駅前の商店街", "駅前の商店街"), "見出しの印ごと外れる");
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("矢印で隠した ** をまたいでも、打った字は見えている所に入り、対は崩れない", async () => {
  await withVsCode(
    "見たまま：矢印で隠した記号をまたぐ",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      // 「左」の直後から右へ1つ → 「太」の直後（太字の中）
      await placeCaretAfter(frame, "左");
      await page.keyboard.press("ArrowRight");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(await caretInHidden(frame), "右の矢印のあと、カーソルが隠した記号の中にあります").toBe(false);
      await page.keyboard.insertText("X");
      await saveUntil(session, ORIGINAL.replace("左**太字**後", "左**太X字**後"), "右の矢印のあと打った字");

      // 「後」の直後から左へ2つ → 「字」と「後」の間（閉じの記号をまたぐ）
      await placeCaretAfter(frame, "後の行");
      for (let i = 0; i < "の行".length + 1; i++) await page.keyboard.press("ArrowLeft");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(await caretInHidden(frame), "左の矢印のあと、カーソルが隠した記号の中にあります").toBe(false);
      await page.keyboard.insertText("Y");
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitUntil(async () => (await fileText(session)).includes("Y"), "左の矢印のあと打った字が保存される", 10_000);
      const line = (await fileText(session)).split("\n").find((row) => row.includes("Y")) ?? "";
      // 閉じの記号の手前に入っても後ろに入っても見た目は同じ。字と対が崩れていないことを見る
      expect(line.split("**").join(""), "打った字の位置").toBe("左太X字Y後の行。");
      expect(line.split("**").length - 1, "対の記号の数").toBe(2);
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("行を上下に移っても、戻ったときに押した位置がずれない", async () => {
  await withVsCode(
    "見たまま：行を移る",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      await placeCaretAfter(frame, "本文の");
      const before = await caretPosition(frame);
      // 上へ2行（太字の行・見出しの行）、下へ2行で戻る
      for (const key of ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown"]) {
        await page.keyboard.press(key);
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(await caretInHidden(frame), `${key} のあと、カーソルが隠した記号の中にあります`).toBe(false);
      }
      expect(await caretPosition(frame), "戻った位置").toEqual(before);
      await page.keyboard.insertText("Z");
      await saveUntil(session, ORIGINAL.replace("本文の行です。", "本文のZ行です。"), "戻った位置で打った字");
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("画像の行に、作品フォルダーの中の画像が出る（CSP の下で読める）", async () => {
  await withVsCode(
    "見たまま：画像の行",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const frame = await openNote(session);
      await waitUntil(
        async () =>
          frame.evaluate(() => {
            const row = document.querySelector<HTMLElement>("#compose p.nl-image");
            if (!row) return false;
            const image = getComputedStyle(row, "::after").backgroundImage;
            // 縦横比が入った＝画像が読めた（1×1 の画像なので 1 / 1）
            return image.includes("url(") && row.style.getPropertyValue("--nl-img-ratio").trim() === "1 / 1";
          }),
        "画像の行に画像が出て、縦横比が読める",
        15_000
      ).catch(async (error: unknown) => {
        const detail = await frame.evaluate(() => {
          const row = document.querySelector<HTMLElement>("#compose p.nl-image");
          return row
            ? { img: row.style.getPropertyValue("--nl-img"), ratio: row.style.getPropertyValue("--nl-img-ratio") }
            : null;
        });
        throw new Error(`${String(error)}（画像の行：${JSON.stringify(detail)}）`);
      });
      // 画像の記法の字は隠れていて、ファイルの字はそのまま
      expect(await hiddenTexts(frame)).toContain("![アーケードの写真](images/arcade.png)");
      expect(await fileText(session)).toBe(ORIGINAL);
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("打って保存すると打った分だけ変わり、Ctrl+Z で元と1バイトも違わない", async () => {
  await withVsCode(
    "見たまま：取り消しと保存",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      const bytesBefore = await readFile(path.join(session.manuscriptFolder, EPISODE));
      await placeCaretAfter(frame, "太字");
      await page.keyboard.insertText("あ");
      await saveUntil(session, ORIGINAL.replace("**太字**", "**太字あ**"), "打った字だけが入る");
      await page.keyboard.press("ControlOrMeta+KeyZ");
      await waitUntil(
        async () => (await frame.evaluate(() => document.getElementById("compose")?.textContent ?? "")).includes("太字**後"),
        "取り消しで画面が戻る",
        10_000
      );
      await saveUntil(session, ORIGINAL, "取り消して保存すると元の字");
      await expectSameBytes(session, bytesBefore);
    },
    NOTE_LAUNCH
  );
}, 180_000);

/** 画面の字（隠した字を含む）が want に戻るまで Ctrl+Z を押す（文書の取り消しの単位は打鍵の便の数で揺れるので、8回まで） */
async function undoUntil(session: E2ESession, frame: Frame, want: string, label: string): Promise<void> {
  const shown = async () => frame.evaluate(() => document.getElementById("compose")?.textContent ?? "");
  for (let i = 0; i < 8; i++) {
    if ((await shown()) === want) return;
    await session.page.keyboard.press("ControlOrMeta+KeyZ");
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if ((await shown()) !== want) throw new Error(`${label}：Ctrl+Z を8回押しても画面が元に戻りません（画面：${JSON.stringify(await shown())}）`);
}

test("見出しに組み直したあと・箇条書きの Enter のあとも、Ctrl+Z で元と1バイトも違わない", async () => {
  await withVsCode(
    "見たまま：組み直しと取り消し",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      const bytesBefore = await readFile(path.join(session.manuscriptFolder, EPISODE));
      const shownBefore = await frame.evaluate(() => document.getElementById("compose")?.textContent ?? "");

      // 打ち終えた ## で行を組み直したあとの取り消し
      await placeCaretBefore(frame, "ふつうの行");
      await page.keyboard.insertText("## ");
      await waitUntil(
        async () => (await frame.locator("#compose p.nl-h2").count()) === 3,
        "打ち終えた ## で行が見出しになる",
        10_000
      );
      await undoUntil(session, frame, shownBefore, "見出しに組み直したあと");
      await saveUntil(session, ORIGINAL, "見出しの組み直しを取り消して保存すると元の字");

      // キーの道（箇条書きの Enter。本文を作って送る）のあとの取り消し
      await placeCaretAfter(frame, "一つ目");
      await page.keyboard.press("Enter");
      await waitUntil(
        async () => (await frame.locator("#compose p.nl-bullet").count()) === 2,
        "箇条書きの Enter で次の行にも印が付く",
        10_000
      );
      await undoUntil(session, frame, shownBefore, "箇条書きの Enter のあと");
      await saveUntil(session, ORIGINAL, "箇条書きの Enter を取り消して保存すると元の字");
      await expectSameBytes(session, bytesBefore);
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("打ち終えた ## で見出しになり、箇条書きの Enter で次の行にも - が入る", async () => {
  await withVsCode(
    "見たまま：打ち終えた記号と箇条書きの Enter",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openNote(session);
      await placeCaretBefore(frame, "ふつうの行");
      await page.keyboard.insertText("## ");
      await waitUntil(
        async () => (await frame.locator("#compose p.nl-h2").count()) === 3,
        "打ち終えた ## で行が見出しになる",
        10_000
      );
      expect(await caretInHidden(frame), "見出しになったあと、カーソルが隠した記号の中にあります").toBe(false);
      await page.keyboard.insertText("見");
      await saveUntil(session, ORIGINAL.replace("ふつうの行", "## 見ふつうの行"), "見出しになった行の中身に打てる");

      await placeCaretAfter(frame, "一つ目");
      await page.keyboard.press("Enter");
      await page.keyboard.insertText("二つ目");
      await saveUntil(
        session,
        ORIGINAL.replace("ふつうの行", "## 見ふつうの行").replace("- 一つ目", "- 一つ目\n- 二つ目"),
        "箇条書きの Enter で次の行にも - が入る"
      );
      // 中身の無い箇条書きで Enter → 印が外れる
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await saveUntil(
        session,
        ORIGINAL.replace("ふつうの行", "## 見ふつうの行").replace("- 一つ目", "- 一つ目\n- 二つ目\n"),
        "中身の無い箇条書きの Enter で印が外れる"
      );
    },
    NOTE_LAUNCH
  );
}, 180_000);
