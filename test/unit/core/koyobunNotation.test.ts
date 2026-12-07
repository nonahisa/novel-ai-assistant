import { describe, expect, test } from "vitest";
import {
  detectNotationVariants,
  findKoyobunOccurrences,
  type NotationSource,
} from "../../../src/core/notationVariants";
import {
  describeKoyobunReference,
  KOYOBUN_PAIRS,
  KOYOBUN_REFERENCES_FOR_EXISTING_PAIRS,
  KOYOBUN_SOURCE_KANGAE,
  KOYOBUN_SOURCE_KUNREI,
} from "../../../src/core/koyobunNotationTable";
import { KANA_KANJI_PAIRS } from "../../../src/core/notationVariants";

/**
 * 公用文の書き分け（設計書6.8.9）の拾い方。
 *
 * **見逃しと誤検出の両方を表で測る**（CLAUDE.md の失敗2）。拾ってはいけない例は、
 * 漢字側・かな側の両方に置く——作者はどちらへも揃えられるので、かな側を誤って拾うと
 * 「のことば」→「の事ば」という提案になる。文はこの試験のために書いた作り物。
 */

function source(body: string): NotationSource {
  return { filePath: "C:\\work\\001.txt", body, startLine: 1 };
}

function pairOf(id: string) {
  const pair = KOYOBUN_PAIRS.find((entry) => entry.id === id);
  if (!pair) throw new Error(`表に ${id} がありません`);
  return pair;
}

function hits(id: string, side: "kanji" | "kana", text: string): number {
  return findKoyobunOccurrences([source(text)], pairOf(id), side).length;
}

type Case = readonly [id: string, side: "kanji" | "kana", text: string];

/** 拾うべき例（1件ずつ） */
const SHOULD_PICK: readonly Case[] = [
  ["koto", "kanji", "見た事がある。"],
  ["koto", "kanji", "その事を話した。"],
  ["koto", "kanji", "そんな事はない。"],
  ["koto", "kana", "見たことがある。"],
  ["koto", "kana", "そんなことばかり言う。"],
  ["toki", "kanji", "家に帰った時、雨が降った。"],
  ["toki", "kanji", "若い時に覚えた。"],
  ["toki", "kana", "家に帰ったとき、雨が降った。"],
  ["tokoro", "kanji", "見た所、元気そうだ。"],
  ["tokoro", "kana", "見たところ、元気そうだ。"],
  ["mono", "kanji", "棚にある物を取る。"],
  ["mono", "kana", "棚にあるものを取る。"],
  ["tame", "kanji", "勝つ為に走る。"],
  ["tame", "kana", "勝つために走る。"],
  ["toori", "kanji", "言った通りだ。"],
  ["toori", "kana", "言ったとおりだ。"],
  ["wake", "kanji", "知る訳がない。"],
  ["wake", "kana", "知るわけがない。"],
  ["you", "kanji", "夢の様だ。"],
  ["you", "kana", "鳥のように飛ぶ。"],
  ["kurai", "kanji", "それ位は分かる。"],
  ["kurai", "kana", "どれくらいかかる。"],
  ["hodo", "kanji", "驚く程の速さだ。"],
  ["hodo", "kana", "驚くほどの速さだ。"],
  ["nai", "kanji", "仕方が無い。"],
  ["nai", "kanji", "何も無かった。"],
  ["nai", "kana", "仕方がない。"],
  ["teiku", "kanji", "荷物を持って行く。"],
  ["teiku", "kanji", "鳥が去って行った。"],
  ["teiku", "kana", "荷物を持っていく。"],
  ["teitadaku", "kanji", "教えて頂いた。"],
  ["teitadaku", "kana", "教えていただいた。"],
  ["temiru", "kanji", "食べて見た。"],
  ["temiru", "kana", "食べてみた。"],
  ["tehoshii", "kanji", "来て欲しい。"],
  ["tehoshii", "kana", "来てほしい。"],
  ["iru", "kanji", "門の前で待って居る。"],
  ["iru", "kanji", "そこに居た。"],
  ["iru", "kana", "門の前で待っている。"],
  ["iru", "kana", "そこにいた。"],
  ["naru", "kanji", "これは金に成る。"],
  ["naru", "kana", "春になる。"],
  ["oyobi", "kanji", "東京及び大阪。"],
  ["oyobi", "kana", "東京および大阪。"],
  ["mataha", "kanji", "犬又は猫。"],
  ["mataha", "kana", "犬または猫。"],
  ["tadashi", "kanji", "但し、雨なら中止。"],
  ["tadashi", "kana", "ただし、雨なら中止。"],
  ["subarashii", "kanji", "素晴らしい朝だ。"],
  ["subarashii", "kana", "すばらしかった。"],
];

