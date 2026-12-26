import { mkdir, mkdtemp, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { setOneStepReplaceForTests, setWriteObserver } from "../../../src/core/atomicWrite";
import { readTextFile, writeTextFilePreservingFormat } from "../../../src/core/textFile";
import { FileSystemError, FileType, Uri, workspace } from "../support/vscodeStub";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * 本文を書き戻している最中に、原稿のファイルが「無い」瞬間を作らない（本物のディスク。設計書5.4）。
 *
 * ノートPCの画面テスト memoFixSameLine が、［直す］のあとに空の本文を読んで落ちた（2026-12-23）。
 * 「控えへ写す → 消す → 作り直す」の、消してから作り直すまでの間に読んでいた。
 */

let dir = "";
let episode = "";
/** `workspace.fs` の書き込みの前に挟む（控えを写している間に外で何かが起きた形を作る） */
let onWrite: ((filePath: string) => Promise<void>) | undefined;
let deleted: string[] = [];
let looks = 0;
let missing = 0;

const BEFORE = "　兄ががそう言った。\n零時を指していた。\n";
const AFTER = "　姉がそう言った。\n零時を指していた。\n";

const wrap = async <T>(work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new FileSystemError("missing", "FileNotFound");
    throw error;
  }
};
/** ファイル操作のたびに、原稿の名前がフォルダーに載っているかを見る（時間の揺れに頼らない） */
const look = async (): Promise<void> => {
  looks += 1;
  if (!(await stat(episode).then(() => true, () => false))) missing += 1;
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bodyOne_"));
  await mkdir(join(dir, "本文"));
  episode = join(dir, "本文", "001.txt");
  await writeFile(episode, BEFORE);
  onWrite = undefined;
  deleted = [];
  looks = 0;
  missing = 0;
  workspace.textDocuments = [];
  workspace.fs = {
    createDirectory: async (uri: { fsPath: string }) => void (await mkdir(uri.fsPath, { recursive: true })),
    readDirectory: async (uri: { fsPath: string }) =>
      (await wrap(readdir(uri.fsPath, { withFileTypes: true }))).map((entry) => [
        entry.name,
        entry.isDirectory() ? FileType.Directory : FileType.File,
      ]),
    stat: async (uri: { fsPath: string }) => wrap(stat(uri.fsPath)),
    readFile: async (uri: { fsPath: string }) => {
      await look();
      return new Uint8Array(await wrap(readFile(uri.fsPath)));
    },
    writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
      await look();
      await writeFile(uri.fsPath, bytes);
      await onWrite?.(uri.fsPath);
    },
    rename: async (from: { fsPath: string }, to: { fsPath: string }) => {
      await look();
      await mkdir(dirname(to.fsPath), { recursive: true });
      await rename(from.fsPath, to.fsPath);
    },
    delete: async (uri: { fsPath: string }) => {
      deleted.push(uri.fsPath.toLowerCase());
      await wrap(unlink(uri.fsPath));
      await look();
    },
  } as never;
  setOneStepReplaceForTests(undefined);
});

afterEach(async () => {
  setOneStepReplaceForTests(false);
  workspace.textDocuments = [];
  await removeTempFolderAsync(dir);
});

async function writeAfter() {
  const original = await readTextFile(episode);
  return writeTextFilePreservingFormat(episode, AFTER, original, original.hash);
}
const listAll = async (): Promise<string[]> => (await readdir(dir, { recursive: true })).map(String);
const keeps = async (): Promise<string[]> => (await listAll()).filter((name) => name.endsWith(".bak"));
const temporaries = async (): Promise<string[]> => (await listAll()).filter((name) => name.endsWith(".tmp"));

