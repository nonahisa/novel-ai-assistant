/**
 * 設定「変換中の線」が右の面（右傍線の入力欄 #rline）で、本文の場所へ移る（設計書6.25.2・6.25.11）。
 *
 * 作者のふだんの面。「飛ぶ」（提案・校正メモ・F8・相談の［見せて］。届く便はどれも revealLine）と
 * 「探す」が、隠れている打つ面にカーソルを置くだけで、出ている欄は動かなかった（2026-12-24）。
 *
 * 画面へ渡る本物の台本から、飛ぶ・探す・右の入力欄の3つの塊を切り出し、一緒に動かす。
 * 欄は1行＝1列（幅30）で右から並べ、窓には10列だけ入る作り物にする——見える所まで送ったかを数で見る。
 */
import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import { LAST_LINE_NEWLINE_SOURCE } from "../../../src/views/lastLineNewlineScript";

const html = buildManuscriptEditorHtml("nonce", "csp");
const code = html.slice(html.indexOf("<script"));
const block = (name: string): string => {
  const start = code.indexOf(`/* ${name}:start */`);
  const end = code.indexOf(`/* ${name}:end */`);
  expect(start, name).toBeGreaterThan(0);
  expect(end, name).toBeGreaterThan(start);
  return code.slice(start, end);
};

/** 塊の外にある関数を、本物のまま1つずつ切り出す */
const fn = (name: string): string => {
  const found = new RegExp(`^ {2}function ${name}\\([\\s\\S]*?^ {2}\\}$`, "m").exec(code)?.[0];
  expect(found, name).toBeTruthy();
  return found as string;
};
/** 右の面で効くかを見る、塊の外の本物 */
const SHARED = [
  "flushUnsent", "screenText", "askSave", "dictationRefocus", "takeRenameHold", "aloudShow", "aloudPaintWriteMark", "aloudClearWriteMark",
  "keyHandOver", "caretLine", "lineOfOffset",
  "memoLeadLength", "memoCommentEnd", "memoScanLines", "memoStripMark", "memoPartsOf", "memoClassesOf",
];

const LINES = Array.from({ length: 40 }, (_, index) => `${index + 1}行目の文`);
const TEXT = `${LINES.join("\n")}\n`;
const headOf = (line: number): number => LINES.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);

interface Screen {
  revealLine(line: number, caret?: string): void;
  /** 探す欄を開き、語を入れる */
  find(word: string): void;
  findPress(id: "findNext" | "findPrev" | "findClose"): void;
  findCount(): string;
  caret(): number;
  text(): string;
  focused(): string;
  /** 描いた字を全部なめた回数 */
  looked(): number;
  /** 欄の印（クラス）の付いた字 */
  marked(name: string): string;
  /** その行の列が、窓（幅300）の中に入っているか */
  lineInView(line: number): boolean;
  typed(text: string): void;
  compositionStart(): void;
  composing(text: string): void;
  sent: string[];
  note(): string;
  notified(): number;
  /** 置いたタイマーを、その時刻まで進める */
  advance(ms: number): void;
  /** 読み上げが、その範囲を読み始めた・読み終えた */
  readAloud(start: number, end: number): void;
  readDone(): void;
  /** 画面を離れる前の送り（焦点が外へ・閉じる・保存） */
  leave(): void;
  /** 下の［保存］を押した */
  save(): void;
  compositionEnd(): void;
  /** 変換中に Ctrl+/ を押した（キーの見分けは manuscriptEditorKeys.test.ts） */
  memoWhileComposing(): void;
  posted(type: string): Array<Record<string, unknown>>;
  /** 設定「変換中の線」を左へ戻した */
  toLeft(): void;
  /** 外で変わった本文が届いた */
  outside(text: string): void;
  /** 隠れている打つ面のカーソル（カーソルの行・品書きが読む） */
  writeCaret(): number;
  /** 右クリックの［貼り付け］（拡張機能がクリップボードを読んで返す） */
  menuPaste(text: string): void;
  /** Ctrl+V で頼んだクリップボードの字が、拡張機能から届いた */
  pasteReply(text: string): void;
  /** 道具箱のボタンを押して、焦点が欄から外れた */
  pressButton(): void;
  /** VS Code のパレットなど、画面の外へ移る */
  leavePage(): void;
  dictationRefocus(at: number): void;
  renameHold(): { ok: boolean };
  /** ほかの画面から、その位置の字の上へ落とす（null は字の無い物）。受けた回数と、写し・移動の別 */
  drop(at: number, text: string | null): { taken: number; effect: string };
  lockReview(): void;
  /** 欄でキーを押す。戻り値は、欄が受け持ったか（既定の動きを止めたか） */
  key(key: string, modifiers?: Record<string, boolean>): boolean;
}

