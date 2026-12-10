import { describe, expect, it } from "vitest";
import { buildAttributeIntervals } from "../../../src/core/attributeIntervals";
import {
  DEATH_EVENT_EXCLUDED_WORDS,
  DEATH_EVENT_VALUE_WORDS,
  isDeathEventFact,
  ALLOW_SCOPE_OF_MATCHER,
  findCandidatesExceptAllowed,
  findContradictionCandidates,
  findIntervalConflicts,
  findKnowledgeViolations,
  findPostDeathAppearances,
  findTravelImpossibilities,
  fingerprintOf,
  postDeathStageStats,
  type TravelTime,
  type WhereaboutsEntry,
} from "../../../src/core/contradictionMatch";
import type {
  IdentityTransition,
  StoryFact,
} from "../../../src/models/storyFact";

/**
 * 機械照合（設計書6.88.6）。**LLMを使わない。**
 *
 * 第1段では、手で書いた事実に対するこの単体テストが評価である（6.88.7）。
 * **迷ったら出さない**——知り得たか分からない知識、所要時間の表が無い移動は
 * 候補にしない。
 */

function fact(overrides: Partial<StoryFact> & { id: string }): StoryFact {
  return {
    chapter: 1,
    lineRange: [1, 1],
    subject: "char_001",
    predicate: "髪の色",
    value: "銀",
    kind: "static",
    storyTime: null,
    modality: "narration",
    pov: null,
    speaker: null,
    topic: null,
    ...overrides,
  };
}

/** 「12日目 夕に銀、14日目 朝に黒」——変化の記録が無い形 */
function hairFacts(overrides: {
  left?: Partial<StoryFact>;
  right?: Partial<StoryFact>;
}): StoryFact[] {
  return [
    fact({
      id: "f1",
      chapter: 12,
      lineRange: [340, 352],
      value: "銀",
      storyTime: { day: 12, part: "夕" },
      ...overrides.left,
    }),
    fact({
      id: "f2",
      chapter: 14,
      lineRange: [10, 12],
      value: "黒",
      storyTime: { day: 14, part: "朝" },
      ...overrides.right,
    }),
  ];
}

describe("区間の重なり", () => {
  it("地の文どうしなら確信度は high", () => {
    const candidates = findIntervalConflicts(
      buildAttributeIntervals(hairFacts({}))
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: "設定",
      subject: "char_001",
      predicate: "髪の色",
      left: "f1",
      right: "f2",
      confidence: "high",
    });
    expect(candidates[0].reason).toBe(
      "12日目 夕に『銀』、14日目 朝に『黒』。あいだに変化の記録が無い"
    );
  });

  it("片方が台詞なら medium（人物は嘘をつくし、勘違いもする）", () => {
    const candidates = findIntervalConflicts(
      buildAttributeIntervals(
        hairFacts({ right: { modality: "dialogue", speaker: "char_002" } })
      )
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0].confidence).toBe("medium");
  });

  it("片方が噂なら low", () => {
    const candidates = findIntervalConflicts(
      buildAttributeIntervals(hairFacts({ right: { modality: "rumor" } }))
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0].confidence).toBe("low");
  });

  it("あいだに変化イベントがあれば候補にしない", () => {
    const facts = [
      ...hairFacts({}),
      fact({
        id: "e1",
        chapter: 13,
        kind: "event",
        value: "黒く染めた",
        storyTime: { day: 13, part: "昼" },
      }),
    ];
    expect(findIntervalConflicts(buildAttributeIntervals(facts))).toEqual([]);
  });

  it("同じ値なら候補にしない", () => {
    const facts = hairFacts({ right: { value: "銀" } });
    expect(findIntervalConflicts(buildAttributeIntervals(facts))).toEqual([]);
  });

  it("時間の語は「時系列」として出す", () => {
    const facts = hairFacts({
      left: { predicate: "年齢", value: "17" },
      right: { predicate: "年齢", value: "15" },
    });
    const candidates = findIntervalConflicts(buildAttributeIntervals(facts));
    expect(candidates[0].type).toBe("時系列");
  });

  it("state 由来なら「状態」として出す", () => {
    const facts = hairFacts({
      left: { predicate: "怪我", value: "右腕を骨折", kind: "state" },
      right: { predicate: "怪我", value: "無傷", kind: "state" },
    });
    const candidates = findIntervalConflicts(buildAttributeIntervals(facts));
    expect(candidates[0].type).toBe("状態");
  });

  /**
   * 同じ日で区分が読めない組。**候補にはするが、確信度を1段下げる。**
   * 前後が読めないものを「後で変わった」とも「矛盾だ」とも言い切れない。
   */
  it("同じ日で前後が読めないときは、確信度を1段下げて理由に書く", () => {
    const facts = hairFacts({
      left: { storyTime: { day: 12, part: null } },
      right: { chapter: 12, storyTime: { day: 12, part: "朝" } },
    });
    const candidates = findIntervalConflicts(buildAttributeIntervals(facts));
    expect(candidates).toHaveLength(1);
    expect(candidates[0].confidence).toBe("medium");
    expect(candidates[0].reason).toContain("同じ日で前後が読めない");
  });

  /**
   * 同時にいくつも成り立つ項目（設計書6.88.6・`predicateArity.ts`）。
   *
   * 合羽も郵便も松葉杖も、同じ日に同時に持っている。排他として
   * 突き合わせると互いに矛盾したことになる——2026-09-18 の測定では
   * **候補の全部がこれ**だった。
   */
  it("所持品は同時にいくつも成り立つので候補にしない", () => {
    const facts = hairFacts({
      left: { predicate: "所持品", value: "合羽", kind: "state" },
      right: { predicate: "所持品", value: "松葉杖", kind: "state" },
    });
    expect(findIntervalConflicts(buildAttributeIntervals(facts))).toEqual([]);
  });

  it("表に無い項目も候補にしない（迷ったら出さない）", () => {
    const facts = hairFacts({
      left: { predicate: "台詞", value: "おはよう", kind: "static" },
      right: { predicate: "台詞", value: "こんばんは", kind: "static" },
    });
    expect(findIntervalConflicts(buildAttributeIntervals(facts))).toEqual([]);
  });

  /**
   * 言い回しの違いを食い違いにしない歯止め（0.67.5）。
   *
   * 出来事から導いた状態の照合には最初から入っていたのに、区間どうしには
   * 無かった。資料の「背が高い。右目の下に小さなほくろがある。」と本文の
   * 「右目の下に小さなほくろがある」が、そのまま食い違いとして出ていた。
   */
  it("一方が他方を含む書き分けは食い違いにしない（区間どうしでも）", () => {
    const facts = hairFacts({
      left: {
        predicate: "外見",
        value: "背が高い。右目の下に小さなほくろがある。",
      },
      right: { predicate: "外見", value: "右目の下に小さなほくろがある" },
    });
    expect(findIntervalConflicts(buildAttributeIntervals(facts))).toEqual([]);
  });

  it("含んでいなければ、これまでどおり候補にする", () => {
    // 左右が入れ替わった書き落とし。歯止めを付けても、ここは落としてはいけない
    const facts = hairFacts({
      left: {
        predicate: "外見",
        value: "背が高い。右目の下に小さなほくろがある。",
      },
      right: { predicate: "外見", value: "左目の下のほくろ" },
    });
    const candidates = findIntervalConflicts(buildAttributeIntervals(facts));
    expect(candidates).toHaveLength(1);
    expect(candidates[0].predicate).toBe("外見");
  });
});

