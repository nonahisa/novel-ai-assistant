import { isRecord } from "./isRecord";
import { parseRecord, sameValue, stableText, timeOf } from "./jsonCompare";
import { detectJsonFileFormat, formatJsonForFile } from "./jsonFileFormat";

/**
 * 1ファイルに一覧を持つ作者の設定（指摘対象外の語など）を、件の鍵ごとに足し合わせる
 * （設計書5.5.18。2026-12-24）。**純粋関数だけ。** どのファイルに使うかは `settingsConflictRule.ts`。
 *
 * 項目の単位で見る合わせ方（`mergeFields`）では、一覧は1つの欄なので、両側が1件ずつ足しただけで
 * 「両方で違う」になる。どちらを残すか訊くと、選ばなかった側で足した件がファイルから落ちていた。
 *
 * **使ってよいのは、件どうしが独立していて、足した・外したが鍵だけで決まる一覧だけ。** 並びに意味が
 * ある一覧（章立て）や、同じ鍵が別の物を指しうる一覧（連番の鍵を振る追加項目）に使うと、訊かれない
 * まま作者の決めと違う中身になる。
 *
 * 守ることは2つ。**作者が外した件を黙って戻さない**ことと、**足した件を黙って消さない**こと。
 * どちらになるかを言えないものは、決めずに作者へ回す。モバイル版も同じ決まりで合わせるので、
 * 直すときは例（`test/fixtures/keepWordMergeCases.json`）ごと両方へ写す。
 */
export interface KeyedListRule {
  /** 作者に見せる理由の文での呼び名（「指摘対象外の語」） */
  label: string;
  /** 一覧の入っている欄 */
  listField: string;
  /** この製品の知っている形の番号。これより新しい形は、書き直すと古い形へ戻るので合わせない */
  schemaVersion: number;
  /** 製品が読むときと同じ関数。読めるかどうかの線引きを、ここで別に持たない（読めなければ投げる） */
  parse(raw: unknown): unknown;
  /** 効いている件の鍵。製品が読み飛ばす件なら undefined */
  keyOf(entry: unknown): string | undefined;
  /** 足した・決めた時刻の欄。両側が違う中身にした同じ件は、新しいほうを採る */
  timeField: string;
  /**
   * 中身を比べる形。無ければ生のまま比べる。製品が書き直すときに変わる分（空の欄・前後の空白）を
   * 違いに数えると、片側で外した件が「もう片側で書き換えた」ことになって訊いてしまう
   */
  shapeOf?(entry: unknown): unknown;
  /**
   * 鍵のほかに効くもの（表記の決めごとの「揃える先」）。**これが両側で違えば、新しいほうを採らずに訊く。**
   * 無い一覧は、鍵が同じなら効き方は同じで、違うのは作者が読むための写しだけである
   */
  effectOf?(entry: unknown): unknown;
}

export type KeyedListDecision =
  | { side: "ours" | "theirs"; reason: string }
  /** 両側を合わせた中身。改行と字下げは、この端末の側の形で組んである */
  | { side: "merged"; text: string; reason: string }
  | { side: "conflict"; reason: string; fields?: string[] };

/** 一覧の1つの版。件は**生のまま**持つ（知らない欄を落とさないため） */
interface ListSide {
  raw: Record<string, unknown>;
  /** 効いている件（鍵 → 生の件） */
  entries: Map<string, unknown>;
  /** 製品が読み飛ばす件（鍵の無い件・同じ鍵の2件目）。生のまま */
  skipped: unknown[];
}

/**
 * どちらを残すか、合わせるかを決める。
 *
 * @param input `baseUnreadable` は、分かれる前の版が**あると分かっているのに**中身を取り出せなかった
 *   印（`base` は渡さない）。無いのとは違う——和を取ると、片側で外した件が黙って戻りうる
 */
