import * as nodePath from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkEntry } from "../../../src/models/types";
import { Uri, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { createFakeDrive } from "../support/fakeDrive";

/**
 * 編集者モードの［保存・同期］は、送り先が Google ドライブの作品でも**受け取るだけ**
 * （作者の判断 2026-11-01。設計書5.6。編集者が送るのは「校閲終了・返却」だけ）。
 *
 * GitHub の分は受け取るだけだったのに、ドライブの分はモードを見ずに送っていた
 * （2026-12-19、コードレビューの測りの指摘）。作者のころに送り先をドライブにした機械を
 * 編集者モードへ替えると起こる。
 */
const mode = vi.hoisted(() => ({ editor: false }));
vi.mock("../../../src/core/actorContext", async (load) => ({
  ...(await load<typeof import("../../../src/core/actorContext")>()),
  isEditorMode: () => mode.editor,
}));

const { createDriveClient } = await import("../../../src/core/driveApi");
const { syncDriveWorks } = await import("../../../src/features/driveSync");
const { writeDestination } = await import("../../../src/core/driveDestination");

const ROOT = Uri.file(nodePath.resolve("/dsEditor/作品")).fsPath;
const AUTHOR_ROOT = Uri.file(nodePath.resolve("/dsAuthor/作品")).fsPath;
const enc = (text: string) => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder().decode(bytes) : undefined);

let disk: Map<string, Uint8Array>;
let drive: ReturnType<typeof createFakeDrive>;

beforeEach(() => {
  mode.editor = false;
  disk = new Map();
  workspace.fs = memoryFs(disk, {
    methods: ["createDirectory", "readFile", "writeFile", "rename", "delete", "stat", "readDirectory"],
    readDirectory: "nested",
    folderStat: { type: 2, ctime: 0, mtime: 0, size: 0 },
  });
  workspace.textDocuments.length = 0;
  drive = createFakeDrive({ reportsSha256: true });
  for (const root of [ROOT, AUTHOR_ROOT]) {
    disk.set(nodePath.join(root, ".aiwriter", "config.json"), enc('{"title":"作品","workUid":"w-2026-0001"}'));
  }
});

/** 送り先を Google ドライブにした作品1つで、製品の［保存・同期］のドライブの分をそのまま回す */
async function saveAndSync(root: string, device: string): Promise<void> {
  const work = { id: device, title: "作品", folderPath: root } as unknown as WorkEntry;
  const table = new Map<string, unknown>();
  const storage = {
    get: (key: string, fallback?: unknown) => (table.has(key) ? table.get(key) : fallback),
    update: async (key: string, value: unknown) => void table.set(key, value),
    keys: () => [...table.keys()],
  };
  await writeDestination(storage as never, work.id, "googleDrive");
  await syncDriveWorks(
    {
      registry: { list: () => [work] },
      storage,
      deviceId: device,
      deviceName: device,
      auth: {
        isLoggedIn: async () => true,
        driveClient: () => createDriveClient({ fetch: drive.fetch, accessToken: drive.accessToken, sleep: async () => undefined }),
      },
      gitStatusOf: () => undefined,
      compare: { register: () => Uri.file("/x") },
    } as never,
    { receiveOnly: false }
  );
}

const namesOnDrive = () => [...drive.files.values()].map((file) => file.name);

describe("編集者モードの［保存・同期］と Google ドライブ", () => {
  test("作者モードでは送る（比べる相手）", async () => {
    disk.set(nodePath.join(AUTHOR_ROOT, "本文", "第1話.txt"), enc("作者の文\n"));
    await saveAndSync(AUTHOR_ROOT, "author-1");
    expect(namesOnDrive()).toContain("本文/第1話.txt");
  });

  test("編集者モードでは何も送らない", async () => {
    disk.set(nodePath.join(ROOT, "本文", "第1話.txt"), enc("編集者の手元の文\n"));
    mode.editor = true;
    await saveAndSync(ROOT, "editor-1");
    expect(namesOnDrive()).toEqual([]);
  });

  test("編集者モードでも、作者が送った原稿は受け取る", async () => {
    disk.set(nodePath.join(AUTHOR_ROOT, "本文", "第1話.txt"), enc("作者の文\n"));
    await saveAndSync(AUTHOR_ROOT, "author-1");
    const before = namesOnDrive().sort();

    mode.editor = true;
    await saveAndSync(ROOT, "editor-1");
    expect(dec(disk.get(nodePath.join(ROOT, "本文", "第1話.txt")))).toBe("作者の文\n");
    expect(namesOnDrive().sort(), "編集者の受け取りでドライブの中身が変わっています").toEqual(before);
  });
});
