/**
 * 原稿エディターの右端の［保存・同期］は、開いている作品の置き場だけを送る
 * （画面の自動テスト、設計書6.124.4・6.113。作者の決定 2026-12-28、D0143「ローカル保存なら保存のみ、
 * 同期先があるなら「同期・保存」」「開いている作品だけ」）。
 *
 * 作品ごとに別の置き場（git）を2つ作り、どちらにも記録していない変更を置く。見張ること：
 * 1. 同期先のある作品ではボタンが「保存・同期」になり、保存の状態は左の字に出る。同期先の無い作品では
 *    今までどおり［保存］のまま（2件目の試験）
 * 2. Ctrl+S では保存だけ。確認の窓も出ず、どちらの送り先も動かない
 * 3. ボタンを押すと、保存してから「1か所を同期します」の窓が出る。［同期する］で、開いている作品の
 *    送り先だけに、いま打った字が届く。もう一方の作品は記録もされず、窓にも名前が出ない
 * 4. 状態の字が替わっても、ボタンの場所と幅が動かない
 *
 * **GitHub は呼ばない。** 送り先は同じ一時フォルダーの中の裸の置き場（`support/gitFixture.ts`）。
 */
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { addLocalRemote, git, gitWhileRunning, initRepoWithFirstCommit, porcelainLines } from "./support/gitFixture";
import { openEpisode, placeCaretAfter, saveButtonText, saveLabel, waitSaved } from "./support/manuscriptFrame";
import { describeNotices } from "./support/noticeRecord";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { clearNotifications, dialogText, notificationTexts, pressDialogButton, pressWorkbenchKey } from "./support/workbenchDom";

const EPISODE = "001_はじまり.txt";
const FIRST_LINE = "　一話の本文。";
const OTHER_TITLE = "B もう一つの作品";
const OTHER_EPISODE = "001_別の話.txt";
const OTHER_LINE = "　別の作品の本文。";
const REGISTER_PRESS = "Control+Alt+Shift+KeyB";

const rootOf = (session: E2ESession) => path.dirname(path.dirname(session.workFolder));
const otherFolderOf = (workFolder: string) => path.join(path.dirname(workFolder), OTHER_TITLE);
const remoteOf = (root: string, name: string) => path.join(root, `${name}.git`);

function launchOptions(): LaunchOptions {
  const register = {
    key: "ctrl+alt+shift+b",
    command: "novelai.addWork",
    args: { folderPath: "", title: OTHER_TITLE } as Record<string, unknown>,
  };
  return {
    // 裏の送り直しが送ると、押して送ったのかが分からない
    settings: { "novelai.git.autoResend": false, "novelai.git.autoFetch": false },
    keybindings: [register],
    prepareWork: async ({ workFolder }) => {
      const root = path.dirname(path.dirname(workFolder));
      const other = otherFolderOf(workFolder);
      await mkdir(path.join(other, "本文"), { recursive: true });
      await writeFile(path.join(other, "本文", OTHER_EPISODE), `${OTHER_LINE}\n`, "utf8");
      // keybindings.json はこの準備のあとに書かれるので、道はここで入れる
      register.args = { folderPath: other, title: OTHER_TITLE };
      await initRepoWithFirstCommit(workFolder);
      await addLocalRemote(workFolder, remoteOf(root, "開く作品"));
      await initRepoWithFirstCommit(other);
      await addLocalRemote(other, remoteOf(root, "別の作品"));
    },
  };
}

/** もう一方の作品を登録し、両方の登録の印を記録して送っておく */
async function registerAndSettle(session: E2ESession): Promise<void> {
  const { page, workFolder } = session;
  const other = otherFolderOf(workFolder);
  await waitUntil(() => existsSync(path.join(workFolder, ".aiwriter", "config.json")), "作品の登録の印ができる", 30_000);
  const config = path.join(other, ".aiwriter", "config.json");
  const until = Date.now() + 60_000;
  while (!existsSync(config)) {
    if (Date.now() > until) throw new Error(`「${OTHER_TITLE}」を登録できません（${await describeNotices(session)}）`);
    await pressWorkbenchKey(page, REGISTER_PRESS);
    await waitUntil(() => existsSync(config), "登録の印", 5_000).catch(() => undefined);
  }
  // 登録のすぐあとは製品が印を書き足すことがある（syncConfirmSpeed の registerOthers と同じ間）
  await page.waitForTimeout(2_500);
  for (const folder of [workFolder, other]) {
    await gitWhileRunning(folder, ["add", "-A"]);
    await gitWhileRunning(folder, ["commit", "--quiet", "--allow-empty", "-m", "登録の印"]);
    await gitWhileRunning(folder, ["push", "--quiet"]);
  }
  await clearNotifications(page);
}

interface Place {
  left: number;
  width: number;
}
const buttonPlace = (frame: Frame): Promise<Place> =>
  frame.evaluate(() => {
    const box = (document.getElementById("saveCheck") as HTMLElement).getBoundingClientRect();
    return { left: Math.round(box.left), width: Math.round(box.width) };
  });

