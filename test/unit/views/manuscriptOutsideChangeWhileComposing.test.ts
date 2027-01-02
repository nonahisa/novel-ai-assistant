/**
 * 変換中に、外（同期・別の窓・Shift_JIS の保存直前の置き換え）から本文が変わっても、
 * 外の変更も打った字も残る（設計書6.25.2・6.25.9）。
 *
 * 右の面で、変換中に外の変更が届き、そのあと取り消して窓の焦点が外れる・確定してすぐ次を打つ・
 * 飛ぶ、のどれかをすると、**外の変更が黙って元に戻っていた**（2026-12-24 のレビュー。1.32.3 にもある）。
 *
 * 送受の部品を作り物にした台では見えない穴なので、ここでは
 * - 画面の側：送る・返事を見分ける・元を付ける・溜める・片づける・右の入力欄を、台本から本物のまま切り出し
 * - 拡張機能の側：当て直し（screenEditRebase）と順番待ち（editQueue）の本物を使い
 * 間を遅れのある便でつなぐ。作り物なのは画面の要素と時計だけ。
 */
import { describe, expect, it } from "vitest";
import { applySentEdit, combineSentEdits, createEditQueue, type EditAck, type SentEdit } from "../../../src/core/editQueue";
import { createScreenEditLedger, textFingerprint } from "../../../src/core/screenEditRebase";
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
/** 塊の外にある関数を、本物のまま1つずつ切り出す（同じ名前は先にあるほう＝打つ面のもの） */
const fn = (name: string): string => {
  const found = new RegExp(`^ {2}function ${name}\\([\\s\\S]*?^ {2}\\}$`, "m").exec(code)?.[0];
  expect(found, name).toBeTruthy();
  return found as string;
};
/** 打つ面・組んで書く面の受け口を、その中の目印の1行で選んで切り出す */
const listener = (owner: string, type: string, holding: string): string => {
  const found = code
    .split(`\n  ${owner}.addEventListener("${type}", function (`)
    .slice(1)
    .map((rest) => rest.slice(0, rest.indexOf("\n  });") + "\n  });".length))
    .find((body) => body.includes(holding));
  expect(found, `${owner} の ${type}`).toBeTruthy();
  return `${owner}.addEventListener("${type}", function (${found as string}`;
};

/** 送受の本物 */
const REAL = [
  "rememberSent", "isOwnEcho", "holdsAllEdits", "keepRefusedText", "screenText", "forgetSent", "logRebuildFromIncoming", "holdForComposition", "send", "textHash", "setEditBase", "postEdit",
  "takeEditApplied", "flushUnsent", "takeIncoming", "flushPending", "replaceKeepingCaret", "updateBehindTyping", "composeSend", "composeTakeIncoming", "composeCaretForRebuild",
];

type Face = "write" | "compose" | "rline";

/** 本文。3行目のまん中（READ の前）で変換する */
const READ = "三の行の後ろ";
const TEXT = `一の行の文\n二の行の文\n三の行の頭${READ}\n四の行の文\n五の行の文\n`;
const PLACE = TEXT.indexOf(READ);

/** 外の変更の形 */
const OUTSIDE: Record<string, (text: string) => string> = {
  "前の行の字が変わる": (t) => t.replace("一の行の文", "一の行を外で直した文"),
  "後ろの行の字が変わる": (t) => t.replace("五の行の文", "五の行を外で直した文"),
  "同じ行の前のほうが変わる": (t) => t.replace("三の行の頭", "三の外行の頭"),
  "同じ行の後ろのほうが変わる": (t) => t.replace(READ, "三の行の外後ろ"),
  "前に行が増える": (t) => t.replace("二の行の文\n", "二の行の文\n外で足した行\n"),
  "後ろに行が増える": (t) => t.replace("四の行の文\n", "四の行の文\n外で足した行\n"),
  "前の行が減る": (t) => t.replace("二の行の文\n", ""),
  "後ろの行が減る": (t) => t.replace("四の行の文\n", ""),
};

