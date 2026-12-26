import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createAbilityStore } from "../../../src/core/abilityStore";
import { setOneStepReplaceForTests, setWriteObserver } from "../../../src/core/atomicWrite";
import { CharacterStore } from "../../../src/core/characterStore";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import { nodeBackedFs } from "../support/extractHarness";
import { workspace } from "../support/vscodeStub";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * 名前を変える書き換えの途中で、ほかの所（設定資料パネル・抽出・見張り）が一覧を読んでも、
 * 「重複しています」にならない（ノートPCの E2E `plotRenamePending`、2026-12-25）。
 *
 * 新しい名前で作ってから元を移していたので、そのあいだ同じ番号の資料が2つ在った。
 */
let work: WorkEntry;
type Fs = Record<string, (...args: never[]) => Promise<unknown>>;

/** 書き込む手が1つ済むたびに、別の読み手として一覧を読む */
function readBetweenSteps(read: () => Promise<{ names: string[]; errors: string[] }>) {
  const seen: { names: string[]; errors: string[] }[] = [];
  const base = nodeBackedFs() as unknown as Fs;
  const wrapped: Fs = { ...base };
  let reading = false;
  for (const step of ["writeFile", "rename", "delete", "copy"]) {
    if (!base[step]) continue;
    wrapped[step] = async (...args: never[]) => {
      const result = await base[step](...args);
      if (!reading) {
        reading = true;
        seen.push(await read());
        reading = false;
      }
      return result;
    };
  }
  workspace.fs = wrapped as never;
  return seen;
}
const files = async (folder: string): Promise<string[]> =>
  (await fsp.readdir(path.join(work.folderPath, "設定", folder))).filter((name) => name.endsWith(".json"));

beforeEach(async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "nai-rename-"));
  work = { id: "work_rename", title: "灯台の下", folderPath: root, registeredAt: "2026-09-05T00:00:00.000Z" };
  workspace.textDocuments = [];
  // 手元の VS Code と同じ、1手の置き換えで見る（試験の既定は切ってある）
  setOneStepReplaceForTests(undefined);
  workspace.fs = nodeBackedFs() as never;
});
afterEach(async () => {
  setOneStepReplaceForTests(false);
  await removeTempFolderAsync(work.folderPath);
});

describe("名前を変えるあいだに一覧を読む", () => {
  test("人物：どの瞬間も1人だけで、重複の知らせが出ない", async () => {
    const store = new CharacterStore(work);
    await store.save(emptyCharacter("char_001", "主人公"));
    await store.loadAll();
    const seen = readBetweenSteps(async () => {
      const { characters, errors } = await new CharacterStore(work).loadAll();
      return { names: characters.map((character) => character.name), errors: errors.map((error) => error.message) };
    });
    await store.saveOrUpdate(emptyCharacter("char_001", "相馬 誠"));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.flatMap((entry) => entry.errors)).toEqual([]);
    expect(seen.map((entry) => entry.names.length)).toEqual(seen.map(() => 1));
    expect(await files("characters")).toEqual(["char_001_相馬誠.json"]);
  });

  test("能力（場所・組織・世界観・伏線も同じ置き場）：同じ", async () => {
    const store = createAbilityStore(work);
    await store.saveAll([emptyAbility("abil_001", "火の術")]);
    await store.loadAll();
    const seen = readBetweenSteps(async () => ({
      names: [],
      errors: (await createAbilityStore(work).loadAll()).errors.map((error) => error.message),
    }));
    await store.saveAll([emptyAbility("abil_001", "炎の術")]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.flatMap((entry) => entry.errors)).toEqual([]);
    expect(await files("abilities")).toHaveLength(1);
  });

  test("一覧を取ってから読むまでに名前が変わったら、取り直して読む（読めない資料と言わない）", async () => {
    const store = new CharacterStore(work);
    await store.save(emptyCharacter("char_001", "主人公"));
    await store.loadAll();
    const base = workspace.fs as unknown as Fs;
    let renamed = false;
    workspace.fs = {
      ...base,
      readDirectory: async (...args: never[]) => {
        const entries = await base.readDirectory(...args);
        if (!renamed) {
          renamed = true;
          await store.saveOrUpdate(emptyCharacter("char_001", "相馬 誠"));
        }
        return entries;
      },
    } as never;
    const { characters, errors } = await new CharacterStore(work).loadAll();
    expect(errors).toEqual([]);
    expect(characters.map((character) => character.name)).toEqual(["相馬 誠"]);
  });

  test("中身を書けなければ、名前も中身も元のまま", async () => {
    const store = new CharacterStore(work);
    await store.save(emptyCharacter("char_001", "主人公"));
    await store.loadAll();
    const base = workspace.fs as unknown as Fs;
    workspace.fs = {
      ...base,
      writeFile: async () => {
        throw new Error("ディスクの空きがありません");
      },
    } as never;
    await expect(store.saveOrUpdate(emptyCharacter("char_001", "相馬 誠"))).rejects.toThrow();
    workspace.fs = base as never;
    expect(await files("characters")).toEqual(["char_001_主人公.json"]);
    expect((await new CharacterStore(work).loadAll()).characters[0].name).toBe("主人公");
  });
});

