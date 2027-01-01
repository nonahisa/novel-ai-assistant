/**
 * ヘルパーが note の画面から写した記事のバックアップを、手元の原稿へ取り込む（画面の自動テスト、設計書6.121・6.113。
 * 作者の決め 2026-12-13「案A′」）。
 *
 * 見張ること：
 * 1. 封筒（`novelai-note-backup`）をクリップボードへ置いて合図（`vscode://…/import-note`）を届けると、置き場を1度だけ訊き、
 *    ［「note_sample_writer」の新規作成］で作品ができて作品一覧に並び、`記事/2026-11-28_第1話 春の雨.md` に記事が入る
 * 2. 同じ封筒をもう一度届けても、訊かれず、記事のファイルは1バイトも変わらない
 * 3. 手元で書き直した記事に同じ封筒が届くと、違いの画面と選ぶ窓が出る。先頭は「手元のまま」。閉じれば手元のまま
 * 4. 「届いた本文へ置換」を選ぶと届いた本文に戻り、書き直した文が控え（`.novelai-recovery`）に残る。違いの画面は閉じる
 * 5. 記事の一覧の封筒では、まだ手元に無い記事の数を言う
 * 6. 手元で書いた、番号の無い同じ題の記事があるところへ別の番号の記事が届くと、「この記事ですか？」と訊き、
 *    ［この記事と結ぶ］で番号だけが入る。中身が違うので続けて違いの窓が出て、閉じれば本文は手元のまま
 *
 * **目で見るための写真**：環境変数 `NOVELAI_LOOK=1` を付けて流すと、`NOVELAI_LOOK_DIR`（必ず指定する。既定は古い日付の
 * フォルダー）へ3枚残す：違いの画面と選ぶ窓（窓が差分の頭を隠していないか）・「この記事ですか？」の窓・
 * メニューの［note記事取込］の場所。付けなければ写真は撮らず、見張ることは同じ。
 *
 * **ヘルパーは本物を使わない。** 封筒は、投稿ヘルパーのリポジトリから写した見本
 * （`test/unit/support/noteBackupSamples.ts` に写し元を書いた）。合図はテスト用の VS Code の主プロセスへ `open-url` として
 * 渡す（`postingKitPendingRestart.test.ts` と同じ。**OS には開かせない**——作者の VS Code へ届いてしまう）。
 * AI は呼ばない。クリップボードは前の中身へ戻す。
 *
 * **本物の note へは行かない。** 見本の画像と扉絵は note の画像の置き場を指していて、そのまま渡すと本物を読みに行く。
 * 画像は在りえないサイトのアドレスに替え、扉絵は外して渡す（`offline`）。製品は note の置き場のほかへは問い合わせないので、
 * 画像はアドレスのまま入る。画像と扉絵の保存は単体テスト（`importNoteBackup.test.ts`）が見る
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import { expect, test } from "vitest";
import { NOTE_IMPORT_URI_PATH } from "../../src/core/readerStatsHelperLink";
import { EXTENSION_URI_AUTHORITY } from "../../src/core/setupRequest";
import { noteBackupSample, noteBackupVariant } from "../unit/support/noteBackupSamples";
import { NOTE_EXPORT_NAME, noteExportZip, type SampleArticle } from "../unit/support/noteExportSample";
import { readFileWhenPresent, readJsonWhenPresent } from "./support/fileSettle";
import { HELPER_LINK_LAUNCH, keepClipboard, writeClipboard } from "./support/helperRankingFixture";
import { lookEnabled, setPane, setRow, shootNow, shootPage } from "./look/lookSupport";
import { hasMenuRow, pressMenuRow, revealMenuRow } from "./support/menuRows";
import { closeWorkFromMenu } from "./support/selectedWork";
import { describeNotices, waitForNotice } from "./support/noticeRecord";
import { showSidebar, SIDEBAR_LAUNCH, treeRowLabels } from "./support/sidebar";
import { E2E_WORK_TITLE, withVsCode, type E2ESession, type LaunchOptions } from "./support/vscodeApp";
import { holdsFor, waitUntil } from "./support/wait";
import { acceptQuickPick, closeQuickPick, pickQuickPickRow, quickPickTitle, readTabState, toggleQuickPickRow, waitForQuickPick } from "./support/workbenchDom";

const NOTE_URI = `vscode://${EXTENSION_URI_AUTHORITY}${NOTE_IMPORT_URI_PATH}`;
const NOTE_WORK = "note_sample_writer";
const ARTICLE_TITLE = "第1話 春の雨";
const PLACE_TITLE = "note の記事の保存先";
const SAME_ARTICLE_TITLE = "同じ題の記事が手元にあります。この記事ですか？";
const DIFFERENCE_TITLE = `「${ARTICLE_TITLE}」は、手元と内容が違います`;
/** 違いの画面のタブの名前の頭（`features/importNoteBackup.ts` の askDifference） */
const DIFFERENCE_TAB = `${ARTICLE_TITLE}：手元`;

