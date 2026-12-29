/**
 * 右の線の欄（「変換中の線」＝右）で範囲を選び、写す・切り取る・替える・ルビと傍点を頼む（作者の答え 2026-12-20、
 * 作者がまた困った 2026-12-29。設計書6.25.2）。字をこの欄が描くので、ブラウザの選択は使えない。
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。写す道は作り物に替える
 * （`clipboard`。本物のクリップボードは作者と共用）。
 */
import { afterAll, afterEach, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, say, type Harness } from "./support/noteImageHarness";

type Sent = { type: string; text?: string; start?: number; end?: number; id?: number };
type Page = {
  HARNESS: { sent: Sent[]; clip?: string; clipFails?: boolean; doc: string; hold?: boolean };
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeOff(): void;
  textHash(text: string): string;
};
const TEXT = "朝の駅は静かだった。\n改札を抜ける。\n\n白い息を吐いた。\n";

let opened: Harness | null = null;
afterEach(async () => {
  const errors = opened?.errors ?? [];
  await opened?.page.close();
  opened = null;
  expect(errors).toEqual([]);
});
afterAll(closeHarness, 60_000);

async function openRline(text = TEXT): Promise<Harness> {
  const h = (await open(text, { vertical: true, clipboard: true })) as unknown as Harness;
  opened = h;
  await h.view.evaluate(() => (window as unknown as Page).composeOff());
  await h.view.evaluate((t) => (window as unknown as Page).HARNESS_UPDATE(t, { compositionLine: "right" }), text);
  await h.page.waitForTimeout(120);
  await h.view.evaluate(() => document.getElementById("rline")?.focus());
  await h.page.keyboard.press("ControlOrMeta+Home");
  expect(await h.view.evaluate(() => document.body.classList.contains("rline")), "右の線の欄が出ている").toBe(true);
  return h;
}

/** 選んだ字。画面の色（rl-sel）と、品書きなどが読む打つ面の選択の両方を見る。食い違えば落とす */
async function picked(h: Harness): Promise<string> {
  const seen = await h.view.evaluate(() => {
    const write = document.getElementById("write") as HTMLTextAreaElement;
    return {
      painted: Array.from(document.querySelectorAll("#rline [data-i].rl-sel"), (span) => span.textContent).join(""),
      write: write.value.slice(write.selectionStart, write.selectionEnd),
    };
  });
  expect(seen.painted, "色の付いた字と、打つ面の選択が同じ").toBe(seen.write.replace(/\{\{(.+?)\}\}/g, "$1"));
  return seen.write;
}
const caretAt = (h: Harness): Promise<number> =>
  h.view.evaluate(() => (document.getElementById("write") as HTMLTextAreaElement).selectionStart);
const sent = (h: Harness, type: string): Promise<Sent[]> =>
  h.view.evaluate((t) => (window as unknown as Page).HARNESS.sent.filter((m) => m.type === t), type);
const clip = (h: Harness): Promise<string | undefined> => h.view.evaluate(() => (window as unknown as Page).HARNESS.clip);

