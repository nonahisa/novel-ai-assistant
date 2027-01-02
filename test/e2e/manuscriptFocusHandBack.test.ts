/**
 * 飛んで前に出した原稿の画面が、**作者がそのあと開いた窓から焦点を取り返さない**（設計書6.40）。
 *
 * 前に出すと VS Code は焦点をいったん外枠へ移すので、0.25秒後に「戻っていなければ戻す」を頼む（`takeFocus`）。
 * 遅い機械ではその頼みが、作者がコマンドパレットを開いたあとに届き、パレットを閉じていた（2027-01-01）。
 *
 * **VS Code は起こさない**（画面を出さない Edge）。枠の重なりは VS Code と同じ2重にし、知らせも外枠から送る。
 */
import { afterAll, expect, test } from "vitest";
import type { Frame } from "playwright-core";
import { open } from "../../scripts/manuscriptHarness.mjs";
import { closeHarness, type Harness } from "./support/noteImageHarness";

afterAll(closeHarness, 60_000);

const TEXT = "一行目\n二行目\n三行目\n";

const openFrames = async (): Promise<{ h: Harness; outer: Frame; view: Frame }> => {
  const h = (await open(TEXT, { webviewFrames: true })) as unknown as Harness;
  const view = h.view as Frame;
  await h.page.focus("#outside");
  return { h, view, outer: view.parentFrame()! };
};
/** 外枠から知らせを送る（VS Code の webview と同じ道。送り主が外枠になる） */
const tell = (outer: Frame, message: unknown): Promise<void> =>
  outer.evaluate((m) => (document.getElementById("inside") as HTMLIFrameElement).contentWindow!.postMessage(m, "*"), message);
const jump = async (outer: Frame, view: Frame): Promise<void> => {
  // 前に出すと、VS Code は外枠へ焦点を移す
  await outer.evaluate(() => window.focus());
  await tell(outer, { type: "revealLine", line: 2, caret: "head" });
  await view.waitForFunction(() => document.hasFocus() && document.activeElement?.id === "compose");
};
const backInText = (view: Frame): Promise<unknown> =>
  view.waitForFunction(() => document.hasFocus() && document.activeElement?.id === "compose", null, { timeout: 5_000 });

test("飛んだあとに作者が開いた窓からは取り返さず、そこへ打った字が原稿に入らない", async () => {
  const { h, outer, view } = await openFrames();
  await jump(outer, view);
  await h.page.focus("#outside");
  await tell(outer, { type: "takeFocus" });
  await h.page.waitForTimeout(100);
  await h.page.keyboard.insertText("ルビ");
  expect(await h.page.inputValue("#outside")).toBe("ルビ");
  expect(await h.doc()).toBe(TEXT);
  await h.page.close();
});

const openWhile = async (where: "outer" | "behind" | "behind-late" | "behind-stolen", right = false): Promise<{ h: Harness; outer: Frame; view: Frame }> => {
  const h = (await open(TEXT, { webviewFrames: true, openWhile: where, compose: !right, vertical: right, compositionLine: right ? "right" : undefined })) as unknown as Harness;
  const view = h.view as Frame;
  return { h, view, outer: view.parentFrame()! };
};

/**
 * クイックオープンで話を開くと、VS Code の側の焦点がどこにも入らない（本体の BODY）ことがある（Mac、2027-01-01）。
 * 本文の画面からは「作者がパレットへ移った」と見分けられない。入れないと、打った字がどこにも入らない
 */
test.each([[false, TEXT], [true, TEXT], [false, ""], [true, ""]] as const)("読み込みが終わったとき焦点がどこにも無ければ、本文へ入り、そのまま打てる（右傍線：%s、本文：%j）", async (right, text) => {
  const h = (await open(text, { webviewFrames: true, compose: !right, vertical: right, compositionLine: right ? "right" : undefined })) as unknown as Harness;
  await (h.view as Frame).waitForFunction((id) => document.hasFocus() && document.activeElement?.id === id, right ? "rline" : "compose", { timeout: 5_000 });
  await h.page.keyboard.insertText("印");
  expect(await h.doc()).toContain("印");
  await h.page.close();
});

test("読み込み中に外枠が焦点を持っていれば、いままでどおり本文へ入る", async () => {
  const { h, view } = await openWhile("outer");
  await backInText(view);
  await h.page.close();
});

/** 拡張機能から見ても前に出た（`panel.active`） */
const nowInFront = (view: Frame): Promise<void> => view.evaluate(() => { (window as unknown as { HARNESS: { front: boolean } }).HARNESS.front = true; });
const FACES = [["組んで書く", false], ["右傍線", true]] as const;
const settle = (h: Harness): Promise<void> => h.page.waitForTimeout(400);

/**
 * 読み込みの遅い話を開いたまま別のタブへ移ると、あとから読み込み終えた裏の画面が焦点を取り、前の画面で打った字が
 * 裏の話に入った（ノートPC、2027-01-02）
 */
