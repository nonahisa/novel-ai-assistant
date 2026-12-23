import { describe, expect, it } from "vitest";
import { plainTextWithOffsets } from "../../../src/core/ruby";
import { findWordMeanings } from "../../../src/core/wordMeaningScan";
import {
  describeWordMeaning,
  WORD_MEANING_ENTRIES,
  WORD_MEANING_REASON,
} from "../../../src/core/wordMeaningTable";
import { PROOFREAD_REASONS } from "../../../src/prompts/proofread";

const idsOf = (text: string): string[] => findWordMeanings(text).map((hit) => hit.entry.id);

/** 拾う形。どの語も1つ以上（本来の使い方でも、違う使い方でも出す） */
const CAUGHT: ReadonlyArray<[string, string]> = [
  ["shikii", "前世なら話しかけることすら敷居が高そうな子だ。"],
  ["shikii", "敷居の高い店だった。"],
  ["shikii", "実家の敷居はまだ高かった。"],
  ["shikii", "しきいがたかい、と妹は書いた。"],
  ["nagareni", "その一言は流れに棹さすものだった。"],
  ["nagareni", "流れに棹を差した。"],
  ["hatenko", "破天荒な男だ。"],
  ["sawari", "話のさわりだけ聞かせて。"],
  ["sawari", "曲のさわりを歌った。"],
  ["sawari", "物語の触りの部分を読む。"],
  ["buzen", "憮然とした顔で手を叩く。"],
  ["buzen", "ぶぜんとして黙る。"],
  ["geki", "監督が檄を飛ばした。"],
  ["geki", "監督が激を飛ばした。"],
  ["tazan", "他山の石としたい。"],
  ["kareki", "枯れ木も山の賑わいだ。"],
  ["kigaokenai", "気の置けない仲間だ。"],
  ["kigaokenai", "あの人は気がおけないね。"],
  ["kigaokenai", "気が置けません。"],
  ["nitsumaru", "議論が煮詰まってきた。"],
  ["nitsumaru", "すっかり煮詰まり、走りだした。"],
  ["yakubusoku", "俺では役不足だ。"],
  ["nasake", "情けは人の為ならず、だよ。"],
  ["gokyu", "母は号泣した。"],
  ["kakushinhan", "あれは確信犯だ。"],
  ["kosoku", "姑息な手段だ。"],
  ["kosoku", "こそくな手を使う。"],
  ["subekaraku", "村人はすべからく逃げた。"],
  ["sekenzure", "世間ずれした娘だ。"],
  ["kinsen", "胸の琴線に触れた。"],
  ["komaneku", "ただ手をこまねいていたわけではない。"],
  ["onnoji", "メシが食えるなら御の字だろう。"],
  ["amemoyo", "朝から雨模様だ。"],
  ["yaora", "男はやおら立ち上がった。"],
  ["yaora", "男はやおらたちあがった。"],
  ["zottoshinai", "あまりぞっとしない話だ。"],
  ["shissho", "思わず失笑した。"],
  ["katsuai", "詳細は割愛する。"],
  ["kitoku", "奇特なやっちゃ。"],
  ["nieyu", "煮え湯を飲まされた。"],
  ["ichihime", "うちは一姫二太郎だ。"],
];

/** 拾わない形（別の語・別の意味） */
const PASSED: readonly string[] = [
  "敷居をまたぐな。",
  "しきい値が高い。",
  "川の流れに逆らった。",
  "絹の手触りだけが残る。",
  "肌ざわりを教える。",
  "差しさわりを話す。",
  "お触りだけは禁止です。",
  "激を込めて書いた。",
  "山の石を拾う。",
  "気を置かずに話す。",
  "鍋の汁が煮詰まってきた。",
  "ソースが煮詰まるまで待つ。",
  "役に立たない。",
  "人はすべからく学ぶべし。",
  "学生はすべからく勉学に励むべきだ。",
  "世間とずれている。",
  "いやおらは行かねえ。",
  "わしやおらがやる。",
  "背筋がぞっとした。",
  "ぞっとするほど白い。",
  "煮え湯をかけた。",
];

