/**
 * 取り消し（Ctrl+Z）のあと、戻った本文が届く前に作者が手を動かしたら、カーソルを連れ戻さない（設計書6.25.8・6.25.9）。
 *
 * 連れ戻すと、押した所・打っていた所でない所へ、次の字が入る。本体は120ミリ秒ぶんをまとめて返すので、
 * 戻った本文はキーより遅れて届く。**面ごとに字の入り方が違う**（右の線の欄は beforeinput が立たず、組んで書く面の
 * 貼り付けは自前で入れる）ので、全部の面で見る。
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { screenTextHash } from "../../src/core/screenEditRebase";
import { closeHarness, say, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

type Page = {
  HARNESS: { doc: string; hold: boolean; sent: { type: string; ask?: number }[] };
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeOff(): void;
  composeSelect(from: number, to: number): void;
};

const TWO = "一行目の文。\n二行目の文いう。\n";
const ONE = "一行目の文。\n二行目の文い。\n";
const NONE = "一行目の文。\n二行目の文。\n";
/** 取り消しで戻した所（「文」のうしろ） */
const BACK = NONE.lastIndexOf("。");

const FACES = [
  { name: "打つ面", id: "write", options: {}, more: {} },
  { name: "組んで書く面", id: "compose", options: {}, more: {} },
  { name: "右の線の欄", id: "rline", options: { vertical: true }, more: { compositionLine: "right" } },
  { name: "note の面", id: "compose", options: { note: true }, more: { noteLike: true } },
  { name: "脚本の面", id: "compose", options: { script: true }, more: {} },
] as const;
type Face = (typeof FACES)[number];

const update = (h: Harness, face: Face, text: string, more: Record<string, unknown> = {}): Promise<void> =>
  h.view.evaluate(([t, m]) => (window as unknown as Page).HARNESS_UPDATE(t as string, m as Record<string, unknown>), [
    text,
    { ...face.more, ...more },
  ] as const);

/** その面で開き、カーソルを話の頭に置く */
async function start(face: Face, text: string): Promise<Harness> {
  const h = (await open(text, { compose: true, ...face.options })) as unknown as Harness;
  if (face.id !== "compose") await h.view.evaluate(() => (window as unknown as Page).composeOff());
  await update(h, face, text);
  await h.page.waitForTimeout(120);
  await h.view.evaluate((id) => document.getElementById(id)?.focus(), face.id);
  expect(await h.view.evaluate(() => document.activeElement?.id)).toBe(face.id);
  await h.page.keyboard.press("ControlOrMeta+Home");
  // 返事はこちらで決めて届ける（本体は、取り消しと打った字を1つにまとめて返す）
  await h.view.evaluate(() => void ((window as unknown as Page).HARNESS.hold = true));
  return h;
}
const undo = (h: Harness): Promise<void> => h.page.keyboard.press("ControlOrMeta+KeyZ");

/** 話の1行目の頭の字を押す */
async function pressFirst(h: Harness, face: Face): Promise<void> {
  const box = await h.view.evaluate((id) => {
    const at = document.getElementById(id) as HTMLElement;
    const first = document.createTreeWalker(at, NodeFilter.SHOW_TEXT).nextNode();
    if (!first) return null;
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(first, 1);
    const r = range.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }, face.id);
  if (!box) throw new Error("字が見えません");
  await h.page.mouse.click(box.x + box.width / 2, box.y + box.height / 5);
}

/** 貼る・切り取るを、クリップボードに触らずに起こす */
const clip = (h: Harness, face: Face, type: "paste" | "cut" | "drop", text: string): Promise<void> =>
  h.view.evaluate(([id, kind, plain]) => {
    const data = new DataTransfer();
    if (kind !== "cut") data.setData("text/plain", plain);
    const init = { bubbles: true, cancelable: true };
    const at = document.getElementById(id) as HTMLElement;
    const box = at.getBoundingClientRect();
    at.dispatchEvent(
      kind === "drop"
        ? new DragEvent("drop", { ...init, dataTransfer: data, clientX: box.right - 2, clientY: box.top + 2 })
        : new ClipboardEvent(kind, { ...init, clipboardData: data })
    );
  }, [face.id, type, text] as const);

