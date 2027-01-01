import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { window, workspace } from "../support/vscodeStub";
import { heldByOtherApp, realDiskFs, type RealDiskHooks } from "../support/realDiskFs";
import type { WorkEntry } from "../../../src/models/types";
import { setOneStepReplaceForTests } from "../../../src/core/atomicWrite";
import { gitBlobSha } from "../../../src/core/outboxImport";
import { OUTBOX_INBOX_FORMAT } from "../../../src/core/outboxInbox";
import { importOutboxInbox, runInboxImport } from "../../../src/features/importOutboxInbox";
import { removeTempFolder } from "../support/tempFolder";

/**
 * ［原稿箱取込］で、**パソコンの話を一時的に読めない・書けないとき、出先で書いた本文を
 * 片づけない**こと（本物のディスク。設計書6.115、共通設計書2.8）。
 *
 * 読めないのを「入れない」と決めたのと同じに扱い、箱を `done/` へ移していた。作者には
 * 「1件は入れませんでした」とだけ出て、出先で書いた文は、原稿にも受け取り箱にも無くなった。
 */

const FIRST = "本文/001_はじまり.txt";
const SECOND = "本文/002_つづき.txt";
const BODY = "一行目\n二行目\n";
const WRITTEN = "一行目\n二行目\n出先で書いた三行目\n";

let folder = "";
let work: WorkEntry;
let hooks: RealDiskHooks;
const original = { fs: workspace.fs, warning: window.showWarningMessage, info: window.showInformationMessage };

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "outboxHeld_"));
  mkdirSync(join(folder, "本文"));
  mkdirSync(join(folder, ".aiwriter", "inbox"), { recursive: true });
  writeFileSync(join(folder, FIRST), BODY);
  writeFileSync(join(folder, SECOND), BODY);
  work = { id: "w1", title: "鉛の海", folderPath: folder, registeredAt: "2026-12-24T00:00:00.000Z" };
  hooks = {};
  workspace.fs = realDiskFs(hooks);
  workspace.textDocuments.length = 0;
  workspace.getConfiguration = () => ({ get: <T>(_key: string, value: T): T => value }) as never;
  setOneStepReplaceForTests(undefined);
});

afterEach(() => {
  workspace.fs = original.fs;
  window.showWarningMessage = original.warning;
  window.showInformationMessage = original.info;
  setOneStepReplaceForTests(false);
  removeTempFolder(folder);
});

const sha = gitBlobSha(new TextEncoder().encode(BODY));
const body = (id: string, episode: string) => ({ id, kind: "body", episode, text: WRITTEN, baseBlobSha: sha });
const memo = (id: string, episode: string) => ({ id, kind: "memo", episode, text: "忘れない", baseBlobSha: sha });

function putBox(name: string, records: unknown[]): void {
  writeFileSync(
    join(folder, ".aiwriter", "inbox", name),
    JSON.stringify({ format: OUTBOX_INBOX_FORMAT, version: 2, sentAt: "2026-12-24T05:00:00.000Z", device: "タブレット", writer: "u_1", records })
  );
}
const text = (episode: string): string => readFileSync(join(folder, episode), "utf8");
const waiting = (): string[] => readdirSync(join(folder, ".aiwriter", "inbox")).filter((name) => name !== "done");
const done = (): string[] => {
  const dir = join(folder, ".aiwriter", "inbox", "done");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};
const isFile = (file: string, episode: string): boolean => file.split("\\").join("/").endsWith(episode);

/** その話の、走査のあとの読みだけを断らせる（一覧には出る） */
function holdRead(episode: string, times: number): void {
  let left = times;
  hooks.readFile = (file) => {
    if (isFile(file, episode) && left > 0) {
      left -= 1;
      throw heldByOtherApp(file);
    }
  };
}