describe("意味を取り違えやすい言葉（設計書6.9.5）", () => {
  it.each(CAUGHT)("%s を拾う：%s", (id, text) => {
    expect(idsOf(text)).toEqual([id]);
  });

  it("表の全部の語に、拾う例がある", () => {
    const tested = new Set(CAUGHT.map(([id]) => id));
    expect(WORD_MEANING_ENTRIES.filter((entry) => !tested.has(entry.id))).toEqual([]);
  });

  it.each(PASSED)("拾わない：%s", (text) => {
    expect(idsOf(text)).toEqual([]);
  });

  it("台詞の中も拾う", () => {
    expect(idsOf("「あの店は敷居が高いわ」と言った。")).toEqual(["shikii"]);
  });

  it.each([
    ["監督が檄《げき》を飛ばした。", "檄《げき》を飛ば"],
    ["監督が｜檄《げき》を飛ばした。", "｜檄《げき》を飛ば"],
    ["監督が{檄|げき}を飛ばした。", "{檄|げき}を飛ば"],
    ["監督が《《檄を飛ばした》》。", "《《檄を飛ばした》》"],
    ["あいつは{{破天荒}}だ。", "{{破天荒}}"],
  ])("ルビ・傍点が付いていても拾い、本文のままの形を返す：%s", (text, target) => {
    const [hit] = findWordMeanings(text);
    expect(hit.target).toBe(target);
    expect(hit.original).toBe(text);
    expect(text).toContain(hit.target);
  });

  it("その言葉を含む1文と、行の番号を返す", () => {
    const hits = findWordMeanings("朝。\r\n　雨だ。「破天荒なやつめ！」と笑う。\r\n夜。");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ line: 2, target: "破天荒", original: "「破天荒なやつめ！" });
  });

  it("1行に2つあれば、並びの順に2つ返す", () => {
    expect(idsOf("失笑した。破天荒だ。失笑した。")).toEqual(["shissho", "hatenko", "shissho"]);
  });

  it("シーンメモの行は見ない（行の番号はずれない）", () => {
    const hits = findWordMeanings("// 破天荒な男を出す\n破天荒な男が来た。");
    expect(hits.map((hit) => hit.line)).toEqual([2]);
  });
});

describe("指摘の文", () => {
  it.each(WORD_MEANING_ENTRIES.map((entry) => [entry.label, entry] as const))(
    "%s：両方の意味・無視してよい旨・2つの出典を書く",
    (_label, entry) => {
      const text = describeWordMeaning(entry);
      expect(text).toContain(entry.original);
      expect(text).toContain(entry.shifted);
      expect(text).toContain("意図した使い方なら無視してください");
      expect(text).toContain(entry.survey.url);
      expect(text).toContain(entry.qa.title);
      expect(text).toContain(entry.qa.url);
      // 誤りと言い切らない
      expect(text).not.toMatch(/誤り|誤用|間違/);
    }
  );

  it("出典は文化庁の資料だけで、回の題と号・URL は重ならない", () => {
    for (const entry of WORD_MEANING_ENTRIES) {
      expect(entry.survey.url).toMatch(/^https:\/\/www\.bunka\.go\.jp\//);
      const [, year, month] = /平成(\d+)年(\d+)月号 No\.\d+$/.exec(entry.qa.issue) ?? [];
      // 号の年月と URL のフォルダーが食い違わない（書き写しの取り違えを止める）
      expect(entry.qa.url).toContain(
        `/${Number(year) + 1988}_${String(month).padStart(2, "0")}/`
      );
    }
    expect(new Set(WORD_MEANING_ENTRIES.map((entry) => entry.qa.url)).size).toBe(28);
    expect(new Set(WORD_MEANING_ENTRIES.map((entry) => entry.id)).size).toBe(28);
  });

  it("AI へ送る札の一覧には入れない（入れると AI がこの札を使い、控えも全部無効になる）", () => {
    expect(PROOFREAD_REASONS as readonly string[]).not.toContain(WORD_MEANING_REASON);
  });
});

describe("plainTextWithOffsets", () => {
  it("記法の無い文はそのまま", () => {
    const { plain, offsets } = plainTextWithOffsets("雨だ");
    expect(plain).toBe("雨だ");
    expect(offsets).toEqual([{ start: 0, end: 1 }, { start: 1, end: 2 }]);
  });

  it("記法は親文字だけにし、どの字も記法の頭から終わりまでを指す", () => {
    const { plain, offsets } = plainTextWithOffsets("あ{漢字|かんじ}い");
    expect(plain).toBe("あ漢字い");
    expect(offsets[1]).toEqual({ start: 1, end: 9 });
    expect(offsets[2]).toEqual({ start: 1, end: 9 });
    expect(offsets[3]).toEqual({ start: 9, end: 10 });
  });
});
