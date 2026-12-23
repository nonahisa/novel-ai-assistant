import * as nodePath from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { CharacterStore } from "../../../src/core/characterStore";
import {
  findDuplicateIds,
  findIdReferences,
  firstMadeMember,
  parseRepairNote,
  planDuplicateIdRepair,
  resumeNotedRepair,
  type DuplicateIdPlan,
} from "../../../src/core/duplicateIds";
import {
  applyDuplicateIdPlan,
  DuplicateIdRepairError,
  readDuplicateIdSnapshot,
  repairNoteText,
  type DuplicateIdSnapshot,
} from "../../../src/core/duplicateIdStore";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { absPath } from "../support/osPath";
import { Uri, workspace } from "../support/vscodeStub";

const work: WorkEntry = {
  id: "work_dup",
  title: "作品",
  folderPath: absPath("novels", "dup"),
  registeredAt: "2026-12-23T00:00:00.000Z",
};

const at = (...parts: string[]): string => Uri.file(nodePath.join(work.folderPath, ...parts)).fsPath;
const KOU = at("設定", "characters", "char_013_甲.json");
const OTSU = at("設定", "characters", "char_013_乙.json");
const NEW = at("設定", "characters", "char_014_乙.json");
const THIRD = at("設定", "characters", "char_001_丙.json");
const FIRE = at("設定", "abilities", "abil_001_火.json");
const VOICES = at(".aiwriter", "voices.json");
const PENDING = at(".aiwriter", "pending-characters", "char_013.json");