/** 本文の位置 at の字の箱の、上の端のすぐ内側（その字の前を指す）と真ん中 */
async function spot(h: Harness, at: number): Promise<{ x: number; y: number; middle: number }> {
  return h.view.evaluate((i) => {
    const r = (document.querySelector(`#rline [data-i="${i}"]`) as HTMLElement).getBoundingClientRect();
    return { x: (r.left + r.right) / 2, y: r.top + 2, middle: (r.top + r.bottom) / 2 };
  }, at);
}
async function drag(h: Harness, from: number, to: number): Promise<void> {
  const a = await spot(h, from);
  const b = await spot(h, to);
  await h.page.mouse.move(a.x, a.y);
  await h.page.mouse.down();
  await h.page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 });
  await h.page.mouse.move(b.x, b.y, { steps: 3 });
  await h.page.mouse.up();
  await h.page.waitForTimeout(40);
}
/** 写す・切り取るの知らせを、作り物の入れ物で起こす。入れ物に入った字を返す */
const clipboardEvent = (h: Harness, type: "copy" | "cut"): Promise<string> =>
  h.view.evaluate((t) => {
    const data = new DataTransfer();
    document.getElementById("rline")?.dispatchEvent(new ClipboardEvent(t, { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData("text/plain");
  }, type);
const exec = (h: Harness, command: string): Promise<boolean> => h.view.evaluate((c) => document.execCommand(c), command);

test("押して引くと選べる。列をまたいでも、逆向きでも同じ。押し直すと解ける", async () => {
  const h = await openRline();
  await drag(h, 2, 5);
  expect(await picked(h)).toBe("駅は静");
  await drag(h, 13, 2);
  expect(await picked(h)).toBe(TEXT.slice(2, 13));
  const one = await spot(h, 4);
  await h.page.mouse.click(one.x, one.y);
  expect(await picked(h)).toBe("");
  expect(await caretAt(h)).toBe(4);
});

test("選んで打つ・変換する・消すと、選んだ字と替わる", async () => {
  const h = await openRline();
  await drag(h, 0, 2);
  await h.page.keyboard.type("x");
  expect(await h.doc()).toBe(`x${TEXT.slice(2)}`);
  await h.page.keyboard.press("Home");
  await h.page.keyboard.press("Shift+ArrowDown");
  await h.ime("夜の");
  expect(await h.doc()).toBe(`夜の${TEXT.slice(2)}`);
  expect(await picked(h)).toBe("");
  await drag(h, 2, 5);
  await h.page.keyboard.press("Backspace");
  expect(await h.doc()).toBe(`夜の${TEXT.slice(5)}`);
  await drag(h, 0, 2);
  await h.page.keyboard.press("Enter");
  expect(await h.doc()).toBe(`\n${TEXT.slice(5)}`);
});

test("Shift と矢印・Home・End・語ごと・全選択。Shift なしの矢印は範囲の端で解く", async () => {
  const h = await openRline();
  for (const key of ["Shift+ArrowDown", "Shift+ArrowDown", "Shift+ArrowDown"]) await h.page.keyboard.press(key);
  expect(await picked(h)).toBe("朝の駅");
  await h.page.keyboard.press("Shift+ArrowUp");
  expect(await picked(h)).toBe("朝の");
  await h.page.keyboard.press("ArrowDown");
  expect([await picked(h), await caretAt(h)]).toEqual(["", 2]);
  await h.page.keyboard.press("Shift+End");
  expect(await picked(h)).toBe("駅は静かだった。");
  await h.page.keyboard.press("ArrowUp");
  expect(await caretAt(h)).toBe(2);
  await h.page.keyboard.press("Shift+ArrowLeft");
  expect(await picked(h)).toBe(TEXT.slice(2, 13));
  await h.page.keyboard.press("ControlOrMeta+a");
  expect(await picked(h)).toBe(TEXT);
  await h.page.keyboard.press("ArrowUp");
  await h.page.keyboard.press("ControlOrMeta+Shift+End");
  expect(await picked(h)).toBe(TEXT);
});

test("2回続けて押すと語、3回で段落（改行は入れない）", async () => {
  const h = await openRline();
  const at = await spot(h, 11);
  await h.page.mouse.click(at.x, at.middle, { clickCount: 2 });
  expect(await picked(h)).toBe("改札");
  await h.page.waitForTimeout(700);
  await h.page.mouse.click(at.x, at.middle, { clickCount: 3 });
  expect(await picked(h)).toBe("改札を抜ける。");
});

test("写すと記法のまま載り、切り取ると写してから消える", async () => {
  const text = "前の{{今日}}と｜都《みやこ》の字。\n";
  const h = await openRline(text);
  await drag(h, 2, 8);
  expect(await clipboardEvent(h, "copy")).toBe("{{今日}}");
  expect(await h.doc()).toBe(text);
  expect(await clipboardEvent(h, "cut")).toBe("{{今日}}");
  expect(await h.doc()).toBe(`前の${text.slice(8)}`);
  // 選んでいなければ、何も写さない・消さない
  expect(await clipboardEvent(h, "cut")).toBe("");
  expect(await h.doc()).toBe(`前の${text.slice(8)}`);
});

test("VS Code の Ctrl+C・Ctrl+X・Ctrl+A（execCommand）で知らせが立たなくても、写せて、切り取れて、選べる", async () => {
  const h = await openRline();
  await drag(h, 0, 2);
  expect(await exec(h, "copy")).toBe(true);
  expect(await clip(h)).toBe("朝の");
  expect(await picked(h), "写したあとも選んだまま").toBe("朝の");
  expect(await exec(h, "cut")).toBe(true);
  expect(await h.doc()).toBe(TEXT.slice(2));
  await exec(h, "selectAll");
  expect(await picked(h)).toBe(TEXT.slice(2));
});

test("写せないときの切り取りは、拡張機能が写し終えるまで消さない", async () => {
  const h = await openRline();
  await h.view.evaluate(() => void ((window as unknown as Page).HARNESS.clipFails = true));
  await drag(h, 0, 2);
  await exec(h, "cut");
  expect(await h.doc()).toBe(TEXT);
  const [ask] = await sent(h, "clipboardWrite");
  expect(ask.text).toBe("朝の");
  await say(h, { type: "clipboardWritten", id: ask.id, ok: true });
  expect(await h.doc()).toBe(TEXT.slice(2));
});

test("選んだ字にルビと傍点を頼める。選んでいなければ、選ぶよう案内する", async () => {
  const h = await openRline();
  await say(h, { type: "askNotation", kind: "emphasis" });
  expect(await h.note()).toBe("傍点を付ける文字を選んでから押してください");
  await drag(h, 2, 5);
  await say(h, { type: "askNotation", kind: "emphasis" });
  await say(h, { type: "askNotation", kind: "ruby" });
  await h.view.evaluate(() => document.getElementById("emph")?.click());
  await h.page.waitForTimeout(60);
  const want = { text: "駅は静", start: 2, end: 5 };
  expect(await sent(h, "ruby")).toMatchObject([want]);
  expect(await sent(h, "emphasis")).toMatchObject([want, want]);
});

for (const late of [false, true]) {
  test(`傍点が入ったあと、入れた所を選び直す（本文が${late ? "あとから" : "先に"}届く）`, async () => {
    const h = await openRline();
    await drag(h, 2, 5);
    const next = `朝の{{駅は静}}${TEXT.slice(5)}`;
    const forText = await h.view.evaluate((t) => (window as unknown as { HARNESS_HASH(t: string): string }).HARNESS_HASH(t), next);
    const select = { type: "select", start: 2, end: 9, forText };
    const text = (): Promise<void> => h.view.evaluate((t) => (window as unknown as Page).HARNESS_UPDATE(t, { compositionLine: "right" }), next);
    if (late) await say(h, select);
    else await text();
    if (late) {
      expect(await picked(h), "まだ届いていない本文の位置では選ばない").toBe("駅は静");
      await text();
    } else await say(h, select);
    expect(await picked(h)).toBe("{{駅は静}}");
  });
}

test("右クリック：選んだ字の上なら選びを残し、外なら解く。品書きから切り取れる", async () => {
  const h = await openRline();
  await drag(h, 2, 5);
  const inside = await spot(h, 3);
  await h.page.mouse.click(inside.x, inside.middle, { button: "right" });
  expect(await picked(h)).toBe("駅は静");
  await h.view.evaluate(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>("#menu .item"));
    items.find((item) => item.textContent === "切り取り")?.click();
  });
  expect(await h.doc()).toBe(`朝の${TEXT.slice(5)}`);
  expect(await clip(h)).toBe("駅は静");
  await drag(h, 0, 2);
  const outside = await spot(h, 6);
  await h.page.mouse.click(outside.x, outside.y, { button: "right" });
  expect(await picked(h)).toBe("");
});

test("貼り付けは選んだ字と替わる。頼んだあとに選んだ字は替えない", async () => {
  const h = await openRline();
  await drag(h, 0, 2);
  const menuPaste = (): Promise<void> =>
    h.view.evaluate(() => {
      const items = Array.from(document.querySelectorAll<HTMLElement>("#menu .item"));
      items.find((item) => item.textContent === "貼り付け")?.click();
    });
  const over = await spot(h, 1);
  await h.page.mouse.click(over.x, over.middle, { button: "right" });
  await menuPaste();
  await say(h, { type: "clipboardText", text: "夜の" });
  expect(await h.doc()).toBe(`夜の${TEXT.slice(2)}`);

  await h.page.mouse.click(over.x, over.middle, { button: "right" });
  await menuPaste();
  // 返事を待つ間に打って本文が変わり、別の語を選んだ
  await h.page.keyboard.press("ControlOrMeta+End");
  await h.page.keyboard.type("z");
  await drag(h, 2, 5);
  await say(h, { type: "clipboardText", text: "◎" });
  expect(await h.doc()).toBe(`夜の駅は静◎${TEXT.slice(5)}z`);
});

test("欄の端の外まで引くと面が送られ、先の列まで選べる", async () => {
  const text = "あいうえおかきくけこ\n".repeat(80);
  const h = await openRline(text);
  const from = await spot(h, 2);
  await h.page.mouse.move(from.x, from.y);
  await h.page.mouse.down();
  await h.page.mouse.move(300, from.y, { steps: 4 });
  const shown = (await picked(h)).length;
  await h.page.mouse.move(0, from.y, { steps: 4 });
  await h.page.waitForTimeout(700);
  await h.page.mouse.up();
  const all = await picked(h);
  expect(all.length).toBeGreaterThan(shown + 100);
  const scrolled = await h.view.evaluate(() => (document.getElementById("rline") as HTMLElement).scrollLeft);
  expect(scrolled).toBeLessThan(-50);
  // 離したあとは伸びない
  await h.page.mouse.move(400, from.y);
  await h.page.waitForTimeout(200);
  expect(await picked(h)).toBe(all);
});

test("校閲中は、選んで写せるが、切り取り・消すキー・貼り付けでは字が減らない", async () => {
  const h = await openRline();
  await say(h, { type: "reviewLock", locked: true, text: "校閲中" });
  await drag(h, 0, 2);
  expect(await picked(h)).toBe("朝の");
  await exec(h, "cut");
  expect(await clip(h)).toBe("朝の");
  await h.page.keyboard.press("Delete");
  await h.page.keyboard.press("ControlOrMeta+a");
  expect(await picked(h)).toBe(TEXT);
  await h.page.keyboard.press("Backspace");
  expect(await h.doc()).toBe(TEXT);
  expect(await h.view.evaluate(() => (document.getElementById("write") as HTMLTextAreaElement).value)).toBe(TEXT);
});

test("外で本文が変わっても、同じ字を選んだまま", async () => {
  const h = await openRline();
  await drag(h, 2, 5);
  await h.view.evaluate(
    (t) => (window as unknown as Page).HARNESS_UPDATE(t, { compositionLine: "right" }),
    `序の行。\n${TEXT}`
  );
  await h.page.waitForTimeout(60);
  expect(await picked(h)).toBe("駅は静");
  await h.page.keyboard.type("y");
  expect(await h.doc()).toBe(`序の行。\n朝の${"y"}${TEXT.slice(5)}`);
});
