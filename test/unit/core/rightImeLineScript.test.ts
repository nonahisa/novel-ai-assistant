/**
 * 縦書きの変換中の線を行の右に出す入力欄（右傍線の入力欄）の中身（`core/rightImeLineScript.ts`。
 * 設計書6.25.2 の【裁定】2026-11-16 夜）。
 *
 * この入力欄は EditContext で日本語入力を受け、字と変換中の線をページが描く。打つ面（textarea）で
 * 日本語入力を壊した形（6.25.1 の値の入れ直し・二度目の返事の照合、6.25.2 の改行の二重と確定の遅れ）を、
 * 同じ形で踏まないことを見張る。
 *
 * 埋め込む JavaScript の文字列そのものを `new Function` で動かす（出荷しない写しを試さないため）。
 * 返事の照合（sentHistory／isOwnEcho）は、原稿エディターの台本から本物を切り出して渡す
 * ——右の入力欄が「同じ履歴を使う」ことを、本物で確かめる。
 */
import { describe, expect, it } from "vitest";
import { RIGHT_IME_LINE_SOURCE } from "../../../src/core/rightImeLineScript";
import { computeMinimalEdit } from "../../../src/core/textEdit";
import { createEditQueue } from "../../../src/core/editQueue";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

interface PaneState {
  text: string;
  selection: number;
  composing: boolean;
  formats: Array<{ start: number; end: number; style: string; thickness: string }>;
}

interface Session {
  state(): PaneState;
  textUpdate(update: { start: number; end: number; text: string; selection: number }): void;
  formatUpdate(formats: PaneState["formats"]): void;
  compositionStart(): void;
  compositionEnd(): void;
  memoAfterCommit(): void;
  dropMemo(): void;
  key(kind: string): boolean;
  insert(text: string): void;
  moveCaret(to: number): void;
  incoming(text: string, undoCaret?: number): string;
  adopt(text: string): void;
  isComposing(): boolean;
}

interface Hooks {
  commit(text: string): void;
  isOwnEcho(text: string): boolean;
  forgetSent(): void;
  setEditBase(text: string): void;
  current(): string;
  defer(fn: () => void): void;
  tellContext(start: number, end: number, text: string, selection: number): void;
  render(): void;
  addMemo(outsideChanged: boolean): void;
  tcyRuns(text: string): Array<{ start: number; end: number }>;
}