export function decideKeyedList(
  rule: KeyedListRule,
  input: { base?: string; baseUnreadable?: boolean; ours: string; theirs: string }
): KeyedListDecision {
  const { label } = rule;
  const ours = readSide(rule, input.ours);
  const theirs = readSide(rule, input.theirs);
  if (!ours || !theirs) {
    // 新しい版の製品が書いた形も、ここへ来る。書き直すと古い形へ戻してしまう
    return {
      side: "conflict",
      reason:
        `${label}の記録を読み込めない（形式が違うか、新しいバージョンで書かれている）ため、` +
        "足し合わせられません",
    };
  }
  // 並びだけの違いは、書き直さない。2台が別々に合わせると足した分の並びが逆になり、
  // それを違いと読むと、書き直した中身が端末の間で行き来する
  if (sameSide(rule, ours, theirs)) {
    return { side: "ours", reason: `${label}の記録は、両方とも同じ内容です` };
  }

  const base = input.base === undefined ? undefined : readSide(rule, input.base);
  if (input.baseUnreadable === true || (input.base !== undefined && !base)) {
    return {
      side: "conflict",
      reason:
        "分かれる前の記録を読み込めないため、片方にしか無い登録が、" +
        "足したものか外したものかを決められません",
    };
  }

  const merged = mergeSides(rule, base, ours, theirs);
  if (merged.kind === "conflict") return { side: "conflict", reason: merged.reason };
  if (sameSide(rule, merged.side, ours)) {
    return {
      side: "ours",
      reason: `${label}の登録を足し合わせると、この端末の側と同じになります`,
    };
  }
  if (sameSide(rule, merged.side, theirs)) {
    return {
      side: "theirs",
      reason: `${label}の登録を足し合わせると、別の環境の側と同じになります`,
    };
  }
  return {
    side: "merged",
    text: formatJsonForFile(
      merged.side.raw,
      detectJsonFileFormat(new TextEncoder().encode(input.ours))
    ),
    reason: `${label}の登録を、両方の分とも合わせました`,
  };
}

/**
 * 字の欄の、空・前後の空白・字でない値を、「欄が無い」と同じにして比べる形（`shapeOf` の部品）。
 * 製品は読むときにこの形へ揃え、1件足すだけで全部の件をその形で書き直す
 */
export function textFieldsShape(entry: unknown, fields: readonly string[]): unknown {
  if (!isRecord(entry)) return entry;
  const shape: Record<string, unknown> = { ...entry };
  for (const field of fields) {
    const value = shape[field];
    const text = typeof value === "string" ? value.trim() : "";
    if (text) shape[field] = text;
    else delete shape[field];
  }
  return shape;
}

/** 読む。読めない・形が違う・この製品の知らない新しい形なら undefined（直さない） */
function readSide(rule: KeyedListRule, text: string): ListSide | undefined {
  const raw = parseRecord(text);
  if (!raw) return undefined;
  const version = raw.schemaVersion;
  if (
    version !== undefined &&
    (typeof version !== "number" || version > rule.schemaVersion)
  ) {
    return undefined;
  }
  try {
    rule.parse(raw);
  } catch {
    return undefined;
  }
  const list = raw[rule.listField];
  if (!Array.isArray(list)) return undefined;
  // 中身は**生の件**から取る。`parse` の答えは、知らない欄を別に分けている
  const entries = new Map<string, unknown>();
  const skipped: unknown[] = [];
  for (const entry of list as unknown[]) {
    const key = rule.keyOf(entry);
    if (key === undefined || entries.has(key)) skipped.push(entry);
    else entries.set(key, entry);
  }
  return { raw, entries, skipped };
}

function sameEntry(rule: KeyedListRule, left: unknown, right: unknown): boolean {
  return sameValue(shapeOf(rule, left), shapeOf(rule, right));
}

function shapeOf(rule: KeyedListRule, entry: unknown): unknown {
  return entry === undefined || !rule.shapeOf ? entry : rule.shapeOf(entry);
}

/** 件の並びを問わず、同じ中身か（効いている件と読み飛ばした件の別は見る） */
function sameSide(rule: KeyedListRule, left: ListSide, right: ListSide): boolean {
  const shape = (side: ListSide) => [
    { ...side.raw, [rule.listField]: null },
    [...side.entries.values()].map((entry) => stableText(shapeOf(rule, entry))).sort(),
    side.skipped.map(stableText).sort(),
  ];
  return sameValue(shape(left), shape(right));
}

/** 1件の決めた答え。`value` が undefined なら、外したまま */
export type PickedEntry = { kind: "value"; value: unknown } | { kind: "conflict"; reason: string };

/**
 * 鍵ごとに決めて並べる。並びは 分かれる前の順 → この端末で足した分 → 相手が足した分。
 * 決められない件が1つでもあれば、全体を決めない。設定資料の中の並び（`recordFieldMerge.ts`）も使う
 */
export function mergeByKey(
  base: ReadonlyMap<string, unknown> | undefined,
  ours: ReadonlyMap<string, unknown>,
  theirs: ReadonlyMap<string, unknown>,
  pick: (one: { b: unknown; o: unknown; t: unknown }) => PickedEntry
): { kind: "merged"; entries: Map<string, unknown> } | { kind: "conflict"; reason: string } {
  const entries = new Map<string, unknown>();
  for (const key of new Set([...(base?.keys() ?? []), ...ours.keys(), ...theirs.keys()])) {
    const settled = pick({ b: base?.get(key), o: ours.get(key), t: theirs.get(key) });
    if (settled.kind === "conflict") return settled;
    if (settled.value !== undefined) entries.set(key, settled.value);
  }
  return { kind: "merged", entries };
}

