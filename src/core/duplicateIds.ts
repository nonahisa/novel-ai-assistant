import { parseAbility } from "../models/ability";
import { parseCharacter } from "../models/character";
import { parseForeshadow } from "../models/foreshadow";
import { parseLocation } from "../models/location";
import { parseOrganization } from "../models/organization";
import { parseWorldItem } from "../models/world";
import { hashText } from "./hash";
import { isRecord } from "./isRecord";
import { jsonStringTokens, type JsonStringToken } from "./jsonStringTokens";

/**
 * 同じ番号の資料が2つ以上できたときの直し方（設計書5.5.5.1。作者の答え 2026-12-23）。
 *
 * 番号は「在るものの最大＋1」で付けるので、2台のパソコン（やモバイル版）で別々に1件ずつ足すと
 * 同じ番号のファイルが2つできる。ここは、その**決め方だけ**を持つ：重なりの見つけ方・
 * どちらがあとか・空いた番号・その番号を指す記録の洗い出し・書き換えの計画。
 *
 * **`vscode` にもファイルにも触らない。** モバイル版が同じ関数を借りる。読み書きは
 * `duplicateIdStore.ts`、作者に訊くのは `features/duplicateIdRepair.ts`。
 *
 * 守ること：
 * - **どちらの記録かを機械で決めない。** 名前の一致は、並べるときの手がかりとして返すだけ
 * - **番号と、選ばれた参照の文字列だけを替える**（`jsonStringTokens`）。`authorNotes` などの
 *   文の中に番号が書いてあっても触らない（決まった欄だけを参照と見る）
 */

/* ── 資料の種類 ───────────────────────────────────── */

export interface DuplicateIdKind {
  /** 設定フォルダーの下の置き場。種類の見分けにも使う */
  readonly directory: string;
  readonly prefix: string;
  /** 作者に見せる種類の名前 */
  readonly label: string;
  readonly parse: (raw: unknown) => { id: string };
}

/** 1件1ファイルで持つ資料の全部。`SettingsStore`・`CharacterStore` の置き場と揃える */
export const DUPLICATE_ID_KINDS: readonly DuplicateIdKind[] = [
  { directory: "characters", prefix: "char", label: "人物", parse: parseCharacter },
  { directory: "abilities", prefix: "abil", label: "能力", parse: parseAbility },
  { directory: "organizations", prefix: "org", label: "組織", parse: parseOrganization },
  { directory: "locations", prefix: "loc", label: "場所", parse: parseLocation },
  { directory: "world", prefix: "world", label: "世界観", parse: parseWorldItem },
  { directory: "foreshadows", prefix: "foreshadow", label: "伏線", parse: parseForeshadow },
];

export function duplicateIdKindOf(directory: string): DuplicateIdKind | undefined {
  return DUPLICATE_ID_KINDS.find((kind) => kind.directory === directory);
}

/* ── 読む材料 ─────────────────────────────────────── */

/**
 * 読んだファイル1つ。`path` は `settings/characters/char_013_甲.json`・
 * `aiwriter/voices.json` のように、置き場の名前で始まる `/` 区切りの道
 * （設定フォルダーの名前は作品ごとに違うので、実際の道では持たない）。
 */
export interface DuplicateIdFile {
  readonly path: string;
  readonly text: string;
}

/** 読むフォルダー（`.json` だけ・下の階層は見ない） */
export const DUPLICATE_ID_FOLDERS: readonly string[] = [
  ...DUPLICATE_ID_KINDS.map((kind) => `settings/${kind.directory}`),
  "aiwriter/pending-characters",
  "aiwriter/pending-settings",
  "aiwriter/pending-moves",
  "aiwriter/pending-ledger",
  "aiwriter/voiceCast",
];

/** フォルダーでなく1つずつ読むファイル */
export const DUPLICATE_ID_SINGLE_FILES: readonly string[] = [
  "aiwriter/voices.json",
  "aiwriter/separation-retraction-offered.json",
  "aiwriter/role-rename-offers.json",
  "aiwriter/cache/travel_distance_dismissed.json",
];

interface ParsedFile {
  readonly path: string;
  readonly folder: string;
  readonly name: string;
  readonly text: string;
  /** JSON として読めなければ undefined */
  readonly json: { value: unknown; tokens: JsonStringToken[] } | undefined;
}

function parseFiles(files: readonly DuplicateIdFile[]): ParsedFile[] {
  return files.map((file) => {
    const cut = file.path.lastIndexOf("/");
    let json: ParsedFile["json"];
    try {
      const value: unknown = JSON.parse(
        file.text.charCodeAt(0) === 0xfeff ? file.text.slice(1) : file.text
      );
      json = { value, tokens: jsonStringTokens(file.text) };
    } catch {
      json = undefined;
    }
    return {
      path: file.path,
      folder: file.path.slice(0, cut),
      name: file.path.slice(cut + 1),
      text: file.text,
      json,
    };
  });
}

/* ── 重なりを見つける ─────────────────────────────── */

/** 同じ番号の資料1件。作者が見分けるための中身を添える */
export interface DuplicateIdMember {
  readonly path: string;
  readonly fileName: string;
  /** 名前（伏線は見出し） */
  readonly name: string;
  readonly aliases: readonly string[];
  /** いちばん早く出てくる話。分からなければ null */
  readonly firstChapter: number | null;
  /** 短い説明。無ければ空 */
  readonly summary: string;
  /** 作った時刻。欄が無い・読めないときは null */
  readonly createdAt: number | null;
  /** 記録に書いてある更新の時刻。欄が空・読めないときは null */
  readonly updatedAt: number | null;
  /**
   * 前の直しが途中で止まり、**もう新しい番号の写しが置けている**ときの、その番号。
   * このファイルは写しを作り直さず、回復先へ移すだけでよい。控え（`DuplicateIdRepairNote`）で決める
   */
  readonly copiedAs: { id: string; path: string } | null;
  /** 前の直しで付けると決めた番号。まだ写しが置けていないので、続きでも同じ番号を付ける */
  readonly reservedId: string | null;
}

export interface DuplicateIdGroup {
  readonly kind: DuplicateIdKind;
  readonly id: string;
  readonly members: readonly DuplicateIdMember[];
  /** 前の直しの続きのとき、番号を保つと決めてあるファイル */
  readonly keep?: string;
}

export function groupKey(group: { kind: DuplicateIdKind; id: string }): string {
  return `${group.kind.directory}/${group.id}`;
}

