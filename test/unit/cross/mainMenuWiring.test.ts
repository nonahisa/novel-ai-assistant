import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { MAIN_MENU_VIEW_ID } from "../../../src/features/mainMenuPanel";

/**
 * メニューのつなぎ（設計書6.124.5）。`activate` は単体で動かせないので、**書いてある形**で見る。
 *
 * メニューは自分から読み直さない。替わったことを知らせる所が1つ抜けると、作品名や件数や灰色が
 * 前のまま残り、画面を見比べるまで気づけない。
 */
const source = readFileSync("src/extension.ts", "utf8");

/** `from` から `length` 字の中に、メニューの読み直しがあるか */
function refreshesAfter(from: string, length: number): boolean {
  const at = source.indexOf(from);
  if (at < 0) throw new Error(`見つからない：${from}`);
  return source.slice(at, at + length).includes("mainMenu.refresh()");
}

describe("替わったら読み直す", () => {
  test.each([
    ["作品の登録・題", "registry.onDidChange(() => void refreshSelectableWorks()", 100],
    ["選んだ作品", "selectedWork.onDidChange(() => void", 80],
    ["選んだ作品の走査の終わり", "treeProvider.onDidLoadWork((workId) => {", 140],
    ["同期の状態（編集者の手順）", "gitSync.onDidChange(() => {\n      if (isEditorMode())", 100],
    ["AI に届くか", "startAiReachabilityWatch(context, aiRegistry, () => {", 120],
    ["命令の終わり（編集者の手順）", "afterAnyCommand = () => {", 120],
    ["件数", "const refreshActionBadges = (workId?: string): void => {", 140],
    ["モード", 'affectsConfiguration("novelai.mode")', 400],
    ["作品の設定ファイルの保存", "invalidateWorkKind()", 600],
    ["形式の変更", '"novelai.setPlotBasics"', 1200],
    ["種類の変更", "メニューも、タイプで絞ったものを並べ直す", 300],
    ["モードの切替の操作", "押せる操作が変わるので、メニューを読み直す", 120],
  ] as const)("%s", (_name, from, length) => {
    expect(refreshesAfter(from, length)).toBe(true);
  });
});

/*
  種類と形式の控えは、拡張機能の画面で書き換えたとき以外にも古くなる（同期の取り込み・別の窓・外の道具）
*/
describe("種類と形式がファイルの外で変わったら、控えを捨ててから読み直す", () => {
  const body = (from: string, to: string): string => {
    const at = source.indexOf(from);
    if (at < 0) throw new Error(`見つからない：${from}`);
    return source.slice(at, source.indexOf(to, at));
  };

  test("捨てるのは形式と種類の両方で、そのあとに読み直す", () => {
    const text = body("const workTypeMayHaveChanged = (", "\n  };\n");
    const at = ["invalidateWorkFormat(workId)", "invalidateWorkKind(workId)", "mainMenu.refresh()"].map((one) => text.indexOf(one));
    expect(at.every((one) => one >= 0)).toBe(true);
    expect(at[2]).toBeGreaterThan(Math.max(at[0], at[1]));
  });

  test.each([
    ["外の変更の取り込み（同期・ドライブの受け取りも通る）", "const reloadAfterExternalChange = async", "\n  };\n"],
    ["同期で置き場の中身が入れ替わった合図", "gitSync.onDidChangeRepositoryContents?.(", "\n  });\n"],
    ["別の窓・外の道具で書き換えたプロットと設定", "new WorkFolderWatchers(", "folderWatchers.sync("],
  ] as const)("%s", (_name, from, to) => {
    expect(body(from, to)).toContain("workTypeMayHaveChanged(");
  });
});

/* 前に出ている原稿を書き換える操作は、メニューで選んでいる作品と違えば止める（`features/frontManuscriptTarget.ts`） */
test.each([
  ["addRuby", "if (stopsNotation(arg)) return;"],
  ["addEmphasis", "if (stopsNotation(arg)) return;"],
  ["importRuby", "importRuby(frontTargetOf(arg))"],
  // 書き込む相手は素のエディターだけなので、見るのもそれ
  ["dictationClean", "if (stopsOnOtherWork(fromUri(editor.document.uri), frontTargetOf(arg))) return;"],
])("%s は、渡された作品と、書き込む相手の原稿を照らす", (name, check) => {
  const at = source.indexOf(`registerCommand("novelai.${name}"`);
  expect(source.slice(at, at + 420)).toContain(check);
});

test("同じ ID のビューとして登録し、隠れている間も中身を残す", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    contributes: { views: Record<string, Array<{ id: string; name: string; type?: string; when?: string }>> };
  };
  const [first] = pkg.contributes.views.novelai;
  expect(first).toMatchObject({ id: MAIN_MENU_VIEW_ID, name: "メニュー", type: "webview" });
  expect(source).toMatch(
    /registerWebviewViewProvider\(MAIN_MENU_VIEW_ID, mainMenu, \{[\s\S]{0,120}retainContextWhenHidden: true/
  );
});

/*
  作品を選ぶ道（メニューの欄・選ぶ窓2つ）で、することを変えない。名前が変わった話を訊くのも、
  件数の数え直しも、どこから選んでも起きる
*/
test("作者が作品を選ぶ道は、どれも同じ1つを通る", () => {
  expect(source.match(/\bchooseWork\(/g)).toHaveLength(3);
  const start = source.indexOf("const chooseWork = (");
  const body = source.slice(start, source.indexOf("\n  };\n", start));
  expect(body).toContain("selectedWork.select(work.id)");
  expect(body).toContain("renameDriftChecker.checkOnOpen(work)");
  expect(body).toContain("refreshActionBadges()");
});

describe("作品を追加したら、その作品を選ぶ", () => {
  test("まとめて何作も登録した回と、編集者モードでは選び直さない", () => {
    const start = source.indexOf("const selectAddedWork = (");
    expect(source.slice(start, source.indexOf("\n  };\n", start))).toContain("added.length === 1 && !isEditorMode()");
  });

  test("フォルダー・書庫・新規作成・GitHub・ほかの機械・受け取りの、どの道でも選ぶ", () => {
    // 定義の1つは `selectAddedWork = (` で、呼び出しの形ではない
    // 未登録作品検索と、note の記事のバックアップも（どちらも押した回だけ）
    expect(source.match(/\bselectAddedWork\(/g)).toHaveLength(8);
  });

  test("ヘルパーの合図で届いた note の記事では替えない", () => {
    expect(source).toContain("importNote: () => runNoteBackupImport(),");
    const at = source.indexOf('registerCommand("novelai.importNoteBackup"');
    expect(source.slice(at, source.indexOf("registerReaderStatsHelperLink(", at))).toContain("selectAddedWork(added)");
  });

  test("届いた物を訊かずに取り込んだ回は、書いている作品を替えない", () => {
    expect(source).toContain("registerFolderAsWork(folderPath, title, options, !unattended)");
  });
});
