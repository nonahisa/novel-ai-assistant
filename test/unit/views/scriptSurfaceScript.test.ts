import { describe, expect, test } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";
import {
  SCRIPT_SURFACE_BAR_HTML,
  SCRIPT_SURFACE_CARDS_HTML,
  SCRIPT_SURFACE_CSS,
  SCRIPT_SURFACE_SOURCE,
} from "../../../src/views/scriptSurfaceScript";
import { SCRIPT_LINE_CLASSES } from "../../../src/core/scriptLines";
import type { WorkKindKey } from "../../../src/core/workKind";
import { findBlockAfter } from "../support/sourceBlock";

/**
 * 脚本の面（入口「原稿（脚本）」。設計書6.70.3）の画面の部品。
 *
 * - 印の無い入口（縦書・横書）の HTML は、部品を入れる前と1バイトも変わらない
 * - 印のある HTML から部品を抜くと、印の無い HTML に戻る（部品のほかを変えていない）
 * - 画面の台本が JavaScript として読める（画面の自動テストを流さなくても、構文で落ちない）
 */

const KINDS: Array<WorkKindKey | undefined> = [undefined, "novel", "script", "manga", "essay", "lyrics"];

function plain(kind: WorkKindKey | undefined): string {
  return buildManuscriptEditorHtml("N", "C", kind, {});
}

function withSurface(kind: WorkKindKey | undefined): string {
  return buildManuscriptEditorHtml("N", "C", kind, { scriptSurface: true });
}

/** 印のある HTML から、脚本の面の部品を抜く */
function stripSurface(html: string): string {
  const pieces = [
    SCRIPT_SURFACE_CSS,
    SCRIPT_SURFACE_BAR_HTML,
    SCRIPT_SURFACE_CARDS_HTML,
    SCRIPT_SURFACE_SOURCE,
  ];
  let out = html;
  for (const piece of pieces) {
    expect(out.split(piece).length - 1, piece.slice(0, 60)).toBe(1);
    out = out.replace(piece, "");
  }
  return out
    .replace('<body class="vertical script-surface">', '<body class="vertical">')
    .replace(
      "return scriptSurfaceLineClass(line, element, names);",
      "return names;"
    )
    .replace("composeApplyHighlights();\n      scriptApplyHighlights();", "composeApplyHighlights();");
}

describe("ほかの入口の画面は変わらない", () => {
  test("印を省いたときと false のときは同じ HTML", () => {
    for (const kind of KINDS) {
      expect(buildManuscriptEditorHtml("N", "C", kind, { scriptSurface: false })).toBe(plain(kind));
    }
  });

  test("印の無い HTML には、脚本の面の部品が1つも無い", () => {
    for (const kind of KINDS) {
      const html = plain(kind);
      for (const word of ["scriptBar", "scriptCards", "script-surface", "scriptSurfaceLineClass", "scriptApplyHighlights", "novelai-role-"]) {
        expect(html, `${String(kind)}:${word}`).not.toContain(word);
      }
    }
  });

  test("印のある HTML から部品を抜くと、印の無い HTML と1バイトも違わない", () => {
    for (const kind of KINDS) {
      expect(stripSurface(withSurface(kind)), String(kind)).toBe(plain(kind));
    }
  });
});

