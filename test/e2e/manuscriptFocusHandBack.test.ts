/**
 * 飛んで前に出した原稿の画面が、**作者がそのあと開いた窓から焦点を取り返さない**（設計書6.40）。
 *
 * 前に出すと VS Code は焦点をいったん外枠へ移すので、0.25秒後に「戻っていなければ戻す」を頼む（`takeFocus`）。
 * 遅い機械ではその頼みが、作者がコマンドパレットを開いたあとに届き、パレットを閉じていた（2027-01-01）。
 *
 * **VS Code は起こさない**（画面を出さない Edge）。枠の重なりは VS Code と同じ2重にし、知らせも外枠から送る。
 */
import { afterAll, expect, test } from "vitest";
import type { Frame } from "playwright-core";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

const TEXT = "一行目\n二行目\n三行目\n";

const openFrames = async (): Promise<{ h: Harness; outer: Frame; view: Frame }> => {
  const h = (await open(TEXT, { webviewFrames: true })) as unknown as Harness;
  const view = h.view as Frame;
  await h.page.focus("#outside");
  return { h, view, outer: view.parentFrame()! };
};
/** 外枠から知らせを送る（VS Code の webview と同じ道。送り主が外枠になる） */
const tell = (outer: Frame, message: unknown): Promise<void> =>
  outer.evaluate((m) => (document.getElementById("inside") as HTMLIFrameElement).contentWindow!.postMessage(m, "*"), message);
const jump = async (outer: Frame, view: Frame): Promise<void> => {
  // 前に出すと、VS Code は外枠へ焦点を移す
  await outer.evaluate(() => window.focus());
  await tell(outer, { type: "revealLine", line: 2, caret: "head" });
  await view.waitForFunction(() => document.hasFocus() && document.activeElement?.id === "compose");
};
const backInText = (view: Frame): Promise<unknown> =>
  view.waitForFunction(() => document.hasFocus() && document.activeElement?.id === "compose", null, { timeout: 5_000 });

test("飛んだあとに作者が開いた窓からは取り返さず、そこへ打った字が原稿に入らない", async () => {
  const { h, outer, view } = await openFrames();
  await jump(outer, view);
  await h.page.focus("#outside");
  await tell(outer, { type: "takeFocus" });
  await h.page.waitForTimeout(100);
  await h.page.keyboard.insertText("ルビ");
  expect(await h.page.inputValue("#outside")).toBe("ルビ");
  expect(await h.doc()).toBe(TEXT);
  await h.page.close();
});

const openWhile = async (where: "outside" | "outer", right = false): Promise<{ h: Harness; outer: Frame; view: Frame }> => {
  const h = (await open(TEXT, { webviewFrames: true, openWhile: where, compose: !right, vertical: right, compositionLine: right ? "right" : undefined })) as unknown as Harness;
  const view = h.view as Frame;
  return { h, view, outer: view.parentFrame()! };
};

test.each([false, true])("まだ開いていない話の読み込み中に開いた窓からも取り返さず、戻ってきたら飛んだ所から打てる（右傍線：%s）", async (right) => {
  const { h, outer, view } = await openWhile("outside", right);
  await tell(outer, { type: "revealLine", line: 2, caret: "head" });
  await h.page.waitForTimeout(700);
  await h.page.keyboard.insertText("ルビ");
  expect(await h.page.inputValue("#outside")).toBe("ルビ");
  expect(await h.doc()).toBe(TEXT);
  // パレットを閉じると、VS Code は外枠へ焦点を移してから、中の画面へ移す
  await h.page.evaluate(() => (document.getElementById("outer") as HTMLIFrameElement).contentWindow!.focus());
  await outer.evaluate(() => (document.getElementById("inside") as HTMLIFrameElement).contentWindow!.focus());
  await view.waitForFunction((id) => document.activeElement?.id === id, right ? "rline" : "compose", { timeout: 5_000 });
  await h.page.keyboard.insertText("印");
  expect(await h.doc()).toBe(TEXT.replace("二行目", "印二行目"));
  await h.page.close();
});

test("読み込み中に外枠が焦点を持っていれば、いままでどおり本文へ入る", async () => {
  const { h, view } = await openWhile("outer");
  await backInText(view);
  await h.page.close();
});

test("焦点が外枠に残っていたら、本文へ戻す", async () => {
  const { h, outer, view } = await openFrames();
  await jump(outer, view);
  // VS Code と同じ命令で外枠へ移す
  await h.page.evaluate(() => (document.getElementById("outer") as HTMLIFrameElement).contentWindow!.focus());
  expect(await view.evaluate(() => document.hasFocus()), "外枠へ移っていません").toBe(false);
  await tell(outer, { type: "takeFocus" });
  await backInText(view);
  await h.page.close();
});

test("画面は焦点を持っているのに本文の欄だけ外れていたら、本文へ戻す", async () => {
  const { h, outer, view } = await openFrames();
  await jump(outer, view);
  await view.evaluate(() => document.getElementById("compose")?.blur());
  await tell(outer, { type: "takeFocus" });
  await backInText(view);
  await h.page.close();
});
