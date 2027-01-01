import { postingSiteInfo, type PostingSiteId } from "../models/posting";
import type { Schedule, SerialRule } from "../models/schedule";
import { weekdayOf } from "./schedulePlan";
import { addDays } from "./writingStats";

/**
 * 投稿ヘルパーへ渡す公開日時（設計書6.79.10）。読み取り・表示・入れてよいかの判定・初めの値。
 *
 * **日本時間だけで計算する**（+9時間）。3サイトとも日本時間なので、PC の地域に頼る読み方
 * （`getHours` など）と、執筆量の「一日の区切り」の設定は使わない。いまの時刻は引数で受け取る。
 *
 * 判定の正はヘルパーの `common/publishAt.js`。こちらで先に確かめるのは、入らない日時を渡して、
 * ブラウザの画面で初めて断られるのを避けるため（`publishAtHelper.test.ts` が突き合わせる）。
 *
 * VS Code API には依存しない。
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const JST = 9 * 60 * MINUTE;
/** これより近い日時は渡さない（確かめている間に過ぎるため。ヘルパーと同じ） */
export const PUBLISH_AT_TOO_SOON_MINUTES = 5;
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

/** 日本時間の日時。`time` は絶対の時刻（ミリ秒） */
export interface PublishAtMoment {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly time: number;
}

const two = (value: number): string => String(value).padStart(2, "0");

/** 無い日付・時刻なら null */
function momentOf(year: number, month: number, day: number, hour: number, minute: number): PublishAtMoment | null {
  if (year < 1000 || hour > 23 || minute > 59) return null;
  const japan = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (japan.getUTCFullYear() !== year || japan.getUTCMonth() !== month - 1 || japan.getUTCDate() !== day) return null;
  return { year, month, day, hour, minute, time: japan.getTime() - JST };
}

function japanDateOf(time: number): string {
  return new Date(time + JST).toISOString().slice(0, 10);
}

export function publishAtDate(moment: PublishAtMoment): string {
  return `${moment.year}-${two(moment.month)}-${two(moment.day)}`;
}

export function publishAtTime(moment: PublishAtMoment): string {
  return `${two(moment.hour)}:${two(moment.minute)}`;
}

/** 封筒の形（`YYYY-MM-DDTHH:MM+09:00`）だけを読む。違えば null */
export function parsePublishAt(value: unknown): PublishAtMoment | null {
  if (typeof value !== "string") return null;
  const found = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})\+09:00$/.exec(value);
  if (!found) return null;
  const [year, month, day, hour, minute] = found.slice(1).map(Number);
  return momentOf(year, month, day, hour, minute);
}

export function formatPublishAt(moment: PublishAtMoment): string {
  return `${publishAtDate(moment)}T${publishAtTime(moment)}+09:00`;
}

/** 入力欄に出す形（`2026-12-29 18:00`） */
export function publishAtInputText(moment: PublishAtMoment): string {
  return `${publishAtDate(moment)} ${publishAtTime(moment)}`;
}

export type PublishAtInput =
  | { kind: "empty" }
  | { kind: "moment"; moment: PublishAtMoment }
  | { kind: "problem"; problem: string };

/** 作者が打った字を読む。全角の数字・記号と `/` も受ける（日本語入力のまま打つことが多いため） */
export function readPublishAtInput(text: string): PublishAtInput {
  const plain = text.normalize("NFKC").replace(/[‐‑‒–—―−ー]/g, "-").trim();
  if (plain === "") return { kind: "empty" };
  const found = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(plain);
  if (!found) return { kind: "problem", problem: "「2026-12-29 18:00」の形で入力してください" };
  const [year, month, day] = found.slice(1, 4).map(Number);
  if (!momentOf(year, month, day, 0, 0)) return { kind: "problem", problem: "この日付はありません" };
  if (found[4] === undefined) return { kind: "problem", problem: "時刻も入力してください（例：18:00）" };
  const moment = momentOf(year, month, day, Number(found[4]), Number(found[5]));
  return moment ? { kind: "moment", moment } : { kind: "problem", problem: "この時刻はありません（00:00〜23:59）" };
}