function screen(options: { blurEndsComposition?: boolean; text?: string } = {}): Screen {
  const run = new Function(
    "env",
    `
    // 語ごとのキーは機械で違う。Mac で流しても同じキーで確かめる
    const navigator = { platform: "Win32" };
    const timers = [];
    let now = 0;
    function setTimeout(fn, ms) { const t = { fn, at: now + (ms || 0) }; timers.push(t); return t; }
    function clearTimeout(t) { const k = timers.indexOf(t); if (k >= 0) timers.splice(k, 1); }
    function advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.splice(timers.indexOf(due), 1);
        now = Math.max(now, due.at);
        due.fn();
      }
      now = until;
    }
    const sent = [];
    const elements = {};
    let active = "rline";
    function makeElement(id) {
      return {
        id, listeners: {}, value: "", textContent: "", innerHTML: "", style: {}, dataset: {},
        scrollLeft: 0, scrollTop: 0, clientWidth: 300, disabled: false,
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        setAttribute() {},
        addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
        fire(type, event) { for (const fn of this.listeners[type] || []) fn(Object.assign({ preventDefault() {}, stopPropagation() {} }, event)); },
        select() {}, contains() { return true; },
        // 隠れている面（打つ面・組んで書く面）は、本物と同じく焦点を受け取らない
        focus() { if (id !== "write" && id !== "compose") { active = id; this.fire("focus"); } },
        blur() { if (active === id) { active = ""; this.fire("blur"); if (id === "rline" && env.blurEndsComposition) fireContext("compositionend"); } },
        querySelector() { return null; }, querySelectorAll() { return []; },
        getBoundingClientRect() { return { left: 0, top: 0, right: 300, bottom: 400, width: 300, height: 400 }; },
      };
    }
    function byId(id) { return elements[id] || (elements[id] = makeElement(id)); }
    const rlineElement = byId("rline");
    // 描いた字。innerHTML が替わるまで同じ箱を返す（付けたクラスが残るように）
    let drawnFor = null, drawn = [], caretBox = null;
    function rect(column, row) {
      const right = 300 - column * 30 - rlineElement.scrollLeft;
      return { left: right - 20, right, top: row * 10, bottom: row * 10 + 10, width: 20, height: 10 };
    }
    function draw() {
      if (drawnFor === rlineElement.innerHTML) return;
      drawnFor = rlineElement.innerHTML;
      drawn = [];
      let column = 0, row = 0;
      caretBox = null;
      const pattern = /<span class="rl-caret"[^>]*>[^<]*<\\/span>|<span data-i="(\\d+)" data-n="(\\d+)"(?: class="([^"]*)")?>([^<]*)<\\/span>/g;
      let m;
      while ((m = pattern.exec(drawnFor)) !== null) {
        const newline = m[4] === "\\n";
        if (m[1] === undefined) { const c = column, r = row; caretBox = { getBoundingClientRect: () => rect(c, r) }; continue; }
        const c = column, r = row, names = new Set((m[3] || "").split(" ").filter(Boolean));
        drawn.push({
          dataset: { i: m[1], n: m[2] }, textContent: m[4],
          classList: { names, add(...x) { x.forEach((v) => names.add(v)); }, remove(...x) { x.forEach((v) => names.delete(v)); }, contains: (v) => names.has(v) },
          // 改行の字は大きさの無い箱で返る環境がある
          getBoundingClientRect: () => newline ? { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 } : rect(c, r),
        });
        if (newline) { column++; row = 0; } else row++;
      }
    }
    let looked = 0;
    rlineElement.querySelectorAll = (selector) => { looked++; draw(); return selector === "[data-i]" ? drawn : []; };
    rlineElement.querySelector = (selector) => {
      draw();
      if (selector === ".rl-caret") return caretBox;
      const m = /^\\[data-i="(-?\\d+)"\\]/.exec(selector);
      return m ? drawn.find((s) => s.dataset.i === m[1]) || null : null;
    };
    const write = byId("write");
    // 本物の textarea と同じく、値を入れるとカーソルが末尾へ飛ぶ
    let writeText = env.text;
    Object.defineProperty(write, "value", {
      get() { return writeText; },
      set(next) { if (next === writeText) return; writeText = next; this.selectionStart = this.selectionEnd = next.length; },
    });
    Object.assign(write, {
      selectionStart: 0, selectionEnd: 0,
      setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    });
    const compose = byId("compose");
    const aloudMarks = Object.assign(byId("aloudmarks"), { firstChild: null, appendChild() {}, removeChild() {} });
    const bodyClasses = new Set(["rline"]);
    let pageFocused = true;
    const document = {
      getElementById: byId, hasFocus: () => pageFocused,
      get activeElement() { return elements[active] || null; },
      body: { classList: { add: (c) => bodyClasses.add(c), remove: (c) => bodyClasses.delete(c), contains: (c) => bodyClasses.has(c) } },
      createElement: () => makeElement("new"), createTextNode: (t) => ({ textContent: t }), createRange: () => ({ setStart() {}, setEnd() {} }),
      addEventListener() {}, execCommand: undefined,
    };
    const contextListeners = {};
    function fireContext(type, event) { for (const fn of contextListeners[type] || []) fn(event || {}); }
    function FakeContext(init) {
      this.text = init.text;
      this.addEventListener = (type, fn) => { (contextListeners[type] = contextListeners[type] || []).push(fn); };
      this.updateText = () => {}; this.updateSelection = () => {}; this.updateControlBounds = () => {};
      this.updateSelectionBounds = () => {}; this.updateCharacterBounds = () => {};
    }
    const window = { EditContext: FakeContext, addEventListener() {} };
    const posted = [];
    const vscode = { postMessage(m) { posted.push(m); } };
    const note = byId("note"), tip = byId("tip"), menu = byId("menu");
    function DOMRect() {}
    function watchImeEnter() { return () => false; }
    let vertical = true, updateTaken = true, composeOn = false, composeWanted = false, composing = false, reviewLocked = false;
    let current = env.text, aloudOn = false, notified = 0;
    let termSpans = [], termsForText = null;
    const COMPOSE_HIGHLIGHTS = ["character"], CSS = { highlights: new Map() };
    function Highlight() {}
    function requestAnimationFrame(fn) { return setTimeout(fn, 16); }
    function cancelAnimationFrame(t) { clearTimeout(t); }
    const noop = () => {}, novelaiKeys = (text) => text;
    const alignMarksBox = noop, syncMarksScroll = noop, aloudNudgeWriteIntoView = noop, aloudFinish = noop;
    const noteQuietSend = noop, viewHold = () => null, setReviewLocked = noop, releaseRenameHold = noop, composeInsertPlain = noop, composeTryDelete = noop;
    let pending = null, composePending = null, dictationCaretAtPress = null, composeMenuAt = null, renameHeld = false, renameHoldTimer = null;
    let renameSaveAsked = false, unconfirmed = null, editSeq = 0, saveAskedSeq = 0, saveTimer = null;
    const keepRescue = noop, saveNoAnswer = noop, SAVE_ACCEPT_WAIT_MS = 5000;
    // 上の［保存］の字（この台では見ない。manuscriptEditorSave.test.ts が見る）
    const paintSaveState = noop, saveStateTyped = noop;
    // 作者の手の数（この台では見ない。test/e2e/manuscriptUndoHand.test.ts が見る）
    let handActs = 0;
    const enterSurface = () => (rlOn ? rline : compose).focus();
    const MEMO_TAG_CLASSES = { TODO: "memo-todo" }, MEMO_TAG_MAX = 12;
    const RENAME_HOLD_MAX_MS = 1000, reviewLockBand = byId("reviewLock"), MEMO_MARKERS = { prefixes: ["//"], comment: true };
    write.setRangeText = function (t, s, e) { this.value = this.value.slice(0, s) + t + this.value.slice(e); this.selectionStart = this.selectionEnd = s + t.length; };
    const composeHighlightsUsable = () => true, composeCurrentAtoms = () => [], composeOffsetToPoint = () => null, composeSelectionNow = () => null;
    const composeRestoreCaret = noop, composeNudgeIntoView = noop, composeTextNow = () => "", composeTcyRuns = () => [], composeNotation = "curly", composeParts = (line) => [{ kind: "text", src: line, base: line, reading: "" }], composeLeave = noop, composeEnter = noop;
    const composeUnwrapStaleMarks = noop, composeSend = noop, selectionText = () => write.value.slice(write.selectionStart, write.selectionEnd);
    const refuseWhileReviewLocked = () => reviewLocked, viewNoteCompositionStart = noop, attachVerticalWheel = noop, wheelStep = () => 30;
    const isOwnEcho = () => false, forgetSent = noop, setEditBase = noop, logRebuildFromIncoming = noop, fillTip = noop, placeTip = noop;
    function notifyCaret() { notified++; }
    function plChanged() {}
    function send() { if (write.value === current) return; current = write.value; sent.push(current); }
    \${shared}
    \${menuBlock}
    \${revealBlock}
    \${findBlock}
    \${rlineBlock}
    rlSetting = "right";
    rlRefresh();
    advance(1000);
    notified = 0;
    rlSession.moveCaret(0);
    rlineElement.scrollLeft = 0;
    return {
      revealLine,
      find(word) { findOpen(); byId("findInput").value = word; byId("findInput").fire("input", { isComposing: false }); },
      findPress(id) { byId(id).fire("click"); },
      findCount: () => byId("findCount").textContent,
      looked: () => looked,
      caret: () => rlSession.state().selection,
      text: () => rlSession.state().text,
      focused: () => active,
      marked: (name) => { draw(); return drawn.filter((s) => s.classList.contains(name)).map((s) => s.textContent).join(""); },
      lineInView(line) { const box = rect(line - 1, 0); return box.left >= 0 && box.right <= 300; },
      typed(text) {
        const at = rlSession.state().selection;
        fireContext("textupdate", { updateRangeStart: at, updateRangeEnd: at, text, selectionStart: at + text.length });
      },
      compositionStart() { fireContext("compositionstart"); },
      composing(text) {
        const at = rlSession.state().selection;
        fireContext("textupdate", { updateRangeStart: at, updateRangeEnd: at, text, selectionStart: at + text.length });
      },
      sent,
      note: () => note.textContent,
      notified: () => notified,
      advance,
      readAloud(start, end) { aloudOn = true; aloudShow({ start, end }); },
      readDone() { aloudOn = false; aloudClearWriteMark(); },
      leave() { flushUnsent("閉じる"); },
      save() { askSave(); },
      compositionEnd() { fireContext("compositionend"); },
      memoWhileComposing() { rlSession.memoAfterCommit(); },
      posted: (type) => posted.filter((m) => m.type === type),
      toLeft() { rlLeave(); },
      outside(text) { rlTakeIncoming(text); },
      writeCaret: () => write.selectionStart,
      menuPaste(text) { menuPaste(); active = ""; takeClipboardText({ text }); },
      pressButton() { byId("button"); active = "button"; },
      leavePage() { pageFocused = false; },
      pasteReply(text) { rlPasteWanted = true; takeClipboardText({ text }); },
      dictationRefocus,
      key(key, modifiers) {
        let taken = false;
        rlineElement.fire("keydown", Object.assign({ key, preventDefault() { taken = true; } }, modifiers));
        return taken;
      },
      drop(at, text) {
        draw();
        const box = drawn.find((s) => s.dataset.i === String(at)).getBoundingClientRect();
        const dataTransfer = { types: text === null ? ["Files"] : ["text/plain"], dropEffect: "move", getData: () => text || "" };
        const seen = [];
        const event = () => ({ clientX: box.left + 1, clientY: box.top + 1, dataTransfer, preventDefault() { seen.push("受けた"); } });
        rlineElement.fire("dragover", event());
        const effect = dataTransfer.dropEffect;
        rlineElement.fire("drop", event());
        return { taken: seen.length, effect };
      },
      lockReview() { reviewLocked = true; },
      renameHold() { takeRenameHold({ on: true, id: 1 }); return posted[posted.length - 1]; },
    };
    `
      .replace("${shared}", () => [LAST_LINE_NEWLINE_SOURCE, ...SHARED.map(fn)].join("\n"))
      .replace("${menuBlock}", () => block("menu-clipboard"))
      .replace("${revealBlock}", () => block("revealLine"))
      .replace("${findBlock}", () => block("find"))
      .replace("${rlineBlock}", () => block("rline"))
  );
  return run({ text: options.text ?? TEXT, blurEndsComposition: options.blurEndsComposition ?? true }) as Screen;
}

