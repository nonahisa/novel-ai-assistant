/**
 * Google ドライブで2台をそろえる（画面の自動テスト。設計書5.10.9・6.113。実機確認リストの節
 * 「未定の版 Google ドライブで2台をそろえる」の項目を、本物の Google を使わずに機械へ移した。
 * 2026-12-06 リーダーの指示）。
 *
 * **本物の Google へは一度も出ない。** 作り物の Google（`support/fakeGoogleServer.ts`。127.0.0.1 の
 * http サーバー）を立て、起こす VS Code へ環境変数 `NOVELAI_E2E_GOOGLE_BASE` を渡して製品の宛先を
 * 向け替える（`src/core/googleTestEndpoint.ts`）。ログインはブラウザを開かず、作り物の承認の頁が返す
 * 戻りを製品が自分で叩く（試験の宛先のときだけの道）。見張りは3つ：
 * - 流す前に、ビルドに口が入っていることを確かめる（口の無い dist だと本物のブラウザが開く）
 * - 作り物が承認・トークン・Drive の要求を受けたことを数える（ブラウザへ行っていない・宛先が向いた）
 * - 作り物が「Google のホストで始まらない要求」を受けていない（`strays` が空）。製品は口が有効な
 *   あいだ Google の外への送信を投げて止める
 *
 * 見張る項目（実機確認リストの行の頭の文）：
 * - 「詳細メニューの「作品管理」→「GitHub作品管理」→「送り先の切り替え」を押し…」（67。ドライブの中の並びも）
 * - 「5MB を超えるファイル：…」（76）
 * - 「確認用コピーの作品の根の `.gitignore` に `下書き/` と `!大事.txt` の2行を足して…」（86）
 * - 「ネットを切る：…」（71。作り物が接続を壊す）
 * - 「詳細メニューの「作品管理」→「GitHub作品管理」→「Googleログアウト」を押す…」（74）
 * - 「第1話を直して保存し、［保存・同期］を押さずに、…「GitHub」を押す…」（75）
 * - 2台の往復（68・69・85）：VS Code を2つ（別の user-data＝別の端末ID）起こし、同じ作り物のドライブを使う
 *
 * 作者の手に残るもの：本物の Google の同意の画面とブラウザの戻り（66）、本物のドライブの画面で「/」入りの
 * 名前が通るか（67 の後半）、7日で鍵が切れること（73）。
 */
