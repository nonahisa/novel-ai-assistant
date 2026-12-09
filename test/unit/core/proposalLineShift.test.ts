import { describe, expect, test } from "vitest";
import {
  arrivalLineOf,
  bodyLinesAbove,
  locateProposalLine,
  proposalLineNeedsLookup,
} from "../../../src/core/proposalLineShift";
import { LineEditJournal } from "../../../src/core/lineEditJournal";
import { DEFAULT_MEMO_MARKERS, memoMarkersOf, type MemoMarkers } from "../../../src/core/memoMarkers";

/**
 * 編集者の提案を「届いたときの行の文」と「上のメモでない行の数」で探す（設計書6.96.5。1.15.8）。
 * `vscode` に触らない部品なので、モバイル版と同じ決まりをここで見張る。
 * 期待はどれも「決まらなければ移さない／断る」側。
 */

const FILE = "C:/小説/作品/本文/003.txt";
const LINE = "　姉ががそう言った。";
const TIME = "2026-12-08T01:00:00.000Z";
const AFTER = Date.parse(TIME) + 60_000;

type Probe = {
  line: number;
  original: string;
  lineText?: string;
  bodyLine?: number;
  bodyLineAt?: number;
  time?: string;
};

function proposal(over: Partial<Probe> = {}): Probe {
  return { line: 1, original: "姉", lineText: LINE, bodyLine: 0, time: TIME, ...over };
}

function lookup(text: string, p: Probe = proposal(), journal = new LineEditJournal(), markers: MemoMarkers = DEFAULT_MEMO_MARKERS) {
  return locateProposalLine(text, p, markers, journal, FILE);
}

