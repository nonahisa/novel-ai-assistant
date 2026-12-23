/**
 * note の扉絵の題の折り返しと「連載名と題」の形（作者の頼み 2026-12-20。設計書6.122）。
 *
 * 見張ること：
 * - 題が言葉の切れ目で折り返す（VS Code の中の Chromium で `word-break: auto-phrase` が効いている）。
 *   読点もかぎも無い題は auto-phrase だけが頼りなので、効かなくなるとここで落ちる
 * - ［扉絵の形］を「連載名と題」にすると連載名の欄が出て、初めの値で連載名が描かれる。空にすると描かれない
 * - どの既定の配色でも、下の2割に字を描かない
 * - ［保存］すると形と連載名を作品ごとに覚え、原稿エディターを開き直しても、同じ作品の別の記事でも残る
 *   （空にした連載名も空のまま。保存せずに形を替えただけでは覚えない）
 *
 * 描いた字は canvas の `fillText` を聞いて読む（絵からは字を読めない）。AI は呼ばない。
 */
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { CLOSE_ACTIVE_EDITOR_PRESS } from "./support/keys";
import { manuscriptFrames, openEpisode } from "./support/manuscriptFrame";
import { E2E_WORK_TITLE, withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { pressWorkbenchKey } from "./support/workbenchDom";

const NOTE_LAUNCH: LaunchOptions = {
  settings: { "workbench.editorAssociations": { "*.md": "novelai.manuscriptEditorNote" } },
};

type Drawn = { text: string; bottom: number };

/** これから描かれる字を覚える */
async function listenToCanvas(frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const store = window as unknown as { coverDrawn: { text: string; bottom: number }[] };
    store.coverDrawn = [];
    const proto = CanvasRenderingContext2D.prototype;
    const fillText = proto.fillText;
    const clearRect = proto.clearRect;
    // 描き直しのたびに全面を消すので、そこで覚えも空にする
    proto.clearRect = function (...args) {
      store.coverDrawn = [];
      return clearRect.apply(this, args);
    };
    proto.fillText = function (text, x, y, ...rest) {
      const size = Number(/(\d+)px/.exec(this.font)?.[1] ?? 0);
      store.coverDrawn.push({ text, bottom: y + size });
      return fillText.call(this, text, x, y, ...rest);
    };
  });
}

const drawn = (frame: Frame): Promise<Drawn[]> =>
  frame.evaluate(() => (window as unknown as { coverDrawn: Drawn[] }).coverDrawn);

const lines = async (frame: Frame): Promise<string[]> => (await drawn(frame)).map((line) => line.text);

