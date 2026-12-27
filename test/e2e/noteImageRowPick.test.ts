/**
 * 原稿（note）の画像の行は、絵を1つのまとまりとして選ぶ（作者の決定 D0104、2026-12-27「画像行なのであれば
 * 見た目上一行より狭い隙間をあけて、行を選択できないようににしましょう」。設計書6.69「画像の行」）。
 *
 * 絵の上と下には1行より狭い隙間だけがあり（下は D0106）、クリック・矢印・Home/End・取り消しのどれでも、そこに縦棒は出ない。
 * 絵のほうが選ばれて枠が付き、Enter で上に空の行、Backspace・Delete で画像が消える。
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, expect, test } from "vitest";
import { caretTo, closeHarness, openNote, say, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

const A = "![甲](画像/a.png)";
const B = "![乙](画像/b.png)";
const picture = (color: string): string =>
  `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="200"><rect width="640" height="200" fill="${color}"/></svg>`
  ).toString("base64")}`;
const IMAGES = { "画像/a.png": picture("#88aacc"), "画像/b.png": picture("#ccaa88") };
type Page = { HARNESS: { doc: string; images: Record<string, string> } };

const update = (h: Harness, text: string, more: Record<string, unknown> = {}): Promise<void> =>
  say(h, {
    type: "update", text, handledSeq: 9999, noteLike: true, notation: "curly", marks: "", terms: [], hasTerms: false,
    colors: {}, noteImages: IMAGES, noteCover: "", noteTitle: { from: 0, hint: "" }, editorMode: false, ...more,
  });

/** 絵が届いた形で開く */
async function openWith(text: string): Promise<Harness> {
  const h = await openNote(`${text}消す字`);
  await h.view.evaluate(
    ([to, images]) => {
      const page = window as unknown as Page;
      page.HARNESS.images = images as Record<string, string>;
      page.HARNESS.doc = String(to);
    },
    [text, IMAGES] as const
  );
  await update(h, text);
  await h.view.waitForFunction(() => /640/.test(document.querySelector<HTMLElement>("#compose p.nl-image")?.style.getPropertyValue("--nl-img-ratio") ?? ""));
  return h;
}

/** いまの様子：カーソルのある行（何行目か）・選ばれた絵・縦棒が見えるか・絵の枠 */
const state = async (h: Harness): Promise<{ row: number; picked: number[]; bar: boolean; framed: number[] }> => {
  await h.page.waitForTimeout(60);
  return h.view.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>("#compose > p")];
    const anchor = getSelection()?.anchorNode ?? null;
    const row = rows.findIndex((p) => p.contains(anchor));
    const spots = (test: (p: HTMLElement) => boolean): number[] => rows.flatMap((p, i) => (test(p) ? [i] : []));
    return {
      row,
      picked: spots((p) => p.hasAttribute("data-nl-picked")),
      bar: row >= 0 && getComputedStyle(rows[row]).caretColor !== "rgba(0, 0, 0, 0)",
      framed: spots((p) => p.classList.contains("nl-image") && getComputedStyle(p, "::after").outlineStyle === "solid"),
    };
  });
};
const onImage = (row: number) => ({ row, picked: [row], bar: false, framed: [row] });
const onText = (row: number) => ({ row, picked: [], bar: true, framed: [] });

test("絵の上と下は、1行より狭い同じ隙間になる。絵が続いても二重に広がらない", async () => {
  const h = await openWith(`${A}\n${B}\n下の段落です。`);
  const { above, between, below, line } = await h.view.evaluate(() => {
    const [first, second, text] = [...document.querySelectorAll<HTMLElement>("#compose > p")];
    const box = (p: HTMLElement) => {
      const rect = p.getBoundingClientRect();
      const foot = parseFloat(getComputedStyle(p).paddingBottom);
      const bottom = rect.bottom - foot;
      return { rowTop: rect.top, top: bottom - parseFloat(getComputedStyle(p, "::after").height), bottom };
    };
    const [a, b, t] = [box(first), box(second), text.getBoundingClientRect()];
    return { above: a.top - a.rowTop, between: b.top - a.bottom, below: t.top - b.bottom, line: t.height };
  });
  expect(above).toBeGreaterThan(2);
  expect(above).toBeLessThan(line * 0.6);
  expect(between).toBeCloseTo(above, 0);
  expect(below).toBeCloseTo(above, 0);
  await h.page.close();
});

