/**
 * 修行の1本（設計書6.110.3）が、どの走査にも作品や話として入らないこと。
 *
 * 置き場は書庫の `修行/`。ふつうの書庫では作品の外だが、**書庫の根そのものを作品として登録した形**では
 * 走査が `修行/` の中まで歩くので、外し忘れると練習の字数が作品の字数・執筆統計に入る。
 * 「修行」という名前の作品や章フォルダーの話は、今までどおり数える。
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { setFileReaderForTests, vscodeFileReaderForTests } from "../../../src/core/fileRead";
import { isEpisodeFilePath } from "../../../src/core/imeFrequent";
import { isBodyChangePath } from "../../../src/core/manuscriptChangePaths";
import { isEpisodeBodyRelPath } from "../../../src/core/episodeRenameDrift";
import { join } from "../../../src/core/paths";
import { PRACTICE_DIR, practiceFileNames } from "../../../src/core/practiceFile";
import { scanWork } from "../../../src/core/scanner";
import { findUnregisteredWorks } from "../../../src/core/unregisteredWorks";
import { scanCollection } from "../../../src/core/workCollection";
import { workPaths } from "../../../src/core/workRegistry";
import { inspectWorkZip } from "../../../src/core/workZip";
import { copyForEditor } from "../../../src/features/shareWithEditor";
import { WorkFolderWatchers } from "../../../src/features/workFolderWatch";
import type { FolderWatchHub } from "../../../src/features/folderWatchHub";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { FileType, Uri, workspace } from "../support/vscodeStub";

/** 書庫の根。下の試験の一部では、これ自身を作品として登録する */
const LIBRARY = absPath("novels");
const rootWork: WorkEntry = {
  id: "root",
  title: "書庫まるごと",
  folderPath: LIBRARY,
  registeredAt: "2026-12-10T00:00:00.000Z",
};
const NAME = practiceFileNames("opening", "落とし物", new Date(2026, 8, 23, 14, 30))[0];
const PRACTICE = `${PRACTICE_DIR}/${NAME}`;

let disk: Map<string, Uint8Array>;

function put(relative: string, text = "本文です。\n"): void {
  disk.set(Uri.file(join(LIBRARY, ...relative.split("/"))).fsPath, new TextEncoder().encode(text));
}

beforeEach(() => {
  disk = new Map();
  workspace.getConfiguration = () => ({
    get: <T>(_key: string, defaultValue: T): T => defaultValue,
  });
  workspace.fs = {
    ...memoryFs(disk, {
      readDirectory: "nested",
      fileStat: { type: FileType.File },
      folderStat: { type: FileType.Directory },
    }),
    copy: async (from: { fsPath: string }, to: { fsPath: string }) => {
      for (const [key, bytes] of [...disk]) {
        if (!key.startsWith(from.fsPath)) continue;
        const rest = key.slice(from.fsPath.length);
        if (rest === "" || /^[\\/]/.test(rest)) disk.set(to.fsPath + rest, bytes);
      }
    },
  } as unknown as typeof workspace.fs;
  setFileReaderForTests(vscodeFileReaderForTests());
});

afterEach(() => setFileReaderForTests(undefined));

describe("書庫の走査", () => {
  beforeEach(() => {
    put("作品A/本文/第1話 出会い.md");
    put("作品B/第1話 別れ.txt");
    put(PRACTICE);
    put(`${PRACTICE_DIR}/記録.json`, "{}");
  });

  test("「修行」は作品の候補に出ない", async () => {
    const scan = await scanCollection(LIBRARY, () => false);
    expect(scan.kind).toBe("collection");
    expect(scan.kind === "collection" && scan.works.map((work) => work.title)).toEqual(["作品A", "作品B"]);
  });

  test("「未登録の作品があります」にも出ない", async () => {
    const found = await findUnregisteredWorks([{ folderPath: join(LIBRARY, "作品A") }]);
    expect(found.map((work) => work.title)).toEqual(["作品B"]);
  });

  test("「修行」という名前の本物の作品は、今までどおり見つかる", async () => {
    put(`${PRACTICE_DIR}/第1話 弟子入り.txt`);
    const scan = await scanCollection(LIBRARY, () => false);
    expect(scan.kind === "collection" && scan.works.map((work) => work.title)).toContain(PRACTICE_DIR);
  });
});

