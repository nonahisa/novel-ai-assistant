/**
 * 投稿済みの見直し（設計書6.68.11）を通しで押す。
 *
 * 決まり（移す案・断り・2台の合わせ）は単体テスト（`core/postedReview.test.ts`・`features/postedReview.test.ts`・
 * `core/postingLedgerMergeTakenOff.test.ts`）が見ている。ここで見るのは、**本物の一覧で付け外しした話だけが変わり、
 * 確かめの窓を通り、知らせの［元に戻す］で番号ごと戻る**こと。**投稿サイトもブラウザも開かない。**
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { postingNotationTextHash } from "../../src/core/postingBodyHash";
import { readJsonWhenPresent } from "./support/fileSettle";
import { openEpisode } from "./support/manuscriptFrame";
import { runCommand } from "./support/quickInput";
import { withVsCode, type E2ESession } from "./support/vscodeApp";
import { waitUntil } from "./support/wait";
import { acceptQuickPick, dialogText, pickQuickPickRow, pressDialogButton, pressNoticeButton, quickPickRows, toggleQuickPickRow } from "./support/workbenchDom";

const BODIES = ["　差し込んだ話の本文。", "　はじめに出した話の本文。", "　二番めに出した話の本文。", "　まだ出していない話の本文。"];
/** 1話差し込む前の名前に付いたままの印（1.37.1 までの2台の同期で起きた形） */
const mark = (at: number) => ({
  episodePath: `本文/第${at}話.txt`,
  site: "kakuyomu",
  postedAt: `2026-12-1${at}T03:00:00.000Z`,
  bodyHash: postingNotationTextHash(null, BODIES[at]),
  siteEpisodeId: `1682209391234567890${at}`,
});
const LEDGER = {
  schemaVersion: "1",
  sites: [{ site: "kakuyomu", newEpisodeUrl: "https://kakuyomu.jp/my/works/1177354054934574437/episodes/new" }],
  posts: [mark(1), mark(2)],
};
const LAUNCH = {
  prepareWork: async ({ workFolder }: { workFolder: string }) => {
    await mkdir(path.join(workFolder, "設定"), { recursive: true });
    await writeFile(path.join(workFolder, "設定", "投稿状態.json"), `${JSON.stringify(LEDGER, null, 2)}\n`, "utf8");
  },
};

async function marks(session: E2ESession): Promise<string[]> {
  const { posts } = await readJsonWhenPresent<{ posts: Array<{ episodePath: string; siteEpisodeId?: string }> }>(path.join(session.workFolder, "設定", "投稿状態.json"));
  return posts.map((post) => `${/\d+/u.exec(path.basename(post.episodePath))?.[0]}:${post.siteEpisodeId?.slice(-1) ?? "-"}`).sort();
}
const until = (session: E2ESession, wanted: string[], what: string): Promise<void> =>
  waitUntil(async () => JSON.stringify(await marks(session)) === JSON.stringify(wanted), what, 20_000);

test("別の話に付いた「投稿済み」を番号ごと移し、1話だけ外し、知らせの［元に戻す］で戻す", async () => {
  await withVsCode("投稿済みの見直し", BODIES.map((text, index) => ({ name: `第${index + 1}話.txt`, text: `${text}\r\n` })), async (session) => {
    const { page } = session;
    await openEpisode(page, "第1話.txt", "差し込んだ話");

    await runCommand(page, "投稿済みの見直し");
    await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label.includes("本文が同じ話へ移す（2話）")), "移す案が出る", 30_000);
    await pickQuickPickRow(page, "本文が同じ話へ移す");
    await waitUntil(async () => (await dialogText(page))?.includes("第1話→第2話") === true, "変わる話が確かめの窓に出る", 15_000);
    expect(await marks(session), "確かめるまでは変わらない").toEqual(["1:1", "2:2"]);
    await pressDialogButton(page, "変更する");
    await until(session, ["2:1", "3:2"], "印が番号ごと移る");

    // 移したあとは、控えがあるので投稿先を選ぶ窓が先に出る
    await runCommand(page, "投稿済みの見直し");
    await waitUntil(async () => (await quickPickRows(page)).some((row) => row.label.includes("前回の見直しを元に戻す")), "投稿先と、前回を戻す行が並ぶ", 30_000);
    await pickQuickPickRow(page, "カクヨム");
    await waitUntil(async () => (await quickPickRows(page)).length === BODIES.length, "全部の話が並ぶ", 30_000);
    expect((await quickPickRows(page)).map((row) => row.checked)).toEqual([false, true, true, false]);
    await toggleQuickPickRow(page, "第3話");
    await acceptQuickPick(page);
    await waitUntil(async () => (await dialogText(page))?.includes("外す（1話）：第3話") === true, "外す話が確かめの窓に出る", 15_000);
    await pressDialogButton(page, "変更する");
    await until(session, ["2:1"], "第3話の印だけが外れる");

    // 直前の知らせ（1回目）にも同じ名前のボタンがある。どちらを押しても、戻るのは直前の1回
    await pressNoticeButton(page, "元に戻す");
    await until(session, ["2:1", "3:2"], "外した印が、番号ごと戻る");
  }, LAUNCH);
}, 300_000);
