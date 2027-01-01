// ログの書き先：呼ぶ側が向ける（投稿キットが作品のログへ向けてから呼ぶ）
import { logFailure } from "../core/logger";
import { formatPublishAt, parsePublishAt, publishAtTime, type PublishAtMoment } from "../core/postingPublishAt";
import type { PostingEpisodeTarget, PostingSiteId } from "../models/posting";
import type { HelperMemory } from "./postingHelperPreference";

/**
 * 投稿ヘルパーへ渡した公開日時と、なろうの前書き・後書きの下書きの覚え（設計書6.79.10）。
 *
 * 置き場は保管庫（`globalState`）。投稿の記録（Git で別の機械へ渡る台帳）に入れないのは、
 * 渡しただけで本当に予約したかは分からず、下書きも投稿すれば要らなくなるため。
 *
 * **値が崩れていても投稿を止めない**（無いのと同じに読む）。
 */
export const PUBLISH_AT_KEY = "novelai.postingPublishAt.v1";
/** 後ろに作品と話が付く。話ごとに分けるのは、打つたびに書くとき別の話の下書きを巻き込まないため */
const NAROU_NOTES_PREFIX = "novelai.postingNarouNotes.v1.";

export interface NarouNotes {
  readonly preface: string;
  readonly postscript: string;
}

export const NO_NAROU_NOTES: NarouNotes = { preface: "", postscript: "" };

function memoryOnly(): HelperMemory {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string, defaultValue: T): T => (values.has(key) ? (values.get(key) as T) : defaultValue),
    update: (key, value) => {
      if (value === undefined) values.delete(key);
      else values.set(key, value);
      return Promise.resolve();
    },
  };
}

let memory: HelperMemory = memoryOnly();

/** 保管庫を渡す（`extension.ts` の起動時に1回）。引数なしは覚えを空に戻す（試験用） */
export function usePostingPublishMemory(next: HelperMemory = memoryOnly()): void {
  memory = next;
}

/** その話の、覚えの中での呼び名 */
function episodeKey(target: PostingEpisodeTarget): string {
  const part = typeof target.chapter === "number" ? target.chapter : typeof target.order === "number" ? `#${target.order}` : null;
  return JSON.stringify([target.episodePath, part]);
}

function isEpisodeKey(key: string): boolean {
  try {
    const value: unknown = JSON.parse(key);
    return Array.isArray(value) && typeof value[0] === "string";
  } catch {
    return false;
  }
}

/** 作品1つの覚え。`handed` はサイトごとに「話 → 渡した日時」 */
interface WorkRecord {
  time?: string;
  handed: Record<string, Record<string, string>>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readWork(workId: string): WorkRecord {
  const raw = asRecord(asRecord(memory.get<unknown>(PUBLISH_AT_KEY, {}))[workId]);
  const handed: WorkRecord["handed"] = {};
  for (const [site, episodes] of Object.entries(asRecord(raw.handed))) {
    const kept = Object.entries(asRecord(episodes)).filter(([key, value]) => isEpisodeKey(key) && parsePublishAt(value) !== null);
    if (kept.length > 0) handed[site] = Object.fromEntries(kept) as Record<string, string>;
  }
  const time = typeof raw.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time) ? raw.time : undefined;
  return { ...(time ? { time } : {}), handed };
}

/** 書く所はここ1つ（`mementoWrites.test.ts` が数える） */
async function writeWork(workId: string, record: WorkRecord): Promise<void> {
  await memory.update(PUBLISH_AT_KEY, { ...asRecord(memory.get<unknown>(PUBLISH_AT_KEY, {})), [workId]: record });
}

/** その作品で前に入れた時刻（`HH:MM`） */
export function rememberedPublishTime(workId: string): string | undefined {
  return readWork(workId).time;
}

/** 同じサイトで、**別の話に**渡した日時 */
export function handedPublishAt(workId: string, site: PostingSiteId, except: PostingEpisodeTarget): PublishAtMoment[] {
  const own = episodeKey(except);
  return Object.entries(readWork(workId).handed[site] ?? {}).flatMap(([key, value]) => {
    const moment = key === own ? null : parsePublishAt(value);
    return moment ? [moment] : [];
  });
}