/**
 * 出来事から導いた「それ以前の状態」（設計書6.88.6）。
 *
 * `event` は区間を**切る**側なので、`state` の値とは比べられない。
 * 2026-09-18 の測定は、そこで目当ての食い違いを落としていた。
 */
describe("出来事から導いた状態との食い違い", () => {
  /** 第3話「足首はまだギプスの中」→ 第4話「右足のギプスが外れた」 */
  const castFacts: StoryFact[] = [
    fact({
      id: "f1",
      chapter: 3,
      lineRange: [55, 55],
      predicate: "怪我",
      value: "左足のギプス",
      kind: "state",
    }),
    fact({
      id: "e1",
      chapter: 4,
      lineRange: [1, 1],
      predicate: "怪我",
      value: "右足のギプスが外れた",
      kind: "event",
    }),
  ];

  it("項目名が揃っていれば、出来事の直前の状態と突き合わせる", () => {
    const candidates = findContradictionCandidates({ facts: castFacts });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: "状態",
      subject: "char_001",
      predicate: "怪我",
      left: "f1",
      // **作者が飛ぶ先は本文の行**なので、導いた状態ではなく元の出来事を指す
      right: "e1",
    });
    expect(candidates[0].reason).toContain("それ以前は『右足のギプス』だった");
  });

  it("一方が他方を含む書き分けは食い違いにしない", () => {
    const candidates = findContradictionCandidates({
      facts: [
        { ...castFacts[0], value: "右足のギプスの中にある足首" },
        castFacts[1],
      ],
    });
    expect(candidates).toEqual([]);
  });

  it("同時にいくつも成り立つ項目では導いた状態も突き合わせない", () => {
    const candidates = findContradictionCandidates({
      facts: castFacts.map((item) => ({ ...item, predicate: "所持品" })),
    });
    expect(candidates).toEqual([]);
  });

  it("出来事より後の状態とは突き合わせない（そこで区間が切れている）", () => {
    const candidates = findContradictionCandidates({
      facts: [
        castFacts[1],
        fact({
          id: "f2",
          chapter: 4,
          lineRange: [53, 53],
          predicate: "怪我",
          value: "足首の外側が熱を持っていた",
          kind: "state",
        }),
      ],
    });
    expect(candidates).toEqual([]);
  });
});

