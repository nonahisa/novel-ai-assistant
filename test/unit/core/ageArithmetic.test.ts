import { describe, expect, it } from "vitest";
import { judgeAges } from "../../../src/core/ageArithmetic";
import { findContradictionCandidates } from "../../../src/core/contradictionMatch";
import { settleVerifyOutcome } from "../../../src/core/factContradictionFlow";
import type { StoryFact } from "../../../src/models/storyFact";

/**
 * 年齢と経った年数の引き算（設計書6.88.6）。
 *
 * ここの「合わない」は AI の取り下げを覆すので、**決めてはいけない形を先に並べて**見張る。
 */

const CHARACTERS = [
  { id: "char_0001", name: "ソウタ", aliases: [] as string[] },
  { id: "char_0002", name: "モモカ", aliases: ["モモ"] },
];

interface Age {
  chapter: number;
  /** その行に含まれる字 */
  needle: string;
  value: string;
  over?: Partial<StoryFact>;
}

/** 話ごとの行から、モモカの年齢の組を判定する */
function judge(chapters: Record<number, string[]>, ages: Age[], summary?: string) {
  const episodes = Object.entries(chapters).map(([chapter, lines]) => ({
    filePath: `${chapter}.txt`,
    chapter: Number(chapter),
    text: lines.join("\n"),
  }));
  const places = new Map<string, { filePath: string; line: number }>();
  const facts = ages.map((age, index): StoryFact => {
    const line = chapters[age.chapter].findIndex((text) => text.includes(age.needle)) + 1;
    expect(line, age.needle).toBeGreaterThan(0);
    const id = `f${index + 1}`;
    places.set(id, { filePath: `${age.chapter}.txt`, line });
    return {
      id,
      chapter: age.chapter,
      lineRange: [line, line],
      subject: "char_0002",
      predicate: "年齢",
      value: age.value,
      kind: "static",
      storyTime: null,
      modality: "narration",
      pov: null,
      speaker: null,
      topic: null,
      ...age.over,
    };
  });
  const characters = CHARACTERS.map((item) => ({ ...item, summary: summary ?? "" }));
  const verdicts = judgeAges({ facts, places, episodes, characters });
  return { facts, verdicts, kinds: verdicts.map((item) => item.verdict) };
}

const BEFORE = "妹のモモカは十歳だった。";
const FIRST: Age = { chapter: 1, needle: "十歳だった", value: "十歳" };

/** 第1話で十歳、第2話の頭に `passed`、そのあとに `after` の行 */
function pair(passed: string, after: string, value: string, over?: Partial<StoryFact>) {
  return judge({ 1: [BEFORE], 2: [passed, after] }, [
    FIRST,
    { chapter: 2, needle: after, value, over },
  ]).kinds;
}

describe("両方の数が本文にある組は、引き算で決まる", () => {
  it("2年で10歳→15歳は合わない。10歳→12歳は合う", () => {
    expect(pair("あれから二年がたった。", "モモカは十五歳になった。", "十五歳")).toEqual(["conflict"]);
    expect(pair("あれから二年がたった。", "モモカは十二歳になった。", "十二歳")).toEqual(["fits"]);
  });

  it("40年で20歳→21歳は合わない（jikei-10 の形）", () => {
    const { verdicts } = judge(
      {
        1: ["手を引いてくれたのは、モモカという二十歳の女だった。"],
        2: ["四十年がたち、ソウタは四十五歳になった。", "モモカは今年で二十一歳になる。"],
      },
      [
        { chapter: 1, needle: "二十歳", value: "二十歳" },
        { chapter: 2, needle: "二十一歳", value: "二十一歳" },
      ]
    );
    expect(verdicts.map((item) => item.verdict)).toEqual(["conflict"]);
    expect(verdicts[0].reason).toContain("「四十年がたち」");
    expect(verdicts[0].reason).toContain("経った年数より少ない");
  });

  it.each([
    ["2年後、町は変わっていた。", "モモカは１５歳だった。", "１５歳"],
    ["２年後の春。", "十五歳のモモカが笑う。", "十五歳"],
    ["それから二年の月日が流れた。", "モモは十五歳になった。", "十五歳になった"],
    ["ちょうど二年が過ぎた。", "モモカは十五歳だ。", "十五歳"],
  ])("数字と経過の書き方：%s", (passed, after, value) => {
    expect(pair(passed, after, value)).toEqual(["conflict"]);
  });

  it("誕生日の前後1歳は合うとみなす", () => {
    for (const value of ["十一歳", "十二歳", "十三歳"]) {
      expect(pair("あれから二年がたった。", `モモカは${value}になった。`, value)).toEqual(["fits"]);
    }
  });

  it("少なすぎるほうは、あいだに読めない場面の切れ目があっても言える", () => {
    expect(
      judge(
        {
          1: [BEFORE],
          2: ["町に市が立った。"],
          3: ["あれから十年がたった。", "モモカは十三歳になった。"],
        },
        [FIRST, { chapter: 3, needle: "十三歳", value: "十三歳" }]
      ).kinds
    ).toEqual(["conflict"]);
  });
});

