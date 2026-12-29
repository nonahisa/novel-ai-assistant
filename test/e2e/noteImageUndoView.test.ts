/**
 * 原稿（note）で画像を消して取り消し・やり直しをしたとき、戻した所が画面の中に見えている
 * （作者 2026-12-27「画像を消去したあと、CTRL+Zで消去を取り消すと、カーソルがスクロールアウトして見失います」）。
 *
 * **VS Code は起こさない**（画面を出さない Edge）。取り消しは、拡張機能が送る便（本文と戻した位置）で起こす。
 */
import { afterAll, expect, test } from "vitest";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, openNote, say, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

const IMAGE = "![甲](画像/a.png)";
const picture = (height: number): string =>
  `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="${height}"><rect width="640" height="${height}" fill="#88aacc"/></svg>`
  ).toString("base64")}`;
type Page = { HARNESS: { doc: string; images: Record<string, string> } };
const lines = (from: number, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${from + i}番目の段落。書き続けた文が、横に長く伸びていく。`);
/** 長い記事の途中に1枚。上にも別の画像が在る */
const ARTICLE = [...lines(1, 10), "![上](画像/b.png)", ...lines(11, 40), IMAGE, ...lines(51, 60)].join("\n");

async function update(h: Harness, text: string, images: Record<string, string>, more: Record<string, unknown> = {}): Promise<void> {
  await say(h, {
    type: "update", text, handledSeq: 9999, noteLike: true, notation: "curly", marks: "", terms: [], hasTerms: false,
    colors: {}, noteImages: images, noteCover: "", noteTitle: { from: 0, hint: "" }, editorMode: false, ...more,
  });
}

async function openArticle(height: number): Promise<{ h: Harness; images: Record<string, string> }> {
  const images = { "画像/a.png": picture(height), "画像/b.png": picture(300) };
  const h = await openNote(`${ARTICLE}消す字`);
  await h.view.evaluate(([to, all]) => {
    const page = window as unknown as Page;
    page.HARNESS.images = all as Record<string, string>;
    page.HARNESS.doc = String(to);
  }, [ARTICLE, images] as const);
  await update(h, ARTICLE, images);
  await h.view.waitForFunction(
    () => [...document.querySelectorAll<HTMLElement>("#compose p.nl-image")].filter((p) => /640/.test(p.style.getPropertyValue("--nl-img-ratio"))).length === 2
  );
  return { h, images };
}

/** 画面の様子：流した量・カーソルの行・その行が見えている高さ */
async function look(h: Harness): Promise<{ top: number; row: string; seen: number; height: number; page: number }> {
  await h.page.waitForTimeout(400);
  return h.view.evaluate(() => {
    const pane = document.getElementById("compose") as HTMLElement;
    const box = pane.getBoundingClientRect();
    const anchor = getSelection()?.anchorNode ?? null;
    const row = [...pane.querySelectorAll<HTMLElement>(":scope > p")].find((p) => p.contains(anchor));
    const rect = row?.getBoundingClientRect() ?? { top: 0, bottom: 0, height: 0 };
    return {
      top: Math.round(pane.scrollTop),
      row: row?.textContent ?? "（行の外）",
      seen: Math.round(Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top)),
      height: Math.round(rect.height),
      page: Math.round(box.height),
    };
  });
}

/** 画像が画面の `place` に来るように流し、押して選ぶ */
async function pickImage(h: Harness, place: "上" | "下" | "中" | "下の端"): Promise<void> {
  const at = await h.view.evaluate((where) => {
    const pane = document.getElementById("compose") as HTMLElement;
    const image = pane.querySelectorAll<HTMLElement>("p.nl-image")[1];
    const box = pane.getBoundingClientRect();
    const rect = image.getBoundingClientRect();
    pane.scrollTop += where === "上" ? rect.top - box.top - 10 : where === "下の端" ? rect.top - box.bottom + 80 : where === "下" ? rect.bottom - box.bottom + 10 : (rect.top + rect.bottom - box.top - box.bottom) / 2;
    const now = image.getBoundingClientRect();
    return { x: now.left + 200, y: (Math.max(now.top, box.top) + Math.min(now.bottom, box.bottom)) / 2 };
  }, place);
  await h.page.mouse.click(at.x, at.y);
}

const shown = (now: Awaited<ReturnType<typeof look>>): boolean => now.seen >= Math.min(now.height, now.page) * 0.98;
const at = ARTICLE.indexOf(IMAGE);
/** 消したあと、別の所まで流して読んでから戻す（カーソルは消した所のまま） */
const readElsewhere = (h: Harness): Promise<void> =>
  h.view.evaluate(() => {
    (document.getElementById("compose") as HTMLElement).scrollTop = 0;
  });