interface Api {
  rlCreateSession(text: string, hooks: Hooks): Session;
  rlRenderHtml(state: PaneState, runs: Array<{ start: number; end: number }>): string;
  rlLineClassAt(state: PaneState, index: number): string;
  rlKeyKind(
    event: { key: string; isComposing?: boolean; keyCode?: number; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
    vertical: boolean,
    isImeEnter: (event: unknown) => boolean
  ): string | null;
  rlCaretFromPoint(
    chars: Array<{ i: number; n: number; newline: boolean; left: number; top: number; right: number; bottom: number }>,
    x: number,
    y: number,
    vertical: boolean
  ): number | undefined;
  rlRevealDelta(
    caret: { left: number; top: number; right: number; bottom: number },
    pane: { left: number; top: number; right: number; bottom: number },
    margin: number,
    partly?: boolean
  ): { x: number; y: number };
  rlChoosePane(setting: unknown, vertical: boolean, hasEditContext: boolean): string;
  rlCaretAcross(
    chars: Array<{ i: number; n: number; newline: boolean; left: number; top: number; right: number; bottom: number }>,
    caret: { left: number; top: number; right: number; bottom: number },
    textLength: number,
    vertical: boolean,
    step: 1 | -1,
    goal: number | null
  ): { to: number; goal: number };
  rlTermUnits(
    text: string,
    forText: string | null,
    spans: Array<{ start: unknown; end: unknown; kind: string }>,
    kinds: string[]
  ): Array<{ kind: string; first: number; last: number }> | null;
  rlTermClassMap(
    text: string,
    units: Array<{ kind: string; first: number; last: number }> | null
  ): Record<string, string>;
  rlTermAt<T extends { start: number; end: number }>(
    text: string,
    forText: string | null,
    spans: T[],
    at: number | null
  ): T | null;
}

const api = new Function(
  RIGHT_IME_LINE_SOURCE +
    "\nreturn { rlCreateSession, rlRenderHtml, rlLineClassAt, rlKeyKind, rlCaretFromPoint, rlRevealDelta, rlChoosePane, rlCaretAcross, rlTermUnits, rlTermClassMap, rlTermAt };"
)() as Api;

/** 原稿エディターの台本から、本物の返事の照合（sentHistory〜forgetSent）を切り出す */
function realEchoHistory(): {
  rememberSent(text: string): void;
  isOwnEcho(text: string): boolean;
  forgetSent(): void;
  history: string[];
} {
  const html = buildManuscriptEditorHtml("nonce", "csp");
  const code = html.slice(html.indexOf("<script"));
  const start = code.indexOf("const sentHistory = [];");
  const end = code.indexOf("/** 変換中に外から届いた本文");
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return new Function(
    "let lastSent = null; const vscode = { postMessage() {} };" +
      code.slice(start, end) +
      "return { rememberSent, isOwnEcho, forgetSent, history: sentHistory };"
  )() as ReturnType<typeof realEchoHistory>;
}

/**
 * 右の入力欄を、原稿エディターの打つ面と同じつなぎ方で組む。
 * commit は打つ面の send と同じ（current と同じなら送らない・送ったら履歴に覚える）。
 * defer は「1周まわす」を手で回せるように溜めるだけにする
 */
function setup(text: string, onSend: (text: string) => void = () => undefined) {
  const echo = realEchoHistory();
  const sent: string[] = [];
  const told: Array<[number, number, string, number]> = [];
  const deferred: Array<() => void> = [];
  let current = text;
  let base: string | null = null;
  let forgot = 0;
  /** メモの行を頼んだときの、外の本文が変わっていたか。頼んだ時点で送り済みの本文も添える */
  const memos: Array<[boolean, string]> = [];
  const hooks: Hooks = {
    commit(next) {
      if (next === current) return;
      current = next;
      echo.rememberSent(next);
      sent.push(next);
      onSend(next);
    },
    isOwnEcho: (t) => echo.isOwnEcho(t),
    forgetSent() {
      forgot += 1;
      echo.forgetSent();
    },
    setEditBase(t) {
      base = t;
    },
    current: () => current,
    defer(fn) {
      deferred.push(fn);
    },
    tellContext(s, e, t, sel) {
      told.push([s, e, t, sel]);
    },
    render() {},
    addMemo(outsideChanged) {
      memos.push([outsideChanged, current]);
    },
    // 縦中横は rightImeLineTcy.test.ts が見る
    tcyRuns: () => [],
  };
  const session = api.rlCreateSession(text, hooks);
  return {
    session,
    sent,
    memos,
    told,
    echo,
    base: () => base,
    forgot: () => forgot,
    /** 溜めた「1周あと」を回す */
    tick() {
      const run = deferred.splice(0);
      for (const fn of run) fn();
    },
  };
}

describe("変換中に外から届いた本文（設計書6.25.1）", () => {
  it("変換中は入れ直さない。確定したら打った字を優先し、当て直された本文が届いて両方そろう", () => {
    const t = setup("朝の");
    t.session.compositionStart();
    t.session.textUpdate({ start: 2, end: 2, text: "えき", selection: 4 });
    // 変換中は送らない（確定前の字を本文へ入れると、確定のたびに二重に入る）
    expect(t.sent).toEqual([]);

    // 別の窓で頭に字が足された本文が、変換の最中に届く
    expect(t.session.incoming("夜。朝の")).toBe("held");
    // 入れ直していない：変換中の字がそのまま残り、EditContext へも何も伝えていない
    expect(t.session.state().text).toBe("朝のえき");
    expect(t.told).toEqual([]);

    t.session.textUpdate({ start: 2, end: 4, text: "駅", selection: 3 });
    t.session.compositionEnd();
    // 合図の時点ではまだ送らない（1周あと）
    expect(t.sent).toEqual([]);
    t.tick();
    // 確定した語を送る。溜めていた本文はその語を知らないので、欄へ入れない（語が一度消える）
    expect(t.sent).toEqual(["朝の駅"]);
    expect(t.session.state().text).toBe("朝の駅");
    expect(t.session.isComposing()).toBe(false);
    // 拡張機能が、外の変更のあとの本文へ当て直して返してくる
    expect(t.session.incoming("夜。朝の駅")).toBe("applied");
    expect(t.session.state().selection).toBe(5);
  });

  it("変換を取り消したら、溜めた本文をその場で入れる（打った字が無い）", () => {
    const t = setup("朝の");
    t.session.compositionStart();
    t.session.textUpdate({ start: 2, end: 2, text: "えき", selection: 4 });
    expect(t.session.incoming("夜。朝の")).toBe("held");
    t.session.textUpdate({ start: 2, end: 4, text: "", selection: 2 });
    t.session.compositionEnd();
    t.tick();
    expect(t.session.state().text).toBe("夜。朝の");
    expect(t.base()).toBe("夜。朝の");
  });

  it("溜めた本文が自分の送った本文の返事なら、確定のあとも入れ直さない", () => {
    const t = setup("朝の");
    t.session.textUpdate({ start: 2, end: 2, text: "駅", selection: 3 });
    expect(t.sent).toEqual(["朝の駅"]);
    t.session.compositionStart();
    t.session.textUpdate({ start: 3, end: 3, text: "は", selection: 4 });
    // 語「朝の駅」の返事が、次の変換の最中に届く——溜めもしない
    expect(t.session.incoming("朝の駅")).toBe("echo");
    t.session.compositionEnd();
    t.tick();
    expect(t.session.state().text).toBe("朝の駅は");
    expect(t.sent).toEqual(["朝の駅", "朝の駅は"]);
  });
});

describe("変換中に押したメモの追加（Ctrl+/）は、確定を待って1度だけ", () => {
  const typing = () => {
    const t = setup("朝の");
    t.session.compositionStart();
    t.session.textUpdate({ start: 2, end: 2, text: "えき", selection: 4 });
    return t;
  };
  const settle = (t: ReturnType<typeof setup>, text = "駅") => {
    t.session.textUpdate({ start: 2, end: 4, text, selection: 2 + text.length });
    t.session.compositionEnd();
    t.tick();
  };

  it("何度押しても、確定した字を送ったあとに1度だけ頼む。次の変換では頼まない", () => {
    const t = typing();
    t.session.memoAfterCommit();
    t.session.memoAfterCommit();
    expect(t.memos).toEqual([]);
    settle(t);
    expect(t.memos).toEqual([[false, "朝の駅"]]);
    t.session.compositionStart();
    t.session.textUpdate({ start: 3, end: 3, text: "は", selection: 4 });
    t.session.compositionEnd();
    t.tick();
    expect(t.memos).toHaveLength(1);
  });

  it("変換を取り消したら足さない（外から届いた本文がその場で入っても）", () => {
    for (const outside of [undefined, "夜。朝の"]) {
      const t = typing();
      t.session.memoAfterCommit();
      if (outside) t.session.incoming(outside);
      settle(t, "");
      expect(t.memos).toEqual([]);
      t.session.compositionStart();
      t.session.textUpdate({ start: 0, end: 0, text: "あ", selection: 1 });
      t.session.compositionEnd();
      t.tick();
      expect(t.memos).toEqual([]);
    }
  });

  it("確定してすぐ次の変換が始まったら、その変換が終わるまで待つ（変換を切らない）", () => {
    const t = typing();
    t.session.memoAfterCommit();
    t.session.textUpdate({ start: 2, end: 4, text: "駅", selection: 3 });
    t.session.compositionEnd();
    t.session.compositionStart();
    t.tick();
    expect(t.memos).toEqual([]);
    t.session.compositionEnd();
    t.tick();
    expect(t.memos).toEqual([[false, "朝の駅"]]);
  });

  it("取り消してすぐ次の変換を始めても、その変換では足さない", () => {
    const t = typing();
    t.session.memoAfterCommit();
    t.session.textUpdate({ start: 2, end: 4, text: "", selection: 2 });
    t.session.compositionEnd();
    t.session.compositionStart();
    t.tick();
    t.session.textUpdate({ start: 2, end: 2, text: "駅", selection: 3 });
    t.session.compositionEnd();
    t.tick();
    expect(t.memos).toEqual([]);
  });

  it("欄を離れたら足さない。変換していないときの頼みは受けない", () => {
    const t = typing();
    t.session.memoAfterCommit();
    t.session.dropMemo();
    settle(t);
    t.session.memoAfterCommit();
    t.tick();
    expect(t.memos).toEqual([]);
  });

  it("変換の間に外で本文が変わっていたら、そのことを添える（行の番号が合わないおそれがある）", () => {
    const t = typing();
    t.session.memoAfterCommit();
    t.session.incoming("夜。\n朝の");
    settle(t);
    expect(t.memos).toEqual([[true, "朝の駅"]]);
  });
});

describe("自分が送った本文の返事（設計書6.25.1 二度目）", () => {
  it("16件の履歴で見分け、語Aの返事が語Bのあとに届いても語Bを消さない", () => {
    const t = setup("");
    t.session.textUpdate({ start: 0, end: 0, text: "語A", selection: 2 });
    t.session.textUpdate({ start: 2, end: 2, text: "語B", selection: 4 });
    expect(t.sent).toEqual(["語A", "語A語B"]);
    // 語Aの返事が遅れて届く
    expect(t.session.incoming("語A")).toBe("echo");
    expect(t.session.state().text).toBe("語A語B");
    expect(t.told).toEqual([]);
  });

  it("当たった履歴は消費する（同じ本文へ外から戻されたら、次は入れ直す）", () => {
    const t = setup("");
    t.session.textUpdate({ start: 0, end: 0, text: "語A", selection: 2 });
    t.session.textUpdate({ start: 2, end: 2, text: "語B", selection: 4 });
    expect(t.session.incoming("語A語B")).toBe("echo");
    // 返事に当たった1件とそれより古いものは忘れた
    expect(t.echo.history).toEqual([]);
    // 別の窓の取り消しで、本当に外から「語A」へ戻された
    expect(t.session.incoming("語A")).toBe("applied");
    expect(t.session.state().text).toBe("語A");
    expect(t.base()).toBe("語A");
    // EditContext にも全文の入れ替えを伝えた
    expect(t.told.at(-1)).toEqual([0, 4, "語A", 2]);
  });

  it("外からの本文を受け入れたら、履歴を空にしてから入れる", () => {
    const t = setup("");
    t.session.textUpdate({ start: 0, end: 0, text: "朝", selection: 1 });
    expect(t.session.incoming("夜")).toBe("applied");
    expect(t.forgot()).toBe(1);
    expect(t.echo.history).toEqual([]);
  });

  it("画面と同じ本文が届いたら、入れ直さず元だけ取り込む", () => {
    const t = setup("朝");
    expect(t.session.incoming("朝")).toBe("same");
    expect(t.base()).toBe("朝");
    expect(t.told).toEqual([]);
  });

  it("外から入れ直すとき、カーソルは前で一致する所より前なら動かさない", () => {
    const t = setup("あいう");
    t.session.moveCaret(1);
    t.session.incoming("あいうえお");
    expect(t.session.state().selection).toBe(1);
    t.session.moveCaret(3);
    t.session.incoming("夜あいうえお");
    // 前に1字足されたので、同じ字を指すように1つ後ろへ
    expect(t.session.state().selection).toBe(4);
  });
});

/** 好きなときに終わらせられる処理 */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("改行の二重（設計書6.25.2）", () => {
  it("当てている間に次の便が来ても、改行は1つだけ入る", async () => {
    // 拡張機能の側：届いた本文を、いまの文書と見比べて変わった1か所だけ当てる（本物の順番待ちで）
    let doc = "あ";
    const gate = deferred();
    let first = true;
    const queue = createEditQueue(async (text: string) => {
      const edit = computeMinimalEdit(doc, text);
      if (first) {
        first = false;
        await gate.promise;
      }
      if (edit) doc = doc.slice(0, edit.start) + edit.insert + doc.slice(edit.end);
    });

    // 右の入力欄が送る便を、そのまま順番待ちへ流す（打つ面と同じ edit の知らせ）
    const t = setup("あ", (text) => void queue(text));

    // Enter → 当てている最中に、次の字が確定する
    expect(t.session.key("newline")).toBe(true);
    await Promise.resolve();
    t.session.textUpdate({ start: 2, end: 2, text: "い", selection: 3 });
    gate.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(t.sent).toEqual(["あ\n", "あ\nい"]);
    expect(doc).toBe("あ\nい");
  });

  it("Enter 1回で、右の入力欄の本文にも改行は1つだけ入る", () => {
    const t = setup("あ");
    t.session.key("newline");
    expect(t.session.state().text).toBe("あ\n");
    // EditContext にも同じ1か所を伝える（伝えないと、次の変換の位置がずれる）
    expect(t.told).toEqual([[1, 1, "\n", 2]]);
  });

  it("確定の Enter は改行にしない（確定の合図のあとに遅れて届く keydown も）", () => {
    const never = () => false;
    const always = () => true;
    // 変換中の Enter は IME のもの
    expect(api.rlKeyKind({ key: "Enter", isComposing: true }, true, never)).toBeNull();
    expect(api.rlKeyKind({ key: "Enter", keyCode: 229 }, true, never)).toBeNull();
    // 合図のあとに isComposing=false で届く確定の Enter（watchImeEnter が見分ける）
    expect(api.rlKeyKind({ key: "Enter", keyCode: 13, isComposing: false }, true, always)).toBeNull();
    // ふつうの Enter は改行
    expect(api.rlKeyKind({ key: "Enter", keyCode: 13, isComposing: false }, true, never)).toBe("newline");
    // Ctrl などと一緒の Enter はこの欄で受けない（本体のキー割り当てへ通す）
    expect(api.rlKeyKind({ key: "Enter", ctrlKey: true }, true, never)).toBeNull();
  });
});

describe("確定の合図のあとに来る確定ぶんの入力（設計書6.25.2）", () => {
  it("合図のあとに届いた確定の字も、1周まわしてから送る", () => {
    const t = setup("朝の");
    t.session.compositionStart();
    t.session.textUpdate({ start: 2, end: 2, text: "えき", selection: 4 });
    // Windows の日本語入力：合図（compositionend）が先に来る
    t.session.compositionEnd();
    // 確定ぶんの字が、合図のあとから届く
    t.session.textUpdate({ start: 2, end: 4, text: "駅", selection: 3 });
    t.tick();
    // 確定前の「朝のえき」は送らない。最後に届いた確定の字を送る
    expect(t.sent).not.toContain("朝のえき");
    expect(t.sent.at(-1)).toBe("朝の駅");
  });

  /**
   * 確定の合図から送るまでの1周のあいだ、打つ面の値はまだ確定前の本文である。そこで
   * 「打つ面の値に揃える」（遅れて届く確定の keydown・前の語の返事）が走っても、確定した語を
   * 古い本文へ戻さない
   */
  it("確定してから送るまでの間に打つ面の値へ揃えようとしても、確定した語は消えない", () => {
    const t = setup("朝の");
    t.session.compositionStart();
    t.session.textUpdate({ start: 2, end: 2, text: "駅", selection: 3 });
    t.session.compositionEnd();
    // 打つ面の値はまだ「朝の」（送る前）
    t.session.adopt("朝の");
    expect(t.session.state().text).toBe("朝の駅");
    t.tick();
    expect(t.sent).toEqual(["朝の駅"]);
  });

  it("送り終えたあとなら、欄の外の書き換え（打つ面の値）に揃える", () => {
    const t = setup("朝の");
    t.session.textUpdate({ start: 2, end: 2, text: "駅", selection: 3 });
    expect(t.sent).toEqual(["朝の駅"]);
    // 品書きの貼り付けなどが打つ面の値を変えて送った
    t.session.adopt("朝の駅前");
    expect(t.session.state().text).toBe("朝の駅前");
    // 送り済みの本文なので送り直さない
    expect(t.sent).toEqual(["朝の駅"]);
  });

  it("合図の時点の本文を送るのは1周あと（その間に字が来なくても送る）", () => {
    const t = setup("朝の");
    t.session.compositionStart();
    t.session.textUpdate({ start: 2, end: 2, text: "駅", selection: 3 });
    t.session.compositionEnd();
    expect(t.sent).toEqual([]);
    t.tick();
    expect(t.sent).toEqual(["朝の駅"]);
  });
});

describe("変換中の線（右に引くのは CSS。ここは線を付ける字を決める）", () => {
  it("変換中の字にだけ線のクラスを付ける", () => {
    const state: PaneState = {
      text: "朝のえき",
      selection: 4,
      composing: true,
      formats: [{ start: 2, end: 4, style: "Solid", thickness: "Thin" }],
    };
    expect(api.rlLineClassAt(state, 1)).toBe("");
    expect(api.rlLineClassAt(state, 2)).toBe("rl-comp");
    const html = api.rlRenderHtml(state, []);
    expect(html).toContain('<span data-i="2" data-n="1" class="rl-comp">え</span>');
    expect(html).toContain('<span data-i="0" data-n="1">朝</span>');
  });

  it("線の形（太さ・点線）と、線なしの区切りの重なり", () => {
    const state: PaneState = {
      text: "えき",
      selection: 2,
      composing: true,
      formats: [
        { start: 0, end: 2, style: "None", thickness: "None" },
        { start: 0, end: 2, style: "dotted", thickness: "thick" },
      ],
    };
    expect(api.rlLineClassAt(state, 0)).toBe("rl-comp rl-thick rl-dotted");
  });

  it("線と字の間は 2px（作者の選択 2026-12-06。4px では字から離れすぎて見えた）", () => {
    const html = buildManuscriptEditorHtml("nonce", "csp");
    const rule = /#rline \.rl-comp \{[^}]*\}/.exec(html)?.[0] ?? "";
    expect(rule, "#rline .rl-comp の規則が見つかりません").not.toBe("");
    expect(rule).toContain("text-underline-offset: 2px;");
  });

  it("確定したら線は付かない", () => {
    const t = setup("");
    t.session.compositionStart();
    t.session.textUpdate({ start: 0, end: 0, text: "えき", selection: 2 });
    t.session.formatUpdate([{ start: 0, end: 2, style: "solid", thickness: "thin" }]);
    expect(api.rlLineClassAt(t.session.state(), 0)).toBe("rl-comp");
    t.session.compositionEnd();
    expect(api.rlLineClassAt(t.session.state(), 0)).toBe("");
  });

  it("本文の字は HTML として読まない（< と & を逃がす）", () => {
    const html = api.rlRenderHtml({ text: "<b>&", selection: 0, composing: false, formats: [] }, []);
    expect(html).toContain("&lt;");
    expect(html).toContain("&amp;");
    expect(html).not.toContain("<b>");
  });

  it("サロゲートペアは1つの字として並べ、削除で半分に割らない", () => {
    const t = setup("a𠮷");
    const html = api.rlRenderHtml(t.session.state(), []);
    expect(html).toContain('data-i="1" data-n="2"');
    t.session.key("backspace");
    expect(t.session.state().text).toBe("a");
  });
});

describe("押した点からカーソル・見える所へ送る（モバイル版に倣う）", () => {
  // 縦書き：右の列（x 100〜120）に「あい」、左の列（x 70〜90）に「う」
  const chars = [
    { i: 0, n: 1, newline: false, left: 100, right: 120, top: 0, bottom: 20 },
    { i: 1, n: 1, newline: false, left: 100, right: 120, top: 20, bottom: 40 },
    { i: 2, n: 1, newline: true, left: 100, right: 120, top: 40, bottom: 60 },
    { i: 3, n: 1, newline: false, left: 70, right: 90, top: 0, bottom: 20 },
  ];
  it("字の上半分を押せばその字の前、どの字よりも下なら列の末（改行の前）", () => {
    expect(api.rlCaretFromPoint(chars, 110, 25, true)).toBe(1);
    expect(api.rlCaretFromPoint(chars, 110, 200, true)).toBe(2);
    // 列のあいだ（字の無い所）を押しても、いちばん近い列へ
    expect(api.rlCaretFromPoint(chars, 93, 5, true)).toBe(3);
  });

  it("カーソルが欄の外なら、欄を転がす量を返す（縦書きは左右）", () => {
    const pane = { left: 0, top: 0, right: 300, bottom: 400 };
    expect(api.rlRevealDelta({ left: 100, right: 120, top: 30, bottom: 32 }, pane, 24)).toEqual({ x: 0, y: 0 });
    // 左の端の外（縦書きで読み進んだ先）
    expect(api.rlRevealDelta({ left: -50, right: -30, top: 30, bottom: 32 }, pane, 24)).toEqual({ x: -74, y: 0 });
    // 下の端の外
    expect(api.rlRevealDelta({ left: 100, right: 120, top: 390, bottom: 410 }, pane, 24)).toEqual({ x: 0, y: 34 });
  });

  it("端に近いだけで見えているなら、動かさない（確定した瞬間にずれる。受付 T0094）", () => {
    const pane = { left: 0, top: 0, right: 300, bottom: 400 };
    for (const left of [0, 3, 23, 257, 276]) {
      expect(api.rlRevealDelta({ left, right: left + 24, top: 30, bottom: 32 }, pane, 24), String(left)).toEqual({ x: 0, y: 0 });
    }
  });

  it("partly なら、列の3分の1が見えていれば動かさず、それより隠れたら寄せる", () => {
    const pane = { left: 0, top: 0, right: 300, bottom: 400 };
    const at = (left: number, partly: boolean) => api.rlRevealDelta({ left, right: left + 24, top: 30, bottom: 30 }, pane, 24, partly).x;
    expect([at(-7, false), at(-7, true), at(-16, true), at(-17, true)]).toEqual([-31, 0, 0, -41]);
    expect([at(285, false), at(285, true), at(292, true), at(293, true)]).toEqual([33, 0, 0, 41]);
    expect(at(-500, true)).toBe(-524);
  });
});

describe("←→ で隣の列へ（縦書き。ほかの面と同じ動き。作者の答え 2026-12-05）", () => {
  const never = () => false;
  it("縦書きでは ← が次の列（左）、→ が前の列（右）。↑↓ は今までどおり1字ずつ", () => {
    expect(api.rlKeyKind({ key: "ArrowLeft" }, true, never)).toBe("nextLine");
    expect(api.rlKeyKind({ key: "ArrowRight" }, true, never)).toBe("prevLine");
    expect(api.rlKeyKind({ key: "ArrowUp" }, true, never)).toBe("back");
    expect(api.rlKeyKind({ key: "ArrowDown" }, true, never)).toBe("forward");
    // 横書きでは ↓ が次の行、↑ が前の行
    expect(api.rlKeyKind({ key: "ArrowDown" }, false, never)).toBe("nextLine");
    expect(api.rlKeyKind({ key: "ArrowUp" }, false, never)).toBe("prevLine");
    // Alt などと一緒の矢印は本体のキー割り当てへ通す（Ctrl は語ごと・段落ごと。rightImeLineKeys.test.ts）
    expect(api.rlKeyKind({ key: "ArrowLeft", altKey: true }, true, never)).toBeNull();
    expect(api.rlKeyKind({ key: "ArrowLeft", metaKey: true }, true, never)).toBeNull();
  });

  // 縦書き：右の列（x 100〜120）に「あいう＋改行」、まん中（x 70〜90）は空の列（改行だけ）、
  // 左の列（x 40〜60）に「えお」
  const chars = [
    { i: 0, n: 1, newline: false, left: 100, right: 120, top: 0, bottom: 20 },
    { i: 1, n: 1, newline: false, left: 100, right: 120, top: 20, bottom: 40 },
    { i: 2, n: 1, newline: false, left: 100, right: 120, top: 40, bottom: 60 },
    { i: 3, n: 1, newline: true, left: 100, right: 120, top: 60, bottom: 60 },
    { i: 4, n: 1, newline: true, left: 70, right: 90, top: 0, bottom: 0 },
    { i: 5, n: 1, newline: false, left: 40, right: 60, top: 0, bottom: 20 },
    { i: 6, n: 1, newline: false, left: 40, right: 60, top: 20, bottom: 40 },
  ];
  const caretAt = (x: number, top: number) => ({ left: x, right: x + 20, top, bottom: top + 18 });

  it("← で次の列の同じ高さへ。空の列にも止まる", () => {
    // 「い」の前（高さ20）から ← → 空の列
    const first = api.rlCaretAcross(chars, caretAt(100, 20), 7, true, 1, null);
    expect(first.to).toBe(4);
    // 空の列から、最初の高さ（20）を覚えたまま次の列へ →「お」の前
    expect(api.rlCaretAcross(chars, caretAt(70, 0), 7, true, 1, first.goal).to).toBe(6);
  });

  it("→ で前の列へ。列の末より下なら列の末（改行の前）", () => {
    expect(api.rlCaretAcross(chars, caretAt(40, 20), 7, true, -1, 20).to).toBe(4);
    expect(api.rlCaretAcross(chars, caretAt(70, 0), 7, true, -1, 200).to).toBe(3);
  });

  it("最初の列で → なら本文の頭、最後の列で ← なら本文の末（打つ面と同じ）", () => {
    expect(api.rlCaretAcross(chars, caretAt(100, 20), 7, true, -1, null).to).toBe(0);
    expect(api.rlCaretAcross(chars, caretAt(40, 20), 7, true, 1, null).to).toBe(7);
  });
});

describe("どの面を使うか（既定は今までの面）", () => {
  it("右を選び、縦書きで、EditContext があるときだけ右の入力欄", () => {
    expect(api.rlChoosePane("right", true, true)).toBe("rline");
  });

  it("既定（左）・値が無い・知らない値では、いつも今までの面", () => {
    expect(api.rlChoosePane("left", true, true)).toBe("default");
    expect(api.rlChoosePane(undefined, true, true)).toBe("default");
    expect(api.rlChoosePane("RIGHT!", true, true)).toBe("default");
  });

  it("右を選んでいても、横書きでは今までの面", () => {
    expect(api.rlChoosePane("right", false, true)).toBe("default");
  });

  it("EditContext が無い環境では今までの面に戻る（理由を出す印）", () => {
    expect(api.rlChoosePane("right", true, false)).toBe("unsupported");
  });
});

describe("設定資料の用語の色を置く字（2026-12-09 作者の報告：縦書きで色が全く付かない）", () => {
  const KINDS = ["character", "location", "ability", "organization"];

  it("欄の本文と、用語の位置を数えた本文が同じなら、頭の字と終わりの字の位置を返す", () => {
    const text = "朝、三門太志が来た。";
    expect(api.rlTermUnits(text, text, [{ start: 2, end: 6, kind: "character" }], KINDS)).toEqual([
      { kind: "character", first: 2, last: 5 },
    ]);
  });

  it("本文が違えば null（ずれた色を置かずに消す）。まだ用語が届いていない（null）ときも", () => {
    const spans = [{ start: 2, end: 6, kind: "character" }];
    expect(api.rlTermUnits("朝、三門太志が来た。", "朝、三門太志が来た", spans, KINDS)).toBeNull();
    expect(api.rlTermUnits("朝、三門太志が来た。", null, spans, KINDS)).toBeNull();
  });

  it("本文の末で終わる用語も、終わりの字（end の手前）で引く", () => {
    const text = "来たのは三門";
    expect(api.rlTermUnits(text, text, [{ start: 4, end: 6, kind: "character" }], KINDS)).toEqual([
      { kind: "character", first: 4, last: 5 },
    ]);
  });

  it("サロゲートペアで終わる用語は、ペアの頭（data-i）を終わりの字にする。ペアの途中から始まる位置は捨てる", () => {
    const text = "𠮷田が来た";
    // 「𠮷」は2単位（位置 0〜2）、「田」は位置 2
    expect(api.rlTermUnits(text, text, [{ start: 0, end: 2, kind: "character" }], KINDS)).toEqual([
      { kind: "character", first: 0, last: 0 },
    ]);
    expect(api.rlTermUnits(text, text, [{ start: 0, end: 3, kind: "location" }], KINDS)).toEqual([
      { kind: "location", first: 0, last: 2 },
    ]);
    expect(api.rlTermUnits(text, text, [{ start: 1, end: 3, kind: "character" }], KINDS)).toEqual([]);
  });

  it("知らない種類・本文の外・空の範囲・数でない位置は捨てる", () => {
    const text = "三門太志";
    expect(
      api.rlTermUnits(
        text,
        text,
        [
          { start: 0, end: 2, kind: "unknown" },
          { start: 2, end: 9, kind: "character" },
          { start: 2, end: 2, kind: "character" },
          { start: "0", end: 2, kind: "character" },
          { start: 0, end: 4, kind: "organization" },
        ],
        KINDS
      )
    ).toEqual([{ kind: "organization", first: 0, last: 3 }]);
  });

  it("改行をまたいでも位置は本文と1対1（ルビの記法も字のまま並べる）", () => {
    const text = "一行目\n{三門|みかど}太志";
    // 記法の字のまま描くので、用語の位置（本文で数えたもの）はそのまま data-i になる
    const at = text.indexOf("三門");
    expect(api.rlTermUnits(text, text, [{ start: at, end: at + 2, kind: "character" }], KINDS)).toEqual([
      { kind: "character", first: at, last: at + 1 },
    ]);
    // 描いた字の data-i と同じ位置か（rlRenderHtml の出力で確かめる）
    const html = api.rlRenderHtml({ text, selection: 0, composing: false, formats: [] }, []);
    expect(html).toContain('<span data-i="' + at + '" data-n="1">三</span>');
    expect(html).toContain('<span data-i="' + (at + 1) + '" data-n="1">門</span>');
  });
});

/*
  2026-12-12 作者の指摘「文字が切れてますね」（色の付いた字）。右の入力欄（縦書き・1字ずつ span）の
  上に Custom Highlight API で色を重ねると、Chromium が字の左側（隣の行の側）を縦に約2割削った。
  色は字の span のクラス（.mark-種類。打つ面の重ね敷きと同じ規則）で付ける。ここはその表を作る所
*/
describe("用語の色のクラスを付ける字（縦書きの1字の Highlight API で字が欠ける。2026-12-12）", () => {
  const KINDS = ["character", "location", "ability", "organization"];

  it("頭の字から終わりの字まで、間の字にも種類のクラスを付ける。用語でない字には付けない", () => {
    const text = "朝、三門太志が駅に来た。";
    const units = api.rlTermUnits(
      text,
      text,
      [
        { start: 2, end: 6, kind: "character" },
        { start: 7, end: 8, kind: "location" },
      ],
      KINDS
    );
    expect(api.rlTermClassMap(text, units)).toEqual({
      2: "mark-character",
      3: "mark-character",
      4: "mark-character",
      5: "mark-character",
      7: "mark-location",
    });
  });

  it("照合が違う（units が null）なら、どの字にも付けない", () => {
    const spans = [{ start: 2, end: 6, kind: "character" }];
    const units = api.rlTermUnits("朝、三門太志が来た。", "朝、三門太志が来た", spans, KINDS);
    expect(units).toBeNull();
    expect(api.rlTermClassMap("朝、三門太志が来た。", units)).toEqual({});
  });

  it("変換中に本文が先へ進んだら付けない（線は currentColor なので、残すと線まで用語の色になる）", () => {
    const t = setup("三門が来た");
    const terms = [{ start: 0, end: 2, kind: "character" }];
    t.session.moveCaret(5);
    t.session.compositionStart();
    t.session.textUpdate({ start: 5, end: 5, text: "えき", selection: 7 });
    t.session.formatUpdate([{ start: 5, end: 7, style: "solid", thickness: "thin" }]);
    const state = t.session.state();
    expect(api.rlTermClassMap(state.text, api.rlTermUnits(state.text, "三門が来た", terms, KINDS))).toEqual({});
  });

  it("サロゲートペアは頭の位置（data-i）にだけ付け、改行の字には付けない", () => {
    const text = "𠮷田\n来た";
    // 「𠮷」は2単位（位置 0〜2）、「田」は位置 2、改行は位置 3
    expect(api.rlTermClassMap(text, [{ kind: "character", first: 0, last: 3 }])).toEqual({
      0: "mark-character",
      2: "mark-character",
    });
  });

  it("描いた字の data-i と表の鍵が同じ位置を指す（rlRenderHtml の出力で確かめる）", () => {
    const text = "一行目\n三門太志";
    const at = text.indexOf("三門太志");
    const map = api.rlTermClassMap(text, api.rlTermUnits(text, text, [{ start: at, end: at + 4, kind: "character" }], KINDS));
    const html = api.rlRenderHtml({ text, selection: 0, composing: false, formats: [] }, []);
    for (const key of Object.keys(map)) expect(html).toContain('<span data-i="' + key + '" ');
    expect(Object.keys(map)).toHaveLength(4);
  });
});

/*
  2026-12-12 夜 作者の報告「右クリックで資料が開かない」（設定「変換中の線」＝右）。右の入力欄では
  用語の色は付くのに、右クリックの品書きの先頭に「設定資料を見る」が出なかった。品書きの用語を
  引く道が、打つ面（textarea のカーソル）と組んで書く面（隠れた #compose の座標）にしか無かったため。
  右の入力欄の字は data-i（本文の位置）を持つので、押した字の位置から引く。ここはその決め方
*/
describe("右の入力欄で押した字の用語（右クリックで設定資料が出ない。2026-12-12 夜）", () => {
  const text = "朝、三門太志が駅に来た。";
  const spans = [
    { id: "char_001", start: 2, end: 6, kind: "character", name: "三門太志" },
    { id: "loc_001", start: 7, end: 8, kind: "location", name: "駅" },
  ];

  it("名前の頭・間・終わりの字のどれを押しても、その用語を引く", () => {
    for (const at of [2, 3, 4, 5]) expect(api.rlTermAt(text, text, spans, at)?.id).toBe("char_001");
    expect(api.rlTermAt(text, text, spans, 7)?.id).toBe("loc_001");
  });

  it("用語でない字・用語の直後の字では引かない（端は含めない。隣の資料が開くと分かりにくい）", () => {
    expect(api.rlTermAt(text, text, spans, 1)).toBeNull();
    expect(api.rlTermAt(text, text, spans, 6)).toBeNull();
    expect(api.rlTermAt(text, text, spans, 8)).toBeNull();
  });

  it("押した所が字でない（位置が無い）なら引かない", () => {
    expect(api.rlTermAt(text, text, spans, null)).toBeNull();
  });

  it("欄の本文と用語の位置を数えた本文が違えば引かない（打った直後に別人の資料を開かない）", () => {
    // 頭に1字打ったあと、用語の位置はまだ前の本文のもの。位置 2 は「、」から「朝」へずれている
    const typed = "あ" + text;
    expect(api.rlTermAt(typed, text, spans, 3)).toBeNull();
    expect(api.rlTermAt(text, null, spans, 3)).toBeNull();
  });

  it("重なった用語は先に来たほうを引く（色の付け方 rlTermClassMap と同じ）", () => {
    const overlapping = [
      { id: "a", start: 2, end: 6, kind: "character" },
      { id: "b", start: 2, end: 4, kind: "character" },
    ];
    expect(api.rlTermAt(text, text, overlapping, 3)?.id).toBe("a");
  });

  it("サロゲートペアの字は頭の位置（data-i）で引ける", () => {
    const pair = "𠮷田が来た";
    // 「𠮷」は2単位（位置 0〜2）、「田」は位置 2
    const names = [{ id: "c", start: 0, end: 3, kind: "character" }];
    expect(api.rlTermAt(pair, pair, names, 0)?.id).toBe("c");
    expect(api.rlTermAt(pair, pair, names, 2)?.id).toBe("c");
    expect(api.rlTermAt(pair, pair, names, 3)).toBeNull();
  });
});
