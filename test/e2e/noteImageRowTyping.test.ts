/**
 * 原稿（note）の画像の行で打った字は、画像の上の行に入る（作者の実機 2026-12-26。設計書6.69「画像を入れる口」）。
 *
 * 画像の行は、隠した記法と絵でできている。カーソルがそこへ来ると、いまは絵が選ばれた形になる
 * （`noteImageRowPick.test.ts`）が、前は絵の上の「空の行に見える帯」に縦棒が出ていた。
 * そこで空白を打つと、画面には何も出ないまま原稿の画像の行の後ろに溜まり、字を打つと、絵が `![…](…)` の字に崩れ、
 * Enter は絵の下に入っていた（作者「画像の上の行だけ入力できないです」）。見えているとおり、絵の上に入れる。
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
async function openAtImage(tail: string, head = HEAD): Promise<Harness> {
  const text = `${head}${IMAGE}${tail}`;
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
    [text, `data:image/png;base64,${TINY_PNG}`, head.length + 2]
  );
  await h.view.waitForFunction(() => window.getSelection()?.anchorNode?.parentElement?.closest("#compose") && document.querySelector("#compose p.nl-image"));
  return h;
}

test.each([
  ["空白を続けて", "", ["　", "　", "　"], "　　　"],
  ["変換した字を", "\n\n下の段落です。", ["書いた", "続き"], "書いた続き"],
  ["空白のあとに字を", "\n", ["　", "書いた"], "　書いた"],
])("%s打つと、画像の上の行に入る", async (_name, tail, typed, want) => {
  const h = await openAtImage(tail);
  try {
    for (const one of typed) await h.ime(one);
    expect(await h.doc()).toBe(`${HEAD}${want}\n${IMAGE}${tail}`);
    // 絵は絵のまま、カーソルは打った字の後ろ
    expect(await h.view.evaluate(() => document.querySelectorAll("#compose p.nl-image").length)).toBe(1);
    await h.page.keyboard.type("a");
    expect(await h.doc()).toBe(`${HEAD}${want}a\n${IMAGE}${tail}`);
    expect(h.errors).toEqual([]);
  } finally {
    await h.page.close();
  }
});

test("変換を使わない字・Enter・行ごと消す操作", async () => {
  const typed = await openAtImage("\n下の段落です。");
  await typed.page.keyboard.type("ab");
  expect(await typed.doc()).toBe(`${HEAD}ab\n${IMAGE}\n下の段落です。`);
  await typed.page.close();

  // Enter も絵の上に入り、足した行へ移る。打ち消すと、絵でなく足した空行が消える
  const above = await openAtImage("\n下の段落です。");
  await above.page.keyboard.press("Enter");
  await above.page.keyboard.press("Enter");
  expect(await above.doc()).toBe(`${HEAD}\n\n${IMAGE}\n下の段落です。`);
  await above.page.keyboard.press("Backspace");
  await above.ime("書いた");
  expect(await above.doc()).toBe(`${HEAD}書いた\n${IMAGE}\n下の段落です。`);
  await above.page.close();

  // 絵が最後の行なら、下に行を作る（下で書き始められるように）
  const entered = await openAtImage("");
  await entered.page.keyboard.press("Enter");
  await entered.ime("書いた");
  expect(await entered.doc()).toBe(`${HEAD}${IMAGE}\n書いた`);
  await entered.page.close();

  // すぐ上に字のある行があれば、Backspace は今までどおり画像を消す（前の版で溜まった空白があっても）
  const removed = await openAtImage("　　\n下の段落です。", "# 雨の日\n上の段落です。\n");
  await removed.page.keyboard.press("Backspace");
  expect(await removed.doc()).not.toContain(IMAGE);
  await removed.page.close();
});

const compose = (h: Harness, text: string): Promise<unknown> =>
  h.cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });

test("画像の行で変換を取りやめても、画像は消えない。続けて打った字は上に入る", async () => {
  const h = await openAtImage("\n下の段落です。");
  await compose(h, "か");
  await h.page.waitForTimeout(60);
  await compose(h, "");
  expect(await h.doc()).toBe(`${HEAD}${IMAGE}\n下の段落です。`);
  await h.ime("き");
  expect(await h.doc()).toBe(`${HEAD}き\n${IMAGE}\n下の段落です。`);
  expect(h.errors).toEqual([]);
  await h.page.close();
});

test("確定と同時にほかの行へ移る・次のキーが来ても、画像は崩れない", async () => {
  const clicked = await openAtImage("\n下の段落です。");
  await compose(clicked, "書いた");
  await clicked.page.waitForTimeout(60);
  // 本物の IME は、ほかの行を押すと確定する。画面を押すと、字が入って下がった行とずれることがあるので、
  // 確定の知らせのうちに、カーソルを下の行へ移す
  await clicked.view.evaluate(() => {
    document.addEventListener("compositionend", () => {
      const row = [...document.querySelectorAll("#compose p")].find((p) => p.textContent === "下の段落です。");
      if (row) getSelection()?.collapse(row, 0);
    }, { capture: true, once: true });
  });
  await clicked.cdp.send("Input.insertText", { text: "書いた" });
  expect(await clicked.doc()).toBe(`${HEAD}書いた\n${IMAGE}\n下の段落です。`);
  // カーソルは押した行のまま
  await clicked.page.keyboard.press("End");
  await clicked.page.keyboard.type("z");
  expect(await clicked.doc()).toBe(`${HEAD}書いた\n${IMAGE}\n下の段落です。z`);
  await clicked.page.close();

  for (const [key, want] of [
    ["ArrowDown", `書いた\n${IMAGE}`],
    ["Enter", `書いた\n\n${IMAGE}`],
    ["Backspace", `書い\n${IMAGE}`],
  ]) {
    const h = await openAtImage("\n下の段落です。");
    await compose(h, "書いた");
    await h.page.waitForTimeout(60);
    await Promise.all([h.cdp.send("Input.insertText", { text: "書いた" }), h.page.keyboard.press(key)]);
    expect(await h.doc(), key).toBe(`${HEAD}${want}\n下の段落です。`);
    await h.page.close();
  }
});

test("画像の行へ貼った字は、何行でも画像の上に入る", async () => {
  for (const [type, data] of [["text/plain", "甲\n乙"], ["text/html", "<p>甲</p><p>乙</p>"]]) {
    const h = await openAtImage("\n下の段落です。");
    await h.view.evaluate(([mime, value]) => {
      const transfer = new DataTransfer();
      transfer.setData(mime, value);
      document.getElementById("compose")?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, [type, data]);
    expect(await h.doc(), type).toMatch(/\n\n甲\n+乙\n!\[画像\]\(画像\/a\.png\)\n下の段落です。$/);
    await h.page.close();
  }
});
