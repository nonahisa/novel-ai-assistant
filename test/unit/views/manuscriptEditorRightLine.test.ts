/**
 * 原稿エディターの右傍線の入力欄のつなぎ（`views/manuscriptEditorHtml.ts` の rline の塊。
 * 設計書6.25.2 の【裁定】2026-11-16 夜）。
 *
 * - **既定（左）では何も変わらない**：入力欄を選び直す処理が、左のままなら打つ面・組んで書く面に
 *   一切触らないこと。右でも、横書き・EditContext の無い環境では今までの面のままのこと
 * - 右の入力欄は**打つ面と同じ道で送る**（send を呼ぶ。edit の知らせを自分で作らない）
 * - 組んで書く面から入っても、組んで書くの覚えを消さない
 *
 * 塊を台本から切り出し、画面の部品を作り物にして動かす。
 */
import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

const html = buildManuscriptEditorHtml("nonce", "csp");
const code = html.slice(html.indexOf("<script"));
const block = code.slice(code.indexOf("/* rline:start */"), code.indexOf("/* rline:end */"));
/** 縦中横の並びを拾う本物（組んで書く面と同じもの。塊の外にある）。規則の埋め込みごと切り出す */
const tcyBlock = [
  /^ *const TCY_RUN_PATTERN = .*$/m.exec(code)?.[0] ?? "",
  /^ {2}function composeTcyRuns\(value\) \{[\s\S]*?^ {2}\}$/m.exec(code)?.[0] ?? "",
].join("\n");

/** ホイールの縦回転を横の送りへ写す本物（打つ面・組んで書く面と同じもの。塊の外にある） */
const wheelBlock = ["wheelStep", "attachVerticalWheel"]
  .map((name) => new RegExp(`^ {2}function ${name}\\([\\s\\S]*?^ {2}\\}$`, "m").exec(code)?.[0] ?? "")
  .join("\n");

interface Harness {
  /** 欄の上でホイールを回す。戻り値は、欄の横の送りと、既定の動きを止めたか */
  wheel(event: Record<string, unknown>): { scrollLeft: number; prevented: boolean };
  refresh(): void;
  setSetting(value: string): void;
  setVertical(value: boolean): void;
  isOn(): boolean;
  takeIncoming(text: string): void;
  typed(text: string): void;
  compositionStart(): void;
  compositionEnd(): void;
  setWriteFromOutside(text: string): void;
  calls: string[];
  bodyClasses: Set<string>;
  composeWanted(): boolean;
  writeValue(): string;
  /** 用語の位置が届いた（本文の便の terms と同じ受け方） */
  deliverTerms(text: string, spans: Array<{ start: number; end: number; kind: string }>): void;
  /** 予約した描き直し（requestAnimationFrame）を1回まわす */
  frame(): void;
  /** 色の登録簿（CSS.highlights）の中身：名前 → 範囲ごとの [頭の字の data-i, 終わりの字の data-i] */
  highlights(): Record<string, Array<[number, number]>>;
  /** 描いた字のうち、用語の色のクラス（mark-種類）が付いた字：data-i → クラス */
  termClasses(): Record<string, string>;
  /** 押された要素から、右の入力欄の用語を引く（右クリックの品書き・ホバーのチップが使う） */
  termFromTarget(target: unknown): { id: string } | null;
  /** 欄に描いた HTML */
  drawnHtml(): string;
  /** 日本語入力が字の場所を尋ねる。返した箱の左の端（作り物の箱は、左の端が data-i の10倍） */
  characterBounds(start: number, end: number): number[];
}

