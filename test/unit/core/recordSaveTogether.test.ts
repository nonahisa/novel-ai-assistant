import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SettingsStoreError } from "../../../src/core/settingsStore";
import { createAbilityStore } from "../../../src/core/abilityStore";
import { setOneStepReplaceForTests } from "../../../src/core/atomicWrite";
import { CharacterStore, type CharacterStoreError } from "../../../src/core/characterStore";
import { logFailure } from "../../../src/core/logger";
import { saveTogether } from "../../../src/core/recordSave";
import { emptyAbility } from "../../../src/models/ability";
import { emptyCharacter } from "../../../src/models/character";
import type { WorkEntry } from "../../../src/models/types";
import { nodeBackedFs } from "../support/extractHarness";
import { removeTempFolderAsync } from "../support/tempFolder";
import { workspace } from "../support/vscodeStub";

vi.mock("../../../src/core/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/core/logger")>()),
  logFailure: vi.fn(),
}));

/**
 * 設定資料をまとめて保存するとき、変わっていない資料は書かず、別々のファイルは並べて進める（2026-12-26）。
 * **本物のディスク**と、製品と同じ1手の置き換えで見る
 */
type At = { fsPath: string };
type Fs = Record<string, (...args: never[]) => Promise<unknown>>;
let work: WorkEntry;

const folderOf = (kind: string): string => path.join(work.folderPath, "設定", kind);
const names = async (kind: string): Promise<string[]> => (await fsp.readdir(folderOf(kind))).filter((name) => name.endsWith(".json")).sort();
/** 作者の側（別の窓・同期）から見たファイルの中身と、書かれた時刻 */
const stampOf = async (kind: string, name: string): Promise<string> => {
  const file = path.join(folderOf(kind), name);
  return `${(await fsp.stat(file, { bigint: true })).mtimeNs} ${await fsp.readFile(file, "utf8")}`;
};
const pad = (n: number): string => String(n).padStart(3, "0");
const abilities = (count: number) => Array.from({ length: count }, (_, n) => emptyAbility(`abil_${pad(n + 1)}`, `術${n + 1}`));
/** 口を1つだけ差し替える。元へ戻す手を返す */
function replaceStep(step: string, wrap: (run: (...args: never[]) => Promise<unknown>) => (...args: never[]) => Promise<unknown>): void {
  const base = workspace.fs as unknown as Fs;
  workspace.fs = { ...base, [step]: wrap(base[step]) } as never;
}

beforeEach(async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "nai-together-"));
  work = { id: "w", title: "灯台の下", folderPath: root, registeredAt: "2026-09-05T00:00:00.000Z" };
  workspace.textDocuments = [];
  setOneStepReplaceForTests(undefined);
  workspace.fs = nodeBackedFs() as never;
});
afterEach(async () => {
  setOneStepReplaceForTests(false);
  await removeTempFolderAsync(work.folderPath);
});

