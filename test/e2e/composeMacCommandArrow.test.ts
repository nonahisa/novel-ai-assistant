/**
 * Mac の ⌘＋矢印で、行の端・話の端へ動く（2027-01-01 の Mac の打鍵の報告。設計書6.25.9）。
 *
 * 縦書きの編集欄では、本物の ⌘＋矢印が4つとも何も起こさない（打鍵は届くが、編集の命令が付かない）。
 * 横書きの ⌘＋→ は命令が付くが、行にルビがあるとその直後で止まる（End と同じ）。
 *
 * **命令を付けずに送る**（縦書きの本物の打鍵と同じ形）。Playwright の `keyboard.press` は Mac で命令を付ける。
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

type Opened = Harness & { caret(needle: string, after?: boolean): Promise<boolean> };
const KEY_CODES: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };

async function command(h: Harness, key: string, shift = false): Promise<void> {
  const cdp = await h.page.context().newCDPSession(h.page);
  const sent = { key, code: key, windowsVirtualKeyCode: KEY_CODES[key], modifiers: 4 + (shift ? 8 : 0) };
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...sent });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...sent });
  await cdp.detach();
  await h.page.waitForTimeout(60);
}

const openMac = async (text: string, options: Record<string, unknown>): Promise<Opened> =>
  (await open(text, { mac: true, ...options })) as unknown as Opened;

/** 打つ面（記法のまま見せる面）へ替える */
const toWrite = (h: Harness): Promise<void> =>
  h.view.evaluate(() => (window as unknown as { composeOff(): void }).composeOff());

const TEXT = "始めの{何度|なんど}行。\n二行目は{何度|なんど}こうなる。\n終わりの{何度|なんど}";

test.each([
  ["縦書き", "ArrowUp", "★始めの{何度|なんど}行。\n二行目は{何度|なんど}こうなる。\n終わりの{何度|なんど}"],
  ["縦書き", "ArrowDown", "始めの{何度|なんど}行。\n二行目は{何度|なんど}こうなる。\n終わりの{何度|なんど}★"],
  ["縦書き", "ArrowLeft", "始めの{何度|なんど}行。\n★二行目は{何度|なんど}こうなる。\n終わりの{何度|なんど}"],
  ["縦書き", "ArrowRight", "始めの{何度|なんど}行。\n二行目は{何度|なんど}こうなる。★\n終わりの{何度|なんど}"],
  ["横書き", "ArrowLeft", "始めの{何度|なんど}行。\n★二行目は{何度|なんど}こうなる。\n終わりの{何度|なんど}"],
  ["横書き", "ArrowRight", "始めの{何度|なんど}行。\n二行目は{何度|なんど}こうなる。★\n終わりの{何度|なんど}"],
])("組んで書く面の%s：⌘＋%s のあとに打った字が、その端に入る", async (face, key, expected) => {
  const h = await openMac(TEXT, { vertical: face === "縦書き" });
  await h.caret("二行目", true);
  await h.page.waitForTimeout(80);
  await command(h, key);
  await h.page.keyboard.insertText("★");
  expect(await h.doc()).toBe(expected);
  expect(h.errors).toEqual([]);
  await h.page.close();
}, 60_000);

test("組んで書く面の縦書き：Shift と一緒なら、そこまで選ぶ", async () => {
  for (const [key, expected] of [
    ["ArrowUp", "★目は\n終わり"],
    ["ArrowDown", "始め\n二行★"],
    ["ArrowLeft", "始め\n★目は\n終わり"],
    ["ArrowRight", "始め\n二行★\n終わり"],
  ]) {
    const h = await openMac("始め\n二行目は\n終わり", { vertical: true });
    await h.caret("二行", true);
    await h.page.waitForTimeout(80);
    await command(h, key, true);
    await h.page.keyboard.insertText("★");
    expect(await h.doc(), key).toBe(expected);
    await h.page.close();
  }
}, 90_000);

test("長い話でも、着いた所が見える", async () => {
  const long = Array.from({ length: 120 }, (_, i) => `${i}行目の文です。`).join("\n");
  for (const compose of [true, false]) {
    const h = await openMac(long, { vertical: true });
    if (!compose) await toWrite(h);
    const box = compose ? "compose" : "write";
    const scrolled = (): Promise<number> =>
      h.view.evaluate((id) => Math.abs(document.getElementById(id)?.scrollLeft ?? 0), box);
    await h.view.evaluate((id) => document.getElementById(id)?.focus(), box);
    if (compose) await h.caret("3行目", true);
    await command(h, "ArrowDown");
    expect(await scrolled(), box).toBeGreaterThan(1000);
    await command(h, "ArrowUp");
    expect(await scrolled(), box).toBeLessThan(40);
    await h.page.close();
  }
}, 60_000);

test("打つ面の縦書き：行の端・話の端へ動き、Shift と一緒なら選ぶ", async () => {
  const h = await openMac("始め\n二行目は\n終わり", { vertical: true });
  await toWrite(h);
  const press = async (key: string, shift: boolean): Promise<string> => {
    await h.view.evaluate(() => {
      const write = document.getElementById("write") as HTMLTextAreaElement;
      write.focus();
      write.setSelectionRange(5, 5);
    });
    await command(h, key, shift);
    return h.view.evaluate(() => {
      const write = document.getElementById("write") as HTMLTextAreaElement;
      return `${write.selectionStart}-${write.selectionEnd}`;
    });
  };
  expect([await press("ArrowUp", false), await press("ArrowDown", false)]).toEqual(["0-0", "11-11"]);
  expect([await press("ArrowLeft", false), await press("ArrowRight", false)]).toEqual(["3-3", "7-7"]);
  expect([await press("ArrowUp", true), await press("ArrowDown", true)]).toEqual(["0-5", "5-11"]);
  expect([await press("ArrowLeft", true), await press("ArrowRight", true)]).toEqual(["3-5", "5-7"]);
  await h.page.close();
}, 60_000);

test("Mac でなければ動かさない", async () => {
  const h = (await open(TEXT, { vertical: true, mac: false })) as unknown as Opened;
  await h.caret("二行目", true);
  await h.page.waitForTimeout(80);
  await command(h, "ArrowDown");
  await h.page.keyboard.insertText("★");
  expect(await h.doc()).toContain("二行目★は");
  await h.page.close();
}, 60_000);
