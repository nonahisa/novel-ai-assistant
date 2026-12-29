import { describe, expect, test } from "vitest";
import {
  emptyCharacter,
  type AddressTerm,
  type Character,
} from "../../../src/models/character";
import {
  buildRelationGraph,
  countUnresolved,
  filterRelationGraph,
  isolatedNodes,
  lastChapterOf,
  normalizeUpToChapter,
  restrictUnresolved,
  UNRESOLVED_ID_PREFIX,
  type RelationGraph,
} from "../../../src/core/relationGraph";

/**
 * 人物相関図の材料（設計書6.38.1）。
 *
 * 画面は描くだけで、組み立てはすべてここが持つ。図の見え方の不具合は
 * 実機でしか気づけないが、材料の組み立て違い（線が二重になる・相手を
 * 取り違える・黙って落とす）はここで止められる。
 */

function character(
  id: string,
  name: string,
  extra: Partial<Character> = {}
): Character {
  return { ...emptyCharacter(id, name), ...extra };
}

/** 呼称を1件作る。forms の中身は term しか見ないので、ほかは空にする */
function address(
  targetName: string,
  terms: string[],
  targetId: string | null = null
): AddressTerm {
  return {
    targetName,
    targetId,
    authorLocked: false,
    forms: terms.map((term) => ({
      term,
      category: null,
      context: null,
      firstChapter: null,
      lastChapter: null,
      status: "current" as const,
      evidence: null,
    })),
  };
}

/** 呼称の1形態を、使い始めた話数つきで作る */
function addressForm(term: string, firstChapter: number | null) {
  return {
    term,
    category: null,
    context: null,
    firstChapter,
    lastChapter: null,
    status: "current" as const,
    evidence: null,
  };
}

describe("最終話", () => {
  test("登場話数の件数ではなく、話番号のいちばん後ろを返す", () => {
    // 第1話と第5話に出た人物1人だけなら、最終話は5（件数の2ではない）
    const graph = buildRelationGraph([
      character("char_001", "灯", { appearedChapters: [1, 5] }),
    ]);
    expect(lastChapterOf(graph)).toBe(5);
  });

  test("呼称が始まった話も数える", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        appearedChapters: [1, 2],
        addressTerms: [
          {
            targetName: "月島",
            targetId: null,
            authorLocked: false,
            forms: [addressForm("先生", 8)],
          },
        ],
      }),
      character("char_002", "月島", { appearedChapters: [1] }),
    ]);
    expect(lastChapterOf(graph)).toBe(8);
  });

  test("つまみの値：最終話以上は「最終話まで」（null）へ寄せる", () => {
    // 数字のまま持つと、資料が増えたときに古い最終話で図が止まる
    expect(normalizeUpToChapter(19, 19)).toBeNull();
    expect(normalizeUpToChapter(25, 19)).toBeNull();
    expect(normalizeUpToChapter(null, 19)).toBeNull();
    expect(normalizeUpToChapter(undefined, 19)).toBeNull();
    expect(normalizeUpToChapter(Number.NaN, 19)).toBeNull();
  });

  test("つまみの値：途中の話はそのまま、1より前は第1話", () => {
    expect(normalizeUpToChapter(5, 19)).toBe(5);
    expect(normalizeUpToChapter(4.6, 19)).toBe(5);
    expect(normalizeUpToChapter(0, 19)).toBe(1);
  });

  test("つまみの値：話数の記録が無い作品では絞らない", () => {
    expect(normalizeUpToChapter(3, 0)).toBeNull();
  });

  test("話数の記録が1つも無ければ0", () => {
    const graph = buildRelationGraph([character("char_001", "灯")]);
    expect(lastChapterOf(graph)).toBe(0);
  });
});