test.each(FACES.flatMap(([name, right]) => [["behind", name, right], ["behind-late", name, right], ["behind-stolen", name, right]] as const))(
  "裏で読み込みが終わった画面は焦点を取らず、前で打った字はそのまま入る（%s、%s）。前に戻れば本文へ打てる",
  async (where, _name, right) => {
    const { h, outer, view } = await openWhile(where, right);
    await settle(h);
    await h.page.keyboard.insertText("前の字");
    expect(await h.page.inputValue("#outside")).toBe("前の字");
    expect(await h.doc()).toBe(TEXT);

    // VS Code の「焦点を入れて」が、読み込みのあとに届いた形（pre/index.html の focus の受け口）
    await outer.evaluate(() => (document.getElementById("inside") as HTMLIFrameElement).contentWindow!.focus());
    await settle(h);
    // 裏にいる間に届いた本文・飛ぶ知らせ・見た目でも取らない
    await tell(outer, { type: "revealLine", line: 2, caret: "head" });
    await view.evaluate(() => (window as unknown as { HARNESS_UPDATE(t: string, more: unknown): Promise<void> }).HARNESS_UPDATE("一行目\n二行目\n三行目\n四行目\n", { front: false }));
    await tell(outer, { type: "applyAppearance", appearance: { vertical: right, size: 18, compose: true } });
    await settle(h);
    await h.page.keyboard.insertText("続き");
    expect(await h.page.inputValue("#outside")).toBe("前の字続き");
    expect(await h.doc()).not.toContain("続き");

    // タブを押して戻る：VS Code は入れ物を見せて、前に出たと知らせる
    await nowInFront(view);
    await h.page.evaluate(() => {
      document.getElementById("outer")!.style.visibility = "visible";
      (document.activeElement as HTMLElement).blur();
    });
    await tell(outer, { type: "front", on: true });
    await view.waitForFunction((id) => document.hasFocus() && document.activeElement?.id === id, right ? "rline" : "compose", { timeout: 5_000 });
    await h.page.keyboard.insertText("印");
    expect(await h.doc()).toContain("印");
    await h.page.close();
  }
);

/** 右の列の提案パネルなどから、裏・隣の列の話へ飛ぶ。飛ぶ知らせと「前に出た」は、どちらが先に届いても打てる */
test.each(FACES.flatMap(([name, right]) => [["外枠へ移ってから", name, right], ["外枠へ移る前に", name, right]] as const))(
  "飛ぶ知らせが「前に出た」より先に届いても、飛んだ先へ打てる（%s、%s）",
  async (when, _name, right) => {
    const { h, outer, view } = await openWhile("behind", right);
    await settle(h);
    const toOuter = async (): Promise<void> => {
      await nowInFront(view);
      await h.page.evaluate(() => {
        document.getElementById("outer")!.style.visibility = "visible";
        (document.getElementById("outer") as HTMLIFrameElement).contentWindow!.focus();
      });
    };
    if (when === "外枠へ移ってから") await toOuter();
    await tell(outer, { type: "revealLine", line: 2, caret: "head" });
    await h.page.waitForTimeout(50);
    if (when === "外枠へ移る前に") {
      await toOuter();
      await tell(outer, { type: "front", on: true });
    }
    await view.waitForFunction((id) => document.hasFocus() && document.activeElement?.id === id, right ? "rline" : "compose", { timeout: 5_000 });
    await h.page.keyboard.insertText("印");
    expect(await h.doc()).toBe("一行目\n印二行目\n三行目\n");
    await h.page.close();
  }
);

/** 変換中の字を出す（確定しない） */
const composeAs = async (h: Harness, text: string): Promise<void> => {
  await h.cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
};

test.each(FACES)("前の画面で変換している間に裏の話が読み終わっても、変換は切れない（%s）", async (_name, right) => {
  const { h, outer } = await openWhile("behind-late", right);
  await settle(h);
  await h.page.evaluate(() => {
    const log = ((window as unknown as { ends: string[] }).ends = []) as string[];
    document.getElementById("outside")!.addEventListener("compositionend", (event) => log.push((event as CompositionEvent).data));
  });
  await composeAs(h, "へんかん");
  await tell(outer, { type: "update", front: false, text: TEXT, handledSeq: 0, noteLike: false, notation: "curly", marks: "", terms: [], hasTerms: false, colors: {}, noteImages: {}, editorMode: false });
  await tell(outer, { type: "front", on: false });
  await settle(h);
  expect(await h.page.evaluate(() => (window as unknown as { ends: string[] }).ends)).toEqual([]);
  await h.page.keyboard.insertText("変換");
  expect(await h.page.inputValue("#outside")).toBe("変換");
  expect(await h.doc()).toBe(TEXT);
  await h.page.close();
});

test.each(FACES)("この話で変換している間に「前に出た」と届いても、変換は切れない（%s）", async (_name, right) => {
  const h = (await open(TEXT, { webviewFrames: true, compose: !right, vertical: right, compositionLine: right ? "right" : undefined })) as unknown as Harness;
  const view = h.view as Frame;
  await view.waitForFunction((id) => document.hasFocus() && document.activeElement?.id === id, right ? "rline" : "compose", { timeout: 5_000 });
  await composeAs(h, "へんかん");
  for (const on of [true, false, true]) await tell(view.parentFrame()!, { type: "front", on });
  await settle(h);
  await h.page.keyboard.insertText("変換");
  expect(await h.doc()).toBe(`変換${TEXT}`);
  await h.page.close();
});

test("焦点が外枠に残っていたら、本文へ戻す", async () => {
  const { h, outer, view } = await openFrames();
  await jump(outer, view);
  // VS Code と同じ命令で外枠へ移す
  await h.page.evaluate(() => (document.getElementById("outer") as HTMLIFrameElement).contentWindow!.focus());
  expect(await view.evaluate(() => document.hasFocus()), "外枠へ移っていません").toBe(false);
  await tell(outer, { type: "takeFocus" });
  await backInText(view);
  await h.page.close();
});

test("画面は焦点を持っているのに本文の欄だけ外れていたら、本文へ戻す", async () => {
  const { h, outer, view } = await openFrames();
  await jump(outer, view);
  await view.evaluate(() => document.getElementById("compose")?.blur());
  await tell(outer, { type: "takeFocus" });
  await backInText(view);
  await h.page.close();
});