describe("変わっていない資料は書かない", () => {
  test("3件のうち1件だけを直すと、書かれるのは1件だけ。飛ばした2件も、次の保存と外の変更の見張りが効く", async () => {
    await createAbilityStore(work).saveAll(abilities(3));
    const store = createAbilityStore(work);
    const { records } = await store.loadAll();
    const files = await names("abilities");
    const before = await Promise.all(files.map((name) => stampOf("abilities", name)));

    await store.saveAll(records.map((one, n) => (n === 1 ? { ...one, description: "直した" } : one)));
    const after = await Promise.all(files.map((name) => stampOf("abilities", name)));
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toContain("直した");
    expect(after[2]).toBe(before[2]);

    // 控えは、飛ばした資料の「いまの中身」のまま
    await store.saveAll([{ ...records[0], description: "次に直した" }]);
    expect(await stampOf("abilities", files[0])).toContain("次に直した");
    await fsp.appendFile(path.join(folderOf("abilities"), files[2]), " ");
    await expect(store.saveAll([records[2]])).rejects.toMatchObject({ kind: "modified_externally" });
  });

  test("CRLF のファイル・末尾に改行の無いファイルも、変わっていなければ書かない", async () => {
    await createAbilityStore(work).saveAll(abilities(2));
    const files = await names("abilities");
    const at = (n: number): string => path.join(folderOf("abilities"), files[n]);
    await fsp.writeFile(at(0), (await fsp.readFile(at(0), "utf8")).replace(/\n/g, "\r\n"));
    await fsp.writeFile(at(1), (await fsp.readFile(at(1), "utf8")).trimEnd());
    const store = createAbilityStore(work);
    const { records } = await store.loadAll();
    const before = await Promise.all(files.map((name) => stampOf("abilities", name)));
    await store.saveAll(records);
    expect(await Promise.all(files.map((name) => stampOf("abilities", name)))).toEqual(before);
  });

  test("中身が同じでも、ファイルの名前が今の決まりと違えば直す", async () => {
    await createAbilityStore(work).saveAll(abilities(1));
    const [name] = await names("abilities");
    await fsp.rename(path.join(folderOf("abilities"), name), path.join(folderOf("abilities"), "abil_001.json"));
    const store = createAbilityStore(work);
    await store.saveAll((await store.loadAll()).records);
    expect(await names("abilities")).toEqual([name]);
  });

  test("人物も、変わっていなければ書かず、控えも作らない。まとめて保存では「保存できた」に数える", async () => {
    await new CharacterStore(work).saveAll([emptyCharacter("char_001", "灯")]);
    const store = new CharacterStore(work);
    const [same] = (await store.loadAll()).characters;
    const [name] = await names("characters");
    const before = await stampOf("characters", name);
    await store.saveOrUpdate(same);
    await store.saveAll([same, emptyCharacter("char_002", "澪")]);
    expect(await stampOf("characters", name)).toBe(before);
    expect(await fsp.readdir(folderOf("characters"))).not.toContain(".novelai-recovery");
    expect(await names("characters")).toHaveLength(2);
    // 続けて直せる。外で変わっていれば止まる
    await store.saveOrUpdate({ ...same, personality: "無口" });
    expect(await stampOf("characters", name)).toContain("無口");
    await fsp.appendFile(path.join(folderOf("characters"), name), " ");
    await expect(store.saveOrUpdate({ ...same, personality: "無口" })).rejects.toMatchObject({ kind: "modified_externally" });
  });
});

