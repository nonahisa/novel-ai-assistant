import { foldAddedSites, parsePostingLedger, POSTING_FILE, POSTING_SCHEMA_VERSION, postingEpisodeKey } from "../models/posting";
import { unfoldAddedSites } from "../models/postingAddedSites";
import { parseEpisodeFileName } from "./episodeParser";
import { isRecord } from "./isRecord";
import { parseRecord, sameValue, stableText, timeOf } from "./jsonCompare";
import { detectJsonFileFormat, formatJsonForFile } from "./jsonFileFormat";
import { mergeByKey, mergeSameCounts, type PickedEntry } from "./keyedListMerge";
import {
  mergeOrdered,
  NOTE_ARTICLES_FILE,
  NOTE_LIBRARY_SCHEMA_VERSION,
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

/**
 * 両側で違う欄の決め方。**片側だけが変えた欄でも、先にこれへ訊く**——読んだ値と読んだ時刻は組なので、
 * 値は片側・時刻はもう片側、とばらばらに採らない。undefined なら、ふつうの見方（片側だけの変更はその側、
 * 両側の変更は作者へ）に任せる
 */
type Settle = (field: string, ours: Json, theirs: Json) => { value: unknown } | undefined;

type ListRule =
  /** 鍵で1件に決まる一覧。両側が同じ件を変えていれば、欄ごとに合わせる */
  | {
      kind: "keyed";
      label: string;
      keyOf: (item: Json) => string | undefined;
      settle?: Settle;
      /** 件を丸ごと決める（両側が変えた件だけに訊く） */
      whole?: (ours: Json, theirs: Json) => Json | undefined;
      ordered?: true;
    }
  /** 足すだけの履歴。同じ中身の件は1件とみなす */
  | { kind: "history" };

interface LedgerRule {
  label: string;
  /** この製品の知っている形の番号。違う形は、書き直すと欄の意味を取り違えるので合わせない */
  schemaVersion: string;
  parse(raw: unknown): unknown;
  /** ファイルの形 → 比べる形。形の番号を見るより先に通す */
  open?(raw: Json): Json;
  /** 比べる形 → ファイルの形 */
  close?(value: Json): Json;
  lists: Readonly<Record<string, ListRule>>;
  /** 一覧のほかの欄 */
  settle?: Settle;
  /** 合わせてはいけない形なら、そのわけを返す。分かれる前の版が無ければ、空の版から見る */
  refuse?(base: Json, ours: Json, theirs: Json): string | undefined;
  /** 合わせたあとの始末（一覧と一覧の関わり） */
  finish?(merged: Json, sides: { base: Json | undefined; ours: Json; theirs: Json }): Json;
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
    // 片側にしか無い欄（一覧の画面だけに出る日付など）は、ふつうの見方で残す
    if (!fields.includes(field) || ours[field] === undefined || theirs[field] === undefined) return undefined;
    if (ours[field] === "") return { value: theirs[field] };
    if (theirs[field] === "") return { value: ours[field] };
    const which = newer(ours.readAt, theirs.readAt);
    return which && { value: (which === "a" ? ours : theirs)[field] };
  };

/** サイトから届いた事柄は、欄ごとに日時（`tagsAt` など）を持つ */
const byOwnTime: Settle = (field, ours, theirs) => {
  if (ours[field] === undefined || theirs[field] === undefined) return undefined;
  const stamp = field.endsWith("At") ? field : `${field}At`;
  const which = newer(ours[stamp], theirs[stamp]);
  return which && { value: (which === "a" ? ours : theirs)[field] };
};

/**
 * 同じ話の記録が両側に在るとき。「使い始める前に出していた話」「もう出している」の印
 * （`importedBaseline`）の日時は、答えた時刻でしかない。印どうしは早いほう、片方が実際の投稿なら
 * そちらを採り、印の側だけが持つ欄（番号など）を足す。実際の投稿どうしで日時や番号が違えば決めない
 */
const wholePost = (ours: Json, theirs: Json): Json | undefined => {
  const marked = [ours, theirs].filter((post) => post.importedBaseline === true);
  if (marked.length === 0) return undefined;
  const real = [ours, theirs].find((post) => post.importedBaseline !== true);
  const { importedBaseline: _mark, answeredAlone: _alone, ...held } = real === ours ? theirs : ours;
  const [main, other] = real ? [real, held] : newer(ours.postedAt, theirs.postedAt) === "a" ? [theirs, ours] : [ours, theirs];
  for (const field of Object.keys(main)) {
    if (field === "postedAt" || other[field] === undefined || sameValue(other[field], main[field])) continue;
    return undefined;
  }
  // 「ここまで出した」の印と「この話は出した」の答えが並んだら、弱いほう（次の話の根拠にしない）
  return { ...other, ...main };
};

const bySite = (item: Json): string | undefined => text(item.site);
const byId = (item: Json): string | undefined => text(item.id);

/** 投稿・出し直しの記録の鍵。サイトと話（合本は話数か並び順も） */
function recordKeyOf(item: Json): string | undefined {
  const site = bySite(item);
  const episodePath = text(item.episodePath);
  if (!site || !episodePath) return undefined;
  const chapter = typeof item.chapter === "number" ? item.chapter : undefined;
  const order = typeof item.order === "number" ? item.order : undefined;
  return `${site}\u0000${postingEpisodeKey(
    chapter === undefined && order === undefined ? episodePath : { episodePath, chapter: chapter ?? null, order }
  )}`;
}

const POSTING_RULE: LedgerRule = {
  label: "投稿の記録",
  schemaVersion: POSTING_SCHEMA_VERSION,
  parse: parsePostingLedger,
  open: foldAddedSites,
  close: unfoldAddedSites,
  lists: {
    sites: { kind: "keyed", label: "投稿先", keyOf: bySite },
    siteProfiles: { kind: "keyed", label: "サイトの作品情報", keyOf: bySite },
    posts: {
      kind: "keyed",
      label: "投稿した話",
      keyOf: recordKeyOf,
      whole: wholePost,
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
    // 一覧と見比べて決めるので、ここでは決めない（`finish` の `nothingPosted`）
    if (field === "nothingPostedYet") return { value: undefined };
    if (!isRecord(o) || !isRecord(t)) return undefined;
    if (field === "completion") {
      const which = newer(o.setAt, t.setAt);
      return which && { value: which === "a" ? o : t };
    }
    return undefined;
  },
  refuse: (base, ours, theirs) => {
    const [mine, other] = [changedRecords(base, ours), changedRecords(base, theirs)];
    // **話数で呼ぶ話は、両側が記録を変えていれば決めない。** 話の差し込み・削除・入れ替えで、同じファイル名が
    // 別の話を指すようになる。記録の無い話だけがずれた回は、記録を見ても分からない（公開した話が
    // 「まだ」になり、2本目を出させる）
    if (mine.some(isCounted) && other.some(isCounted) && !sameValue(mine.map(stableText).sort(), other.map(stableText).sort())) {
      return "両方で投稿の記録を変えています。話の差し込みなどで番号がずれていると、別の話の記録になるため決められません";
    }
    // 日付や題で呼ぶ話はずれない。ただし、消して同じ名前で作り直した・名前を変えた話に、もう片側の記録は付けない
    const touches = (records: readonly Json[], key: string) => records.some((record) => recordKeyOf(record) === key);
    return replacedPosts(base, ours).some((key) => touches(other, key)) || replacedPosts(base, theirs).some((key) => touches(mine, key))
      ? "同じ名前の話を、片方では別の投稿にしていて、もう片方でも記録を変えています"
      : undefined;
  },
  finish: (merged, sides) => {
    const { nothingPostedYet: _answered, ...rest } = merged;
    const answered = nothingPosted(merged, sides);
    return answered ? { ...rest, nothingPostedYet: answered } : rest;
  },
};

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const recordsOf = (raw: Json): Json[] => [...listOf(raw.posts), ...listOf(raw.revisions)].filter(isRecord);

/** 分かれる前から、足した・無くなった・変わった投稿と出し直しの記録（前と後の両方） */
function changedRecords(base: Json, side: Json): Json[] {
  const before = recordsOf(base);
  const after = recordsOf(side);
  const missingIn = (from: readonly Json[], other: readonly Json[]): Json[] => {
    const held = new Set(other.map(stableText));
    return from.filter((record) => !held.has(stableText(record)));
  };
  return [...missingIn(before, after), ...missingIn(after, before)];
}

/** 話数で呼ぶ話の記録か（合本の中の1話も。日付は話数ではない） */
function isCounted(record: Json): boolean {
  const name = segmentsOf(text(record.episodePath) ?? "").at(-1) ?? "";
  return (
    typeof record.chapter === "number" || typeof record.order === "number" || parseEpisodeFileName(name).chapterStart !== null
  );
}

/** 片側で無くなったか、別の投稿（日時か番号が違う）に替わった記録の鍵 */
function replacedPosts(base: Json, side: Json): string[] {
  const now = new Map(listOf(side.posts).filter(isRecord).map((post) => [recordKeyOf(post), post]));
  return listOf(base.posts).filter(isRecord).flatMap((post) => {
    const key = recordKeyOf(post);
    const held = now.get(key);
    const same =
      held !== undefined &&
      held.postedAt === post.postedAt &&
      (post.siteEpisodeId === undefined || held.siteEpisodeId === post.siteEpisodeId);
    return key === undefined || same ? [] : [key];
  });
}

/**
 * 「まだ1話も出していない」の答え。**これが残ると、訊かずに新しい話として出す**ので、サイトごとに
 * 分かれる前から見て合わせ、記録の在るサイトと投稿先に無いサイトの分は落とす（`withSites` と同じ）
 */
function nothingPosted(merged: Json, sides: { base: Json | undefined; ours: Json; theirs: Json }): Json | undefined {
  const answerOf = (raw: Json | undefined): Json => (isRecord(raw?.nothingPostedYet) ? raw.nothingPostedYet : {});
  const [base, ours, theirs] = [answerOf(sides.base), answerOf(sides.ours), answerOf(sides.theirs)];
  const sitesOf = (list: unknown) => new Set(listOf(list).map((item) => (isRecord(item) ? item.site : undefined)));
  const posted = sitesOf(merged.posts);
  const registered = sitesOf(merged.sites);
  const [before, o, t] = [base, ours, theirs].map((answer) => new Set(listOf(answer.sites)));
  const sites = [...new Set([...o, ...t])].filter(
    (site) => (before.has(site) ? o.has(site) && t.has(site) : true) && !posted.has(site) && registered.has(site)
  );
  if (sites.length === 0) return undefined;
  const latest = newer(ours.answeredAt, theirs.answeredAt) === "b" || ours.answeredAt === undefined ? theirs : ours;
  // 並びで行き来しないように、決まった順にする
  return { ...latest, sites: sites.sort() };
}

const noteArticleFields = byReadAt(["title", "listDate", "publishedAt", "cover", "readAt"]);

/**
 * 保存した画像の組（`images`）は、両方の分を残す。片側に寄せると、もう片側で保存した画像の記事を次に取り込んだ
 * とき「中身が違う」になる。同じアドレスで道が違えば、新しく読んだ側（言えなければ字の順で、2台で同じほう）
 */
const articleSettle: Settle = (field, ours, theirs) => {
  if (field !== "images") return noteArticleFields(field, ours, theirs);
  if (!Array.isArray(ours.images) || !Array.isArray(theirs.images)) return undefined;
  const which = newer(ours.readAt, theirs.readAt);
  const keyOf = (item: unknown): string => (isRecord(item) ? text(item.url) : undefined) ?? stableText(item);
  const merged = new Map<string, unknown>();
  for (const [side, items] of [["a", ours.images], ["b", theirs.images]] as const) {
    for (const item of items as unknown[]) {
      const key = keyOf(item);
      const held = merged.get(key);
      const wins = held === undefined || (which ? which === side : stableText(item) < stableText(held));
      if (wins) merged.set(key, item);
    }
  }
  // 並びに意味は無い。2台のどちらで合わせても同じ中身になるように、決まった順にする
  return { value: [...merged].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, item]) => item) };
};