describe("決めない形（今までどおり確かめの段へ回す）", () => {
  it.each([
    ["幅のある経過", "あれから数年がたった。"],
    ["幅のある経過", "十数年がたった。"],
    ["おおよその経過", "二年ほどがたった。"],
    ["経過が書かれていない", "市の朝になった。"],
    ["別の出来事から数えた経過", "母が死んで二年がたった。"],
    ["先のこと", "二年後の約束を思った。"],
    ["台詞の中の経過", "「あれから二年がたった」とソウタが言った。"],
    ["ほかにも年の飛びがある", "あれから二年がたった。翌年の春も過ぎた。"],
  ])("%s：%s", (_, passed) => {
    expect(pair(passed, "モモカは十五歳になった。", "十五歳")).toEqual([]);
  });

  it.each([
    ["幅のある年齢", "モモカは十五、六歳に見えた。", "六歳"],
    ["おおよその年齢", "モモカは十五歳くらいだった。", "十五歳"],
    ["回想の中の年齢", "モモカは十五歳のころ、海を見た。", "十五歳"],
    ["台詞の中の年齢", "「モモカは十五歳だ」と、ソウタが言った。", "十五歳"],
    ["嘘", "モモカは十五歳だと嘘をついた。", "十五歳"],
    ["先の年齢", "モモカは来年十五歳になる。", "十五歳"],
    ["年の差", "モモカは十五歳年下の弟を見た。", "十五歳"],
    ["故人の年", "モモカの享年は十五歳だった。", "十五歳"],
    ["別の人の年齢を付けた", "モモカは笑い、ソウタは十五歳になった。", "十五歳"],
    ["家族の年齢を付けた", "モモカの母は四十歳になった。", "四十歳"],
    ["誰の年齢か書いていない", "十五歳になった。", "十五歳"],
    ["値が本文に無い", "モモカは大きくなった。", "十五歳"],
    ["減っている（印の無い回想かもしれない）", "モモカは八歳だった。", "八歳"],
    ["回想の場面", "五年前のことだ。モモカは十五歳だった。", "十五歳"],
  ])("%s：%s", (_, after, value) => {
    expect(pair("あれから二年がたった。", after, value)).toEqual([]);
  });

  it.each(["dialogue", "thought", "rumor", "lie_suspect"] as const)(
    "地の文でない年齢：%s",
    (modality) => {
      expect(
        pair("あれから二年がたった。", "モモカは十五歳になった。", "十五歳", { modality })
      ).toEqual([]);
    }
  );

  it.each([
    "番人は、役目についているあいだ年を取らないのだという。",
    "術で若返ったのだ。",
    "モモカは吸血鬼だった。",
    "ここでは時間が止まっている。",
  ])("年を取らないなどの理由が、どこかの話に書いてある：%s", (line) => {
    expect(
      judge(
        { 1: [BEFORE, line], 2: ["あれから二十年がたった。", "モモカは十一歳になった。"] },
        [FIRST, { chapter: 2, needle: "十一歳", value: "十一歳" }]
      ).kinds
    ).toEqual([]);
  });

  it("理由が設定資料にだけ書いてあっても決めない", () => {
    const chapters = { 1: [BEFORE], 2: ["あれから二十年がたった。", "モモカは十一歳になった。"] };
    const ages = [FIRST, { chapter: 2, needle: "十一歳", value: "十一歳" }];
    expect(judge(chapters, ages).kinds).toEqual(["conflict"]);
    expect(judge(chapters, ages, "不老の一族。").kinds).toEqual([]);
  });

  it("多すぎるほうは、印の無い切れ目が1つでもあれば言わない", () => {
    const ages = [FIRST, { chapter: 3, needle: "十五歳", value: "十五歳" }];
    const last = ["あれから二年がたった。", "モモカは十五歳になった。"];
    expect(judge({ 1: [BEFORE], 2: ["町に市が立った。"], 3: last }, ages).kinds).toEqual([]);
    // 「翌朝」なら1日しか進まないので言える
    expect(judge({ 1: [BEFORE], 2: ["翌朝、市が立った。"], 3: last }, ages).kinds).toEqual(["conflict"]);
  });

  it("経過のあとで場面が飛んでいれば、別の時の筋かもしれないので言わない", () => {
    expect(
      judge(
        { 1: [BEFORE], 2: ["四十年がたち、町は変わった。"], 3: ["森は静かだ。", "モモカは十一歳になった。"] },
        [FIRST, { chapter: 3, needle: "十一歳", value: "十一歳" }]
      ).kinds
    ).toEqual([]);
  });

  it("あいだの話が渡っていなければ言わない", () => {
    expect(
      judge({ 1: [BEFORE], 3: ["あれから二年がたった。", "モモカは十五歳になった。"] }, [
        FIRST,
        { chapter: 3, needle: "十五歳", value: "十五歳" },
      ]).kinds
    ).toEqual([]);
  });
});

