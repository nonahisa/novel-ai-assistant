import { describe, expect, test } from "vitest";
import type { Chunk } from "../../../src/core/chunker";
import { validateCharacterExtractResult } from "../../../src/core/characterExtractionValidation";
import { mergeExtractedCharacters } from "../../../src/core/characterMerge";
import { replayExtraction } from "../../../src/core/externalExtractMerge";
import {
  describeNarratorMove,
  findNarratorMovesFor,
  findNarratorMovesOfWork,
} from "../../../src/core/narratorMoves";
import {
  episodeNarratorOf,
  findNarratorNameSlips,
  resolveWorkNarrator,
  viewpointNarratorsOf,
} from "../../../src/core/narratorNameSlip";
import { validateProofreadIssues } from "../../../src/core/proofreadValidation";
import {
  enrichForeignNarratorOf,
  ownNarratorContextOf,
  suspectForeignFirstPersonVariants,
  workNarratorContextOf,
} from "../../../src/core/sceneNarrators";
import { emptyCharacter, type Character, type NarratorMark } from "../../../src/models/character";
import type { RecordChange } from "../../../src/models/jsonValidation";
import type { CharacterExtractResult } from "../../../src/prompts/characterExtract";
import { buildEnrichPrompt } from "../../../src/prompts/settingsEnrich";

/**
 * 作者が付けた「地の文の語り手」の印を、**話ごとに**使う4か所（設計書6.5.9）。
 * 名乗らない語り手の登録・外す案と移す案・推敲・再読込の断り。
 *
 * 作り物は「主人公と同じ一人称の脇役」（6.5.12）の形——主人公 相沢春人と
 * 後輩の蓬田がどちらも地の文で「僕」と語る。推測（`detectNarrator`）は
 * 「僕」の持ち主が2人で黙るので、作者の印だけが手がかりになる。
 */

function person(
  id: string,
  name: string,
  firstPerson: string | null,
  overrides: Partial<Character> = {}
): Character {
  return {
    ...emptyCharacter(id, name),
    firstPerson: { default: firstPerson, variants: [] },
    ...overrides,
  };
}

function marked(character: Character, narrates: NarratorMark): Character {
  return { ...character, narrates };
}

const HARUTO = person("char_001", "相沢春人", "僕");
const YOMOGIDA = person("char_002", "蓬田", "僕");
const PRINCE = person("char_003", "アレクシス", "余");

/** 主人公の話（地の文の「僕」） */
const HARUTO_TEXT =
  "　僕は坂の途中で自転車を降りた。\n　僕の足首はまだ痛む。\n　鞄の中の手紙を、僕はもう一度数えた。\n";
/** 脇役の話（地の文の「僕」。主人公の名前は出ない） */
const YOMOGIDA_TEXT =
  "　僕は窓口で先輩の戻りを待っていた。\n　伝票の角が反り返っている。\n　僕は釣り銭を数え、僕の湯呑みを片づけた。\n";
const PRINCE_TEXT =
  "　余は先生の話をただ聞いていた。\n　余もいつか、この退屈な皇宮から出ることができるのだろうか。\n";

function chunkOf(text: string, start: number | null, end: number | null = start): Chunk {
  return {
    filePath: `本文/${start ?? "番外"}.txt`,
    index: 0,
    text,
    startLine: 0,
    hash: `h${start}-${end}`,
    chapterStart: start,
    chapterEnd: end,
  };
}

/** 2つの話をまとめたチャンク */
function mergedChunk(
  first: { text: string; chapter: number | null },
  second: { text: string; chapter: number | null }
): Chunk {
  const joined = `${first.text}\n${second.text}`;
  return {
    ...chunkOf(joined, first.chapter, second.chapter),
    segments: [
      {
        filePath: "本文/a.txt",
        chapterStart: first.chapter,
        chapterEnd: first.chapter,
        start: 0,
        end: first.text.length,
        startLine: 0,
      },
      {
        filePath: "本文/b.txt",
        chapterStart: second.chapter,
        chapterEnd: second.chapter,
        start: first.text.length + 1,
        end: joined.length,
        startLine: 0,
      },
    ],
  };
}