describe("辺のまとめ方", () => {
  test("向きの違う関係が1本にまとまる", () => {
    // A→B「師匠」とB→A「弟子」で線を2本引くと、同じ2人の間に
    // 線が何本も走って読めない図になる
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        relations: [{ name: "月島", relation: "師匠" }],
      }),
      character("char_002", "月島", {
        relations: [{ name: "灯", relation: "弟子" }],
      }),
    ]);

    expect(graph.edges).toHaveLength(1);
    const edge = graph.edges[0];
    expect([edge.a, edge.b]).toEqual(["char_001", "char_002"]);
    expect(edge.weight).toBe(2);
    expect(edge.labels).toEqual([
      // 関係は話数を持たない（`relations` は名前と言葉だけ）
      {
        from: "char_001",
        to: "char_002",
        kind: "relation",
        text: "師匠",
        firstChapter: null,
      },
      {
        from: "char_002",
        to: "char_001",
        kind: "relation",
        text: "弟子",
        firstChapter: null,
      },
    ]);
  });

  test("呼称と関係が同じ辺に載る", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        relations: [{ name: "月島", relation: "師匠" }],
        addressTerms: [address("月島", ["先生", "師匠殿"])],
      }),
      character("char_002", "月島", {}),
    ]);

    expect(graph.edges).toHaveLength(1);
    // 関係1つ＋呼称2つ。太さは本数で決まる
    expect(graph.edges[0].weight).toBe(3);
    expect(graph.edges[0].labels.map((label) => label.kind)).toEqual([
      "relation",
      "address",
      "address",
    ]);
    expect(graph.edges[0].labels.map((label) => label.text)).toEqual([
      "師匠",
      "先生",
      "師匠殿",
    ]);
  });

  test("同じ言葉を二度数えない", () => {
    // 資料の重複で太さだけが増えると、関係の濃さを読み違える
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        relations: [
          { name: "月島", relation: "師匠" },
          { name: "月島", relation: "師匠" },
        ],
      }),
      character("char_002", "月島", {}),
    ]);
    expect(graph.edges[0].weight).toBe(1);
  });

  test("自分への呼称は辺にしない", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        addressTerms: [address("灯", ["わたし"])],
      }),
    ]);
    expect(graph.edges).toHaveLength(0);
    expect(graph.unresolved).toHaveLength(0);
  });
});

describe("名前の解決の厳しさ（設計書6.38.1）", () => {
  test("名前の一部が一致しただけでは結ばない", () => {
    // 未登録の「アリシア」の中に登録済みの「リシア」が入っているだけで
    // 結ぶと、資料のどこにも無い線が図に現れる
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        relations: [{ name: "アリシア", relation: "友人" }],
      }),
      character("char_002", "リシア", {}),
    ]);

    expect(graph.unresolved).toEqual([
      {
        fromId: "char_001",
        targetName: "アリシア",
        kind: "relation",
        reason: "notFound",
      },
    ]);
    expect(graph.edges[0].b).toBe(UNRESOLVED_ID_PREFIX + "アリシア");
  });

  test("同じ名前が複数の人物に当たるときは結ばない", () => {
    // 先勝ちで結ぶと、別人に線が引かれたまま誰も気づけない
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        relations: [{ name: "ハナ", relation: "友人" }],
      }),
      character("char_002", "花村", { aliases: ["ハナ"] }),
      character("char_003", "華岡", { aliases: ["ハナ"] }),
    ]);

    expect(graph.unresolved).toEqual([
      {
        fromId: "char_001",
        targetName: "ハナ",
        kind: "relation",
        reason: "ambiguous",
      },
    ]);
    expect(graph.edges[0].b).toBe(UNRESOLVED_ID_PREFIX + "ハナ");
  });

  test("姓だけ・名だけで呼んでいれば結ぶ", () => {
    // 名前の広げ方（`expandNameVariants`）はそのまま効かせる。
    // 厳しくするのは「全体が一致すること」だけである
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        relations: [{ name: "マルキオ", relation: "師匠" }],
      }),
      character("char_002", "マルキオ・イークェス", {}),
    ]);

    expect(graph.unresolved).toHaveLength(0);
    expect(graph.edges[0].b).toBe("char_002");
  });
});

