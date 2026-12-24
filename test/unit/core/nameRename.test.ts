import { describe, expect, test } from "vitest";
import {
  ambiguousRenames,
  applyMappingToRecord,
  applyMappingToText,
  buildRenameMapping,
  mappingMayChangeAgain,
  planTextReplacements,
  type RenameMappingEntry,
} from "../../../src/core/nameRename";

/** 対応表から1件を名指しで取る。並び順にテストを縛らない */
function find(mapping: RenameMappingEntry[], from: string) {
  return mapping.find((entry) => entry.from === from);
}

describe("対応表の初期値（設計書6.37.3）", () => {
  test("フルネーム・姓・名の対応を作る", () => {
    const mapping = buildRenameMapping(
      { name: "マルキオ・イークェス", aliases: [] },
      "レオン・ヴァイス"
    );
    expect(find(mapping, "マルキオ・イークェス")?.to).toBe("レオン・ヴァイス");
    expect(find(mapping, "マルキオ")?.to).toBe("レオン");
    expect(find(mapping, "イークェス")?.to).toBe("ヴァイス");
    expect(find(mapping, "マルキオ")?.kind).toBe("part");
  });

  test("部分の数が合わなければ、部分の対応を作らない", () => {
    // どちらの部分がどこへ行くのかは機械には決められない。推測しない
    const mapping = buildRenameMapping(
      { name: "マルキオ・イークェス", aliases: [] },
      "レオン"
    );
    expect(mapping.filter((entry) => entry.kind === "part")).toHaveLength(0);
    expect(find(mapping, "マルキオ・イークェス")?.to).toBe("レオン");
  });

  test("別名は空のまま（変えない）", () => {
    // 推測で別名を変えない。付け替え先は作者に訊く
    const mapping = buildRenameMapping(
      { name: "マルキオ", aliases: ["マル", "イークェス卿"] },
      "レオン"
    );
    expect(find(mapping, "マル")?.to).toBe("");
    expect(find(mapping, "マル")?.kind).toBe("alias");
    expect(find(mapping, "マル")?.enabled).toBe(false);
  });

  test("2文字以下の名前は一括の既定から外す", () => {
    // 短い名前は普通名詞と重なりやすい。個別確認だけにする
    const mapping = buildRenameMapping({ name: "ミナ", aliases: [] }, "サラ");
    expect(find(mapping, "ミナ")?.enabled).toBe(false);
    expect(find(mapping, "ミナ")?.to).toBe("サラ");
  });

  test("3文字以上は既定で有効", () => {
    const mapping = buildRenameMapping({ name: "アリア", aliases: [] }, "サラ");
    expect(find(mapping, "アリア")?.enabled).toBe(true);
  });

  test("名前が変わらないなら対応を作らない", () => {
    const mapping = buildRenameMapping({ name: "アリア", aliases: [] }, "アリア");
    expect(mapping).toHaveLength(0);
  });

  test("旧読み→新読みの対応を作る（既定は無効）", () => {
    // 読みを対応表に入れないと、ルビの base だけが変わって
    // `｜源《さなだ》` という読めない形が残る
    const mapping = buildRenameMapping(
      { name: "真田", reading: "さなだ", aliases: [] },
      "源",
      "げん"
    );
    expect(find(mapping, "さなだ")?.to).toBe("げん");
    expect(find(mapping, "さなだ")?.kind).toBe("reading");
    // 「はな」のような読みは普通名詞と重なる。作者が選んだときだけ動かす
    expect(find(mapping, "さなだ")?.enabled).toBe(false);
  });

  test("読みが無い・変わらないなら読みの対応を作らない", () => {
    const noOld = buildRenameMapping({ name: "真田", aliases: [] }, "源", "げん");
    expect(noOld.filter((entry) => entry.kind === "reading")).toHaveLength(0);

    const noNew = buildRenameMapping(
      { name: "真田", reading: "さなだ", aliases: [] },
      "源"
    );
    expect(noNew.filter((entry) => entry.kind === "reading")).toHaveLength(0);

    const same = buildRenameMapping(
      { name: "真田", reading: "さなだ", aliases: [] },
      "眞田",
      "さなだ"
    );
    expect(same.filter((entry) => entry.kind === "reading")).toHaveLength(0);
  });
});