describe("死亡後の登場", () => {
  const death = fact({
    id: "d1",
    subject: "char_009",
    chapter: 5,
    kind: "event",
    predicate: "死亡",
    value: "",
    storyTime: { day: 10, part: "夜" },
  });

  it("死んだあとに出てきたら候補にする", () => {
    const appearance = fact({
      id: "a1",
      subject: "char_009",
      chapter: 6,
      kind: "state",
      predicate: "所在",
      value: "教室",
      storyTime: { day: 12, part: "朝" },
    });
    const candidates = findPostDeathAppearances([death, appearance]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: "状態",
      subject: "char_009",
      left: "d1",
      right: "a1",
      // 確かめの段（P-12b death 1.0）へ専用の文面を送るための印
      origin: "death",
    });
  });

  it("回想（thought）は死後の登場にしない", () => {
    const recollection = fact({
      id: "a0",
      subject: "char_009",
      chapter: 6,
      modality: "thought",
      predicate: "所在",
      value: "校庭",
      storyTime: { day: 11, part: "朝" },
    });
    expect(findPostDeathAppearances([death, recollection])).toEqual([]);
  });

  it("幽霊の遷移が記録されていれば候補にしない", () => {
    const appearance = fact({
      id: "a1",
      subject: "char_009",
      chapter: 6,
      predicate: "所在",
      value: "教室",
      storyTime: { day: 12, part: "朝" },
    });
    const transitions: IdentityTransition[] = [
      {
        subject: "char_009",
        kind: "ghost",
        at: { storyTime: { day: 11, part: "夜" }, chapter: 5, line: 90 },
      },
    ];
    expect(
      findPostDeathAppearances([death, appearance], transitions)
    ).toEqual([]);
  });

  /*
    **製品の道では遷移の表（transitions）が空のまま渡る**（第5段で供給する予定）。
    そのため上の「幽霊の遷移」の除外が製品では効かず、憑依・転生の作品で
    誤検出になりえた（2026-10-24 の文書の整理で見つかった）。作者の裁定は
    「設定資料から除く」——心と体の記録（宿り。設計書6.5.13）がある人物は出さない。
  */
  describe("設定資料の心と体の記録（宿り）", () => {
    const appearance = fact({
      id: "a1",
      subject: "char_009",
      chapter: 6,
      predicate: "所在",
      value: "教室",
      storyTime: { day: 12, part: "朝" },
    });

    it("宿りの記録がある人物は、遷移の表が空でも候補にしない", () => {
      expect(
        findPostDeathAppearances([death, appearance], [], [{ subject: "char_009" }])
      ).toEqual([]);
      // 入口（製品が呼ぶ関数）からも同じく外れる
      expect(
        findContradictionCandidates({
          facts: [death, appearance],
          transitions: [],
          scenes: [],
          afterlives: [{ subject: "char_009" }],
        }).filter((candidate) => candidate.predicate === "死亡")
      ).toEqual([]);
    });

    it("印の無い人物は、いまのまま候補にする（見逃しを増やさない）", () => {
      expect(
        findPostDeathAppearances([death, appearance], [], [{ subject: "char_010" }])
      ).toHaveLength(1);
    });

    it("宿りが死ぬ前の話で終わっていれば、死後の登場として候補にする", () => {
      // 第2〜3話だけ別の体にいた（生きているあいだの憑依）。第5話で死んだあと
      // 出てくるのは、宿りでは説明できない
      expect(
        findPostDeathAppearances(
          [death, appearance],
          [],
          [{ subject: "char_009", untilChapter: 3 }]
        )
      ).toHaveLength(1);
    });

    it("宿りが死んだ話以降も続いていれば候補にしない", () => {
      expect(
        findPostDeathAppearances(
          [death, appearance],
          [],
          [{ subject: "char_009", untilChapter: 5 }]
        )
      ).toEqual([]);
    });
  });

  it("死ぬ前の事実は候補にしない", () => {
    const before = fact({
      id: "b1",
      subject: "char_009",
      chapter: 2,
      predicate: "所在",
      value: "教室",
      storyTime: { day: 3, part: "朝" },
    });
    expect(findPostDeathAppearances([death, before])).toEqual([]);
  });

  it("死後に何度出てきても、出すのは最初の1件だけ", () => {
    const facts = [
      death,
      fact({
        id: "a1",
        subject: "char_009",
        chapter: 6,
        predicate: "所在",
        value: "教室",
        storyTime: { day: 12, part: "朝" },
      }),
      fact({
        id: "a2",
        subject: "char_009",
        chapter: 7,
        predicate: "所在",
        value: "校庭",
        storyTime: { day: 13, part: "朝" },
      }),
    ];
    const candidates = findPostDeathAppearances(facts);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].right).toBe("a1");
  });

  /*
    gemma4:26b では仕込み（第2話で死んだ祖母が第5話の地の文に出る）が候補にならず、
    死亡の事実が抜けなかったのか、人物の id に結べなかったのか、照合で落ちたのかを
    出力から区別できなかった（2026-10-26 の実測 2回目）。照合器と同じ判定で数える
  */
  describe("突き合わせの内訳（postDeathStageStats）", () => {
    const names = new Map([
      ["char_009", "宗一"],
      ["char_010", "千早"],
    ]);
    const nameOf = (id: string) => names.get(id) ?? id;

    it("死亡の事実・外した人物・死亡後の事実（回想は別）・候補を数える", () => {
      const ghostDeath = fact({ ...death, id: "d2", subject: "char_010" });
      const facts = [
        death,
        ghostDeath,
        fact({ id: "a1", subject: "char_009", chapter: 6, predicate: "所在", value: "教室", storyTime: { day: 12, part: "朝" } }),
        fact({ id: "a2", subject: "char_009", chapter: 7, predicate: "所在", value: "校庭", storyTime: { day: 13, part: "朝" } }),
        fact({ id: "a3", subject: "char_009", chapter: 7, modality: "thought", predicate: "所在", value: "庭", storyTime: { day: 13, part: "朝" } }),
        fact({ id: "a4", subject: "char_010", chapter: 7, predicate: "所在", value: "枕元", storyTime: { day: 13, part: "朝" } }),
      ];
      expect(postDeathStageStats({ facts, afterlives: [{ subject: "char_010" }] }, nameOf)).toEqual({
        deaths: 2,
        deathSubjects: ["宗一", "千早"],
        revivedSubjects: ["千早"],
        postDeathFacts: 2,
        postDeathThoughts: 1,
        candidates: 1,
        deathLikeFacts: {},
        unlinkedSubjects: [],
        unlinkedTotal: 0,
      });
    });

    it("「死亡」の出来事でない死の事実と、id に結べなかった主語を出す（照合は変えない）", () => {
      const facts = [
        // 指示（P-37）の「生死」は state の例なので、死を state で返すことがありうる
        fact({ id: "s1", subject: "char_009", chapter: 2, kind: "state", predicate: "生死", value: "死亡" }),
        fact({ id: "s2", subject: "char_009", chapter: 2, kind: "state", predicate: "死亡", value: "息を引き取った" }),
        fact({ id: "s3", subject: "char_009", chapter: 2, kind: "state", predicate: "生死", value: "生きている" }),
        fact({ id: "u1", subject: "祖母", chapter: 5, predicate: "行動", value: "味噌汁を作っていた" }),
        fact({ id: "u2", subject: "祖母", chapter: 5, predicate: "所在", value: "台所" }),
      ];
      const stats = postDeathStageStats({ facts }, nameOf);
      expect(stats.deaths).toBe(0);
      expect(stats.candidates).toBe(0);
      expect(stats.deathLikeFacts).toEqual({ "生死（state）": 1, "死亡（state）": 1 });
      expect(stats.unlinkedSubjects).toEqual(["祖母"]);
      expect(stats.unlinkedTotal).toBe(1);
    });
  });

  /*
    gemma4:26b は P-37 で死を項目「生死」・種類 event で返した（stages.death の
    deathLikeFacts に「生死（event）」3件、deaths 0。2026-10-26 death-verify の実測）。
    出来事として死を書いているので、値が死亡を表すなら死亡の事実として数える
  */
  describe("「生死」などの項目の出来事（event）で書かれた死", () => {
    const lifeDeath = (value: string, subject = "char_009") =>
      fact({ id: "g1", subject, chapter: 2, kind: "event", predicate: "生死", value, storyTime: { day: 3, part: "夕" } });
    const later = (subject = "char_009") =>
      fact({ id: "a1", subject, chapter: 5, kind: "event", predicate: "行動", value: "味噌汁を作っていた", storyTime: { day: 9, part: "朝" } });

    it("値が死亡を表せば、死亡の事実として候補にし、内訳でも死亡に数える", () => {
      const facts = [lifeDeath("死亡"), later()];
      expect(findPostDeathAppearances(facts)).toHaveLength(1);
      const stats = postDeathStageStats({ facts });
      expect(stats.deaths).toBe(1);
      expect(stats.deathSubjects).toEqual(["char_009"]);
      expect(stats.candidates).toBe(1);
      // 死亡に数えたものは「数えなかった死の事実」に重ねて出さない
      expect(stats.deathLikeFacts).toEqual({});
    });

    it("数える語は、どれも死亡の事実になる", () => {
      for (const word of DEATH_EVENT_VALUE_WORDS) {
        expect(isDeathEventFact(lifeDeath(word)), word).toBe(true);
      }
      for (const value of ["死んだ", "亡くなった", "息を引き取った"]) {
        expect(isDeathEventFact(lifeDeath(value)), value).toBe(true);
      }
    });

    it("除く語を含む値は数えない（「死んだふり」は「死んだ」を含む）", () => {
      for (const word of DEATH_EVENT_EXCLUDED_WORDS) {
        expect(isDeathEventFact(lifeDeath(word)), word).toBe(false);
      }
      // 打ち消し・未遂は、数える語と重なっても数えない（除く語を先に見ていることの見張り）
      for (const value of ["死亡していない", "死亡未遂", "死亡ではない", "亡くなっていなかった", "仮死状態で死んだように見えた"]) {
        expect(isDeathEventFact(lifeDeath(value)), value).toBe(false);
      }
      for (const value of ["死にかけた", "瀕死の重傷", "死んだふりをした", "死んだと思われた", "生死不明", "生きている", "必死に逃げた"]) {
        expect(isDeathEventFact(lifeDeath(value)), value).toBe(false);
        expect(findPostDeathAppearances([lifeDeath(value), later()]), value).toEqual([]);
      }
    });

    it("種類が state のときは、いままでどおり数えない", () => {
      const state = fact({ id: "g1", subject: "char_009", chapter: 2, kind: "state", predicate: "生死", value: "死亡" });
      expect(isDeathEventFact(state)).toBe(false);
      expect(findPostDeathAppearances([state, later()])).toEqual([]);
    });

    it("人物に結べない主語は数えない", () => {
      const facts = [lifeDeath("死亡", "祖母"), later("祖母")];
      expect(findPostDeathAppearances(facts)).toEqual([]);
      expect(postDeathStageStats({ facts }).deaths).toBe(0);
    });
  });
});

