import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { FileSystemError, FileType, workspace } from "../support/vscodeStub";
import type { WorkEntry } from "../../../src/models/types";
import {
  applyRenameToRecords,
  describeRenameRecordsResult,
  pendingForRetry,
  type PendingRename,
} from "../../../src/features/nameRename";
import { buildRenameMapping } from "../../../src/core/nameRename";
import { CharacterStore } from "../../../src/core/characterStore";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../../../src/core/abilityStore";
import { createForeshadowStore } from "../../../src/core/foreshadowStore";
import { SynopsisStore } from "../../../src/core/synopsisStore";
import { emptyCharacter } from "../../../src/models/character";
import { emptyAbility } from "../../../src/models/ability";
import { emptyLocation } from "../../../src/models/location";
import { emptyOrganization } from "../../../src/models/organization";
import { emptyWorldItem } from "../../../src/models/world";
import { emptyForeshadow } from "../../../src/models/foreshadow";
import { emptySynopsisSet } from "../../../src/models/synopsis";
import { absPath, fsPathOf } from "../support/osPath";

/**
 * 「名前の付け替えを資料にも反映」が、人物以外の資料まで届くか
 * （実機確認リスト F-41。2026-10-11 作者の指示「機械でできる実機確認」）。
 *
 * 人物の記録・plot.md・synopsis.md は画面の自動テスト
 * （`e2e/nameRenameFlow.test.ts`）が見ている。そちらは見本を置いていない
 * **能力・場所・組織・世界観・各話あらすじ・伏線台帳**を、ここで
 * 製品と同じ口（`applyRenameToRecords` → 各ストア）を通して確かめる。
 *
 * 作者が書いたもの（`authorNotes`）は、どの資料でも書き換えない（実装ルール2）。
 * ファイルの居場所（各話あらすじの `fileName`）も名前ではないので変えない。
 */

const work: WorkEntry = {
  id: "work_rename_records",
  title: "氷の街",
  folderPath: absPath("novels", "rename-records"),
  registeredAt: "2026-10-11T00:00:00.000Z",
};

// 一括の既定から外れないよう、3字以上の名前にする（2字以下は既定で当てない）
const OLD = "真田幸村";
const NEW = "源義経";
const NOTE = `作者のメモ：${OLD}の扱いは後で決める`;

function pending(characterId: string): PendingRename {
  return {
    characterId,
    oldName: OLD,
    newName: NEW,
    newReading: null,
    mapping: buildRenameMapping({ name: OLD }, NEW, null),
    createdAt: "2026-10-11T00:00:00.000Z",
  };
}