test("矢印は、絵を1つずつ選びながら通り抜ける。隙間に縦棒は出ない", async () => {
  const text = `上の段落です。\n${A}\n${B}\n下の段落です。`;
  const h = await openWith(text);
  await caretTo(h, 3);
  const seen = [await state(h)];
  for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp", "ArrowUp"]) {
    await h.page.keyboard.press(key);
    seen.push(await state(h));
  }
  expect(seen).toEqual([onText(0), onImage(1), onImage(2), onText(3), onImage(2), onImage(1), onText(0)]);
  await caretTo(h, "上の段落です。".length);
  const sides = [];
  for (const key of ["ArrowRight", "ArrowRight", "ArrowRight", "ArrowLeft", "ArrowLeft", "ArrowLeft"]) {
    await h.page.keyboard.press(key);
    sides.push(await state(h));
  }
  expect(sides).toEqual([onImage(1), onImage(2), onText(3), onImage(2), onImage(1), onText(0)]);
  // Home・End でも、選んだまま
  await caretTo(h, text.indexOf(A) + A.length);
  for (const key of ["Home", "End"]) {
    await h.page.keyboard.press(key);
    expect(await state(h), key).toEqual(onImage(1));
  }
  expect(await h.doc()).toBe(text);
  expect(h.errors).toEqual([]);
  await h.page.close();
});

test("上と下の隙間・絵の上のほう・下のほうのどこを押しても、絵が選ばれる", async () => {
  const text = `上の段落です。\n${A}\n${B}\n下の段落です。`;
  const h = await openWith(text);
  for (const index of [1, 2]) {
    const box = await h.view.evaluate((i) => {
      const rect = document.querySelectorAll("#compose > p")[i].getBoundingClientRect();
      return { left: rect.left, top: rect.top, bottom: rect.bottom, right: rect.right };
    }, index);
    for (const [x, y] of [[box.left + 5, box.top + 2], [box.right - 5, box.top + 2], [box.left + 200, box.top + 40], [box.right - 30, box.bottom - 20], [box.left + 60, box.bottom - 2]]) {
      await caretTo(h, 0);
      await h.page.mouse.click(x, y);
      expect(await state(h), `${index}：${x},${y}`).toEqual(onImage(index));
    }
  }
  // ほかの所へ焦点が移ったら、枠は消える
  await h.view.evaluate(() => document.getElementById("compose")?.blur());
  expect((await state(h)).framed).toEqual([]);
  expect(await h.doc()).toBe(text);
  await h.page.close();
});

test("取り消しで絵の所へ戻っても、縦棒は出ない", async () => {
  const text = `# 題\n\n${A}\n下の段落です。`;
  const h = await openWith(text);
  // 字を足した本文から、取り消しで戻る（本文が同じだと、画面はカーソルを動かさない）
  await update(h, `${text}足した字`);
  await caretTo(h, text.length);
  await update(h, text, { undoCaret: text.indexOf(A) + 2 });
  expect(await state(h)).toEqual(onImage(2));
  await h.page.close();
});

