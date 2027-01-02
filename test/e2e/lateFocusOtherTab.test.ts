/**
 * 読み込みの遅い話を開いて、読み終わる前に別の話のタブへ移ると、裏の画面が焦点を取り、打った字が裏の話に入った
 * （ノートPC、2027-01-02）。字は、いつも前に見えている話に入る。
 *
 * 遅さは、画面から拡張機能への最初の便（`ready`）を遅らせて作る（テストの側だけ）。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { frontFrameShowing, manuscriptFrames } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { activateTab, activeTabNames, focusTextEditor, quickOpen, tabIsDirty, tabNamesInclude, textEditorVisibleText } from "./support/workbenchDom";

const FRONT = { name: "第1話_前.md", text: "一話の本文。\n" };
const LATE = { name: "第2話_遅い.txt", text: "二話の本文。\n" };
const READY_DELAY_MS = 4_000;
const TYPED = "前に足した字";

/** 全部の外枠で、`ready` を遅らせる。枠ができる前に置く */
async function delayReady(session: E2ESession): Promise<void> {
  await session.app.context().addInitScript(`(() => {
    if (location.protocol !== "vscode-webview:" || !/\\/index\\.html$/.test(location.pathname)) return;
    self.__e2eDelayTypes = new Map([["ready", ${READY_DELAY_MS}]]);
  })();`);
}
const lateText = async (session: E2ESession): Promise<string | undefined> => {
  for (const frame of await manuscriptFrames(session.page)) {
    const text = await frame
      .evaluate(() => `${(document.getElementById("write") as HTMLTextAreaElement | null)?.value ?? ""}\n${document.getElementById("compose")?.textContent ?? ""}`)
      .catch(() => "");
    if (text.includes("二話の本文。")) return text;
  }
  return undefined;
};
const onDisk = (session: E2ESession, name: string): Promise<string> => readFile(path.join(session.manuscriptFolder, name), "utf8");

test.each([
  ["組んで書く", {}],
  ["右傍線", { "novelai.compositionLine": "right" }],
])("読み込みの途中で別の話へ移って打つと、字は前の話に入り、裏の話は変わらない（%s）", async (label, settings) => {
  await withVsCode(
    `遅い読み込みと別のタブ・${label}`,
    [FRONT, LATE],
    async (session) => {
      const { page } = session;
      await quickOpen(page, FRONT.name);
      await waitUntil(async () => (await textEditorVisibleText(page)).includes("一話の本文。"), "前の話が文字の画面で出る", 20_000);
      await delayReady(session);
      await quickOpen(page, LATE.name);
      await waitUntil(async () => tabNamesInclude(await activeTabNames(page), LATE.name), "遅い話のタブが前に出る", 20_000);
      await activateTab(page, FRONT.name);
      await focusTextEditor(page);
      await page.keyboard.press("ControlOrMeta+End");
      expect(await lateText(session), "遅い話がもう読み終わっていて、場面になっていない").toBeUndefined();
      await waitUntil(async () => (await lateText(session)) !== undefined, "裏で遅い話が読み終わる", 30_000);
      await page.waitForTimeout(700);

      await page.keyboard.insertText(TYPED);
      await page.waitForTimeout(1_500);
      const seen = {
        frontDirty: await tabIsDirty(page, FRONT.name),
        lateDirty: await tabIsDirty(page, LATE.name),
        front: (await textEditorVisibleText(page)).includes(TYPED),
        late: (await lateText(session))?.includes(TYPED) ?? false,
      };
      console.log(`裏の画面の焦点（${label}）：${JSON.stringify(seen)}`);
      await page.keyboard.press("ControlOrMeta+KeyS");
      await page.waitForTimeout(1_500);
      console.log(`裏の画面の焦点（${label}）：保存のあと 前=${JSON.stringify(await onDisk(session, FRONT.name))} 裏=${JSON.stringify(await onDisk(session, LATE.name))}`);
      expect(seen).toEqual({ frontDirty: true, lateDirty: false, front: true, late: false });
      expect(await onDisk(session, LATE.name)).toBe(LATE.text);

      // タブを押して戻れば、そのまま打てる
      await activateTab(page, LATE.name);
      await frontFrameShowing(page, "二話の本文。", "遅い話が前に出る");
      await page.waitForTimeout(700);
      await page.keyboard.insertText("戻って足した字");
      await waitUntil(() => tabIsDirty(page, LATE.name), "戻って打った字が、その話に入る", 15_000);
    },
    { settings: { "workbench.editorAssociations": { "*.txt": "novelai.manuscriptEditor" }, ...settings } }
  );
}, 180_000);
