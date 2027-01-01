import { readReaderStatsTags, WORK_COMPLETIONS, type PostingSiteId, type WorkCompletion } from "../models/posting";
import { narouNcode } from "./postingSiteRecords";
import { alphapolisWorkId, checkWorkPageUrl, workIdFromAnyPage } from "./postingSiteUrls";
import { ownWorkKey } from "./unregisteredOwnWorks";

/**
 * ヘルパーから届く「自分の作品の一覧」（`novelai-own-works` v1。設計書6.68.10。作者の決定 D0215）。
 *
 * ```json
 * { "novelai-own-works": 1, "site": "alphapolis", "source": "list", "readAt": "…+09:00",
 *   "page": 2, "hasMore": true,
 *   "works": [{ "workId": "…", "title": "…", "pageUrl": "…", "completion": "ongoing", "tags": ["…"] }] }
 * ```
 *
 * - `source` が `list` … 本人しか開けない一覧の画面を、開いている1ページだけ読んだもの（無ければこれ）
 * - `source` が `registered` … ヘルパーに登録してある作品。本人のものかは画面では確かめていない
 * - **並びに無い作品を「消えた」と読まない。** 1ページずつ届くので、足し合わせるだけ
 *
 * 誰が作ったか分からない文字列として扱う。版・サイト・全体の形が違えば理由を言って止め、
 * 崩れた行はその行だけ捨てて数える。VS Code API には依存しない。
 */
export const OWN_WORKS_MARKER = "novelai-own-works";
export const OWN_WORKS_ENVELOPE_VERSION = 1;

/** ネオページは画面を機械で読まない約束なので、届いても受けない。note には作品の単位が無い */
const SITES = ["narou", "kakuyomu", "alphapolis"] as const;
const MAX_WORKS = 200;
const MAX_CLIPBOARD = 2_000_000;
const MAX_TITLE = 200;

export interface OwnWorkItem {
  readonly site: PostingSiteId;
  readonly workId: string;
  readonly title: string;
  readonly pageUrl?: string;
  /** なろうの小説番号（作者用の画面が作品を指す番号） */
  readonly siteWorkNumber?: string;
  readonly completion?: WorkCompletion;
  readonly tags?: readonly string[];
  /** 本人しか開けない一覧の画面から読んだか */
  readonly fromOwnList: boolean;
  /** 協定世界時（Z）にそろえた日時 */
  readonly readAt: string;
}

export type OwnWorksClipboardResult =
  | { readonly ok: true; readonly items: readonly OwnWorkItem[]; readonly dropped: number; readonly hasMore: boolean }
  | { readonly ok: false; readonly kind: "notFound" }
  | { readonly ok: false; readonly kind: "invalid"; readonly reason: string };

export function parseOwnWorksClipboard(text: string, now: Date): OwnWorksClipboardResult {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || trimmed.length > MAX_CLIPBOARD) return { ok: false, kind: "notFound" };
  let envelope: Record<string, unknown>;
  try {
    envelope = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { ok: false, kind: "notFound" };
  }
  if (!(OWN_WORKS_MARKER in envelope)) return { ok: false, kind: "notFound" };

  const version = envelope[OWN_WORKS_MARKER];
  if (version !== OWN_WORKS_ENVELOPE_VERSION) {
    return invalid(
      "作品の一覧の形式のバージョンが、この拡張機能で読み込めるものと違います。" +
        "統合小説執筆環境ヘルパーと統合小説執筆環境の両方を更新してから、もう一度お試しください。"
    );
  }
  const site = SITES.find((one) => one === envelope.site);
  if (!site) return invalid("作品の一覧の投稿サイトを読み込めませんでした。");
  const source = envelope.source ?? "list";
  if (source !== "list" && source !== "registered") return invalid("作品の一覧の出どころを読み込めませんでした。");
  const time = typeof envelope.readAt === "string" ? Date.parse(envelope.readAt) : NaN;
  if (Number.isNaN(time)) return invalid("作品の一覧を読んだ日時が分かりませんでした。");
  const works = envelope.works;
  if (!Array.isArray(works)) return invalid("作品の一覧の形が正しくありません。");
  if (works.length > MAX_WORKS) {
    return invalid(`作品が${works.length}個あり、一度に受けられる数（${MAX_WORKS}）を超えています。`);
  }

  // 先の日時のまま覚えると、あとから届く正しい値が「古い」と読まれ続ける
  const readAt = new Date(Math.min(time, now.getTime())).toISOString();
  const items = new Map<string, OwnWorkItem>();
  let dropped = 0;
  for (const raw of works) {
    const item = readItem(raw, site, source === "list", readAt);
    if (item) items.set(ownWorkItemKey(item), item);
    else dropped++;
  }
  if (items.size === 0) return invalid("作品の一覧から、作品を1つも読み込めませんでした。");
  return { ok: true, items: [...items.values()], dropped, hasMore: envelope.hasMore === true };
}