const disk = new Map<string, Uint8Array>();
const text = (file: string): string | undefined => {
  const bytes = disk.get(file);
  return bytes ? new TextDecoder().decode(bytes) : undefined;
};
const put = (file: string, value: unknown): void => {
  disk.set(file, new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`));
};

const otsu = { ...emptyCharacter("char_013", "乙"), authorNotes: "乙のメモ", 知らない欄: 1 };

function seed(): void {
  disk.clear();
  put(KOU, { ...emptyCharacter("char_013", "甲"), authorNotes: "甲のメモ" });
  put(OTSU, otsu);
  put(THIRD, {
    ...emptyCharacter("char_001", "丙"),
    distinctFrom: [{ name: "甲", id: "char_013" }, { name: "乙", id: "char_013" }],
  });
  put(FIRE, { ...emptyAbility("abil_001", "火"), userIds: ["char_013"], userNames: ["乙"] });
  put(VOICES, { version: 1, characters: { char_013: { characterName: "甲" } } });
  put(PENDING, { ...emptyCharacter("char_013", "乙"), summary: "更新案" });
}

/** 名前のとおりに答えた計画（使い手の欄は名前を持たないので乙のことにする） */
async function planned(): Promise<{ snapshot: DuplicateIdSnapshot; plan: DuplicateIdPlan }> {
  const snapshot = await readDuplicateIdSnapshot(work);
  const text = repairNoteText(snapshot);
  const note = text === undefined ? undefined : parseRepairNote(text);
  const found = findDuplicateIds(snapshot.files);
  const groups = note ? resumeNotedRepair(snapshot.files, found, note).groups : found;
  const decisions = groups.map((group) => {
    const pathOf = (name: string): string =>
      group.members.find((member) => member.name === name)?.path ?? "";
    return {
      group,
      keep: firstMadeMember(group)?.path ?? pathOf("甲"),
      references: new Map(
        findIdReferences(snapshot.files, group).map((item) => [
          item.key,
          pathOf(item.recordedName === "甲" ? "甲" : "乙"),
        ])
      ),
    };
  });
  return { snapshot, plan: planDuplicateIdRepair(snapshot.files, decisions) };
}

/** 正規の場所か回復先のどこかに、その中身が残っているか */
function survives(bytes: string): boolean {
  return [...disk.values()].some((value) => new TextDecoder().decode(value) === bytes);
}

function expectRepaired(): void {
  expect(disk.has(OTSU)).toBe(false);
  expect(JSON.parse(text(NEW) ?? "")).toEqual({ ...otsu, id: "char_014" });
  expect(JSON.parse(text(THIRD) ?? "").distinctFrom).toEqual([
    { name: "甲", id: "char_013" },
    { name: "乙", id: "char_014" },
  ]);
  expect(JSON.parse(text(FIRE) ?? "").userIds).toEqual(["char_014"]);
  expect(Object.keys(JSON.parse(text(VOICES) ?? "").characters)).toEqual(["char_013"]);
  expect(disk.has(PENDING)).toBe(false);
  expect(JSON.parse(text(at(".aiwriter", "pending-characters", "char_014.json")) ?? "")).toMatchObject({
    id: "char_014",
    summary: "更新案",
  });
}

beforeEach(() => {
  workspace.textDocuments = [];
  workspace.fs = memoryFs(disk, { readDirectory: "nested", deleteRefusesMissing: true });
  seed();
});

describe("番号の重なりを直す", () => {
  test("両方の人物が読めるようになり、選んだ記録だけが新しい番号を指す", async () => {
    const before = await new CharacterStore(work).loadAll();
    expect(before.characters).toHaveLength(2);
    expect(before.errors).toHaveLength(1);
    const kou = text(KOU);
    const original = text(OTSU) ?? "";
    const third = text(THIRD) ?? "";

    const { snapshot, plan } = await planned();
    const { recoveryPaths } = await applyDuplicateIdPlan(work, snapshot, plan, "desktop-aaaa");

    expectRepaired();
    expect(text(KOU)).toBe(kou);
    const after = await new CharacterStore(work).loadAll();
    expect(after.errors).toEqual([]);
    expect(after.characters.map((person) => person.name)).toEqual(["丙", "甲", "乙"]);
    // 元のファイルと、書き換えたファイルの前の中身は回復先にある
    const kept = recoveryPaths.map((file) => text(Uri.file(file).fsPath));
    expect(kept).toContain(original);
    expect(kept).toContain(third);
  });

  test("選んでいる間に関わるファイルが変わったら、何も書かずに止める", async () => {
    const { snapshot, plan } = await planned();
    // 同期で、同じ番号を指す新しい記録が届いた
    put(at("設定", "abilities", "abil_002_水.json"), { ...emptyAbility("abil_002", "水"), userIds: ["char_013"] });
    const before = new Map(disk);
    await expect(applyDuplicateIdPlan(work, snapshot, plan, "desktop-aaaa")).rejects.toMatchObject({ unchanged: true });
    expect(disk).toEqual(before);
  });

  test("空いているはずの番号を別の資料が先に取っていても止める", async () => {
    const { snapshot, plan } = await planned();
    put(at("設定", "characters", "char_014_丁.json"), emptyCharacter("char_014", "丁"));
    await expect(applyDuplicateIdPlan(work, snapshot, plan, "desktop-aaaa")).rejects.toMatchObject({ unchanged: true });
    expect(disk.has(NEW)).toBe(false);
  });

  test("関わらない資料が変わっただけなら止めない", async () => {
    const { snapshot, plan } = await planned();
    put(at("設定", "characters", "char_002_丁.json"), emptyCharacter("char_002", "丁"));
    await applyDuplicateIdPlan(work, snapshot, plan, "desktop-aaaa");
    expectRepaired();
  });

  test.each([
    ["ほかの種類の資料", FIRE],
    [".aiwriter の記録", VOICES],
  ])("%sを保存せずに開いていれば止める", async (_, file) => {
    const { snapshot, plan } = await planned();
    const before = new Map(disk);
    workspace.textDocuments = [{ uri: Uri.file(file), isDirty: true }] as never;
    await expect(applyDuplicateIdPlan(work, snapshot, plan, "desktop-aaaa")).rejects.toThrow("保存していない");
    expect(disk).toEqual(before);
  });
});

describe("途中で失敗したとき", () => {
  type Step = "writeFile" | "rename" | "delete";
  const fs = () => workspace.fs as unknown as Record<Step, (...args: unknown[]) => Promise<void>>;

  /**
   * 書く操作の `from` 回目から失敗させる。`times` 回失敗したら元に戻る（既定は1回）。
   * `after` なら、書いてから失敗を返す（書けたのに返事が無いとき）
   */
  function failFrom(from: number, options: { times?: number; after?: boolean } = {}): () => number {
    let count = 0;
    const until = from + (options.times ?? 1);
    const target = fs();
    for (const name of ["writeFile", "rename", "delete"] as const) {
      const real = target[name].bind(target);
      target[name] = async (...args) => {
        const now = count++;
        const fails = now >= from && now < until;
        if (fails && !options.after) throw new Error("ディスクの失敗");
        await real(...args);
        if (fails) throw new Error("ディスクの失敗");
      };
    }
    return () => count;
  }

  async function countSteps(): Promise<number> {
    const { snapshot, plan } = await planned();
    const count = failFrom(Number.MAX_SAFE_INTEGER);
    await applyDuplicateIdPlan(work, snapshot, plan, "desktop-aaaa");
    return count();
  }

  function reopen(): void {
    workspace.fs = memoryFs(disk, { readDirectory: "nested", deleteRefusesMissing: true });
  }

  function reset(): void {
    reopen();
    seed();
  }

  /** 回復先と一時ファイルを除いた、作者から見えるファイル */
  const visible = (): Map<string, string> =>
    new Map(
      [...disk.keys()]
        .filter((file) => !file.includes(".novelai-recovery") && !file.endsWith(".tmp"))
        .sort()
        .map((file) => [file, text(file) ?? ""])
    );

  test.each([
    ["書く前に失敗", false],
    ["書いてから失敗", true],
  ])("どの段で1回失敗しても、元の姿に戻る（%s）", async (_, after) => {
    const steps = await countSteps();
    expect(steps).toBeGreaterThanOrEqual(12);
    for (let step = 0; step < steps; step++) {
      reset();
      const before = visible();
      const { snapshot, plan } = await planned();
      failFrom(step, { after });
      let failure: unknown;
      try {
        await applyDuplicateIdPlan(work, snapshot, plan, "desktop-aaaa");
      } catch (error) {
        failure = error;
      }
      if (failure === undefined) {
        // 回復先の古い写しの整理だけは、失敗しても直し自体は済んでいる
        expectRepaired();
        continue;
      }
      expect(failure, `${step}段目`).toBeInstanceOf(DuplicateIdRepairError);
      if (after && !(failure as DuplicateIdRepairError).unchanged) {
        // 新しいファイルを置けたのに失敗が返ったとき。自分のものか、同期で届いたものかを
        // 決められないので消さない。元は残っていて、もう一度押せば直る
        expect((failure as DuplicateIdRepairError).paths.some((file) => /char_014/.test(file))).toBe(true);
        expect(survives(before.get(OTSU) ?? ""), `${step}段目`).toBe(true);
        reopen();
        const again = await planned();
        await applyDuplicateIdPlan(work, again.snapshot, again.plan, "desktop-aaaa");
        expectRepaired();
        continue;
      }
      expect((failure as DuplicateIdRepairError).unchanged, `${step}段目`).toBe(true);
      expect(visible(), `${step}段目`).toEqual(before);
    }
  });

  test("どの段で落ちて戻せもしなくても、両方の中身が残り、もう一度押せば直る", async () => {
    const steps = await countSteps();
    for (let step = 0; step < steps; step++) {
      reset();
      const originals = [KOU, OTSU, THIRD, FIRE, VOICES, PENDING].map((file) => text(file) ?? "");
      const { snapshot, plan } = await planned();
      failFrom(step, { times: Number.MAX_SAFE_INTEGER });
      await applyDuplicateIdPlan(work, snapshot, plan, "desktop-aaaa").catch(() => undefined);

      for (const original of originals) {
        expect(survives(original), `${step}段目で中身が消えた`).toBe(true);
      }
      // 電源を入れ直して、もう一度押す
      reopen();
      const again = await planned();
      await applyDuplicateIdPlan(work, again.snapshot, again.plan, "desktop-aaaa");
      const loaded = await new CharacterStore(work).loadAll();
      expect(loaded.errors, `${step}段目`).toEqual([]);
      expect(loaded.characters.map((person) => person.name).sort(), `${step}段目`).toEqual(["丙", "乙", "甲"]);
      expectRepaired();
    }
  });
});
