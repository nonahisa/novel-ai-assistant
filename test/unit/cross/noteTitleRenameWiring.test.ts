import { describe, expect, test } from "vitest";
import { srcSource } from "../support/srcSources";

/**
 * 記事の題をファイル名へ反映する機能（作者の頼み 2026-12-20。設計書6.69）の、原稿エディターの側の繋ぎ。
 *
 * `resolveCustomTextEditor` は代役で組むには依存が多すぎるので、源の形で見張る
 * （manuscriptFollowsDisk.test.ts と同じ）。本物の動きは E2E の noteTitleFileName.test.ts。
 */
const source = srcSource("features/manuscriptEditor.ts");

describe("記事の題をファイル名へ：原稿エディターの繋ぎ", () => {
  test("呼ぶのは、画面からの保存（Ctrl+S・［保存］）が通ったあとの1か所だけ。note の面だけ", () => {
    expect(source.split("noteSavedByAuthor?.(").length - 1).toBe(1);
    const button = source.slice(source.indexOf("private async saveFromButton("));
    expect(button.slice(0, button.indexOf("private async carryLateEdit("))).toMatch(
      /if \(result\.ok && this\.viewType === MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE\) \{\s*this\.deps\.noteSavedByAuthor\?\.\(document\);/
    );
    // 本体の保存の知らせ（同期や検知の前の保存・自動保存でも鳴る）からは呼ばない
    expect(srcSource("extension.ts").split("savedByAuthor(").length - 1).toBe(1);
  });

  test("名前を変えている間に届いた字は、文書へ当てる前に待たせ、変わったら新しい名前へ回す", () => {
    const apply = source.slice(source.indexOf("const applyScreenEdit = async"));
    // 待たせ方・回し方は動きで見る（core/renameLateEdits.test.ts）。ここは、当てる前に通ることだけ
    const wait = apply.indexOf("await lateEdits.route(item.text,");
    expect(wait).toBeGreaterThan(0);
    // 校閲中の確かめ・文書を読む所より先
    expect(apply.indexOf("this.lockedByEditor(document)")).toBeGreaterThan(wait);
    expect(apply.indexOf("before = toLf(document.getText())")).toBeGreaterThan(wait);
  });

  test("走っている保存を、始まりと終わりの両方で見張る。画面の保存は、済む前に時刻を控える", () => {
    const extension = srcSource("extension.ts");
    expect(extension).toMatch(/onWillSaveTextDocument\(\(event\) => noteTitleRenamer\.saveStarted\(event\.document\)\)/);
    expect(extension).toMatch(/onDidSaveTextDocument\(\(document\) => noteTitleRenamer\.saveFinished\(document\)\)/);
    const request = source.slice(source.indexOf('case "saveRequest":'));
    expect(request.indexOf("lastSaveAskedAt = Date.now()")).toBeGreaterThan(0);
    expect(request.indexOf("lastSaveAskedAt = Date.now()")).toBeLessThan(request.indexOf("await this.saveFromButton("));
  });

  test("名前が変わったあとに残った画面からの保存は、古い名前の文書へ書かずに、新しい名前へ回す", () => {
    const request = source.slice(source.indexOf('case "saveRequest": {'));
    const route = request.indexOf("await lateEdits.destination()");
    expect(route).toBeGreaterThan(0);
    expect(route).toBeLessThan(request.indexOf("await this.saveFromButton("));
    expect(source).toMatch(/if \(saveHeld && to !== undefined\) \{\s*const sync = syncHeld;\s*void saveMoved\(to\)/);
    const html = srcSource("views/manuscriptEditorHtml.ts");
    const ask = html.slice(html.indexOf("function askSave(wantSync) {"));
    expect(ask.slice(0, 700)).toMatch(
      /renameSaveAsked = true;\s*if \(wantSync\) renameSyncAsked = true;\s*vscode\.postMessage\(\{ type: "renameSave", sync: wantSync \}\);\s*return;/
    );
  });

  test("名前がまた変わったら、前の改名の見張りをやめる（製品の中の改名と、エクスプローラーの改名）", () => {
    const close = source.slice(source.indexOf("export function closeRenamedManuscript("));
    expect(close.slice(0, 300)).toContain("stopOldNameWatch(from);");
    expect(srcSource("extension.ts")).toMatch(/onDidRenameFiles\(\(event\) => \{\s*for \(const file of event\.files\) \{\s*stopOldNameWatch\(fromUri\(file\.oldUri\)\);/);
  });

  test("回せなかった字は捨てずに控える", () => {
    const carry = source.slice(source.indexOf("private async carryLateEdit("));
    expect(carry.slice(0, 2500)).toMatch(/makeReadonlyRescue\(manuscriptLedgerKey\(uri\), text, base/);
  });

  test("名前を変えている間の Ctrl+S は、本体へも渡さない（古い名前のファイルを戻さない）", () => {
    const html = srcSource("views/manuscriptEditorHtml.ts");
    const at = html.lastIndexOf('if (event.key !== "s" && event.key !== "S") return;');
    const listener = html.slice(at, at + 900);
    expect(listener).toMatch(/renameHeld\) \{\s*event\.preventDefault\(\);\s*event\.stopImmediatePropagation\(\);/);
    // Ctrl+S は保存だけ（同期は［保存・同期］を押したときだけ。設計書6.124.4）
    expect(listener.indexOf("askSave(false);")).toBeGreaterThan(listener.indexOf("stopImmediatePropagation"));
  });
});