/** 拾ってはいけない例（熟語・別の語・実際の動作） */
const MUST_NOT_PICK: readonly Case[] = [
  // 漢字側
  ["mono", "kanji", "駅で買い物をした。"],
  ["mono", "kanji", "食べ物が無い。"],
  ["mono", "kanji", "古い物語を読む。"],
  ["koto", "kanji", "小さな願い事をした。"],
  ["koto", "kanji", "隠し事はやめよう。"],
  ["koto", "kanji", "あの事件のことだ。"],
  ["koto", "kanji", "大事にする。"],
  ["toki", "kanji", "その時々で変わる。"],
  ["toki", "kanji", "約束の時間だ。"],
  ["tokoro", "kanji", "免許の所持を確かめる。"],
  ["wake", "kanji", "言い訳はしない。"],
  ["wake", "kanji", "英語の訳を読む。"],
  ["kurai", "kanji", "王の位を継ぐ。"],
  ["toori", "kanji", "銀座の通りを歩く。"],
  ["toori", "kanji", "大通りに出た。"],
  ["you", "kanji", "母の様子を見る。"],
  ["you", "kanji", "様々な色。"],
  ["oyobi", "kanji", "被害が及び、町が困った。"],
  ["teiku", "kanji", "電車で行く。"],
  ["teiku", "kanji", "街へ行く。"],
  ["nai", "kanji", "無理をしない。"],
  // かな側
  ["koto", "kana", "そのことばを忘れない。"],
  ["koto", "kana", "そのことわざは古い。"],
  ["koto", "kana", "ひとこと言う。"],
  ["mono", "kana", "かごのくだものを食べる。"],
  ["mono", "kana", "たべものが無い。"],
  ["mono", "kana", "そのものがたりを読む。"],
  ["mono", "kana", "あるものすごい音。"],
  ["toki", "kana", "そのときどきで変わる。"],
  ["tokoro", "kana", "壁のところどころが剥げた。"],
  ["iru", "kana", "頭がいたい。"],
  ["iru", "kana", "手にいれる。"],
  ["iru", "kana", "列車がいよいよ来る。"],
  ["nai", "kana", "彼はなさけない。"],
  ["nai", "kana", "電車がなかなか来ない。"],
  ["naru", "kana", "そのとなりに座る。"],
  ["tadashi", "kana", "答えがただしい。"],
  ["oyobi", "kana", "それにはおよびません。"],
  ["teiku", "kana", "とてもていねいだ。"],
  ["tame", "kana", "長いのためいきをつく。"],
  ["hodo", "kana", "結び目がほどける。"],
];

describe("公用文の書き分けの拾い方（見逃しと誤検出の表）", () => {
  test("拾うべき例をすべて拾う（見逃し 0）", () => {
    const missed = SHOULD_PICK.filter(([id, side, text]) => hits(id, side, text) !== 1);
    expect(missed).toEqual([]);
  });

  test("拾ってはいけない例を1つも拾わない（誤検出 0）", () => {
    const wrong = MUST_NOT_PICK.filter(([id, side, text]) => hits(id, side, text) > 0);
    expect(wrong).toEqual([]);
  });

  test("表の数（測った例の数を固定し、減らして通すことを防ぐ）", () => {
    expect(SHOULD_PICK.length).toBe(50);
    expect(MUST_NOT_PICK.length).toBe(41);
  });
});