describe("右の面で「飛ぶ」", () => {
  it("行の頭にカーソルが移り、見える所まで送られ、続けて打てる", () => {
    const s = screen();
    expect(s.lineInView(30)).toBe(false);
    s.revealLine(30);
    expect(s.caret()).toBe(headOf(30));
    expect(s.lineInView(30)).toBe(true);
    expect(s.focused()).toBe("rline");
    s.typed("【字】");
    expect(s.text()).toContain("\n【字】30行目の文\n");
    expect(s.sent.at(-1)).toBe(s.text());
  });

  it.each([
    ["先の行へ", [30]],
    ["前の行へ戻る", [30, 12]],
    ["もう窓の端に見えている行へ", [30, 33]],
  ] as Array<[string, number[]]>)("前後の2行も見える所まで送る：%s（端に寄ると、次の行が半分隠れる）", (_label, jumps) => {
    const s = screen();
    for (const line of jumps) s.revealLine(line);
    const last = jumps.at(-1) as number;
    expect([-2, -1, 0, 1, 2].map((d) => s.lineInView(last + d))).toEqual([true, true, true, true, true]);
    // 面が落ち着いてからの送り直しで、もう動かない
    s.advance(1000);
    expect([-2, -1, 0, 1, 2].map((d) => s.lineInView(last + d))).toEqual([true, true, true, true, true]);
  });

  it("空の行へ飛んでも、前後の行が見える", () => {
    const lines = [...LINES];
    lines[29] = "";
    const s = screen({ text: lines.join("\n") });
    s.revealLine(30);
    expect([28, 29, 30, 31, 32].map((line) => s.lineInView(line))).toEqual([true, true, true, true, true]);
  });

  it("メモを足した直後（end）は、行の終わりにカーソルを置く", () => {
    const s = screen();
    s.revealLine(30, "end");
    expect(s.caret()).toBe(headOf(30) + "30行目の文".length);
  });

  it("飛んだ行にしばらく印が付き、時間が過ぎるか、打ち始めたら消える", () => {
    const s = screen();
    s.revealLine(30);
    expect(s.marked("rl-reveal")).toBe("30行目の文");
    s.advance(3000);
    expect(s.marked("rl-reveal")).toBe("");
    s.revealLine(20);
    expect(s.marked("rl-reveal")).toBe("20行目の文");
    s.typed("字");
    expect(s.marked("rl-reveal")).toBe("");
  });

  it("変換中に飛んだら、変換中の字を確定して送ってから移る。字は消えない（作者の決め 2026-11-30）", () => {
    const s = screen();
    s.compositionStart();
    s.composing("雨音");
    expect(s.sent).toEqual([]);
    s.revealLine(30);
    s.advance(100);
    expect(s.text()).toBe(`雨音${TEXT}`);
    expect(s.sent).toEqual([`雨音${TEXT}`]);
    expect(s.caret()).toBe(headOf(30) + 2);
    expect(s.lineInView(30)).toBe(true);
  });

  it("変換が終わったと分からなければ、字に触らずにそう言う", () => {
    const s = screen({ blurEndsComposition: false });
    s.compositionStart();
    s.composing("雨音");
    s.revealLine(30);
    s.advance(2000);
    expect(s.text()).toBe(`雨音${TEXT}`);
    expect(s.caret()).toBe(2);
    expect(s.note()).toContain("変換を確定してから");
  });

  it("変換が終わったと分からなければ、焦点を欄へ戻す（打つ先が無くならない）。ほかへ移っていたら取り返さない", () => {
    const s = screen({ blurEndsComposition: false });
    s.compositionStart();
    s.composing("雨音");
    s.revealLine(30);
    expect(s.focused()).toBe("");
    s.advance(2000);
    expect(s.focused()).toBe("rline");
    s.revealLine(30);
    s.pressButton();
    s.advance(2000);
    expect(s.focused()).toBe("button");
  });

  it("変換の終わりを待つ間にパレットなどへ移っていたら、欄へ焦点を取らない", () => {
    const s = screen({ blurEndsComposition: false });
    s.compositionStart();
    s.composing("雨音");
    s.revealLine(30);
    s.leavePage();
    s.advance(2000);
    expect(s.focused()).toBe("");
  });

  it("Ctrl+V の字が届くまでの間に変換を始めていたら、確定してから入れる（黙って捨てない）", () => {
    const s = screen();
    s.compositionStart();
    s.composing("雨音");
    s.pasteReply("貼る字");
    s.advance(100);
    expect(s.text()).toBe(`雨音貼る字${TEXT}`);
    expect(s.sent.at(-1)).toBe(s.text());
  });

  it("貼り付けで変換が終わったと分からなければ、貼っていないことと、もう一度の貼り方を言う", () => {
    const s = screen({ blurEndsComposition: false });
    s.compositionStart();
    s.composing("雨音");
    s.menuPaste("貼る字");
    s.advance(2000);
    expect(s.text()).toBe(`雨音${TEXT}`);
    expect(s.note()).toContain("貼り付けていません");
    expect(s.note()).toContain("もう一度貼り付けて");
    expect(s.focused()).toBe("rline");
  });
});