describe("本文の書き戻し（本物のディスク）", () => {
  test("書き終わるまで、原稿のファイルが無い瞬間が一度も無い", async () => {
    const result = await writeAfter();

    expect(result).toMatchObject({ ok: true });
    expect(await readFile(episode, "utf8")).toBe(AFTER);
    expect(looks).toBeGreaterThan(3);
    expect(missing).toBe(0);
    expect(deleted).not.toContain(episode.toLowerCase());
    // 書き換える前の原稿は、控えに1つ残る
    const kept = await keeps();
    expect(kept).toHaveLength(1);
    expect(await readFile(join(dir, kept[0]), "utf8")).toBe(BEFORE);
    expect(await temporaries()).toEqual([]);
  });

  test("1手の入れ替えが使えない場所では、今までの道で書く", async () => {
    setOneStepReplaceForTests(false);
    const result = await writeAfter();

    expect(result).toMatchObject({ ok: true });
    expect(await readFile(episode, "utf8")).toBe(AFTER);
    expect(deleted).toContain(episode.toLowerCase());
    expect(await keeps()).toHaveLength(1);
    expect(await temporaries()).toEqual([]);
  });

  test("新しい中身を書けないとき（空き不足など）は、原稿を消さずに止め、控えも一時ファイルも残さない", async () => {
    const base = workspace.fs.writeFile as unknown as (uri: { fsPath: string }, bytes: Uint8Array) => Promise<void>;
    for (const broken of ["throws", "short"] as const) {
      workspace.fs.writeFile = (async (uri: { fsPath: string }, bytes: Uint8Array) => {
        if (uri.fsPath.includes(".novelai-recovery")) return base(uri, bytes);
        if (broken === "throws") throw new Error("ENOSPC");
        return base(uri, bytes.slice(0, 3));
      }) as never;
      expect(await writeAfter()).toMatchObject({ ok: false, reason: "path_conflict", detail: expect.stringContaining("元のまま") });
      expect(await readFile(episode, "utf8")).toBe(BEFORE);
      expect(await keeps()).toEqual([]);
      expect(await temporaries()).toEqual([]);
    }
  });

  test("ほかのアプリが掴んでいて消せないときをくり返しても、控えが増えない", async () => {
    setOneStepReplaceForTests(false);
    const base = workspace.fs.delete as unknown as (uri: { fsPath: string }) => Promise<void>;
    workspace.fs.delete = (async (uri: { fsPath: string }) => {
      if (uri.fsPath.toLowerCase() === episode.toLowerCase()) throw new Error("EBUSY");
      return base(uri);
    }) as never;
    for (let i = 0; i < 4; i += 1) {
      expect(await writeAfter()).toMatchObject({ ok: false, reason: "path_conflict", detail: expect.stringContaining("ほかのアプリ") });
    }
    expect(await readFile(episode, "utf8")).toBe(BEFORE);
    expect(await keeps()).toEqual([]);
  });

  test("外で変わっていて断ったときは「自分の書き込み」の印を付けない。書いたときは付ける", async () => {
    const marked: string[] = [];
    setWriteObserver((filePath) => marked.push(filePath));
    try {
      const own = () => marked.filter((filePath) => filePath === episode).length;
      onWrite = async () => {
        onWrite = undefined;
        await writeFile(episode, `${BEFORE}外\n`);
      };
      expect(await writeAfter()).toMatchObject({ ok: false });
      expect(own()).toBe(0);
      expect(await writeAfter()).toMatchObject({ ok: true });
      expect(own()).toBeGreaterThan(0);
    } finally {
      setWriteObserver(undefined);
    }
  });

  for (const oneStep of [undefined, false] as const) {
    const road = oneStep === undefined ? "1手の道" : "今までの道";

    test(`${road}：入れ替える直前に外で書かれた字を残し、書き換えない`, async () => {
      setOneStepReplaceForTests(oneStep);
      const outside = `${BEFORE}外で足した一行\n`;
      onWrite = async () => {
        onWrite = undefined;
        await writeFile(episode, outside);
      };

      expect(await writeAfter()).toEqual({ ok: false, reason: "modified_externally" });
      expect(await readFile(episode, "utf8")).toBe(outside);
      // 変わる前の写しになりうるので、控えは残す
      expect(await keeps()).toHaveLength(1);
      expect(await temporaries()).toEqual([]);
    });

    test(`${road}：未保存の字で止めるのをくり返しても、控えが増えない（前の版を押し出さない）`, async () => {
      setOneStepReplaceForTests(oneStep);
      for (let i = 0; i < 4; i += 1) {
        workspace.textDocuments = [];
        onWrite = async () => {
          workspace.textDocuments = [{ uri: Uri.file(episode), isDirty: true, getText: () => `${BEFORE}あ` }] as never;
        };
        expect(await writeAfter()).toEqual({ ok: false, reason: "unsaved_changes" });
        expect(await readFile(episode, "utf8")).toBe(BEFORE);
      }
      expect(await keeps()).toEqual([]);
      expect(await temporaries()).toEqual([]);
    });

    test(`${road}：外で消された原稿を、元の場所に作り直さない`, async () => {
      setOneStepReplaceForTests(oneStep);
      onWrite = async () => {
        onWrite = undefined;
        await unlink(episode);
      };

      expect(await writeAfter()).toEqual({ ok: false, reason: "modified_externally" });
      expect(await stat(episode).then(() => true, () => false)).toBe(false);
      expect(await keeps()).toHaveLength(1);
      expect(await temporaries()).toEqual([]);
    });
  }
});
