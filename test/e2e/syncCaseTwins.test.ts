/**
 * 大文字と小文字（Mac では濁点の書き方も）だけが違う名前の話が GitHub に2つ並び、片方が消えて届いたときの
 * ［保存・同期］（画面の自動テスト、設計書5.5.18・6.113。受付 T0113）。
 *
 * Windows・Mac では2つの名前が同じ1つのファイルを指す。1.39.1 までは、残るはずの話もフォルダーから消え、
 * 次の同期が「消した」と記録して GitHub からも消していた。見張ること：
 * 1. 片方が消えて届いても、残るほうの話がフォルダーに残り、文も変わらない
 * 2. そのあと別の話を直して同期しても、GitHub（送り先）に残るほうの話がある
 * 3. 2つの文が違って決められないときは、文を消さずに止まり、わけと抜け方の知らせが出る
 *
 * 4. 手元に片方だけある所へもう片方の名前が届いたときは、手元の文を上書きせずに止まり、このパソコンの話の名前を
 *    変えると両方残る
 *
 * 単体テスト（`syncCaseTwinsRealGit`）は vscode が代役なので、ここは本物の VS Code・本物の git で見る。
 * **GitHub は呼ばない。** 送り先は同じ一時フォルダーの中の裸の置き場、「もう1台」はその写し。もう1台の記録は
 * ディスクを通さずに作る（同じディスクには2つの名前を置けない）。名前の大小を分けるディスク（Linux など）では飛ばす
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { appendFile, readdir, readFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { addLocalRemote, git, gitWhileRunning, initRepoWithFirstCommit } from "./support/gitFixture";
import { openEpisode } from "./support/manuscriptFrame";
import { describeNotices } from "./support/noticeRecord";
import { runCommand } from "./support/quickInput";
import { withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { clearNotifications, dialogText, notificationTexts, pressDialogButton } from "./support/workbenchDom";

const EPISODE = "001_はじまり.txt";
/**
 * ほかの話を4話置く。話が少ない作品では、1話消えただけで「まとめて無くなった」の確かめの窓が出て止まり、
 * 訊かれずに GitHub から消える形を見張れない（2027-01-02 の確かめ：2話の作品では窓が出て、4話では出ずに消えた）
 */
const EPISODES = [
  { name: EPISODE, text: "　一話の本文。\n" },
  ...["二", "三", "四"].map((count, at) => ({ name: `00${at + 2}_つづき.txt`, text: `　${count}話の本文。\n` })),
];
const TEXT = "　番外の本文。\n";
const OTHER_TEXT = "　もう片方の番外の本文。\n";

/** この2つの名前が、この機械のディスクでは1つのファイルになるか（OS の名前では決めない） */
function sameOnDisk(one: string, other: string): boolean {
  const dir = mkdtempSync(path.join(tmpdir(), "novelai-e2e-names-"));
  writeFileSync(path.join(dir, one), "");
  const same = existsSync(path.join(dir, other));
  rmSync(dir, { recursive: true });
  return same;
}

const PAIRS: Array<[string, string, string]> = [
  ["大文字と小文字", "番外A.txt", "番外a.txt"],
  ["濁点の書き方", "番外が.txt".normalize("NFD"), "番外が.txt".normalize("NFC")],
];

const rootOf = (session: E2ESession) => path.dirname(path.dirname(session.workFolder));
const remoteIn = (root: string) => path.join(root, "送り先.git");
const otherIn = (root: string) => path.join(root, "もう1台");

/** もう1台が、ディスクを通さずに記録して送る。`undefined` は消す */
async function sendFromOther(root: string, files: Record<string, string | undefined>): Promise<void> {
  const other = otherIn(root);
  await git(other, ["fetch", "--quiet"]);
  await git(other, ["reset", "--quiet", "--soft", "origin/main"]);
  await git(other, ["read-tree", "origin/main"]);
  for (const [name, body] of Object.entries(files)) {
    const id =
      body === undefined
        ? "0".repeat(40)
        : execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: other, input: body, encoding: "utf8", windowsHide: true }).trim();
    // 名前は標準入力で渡す（引数だと、Mac の git が濁点の書き方をそろえる）
    execFileSync("git", ["update-index", "-z", "--index-info"], {
      cwd: other,
      input: `${body === undefined ? "0" : "100644"} ${id}\t本文/${name}\0`,
      windowsHide: true,
    });
  }
  await git(other, ["commit", "--quiet", "-m", "もう1台の記録"]);
  await git(other, ["push", "--quiet", "origin", "HEAD:main"]);
}

