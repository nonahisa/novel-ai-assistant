/**
 * note の扉絵の窓（案1。作者の答え 2026-12-13「案3」。設計書6.122）。
 *
 * 見張ること：
 * - 原稿（note）の上の列の［扉絵］で、原稿エディターの中に窓が開く（canvas は 1280×670）
 * - 雰囲気の語の欄に打てる（原稿エディターのキーの受け口に食われない）
 * - ［別の配色］で既定の配色が進む（AI は呼ばない）
 * - ［保存］で `設定/note扉絵/<記事の名前>.png` ができ、中身は PNG の頭の印を持つ 1280×670 の画像
 *
 * 書く面の頭（設計書6.69「書く面の題と扉絵の場所」。作者の頼みと答え 2026-12-13 案1）：
 * - 題の行が無い原稿では題の欄が出て、打って Enter → 保存で原稿の頭が `# 打った字` になる。
 *   Ctrl+Z で取り消して保存すると、元のバイト列に戻る
 * - 扉絵を保存すると、書く面の頭の扉絵の枠に絵が出る（空の枠「＋ 扉絵」が消える）
 *
 * AI は呼ばない（［AI 配色］は押さない。AI の答えの検算は単体テスト `noteCover.test.ts`）。
 * 同じ名前があるときの上書きの確かめは単体テスト `noteCoverHost.test.ts` が見る。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { openEpisode } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_雨の日の取材メモ.md";
const ORIGINAL = ["# 雨の日の取材メモ", "", "雨の商店街を歩いた。", "灯りの残る店もある。", ""].join("\n");

/** 原稿を「原稿（note）」の入口で開く（関連付けを note の入口へ） */
const NOTE_LAUNCH: LaunchOptions = {
  settings: {
    // 題を足して保存する試しで、ファイル名を変えるかの知らせが重ならないように切る
    "novelai.noteEditor.titleToFileName": "off",
    "workbench.editorAssociations": {
      "*.md": "novelai.manuscriptEditorNote",
    },
  },
};

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test("原稿（note）で［扉絵］→［別の配色］→［保存］で 設定/note扉絵/ に 1280×670 の PNG ができる", async () => {
  await withVsCode(
    "note の扉絵の保存",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "灯りの残る店");
      await frame.locator("#noteCoverOpen").click();
      await waitUntil(
        async () => frame.locator("#noteCover").evaluate((element) => !(element as HTMLElement).hidden),
        "［扉絵］で扉絵の窓が開く",
        10_000
      );
      const size = await frame
        .locator("#noteCoverCanvas")
        .evaluate((element) => [(element as HTMLCanvasElement).width, (element as HTMLCanvasElement).height]);
      expect(size, "扉絵の canvas の大きさ").toEqual([1280, 670]);

      // 雰囲気の語の欄に打てる（原稿エディターのキーの受け口に食われない。本文は変わらない＝最後に見る）
      await frame.locator("#noteCoverMood").click();
      await page.keyboard.type("night");
      await waitUntil(
        async () => (await frame.locator("#noteCoverMood").inputValue()) === "night",
        "雰囲気の語の欄に打った字が入る",
        5_000
      );

      await frame.locator("#noteCoverNext").click();
      await waitUntil(
        async () => ((await frame.locator("#noteCoverStatus").textContent()) ?? "").startsWith("既定の配色 2/"),
        "［別の配色］で既定の配色の2つ目になる",
        5_000
      );

      await frame.locator("#noteCoverSave").click();
      const target = path.join(session.workFolder, "設定", "note扉絵", "001_雨の日の取材メモ.png");
      let bytes: Buffer | undefined;
      let status = "";
      await waitUntil(
        async () => {
          status = (await frame.locator("#noteCoverStatus").textContent()) ?? "";
          try {
            bytes = await readFile(target);
            return bytes.length > 24;
          } catch {
            return false;
          }
        },
        `［保存］で ${target} ができる（窓の状態の行：${status}）`,
        15_000
      );
      const saved = bytes as Buffer;
      expect([...saved.subarray(0, 8)], "PNG の頭の印").toEqual(PNG_MAGIC);
      expect(saved.subarray(12, 16).toString("latin1")).toBe("IHDR");
      expect([saved.readUInt32BE(16), saved.readUInt32BE(20)], "保存した扉絵の大きさ").toEqual([1280, 670]);
      await waitUntil(
        async () => ((await frame.locator("#noteCoverStatus").textContent()) ?? "").includes("に保存しました"),
        "窓に保存した場所が出る",
        10_000
      );
      // 本文は1字も変わらない（扉絵は設定フォルダーへ書くだけ）
      const text = (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n");
      expect(text).toBe(ORIGINAL);
    },
    NOTE_LAUNCH
  );
}, 180_000);

