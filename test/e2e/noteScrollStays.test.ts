/**
 * 打ったときに、書く面が飛ばない（作者 2026-12-20「改行などの操作で画面が大きくずれます」。設計書6.69・6.34.5）。
 *
 * 1. 原稿（note）：見出しの多い記事で字を打つ・Enter を押しても、見ている所が動かない。
 *    直す前は、1打ごとに全部の行から見たままの印を外して付け直しており、外れているあいだに配置が計算されると、
 *    上にある見出しの数だけ（1つ約54px）流れた。**同じ行でも飛ぶ回と飛ばない回がある**ので、多くの行で見る
 * 2. 原稿（note）：画面の下の端で Enter を押しても、新しい行が隠れたままにならない
 * 3. 小説の原稿（縦書き・横書き、.txt・.md）：「……」「――」・半角数字で終わる行で Enter を押して打った字が、
 *    次の行に入る。直す前（0.74.10〜1.26.0）は、カーソルが原稿の頭へ飛び、打った字が1行目に入った。
 *    Shift+Enter・変換を確定した直後の Enter は、直す前から正しい（壊していないことを見る）
 *
 * 行の総当たりは画面を出さない Edge（scripts/manuscriptHarness.mjs）で見た。ここは本物の VS Code の中でも
 * 同じになるかを見る。**AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { turnVertical, VERTICAL_LAUNCH } from "./support/verticalFace";
import { withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const NOTE_LAUNCH: LaunchOptions = {
  settings: { "workbench.editorAssociations": { "*.md": "novelai.manuscriptEditorNote" } },
};

const FILL = "駅前の道は朝から人が多く、店の前まで列が伸びていた。".repeat(3);
const ARTICLE = ["# 飛びの試し", ""]
  .concat(
    ...Array.from({ length: 14 }, (_, i) => [
      `## 見出し${i}番`,
      "",
      `話${i}の初め。**太字**の後ろ。${FILL}段落${i}の尻`,
      "",
      `- 項目${i}のひとつ`,
      "",
      `短い行${i}です`,
      "",
    ])
  )
  .join("\n");

/**
 * 「見出しN番」の後ろの、その種類の初めの行を、書く面の上から top px の所へ置き、行の尻にカーソルを置く。
 * 戻り値は流れの位置と、行の下端から書く面の下端までの空き
 */
async function settleIn(
  frame: Frame,
  chapter: number,
  kind: string,
  top: number
): Promise<{ scroll: number; room: number }> {
  return frame.evaluate(async ([from, want, at]) => {
    const compose = document.getElementById("compose") as HTMLElement;
    compose.focus();
    const rows = Array.from(compose.children);
    const head = rows.findIndex((item) => (item.textContent ?? "").includes(`見出し${from}番`));
    const row = rows.slice(head).find((item) =>
      want === "空行" ? item.textContent === "" : (item.textContent ?? "").includes(want)
    );
    if (head < 0 || !row) throw new Error(`行が無い：見出し${from}の${want}`);
    compose.scrollTop += row.getBoundingClientRect().top - compose.getBoundingClientRect().top - at;
    window.getSelection()?.collapse(row, row.childNodes.length);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const bottom = compose.getBoundingClientRect().top + compose.clientHeight;
    return { scroll: compose.scrollTop, room: bottom - row.getBoundingClientRect().bottom };
  }, [chapter, kind, top] as const);
}

/** needle で終わる行を、画面の下の端へ置き、行の尻にカーソルを置く */
async function settleAtEdge(frame: Frame, needle: string): Promise<void> {
  // 字で探す placeCaretAfter は使えない（半角数字は縦中横の印で別の節点に分かれる）。押して焦点だけ移す
  await frame.locator("#compose").click();
  await frame.evaluate(async (text) => {
    const compose = document.getElementById("compose") as HTMLElement;
    compose.focus();
    const row = Array.from(compose.children).find((item) => (item.textContent ?? "").endsWith(text));
    if (!row) throw new Error(`行が無い：${text}`);
    compose.scrollTop += row.getBoundingClientRect().bottom - compose.getBoundingClientRect().bottom + 4;
    window.getSelection()?.collapse(row, row.childNodes.length);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }, needle);
}

