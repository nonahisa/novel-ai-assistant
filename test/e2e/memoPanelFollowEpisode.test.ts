/**
 * 校正・メモパネルが、開いている話に連動する（画面の自動テスト。設計書6.40.4・6.113）。
 *
 * 作者の頼み（2026-12-06）：「校正メモパネルですが、開いたエディターに連動しないですね」。
 * 選んだ形は「自動で追う＋固定のピン」。見張ること：
 *
 * 1. 原稿の画面で話のタブを替えると、パネルの上の「いま出している話」が替わる
 *    （原稿の画面は activeTextEditor を持たないので、原稿エディターの側から知る道を通る）
 * 2. ［この話に固定］を入れている間は、話のタブを替えてもパネルは替わらない
 * 3. 外すと、いま前に出ている話へ追いつく
 *
 * 作品をまたぐ切り替えと「焦点を動かさない」は単体テスト
 * （test/unit/features/sceneMemoPanelFollow.test.ts）が見る。
 *
 * 画面の字は `textContent` で待つ（原稿の行は `<p class="line">` で、innerText は行の間を
 * 「\n\n」で返す。2026-12-06 にそれで落ちた）。見出しの字は1行なので、どちらでも同じだが揃える。
 * 話の呼び名（「第1話」など）は作品の形式とファイル名で決まるので決め打ちせず、
 * 「最初の見出しと違う／同じ」で比べる。
 */
