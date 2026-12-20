import { describe, expect, test } from "vitest";
import {
  answerNoteFormat,
  isNoteSurfaceMessage,
  type NoteFormatIncoming,
  type NoteTitleIncoming,
} from "../../../src/features/noteSurfaceHost";

/**
 * note の面（入口「原稿（note）」。設計書6.69）の記法の頼みの受け答え。
 * 画面から届く値を信用しない——形の合わないものには答えず、記録だけ残す。
 */
describe("記法の頼み", () => {
  function ask(message: Partial<NoteFormatIncoming> & Record<string, unknown>) {
    const posted: Array<Record<string, unknown>> = [];
    const logs: string[] = [];
    answerNoteFormat(
      { type: "noteFormat", seq: 1, action: "bold", text: "店", start: 0, end: 1, ...message } as NoteFormatIncoming,
      (reply) => posted.push(reply),
      (text) => logs.push(text)
    );
    return { posted, logs };
  }

  test("形の合う頼みには、入れたあとの本文と選択を返す", () => {
    expect(ask({}).posted).toEqual([{ type: "noteFormatted", seq: 1, text: "**店**", start: 2, end: 3 }]);
  });

  test("キーからだけ頼める「見出しを外す」にも答える", () => {
    expect(ask({ action: "headingOff", text: "## 店", start: 4, end: 4 }).posted).toEqual([
      { type: "noteFormatted", seq: 1, text: "店", start: 1, end: 1 },
    ]);
  });

  test("知らない操作・本文の外の位置には答えず、記録だけ残す", () => {
    for (const bad of [{ action: "delete" }, { start: 5 }, { end: -1 }, { seq: 1.5 }, { text: 3 }]) {
      const result = ask(bad as Record<string, unknown>);
      expect(result.posted, JSON.stringify(bad)).toEqual([]);
      expect(result.logs.length, JSON.stringify(bad)).toBe(1);
    }
  });

  test("note の面の用件かは型の名前だけで見る", () => {
    expect(isNoteSurfaceMessage({ type: "noteFormat" })).toBe(true);
    expect(isNoteSurfaceMessage({ type: "scriptSwitch" })).toBe(false);
    expect(isNoteSurfaceMessage(null)).toBe(false);
  });
});

/** 題の欄の頼み（設計書6.69「書く面の題と扉絵の場所」）。答えは記法と同じ noteFormatted で返す */
describe("題の欄の頼み", () => {
  function ask(message: Partial<NoteTitleIncoming> & Record<string, unknown>) {
    const posted: Array<Record<string, unknown>> = [];
    const logs: string[] = [];
    answerNoteFormat(
      { type: "noteTitle", seq: 2, text: "本文", title: "雨の日", ...message } as NoteTitleIncoming,
      (reply) => posted.push(reply),
      (text) => logs.push(text)
    );
    return { posted, logs };
  }

  test("本文の頭へ「# 題」の行を足した本文と、題の字の終わりを返す", () => {
    expect(ask({}).posted).toEqual([{ type: "noteFormatted", seq: 2, text: "# 雨の日\n本文", start: 5, end: 5 }]);
  });

  test("題が空なら本文を返さず、理由だけ返す（画面は何も当てない）", () => {
    const { posted } = ask({ title: "  " });
    expect(posted).toHaveLength(1);
    expect(posted[0]).not.toHaveProperty("text");
    expect(posted[0].note).toContain("題を入れられませんでした");
  });

  test("形の合わない頼みには答えず、記録だけ残す", () => {
    for (const bad of [{ seq: -1 }, { text: 3 }, { title: 5 }, { title: "あ".repeat(2_001) }]) {
      const result = ask(bad as Record<string, unknown>);
      expect(result.posted).toEqual([]);
      expect(result.logs).toHaveLength(1);
    }
  });

  test("用件の見分けに入る", () => {
    expect(isNoteSurfaceMessage({ type: "noteTitle" })).toBe(true);
  });
});

/** 選ばずに押した太字から抜ける（設計書6.69「書式のキー」）。画面が、その行の隠れている対を添える */
describe("記法の頼みに添える対", () => {
  function ask(pairs: unknown) {
    const posted: Array<Record<string, unknown>> = [];
    const logs: string[] = [];
    answerNoteFormat(
      { type: "noteFormat", seq: 1, action: "bold", text: "**店**", start: 3, end: 3, pairs } as NoteFormatIncoming,
      (reply) => posted.push(reply),
      (text) => logs.push(text)
    );
    return { posted, logs };
  }

  test("本文と合う対なら、抜けた位置を返す", () => {
    expect(ask([{ start: 0, end: 5, open: 2, close: 2, kind: "nb" }]).posted).toEqual([
      { type: "noteFormatted", seq: 1, text: "**店**", start: 5, end: 5, leftFrom: 3 },
    ]);
  });

  test("本文と合わない対・形の違うものには答えず、記録だけ残す", () => {
    for (const bad of [
      "x",
      [null],
      [{ start: 0, end: 4, open: 2, close: 2, kind: "nb" }],
      [{ start: 0, end: 99, open: 2, close: 2, kind: "nb" }],
      [{ start: 0, end: 5, open: 2, close: 2, kind: "ns" }],
      [{ start: 0, end: 5, open: 1, close: 1, kind: "nb" }],
    ]) {
      const result = ask(bad);
      expect(result.posted, JSON.stringify(bad)).toEqual([]);
      expect(result.logs, JSON.stringify(bad)).toHaveLength(1);
    }
  });
});
