/**
 * 縦書き⇔横書きを切り替えても、見ていた字の所を見せる（画面の自動テスト。設計書6.25.2・6.113。
 * view-anchor。モバイル版で同じ直しを入れたときの作者の頼み、2026-11-30）。
 *
 * 何を見張るか：
 * - **右傍線（設定「変換中の線」が右）** のとき。縦書きは右傍線の入力欄（#rline）、横書きは
 *   組んで書く面。押した瞬間に、カーソルの字が見えていればカーソルの字、見えていなければ
 *   見えていた頭の字を控え、切り替えたあとその字が欄に見えている
 *   - カーソルを話の頭に置いたまま後ろを読んでいて切り替える → 読んでいた字が見え、カーソルは頭のまま
 *   - カーソルが見えているときに切り替える → カーソルの字が見え、カーソルの場所が同じ
 *   縦→横・横→縦の両方
 * - **変換中に切り替えたとき**（左傍線＝既定）。作者の決め（モバイル版、2026-11-30）：その場で
 *   確定して切り替え、確定した字はカーソルの所へ1度だけ入り、カーソルはそのうしろ（範囲は残らない）。
 *   変換中の字は CDP の `Input.imeSetComposition` で作る（日本語入力の本物の変換ではない）
 *
 * **作者の原稿は使わない。AI は呼ばない。**
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CDPSession, Frame } from "playwright-core";
import { expect, test } from "vitest";
import { caretPosition, composeText, openEpisode, openToolTray, placeCaretAfter, placeCaretBefore } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_向きの切り替え.md";
const HEAD = "話の頭の一行目。";
const READ = "【読んでいた所】雨の駅に着いた。";
/** 縦書きでも横書きでも、窓に収まらない長さにする（短い行をたくさん積む） */
const LINES = [
  `　${HEAD}`,
  ...Array.from({ length: 44 }, (_, index) => `　${index + 2}行目、濡れた舗道に足音が返る。`),
  `　${READ}`,
  ...Array.from({ length: 44 }, (_, index) => `　${index + 47}行目、駅前の喫茶店は灯りを落としていた。`),
];
const TEXT = `${LINES.join("\n")}\n`;

const RIGHT = { settings: { "novelai.compositionLine": "right", "novelai.manuscriptEditor.vertical": false } };

async function readEpisode(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8").catch(() => "")).replace(/\r\n/g, "\n");
}

/** いまの面の様子（待ちで落ちたときに添える） */
async function faceState(frame: Frame): Promise<string> {
  return frame
    .evaluate(() => {
      const rline = document.getElementById("rline");
      const compose = document.getElementById("compose");
      return JSON.stringify({
        body: document.body.className,
        active: document.activeElement?.id ?? "",
        rlineScroll: rline ? [rline.scrollLeft, rline.scrollTop] : null,
        composeScroll: compose ? [compose.scrollLeft, compose.scrollTop] : null,
      });
    })
    .catch((error: unknown) => `（読めない：${String(error)}）`);
}

async function rlineShown(frame: Frame): Promise<boolean> {
  return frame.evaluate(() => {
    const el = document.getElementById("rline");
    return document.body.classList.contains("rline") && !!el && getComputedStyle(el).display !== "none";
  });
}

async function composeShown(frame: Frame): Promise<boolean> {
  return frame.evaluate(() => {
    const el = document.getElementById("compose");
    return document.body.classList.contains("compose") && !!el && getComputedStyle(el).display !== "none";
  });
}

/** 右傍線の入力欄で、needle の頭の字の位置（欄の字の通し番号） */
async function rlineIndexOf(frame: Frame, needle: string): Promise<number> {
  return frame.evaluate((text) => {
    const rline = document.getElementById("rline");
    const spans = Array.from(rline?.querySelectorAll("[data-i]") ?? []) as HTMLElement[];
    const joined = spans.map((span) => span.textContent ?? "").join("");
    const at = joined.indexOf(text);
    if (at < 0) return -1;
    // 縦中横（「12行目」の 12）は2字で1つの span なので、span の番号と字の位置は一致しない。位置で引く
    const hit = spans.find((span) => {
      const start = Number(span.dataset.i);
      return at >= start && at < start + Number(span.dataset.n ?? "1");
    });
    return Number(hit?.dataset.i ?? -1);
  }, needle);
}

