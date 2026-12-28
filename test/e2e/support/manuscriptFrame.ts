/**
 * 原稿エディターと校正・メモパネル（どちらも WebView）の中を覗いて押す（設計書6.113）。
 *
 * WebView の中の DOM は**この作品が書いたもの**（`views/manuscriptEditorHtml.ts`・
 * `views/sceneMemoPanelHtml.ts`）なので、VS Code の版では変わらない。
 * VS Code 本体の DOM に頼る部分は `workbenchDom.ts` に分けてある。
 *
 * WebView は2重の iframe（外側 `index.html`・内側 `fake.html`）で、中身は内側にある。
 * Playwright の `page.frames()` は両方を返すので、**中身の目印で見分ける**
 * （URL の形は VS Code の事情なので頼らない）。
 */
import type { Frame, Page } from "playwright-core";
import { waitUntil } from "./wait";
import { delayMessagesToHost, dropMessagesToHost } from "./webviewDrop";
import { quickOpen, webviewLayer, webviewLayers, type WebviewLayer } from "./workbenchDom";

/** 原稿エディターの面（`#surface` を持つ）を全部。2枚目ができていないかを数えるのにも使う */
export async function manuscriptFrames(page: Page): Promise<Frame[]> {
  const found: Frame[] = [];
  for (const frame of page.frames()) {
    const has = await frame
      .evaluate(() => document.getElementById("surface") !== null)
      .catch(() => false);
    if (has) found.push(frame);
  }
  return found;
}

/**
 * 校正・メモパネルを探す（見出し「校正・メモパネル」で始まる面）。
 *
 * **`document.title` では探さない。** パネルが前に出ていると VS Code の窓そのものの
 * 題にも「校正・メモパネル」が入り、ワークベンチを取り違える（実際に踏んだ）。
 */
export async function memoPanelFrame(page: Page): Promise<Frame | undefined> {
  for (const frame of page.frames()) {
    const has = await frame
      .evaluate(() => (document.body?.innerText ?? "").trimStart().startsWith("校正・メモパネル"))
      .catch(() => false);
    if (has) return frame;
  }
  return undefined;
}

/** 組んで書く面（既定の面）に出ている本文 */
export async function composeText(frame: Frame): Promise<string> {
  return frame.evaluate(() => document.getElementById("compose")?.innerText ?? "");
}

/**
 * 字数の内訳（`counts`。上の1行の字数を押すと出る。閉じていても字は読める）と、
 * 本文の下の一言（`note`。10秒で消える）の字。前は下の欄（`#foot`）にあった（設計書6.124.4）
 */
export async function footText(frame: Frame, id: "counts" | "note"): Promise<string> {
  return frame.evaluate((elementId) => document.getElementById(elementId)?.textContent ?? "", id);
}

/**
 * 上の1行の右端にある、保存の状態の字（保存・保存しています…・保存済み・保存できていません）。
 * 同期先のある作品ではボタンが［保存・同期］で固定になり、状態はその左の字（`#saveState`）へ移る
 * （設計書6.124.4）。そのときの「まだ保存していない」は空
 */
export async function saveLabel(frame: Frame): Promise<string> {
  return frame.evaluate(() => {
    const synced = document.getElementById("barRight")?.classList.contains("sync-target") === true;
    return document.getElementById(synced ? "saveState" : "saveCheck")?.textContent ?? "";
  });
}

/** 右端のボタンの字（［保存］の形ならその状態の字、同期先のある作品なら「保存・同期」） */
export async function saveButtonText(frame: Frame): Promise<string> {
  return frame.evaluate(() => document.getElementById("saveCheck")?.textContent ?? "");
}

