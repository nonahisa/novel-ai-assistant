/**
 * 続くダッシュ「――」の字の間を詰めて線を重ね、行の長さは変えない
 * （作者の答え 2026-12-06「字の間を詰めて直す」。設計書6.34.5）。
 *
 * Mac の標準の書体（ヒラギノ角ゴ ProN など）は、「――」の字の境目ごとに
 * 字送りの約6〜13%の切れ目が出た（Windows のメイリオでは繋がっている）。
 * 原稿エディターは、2本以上続くダッシュの印（span.dash）の中の字送りを詰め、
 * 詰めた分を印の末尾の余白で返す。
 *
 * 見張ること（横書きと縦書きの両方）：
 * 1. 印の中の隣り合うダッシュは、字送りが1字ぶんより詰まっている（＝字の箱が重なる）
 * 2. 印のあとの字の位置は、詰めを外したとき（直す前の組み方）と同じ（行の長さが変わらない）
 * 3. 1本だけのダッシュには何も付けない
 * 4. 印の中でダッシュを打ち足すと、余白が本数どおりに付け直され、後ろの字は動かない。ファイルの字はそのまま
 *
 * 環境変数 `NOVELAI_DASH_LOOK_DIR` があれば、詰める前と後の「――」の拡大写真（3倍）をそこへ残す。
 * 「詰める前」は、印から詰めの指定（style）を外した組み方——直す前の版と同じ見た目になる
 * （直す前との違いは、この指定と、それが読む CSS の変数だけ）。
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { readFileWhenPresent, saveAndSettle } from "./support/fileSettle";
import { openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { turnVertical, VERTICAL_LAUNCH } from "./support/verticalFace";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_ダッシュ.md";
/** 和文のダッシュ（U+2015）。ソースに直に書くと U+2014 と見分けがつかないので符号から作る */
const BAR = String.fromCodePoint(0x2015);
const TWO = "主従の悪だくみが始まった" + BAR.repeat(2) + "と思った。";
const FOUR = "そして" + BAR.repeat(4) + "静かになった。";
const ONE = "ひとつ" + BAR + "だけ。";

interface DashFacts {
  /** 印ごと：中の字の本数・字送り（隣の字の頭どうしの差）・字の大きさ・印のあとの字の頭 */
  runs: { text: string; steps: number[]; fontSize: number; nextStart: number | null; padding: string; spacing: string }[];
}

/** 印（span.dash）の中の字と、印のあとの字の位置を測る（縦書きは上から下へ） */
async function measureDashes(frame: Frame): Promise<DashFacts> {
  return frame.evaluate(() => {
    const vertical = document.body.classList.contains("vertical");
    const head = (rect: DOMRect): number => (vertical ? rect.top : rect.left);
    const charRect = (node: Node, i: number): DOMRect => {
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      return range.getBoundingClientRect();
    };
    const runs = [];
    for (const span of Array.from(document.querySelectorAll("#compose span.dash")) as HTMLElement[]) {
      const node = span.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE) continue;
      const text = node.nodeValue ?? "";
      const heads: number[] = [];
      for (let i = 0; i < text.length; i++) heads.push(head(charRect(node, i)));
      const steps: number[] = [];
      for (let i = 1; i < heads.length; i++) steps.push(heads[i] - heads[i - 1]);
      // 印のすぐあとの字（同じ段落の次のテキスト）
      let nextStart: number | null = null;
      const after = span.nextSibling;
      if (after && after.nodeType === Node.TEXT_NODE && (after.nodeValue ?? "").length > 0) {
        nextStart = head(charRect(after, 0));
      }
      runs.push({
        text,
        steps,
        fontSize: parseFloat(getComputedStyle(span).fontSize),
        nextStart,
        padding: span.style.getPropertyValue("padding-inline-end"),
        spacing: span.style.getPropertyValue("letter-spacing"),
      });
    }
    return { runs };
  });
}

/** 印から詰めの指定を外す／戻す（直す前の組み方と比べるため。CSSOM なので CSP に掛からない） */
async function setDashFit(frame: Frame, on: boolean): Promise<void> {
  await frame.evaluate((enable) => {
    const w = window as unknown as { __dashSaved?: [string, string][] };
    const spans = Array.from(document.querySelectorAll("#compose span.dash")) as HTMLElement[];
    if (!enable) {
      w.__dashSaved = spans.map((span) => [
        span.style.getPropertyValue("letter-spacing"),
        span.style.getPropertyValue("padding-inline-end"),
      ]);
      for (const span of spans) {
        span.style.removeProperty("letter-spacing");
        span.style.removeProperty("padding-inline-end");
      }
    } else {
      const saved = w.__dashSaved ?? [];
      spans.forEach((span, i) => {
        const [spacing, padding] = saved[i] ?? ["", ""];
        if (spacing) span.style.setProperty("letter-spacing", spacing);
        if (padding) span.style.setProperty("padding-inline-end", padding);
      });
    }
    // 組み直しを済ませてから測る
    void document.body.offsetWidth;
  }, on);
}

/**
 * 3倍の拡大写真（印ごと。前後の字を少し含める）。置き場が無ければ撮らない。
 *
 * 原稿エディターは VS Code の WebView（別プロセスの iframe）の中なので、本体の窓の倍率を
 * 替えても中は1倍のまま描かれた。そこで**撮るあいだだけ、その段落を transform で3倍にする**
 * （transform は組み方を動かさず、字は拡大した大きさで描き直される）。撮ったら外す。
 */