describe("ルビの読み（設計書6.37.3）", () => {
  const source = { name: "真田", reading: "さなだ", aliases: [] as string[] };

  /** 作者が確認画面で四角を全部押した状態にする */
  function allEnabled(mapping: RenameMappingEntry[]): RenameMappingEntry[] {
    return mapping.map((entry) => ({ ...entry, enabled: Boolean(entry.to) }));
  }

  test("読みも選べば、ルビの中の読みまで変わる", () => {
    const mapping = allEnabled(buildRenameMapping(source, "源", "げん"));
    expect(applyMappingToText("{真田|さなだ}が笑った。", mapping)).toBe(
      "{源|げん}が笑った。"
    );
    expect(applyMappingToText("｜真田《さなだ》が笑った。", mapping)).toBe(
      "｜源《げん》が笑った。"
    );
  });

  test("読みを選ばなければ、base だけが変わる", () => {
    const mapping = buildRenameMapping(source, "源", "げん").map((entry) => ({
      ...entry,
      // 読み以外は作者が選んだことにする（既定では読みだけが外れている）
      enabled: entry.kind !== "reading" && Boolean(entry.to),
    }));
    expect(applyMappingToText("{真田|さなだ}が笑った。", mapping)).toBe(
      "{源|さなだ}が笑った。"
    );
  });
});

describe("本文の置換の計画", () => {
  const mapping: RenameMappingEntry[] = [
    { from: "ミナモト", to: "ミナモリ", kind: "full", enabled: true },
    { from: "ミナ", to: "サラ", kind: "alias", enabled: true },
  ];

  test("長い名前を先に当てる", () => {
    const plan = planTextReplacements("ミナモトとミナ", mapping);
    expect(plan.map((item) => item.target)).toEqual(["ミナモト", "ミナ"]);
    expect(plan.map((item) => item.suggestion)).toEqual(["ミナモリ", "サラ"]);
  });

  test("外した対応と、付け替え先が空の対応は動かさない", () => {
    const plan = planTextReplacements("ミナモトとミナ", [
      { from: "ミナモト", to: "ミナモリ", kind: "full", enabled: false },
      { from: "ミナ", to: "", kind: "alias", enabled: true },
    ]);
    expect(plan).toHaveLength(0);
  });

  test("ルビの中も置き換えの対象にする", () => {
    const plan = planTextReplacements("{マルキオ|まるきお}が笑った。", [
      { from: "マルキオ", to: "レオン", kind: "full", enabled: true },
    ]);
    expect(plan).toHaveLength(1);
    expect(plan[0].line).toBe(1);
  });

  test("同じ行に同じ名前が2回出ても、2件目を1件目の位置に化けさせない", () => {
    // 提案パネルは行の中から original を indexOf で探す（`buildUniqueContext`）
    const plan = planTextReplacements("アリアとアリア", [
      { from: "アリア", to: "サラ", kind: "full", enabled: true },
    ]);
    expect(plan).toHaveLength(2);
    const line = "アリアとアリア";
    expect(line.indexOf(plan[0].original)).toBe(0);
    expect(line.indexOf(plan[1].original)).toBe(3);
  });

  test("理由には何をどう変えるかを書く", () => {
    const [item] = planTextReplacements("ミナモト", mapping);
    expect(item.reason).toBe("名前の付け替え：ミナモト → ミナモリ");
  });

  test("行番号は1始まり", () => {
    const plan = planTextReplacements("一行目\nミナモトが来た", mapping);
    expect(plan[0].line).toBe(2);
  });
});

/**
 * 提案パネルの適用処理（`proposalPanel.ts` の `applyIssue`）を写した手順。
 *
 * **本文を書き換える経路は増やさない**ので、付け替えの指摘は既存の口を
 * そのまま通らなければならない。あちらは1件ごとにファイルを読み直し、
 *
 *   1. その行に `original` がまだ在るか
 *   2. `original` の中の `target` の位置
 *   3. そこを `suggestion` で置き換える
 *
 * の順で当てる。ここで同じ順に当てて、**当て損ねる指摘が無いこと**と、
 * 結果が対応表どおりになることを確かめる。
 */
