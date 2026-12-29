/**
 * 脚本の面（入口「原稿（脚本）」。設計書6.70.3、作者の決定 2026-11-18・2026-12-06）。
 *
 * 見張ること：
 * - Alt+1 で行の頭だけが ○ に替わり、ファイルへ入り、Ctrl+Z 1回で戻る
 * - 空の行の頭の Tab が ト書き→柱→台詞（役名の候補から Enter）と巡り、続けて打てる
 * - 場面の札を引きずると、移す行数が札の上に出て、場面のまとまりが移り、Ctrl+Z 1回で戻る
 * - 対照：横書きの入口（小説）の画面には、脚本の面の部品が出ない
 *
 * 日本語入力の本物の変換（変換中は Tab・Alt+数字・Enter を IME へ渡す）は、ここでは見張れない
 * （スキル e2e「見張れないもの」）。作者の実機で確かめる。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { composeText, footText, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { tabIsDirty } from "./support/workbenchDom";

const EPISODE = "001_雨の古書店.md";
const ORIGINAL = [
  "○古書店・店内（夜）",
  "　雨音。千尋が歩いてくる。",
  "千尋「すみません」",
  "店主「開いてるよ」",
  "",
  "○同・店の外（夜）",
  "　軒下で、遠野が雨宿りしている。",
  "遠野「千尋さん」",
  "",
].join("\n");

/** 原稿を「原稿（脚本）」の入口で開く（関連付けを脚本の入口へ。横書きで組む） */
const SCRIPT_LAUNCH: LaunchOptions = {
  settings: {
    "workbench.editorAssociations": {
      "*.txt": "novelai.manuscriptEditorScript",
      "*.md": "novelai.manuscriptEditorScript",
    },
    "novelai.manuscriptEditor.vertical": false,
  },
};

async function fileText(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n");
}

/** 保存して、ファイルが want になるまで待つ（未保存の印が付いてから押す。届かなければ押し直す） */
async function saveUntil(session: E2ESession, want: string, label: string): Promise<void> {
  await waitUntil(async () => tabIsDirty(session.page, EPISODE), `${label}：タブに未保存の印が付く`, 10_000).catch(() => undefined);
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    await session.page.keyboard.press("ControlOrMeta+KeyS");
    try {
      await waitUntil(async () => (last = await fileText(session)) === want, `${label}（${attempt}回目の Ctrl+S）`, 8_000);
      return;
    } catch {
      /* 押し直す */
    }
  }
  throw new Error(`${label}：ファイルが期待の形になりません（ファイル：${JSON.stringify(last)}／期待：${JSON.stringify(want)}）`);
}

/**
 * 組んで書く面の字を、**行ごとに `\n` 1つでつないで**読む（ファイルと同じ数え方）。
 *
 * 面の行は `<p class="line">` なので、innerText（`composeText`）は行の間を `\n\n` で返す。
 * 前は innerText に「」\n　\n」を待っていたので、製品が正しい行にト書きを当てても一致せず、
 * ノートPCで「ト書きにしました」が出たまま時間切れになった（2026-12-06、画面の外の Chromium と
 * 代役のホストで、innerText では一致せず、行で読むと一致することを確かめた）
 */
async function screenLines(frame: Frame): Promise<string> {
  return frame.evaluate(() =>
    Array.from(document.querySelectorAll("#compose p.line"))
      .map((line) => line.textContent ?? "")
      .join("\n")
  );
}

/**
 * 画面（行で読んだ字）が条件を満たすまで待つ。時間切れのときは、画面の字・ファイルの字・
 * 本文の下の一言を JSON で添える（離れた機械で落ちても、どの行に何が入ったかが読めるように）
 */
async function waitScreen(
  session: E2ESession,
  frame: Frame,
  ok: (lines: string) => boolean,
  label: string
): Promise<void> {
  await waitUntil(async () => ok(await screenLines(frame)), label, 10_000).catch(async (error: unknown) => {
    const file = await fileText(session).catch((readError: unknown) => `（読めません：${String(readError)}）`);
    throw new Error(
      `${String(error)}（画面：${JSON.stringify(await screenLines(frame))}／ファイル：${JSON.stringify(file)}／` +
        `本文の下の一言：${JSON.stringify(await footText(frame, "note"))}）`
    );
  });
}

/** 拡張機能の読み分けが届き、札が並ぶまで待つ */
async function waitForCards(frame: Frame, count: number): Promise<void> {
  await waitUntil(
    async () => (await frame.locator(".script-card[data-index]").count()) === count,
    `場面の札が${count}枚並ぶ`,
    15_000
  );
}