/** 右傍線の入力欄のカーソルの位置（描いた印の次の字の番号。末なら本文の長さ） */
async function rlineCaret(frame: Frame): Promise<number> {
  return frame.evaluate(() => {
    const rline = document.getElementById("rline");
    const caret = rline?.querySelector(".rl-caret");
    if (!caret) return -1;
    const next = caret.nextElementSibling as HTMLElement | null;
    if (next && next.dataset.i !== undefined) return Number(next.dataset.i);
    const spans = Array.from(rline?.querySelectorAll("[data-i]") ?? []) as HTMLElement[];
    return spans.reduce((sum, span) => sum + (span.textContent ?? "").length, 0);
  });
}

/** 右傍線の入力欄で、needle の頭の字が欄の見える所にあるか */
async function rlineCharVisible(frame: Frame, needle: string): Promise<boolean> {
  const at = await rlineIndexOf(frame, needle);
  if (at < 0) return false;
  return frame.evaluate((index) => {
    const rline = document.getElementById("rline");
    const span = rline?.querySelector(`[data-i="${index}"]`);
    if (!rline || !span) return false;
    const box = rline.getBoundingClientRect();
    const rect = span.getBoundingClientRect();
    return rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
  }, at);
}

/** 組んで書く面で、needle の頭の字が面の見える所にあるか */
async function composeCharVisible(frame: Frame, needle: string): Promise<boolean> {
  return frame.evaluate((text) => {
    const compose = document.getElementById("compose");
    if (!compose) return false;
    const walker = document.createTreeWalker(compose, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const rect = range.getBoundingClientRect();
      const box = compose.getBoundingClientRect();
      return rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
    }
    return false;
  }, needle);
}

/** 右傍線の入力欄（縦書き）を、needle の列が欄の頭（右端）に来るまで転がす。カーソルは動かさない */
async function scrollRlineTo(frame: Frame, needle: string): Promise<void> {
  const at = await rlineIndexOf(frame, needle);
  if (at < 0) throw new Error(`右傍線の入力欄に「${needle}」がありません`);
  await frame.evaluate((index) => {
    const rline = document.getElementById("rline")!;
    const span = rline.querySelector(`[data-i="${index}"]`)!;
    rline.scrollLeft += span.getBoundingClientRect().right - rline.getBoundingClientRect().right + 30;
  }, at);
}

/** 組んで書く面（横書き）を、needle の行が面の頭に来るまで転がす。カーソルは動かさない */
async function scrollComposeTo(frame: Frame, needle: string): Promise<void> {
  const ok = await frame.evaluate((text) => {
    const compose = document.getElementById("compose");
    if (!compose) return false;
    const walker = document.createTreeWalker(compose, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      compose.scrollTop += range.getBoundingClientRect().top - compose.getBoundingClientRect().top - 30;
      return true;
    }
    return false;
  }, needle);
  if (!ok) throw new Error(`組んで書く面に「${needle}」がありません`);
}

