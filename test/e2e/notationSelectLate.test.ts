/**
 * ルビ・傍点のあとの選び直しと、取り消しで戻した所が、作者の手と重なったとき（設計書6.25.9）。
 *
 * 選び直しを当てると、その語は次に打つ字で置き換わる。前の頼みの分・手が動いたあとの分は当てない。
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { screenTextHash } from "../../src/core/screenEditRebase";
import { caretTo, closeHarness, say, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

type Page = {
  HARNESS: { sent: { type: string; ask?: number }[] };
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeSelect(from: number, to: number): void;
};

const PLAIN = "前の字と今日と後ろの字。\n";
const WITH = "前の字と{{今日}}と後ろの字。\n";

const start = async (text: string): Promise<Harness> => (await open(text, { compose: true })) as unknown as Harness;
const update = (h: Harness, text: string, more: Record<string, unknown> = {}): Promise<void> =>
  h.view.evaluate(([t, m]) => (window as unknown as Page).HARNESS_UPDATE(t as string, m as Record<string, unknown>), [text, more] as const);
const selected = (h: Harness): Promise<string> => h.view.evaluate(() => String(window.getSelection() ?? ""));

/** 選んで傍点を頼み、頼みの番号を返す */
async function ask(h: Harness, from: number, to: number): Promise<number | undefined> {
  await h.view.evaluate(([a, b]) => {
    document.getElementById("compose")?.focus();
    (window as unknown as Page).composeSelect(a, b);
  }, [from, to] as const);
  await say(h, { type: "askNotation", kind: "emphasis" });
  const sent = await h.view.evaluate(() => (window as unknown as Page).HARNESS.sent.filter((m) => m.type === "emphasis"));
  expect(sent.length).toBeGreaterThan(0);
  return sent[sent.length - 1].ask;
}

async function pressMiddle(h: Harness): Promise<void> {
  const box = await h.view.locator("#compose .emphasis").first().boundingBox();
  if (!box) throw new Error("傍点の語が見えません");
  await h.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await h.page.mouse.down();
  await h.page.mouse.up();
}

test("傍点の語の中を押したあとに元へ戻すと、カーソルは戻した所へ行く（語の中に残らない）", async () => {
  const h = await start("前の字と{{今日}}と後ろの字い。\n");
  await pressMiddle(h);
  await h.page.waitForTimeout(100);
  await update(h, WITH, { undoCaret: WITH.indexOf("。") });
  await h.page.keyboard.press("c");
  expect(await h.doc()).toBe("前の字と{{今日}}と後ろの字c。\n");
  await h.page.close();
});

test("取り消しのキーのあと、戻った本文が届く前に傍点の語の中を押したら、押した所へ打つ", async () => {
  const h = await start("前の字と{{今日}}と後ろの字い。\n");
  await caretTo(h, 0);
  await h.page.keyboard.press("ControlOrMeta+KeyZ");
  await pressMiddle(h);
  await update(h, WITH, { undoCaret: WITH.indexOf("。") });
  await h.page.keyboard.press("c");
  expect(await h.doc()).toBe("前の字と{{今c日}}と後ろの字。\n");
  await h.page.close();
});

test("取り消しのキーだけなら、戻した所へ置く", async () => {
  const h = await start("前の字と{{今日}}と後ろの字い。\n");
  await caretTo(h, 0);
  await h.page.keyboard.press("ControlOrMeta+KeyZ");
  await update(h, WITH, { undoCaret: WITH.indexOf("。") });
  await h.page.keyboard.press("c");
  expect(await h.doc()).toBe("前の字と{{今日}}と後ろの字c。\n");
  await h.page.close();
});

test("選び直しが届いたあと、本文が届く前に同じ語の別の所を押したら、語ぜんたいを選ばない", async () => {
  const word = "前の字と{{今日昨日}}と後ろの字。\n";
  const bare = "前の字と今日昨日と後ろの字。\n";
  const h = await start(word);
  const box = await h.view.locator("#compose .emphasis").first().boundingBox();
  if (!box) throw new Error("傍点の語が見えません");
  // 語の一部だけを選んで外す（語ぜんたいを選ぶと、押したことが位置で分かる）
  await h.page.mouse.click(box.x + box.width / 4, box.y + box.height / 2);
  await h.page.waitForTimeout(600);
  await h.page.keyboard.press("Shift+ArrowRight");
  await say(h, { type: "askNotation", kind: "emphasis" });
  const ask = await h.view.evaluate(() => (window as unknown as Page).HARNESS.sent.filter((m) => m.type === "emphasis").pop()?.ask);
  expect(ask).toBeDefined();
  await say(h, { type: "select", ask, start: 4, end: 8, forText: screenTextHash(bare) });
  await h.page.mouse.click(box.x + (box.width * 3) / 4, box.y + box.height / 2);
  await update(h, bare);
  await h.page.keyboard.press("c");
  expect(await h.doc()).toBe("前の字と今日昨c日と後ろの字。\n");
  await h.page.close();
});

test("続けて2つの語で頼んだら、1つ目の選び直しが遅れて届いても当てない", async () => {
  const h = await start(PLAIN);
  const first = await ask(h, 4, 6);
  await update(h, WITH);
  const later = WITH.indexOf("後ろ");
  await ask(h, later, later + 2);
  await say(h, { type: "select", ask: first, start: 4, end: 10, forText: screenTextHash(WITH) });
  expect(await selected(h)).toBe("後ろ");
  await h.page.close();
});

test("頼んだあとに探す欄へ移っていたら、焦点を奪わない", async () => {
  const h = await start(PLAIN);
  const first = await ask(h, 4, 6);
  await update(h, WITH);
  await h.page.keyboard.press("ControlOrMeta+KeyF");
  const focused = (): Promise<string | undefined> => h.view.evaluate(() => document.activeElement?.id);
  expect(await focused()).toBe("findInput");
  await say(h, { type: "select", ask: first, start: 4, end: 10, forText: screenTextHash(WITH) });
  expect(await focused()).toBe("findInput");
  await h.page.close();
});

test("頼んだあとにスクロールバーを押しただけなら、選び直す", async () => {
  const h = await start(PLAIN);
  const first = await ask(h, 4, 6);
  await update(h, WITH);
  // 画面を出さないブラウザにはスクロールバーが無いので、面の右の端の外の点で押した形を作る
  await h.view.evaluate(() => {
    const face = document.getElementById("compose") as HTMLElement;
    const box = face.getBoundingClientRect();
    face.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: box.right + 1, clientY: box.top + 20 }));
    face.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: box.right + 1, clientY: box.top + 20 }));
  });
  await caretTo(h, 0);
  await say(h, { type: "select", ask: first, start: 4, end: 10, forText: screenTextHash(WITH) });
  expect(await selected(h)).toBe("今日");
  await h.page.close();
});

test("傍点の語の真ん中を押してすぐ変換を始めても、確定した字は語の中に入る", async () => {
  const h = await start(WITH);
  await caretTo(h, 0);
  await pressMiddle(h);
  await h.ime("雨");
  expect(await h.doc()).toBe("前の字と{{今雨日}}と後ろの字。\n");
  await h.page.close();
});