describe("［台本の書式への変換］（設計書6.70.4）", () => {
  const withConvert = (kind: WorkKindKey | undefined): string =>
    buildManuscriptEditorHtml("N", "C", kind, { scriptSurface: true, scriptConvert: true });

  test("印があるときだけ、上の列にボタンが1つ増える（ほかは1バイトも変わらない）", () => {
    expect(withSurface("script")).not.toContain('<button id="scriptConvert">');
    const button = '  <button id="scriptConvert">台本の書式への変換</button>\n';
    const html = withConvert("script");
    expect(html.split(button)).toHaveLength(2);
    expect(html.replace(button, "")).toBe(withSurface("script"));
  });

  test("脚本の面でない入口では、印があっても出さない", () => {
    expect(buildManuscriptEditorHtml("N", "C", "script", { scriptConvert: true })).toBe(plain("script"));
  });

  /** ボタンの道だけを、DOM 無しで動かす */
  function run(options: { composing?: boolean; settleAfter?: number }): {
    posts: Array<Record<string, unknown>>;
    note: { textContent: string };
    waits: number;
  } {
    const posts: Array<Record<string, unknown>> = [];
    const note = { textContent: "" };
    const state = { waits: 0 };
    const code = [
      "let unconfirmed = settleAfter > 0 ? {} : null;",
      "function setTimeout(next) { state.waits++; if (state.waits >= settleAfter) unconfirmed = null; next(); }",
      extract("scriptConvertAsk"),
      "scriptConvertAsk(0);",
    ].join("\n");
    new Function("composing", "settleAfter", "state", "note", "vscode", "keyHandOver", "screenText", code)(
      options.composing === true,
      options.settleAfter ?? 0,
      state,
      note,
      { postMessage: (message: Record<string, unknown>) => posts.push(message) },
      () => posts.push({ type: "handOver" }),
      () => "◯駅前\n"
    );
    return { posts, note, waits: state.waits };
  }

  test("打ちかけの字を渡してから、画面の本文を添えて頼む", () => {
    expect(run({}).posts).toEqual([{ type: "handOver" }, { type: "scriptConvert", text: "◯駅前\n" }]);
  });

  test("返事待ちの便が片づくまで待って頼む。20回待っても片づかなければ頼まずに理由を出す", () => {
    const settled = run({ settleAfter: 3 });
    expect(settled.waits).toBe(3);
    expect(settled.posts.filter((post) => post.type === "scriptConvert")).toHaveLength(1);
    const stuck = run({ settleAfter: 999 });
    expect(stuck.posts.filter((post) => post.type === "scriptConvert")).toHaveLength(0);
    expect(stuck.note.textContent).toContain("まだ原稿に入っていない");
  });

  test("日本語入力の変換中は頼まない", () => {
    const result = run({ composing: true });
    expect(result.posts).toEqual([]);
    expect(result.note.textContent).toContain("確定");
  });
});