/* ── 書く面の頭：扉絵の枠と題の欄（設計書6.69「書く面の題と扉絵の場所」） ── */

const UNTITLED = "002_題の無い話.md";
const UNTITLED_TEXT = ["雨の商店街を歩いた。", "灯りの残る店もある。", ""].join("\n");

async function untitledText(session: E2ESession): Promise<string> {
  return (await readFile(path.join(session.manuscriptFolder, UNTITLED), "utf8")).replace(/\r\n/g, "\n");
}

/** 見えているか（hidden の印でなく、実際に組まれて場所を持つか） */
async function shown(frame: Frame, selector: string): Promise<boolean> {
  return frame.locator(selector).evaluate(
    (element) => (element as HTMLElement).offsetParent !== null && getComputedStyle(element).display !== "none"
  );
}

/**
 * 並び：扉絵の枠の下端 ≦ title（題の欄か題の行）の上端、title の下端 ≦ 本文の題でない最初の字のある行の上端
 * （頭が本文に重なっていない。設計書6.69「書く面の題と扉絵の場所」）
 */
async function headOrder(frame: Frame, title: string): Promise<boolean> {
  return frame.evaluate((titleSelector) => {
    const box = (element: Element | null) => (element ? element.getBoundingClientRect() : null);
    const cover = box(document.getElementById("noteCoverFrame"));
    const head = box(document.querySelector(titleSelector));
    const body = [...document.querySelectorAll("#compose p.line")].find(
      (row) => !row.classList.contains("nl-title") && (row.textContent ?? "").trim() !== ""
    );
    const text = box(body ?? null);
    if (!cover || !head || !text || cover.height === 0 || head.height === 0) return false;
    return cover.bottom <= head.top + 1 && head.bottom <= text.top + 1;
  }, title);
}

/** 保存して、ファイルが want になるのを待つ（保存の押し損じに備えて3回まで押し直す。noteWysiwyg.test.ts と同じ） */
async function saveUntilText(session: E2ESession, want: string, label: string): Promise<void> {
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    await session.page.keyboard.press("ControlOrMeta+KeyS");
    try {
      await waitUntil(async () => (last = await untitledText(session)) === want, `${label}（${attempt}回目）`, 8_000);
      return;
    } catch {
      /* 押し直す */
    }
  }
  throw new Error(`${label}：ファイルが望みの字になりません（ファイル：${JSON.stringify(last)}）`);
}

test("原稿（note）の題の欄に打って保存すると原稿の頭が「# 打った字」になり、Ctrl+Z で元のバイト列に戻る", async () => {
  await withVsCode(
    "note の題の欄",
    [{ name: UNTITLED, text: UNTITLED_TEXT }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, UNTITLED, "灯りの残る店");
      const bytesBefore = await readFile(path.join(session.manuscriptFolder, UNTITLED));
      // 題の行が無いので、書く面の頭に題の欄と代わりの題の知らせが出る
      await waitUntil(
        async () => frame.locator("#noteTitleSlot").evaluate((element) => !(element as HTMLElement).hidden),
        "題の行の無い原稿で題の欄が出る",
        10_000
      );
      expect(await frame.locator("#noteTitleHint").textContent()).toBe("題が空なら「サブタイトル：題の無い話」を使います");
      // 並び：扉絵の枠 → 題の欄 → 本文（頭が本文に重なっていない）
      expect(await headOrder(frame, "#noteTitleInput"), "扉絵の枠・題の欄・本文の並び").toBe(true);

      await frame.locator("#noteTitleInput").click();
      await page.keyboard.insertText("夜の取材");
      await page.keyboard.press("Enter");
      // 本文の1行目が大きな題の行になり、外の欄は隠れる
      await waitUntil(
        async () => (await frame.locator("#compose p.nl-title").count()) === 1,
        "題の欄の字が本文の頭の題の行になる",
        10_000
      );
      await waitUntil(
        async () => frame.locator("#noteTitleSlot").evaluate((element) => (element as HTMLElement).hidden === true),
        "題の行ができたら外の題の欄は隠れる",
        5_000
      );
      await saveUntilText(session, `# 夜の取材\n${UNTITLED_TEXT}`, "保存すると原稿の頭が「# 打った字」になる");

      // 取り消し（Ctrl+Z）で題の行が消え、保存すると元のバイト列（文書の取り消しの単位は揺れるので4回まで）
      for (let i = 0; i < 4; i++) {
        if ((await frame.locator("#compose p.nl-title").count()) === 0) break;
        await page.keyboard.press("ControlOrMeta+KeyZ");
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      await saveUntilText(session, UNTITLED_TEXT, "取り消して保存すると元の字");
      const bytesAfter = await readFile(path.join(session.manuscriptFolder, UNTITLED));
      expect(bytesAfter.equals(bytesBefore), "取り消して保存したファイルのバイト列が元と違います").toBe(true);
    },
    NOTE_LAUNCH
  );
}, 180_000);

