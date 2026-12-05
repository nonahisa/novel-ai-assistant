/**
 * 縦書きと横書きを切り替えたあとも、Ctrl+V で貼れる（画面の自動テスト。設計書6.25.2・6.113）。
 *
 * 作者の手の確かめ（2026-12-05、Marketplace の 1.6.1・変換中の線＝右）で
 * 「ペーストは縦書きと横書きを切り替えると入らなくなりました」と出た再現。
 *
 * 何を見張るか：
 * - 設定「変換中の線」が右でも左でも、横書きで開いて貼れる → 縦書きにして貼れる → 横書きへ戻して貼れる
 * - 縦書きで開いたときも同じ（右なら最初が右傍線の入力欄）
 *
 * **Ctrl+V は VS Code を通る。** WebView の中の Ctrl+V は WebView が止めて VS Code へ送り、
 * VS Code の貼り付けが WebView の中で document.execCommand("paste") を呼ぶ（Electron のとき。
 * pre/index.html の handleInnerKeydown と execCommand の受け）。窓の無いブラウザに画面だけを
 * 載せた試しでは Ctrl+V はどの順でも貼れ、ページからの execCommand("paste") はブラウザが断る
 * （2026-12-05）ので、本物の VS Code で確かめる。作者の手では、切り替えずに貼ると入り、
 * 切り替えたあとは入らなかった（2026-12-05）。
 *
 * **作者の原稿は使わない。AI は呼ばない。** OS のクリップボードを使うので、走らせたあと前の中身へ戻す。
 */
import type { Frame } from "playwright-core";
import { expect, test } from "vitest";
import { clickToolButton, openEpisode } from "./support/manuscriptFrame";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";

const EPISODE = "001_貼り付けと向き.md";
const MARKER = "朝の駅は静かだった。";
const TEXT = `　${MARKER}\n　改札を抜けて、白い息を吐いた。\n`;
const PASTE = "【貼】";

/** いま字を受け持っている面（右傍線の入力欄／組んで書く面／打つ面）と、その字 */
async function activeFace(frame: Frame): Promise<{ face: string; text: string; state: string }> {
  return frame.evaluate(() => {
    const body = document.body.classList;
    const face = body.contains("rline") ? "rline" : body.contains("compose") ? "compose" : "write";
    const el = document.getElementById(face);
    const text =
      face === "write"
        ? (el as HTMLTextAreaElement | null)?.value ?? ""
        : (el?.textContent ?? "").replace(/​/g, "");
    const active = document.activeElement;
    /*
      **VS Code の貼り付けは、WebView の中で document.execCommand("paste") を呼ぶ**
      （pre/index.html の execCommand の受け）。Chromium はこの命令を、DOM の選択が
      書ける所（contenteditable・EditContext の欄）にあるときだけ通す。焦点とは別に、
      選択がどこにあるか・命令が通る状態かを残す（原因の切り分けのため）
    */
    const selection = document.getSelection();
    const anchor = selection?.anchorNode ?? null;
    const anchorElement = anchor ? (anchor.nodeType === 1 ? (anchor as Element) : anchor.parentElement) : null;
    const owner = anchorElement?.closest("[id]");
    let pasteEnabled = "読めない";
    try {
      pasteEnabled = String(document.queryCommandEnabled("paste"));
    } catch (error) {
      pasteEnabled = `例外：${String(error)}`;
    }
    return {
      face,
      text,
      state: JSON.stringify({
        body: document.body.className,
        active: active ? active.id || active.tagName : "なし",
        selection: anchor
          ? { in: owner ? owner.id : anchorElement?.tagName ?? "?", connected: anchor.isConnected, collapsed: selection?.isCollapsed }
          : "無し",
        pasteEnabled,
        note: document.getElementById("note")?.textContent ?? "",
      }),
    };
  });
}

function countPaste(text: string): number {
  return text.split(PASTE).length - 1;
}

/** いまの面を押して Ctrl+V。貼れたかを数で返す（待っても増えなければ false） */
async function pasteOnce(session: E2ESession, frame: Frame, label: string, log: string[]): Promise<boolean> {
  const before = await activeFace(frame);
  await frame.locator(`#${before.face}`).click();
  // 押した直後（貼る直前）の焦点と選択も残す
  const clicked = await activeFace(frame);
  await session.page.keyboard.press("ControlOrMeta+KeyV");
  const ok = await waitUntil(
    async () => countPaste((await activeFace(frame)).text) > countPaste(before.text),
    `${label}：貼った字が面に入る`,
    5_000
  )
    .then(() => true)
    .catch(() => false);
  const after = await activeFace(frame);
  log.push(`${label}：面=${before.face} 貼れた=${ok ? "はい" : "いいえ"} 貼る直前=${clicked.state} 貼ったあと=${after.state}`);
  return ok;
}

/** 開く → 貼る → 向きを変える → 貼る → 向きを戻す → 貼る。どれか貼れなければ落とす（3回とも記録してから） */
async function pasteAcrossDirections(session: E2ESession): Promise<void> {
  const { app, page } = session;
  const clipboardBefore = await app.evaluate(({ clipboard }) => clipboard.readText()).catch(() => "");
  const log: string[] = [];
  try {
    await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), PASTE);
    const frame = await openEpisode(page, EPISODE, MARKER);
    const results: boolean[] = [];
    results.push(await pasteOnce(session, frame, "切り替える前", log));
    await clickToolButton(frame, "dir");
    await page.waitForTimeout(500);
    results.push(await pasteOnce(session, frame, "1回切り替えたあと", log));
    await clickToolButton(frame, "dir");
    await page.waitForTimeout(500);
    results.push(await pasteOnce(session, frame, "2回切り替えたあと", log));
    expect(results, log.join("\n")).toEqual([true, true, true]);
  } finally {
    await app.evaluate(({ clipboard }, value) => clipboard.writeText(value), clipboardBefore).catch(() => undefined);
  }
}

for (const line of ["right", "left"] as const) {
  for (const vertical of [false, true]) {
    test(`変換中の線＝${line === "right" ? "右" : "左"}・${vertical ? "縦" : "横"}書きで開き、縦横を2回切り替えても毎回 Ctrl+V で貼れる`, async () => {
      await withVsCode(
        `貼り付けと向き・${line}・${vertical ? "縦" : "横"}`,
        [{ name: EPISODE, text: TEXT }],
        pasteAcrossDirections,
        { settings: { "novelai.compositionLine": line, "novelai.manuscriptEditor.vertical": vertical } }
      );
    }, 180_000);
  }
}
