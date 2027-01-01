import { beforeEach, describe, expect, test, vi } from "vitest";
import { setFileReaderForTests } from "../../../src/core/fileRead";
import { pullFastForward, readSyncStatus, runGit } from "../../../src/core/git";
import { listCommits } from "../../../src/core/gitHistory";
import type { LearningRepo } from "../../../src/core/imeWorkLearning";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import type { WorkEntry } from "../../../src/models/types";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { ImeWorkLearning } from "../../../src/features/imeWorkLearning";
import { createWorkLearningEngine } from "../../../src/features/imeWorkLearningEngine";
import type { LearningStatus, RemovalReason } from "../../../src/features/imeWorkLearningWindows";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import { setWorkLearningHooks } from "../../../src/features/workLearningHooks";
import { FakeWorkLearningEngine } from "../support/fakeWorkLearningEngine";
import { CONFIG, config, EPISODE, PLACE_SHAPES, episode, twoMachinesTemplate, useRealFilesAndScreen, type TwoMachines } from "../support/twoMachines";
import { slowGitTests } from "../support/slowGit";

slowGitTests();

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one]));
});

/**
 * 学習した文字変換の同期（設計書5.5.23。T0057）を、本物の git と作り物の IME で往復させる。
 * **本物の IME・GitHub には触らない**。公開範囲の答えは、送るたびに差し替えられるようにしてある
 */
const screen = useRealFilesAndScreen();
const HERE = "0123456789abcdef";
const THERE = "fedcba9876543210";
const UID = "c-work-b-0001";
const UID_A = "c-work-a-0001";
const fileOf = (device: string) => `.aiwriter/ime/${device}.jsonl`;
const withUid = (uid: string): string => JSON.stringify({ ...(JSON.parse(config("もと")) as object), workUid: uid });

/** 1台分の係。窓の答えと、出た窓を持つ */
function machineOf(device: string, works: WorkEntry[], supported = true, realRepo = false) {
  const engine = new FakeWorkLearningEngine(device, supported);
  const memory = new Map<string, unknown>();
  const shown: string[] = [];
  const world = {
    repo: "private" as LearningRepo,
    token: "作り物" as string | undefined,
    asks: [] as boolean[],
    shows: [] as Array<"stop" | "remove" | "sign_in" | undefined>,
    removes: [] as boolean[],
    checked: 0,
  };
  const learning = new ImeWorkLearning({
    engine: createWorkLearningEngine(engine),
    state: { get: <T,>(key: string) => memory.get(key) as T | undefined, update: async (key, value) => void memory.set(key, value) },
    works: () => works,
    token: async (ask) => (ask ? (world.token = "サインインした") : world.token),
    ...(realRepo ? {} : { repoOf: async () => ({ owner: "me", repo: "novels" }) }),
    check: async () => {
      world.checked++;
      return world.repo;
    },
    windows: {
      ask: async () => (shown.push("ask"), world.asks.shift() ?? false),
      show: async (_title: string, status: LearningStatus, recorded: boolean) => (shown.push(`show:${status}:${recorded}`), world.shows.shift()),
      remove: async (titles: readonly string[], reason: RemovalReason) => (shown.push(`remove:${reason}:${titles.join("・")}`), world.removes.shift() ?? false),
      removed: (done) => void shown.push(`removed:${done}`),
    },
  });
  return { engine, learning, memory, shown, world, on: () => memory.set("novelai.imeWorkLearning.switch", "on") };
}

