/**
 * 続くダッシュ「――」の字の間を詰めて線を重ね、場所も線の長さも変えない
 * （作者の答え 2026-12-06「字の間を詰めて直す」。設計書6.34.5）。
 *
 * Mac の標準の書体（ヒラギノ角ゴ ProN など）は、「――」の字の境目ごとに
 * 字送りの約6〜13%の切れ目が出た（Windows のメイリオでは繋がっている）。
 * 原稿エディターは、2本以上続くダッシュの印（span.dash[data-joined]）を inline-block にして
 * 字送りを詰め、詰めた分を末尾の余白で返し、線を字の進む向きにだけ伸ばして元の長さへ戻す。
 *
 * **詰めるのは Mac だけ**（Windows のメイリオは元から繋がり、詰めると細い線のぼかしが重なって
 * 粒の並びに見えた。2026-12-06 の写真）。この試験はどの OS でも両方の組み方を見られるよう、
 * 試験用の設定 `novelai.manuscriptEditor.tightenDashes` で組み方を強いる（Mac の組み方は true、
 * Mac でない組み方は false）。設定が無ければ OS で決まるので、Mac で流すと「Mac でない組み方」の
 * 件まで詰めた形になり、9. が落ちた（2026-12-08、Mac の E2E 全件）。
 *
 * 見張ること（横書きと縦書きの両方）：
 * 1. 印の中の隣り合うダッシュは、伸ばす前の字送りが1字ぶんより詰まっている（＝線が重なる）
 * 2. 線の長さは元どおり（最初の字の頭から最後の字の終わりまで 本数×1字）
 * 3. 印のあとの字の位置は、詰めを外したとき（直す前の組み方）と同じ
 * 4. 印は前の字と同じ行（列）のまん中にある（縦書きで横へずれない）
 * 5. 1本だけのダッシュには何も付けない
 * 6. 印の中でダッシュを打ち足すと本数が付け直され、線の長さと後ろの字は保たれる
 * 7. 矢印で印を越えて打った字は印の外へ入り、選択は印をまたいで字どおりに取れる。ファイルの字はそのまま
 * 8. 長い続きは途中で折り返さない（inline-block。行末に来たら印ごと次の行へ送られる）
 * 9. Mac でない組み方では印に何も付かず、字送りは1字ぶん・伸ばしも無い（直す前と同じ）
 *
 * 環境変数 `NOVELAI_DASH_LOOK_DIR` があれば、詰める前と後の「――」の拡大写真（3倍）と、
 * 折り返しの段落の写真をそこへ残す。「詰める前」は、印から目印と本数を外した組み方
 * ——直す前の版と同じ見た目になる（直す前との違いは、この2つと、それを読む CSS だけ）。
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { readFileWhenPresent, saveAndSettle } from "./support/fileSettle";
import { caretPosition, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { turnVertical, VERTICAL_LAUNCH } from "./support/verticalFace";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_ダッシュ.md";
/** 和文のダッシュ（U+2015）。ソースに直に書くと U+2014 と見分けがつかないので符号から作る */
const BAR = String.fromCodePoint(0x2015);
const TWO = "主従の悪だくみが始まった" + BAR.repeat(2) + "と思った。";
const FOUR = "そして" + BAR.repeat(4) + "静かになった。";
const ONE = "ひとつ" + BAR + "だけ。";
/** Mac の組み方を強いる（試験用の設定。package.json には載せていない） */
const TIGHT_LAUNCH = {
  ...VERTICAL_LAUNCH,
  settings: { "novelai.manuscriptEditor.tightenDashes": true },
};
/**
 * Mac でない組み方を強いる。設定が無いと OS で決まる（core/markFont.ts の tightenDashesFor）ので、
 * Mac で流しても Windows と同じ組み方を見られるよう、false をはっきり入れる
 */