interface Screen {
  receive(message: unknown): void;
  /** 時計を進める（便の遅れも、この時計で数える） */
  advance(ms: number): void;
  later(run: () => void, ms: number): void;
  compose(text: string): void;
  /** 変換中の字を、別の字に替える（変換キー） */
  convert(text: string): void;
  confirm(): void;
  cancel(): void;
  type(text: string): void;
  paste(text: string): void;
  jump(line: number): void;
  blurWindow(): void;
  /** カーソルを置く（押した） */
  place(at: number): void;
  /** 作者に見えている本文 */
  shown(): string;
  /** 隠れているときも含めた、打つ面の値 */
  written(): string;
  conflicts: string[];
}

function openScreen(face: Face, post: (message: { type: string } & SentEdit) => void): Screen {
  const run = new Function(
    "env",
    `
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
    const elements = {};
    let active = "rline";
    function makeElement(id) {
      return {
        id, listeners: {}, value: "", textContent: "", innerHTML: "", style: {}, dataset: {}, scrollLeft: 0, scrollTop: 0, clientWidth: 300,
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        setAttribute() {}, contains() { return true; }, select() {},
        addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
        fire(type, event) { for (const fn of this.listeners[type] || []) fn(Object.assign({ preventDefault() {}, stopPropagation() {} }, event)); },
        focus() { if (env.face === "rline" ? id === "rline" : id !== "rline") { active = id; this.fire("focus"); } },
        // 本物と同じく、焦点を外すと変換はその場で確定する
        blur() { if (active === id) { active = ""; if (id === "rline" && rlSession && rlSession.isComposing()) fireContext("compositionend"); } },
        querySelector() { return null; }, querySelectorAll() { return []; },
        getBoundingClientRect() { return { left: 0, top: 0, right: 300, bottom: 400, width: 300, height: 400 }; },
      };
    }
    function byId(id) { return elements[id] || (elements[id] = makeElement(id)); }
    const write = byId("write"), compose = byId("compose"), rlineElement = byId("rline");
    // 本物の textarea と同じく、値を入れるとカーソルが末尾へ飛ぶ
    let writeText = env.text;
    Object.defineProperty(write, "value", {
      get() { return writeText; },
      set(next) { if (next === writeText) return; writeText = next; this.selectionStart = this.selectionEnd = next.length; },
    });
    Object.assign(write, { selectionStart: 0, selectionEnd: 0, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } });
    const document = {
      getElementById: byId, hasFocus: () => true,
      get activeElement() { return elements[active] || null; },
      body: { classList: { add() {}, remove() {}, contains() { return false; } } },
      createElement: () => makeElement("new"), addEventListener() {}, execCommand: undefined,
    };
    const contextListeners = {};
    function fireContext(type, event) { for (const fn of contextListeners[type] || []) fn(event || {}); }
    function FakeContext() {
      this.addEventListener = (type, fn) => { (contextListeners[type] = contextListeners[type] || []).push(fn); };
      this.updateText = this.updateSelection = this.updateControlBounds = this.updateSelectionBounds = this.updateCharacterBounds = () => {};
    }
    const window = { EditContext: FakeContext, addEventListener() {} };
    const vscode = { postMessage(m) { if (m.type === "edit") env.post(m); } };
    const note = byId("note"), tip = byId("tip");
    function DOMRect() {}
    function watchImeEnter() { return () => false; }
    const noop = () => {};
    // ── 送受の状態（本物の宣言と同じ初めの値） ──
    let current = "", lastSent = null, pending = null, composePending = null, composing = false, settling = false, updateTaken = false;
    const sentHistory = [];
    let editSeq = 0, unconfirmed = null, unsentTimer = null, unsentStage = 0, lastAckedSeq = 0, editBase = null, editBaseKey = null, editRefused = false, incomingHasAllEdits = false;
    let unsentReadonly = false, unsentCopied = false;
    // 上の［保存］の字（この台では見ない。manuscriptEditorSave.test.ts が見る）
    let typedWaiting = false;
    const saveStateChanged = noop, saveStateTyped = noop;
    // 作者の手の数（この台では見ない。test/e2e/manuscriptUndoHand.test.ts が見る）
    let handActs = 0;
    const enterSurface = () => (rlOn ? rline : compose).focus();
    const UNSENT_WAIT_MS = 4000, unsentBar = byId("unsentBar"), conflicts = [];
    // 控えの帯を下ろす見分け（この台では見ない。manuscriptEditorUnsent.test.ts が見る）
    let sentEdits = [];
    const SENT_EDITS_MAX = 32, settleLandedConflicts = noop;
    const armUnsentCheck = noop, keepRescue = noop, dropRescue = noop, hideUnsent = noop, showUnsent = noop, hearFromHost = noop, noteQuietSend = noop;
    const offerConflict = (text) => { conflicts.push(text); }, updateCount = noop, applyMarksIfMatch = noop, marks = byId("marks");
    // ── 組んで書く面（字の並びだけを持つ作り物。送る・受ける・溜めるは本物） ──
    let composeOn = env.face === "compose", composeShown = env.text, composeAt = 0, composeWanted = false;
    let writeWantSelect = null, composeWantSelect = null, composeWantSelectShown = null;
    const composeInvalidate = noop, composeWatchPlain = noop, composeUnwrapStaleMarks = noop, composeScheduleHighlight = noop, composeRepaintMemos = noop;
    const composeDomToNotation = () => composeShown, composeNormalizeNewlines = (t) => t;
    const composeApplyText = (t) => { composeAt = composeCaretForRebuild(t).start; composeShown = t; };
    const composeLeave = noop, composeEnter = noop, composeSelectionNow = () => ({ start: composeAt, end: composeAt }), composeTcyRuns = () => [], composeNotation = "curly", composeParts = (line) => [{ kind: "text", src: line, base: line, reading: "" }];
    // ── 右の入力欄が読むもの ──
    let vertical = true, aloudOn = false, findIsOpen = false, reviewLocked = false, termSpans = [], termsForText = null, revealFlashRline = false;
    const aloudFinish = noop, attachVerticalWheel = noop, wheelStep = () => 30, fillTip = noop, placeTip = noop, notifyCaret = noop, plChanged = noop;
    const revealFlashClear = noop, findOnEdit = noop, revealFlashRlineOn = noop, revealScrollTo = () => false, refuseWhileReviewLocked = () => false;
    const COMPOSE_HIGHLIGHTS = [], MEMO_MARKERS = { prefixes: ["//"], comment: true }, memoClassesOf = (lines) => lines.map(() => "");
    function requestAnimationFrame(fn) { return setTimeout(fn, 16); }
    function cancelAnimationFrame(t) { clearTimeout(t); }
    \${real}
    \${rlineBlock}
    \${listeners}

    // 変換中の字の範囲と、変換を始めたときの本文（取り消しで戻す）
    let from = 0, length = 0, before = "";
    const isRline = env.face === "rline", isCompose = env.face === "compose";
    const surface = {
      caret: () => isRline ? rlSession.state().selection : isCompose ? composeAt : write.selectionStart,
      text: () => isRline ? rlSession.state().text : isCompose ? composeShown : write.value,
      // 日本語入力・打鍵が、面の字を入れ替える（start〜end を text に）
      put(start, end, text, isComposing) {
        if (isRline) {
          fireContext("textupdate", { updateRangeStart: start, updateRangeEnd: end, text, selectionStart: start + text.length });
          return;
        }
        const next = this.text().slice(0, start) + text + this.text().slice(end);
        if (isCompose) { composeShown = next; composeAt = start + text.length; }
        else { write.value = next; write.setSelectionRange(start + text.length, start + text.length); }
        (isCompose ? compose : write).fire("input", { isComposing });
      },
      signal(type) { if (isRline) fireContext(type); else (isCompose ? compose : write).fire(type); },
      place(at) { if (isCompose) composeAt = at; else write.setSelectionRange(at, at); },
    };
    function lineHead(line) { return surface.text().split("\\n").slice(0, line - 1).join("\\n").length + (line > 1 ? 1 : 0); }
    // 本体の本文を受ける順は、本物の受け口と同じ（下の「台の順番」で見張る）
    function receive(message) {
      if (message.type === "editApplied") { takeEditApplied(message); return; }
      if (updateBehindTyping(message.handledSeq, editSeq, unconfirmed !== null, updateTaken)) return;
      updateTaken = true;
      incomingHasAllEdits = holdsAllEdits(message.handledSeq, editSeq);
      keepRefusedText(message.text);
      current = message.text;
      if (composeOn) composeTakeIncoming(message.text, null);
      else if (rlOn) rlTakeIncoming(message.text, null);
      else takeIncoming(message.text, null);
      rlRefresh();
    }
    rlSetting = isRline ? "right" : "left";
    return {
      receive, advance, later: (fn, ms) => { setTimeout(fn, ms); }, conflicts,
      compose(text) {
        from = surface.caret(); length = 0; before = surface.text();
        surface.signal("compositionstart");
        for (let k = 1; k <= text.length; k++) { surface.put(from, from + length, text.slice(0, k), true); length = k; }
      },
      convert(text) { surface.put(from, from + length, text, true); length = text.length; },
      confirm() { surface.signal("compositionend"); },
      cancel() { surface.put(from, from + length, "", true); surface.signal("compositionend"); },
      type(text) { surface.put(surface.caret(), surface.caret(), text, false); },
      paste(text) {
        if (isRline) rlineElement.fire("paste", { clipboardData: { getData: () => text } });
        else surface.put(surface.caret(), surface.caret(), text, false);
      },
      jump(line) {
        if (isRline) { rlMoveWhenSettled(function () { const at = lineHead(line); rlLandOn(at, at, at); }); return; }
        // ほかの2面は、カーソルを置くとブラウザが変換を確定する
        if (composing) surface.signal("compositionend");
        surface.place(lineHead(line));
      },
      blurWindow() { flushUnsent("焦点が画面の外へ出た"); },
      place(at) { if (isRline) rlSession.moveCaret(at); else surface.place(at); },
      shown: () => surface.text(),
      written: () => write.value,
    };
    `
      .replace("${real}", () => [LAST_LINE_NEWLINE_SOURCE, ...REAL.map(fn)].join("\n"))
      .replace("${rlineBlock}", () => block("rline"))
      .replace("${listeners}", () =>
        [
          listener("write", "input", "holdForComposition"),
          'write.addEventListener("compositionstart", function () { composing = true; });',
          listener("write", "compositionend", "flushPending"),
          listener("compose", "input", "holdForComposition"),
          listener("compose", "compositionstart", "composing = true"),
          listener("compose", "compositionend", "composePending"),
        ].join("\n")
      )
  );
  return run({ face, text: TEXT, post }) as Screen;
}

