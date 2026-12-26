/**
 * 右傍線の入力欄の縦中横（`core/rightImeLineScript.ts`。設計書6.25.2）。
 *
 * 縦中横のまとまり（半角の1〜2字）は1つの箱になるので、カーソルの位置・削除・変換の位置と
 * 本文の字の位置がずれると、別の字を消す・別の所へ入る。**カーソルの位置 × 操作 × 字の並び** を総当たりにし、
 * 本文だけの単純な模型（文字列とカーソルの数だけを持つ。この下の Model）と突き合わせて、違いの数を数える。
 *
 * - 日本語入力の知らせの位置は、欄の状態からではなく**伝えられた EditContext の写し**から作る。
 *   欄がカーソルの移動を伝え忘れると、次の字が別の所へ入る——本物と同じ壊れ方をさせるため
 * - 押す所と列の移動の箱は、**描いた HTML から**組む（1つの span が1つの箱）
 * - 縦中横にする並びは、製品の規則（`core/tateChuYoko.ts`）をそのまま使う。規則そのものは
 *   `tateChuYoko.test.ts` が見る
 */
import { describe, expect, it } from "vitest";
import { RIGHT_IME_LINE_SOURCE } from "../../../src/core/rightImeLineScript";
import { tcyRuns } from "../../../src/core/tateChuYoko";

