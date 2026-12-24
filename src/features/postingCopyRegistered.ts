import { episodePathFor } from "../core/episodePath";
import { PostingStore } from "../core/postingStore";
import { logFailure, useLogFile } from "../core/logger";
import { postingPageUrl, revisionPageUrl, type RevisionPage } from "../core/postingSiteUrls";
import {
  isPosted,
  saidNothingPosted,
  siteEpisodeIdFor,
  siteProfile,
  siteWorkNumberFor,
  type PostingEpisodeTarget,
  type PostingLedger,
  type PostingSiteId,
} from "../models/posting";
import type { WorkEntry } from "../models/types";

/**
 * その作品に登録してある投稿先（設計書6.68.2）。
 *
 * 「コピー（投稿サイト用）」の**貼り付け先の並びを決めるためだけ**に
 * 使う（`core/postingCopyTargets.ts`）。
 *
 * **入口は3つあるが、台帳を読む処理は1つにする。** 普通のエディタ
 * （`features/ruby.ts`）・作品一覧の右クリック（`features/episodeCopy.ts`）・
 * 原稿エディタ（`features/manuscriptEditor.ts`）が同じものを呼ぶ。写しを作ると、
 * 失敗したときの扱いが入口ごとに食い違う日が来る。
 */
export async function registeredPostingSites(
  /** 作品が引けないことはある（作品の外のファイルを開いているとき） */
  work: WorkEntry | undefined
): Promise<readonly PostingSiteId[]> {
  if (!work) return [];

  try {
    const ledger = await new PostingStore(work).load();
    return ledger.sites.map((entry) => entry.site);
  } catch (error) {
    // **読めなくても止めない。** ここで要るのは並びを決める手がかりだけで、
    // 無くてもコピーはできる。台帳が壊れているときに「コピー（投稿サイト用）」
    // まで使えなくなるほうが困る
    // **記録の直前に書き先を向ける**（0.43.3 と同じ）
    useLogFile(work.folderPath);
    logFailure("投稿サイト用のコピー：投稿状態の台帳の読み込み", {
      work: work.title,
      error,
    });
    return [];
  }
}

/** コピーのあとに開く画面 */
export type PostingPage =
  /** 新しい話を投稿するページ。`askFirst` なら、開く前に「もう出していますか」と訊く */
  | { kind: "new"; url: string; askFirst: boolean }
  /** もう出した話。編集画面・作品の管理画面・作品の一覧のどれか */
  | { kind: "revise"; page: RevisionPage };

/** コピーした話。合本（1ファイルに全話）から1話を写したときは `collected` も渡す */
export interface CopiedEpisode {
  sourcePath?: string;
  collected?: { chapter: number | null; order: number };
}

/**
 * コピーのあとに開く、そのサイトの画面（作者の依頼、2026-09-23）。
 *
 * 新しい話のページの決め方は `core/postingSiteUrls.ts` の `postingPageUrl`、もう出した話の画面は
 * 出し直しと同じ `revisionPageUrl`。**3つの入口が同じものを通る**のは `registeredPostingSites` と
 * 同じ理由。
 *
 * **もう出した話では、新しい話のページを開かない**（作者の実機 2026-12-24）。直した文をそこへ貼ると、
 * 同じ話が2本公開される。出したかどうかを記録から言えないとき（そのサイトの記録が1件も無い・
 * どの話か分からない）は、`askFirst` を立てて、開く前に訊かせる。
 *
 * @returns 作品・サイトが分からない、台帳が読めない、組み立てられないときは undefined（ボタンを出さない）
 */
export async function postingPageFor(
  work: WorkEntry | undefined,
  /** 記法だけで決まる書き出し先（別記法・HTML）はサイトを持たない */
  site: PostingSiteId | undefined,
  copied: CopiedEpisode
): Promise<PostingPage | undefined> {
  if (!work || !site) return undefined;
  const ledger = await readLedger(work);
  if (!ledger) return undefined;

  const target = targetOf(work, copied);
  if (target && isPosted(ledger, target, site)) return revisePageOf(ledger, site, target);

  const url = postingPageUrl(
    site,
    ledger.sites.find((entry) => entry.site === site)?.newEpisodeUrl,
    siteProfile(ledger, site)
  );
  if (!url) return undefined;
  return { kind: "new", url, askFirst: !target || !canTellUnpostedOn(ledger, target, site) };
}

/** 「もう出している」と答えた話の画面。組み立てられないサイト（note）では undefined */
export async function revisionPageFor(
  work: WorkEntry,
  site: PostingSiteId,
  copied: CopiedEpisode
): Promise<RevisionPage | undefined> {
  const ledger = await readLedger(work);
  const page = ledger && revisePageOf(ledger, site, targetOf(work, copied));
  return page?.page;
}

/**
 * 記録に無いことを「まだ出していない」と読んでよいか。
 *
 * そのサイトの記録が1件も無ければ、「まだ1話も出していない」と答えてあるときしか言えない。合本から範囲を選んで写したときも、同じファイルの話が
 * 出してあれば、写したのがその話かもしれないので言えない
 */
function canTellUnpostedOn(
  ledger: PostingLedger,
  target: PostingEpisodeTarget,
  site: PostingSiteId
): boolean {
  const onSite = ledger.posts.filter((post) => post.site === site);
  if (onSite.length === 0) return saidNothingPosted(ledger, site);
  if (target.order !== undefined) return true;
  return !onSite.some((post) => post.episodePath === target.episodePath);
}

function targetOf(work: WorkEntry, copied: CopiedEpisode): PostingEpisodeTarget | undefined {
  if (!copied.sourcePath) return undefined;
  return {
    episodePath: episodePathFor(work.folderPath, copied.sourcePath),
    ...(copied.collected
      ? { chapter: copied.collected.chapter, order: copied.collected.order }
      : {}),
  };
}

function revisePageOf(
  ledger: PostingLedger,
  site: PostingSiteId,
  target: PostingEpisodeTarget | undefined
): { kind: "revise"; page: RevisionPage } | undefined {
  const page = revisionPageUrl({
    site,
    profile: siteProfile(ledger, site),
    postUrl: ledger.sites.find((entry) => entry.site === site)?.newEpisodeUrl,
    siteEpisodeId: target ? siteEpisodeIdFor(ledger, target, site) : undefined,
    siteWorkNumber: siteWorkNumberFor(ledger, site),
  });
  return page ? { kind: "revise", page } : undefined;
}

async function readLedger(work: WorkEntry): Promise<PostingLedger | undefined> {
  try {
    return await new PostingStore(work).load();
  } catch (error) {
    // **読めなくてもコピーの知らせは出す。** 無いのはボタン1つだけで、
    // 台帳が壊れているときに知らせまで消えると、コピーできたかが分からない
    useLogFile(work.folderPath);
    logFailure("投稿サイト用のコピー：投稿ページのURLの読み込み", {
      work: work.title,
      error,
    });
    return undefined;
  }
}