function applyLikeProposalPanel(
  text: string,
  plan: ReturnType<typeof planTextReplacements>
): { text: string; failed: number } {
  const lines = text.split("\n");
  let failed = 0;

  for (const item of plan) {
    const lineText = lines[item.line - 1];
    // 1. 検知からここまでの間に本文が変わっていないか
    if (lineText === undefined || !lineText.includes(item.original)) {
      failed++;
      continue;
    }
    const originalIndexInLine = lineText.indexOf(item.original);
    const targetIndexInOriginal = item.original.indexOf(item.target);
    if (targetIndexInOriginal === -1) {
      failed++;
      continue;
    }
    const at = originalIndexInLine + targetIndexInOriginal;
    lines[item.line - 1] =
      lineText.slice(0, at) +
      item.suggestion +
      lineText.slice(at + item.target.length);
  }

  return { text: lines.join("\n"), failed };
}

describe("提案パネルの適用経路に、そのまま乗る", () => {
  const mapping: RenameMappingEntry[] = [
    { from: "マルキオ・イークェス", to: "レオン・ヴァイス", kind: "full", enabled: true },
    { from: "マルキオ", to: "レオン", kind: "part", enabled: true },
    { from: "イークェス", to: "ヴァイス", kind: "part", enabled: true },
  ];
  const text = [
    "マルキオ・イークェスが門をくぐった。",
    "「マルキオ」と誰かが呼んだ。",
    "イークェス家の紋章が光る。",
  ].join("\n");

  // target が original に無い件も失敗に数えるので、target の実在もここで見ている
  // （無いと、適用が「指摘の位置を特定できませんでした」で止まる）
  test("1件ずつの適用（個別確認変換）が全件通る", () => {
    const plan = planTextReplacements(text, mapping);
    const applied = applyLikeProposalPanel(text, plan);
    expect(applied.failed).toBe(0);
  });

  test("まとめて適用した結果が、対応表どおりになる", () => {
    const plan = planTextReplacements(text, mapping);
    // 同じ本文を、こちらの当て方（1回走査）でも作ってみて突き合わせる
    expect(applyLikeProposalPanel(text, plan).text).toBe(
      applyMappingToText(text, mapping)
    );
  });

  test("長いほうを先に当てるので、姓名が二重に置き換わらない", () => {
    const plan = planTextReplacements(text, mapping);
    const applied = applyLikeProposalPanel(text, plan);
    expect(applied.text).toContain("レオン・ヴァイスが門をくぐった。");
    // 「レオン・ヴァイス」が「レオン・ヴァイス・ヴァイス」に化けない
    expect(applied.text).not.toContain("ヴァイス・ヴァイス");
  });

  test("まとめて適用の対象から外れない（修正案が空でない）", () => {
    // `applyVisible` は confidence が low か、修正案の無いものを掴まない
    for (const item of planTextReplacements(text, mapping)) {
      expect(item.suggestion).toBeTruthy();
    }
  });

  test("同じ行に2回出ても、両方が正しい位置に当たる", () => {
    const line = "アリアが笑い、アリアが泣いた。";
    const plan = planTextReplacements(line, [
      { from: "アリア", to: "サラ", kind: "full", enabled: true },
    ]);
    const applied = applyLikeProposalPanel(line, plan);
    expect(applied.failed).toBe(0);
    expect(applied.text).toBe("サラが笑い、サラが泣いた。");
  });
});

describe("文字列への当てはめ", () => {
  test("一度置き換えたところは、もう一度見ない", () => {
    // 順に当てると「アリア」が「ミナ」を経て「サラ」まで流れてしまう
    const result = applyMappingToText("アリアとミナ", [
      { from: "アリア", to: "ミナ", kind: "full", enabled: true },
      { from: "ミナ", to: "サラ", kind: "part", enabled: true },
    ]);
    expect(result).toBe("ミナとサラ");
  });

  test("当たらなければそのまま返す", () => {
    expect(
      applyMappingToText("だれも居ない", [
        { from: "アリア", to: "サラ", kind: "full", enabled: true },
      ])
    ).toBe("だれも居ない");
  });
});

