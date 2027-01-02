/**
 * 話を開いて、読み終わる前に別の話へ移ると、裏の画面が焦点を取り、打った字が裏の話に入った
 * （ノートPC、2027-01-02）。字は、いつも前に見えている話に入る。
 *
 * 1. 読み込みを遅らせて必ず起こす（画面から拡張機能への最初の便 `ready` を遅らせる。テストの側だけ）
 * 2. 遅らせずに、一覧から開く・挿入・追加のそれぞれで、移った先（文字の画面・原稿エディター）へ打ち続ける。
 *    「裏の画面の焦点」で始まる行に、どこへ何字入ったか・焦点が移った時刻・保存の前後の中身を出す
 *
 * VS Code のログと動作の記録は、消える前に写真の置き場（`NOVELAI_E2E_PHOTOS`）へ写す。
 */
import { cp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Frame, Page } from "playwright-core";
import { expect, test } from "vitest";
import { manuscriptFrames, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { answerInput, runCommand, waitForQuickInput } from "./support/quickInput";
import { collapseSidebarPane, expandTreeRow, showSidebar, SIDEBAR_LAUNCH, treeContextMenu, treeRow, waitTreeSettled } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { activateTab, activeTabNames, dialogText, focusTextEditor, pressDialogButton, quickOpen, tabIsDirty, tabNamesInclude, textEditorVisibleText } from "./support/workbenchDom";

const LATE = { name: "第2話_遅い.txt", text: "二話の本文。\n" };
const FRONT_MARKER = "一話の本文。";
const READY_DELAY_MS = 4_000;
const TYPED = "前に足した字";
const ASSOCIATIONS = { "workbench.editorAssociations": { "*.txt": "novelai.manuscriptEditor", "*.md": "default" } };
const OUT = process.env.NOVELAI_E2E_PHOTOS || path.join(tmpdir(), "novelai-e2e-screenshots");

/** 全部の外枠で、`ready` を遅らせる。枠ができる前に置く */
async function delayReady(session: E2ESession): Promise<void> {
  await session.app.context().addInitScript(`(() => {
    if (location.protocol !== "vscode-webview:" || !/\\/index\\.html$/.test(location.pathname)) return;
    self.__e2eDelayTypes = new Map([["ready", ${READY_DELAY_MS}]]);
  })();`);
}
const contentOf = (frame: Frame): Promise<string> =>
  frame
    .evaluate(() => `${(document.getElementById("write") as HTMLTextAreaElement | null)?.value ?? ""}\n${document.getElementById("compose")?.textContent ?? ""}`)
    .catch(() => "");
/** 原稿エディターの面の中身。`front` は前の話（一話）か、それ以外（裏の話）か */
async function paneTexts(page: Page, front: boolean): Promise<string[]> {
  const all = await Promise.all((await manuscriptFrames(page)).map(contentOf));
  return all.filter((text) => text.includes(FRONT_MARKER) === front);
}
const onDisk = (session: E2ESession, name: string): Promise<string> => readFile(path.join(session.manuscriptFolder, name), "utf8").catch(() => "（無い）");

/** VS Code のログと動作の記録を写す。写せなくても試験は続ける */
async function keepLogs(session: E2ESession, label: string): Promise<void> {
  const to = path.join(OUT, `lateFocus_${label}_${Date.now()}`.replace(/[\\/:*?"<>|\s]/g, "_"));
  await cp(path.join(session.root, "user-data", "logs"), path.join(to, "logs"), { recursive: true }).catch(() => undefined);
  await cp(path.join(session.workFolder, ".aiwriter", "logs"), path.join(to, "actions"), { recursive: true }).catch(() => undefined);
  await session.page.screenshot({ path: path.join(to, "screen.png") }).catch(() => undefined);
  console.log(`裏の画面の焦点：ログの写し ${to}`);
}

test.each([
  ["組んで書く", {}],
  ["右傍線", { "novelai.compositionLine": "right" }],
])("読み込みの途中で別の話へ移って打つと、字は前の話に入り、裏の話は変わらない（%s）", async (label, settings) => {
  const front = { name: "第1話_前.md", text: `${FRONT_MARKER}\n` };
  await withVsCode(
    `遅い読み込みと別のタブ・${label}`,
    [front, LATE],
    async (session) => {
      const { page } = session;
      await quickOpen(page, front.name);
      await waitUntil(async () => (await textEditorVisibleText(page)).includes(FRONT_MARKER), "前の話が文字の画面で出る", 20_000);
      await delayReady(session);
      await quickOpen(page, LATE.name);
      await waitUntil(async () => tabNamesInclude(await activeTabNames(page), LATE.name), "遅い話のタブが前に出る", 20_000);
      await activateTab(page, front.name);
      await focusTextEditor(page);
      await page.keyboard.press("ControlOrMeta+End");
      const loaded = async (): Promise<boolean> => (await paneTexts(page, false)).some((text) => text.includes("二話の本文。"));
      expect(await loaded(), "遅い話がもう読み終わっていて、場面になっていない").toBe(false);
      await waitUntil(loaded, "裏で遅い話が読み終わる", 30_000);
      await page.waitForTimeout(700);

      await page.keyboard.insertText(TYPED);
      await page.waitForTimeout(1_500);
      const seen = {
        frontDirty: await tabIsDirty(page, front.name),
        lateDirty: await tabIsDirty(page, LATE.name),
        front: (await textEditorVisibleText(page)).includes(TYPED),
        late: (await paneTexts(page, false)).some((text) => text.includes(TYPED)),
      };
      await page.keyboard.press("ControlOrMeta+KeyS");
      await page.waitForTimeout(1_500);
      console.log(
        `裏の画面の焦点（遅らせた・${label}）：${JSON.stringify({ 未保存: seen, 保存のあと: { 前: await onDisk(session, front.name), 裏: await onDisk(session, LATE.name) } })}`
      );
      await keepLogs(session, `遅らせた_${label}`);
      expect(seen).toEqual({ frontDirty: true, lateDirty: false, front: true, late: false });
      expect(await onDisk(session, LATE.name)).toBe(LATE.text);

      // タブを押して戻れば、そのまま打てる
      await activateTab(page, LATE.name);
      // 右傍線の面では本文が #rline にあるので、#compose だけを待つ frontFrameShowing は使えない
      await waitUntil(async () => tabNamesInclude(await activeTabNames(page), LATE.name) && (await paneTexts(page, false)).some((text) => text.includes("二話の本文。")), "遅い話が前に出る", 20_000);
      await page.waitForTimeout(700);
      await page.keyboard.insertText("戻って足した字");
      await waitUntil(() => tabIsDirty(page, LATE.name), "戻って打った字が、その話に入る", 15_000);
    },
    { settings: { ...ASSOCIATIONS, ...settings } }
  );
}, 180_000);

const TYPE_COUNT = 90;
const letter = (at: number): string => String.fromCharCode(0x9f00 + at);
const countIn = (texts: readonly string[]): number[] => Array.from({ length: TYPE_COUNT }, (_, at) => at).filter((at) => texts.some((text) => text.includes(letter(at))));
/** 番号の並びを「0-12, 20」の形にまとめる */
const ranges = (list: readonly number[]): string =>
  list.reduce<number[][]>((groups, at) => {
    const last = groups.at(-1);
    if (last && last[1] === at - 1) last[1] = at;
    else groups.push([at, at]);
    return groups;
  }, []).map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(", ") || "なし";

/** 本体の側で見た焦点。WebView なら、見えているか隠れているか */
const focusNow = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!active) return "なし";
    if (active.tagName !== "IFRAME") return active.tagName === "BODY" ? "BODY" : active.closest(".monaco-editor") ? "文字の画面" : active.tagName;
    return getComputedStyle(active).visibility === "hidden" ? "隠れた WebView" : "見えている WebView";
  });

const OPENERS = ["一覧", "挿入", "追加"] as const;
const PLACES = ["文字の画面", "原稿エディター"] as const;
test.each(OPENERS.flatMap((how) => PLACES.map((place) => [how, place] as const)))(
  "話を開いてすぐ別の話へ移って打ち続けても、字は裏の話に入らない（%s→%s）",
  async (how, place) => {
    const front = { name: place === "文字の画面" ? "第1話_前.md" : "第1話_前.txt", text: `${FRONT_MARKER}\n` };
    await withVsCode(
      `開いてすぐ別の話へ・${how}・${place}`,
      [front, LATE],
      async (session) => {
        const { page } = session;
        let frame: Frame | undefined;
        if (place === "文字の画面") {
          await quickOpen(page, front.name);
          await waitUntil(async () => (await textEditorVisibleText(page)).includes(FRONT_MARKER), "前の話が文字の画面で出る", 20_000);
        } else {
          frame = await openEpisode(page, front.name, FRONT_MARKER);
        }
        const before = new Set(await readdir(session.manuscriptFolder));
        if (how !== "追加") {
          await showSidebar(page, E2E_WORK_TITLE);
          await collapseSidebarPane(page, "AIに相談");
          await expandTreeRow(page, E2E_WORK_TITLE);
          await waitTreeSettled(page);
        }
        // 前の話でないタブが前に出た時刻を、画面の描き直しごとに見る
        const openedAt = async (press: () => Promise<void>): Promise<number> => {
          const appeared = page.evaluate(
            () =>
              new Promise<number>((done) => {
                const look = (): void => {
                  const label = document.querySelector(".editor-group-container .tab.active")?.getAttribute("aria-label") ?? "";
                  if (label && !label.includes("第1話_前")) done(Date.now());
                  else requestAnimationFrame(look);
                };
                look();
              })
          );
          await press();
          return Promise.race([
            appeared,
            page.waitForTimeout(40_000).then((): number => {
              throw new Error("開いた話のタブが前に出ない");
            }),
          ]);
        };
        let shown: number;
        if (how === "一覧") shown = await openedAt(() => treeRow(page, "第2話").click());
        else if (how === "挿入") {
          await treeContextMenu(page, "第2話", "この話の前に挿入");
          await waitForQuickInput(page, "この話の前に挿入", 30_000);
          await answerInput(page, "割り込み");
          await waitUntil(async () => ((await dialogText(page)) ?? "").includes("話数を付け替えます"), "付け替えの確認の窓が出る", 20_000);
          shown = await openedAt(() => pressDialogButton(page, "付け替える"));
        } else {
          await runCommand(page, "新規話数ファイルを追加");
          await page.locator(".quick-input-widget input").first().waitFor({ state: "visible", timeout: 30_000 });
          shown = await openedAt(() => answerInput(page, "第3話_追加.txt"));
        }

        await activateTab(page, front.name);
        if (frame) await placeCaretAfter(frame, FRONT_MARKER);
        else {
          await focusTextEditor(page);
          await page.keyboard.press("ControlOrMeta+End");
        }
        const since = (): number => Date.now() - shown;
        const started = since();
        const focus: string[] = [];
        let last = "";
        for (let at = 0; at < TYPE_COUNT; at++) {
          const now = await focusNow(page);
          if (now !== last) focus.push(`${since()}ms（${at}字目の前）${now}`);
          last = now;
          await page.keyboard.insertText(letter(at));
          await page.waitForTimeout(40);
        }
        const ended = since();
        await page.waitForTimeout(1_500);

        const added = (await readdir(session.manuscriptFolder)).filter((name) => !before.has(name));
        const lateName = how === "一覧" ? LATE.name : (added.find((name) => /割り込み|追加/.test(name)) ?? "（見つからない）");
        const frontIn = countIn([...(await paneTexts(page, true)), ...(place === "文字の画面" ? [await textEditorVisibleText(page)] : [])]);
        const lateIn = countIn(await paneTexts(page, false));
        const dirty = { 前: await tabIsDirty(page, front.name), 裏: await tabIsDirty(page, lateName) };
        await page.keyboard.press("ControlOrMeta+KeyS");
        await page.waitForTimeout(1_500);
        const saved = { 前: ranges(countIn([await onDisk(session, front.name)])), 裏: ranges(countIn([await onDisk(session, lateName)])) };
        const lost = Array.from({ length: TYPE_COUNT }, (_, at) => at).filter((at) => !frontIn.includes(at) && !lateIn.includes(at));
        console.log(
          `裏の画面の焦点（${how}→${place}）：${JSON.stringify({
            開いてから打ち始め: `${started}ms`,
            打ち終わり: `${ended}ms`,
            前に入った字: ranges(frontIn),
            裏に入った字: ranges(lateIn),
            どこにも無い字: ranges(lost),
            焦点: focus,
            未保存の印: dirty,
            保存のあと: saved,
          })}`
        );
        await keepLogs(session, `${how}_${place}`);
        expect(ranges(lateIn), "裏の話に字が入った").toBe("なし");
        expect(ranges(lost), "どこにも入らなかった字がある").toBe("なし");
      },
      { ...SIDEBAR_LAUNCH, settings: { ...SIDEBAR_LAUNCH.settings, ...ASSOCIATIONS } }
    );
  },
  180_000
);
