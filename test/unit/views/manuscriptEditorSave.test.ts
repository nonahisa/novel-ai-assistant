import { describe, expect, it } from "vitest";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

/**
 * 原稿エディターの［保存］ボタン（作者の裁定、2026-10-01。設計書6.25.9）。
 *
 * 拡張機能ホストが起動し直して画面の受け手が居なくなると、打った字が届かない
 * まま残る（2026-10-01 ノートPCで約100字）。画面は自分でファイルを書けないが、
 * **保存できたかを確実に知らせる**ことはできる。
 *
 * ここでは画面へ渡る本物のスクリプト（届いたかを確かめる仕組み unsent と、
 * 保存ボタン saveButton の2つの区切り）を切り出して動かす
 * （manuscriptEditorUnsent.test.ts と同じやり方）。
 *
 * 保存の様子は、上の1行の［保存］の字で見せる（設計書6.124.4）。字の決め方の総当たりは
 * saveStateScript.test.ts。ここでは、本物のつなぎで字がそのとおりに替わるかを見る。
 */

const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");
const code = html.slice(html.indexOf("<script"));

function markedBlock(name: string): string {
  const start = code.indexOf(`/* ${name}:start */`);
  const end = code.indexOf(`/* ${name}:end */`);
  if (start < 0 || end < 0) return "";
  return code.slice(start, end);
}

interface FakeClassList {
  add(name: string): void;
  remove(name: string): void;
  contains(name: string): boolean;
}

function fakeClassList(): FakeClassList {
  const names = new Set<string>();
  return {
    add: (name) => names.add(name),
    remove: (name) => names.delete(name),
    contains: (name) => names.has(name),
  };
}

interface Harness {
  click(id: string): void;
  receive(message: Record<string, unknown>): void;
  update(message: Record<string, unknown>): void;
  advance(ms: number): void;
  posted(): Array<Record<string, unknown>>;
  /** 画面で押したキー（document の keydown を順に呼ぶ） */
  key(init: Record<string, unknown>): void;
  note(): string;
  /** 上の［保存］の字 */
  label(): string;
  /** ［保存・同期］のとき、ボタンの左に出る状態の字 */
  side(): string;
  /** ボタンの title・aria-label（無ければ空） */
  hints(): { title: string; aria: string };
  /** 打つ面・組んで書く面の合図（input・compositionstart・compositionend） */
  face(type: string): void;
  setComposing(value: boolean): void;
  setText(text: string): void;
  unsentOpen(): boolean;
  failOpen(): boolean;
  failText(): string;
  clipboard(): string;
  state(): Record<string, unknown> | undefined;
}