/**
 * 資料へは何度も当てる（読めない資料が残ると、作者がもう一度押す。2026-12-24）。
 * 名前の組を総当たりにして、2度目・3度目で字が変わらないことを見る。
 */
describe("何度当てても同じ結果になる", () => {
  /** 含む・含まれる・同じ字で始まる・姓だけ・名だけ・区切りつき・入れ替え・助詞と見分けられない名前 */
  const NAMES = [
    "春野ユイ",
    "春野ユイカ",
    "春野ユリカ",
    "ユイカ",
    "ユイ",
    "春野",
    "春野 ユイ",
    "春野 ユイカ",
    "ユイ 春野",
    "マルキオ・イークェス",
    "イークェス・マルキオ",
    "イークェス・ユイカ",
    "マルキオ",
    "雪",
    "小雪",
    "雪村",
    "ゆき",
    "ゆきの",
  ];
  const PAIRS = NAMES.flatMap((from) => NAMES.filter((to) => to !== from).map((to) => [from, to] as const));
  /** 四角を全部押した状態（短い名前は既定で外れるが、作者は選べる） */
  const mappingOf = (from: string, to: string): RenameMappingEntry[] =>
    buildRenameMapping({ name: from, aliases: [] }, to).map((entry) => ({ ...entry, enabled: Boolean(entry.to) }));
  const scene = (name: string): string =>
    `${name}は${name}さまと呼ばれる。「${name}！」。${name}の兄と{${name}|よみ}、${name}くん。` +
    name.split(/[ ・]/u).join("、それから");
  const changes = (text: string, mapping: RenameMappingEntry[]): boolean => {
    const once = applyMappingToText(text, mapping);
    const second = applyMappingToText(once, mapping);
    return second !== once || applyMappingToText(second, mapping) !== once;
  };

  test("1人の付け替えの総当たり：2度目・3度目も同じ。変わる組は、必ず先に見分けられる", () => {
    const missed: string[] = [];
    const flagged: string[] = [];
    const changing: string[] = [];
    for (const [from, to] of PAIRS) {
      const mapping = mappingOf(from, to);
      const label = `${from}→${to}`;
      const changed = NAMES.some((other) => changes(`${scene(from)}\n${scene(other)}\n${scene(to)}`, mapping));
      const flag = mappingMayChangeAgain(mapping);
      if (changed) changing.push(label);
      if (flag) flagged.push(label);
      if (changed && !flag) missed.push(label);
    }
    expect(missed).toEqual([]);
    expect(changing).toContain("マルキオ・イークェス→イークェス・マルキオ");
    expect(changing).toContain("ゆきの→ゆき");
    // 広く取りすぎて「全部控える」になっていないこと
    for (const steady of ["春野ユイ→春野ユイカ", "ユイカ→春野ユイカ", "春野ユイカ→春野ユリカ", "ゆき→ゆきの"]) {
      expect(flagged).not.toContain(steady);
    }
    expect(flagged.length).toBeLessThan(PAIRS.length / 3);
  });

  test("名前の切れ端と地の文を無作為につないでも、見分けから漏れない", () => {
    // 前後の字とつながって旧い名前ができる形は、書き出しきれないので数で当てる（種は固定）
    let seed = 20261224;
    const pick = <T>(list: readonly T[]): T => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return list[Math.floor((seed / 2147483648) * list.length)];
    };
    const shards = [...new Set(NAMES.flatMap((name) => [...name].flatMap((_c, i) => [name.slice(i), name.slice(0, i + 1)])))];
    const missed: string[] = [];
    let changing = 0;
    for (let round = 0; round < 60_000; round++) {
      const [from, to] = pick(PAIRS);
      const [from2, to2] = pick(PAIRS);
      const mapping: RenameMappingEntry[] = [
        { from, to, kind: "full", enabled: true },
        ...(from2 === from ? [] : [{ from: from2, to: to2, kind: "alias" as const, enabled: round % 2 === 0 }]),
      ];
      const text = Array.from({ length: 6 }, () => pick([from, to, from2, to2, pick(shards), pick(shards), "の", "は"])).join("");
      if (!changes(text, mapping)) continue;
      changing++;
      if (!mappingMayChangeAgain(mapping)) missed.push(`${from}→${to}・${from2}→${to2}：${text}`);
    }
    expect(missed).toEqual([]);
    expect(changing).toBeGreaterThan(1000);
  });

  test("旧い名前は1度目で残らず新しくなる（残す側へ倒しすぎない）", () => {
    for (const [from, to] of PAIRS) {
      const mapping = mappingOf(from, to);
      if (ambiguousRenames(mapping).length > 0) continue;
      const full = mapping.filter((entry) => entry.kind === "full");
      const said = (name: string) => `${name}は${name}さまと呼ばれる。「${name}！」。${name}の兄と{${name}|よみ}。`;
      expect(applyMappingToText(said(from), mapping), `${from}→${to}`).toBe(said(to));
      expect(applyMappingToText(said(from), full), `${from}→${to}`).toBe(said(to));
    }
  });

  test("前から新しい名前で書いてあった所は変えない", () => {
    for (const [from, to] of PAIRS) {
      const mapping = mappingOf(from, to);
      if (mappingMayChangeAgain(mapping)) continue;
      const already = `${to}は${to}さまと呼ばれる。「${to}！」。${to}の兄。`;
      expect(applyMappingToText(already, mapping), `${from}→${to}`).toBe(already);
    }
  });

  test("2人ぶん・別名入りの対応表の総当たり", () => {
    let steady = 0;
    const missed: string[] = [];
    for (const [from, to] of PAIRS) {
      for (const [from2, to2] of PAIRS) {
        if (from === from2) continue;
        const mapping: RenameMappingEntry[] = [
          { from, to, kind: "full", enabled: true },
          { from: from2, to: to2, kind: "alias", enabled: true },
        ];
        if (mappingMayChangeAgain(mapping)) continue;
        steady++;
        if (changes([from, to, from2, to2].map(scene).join("\n"), mapping)) {
          missed.push(`${from}→${to}・${from2}→${to2}`);
        }
      }
    }
    expect(missed).toEqual([]);
    expect(steady).toBeGreaterThan(10_000);
  });

  test("入れ替えは、2度当てると元へ戻る（だから済んだ資料を控えて飛ばす）", () => {
    const swap: RenameMappingEntry[] = [
      { from: "アリア", to: "ミナモ", kind: "full", enabled: true },
      { from: "ミナモ", to: "アリア", kind: "full", enabled: true },
    ];
    expect(applyMappingToText("アリアとミナモ", swap)).toBe("ミナモとアリア");
    expect(mappingMayChangeAgain(swap)).toBe(true);
    // 玉突きも同じ
    expect(
      mappingMayChangeAgain([
        { from: "アリア", to: "ミナモ", kind: "full", enabled: true },
        { from: "ミナモ", to: "サラサ", kind: "alias", enabled: true },
      ])
    ).toBe(true);
    // 外した組は数えない
    expect(mappingMayChangeAgain([swap[0], { ...swap[1], enabled: false }])).toBe(false);
  });

  /** 字だけでは直せない形。隠さずに置き、控えて飛ばす側へ入ることを見る */
  test("縮める付け替えは、助詞とつながって2度目にも当たる（だから控えて飛ばす）", () => {
    const mapping: RenameMappingEntry[] = [{ from: "ゆきの", to: "ゆき", kind: "full", enabled: true }];
    const once = applyMappingToText("ゆきのの兄", mapping);
    expect(once).toBe("ゆきの兄");
    expect(applyMappingToText(once, mapping)).toBe("ゆき兄");
    expect(mappingMayChangeAgain(mapping)).toBe(true);
  });

  test("助詞と見分けられない名前は、残したことを言えるように組を返す", () => {
    const mapping: RenameMappingEntry[] = [{ from: "ゆき", to: "ゆきの", kind: "full", enabled: true }];
    expect(applyMappingToText("ゆきの手。ゆきは笑う。ゆきのは笑う。", mapping)).toBe(
      "ゆきの手。ゆきのは笑う。ゆきのは笑う。"
    );
    expect(ambiguousRenames(mapping)).toEqual(mapping);
    expect(ambiguousRenames([{ from: "由紀", to: "由紀乃", kind: "full", enabled: true }])).toEqual([]);
  });
});

