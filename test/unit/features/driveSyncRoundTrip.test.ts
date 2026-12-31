import * as nodePath from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import type { WorkEntry } from "../../../src/models/types";
import { Uri, workspace } from "../support/vscodeStub";
import { memoryFs } from "../support/memoryDisk";
import { createDriveClient } from "../../../src/core/driveApi";
import { findDriveUnsent } from "../../../src/core/driveDestination";
import { isSendableSyncPath } from "../../../src/core/driveSyncPlan";
import { runDriveWorkSync } from "../../../src/core/driveWorkSync";
import { applyDriveConflictChoice, type LocalWorkWriter } from "../../../src/core/driveSyncEngine";
import { hashBytes } from "../../../src/core/hash";
import { DRIVE_SYNC_RECORD_IGNORE_RULE, ensureOnUseIgnoreRule } from "../../../src/core/workRegistry";
import { DRIVE_IGNORED_PATHS, driveIgnoredPathsFor, noteUnreadableGitignore, readRecord, workFiles, writeRecord } from "../../../src/features/driveSync";
import { createFakeDrive } from "../support/fakeDrive";

/**
 * 製品の手元の口（`workFiles`・`readRecord`・`writeRecord`）で2台を往復させる（設計書5.10.9）。
 * 記憶の中のフォルダー2つと偽のドライブ。`syncOneWork` と同じ順（除外の行を足す → 控えを読む →
 * 送る → 受け取る → 控えを書く）で回し、次を見る：
 *
 * - 1回そろえたあと、2台とも「送っていない変更」が0件（控え・.gitignore が残らない）
 * - 2回目の送りは0件
 * - 控えの置き場（`.aiwriter/drive-sync/`）・回復先・キャッシュはドライブへ出ない
 */

const DESK = { root: Uri.file(nodePath.resolve("/ds3/デスク/作品")).fsPath, device: "desk-a1b2", name: "デスクトップ" };
const NOTE = { root: Uri.file(nodePath.resolve("/ds3/ノート/作品")).fsPath, device: "note-c3d4", name: "ノートPC" };
const MAC = { root: Uri.file(nodePath.resolve("/ds3/マック/作品")).fsPath, device: "mac-e5f6", name: "MacBook" };
const enc = (text: string) => new TextEncoder().encode(text);

let disk: Map<string, Uint8Array>;
let drive: ReturnType<typeof createFakeDrive>;

beforeEach(() => {
  disk = new Map();
  workspace.fs = memoryFs(disk, {
    methods: ["createDirectory", "readFile", "writeFile", "rename", "delete", "stat", "readDirectory"],
    readDirectory: "nested",
    folderStat: { type: 2, ctime: 0, mtime: 0, size: 0 },
  });
  workspace.textDocuments.length = 0;
  drive = createFakeDrive({ reportsSha256: true });
  for (const side of [DESK, NOTE, MAC]) {
    disk.set(nodePath.join(side.root, ".aiwriter", "config.json"), enc('{"title":"作品","workUid":"w-2026-0001"}'));
  }
  disk.set(nodePath.join(DESK.root, "本文", "第1話.txt"), enc("一行目\r\n"));
  disk.set(nodePath.join(DESK.root, ".novelai-recovery", "x.bak"), enc("控え"));
  disk.set(nodePath.join(DESK.root, ".aiwriter", "cache", "c.json"), enc("{}"));
});

const workOf = (side: typeof DESK) => ({ id: side.device, title: "作品", folderPath: side.root }) as unknown as WorkEntry;

async function sync(side: typeof DESK, wrap: (writer: LocalWorkWriter) => LocalWorkWriter = (writer) => writer) {
  const work = workOf(side);
  await ensureOnUseIgnoreRule(work.folderPath, DRIVE_SYNC_RECORD_IGNORE_RULE);
  const loaded = await readRecord(work, side.device);
  if (!loaded.ok) throw new Error(loaded.reason);
  const files = workFiles(work, side.device);
  const result = await runDriveWorkSync({
    client: createDriveClient({ fetch: drive.fetch, accessToken: drive.accessToken, sleep: async () => undefined }),
    layout: { workFolderName: "w-2026-0001", deviceId: side.device, deviceName: side.name },
    local: files.local,
    writer: wrap(files.writer),
    record: loaded.record,
    ignoredPaths: DRIVE_IGNORED_PATHS,
    now: new Date("2026-11-18T09:00:00Z"),
    sizes: await files.sizes(),
    saveRecord: (record) => writeRecord(work, side.device, record),
  });
  if (result.kind === "done" && result.recordChanged) await writeRecord(work, side.device, result.record);
  return result;
}

async function unsent(side: typeof DESK) {
  const work = workOf(side);
  const loaded = await readRecord(work, side.device);
  if (!loaded.ok) throw new Error(loaded.reason);
  const files = workFiles(work, side.device);
  const local = new Map<string, string>();
  for (const entry of await files.local.list()) {
    const bytes = await files.local.read(entry);
    if (bytes) local.set(entry, hashBytes(bytes));
  }
  return findDriveUnsent({
    record: loaded.record,
    local,
    isSendable: (entry) => isSendableSyncPath(entry, { ownDeviceId: side.device, ignoredPaths: DRIVE_IGNORED_PATHS }),
  });
}

