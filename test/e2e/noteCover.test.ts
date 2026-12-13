/**
 * note の扉絵の窓（案1。作者の答え 2026-12-13「案3」。設計書6.122）。
 *
 * 見張ること：
 * - 原稿（note）の上の列の［扉絵］で、原稿エディターの中に窓が開く（canvas は 1280×670）
 * - 雰囲気の語の欄に打てる（原稿エディターのキーの受け口に食われない）
 * - ［別の配色］で既定の配色が進む（AI は呼ばない）
 * - ［保存］で `設定/note扉絵/<記事の名前>.png` ができ、中身は PNG の頭の印を持つ 1280×670 の画像
 *
 * AI は呼ばない（［AI に配色を頼む］は押さない。AI の答えの検算は単体テスト `noteCover.test.ts`）。
 * 同じ名前があるときの上書きの確かめは単体テスト `noteCoverHost.test.ts` が見る。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { openEpisode } from "./support/manuscriptFrame";
import { withVsCode, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_雨の日の取材メモ.md";
const ORIGINAL = ["# 雨の日の取材メモ", "", "雨の商店街を歩いた。", "灯りの残る店もある。", ""].join("\n");

/** 原稿を「原稿（note）」の入口で開く（関連付けを note の入口へ） */
const NOTE_LAUNCH: LaunchOptions = {
  settings: {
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