const namesAt = async (root: string): Promise<string[]> =>
  (await git(remoteIn(root), ["ls-tree", "-r", "-z", "--name-only", "main"])).split("\0").filter((name) => name.includes("番外"));

/** 送り先にある話の中身の番号。名前は一覧から探す（引数で渡すと、Mac の git が濁点の書き方をそろえる） */
async function blobAt(root: string, name: string): Promise<string | undefined> {
  const rows = (await git(remoteIn(root), ["ls-tree", "-r", "-z", "main"])).split("\0");
  return rows.find((row) => row.endsWith(`\t本文/${name}`))?.split(/[ \t]/)[2];
}

const launchWith = (files: Record<string, string>): LaunchOptions => ({
  // 裏の送受信が先に動くと、押して起きたことかが分からない
  settings: { "novelai.git.autoResend": false, "novelai.git.autoFetch": false },
  prepareWork: async ({ workFolder }) => {
    const root = path.dirname(path.dirname(workFolder));
    await initRepoWithFirstCommit(workFolder);
    await addLocalRemote(workFolder, remoteIn(root));
    await git(root, ["clone", "--quiet", "-c", "core.autocrlf=false", remoteIn(root), otherIn(root)]);
    await git(otherIn(root), ["config", "user.name", "もう1台"]);
    await git(otherIn(root), ["config", "user.email", "e2e-other@example.invalid"]);
    await sendFromOther(root, files);
    await git(workFolder, ["pull", "--quiet", "--ff-only"]);
  },
});

/** 登録の印を記録して送り、手元と送り先をそろえる */
async function settle(session: E2ESession): Promise<void> {
  const { page, workFolder } = session;
  await waitUntil(() => existsSync(path.join(workFolder, ".aiwriter", "config.json")), "作品の登録の印ができる", 30_000);
  await page.waitForTimeout(2_500);
  // 2つ並んだ話には触らない（`add -A` だと、片方の名前の文を書き換えうる）
  await gitWhileRunning(workFolder, ["add", "--", ".aiwriter"]);
  await gitWhileRunning(workFolder, ["commit", "--quiet", "--allow-empty", "-m", "登録の印"]);
  await gitWhileRunning(workFolder, ["push", "--quiet"]);
  await clearNotifications(page);
}

/** ［保存・同期］を押し、終わりの知らせの文を返す */
async function saveAndSync(session: E2ESession): Promise<string> {
  const { page } = session;
  await runCommand(page, "保存・同期");
  await waitUntil(async () => ((await dialogText(page)) ?? "").includes("か所を同期します"), "確認の窓が出る", 60_000).catch(
    async (error: unknown) => {
      throw new Error(`${String(error)}（${await describeNotices(session)}）`);
    }
  );
  await pressDialogButton(page, "同期する");
  let said = "";
  await waitUntil(
    async () => {
      // 終わらなかったときは、右下でなく真ん中の窓に出る
      const buttons = await page.locator(".monaco-dialog-box .monaco-button").allInnerTexts();
      said = [...(await notificationTexts(page)), (await dialogText(page)) ?? "", ...buttons].join("\n");
      return /済ませました|完了しました|最後まで通りませんでした|完了しませんでした/.test(said);
    },
    "同期の終わりの知らせが出る",
    90_000
  ).catch(async (error: unknown) => {
    throw new Error(`${String(error)}（${await describeNotices(session)}）`);
  });
  if ((await dialogText(page)) !== undefined) {
    await page.keyboard.press("Escape");
    await waitUntil(async () => (await dialogText(page)) === undefined, "終わりの窓が閉じる", 10_000);
  }
  await clearNotifications(page);
  return said;
}