describe("右の面で、変換中に押したメモの追加", () => {
  const typing = () => {
    const s = screen();
    s.revealLine(3);
    s.compositionStart();
    s.composing("雨音");
    s.memoWhileComposing();
    s.advance(100);
    expect(s.posted("addMemo")).toEqual([]);
    return s;
  };

  it("確定した字を送ってから、打っていた行を1度だけ頼む", () => {
    const s = typing();
    s.compositionEnd();
    s.advance(100);
    expect(s.sent).toEqual([s.text()]);
    expect(s.posted("addMemo")).toEqual([{ type: "addMemo", line: 3 }]);
    expect(s.focused()).toBe("rline");
  });

  it("変換中に別の所を押して欄を離れたら、確定した字だけを送り、足さない", () => {
    const s = typing();
    s.revealLine(30);
    s.advance(100);
    expect(s.text()).toContain("\n雨音3行目の文\n");
    expect(s.posted("addMemo")).toEqual([]);
  });

  it("変換の間に外で本文が変わったら足さず、もう一度押せば足せると言う", () => {
    const s = typing();
    s.outside(`外で足した行\n${TEXT}`);
    s.compositionEnd();
    s.advance(100);
    expect(s.posted("addMemo")).toEqual([]);
    expect(s.note()).toContain("もう一度 Ctrl+/");
  });

  it("変換中に左の線へ戻したら足さない", () => {
    const s = typing();
    s.toLeft();
    s.advance(100);
    s.compositionEnd();
    s.advance(100);
    expect(s.posted("addMemo")).toEqual([]);
  });
});