interface RecordFile {
  readonly file: ParsedFile;
  readonly kind: DuplicateIdKind;
  readonly id: string;
}

/** 資料として読めて、ファイル名と番号が合っているもの（`loadAll` が受け付けるものと同じ） */
function recordFilesOf(files: readonly ParsedFile[]): RecordFile[] {
  const records: RecordFile[] = [];
  for (const file of files) {
    const kind = kindOfFolder(file.folder);
    if (!kind || file.name.startsWith("_") || !file.json) continue;
    try {
      const { id } = kind.parse(file.json.value);
      if (file.name !== `${id}.json` && !file.name.startsWith(`${id}_`)) continue;
      records.push({ file, kind, id });
    } catch {
      // 読めない資料は別の失敗として知らせている。ここでは番号の重なりに数えない
    }
  }
  return records;
}

function kindOfFolder(folder: string): DuplicateIdKind | undefined {
  return folder.startsWith("settings/")
    ? duplicateIdKindOf(folder.slice("settings/".length))
    : undefined;
}

export function findDuplicateIds(files: readonly DuplicateIdFile[]): DuplicateIdGroup[] {
  return groupsOf(recordFilesOf(parseFiles(files)));
}

function groupsOf(records: readonly RecordFile[]): DuplicateIdGroup[] {
  const byId = new Map<string, RecordFile[]>();
  for (const record of records) {
    const key = groupKey(record);
    byId.set(key, [...(byId.get(key) ?? []), record]);
  }
  const groups: DuplicateIdGroup[] = [];
  for (const same of byId.values()) {
    if (same.length < 2) continue;
    const { kind, id } = same[0];
    const members = [...same]
      .sort((left, right) => (left.file.path < right.file.path ? -1 : 1))
      .map(memberOf);
    groups.push({ kind, id, members });
  }
  return groups.sort((left, right) => (groupKey(left) < groupKey(right) ? -1 : 1));
}

function memberOf(record: RecordFile): DuplicateIdMember {
  const value = record.file.json?.value;
  const raw = isRecord(value) ? value : {};
  const chapters = Array.isArray(raw.appearedChapters)
    ? raw.appearedChapters.filter((item): item is number => typeof item === "number")
    : typeof raw.plantedChapter === "number"
      ? [raw.plantedChapter]
      : [];
  return {
    path: record.file.path,
    fileName: record.file.name,
    name: textOf(raw.name) || textOf(raw.label) || record.file.name,
    aliases: Array.isArray(raw.aliases)
      ? raw.aliases.filter((item): item is string => typeof item === "string")
      : [],
    firstChapter: chapters.length > 0 ? Math.min(...chapters) : null,
    summary:
      textOf(raw.summary) || textOf(raw.role) || textOf(raw.description) || textOf(raw.note),
    createdAt: timeOf(raw.createdAt),
    updatedAt: timeOf(raw.updatedAt),
    copiedAs: null,
    reservedId: null,
  };
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function timeOf(value: unknown): number | null {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
}

/** 書いてある字がこれより少ない資料は、重なりを見ない（短い決まり文句どうしが「同じ」に見える） */
const MIN_PAIRS_TO_COMPARE = 20;
/** 短いほうの字の並びの、これだけがもう片方にもあれば「重なっている」と見る */
const SAME_TEXT_RATIO = 0.5;

/**
 * 1件の資料を2台で別々に改名したものらしいか（3件以上なら、そういう2件が入っているらしいか）。
 *
 * 1人を2台で別々に改名しても同じ番号のファイルが2つできる。番号を分けると1人が2人に
 * なるので、分ける前に作者に訊く。**ここの答えは、答えを並べる順にだけ使う**（決めるのは作者）。
 */
export function likelySameRecord(
  files: readonly DuplicateIdFile[],
  group: DuplicateIdGroup
): boolean {
  const pairs = new Map(
    parseFiles(
      files.filter((file) => group.members.some((member) => member.path === file.path))
    ).map((file) => [file.path, writtenPairs(file.json?.value)])
  );
  return group.members.some((left, index) =>
    group.members.slice(index + 1).some((right) => {
      // 作った時刻は改名でも変わらない。両方にあれば、いちばん確かな手がかりになる
      if (left.createdAt !== null && right.createdAt !== null) {
        return left.createdAt === right.createdAt;
      }
      return (
        left.name === right.name ||
        left.aliases.includes(right.name) ||
        right.aliases.includes(left.name) ||
        overlaps(pairs.get(left.path) ?? new Set(), pairs.get(right.path) ?? new Set())
      );
    })
  );
}

function overlaps(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return Math.min(left.size, right.size) >= MIN_PAIRS_TO_COMPARE && sharedRatio(left, right) >= SAME_TEXT_RATIO;
}

/** 短いほうの字の並びのうち、もう片方にもある割合。比べる字が無ければ 0 */
function sharedRatio(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let shared = 0;
  for (const pair of small) if (large.has(pair)) shared++;
  return small.size === 0 ? 0 : shared / small.size;
}

/** 資料に書いてある字を、隣どうしの2字ずつにしたもの。番号・時刻・決まった値（英数字）は数えない */
function writtenPairs(value: unknown, found: Set<string> = new Set()): Set<string> {
  if (typeof value === "string") {
    if (/[^\x20-\x7e]/.test(value)) {
      const letters = [...value];
      for (let at = 1; at < letters.length; at++) found.add(letters[at - 1] + letters[at]);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) writtenPairs(item, found);
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) writtenPairs(item, found);
  }
  return found;
}

/**
 * 番号をそのまま使う「先に作ったほう」。**決められなければ undefined**（作者に選んでもらう）。
 *
 * 作った時刻（`createdAt`）が全部にあり、いちばん早いものが1つに決まるときだけ機械で決める。
 * 更新の時刻（`updatedAt`）やファイルの時刻は使わない——git の取り込みや手直しで変わり、
 * 作った順とは限らない。
 */
export function firstMadeMember(group: DuplicateIdGroup): DuplicateIdMember | undefined {
  if (group.keep !== undefined) return group.members.find((member) => member.path === group.keep);
  let first: DuplicateIdMember | undefined;
  let tied = false;
  for (const member of group.members) {
    if (member.createdAt === null) return undefined;
    if (!first || first.createdAt === null || member.createdAt < first.createdAt) {
      first = member;
      tied = false;
    } else if (member.createdAt === first.createdAt) {
      tied = true;
    }
  }
  return tied ? undefined : first;
}