/**
 * その話に渡した日時を覚える（無しなら消す）。過ぎた日時は初めの値に効かないので一緒に片づけ、
 * 話の数だけ膨らまないようにする。書けなくても投稿は止めない（次の初めの値が当たらないだけ）
 */
export async function rememberHandedPublishAt(
  workId: string,
  site: PostingSiteId,
  target: PostingEpisodeTarget,
  moment: PublishAtMoment | undefined,
  now: Date
): Promise<void> {
  const own = episodeKey(target);
  const record = readWork(workId);
  if (!moment && record.handed[site]?.[own] === undefined) return;
  const episodes = Object.fromEntries(
    Object.entries(record.handed[site] ?? {}).filter(
      ([key, value]) => key !== own && (parsePublishAt(value)?.time ?? 0) > now.getTime()
    )
  );
  if (moment) episodes[own] = formatPublishAt(moment);
  const next: WorkRecord = {
    ...(moment ? { time: publishAtTime(moment) } : record.time ? { time: record.time } : {}),
    handed: { ...record.handed, [site]: episodes },
  };
  try {
    await writeWork(workId, next);
  } catch (error) {
    logFailure("渡した公開日時の覚え", { サイト: site, 内容: error instanceof Error ? error.message : String(error) });
  }
}

function notesKey(workId: string, target: PostingEpisodeTarget): string {
  return `${NAROU_NOTES_PREFIX}${workId}.${episodeKey(target)}`;
}

/** 前書き・後書きの下書き。無い・崩れているなら空 */
export function readNarouNotes(workId: string, target: PostingEpisodeTarget): NarouNotes {
  const raw = asRecord(memory.get<unknown>(notesKey(workId, target), undefined));
  return {
    preface: typeof raw.preface === "string" ? raw.preface : "",
    postscript: typeof raw.postscript === "string" ? raw.postscript : "",
  };
}

/** 下書きを書く（両方空なら消す）。**書けなければ投げる**——打った字が残らないことを画面で言うため */
export async function writeNarouNotes(workId: string, target: PostingEpisodeTarget, notes: NarouNotes): Promise<void> {
  const empty = notes.preface === "" && notes.postscript === "";
  await memory.update(notesKey(workId, target), empty ? undefined : { ...notes });
}

/**
 * 話の名前が変わったとき、渡した公開日時と下書きを付け替える（設計書6.79.10）。前に1話差し込むと名前は別の話の
 * 物になり、そのままでは、別の話の前書きがなろうへ渡る。
 *
 * 合本の1話ずつの下書きは、ファイルの名前が変わっても追わない（保管庫は鍵を並べて見られず、どの話に在るか分からない）
 *
 * @param moves 前の道 → 新しい道（作品の中の道）
 * @param removed 消えた話の道
 */
export async function followPublishMemory(workId: string, moves: ReadonlyMap<string, string>, removed?: string): Promise<void> {
  const whole = (episodePath: string): PostingEpisodeTarget => ({ episodePath });
  // 先に全部読む。1つずつ動かすと、行き先の下書きを読む前に上書きする
  const next = new Map<string, NarouNotes>();
  for (const from of [...moves.keys(), ...(removed === undefined ? [] : [removed])]) next.set(from, NO_NAROU_NOTES);
  for (const [from, to] of moves) next.set(to, readNarouNotes(workId, whole(from)));
  for (const [episodePath, notes] of next) {
    const now = readNarouNotes(workId, whole(episodePath));
    if (now.preface !== notes.preface || now.postscript !== notes.postscript) await writeNarouNotes(workId, whole(episodePath), notes);
  }

  const record = readWork(workId);
  const handed = Object.fromEntries(
    Object.entries(record.handed).map(([site, episodes]) => [
      site,
      Object.fromEntries(
        Object.entries(episodes).flatMap(([key, value]) => {
          const [episodePath, part] = JSON.parse(key) as [string, unknown];
          const to = moves.get(episodePath);
          if (to === undefined && episodePath === removed) return [];
          return [[to === undefined ? key : JSON.stringify([to, part]), value]];
        })
      ),
    ])
  );
  if (JSON.stringify(handed) === JSON.stringify(record.handed)) return;
  await writeWork(workId, { ...record, handed });
}
