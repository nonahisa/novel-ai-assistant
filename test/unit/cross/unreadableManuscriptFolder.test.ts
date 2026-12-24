import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import type { AIRegistry } from "../../../src/ai/registry";
import type { WorkEntry } from "../../../src/models/types";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { refuseListing } from "../support/unreadableFolder";
import { scanWork } from "../../../src/core/scanner";
import { exportEpub, exportEpubForRequest } from "../../../src/features/exportEpub";
import { exportNeopageImport } from "../../../src/features/exportNeopageImport";
import { exportPdf, exportPdfForRequest } from "../../../src/features/exportPdf";
import { vscodeOutboxIo } from "../../../src/features/importOutboxInbox";
import { postNewEpisode } from "../../../src/features/postingKit";

/**
 * 本文の下のフォルダーを読めないとき、**中の話を「無い」とみなさない**（設計書5.4.1
 * 「読めないフォルダーを、無いとみなさない」。2026-12-24 の点検）。
 *
 * 作品は3話。第1話は `本文/第1章`、第2・3話は `本文/第2章` にあり、第2章の一覧だけが失敗する。
 * 直す前は、第1話だけの本を「書き出しました」と言い、新話投稿は「未投稿の話はありません」と言った。
 */

const work: WorkEntry = {
  id: "work_unreadable",
  title: "氷の街",
  folderPath: absPath("novels", "work"),
  registeredAt: "2026-12-24T00:00:00.000Z",
};

const disk = new Map<string, Uint8Array>();
const shown: string[] = [];
let refused = true;

const at = (relative: string): string => Uri.file(path.join(work.folderPath, relative)).fsPath;
function put(relative: string, text: string): void {
  disk.set(at(relative), new TextEncoder().encode(text));
}
/** 書き出したもの（`.aiwriter/exports` の中） */
const exported = (): string[] => [...disk.keys()].filter((name) => name.startsWith(at(path.join(".aiwriter", "exports"))));

beforeEach(() => {
  disk.clear();
  shown.length = 0;
  refused = true;
  workspace.fs = memoryFs(disk, {
    fileStat: { type: 1, mtime: Date.UTC(2026, 11, 24), size: 1 },
    folderStat: { type: 2, mtime: 0, size: 0 },
    readDirectory: "nested",
  });
  refuseListing((folder) => refused && folder === at(path.join("本文", "第2章")));
  const record = async (message: string): Promise<undefined> => {
    shown.push(message);
    return undefined;
  };
  Object.assign(window, {
    showInformationMessage: record,
    showWarningMessage: record,
    showErrorMessage: record,
    showQuickPick: async () => undefined,
    showSaveDialog: async () => Uri.file(absPath("novels", "outbox", "ネオページ.txt")),
  });
  put("本文/第1章/001.txt", "　一話目。\n");
  put("本文/第2章/002.txt", "　二話目。\n");
  put("本文/第2章/003.txt", "　三話目。\n");
});

/** 知らせの全部に、済んでいないことと、読めなかった場所と、ずっと読めないときの抜け方が書いてある */
function expectStopped(text: string, notDone: string): void {
  expect(text).toContain(notDone);
  expect(text).toContain("少し待ってから、もう一度お試しください。");
  expect(text).toContain("続くときは、そのフォルダーの権限を直すか、");
  expect(text).toContain("本文/第2章");
}

describe("書き出しは、始める前に止める", () => {
  test("EPUB：3話中1話の本を「書き出しました」と言わない", async () => {
    await exportEpub(work);

    expect(shown.join("\n")).not.toContain("EPUBを書き出しました");
    expect(exported()).toEqual([]);
    expectStopped(shown.join("\n"), "書き出していません");
  });

  test("EPUB（外部のAIの依頼）も、理由を返して止まる", async () => {
    const result = await exportEpubForRequest(work);
    expect(result.ok).toBe(false);
    expectStopped(result.ok ? "" : result.reason, "書き出していません");
  });

  test("EPUB：読めるようになれば、3話とも入る（止めっぱなしにしない）", async () => {
    refused = false;
    await exportEpub(work);
    expect(shown.join("\n")).toContain("EPUBを書き出しました（3話）");
  });

  test("PDF：紙を選ばせる前に止める", async () => {
    await exportPdf(work);
    expectStopped(shown.join("\n"), "書き出していません");
  });

  test("PDF（外部のAIの依頼）：1話だけの PDF を作らない", async () => {
    const result = await exportPdfForRequest(work);
    expect(result.ok).toBe(false);
    expect(exported()).toEqual([]);
    expectStopped(result.ok ? "" : result.reason, "書き出していません");
  });

  test("ネオページ：1話だけの取込用ファイルを作らない", async () => {
    await exportNeopageImport(work, [work.folderPath]);
    expect(disk.has(Uri.file(absPath("novels", "outbox", "ネオページ.txt")).fsPath)).toBe(false);
    expectStopped(shown.join("\n"), "書き出していません");
  });
});

describe("新話投稿", () => {
  beforeEach(() => {
    put(
      "設定/投稿状態.json",
      JSON.stringify({
        schemaVersion: "1",
        rankings: [],
        sites: [{ site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/1/episodes/new" }],
        posts: [{ episodePath: "本文/第1章/001.txt", site: "kakuyomu", postedAt: "2026-12-01T00:00:00.000Z" }],
      })
    );
  });

  test("第2話・第3話があるのに「未投稿の話はありません」と言わない", async () => {
    const result = await postNewEpisode(work, {} as unknown as AIRegistry);
    expect(shown.join("\n")).not.toContain("未投稿の話はありません");
    expectStopped(shown.join("\n"), "投稿を始めていません");
    expect(result).toEqual({ changed: false, postedNew: false });
  });
});

describe("「無い」をもとに、片づける・数える所", () => {
  test("出先の原稿箱：読めない話を「本文のファイルではありません」と断って片づけない", async () => {
    await expect(vscodeOutboxIo(work).listBodyFiles()).rejects.toThrow("本文/第2章");
  });

});

describe("走査の結果", () => {
  test("読めなかったフォルダーを持って帰る。読める話は今までどおり並ぶ", async () => {
    const scan = await scanWork(work);
    expect(scan.episodes.map((episode) => episode.fileName)).toEqual(["001.txt"]);
    expect(scan.unreadableFolders).toEqual([path.join(work.folderPath, "本文", "第2章")]);
  });

  test("ふつうの作品では空", async () => {
    refused = false;
    const scan = await scanWork(work);
    expect(scan.episodes).toHaveLength(3);
    expect(scan.unreadableFolders).toEqual([]);
  });

  test("「本文」そのものを読めなくても、作品の直下へ切り替えない（新しい話を外へ置かない）", async () => {
    refuseListing((folder) => folder === at("本文"));
    put("001.txt", "　直下に残っている古い写し。\n");
    const scan = await scanWork(work);
    expect(scan.manuscriptDir).toBe(path.join(work.folderPath, "本文"));
    expect(scan.unreadableFolders).toEqual([path.join(work.folderPath, "本文")]);
  });

  test.each(["System Volume Information", "$RECYCLE.BIN", "$Recycle.Bin"])(
    "ドライブの直下を作品にしていても、Windows の「%s」で止まり続けない",
    async (name) => {
      disk.clear();
      put("001.txt", "　一話目。\n");
      put(`${name}/S-1-5-18/002.txt`, "　捨てた写し。\n");
      refuseListing((folder) => folder === at(name));
      const scan = await scanWork(work);
      expect(scan.episodes.map((episode) => episode.fileName)).toEqual(["001.txt"]);
      expect(scan.unreadableFolders).toEqual([]);
    }
  );
});