function harness(options: { composeOn?: boolean; text?: string } = {}): Harness {
  const unsent = markedBlock("unsent");
  const save = markedBlock("saveButton");
  expect(unsent, "届いたかを確かめる仕組み（unsent）が画面に無い").not.toBe("");
  expect(save, "保存ボタンの仕組み（saveButton）が画面に無い").not.toBe("");
  const env = {
    now: 0,
    timers: [] as Array<{ at: number; fn: () => void; id: number }>,
    nextId: 1,
    posted: [] as Array<Record<string, unknown>>,
    noteText: "",
    text: options.text ?? "打った字",
    composeOn: options.composeOn ?? true,
    store: {} as { state?: unknown },
    clicks: {} as Record<string, () => void>,
    keydowns: [] as Array<(event: Record<string, unknown>) => void>,
    faceHandlers: {} as Record<string, Array<(event: Record<string, unknown>) => void>>,
    elements: {} as Record<string, Record<string, unknown>>,
    clipboard: "",
    lastBox: null as null | { value: string },
  };
  const api = new Function(
    "env",
    "fakeClassList",
    `
    let composing = false;
    let settling = false;
    let pending = null;
    let composePending = null;
    let composeOn = env.composeOn;
    // 右傍線の入力欄には居ない（その面の動きは manuscriptRlineJump.test.ts が見る）
    const rlOn = false;
    const vscode = {
      postMessage: (message) => env.posted.push(JSON.parse(JSON.stringify(message))),
      getState: () =>
        env.store.state === undefined ? undefined : JSON.parse(JSON.stringify(env.store.state)),
      setState: (value) => { env.store.state = JSON.parse(JSON.stringify(value)); },
    };
    const note = {
      get textContent() { return env.noteText; },
      set textContent(value) { env.noteText = value; },
    };
    function element(id) {
      if (!env.elements[id]) {
        env.elements[id] = {
          id,
          hidden: false,
          disabled: false,
          textContent: "",
          title: "",
          dataset: {},
          attributes: {},
          setAttribute(name, value) { this.attributes[name] = value; },
          removeAttribute(name) { if (name === "title") this.title = ""; else delete this.attributes[name]; },
          classList: fakeClassList(),
          addEventListener: (type, fn) => { if (type === "click") env.clicks[id] = fn; },
        };
      }
      return env.elements[id];
    }
    const unsentBar = element("unsent");
    const unsentText = element("unsentText");
    const unsentCopyButton = element("unsentCopy");
    const unsentReopenButton = element("unsentReopen");
    const rescueBar = element("rescue");
    const rescueText = element("rescueText");
    const rescueRestoreButton = element("rescueRestore");
    const rescueDiscardButton = element("rescueDiscard");
    const rescueCopyButton = element("rescueCopy");
    const Date = { now: () => env.now };
    function setTimeout(fn, ms) {
      const id = env.nextId++;
      env.timers.push({ at: env.now + (ms || 0), fn, id });
      return id;
    }
    function clearTimeout(id) {
      env.timers = env.timers.filter((timer) => timer.id !== id);
    }
    const window = { addEventListener: () => {} };
    const document = {
      visibilityState: "visible",
      addEventListener: (type, fn) => {
        if (type === "keydown") env.keydowns.push(fn);
        else (env.faceHandlers[type] ??= []).push(fn);
      },
      getElementById: (id) => element(id),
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
    function composeSend(force) {
      if (!force && env.text === current) return;
      current = env.text;
      postEdit(env.text);
    }
    function send(force) { composeSend(force); }
    function composeDomToNotation() { return env.text; }
    function composeApplyText(text) { env.text = text; }
    const compose = { contains: (node) => node === compose };
    const write = {
      get value() { return env.text; },
      set value(text) { env.text = text; },
    };
    ${unsent}
    ${save}
    return {
      receive: (message) => {
        // 本体の受け口と同じ振り分け（editApplied は takeEditApplied へも渡す）
        if (message.type === "editApplied") takeEditApplied(message);
        takeSaveMessage(message);
      },
      update: (message) => { current = message.text; rescueTakeUpdate(message); },
      face: (type) => {
        for (const fn of env.faceHandlers[type] || []) fn({ target: composeOn ? compose : write });
        // 面の受け口（本物と同じく、変換中でなければすぐ便を送る）
        if (type === "input" && !composing) composeSend();
      },
      setComposing: (value) => { composing = value; },
    };
    `
  )(env, fakeClassList) as {
    receive(message: Record<string, unknown>): void;
    update(message: Record<string, unknown>): void;
    face(type: string): void;
    setComposing(value: boolean): void;
  };

  return {
    click: (id) => {
      const fn = env.clicks[id];
      expect(fn, `${id} を押す受け口が無い`).toBeTypeOf("function");
      fn();
    },
    receive: (message) => api.receive(message),
    update: (message) => api.update(message),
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
    posted: () => env.posted,
    key(init) {
      const event = {
        isComposing: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault() {},
        ...init,
      };
      for (const fn of env.keydowns) fn(event);
    },
    note: () => env.noteText,
    label: () => String(env.elements["saveCheck"]?.textContent ?? ""),
    side: () => String(env.elements["saveState"]?.textContent ?? ""),
    hints: () => ({
      title: String(env.elements["saveCheck"]?.title ?? ""),
      aria: (env.elements["saveCheck"]?.attributes as Record<string, string> | undefined)?.["aria-label"] ?? "",
    }),
    face: (type) => api.face(type),
    setComposing: (value) => api.setComposing(value),
    setText: (text) => {
      env.text = text;
    },
    unsentOpen: () =>
      (env.elements["unsent"]?.classList as FakeClassList | undefined)?.contains("open") === true,
    failOpen: () =>
      (env.elements["saveFail"]?.classList as FakeClassList | undefined)?.contains("open") ===
      true,
    failText: () => String(env.elements["saveFailText"]?.textContent ?? ""),
    clipboard: () => env.clipboard,
    state: () => env.store.state as Record<string, unknown> | undefined,
  };
}

