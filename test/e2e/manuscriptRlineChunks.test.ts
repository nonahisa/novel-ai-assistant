/**
 * 右の線の欄（「変換中の線」＝右）で、ルビと傍点を組んで見せる（作者の頼み 2026-12-12・12-29。設計書6.25.2）。
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）
 */
import { afterAll, afterEach, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, type Harness } from "./support/noteImageHarness";

type Page = {
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeOff(): void;
};
let opened: Harness | null = null;
afterEach(async () => {
  const errors = opened?.errors ?? [];
  await opened?.page.close();
  opened = null;
  expect(errors).toEqual([]);
});
afterAll(closeHarness, 60_000);

async function openRline(text: string, notation = "curly"): Promise<Harness> {
  const h = (await open(text, { vertical: true, clipboard: true })) as unknown as Harness;
  opened = h;
  await h.view.evaluate(() => (window as unknown as Page).composeOff());
  await h.view.evaluate(
    ([t, n]) => (window as unknown as Page).HARNESS_UPDATE(t, { compositionLine: "right", notation: n }),
    [text, notation] as const
  );
  await h.page.waitForTimeout(120);
  await h.view.evaluate(() => document.getElementById("rline")?.focus());
  await h.page.keyboard.press("ControlOrMeta+Home");
  return h;
}
const caretAt = (h: Harness): Promise<number> =>
  h.view.evaluate(() => (document.getElementById("write") as HTMLTextAreaElement).selectionStart);
/** 見えている字（読みは除く。幅の無い字も除く） */
const shown = (h: Harness): Promise<string> =>
  h.view.evaluate(() => Array.from(document.querySelectorAll("#rline [data-i]"), (s) => s.textContent).join(""));
const LONG = "駅の{改札口|かいさつぐち}を抜けて、{{白い息}}を吐いた。".repeat(8);
const TEXT = `${LONG}\n短い段落。\n\n${LONG}\n`;

test("ルビと傍点が組まれ、読みは行の右に、字の列はそろう", async () => {
  const h = await openRline(TEXT);
  expect(await shown(h)).toBe(TEXT.replace(/\{\{(.+?)\}\}/g, "$1").replace(/\{(.+?)\|.+?\}/g, "$1"));
  const seen = await h.view.evaluate(() => {
    const box = (e: Element) => e.getBoundingClientRect();
    const ruby = document.querySelector("#rline ruby") as HTMLElement;
    const base = ruby.querySelector("[data-i]") as HTMLElement;
    const before = document.querySelector('#rline [data-i="0"]') as HTMLElement;
    return {
      right: box(ruby.querySelector("rt") as Element).left > (box(base).left + box(base).right) / 2,
      shift: Math.abs((box(base).left + box(base).right) / 2 - (box(before).left + box(before).right) / 2),
      dots: getComputedStyle(document.querySelector("#rline .rl-em") as Element).textEmphasisStyle,
      wide: Math.max(...Array.from(document.querySelectorAll("#rline ruby"), (r) => box(r.querySelector("[data-i]") as Element).width)),
      plain: box(before).width,
    };
  });
  expect(seen.right, "読みは親文字の右").toBe(true);
  expect(seen.shift, "親文字は列の真ん中").toBeLessThan(1);
  expect(seen.dots).toContain("dot");
  expect(seen.wide).toBeCloseTo(seen.plain, 0);
});

test.each([["curly", "駅の{改札|かいさつ}へ"], ["site", "駅の｜改札《かいさつ》へ"], ["site", "駅の改札《かいさつ》へ"]])(
  "%s の「%s」：矢印で中へ入ると記法が出て、抜けると組まれる",
  async (notation, text) => {
    const h = await openRline(text, notation);
    expect(await shown(h)).toBe("駅の改札へ");
    for (let k = 0; k < 3; k++) await h.page.keyboard.press("ArrowDown");
    expect(await shown(h)).toBe(text);
    await h.page.keyboard.press("End");
    expect(await caretAt(h)).toBe(text.length);
    expect(await shown(h)).toBe("駅の改札へ");
    expect(await h.doc()).toBe(text);
  }
);

