/**
 * 右の入力欄（変換中の線が右の面）の、語ごと・段落ごとのキーと、字の描き方（設計書6.25.2 の
 * 「右の面と、ほかの面の違い」で「残り」だった物）。
 *
 * 語の切れ目は、左の面（Chromium の textarea。縦書き）で1か所ずつ押して読んだ行き先と突き合わせる
 * ——同じ原稿で、面を替えるとカーソルの止まる所が違う、を作らないため。
 */
import { describe, expect, it } from "vitest";
import { RIGHT_IME_LINE_SOURCE } from "../../../src/core/rightImeLineScript";

interface State {
  text: string;
  selection: number;
  composing: boolean;
  formats: Array<{ start: number; end: number; style: string; thickness: string }>;
}
interface Session {
  state(): State;
  key(kind: string): boolean;
  moveCaret(to: number): void;
}
interface Api {
  rlWordForward(text: string, at: number): number;
  rlWordBack(text: string, at: number): number;
  rlParagraphStep(text: string, at: number, step: number): number;
  rlKeyKind(event: Record<string, unknown>, vertical: boolean, isImeEnter: () => boolean, mac?: boolean): string | null;
  rlIsMoveKind(kind: string): boolean;
  rlCreateSession(text: string, hooks: Record<string, unknown>): Session;
  rlRenderHtml(
    state: State,
    runs: Array<{ start: number; end: number }>,
    memos?: Array<{ start: number; end: number; head?: string }>
  ): string;
}

const api = new Function(
  `${RIGHT_IME_LINE_SOURCE}
  return { rlWordForward, rlWordBack, rlParagraphStep, rlKeyKind, rlIsMoveKind, rlCreateSession, rlRenderHtml };`
)() as Api;

const FAMILY = [0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467].map((c) => String.fromCodePoint(c)).join("");
const TEXT =
  "私は駅へ行った。「はい」と、言う——……。  Hello, world 12:30だ\n\n　次の\u{20BB7}野家" +
  FAMILY +
  "と か\u3099！？｜漢字《かんじ》\n// メモ 確認";

/** 縦書きの textarea に TEXT を入れ、その位置で Ctrl+Backspace を押して読んだカーソルの行き先（2026-12-26、Edge） */
const BACK =
  "0>0 1>0 2>1 3>2 4>3 5>4 6>5 7>6 8>7 9>7 10>9 11>9 12>11 13>12 14>13 15>14 16>14 17>16 18>16 19>16 20>16 21>16 22>16 " +
  "23>16 24>23 25>23 28>23 29>28 30>28 31>30 35>30 36>30 37>36 38>36 39>38 41>39 42>41 43>42 44>43 45>44 46>45 47>46 49>47 " +
  "50>49 51>49 59>51 60>59 61>59 62>61";
/** 同じく Ctrl+Delete で消えた終わりの位置 */
const FORWARD =
  "0>1 1>2 6>7 7>9 8>9 9>11 10>11 11>12 12>13 13>14 14>16 15>16 16>23 17>23 18>23 19>23 20>23 21>23 22>23 23>28 24>28 28>30 " +
  "29>30 30>36 31>36 35>36 36>38 37>38 38>39 39>41 41>42 42>43 43>45 44>45 45>46 46>47 47>49 49>51 50>51 51>59 59>61 60>61";

const pairs = (table: string): Array<[number, number]> =>
  table.split(" ").map((entry) => entry.split(">").map(Number) as [number, number]);

function session(text: string, at: number) {
  const told: Array<[number, number, string, number]> = [];
  const sent: string[] = [];
  const s = api.rlCreateSession(text, {
    commit: (next: string) => sent.push(next),
    isOwnEcho: () => false,
    forgetSent() {},
    setEditBase() {},
    current: () => text,
    defer: (fn: () => void) => fn(),
    tellContext: (start: number, end: number, inserted: string, selection: number) =>
      told.push([start, end, inserted, selection]),
    render() {},
    tcyRuns: () => [],
  });
  s.moveCaret(at);
  told.length = 0;
  return { s, told, sent };
}

