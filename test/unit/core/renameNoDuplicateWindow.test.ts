import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createAbilityStore } from "../../../src/core/abilityStore";
import { setOneStepReplaceForTests } from "../../../src/core/atomicWrite";
import { CharacterStore } from "../../../src/core/characterStore";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import { nodeBackedFs } from "../support/extractHarness";
import { workspace } from "../support/vscodeStub";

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
  await fsp.rm(work.folderPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