const NOTE_ARTICLES_RULE: LedgerRule = {
  label: "note の記事の一覧",
  schemaVersion: NOTE_LIBRARY_SCHEMA_VERSION,
  parse: readNoteArticles,
  lists: {
    articles: {
      kind: "keyed",
      label: "記事",
      keyOf: byId,
      ordered: true,
      settle: articleSettle,
    },
    // エクスポートから入れた下書きの場所。片側が消えると、もう一度取り込んだときに2本目ができる
    drafts: { kind: "keyed", label: "下書き", keyOf: byId, ordered: true, settle: byReadAt(["path", "readAt"]) },
  },
};

const NOTE_MAGAZINE_RULE: LedgerRule = {
  label: "マガジンの並び",
  schemaVersion: NOTE_LIBRARY_SCHEMA_VERSION,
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

/** マガジンの並びとして読めるか。作者が別の用で置いた `マガジン/*.json` を、機械の決まりで片づけない */
export function isNoteMagazineText(source: string): boolean {
  try {
    readNoteMagazine(parseRecord(source));
    return true;
  } catch {
    return false;
  }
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
    const written = parseRecord(source);
    if (!written) return undefined;
    let raw = written;
    try {
      raw = rule.open?.(written) ?? written;
      // 読めるかの線引きは、製品が読むときと同じ関数に任せる
      rule.parse(raw);
    } catch {
      return undefined;
    }
    return raw;
  };
  const ours = read(input.ours);
  const theirs = read(input.theirs);
  if (!ours || !theirs || ours.schemaVersion !== rule.schemaVersion || theirs.schemaVersion !== rule.schemaVersion) {
    return { side: "conflict", reason: `${label}を読み込めない（形式が違うか、新しいバージョンで書かれている）ため、足し合わせられません` };
  }
  if (same(rule, ours, theirs)) return { side: "ours", reason: `${label}は、両方とも同じ内容です` };
  const base = input.base === undefined ? undefined : read(input.base);
  if (input.baseUnreadable === true || (input.base !== undefined && !base)) {
    return {
      side: "conflict",
      reason: `分かれる前の${label}を読み込めないため、片方にしか無い項目が、足したものか外したものかを決められません`,
    };
  }

  const refused = rule.refuse?.(base ?? {}, ours, theirs);
  if (refused) return { side: "conflict", reason: refused };

  const merged: Json = {};
  for (const field of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    const list = Object.prototype.hasOwnProperty.call(rule.lists, field) ? rule.lists[field] : undefined;
    const picked = list
      ? mergeList(rule, list, base?.[field], ours, theirs, field)
      : pickField(field, base, ours, theirs, rule.settle, `${label}の「${field}」が両方で違います`);
    if (picked.kind === "conflict") return { side: "conflict", reason: picked.reason };
    if (picked.value !== undefined) merged[field] = picked.value;
  }
  const value = rule.finish ? rule.finish(merged, { base, ours, theirs }) : merged;
  try {
    rule.parse(value);
  } catch {
    return { side: "conflict", reason: `両方の${label}を合わせると、読み込めない形式になります` };
  }
  if (same(rule, value, ours)) return { side: "ours", reason: `${label}を足し合わせると、この端末の側と同じになります` };
  if (same(rule, value, theirs)) return { side: "theirs", reason: `${label}を足し合わせると、別の環境の側と同じになります` };
  return {
    side: "merged",
    text: formatJsonForFile(rule.close?.(value) ?? value, detectJsonFileFormat(new TextEncoder().encode(input.ours))),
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
  if (sameValue(o, t)) return { kind: "value", value: o };
  const settled = settle?.(field, ours, theirs);
  if (settled) return { kind: "value", value: settled.value };
  if (sameValue(b, t)) return { kind: "value", value: o };
  if (sameValue(b, o)) return { kind: "value", value: t };
  return { kind: "conflict", reason };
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
  const whole = list.whole?.(o, t);
  if (whole) return { kind: "value", value: whole };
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