describe("行の文で探す", () => {
  test("行の文の無い古い提案・行がそのままの提案は、台帳の行のまま", () => {
    expect(lookup(`// メモ\n${LINE}\n`, { line: 1, original: "姉", time: TIME })).toEqual({ kind: "asIs" });
    expect(lookup(`${LINE}\n　夜。\n`)).toEqual({ kind: "asIs" });
  });

  test("上にメモの行を足し消ししても、上のメモでない行の数が同じ行へ移す", () => {
    expect(lookup(`// メモ\n${LINE}\n`)).toEqual({ kind: "moved", line: 2 });
    expect(lookup(`// a\n// b\n　夜。\n${LINE}\n`, proposal({ line: 2, bodyLine: 1 }))).toEqual({ kind: "moved", line: 4 });
    // 届いたときは上にメモが2行（3行目）。そのメモを1行消すと上へずれる
    expect(lookup(`// a\n${LINE}\n`, proposal({ line: 3, bodyLine: 0 }))).toEqual({ kind: "moved", line: 2 });
  });

  test("同じ文の行が2つあっても、上のメモでない行の数が合う行にだけ移す", () => {
    expect(lookup(`// メモ\n${LINE}\n${LINE}\n`)).toEqual({ kind: "moved", line: 2 });
    expect(lookup(`// メモ\n${LINE}\n${LINE}\n`, proposal({ bodyLine: 1 }))).toEqual({ kind: "moved", line: 3 });
  });

  test("届く前からあるメモの行の下で提案の行を消した・書き直したら、写しへ移さず断る（数が合わない）", () => {
    const said = "　「そうね」と姉は言った。";
    const p = proposal({ line: 3, lineText: said, bodyLine: 0 });
    expect(lookup(`// a\n// b\n　夜。\n${said}\n`, p)).toEqual({ kind: "refuse" });
    expect(lookup(`// a\n// b\n　黙っていた。\n　夜。\n${said}\n`, p)).toEqual({ kind: "refuse" });
  });

  test("本文の行を足した・消したずれは移さない（似ていなければ断る）", () => {
    expect(lookup(`　朝。\n${LINE}\n`)).toEqual({ kind: "refuse" });
    expect(lookup(`${LINE}\n　夜。\n`, proposal({ line: 2, bodyLine: 1 }))).toEqual({ kind: "refuse" });
  });

  test("同じ文を探すとき、メモの行（囲みの中も）は数えない", () => {
    const withComment = memoMarkersOf(["slash", "comment"]);
    const body = `　朝。\n// x\n<!--\n${LINE}\n-->\n`;
    const p = proposal({ line: 2, bodyLine: 2 });
    // 囲みを印にしない作品では、4行目は本文の行（上のメモでない行は「朝」「<!--」の2つ）なので移す先になる
    expect(lookup(body, p)).toEqual({ kind: "moved", line: 4 });
    // 囲みを印にする作品では、4行目は囲みの中のメモの行なので数えない。提案の行もメモなので断る
    expect(lookup(body, p, new LineEditJournal(), withComment)).toEqual({ kind: "refuse" });
  });

  test("提案の行に来たメモの行が行の文を引いていても（似ていても）、近道せずに本当の行へ移す", () => {
    expect(lookup(`// 「${LINE}」の呼び方\n${LINE}\n`)).toEqual({ kind: "moved", line: 2 });
  });

  test("移せないとき：提案の行の文が行の文と違えば、似ていても・似ていなくても・メモの行でも断る（同じ文が0個でも）", () => {
    // 作者の手直しした行への提案も断る（作者の決定 2026-12-10「厳しくする」。前は似ていれば台帳の行のまま）
    expect(lookup(`　姉がそう言った。\n　夜。\n`)).toEqual({ kind: "refuse" });
    expect(lookup(`　姉は黙った。\n　夜。\n`)).toEqual({ kind: "refuse" });
    expect(lookup(`// 姉ががそう言った。のこと\n　夜。\n`)).toEqual({ kind: "refuse" });
  });

  test("提案の行が行の文と同じでも、上のメモでない行の数が置いたときと違えば台帳の行のまま照らさない（N2）", () => {
    const wept = "　姉は泣いた。";
    // 下の写しに置いた（同じ文が2つなので移す用の数は無く、確かめ用の数だけ）。頭にメモを足すと上の写しが来る
    const lower = proposal({ line: 3, lineText: wept, bodyLine: undefined, bodyLineAt: 2 });
    expect(lookup(`// m\n　夜。\n${wept}\n${wept}\n`, lower)).toEqual({ kind: "refuse" });
    // 上の写しに置いた（上にメモ1行）。メモを消すと下の写しが来る
    const upper = proposal({ line: 2, lineText: wept, bodyLine: undefined, bodyLineAt: 0 });
    expect(lookup(`${wept}\n${wept}\n`, upper)).toEqual({ kind: "refuse" });
    // 数が合えば今までどおり（何も触っていない）
    expect(lookup(`　夜。\n${wept}\n${wept}\n`, lower)).toEqual({ kind: "asIs" });
  });

  test("提案の行が行の文に似ていても、上のメモでない行の数が置いたときと違えば台帳の行のまま照らさない（N1）", () => {
    const wept = "　姉は泣いた。";
    const p = proposal({ line: 2, lineText: wept, bodyLine: undefined, bodyLineAt: 1 });
    expect(lookup(`// m\n　姉は笑った。\n${wept}\n　夜。\n${wept}\n`, p)).toEqual({ kind: "refuse" });
    // その場の手直しも、数は合うが断る（作者の決定 2026-12-10「厳しくする」）
    expect(lookup(`　姉は笑った。\n　姉はわっと泣いた。\n`, p)).toEqual({ kind: "refuse" });
  });

  test("ずれていない提案でも、上の本文の行をメモにすると数が合わず、移せなければ断る（壊さない側。main では採れていた）", () => {
    expect(lookup(`// 朝。\n${LINE}\n`, proposal({ line: 2, bodyLine: 1, bodyLineAt: 1 }))).toEqual({ kind: "refuse" });
  });

  test("確かめ用の数が無ければ移す用の数で確かめ、どちらも無ければ確かめない（置くときにメモの印が読めなかった提案）", () => {
    // 移す用の数だけ（1.15.8 の途中で置いた台帳の行）：数が合わなければ似ていても断る
    expect(lookup(`　朝。\n　姉がそう言った。\n`, proposal({ line: 2, bodyLine: 0 }))).toEqual({ kind: "refuse" });
    // どちらも無い：同じなら台帳の行で照らす。似ているだけなら断る（作者の決定 2026-12-10）
    expect(lookup(`// m\n${LINE}\n`, proposal({ line: 2, bodyLine: undefined }))).toEqual({ kind: "asIs" });
    expect(lookup(`// m\n　姉がそう言った。\n`, proposal({ line: 2, bodyLine: undefined }))).toEqual({ kind: "refuse" });
  });

  test("提案の行の文が、届いたあとに当てた同じ行の直しの控えだけで説明できれば、台帳の行で照らす（作者の答え 2026-12-10）", () => {
    const journal = new LineEditJournal();
    // AI の指摘「がが→が」を先に当てた
    journal.record(FILE, 1, LINE, { at: 2, removed: "がが", inserted: "が" }, AFTER);
    expect(lookup(`　姉がそう言った。\n　夜。\n`, proposal(), journal)).toEqual({ kind: "asIs" });
    // 2つ続けて当てても、順にたどれば説明できる
    journal.record(FILE, 1, "　姉がそう言った。", { at: 5, removed: "言った", inserted: "告げた" }, AFTER + 1);
    expect(lookup(`　姉がそう告げた。\n　夜。\n`, proposal(), journal)).toEqual({ kind: "asIs" });
  });

  test("控えで説明できないとき（作者の手直しが入った・別の行の控え・届く前の控え・時刻が無い・数が合わない）は断る", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, LINE, { at: 2, removed: "がが", inserted: "が" }, AFTER);
    // 控えのあとで作者が手で直した
    expect(lookup(`　姉がそう呟いた。\n　夜。\n`, proposal(), journal)).toEqual({ kind: "refuse" });
    // 控えは2行目のもの（提案の行ではない）
    const other = new LineEditJournal();
    other.record(FILE, 2, LINE, { at: 2, removed: "がが", inserted: "が" }, AFTER);
    expect(lookup(`　姉がそう言った。\n　夜。\n`, proposal(), other)).toEqual({ kind: "refuse" });
    // 届くより（余裕の60分より）前の控え
    const early = new LineEditJournal();
    early.record(FILE, 1, LINE, { at: 2, removed: "がが", inserted: "が" }, Date.parse(TIME) - 2 * 60 * 60 * 1000);
    expect(lookup(`　姉がそう言った。\n　夜。\n`, proposal(), early)).toEqual({ kind: "refuse" });
    // 時刻の無い提案
    expect(lookup(`　姉がそう言った。\n　夜。\n`, proposal({ time: undefined }), journal)).toEqual({ kind: "refuse" });
    // 上のメモでない行の数が合わない（本文の行を足してずれた）
    const atTwo = new LineEditJournal();
    atTwo.record(FILE, 2, LINE, { at: 2, removed: "がが", inserted: "が" }, AFTER);
    expect(lookup(`　朝。\n　姉がそう言った。\n`, proposal({ line: 2, bodyLine: 0 }), atTwo)).toEqual({ kind: "refuse" });
    // 数が合えば同じ控えで説明できる（上の行を見比べるための対照）
    expect(lookup(`　朝。\n　姉がそう言った。\n`, proposal({ line: 2, bodyLine: 1 }), atTwo)).toEqual({ kind: "asIs" });
  });

  test("上のメモでない行の数を持たない提案は移さない", () => {
    expect(lookup(`// メモ\n${LINE}\n`, proposal({ bodyLine: undefined }))).toEqual({ kind: "refuse" });
  });

  test("届いたあとに、その文の行を書き換えた控えがあれば移さない", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 5, LINE, { at: 2, removed: "がが", inserted: "が" }, AFTER);
    expect(lookup(`// メモ\n${LINE}\n`, proposal(), journal)).toEqual({ kind: "refuse" });
  });

  test("届くより（余裕の60分より）前の控えは見ない", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 5, LINE, { at: 2, removed: "がが", inserted: "が" }, Date.parse(TIME) - 2 * 60 * 60 * 1000);
    expect(lookup(`// メモ\n${LINE}\n`, proposal(), journal)).toEqual({ kind: "moved", line: 2 });
  });

  test("時刻の無い・読めない提案は移さない", () => {
    expect(lookup(`// メモ\n${LINE}\n`, proposal({ time: "" }))).toEqual({ kind: "refuse" });
    expect(lookup(`// メモ\n${LINE}\n`, proposal({ time: undefined }))).toEqual({ kind: "refuse" });
  });

  test("行の文に原文が無い（台帳が崩れている）なら、行の文を手がかりに移さない", () => {
    expect(lookup(`// メモ\n${LINE}\n`, proposal({ original: "兄" }))).toEqual({ kind: "refuse" });
  });
});

