import { beforeEach, describe, expect, test, vi } from "vitest";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { absPath, fsPathOf } from "../support/osPath";
import type { EpisodeFile, WorkEntry } from "../../../src/models/types";
import { parseEpisodeFileName } from "../../../src/core/episodeParser";

/**
 * 原稿（note）の題を、保存のあとに訊いてファイル名へ反映する（作者の頼み 2026-12-20。設計書6.69）。
 *
 * 面（manuscriptEditor）は偽物にし、訊く・訊かない・控え・設定・改名・扉絵・開き直しの頼みを見る。
 * 画面と文書の割り込みの総当たりは core/noteTitleFileName.test.ts。
 */

const face = vi.hoisted(() => ({
  calls: [] as string[],
  idle: Infinity,
  holdOk: true,
  onHold: undefined as (() => void) | undefined,
}));

vi.mock("../../../src/features/manuscriptEditor", () => ({
  carryAppearanceToRenamed: () => undefined,
  closeRenamedManuscript: () => void face.calls.push("close"),
  settleOpenManuscripts: async () => (face.calls.push("settle"), []),
  manuscriptRenameFaces: () => ({
    count: 1,
    idleMs: () => face.idle,
    hold: async () => {
      face.calls.push("hold");
      face.onHold?.();
      return face.holdOk;
    },
    block: async () => (face.calls.push("block"), true),
    prepare: () => void face.calls.push("prepare"),
    moved: async (to: string) => void face.calls.push(`moved ${to.split(/[\\/]/).pop()}`),
    release: () => void face.calls.push("release"),
  }),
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
  isEditorMode: () => editorMode,
}));
vi.mock("../../../src/core/workRegistry", async (original) => ({
  ...(await original<typeof import("../../../src/core/workRegistry")>()),
  readWorkConfig: async () => undefined,
}));
vi.mock("../../../src/core/fileLockStore", () => ({ editorLockOf: async () => lock }));
const done = vi.hoisted(() => [] as string[]);
vi.mock("../../../src/views/notify", async (original) => ({
  ...(await original<typeof import("../../../src/views/notify")>()),
  notifyDone: (text: string) => void done.push(text),
}));

const { NoteTitleRenamer } = await import("../../../src/features/noteTitleRename");

const work: WorkEntry = { id: "w", title: "note", folderPath: absPath("note"), registeredAt: "" };
const OLD = "2026-12-13.md";
const NEW = "2026-12-13_進捗報告6.md";
const at = (name: string) => absPath("note", "本文", name);
const onDisk = (name: string) => fsPathOf("note", "本文", name);
const TEXT = "# 進捗報告6\n\n本文。\n";

let editorMode = false;
let lock: unknown;
let disk: Map<string, Uint8Array>;
let setting: string;
let updates: Array<[string, unknown]>;
let asked: string[];
let warned: string[];
let state: Map<string, unknown>;
/** 知らせの答え。関数を呼ぶと押したことになる */
let answer: (picked: string | undefined) => void;

interface FakeDocument {
  uri: unknown;
  isDirty: boolean;
  text: string;
  getText(): string;
  save(): Promise<boolean>;
}
let document: FakeDocument;

function open(name: string, text: string): FakeDocument {
  const uri = Uri.file(at(name));
  const made: FakeDocument = {
    uri,
    isDirty: false,
    text,
    getText: () => made.text,
    save: async () => {
      disk.set(uri.fsPath, new TextEncoder().encode(made.text));
      made.isDirty = false;
      return true;
    },
  };
  (workspace as unknown as { textDocuments: unknown[] }).textDocuments = [made];
  return made;
}

function renamer(): InstanceType<typeof NoteTitleRenamer> {
  return new NoteTitleRenamer({
    workOf: (filePath) => (filePath.includes("ほか") ? undefined : work),
    episodesOf: async () =>
      [OLD, NEW].map((fileName) => ({ ...parseEpisodeFileName(fileName), fileName, filePath: at(fileName) })) as unknown as EpisodeFile[],
    state: { get: (key) => state.get(key), update: async (key, value) => void state.set(key, value) },
    refresh: () => void face.calls.push("refresh"),
  });
}