/** 塊を作り物の画面の上で動かす */
function harness(options: { editContext: boolean; composeOn: boolean }): Harness {
  const calls: string[] = [];
  const bodyClasses = new Set<string>();
  const run = new Function(
    "calls",
    "bodyClasses",
    "withEditContext",
    "startCompose",
    `
    const listeners = {};
    let drawnFor = null;
    let drawn = [];
    const element = {
      style: {},
      dataset: {},
      innerHTML: "",
      setAttribute() {},
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      // 位置で引く字だけに答える（カーソルの印などは無いことにする）
      querySelector(selector) {
        const m = /^\\[data-i="(-?\\d+)"\\](?:\\[data-n="(\\d+)"\\])?$/.exec(selector);
        if (!m) return null;
        return this.querySelectorAll("[data-i]").find((s) => s.dataset.i === m[1] && (!m[2] || s.dataset.n === m[2])) || null;
      },
      // 描いた字（data-i の span）を innerHTML から読む（色を置く所を確かめるため）。
      // **innerHTML が替わるまで同じ字を返す**——描き直しなしで付け外したクラスが残るように
      querySelectorAll(selector) {
        if (selector !== "[data-i]") return [];
        if (drawnFor !== this.innerHTML) {
          drawnFor = this.innerHTML;
          drawn = [];
          const pattern = /<span data-i="(\\d+)" data-n="(\\d+)"(?: class="([^"]*)")?>/g;
          let m;
          while ((m = pattern.exec(this.innerHTML)) !== null) {
            const names = new Set((m[3] || "").split(" ").filter(Boolean));
            drawn.push({
              dataset: { i: m[1], n: m[2] },
              classList: {
                names,
                add(...cs) { for (const c of cs) names.add(c); },
                remove(...cs) { for (const c of cs) names.delete(c); },
                contains(c) { return names.has(c); },
              },
              getBoundingClientRect() { return { left: Number(this.dataset.i) * 10, top: 0, right: 0, bottom: 0 }; },
            });
          }
        }
        return drawn;
      },
      getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 100 }; },
      // 押された字が欄の中か（作り物の字は、欄の外を名乗る印 outside が無ければ中とする）
      contains(node) { return !!node && node.outside !== true; },
      focus() { calls.push("rline.focus"); },
      classList: { toggle() {} },
      scrollLeft: 0,
      scrollTop: 0,
    };
    const document = {
      getElementById(id) { return id === "rline" ? element : null; },
      createRange() {
        return {
          head: null,
          tail: null,
          setStartBefore(node) { this.head = node; },
          setEndAfter(node) { this.tail = node; },
        };
      },
      body: { classList: { add(c) { bodyClasses.add(c); }, remove(c) { bodyClasses.delete(c); } } },
      activeElement: null,
    };
    let contextText = null;
    function FakeContext(init) {
      contextText = init.text;
      this.addEventListener = function (type, fn) { (listeners["ec:" + type] = listeners["ec:" + type] || []).push(fn); };
      this.updateText = function (s, e, t) { calls.push("ec.updateText"); };
      this.updateSelection = function () {};
      this.updateControlBounds = function () {};
      this.updateSelectionBounds = function () {};
      this.updateCharacterBounds = function (start, rects) { bounds = rects.map((r) => r.left); };
    }
    let bounds = [];
    function DOMRect() { this.left = -1; }
    const window = withEditContext ? { EditContext: FakeContext, addEventListener() {} } : { addEventListener() {} };
    const vscode = { postMessage(m) { calls.push("post:" + m.type); } };
    const note = { textContent: "" };
    function watchImeEnter() { return function () { return false; }; }
    let vertical = true;
    let updateTaken = true;
    let composeOn = startCompose;
    let composeWanted = false;
    let current = "朝の駅";
    // ルビと傍点の組みは、この台では見ない（core/rightImeLineChunks.test.ts と e2e/manuscriptRlineChunks.test.ts が見る）
    const composeNotation = "curly";
    function composeParts(line) { return [{ kind: "text", src: line, base: line, reading: "" }]; }
    const write = {
      value: "朝の駅",
      selectionStart: 0,
      selectionEnd: 0,
      focus() { calls.push("write.focus"); },
      setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    };
    function composeSelectionNow() { return { start: 1, end: 1 }; }
    function composeLeave() { calls.push("composeLeave"); composeOn = false; }
    function composeUnwrapStaleMarks() {}
    function composeSend() { calls.push("composeSend"); }
    function composeEnter() { calls.push("composeEnter"); composeOn = true; }
    function aloudFinish() {}
    // 飛ぶ・探すの塊は、この台には無い（欄での動きは manuscriptRlineJump.test.ts が見る）
    function notifyCaret() {}
    function plChanged() {}
    function revealFlashClear() {}
    function findOnEdit() {}
    // 上の［保存］の字（この台では見ない。manuscriptEditorSave.test.ts が見る）
    function saveStateTyped() {}
    // 作者の手の数（この台では見ない。test/e2e/manuscriptUndoHand.test.ts が見る）
    let handActs = 0;
    const enterSurface = () => (rlOn ? rline : compose).focus();
    const MEMO_MARKERS = null;
    function memoClassesOf(lines) { return lines.map(() => ""); }
    function send() { if (write.value === current) return; current = write.value; calls.push("send:" + write.value); }
    function isOwnEcho() { return false; }
    function forgetSent() { calls.push("forgetSent"); }
    function setEditBase() {}
    function logRebuildFromIncoming() {}
    function setTimeout(fn) { fn(); }
    // 用語の色（組んで書く面と同じ登録簿・同じ4種の名前。本物は塊の外にある）
    const CSS = { highlights: new Map() };
    function Highlight(...ranges) { this.ranges = ranges; }
    const COMPOSE_HIGHLIGHTS = ["character", "location", "ability", "organization"];
    function composeHighlightsUsable() { return true; }
    function composeClearHighlights() {
      for (const kind of COMPOSE_HIGHLIGHTS) CSS.highlights.delete("novelai-term-" + kind);
    }
    let termSpans = [];
    let termsForText = null;
    const frames = [];
    function requestAnimationFrame(fn) { frames.push(fn); return frames.length; }
    function cancelAnimationFrame() {}
    ${tcyBlock}
    ${wheelBlock}
    ${block}
    return {
      wheel(event) {
        let prevented = false;
        const sent = Object.assign(
          { deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false },
          event,
          { preventDefault() { prevented = true; } }
        );
        for (const fn of listeners.wheel || []) fn(sent);
        return { scrollLeft: element.scrollLeft, prevented };
      },
      drawnHtml() { return element.innerHTML; },
      characterBounds(start, end) {
        for (const fn of listeners["ec:characterboundsupdate"] || []) fn({ rangeStart: start, rangeEnd: end });
        return bounds;
      },
      refresh: rlRefresh,
      setSetting(v) { rlSetting = v; },
      setVertical(v) { vertical = v; },
      isOn() { return rlOn; },
      takeIncoming: rlTakeIncoming,
      typed(t) {
        for (const fn of listeners["ec:textupdate"] || []) {
          fn({ updateRangeStart: contextText.length, updateRangeEnd: contextText.length, text: t, selectionStart: contextText.length + t.length });
        }
      },
      setWriteFromOutside(t) { write.value = t; send(); },
      compositionStart() { for (const fn of listeners["ec:compositionstart"] || []) fn({}); },
      compositionEnd() { for (const fn of listeners["ec:compositionend"] || []) fn({}); },
      composeWanted() { return composeWanted; },
      writeValue() { return write.value; },
      deliverTerms(t, spans) {
        // 本物の受け口（message.terms）と同じ順：位置と元の本文を覚えてから、両方の面へ予約する
        termSpans = spans;
        termsForText = t;
        rlScheduleHighlight();
      },
      frame() {
        const due = frames.splice(0, frames.length);
        for (const fn of due) fn();
      },
      highlights() {
        const out = {};
        for (const [name, h] of CSS.highlights) {
          out[name] = h.ranges.map((r) => [Number(r.head.dataset.i), Number(r.tail.dataset.i)]);
        }
        return out;
      },
      termFromTarget(target) { return rlTermFromTarget(target); },
      termClasses() {
        const out = {};
        for (const span of element.querySelectorAll("[data-i]")) {
          for (const name of span.classList.names) if (name.startsWith("mark-")) out[span.dataset.i] = name;
        }
        return out;
      },
    };
    `
  );
  const api = run(calls, bodyClasses, options.editContext, options.composeOn);
  return { ...api, calls, bodyClasses };
}

