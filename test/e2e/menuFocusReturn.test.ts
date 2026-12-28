/**
 * 左の列を開いてすぐ原稿を押したら、あとから出来上がったメニュー（WebView）が焦点を取っても、
 * 打った字は原稿に入る（設計書6.124.5。2026-12-28、Mac の全件で見つかった）。
 *
 * VS Code は左の列を開くと、いちばん上の区画へ焦点を移す。区画が WebView で、まだ出来上がっていなければ、
 * 「焦点」の便を溜めておき、出来上がったときに渡す。渡すとき、作者がもう原稿を押しているかは見ない。
 * 速い機械では出来上がるほうが先に済んで重ならないので、**原稿を押したあとに、メニューへ焦点を取らせる**。
 * 取らせ方は2つ：メニューの中から取る形と、VS Code と同じ道（枠の `focus` は VS Code が差し替えていて、
 * 枠へ移したあと、少し遅れて中へ「焦点」の便を送る）
 */
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { watchChordFocus } from "./support/chordFocus";
import { clickToolButton, composeText, openEpisode } from "./support/manuscriptFrame";
import { waitMenuFrame } from "./support/menuRows";
import { SIDEBAR_LAUNCH, treeRow } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { focusedWebviewPlace, pressWorkbenchKey } from "./support/workbenchDom";

const EPISODE = { name: "第1話_はじまり.txt", text: "一話の本文。\n" };

/** 打つ欄。右の線の欄（縦書き×「変換中の線」が右）は、作りがほかの欄と違う（EditContext の付いた div） */
const FACES = [
  { face: "横書き", id: "compose", settings: {} },
  { face: "縦書き・線は右", id: "rline", settings: { "novelai.compositionLine": "right" } },
];

async function openFace(page: Page, id: string): Promise<Frame> {
  const frame = await openEpisode(page, EPISODE.name, "一話の本文");
  if (id === "rline") {
    await clickToolButton(frame, "dir");
    await waitUntil(async () => (await faceText(frame, id)).includes("一話の本文"), "右の線の欄に本文が出る", 20_000);
  }
  return frame;
}

const faceText = (frame: Frame, id: string): Promise<string> =>
  id === "compose" ? composeText(frame) : frame.evaluate((at) => document.getElementById(at)?.textContent ?? "", id);

const STEALS: { name: string; steal: (page: Page, menu: Frame) => Promise<void> }[] = [
  { name: "中から", steal: (_page, menu) => menu.evaluate(() => window.focus()) },
  {
    name: "VS Code と同じ道で",
    steal: async (page) => {
      const taken = await page.evaluate(() => {
        const pane = Array.from(document.querySelectorAll(".pane")).find((one) => one.querySelector(".pane-header")?.textContent?.includes("メニュー"));
        const area = pane?.getBoundingClientRect();
        const face = Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe.webview")).find((one) => {
          const box = one.getBoundingClientRect();
          const y = box.top + box.height / 2;
          return area !== undefined && box.width > 0 && box.left < area.right && y > area.top && y < area.bottom;
        });
        face?.focus();
        return face !== undefined;
      });
      if (!taken) throw new Error("メニューの枠が見つかりません");
    },
  },
];

const STEALS_ON_FACES = FACES.flatMap((face) => STEALS.map((one) => ({ ...face, ...one })));

