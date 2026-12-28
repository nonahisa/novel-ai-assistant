/**
 * Mac の ⌘B のあとに外れた焦点を戻す部品（`views/chordFocusScript.ts`）。
 * 埋め込む JavaScript を、作り物の窓の上で動かす。画面での動きは `test/e2e/menuFocusReturn.test.ts`
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHORD_FOCUS_BACK_MS, HELD_FOCUS_WINDOW_MS, KEEP_CHORD_FOCUS_SOURCE, TYPE_FOCUS_WINDOW_MS } from "../../../src/views/chordFocusScript";

function setup() {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  let now = 1000;
  let focused = false;
  let waiting: (() => void) | undefined;
  let logged = 0;
  const doc = { hasFocus: () => focused, visibilityState: "visible", activeElement: undefined as object | undefined };
  const win = {
    document: doc,
    performance: { now: () => now },
    MessageChannel: class {
      port1 = { onmessage: undefined as (() => void) | undefined, close: () => undefined };
      port2 = { postMessage: () => void (waiting = () => this.port1.onmessage?.()) };
    },
    addEventListener: (type: string, listener: (event: unknown) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
  };
  const fire = (type: string, event: object) => listeners.get(type)?.forEach((one) => one(event));
  const element = (over: object) => {
    const one = { tagName: "DIV", isContentEditable: false, isConnected: true, focusCalls: 0, focus: () => void ((one.focusCalls += 1), (focused = true)), contains: (other: object) => other === one, closest: () => null as object | null, ...over };
    return one;
  };
  const compose = element({ isContentEditable: true });
  new Function("win", "onBack", `${KEEP_CHORD_FOCUS_SOURCE}\nkeepChordFocus(win, onBack);`)(win, () => void (logged += 1));
  return {
    compose,
    element,
    doc,
    fire,
    logged: () => logged,
    haveFocus: (on: boolean) => void (focused = on),
    /** もとから、この欄が焦点を持っている */
    hold: (field: object) => void ((focused = true), (doc.activeElement = field)),
    /** 左の列を開くキー（Ctrl+B・⌘B） */
    chord: (event: object = { ctrlKey: true }) => fire("keydown", { key: "b", ...event }),
    lose: () => {
      focused = false;
      fire("blur", { target: win });
    },
    pass: (ms: number) => {
      now += ms;
      // まだ早ければ、部品が次の便を出し直す
      const run = waiting;
      waiting = undefined;
      run?.();
    },
  };
}

