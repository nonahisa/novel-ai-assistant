/**
 * なろうの前書き・後書きの画面：読み込みが裏で終わっても、前の画面で打っている字を取らない（設計書6.79.10）。
 * 原稿エディターと同じ形（`manuscriptFocusHandBack.test.ts`）。**VS Code は起こさない**（画面を出さない Edge）。
 */
import { chromium, type Browser, type Frame, type Page } from "playwright-core";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildNarouNotesPanelHtml } from "../../src/views/narouNotesPanelHtml";

let browser: Browser;
beforeAll(async () => {
  const executablePath = process.env.NOVELAI_HARNESS_BROWSER;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: "msedge" }) });
}, 60_000);
afterAll(() => browser.close());

/** 前書きの画面を枠の中に開く。`front` は、拡張機能から見て前にいるか */
async function openNotes(front: boolean, stolen = false): Promise<{ page: Page; view: Frame }> {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.setContent("<textarea id=manuscript></textarea><iframe id=notes style='width:800px;height:500px'></iframe>");
  await page.exposeFunction("BACK", () => page.focus("#manuscript"));
  const outer = (await (await page.$("#notes"))!.contentFrame())!;
  await outer.setContent("<iframe id=inside style='width:780px;height:480px'></iframe>");
  const boot = `<script nonce="N">
    window.POSTED = []; window.FRONT = ${front};
    window.SAY = function (m) { setTimeout(function () { window.postMessage(m, "*"); }, 30); };
    window.acquireVsCodeApi = function () { return { postMessage: function (m) {
      window.POSTED.push(m);
      if (m.type === "ready") window.SAY({ type: "fill", preface: "前からの字", postscript: "" });
      if (m.type === "askFront") { window.SAY({ type: "front", on: window.FRONT, answer: true }); if (m.holds && !window.FRONT) window.BACK(); }
    } }; };
  </script>`;
  const html = buildNarouNotesPanelHtml("N", "'self'", 20_000).replace('<script nonce="N">', () => boot + '<script nonce="N">');
  if (!front) await page.evaluate(() => { document.getElementById("notes")!.style.visibility = "hidden"; });
  if (!front) await page.focus("#manuscript");
  // VS Code が溜めていた「焦点を入れて」が届いた形
  if (stolen) await page.evaluate(() => (document.getElementById("notes") as HTMLIFrameElement).contentWindow!.focus());
  await outer.evaluate((srcdoc) => { (document.getElementById("inside") as HTMLIFrameElement).srcdoc = srcdoc; }, html);
  const view = (await (await outer.$("#inside"))!.contentFrame())!;
  await view.waitForFunction(() => (document.getElementById("preface") as HTMLTextAreaElement | null)?.value === "前からの字");
  await page.waitForTimeout(200);
  return { page, view };
}
const inPreface = (view: Frame): Promise<unknown> =>
  view.waitForFunction(() => document.hasFocus() && document.activeElement?.id === "preface", null, { timeout: 5_000 });

test.each([["画面が自分で取る形", false], ["VS Code が先に外枠へ入れた形", true]] as const)("裏で読み込みが終わっても、打った字は前の画面に入る。前に戻れば前書きへ打てる（%s）", async (_name, stolen) => {
  const { page, view } = await openNotes(false, stolen);
  await page.keyboard.insertText("本文の字");
  expect(await page.inputValue("#manuscript")).toBe("本文の字");
  expect(await view.inputValue("#preface")).toBe("前からの字");
  expect(await view.evaluate(() => (window as unknown as { POSTED: { type: string }[] }).POSTED.some((m) => m.type === "notes"))).toBe(false);

  await view.evaluate(() => { (window as unknown as { FRONT: boolean }).FRONT = true; });
  await page.evaluate(() => {
    document.getElementById("notes")!.style.visibility = "visible";
    (document.activeElement as HTMLElement).blur();
  });
  await view.evaluate(() => (window as unknown as { SAY(m: unknown): void }).SAY({ type: "front", on: true }));
  await inPreface(view);
  await page.keyboard.insertText("印");
  expect(await view.inputValue("#preface")).toContain("印");
  await page.close();
});

test("前にいれば、焦点がどこにも無くても、いままでどおり前書きへ入る", async () => {
  const { page, view } = await openNotes(true);
  await inPreface(view);
  await page.close();
});