test("Alt+1 で行の頭だけが ○ に替わり、保存でファイルへ入り、Ctrl+Z 1回で戻る", async () => {
  await withVsCode(
    "脚本の面の Alt+1",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "雨宿りしている");
      expect(await frame.locator("#scriptBar").count(), "脚本の入口の画面に上の列（台本）がありません").toBe(1);
      await waitForCards(frame, 2);

      await placeCaretAfter(frame, "雨音");
      await page.keyboard.press("Alt+Digit1");
      await waitUntil(async () => (await composeText(frame)).includes("○雨音。千尋が歩いてくる。"), "Alt+1 で行が柱になる", 10_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（画面：${JSON.stringify(await composeText(frame))}）`);
        }
      );
      const switched = ORIGINAL.replace("　雨音。", "○雨音。");
      await saveUntil(session, switched, "柱に替えた行がファイルに入る");

      await frame.locator("#compose").click();
      await page.keyboard.press("ControlOrMeta+KeyZ");
      await waitUntil(async () => (await composeText(frame)).includes("　雨音。"), "Ctrl+Z 1回でト書きへ戻る", 10_000);
      await saveUntil(session, ORIGINAL, "戻した形がファイルに入る");
    },
    SCRIPT_LAUNCH
  );
}, 180_000);

test("空の行の頭の Tab は ト書き→柱→台詞 と巡り、台詞は役名の候補から Enter で選んで続けて打てる", async () => {
  await withVsCode(
    "脚本の面の Tab",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "雨宿りしている");
      await waitForCards(frame, 2);

      await placeCaretAfter(frame, "開いてるよ」");
      await page.keyboard.press("Enter");
      // 空の行が2つ並ぶ（Enter で作った行と、場面の切れ目の行）
      await waitScreen(session, frame, (lines) => lines.includes("開いてるよ」\n\n\n○同"), "Enter で空の行ができる");

      // Tab は Enter で作った上の空の行に当たる（下の空の行＝場面の切れ目へ入らない）
      await page.keyboard.press("Tab");
      await waitScreen(session, frame, (lines) => lines.includes("開いてるよ」\n　\n\n○同"), "Tab 1回でト書き（全角空白）");
      await page.keyboard.press("Tab");
      await waitScreen(session, frame, (lines) => lines.includes("開いてるよ」\n○\n\n○同"), "Tab 2回で柱（○）");
      await page.keyboard.press("Tab");
      await waitUntil(async () => frame.evaluate(() => document.getElementById("scriptPick")?.classList.contains("open") === true), "Tab 3回で役名の候補が出る", 10_000).catch(
        async (error: unknown) => {
          throw new Error(
            `${String(error)}（画面：${JSON.stringify(await screenLines(frame))}／ファイル：${JSON.stringify(await fileText(session).catch(() => "（読めません）"))}／` +
              `本文の下の一言：${JSON.stringify(await footText(frame, "note"))}）`
          );
        }
      );
      const names = await frame.locator("#scriptPickList div").allTextContents();
      expect(names, "役名の候補に本文の台詞の役名が並びません").toEqual(expect.arrayContaining(["千尋", "店主", "遠野"]));
      // 掛け合い（千尋→店主）のあとなので、最初に選んでいるのは千尋
      expect(await frame.locator("#scriptPickList div.on").textContent()).toBe("千尋");
      await page.keyboard.press("Enter");
      await waitScreen(session, frame, (lines) => lines.includes("開いてるよ」\n千尋「」\n\n○同"), "Enter で 千尋「」 が入る");
      await page.keyboard.insertText("やあ");
      const want = ORIGINAL.replace("店主「開いてるよ」\n", "店主「開いてるよ」\n千尋「やあ」\n");
      await saveUntil(session, want, "台詞の行がファイルに入る");
    },
    SCRIPT_LAUNCH
  );
}, 180_000);

test("場面の札を引きずると、移す行数が札の上に出て、場面のまとまりが移り、Ctrl+Z 1回で戻る", async () => {
  await withVsCode(
    "脚本の面の場面の札",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "雨宿りしている");
      await waitForCards(frame, 2);

      const second = await frame.locator(".script-card[data-index='1']").boundingBox();
      const first = await frame.locator(".script-card[data-index='0']").boundingBox();
      if (!second || !first) throw new Error("場面の札の位置を測れません");
      await page.mouse.move(second.x + 20, second.y + 20);
      await page.mouse.down();
      await page.mouse.move(second.x + 8, second.y + 22, { steps: 4 });
      await page.mouse.move(first.x + 5, first.y + 22, { steps: 8 });
      const badge = await frame.locator(".script-card .badge").textContent();
      expect(badge, "移す前に、移す行数が札の上に出ていません").toBe("3行を移す");
      await page.mouse.up();

      const moved = [
        "○同・店の外（夜）",
        "　軒下で、遠野が雨宿りしている。",
        "遠野「千尋さん」",
        "○古書店・店内（夜）",
        "　雨音。千尋が歩いてくる。",
        "千尋「すみません」",
        "店主「開いてるよ」",
        "",
        "",
      ].join("\n");
      await waitUntil(async () => (await composeText(frame)).startsWith("○同・店の外（夜）"), "場面が前へ移る", 10_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（画面：${JSON.stringify(await composeText(frame))}）`);
        }
      );
      await saveUntil(session, moved, "移した本文がファイルに入る");

      await frame.locator("#compose").click();
      await page.keyboard.press("ControlOrMeta+KeyZ");
      await waitUntil(async () => (await composeText(frame)).startsWith("○古書店・店内（夜）"), "Ctrl+Z 1回で元の並びへ戻る", 10_000);
      await saveUntil(session, ORIGINAL, "戻した並びがファイルに入る");
    },
    SCRIPT_LAUNCH
  );
}, 180_000);

test("対照：横書きの入口（小説）の画面には、脚本の面の部品が出ない", async () => {
  await withVsCode("横書きの入口に脚本の部品が無い", [{ name: EPISODE, text: ORIGINAL }], async (session) => {
    const frame = await openEpisode(session.page, EPISODE, "雨宿りしている");
    expect(await frame.locator("#scriptBar").count()).toBe(0);
    expect(await frame.locator("#scriptCards").count()).toBe(0);
    expect(await frame.evaluate(() => document.body.classList.contains("script-surface"))).toBe(false);
  });
}, 180_000);
