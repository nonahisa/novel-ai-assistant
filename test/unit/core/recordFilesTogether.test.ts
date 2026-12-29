import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createAbilityStore } from "../../../src/core/abilityStore";
import { CharacterStore } from "../../../src/core/characterStore";
import { fileReader, setFileReaderForTests, type FileReader } from "../../../src/core/fileRead";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * 設定資料は、1件ずつ待たずにまとめて読む（台帳 D0054）。起動の直後は1回待つたびに順番待ちが付き、
 * 話を開くまでに0.5秒かかっていた。**読み終わる順が変わっても、結果は1件ずつ読んだときと同じ**であること。
 *
 * 本物のディスクと、本物の読み口（Node の側）で見る。
 */

let folder = "";
let work: WorkEntry;
/** 読んでいる途中の数の、いちばん多かったとき */
let most = 0;
/** 名前ごとに、読むのを遅らせる・失敗させる */
let before: (name: string) => Promise<void> = async () => undefined;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "nai-records-"));
  work = { id: "work_test", title: "作品", folderPath: folder, registeredAt: "2026-12-26T00:00:00.000Z" };
  most = 0;
  before = async () => undefined;
  setFileReaderForTests(undefined);
  const real = await fileReader();
  let reading = 0;
  const watched: FileReader = {
    ...real,
    readFile: async (filePath) => {
      most = Math.max(most, ++reading);
      try {
        await before(filePath.split(/[\\/]/).pop() ?? "");
        return await real.readFile(filePath);
      } finally {
        reading--;
      }
    },
  };
  setFileReaderForTests(watched);
});
afterEach(async () => {
  setFileReaderForTests(undefined);
  await removeTempFolderAsync(folder);
});

const put = async (directory: string, name: string, text: string): Promise<void> => {
  await mkdir(join(folder, "設定", directory), { recursive: true });
  await writeFile(join(folder, "設定", directory, name), text);
};
const three = async (directory: string, make: (id: string, name: string) => { id: string }): Promise<void> => {
  const prefix = directory === "characters" ? "char" : "abil";
  for (const [index, name] of ["一", "二", "三"].entries()) {
    const record = make(`${prefix}_00${index + 1}`, name);
    await put(directory, `${record.id}_${name}.json`, JSON.stringify(record));
  }
};

const stores = [
  {
    directory: "characters",
    prefix: "char",
    make: emptyCharacter as (id: string, name: string) => { id: string },
    load: async () => {
      const { characters, errors } = await new CharacterStore(work).loadAll();
      return { ids: characters.map((one) => one.id), errors };
    },
  },
  {
    directory: "abilities",
    prefix: "abil",
    make: emptyAbility as (id: string, name: string) => { id: string },
    load: async () => {
      const { records, errors } = await createAbilityStore(work).loadAll();
      return { ids: records.map((one) => one.id), errors };
    },
  },
];

describe.each(stores)("設定資料のまとめ読み（$directory）", ({ directory, prefix, make, load }) => {
  test("1件ずつ待たずに読む。先頭の1件が遅くても、並びは変わらない", async () => {
    await three(directory, make);
    before = (name) => new Promise((resolve) => setTimeout(resolve, name.includes("001") ? 60 : 5));
    expect((await load()).ids).toEqual([1, 2, 3].map((one) => `${prefix}_00${one}`));
    expect(most).toBe(3);
  });

  test("1件だけ読めない・壊れているときは、その名前を知らせ、残りを返す", async () => {
    await three(directory, make);
    await put(directory, `${prefix}_004_四.json`, "{ 壊れた");
    before = async (name) => {
      if (name.includes("002")) throw Object.assign(new Error("ほかのソフトが使っています"), { code: "EBUSY" });
    };
    const loaded = await load();
    expect(loaded.ids).toEqual([`${prefix}_001`, `${prefix}_003`]);
    expect(loaded.errors.map((one) => one.file)).toEqual([`${prefix}_002_二.json`, `${prefix}_004_四.json`]);
    expect(loaded.errors[0].message).toBe("ほかのソフトが使っています");
  });

  test("番号が重なったら、読み終わった順によらず、一覧で先のほうを採る", async () => {
    await three(directory, make);
    await put(directory, `${prefix}_001_別人.json`, JSON.stringify(make(`${prefix}_001`, "別人")));
    const slow = async (which: string) => {
      before = (name) => new Promise((resolve) => setTimeout(resolve, name.includes(which) ? 40 : 1));
      return load();
    };
    const [one, two] = [await slow("一"), await slow("別人")];
    expect(one).toEqual(two);
    expect(one.errors).toHaveLength(1);
    expect(one.errors[0].duplicate?.files.sort()).toEqual([`${prefix}_001_一.json`, `${prefix}_001_別人.json`].sort());
  });

  test("フォルダーが無ければ、0件（失敗にしない）", async () => {
    expect(await load()).toEqual({ ids: [], errors: [] });
  });
});