const save = (target: InstanceType<typeof NoteTitleRenamer>): void =>
  target.savedByAuthor(document as unknown as Parameters<typeof target.savedByAuthor>[0]);
const rest = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const names = () => [...disk.keys()].map((key) => key.split(/[\\/]/).pop());

beforeEach(() => {
  editorMode = false;
  lock = undefined;
  setting = "ask";
  updates = [];
  asked = [];
  warned = [];
  done.length = 0;
  state = new Map();
  face.calls.length = 0;
  face.idle = Infinity;
  face.holdOk = true;
  face.onHold = undefined;
  disk = new Map([[onDisk(OLD), new TextEncoder().encode(TEXT)]]);
  workspace.fs = memoryFs(disk);
  (workspace as unknown as { getConfiguration: unknown }).getConfiguration = () => ({
    get: (key: string, fallback?: unknown) => (key === "noteEditor.titleToFileName" ? setting : fallback),
    update: async (key: string, value: unknown) => void updates.push([key, value]),
  });
  window.showInformationMessage = ((text: string) => {
    asked.push(text);
    return new Promise((resolve) => (answer = resolve as typeof answer));
  }) as typeof window.showInformationMessage;
  window.showWarningMessage = (async (text: string) => void warned.push(text)) as typeof window.showWarningMessage;
  document = open(OLD, TEXT);
});

