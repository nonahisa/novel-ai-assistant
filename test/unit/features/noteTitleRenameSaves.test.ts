import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { fsPathOf } from "../support/osPath";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import * as paths from "../../../src/core/paths";
import { parseEpisodeFileName } from "../../../src/core/episodeParser";

/**
 * 名前を変えるときの、走っている保存との間合いの総当たり（設計書6.69「記事の題をファイル名へ」）。
 *
 * 偽の文書は、VS Code の本体の `doSave` の判定の順番を写したもの：
 * ①保存の参加者を処理中なら、待たずに「保存できている」と返す ②同じ版の保存が走っていれば合流する
 * ③未変更で強制でなければ何もしない ④Ctrl+S は未変更でも書き、ファイルが無ければ作り直す
 *
 * 数えるのは「2つに割れた」「消えた字」「上書き」と、断りすぎていないかを見る「変えなかった」。
 */

interface FakeFace { idleFrom: number; savedAt: number; held: boolean }
const faces = vi.hoisted(() => new Map<string, { idleFrom: number; savedAt: number; held: boolean }>());

vi.mock("../../../src/features/manuscriptEditor", () => ({
  carryAppearanceToRenamed: () => undefined,
  closeRenamedManuscript: () => undefined,
  settleOpenManuscripts: async () => [],
  manuscriptRenameFaces: (from: string) => {
    const face = faces.get(from.replace(/^[A-Z]:/, (drive) => drive.toLowerCase()))!;
    return {
      count: 1,
      idleMs: () => Date.now() - face.idleFrom,
      saveIdleMs: () => Date.now() - face.savedAt,
      hold: async () => {
        await new Promise((resolve) => setTimeout(resolve, 3));
        face.held = true;
        return true;
      },
      block: async () => true,
      prepare: () => undefined,
      moved: async () => undefined,
      release: () => void (face.held = false),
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
vi.mock("../../../src/views/notify", async (original) => ({
  ...(await original<typeof import("../../../src/views/notify")>()),
  notifyDone: () => undefined,
}));

const { NoteTitleRenamer } = await import("../../../src/features/noteTitleRename");
// 名前を変える途中で動的に読むので、偽の時計を回す前に読んでおく
await import("../../../src/features/presave");
type Renamer = InstanceType<typeof NoteTitleRenamer>;

const OLD = "2026-12-13.md";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const bytes = (text: string) => new TextEncoder().encode(text);

interface Scene {
  mode: "ask" | "auto";
  /** 2回目の Ctrl+S までの間（ms）。undefined なら1回だけ */
  gap?: number;
  /** 書き込みにかかる時間 */
  write: number;
  /** 保存の参加者の処理にかかる時間 */
  participants: number;
  /** 始まりの知らせが、参加者の処理の終わり際に遅れて届く */
  lateNotice?: boolean;
  /** 2回目の保存の直後にすること */
  extra?: "type" | "typeAndUndo" | "sameName";
  /** この時刻からの保存は断られる（書けない） */
  refuseFrom?: number;
}

let disk: Map<string, Uint8Array>;
let warned: string[];
let target: Renamer;
const worlds = new Map<string, World>();
const tell = (one: unknown) => one as {
  saveStarted?(document: unknown): void;
  saveFinished?(document: unknown): void;
  savedByAuthor(document: unknown): void;
};

class World {
  readonly work: WorkEntry;
  readonly path: string;
  readonly uri: { fsPath: string };
  readonly title: string;
  readonly newName: string;
  readonly face: FakeFace;
  text: string;
  isDirty = false;
  version = 1;
  typed = false;
  /** 作者の保存が、題の確かめまで届いたか（打ち足しと重なって保存が通らなければ届かない） */
  reached = false;
  private readonly t0 = Date.now();
  private running: { version: number; asking: boolean; promise: Promise<void> } | undefined;

  constructor(readonly id: number, readonly scene: Scene) {
    this.work = { id: `w${id}`, title: "note", folderPath: fsPathOf(`note${id}`), registeredAt: "" };
    this.path = fsPathOf(`note${id}`, "本文", OLD);
    this.uri = Uri.file(this.path) as unknown as { fsPath: string };
    this.title = `題の${id}番`;
    this.newName = `2026-12-13_${this.title}.md`;
    this.text = `# ${this.title}\n\n本文。\n`;
    this.face = { idleFrom: -Infinity, savedAt: -Infinity, held: false };
    faces.set(this.path, this.face);
    disk.set(this.uri.fsPath, bytes(this.text));
  }
  getText(): string { return this.text; }
  edit(change: (text: string) => string): void {
    if (this.face.held) return;
    this.text = change(this.text);
    this.version += 1;
    this.face.idleFrom = Date.now();
    this.isDirty = this.text !== new TextDecoder().decode(disk.get(this.uri.fsPath));
  }
  save(force = false): Promise<boolean> {
    return this.doSave(force).then(() => !this.isDirty);
  }
  private async doSave(force: boolean): Promise<void> {
    if (this.running?.asking) return;
    if (this.running?.version === this.version) return this.running.promise;
    if (!force && !this.isDirty) return;
    if (this.running) {
      await this.running.promise;
      return this.doSave(force);
    }
    const promise = this.write();
    return promise;
  }
  private async write(): Promise<void> {
    const { participants, write, lateNotice, refuseFrom } = this.scene;
    let done = (): void => undefined;
    const running = { version: this.version, asking: true, promise: new Promise<void>((resolve) => (done = resolve)) };
    this.running = running;
    const started = () => tell(target).saveStarted?.(this);
    if (lateNotice) setTimeout(started, participants);
    else started();
    await sleep(participants);
    running.asking = false;
    running.version = this.version;
    const text = this.text;
    await sleep(write);
    this.running = undefined;
    if (refuseFrom !== undefined && Date.now() - this.t0 >= refuseFrom) {
      this.isDirty = true;
    } else {
      // 無ければ作り直す（本体の強制の保存と同じ）
      disk.set(this.uri.fsPath, bytes(text));
      if (this.version === running.version) this.isDirty = false;
      tell(target).saveFinished?.(this);
    }
    done();
  }
  /** Ctrl+S：本体の強制の保存と、画面からの保存の頼みが両方走る */
  async press(): Promise<void> {
    if (this.face.held || !disk.has(this.uri.fsPath)) return;
    this.face.savedAt = Date.now();
    void this.save(true);
    await sleep(5);
    if (!(await this.save())) return;
    this.reached = true;
    tell(target).savedByAuthor(this);
  }
  async play(): Promise<void> {
    void this.press();
    if (this.scene.gap === undefined) return;
    await sleep(this.scene.gap);
    if (!disk.has(this.uri.fsPath)) return;
    void this.press();
    await sleep(10);
    if (this.scene.extra === "type") {
      const before = this.text;
      this.edit((text) => text + "続き");
      this.typed = this.text !== before;
    }
    if (this.scene.extra === "typeAndUndo") {
      const before = this.text;
      this.edit((text) => text + "字");
      await sleep(10);
      this.edit(() => before);
    }
    if (this.scene.extra === "sameName") {
      const other = fsPathOf(`note${this.id}`, "本文", this.newName);
      if (!disk.has(other)) disk.set(other, bytes("別の話"));
    }
  }
  has(name: string): boolean { return disk.has(fsPathOf(`note${this.id}`, "本文", name)); }
  read(name: string): string {
    const found = disk.get(fsPathOf(`note${this.id}`, "本文", name));
    return found ? new TextDecoder().decode(found) : "";
  }
}

interface Tally {
  runs: number;
  /** 古い名前と新しい名前の両方がある */
  split: number;
  /** 割れたのに、知らせが出ていない */
  untold: number;
  /** 消えた字 */
  lost: number;
  overwritten: number;
  /** 作者の保存が届いたのに変えなかった（同じ名前のファイルがあったものは除く） */
  kept: number;
  /** 同じ名前のファイルが先にできていて、変えなかった */
  sameName: number;
}

async function run(scenes: Scene[]): Promise<Tally> {
  const tally: Tally = { runs: 0, split: 0, untold: 0, lost: 0, overwritten: 0, kept: 0, sameName: 0 };
  for (let from = 0; from < scenes.length; from += 80) {
    disk.clear();
    faces.clear();
    worlds.clear();
    warned.length = 0;
    const now = scenes.slice(from, from + 80).map((scene, index) => new World(from + index, scene));
    for (const world of now) worlds.set(world.work.folderPath, world);
    (workspace as unknown as { textDocuments: unknown[] }).textDocuments = now;
    for (const world of now) void world.play();
    await vi.advanceTimersByTimeAsync(80_000);
    for (const world of now) {
      const { scene } = world;
      tally.runs += 1;
      const other = world.read(world.newName) === "別の話";
      const renamed = world.has(world.newName) && !other;
      if (renamed && world.has(OLD)) {
        tally.split += 1;
        if (!warned.some((text) => text.includes(world.newName) && text.includes("同じ話が2つのファイルにあります"))) tally.untold += 1;
      }
      if (other) tally.sameName += 1;
      else if (!renamed && world.reached) tally.kept += 1;
      if (world.typed && ![world.read(world.newName), world.read(OLD), world.isDirty ? world.text : ""].some((text) => text.includes("続き"))) tally.lost += 1;
      if (scene.extra === "sameName" && world.has(OLD) && !renamed && !other) tally.overwritten += 1;
      if (!world.has(OLD) && !world.has(world.newName)) tally.lost += 1;
    }
  }
  return tally;
}

function scenes(participants: readonly number[], late: readonly boolean[], extras: ReadonlyArray<Scene["extra"]>): Scene[] {
  const made: Scene[] = [];
  for (const mode of ["ask", "auto"] as const)
    for (const gap of [0, 150, 300, 500, 700, 790, 900, 1100, 1300, 1500])
      for (const write of [0, 100, 300, 600])
        for (const one of participants)
          for (const lateNotice of late)
            for (const extra of extras) made.push({ mode, gap, write, participants: one, lateNotice, extra });
  return made;
}

beforeEach(() => {
  vi.useFakeTimers();
  disk = new Map();
  warned = [];
  workspace.fs = memoryFs(disk);
  (workspace as unknown as { getConfiguration: unknown }).getConfiguration = (_section: string, uri?: { fsPath: string }) => ({
    get: (key: string, fallback?: unknown) => {
      if (key !== "noteEditor.titleToFileName") return fallback;
      return [...worlds.values()].find((world) => uri?.fsPath === world.uri.fsPath)?.scene.mode ?? "ask";
    },
    update: async () => undefined,
  });
  window.showWarningMessage = (async (text: string) => void warned.push(text)) as typeof window.showWarningMessage;
  // 訊かれたら 300ms で［変える］を押す
  window.showInformationMessage = ((_text: string, button?: string) =>
    new Promise((resolve) => setTimeout(() => resolve(button), 300))) as typeof window.showInformationMessage;
  target = new NoteTitleRenamer({
    workOf: (filePath) => [...worlds.values()].find((world) => paths.isSamePath(world.path, filePath))?.work,
    episodesOf: async (work) => [{ ...parseEpisodeFileName(OLD), fileName: OLD, filePath: worlds.get(work.folderPath)!.path }] as unknown as EpisodeFile[],
    state: { get: () => undefined, update: async () => undefined },
    refresh: () => undefined,
  });
});
afterEach(() => void vi.useRealTimers());

const show = (label: string, tally: Tally): void => {
  // 数を見たいとき：NOVELAI_SHOW_TALLY=1
  if (process.env.NOVELAI_SHOW_TALLY) console.log(`${label} ${JSON.stringify(tally)}`);
};

describe("走っている保存と、名前の変更の間合い", () => {
  test("Ctrl+S を2回（参加者なし）：割れない・消えない・上書きしない", async () => {
    const tally = await run(scenes([0], [false], [undefined, "type", "typeAndUndo", "sameName"]));
    show("参加者0", tally);
    // 断りすぎない：変えないのは、同じ名前のファイルが先にできた回だけ
    expect(tally).toMatchObject({ split: 0, lost: 0, overwritten: 0, kept: 0 });
  }, 120_000);

  test("参加者の処理中は合流せずに返る・始まりの知らせが遅れる：1750ms まで割れない", async () => {
    const tally = await run(scenes([100, 700, 1500, 1750], [false, true], [undefined, "type", "typeAndUndo"]));
    show("参加者100〜1750", tally);
    expect(tally).toMatchObject({ split: 0, lost: 0, overwritten: 0, kept: 0 });
  }, 120_000);

  test("参加者が上限を越える（3000ms）：割れたときは、必ず後ろの備えが知らせる", async () => {
    const early = await run(scenes([3000], [false], [undefined, "typeAndUndo"]));
    show("参加者3000・始まりの知らせはすぐ", early);
    const late = await run(scenes([3000], [true], [undefined, "typeAndUndo"]));
    show("参加者3000・始まりの知らせが遅れる", late);
    expect(early).toMatchObject({ split: 0, lost: 0 });
    expect(late).toMatchObject({ untold: 0, lost: 0 });
  }, 120_000);

  test.each(["ask", "auto"] as const)("保存が断られて終わりの知らせが来ない（%s）：変えずに、1回だけ理由を出す", async (mode) => {
    disk.clear();
    const world = new World(9000, { mode, write: 0, participants: 0, refuseFrom: 100 });
    worlds.set(world.work.folderPath, world);
    (workspace as unknown as { textDocuments: unknown[] }).textDocuments = [world];
    void world.press();
    await vi.advanceTimersByTimeAsync(50);
    world.edit((text) => text + "続き");
    await vi.advanceTimersByTimeAsync(80_000);
    expect(world.has(OLD)).toBe(true);
    expect(world.has(world.newName)).toBe(false);
    expect(warned.filter((text) => text.includes("保存"))).toHaveLength(1);
    expect(warned.join("\n")).toMatch(/保存できなかったため|保存が終わらないため/);
    expect(world.face.held, "止めたままにしない").toBe(false);
  });
});