/** 上の［保存］が「保存済み」になるまで待つ（前の「保存しました（N字）」の代わり） */
export async function waitSaved(frame: Frame, label = "上の［保存］が「保存済み」になる", timeoutMs = 15_000): Promise<void> {
  await waitUntil(async () => (await saveLabel(frame)) === "保存済み", label, timeoutMs).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（いまの字：「${await saveLabel(frame)}」）`);
  });
}

/**
 * クイックオープンで話を開き、原稿エディターの面が本文を描くまで待つ。
 *
 * @param expected 本文に出るはずの文字（描き終わった目印）
 */
export async function openEpisode(page: Page, fileName: string, expected: string): Promise<Frame> {
  await quickOpen(page, fileName);
  /*
    **本文の合う面が1枚だけでも、前に出ていなければ選ばない**（`frontFrameShowing`）。
    中身の同じ話（CRLF と LF の原稿など）を続けて開くと、後ろへ回った面も本文を持ったまま
    残る。前は「2枚あるときだけ前に出ている方を選ぶ」形で、1枚のときは裏の面でも返していた。
    新しい面がまだ本文を描く前に、裏へ回った前の話の面が一瞬 `expected` と同じ字になると
    （打った直後に古い本文が届いて描き直される揺れ。2026-11-02 の調べ）、それを掴み、
    隠れた面を押そうとして30秒で時間切れになった（manuscriptTermsEol、単独で3〜5回に1回）
  */
  return frontFrameShowing(page, expected, `原稿エディターで「${fileName}」の本文が前に出ている面に描かれる`, 30_000);
}

/**
 * 掴んでおいた面が裏へ回っていたら、前に出ている面を探し直して返す（押す・選ぶ直前に使う）。
 *
 * 原稿エディターの面は裏に回っても残る（`retainContextWhenHidden`）ので、掴んだ面の部品も
 * locator は見つかるが、押すと前の iframe が受け止めて30秒押し直す。前に出ていれば同じ面を
 * そのまま返し、出ていなければ本文に `marker` を描いた前の面を `frontFrameShowing` で待つ
 */
export async function frontFrameAgain(page: Page, frame: Frame, marker: string, label: string): Promise<Frame> {
  if ((await frameLayer(page, frame).catch(() => undefined))?.inFront) return frame;
  return frontFrameShowing(page, marker, label);
}

/**
 * 組んで書く面の、`needle` の直後へカーソルを置く（その面へ焦点も移す）。
 *
 * **クリックの座標でなく文字で置く。** 書体や倍率で字の位置が変わっても、
 * 同じ所へ置けるようにするため。
 */
export async function placeCaretAfter(frame: Frame, needle: string): Promise<void> {
  // iframe へ焦点を移す（キーが WebView へ届くようにする）
  await frame.locator("#compose").click();
  const ok = await frame.evaluate((text) => {
    const compose = document.getElementById("compose");
    if (!compose) return false;
    compose.focus();
    const walker = document.createTreeWalker(compose, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + text.length);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return true;
    }
    return false;
  }, needle);
  if (!ok) throw new Error(`組んで書く面に「${needle}」が見つからず、カーソルを置けません`);
}

/**
 * 組んで書く面の、`needle` の直前へカーソルを置く（その面へ焦点も移す）。行の頭へ置くときに使う
 * （`needle` に行の初めの字を渡す。本物の IME の試しで、括弧の対が行の頭でだけ付くのを確かめるため）
 */
export async function placeCaretBefore(frame: Frame, needle: string): Promise<void> {
  await frame.locator("#compose").click();
  const ok = await frame.evaluate((text) => {
    const compose = document.getElementById("compose");
    if (!compose) return false;
    compose.focus();
    const walker = document.createTreeWalker(compose, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return true;
    }
    return false;
  }, needle);
  if (!ok) throw new Error(`組んで書く面に「${needle}」が見つからず、カーソルを置けません`);
}

/**
 * 組んで書く面で、`needle` の字を選ぶ（その面へ焦点も移す）。
 *
 * 見えている字で選ぶ——記法の印（《《 》》など）が組んだ面に出ていなくても、
 * 作者が選ぶのと同じ「見えている語」を選ぶ。`needle` は1つの字の並び
 * （組んだ面の1つの節点の中）にあること
 */
export async function selectText(frame: Frame, needle: string): Promise<void> {
  await frame.locator("#compose").click();
  const ok = await frame.evaluate((text) => {
    const compose = document.getElementById("compose");
    if (!compose) return false;
    compose.focus();
    const walker = document.createTreeWalker(compose, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return true;
    }
    return false;
  }, needle);
  if (!ok) throw new Error(`組んで書く面に「${needle}」が見つからず、選べません`);
}

/**
 * 組んで書く面の選択が畳まれているか（カーソルだけで、字を選んでいないか）。
 *
 * 行へ飛んだあとに**行が選ばれていない**ことを見る（作者の裁定、2026-10-03）。
 * 選ばれていると、そのまま打った字で行が置き換わる。
 */
export async function selectionCollapsed(frame: Frame): Promise<boolean> {
  return frame.evaluate(() => {
    const selection = window.getSelection();
    return !!selection && selection.rangeCount > 0 && selection.isCollapsed;
  });
}

/** 飛んだ行の光り（組んで書く面の `novelai-reveal`）が出ているか */
export async function revealFlashLit(frame: Frame): Promise<boolean> {
  return frame.evaluate(() => {
    const registry = (globalThis as unknown as { CSS?: { highlights?: { has(name: string): boolean } } }).CSS
      ?.highlights;
    return !!registry && registry.has("novelai-reveal");
  });
}

/**
 * いまのカーソルの位置を、**本文の中の文字で**表す（行の字と、その行の中の何字目か）。
 *
 * DOM の節点そのものは、保存のあと描き直されると別物になるので比べられない。
 * 「どの行の、何字目か」なら、描き直されても同じ位置なら同じ値になる。
 */
export async function caretPosition(
  frame: Frame
): Promise<{ lineText: string; column: number } | undefined> {
  return frame.evaluate(() => {
    const compose = document.getElementById("compose");
    const selection = window.getSelection();
    if (!compose || !selection || selection.rangeCount === 0) return undefined;
    const range = selection.getRangeAt(0);
    if (!compose.contains(range.startContainer)) return undefined;
    // 組んで書く面は1行を1つの段落（compose の直下の子）で組む。
    // カーソルを含む段落を「この行」とし、段落の頭からカーソルまでの字数を数える
    let line: Node | null = range.startContainer;
    while (line && line.parentNode !== compose) line = line.parentNode;
    if (!line) return undefined;
    const before = document.createRange();
    before.setStart(line, 0);
    before.setEnd(range.startContainer, range.startOffset);
    return { lineText: line.textContent ?? "", column: before.toString().length };
  });
}

/**
 * 原稿エディターの面のうち、本文に `expected` を描いたものを待って返す。
 *
 * ウィンドウを再読み込みしたあとは面が新しく作り直されるので、前の面は使えない。
 * そのとき探し直すのに使う（`openEpisode` と違い、開く操作はしない）
 */
export async function waitForManuscriptFrame(
  page: Page,
  expected: string,
  label: string,
  timeoutMs = 60_000
): Promise<Frame> {
  let found: Frame | undefined;
  await waitUntil(
    async () => {
      for (const frame of await manuscriptFrames(page)) {
        if ((await composeText(frame).catch(() => "")).includes(expected)) {
          found = frame;
          return true;
        }
      }
      return false;
    },
    label,
    timeoutMs
  );
  if (!found) throw new Error("原稿エディターの面が見つかりません");
  return found;
}

/**
 * WebView の面（内側の枠）が、本体の画面でどう見えているか（`webviewLayer`）。
 * 前に出ているか・重なっている列・その列の見えている幅が分かる
 */
export async function frameLayer(page: Page, frame: Frame): Promise<WebviewLayer> {
  const outer = frame.parentFrame();
  if (!outer) return { inFront: false, groupIndex: -1, visibleWidth: 0, detail: "WebView の外側の枠が無い" };
  return webviewLayer(page, outer.name());
}

/**
 * 原稿エディターの面のうち、本文に `marker` を描いていて、**しかも前に出ている**ものを待って返す。
 *
 * `waitForManuscriptFrame` は「面がある」ことしか見ない。原稿エディターは裏に回っても面が残る
 * （`retainContextWhenHidden`）ので、話を移るキーやタブの切り替えのあとに使うと、移る前から
 * あった裏の面を即座に返す。その面を押すと、前にある面の iframe が押下を受け止めて
 * 30秒押し直す（ノートPC・1.141.0、2026-10-11 の `neighborKeys`）。
 * 時間切れのときは、面と iframe の重なりを文に添える
 */
export async function frontFrameShowing(page: Page, marker: string, label: string, timeoutMs = 20_000): Promise<Frame> {
  let found: Frame | undefined;
  await waitUntil(
    async () => {
      for (const frame of await manuscriptFrames(page)) {
        if (!(await composeText(frame).catch(() => "")).includes(marker)) continue;
        if ((await frameLayer(page, frame).catch(() => undefined))?.inFront) {
          found = frame;
          return true;
        }
      }
      return false;
    },
    label,
    timeoutMs
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（WebView の重なり：${JSON.stringify(await webviewLayers(page))}）`);
  });
  if (!found) throw new Error(`${label}：面が見つかりません`);
  return found;
}

