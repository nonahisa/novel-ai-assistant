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
 * - 「わざと2台で同じ話を直す」「開いたときの受け取り」「複製した作品は両方止まる」（2026-12-28 に移した）
 *
 * 作者の手に残るもの：本物の Google の同意の画面とブラウザの戻り（66）、本物のドライブの画面で「/」入りの
 * 名前が通るか（67 の後半）、7日で鍵が切れること（73）。
 */
import { cp, mkdir, readdir, readFile, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { DRIVE_ROOT_FOLDER_NAME } from "../../src/core/driveSyncEngine";
import { FILE_DIALOG_SETTINGS, pickFileInDialog } from "./support/importFlow";
import { assertBuildHasGoogleTestBase, FAKE_GOOGLE_CLIENT_ID, startFakeGoogleServer, type FakeGoogleServer } from "./support/fakeGoogleServer";
import { frontFrameShowing, openEpisode, placeCaretAfter } from "./support/manuscriptFrame";
import { describeNotices, recordedNotices } from "./support/noticeRecord";
import { answerInput, runCommand, waitForQuickInput } from "./support/quickInput";
import { E2E_WORK_TITLE, restartVsCode, withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import {
  clearNotifications,
  pickQuickPickRow,
  pressNoticeButton,
  pressWorkbenchKey,
  quickPickPlaceholder,
  quickPickRows,
  quickPickTitle,
  quickPickWidgetText,
  readTabState,
  tabIsDirty,
  waitForQuickPick,
} from "./support/workbenchDom";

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
  await waitNewNotice(session, (m) => m.startsWith("Google へログインしました。") || m.startsWith("Google へのログインは完了していません"), "ログインの結果の知らせ", since, 60_000).then((text) => {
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
async function nudgeGitStatus(file: string): Promise<void> {
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text !== undefined) await writeFile(file, text, "utf8");
}
async function switchDestination(session: E2ESession, to: "Google ドライブ" | "GitHub", episodeFile = path.join(session.manuscriptFolder, EPISODE)): Promise<string> {
  const { page } = session;
  for (let attempt = 1; ; attempt++) {
    await nudgeGitStatus(episodeFile);
    const since = Date.now();
    await runCommand(page, "送り先の切り替え");
    await waitUntil(async () => ((await quickPickTitle(page)) ?? "").includes("の送り先（いま："), "送り先を選ぶ画面が出る", 20_000);
    await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label.includes(to)), `「${to}」の行が出る`, 10_000);
    await pickQuickPickRow(page, to);
    const text = await waitNewNotice(session, (m) => m.includes("の送り先"), "送り先の切り替えの知らせ", since, 30_000);
    if (!text.includes("GitHub の状態をまだ読み込めていません") || attempt === 6) return text;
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
const DRIVE_SYNC_LINE = /件を送信しました|送信できませんでした|送信していません|件を受信しました|受信できませんでした|まだ何も届いていません|変わったものはありませんでした/;

/**
 * ［保存・同期］を押し、ドライブの分の知らせを返す。
 *
 * ドライブの知らせは、GitHub の分が終わる前に出る。遅い機械では、続けて押すと前の1回がまだ動いていて
 * 断られるので、少し待って押し直す（2026-12-31、ノートPCで断られたまま120秒待って落ちた）
 */
async function saveAndSync(session: E2ESession, matches: (message: string) => boolean, label: string): Promise<string> {
  const busy = (m: string): boolean => m.startsWith("「保存・同期」はいま動いています");
  for (let attempt = 1; ; attempt++) {
    const since = Date.now();
    await runCommand(session.page, "保存・同期");
    const text = await waitNewNotice(session, (m) => busy(m) || (DRIVE_SYNC_LINE.test(m) && !m.includes("送り先を") && matches(m)), label, since);
    if (!busy(text)) return text;
    if (attempt === 10) throw new Error(`前の［保存・同期］が終わらない（${await describeNotices(session, since)}）`);
    await session.page.waitForTimeout(3_000);
  }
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
      const sent = await saveAndSync(session, (m) => m.includes("件を送信しました") || m.includes("Google ドライブ"), "ドライブへ送った知らせ");
      expect(sent, `知らせ：${sent}／${await describeNotices(session)}`).toMatch(/\d+件を送信しました/);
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
      const text = await saveAndSync(session, (m) => m.includes("Google ドライブへ未送信のファイル") || m.includes("件を送信しました"), "大きいファイルの知らせ");
      expect(text, `知らせ：${text}`).toContain("100MB を超えるため、Google ドライブへ未送信のファイルがあります（1件）：");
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
      const text = await saveAndSync(session, (m) => m.includes("件を送信しました") || m.includes("Google ドライブ"), "送った知らせ");
      expect(text, `知らせ：${text}`).toContain(".gitignore に、送信の対象から外す指定として解釈できない行があります（2行目「!大事.txt」）");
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
      await saveAndSync(session, (m) => m.includes("件を送信しました"), "最初に送った知らせ");
      await clearNotifications(session.page);

      await writeFile(path.join(session.manuscriptFolder, EPISODE), `${EPISODE_TEXT}　ネットの無いあいだに書いた。\r\n`, "utf8");
      server.setOffline(true);
      const offline = await saveAndSync(session, (m) => m.includes("Google ドライブ"), "送れなかった知らせ");
      expect(offline, `知らせ：${offline}`).toContain("は Google ドライブへ送信できませんでした。インターネットに接続しているか確認してから、もう一度［保存・同期］を押してください。");
      await clearNotifications(session.page);

      server.setOffline(false);
      const mark = server.requests.length;
      const back = await saveAndSync(session, (m) => m.includes("件を送信しました") || m.includes("Google ドライブ"), "戻したあとの知らせ");
      expect(back, `知らせ：${back}`).toMatch(/\d+件を送信しました/);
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
      await saveAndSync(session, (m) => m.includes("件を送信しました"), "最初に送った知らせ");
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
      const notLogged = await waitNewNotice(session, (m) => m.includes("Google ドライブへ送信していません"), "ログインしていない知らせ", since, 60_000);
      expect(notLogged).toBe("Google ドライブへ送信していません（1作品）。Google にログインしていません。");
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
      await saveAndSync(session, (m) => m.includes("件を送信しました"), "最初に送った知らせ");
      await clearNotifications(session.page);

      await writeFile(path.join(session.manuscriptFolder, EPISODE), `${EPISODE_TEXT}　送る前に直した。\r\n`, "utf8");
      const refused = await switchDestination(session, "GitHub");
      expect(refused, `知らせ：${refused}`).toContain("の送り先は切り替えていません。");
      expect(refused).toContain("ドライブへ未送信の変更があります（1件）");
      await clearNotifications(session.page);

      await saveAndSync(session, (m) => m.includes("件を送信しました"), "直しを送った知らせ");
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
      await saveAndSync(first, (m) => m.includes("件を送信しました"), "1台目が送った知らせ");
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
          const rows = await waitForQuickPick(second.page, "Google ドライブから追加する作品", 60_000);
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
          await pickFileInDialog(second.page, "作品フォルダーの保存先を選択", second.root);
          await waitForQuickInput(second.page, "フォルダー名");
          await answerInput(second.page, "取り寄せた作品");
          const imported = await waitNewNotice(second, (m) => m.includes("追加し"), "取り寄せの知らせ", since);
          expect.soft(imported, `知らせ：${imported}`).toContain(`「${workTitle}」を Google ドライブから追加しました（`);
          expect(imported, `知らせ：${imported}`).toContain("を Google ドライブから追加しました（");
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
          expect(sent, `知らせ：${sent}`).toMatch(/\d+件を送信しました/);
        },
        launchWith(server, { settings: { ...FILE_DIALOG_SETTINGS } })
      );

      // 1台目で［保存・同期］：受け取って、末尾に同じ1行が入る（CRLF のまま）
      const received = await saveAndSync(first, (m) => m.includes(workTitle), "1台目が受け取った知らせ");
      const configAfter = await readFile(configPath, "utf8").catch(() => "");
      expect(
        received,
        `知らせ：${received}／2台目が送ったもの：${JSON.stringify(sentBySecond())}／1台目の config.json が${configAfter === configBefore ? "変わっていない" : `変わった：${configBefore.replace(/\s+/g, " ")} → ${configAfter.replace(/\s+/g, " ")}`}`
      ).toContain("1件を受信しました");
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

/** 食い違いの件の見本。直す段落どうしの間に、触らない段落を置く（隣り合う行は「同じ所」になる） */
const LONG_LINES = ["　駅の朝。", "　切符を買った。", "　改札を抜けた。", "　汽車が来た。", "　席に座った。"];

/** 見本のうち、番号（0から）の段落だけを替えた本文（CRLF） */
function longText(changes: Record<number, string> = {}): string {
  return LONG_LINES.map((line, at) => `${changes[at] ?? line}\r\n`).join("");
}

/**
 * 2台目（別の user-data＝別の端末ID）を起こし、1台目が送った作品を「ドライブから追加」で取り寄せる。
 * `file` は取り寄せた第1話の道、`sync` は2台目の［保存・同期］
 */
async function withSecondMachine(
  server: FakeGoogleServer,
  name: string,
  first: E2ESession,
  workTitle: string,
  body: (second: E2ESession, file: string, sync: (label: string) => Promise<string>) => Promise<void>
): Promise<void> {
  const entry = manuscriptEntry(first);
  await withVsCode(
    name,
    [{ name: "999_別の作品.txt", text: "別の作品。\n" }],
    async (second) => {
      await loginWithFake(second, server);
      await clearNotifications(second.page);
      const since = Date.now();
      await runCommand(second.page, "ドライブから追加");
      await waitForQuickPick(second.page, "Google ドライブから追加する作品", 60_000);
      await pickQuickPickRow(second.page, workTitle);
      await pickFileInDialog(second.page, "作品フォルダーの保存先を選択", second.root);
      await waitForQuickInput(second.page, "フォルダー名");
      await answerInput(second.page, "取り寄せた作品");
      await waitNewNotice(second, (m) => m.includes("を Google ドライブから追加しました（"), "取り寄せの知らせ", since);
      const file = path.join(second.root, "取り寄せた作品", ...entry.split("/"));
      const sync = async (label: string): Promise<string> => {
        await clearNotifications(second.page);
        return saveAndSync(second, (m) => m.includes("取り寄せた作品") || m.includes(workTitle), label);
      };
      await body(second, file, sync);
    },
    launchWith(server)
  );
}

/** 本文がこの中身になるのを待つ（受け取りの書き戻しの途中は、一瞬ファイルが無い） */
async function waitFileText(file: string, want: string, label: string): Promise<void> {
  let last = "";
  await waitUntil(
    async () => (last = await readFile(file, "utf8").catch(() => "")) === want,
    label,
    30_000
  ).catch((error: unknown) => {
    throw new Error(`${String(error)}（いまの中身：${JSON.stringify(last)}）`);
  });
}

test("わざと2台で同じ話を直す：別の段落なら訊かずに合わさり、同じ段落なら［残す文を選ぶ］で選んだ文が両方の台に入って、もう訊かれない", async () => {
  const server = await startFake();
  const workTitle = "食い違いの作品";
  const ASK = "2台で同じ箇所を変更したファイルがあります（1件）。残す文を選んでください。";
  await withVsCode(
    "食い違い（1台目）",
    [{ name: EPISODE, text: longText() }],
    async (first) => {
      await loginAndSwitch(first, server);
      await saveAndSync(first, (m) => m.includes("件を送信しました"), "1台目が送った知らせ");
      const firstFile = path.join(first.manuscriptFolder, EPISODE);
      const syncFirst = async (label: string): Promise<string> => {
        await clearNotifications(first.page);
        return saveAndSync(first, (m) => m.includes(workTitle), label);
      };

      await withSecondMachine(server, "食い違い（2台目）", first, workTitle, async (second, secondFile, syncSecond) => {
        // 1台目は1つめの段落、2台目は最後の段落を直し、1台目 → 2台目の順に押す
        const edited = { 0: "　一台目が直した朝。", 4: "　二台目が直した席。" };
        await writeFile(firstFile, longText({ 0: edited[0] }), "utf8");
        await writeFile(secondFile, longText({ 4: edited[4] }), "utf8");
        expect(await syncFirst("1台目が1つめの段落の直しを送った知らせ")).toMatch(/\d+件を送信しました/);
        const merged = await syncSecond("2台目が別の段落の直しを合わせた知らせ");
        expect(merged, `知らせ：${merged}`).toContain("2台の直しを合わせました（1件）");
        expect(merged, "別の段落なら訊かない").not.toContain("残す文を選んでください");
        await waitFileText(secondFile, longText(edited), "2台目の第1話に両方の直しが入る");

        // 合わせた文を2台目が送り、1台目が受け取って、2台がそろう
        expect(await syncSecond("2台目が合わせた文を送った知らせ")).not.toContain("残す文を選んでください");
        const settled = await syncFirst("1台目が合わせた文を受け取った知らせ");
        expect(settled, `知らせ：${settled}`).not.toContain("残す文を選んでください");
        await waitFileText(firstFile, longText(edited), "1台目の第1話にも両方の直しが入る");
        await syncSecond("そろったことを2台目も確かめた知らせ");

        /*
          同じ段落。相手の文を選ぶ回（2台目の話が書き換わる）と、自分の文を選ぶ回（1台目の話が書き換わる）の両方を見る。
          **選んだあと、選んだ台でもう一度［保存・同期］を押す**——選んだ結果は次の［保存・同期］で
          送られる（知らせの文のとおり）。押さずに1台目で押すと、1台目でも訊かれる
        */
        const rounds = [
          { first: "一台目は走って抜けた。", second: "二台目は歩いて抜けた。", keep: "first" },
          { first: "一台目は立ち止まった。", second: "二台目は振り返った。", keep: "second" },
        ] as const;
        let base = LONG_LINES[2];
        for (const round of rounds) {
          const kept = longText({ ...edited, 2: `　${round[round.keep]}` });
          await writeFile(firstFile, longText({ ...edited, 2: `　${round.first}` }), "utf8");
          await writeFile(secondFile, longText({ ...edited, 2: `　${round.second}` }), "utf8");
          expect(await syncFirst("1台目が同じ段落の直しを送った知らせ")).toMatch(/\d+件を送信しました/);
          const asked = await syncSecond("2台目で食い違いの知らせが出る");
          expect(asked, `知らせ：${asked}`).toContain(ASK);
          // 選ぶまでは、2台目の話を書き換えない
          expect(await readFile(secondFile, "utf8")).toBe(longText({ ...edited, 2: `　${round.second}` }));

          const since = Date.now();
          await pressNoticeButton(second.page, "残す文を選ぶ");
          await waitForQuickInput(second.page, `${EPISODE}：2台で同じ箇所を変更しています（1／1）`);
          expect(await quickPickPlaceholder(second.page), "元の文が添えてある").toBe(`元の文：${base}`);
          const shown = await quickPickWidgetText(second.page);
          expect(shown, "台ごとの文が並ぶ").toContain(round.first);
          expect(shown, "台ごとの文が並ぶ").toContain(round.second);
          // 台の名前はどちらも同じ機械の名前になりうるので、文で行を選ぶ
          await pickQuickPickRow(second.page, round[round.keep]);
          await waitNewNotice(second, (m) => m.includes("で選んだ文を残しました。"), "選んだ文を残した知らせ", since, 30_000);
          await waitFileText(secondFile, kept, "選んだ文が2台目の話に入る");

          expect(await syncSecond("2台目が選んだ結果を送った知らせ"), "選んだ台で、もう訊かない").not.toContain("残す文を選んでください");
          expect(await syncFirst("1台目に選んだ結果が届いた知らせ"), "もう1台でも訊かない").not.toContain("残す文を選んでください");
          await waitFileText(firstFile, kept, "選んだ文が1台目の話にも入る");
          expect(await syncSecond("そろったあとの2台目の知らせ"), "そろったあとも訊かない").not.toContain("残す文を選んでください");
          expect(await readFile(secondFile, "utf8")).toBe(kept);
          base = `　${round[round.keep]}`;
        }
      });
      assertStayedLocal(server);
    },
    launchWith(server, { workTitle })
  );
}, 900_000);

/*
  開き直した VS Code にも作り物の宛先が渡っていること（`restartVsCode` が環境を引き継ぐ）が前提。
  渡っていないと本物の Google へ向くので、起こし直したあとに作り物が要求を受けたことも見る。
  鍵は VS Code の SecretStorage に残る。「ログインしていません」で落ちたら、鍵が開き直しを越えていない
*/
test("開いたときの受け取り：もう1台が送ったあとに VS Code を開き直すと受け取り、保存していない字があるときは受け取らずに知らせて、打った字も残る", async () => {
  const server = await startFake();
  const workTitle = "開き直しの作品";
  const added = "　二台目で書き足した。\r\n";
  const addedAgain = "　二台目でさらに書き足した。\r\n";
  const TYPED = "打ちかけ";
  await withVsCode(
    "開いたときの受け取り（1台目）",
    [{ name: EPISODE, text: EPISODE_TEXT }],
    async (first) => {
      await loginAndSwitch(first, server);
      await saveAndSync(first, (m) => m.includes("件を送信しました"), "1台目が送った知らせ");
      const firstFile = path.join(first.manuscriptFolder, EPISODE);
      /** 1台目を開き直し、起動の受け取りの知らせを返す */
      const reopen = async (label: string): Promise<string> => {
        const mark = server.requests.length;
        const since = Date.now();
        await restartVsCode(first);
        const text = await waitNewNotice(
          first,
          (m) => /件を受信しました|受信できませんでした|受信できなかった|同期していません|受信していません/.test(m),
          label,
          since
        ).catch(async (error: unknown) => {
          throw new Error(`${String(error)}（作り物の要求：${JSON.stringify(server.requests.slice(mark))}／タブ：${JSON.stringify(await readTabState(first.page))}）`);
        });
        return text;
      };

      await withSecondMachine(server, "開いたときの受け取り（2台目）", first, workTitle, async (_second, secondFile, syncSecond) => {
        await writeFile(secondFile, `${EPISODE_TEXT}${added}`, "utf8");
        expect(await syncSecond("2台目が書き足しを送った知らせ")).toMatch(/\d+件を送信しました/);

        // 何も押さずに、開き直しただけで届く
        const mark = server.requests.length;
        const received = await reopen("開き直した1台目が受け取った知らせ");
        expect(received, `知らせ：${received}`).toContain(`「${workTitle}」：1件を受信しました。`);
        expect(server.countSince(mark), "開き直したあとも、作り物の Google へ向いている").toBeGreaterThan(0);
        expect(server.countSince(mark, "upload") + server.countSince(mark, "update"), "開いたときは受け取るだけ").toBe(0);
        await waitFileText(firstFile, `${EPISODE_TEXT}${added}`, "1台目の第1話に、2台目の書き足しが入る");

        // 話を開いたまま、打たずに閉じて開き直しても受け取り、開いている原稿にも出る（復元したタブを未保存と数えない）
        const opened = "　開いたままの間に書き足した。\r\n";
        await openEpisode(first.page, EPISODE, "切符を買った");
        await writeFile(secondFile, `${EPISODE_TEXT}${added}${opened}`, "utf8");
        expect(await syncSecond("話を開いている間に、2台目が送った知らせ")).toMatch(/\d+件を送信しました/);
        expect(await reopen("話を開いたまま開き直した1台目の知らせ")).toContain(`「${workTitle}」：1件を受信しました。`);
        await waitFileText(firstFile, `${EPISODE_TEXT}${added}${opened}`, "話を開いたままでも、書き足しが入る");
        const frame = await frontFrameShowing(first.page, "開いたままの間に書き足した", "受け取った文が、開いている原稿に出る", 30_000);
        expect(await tabIsDirty(first.page, EPISODE), "受け取っただけでは未保存にならない").toBe(false);

        // 1台目に保存していない字がある間に、2台目がもう一度送る
        await placeCaretAfter(frame, "切符を買った。");
        await first.page.keyboard.insertText(TYPED);
        await waitUntil(async () => tabIsDirty(first.page, EPISODE), "打った字で、タブに未保存の印が付く", 15_000);
        await writeFile(secondFile, `${EPISODE_TEXT}${added}${opened}${addedAgain}`, "utf8");
        expect(await syncSecond("2台目がもう一度送った知らせ")).toMatch(/\d+件を送信しました/);

        const refused = await reopen("未保存のまま開き直した1台目の知らせ");
        expect(refused, `知らせ：${refused}／タブ：${JSON.stringify(await readTabState(first.page))}`).toContain(
          `「${workTitle}」は保存していないファイルがあるため、Google ドライブと同期していません。`
        );
        await holdsFor(async () => (await readFile(firstFile, "utf8").catch(() => "")) === `${EPISODE_TEXT}${added}${opened}`, "未保存の字がある話のファイルは書き換えない", 3_000);
        // 打った字は、開き直しのあとも未保存のまま残っている
        await frontFrameShowing(first.page, `切符を買った。${TYPED}`, "開き直したあとも、打ちかけの字が原稿に出る", 30_000);
        expect(await tabIsDirty(first.page, EPISODE), "未保存のまま").toBe(true);
      });
      assertStayedLocal(server);
    },
    // 未保存の字の控えは、開発用の起動では作られない
    launchWith(server, { workTitle, installed: true })
  );
}, 900_000);

const COPY_TITLE = "複製した作品";
const REGISTER_COPY_KEY = "ctrl+alt+shift+b";
const REGISTER_COPY_PRESS = "Control+Alt+Shift+KeyB";

test("Google ドライブへ送っている作品のフォルダーを複製して登録し、複製のほうも切り替えようとすると、作品の番号が重なっていると断って切り替わらない", async () => {
  const server = await startFake();
  const registerCopy: Record<string, unknown> = { key: REGISTER_COPY_KEY, command: "novelai.addWork", args: { folderPath: "", title: COPY_TITLE } };
  const options = launchWith(server, {
    keybindings: [registerCopy],
    prepareWork: async ({ workFolder }) => {
      registerCopy.args = { folderPath: path.join(path.dirname(workFolder), COPY_TITLE), title: COPY_TITLE };
    },
  });
  await withVsCode(
    "複製した作品は切り替えない",
    [{ name: EPISODE, text: EPISODE_TEXT }],
    async (session) => {
      const { page } = session;
      await loginAndSwitch(session, server);
      await saveAndSync(session, (m) => m.includes("件を送信しました"), "最初に送った知らせ");
      await clearNotifications(page);

      // 番号が付いたあとで複製する（エクスプローラーでフォルダーを写したのと同じ。番号も写る）
      const copyFolder = path.join(path.dirname(session.workFolder), COPY_TITLE);
      await cp(session.workFolder, copyFolder, { recursive: true });
      const uidOf = async (folder: string): Promise<unknown> =>
        (JSON.parse(await readFile(path.join(folder, ".aiwriter", "config.json"), "utf8")) as { workUid?: unknown }).workUid;
      expect(await uidOf(session.workFolder), "切り替えで番号が付いている").toBeTruthy();
      expect(await uidOf(copyFolder)).toBe(await uidOf(session.workFolder));
      const since = Date.now();
      await pressWorkbenchKey(page, REGISTER_COPY_PRESS);
      await waitNewNotice(session, (m) => m.includes(`「${COPY_TITLE}」を登録しました`), "複製を登録した知らせ", since, 60_000);
      await clearNotifications(page);

      const before = driveFileNames(server).sort();
      // 登録した作品が選ばれているので、作品は訊かれない。git の様子を読ませるのも複製の側
      const refused = await switchDestination(session, "Google ドライブ", path.join(copyFolder, path.basename(session.manuscriptFolder), EPISODE));
      expect(refused, `知らせ：${refused}`).toContain(`「${COPY_TITLE}」の送り先は切り替えていません。`);
      expect(refused).toContain(`「${E2E_WORK_TITLE}」と作品の番号が重複しています`);
      expect(driveFileNames(server).sort(), "ドライブの写しは変わらない").toEqual(before);
      await clearNotifications(page);
      // もう一度開くと、いまの送り先は GitHub のまま
      await runCommand(page, "送り先の切り替え");
      await waitForQuickInput(page, `「${COPY_TITLE}」の送り先（いま：GitHub）`);
      await page.keyboard.press("Escape");
      assertStayedLocal(server);
    },
    options
  );
}, 400_000);
