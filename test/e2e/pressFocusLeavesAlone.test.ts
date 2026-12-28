/**
 * 原稿に字を打った直後・原稿を押した直後に、ほかの欄へ移ったら、続きの字は移った先に入る（設計書6.124.5）。
 *
 * 押した・打った直後に外れた焦点を原稿へ戻す部品（`views/chordFocusScript.ts`。製品では Mac だけに入る）が、作者が自分で
 * 移した焦点まで取り返すと、続きの字が原稿に入ってしまう。移るまでの間を「すぐ・50・150ミリ秒」に分けて見る。
 * 部品が見張るのは Ctrl+B・⌘B のあとの入力だけなので、Ctrl+B で左の列を開いた直後の入力からも見る（50・150ミリ秒。
 * 打ってから40ミリ秒のうちに別の欄を押す速さは、人には無い）。
 * 別の話のタブは、押しただけでは打つ場所に焦点が載らない（もとからの動き）。前の原稿に入らないことだけを見る
 *
 * 変換中に焦点が外れた形も見る。戻しても、変換中の字が減らず、二重にもならない。
 * 外れたとき、横書きの欄は変換が続いたまま、右の線の欄はそこで確定する。続きは、それぞれの続け方で送る
 * （続いている変換へ「い」だけを送ると、外さなくても「あ」が「い」に置き換わる）
 */
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { watchChordFocus } from "./support/chordFocus";
import { clickToolButton, openEpisode } from "./support/manuscriptFrame";
import { SIDEBAR_LAUNCH } from "./support/sidebar";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { activateTab, pressWorkbenchKey, tabLocator } from "./support/workbenchDom";

const FIRST = { name: "第1話_はじまり.txt", text: "一話の本文。\n" };
const SECOND = { name: "第2話_つづき.txt", text: "二話の本文。\n" };
const FACES = [
  { face: "横書き", id: "compose", settings: {} },
  { face: "縦書き・線は右", id: "rline", settings: { "novelai.compositionLine": "right" } },
];

const textOf = (frame: Frame, id: string) => frame.evaluate((at) => document.getElementById(at)?.textContent ?? "", id);

async function openFace(page: Page, episode: { name: string }, needle: string, id: string): Promise<Frame> {
  const frame = await openEpisode(page, episode.name, needle);
  const shown = () => frame.evaluate((at) => (document.getElementById(at)?.getClientRects().length ?? 0) > 0, id);
  if (id === "rline" && !(await shown())) await clickToolButton(frame, "dir");
  await waitUntil(async () => (await shown()) && (await textOf(frame, id)).includes(needle), `${episode.name} の打つ欄に本文が出る`, 20_000);
  return frame;
}

async function middle(frame: Frame): Promise<{ x: number; y: number }> {
  const box = await (await frame.frameElement()).boundingBox();
  if (!box) throw new Error("原稿の画面の場所が読めません");
  return { x: box.x + box.width * 0.6, y: box.y + box.height * 0.5 };
}

async function chatFrame(page: Page): Promise<Frame> {
  let found: Frame | undefined;
  await waitUntil(async () => {
    for (const one of page.frames()) {
      if (await one.evaluate(() => document.getElementById("log") !== null && document.getElementById("input")?.tagName === "TEXTAREA").catch(() => false)) found = one;
    }
    return found !== undefined;
  }, "相談の入力欄が出る", 20_000);
  return found!;
}