describe("右傍線の入力欄のつなぎ", () => {
  it("塊が台本に入っている（中身は core/rightImeLineScript.ts）", () => {
    expect(block.length).toBeGreaterThan(0);
    expect(code).toContain("function rlCreateSession(");
    expect(html).toContain('<div id="rline"');
  });

  it("既定（左）では、選び直しても打つ面・組んで書く面に触らない", () => {
    const h = harness({ editContext: true, composeOn: true });
    h.refresh();
    expect(h.isOn()).toBe(false);
    expect(h.bodyClasses.size).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it("右を選んでも、横書きでは今までの面のまま", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.setSetting("right");
    h.setVertical(false);
    h.refresh();
    expect(h.isOn()).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("EditContext が無ければ今までの面のまま。理由は1回だけ出す", () => {
    const h = harness({ editContext: false, composeOn: false });
    h.setSetting("right");
    h.refresh();
    h.refresh();
    expect(h.isOn()).toBe(false);
    expect(h.calls).toEqual(["post:log"]);
  });

  it("縦書きで右を選ぶと右の入力欄へ。組んで書くの覚えは残し、横書きにすると組んで書くへ戻る", () => {
    const h = harness({ editContext: true, composeOn: true });
    h.setSetting("right");
    h.refresh();
    expect(h.isOn()).toBe(true);
    expect(h.bodyClasses.has("rline")).toBe(true);
    expect(h.calls).toContain("composeLeave");
    // 出る前に、組んで書く面のまだ送っていない字（変換中に押して確定した字）を送る
    expect(h.calls.indexOf("composeSend")).toBeGreaterThanOrEqual(0);
    expect(h.calls.indexOf("composeSend")).toBeLessThan(h.calls.indexOf("composeLeave"));
    // 組んで書くの望みを残したまま（remember が compose: true を覚える）
    expect(h.composeWanted()).toBe(true);

    h.setVertical(false);
    h.refresh();
    expect(h.isOn()).toBe(false);
    expect(h.bodyClasses.has("rline")).toBe(false);
    expect(h.calls.at(-1)).toBe("composeEnter");
    expect(h.composeWanted()).toBe(false);
  });

  /** 作者の報告 2026-12-24「統合縦書きでマウスのローラー動かしてもスクロールしなかった」（設計書6.25.4） */
  describe("マウスのホイール", () => {
    function right(): Harness {
      const h = harness({ editContext: true, composeOn: true });
      h.setSetting("right");
      h.refresh();
      expect(h.isOn()).toBe(true);
      return h;
    }

    it("手前へ回すと読み進む向き（左）へ送り、戻すと戻る", () => {
      const h = right();
      expect(h.wheel({ deltaY: 120 })).toEqual({ scrollLeft: -120, prevented: true });
      expect(h.wheel({ deltaY: -120 })).toEqual({ scrollLeft: 0, prevented: true });
    });

    it("縦横を切り替えて入り直したあとも、1回の回転で1回ぶんだけ送る", () => {
      const h = right();
      h.setVertical(false);
      h.refresh();
      h.setVertical(true);
      h.refresh();
      expect(h.wheel({ deltaY: 100 })).toEqual({ scrollLeft: -100, prevented: true });
    });

    it("修飾キー付き・横なぞりは、ほかの面と同じく既定にまかせる", () => {
      const h = right();
      for (const event of [
        { deltaY: 120, ctrlKey: true },
        { deltaY: 120, shiftKey: true },
        { deltaY: 120, altKey: true },
        { deltaY: 120, metaKey: true },
        { deltaX: 120, deltaY: 30 },
      ]) {
        expect(h.wheel(event), JSON.stringify(event)).toEqual({ scrollLeft: 0, prevented: false });
      }
    });
  });

  /** 押した所のカーソルは打つ面の値にも置く（rlSyncWriteCaret）ので、読み直す所の決め方は同じでよい */
  it("読み上げ中に本文を押すと、ほかの面と同じくそこから読み直す受け口が付いている", () => {
    for (const face of ["write", "compose", "rline"]) {
      expect(code, face).toContain(`${face}.addEventListener("click", aloudJumpToClick);`);
    }
  });

  it("打った字は打つ面の値を揃えて send で送る（同じ道）", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.setSetting("right");
    h.refresh();
    h.typed("は");
    expect(h.writeValue()).toBe("朝の駅は");
    expect(h.calls).toContain("send:朝の駅は");
    // 塊は edit の知らせを自分で作らない
    expect(block).not.toContain('type: "edit"');
  });

  it("外から届いた本文は打つ面の値にも入れる", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.setSetting("right");
    h.refresh();
    h.takeIncoming("夜の駅");
    expect(h.writeValue()).toBe("夜の駅");
    expect(h.calls).toContain("forgetSent");
  });

  it("変換中に欄から出ると、変換中の字を確定して1度だけ送る。出たあとの合図では送り直さない（作者の決め 2026-11-30）", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.setSetting("right");
    h.refresh();
    h.compositionStart();
    h.typed("雨音");
    // 変換中は送らない
    expect(h.calls.filter((c) => c.startsWith("send:"))).toEqual([]);
    h.setVertical(false);
    h.refresh();
    expect(h.isOn()).toBe(false);
    expect(h.writeValue()).toBe("朝の駅雨音");
    expect(h.calls.filter((c) => c.startsWith("send:"))).toEqual(["send:朝の駅雨音"]);
    // 遅れて届いた終わりの合図（欄はもう無い）では何も送らない
    h.compositionEnd();
    expect(h.calls.filter((c) => c.startsWith("send:"))).toEqual(["send:朝の駅雨音"]);
  });

  it("欄の外の操作で打つ面の値が新しくなっていれば、出るときに古い欄の字で送り直さない", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.setSetting("right");
    h.refresh();
    // 品書きなどが打つ面の値を変えて送った（欄はまだ揃えていない）
    h.setWriteFromOutside("朝の駅に雨");
    h.setVertical(false);
    h.refresh();
    expect(h.writeValue()).toBe("朝の駅に雨");
    expect(h.calls).not.toContain("send:朝の駅");
  });

  it("組んで書く面の確定の1周あとの送りは、面から出たあとなら送らない（空の本文を文書へ入れない）", () => {
    const start = code.indexOf('compose.addEventListener("compositionend"');
    const handler = code.slice(start, code.indexOf("composeScheduleHighlight();", start));
    const guard = handler.indexOf("if (!composeOn) return;");
    expect(guard, "出たあとの送りを止めていない").toBeGreaterThan(0);
    expect(guard).toBeLessThan(handler.indexOf("composeSend();"));
  });

  /*
    2026-12-09 作者の報告「縦書きの原稿エディターで、設定資料のハイライトが全く付かない」。
    作者の設定は「変換中の線」＝右。右の入力欄は字を自分で描くのに、用語の色を置く処理が
    無かった（色は打つ面の重ね敷きと、組んで書く面の Custom Highlight にしか無い）。
    2026-12-12 作者の指摘「文字が切れてますね」：Custom Highlight で重ねると、縦書きの1字の
    span では字の左側が削られた。色は字の span のクラス（.mark-種類）で付け、登録簿は使わない
  */
  it("右の入力欄に入ると、用語の色が名前の字のクラスに載る（色の登録簿は使わない）", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.deliverTerms("朝の駅", [
      { start: 0, end: 1, kind: "character" },
      { start: 2, end: 3, kind: "location" },
    ]);
    h.setSetting("right");
    h.refresh();
    h.frame();
    expect(h.termClasses()).toEqual({ 0: "mark-character", 2: "mark-location" });
    expect(h.highlights()).toEqual({});
  });

  it("2字以上の用語は、間の字にもクラスが付く", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.deliverTerms("朝の駅", [{ start: 0, end: 3, kind: "organization" }]);
    h.setSetting("right");
    h.refresh();
    h.frame();
    expect(h.termClasses()).toEqual({ 0: "mark-organization", 1: "mark-organization", 2: "mark-organization" });
  });

  it("打って本文が先へ進んだら色を消し、その本文の用語が届いたら置き直す（ずれた色を出さない）", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.deliverTerms("朝の駅", [{ start: 2, end: 3, kind: "location" }]);
    h.setSetting("right");
    h.refresh();
    h.frame();
    expect(h.termClasses()).toEqual({ 2: "mark-location" });
    h.typed("は");
    h.frame();
    expect(h.termClasses()).toEqual({});
    // 自分が送った本文の返事は描き直さない（echo）。用語の便だけで置き直す
    h.deliverTerms("朝の駅は", [{ start: 2, end: 4, kind: "location" }]);
    h.frame();
    expect(h.termClasses()).toEqual({ 2: "mark-location", 3: "mark-location" });
    expect(h.highlights()).toEqual({});
  });

  it("描き直しなしで違う本文の用語が届いたら、前に付けたクラスを外す。用語が0件になったときも", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.deliverTerms("朝の駅", [{ start: 0, end: 1, kind: "character" }]);
    h.setSetting("right");
    h.refresh();
    h.frame();
    expect(h.termClasses()).toEqual({ 0: "mark-character" });
    h.deliverTerms("朝の駅だ", [{ start: 0, end: 1, kind: "character" }]);
    h.frame();
    expect(h.termClasses()).toEqual({});
    h.deliverTerms("朝の駅", [{ start: 1, end: 2, kind: "ability" }]);
    h.frame();
    expect(h.termClasses()).toEqual({ 1: "mark-ability" });
    h.deliverTerms("朝の駅", []);
    h.frame();
    expect(h.termClasses()).toEqual({});
  });

  it("変換中に字が先へ進んだら、どの字にも色のクラスを付けない", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.deliverTerms("朝の駅", [{ start: 0, end: 1, kind: "character" }]);
    h.setSetting("right");
    h.refresh();
    h.frame();
    h.compositionStart();
    h.typed("え");
    h.frame();
    expect(h.termClasses()).toEqual({});
    expect(h.highlights()).toEqual({});
  });

  it("欄から出たら色を消す。出たあとに遅れて来た描き直しでは置かない（組んで書く面と取り合わない）", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.deliverTerms("朝の駅", [{ start: 0, end: 1, kind: "character" }]);
    h.setSetting("right");
    h.refresh();
    h.frame();
    expect(h.termClasses()).toEqual({ 0: "mark-character" });
    // 用語が届いて予約したまま、横書きにして欄から出る
    h.deliverTerms("朝の駅", [{ start: 0, end: 1, kind: "character" }]);
    h.setVertical(false);
    h.refresh();
    expect(h.termClasses()).toEqual({});
    h.frame();
    expect(h.termClasses()).toEqual({});
    expect(h.highlights()).toEqual({});
  });

  it("欄にいないときに用語が届いても、右の入力欄の側は何も置かない", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.deliverTerms("朝の駅", [{ start: 0, end: 1, kind: "character" }]);
    h.frame();
    expect(h.termClasses()).toEqual({});
    expect(h.highlights()).toEqual({});
  });

  it("右の入力欄の塊は Custom Highlight の登録簿に触らない（縦書きの1字で字が欠けるため）", () => {
    expect(block).not.toContain("CSS.highlights");
    expect(block).not.toContain("new Highlight(");
  });

  it("半角の1〜2字は縦中横の印（tcy）で1つに描く。規則は組んで書く面と同じもの", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.setSetting("right");
    h.refresh();
    h.takeIncoming("第12話のD３と2026年");
    expect([...h.drawnHtml().matchAll(/class="tcy">([^<]*)</g)].map((m) => m[1])).toEqual(["12", "D"]);
  });

  it("縦中横のうしろの字の場所を日本語入力に訊かれたら、まとまりの箱を返す（空の箱だと候補の窓が飛ぶ）", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.setSetting("right");
    h.refresh();
    h.takeIncoming("第12話");
    expect(h.characterBounds(1, 4)).toEqual([10, 10, 30]);
  });

  it("用語が縦中横のうしろの字から始まっても、まとまりに色が付き、押せば引ける", () => {
    const h = harness({ editContext: true, composeOn: false });
    h.setSetting("right");
    h.refresh();
    const text = "第1D班";
    h.takeIncoming(text);
    h.deliverTerms(text, [{ start: 2, end: 4, kind: "organization" }]);
    h.frame();
    expect(h.termClasses()).toEqual({ 1: "mark-organization", 3: "mark-organization" });
    const span = { dataset: { i: "1", n: "2" } };
    expect(h.termFromTarget({ closest: () => span })).toMatchObject({ start: 2 });
  });

  it("用語の便を受ける所が、右の入力欄の色も予約する", () => {
    const start = code.indexOf("if (Array.isArray(message.terms)) {");
    const handler = code.slice(start, code.indexOf("}", code.indexOf("composeScheduleHighlight();", start)));
    expect(handler).toContain("rlScheduleHighlight();");
  });

  /*
    2026-12-12 夜 作者の報告「右クリックで資料が開かない」（設定「変換中の線」＝右）。色は付くのに、
    品書きの先頭に「設定資料を見る」が出なかった。右の入力欄にいる間は組んで書く面から出ているので
    （composeOn が偽）、右クリックは打つ面の引き方（termFrom）へ行き、押された字（#rline の span）は
    textarea でも .term でもないので null になっていた
  */
  it("右の入力欄の字（data-i）を押すと、その位置の用語を引く。欄にいないとき・字でない所では引かない", () => {
    const h = harness({ editContext: true, composeOn: false });
    const spans = [{ id: "char_001", start: 0, end: 1, kind: "character" }];
    const charAt = (i: number, outside = false) => {
      const el = { dataset: { i: String(i) }, outside };
      return { closest: (selector: string) => (selector === "[data-i]" ? el : null) };
    };
    h.deliverTerms("朝の駅", spans);
    // 欄に入る前（打つ面・組んで書く面の引き方の番）
    expect(h.termFromTarget(charAt(0))).toBeNull();
    h.setSetting("right");
    h.refresh();
    expect(h.isOn()).toBe(true);
    expect(h.termFromTarget(charAt(0))?.id).toBe("char_001");
    expect(h.termFromTarget(charAt(1))).toBeNull();
    // 字の無い所（欄そのもの・行の間）と、欄の外の字
    expect(h.termFromTarget({ closest: () => null })).toBeNull();
    expect(h.termFromTarget(charAt(0, true))).toBeNull();
    expect(h.termFromTarget(null)).toBeNull();
  });

  it("右クリックの品書きは、右の入力欄にいる間は押された字から用語を引く", () => {
    const start = code.indexOf('document.addEventListener("contextmenu"');
    const handler = code.slice(start, code.indexOf("openMenu(", start));
    expect(handler).toContain("rlOn");
    expect(handler).toContain("rlTermFromTarget(event.target)");
    // 右の入力欄の判定は、組んで書く面より先（入っている間 composeOn は偽だが、順を固定する）
    expect(handler.indexOf("rlTermFromTarget")).toBeLessThan(handler.indexOf("composeTermAt"));
  });

  it("本文の便を受ける所：右の入力欄にいないときは今までどおり takeIncoming", () => {
    expect(code).toContain(
      "} else if (rlOn) rlTakeIncoming(message.text, undoCaret);\n      else takeIncoming(message.text, undoCaret);"
    );
    expect(code).toContain("if (composeWanted && !composeOn && !rlOn) {");
  });
});