/** サイトごとの刻み（分）と、何日先まで選べるか（ヘルパーの `content/sites.js` の `schedule` と同じ値） */
interface PublishAtRule {
  readonly stepMinutes: number;
  readonly maxDays?: number;
}

/** 日時を渡せるサイト。note は日時の欄を持たない */
const PUBLISH_AT_RULES: Partial<Record<PostingSiteId, PublishAtRule>> = {
  kakuyomu: { stepMinutes: 1, maxDays: 365 },
  // 何日先まで選べるかは分かっていない（ヘルパーの表にも無い）
  alphapolis: { stepMinutes: 10 },
  narou: { stepMinutes: 10, maxDays: 130 },
};

export function supportsPublishAt(site: PostingSiteId): boolean {
  return PUBLISH_AT_RULES[site] !== undefined;
}

export type PublishAtCheck =
  | { ok: true }
  | { ok: false; reason: "past" | "soon" }
  | { ok: false; reason: "step"; stepMinutes: number }
  | { ok: false; reason: "too-far"; lastDate: string }
  | { ok: false; reason: "unsupported" };

/** そのサイトへ渡してよい日時か。**丸めない**（作者の決めた時刻を黙って変えない） */
export function checkPublishAt(site: PostingSiteId, moment: PublishAtMoment, now: Date): PublishAtCheck {
  const rule = PUBLISH_AT_RULES[site];
  if (!rule) return { ok: false, reason: "unsupported" };
  const at = now.getTime();
  if (moment.time <= at) return { ok: false, reason: "past" };
  if (moment.time <= at + PUBLISH_AT_TOO_SOON_MINUTES * MINUTE) return { ok: false, reason: "soon" };
  if (moment.minute % rule.stepMinutes !== 0) return { ok: false, reason: "step", stepMinutes: rule.stepMinutes };
  if (rule.maxDays !== undefined) {
    const lastDate = japanDateOf(at + rule.maxDays * DAY);
    if (publishAtDate(moment) > lastDate) return { ok: false, reason: "too-far", lastDate };
  }
  return { ok: true };
}

/** 渡せない理由の文。渡せるなら undefined */
export function publishAtProblem(site: PostingSiteId, moment: PublishAtMoment, now: Date): string | undefined {
  const check = checkPublishAt(site, moment, now);
  if (check.ok) return undefined;
  const { label } = postingSiteInfo(site);
  switch (check.reason) {
    case "past":
      return "過ぎた日時です。これから先の日時を入力してください";
    case "soon":
      return `いまから${PUBLISH_AT_TOO_SOON_MINUTES}分以内の日時は渡せません。もう少し先の日時を入力してください`;
    case "step":
      return `${label}は${check.stepMinutes}分刻みです。分を ${check.stepMinutes} の倍数にしてください`;
    case "too-far": {
      const [year, month, day] = check.lastDate.split("-").map(Number);
      return `${label}で選べるのは${year}年${month}月${day}日までです`;
    }
    case "unsupported":
      return `${label}へは公開日時を渡せません`;
  }
}

/** 画面に出す字。「12月29日（火）18:00」。今年でなければ年も付ける（ヘルパーと同じ形） */
export function publishAtLabel(moment: PublishAtMoment, now: Date): string {
  const year = japanDateOf(now.getTime()).startsWith(`${moment.year}-`) ? "" : `${moment.year}年`;
  const weekday = WEEKDAYS[new Date(moment.time + JST).getUTCDay()];
  return `${year}${moment.month}月${moment.day}日（${weekday}）${publishAtTime(moment)}`;
}

/** 開始日の決まったWEB連載の予定 */
export interface SerialForPosting {
  readonly rule: SerialRule;
  readonly startDate: string;
}

/**
 * その話の公開日時を決める予定を選ぶ。無ければ undefined。
 *
 * 予定が2つ以上ある作品（サイトごと・部ごと）では、**その話を含むもの → サイトの合うもの →
 * 後ろの話から始まるもの**の順に選ぶ。開始日が未定の予定からは日が出せないので外す。
 */
