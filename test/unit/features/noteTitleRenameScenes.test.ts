import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { fsPathOf } from "../support/osPath";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import * as paths from "../../../src/core/paths";
import { parseEpisodeFileName } from "../../../src/core/episodeParser";

/**
 * 記事の題をファイル名へ：書き続ける・自動保存・外からの改名・F2・2回目の改名などとの重なりの総当たり
 * （設計書6.69「記事の題をファイル名へ」。2回目のレビューの穴）。
 *
 * 保存そのものの間合いは noteTitleRenameSaves.test.ts。ここは、原稿が動く・消える・名前が戻る場面で、
 * 「割れ」「消えた字」「上書き」のほかに「誤った知らせ」（無いファイルや、1つしか残っていないファイルに
 * ついて言う）と、こちらから頼んだ保存の回数・変わるまでの秒数を数える。
 */

interface FaceState { idleFrom: number; savedAt: number; held: boolean; composing: () => boolean }
const hooks = vi.hoisted(() => ({
  face: (_from: string): FaceState[] => [],
  moved: (_from: string, _to: string): void => undefined,
}));

vi.mock("../../../src/features/manuscriptEditor", () => ({
  carryAppearanceToRenamed: () => undefined,
  closeRenamedManuscript: () => undefined,
  settleOpenManuscripts: async () => [],
  manuscriptRenameFaces: (from: string) => {
    const faces = hooks.face(from);
    return {
      count: faces.length,
      idleMs: () => Math.min(Infinity, ...faces.map((face) => Date.now() - face.idleFrom)),
      saveIdleMs: () => Math.min(Infinity, ...faces.map((face) => Date.now() - face.savedAt)),
      hold: async () => {
        await new Promise((resolve) => setTimeout(resolve, 3));
        for (const face of faces) if (!face.composing()) face.held = true;
        return faces.every((face) => face.held);
      },
      block: async () => true,
      prepare: () => undefined,
      moved: async (to: string) => hooks.moved(from, to),
      release: () => faces.forEach((face) => (face.held = false)),
    };
  },
}));
vi.mock("../../../src/features/episodeLedgers", async (original) => ({
  ...(await original<typeof import("../../../src/features/episodeLedgers")>()),
  followEpisodeFileRenames: async () => ({
    chapters: 0, book: 0, timeline: 0, posting: 0, synopses: 0, readings: 0, failures: [],
  }),
  renameFollowNotice: (text: string) => ({ warn: false, text }),
}));
vi.mock("../../../src/core/actorContext", async (original) => ({
  ...(await original<typeof import("../../../src/core/actorContext")>()),
  recordEdit: async () => undefined,
  isEditorMode: () => false,
}));
vi.mock("../../../src/core/workRegistry", async (original) => ({
  ...(await original<typeof import("../../../src/core/workRegistry")>()),
  readWorkConfig: async () => undefined,
}));
vi.mock("../../../src/core/fileLockStore", () => ({ editorLockOf: async () => undefined }));
vi.mock("../../../src/core/logger", async (original) => ({
  ...(await original<typeof import("../../../src/core/logger")>()),
  workLog: () => ({ line: () => undefined }),
}));
vi.mock("../../../src/views/notify", async (original) => ({
  ...(await original<typeof import("../../../src/views/notify")>()),
  notifyDone: () => undefined,
}));

const { NoteTitleRenamer } = await import("../../../src/features/noteTitleRename");
const { applyEpisodeRename } = await import("../../../src/features/episodeCopy");
await import("../../../src/features/presave");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const bytes = (text: string) => new TextEncoder().encode(text);
let disk: Map<string, Uint8Array>;
let worlds: World[];
let target: InstanceType<typeof NoteTitleRenamer>;

interface Rules {
  mode: "ask" | "auto";
  write: number;
  participants: number;
  /** 保存の参加者が、行末の空白を落とす */
  trims?: boolean;
  faces?: number;
  /** 変換中で止められない時刻まで（ms）。2枚のときは片方だけ */
  composingUntil?: number;
  oldTitle?: string;
  /** 保存のあと、話の一覧が返るまでの時間（保存のたびに控えが捨てられ、作品全体を走査し直す） */
  listDelay?: number;
}