describe("別々のファイルを並べて保存する", () => {
  test("20件を直しても同時は8件までで、全部が書かれ、一時ファイルも残らない", async () => {
    await createAbilityStore(work).saveAll(abilities(20));
    const store = createAbilityStore(work);
    const { records } = await store.loadAll();
    let now = 0;
    let most = 0;
    replaceStep("writeFile", (run) => async (...args) => {
      most = Math.max(most, ++now);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return run(...args).finally(() => now--);
    });
    await store.saveAll(records.map((one) => ({ ...one, description: "まとめて直した" })));
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
    expect((await createAbilityStore(work).loadAll()).records.map((one) => one.description)).toEqual(records.map(() => "まとめて直した"));
    expect(await fsp.readdir(folderOf("abilities"))).toHaveLength(20);
    // 控えも件ごとに付いているので、続けて保存できる
    await store.saveAll(records.map((one) => ({ ...one, description: "もう一度直した" })));
  });

  test("1件が書き換えられていたら、その1件を守り、新しいものは始めず、済んだ物とまだの物を名前で言う", async () => {
    await createAbilityStore(work).saveAll(abilities(20));
    const store = createAbilityStore(work);
    const { records } = await store.loadAll();
    const files = await names("abilities");
    const theirs = path.join(folderOf("abilities"), files[2]);
    // 確かめ終えて書き始めたら、別の窓が3件目を書き換える
    let started = 0;
    replaceStep("writeFile", (run) => async (...args) => {
      if (started++ === 0) await fsp.writeFile(theirs, (await fsp.readFile(theirs, "utf8")).replace("術3", "別の窓の術3"));
      return run(...args);
    });
    const error = await store.saveAll(records.map((one) => ({ ...one, description: "まとめて直した" }))).then(
      () => undefined,
      (one: Error) => one
    );
    expect(error).toMatchObject({ kind: "modified_externally", recoveryPaths: [theirs] });

    // 返ったときには、裏で書いているものが無い
    const done = await Promise.all(files.map(async (name) => (await stampOf("abilities", name)).includes("まとめて直した")));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await Promise.all(files.map(async (name) => (await stampOf("abilities", name)).includes("まとめて直した")))).toEqual(done);
    expect(await fsp.readdir(folderOf("abilities"))).toHaveLength(20);
    expect(await fsp.readFile(theirs, "utf8")).toContain("別の窓の術3");

    const saved = records.filter((_, n) => done[n]).map((one) => one.name);
    const waiting = records.filter((_, n) => !done[n]).map((one) => one.name);
    expect(saved.length).toBeGreaterThan(0);
    expect(waiting.length).toBeGreaterThan(5);
    const shown = (all: string[]): string => all.slice(0, 5).map((name) => `「${name}」`).join("") + (all.length > 5 ? `ほか${all.length - 5}件` : "");
    expect(error?.message).toContain("「術3」は、保存している間に別の所で書き換えられました");
    expect(error?.message).toContain(`まだ保存していないもの：${shown(waiting)}。`);
    expect(error?.message).toContain(`保存できたもの：${shown(saved)}。`);
    // 全部の名前はログに残る
    expect(logFailure).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ 保存できた: saved.join("、") }));

    // 守った1件のほかは、控えが合っているので、そのまま押し直せる
    await store.saveAll(records.filter((one) => one.name !== "術3").map((one) => ({ ...one, description: "押し直した" })));
  });

  test("2件が同時に止まったら、1件めがどんな失敗でも、手で直す場所を言う", async () => {
    const store = createAbilityStore(work);
    await store.loadAll();
    let turn = 0;
    vi.spyOn(store as unknown as { placeRecord: () => Promise<void> }, "placeRecord").mockImplementation(async () => {
      if (turn++ === 0) throw new Error("書けません");
      throw new SettingsStoreError("新しい中身は一時ファイルに残っています。", "io_error", ["残った場所"]);
    });
    const error = await store.saveAll(abilities(2)).then(
      () => undefined,
      (one: Error) => one
    );
    expect(error).toMatchObject({ kind: "io_error", recoveryPaths: ["残った場所"] });
    expect(error?.message).toContain("書けません");
    expect(error?.message).toContain("新しい中身は一時ファイルに残っています。");
  });

  test("新しい人物をまとめて保存する途中で1人が止まっても、済んだ人とまだの人を取り違えない", async () => {
    const people = Array.from({ length: 20 }, (_, n) => emptyCharacter(`char_${pad(n + 1)}`, `人${n + 1}`));
    const store = new CharacterStore(work);
    await store.loadAll();
    replaceStep("writeFile", (run) => async (...args) => {
      if ((args[0] as unknown as At).fsPath.includes("char_003_")) throw new Error("書けません");
      return run(...args);
    });
    const error = await store.saveAll(people).then(
      () => undefined,
      (one: CharacterStoreError) => one
    );
    const progress = error?.batchProgress;
    const onDisk = (await names("characters")).map((name) => name.slice(0, 8));
    expect([...(progress?.completedIds ?? [])].sort()).toEqual(onDisk);
    expect(onDisk.length).toBeGreaterThan(0);
    expect(progress?.ambiguousIds).toEqual([]);
    expect(progress?.remainingIds).toContain("char_003");
    expect([...onDisk, ...(progress?.remainingIds ?? [])].sort()).toEqual(people.map((one) => one.id));
    expect(error?.message).toContain("まだ保存していないもの：");
    expect(error?.message).toContain("「人3」");
  });

  test("同じファイルに触る2件があれば、並べずに1件ずつ進める", async () => {
    let now = 0;
    let most = 0;
    const run = (files: string[][]) => {
      most = 0;
      return saveTogether(files, (one) => one, async () => {
        most = Math.max(most, ++now);
        await new Promise((resolve) => setTimeout(resolve, 2));
        now--;
      });
    };
    const at = (name: string): string => path.join(work.folderPath, name);
    await run([[at("a.json")], [at("b.json")], [at("c.json")]]);
    expect(most).toBe(3);
    // 1件目の移す先が、3件目の今の場所
    await run([[at("a.json"), at("d.json")], [at("b.json")], [at("d.json")]]);
    expect(most).toBe(1);
  });
});