const PLAIN_LAUNCH = {
  ...VERTICAL_LAUNCH,
  settings: { "novelai.manuscriptEditor.tightenDashes": false },
};
/** 折り返しを見る段落：字数を1つずつずらして続きを並べ、どれかが行末に掛かるようにする */
const WRAP = Array.from({ length: 12 }, (_, i) => "あ".repeat(5 + i) + BAR.repeat(6)).join("") + "おわり。";

interface DashRun {
  text: string;
  joined: boolean;
  count: string;
  /** 伸ばす前の字送り（隣の字の頭どうしの差を、伸ばした倍率で割り戻したもの） */
  steps: number[];
  fontSize: number;
  /** 字の進む向きに伸ばした倍率（伸ばしていなければ 1） */
  scale: number;
  /** 線の長さ：最初の字の頭から、最後の字の頭＋1字×倍率まで */
  inkLength: number;
  nextStart: number | null;
  /** 印の最初の字の中ほどと、前の字の中ほどの、字の進む向きと直角のずれ */
  crossOffset: number | null;
  /** 最初の字と最後の字が同じ行（列）にあるか */
  oneRow: boolean;
}

/** 印（span.dash）の中の字と、印のあとの字の位置を測る（縦書きは上から下へ） */
async function measureDashes(frame: Frame): Promise<{ runs: DashRun[] }> {
  return frame.evaluate(() => {
    const vertical = document.body.classList.contains("vertical");
    const head = (rect: DOMRect): number => (vertical ? rect.top : rect.left);
    const cross = (rect: DOMRect): number => (vertical ? rect.left + rect.width / 2 : rect.top + rect.height / 2);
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
      const fontSize = parseFloat(getComputedStyle(span).fontSize);
      const transform = getComputedStyle(span).transform;
      let scale = 1;
      if (transform && transform !== "none") {
        const m = new DOMMatrixReadOnly(transform);
        scale = vertical ? m.d : m.a;
      }
      const rects: DOMRect[] = [];
      for (let i = 0; i < text.length; i++) rects.push(charRect(node, i));
      const steps: number[] = [];
      for (let i = 1; i < rects.length; i++) steps.push((head(rects[i]) - head(rects[i - 1])) / scale);
      const inkLength =
        rects.length > 0 ? head(rects[rects.length - 1]) + fontSize * scale - head(rects[0]) : 0;
      let nextStart: number | null = null;
      const after = span.nextSibling;
      if (after && after.nodeType === Node.TEXT_NODE && (after.nodeValue ?? "").length > 0) {
        nextStart = head(charRect(after, 0));
      }
      let crossOffset: number | null = null;
      const before = span.previousSibling;
      if (before && before.nodeType === Node.TEXT_NODE && (before.nodeValue ?? "").length > 0 && rects.length > 0) {
        crossOffset = cross(rects[0]) - cross(charRect(before, (before.nodeValue ?? "").length - 1));
      }
      const oneRow =
        rects.length === 0 || Math.abs(cross(rects[0]) - cross(rects[rects.length - 1])) < fontSize / 2;
      runs.push({
        text,
        joined: span.hasAttribute("data-joined"),
        count: span.style.getPropertyValue("--novelai-dash-count"),
        steps,
        fontSize,
        scale,
        inkLength,
        nextStart,
        crossOffset,
        oneRow,
      });
    }
    return { runs };
  });
}

/**
 * いまのカーソル（選択の始まり）が、何行目の何字目か、印（span.dash）の中か。
 * 矢印で印を越える手順が別の行へ入ったとき、どこで外れたかを失敗の文に残すため
 */