const LAUNCH: LaunchOptions = {
  settings: { ...SIDEBAR_LAUNCH.settings, ...HELPER_LINK_LAUNCH.settings },
  keybindings: [...HELPER_LINK_LAUNCH.keybindings, ...SIDEBAR_LAUNCH.keybindings],
};

const IMAGE_ADDRESS = "https://images.invalid/sample_a.png";

/** 本物の note を読みに行かない封筒 */
function offline(change: Record<string, unknown> = {}): string {
  return noteBackupVariant("article", { cover: undefined, images: [{ ref: "1", url: IMAGE_ADDRESS }], ...change });
}

function noteWorkOf(session: E2ESession): string {
  return path.join(path.dirname(session.workFolder), NOTE_WORK);
}

function articleOf(session: E2ESession): string {
  return path.join(noteWorkOf(session), "記事", `2026-11-28_${ARTICLE_TITLE}.md`);
}

/** 封筒をクリップボードへ置いて、合図を届ける。届けた時刻を返す（それより後の知らせだけを見る） */
async function handOver(session: E2ESession, envelope: string): Promise<number> {
  await writeClipboard(session, envelope);
  const sent = Date.now();
  await session.app.evaluate(({ app }, url) => {
    // VS Code の受け手は `open-url` の event.preventDefault() を呼ぶ
    app.emit("open-url", { preventDefault: () => undefined }, url);
  }, NOTE_URI);
  return sent;
}

async function differenceTabOpen(page: Page): Promise<boolean> {
  return (await readTabState(page)).some((group) => group.tabs.some((tab) => tab.name.includes(DIFFERENCE_TAB)));
}

/** 記事のフォルダーにある原稿（書き込み途中の一時ファイルと控えは数えない） */
async function manuscriptsIn(folder: string): Promise<string[]> {
  const names = await readdir(folder).catch(() => [] as string[]);
  return names.filter((name) => name.endsWith(".md") && !name.includes(".novelai-"));
}