describe("知識", () => {
  const acquired = fact({
    id: "k1",
    subject: "char_002",
    chapter: 5,
    kind: "knowledge",
    predicate: "知る",
    value: "王の死を知らされた",
    topic: "王の死",
    storyTime: { day: 5, part: "朝" },
  });

  it("知る前に口にしていたら候補にする", () => {
    const spoken = fact({
      id: "s1",
      subject: "char_002",
      chapter: 3,
      modality: "dialogue",
      speaker: "char_002",
      topic: "王の死",
      predicate: "発言",
      value: "王が亡くなったそうだ",
      storyTime: { day: 3, part: "夕" },
    });
    const candidates = findKnowledgeViolations([acquired, spoken]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: "知識",
      subject: "char_002",
      predicate: "王の死",
      left: "s1",
      right: "k1",
      confidence: "medium",
    });
  });

  it("知ったあとの発言は候補にしない", () => {
    const spoken = fact({
      id: "s2",
      subject: "char_002",
      chapter: 7,
      modality: "dialogue",
      speaker: "char_002",
      topic: "王の死",
      predicate: "発言",
      value: "王が亡くなったそうだ",
      storyTime: { day: 7, part: "夕" },
    });
    expect(findKnowledgeViolations([acquired, spoken])).toEqual([]);
  });

  /** 知り得たかどうか分からないものを矛盾と言わない */
  it("獲得の記録が無い topic は候補にしない", () => {
    const spoken = fact({
      id: "s3",
      subject: "char_002",
      chapter: 3,
      modality: "dialogue",
      speaker: "char_002",
      topic: "隠し通路",
      predicate: "発言",
      value: "地下に道がある",
      storyTime: { day: 3, part: "夕" },
    });
    expect(findKnowledgeViolations([acquired, spoken])).toEqual([]);
  });

  it("別の人物が知っていても、発言者が知らなければ関係ない", () => {
    const spoken = fact({
      id: "s4",
      subject: "char_003",
      chapter: 3,
      modality: "dialogue",
      speaker: "char_003",
      topic: "王の死",
      predicate: "発言",
      value: "王が亡くなったそうだ",
      storyTime: { day: 3, part: "夕" },
    });
    expect(findKnowledgeViolations([acquired, spoken])).toEqual([]);
  });
});