describe("作品の中で両方の書き方が出ている語だけを出す", () => {
  test("片方しか無ければ組にしない", () => {
    const groups = detectNotationVariants([source("見たことがある。言ったことがある。")], {
      properNouns: [],
    });
    expect(groups.filter((group) => group.kind === "koyobun")).toEqual([]);
  });

  test("両方あれば組にし、公用文の書き方を参考として添える（揃える先の既定は多いほう）", () => {
    const groups = detectNotationVariants(
      [source("見た事がある。言った事がある。聞いたことがある。")],
      { properNouns: [] }
    );
    const koto = groups.find((group) => group.key === "koyobun:koto");
    expect(koto?.forms.map((form) => form.surface)).toEqual(["事", "こと"]);
    expect(koto?.reference?.officialLabel).toBe("こと");
    expect(koto?.label).toBe("事 ↔ こと");
  });

  test("補助的な用法は見せる形（て行く）と置き換える形（て行）を分ける", () => {
    const groups = detectNotationVariants(
      // 「運んでいく」は「で」なので数えない（「電車で行く」と見分けられない）
      [source("持って行く。去って行った。運んでいく。持っていく。抱えていく。走っていく。")],
      { properNouns: [] }
    );
    const teiku = groups.find((group) => group.key === "koyobun:teiku");
    expect(teiku?.label).toBe("ていく ↔ て行く");
    expect(teiku?.forms.map((form) => [form.surface, form.display])).toEqual([
      ["てい", "ていく"],
      ["て行", "て行く"],
    ]);
  });

  test("引数で切れば探さない（既定は探す）", () => {
    const body = "見た事がある。聞いたことがある。";
    expect(
      detectNotationVariants([source(body)], { properNouns: [], koyobun: false }).some(
        (group) => group.kind === "koyobun"
      )
    ).toBe(false);
    expect(
      detectNotationVariants([source(body)], { properNouns: [] }).some(
        (group) => group.kind === "koyobun"
      )
    ).toBe(true);
  });

  test("接続詞の4語は、公用文では漢字（訓令のただし書）", () => {
    const groups = detectNotationVariants([source("犬及び猫。犬および猫。")], {
      properNouns: [],
    });
    expect(groups.find((group) => group.key === "koyobun:oyobi")?.reference?.officialLabel).toBe(
      "及び"
    );
  });
});

describe("同じ位置を2つの組が拾わない", () => {
  test("表のすべての語の両側を並べた文で、組どうしの拾う位置が重ならない", () => {
    const lines = SHOULD_PICK.map(([, , text]) => text);
    const groups = detectNotationVariants([source(lines.join("\n"))], { properNouns: [] });
    const spans = groups.flatMap((group) =>
      group.forms.flatMap((form) =>
        form.occurrences.map((occurrence) => ({
          key: group.key,
          line: occurrence.line,
          start: occurrence.column,
          end: occurrence.column + form.surface.length,
        }))
      )
    );
    const clashes = spans.flatMap((left, index) =>
      spans
        .slice(index + 1)
        .filter(
          (right) =>
            right.key !== left.key &&
            right.line === left.line &&
            right.start < left.end &&
            left.start < right.end
        )
        .map((right) => `${left.key} × ${right.key}（${left.line}行）`)
    );
    expect(clashes).toEqual([]);
  });

  test("表の語は表記ゆれの一覧（KANA_KANJI_PAIRS）と重ならない", () => {
    const existing = new Set(KANA_KANJI_PAIRS.flatMap((pair) => [pair.kanji, pair.kana]));
    const overlapping = KOYOBUN_PAIRS.filter(
      (pair) => existing.has(pair.kanjiLabel) || existing.has(pair.kanaLabel)
    ).map((pair) => pair.id);
    expect(overlapping).toEqual([]);
  });

  test("既にある組へ添える参考は、その組が一覧にあるものだけ", () => {
    const keys = new Set(KANA_KANJI_PAIRS.map((pair) => `${pair.kanji}|${pair.kana}`));
    for (const key of Object.keys(KOYOBUN_REFERENCES_FOR_EXISTING_PAIRS)) {
      expect(keys.has(key)).toBe(true);
    }
  });
});

describe("表の形", () => {
  test("組の印は重ならない", () => {
    const ids = KOYOBUN_PAIRS.map((pair) => pair.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("どの組も出典の項目を持つ", () => {
    for (const pair of KOYOBUN_PAIRS) {
      expect(pair.items).toMatch(/訓令|考え方/u);
    }
  });

  test("参考の文は出典の文書名と URL を書き、国の見解ではないと断る", () => {
    const text = describeKoyobunReference({
      officialLabel: "こと",
      officialSurface: "こと",
      items: "考え方 解説 Ⅰ-1-(3)ア「形式名詞」（11頁）・訓令 1(2)キ",
      proviso: "具体的に特定できる対象を指すときは漢字で書く",
    });
    expect(text).toContain("公用文では「こと」");
    expect(text).toContain("ただし、具体的に特定できる対象");
    expect(text).toContain(KOYOBUN_SOURCE_KANGAE.url);
    expect(text).toContain(KOYOBUN_SOURCE_KUNREI.url);
    expect(text).toContain("国の見解ではありません");
  });
});