/**
 * 名前を変えたあとに失敗したとき（2026-12-25 のレビュー）。人物とそのほかの置き場で同じ口を通すので、
 * 同じ形で両方を見る。**どの失敗でも、前の中身がどこかに在る**こと、知らせの文が本当のことだけを言うこと。
 */
const STORES = [
  {
    label: "人物",
    folder: "characters",
    before: "char_001_主人公.json",
    after: "char_001_相馬誠.json",
    make: () => {
      const store = new CharacterStore(work);
      return {
        load: async () => void (await store.loadAll()),
        save: (name: string) => store.saveOrUpdate(emptyCharacter("char_001", name)),
      };
    },
    names: ["主人公", "相馬 誠"],
  },
  {
    label: "能力（場所・組織・世界観・伏線も同じ置き場）",
    folder: "abilities",
    before: "abil_001_火の術.json",
    after: "abil_001_炎の術.json",
    make: () => {
      const store = createAbilityStore(work);
      return {
        load: async () => void (await store.loadAll()),
        save: (name: string) => store.saveAll([emptyAbility("abil_001", name)]),
      };
    },
    names: ["火の術", "炎の術"],
  },
];

describe.each(STORES)("名前を変えたあとの失敗：$label", ({ folder, before, after, make, names }) => {
  const dir = () => path.join(work.folderPath, "設定", folder);
  const nameOf = (uri: unknown) => path.basename((uri as { fsPath: string }).fsPath);
  /** 前の名前で1件置き、読み込んだ置き場を返す */
  async function ready() {
    const first = make();
    await first.save(names[0]);
    const store = make();
    await store.load();
    const old = await fsp.readFile(path.join(dir(), before), "utf8");
    return { store, old };
  }
  /** 失敗を差し込む。`undefined` を返した手はふつうに通す */
  function failing(when: (step: string, args: never[]) => Error | undefined | Promise<Error | undefined>) {
    const base = workspace.fs as unknown as Fs;
    const wrapped: Fs = { ...base };
    for (const step of ["readFile", "writeFile", "rename", "delete", "copy"]) {
      if (!base[step]) continue;
      wrapped[step] = async (...args: never[]) => {
        const error = await when(step, args);
        if (error) throw error;
        return base[step](...args);
      };
    }
    workspace.fs = wrapped as never;
    return () => (workspace.fs = base as never);
  }
  const stopped = async (work: Promise<unknown>): Promise<Error & { recoveryPaths?: readonly string[] }> => {
    try {
      await work;
    } catch (error) {
      return error as Error;
    }
    throw new Error("止まるはずの保存が通った");
  };
  const everything = async (): Promise<string[]> => {
    const all = (await fsp.readdir(dir(), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    return Promise.all(all.map((entry) => fsp.readFile(path.join(entry.parentPath, entry.name), "utf8")));
  };

  test("消してから置く道で、消したあとに全部失敗しても、前の中身は控えに残る", async () => {
    setOneStepReplaceForTests(false);
    const { store, old } = await ready();
    let gone = false;
    const restore = failing((step, args) => {
      if (step === "delete" && nameOf(args[0]) === after) {
        gone = true;
        return undefined;
      }
      return gone && (step === "rename" || step === "writeFile" || step === "copy") ? new Error("回線が切れました") : undefined;
    });
    const error = await stopped(store.save(names[1]));
    restore();
    expect(gone).toBe(true);
    expect(await everything()).toContain(old);
    // 無いファイルを「残した」と言わない。控えの場所は言う
    for (const file of error.recoveryPaths ?? []) await expect(fsp.stat(file)).resolves.toBeDefined();
    expect(error.recoveryPaths?.length).toBeGreaterThan(0);
  });

  test("照合のあと、名前を変える前に外で書き換えられたら、その中身を残して止める", async () => {
    const { store, old } = await ready();
    const outside = old.replace(names[0], `${names[0]}の書き足し`);
    let first = true;
    const restore = failing(async (step, args) => {
      if (step === "rename" && first && nameOf(args[0]) === before) {
        first = false;
        await fsp.writeFile(path.join(dir(), before), outside);
      }
      return undefined;
    });
    await stopped(store.save(names[1]));
    restore();
    expect(await files(folder)).toEqual([before]);
    expect(await fsp.readFile(path.join(dir(), before), "utf8")).toBe(outside);
  });

  test("書き終えたあと、前の名前を確かめる読みだけが失敗しても、保存できたものを失敗と言わない", async () => {
    const { store } = await ready();
    let moved = false;
    const restore = failing((step, args) => {
      if (step === "rename" && nameOf(args[0]) === before) moved = true;
      return moved && step === "readFile" && nameOf(args[0]) === before ? new Error("EPERM") : undefined;
    });
    await store.save(names[1]);
    restore();
    expect(await files(folder)).toEqual([after]);
  });

  test("前の名前で外から書き直されたら、外の中身を残し、自分の分を片づける", async () => {
    const { store, old } = await ready();
    let done = false;
    let moved = false;
    const restore = failing(async (step, args) => {
      if (step === "rename" && nameOf(args[0]) === before) moved = true;
      if (moved && !done && step === "readFile" && nameOf(args[0]) === after) {
        done = true;
        await fsp.writeFile(path.join(dir(), before), old);
      }
      return undefined;
    });
    await stopped(store.save(names[1]));
    restore();
    expect(await files(folder)).toEqual([before]);
  });

  test("前の名前で書き直され、新しい名前のほうも書き換えられていたら、どちらも消さない", async () => {
    const { store, old } = await ready();
    const other = old.replace(names[0], "ほかの書き手");
    let moved = false;
    let done = false;
    const restore = failing(async (step, args) => {
      if (step === "rename" && nameOf(args[0]) === before) moved = true;
      // 書き終えて、前の名前を確かめる所
      if (moved && !done && step === "readFile" && nameOf(args[0]) === before) {
        done = true;
        await fsp.writeFile(path.join(dir(), before), old);
        await fsp.writeFile(path.join(dir(), after), other);
      }
      return undefined;
    });
    const error = await stopped(store.save(names[1]));
    restore();
    expect((await files(folder)).sort()).toEqual([before, after].sort());
    expect(await fsp.readFile(path.join(dir(), after), "utf8")).toBe(other);
    expect(error.recoveryPaths).toHaveLength(2);
  });

  test("自分の書き込みの印は、変える先に付ける。前の名前に外のファイルが在れば、そこには付けない", async () => {
    const { store, old } = await ready();
    const marked: string[] = [];
    setWriteObserver((file) => marked.push(path.basename(file)));
    try {
      await store.save(names[1]);
      expect(marked).toContain(after);
      expect(marked).not.toContain(before);

      marked.length = 0;
      let moved = false;
      const restore = failing(async (step, args) => {
        if (step === "rename" && nameOf(args[0]) === after) moved = true;
        if (moved && step === "writeFile") {
          await fsp.writeFile(path.join(dir(), after), old);
          return new Error("ディスクの空きがありません");
        }
        return undefined;
      });
      // 逆向き（新しい名前 → 前の名前）で、中身を書けない回
      await stopped(store.save(names[0]));
      restore();
      expect(marked).not.toContain(after);
    } finally {
      setWriteObserver(undefined);
    }
  });

  test("書けず、名前も戻せなければ、新しい名前に在ると言い、そのまま押し直せる", async () => {
    const { store, old } = await ready();
    const restore = failing((step, args) => {
      if (step === "writeFile") return new Error("ディスクの空きがありません");
      return step === "rename" && nameOf(args[0]) === after ? new Error("掴まれています") : undefined;
    });
    const error = await stopped(store.save(names[1]));
    restore();
    expect(await files(folder)).toEqual([after]);
    expect(await fsp.readFile(path.join(dir(), after), "utf8")).toBe(old);
    expect(error.message).toContain(after);
    // 動かしたのは自分なので、「外で変更された」と言わずに保存できる
    await store.save(names[1]);
    expect((await fsp.readFile(path.join(dir(), after), "utf8")).includes(names[1])).toBe(true);
  });
});

test("まとめて保存の途中で止まったら、残りの名前も言う", async () => {
  const store = createAbilityStore(work);
  await store.saveAll([emptyAbility("abil_001", "火の術"), emptyAbility("abil_002", "水の術"), emptyAbility("abil_003", "風の術")]);
  await store.loadAll();
  const base = workspace.fs as unknown as Fs;
  workspace.fs = { ...base, rename: async () => { throw new Error("掴まれています"); } } as never;
  await expect(
    store.saveAll([emptyAbility("abil_001", "炎の術"), emptyAbility("abil_002", "氷の術"), emptyAbility("abil_003", "嵐の術")])
  ).rejects.toThrow(/まだ保存していないもの：「炎の術」「氷の術」「嵐の術」。$/);
  workspace.fs = base as never;
});
