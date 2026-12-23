import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 外で書き換わった本文に追いつく（設計書6.25.7、実機確認 A-20）。
 *
 * 本物の VS Code 1.90 で測ったところ、**ワークスペースの外にある本文は、
 * タブが裏に回っていると読み直されない**。ファイル1本ぶんの監視を張るだけで
 * 読み直されるようになる。監視が消えると、外の本文が古いまま画面に残る。
 * 源の形で見張る（resolveCustomTextEditor を代役で組むには依存が多すぎる）。
 */
const source = readFileSync(
  resolve(__dirname, "../../../src/features/manuscriptEditor.ts"),
  "utf8"
);

function body(): string {
  const start = source.indexOf("async resolveCustomTextEditor(");
  const end = source.indexOf("private async verifyReloaded(", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("原稿エディタが外の変更に追いつく", () => {
  test("開いた本文そのものの監視を張り、閉じるときに捨てる", () => {
    const code = body();
    expect(code).toContain("createFileSystemWatcher(");
    expect(code).toContain("new vscode.RelativePattern(");
    // 監視は購読の束に入れて、パネルと一緒に捨てる
    expect(code).toMatch(/subscriptions\.push\(\s*watcher/);
  });

  test("表示に戻ったら送り直す", () => {
    const code = body();
    expect(code).toContain("panel.onDidChangeViewState(");
    expect(code).toMatch(/event\.webviewPanel\.visible\) \{\s*void send\(\);/);
  });

  test("外からの変更を送った事実をログに残す（自分の書き換えと取り消しは除く）", () => {
    const code = body();
    expect(code).toContain("外で変わったので画面へ送り直します");
    /*
      **自分の書き換えと取り消しは「外からの変更」ではない。**
      `!undone` は 0.64.7 で足した（設計書6.25.8）——取り消しをここに
      混ぜると、Ctrl+Z のたびに「外で変わった」と記録され、**本当に外で
      変わった回が埋もれる**。
    */
    expect(code).toMatch(
      /if \(!selfEditing && !undone && event\.contentChanges\.length > 0\)/
    );
    // 自分の applyEdit のあいだだけ selfEditing が立つ
    // （当てるのは applySentEdit 経由。入ったかを画面へ返すため。設計書6.25.9）。
    // 2026-10-04 から、当てる中身は applyScreenEdit が決める（本体の変更を戻さない
    // 当て直し。core/screenEditRebase.ts）。selfEditing はその呼び出しを挟む
    expect(code).toMatch(
      /selfEditing = true;[\s\S]*?\(\) => applyScreenEdit\(item\)[\s\S]*?selfEditing = false;/
    );
    // 断られたら当て直す（core/screenEditRetry.ts）。待っている間の変更は自分のものではないので、
    // 待つ間だけ印を下ろし、当てる前に立て直す（2026-12-23）
    expect(code).toMatch(
      /const applyScreenEdit = async[\s\S]*?applyWithRebase\(\{[\s\S]*?this\.applyEdit\(document, text\)[\s\S]*?selfEditing = false;\s*await [^;]*;\s*selfEditing = true;/
    );
  });

  /**
   * 原稿エディタのログは、その作品の actions.log へ残す（49 の指摘、2026-09-08。
   * useLogFile を呼ばないと出力チャンネルにしか出ず、VS Code を閉じると消える）。
   */
  test("原稿エディタのログは、作品のログファイルへ向ける", () => {
    expect(source).toContain("private async logForDocument(");
    // 共有の書き先を書き換えず、呼び出しごとに作品の書き先を持つ（0.127.3 のあと）
    expect(source).toContain("if (folder) workLog(folder).line(text);");
    // 画面からの log・外からの変更・読み直しの確認の3経路が通る
    expect(source).toContain("case \"log\":");
    expect(source).toContain("await this.logForDocument(");
    expect(source.split("this.logForDocument(").length - 1).toBeGreaterThanOrEqual(3);
  });

  test("読み直されなかったときはログに残す", () => {
    expect(source).toContain("private async verifyReloaded(");
    expect(source).toContain("VS Code が文書を読み直していません");
  });
});