describe("置くときの手がかり（arrivalLineOf）", () => {
  test("行の文と、上のメモでない行の数を返す（その作品の印で数える）", () => {
    expect(arrivalLineOf(`// a\n　朝。\n${LINE}\n`, 3, DEFAULT_MEMO_MARKERS)).toEqual({
      lineText: LINE,
      bodyLine: 1,
      bodyLineAt: 1,
    });
    expect(arrivalLineOf(`<!--\nx\n-->\n${LINE}\n`, 4, memoMarkersOf(["slash", "comment"]))).toEqual({
      lineText: LINE,
      bodyLine: 0,
      bodyLineAt: 0,
    });
  });

  test("同じ文の行がメモの行を除いて話に2つ以上あれば、移す用の数（bodyLine）は返さず、確かめ用の数（bodyLineAt）は返す", () => {
    expect(arrivalLineOf(`　朝。\n${LINE}\n　夜。\n${LINE}\n`, 2, DEFAULT_MEMO_MARKERS)).toEqual({
      lineText: LINE,
      bodyLineAt: 1,
    });
    // 閉じていない囲みは本文として数えるので、写しは数に入る
    expect(arrivalLineOf(`<!-- 開いたまま\n${LINE}\n　ア。\n${LINE}\n`, 2, memoMarkersOf(["slash", "comment"]))).toEqual({
      lineText: LINE,
      bodyLineAt: 1,
    });
  });

  test("メモの行の中の同じ文は数えない", () => {
    expect(arrivalLineOf(`${LINE}\n<!--\n${LINE}\n-->\n`, 1, memoMarkersOf(["slash", "comment"]))).toEqual({
      lineText: LINE,
      bodyLine: 0,
      bodyLineAt: 0,
    });
  });

  test("印が読めないときは、行の文だけ返す（同じ文の行があっても）", () => {
    expect(arrivalLineOf(`// m\n${LINE}\n`, 2, undefined)).toEqual({ lineText: LINE });
    expect(arrivalLineOf(`${LINE}\n<!--\n${LINE}\n-->\n`, 1, undefined)).toEqual({ lineText: LINE });
  });

  test("行が無ければ何も返さない", () => {
    expect(arrivalLineOf(`${LINE}\n`, 5, DEFAULT_MEMO_MARKERS)).toEqual({});
  });
});

