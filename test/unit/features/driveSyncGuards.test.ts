import * as nodePath from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { WorkEntry } from "../../../src/models/types";
import { Uri, window, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { createFakeDrive } from "../support/fakeDrive";
import { createDriveClient } from "../../../src/core/driveApi";
import { DRIVE_SYNC_RECORD_IGNORE_RULE } from "../../../src/core/workRegistry";
import { writeDestination } from "../../../src/core/driveDestination";
import { readRecord, switchSyncDestination, syncDriveWorks } from "../../../src/features/driveSync";

/**
 * ［保存・同期］の Google ドライブの分の守り（2026-12-19、コードレビューの測りの指摘4件。設計書5.10.9）。
 * 製品の入口（`syncDriveWorks`・`switchSyncDestination`）を、記憶の中のフォルダーと偽のドライブで回す。
 */
const DESK = { root: Uri.file(nodePath.resolve("/dsGuard/デスク/作品")).fsPath, device: "desk-a1b2" };
const NOTE = { root: Uri.file(nodePath.resolve("/dsGuard/ノート/作品")).fsPath, device: "note-c3d4" };
const enc = (text: string) => new TextEncoder().encode(text);
const at = (root: string, ...names: string[]) => nodePath.join(root, ...names);

let disk: Map<string, Uint8Array>;
let drive: ReturnType<typeof createFakeDrive>;
let shown: string[];
const original = { ...window };

beforeEach(() => {
  disk = new Map();
  workspace.fs = memoryFs(disk, {
    methods: ["createDirectory", "readFile", "writeFile", "rename", "delete", "stat", "readDirectory"],
    readDirectory: "nested",
    folderStat: { type: 2, ctime: 0, mtime: 0, size: 0 },
  });
  workspace.textDocuments.length = 0;
  drive = createFakeDrive({ reportsSha256: true });
  shown = [];
  const note = (async (text: string) => void shown.push(text)) as never;
  window.showInformationMessage = note;
  window.showWarningMessage = note;
});
afterEach(() => {
  Object.assign(window, original);
});

function addWork(root: string, uid = "w-2026-0001"): void {
  disk.set(at(root, ".aiwriter", "config.json"), enc(JSON.stringify({ title: "作品", workUid: uid })));
}
const workOf = (root: string, id: string, title = "作品") => ({ id, title, folderPath: root }) as unknown as WorkEntry;

async function depsFor(device: string, works: WorkEntry[], destinations: readonly WorkEntry[] = works) {
  const table = new Map<string, unknown>();
  const storage = {
    get: (key: string, fallback?: unknown) => (table.has(key) ? table.get(key) : fallback),
    update: async (key: string, value: unknown) => void table.set(key, value),
  };
  for (const work of destinations) await writeDestination(storage as never, work.id, "googleDrive");
  return {
    registry: { list: () => works },
    storage,
    deviceId: device,
    deviceName: device,
    auth: {
      isLoggedIn: async () => true,
      driveClient: () => createDriveClient({ fetch: drive.fetch, accessToken: drive.accessToken, sleep: async () => undefined }),
    },
    gitStatusOf: () => ({ kind: "not_a_repo" }),
    compare: { register: () => Uri.file("/x") },
  } as never;
}
const namesOnDrive = () => [...drive.files.values()].map((file) => file.name);
const settle = async () => {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("開いている作品だけの［保存・同期］（設計書6.124.4）", () => {
  test("その作品だけを送り、ほかのドライブの作品には触らず、名前も出さない", async () => {
    addWork(DESK.root, "w-2026-0001");
    addWork(NOTE.root, "w-2026-0002");
    disk.set(at(DESK.root, "本文", "第1話.txt"), enc("朝の文\n"));
    disk.set(at(NOTE.root, "本文", "第9話.txt"), enc("夜の文\n"));
    const deps = await depsFor(DESK.device, [workOf(DESK.root, "a", "朝の作品"), workOf(NOTE.root, "b", "夜の作品")]);
    await syncDriveWorks(deps, { receiveOnly: false, onlyWorkId: "a" });
    expect(namesOnDrive()).toContain("本文/第1話.txt");
    expect(namesOnDrive()).not.toContain("本文/第9話.txt");
    expect(shown.join("\n")).toContain("朝の作品");
    expect(shown.join("\n")).not.toContain("夜の作品");
  });

  test("番号の重なった相手がいれば、1作品だけの同期でも送らずに止める", async () => {
    addWork(DESK.root);
    addWork(NOTE.root);
    disk.set(at(DESK.root, "本文", "第1話.txt"), enc("朝の文\n"));
    const deps = await depsFor(DESK.device, [workOf(DESK.root, "a", "朝の作品"), workOf(NOTE.root, "b", "写しの作品")]);
    await syncDriveWorks(deps, { receiveOnly: false, onlyWorkId: "a" });
    expect(namesOnDrive()).toEqual([]);
    expect(shown.join("\n")).toContain("写しの作品");
  });
});

describe("残す文を選んでいる間に［保存・同期］を押したとき", () => {
  test("あとから選び終えても、その間に同期で進んだ控えを消さない", async () => {
    addWork(DESK.root);
    addWork(NOTE.root);
    const deskDeps = await depsFor(DESK.device, [workOf(DESK.root, "d")]);
    const noteDeps = await depsFor(NOTE.device, [workOf(NOTE.root, "n")]);
    const first = ["本文", "第1話.txt"];
    disk.set(at(DESK.root, ...first), enc("元の文\n"));
    await syncDriveWorks(deskDeps, { receiveOnly: false });
    await syncDriveWorks(noteDeps, { receiveOnly: false });
    disk.set(at(DESK.root, ...first), enc("デスクの文\n"));
    disk.set(at(NOTE.root, ...first), enc("ノートの文\n"));
    await syncDriveWorks(deskDeps, { receiveOnly: false });

    // ノートで食い違いが出て、作者が［残す文を選ぶ］を押し、選択肢を開いたままにする
    let answer: (item: unknown) => void = () => undefined;
    let items: { label: string }[] = [];
    let opened = 0;
    window.showWarningMessage = (async (_text: string, ...buttons: string[]) => buttons[0]) as never;
    window.showQuickPick = (async (given: unknown) => {
      opened++;
      if (opened > 1) return undefined;
      items = given as { label: string }[];
      return new Promise((resolve) => (answer = resolve));
    }) as never;
    await syncDriveWorks(noteDeps, { receiveOnly: false });
    await settle();
    expect(items.map((item) => item.label).join("／"), "選択肢が開いていません").toMatch(/残す|desk|note/);

    // その間に第2話を書いて［保存・同期］
    disk.set(at(NOTE.root, "本文", "第2話.txt"), enc("二話目\n"));
    await syncDriveWorks(noteDeps, { receiveOnly: false });
    await settle();
    const before = await readRecord(workOf(NOTE.root, "n"), NOTE.device);
    expect(before.ok && before.record.lineage.has("本文/第2話.txt"), "同期で第2話が控えに入っていません").toBe(true);

    answer(items[0]);
    await settle();
    const after = await readRecord(workOf(NOTE.root, "n"), NOTE.device);
    expect(after.ok && after.record.lineage.has("本文/第2話.txt"), "選び終えたら、第2話の控えが消えました").toBe(true);
  });
});

describe("同じ作品番号（workUid）の作品が2つあるとき", () => {
  test("どちらも送らず、2つの名前を挙げて知らせる", async () => {
    for (const [root, text] of [[DESK.root, "作品A\n"], [NOTE.root, "作品B\n"]] as const) {
      addWork(root);
      disk.set(at(root, "本文", "第1話.txt"), enc(text));
    }
    const works = [workOf(DESK.root, "a", "作品A"), workOf(NOTE.root, "b", "作品B")];
    await syncDriveWorks(await depsFor("pc-1111", works), { receiveOnly: false });
    expect(namesOnDrive()).toEqual([]);
    expect(shown.join("\n")).toContain("作品A");
    expect(shown.join("\n")).toContain("作品B");
    expect(shown.join("\n")).toContain("番号が重なっている");
  });

  test("番号が違えば、2つとも送る", async () => {
    addWork(DESK.root, "w-2026-0001");
    addWork(NOTE.root, "w-2026-0002");
    const works = [workOf(DESK.root, "a", "作品A"), workOf(NOTE.root, "b", "作品B")];
    await syncDriveWorks(await depsFor("pc-1111", works), { receiveOnly: false });
    expect(namesOnDrive()).toContain("w-2026-0001");
    expect(namesOnDrive()).toContain("w-2026-0002");
  });

  test("送り先を Google ドライブへ切り替えるときも断る", async () => {
    addWork(DESK.root);
    addWork(NOTE.root);
    const a = workOf(DESK.root, "a", "作品A");
    const b = workOf(NOTE.root, "b", "作品B");
    const deps = await depsFor("pc-1111", [a, b], [a]);
    window.showQuickPick = (async (items: unknown) => (items as unknown[])[0]) as never;
    await switchSyncDestination(deps, b);
    await settle();
    expect(shown.join("\n")).toContain("切り替えていません");
    expect(shown.join("\n")).toContain("作品A");
  });
});

/** この端末の控えの除外の行。無いと、製品は本物のディスクへ追記しに行く（記憶の中のフォルダーでは追えない） */
const RECORD_RULE = enc(`${DRIVE_SYNC_RECORD_IGNORE_RULE}\n`);
/** 送らないものを決めるための読みが、1回の同期の中の何回目か（1回目は除外の行を足す部品） */
const GITIGNORE_READ_FOR_RULES = 2;

describe("作品の .gitignore", () => {
  test("Shift_JIS で書いた日本語の行も効く", async () => {
    addWork(DESK.root);
    // 「下書き/」を Shift_JIS で
    disk.set(at(DESK.root, ".gitignore"), Uint8Array.from([0x89, 0xba, 0x8f, 0x91, 0x82, 0xab, 0x2f, 0x0d, 0x0a, ...RECORD_RULE]));
    disk.set(at(DESK.root, "下書き", "メモ.txt"), enc("送らない"));
    disk.set(at(DESK.root, "本文", "第1話.txt"), enc("送る"));
    await syncDriveWorks(await depsFor(DESK.device, [workOf(DESK.root, "d")]), { receiveOnly: false });
    expect(namesOnDrive()).toContain("本文/第1話.txt");
    expect(namesOnDrive()).not.toContain("下書き/メモ.txt");
  });

  test("読めないときは、除外なしで送らずに止めて知らせる", async () => {
    addWork(DESK.root);
    disk.set(at(DESK.root, ".gitignore"), Uint8Array.from([...enc("下書き/\n"), ...RECORD_RULE]));
    disk.set(at(DESK.root, "下書き", "メモ.txt"), enc("送らない"));
    const fs = workspace.fs as unknown as { readFile(uri: { fsPath: string }): Promise<Uint8Array> };
    const read = fs.readFile.bind(fs);
    let reads = 0;
    fs.readFile = async (uri) => {
      // 除外の行を足す部品は読めて、送るものを決める所でだけ読めなかった場合（ほかのソフトが一瞬つかんだ）
      if (uri.fsPath.endsWith(".gitignore") && ++reads === GITIGNORE_READ_FOR_RULES) throw new Error("EBUSY: ほかのソフトが使っています");
      return read(uri);
    };
    await syncDriveWorks(await depsFor(DESK.device, [workOf(DESK.root, "d")]), { receiveOnly: false });
    expect(namesOnDrive()).toEqual([]);
    expect(shown.join("\n")).toContain(".gitignore");
  });

  test("読めない行の知らせは、開いたときの静かな受け取りで使い切らない", async () => {
    addWork(DESK.root);
    disk.set(at(DESK.root, ".gitignore"), Uint8Array.from([...enc("!静かな受け取り.txt\n"), ...RECORD_RULE]));
    const deps = await depsFor(DESK.device, [workOf(DESK.root, "quiet-work")]);
    await syncDriveWorks(deps, { receiveOnly: true, quietWhenNothing: true });
    expect(shown, "静かな受け取りで知らせが出ています").toEqual([]);
    await syncDriveWorks(deps, { receiveOnly: false });
    expect(shown.join("\n")).toContain("!静かな受け取り.txt");
    shown.length = 0;
    await syncDriveWorks(deps, { receiveOnly: false });
    expect(shown.join("\n"), "同じ知らせを2度出しています").not.toContain("!静かな受け取り.txt");
  });
});