describe("画面の［保存］ボタン", () => {
  it("上の1行の右端にあり、保存できなかった知らせは本文の下に出る", () => {
    const bar = html.slice(html.indexOf('<div id="bar">'), html.indexOf('id="rowInput"'));
    const ids = [...bar.matchAll(/<button id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.at(-1)).toBe("saveCheck");
    expect(bar).toMatch(/<button id="saveCheck"[^>]*>保存<\/button>/);
    const notices = html.slice(html.indexOf('<div id="notices">'), html.indexOf('<div id="menu">'));
    expect(html.indexOf('<div id="notices">')).toBeGreaterThan(html.indexOf('<div id="surface">'));
    expect(notices).toMatch(/id="saveFail"/);
    // #note の直前に #unsent がある並びは崩さない（出ている間 #note を隠す CSS が隣を見ている）
    expect(notices.indexOf('id="unsent"')).toBeLessThan(notices.indexOf('id="note"'));
    // #note にはキーの書き方を Mac に合わせる印（data-keys。core/keyLabels.ts）が付く
    expect(notices).toMatch(/<\/span>\s*<span id="note"[^>]*>/);
  });

  it("ボタンの幅は、字が替わっても変わらない（隣のボタンが動くと押し間違える）", () => {
    // いちばん長い「保存できていません」（9字）が入る幅で固定する
    expect(html).toMatch(/#saveCheck \{ width: calc\(9em \+ \d+px\); \}/);
    expect(html).not.toMatch(/#saveCheck\[data-state="[a-z]+"\] \{[^}]*(width|padding|font-size)/);
  });

  it("本体の受け口が、受付・結果・届いた返事を保存ボタンの振り分けへ渡す", () => {
    const start = code.indexOf('window.addEventListener("message"');
    const handler = code.slice(start, code.indexOf("\n  });", start));
    expect(handler).toMatch(/message\.type === "saveAccepted"[\s\S]{0,200}takeSaveMessage\(message\)/);
    expect(handler).toMatch(/takeEditApplied\(message\);[\s\S]{0,200}takeSaveMessage\(message\)/);
  });

  it("Ctrl+S でも［保存］と同じく保存を頼み、結果を上の字に出す（作者の報告 2026-10-02「反応がない」）", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.key({ key: "s", ctrlKey: true });
    const requests = h.posted().filter((m) => m.type === "saveRequest");
    expect(requests).toHaveLength(1);
    h.receive({ type: "saveAccepted", seq: requests[0].seq });
    expect(h.label()).toBe("保存しています…");
    h.receive({ type: "editApplied", seq: requests[0].seq, ok: true });
    h.receive({ type: "docState", unsaved: false });
    h.receive({ type: "saveResult", seq: requests[0].seq, ok: true, chars: 12 });
    expect(h.label()).toBe("保存済み");
    // 済んだことは上の字で分かる。本文の下には出さない（設計書6.124.4）
    expect(h.note()).toBe("");
  });

  it("変換中の Ctrl+S・Alt つき・ほかのキーでは保存を頼まない", () => {
    const h = harness();
    h.key({ key: "s", ctrlKey: true, isComposing: true });
    h.key({ key: "s", ctrlKey: true, altKey: true });
    h.key({ key: "a", ctrlKey: true });
    h.key({ key: "s" });
    expect(h.posted().filter((m) => m.type === "saveRequest")).toHaveLength(0);
  });

  it("受付が来たら「保存しています…」を出し、結果は3秒を過ぎても待つ", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const seq = h.posted().find((m) => m.type === "saveRequest")?.seq;
    h.receive({ type: "saveAccepted", seq });
    h.receive({ type: "editApplied", seq, ok: true });
    expect(h.label()).toBe("保存しています…");
    // 保存に時間がかかっても「届いていません」は出さない
    h.advance(10000);
    expect(h.failOpen()).toBe(false);
    expect(h.label()).toBe("保存しています…");
    h.receive({ type: "docState", unsaved: false });
    h.receive({ type: "saveResult", seq, ok: true, chars: 50 });
    expect(h.label()).toBe("保存済み");
  });

  it("受付のあと30秒たっても結果が無ければ、もう一度押すか Ctrl+S を案内する", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const seq = h.posted().find((m) => m.type === "saveRequest")?.seq;
    h.receive({ type: "saveAccepted", seq });
    h.advance(29900);
    expect(h.failOpen()).toBe(false);
    h.advance(200);
    expect(h.failOpen()).toBe(true);
    expect(h.failText()).toMatch(/保存の返事がありません/);
    expect(h.failText()).toMatch(/もう一度［保存］を押すか、Ctrl\+S/);
    expect(h.label()).toBe("保存できていません");
  });

  it("「届いていません」のあと受付が遅れて来たら、赤字を下ろして保存を待つ", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const seq = h.posted().find((m) => m.type === "saveRequest")?.seq;
    h.advance(3100);
    expect(h.failOpen()).toBe(true);
    h.receive({ type: "saveAccepted", seq });
    expect(h.failOpen()).toBe(false);
    expect(h.label()).toBe("保存しています…");
  });

  it("「届いていません」のあと打った字が届いた返事が来たら、赤字を下ろして押し直しを促す", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    h.advance(3100);
    expect(h.failOpen()).toBe(true);
    const seq = h.posted().find((m) => m.type === "edit")?.seq;
    h.receive({ type: "editApplied", seq, ok: true });
    expect(h.failOpen()).toBe(false);
    expect(h.note()).toMatch(/もう一度［保存］を押してください/);
  });

  it("「保存できなかった」の赤字は、打った字が届いただけでは下ろさない（保存できた証拠ではない）", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const seq = h.posted().find((m) => m.type === "saveRequest")?.seq;
    h.receive({ type: "saveAccepted", seq });
    h.receive({ type: "saveResult", seq, ok: false, reason: "読み取り専用のファイルです" });
    h.receive({ type: "editApplied", seq, ok: true });
    expect(h.failOpen()).toBe(true);
  });

  for (const composeOn of [true, false]) {
    const face = composeOn ? "組んで書く面" : "打つ面";
    it(`${face}：押すと、いまの本文を edit で送ってから、その便の番号で保存を頼む`, () => {
      const h = harness({ composeOn, text: "百字の本文" });
      h.update({ type: "update", docKey: "doc", text: "古い本文" });
      h.click("saveCheck");
      const posted = h.posted();
      const editIndex = posted.findIndex((m) => m.type === "edit");
      const saveIndex = posted.findIndex((m) => m.type === "saveRequest");
      expect(editIndex, "本文を送っていない").toBeGreaterThanOrEqual(0);
      expect(saveIndex, "保存を頼んでいない").toBeGreaterThan(editIndex);
      expect(posted[editIndex].text).toBe("百字の本文");
      expect(posted[saveIndex].seq).toBe(posted[editIndex].seq);
    });
  }

  /*
    **新しく伝えることが無いのに、画面の字を送り直さない**（作者の裁定「調べて直す」、
    2026-10-03。設計書6.25.9）。本体の側で文書が変わった直後（Ctrl+Alt+K で強調を
    外した等）は、送り直しが画面へ届くまで120ミリ秒ほどかかる。その間に Ctrl+S で
    画面の古い字を送ると、本体はそれを「打った字」として当て、外した印を戻してから
    保存していた（E2E で3回とも再現）。
  */
  for (const composeOn of [true, false]) {
    const face = composeOn ? "組んで書く面" : "打つ面";
    it(`${face}：画面の字が受け取った本文のままで、返事待ちの便も無ければ、Ctrl+S で本文を送らずに保存だけ頼む`, () => {
      const h = harness({ composeOn, text: "前の字と《《強調》》と後ろの字。" });
      h.update({ type: "update", docKey: "doc", text: "前の字と《《強調》》と後ろの字。" });
      h.key({ key: "s", ctrlKey: true });
      const posted = h.posted();
      expect(posted.filter((m) => m.type === "edit"), "古い字を送り直して、本体の変更を戻してしまう").toHaveLength(0);
      const requests = posted.filter((m) => m.type === "saveRequest");
      expect(requests).toHaveLength(1);
      // 便を1つも送っていないので、待つ便は無い（本体はすぐ保存できる）
      expect(requests[0].seq).toBe(0);
    });
  }

  it("返事の来ていない便があるときは、同じ本文でも送り直してから保存を頼む（受け手の居ないところへ消えた便を取り戻す）", () => {
    const h = harness({ text: "打った字" });
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    // 打った字の便（返事はまだ来ない）
    h.click("saveCheck");
    const firstEdit = h.posted().filter((m) => m.type === "edit");
    expect(firstEdit).toHaveLength(1);
    // 本文は変わっていないが、便1の返事が無いので、Ctrl+S では送り直す
    h.key({ key: "s", ctrlKey: true });
    const edits = h.posted().filter((m) => m.type === "edit");
    expect(edits).toHaveLength(2);
    expect(edits[1].text).toBe("打った字");
    const requests = h.posted().filter((m) => m.type === "saveRequest");
    expect(requests[requests.length - 1].seq).toBe(edits[1].seq);
  });

  it("返事が来て片づいたあとは、同じ本文で押しても送り直さない", () => {
    const h = harness({ text: "打った字" });
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const seq = h.posted().find((m) => m.type === "edit")?.seq;
    h.receive({ type: "editApplied", seq, ok: true });
    h.key({ key: "s", ctrlKey: true });
    expect(h.posted().filter((m) => m.type === "edit")).toHaveLength(1);
    const requests = h.posted().filter((m) => m.type === "saveRequest");
    // 2回目は、入ったと返事のあった便の番号で頼む（本体はすぐ保存できる）
    expect(requests[1].seq).toBe(seq);
  });

  it("押したとき、画面の控え（rescue）にも本文を控える", () => {
    const h = harness({ text: "控える本文" });
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const rescue = h.state()?.rescue as { text?: string; docKey?: string } | undefined;
    expect(rescue?.text).toBe("控える本文");
    expect(rescue?.docKey).toBe("doc");
  });

  it("返事が来たら「保存済み」になり、時間がたっても変わらない", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const seq = h.posted().find((m) => m.type === "saveRequest")?.seq;
    h.receive({ type: "editApplied", seq, ok: true });
    h.receive({ type: "docState", unsaved: false });
    h.receive({ type: "saveResult", seq, ok: true, chars: 1234 });
    expect(h.label()).toBe("保存済み");
    expect(h.failOpen()).toBe(false);
    h.advance(60000);
    expect(h.label()).toBe("保存済み");
    expect(h.note()).toBe("");
  });

  it("3秒たっても受付が無ければ、保存できなかったと赤字で出し、コピーと再読み込みを案内する", () => {
    const h = harness({ text: "届かない本文" });
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    h.advance(2900);
    expect(h.failOpen()).toBe(false);
    h.advance(200);
    expect(h.failOpen()).toBe(true);
    expect(h.failText()).toMatch(/保存できませんでした（拡張機能に接続できません）/);
    expect(h.failText()).toMatch(/ウィンドウの再読み込み/);
    expect(h.failText()).toMatch(/タブを閉じると/);
    // 操作ログへ1行（届かないかもしれないが、届けば残る）
    expect(
      h.posted().some((m) => m.type === "log" && /保存/.test(String(m.text)))
    ).toBe(true);
    // ［本文をコピー］は拡張機能を通さず写す
    h.click("saveFailCopy");
    expect(h.clipboard()).toBe("届かない本文");
    // 控えは残っている（取り戻せる）
    expect((h.state()?.rescue as { text?: string } | undefined)?.text).toBe("届かない本文");
  });

  it("「保存できなかった」と返ってきたら、理由と次の手を出す", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const seq = h.posted().find((m) => m.type === "saveRequest")?.seq;
    h.receive({ type: "saveResult", seq, ok: false, reason: "読み取り専用のファイルです" });
    expect(h.failOpen()).toBe(true);
    expect(h.failText()).toMatch(/保存できませんでした/);
    expect(h.failText()).toMatch(/読み取り専用のファイルです/);
    expect(h.failText()).toMatch(/本文をコピー/);
  });

  it("遅れて「保存できた」が届いたら、赤字を下ろして「保存済み」に変える", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const seq = h.posted().find((m) => m.type === "saveRequest")?.seq;
    h.advance(3500);
    expect(h.failOpen()).toBe(true);
    h.receive({ type: "editApplied", seq, ok: true });
    h.receive({ type: "docState", unsaved: false });
    h.receive({ type: "saveResult", seq, ok: true, chars: 9 });
    expect(h.failOpen()).toBe(false);
    expect(h.label()).toBe("保存済み");
  });

  it("前に押した分の返事は、あとで押した分の結果として扱わない", () => {
    const h = harness();
    h.update({ type: "update", docKey: "doc", text: "古い本文" });
    h.click("saveCheck");
    const first = h.posted().filter((m) => m.type === "saveRequest")[0]?.seq;
    h.click("saveCheck");
    h.receive({ type: "docState", unsaved: false });
    h.receive({ type: "saveResult", seq: first, ok: true, chars: 1 });
    expect(h.label()).toBe("保存しています…");
    h.advance(3100);
    expect(h.failOpen()).toBe(true);
    expect(h.label()).toBe("保存できていません");
  });
});

