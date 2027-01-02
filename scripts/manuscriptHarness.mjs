/**
 * 原稿エディターの画面（製品の HTML と台本）を、画面を出さない Edge で開いて押す台本。
 *
 * VS Code を起こさないので、E2E の番を待たずに・作者の画面を取らずに、打つ・消す・変換する・貼るを
 * 何百通りも総当たりできる（1通り 0.2〜0.5秒。6枚並べると228通りで約30秒）。2026-12-20 の原稿（note）の
 * 作り直しで使い、記号が消える・変換の途中の字が余る不具合をこれで見つけた。
 *
 * **見られないもの**：VS Code との打鍵の取り合い・Ctrl+Z・保存・本物の日本語入力（変換は CDP で模す）。
 * ここで通っても、E2E と作者の手の確かめは要る。
 *
 *   import { open, quit } from "<この作業場>/scripts/manuscriptHarness.mjs";
 *   const p = await open("前**太字**後", { note: true });   // note を省くとふつうの原稿の画面。script: true で脚本の画面。vertical: true で縦書き。editDelay: 300 で、打った字の返事を遅らせる。
 *                                                          titleFrom: 3 で頭書きの行の数。inFrame: true で、別の欄（#outside）のある頁の中の枠に開く（焦点を奪わないかを見る）。
 *                                                          scrollbars: true で、スクロールバーの帯を出す（ふだんは出ない）
 *                                                          clipboard: true で、写す（execCommand の copy）を作り物に替える（HARNESS.clip に入る。HARNESS.clipFails = true で
 *                                                          写せないふり）。**写す試験では必ず付ける**——付けないと、作者のクリップボードを書き換える
 *                                                          mac: true で Mac、mac: false で Windows のふり（navigator.platform。⌘ のキーの受け方を見る）
 *                                                          rebase: true で、打った字を製品と同じ「差の当て直し」で文書へ入れる（外の変更と混ざる試験で付ける。
 *                                                          付けないと、画面の本文でそのまま上書きし、外の変更が消えて見える）
 *   await p.page.evaluate(() => window.composeSelect(3, 5)); // 本文の中の位置で選ぶ
 *   await p.ime("書く");                                     // 模した変換
 *   console.log(await p.doc());                              // 文書へ送られた本文
 *   await quit();                                            // 呼ばないと終わらない
 *
 * ほかのブラウザで試すときは、環境変数 NOVELAI_HARNESS_BROWSER に実行ファイルの場所を入れる（VS Code の中の
 * Chromium に近い版で確かめるため。例：%LOCALAPPDATA%\\ms-playwright\\ の chrome-headless-shell.exe）。
 * **画面の流れ（飛び）は、1行だけ試すと見逃す。** 同じ行でも飛ぶ回と飛ばない回があるので、多くの行で数える
 */
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HERE = mkdtempSync(path.join(tmpdir(), "novelai-harness-"));
const require = createRequire(path.join(ROOT, "package.json"));
const esbuild = require("esbuild");
const { chromium } = require("playwright-core");
const stub = { name: "stub", setup(b) {
  b.onResolve({ filter: /^vscode$/ }, () => ({ path: "vscode", namespace: "s" }));
  b.onLoad({ filter: /.*/, namespace: "s" }, () => ({ contents: "module.exports = {}", loader: "js" }));
} };
async function bundle(contents, platform, format, out, globalName) {
  await esbuild.build({ stdin: { contents, resolveDir: ROOT, loader: "ts" }, bundle: true, platform, format, outfile: out, globalName, plugins: [stub], logLevel: "error" });
}
await bundle(`export { buildManuscriptEditorHtml } from "./src/views/manuscriptEditorHtml";`, "node", "cjs", HERE + "/html.cjs");
await bundle(`export { answerNoteFormat } from "./src/features/noteSurfaceHost"; export { NoteImagesLeft } from "./src/features/noteImageHost";`, "node", "cjs", HERE + "/host.cjs");
await bundle(`export { createScreenEditLedger } from "./src/core/screenEditRebase";`, "browser", "iife", HERE + "/rebase.js", "REBASE");
const REBASE = readFileSync(HERE + "/rebase.js", "utf8").replace(/<\/script/g, "<\\/script");
const { buildManuscriptEditorHtml } = require(HERE + "/html.cjs");
const { answerNoteFormat, NoteImagesLeft } = require(HERE + "/host.cjs");
/** 画面と合わせて試す、拡張機能の側の部品（保存したが本文に入ったと分からない画像の控え） */
export { NoteImagesLeft };
let shared = null;
/** スクロールバーの帯が出るほう（Playwright は画面を出さないとき --hide-scrollbars を付けるので、外して別に起こす） */
let barred = null;
const launch = (more) => chromium.launch({ headless: true, ...more, ...(process.env.NOVELAI_HARNESS_BROWSER ? { executablePath: process.env.NOVELAI_HARNESS_BROWSER } : { channel: "msedge" }) });
/** Edge を閉じ、組んだ写しを消す */
export async function quit() {
  await shared?.close();
  await barred?.close();
  rmSync(HERE, { recursive: true, force: true });
}
/** 本文を製品の画面で開く */
export async function open(text, opts = {}) {
  const used = opts.scrollbars ? (barred = barred || (await launch({ ignoreDefaultArgs: ["--hide-scrollbars"] }))) : (shared = shared || (await launch({})));
  const browser = { close: () => page.close() };
  const page = await used.newPage({ viewport: { width: 900, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.exposeFunction("HARNESS_ASK", (m) => { const out = []; answerNoteFormat(m, (r) => out.push(r), (t) => out.push({ type: "x", t })); return out; });
  // 拡張機能が前の画面へ焦点を返す命令（focusActiveEditorGroup）の代わり
  await page.exposeFunction("HARNESS_BACK", () => page.evaluate(() => document.getElementById("outside")?.focus()));
  let html = buildManuscriptEditorHtml("N", "'self'", undefined, { ...(opts.note ? { noteSurface: true } : {}), ...(opts.script ? { scriptSurface: true } : {}) });
  const boot = `<script nonce="N">
  ${opts.mac === undefined ? "" : `Object.defineProperty(navigator, "platform", { get: () => "${opts.mac ? "MacIntel" : "Win32"}" });`}
  window.HARNESS = { doc: ${JSON.stringify(text)}, logs: [], count: 0, front: ${!String(opts.openWhile).startsWith("behind")}, windowKeys: [], sent: [], images: {}, editDelay: ${opts.editDelay ?? 0} };
  function say(m) { return new Promise((done) => setTimeout(() => { window.dispatchEvent(new MessageEvent("message", { data: m, source: ${opts.webviewFrames === true} ? window.parent : null })); done(); }, 5)); }
  function update(seq) { say({ type: "update", front: ${opts.openWhile === "behind-late"} || HARNESS.front, ...(${JSON.stringify(opts.compositionLine ?? "")} ? { compositionLine: ${JSON.stringify(opts.compositionLine ?? "")} } : {}), text: HARNESS.doc, handledSeq: seq, noteLike: ${opts.note === true}, notation: "curly", marks: "", terms: [], hasTerms: false, colors: {}, noteImages: HARNESS.images, noteCover: "", noteTitle: { from: ${opts.titleFrom ?? 0}, hint: "" }, editorMode: false, initialAppearance: HARNESS.count++ === 0 ? { vertical: ${opts.vertical === true}, size: 16, compose: ${opts.compose !== false} } : undefined }); }
  window.HARNESS_SAY = say;
  const ledger = ${opts.rebase === true} ? (() => { ${opts.rebase === true ? REBASE : ""}; return REBASE.createScreenEditLedger(); })() : null;
  ledger?.rememberSent(HARNESS.doc);
  function take(m) {
    if (!ledger) { HARNESS.doc = m.text; return; }
    const decided = ledger.decide(m, HARNESS.doc);
    if (decided.kind !== "apply") { HARNESS.logs.push("当てられない便：" + decided.reason); return; }
    HARNESS.doc = decided.text;
    ledger.rememberApplied(m.text);
    ledger.rememberSent(decided.text);
  }
  if (${opts.clipboard === true}) {
    const nativeExec = document.execCommand.bind(document);
    document.execCommand = (command, ui, value) => {
      if (command !== "copy" && command !== "cut") return nativeExec(command, ui, value);
      const box = document.activeElement;
      if (HARNESS.clipFails || !box || box.tagName !== "TEXTAREA") return false;
      HARNESS.clip = box.value.slice(box.selectionStart, box.selectionEnd);
      return true;
    };
  }
  // 返事の本文を止めて（HARNESS.hold = true）、あとで1つにまとめて返す。本体は120ミリ秒ぶんをまとめて送る。
  // 画面が受けるまで待てる（裏の画面のタイマーは遅れることがあり、決め打ちで待つと先に次の字を打つ）
  window.HARNESS_UPDATE = (text, more) => { HARNESS.doc = text; ledger?.rememberSent(text); return say({ type: "update", text, handledSeq: HARNESS.seq || 0, noteLike: false, notation: "curly", marks: "", terms: [], hasTerms: false, colors: {}, noteImages: {}, editorMode: false, ...more }); };
  window.acquireVsCodeApi = () => ({ getState: () => null, setState: () => {}, postMessage: (m) => {
    if (m.type === "ready") update(0);
    else if (m.type === "edit") setTimeout(() => { take(m); say({ type: "editApplied", seq: m.seq, ok: true }); HARNESS.seq = m.seq; if (!HARNESS.hold) update(m.seq); }, HARNESS.editDelay);
    else if (m.type === "noteFormat" || m.type === "noteTitle") HARNESS_ASK(m).then((rs) => rs.forEach(say));
    else if (m.type === "log") HARNESS.logs.push(m.text);
    else if (m.type === "askFront") { HARNESS.asked = (HARNESS.asked || 0) + 1; say({ type: "front", on: HARNESS.front, answer: true }); if (m.holds && !HARNESS.front) { HARNESS.returned = (HARNESS.returned || 0) + 1; HARNESS_BACK(); } }
    // 答えを台本の側が決める用件（画像の保存など）。HARNESS_SAY(返事) で返す
    else HARNESS.sent.push(m);
  } });
  window.addEventListener("keydown", (e) => HARNESS.windowKeys.push((e.ctrlKey || e.metaKey ? "C-" : "") + (e.shiftKey ? "S-" : "") + (e.altKey ? "A-" : "") + e.code));
  </script>`;
  html = html.replace("<script nonce=\"N\">", () => boot + "<script nonce=\"N\">");
  html = html.replace("vscode.postMessage({ type: \"ready\"", () => "window.composeOff = () => composeLeave(); window.composeRound = () => composeDomToNotation(compose); window.HARNESS_HASH = (t) => textHash(t); window.composeSelect = (a, b) => { composeInvalidate(); composeRestoreCaret({ start: a, end: b }); }; vscode.postMessage({ type: \"ready\"");
  let view = page;
  if (opts.webviewFrames) {
    // VS Code と同じ2重の枠。#outside は本体の側（パレットなど）、#outer は画面の外枠
    await page.setContent("<input id=outside><iframe id=outer style='width:890px;height:840px'></iframe>");
    const outer = await (await page.$("#outer")).contentFrame();
    await outer.setContent("<iframe id=inside style='width:880px;height:800px'></iframe>");
    // 読み込み中に作者がパレットを開いた形（openWhile: "outside"）と、外枠に焦点がある形（"outer"）
    // 別のタブへ移った形（"behind"。"behind-late" は本文の便が出たあとに移った形）：VS Code は裏の画面の入れ物を visibility: hidden にする
    if (String(opts.openWhile).startsWith("behind")) await page.evaluate(() => { document.getElementById("outer").style.visibility = "hidden"; });
    if (opts.openWhile === "outside" || String(opts.openWhile).startsWith("behind")) await page.focus("#outside");
    if (opts.openWhile === "outer") await page.evaluate(() => document.getElementById("outer").contentWindow.focus());
    // VS Code が溜めていた「焦点を入れて」が、中身の読み込みの前に届いた形。裏の外枠が焦点を取る
    if (opts.openWhile === "behind-stolen") await page.evaluate(() => document.getElementById("outer").contentWindow.focus());
    await outer.evaluate((srcdoc) => { document.getElementById("inside").srcdoc = srcdoc; }, html);
    view = await (await outer.$("#inside")).contentFrame();
  } else if (opts.inFrame) {
    await page.setContent("<input id=outside><iframe id=inside style='width:880px;height:800px'></iframe>");
    await page.evaluate((srcdoc) => { document.getElementById("inside").srcdoc = srcdoc; }, html);
    view = await (await page.$("#inside")).contentFrame();
  } else {
    await page.setContent(html);
  }
  await view.waitForFunction(() => document.querySelectorAll("#compose p.line").length > 0 || document.body.classList.contains("rline"), null, { timeout: 8000 }).catch((e) => { throw new Error(e + " " + errors.join("/")); });
  const cdp = await page.context().newCDPSession(page);
  const api = {
    browser, page, view, errors, cdp,
    doc: async () => { await page.waitForTimeout(120); return view.evaluate(() => HARNESS.doc); },
    logs: () => view.evaluate(() => HARNESS.logs),
    note: () => view.evaluate(() => document.getElementById("note").textContent),
    html: () => view.evaluate(() => document.getElementById("compose").innerHTML),
    caret: async (needle, after = true) => view.evaluate(([n, a]) => {
      const c = document.getElementById("compose"); c.focus();
      const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
      for (let x = w.nextNode(); x; x = w.nextNode()) { const i = x.nodeValue.indexOf(n); if (i >= 0) { getSelection().collapse(x, a ? i + n.length : i); return true; } }
      throw new Error("無い " + n); }, [needle, after]),
    sel: () => view.evaluate(() => { const s = getSelection(); const f = (n) => n.nodeType === 3 ? JSON.stringify(n.nodeValue) : n.nodeName + "." + n.className; return s.rangeCount ? f(s.focusNode) + "@" + s.focusOffset + (s.isCollapsed ? "" : " 選択") : "無"; }),
    ime: async (t) => { await cdp.send("Input.imeSetComposition", { text: t, selectionStart: t.length, selectionEnd: t.length }); await page.waitForTimeout(80); await cdp.send("Input.insertText", { text: t }); await page.waitForTimeout(150); },
  };
  return api;
}