/**
 * 番号の後ろの名前が同じで、**番号だけが違う**資料。
 *
 * 前の直しの控えが無いのにこれがあるなら、その番号はもう付け直してある（ほかのパソコンで
 * 直した、控えが消えた）かもしれない。黙って進めると同じ資料がもう1件できるので、作者に訊く。
 */
export function sameNameElsewhere(
  files: readonly DuplicateIdFile[],
  group: DuplicateIdGroup,
  member: DuplicateIdMember
): DuplicateIdMember[] {
  const tail = member.fileName.slice(group.id.length);
  if (tail === ".json") return [];
  return recordFilesOf(parseFiles(files))
    .filter(
      (record) =>
        record.kind === group.kind &&
        record.id !== group.id &&
        record.file.name.slice(record.id.length) === tail
    )
    .map(memberOf);
}

/* ── 途中で止まった直しの続き ───────────────────────── */

/**
 * 書き始める前に置く控え。「どのファイルを何番にするか」。
 *
 * **続きは中身の一致で見分けない。** 写しの中では、ほかの重なりの番号も一緒に替わって
 * いることがあり、作者が写しを直していることもある。中身で見分けると写しに気づけず、
 * もう1つ番号を付けて同じ資料が2件になる（2026-12-23 に再現した）。
 */
export interface DuplicateIdRepairNote {
  readonly version: 1;
  /**
   * 直しを始めたパソコン（`device.ts` の端末の番号）。控えの置き場まで同期する設定
   * （`novelai.git.syncCache`）だと、ほかのパソコンの控えが届く。自分の続きと取り違えない
   */
  readonly device: string;
  readonly groups: readonly NotedGroup[];
}

export interface NotedGroup {
  readonly directory: string;
  readonly id: string;
  /** 番号を保つファイル */
  readonly keep: string;
  readonly moves: readonly {
    readonly from: string;
    /** 書き始める前の `from` の中身 */
    readonly hash: string;
    readonly newId: string;
    readonly to: string;
  }[];
}

/** 読めない・知らない形なら undefined。**壊れた控えを「無い」と読み替えない**（呼び手が止める） */
export function parseRepairNote(text: string): DuplicateIdRepairNote | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
  if (!isRecord(raw) || raw.version !== 1 || !isText(raw.device) || !Array.isArray(raw.groups)) {
    return undefined;
  }
  const groups: NotedGroup[] = [];
  for (const group of raw.groups as unknown[]) {
    if (!isRecord(group) || !Array.isArray(group.moves)) return undefined;
    const { directory, id, keep } = group;
    if (!isText(directory) || !duplicateIdKindOf(directory) || !isText(id) || !isText(keep)) {
      return undefined;
    }
    const moves: NotedGroup["moves"][number][] = [];
    for (const move of group.moves as unknown[]) {
      if (!isRecord(move)) return undefined;
      const { from, hash, newId, to } = move;
      if (!isText(from) || !isText(hash) || !isText(newId) || !isText(to)) return undefined;
      moves.push({ from, hash, newId, to });
    }
    groups.push({ directory, id, keep, moves });
  }
  return { version: 1, device: raw.device, groups };
}

export interface ResumedRepair {
  readonly groups: readonly DuplicateIdGroup[];
  /** 控えと合わないファイルの名前。1つでもあれば進めない */
  readonly mismatched: readonly string[];
  /** 合わないときに見比べてもらう、元と写し */
  readonly compare: readonly DuplicateIdMember[];
  /** 控えのうち、まだ終わっていない組。空なら控えはもう要らない */
  readonly pending: readonly NotedGroup[];
}

/**
 * 控えに合わせて、重なりに「写しが置けているか」「付けるはずの番号」を書き入れる。
 *
 * 控えといまのファイルが合わなければ `mismatched` に名前を返す。**そのときは直しを進めない**
 * （どれが写しか決められないまま番号を付けると、同じ資料が2件になる）。
 *
 * 写しが1つも置けていないと確かめられたら、控えは無かったことにする（初めから訊き直しても、
 * 同じ資料が2件になることは無い）。
 *
 * 元のファイルだけが消えて写しが残っているとき（直している間に、同じ直しが同期で届いた）は、
 * 番号はもう重なっていない。それでも元の番号を指す記録が残っていれば、**重なりと同じ形にして
 * 返し、どちらのことかを訊いてもらう。** 返さないと、別の人物を指したまま誰も気づかない。
 */