test("note の記事のバックアップが届くと、置き場を1度だけ訊いて記事が入り、同じものは重ならず、書き直した記事は選ぶまで変わらない", async () => {
  await withVsCode(
    "noteの記事の取り込み",
    [{ name: "第1話_はじまり.txt", text: "　朝の駅は静かだった。\n" }],
    async (session) => {
      const { page } = session;
      await keepClipboard(session, async () => {
        const article = offline();

        /* ── 1. はじめての記事：置き場を訊いて作る ── */
        const first = await handOver(session, article);
        const places = await waitForQuickPick(page, PLACE_TITLE, 60_000).catch(async (error: unknown) => {
          throw new Error(`${String(error)}（${await describeNotices(session, first)}）`);
        });
        expect(places.map((row) => row.label).join("／")).toContain(`「${NOTE_WORK}」の新規作成`);
        await pickQuickPickRow(page, `「${NOTE_WORK}」の新規作成`);
        await waitForNotice(session, (message) => message.includes("へ取り込みました"), "記事を取り込んだと知らせる", {
          since: first,
          timeoutMs: 30_000,
        });
        const placed = await readFileWhenPresent(articleOf(session), 10_000);
        expect(placed.startsWith(`# ${ARTICLE_TITLE}\n\n## 雨の朝\n`), placed.slice(0, 200)).toBe(true);
        expect(placed).toContain(`![](${IMAGE_ADDRESS})`);
        const ledger = await readJsonWhenPresent<{ posts?: Array<Record<string, unknown>> }>(
          path.join(noteWorkOf(session), "設定", "投稿状態.json"),
          10_000
        );
        expect(ledger.posts?.[0], JSON.stringify(ledger)).toMatchObject({ site: "note", siteEpisodeId: "n1a2b3c4d5e6f" });
        // 作品一覧に、小説の作品と並ぶ
        await showSidebar(page, E2E_WORK_TITLE);
        await waitUntil(
          async () => (await treeRowLabels(page)).some((label) => label.startsWith(NOTE_WORK)),
          `作品一覧に「${NOTE_WORK}」の行が出る`,
          30_000
        ).catch(async (error: unknown) => {
          throw new Error(`${String(error)}（行：${JSON.stringify(await treeRowLabels(page))}）`);
        });

        /* ── 2. 同じ封筒の2度目：訊かれず、変わらない ── */
        const second = await handOver(session, article);
        await waitForNotice(session, (message) => message.includes("取り込み済みで、内容も同じでした"), "取り込み済みと知らせる", {
          since: second,
          timeoutMs: 30_000,
        });
        expect(await quickPickTitle(page), "同じ封筒なのに、窓が出ました").toBeUndefined();
        expect(await readFile(articleOf(session), "utf8")).toBe(placed);
        expect(await manuscriptsIn(path.dirname(articleOf(session)))).toHaveLength(1);

        /* ── 3. 手元で書き直した記事：違いを見せる。閉じたら手元のまま ── */
        const rewritten = `${placed}\n手元で書き足した一文。\n`;
        await writeFile(articleOf(session), rewritten, "utf8");
        const third = await handOver(session, article);
        const choices = await waitForQuickPick(page, DIFFERENCE_TITLE, 30_000).catch(async (error: unknown) => {
          throw new Error(`${String(error)}（${await describeNotices(session, third)}）`);
        });
        expect(choices.map((row) => row.label)).toEqual(["手元のまま", "別のファイルで追加", "届いた本文へ置換"]);
        await waitUntil(() => differenceTabOpen(page), "違いの画面のタブが出る", 10_000).catch(async (error: unknown) => {
          throw new Error(`${String(error)}（タブ：${JSON.stringify(await readTabState(page))}）`);
        });
        if (lookEnabled) {
          // 差分の色が付くまで待ってから、窓に触らずに撮る（触ると選ぶ窓が閉じうる）
          await page.waitForTimeout(1_500);
          await shootNow(page, "note記事取込-1-違いの画面と選ぶ窓");
        }
        await closeQuickPick(page);
        await holdsFor(async () => (await readFile(articleOf(session), "utf8")) === rewritten, "窓を閉じただけでは、手元の記事が変わらない", 3_000);
        await waitUntil(async () => !(await differenceTabOpen(page)), "違いの画面のタブが閉じる", 10_000);

        /* ── 4. 置き換えを選ぶ：届いた本文になり、書き直した文は控えに残る ── */
        const fourth = await handOver(session, article);
        await waitForQuickPick(page, DIFFERENCE_TITLE, 30_000);
        await pickQuickPickRow(page, "届いた本文へ置換");
        await waitForNotice(session, (message) => message.includes("届いた本文に置き換えました"), "置き換えたと知らせる", {
          since: fourth,
          timeoutMs: 30_000,
        });
        expect(await readFileWhenPresent(articleOf(session), 10_000)).toBe(placed);
        const recovery = path.join(path.dirname(articleOf(session)), ".novelai-recovery");
        const kept = await Promise.all((await readdir(recovery)).map((name) => readFile(path.join(recovery, name), "utf8")));
        expect(kept.some((text) => text === rewritten), `控え：${JSON.stringify(kept.map((text) => text.slice(-40)))}`).toBe(true);
        await waitUntil(async () => !(await differenceTabOpen(page)), "選んだあと、違いの画面のタブが閉じる", 10_000);

        /* ── 5. 記事の一覧：まだ手元に無い記事の数を言う ── */
        const fifth = await handOver(session, noteBackupSample("list"));
        const notice = await waitForNotice(session, (message) => message.includes("記事の一覧"), "記事の一覧を控えたと知らせる", {
          since: fifth,
          timeoutMs: 30_000,
        });
        expect(notice).toContain("まだ手元にない記事が1件あります");

        /* ── 6. 手元で書いた同じ題の記事：訊いてから結ぶ。本文は変えない ── */
        const draft = path.join(path.dirname(articleOf(session)), "2026-12-05.md");
        const draftText = `# ${ARTICLE_TITLE}\n\n手元で先に書いた、まだ番号の付いていない記事。\n`;
        await writeFile(draft, draftText, "utf8");
        const sixth = await handOver(session, offline({ id: "n2b3c4d5e6f7a" }));
        const same = await waitForQuickPick(page, SAME_ARTICLE_TITLE, 30_000).catch(async (error: unknown) => {
          throw new Error(`${String(error)}（${await describeNotices(session, sixth)}）`);
        });
        expect(same.map((row) => row.label)).toEqual(["この記事と結ぶ", "別の記事として追加", "取り込まずに終わる"]);
        if (lookEnabled) await shootNow(page, "note記事取込-2-この記事ですか");
        await pickQuickPickRow(page, "この記事と結ぶ");
        await waitForQuickPick(page, DIFFERENCE_TITLE, 30_000);
        await closeQuickPick(page);
        await waitForNotice(session, (message) => message.includes("と関連付けました。本文は手元のままです。"), "結んだと知らせる", {
          since: sixth,
          timeoutMs: 30_000,
        });
        expect(await readFile(draft, "utf8")).toBe(draftText);
        const bound = await readJsonWhenPresent<{ posts?: Array<Record<string, unknown>> }>(
          path.join(noteWorkOf(session), "設定", "投稿状態.json"),
          10_000
        );
        expect(bound.posts, JSON.stringify(bound)).toContainEqual(
          expect.objectContaining({ episodePath: "記事/2026-12-05.md", site: "note", siteEpisodeId: "n2b3c4d5e6f7a" })
        );
        expect(await manuscriptsIn(path.dirname(draft))).toHaveLength(2);

        /* ── 写真だけ：メニューの場所（作品を選んでいる間は並ばないので、閉じてから開く） ── */
        if (lookEnabled) {
          await showSidebar(page, E2E_WORK_TITLE);
          await setPane(page, "作品一覧", false);
          await setPane(page, "AIに相談", false);
          await closeWorkFromMenu(page);
          await setRow(page, "作品管理", true);
          await setRow(page, "既存原稿登録", true);
          await revealMenuRow(page, "detail", "note記事取込");
          expect(await hasMenuRow(page, "detail", "note記事取込")).toBe(true);
          await shootPage(page, "note記事取込-3-メニューの場所");
        }
      });
    },
    LAUNCH
  );
}, 300_000);