/**
 * 面が前に出て、場所が止まるまで待つ（**裏にあった面・列を移る面を押す直前に使う**）。
 *
 * 裏の面の中身も読めるので、「中身が出た」だけを待って押すと、面が現れた直後に押すことがある。
 * 現れて17〜18ミリ秒で押した回は、押し始めを VS Code の本体が受け、面には離したのだけが届いて
 * クリックにならなかった（2026-12-20、`proposalPanelFromMemoWork`。10回中2回。現れて落ち着いてから
 * 押した5回は全部届いた）。**人には無理な速さ**なので、製品ではなく試験の側で待つ
 */
export async function waitFrameSettled(page: Page, frame: Frame, label: string, timeoutMs = 20_000): Promise<void> {
  let before = "";
  let same = 0;
  await waitUntil(
    async () => {
      const layer = await frameLayer(page, frame).catch(() => undefined);
      same = layer?.inFront === true && layer.detail === before ? same + 1 : 0;
      before = layer?.detail ?? "";
      return same >= 3;
    },
    `${label}が前に出て、場所が止まる`,
    timeoutMs
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}（面：${before}）`);
  });
}

/** 面の中の要素 `id` が `open` の印を持っているか（届かない知らせ `unsent`・控えの帯 `rescue`） */
export async function classOpen(frame: Frame, id: string): Promise<boolean> {
  return frame
    .evaluate((elementId) => document.getElementById(elementId)?.classList.contains("open") === true, id)
    .catch(() => false);
}

/**
 * 上の列の段（作者の決定 2026-11-08。設計書6.25）。1段目の［入力］［出力］［補助］［表示］を
 * 押すと、下にその段が開く。**段の中のボタンは、段を開くまで見えない**（Playwright の
 * `locator.click()` は見えないボタンを押せず、待ったまま時間切れになる）
 */
export type ToolTray = "input" | "output" | "assist" | "view";

/** その段を開く（もう開いていれば何もしない。押し直すと閉じてしまうため） */
export async function openToolTray(frame: Frame, tray: ToolTray): Promise<void> {
  const opened = await frame.evaluate(
    (name) => document.querySelector(".tray.open")?.getAttribute("data-tray") === name,
    tray
  );
  if (!opened) await frame.locator(`#bar .tray-toggle[data-tray="${tray}"]`).click();
  await frame.locator(`.tray[data-tray="${tray}"]`).waitFor({ state: "visible", timeout: 5_000 });
}