function change(
  field: string,
  value: string,
  chapters: number[],
  evidence: string | null = null
): RecordChange {
  return { field, value, chapters, timepointId: null, note: null, evidence, source: "extracted" };
}

/** 主人公 アジャーノ（俺）を作品の語り手とする文脈 */
function heroContext(people: Character[]) {
  return {
    narrator: { firstPerson: "俺", name: "アジャーノ" },
    narratorNames: ["アジャーノ"],
    people,
  };
}

describe("1. 名乗らない語り手の登録", () => {
  const EVIDENCE = "僕は窓口で先輩の戻りを待っていた";
  const ANSWER: CharacterExtractResult = {
    characters: [{ name: "僕", role: "窓口係", firstPerson: "僕", evidence: EVIDENCE }],
  };

  /** 検算 → マージを、製品・MCP と同じ道（`ExtractionReplay`）で通す */
  function merge(people: Character[], chunk: Chunk) {
    const result = replayExtraction({
      chunks: [{ chunk, parsed: ANSWER }],
      baseline: { characters: people, abilities: [], locations: [], organizations: [], world: [] },
      initialAbilityTerm: null,
      workNarrator: null,
    });
    expect(result.rejectedCharacters).toEqual([]);
    return { ...result.characters, merged: result.characterMerge };
  }
  const updatedNames = (people: Character[], chunk: Chunk) =>
    merge(people, chunk).updated.map((entry) => entry.name);

  test("その話に印が掛かる人へ寄せる（推測では2人いて決められない作品。範囲の端の3と10を含む）", () => {
    const people = [
      marked(HARUTO, { untilChapter: 2 }),
      marked(YOMOGIDA, { fromChapter: 3, untilChapter: 10 }),
    ];
    for (const chapter of [3, 10]) {
      const plan = merge(people, chunkOf(YOMOGIDA_TEXT, chapter));
      expect(plan.created).toEqual([]);
      expect(plan.merged?.unplacedNarrators).toEqual([]);
      // 既存への変更なので承認待ちへ回る（その場では書かない）
      expect(plan.updated.map((entry) => entry.name)).toEqual(["蓬田"]);
      expect(plan.updated[0].role).toBe("窓口係");
      // 仮の名前・代名詞を別名へ足さない
      expect(plan.updated[0].aliases).toEqual([]);
    }
  });

  test("印の範囲の外・話数の分からない話・印の無い作品では、今までどおり決めずに報告する", () => {
    const ranged = [HARUTO, marked(YOMOGIDA, { fromChapter: 3, untilChapter: 10 })];
    const cases: Array<[Character[], number | null]> = [
      [ranged, 2],
      [ranged, 11],
      [ranged, null],
      [[HARUTO, YOMOGIDA], 3],
    ];
    for (const [people, chapter] of cases) {
      const plan = merge(people, chunkOf(YOMOGIDA_TEXT, chapter));
      expect(plan.updated).toEqual([]);
      expect(plan.merged?.unplacedNarrators).toEqual([
        { firstPerson: "僕", candidates: ["相沢春人", "蓬田"] },
      ]);
    }
  });

  test("1つのチャンクに複数の話が入るとき、全部の話で同じ1人に決まるときだけ寄せる", () => {
    const people = [HARUTO, marked(YOMOGIDA, { fromChapter: 3, untilChapter: 4 })];
    const both = mergedChunk(
      { text: YOMOGIDA_TEXT, chapter: 3 },
      { text: HARUTO_TEXT, chapter: 4 }
    );
    expect(updatedNames(people, both)).toEqual(["蓬田"]);
    // 第5話は印の外。根拠が第4話だけにあっても、チャンクの話全部で見る
    const across = mergedChunk(
      { text: YOMOGIDA_TEXT, chapter: 4 },
      { text: HARUTO_TEXT, chapter: 5 }
    );
    expect(updatedNames(people, across)).toEqual([]);
    // 話数の分からない話が混ざるチャンクも決めない
    const unknown = mergedChunk(
      { text: YOMOGIDA_TEXT, chapter: 4 },
      { text: HARUTO_TEXT, chapter: null }
    );
    expect(updatedNames(people, unknown)).toEqual([]);
  });

  test("印の人物が2人いる話は、一人称で1人に絞れれば寄せ、絞れなければ決めない", () => {
    const byWord = [HARUTO, marked(YOMOGIDA, {}), marked(PRINCE, {})];
    expect(updatedNames(byWord, chunkOf(YOMOGIDA_TEXT, 3))).toEqual(["蓬田"]);
    const same = [marked(HARUTO, {}), marked(YOMOGIDA, {})];
    expect(updatedNames(same, chunkOf(YOMOGIDA_TEXT, 3))).toEqual([]);
  });

  test("一人称の合わない印・一人称の無い人物の印は使わない（「僕」の持ち主が1人なら今までの推測で寄る）", () => {
    expect(updatedNames([HARUTO, marked(PRINCE, {})], chunkOf(YOMOGIDA_TEXT, 3))).toEqual([
      "相沢春人",
    ]);
    const silent = marked(person("char_004", "店長", null), {});
    expect(updatedNames([HARUTO, silent], chunkOf(YOMOGIDA_TEXT, 3))).toEqual(["相沢春人"]);
  });

  test("前に作った仮の名前の記録があっても、作者の印を先に見る", () => {
    const placeholder = person("char_009", "語り手（僕）", "僕", {
      unnamedNarrator: { firstPerson: "僕" },
    });
    const people = [placeholder, marked(YOMOGIDA, { fromChapter: 3 })];
    expect(updatedNames(people, chunkOf(YOMOGIDA_TEXT, 3))).toEqual(["蓬田"]);
    expect(updatedNames(people, chunkOf(YOMOGIDA_TEXT, 2))).toEqual(["語り手（僕）"]);
  });

  test("作者が確定させた人物（autoGenerated: false）には、話数の追記だけ", () => {
    const author = marked({ ...YOMOGIDA, autoGenerated: false, role: "後輩" }, {});
    const plan = merge([HARUTO, author], chunkOf(YOMOGIDA_TEXT, 3));
    expect(plan.updated).toEqual([{ ...author, appearedChapters: [3] }]);
  });

  test("チャンクの話は候補だけが持ち、人物の記録へは写らない", () => {
    const validated = validateCharacterExtractResult(ANSWER, chunkOf(YOMOGIDA_TEXT, 3), {});
    const created = mergeExtractedCharacters([], validated.accepted).characters[0];
    expect(created.unnamedNarrator).toEqual({ firstPerson: "僕" });
    expect(created).not.toHaveProperty("narratorChapters");
  });
});