/**
 * 移動可能性（2026-10-25 に材料の渡し方を変えた）。
 *
 * 所在は**台帳の場所の id と時計**（`WhereaboutsEntry`）で渡す。表も id で引く。
 * 時計は `sceneClock.ts` の形（鎖・場面・早くて何日目・遅くて何日目）。
 */
describe("移動可能性", () => {
  const facts = [
    fact({
      id: "m1",
      subject: "char_004",
      chapter: 2,
      kind: "state",
      predicate: "所在",
      value: "王都",
    }),
    fact({
      id: "m2",
      subject: "char_004",
      chapter: 3,
      kind: "state",
      predicate: "所在",
      value: "港町",
    }),
  ];

  /** 所在の時計。既定は「同じ鎖の別の場面、3日目→4日目」 */
  function whereabouts(overrides: {
    left?: Partial<WhereaboutsEntry>;
    right?: Partial<WhereaboutsEntry>;
  } = {}): WhereaboutsEntry[] {
    return [
      {
        factId: "m1",
        subject: "char_004",
        locationId: "loc_0001",
        locationName: "王都",
        clock: { chain: "c", segment: "s1", dayLow: 3, dayHigh: 3 },
        ...overrides.left,
      },
      {
        factId: "m2",
        subject: "char_004",
        locationId: "loc_0002",
        locationName: "港町",
        clock: { chain: "c", segment: "s2", dayLow: 4, dayHigh: 4 },
        ...overrides.right,
      },
    ];
  }

  const twoDays: TravelTime[] = [{ from: "loc_0001", to: "loc_0002", minDays: 2 }];

  it("所要2日の道のりを1日で移っていたら候補にする", () => {
    const candidates = findTravelImpossibilities(facts, twoDays, whereabouts());
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: "時系列",
      predicate: "所在",
      left: "m1",
      right: "m2",
    });
    expect(candidates[0].reason).toContain(
      "2日かかる道のりを、長く見積もっても1日で移っている"
    );
  });

  /** 表は向きを問わない（港町→王都でも同じ道のり） */
  it("表の向きが逆でも引ける", () => {
    expect(
      findTravelImpossibilities(
        facts,
        [{ from: "loc_0002", to: "loc_0001", minDays: 2 }],
        whereabouts()
      )
    ).toHaveLength(1);
  });

  /** 作品ごとに地理も移動手段も違う。こちらが日数を推測しない */
  it("所要時間の表が無ければ照合しない", () => {
    expect(findTravelImpossibilities(facts, [], whereabouts())).toEqual([]);
    expect(
      findTravelImpossibilities(
        facts,
        [{ from: "loc_0001", to: "loc_0009", minDays: 5 }],
        whereabouts()
      )
    ).toEqual([]);
  });

  it("所在の時計が無ければ照合しない", () => {
    expect(findTravelImpossibilities(facts, twoDays, [])).toEqual([]);
    expect(
      findTravelImpossibilities(
        facts,
        twoDays,
        whereabouts({ right: { clock: null } })
      )
    ).toEqual([]);
  });

  it("間に合っていれば候補にしない", () => {
    expect(
      findTravelImpossibilities(
        facts,
        [{ from: "loc_0001", to: "loc_0002", minDays: 1 }],
        whereabouts()
      )
    ).toEqual([]);
  });

  /** 経過は上限で比べる。日付だけの話は「その日のいつか」なので幅を持つ */
  it("経過の幅の上限が所要日数に届けば候補にしない", () => {
    expect(
      findTravelImpossibilities(
        facts,
        twoDays,
        whereabouts({
          left: { clock: { chain: "暦", segment: "s1", dayLow: 0, dayHigh: 1 } },
          right: { clock: { chain: "暦", segment: "s2", dayLow: 1, dayHigh: 2 } },
        })
      )
    ).toEqual([]);
  });

  it("同じ時（その頃）に2か所にいれば、同じ日のうちと書く", () => {
    const candidates = findTravelImpossibilities(
      facts,
      twoDays,
      whereabouts({
        right: { clock: { chain: "c", segment: "s2", dayLow: 3, dayHigh: 3 } },
      })
    );
    expect(candidates).toHaveLength(1);
    expect(candidates[0].reason).toContain("同じ日のうちに移っている");
  });

  /** 鎖が切れたところは、何日経ったか分からない */
  it("別の鎖の組は比べない", () => {
    expect(
      findTravelImpossibilities(
        facts,
        twoDays,
        whereabouts({
          right: { clock: { chain: "d", segment: "s2", dayLow: 0, dayHigh: 0 } },
        })
      )
    ).toEqual([]);
  });

  /** 同じ場面の中で時が流れる書き方（「三日かけて」）を、時計は読まない */
  it("同じ場面の中の組は比べない", () => {
    expect(
      findTravelImpossibilities(
        facts,
        twoDays,
        whereabouts({
          right: { clock: { chain: "c", segment: "s1", dayLow: 3, dayHigh: 3 } },
        })
      )
    ).toEqual([]);
  });

  /** 再現（2026-10-25）：経過を日でしか数えず、徒歩10分（0.007日）が同じ日の場所替わりを全部候補にした */
  it("再現：1日に満たない道のりは、同じ日の場所替わりでも候補にしない", () => {
    expect(
      findTravelImpossibilities(
        facts,
        [{ from: "loc_0001", to: "loc_0002", minDays: 10 / 1440 }],
        whereabouts({
          right: { clock: { chain: "c", segment: "s2", dayLow: 3, dayHigh: 3 } },
        })
      )
    ).toEqual([]);
  });

  /** 再現（2026-10-25）：場所を自由文で比べていた。別名で書かれた同じ場所を移動とみなす */
  it("再現：同じ場所の別名どうしは移動にしない（場所の id で比べる）", () => {
    const aliased = [facts[0], { ...facts[1], value: "リヴェルス" }];
    expect(
      findTravelImpossibilities(
        aliased,
        twoDays,
        whereabouts({ right: { locationId: "loc_0001", locationName: "王都" } })
      )
    ).toEqual([]);
  });

  /** 再現（2026-10-25）：回想（thought）の中の場所を、その時点の所在として突き合わせていた */
  it("再現：回想の中の場所は所在として突き合わせない", () => {
    const recalled = [facts[0], { ...facts[1], modality: "thought" as const }];
    expect(
      findTravelImpossibilities(recalled, twoDays, whereabouts())
    ).toEqual([]);
  });

  it("所在の時計を渡すと、findContradictionCandidates からも出る", () => {
    const candidates = findContradictionCandidates({
      facts,
      travelTimes: twoDays,
      whereabouts: whereabouts(),
    });
    expect(candidates.filter((c) => c.predicate === "所在")).toHaveLength(1);
  });
});