describe("相手の解決", () => {
  test("targetId があればそれを使う", () => {
    // 名前で引くと別人に当たる場面でも、idの指し先が正である
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        addressTerms: [address("月島", ["先生"], "char_003")],
      }),
      character("char_002", "月島", {}),
      character("char_003", "マルキオ", {}),
    ]);

    expect(graph.edges).toHaveLength(1);
    expect([graph.edges[0].a, graph.edges[0].b]).toEqual([
      "char_001",
      "char_003",
    ]);
  });

  test("targetId の指し先が消えていれば、名前で引き直す", () => {
    // 人物を消したり分けたりしたあと、古いidが残っていることがある。
    // 辺ごと落とすと、資料にある関係が黙って消える
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        addressTerms: [address("月島", ["先生"], "char_999")],
      }),
      character("char_002", "月島", {}),
    ]);

    expect([graph.edges[0].a, graph.edges[0].b]).toEqual([
      "char_001",
      "char_002",
    ]);
  });

  test("別名でも引き当てる", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        relations: [{ name: "灯火", relation: "幼なじみ" }],
      }),
      character("char_002", "月島", { aliases: ["灯火"] }),
    ]);

    expect([graph.edges[0].a, graph.edges[0].b]).toEqual([
      "char_001",
      "char_002",
    ]);
  });

  test("長い名前が勝つ", () => {
    // 「マルキオ・イークェス」を「マルキオ」で引き当てて別人にしない
    const graph = buildRelationGraph([
      character("char_001", "マルキオ", {}),
      character("char_002", "マルキオ・イークェス", {}),
      character("char_003", "灯", {
        relations: [{ name: "マルキオ・イークェス", relation: "同僚" }],
      }),
    ]);

    expect(graph.edges).toHaveLength(1);
    expect([graph.edges[0].a, graph.edges[0].b]).toEqual([
      "char_002",
      "char_003",
    ]);
  });

  test("解決できない相手は unresolved に残り、仮ノードになる", () => {
    // 落とすと、抽出漏れに気づく機会が消える（設計書6.38.5）
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        relations: [{ name: "名も無き剣士", relation: "恩人" }],
        addressTerms: [address("名も無き剣士", ["旦那", "先生"])],
      }),
    ]);

    expect(graph.unresolved).toEqual([
      {
        fromId: "char_001",
        targetName: "名も無き剣士",
        kind: "relation",
        reason: "notFound",
      },
      {
        fromId: "char_001",
        targetName: "名も無き剣士",
        kind: "address",
        reason: "notFound",
      },
    ]);

    const provisional = graph.nodes.filter((node) => node.provisional);
    expect(provisional).toHaveLength(1);
    expect(provisional[0].id).toBe(UNRESOLVED_ID_PREFIX + "名も無き剣士");
    // 呼び方が3通りあっても、足りていない相手は1人である
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0].weight).toBe(3);
  });
});

describe("孤立している人物", () => {
  test("関係も呼称も無い人物を拾う", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        relations: [{ name: "月島", relation: "師匠" }],
      }),
      character("char_002", "月島", {}),
      character("char_003", "通行人", {}),
    ]);
    expect(isolatedNodes(graph).map((node) => node.id)).toEqual(["char_003"]);
  });
});

