import { describe, expect, test } from "vitest";
import { findIjiDokunCandidates } from "../../../src/core/ijiDokunScan";
import {
  IJI_DOKUN_GROUPS,
  IJI_DOKUN_SOURCE_LINE,
  IJI_DOKUN_SOURCE_URL,
  ijiDokunGroupOfKanji,
} from "../../../src/core/ijiDokunTable";
import { applyFindingToText } from "../../../src/core/findingApply";
import { buildIjiDokunJudgePrompt } from "../../../src/prompts/ijiDokunJudge";

/**
 * 異字同訓の1段目（機械）。本文から、組の字が送り仮名つきで出てくる所を拾う
 * （設計書6.9.4）。ここは AI を呼ばない。拾いすぎると AI への問い合わせが
 * 膨らみ、拾い漏れは2段目で取り返せない。
 */

function targets(text: string): string[] {
  return findIjiDokunCandidates(text).map((candidate) => candidate.target);
}

describe("表", () => {
  test("1字は1組にだけ属する（字から組が一意に引ける）", () => {
    const seen = new Map<string, string>();
    for (const group of IJI_DOKUN_GROUPS) {
      for (const member of group.members) {
        expect(seen.get(member.kanji), `${member.kanji} が2組にある`).toBeUndefined();
        seen.set(member.kanji, group.id);
        expect(member.label.startsWith(member.kanji)).toBe(true);
        expect(member.point.length).toBeGreaterThan(0);
      }
      expect(group.members.length).toBeGreaterThanOrEqual(2);
    }
    expect(ijiDokunGroupOfKanji("量")?.reading).toBe("はかる");
  });

  test("組は26（きくは聞く・聴くと利く・効くの2項目）", () => {
    expect(IJI_DOKUN_GROUPS).toHaveLength(26);
  });

  test("組の印が重ならない", () => {
    const ids = IJI_DOKUN_GROUPS.map((group) => group.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("出典の行に報告の名前と URL がある", () => {
    expect(IJI_DOKUN_SOURCE_LINE).toContain("異字同訓");
    expect(IJI_DOKUN_SOURCE_LINE).toContain("平成26年");
    expect(IJI_DOKUN_SOURCE_LINE).toContain(IJI_DOKUN_SOURCE_URL);
  });
});

describe("1段目：送り仮名つきの形を拾う", () => {
  test("基本の形と活用した形を拾う", () => {
    expect(targets("体重を計る。")).toEqual(["計る"]);
    expect(targets("時間を計った。")).toEqual(["計った"]);
    expect(targets("距離は測らない。")).toEqual(["測ら"]);
    expect(targets("今日は暑い日だ。")).toEqual(["暑い"]);
    expect(targets("足が速くなった。")).toEqual(["速く"]);
    expect(targets("柔らかい毛布。")).toEqual(["柔らかい"]);
  });

  test("熟語は拾わない（送り仮名が無い）", () => {
    expect(targets("時計を見た。計画を立てる。熱心に話す。")).toEqual([]);
  });

  test("前の漢字と結んだ語は拾わない（見計らう・心変わり）", () => {
    expect(targets("頃合いを見計らう。心変わりした。")).toEqual([]);
  });

  test("仮名をはさんだ複合語は拾う（推し量る。「推し」も おす の組で拾う）", () => {
    expect(targets("心中を推し量る。")).toEqual(["推し", "量る"]);
  });

  test("別の語になる形は拾わない（明かり・聞こえる・熱が・捕らえる）", () => {
    expect(
      targets("明かりが消えた。秘密を明かさない。声が聞こえる。熱が出た。犯人を捕らえる。")
    ).toEqual([]);
  });

  test("まじるは前に漢字が付いた形も拾う（白髪混じり）", () => {
    expect(targets("白髪混じりの店主。")).toEqual(["混じり"]);
  });

  test("ルビ・傍点の記法の中は拾わない", () => {
    expect(targets("体重を｜計《はか》る。")).toEqual([]);
    expect(targets("体重を計《はか》る。")).toEqual([]);
    expect(targets("体重を{計|はか}る。")).toEqual([]);
    expect(targets("《《計る》》ことにした。")).toEqual([]);
    expect(targets("{{計る}}ことにした。")).toEqual([]);
  });

  test("「見る」は診察の手がかりがある文だけ。「診る」はいつも拾う", () => {
    expect(targets("空を見る。")).toEqual([]);
    expect(targets("医者が患者を見る。")).toEqual(["見る"]);
    expect(targets("景色を診る。")).toEqual(["診る"]);
  });

  test("もとは「を元に」「を基に」「に基づ」の形だけ", () => {
    expect(targets("元の場所。足元に置く。")).toEqual([]);
    expect(targets("資料を元に書いた。経験に基づく。")).toEqual(["元に", "基づく"]);
  });

  test("行・列・文を返す", () => {
    const [candidate] = findIjiDokunCandidates("一行目。\n朝、体重を計るのが日課だ。次の文。");
    expect(candidate).toMatchObject({
      line: 2,
      column: 5,
      groupId: "hakaru",
      kanji: "計",
      target: "計る",
      sentence: "朝、体重を計るのが日課だ。",
    });
  });

  test("原文（錨）は行の中で一度だけ当たり、適用すると字だけが替わる", () => {
    const text = "計るものは計る。体重を計る。";
    const candidates = findIjiDokunCandidates(text);
    expect(candidates).toHaveLength(3);
    const third = candidates[2];
    expect(third.column).toBe(11);
    const applied = applyFindingToText(text, {
      line: third.line,
      original: third.original,
      target: third.target,
      suggestion: "量る",
    });
    expect(applied).toMatchObject({
      kind: "applied",
      text: "計るものは計る。体重を量る。",
    });
  });

  test("同じ語が1文に2度あると、2つ目の問いは2つ目の語に印を付ける", () => {
    const candidates = findIjiDokunCandidates("　話を聞いて、また聞いて。");
    expect(candidates.map((c) => c.sentenceOffset)).toEqual([2, 8]);
    const group = ijiDokunGroupOfKanji("聞");
    if (!group) throw new Error("組が無い");
    const prompt = buildIjiDokunJudgePrompt({
      questions: [{ id: 1, ...candidates[1], group }],
    });
    expect(prompt).toContain("文：話を聞いて、また【聞いて】。");
  });

  test("CRLF の行末を文に含めない", () => {
    const [candidate] = findIjiDokunCandidates("体重を計る\r\n");
    expect(candidate.sentence).toBe("体重を計る");
  });
});
