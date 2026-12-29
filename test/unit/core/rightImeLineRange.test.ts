import { describe, expect, it } from "vitest";
import { RIGHT_IME_LINE_SOURCE } from "../../../src/core/rightImeLineScript";

/**
 * 右傍線の入力欄の範囲の選択（設計書6.25.2）。画面に埋めるのと同じ文字列を動かす。
 * 画面とのつなぎは `test/e2e/manuscriptRlineSelect.test.ts`
 */
interface State { text: string; selection: number; anchor: number; composing: boolean }
interface Session {
  state(): State;
  key(kind: string, extend?: boolean): boolean;
  select(anchor: number, head: number): void;
  moveCaret(to: number, dir?: number, extend?: boolean): void;
  insert(text: string): void;
  textUpdate(update: { start: number; end: number; text: string; selection: number }): void;
  compositionStart(): void;
  compositionEnd(): void;
  incoming(text: string, undoCaret?: number): string;
}
interface Api {
  rlCreateSession(text: string, hooks: Record<string, unknown>): Session;
  rlRangeOf(state: State): { start: number; end: number };
  rlRenderHtml(state: State, runs: Array<{ start: number; end: number }>): string;
  rlWordAround(text: string, at: number): { start: number; end: number };
  rlParagraphAround(text: string, at: number): { start: number; end: number };
  rlKeyKind(event: Record<string, unknown>, vertical: boolean, isImeEnter: () => boolean, mac?: boolean): string | null;
}
const api = new Function(
  `${RIGHT_IME_LINE_SOURCE}\nreturn { rlCreateSession, rlRangeOf, rlRenderHtml, rlWordAround, rlParagraphAround, rlKeyKind };`
)() as Api;

/** EditContext の写し。欄が伝えたとおりに本文と選びを持ち、打鍵はその選びと替えて届ける */
function setup(text: string, tcy = false) {
  let current = text;
  const context = { text, start: 0, end: 0 };
  const deferred: Array<() => void> = [];
  const session = api.rlCreateSession(text, {
    commit(next: string) { current = next; },
    isOwnEcho: () => false,
    forgetSent() {},
    setEditBase() {},
    current: () => current,
    defer(fn: () => void) { deferred.push(fn); },
    tellContext(s: number, e: number, t: string, sel: number) {
      context.text = context.text.slice(0, s) + t + context.text.slice(e);
      context.start = context.end = sel;
    },
    tellSelection(s: number, e: number) { context.start = s; context.end = e; },
    render() {},
    addMemo() {},
    tcyRuns: (t: string) => (tcy ? [...t.matchAll(/[0-9]{2}/g)].map((m) => ({ start: m.index, end: m.index + 2 })) : []),
  });
  session.moveCaret(0);
  const type = (t: string): void => {
    const { start, end } = context;
    context.text = context.text.slice(0, start) + t + context.text.slice(end);
    context.start = context.end = start + t.length;
    session.textUpdate({ start, end, text: t, selection: start + t.length });
  };
  const tick = (): void => deferred.splice(0).forEach((fn) => fn());
  return { session, context, type, tick, current: () => current };
}