test.each(FACES)("打った直後・押した直後にほかの欄へ移ったら、続きの字は移った先に入る：$face", async ({ id, settings }) => {
  await withVsCode(
    "ほかの欄へ移った焦点",
    [FIRST, SECOND],
    async ({ page }) => {
      const second = await openEpisode(page, SECOND.name, "二話の本文");
      const frame = await openFace(page, FIRST, "一話の本文", id);
      await watchChordFocus(frame);
      await pressWorkbenchKey(page, "Control+Alt+Shift+KeyJ");
      const chat = await chatFrame(page);
      await page.waitForTimeout(1_500);
      const palette = page.locator(".quick-input-widget input.input");
      const secondTab = await tabLocator(page, SECOND.name);
      const chatArea = await chat.locator("#input").boundingBox();
      const tabArea = await secondTab.boundingBox();
      if (!chatArea || !tabArea) throw new Error("移る先の場所が読めません");
      const at = (box: { x: number; y: number; width: number; height: number }) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

      const places = [
        {
          name: "原稿の検索欄",
          go: () => page.keyboard.press("ControlOrMeta+KeyF"),
          read: () => frame.evaluate(() => (document.getElementById("findInput") as HTMLInputElement).value),
          back: async () => {
            await frame.evaluate(() => void ((document.getElementById("findInput") as HTMLInputElement).value = ""));
            await page.keyboard.press("Escape");
          },
        },
        {
          name: "相談の入力欄",
          go: () => page.mouse.click(at(chatArea).x, at(chatArea).y),
          read: () => chat.evaluate(() => (document.getElementById("input") as HTMLTextAreaElement).value),
          back: () => chat.locator("#input").fill(""),
        },
        {
          name: "コマンドパレット",
          go: () => page.keyboard.press("F1"),
          read: () => palette.inputValue({ timeout: 1_000 }).catch(() => ""),
          back: () => page.keyboard.press("Escape"),
        },
        {
          name: "別の話",
          go: async () => {
            await page.mouse.click(at(tabArea).x, at(tabArea).y);
            // 別の話の画面が前に出て、焦点を受けるまで
            await page.waitForTimeout(700);
          },
          read: () => textOf(second, id),
          back: () => activateTab(page, FIRST.name),
        },
      ];
      const wrong: string[] = [];
      for (const place of places) {
        for (const how of ["打った", "押した", "Ctrl+B のあとに打った"]) {
          for (const wait of how.startsWith("Ctrl") ? [50, 150] : [0, 50, 150]) {
            const spot = await middle(frame);
            await page.mouse.click(spot.x, spot.y);
            await waitUntil(() => frame.evaluate((want) => document.hasFocus() && document.activeElement?.id === want, id), "原稿が焦点を持つ", 5_000);
            await page.waitForTimeout(500);
            if (how.startsWith("Ctrl")) {
              // 閉じて、開き直す。開いた列は場所が前と同じ
              await page.keyboard.press("ControlOrMeta+KeyB");
              await page.waitForTimeout(700);
              const again = await middle(frame);
              await page.mouse.click(again.x, again.y);
              await page.waitForTimeout(300);
              await page.keyboard.press("ControlOrMeta+KeyB");
              await page.waitForTimeout(900);
            }
            const before = await textOf(frame, id);
            if (how !== "押した") await page.keyboard.press("k");
            else await page.mouse.click(spot.x, spot.y);
            if (wait) await page.waitForTimeout(wait);
            await place.go();
            await page.waitForTimeout(place.name === "コマンドパレット" ? 300 : 0);
            await page.keyboard.type("xyz", { delay: 80 });
            await page.waitForTimeout(400);
            const now = await place.read();
            const after = await textOf(frame, id);
            const label = `${place.name}・${how}・${wait}ms`;
            if (place.name !== "別の話" && !now.includes("xyz")) wrong.push(`${label}：移った先「${now}」`);
            if (after.replace(/[^xyz]/g, "") !== before.replace(/[^xyz]/g, "")) wrong.push(`${label}：原稿に入った「${after}」`);
            if (how !== "押した" && after.split("k").length !== before.split("k").length + 1) wrong.push(`${label}：打った字が原稿に無い「${after}」`);
            await place.back();
            await page.waitForTimeout(300);
          }
        }
      }
      expect(wrong).toEqual([]);
    },
    { ...SIDEBAR_LAUNCH, settings: { ...SIDEBAR_LAUNCH.settings, ...settings } }
  );
}, 240_000);

test.each(FACES)("変換の1字目で焦点が外れて戻っても、変換中の字は減らず二重にもならず、続きの変換が入る：$face", async ({ id, settings }) => {
  await withVsCode(
    "変換中に外れた焦点",
    [FIRST],
    async ({ page }) => {
      const frame = await openFace(page, FIRST, "一話の本文", id);
      await watchChordFocus(frame);
      await pressWorkbenchKey(page, "Control+Alt+Shift+KeyJ");
      await page.waitForTimeout(1_500);
      await pressWorkbenchKey(page, "ControlOrMeta+KeyB");
      await page.waitForTimeout(700);
      const spot = await middle(frame);
      await page.mouse.click(spot.x, spot.y);
      await page.waitForTimeout(500);
      const cdp = await page.context().newCDPSession(page);
      const compose = (text: string) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      const process = () => cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Process", code: "KeyA", windowsVirtualKeyCode: 229 });
      // 左の列を開くキーのあと（部品が見張る形）
      await page.keyboard.press("ControlOrMeta+KeyB");
      await page.waitForTimeout(800);
      await waitUntil(() => frame.evaluate((want) => document.hasFocus() && document.activeElement?.id === want, id), "原稿が焦点を持ったまま", 5_000);
      await process();
      await compose("あ");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await waitUntil(() => frame.evaluate((want) => document.hasFocus() && document.activeElement?.id === want, id), "打つ場所へ焦点が戻る", 3_000);
      expect((await textOf(frame, id)).split("あ").length - 1).toBe(1);
      const rest = id === "compose" ? "あい" : "い";
      await process();
      await compose(rest);
      await compose(`${rest}う`);
      await cdp.send("Input.insertText", { text: `${rest}う` });
      await page.waitForTimeout(400);
      const last = await textOf(frame, id);
      expect(last.split("あいう").length - 1, last).toBe(1);
      expect(last.split("あ").length - 1, last).toBe(1);
    },
    { ...SIDEBAR_LAUNCH, settings: { ...SIDEBAR_LAUNCH.settings, ...settings } }
  );
}, 180_000);