/** 便が片道に掛かる時間と、文書が変わってから本文を送るまでのまとめ（scheduleSend） */
const TRIP_MS = 5;
const SEND_WAIT_MS = 120;

/** 拡張機能の側。文書を持ち、届いた便を本物の部品で当て、変わったら本文を送り返す */
function open(face: Face): { screen: Screen; doc: () => string; changeOutside(change: (text: string) => string): void; refuse(on: boolean): void; deliverNow(): void; settle(ms: number): Promise<void> } {
  let doc = TEXT;
  let handledSeq = 0;
  let sendWaiting = false;
  let refusing = false;
  const ledger = createScreenEditLedger();
  const tellScreen = (message: unknown): void => screen.later(() => screen.receive(message), TRIP_MS);
  const sendNow = (): void => {
    ledger.rememberSent(doc);
    tellScreen({ type: "update", text: doc, handledSeq });
  };
  const changed = (): void => {
    if (sendWaiting) return;
    sendWaiting = true;
    screen.later(() => {
      sendWaiting = false;
      sendNow();
    }, SEND_WAIT_MS);
  };
  const queue = createEditQueue<SentEdit>(
    async (item) => {
      await applySentEdit(
        item,
        async () => {
          const decision = ledger.decide(item, doc);
          handledSeq = Math.max(handledSeq, item.seq ?? 0);
          if (decision.kind === "conflict") {
            ledger.rememberRejected(item.text, decision.baseKey);
            sendNow();
            return "conflict";
          }
          if (refusing) {
            ledger.rememberRejected(item.text, decision.baseKey);
            return false;
          }
          const same = decision.text === doc;
          doc = decision.text;
          ledger.rememberApplied(item.text);
          if (same) sendNow();
          else changed();
          return true;
        },
        (ack: EditAck) => tellScreen(ack),
        (error) => {
          throw error;
        }
      );
    },
    (older, newer) => combineSentEdits(older, newer, textFingerprint)
  );
  const screen: Screen = openScreen(face, (message) => screen.later(() => void queue(message), TRIP_MS));
  sendNow();
  return {
    screen,
    doc: () => doc,
    changeOutside(change) {
      doc = change(doc);
      changed();
    },
    /** 便を断り続ける（文書が書き換えを受け付けない） */
    refuse(on) {
      refusing = on;
    },
    /** いまの文書を、待たせずに画面へ渡す（送ったことは控える） */
    deliverNow() {
      ledger.rememberSent(doc);
      screen.receive({ type: "update", text: doc, handledSeq });
    },
    /** 時計を1ミリ秒ずつ進める。便を当てるのは非同期なので、間で待ちを吐き出す */
    async settle(ms) {
      for (let k = 0; k <= ms; k++) {
        screen.advance(k === 0 ? 0 : 1);
        for (let turn = 0; turn < 12; turn++) await Promise.resolve();
      }
    },
  };
}

