import { parsePostingLedger, POSTING_FILE, postingEpisodeKey } from "../models/posting";
import { isRecord } from "./isRecord";
import { parseRecord, sameValue, stableText, timeOf } from "./jsonCompare";
import { detectJsonFileFormat, formatJsonForFile } from "./jsonFileFormat";
import { mergeByKey, mergeSameCounts, type PickedEntry } from "./keyedListMerge";
import {
  mergeOrdered,
  NOTE_ARTICLES_FILE,
  NOTE_MAGAZINE_DIR,
  readNoteArticles,
  readNoteMagazine,
} from "./noteLibrary";

/**
 * 1ファイルに**いくつもの一覧**を持つ記録（投稿の記録・note の記事の一覧・マガジンの並び）を、
 * 2台が別々に書き足したときの合わせ方（設計書5.5.18。2026-12-25）。**純粋関数だけ。**
 *
 * 前は一覧が1つの欄として見られ、両側が1件ずつ足しただけで「どちらを残しますか」と訊いていた。
 * 選ばなかった側で取り込んだ記事の番号・公開日時・並びがファイルから落ちた。
 *
 * 守ることは `keyedListMerge.ts` と同じ。**足した件を黙って消さない・外した件を黙って戻さない。**
 * どちらになるか言えないものは決めずに作者へ回す。投稿の記録で推測を通すと、もう公開した話を
 * 新しい話として出させてしまう（二重公開）ので、ここは特に緩めない。
 */
export type LedgerMergeDecision =
  | { side: "ours" | "theirs"; reason: string }
  | { side: "merged"; text: string; reason: string }
  | { side: "conflict"; reason: string };

type Json = Record<string, unknown>;

/** 両側が違う値にした欄の決め方。undefined なら言い切れない（作者へ） */
type Settle = (field: string, ours: Json, theirs: Json) => { value: unknown } | undefined;

type ListRule =
  /** 鍵で1件に決まる一覧。両側が同じ件を変えていれば、欄ごとに合わせる */
  | { kind: "keyed"; label: string; keyOf: (item: Json) => string | undefined; settle?: Settle; ordered?: true }
  /** 足すだけの履歴。同じ中身の件は1件とみなす */
  | { kind: "history" };