describe("keepChordFocus（⌘B のあとに外れた焦点を戻す）", () => {
  it("焦点のある打つ欄を押して外れたら戻す（受け直す合図は来ない）", () => {
    const s = setup();
    s.hold(s.compose);
    s.chord();
    s.fire("pointerdown", { button: 0, target: s.compose });
    s.pass(2);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(1);
    expect(s.logged()).toBe(1);
  });

  it.each(["a", "Process", "Backspace", "Enter", "ArrowLeft"])("押さずに打った直後（%s）に外れたら、打つ欄へ1回だけ戻す（Ctrl+B で左の列を開いて打ち続けた形）", (key) => {
    const s = setup();
    s.hold(s.compose);
    s.chord();
    s.pass(800);
    s.fire("keydown", { key });
    s.pass(4);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(1);
    expect(s.logged()).toBe(1);
    // 次に外れたのは、打った直後ではない
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(1);
  });

  it.each([
    ["窓を開くことがあるキー（Ctrl+字）", { key: "b", ctrlKey: true }],
    ["⌘ のキー", { key: "b", metaKey: true }],
    ["Alt のキー", { key: "b", altKey: true }],
    ["Tab", { key: "Tab" }],
    ["Esc", { key: "Escape" }],
    ["F キー", { key: "F1" }],
    ["修飾キーだけ", { key: "Meta" }],
  ])("%sの直後に外れたときは戻さない", (_name, event) => {
    const s = setup();
    s.hold(s.compose);
    s.chord();
    // 先に打った字の見張りも、ここで終わる
    s.fire("keydown", { key: "a" });
    s.fire("keydown", event);
    s.pass(4);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(0);
  });

  it("打ってから間があって外れた・打つ欄でない所で打ったときは戻さない", () => {
    const late = setup();
    late.hold(late.compose);
    late.chord();
    late.fire("keydown", { key: "a" });
    late.pass(TYPE_FOCUS_WINDOW_MS);
    late.lose();
    late.pass(CHORD_FOCUS_BACK_MS);
    expect(late.compose.focusCalls).toBe(0);
    const button = setup();
    const one = button.element({ tagName: "BUTTON" });
    button.hold(one);
    button.chord();
    button.fire("keydown", { key: "a" });
    button.pass(4);
    button.lose();
    button.pass(CHORD_FOCUS_BACK_MS);
    expect(one.focusCalls).toBe(0);
  });

  it.each(["押した", "打った"])("%s直後に、マウスが原稿の外へ出てから外れたときは戻さない（ほかの欄を押した）", (how) => {
    for (const late of [false, true]) {
      const s = setup();
      s.hold(s.compose);
      s.chord();
      if (how === "押した") s.fire("pointerdown", { button: 0, target: s.compose });
      else s.fire("keydown", { key: "a" });
      s.pass(2);
      // 出た知らせは、外れた知らせより遅れて届くことがある
      if (!late) s.fire("pointerout", { relatedTarget: null });
      s.lose();
      if (late) s.fire("pointerout", { relatedTarget: null });
      s.pass(CHORD_FOCUS_BACK_MS);
      expect(s.compose.focusCalls).toBe(0);
    }
  });

  it("原稿の中でマウスが動いただけ・前に外へ出ていただけなら、見張りを続ける", () => {
    const s = setup();
    s.hold(s.compose);
    s.chord();
    s.fire("pointerout", { relatedTarget: null });
    s.fire("keydown", { key: "a" });
    s.fire("pointerout", { relatedTarget: s.compose });
    s.pass(4);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(1);
  });

  it.each(["F1", "Escape", "Tab"])("押した直後に %s を押して外れたときは戻さない（窓や別の画面が開く）", (key) => {
    const s = setup();
    s.hold(s.compose);
    s.chord();
    s.fire("pointerdown", { button: 0, target: s.compose });
    s.fire("keydown", { key });
    s.pass(4);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(0);
  });

  it.each(["押した", "打った"])("左の列を開くキーを使っていなければ、%s直後に外れても戻さない（作者がほかの欄へ移った）", (how) => {
    const s = setup();
    s.hold(s.compose);
    if (how === "押した") s.fire("pointerdown", { button: 0, target: s.compose });
    else s.fire("keydown", { key: "a" });
    s.pass(2);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(0);
  });

  it.each([["Ctrl+S", { key: "s", ctrlKey: true }], ["⌘F", { key: "f", metaKey: true }], ["Shift+B", { key: "B", shiftKey: true }]])("%s のあとは見張らない（列を開くキーでない）", (_name, event) => {
    const s = setup();
    s.hold(s.compose);
    s.fire("keydown", event);
    s.pass(1_600);
    s.fire("keydown", { key: "a" });
    s.pass(2);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(0);
  });

  it("日本語入力が入っていて、キーの名前が B でなくても、⌘B と分かる", () => {
    const s = setup();
    s.hold(s.compose);
    s.fire("keydown", { key: "Process", code: "KeyB", metaKey: true });
    s.pass(300);
    s.fire("keydown", { key: "Process", code: "KeyA" });
    s.pass(4);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(1);
  });

  it("⌘B のあと間があいたら、最初の入力だけを見張る。すぐ打ち続けたときは、列が出来るまでの何字かを見張る", () => {
    const wait = setup();
    wait.hold(wait.compose);
    wait.chord({ metaKey: true });
    wait.pass(3_000);
    wait.fire("keydown", { key: "a" });
    wait.pass(100);
    wait.fire("keydown", { key: "b" });
    wait.pass(4);
    wait.lose();
    wait.pass(CHORD_FOCUS_BACK_MS);
    expect(wait.compose.focusCalls).toBe(0);
    const quick = setup();
    quick.hold(quick.compose);
    quick.chord({ metaKey: true });
    for (const key of ["a", "b", "c"]) {
      quick.pass(100);
      quick.fire("keydown", { key });
    }
    quick.pass(4);
    quick.lose();
    quick.pass(CHORD_FOCUS_BACK_MS);
    expect(quick.compose.focusCalls).toBe(1);
  });

  it("1行の欄で Enter を押した直後に外れたときは戻さない（探す・決めるで別の画面が開くことがある）", () => {
    const s = setup();
    const search = s.element({ tagName: "INPUT", type: "search" });
    s.hold(search);
    s.chord();
    s.fire("keydown", { key: "Enter" });
    s.pass(4);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(search.focusCalls).toBe(0);
  });

  it.each([
    ["焦点のある打つ欄の、外を押した", (s: ReturnType<typeof setup>) => (s.hold(s.compose), s.chord(), s.fire("pointerdown", { button: 0, target: s.element({}) }), s.pass(2))],
    ["焦点のある打つ欄の、中の部品を押した", (s: ReturnType<typeof setup>) => {
      const link = s.element({ closest: () => ({}) });
      s.compose.contains = () => true;
      s.hold(s.compose);
      s.chord();
      s.fire("pointerdown", { button: 0, target: link });
      s.pass(2);
    }],
    ["焦点のある打つ欄を押して、時間がたってから外れた", (s: ReturnType<typeof setup>) => (s.hold(s.compose), s.chord(), s.fire("pointerdown", { button: 0, target: s.compose }), s.pass(HELD_FOCUS_WINDOW_MS))],
    ["焦点のある打つ欄を右クリックした", (s: ReturnType<typeof setup>) => (s.hold(s.compose), s.chord(), s.fire("pointerdown", { button: 2, target: s.compose }), s.pass(2))],
  ])("%sときは戻さない", (_name, act) => {
    const s = setup();
    act(s);
    s.lose();
    s.pass(CHORD_FOCUS_BACK_MS);
    expect(s.compose.focusCalls).toBe(0);
    expect(s.logged()).toBe(0);
  });

  it("待つ間に焦点が戻っていた・画面が隠れたら触らない", () => {
    const back = setup();
    back.hold(back.compose);
    back.chord();
    back.fire("keydown", { key: "a" });
    back.lose();
    back.haveFocus(true);
    back.pass(CHORD_FOCUS_BACK_MS);
    expect(back.compose.focusCalls).toBe(0);
    const hidden = setup();
    hidden.hold(hidden.compose);
    hidden.chord();
    hidden.fire("keydown", { key: "a" });
    hidden.lose();
    hidden.doc.visibilityState = "hidden";
    hidden.pass(CHORD_FOCUS_BACK_MS);
    expect(hidden.compose.focusCalls).toBe(0);
  });

  it("原稿の画面では、Mac のときだけ見張る", () => {
    const html = readFileSync("src/views/manuscriptEditorHtml.ts", "utf8");
    expect(html.match(/keepChordFocus\(/g)).toHaveLength(1);
    expect(html).toContain('if (/mac/i.test(String(navigator.platform || ""))) keepChordFocus(window');
  });
});