describe("2. 外す案と移す案", () => {
  const SOURCES = [
    { label: "第3話", text: HARUTO_TEXT, chapter: 3 },
    { label: "第10話", text: HARUTO_TEXT, chapter: 10 },
    { label: "第11話", text: YOMOGIDA_TEXT, chapter: 11 },
    { label: "第12話", text: PRINCE_TEXT, chapter: 12 },
  ];
  const TWELFTH = [{ label: "第12話", text: PRINCE_TEXT, chapter: 12 }];
  const mixed: Character = {
    ...HARUTO,
    role: "窓口係",
    changes: [
      change("role", "配達員", [3]),
      // 根拠の引用つき。「僕」の場面にあるので、一人称だけでは主人公の場面と区別できない
      change("role", "窓口係", [11], "僕は窓口で先輩の戻りを待っていた"),
      change("affiliation", "郵便局", [3, 11]),
      { ...change("summary", "作者が書いた紹介", [11]), source: "author" },
    ],
  };
  const hero = person("char_010", "アジャーノ", "俺", { changes: [change("role", "皇子", [12])] });

  test("印の語り手が別の人に決まる話の値だけを、その人を既定の移し先にして並べる", () => {
    const people = [
      marked(mixed, { fromChapter: 3, untilChapter: 10 }),
      marked(YOMOGIDA, { fromChapter: 11, untilChapter: 11 }),
    ];
    const found = findNarratorMovesOfWork(null, people, SOURCES);
    expect(found.map((entry) => entry.source.name)).toEqual(["相沢春人"]);
    expect(found[0].items.map((item) => item.value)).toEqual(["窓口係"]);
    expect(found[0].items[0].destination).toEqual({
      kind: "named",
      id: "char_002",
      name: "蓬田",
      candidates: [{ id: "char_002", name: "蓬田" }],
    });
    expect(describeNarratorMove(found[0].items[0]).reason).toBe(
      "第11話は、作者の指定で「蓬田」が地の文を語る話です。語り手の取り違えで入った疑いがあります。" +
        "移し先は、その場面の語り手の「蓬田」です。"
    );
  });

  test("印が無ければ、同じ一人称の脇役の話は今までどおり出ない", () => {
    expect(findNarratorMovesOfWork(null, [mixed, YOMOGIDA], SOURCES)).toEqual([]);
  });

  test("その話の印の語り手が主人公その人なら、ほかの一人称の場面だけの話でも疑わない", () => {
    expect(findNarratorMovesFor(hero, heroContext([hero]), [hero], TWELFTH)).toHaveLength(1);
    const own = marked(hero, { fromChapter: 12 });
    expect(findNarratorMovesFor(own, heroContext([own]), [own], TWELFTH)).toEqual([]);
  });

  test("印の人物が2人いる話は、場面の一人称で印の人を移し先に決める（名前が場面に出なくても）", () => {
    const people = [
      marked(hero, {}),
      marked(PRINCE, { fromChapter: 12, untilChapter: 12 }),
    ];
    const base = workNarratorContextOf(PRINCE_TEXT, people);
    expect(base?.narrator.name).toBe("アジャーノ");
    const items = findNarratorMovesFor(people[0], base, people, TWELFTH);
    expect(items[0].destination).toMatchObject({ kind: "named", id: "char_003" });
    expect(describeNarratorMove(items[0]).reason).toContain("地の文が「余」で語られる");
  });

  test("主人公の名前が出る話・主人公だけの一人称が地の文に出る話は、印があっても疑わない", () => {
    const people = [marked(mixed, { untilChapter: 10 }), marked(YOMOGIDA, { fromChapter: 11 })];
    const named = [
      { label: "第11話", text: `${YOMOGIDA_TEXT}　相沢春人は戻らなかった。\n`, chapter: 11 },
    ];
    expect(findNarratorMovesOfWork(null, people, named)).toEqual([]);

    const cast = [hero, marked(PRINCE, { fromChapter: 12 })];
    const heroTells = [{ label: "第12話", text: `${PRINCE_TEXT}　俺は串を置いた。\n`, chapter: 12 }];
    expect(findNarratorMovesFor(hero, heroContext(cast), cast, TWELFTH)).toHaveLength(1);
    expect(findNarratorMovesFor(hero, heroContext(cast), cast, heroTells)).toEqual([]);
  });

  test("話数の分からない話・一人称の無い人物の印・印の人物が2人いる同じ一人称の話では決めない", () => {
    const silent = [
      marked(mixed, { untilChapter: 10 }),
      marked(person("char_004", "店長", null), { fromChapter: 11 }),
    ];
    expect(findNarratorMovesOfWork(null, silent, SOURCES)).toEqual([]);
    const known = [marked(mixed, { untilChapter: 10 }), marked(YOMOGIDA, { fromChapter: 11 })];
    expect(
      findNarratorMovesOfWork(null, known, [{ label: "番外", text: YOMOGIDA_TEXT, chapter: null }])
    ).toEqual([]);
    const both = [marked(mixed, { fromChapter: 3 }), marked(YOMOGIDA, { fromChapter: 11 })];
    expect(findNarratorMovesOfWork(null, both, SOURCES)).toEqual([]);
  });

  test("1つのファイルに複数の話が入る出典は、全部の話で決まるときだけ印を使う", () => {
    const cast = (from: number) => [
      marked(mixed, { untilChapter: from - 1 }),
      marked(YOMOGIDA, { fromChapter: from }),
    ];
    const source = [
      { label: "第10〜11話", text: YOMOGIDA_TEXT, chapter: 11, chapterStart: 10 },
    ];
    expect(findNarratorMovesOfWork(null, cast(10), source)).toHaveLength(1);
    expect(findNarratorMovesOfWork(null, cast(11), source)).toEqual([]);
  });

  test("外す案（一人称の言い分け）も、印の語り手が本人の話は疑わず、別の人の話は疑う", () => {
    const subject = person("char_010", "アジャーノ", "俺", {
      firstPerson: {
        default: "俺",
        variants: [{ form: "余", context: null, chapters: [12], evidence: null }],
      },
    });
    const suspects = (own: Character, others: Character[]) => {
      const people = [own, ...others];
      const context = ownNarratorContextOf(own, heroContext(people), people);
      return context ? suspectForeignFirstPersonVariants(own, context, TWELFTH) : [];
    };
    expect(suspects(subject, [])).toHaveLength(1);
    expect(suspects(subject, [marked(PRINCE, { fromChapter: 12 })])).toHaveLength(1);
    expect(suspects(marked(subject, { fromChapter: 12 }), [PRINCE])).toEqual([]);
  });
});