describe("語ごとの移動・削除（左の面と同じ所で止まる）", () => {
  it("前の語の頭へ", () => {
    for (const [at, to] of pairs(BACK)) expect([at, api.rlWordBack(TEXT, at)]).toEqual([at, to]);
  });

  it("段落の頭が字下げと記号だけなら、字下げのうしろで止まる（字下げを一緒に消さない）", () => {
    expect(api.rlWordBack("前\n　……彼女は", 5)).toBe(3);
    expect(api.rlWordBack("前\n　", 3)).toBe(2);
    expect(api.rlWordBack("……彼女", 2)).toBe(0);
  });

  it("次の語の頭か、語の終わりへ", () => {
    for (const [at, to] of pairs(FORWARD)) expect([at, api.rlWordForward(TEXT, at)]).toEqual([at, to]);
  });

  it("本文のどこから押しても、必ず進み、字（サロゲートの対・結合文字・つないだ絵文字）を割らない", () => {
    const text = TEXT + "\n" + "か\u3099き\u3099" + FAMILY + "\u{20BB7}\u{20BB7}\n\n";
    const heads = new Set([text.length]);
    for (const part of new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(text)) heads.add(part.index);
    for (let at = 0; at <= text.length; at++) {
      const next = api.rlWordForward(text, at);
      const back = api.rlWordBack(text, at);
      expect(at === text.length ? next === at : next > at).toBe(true);
      expect(at === 0 ? back === 0 : back < at).toBe(true);
      expect(heads.has(next), `${at} → ${next}`).toBe(true);
      expect(heads.has(back), `${at} → ${back}`).toBe(true);
    }
  });

  it("消すキー：境目までだけを消し、残りの字・ルビや付箋の記法は1字も変えない", () => {
    for (const text of [TEXT, "｜漢字《かんじ》と{駅|えき}\n// TODO 直す\n《《傍点》》", "あ\u{20BB7}\n"]) {
      for (let at = 0; at <= text.length; at++) {
        const back = session(text, at);
        back.s.key("wordBackspace");
        const from = api.rlWordBack(text, at);
        expect(back.s.state().text).toBe(text.slice(0, from) + text.slice(at));
        expect(back.s.state().selection).toBe(from);
        expect(back.sent).toEqual(at === 0 ? [] : [text.slice(0, from) + text.slice(at)]);
        const forward = session(text, at);
        forward.s.key("wordDelete");
        const to = api.rlWordForward(text, at);
        expect(forward.s.state().text).toBe(text.slice(0, at) + text.slice(to));
        expect(forward.s.state().selection).toBe(at);
        // 日本語入力の側の本文も、同じ範囲だけを書き換える
        if (to > at) expect(forward.told).toEqual([[at, to, "", at]]);
      }
    }
  });

  it("段落ごと（左の面の Ctrl+←→）：隣の段落の同じ字数の所へ。短ければその段落の末、無ければ話の端", () => {
    const text = "一行目の字。\n二行目の字。\n\n四行目です\n五行目";
    const next = (at: number) => api.rlParagraphStep(text, at, 1);
    const back = (at: number) => api.rlParagraphStep(text, at, -1);
    expect([0, 3, 6, 9, 14, 17, 20].map(next)).toEqual([7, 10, 13, 14, 15, 23, 24]);
    expect([3, 7, 9, 14, 17, 20, 22].map(back)).toEqual([0, 0, 2, 7, 14, 14, 16]);
  });

  it("キーの割り当て：Windows は Ctrl、Mac は Option。ほかの修飾が混ざれば受けない", () => {
    const kind = (key: string, mods: Record<string, unknown>, mac = false) =>
      api.rlKeyKind({ key, ...mods }, true, () => false, mac);
    const ctrl = { ctrlKey: true };
    expect(["ArrowUp", "ArrowDown", "ArrowRight", "ArrowLeft", "Backspace", "Delete"].map((key) => kind(key, ctrl))).toEqual([
      "wordBack",
      "wordForward",
      "prevParagraph",
      "nextParagraph",
      "wordBackspace",
      "wordDelete",
    ]);
    // Mac の Option+↑↓ は前の話・次の話なので、縦書きの語ごとの移動だけ Control も一緒に押す（D0108）
    const both = { ctrlKey: true, altKey: true };
    expect(["ArrowUp", "ArrowDown"].map((key) => kind(key, both, true))).toEqual(["wordBack", "wordForward"]);
    expect(["ArrowUp", "ArrowDown"].map((key) => kind(key, { altKey: true }, true))).toEqual([null, null]);
    expect(["ArrowRight", "ArrowLeft", "Backspace", "Delete"].map((key) => kind(key, { altKey: true }, true))).toEqual([
      "prevParagraph",
      "nextParagraph",
      "wordBackspace",
      "wordDelete",
    ]);
    expect(["ArrowLeft", "Backspace", "Delete"].map((key) => kind(key, both, true))).toEqual([null, null, null]);
    expect(kind("ArrowUp", { ...both, metaKey: true }, true)).toBeNull();
    expect(kind("ArrowUp", both)).toBeNull();
    // Mac の Control・Command、Windows の Alt・AltGr（Ctrl+Alt）・Shift と一緒の消すキーは受けない
    expect(kind("Backspace", ctrl, true)).toBeNull();
    expect(kind("Backspace", { metaKey: true }, true)).toBeNull();
    expect(kind("ArrowUp", { altKey: true })).toBeNull();
    expect(kind("Delete", { ctrlKey: true, altKey: true })).toBeNull();
    expect(kind("Delete", { ctrlKey: true, shiftKey: true })).toBeNull();
    // ほかのキー・変換中は今までどおり
    expect(kind("z", ctrl)).toBeNull();
    expect(kind("Enter", ctrl)).toBeNull();
    expect(kind("Backspace", { ctrlKey: true, isComposing: true })).toBeNull();
    // 校閲中に通すのは移動だけ
    expect(["wordBack", "wordForward", "prevParagraph", "nextParagraph"].every(api.rlIsMoveKind)).toBe(true);
    expect(["wordBackspace", "wordDelete"].some(api.rlIsMoveKind)).toBe(false);
  });

  it("Mac の ⌘＋矢印は、縦書きでも横書きでも、↑↓ が話の端、←→ が行の端（左の面と同じ）", () => {
    const keys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
    for (const vertical of [true, false]) {
      const kinds = (mods: Record<string, unknown>, mac: boolean) =>
        keys.map((key) => api.rlKeyKind({ key, ...mods }, vertical, () => false, mac));
      expect(kinds({ metaKey: true }, true)).toEqual(["textStart", "textEnd", "lineStart", "lineEnd"]);
      expect(kinds({ metaKey: true, shiftKey: true }, true)).toEqual(["textStart", "textEnd", "lineStart", "lineEnd"]);
      // ほかの修飾が混ざるもの・Windows キーは受けない
      expect(kinds({ metaKey: true, altKey: true }, true)).toEqual([null, null, null, null]);
      expect(kinds({ metaKey: true, ctrlKey: true }, true)).toEqual([null, null, null, null]);
      expect(kinds({ metaKey: true }, false)).toEqual([null, null, null, null]);
    }
  });
});