test("同期先のある作品の［保存・同期］は開いている作品の側だけを送り、Ctrl+S では送らない", async () => {
  await withVsCode(
    "原稿エディターの［保存・同期］",
    [{ name: EPISODE, text: `${FIRST_LINE}\n` }],
    async (session) => {
      const { page, workFolder } = session;
      const other = otherFolderOf(workFolder);
      const mine = remoteOf(rootOf(session), "開く作品");
      const others = remoteOf(rootOf(session), "別の作品");
      await registerAndSettle(session);
      // もう一方の作品にも、記録していない変更を置く（全部を同期していれば送られる）
      await appendFile(path.join(other, "本文", OTHER_EPISODE), "　足した一行。\n", "utf8");
      const mineBefore = (await git(mine, ["rev-parse", "main"])).trim();
      const othersBefore = (await git(others, ["rev-parse", "main"])).trim();
      const otherHead = (await gitWhileRunning(other, ["rev-parse", "HEAD"])).trim();

      const frame = await openEpisode(page, EPISODE, "一話の本文");
      await waitUntil(async () => (await saveButtonText(frame)) === "保存・同期", "右端のボタンが「保存・同期」になる", 60_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（いまの字：「${await saveButtonText(frame)}」／${await describeNotices(session)}）`);
        }
      );
      await waitSaved(frame, "左の字が「保存済み」になる");
      const place = await buttonPlace(frame);

      // Ctrl+S：保存だけ
      await placeCaretAfter(frame, "一話の本文。");
      await page.keyboard.type("キーで保存した字。");
      await waitUntil(async () => (await saveLabel(frame)) !== "保存済み", "打つと「保存済み」が消える");
      expect(await buttonPlace(frame), "状態の字が替わってもボタンは動かない").toEqual(place);
      await page.keyboard.press("ControlOrMeta+s");
      await waitSaved(frame);
      expect(await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).toContain("キーで保存した字。");
      await holdsFor(
        async () => (await dialogText(page)) === undefined && (await git(mine, ["rev-parse", "main"])).trim() === mineBefore,
        "Ctrl+S のあと、確認の窓が出ず、送り先も動かない",
        4_000
      );

      // ボタン：保存してから、開いている作品の置き場だけ
      await placeCaretAfter(frame, "キーで保存した字。");
      await page.keyboard.type("押して送る字。");
      await frame.locator("#saveCheck").click();
      let confirm = "";
      await waitUntil(async () => (confirm = (await dialogText(page)) ?? "").includes("か所を同期します"), "確認の窓が出る", 60_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（いまの窓：「${confirm}」／左の字：「${await saveLabel(frame)}」／${await describeNotices(session)}）`);
        }
      );
      expect(confirm).toContain("1か所を同期します");
      expect(confirm).not.toContain(OTHER_TITLE);
      // 窓が出ている時点で、もう保存は済んでいる
      expect(await readFile(path.join(session.manuscriptFolder, EPISODE), "utf8")).toContain("押して送る字。");
      await pressDialogButton(page, "同期する");

      await waitUntil(async () => (await git(mine, ["rev-parse", "main"])).trim() !== mineBefore, "開いている作品の送り先に届く", 60_000).catch(
        async (error: unknown) => {
          throw new Error(`${String(error)}（${await describeNotices(session)}）`);
        }
      );
      const sent = await git(mine, ["-c", "core.quotepath=false", "show", `main:本文/${EPISODE}`]);
      expect(sent).toContain("キーで保存した字。押して送る字。");

      // もう一方の作品には何も起きない
      await holdsFor(
        async () =>
          (await git(others, ["rev-parse", "main"])).trim() === othersBefore &&
          (await gitWhileRunning(other, ["rev-parse", "HEAD"])).trim() === otherHead,
        "もう一方の作品は記録も送信もされない",
        4_000
      );
      expect(await porcelainLines(other), "もう一方の作品の変更は、記録待ちのまま残る").not.toEqual([]);
      expect((await notificationTexts(page)).join("\n")).not.toContain(OTHER_TITLE);
      expect(await saveButtonText(frame)).toBe("保存・同期");
      expect(await buttonPlace(frame)).toEqual(place);
    },
    launchOptions()
  );
}, 300_000);

test("同期先の無い作品では、右端は［保存］のままで、押しても同期の窓は出ない", async () => {
  await withVsCode("同期先の無い作品の［保存］", [{ name: EPISODE, text: `${FIRST_LINE}\n` }], async ({ page }) => {
    const frame = await openEpisode(page, EPISODE, "一話の本文");
    await waitUntil(async () => (await saveButtonText(frame)) === "保存済み", "右端が「保存済み」になる", 30_000);
    await placeCaretAfter(frame, "一話の本文。");
    await page.keyboard.type("続き。");
    await waitUntil(async () => (await saveButtonText(frame)) === "保存", "打つと「保存」になる");
    await frame.locator("#saveCheck").click();
    await waitUntil(async () => (await saveButtonText(frame)) === "保存済み", "押すと「保存済み」になる");
    await holdsFor(async () => (await dialogText(page)) === undefined, "確認の窓が出ない", 3_000);
  });
}, 180_000);