describe("訊く（既定）", () => {
  test("新しい名前を見せ、［変える］で1つだけ新しい名前になり、書いていた所を開き直す", async () => {
    save(renamer());
    await rest();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`「${OLD}」→「${NEW}」`);
    expect(names(), "押すまで変えない").toEqual([OLD]);
    answer("変える");
    await rest();
    expect(names()).toEqual([NEW]);
    expect(face.calls).toEqual(["hold", "settle", "block", "prepare", "close", `moved ${NEW}`, "refresh"]);
    expect(done).toEqual([`「${OLD}」を「${NEW}」に変えました。`]);
    expect(updates).toEqual([]);
  });

  test("［次回からは自動で変える］は、いま変えて、設定を auto にする", async () => {
    save(renamer());
    await rest();
    answer("次回からは自動で変える");
    await rest();
    expect(names()).toEqual([NEW]);
    expect(updates).toEqual([["noteEditor.titleToFileName", "auto"]]);
  });

  test("［今の名前のまま］は、同じ題の間は起動し直しても訊かない。題を変えたらまた訊く", async () => {
    save(renamer());
    await rest();
    answer("今の名前のまま");
    await rest();
    save(renamer());
    await rest();
    expect(asked).toHaveLength(1);
    document.text = "# 進捗報告7\n";
    save(renamer());
    await rest();
    expect(asked).toHaveLength(2);
    expect(names()).toEqual([OLD]);
  });

  test("出ている間は重ねて訊かない。閉じただけなら、次の保存でまた訊く", async () => {
    const target = renamer();
    save(target);
    save(target);
    await rest();
    save(target);
    await rest();
    expect(asked).toHaveLength(1);
    answer(undefined);
    await rest();
    save(target);
    await rest();
    expect(asked).toHaveLength(2);
  });

  test("訊いている間に題と本文が変わっていたら、いまの題で変え、打った字は保存してから移す", async () => {
    save(renamer());
    await rest();
    document.text = "# 新しい題\n\n本文と続き。\n";
    document.isDirty = true;
    answer("変える");
    await rest();
    expect(names()).toEqual(["2026-12-13_新しい題.md"]);
    expect(new TextDecoder().decode([...disk.values()][0])).toContain("続き");
  });

  test("訊いている間に別のタブへ替えても・原稿を閉じても、変えるのは訊いた原稿だけ", async () => {
    save(renamer());
    await rest();
    disk.set(onDisk("2026-12-14.md"), new TextEncoder().encode("# 別の題\n"));
    open("2026-12-14.md", "# 別の題\n");
    answer("変える");
    await rest();
    expect(names().sort()).toEqual([NEW, "2026-12-14.md"].sort());
  });

  test("訊いている間に同じ名前のファイルができたら、変えずに理由を1回だけ出す", async () => {
    const target = renamer();
    save(target);
    await rest();
    disk.set(onDisk(NEW), new TextEncoder().encode("別の話"));
    answer("変える");
    await rest();
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("同じ名前のファイル");
    expect(new TextDecoder().decode(disk.get(onDisk(NEW)))).toBe("別の話");
    expect(names()).toContain(OLD);
    expect(face.calls.at(-1), "打てるように戻す").toBe("release");
    save(target);
    await rest();
    expect(warned).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  test("止める直前に字が入ったら、手が止まるのを待ち直してから変える（黙って捨てない）", async () => {
    let first = true;
    face.onHold = () => {
      // 1回目は変換中で止められない
      face.holdOk = !first;
      first = false;
    };
    save(renamer());
    await rest();
    answer("変える");
    await rest(400);
    expect(face.calls.filter((one) => one === "hold")).toHaveLength(2);
    expect(names()).toEqual([NEW]);
  });
});

describe("自動", () => {
  test("訊かずに変え、元の名前も知らせる", async () => {
    setting = "auto";
    save(renamer());
    await rest(300);
    expect(names(), "保存が走り終わるのを待つ").toEqual([OLD]);
    await rest(900);
    expect(asked).toEqual([]);
    expect(names()).toEqual([NEW]);
    expect(done[0]).toContain(OLD);
  });

  test("待つ間に題を打ちかけていたら、変えない", async () => {
    setting = "auto";
    save(renamer());
    await rest(100);
    document.text = "# 進捗報告6の打ちか\n";
    document.isDirty = true;
    await rest(1100);
    expect(names()).toEqual([OLD]);
    expect(face.calls.at(-1)).toBe("release");
  });
});

describe("訊かない・変えない", () => {
  test.each([
    ["切", () => { setting = "off"; }],
    ["編集者モード", () => { editorMode = true; }],
    ["校閲中", () => { lock = { holderKind: "editor" }; }],
    ["題が空", () => { document.text = "# \n本文\n"; }],
    ["頭書きのある原稿", () => { document.text = "【タイトル】\n題\n\n【本文】\n# 別\n"; }],
    ["ファイル名と同じ題", () => { document = open(NEW, TEXT); }],
    ["作品の外", () => { document.uri = Uri.file(absPath("ほか", OLD)); }],
  ])("%s", async (_label, arrange) => {
    arrange();
    save(renamer());
    await rest();
    expect(asked).toEqual([]);
    expect(warned).toEqual([]);
    expect(face.calls).toEqual([]);
  });

  test("変えられない題は、理由を1回だけ出す（同じ題の間は繰り返さない）", async () => {
    document.text = `# ${"長".repeat(260)}\n`;
    const target = renamer();
    for (let i = 0; i < 3; i++) {
      save(target);
      await rest();
    }
    expect(asked).toEqual([]);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("題が長く");
  });
});

describe("扉絵", () => {
  const cover = (name: string) => fsPathOf("note", "設定", "note扉絵", name);
  test("記事と一緒に名前が変わる", async () => {
    disk.set(cover("2026-12-13.png"), Uint8Array.from([1]));
    save(renamer());
    await rest();
    answer("変える");
    await rest();
    expect(disk.get(cover("2026-12-13_進捗報告6.png"))).toEqual(Uint8Array.from([1]));
    expect(disk.has(cover("2026-12-13.png"))).toBe(false);
    expect(warned).toEqual([]);
  });
  test("新しい名前の絵が既にあれば、どちらにも触らずに知らせる", async () => {
    disk.set(cover("2026-12-13.png"), Uint8Array.from([1]));
    disk.set(cover("2026-12-13_進捗報告6.png"), Uint8Array.from([2]));
    save(renamer());
    await rest();
    answer("変える");
    await rest();
    expect(disk.get(cover("2026-12-13.png"))).toEqual(Uint8Array.from([1]));
    expect(disk.get(cover("2026-12-13_進捗報告6.png"))).toEqual(Uint8Array.from([2]));
    expect(warned[0]).toContain("扉絵");
  });
});