export function resumeNotedRepair(
  files: readonly DuplicateIdFile[],
  groups: readonly DuplicateIdGroup[],
  note: Pick<DuplicateIdRepairNote, "groups">
): ResumedRepair {
  const parsed = parseFiles(files);
  const records = recordFilesOf(parsed);
  const references = allReferences(parsed);
  if (!note.groups.some((noted) => noted.moves.some((move) => leftTraces(files, records, references, noted, move)))) {
    return { groups, mismatched: [], compare: [], pending: [] };
  }

  const mismatched = new Set<string>();
  const compare = new Map<string, DuplicateIdMember>();
  const orphaned: DuplicateIdGroup[] = [];
  const resumed = new Map<string, DuplicateIdGroup>();
  const pending = new Set<NotedGroup>();

  for (const noted of note.groups) {
    const kind = duplicateIdKindOf(noted.directory);
    if (!kind) continue;
    const group = groups.find((item) => item.kind === kind && item.id === noted.id);
    const before = mismatched.size;
    const states = noted.moves.map((move) => {
      const from = records.find((record) => record.file.path === move.from && record.id === noted.id);
      const holders = records.filter((record) => record.kind === kind && record.id === move.newId);
      const copied = holders.some((record) => record.file.path === move.to);
      if (from) {
        // 写しを置いたあとに元のほうが変わっていると、回復先へ移したときにその分が見えなくなる
        if (hashText(from.file.text) !== move.hash) mismatched.add(from.file.name);
        for (const holder of holders) {
          if (holder.file.path !== move.to) mismatched.add(holder.file.name);
        }
        // 重なりの相手だけが消えた。番号の違う同じ資料が2件残っている
        if (!group && copied) mismatched.add(from.file.name);
      }
      // 読めない形になっている元のファイルは「まだ在る」に数える
      if ((group || !from || copied) && files.some((file) => file.path === move.from)) {
        pending.add(noted);
      }
      return {
        move,
        from,
        holders,
        copy:
          holders.find((record) => record.file.path === move.to) ??
          // 元が消えたあとは、作者が写しをふつうに改名できる（ファイル名も替わる）
          (!from && holders.length === 1 ? holders[0] : undefined),
      };
    });
    /** 元のファイルが先に消えて、写しだけが残ったもの。記録の行き先として選べるように並べる */
    const goneMembers = states.flatMap(({ move, from, copy }) =>
      !from && copy
        ? [{ ...memberOf(copy), path: move.from, copiedAs: { id: move.newId, path: copy.file.path } }]
        : []
    );
    if (!group) {
      const left = records.filter((record) => record.kind === kind && record.id === noted.id);
      const pointed = references.some(
        (reference) => reference.target === noted.directory && reference.id === noted.id
      );
      if (goneMembers.length > 0 && pointed) {
        pending.add(noted);
        if (left.length === 1) {
          orphaned.push({
            kind,
            id: noted.id,
            keep: left[0].file.path,
            members: [memberOf(left[0]), ...goneMembers],
          });
        } else {
          for (const member of goneMembers) mismatched.add(member.fileName);
        }
      }
      if (mismatched.size > before) collectPairs(states, [], compare);
      continue;
    }

    const known = new Set([noted.keep, ...noted.moves.map((move) => move.from)]);
    const kept = group.members.some((member) => member.path === noted.keep);
    if (!kept || states.some((state) => !state.from)) {
      // 居るはずのファイルが居ない。控えに無いファイルは、それが名前を替えたものかもしれない
      for (const member of group.members) {
        if (!kept || !known.has(member.path)) mismatched.add(member.fileName);
      }
    }
    if (mismatched.size > before) {
      collectPairs(states, group.members.filter((member) => !known.has(member.path)), compare);
    }
    resumed.set(groupKey(group), {
      ...group,
      keep: noted.keep,
      members: [
        ...group.members.map((member) => {
          const state = states.find((item) => item.move.from === member.path);
          if (!state) return member;
          return state.copy
            ? { ...member, copiedAs: { id: state.move.newId, path: state.move.to } }
            : { ...member, reservedId: state.move.newId };
        }),
        ...goneMembers,
      ],
    });
  }
  return {
    groups: [...groups.map((group) => resumed.get(groupKey(group)) ?? group), ...orphaned],
    mismatched: [...mismatched],
    compare: [...compare.values()],
    pending: [...pending],
  };
}

/**
 * 重なりが見つからないのに、**読めないファイルのせいで見えていないだけ**かもしれないファイル。
 * 同じ番号のファイルがほかにもあるか、控えに載っているのに、読めない形になっているもの。
 */
export function unreadableDuplicates(
  files: readonly DuplicateIdFile[],
  note: Pick<DuplicateIdRepairNote, "groups"> | undefined
): string[] {
  const parsed = parseFiles(files).filter(
    (file) => kindOfFolder(file.folder) && !file.name.startsWith("_")
  );
  const readable = new Set(recordFilesOf(parsed).map((record) => record.file.path));
  const noted = new Set(
    (note?.groups ?? []).flatMap((group) => [
      group.keep,
      ...group.moves.flatMap((move) => [move.from, move.to]),
    ])
  );
  const numberOf = (name: string): string => name.replace(/\.json$/, "").split("_").slice(0, 2).join("_");
  return parsed
    .filter(
      (file) =>
        !readable.has(file.path) &&
        (noted.has(file.path) ||
          parsed.some(
            (other) =>
              other !== file &&
              other.folder === file.folder &&
              numberOf(other.name) === numberOf(file.name)
          ))
    )
    .map((file) => file.name);
}

/** 番号と名前を持つ資料（人物・能力・組織・場所・世界観に共通の欄だけ） */
interface NamedRecord {
  readonly id: string;
  readonly name: string;
}

/** 画面で開いた1件の控え。あとで、番号の持ち主が替わっていないかを見るのに使う */
export interface OpenedRecord {
  /** 開いたときの記録。画面から保存したら、保存後の記録に差し替える */
  readonly record: NamedRecord;
  /** 開いたときに在った同じ種類の資料（番号 → 名前） */
  readonly names: ReadonlyMap<string, string>;
  /** 開いているあいだに、この番号の重なりを見たか */
  readonly sawDuplicate: boolean;
}

/**
 * 開いたままの1件の番号が、**別の資料のものに替わったか**（設計書5.5.5.1）。
 * 設定資料パネルが、開いたままの欄を別の資料へ書かないために使う。
 *
 * 名前が違うだけでは替わったと見ない。ほかの機械での改名のほうがずっと多いため。
 * 頼りにするのは、番号の付け方。直しが付ける番号は「在るもの全部の最大＋1」なので、
 * 直した結果だけが届いたときは、開いたあとに**新しい番号の資料**が増えている。
 * 同じ番号が使い回されるのは、いちばん大きい番号を取り下げたあとだけである。
 */
export function ownerReplaced(
  opened: OpenedRecord,
  openedName: string,
  id: string,
  current: readonly NamedRecord[]
): boolean {
  const now = current.find((record) => record.id === id);
  if (!now || now.name === openedName || now.name === opened.record.name) return false;
  const before = opened.record;
  const others = current.filter((record) => record.id !== id);
  const added = others.filter((record) => !opened.names.has(record.id));
  const beforeHasText = hasText(before);

  if (opened.sawDuplicate) {
    // 重なりを見た番号は、似ていて、ほかに移った先らしいものも無いときだけ同じ資料と見る
    return (
      !(hasAlias(now, openedName) || alike(before, now)) ||
      added.some(
        (record) => record.name === openedName || !beforeHasText || alike(before, record)
      ) ||
      others.some((record) => record.name === openedName && alike(before, record))
    );
  }

  const surelySame = beforeHasText && alike(before, now);
  if (
    added.some((record) => record.name === openedName && !(surelySame && !alike(before, record)))
  ) {
    return true;
  }
  // 「男」「村人」のような短い字は別の資料にもある。増えた番号にも同じだけ似たものがあれば、
  // 中身がそっくりそのまま残っているほうだけを信じる
  if (
    beforeHasText &&
    added.some((record) => alike(before, record) && !(unchanged(before, now) && !unchanged(before, record)))
  ) {
    return true;
  }
  if (surelySame || hasAlias(now, openedName)) return false;
  // 開いたときに在ったもっと大きい番号がまだ在れば、この番号は使い回されていない
  const reusable = !others.some(
    (record) => opened.names.has(record.id) && numberOfId(record.id) > numberOfId(id)
  );
  // 字のあった資料が字の無い資料になるのも改名ではない。どちらも名前だけなら手がかりが無い
  return (reusable || added.length > 0) && (beforeHasText || hasText(now)) && !related(before, now);
}

