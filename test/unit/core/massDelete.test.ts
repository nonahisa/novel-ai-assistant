import { describe, expect, test } from "vitest";
import {
  hasUnseenDeletion,
  isStoryPath,
  massDeletion,
  massDeletionPaths,
  withoutRewritten,
} from "../../../src/core/massDelete";
import { massDeletionCount, massDeletionQuestion } from "../../../src/core/massDeleteText";
import { relativeName, walkStaticImports, SRC } from "../support/importGraph";
import * as path from "node:path";

/**
 * 消えた物が多すぎるときの見分け（設計書5.5.22、共通設計書2.8）。
 * **「多すぎるか」の5件は、モバイル版の `test/massDelete.test.ts` と同じ例**（2つの製品で境目をそろえる）
 */
const stories = (folder: string, n: number): string[] =>
  Array.from({ length: n }, (_, i) => `${folder}/第${i + 1}話.txt`);

describe("多すぎるか", () => {
  test("フォルダーの話の半分から。半分より少なければ訊かない", () => {
    const before = stories("本文", 10);
    expect(massDeletion(before, before.slice(0, 4))).toBeUndefined();
    expect(massDeletion(before, before.slice(0, 5))?.stories).toHaveLength(5);
    expect(massDeletion(before, before)?.stories).toHaveLength(10);
    expect(massDeletion(stories("本文", 1), stories("本文", 1))).toBeDefined();
  });

  test("書庫の1作品・1つの章だけが丸ごと消えたときも、全体では少しでも訊く", () => {
    const before = [...stories("作品A/本文", 40), ...stories("作品B/本文", 3), ...stories("作品A/本文/第二章", 4)];
    expect(massDeletion(before, stories("作品B/本文", 3))?.stories).toHaveLength(3);
    expect(massDeletion(before, stories("作品A/本文/第二章", 4))?.stories).toHaveLength(4);
  });

  test("設定資料・台帳は、2つ以上で半分から。1つだけなら訊かない", () => {
    const before = [
      ...stories("本文", 10),
      "設定/plot.md",
      "設定/characters/a.json",
      "設定/characters/b.json",
      "設定/characters/c.json",
      ".aiwriter/config.json",
    ];
    expect(massDeletion(before, ["設定/plot.md"])).toBeUndefined();
    expect(massDeletion(before, ["設定/characters/a.json"])).toBeUndefined();
    expect(massDeletion(before, ["設定/characters/a.json", "設定/characters/b.json"])).toEqual({
      stories: [],
      others: ["設定/characters/a.json", "設定/characters/b.json"],
    });
  });

  test("設定・台帳がフォルダーごとに1つずつでも、まとめて全部消えたら訊く。別の作品の設定とは混ぜない", () => {
    const settings = ["設定/plot.md", "設定/characters/a.json", "設定/world/b.json"];
    const ledger = [".aiwriter/config.json", ".aiwriter/stats/a.jsonl"];
    const before = [...stories("本文", 10), ...settings, ...ledger];
    expect(massDeletion(before, settings)?.others).toEqual(settings);
    expect(massDeletion(before, ledger)?.others).toEqual(ledger);
    expect(
      massDeletion(
        ["作品A/設定/plot.md", "作品A/設定/x/a.json", ...Array.from({ length: 9 }, (_, i) => `作品B/設定/${i}/a.json`)],
        ["作品A/設定/plot.md", "作品A/設定/x/a.json"]
      )
    ).toBeDefined();
  });

  test("何も消えていなければ訊かない", () => expect(massDeletion(stories("本文", 3), [])).toBeUndefined());
});

describe("訊かない形", () => {
  test("承認待ちをまとめて片づけて空になっても、消えたと数えない（製品が自分で消す置き場）", () => {
    const pending = ["作品/.aiwriter/pending-characters/a.json", "作品/.aiwriter/pending-characters/b.json"];
    const before = [...stories("作品/本文", 4), ...pending, "作品/.aiwriter/config.json"];
    expect(massDeletion(before, pending)).toBeUndefined();
    // 台帳のほかの物は数える
    expect(massDeletion([...before, "作品/.aiwriter/locks/locks.jsonl"], ["作品/.aiwriter/config.json", "作品/.aiwriter/locks/locks.jsonl"])).toBeDefined();
  });

  test("同じフォルダーの同じ話数へ書き直した話は、消えたと数えない", () => {
    expect(withoutRewritten(["本文/第1話.txt", "本文/第2話.txt"], ["本文/第1話 出会い.txt"])).toEqual(["本文/第2話.txt"]);
    // 別のフォルダーの同じ話数・話数の読めない名前では、除かない
    expect(withoutRewritten(["第一部/第1話.txt"], ["第二部/第1話.txt"])).toEqual(["第一部/第1話.txt"]);
    expect(withoutRewritten(["本文/続き.txt"], ["本文/つづき.txt"])).toEqual(["本文/続き.txt"]);
  });
});

