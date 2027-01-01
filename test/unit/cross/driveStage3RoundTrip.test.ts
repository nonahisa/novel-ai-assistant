import { describe, expect, test } from "vitest";
import { randomBytes } from "node:crypto";
import { createDriveClient } from "../../../src/core/driveApi";
import {
  checkSwitchToGithub,
  findDriveUnsent,
} from "../../../src/core/driveDestination";
import { applyDriveConflictChoice } from "../../../src/core/driveSyncEngine";
import { isSendableSyncPath } from "../../../src/core/driveSyncPlan";
import { emptyDriveSyncRecord, type DriveSyncRecord } from "../../../src/core/driveSyncRecord";
import { describeDriveWorkSync, runDriveWorkSync, type DriveWorkSyncResult } from "../../../src/core/driveWorkSync";
import { createGoogleAccessTokens, logoutGoogle, runGoogleLogin } from "../../../src/core/googleLogin";
import { hexToBytes } from "../../../src/core/googleOAuth";
import { hashBytes, sha256Bytes } from "../../../src/core/hash";
import { IGNORED_PATHS, ON_USE_IGNORED_PATHS } from "../../../src/core/workRegistry";
import { createFakeDrive, createFakeWork, type FakeWork } from "../support/fakeDrive";
import { createFakeGoogle, createMemoryVault } from "../support/fakeGoogleAuth";

/**
 * 段階3の往復（設計書5.10.9）：ログイン → 送る → もう1台で受け取る → 食い違い → 選ぶ →
 * 切り替えの確かめ → ログアウト。偽の Google の認可の口と偽のドライブ（`fetch` の段のまね）で、
 * 製品の手順（`runGoogleLogin`・`createGoogleAccessTokens`・`runDriveWorkSync`）をそのまま通す。
 * **本物の Google・ネットには出ない。** 確かめたのは偽物まで（本物は実機確認リスト）。
 *
 * 見逃しと誤検出の両方を数える：場面ごとに「訊くべき食い違い」を書き、最後にまとめて照らす。
 */