describe("絞り込み", () => {
  function sample(): Character[] {
    return [
      character("char_001", "灯", {
        affiliation: "窓口課",
        appearedChapters: [1, 2, 3],
        relations: [{ name: "月島", relation: "師匠" }],
        addressTerms: [address("月島", ["先生"])],
      }),
      character("char_002", "月島", {
        affiliation: "窓口課",
        appearedChapters: [1, 2],
      }),
      character("char_003", "顔だけの人", {
        affiliation: "生活保護課",
        appearedChapters: [7],
      }),
    ];
  }

  test("孤立ノードは既定で畳む", () => {
    const result = filterRelationGraph(buildRelationGraph(sample()));
    expect(result.graph.nodes.map((node) => node.id)).toEqual([
      "char_001",
      "char_002",
    ]);
    expect(result.hiddenIsolated.map((node) => node.name)).toEqual([
      "顔だけの人",
    ]);
  });

  test("全部出す切替で戻る", () => {
    const result = filterRelationGraph(buildRelationGraph(sample()), {
      showIsolated: true,
    });
    expect(result.graph.nodes).toHaveLength(3);
    expect(result.hiddenIsolated).toEqual([]);
  });

  test("種類で辺を絞ると、太さも数え直す", () => {
    const result = filterRelationGraph(buildRelationGraph(sample()), {
      kinds: ["address"],
    });
    expect(result.graph.edges).toHaveLength(1);
    expect(result.graph.edges[0].weight).toBe(1);
    expect(result.graph.edges[0].labels[0].text).toBe("先生");
  });

  test("第N話までに出ていない人物は落ちる", () => {
    const result = filterRelationGraph(buildRelationGraph(sample()), {
      upToChapter: 6,
      showIsolated: true,
    });
    // 第7話が初登場の「顔だけの人」は、第6話までの図にはまだ居ない
    expect(result.graph.nodes.map((node) => node.id)).toEqual([
      "char_001",
      "char_002",
    ]);
  });

  test("初登場が第N話より後なら、そのあと何話出ていても落ち、相手の辺も消える", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        appearedChapters: [1, 2],
        relations: [{ name: "月島", relation: "師匠" }],
      }),
      character("char_002", "月島", { appearedChapters: [3, 4, 5, 6] }),
    ]);
    const result = filterRelationGraph(graph, {
      upToChapter: 2,
      showIsolated: true,
    });
    expect(result.graph.nodes.map((node) => node.id)).toEqual(["char_001"]);
    expect(result.graph.edges).toEqual([]);
  });

  test("飛び飛びに登場していても、初登場が第N話までなら残る", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", { appearedChapters: [1, 3] }),
    ]);
    const result = filterRelationGraph(graph, {
      upToChapter: 2,
      showIsolated: true,
    });
    expect(result.graph.nodes.map((node) => node.id)).toEqual(["char_001"]);
    // 大きさは第2話までの登場話数で数える（第3話はまだ来ていない）
    expect(result.graph.nodes[0].chapterCount).toBe(1);
  });

  test("話数の記録がある呼称は、第N話より後に始まったものを引かない", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        appearedChapters: [1, 2, 3, 4, 5],
        addressTerms: [
          {
            targetName: "月島",
            targetId: null,
            authorLocked: false,
            forms: [addressForm("月島さん", 1), addressForm("先生", 5)],
          },
        ],
      }),
      character("char_002", "月島", { appearedChapters: [1, 5] }),
    ]);
    const atThree = filterRelationGraph(graph, { upToChapter: 3 });
    expect(atThree.graph.edges).toHaveLength(1);
    expect(atThree.graph.edges[0].labels.map((label) => label.text)).toEqual([
      "月島さん",
    ]);
    expect(atThree.graph.edges[0].weight).toBe(1);

    const atFive = filterRelationGraph(graph, { upToChapter: 5 });
    expect(atFive.graph.edges[0].labels.map((label) => label.text)).toEqual([
      "月島さん",
      "先生",
    ]);
  });

  test("呼称がまだ1つも始まっていなければ、その線は引かない", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        appearedChapters: [1, 2, 3],
        addressTerms: [
          {
            targetName: "月島",
            targetId: null,
            authorLocked: false,
            forms: [addressForm("先生", 3)],
          },
        ],
      }),
      character("char_002", "月島", { appearedChapters: [1] }),
    ]);
    const result = filterRelationGraph(graph, { upToChapter: 2 });
    expect(result.graph.edges).toEqual([]);
    // 線が無くなった2人は孤立として畳む（消えたのではない）
    expect(result.hiddenIsolated.map((node) => node.name)).toEqual([
      "灯",
      "月島",
    ]);
  });

  test("話数の記録が無い関係と呼称は、両端が出ていれば引く", () => {
    // 関係（relations）は話数を持たない。呼称も firstChapter が空のものがある。
    // 分からないものを消すと、作者が手で書いた線が黙って消える
    const result = filterRelationGraph(buildRelationGraph(sample()), {
      upToChapter: 1,
    });
    expect(result.graph.edges).toHaveLength(1);
    expect(
      result.graph.edges[0].labels.map((label) => label.text).sort()
    ).toEqual(["先生", "師匠"].sort());
  });

  test("話数を指定しなければ全部出て、最終話を指定したときと同じになる", () => {
    const graph = buildRelationGraph(sample());
    const all = filterRelationGraph(graph, { showIsolated: true });
    const atLast = filterRelationGraph(graph, {
      upToChapter: lastChapterOf(graph),
      showIsolated: true,
    });
    expect(all.graph.nodes.map((node) => node.id)).toEqual([
      "char_001",
      "char_002",
      "char_003",
    ]);
    expect(atLast).toEqual(all);
  });

  test("登場話数の記録が無い人物は、どの話でも出す", () => {
    // 古い資料や作者が手で足した人物。分からないものを消さない
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        appearedChapters: [1],
        relations: [{ name: "月島", relation: "師匠" }],
      }),
      character("char_002", "月島", {}),
    ]);
    const result = filterRelationGraph(graph, { upToChapter: 1 });
    expect(result.graph.nodes.map((node) => node.id)).toEqual([
      "char_001",
      "char_002",
    ]);
  });

  test("仮ノードは登場話数では落とさない", () => {
    // 登場話数が空なのは資料が無いからで、条件に外れたわけではない
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        appearedChapters: [2, 3],
        relations: [{ name: "名も無き剣士", relation: "恩人" }],
      }),
    ]);
    const result = filterRelationGraph(graph, { upToChapter: 2 });
    expect(result.graph.nodes.map((node) => node.provisional)).toEqual([
      false,
      true,
    ]);
    expect(result.graph.unresolved).toHaveLength(1);

    // 呼んだ側がまだ出ていなければ、仮ノードも一緒に消える
    const before = filterRelationGraph(graph, { upToChapter: 1 });
    expect(before.graph.nodes).toEqual([]);
    expect(before.graph.unresolved).toEqual([]);
  });

  test("所属で絞る", () => {
    const result = filterRelationGraph(buildRelationGraph(sample()), {
      affiliations: ["生活保護課"],
      showIsolated: true,
    });
    expect(result.graph.nodes.map((node) => node.id)).toEqual(["char_003"]);
  });

  test("所属を1つも選ばなければ、誰も出ない", () => {
    // チェックを全部外したのに全員出てくると、外した意味が分からない
    const result = filterRelationGraph(buildRelationGraph(sample()), {
      affiliations: [],
      showIsolated: true,
    });
    expect(result.graph.nodes).toEqual([]);
  });
});