const TYPED = "雨音";
const NEXT = "次";

/** 起こし方。戻り値は、打った字のうち残るべきもの */
const WAYS: Record<string, (it: ReturnType<typeof open>, gap: number) => Promise<string[]>> = {
  "取り消す → 窓の焦点が外れる → 戻って打つ": async ({ screen, settle }, gap) => {
    screen.cancel();
    await settle(gap);
    screen.blurWindow();
    await settle(gap);
    screen.type(NEXT);
    return [NEXT];
  },
  "取り消す → 窓の焦点が外れるだけ": async ({ screen, settle }, gap) => {
    screen.cancel();
    await settle(gap);
    screen.blurWindow();
    return [];
  },
  "取り消す → 次を打つ": async ({ screen, settle }, gap) => {
    screen.cancel();
    await settle(gap);
    screen.type(NEXT);
    return [NEXT];
  },
  "確定 → 次を打つ": async ({ screen, settle }, gap) => {
    screen.confirm();
    await settle(gap);
    screen.type(NEXT);
    return [TYPED, NEXT];
  },
  "確定 → 貼る": async ({ screen, settle }, gap) => {
    screen.confirm();
    await settle(gap);
    screen.paste(NEXT);
    return [TYPED, NEXT];
  },
  "確定 → 窓の焦点が外れるだけ": async ({ screen, settle }, gap) => {
    screen.confirm();
    await settle(gap);
    screen.blurWindow();
    return [TYPED];
  },
  "飛ぶ → 打つ": async ({ screen, settle }, gap) => {
    screen.jump(2);
    await settle(gap);
    screen.type(NEXT);
    return [TYPED, NEXT];
  },
};