test.each(STEALS_ON_FACES)("左の列を開いてすぐ原稿を押したら、メニューが遅れて焦点を取っても原稿へ戻り、打った字が入る：$face $name", async ({ steal, id, settings }) => {
  await withVsCode(
    "メニューに取られた焦点",
    [EPISODE],
    async ({ page }) => {
      const frame = await openFace(page, id);
      await pressWorkbenchKey(page, "Control+Alt+Shift+KeyJ");
      const menu = await waitMenuFrame(page);
      const box = await (await frame.frameElement()).boundingBox();
      if (!box) throw new Error("原稿の画面の場所が読めません");
      await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
      const editor = async () => (await focusedWebviewPlace(page)).startsWith("workbench.parts.editor");
      await waitUntil(editor, "押した原稿に焦点が載る", 5_000);

      await steal(page, menu);
      await waitUntil(async () => !(await editor()), "メニューが焦点を取る", 2_000).catch(() => undefined);
      await waitUntil(editor, "メニューに取られた焦点が、原稿へ戻る", 5_000).catch(async (error: unknown) => {
        throw new Error(`${String(error)}（焦点：${await focusedWebviewPlace(page)}）`);
      });
      await page.waitForTimeout(300);
      expect(await editor(), `焦点：${await focusedWebviewPlace(page)}`).toBe(true);
      await page.keyboard.type("abc");
      await waitUntil(async () => (await faceText(frame, id)).includes("abc"), "打った字が原稿に入る", 5_000);
    },
    { ...SIDEBAR_LAUNCH, settings: { ...SIDEBAR_LAUNCH.settings, ...settings } }
  );
}, 180_000);

test.each(STEALS)("左の列を開いてすぐ作品の行を押したら、メニューが遅れて焦点を取っても作品一覧へ戻る：$name", async ({ steal }) => {
  await withVsCode(
    "メニューに取られた作品一覧の焦点",
    [EPISODE],
    async ({ page }) => {
      await openEpisode(page, EPISODE.name, "一話の本文");
      await pressWorkbenchKey(page, "Control+Alt+Shift+KeyJ");
      const menu = await waitMenuFrame(page);
      await treeRow(page, E2E_WORK_TITLE).click();
      const list = () => page.evaluate(() => document.activeElement?.closest(".part.sidebar .monaco-list") != null);
      await waitUntil(list, "押した作品一覧に焦点が載る", 5_000);
      // 押した知らせが拡張機能へ届く間を置く（届く前に取られた分は、見張れない）
      await page.waitForTimeout(200);
      await steal(page, menu);
      await waitUntil(async () => (await focusedWebviewPlace(page)).includes("メニュー"), "メニューが焦点を取る", 2_000).catch(() => undefined);
      await waitUntil(list, "メニューに取られた焦点が、作品一覧へ戻る", 5_000);
      await page.waitForTimeout(300);
      expect(await list()).toBe(true);
    },
    SIDEBAR_LAUNCH
  );
}, 180_000);

/** 左の列を閉じてから原稿を押し、Ctrl+B で開く。原稿は焦点を持ったまま（初めから開いていると、Ctrl+B は閉じるほうになる） */
async function openSidebarFromManuscript(page: Page, frame: Frame): Promise<void> {
  const width = () => page.evaluate(() => Math.round(document.querySelector(".part.sidebar")?.getBoundingClientRect().width ?? 0));
  // 開いたときに出るのが、このアプリの列（メニューの WebView がある列）になるようにしておく
  await pressWorkbenchKey(page, "Control+Alt+Shift+KeyJ");
  await waitMenuFrame(page);
  await pressWorkbenchKey(page, "ControlOrMeta+KeyB");
  await waitUntil(async () => (await width()) === 0, "左の列が閉じる", 5_000);
  // 閉じた・開いた直後は、VS Code が焦点と枠の場所を直している。人が次に押すまでの間を置く
  await page.waitForTimeout(500);
  const box = await (await frame.frameElement()).boundingBox();
  if (!box) throw new Error("原稿の画面の場所が読めません");
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
  await waitUntil(() => frame.evaluate(() => document.hasFocus()), "押した原稿が焦点を持つ", 5_000);
  await page.keyboard.press("ControlOrMeta+KeyB");
  await waitUntil(async () => (await width()) > 100, "左の列が開く", 5_000);
  await page.waitForTimeout(500);
  await waitUntil(() => frame.evaluate(() => document.hasFocus()), "原稿が焦点を持ったまま", 5_000);
}

/** 左の列の開き方。コマンドのキーは焦点が原稿から離れ、Ctrl+B は原稿が持ったまま（どちらも Mac で、次に押した直後に外れた） */
const PULLED = FACES.flatMap((face) => [
  { ...face, open: "列を出すコマンド", key: "Control+Alt+Shift+KeyJ", held: false },
  { ...face, open: "Ctrl+B", key: "ControlOrMeta+KeyB", held: true },
]);

