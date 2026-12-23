import { beforeEach, describe, expect, test } from "vitest";
import * as nodePath from "node:path";
import { EditHistory, editHistoryEntry } from "../../../src/core/editHistory";
import { writeExtractedIndex } from "../../../src/core/extractedIndexStore";
import { FileLockStore } from "../../../src/core/fileLockStore";
import { logLine, settleLogWrites, useLogFile } from "../../../src/core/logger";
import { NarratorMoveDismissedHistory } from "../../../src/core/pendingNarratorMoveStore";
import { TravelDistanceDismissedHistory } from "../../../src/core/pendingSettingsUpdates";
import { ProposalStore } from "../../../src/core/proposalStore";
import { ProposerLoginStore } from "../../../src/core/proposerLogins";
import { appendAiActionLog, TypoDismissedHistory } from "../../../src/core/typoIssueHistory";
import { writeSite } from "../../../src/features/editingSite";
import { FindingStore } from "../../../src/features/findingStore";
import { vscodeOutboxIo } from "../../../src/features/importOutboxInbox";
import { appendVerdict } from "../../../src/features/verdictStore";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { FileSystemError, FileType, Uri, workspace } from "../support/vscodeStub";

/**
 * **台帳を読めなかったのを「まだ無い」とみなして、全体を新しい1行で書き直さない**（2026-12-24）。
 *
 * どの台帳も「今ある中身を読む → 足す → 全部を書く」ので、読みだけが失敗して書きが通ると、それまでの提案・鍵・
 * 履歴が消える。同期される台帳なら、もう1台の分も消える。
 */

const work = { id: "w1", title: "作品", folderPath: "C:/作品", registeredAt: "" } as WorkEntry;
const disk = new Map<string, Uint8Array>();
// 製品は `path.join` で道を組むので、同じ形（Windows では円記号の区切り）にそろえる
const at = (relative: string): string => Uri.file(nodePath.join("C:/作品", ...relative.split("/"))).fsPath;
const text = (relative: string): string => new TextDecoder().decode(disk.get(at(relative)));

/** この道の読みを、あと何回失敗させるか */
let failures = new Map<string, number>();

beforeEach(() => {
  disk.clear();
  failures = new Map();
  const base = memoryFs(disk, {
    readDirectory: "nested",
    folderStat: { type: FileType.Directory, ctime: 0, mtime: 0, size: 0 },
  });
  const read = base.readFile as unknown as (uri: { fsPath: string }) => Promise<Uint8Array>;
  workspace.fs = {
    ...base,
    readFile: async (uri: { fsPath: string }) => {
      const left = failures.get(uri.fsPath) ?? 0;
      if (left > 0) {
        failures.set(uri.fsPath, left - 1);
        throw new FileSystemError("ほかのアプリが使っています", "Unavailable");
      }
      return read(uri);
    },
  } as never;
  // 作品のフォルダーは在る
  disk.set(at("本文/第1話.txt"), new TextEncoder().encode("本文\n"));
});

const proposal = {
  id: "p-new",
  time: "2026-12-24T00:00:00.000Z",
  proposer: "編集者",
  file: "本文/第1話.txt",
  line: 1,
  original: "本文",
  target: "本文",
  suggestion: "ほんぶん",
  reason: "",
  category: "修正提案",
};
const decision = { proposalId: "p-old", time: "2026-12-24T00:00:00.000Z", decidedBy: "作者", status: "accepted" as const, note: "" };
const incoming = `${JSON.stringify({ kind: "proposal", ...proposal })}\n`;