interface LedgerRule {
  label: string;
  parse(raw: unknown): unknown;
  lists: Readonly<Record<string, ListRule>>;
  /** 一覧のほかの欄 */
  settle?: Settle;
  /** 合わせたあとの始末（一覧と一覧の関わり） */
  finish?(merged: Json): Json;
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const newer = (a: unknown, b: unknown): "a" | "b" | undefined => {
  const at = timeOf(a);
  const bt = timeOf(b);
  if (at === undefined || bt === undefined || at === bt) return undefined;
  return at > bt ? "a" : "b";
};

/**
 * note から読んだ値は、読んだ時刻（`readAt`）の新しいほう。空の字は「読めなかった」なので、
 * 分かっているほうを残す（`noteLibrary.ts` の `overlay` と同じ）
 */
const byReadAt =
  (fields: readonly string[]): Settle =>
  (field, ours, theirs) => {
    if (!fields.includes(field)) return undefined;
    if (ours[field] === "") return { value: theirs[field] };
    if (theirs[field] === "") return { value: ours[field] };
    const which = newer(ours.readAt, theirs.readAt);
    return which && { value: (which === "a" ? ours : theirs)[field] };
  };

/** サイトから届いた事柄は、欄ごとに日時（`tagsAt` など）を持つ */
const byOwnTime: Settle = (field, ours, theirs) => {
  const stamp = field.endsWith("At") ? field : `${field}At`;
  const which = newer(ours[stamp], theirs[stamp]);
  return which && { value: (which === "a" ? ours : theirs)[field] };
};

/**
 * 投稿の記録。「使い始める前に出していた話」の印（`importedBaseline`）どうしなら、日時は導入した時刻で
 * しかないので早いほうでよい。実際に投稿した日時や番号が両側で違えば、決めない
 */
const settlePost: Settle = (field, ours, theirs) => {
  if (field !== "postedAt" || ours.importedBaseline !== true || theirs.importedBaseline !== true) return undefined;
  const which = newer(ours.postedAt, theirs.postedAt);
  return which && { value: (which === "a" ? theirs : ours).postedAt };
};

const bySite = (item: Json): string | undefined => text(item.site);
const byId = (item: Json): string | undefined => text(item.id);

const POSTING_RULE: LedgerRule = {
  label: "投稿の記録",
  parse: parsePostingLedger,
  lists: {
    sites: { kind: "keyed", label: "投稿先", keyOf: bySite },
    siteProfiles: { kind: "keyed", label: "サイトの作品情報", keyOf: bySite },
    posts: {
      kind: "keyed",
      label: "投稿した話",
      keyOf: (item) => {
        const site = bySite(item);
        const episodePath = text(item.episodePath);
        if (!site || !episodePath) return undefined;
        const chapter = typeof item.chapter === "number" ? item.chapter : undefined;
        const order = typeof item.order === "number" ? item.order : undefined;
        return `${site}\u0000${postingEpisodeKey(
          chapter === undefined && order === undefined ? episodePath : { episodePath, chapter: chapter ?? null, order }
        )}`;
      },
      settle: settlePost,
    },
    revisions: { kind: "history" },
    rankings: { kind: "history" },
    readerStats: { kind: "history" },
    tagChanges: { kind: "history" },
    siteFacts: { kind: "keyed", label: "サイトのいまの事柄", keyOf: bySite, settle: byOwnTime },
  },
  settle: (field, ours, theirs) => {
    const o = ours[field];
    const t = theirs[field];
    if (!isRecord(o) || !isRecord(t)) return undefined;
    if (field === "completion") {
      const which = newer(o.setAt, t.setAt);
      return which && { value: which === "a" ? o : t };
    }
    // 「まだ1話も出していない」は答えたサイトにだけ効く。両側の答えを足す
    if (field === "nothingPostedYet" && Array.isArray(o.sites) && Array.isArray(t.sites)) {
      return {
        value: {
          ...(newer(o.answeredAt, t.answeredAt) === "b" ? t : o),
          sites: [...new Set<unknown>([...(o.sites as unknown[]), ...(t.sites as unknown[])])].sort(),
        },
      };
    }
    return undefined;
  },
  // 片側の「まだ出していない」と、もう片側の投稿の記録が並ぶと、出した話を未公開と読む。記録が勝つ
  finish: (merged) => {
    const { nothingPostedYet: answered, ...rest } = merged;
    if (!isRecord(answered) || !Array.isArray(answered.sites) || !Array.isArray(merged.posts)) return merged;
    const posted = new Set((merged.posts as unknown[]).map((post) => (isRecord(post) ? post.site : undefined)));
    const sites = (answered.sites as unknown[]).filter((site) => !posted.has(site));
    return sites.length === 0 ? rest : { ...merged, nothingPostedYet: { ...answered, sites } };
  },
};

const NOTE_ARTICLES_RULE: LedgerRule = {
  label: "note の記事の一覧",
  parse: readNoteArticles,
  lists: {
    articles: {
      kind: "keyed",
      label: "記事",
      keyOf: byId,
      ordered: true,
      settle: byReadAt(["title", "listDate", "publishedAt", "cover", "readAt"]),
    },
  },
};

const NOTE_MAGAZINE_RULE: LedgerRule = {
  label: "マガジンの並び",
  parse: readNoteMagazine,
  lists: {
    items: {
      kind: "keyed",
      label: "記事",
      keyOf: (item) => (item.kind === "note" ? byId(item) : undefined),
      ordered: true,
      settle: byReadAt(["title", "own"]),
    },
  },
  // 番号（id）が違えば、同じ題の別のマガジン。混ぜない
  settle: byReadAt(["title", "total", "readAt"]),
};

const segmentsOf = (filePath: string): string[] => filePath.split(String.fromCharCode(92)).join("/").split("/");

/** マガジンの並びのファイルか（`設定/` の外に在る。`マガジン/<名前>.json`） */
export function isNoteMagazinePath(filePath: string): boolean {
  const segments = segmentsOf(filePath);
  return segments.at(-2) === NOTE_MAGAZINE_DIR && (segments.at(-1) ?? "").toLowerCase().endsWith(".json");
}

/** そのファイルの合わせ方。無ければ undefined（ほかの決まりで見る） */
export function ledgerRuleOf(filePath: string | undefined): LedgerRule | undefined {
  if (filePath === undefined) return undefined;
  if (isNoteMagazinePath(filePath)) return NOTE_MAGAZINE_RULE;
  const name = segmentsOf(filePath).at(-1);
  if (name === POSTING_FILE) return POSTING_RULE;
  return name === NOTE_ARTICLES_FILE ? NOTE_ARTICLES_RULE : undefined;
}

export function decideLedger(
  rule: LedgerRule,
  input: { base?: string; baseUnreadable?: boolean; ours: string; theirs: string }
): LedgerMergeDecision {
  const { label } = rule;
  const read = (source: string): Json | undefined => {
    const raw = parseRecord(source);
    if (!raw) return undefined;
    try {
      // 読めるかの線引きは、製品が読むときと同じ関数に任せる。新しい形の番号もここで止まる
      rule.parse(raw);
    } catch {
      return undefined;
    }
    return raw;
  };
  const ours = read(input.ours);
  const theirs = read(input.theirs);
  if (!ours || !theirs || !sameValue(ours.schemaVersion, theirs.schemaVersion)) {
    return { side: "conflict", reason: `${label}を読めない（形が違うか、新しい版で書かれている）ため、足し合わせられません` };
  }
  if (same(rule, ours, theirs)) return { side: "ours", reason: `${label}は、両方とも同じ中身です` };
  const base = input.base === undefined ? undefined : read(input.base);
  if (input.baseUnreadable === true || (input.base !== undefined && !base)) {
    return {
      side: "conflict",
      reason: `分かれる前の${label}を読めないため、片方にしか無い件が、足したものか外したものかを決められません`,
    };
  }

  const merged: Json = {};
  for (const field of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    const list = Object.prototype.hasOwnProperty.call(rule.lists, field) ? rule.lists[field] : undefined;
    const picked = list
      ? mergeList(rule, list, base?.[field], ours, theirs, field)
      : pickField(field, base, ours, theirs, rule.settle, `${label}の「${field}」が両方で違います`);
    if (picked.kind === "conflict") return { side: "conflict", reason: picked.reason };
    if (picked.value !== undefined) merged[field] = picked.value;
  }
  const value = rule.finish ? rule.finish(merged) : merged;
  try {
    rule.parse(value);
  } catch {
    return { side: "conflict", reason: `両方の${label}を合わせると、読めない形になります` };
  }
  if (same(rule, value, ours)) return { side: "ours", reason: `${label}を足し合わせると、この端末の側と同じになります` };
  if (same(rule, value, theirs)) return { side: "theirs", reason: `${label}を足し合わせると、別の環境の側と同じになります` };
  return {
    side: "merged",
    text: formatJsonForFile(value, detectJsonFileFormat(new TextEncoder().encode(input.ours))),
    reason: `${label}を、両方の分とも合わせました`,
  };
}

/** 1つの欄。片側だけが変えたならその側 */
function pickField(
  field: string,
  base: Json | undefined,
  ours: Json,
  theirs: Json,
  settle: Settle | undefined,
  reason: string
): PickedEntry {
  const b = base?.[field];
  const o = ours[field];
  const t = theirs[field];
  if (sameValue(o, t) || sameValue(b, t)) return { kind: "value", value: o };
  if (sameValue(b, o)) return { kind: "value", value: t };
  // 片側が消して片側が変えた欄は、どちらの意図か言えない
  if (o === undefined || t === undefined) return { kind: "conflict", reason };
  const settled = settle?.(field, ours, theirs);
  return settled ? { kind: "value", value: settled.value } : { kind: "conflict", reason };
}

function mergeList(
  rule: LedgerRule,
  list: ListRule,
  baseValue: unknown,
  oursRaw: Json,
  theirsRaw: Json,
  field: string
): PickedEntry {
  const o = oursRaw[field] ?? [];
  const t = theirsRaw[field] ?? [];
  const b = baseValue ?? [];
  if (!Array.isArray(o) || !Array.isArray(t) || !Array.isArray(b)) {
    return { kind: "conflict", reason: `${rule.label}の「${field}」の形が違います` };
  }
  // 欄の無い側に、空の並びを足さない
  const keep = (value: unknown[]): PickedEntry => ({
    kind: "value",
    value: value.length === 0 && (oursRaw[field] === undefined || theirsRaw[field] === undefined) ? undefined : value,
  });
  if (list.kind === "history") return keep(mergeSameCounts(b, o, t));

  const base = byKeyOf(list, b);
  const ours = byKeyOf(list, o);
  const theirs = byKeyOf(list, t);
  if (!base || !ours || !theirs) {
    return { kind: "conflict", reason: `${rule.label}に、同じ${list.label}が2件あります` };
  }
  const merged = mergeByKey(base, ours, theirs, (one) => pickItem(rule, list, one, oursRaw, theirsRaw));
  if (merged.kind === "conflict") return merged;
  if (!list.ordered) return keep([...merged.entries.values()]);

  // 並びに意味がある一覧は、新しく読んだ側の順を主にし、もう片側だけの件を隣のあとへ入れる
  const [main, other] = newestFirst(oursRaw, ours, theirsRaw, theirs);
  const left = (side: ReadonlyMap<string, unknown>) => [...side.keys()].filter((key) => merged.entries.has(key));
  return keep(
    mergeOrdered(left(other), left(main), (key) => key, (_before, now) => now).map((key) => merged.entries.get(key))
  );
}

/** 鍵 → 件。鍵の無い件（このバージョンの知らない形）は中身を鍵にする。同じ鍵が2件あれば undefined */
function byKeyOf(list: Extract<ListRule, { kind: "keyed" }>, items: readonly unknown[]): Map<string, unknown> | undefined {
  const out = new Map<string, unknown>();
  for (const item of items) {
    const key = (isRecord(item) ? list.keyOf(item) : undefined) ?? `?${stableText(item)}`;
    if (out.has(key)) return undefined;
    out.set(key, item);
  }
  return out;
}

function pickItem(
  rule: LedgerRule,
  list: Extract<ListRule, { kind: "keyed" }>,
  { b, o, t }: { b: unknown; o: unknown; t: unknown },
  oursRaw: Json,
  theirsRaw: Json
): PickedEntry {
  if (sameValue(o, t) || sameValue(b, t)) return { kind: "value", value: o };
  if (sameValue(b, o)) return { kind: "value", value: t };
  if (!isRecord(o) || !isRecord(t)) {
    return { kind: "conflict", reason: `${rule.label}の同じ${list.label}を、片方では外し、もう片方では書き換えています` };
  }
  // 件に読んだ時刻が無い一覧（マガジンの並び）は、ファイルの読んだ時刻で見る
  const settle: Settle | undefined =
    list.settle &&
    ((field) => list.settle?.(field, { readAt: oursRaw.readAt, ...o }, { readAt: theirsRaw.readAt, ...t }));
  const item: Json = {};
  for (const field of new Set([...Object.keys(o), ...Object.keys(t)])) {
    const picked = pickField(field, isRecord(b) ? b : undefined, o, t, settle, `${rule.label}の同じ${list.label}の「${field}」が、両方で違います`);
    if (picked.kind === "conflict") return picked;
    if (picked.value !== undefined) item[field] = picked.value;
  }
  return { kind: "value", value: item };
}

type Side = ReadonlyMap<string, unknown>;

/** 新しく読んだ側を先に返す。時刻で言えなければ中身の字で決める（2台のどちらで合わせても同じ並びになる） */
function newestFirst(oursRaw: Json, ours: Side, theirsRaw: Json, theirs: Side): [Side, Side] {
  const latest = (raw: Json, side: Side): number =>
    Math.max(0, ...[raw, ...side.values()].map((item) => (isRecord(item) ? (timeOf(item.readAt) ?? 0) : 0)));
  const o = latest(oursRaw, ours);
  const t = latest(theirsRaw, theirs);
  const oursFirst = o === t ? stableText([...ours.keys()]) >= stableText([...theirs.keys()]) : o > t;
  return oursFirst ? [ours, theirs] : [theirs, ours];
}

/** 同じ中身か。並びに意味の無い一覧は、並びの違いを違いと読まない（書き直しが2台の間を行き来する） */
function same(rule: LedgerRule, left: Json, right: Json): boolean {
  const shape = (raw: Json): Json => {
    const out: Json = { ...raw };
    for (const [field, list] of Object.entries(rule.lists)) {
      const value = out[field];
      if (!Array.isArray(value) || (list.kind === "keyed" && list.ordered)) continue;
      out[field] = value.map(stableText).sort();
    }
    return out;
  };
  return sameValue(shape(left), shape(right));
}