test.each(PULLED)("原稿を押した直後に焦点が外れ、どの画面も持っていなくても、打った字が入る（Mac で起きた形）：$face $open", async ({ id, settings, key, held }) => {
  await withVsCode(
    "押した直後に外れた焦点",
    [EPISODE],
    async ({ page }) => {
      const frame = await openFace(page, id);
      if (held) {
        await watchChordFocus(frame);
        await openSidebarFromManuscript(page, frame);
      } else {
        await pressWorkbenchKey(page, key);
        await waitMenuFrame(page);
      }
      await waitUntil(() => frame.evaluate((want) => document.hasFocus() === want, held), held ? "原稿が焦点を持ったまま" : "原稿が焦点を持っていない", 5_000);
      const box = await (await frame.frameElement()).boundingBox();
      if (!box) throw new Error("原稿の画面の場所が読めません");
      if (held) await frame.evaluate(() => window.addEventListener("pointerdown", () => void (document.body.dataset.pressed = "1"), true));
      // 原稿の枠が焦点を受けたとたんに（もとから持っているときは、押したとたんに）、1回だけ外す
      if (held) {
        void frame.waitForFunction(() => document.body.dataset.pressed === "1", undefined, { polling: 1, timeout: 5_000 }).then(() =>
          page.evaluate(() => {
            (document.activeElement as HTMLElement | null)?.blur();
            document.body.dataset.pulled = "1";
          })
        );
      } else await page.evaluate(() => {
        const until = performance.now() + 5_000;
        const watch = () => {
          const active = document.activeElement as HTMLElement | null;
          if (active?.tagName === "IFRAME" && active.getBoundingClientRect().left > 200) {
            active.blur();
            document.body.dataset.pulled = "1";
          } else if (performance.now() < until) setTimeout(watch, 1);
        };
        watch();
      });
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
      await page.mouse.down();
      await page.waitForTimeout(100);
      await page.mouse.up();
      expect(await page.evaluate(() => document.body.dataset.pulled)).toBe("1");
      await waitUntil(() => frame.evaluate((at) => document.hasFocus() && document.activeElement?.id === at, id), "打つ場所へ焦点が戻る", 5_000);
      await page.keyboard.type("abc");
      await waitUntil(async () => (await faceText(frame, id)).includes("abc"), "打った字が原稿に入る", 5_000);
    },
    { ...SIDEBAR_LAUNCH, settings: { ...SIDEBAR_LAUNCH.settings, ...settings } }
  );
}, 180_000);

test.each(FACES)("Ctrl+B で左の列を開いて押さずに打ち続け、1字目の直後に焦点が外れても、残りの字が入る（Mac で起きた形）：$face", async ({ id, settings }) => {
  await withVsCode(
    "打った直後に外れた焦点",
    [EPISODE],
    async ({ page }) => {
      const frame = await openFace(page, id);
      await watchChordFocus(frame);
      await openSidebarFromManuscript(page, frame);
      // 1字目を打ったとたんに、1回だけ外す
      await frame.evaluate(() => window.addEventListener("keydown", (event) => {
        if (event.key === "a") document.body.dataset.typed = "1";
      }, true));
      const pulled = frame.waitForFunction(() => document.body.dataset.typed === "1", undefined, { polling: 1, timeout: 5_000 }).then(() =>
        page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          document.body.dataset.pulled = "1";
        })
      );
      await page.keyboard.type("a");
      await pulled;
      await waitUntil(() => frame.evaluate((at) => document.hasFocus() && document.activeElement?.id === at, id), "打つ場所へ焦点が戻る", 5_000);
      await page.keyboard.type("bcdef", { delay: 80 });
      await waitUntil(async () => (await faceText(frame, id)).includes("abcdef"), "打った字が順番どおり原稿に入る", 5_000);
    },
    { ...SIDEBAR_LAUNCH, settings: { ...SIDEBAR_LAUNCH.settings, ...settings } }
  );
}, 180_000);