export function ownWorkItemKey(item: Pick<OwnWorkItem, "site" | "workId">): string {
  return ownWorkKey(item.site, item.workId);
}

/** 届いた分を足し合わせる。同じ作品は新しい日時の分を採り、欄の無い所は前の値を残す */
export function mergeOwnWorkItems(held: readonly OwnWorkItem[], next: readonly OwnWorkItem[]): OwnWorkItem[] {
  const merged = new Map(held.map((item) => [ownWorkItemKey(item), item]));
  for (const item of next) {
    const key = ownWorkItemKey(item);
    const before = merged.get(key);
    const newest = before && before.readAt > item.readAt ? { ...item, ...before } : { ...before, ...item };
    merged.set(key, { ...newest, fromOwnList: item.fromOwnList || before?.fromOwnList === true });
  }
  return [...merged.values()];
}

function readItem(raw: unknown, site: PostingSiteId, fromOwnList: boolean, readAt: string): OwnWorkItem | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  // 番号は文字列だけ。17〜19桁を数で受けると、桁が落ちて別の作品になる
  if (typeof row.workId !== "string" || typeof row.title !== "string") return null;
  const workId = readWorkId(site, row.workId.trim());
  // 制御文字は `\u0000`〜`\u001f` と `\u007f`（生のまま書かない。sourceHygiene）
  const title = row.title.replace(/[\u0000-\u001f\u007f]/gu, "").trim().slice(0, MAX_TITLE);
  if (!workId || !title) return null;

  const pageUrl = typeof row.pageUrl === "string" ? row.pageUrl.trim() : "";
  // 番号の食い違うURLは、どちらが正しいか決められない。番号だけを使う
  const pageOk =
    pageUrl !== "" &&
    checkWorkPageUrl(site, pageUrl, workId) === undefined &&
    ownWorkKey(site, workIdFromAnyPage(site, pageUrl) ?? "") === ownWorkKey(site, workId);
  const siteWorkNumber = typeof row.novelNo === "string" && /^\d{1,20}$/.test(row.novelNo.trim()) ? row.novelNo.trim() : undefined;
  const completion = WORK_COMPLETIONS.find((one) => one === row.completion);
  const tags = readReaderStatsTags(row.tags);
  return {
    site,
    workId,
    title,
    ...(pageOk ? { pageUrl } : {}),
    ...(site === "narou" && siteWorkNumber ? { siteWorkNumber } : {}),
    ...(completion ? { completion } : {}),
    ...(tags?.length ? { tags } : {}),
    fromOwnList,
    readAt,
  };
}

function readWorkId(site: PostingSiteId, value: string): string | undefined {
  if (site === "narou") return narouNcode(value)?.toUpperCase();
  if (site === "alphapolis") return alphapolisWorkId(value);
  return /^\d{1,30}$/.test(value) ? value : undefined;
}

function invalid(reason: string): OwnWorksClipboardResult {
  return { ok: false, kind: "invalid", reason };
}