const scrollNow = (frame: Frame): Promise<number> =>
  frame.evaluate(() => (document.getElementById("compose") as HTMLElement).scrollTop);

const shown = (frame: Frame): Promise<string> =>
  frame.evaluate(() => document.getElementById("compose")?.textContent ?? "");

const rowCount = (frame: Frame): Promise<number> => frame.locator("#compose > p").count();

async function openArticle(page: Parameters<typeof openEpisode>[0]): Promise<Frame> {
  const frame = await openEpisode(page, "001_飛び.md", "短い行13です");
  await waitUntil(
    async () => (await frame.locator("#compose p.nl-h2:not(.nl-title)").count()) === 14,
    "書く面の見出しが見たままに組まれる"
  );
  return frame;
}

/**
 * 打つ行の下に要る空き。下の端にかかる行で打てば、打った字を見せるために送るのが正しい（下の端の試験が
 * 求めている動き）。ノートPC（1920×1200・150%）は書く面が低く、「上から400px」の行がこれに当たって、
 * 正しい送り（字27px・Enter34px）を飛びと数えていた（2026-12-23）。折り返しの1行と Enter の1行が入る広さ
 */
const ROOM_FOR_TYPING = 110;

test("原稿（note）：見出しの多い記事で、字を打っても Enter を押しても画面が飛ばない", async () => {
  await withVsCode(
    "書く面の飛び：note",
    [{ name: "001_飛び.md", text: ARTICLE }],
    async ({ page }) => {
      const frame = await openArticle(page);
      // iframe へ焦点を移す（キーが WebView へ届くようにする）
      await frame.locator("#compose").click();
      const moved: string[] = [];
      let checked = 0;
      // 飛ぶかどうかは、行の種類と画面の中の位置の組で決まる（直す前は、この形の60通り中16通り）。総当たりにする
      for (const top of [100, 250, 400]) {
        for (const chapter of [4, 7, 10]) {
          for (const kind of ["空行", "段落", "項目"]) {
            const label = `見出し${chapter}の${kind}（上から${top}px）`;
            const { scroll: before, room } = await settleIn(frame, chapter, kind, top);
            if (room < ROOM_FOR_TYPING) continue;
            checked += 1;
            const chars = (await shown(frame)).length;
            await page.keyboard.press("a");
            await waitUntil(async () => (await shown(frame)).length === chars + 1, `${label}に a が入る`);
            await page.waitForTimeout(150);
            const typed = await scrollNow(frame);
            if (Math.abs(typed - before) > 3) moved.push(`${label}：字 ${Math.round(typed - before)}`);

            const rows = await rowCount(frame);
            await page.keyboard.press("Enter");
            await waitUntil(async () => (await rowCount(frame)) === rows + 1, `${label}で行が増える`);
            await page.waitForTimeout(150);
            const entered = await scrollNow(frame);
            if (Math.abs(entered - typed) > 3) moved.push(`${label}：Enter ${Math.round(entered - typed)}`);
          }
        }
      }
      // 書く面が低い機械でも、総当たりと呼べる数を見ている（全部飛ばして通るのを防ぐ）
      expect(checked, "書く面が低すぎて、見られた行が足りません").toBeGreaterThanOrEqual(12);
      expect(moved, "画面が飛んだ行があります").toEqual([]);
    },
    NOTE_LAUNCH
  );
}, 240_000);

test("原稿（note）：画面の下の端で Enter を押しても、新しい行が見える", async () => {
  await withVsCode(
    "書く面の飛び：下の端",
    [{ name: "001_飛び.md", text: ARTICLE }],
    async ({ page }) => {
      const frame = await openArticle(page);
      const hidden: string[] = [];
      for (const tail of ["見出し5番", "短い行6です", "段落7の尻", "項目8のひとつ"]) {
        await settleAtEdge(frame, tail);
        const rows = await rowCount(frame);
        await page.keyboard.press("Enter");
        await waitUntil(async () => (await rowCount(frame)) === rows + 1, `「${tail}」の後ろで行が増える`);
        await page.waitForTimeout(200);
        const over = await frame.evaluate(() => {
          const compose = document.getElementById("compose") as HTMLElement;
          const node = window.getSelection()?.focusNode ?? null;
          const item = node && node.nodeType === 1 ? (node as Element) : node?.parentElement ?? null;
          const row = item?.closest("#compose > p");
          if (!row) return 9999;
          return row.getBoundingClientRect().bottom - compose.getBoundingClientRect().bottom;
        });
        if (over > 2) hidden.push(`${tail}：${Math.round(over)}px 下`);
      }
      expect(hidden, "新しい行が画面の下に隠れています").toEqual([]);
    },
    NOTE_LAUNCH
  );
}, 180_000);