test.each([
  ["先頭の絵", `${A}\n下です。`, A, `書いた\n${A}\n下です。`],
  ["題のすぐ下の絵", `# 題\n${A}\n下です。`, A, `# 題\n書いた\n${A}\n下です。`],
  ["続いた絵の間", `上です。\n${A}\n${B}\n下です。`, B, `上です。\n${A}\n書いた\n${B}\n下です。`],
])("%s：Enter で上に空の行ができ、続けてそこに書ける", async (_name, text, image, want) => {
  const h = await openWith(text);
  await caretTo(h, text.indexOf(image) + image.length);
  await h.page.keyboard.press("Enter");
  const now = await state(h);
  expect([now.picked, now.bar]).toEqual([[], true]);
  await h.ime("書いた");
  expect(await h.doc()).toBe(want);
  // 押さずに打っても、同じ所に入る
  const typed = await openWith(text);
  await caretTo(typed, text.indexOf(image) + image.length);
  await typed.ime("書いた");
  expect(await typed.doc()).toBe(want);
  expect((await state(typed)).picked).toEqual([]);
  await h.page.close();
  await typed.page.close();
});

test("最後の絵：Enter・↓ で、下に書き始められる", async () => {
  for (const key of ["Enter", "ArrowDown"]) {
    const h = await openWith(`上です。\n${A}`);
    await caretTo(h, 1);
    await h.page.keyboard.press("ArrowDown");
    expect(await state(h)).toEqual(onImage(1));
    await h.page.keyboard.press(key);
    await h.ime("書いた");
    expect(await h.doc(), key).toBe(`上です。\n${A}\n書いた`);
    await h.page.close();
  }
});

test("Backspace・Delete は、選んだ絵だけを消す（すぐ上が空の行でも）", async () => {
  for (const key of ["Backspace", "Delete"]) {
    const text = `上です。\n\n${A}\n${B}\n下です。`;
    const h = await openWith(text);
    await caretTo(h, text.indexOf(A) + A.length);
    await h.page.keyboard.press(key);
    expect(await h.doc(), key).toBe(`上です。\n\n\n${B}\n下です。`);
    await h.page.close();
  }
});

test("変換の途中は、打っている字が1行の高さで見える。終わったら隙間に戻る", async () => {
  const h = await openWith(`上です。\n${A}\n下です。`);
  await caretTo(h, "上です。\n".length + A.length);
  const gap = (): Promise<number> =>
    h.view.evaluate(() => {
      const row = document.querySelector<HTMLElement>("#compose p.nl-image");
      return row ? row.getBoundingClientRect().height - parseFloat(getComputedStyle(row).paddingBottom) - parseFloat(getComputedStyle(row, "::after").height) : -1;
    });
  const narrow = await gap();
  await h.cdp.send("Input.imeSetComposition", { text: "かく", selectionStart: 2, selectionEnd: 2 });
  await h.page.waitForTimeout(60);
  expect(await gap()).toBeGreaterThan(narrow * 1.5);
  expect((await state(h)).bar).toBe(true);
  // 取りやめても、絵は選ばれたまま残る
  await h.cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
  expect(await h.doc()).toBe(`上です。\n${A}\n下です。`);
  expect(await gap()).toBeCloseTo(narrow, 0);
  expect(await state(h)).toEqual(onImage(1));
  await h.page.close();
});

test("絵をまたいで選んだときは、今までどおり絵ごと写る・消える", async () => {
  const text = `上です。\n${A}\n下です。`;
  const h = await openWith(text);
  await caretTo(h, 2);
  await h.page.keyboard.press("Shift+ArrowDown");
  await h.page.keyboard.press("Shift+ArrowDown");
  const now = await state(h);
  expect([now.picked, now.framed]).toEqual([[], []]);
  const copied = await h.view.evaluate(() => {
    const transfer = new DataTransfer();
    document.getElementById("compose")?.dispatchEvent(new ClipboardEvent("copy", { clipboardData: transfer, bubbles: true, cancelable: true }));
    return transfer.getData("text/plain");
  });
  expect(copied).toBe(`す。\n${A}\n下で`);
  await h.page.keyboard.press("Delete");
  expect(await h.doc()).toBe("上です。");
  await h.page.close();
});
