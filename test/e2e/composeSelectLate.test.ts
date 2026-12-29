/**
 * 傍点を付けた直後に打つ字が、遅れて届く知らせと重なっても残る（2026-12-27。設計書6.25.9）。
 *
 * 傍点を付けると、拡張機能から「変わった本文」と「付けた語を選び直す」の2つが別々に届く。
 * 遅い機械では、作者が語の真ん中を押したあと・打ったあとに片方が届きうる。**わざと重ねて**、
 * 作者が置いたカーソルと打った字が勝つことを見る。知らせは本物と同じ形で画面へ流す
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { screenTextHash } from "../../src/core/screenEditRebase";
import { ADD_EMPHASIS_PRESS } from "./support/keys";
import { composeText, openEpisode, placeCaretAfter, selectText } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const NAME = "001_はじまり.md";
const BEFORE = "前の字と今日と後ろの字。\n";
const WITH = "前の字と{{今日}}と後ろの字。\n";
const TYPED = "前の字と{{今あ日}}と後ろの字。\n";

type Kept = Window & { __update?: Record<string, unknown>; __selects?: number };

/** 拡張機能から届いた最後の本文の便を控える（同じ形で、もう一度流すため） */
async function keepMessages(frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const kept = window as Kept;
    kept.__selects = 0;
    window.addEventListener("message", (event) => {
      const data = event.data as Record<string, unknown>;
      if (data.type === "update") kept.__update = data;
      if (data.type === "select") kept.__selects = (kept.__selects ?? 0) + 1;
    });
  });
}

async function lateSelect(frame: Frame): Promise<void> {
  const message = { type: "select", start: 4, end: 10, forText: screenTextHash(WITH) };
  await frame.evaluate((data) => void window.dispatchEvent(new MessageEvent("message", { data })), message);
}

async function lateUpdate(frame: Frame, text: string): Promise<void> {
  await frame.evaluate((next) => {
    const data = { ...(window as Kept).__update, text: next };
    window.dispatchEvent(new MessageEvent("message", { data }));
  }, text);
}

async function withFreshEmphasis(name: string, run: (session: E2ESession, frame: Frame) => Promise<void>): Promise<void> {
  await withVsCode(name, [{ name: NAME, text: BEFORE }], async (session) => {
    const frame = await openEpisode(session.page, NAME, "後ろの字");
    await keepMessages(frame);
    await selectText(frame, "今日");
    await session.page.keyboard.press(ADD_EMPHASIS_PRESS);
    await waitUntil(
      async () =>
        (await frame.locator("#compose .emphasis").count()) === 1 &&
        (await frame.evaluate(() => (window as Kept).__selects ?? 0)) > 0,
      "傍点が付き、選び直しも届く"
    );
    await run(session, frame);
  });
}

async function pressMiddle(frame: Frame): Promise<void> {
  const emphasis = frame.locator("#compose .emphasis");
  const box = await emphasis.boundingBox();
  if (!box) throw new Error("傍点の語が見えません");
  await emphasis.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await waitUntil(async () => frame.evaluate(() => window.getSelection()?.isCollapsed ?? false), "押した所にカーソルが置かれる");
}

async function expectTyped(session: E2ESession, frame: Frame): Promise<void> {
  await waitUntil(async () => (await composeText(frame)).includes("今あ日"), "打った字が語の中に出る", 8_000).catch(
    async (error: unknown) => {
      const order = await frame.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);
      throw new Error(`${String(error)}（画面：${JSON.stringify(await composeText(frame))}／出来事：${order.join(" | ")}）`);
    }
  );
  const file = path.join(session.manuscriptFolder, NAME);
  const text = async () => (await readFile(file, "utf8")).replace(/\r\n/g, "\n");
  await waitUntil(
    async () => {
      await session.page.keyboard.press("ControlOrMeta+KeyS");
      return (await text()) === TYPED;
    },
    "打った字がファイルに入る",
    15_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（ファイル：${JSON.stringify(await text())}）`);
  });
  expect(await composeText(frame)).toContain("今あ日");
}

test("語の真ん中を押したあとに選び直しが届いても、押した所に入る（語が打った字に置き換わらない）", async () => {
  await withFreshEmphasis("選び直しが押したあとに届く", async (session, frame) => {
    await pressMiddle(frame);
    await lateSelect(frame);
    await session.page.keyboard.insertText("あ");
    await expectTyped(session, frame);
  });
});

test("語の真ん中を押したあとに同じ本文で組み直しても、押した所に入る", async () => {
  await withFreshEmphasis("押したあとに組み直す", async (session, frame) => {
    await pressMiddle(frame);
    // 1度ほかの本文へ組み直し、元へ戻す（どちらも「打つ前」に届いた形）
    await lateUpdate(frame, `${WITH}別の行\n`);
    await lateUpdate(frame, WITH);
    await session.page.keyboard.insertText("あ");
    await expectTyped(session, frame);
  });
});

test("語のすぐ手前にカーソルがあるときに組み直しても、打った字は語の手前に入る（行の頭へ行かない）", async () => {
  await withFreshEmphasis("語の手前で組み直す", async (session, frame) => {
    await placeCaretAfter(frame, "前の字と");
    await lateUpdate(frame, `${WITH}別の行\n`);
    await lateUpdate(frame, WITH);
    await session.page.keyboard.insertText("あ");
    await waitUntil(async () => (await composeText(frame)).includes("前の字とあ今日"), "打った字が語の手前に出る", 8_000).catch(
      async (error: unknown) => {
        throw new Error(`${String(error)}（画面：${JSON.stringify(await composeText(frame))}）`);
      }
    );
  });
});

test("前の選択が残ったまま押し終えた直後に打っても、押した所に入る（語が置き換わらない）", async () => {
  await withFreshEmphasis("押した直後に打つ", async (session, frame) => {
    const box = await frame.locator("#compose .emphasis").boundingBox();
    if (!box) throw new Error("傍点の語が見えません");
    // 押す・離す・打つの間に、ほかの待ちを挟まない
    await frame.evaluate(() => {
      const kept = window as unknown as { __order: string[] };
      kept.__order = [];
      const t0 = performance.now();
      const say = (what: string) => {
        const at = window.getSelection();
        const open = document.querySelector("#compose .emphasis")?.getAttribute("contenteditable");
        kept.__order.push(`${Math.round(performance.now() - t0)} ${what} ${at?.anchorNode?.nodeName}「${(at?.anchorNode?.textContent ?? "").slice(0, 6)}」@${at?.anchorOffset}-${at?.focusOffset} 開=${open} 焦点=${document.activeElement?.id}`);
      };
      for (const kind of ["mousedown", "mouseup", "click", "beforeinput", "input", "selectionchange", "textInput", "focusout"]) {
        document.addEventListener(kind, () => say(kind), true);
      }
    });
    await session.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await session.page.mouse.down();
    await session.page.mouse.up();
    await session.page.keyboard.insertText("あ");
    await expectTyped(session, frame);
  });
});

test("打った直後に、打つ前の本文と選び直しが遅れて届いても、打った字は残る", async () => {
  await withFreshEmphasis("打ったあとに古い便が届く", async (session, frame) => {
    await pressMiddle(frame);
    await session.page.keyboard.insertText("あ");
    await lateUpdate(frame, WITH);
    await lateSelect(frame);
    await expectTyped(session, frame);
  });
});
