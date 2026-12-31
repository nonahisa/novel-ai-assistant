import { episodePathFor } from "../core/episodePath";
import { postingDoubt, postingPlacesOf, restsOnLineOnly } from "../core/postingDoubt";
import { isLineChecked } from "./postingLineCheck";
import { scanWork } from "../core/scanner";
import { PostingStore } from "../core/postingStore";
import { logFailure, useLogFile } from "../core/logger";
import { postingPageUrl, revisionPageUrl, type RevisionPage } from "../core/postingSiteUrls";
import {
  isPosted,
  checkedSiteEpisodeIdFor,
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
  /** 新しい話を投稿するページ。開く前に `copiedEpisodeDoubt` で確かめる */
  | { kind: "new"; url: string }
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
 * 同じ話が2本公開される。記録に無いだけでは「まだ」と言えないので、呼ぶ側が
 * 開く前に `copiedEpisodeDoubt` で確かめる。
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
  return { kind: "new", url };
}

/** 「もう出している」と答えた話の画面。組み立てられないとき（番号の無い note）は undefined */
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
 * コピーした話を「まだ出していない」と言えるか（`postingDoubt`）。`none` でなければ、開く前に訊く。
 * `oldLine` は、根拠がまとめて付けた線だけで、まだ確かめていない（`restsOnLineOnly`）。
 *
 * 話の並びが要るので作品を走査する。**ボタンが押されたときだけ呼ぶ**（コピーのたびに全話を読まない）。
 * 読めないフォルダーがあれば並びを信じず、訊く側へ倒す
 */
export async function copiedEpisodeDoubt(
  work: WorkEntry,
  site: PostingSiteId,
  copied: CopiedEpisode
): Promise<"none" | "oldLine" | "unsure"> {
  const ledger = await readLedger(work);
  const target = targetOf(work, copied);
  if (!ledger || !target) return "unsure";
  // 記録が1件も無いサイトは、並びを読まなくても決まる
  const quick = postingDoubt(ledger, target, site, []);
  if (quick !== "unsure") return quick === "none" ? "none" : "unsure";
  try {
    const scan = await scanWork(work);
    if ((scan.unreadableFolders ?? []).length > 0) return "unsure";
    const places = postingPlacesOf(work.folderPath, scan.episodes);
    if (postingDoubt(ledger, target, site, places) !== "none") return "unsure";
    return restsOnLineOnly(ledger, target, site) && !isLineChecked(work.id, site) ? "oldLine" : "none";
  } catch (error) {
    useLogFile(work.folderPath);
    logFailure("投稿サイト用のコピー：話の並びの読み込み", { work: work.title, error });
    return "unsure";
  }
}

/**
 * 「どの話まで出したか」の一覧で線を引ける話か（投稿キットの `settleDoubts` と同じ判定）。1ファイルに全話が入った
 * 原稿と、話の並びに無い話では引けない。調べられなければ引けないとみなす（一覧を出さず、2択だけで訊く）
 */
export async function canDrawPostedRange(work: WorkEntry, copied: CopiedEpisode): Promise<boolean> {
  const target = copied.collected ? undefined : targetOf(work, copied);
  if (!target) return false;
  try {
    const { episodes } = await scanWork(work);
    return episodes.some(
      (episode) => episode.collectedCount === null && episodePathFor(work.folderPath, episode.filePath) === target.episodePath
    );
  } catch (error) {
    useLogFile(work.folderPath);
    logFailure("投稿サイト用のコピー：話の並びの読み込み", { work: work.title, error });
    return false;
  }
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
    siteEpisodeId: target ? checkedSiteEpisodeIdFor(ledger, target, site) : undefined,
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
