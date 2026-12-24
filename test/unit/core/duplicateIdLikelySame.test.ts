import { describe, expect, test } from "vitest";
import {
  findDuplicateIds,
  likelySameRecord,
  type DuplicateIdFile,
} from "../../../src/core/duplicateIds";
import { emptyCharacter, type Character } from "../../../src/models/character";
import { emptyForeshadow } from "../../../src/models/foreshadow";

/**
 * 同じ番号の2件が「1人を2台で別々に改名したもの」らしいか（設計書5.5.5.1）。
 * 問いの答えを並べる順にだけ使う手がかりで、これで何かを決めることは無い。
 */

const MEMO =
  "港町の灯台守の娘。幼いころに父を海で亡くし、それからは夜ごとに灯をともしている。船乗りの歌をよく覚えている。";

function likely(...records: Array<Partial<Character> & { name: string }>): boolean {
  const files: DuplicateIdFile[] = records.map((record, index) => ({
    path: `settings/characters/char_013_${index}.json`,
    text: JSON.stringify({ ...emptyCharacter("char_013", record.name), ...record }),
  }));
  const [group] = findDuplicateIds(files);
  return likelySameRecord(files, group);
}

describe("同じ資料らしいか", () => {
  test("名前が違っても、書いてあることが重なっていれば同じらしい", () => {
    expect(
      likely(
        { name: "灯", authorNotes: MEMO },
        { name: "あかり", authorNotes: `${MEMO}左利き。` }
      )
    ).toBe(true);
  });

  test("片方の名前が、もう片方の別名に残っていれば同じらしい", () => {
    expect(likely({ name: "灯" }, { name: "あかり", aliases: ["灯"] })).toBe(true);
  });

  test("名前が同じなら同じらしい", () => {
    expect(likely({ name: "灯" }, { name: "灯" })).toBe(true);
  });

  test("書いてあることが重ならない2人は、別らしい", () => {
    expect(
      likely(
        { name: "灯", authorNotes: MEMO },
        {
          name: "蓮",
          authorNotes:
            "王都の騎士団で剣を教えている無口な青年。甘いものに目がなく、非番の日は菓子屋に並ぶ。",
        }
      )
    ).toBe(false);
  });

  test("ほとんど何も書いていない2人を、空の欄がそろうだけで同じらしいと言わない", () => {
    expect(likely({ name: "灯" }, { name: "蓮" })).toBe(false);
    expect(likely({ name: "灯", summary: "店員" }, { name: "蓮", summary: "店員" })).toBe(false);
  });

  test("3件なら、どれか2件が似ていれば同じものが入っているらしい", () => {
    expect(
      likely({ name: "蓮" }, { name: "灯", authorNotes: MEMO }, { name: "あかり", authorNotes: MEMO })
    ).toBe(true);
  });

  test("伏線は、作った時刻が同じなら同じらしく、違えば別らしい", () => {
    const pair = (first: string, second: string): boolean => {
      const files = [first, second].map((createdAt, index) => ({
        path: `settings/foreshadows/foreshadow_002_${index}.json`,
        text: JSON.stringify({
          ...emptyForeshadow("foreshadow_002", `鍵${index}`),
          note: MEMO,
          createdAt,
        }),
      }));
      return likelySameRecord(files, findDuplicateIds(files)[0]);
    };
    expect(pair("2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z")).toBe(true);
    expect(pair("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z")).toBe(false);
  });
});
