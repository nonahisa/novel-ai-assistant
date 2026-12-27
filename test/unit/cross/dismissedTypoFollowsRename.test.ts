import * as path from "path";
import { beforeEach, expect, test } from "vitest";
import { Uri, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import type { WorkEntry } from "../../../src/models/types";
import { followEpisodeFileRenames, followEpisodeLedgers } from "../../../src/features/episodeLedgers";
import { appendAiActionLog, dismissKey, isDismissed, legacyDismissKey, TypoDismissedHistory } from "../../../src/core/typoIssueHistory";
import { absPath } from "../support/osPath";

/**
 * 話の名前を変えても、［見送る］（もとの［無視］）を押した誤字・表記の指摘は、見送ったまま（設計書6.8.10）。
 * 鍵にファイル名が混ざっているので、改名のときに新しい名前の鍵を作る。
 */
const work: WorkEntry = {
  id: "work_test", title: "氷の街", folderPath: absPath("novels", "work"), registeredAt: "2026-09-03T00:00:00.000Z",
};
const at = (name: string): string => Uri.file(path.join(work.folderPath, "本文", name)).fsPath;
const issue = (target: string, line = 3) => ({ target, suggestion: `${target}（直し）`, line });

let files: Map<string, Uint8Array>;
beforeEach(() => {
  files = new Map();
  Object.assign(workspace.fs, memoryFs(files));
});

/** 提案パネルの［見送る］と同じ2つの記録 */
async function dismiss(name: string, target: string): Promise<void> {
  await new TypoDismissedHistory(work).add([dismissKey(at(name), issue(target))]);
  await appendAiActionLog(work, { category: "typo", action: "dismissed", file: name, filePath: at(name), ...issue(target) });
}
const hidden = async (name: string, target: string): Promise<boolean> =>
  isDismissed(await new TypoDismissedHistory(work).load(), at(name), issue(target));
const rename = (from: string, to: string) => followEpisodeFileRenames(work, [{ fromPath: at(from), toPath: at(to) }]);

test("名前を何度変えても・元の名前に戻しても、見送ったまま", async () => {
  await dismiss("第1話.txt", "以外");
  for (const [from, to] of [["第1話.txt", "第1話_雨.txt"], ["第1話_雨.txt", "第1話_雪.txt"], ["第1話_雪.txt", "第1話.txt"], ["第1話.txt", "第1話.md"]]) {
    await rename(from, to);
    expect(await hidden(to, "以外"), to).toBe(true);
  }
  // 名前を変えたあとに見送った分も、次の改名でついてくる
  await dismiss("第1話.md", "始めて");
  await rename("第1話.md", "第1話_終.md");
  expect(await hidden("第1話_終.md", "始めて")).toBe(true);
  // 見送っていない指摘は隠さない
  expect(await hidden("第1話_終.md", "速い")).toBe(false);
});

test("前の形（行の入った鍵）で見送った分も、ついてくる", async () => {
  await new TypoDismissedHistory(work).add([legacyDismissKey(at("第1話.txt"), issue("以外"))]);
  await appendAiActionLog(work, { category: "typo", action: "dismissed", file: "第1話.txt", ...issue("以外") });
  await rename("第1話.txt", "第1話_雨.txt");
  expect(await hidden("第1話_雨.txt", "以外")).toBe(true);
});

test("話の番号をずらすと、それぞれの話の分だけがついてくる（隣の話の指摘を隠さない）", async () => {
  await dismiss("第2話.txt", "二の字");
  await dismiss("第3話.txt", "三の字");
  await followEpisodeLedgers(work, [
    { fromPath: at("第3話.txt"), toPath: at("第4話.txt"), fromFileName: "第3話.txt", toFileName: "第4話.txt", oldNumber: 3, newNumber: 4 },
    { fromPath: at("第2話.txt"), toPath: at("第3話.txt"), fromFileName: "第2話.txt", toFileName: "第3話.txt", oldNumber: 2, newNumber: 3 },
  ]);
  expect(await hidden("第4話.txt", "三の字")).toBe(true);
  expect(await hidden("第3話.txt", "二の字")).toBe(true);
  expect(await hidden("第3話.txt", "三の字")).toBe(false);
  expect(await hidden("第4話.txt", "二の字")).toBe(false);
});

test("見送った分が無い・記録の無い話では、何も作らない", async () => {
  await rename("第1話.txt", "第1話_雨.txt");
  expect([...files.keys()].filter((name) => name.includes("typo_dismissed"))).toEqual([]);
  await dismiss("第2話.txt", "以外");
  const before = [...(await new TypoDismissedHistory(work).load())];
  await rename("第1話_雨.txt", "第1話.txt");
  expect([...(await new TypoDismissedHistory(work).load())]).toEqual(before);
});