function numberOfId(id: string): number {
  return Number(/\d+$/.exec(id)?.[0] ?? 0);
}

function hasAlias(record: object, name: string): boolean {
  return "aliases" in record && Array.isArray(record.aliases) && record.aliases.includes(name);
}

/** 改名で一緒に動く欄と、どの資料にも初めから入っている欄。似ているかを見るのに使わない */
const NOT_CONTENT = new Set([
  "id",
  "name",
  "reading",
  "romaji",
  "status",
  "updatedAt",
  "autoGenerated",
  "schemaVersion",
]);

/** 書いてある中身。中に出てくる自分の名前は `name` に読み替える（改名でメモの中も替わるため） */
function contentOf(record: NamedRecord, name = record.name): Array<[string, unknown]> {
  const swap = (value: unknown): unknown => {
    if (typeof value === "string") {
      return record.name === "" ? value : value.split(record.name).join(name);
    }
    if (Array.isArray(value)) return value.map(swap);
    if (!isRecord(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, swap(item)]));
  };
  return Object.entries(record)
    .filter(([key]) => !NOT_CONTENT.has(key))
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([key, value]) => [key, swap(value)]);
}

/** 人が書いた字らしい文字列だけを集める（番号・時刻・決まった値の英数字は入れない） */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return /[^\x21-\x7e]/.test(value.trim()) ? [value.trim()] : [];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  return isRecord(value) ? Object.values(value).flatMap(textsIn) : [];
}

function hasText(record: NamedRecord): boolean {
  return textsIn(contentOf(record)).length > 0;
}

/** 名前と読みのほかは何も替わっていないか */
function unchanged(before: NamedRecord, now: NamedRecord): boolean {
  return JSON.stringify(contentOf(before, now.name)) === JSON.stringify(contentOf(now));
}

/** 同じ資料と言えるほど似ているか：中身が同じ・前の字が全部残っている・字の並びが半分以上重なる */
function alike(before: NamedRecord, now: NamedRecord): boolean {
  if (unchanged(before, now)) return true;
  const left = contentOf(before, now.name);
  const right = contentOf(now);
  const kept = new Map(right);
  const texts = left.flatMap(([key, value]) => textsIn(value).map((text) => ({ key, text })));
  return (
    (texts.length > 0 &&
      texts.every(({ key, text }) => textsIn(kept.get(key)).some((item) => item.includes(text)))) ||
    overlaps(writtenPairs(left.map(([, value]) => value)), writtenPairs(right.map(([, value]) => value)))
  );
}

/** 字が短くて同じとまでは言えなくても、並びの半分以上が重なるか */
function related(before: NamedRecord, now: NamedRecord): boolean {
  const left = writtenPairs(contentOf(before, now.name).map(([, value]) => value));
  const right = writtenPairs(contentOf(now).map(([, value]) => value));
  return sharedRatio(left, right) >= SAME_TEXT_RATIO;
}

/** 付けるはずの番号が、もうどこかで使われているか（読めない形のファイルの名前も見る） */
function leftTraces(
  files: readonly DuplicateIdFile[],
  records: readonly RecordFile[],
  references: readonly LocatedReference[],
  noted: NotedGroup,
  move: NotedGroup["moves"][number]
): boolean {
  const folder = `settings/${noted.directory}/`;
  return (
    files.some((file) => file.path.startsWith(folder) && mentionsId(file.path.slice(folder.length), move.newId)) ||
    records.some((record) => record.kind.directory === noted.directory && record.id === move.newId) ||
    references.some((reference) => reference.target === noted.directory && reference.id === move.newId)
  );
}

function collectPairs(
  states: ReadonlyArray<{ from: RecordFile | undefined; holders: readonly RecordFile[] }>,
  unknown: readonly DuplicateIdMember[],
  into: Map<string, DuplicateIdMember>
): void {
  for (const { from, holders } of states) {
    if (holders.length === 0) continue;
    for (const member of [...(from ? [memberOf(from)] : unknown), ...holders.map(memberOf)]) {
      into.set(member.path, member);
    }
  }
}

/**
 * 直す前に作者が直さないといけないファイル。
 *
 * JSON として読めない・資料として読めないファイルの中に重なった番号があると、
 * そこがどちらを指すのかを訊けないまま残る。**壊れたファイルは直さず、止めて知らせる。**
 */
export function filesBlockingRepair(
  files: readonly DuplicateIdFile[],
  groups: readonly DuplicateIdGroup[]
): string[] {
  const parsed = parseFiles(files);
  const readable = new Set(recordFilesOf(parsed).map((record) => record.file.path));
  return parsed
    .filter((file) => {
      if (!file.json) {
        return groups.some((group) => mentionsId(`${file.name}\n${file.text}`, group.id));
      }
      const kind = kindOfFolder(file.folder);
      if (!kind || file.name.startsWith("_") || readable.has(file.path)) return false;
      const own = isRecord(file.json.value) ? file.json.value.id : undefined;
      return groups.some(
        (group) =>
          group.kind === kind && (own === group.id || mentionsId(file.name, group.id))
      );
    })
    .map((file) => file.path);
}

/** 番号が書いてあるか（`char_01` で `char_013` に当てない） */
export function mentionsId(text: string, id: string): boolean {
  for (let at = text.indexOf(id); at >= 0; at = text.indexOf(id, at + 1)) {
    const next = text[at + id.length];
    const previous = at === 0 ? undefined : text[at - 1];
    if (!(next && /[0-9]/.test(next)) && !(previous && /[A-Za-z0-9]/.test(previous))) return true;
  }
  return false;
}

/* ── その番号を指す記録 ────────────────────────────── */

interface ReferenceRule {
  /** 指す先の種類（置き場の名前） */
  readonly target: string;
  /** 根からの道。`[]`＝配列のどれか、`*`＝鍵のどれか（鍵そのものが番号のとき） */
  readonly pattern: readonly string[];
  readonly label: string;
  /** 記録に添えてある名前の欄（番号と同じオブジェクトの中。`*` のときはその値の中） */
  readonly nameKey?: string;
  /** ファイル名の頭にも番号が入っている（番号を替えたらファイル名も替える） */
  readonly inFileName?: boolean;
  /** 「場所・場所・値」を NUL でつないだ1つの文字列の中に番号がある */
  readonly joined?: boolean;
}