/** その字が本文に何回あるか */
const times = (text: string, part: string): number => text.split(part).length - 1;

for (const face of ["rline", "write", "compose"] as const) {
  const name = { rline: "右の面", write: "打つ面", compose: "組んで書く面" }[face];
  describe(`${name}：変換中に外から本文が変わっても、外の変更と打った字が両方残る`, () => {
    for (const [way, act] of Object.entries(WAYS)) {
      for (const gap of [0, 1, 20, 400]) {
        it(`${way}（間 ${gap}ミリ秒）`, async () => {
          const results: Record<string, unknown> = {};
          const wanted: Record<string, unknown> = {};
          for (const [shape, change] of Object.entries(OUTSIDE)) {
            const opened = open(face);
            const { screen, settle } = opened;
            await settle(100);
            screen.place(PLACE);
            screen.compose(TYPED);
            opened.changeOutside(change);
            await settle(200);
            expect(screen.shown(), "変換中は、外の変更で面を組み直さない").toContain(TYPED + READ);
            const kept = await act(opened, gap);
            await settle(1000);
            const doc = opened.doc();
            const rest = [TYPED, NEXT].reduce((text, part) => text.split(part).join(""), doc);
            results[shape] = { 外の変更: rest === change(TEXT), 字: [TYPED, NEXT].map((part) => times(doc, part)), 画面: screen.shown() === doc, 打つ面の値: screen.written() === doc, 帯: screen.conflicts };
            wanted[shape] = { 外の変更: true, 字: [TYPED, NEXT].map((part) => (kept.includes(part) ? 1 : 0)), 画面: true, 打つ面の値: true, 帯: [] };
          }
          expect(results).toEqual(wanted);
        });
      }
    }
  });
}