/** 右傍線の入力欄で、needle の頭の字の前を押してカーソルを置く（焦点も欄へ） */
async function clickRlineBefore(frame: Frame, needle: string): Promise<void> {
  const at = await rlineIndexOf(frame, needle);
  if (at < 0) throw new Error(`右傍線の入力欄に「${needle}」がありません`);
  // 字の上の端の少し内側（字の前半を押すと、カーソルはその字の前に置かれる）
  await frame.locator(`#rline [data-i="${at}"]`).click({ position: { x: 5, y: 2 } });
  await waitUntil(async () => (await rlineCaret(frame)) === at, "右傍線の入力欄で、押した字の前にカーソルが来る", 5_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（カーソル：${await rlineCaret(frame)}／望み：${at}）`);
    }
  );
}

/** ［横書きにする］／［縦書きにする］を押す（段はあらかじめ開いておく。段を開く押下が焦点を奪うため） */
async function pressDir(frame: Frame): Promise<void> {
  await frame.locator("#dir").click();
}

/** 右傍線で、横書きの入口から縦書き（右傍線の入力欄）にする */
async function toRline(frame: Frame): Promise<void> {
  await openToolTray(frame, "view");
  await pressDir(frame);
  await waitUntil(async () => rlineShown(frame), "縦書きにすると右傍線の入力欄が出る").catch(async (error: unknown) => {
    throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
  });
}

/** 本文の頭から見た、行の字と行の中の何字目（組んで書く面の caretPosition と比べる形） */
function lineAndColumn(offset: number): { line: string; column: number } {
  let rest = offset;
  for (const line of TEXT.split("\n")) {
    if (rest <= line.length) return { line, column: rest };
    rest -= line.length + 1;
  }
  return { line: "", column: -1 };
}

function offsetOf(needle: string): number {
  return TEXT.indexOf(needle);
}

test("右傍線・縦→横：カーソルを話の頭に置いたまま後ろを読んでいて横書きにすると、読んでいた字が見え、カーソルは頭のまま", async () => {
  await withVsCode(
    "向きの切り替え・右傍線・縦→横・読んでいた所",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await openEpisode(session.page, EPISODE, HEAD);
      await toRline(frame);
      await clickRlineBefore(frame, HEAD);
      await scrollRlineTo(frame, READ);
      expect(await rlineCharVisible(frame, READ), `読んでいた字が欄に見えている：${await faceState(frame)}`).toBe(true);
      expect(await rlineCharVisible(frame, HEAD), "話の頭（カーソル）は見えていない").toBe(false);

      await pressDir(frame);
      await waitUntil(async () => composeShown(frame), "横書きにすると組んで書く面へ戻る").catch(async (error: unknown) => {
        throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
      });
      await waitUntil(async () => composeCharVisible(frame, READ), "横書きにしたあと、読んでいた字が見えている", 5_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
        }
      );
      const caret = await caretPosition(frame);
      expect(caret, "カーソルが組んで書く面にある").toBeDefined();
      expect({ line: caret!.lineText, column: caret!.column }, "カーソルは話の頭のまま").toEqual({
        line: `　${HEAD}`,
        column: 1,
      });
      expect(await frame.evaluate(() => document.activeElement?.id ?? ""), "焦点は組んで書く面").toBe("compose");
      expect(await readEpisode(session), "本文は変わらない").toBe(TEXT);
    },
    RIGHT
  );
}, 180_000);

test("右傍線・縦→横：カーソルが見えているとき横書きにすると、カーソルの字が見え、カーソルの場所が同じ", async () => {
  await withVsCode(
    "向きの切り替え・右傍線・縦→横・カーソル",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await openEpisode(session.page, EPISODE, HEAD);
      await toRline(frame);
      await scrollRlineTo(frame, READ);
      await clickRlineBefore(frame, READ);
      expect(await rlineCharVisible(frame, READ), `カーソルの字が欄に見えている：${await faceState(frame)}`).toBe(true);

      await pressDir(frame);
      await waitUntil(async () => composeShown(frame), "横書きにすると組んで書く面へ戻る").catch(async (error: unknown) => {
        throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
      });
      await waitUntil(async () => composeCharVisible(frame, READ), "横書きにしたあと、カーソルの字が見えている", 5_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
        }
      );
      const caret = await caretPosition(frame);
      const want = lineAndColumn(offsetOf(READ));
      expect({ line: caret?.lineText, column: caret?.column }, "カーソルの場所が同じ").toEqual(want);
      expect(await frame.evaluate(() => window.getSelection()?.isCollapsed ?? false), "範囲は選ばれていない").toBe(true);
      expect(await frame.evaluate(() => document.activeElement?.id ?? ""), "焦点は組んで書く面").toBe("compose");
    },
    RIGHT
  );
}, 180_000);

test("右傍線・横→縦：カーソルを話の頭に置いたまま後ろを読んでいて縦書きにすると、読んでいた字が欄に見え、カーソルは頭のまま", async () => {
  await withVsCode(
    "向きの切り替え・右傍線・横→縦・読んでいた所",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await openEpisode(session.page, EPISODE, HEAD);
      await openToolTray(frame, "view");
      await placeCaretBefore(frame, HEAD);
      await scrollComposeTo(frame, READ);
      expect(await composeCharVisible(frame, READ), `読んでいた字が見えている：${await faceState(frame)}`).toBe(true);
      expect(await composeCharVisible(frame, HEAD), "話の頭（カーソル）は見えていない").toBe(false);

      await pressDir(frame);
      await waitUntil(async () => rlineShown(frame), "縦書きにすると右傍線の入力欄が出る").catch(async (error: unknown) => {
        throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
      });
      await waitUntil(async () => rlineCharVisible(frame, READ), "縦書きにしたあと、読んでいた字が欄に見えている", 5_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
        }
      );
      expect(await rlineCaret(frame), "カーソルは話の頭のまま").toBe(offsetOf(HEAD));
      expect(await frame.evaluate(() => document.activeElement?.id ?? ""), "焦点は右傍線の入力欄").toBe("rline");
      expect(await readEpisode(session), "本文は変わらない").toBe(TEXT);
    },
    RIGHT
  );
}, 180_000);

test("右傍線・横→縦：カーソルが見えているとき縦書きにすると、カーソルの字が欄に見え、カーソルの場所が同じ", async () => {
  await withVsCode(
    "向きの切り替え・右傍線・横→縦・カーソル",
    [{ name: EPISODE, text: TEXT }],
    async (session) => {
      const frame = await openEpisode(session.page, EPISODE, HEAD);
      await openToolTray(frame, "view");
      await scrollComposeTo(frame, READ);
      await placeCaretBefore(frame, READ);
      expect(await composeCharVisible(frame, READ), `カーソルの字が見えている：${await faceState(frame)}`).toBe(true);

      await pressDir(frame);
      await waitUntil(async () => rlineShown(frame), "縦書きにすると右傍線の入力欄が出る").catch(async (error: unknown) => {
        throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
      });
      await waitUntil(async () => rlineCharVisible(frame, READ), "縦書きにしたあと、カーソルの字が欄に見えている", 5_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
        }
      );
      expect(await rlineCaret(frame), "カーソルの場所が同じ").toBe(offsetOf(READ));
      expect(await frame.evaluate(() => document.activeElement?.id ?? ""), "焦点は右傍線の入力欄").toBe("rline");
    },
    RIGHT
  );
}, 180_000);

/* ── 変換中に切り替える（左傍線＝既定） ───────────── */

const READING = "あめ";
const FIXED = "雨音";

/** 変換中の字を出す（注目の文節を範囲で選んだ形。本物の変換で、確定前の選択が範囲になることがある） */
async function startComposition(cdp: CDPSession, selectionStart: number, selectionEnd: number): Promise<void> {
  await cdp.send("Input.imeSetComposition", { text: READING, selectionStart: READING.length, selectionEnd: READING.length });
  await new Promise((resolve) => setTimeout(resolve, 80));
  await cdp.send("Input.imeSetComposition", { text: FIXED, selectionStart, selectionEnd });
  await new Promise((resolve) => setTimeout(resolve, 120));
}

const compositionCases: Array<{ label: string; start: number; end: number }> = [
  { label: "選択が変換中の字の末", start: FIXED.length, end: FIXED.length },
  { label: "注目の文節が範囲で選ばれている", start: 0, end: FIXED.length },
];

for (const { label, start, end } of compositionCases) {
  test(`左傍線・横→縦：変換中（${label}）に縦書きにすると、確定した字が1度だけ入り、カーソルはそのうしろで範囲は残らない`, async () => {
    await withVsCode(`向きの切り替え・変換中・${label}`, [{ name: EPISODE, text: TEXT }], async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, HEAD);
      await openToolTray(frame, "view");
      await placeCaretAfter(frame, READ);
      const cdp = await page.context().newCDPSession(page);
      await startComposition(cdp, start, end);
      await waitUntil(async () => (await composeText(frame)).includes(`${READ}${FIXED}`), "変換中の字が出る", 5_000);

      await pressDir(frame);
      await waitUntil(
        async () => frame.evaluate(() => document.body.classList.contains("vertical")),
        "縦書きになる"
      );
      await page.waitForTimeout(500);
      const shown = await composeText(frame);
      const shownLine = shown.split("\n").find((line) => line.includes(READ));
      expect(shown.split(FIXED).length - 1, `確定した字は1度だけ：${JSON.stringify(shownLine)}`).toBe(1);
      expect(shown, "確定した字はカーソルの所").toContain(`${READ}${FIXED}`);
      const caret = await caretPosition(frame);
      expect(
        { line: caret?.lineText, column: caret?.column },
        "カーソルは確定した字のうしろ"
      ).toEqual({ line: `　${READ}${FIXED}`, column: `　${READ}${FIXED}`.length });
      expect(await frame.evaluate(() => window.getSelection()?.isCollapsed ?? false), "範囲は残らない").toBe(true);

      // 続けて打った字は、確定した字を置き換えずにうしろへ入る
      await page.keyboard.insertText("。");
      await waitUntil(async () => (await composeText(frame)).includes(`${READ}${FIXED}。`), "続けて打った字が確定した字のうしろに入る", 5_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（画面の行：${JSON.stringify((await composeText(frame)).split("\n").find((line) => line.includes(READ)))}）`);
        }
      );
    });
  }, 180_000);
}