describe("話の見分け・見せた組との照らし合わせ", () => {
  test("設定・台帳・点で始まるフォルダーの中は話に数えない", () => {
    expect(isStoryPath("作品/本文/第1話.TXT")).toBe(true);
    expect(isStoryPath("第1話.md")).toBe(true);
    expect(isStoryPath("作品/設定/plot.md")).toBe(false);
    expect(isStoryPath(".aiwriter/logs/a.md")).toBe(false);
    expect(isStoryPath("本文/表紙.png")).toBe(false);
  });

  test("見せた物より減ったら見直さず、見せていない物が消えていたら見直す", () => {
    const seen = massDeletionPaths({ stories: stories("本文", 5), others: ["設定/plot.md"] });
    expect(hasUnseenDeletion({ stories: stories("本文", 4), others: [] }, seen)).toBe(false);
    expect(hasUnseenDeletion({ stories: stories("本文", 6), others: [] }, seen)).toBe(true);
  });
});

describe("窓の文", () => {
  test("件数と題を出す。多ければ8つまでと、残りの数", () => {
    const text = massDeletionQuestion({ stories: stories("本文", 12), others: [] }, "send");
    // 作者が選んだ文（2026-12-24）。何が起きているか → 押すとどうなるか → 答え、の順
    expect(text.message).toBe("原稿が12話、この端末で見つからなくなっています。");
    expect(text.detail).toMatch(
      /^このまま同期すると、GitHub からも削除されます。ほかの端末でも、次の同期で削除されます。\nご自身で削除しましたか？\n・第1話\n/
    );
    expect(text.detail).toContain("・第1話\n");
    expect(text.detail.match(/^・/gm)).toHaveLength(8);
    expect(text.detail).toMatch(/\nほか 4話$/);
    expect([text.keep, text.proceed]).toEqual(["消していない（同期をやめる）", "自分で消した（同期する）"]);
  });

  test("記録だけ・編集者へ渡す・作者へ返すときは、その操作で起きることを言う", () => {
    const found = { stories: stories("本文", 5), others: [] };
    const record = massDeletionQuestion(found, "record");
    expect(record.detail).toContain("このまま記録すると、次の同期で GitHub からも削除されます。");
    expect([record.keep, record.proceed]).toEqual(["消していない（記録をやめる）", "自分で消した（記録する）"]);
    const share = massDeletionQuestion(found, "send", "share");
    expect(share.detail).toContain("このまま渡すと、編集者のパソコンからも、次の受け取りで削除されます。");
    expect([share.keep, share.proceed]).toEqual(["消していない（渡すのをやめる）", "自分で消した（渡す）"]);
    const back = massDeletionQuestion(found, "send", "finishReview");
    expect(back.detail).toContain("このまま返すと、GitHub からも削除されます。作者の端末でも、次の同期で削除されます。");
    expect([back.keep, back.proceed]).toEqual(["消していない（返すのをやめる）", "自分で消した（返す）"]);
  });

  test("設定資料が混じれば、件数を分けて言う", () => {
    const found = { stories: stories("本文", 12), others: ["設定/plot.md"] };
    expect(massDeletionCount(found)).toBe("原稿が12話と、ほかのファイルが1件");
    expect(massDeletionQuestion(found, "send").detail).toMatch(/\nほか 5件$/);
    expect(massDeletionCount({ stories: [], others: ["設定/a.json", "設定/b.json"] })).toBe("設定資料などのファイルが2件");
  });
});

test("判定は vscode にも Node にも git にも触らない（モバイル版と突き合わせるため）", () => {
  const reach = walkStaticImports([path.join(SRC, "core", "massDelete.ts")]);
  const bare = reach.bare.map((item) => `${relativeName(item.file)} → ${item.spec}`);
  expect(bare.filter((line) => /→ (vscode|node:)/.test(line))).toEqual([]);
  expect(reach.files.has(path.join(SRC, "core", "git.ts"))).toBe(false);
});