/** 分かれる前から両側がそれぞれ何を変えたかを、鍵ごとに見て合わせる。分かれる前が無ければ和 */
function mergeSides(
  rule: KeyedListRule,
  base: ListSide | undefined,
  ours: ListSide,
  theirs: ListSide
): { kind: "merged"; side: ListSide } | { kind: "conflict"; reason: string } {
  const byKey = mergeByKey(base?.entries, ours.entries, theirs.entries, (one) => pickEntry(rule, one));
  if (byKey.kind === "conflict") return byKey;
  const { entries } = byKey;

  const skipped = mergeSameCounts(base?.skipped ?? [], ours.skipped, theirs.skipped);
  // 外した件の2件目が残ると、次に読んだとき1件目として効き直す。分かれる前からあった
  // 2件目は一緒に外れているので、ここに来るのは外さなかった側が足し引きしたもの
  const revived = skipped.some((entry) => {
    const key = rule.keyOf(entry);
    return key !== undefined && !entries.has(key);
  });
  if (revived) return { kind: "conflict", reason: removedAndChanged(rule) };

  const raw: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(ours.raw), ...Object.keys(theirs.raw)])) {
    if (key === rule.listField) {
      raw[key] = [...entries.values(), ...skipped];
      continue;
    }
    const b = base?.raw[key];
    const o = ours.raw[key];
    const t = theirs.raw[key];
    let value: unknown;
    // 分かれる前が無いときは b が undefined なので、片方にしか無い欄はある側が残る
    if (sameValue(o, t) || sameValue(b, t)) value = o;
    else if (sameValue(b, o)) value = t;
    else {
      return { kind: "conflict", reason: `${rule.label}の記録の「${key}」が両方で違います` };
    }
    // 片側で消した欄は、消えたままにする
    if (value !== undefined) raw[key] = value;
  }
  return { kind: "merged", side: { raw, entries, skipped } };
}

const removedAndChanged = (rule: KeyedListRule): string =>
  `${rule.label}の同じ登録を、片方では外し、もう片方では書き換えています`;

/** 同じ鍵の1件の決め方 */
function pickEntry(
  rule: KeyedListRule,
  { b, o, t }: { b: unknown; o: unknown; t: unknown }
): PickedEntry {
  if (sameEntry(rule, o, t) || sameEntry(rule, b, t)) return { kind: "value", value: o };
  if (sameEntry(rule, b, o)) return { kind: "value", value: t };
  if (o === undefined || t === undefined) {
    return { kind: "conflict", reason: removedAndChanged(rule) };
  }
  if (rule.effectOf && !sameValue(rule.effectOf(o), rule.effectOf(t))) {
    return { kind: "conflict", reason: `${rule.label}の同じ登録を、両方で違う内容に決めています` };
  }
  // 両側が違う中身にした。効き方は同じで、違うのは作者が読むための写しなので、新しいほうでよい。
  // 手で直した跡などで時刻を比べられなければ訊く
  const oursAt = isRecord(o) ? timeOf(o[rule.timeField]) : undefined;
  const theirsAt = isRecord(t) ? timeOf(t[rule.timeField]) : undefined;
  if (oursAt === undefined || theirsAt === undefined || oursAt === theirsAt) {
    return {
      kind: "conflict",
      reason: `${rule.label}の同じ登録の内容が両方で違い、どちらが新しいか決められません`,
    };
  }
  return { kind: "value", value: oursAt > theirsAt ? o : t };
}

/**
 * 鍵の無い件（読み飛ばした件・足すだけの履歴）を合わせる。鍵で見分けられないので、**同じ中身の件数**で見る。
 * 片側だけが増減したならその件数、両側とも変えたなら多いほう（消さない側）
 */
export function mergeSameCounts(
  base: readonly unknown[],
  ours: readonly unknown[],
  theirs: readonly unknown[]
): unknown[] {
  const count = (items: readonly unknown[], text: string) =>
    items.filter((item) => stableText(item) === text).length;
  const merged: unknown[] = [];
  const seen = new Set<string>();
  for (const item of [...base, ...ours, ...theirs]) {
    const text = stableText(item);
    if (seen.has(text)) continue;
    seen.add(text);
    const b = count(base, text);
    const o = count(ours, text);
    const t = count(theirs, text);
    const keep = b === o ? t : b === t ? o : Math.max(o, t);
    for (let i = 0; i < keep; i++) merged.push(item);
  }
  return merged;
}
