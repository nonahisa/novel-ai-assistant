/**
 * 飛んで前に出した原稿の画面が、**作者がそのあと開いた窓から焦点を取り返さない**（設計書6.40）。
 *
 * 前に出すと VS Code は焦点をいったん外枠へ移すので、0.25秒後に「戻っていなければ戻す」を頼む（`takeFocus`）。
 * 遅い機械ではその頼みが、作者がコマンドパレットを開いたあとに届き、パレットを閉じていた（2027-01-01）。
 *
 * **VS Code は起こさない**（画面を出さない Edge）。外枠・パレットの代わりは、枠の外の欄 `#outside`。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, say, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

const TEXT = "一行目\n二行目\n三行目\n";

const openInFrame = async (): Promise<Harness> => {
  const h = (await open(TEXT, { inFrame: true })) as unknown as Harness;
  await h.page.focus("#outside");
  return h;
};
const jump = async (h: Harness): Promise<void> => {
  await say(h, { type: "comingForward" });
  await say(h, { type: "revealLine", line: 2, caret: "head" });
  await h.view.waitForFunction(() => document.hasFocus());
};
const outsideHolds = (h: Harness): Promise<boolean> => h.page.evaluate(() => document.activeElement?.id === "outside");

test("本文に焦点が入ったあとで作者が開いた窓から、焦点を取り返さない", async () => {
  const h = await openInFrame();
  await jump(h);
  await h.page.waitForTimeout(400);
  await h.page.focus("#outside");
  await say(h, { type: "takeFocus" });
  await h.page.waitForTimeout(50);
  expect(await outsideHolds(h)).toBe(true);
  await h.page.close();
});

test("飛んですぐでも、キーを押して開いた窓からは取り返さない", async () => {
  const h = await openInFrame();
  await jump(h);
  await h.page.keyboard.press("F1");
  await h.page.focus("#outside");
  await say(h, { type: "takeFocus" });
  await h.page.waitForTimeout(50);
  expect(await outsideHolds(h)).toBe(true);
  await h.page.close();
});

test("前に出したときに外枠へ移った焦点は、いままでどおり本文へ戻す", async () => {
  const h = await openInFrame();
  // 前に見ていたときに長く焦点があっても、それは数えない
  await h.view.evaluate(() => document.getElementById("compose")?.focus());
  await h.page.waitForTimeout(400);
  await h.page.focus("#outside");
  // 知らせが届くのと外枠へ移るのは、ひと続き（間に別の待ちを挟むと、遅い機械で別の形になる）
  await say(h, { type: "comingForward" });
  await h.page.evaluate(() => {
    const inside = document.getElementById("inside") as HTMLIFrameElement;
    (inside.contentWindow as Window).document.getElementById("compose")?.focus();
    (document.getElementById("outside") as HTMLElement).focus();
  });
  await say(h, { type: "takeFocus" });
  await h.view.waitForFunction(() => document.hasFocus() && document.activeElement?.id === "compose", null, { timeout: 5_000 });
  await h.page.close();
});

test("焦点が一度も本文へ入っていなければ、本文へ入れる", async () => {
  const h = await openInFrame();
  await say(h, { type: "comingForward" });
  await say(h, { type: "takeFocus" });
  await h.view.waitForFunction(() => document.hasFocus() && document.activeElement?.id === "compose", null, { timeout: 5_000 });
  await h.page.close();
});