test("扉絵を保存すると、書く面の頭の扉絵の枠に絵が出る（枠を押すと扉絵の窓が開く）", async () => {
  await withVsCode(
    "note の扉絵の枠",
    [{ name: EPISODE, text: ORIGINAL }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "灯りの残る店");
      // 題の行がある原稿：1行目が大きな題の行で、外の題の欄は出ない
      await waitUntil(
        async () => (await frame.locator("#compose p.nl-title").count()) === 1,
        "頭の「# 題」が大きな題の行になる",
        10_000
      );
      expect(await frame.locator("#noteTitleSlot").evaluate((element) => (element as HTMLElement).hidden)).toBe(true);
      // 並び：扉絵の枠 → 題の行（本文の1行目）→ 本文の2行目
      expect(await headOrder(frame, "#compose p.nl-title"), "扉絵の枠・題の行・本文の並び").toBe(true);
      // まだ扉絵が無いので空の枠（絵は見えていない）
      expect(await shown(frame, "#noteCoverImg"), "扉絵の無いときの絵").toBe(false);
      expect(await shown(frame, "#noteCoverFrameEmpty"), "空の枠の「＋ 扉絵」").toBe(true);

      await frame.locator("#noteCoverFrame").click();
      await waitUntil(
        async () => frame.locator("#noteCover").evaluate((element) => !(element as HTMLElement).hidden),
        "扉絵の枠を押すと扉絵の窓が開く",
        10_000
      );
      // 題が窓に届いてから保存する（既存の1本目と同じく［別の配色］で状態の行を待つ）
      await frame.locator("#noteCoverNext").click();
      await waitUntil(
        async () => ((await frame.locator("#noteCoverStatus").textContent()) ?? "").startsWith("既定の配色 2/"),
        "［別の配色］で既定の配色の2つ目になる",
        5_000
      );
      await frame.locator("#noteCoverSave").click();
      const target = path.join(session.workFolder, "設定", "note扉絵", "001_雨の日の取材メモ.png");
      await waitUntil(
        async () => (await readFile(target).catch(() => Buffer.alloc(0))).length > 24,
        `［保存］で ${target} ができる`,
        15_000
      );
      // 枠に絵が出て、読み込めている（画面の場所に更新時刻の印）
      await waitUntil(
        async () =>
          frame.locator("#noteCoverImg").evaluate((element) => {
            const image = element as HTMLImageElement;
            const visible = image.offsetParent !== null && getComputedStyle(image).display !== "none";
            return visible && image.complete && image.naturalWidth === 1280 && /[?&]v=/.test(image.src);
          }),
        "保存した扉絵が枠に出る",
        15_000
      );
      expect(await shown(frame, "#noteCoverFrameEmpty"), "絵が出たら「＋ 扉絵」は見えない").toBe(false);
      // 本文は1字も変わらない
      const text = (await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).replace(/\r\n/g, "\n");
      expect(text).toBe(ORIGINAL);
    },
    NOTE_LAUNCH
  );
}, 180_000);