/**
 * 確定の合図（compositionend）から送るまでは1周まわす（字が合図のあとに来ることがあるため）。
 * その間に外の本文が届くと、まだ送っていない確定した語が、黙って消えていた（2026-12-24）
 */
describe.each(["rline", "write", "compose"] as const)("%s：確定の合図から送るまでの1周に、外の本文が届く", (face) => {
  it.each(Object.entries(OUTSIDE))("%s でも、確定した語と外の変更が両方残る", async (_shape, change) => {
    const opened = open(face);
    const { screen } = opened;
    await opened.settle(100);
    screen.place(PLACE);
    screen.compose(TYPED);
    opened.changeOutside(change);
    screen.confirm();
    // 送る番（setTimeout 0）より先に届いた
    opened.deliverNow();
    await opened.settle(20);
    screen.type(NEXT);
    await opened.settle(1000);
    const doc = opened.doc();
    expect([TYPED, NEXT].map((part) => times(doc, part))).toEqual([1, 1]);
    expect([TYPED, NEXT].reduce((text, part) => text.split(part).join(""), doc)).toBe(change(TEXT));
    expect(screen.shown()).toBe(doc);
    expect(screen.conflicts).toEqual([]);
  });
});

it.each(["rline", "write", "compose"] as const)("%s：その1周に届いた外の本文が、確定した字とちょうど同じなら、二重にせず、続けて打った字も残る", async (face) => {
  const opened = open(face);
  const { screen } = opened;
  await opened.settle(100);
  screen.place(PLACE);
  screen.compose(TYPED);
  opened.changeOutside((text) => text.replace(READ, TYPED + READ));
  screen.confirm();
  opened.deliverNow();
  await opened.settle(20);
  screen.type(NEXT);
  await opened.settle(1000);
  expect(opened.doc()).toBe(TEXT.replace(READ, TYPED + NEXT + READ));
  expect(screen.shown()).toBe(opened.doc());
  expect(screen.conflicts).toEqual([]);
});

/** 溜めた本文が、確定した字とちょうど同じなら送る字は無い。それでも次の便の元にしないと、続けて打った字が重なったことになる */
it.each(["rline", "write"] as const)("%s：外でも同じ語が同じ所へ入っていたら、二重にせず、続けて打った字も残る", async (face) => {
  const opened = open(face);
  await opened.settle(100);
  opened.screen.place(PLACE);
  opened.screen.compose("あま");
  opened.changeOutside((text) => text.replace(READ, TYPED + READ));
  await opened.settle(200);
  opened.screen.convert(TYPED);
  opened.screen.confirm();
  await opened.settle(20);
  opened.screen.type(NEXT);
  await opened.settle(1000);
  expect(opened.doc()).toBe(TEXT.replace(READ, TYPED + NEXT + READ));
  expect(opened.screen.shown()).toBe(opened.doc());
  expect(opened.screen.conflicts).toEqual([]);
});