for (const face of FACES) {
  test(`${face.name}：Ctrl+Z だけなら、戻した所へ置く。続けて2回でも、最後に戻した所へ置く`, async () => {
    const h = await start(face, TWO);
    await undo(h);
    await undo(h);
    await update(h, face, ONE, { undoCaret: BACK + 1 });
    await update(h, face, NONE, { undoCaret: BACK });
    await h.page.keyboard.press("c");
    expect(await h.doc()).toBe("一行目の文。\n二行目の文c。\n");
    expect(h.errors).toEqual([]);
    await h.page.close();
  });

  test(`${face.name}：Ctrl+Z のあと、戻った本文が届く前に矢印で動いたら、動いた所へ打つ`, async () => {
    const h = await start(face, ONE);
    await undo(h);
    await h.page.keyboard.press(face.id === "rline" ? "ArrowDown" : "ArrowRight");
    await update(h, face, NONE, { undoCaret: BACK });
    await h.page.keyboard.press("c");
    expect(await h.doc()).toBe("一c行目の文。\n二行目の文。\n");
    await h.page.close();
  });

  test(`${face.name}：Ctrl+Z のあと、戻った本文が届く前に打った字の続きへ打つ`, async () => {
    const h = await start(face, ONE);
    await undo(h);
    await h.page.keyboard.press("a");
    expect(await h.doc()).toBe(`a${ONE}`);
    await update(h, face, `a${NONE}`, { undoCaret: BACK + 1 });
    await h.page.keyboard.press("b");
    expect(await h.doc()).toBe(`ab${NONE}`);
    await h.page.close();
  });

  test(`${face.name}：Ctrl+Z を2回続けて動いたら、2つ目の本文が届いても連れ戻さない`, async () => {
    const h = await start(face, TWO);
    await h.page.keyboard.press("ControlOrMeta+End");
    await undo(h);
    await undo(h);
    await update(h, face, ONE, { undoCaret: BACK + 1 });
    await h.page.keyboard.press("ControlOrMeta+Home");
    await update(h, face, NONE, { undoCaret: BACK });
    await h.page.keyboard.press("c");
    expect(await h.doc()).toBe(`c${NONE}`);
    await h.page.close();
  });

  test(`${face.name}：Ctrl+Z を2回続け、1つ目の本文が届く前に動いたら、2つとも連れ戻さない`, async () => {
    const h = await start(face, TWO);
    await h.page.keyboard.press("ControlOrMeta+End");
    await undo(h);
    await undo(h);
    await h.page.keyboard.press("ControlOrMeta+Home");
    await update(h, face, ONE, { undoCaret: BACK + 1 });
    await update(h, face, NONE, { undoCaret: BACK });
    await h.page.keyboard.press("c");
    expect(await h.doc()).toBe(`c${NONE}`);
    await h.page.close();
  });
}

const RIGHT = FACES[2];

test("右の線の欄：Ctrl+Z のあと、戻った本文が届く前に別の所を押したら、押した所へ打つ", async () => {
  const h = await start(RIGHT, ONE);
  await h.page.keyboard.press("ControlOrMeta+End");
  await undo(h);
  await pressFirst(h, RIGHT);
  await update(h, RIGHT, NONE, { undoCaret: BACK });
  await h.page.keyboard.press("c");
  expect(await h.doc()).toBe(`c${NONE}`);
  await h.page.close();
});

test("右の線の欄：Ctrl+Z のあと、戻った本文が届く前に変換した字の続きへ打つ", async () => {
  const h = await start(RIGHT, ONE);
  await undo(h);
  await h.ime("雨");
  expect(await h.doc()).toBe(`雨${ONE}`);
  await update(h, RIGHT, `雨${NONE}`, { undoCaret: BACK + 1 });
  await h.page.keyboard.press("b");
  expect(await h.doc()).toBe(`雨b${NONE}`);
  await h.page.close();
});

test("右の線の欄：Ctrl+Z のあと、変換の途中で戻った本文が届いても、確定した字の続きへ打つ", async () => {
  const h = await start(RIGHT, ONE);
  await undo(h);
  await h.cdp.send("Input.imeSetComposition", { text: "雨", selectionStart: 1, selectionEnd: 1 });
  await h.page.waitForTimeout(80);
  await update(h, RIGHT, NONE, { undoCaret: BACK });
  await h.cdp.send("Input.insertText", { text: "雨" });
  await h.page.waitForTimeout(150);
  await update(h, RIGHT, `雨${NONE}`, { undoCaret: BACK + 1 });
  await h.page.keyboard.press("b");
  expect(await h.doc()).toBe(`雨b${NONE}`);
  await h.page.close();
});