test("読みを直せる：中へ入って打つ・消すと、その字だけが変わる", async () => {
  const h = await openRline("駅の{改札|かいさつ}へ");
  for (let k = 0; k < 7; k++) await h.page.keyboard.press("ArrowDown");
  await h.page.keyboard.press("Backspace");
  await h.ime("ガ");
  expect(await h.doc()).toBe("駅の{改札|ガいさつ}へ");
  await h.page.keyboard.press("End");
  expect(await h.doc()).toBe("駅の{改札|ガいさつ}へ");
});

test("塊のすぐ前・うしろで変換しても、字は塊の外へ1回だけ入り、候補の窓の場所は字のそば", async () => {
  const h = await openRline("駅の{改札|かいさつ}へ");
  await h.view.evaluate(() => {
    const seen: number[] = [];
    (window as unknown as { BOUNDS: number[] }).BOUNDS = seen;
    const proto = (window as unknown as { EditContext: { prototype: Record<string, unknown> } }).EditContext.prototype;
    const native = proto.updateCharacterBounds as (start: number, rects: DOMRect[]) => void;
    proto.updateCharacterBounds = function (this: unknown, start: number, rects: DOMRect[]) {
      for (const r of rects) seen.push(r.width * r.height);
      native.call(this, start, rects);
    };
  });
  await h.page.keyboard.press("ArrowDown");
  await h.page.keyboard.press("ArrowDown");
  await h.ime("前");
  expect(await h.doc()).toBe("駅の前{改札|かいさつ}へ");
  expect(await shown(h)).toBe("駅の前改札へ");
  await h.page.keyboard.press("End");
  await h.page.keyboard.press("ArrowUp");
  await h.ime("後");
  expect(await h.doc()).toBe("駅の前{改札|かいさつ}後へ");
  const sizes = await h.view.evaluate(() => (window as unknown as { BOUNDS: number[] }).BOUNDS);
  expect(sizes.every((size) => size > 0), "左上の空の箱を返していない").toBe(true);
});

test("ルビのある列をまたぐ ←→・Home・End・押す・引くで、本文は変わらず、列を飛ばさない", async () => {
  const h = await openRline(TEXT);
  const columns = await h.view.evaluate(() => {
    const xs = Array.from(document.querySelectorAll("#rline [data-i]"), (s) => Math.round(s.getBoundingClientRect().left / 4));
    return new Set(xs).size;
  });
  const steps: number[] = [0];
  for (let k = 0; k < 60; k++) {
    await h.page.keyboard.press("ArrowLeft");
    const now = await caretAt(h);
    if (now === steps[steps.length - 1] || now === TEXT.length) break;
    steps.push(now);
  }
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
  // 空の段落の列は字の箱に幅が無い環境があるので、1列の差まで
  expect(Math.abs(steps.length - columns)).toBeLessThanOrEqual(2);
  for (const key of ["Home", "End", "ArrowRight", "Home", "PageDown", "PageUp"]) await h.page.keyboard.press(key);
  const spots = await h.view.evaluate(() =>
    Array.from(document.querySelectorAll("#rline ruby, #rline rt, #rline .rl-em"), (e) => {
      const r = e.getBoundingClientRect();
      return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    }).filter((p) => p.x > 30 && p.x < innerWidth - 30).slice(0, 12)
  );
  for (const p of spots) {
    await h.page.mouse.click(p.x, p.y);
    await h.page.mouse.down();
    await h.page.mouse.move(p.x - 30, p.y + 20, { steps: 3 });
    await h.page.mouse.up();
  }
  expect(await h.doc()).toBe(TEXT);
});

/** その位置の字の箱（読みは rt、傍点と親文字は data-i）の真ん中を押す */
async function clickOn(h: Harness, selector: string): Promise<void> {
  const p = await h.view.evaluate((s) => {
    const r = (document.querySelector(s) as HTMLElement).getBoundingClientRect();
    return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 + 1 };
  }, selector);
  await h.page.mouse.click(p.x, p.y);
}

