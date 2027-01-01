import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

/**
 * 本文の下の知らせ（設計書6.124.2・6.124.4）。画面へ渡る本物の台本の区切り（notices）を動かす。
 *
 * - 一言（#note）：字が入ったら出て、10秒か押すと消える
 * - 赤字（#unsent・#saveFail）：場所を取り、取ったときに見ていた所を保つ。変換中は場所を取らない
 */

const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
const block = html.slice(html.indexOf("/* notices:start */"), html.indexOf("/* notices:end */"));

function harness() {
  const env = {
    now: 0,
    nextId: 1,
    timers: [] as Array<{ at: number; fn: () => void; id: number }>,
    note: "",
    alertHeight: 0,
    calls: [] as string[],
    handlers: {} as Record<string, (event: { preventDefault(): void }) => void>,
    prevented: 0,
  };
  const api = new Function(
    "env",
    `
    let composing = false, settling = false, rlOn = false, watch = null, resized = null;
    const rlSession = { isComposing: () => false };
    function setTimeout(fn, ms) { const id = env.nextId++; env.timers.push({ at: env.now + (ms || 0), fn, id }); return id; }
    function clearTimeout(id) { env.timers = env.timers.filter((t) => t.id !== id); }
    function requestAnimationFrame(fn) { return setTimeout(fn, 16); }
    function MutationObserver(fn) { watch = fn; this.observe = () => {}; }
    function ResizeObserver(fn) { resized = fn; this.observe = () => {}; }
    const window = { ResizeObserver };
    const note = {
      get textContent() { return env.note; },
      set textContent(value) { env.note = value; watch(); },
      addEventListener: (type, fn) => { env.handlers[type] = fn; },
    };
    const style = { set height(value) { env.calls.push("height:" + value); } };
    const document = { getElementById: (id) => id === "alerts"
      ? { getBoundingClientRect: () => ({ height: env.alertHeight }) }
      : { style } };
    function scheduleAlignMarks() { env.calls.push("align"); }
    function viewResizeAnchor() { env.calls.push("hold"); return "いた所"; }
    function viewKeepThroughResize(anchor) { env.calls.push("keep:" + anchor); }
    ${block}
    return {
      say: (text) => { note.textContent = text; },
      resize: (height) => { env.alertHeight = height; resized(); },
      setComposing: (value) => { composing = value; },
      setSettling: (value) => { settling = value; },
    };
    `
  )(env) as {
    say(text: string): void;
    resize(height: number): void;
    setComposing(value: boolean): void;
    setSettling(value: boolean): void;
  };
  return {
    ...api,
    note: () => env.note,
    calls: () => env.calls,
    press(): boolean {
      let prevented = false;
      const event = { preventDefault: () => { prevented = true; } };
      env.handlers.mousedown?.(event);
      env.handlers.click?.(event);
      return prevented;
    },
    advance(ms: number) {
      const until = env.now + ms;
      for (;;) {
        env.timers.sort((a, b) => a.at - b.at);
        const next = env.timers[0];
        if (!next || next.at > until) break;
        env.timers.shift();
        env.now = next.at;
        next.fn();
      }
      env.now = until;
    },
  };
}

describe("本文の下の一言（#note）", () => {
  it("10秒で消える", () => {
    const h = harness();
    h.say("前回入らなかった文字を戻しました");
    h.advance(9_900);
    expect(h.note()).toBe("前回入らなかった文字を戻しました");
    h.advance(200);
    expect(h.note()).toBe("");
  });

  it("続けて別の一言が入ったら、そこから10秒数える（同じ文をもう一度言ったときも）", () => {
    const h = harness();
    h.say("一つ目");
    h.advance(8_000);
    h.say("二つ目");
    h.advance(8_000);
    expect(h.note()).toBe("二つ目");
    h.say("二つ目");
    h.advance(8_000);
    expect(h.note()).toBe("二つ目");
    h.advance(2_100);
    expect(h.note()).toBe("");
  });

  it("押すと消える。そのとき、打っている面の焦点は動かさない", () => {
    const h = harness();
    h.say("一言");
    expect(h.press()).toBe(true);
    expect(h.note()).toBe("");
    // 消したあとに言った一言が、前の一言の予約で早く消えない
    h.advance(5_000);
    h.say("次の一言");
    h.advance(6_000);
    expect(h.note()).toBe("次の一言");
  });

  it("空なら出さず、場所も取らない（出入りで縦書きの行が組み直されない）", () => {
    expect(html).toContain("#note:empty { display: none; }");
    expect(html).toMatch(/#note \{\s*position: absolute;/);
  });
});

describe("本文の下の赤字", () => {
  it("出たら場所を取り、見ていた所を先に控えてから保つ。消えたら場所を返す", () => {
    const h = harness();
    h.resize(27.4);
    expect(h.calls()).toEqual(["hold", "height:28px", "align", "keep:いた所"]);
    h.calls().length = 0;
    // 高さが同じなら何もしない（秒の数え上げで毎秒動かさない）
    h.resize(27.4);
    expect(h.calls()).toEqual([]);
    h.resize(0);
    expect(h.calls()).toEqual(["hold", "height:0px", "align", "keep:いた所"]);
  });

  it("変換中は本文の面の大きさを変えず、確定した字を送ってから場所を取る", () => {
    const h = harness();
    h.setComposing(true);
    h.resize(28);
    h.advance(5_000);
    expect(h.calls()).toEqual([]);
    h.setComposing(false);
    h.setSettling(true);
    h.advance(300);
    expect(h.calls()).toEqual([]);
    h.setSettling(false);
    h.advance(300);
    expect(h.calls()).toEqual(["hold", "height:28px", "align", "keep:いた所"]);
  });
});
