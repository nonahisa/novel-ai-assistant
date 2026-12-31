/**
 * あとから足した投稿先の分を、台帳の `addedSites` に分けて置く（設計書6.68.2。作者の決定 2026-12-31、D0215）。
 *
 * ## なぜ分けるか
 *
 * 1.37 までの読み手は、知らないサイトの行が `sites`・`posts` などに1つでもあると、**台帳ごと読むのを止める**
 * （サイト名の打ち間違いを「まだ出していない」と読まないため）。ネオページの行をそのまま足すと、古いほうの PC と
 * モバイル版で、その作品の投稿キットも執筆統計も止まる。別の欄に置けば、古い版は知らない欄として持ち回る。
 *
 * ## 使う側には1つに見せる
 *
 * 読むときに `foldAddedSites` で元の一覧へ畳み、書くときに `unfoldAddedSites` で分ける。間のコードは、
 * 投稿先が増えただけに見える。**生の JSON を読む口・書く口は、必ずこの2つを通す**（合わせる側も）。
 *
 * ## 形式の番号を上げる
 *
 * `addedSites` のある台帳だけ `schemaVersion` を "2" にする。モバイル版は話の名前を変えると台帳の道も直すが、
 * `addedSites` の中は直せない。直らないと、出した話が「まだ」に見えて2本目を出させるので、知らない番号の台帳を
 * 書き換えない守り（モバイル版の `ledgerShapeGate`）に止めてもらう。
 *
 * VS Code API には依存しない（`models` の約束）。
 */
import { invalid, objectValue } from "./jsonValidation";

type Json = Record<string, unknown>;

/** 1.37 までの版が読める投稿先。**足さない**——足すと、その版で台帳ごと読めなくなる */
const FIRST_SITES: readonly unknown[] = ["narou", "kakuyomu", "alphapolis", "note"];

/** `addedSites` の無い台帳の形式 */
const PLAIN_VERSION = "1";
/** `addedSites` のある台帳の形式 */
export const POSTING_ADDED_SITES_VERSION = "2";

/** `site` を持つ行の一覧 */
const SITE_LISTS = [
  "sites",
  "siteProfiles",
  "posts",
  "revisions",
  "rankings",
  "readerStats",
  "siteFacts",
  "tagChanges",
] as const;

const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const sitesOf = (answer: unknown): unknown[] | undefined =>
  isJson(answer) && Array.isArray(answer.sites) ? answer.sites : undefined;

/**
 * `addedSites` を元の一覧へ畳む。**渡した物は書き換えない。** 何度通しても同じ。
 *
 * `known` に無いサイト（もっと新しい版が足した投稿先）の行は `addedSites` に残す。読み手は一番上の知らない欄として
 * 持ち回るので、保存しても消えない。
 *
 * @throws `addedSites` の形が崩れているとき（直さずに止める）
 */
export function foldAddedSitesWith(raw: Json, known: readonly string[]): Json {
  const version = raw.schemaVersion === POSTING_ADDED_SITES_VERSION ? { schemaVersion: PLAIN_VERSION } : {};
  if (raw.addedSites === undefined) return { ...raw, ...version };

  const { addedSites, ...held } = raw;
  const out: Json = { ...held, ...version };
  const rest: Json = { ...objectValue(addedSites, "addedSites") };
  const isKnown = (site: unknown): boolean => typeof site === "string" && known.includes(site);

  for (const list of SITE_LISTS) {
    const rows = rest[list];
    if (rows === undefined) continue;
    if (!Array.isArray(rows) || !rows.every((row) => isJson(row) && typeof row.site === "string")) {
      invalid(`addedSites.${list}`);
    }
    const mine = (rows as Json[]).filter((row) => isKnown(row.site));
    const others = (rows as Json[]).filter((row) => !isKnown(row.site));
    if (others.length > 0) rest[list] = others;
    else delete rest[list];
    // 元の欄が一覧でなければ、そのまま渡して読み手に止めさせる
    if (mine.length > 0 && (out[list] === undefined || Array.isArray(out[list]))) {
      out[list] = [...((out[list] as unknown[] | undefined) ?? []), ...mine];
    }
  }

  const answered = sitesOf(rest.nothingPostedYet);
  if (answered) {
    const answer = rest.nothingPostedYet as Json;
    const mine = answered.filter(isKnown);
    const others = answered.filter((site) => !isKnown(site));
    if (others.length > 0) rest.nothingPostedYet = { ...answer, sites: others };
    else delete rest.nothingPostedYet;
    if (mine.length > 0) {
      const base = sitesOf(out.nothingPostedYet);
      out.nothingPostedYet = base
        ? { ...(out.nothingPostedYet as Json), sites: [...base, ...mine] }
        : { ...answer, sites: mine };
    }
  }

  if (Object.keys(rest).length > 0) out.addedSites = rest;
  return out;
}

/** ファイルへ書く形。あとから足した投稿先の行を `addedSites` へ移す。**渡した物は書き換えない** */
export function unfoldAddedSites(raw: Json): Json {
  const { addedSites, ...held } = raw;
  const out: Json = { ...held };
  const added: Json = isJson(addedSites) ? { ...addedSites } : {};
  const isAdded = (site: unknown): boolean => typeof site === "string" && !FIRST_SITES.includes(site);

  for (const list of SITE_LISTS) {
    const rows = out[list];
    if (!Array.isArray(rows)) continue;
    // 読めずに持ち回っている読者の反応の行も、サイトの名前が読めれば移す
    const moved = rows.filter((row) => isJson(row) && isAdded(row.site));
    if (moved.length === 0) continue;
    const kept = rows.filter((row) => !moved.includes(row));
    // 「この欄が無ければ空」と読む一覧は、空の入れ物を残さない
    if (kept.length > 0 || list === "sites" || list === "posts" || list === "rankings") out[list] = kept;
    else delete out[list];
    const there = Array.isArray(added[list]) ? (added[list] as unknown[]) : [];
    added[list] = [...moved, ...there];
  }

  const answered = sitesOf(out.nothingPostedYet);
  const moved = answered?.filter(isAdded) ?? [];
  if (answered && moved.length > 0) {
    const answer = out.nothingPostedYet as Json;
    const kept = answered.filter((site) => !isAdded(site));
    if (kept.length > 0) out.nothingPostedYet = { ...answer, sites: kept };
    else delete out.nothingPostedYet;
    added.nothingPostedYet = { ...answer, sites: [...moved, ...(sitesOf(added.nothingPostedYet) ?? [])] };
  }

  if (Object.keys(added).length === 0) return out;
  // もっと新しい版の番号は下げない
  const version = out.schemaVersion;
  if (version === undefined || version === "" || version === PLAIN_VERSION) out.schemaVersion = POSTING_ADDED_SITES_VERSION;
  out.addedSites = added;
  return out;
}

/** 畳んだあとの `addedSites` に残っている、知らない投稿先の名前（作者への知らせに使う） */
export function unknownAddedSites(addedSites: unknown): string[] {
  const added = isJson(addedSites) ? addedSites : {};
  const names = SITE_LISTS.flatMap((list) => (Array.isArray(added[list]) ? (added[list] as unknown[]) : []))
    .map((row) => (isJson(row) ? row.site : undefined))
    .concat(sitesOf(added.nothingPostedYet) ?? []);
  return [...new Set(names.filter((name): name is string => typeof name === "string"))];
}