describe("製品の手元の口で2台を往復する", () => {
  test("1回そろえたら、2台とも送っていない変更が0件。2回目の送りは0件。控え・回復先・キャッシュは出ない", async () => {
    const first = await sync(DESK);
    expect(first.kind).toBe("done");
    const atNote = await sync(NOTE);
    expect(atNote).toMatchObject({ kind: "done", receive: { kind: "received", conflicts: [] } });
    expect([...(disk.get(nodePath.join(NOTE.root, "本文", "第1話.txt")) as Uint8Array)]).toEqual([...enc("一行目\r\n")]);
    // デスクトップがもう一度そろえる（ノートの .gitignore・config は同じ中身なので食い違いにしない）
    const again = await sync(DESK);
    expect(again).toMatchObject({ kind: "done", receive: { kind: "received", conflicts: [] } });

    expect(await unsent(DESK)).toEqual([]);
    expect(await unsent(NOTE)).toEqual([]);
    const second = await sync(DESK);
    expect(second.kind === "done" ? second.uploaded : ["?"]).toEqual([]);

    const names = [...drive.files.values()].map((file) => file.name);
    expect(names.some((name) => name.startsWith(".aiwriter/drive-sync/"))).toBe(false);
    expect(names.some((name) => name.startsWith(".novelai-recovery/"))).toBe(false);
    expect(names.some((name) => name.startsWith(".aiwriter/cache/"))).toBe(false);
    expect(names).toContain(".gitignore");
  });

  test("作者が .gitignore に書いた行のファイルは送らない。読めない行は返し、知らせは1度だけ", async () => {
    disk.set(nodePath.join(DESK.root, ".gitignore"), enc("下書き/\n*.bak\n!大事.bak\n"));
    disk.set(nodePath.join(DESK.root, "下書き", "メモ.txt"), enc("送らない"));
    disk.set(nodePath.join(DESK.root, "本文", "第1話.bak"), enc("送らない"));
    const work = workOf(DESK);
    const ignore = await driveIgnoredPathsFor(work);
    expect(ignore.unreadable).toEqual([{ line: 3, text: "!大事.bak" }]);
    expect(noteUnreadableGitignore(work, ignore.unreadable)).toContain("3行目「!大事.bak」");
    expect(noteUnreadableGitignore(work, ignore.unreadable)).toBe("");

    const files = workFiles(work, DESK.device, ignore.paths);
    const result = await runDriveWorkSync({
      client: createDriveClient({ fetch: drive.fetch, accessToken: drive.accessToken, sleep: async () => undefined }),
      layout: { workFolderName: "w-2026-0001", deviceId: DESK.device, deviceName: DESK.name },
      local: files.local,
      writer: files.writer,
      record: (await readRecord(work, DESK.device) as { ok: true; record: Parameters<typeof writeRecord>[2] }).record,
      ignoredPaths: ignore.paths,
      now: new Date("2026-11-18T09:00:00Z"),
      sizes: await files.sizes(),
    });
    expect(result.kind).toBe("done");
    const names = [...drive.files.values()].map((file) => file.name);
    expect(names).toContain("本文/第1話.txt");
    expect(names).not.toContain("下書き/メモ.txt");
    expect(names).not.toContain("本文/第1話.bak");
  });
});

/**
 * 片方で投稿の記録を付け、もう片方で話を差し込んだとき（2026-12-31 に再現）。ファイルごとの比べでは
 * どちらも「片方だけの変更」に見え、「投稿済み」が、差し込んだ別の話を指したまま訊かれずに通っていた。
 * GitHub の道（`postingLedgerGit.ts`）と同じ部品で決める
 */