const CASES = [200, 900].flatMap((height) =>
  (["上", "中", "下", "下の端"] as const).flatMap((place) => ["Backspace", "Delete", "切り取り"].map((how) => ({ height, place, how })))
);
test.each(CASES)("高さ $height の画像を画面の $place で消し（$how）、取り消し・やり直しをしても、戻した所が見えている", async ({ height, place, how }) => {
  const { h, images } = await openArticle(height);
  try {
    await pickImage(h, place);
    const before = await look(h);
    expect(before.row).toContain("画像/a.png");
    if (how === "切り取り") {
      // 前の行の末から画像の行の末までを選んで消す（行ごと無くなる）
      await h.view.evaluate(([a, b]) => (window as unknown as { composeSelect(a: number, b: number): void }).composeSelect(a, b), [at - 1, at + IMAGE.length] as const);
      await h.page.keyboard.press("Delete");
    } else await h.page.keyboard.press(how);
    const gone = await h.doc();
    expect(gone).not.toContain(IMAGE);
    const erased = await look(h);
    const seen: Record<string, Awaited<ReturnType<typeof look>>> = { erased };
    await update(h, ARTICLE, images, { undoCaret: at + IMAGE.length });
    seen.undone = await look(h);
    await update(h, gone, images, { undoCaret: how === "切り取り" ? at - 1 : at });
    seen.redone = await look(h);
    await readElsewhere(h);
    await update(h, ARTICLE, images, { undoCaret: at + IMAGE.length });
    seen.undoneFar = await look(h);
    await readElsewhere(h);
    await update(h, gone, images, { undoCaret: how === "切り取り" ? at - 1 : at });
    seen.redoneFar = await look(h);
    const bad = Object.entries(seen).filter(([, now]) => !shown(now));
    expect(bad, JSON.stringify(seen)).toEqual([]);
    expect(seen.undone.row).toContain("画像/a.png");
    // 戻した所がもともと見えているなら、画面を動かさない
    if (place === "中" && height === 200) expect(Math.abs(seen.undone.top - erased.top)).toBeLessThanOrEqual(1);
    expect(h.errors).toEqual([]);
  } finally {
    await h.page.close();
  }
}, 60_000);

test("画像でない所の取り消しでも、戻した所が画面の外なら見せる。見えていれば動かさない", async () => {
  const { h, images } = await openArticle(200);
  try {
    const far = ARTICLE.indexOf("45番目");
    await readElsewhere(h);
    await update(h, ARTICLE.replace("45番目", "書いた45番目"), images, { undoCaret: far + 3 });
    const moved = await look(h);
    expect(moved.row).toContain("書いた45番目");
    expect(shown(moved), JSON.stringify(moved)).toBe(true);
    await update(h, ARTICLE, images, { undoCaret: far });
    expect((await look(h)).top).toBe(moved.top);
    // ほかの窓や AI が直した分では、読んでいる所から動かさない
    await readElsewhere(h);
    await update(h, ARTICLE.replace("45番目", "よその45番目"), images);
    expect((await look(h)).top).toBe(0);
  } finally {
    await h.page.close();
  }
}, 60_000);

test.each([[true, false], [true, true], [false, false], [false, true]])("ふつうの原稿の画面（組んで書く：%s・縦書き：%s）でも、取り消した所が見える", async (compose, vertical) => {
  const story = lines(1, 80).join("\n");
  const h = (await open(story, { vertical })) as unknown as Harness;
  try {
    if (!compose) await h.view.evaluate(() => (window as unknown as { composeOff(): void }).composeOff());
    const face = compose ? "compose" : "write";
    const scroll = (): Promise<number[]> =>
      h.view.evaluate((id) => {
        const pane = document.getElementById(id) as HTMLElement;
        return [Math.round(pane.scrollLeft), Math.round(pane.scrollTop)];
      }, face);
    await h.page.waitForTimeout(200);
    const start = await scroll();
    const undo = async (text: string, undoCaret?: number): Promise<number[]> => {
      await say(h, {
        type: "update", text, handledSeq: 9999, noteLike: false, notation: "curly", marks: "", terms: [], hasTerms: false,
        colors: {}, noteImages: {}, editorMode: false, ...(undoCaret === undefined ? {} : { undoCaret }),
      });
      await h.page.waitForTimeout(200);
      return scroll();
    };
    const far = story.indexOf("70番目");
    // よその書き換えでは動かさない
    expect(await undo(story.replace("70番目", "よその70番目"))).toEqual(start);
    const moved = await undo(story, far);
    expect(moved).not.toEqual(start);
    // もう見えているので、やり直しでは動かさない
    expect(await undo(story.replace("70番目", "あ70番目"), far + 1)).toEqual(moved);
    expect(h.errors).toEqual([]);
  } finally {
    await h.page.close();
  }
}, 60_000);