/** その番号を指している所1つ */
export interface IdReference {
  /** 計画を立てるときの鍵。同じ材料からは同じ鍵になる */
  readonly key: string;
  readonly path: string;
  /** 指している番号 */
  readonly id: string;
  /** 指す先の種類の置き場（`characters` など） */
  readonly target: string;
  /** 記録の種類（「呼称の相手」など） */
  readonly label: string;
  /** 記録の持ち主（「丙」・話のファイル名）。無ければ空 */
  readonly owner: string;
  /** 番号に添えて書いてある名前。無ければ空 */
  readonly recordedName: string;
}

interface LocatedReference extends IdReference {
  readonly start: number;
  readonly end: number;
  readonly part: 0 | 1 | null;
  readonly inFileName: boolean;
}

function characterRules(at: string): ReferenceRule[] {
  return [
    rule("characters", `${at}addressTerms.[].targetId`, "呼称の相手", "targetName"),
    rule("characters", `${at}distinctFrom.[].id`, "別人と決めた相手", "name"),
    rule("abilities", `${at}abilities.[].abilityId`, "人物が持つ能力", "name"),
  ];
}

function abilityRules(at: string): ReferenceRule[] {
  return [rule("characters", `${at}userIds.[]`, "能力の使い手")];
}

function locationRules(at: string): ReferenceRule[] {
  return [rule("locations", `${at}relations.[].targetId`, "場所の位置関係の相手", "target")];
}

function rule(
  target: string,
  pattern: string,
  label: string,
  nameKey?: string,
  extra: Pick<ReferenceRule, "inFileName" | "joined"> = {}
): ReferenceRule {
  return { target, pattern: pattern.split("."), label, ...(nameKey ? { nameKey } : {}), ...extra };
}

/** `pending-settings` の `recordKind` → 置き場 */
const PENDING_KIND_FOLDERS: Readonly<Record<string, string>> = {
  ability: "abilities",
  organization: "organizations",
  location: "locations",
  world: "world",
};

/**
 * そのファイルの、番号を指す欄。**欄を足したら、ここにも足す**
 * （`duplicateIdReferences.test.ts` が、型にある番号の欄と突き合わせる）。
 */
function rulesFor(file: ParsedFile): ReferenceRule[] {
  const value = file.json?.value;
  switch (file.folder) {
    case "settings/characters":
      return characterRules("");
    case "settings/abilities":
      return abilityRules("");
    case "settings/locations":
      return locationRules("");
    case "aiwriter/pending-characters": {
      // 出どころを持たせる前に積まれた案は、人物の JSON そのもの（`unwrapPendingCharacter`）
      const wrapped = isRecord(value) && "character" in value;
      const at = wrapped ? "character." : "";
      const creation = isRecord(value) && value.kind === "creation";
      return [
        ...characterRules(at),
        // 新しい人物の案の番号は仮のもので、誰も指していない
        ...(creation
          ? []
          : [rule("characters", `${at}id`, "承認待ちの更新案", "name", { inFileName: true })]),
      ];
    }
    case "aiwriter/pending-settings": {
      const kind = isRecord(value) ? value.recordKind : undefined;
      const target = typeof kind === "string" ? PENDING_KIND_FOLDERS[kind] : undefined;
      if (!target) return [];
      return [
        rule(target, "record.id", "承認待ちの更新案", "name", { inFileName: true }),
        ...(target === "abilities" ? abilityRules("record.") : []),
        ...(target === "locations" ? locationRules("record.") : []),
      ];
    }
    case "aiwriter/pending-moves":
      return [
        rule("characters", "sourceId", "承認待ちの移す案（値を外す人物）", "sourceName", {
          inFileName: true,
        }),
        rule("characters", "item.destination.id", "承認待ちの移す案の移し先", "name"),
        rule("characters", "item.destination.candidates.[].id", "承認待ちの移す案の移し先", "name"),
      ];
    case "aiwriter/pending-ledger":
      return [rule("foreshadows", "proposal.foreshadowId", "承認待ちの伏線の案", "label")];
    case "aiwriter/voiceCast":
      return [rule("characters", "entries.[].speakerId", "朗読の台詞の話者", "speakerName")];
    case "aiwriter":
      if (file.name === "voices.json") {
        return [rule("characters", "characters.*", "朗読の声の割り当て", "characterName")];
      }
      if (file.name === "separation-retraction-offered.json") {
        return [rule("characters", "offered.[].id", "分けた記録の取り下げの控え", "name")];
      }
      if (file.name === "role-rename-offers.json") {
        return [rule("characters", "offers.[].id", "役名を名前に直す案の控え", "from")];
      }
      return [];
    case "aiwriter/cache":
      return file.name === "travel_distance_dismissed.json"
        ? [rule("locations", "[]", "見送った距離", undefined, { joined: true })]
        : [];
    default:
      return [];
  }
}

/** 距離の見送りの鍵の区切り（`travelDistanceDismissKey` と同じ NUL。生の字を書かずに作る） */
const JOINED_SEPARATOR = String.fromCharCode(0);

function matches(token: JsonStringToken, pattern: readonly string[]): boolean {
  if (token.path.length !== pattern.length) return false;
  const byKey = pattern[pattern.length - 1] === "*";
  if ((token.role === "key") !== byKey) return false;
  return pattern.every((part, index) => {
    const step = token.path[index];
    if (part === "[]") return typeof step === "number";
    if (part === "*") return typeof step === "string";
    return part === step;
  });
}

function valueAt(root: unknown, path: ReadonlyArray<string | number>): unknown {
  let at: unknown = root;
  for (const step of path) {
    if (Array.isArray(at) && typeof step === "number") at = at[step];
    else if (isRecord(at) && typeof step === "string") at = at[step];
    else return undefined;
  }
  return at;
}

function ownerOf(file: ParsedFile): string {
  const value = file.json?.value;
  if (!isRecord(value)) return "";
  const inner = isRecord(value.character)
    ? value.character
    : isRecord(value.record)
      ? value.record
      : isRecord(value.proposal)
        ? value.proposal
        : value;
  return (
    textOf(inner.name) || textOf(inner.label) || textOf(value.sourceName) || textOf(value.episode)
  );
}