test.each([
  ["読点もかぎも無い題", "人物の設定と本文の描写が食い違っています", ["人物の設定と本文の", "描写が食い違っています"]],
  ["かぎの後ろで分かれる題", "『統合小説執筆環境』開発進捗報告6", ["『統合小説執筆環境』", "開発進捗報告6"]],
])("扉絵の題が言葉の切れ目で折り返す：%s", async (label, title, want) => {
  await withVsCode(
    `扉絵の題の折り返し（${label}）`,
    [{ name: "001_記事.md", text: `# ${title}\n\n灯りの残る店もある。\n` }],
    async ({ page }) => {
      const frame = await openEpisode(page, "001_記事.md", "灯りの残る店");
      await listenToCanvas(frame);
      await frame.locator("#noteCoverOpen").click();
      let last: string[] = [];
      await waitUntil(
        async () => {
          last = await lines(frame);
          return JSON.stringify(last) === JSON.stringify(want);
        },
        "題が言葉の切れ目で2行になる",
        10_000
      ).catch((error: unknown) => {
        throw new Error(`${String(error)}（描いた行：${JSON.stringify(last)}）`);
      });
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("扉絵の形を「連載名と題」にすると連載名が題の上に出て、空にすると出ない。下の2割には字を描かない", async () => {
  await withVsCode(
    "扉絵の連載名と題",
    [{ name: "001_記事.md", text: "# 雨の日\n\n灯りの残る店もある。\n" }],
    async ({ page }) => {
      const frame = await openEpisode(page, "001_記事.md", "灯りの残る店");
      await listenToCanvas(frame);
      await frame.locator("#noteCoverOpen").click();
      await waitUntil(async () => (await lines(frame)).join() === "雨の日", "題だけの扉絵が出る", 10_000);
      expect(await frame.locator("#noteCoverSeries").isVisible(), "題だけのときの連載名の欄").toBe(false);

      await frame.locator("#noteCoverForm").selectOption("series");
      const series = frame.locator("#noteCoverSeries");
      await waitUntil(async () => series.isVisible(), "連載名の欄が出る", 5_000);
      const initial = await series.inputValue();
      expect(initial, "連載名の初めの値（作品の名前）").not.toBe("");
      expect(await lines(frame)).toEqual([initial, "雨の日"]);

      await series.fill("作業場だより");
      await waitUntil(async () => (await lines(frame)).join() === "作業場だより,雨の日", "打った連載名になる", 5_000);
      await series.fill("");
      await waitUntil(async () => (await lines(frame)).join() === "雨の日", "空なら連載名を出さない", 5_000);

      await frame.locator("#noteCoverForm").selectOption("title");
      for (let i = 0; i < 8; i++) {
        await frame.locator("#noteCoverNext").click();
        const all = await drawn(frame);
        expect(all.length, `${i + 1}回目の［別の配色］で字を描いた数`).toBeGreaterThan(0);
        for (const line of all) expect(line.bottom, `「${line.text}」の下端`).toBeLessThanOrEqual(536);
      }
    },
    NOTE_LAUNCH
  );
}, 180_000);

/** 前の原稿エディターを閉じる（面は裏へ回っても残るので、閉じないと「開き直し」にならない） */
async function closeManuscript(page: Page): Promise<void> {
  await pressWorkbenchKey(page, CLOSE_ACTIVE_EDITOR_PRESS);
  await waitUntil(async () => (await manuscriptFrames(page)).length === 0, "原稿エディターが閉じる", 15_000);
}

/** 扉絵の窓を開き、連載名の欄と形が want になるのを待つ */
async function openCover(frame: Frame, want: { form: string; series: string }, label: string): Promise<void> {
  await frame.locator("#noteCoverOpen").click();
  let last = {};
  await waitUntil(
    async () => {
      last = {
        form: await frame.locator("#noteCoverForm").inputValue(),
        series: await frame.locator("#noteCoverSeries").inputValue(),
      };
      return JSON.stringify(last) === JSON.stringify(want);
    },
    label,
    10_000
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}（窓の値：${JSON.stringify(last)}）`);
  });
}

async function saveCover(frame: Frame): Promise<void> {
  await frame.locator("#noteCoverSave").click();
  await waitUntil(
    async () => ((await frame.locator("#noteCoverStatus").textContent()) ?? "").includes("に保存しました"),
    "扉絵が保存される",
    15_000
  );
}

test("扉絵を保存すると、形と連載名を作品ごとに覚える（開き直しても、同じ作品の別の記事でも残る。空は空のまま）", async () => {
  await withVsCode(
    "扉絵の形と連載名の覚え",
    [
      { name: "001_一つ目.md", text: "# 雨の日\n\n灯りの残る店もある。\n" },
      { name: "002_二つ目.md", text: "# 晴れの日\n\n洗濯物がよく乾く。\n" },
    ],
    async ({ page }) => {
      const first = { name: "001_一つ目.md", body: "灯りの残る店" };
      const second = { name: "002_二つ目.md", body: "洗濯物がよく乾く" };
      const initial = { form: "title", series: E2E_WORK_TITLE };

      // 形を替えて見ただけでは覚えない
      let frame = await openEpisode(page, first.name, first.body);
      await openCover(frame, initial, "覚えの無い作品は、題だけと作品の名前で始まる");
      await frame.locator("#noteCoverForm").selectOption("series");
      await closeManuscript(page);

      frame = await openEpisode(page, first.name, first.body);
      await openCover(frame, initial, "保存していない形は残らない");
      await frame.locator("#noteCoverForm").selectOption("series");
      await frame.locator("#noteCoverSeries").fill("作業場だより");
      await saveCover(frame);
      await closeManuscript(page);

      frame = await openEpisode(page, first.name, first.body);
      const kept = { form: "series", series: "作業場だより" };
      await openCover(frame, kept, "開き直しても、保存した形と連載名で始まる");
      expect(await frame.locator("#noteCoverSeries").isVisible(), "連載名の欄").toBe(true);
      await closeManuscript(page);

      // 同じ作品の別の記事でも始まりの値になる。空にして保存すると、空を覚える
      frame = await openEpisode(page, second.name, second.body);
      await openCover(frame, kept, "同じ作品の別の記事でも、その形と連載名で始まる");
      await frame.locator("#noteCoverSeries").fill("");
      await saveCover(frame);
      await closeManuscript(page);

      frame = await openEpisode(page, second.name, second.body);
      await openCover(frame, { form: "series", series: "" }, "空にした連載名は空のまま");
    },
    NOTE_LAUNCH
  );
}, 240_000);
