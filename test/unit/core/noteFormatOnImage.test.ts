import { describe, expect, test } from "vitest";
import { applyNoteFormat, noteFormatRefusal } from "../../../src/core/noteSurface";
import { answerNoteFormat } from "../../../src/features/noteSurfaceHost";

/**
 * 画像だけの行に書式を付けると、画像の行でなくなって絵が記法の字に戻る
 * （作者の実機 2026-12-30、リンク）。書式を当てるのは字の行だけにする
 */
describe("画像の行には書式を付けない", () => {
  const PICTURE = "![店](画像/店-1.png)";

  test("カーソルが画像の行にあるときも、画像を選んだときも、本文を変えない", () => {
    for (const action of ["link", "bold", "strike", "heading2", "heading3", "quote", "bullet", "numbered"] as const) {
      const text = `前\n${PICTURE}\n後`;
      const head = 2;
      const tail = head + PICTURE.length;
      for (const [start, end] of [[tail, tail], [head, head], [head, tail]]) {
        expect(applyNoteFormat(text, start, end, action), action).toEqual({ text, start, end });
        expect(noteFormatRefusal(text, start, end, action), action).toContain("画像");
      }
    }
  });

  test("字の行と一緒に選んだときは、字の行にだけ付く。もう一度押すと外れる", () => {
    const text = `一\n${PICTURE}\n二`;
    for (const [action, on] of [
      ["quote", `> 一\n${PICTURE}\n> 二`],
      ["heading2", `## 一\n${PICTURE}\n## 二`],
      ["bullet", `- 一\n${PICTURE}\n- 二`],
      ["numbered", `1. 一\n${PICTURE}\n2. 二`],
    ] as const) {
      expect(noteFormatRefusal(text, 0, text.length, action), action).toBeUndefined();
      expect(applyNoteFormat(text, 0, text.length, action).text, action).toBe(on);
      expect(applyNoteFormat(on, 0, on.length, action).text, action).toBe(text);
    }
    // 字を囲む書式は、画像をまたいでは付けられない
    for (const action of ["link", "bold", "strike"] as const) {
      expect(applyNoteFormat(text, 0, text.length, action).text, action).toBe(text);
      expect(noteFormatRefusal(text, 0, text.length, action), action).toContain("画像");
    }
  });

  test("字の行と、コード・区切り線は今までどおり", () => {
    expect(noteFormatRefusal("店", 0, 1, "link")).toBeUndefined();
    expect(noteFormatRefusal(PICTURE, 0, 0, "code")).toBeUndefined();
    expect(applyNoteFormat(PICTURE, 0, 0, "rule").text).toBe(`${PICTURE}\n\n---\n`);
  });
});

test("画面には本文を返さず、理由だけを返す（画面は何も当てず、状態の行に出す）", () => {
  const posted: Array<Record<string, unknown>> = [];
  const text = "![店](画像/店-1.png)";
  answerNoteFormat(
    { type: "noteFormat", seq: 3, action: "link", text, start: text.length, end: text.length },
    (reply) => posted.push(reply),
    () => undefined
  );
  expect(posted).toEqual([{ type: "noteFormatted", seq: 3, note: "画像にはリンクを付けられません" }]);
});
