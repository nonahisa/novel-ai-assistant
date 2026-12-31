import {
  POSTING_SITES,
  isKnownPostingSite,
  siteFactsFor,
  siteProfile,
  validateSiteWorkIdInput,
  withSiteProfile,
  withWorkCompletion,
  workCompletionLabel,
  type PostingLedger,
  type PostingSiteId,
  type WorkCompletion,
} from "../models/posting";
import { buildWorkPostingFacts, workPageUrlFromWorkId } from "./postingSiteRecords";
import { checkWorkPageUrl, type WorkPageUrlCheck } from "./postingSiteUrls";

/**
 * 作品情報一覧の行を組む・直しを当てる（設計書6.68.10。作者の決定 D0215・D0217・D0220）。
 *
 * **`vscode` に触らない。** 画面と MCP の両方が、同じ数え方・同じ守りを通る。
 *
 * - 「未入力」は、空いている欄の数。「未投稿サイト」は、出していないサイトの数。
 *   2つを混ぜない（あらすじやタグの空きは「未投稿」とは呼べない）
 * - 作者用のURL・別のサイトのURLは空ではないので「未入力」に入れず、⚠ で出す
 */

/** サイトごとに直せる欄 */
export const WORK_INFO_FIELDS = ["workUrl", "workId", "genre", "tags"] as const;
export type WorkInfoField = (typeof WORK_INFO_FIELDS)[number];

export const WORK_INFO_FIELD_LABELS: Readonly<Record<WorkInfoField, string>> = {
  workUrl: "作品ページ",
  workId: "作品の番号",
  genre: "ジャンル",
  tags: "タグ",
};

export interface WorkInfoSite {
  site: PostingSiteId;
  label: string;
  /** 欄に出す値。**台帳に入っている字そのもの**（保存のとき、これと照らす） */
  values: Record<WorkInfoField, string>;
  /** 外のブラウザで開くURL。警告のあるURLは開かない */
  openUrl: string | null;
  /** 登録済みの作品ページについての警告 */
  check: WorkPageUrlCheck | null;
  /** サイトから届いたタグ。作者のタグと組が違うときと、作者のタグが無いときだけ入れる */
  siteTags: string | null;
  /** 投稿の記録がある話の数 */
  posted: number;
  /** 最後に投稿した日（YYYY-MM-DD）。日付の分かる記録が無ければ null */
  lastPosted: string | null;
  missing: WorkInfoField[];
}

export interface WorkInfoReady {
  state: "ready";
  workId: string;
  title: string;
  /** 作者が決めた状態 */
  completion: WorkCompletion | null;
  /** 一覧に出す字。作者が決めていなければサイトの印。どちらも無ければ null */
  completionLabel: string | null;
  /** 作者が決めておらず、サイトの印を出しているか */
  completionFromSite: boolean;
  blurb: string;
  sites: WorkInfoSite[];
  /** まだ出していないサイト */
  unposted: { site: PostingSiteId; label: string }[];
  lastPosted: string | null;
  missingCompletion: boolean;
  missingBlurb: boolean;
  missingCount: number;
}

/** まだ読んでいない・読めなかった作品。**空と読まない**（直す欄を開くと、読めない台帳を上書きする道になる） */
export interface WorkInfoUnread {
  state: "loading" | "error";
  workId: string;
  title: string;
  message: string;
}

export type WorkInfoRow = WorkInfoReady | WorkInfoUnread;

/** 印や見出しに使う短い名前 */
export function workInfoSiteLabel(site: PostingSiteId): string {
  if (site === "narou") return "なろう";
  return POSTING_SITES.find((info) => info.id === site)?.label ?? site;
}

export function buildWorkInfo(input: {
  workId: string;
  title: string;
  ledger: PostingLedger;
  blurb: string;
}): WorkInfoReady {
  const { ledger } = input;
  const sites: WorkInfoSite[] = [];
  const unposted: WorkInfoReady["unposted"] = [];
  for (const info of POSTING_SITES) {
    const label = workInfoSiteLabel(info.id);
    // 投稿先に登録していなくても、作品情報や投稿の記録があれば出している（バックアップから入れた作品）
    const known =
      isKnownPostingSite(ledger, info.id) || ledger.posts.some((post) => post.site === info.id);
    if (known) sites.push(buildSite(ledger, info.id, label));
    else unposted.push({ site: info.id, label });
  }

  const facts = buildWorkPostingFacts(ledger);
  const completion = facts.completion?.value ?? null;
  const fromSite = completion === null ? facts.suggestion?.value ?? null : null;
  const shown = completion ?? fromSite;
  const blurb = input.blurb.trim();
  const missingCompletion = shown === null;
  const missingBlurb = blurb === "";
  return {
    state: "ready",
    workId: input.workId,
    title: input.title,
    completion,
    completionLabel: shown === null ? null : workCompletionLabel(shown),
    completionFromSite: fromSite !== null,
    blurb,
    sites,
    unposted,
    lastPosted: latestDay(sites.map((site) => site.lastPosted)),
    missingCompletion,
    missingBlurb,
    missingCount:
      Number(missingCompletion) +
      Number(missingBlurb) +
      sites.reduce((sum, site) => sum + site.missing.length, 0),
  };
}