describe("名前の付け替えを、人物以外の資料にも当てる", () => {
  const disk = new Map<string, Uint8Array>();

  beforeEach(() => {
    disk.clear();
    workspace.textDocuments = [];
    // 記憶の中のファイル。書き方（一時ファイル → 置き換え）は本物と同じ経路を通す
    workspace.fs = {
      createDirectory: async () => undefined,
      readFile: async (uri: { fsPath: string }) => {
        const bytes = disk.get(uri.fsPath);
        if (!bytes) throw new FileSystemError("missing", "FileNotFound");
        return bytes;
      },
      readDirectory: async (uri: { fsPath: string }) =>
        [...disk.keys()]
          .filter((filePath) => path.dirname(filePath) === uri.fsPath)
          .map(
            (filePath) =>
              [path.basename(filePath), FileType.File] as [string, FileType]
          ),
      writeFile: async (uri: { fsPath: string }, bytes: Uint8Array) => {
        disk.set(uri.fsPath, bytes);
      },
      rename: async (
        from: { fsPath: string },
        to: { fsPath: string },
        options?: { overwrite?: boolean }
      ) => {
        const bytes = disk.get(from.fsPath);
        if (!bytes) throw new FileSystemError("missing", "FileNotFound");
        if (!options?.overwrite && disk.has(to.fsPath)) {
          throw new FileSystemError("exists", "FileExists");
        }
        disk.set(to.fsPath, bytes);
        disk.delete(from.fsPath);
      },
      delete: async (uri: { fsPath: string }) => {
        disk.delete(uri.fsPath);
      },
      stat: async (uri: { fsPath: string }) => {
        if (!disk.has(uri.fsPath)) {
          throw new FileSystemError("missing", "FileNotFound");
        }
        return { type: FileType.File, ctime: 0, mtime: 0, size: 0 };
      },
    } as unknown as typeof workspace.fs;
  });

  test("能力・場所・組織・世界観の旧名が新しくなり、作者メモは無傷", async () => {
    const person = emptyCharacter("char_001", OLD);
    await new CharacterStore(work).save(person);

    const ability = emptyAbility("abil_001", "六文銭の守り");
    ability.description = `${OLD}が戦の前に唱える守り`;
    ability.userNames = [OLD];
    ability.authorNotes = NOTE;
    await createAbilityStore(work).saveAll([ability]);

    const location = emptyLocation("loc_001", "上田の城");
    location.description = `${OLD}が籠もった城`;
    location.authorNotes = NOTE;
    await createLocationStore(work).saveAll([location]);

    const organization = emptyOrganization("org_001", "赤備え");
    organization.description = `${OLD}の率いる隊`;
    organization.authorNotes = NOTE;
    await createOrganizationStore(work).saveAll([organization]);

    const world = emptyWorldItem("world_001", "戦の作法");
    world.description = `${OLD}の家では、名乗りを先にする`;
    world.authorNotes = NOTE;
    await createWorldStore(work).saveAll([world]);

    const result = await applyRenameToRecords(work, pending(person.id));

    expect(result.failures).toEqual([]);
    expect(result.characterUpdated).toBe(true);
    // 能力・場所・組織・世界観の4件（人物の本人は数に入らない）
    expect(result.settingsUpdated).toBe(4);

    const [abilityAfter] = (await createAbilityStore(work).loadAll()).records;
    expect(abilityAfter.description).toBe(`${NEW}が戦の前に唱える守り`);
    expect(abilityAfter.userNames).toEqual([NEW]);
    expect(abilityAfter.authorNotes).toBe(NOTE);

    const [locationAfter] = (await createLocationStore(work).loadAll()).records;
    expect(locationAfter.description).toBe(`${NEW}が籠もった城`);
    expect(locationAfter.authorNotes).toBe(NOTE);

    const [organizationAfter] = (await createOrganizationStore(work).loadAll())
      .records;
    expect(organizationAfter.description).toBe(`${NEW}の率いる隊`);
    expect(organizationAfter.authorNotes).toBe(NOTE);

    const [worldAfter] = (await createWorldStore(work).loadAll()).records;
    expect(worldAfter.description).toBe(`${NEW}の家では、名乗りを先にする`);
    expect(worldAfter.authorNotes).toBe(NOTE);
  });

  /**
   * 読めない資料があるのに「旧い名前は残っていません」と言わない（2026-12-24 の点検）。
   * 直す前は、待っている付け替えの対応表まで消え、残りを直す道が無くなった
   */
  describe("読めない資料があるとき", () => {
    const describeOf = (result: Awaited<ReturnType<typeof applyRenameToRecords>>): string =>
      describeRenameRecordsResult(pending("char_001"), result);

    test("壊れた能力の資料：直せなかったものに名前を挙げ、「残っていません」と言わない", async () => {
      await createAbilityStore(work).saveAll([emptyAbility("abil_001", "六文銭の守り")]);
      const file = [...disk.keys()].find((name) => path.basename(name).startsWith("abil_001"));
      disk.set(file as string, new TextEncoder().encode("{ 壊れている"));

      const result = await applyRenameToRecords(work, pending("char_001"));

      expect(result.failures).toHaveLength(1);
      expect(result.failures[0]).toContain(path.basename(file as string));
      expect(describeOf(result)).not.toContain("残っていません");
      expect(describeOf(result)).toMatch(/^名前の変更が完了していない資料が1件あります/);
    });

    test.each([
      ["人物", "characters"],
      ["場所", "locations"],
      ["伏線", "foreshadows"],
    ])("%sのフォルダーごと読めない：そこで止めず、残りを直してから言う", async (label, folder) => {
      await new CharacterStore(work).save(emptyCharacter("char_001", OLD));
      const world = emptyWorldItem("world_001", "戦の作法");
      world.description = `${OLD}の家では、名乗りを先にする`;
      await createWorldStore(work).saveAll([world]);
      const real = workspace.fs.readDirectory;
      workspace.fs.readDirectory = (async (uri: { fsPath: string }) => {
        if (path.basename(uri.fsPath) === folder) throw new FileSystemError("つかまれています", "Unavailable");
        return real(uri as never);
      }) as typeof workspace.fs.readDirectory;

      const result = await applyRenameToRecords(work, pending("char_001"));

      expect(result.failures.join("\n")).toContain(label);
      const [after] = (await createWorldStore(work).loadAll()).records;
      expect(after.description).toBe(`${NEW}の家では、名乗りを先にする`);
      expect(describeOf(result)).toMatch(/^名前の変更が完了していない資料が1件あります/);
      expect(describeOf(result)).toContain("直した分");
    });

    /**
     * 残りを直すために、もう一度押す（2026-12-24）。知らせがそうするように言う道なのに、2回目は
     * もう直した資料にも当たり、「春野ユイカ」が「春野ユイカカ」になっていた。知らせは「直した分…」
     * のままで、壊れたことが分からない
     */
    describe("もう一度押しても、直した資料は変わらない", () => {
      const CASES = [
        ["新しい名前が旧い名前で始まる", "春野ユイ", "春野ユイカ"],
        ["新しい名前が旧い名前で終わる", "ユイカ", "春野ユイカ"],
        ["新しい名前が旧い名前に含まれる", "春野ユイカ", "ユイカ"],
        ["同じ字で始まる", "春野ユイカ", "春野ユリカ"],
        ["縮めると、助詞とつながって旧い名前に見える", "ゆきの", "ゆき"],
        ["姓と名を入れ替える", "マルキオ・イークェス", "イークェス・マルキオ"],
      ] as const;
      const partsOf = (name: string): string[] => name.split("・");
      /** 名前だけ・敬称つき・前から新しい名前で書いてあった所・姓だけ・名だけ */
      const say = (name: string, already: string): string =>
        `${name}は${name}さまと呼ばれる。${name}の兄。${already}。${partsOf(name).join("と")}。`;

      test("書けなかった資料を、作者が直してから押し直しても、飛ばさずに直す", async () => {
        const [oldName, newName] = ["マルキオ・イークェス", "イークェス・マルキオ"];
        await new CharacterStore(work).save(emptyCharacter("char_001", oldName));
        const location = emptyLocation("loc_001", "東の門");
        location.description = `${oldName}の門。`;
        await createLocationStore(work).saveAll([location]);
        const mapping = buildRenameMapping({ name: oldName }, newName, null);
        const waiting: PendingRename = { characterId: "char_001", oldName, newName, newReading: null, mapping, createdAt: "2026-12-25T00:00:00.000Z" };
        const write = workspace.fs.writeFile;
        workspace.fs.writeFile = (async (uri: { fsPath: string }, bytes: Uint8Array) => {
          if (uri.fsPath.includes("loc_001")) throw new Error("空きがありません");
          return write(uri as never, bytes as never);
        }) as never;
        const first = await applyRenameToRecords(work, waiting, async () => undefined);
        expect(first.failures).toHaveLength(1);
        workspace.fs.writeFile = write;

        const [now] = (await createLocationStore(work).loadAll()).records;
        const store = createLocationStore(work);
        await store.loadAll();
        await store.saveAll([{ ...now, description: `${now.description}作者が足した文。` }]);
        const last = await applyRenameToRecords(work, pendingForRetry(waiting, first));
        expect(last.failures).toEqual([]);
        expect((await createLocationStore(work).loadAll()).records[0].description).toBe(`${newName}の門。作者が足した文。`);
      });

      test.each(CASES)("%s（%s → %s）", async (_label, oldName, newName) => {
        // 入れ替えでは、前から新しい名前で書いてあった所を見分けられない（旧い名前の部分と同じ字のため）
        const already = partsOf(newName).some((part) => partsOf(oldName).includes(part)) ? "" : newName;
        const before = say(oldName, already);
        const after = say(newName, already);
        const enc = new TextEncoder();

        await new CharacterStore(work).save(emptyCharacter("char_001", oldName));
        const other = emptyCharacter("char_002", "蔵人");
        other.summary = before;
        other.relations = [{ name: oldName, relation: "友人" }];
        await new CharacterStore(work).save(other);
        const location = emptyLocation("loc_001", "東の門");
        location.description = before;
        const world = emptyWorldItem("world_001", "門の作法");
        world.description = before;
        const spell = emptyWorldItem("world_002", "門の鍵");
        spell.description = before;
        await createLocationStore(work).saveAll([location]);
        await createWorldStore(work).saveAll([world, spell]);
        const foreshadow = emptyForeshadow("foreshadow_1", "門の鍵");
        foreshadow.plantedQuote = before;
        await createForeshadowStore(work).saveAll([foreshadow]);
        await new SynopsisStore(work).save({
          ...emptySynopsisSet(),
          episodes: [
            {
              chapter: 1,
              fileName: "001.txt",
              title: null,
              synopsis: before,
              sourceHash: "hash",
              model: null,
              promptVersion: null,
              autoGenerated: true,
              authorNotes: "",
              emotion: null,
              updatedAt: null,
            },
          ],
        });
        const settings = fsPathOf("novels", "rename-records", "設定");
        disk.set(path.join(settings, "plot.md"), enc.encode(before));
        disk.set(path.join(settings, "synopsis.md"), enc.encode(before));
        const ability = emptyAbility("abil_001", "門を開ける力");
        ability.description = before;
        await createAbilityStore(work).saveAll([ability]);
        const broken = [...disk.keys()].find((name) => path.basename(name).startsWith("abil_001")) as string;
        const whole = disk.get(broken) as Uint8Array;
        disk.set(broken, enc.encode("{ 壊れている"));

        let waiting: PendingRename = {
          characterId: "char_001",
          oldName,
          newName,
          newReading: null,
          mapping: buildRenameMapping({ name: oldName }, newName, null),
          createdAt: "2026-12-24T00:00:00.000Z",
        };
        /** 控えと、保存のたびに変わる時刻を除いた、作品の中身ぜんぶ */
        const contents = (): Record<string, string> =>
          Object.fromEntries(
            [...disk]
              .filter(([name]) => name.startsWith(settings) && !name.includes(".novelai-recovery"))
              .map(([name, bytes]) => [
                path.relative(settings, name),
                new TextDecoder().decode(bytes).replace(/"updatedAt": "[^"]*"/gu, ""),
              ])
          );

        const start = new Map(disk);
        /** 1件を書く直前ごとの、預けた待ちと、そのときの作品の中身 */
        const stops: Array<{ kept: PendingRename; files: Map<string, Uint8Array> }> = [];
        const first = await applyRenameToRecords(work, waiting, async (kept) => {
          stops.push({ kept: structuredClone(kept), files: new Map(disk) });
        });
        expect(first.failures).toHaveLength(1);
        const finished = contents();
        const ended = new Map(disk);
        // 途中で落ちて押し直す：1件を書く前に落ちた形と、書いたあと次を預ける前に落ちた形
        expect(stops.length > 0).toBe(first.done !== undefined);
        for (const [at, { kept, files }] of stops.entries()) {
          for (const left of [files, stops[at + 1]?.files ?? ended]) {
            disk.clear();
            for (const [name, bytes] of left) disk.set(name, bytes);
            await applyRenameToRecords(work, kept);
            expect(contents()).toEqual(finished);
          }
        }
        // 1件も預ける前に落ちた形
        disk.clear();
        for (const [name, bytes] of start) disk.set(name, bytes);
        await applyRenameToRecords(work, waiting);
        expect(contents()).toEqual(finished);
        // コマンド（`novelai.applyRenameToRecords`）と同じく、直せなかったものがあれば待ちを預け直す
        waiting = pendingForRetry(waiting, first);
        const once = contents();
        for (const [name, text] of Object.entries(once)) {
          if (/^(?:locations|world|foreshadows|chapter_synopses|plot|synopsis)/u.test(name)) {
            expect(text, name).toContain(after);
          }
        }

        for (let press = 2; press <= 3; press++) {
          const again = await applyRenameToRecords(work, waiting);
          expect(again.failures).toHaveLength(1);
          expect(contents()).toEqual(once);
          waiting = pendingForRetry(waiting, again);
        }

        // 読める形に戻して押すと、残りだけが直る
        disk.set(broken, whole);
        const last = await applyRenameToRecords(work, waiting);
        expect(last.failures).toEqual([]);
        const [mended] = (await createAbilityStore(work).loadAll()).records;
        expect(mended.description).toBe(after);
        expect({ ...contents(), [path.relative(settings, broken)]: "" }).toEqual({
          ...once,
          [path.relative(settings, broken)]: "",
        });
      });
    });
  });

  test("反映を押し直しても、間に作者が書いた読み・足した別名・変え直した名前を戻さない", async () => {
    await new CharacterStore(work).save(emptyCharacter("char_001", OLD));
    await applyRenameToRecords(work, pending("char_001"));
    const edit = async (change: (one: ReturnType<typeof emptyCharacter>) => void): Promise<void> => {
      const store = new CharacterStore(work);
      const [one] = (await store.loadAll()).characters;
      change(one);
      await store.saveOrUpdate(one);
    };
    const now = async () => (await new CharacterStore(work).loadAll()).characters[0];
    expect((await now()).name).toBe(NEW);

    // 読みを書き、昔の名前をわざと別名に足した
    await edit((one) => {
      one.reading = "みなもとのよしつね";
      one.aliases = [OLD];
    });
    await applyRenameToRecords(work, pending("char_001"));
    expect(await now()).toMatchObject({ name: NEW, reading: "みなもとのよしつね", aliases: [OLD] });

    // さらに別の名前へ変えた
    await edit((one) => {
      one.name = "九郎判官";
    });
    await applyRenameToRecords(work, pending("char_001"));
    expect(await now()).toMatchObject({ name: "九郎判官", reading: "みなもとのよしつね" });
  });

  test("各話あらすじの旧名が新しくなり、ファイル名と作者メモは変えない", async () => {
    const person = emptyCharacter("char_001", OLD);
    await new CharacterStore(work).save(person);

    const synopses = new SynopsisStore(work);
    await synopses.save({
      ...emptySynopsisSet(),
      episodes: [
        {
          chapter: 3,
          // 人物名を含むファイル名。**居場所なので当てない**（当てると本文との対応が切れる）
          fileName: `003_${OLD}の初陣.txt`,
          title: `${OLD}の初陣`,
          synopsis: `${OLD}が初めて槍を取る。`,
          sourceHash: "hash",
          model: null,
          promptVersion: null,
          autoGenerated: true,
          authorNotes: NOTE,
          emotion: null,
          updatedAt: null,
        },
      ],
    });

    const result = await applyRenameToRecords(work, pending(person.id));

    expect(result.failures).toEqual([]);
    expect(result.chapterSynopsesUpdated).toBe(1);
    const [episode] = (await new SynopsisStore(work).load()).episodes;
    expect(episode.synopsis).toBe(`${NEW}が初めて槍を取る。`);
    expect(episode.title).toBe(`${NEW}の初陣`);
    expect(episode.fileName).toBe(`003_${OLD}の初陣.txt`);
    expect(episode.authorNotes).toBe(NOTE);
  });

  test("伏線台帳の名・中身・引用の旧名が新しくなり、作者メモは無傷", async () => {
    const person = emptyCharacter("char_001", OLD);
    await new CharacterStore(work).save(person);

    const foreshadow = emptyForeshadow("foreshadow_1", `${OLD}の六文銭`);
    foreshadow.note = `${OLD}が最期に手放すもの`;
    foreshadow.plantedChapter = 2;
    foreshadow.plantedQuote = `${OLD}は銭を握りしめた。`;
    foreshadow.authorNotes = NOTE;
    await createForeshadowStore(work).saveAll([foreshadow]);

    const result = await applyRenameToRecords(work, pending(person.id));

    expect(result.failures).toEqual([]);
    expect(result.foreshadowsUpdated).toBe(1);
    const [after] = (await createForeshadowStore(work).loadAll()).records;
    expect(after.label).toBe(`${NEW}の六文銭`);
    expect(after.note).toBe(`${NEW}が最期に手放すもの`);
    // 引用は本文と逐語で一致させる（本文も付け替わるので、回収の照合が当たり続ける）
    expect(after.plantedQuote).toBe(`${NEW}は銭を握りしめた。`);
    expect(after.authorNotes).toBe(NOTE);
  });
});