/**
 * 本文の提案にも、もう新しい名前で書いてある所を並べない（2026-12-24）。並べると［まとめて適用］で
 * 作者の原稿に「春野ユイカカ」が入る。
 */
describe("本文の提案：もう新しい名前で書いてある所", () => {
  const NAMES = [
    "春野ユイ", "春野ユイカ", "春野ユリカ", "ユイカ", "ユイ", "春野", "春野 ユイ", "春野 ユイカ", "ユイ 春野",
    "マルキオ・イークェス", "イークェス・マルキオ", "イークェス・ユイカ", "雪", "小雪", "雪村", "ゆき", "ゆきの", "はる", "はると",
  ];
  const PAIRS = NAMES.flatMap((from) => NAMES.filter((to) => to !== from).map((to) => [from, to] as const));
  const mappingOf = (from: string, to: string): RenameMappingEntry[] =>
    buildRenameMapping({ name: from, aliases: [] }, to).map((entry) => ({ ...entry, enabled: Boolean(entry.to) }));
  /** まとめて適用（確かなものだけ）をした本文 */
  const applySure = (text: string, mapping: RenameMappingEntry[]): string =>
    applyLikeProposalPanel(text, planTextReplacements(text, mapping).filter((item) => !item.unsure)).text;
  const scene = (name: string): string =>
    [
      `${name}は笑う。`,
      `「${name}！」と${name}さまを呼ぶ。`,
      `${name}の兄と、${name}くん。`,
      `{${name}|よみ}と｜${name}《よみ》、${name}先生。`,
      name.split(/[ ・]/u).join("、それから"),
    ].join("\n");

  test("新しい名前が旧い名前を含むとき、手で直してあった所を並べない", () => {
    for (const [from, to] of [["春野ユイ", "春野ユイカ"], ["ユイカ", "春野ユイカ"]] as const) {
      const plan = planTextReplacements(`${to}は笑う。\n${from}も笑う。`, mappingOf(from, to));
      expect(plan.map((item) => [item.line, item.target, item.suggestion])).toEqual([[2, from, to]]);
      expect(plan[0].unsure).toBeUndefined();
    }
  });

  test("総当たり：まとめて適用したあとに出し直しても、まとめて適用できるものが並ばない", () => {
    const again: string[] = [];
    let sure = 0;
    for (const [from, to] of PAIRS) {
      const mapping = mappingOf(from, to);
      const text = `${scene(from)}\n${scene(to)}`;
      sure += planTextReplacements(text, mapping).filter((item) => !item.unsure).length;
      const once = applySure(text, mapping);
      if (applySure(once, mapping) !== once) again.push(`${from}→${to}`);
    }
    expect(again).toEqual([]);
    expect(sure).toBeGreaterThan(PAIRS.length * 5);
  });

  test("総当たり：字で決められる組では、当て終えた所は「低」でも並ばない", () => {
    const listed: string[] = [];
    let unsure = 0;
    for (const [from, to] of PAIRS) {
      const mapping = mappingOf(from, to);
      // 前から新しい名前で書いてあった所は変えず、旧い名前の所だけが確かなものとして並ぶ
      const plan = planTextReplacements(scene(from), mapping);
      if (mappingMayChangeAgain(mapping) || ambiguousRenames(mapping).length > 0) {
        unsure++;
        continue;
      }
      expect(plan.filter((item) => item.unsure), `${from}→${to}`).toEqual([]);
      if (planTextReplacements(applySure(scene(from), mapping), mapping).length > 0) listed.push(`${from}→${to}`);
    }
    expect(listed).toEqual([]);
    expect(unsure).toBeLessThan(PAIRS.length / 2);
  });

  test("「ゆき」→「ゆきの」の「ゆきの手」は、確かめる側へ。名前のあとに助詞・敬称・記号が続けば新しい名前とみなす", () => {
    const mapping = mappingOf("ゆき", "ゆきの");
    const plan = planTextReplacements("ゆきの手\nゆきのは笑う\nゆきのさん\n「ゆきの」\nゆきのの手\nゆきが来た", mapping);
    expect(plan.map((item) => [item.line, item.target, item.suggestion, item.unsure ?? false])).toEqual([
      [1, "ゆき", "ゆきの", true],
      [6, "ゆき", "ゆきの", false],
    ]);
    // 1件ずつ確かめて当てれば、その所はもう並ばない
    const { text } = applyLikeProposalPanel("ゆきの手", plan.slice(0, 1));
    expect(text).toBe("ゆきのの手");
    expect(planTextReplacements(text, mapping)).toEqual([]);
  });

  test("「ゆきの」→「ゆき」の「ゆきの兄」も、確かめる側へ", () => {
    const mapping = mappingOf("ゆきの", "ゆき");
    const plan = planTextReplacements("ゆきの兄\nゆきのの兄\nゆきのは笑う\nゆきのはなし\nゆきのさん", mapping);
    expect(plan.map((item) => [item.line, item.unsure ?? false])).toEqual([
      [1, true],
      [2, false],
      [3, false],
      [4, true],
      [5, false],
    ]);
  });

  test("姓と名の入れ替え：フルネームは確かなもの、姓だけ・名だけは確かめる側へ", () => {
    const mapping = mappingOf("マルキオ・イークェス", "イークェス・マルキオ");
    const plan = planTextReplacements("マルキオ・イークェス\nマルキオ\nイークェス・マルキオ", mapping);
    expect(plan.map((item) => [item.line, item.suggestion, item.unsure ?? false])).toEqual([
      [1, "イークェス・マルキオ", false],
      [2, "イークェス", true],
    ]);
  });
});

