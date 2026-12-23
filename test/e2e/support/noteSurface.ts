/**
 * 原稿（note）の書く面（設計書6.69）を押すテストの共通の部品。
 * 見本の話は呼ぶ側が持ち、ここは開く・打つ・保存を待つ・画面の字を読むだけ。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CDPSession, Frame } from "playwright-core";
import { openEpisode } from "./manuscriptFrame";
import type { E2ESession, LaunchOptions } from "./vscodeApp";
import { waitUntil } from "./wait";

/** `.md` を原稿（note）で開く起こし方。設定を足すときは settings に渡す */
export function noteLaunch(settings: Record<string, unknown> = {}): LaunchOptions {
  return {
    settings: {
      "workbench.editorAssociations": { "*.md": "novelai.manuscriptEditorNote" },
      // 見本の題とファイル名は違うことが多い。保存のたびに訊く知らせが重ならないように切る（訊く試しは settings で上書き）
      "novelai.noteEditor.titleToFileName": "off",
      ...settings,
    },
  };
}

/** 話を開き、書く面の上の列（書式のボタン）が出るまで待つ */
export async function openNoteEpisode(session: E2ESession, fileName: string, expected: string): Promise<Frame> {
  const frame = await openEpisode(session.page, fileName, expected);
  await waitUntil(async () => (await frame.locator("#noteBar").count()) === 1, "原稿（note）の上の列が出る", 15_000);
  return frame;
}

export function noteFile(session: E2ESession, fileName: string): string {
  return path.join(session.manuscriptFolder, fileName);
}

/** 保存して、ファイルが want になるのを待つ（保存の押し損じに備えて3回まで押し直す） */
export async function saveNoteUntil(session: E2ESession, fileName: string, want: string, label: string): Promise<void> {
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    await session.page.keyboard.press("ControlOrMeta+KeyS");
    try {
      await waitUntil(
        async () => {
          // 書き戻しの途中はファイルが一瞬無い（退避 → 作り直し）。読めなければ次の回で見る
          const bytes = await readFile(noteFile(session, fileName), "utf8").catch(() => undefined);
          if (bytes !== undefined) last = bytes.replace(/\r\n/g, "\n");
          return last === want;
        },
        `${label}（${attempt}回目）`,
        8_000
      );
      return;
    } catch {
      /* 押し直す */
    }
  }
  throw new Error(`${label}：ファイルが望みの字になりません（ファイル：${JSON.stringify(last)}）`);
}

/** 変換を1回：途中の字を見せてから確定する（日本語入力の合図の順番） */
export async function composeInto(cdp: CDPSession, text: string): Promise<void> {
  await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await new Promise((resolve) => setTimeout(resolve, 80));
  await cdp.send("Input.insertText", { text });
  await new Promise((resolve) => setTimeout(resolve, 200));
}

/** 書く面の字（隠した記号を含む） */
export async function noteShownText(frame: Frame): Promise<string> {
  return frame.evaluate(() => document.getElementById("compose")?.textContent ?? "");
}