function buildSite(ledger: PostingLedger, site: PostingSiteId, label: string): WorkInfoSite {
  const values = fieldValues(ledger, site);
  const check = checkWorkPageUrl(site, values.workUrl, values.workId) ?? null;
  const builtUrl = workPageUrlFromWorkId(site, values.workId) ?? null;
  const pageUrl = values.workUrl || builtUrl;
  const received = siteFactsFor(ledger, site)?.tags;
  const own = splitTags(values.tags);
  const posts = ledger.posts.filter((post) => post.site === site);

  const missing: WorkInfoField[] = [];
  // note には「作品」の単位が無い。番号から組めるサイトは、開けるので空と数えない
  if (site !== "note" && !pageUrl) missing.push("workUrl");
  if (!values.genre) missing.push("genre");
  if (own.length === 0 && !received?.length) missing.push("tags");

  return {
    site,
    label,
    values,
    openUrl: check ? null : pageUrl,
    check,
    siteTags: received?.length && !sameTagSet(own, received) ? received.join(" ") : null,
    posted: posts.length,
    // 「どの話まで投稿済みか」の答えで入った記録の日付は、答えた日でしかない
    lastPosted: latestDay(
      posts.filter((post) => !post.importedBaseline).map((post) => localDay(post.postedAt))
    ),
    missing,
  };
}

function fieldValues(ledger: PostingLedger, site: PostingSiteId): Record<WorkInfoField, string> {
  const profile = siteProfile(ledger, site);
  return {
    workUrl: profile?.workUrl ?? "",
    workId: profile?.workId ?? "",
    genre: profile?.genre ?? "",
    tags: (profile?.tags ?? []).join(" "),
  };
}

/** 作者が打ったタグを割る。区切りは空白と読点・コンマ。頭の # は落とし、同じタグは1つにする */
export function splitTags(text: string): string[] {
  const parts = text
    .split(/[\s、，,]+/u)
    .map((part) => part.replace(/^[#＃]+/u, ""))
    .filter((part) => part !== "");
  return [...new Set(parts)];
}

/** 並びは比べない（サイトごとに画面の並べ方が違う） */
function sameTagSet(left: readonly string[], right: readonly string[]): boolean {
  const [a, b] = [new Set(left), new Set(right)];
  return a.size === b.size && [...a].every((tag) => b.has(tag));
}

function localDay(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function latestDay(days: readonly (string | null)[]): string | null {
  return days.reduce<string | null>((best, day) => (day !== null && (best === null || day > best) ? day : best), null);
}

/** 画面が出していた値と、作者が打った値 */
export interface WorkInfoChange {
  from: string;
  to: string;
}
export type WorkInfoSitePatch = Partial<Record<WorkInfoField, WorkInfoChange>>;

/** `moved` は、開いている間に台帳の値が変わっていたとき。画面は、いまの値を出発点にし直す */
export type WorkInfoApplied = { ok: true; ledger: PostingLedger } | { ok: false; message: string; moved?: boolean };

/**
 * 1つのサイトの直しを台帳へ当てる。**変えた欄だけを書く。**
 *
 * 画面を開いている間に、同期やヘルパーが同じ欄を書き換えていることがある。出していた値と
 * 違っていれば1つも書かない——気づかずに、届いた値を古い値へ戻さないため
 */
export function applySitePatch(
  ledger: PostingLedger,
  site: PostingSiteId,
  patch: WorkInfoSitePatch
): WorkInfoApplied {
  const current = fieldValues(ledger, site);
  const next = { ...current };
  const moved: string[] = [];
  for (const field of WORK_INFO_FIELDS) {
    const change = patch[field];
    if (!change) continue;
    const to = field === "tags" ? splitTags(change.to).join(" ") : change.to.trim();
    if (current[field] !== change.from && current[field] !== to) {
      moved.push(`${WORK_INFO_FIELD_LABELS[field]}（いまの値：${current[field] || "空"}）`);
    }
    next[field] = to;
  }
  if (moved.length > 0) {
    return {
      ok: false,
      moved: true,
      message: `保存していません。${workInfoSiteLabel(site)}の${moved.join("・")}が、開いている間に別の所で変わりました。打った値に替えるなら、もう一度保存してください。`,
    };
  }
  if (next.workUrl !== current.workUrl) {
    const check = checkWorkPageUrl(site, next.workUrl, next.workId);
    // 作者用のページは注意だけ。別のサイトのURLは、台帳が読めなくなるので受けない
    if (check && check.kind !== "authorOnly") return { ok: false, message: `保存していません。${check.message}` };
  }
  if (next.workId !== current.workId) {
    const problem = validateSiteWorkIdInput(site, next.workId);
    if (problem) return { ok: false, message: `保存していません。${problem}` };
  }
  return {
    ok: true,
    ledger: withSiteProfile(ledger, site, {
      ...siteProfile(ledger, site),
      workUrl: next.workUrl,
      workId: next.workId,
      genre: next.genre,
      tags: splitTags(next.tags),
    }),
  };
}

/** 作品の状態を当てる。守りは `applySitePatch` と同じ */
export function applyCompletion(
  ledger: PostingLedger,
  from: WorkCompletion | null,
  to: WorkCompletion | null,
  setAt: string
): WorkInfoApplied {
  const current = ledger.completion?.value ?? null;
  if (current === to) return { ok: true, ledger };
  if (current !== from) {
    return { ok: false, message: "保存していません。状態が、開いている間に別の所で変わりました。いまの値を確かめて、もう一度選んでください。" };
  }
  return { ok: true, ledger: withWorkCompletion(ledger, to, setAt) };
}
