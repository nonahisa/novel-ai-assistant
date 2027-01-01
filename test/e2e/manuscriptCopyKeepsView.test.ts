/**
 * 写す・切り取る・貼る・焦点を戻すで、読んでいた所から画面が動かない（作者の報告 2027-01-01「コピーや切り取りした
 * 瞬間画面が飛びます」。設計書6.25.2）。右の線の欄はブラウザのカーソルを持たないので、ただ focus() で戻すと、
 * Chromium が話の頭まで流す。
 *
 * **VS Code は起こさない**（画面を出さない Edge）。写す道は作り物（`clipboard`。本物は作者と共用）。
 */
import { afterAll, afterEach, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, say, type Harness } from "./support/noteImageHarness";

type Face = "rline" | "compose" | "write";
type Win = {
  HARNESS: { clip?: string; doc: string; sent: { type: string; id?: number }[]; clipFails?: boolean };
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeOff(): void;
  composeSelect(start: number, end: number): void;
};
const LINES = Array.from({ length: 120 }, (_, i) => `　${i + 1}行目の試しの文です。ここに字が並んでいます。もう少し長くします。`);
const TEXT = LINES.join("\n");
/** 選ぶ行（真ん中あたり）の頭の位置 */
const START = LINES.slice(0, 70).join("\n").length + 1;
const PICKED = TEXT.slice(START + 1, START + 6);

let opened: Harness | null = null;
afterEach(async () => {
  const errors = opened?.errors ?? [];
  await opened?.page.close();
  opened = null;
  expect(errors).toEqual([]);
});
afterAll(closeHarness, 60_000);

/** 流れた量。縦書きは横へ、横書きは縦へ流れる */
const place = (h: Harness, face: Face): Promise<number> =>
  h.view.evaluate((id) => {
    const box = document.getElementById(id) as HTMLElement;
    return Math.round(Math.abs(box.scrollLeft) + box.scrollTop);
  }, face);

/** 真ん中あたりの5文字を選び、選んだ所が画面の中ほどに見える所まで流して開く */
async function openAt(face: Face, vertical: boolean, surface: Record<string, boolean> = {}): Promise<Harness> {
  const h = (await open(TEXT, { vertical, clipboard: true, ...surface })) as unknown as Harness;
  opened = h;
  if (face !== "compose") await h.view.evaluate(() => (window as unknown as Win).composeOff());
  if (face === "rline") {
    await h.view.evaluate((t) => (window as unknown as Win).HARNESS_UPDATE(t, { compositionLine: "right" }), TEXT);
  }
  await h.page.waitForTimeout(200);
  await h.view.evaluate(
    ([id, at, upright]) => {
      const box = document.getElementById(id as string) as HTMLElement;
      const from = at as number;
      box.focus();
      if (id === "compose") (window as unknown as Win).composeSelect(from, from + 5);
      if (id === "write") (box as HTMLTextAreaElement).setSelectionRange(from, from + 5);
      // 1行は1列（1段）。選ぶ行を真ん中へ
      const part = (71 - 0.5) / 120;
      if (upright) box.scrollLeft = -(box.scrollWidth * part - box.clientWidth / 2);
      else box.scrollTop = box.scrollHeight * part - box.clientHeight / 2;
    },
    [face, START + 1, vertical] as const
  );
  await h.page.waitForTimeout(150);
  if (face === "rline") {
    const at = (i: number): Promise<{ x: number; y: number }> =>
      h.view.evaluate((n) => {
        const r = (document.querySelector(`#rline [data-i="${n}"]`) as HTMLElement).getBoundingClientRect();
        return { x: (r.left + r.right) / 2, y: r.top + 2 };
      }, i);
    const [a, b] = [await at(START + 1), await at(START + 6)];
    await h.page.mouse.move(a.x, a.y);
    await h.page.mouse.down();
    await h.page.mouse.move(b.x, b.y, { steps: 4 });
    await h.page.mouse.up();
    await h.page.waitForTimeout(80);
  }
  return h;
}
const clip = (h: Harness): Promise<string | undefined> => h.view.evaluate(() => (window as unknown as Win).HARNESS.clip);