describe("指紋と容認", () => {
  it("中身が同じなら、左右を入れ替えても同じ指紋になる", () => {
    const left = fingerprintOf({
      type: "設定",
      subject: "char_001",
      predicate: "髪の色",
      values: ["銀", "黒"],
    });
    const right = fingerprintOf({
      type: "設定",
      subject: "char_001",
      predicate: "髪の色",
      values: ["黒", "銀"],
    });
    expect(left).toBe(right);
    expect(left).toMatch(/^[0-9a-f]{40}$/);
  });

  it("型が違えば別の指紋になる", () => {
    const base = {
      subject: "char_001",
      predicate: "髪の色",
      values: ["銀", "黒"],
    };
    expect(fingerprintOf({ ...base, type: "設定" })).not.toBe(
      fingerprintOf({ ...base, type: "状態" })
    );
  });

  it("容認した指紋の候補は落ちる", () => {
    const candidates = findIntervalConflicts(
      buildAttributeIntervals(hairFacts({}))
    );
    expect(candidates).toHaveLength(1);
    const input = { facts: hairFacts({}) };
    expect(findCandidatesExceptAllowed(input, [candidates[0].allowKey])).toEqual({
      candidates: [],
      matchedKeys: [candidates[0].allowKey],
    });
    expect(findCandidatesExceptAllowed(input, ["別の鍵"]).candidates).toHaveLength(1);
  });
});

