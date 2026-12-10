/**
 * 修行の1本の、下の欄の部品（設計書6.110.3）。
 *
 * - 印の無い原稿の HTML は、部品を入れる前と1バイトも変わらない
 * - 残り時間は時計の差から出し、切れたら過ぎた長さに変わる（ほかは何も起きない）
 * - ［書き終える］は［保存］と同じ道で保存を頼んでから、その番号を添えて頼む
 */
import { describe, expect, test } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import {
  PRACTICE_FOOT_CSS,
  PRACTICE_FOOT_HTML,
  PRACTICE_FOOT_SOURCE,
} from "../../../src/views/practiceFootScript";

const plain = buildManuscriptEditorHtml("N", "C", undefined, {});
const practice = buildManuscriptEditorHtml("N", "C", undefined, { practice: true });

describe("埋め込み", () => {
  test("印を省いたときと false のときは同じ HTML で、部品が1つも無い", () => {
    expect(buildManuscriptEditorHtml("N", "C", undefined, { practice: false })).toBe(plain);
    expect(plain).not.toContain("practice");
  });

  test("印のある HTML から部品を抜くと、印の無い HTML に戻る", () => {
    let out = practice;
    for (const piece of [PRACTICE_FOOT_CSS, PRACTICE_FOOT_HTML, PRACTICE_FOOT_SOURCE]) {
      expect(out.split(piece)).toHaveLength(2);
      out = out.replace(piece, () => "");
    }
    expect(out).toBe(plain);
  });

  test("画面の台本が JavaScript として読め、テンプレートを壊す字が無い", () => {
    const script = practice.slice(practice.indexOf("<script"), practice.lastIndexOf("</script>"));
    expect(() => new Function(script.slice(script.indexOf(">") + 1))).not.toThrow();
    expect(PRACTICE_FOOT_SOURCE).not.toContain("`");
    expect(PRACTICE_FOOT_SOURCE).not.toContain("${");
  });
});

/** 部品の台本だけを、作り物の画面で動かす */
function harness() {
  const env = {
    now: 1_000_000,
    ticks: new Map<number, () => void>(),
    posted: [] as unknown[],
    receive: (_event: { data: unknown }): void => undefined,
    click: (): void => undefined,
    time: { textContent: "" },
    open: false,
    saves: 0,
  };
  new Function(
    "env",
    `
    let saveAskedSeq = null;
    const vscode = { postMessage: (message) => env.posted.push(message) };
    function askSave() { env.saves += 1; saveAskedSeq = 41 + env.saves; }
    const Date = { now: () => env.now };
    let nextId = 1;
    function setInterval(fn, ms) { if (ms !== 1000) throw new Error("間隔"); env.ticks.set(nextId, fn); return nextId++; }
    function clearInterval(id) { env.ticks.delete(id); }
    const document = { getElementById: (id) => ({
      practice: { classList: { add: () => { env.open = true; }, remove: () => { env.open = false; } } },
      practiceTime: env.time,
      practiceDone: { addEventListener: (_type, fn) => { env.click = fn; } },
    })[id] };
    const window = { addEventListener: (_type, fn) => { env.receive = fn; } };
    ${PRACTICE_FOOT_SOURCE}
    `
  )(env);
  return {
    env,
    receive: (data: unknown) => env.receive({ data }),
    /** 時計を進めて、描き直しの合図を1回だけ出す */
    advance(ms: number): string {
      env.now += ms;
      for (const tick of env.ticks.values()) tick();
      return env.time.textContent;
    },
  };
}

const MINUTE = 60_000;

describe("残り時間", () => {
  test("届くまでは何も出さない。届いたら残りを出す", () => {
    const h = harness();
    expect(h.env.open).toBe(false);
    h.receive({ type: "practiceClock", elapsedMs: 0, limitMs: 10 * MINUTE });
    expect(h.env.open).toBe(true);
    expect(h.env.time.textContent).toBe("残り 10:00");
    expect(h.advance(1000)).toBe("残り 9:59");
  });

  test("合図の回数ではなく時計で出す（眠っていた PC が起きたとき）", () => {
    const h = harness();
    h.receive({ type: "practiceClock", elapsedMs: 0, limitMs: 10 * MINUTE });
    expect(h.advance(7 * MINUTE + 500)).toBe("残り 3:00");
  });

  test("切れる前後。過ぎても止まらず、字が変わるだけ", () => {
    const h = harness();
    h.receive({ type: "practiceClock", elapsedMs: 10 * MINUTE - 1000, limitMs: 10 * MINUTE });
    expect(h.env.time.textContent).toBe("残り 0:01");
    expect(h.advance(1000)).toBe("時間切れ +0:00");
    expect(h.advance(83_000)).toBe("時間切れ +1:23");
    expect(h.env.posted).toEqual([]);
  });

  test("再読み込みのあとは、経った長さから続きを出す", () => {
    const h = harness();
    h.receive({ type: "practiceClock", elapsedMs: 4 * MINUTE, limitMs: 10 * MINUTE });
    expect(h.env.time.textContent).toBe("残り 6:00");
    // 届き直しても、仕掛けは1つだけ
    h.receive({ type: "practiceClock", elapsedMs: 5 * MINUTE, limitMs: 10 * MINUTE });
    expect(h.env.ticks.size).toBe(1);
  });

  test("書き終えたら片づける", () => {
    const h = harness();
    h.receive({ type: "practiceClock", elapsedMs: 0, limitMs: MINUTE });
    h.receive({ type: "practiceFinished" });
    expect(h.env.open).toBe(false);
    expect(h.env.ticks.size).toBe(0);
  });
});

test("［書き終える］は保存を頼んでから、その保存の番号を添えて頼む", () => {
  const h = harness();
  h.receive({ type: "practiceClock", elapsedMs: 0, limitMs: MINUTE });
  h.env.click();
  expect(h.env.saves).toBe(1);
  expect(h.env.posted).toEqual([{ type: "practiceFinish", seq: 42 }]);
});
