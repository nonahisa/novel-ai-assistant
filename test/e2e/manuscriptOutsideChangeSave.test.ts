/**
 * 原稿エディターで打って保存していない間に、外（ほかの編集ソフト・同期のソフト）が同じ話を書き換えたあと、
 * Ctrl+S を押しても、外の変更も打った字も失わない（原稿を壊さない。設計書6.25.7）。
 *
 * Ctrl+S は、製品の保存と VS Code 本体の保存の両方に届く。どちらも VS Code の書く口を通り、外で変わっていれば断られる
 * ——ただし VS Code（1.141.0）は、更新時刻が新しくても**大きさが同じなら変わっていないとみなして書く**。原稿では
 * 「雨」を「雪」に直すだけで大きさが同じになるので、分けて見る。その版は保存の前に控え、保存のあとで知らせる。
 * 控えるために見てから VS Code が書くまでの、わずかな間に外が変わった分は守れない（ここでも見ていない）。
 *
 * 作者の原稿は使わない。AI・GitHub は呼ばない。
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { composeText, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { dialogText, notificationTexts, tabIsDirty } from "./support/workbenchDom";

const EPISODE = "001_外で変わる.txt";
const TEXT = "雨の降る駅。\n二の行。\n終わりの行。\n";
const TYPED = "打った字";

const lf = (text: string): string => text.replace(/\r\n/gu, "\n");

/** `.novelai-recovery` の控えの中身（作品のフォルダーの下のどこにあっても拾う） */
async function recoveries(session: E2ESession): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(session.workFolder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.parentPath.includes(".novelai-recovery")) continue;
    found.push(lf(await readFile(path.join(entry.parentPath, entry.name), "utf8").catch(() => "")));
  }
  return found;
}

/** 打って、外で書き換え、Ctrl+S を押した所まで */
async function typeThenChangedOutside(session: E2ESession, outside: string) {
  const { page } = session;
  const file = path.join(session.manuscriptFolder, EPISODE);
  const frame = await openEpisode(page, EPISODE, "二の行。");
  await placeCaretAfter(frame, "二の行。");
  await page.keyboard.insertText(TYPED);
  await waitUntil(() => tabIsDirty(page, EPISODE), "未保存の印が付く");
  // 更新の時刻が確かに新しくなるまで空ける
  await page.waitForTimeout(1_500);
  await writeFile(file, outside, "utf8");
  await page.waitForTimeout(3_000);
  expect(await tabIsDirty(page, EPISODE), "保存する前に、未保存でなくなった（見たい場面になっていない）").toBe(true);
  await placeCaretAfter(frame, TYPED);
  await page.keyboard.press("ControlOrMeta+KeyS");
  await page.waitForTimeout(4_000);
  const now = lf(await readFile(file, "utf8"));
  console.log(
    `外の変更と保存：ファイル=${JSON.stringify(now)}／未保存=${await tabIsDirty(page, EPISODE)}／知らせ=${JSON.stringify(await notificationTexts(page))}／窓=${JSON.stringify(await dialogText(page))}／控え=${JSON.stringify(await recoveries(session))}`
  );
  return { frame, file, now };
}

test("大きさの変わる外の変更は、Ctrl+S で上書きされず、打った字は画面に残る", async () => {
  await withVsCode("外の変更（大きさが変わる）", [{ name: EPISODE, text: TEXT }], async (session) => {
    const outside = TEXT.replace("雨の降る駅。", "雪の降る港の駅。");
    const { frame, file } = await typeThenChangedOutside(session, outside);
    await holdsFor(async () => lf(await readFile(file, "utf8")) === outside, "外の変更がファイルに残る", 4_000);
    expect(await composeText(frame), "打った字が画面に残る").toContain(TYPED);
  });
}, 180_000);

test("大きさの同じ外の変更も、Ctrl+S で失われない（ファイルか控えに残る）。打った字も残る", async () => {
  await withVsCode("外の変更（大きさが同じ）", [{ name: EPISODE, text: TEXT }], async (session) => {
    const outside = TEXT.replace("雨", "雪");
    expect(Buffer.byteLength(outside), "大きさが同じ").toBe(Buffer.byteLength(TEXT));
    const { page } = session;
    const { frame, now } = await typeThenChangedOutside(session, outside);
    expect(await composeText(frame), "打った字が画面に残る").toContain(TYPED);
    const told = (await notificationTexts(page)).filter((text) => text.includes("ほかのソフトが書き換えた"));
    expect(now.includes("雪の降る駅") || (await recoveries(session)).includes(outside), `外の変更が、ファイルにも控えにも無い：${JSON.stringify(now)}`).toBe(true);
    expect(told, "控えたことを知らせる").toHaveLength(1);
  });
}, 180_000);

test("ふつうの保存と、外の変更を読み直したあとの保存では、何も知らせず、控えも作らない", async () => {
  await withVsCode("外の変更（知らせない）", [{ name: EPISODE, text: TEXT }], async (session) => {
    const { page } = session;
    const file = path.join(session.manuscriptFolder, EPISODE);
    const fileHas = (text: string) => async (): Promise<boolean> => lf(await readFile(file, "utf8").catch(() => "")).includes(text);
    const quiet = async (when: string): Promise<void> => {
      await page.waitForTimeout(1_500);
      expect((await notificationTexts(page)).filter((text) => text.includes("ほかのソフトが書き換えた")), when).toEqual([]);
      expect(await recoveries(session), when).toEqual([]);
    };
    const frame = await openEpisode(page, EPISODE, "二の行。");
    await placeCaretAfter(frame, "二の行。");
    for (const typed of ["一回目", "二回目"]) {
      await page.keyboard.insertText(typed);
      await page.keyboard.press("ControlOrMeta+KeyS");
      await waitUntil(fileHas(typed), `${typed}がファイルに入る`, 15_000);
      await quiet(`${typed}の保存`);
    }
    // 未保存の字が無いときの外の変更は、VS Code が読み直す
    await writeFile(file, (await readFile(file, "utf8")).replace("雨", "雪"), "utf8");
    await waitUntil(async () => (await composeText(frame)).includes("雪の降る駅"), "外の変更が画面に出る", 20_000);
    await placeCaretAfter(frame, "二回目");
    await page.keyboard.insertText("三回目");
    await page.keyboard.press("ControlOrMeta+KeyS");
    await waitUntil(fileHas("三回目"), "三回目がファイルに入る", 15_000);
    await quiet("読み直したあとの保存");
    expect(lf(await readFile(file, "utf8"))).toBe("雪の降る駅。\n二の行。一回目二回目三回目\n終わりの行。\n");
  });
}, 180_000);