describe("3. 推敲の話ごとの語り手", () => {
  const people = [
    marked(HARUTO, { untilChapter: 2 }),
    marked(YOMOGIDA, { fromChapter: 3, untilChapter: 10 }),
  ];
  const slipText = `${YOMOGIDA_TEXT}　蓬田は湯を沸かした。\n`;
  const at = (chapterStart: number | null, chapterEnd = chapterStart) => ({
    chapterStart,
    chapterEnd,
  });
  const work = { firstPerson: "俺", name: "誰か" };

  test("範囲つきの印があれば、その話の語り手で名前のよじれを見る（範囲の端の3と10を含む）", () => {
    expect(resolveWorkNarrator(slipText, people)).toBeNull();
    for (const chapter of [3, 10]) {
      const narrator = episodeNarratorOf(null, people, at(chapter));
      expect(narrator).toEqual({ firstPerson: "僕", name: "蓬田", byAuthor: true });
      expect(findNarratorNameSlips({ text: slipText, narrator, people }).slips).toMatchObject([
        { original: "蓬田は", suggestion: "僕は" },
      ]);
    }
    // 主人公の話では「蓬田は」はよじれではない
    const first = episodeNarratorOf(null, people, at(2));
    expect(first?.name).toBe("相沢春人");
    expect(findNarratorNameSlips({ text: slipText, narrator: first, people }).slips).toEqual([]);
  });

  test("印の掛からない話・話数の分からない話・またがる話は、作品の語り手のまま（決まらなければ見ない）", () => {
    expect(episodeNarratorOf(work, people, at(11))).toBe(work);
    expect(episodeNarratorOf(work, people, at(null))).toBe(work);
    expect(episodeNarratorOf(work, people, at(2, 3))).toBe(work);
    expect(episodeNarratorOf(work, [HARUTO, YOMOGIDA], at(3))).toBe(work);
    expect(episodeNarratorOf(null, people, at(11))).toBeNull();
    expect(findNarratorNameSlips({ text: slipText, narrator: null, people })).toEqual({
      slips: [],
      skipped: "no_narrator",
    });
  });

  test("印の人物が2人いる話・一人称の無い人物の印は、作品の語り手のまま", () => {
    expect(
      episodeNarratorOf(work, [marked(HARUTO, {}), marked(YOMOGIDA, {})], at(3))
    ).toBe(work);
    expect(
      episodeNarratorOf(work, [marked(person("char_004", "店長", null), {})], at(3))
    ).toBe(work);
  });

  test("印の無い作品では、視点の札へ渡す語り手も今までの形のまま（話ごとの口を付けない）", () => {
    const narrator = viewpointNarratorsOf({ firstPerson: "僕", name: "相沢春人" }, [HARUTO]);
    expect(narrator && Object.keys(narrator)).toEqual(["firstPerson", "nameForms"]);
    expect(narrator).toEqual({ firstPerson: "僕", nameForms: ["相沢春人"] });
    expect(viewpointNarratorsOf(null, [HARUTO, YOMOGIDA])).toBeNull();
  });

  test("視点の札は、まとめたチャンクの中でも指摘の行の話の語り手で見る", () => {
    // 代名詞の無い場面は、その話の語り手が決まっているときだけ語り手の場面と見なす。
    // 語り手の名前が主語に2回立てば三人称の語り（語り手を取り違えると答えが変わる）
    const quiet =
      "　相沢春人は坂を上る。\n　相沢春人は灯りを見た。\n　店長は内心、この無口な配達員を気に入っていた。\n";
    const chunk = mergedChunk({ text: quiet, chapter: 2 }, { text: quiet, chapter: 3 });
    const issue = (line: number) => ({
      line,
      original: "店長は内心、この無口な配達員を気に入っていた。",
      suggestion: "",
      reason: "視点",
      explanation: "語りの中に、店長の「内心」が言い切られています",
      confidence: "medium",
    });
    const result = validateProofreadIssues(
      { issues: [issue(3), issue(7)] },
      chunk,
      [],
      viewpointNarratorsOf(null, people)
    );
    // 第2話（1〜3行目）の語り手は相沢春人なので三人称の場面。第3話（5〜7行目）は蓬田
    expect(result.rejected.map((entry) => entry.reason)).toEqual(["not_first_person_scene"]);
    expect(result.accepted.map((entry) => entry.line)).toEqual([7]);
  });
});