describe("画面の台本", () => {
  test("埋める先（テンプレートリテラル）を壊す字を含まない", () => {
    for (const piece of [SCRIPT_SURFACE_SOURCE, SCRIPT_SURFACE_CSS, SCRIPT_SURFACE_BAR_HTML, SCRIPT_SURFACE_CARDS_HTML]) {
      expect(piece).not.toContain("`");
      expect(piece).not.toContain("${");
    }
  });

  test("印のある画面の台本は、JavaScript として読める", () => {
    const html = withSurface("script");
    const scripts = [...html.matchAll(/<script nonce="N">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const code of scripts) {
      expect(() => new Function(code)).not.toThrow();
    }
  });

  test("上の列のボタンは柱・ト書き・台詞・音・転換の順で、Alt+1〜4", () => {
    const kinds = [...SCRIPT_SURFACE_BAR_HTML.matchAll(/data-kind="([a-z]+)">([^<]+)<span class="key" data-keys>Alt\+(\d)/g)].map(
      (m) => [m[1], m[2], m[3]]
    );
    expect(kinds).toEqual([
      ["hashira", "柱", "1"],
      ["togaki", "ト書き", "2"],
      ["serifu", "台詞", "3"],
      ["cue", "音・転換", "4"],
    ]);
  });
});

/** 台本の中の関数を取り出して、DOM 無しで動かす */
function extract(name: string): string {
  const block = findBlockAfter(SCRIPT_SURFACE_SOURCE, `function ${name}(`);
  if (block === undefined) throw new Error(name);
  const head = SCRIPT_SURFACE_SOURCE.indexOf(`function ${name}(`);
  const open = SCRIPT_SURFACE_SOURCE.indexOf("{", SCRIPT_SURFACE_SOURCE.indexOf(")", head));
  return SCRIPT_SURFACE_SOURCE.slice(head, open) + block;
}

/** 台本に無ければ代わりの関数を置く（補助の関数を足す前の台本でも、確かめたいことで落ちるように） */
function extractOr(name: string, fallback: string): string {
  return SCRIPT_SURFACE_SOURCE.includes(`function ${name}(`) ? extract(name) : fallback;
}

describe("行の class（案A・F）", () => {
  type LineClass = (line: string, element: undefined, names: string) => string;
  function lineClassWith(entries: Array<[string, Record<string, unknown>]>): LineClass {
    const make = new Function(
      "scriptInfo",
      "SCRIPT_SURFACE_CLASSES",
      "SCRIPT_SURFACE_ROLE_MAX",
      extract("scriptSurfaceLineClass") + "\nreturn scriptSurfaceLineClass;"
    ) as (info: Map<string, unknown>, classes: unknown, max: number) => LineClass;
    return make(new Map(entries), SCRIPT_LINE_CLASSES, 12);
  }

  test("読みが届く前は今の組み方のまま", () => {
    const make = new Function(
      "scriptInfo",
      extract("scriptSurfaceLineClass") + "\nreturn scriptSurfaceLineClass;"
    ) as (info: null) => LineClass;
    expect(make(null)("千尋「やあ」", undefined, "line script-serifu")).toBe("line script-serifu");
  });

  test("名前：本文 の行は、本文はそのままで台詞の印（役名の幅・色）を付ける", () => {
    const lineClass = lineClassWith([["千尋：この本", { k: "serifu", n: 2, d: "：", col: 3 }]]);
    expect(lineClass("千尋：この本", undefined, "line")).toBe(
      "line script-serifu script-role-2 script-color-3"
    );
  });

  test("音・転換はト書きの印に色の印を足す。字下げの無い行には bare を付ける", () => {
    const lineClass = lineClassWith([
      ["ＳＥ　雷", { k: "togaki", c: 1 }],
      ["　ＳＥ　雷", { k: "togaki", c: 1 }],
    ]);
    expect(lineClass("ＳＥ　雷", undefined, "line")).toBe("line script-togaki script-cue script-bare");
    expect(lineClass("　ＳＥ　雷", undefined, "line script-togaki")).toBe(
      "line script-togaki script-cue"
    );
  });

  test("迷いの行は組み方を変えず、波線の印だけを足す。付箋の印は残す", () => {
    const lineClass = lineClassWith([["「それ」", { k: "unsure", why: "役名の無い「」" }]]);
    expect(lineClass("「それ」", undefined, "line memo")).toBe("line memo script-unsure");
  });

  test("候補の柱（◯）も柱として組む", () => {
    const lineClass = lineClassWith([["◯駅前", { k: "hashira" }]]);
    expect(lineClass("◯駅前", undefined, "line")).toBe("line script-hashira");
  });
});

describe("行の位置", () => {
  const scriptLineAt = new Function(extract("scriptLineAt") + "\nreturn scriptLineAt;")() as (
    text: string,
    offset: number
  ) => { index: number; head: number; line: string; caret: number };

  test("カーソルの位置から、行の番号・頭・字・行の中の位置", () => {
    const text = "○駅前\n　風。\n千尋「やあ」";
    expect(scriptLineAt(text, 0)).toEqual({ index: 0, head: 0, line: "○駅前", caret: 0 });
    expect(scriptLineAt(text, 6)).toEqual({ index: 1, head: 4, line: "　風。", caret: 2 });
    expect(scriptLineAt(text, text.length)).toEqual({
      index: 2,
      head: 8,
      line: "千尋「やあ」",
      caret: 6,
    });
    // 空の行
    expect(scriptLineAt("a\n\nb", 2)).toEqual({ index: 1, head: 2, line: "", caret: 0 });
  });
});

/*
  種類の切り替えは、打った字の便の返事を待たずに頼んでいた（場面の移しは待っていた）。
  返事待ちの便の返事は当てた行を戻しうるので、残っている間は頼まず、片づいてから頼む。
  片づかなければ何もせず理由を出す（ノートPCの E2E で全角空白が見えなかった件の原因は、
  E2E の待つ字の誤りだった。設計書6.70.3）
*/
describe("返事待ちの便が残っている間の、行の種類の切り替え", () => {
  interface Stage {
    posted: Array<Record<string, unknown>>;
    sent(): number;
    note: { textContent: string };
    timers: Array<() => void>;
    setUnconfirmed(value: unknown): void;
    ask(to: string, viaTab: boolean, role?: string): void;
  }

  function stage(): Stage {
    const posted: Array<Record<string, unknown>> = [];
    const note = { textContent: "" };
    const timers: Array<() => void> = [];
    const state = { unconfirmed: null as unknown, sent: 0 };
    const make = new Function(
      "state",
      "vscode",
      "note",
      "setTimeout",
      [
        "let scriptAskSeq = 0;",
        "let handActs = 0;",
        "const scriptAsks = {};",
        "const composeOn = false;",
        "function scriptCanEdit() { return true; }",
        "function send() { state.sent += 1; }",
        "function composeSend() { state.sent += 1; }",
        'function scriptCaretNow() { return { text: "a\\n\\nb", start: 2, end: 2 }; }',
        extract("scriptLineAt"),
        extract("scriptRolesAsk"),
        extract("scriptSwitchAsk"),
        extractOr("scriptLineStillThere", "function scriptLineStillThere() { return true; }"),
        extractOr("scriptSwitchLog", "function scriptSwitchLog() {}"),
        "return scriptSwitchAsk;",
      ]
        .join("\n")
        .replace(/\bunconfirmed\b/g, "state.unconfirmed")
    ) as (
      state: { unconfirmed: unknown; sent: number },
      vscode: { postMessage(message: Record<string, unknown>): void },
      note: { textContent: string },
      setTimeout: (go: () => void, ms: number) => void
    ) => (to: string, viaTab: boolean, role?: string) => void;
    // 記録（type: "log"）は頼みと分けて数える
    const ask = make(
      state,
      { postMessage: (message) => { if (message.type !== "log") posted.push(message); } },
      note,
      (go) => {
        timers.push(go);
      }
    );
    return {
      posted,
      sent: () => state.sent,
      note,
      timers,
      setUnconfirmed(value) {
        state.unconfirmed = value;
      },
      ask,
    };
  }

  function tick(s: Stage): void {
    const next = s.timers.shift();
    if (next) next();
  }

  test("返事待ちの便があるうちは Tab の頼みを送らず、片づいてから送る", () => {
    const s = stage();
    s.setUnconfirmed({ seq: 3 });
    s.ask("togaki", true);
    expect(s.sent(), "頼む前に打った字を流していません").toBeGreaterThan(0);
    expect(s.posted, "返事待ちの便があるのに種類の切り替えを頼みました").toEqual([]);
    tick(s);
    tick(s);
    expect(s.posted).toEqual([]);
    s.setUnconfirmed(null);
    tick(s);
    expect(s.posted).toEqual([{ type: "scriptSwitch", seq: 1, line: "", to: "togaki", caret: 0, tab: true }]);
  });

  test("Alt+数字・ボタン（台詞の役名の候補の問い合わせ）も、片づくまで送らない", () => {
    const s = stage();
    s.setUnconfirmed({ seq: 3 });
    s.ask("hashira", false);
    s.ask("serifu", false);
    expect(s.posted).toEqual([]);
    s.setUnconfirmed(null);
    tick(s);
    tick(s);
    expect(s.posted.map((message) => message.type)).toEqual(["scriptSwitch", "scriptRoles"]);
  });

  test("20回待っても片づかなければ、何も頼まずに理由を出す", () => {
    const s = stage();
    s.setUnconfirmed({ seq: 3 });
    s.ask("togaki", true);
    for (let index = 0; index < 30 && s.timers.length > 0; index++) tick(s);
    expect(s.timers).toEqual([]);
    expect(s.posted).toEqual([]);
    expect(s.note.textContent).toBe("入力した文字がまだ原稿に入っていないため、行の種類はそのままにしました");
  });

  test("返事待ちの便が無ければ、すぐに頼む", () => {
    const s = stage();
    s.ask("togaki", true);
    expect(s.posted).toHaveLength(1);
    expect(s.timers).toEqual([]);
  });
});

describe("種類の切り替えの答えを当てたときの知らせ", () => {
  function take(applied: boolean, pending: unknown = null): string {
    const note = { textContent: "" };
    const screen = { text: "a\n\nb" };
    const make = new Function(
      "note",
      "screen",
      "pending",
      [
        'const SCRIPT_KIND_LABELS = { togaki: "ト書き" };',
        "const composing = false;",
        "const unconfirmed = pending;",
        'const scriptAsks = { 1: { text: "a\\n\\nb", at: { index: 1, head: 2, line: "", caret: 0 }, to: "togaki", viaTab: true } };',
        "function scriptCaretNow() { return { text: screen.text, start: 2, end: 2 }; }",
        "function scriptRolesAsk() {}",
        `function scriptApplyText(text) { if (${applied ? "true" : "false"}) screen.text = text; }`,
        "const vscode = { postMessage() {} };",
        extract("scriptLineAt"),
        extractOr("scriptSwitchLog", "function scriptSwitchLog() {}"),
        extract("scriptTakeSwitched"),
        "return scriptTakeSwitched;",
      ].join("\n")
    ) as (
      note: { textContent: string },
      screen: { text: string },
      pending: unknown
    ) => (message: Record<string, unknown>) => void;
    make(note, screen, pending)({ type: "scriptSwitched", seq: 1, to: "togaki", after: "　", caret: 1 });
    return note.textContent;
  }

  test("入ったときだけ「〜にしました」を出す", () => {
    expect(take(true)).toBe("この行をト書きにしました");
    expect(take(false)).not.toContain("にしました");
  });

  test("答えが届いたときに返事待ちの便が残っていれば当てない", () => {
    expect(take(true, { seq: 4 })).toBe("替える間に本文が変わったため、行の種類はそのままにしました");
  });
});

/*
  押した時点の行に当てる（2026-12-06、PR #101 のノートPCの E2E の調べ）。
  返事待ちの便を待つ間に、カーソルが動く（矢印キー・本体から届いた本文での組み直し）ことがある。
  前は待ったあとのカーソルの行に当てていたので、Enter で空の行が2つ並ぶ所では、
  下の空の行（場面の切れ目の側）へ全角空白が入りえた。押した行を覚えて、その行に当てる
*/
describe("待つ間にカーソルが動いても、押した時点の行に当てる", () => {
  /** Enter で「開いてるよ」の後ろに空の行ができ、空の行が2つ並んだ本文 */
  const TWO_BLANKS = "店主「開いてるよ」\n\n\n○同・店の外（夜）";
  /** 上の空の行の頭（Enter で作った行。カーソルはここ） */
  const UPPER = TWO_BLANKS.indexOf("\n") + 1;
  /** 下の空の行の頭（場面の切れ目の側） */
  const LOWER = UPPER + 1;

  interface Flow {
    screen: { text: string; start: number };
    posted: Array<Record<string, unknown>>;
    logs: string[];
    note: { textContent: string };
    timers: Array<() => void>;
    setUnconfirmed(value: unknown): void;
    ask(to: string, viaTab: boolean, role?: string, tries?: number, pinned?: unknown): void;
    lineAt(text: string, offset: number): unknown;
    take(message: Record<string, unknown>): void;
  }

  function flow(): Flow {
    const screen = { text: TWO_BLANKS, start: UPPER };
    const posted: Array<Record<string, unknown>> = [];
    const logs: string[] = [];
    const note = { textContent: "" };
    const timers: Array<() => void> = [];
    const state = { unconfirmed: null as unknown };
    const make = new Function(
      "state",
      "screen",
      "vscode",
      "note",
      "setTimeout",
      [
        "let scriptAskSeq = 0;",
        "let handActs = 0;",
        "const scriptAsks = {};",
        "const composeOn = false;",
        "const composing = false;",
        'const SCRIPT_KIND_LABELS = { togaki: "ト書き", hashira: "柱" };',
        "function scriptCanEdit() { return true; }",
        "function send() {}",
        "function composeSend() {}",
        "function scriptCaretNow() { return { text: screen.text, start: screen.start, end: screen.start }; }",
        "function scriptApplyText(text, caret) { screen.text = text; screen.start = caret; }",
        extract("scriptLineAt"),
        extract("scriptRolesAsk"),
        extract("scriptSwitchAsk"),
        extract("scriptTakeSwitched"),
        extractOr("scriptLineStillThere", "function scriptLineStillThere() { return true; }"),
        extractOr("scriptSwitchLog", "function scriptSwitchLog() {}"),
        "return { ask: scriptSwitchAsk, take: scriptTakeSwitched, lineAt: scriptLineAt };",
      ]
        .join("\n")
        .replace(/\bunconfirmed\b/g, "state.unconfirmed")
    ) as (
      state: { unconfirmed: unknown },
      screen: { text: string; start: number },
      vscode: { postMessage(message: Record<string, unknown>): void },
      note: { textContent: string },
      setTimeout: (go: () => void, ms: number) => void
    ) => Pick<Flow, "ask" | "take" | "lineAt">;
    const made = make(
      state,
      screen,
      {
        postMessage: (message) => {
          if (message.type === "log") logs.push(String(message.text));
          else posted.push(message);
        },
      },
      note,
      (go) => {
        timers.push(go);
      }
    );
    return {
      screen,
      posted,
      logs,
      note,
      timers,
      setUnconfirmed(value) {
        state.unconfirmed = value;
      },
      ...made,
    };
  }

  /** 返事待ちが片づくまでの見回りを1つ進める */
  function tick(f: Flow): void {
    const next = f.timers.shift();
    if (next) next();
  }

  /** 代役の拡張機能の答え（空の行のト書き＝全角空白、柱＝○） */
  function answer(f: Flow, to: string): void {
    const asked = f.posted[f.posted.length - 1];
    if (!asked) throw new Error("頼みが送られていません");
    f.take({ type: "scriptSwitched", seq: asked.seq, to, after: to === "hashira" ? "○" : "　", caret: 1 });
  }

  test("Alt+数字・ボタン：返事を待つ間にカーソルが下の空の行へ動いても、押した上の空の行がト書きになる", () => {
    const f = flow();
    f.setUnconfirmed({ seq: 7 });
    f.ask("togaki", false);
    // 待つ間に、本体から届いた本文での組み直し（または矢印キー）でカーソルが1行下へ
    f.screen.start = LOWER;
    tick(f);
    f.setUnconfirmed(null);
    tick(f);
    answer(f, "togaki");
    expect(f.screen.text, "押した行ではなく、待ったあとのカーソルの行に当てました").toBe(
      "店主「開いてるよ」\n　\n\n○同・店の外（夜）"
    );
    expect(f.note.textContent).toBe("この行をト書きにしました");
  });

  test("Tab：押した時点の空の行を渡すと、待つ間にカーソルが動いてもその行に当てる", () => {
    const f = flow();
    const pressed = f.lineAt(f.screen.text, UPPER);
    f.setUnconfirmed({ seq: 7 });
    f.ask("togaki", true, undefined, 0, pressed);
    f.screen.start = LOWER;
    f.setUnconfirmed(null);
    tick(f);
    expect(f.posted).toEqual([{ type: "scriptSwitch", seq: 1, line: "", to: "togaki", caret: 0, tab: true }]);
    answer(f, "togaki");
    expect(f.screen.text).toBe("店主「開いてるよ」\n　\n\n○同・店の外（夜）");
    // 当てたあとのカーソルは、当てた行（全角空白の後ろ）
    expect(f.screen.start).toBe(UPPER + 1);
  });

  test("待つ間に押した行へ字が入ったら、当てずに理由を出す（別の行へ黙って当てない）", () => {
    const f = flow();
    f.setUnconfirmed({ seq: 7 });
    f.ask("togaki", false);
    f.screen.text = "店主「開いてるよ」\nあ\n\n○同・店の外（夜）";
    f.screen.start = UPPER + 1;
    f.setUnconfirmed(null);
    tick(f);
    expect(f.posted).toEqual([]);
    expect(f.note.textContent).toBe("押した行が待つ間に変わったため、行の種類はそのままにしました");
  });

  test("待つ間に押した行が無くなったら、当てずに理由を出す", () => {
    const f = flow();
    f.screen.text = "店主「開いてるよ」\n\n";
    f.screen.start = f.screen.text.length;
    f.setUnconfirmed({ seq: 7 });
    f.ask("hashira", false);
    f.screen.text = "店主「開いてるよ」";
    f.screen.start = f.screen.text.length;
    f.setUnconfirmed(null);
    tick(f);
    expect(f.posted).toEqual([]);
    expect(f.note.textContent).toBe("押した行が待つ間に変わったため、行の種類はそのままにしました");
  });

  test("記録には行の番号と待った回数だけを残し、本文の字は残さない", () => {
    const f = flow();
    f.setUnconfirmed({ seq: 7 });
    f.ask("togaki", false);
    f.screen.start = LOWER;
    f.setUnconfirmed(null);
    tick(f);
    answer(f, "togaki");
    expect(f.logs).toEqual([
      "脚本の面：行の種類の切り替え：頼みました（便1）（押した行=2・頼んだ行=2・いまのカーソルの行=3・待った回数=1）",
      "脚本の面：行の種類の切り替え：当てました（便1・当てた行=2）（押した行=2・頼んだ行=2・いまのカーソルの行=2・待った回数=0）",
    ]);
    for (const line of f.logs) {
      expect(line).not.toContain("開いてるよ");
      expect(line).not.toContain("　");
    }
  });
});