import { mkdir, readdir, readFile, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { DRIVE_ROOT_FOLDER_NAME } from "../../src/core/driveSyncEngine";
import { FILE_DIALOG_SETTINGS, pickFileInDialog } from "./support/importFlow";
import { assertBuildHasGoogleTestBase, FAKE_GOOGLE_CLIENT_ID, startFakeGoogleServer, type FakeGoogleServer } from "./support/fakeGoogleServer";
import { describeNotices, recordedNotices } from "./support/noticeRecord";
import { answerInput, runCommand, waitForQuickInput } from "./support/quickInput";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { clearNotifications, pickQuickPickRow, quickPickRows, quickPickTitle, waitForQuickPick } from "./support/workbenchDom";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const EPISODE = "001_はじまり.txt";
const EPISODE_TEXT = "　駅の朝。\r\n　切符を買った。\r\n";

let fake: FakeGoogleServer | undefined;

afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

async function startFake(): Promise<FakeGoogleServer> {
  await assertBuildHasGoogleTestBase(repositoryRoot);
  fake = await startFakeGoogleServer();
  return fake;
}

function launchWith(server: FakeGoogleServer, extra: LaunchOptions = {}): LaunchOptions {
  return {
    ...extra,
    env: { ...server.env(), ...(extra.env ?? {}) },
    settings: { ...FILE_DIALOG_SETTINGS, ...(extra.settings ?? {}) },
  };
}

/** 本物の Google へ出ていない（作り物がほかのホストへの要求を受けていない）ことを、件の終わりに確かめる */
function assertStayedLocal(server: FakeGoogleServer): void {
  expect(server.strays, `Google の外への要求：${JSON.stringify(server.strays)}`).toEqual([]);
  expect(server.requests.length, "作り物が1つも要求を受けていません（宛先が向いていない）").toBeGreaterThan(0);
}

/** 「Google接続設定」→「クライアント ID を入れる」→ ID → シークレット（空）→ ログインの知らせ */
async function loginWithFake(session: E2ESession, server: FakeGoogleServer): Promise<void> {
  const { page } = session;
  const mark = server.requests.length;
  const since = Date.now();
  await runCommand(page, "Google接続設定");
  await waitForQuickPick(page, "Google ドライブの接続を設定");
  await pickQuickPickRow(page, "クライアント ID を入れる");
  await waitForQuickInput(page, "Google ドライブの接続を設定（1/2）");
  await answerInput(page, FAKE_GOOGLE_CLIENT_ID);
  await waitForQuickInput(page, "Google ドライブの接続を設定（2/2）");
  await answerInput(page, "");
  await waitNewNotice(session, (m) => m.startsWith("Google へログインしました。") || m.startsWith("Google へのログインは済んでいません"), "ログインの結果の知らせ", since, 60_000).then((text) => {
    expect(text, `ログインの知らせ：${text}／作り物の要求：${JSON.stringify(server.requests.slice(mark))}`).toBe("Google へログインしました。");
  });
  // ブラウザを開かず、作り物の承認の頁とトークンの口を1回ずつ通った
  expect(server.countSince(mark, "auth"), "承認の頁への要求の数").toBe(1);
  expect(server.countSince(mark, "token"), "トークンの口への要求の数").toBeGreaterThanOrEqual(1);
}

/**
 * 「送り先の切り替え」で `to` を選ぶ。切り替えは git の様子を読み終えるまで断る作りなので
 * （「GitHub の様子をまだ読めていません」）、その断りのときだけ少し待って押し直す。
 *
 * **押す前に、話を同じ中身で書き直す。** 試験は起動のあとで作品を登録するので、起動の点検
 * （`refreshAll`）がこの作品を読まないことがあり、何もしないと git の様子が空のまま60秒断られ続けた
 * （2026-12-06）。作品の中のファイルが変わると、見張りが git の様子を読み直す（`gitSync.ts` の
 * `scheduleFolderRefresh`。作者が保存したときと同じ道）
 */
async function nudgeGitStatus(session: E2ESession): Promise<void> {
  const file = path.join(session.manuscriptFolder, EPISODE);
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text !== undefined) await writeFile(file, text, "utf8");
}
async function switchDestination(session: E2ESession, to: "Google ドライブ" | "GitHub"): Promise<string> {
  const { page } = session;
  for (let attempt = 1; ; attempt++) {
    await nudgeGitStatus(session);
    const since = Date.now();
    await runCommand(page, "送り先の切り替え");
    await waitUntil(async () => ((await quickPickTitle(page)) ?? "").includes("の送り先（いま："), "送り先を選ぶ画面が出る", 20_000);
    await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label.includes(to)), `「${to}」の行が出る`, 10_000);
    await pickQuickPickRow(page, to);
    const text = await waitNewNotice(session, (m) => m.includes("の送り先"), "送り先の切り替えの知らせ", since, 30_000);
    if (!text.includes("GitHub の様子をまだ読めていません") || attempt === 6) return text;
    await clearNotifications(page);
    await page.waitForTimeout(10_000);
  }
}

/**
 * `since` より後に製品が出した知らせ（記録ファイル）のうち、`matches` に合う最初のものを待つ。
 *
 * **右下に出ている知らせは見ない。** `waitForNotice` は右下の知らせも見るが、閉じたはずの前の
 * 知らせ（送り先の切り替え・前の［保存・同期］）を拾い、まだ送り終えていないのに次へ進んで
 * 「送っていない変更があります」と断られた（2026-12-06）。記録は出した時刻を持つので、押したあとに
 * 出たものだけを選べる
 */