describe("上のメモでない行の数", () => {
  test("メモの行（囲みの中も）は数えない", () => {
    expect(bodyLinesAbove(`// a\n　朝。\n// b\n${LINE}\n`, 4, DEFAULT_MEMO_MARKERS)).toBe(1);
    expect(bodyLinesAbove(`<!--\nx\n-->\n${LINE}\n`, 4, memoMarkersOf(["slash", "comment"]))).toBe(0);
    expect(bodyLinesAbove(`${LINE}\n`, 1, DEFAULT_MEMO_MARKERS)).toBe(0);
  });
});

describe("メモの印を読むかの見分け", () => {
  test("行の文があり、置いたときの数を持つか、提案の行が行の文と違うときだけ", () => {
    expect(proposalLineNeedsLookup(`${LINE}\n`, { line: 1 })).toBe(false);
    expect(proposalLineNeedsLookup(`${LINE}\n`, { line: 1, lineText: LINE })).toBe(false);
    expect(proposalLineNeedsLookup(`// メモ\n${LINE}\n`, { line: 1, lineText: LINE })).toBe(true);
    // 行が同じでも、数を持てば読む（同じ文の写しが提案の行へ来た形を数で見分ける）
    expect(proposalLineNeedsLookup(`${LINE}\n`, { line: 1, lineText: LINE, bodyLineAt: 0 })).toBe(true);
    expect(proposalLineNeedsLookup(`${LINE}\n`, { line: 1, lineText: LINE, bodyLine: 0 })).toBe(true);
    expect(proposalLineNeedsLookup(`${LINE}\n`, { line: 1, bodyLineAt: 0 })).toBe(false);
  });
});
