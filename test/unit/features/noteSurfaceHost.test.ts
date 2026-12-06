import { describe, expect, test } from "vitest";
import {
  answerNoteFormat,
  isNoteSurfaceMessage,
  type NoteFormatIncoming,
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
