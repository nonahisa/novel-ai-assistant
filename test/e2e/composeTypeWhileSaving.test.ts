/**
 * Shift_JIS の原稿で、**保存と同時に打った字が消えない**（画面の自動テスト、設計書6.25.9。2026-12-23）。
 *
 * ノートPCの `composeImeClickPlace`（全件のとき1回）で、「〜」を3回打って保存すると、3つ目が
 * 画面からも原稿からも消えた。保存の直前の置き換え（「〜」→「～」）で文書が変わった瞬間に
 * 打った字の便が着くと、VS Code が書き換えを断る。断られた便を裁いたことにしていたので、置き換え
 * だけが入った本文で画面が組み直されていた。
 *
 * ここでは「保存を押した直後に打つ」を、間合いを少しずつずらしながらくり返す。断られる瞬間を
 * **必ず**起こす試験は単体（`core/screenEditRetry.test.ts`）が受け持つ。
 * **AI は呼ばない。**
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import iconv = require("iconv-lite");
import { expect, test } from "vitest";
import { composeText, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "004_シフトJISの話.txt";
const BODY = "雨が上がった。\n男は意外にも若かった。\n三行目の終わり。\n";
const MARK = "意外にも";
/** 1回ごとに「〜」と番号の字を打つ。番号が抜けていれば、どの回の字が消えたか分かる */
const NUMBERS = "一二三四五六七八九十甲乙丙丁戊己庚辛壬癸";

test("保存を押した直後に「〜」と字を打つのを20回くり返しても、画面と原稿から1字も消えない", async () => {
  await withVsCode(
    "保存と同時に打つ（Shift_JIS）",
    [{ name: EPISODE, text: BODY }],
    async (session) => {
      const { page } = session;
      const frame = await openEpisode(page, EPISODE, "若かった");
      await placeCaretAfter(frame, MARK);

      for (let i = 0; i < NUMBERS.length; i += 1) {
        await page.keyboard.insertText("〜");
        await page.keyboard.press("ControlOrMeta+KeyS");
        // 置き換えが文書へ入る瞬間は機械の速さで動くので、0〜190ミリ秒を10ミリ秒ずつずらして当てる
        await new Promise((resolve) => setTimeout(resolve, i * 10));
        await page.keyboard.insertText(NUMBERS[i]);
      }

      const expected = BODY.replace(MARK, MARK + [...NUMBERS].map((n) => `～${n}`).join(""));
      const normalized = (text: string): string => text.replace(/〜/g, "～").replace(/\r\n/g, "\n");
      let shown = "";
      await waitUntil(
        async () => {
          shown = normalized(await composeText(frame));
          return [...NUMBERS].every((n) => shown.includes(`～${n}`));
        },
        "打った字が全部、画面に残っている",
        10_000
      ).catch(async (error: unknown) => {
        // 作品は片づけで消えるので、落ちた時のファイルの中身もここで残す
        const raw = await readFile(path.join(session.manuscriptFolder, EPISODE)).catch(() => undefined);
        const onDisk = raw ? iconv.decode(raw, "shift_jis") : "読めません";
        throw new Error(`${String(error)}（画面：${JSON.stringify(shown)}・ファイル：${JSON.stringify(onDisk)}）`);
      });

      await page.keyboard.press("ControlOrMeta+KeyS");
      let last = "";
      await waitUntil(
        async () => {
          const raw = await readFile(path.join(session.manuscriptFolder, EPISODE)).catch(() => undefined);
          last = raw ? iconv.decode(raw, "shift_jis").replace(/\r\n/g, "\n") : "";
          return last === expected;
        },
        "保存した原稿に、打った字が打った順に全部ある",
        20_000
      ).catch((error: unknown) => {
        throw new Error(`${String(error)}（ファイル：${JSON.stringify(last)}）`);
      });
      expect(last).not.toContain("?");
    },
    {
      settings: { "files.encoding": "shiftjis" },
      prepareWork: async ({ manuscriptFolder }: { manuscriptFolder: string }) => {
        await writeFile(path.join(manuscriptFolder, EPISODE), iconv.encode(BODY, "shift_jis"));
      },
    }
  );
});
