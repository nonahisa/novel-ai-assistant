import { stableText } from "./jsonCompare";
import {
  postingEpisodeKey,
  withBaselinePosts,
  type PostingEpisodeTarget,
  type PostingLedger,
  type PostingRecord,
  type PostingRevisionRecord,
  type PostingSiteId,
  type PostingTextHashes,
} from "../models/posting";

/**
 * 「投稿済みの見直し」（設計書6.68.11）。話ごとに「投稿済み」を付け外しし、別の話に付いた印を移す。**純粋関数だけ。**
 *
 * 1.37.1 までの2台の同期では、話を差し込んだあとに印が別の話へ付くことがあった。間違った印は、公開済みの別の話の
 * 編集画面を開かせ（番号が残るため）、印の抜けた公開済みの話を新しい話として出させる。
 * **どの話の印だったかは、投稿したときの本文の印が残っている分しか言えない**ので、移すのは案として見せるだけで、
 * 決めるのは作者
 */

/** 投稿する単位の話（合本は話ごと） */
export interface ReviewStory {
  target: PostingEpisodeTarget;
  label: string;
  /** 読めなかった話は無し */
  hashes?: PostingTextHashes;
}

export interface ReviewRow {
  key: string;
  target: PostingEpisodeTarget;
  label: string;
  /** 付いている印。無ければ、まだ「投稿済み」ではない */
  record?: PostingRecord;
  /** 印の指す話が、いまの原稿に無い */
  missing: boolean;
  /** 1ファイルに何話も入っていて、印がファイル全体に付いている */
  whole: boolean;
  /** 投稿したときの本文が、いまの別の話と同じ */
  sameAs?: { key: string; label: string };
}

export interface ReviewMove {
  from: ReviewRow;
  to: PostingEpisodeTarget;
  toLabel: string;
}

const isPart = (target: PostingEpisodeTarget): boolean => typeof target.chapter === "number" || typeof target.order === "number";
const holds = (hashes: PostingTextHashes | undefined, sent: string): boolean =>
  hashes !== undefined &&
  [hashes.notation, hashes.titled, hashes.bodyOnly, ...hashes.titledCopies, ...hashes.bodyOnlyCopies].includes(sent);

/** その印で、サイトへ渡した本文の印（投稿と出し直しの全部） */
function sentHashes(ledger: PostingLedger, record: PostingRecord): string[] {
  const key = postingEpisodeKey(record);
  const revisions = (ledger.revisions ?? []).filter((one) => one.site === record.site && postingEpisodeKey(one) === key);
  return [record, ...revisions].flatMap((one) => (one.bodyHash ? [one.bodyHash] : []));
}