async function caretTrace(frame: Frame): Promise<string> {
  const spot = await caretPosition(frame);
  const extra = await frame.evaluate(() => {
    const compose = document.getElementById("compose");
    const selection = window.getSelection();
    if (!compose || !selection || selection.rangeCount === 0) return { line: -1, inDash: false, collapsed: true };
    const range = selection.getRangeAt(0);
    let line: Node | null = range.startContainer;
    while (line && line.parentNode !== compose) line = line.parentNode;
    const start = range.startContainer;
    const element = start.nodeType === Node.ELEMENT_NODE ? (start as Element) : start.parentElement;
    return {
      line: line ? Array.prototype.indexOf.call(compose.children, line) : -1,
      inDash: element ? element.closest("span.dash") !== null : false,
      collapsed: range.collapsed,
    };
  });
  if (!spot) return `（面の外：${JSON.stringify(extra)}）`;
  return `${extra.line + 1}行目の${spot.column}字目${extra.inDash ? "（印の中）" : ""}${
    extra.collapsed ? "" : "（範囲の選択）"
  }「${spot.lineText.slice(Math.max(0, spot.column - 3), spot.column)}|${spot.lineText.slice(spot.column, spot.column + 3)}」`;
}

/** 印から目印と本数を外す／戻す（直す前の組み方と比べるため。CSSOM なので CSP に掛からない） */
async function setDashFit(frame: Frame, on: boolean): Promise<void> {
  await frame.evaluate((enable) => {
    const w = window as unknown as { __dashSaved?: string[] };
    const spans = Array.from(document.querySelectorAll("#compose span.dash")) as HTMLElement[];
    if (!enable) {
      w.__dashSaved = spans.map((span) => span.style.getPropertyValue("--novelai-dash-count"));
      for (const span of spans) {
        span.removeAttribute("data-joined");
        span.style.removeProperty("--novelai-dash-count");
      }
    } else {
      const saved = w.__dashSaved ?? [];
      spans.forEach((span, i) => {
        if (!saved[i]) return;
        span.setAttribute("data-joined", "");
        span.style.setProperty("--novelai-dash-count", saved[i]);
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
async function saveLook(page: Page, frame: Frame, name: string, limit: number): Promise<void> {
  const dir = process.env.NOVELAI_DASH_LOOK_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  const spans = frame.locator("#compose span.dash");
  const count = Math.min(limit, await spans.count());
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

/** 折り返しの段落（4行目）の写真（1倍）。置き場が無ければ撮らない */
async function saveWrapLook(frame: Frame, name: string): Promise<void> {
  const dir = process.env.NOVELAI_DASH_LOOK_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await frame.locator("#compose > *").nth(3).screenshot({ path: path.join(dir, `${name}.png`) });
}

for (const vertical of [false, true]) {
  const face = vertical ? "縦書き" : "横書き";

  test(`${face}（Mac の組み方）：続くダッシュは字の間を詰めて重なり、線の長さと後ろの字の位置は変わらない`, async () => {
    await withVsCode(
      `ダッシュの詰め（${face}）`,
      [{ name: EPISODE, text: `${TWO}\n${FOUR}\n${ONE}\n${WRAP}\n` }],
      async (session) => {
        let frame = await openEpisode(session.page, EPISODE, "おわり");
        if (vertical) frame = await turnVertical(session, "おわり");
        const tag = vertical ? "縦" : "横";

        const fitted = await measureDashes(frame);
        await saveLook(session.page, frame, `後_${tag}`, 3);
        await saveWrapLook(frame, `後_${tag}_折り返し`);
        await setDashFit(frame, false);
        const plain = await measureDashes(frame);
        await saveLook(session.page, frame, `前_${tag}`, 3);
        await saveWrapLook(frame, `前_${tag}_折り返し`);
        await setDashFit(frame, true);

        const detail = JSON.stringify({ fitted: fitted.runs.slice(0, 3), plain: plain.runs.slice(0, 3) });
        expect(fitted.runs.slice(0, 3).map((run) => run.text.length), detail).toEqual([2, 4, 1]);
        for (const [index, run] of fitted.runs.slice(0, 3).entries()) {
          const before = plain.runs[index];
          if (run.text.length === 1) {
            // 5. 1本は境目が無いので詰めない
            expect(run.joined || run.count !== "", detail).toBe(false);
            expect(run.scale, detail).toBe(1);
            continue;
          }
          expect(run.joined, detail).toBe(true);
          expect(run.count, detail).toBe(String(run.text.length));
          // 1. 伸ばす前の字送りが1字ぶんより詰まっている（線は字の幅いっぱいなので、詰めた分だけ重なる）
          for (const step of run.steps) {
            expect(step, `字送りが詰まっていません ${detail}`).toBeLessThanOrEqual(run.fontSize * 0.95);
          }
          // 詰める前は1字ぶん（直す前の組み方。比べの前提）
          for (const step of before.steps) {
            expect(Math.abs(step - before.fontSize), `詰める前の字送りが1字ぶんでありません ${detail}`).toBeLessThan(1);
          }
          // 2. 線の長さは元どおり（本数×1字）
          expect(
            Math.abs(run.inkLength - run.text.length * run.fontSize),
            `線の長さが本数×1字でありません ${detail}`
          ).toBeLessThan(1);
          // 3. 印のあとの字の位置は、詰める前と同じ
          expect(run.nextStart, detail).not.toBeNull();
          expect(Math.abs((run.nextStart ?? 0) - (before.nextStart ?? 0)), `後ろの字がずれました ${detail}`).toBeLessThan(0.6);
          // 4. 印は前の字と同じ行（列）のまん中にある（縦書きで横へずれない）
          expect(Math.abs(run.crossOffset ?? 99), `印が行（列）のまん中からずれました ${detail}`).toBeLessThan(1.5);
        }
        // 8. 長い続きは途中で折り返さない
        const wrapRuns = fitted.runs.slice(3);
        expect(wrapRuns.length).toBe(12);
        for (const run of wrapRuns) {
          expect(run.oneRow, `続きの途中で折り返しました ${JSON.stringify(run)}`).toBe(true);
        }

        // 7. 選択は印をまたいで字どおりに取れる
        const selected = await frame.evaluate(() => {
          const line = document.querySelector("#compose")?.children[1];
          const first = line?.firstChild;
          const dash = line?.querySelector("span.dash");
          const after = dash?.nextSibling;
          if (!first || !after) return "（段落が見つかりません）";
          const range = document.createRange();
          range.setStart(first, 1);
          range.setEnd(after, 1);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          return selection?.toString() ?? "";
        });
        expect(selected).toBe("して" + BAR.repeat(4) + "静");

        // 7. 矢印で4本の印を越えてから打つ。字は印の外へ入る
        /*
          **Mac の縦書きでは手順7を飛ばす**（ARROW_STEPS_BY_CHAR）。Mac の E2E（2026-12-08、2回）で、
          縦書きの↓を押すたびにカーソルが 2行目→3行目→4行目 と次の行へ進んだ（押すたびの位置の記録で
          確かめた）。Playwright は Mac でだけ矢印に編集コマンド（ArrowDown → moveDown:）を添えて送り、
          それが縦書きでも行送りに解釈される。製品の矢印の道に OS の分かれ道は無いので、テストの道具の
          限界として扱う（lastLineNewline の MOVES_NATIVELY と同じ形）。Windows では今までどおり見る
        */
        const ARROW_STEPS_BY_CHAR = !(vertical && process.platform === "darwin");
        let typedAt = `飛ばした（Mac の縦書き）／${process.platform}`;
        if (ARROW_STEPS_BY_CHAR) {
          await placeCaretAfter(frame, "そして");
          const forward = vertical ? "ArrowDown" : "ArrowRight";
          const trail: string[] = [`押す前：${await caretTrace(frame)}`];
          for (let i = 0; i < 5; i++) {
            await session.page.keyboard.press(forward);
            // 印を越える逃がしは setTimeout(0) で動くので、ひと呼吸おいてから読む
            await session.page.waitForTimeout(50);
            trail.push(`${forward} ${i + 1}回目：${await caretTrace(frame)}`);
          }
          await session.page.keyboard.insertText("ん");
          typedAt = `${trail.join("／")}／打ったあと：${await caretTrace(frame)}／${process.platform}`;
        }

        // 6. 2本の印の中でダッシュを打ち足す（2本→3本）。本数が付け直され、後ろの字は動かない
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
        expect(three?.count, JSON.stringify(grown.runs.slice(0, 3))).toBe("3");
        expect(Math.abs((three?.inkLength ?? 0) - 3 * (three?.fontSize ?? 0)), JSON.stringify(three)).toBeLessThan(1);
        await setDashFit(frame, false);
        const grownPlain = await measureDashes(frame);
        await setDashFit(frame, true);
        const threePlain = grownPlain.runs.find((run) => run.text === BAR.repeat(3));
        expect(
          Math.abs((three?.nextStart ?? 0) - (threePlain?.nextStart ?? 0)),
          `打ち足したあと後ろの字がずれました ${JSON.stringify({ three, threePlain })}`
        ).toBeLessThan(0.6);
        // 4本の印は崩れていない（矢印のあとに打った字が入り込んでいない）
        const four = grown.runs.find((run) => run.text === BAR.repeat(4));
        expect(four, `4本の印に字が入り込みました ${JSON.stringify(grown.runs.slice(0, 3))}`).toBeDefined();

        // 字はそのまま本文へ戻る（詰めは見た目だけ）
        const file = path.join(session.manuscriptFolder, EPISODE);
        await saveAndSettle(session.page, file, EPISODE);
        const saved = (await readFileWhenPresent(file)).replace(/\r\n/g, "\n");
        const lines = saved.split("\n");
        const savedDetail = `保存した本文：${JSON.stringify(saved)}／矢印の道：${typedAt}`;
        expect(lines[0], savedDetail).toBe(TWO.replace(BAR.repeat(2), BAR.repeat(3)));
        // 矢印で越えた先：印のあとに入り、4本の続きは割れない（何字先へ動くかは
        // 印を越える逃がしの作りで変わるので、印より後ろであることだけを見る）
        if (ARROW_STEPS_BY_CHAR) {
          expect(lines[1].replace("ん", ""), savedDetail).toBe(FOUR);
          expect(lines[1].indexOf("ん"), savedDetail).toBeGreaterThan(("そして" + BAR.repeat(4)).length - 1);
        } else {
          // 飛ばしたときは、2行目は元のまま
          expect(lines[1], savedDetail).toBe(FOUR);
        }
        expect(lines.slice(2).join("\n"), savedDetail).toBe(`${ONE}\n${WRAP}\n`);
      },
      TIGHT_LAUNCH
    );
  });

  test(`${face}（Mac でない組み方）：続くダッシュには何も付けず、直す前と同じに組む`, async () => {
    await withVsCode(
      `ダッシュの Mac でない組み方（${face}）`,
      [{ name: EPISODE, text: `${TWO}\n${FOUR}\n${ONE}\n${WRAP}\n` }],
      async (session) => {
        let frame = await openEpisode(session.page, EPISODE, "おわり");
        if (vertical) frame = await turnVertical(session, "おわり");
        const tag = vertical ? "縦" : "横";
        await saveLook(session.page, frame, `既定_${tag}`, 3);
        await saveWrapLook(frame, `既定_${tag}_折り返し`);

        const facts = await measureDashes(frame);
        const detail = JSON.stringify(facts.runs.slice(0, 3));
        expect(facts.runs.length, detail).toBe(15);
        for (const run of facts.runs) {
          expect(run.joined, detail).toBe(false);
          expect(run.count, detail).toBe("");
          expect(run.scale, detail).toBe(1);
          for (const step of run.steps) {
            expect(Math.abs(step - run.fontSize), `字送りが1字ぶんでありません ${detail}`).toBeLessThan(1);
          }
        }
        // 印に style 属性そのものが付いていない（DOM が直す前と同じ）
        const styled = await frame.evaluate(
          () => document.querySelectorAll("#compose span.dash[style], #compose span.dash[data-joined]").length
        );
        expect(styled).toBe(0);
      },
      PLAIN_LAUNCH
    );
  });
}
