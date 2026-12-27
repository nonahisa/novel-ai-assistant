/**
 * 原稿（note）の箇条書きの階層を、書く面で下げる・上げる（作者の決定 D0123。設計書6.69「箇条書きの階層」）。
 *
 * 見張ること：段の見え方・キーが項目の行でだけ効くこと・1回の打鍵で出る書き換えが1つだけ（＝1回の Ctrl+Z で戻る）
 * こと・押したあとの続きを打てること。本物の VS Code の Tab・Ctrl+] との取り合いは `noteListDepthKeys.test.ts`。
 *
 * **VS Code は起こさない**（画面を出さない Edge。`scripts/manuscriptHarness.mjs`）。
 */
import { afterAll, expect, test } from "vitest";
import { closeHarness, openNote, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

type Page = {
  HARNESS: { windowKeys: string[]; edits?: number };
  HARNESS_UPDATE(text: string, more?: Record<string, unknown>): Promise<void>;
  composeSelect(from: number, to: number): void;
  addEventListener: Window["addEventListener"];
};
const select = (h: Harness, from: number, to = from): Promise<void> =>
  h.view.evaluate(([a, b]) => {
    document.getElementById("compose")?.focus();
    (window as unknown as Page).composeSelect(a, b);
  }, [from, to] as const);
const windowKeys = (h: Harness): Promise<string[]> => h.view.evaluate(() => (window as unknown as Page).HARNESS.windowKeys);

/** 行ごとの、字の左端と種類の印 */
const rowsOf = (h: Harness): Promise<{ left: number; mark: string }[]> =>
  h.view.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#compose p.line")).map((row) => {
      const words = Array.from(row.childNodes).find((node) => node.nodeType === 3 && (node.nodeValue ?? "") !== "");
      const range = document.createRange();
      if (words) range.selectNodeContents(words);
      return { left: words ? Math.round(range.getBoundingClientRect().left) : -1, mark: getComputedStyle(row, "::before").content };
    })
  );

test("段が深いほど右へ寄り、続きの行は同じ段の字とそろう。番号つきの中の点・点の中の番号も同じ幅", async () => {
  const h = await openNote("- 親\n  - 子\n    続き\n    1. 孫\n1. 番\n  - 点\n\n![絵](a.png)\n\n4. 続きの番号");
  const rows = await rowsOf(h);
  const [parent, child, cont, grand, num, dot] = rows;
  expect(child.left - parent.left).toBeGreaterThan(12);
  // 字の左端は端数を丸めているので、1px の違いは見ない
  expect(Math.abs(grand.left - child.left - (child.left - parent.left))).toBeLessThanOrEqual(1);
  expect(cont.left).toBe(child.left);
  expect(num.left).toBe(parent.left);
  expect(dot.left).toBe(child.left);
  // 画像のあとの番号も、書いてある番号のまま見える
  expect(await h.view.evaluate(() => document.querySelector("#compose p.line:last-child")?.getAttribute("data-nl-num"))).toBe("4.");
  await h.page.close();
});

for (const keys of [
  { down: "Tab", up: "Shift+Tab" },
  { down: "ControlOrMeta+]", up: "ControlOrMeta+[" },
]) {
  test(`${keys.down} で1段下がり、${keys.up} で戻る。打鍵は面の外へ渡らず、続きを打てる`, async () => {
    const text = "1. 一\n2. 二\n  続き\n3. 三";
    const h = await openNote(text);
    await select(h, text.indexOf("二") + 1);
    await h.page.keyboard.press(keys.down);
    expect(await h.doc()).toBe("1. 一\n  1. 二\n    続き\n2. 三");
    const rows = await rowsOf(h);
    expect(rows[1].left).toBeGreaterThan(rows[0].left);
    expect(rows[2].left).toBe(rows[1].left);
    await h.page.keyboard.press("b");
    expect(await h.doc()).toBe("1. 一\n  1. 二b\n    続き\n2. 三");
    await h.page.keyboard.press("Backspace");
    await h.page.keyboard.press(keys.up);
    expect(await h.doc()).toBe(text);
    // いちばん外で上げても、何も変わらず、焦点も残る
    await h.page.keyboard.press(keys.up);
    await h.page.keyboard.press("c");
    expect(await h.doc()).toBe(text.replace("二", "二c"));
    expect((await windowKeys(h)).filter((key) => /Tab|Bracket|Backslash/.test(key))).toEqual([]);
    expect(h.errors).toEqual([]);
    await h.page.close();
  });
}