function allReferences(files: readonly ParsedFile[]): LocatedReference[] {
  const found: LocatedReference[] = [];
  for (const file of files) {
    if (!file.json) continue;
    const rules = rulesFor(file);
    if (rules.length === 0) continue;
    const owner = ownerOf(file);
    for (const token of file.json.tokens) {
      const hit = rules.find((candidate) => matches(token, candidate.pattern));
      if (!hit) continue;
      const parts = hit.joined ? token.value.split(JOINED_SEPARATOR) : [token.value];
      if (hit.joined && parts.length !== 3) continue;
      const beside = valueAt(
        file.json.value,
        token.role === "key" ? token.path : token.path.slice(0, -1)
      );
      const name = hit.nameKey && isRecord(beside) ? textOf(beside[hit.nameKey]) : "";
      for (const part of hit.joined ? ([0, 1] as const) : ([null] as const)) {
        found.push({
          key: `${file.path}#${token.start}${part === null ? "" : `.${part}`}`,
          path: file.path,
          id: parts[part ?? 0],
          target: hit.target,
          label: hit.label,
          owner: hit.joined ? parts[2] : owner,
          recordedName: name,
          start: token.start,
          end: token.end,
          part,
          inFileName: hit.inFileName === true,
        });
      }
    }
  }
  return found;
}

/**
 * 重なった番号を指している所の全部。**無ければ作者に訊かなくてよい。**
 *
 * 前の直しで写しが置けているファイル（`copiedAs`）の中は数えない——回復先へ移すだけの
 * 古いほうなので、そこの参照を選んでもらっても使われない。
 */
export function findIdReferences(
  files: readonly DuplicateIdFile[],
  group: DuplicateIdGroup
): IdReference[] {
  const copied = new Set(
    group.members.filter((member) => member.copiedAs !== null).map((member) => member.path)
  );
  return allReferences(parseFiles(files))
    .filter(
      (reference) =>
        reference.target === group.kind.directory &&
        reference.id === group.id &&
        !copied.has(reference.path)
    )
    .map(({ key, path, id, target, label, owner, recordedName }) => ({
      key,
      path,
      id,
      target,
      label,
      owner,
      recordedName,
    }));
}

/**
 * 記録に添えてある名前が、どちらの名前か。**1人に決まるときだけ返す。**
 * 並べる順と「名前のとおりに分ける」の手がかりで、これだけで決めはしない。
 */
export function memberByRecordedName(
  group: DuplicateIdGroup,
  reference: Pick<IdReference, "recordedName">
): DuplicateIdMember | undefined {
  const name = reference.recordedName;
  if (!name) return undefined;
  const byName = group.members.filter((member) => member.name === name);
  if (byName.length > 0) return byName.length === 1 ? byName[0] : undefined;
  const byAlias = group.members.filter((member) => member.aliases.includes(name));
  return byAlias.length === 1 ? byAlias[0] : undefined;
}

/* ── 計画 ─────────────────────────────────────────── */

/** 1つの番号の重なりについて、決まったこと */
export interface DuplicateIdDecision {
  readonly group: DuplicateIdGroup;
  /** 番号をそのまま使うファイル（`DuplicateIdMember.path`） */
  readonly keep: string;
  /** 参照の鍵（`IdReference.key`）→ どのファイルのことか */
  readonly references: ReadonlyMap<string, string>;
}

/** 番号を替える資料1件 */
export interface RenumberedRecord {
  readonly directory: string;
  readonly name: string;
  readonly from: string;
  readonly oldId: string;
  readonly to: string;
  readonly newId: string;
}

export type PlannedChange =
  /** 新しい名前で置き、確かめてから、古いほうを回復先へ移す */
  | { readonly kind: "move"; readonly from: string; readonly to: string; readonly text: string }
  /** 同じ場所で書き換える（元は回復先へ写しを残す） */
  | { readonly kind: "rewrite"; readonly path: string; readonly text: string }
  /** 写しはもう置けている。古いほうを回復先へ移すだけ */
  | { readonly kind: "retire"; readonly from: string; readonly copy: string };

export interface DuplicateIdPlan {
  readonly renumbered: readonly RenumberedRecord[];
  readonly changes: readonly PlannedChange[];
  /** 別の番号を指すようになった参照の数 */
  readonly movedReferences: number;
  /** 書き始める前に置く控えの中身（どのパソコンかは、書く側が足す） */
  readonly note: Pick<DuplicateIdRepairNote, "groups">;
}

/**
 * 書き換えの計画を立てる。**何も書かない。** 答えの足りない参照が1つでもあれば例外
 * （決まっていないものを、黙って番号を保つほうへ寄せない）。
 */