describe("右の面で「探す」", () => {
  it("見つけた所に印が付き、見える所まで送る。カーソルは閉じるまで動かさない", () => {
    const s = screen();
    s.find("30行目");
    expect(s.findCount()).toBe("1／1");
    expect(s.marked("rl-find")).toBe("30行目");
    expect(s.lineInView(30)).toBe(true);
    expect(s.caret()).toBe(0);
    expect(s.focused()).toBe("findInput");
  });

  it("次・前で移り、閉じるとそこにカーソルが来て、続けて打てる", () => {
    const s = screen();
    s.find("行目");
    expect(s.findCount()).toBe("1／40");
    for (let i = 0; i < 24; i++) s.findPress("findNext");
    expect(s.lineInView(25)).toBe(true);
    s.findPress("findPrev");
    s.findPress("findClose");
    expect(s.caret()).toBe(headOf(24) + 2);
    expect(s.focused()).toBe("rline");
    expect(s.lineInView(24)).toBe(true);
    expect(s.marked("rl-find")).toBe("");
    // 範囲を選べない面なので、短い間の印で見つけた語を見せる
    expect(s.marked("rl-reveal")).toBe("行目");
    s.typed("字");
    expect(s.text()).toContain("\n24字行目の文\n");
  });

  it("欄を開いたまま本文を打つと、印と見つけた所を捨てる（古い所へ戻らない）", () => {
    const s = screen();
    s.find("30行目");
    s.typed("字");
    expect(s.marked("rl-find")).toBe("");
    s.findPress("findClose");
    expect(s.caret()).toBe(1);
  });
});