/** 右傍線の入力欄に出ている字（カーソルの印の見えない字は除く） */
async function rlineText(frame: Frame): Promise<string> {
  return frame.evaluate(() => (document.getElementById("rline")?.textContent ?? "").replace(/​/g, ""));
}

for (const { label, start, end } of compositionCases) {
  test(`右傍線・縦→横：変換中（${label}）に横書きにすると、確定した字が1度だけ入り、カーソルはそのうしろで範囲は残らない`, async () => {
    await withVsCode(
      `向きの切り替え・右傍線・変換中・${label}`,
      [{ name: EPISODE, text: TEXT }],
      async (session) => {
        const { page } = session;
        const frame = await openEpisode(page, EPISODE, HEAD);
        await toRline(frame);
        await scrollRlineTo(frame, READ);
        await clickRlineBefore(frame, READ);
        const cdp = await page.context().newCDPSession(page);
        await startComposition(cdp, start, end);
        await waitUntil(async () => (await rlineText(frame)).includes(`${FIXED}${READ}`), "右傍線の欄に変換中の字が出る", 5_000).catch(
          async (error: unknown) => {
            throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
          }
        );

        // 欄が受けた変換の合図を記録する（落ちたとき、確定が届いたかを文に添える）
        await frame.evaluate(() => {
          const holder = window as unknown as { __rlTrace?: string[] };
          const trace: string[] = (holder.__rlTrace = []);
          const rline = document.getElementById("rline") as (HTMLElement & { editContext?: EventTarget | null }) | null;
          const context = rline?.editContext;
          for (const name of ["compositionend", "textupdate"]) {
            context?.addEventListener(name, (event) => {
              const update = event as Event & { text?: string; updateRangeStart?: number; updateRangeEnd?: number };
              trace.push(`${name}:${update.text ?? ""}:${update.updateRangeStart ?? ""}-${update.updateRangeEnd ?? ""}`);
            });
          }
          rline?.addEventListener("blur", () => trace.push("blur"));
          document.getElementById("dir")?.addEventListener("mousedown", () => trace.push("mousedown"));
          // 押した処理より先に、打つ面の値に確定した字が入っているかを控える
          window.addEventListener(
            "click",
            () => {
              const write = document.getElementById("write") as HTMLTextAreaElement | null;
              trace.push(`click:打つ面に${write?.value.includes("雨音") ? "あり" : "なし"}:欄に${(rline?.textContent ?? "").includes("雨音") ? "あり" : "なし"}`);
            },
            true
          );
        });
        await pressDir(frame);
        await waitUntil(async () => composeShown(frame), "横書きにすると組んで書く面へ戻る").catch(async (error: unknown) => {
          throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
        });
        await page.waitForTimeout(500);
        const trace = await frame.evaluate(() => (window as unknown as { __rlTrace?: string[] }).__rlTrace ?? []);
        const shown = await composeText(frame);
        const shownLine = shown.split("\n").find((line) => line.includes(READ));
        expect(shown.split(FIXED).length - 1, `確定した字は1度だけ：${JSON.stringify(shownLine)}（欄の合図：${JSON.stringify(trace)}）`).toBe(1);
        expect(shownLine, "確定した字はカーソルの所").toBe(`　${FIXED}${READ}`);
        const caret = await caretPosition(frame);
        expect({ line: caret?.lineText, column: caret?.column }, "カーソルは確定した字のうしろ").toEqual({
          line: `　${FIXED}${READ}`,
          column: `　${FIXED}`.length,
        });
        expect(await frame.evaluate(() => window.getSelection()?.isCollapsed ?? false), "範囲は残らない").toBe(true);

        // 続けて打った字は、確定した字を置き換えずにうしろへ入る
        await page.keyboard.insertText("。");
        await waitUntil(async () => (await composeText(frame)).includes(`${FIXED}。${READ}`), "続けて打った字が確定した字のうしろに入る", 5_000).catch(
          async (error: unknown) => {
            throw new Error(`${String(error)}（画面の行：${JSON.stringify((await composeText(frame)).split("\n").find((line) => line.includes(READ)))}）`);
          }
        );
      },
      RIGHT
    );
  }, 180_000);
}

