import { beforeEach, describe, expect, test } from "vitest";
import { listManagedRecoveries } from "../../../src/core/atomicWrite";
import { keepUnencodable } from "../../../src/features/shiftJisSave";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { workspace } from "../support/vscodeStub";

/**
 * Shift_JIS に無い字を「〓」にする前の控え。控えは1つの原稿につき5世代で、同じ中身が並ぶと、
 * そこにしか無い前の文が枠から出て消える。
 */
const disk = new Map<string, Uint8Array>();
const EPISODE = absPath("novels", "sjis", "本文", "001.txt");

beforeEach(() => {
  disk.clear();
  workspace.fs = memoryFs(disk, { readDirectory: "nested" });
});

const textAt = (path: string): string | undefined => {
  const entry = [...disk.entries()].find(([key]) => key.toLowerCase() === path.toLowerCase());
  return entry && new TextDecoder().decode(entry[1]);
};

describe("〓にする前の控え", () => {
  test("同じ中身で何度保存しても控えは1つで、前の控えを押し出さない", async () => {
    const first = await keepUnencodable(EPISODE, "ここにしか無い前の文♡");
    const kept = await keepUnencodable(EPISODE, "かきくけ♡");
    for (let round = 0; round < 6; round += 1) {
      expect(await keepUnencodable(EPISODE, "かきくけ♡")).toBe(kept);
    }
    expect((await listManagedRecoveries(EPISODE)).map((entry) => entry.path)).toEqual([kept, first]);
    expect(textAt(first!)).toBe("ここにしか無い前の文♡");
    expect(textAt(kept!)).toBe("かきくけ♡");
  });

  test("いちばん新しい控えが別の中身なら、古い控えに同じ中身があっても新しく写す", async () => {
    const first = await keepUnencodable(EPISODE, "甲♡");
    await keepUnencodable(EPISODE, "乙♡");
    const again = await keepUnencodable(EPISODE, "甲♡");
    expect(again).not.toBe(first);
    expect(textAt(again!)).toBe("甲♡");
  });

  test("いちばん新しい控えを読めない・消されているときは、在ると言わずに写す", async () => {
    const gone = await keepUnencodable(EPISODE, "甲♡");
    const key = [...disk.keys()].find((one) => one.toLowerCase() === gone!.toLowerCase())!;
    disk.delete(key);
    const next = await keepUnencodable(EPISODE, "甲♡");
    expect(textAt(next!)).toBe("甲♡");

    const read = workspace.fs.readFile;
    workspace.fs.readFile = (async (uri: { fsPath: string }) => {
      if (uri.fsPath.toLowerCase() === next!.toLowerCase()) throw new Error("ほかのアプリが使用中です");
      return read(uri as never);
    }) as typeof read;
    const other = await keepUnencodable(EPISODE, "甲♡");
    expect(other).not.toBe(next);
    expect(textAt(other!)).toBe("甲♡");
  });
});