describe("カーソルの行を、校正・メモパネルへ知らせる", () => {
  it("カーソルが動いたら知らせ、変換中は知らせない", () => {
    const s = screen();
    const before = s.notified();
    s.revealLine(30);
    expect(s.notified()).toBeGreaterThan(before);
    const settled = s.notified();
    s.compositionStart();
    s.composing("雨");
    expect(s.notified()).toBe(settled);
  });
});

/** ほかの面にはあって右の面に無かった物（設計書6.25.2 の表。2026-12-24） */
describe("右の面でも、ほかの面と同じになる物", () => {
  it("読み上げている文に印が付き、画面の外なら送る。読み終えたら消える", () => {
    const s = screen();
    s.readAloud(headOf(30), headOf(30) + "30行目の文".length);
    expect(s.marked("rl-reading")).toBe("30行目の文");
    expect(s.lineInView(30)).toBe(true);
    expect(s.caret(), "読み上げはカーソルに触らない").toBe(0);
    s.readDone();
    expect(s.marked("rl-reading")).toBe("");
  });

  it("付箋の行に印が付き、打って付箋でなくなったら外れる", () => {
    const s = screen({ text: "一の行\n// 駅の付箋\n三の行\n" });
    s.advance(100);
    expect(s.marked("rl-memo")).toBe("// 駅の付箋");
    s.revealLine(2);
    s.typed("前の字");
    s.advance(100);
    expect(s.marked("rl-memo")).toBe("");
  });

  it("付箋の行の頭の字に、タグの色の印が付く（色の決まっていないタグは灰色）", () => {
    const s = screen({ text: "一の行\n// TODO 直す\n// 駅の付箋\n" });
    expect(s.marked("rl-memo-head")).toBe("//");
    expect(s.marked("memo-todo")).toBe("/");
    expect(s.marked("memo-other")).toBe("/");
  });

  describe("ほかの画面から字を落とす", () => {
    it("落とした点へ入り、1度だけ送る。改行はそろえ、元の画面から消さない（写し）", () => {
      const s = screen();
      expect(s.drop(headOf(3), "上\r\n下")).toEqual({ taken: 2, effect: "copy" });
      expect(s.text()).toBe(TEXT.replace("3行目の文", "上\n下3行目の文"));
      expect(s.caret()).toBe(headOf(3) + 3);
      expect(s.sent).toEqual([s.text()]);
    });

    it("変換中なら、確定してから入れる。変換の字も落とした字も残る", () => {
      const s = screen();
      s.revealLine(2);
      s.compositionStart();
      s.composing("雨");
      s.drop(headOf(5) + 1, "【落】");
      s.advance(100);
      expect(s.text()).toBe(TEXT.replace("2行目の文", "雨2行目の文").replace("5行目の文", "【落】5行目の文"));
      expect(s.sent.at(-1)).toBe(s.text());
    });

    it("確定の合図が来なければ、入れずにそう言う", () => {
      const s = screen({ blurEndsComposition: false });
      s.compositionStart();
      s.composing("雨");
      s.drop(headOf(5), "【落】");
      s.advance(1500);
      expect(s.text()).not.toContain("【落】");
      expect(s.note()).toContain("ドロップした文字を入れていません");
    });

    it("校閲中・字の無い物は入れない", () => {
      const s = screen();
      expect(s.drop(headOf(3), null).taken).toBe(0);
      s.lockReview();
      expect(s.drop(headOf(3), "字").effect).toBe("none");
      expect(s.text()).toBe(TEXT);
      expect(s.sent).toEqual([]);
    });
  });

  it("語ごとに動く・消す。消した分だけを送り、校閲中は動くだけ", () => {
    const s = screen({ text: "駅で待つ。\n次の行" });
    const word = { ctrlKey: true };
    expect(s.key("ArrowDown", word)).toBe(true);
    expect(s.caret()).toBe(1);
    expect(s.key("Delete", word)).toBe(true);
    expect(s.text()).toBe("駅待つ。\n次の行");
    expect(s.sent).toEqual([s.text()]);
    s.lockReview();
    expect(s.key("Backspace", word)).toBe(true);
    expect(s.text()).toBe("駅待つ。\n次の行");
    expect(s.key("ArrowLeft", word)).toBe(true);
    expect(s.caret()).toBe("駅待つ。\n次".length);
    expect(s.sent).toHaveLength(1);
  });

  it("付箋の印は字と一緒に描く（描いたあとに話の字をなめ直さない）。変換中も消えない", () => {
    const s = screen({ text: "一の行\n// 駅の付箋\n三の行\n" });
    s.advance(100);
    s.typed("字");
    // 時計を進めずに見る：次のフレームを待たずに付いている
    expect(s.marked("rl-memo")).toBe("// 駅の付箋");
    s.compositionStart();
    s.composing("雨");
    expect(s.marked("rl-memo")).toBe("// 駅の付箋");
    const looked = s.looked();
    s.advance(100);
    expect(s.looked() - looked, "用語も付箋の動きも無いのに、描いた字をなめた").toBe(0);
  });

  it("変換中に画面を離れても、変換中の字を送る（送らずに閉じると消える）", () => {
    const s = screen({ blurEndsComposition: false });
    s.compositionStart();
    s.composing("雨音");
    s.leave();
    expect(s.sent).toEqual([`雨音${TEXT}`]);
  });

  it("変換中の字を送ったあとも、カーソルの行は動かない（メモを足す行・飛ぶ起点が話の最後にならない）", () => {
    const s = screen({ blurEndsComposition: false });
    s.compositionStart();
    s.composing("雨音");
    s.leave();
    expect(s.writeCaret()).toBe(2);
  });

  it("確定の直後に［保存］を押しても、確定した字を送ってから保存を頼む", () => {
    const s = screen();
    s.compositionStart();
    s.composing("雨音");
    s.compositionEnd();
    s.save();
    expect(s.sent).toEqual([`雨音${TEXT}`]);
  });

  it("右クリックの［貼り付け］は、カーソルの所へ1回だけ入り、欄へ焦点が戻る", () => {
    const s = screen();
    s.revealLine(3);
    s.menuPaste("貼る\r\n字");
    s.advance(100);
    expect(s.text().split("貼る\n字")).toHaveLength(2);
    expect(s.text()).toContain("\n貼る\n字3行目の文\n");
    expect(s.sent).toHaveLength(1);
    expect(s.focused()).toBe("rline");
  });

  it("［口述］を押したあと、欄へ焦点が戻る（声の字が入る先が無くならない）", () => {
    const s = screen();
    s.pressButton();
    s.dictationRefocus(0);
    expect(s.focused()).toBe("rline");
  });

  it("変換中は、名前を変えるために打つのを止めない（ほかの面と同じく断る）", () => {
    const s = screen();
    s.compositionStart();
    s.composing("雨");
    expect(s.renameHold().ok).toBe(false);
  });
});

