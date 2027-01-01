/**
 * 広報の縦長の動画（1080×1920）のための、校正の場面の素材を撮る。
 *
 *   $env:NOVELAI_PROMO_SCENES = "<場面の JSON の絶対パス>"
 *   npx vitest run --config vitest.promo.config.mts test/e2e/promo/portraitProofScene.promo.ts
 *
 * **原稿の文をこのファイルに書かない。** 本物の作品の写しで撮るので、本文の場所・探す字・
 * AI の答えは、リポジトリの外の JSON から読む。出力も JSON の `out`（リポジトリの外）へ置く。
 * 環境変数が無ければ飛ばす（`promo:record` の全件を止めない）。
 *
 * - 本文は写しから一時フォルダーへ写して開く。写しにも書かない
 * - **本物の AI は呼ばない。** 答えは、前もって本物の AI で取った物を JSON で渡す
 * - 字幕・読み上げは入れない。見せ場の時刻は `<名前>.json` に残し、あとの編集で使う
 */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { fakeOllamaLaunch, passLocalAiGate, startFakeOllama } from "../support/fakeOllama";
import { OPEN_SCENE_MEMOS_PRESS } from "../support/keys";
import { manuscriptFrames, composeText, memoPanelFrame, openEpisode, openToolTray, placeCaretAfter } from "../support/manuscriptFrame";
import { writeSampleFindings, type SampleFinding } from "../support/sampleFinding";
import { resizeWindows, withVsCode } from "../support/vscodeApp";
import { waitUntil } from "../support/wait";
import { acceptQuickPick, clearNotifications, dialogText, notificationTexts, pressDialogButton, statusBarTexts, toggleQuickPickRow, waitForQuickPick } from "../support/workbenchDom";
import { findFfmpeg, toMp4 } from "./support/encode";
import { PROMO_SETTINGS } from "./support/featureScene";
import { clickWithCursor, hideTitleCard, showCursor, showTitleCard } from "./support/overlay";

interface Scene {
  name: string;
  workTitle: string;
  /** 本文の写し（絶対パス）と、画面に出すファイル名 */
  source: string;
  episode: string;
  /** はじめにカーソルを置く所（この字の直後） */
  caretAfter: string;
  /** 誤字脱字と推敲の答え（本物の AI で取った物）。あれば「校正一括実行（この話）」を通す */
  answers?: { typo: unknown; proofread: unknown };
  /** 前に出た指摘を置いて見せる場面（AI は動かさない） */
  findings?: Omit<SampleFinding, "episode" | "text">[];
  /** 押す行（`row` を含む指摘）と、押したあと本文にあるはずの字 */
  press?: { row: string; button: "fix" | "dismiss"; textAfter: string };
}

const CONFIG = process.env.NOVELAI_PROMO_SCENES?.trim();
const ONLY = process.env.NOVELAI_PROMO_ONLY?.trim();
const { out, scenes } = CONFIG
  ? (JSON.parse(await readFile(CONFIG, "utf8")) as { out: string; scenes: Scene[] })
  : { out: "", scenes: [] };

const SIZE = { width: 1080, height: 1920 };
const CLOSE_SIDEBAR = { key: "ctrl+alt+shift+f9", press: "Control+Alt+Shift+F9", command: "workbench.action.closeSidebar" };
/** 原稿の横に開く校正・メモパネルを、下へ並べ替える（縦長の窓では横に並べると字が折れる） */
const STACK = { key: "ctrl+alt+shift+f8", press: "Control+Alt+Shift+F8", command: "workbench.action.toggleEditorGroupLayout" };

async function memoWith(page: Page, text: string): Promise<Frame> {
  let memo: Frame | undefined;
  await waitUntil(
    async () => {
      memo = await memoPanelFrame(page);
      return memo !== undefined && (await memo.locator("div.memo", { hasText: text }).count()) > 0;
    },
    `校正・メモパネルに「${text}」の行が並ぶ`,
    30_000
  );
  if (!memo) throw new Error("校正・メモパネルが見つかりません");
  return memo;
}

/** カーソルを置き、その行を原稿の面の中ほどへ送る（置くだけでは面が動かず、直す所が画面に入らない） */
async function showLine(frame: Frame, needle: string): Promise<void> {
  await placeCaretAfter(frame, needle);
  await frame.evaluate(() => {
    const at = window.getSelection()?.anchorNode;
    (at instanceof Element ? at : at?.parentElement)?.scrollIntoView({ block: "center" });
  });
}

async function bodyText(page: Page): Promise<string> {
  const texts: string[] = [];
  for (const frame of await manuscriptFrames(page)) texts.push(await composeText(frame).catch(() => ""));
  return texts.join("\n");
}

test.skipIf(!CONFIG)("場面の JSON を渡したときだけ撮る", () => {
  expect(scenes.length).toBeGreaterThan(0);
});

