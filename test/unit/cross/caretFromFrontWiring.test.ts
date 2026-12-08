import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";

/**
 * 裏に回った原稿の面から遅れて届いたカーソルの知らせを、単話プロットの追従と「最後のカーソル」
 * （［次へ］［戻る］の起点・メモを挿す所）が使わない（設計書6.36・6.40.4。1.14.10）。
 *
 * 校正・メモパネルの受け口は 1.14.3 で同じ判定を通した（`sceneMemoPanelFollow.test.ts`）。
 * 残りの2か所の配線を源の形で見張る（`resolveCustomTextEditor` と `activate` を代役で組むには
 * 依存が多すぎる。`manuscriptStaleUpdateHost.test.ts` と同じやり方）。決まりそのものは
 * `core/frontText.test.ts` が振る舞いで見張る。
 */
const extension = readFileSync("src/extension.ts", "utf8");
const editor = readFileSync("src/features/manuscriptEditor.ts", "utf8");

function between(source: string, startMark: string, endMark: string): string {
  const start = source.indexOf(startMark);
  const end = source.indexOf(endMark, start + startMark.length);
  expect(start, `${startMark} が見つからない（形が変わったらこのテストを直す）`).toBeGreaterThan(-1);
  expect(end, `${endMark} が見つからない`).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("右の単話プロットの追従（extension.ts の onCaretMoved）", () => {
  const body = between(extension, "onCaretMoved: (filePath, line) => {", "readAloudVoice:");

  test("いま前にある本文からの知らせでなければ、単話プロットを追わせない", () => {
    const gate = body.indexOf("if (!isCaretFromFrontText(filePath)) return;");
    const follow = body.indexOf("followEpisodePlotOf(");
    expect(gate, "判定が無い").toBeGreaterThan(-1);
    expect(follow).toBeGreaterThan(gate);
  });

  test("原稿エディターへ、同じ判定を渡している", () => {
    expect(extension).toMatch(/isCaretFromFrontText,\s*\n/);
    const deps = between(extension, "const manuscriptDeps = {", "onCaretMoved:");
    expect(deps + body).toContain("isFromFrontText: isCaretFromFrontText");
  });
});

describe("最後のカーソル（manuscriptEditor.ts の caret の受け口）", () => {
  const body = between(editor, 'case "caret": {', 'case "chat": {');

  test("覚える前に、前の本文の控えを前でない本文で上書きしないかを見る", () => {
    const judge = body.indexOf("shouldRememberCaret(");
    const assign = body.indexOf("lastCaret = {");
    expect(judge, "判定が無い").toBeGreaterThan(-1);
    expect(assign).toBeGreaterThan(judge);
    // 判定に渡すのは、つないだ口（無ければ今までどおり全部覚える）と、いまの控えの本文
    expect(body).toContain("this.deps.isFromFrontText");
    expect(body.slice(judge, assign)).toContain("lastCaret?.filePath");
  });
});
