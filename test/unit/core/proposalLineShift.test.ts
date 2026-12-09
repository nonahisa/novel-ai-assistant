import { describe, expect, test } from "vitest";
import {
  lineResembles,
  locateProposalLine,
  proposalLineChanged,
} from "../../../src/core/proposalLineShift";
import { LineEditJournal } from "../../../src/core/lineEditJournal";
import { DEFAULT_MEMO_MARKERS } from "../../../src/core/memoMarkers";

/**
 * 編集者の提案を「届いたときの行の文」で探す（設計書6.96.5。1.15.7）。
 * `vscode` に触らない部品なので、モバイル版と同じ決まりをここで見張る。
 * 期待はどれも「決まらなければ移さない／断る」側。
 */

const FILE = "C:/小説/作品/本文/003.txt";
const LINE = "　姉ががそう言った。";
const TIME = "2026-12-08T01:00:00.000Z";
const AFTER = Date.parse(TIME) + 60_000;

function proposal(over: Partial<{ line: number; original: string; lineText: string; time: string }> = {}) {
  return { line: 1, original: "姉", lineText: LINE, time: TIME, ...over };
}

function lookup(text: string, p = proposal(), journal = new LineEditJournal()) {
  return locateProposalLine(text, p, DEFAULT_MEMO_MARKERS, journal, FILE);
}

describe("行の文で探す", () => {
  test("行の文の無い古い提案・行がそのままの提案は、台帳の行のまま", () => {
    expect(lookup(`// メモ\n${LINE}\n`, { line: 1, original: "姉", time: TIME } as ReturnType<typeof proposal>)).toEqual({
      kind: "asIs",
    });
    expect(lookup(`${LINE}\n　夜。\n`)).toEqual({ kind: "asIs" });
  });

  test("上にメモの行を足して下へずれたら、その行へ移す", () => {
    expect(lookup(`// メモ\n${LINE}\n`)).toEqual({ kind: "moved", line: 2 });
    expect(lookup(`// a\n// b\n　夜。\n${LINE}\n`, proposal({ line: 2 }))).toEqual({ kind: "moved", line: 4 });
  });

  test("メモの行を除いて同じ文の行が2つ以上あれば、決めない（断る）", () => {
    expect(lookup(`// メモ\n${LINE}\n${LINE}\n`)).toEqual({ kind: "refuse" });
  });

  test("提案の行に来たメモの行が行の文を引いていても（似ていても）、近道せずに本当の行へ移す", () => {
    expect(lookup(`// 「${LINE}」の呼び方\n${LINE}\n`)).toEqual({ kind: "moved", line: 2 });
  });

  test("同じ文の行が1つも無いとき：提案の行が本文の行なら台帳の行のまま、メモの行なら断る", () => {
    expect(lookup(`　姉は黙った。\n　夜。\n`)).toEqual({ kind: "asIs" });
    expect(lookup(`// 姉のこと\n　夜。\n`)).toEqual({ kind: "refuse" });
  });

  test("メモの行の中の同じ文は数えない", () => {
    expect(lookup(`// メモ\n${LINE}\n//${LINE}\n`)).toEqual({ kind: "moved", line: 2 });
  });

  test("提案の行が行の文に似ていれば（手直し・同じ行の直し）、移さない", () => {
    expect(lookup(`　姉がそう言った。\n// メモ\n${LINE}\n`)).toEqual({ kind: "asIs" });
  });

  test("ずれをメモの行で説明できなければ、移さずに断る（上へのずれ・本文の行を足した・メモより大きい）", () => {
    // 台帳の行で照らすと、原文が1字のとき提案の行に来た別の行の同じ字を書き換えるため
    expect(lookup(`${LINE}\n　夜。\n`, proposal({ line: 2 }))).toEqual({ kind: "refuse" });
    expect(lookup(`　朝。\n${LINE}\n`)).toEqual({ kind: "refuse" });
    expect(lookup(`// メモ\n　朝。\n${LINE}\n`)).toEqual({ kind: "refuse" });
  });

  test("届いたあとに、その文の行を書き換えた控えがあれば移さない（残る同じ行は写し）。提案の行がメモの行なら断る", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 5, LINE, { at: 2, removed: "がが", inserted: "が" }, AFTER);
    expect(lookup(`　朝。\n${LINE}\n`, proposal(), journal)).toEqual({ kind: "asIs" });
    expect(lookup(`// メモ\n${LINE}\n`, proposal(), journal)).toEqual({ kind: "refuse" });
  });

  test("届くより（余裕の60分より）前の控えは見ない", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 5, LINE, { at: 2, removed: "がが", inserted: "が" }, Date.parse(TIME) - 2 * 60 * 60 * 1000);
    expect(lookup(`// メモ\n${LINE}\n`, proposal(), journal)).toEqual({ kind: "moved", line: 2 });
  });

  test("時刻の無い・読めない提案は移さず、別の行が来ていそうなら断る", () => {
    expect(lookup(`// メモ\n${LINE}\n`, proposal({ time: "" }))).toEqual({ kind: "refuse" });
    const { time: _time, ...noTime } = proposal();
    void _time;
    expect(lookup(`// メモ\n${LINE}\n`, noTime as ReturnType<typeof proposal>)).toEqual({ kind: "refuse" });
  });

  test("行の文に原文が無い（台帳が崩れている）なら、行の文を手がかりにしない", () => {
    expect(lookup(`// メモ\n${LINE}\n`, proposal({ original: "兄" }))).toEqual({ kind: "asIs" });
  });
});

describe("似ているかの見分け", () => {
  test("2字の並びの半分以上が残っていれば似ている", () => {
    expect(lineResembles("　姉がそう言った。", LINE)).toBe(true);
    expect(lineResembles("// メモ", LINE)).toBe(false);
    expect(lineResembles("　姉が来た。", "　あれは姉だ。")).toBe(false);
  });

  test("比べる文が2字に満たなければ、似ているとみる（移さない側）", () => {
    expect(lineResembles("まったく別", "姉")).toBe(true);
  });
});

describe("メモの印を読むかの見分け", () => {
  test("行の文があり、提案の行がそれと違うときだけ", () => {
    expect(proposalLineChanged(`${LINE}\n`, { line: 1 })).toBe(false);
    expect(proposalLineChanged(`${LINE}\n`, { line: 1, lineText: LINE })).toBe(false);
    expect(proposalLineChanged(`// メモ\n${LINE}\n`, { line: 1, lineText: LINE })).toBe(true);
  });
});