describe("パソコンの話を一時的に読めない・書けないときの箱", () => {
  test("読めないままなら、箱を受け取り箱に残す。読めるようになったら、次の取り込みで入る", async () => {
    putBox("a.json", [body("b1", FIRST)]);
    holdRead(FIRST, Infinity);

    const report = await runInboxImport(work);
    expect(text(FIRST)).toBe(BODY);
    expect(waiting()).toEqual(["a.json"]);
    expect(done()).toEqual([]);
    expect(report.kept).toEqual([{ name: "a.json", reason: expect.stringContaining("読み込めませんでした") }]);

    hooks.readFile = undefined;
    const again = await runInboxImport(work);
    expect(again.outcome.importedCount).toBe(1);
    expect(text(FIRST)).toBe(WRITTEN);
    expect(waiting()).toEqual([]);
    expect(done()).toEqual(["a.json", "a.json.result.json"]);
  });

  test("一瞬だけなら、読み直して入れる", async () => {
    putBox("a.json", [body("b1", FIRST)]);
    // 1回目は走査、2回目からが取り込みの読み
    let reads = 0;
    hooks.readFile = (file) => {
      if (!isFile(file, FIRST)) return;
      reads += 1;
      if (reads === 2) throw heldByOtherApp(file);
    };
    const report = await runInboxImport(work);
    expect(report.outcome.importedCount).toBe(1);
    expect(text(FIRST)).toBe(WRITTEN);
  });

  test("同じ話の本文が続けて届いていて、先の分を書けなかったら、続きの分も残す。次に両方入る", async () => {
    const LATER = `${WRITTEN}続きの四行目\n`;
    putBox("a.json", [body("b1", FIRST)]);
    putBox("b.json", [{ id: "b2", kind: "body", episode: FIRST, text: LATER, basedOn: "b1" }]);
    let held = true;
    // 読めるが、置き換えられない（ほかのアプリが掴んでいる）
    hooks.rename = (_from, to) => {
      if (held && isFile(to, FIRST)) throw heldByOtherApp(to);
    };
    hooks.delete = (file) => {
      if (held && isFile(file, FIRST)) throw heldByOtherApp(file);
    };
    setOneStepReplaceForTests(false);

    await runInboxImport(work);
    expect(text(FIRST)).toBe(BODY);
    expect(waiting().sort()).toEqual(["a.json", "b.json"]);
    expect(done()).toEqual([]);

    held = false;
    const again = await runInboxImport(work);
    expect(again.outcome).toMatchObject({ importedCount: 2, refusedCount: 0 });
    expect(text(FIRST)).toBe(LATER);
    expect(waiting()).toEqual([]);
  });

  test("ほかの話の分は入れ、その箱も残す。次の取り込みで、入れた分を2度入れない", async () => {
    putBox("a.json", [memo("m1", SECOND), body("b1", FIRST)]);
    putBox("b.json", [body("b2", SECOND)]);
    holdRead(FIRST, Infinity);

    const report = await runInboxImport(work);
    // 本文の全体が先、メモがあと（b.json の b2 と a.json の m1 はどちらも2話）
    expect(text(SECOND)).toBe(`${WRITTEN}// 忘れない\n`);
    expect(report.outcome.importedCount).toBe(2);
    expect(waiting()).toEqual(["a.json"]);
    expect(done()).toEqual(["b.json", "b.json.result.json"]);

    hooks.readFile = undefined;
    const again = await runInboxImport(work);
    expect(again.outcome).toMatchObject({ importedCount: 1, alreadyCount: 1, refusedCount: 0 });
    expect(text(FIRST)).toBe(WRITTEN);
    expect(text(SECOND)).toBe(`${WRITTEN}// 忘れない\n`);
    expect(waiting()).toEqual([]);
  });

  test("ほかのアプリが掴んでいて書けないときも、箱を残す", async () => {
    putBox("a.json", [body("b1", FIRST)]);
    // 1手の置き換えは使えない場所として、消すところで断られる形にする
    setOneStepReplaceForTests(false);
    hooks.delete = (file) => {
      if (isFile(file, FIRST)) throw heldByOtherApp(file);
    };
    const report = await runInboxImport(work);
    expect(text(FIRST)).toBe(BODY);
    expect(waiting()).toEqual(["a.json"]);
    expect(report.kept).toHaveLength(1);

    hooks.delete = undefined;
    await runInboxImport(work);
    expect(text(FIRST)).toBe(WRITTEN);
  });

  test("書けない訳が時間で変わらないもの（本文が変わった・本文のファイルではない）は、今までどおり片づけて結果を返す", async () => {
    writeFileSync(join(folder, FIRST), "パソコンで直した本文\n");
    putBox("a.json", [body("b1", FIRST), body("b2", "設定/plot.md")]);
    const report = await runInboxImport(work);
    expect(report.outcome.refusedCount).toBe(2);
    expect(report.kept).toEqual([]);
    expect(done()).toEqual(["a.json", "a.json.result.json"]);
  });

  test("知らせは、入っていないことと、箱を残してあること・次にすることを言う", async () => {
    putBox("a.json", [body("b1", FIRST)]);
    holdRead(FIRST, Infinity);
    const shown: string[] = [];
    window.showWarningMessage = (async (message: string) => {
      shown.push(message);
      return undefined;
    }) as unknown as typeof window.showWarningMessage;
    await importOutboxInbox(work);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("1件は、パソコンの話を読み書きできないため、まだ取り込んでいません（受け取り箱に残してあります）");
    expect(shown[0]).toContain("もう一度「原稿箱取込」を押してください");
    expect(shown[0]).not.toContain("入れませんでした");
  });
});