/** 開いている文書1つ。保存の段は noteTitleRenameSaves.test.ts と同じ、VS Code の順番の写し */
class Doc {
  isDirty = false;
  isClosed = false;
  version = 1;
  /** 製品の保存が書いている途中か */
  productWriting = false;
  base: string;
  private running: { version: number; asking: boolean; promise: Promise<void> } | undefined;
  constructor(readonly world: World, readonly uri: { fsPath: string }, public text: string) {
    this.base = text;
  }
  getText(): string { return this.text; }
  onDisk(): string | undefined {
    const found = disk.get(this.uri.fsPath);
    return found && new TextDecoder().decode(found);
  }
  set(text: string): void {
    this.text = text;
    this.version += 1;
    this.isDirty = this.text !== this.base;
  }
  /** 製品から頼まれた保存 */
  save(): Promise<boolean> {
    return this.run(false, "product");
  }
  async run(force: boolean, by: "product" | "author" | "auto"): Promise<boolean> {
    await this.doSave(force, by);
    return !this.isDirty;
  }
  private async doSave(force: boolean, by: string): Promise<void> {
    if (this.running?.asking) return;
    if (this.running?.version === this.version) return this.running.promise;
    if (!force && !this.isDirty) return;
    if (this.running) {
      await this.running.promise;
      return this.doSave(force, by);
    }
    return this.write(by);
  }
  private async write(by: string): Promise<void> {
    const { rules } = this.world;
    let done = (): void => undefined;
    const running = { version: this.version, asking: true, promise: new Promise<void>((resolve) => (done = resolve)) };
    this.running = running;
    if (by === "product") this.world.productWrites += 1;
    this.productWriting = by === "product";
    target.saveStarted(this as never);
    await sleep(rules.participants);
    if (rules.trims) this.text = this.text.replace(/[ 　]+$/gm, "");
    running.asking = false;
    running.version = this.version;
    const text = this.text;
    // 外で書き換わっていれば断る（VS Code の照合）。ファイルが無ければ作り直す
    const now = this.onDisk();
    if (now !== undefined && now !== this.base) {
      this.isDirty = true;
    } else {
      await sleep(rules.write);
      disk.set(this.uri.fsPath, bytes(text));
      this.base = text;
      if (this.version === running.version) this.isDirty = false;
      this.world.listStale = true;
      target.saveFinished(this as never);
    }
    this.running = undefined;
    this.productWriting = false;
    done();
  }
}