for (const { label, start, end } of compositionCases) {
  test(`右傍線・横→縦：変換中（${label}）に縦書きにすると、確定した字が1度だけ欄に入り、カーソルはそのうしろ`, async () => {
    await withVsCode(
      `向きの切り替え・右傍線・横→縦・変換中・${label}`,
      [{ name: EPISODE, text: TEXT }],
      async (session) => {
        const { page } = session;
        const frame = await openEpisode(page, EPISODE, HEAD);
        await openToolTray(frame, "view");
        await scrollComposeTo(frame, READ);
        await placeCaretBefore(frame, READ);
        const cdp = await page.context().newCDPSession(page);
        await startComposition(cdp, start, end);
        await waitUntil(async () => (await composeText(frame)).includes(`${FIXED}${READ}`), "変換中の字が出る", 5_000);

        await pressDir(frame);
        await waitUntil(async () => rlineShown(frame), "縦書きにすると右傍線の入力欄が出る").catch(async (error: unknown) => {
          throw new Error(`${String(error)}（面：${await faceState(frame)}）`);
        });
        await page.waitForTimeout(500);
        const shown = await rlineText(frame);
        const shownLine = shown.split("\n").find((line) => line.includes(READ));
        expect(
          shown.split(FIXED).length - 1,
          `確定した字は1度だけ：${JSON.stringify(shownLine)}（欄の字数：${shown.length}／頭：${JSON.stringify(shown.slice(0, 40))}／面：${await faceState(frame)}）`
        ).toBe(1);
        expect(shownLine, "確定した字はカーソルの所").toBe(`　${FIXED}${READ}`);
        expect(await rlineCaret(frame), "カーソルは確定した字のうしろ").toBe(offsetOf(READ) + FIXED.length);

        // 続けて打った字は、確定した字のうしろへ入り、原稿にも1度だけ入る
        await page.keyboard.insertText("。");
        await waitUntil(async () => (await rlineText(frame)).includes(`${FIXED}。${READ}`), "続けて打った字が確定した字のうしろに入る", 5_000).catch(
          async (error: unknown) => {
            throw new Error(`${String(error)}（欄の行：${JSON.stringify((await rlineText(frame)).split("\n").find((line) => line.includes(READ)))}）`);
          }
        );
        await page.waitForTimeout(800);
        await page.keyboard.press("ControlOrMeta+KeyS");
        const want = TEXT.replace(READ, `${FIXED}。${READ}`);
        let saved = "";
        await waitUntil(async () => (saved = await readEpisode(session)) === want, "原稿ファイルに確定した字が1度だけ入る", 15_000).catch(
          (error: unknown) => {
            throw new Error(`${String(error)}（ファイルの行：${JSON.stringify(saved.split("\n").find((line) => line.includes(READ)))}）`);
          }
        );
      },
      RIGHT
    );
  }, 180_000);
}