for (const [label, gone, left] of PAIRS) {
  test.skipIf(!sameOnDisk(gone, left))(
    `${label}だけが違う名前の話の片方が消えて届いても、残るほうの話はフォルダーにも GitHub にも残る`,
    async () => {
      await withVsCode(
        `名前の${label}だけが違う話の同期`,
        EPISODES,
        async (session) => {
          const { page, manuscriptFolder } = session;
          const root = rootOf(session);
          await settle(session);
          const onDisk = (await readdir(manuscriptFolder)).filter((name) => name.includes("番外"));
          expect(onDisk, "このディスクでは、2つの名前が1つのファイル").toHaveLength(1);
          await openEpisode(page, onDisk[0], "番外の本文");

          await sendFromOther(root, { [gone]: undefined });
          const first = await saveAndSync(session);
          expect(first).not.toMatch(/最後まで通りませんでした|完了しませんでした/);
          expect(existsSync(path.join(manuscriptFolder, left)), "残るほうの話がフォルダーにある").toBe(true);
          expect(await readFile(path.join(manuscriptFolder, left), "utf8")).toBe(TEXT);

          // 前は、ここで「消した」と記録して送っていた
          await appendFile(path.join(manuscriptFolder, EPISODE), "　足した一行。\n", "utf8");
          await saveAndSync(session);
          expect(await git(remoteIn(root), ["-c", "core.quotepath=false", "show", `main:本文/${EPISODE}`])).toContain("足した一行");
          expect(await namesAt(root)).toEqual([`本文/${left}`]);
          expect(await readFile(path.join(manuscriptFolder, left), "utf8")).toBe(TEXT);
        },
        launchWith({ [gone]: TEXT, [left]: TEXT })
      );
    },
    300_000
  );
}

test.skipIf(!sameOnDisk("番外A.txt", "番外a.txt"))(
  "大文字と小文字だけが違う2つの話の文が違うときは、文を消さずに止まり、わけと抜け方の知らせが出る",
  async () => {
    await withVsCode(
      "文の違う2つの話の同期",
      EPISODES,
      async (session) => {
        const { manuscriptFolder } = session;
        const root = rootOf(session);
        await settle(session);
        const [onDisk] = (await readdir(manuscriptFolder)).filter((name) => name.includes("番外"));
        const before = await readFile(path.join(manuscriptFolder, onDisk), "utf8");
        await sendFromOther(root, { "番外A.txt": undefined });
        const said = await saveAndSync(session);
        expect(said).toContain("番外A.txt");
        expect(said).toContain("番外a.txt");
        expect(said).toContain("まったく別の名前");
        expect(await readFile(path.join(manuscriptFolder, onDisk), "utf8")).toBe(before);
        expect(await namesAt(root)).toEqual(["本文/番外a.txt"]);
      },
      launchWith({ "番外A.txt": TEXT, "番外a.txt": OTHER_TEXT })
    );
  },
  300_000
);

for (const [label, mine, arriving] of PAIRS) {
  test.skipIf(!sameOnDisk(mine, arriving))(
    `手元の話と${label}だけが違う名前の話が届いたときは、手元の文を上書きせずに止まり、名前を変えると両方残る`,
    async () => {
      await withVsCode(
        `${label}だけが違う名前が届く同期`,
        EPISODES,
        async (session) => {
          const { manuscriptFolder } = session;
          const root = rootOf(session);
          await settle(session);
          await sendFromOther(root, { [arriving]: OTHER_TEXT });
          for (let press = 1; press <= 2; press += 1) {
            // 2回目は、2台の記録が分かれた形にする。選んでも進まないので、選ぶボタンは出ない
            if (press === 2) await appendFile(path.join(manuscriptFolder, EPISODES[1].name), "　手元で足した行。\n", "utf8");
            const said = await saveAndSync(session);
            expect(said).toContain("まったく別の名前");
            expect(said).toContain("作品フォルダを開く");
            expect(said).toContain("両方とも残ります");
            expect(said).not.toContain("どちらを残すか選ぶ");
            expect(await readFile(path.join(manuscriptFolder, mine), "utf8")).toBe(TEXT);
            expect(await git(remoteIn(root), ["cat-file", "blob", (await blobAt(root, mine)) ?? ""])).toBe(TEXT);
          }
          await rename(path.join(manuscriptFolder, mine), path.join(manuscriptFolder, "番外手元.txt"));
          expect(await saveAndSync(session)).not.toMatch(/最後まで通りませんでした|完了しませんでした/);
          expect(await readFile(path.join(manuscriptFolder, "番外手元.txt"), "utf8")).toBe(TEXT);
          expect(await readFile(path.join(manuscriptFolder, arriving), "utf8")).toBe(OTHER_TEXT);
          expect((await namesAt(root)).sort()).toEqual([`本文/${arriving}`, "本文/番外手元.txt"].sort());
        },
        launchWith({ [mine]: TEXT })
      );
    },
    300_000
  );
}
