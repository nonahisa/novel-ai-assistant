import * as nodePath from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../../../src/core/abilityStore";
import { CharacterStore } from "../../../src/core/characterStore";
import { createForeshadowStore } from "../../../src/core/foreshadowStore";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import { emptyForeshadow } from "../../../src/models/foreshadow";
import { emptyLocation } from "../../../src/models/location";
import { emptyOrganization } from "../../../src/models/organization";
import type { WorkEntry } from "../../../src/models/types";
import { emptyWorldItem } from "../../../src/models/world";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { Uri, workspace } from "../support/vscodeStub";

/**
 * 2台で別々に足した資料の番号が重なったとき、読み込みの失敗に**機械で分かる印**が付くか
 * （設計書5.5.5.1）。文言での判定をしないため、番号と、その番号のファイル全部を持たせる。
 */

const work: WorkEntry = {
  id: "work_dup",
  title: "作品",
  folderPath: absPath("novels", "dup"),
  registeredAt: "2026-12-23T00:00:00.000Z",
};

const STORES = [
  ["characters", "char", (id: string, name: string) => emptyCharacter(id, name), async () => (await new CharacterStore(work).loadAll()).errors],
  ["abilities", "abil", (id: string, name: string) => emptyAbility(id, name), async () => (await createAbilityStore(work).loadAll()).errors],
  ["locations", "loc", (id: string, name: string) => emptyLocation(id, name), async () => (await createLocationStore(work).loadAll()).errors],
  ["organizations", "org", (id: string, name: string) => emptyOrganization(id, name), async () => (await createOrganizationStore(work).loadAll()).errors],
  ["world", "world", (id: string, name: string) => emptyWorldItem(id, name), async () => (await createWorldStore(work).loadAll()).errors],
  ["foreshadows", "foreshadow", (id: string, name: string) => emptyForeshadow(id, name), async () => (await createForeshadowStore(work).loadAll()).errors],
] as const;

describe("番号の重なりの印", () => {
  const disk = new Map<string, Uint8Array>();

  beforeEach(() => {
    disk.clear();
    workspace.textDocuments = [];
    workspace.fs = memoryFs(disk, { readDirectory: "nested" });
  });

  function put(directory: string, name: string, record: unknown): void {
    const file = Uri.file(nodePath.join(work.folderPath, "設定", directory, name)).fsPath;
    disk.set(file, new TextEncoder().encode(JSON.stringify(record, null, 2)));
  }

  test.each(STORES)("%s：重なった番号と、その番号のファイル全部を持つ", async (directory, prefix, make, load) => {
    const id = `${prefix}_013`;
    put(directory, `${id}_甲.json`, make(id, "甲"));
    put(directory, `${id}_乙.json`, make(id, "乙"));
    put(directory, `${id}_丙.json`, make(id, "丙"));

    const errors = await load();

    // 1件は読めて一覧に出るので、失敗は残りの2件
    expect(errors).toHaveLength(2);
    for (const error of errors) {
      expect(error).toMatchObject({ duplicate: { directory, id } });
      const mark = (error as { duplicate?: { files: string[] } }).duplicate;
      expect([...(mark?.files ?? [])].sort()).toEqual(
        [`${id}_丙.json`, `${id}_乙.json`, `${id}_甲.json`].sort()
      );
    }
  });

  test("壊れたJSONの失敗には印を付けない", async () => {
    const broken = Uri.file(nodePath.join(work.folderPath, "設定", "characters", "char_013_甲.json")).fsPath;
    disk.set(broken, new TextEncoder().encode("{"));
    const { errors } = await new CharacterStore(work).loadAll();
    expect(errors).toHaveLength(1);
    expect(errors[0]).not.toHaveProperty("duplicate");
  });
});