/** 台帳の名前・置き場・書く操作。`before` を先に置いておき、書いたあとも残ることを見る */
const ledgers: { name: string; file: string; before: string; write: () => Promise<unknown> }[] = [
  { name: "提案", file: ".aiwriter/proposals/proposals.jsonl", before: '{"kind":"old"}\n', write: () => new ProposalStore(work).propose([proposal]) },
  { name: "提案の採否", file: ".aiwriter/proposals/proposals.jsonl", before: '{"kind":"old"}\n', write: () => new ProposalStore(work).decide([decision]) },
  { name: "届いた提案", file: ".aiwriter/proposals/proposals.jsonl", before: '{"kind":"old"}\n', write: () => new ProposalStore(work).mergeIncoming(incoming) },
  { name: "校閲の鍵", file: ".aiwriter/locks/locks.jsonl", before: '{"kind":"old"}\n', write: () => new FileLockStore(work).acquire(["本文/第1話.txt"], "編集者", "editor", "") },
  { name: "届いた鍵", file: ".aiwriter/locks/locks.jsonl", before: '{"kind":"old"}\n', write: () => new FileLockStore(work).mergeIncoming('{"kind":"lock"}\n') },
  {
    name: "編集履歴",
    file: ".aiwriter/history/edits.jsonl",
    before: '{"old":1}\n',
    write: () => new EditHistory(work).append(editHistoryEntry({ time: "2026-12-24T00:00:00.000Z", actor: "author", actorName: "作者", action: "直した", file: "本文/第1話.txt", detail: "" })),
  },
  { name: "提案を出した人", file: ".aiwriter/proposals/editor-logins.jsonl", before: '{"proposalId":"a","editorLogin":"b"}\n', write: () => new ProposerLoginStore(work).remember(["c"], "kmizu") },
  { name: "誤字脱字の無視", file: ".aiwriter/cache/typo_dismissed.json", before: '["old"]\n', write: () => new TypoDismissedHistory(work).add(["new"]) },
  { name: "移す案の見送り", file: ".aiwriter/cache/narrator_move_dismissed.json", before: '["old"]\n', write: () => new NarratorMoveDismissedHistory(work).add(["new"]) },
  {
    name: "作業の記録",
    file: ".aiwriter/logs/ai_actions.log",
    before: '{"old":1}\n',
    write: () => appendAiActionLog(work, { category: "typo", action: "applied", file: "第1話.txt", line: 1, target: "a", suggestion: "b" }),
  },
  { name: "指摘の判断", file: ".aiwriter/findings.jsonl", before: '{"kind":"old"}\n', write: () => new FindingStore(work).decide([{ findingId: "f", time: "", status: "dismissed", note: "" }]) },
  { name: "採否の数", file: ".aiwriter/history/ai-verdicts.jsonl", before: '{"old":1}\n', write: () => appendVerdict(work, { time: "" } as never) },
  { name: "原稿箱の控え", file: ".aiwriter/history/outbox-imported.jsonl", before: '{"id":"old"}\n', write: () => vscodeOutboxIo(work).appendJsonLines(".aiwriter/history/outbox-imported.jsonl", [{ id: "new" }]) },
  { name: "編集者の送り先", file: ".aiwriter/editing.json", before: '{"remoteUrl":"https://github.com/a/old.git","memo":"old"}\n', write: () => writeSite(work, { editorLogin: "kmizu" }) },
  { name: "抽出した話", file: ".aiwriter/extracted.json", before: '{"old":1}\n', write: () => writeExtractedIndex(work, []) },
];

describe("読めない台帳を、空とみなして書き直さない", () => {
  for (const { name, file, before, write } of ledgers) {
    test(`${name}：読めないままなら書かず、前の中身が1字も変わらない`, async () => {
      disk.set(at(file), new TextEncoder().encode(before));
      failures.set(at(file), Infinity);
      await write().catch(() => undefined);
      expect(text(file)).toBe(before);
    });
  }

  for (const { name, file, before, write } of ledgers.filter((one) => one.file.endsWith(".jsonl"))) {
    test(`${name}：一度だけ読めなかったのなら、読み直して足す。無いなら新しく作る`, async () => {
      disk.set(at(file), new TextEncoder().encode(before));
      failures.set(at(file), 1);
      await write();
      expect(text(file).startsWith(before)).toBe(true);
      expect(text(file).length).toBeGreaterThan(before.length);

      disk.delete(at(file));
      await write();
      expect(text(file).length).toBeGreaterThan(0);
    });
  }

  test("見送った距離の復帰も、読めなければ書かない", async () => {
    const file = ".aiwriter/cache/travel_distance_dismissed.json";
    disk.set(at(file), new TextEncoder().encode('["a","b"]\n'));
    failures.set(at(file), Infinity);
    await expect(new TravelDistanceDismissedHistory(work).remove(["a"])).rejects.toThrow();
    expect(text(file)).toBe('["a","b"]\n');
  });
});

test("操作のログは、読めなければ書かずに控え、読めるようになったら前の行のうしろへ足す", async () => {
  const file = ".aiwriter/logs/actions.log";
  disk.set(at(file), new TextEncoder().encode("前の行\n"));
  useLogFile(work.folderPath);
  failures.set(at(file), Infinity);
  logLine("読めない間の行");
  await settleLogWrites();
  expect(text(file)).toBe("前の行\n");
  failures.clear();
  logLine("読めるようになった行");
  await settleLogWrites();
  useLogFile(undefined);
  expect(text(file)).toMatch(/^前の行\n.*読めない間の行\n.*読めるようになった行\n$/);
});
