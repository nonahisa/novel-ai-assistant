import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  createSyncAfterSave,
  hasSyncTarget,
  syncOnlyWorkArgs,
  syncOnlyWorkId,
  type SyncTargetFacts,
} from "../../../src/core/manuscriptSync";

/** 原稿エディターの［保存・同期］（作者の決定 2026-12-28。設計書6.124.4）の判断 */

describe("同期先があるか", () => {
  const bools = [false, true];
  const kinds: SyncTargetFacts["gitKind"][] = [
    undefined, "git_missing", "not_a_repo", "no_remote", "detached", "failed", "no_upstream", "tracked",
  ];

  test("総当たり：手元で動き、作品があり、ドライブが送り先か、リモートのある置き場のときだけ", () => {
    for (const canRunProcesses of bools)
      for (const hasWork of bools)
        for (const isDriveWork of bools)
          for (const gitKind of kinds) {
            const facts = { canRunProcesses, hasWork, isDriveWork, gitKind };
            const want =
              canRunProcesses && hasWork && (isDriveWork || gitKind === "tracked" || gitKind === "no_upstream");
            expect(hasSyncTarget(facts), JSON.stringify(facts)).toBe(want);
          }
  });

  test("まだ状態を読めていない作品は「無い」（分からない間は［保存］）", () => {
    expect(hasSyncTarget({ canRunProcesses: true, hasWork: true, isDriveWork: false, gitKind: undefined })).toBe(false);
  });
});

describe("保存のあとに同期する約束", () => {
  test("押していなければ（Ctrl+S だけなら）、保存できても始めない", () => {
    expect(createSyncAfterSave().settle(3, true)).toBe(false);
  });

  test("保存できたときだけ、1回だけ始める", () => {
    const sync = createSyncAfterSave();
    sync.ask(3);
    expect(sync.settle(3, true)).toBe(true);
    expect(sync.settle(3, true)).toBe(false);
  });

  test("保存できなければ捨てる。次の Ctrl+S の保存では始めない", () => {
    const sync = createSyncAfterSave();
    sync.ask(3);
    expect(sync.settle(3, false)).toBe(false);
    expect(sync.settle(4, true)).toBe(false);
  });

  test("続けて2回押したら、あとの保存が済んでから1回だけ", () => {
    const sync = createSyncAfterSave();
    sync.ask(3);
    sync.ask(5);
    expect(sync.settle(3, true)).toBe(false);
    expect(sync.settle(5, true)).toBe(true);
  });

  test("画面が待ちきれなかったあとに保存できても、始めない", () => {
    const sync = createSyncAfterSave();
    sync.ask(3);
    sync.cancel();
    expect(sync.settle(3, true)).toBe(false);
  });
});

describe("命令へ渡す引数", () => {
  test("渡した作品の ID を取り出せる", () => {
    expect(syncOnlyWorkId(syncOnlyWorkArgs("w1"))).toBe("w1");
  });

  test("メニューや右クリックが渡す作品の節点では絞らない（メニューの［保存・同期］は全部の作品）", () => {
    for (const arg of [undefined, null, "w1", {}, { work: { id: "w1", folderPath: "C:/w" } }, { syncOnlyWorkId: 1 }]) {
      expect(syncOnlyWorkId(arg)).toBeUndefined();
    }
  });
});

/* つなぎは源の形で見張る（`docStateReporter.test.ts` と同じやり方） */
describe("つなぎ", () => {
  const editor = readFileSync("src/features/manuscriptEditor.ts", "utf8");
  const extension = readFileSync("src/extension.ts", "utf8");
  const slice = (source: string, from: string, to: string): string => {
    const at = source.indexOf(from);
    expect(at, `${from} が見つからない（形が変わったらこのテストを直す）`).toBeGreaterThan(-1);
    return source.slice(at, source.indexOf(to, at));
  };

  test("印のある便だけが同期を約束し、始める前に同期先を見直す", () => {
    const request = slice(editor, 'case "saveRequest": {', 'case "renameHeld":');
    expect(request).toContain("if (message.sync === true) syncAfterSave.ask(message.seq);");
    expect(request).toContain("this.deps.syncTarget?.has(filePath) === true");
  });

  test("画面へ結果を返してから始め、終わりを待たない", () => {
    const save = slice(editor, "private async saveFromButton(", "private async saveRenamed(");
    const start = save.indexOf("this.deps.syncTarget?.sync(");
    expect(start).toBeGreaterThan(save.indexOf("await panel.webview.postMessage(result)"));
    expect(save).not.toMatch(/await this\.deps\.syncTarget/);
  });

  test("画面が立ち上がったとき・表示に戻ったときは送り直す", () => {
    expect(editor.split("syncTargetState.resend();")).toHaveLength(3);
  });

  test("送り先を替えたとき・ドライブから取り寄せたときも、画面へ知らせる", () => {
    for (const command of ["novelai.switchSyncDestination", "novelai.importWorkFromDrive"]) {
      expect(slice(extension, `registerCommand("${command}"`, "\n    }),"))
        .toContain("syncDestinationChanged.fire();");
    }
  });
});
