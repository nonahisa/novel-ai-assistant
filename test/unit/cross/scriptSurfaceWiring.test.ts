import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * 脚本の面（入口「原稿（脚本）」。設計書6.70.3）の配線。
 *
 * 純関数（`core/scriptSurface.ts`）・受け答え（`features/scriptSurfaceHost.ts`）・画面の部品
 * （`views/scriptSurfaceScript.ts`）はそれぞれ単体で試している。**入口から印を渡しているか・
 * 画面の用件を受け答えへ回しているか**は呼ぶ側のコードにしか無く、`resolveCustomTextEditor` を
 * 代役で組むには依存が多すぎるので、源の形で見張る（`workKindWiring.test.ts` と同じ手）。
 * 画面まで通した確かめは E2E の `scriptSurface.test.ts` が持つ。
 */

const read = (file: string): string => readFileSync(file, "utf8");

function body(source: string, head: string, length: number): string {
  const at = source.indexOf(head);
  expect(at, `見つからない: ${head}`).toBeGreaterThanOrEqual(0);
  return source.slice(at, at + length);
}

describe("脚本の面の配線", () => {
  test("拡張機能は、脚本の入口を同じ提供者で登録する", () => {
    const registration = body(
      read("src/extension.ts"),
      "registerCustomEditorProvider(\n      MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE",
      400
    );
    expect(registration).toContain("new ManuscriptEditorProvider(");
    expect(registration).toContain("MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE");
  });

  test("画面を組むとき、脚本の入口でだけ脚本の面の印を渡す", () => {
    const resolve = body(read("src/features/manuscriptEditor.ts"), "async resolveCustomTextEditor(", 4000);
    expect(resolve).toContain("const scriptSurface = this.viewType === MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE;");
    expect(resolve).toContain("...(scriptSurface ? { scriptSurface: true } : {})");
  });

  test("画面の用件は、脚本の入口の画面からだけ受け答えへ回す", () => {
    const editor = read("src/features/manuscriptEditor.ts");
    const route = body(editor, 'case "scriptRead":', 900);
    for (const type of ["scriptRoles", "scriptSwitch", "scriptMove"]) {
      expect(route).toContain(`case "${type}":`);
    }
    expect(route).toContain("if (scriptSurface && isScriptSurfaceMessage(message))");
    expect(route).toContain("answerScriptSurface(message");
    expect(route).toContain("this.characterNamesOf(document)");
  });

  test("［台本の書式への変換］は台本の作品の脚本の面にだけ出し、打った字が原稿に入ってから始める（設計書6.70.4）", () => {
    const editor = read("src/features/manuscriptEditor.ts");
    expect(editor).toContain(
      '...(scriptSurface && kind === "script" && !isEditorMode() ? { scriptConvert: true } : {})'
    );
    const route = body(editor, 'case "scriptConvert":', 700);
    expect(route).toContain("if (!scriptSurface) break;");
    expect(route.indexOf("toLf(document.getText()) !== message.text")).toBeGreaterThan(0);
    expect(route.indexOf("convertToScriptFormat?.(")).toBeGreaterThan(
      route.indexOf("toLf(document.getText()) !== message.text")
    );
    // 作品一覧の右クリックと同じ命令を通す（種類の関門・二重起動の止めが同じように効く）
    const wiring = body(read("src/extension.ts"), "convertToScriptFormat: async (filePath) => {", 400);
    expect(wiring).toContain("manuscriptNodeFor(command, filePath)");
    expect(wiring).toContain("executeCommand(command, node)");
  });
});
