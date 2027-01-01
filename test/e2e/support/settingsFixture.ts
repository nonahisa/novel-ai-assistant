/**
 * 設定資料（人物の記録）の見本を、製品が読む形で置く・設定資料パネルを探す（設計書6.113）。
 *
 * 人物は `models/character.ts` の `emptyCharacter` に中身を足した形で、
 * ファイル名は製品と同じ `characterFileName` で付ける。**AI は呼ばない。**
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Frame } from "playwright-core";
import { waitUntil } from "./wait";
import { characterFileName, type Character } from "../../../src/models/character";
import { DEFAULT_SETTINGS_DIR } from "../../../src/models/types";
import type { E2ESession } from "./vscodeApp";

/** 作品の設定資料の置き場（登録で作られた `.aiwriter/config.json` の settingsDir） */
export async function settingsFolder(session: E2ESession): Promise<string> {
  const config = JSON.parse(
    await readFile(path.join(session.workFolder, ".aiwriter", "config.json"), "utf8")
  ) as { settingsDir?: string };
  return path.join(session.workFolder, config.settingsDir || "設定");
}

/** 人物の置き場（`設定/characters`） */
export async function charactersFolder(session: E2ESession): Promise<string> {
  return path.join(await settingsFolder(session), "characters");
}

/**
 * 起こす前（`LaunchOptions.prepareWork`）の人物の置き場。登録の前なので config.json はまだ無く、
 * 登録で書かれる既定の置き場（`DEFAULT_SETTINGS_DIR`）を使う
 */
export function defaultCharactersFolder(workFolder: string): string {
  return path.join(workFolder, DEFAULT_SETTINGS_DIR, "characters");
}

/** 人物の記録を、指定の置き場へ製品と同じファイル名で置く。置いた道を返す */
export async function writeCharactersTo(folder: string, characters: readonly Character[]): Promise<string[]> {
  await mkdir(folder, { recursive: true });
  const written: string[] = [];
  for (const character of characters) {
    const file = path.join(folder, characterFileName(character));
    await writeFile(file, JSON.stringify(character, null, 2), "utf8");
    written.push(file);
  }
  return written;
}

/**
 * 設定資料パネルの面（「ルビを追加」のボタン `#apply-ruby` を持つ）。**編集の画面にして返す。**
 * 開いたときに見えるのは読む画面なので（設計書6.125）、作者と同じく［編集］を押す。
 * まだ資料が届いておらず押せないときは undefined（呼ぶ側は待って探し直す）
 */
export async function settingsPanelFrame(session: E2ESession): Promise<Frame | undefined> {
  const frame = await settingsReaderFrame(session);
  if (!frame) return undefined;
  const editing = await frame
    .evaluate(() => {
      if (!document.body.classList.contains("reading")) return true;
      const edit = Array.from(document.querySelectorAll<HTMLButtonElement>("#reader-main .reader-nav button")).find(
        (button) => button.textContent === "編集"
      );
      edit?.click();
      return edit !== undefined;
    })
    .catch(() => false);
  return editing ? frame : undefined;
}

/**
 * 編集の画面の区分（基本・確認・AI・その他）を押す。`name` を渡すと、その資料の詳細に替わってから押す
 * （別の資料を開くと「基本」に戻るので、替わる前に押すと戻されてしまう）
 */
export async function openSettingsSection(frame: Frame, section: "基本" | "確認" | "AI" | "その他", name?: string): Promise<void> {
  if (name !== undefined) await waitSettingsRecord(frame, name);
  const tab = frame.locator("#detail button.section-tab", { hasText: section }).first();
  await tab.click();
  await waitUntil(async () => (await tab.getAttribute("aria-selected")) === "true", `［${section}］が選ばれる`, 10_000);
}

/** 右の詳細が、その資料に替わるまで待つ */
export async function waitSettingsRecord(frame: Frame, name: string): Promise<void> {
  await waitUntil(
    async () => ((await frame.locator("#detail h2").textContent().catch(() => "")) ?? "").startsWith(name),
    `「${name}」の詳細が出る`,
    15_000
  );
}

/** 左の列を「資料の整理」（重複の候補・まとまりの案・反映待ち・ルビの追加）にする。もう出ていればそのまま */
export async function openSettingsTidy(frame: Frame): Promise<void> {
  if (await frame.evaluate(() => document.body.classList.contains("tidying"))) return;
  await frame.locator("#tidy-open").click();
  await frame.locator("#apply-ruby").waitFor({ state: "visible", timeout: 10_000 });
}

/** 畳んである見出し（「名前と読み」「人物の印」「メモ」、確認の行）を開く。開いていればそのまま */
export async function openSettingsFold(frame: Frame, title: string): Promise<void> {
  const fold = frame.locator("#detail details", { has: frame.locator("summary .k", { hasText: title }) }).first();
  await fold.waitFor({ state: "visible", timeout: 15_000 });
  if (await fold.evaluate((node) => (node as HTMLDetailsElement).open)) return;
  await fold.locator("summary").click();
  await waitUntil(async () => fold.evaluate((node) => (node as HTMLDetailsElement).open), `「${title}」が開く`, 10_000);
}

/** 設定資料パネルの面を、見えている画面のまま返す */
export async function settingsReaderFrame(session: E2ESession): Promise<Frame | undefined> {
  for (const frame of session.page.frames()) {
    const has = await frame.evaluate(() => document.querySelector("#apply-ruby") !== null).catch(() => false);
    if (has) return frame;
  }
  return undefined;
}

/** 設定資料パネルの左の一覧に並んでいる行の字 */
export async function settingsListRows(frame: Frame): Promise<string[]> {
  return frame.evaluate(() =>
    Array.from(document.querySelectorAll("#list .item")).map((row) => (row as HTMLElement).innerText.trim())
  );
}