import type { Frame, Page } from "playwright-core";
import { test } from "vitest";
import { memoPanelFrame, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { withVsCode } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { activateTab, readTabState } from "./support/workbenchDom";
import { OPEN_SCENE_MEMOS_PRESS } from "./support/keys";

const FIRST = "001_駅.txt";
const SECOND = "002_海.txt";
const FIRST_TEXT = ["　終電を逃した駅のホームに、雨の音だけが残っていた。", "// 駅の場面の付箋", ""].join("\n");
const SECOND_TEXT = ["　朝の海は、思っていたより静かだった。", "// 海の場面の付箋", ""].join("\n");

/** パネルの上の「いま出している作品と話」 */
async function showing(memo: Frame): Promise<string> {
  return memo.evaluate(() => document.getElementById("showing")?.textContent ?? "");
}

async function pinPressed(memo: Frame): Promise<boolean> {
  return memo.evaluate(() => document.getElementById("pin")?.classList.contains("on") === true);
}

/** パネルの面（開き直しで面が替わることがあるので、毎回探し直す） */
async function memoFrame(page: Page): Promise<Frame> {
  let found: Frame | undefined;
  await waitUntil(
    async () => {
      found = await memoPanelFrame(page);
      return found !== undefined;
    },
    "校正・メモパネルの面が見つかる",
    30_000
  );
  return found!;
}

/**
 * パネルの見出し（`#showing`）の移り変わりを、パネルの面の中で全部書き留め始める。
 *
 * 続けて流した回に1度だけ「2話目が前なのに見出しが第1話のまま」で落ちた（2026-12-07）。
 * 外から刻んで読むだけでは「一瞬替わって戻った」か「一度も替わらなかった」かが分からない。
 * 書き換わるたびに呼ばれる見張り（MutationObserver）なら、一瞬の替わりも拾える
 * （`manuscriptSaveCutPasteKeys.test.ts` の［保存］の字と同じ形）。**タブを替える前に**仕込む
 */
async function recordShowing(memo: Frame): Promise<void> {
  await memo.evaluate(() => {
    const target = document.getElementById("showing");
    const start = Date.now();
    const seen: string[] = [`+0ms ${target?.textContent ?? "（#showing が無い）"}`];
    (window as unknown as { __e2eShowingSeen: string[] }).__e2eShowingSeen = seen;
    if (!target) return;
    new MutationObserver(() => seen.push(`+${Date.now() - start}ms ${target.textContent ?? ""}`)).observe(target, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
}

/** 書き留めた見出しの移り変わり。面が作り直されていれば、その旨を返す */
async function showingHistory(page: Page): Promise<string[]> {
  const memo = await memoPanelFrame(page);
  if (!memo) return ["（パネルの面が無い）"];
  return memo.evaluate(
    () =>
      (window as unknown as { __e2eShowingSeen?: string[] }).__e2eShowingSeen ?? [
        "（書き留めが無い：面が作り直されたか、まだ仕込んでいない）",
      ]
  );
}

/** 列ごとのタブの様子を1行にする（どのタブが前か。`*` が前、`!` が焦点のある列） */
async function tabSummary(page: Page): Promise<string> {
  const groups = await readTabState(page).catch(() => []);
  if (groups.length === 0) return "（タブを読めない）";
  return groups
    .map(
      (group, index) =>
        `列${index + 1}${group.active ? "!" : ""}[${group.tabs.map((tab) => `${tab.active ? "*" : ""}${tab.name}`).join(", ")}]`
    )
    .join(" ");
}

/**
 * パネルの見出しが `accept` を満たすまで待ち、そのときの見出しを返す。
 * 落ちたときは、最後に読んだ見出し・見出しの移り変わり・前のタブを文に添える
 * （離れた機械で落ちても原因が読めるように）
 */
async function waitShowing(page: Page, accept: (text: string) => boolean, label: string): Promise<string> {
  let last = "";
  try {
    await waitUntil(
      async () => {
        const memo = await memoPanelFrame(page);
        last = memo ? await showing(memo) : "（パネルの面が無い）";
        return accept(last);
      },
      label,
      20_000
    );
  } catch (error) {
    const history = await showingHistory(page).catch((readError: unknown) => [`（読めない：${String(readError)}）`]);
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}（最後に読んだ見出し：「${last}」／` +
        `見出しの移り変わり：${JSON.stringify(history)}／タブ：${await tabSummary(page)}）`
    );
  }
  return last;
}

test("話のタブを替えると校正・メモパネルの話が替わり、［この話に固定］の間は替わらない", async () => {
  await withVsCode(
    "校正・メモの連動",
    [
      { name: FIRST, text: FIRST_TEXT },
      { name: SECOND, text: SECOND_TEXT },
    ],
    async (session) => {
      const { page } = session;
      // 2話とも原稿の画面で開き、1話目を前に出してからパネルを開く
      await openEpisode(page, SECOND, "朝の海は");
      const first = await openEpisode(page, FIRST, "終電を逃した");
      await placeCaretAfter(first, "終電を逃した");
      await page.keyboard.press(OPEN_SCENE_MEMOS_PRESS);
      await memoFrame(page);
      // 見出しは「作品名　話の呼び名　題」。話が決まると全角の空きで区切られる（作品名だけではない）
      const firstShowing = await waitShowing(
        page,
        (text) => text.includes("　"),
        "パネルを開くと、見出しに作品名と1話目を出す"
      );

      // ── 1. 話のタブを替えると、パネルも替わる ──
      // 替える前に見出しの移り変わりを書き留め始める（落ちたとき「戻った」か「替わらなかった」かを分ける）
      await recordShowing(await memoFrame(page));
      await activateTab(page, SECOND);
      const secondShowing = await waitShowing(
        page,
        (text) => text.includes("　") && text !== firstShowing,
        `2話目のタブを前に出すと、パネルの見出しが「${firstShowing}」から替わる`
      );

      // ── 2. ［この話に固定］の間は替わらない ──
      await (await memoFrame(page)).locator("#pin").click();
      await waitUntil(async () => pinPressed(await memoFrame(page)), "［この話に固定］が入る", 10_000);
      await activateTab(page, FIRST);
      await holdsFor(
        async () => (await showing(await memoFrame(page))) === secondShowing,
        `固定している間は、1話目のタブを前に出しても「${secondShowing}」のまま`,
        3_000
      );

      // ── 3. 外すと、いま前の話（1話目）へ追いつく ──
      await (await memoFrame(page)).locator("#pin").click();
      await waitShowing(
        page,
        (text) => text === firstShowing,
        `固定を外すと、いま前に出ている1話目（「${firstShowing}」）へ追いつく`
      );
    }
  );
});