describe("字の描き方", () => {
  const state = (text: string, selection: number, extra: Partial<State> = {}): State => ({
    text,
    selection,
    composing: false,
    formats: [],
    ...extra,
  });
  const char = (html: string, i: number) => new RegExp(`<span data-i="${i}"[^>]*>`).exec(html)?.[0] ?? "";

  it("カーソルの印は、次の字と離れない入れ物に入れる（離れると、折り返した列の頭で前の列の末に出る）", () => {
    expect(api.rlRenderHtml(state("あい", 1), [])).toBe(
      '<span data-i="0" data-n="1">あ</span>' +
        '<span class="rl-stick"><span class="rl-caret" aria-hidden="true"></span><span data-i="1" data-n="1">い</span></span>'
    );
    // 縦中横は、まとまりごと同じ入れ物に入る
    expect(api.rlRenderHtml(state("12", 0), [{ start: 0, end: 2 }])).toMatch(/^<span class="rl-stick">.*>12<\/span><\/span>$/);
  });

  it("改行の前と本文の末では、印に幅の無い字を入れる（空の列の高さを保つ）", () => {
    for (const [text, at] of [["あ\n", 1], ["あ\n", 2], ["", 0]] as Array<[string, number]>) {
      const html = api.rlRenderHtml(state(text, at), []);
      expect(html).toContain('<span class="rl-caret" aria-hidden="true">&#8203;</span>');
      expect(html).not.toContain("rl-stick");
    }
  });

  it("空白の前では空の印だけを置く（入れ物に入れると、カーソルを動かすだけで折り返しが変わる）", () => {
    for (const text of ["あ い", "あ\tい", "あ\u3000い"]) {
      const before = api.rlRenderHtml(state(text, 1), []);
      expect(before).toContain('<span class="rl-caret" aria-hidden="true"></span>');
      expect(before).not.toContain("rl-stick");
      // 空白のうしろは、次の字と離れない箱にする
      expect(api.rlRenderHtml(state(text, 2), [])).toContain('<span class="rl-stick"><span class="rl-caret" data-box=""');
    }
  });

  it("どこにカーソルがあっても、字は本文のとおりに1度ずつ並ぶ", () => {
    const text = "あ\u{20BB7}……――\n// メモ <a> &\t";
    for (let at = 0; at <= text.length; at++) {
      if (at === 2) continue; // サロゲートの対の間には置かれない
      const html = api.rlRenderHtml(state(text, at), [], [{ start: 8, end: 14, head: "memo-todo" }]);
      const shown = html
        .replace(/&#8203;/g, "")
        .replace(/<[^>]*>/g, "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
      expect(shown).toBe(text);
    }
  });

  it("三点リーダとダッシュに、書体を替える印を付ける。変換中の線とも一緒に付く", () => {
    const html = api.rlRenderHtml(state("…\u2015\u2014あ", 4), []);
    for (const i of [0, 2]) expect(char(html, i)).toContain('class="rl-mark"');
    // 和文のダッシュだけは、1字ずつの箱で切れない書体を当てる印も
    expect(char(html, 1)).toContain('class="rl-mark rl-bar"');
    expect(char(html, 3)).not.toContain("class");
    const typing = api.rlRenderHtml(
      state("…あ", 1, { composing: true, formats: [{ start: 0, end: 1, style: "solid", thickness: "thin" }] }),
      []
    );
    expect(char(typing, 0)).toContain('class="rl-comp rl-mark"');
  });

  it("付箋の行の頭の字にだけ、タグの色の印を付ける", () => {
    const html = api.rlRenderHtml(state("前\n// TODO 直す", 0), [], [{ start: 2, end: 12, head: "memo-todo" }]);
    expect(char(html, 2)).toContain('class="rl-memo rl-memo-head memo-todo"');
    expect(char(html, 3)).toContain('class="rl-memo"');
    expect(char(html, 0)).not.toContain("rl-memo");
  });
});
