import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { isCommandAllowed } from "../../../src/core/editorMode";
import { isCommandVisibleForKind } from "../../../src/core/workTypeVisibility";
import { findAction } from "../../../src/core/actionTree";
import { STEP_DEFS } from "../../../src/core/stepDefs";
import { PRACTICE_COMMAND } from "../../../src/features/practiceSession";

/**
 * 千本ノック（設計書6.110）の配線。
 *
 * お題・記録・時間の見張り・画面の部品はそれぞれ単体で試している。**修行の1本にだけ印を渡しているか・
 * 保存ができたときだけ記録へ回しているか・執筆統計に入れないか**は呼ぶ側のコードにしか無いので、
 * 源の形で見張る（`scriptSurfaceWiring.test.ts` と同じ手）。画面まで通した確かめは
 * E2E の `practiceKnock.test.ts` が持つ。
 */

const read = (file: string): string => readFileSync(file, "utf8");
const editor = read("src/features/manuscriptEditor.ts");
const extension = read("src/extension.ts");

function body(source: string, head: string, length: number): string {
  const at = source.indexOf(head);
  expect(at, `見つからない: ${head}`).toBeGreaterThanOrEqual(0);
  return source.slice(at, at + length);
}

describe("千本ノックの配線", () => {
  test("入口：作品を選ばずに押せ、詳細メニューにあり、簡単ステップには無い。編集者モードでは使えない", () => {
    expect(findAction(PRACTICE_COMMAND)).toMatchObject({ label: "千本ノック", requiresWork: false });
    expect(JSON.stringify(STEP_DEFS)).not.toContain(PRACTICE_COMMAND);
    expect(isCommandAllowed(PRACTICE_COMMAND, "editor")).toBe(false);
    for (const kind of ["novel", "essay", "lyrics", "script"] as const) {
      expect(isCommandVisibleForKind(PRACTICE_COMMAND, kind)).toBe(true);
    }
    expect(extension).toContain(`registerCommand("${PRACTICE_COMMAND}"`);
  });

  test("修行の1本を開いたときだけ、画面へ印を渡す", () => {
    expect(editor).toContain(
      "const practiceFile = this.deps.practice !== undefined && isPracticeFilePath(fromUri(document.uri));"
    );
    expect(editor).toContain("...(practiceFile ? { practice: true } : {})");
  });

  test("［書き終える］は、頼んだ保存ができたときだけ記録する", () => {
    const route = body(editor, 'case "practiceFinish":', 900);
    const guard = route.indexOf("if (!saved?.ok || saved.seq !== message.seq) break;");
    expect(route).toContain("if (!practiceFile) break;");
    expect(route.indexOf("await lastSave")).toBeLessThan(guard);
    expect(guard).toBeGreaterThan(0);
    expect(route.indexOf("practice?.finish(document)")).toBeGreaterThan(guard);
  });

  test("執筆統計・その日の起点・編集した環境の記録に、修行の1本を入れない", () => {
    for (const head of [
      "const noteDocumentOpened = ",
      "async function recordWritingProgress(",
      "async function recordEditedSession(",
    ]) {
      const source = body(extension, head, 700);
      const guard = source.indexOf("if (isPracticeFilePath(filePath)) return;");
      expect(guard, head).toBeGreaterThan(0);
      expect(source.indexOf("findWorkForPath("), head).toBeGreaterThan(guard);
    }
  });

  test("下段の「作品 ◯字・この話で今日」を、修行の1本には出さない", () => {
    expect(body(editor, "private async sendFootCounts(", 400)).toContain("if (isPracticeFilePath(filePath)) return;");
  });
});