describe("4. 再読込（P-20）の断り", () => {
  const SOURCES = [
    { label: "第3話", text: HARUTO_TEXT, chapter: 3 },
    { label: "第11話", text: YOMOGIDA_TEXT, chapter: 11 },
    { label: "第12話", text: PRINCE_TEXT, chapter: 12 },
  ];
  const excerpts = SOURCES.map(({ label, text }) => ({ label, text: text.trim() }));
  const promptOf = (
    target: Character,
    base: ReturnType<typeof workNarratorContextOf>,
    people: Character[]
  ) =>
    buildEnrichPrompt({
      workTitle: "作品",
      kind: "character",
      target: { kindLabel: "登場人物", name: target.name, currentSettings: "" },
      excerpts,
      foreignNarrator: enrichForeignNarratorOf(target, excerpts, SOURCES, base, people),
    });

  test("印の語り手が別の人の話の抜粋に、その人を名指しして断る（一人称が同じでも）", () => {
    const people = [
      marked(HARUTO, { fromChapter: 3, untilChapter: 10 }),
      marked(YOMOGIDA, { fromChapter: 11, untilChapter: 11 }),
      marked(PRINCE, { fromChapter: 12 }),
    ];
    const prompt = promptOf(people[0], null, people);
    expect(prompt).toContain(`--- 第3話 ---\n${HARUTO_TEXT.trim()}`);
    expect(prompt).toContain(
      "--- 第11話 ---\n［注意：この抜粋には、地の文の語り手が相沢春人でない場面があります。" +
        "地の文が一人称「僕」で語られている場面の語り手は、相沢春人ではありません。" +
        "その場面の地の文の「僕」の行動・考え・一人称を、相沢春人の資料に付けないでください。" +
        "その場面の語り手は蓬田です。］\n"
    );
    expect(prompt).toContain(
      "地の文が一人称「余」で語られている場面の語り手は、相沢春人（地の文の一人称「僕」）ではありません。" +
        "その場面の地の文の「余」の行動・考え・一人称を、相沢春人の資料に付けないでください。" +
        "その場面の語り手はアレクシスです。］"
    );
  });

  test("印の掛かる話では、主人公でない人物もその話の語り手として断りを決める", () => {
    const text = `${PRINCE_TEXT}\n◇◆◇◆\n\n　俺は串焼きを頬張った。\n　俺はもう一本頼んだ。\n`;
    const prince = marked(PRINCE, { fromChapter: 12 });
    const found = enrichForeignNarratorOf(
      prince,
      [{ label: "第12話", text: text.trim() }],
      [{ label: "第12話", text, chapter: 12 }],
      null,
      [prince]
    );
    expect(found?.excerptForms).toEqual([["俺"]]);
    expect(found?.note.narratorName).toBe("アレクシス");
  });

  test("印の無い作品・印で決まらない話では、断りも頼み方も今までと同じ", () => {
    const hero = person("char_010", "アジャーノ", "俺");
    const plain = [hero, PRINCE];
    const before = enrichForeignNarratorOf(hero, excerpts, SOURCES, heroContext(plain));
    expect(before && Object.keys(before)).toEqual(["note", "excerptForms"]);
    const elsewhere = [hero, marked(PRINCE, { fromChapter: 20 })];
    expect(promptOf(hero, heroContext(elsewhere), elsewhere)).toBe(
      promptOf(hero, heroContext(plain), plain)
    );
    expect(promptOf(HARUTO, null, [HARUTO, YOMOGIDA])).not.toContain("［注意：");
  });
});