const CLIENT = { clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-fake" };
const EP1 = "本文/第1話.txt";
const EP2 = "本文/第2話.txt";
const IGNORED = [...IGNORED_PATHS, ...ON_USE_IGNORED_PATHS];
const now = () => Date.parse("2026-11-18T09:00:00.000Z");

function machine(google: ReturnType<typeof createFakeGoogle>, drive: ReturnType<typeof createFakeDrive>, id: string, name: string, initial: Record<string, string>, sizeLimit?: number) {
  const vault = createMemoryVault();
  const tokens = createGoogleAccessTokens({ client: async () => CLIENT, vault, fetch: google.fetch, nowMs: now });
  const client = createDriveClient({ fetch: drive.fetch, accessToken: tokens.source, sleep: async () => undefined });
  const work: FakeWork = createFakeWork(initial);
  const state = { record: emptyDriveSyncRecord(id) as DriveSyncRecord };
  const layout = { workFolderName: "w-2026-0001-abcd", deviceId: id, deviceName: name };
  const sizes = () => new Map([...work.disk].map(([entry, bytes]) => [entry, bytes.byteLength]));
  return {
    vault,
    tokens,
    work,
    state,
    login: () =>
      runGoogleLogin({
        client: CLIENT,
        listen: google.listen,
        openBrowser: google.openBrowser,
        fetch: google.fetch,
        randomBytes: (n) => new Uint8Array(randomBytes(n)),
        sha256: (bytes) => hexToBytes(sha256Bytes(bytes)),
        nowMs: now,
        vault,
      }),
    async sync(receiveOnly = false): Promise<DriveWorkSyncResult> {
      const result = await runDriveWorkSync({
        client,
        layout,
        local: work.local,
        writer: work.writer,
        record: state.record,
        ignoredPaths: IGNORED,
        now: new Date(now()),
        sizes: sizes(),
        receiveOnly,
        ...(sizeLimit === undefined ? {} : { sizeLimit }),
      });
      if (result.kind === "done") state.record = result.record;
      return result;
    },
    unsent: () =>
      findDriveUnsent({
        record: state.record,
        local: new Map([...work.disk].map(([entry, bytes]) => [entry, hashBytes(bytes)])),
        isSendable: (entry) => isSendableSyncPath(entry, { ownDeviceId: id, ignoredPaths: IGNORED }),
      }),
  };
}

const tally: { scene: string; expected: string[]; actual: string[] }[] = [];
function conflictsOf(scene: string, result: DriveWorkSyncResult, expected: string[]) {
  const actual = result.kind === "done" && result.receive.kind === "received" ? result.receive.conflicts.map((c) => c.decision.path).sort() : [];
  tally.push({ scene, expected: [...expected].sort(), actual });
  expect(actual).toEqual([...expected].sort());
  return result.kind === "done" && result.receive.kind === "received" ? result.receive.conflicts : [];
}

describe("段階3：ログインから切り替え・ログアウトまで", () => {
  test("2台の往復", async () => {
    const google = createFakeGoogle({ ...CLIENT, onAccessToken: (token) => drive.setToken(token) });
    const drive = createFakeDrive({ reportsSha256: true });
    const desk = machine(google, drive, "desk-a1b2", "デスクトップ", { [EP1]: "一行目\r\n二行目\r\n", [EP2]: "第2話" });
    const note = machine(google, drive, "note-c3d4", "ノートPC", {});

    // ログインしていなければ送らない（ドライブの口は鍵を求めて auth_expired）
    const before = await desk.sync();
    expect(before).toMatchObject({ kind: "send_failed", error: { kind: "auth_expired" } });
    expect(describeDriveWorkSync("作品", before).text).toMatch(/^「作品」は Google ドライブへ送信できませんでした。Google へのログインをやり直してください。$/);

    expect((await desk.login()).ok).toBe(true);
    expect((await note.login()).ok).toBe(true);

    // 送る → もう1台で受け取る。CRLF のバイトをそのまま受け取る（手元の形へ直さない）
    conflictsOf("はじめて送る", await desk.sync(), []);
    const first = await note.sync();
    conflictsOf("はじめて受け取る", first, []);
    expect(note.work.text(EP1)).toBe("一行目\r\n二行目\r\n");
    expect(note.unsent()).toEqual([]);

    // 片方だけ直す → 食い違いにしない
    note.work.write(EP2, "第2話。ノートで書き足した");
    conflictsOf("ノートだけ直した（送る）", await note.sync(), []);
    conflictsOf("ノートだけ直した（受け取る）", await desk.sync(), []);
    expect(desk.work.text(EP2)).toBe("第2話。ノートで書き足した");

    // 2台で同じ所を直す → 食い違い。元の文が無いのでファイルごとに選ぶ
    desk.work.write(EP2, "第2話。デスクトップの直し");
    note.work.write(EP2, "第2話。ノートの直し");
    conflictsOf("同じ所（デスクトップが先に送る）", await desk.sync(), []);
    const atNote = conflictsOf("同じ所（ノートで受け取る）", await note.sync(), [EP2]);
    expect(describeDriveWorkSync("作品", (await note.sync(true)) as DriveWorkSyncResult).conflicts).toBe(1);

    // 選ぶまでは戻せない（選んでいない食い違い）
    expect(checkSwitchToGithub({ unsavedFiles: 0, unsent: note.unsent(), pendingConflicts: [EP2] }).ok).toBe(false);

    // 右（デスクトップ）を残す → ノートは書き、もう1台では2度訊かない
    const chosen = await applyDriveConflictChoice({
      report: atNote[0],
      choice: "remote",
      record: note.state.record,
      writer: note.work.writer,
    });
    expect(chosen.ok).toBe(true);
    if (chosen.ok) note.state.record = chosen.record;
    expect(note.work.text(EP2)).toBe("第2話。デスクトップの直し");
    conflictsOf("選んだあとノートが送る", await note.sync(), []);
    conflictsOf("選んだ結果がデスクトップへ届く", await desk.sync(), []);

    // 何も残っていなければ戻せる。送っていない変更があれば断る
    expect(checkSwitchToGithub({ unsavedFiles: 0, unsent: note.unsent(), pendingConflicts: [] })).toEqual({ ok: true });
    note.work.write(EP1, "まだ送っていない");
    expect(checkSwitchToGithub({ unsavedFiles: 0, unsent: note.unsent(), pendingConflicts: [] }).ok).toBe(false);

    // ログアウトすると送れない（鍵を消した）
    await logoutGoogle({ vault: note.vault, tokens: note.tokens });
    expect(note.vault.value()).toBeUndefined();
    expect(await note.sync()).toMatchObject({ kind: "send_failed", error: { kind: "auth_expired" } });
  });

  test("5MB を超える絵も、もう1台へそのまま届く（作者の答え 2026-12-26。D0076）", async () => {
    const google = createFakeGoogle({ ...CLIENT, onAccessToken: (token) => drive.setToken(token) });
    const drive = createFakeDrive({ reportsSha256: true });
    const desk = machine(google, drive, "desk-a1b2", "デスクトップ", { [EP1]: "一" });
    const note = machine(google, drive, "note-c3d4", "ノートPC", {});
    await desk.login();
    await note.login();
    const picture = Uint8Array.from({ length: 9_000_000 }, (_, at) => (at * 31 + (at >> 8)) & 0xff);
    desk.work.disk.set("挿絵.png", picture);
    expect(await desk.sync()).toMatchObject({ kind: "done", tooLarge: [] });
    expect(desk.unsent()).toEqual([]);
    expect(await note.sync()).toMatchObject({ kind: "done", receive: { kind: "received", conflicts: [], waiting: [] } });
    expect(Buffer.compare(note.work.disk.get("挿絵.png") as Uint8Array, picture)).toBe(0);
    // もう1台が直したら、元の1台へ黙って届く（大きいからと選ばせない）
    const edited = picture.slice().fill(9, 0, 100);
    note.work.disk.set("挿絵.png", edited);
    await note.sync();
    expect(await desk.sync()).toMatchObject({ kind: "done", receive: { kind: "received", written: ["挿絵.png"], conflicts: [] } });
    expect(Buffer.compare(desk.work.disk.get("挿絵.png") as Uint8Array, edited)).toBe(0);
  });

  test("大きい1枚が送れなくても、原稿は両方向に届く。送れなかったファイルの名前と、次の操作を先に知らせる", async () => {
    const google = createFakeGoogle({ ...CLIENT, onAccessToken: (token) => drive.setToken(token) });
    const drive = createFakeDrive({ reportsSha256: true });
    const desk = machine(google, drive, "desk-a1b2", "デスクトップ", { [EP1]: "一" });
    const note = machine(google, drive, "note-c3d4", "ノートPC", {});
    await desk.login();
    await note.login();
    const old = new Uint8Array(200).fill(1);
    desk.work.disk.set("挿絵.png", old);
    await desk.sync();
    await note.sync();
    note.work.write(EP2, "ノートで書いた第2話");
    await note.sync();
    const big = new Uint8Array(9_000_000).fill(7);
    desk.work.disk.set("挿絵.png", big);
    desk.work.write(EP1, "一の直し");
    drive.setFault((request) =>
      request.op === "part" ? { status: 403, body: { error: { errors: [{ reason: "storageQuotaExceeded" }] } } } : undefined
    );
    const result = await desk.sync();
    expect(result).toMatchObject({ kind: "done", uploaded: [EP1], notSent: [{ path: "挿絵.png", kind: "storage_full" }], receive: { kind: "received", written: [EP2] } });
    const notice = describeDriveWorkSync("作品", result);
    expect(notice.problem).toBe(true);
    expect(notice.text).toMatch(/^「作品」：Google ドライブへ送信できなかったファイルがあります（1件）：挿絵\.png。Google ドライブの空き容量を増やしてから/);
    expect(desk.unsent()).toEqual(["挿絵.png"]);
    expect(await note.sync()).toMatchObject({ kind: "done", receive: { kind: "received", written: [EP1], remoteDeleted: [], conflicts: [], waiting: [] } });
    expect(note.work.disk.get("挿絵.png")).toEqual(old);
    // 空きができたら、続きとして送れる
    drive.clearFault();
    expect(await desk.sync()).toMatchObject({ kind: "done", uploaded: [EP2, "挿絵.png"], notSent: [] });
    expect(await note.sync()).toMatchObject({ kind: "done", receive: { kind: "received", written: ["挿絵.png"], conflicts: [] } });
    expect(Buffer.compare(note.work.disk.get("挿絵.png") as Uint8Array, big)).toBe(0);
  });

  test("送り終えたのに答えだけが届かなくても、もう1台は待たされず、次の回でそろう", async () => {
    const google = createFakeGoogle({ ...CLIENT, onAccessToken: (token) => drive.setToken(token) });
    const drive = createFakeDrive({ reportsSha256: true });
    const desk = machine(google, drive, "desk-a1b2", "デスクトップ", { [EP1]: "一" });
    const note = machine(google, drive, "note-c3d4", "ノートPC", {});
    await desk.login();
    await note.login();
    desk.work.disk.set("挿絵.png", new Uint8Array(200).fill(1));
    await desk.sync();
    await note.sync();
    const big = new Uint8Array(9_000_000).fill(7);
    desk.work.disk.set("挿絵.png", big);
    desk.work.write(EP1, "一の直し");
    let parts = 0;
    drive.setFault((request) => (request.op === "askParts" ? "network" : request.op === "part" && ++parts === 2 ? "network-after" : undefined));
    expect(await desk.sync()).toMatchObject({ kind: "done", notSent: [{ path: "挿絵.png" }] });
    drive.clearFault();
    expect(await note.sync()).toMatchObject({ kind: "done", receive: { kind: "received", written: [EP1], remoteDeleted: [], waiting: [] } });
    expect(await desk.sync()).toMatchObject({ kind: "done", notSent: [] });
    expect(await note.sync()).toMatchObject({ kind: "done", receive: { kind: "received", written: ["挿絵.png"], conflicts: [] } });
  });

  describe("送れる大きさを超えるファイルは、それだけを外して送る（作者の答え 2026-12-26。D0076。上限は 5MB にして試す）", () => {
    const BIG = "挿絵.png";
    const large = (fill: number) => new Uint8Array(5_000_001).fill(fill);
    const small = (fill: number) => new Uint8Array(200).fill(fill);
    const pair = async (reportsSha256 = true) => {
      const google = createFakeGoogle({ ...CLIENT, onAccessToken: (token) => drive.setToken(token) });
      const drive = createFakeDrive({ reportsSha256 });
      const desk = machine(google, drive, "desk-a1b2", "デスクトップ", { [EP1]: "一" }, 5_000_000);
      const note = machine(google, drive, "note-c3d4", "ノートPC", {}, 5_000_000);
      await desk.login();
      await note.login();
      return { drive, desk, note };
    };

    test("ほかのファイルは送り、外したファイルの名前を先に知らせる。もう1台は残りを受け取る", async () => {
      const { desk, note } = await pair();
      desk.work.disk.set(BIG, large(1));
      const result = await desk.sync();
      expect(result).toMatchObject({ kind: "done", uploaded: [EP1], tooLarge: [BIG] });
      const notice = describeDriveWorkSync("作品", result);
      expect(notice.problem).toBe(true);
      expect(notice.text).toMatch(/^「作品」：100MB を超えるため、Google ドライブへ未送信のファイルがあります（1件）：挿絵\.png。/);
      expect(notice.text).toContain("1件を送信しました。");
      const got = await note.sync();
      expect(got).toMatchObject({ kind: "done", tooLarge: [], receive: { kind: "received", written: [EP1], remoteDeleted: [], waiting: [] } });
      expect(note.work.disk.has(BIG)).toBe(false);
      // 送っていないことは、送り先を替えるときの確かめに残る
      expect(desk.unsent()).toEqual([BIG]);
    });

    for (const reports of [true, false]) {
      test(`前に送ったファイルが大きくなっても、もう1台には「消えた」と伝わらない（ドライブのハッシュ${reports ? "あり" : "なし"}）`, async () => {
        const { desk, note } = await pair(reports);
        desk.work.disk.set(BIG, small(1));
        await desk.sync();
        await note.sync();
        desk.work.disk.set(BIG, large(2));
        desk.work.disk.set(EP1, new TextEncoder().encode("一の直し"));
        expect(await desk.sync()).toMatchObject({ kind: "done", uploaded: [EP1], tooLarge: [BIG] });
        const got = await note.sync();
        expect(got).toMatchObject({ kind: "done", receive: { kind: "received", written: [EP1], remoteDeleted: [], conflicts: [], waiting: [] } });
        expect(note.work.disk.get(BIG)).toEqual(small(1));
        // もう1台から受け取っても、手元の大きいファイルは戻されない
        expect(await desk.sync()).toMatchObject({ kind: "done", receive: { kind: "received", written: [], conflicts: [] } });
        expect(desk.work.disk.get(BIG)).toEqual(large(2));
        // 小さくしたら、続きとして送れて、食い違いにならない
        desk.work.disk.set(BIG, small(3));
        expect(await desk.sync()).toMatchObject({ kind: "done", uploaded: [BIG], tooLarge: [] });
        expect(await note.sync()).toMatchObject({ kind: "done", receive: { kind: "received", written: [BIG], conflicts: [] } });
        expect(note.work.disk.get(BIG)).toEqual(small(3));
      });
    }

    test("外している間にもう1台が書き換えたら、黙って上書きせず、選ばせる", async () => {
      const { desk, note } = await pair();
      desk.work.disk.set(BIG, small(1));
      await desk.sync();
      await note.sync();
      desk.work.disk.set(BIG, large(2));
      await desk.sync();
      note.work.disk.set(BIG, small(9));
      await note.sync();
      conflictsOf("外した間に向こうが書いた", await desk.sync(), [BIG]);
      expect(desk.work.disk.get(BIG)).toEqual(large(2));
    });

    test("前の送りが目録の手前で切れていても、もう1台の受け取りが止まったままにならない", async () => {
      const { drive, desk, note } = await pair();
      desk.work.disk.set(BIG, small(1));
      await desk.sync();
      await note.sync();
      // 中身だけ替わり、目録は前のまま（送りが途中で切れた形）
      const stored = [...drive.files.values()].find((file) => file.name === BIG);
      if (!stored) throw new Error("送った絵が無い");
      stored.bytes = small(5);
      desk.work.disk.set(BIG, large(2));
      desk.work.disk.set(EP1, new TextEncoder().encode("一の直し"));
      expect(await desk.sync()).toMatchObject({ kind: "done", tooLarge: [BIG] });
      expect(await note.sync()).toMatchObject({ kind: "done", receive: { kind: "received", written: [EP1], waiting: [], remoteDeleted: [] } });
      expect(note.work.disk.get(BIG)).toEqual(small(1));
    });

    test("前に「手元を残す」で選んだ大きいファイルへ戻したあと、もう1台が書いても、黙って上書きしない", async () => {
      const { desk, note } = await pair();
      desk.work.disk.set(BIG, small(1));
      await desk.sync();
      await note.sync();
      desk.work.disk.set(BIG, large(2));
      await desk.sync();
      note.work.disk.set(BIG, small(9));
      await note.sync();
      const [report] = conflictsOf("大きいほうを残す", await desk.sync(), [BIG]);
      const chosen = await applyDriveConflictChoice({ report, choice: "local", record: desk.state.record, writer: desk.work.writer });
      if (!chosen.ok) throw new Error(chosen.reason);
      desk.state.record = chosen.record;
      desk.work.disk.set(BIG, small(3));
      await desk.sync();
      await note.sync();
      desk.work.disk.set(BIG, large(2));
      await desk.sync();
      note.work.disk.set(BIG, small(10));
      await note.sync();
      // 自動の受け取り（大きさを前もって調べない）でも同じ
      conflictsOf("送っていない中身を、自動の受け取りで替えない", await desk.sync(true), [BIG]);
      conflictsOf("送っていない中身を、［保存・同期］で替えない", await desk.sync(), [BIG]);
      expect(desk.work.disk.get(BIG)).toEqual(large(2));
    });

    test("外したファイルを手元で消したら、消えたと伝わる", async () => {
      const { desk, note } = await pair();
      desk.work.disk.set(BIG, small(1));
      await desk.sync();
      await note.sync();
      desk.work.disk.set(BIG, large(2));
      await desk.sync();
      desk.work.disk.delete(BIG);
      expect(await desk.sync()).toMatchObject({ kind: "done", tooLarge: [] });
      expect(await note.sync()).toMatchObject({ kind: "done", receive: { kind: "received", remoteDeleted: [{ path: BIG }] } });
      expect(note.work.disk.get(BIG)).toEqual(small(1));
    });
  });

  test("送りが目録の手前で切れたあと中身を元へ戻しても、もう1台の受け取りが止まったままにならない", async () => {
    const google = createFakeGoogle({ ...CLIENT, onAccessToken: (token) => drive.setToken(token) });
    const drive = createFakeDrive({ reportsSha256: true });
    const desk = machine(google, drive, "desk-a1b2", "デスクトップ", { [EP1]: "元の文" });
    const note = machine(google, drive, "note-c3d4", "ノートPC", {});
    await desk.login();
    await note.login();
    await desk.sync();
    await note.sync();
    const stored = [...drive.files.values()].find((file) => file.name === EP1);
    if (!stored) throw new Error("送った話が無い");
    // 直した文だけが届き、目録は前のまま。そのあと手元を元の文へ戻した
    stored.bytes = new TextEncoder().encode("直した文");
    desk.work.disk.set(EP2, new TextEncoder().encode("第2話"));
    expect(await desk.sync()).toMatchObject({ kind: "done", uploaded: [EP1, EP2] });
    expect(await note.sync()).toMatchObject({ kind: "done", receive: { kind: "received", written: [EP2], waiting: [] } });
  });

  test("ネットが切れたら、送れなかったことを先に書く", async () => {
    const google = createFakeGoogle({ ...CLIENT, onAccessToken: (token) => drive.setToken(token) });
    const drive = createFakeDrive();
    const desk = machine(google, drive, "desk-a1b2", "デスクトップ", { [EP1]: "一" });
    await desk.login();
    drive.setFault(() => "network");
    const result = await desk.sync();
    expect(result).toMatchObject({ kind: "send_failed", error: { kind: "network" } });
    expect(describeDriveWorkSync("作品", result)).toMatchObject({ problem: true });
    expect(describeDriveWorkSync("作品", result).text).toMatch(/送信できませんでした。インターネットに接続しているか/);
  });

  test("見逃しと誤検出の数（場面をまとめて）", () => {
    const missed = tally.filter((t) => t.expected.some((p) => !t.actual.includes(p)));
    const extra = tally.filter((t) => t.actual.some((p) => !t.expected.includes(p)));
    expect(tally.length).toBeGreaterThanOrEqual(8);
    expect(tally.reduce((n, t) => n + t.expected.length, 0)).toBe(5);
    expect({ missed: missed.map((t) => t.scene), extra: extra.map((t) => t.scene) }).toEqual({ missed: [], extra: [] });
  });
});
