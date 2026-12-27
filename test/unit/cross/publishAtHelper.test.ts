import { describe, expect, test } from "vitest";
import type { PostingSiteId } from "../../../src/models/posting";
import { checkPublishAt, parsePublishAt, publishAtLabel } from "../../../src/core/postingPublishAt";
import { requirePostHelper, type HelperPublishAtApi } from "../support/postHelper";

/**
 * 公開日時の判定が、**投稿ヘルパーの本物の `checkPublishAt` と同じ答えになるか**（設計書6.79.10）。
 * ヘルパーのリポジトリが無い環境（CI など）では、この組だけ飛ばす。
 *
 * 刻みと何日先までかは、ヘルパーの `content/sites.js` の `schedule` の値。
 */
const helper = requirePostHelper<HelperPublishAtApi>("publishAt.js");
const RULES: Array<[PostingSiteId, { stepMinutes: number; maxDays?: number }]> = [
  ["kakuyomu", { stepMinutes: 1, maxDays: 365 }],
  ["alphapolis", { stepMinutes: 10 }],
  ["narou", { stepMinutes: 10, maxDays: 130 }],
];

describe.skipIf(!helper)("ヘルパーの本物の判定と同じ", () => {
  test.each([
    "2026-12-29T18:00+09:00",
    "2026-02-30T18:00+09:00",
    "2028-02-29T00:00+09:00",
    "2027-02-29T00:00+09:00",
    "2026-12-29T24:00+09:00",
    "2026-13-01T00:00+09:00",
    "0999-01-01T00:00+09:00",
    "2026-12-29T18:00Z",
    "2026-12-29T18:00+09:00\n",
  ])("読み取り %j", (value) => {
    expect(parsePublishAt(value)).toEqual(helper!.parsePublishAt(value));
  });

  test.each(RULES)("%s：境目のまわりを1分刻みで", (site, rule) => {
    let compared = 0;
    // 年またぎ・月末・うるう日の前を「いま」にして、過ぎた／5分／刻み／130日／365日の境目の前後を見る
    for (const nowText of ["2026-12-28T18:03", "2026-12-31T23:57", "2027-10-23T00:00", "2028-02-28T23:51"]) {
      const now = new Date(parsePublishAt(`${nowText}+09:00`)!.time);
      for (const days of [0, 1, 129, 130, 131, 364, 365, 366]) {
        for (let minutes = -12; minutes <= 12; minutes++) {
          for (const midnight of [false, true]) {
            const DAY = 86_400_000;
            const JST = 9 * 3_600_000;
            const base = now.getTime() + days * DAY;
            const start = midnight ? Math.floor((base + JST) / DAY) * DAY - JST : base;
            const text = `${new Date(start + minutes * 60_000 + JST).toISOString().slice(0, 16)}+09:00`;
            const ours = checkPublishAt(site, parsePublishAt(text)!, now);
            expect(ours, `${nowText} → ${text}`).toEqual(helper!.checkPublishAt(helper!.parsePublishAt(text)!, now, rule));
            compared++;
          }
        }
      }
    }
    expect(compared).toBe(4 * 8 * 25 * 2);
  });

  test("画面に出す字も同じ", () => {
    const now = new Date("2026-12-31T16:00:00Z");
    for (const value of ["2026-12-29T18:00+09:00", "2027-01-01T00:00+09:00", "2028-02-29T09:05+09:00"]) {
      expect(publishAtLabel(parsePublishAt(value)!, now)).toBe(helper!.labelOf(helper!.parsePublishAt(value)!, now));
    }
  });
});