export function serialForPosting(
  schedules: readonly Schedule[],
  site: PostingSiteId,
  chapter: number | null
): SerialForPosting | undefined {
  const covers = (rule: SerialRule): number =>
    chapter !== null && chapter >= rule.firstEpisode && (rule.endEpisode === null || chapter <= rule.endEpisode) ? 1 : 0;
  const siteScore = (rule: SerialRule): number => (rule.site === site ? 2 : rule.site === null ? 1 : 0);
  return schedules
    .flatMap((schedule) =>
      schedule.serial && schedule.milestone ? [{ rule: schedule.serial, startDate: schedule.milestone }] : []
    )
    .sort(
      (a, b) =>
        covers(b.rule) - covers(a.rule) ||
        siteScore(b.rule) - siteScore(a.rule) ||
        b.rule.firstEpisode - a.rule.firstEpisode
    )[0];
}

/**
 * 連載の n 番目（0から）の投稿予定日。終わりを過ぎていれば undefined。
 *
 * `serialSlotDates` を引かないのは、あちらは並べる数に上限があり、長い連載の後ろの話に
 * 予定日が無いことになるため。上限の中では同じ日になる（試験で突き合わせる）。
 */
function slotDate({ rule, startDate }: SerialForPosting, index: number): string | undefined {
  if (index < 0 || (rule.endEpisode !== null && rule.firstEpisode + index > rule.endEpisode)) return undefined;
  const offsets = [0, 1, 2, 3, 4, 5, 6].filter((offset) => rule.weekdays.includes(weekdayOf(addDays(startDate, offset))));
  if (offsets.length === 0) return undefined;
  const date = addDays(startDate, Math.floor(index / offsets.length) * 7 + offsets[index % offsets.length]);
  return rule.endDate !== null && date > rule.endDate ? undefined : date;
}

/**
 * 公開日時の入力欄の初めの値。日を出せなければ空文字、時刻が分からなければ日付と空白だけ。
 *
 * その話の投稿予定日を使う。**過ぎているか、同じサイトで前に渡した別の話より後でなければ**、
 * 更新の曜日で次に空いている日にする（続けて何話か出しても、同じ日に重ならない）。
 * 話数の無い話（プロローグなど）は予定日を持たないので、初めから次に空いている日。
 */
export function initialPublishAtText(input: {
  serial: SerialForPosting;
  chapter: number | null;
  now: Date;
  /** 同じサイトで、別の話に渡した日時 */
  handed: readonly PublishAtMoment[];
  /** その作品で前に入れた時刻（`HH:MM`） */
  rememberedTime?: string;
}): string {
  const { serial, chapter, now } = input;
  const time = serial.rule.time ?? input.rememberedTime ?? "";
  const today = japanDateOf(now.getTime());
  const last = [...input.handed].sort((a, b) => b.time - a.time)[0];
  const lastDate = last ? publishAtDate(last) : "";
  const usable = (date: string): boolean => {
    const moment = parsePublishAt(`${date}T${time}+09:00`);
    if (!moment) return date >= today && date > lastDate;
    return moment.time > now.getTime() + PUBLISH_AT_TOO_SOON_MINUTES * MINUTE && (!last || moment.time > last.time);
  };

  const own = chapter === null ? undefined : slotDate(serial, chapter - serial.rule.firstEpisode);
  if (own !== undefined && usable(own)) return `${own} ${time}`;

  // 前に渡した日の翌日から探す（同じ日にもう1話を重ねない）
  let date = [today, serial.startDate, ...(last ? [addDays(lastDate, 1)] : [])].sort().at(-1) ?? today;
  // 更新の曜日は週に1つはある。今日の分がもう間に合わない回のために、1週間より1日多く見る
  for (let step = 0; step <= 7; step++, date = addDays(date, 1)) {
    if (serial.rule.endDate !== null && date > serial.rule.endDate) return "";
    if (serial.rule.weekdays.includes(weekdayOf(date)) && usable(date)) return `${date} ${time}`;
  }
  return "";
}