/**
 * note 本家のエクスポート（ZIP）の取り込み（D0180・D0188・D0189）。ダウンロードフォルダーは、設定
 * `novelai.ownWorks.downloadFolder` で使い捨てのフォルダーへ向ける（**作者のダウンロードフォルダーは見ない**）。
 *
 * 1. メニューの［note記事取込］から ZIP を選ぶと、公開の記事だけに印が付いた一覧が出て、決めると記事と画像が入る
 * 2. 手元で文を足したあと、リンクの増えた ZIP を読むと、リンクだけが足され、足した文は残る。ZIP は変わらない
 */
test("note のエクスポートの ZIP をメニューから選ぶと、記事と画像が入り、2度目は抜けたリンクだけが足される", async () => {
  const downloads = await mkdtemp(path.join(tmpdir(), "novelai-note-export-"));
  const zipPath = path.join(downloads, NOTE_EXPORT_NAME);
  const link = "https://note.com/sample_writer/n/n9f8e7d6c5b4a";
  const story: SampleArticle = {
    id: "n2b3c4d5e6f7a",
    title: "夏の駅",
    html: '<p>駅の<b>朝</b>。</p><figure name="f"><img src="/assets/n2b3c4d5e6f7a_a.png" alt="" width="1" height="1"></figure>',
  };
  const draft: SampleArticle = { id: "n4d5e6f7a8b9c", title: "書きかけの駅", html: "<p>途中。</p>", draft: true };
  try {
    await writeFile(zipPath, noteExportZip([story, draft], ["n2b3c4d5e6f7a_a.png"]));
    await withVsCode(
      "noteのエクスポートの取り込み",
      [{ name: "第1話_はじまり.txt", text: "　朝の駅は静かだった。\n" }],
      async (session) => {
        const { page } = session;
        await keepClipboard(session, async () => {
          await writeClipboard(session, "封筒ではない字");
          const open = async (): Promise<void> => {
            await showSidebar(page, E2E_WORK_TITLE);
            await setPane(page, "作品一覧", false);
            await setPane(page, "AIに相談", false);
            await closeWorkFromMenu(page);
            await setRow(page, "作品管理", true);
            await setRow(page, "既存原稿登録", true);
            await pressMenuRow(page, "detail", "note記事取込");
            await waitForQuickPick(page, "note記事取込", 30_000);
          };
          const file = path.join(noteWorkOf(session), "記事", "2026-11-28_夏の駅.md");

          /* ── 1. はじめて ── */
          await open();
          const first = Date.now();
          await pickQuickPickRow(page, "のエクスポート");
          const rows = await waitForQuickPick(page, "note のエクスポート：公開1本・下書き1本", 30_000);
          expect(rows.map((row) => row.label).join("／")).toContain("夏の駅");
          if (lookEnabled) await shootNow(page, "noteエクスポート-1-選ぶ一覧");
          await acceptQuickPick(page);
          await waitForQuickPick(page, PLACE_TITLE, 30_000);
          await pickQuickPickRow(page, `「${NOTE_WORK}」の新規作成`);
          await waitForNotice(session, (message) => message.includes("記事1本を取り込みました"), "取り込んだと知らせる", {
            since: first,
            timeoutMs: 30_000,
          });
          const placed = await readFileWhenPresent(file, 10_000);
          expect(placed).toBe("# 夏の駅\n\n駅の**朝**。\n\n![](画像/2026-11-28_夏の駅-1.png)\n");
          expect(await readdir(path.join(path.dirname(file), "画像"))).toEqual(["2026-11-28_夏の駅-1.png"]);
          expect(await manuscriptsIn(path.dirname(file)), "印の無い下書きが入りました").toHaveLength(1);

          /* ── 2. リンクの増えた ZIP ── */
          await writeFile(file, `${placed}\n手元で足した文。\n`, "utf8");
          const next = noteExportZip(
            [{ ...story, html: story.html.replace("</p>", `</p><p><a href="${link}">${link}</a></p>`) }, draft],
            ["n2b3c4d5e6f7a_a.png"]
          );
          await writeFile(zipPath, next);
          await open();
          const second = Date.now();
          await pickQuickPickRow(page, "のエクスポート");
          await waitForQuickPick(page, "note のエクスポート：公開1本・下書き1本", 30_000);
          await toggleQuickPickRow(page, "夏の駅");
          if (lookEnabled) await shootNow(page, "noteエクスポート-2-抜けたリンク");
          await acceptQuickPick(page);
          await waitForQuickPick(page, "埋め込みリンクの直し：1本", 30_000);
          const compared = async (): Promise<boolean> =>
            (await readTabState(page)).some((group) => group.tabs.some((tab) => tab.name.includes("埋め込みリンクの直し")));
          await waitUntil(compared, "直す前と後を並べた画面が出る", 10_000);
          await page.waitForTimeout(lookEnabled ? 1_500 : 0);
          if (lookEnabled) await shootNow(page, "noteエクスポート-3-違い");
          await pickQuickPickRow(page, "直す");
          await waitUntil(async () => !(await compared()), "並べた画面が閉じる", 10_000);
          await waitForNotice(session, (message) => message.includes("埋め込みリンク1件を直しました"), "リンクを直したと知らせる", {
            since: second,
            timeoutMs: 30_000,
          });
          expect(await readFileWhenPresent(file, 10_000)).toBe(
            `# 夏の駅\n\n駅の**朝**。\n\n${link}\n\n![](画像/2026-11-28_夏の駅-1.png)\n\n手元で足した文。\n`
          );
          expect(new Uint8Array(await readFile(zipPath)), "ZIP が変わりました").toEqual(new Uint8Array(next));
        });
      },
      { ...LAUNCH, settings: { ...LAUNCH.settings, "novelai.ownWorks.downloadFolder": downloads } }
    );
  } finally {
    await rm(downloads, { recursive: true, force: true });
  }
}, 300_000);