describe("レコードへの当てはめ", () => {
  const mapping: RenameMappingEntry[] = [
    { from: "マルキオ", to: "レオン", kind: "full", enabled: true },
  ];

  test("紹介などの文字列項目に当てる", () => {
    const record = {
      id: "char_001",
      name: "マルキオ",
      summary: "マルキオは剣士である",
      aliases: ["マルキオ様"],
    };
    const next = applyMappingToRecord(record, mapping);
    expect(next.summary).toBe("レオンは剣士である");
    expect(next.aliases).toEqual(["レオン様"]);
  });

  test("別名の読み（設計書6.42.2）は、別名と同じく鍵を付け替え、読みは変えない", () => {
    const record = {
      id: "char_001",
      name: "マルキオ",
      aliases: ["マルキオ様", "黒騎士"],
      aliasReadings: { マルキオ様: "まるきおさま", 黒騎士: "くろきし" },
    };
    const next = applyMappingToRecord(record, mapping);
    expect(next.aliasReadings).toEqual({ レオン様: "まるきおさま", 黒騎士: "くろきし" });
  });

  test("別名から外した呼び名の読みは消える", () => {
    const record = {
      id: "char_001",
      name: "ミナ",
      aliases: ["白姫", "黒騎士"],
      aliasReadings: { 白姫: "しらひめ", 黒騎士: "くろきし" },
    };
    const next = applyMappingToRecord(record, [], { dropAliases: ["白姫"] });
    expect(next.aliasReadings).toEqual({ 黒騎士: "くろきし" });
  });

  test("作者が書いたものは触らない", () => {
    // authorNotes と exportNote は絶対に自動更新しない（CLAUDE.md 規則2）
    const record = {
      id: "char_001",
      name: "マルキオ",
      authorNotes: "マルキオの由来はメモのとおり",
      exportNote: "マルキオは資料にだけ出す",
    };
    const next = applyMappingToRecord(record, mapping);
    expect(next.authorNotes).toBe("マルキオの由来はメモのとおり");
    expect(next.exportNote).toBe("マルキオは資料にだけ出す");
  });

  test("識別子は名前ではないので当てない", () => {
    const record = { id: "char_001", schemaVersion: "0.1", name: "マルキオ" };
    const next = applyMappingToRecord(record, mapping);
    expect(next.id).toBe("char_001");
    expect(next.schemaVersion).toBe("0.1");
  });

  test("本人のレコードは新しい名前と読みにする", () => {
    const record = {
      id: "char_001",
      name: "ミナ",
      reading: "みな",
      aliases: [] as string[],
    };
    // 「ミナ」は2文字なので対応表では無効。それでも本人の名前は変わる
    const next = applyMappingToRecord(
      record,
      [{ from: "ミナ", to: "サラ", kind: "full", enabled: false }],
      { newName: "サラ", newReading: "さら" }
    );
    expect(next.name).toBe("サラ");
    expect(next.reading).toBe("さら");
  });

  test("旧名を別名に残さない", () => {
    // 残すと用語ハイライトが旧名を拾い続ける（設計書6.37.3）
    const record = {
      id: "char_001",
      name: "ミナ",
      aliases: ["ミナ", "ミナちゃん"],
    };
    const next = applyMappingToRecord(record, [], {
      newName: "サラ",
      dropAliases: ["ミナ"],
    });
    expect(next.aliases).toEqual(["ミナちゃん"]);
  });

  test("別名が新しい名前と同じになったら落とす", () => {
    const record = { id: "char_001", name: "マルキオ", aliases: ["マルキオ"] };
    const next = applyMappingToRecord(record, mapping, { newName: "レオン" });
    expect(next.aliases).toEqual([]);
  });

  test("元のレコードは書き換えない", () => {
    const record = { id: "char_001", name: "マルキオ", summary: "マルキオの話" };
    applyMappingToRecord(record, mapping, { newName: "レオン" });
    expect(record.name).toBe("マルキオ");
    expect(record.summary).toBe("マルキオの話");
  });
});