describe("第M〜N話の相関図（作者の答え 2026-11-10）", () => {
  /**
   * 灯は第1〜2話だけ、月島は第1話と第5〜6話、犬は第4話だけ。
   * 灯→月島の関係は話数なし、灯→月島の呼称「先生」は第1話から、
   * 月島→犬の呼称「ポチ」は第6話から。
   */
  function rangeSample(): Character[] {
    return [
      character("char_001", "灯", {
        appearedChapters: [1, 2],
        relations: [{ name: "月島", relation: "師匠" }],
        addressTerms: [
          {
            targetName: "月島",
            targetId: null,
            authorLocked: false,
            forms: [addressForm("先生", 1)],
          },
        ],
      }),
      character("char_002", "月島", {
        appearedChapters: [1, 5, 6],
        addressTerms: [
          {
            targetName: "犬",
            targetId: null,
            authorLocked: false,
            forms: [addressForm("ポチ", 6)],
          },
        ],
      }),
      character("char_003", "犬", { appearedChapters: [4] }),
    ];
  }

  test("第M話より前にしか出ていない人物は落ちる", () => {
    const result = filterRelationGraph(buildRelationGraph(rangeSample()), {
      fromChapter: 3,
      upToChapter: 6,
      showIsolated: true,
    });
    expect(result.graph.nodes.map((node) => node.id)).toEqual([
      "char_002",
      "char_003",
    ]);
  });

  test("範囲の端（M・N ちょうど）に出た人物は残る", () => {
    const graph = buildRelationGraph(rangeSample());
    const atFour = filterRelationGraph(graph, {
      fromChapter: 4,
      upToChapter: 4,
      showIsolated: true,
    });
    expect(atFour.graph.nodes.map((node) => node.id)).toEqual(["char_003"]);
    const fromTwo = filterRelationGraph(graph, {
      fromChapter: 2,
      upToChapter: 2,
      showIsolated: true,
    });
    expect(fromTwo.graph.nodes.map((node) => node.id)).toEqual(["char_001"]);
  });

  test("丸の大きさは範囲の中の登場回数", () => {
    const result = filterRelationGraph(buildRelationGraph(rangeSample()), {
      fromChapter: 5,
      upToChapter: 6,
      showIsolated: true,
    });
    const tsukishima = result.graph.nodes.find((node) => node.id === "char_002");
    // 第1話の登場は範囲の外なので数えない
    expect(tsukishima?.chapterCount).toBe(2);
    expect(tsukishima?.appearedChapters).toEqual([5, 6]);
  });

  test("関係と呼称は第N話までに始まったものを引く（第M話より前に始まっていても引く）", () => {
    const graph = buildRelationGraph(rangeSample());
    // 灯と月島が両方出る第1〜2話。「先生」（第1話から）も関係も引く
    const early = filterRelationGraph(graph, { fromChapter: 1, upToChapter: 2 });
    expect(early.graph.edges).toHaveLength(1);
    expect(
      early.graph.edges[0].labels.map((label) => label.text).sort()
    ).toEqual(["先生", "師匠"].sort());

    // 第4〜5話：月島と犬が範囲に居るが、「ポチ」は第6話からなので引かない
    const middle = filterRelationGraph(graph, { fromChapter: 4, upToChapter: 5 });
    expect(middle.graph.edges).toEqual([]);

    // 第4〜6話なら「ポチ」が始まっている
    const late = filterRelationGraph(graph, { fromChapter: 4, upToChapter: 6 });
    expect(late.graph.edges.map((edge) => edge.labels[0].text)).toEqual(["ポチ"]);
  });

  test("登場話数の記録が無い人物は、範囲を狭めても出す", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        appearedChapters: [5],
        relations: [{ name: "月島", relation: "師匠" }],
      }),
      character("char_002", "月島", {}),
    ]);
    const result = filterRelationGraph(graph, { fromChapter: 5, upToChapter: 5 });
    expect(result.graph.nodes.map((node) => node.id)).toEqual([
      "char_001",
      "char_002",
    ]);
  });

  test("仮ノードは、範囲でも登場話数では落とさない", () => {
    const graph = buildRelationGraph([
      character("char_001", "灯", {
        appearedChapters: [3],
        relations: [{ name: "名も無き剣士", relation: "恩人" }],
      }),
    ]);
    const result = filterRelationGraph(graph, { fromChapter: 3, upToChapter: 3 });
    expect(result.graph.nodes.map((node) => node.provisional)).toEqual([
      false,
      true,
    ]);
  });

  test("第1話からを指定しても、指定しないのと同じ", () => {
    const graph = buildRelationGraph(rangeSample());
    expect(
      filterRelationGraph(graph, { fromChapter: 1, showIsolated: true })
    ).toEqual(filterRelationGraph(graph, { showIsolated: true }));
  });
});

