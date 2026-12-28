/**
 * 「以前のバージョン」フォルダー（変換前の写し。設計書6.70.4）が、どの走査にも話として入らないこと。
 *
 * 写しの名前は「第1話 出会い（変換前 …）.txt」のように話数が読めるので、1か所でも外し忘れると、同じ話が2つある
 * 状態になる（字数が倍になる・AI へ2回送る・書き出しに変換前の原稿が混ざる）。
 * **作品の形は2つとも見る**——本文フォルダーのある作品と、原稿を直下に置く作品（作品の根を歩く）。
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { parseEpisodeFileName } from "../../../src/core/episodeParser";
import { setFileReaderForTests, vscodeFileReaderForTests } from "../../../src/core/fileRead";
import { isEpisodeFilePath } from "../../../src/core/imeFrequent";
import { isBodyChangePath } from "../../../src/core/manuscriptChangePaths";
import { isEpisodeBodyRelPath } from "../../../src/core/episodeRenameDrift";
import { join } from "../../../src/core/paths";
import { PREVIOUS_VERSIONS_DIR, previousVersionFileNames } from "../../../src/core/previousVersions";
import { scanWork } from "../../../src/core/scanner";
import { countEpisodeFiles, scanCollection } from "../../../src/core/workCollection";
import { IGNORED_PATHS, workPaths } from "../../../src/core/workRegistry";
import { SKIPPED_ENTRIES, shouldSkip } from "../../../src/core/libraryMerge";
import { inspectWorkZip } from "../../../src/core/workZip";
import { copyForEditor } from "../../../src/features/shareWithEditor";
import { WorkFolderWatchers } from "../../../src/features/workFolderWatch";
import type { FolderWatchHub } from "../../../src/features/folderWatchHub";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { FileType, Uri, workspace } from "../support/vscodeStub";

const work: WorkEntry = {
  id: "w",
  title: "台本",
  folderPath: absPath("novels", "台本"),
  registeredAt: "2026-12-10T00:00:00.000Z",
};
const COPY = previousVersionFileNames("第1話 出会い.txt", new Date(2026, 11, 10, 8, 12))[0];
const COPY_REL = `${PREVIOUS_VERSIONS_DIR}/${COPY}`;

let disk: Map<string, Uint8Array>;

function put(relative: string, text = "○駅前\n"): void {
  disk.set(
    Uri.file(join(work.folderPath, ...relative.split("/"))).fsPath,
    new TextEncoder().encode(text)
  );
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

test("写しの名前は話数が読める（外し忘れると話になる、という前提）", () => {
  expect(parseEpisodeFileName(COPY).chapterStart).toBe(1);
});

describe("作品の走査（話の一覧・字数・検査・書き出しの元）", () => {
  for (const [shape, episode] of [
    ["本文フォルダーのある作品", "本文/第1話 出会い.txt"],
    ["原稿を直下に置く作品", "第1話 出会い.txt"],
  ] as const) {
    test(`${shape}：写しは話に数えず、字数も増えない`, async () => {
      put(episode, "○駅前\n太郎「やあ」\n");
      const before = await scanWork(work);
      put(COPY_REL, "◯駅前\n太郎：やあ\n");
      const after = await scanWork(work);
      expect(after.episodes.map((entry) => entry.fileName)).toEqual(["第1話 出会い.txt"]);
      expect(after.stats).toEqual(before.stats);
      expect(after.manuscriptDir).toBe(before.manuscriptDir);
    });
  }

  test("本文フォルダーが空で、直下に写ししか無い作品を「原稿を直下に置く作品」と取り違えない", async () => {
    put("本文/メモ.json", "{}");
    put(COPY_REL);
    const found = await scanWork(work);
    expect(found.episodes).toEqual([]);
    expect(found.manuscriptDir).toBe(join(work.folderPath, "本文"));
  });
});

describe("外すのは作品フォルダーの直下だけ", () => {
  const CHAPTER = `本文/${PREVIOUS_VERSIONS_DIR}/第2話 帰り道.txt`;

  test("本文フォルダーの中にある同じ名前の章フォルダーの話は、今までどおり見える", async () => {
    put("本文/第1話 出会い.txt");
    put(CHAPTER);
    put(COPY_REL);
    const found = await scanWork(work);
    expect(found.episodes.map((entry) => entry.fileName)).toEqual(["第1話 出会い.txt", "第2話 帰り道.txt"]);
    expect(await countEpisodeFiles(work.folderPath)).toBe(2);
  });

  test("ほかの見分けも、深い所の同じ名前のフォルダーは話とみなす", () => {
    const settings = workPaths(work).settings;
    expect(isEpisodeBodyRelPath(CHAPTER)).toBe(true);
    expect(isBodyChangePath(CHAPTER)).toBe(true);
    expect(isEpisodeFilePath(work.folderPath, settings, join(work.folderPath, ...CHAPTER.split("/")))).toBe(true);
  });

  test("同期の件数は、書庫の中の作品（置き場の根からの道）の写しも数えない", () => {
    expect(isBodyChangePath(`台本/${COPY_REL}`)).toBe(false);
    expect(isBodyChangePath(`台本/${CHAPTER}`)).toBe(true);
  });

  test("書庫の根を作品として登録していても、中の作品の写しを話に数えない（同じ名前の章の話は数える）", async () => {
    put("作品B/本文/第1話 出会い.txt");
    put(`作品B/${COPY_REL}`);
    put(`作品B/${PREVIOUS_VERSIONS_DIR}/第2話 帰り道.txt`);
    const found = await scanWork(work);
    expect(found.episodes.map((entry) => entry.fileName)).toEqual(["第1話 出会い.txt", "第2話 帰り道.txt"]);
    expect(isEpisodeBodyRelPath(`作品B/${COPY_REL}`)).toBe(false);
    expect(isEpisodeFilePath(work.folderPath, workPaths(work).settings, join(work.folderPath, "作品B", PREVIOUS_VERSIONS_DIR, COPY))).toBe(false);
  });

  test("2作品以上を固めた ZIP でも、写しを話にしない", () => {
    const bytes = zipSync({
      "作品A/第1話 出会い.txt": strToU8("○駅前\n"),
      "作品B/第1話 別れ.txt": strToU8("○駅前\n"),
      [`作品B/${COPY_REL}`]: strToU8("◯駅前\n"),
    });
    const found = inspectWorkZip(bytes, "二作.zip");
    expect(found.files).toHaveLength(2);
    expect(found.skipped).toEqual([`作品B/${COPY_REL}`]);
  });

  test("名前の字の組み方が違っても（Mac の NFD）同じフォルダーと見る", async () => {
    const nfd = PREVIOUS_VERSIONS_DIR.normalize("NFD");
    expect(nfd).not.toBe(PREVIOUS_VERSIONS_DIR);
    put("第1話 出会い.txt");
    put(`${nfd}/${COPY}`);
    expect((await scanWork(work)).episodes).toHaveLength(1);
    expect(isEpisodeBodyRelPath(`${nfd}/${COPY}`)).toBe(false);
    expect(isBodyChangePath(`${nfd}/${COPY.normalize("NFD")}`)).toBe(false);
    expect((await scanCollection(work.folderPath, () => false)).kind).toBe("single_work");
  });
});

describe("同期の退避から取り出した文（設計書5.5.18 ①）も、変換前の写しと同じに外す", () => {
  const TAKEN = previousVersionFileNames("第1話 出会い.txt", new Date(2026, 11, 24, 3, 36), 2, "退避の文");

  test("名前に、いつの退避かが入る。話数は読める（外し忘れると話になる）", () => {
    expect(TAKEN).toEqual([
      "第1話 出会い（退避の文 2026-12-24 0336）.txt",
      "第1話 出会い（退避の文 2026-12-24 0336 2）.txt",
    ]);
    expect(parseEpisodeFileName(TAKEN[0]).chapterStart).toBe(1);
  });

  test.each(TAKEN)("%s は、作品からの道でも書庫の根からの道でも話に数えない", async (name) => {
    const relative = `${PREVIOUS_VERSIONS_DIR}/${name}`;
    put("作品B/第1話 出会い.txt");
    put(relative);
    put(`作品B/${relative}`);
    expect((await scanWork(work)).episodes).toHaveLength(1);
    for (const one of [relative, `作品B/${relative}`]) {
      expect(isBodyChangePath(one)).toBe(false);
      expect(isEpisodeBodyRelPath(one)).toBe(false);
      expect(isEpisodeFilePath(work.folderPath, workPaths(work).settings, join(work.folderPath, ...one.split("/")))).toBe(false);
    }
    const bytes = zipSync({
      "作品A/第1話 出会い.txt": strToU8("○駅前\n"),
      "作品B/第1話 別れ.txt": strToU8("○駅前\n"),
      [`作品B/${relative}`]: strToU8("◯駅前\n"),
    });
    expect(inspectWorkZip(bytes, "二作.zip").skipped).toEqual([`作品B/${relative}`]);
  });
});

test("書庫の走査：写しのフォルダーを子の作品にしない・登録前の話数にも数えない", async () => {
  put("第1話 出会い.txt");
  put(COPY_REL);
  expect((await scanCollection(work.folderPath, () => false)).kind).toBe("single_work");
  expect(await countEpisodeFiles(work.folderPath)).toBe(1);
});

test("同期のあとの「本文が更新されました」に数えない", () => {
  expect(isBodyChangePath("第1話 出会い.txt")).toBe(true);
  expect(isBodyChangePath(COPY_REL)).toBe(false);
});

test("話の改名の追従：写しを話の場所とみなさない", () => {
  expect(isEpisodeBodyRelPath("第1話 出会い.txt")).toBe(true);
  expect(isEpisodeBodyRelPath(COPY_REL)).toBe(false);
});

test("Rittoku IME の常用語の数え直しの合図にしない", () => {
  const settings = workPaths(work).settings;
  expect(isEpisodeFilePath(work.folderPath, settings, join(work.folderPath, "第1話 出会い.txt"))).toBe(true);
  expect(
    isEpisodeFilePath(work.folderPath, settings, join(work.folderPath, PREVIOUS_VERSIONS_DIR, COPY))
  ).toBe(false);
});

test("作品フォルダーの見張り：写しが増えても数え直さない（作品が同じ名前のフォルダーの下にあっても見張る）", () => {
  vi.useFakeTimers();
  try {
    const fire: Array<(filePath: string) => void> = [];
    const hub = {
      subscribe: (entry: { onEvent(kind: string, uri: unknown, filePath: string): void }) => {
        fire.push((filePath) => entry.onEvent("create", undefined, filePath));
        return { dispose: () => undefined };
      },
    } as unknown as FolderWatchHub;
    const changed: string[][] = [];
    const watchers = new WorkFolderWatchers((_work, files) => changed.push([...files]), hub);
    const nested = { ...work, id: "n", folderPath: absPath(PREVIOUS_VERSIONS_DIR, "作品") };
    watchers.sync([work, nested]);
    fire[0](join(work.folderPath, PREVIOUS_VERSIONS_DIR, COPY));
    vi.advanceTimersByTime(1000);
    expect(changed).toEqual([]);
    const episode = join(nested.folderPath, "第1話 出会い.txt");
    fire[1](episode);
    vi.advanceTimersByTime(1000);
    expect(changed).toEqual([[episode]]);
  } finally {
    vi.useRealTimers();
  }
});

test("編集部へ渡す写しに入れない（原稿を直下に置く作品）", async () => {
  put("第1話 出会い.txt");
  put(COPY_REL);
  const destination = absPath("share", "台本");
  await copyForEditor(workPaths(work), destination, undefined, undefined);
  const copied = [...disk.keys()].filter((key) => key.startsWith(Uri.file(destination).fsPath));
  expect(copied.some((key) => key.endsWith("第1話 出会い.txt"))).toBe(true);
  expect(copied.filter((key) => key.includes(PREVIOUS_VERSIONS_DIR))).toEqual([]);
});

test("ZIP の取り込み：作品フォルダーごと固めた ZIP の写しを話にしない（取り込まないものとして名前を出す）", () => {
  const bytes = zipSync({
    "台本/第1話 出会い.txt": strToU8("○駅前\n"),
    [`台本/${COPY_REL}`]: strToU8("◯駅前\n"),
  });
  const found = inspectWorkZip(bytes, "台本.zip");
  expect(found.files.map((file) => file.name)).toEqual(["第1話 出会い.txt"]);
  expect(found.skipped).toEqual([COPY_REL]);
});

test("GitHub の同期と、書庫へのまとめ直しには入る（外す一覧に足さない）", () => {
  expect(IGNORED_PATHS.filter((entry) => entry.includes(PREVIOUS_VERSIONS_DIR))).toEqual([]);
  expect((SKIPPED_ENTRIES as readonly string[]).includes(PREVIOUS_VERSIONS_DIR)).toBe(false);
  expect(shouldSkip(COPY_REL)).toBe(false);
});