describe("投稿の記録は、もう片方で動いた話の並びに合わせる", () => {
  const FIRST = "　朝の駅は静かで、改札の音だけが高い天井に何度も響いていた。\n";
  const SECOND = "　昼の駅は混んでいて、売店の前に長い列が出来ていたので諦めた。\n";
  const THIRD = "　夜の駅は暗く、最終の電車を待つ人が三人だけ椅子に座っていた。\n";
  const NEW = "　駅前の広場で茶色い犬に会い、しばらく一緒に噴水を眺めていた。\n";
  const LEDGER = "設定/投稿状態.json";
  const SITES = [{ site: "narou", newEpisodeUrl: "https://syosetu.com/usernoveldatamanage/top/ncode/2468101/noveltype/1/" }];
  type Post = { episodePath: string; site: string; postedAt: string; siteEpisodeId?: string; answeredAlone?: boolean };

  const put = (side: typeof DESK, file: string, text: string) => disk.set(nodePath.join(side.root, ...file.split("/")), enc(text));
  const read = (side: typeof DESK, file: string) => new TextDecoder().decode(disk.get(nodePath.join(side.root, ...file.split("/"))));
  const post = (number: number): Post => ({
    episodePath: `本文/第${number}話.txt`,
    site: "narou",
    postedAt: `2026-10-0${number}T00:00:00.000Z`,
    siteEpisodeId: String(100 + number),
  });
  const mark = (side: typeof DESK, ...numbers: number[]) =>
    put(side, LEDGER, `${JSON.stringify({ schemaVersion: "1", sites: SITES, posts: numbers.map(post) }, null, 2)}\n`);
  /** 話の番号 → なろうの話の番号（弱い印には「?」） */
  const marks = (side: typeof DESK) =>
    Object.fromEntries(
      (JSON.parse(read(side, LEDGER)) as { posts: Post[] }).posts.map((one) => [
        one.episodePath.replace(/^本文\/第(\d+)話\.txt$/, "$1"),
        `${one.siteEpisodeId ?? "なし"}${one.answeredAlone ? "?" : ""}`,
      ])
    );
  /** ノートで1話と2話の間へ差し込む。元の2話からは1つずつ後ろへ */
  const insert = (side: typeof DESK) => {
    put(side, "本文/第2話.txt", NEW);
    put(side, "本文/第3話.txt", SECOND);
    put(side, "本文/第4話.txt", THIRD);
  };
  const conflictsOf = (result: Awaited<ReturnType<typeof sync>>) =>
    result.kind === "done" && result.receive.kind === "received" ? result.receive.conflicts.map((one) => one.decision.path) : ["?"];
  const failuresOf = (result: Awaited<ReturnType<typeof sync>>) =>
    result.kind === "done" && result.receive.kind === "received" ? result.receive.failures : ["?"];

  beforeEach(async () => {
    put(DESK, "本文/第1話.txt", FIRST);
    put(DESK, "本文/第2話.txt", SECOND);
    put(DESK, "本文/第3話.txt", THIRD);
    mark(DESK, 1);
    await sync(DESK);
    await sync(NOTE);
    await sync(DESK);
  });

  /** 何回そろえても変わらず、2台が同じになる */
  async function settles(expected: Record<string, string>): Promise<void> {
    for (const side of [DESK, NOTE, DESK, NOTE]) {
      const result = await sync(side);
      expect(conflictsOf(result)).toEqual([]);
      expect(failuresOf(result)).toEqual([]);
    }
    expect([marks(DESK), marks(NOTE)]).toEqual([expected, expected]);
    expect(await unsent(DESK)).toEqual([]);
    expect(await unsent(NOTE)).toEqual([]);
  }

  test("記録を付けた側が先に送る", async () => {
    mark(DESK, 1, 2);
    insert(NOTE);
    await sync(DESK);
    await sync(NOTE);
    expect(marks(NOTE)).toEqual({ 1: "101", 3: "102" });
    await settles({ 1: "101", 3: "102" });
  });

  test("差し込んだ側が先に送る（記録は動かず、話だけが届く回）", async () => {
    mark(DESK, 1, 2);
    insert(NOTE);
    await sync(NOTE);
    await sync(DESK);
    expect(marks(DESK)).toEqual({ 1: "101", 3: "102" });
    await settles({ 1: "101", 3: "102" });
  });

  test("両方が送ってから、両方が受け取る", async () => {
    mark(DESK, 1, 2);
    insert(NOTE);
    await sync(DESK);
    await sync(NOTE);
    await sync(DESK);
    await settles({ 1: "101", 3: "102" });
  });

  test("差し込んだ側が、その新しい話も投稿済みにしていた（両方が記録を変えた）", async () => {
    mark(DESK, 1, 2);
    insert(NOTE);
    put(NOTE, LEDGER, `${JSON.stringify({ schemaVersion: "1", sites: SITES, posts: [post(1), { ...post(2), postedAt: "2026-10-09T00:00:00.000Z", siteEpisodeId: "900" }] }, null, 2)}\n`);
    await sync(DESK);
    await sync(NOTE);
    await settles({ 1: "101", 2: "900", 3: "102" });
  });

  test("初めての記録でも合わせる", async () => {
    for (const side of [DESK, NOTE]) disk.delete(nodePath.join(side.root, ...LEDGER.split("/")));
    disk.clear();
    drive = createFakeDrive({ reportsSha256: true });
    for (const side of [DESK, NOTE]) put(side, ".aiwriter/config.json", '{"title":"作品","workUid":"w-2026-0001"}');
    put(DESK, "本文/第1話.txt", FIRST);
    put(DESK, "本文/第2話.txt", SECOND);
    put(DESK, "本文/第3話.txt", THIRD);
    await sync(DESK);
    await sync(NOTE);
    mark(DESK, 1, 2);
    insert(NOTE);
    await sync(DESK);
    await sync(NOTE);
    await settles({ 1: "101", 3: "102" });
  });

  test("その話だけの文が短くて行き先を言えないときは、番号を外し、次に出すときに訊く印にする", async () => {
    put(DESK, "本文/第2話.txt", "昼。\n");
    await sync(DESK);
    await sync(NOTE);
    await sync(DESK);
    mark(DESK, 1, 2);
    put(NOTE, "本文/第2話.txt", NEW);
    put(NOTE, "本文/第3話.txt", "昼。\n");
    await sync(DESK);
    await sync(NOTE);
    // 差し込んだ話に、公開した話の番号が付かない。1話の印は残るが、次の話が未公開だという根拠にはしない
    expect(marks(NOTE)["1"]).toBe("101?");
    expect(Object.values(marks(NOTE))).not.toContain("102");
  });

  test("もう片方がその話の字を直しただけなら、印は動かず、弱めもしない", async () => {
    mark(DESK, 1, 2);
    put(NOTE, "本文/第2話.txt", SECOND.replace("諦めた", "あきらめた"));
    await sync(DESK);
    await sync(NOTE);
    await settles({ 1: "101", 2: "102" });
  });

  test("もう片方が次の話を足しただけなら、印は動かず、弱めもしない", async () => {
    mark(DESK, 1, 2);
    put(NOTE, "本文/第4話.txt", NEW);
    await sync(NOTE);
    await sync(DESK);
    await settles({ 1: "101", 2: "102" });
  });

  test("話の食い違いを選び終えていないうちは、その名前の印を決めない", async () => {
    mark(DESK, 1, 2);
    // 2話を両方が書き換えていて、片方では別の話になっている
    put(DESK, "本文/第2話.txt", SECOND.replace("諦めた", "やめた"));
    insert(NOTE);
    await sync(DESK);
    const result = await sync(NOTE);
    expect(conflictsOf(result)).toEqual(["本文/第2話.txt"]);
    // 公開した話の番号は、別の話には付かない
    expect(marks(NOTE)["2"] ?? "なし").not.toContain("102");
    expect(marks(NOTE)["1"]).toBe("101?");
  });

  test("Shift_JIS の話でも、並びを追う", async () => {
    // 「昼の駅」の話だけを Shift_JIS で置く（同じ中身がそのまま動くので、文字コードによらず追える）
    const sjis = new Uint8Array(Array.from({ length: 40 }, (_, i) => [0x82, 0xa0 + i]).flat());
    const place = (side: typeof DESK, file: string) => disk.set(nodePath.join(side.root, "本文", file), sjis);
    place(DESK, "第2話.txt");
    await sync(DESK);
    await sync(NOTE);
    await sync(DESK);
    mark(DESK, 1, 2);
    put(NOTE, "本文/第2話.txt", NEW);
    place(NOTE, "第3話.txt");
    put(NOTE, "本文/第4話.txt", THIRD);
    await sync(DESK);
    await sync(NOTE);
    await settles({ 1: "101", 3: "102" });
  });

  /** 番号の付いた印が指す話の文 */
  const textAt = (side: typeof DESK, id: string) => {
    const found = (JSON.parse(read(side, LEDGER)) as { posts: Post[] }).posts.filter((one) => one.siteEpisodeId === id);
    return found.map((one) => read(side, one.episodePath));
  };
  const refuse = (writer: LocalWorkWriter): LocalWorkWriter => ({
    ...writer,
    replace: async (entry, bytes, hash) =>
      entry === LEDGER ? { ok: false, reason: "保存していない文書が開いています" } : writer.replace(entry, bytes, hash),
  });
  const crash = (writer: LocalWorkWriter): LocalWorkWriter => ({
    ...writer,
    replace: async (entry, bytes, hash) => {
      if (entry === LEDGER) throw new Error("ここで落ちた");
      return writer.replace(entry, bytes, hash);
    },
  });

  test("3台目が、付けた記録と差し込んだ話を別々の台から同時に受け取っても、その話を指す", async () => {
    await sync(MAC);
    for (const side of [DESK, NOTE]) await sync(side);
    mark(DESK, 1, 2);
    insert(NOTE);
    await sync(DESK);
    await sync(NOTE);
    await sync(MAC);
    expect(marks(MAC)).toEqual({ 1: "101", 3: "102" });
    for (const side of [NOTE, MAC, DESK, MAC, NOTE, DESK, MAC]) await sync(side);
    expect([DESK, NOTE, MAC].map(marks)).toEqual(Array(3).fill({ 1: "101", 3: "102" }));
  });

  test("話は書けたが記録だけ書けなかった回は、次に続きから合わせ、それまでは送らない", async () => {
    mark(DESK, 1, 2);
    insert(NOTE);
    await sync(NOTE);
    expect(failuresOf(await sync(DESK, refuse))).toHaveLength(1);
    // まだ書けないうちに、何度そろえても、ずれた記録を送らない
    expect(failuresOf(await sync(DESK, refuse))).toHaveLength(1);
    await sync(NOTE);
    expect(textAt(NOTE, "102").every((text) => text === SECOND)).toBe(true);
    await sync(DESK);
    expect(marks(DESK)).toEqual({ 1: "101", 3: "102" });
    await settles({ 1: "101", 3: "102" });
  });

  test("話を書いたあと、記録を書く前に落ちても、次に続きから合わせる", async () => {
    mark(DESK, 1, 2);
    insert(NOTE);
    await sync(NOTE);
    await expect(sync(DESK, crash)).rejects.toThrow("ここで落ちた");
    await sync(NOTE);
    await sync(DESK);
    expect(marks(DESK)).toEqual({ 1: "101", 3: "102" });
    await settles({ 1: "101", 3: "102" });
  });

  test("書けなかった回のあとで付けた印も残る", async () => {
    mark(DESK, 1, 2);
    insert(NOTE);
    await sync(NOTE);
    await sync(DESK, refuse);
    // 差し込まれた話を、この PC で投稿した。前の印は、ずれた名前のまま
    put(DESK, LEDGER, `${JSON.stringify({ schemaVersion: "1", sites: SITES, posts: [post(1), { ...post(4), siteEpisodeId: "900" }, post(2)] }, null, 2)}\n`);
    await sync(DESK);
    expect(marks(DESK)).toEqual({ 1: "101", 3: "102", 4: "900" });
    await settles({ 1: "101", 3: "102", 4: "900" });
  });

  /** 記録だけ書けず、続きが残っている形にする。デスクトップの話は [朝・犬・昼・夜]、記録は前の並びの名前のまま */
  const waitForLedger = async () => {
    mark(DESK, 1, 2);
    insert(NOTE);
    await sync(NOTE);
    await sync(DESK, refuse);
  };
  const ledgerOf = (posts: Post[]) => `${JSON.stringify({ schemaVersion: "1", sites: SITES, posts }, null, 2)}\n`;

  test("続きを待つ間に記録が壊れていたら、上書きせずに知らせ、直ってから続ける", async () => {
    await waitForLedger();
    put(DESK, LEDGER, "{ 直している途中");
    expect(failuresOf(await sync(DESK))).toHaveLength(1);
    expect(read(DESK, LEDGER)).toBe("{ 直している途中");
    mark(DESK, 1, 2);
    await sync(DESK);
    await settles({ 1: "101", 3: "102" });
  });

  test("続きを待つ間に記録のファイルを消したら、前の印を戻さない", async () => {
    await waitForLedger();
    disk.delete(nodePath.join(DESK.root, ...LEDGER.split("/")));
    await sync(DESK);
    expect(disk.has(nodePath.join(DESK.root, ...LEDGER.split("/"))) ? marks(DESK) : {}).not.toHaveProperty("2");
  });

  test.each<[string, Post[], Record<string, string>]>([
    ["外した印は、戻さない", [post(1)], { 1: "101" }],
    ["ほかの話を消しても、外していない印は残る", [post(2)], { 3: "102" }],
    // その名前に見えていたのは差し込んだ話。どちらの話の番号のつもりで直したかは言えない
    ["番号を直した印は、番号を外して訊く側にする", [post(1), { ...post(2), siteEpisodeId: "777" }], { 1: "101?", 3: "なし?" }],
    ["同じ名前で差し込んだ話を投稿した印は、両方を残す", [post(1), { ...post(2), postedAt: "2026-10-30T00:00:00.000Z", siteEpisodeId: "900" }], { 1: "101", 2: "900", 3: "102" }],
  ])("続きを待つ間に%s", async (_name, posts, expected) => {
    await waitForLedger();
    put(DESK, LEDGER, ledgerOf(posts));
    await sync(DESK);
    expect(marks(DESK)).toEqual(expected);
    await settles(expected);
  });

  test.each(["送り途中", "目録が読めない"])("続きが残っていても、もう1台が%sのせいで送れないままにはならない", async (state) => {
    await waitForLedger();
    const theirs = [...drive.files.values()];
    const manifest = theirs.filter((file) => file.name === "manifest.json").find((file) => new TextDecoder().decode(file.bytes).includes(NOTE.device));
    if (!manifest) throw new Error("目録が無い");
    const text = new TextDecoder().decode(manifest.bytes);
    manifest.bytes = enc(state === "送り途中" ? text.replace(/"hash": ?"[0-9a-f]{8}/, (one) => one.slice(0, -8) + "00000000") : "{");
    put(DESK, "本文/第5話.txt", NEW.replace("犬", "猫"));
    const result = await sync(DESK);
    expect(marks(DESK)).toEqual({ 1: "101", 3: "102" });
    expect(result.kind === "done" ? result.uploaded : []).toContain("本文/第5話.txt");
  });

  test("続きを待つ間に、番号の無かった印へ番号を付けたら、番号を外して訊く側にする", async () => {
    const { siteEpisodeId: _none, ...bare } = post(2);
    put(DESK, LEDGER, ledgerOf([post(1), bare]));
    insert(NOTE);
    await sync(NOTE);
    await sync(DESK, refuse);
    // この名前に見えているのは差し込んだ話。どちらの話の番号のつもりかは言えない
    put(DESK, LEDGER, ledgerOf([post(1), { ...bare, siteEpisodeId: "777" }]));
    await sync(DESK);
    expect(marks(DESK)).toEqual({ 1: "101?", 3: "なし?" });
    await settles({ 1: "101?", 3: "なし?" });
  });

  /** ノートが記録のファイルごと消して話を差し込み、デスクトップは2話を投稿済みにした */
  const dropLedger = () => {
    mark(DESK, 1, 2);
    insert(NOTE);
    disk.delete(nodePath.join(NOTE.root, ...LEDGER.split("/")));
  };

  test("もう1台が記録のファイルごと消して話を差し込んでも、残した印はその話を指す", async () => {
    dropLedger();
    await sync(NOTE);
    await sync(DESK);
    expect(marks(DESK)).toEqual({ 1: "101", 3: "102" });
    // 消した側には、今までどおり、どちらを残すかを訊く
    expect(conflictsOf(await sync(NOTE))).toEqual([LEDGER]);
    await sync(DESK);
    expect(marks(DESK)).toEqual({ 1: "101", 3: "102" });
  });

  test("3台でも、1台が記録のファイルごと消して話を差し込んだとき、残した印はその話を指す", async () => {
    await sync(MAC);
    for (const side of [DESK, NOTE]) await sync(side);
    dropLedger();
    await sync(NOTE);
    await sync(DESK);
    await sync(MAC);
    await sync(DESK);
    expect([marks(DESK), marks(MAC)]).toEqual(Array(2).fill({ 1: "101", 3: "102" }));
  });

  test.each(["デスクトップ", "ノート"])("記録のファイルごと消した側が、もう1台の記録を残すと選んでも、別の話に番号が付かない（%sが先に送る）", async (first) => {
    dropLedger();
    if (first === "ノート") await sync(NOTE);
    await sync(DESK);
    const result = await sync(NOTE);
    if (result.kind !== "done" || result.receive.kind !== "received") throw new Error("受け取れていない");
    const chosen = await applyDriveConflictChoice({ report: result.receive.conflicts[0], choice: "remote", record: result.record, writer: workFiles(workOf(NOTE), NOTE.device).writer });
    if (!chosen.ok) throw new Error(chosen.reason);
    await writeRecord(workOf(NOTE), NOTE.device, chosen.record);
    for (const side of [DESK, NOTE, DESK, NOTE, DESK, NOTE, DESK, NOTE]) await sync(side);
    for (const side of [DESK, NOTE]) expect(textAt(side, "102").every((text) => text === SECOND)).toBe(true);
    expect(marks(DESK)).toEqual(marks(NOTE));
  });

  test("3台で、片方が外した印を、もっと前の記録から戻さない", async () => {
    await sync(MAC);
    for (const side of [DESK, NOTE]) await sync(side);
    mark(DESK, 1, 2);
    await sync(DESK);
    await sync(NOTE);
    mark(NOTE, 1);
    insert(NOTE);
    await sync(NOTE);
    await sync(MAC);
    expect(marks(MAC)).toEqual({ 1: "101" });
    for (const side of [NOTE, DESK, MAC, NOTE, DESK]) await sync(side);
    expect([DESK, NOTE, MAC].map(marks)).toEqual(Array(3).fill({ 1: "101" }));
  });

  test("2台が互いの印を外し合っても、記録が入れ替わり続けない", async () => {
    put(DESK, LEDGER, ledgerOf([]));
    for (const side of [DESK, NOTE, DESK]) await sync(side);
    put(NOTE, LEDGER, ledgerOf([post(2)]));
    put(DESK, LEDGER, ledgerOf([post(3)]));
    put(DESK, "本文/第2話.txt", SECOND.replace("諦めた", "やめた"));
    await sync(DESK);
    await sync(NOTE);
    // 合わせて両方の印がそろったあと、ノートは2話の、デスクトップは3話の印を外す
    put(NOTE, LEDGER, ledgerOf([post(3)]));
    await sync(DESK);
    put(DESK, LEDGER, ledgerOf([post(2)]));
    for (let n = 0; n < 3; n++) for (const side of [DESK, NOTE]) await sync(side);
    const before = [read(DESK, LEDGER), read(NOTE, LEDGER)];
    for (const side of [DESK, NOTE, DESK]) await sync(side);
    expect([read(DESK, LEDGER), read(NOTE, LEDGER)]).toEqual(before);
    expect(marks(DESK)).toEqual(marks(NOTE));
  });

  test("3台で投稿先を選ぶとき、同じ中身の台は1つにまとめる", async () => {
    const url = (n: number) => [{ ...SITES[0], newEpisodeUrl: `https://syosetu.com/usernoveldatamanage/top/ncode/${n}/noveltype/1/` }];
    await sync(MAC);
    for (const side of [DESK, NOTE]) await sync(side);
    put(DESK, LEDGER, `${JSON.stringify({ schemaVersion: "1", sites: url(111), posts: [post(1), post(2)] }, null, 2)}\n`);
    await sync(DESK);
    await sync(MAC);
    await sync(MAC);
    insert(NOTE);
    put(NOTE, LEDGER, `${JSON.stringify({ schemaVersion: "1", sites: url(222), posts: [post(1)] }, null, 2)}\n`);
    const result = await sync(NOTE);
    if (result.kind !== "done" || result.receive.kind !== "received") throw new Error("受け取れていない");
    expect(result.receive.conflicts.map((one) => one.remotes.map((side) => side.devices.map((device) => device.deviceId)))).toEqual([[[DESK.device, MAC.device]]]);
    expect(marks(NOTE)).toEqual({ 1: "101", 3: "102" });
  });

  test("前のバージョンが同じ記録を両方に置いていて、並びだけ違うときは、番号を外して訊く側にする", async () => {
    mark(DESK, 1, 2);
    await sync(DESK);
    insert(NOTE);
    mark(NOTE, 1, 2);
    for (const side of [NOTE, DESK, NOTE, DESK]) await sync(side);
    for (const side of [DESK, NOTE]) {
      expect(textAt(side, "102").filter((text) => text !== SECOND)).toEqual([]);
      expect(marks(side)["1"]).toBe("101?");
    }
  });

  test("両方が同じ話の同じ行を直しただけなら、選ぶ前でも番号を外さない", async () => {
    mark(DESK, 1, 2);
    put(DESK, "本文/第2話.txt", SECOND.replace("諦めた", "やめた"));
    put(NOTE, "本文/第2話.txt", SECOND.replace("諦めた", "あきらめた"));
    await sync(DESK);
    expect(conflictsOf(await sync(NOTE))).toEqual(["本文/第2話.txt"]);
    for (const side of [DESK, NOTE, DESK, NOTE]) await sync(side);
    expect([marks(DESK), marks(NOTE)]).toEqual(Array(2).fill({ 1: "101", 2: "102" }));
  });

  test("本文を1つ書けなかった回も、その話を直しただけなら番号を外さない", async () => {
    mark(DESK, 1, 2);
    put(NOTE, "本文/第2話.txt", SECOND.replace("諦めた", "あきらめた"));
    await sync(NOTE);
    await sync(DESK, (writer) => ({
      ...writer,
      replace: async (entry, bytes, hash) =>
        entry === "本文/第2話.txt" ? { ok: false, reason: "保存していない文書が開いています" } : writer.replace(entry, bytes, hash),
    }));
    expect(marks(DESK)).toEqual({ 1: "101", 2: "102" });
    await settles({ 1: "101", 2: "102" });
  });

  test.each([
    ["同じ話を直して", (side: typeof DESK) => put(side, "本文/第2話.txt", SECOND.replace("諦めた", side === DESK ? "やめた" : "あきらめた"))],
    ["別の話に替えて", (side: typeof DESK) => put(side, "本文/第2話.txt", side === DESK ? NEW : NEW.replace(/[駅犬噴水]/gu, "城").replace("一緒", "別々"))],
  ])("%s両方が別の時刻で投稿済みにし、選ばずにそろえ続けても、記録が往復しない", async (_name, edit) => {
    for (const side of [DESK, NOTE]) {
      edit(side);
      put(side, LEDGER, `${JSON.stringify({ schemaVersion: "1", sites: SITES, posts: [post(1), { ...post(2), postedAt: side === DESK ? "2026-10-02T00:00:00.000Z" : "2026-10-20T00:00:00.000Z" }] }, null, 2)}\n`);
    }
    for (let n = 0; n < 3; n++) for (const side of [DESK, NOTE]) await sync(side);
    const before = read(DESK, LEDGER);
    for (let n = 0; n < 2; n++) for (const side of [DESK, NOTE]) await sync(side);
    expect([read(DESK, LEDGER), read(NOTE, LEDGER)]).toEqual([before, before]);
  });

  test.each(["local", "remote"] as const)("投稿先のアドレスも両方で変えていて選ぶ回（%s）でも、印はその話を指す", async (choice) => {
    const url = (n: number) => [{ ...SITES[0], newEpisodeUrl: `https://syosetu.com/usernoveldatamanage/top/ncode/${n}/noveltype/1/` }];
    put(DESK, LEDGER, `${JSON.stringify({ schemaVersion: "1", sites: url(111), posts: [post(1), post(2)] }, null, 2)}\n`);
    insert(NOTE);
    put(NOTE, LEDGER, `${JSON.stringify({ schemaVersion: "1", sites: url(222), posts: [post(1)] }, null, 2)}\n`);
    await sync(DESK);
    const result = await sync(NOTE);
    expect(conflictsOf(result)).toEqual([LEDGER]);
    expect(marks(NOTE)).toEqual({ 1: "101", 3: "102" });
    if (result.kind !== "done" || result.receive.kind !== "received") throw new Error("受け取れていない");
    const chosen = await applyDriveConflictChoice({
      report: result.receive.conflicts[0],
      choice,
      record: result.record,
      writer: workFiles(workOf(NOTE), NOTE.device).writer,
    });
    if (!chosen.ok) throw new Error(chosen.reason);
    await writeRecord(workOf(NOTE), NOTE.device, chosen.record);
    expect(read(NOTE, LEDGER)).toContain(choice === "local" ? "222" : "111");
    // 選んだ物を送ってから、もう1台が受け取る
    await sync(NOTE);
    await settles({ 1: "101", 3: "102" });
    expect(read(DESK, LEDGER)).toContain(choice === "local" ? "222" : "111");
  });

  test("書き換える前の控えは、どの深さに在っても送らない", async () => {
    put(DESK, "設定/.novelai-recovery/投稿状態.bak", "控え");
    await sync(DESK);
    expect([...drive.files.values()].map((file) => file.name).filter((name) => name.includes(".novelai-recovery"))).toEqual([]);
  });

  /**
   * 2台で「投稿済みにする・差し込む・字を直す・そろえる」をでたらめに重ねる。
   * 番号の付いた印は、必ずその番号で公開した話を指す。公開した話に印が無くなるなら、次に出すとき訊く形になっている
   */
  test.each([
    ["2台", [DESK, NOTE], false],
    ["2台で、書けない・落ちる回がある", [DESK, NOTE], true],
    ["3台", [DESK, NOTE, MAC], false],
    ["3台で、書けない・落ちる回がある", [DESK, NOTE, MAC], true],
  ])("でたらめに重ねても、公開した話の番号が別の話に付かない（%s）", async (_name, all, faulty) => {
    let seed = Number(process.env.NOVELAI_SEED ?? 20261231);
    const random = (most: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * most);
    };
    const wrong: string[] = [];
    let silent = 0;
    let faults = 0;
    let moved = 0;
    let weak = 0;
    for (let round = 0; round < Number(process.env.NOVELAI_ROUNDS ?? 100); round++) {
      disk.clear();
      drive = createFakeDrive({ reportsSha256: true });
      let born = 0;
      const bodyOf = (tag: number) =>
        `　話${tag}番。${[3, 5, 7, 11].map((n) => `${tag}号線の${n}番目の駅で${tag + n}人の客が待っていた。`).join("")}\n`;
      const tagOf = (text: string) => Number(/話(\d+)番/.exec(text)?.[1]);
      const stories = (side: typeof DESK) => {
        const list: string[] = [];
        for (let n = 1; disk.has(nodePath.join(side.root, "本文", `第${n}話.txt`)); n++) list.push(read(side, `本文/第${n}話.txt`));
        return list;
      };
      const ledger = (side: typeof DESK): Post[] => (JSON.parse(read(side, LEDGER)) as { posts: Post[] }).posts;
      const write = (side: typeof DESK, posts: Post[]) =>
        put(side, LEDGER, `${JSON.stringify({ ...(JSON.parse(read(side, LEDGER)) as object), posts }, null, 2)}\n`);
      for (const side of all) put(side, ".aiwriter/config.json", '{"title":"作品","workUid":"w-2026-0001"}');
      for (let n = 1; n <= 4; n++) put(DESK, `本文/第${n}話.txt`, bodyOf(++born));
      put(DESK, LEDGER, `${JSON.stringify({ schemaVersion: "1", sites: SITES, posts: [] }, null, 2)}\n`);
      for (const side of [...all, ...all]) await sync(side);

      const log: string[] = [];
      const published = new Set<number>();
      let conflicted = false;
      // 記録が1件も無くなった回は、製品がどこまで出したかを訊く（`postingDoubt.ts`）。この試験は訊かずに次を付けるので、数えない
      let emptied = false;
      const look = () => {
        emptied ||= published.size > 0 && all.some((side) => held.has(side.name) && ledger(side).length === 0);
        for (const side of all) if (ledger(side).length > 0) held.add(side.name);
      };
      const held = new Set<string>();
      let faultNow = "";
      for (let step = 0; step < Number(process.env.NOVELAI_STEPS ?? all.length * 4) && !conflicted; step++) {
        const side = all[random(all.length)];
        const list = stories(side);
        const at = random(list.length) + 1;
        const what = random(5);
        faultNow = "";
        if (what === 0) {
          const file = `本文/第${at}話.txt`;
          const tag = tagOf(list[at - 1]);
          if (published.has(tag)) continue;
          // 記録が空のまま付ける回は、製品がどこまで出したかを訊く
          emptied ||= published.size > 0 && ledger(side).length === 0;
          published.add(tag);
          write(side, [
            ...ledger(side).filter((one) => one.episodePath !== file),
            { episodePath: file, site: "narou", postedAt: new Date(1_790_000_000_000 + step * 1000).toISOString(), siteEpisodeId: String(tag) },
          ]);
        } else if (what === 1) {
          // 差し込む。この PC の印は、製品が一緒に動かす
          const next = [...list.slice(0, at - 1), bodyOf(++born), ...list.slice(at - 1)];
          next.forEach((text, index) => put(side, `本文/第${index + 1}話.txt`, text));
          write(side, ledger(side).map((one) => {
            const n = Number(/第(\d+)話/.exec(one.episodePath)?.[1]);
            return n >= at ? { ...one, episodePath: `本文/第${n + 1}話.txt` } : one;
          }));
        } else if (what === 2) {
          put(side, `本文/第${at}話.txt`, list[at - 1].replace("待っていた", "座っていた"));
        } else {
          const fault = faulty && random(3) === 0 ? random(3) : 2;
          faultNow = ["記録を書けない", "落ちる", ""][fault];
          try {
            const result = await sync(side, fault === 0 ? refuse : fault === 1 ? crash : undefined);
            conflicted = conflictsOf(result).length > 0;
          } catch (error) {
            if (!String(error).includes("ここで落ちた")) throw error;
            faults += 1;
          }
        }
        look();
        log.push(`${side.name}:${faultNow}${["投稿", "差し込み", "直し", "同期", "同期"][what]}${at}`);
        for (const one of all) {
          // 話だけが進み、記録を合わせ終えていない間は、名前は前の並びのもの
          const own = await readRecord(workOf(one), one.device);
          if (own.ok && own.record.pendingPostings?.size) {
            faults += 1;
            continue;
          }
          for (const mark of ledger(one)) {
            if (mark.answeredAlone) weak += 1;
            if (mark.siteEpisodeId === undefined) continue;
            if (!/第[1-4]話/.test(mark.episodePath) || Number(/第(\d+)話/.exec(mark.episodePath)?.[1]) !== Number(mark.siteEpisodeId)) moved += 1;
            const text = disk.get(nodePath.join(one.root, ...mark.episodePath.split("/")));
            if (text && String(tagOf(new TextDecoder().decode(text))) !== mark.siteEpisodeId) wrong.push(`${round}（${log.join("→")}）${one.name} ${mark.episodePath}`);
          }
        }
      }
      if (conflicted) continue;
      for (const side of [...all, ...all, ...all]) {
        conflicted ||= conflictsOf(await sync(side)).length > 0;
        look();
      }
      if (conflicted) continue;
      for (const side of all) {
        const posts = ledger(side);
        emptied ||= posts.length === 0;
        for (const mark of posts) {
          const text = disk.get(nodePath.join(side.root, ...mark.episodePath.split("/")));
          if (mark.siteEpisodeId && text && String(tagOf(new TextDecoder().decode(text))) !== mark.siteEpisodeId) wrong.push(`${round}終（${log.join("→")}）${side.name} ${mark.episodePath}`);
        }
        const known = new Set(posts.map((one) => Number(one.siteEpisodeId)));
        for (const tag of published) if (!known.has(tag) && !emptied && !posts.some((one) => one.answeredAlone)) {
          silent += 1;
          wrong.push(`${round}（${log.join("→")}）${side.name} の記録から話${tag}の印が消えた`);
        }
      }
    }
    expect({ wrong: wrong.slice(0, 5), silent }).toEqual({ wrong: [], silent: 0 });
    // 台が空回りしていないこと。印が動いた回があり、弱めてばかりでもない
    expect(moved).toBeGreaterThan(50);
    expect(faults > 0).toBe(faulty);
    expect(weak).toBeLessThan(moved);
  }, Number(process.env.NOVELAI_ROUNDS ?? 0) > 100 ? 900_000 : 180_000);
});