test.each([
  ["親文字", "駅の{改札|かいさつ}へ", '#rline [data-i="2"]', "駅の{改X札|かいさつ}へ"],
  ["1字の親文字", "駅の{白|しろ}へ", '#rline [data-i="2"]', "駅の{白X|しろ}へ"],
  ["読み", "駅の{改札|かいさつ}へ", "#rline rt", "駅の{改札|Xかいさつ}へ"],
  ["傍点", "駅の{{白い息}}へ", '#rline [data-i="5"]', "駅の{{白いX息}}へ"],
])("%s を押すと、矢印で入ったときと同じく記法に戻り、その場で直せる", async (_name, text, selector, typed) => {
  const h = await openRline(text);
  await clickOn(h, selector);
  expect(await shown(h)).toBe(text);
  await h.ime("X");
  expect(await h.doc()).toBe(typed);
  // 外を押すと、また組まれる
  await clickOn(h, '#rline [data-i="0"]');
  expect(await shown(h)).not.toMatch(/[{}|]/);
  expect(await h.doc()).toBe(typed);
});

test("記法に戻っている塊の中は、押した字のそばへ入り、引けば読みの一部だけを選べる", async () => {
  const text = "駅の{改札|かいさつ}へ";
  const h = await openRline(text);
  await clickOn(h, "#rline rt");
  const at = (i: number) =>
    h.view.evaluate((k) => {
      const r = (document.querySelector(`#rline [data-i="${k}"]`) as HTMLElement).getBoundingClientRect();
      return { x: (r.left + r.right) / 2, top: r.top + 2, bottom: r.bottom - 2 };
    }, i);
  const from = await at(7);
  const to = await at(8);
  await h.page.mouse.click(from.x, from.top);
  expect(await caretAt(h)).toBe(7);
  expect(await shown(h)).toBe(text);
  await h.page.mouse.move(from.x, from.top);
  await h.page.mouse.down();
  await h.page.mouse.move(to.x, to.bottom, { steps: 5 });
  await h.page.mouse.up();
  await h.page.waitForTimeout(40);
  await h.page.keyboard.press("Delete");
  expect(await h.doc()).toBe("駅の{改札|かつ}へ");
});

test("引く・2回押しでは塊を開かない。引いて塊をまたいで選べる", async () => {
  const text = "駅の{改札|かいさつ}を{{抜ける}}朝";
  const h = await openRline(text);
  const middle = (at: number) =>
    h.view.evaluate((i) => {
      const r = (document.querySelector(`#rline [data-i="${i}"]`) as HTMLElement).getBoundingClientRect();
      return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, top: r.top + 2 };
    }, at);
  const picked = () =>
    h.view.evaluate(() => {
      const w = document.getElementById("write") as HTMLTextAreaElement;
      return w.value.slice(w.selectionStart, w.selectionEnd);
    });
  const ruby = await middle(2);
  await h.page.mouse.dblclick(ruby.x, ruby.y);
  expect(await picked()).toBe("{改札|かいさつ}");
  await h.page.mouse.move(ruby.x, ruby.top - 18);
  await h.page.mouse.down();
  const last = await middle(text.length - 1);
  await h.page.mouse.move(last.x, last.top, { steps: 12 });
  await h.page.mouse.up();
  await h.page.waitForTimeout(40);
  expect(await picked()).toBe("の{改札|かいさつ}を{{抜ける}}");
  expect(await h.doc()).toBe(text);
});

test("ルビを全部選んで消すと、記法ごと消える", async () => {
  const h = await openRline("駅の{改札|かいさつ}へ");
  await h.page.keyboard.press("ArrowDown");
  await h.page.keyboard.press("ArrowDown");
  for (let k = 0; k < 9; k++) await h.page.keyboard.press("Shift+ArrowDown");
  await h.page.keyboard.press("Delete");
  expect(await h.doc()).toBe("駅のへ");
});