/**
 * 登録1件がどこまで効くか（設計書6.88.8）。場面で起きたことは、その話の組だけを抑え、
 * 登録済みを飛ばした次の1件が挙がる。状態の値は、値の組でどの話でも抑える。
 */
describe("容認リストの効く範囲", () => {
  it("範囲を決めるのは表の1か所だけ。値の組で効くのは区間の照合だけ", () => {
    const value = Object.entries(ALLOW_SCOPE_OF_MATCHER)
      .filter(([, scope]) => scope === "value")
      .map(([matcher]) => matcher);
    expect(value).toEqual(["interval"]);
  });

  it("移動：登録した話の組だけを抑え、別の話の同じ移動は出す", () => {
    const places = ["港町", "王都", "港町", "王都"];
    const days = [0, 1, 20, 21];
    const chapters = [2, 3, 14, 15];
    const facts = places.map((value, index) =>
      fact({ id: `m${index}`, chapter: chapters[index], predicate: "所在", value })
    );
    const whereabouts: WhereaboutsEntry[] = places.map((name, index) => ({
      factId: `m${index}`,
      subject: "char_001",
      locationId: name === "港町" ? "l1" : "l2",
      locationName: name,
      clock: {
        chain: "c",
        segment: `s${index}`,
        dayLow: days[index],
        dayHigh: days[index],
      } as unknown as WhereaboutsEntry["clock"],
    }));
    const input = {
      facts,
      travelTimes: [{ from: "l1", to: "l2", minDays: 2 }],
      whereabouts,
    };
    const [first] = findContradictionCandidates(input);
    expect([first.left, first.right]).toEqual(["m0", "m1"]);
    expect(first.allowScope).toBe("scene");

    const next = findCandidatesExceptAllowed(input, [first.allowKey]);
    expect(next.candidates.map((item) => [item.left, item.right])).toEqual([["m2", "m3"]]);
    expect(next.matchedKeys).toHaveLength(1);
    // 指紋は同じなので、登録した場面への判定を使い回さない鍵を持つ
    expect(next.candidates[0].fingerprint).toBe(first.fingerprint);
    expect(next.candidates[0].verifyId).toBe(next.candidates[0].allowKey);
    expect(first.verifyId).toBeUndefined();
  });

  it("死亡後の登場：登録した話は丸ごと飛ばし、次の話の登場を出す", () => {
    const facts = [
      fact({ id: "d", chapter: 5, predicate: "死亡", value: "", kind: "event" }),
      fact({ id: "a1", chapter: 6, predicate: "行動", value: "棺の中で眠る", kind: "event" }),
      fact({
        id: "a2",
        chapter: 6,
        lineRange: [9, 9],
        predicate: "行動",
        value: "白い花に囲まれている",
        kind: "event",
      }),
      fact({ id: "b", chapter: 9, predicate: "行動", value: "市場で買い物をする", kind: "event" }),
    ];
    const [first] = findContradictionCandidates({ facts });
    expect(first.right).toBe("a1");

    const next = findCandidatesExceptAllowed({ facts }, [first.allowKey]);
    // 同じ6話の次の文（a2）を1件ずつ登録し続けなくてよい
    expect(next.candidates.map((item) => item.right)).toEqual(["b"]);
    // 1つの登録が2件に当たっても、件数は1件
    expect(next.matchedKeys).toEqual([first.allowKey]);
  });

  it("話の番号が振り直されたら、外れてまた出る（隠しすぎるより安全）", () => {
    const facts = (chapter: number) => [
      fact({ id: "d", chapter: 5, predicate: "死亡", value: "", kind: "event" }),
      fact({ id: "a", chapter, predicate: "行動", value: "棺の中で眠る", kind: "event" }),
    ];
    const [before] = findContradictionCandidates({ facts: facts(6) });
    expect(
      findCandidatesExceptAllowed({ facts: facts(7) }, [before.allowKey]).candidates
    ).toHaveLength(1);
  });

  it("状態の値：後の話で同じ値の組がまた出ても抑えたまま", () => {
    const facts = (chapter: number) => [
      fact({ id: "p", chapter: 2, value: "銀" }),
      fact({ id: "q", chapter, value: "黒" }),
    ];
    const [before] = findContradictionCandidates({ facts: facts(4) });
    expect(before.allowScope).toBe("value");
    expect(before.allowKey).toBe(before.fingerprint);
    expect(
      findCandidatesExceptAllowed({ facts: facts(30) }, [before.allowKey]).candidates
    ).toEqual([]);
  });
});