describe.each(PLACE_SHAPES)("学習した文字変換の同期（%s・本物の git）", { timeout: 90_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  let here: ReturnType<typeof machineOf>;
  let there: ReturnType<typeof machineOf>;

  beforeEach(() => {
    screen.reset();
    setFileReaderForTests(undefined);
    two = template.copy();
    const changes = { [CONFIG]: withUid(UID) };
    two.sendFromThere(changes, "作品の番号");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
    here = machineOf(HERE, two.works);
    there = machineOf(THERE, [{ ...two.work, folderPath: two.there.work }]);
    setWorkLearningHooks(here.learning);
    return () => setWorkLearningHooks(undefined);
  }, 60_000);

  // 置き場の形で道が変わらないものは、書庫だけで見る（1件が数秒かかるため）
  const onlyLibrary = shape === "書庫" ? test : test.skip;
  const sync = async (): Promise<void> => {
    screen.answers.push("同期する");
    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
      autoResend: false,
    });
  };
  const write = async (line: string): Promise<void> => {
    two.here.write(EPISODE, episode(line));
    await sync();
  };
  const remoteFiles = (): string => two.here.git("-c", "core.quotepath=false", "ls-tree", "-r", "--name-only", "origin/main");
  const learningInRemote = (): string[] => remoteFiles().split("\n").filter((name) => name.includes(".aiwriter/ime/"));
  const remoteHistory = (): string => two.here.git("log", "--all", "-p", "--format=%s");

  test("2台を往復する。原稿と一緒に送り、もう1台のエンジンへ渡る", async () => {
    here.on();
    there.on();
    here.engine.learn(UID, "風見", "灯台");
    await write("書き足し");
    expect(two.remoteText(EPISODE)).toBe(episode("書き足し"));
    expect(two.remoteText(fileOf(HERE))).toContain("風見");
    // 手元も追いついていて、未送信も変わりも無い
    expect(await readSyncStatus(two.here.root, runGit)).toMatchObject({ ahead: 0, behind: 0, dirty: 0 });
    expect(two.here.git("status", "--porcelain").trim()).toBe("");

    await pullFastForward(two.there.root, runGit);
    await there.learning.receiveAll();
    expect(there.engine.words(UID)).toEqual(["灯台", "風見"]);

    // もう1台で学習して送る → こちらへ届く
    there.engine.learn(UID, "凪");
    two.there.write("本文/第3話.txt", "もう1台の話\n");
    two.there.git("add", "-A");
    two.there.git("commit", "-qm", "もう1台");
    two.there.git("push", "-q", "origin", "HEAD:main");
    await there.learning.afterPush(two.there.root);
    await sync();
    expect(here.engine.words(UID)).toEqual(["凪"]);
    expect(learningInRemote()).toHaveLength(2);
    // 渡し終えた中身は、渡し直さない
    const before = here.engine.ran("sync-in");
    await here.learning.receiveAll();
    expect(here.engine.ran("sync-in")).toBe(before);
  });

  test("2台で同時に書いていても、学習は訊かれずに両方残る", async () => {
    here.on();
    there.on();
    there.engine.learn(UID, "凪");
    two.sendFromThere({ "本文/第3話.txt": "もう1台の話\n" });
    await there.learning.afterPush(two.there.root);
    here.engine.learn(UID, "風見");
    await write("書き足し");
    expect(learningInRemote()).toHaveLength(2);
    expect(here.engine.words(UID)).toEqual(["凪"]);
    expect(screen.quickPicks).toEqual([]);
    expect(await readSyncStatus(two.here.root, runGit)).toMatchObject({ ahead: 0, behind: 0 });
  });

  test("切なら、エンジンにも GitHub にも触らない（1度だけ訊く。［あとで］は覚える）", async () => {
    here.engine.learn(UID, "風見");
    await write("一");
    expect(here.shown).toEqual(["ask"]);
    expect(here.memory.get("novelai.imeWorkLearning.switch")).toBe("off");
    const checked = here.world.checked;
    await write("二");
    expect(here.shown).toEqual(["ask"]);
    expect(here.world.checked).toBe(checked);
    expect(here.engine.ran("sync-out") + here.engine.ran("sync-in")).toBe(0);
    expect(learningInRemote()).toEqual([]);
  });

  onlyLibrary("［同期する］と答えると、次に原稿を送るときから運ぶ", async () => {
    here.world.asks.push(true);
    here.engine.learn(UID, "風見");
    await write("一");
    expect(learningInRemote()).toEqual([]);
    await write("二");
    expect(two.remoteText(fileOf(HERE))).toContain("風見");
  });

  test.each(shape === "書庫" ? (["public", "shared", "editor_copy", "unknown"] as const) : (["public"] as const))("%s なら学習だけを外し、原稿は送る。履歴のどこにも残らない", async (repo) => {
    here.on();
    here.world.repo = repo;
    here.engine.learn(UID, "風見");
    await write("書き足し");
    expect(two.remoteText(EPISODE)).toBe(episode("書き足し"));
    expect(learningInRemote()).toEqual([]);
    expect(remoteHistory()).not.toContain("風見");
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
  });

  onlyLibrary("サインインしていない・作品の番号が無い・編集者へ渡した写しでも、原稿だけを送る", async () => {
    here.on();
    here.engine.learn(UID, "風見");
    here.world.token = undefined;
    await write("一");
    here.world.token = "作り物";
    two.here.write(".aiwriter/editor-share-manifest.json", "{}\n");
    await write("二");
    two.here.remove(".aiwriter/editor-share-manifest.json");
    two.here.write(CONFIG, config("もと"));
    await write("三");
    expect(two.remoteText(EPISODE)).toBe(episode("三"));
    expect(learningInRemote()).toEqual([]);
  });

  test("学習だけが増えても、送信を促さず、送らない", async () => {
    here.on();
    here.engine.learn(UID, "風見");
    await write("一");
    const head = two.here.git("rev-parse", "origin/main");
    here.engine.learn(UID, "灯台");
    screen.reset();
    await sync();
    expect(screen.text()).toContain("同期するものはありませんでした");
    expect(two.here.git("rev-parse", "origin/main")).toBe(head);
    // 次に原稿を送るとき、一緒に届く
    await write("二");
    expect(two.remoteText(fileOf(HERE))).toContain("灯台");
  });

  onlyLibrary("書き出し・受け取りに失敗しても、原稿の同期は通る", async () => {
    here.on();
    two.sendFromThere({ [fileOf(THERE)]: "壊れた中身\n" });
    for (const failing of ["sync-out", "sync-in"]) {
      here.engine.failing = failing;
      here.engine.learn(UID, "風見");
      await write(failing);
      expect(two.remoteText(EPISODE)).toBe(episode(failing));
    }
    expect(screen.text()).not.toMatch(/学習した文字変換/u);
  });

  onlyLibrary("対応していないエンジンでは、何も出さず、何も動かさない。入れ替えたら使える", async () => {
    here = machineOf(HERE, two.works, false);
    setWorkLearningHooks(here.learning);
    here.on();
    here.engine.learn(UID, "風見");
    await write("一");
    await write("二");
    expect(here.shown).toEqual([]);
    expect(here.engine.calls).toEqual([["help"]]);
    here.engine.upgrade();
    await write("三");
    expect(two.remoteText(fileOf(HERE))).toContain("風見");
  });

  test("あとから公開したら、新しく記録せずに知らせる。［残す］は状態が変わるまで覚える", async () => {
    here.on();
    here.engine.learn(UID, "風見");
    await write("一");
    here.world.repo = "public";
    here.engine.learn(UID, "灯台");
    await write("二");
    await write("三");
    expect(here.shown).toEqual(["remove:public:作品B"]);
    expect(two.remoteText(fileOf(HERE))).not.toContain("灯台");
    here.world.repo = "shared";
    here.world.removes.push(true);
    await write("四");
    expect(here.shown.slice(1)).toEqual(["remove:shared:作品B", "removed:true"]);
    expect(learningInRemote()).toEqual([]);
    expect(await readSyncStatus(two.here.root, runGit)).toMatchObject({ ahead: 0, behind: 0, dirty: 0 });
  });

  test("記録の削除は、全部の端末の分を消し、書きかけと送っていない原稿は出さない", async () => {
    here.on();
    two.sendFromThere({ [fileOf(THERE)]: "もう1台の学習\n" });
    here.engine.learn(UID, "風見");
    await write("一");
    expect(learningInRemote()).toHaveLength(2);
    two.here.write(EPISODE, episode("書きかけ"));
    here.world.shows.push("remove");
    here.world.removes.push(true);
    await here.learning.open(two.work);
    expect(here.shown).toEqual(["show:private:true", "remove:asked:作品B", "removed:true"]);
    expect(here.memory.get("novelai.imeWorkLearning.switch")).toBe("off");
    expect(learningInRemote()).toEqual([]);
    expect(two.remoteText(EPISODE)).toBe(episode("一"));
    expect(two.here.read(EPISODE)).toBe(episode("書きかけ"));
  });

  onlyLibrary("消せなければ入のまま。停止は切にしてから、記録を消すかを訊く", async () => {
    here.on();
    here.engine.learn(UID, "風見");
    await write("一");
    const url = two.here.git("remote", "get-url", "origin").trim();
    two.here.git("remote", "set-url", "origin", `${url}-無い`);
    here.world.shows.push("remove");
    here.world.removes.push(true);
    await here.learning.open(two.work);
    expect(here.shown.at(-1)).toBe("removed:false");
    expect(here.memory.get("novelai.imeWorkLearning.switch")).toBe("on");
    two.here.git("remote", "set-url", "origin", url);
    here.world.shows.push("stop");
    await here.learning.open(two.work);
    expect(here.memory.get("novelai.imeWorkLearning.switch")).toBe("off");
    expect(here.shown.at(-1)).toBe("remove:stopped:作品B");
    expect(learningInRemote()).toHaveLength(1);
  });

  onlyLibrary("窓から入にすると、サインインを頼んでから状態を見せる", async () => {
    here.world.token = undefined;
    here.world.asks.push(true);
    here.world.shows.push("sign_in");
    await here.learning.open(two.work);
    expect(here.shown).toEqual(["ask", "show:sign_in:false", "show:private:false"]);
  });

  test("復元の一覧には、学習だけの記録を出さない", async () => {
    here.on();
    here.engine.learn(UID, "風見");
    await write("一");
    const subjects = (await listCommits(two.here.work)).map((entry) => entry.subject);
    expect(subjects.length).toBeGreaterThan(0);
    expect(subjects).not.toContain("学習した文字変換の同期");
    expect(two.here.git("log", "-1", "--format=%s").trim()).toBe("学習した文字変換の同期");
  });

  onlyLibrary("受け取りに1度失敗しても、次の回に渡し直す", async () => {
    there.on();
    there.engine.learn(UID, "凪");
    await there.learning.afterPush(two.there.root);
    here.on();
    here.engine.failing = "sync-in";
    await write("一");
    expect(here.engine.words(UID)).toEqual([]);
    here.engine.failing = undefined;
    await here.learning.receiveAll();
    expect(here.engine.words(UID)).toEqual(["凪"]);
  });

  onlyLibrary("送り先を本物の設定から読む。読む側と送る側が同じ github.com のときだけ、公開範囲を訊く", async () => {
    here = machineOf(HERE, two.works, true, true);
    setWorkLearningHooks(here.learning);
    here.on();
    here.engine.learn(UID, "風見");
    // この試験の置き場は github.com ではない
    await write("一");
    expect(two.remoteText(EPISODE)).toBe(episode("一"));
    expect(learningInRemote()).toEqual([]);
    expect(here.world.checked).toBe(0);
    // 窓を開いても、送信はしない（作り物の番地へはつながない）
    const bare = two.here.git("remote", "get-url", "origin").trim();
    two.here.git("remote", "set-url", "origin", "https://github.com/me/novels.git");
    await here.learning.open(two.work);
    two.here.git("remote", "set-url", "--push", "origin", bare);
    await here.learning.open(two.work);
    two.here.git("remote", "set-url", "--push", "origin", "https://github.com/me/other.git");
    await here.learning.open(two.work);
    expect(here.shown).toEqual(["show:private:false", "show:local:false", "show:local:false"]);
    expect(here.world.checked).toBe(1);
  });

  onlyLibrary("学習の記録を .gitignore で外してあれば、送らない", async () => {
    here.on();
    here.engine.learn(UID, "風見");
    two.here.write(".gitignore", ".aiwriter/ime/\n.novelai-recovery/\n.aiwriter/logs/\n");
    await write("一");
    expect(learningInRemote()).toEqual([]);
  });

  if (shape === "書庫") {
    test("書庫では、番号のある作品の分だけが、それぞれの作品へ入る", async () => {
      here.on();
      here.engine.learn(UID, "風見");
      here.engine.learn(UID_A, "凪");
      await write("一");
      expect(learningInRemote()).toEqual([`作品B/${fileOf(HERE)}`]);
      two.sendFromThere({ [`../作品A/${CONFIG}`]: withUid(UID_A) });
      await sync();
      await write("二");
      expect(learningInRemote()).toEqual([`作品A/${fileOf(HERE)}`, `作品B/${fileOf(HERE)}`]);
      expect(two.here.git("show", `origin/main:作品A/${fileOf(HERE)}`)).toContain("凪");
      expect(two.remoteText(fileOf(HERE))).not.toContain("凪");
    });
  }
});