describe("書庫の根を作品として登録している形", () => {
  test("修行の1本は話に数えず、字数も増えない（「修行」という名前の章の話は数える）", async () => {
    put("第1話 出会い.txt");
    put(`${PRACTICE_DIR}/第2話 弟子入り.txt`);
    const before = await scanWork(rootWork);
    expect(before.episodes).toHaveLength(2);
    put(PRACTICE);
    const after = await scanWork(rootWork);
    expect(after.episodes.map((entry) => entry.fileName)).toEqual(["第1話 出会い.txt", "第2話 弟子入り.txt"]);
    expect(after.stats).toEqual(before.stats);
  });

  test("修行の1本しか無いとき、「原稿を直下に置く作品」と取り違えない", async () => {
    put("本文/メモ.json", "{}");
    put(PRACTICE);
    const found = await scanWork(rootWork);
    expect(found.episodes).toEqual([]);
    expect(found.manuscriptDir).toBe(join(LIBRARY, "本文"));
  });

  test("IME の常用語・改名の追従・同期の「本文が更新されました」にも入らない", () => {
    const settings = workPaths(rootWork).settings;
    expect(isEpisodeFilePath(LIBRARY, settings, join(LIBRARY, PRACTICE_DIR, NAME))).toBe(false);
    expect(isEpisodeFilePath(LIBRARY, settings, join(LIBRARY, PRACTICE_DIR, "第2話 弟子入り.txt"))).toBe(true);
    expect(isEpisodeBodyRelPath(PRACTICE)).toBe(false);
    expect(isEpisodeBodyRelPath(`${PRACTICE_DIR}/第2話 弟子入り.txt`)).toBe(true);
    expect(isBodyChangePath(PRACTICE)).toBe(false);
    expect(isBodyChangePath(PRACTICE.normalize("NFD"))).toBe(false);
    expect(isBodyChangePath(`${PRACTICE_DIR}/第2話 弟子入り.txt`)).toBe(true);
  });

  test("見張り：修行の1本が変わっても、話の一覧を数え直さない", () => {
    vi.useFakeTimers();
    try {
      const fire: Array<(filePath: string) => void> = [];
      const hub = {
        subscribe: (entry: { onEvent(kind: string, uri: unknown, filePath: string): void }) => {
          fire.push((filePath) => entry.onEvent("change", undefined, filePath));
          return { dispose: () => undefined };
        },
      } as unknown as FolderWatchHub;
      const changed: string[][] = [];
      new WorkFolderWatchers((_work, files) => changed.push([...files]), hub).sync([rootWork]);
      fire[0](join(LIBRARY, PRACTICE_DIR, NAME));
      vi.advanceTimersByTime(1000);
      expect(changed).toEqual([]);
      fire[0](join(LIBRARY, "第1話 出会い.txt"));
      vi.advanceTimersByTime(1000);
      expect(changed).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("編集部へ渡す写しに入れない", async () => {
    put("第1話 出会い.txt");
    put(PRACTICE);
    const destination = absPath("share", "書庫まるごと");
    await copyForEditor(workPaths(rootWork), destination, undefined, undefined);
    const copied = [...disk.keys()].filter((key) => key.startsWith(Uri.file(destination).fsPath));
    expect(copied.some((key) => key.endsWith("第1話 出会い.txt"))).toBe(true);
    expect(copied.filter((key) => key.includes(PRACTICE_DIR))).toEqual([]);
  });

  test("書庫ごと固めた ZIP を取り込んでも、話にしない", () => {
    const bytes = zipSync({
      "書庫/第1話 出会い.txt": strToU8("本文です。\n"),
      [`書庫/${PRACTICE}`]: strToU8("練習です。\n"),
    });
    const found = inspectWorkZip(bytes, "書庫.zip");
    expect(found.files.map((file) => file.name)).toEqual(["第1話 出会い.txt"]);
    expect(found.skipped).toEqual([PRACTICE]);
  });
});