class World {
  readonly work: WorkEntry;
  readonly folder: string;
  readonly t0 = Date.now();
  readonly faces: FaceState[];
  readonly docs: Doc[] = [];
  doc: Doc;
  productWrites = 0;
  /** 止めている間に押されて、入らなかった打鍵 */
  refusedKeys = 0;
  typed: string[] = [];
  asked = 0;
  falseNotices: string[] = [];
  told = false;
  /** こちらの保存が書いている、まさにその途中で、外のファイルが動いた（直前の確かめでは防げない） */
  raced = false;
  listStale = false;
  private listing: Promise<void> | undefined;
  /** 走査し直している間に頼んだものは、同じ走査を待つ（作品一覧の getEpisodes と同じ） */
  async list(): Promise<string[]> {
    if (this.listStale && !this.listing) {
      this.listStale = false;
      this.listing = sleep(this.rules.listDelay ?? 0).then(() => void (this.listing = undefined));
    }
    await this.listing;
    return this.names();
  }
  renamedAt: number | undefined;
  expected: string[] = [];
  constructor(readonly id: number, readonly rules: Rules) {
    this.folder = fsPathOf(`scene${id}`, "本文");
    this.work = { id: `w${id}`, title: "note", folderPath: fsPathOf(`scene${id}`), registeredAt: "" };
    this.faces = Array.from({ length: rules.faces ?? 1 }, (_, index) => ({
      idleFrom: -Infinity,
      savedAt: -Infinity,
      held: false,
      composing: () => index === (rules.faces ?? 1) - 1 && Date.now() - this.t0 < (rules.composingUntil ?? 0),
    }));
    const name = rules.oldTitle ? `2026-12-13_${rules.oldTitle}.md` : "2026-12-13.md";
    const text = `# 題の${id}番\n\n本文。\n`;
    this.doc = this.open(name, text);
    disk.set(this.doc.uri.fsPath, bytes(text));
  }
  get title(): string { return `題の${this.id}番`; }
  open(name: string, text: string): Doc {
    const doc = new Doc(this, Uri.file(paths.join(this.folder, name)) as unknown as { fsPath: string }, text);
    this.docs.push(doc);
    return doc;
  }
  names(): string[] {
    return [...disk.keys()].filter((key) => key.startsWith(this.folder)).map((key) => paths.basename(key));
  }
  edit(change: (text: string) => string): boolean {
    if (this.faces.some((face) => face.held)) {
      this.refusedKeys += 1;
      return false;
    }
    this.doc.set(change(this.doc.text));
    this.faces[0].idleFrom = Date.now();
    return true;
  }
  type(key: string): void {
    if (this.edit((text) => text + key)) this.typed.push(key);
  }
  retitle(title: string): void {
    this.edit((text) => text.replace(/^# .*/, `# ${title}`));
  }
  async press(): Promise<void> {
    if (this.faces.some((face) => face.held)) return;
    const { doc } = this;
    this.faces[0].savedAt = Date.now();
    void doc.run(true, "author");
    await sleep(5);
    // 走っている本体の保存に断られたら、書き終わりを待って頼み直す（runSaveRequest）
    for (let i = 0; i < 100 && !(await doc.run(false, "author")); i++) await sleep(25);
    if (!doc.isDirty) target.savedByAuthor(doc as never);
  }
  /** 名前が変わって、新しい名前の面で開き直した */
  moved(to: string): void {
    this.renamedAt ??= Date.now();
    const old = this.doc;
    // 未保存の面は閉じない（製品の closeRenamedManuscript と同じ）
    if (!old.isDirty) old.isClosed = true;
    const found = disk.get(to.replace(/^[A-Z]:/, (drive) => drive.toLowerCase()));
    this.doc = this.open(paths.basename(to), found ? new TextDecoder().decode(found) : "");
    this.faces.forEach((face) => (face.held = false));
  }
}

interface Tally {
  runs: number;
  split: number;
  /** 割れた・上書きしたうち、こちらの書き込みの途中で外が動いたもの（直前の確かめでは防げない） */
  raced: number;
  untold: number;
  lost: number;
  overwritten: number;
  falseNotices: number;
  /** 変えなかった */
  kept: number;
  /** こちらから頼んで書いた回数（1つの場面での最大） */
  writes: number;
  /** 保存から名前が変わるまでの秒（最大） */
  seconds: number;
  /** 止めている間に入らなかった打鍵（最大） */
  refusedKeys: number;
  /** 出した訊く知らせ（最大） */
  asked: number;
}

type Play = (world: World) => Promise<void>;
interface Scene { rules: Rules; play: Play }

async function run(label: string, scenes: Scene[], ms = 70_000): Promise<Tally> {
  const tally: Tally = {
    runs: 0, split: 0, raced: 0, untold: 0, lost: 0, overwritten: 0, falseNotices: 0, kept: 0, writes: 0, seconds: 0, refusedKeys: 0, asked: 0,
  };
  for (let from = 0; from < scenes.length; from += 60) {
    disk.clear();
    worlds = scenes.slice(from, from + 60).map((scene, index) => new World(from + index, scene.rules));
    worlds.forEach((world, index) => void scenes[from + index].play(world));
    await vi.advanceTimersByTimeAsync(ms);
    for (const world of worlds) {
      const files = world.names();
      const texts = files.map((name) => new TextDecoder().decode(disk.get(paths.join(world.folder, name))));
      const all = [...texts, ...world.docs.filter((doc) => doc.isDirty && !doc.isClosed).map((doc) => doc.text)].join("\n");
      tally.runs += 1;
      if (files.length > 1) {
        if (world.raced) tally.raced += 1;
        else tally.split += 1;
        if (!world.told) tally.untold += 1;
      }
      if (world.typed.some((key) => !all.includes(key))) tally.lost += 1;
      if (world.expected.some((text) => !all.includes(text))) {
        if (world.raced) tally.raced += 1;
        else tally.overwritten += 1;
      }
      if (world.falseNotices.length > 0) tally.falseNotices += 1;
      if (world.renamedAt === undefined) tally.kept += 1;
      else tally.seconds = Math.max(tally.seconds, Math.round((world.renamedAt - world.t0) / 100) / 10);
      tally.writes = Math.max(tally.writes, world.productWrites);
      tally.refusedKeys = Math.max(tally.refusedKeys, world.refusedKeys);
      tally.asked = Math.max(tally.asked, world.asked);
    }
  }
  // 数を見たいとき：NOVELAI_SHOW_TALLY=1
  if (process.env.NOVELAI_SHOW_TALLY) console.log(`${label} ${JSON.stringify(tally)}`);
  return tally;
}

function each(rules: Array<Partial<Rules>>, plays: Play[]): Scene[] {
  const made: Scene[] = [];
  for (const mode of ["ask", "auto"] as const)
    for (const write of [0, 100, 300, 600])
      for (const participants of [0, 100, 700])
        for (const one of rules) for (const play of plays) made.push({ rules: { mode, write, participants, ...one }, play });
  return made;
}

/** raced は、割れても必ず知らせること（untold が0）だけを見る */
const NONE = { split: 0, untold: 0, lost: 0, overwritten: 0, falseNotices: 0 };

beforeEach(() => {
  vi.useFakeTimers();
  disk = new Map();
  worlds = [];
  const fs = memoryFs(disk, { readDirectory: "filesOnly" });
  workspace.fs = fs;
  Object.defineProperty(workspace, "textDocuments", {
    configurable: true,
    get: () => worlds.flatMap((world) => world.docs.filter((doc) => !doc.isClosed)),
  });
  hooks.face = (from) => worlds.find((world) => paths.isSamePath(world.doc.uri.fsPath, from))?.faces ?? [];
  hooks.moved = (from, to) => worlds.find((world) => paths.isSamePath(world.doc.uri.fsPath, from))?.moved(to);
  const ofFile = (file: string): World | undefined =>
    worlds.find((world) => paths.isPathInside(world.work.folderPath, file));
  (workspace as unknown as { getConfiguration: unknown }).getConfiguration = (_section: string, uri?: { fsPath: string }) => ({
    get: (key: string, fallback?: unknown) =>
      key === "noteEditor.titleToFileName" ? ofFile(uri!.fsPath)?.rules.mode : fallback,
    update: async () => undefined,
  });
  window.showInformationMessage = ((text: string, button?: string) => {
    const world = worlds.find((one) => text.includes(one.title));
    if (world) world.asked += 1;
    return new Promise((resolve) => setTimeout(() => resolve(button), 300));
  }) as typeof window.showInformationMessage;
  window.showWarningMessage = (async (text: string) => {
    // 名前の出てくる作品を探し、言っているファイルが今あるかを見る
    const world = worlds.find((one) => text.includes(one.title) || text.includes(one.rules.oldTitle ?? "\n"));
    if (!world || !/同じ話が|もう一度できました|保存していない字/.test(text)) return;
    world.told = true;
    const files = world.names();
    const unsavedOnly = /保存していない字/.test(text) && !/もう一度できました|更新/.test(text);
    const real = unsavedOnly ? files.length >= 1 && world.docs[0].isDirty : files.length >= 2;
    if (!real) world.falseNotices.push(text);
  }) as typeof window.showWarningMessage;
  target = new NoteTitleRenamer({
    workOf: (filePath) => ofFile(filePath)?.work,
    episodesOf: async (work) => {
      const world = worlds.find((one) => one.work === work)!;
      return (await world.list()).map((fileName) => ({
        ...parseEpisodeFileName(fileName), fileName, filePath: paths.join(world.folder, fileName),
      })) as unknown as EpisodeFile[];
    },
    state: { get: () => undefined, update: async () => undefined },
    refresh: () => undefined,
  });
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(workspace, "textDocuments", { configurable: true, writable: true, value: [] });
});

/** 0.5秒打っては rest だけ休む、を書き続ける */
const keepsWriting = (rest: number): Play => async (world) => {
  void world.press();
  for (let i = 0; Date.now() - world.t0 < 62_000 && world.renamedAt === undefined; i++) {
    for (let j = 0; j < 5; j++) {
      world.type(`〈${i}-${j}〉`);
      await sleep(100);
    }
    await sleep(rest);
  }
};

describe("書き続ける", () => {
  test("手休めが1秒以上なら5秒以内に変わる。こちらからの保存は2回まで。打鍵を取りこぼさない", async () => {
    const all = each([{}], [1000, 1500, 2500, 3500].map(keepsWriting));
    // 保存にかかる時間がふつう（0.1秒まで）のもの
    const quick = await run("手休め 1〜3.5秒（保存 0.1秒まで）", all.filter(({ rules }) => rules.write + rules.participants <= 100));
    expect(quick).toMatchObject({ ...NONE, kept: 0 });
    expect(quick.writes).toBeLessThanOrEqual(2);
    expect(quick.seconds).toBeLessThanOrEqual(5);
    expect(quick.refusedKeys).toBe(0);
    // 保存が手休めより遅いと、書く間に続きを打たれる。変えないことはあるが、保存をくり返さず、打鍵も止めない
    const slow = await run("手休め 1〜3.5秒（保存 0.2〜1.3秒）", all.filter(({ rules }) => rules.write + rules.participants > 100));
    expect(slow).toMatchObject(NONE);
    expect(slow.writes).toBeLessThanOrEqual(2);
    expect(slow.refusedKeys).toBe(0);
  }, 120_000);

  test("手休めが無ければ変えない。その間、こちらから何度も保存しない", async () => {
    const busy = await run("手休め 0.3〜0.7秒", each([{}], [300, 700].map(keepsWriting)));
    expect(busy).toMatchObject(NONE);
    expect(busy.writes).toBeLessThanOrEqual(2);
  }, 120_000);
});

describe("話数の多い作品（保存のたびに、話の一覧の返事が遅れる）", () => {
  test.each([1000, 1500])("手休め %d ミリ秒で書き続けても、名前が変わる", async (rest) => {
    for (const listDelay of [300, 1000, 3000]) {
      const scenes = each([{ listDelay }], [keepsWriting(rest)]).filter(
        ({ rules }) => rules.write + rules.participants <= 100
      );
      const tally = await run(`手休め ${rest}・一覧の遅れ ${listDelay}`, scenes);
      expect.soft(tally, `一覧の遅れ ${listDelay}`).toMatchObject({ ...NONE, kept: 0, refusedKeys: 0 });
      expect.soft(tally.writes).toBeLessThanOrEqual(2);
    }
  }, 120_000);
});

describe("自動保存・保存の参加者・変換中・面が2枚", () => {
  const autoSaves = (kind: "afterDelay" | "onFocusChange", rest: number): Play => async (world) => {
    void world.press();
    for (let i = 0; Date.now() - world.t0 < 30_000 && world.renamedAt === undefined; i++) {
      for (let j = 0; j < 5; j++) {
        world.type(`〈${i}-${j}〉`);
        await sleep(100);
      }
      const { doc } = world;
      if (kind === "onFocusChange") void doc.run(false, "auto");
      else if (rest > 1000) setTimeout(() => void doc.run(false, "auto"), 1000);
      await sleep(rest);
    }
  };
  test("自動保存（afterDelay・onFocusChange）が重なっても割れない", async () => {
    const tally = await run(
      "自動保存",
      each([{}], [700, 1500, 3500].flatMap((rest) => [autoSaves("afterDelay", rest), autoSaves("onFocusChange", rest)]))
    );
    expect(tally).toMatchObject(NONE);
    expect(tally.writes).toBeLessThanOrEqual(2);
  }, 120_000);

  const once: Play = async (world) => {
    world.type("字  \n");
    world.typed = ["字"];
    await world.press();
  };
  test("参加者が本文を直しても（末尾の空白）、変換が続いていても、面が2枚でも割れない", async () => {
    const tally = await run(
      "参加者が直す・変換中・2枚",
      each(
        [{ trims: true }, { composingUntil: 9000 }, { faces: 2 }, { faces: 2, composingUntil: 9000, trims: true }],
        [once, keepsWriting(1500)]
      )
    );
    expect(tally).toMatchObject(NONE);
    expect(tally.writes).toBeLessThanOrEqual(2);
    // 変えないのは、保存が手休めより遅く、書くたびに続きを打たれたものだけ
    expect(tally.kept).toBeLessThanOrEqual(tally.runs / 8);
  }, 120_000);
  test("変換がずっと続いたら変えない。その間、保存をくり返さない", async () => {
    const tally = await run("変換がずっと続く", each([{ composingUntil: 100_000 }], [once, keepsWriting(1500)]));
    expect(tally).toMatchObject(NONE);
    expect(tally.kept).toBe(tally.runs);
    expect(tally.writes).toBeLessThanOrEqual(2);
  }, 120_000);
});

describe("待つ間に、ほかの道でファイルが動く", () => {
  const TIMES = [50, 500, 1500, 1950, 2050, 2200, 2400, 2700, 3100, 3600];
  const after = (ms: number, dirty: boolean, act: (world: World) => void): Play => async (world) => {
    void world.press();
    if (dirty) setTimeout(() => world.type("〈続き〉"), Math.min(ms, 900) - 20);
    await sleep(ms);
    world.raced = world.docs[0].productWriting;
    act(world);
  };
  const oldFile = (world: World): string => world.docs[0].uri.fsPath;
  /** もう書けていた字は、外で消した・書き換えた人が消したもの。未保存の字だけを数える */
  const onlyUnsaved = (world: World): void => {
    if (!world.docs[0].isDirty) world.typed = [];
  };
  /** 作者の保存（本体の強制の書き込み）が作り直すのは VS Code の動き。書き終えてから動かす */
  const quickSaves = (scenes: Scene[], ms: number): Scene[] =>
    scenes.filter(({ rules }) => rules.write + rules.participants < ms);

  test.each([false, true])("外で名前が変わる（未保存の字：%s）：古い名前のファイルを作り直さない", async (dirty) => {
    const scenes = TIMES.flatMap((ms) =>
      quickSaves(
        each([{}], [after(ms, dirty, (world) => {
          const text = disk.get(oldFile(world));
          if (!text) return;
          disk.delete(oldFile(world));
          disk.set(paths.join(world.folder, `外で変えた_${world.title}.md`), text);
        })]),
        ms
      )
    );
    expect(await run(`外からの改名（未保存 ${dirty}）`, scenes)).toMatchObject(NONE);
  }, 120_000);

  test("外で消える：作り直さない。未保存の字は文書に残る", async () => {
    let revived = 0;
    const scenes = TIMES.flatMap((ms) =>
      quickSaves(each([{}], [after(ms, true, (world) => {
        onlyUnsaved(world);
        if (disk.delete(oldFile(world)) && !world.raced) {
          setTimeout(() => { if (world.names().length > 0) revived += 1; }, 20_000);
        }
      })]), ms)
    );
    expect(await run("外からの削除", scenes)).toMatchObject(NONE);
    expect(revived).toBe(0);
  }, 120_000);

  test("外で書き換わる：上書きしない", async () => {
    const scenes = TIMES.flatMap((ms) =>
      quickSaves(each([{}], [after(ms, true, (world) => {
        onlyUnsaved(world);
        const [name] = world.names();
        disk.set(paths.join(world.folder, name), bytes(`# ${world.title}\n\n外で直した。\n`));
        world.expected = ["外で直した"];
      })]), ms)
    );
    expect(await run("外からの書き換え", scenes)).toMatchObject(NONE);
  }, 120_000);

  test("F2 での改名と重なる：割れない", async () => {
    const scenes = TIMES.flatMap((ms) =>
      quickSaves(each([{}], [after(ms, true, (world) => void (async () => {
        const from = world.doc;
        if (from.isDirty) await from.run(false, "author");
        const fileName = paths.basename(from.uri.fsPath);
        if (!disk.has(from.uri.fsPath) || world.renamedAt !== undefined) return;
        const episode = { ...parseEpisodeFileName(fileName), fileName, filePath: from.uri.fsPath } as unknown as EpisodeFile;
        if (await applyEpisodeRename(world.work, episode, `2026-12-13_F2の${world.id}番.md`, "F2", "")) {
          if (world.doc === from) world.moved(paths.join(world.folder, `2026-12-13_F2の${world.id}番.md`));
        }
      })())]), ms)
    );
    expect(await run("F2 と重なる", scenes)).toMatchObject(NONE);
  }, 120_000);
});

describe("改名のあとの、2回目の改名", () => {
  const second = (gap: number, back: boolean): Play => async (world) => {
    void world.press();
    while (world.renamedAt === undefined && Date.now() - world.t0 < 20_000) await sleep(20);
    await sleep(gap);
    world.retitle(back ? world.rules.oldTitle! : `${world.title}の次`);
    void world.press();
  };
  test.each([true, false])("題を元へ戻す（%s）・別の題にする：割れず、誤った知らせを出さない", async (back) => {
    const scenes = [0, 300, 700, 1000, 1700, 3000].flatMap((gap) =>
      each([{}], [second(gap, back)])
    );
    scenes.forEach((scene, index) => (scene.rules.oldTitle = `前の${index}番`));
    expect(await run(`2回目の改名（元へ戻す ${back}）`, scenes)).toMatchObject({ ...NONE, kept: 0 });
  }, 120_000);

  test("改名のすぐあとに、F2 で元の名前へ戻す：唯一の原稿について、片づけるように言わない", async () => {
    const scenes = [100, 900, 1100, 2500, 3900].flatMap((gap) =>
      each([{}], [async (world) => {
        void world.press();
        while (world.renamedAt === undefined) await sleep(20);
        await sleep(gap);
        const from = world.doc.uri.fsPath;
        const fileName = paths.basename(from);
        const episode = { ...parseEpisodeFileName(fileName), fileName, filePath: from } as unknown as EpisodeFile;
        await applyEpisodeRename(world.work, episode, `2026-12-13_${world.rules.oldTitle}.md`, "F2", "");
      }])
    );
    scenes.forEach((scene, index) => (scene.rules.oldTitle = `前の${index}番`));
    expect(await run("F2 で元へ戻す", scenes)).toMatchObject({ ...NONE, kept: 0 });
  }, 120_000);
});

test("題を直して続けて保存しても、訊くのは最後の保存から間が空いてから1回だけ", async () => {
  const scenes = each([{}], [async (world) => {
    for (const title of ["い", "ろ", "は"]) {
      world.retitle(`${world.title}${title}`);
      await world.press();
      await sleep(600);
    }
  }]).filter((scene) => scene.rules.mode === "ask");
  const tally = await run("題を直して続けて保存", scenes);
  expect(tally).toMatchObject({ ...NONE, kept: 0, asked: 1 });
}, 120_000);