describe("範囲の選択", () => {
  it("選んで打つ・消す・貼るの総当たりで、本文・送った本文・日本語入力の側の本文と選びが食い違わない", () => {
    const text = "あ𠮷い\n12う！";
    const actions: Array<[string, (t: ReturnType<typeof setup>, s: number, e: number) => string]> = [
      ["打つ", (t, s, e) => { t.type("x"); return text.slice(0, s) + "x" + text.slice(e); }],
      ["貼る", (t, s, e) => { t.session.insert("貼\n"); return text.slice(0, s) + "貼\n" + text.slice(e); }],
      ["改行", (t, s, e) => { t.session.key("newline"); return text.slice(0, s) + "\n" + text.slice(e); }],
      ...["backspace", "delete", "wordBackspace", "wordDelete"].map(
        (kind): [string, (t: ReturnType<typeof setup>, s: number, e: number) => string] => [
          kind,
          (t, s, e) => { t.session.key(kind); return text.slice(0, s) + text.slice(e); },
        ]
      ),
      ["変換", (t, s, e) => {
        t.session.compositionStart();
        t.type("か");
        t.session.compositionEnd();
        t.tick();
        return text.slice(0, s) + "か" + text.slice(e);
      }],
    ];
    // サロゲートの対の間は、欄の動きでは指せない
    const places = Array.from({ length: text.length + 1 }, (_, i) => i).filter((i) => i !== 2);
    let tried = 0;
    for (const [name, act] of actions) {
      for (const from of places) {
        for (const to of places) {
          if (from === to) continue;
          const t = setup(text);
          t.session.select(from, to);
          const label = `${name} ${from}→${to}`;
          expect([t.context.start, t.context.end], label).toEqual([Math.min(from, to), Math.max(from, to)]);
          expect(t.session.state().selection, `${label}：カーソルは引いた先`).toBe(to);
          const want = act(t, Math.min(from, to), Math.max(from, to));
          const state = t.session.state();
          expect(state.text, label).toBe(want);
          expect(t.current(), label).toBe(want);
          expect(t.context.text, label).toBe(want);
          expect([t.context.start, t.context.end, state.anchor], label).toEqual([state.selection, state.selection, state.selection]);
          tried++;
        }
      }
    }
    expect(tried).toBe(actions.length * places.length * (places.length - 1));
  });

  it("縦中横のまとまりの途中では切れない", () => {
    const t = setup("あ12い", true);
    t.session.select(2, 4);
    expect(api.rlRangeOf(t.session.state())).toEqual({ start: 1, end: 4 });
    t.session.select(4, 2);
    expect(api.rlRangeOf(t.session.state())).toEqual({ start: 1, end: 4 });
  });

  it("Shift なしの ↑↓ は範囲の端で解き、Shift と一緒なら選び始めた端を残す", () => {
    const t = setup("あいうえお");
    t.session.select(4, 1);
    t.session.key("back", true);
    expect(api.rlRangeOf(t.session.state())).toEqual({ start: 0, end: 4 });
    t.session.key("forward");
    expect(t.session.state()).toMatchObject({ selection: 4, anchor: 4 });
    t.session.select(1, 4);
    t.session.key("back");
    expect(t.session.state()).toMatchObject({ selection: 1, anchor: 1 });
  });

  it("外で本文が変わったら同じ字を選んだまま。取り消しで戻したら解く", () => {
    const t = setup("あいうえお");
    t.session.select(1, 3);
    t.session.incoming("前あいうえお");
    expect(api.rlRangeOf(t.session.state())).toEqual({ start: 2, end: 4 });
    expect([t.context.start, t.context.end]).toEqual([2, 4]);
    t.session.incoming("あいうえお", 2);
    expect(t.session.state()).toMatchObject({ selection: 2, anchor: 2 });
  });

  it("選んだ字だけに印が付く。選んでいなければ1つも付かない", () => {
    const base = { text: "あ<い", composing: false, formats: [] };
    const html = api.rlRenderHtml({ ...base, selection: 3, anchor: 1 } as State, []);
    expect([...html.matchAll(/data-i="(\d+)"[^>]*rl-sel/g)].map((m) => m[1])).toEqual(["1", "2"]);
    expect(api.rlRenderHtml({ ...base, selection: 1, anchor: 1 } as State, [])).not.toContain("rl-sel");
  });

  it("語と段落の範囲。空の段落・本文の末でも落ちない", () => {
    const text = "朝の駅。\n\n白い";
    expect(api.rlWordAround(text, 2)).toEqual({ start: 2, end: 3 });
    expect(api.rlWordAround(text, 5)).toEqual({ start: 5, end: 5 });
    expect(api.rlWordAround(text, 4)).toEqual({ start: 3, end: 4 });
    expect(api.rlWordAround(text, text.length).end).toBe(text.length);
    expect(api.rlParagraphAround(text, 2)).toEqual({ start: 0, end: 4 });
    expect(api.rlParagraphAround(text, text.length)).toEqual({ start: 6, end: 8 });
  });

  it("全部を選ぶキーは Windows が Ctrl+A、Mac が Command+A。ほかの修飾が混ざれば受けない", () => {
    const kind = (more: Record<string, unknown>, mac = false): string | null =>
      api.rlKeyKind({ key: "a", ...more }, true, () => false, mac);
    expect([kind({ ctrlKey: true }), kind({ metaKey: true }, true)]).toEqual(["selectAll", "selectAll"]);
    expect([kind({}), kind({ ctrlKey: true }, true), kind({ ctrlKey: true, altKey: true }), kind({ ctrlKey: true, shiftKey: true })])
      .toEqual([null, null, null, null]);
  });
});