describe("人物レコードの入れ子（設計書6.37.3）", () => {
  const mapping: RenameMappingEntry[] = [
    { from: "マルキオ", to: "レオン", kind: "full", enabled: true },
  ];

  /** 他人物が持つ「マルキオへの関係と呼称」。呼び方は authorLocked で守られている */
  function neighbour() {
    return {
      id: "char_002",
      name: "灯",
      relations: [{ name: "マルキオ", relation: "師匠" }],
      addressTerms: [
        {
          targetName: "マルキオ",
          targetId: null,
          authorLocked: true,
          forms: [{ term: "マルキオ様", category: null }],
        },
      ],
    };
  }

  test("他人物の relations と addressTerms の旧名を新名にする", () => {
    // 残すと、相関図に旧名の点線ノード（ゴースト）が出続ける（6.38.5）
    const next = applyMappingToRecord(neighbour(), mapping, {
      applyCharacterLinks: true,
    });
    expect(next.relations[0].name).toBe("レオン");
    expect(next.addressTerms[0].targetName).toBe("レオン");
  });

  test("呼び方そのものと authorLocked は触らない", () => {
    // `forms[].term` は作者が固定した呼び方。当てると作者の指定が壊れる
    const next = applyMappingToRecord(neighbour(), mapping, {
      applyCharacterLinks: true,
    });
    expect(next.addressTerms[0].forms[0].term).toBe("マルキオ様");
    expect(next.addressTerms[0].authorLocked).toBe(true);
  });

  test("指定しなければ入れ子は触らない", () => {
    // 人物以外のレコードにも `relations` という項目はありうる
    const next = applyMappingToRecord(neighbour(), mapping);
    expect(next.relations[0].name).toBe("マルキオ");
    expect(next.addressTerms[0].targetName).toBe("マルキオ");
  });

  test("元のレコードの入れ子も書き換えない", () => {
    const record = neighbour();
    applyMappingToRecord(record, mapping, { applyCharacterLinks: true });
    expect(record.relations[0].name).toBe("マルキオ");
    expect(record.addressTerms[0].targetName).toBe("マルキオ");
  });
});