/** 印（三点リーダ・ダッシュ・縦中横）で終わる行。どれも本文に1つだけ */
const MARK_TAILS = ["そう言って……", "そう言って――", "その数は10"];
const MARK_ROWS = ["一行目", "二行目", ...MARK_TAILS, "段落の中の改行……", "変換した直後", "終わりの行"];

/** want と同じ字の行の尻へカーソルを置く */
async function caretAtRowEnd(frame: Frame, want: string): Promise<void> {
  await placeCaretAfter(frame, "一行目");
  await frame.evaluate((text) => {
    const compose = document.getElementById("compose") as HTMLElement;
    const row = Array.from(compose.children).find((item) => item.textContent === text);
    if (!row) throw new Error(`行が無い：${text}`);
    window.getSelection()?.collapse(row, row.childNodes.length);
  }, want);
}

for (const vertical of [false, true]) {
  for (const extension of ["txt", "md"]) {
    const name = `${vertical ? "縦書き" : "横書き"}・.${extension}`;
    test(`小説の原稿（${name}）：……・――・半角数字で終わる行で改行して打った字が、次の行に入る`, async () => {
      const episode = `001_印の行.${extension}`;
      const body = [...MARK_ROWS, ""].join("\n");
      await withVsCode(
        `印で終わる行の改行（${name}）`,
        [{ name: episode, text: body }],
        async (session) => {
          const { page } = session;
          const opened = await openEpisode(page, episode, "終わりの行");
          const frame = vertical ? await turnVertical(session, "終わりの行") : opened;
          const type = async (text: string): Promise<void> => {
            await page.waitForTimeout(150);
            await page.keyboard.insertText(text);
            await waitUntil(async () => (await shown(frame)).includes(text), `「${text}」が入る`);
          };

          for (const [index, tail] of MARK_TAILS.entries()) {
            await caretAtRowEnd(frame, tail);
            await page.keyboard.press("Enter");
            await type(`次の行${index}`);
          }
          await caretAtRowEnd(frame, "段落の中の改行……");
          await page.keyboard.press("Shift+Enter");
          await type("次の行Ａ");
          await caretAtRowEnd(frame, "変換した直後");
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.imeSetComposition", { text: "に……", selectionStart: 3, selectionEnd: 3 });
          await page.waitForTimeout(80);
          await cdp.send("Input.insertText", { text: "に……" });
          await page.keyboard.press("Enter");
          await type("次の行Ｂ");

          const want = [
            "一行目",
            "二行目",
            ...MARK_TAILS.flatMap((tail, index) => [tail, `次の行${index}`]),
            "段落の中の改行……",
            "次の行Ａ",
            "変換した直後に……",
            "次の行Ｂ",
            "終わりの行",
            "",
          ].join("\n");
          let last = "";
          for (let attempt = 0; attempt < 5 && last !== want; attempt++) {
            await page.keyboard.press("ControlOrMeta+KeyS");
            await page.waitForTimeout(800);
            // 書き戻しの途中はファイルが一瞬無い。読めなければ次の回で見る
            last = (await readFile(path.join(session.manuscriptFolder, episode), "utf8").catch(() => "")).replace(/\r\n/g, "\n");
          }
          expect(last, "保存したファイル").toBe(want);
        },
        {
          ...(vertical ? VERTICAL_LAUNCH : {}),
          settings: {
            "workbench.editorAssociations": {
              "*.txt": "novelai.manuscriptEditorHorizontal",
              "*.md": "novelai.manuscriptEditorHorizontal",
            },
          },
        }
      );
    }, 120_000);
  }
}