describe("［保存・同期］（作者の決定 2026-12-28。設計書6.124.4）", () => {
  function syncScreen(): Harness {
    const h = harness({ text: "本文" });
    h.update({ type: "update", docKey: "doc", text: "本文" });
    h.receive({ type: "docState", unsaved: false });
    h.receive({ type: "syncTarget", has: true });
    return h;
  }
  const requests = (h: Harness) => h.posted().filter((m) => m.type === "saveRequest");
  const cancels = (h: Harness) => h.posted().filter((m) => m.type === "saveSyncCancel");

  it("同期先があると知らされるまでは［保存］。知らされたらボタンが変わり、状態は左へ移る", () => {
    const h = harness({ text: "本文" });
    h.update({ type: "update", docKey: "doc", text: "本文" });
    h.receive({ type: "docState", unsaved: false });
    expect([h.label(), h.side(), h.hints()]).toEqual(["保存済み", "", { title: "", aria: "" }]);
    h.receive({ type: "syncTarget", has: true });
    expect([h.label(), h.side()]).toEqual(["保存・同期", "保存済み"]);
    expect(h.hints()).toEqual({ title: "この作品を保存・同期", aria: "保存・同期（保存済み）" });
    // 送り先が無くなれば、前とまったく同じ形へ戻る
    h.receive({ type: "syncTarget", has: false });
    expect([h.label(), h.side(), h.hints()]).toEqual(["保存済み", "", { title: "", aria: "" }]);
  });

  it("ボタンには同期の印が付き、Ctrl+S には付かない", () => {
    const h = syncScreen();
    h.click("saveCheck");
    h.key({ key: "s", ctrlKey: true });
    expect(requests(h).map((m) => m.sync)).toEqual([true, undefined]);
  });

  it("同期先の無い作品では、ボタンを押しても印は付かない", () => {
    const h = harness({ text: "本文" });
    h.click("saveCheck");
    expect(requests(h).map((m) => m.sync)).toEqual([undefined]);
  });

  it("状態の字は、保存しています… → 保存済み と替わり、ボタンの字は動かない", () => {
    const h = syncScreen();
    h.click("saveCheck");
    expect([h.label(), h.side()]).toEqual(["保存・同期", "保存しています…"]);
    const seq = requests(h)[0].seq;
    h.receive({ type: "saveAccepted", seq });
    h.receive({ type: "saveResult", seq, ok: true, chars: 2, syncing: true });
    expect([h.label(), h.side()]).toEqual(["保存・同期", "保存済み"]);
    expect(h.note()).toBe("");
  });

  it("保存できなければ左に「保存できていません」。案内のボタンの名前も［保存・同期］", () => {
    const h = syncScreen();
    h.click("saveCheck");
    const seq = requests(h)[0].seq;
    h.receive({ type: "saveResult", seq, ok: false, reason: "読み取り専用のファイルです" });
    expect([h.label(), h.side()]).toEqual(["保存・同期", "保存できていません"]);
    expect(h.failText()).toContain("もう一度［保存・同期］を押すか、Ctrl+S");
  });

  it("受付が3秒来なければ同期を取り消す。遅れて保存できたら、同期していないと言う", () => {
    const h = syncScreen();
    h.click("saveCheck");
    const seq = requests(h)[0].seq;
    h.advance(3_100);
    expect(cancels(h)).toHaveLength(1);
    h.receive({ type: "saveAccepted", seq });
    h.receive({ type: "saveResult", seq, ok: true, chars: 2 });
    expect(h.note()).toBe("まだ同期していません。もう一度［保存・同期］を押してください。保存は完了しています");
  });

  it("結果が30秒来なくても取り消す。Ctrl+S の時間切れでは取り消しを送らない", () => {
    const h = syncScreen();
    h.click("saveCheck");
    h.receive({ type: "saveAccepted", seq: requests(h)[0].seq });
    h.advance(30_100);
    expect(cancels(h)).toHaveLength(1);

    const key = syncScreen();
    key.key({ key: "s", ctrlKey: true });
    key.advance(3_100);
    expect(cancels(key)).toHaveLength(0);
  });

  it("同期が始まったあとの Ctrl+S の保存で、「同期はしていません」と言わない", () => {
    const h = syncScreen();
    h.click("saveCheck");
    const first = requests(h)[0].seq;
    h.setText("本文と続き");
    h.face("input");
    h.key({ key: "s", ctrlKey: true });
    const second = requests(h)[1].seq;
    expect(second).not.toBe(first);
    h.receive({ type: "saveResult", seq: first, ok: true, chars: 2, syncing: true });
    h.receive({ type: "saveResult", seq: second, ok: true, chars: 5 });
    expect(h.note()).toBe("");
  });

  it("状態の字もボタンも幅を固定する（字が替わっても隣が動かない）。無い作品では箱ごと無いのと同じ", () => {
    expect(html).toMatch(/#barRight\.sync-target #saveState \{[^}]*width: 9\.5em;[^}]*white-space: nowrap;/);
    expect(html).toMatch(/#barRight\.sync-target #saveCheck \{[^}]*width: calc\(5em \+ 24px\);/);
    expect(html).toContain("#saveBox { display: contents; }");
    expect(html).toContain("#saveState { display: none; }");
  });

  it("本体の受け口が、同期先の知らせを振り分けへ渡す", () => {
    const start = code.indexOf('window.addEventListener("message"');
    const handler = code.slice(start, code.indexOf("\n  });", start));
    expect(handler).toMatch(/message\.type === "syncTarget"[\s\S]{0,80}takeSaveMessage\(message\)/);
  });
});

describe("上の［保存］の字（設計書6.124.4）", () => {
  /** 本文が届き、文書に未保存が無いと知らされた画面 */
  function savedScreen(options: { composeOn?: boolean } = {}): Harness {
    const h = harness({ ...options, text: "本文" });
    h.update({ type: "update", docKey: "doc", text: "本文" });
    h.receive({ type: "docState", unsaved: false });
    h.advance(0);
    expect(h.label()).toBe("保存済み");
    return h;
  }

  it("未保存かの知らせが1度も来ていない間は「保存」（保存済みと書かない）", () => {
    const h = harness({ text: "本文" });
    h.update({ type: "update", docKey: "doc", text: "本文" });
    h.advance(60_000);
    expect(h.label()).toBe("保存");
  });

  for (const composeOn of [true, false]) {
    it(`${composeOn ? "組んで書く面" : "打つ面"}：打つと「保存」。返事が来ても、文書が未保存なら「保存」のまま`, () => {
      const h = savedScreen({ composeOn });
      h.setText("本文と続き");
      h.face("input");
      expect(h.label()).toBe("保存");
      const seq = h.posted().find((m) => m.type === "edit")?.seq;
      // 拡張機能は、返事より先に「文書が未保存になった」を送る
      h.receive({ type: "docState", unsaved: true });
      h.receive({ type: "editApplied", seq, ok: true });
      h.advance(10_000);
      expect(h.label()).toBe("保存");
      // 自動保存などで保存された
      h.receive({ type: "docState", unsaved: false });
      expect(h.label()).toBe("保存済み");
    });

    it(`${composeOn ? "組んで書く面" : "打つ面"}：変換中は「保存」。取り消せば「保存済み」へ戻る`, () => {
      const h = savedScreen({ composeOn });
      h.setComposing(true);
      h.face("compositionstart");
      h.setText("本文か");
      h.face("input");
      h.advance(2_000);
      expect(h.label()).toBe("保存");
      // 取り消した（字は元どおりで、便は出ない）
      h.setText("本文");
      h.face("input");
      h.setComposing(false);
      h.face("compositionend");
      h.advance(1_000);
      expect(h.posted().filter((m) => m.type === "edit")).toHaveLength(0);
      expect(h.label()).toBe("保存済み");
    });
  }

  it("変換の終わりの合図が落ちても、変換中の印が下りれば字は戻る（「保存」のまま固まらない）", () => {
    const h = savedScreen();
    h.setComposing(true);
    h.face("compositionstart");
    h.advance(1_000);
    expect(h.label()).toBe("保存");
    h.setComposing(false);
    h.advance(1_000);
    expect(h.label()).toBe("保存済み");
  });

  it("打った字が入らない赤字（#unsent）が出ている間は、文書に未保存が無くても「保存できていません」", () => {
    const h = savedScreen();
    h.setText("本文と届かない字");
    h.face("input");
    h.advance(3_900);
    expect(h.label()).toBe("保存");
    h.advance(200);
    expect(h.unsentOpen()).toBe(true);
    expect(h.label()).toBe("保存できていません");
    // どんな知らせが来ても、赤字が出ている間は変わらない
    h.receive({ type: "docState", unsaved: false });
    expect(h.label()).toBe("保存できていません");
    h.click("saveCheck");
    expect(h.label()).toBe("保存できていません");
    // 入ったら赤字が下り、上の字も戻る
    const seq = h.posted().filter((m) => m.type === "edit").at(-1)?.seq;
    h.receive({ type: "docState", unsaved: true });
    h.receive({ type: "editApplied", seq, ok: true });
    expect(h.unsentOpen()).toBe(false);
    expect(h.label()).toBe("保存しています…");
  });

  it("保存できなかった赤字（#saveFail）が出ている間は「保存できていません」", () => {
    const h = savedScreen();
    h.click("saveCheck");
    expect(h.label()).toBe("保存しています…");
    const seq = h.posted().find((m) => m.type === "saveRequest")?.seq;
    h.receive({ type: "saveAccepted", seq });
    h.receive({ type: "saveResult", seq, ok: false, reason: "読み取り専用のファイルです" });
    expect(h.failOpen()).toBe(true);
    expect(h.label()).toBe("保存できていません");
    h.receive({ type: "docState", unsaved: false });
    expect(h.label()).toBe("保存できていません");
  });
});
