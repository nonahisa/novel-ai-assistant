import { describe, expect, test } from "vitest";
import { hasConflictMarkers, mayHaveConflictMarkers } from "../../../src/core/conflictMarkers";

/** 字に直す前のふるい。**印のある中身を「無い」と言わない**ことだけが約束（在ると言い過ぎるのはよい） */
describe("mayHaveConflictMarkers", () => {
  const utf8 = (text: string) => new TextEncoder().encode(text);

  test.each(["<<<<<<< HEAD\n", "<<<===>\n", ">=<>=<> x", "あ\r\n=======\r\nい", ">>>>>>> theirs", "話\n<<<<<<<<<< HEAD:本文/001.txt\n", "\ufeff<<<<<<< HEAD\n"])(
    "印のある文 %j を見落とさない",
    (text) => {
      expect(hasConflictMarkers(text.replace("\ufeff", ""))).toBe(true);
      expect(mayHaveConflictMarkers(utf8(text))).toBe(true);
    }
  );

  test("Shift_JIS の話の中の印も見落とさない", () => {
    // 「あ」0x82A0・改行・印
    expect(mayHaveConflictMarkers(new Uint8Array([0x82, 0xa0, 0x0a, ...utf8("<<<<<<< HEAD\n")]))).toBe(true);
  });

  test("記号が7つ続かなければ無い", () => {
    for (const text of ["", "ふつうの本文", "<<<<<<", "<<<<<< <", "a = b\n"]) expect(mayHaveConflictMarkers(utf8(text)), text).toBe(false);
  });
});