test("1回の打鍵で、文書へ送る書き換えは1つだけ", async () => {
  const text = "- 一\n- 二\n- 三";
  const h = await openNote(text);
  await h.view.evaluate(() => {
    const page = window as unknown as Page;
    page.HARNESS.edits = 0;
    window.addEventListener("message", (event) => {
      if (event.data?.type === "editApplied") page.HARNESS.edits = (page.HARNESS.edits ?? 0) + 1;
    });
  });
  await select(h, text.indexOf("二"), text.length);
  await h.page.keyboard.press("Tab");
  expect(await h.doc()).toBe("- 一\n  - 二\n  - 三");
  expect(await h.view.evaluate(() => (window as unknown as Page).HARNESS.edits)).toBe(1);
  // 選んだままなので、続けて戻せる
  await h.page.keyboard.press("Shift+Tab");
  expect(await h.doc()).toBe(text);
  await h.page.close();
});

test("行ごと選んだ範囲（次の行の頭まで）で続けて押しても、次の項目を巻き込まない", async () => {
  const text = "- 一\n- 二\n- 三\n- 四";
  const h = await openNote(text);
  await select(h, text.indexOf("- 二"), text.indexOf("- 四"));
  await h.page.keyboard.press("Tab");
  expect(await h.doc()).toBe("- 一\n  - 二\n  - 三\n- 四");
  await h.page.keyboard.press("Shift+Tab");
  expect(await h.doc()).toBe(text);
  await h.page.close();
});

test("項目の無い行では、今までの動きのまま（打鍵を止めない・本文は変わらない）", async () => {
  const text = "字の行\n\n- 一\n- 二";
  const h = await openNote(text);
  await select(h, 1);
  await h.page.keyboard.press("ControlOrMeta+]");
  await h.page.keyboard.press("ControlOrMeta+[");
  await h.page.keyboard.press("Tab");
  expect(await windowKeys(h)).toEqual(expect.arrayContaining(["C-BracketRight", "C-BracketLeft", "Tab"]));
  expect(await h.doc()).toBe(text);
  await h.page.close();
});

test("変換の途中では何もしない", async () => {
  const text = "- 一\n- 二";
  const h = await openNote(text);
  await select(h, text.length);
  await h.cdp.send("Input.imeSetComposition", { text: "さん", selectionStart: 2, selectionEnd: 2 });
  await h.page.waitForTimeout(80);
  await h.page.keyboard.press("ControlOrMeta+]");
  await h.cdp.send("Input.insertText", { text: "三" });
  await h.page.waitForTimeout(150);
  expect(await h.doc()).toBe("- 一\n- 二三");
  await h.page.keyboard.press("ControlOrMeta+]");
  expect(await h.doc()).toBe("- 一\n  - 二三");
  await h.page.close();
});

test("設定「キーの優先」が VS Code なら Ctrl+] は渡し、Tab は効く", async () => {
  const text = "- 一\n- 二";
  const h = await openNote(text);
  await h.view.evaluate((t) => (window as unknown as Page).HARNESS_UPDATE(t, { noteLike: true, noteKeyPriority: "vscode" }), text);
  await select(h, text.length);
  await h.page.keyboard.press("ControlOrMeta+]");
  expect(await h.doc()).toBe(text);
  expect(await windowKeys(h)).toContain("C-BracketRight");
  await h.page.keyboard.press("Tab");
  expect(await h.doc()).toBe("- 一\n  - 二");
  await h.page.close();
});

test("下げた項目の Enter・Shift+Enter は、同じ段の次の項目・続きの行になる", async () => {
  const h = await openNote("- 一\n- 二");
  await select(h, 7);
  await h.page.keyboard.press("Tab");
  await h.page.keyboard.press("Enter");
  await h.page.keyboard.press("b");
  await h.page.keyboard.press("Shift+Enter");
  await h.page.keyboard.press("c");
  expect(await h.doc()).toBe("- 一\n  - 二\n  - b\n    c");
  expect(h.errors).toEqual([]);
  await h.page.close();
});