it("台の順番：本物の受け口も、古い便を捨て、current を入れてから、出ている面へ渡す", () => {
  const order = [
    "updateBehindTyping(message.handledSeq, editSeq, unconfirmed !== null, updateTaken)",
    "incomingHasAllEdits = holdsAllEdits(message.handledSeq, editSeq);",
    "keepRefusedText(message.text);",
    "current = message.text;",
    "composeTakeIncoming(message.text, undoCaret)",
    "rlTakeIncoming(message.text, undoCaret)",
    "takeIncoming(message.text, undoCaret);\n",
    "rlRefresh();",
  ];
  let from = code.indexOf('message.type === "update" &&');
  for (const step of order) {
    from = code.indexOf(step, from);
    expect(from, step).toBeGreaterThan(0);
  }
});

/** 3つの面とも、届いた本文で組み直したあとのカーソルは、本物の関数が決める（`core/caretFollow.ts`） */
it.each(["write", "compose", "rline"] as const)("%s：外から上と下に行が足されたあとに打った字は、打っていた行に入る", async (face) => {
  const two = open(face);
  await two.settle(200);
  const lines = TEXT.split("\n");
  const row = lines.findIndex((line, index) => index > 0 && line.length > 2 && lines.filter((one) => one === line).length === 1);
  two.screen.place(lines.slice(0, row).join("\n").length + 1 + 2);
  two.changeOutside((text) => `足した一行目\n足した二行目\n${text}\n終わりにも足した長い行`);
  await two.settle(400);
  two.screen.type("【続き】");
  await two.settle(400);
  const typed = `${lines[row].slice(0, 2)}【続き】${lines[row].slice(2)}`;
  expect(two.doc().split("\n")).toContain(typed);
  expect(two.screen.shown()).toBe(two.doc());
});

/** 1つ目の字までの本文は「少し前に送った本文」と同じ形。取り消しなら受け入れ、断られた字があるなら画面を残す（6.25.8・6.25.9） */
describe.each(["write", "compose", "rline"] as const)("%s：少し前に送った本文と同じ形の本文が届く", (face) => {
  it("打ってすぐ取り消したら、画面も戻る", async () => {
    const opened = open(face);
    await opened.settle(200);
    opened.screen.place(PLACE);
    opened.screen.type("一");
    await opened.settle(20);
    opened.screen.type("丁");
    await opened.settle(20);
    opened.changeOutside((text) => text.replace("丁", ""));
    await opened.settle(400);
    expect(opened.doc()).toBe(TEXT.replace(READ, "一" + READ));
    expect(opened.screen.shown()).toBe(opened.doc());
  });

  it("断られた字は、本文だけが届いても画面に残り、次に入る", async () => {
    const opened = open(face);
    await opened.settle(200);
    opened.screen.place(PLACE);
    opened.screen.type("一");
    await opened.settle(20);
    opened.refuse(true);
    opened.screen.type("丁");
    await opened.settle(20);
    // 送り直しの前に、配色や設定の変更で本文だけが届く
    opened.deliverNow();
    await opened.settle(20);
    expect(opened.screen.shown()).toBe(TEXT.replace(READ, "一丁" + READ));
    opened.refuse(false);
    opened.screen.type("丂");
    await opened.settle(400);
    expect(opened.doc()).toBe(TEXT.replace(READ, "一丁丂" + READ));
    expect(opened.screen.shown()).toBe(opened.doc());
  });

  it("断られた字は、本文が続けて届いて画面から消えても、帯に残る", async () => {
    const opened = open(face);
    await opened.settle(200);
    opened.screen.place(PLACE);
    opened.screen.type("一");
    await opened.settle(20);
    opened.refuse(true);
    opened.screen.type("丁");
    await opened.settle(20);
    opened.deliverNow();
    opened.deliverNow();
    expect(opened.screen.conflicts).toEqual([TEXT.replace(READ, "一丁" + READ)]);
  });
});