interface Format {
  start: number;
  end: number;
  style: string;
  thickness: string;
}
interface PaneState {
  text: string;
  selection: number;
  composing: boolean;
  formats: Format[];
}
interface Box {
  i: number;
  n: number;
  newline: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Session {
  state(): PaneState;
  textUpdate(update: { start: number; end: number; text: string; selection: number }): void;
  formatUpdate(formats: Format[]): void;
  compositionStart(): void;
  compositionEnd(): void;
  key(kind: string): boolean;
  insert(text: string): void;
  moveCaret(to: number, dir?: number): void;
  incoming(text: string, undoCaret?: number): string;
}
interface Api {
  rlCreateSession(text: string, hooks: Record<string, unknown>): Session;
  rlRenderHtml(state: PaneState, runs: Array<{ start: number; end: number }>): string;
  rlKeyKind(event: { key: string }, vertical: boolean, isImeEnter: () => boolean): string | null;
  rlCaretFromPoint(chars: Box[], x: number, y: number, vertical: boolean): number | undefined;
  rlCaretAcross(
    chars: Box[],
    caret: { left: number; top: number; right: number; bottom: number },
    length: number,
    vertical: boolean,
    step: number,
    goal: number | null
  ): { to: number; goal: number };
}
const api = new Function(
  RIGHT_IME_LINE_SOURCE +
    "\nreturn { rlCreateSession, rlRenderHtml, rlKeyKind, rlCaretFromPoint, rlCaretAcross };"
)() as Api;

/* ── 描いた HTML を読む ── */

interface Unit {
  i: number;
  n: number;
  tcy: boolean;
  text: string;
}
/** 描いた字の並びと、カーソルの印のある位置（印の前までに並んだ字の数） */
function readHtml(html: string): { units: Unit[]; carets: number[] } {
  const units: Unit[] = [];
  const carets: number[] = [];
  let length = 0;
  const pattern =
    /<span class="rl-caret"(?: data-box="")? aria-hidden="true">(?:&#8203;)?<\/span>|<span data-i="(\d+)" data-n="(\d+)"(?: class="([^"]*)")?>([^<]*)<\/span>/g;
  // カーソルの印と次の字の入れ物（間で折り返させないためのもの）は、並びを読むうえでは無いのと同じ
  const flat = html.replace(/<span class="rl-stick">(<span class="rl-caret"[^>]*>[^<]*<\/span><span data-i[^>]*>[^<]*<\/span>)<\/span>/g, "$1");
  let rest = flat;
  for (const m of flat.matchAll(pattern)) {
    rest = rest.replace(m[0], "");
    if (m[1] === undefined) {
      carets.push(length);
      continue;
    }
    const text = m[4].replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&");
    units.push({ i: Number(m[1]), n: Number(m[2]), tcy: (m[3] ?? "").split(" ").includes("tcy"), text });
    length += text.length;
  }
  if (rest !== "") throw new Error(`読めない HTML が残った：${rest}`);
  return { units, carets };
}

const EM = 16;
/** 縦書きに並べた箱。改行で次の列（左）へ。1つの span が1つの箱 */
function layout(units: Unit[], selection: number) {
  const boxes: Box[] = [];
  let column = 0;
  let row = 0;
  const box = (c: number, r: number) => ({
    left: 1000 - c * 30,
    right: 1000 - c * 30 + EM,
    top: r * EM,
    bottom: (r + 1) * EM,
  });
  let caret = box(0, 0);
  for (const unit of units) {
    if (unit.i === selection) caret = box(column, row);
    const newline = unit.text === "\n";
    boxes.push({ i: unit.i, n: unit.n, newline, ...box(column, row) });
    if (newline) {
      column += 1;
      row = 0;
    } else row += 1;
  }
  const last = units[units.length - 1];
  if (!last || last.i + last.n === selection) caret = box(column, row);
  return { boxes, caret };
}

/* ── 本文だけの単純な模型 ── */

interface Model {
  text: string;
  caret: number;
}
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
const before = (m: Model) => (m.caret >= 2 && isLow(m.text.charCodeAt(m.caret - 1)) ? 2 : Math.min(1, m.caret));
const after = (m: Model) =>
  m.caret >= m.text.length ? 0 : isLow(m.text.charCodeAt(m.caret + 1)) ? 2 : 1;
const put = (m: Model, inserted: string): Model => ({
  text: m.text.slice(0, m.caret) + inserted + m.text.slice(m.caret),
  caret: m.caret + inserted.length,
});
/** まとまりの中（端は含めない）か */
const runAround = (text: string, at: number) => tcyRuns(text).find((r) => at > r.start && at < r.end);
/** 作者の目に見える字の並び（立っているまとまりは1つ）。行ごと */
function visualLines(m: Model): number[][] {
  const lines: number[][] = [[]];
  let i = 0;
  while (i < m.text.length) {
    const run = tcyRuns(m.text).find((r) => r.start === i && !(m.caret > r.start && m.caret < r.end));
    lines[lines.length - 1].push(i);
    if (m.text[i] === "\n") lines.push([]);
    i += run ? run.end - run.start : isLow(m.text.charCodeAt(i + 1)) ? 2 : 1;
  }
  return lines;
}
/** 押した所・列の移動の行き先。まとまりの中（いま割れて描かれている間）なら近い端、同じなら頭 */
const snapNear = (text: string, at: number) => runAround(text, at)?.start ?? at;

function modelAcross(m: Model, step: 1 | -1): Model {
  const lines = visualLines(m);
  // カーソルのある行と、その行の何字目か
  const starts = lines.map((_, k) => (k === 0 ? 0 : lines[k - 1][lines[k - 1].length - 1] + 1));
  let line = 0;
  while (line + 1 < lines.length && starts[line + 1] <= m.caret) line += 1;
  const row = lines[line].filter((i) => i < m.caret).length;
  const next = line + step;
  if (next < 0) return { ...m, caret: 0 };
  // 終わりの改行のあとの空の列には字の箱が無い。行き先は本文の末で、どちらでも同じ
  if (next >= lines.length || lines[next].length === 0) return { ...m, caret: m.text.length };
  const stops = lines[next];
  if (row < stops.length) return { ...m, caret: snapNear(m.text, stops[row]) };
  const last = stops[stops.length - 1];
  return { ...m, caret: m.text[last] === "\n" ? last : m.text.length };
}

/* ── 欄を動かす台 ── */

interface Counts {
  通り: number;
  字が違う: number;
  カーソルが違う: number;
  EditContextと違う: number;
  送った本文が違う: number;
  描いた字が違う: number;
  立て方が違う: number;
  変換中に位置を書き換えた: number;
}
const zero = (): Counts => ({
  通り: 0,
  字が違う: 0,
  カーソルが違う: 0,
  EditContextと違う: 0,
  送った本文が違う: 0,
  描いた字が違う: 0,
  立て方が違う: 0,
  変換中に位置を書き換えた: 0,
});

class Bench {
  /** 伝えられた EditContext の写し。日本語入力はこれだけを見て字を入れる */
  context: { text: string; selection: number };
  sent: string;
  session: Session;
  tellsWhileComposing = 0;
  html = "";
  private deferred: Array<() => void> = [];

  constructor(text: string, at: number) {
    this.context = { text, selection: text.length };
    this.sent = text;
    this.session = api.rlCreateSession(text, {
      commit: (next: string) => {
        this.sent = next;
      },
      isOwnEcho: () => false,
      forgetSent: () => undefined,
      setEditBase: () => undefined,
      current: () => this.sent,
      defer: (fn: () => void) => this.deferred.push(fn),
      tellContext: (start: number, end: number, inserted: string, selection: number) => {
        if (this.session.state().composing) this.tellsWhileComposing += 1;
        const t = this.context.text;
        this.context = { text: t.slice(0, start) + inserted + t.slice(end), selection };
      },
      render: () => this.draw(),
      tcyRuns,
    });
    this.session.moveCaret(at);
  }
  draw() {
    const state = this.session.state();
    this.html = api.rlRenderHtml(state, tcyRuns(state.text));
  }
  /** 日本語入力が字を入れる（位置は EditContext の写しから） */
  update(start: number, end: number, text: string, caret = start + text.length) {
    const t = this.context.text;
    this.context = { text: t.slice(0, start) + text + t.slice(end), selection: caret };
    this.session.textUpdate({ start, end, text, selection: caret });
  }
  type(text: string) {
    this.update(this.context.selection, this.context.selection, text);
  }
  /** 変換：途中の字を順に見せ、最後の字で確定する */
  ime(steps: Array<{ text: string; caret?: number; clauses?: number[] }>, check: () => void) {
    const start = this.context.selection;
    let length = 0;
    this.session.compositionStart();
    for (const step of steps) {
      this.update(start, start + length, step.text, start + (step.caret ?? step.text.length));
      length = step.text.length;
      let from = start;
      const formats = (step.clauses ?? [length]).map((n, k) => {
        const f = { start: from, end: from + n, style: "Solid", thickness: k === 0 ? "Thick" : "Thin" };
        from += n;
        return f;
      });
      this.session.formatUpdate(formats);
      check();
    }
    this.session.compositionEnd();
    for (const fn of this.deferred.splice(0)) fn();
  }
  key(name: string) {
    const kind = api.rlKeyKind({ key: name }, true, () => false);
    if (kind === null) return;
    if (kind === "nextLine" || kind === "prevLine") {
      const { boxes, caret } = layout(readHtml(this.html).units, this.session.state().selection);
      const length = this.session.state().text.length;
      this.session.moveCaret(api.rlCaretAcross(boxes, caret, length, true, kind === "nextLine" ? 1 : -1, null).to);
      return;
    }
    this.session.key(kind);
  }
  /** 描いた n 番目の字の、上の半分・下の半分を押す */
  click(index: number, lower: boolean) {
    const { boxes } = layout(readHtml(this.html).units, this.session.state().selection);
    const box = boxes[index];
    const to = api.rlCaretFromPoint(boxes, box.left + EM / 2, box.top + (lower ? EM - 2 : 2), true);
    if (to !== undefined) this.session.moveCaret(to);
  }
}

/* ── 操作：欄の側と模型の側 ── */

interface Op {
  name: string;
  pane(bench: Bench, check: () => void): void;
  model(m: Model): Model;
}
const typeOp = (text: string): Op => ({
  name: `打つ「${text}」`,
  pane: (b) => b.type(text),
  model: (m) => put(m, text),
});
const imeOp = (name: string, steps: Array<{ text: string; caret?: number; clauses?: number[] }>): Op => ({
  name: `変換${name}`,
  pane: (b, check) => b.ime(steps, check),
  model: (m) => put(m, steps[steps.length - 1].text),
});
const OPS: Op[] = [
  ...["あ", "1", "A", "!", "。", "𠮷"].map(typeOp),
  imeOp("か→書く", [{ text: "か" }, { text: "かく" }, { text: "書く" }]),
  imeOp("１→1", [{ text: "１" }, { text: "1" }]),
  imeOp("じゅうに→12", [{ text: "じゅうに" }, { text: "12", caret: 0 }, { text: "12" }]),
  imeOp("文節の分かれた1と2", [{ text: "12", clauses: [1, 1] }, { text: "12", caret: 1, clauses: [1, 1] }, { text: "12" }]),
  imeOp("取り消し", [{ text: "1" }, { text: "12" }, { text: "" }]),
  {
    name: "Backspace",
    pane: (b) => b.key("Backspace"),
    model: (m) => ({ text: m.text.slice(0, m.caret - before(m)) + m.text.slice(m.caret), caret: m.caret - before(m) }),
  },
  {
    name: "Delete",
    pane: (b) => b.key("Delete"),
    model: (m) => ({ text: m.text.slice(0, m.caret) + m.text.slice(m.caret + after(m)), caret: m.caret }),
  },
  { name: "Enter", pane: (b) => b.key("Enter"), model: (m) => put(m, "\n") },
  { name: "貼り付け「12」", pane: (b) => b.session.insert("12"), model: (m) => put(m, "12") },
  {
    name: "↑",
    pane: (b) => b.key("ArrowUp"),
    model: (m) => {
      const to = m.caret - before(m);
      return { ...m, caret: runAround(m.text, to)?.start ?? to };
    },
  },
  {
    name: "↓",
    pane: (b) => b.key("ArrowDown"),
    model: (m) => {
      const to = m.caret + after(m);
      return { ...m, caret: runAround(m.text, to)?.end ?? to };
    },
  },
  { name: "←", pane: (b) => b.key("ArrowLeft"), model: (m) => modelAcross(m, 1) },
  { name: "→", pane: (b) => b.key("ArrowRight"), model: (m) => modelAcross(m, -1) },
  // この欄は Home・End を受けない（前から）。押しても本文もカーソルも変わらないことだけを見る
  { name: "Home", pane: (b) => b.key("Home"), model: (m) => m },
  { name: "End", pane: (b) => b.key("End"), model: (m) => m },
];
/** 見えている字を1つずつ、上の半分と下の半分で押す */
function clickOps(m: Model): Op[] {
  const heads = visualLines(m).flat();
  return heads.flatMap((head, index) =>
    [false, true].map((lower) => ({
      name: `${index}番目の字の${lower ? "下" : "上"}を押す`,
      pane: (b: Bench) => b.click(index, lower),
      model: (now: Model) => {
        if (!lower || now.text[head] === "\n") return { ...now, caret: snapNear(now.text, head) };
        const end = heads[index + 1] ?? now.text.length;
        return { ...now, caret: snapNear(now.text, end) };
      },
    }))
  );
}

const TEXTS = [
  // 半角1〜4字：行の中・行頭・行末・それだけ
  ...["D", "D3", "123", "1234"].flatMap((s) => [`第${s}話`, `${s}話`, `第${s}`, s, `朝\n${s}\n夜`]),
  // まとまりが続く（空白・全角・改行を挟む）
  "1 2", "12 34", "12あ34", "12\n34", "D３", "Dチューバー", "３D",
  // 句読点・括弧の隣
  "「12」", "12。", "、12、", "え!?」", "……12――",
  // 立てない並び（記号でつながる）
  "A-1", "12:30", "No.1",
  // 絵文字・結合文字・サロゲートペア
  "𠮷12𠮷", "😀1😀", "1\uFE0F\u20E3話", "e\u0301話", "か\u309912", "👨\u200D👩12",
  // 記法の字・HTML の字
  "｜12《じゅうに》", "<1>&2", "",
];

/** 今の欄と模型を突き合わせて数える */
function judge(bench: Bench, model: Model, counts: Counts, note: (kind: keyof Counts) => void) {
  counts.通り += 1;
  const state = bench.session.state();
  const miss = (kind: keyof Counts, bad: boolean) => {
    if (!bad) return;
    counts[kind] += 1;
    note(kind);
  };
  miss("字が違う", state.text !== model.text);
  miss("カーソルが違う", state.selection !== model.caret);
  miss("EditContextと違う", bench.context.text !== state.text || bench.context.selection !== state.selection);
  miss("送った本文が違う", bench.sent !== state.text);
  miss("変換中に位置を書き換えた", bench.tellsWhileComposing > 0);
  judgeDrawing(bench, miss);
}
/** 描いた HTML が本文と1対1か、まとまりが立っているか（変換中も見る） */
function judgeDrawing(bench: Bench, miss: (kind: keyof Counts, bad: boolean) => void) {
  const state = bench.session.state();
  const { units, carets } = readHtml(bench.html);
  let at = 0;
  let gap = false;
  for (const unit of units) {
    if (unit.i !== at || unit.n !== unit.text.length) gap = true;
    at += unit.text.length;
  }
  const same = units.map((u) => u.text).join("") === state.text;
  miss("描いた字が違う", gap || !same || carets.length !== 1 || carets[0] !== state.selection);
  // 立つのは、規則に当たり、カーソルが中に無く、変換中の線が途中で変わらないまとまりだけ
  const lineAt = (i: number) =>
    state.composing ? state.formats.findIndex((f) => i >= f.start && i < f.end) : -1;
  const wanted = tcyRuns(state.text)
    .filter((r) => !(state.selection > r.start && state.selection < r.end))
    .filter((r) => lineAt(r.start) === lineAt(r.end - 1))
    .map((r) => `${r.start}-${r.end}`);
  const drawn = units.filter((u) => u.tcy).map((u) => `${u.i}-${u.i + u.n}`);
  miss("立て方が違う", wanted.join() !== drawn.join());
}

function sweep(texts: string[]) {
  const counts = zero();
  const samples: string[] = [];
  const run = (text: string, at: number, ops: Op[]) => {
    const bench = new Bench(text, at);
    let model: Model = { text, caret: snapNear(text, at) };
    const names: string[] = [];
    for (const op of ops) {
      const note = (kind: keyof Counts) => {
        if (samples.length < 12) {
          const s = bench.session.state();
          samples.push(
            `${kind}：${JSON.stringify(text)}@${at} ${[...names].join("→")} 欄=${JSON.stringify(s.text)}@${s.selection} 模型=${JSON.stringify(model.text)}@${model.caret}`
          );
        }
      };
      names.push(op.name);
      op.pane(bench, () =>
        judgeDrawing(bench, (kind, bad) => {
          if (!bad) return;
          counts[kind] += 1;
          note(kind);
        })
      );
      model = op.model(model);
      judge(bench, model, counts, note);
    }
    return model;
  };
  for (const text of texts) {
    for (let at = 0; at <= text.length; at++) {
      if (isLow(text.charCodeAt(at))) continue;
      const start: Model = { text, caret: snapNear(text, at) };
      for (const first of [...OPS, ...clickOps(start)]) {
        const mid = first.model(start);
        // 2つめの操作は、1つめで生まれた並び（まとまりの中に残ったカーソルなど）の上で行う。
        // 最後に1字打ち、カーソルの場所の違いを、字の違いとしても見る
        for (const second of [...OPS, ...clickOps(mid)]) run(text, at, [first, second, typeOp("ん")]);
      }
    }
  }
  return { counts, samples };
}

describe("右傍線の入力欄の縦中横：カーソル × 操作 × 並びの総当たり", () => {
  it("本文だけの模型と、字・カーソル・EditContext・描いた字が1つも食い違わない", () => {
    const { counts, samples } = sweep(TEXTS);
    // 総当たりが空振りしていないこと
    expect(counts.通り).toBeGreaterThan(100_000);
    expect({ ...counts, 通り: 0 }, `${JSON.stringify(counts)}\n${samples.join("\n")}`).toEqual(zero());
  }, 120_000);
});

describe("本文の終わりの空の列（字の箱が無い列）から戻る", () => {
  // 総当たりで見つけた、縦中横とは別の前からの食い違い。1列飛ばして、次の字が前の行へ入っていた
  it("改行で終わる本文の末で → を押すと、1つ前の列へ戻る", () => {
    const bench = new Bench("朝\n昼\n", 4);
    bench.key("ArrowRight");
    expect(bench.session.state().selection).toBe(2);
    bench.key("ArrowRight");
    expect(bench.session.state().selection).toBe(0);
    bench.key("ArrowLeft");
    bench.key("ArrowLeft");
    expect(bench.session.state().selection).toBe(4);
  });
});

describe("右傍線の入力欄の縦中横：描き方とカーソル", () => {
  const state = (text: string, selection: number, extra: Partial<PaneState> = {}): PaneState => ({
    text,
    selection,
    composing: false,
    formats: [],
    ...extra,
  });
  const stood = (s: PaneState) =>
    readHtml(api.rlRenderHtml(s, tcyRuns(s.text)))
      .units.filter((u) => u.tcy)
      .map((u) => u.text);

  it("作者の写真の「Dチューバー」「D３」の D が立つ。3字以上と記号でつながる並びは立たない", () => {
    expect(stood(state("Dチューバーの D３", 0))).toEqual(["D", "D"]);
    expect(stood(state("第12話", 0))).toEqual(["12"]);
    expect(stood(state("2026年 A-1 12:30", 0))).toEqual([]);
  });

  it("並びを渡さなければ（横書き）立たない", () => {
    expect(api.rlRenderHtml(state("第12話", 0), [])).not.toContain("tcy");
  });

  it("矢印は、まとまりを1字として越える", () => {
    const bench = new Bench("第12話", 1);
    bench.key("ArrowDown");
    expect(bench.session.state().selection).toBe(3);
    bench.key("ArrowUp");
    expect(bench.session.state().selection).toBe(1);
  });

  it("字を消してまとまりの中にカーソルが残ったら、動かさずに、立てるのをやめる", () => {
    // 「1x2」ではなく全角の間を消して「12」になる形。ここでカーソルを端へ寄せると、次の字が別の所へ入る
    const bench = new Bench("1あ2", 2);
    bench.key("Backspace");
    expect(bench.session.state()).toMatchObject({ text: "12", selection: 1 });
    expect(bench.html).not.toContain("tcy");
    bench.type("い");
    expect(bench.session.state().text).toBe("1い2");
  });

  it("変換中の字が縦中横になれば、線を付けたまま立てる。確定した字の隣では、線の切れ目を残して立てない", () => {
    const line = (start: number, end: number) => [{ start, end, style: "Solid", thickness: "Thin" }];
    const whole = state("第12", 3, { composing: true, formats: line(1, 3) });
    expect(api.rlRenderHtml(whole, tcyRuns(whole.text))).toContain('class="rl-comp tcy">12<');
    const half = state("第12", 3, { composing: true, formats: line(2, 3) });
    expect(stood(half)).toEqual([]);
  });
});
