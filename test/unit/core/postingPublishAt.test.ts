import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { PostingSiteId } from "../../../src/models/posting";
import { serialSlotDates } from "../../../src/core/schedulePlan";
import { defaultSerialRule } from "../../../src/core/scheduleTemplates";
import type { Schedule, SerialRule } from "../../../src/models/schedule";
import {
  checkPublishAt,
  formatPublishAt,
  initialPublishAtText,
  parsePublishAt,
  publishAtInputText,
  publishAtLabel,
  publishAtProblem,
  readPublishAtInput,
  serialForPosting,
  supportsPublishAt,
  type PublishAtMoment,
} from "../../../src/core/postingPublishAt";

/** 公開日時の読み取り・表示・判定・初めの値（設計書6.79.10）。いまの時刻は引数で渡す */

function at(text: string): PublishAtMoment {
  const moment = parsePublishAt(`${text}+09:00`);
  if (!moment) throw new Error(`見本の日時が崩れています: ${text}`);
  return moment;
}
const now = (text: string): Date => new Date(at(text).time);
const check = (site: PostingSiteId, text: string, current: string) => checkPublishAt(site, at(text), now(current));

describe("作者が打った字を読む", () => {
  test.each([
    ["2026-12-29 18:00", "2026-12-29T18:00+09:00"],
    ["２０２６／１２／２９　１８：００", "2026-12-29T18:00+09:00"],
    ["2026/1/5 9:05", "2026-01-05T09:05+09:00"],
    ["  2026ー12ー29  18:00 ", "2026-12-29T18:00+09:00"],
    ["2028-02-29 0:00", "2028-02-29T00:00+09:00"],
  ])("%s", (text, expected) => {
    const read = readPublishAtInput(text);
    expect(read.kind === "moment" && formatPublishAt(read.moment)).toBe(expected);
  });

  test("空・空白だけは「日時なし」", () => {
    expect(readPublishAtInput("").kind).toBe("empty");
    expect(readPublishAtInput(" 　").kind).toBe("empty");
  });

  test.each([
    ["2026-02-30 18:00", "日付"],
    ["2026-12-29 24:00", "時刻"],
    ["2026-12-29 18:60", "時刻"],
    ["2026-12-29 ", "時刻も"],
    ["12-29 18:00", "形"],
    ["あした", "形"],
  ])("%s は理由を返す", (text, part) => {
    const read = readPublishAtInput(text);
    expect(read.kind === "problem" ? read.problem : "読めた").toContain(part);
  });

  test("欄に出す形は、そのまま読み直せる", () => {
    const moment = at("2026-01-05T09:05");
    expect(readPublishAtInput(publishAtInputText(moment))).toEqual({ kind: "moment", moment });
  });
});

describe("入れてよい日時か（境目）", () => {
  test("過ぎた・5分以内", () => {
    expect(check("kakuyomu", "2026-12-28T18:00", "2026-12-28T18:00")).toEqual({ ok: false, reason: "past" });
    expect(check("kakuyomu", "2026-12-28T18:05", "2026-12-28T18:00")).toEqual({ ok: false, reason: "soon" });
    expect(check("kakuyomu", "2026-12-28T18:06", "2026-12-28T18:00")).toEqual({ ok: true });
  });

  test("刻み：なろうとアルファポリスは10分、カクヨムは1分。丸めない", () => {
    expect(check("narou", "2026-12-29T18:05", "2026-12-28T18:00")).toEqual({ ok: false, reason: "step", stepMinutes: 10 });
    expect(check("alphapolis", "2026-12-29T18:05", "2026-12-28T18:00")).toMatchObject({ reason: "step" });
    expect(check("kakuyomu", "2026-12-29T18:05", "2026-12-28T18:00")).toEqual({ ok: true });
  });

  test("先すぎ：なろうは130日、カクヨムは365日。日付で比べる", () => {
    expect(check("narou", "2027-05-07T23:50", "2026-12-28T00:00")).toEqual({ ok: true });
    expect(check("narou", "2027-05-08T00:00", "2026-12-28T00:00")).toEqual({
      ok: false,
      reason: "too-far",
      lastDate: "2027-05-07",
    });
    expect(check("kakuyomu", "2027-12-28T23:59", "2026-12-28T00:00")).toEqual({ ok: true });
    expect(check("kakuyomu", "2027-12-29T00:00", "2026-12-28T00:00")).toMatchObject({ reason: "too-far" });
    expect(check("alphapolis", "2030-01-01T00:00", "2026-12-28T00:00")).toEqual({ ok: true });
  });

  test("note へは渡せない", () => {
    expect(supportsPublishAt("note")).toBe(false);
    expect(check("note", "2026-12-29T18:00", "2026-12-28T18:00")).toEqual({ ok: false, reason: "unsupported" });
  });

  test("理由の文にサイトの名前と決まりが入る", () => {
    expect(publishAtProblem("narou", at("2026-12-29T18:05"), now("2026-12-28T18:00"))).toContain("10分刻み");
    expect(publishAtProblem("narou", at("2027-06-01T18:00"), now("2026-12-28T18:00"))).toContain("2027年5月7日まで");
    expect(publishAtProblem("narou", at("2026-12-29T18:00"), now("2026-12-28T18:00"))).toBeUndefined();
  });
});