for (const key of [
  { press: "Enter", kept: "\n一行目の文。\n" },
  { press: "Delete", kept: "行目の文。\n" },
] as const) {
  test(`右の線の欄：Ctrl+Z のあと、戻った本文が届く前の ${key.press} の続きへ打つ`, async () => {
    const h = await start(RIGHT, ONE);
    await undo(h);
    await h.page.keyboard.press(key.press);
    expect(await h.doc()).toBe(`${key.kept}二行目の文い。\n`);
    const back = `${key.kept}二行目の文。\n`;
    await update(h, RIGHT, back, { undoCaret: back.lastIndexOf("。") });
    await h.page.keyboard.press("b");
    expect(await h.doc()).toBe(key.press === "Enter" ? `\nb${NONE}` : `b${back}`);
    await h.page.close();
  });
}

test("右の線の欄で傍点を頼んでも、いままでどおり頼みが出て、届いた選び直しでカーソルが動かない", async () => {
  const h = await start(RIGHT, ONE);
  await h.page.keyboard.press("ArrowDown");
  await say(h, { type: "select", ask: 1, start: 7, end: 9, forText: screenTextHash(ONE) });
  await h.page.keyboard.press("b");
  expect(await h.doc()).toBe(`一b${ONE.slice(1)}`);
  await h.page.close();
});

for (const face of [FACES[1], FACES[2], FACES[3], FACES[4]]) {
  for (const type of ["paste", "drop"] as const) {
    test(`${face.name}：Ctrl+Z のあと、戻った本文が届く前に${type === "paste" ? "貼った" : "落とした"}字の続きへ打つ`, async () => {
      const h = await start(face, ONE);
      await undo(h);
      await clip(h, face, type, "貼");
      expect(await h.doc()).toBe(`貼${ONE}`);
      await update(h, face, `貼${NONE}`, { undoCaret: BACK + 1 });
      await h.page.keyboard.press("b");
      expect(await h.doc()).toBe(`貼b${NONE}`);
      await h.page.close();
    });
  }
}

for (const face of [FACES[1], FACES[3], FACES[4]]) {
  test(`${face.name}：Ctrl+Z のあと、戻った本文が届く前に切り取ったら、切り取った所へ打つ`, async () => {
    const h = await start(face, ONE);
    await h.view.evaluate(() => (window as unknown as Page).composeSelect(0, 1));
    await undo(h);
    await clip(h, face, "cut", "");
    expect(await h.doc()).toBe(ONE.slice(1));
    await update(h, face, NONE.slice(1), { undoCaret: BACK - 1 });
    await h.page.keyboard.press("b");
    expect(await h.doc()).toBe(`b${NONE.slice(1)}`);
    await h.page.close();
  });

  test(`${face.name}：貼ったあとに傍点を頼んでも、いままでどおり付けた語を選び直す`, async () => {
    const h = await start(face, NONE);
    await clip(h, face, "paste", "貼");
    expect(await h.doc()).toBe(`貼${NONE}`);
    await h.view.evaluate(() => (window as unknown as Page).composeSelect(1, 3));
    await say(h, { type: "askNotation", kind: "emphasis" });
    const ask = await h.view.evaluate(() => (window as unknown as Page).HARNESS.sent.filter((m) => m.type === "emphasis").pop()?.ask);
    const marked = `貼{{一行}}${NONE.slice(2)}`;
    await say(h, { type: "select", ask, start: 1, end: 7, forText: screenTextHash(marked) });
    await update(h, face, marked);
    expect(await h.view.evaluate(() => String(window.getSelection() ?? ""))).toBe("一行");
    await h.page.close();
  });
}

test("右の線の欄：Ctrl+Z のあと、貼り付けの知らせが立たずに拡張機能から届いた字の続きへ打つ", async () => {
  const h = await start(RIGHT, ONE);
  await undo(h);
  // この面の中の命令ではクリップボードを読めない（断られる）ので、欄は拡張機能へ頼む
  await h.view.evaluate(() => void document.execCommand("paste"));
  expect(await h.view.evaluate(() => (window as unknown as Page).HARNESS.sent.map((m) => m.type))).toContain("clipboardRead");
  await say(h, { type: "clipboardText", text: "貼" });
  expect(await h.doc()).toBe(`貼${ONE}`);
  await update(h, RIGHT, `貼${NONE}`, { undoCaret: BACK + 1 });
  await h.page.keyboard.press("b");
  expect(await h.doc()).toBe(`貼b${NONE}`);
  await h.page.close();
});