describe("まとめて照合する", () => {
  it("同じ指紋の候補は1件にまとめる", () => {
    const candidates = findContradictionCandidates({ facts: hairFacts({}) });
    expect(candidates).toHaveLength(1);
  });

  /**
   * 憑依（文佳の体で太志が喋る）。第1段では**別の subject の事実**として
   * 扱うので、口調が違っても矛盾にならない。肉体・人格・身分の3つ組は
   * 第2段（6.88.5）で入れる。
   */
  it("憑依は、別の人物の事実として矛盾にしない", () => {
    const facts = [
      fact({
        id: "p1",
        subject: "char_文佳",
        chapter: 1,
        predicate: "口調",
        value: "丁寧",
        storyTime: { day: 1, part: "朝" },
      }),
      fact({
        id: "p2",
        subject: "char_太志",
        chapter: 9,
        predicate: "口調",
        value: "乱暴",
        storyTime: { day: 9, part: "朝" },
      }),
    ];
    expect(findContradictionCandidates({ facts })).toEqual([]);
  });

  it("事実が無ければ候補も出ない", () => {
    expect(findContradictionCandidates({ facts: [] })).toEqual([]);
  });
});

/**
 * 資料と本文で項目名が違うと、一度も突き合わされない（0.67.5）。
 *
 * 資料から組んだ事実は人物レコードの項目名（「外見」）を使い、本文の抽出は
 * AIが付けた名前（「身体的特徴」）を返す。2026-09-18 の測定では、資料から
 * 出た事実12件のうち照合に当たっていたのは「役割」だけだった。
 */
describe("項目名の言い換えを寄せる", () => {
  /** 資料の「外見」（第1話）と、本文の「身体的特徴」（第5話） */
  const moleFacts: StoryFact[] = [
    fact({
      id: "record",
      chapter: 1,
      lineRange: [0, 0],
      predicate: "外見",
      value: "背が高い。右目の下に小さなほくろがある。",
    }),
    fact({
      id: "body",
      chapter: 5,
      lineRange: [7, 7],
      predicate: "身体的特徴",
      value: "左目の下のほくろ",
    }),
  ];

  it("資料の「外見」と本文の「身体的特徴」は突き合わされる", () => {
    const candidates = findContradictionCandidates({ facts: moleFacts });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ left: "record", right: "body" });
  });

  /**
   * **指紋は寄せたあとの名前で作る。** 生の名前を使うと、どちらが前側に
   * なったかで「外見」と「身体的特徴」が入れ替わり、一度「意図的」と
   * 登録した候補が次回また出てくる（容認リスト、6.88.8）。
   */
  it("候補の項目名は、寄せたあとの名前になる", () => {
    const candidates = findContradictionCandidates({ facts: moleFacts });
    expect(candidates[0].predicate).toBe("外見");
    const swapped = findContradictionCandidates({
      facts: [
        { ...moleFacts[0], predicate: "身体的特徴" },
        { ...moleFacts[1], predicate: "外見" },
      ],
    });
    expect(swapped[0].fingerprint).toBe(candidates[0].fingerprint);
  });

  it("寄せたうえで、言い回しの違いなら候補にしない", () => {
    const candidates = findContradictionCandidates({
      facts: [
        moleFacts[0],
        { ...moleFacts[1], value: "右目の下に小さなほくろがある" },
      ],
    });
    expect(candidates).toEqual([]);
  });
});

describe("所在は区間の重なりで見ない（本体の判断、0.46.0）", () => {
  it("同じ人物の所在が変わっても、変化イベントが無いだけでは候補にしない", () => {
    const facts: StoryFact[] = [
      fact({ id: "w1", subject: "char_001", predicate: "所在", value: "学校", storyTime: { day: 1, part: "朝" } }),
      fact({ id: "w2", subject: "char_001", predicate: "所在", value: "自宅", storyTime: { day: 1, part: "夜" } }),
    ];
    const found = findIntervalConflicts(buildAttributeIntervals(facts));
    expect(found).toEqual([]);
  });
});