/** サイト1つ分の行。話の並びのあとに、いまの原稿に無い話を指す印を置く */
export function reviewRows(ledger: PostingLedger, site: PostingSiteId, stories: readonly ReviewStory[]): ReviewRow[] {
  const posts = ledger.posts.filter((post) => post.site === site);
  const byKey = new Map(posts.map((post) => [postingEpisodeKey(post), post]));
  const rows: ReviewRow[] = [];
  const seen = new Set<string>();
  const add = (row: ReviewRow): void => {
    if (seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  };
  for (const story of stories) {
    const { episodePath } = story.target;
    const whole = isPart(story.target) ? byKey.get(postingEpisodeKey(episodePath)) : undefined;
    if (whole) {
      // ファイル全体の印は「全話を出した」と読む。話ごとには割らない（割ると、出していない話まで決めることになる）
      add({ key: postingEpisodeKey(episodePath), target: { episodePath }, label: `${episodePath.split("/").at(-1)}（全話）`, record: whole, missing: false, whole: true });
      continue;
    }
    const key = postingEpisodeKey(story.target);
    const record = byKey.get(key);
    const other = record && otherStoryOf(ledger, record, story, stories);
    add({ key, target: story.target, label: story.label, ...(record ? { record } : {}), missing: false, whole: false, ...(other ? { sameAs: other } : {}) });
  }
  for (const [key, record] of byKey) {
    if (seen.has(key)) continue;
    const target: PostingEpisodeTarget = {
      episodePath: record.episodePath,
      ...(typeof record.chapter === "number" ? { chapter: record.chapter } : typeof record.order === "number" ? { chapter: null, order: record.order } : {}),
    };
    // 合本の話ごとの印は、ファイル全体の印が別に在れば、そちらの行の下に残る
    const known = stories.some((story) => story.target.episodePath === record.episodePath);
    const other = known ? undefined : otherStoryOf(ledger, record, undefined, stories);
    const part = typeof target.chapter === "number" ? `の第${target.chapter}話` : typeof target.order === "number" ? `の${target.order}番目` : "";
    add({ key, target, label: `${record.episodePath.split("/").at(-1)}${part}`, record, missing: !known, whole: false, ...(other ? { sameAs: other } : {}) });
  }
  return rows;
}

/**
 * 投稿したときの本文が、別の話といまも同じか。**自分の話と一致するもの・一致する話が2つ以上あるものは言わない**
 * （同じ中身の話のどちらかは決められない）。投稿のあとに直した話は、どこにも一致しない
 */
function otherStoryOf(
  ledger: PostingLedger,
  record: PostingRecord,
  own: ReviewStory | undefined,
  stories: readonly ReviewStory[]
): { key: string; label: string } | undefined {
  const sent = sentHashes(ledger, record);
  if (sent.length === 0 || (own && sent.some((hash) => holds(own.hashes, hash)))) return undefined;
  // 読めなかった話があれば、自分の話か・ほかにも同じ話があるかを言い切れない
  if (stories.some((story) => story.hashes === undefined)) return undefined;
  const found = stories.filter((story) => sent.some((hash) => holds(story.hashes, hash)));
  return found.length === 1 ? { key: postingEpisodeKey(found[0].target), label: found[0].label } : undefined;
}

/** 本文の印から、移せると言える印。行き先が空いているか、行き先の印も一緒に移るものだけ */
export function suggestedMoves(rows: readonly ReviewRow[], stories: readonly ReviewStory[]): ReviewMove[] {
  let moves = rows.flatMap((row): ReviewMove[] => {
    const to = row.sameAs && stories.find((story) => postingEpisodeKey(story.target) === row.sameAs?.key);
    return to && row.record ? [{ from: row, to: to.target, toLabel: to.label }] : [];
  });
  const marked = new Map(rows.filter((row) => row.record).map((row) => [row.key, row]));
  for (;;) {
    const leaving = new Set(moves.map((move) => move.from.key));
    const targets = moves.map((move) => postingEpisodeKey(move.to));
    const kept = moves.filter((move) => {
      const key = postingEpisodeKey(move.to);
      const file = postingEpisodeKey(move.to.episodePath);
      const free = (one: string): boolean => !marked.has(one) || leaving.has(one);
      return free(key) && free(file) && targets.filter((one) => one === key).length === 1;
    });
    if (kept.length === moves.length) return kept;
    moves = kept;
  }
}

/** 作者が決めた付け外し */
export interface ReviewChoice {
  /** 「投稿済み」を外す行の鍵 */
  remove: readonly string[];
  /** 「投稿済み」にする話 */
  add: readonly PostingEpisodeTarget[];
  move: readonly ReviewMove[];
}

/** 1回の見直しで無くなった・増えた記録。元に戻すときに使う */
export interface ReviewChange {
  site: PostingSiteId;
  removed: { posts: PostingRecord[]; revisions: PostingRevisionRecord[] };
  added: { posts: PostingRecord[]; revisions: PostingRevisionRecord[] };
}

/**
 * 移した記録の日時を 1/1000 秒だけ進める。**同じ日時のままだと、2台で合わせるときに「同じ1回の投稿」と読まれ**、
 * もう1台に残っている間違った印が、移したあとにも戻る（`postingLedgerMerge.ts` の `sameEvent`）
 */
function nudged(at: string): string {
  const time = Date.parse(at);
  return Number.isFinite(time) ? new Date(time + 1).toISOString() : at;
}

function movedTo<T extends { episodePath: string; chapter?: number; order?: number }>(record: T, to: PostingEpisodeTarget): T {
  const { chapter: _chapter, order: _order, ...rest } = record;
  return {
    ...rest,
    episodePath: to.episodePath,
    ...(typeof to.chapter === "number" ? { chapter: to.chapter } : typeof to.order === "number" ? { order: to.order } : {}),
  } as T;
}

/** 付け外しを当てた台帳。元の台帳は書き換えない */
export function applyReview(
  ledger: PostingLedger,
  site: PostingSiteId,
  choice: ReviewChoice,
  now: string
): { ledger: PostingLedger; change: ReviewChange } {
  const moves = new Map(choice.move.map((move) => [move.from.key, move.to]));
  const leaving = new Set([...choice.remove, ...moves.keys()]);
  const leaves = (record: { site: PostingSiteId; episodePath: string; chapter?: number; order?: number }): boolean =>
    record.site === site && leaving.has(postingEpisodeKey(record));

  const removed = { posts: ledger.posts.filter(leaves), revisions: (ledger.revisions ?? []).filter(leaves) };
  const movedPosts = removed.posts.flatMap((post) => {
    const to = moves.get(postingEpisodeKey(post));
    if (!to) return [];
    // 番号は投稿した話の物なので一緒に移す。ただし確かめた印は外す（編集画面を直に開く前に、もう一度題と照らす）
    const { siteEpisodeIdChecked: _checked, ...rest } = post;
    return [{ ...movedTo(rest, to), postedAt: nudged(post.postedAt) }];
  });
  const movedRevisions = removed.revisions.flatMap((one) => {
    const to = moves.get(postingEpisodeKey(one));
    return to ? [{ ...movedTo(one, to), revisedAt: nudged(one.revisedAt) }] : [];
  });
  const rest: PostingLedger = {
    ...ledger,
    posts: [...ledger.posts.filter((post) => !leaves(post)), ...movedPosts],
    ...(ledger.revisions ? { revisions: [...ledger.revisions.filter((one) => !leaves(one)), ...movedRevisions] } : {}),
  };
  // 「その話は出した」としか言えない印にする。強い印にすると、次の話を訊かずに新しい話として出す
  const next = withBaselinePosts(rest, choice.add, [site], now, true);
  return {
    ledger: next,
    change: { site, removed, added: { posts: next.posts.slice(rest.posts.length).concat(movedPosts), revisions: movedRevisions } },
  };
}

/** 話のファイルと、その中身の名前 */
export type ReviewFiles = Record<string, string>;

export interface ReviewUndo {
  schemaVersion: "1";
  at: string;
  change: ReviewChange;
  files: ReviewFiles;
}

/**
 * 見直しのあとに、話の並びが動いたか。動いていれば、控えた名前は別の話を指しうるので、戻さない。
 * 話を直しただけ・後ろに足しただけでは、前の中身が別の名前に現れない
 */
export function storiesShifted(before: ReviewFiles, now: ReviewFiles, change: ReviewChange): boolean {
  const names = new Set([...change.removed.posts, ...change.added.posts].map((post) => post.episodePath));
  if ([...names].some((name) => before[name] !== undefined && now[name] === undefined)) return true;
  const held = new Set(Object.values(now));
  return Object.entries(before).some(
    ([name, hash]) => now[name] !== hash && held.has(hash) && Object.entries(now).some(([other, one]) => one === hash && before[other] !== hash)
  );
}

/** 見直しの前へ戻した台帳。**見直しのあとに、その話の記録が変わっていれば undefined**（当て推量で戻さない） */
export function undoReview(ledger: PostingLedger, change: ReviewChange): PostingLedger | undefined {
  const { site, removed, added } = change;
  const take = <T>(from: readonly T[], records: readonly T[]): T[] | undefined => {
    const left = [...from];
    for (const record of records) {
      const at = left.findIndex((one) => stableText(one) === stableText(record));
      if (at < 0) return undefined;
      left.splice(at, 1);
    }
    return left;
  };
  const posts = take(ledger.posts, added.posts);
  const revisions = take(ledger.revisions ?? [], added.revisions);
  if (!posts || !revisions) return undefined;
  const bare: PostingLedger = { ...ledger, posts, ...(ledger.revisions ? { revisions } : {}) };
  const again = new Set(posts.filter((post) => post.site === site).map(postingEpisodeKey));
  if (removed.posts.some((post) => again.has(postingEpisodeKey(post)))) return undefined;
  const back = [...revisions, ...removed.revisions];
  return { ...bare, posts: [...posts, ...removed.posts], ...(ledger.revisions || back.length > 0 ? { revisions: back } : {}) };
}