describe("注記の件数（設計書6.38.5）", () => {
  /**
   * 灯 — 月島 の鎖。月島だけが「ハナ」（同名が2人いて決められない）を呼ぶ。
   *
   * 灯を中心にして1次までを出すと、点線の「ハナ」は2次なので図に出ない。
   */
  function ambiguousAtSecondRing(): Character[] {
    return [
      character("char_001", "灯", {
        relations: [{ name: "月島", relation: "師匠" }],
      }),
      character("char_002", "月島", {
        relations: [{ name: "ハナ", relation: "友人" }],
      }),
      character("char_003", "花村", { aliases: ["ハナ"] }),
      character("char_004", "華岡", { aliases: ["ハナ"] }),
    ];
  }

  test("全体図では、内訳が全体を超えない", () => {
    const graph = buildRelationGraph(ambiguousAtSecondRing());
    const counts = countUnresolved(graph);

    expect(counts).toEqual({ unresolvedCount: 1, ambiguousCount: 1 });
  });

  test("一覧を絞るときは、呼んだ側だけでなく相手も見る", () => {
    // 直った経路のうち「一覧の絞り込み」だけを取り出して見る。ここが
    // 呼んだ側（fromId）だけを見ると、点線の出ていない相手が残る
    const filtered = filterRelationGraph(
      buildRelationGraph(ambiguousAtSecondRing()),
      { showIsolated: true }
    );
    // 月島（呼んだ側）は図に居るが、点線の「ハナ」は1次までに入らない
    const visible = new Set(["char_001", "char_002"]);

    expect(restrictUnresolved(filtered.graph, visible)).toEqual([]);
  });

  test("一覧に残っていても、点線が出ていない相手は数えない", () => {
    // 直った経路のうち「数え方」だけを取り出して見る。一覧の絞り込みが
    // 甘くても、注記の内訳が全体を超えないことをここで担保する
    const graph: RelationGraph = {
      nodes: [
        {
          id: "char_001",
          name: "灯",
          affiliation: null,
          chapterCount: 1,
          appearedChapters: [1],
          provisional: false,
        },
      ],
      edges: [],
      unresolved: [
        {
          fromId: "char_001",
          targetName: "ハナ",
          kind: "relation",
          reason: "ambiguous",
        },
      ],
    };

    expect(countUnresolved(graph)).toEqual({
      unresolvedCount: 0,
      ambiguousCount: 0,
    });
  });
});

describe("名札の下の1行（その人が何者か。作者の答え 2026-12-29、D0174）", () => {
  const whoOf = (role: string | null, extra: Partial<Character> = {}) =>
    buildRelationGraph([character("char_001", "灯", { role, ...extra })]).nodes[0].who;

  test("役どころの、いちばん前のひと区切りを出す", () => {
    expect(whoOf("教師")).toBe("教師");
    expect(whoOf("霊。塔に憑いている")).toBe("霊");
    expect(whoOf("医師（麻酔担当）")).toBe("医師");
  });

  test("書かれていなければ出さない。主人公の印があれば「主人公」", () => {
    expect(whoOf(null)).toBeUndefined();
    expect(whoOf(null, { isProtagonist: true })).toBe("主人公");
    expect(whoOf("学生", { isProtagonist: true })).toBe("学生");
  });

  test("名前と同じ役どころは、2度書かない", () => {
    expect(whoOf("灯")).toBeUndefined();
  });
});