/** 右クリックの品書きから押す */
async function pressMenu(h: Harness, face: Face, name: string): Promise<void> {
  await h.view.evaluate((id) => {
    const box = document.getElementById(id) as HTMLElement;
    const r = box.getBoundingClientRect();
    box.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  }, face);
  await h.page.waitForTimeout(60);
  const found = await h.view.evaluate((label) => {
    const item = Array.from(document.querySelectorAll<HTMLElement>("#menu .item")).find((one) => one.textContent === label);
    item?.click();
    return item !== undefined;
  }, name);
  expect(found, name + " が品書きにある").toBe(true);
  await h.page.waitForTimeout(250);
}

const FACES: [Face, boolean][] = [["rline", true], ["compose", true], ["compose", false], ["write", true], ["write", false]];

test.each(["copy", "cut"])("右の線の欄：VS Code が送る %s で動かない", async (command) => {
  const h = await openAt("rline", true);
  const before = await place(h, "rline");
  expect(before, "話の途中まで流れている").toBeGreaterThan(500);
  await h.view.evaluate((c) => document.execCommand(c), command);
  await h.page.waitForTimeout(300);
  expect(await clip(h)).toBe(PICKED);
  expect(await h.doc()).toBe(command === "cut" ? TEXT.slice(0, START + 1) + TEXT.slice(START + 6) : TEXT);
  expect(Math.abs((await place(h, "rline")) - before)).toBeLessThan(5);
});

// note・脚本の画面も、同じ面を使う
const SURFACES: [string, Record<string, boolean>][] = [["note", { note: true }], ["脚本", { script: true }]];
test.each(SURFACES)("%s の画面でも、右の線の欄の写す・切り取るで動かない", async (_, surface) => {
  for (const command of ["copy", "cut"]) {
    const h = await openAt("rline", true, surface);
    const before = await place(h, "rline");
    expect(before).toBeGreaterThan(500);
    await h.view.evaluate((c) => document.execCommand(c), command);
    await h.page.waitForTimeout(300);
    expect(await clip(h)).toBe(PICKED);
    expect(Math.abs((await place(h, "rline")) - before), command).toBeLessThan(5);
    if (command === "copy") await h.page.close();
  }
});

test("右の線の欄：拡張機能に写してもらう切り取り・貼り付けでも動かない", async () => {
  const h = await openAt("rline", true);
  const before = await place(h, "rline");
  await h.view.evaluate(() => {
    (window as unknown as Win).HARNESS.clipFails = true;
    document.execCommand("cut");
  });
  const id = await h.view.evaluate(() => (window as unknown as Win).HARNESS.sent.find((m) => m.type === "clipboardWrite")?.id);
  await say(h, { type: "clipboardWritten", id, ok: true });
  await h.page.waitForTimeout(250);
  const cut = TEXT.slice(0, START + 1) + TEXT.slice(START + 6);
  expect(await h.doc()).toBe(cut);
  expect(Math.abs((await place(h, "rline")) - before)).toBeLessThan(5);
  await pressMenu(h, "rline", "貼り付け");
  await say(h, { type: "clipboardText", text: "◎" });
  await h.page.waitForTimeout(250);
  expect(await h.doc()).toHaveLength(cut.length + 1);
  expect(Math.abs((await place(h, "rline")) - before)).toBeLessThan(5);
});

test.each(FACES)("右の線の欄でなくても、焦点だけが外れて戻るときに動かない：%s 縦書き=%s", async (face, vertical) => {
  const h = await openAt(face, vertical);
  const before = await place(h, face);
  await h.view.evaluate(() => (document.activeElement as HTMLElement).blur());
  await say(h, { type: "takeFocus" });
  await h.page.waitForTimeout(150);
  expect(await h.view.evaluate(() => document.activeElement?.id)).toBe(face);
  expect(Math.abs((await place(h, face)) - before)).toBeLessThan(5);
});

test.each(FACES.slice(1))("ほかの面の品書き「コピー」でも動かない：%s 縦書き=%s", async (face, vertical) => {
  const h = await openAt(face, vertical);
  const before = await place(h, face);
  await pressMenu(h, face, "コピー");
  expect(Math.abs((await place(h, face)) - before)).toBeLessThan(5);
});