export function planDuplicateIdRepair(
  files: readonly DuplicateIdFile[],
  decisions: readonly DuplicateIdDecision[]
): DuplicateIdPlan {
  const parsed = parseFiles(files);
  const references = allReferences(parsed);
  const numbers = new Map<string, NumberPool>();
  const renumbered: RenumberedRecord[] = [];
  const changes: PlannedChange[] = [];
  const edits = new Map<string, TokenEdit[]>();
  const joined = new Map<string, { reference: LocatedReference; ids: [string, string]; value: string }>();
  const renames = new Map<string, string>();
  /** 番号を替える資料のファイル → 新しい番号 */
  const newIds = new Map<string, string>();
  let movedReferences = 0;
  const reserved = decisions.flatMap(({ group }) =>
    group.members.flatMap((member) => member.reservedId ?? [])
  );

  const addEdit = (path: string, edit: TokenEdit): void => {
    edits.set(path, [...(edits.get(path) ?? []), edit]);
  };

  for (const { group, keep } of decisions) {
    if (!group.members.some((member) => member.path === keep)) {
      throw new Error(`番号を保つファイル「${keep}」が、重なったファイルの中にありません。`);
    }
    const pool =
      numbers.get(group.kind.directory) ?? numberPoolOf(parsed, references, group.kind, reserved);
    numbers.set(group.kind.directory, pool);
    for (const member of group.members) {
      if (member.path === keep) continue;
      const newId = member.copiedAs?.id ?? member.reservedId ?? pool.next();
      const to = member.copiedAs?.path ?? renamedPath(member.path, group.id, newId);
      newIds.set(member.path, newId);
      renumbered.push({
        directory: group.kind.directory,
        name: member.name,
        from: member.path,
        oldId: group.id,
        to,
        newId,
      });
      if (member.copiedAs) {
        // 元のファイルがもう無ければ、記録の付け替えだけが残っている
        if (parsed.some((file) => file.path === member.path)) {
          changes.push({ kind: "retire", from: member.path, copy: to });
        }
        continue;
      }
      const own = parsed
        .find((file) => file.path === member.path)
        ?.json?.tokens.find(
          (token) => token.role === "value" && token.path.length === 1 && token.path[0] === "id"
        );
      if (!own) throw new Error(`「${member.path}」の番号の欄が見つかりません。`);
      addEdit(member.path, { start: own.start, end: own.end, value: newId });
      renames.set(member.path, to);
    }
  }

  const retired = new Set(changes.map((change) => (change.kind === "retire" ? change.from : "")));
  for (const { group, references: answers } of decisions) {
    for (const reference of references) {
      if (reference.target !== group.kind.directory || reference.id !== group.id) continue;
      if (retired.has(reference.path)) continue;
      const chosen = answers.get(reference.key);
      if (chosen === undefined || !group.members.some((member) => member.path === chosen)) {
        throw new Error(
          `「${reference.label}」（${reference.path}）がどちらを指すかが決まっていません。`
        );
      }
      const newId = newIds.get(chosen);
      if (newId === undefined) continue;
      movedReferences++;
      if (reference.part === null) {
        addEdit(reference.path, { start: reference.start, end: reference.end, value: newId });
      } else {
        const at = `${reference.path}#${reference.start}`;
        const entry = joined.get(at) ?? {
          reference,
          ids: joinedIdsOf(references, reference),
          value: reference.owner,
        };
        entry.ids[reference.part] = newId;
        joined.set(at, entry);
      }
      if (reference.inFileName) {
        renames.set(reference.path, renamedPath(reference.path, group.id, newId));
      }
    }
  }
  for (const { reference, ids, value } of joined.values()) {
    // 鍵は小さいほうの番号を先に置く決まり（`travelDistanceDismissKey`）
    const [a, b] = ids[0] < ids[1] ? ids : [ids[1], ids[0]];
    addEdit(reference.path, {
      start: reference.start,
      end: reference.end,
      value: [a, b, value].join(JOINED_SEPARATOR),
    });
  }

  const taken = new Map(parsed.map((file) => [file.path, file.text]));
  for (const file of parsed) {
    const own = edits.get(file.path);
    if (!own) continue;
    const text = replaceTokens(file.text, own);
    const to = renames.get(file.path);
    if (to === undefined) {
      changes.push({ kind: "rewrite", path: file.path, text });
      continue;
    }
    if (taken.get(to) === text) {
      // 前の直しが途中で止まり、写しだけ置けている（承認待ちの案）。古いほうを移せば済む
      changes.push({ kind: "retire", from: file.path, copy: to });
      continue;
    }
    if (taken.has(to)) throw new Error(`新しい置き場所「${to}」には、もうファイルがあります。`);
    taken.set(to, text);
    changes.push({ kind: "move", from: file.path, to, text });
  }
  const note = {
    groups: decisions.map(({ group, keep }) => ({
      directory: group.kind.directory,
      id: group.id,
      keep,
      moves: renumbered
        .filter((record) => record.directory === group.kind.directory && record.oldId === group.id)
        .map(({ from, newId, to }) => ({
          from,
          hash: hashText(parsed.find((file) => file.path === from)?.text ?? ""),
          newId,
          to,
        })),
    })),
  };
  return { renumbered, changes, movedReferences, note };
}

function joinedIdsOf(
  references: readonly LocatedReference[],
  of: LocatedReference
): [string, string] {
  const at = (part: 0 | 1): string =>
    references.find(
      (item) => item.path === of.path && item.start === of.start && item.part === part
    )?.id ?? "";
  return [at(0), at(1)];
}

/** ファイル名の頭の番号だけを替える。名前の部分は変えない */
function renamedPath(path: string, oldId: string, newId: string): string {
  const cut = path.lastIndexOf("/") + 1;
  return `${path.slice(0, cut)}${newId}${path.slice(cut + oldId.length)}`;
}

interface TokenEdit {
  readonly start: number;
  readonly end: number;
  readonly value: string;
}

function replaceTokens(text: string, edits: readonly TokenEdit[]): string {
  let out = "";
  let at = 0;
  for (const edit of [...edits].sort((left, right) => left.start - right.start)) {
    out += text.slice(at, edit.start) + JSON.stringify(edit.value);
    at = edit.end;
  }
  return out + text.slice(at);
}

/* ── 空いた番号 ───────────────────────────────────── */

/**
 * 空いた番号（在るもの全部の最大＋1、3桁）。`nextCharacterId` などと同じ数え方。
 *
 * **読めなかったファイルの名前にある番号も「在る」に数える。** 数えないと、壊れた
 * `char_020_….json` を作者が直した日に、また番号が重なる。
 */
export function nextFreeId(files: readonly DuplicateIdFile[], kind: DuplicateIdKind): string {
  const parsed = parseFiles(files);
  return numberPoolOf(parsed, allReferences(parsed), kind).next();
}

interface NumberPool {
  next(): string;
}

function numberPoolOf(
  files: readonly ParsedFile[],
  references: readonly LocatedReference[],
  kind: DuplicateIdKind,
  /** 前の直しで付けると決めた番号。ほかの資料には付けない */
  reserved: readonly string[] = []
): NumberPool {
  const pattern = new RegExp(`^${kind.prefix}_(\\d+)$`);
  const numberOf = (id: string): number | undefined => {
    const matched = pattern.exec(id);
    return matched ? parseInt(matched[1], 10) : undefined;
  };
  let max = 0;
  for (const file of files) {
    if (kindOfFolder(file.folder) !== kind || file.name.startsWith("_")) continue;
    const inName = numberOf(file.name.replace(/\.json$/, "").split("_").slice(0, 2).join("_"));
    const value = file.json?.value;
    const inside = isRecord(value) && typeof value.id === "string" ? numberOf(value.id) : undefined;
    max = Math.max(max, inName ?? 0, inside ?? 0);
  }
  // 消した資料の番号を、まだ指している記録があることがある。その番号を付けると、
  // 関係の無い記録が新しい資料を指してしまうので飛ばす
  const pointed = new Set(
    references
      .filter((reference) => reference.target === kind.directory)
      .map((reference) => numberOf(reference.id))
      .concat(reserved.map(numberOf))
  );
  return {
    next: () => {
      do max++;
      while (pointed.has(max));
      return `${kind.prefix}_${String(max).padStart(3, "0")}`;
    },
  };
}