for (const scene of scenes.filter((candidate) => !ONLY || candidate.name === ONLY)) {
  test(`縦長の素材「${scene.name}」を撮る`, async () => {
    await mkdir(out, { recursive: true });
    const videoDir = path.join(out, `raw-${scene.name}`);
    await rm(videoDir, { recursive: true, force: true });
    const text = (await readFile(scene.source, "utf8")).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    const fake = await startFakeOllama(
      async (request) => {
        // 待っている様子が一瞬で終わらないよう、少しだけ間を置く
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        const answer = request.system.includes("誤字脱字だけを検出する") ? scene.answers?.typo : scene.answers?.proofread;
        return JSON.stringify(answer ?? { issues: [] });
      },
      { listedModels: ["gemma4:26b"], parameterSize: "25.2B" }
    );
    const marks: { label: string; seconds: number }[] = [];
    let videoStartedAt = 0;
    let startedAt = 0;
    let endedAt = 0;
    const mark = (label: string) => marks.push({ label, seconds: Number(((Date.now() - startedAt) / 1000).toFixed(2)) });
    try {
      const { videoPath } = await withVsCode(
        `広報・縦長・${scene.name}`,
        [{ name: scene.episode, text }],
        async (session) => {
          const { page } = session;
          await showTitleCard(page, "", "");
          await resizeWindows(session.app, SIZE);
          await page.keyboard.press(CLOSE_SIDEBAR.press);
          const frame = await openEpisode(page, scene.episode, scene.caretAfter);
          await showLine(frame, scene.caretAfter);
          if (scene.findings) {
            await writeSampleFindings(
              session.workFolder,
              scene.findings.map((finding) => ({ ...finding, episode: scene.episode, text }))
            );
            await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
            await memoWith(page, scene.press?.row ?? scene.findings[0].original);
            await page.keyboard.press(STACK.press);
            await showLine(frame, scene.caretAfter);
          }
          await clearNotifications(page);
          await showCursor(page, 300, 700);
          startedAt = Date.now();
          videoStartedAt = session.videoStartedAt ?? startedAt;
          await hideTitleCard(page);
          await page.waitForTimeout(1_500);

          if (scene.answers) {
            mark("校正を押し始める");
            await openToolTray(frame, "assist");
            await page.waitForTimeout(900);
            await clickWithCursor(page, frame.locator("#proof"), "校正");
            const item = frame.locator("#menu .item", { hasText: "校正一括実行（この話）" }).first();
            await item.waitFor({ state: "visible", timeout: 5_000 });
            await page.waitForTimeout(700);
            await clickWithCursor(page, item, "校正一括実行（この話）");
            const rows = await waitForQuickPick(page, `校正一括実行（この話）：${scene.episode}`, 20_000);
            for (const row of rows) {
              const wanted = row.label === "誤字脱字" || row.label === "推敲";
              if (row.checked !== wanted) await toggleQuickPickRow(page, row.label);
            }
            mark("誤字脱字と推敲に印");
            await page.waitForTimeout(1_800);
            await acceptQuickPick(page);
            await waitUntil(async () => ((await dialogText(page)) ?? "").includes("実行するもの"), "確認の窓が出る", 30_000);
            await page.waitForTimeout(1_200);
            await pressDialogButton(page, "実行");
            mark("実行");
            await waitUntil(
              async () => {
                await passLocalAiGate(page);
                return [...(await notificationTexts(page)), ...(await statusBarTexts(page))].some((line) => line.includes("校正一括実行（この話）が済みました"));
              },
              "校正が済む",
              90_000
            );
            mark("校正が済んだ");
            await clearNotifications(page);
            if (!(await memoPanelFrame(page))) await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
            await waitUntil(async () => (await memoPanelFrame(page)) !== undefined, "校正・メモパネルが開く", 30_000);
            await page.keyboard.press(STACK.press);
            await showLine(frame, scene.caretAfter);
            await page.waitForTimeout(1_500);
            mark("一覧が並んだ");
          }

          if (scene.press) {
            const memo = await memoWith(page, scene.press.row);
            const row = memo.locator("div.memo", { hasText: scene.press.row }).first();
            await row.scrollIntoViewIfNeeded();
            await page.waitForTimeout(2_000);
            mark(scene.press.button === "fix" ? "直すを押す" : "見送るを押す");
            await clickWithCursor(page, row.locator(`button[data-act="${scene.press.button}"]`), "指摘のボタン");
            const wanted = scene.press.textAfter;
            await waitUntil(async () => (await bodyText(page)).includes(wanted), "押したあとの本文になる", 15_000);
            mark("押したあとの本文");
          }
          await page.waitForTimeout(3_500);
          endedAt = Date.now();
        },
        fakeOllamaLaunch(fake, {
          settings: { ...PROMO_SETTINGS, "window.zoomLevel": 4, "workbench.hover.delay": 600_000 },
          keybindings: [CLOSE_SIDEBAR, STACK].map(({ key, command }) => ({ key, command })),
          recordVideo: { dir: videoDir, size: SIZE },
          windowSize: SIZE,
          workTitle: scene.workTitle,
          globalState: { "novelai.ai.model": "gemma4:26b" },
        })
      );
      if (!videoPath) throw new Error("動画が録れていません");
      const raw = path.join(out, `${scene.name}-raw.webm`);
      await rm(raw, { force: true });
      await rename(videoPath, raw);
      await rm(videoDir, { recursive: true, force: true });
      const ffmpegPath = await findFfmpeg();
      if (!ffmpegPath) throw new Error(`ffmpeg が無いので変換できません: ${raw}`);
      await toMp4(ffmpegPath, raw, path.join(out, `${scene.name}.mp4`), Math.max(0, (startedAt - videoStartedAt) / 1000), (endedAt - startedAt) / 1000, SIZE);
      await writeFile(path.join(out, `${scene.name}.json`), JSON.stringify({ marks }, null, 1), "utf8");
    } finally {
      await fake.close();
    }
  });
}