describe("候補と確かめの答えへの当て方", () => {
  const chapters = { 1: [BEFORE], 2: ["あれから二年がたった。", "モモカは十五歳になった。"] };
  const ages: Age[] = [FIRST, { chapter: 2, needle: "十五歳", value: "十五歳になった" }];

  it("「十五歳になった」を出来事で返されて区間が切れても、合わない組は候補にする", () => {
    const { facts, verdicts } = judge(chapters, [
      FIRST,
      { ...ages[1], over: { kind: "event" } },
    ]);
    expect(findContradictionCandidates({ facts })).toEqual([]);
    const candidates = findContradictionCandidates({ facts, ageVerdicts: verdicts });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ type: "時系列", ageConflict: true });
  });

  it("指紋と登録の鍵は、引き算を当てても変わらない（［これは意図的］が外れない）", () => {
    const { facts, verdicts } = judge(chapters, ages);
    const [plain] = findContradictionCandidates({ facts });
    const [judged] = findContradictionCandidates({ facts, ageVerdicts: verdicts });
    expect(judged.ageConflict).toBe(true);
    expect([judged.fingerprint, judged.allowKey]).toEqual([plain.fingerprint, plain.allowKey]);
  });

  const rejected = (reason: "作中の変化" | "そもそも食い違っていない" | "発言者の誤り", explanation: string) => ({
    keep: false,
    reason,
    explanation,
    confidence: "high" as const,
    undecided: false,
  });

  it.each([
    ["作中の変化", "二年が経過したという記述があるため。", true],
    ["そもそも食い違っていない", "時間の経過による自然な成長であるため。", true],
    ["そもそも食い違っていない", "別の人物の年齢であるため。", false],
    ["発言者の誤り", "二年が経過しても、本人の思い違いであるため。", false],
    ["作中の変化", "この一族は年を取らないと書かれているため。", false],
  ] as const)("取り下げの理由「%s」（%s）を覆すか：%s", (reason, explanation, keep) => {
    expect(settleVerifyOutcome({ ageConflict: true }, rejected(reason, explanation)).keep).toBe(keep);
  });

  it("印の無い候補の答えには触らない", () => {
    const outcome = rejected("作中の変化", "二年が経過したため。");
    expect(settleVerifyOutcome({}, outcome)).toBe(outcome);
  });
});