/** 矢印しか受けておらず、ブラウザもこの欄のカーソルは動かさないので、押しても何も起きなかった（2026-12-24） */
describe("右の面で、行と話の端・1画面ぶんの移動", () => {
  const middleOf = (line: number): number => headOf(line) + 3;
  const endOf = (line: number): number => headOf(line) + (LINES[line - 1] as string).length;

  it("Home・End で列の頭・末、Ctrl と一緒なら話の頭・末", () => {
    const s = screen();
    s.revealLine(30);
    s.key("ArrowDown");
    s.key("ArrowDown");
    s.key("ArrowDown");
    expect(s.caret()).toBe(middleOf(30));
    expect(s.key("End")).toBe(true);
    expect(s.caret()).toBe(endOf(30));
    expect(s.key("Home")).toBe(true);
    expect(s.caret()).toBe(headOf(30));
    expect(s.key("End", { ctrlKey: true })).toBe(true);
    expect(s.caret()).toBe(TEXT.length);
    expect(s.key("Home", { ctrlKey: true })).toBe(true);
    expect(s.caret()).toBe(0);
    expect(s.lineInView(1)).toBe(true);
  });

  it("PageDown・PageUp で1画面ぶん（10列入る窓なら9列）進む・戻る。端では話の末・頭で止まる", () => {
    const s = screen();
    s.revealLine(5);
    expect(s.key("PageDown")).toBe(true);
    expect(s.caret()).toBe(headOf(14));
    expect(s.lineInView(14)).toBe(true);
    expect(s.key("PageUp")).toBe(true);
    expect(s.caret()).toBe(headOf(5));
    s.key("PageUp");
    expect(s.caret()).toBe(0);
    for (let i = 0; i < 6; i++) s.key("PageDown");
    expect(s.caret()).toBe(TEXT.length);
  });

  it("空の列と、話の終わりの空の列では動かない", () => {
    const s = screen({ text: "一の行\n\n三の行\n" });
    s.revealLine(2);
    s.key("End");
    expect(s.caret()).toBe(4);
    s.key("Home");
    expect(s.caret()).toBe(4);
    s.key("End", { ctrlKey: true });
    s.key("Home");
    expect(s.caret()).toBe(9);
  });

  it("変換中の Home・End は日本語入力に任せる", () => {
    const s = screen();
    s.compositionStart();
    s.composing("雨音");
    expect(s.key("Home", { isComposing: true })).toBe(false);
    expect(s.caret()).toBe(2);
  });
});

/** 作者の依頼 2026-11-15（設計書6.25）。ほかの2面にはある */
describe("右の面でも、話の終わりで次の行へ進むキー（縦書きは ←）を押すと改行が1つ足る", () => {
  it("末尾の空行が2行になったら、それ以上は足さない。途中の行では足さない", () => {
    const s = screen({ text: "一の行\n二の行" });
    s.key("End", { ctrlKey: true });
    s.key("ArrowLeft");
    expect(s.text()).toBe("一の行\n二の行\n");
    s.key("ArrowLeft");
    const grown = s.text();
    s.key("ArrowLeft");
    s.key("ArrowLeft");
    expect(s.text().length).toBeLessThanOrEqual(grown.length + 1);
    const settled = s.text();
    s.key("ArrowLeft");
    expect(s.text()).toBe(settled);
    s.key("Home", { ctrlKey: true });
    s.key("ArrowLeft");
    expect(s.text()).toBe(settled);
  });
});