async function waitNewNotice(session: E2ESession, matches: (message: string) => boolean, label: string, since: number, timeoutMs = 120_000): Promise<string> {
  let found: string | undefined;
  await waitUntil(
    async () => {
      found = (await recordedNotices(session)).find((entry) => Date.parse(entry.at) >= since && matches(entry.message))?.message;
      return found !== undefined;
    },
    label,
    timeoutMs
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（${await describeNotices(session, since)}）`);
  });
  return found as string;
}

/** ドライブの同期の1行（送った・送れなかった・送っていない）。送り先の切り替えの知らせは拾わない */
const DRIVE_SYNC_LINE = /送りました（|送れませんでした|送っていません|受け取りました|受け取れませんでした|まだ何も届いていません|変わったものはありませんでした/;

/** ［保存・同期］を押し、ドライブの分の知らせを返す */
async function saveAndSync(session: E2ESession, matches: (message: string) => boolean, label: string): Promise<string> {
  const since = Date.now();
  await runCommand(session.page, "保存・同期");
  return waitNewNotice(session, (m) => DRIVE_SYNC_LINE.test(m) && !m.includes("送り先を") && matches(m), label, since);
}

/** 作り物のドライブに置かれたファイルの名前（フォルダーを除く） */
function driveFileNames(server: FakeGoogleServer): string[] {
  return [...server.drive.files.values()].filter((file) => !file.trashed && file.mimeType !== "application/vnd.google-apps.folder").map((file) => file.name);
}

/** 手元のファイルのうち、ドライブに無い・中身が違うもの（落ちたときの文に添える） */
async function localVsDrive(session: E2ESession, server: FakeGoogleServer): Promise<string[]> {
  const onDrive = new Map<string, Uint8Array>();
  for (const file of server.drive.files.values()) if (!file.trashed) onDrive.set(file.name, file.bytes);
  const out: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      const name = path.relative(session.workFolder, full).split(path.sep).join("/");
      const remote = onDrive.get(name);
      if (!remote) out.push(`無い:${name}`);
      else if (Buffer.compare(Buffer.from(remote), await readFile(full)) !== 0) out.push(`違う:${name}`);
    }
  };
  await walk(session.workFolder);
  return out;
}

function manuscriptEntry(session: E2ESession): string {
  return `${path.relative(session.workFolder, session.manuscriptFolder).split(path.sep).join("/")}/${EPISODE}`;
}

async function loginAndSwitch(session: E2ESession, server: FakeGoogleServer): Promise<void> {
  await loginWithFake(session, server);
  await clearNotifications(session.page);
  const switched = await switchDestination(session, "Google ドライブ");
  expect(switched, `切り替えの知らせ：${switched}`).toContain("の送り先を Google ドライブにしました。");
  await clearNotifications(session.page);
}

test("ログインして送り先を Google ドライブへ切り替え［保存・同期］を押すと、ドライブの「統合小説執筆環境」→作品→端末の下に manifest.json と「/」入りの名前のファイルが並ぶ（67）", async () => {
  const server = await startFake();
  await withVsCode(
    "ドライブへ切り替えて送る",
    [{ name: EPISODE, text: EPISODE_TEXT }],
    async (session) => {
      await loginAndSwitch(session, server);
      const mark = server.requests.length;
      const sent = await saveAndSync(session, (m) => m.includes("送りました（") || m.includes("Google ドライブ"), "ドライブへ送った知らせ");
      expect(sent, `知らせ：${sent}／${await describeNotices(session)}`).toMatch(/送りました（\d+件）/);
      expect(server.countSince(mark, "upload"), "送った数").toBeGreaterThan(0);

      // ドライブの中の並び：根 → 統合小説執筆環境 → 作品の番号 → 端末ID → manifest.json と本文
      const root = server.drive.find(DRIVE_ROOT_FOLDER_NAME);
      expect(root, "マイドライブに「統合小説執筆環境」がある").toBeDefined();
      const names = driveFileNames(server);
      expect(names, JSON.stringify(names)).toContain("manifest.json");
      expect(names, JSON.stringify(names)).toContain(manuscriptEntry(session));
      const episode = [...server.drive.files.values()].find((file) => file.name === manuscriptEntry(session));
      // 送った中身はバイトのまま（CRLF を LF へ揃えない）
      expect(new TextDecoder().decode(episode?.bytes)).toBe(EPISODE_TEXT);
      // 本文のファイルは「統合小説執筆環境 / 作品 / 端末」の3段の下にある
      let depth = 0;
      for (let parent = episode?.parent; parent && parent !== "root"; parent = server.drive.files.get(parent)?.parent) depth++;
      expect(depth, "本文のファイルの上のフォルダーの段の数").toBeGreaterThanOrEqual(3);
      assertStayedLocal(server);
    },
    launchWith(server)
  );
}, 300_000);

test("5MB を超えるファイルは分けて送って同じ中身で届き、100MB を超えるファイルだけを外して名前を知らせる（76）", async () => {
  const server = await startFake();
  const big = "挿絵_大.png";
  const huge = "動画_特大.mp4";
  // 位置で値が変わる中身。0 だけだと、分けた順の取り違えに気づけない
  const bytes = new Uint8Array(12 * 1024 * 1024 + 345).map((_, at) => (at * 31 + (at >> 13)) & 0xff);
  await withVsCode(
    "5MB を超えるファイル",
    [{ name: EPISODE, text: EPISODE_TEXT }],
    async (session) => {
      await loginAndSwitch(session, server);
      const mark = server.requests.length;
      const text = await saveAndSync(session, (m) => m.includes("Google ドライブへ送っていない") || m.includes("送りました（"), "大きいファイルの知らせ");
      expect(text, `知らせ：${text}`).toContain("100MB を超えるので、Google ドライブへ送っていないファイルがあります（1件）：");
      expect(text).toContain(huge);
      expect(text, `知らせ：${text}`).not.toContain(big);
      // 特大の1つだけが外れ、話・目録（manifest.json）・分けて送った絵は届いている
      const names = driveFileNames(server);
      expect(names, `送った要求：${JSON.stringify(server.requests.slice(mark))}`).toContain("manifest.json");
      expect(names.some((name) => name.endsWith(EPISODE))).toBe(true);
      expect(names.some((name) => name.endsWith(huge))).toBe(false);
      const sent = [...server.drive.files.values()].filter((file) => !file.trashed && file.name.endsWith(big));
      expect(sent, "同じ名前の絵は1つだけ").toHaveLength(1);
      expect(Buffer.compare(Buffer.from(sent[0].bytes), Buffer.from(bytes)), "届いた絵の中身").toBe(0);
      expect(server.requests.slice(mark).some((request) => request.url.includes("uploadType=resumable")), "分けて送る口を通った").toBe(true);
      assertStayedLocal(server);
    },
    launchWith(server, {
      prepareWork: async ({ workFolder }) => {
        await writeFile(path.join(workFolder, big), bytes);
        // 中身は要らない（大きさで外れる）。長さだけを伸ばして、書く時間をかけない
        await writeFile(path.join(workFolder, huge), "");
        await truncate(path.join(workFolder, huge), 100 * 1024 * 1024 + 1);
      },
    })
  );
}, 300_000);

test(".gitignore に「下書き/」と「!大事.txt」がある作品で［保存・同期］を押すと、読めない行（2行目「!大事.txt」）を知らせ、下書きのファイルはドライブへ送らない（86）", async () => {
  const server = await startFake();
  await withVsCode(
    ".gitignore の読めない行",
    [{ name: EPISODE, text: EPISODE_TEXT }],
    async (session) => {
      await loginAndSwitch(session, server);
      const text = await saveAndSync(session, (m) => m.includes("送りました（") || m.includes("Google ドライブ"), "送った知らせ");
      expect(text, `知らせ：${text}`).toContain(".gitignore に、送らないものとして読めない行があります（2行目「!大事.txt」）");
      const names = driveFileNames(server);
      expect(names.filter((name) => name.startsWith("下書き/")), JSON.stringify(names)).toEqual([]);
      expect(names, JSON.stringify(names)).toContain(manuscriptEntry(session));
      assertStayedLocal(server);
    },
    launchWith(server, {
      prepareWork: async ({ workFolder }) => {
        await writeFile(path.join(workFolder, ".gitignore"), "下書き/\n!大事.txt\n", "utf8");
        await mkdir(path.join(workFolder, "下書き"), { recursive: true });
        await writeFile(path.join(workFolder, "下書き", "メモ.txt"), "送らないメモ\n", "utf8");
      },
    })
  );
}, 300_000);

test("ネットが切れたまま［保存・同期］を押すと「Google ドライブへ送れませんでした。ネットにつながっているか…」と出て、戻してもう一度押すと送れる（71）", async () => {
  const server = await startFake();
  await withVsCode(
    "ネットが切れたとき",
    [{ name: EPISODE, text: EPISODE_TEXT }],
    async (session) => {
      await loginAndSwitch(session, server);
      await saveAndSync(session, (m) => m.includes("送りました（"), "最初に送った知らせ");
      await clearNotifications(session.page);

      await writeFile(path.join(session.manuscriptFolder, EPISODE), `${EPISODE_TEXT}　ネットの無いあいだに書いた。\r\n`, "utf8");
      server.setOffline(true);
      const offline = await saveAndSync(session, (m) => m.includes("Google ドライブ"), "送れなかった知らせ");
      expect(offline, `知らせ：${offline}`).toContain("は Google ドライブへ送れませんでした。ネットにつながっているか確かめてから、もう一度［保存・同期］を押してください。");
      await clearNotifications(session.page);

      server.setOffline(false);
      const mark = server.requests.length;
      const back = await saveAndSync(session, (m) => m.includes("送りました（") || m.includes("Google ドライブ"), "戻したあとの知らせ");
      expect(back, `知らせ：${back}`).toMatch(/送りました（\d+件）/);
      expect(server.countSince(mark, "update") + server.countSince(mark, "upload")).toBeGreaterThan(0);
      assertStayedLocal(server);
    },
    launchWith(server)
  );
}, 400_000);

test("「Googleログアウト」で知らせが出て、続けて［保存・同期］を押すと「Google ドライブへ送っていません（1作品）。Google にログインしていません。」と［ログインする］が出る。ドライブの写しは消えない（74）", async () => {
  const server = await startFake();
  await withVsCode(
    "Google ログアウト",
    [{ name: EPISODE, text: EPISODE_TEXT }],
    async (session) => {
      await loginAndSwitch(session, server);
      await saveAndSync(session, (m) => m.includes("送りました（"), "最初に送った知らせ");
      const before = driveFileNames(server).sort();
      await clearNotifications(session.page);

      let since = Date.now();
      await runCommand(session.page, "Googleログアウト");
      const out = await waitNewNotice(session, (m) => m.includes("ログアウト"), "ログアウトの知らせ", since, 30_000);
      expect(out).toContain("Google ドライブからログアウトしました");
      await clearNotifications(session.page);

      const mark = server.requests.length;
      since = Date.now();
      await runCommand(session.page, "保存・同期");
      const notLogged = await waitNewNotice(session, (m) => m.includes("Google ドライブへ送っていません"), "ログインしていない知らせ", since, 60_000);
      expect(notLogged).toBe("Google ドライブへ送っていません（1作品）。Google にログインしていません。");
      // ［ログインする］のボタン：製品が出した知らせの記録（ボタンの名前も書き留める）で見る
      let buttons: string[] = [];
      await waitUntil(
        async () => {
          const entry = (await recordedNotices(session)).filter((notice) => notice.message === notLogged).pop();
          buttons = entry?.items ?? [];
          return buttons.length > 0;
        },
        "ログインしていない知らせのボタンが記録される",
        15_000
      );
      expect(buttons).toEqual(["ログインする"]);
      // ログインしていないので、ドライブへは何も送っていない。写しも消えていない
      expect(server.countSince(mark, "upload") + server.countSince(mark, "update")).toBe(0);
      expect(driveFileNames(server).sort()).toEqual(before);
      assertStayedLocal(server);
    },
    launchWith(server)
  );
}, 300_000);

test("ドライブへ送っていない変更があるまま「GitHub」へ切り替えると断り、［保存・同期］のあとなら「GitHub に戻しました」と出る（75）", async () => {
  const server = await startFake();
  await withVsCode(
    "未送信のまま GitHub へ戻さない",
    [{ name: EPISODE, text: EPISODE_TEXT }],
    async (session) => {
      await loginAndSwitch(session, server);
      await saveAndSync(session, (m) => m.includes("送りました（"), "最初に送った知らせ");
      await clearNotifications(session.page);

      await writeFile(path.join(session.manuscriptFolder, EPISODE), `${EPISODE_TEXT}　送る前に直した。\r\n`, "utf8");
      const refused = await switchDestination(session, "GitHub");
      expect(refused, `知らせ：${refused}`).toContain("の送り先は切り替えていません。");
      expect(refused).toContain("ドライブへ送っていない変更があります（1件）");
      await clearNotifications(session.page);

      await saveAndSync(session, (m) => m.includes("送りました（"), "直しを送った知らせ");
      await clearNotifications(session.page);
      const back = await switchDestination(session, "GitHub");
      expect(back, `知らせ：${back}／手元とドライブの違い：${JSON.stringify(await localVsDrive(session, server))}`).toContain("の送り先を GitHub に戻しました。");
      assertStayedLocal(server);
    },
    launchWith(server)
  );
}, 400_000);

/*
  1台目の知らせが「受け取りました（2件）」になっていたのは、2台目の執筆の記録（`.aiwriter/stats/<端末>.json`）まで
  数えていたため（2026-12-06 に飛ばし、2026-12-10 に製品を直した。1.15.8）
*/
test("2台の往復：1台目で送った作品を、2台目（作品の無い機械）が「ドライブから追加」で取り寄せ（CRLF のまま）、2台目で書き足して送ると、1台目の［保存・同期］で「受け取りました（1件）」（68・69・85）", async () => {
  const server = await startFake();
  const workTitle = "ドライブの往復の作品";
  const added = "　二台目で書き足した。\r\n";
  await withVsCode(
    "2台の往復（1台目）",
    [{ name: EPISODE, text: EPISODE_TEXT }],
    async (first) => {
      await loginAndSwitch(first, server);
      await saveAndSync(first, (m) => m.includes("送りました（"), "1台目が送った知らせ");
      await clearNotifications(first.page);
      const entry = manuscriptEntry(first);
      let sentMark = 0;
      let idsBefore = new Set<string>();
      /** 2台目が書き足したあとに送ったファイルの名前（受け取りの件数が合わないときの手がかり） */
      const sentBySecond = (): string[] => {
        const names = [...server.drive.files.values()].filter((file) => !idsBefore.has(file.id)).map((file) => `新:${file.name}`);
        for (const request of server.requests.slice(sentMark)) {
          if (request.op !== "update") continue;
          const id = decodeURIComponent(new URL(request.url).pathname.split("/").pop() ?? "");
          names.push(`更新:${server.drive.files.get(id)?.name ?? id}`);
        }
        return names;
      };
      const configPath = path.join(first.workFolder, ".aiwriter", "config.json");
      const configBefore = await readFile(configPath, "utf8").catch(() => "");

      await withVsCode(
        "2台の往復（2台目）",
        [{ name: "999_別の作品.txt", text: "別の作品。\n" }],
        async (second) => {
          await loginWithFake(second, server);
          await clearNotifications(second.page);
          const since = Date.now();
          await runCommand(second.page, "ドライブから追加");
          const rows = await waitForQuickPick(second.page, "Google ドライブから取り寄せる作品", 60_000);
          /*
            作品の名前で並ぶはず（実機確認リスト「…作品の名前で並ぶか」）。2026-12-06 に流した時点では、
            製品が `.aiwriter/config.json` の `title` を読み、本物の config.json の項目は `workTitle` なので、
            名前でなく番号（c-…）で並んだ（製品の不具合。単体の見本は `title` で書いてあり通っていた）。
            直すまでこの件は落ちる。soft にして、往復の残りは見張り続ける
          */
          const labels = rows.map((row) => row.label).filter((label) => label !== "取りやめる");
          expect.soft(labels, `取り寄せる作品の並び：${JSON.stringify(rows)}`).toContain(workTitle);
          expect(labels, `取り寄せる作品の並び：${JSON.stringify(rows)}`).toHaveLength(1);
          await pickQuickPickRow(second.page, labels[0]);
          await pickFileInDialog(second.page, "作品フォルダを置く場所を選択", second.root);
          await waitForQuickInput(second.page, "フォルダー名");
          await answerInput(second.page, "取り寄せた作品");
          const imported = await waitNewNotice(second, (m) => m.includes("取り寄せ"), "取り寄せの知らせ", since);
          expect.soft(imported, `知らせ：${imported}`).toContain(`「${workTitle}」を Google ドライブから取り寄せて登録しました（`);
          expect(imported, `知らせ：${imported}`).toContain("を Google ドライブから取り寄せて登録しました（");
          expect(imported).toContain("送り先は Google ドライブです。");

          // 取り寄せた本文は、1台目と同じバイト（CRLF を LF へ揃えない）
          const copied = path.join(second.root, "取り寄せた作品", ...entry.split("/"));
          expect(await readFile(copied, "utf8")).toBe(EPISODE_TEXT);

          // 2台目で書き足して送る
          await clearNotifications(second.page);
          await writeFile(copied, `${EPISODE_TEXT}${added}`, "utf8");
          sentMark = server.requests.length;
          idsBefore = new Set(server.drive.files.keys());
          const sent = await saveAndSync(second, (m) => m.includes("取り寄せた作品") || m.includes(workTitle) || /^「c-/.test(m), "2台目が送った知らせ");
          expect(sent, `知らせ：${sent}`).toMatch(/送りました（\d+件）/);
        },
        launchWith(server, { settings: { ...FILE_DIALOG_SETTINGS } })
      );

      // 1台目で［保存・同期］：受け取って、末尾に同じ1行が入る（CRLF のまま）
      const received = await saveAndSync(first, (m) => m.includes(workTitle), "1台目が受け取った知らせ");
      const configAfter = await readFile(configPath, "utf8").catch(() => "");
      expect(
        received,
        `知らせ：${received}／2台目が送ったもの：${JSON.stringify(sentBySecond())}／1台目の config.json が${configAfter === configBefore ? "変わっていない" : `変わった：${configBefore.replace(/\s+/g, " ")} → ${configAfter.replace(/\s+/g, " ")}`}`
      ).toContain("受け取りました（1件）");
      await waitUntil(
        async () => (await readFile(path.join(first.manuscriptFolder, EPISODE), "utf8").catch(() => "")) === `${EPISODE_TEXT}${added}`,
        "1台目の第1話に2台目の1行が入る（CRLF のまま）",
        30_000
      );
      assertStayedLocal(server);
    },
    launchWith(server, { workTitle })
  );
}, 600_000);
