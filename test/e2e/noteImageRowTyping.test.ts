/**
 * 原稿（note）の画像の行で打った字は、下の行に入る（作者の実機 2026-12-26。設計書6.69「画像を入れる口」）。
 *
 * カーソルは画像の行にも止まる（矢印・クリック・取り消しのあと）。そこで空白を打つと、画面には何も出ないまま
 * 原稿の画像の行の後ろに溜まり、字を打つと、絵が `![…](…)` の字に崩れていた。
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, expect, test } from "vitest";
import { closeHarness, openNote, TINY_PNG, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

const IMAGE = "![画像](画像/a.png)";
const HEAD = "# 雨の日\n上の段落です。\n\n";
type Page = { HARNESS: { doc: string; images: Record<string, string> }; HARNESS_SAY(message: unknown): void };

/** 絵が届いた形で開き、カーソルを画像の行へ置く（取り消しで戻ったときと同じ道） */
async function openAtImage(tail: string): Promise<Harness> {
  const text = `${HEAD}${IMAGE}${tail}`;
  const h = await openNote(`${text}消す字`);
  await h.view.evaluate(
    ([to, uri, caret]) => {
      const page = window as unknown as Page;
      page.HARNESS.images = { "画像/a.png": String(uri) };
      page.HARNESS.doc = String(to);
      document.getElementById("compose")?.focus();
      page.HARNESS_SAY({
        type: "update", text: to, undoCaret: caret, handledSeq: 9999, noteLike: true, notation: "curly", marks: "", terms: [],
        hasTerms: false, colors: {}, noteImages: page.HARNESS.images, noteCover: "", noteTitle: { from: 0, hint: "" }, editorMode: false,
      });
    },
    [text, `data:image/png;base64,${TINY_PNG}`, HEAD.length + 2]
  );
  await h.view.waitForFunction(() => window.getSelection()?.anchorNode?.parentElement?.closest("#compose") && document.querySelector("#compose p.nl-image"));
  return h;
}

test.each([
  ["空白を続けて", "", ["　", "　", "　"], "\n　　　"],
  ["変換した字を", "\n\n下の段落です。", ["書いた", "続き"], "\n書いた続き\n\n下の段落です。"],
  ["空白のあとに字を", "\n", ["　", "書いた"], "\n　書いた\n"],
])("%s打つと、画像の下の行に入る", async (_name, tail, typed, want) => {
  const h = await openAtImage(tail);
  try {
    for (const one of typed) await h.ime(one);
    expect(await h.doc()).toBe(`${HEAD}${IMAGE}${want}`);
    // 絵は絵のまま、カーソルは打った字の後ろ
    expect(await h.view.evaluate(() => document.querySelectorAll("#compose p.nl-image").length)).toBe(1);
    await h.page.keyboard.type("a");
    expect(await h.doc()).toBe(`${HEAD}${IMAGE}${want.replace(typed.join(""), `${typed.join("")}a`)}`);
    expect(h.errors).toEqual([]);
  } finally {
    await h.page.close();
  }
});

test("変換を使わない字・Enter・行ごと消す操作", async () => {
  const typed = await openAtImage("\n下の段落です。");
  await typed.page.keyboard.type("ab");
  expect(await typed.doc()).toBe(`${HEAD}${IMAGE}\nab\n下の段落です。`);
  await typed.page.close();

  const entered = await openAtImage("");
  await entered.page.keyboard.press("Enter");
  await entered.ime("書いた");
  expect(await entered.doc()).toBe(`${HEAD}${IMAGE}\n書いた`);
  await entered.page.close();

  // 前の版で溜まった空白があっても、Backspace は今までどおり画像を消す
  const removed = await openAtImage("　　\n下の段落です。");
  await removed.page.keyboard.press("Backspace");
  expect(await removed.doc()).not.toContain(IMAGE);
  await removed.page.close();
});