test("画面に出す字は、今年でないときだけ年を付ける（日本時間の年で見る）", () => {
  expect(publishAtLabel(at("2026-12-29T18:00"), now("2026-12-28T18:00"))).toBe("12月29日（火）18:00");
  expect(publishAtLabel(at("2027-01-01T00:00"), now("2026-12-31T23:00"))).toBe("2027年1月1日（金）00:00");
  // 世界時ではまだ2026年
  expect(publishAtLabel(at("2027-01-02T18:00"), now("2027-01-01T03:00"))).toBe("1月2日（土）18:00");
});

/** 2026-12-28 は月曜 */
const rule = (extra: Partial<SerialRule> = {}): SerialRule => ({ ...defaultSerialRule(), time: "18:00", ...extra });
const first = (
  serialRule: SerialRule,
  startDate: string,
  chapter: number | null,
  current: string,
  extra: { handed?: string[]; rememberedTime?: string } = {}
): string =>
  initialPublishAtText({
    serial: { rule: serialRule, startDate },
    chapter,
    now: now(current),
    handed: (extra.handed ?? []).map(at),
    rememberedTime: extra.rememberedTime,
  });

describe("初めの値", () => {
  test("その話の投稿予定日と、予定の更新時刻", () => {
    expect(first(rule(), "2026-12-28", 3, "2026-12-28T12:00")).toBe("2026-12-30 18:00");
  });

  test("曜日が複数・途中の話から始まる連載・年またぎ", () => {
    // 水・土。第11話から：11=12-30(水) 12=1-2(土) 13=1-6(水)
    const serial = rule({ weekdays: [3, 6], firstEpisode: 11 });
    expect(first(serial, "2026-12-28", 11, "2026-12-28T12:00")).toBe("2026-12-30 18:00");
    expect(first(serial, "2026-12-28", 13, "2026-12-28T12:00")).toBe("2027-01-06 18:00");
  });

  test("遅れた連載は、次に空いている更新日", () => {
    // 予定日は 12-01。水・土の次は 12-30
    expect(first(rule({ weekdays: [3, 6] }), "2026-12-01", 1, "2026-12-28T12:00")).toBe("2026-12-30 18:00");
  });

  test("更新日の今日でも、時刻が過ぎたか5分以内なら次の更新日", () => {
    expect(first(rule(), "2026-12-28", 1, "2026-12-28T17:54")).toBe("2026-12-28 18:00");
    expect(first(rule(), "2026-12-28", 1, "2026-12-28T17:55")).toBe("2026-12-29 18:00");
    expect(first(rule({ weekdays: [1] }), "2026-12-28", 1, "2026-12-28T19:00")).toBe("2027-01-04 18:00");
  });

  test("続けて3話出すと、渡した日の次の更新日へ1つずつ進む", () => {
    const serial = rule({ weekdays: [1, 4] });
    const handed: string[] = [];
    const values = [5, 6, 7].map((chapter) => {
      const value = first(serial, "2026-10-01", chapter, "2026-12-28T12:00", { handed });
      handed.push(value.replace(" ", "T"));
      return value;
    });
    expect(values).toEqual(["2026-12-28 18:00", "2026-12-31 18:00", "2027-01-04 18:00"]);
  });

  test("前に渡した日時より予定日が後なら、予定日のまま", () => {
    expect(first(rule(), "2026-12-28", 5, "2026-12-28T12:00", { handed: ["2026-12-30T18:00"] })).toBe("2027-01-01 18:00");
  });

  test("話数の無い話は、次に空いている更新日。まだ始まっていない連載なら開始日から", () => {
    expect(first(rule({ weekdays: [3] }), "2026-12-01", null, "2026-12-28T12:00")).toBe("2026-12-30 18:00");
    expect(first(rule(), "2027-02-01", null, "2026-12-28T12:00")).toBe("2027-02-01 18:00");
  });

  test("終わりの日付を過ぎるなら、日を出さない", () => {
    const serial = rule({ weekdays: [1], endDate: "2027-01-04" });
    expect(first(serial, "2026-12-28", 2, "2026-12-28T12:00")).toBe("2027-01-04 18:00");
    expect(first(serial, "2026-12-28", 3, "2026-12-28T12:00")).toBe("2026-12-28 18:00");
    expect(first(serial, "2026-12-28", 3, "2026-12-28T12:00", { handed: ["2027-01-04T18:00"] })).toBe("");
    expect(first(serial, "2026-12-28", 2, "2027-02-01T12:00")).toBe("");
  });

  test("時刻が無ければ前に入れた時刻、それも無ければ日付だけ（今日も候補に入る）", () => {
    const serial = rule({ time: null });
    expect(first(serial, "2026-12-28", 1, "2026-12-28T12:00", { rememberedTime: "21:30" })).toBe("2026-12-28 21:30");
    expect(first(serial, "2026-12-28", 1, "2026-12-28T12:00")).toBe("2026-12-28 ");
    expect(first(serial, "2026-12-28", 1, "2026-12-28T12:00", { handed: ["2026-12-28T20:00"] })).toBe("2026-12-29 ");
    expect(first(rule(), "2026-12-28", 1, "2026-12-28T12:00", { rememberedTime: "21:30" })).toBe("2026-12-28 18:00");
  });

  test("予定日は連載の予定（serialSlotDates）と同じ日。並べる数の上限より後の話にも日が出る", () => {
    const serial = rule({ weekdays: [1, 3, 5] });
    const dates = serialSlotDates(serial, "2026-12-29", "2026-12-28");
    expect(dates.length).toBeGreaterThan(100);
    dates.slice(0, 60).forEach((date, index) => {
      expect(first(serial, "2026-12-29", index + 1, "2026-12-28T12:00")).toBe(`${date} 18:00`);
    });
    expect(first(rule(), "2024-10-20", 801, "2026-12-28T12:00")).toBe("2026-12-29 18:00");
  });
});

