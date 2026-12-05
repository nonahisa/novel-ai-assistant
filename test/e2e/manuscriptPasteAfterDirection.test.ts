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
import { appendFile } from "node:fs/promises";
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
  /*
    貼り付けの知らせがどこへ届き、画面の受け口が受け取ったか（受け取ると preventDefault する）。
    捕まえる側（capture）で届いた先を、泡の側（window）で受け取られたかを控える
  */
  await frame.evaluate(() => {
    const w = window as unknown as { __pasteSeen?: string[]; __pasteHooked?: boolean };
    w.__pasteSeen = [];
    if (w.__pasteHooked) return;
    w.__pasteHooked = true;
    // VS Code が WebView の中で execCommand("paste") を呼んだか・その戻り値（親の枠から同じ document を呼ぶ）
    const original = document.execCommand.bind(document);
    (document as unknown as { execCommand: (c: string, u?: boolean, v?: string) => boolean }).execCommand = (
      command: string,
      ui?: boolean,
      value?: string
    ) => {
      const result = original(command, ui, value);
      if (command === "paste") w.__pasteSeen?.push(`execCommand(paste)=${result} 焦点:${document.activeElement?.id || document.activeElement?.tagName}`);
      return result;
    };
    const name = (t: EventTarget | null) => {
      const el = t as Element | null;
      return el && "id" in el ? el.id || el.tagName : String(t);
    };
    document.addEventListener("paste", (e) => w.__pasteSeen?.push(`届いた:${name(e.target)}`), true);
    window.addEventListener("paste", (e) => w.__pasteSeen?.push(`受け取り:${e.defaultPrevented}`));
    document.addEventListener("beforeinput", (e) => w.__pasteSeen?.push(`beforeinput:${(e as InputEvent).inputType}`), true);
    // キーそのものが届いたか（VS Code の WebView は window の keydown で Ctrl+V を止めて VS Code へ送る）
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key.toLowerCase() === "v") w.__pasteSeen?.push(`keydown(捕):${name(e.target)} ctrl=${e.ctrlKey}`);
      },
      true
    );
    window.addEventListener("keydown", (e) => {
      if (e.key.toLowerCase() === "v") w.__pasteSeen?.push(`keydown(泡):止め=${e.defaultPrevented}`);
    });
  });
  await session.page.keyboard.press("ControlOrMeta+KeyV");
  const ok = await waitUntil(
    async () => countPaste((await activeFace(frame)).text) > countPaste(before.text),
    `${label}：貼った字が面に入る`,
    5_000
  )
    .then(() => true)
    .catch(() => false);
  // **二重に入らない**こと（ふだんの道と拡張機能に読んでもらう道の両方で入ると2回分になる）
  await session.page.waitForTimeout(800);
  const after = await activeFace(frame);
  const added = countPaste(after.text) - countPaste(before.text);
  if (ok && added !== 1) log.push(`${label}：貼った字が ${added} 回分入った（1回のはず）`);
  const exactlyOnce = ok && added === 1;
  const seen = await frame.evaluate(() => (window as unknown as { __pasteSeen?: string[] }).__pasteSeen ?? []);
  log.push(`${label}：貼り付けの知らせ=${JSON.stringify(seen)}`);
  log.push(`${label}：面=${before.face} 貼れた=${ok ? "はい" : "いいえ"} 貼る直前=${clicked.state} 貼ったあと=${after.state}`);
  return exactlyOnce;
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
    if (process.env.NOVELAI_E2E_PASTE_PROBE) {
      // 切り分け（記録だけ）：VS Code の画面の外側を押して焦点を外し、面を押し直してから貼る
      await page.locator(".statusbar").first().click();
      await page.waitForTimeout(500);
      await pasteOnce(session, frame, "1回切り替えたあと・外を押して戻って", log);
    }
    await clickToolButton(frame, "dir");
    await page.waitForTimeout(500);
    results.push(await pasteOnce(session, frame, "2回切り替えたあと", log));
    // 記録の全文はファイルにも残せる（落ちたときの出力は行の途中で切られる）
    const logFile = process.env.NOVELAI_E2E_PASTE_LOG;
    if (logFile) await appendFile(logFile, `${log.join("\n")}\n\n`, "utf8");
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