/**
 * 段の中のボタン `id` を、その段を開いてから押す。どの段にあるかは画面の HTML から引く
 * （並べ替えのたびにテストの側を直さなくて済むように）
 */
export async function clickToolButton(frame: Frame, id: string): Promise<void> {
  const tray = await frame.evaluate(
    (elementId) => document.getElementById(elementId)?.closest(".tray")?.getAttribute("data-tray") ?? "",
    id
  );
  if (!tray) throw new Error(`上の列の段に #${id} が見つかりません`);
  await openToolTray(frame, tray as ToolTray);
  await frame.locator(`#${id}`).click();
}

/** 控えの帯（「前回、原稿に入らなかった字があります」）の文 */
export async function rescueBarText(frame: Frame): Promise<string> {
  return frame.evaluate(() => document.getElementById("rescueText")?.textContent ?? "").catch(() => "");
}

export async function delayEditsToHost(frame: Frame, delayMs: number): Promise<void> {
  /*
    `dropEditsToHost` と同じ枠で、落とさずに `delayMs` だけ遅らせて渡す（2026-11-02）。
    打った字の便が本体へ着く前に、本体が別の理由（面が前に出た・後ろへ回った）で
    本文を送り直す順を、揺れに頼らず毎回作るため。便どうしの順は変えない
    （同じ長さだけ遅らせるので、先に送った便が先に着く）
  */
  await delayMessagesToHost(frame, ["edit"], delayMs);
}

/**
 * 組んで書く面の字の移り変わりを、面の中で時刻つきで記録し始める（`composeTrace` で読む）。
 * 一度出た字が後で消えていないか（古い本文での描き直し）を、0.1秒の揺れでも取りこぼさずに見る
 */
export async function startComposeTrace(frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const holder = window as unknown as { __e2eTrace?: Array<{ t: number; text: string }> };
    if (holder.__e2eTrace) return;
    const trace: Array<{ t: number; text: string }> = [];
    holder.__e2eTrace = trace;
    const compose = document.getElementById("compose");
    if (!compose) return;
    const record = () => trace.push({ t: Math.round(performance.now()), text: compose.innerText });
    record();
    new MutationObserver(record).observe(compose, { subtree: true, childList: true, characterData: true });
  });
}

/** `startComposeTrace` から今までの記録 */
export async function composeTrace(frame: Frame): Promise<Array<{ t: number; text: string }>> {
  return frame.evaluate(
    () => (window as unknown as { __e2eTrace?: Array<{ t: number; text: string }> }).__e2eTrace ?? []
  );
}

/**
 * 画面から拡張機能へ向かう「打った字の便」（edit）だけを、WebView の外側の枠で落とす。
 *
 * 拡張機能ホストが起動し直して受け手を失った画面（6.25.9）と同じく、便は送られるのに
 * 返事が来ない形を作る。**製品には何も足さない**——VS Code の WebView の外側の枠
 * （`pre/index.html`）は、内側の枠の `postMessage` を MessagePort で本体へ渡すので、
 * テストの側からその枠の MessagePort をくるむ（くるみは起こすときに置く。`webviewDrop.ts`）。画面の状態の書き込み（do-update-state）は
 * 通すので、控えは本物どおり状態に残る。枠はウィンドウの再読み込みで作り直されるので、
 * くるみも消える（拡張機能ホストの再起動では枠は作り直されないので、くるみは残る）
 */
export async function dropEditsToHost(frame: Frame): Promise<void> {
  await dropMessagesToHost(frame, ["edit"]);
}