describe("どの予定で決めるか", () => {
  const schedule = (id: string, serial: SerialRule | null, milestone: string | null = "2026-12-28") =>
    ({ id, serial, milestone }) as Schedule;

  test("連載の予定が無い・開始日が未定なら、決めない", () => {
    expect(serialForPosting([], "narou", 1)).toBeUndefined();
    expect(serialForPosting([schedule("公募", null), schedule("未定", rule(), null)], "narou", 1)).toBeUndefined();
  });

  test("その話を含む → サイトが合う → 後ろから始まる、の順", () => {
    const all = rule({ time: "01:00" });
    const forNarou = rule({ time: "02:00", site: "narou", endEpisode: 10 });
    const second = rule({ time: "03:00", firstEpisode: 11 });
    const schedules = [schedule("a", all), schedule("b", forNarou), schedule("c", second)];
    expect(serialForPosting(schedules, "narou", 5)?.rule.time).toBe("02:00");
    expect(serialForPosting(schedules, "kakuyomu", 5)?.rule.time).toBe("01:00");
    expect(serialForPosting(schedules, "narou", 12)?.rule.time).toBe("03:00");
  });
});

/** PC の地域が日本でなくても同じ答えになる */
describe("PC の地域に頼らない", () => {
  const before = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = "America/Los_Angeles";
  });
  afterEach(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
  test("日付・曜日・初めの値が変わらない", () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset()).not.toBe(-540);
    expect(first(rule(), "2026-12-28", 1, "2026-12-28T01:00")).toBe("2026-12-28 18:00");
    expect(publishAtLabel(at("2026-12-29T00:30"), now("2026-12-28T18:00"))).toBe("12月29日（火）00:30");
  });
});
