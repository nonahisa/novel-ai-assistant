import { describe, expect, it } from "vitest";
import { textFingerprint } from "../../../src/core/screenEditRebase";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

/**
 * 原稿エディターで打った字が、文書（`TextDocument`）へ届かないまま消えた
 * （作者の報告、2026-09-28。ノートPC・0.89.0）。
 *
 * 「×ボタンで消したら400文字ぐらいが消えました。自動保存がきいていません」
 * 「コントロールSしても文字が変わらなかった」
 *
 * 画面の字は WebView の中だけにあり、文書は空のままだった（VS Code の
 * 退避も空＝文書から見て未変更）。ここでは、**画面の字が文書へ届かない条件**と、
 * **届かないまま閉じても消えない仕組み**を、画面へ渡る本物のスクリプトを
 * 切り出して確かめる（composeFace.test.ts と同じやり方）。
 */

const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
const code = html.slice(html.indexOf("<script"));

/** `owner.addEventListener("type", function (...) {...});` をまるごと切り出す */
function listenerSource(owner: string, type: string): string {
  const head = `  ${owner}.addEventListener("${type}", function (`;
  const start = code.indexOf(head);
  expect(start, `${owner} の ${type} の受け口が見つからない`).toBeGreaterThan(0);
  const close = "\n  });";
  const end = code.indexOf(close, start);
  return code.slice(start, end + close.length);
}

/** 印（`/* name:start *\/` 〜 `/* name:end *\/`）の間。無ければ空文字 */
function markedBlock(name: string): string {
  const start = code.indexOf(`/* ${name}:start */`);
  const end = code.indexOf(`/* ${name}:end */`);
  if (start < 0 || end < 0) return "";
  return code.slice(start, end);
}

/** 関数の宣言から、次に来る目印の手前までを切り出す */
function functionSource(name: string, until: string): string {
  const start = code.indexOf(`function ${name}(`);
  const end = code.indexOf(until, start);
  expect(start, `${name} が見つからない`).toBeGreaterThan(0);
  expect(end, `${name} の終わりが見つからない`).toBeGreaterThan(start);
  return code.slice(start, end);
}

/* ── 変換中の印が立ったまま戻らない ─────────────────────────── */

describe("変換中の印（composing）が立ったまま戻らなくても、打った字は送る", () => {
  /**
   * 打つ面・組んで書く面の input の受け口を、印が立ったままの状態で動かす。
   *
   * 印は compositionstart で立ち、compositionend で下りる。**終わりの合図が
   * 来ないと、以後の打鍵はすべて「変換中」として捨てられる**（送らない）。
   * 窓の切り替え・スリープ・焦点の移動で合図が落ちることがある。
   */
  function runInput(
    owner: "compose" | "write",
    event: { isComposing?: boolean }
  ): { sent: number; composing: boolean; posted: Array<{ type: string; text?: string }> } {
    const listener = listenerSource(owner, "input");
    const heal = markedBlock("composing-heal");
    const env = {
      sent: 0,
      posted: [] as Array<{ type: string; text?: string }>,
    };
    const run = new Function(
      "env",
      `
      let composing = true;
      let pending = "変換中に届いた古い本文";
      let composePending = "変換中に届いた古い本文";
      const vscode = { postMessage: (message) => env.posted.push(message) };
      const handlers = {};
      const compose = { addEventListener: (type, fn) => { handlers["compose:" + type] = fn; } };
      const write = { addEventListener: (type, fn) => { handlers["write:" + type] = fn; } };
      const marks = { classList: { add() {} } };
      function composeInvalidate() {}
      function composeUnwrapStaleMarks() {}
      function composeSend() { env.sent += 1; }
      function send() { env.sent += 1; }
      function composeScheduleHighlight() {}
      function composeRepaintMemos() {}
      ${heal}
      ${listener}
      return {
        fire: (event) => handlers["${owner}:input"](event),
        composing: () => composing,
      };
      `
    )(env) as { fire: (event: unknown) => void; composing: () => boolean };
    run.fire(event);
    return { sent: env.sent, composing: run.composing(), posted: env.posted };
  }

  for (const owner of ["compose", "write"] as const) {
    it(`${owner}：打鍵の知らせが「変換中ではない」と言うなら、印を下ろして送る`, () => {
      const result = runInput(owner, { isComposing: false });
      expect(result.sent, "打った字が文書へ送られていない").toBe(1);
      expect(result.composing).toBe(false);
      // 取りこぼしは記録に残す（実機で起きたかを後から確かめる手がかり）
      expect(
        result.posted.some(
          (message) => message.type === "log" && /compositionend/.test(message.text ?? "")
        )
      ).toBe(true);
    });

    it(`${owner}：本当に変換中の打鍵は、これまでどおり送らない（IMEを壊さない）`, () => {
      const result = runInput(owner, { isComposing: true });
      expect(result.sent).toBe(0);
      expect(result.composing).toBe(true);
    });

    it(`${owner}：変換中かを言わない知らせ（古い環境）は、これまでどおり待たせる`, () => {
      const result = runInput(owner, {});
      expect(result.sent).toBe(0);
    });
  }
});

/* ── 届いたかを確かめる・届かないまま閉じない ──────────────────── */

interface FakeClassList {
  names: Set<string>;
  add(name: string): void;
  remove(name: string): void;
  contains(name: string): boolean;
}

function fakeClassList(): FakeClassList {
  const names = new Set<string>();
  return {
    names,
    add: (name) => names.add(name),
    remove: (name) => names.delete(name),
    contains: (name) => names.has(name),
  };
}

interface UnsentHarness {
  postEdit(text: string): void;
  receive(message: unknown): void;
  /** 時計を進め、期限の来た予約を順に走らせる */
  advance(ms: number): void;
  fireWindow(type: string, event?: unknown): void;
  fireDocument(type: string, event?: unknown): void;
  /** 本体の本文で画面を組み直した（次の便の元が、その本文になる） */
  takeIncoming(text: string): void;
  setComposing(value: boolean): void;
  composing(): boolean;
  bannerOpen(): boolean;
  edits(): Array<{ text: string; seq: number }>;
  logs(): string[];
  note(): string;
  forcedSends(): number;
  setVisibility(state: string): void;
  /** 拡張機能から届いた本文（update）を受ける */
  update(message: Record<string, unknown>): void;
  /** 画面のボタンを押す（unsentCopy・unsentReopen・rescueRestore など） */
  click(name: string): void;
  button(name: string): { hidden: boolean; disabled: boolean; textContent: string };
  unsentText(): string;
  rescueOpen(): boolean;
  rescueText(): string;
  posted(): Array<Record<string, unknown>>;
  clipboard(): string;
  now(): number;
}

/** 画面の状態（vscode.setState）の置き場。画面を作り直しても同じ物を渡す */
interface StateStore {
  state?: unknown;
}