async function saveLook(page: Page, frame: Frame, name: string): Promise<void> {
  const dir = process.env.NOVELAI_DASH_LOOK_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const spans = frame.locator("#compose span.dash");
  const count = await spans.count();
  for (let i = 0; i < count; i++) {
    const fontSize = await spans.nth(i).evaluate((span) => {
      const line = span.closest("#compose > *") as HTMLElement | null;
      if (!line) return 0;
      const lineRect = line.getBoundingClientRect();
      const rect = span.getBoundingClientRect();
      line.style.transformOrigin =
        `${rect.left + rect.width / 2 - lineRect.left}px ${rect.top + rect.height / 2 - lineRect.top}px`;
      line.style.transform = "scale(3)";
      return parseFloat(getComputedStyle(span).fontSize);
    });
    try {
      await page.waitForTimeout(300);
      const box = await spans.nth(i).boundingBox();
      if (!box || fontSize === 0) continue;
      const margin = fontSize * 3 * 2;
      const viewport = page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
      const x = Math.max(0, box.x - margin);
      const y = Math.max(0, box.y - margin);
      await page.screenshot({
        path: path.join(dir, `${name}_${i + 1}つ目.png`),
        clip: {
          x,
          y,
          width: Math.min(viewport.width - x, box.width + margin * 2),
          height: Math.min(viewport.height - y, box.height + margin * 2),
        },
      });
    } finally {
      await spans.nth(i).evaluate((span) => {
        const line = span.closest("#compose > *") as HTMLElement | null;
        line?.style.removeProperty("transform");
        line?.style.removeProperty("transform-origin");
      });
    }
  }
}

for (const vertical of [false, true]) {
  const face = vertical ? "縦書き" : "横書き";

  test(`${face}：続くダッシュは字の間を詰めて重なり、後ろの字の位置は変わらない`, async () => {
    await withVsCode(
      `ダッシュの詰め（${face}）`,
      [{ name: EPISODE, text: `${TWO}\n${FOUR}\n${ONE}\n` }],
      async (session) => {
        let frame = await openEpisode(session.page, EPISODE, "静かになった");
        if (vertical) frame = await turnVertical(session, "静かになった");
        const tag = vertical ? "縦" : "横";

        const fitted = await measureDashes(frame);
        await saveLook(session.page, frame, `後_${tag}`);
        await setDashFit(frame, false);
        const plain = await measureDashes(frame);
        await saveLook(session.page, frame, `前_${tag}`);
        await setDashFit(frame, true);

        const detail = JSON.stringify({ fitted, plain });
        expect(fitted.runs.map((run) => run.text.length), detail).toEqual([2, 4, 1]);
        for (const [index, run] of fitted.runs.entries()) {
          const before = plain.runs[index];
          if (run.text.length === 1) {
            // 1本は境目が無いので詰めない
            expect(run.padding + run.spacing, detail).toBe("");
            continue;
          }
          // 1. 字送りが1字ぶんより詰まっている（ダッシュの線は字の幅いっぱいなので、詰めた分だけ重なる）
          for (const step of run.steps) {
            expect(step, `字送りが詰まっていません ${detail}`).toBeLessThanOrEqual(run.fontSize * 0.95);
          }
          // 詰める前は1字ぶん（直す前の組み方。比べの前提）
          for (const step of before.steps) {
            expect(Math.abs(step - before.fontSize), `詰める前の字送りが1字ぶんでありません ${detail}`).toBeLessThan(1);
          }
          // 2. 印のあとの字の位置は、詰める前と同じ
          expect(run.nextStart, detail).not.toBeNull();
          expect(Math.abs((run.nextStart ?? 0) - (before.nextStart ?? 0)), `後ろの字がずれました ${detail}`).toBeLessThan(0.6);
        }

        // 4. 印の中でダッシュを打ち足す（2本→3本）。余白が付け直され、後ろの字は動かない
        // 印の中は1つのテキストなので、最初のダッシュ1本の直後（＝2本の印の真ん中）へ置く
        await placeCaretAfter(frame, BAR);
        await session.page.keyboard.insertText(BAR);
        await waitUntil(
          async () => (await measureDashes(frame)).runs.some((run) => run.text === BAR.repeat(3)),
          "打ち足したダッシュが印の中に入り、3本の印になる",
          10_000
        );
        const grown = await measureDashes(frame);
        const three = grown.runs.find((run) => run.text === BAR.repeat(3));
        expect(three?.padding, JSON.stringify(grown)).toContain("3 *");
        await setDashFit(frame, false);
        const grownPlain = await measureDashes(frame);
        await setDashFit(frame, true);
        const threePlain = grownPlain.runs.find((run) => run.text === BAR.repeat(3));
        expect(
          Math.abs((three?.nextStart ?? 0) - (threePlain?.nextStart ?? 0)),
          `打ち足したあと後ろの字がずれました ${JSON.stringify({ grown, grownPlain })}`
        ).toBeLessThan(0.6);

        // 字はそのまま本文へ戻る（詰めは見た目だけ）
        const file = path.join(session.manuscriptFolder, EPISODE);
        await saveAndSettle(session.page, file, EPISODE);
        const saved = (await readFileWhenPresent(file)).replace(/\r\n/g, "\n");
        expect(saved).toBe(`${TWO.replace(BAR.repeat(2), BAR.repeat(3))}\n${FOUR}\n${ONE}\n`);
      },
      VERTICAL_LAUNCH
    );
  });
}