function unsentHarness(
  options: {
    composeOn?: boolean;
    text?: string;
    store?: StateStore;
    now?: number;
    /** 本文と画面の字の食い違い（見張りが返すもの） */
    mismatch?: { shown: string; shownCount: number; builtCount: number } | null;
  } = {}
): UnsentHarness {
  const block = markedBlock("unsent");
  expect(block, "届いたかを確かめる仕組み（unsent）が画面に無い").not.toBe("");
  const store: StateStore = options.store ?? {};
  const env = {
    now: options.now ?? 0,
    timers: [] as Array<{ at: number; fn: () => void; id: number }>,
    nextId: 1,
    posted: [] as Array<{ type: string; text?: string; seq?: number }>,
    windowHandlers: {} as Record<string, Array<(event: unknown) => void>>,
    documentHandlers: {} as Record<string, Array<(event: unknown) => void>>,
    bar: fakeClassList(),
    rescueBar: fakeClassList(),
    noteText: "",
    forced: 0,
    text: options.text ?? "打った字",
    composeOn: options.composeOn ?? true,
    visibility: "visible",
    store,
    clicks: {} as Record<string, () => void>,
    buttons: {} as Record<string, { hidden: boolean; disabled: boolean; textContent: string }>,
    unsentText: { textContent: "" },
    rescueText: { textContent: "" },
    clipboard: "",
    lastBox: null as null | { value: string },
    mismatch: options.mismatch ?? null,
  };
  const api = new Function(
    "env",
    `
    let composing = false;
    let pending = null;
    let composePending = null;
    let composeOn = env.composeOn;
    // 右傍線の入力欄には居ない（その面の動きは manuscriptRlineJump.test.ts が見る）
    const rlOn = false;
    // 画面の状態は JSON で写して持つ（VS Code も直列化して持つ）
    const vscode = {
      postMessage: (message) => env.posted.push(message),
      getState: () =>
        env.store.state === undefined ? undefined : JSON.parse(JSON.stringify(env.store.state)),
      setState: (value) => { env.store.state = JSON.parse(JSON.stringify(value)); },
    };
    const note = {
      get textContent() { return env.noteText; },
      set textContent(value) { env.noteText = value; },
    };
    function fakeButton(name) {
      const button = {
        hidden: false,
        disabled: false,
        textContent: "",
        title: "",
        addEventListener: (type, fn) => { if (type === "click") env.clicks[name] = fn; },
      };
      env.buttons[name] = button;
      return button;
    }
    const unsentBar = { classList: env.bar };
    const unsentText = env.unsentText;
    const unsentCopyButton = fakeButton("unsentCopy");
    const unsentReopenButton = fakeButton("unsentReopen");
    const rescueBar = { classList: env.rescueBar };
    const rescueText = env.rescueText;
    const rescueRestoreButton = fakeButton("rescueRestore");
    const rescueDiscardButton = fakeButton("rescueDiscard");
    const rescueCopyButton = fakeButton("rescueCopy");
    const Date = { now: () => env.now };
    function setTimeout(fn, ms) {
      const id = env.nextId++;
      env.timers.push({ at: env.now + (ms || 0), fn, id });
      return id;
    }
    function clearTimeout(id) {
      env.timers = env.timers.filter((timer) => timer.id !== id);
    }
    const window = {
      addEventListener: (type, fn) => {
        (env.windowHandlers[type] = env.windowHandlers[type] || []).push(fn);
      },
    };
    const document = {
      get visibilityState() { return env.visibility; },
      addEventListener: (type, fn) => {
        (env.documentHandlers[type] = env.documentHandlers[type] || []).push(fn);
      },
      // 「本文をコピー」が使う写し方（隠した textarea を選んで copy）
      createElement: () => ({ value: "", style: {}, select() {} }),
      body: {
        appendChild: (box) => { env.lastBox = box; },
        removeChild: () => {},
      },
      execCommand: (command) => {
        if (command !== "copy" || env.lastBox === null) return false;
        env.clipboard = env.lastBox.value;
        return true;
      },
    };
    let current = "";
    // 本物の send / composeSend と同じ約束：同じ本文なら送らない、force なら送る
    function composeSend(force) {
      if (force) env.forced += 1;
      if (!force && env.text === current) return;
      current = env.text;
      postEdit(env.text);
    }
    function send(force) { composeSend(force); }
    function composeDomToNotation() { return env.text; }
    function composeApplyText(text) { env.text = text; }
    // 本文と画面の字の見張り（本物は組んで書く面の DOM を数える）
    let composeNotation = "curly";
    function composePlainMismatch() { return env.mismatch; }
    const compose = {};
    const write = {
      get value() { return env.text; },
      set value(text) { env.text = text; },
    };
    ${block}
    return {
      postEdit: (text) => { current = text; postEdit(text); },
      receive: (message) => {
        if (message && message.type === "reopenAccepted") takeReopenReply(message);
        else if (message && message.type === "reopenResult") takeReopenReply(message);
        else takeEditApplied(message);
      },
      update: (message) => { current = message.text; rescueTakeUpdate(message); },
      takeIncoming: (text) => setEditBase(text),
      setComposing: (value) => { composing = value; },
      composing: () => composing,
    };
    `
  )(env) as {
    postEdit(text: string): void;
    takeIncoming(text: string): void;
    receive(message: unknown): void;
    update(message: Record<string, unknown>): void;
    setComposing(value: boolean): void;
    composing(): boolean;
  };

  return {
    postEdit: (text) => api.postEdit(text),
    receive: (message) => api.receive(message),
    advance(ms) {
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
    fireWindow(type, event) {
      for (const fn of env.windowHandlers[type] ?? []) fn(event ?? {});
    },
    fireDocument(type, event) {
      for (const fn of env.documentHandlers[type] ?? []) fn(event ?? {});
    },
    takeIncoming: (text) => api.takeIncoming(text),
    setComposing: (value) => api.setComposing(value),
    composing: () => api.composing(),
    bannerOpen: () => env.bar.contains("open"),
    edits: () =>
      env.posted
        .filter((message) => message.type === "edit")
        .map((message) => ({ text: message.text ?? "", seq: message.seq ?? -1 })),
    logs: () =>
      env.posted.filter((message) => message.type === "log").map((message) => message.text ?? ""),
    note: () => env.noteText,
    forcedSends: () => env.forced,
    setVisibility(state) {
      env.visibility = state;
    },
    update: (message) => api.update(message),
    click(name) {
      const button = env.buttons[name];
      expect(button, `${name} のボタンが無い`).toBeDefined();
      // 押せないボタンは押しても何も起きない（本物の disabled と同じ）
      if (button.disabled || button.hidden) return;
      const fn = env.clicks[name];
      expect(fn, `${name} を押したときの動きが無い`).toBeDefined();
      fn();
    },
    button: (name) => env.buttons[name],
    unsentText: () => env.unsentText.textContent,
    rescueOpen: () => env.rescueBar.contains("open"),
    rescueText: () => env.rescueText.textContent,
    posted: () => env.posted as Array<Record<string, unknown>>,
    clipboard: () => env.clipboard,
    now: () => env.now,
  };
}

/**
 * 便の元の本文（設計書6.25.9。作者の裁定「塞ぐ」、2026-10-04）。本体の変更が
 * 画面へ届く前に打った便でも、その変更を戻さないために、便に元の指紋を添える。
 */
describe("便に元の本文の指紋を添える", () => {
  it("元が分からない最初の便には添えず、次の便には直前に送った本文の指紋を添える（本体と同じ計算）", () => {
    const h = unsentHarness();
    h.postEdit("あ");
    h.postEdit("あい");
    const edits = h.posted().filter((message) => message.type === "edit");
    expect(edits[0]).not.toHaveProperty("base");
    expect(edits[1].base).toBe(textFingerprint("あ"));
  });

  /** 未送信の字の控え（rescue）の本文 */
  const rescueTextIn = (store: { state?: unknown }) =>
    (store.state as { rescue?: { text: string } } | undefined)?.rescue?.text;
  /** 帯の控え（rescueBands）の本文の並び */
  const bandTextsIn = (store: { state?: unknown }) =>
    ((store.state as { rescueBands?: Array<{ text: string }> } | undefined)?.rescueBands ?? []).map(
      (band) => band.text
    );

  function conflicted(store: { state?: unknown } = {}) {
    const h = unsentHarness({ store });
    h.update({ type: "update", docKey: "doc", text: "前の字と強調。" });
    h.postEdit("前の字と《《強調》》あ。");
    const seq = h.edits()[0].seq;
    h.receive({ type: "editApplied", seq, ok: true, conflict: true, text: "前の字と《《強調》》あ。" });
    return h;
  }

  it("重なって入らなかった返事が来たら、打った本文を控えて帯を出す（黙って捨てない）", () => {
    const store: { state?: unknown } = {};
    const h = conflicted(store);
    expect(h.rescueOpen()).toBe(true);
    expect(h.rescueText()).toContain("重な");
    // 画面が作り直されても取り戻せるように、画面の状態の「帯の控え」の欄へも控える
    expect(bandTextsIn(store)).toEqual(["前の字と《《強調》》あ。"]);
    expect(
      (store.state as { rescueBands: Array<{ conflict: boolean }> }).rescueBands[0].conflict
    ).toBe(true);
    expect(h.logs().some((line) => line.includes("重なって原稿に入らなかった"))).toBe(true);
  });

  it("重なった便は送り直さない（送り直しても同じ理由で入らない）", () => {
    const h = conflicted();
    h.advance(60_000);
    expect(h.edits()).toHaveLength(1);
    expect(h.bannerOpen()).toBe(false);
  });

  /*
    **打ち続けた便で同じ字が入ったら、帯を下ろす**（2026-12-26）。本体は、重なって入れなかった便の
    次の便を、入らなかった分もまとめて当て直す（core/screenEditRebase.ts の「鎖」）。それが入れば
    控えの字も原稿にある。帯だけ残すと、［戻す］→［それでも戻す］で続きの字と本体の変更が消える
  */
  describe("重なって入らなかった字が、打ち続けた便で入ったとき", () => {
    const T1 = "前の字と《《強調》》あ。";
    function typedOn(texts: string[]) {
      const store: { state?: unknown } = {};
      const h = unsentHarness({ store });
      h.update({ type: "update", docKey: "doc", text: "前の字と強調。" });
      h.postEdit(T1);
      for (const text of texts) h.postEdit(text);
      h.receive({ type: "editApplied", seq: 1, ok: true, conflict: true, text: T1 });
      expect(h.rescueOpen()).toBe(true);
      return { h, store };
    }

    it("続きを足しただけの便が入ったら、帯を下ろして控えも消す", () => {
      const { h, store } = typedOn(["前の字と《《強調》》あい。", "前の字と《《強調》》あいう。"]);
      h.receive({ type: "editApplied", seq: 2, ok: true });
      expect(h.rescueOpen()).toBe(false);
      expect(bandTextsIn(store)).toEqual([]);
      expect(h.note()).toContain("原稿に入りました");
      expect(h.posted().some((message) => message.type === "rescueSettled" && message.text === T1)).toBe(true);
    });

    it("続きの便も重なったら、どちらの帯も残す。そのあとの便が入れば、両方下ろす", () => {
      const T2 = "前の字と《《強調》》あい。";
      const { h, store } = typedOn([T2, "前の字と《《強調》》あいう。"]);
      h.receive({ type: "editApplied", seq: 2, ok: true, conflict: true, text: T2 });
      expect(bandTextsIn(store)).toEqual([T1, T2]);
      h.receive({ type: "editApplied", seq: 3, ok: true });
      expect(h.rescueOpen()).toBe(false);
      expect(bandTextsIn(store)).toEqual([]);
    });

    it.each([
      ["続きの便も断られた", ["前の字と《《強調》》あい。"], { ok: false }],
      ["続きで字を消した・替えた（控えの字が全部は入っていない）", ["前の字と《《強調》》い。"], { ok: true }],
      ["続きで控えの字を取り消した", ["前の字と強調。"], { ok: true }],
    ])("言い切れなければ残す：%s", (_label, texts, reply) => {
      const { h, store } = typedOn(texts);
      h.receive({ type: "editApplied", seq: 2, ...reply });
      expect(h.rescueOpen()).toBe(true);
      expect(bandTextsIn(store)).toEqual([T1]);
    });

    it("画面が本体の本文で組み直されたあとの便では、下ろさない（控えの続きではない）", () => {
      const h = unsentHarness();
      h.update({ type: "update", docKey: "doc", text: "前の字と強調。" });
      h.postEdit(T1);
      h.receive({ type: "editApplied", seq: 1, ok: true, conflict: true, text: T1 });
      h.takeIncoming("前の字と強調。");
      h.postEdit("前の字と強調。い");
      h.receive({ type: "editApplied", seq: 2, ok: true });
      expect(h.rescueOpen()).toBe(true);
    });

    it("待っている別の控え（前回の控え）は残り、続けて出る", () => {
      const store: { state?: unknown } = {
        state: { rescue: { docKey: "doc", text: "前回の控え", at: 0, baseLength: 1, baseHash: "x" } },
      };
      const h = unsentHarness({ store });
      h.update({ type: "update", docKey: "doc", text: "前の字と強調。" });
      h.postEdit(T1);
      h.postEdit(T1 + "い");
      h.receive({ type: "editApplied", seq: 1, ok: true, conflict: true, text: T1 });
      h.receive({ type: "editApplied", seq: 2, ok: true });
      expect(h.rescueText()).toContain("前回");
      expect(bandTextsIn(store)).toEqual(["前回の控え"]);
    });
  });

  it("［戻す］は確かめを1段挟み、選んだ全文を、最後に届いた本体の本文を元にして送る", () => {
    const h = conflicted();
    h.click("rescueRestore");
    expect(h.button("rescueRestore").textContent).toBe("それでも戻す");
    expect(h.edits()).toHaveLength(1);
    h.click("rescueRestore");
    const edits = h.posted().filter((message) => message.type === "edit");
    expect(edits).toHaveLength(2);
    expect(edits[1].text).toBe("前の字と《《強調》》あ。");
    expect(edits[1].base).toBe(textFingerprint("前の字と強調。"));
    expect(h.rescueOpen()).toBe(false);
  });

  /*
    **控えの置き場は2つ**（作者の裁定、2026-10-04。設計書6.25.9）。0.98.6 までは欄が1つで、
    帯の控えを守るために、帯が開いている間は未送信の字を控えなかった（その間に届かな
    かった字は再読み込みで取り戻せなかった）。いまは帯の控え（rescueBands）と未送信の字の
    控え（rescue）を別々に持ち、どちらも上書きしない
  */
  it("重なった控えの帯が開いている間に届かなかった字は、未送信の欄へ控え、帯の控えも消えない", () => {
    const store: { state?: unknown } = {};
    const h = conflicted(store);
    h.postEdit("前の字と強調。い");
    h.advance(5_000);
    expect(h.bannerOpen(), "未送信の知らせが出る場面になっていない").toBe(true);
    expect(rescueTextIn(store)).toBe("打った字");
    expect(bandTextsIn(store)).toEqual(["前の字と《《強調》》あ。"]);
    // 帯を閉じても、未送信の欄は残る（帯の欄だけが空く）
    h.click("rescueDiscard");
    expect(bandTextsIn(store)).toEqual([]);
    expect(rescueTextIn(store)).toBe("打った字");
  });

  it("**帯が開いている間に届かなかった字は、画面を作り直したあと、帯の控えに続けて順に出て、戻せる**", () => {
    const store: { state?: unknown } = {};
    const h = conflicted(store);
    h.postEdit("前の字と強調。い");
    h.advance(5_000);
    // 拡張機能ホストが起き直した等で、画面が作り直される（画面の状態は持ち越される）
    const reopened = unsentHarness({ store, text: "前の字と強調。", now: 60_000 });
    reopened.update({ type: "update", docKey: "doc", text: "前の字と強調。" });
    expect(reopened.rescueOpen()).toBe(true);
    // 1枚目は帯の控え（重なって入らなかった字）。後ろに1件待っていることも出す
    expect(reopened.rescueText()).toContain("重な");
    expect(reopened.rescueText()).toContain("あと1件");
    // 見せている控えは全部帯の欄へ移り、未送信の欄は空く（このあと届かなかった字を控えられる）
    expect(bandTextsIn(store)).toEqual(["前の字と《《強調》》あ。", "打った字"]);
    expect(rescueTextIn(store)).toBeUndefined();
    reopened.click("rescueDiscard");
    // 2枚目は、帯が開いている間に届かなかった字
    expect(reopened.rescueOpen()).toBe(true);
    expect(reopened.rescueText()).toContain("前回、原稿に入らなかった文字があります");
    reopened.click("rescueRestore");
    // 元の文書が分かっていない控えなので、確かめを1段挟んでから戻す
    reopened.click("rescueRestore");
    expect(reopened.edits().map((edit) => edit.text)).toEqual(["打った字"]);
    expect(reopened.rescueOpen()).toBe(false);
    expect(bandTextsIn(store)).toEqual([]);
  });

  it("開いたときに出る「前回の控え」の帯は帯の欄へ移り、開いている間に届かなかった字は未送信の欄へ控える", () => {
    const store: { state?: unknown } = {
      state: { rescue: { docKey: "doc", text: "前回の控え", at: 0, baseLength: 1, baseHash: "x" } },
    };
    const h = unsentHarness({ store });
    h.update({ type: "update", docKey: "doc", text: "原稿" });
    expect(h.rescueOpen()).toBe(true);
    expect(bandTextsIn(store)).toEqual(["前回の控え"]);
    expect(rescueTextIn(store)).toBeUndefined();
    h.postEdit("原稿あ");
    h.advance(5_000);
    expect(h.bannerOpen(), "未送信の知らせが出る場面になっていない").toBe(true);
    expect(bandTextsIn(store)).toEqual(["前回の控え"]);
    expect(rescueTextIn(store)).toBe("打った字");
    // 届けば未送信の欄だけが消え、帯の控えは残る（作者がまだ選んでいない）
    h.receive({ type: "editApplied", seq: h.edits().at(-1)!.seq, ok: true });
    expect(rescueTextIn(store)).toBeUndefined();
    expect(bandTextsIn(store)).toEqual(["前回の控え"]);
  });

  it("見た目を変えて状態を覚え直しても、2つの欄とも残る", () => {
    const remember = functionSource("remember", "vscode.postMessage(");
    expect(remember).toContain("rescue: kept.rescue");
    expect(remember).toContain("rescueBands: kept.rescueBands");
  });

  /*
    **断られた直後の本文と［それでも戻す］の順**（作者の裁定、2026-10-04）。本体は断った
    直後に待たずに本文を送るが、画面へは「断った返事」と「本文」のどちらが先に着くかは
    決まらない。どちらの順でも、戻す便の元は新しい本体の本文になる
  */
  it.each([
    ["断った返事 → 本文", true],
    ["本文 → 断った返事", false],
  ])("［それでも戻す］の便の元は、断ったあとに届いた本体の本文（%s）", (_label, conflictFirst) => {
    const h = unsentHarness();
    h.update({ type: "update", docKey: "doc", text: "前の字と《《強調》》。" });
    h.postEdit("前の字と《《強調》》あ。");
    const seq = h.edits()[0].seq;
    const reject = () =>
      h.receive({ type: "editApplied", seq, ok: true, conflict: true, text: "前の字と《《強調》》あ。" });
    const latest = () => h.update({ type: "update", docKey: "doc", text: "前の字と強調。" });
    if (conflictFirst) {
      reject();
      latest();
    } else {
      latest();
      reject();
    }
    expect(h.rescueOpen()).toBe(true);
    h.click("rescueRestore");
    h.click("rescueRestore");
    const edits = h.posted().filter((message) => message.type === "edit");
    expect(edits.at(-1)!.text).toBe("前の字と《《強調》》あ。");
    expect(edits.at(-1)!.base).toBe(textFingerprint("前の字と強調。"));
  });

  it("前回の控えの帯が出ているときは押しのけず、片づいてから出す", () => {
    const store: { state?: unknown } = {
      state: { rescue: { docKey: "doc", text: "前回の控え", at: 0, baseLength: 1, baseHash: "x" } },
    };
    const h = unsentHarness({ store });
    h.update({ type: "update", docKey: "doc", text: "原稿" });
    expect(h.rescueText()).toContain("前回");
    h.postEdit("原稿あ");
    h.receive({ type: "editApplied", seq: h.edits()[0].seq, ok: true, conflict: true, text: "原稿あ" });
    expect(h.rescueText()).toContain("前回");
    h.click("rescueDiscard");
    expect(h.rescueOpen()).toBe(true);
    expect(h.rescueText()).toContain("重な");
  });
});

describe("打った字が文書へ届いたかを確かめる（設計書6.25.9）", () => {
  it("送る便には番号を付ける", () => {
    const h = unsentHarness();
    h.postEdit("あ");
    h.postEdit("あい");
    expect(h.edits()).toEqual([
      { text: "あ", seq: 1 },
      { text: "あい", seq: 2 },
    ]);
  });

  it("届いた知らせが来れば、何も出さない", () => {
    const h = unsentHarness();
    h.postEdit("あ");
    h.receive({ type: "editApplied", seq: 1, ok: true });
    h.advance(20_000);
    expect(h.bannerOpen()).toBe(false);
    expect(h.forcedSends()).toBe(0);
  });

  it("**届いた知らせが来ないまま待ちが過ぎたら、画面に知らせを出して送り直す**", () => {
    const h = unsentHarness();
    h.postEdit("打った字");
    h.advance(3_000);
    expect(h.bannerOpen(), "まだ待ちの内").toBe(false);
    h.advance(2_000);
    expect(h.bannerOpen(), "届いていないのに黙っている").toBe(true);
    expect(h.forcedSends()).toBe(1);
    // 送り直した便に届いた知らせが来たら、知らせを下ろして一言添える
    const last = h.edits().at(-1)!;
    h.receive({ type: "editApplied", seq: last.seq, ok: true });
    expect(h.bannerOpen()).toBe(false);
    expect(h.note()).toContain("原稿に入りました");
  });

  it("届くまで、間を置いて送り直し続ける", () => {
    const h = unsentHarness();
    h.postEdit("打った字");
    h.advance(30_000);
    expect(h.forcedSends()).toBeGreaterThanOrEqual(5);
    expect(h.bannerOpen()).toBe(true);
  });

  it("**打ち続けていても、最初の便から数えて知らせる**（打つたびに待ちを延ばさない）", () => {
    const h = unsentHarness();
    h.postEdit("あ");
    h.advance(2_000);
    h.postEdit("あい");
    h.advance(2_000);
    h.postEdit("あいう");
    h.advance(1_000);
    expect(h.bannerOpen()).toBe(true);
  });

  it("入れられなかったと返ってきたら、待たずに知らせる", () => {
    const h = unsentHarness();
    h.postEdit("あ");
    h.receive({ type: "editApplied", seq: 1, ok: false });
    expect(h.bannerOpen()).toBe(true);
  });

  it("古い便の知らせだけが届いたときは、流れているので待ち直す", () => {
    const h = unsentHarness();
    h.postEdit("あ");
    h.advance(3_000);
    h.postEdit("あい");
    h.receive({ type: "editApplied", seq: 1, ok: true });
    h.advance(3_000);
    expect(h.bannerOpen()).toBe(false);
    h.receive({ type: "editApplied", seq: 2, ok: true });
    h.advance(20_000);
    expect(h.bannerOpen()).toBe(false);
  });

  it("本当に変換中なら、送り直さずに次の見回りを待つ", () => {
    const h = unsentHarness();
    h.postEdit("あ");
    h.setComposing(true);
    h.advance(5_000);
    expect(h.bannerOpen()).toBe(true);
    expect(h.forcedSends()).toBe(0);
  });
});

describe("画面を離れる前に、未送信の字を送る", () => {
  it("**焦点が画面の外へ出たら（タブの×・別の窓）、変換中の印が立ったままでも送る**", () => {
    const h = unsentHarness({ text: "閉じる前に打った字" });
    h.setComposing(true);
    h.fireWindow("blur");
    expect(h.composing()).toBe(false);
    expect(h.edits().map((edit) => edit.text)).toEqual(["閉じる前に打った字"]);
    expect(h.logs().some((text) => /変換中の印/.test(text))).toBe(true);
  });

  it("画面が隠れるとき・閉じるときも送る", () => {
    const hidden = unsentHarness({ text: "隠れる前" });
    hidden.setVisibility("hidden");
    hidden.fireDocument("visibilitychange");
    expect(hidden.edits().map((edit) => edit.text)).toEqual(["隠れる前"]);

    const shown = unsentHarness({ text: "見えている" });
    shown.fireDocument("visibilitychange");
    expect(shown.edits()).toEqual([]);

    const closing = unsentHarness({ text: "閉じる前" });
    closing.fireWindow("pagehide");
    expect(closing.edits().map((edit) => edit.text)).toEqual(["閉じる前"]);
  });

  it("**Ctrl+S の前に送る**（保存に最後の字が間に合うように）", () => {
    const h = unsentHarness({ text: "保存する字" });
    h.fireDocument("keydown", { key: "s", ctrlKey: true, isComposing: false });
    expect(h.edits().map((edit) => edit.text)).toEqual(["保存する字"]);
  });

  it("変換中の Ctrl+S では送らない（日本語入力に任せる）", () => {
    const h = unsentHarness({ text: "保存する字" });
    h.setComposing(true);
    h.fireDocument("keydown", { key: "s", ctrlKey: true, isComposing: true });
    expect(h.edits()).toEqual([]);
    expect(h.composing()).toBe(true);
  });

  it("同じ本文なら、離れるたびに送り直さない", () => {
    const h = unsentHarness({ text: "同じ" });
    h.fireWindow("blur");
    h.fireWindow("blur");
    expect(h.edits()).toHaveLength(1);
  });
});

describe("届かないときの知らせの帯", () => {
  it("帯と「本文をコピー」のボタンが画面にある", () => {
    expect(html).toContain('id="unsent"');
    expect(html).toContain('id="unsentCopy"');
    // 開発中の呼び名や英語を出さない。作者が次に取る操作を書く
    const bar = html.slice(html.indexOf('id="unsent"'), html.indexOf('id="unsentCopy"') + 200);
    expect(bar).toContain("本文をコピー");
  });

  /*
    作者の依頼（2026-10-01）：上の赤い帯を、「打った字が原稿に入りました」と
    同じ場所へ赤字で出す。上に帯が出ると本文が押し下がり、書いている行が動く。
    下の段を無くしたあとも、本文の下に出す（設計書6.124.2）。
  */
  it("**知らせは本文の下（#notices）に、「原稿に入りました」と同じ所へ出す**", () => {
    const notices = html.slice(html.indexOf('<div id="notices">'), html.indexOf("</div>", html.indexOf('<div id="notices">')));
    expect(notices).toContain('id="unsent"');
    expect(notices).toContain('role="alert"');
    expect(notices).toContain('id="unsentCopy"');
    // 「入りました」の #note の直前に置く（出ている間は #note を隠す）
    expect(notices.indexOf('id="unsent"')).toBeLessThan(notices.indexOf('id="note"'));
    expect(html).toContain("#unsent.open + #note { display: none; }");
    expect(html).toContain("#saveFail.open ~ #note { display: none; }");
    // 上の帯（本文の上）には、もう置かない
    const surface = html.indexOf('<div id="surface">');
    expect(html.indexOf('id="unsent"')).toBeGreaterThan(surface);
  });

  it("赤字はテーマの色から取る（暗いテーマでも読める）", () => {
    const css = html.slice(html.indexOf("#unsent {"), html.indexOf("}", html.indexOf("#unsent {")));
    expect(css).toContain("var(--vscode-errorForeground");
    // 目立つ色の背景は塗らない
    expect(css).not.toContain("background:");
  });

  it("**知らせを出したとき・下ろしたときに、記録へ1行ずつ残す**（いつ出たかを後から確かめる）", () => {
    const h = unsentHarness();
    h.postEdit("打った字");
    h.advance(5_000);
    expect(h.bannerOpen()).toBe(true);
    // 送り直しても、出したままなら記録は増やさない
    h.advance(10_000);
    const shown = h.logs().filter((text) => /知らせを出しました/.test(text));
    expect(shown, "出したときの記録が無い").toHaveLength(1);
    expect(shown[0]).toMatch(/返事が\d+秒/);

    const last = h.edits().at(-1)!;
    h.receive({ type: "editApplied", seq: last.seq, ok: true });
    const hidden = h.logs().filter((text) => /知らせを下ろしました/.test(text));
    expect(hidden, "下ろしたときの記録が無い").toHaveLength(1);
  });

  it("入れられなかったと返ってきたときは、その理由で記録する", () => {
    const h = unsentHarness();
    h.postEdit("あ");
    h.receive({ type: "editApplied", seq: 1, ok: false });
    expect(h.logs().some((text) => /知らせを出しました/.test(text) && /入れられなかった/.test(text))).toBe(true);
  });

  it("出ていないときに届いた返事では、下ろした記録を書かない", () => {
    const h = unsentHarness();
    h.postEdit("あ");
    h.receive({ type: "editApplied", seq: 1, ok: true });
    expect(h.logs()).toEqual([]);
  });
});

/* ── 知らせを段階で出す（作者の裁定 2026-10-01「段階で出す」）───────── */

/*
  実際に起きたこと（2026-10-01、ノートPC、0.94.0）：拡張機能ホストが
  起動し直したあと、画面で打った約100字が一度もファイルへ届かなかった。
  知らせと「本文をコピー」は出ていたが、作者の声は「消えない。製品版だと
  どう対処するのか。ユーザーが対応に迷いそう」。
*/
/** 拡張機能が生きていることを知らせる（入れられなかったという返事が届く） */
function hearFromHost(h: UnsentHarness): void {
  const last = h.edits().at(-1)!;
  h.receive({ type: "editApplied", seq: last.seq, ok: false });
  h.advance(1_000);
}

describe("届かない知らせを段階で出す", () => {
  it("**出た直後は「送り直しています（N秒）」と数え上げる**", () => {
    const h = unsentHarness();
    h.postEdit("打った字");
    h.advance(5_000);
    expect(h.bannerOpen()).toBe(true);
    expect(h.unsentText()).toMatch(/入力した文字を原稿へ送信し直しています（\d+秒）/);
    const first = Number(/（(\d+)秒）/.exec(h.unsentText())![1]);
    h.advance(10_000);
    const later = Number(/（(\d+)秒）/.exec(h.unsentText())![1]);
    expect(later - first, "秒数が数え上がっていない").toBeGreaterThanOrEqual(9);
    // 出た直後から「本文をコピー」は押せる。［開き直す］はまだ出さない
    expect(h.button("unsentReopen").hidden).toBe(true);
  });

  /**
   * 作者の画面（2026-10-02 21:4x、机のPC）：拡張機能が自動更新で起動し直し、
   * つながりが切れて30秒たつと「別の場所に保存してから、開き直してください」と
   * 灰色の［開き直す］が出た。［開き直す］は拡張機能に頼む作りで、相手が
   * いないと動かない。この文のままだと作者はタブを閉じて開き直し、画面の控え
   * （setState の rescue）まで失う。
   */
  it("**30秒たっても消えず、拡張機能から何も届いていなければ、ウィンドウの再読み込みを案内する**", () => {
    const h = unsentHarness();
    h.postEdit("打った字");
    // 知らせは4秒で出る。そこから数えて29秒
    h.advance(4_000);
    expect(h.bannerOpen()).toBe(true);
    h.advance(29_000);
    expect(h.unsentText(), "まだ30秒たっていない").toMatch(/送信し直しています/);
    h.advance(2_000);
    const text = h.unsentText();
    expect(text).toContain("入力した文字が原稿に入りません。");
    expect(text).toContain("拡張機能の更新や再起動");
    expect(text).toContain("［本文をコピー］でコピーし、別の場所に保存してから");
    expect(text).toContain("Ctrl+Shift+P");
    expect(text).toContain("「開発者: ウィンドウの再読み込み」");
    expect(text).toContain("タブは閉じないでください");
    expect(text).toContain("［戻す］");
    // 「開き直してください」だけの案内には戻さない（タブを閉じる道へ誘う）
    expect(text).not.toContain("別の場所に保存してから、開き直してください");
    // 相手のいない［開き直す］は出さない（押しても動かない灰色のボタンを見せない）
    expect(h.button("unsentReopen").hidden).toBe(true);
    // 段が変わったことを記録へ残す
    expect(h.logs().some((text) => /開き直す案内/.test(text))).toBe(true);
  });

  it("相手がいないままコピーしたら、閉じて開き直す道ではなく再読み込みを案内する", () => {
    const h = unsentHarness({ text: "控えたい字" });
    h.postEdit("控えたい字");
    h.advance(40_000);
    h.click("unsentCopy");
    expect(h.clipboard()).toBe("控えたい字");
    expect(h.unsentText()).toContain("クリップボードにコピーしました");
    expect(h.unsentText()).toContain("ウィンドウの再読み込み");
    expect(h.unsentText()).not.toContain("閉じて開き直して");
    expect(h.button("unsentReopen").hidden).toBe(true);
  });

  it("**拡張機能から返事が届いている（入れられなかった等）なら、［開き直す］を並べる**", () => {
    const h = unsentHarness();
    h.postEdit("打った字");
    h.advance(35_000);
    const last = h.edits().at(-1)!;
    h.receive({ type: "editApplied", seq: last.seq, ok: false });
    h.advance(1_000);
    expect(h.unsentText()).toContain("入力した文字が原稿に入りません。");
    expect(h.unsentText()).toContain("［開き直す］");
    expect(h.button("unsentReopen").hidden).toBe(false);
  });

  it("**［開き直す］はコピーを済ませるまで押せない**（押すと画面の字が消えるため）", () => {
    const h = unsentHarness({ text: "控えたい字" });
    h.postEdit("控えたい字");
    h.advance(40_000);
    hearFromHost(h);
    expect(h.button("unsentReopen").hidden).toBe(false);
    expect(h.button("unsentReopen").disabled).toBe(true);
    h.click("unsentReopen");
    expect(h.posted().some((message) => message.type === "reopen")).toBe(false);

    h.click("unsentCopy");
    expect(h.clipboard()).toBe("控えたい字");
    // コピー後の文は今までどおり
    expect(h.unsentText()).toContain("クリップボードにコピーしました");
    expect(h.button("unsentReopen").disabled).toBe(false);
    // 秒の数え上げでコピー後の文を上書きしない
    h.advance(5_000);
    expect(h.unsentText()).toContain("クリップボードにコピーしました");
  });

  /** 作者の実機報告（2026-10-01）：見えていた字がコピーにも入っていなかった */
  it("本文と画面の字数が食い違えば、画面に見えていた字も一緒に写す", () => {
    const h = unsentHarness({
      text: "本文",
      mismatch: { shown: "本文\n見えていた字", shownCount: 8, builtCount: 2 },
    });
    h.postEdit("本文");
    h.advance(40_000);
    h.click("unsentCopy");
    expect(h.clipboard().startsWith("本文\n\n")).toBe(true);
    expect(h.clipboard()).toContain("画面に見えていた字");
    expect(h.clipboard().endsWith("本文\n見えていた字")).toBe(true);
    expect(h.unsentText()).toContain("画面に見えていた文字も後ろに付けてあります");
    expect(h.logs().some((text) => /食い違っていたので、画面の字も一緒に写しました/.test(text))).toBe(true);
  });

  it("書く面（textarea）では見張らず、本文だけを写す", () => {
    const h = unsentHarness({
      composeOn: false,
      text: "本文",
      mismatch: { shown: "別の字", shownCount: 3, builtCount: 2 },
    });
    h.postEdit("本文");
    h.advance(40_000);
    h.click("unsentCopy");
    expect(h.clipboard()).toBe("本文");
  });

  it("**［開き直す］は拡張機能へ頼む。返事が来なければ、自分で開き直す手順を文で案内する**", () => {
    const h = unsentHarness({ text: "控えたい字" });
    h.update({ type: "update", docKey: "k", text: "元" });
    h.postEdit("控えたい字");
    h.advance(40_000);
    hearFromHost(h);
    h.click("unsentCopy");
    h.click("unsentReopen");
    const asked = h.posted().filter((message) => message.type === "reopen");
    expect(asked).toHaveLength(1);
    // 拡張機能が生きていれば、新しい画面へ控えを持って行けるように添える
    expect((asked[0].rescue as { text: string }).text).toBe("控えたい字");
    h.advance(5_000);
    expect(h.unsentText()).toMatch(/ウィンドウの再読み込み/);
    expect(h.logs().some((text) => /開き直し/.test(text) && /返事/.test(text))).toBe(true);
  });

  it("拡張機能が開き直しを受けたなら、自分で開き直す案内は出さない", () => {
    const h = unsentHarness({ text: "控えたい字" });
    h.update({ type: "update", docKey: "k", text: "元" });
    h.postEdit("控えたい字");
    h.advance(40_000);
    hearFromHost(h);
    h.click("unsentCopy");
    h.click("unsentReopen");
    h.receive({ type: "reopenAccepted" });
    h.advance(5_000);
    expect(h.unsentText()).not.toMatch(/ウィンドウの再読み込み/);
    expect(h.unsentText()).toMatch(/開き直しています/);
  });

  it("届いて知らせを下ろしたら、段も［開き直す］も元へ戻す", () => {
    const h = unsentHarness();
    h.postEdit("打った字");
    h.advance(40_000);
    const last = h.edits().at(-1)!;
    h.receive({ type: "editApplied", seq: last.seq, ok: true });
    expect(h.bannerOpen()).toBe(false);
    expect(h.button("unsentReopen").hidden).toBe(true);
    // 次に出たときは、また1段目から
    h.postEdit("打った字を足した");
    h.advance(5_000);
    expect(h.unsentText()).toMatch(/送信し直しています/);
  });
});

/* ── 読み取り専用の原稿（作者の裁定、2026-10-15 23時）───────── */

/*
  0.107.4 で、設定（files.readonlyInclude）で読み取り専用の原稿に打つと、拡張機能が便を
  「入れられなかった」と返すようになった。ところが画面の下の赤字は「送り直しています（N秒）」
  →30秒で「［開き直す］を押してください」のままで、読み取り専用には合わなかった（送り直しても
  開き直しても入らない）。拡張機能が理由（readonly）を添え、画面は秒を数えずに読み取り専用の文を出す。
*/
describe("読み取り専用の原稿では、秒を数えずに読み取り専用の文を出す", () => {
  function readonlyRejected(): UnsentHarness {
    const h = unsentHarness({ text: "打った字" });
    h.update({ type: "update", docKey: "doc", text: "元" });
    h.postEdit("打った字");
    h.receive({ type: "editApplied", seq: h.edits().at(-1)!.seq, ok: false, reason: "readonly" });
    return h;
  }

  it("**読み取り専用で入らなかった返事なら、「読み取り専用」と［本文をコピー］の文を出す（秒を数えない）**", () => {
    const h = readonlyRejected();
    expect(h.bannerOpen()).toBe(true);
    const text = h.unsentText();
    expect(text).toContain("読み取り専用");
    expect(text).toContain("保存されません");
    expect(text).toContain("［本文をコピー］");
    expect(text).not.toMatch(/送信し直しています|\d+秒/);
    // 開き直しても入らないので［開き直す］は出さない
    expect(h.button("unsentReopen").hidden).toBe(true);
    expect(h.logs().some((line) => /知らせを出しました/.test(line) && /読み取り専用/.test(line))).toBe(true);
  });

  it("**30秒たっても「開き直す」の案内へ変えない**（文も［開き直す］もそのまま）", () => {
    const h = readonlyRejected();
    const first = h.unsentText();
    h.advance(40_000);
    expect(h.unsentText()).toBe(first);
    expect(h.button("unsentReopen").hidden).toBe(true);
    expect(h.logs().some((line) => /開き直す案内/.test(line))).toBe(false);
  });

  it("送り直しは止めない（読み取り専用を外せば、送り直しで入る）", () => {
    const h = readonlyRejected();
    const before = h.edits().length;
    h.advance(10_000);
    expect(h.edits().length).toBeGreaterThan(before);
    const last = h.edits().at(-1)!;
    h.receive({ type: "editApplied", seq: last.seq, ok: true });
    expect(h.bannerOpen()).toBe(false);
  });

  it("「送り直しています」が出ている間に読み取り専用の返事が来ても、読み取り専用の文へ変える", () => {
    const h = unsentHarness({ text: "打った字" });
    h.postEdit("打った字");
    h.advance(5_000);
    expect(h.unsentText()).toMatch(/送信し直しています/);
    h.receive({ type: "editApplied", seq: h.edits().at(-1)!.seq, ok: false, reason: "readonly" });
    expect(h.unsentText()).toContain("読み取り専用");
    expect(h.unsentText()).not.toMatch(/送信し直しています/);
  });

  it("コピーしたあとの文で［開き直す］や再読み込みへ誘わない", () => {
    const h = readonlyRejected();
    h.click("unsentCopy");
    expect(h.clipboard()).toBe("打った字");
    expect(h.unsentText()).toContain("クリップボードにコピーしました");
    expect(h.unsentText()).not.toMatch(/開き直す|再読み込み/);
    h.advance(10_000);
    expect(h.unsentText()).toContain("クリップボードにコピーしました");
  });

  it("画面の控え（setState の rescue）にも置く", () => {
    const store: StateStore = {};
    const h = unsentHarness({ store, text: "打った字" });
    h.update({ type: "update", docKey: "doc", text: "元" });
    h.postEdit("打った字");
    h.receive({ type: "editApplied", seq: 1, ok: false, reason: "readonly" });
    expect((store.state as { rescue?: { text: string } }).rescue?.text).toBe("打った字");
  });

  it("入って下ろしたら、次に出るときは1段目（送り直しています）から", () => {
    const h = readonlyRejected();
    // 読み取り専用を外したあとの送り直しが入った
    h.receive({ type: "editApplied", seq: h.edits().at(-1)!.seq, ok: true });
    expect(h.bannerOpen()).toBe(false);
    h.postEdit("さらに足した");
    h.advance(5_000);
    expect(h.unsentText()).toMatch(/送信し直しています/);
  });
});

/*
  控えを拡張機能の側にも残す（作者の裁定、2026-10-15 23時）。タブを閉じると画面の控えは消えるので、
  拡張機能が作業場の覚えに置き、次に開いたとき rescues に乗せて渡す（帯は既存のもの）。
  ［戻す］［捨てる］で片づいたら、拡張機能へ知らせて覚えからも消す
*/
describe("帯の控えを片づけたら、拡張機能へ知らせる（拡張機能の側の控えも消す）", () => {
  const DOC = "元の本文";
  const TYPED = "元の本文に打った字";

  function carried(): UnsentHarness {
    const h = unsentHarness({ store: {}, text: DOC, now: 60_000 });
    h.update({
      type: "update",
      docKey: "doc-1",
      text: DOC,
      rescues: [{ docKey: "doc-1", text: TYPED, at: 50_000, baseLength: DOC.length, baseHash: "" }],
    });
    return h;
  }

  function settled(h: UnsentHarness): Array<Record<string, unknown>> {
    return h.posted().filter((message) => message.type === "rescueSettled");
  }

  it("［捨てる］で、捨てた本文を知らせる", () => {
    const h = carried();
    expect(h.rescueText()).toContain("前回、原稿に入らなかった文字があります");
    h.click("rescueDiscard");
    expect(settled(h)).toEqual([{ type: "rescueSettled", docKey: "doc-1", text: TYPED }]);
  });

  it("［戻す］でも知らせる（戻す便より先に）", () => {
    const h = carried();
    h.click("rescueRestore");
    h.click("rescueRestore");
    expect(settled(h)).toEqual([{ type: "rescueSettled", docKey: "doc-1", text: TYPED }]);
    const order = h.posted().map((message) => message.type);
    expect(order.indexOf("rescueSettled")).toBeLessThan(order.lastIndexOf("edit"));
  });

  it("［本文をコピー］では知らせない（まだ選んでいない）", () => {
    const h = carried();
    h.click("rescueCopy");
    expect(settled(h)).toEqual([]);
  });
});

/* ── 開き直したときに取り戻す ─────────────────────────── */

describe("開き直したときに、原稿に入らなかった字を取り戻す", () => {
  const DOC = "元の本文";
  const TYPED = "元の本文に打ち足した字";

  /** 返事の来ない便があるまま、画面が消える（拡張機能ホストが起き直した） */
  function lostScreen(store: StateStore, now = 0): UnsentHarness {
    const h = unsentHarness({ store, text: TYPED, now });
    h.update({ type: "update", docKey: "doc-1", text: DOC });
    h.postEdit(TYPED);
    h.advance(5_000);
    return h;
  }

  it("**返事の来ない便があるまま画面を作り直すと、控えから取り戻しの案内が出る**", () => {
    const store: StateStore = {};
    lostScreen(store);
    const reopened = unsentHarness({ store, text: DOC, now: 60_000 });
    reopened.update({ type: "update", docKey: "doc-1", text: DOC });
    expect(reopened.rescueOpen(), "控えがあるのに案内が出ない").toBe(true);
    expect(reopened.rescueText()).toContain("前回、原稿に入らなかった文字があります");
    expect(reopened.rescueText()).toContain("7字の差");
    // **黙って書き戻さない**
    expect(reopened.edits()).toEqual([]);
  });

  it("**返事が来れば、控えは消える**", () => {
    const store: StateStore = {};
    const h = lostScreen(store);
    expect((store.state as { rescue?: unknown }).rescue, "控えていない").toBeDefined();
    const last = h.edits().at(-1)!;
    h.receive({ type: "editApplied", seq: last.seq, ok: true });
    expect((store.state as { rescue?: unknown }).rescue).toBeUndefined();

    const reopened = unsentHarness({ store, text: TYPED, now: 60_000 });
    reopened.update({ type: "update", docKey: "doc-1", text: TYPED });
    expect(reopened.rescueOpen()).toBe(false);
  });

  it("返事がすぐ来るふだんの打鍵では、控えを書かない（打つたびに本文を写さない）", () => {
    const store: StateStore = {};
    const h = unsentHarness({ store, text: TYPED });
    h.update({ type: "update", docKey: "doc-1", text: DOC });
    h.postEdit(TYPED);
    h.receive({ type: "editApplied", seq: 1, ok: true });
    expect((store.state as { rescue?: unknown } | undefined)?.rescue).toBeUndefined();
  });

  it("**届いた文書の本文と同じなら、案内を出さない**（控えも片づける）", () => {
    const store: StateStore = {};
    lostScreen(store);
    const reopened = unsentHarness({ store, text: TYPED, now: 60_000 });
    reopened.update({ type: "update", docKey: "doc-1", text: TYPED });
    expect(reopened.rescueOpen()).toBe(false);
    expect((store.state as { rescue?: unknown }).rescue).toBeUndefined();
  });

  it("別の文書を開いたときは、控えを使わない", () => {
    const store: StateStore = {};
    lostScreen(store);
    const other = unsentHarness({ store, text: "別の話", now: 60_000 });
    other.update({ type: "update", docKey: "doc-2", text: "別の話" });
    expect(other.rescueOpen()).toBe(false);
  });

  it("7日より古い控えは出さない", () => {
    const store: StateStore = {};
    lostScreen(store);
    const late = unsentHarness({ store, text: DOC, now: 8 * 24 * 60 * 60 * 1000 });
    late.update({ type: "update", docKey: "doc-1", text: DOC });
    expect(late.rescueOpen()).toBe(false);
  });

  it("**［戻す］は、控えの本文をふだんの打鍵と同じ便（postEdit）で送る**", () => {
    const store: StateStore = {};
    lostScreen(store);
    const reopened = unsentHarness({ store, text: DOC, now: 60_000 });
    reopened.update({ type: "update", docKey: "doc-1", text: DOC });
    reopened.click("rescueRestore");
    expect(reopened.edits().map((edit) => edit.text)).toEqual([TYPED]);
    expect(reopened.rescueOpen()).toBe(false);
    expect((store.state as { rescue?: unknown }).rescue).toBeUndefined();
  });

  it("**一時保存したあとで原稿が外で変わっていたら、戻す前に確かめる**", () => {
    const store: StateStore = {};
    lostScreen(store);
    const reopened = unsentHarness({ store, text: "元の本文（外で直した）", now: 60_000 });
    reopened.update({ type: "update", docKey: "doc-1", text: "元の本文（外で直した）" });
    expect(reopened.rescueOpen()).toBe(true);
    reopened.click("rescueRestore");
    expect(reopened.edits(), "確かめずに戻した").toEqual([]);
    expect(reopened.rescueText()).toContain(
      "一時保存したあとで原稿が変わっています。戻すと、その変更が消えるかもしれません"
    );
    // もう一度押せば戻す
    reopened.click("rescueRestore");
    expect(reopened.edits().map((edit) => edit.text)).toEqual([TYPED]);
  });

  it("［捨てる］は、送らずに控えを消す", () => {
    const store: StateStore = {};
    lostScreen(store);
    const reopened = unsentHarness({ store, text: DOC, now: 60_000 });
    reopened.update({ type: "update", docKey: "doc-1", text: DOC });
    reopened.click("rescueDiscard");
    expect(reopened.edits()).toEqual([]);
    expect(reopened.rescueOpen()).toBe(false);
    expect((store.state as { rescue?: unknown }).rescue).toBeUndefined();
  });

  it("［本文をコピー］は控えの本文を写す（案内は閉じない）", () => {
    const store: StateStore = {};
    lostScreen(store);
    const reopened = unsentHarness({ store, text: DOC, now: 60_000 });
    reopened.update({ type: "update", docKey: "doc-1", text: DOC });
    reopened.click("rescueCopy");
    expect(reopened.clipboard()).toBe(TYPED);
    expect(reopened.rescueOpen()).toBe(true);
  });

  it("**拡張機能が開き直したときは、拡張機能が持って来た控えでも案内を出す**", () => {
    // タブを閉じて開き直すと、画面の状態は新しい画面へ引き継がれない
    const reopened = unsentHarness({ store: {}, text: DOC, now: 60_000 });
    reopened.update({
      type: "update",
      docKey: "doc-1",
      text: DOC,
      rescue: { docKey: "doc-1", text: TYPED, at: 50_000, baseLength: DOC.length, baseHash: "" },
    });
    expect(reopened.rescueOpen()).toBe(true);
  });

  it("**拡張機能が持って来た控えが2つ（帯の控えと未送信の字）なら、両方を順に出す**", () => {
    const reopened = unsentHarness({ store: {}, text: DOC, now: 60_000 });
    reopened.update({
      type: "update",
      docKey: "doc-1",
      text: DOC,
      rescues: [
        { docKey: "doc-1", text: "重なった字", at: 50_000, baseLength: -1, baseHash: "", conflict: true },
        { docKey: "doc-1", text: TYPED, at: 55_000, baseLength: DOC.length, baseHash: "" },
      ],
    });
    expect(reopened.rescueText()).toContain("重な");
    reopened.click("rescueDiscard");
    expect(reopened.rescueOpen()).toBe(true);
    expect(reopened.rescueText()).toContain("前回、原稿に入らなかった文字があります");
  });

  it("案内は開いたときの1回だけ判断する（打つたびに届く本文で出し直さない）", () => {
    const store: StateStore = {};
    lostScreen(store);
    const reopened = unsentHarness({ store, text: DOC, now: 60_000 });
    reopened.update({ type: "update", docKey: "doc-1", text: DOC });
    reopened.click("rescueDiscard");
    reopened.update({ type: "update", docKey: "doc-1", text: DOC });
    expect(reopened.rescueOpen()).toBe(false);
  });
});

describe("取り戻しの案内と［開き直す］が画面にある", () => {
  it("案内は本文の上に置く", () => {
    const rescue = html.indexOf('id="rescue"');
    expect(rescue).toBeGreaterThan(0);
    expect(rescue).toBeLessThan(html.indexOf('<div id="surface">'));
    for (const id of ["rescueRestore", "rescueDiscard", "rescueCopy"]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('id="unsentReopen"');
  });

  it("画面の覚え（remember）が、控えを消さない", () => {
    const source = functionSource("remember", "vscode.postMessage(");
    expect(source).toContain("rescue");
  });
});

/* ── Ctrl+X（切り取り）──────────────────────────────── */

describe("組んで書く面の切り取り（Ctrl+X）", () => {
  /**
   * VS Code の中では Ctrl+X は `document.execCommand("cut")` として画面へ届く。
   * その**最中**に呼んだ `execCommand("delete")` を、Chromium は入れ子として
   * 断る（false を返す）。写すだけで字が消えない——作者の「Ctrl+X ができません」。
   */
  function runCut(): { deleted: boolean; note: string; calls: Array<{ command: string; nested: boolean; result: boolean }> } {
    const source = functionSource("composeCopyNotation", 'compose.addEventListener("copy"');
    const env = {
      nested: false,
      calls: [] as Array<{ command: string; nested: boolean; result: boolean }>,
      timers: [] as Array<() => void>,
      note: "",
    };
    const run = new Function(
      "env",
      `
      const COMPOSE_NOTATION_FLAVOR = "application/x-novelai-notation";
      // 校閲中でない（校閲中の止め方は manuscriptEditorReviewLock.test.ts で見る）
      function refuseWhileReviewLocked() { return false; }
      const composeNotation = "curly";
      const composeCopyEmphasis = "kakuyomu";
      const note = {
        get textContent() { return env.note; },
        set textContent(value) { env.note = value; },
      };
      function composeSelectionNow() { return { start: 0, end: 2 }; }
      function composeCurrentAtoms() { return [{ text: "あいう" }]; }
      function composeCopyPayloads(text) { return { plain: text, html: text, notation: text }; }
      function composeRestoreCaret() {}
      function composeSend() {}
      function setTimeout(fn) { env.timers.push(fn); return env.timers.length; }
      const document = {
        execCommand(command) {
          // 入れ子（切り取りの最中）の execCommand は断られる
          const result = !env.nested;
          env.calls.push({ command, nested: env.nested, result });
          return result;
        },
      };
      ${source}
      return composeCopyNotation;
      `
    )(env) as (event: unknown, andDelete: boolean) => void;

    const data: Record<string, string> = {};
    const event = {
      clipboardData: { setData: (type: string, value: string) => (data[type] = value) },
      preventDefault() {},
    };
    // VS Code が execCommand("cut") を呼んでいる最中に、切り取りの知らせが来る
    env.nested = true;
    run(event, true);
    env.nested = false;
    for (const timer of env.timers.splice(0)) timer();
    const deleted = env.calls.some((call) => call.command === "delete" && call.result);
    expect(data["text/plain"]).toBe("あい");
    return { deleted, note: env.note, calls: env.calls };
  }

  it("**切り取りの最中に断られても、終わってから消す**", () => {
    const result = runCut();
    expect(result.deleted, "写すだけで字が消えていない").toBe(true);
  });
});

/* ── 未送信の状態を拡張機能へ知らせる（窓の札に載せる。作者の裁定 2026-10-01） ── */

describe("未送信の状態を拡張機能へ知らせる（MCP の windows.list の窓の札）", () => {
  type Status = {
    unsent: boolean;
    stage: number;
    shownMs: number | null;
    pendingEdits: number;
    lengthGap: number | null;
    rescueKept: boolean;
  };
  function statuses(h: UnsentHarness): Status[] {
    return h
      .posted()
      .filter((message) => message.type === "unsentStatus")
      .map((message) => message.status as Status);
  }

  it("知らせを出したとき・2段目へ変わったとき・下ろしたときに1回ずつ送る", () => {
    const h = unsentHarness();
    h.postEdit("打った字");
    h.advance(5_000);
    expect(statuses(h)).toHaveLength(1);
    expect(statuses(h)[0]).toMatchObject({ unsent: true, stage: 1 });
    // 送り直しの見回り（4秒ごと）や秒の数え上げのたびには送らない
    h.advance(20_000);
    expect(statuses(h)).toHaveLength(1);
    // 30秒で2段目
    h.advance(10_000);
    expect(statuses(h)).toHaveLength(2);
    expect(statuses(h)[1]).toMatchObject({ unsent: true, stage: 2 });
    // 届いたら下ろす
    const last = h.edits().at(-1)!;
    h.receive({ type: "editApplied", seq: last.seq, ok: true });
    h.advance(0);
    expect(statuses(h)).toHaveLength(3);
    expect(statuses(h)[2]).toMatchObject({ unsent: false, stage: 0, pendingEdits: 0 });
  });

  it("ふだんの打鍵（すぐ届く）では、1回も送らない", () => {
    const h = unsentHarness();
    for (let i = 1; i <= 5; i++) {
      h.postEdit("あ".repeat(i));
      h.receive({ type: "editApplied", seq: i, ok: true });
    }
    h.advance(20_000);
    expect(statuses(h)).toEqual([]);
  });

  it("返事の来ていない便の数・画面と文書の字数の差・控えの有無・出ていた長さを載せる", () => {
    const h = unsentHarness({ text: "打った字" });
    h.update({ type: "update", text: "打", docKey: "c:/灯台/第1話.txt" });
    h.postEdit("打っ");
    h.advance(1_000);
    h.postEdit("打った");
    h.advance(1_000);
    h.postEdit("打った字");
    h.advance(2_500);
    const [status] = statuses(h);
    expect(status.unsent).toBe(true);
    expect(status.pendingEdits).toBeGreaterThanOrEqual(3);
    // 画面「打った字」4字－最後に届いた文書「打」1字
    expect(status.lengthGap).toBe(3);
    // 文書の鍵が分かっているので、画面の状態へ控えている
    expect(status.rescueKept).toBe(true);
    expect(typeof status.shownMs).toBe("number");
  });

  it("**本文は載せない**（数と真偽だけ）", () => {
    const h = unsentHarness({ text: "港の灯りが消えたあと" });
    h.update({ type: "update", text: "港", docKey: "c:/灯台/第1話.txt" });
    h.postEdit("港の灯りが消えたあと");
    h.advance(35_000);
    const sent = h.posted().filter((message) => message.type === "unsentStatus");
    expect(sent.length).toBeGreaterThan(0);
    for (const message of sent) {
      expect(Object.keys(message).sort()).toEqual(["status", "type"]);
      expect(JSON.stringify(message)).not.toContain("港");
      for (const value of Object.values(message.status as Record<string, unknown>)) {
        expect(["number", "boolean"]).toContain(value === null ? "number" : typeof value);
      }
    }
  });

  it("開いたときに前回の控えが見つかったら、控えがあることを知らせる", () => {
    const store: StateStore = {
      state: {
        rescue: {
          docKey: "c:/灯台/第1話.txt",
          text: "前回入らなかった字",
          at: 0,
          baseLength: 0,
          baseHash: "",
        },
      },
    };
    const h = unsentHarness({ store, now: 1_000 });
    h.update({ type: "update", text: "", docKey: "c:/灯台/第1話.txt" });
    h.advance(0);
    expect(statuses(h)).toHaveLength(1);
    expect(statuses(h)[0]).toMatchObject({ unsent: false, rescueKept: true });
  });
});
