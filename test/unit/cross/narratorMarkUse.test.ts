import { describe, expect, test } from "vitest";
import { isMeaningfulValue } from "../../../src/core/characterExtractionValidation";
import {
  buildContradictionTermIndex,
  createContradictionMaterial,
  promptVersionWithNarrator,
} from "../../../src/core/contradictionMaterial";
import { characterExtractCacheKey, promptVersionWithKnownCast } from "../../../src/core/knownCharacterNames";
import { markedNarratorNotesFor } from "../../../src/core/narratorMark";
import { describeNarratorMove, findNarratorMovesOfWork } from "../../../src/core/narratorMoves";
import {
  episodeNarratorOf,
  resolveWorkNarrator,
  viewpointNarratorOf,
  viewpointNarratorsOf,
} from "../../../src/core/narratorNameSlip";
import {
  enrichForeignNarratorOf,
  ownNarratorContextOf,
  workNarratorContextAt,
  workNarratorContextOf,
} from "../../../src/core/sceneNarrators";
import { placeUnnamedNarrator } from "../../../src/core/unnamedNarrator";
import { describeCharacter } from "../../../src/core/settingsSummary";
import { emptyCharacter, type Character } from "../../../src/models/character";
import {
  buildCharacterExtractPrompt,
  CHARACTER_EXTRACT_VERSION,
  markedNarratorSentences,
} from "../../../src/prompts/characterExtract";
import { buildContradictionCheckPrompt } from "../../../src/prompts/contradictionCheck";
import { PROOFREAD_VERSION } from "../../../src/prompts/proofread";
import { buildEnrichPrompt, SETTINGS_ENRICH_VERSION } from "../../../src/prompts/settingsEnrich";

/**
 * 作者が付けた「地の文の語り手」の印を、抽出（P-04a）・矛盾検知（P-12）・推敲・
 * 場面の歯止めへ、推測より先に渡す（作者の答え 2026-12-06。設計書6.5.9）。
 *
 * **印が1つも無い作品では、今の動きを1文字も変えない**——各所でそれを先に見張る。
 */

function person(id: string, name: string, firstPerson: string, overrides: Partial<Character> = {}): Character {
  return {
    ...emptyCharacter(id, name),
    firstPerson: { default: firstPerson, variants: [] },
    appearedChapters: [1, 2, 3, 4, 5, 12],
    // 中身の無い記録は矛盾検知の材料に載らないので、役割を1つ持たせる
    role: `${name}の役割`,
    ...overrides,
  };
}

/** 名前の出ない一人称の地の文（`detectFirstPerson` が決める長さ） */
function narration(word: string, times = 14): string {
  return Array.from(
    { length: times },
    (_, index) =>
      `${word}は窓口の椅子に座っていた。冷えた蛍光灯の下で、書類の角が` +
      `わずかに反り返っている。外は雨だった。${index}`
  ).join("\n");
}

const haruto = person("char_001", "相沢春人", "僕");
// 主人公と同じ「僕」の脇役（6.5.12）。台帳にいると推測は黙る
const kouhai = person("char_002", "後輩", "僕");
const prince = person("char_003", "アレクシス", "余");

describe("作品の語り手の文脈（抽出・推敲・場面の歯止め）", () => {
  test("印が無ければ、話ごとに引いても作品の推測のまま（同じもの）", () => {
    const people = [person("char_001", "相沢春人", "俺"), prince];
    const base = workNarratorContextOf(narration("俺"), people);
    expect(base?.narrator).toEqual({ firstPerson: "俺", name: "相沢春人" });
    expect(workNarratorContextAt(base, people, [3])).toBe(base);
    expect(workNarratorContextAt(null, people, [3])).toBeNull();
  });

  test("印が無く同じ一人称が2人なら、今までどおり決めない", () => {
    expect(workNarratorContextOf(narration("僕"), [haruto, kouhai])).toBeNull();
  });

  test("すべての話の印があれば、推測より先に印の人物を作品の語り手にする", () => {
    const people = [{ ...haruto, narrates: {} }, kouhai];
    const context = workNarratorContextOf(narration("僕"), people);
    expect(context?.narrator).toEqual({ firstPerson: "僕", name: "相沢春人", byAuthor: true });
    expect(context?.narratorNames).toEqual(["相沢春人"]);
  });

  test("話の範囲の印は、その話のチャンクだけ語り手を替える。範囲の外は推測のまま", () => {
    const people = [person("char_001", "相沢春人", "俺"), { ...prince, narrates: { fromChapter: 12, untilChapter: 12 } }];
    const base = workNarratorContextOf(narration("俺"), people);
    expect(workNarratorContextAt(base, people, [12])?.narrator).toEqual({
      firstPerson: "余",
      name: "アレクシス",
      byAuthor: true,
    });
    expect(workNarratorContextAt(base, people, [3])).toBe(base);
    // 印のある話と無い話をまたぐチャンクは、作品の語り手のまま（どちらとも決めない）
    expect(workNarratorContextAt(base, people, [11, 12])).toBe(base);
  });

  test("推敲の名前のよじれも、すべての話の印を推測より先に見る。印が無ければ今のまま", () => {
    expect(resolveWorkNarrator(narration("僕"), [haruto, kouhai])).toBeNull();
    expect(resolveWorkNarrator(narration("僕"), [haruto, { ...kouhai, narrates: {} }])).toEqual({
      firstPerson: "僕",
      name: "後輩",
      byAuthor: true,
    });
  });
});

describe("抽出の頼み方（P-04a。版は 5.13 のまま）", () => {
  const base = {
    chunkText: narration("僕"),
    chapterLabel: "第4話",
    knownCharacterNames: ["相沢春人"],
  };

  test("印の無い作品・印の掛からない話では、頼み方は1文字も変わらない", () => {
    expect(markedNarratorNotesFor([haruto, kouhai], [4])).toEqual([]);
    expect(markedNarratorNotesFor([{ ...haruto, narrates: { fromChapter: 5 } }], [4])).toEqual([]);
    expect(buildCharacterExtractPrompt({ ...base, markedNarrators: [] })).toBe(
      buildCharacterExtractPrompt(base)
    );
  });

  test("印の掛かる話では、地の文の一人称を確定で渡す", () => {
    const notes = markedNarratorNotesFor([{ ...haruto, narrates: { fromChapter: 3, untilChapter: 10 } }, kouhai], [4]);
    expect(notes).toEqual([{ firstPerson: "僕", name: "相沢春人", range: "第3話〜第10話" }]);
    expect(markedNarratorSentences(notes)).toEqual([
      "地の文の一人称「僕」は相沢春人（第3話〜第10話）。この人物として読み取ってください。",
    ]);
    const prompt = buildCharacterExtractPrompt({ ...base, markedNarrators: notes });
    expect(prompt).toContain("地の文の一人称「僕」は相沢春人（第3話〜第10話）。この人物として読み取ってください。");

    const all = markedNarratorNotesFor([{ ...haruto, narrates: {} }], [4]);
    expect(markedNarratorSentences(all)).toEqual([
      "地の文の一人称「僕」は相沢春人。この人物として読み取ってください。",
    ]);
  });

  test("版は上げない（印の無い作品を読み直させない。印のある作品は鍵の指紋で分ける）", () => {
    expect(CHARACTER_EXTRACT_VERSION).toBe("5.13");
  });

  test("指示の言い回しが値に返ってきたら落とす（失敗3）", () => {
    expect(isMeaningfulValue("この人物として読み取ってください")).toBe(false);
    expect(isMeaningfulValue("地の文の一人称「僕」は相沢春人")).toBe(false);
    expect(isMeaningfulValue("物語の語り手。郵便局の窓口で働く")).toBe(true);
  });

  test("鍵：印が無ければ今のまま。印を付け外し・範囲を変えたら読み直す", () => {
    const plain = characterExtractCacheKey("ollama", "m", [haruto, kouhai]);
    expect(plain.promptVersion).toBe(promptVersionWithKnownCast(CHARACTER_EXTRACT_VERSION, [haruto, kouhai]));
    const marked = characterExtractCacheKey("ollama", "m", [{ ...haruto, narrates: {} }, kouhai]);
    const ranged = characterExtractCacheKey("ollama", "m", [{ ...haruto, narrates: { fromChapter: 3 } }, kouhai]);
    expect(marked.promptVersion).not.toBe(plain.promptVersion);
    expect(ranged.promptVersion).not.toBe(marked.promptVersion);
  });
});

describe("矛盾検知（P-12）", () => {
  function material(people: Character[]) {
    return createContradictionMaterial({
      people,
      places: [],
      worldItems: [],
      index: buildContradictionTermIndex({ people, places: [] }),
      worldviewMax: 30000,
    });
  }

  test("印が無く同じ一人称が2人載っていれば、今までどおり黙る", () => {
    const relevant = material([haruto, kouhai]).relevantFor(narration("僕"), 4, {
      carryOverText: "相沢春人は坂を下りた。後輩は窓口で待っていた。",
    });
    expect(relevant.narrator).toBeNull();
  });

  test("印があれば、推測で黙る作品でも印の人物を語り手にする", () => {
    const relevant = material([{ ...haruto, narrates: {} }, kouhai]).relevantFor(narration("僕"), 4, {
      carryOverText: "相沢春人は坂を下りた。後輩は窓口で待っていた。",
    });
    expect(relevant.narrator).toEqual({ firstPerson: "僕", name: "相沢春人", byAuthor: true });
  });

  test("印の人物が材料に載っていなくても、外さずに材料へ足す", () => {
    const marked = { ...haruto, narrates: {}, role: "郵便局員" };
    const relevant = material([marked, kouhai]).relevantFor(narration("僕"), 4, {
      carryOverText: "後輩は窓口で待っていた。",
    });
    expect(relevant.narrator).toEqual({ firstPerson: "僕", name: "相沢春人", byAuthor: true });
    expect(relevant.characters).toContain(describeCharacter(marked, []));
  });

  test("地の文の一人称が印の人物と違うチャンクでは、印の人物を名指ししない", () => {
    const people = [{ ...haruto, narrates: {} }, prince];
    const relevant = material(people).relevantFor(narration("余"), 12, {
      carryOverText: "アレクシスは回廊を歩いた。",
    });
    expect(relevant.narrator).toEqual({ firstPerson: "余", name: "アレクシス" });
  });

  test("鍵と頼み方：推測の語り手は今のまま。印の語り手は別の鍵と「作者の指定」の文", () => {
    const guessed = { firstPerson: "僕", name: "相沢春人" };
    const marked = { ...guessed, byAuthor: true as const };
    expect(promptVersionWithNarrator("1.10", guessed)).toBe(promptVersionWithNarrator("1.10", { ...guessed }));
    expect(promptVersionWithNarrator("1.10", marked)).not.toBe(promptVersionWithNarrator("1.10", guessed));

    const input = {
      chapterLabel: "第4話",
      chunkTextWithLineNumbers: narration("僕"),
      characterDetails: "",
      locationDetails: "",
      worldviewSummary: "",
      previousSynopses: "",
      categories: ["人物"] as const,
    };
    const guessedPrompt = buildContradictionCheckPrompt({ ...input, narrator: guessed });
    expect(guessedPrompt).toContain("上の設定で一人称が「僕」の人物は「相沢春人」だけです。");
    const markedPrompt = buildContradictionCheckPrompt({ ...input, narrator: marked });
    expect(markedPrompt).toContain("作者の指定で、この話の地の文の「僕」は「相沢春人」です。");
    expect(markedPrompt).not.toContain("だけです。");
  });
});

/**
 * 話ごとに印を使う4か所（名乗らない語り手の登録・移す案・推敲・再読込）も、
 * 印の無い作品では今のまま。印のある作品の動きは `narratorMarkByChapter.test.ts`
 */
describe("話ごとに印を使う所（印の無い作品では1文字も変わらない）", () => {
  const PRINCE_TEXT =
    "　余は先生の話をただ聞いていた。\n　余もいつか、この退屈な皇宮から出ることができるのだろうか。\n";
  const hero = person("char_001", "相沢春人", "俺", {
    changes: [
      {
        field: "role",
        value: "皇子",
        chapters: [12],
        timepointId: null,
        note: null,
        evidence: null,
        source: "extracted",
      },
    ],
  });
  const people = [hero, prince];
  const sources = [
    { label: "第3話", text: narration("俺"), chapter: 3 },
    { label: "第12話", text: PRINCE_TEXT, chapter: 12 },
  ];
  const base = workNarratorContextOf(narration("俺"), people);

  test("名乗らない語り手の登録：話を渡しても渡さなくても同じ置き場", () => {
    for (const cast of [[haruto], [haruto, kouhai], [prince]]) {
      expect(placeUnnamedNarrator(cast, "僕", [3])).toEqual(placeUnnamedNarrator(cast, "僕"));
    }
    expect(placeUnnamedNarrator([haruto, kouhai], "僕", [3]).kind).toBe("ambiguous");
  });

  test("移す案：見るのは作品の語り手だけで、疑った理由の文も今のまま", () => {
    expect(ownNarratorContextOf(hero, base, people)).toBe(base);
    expect(ownNarratorContextOf(prince, base, people)).toBeNull();
    expect(ownNarratorContextOf(haruto, null, [haruto, kouhai])).toBeNull();
    const found = findNarratorMovesOfWork(base, people, sources);
    expect(found.map((entry) => entry.source.name)).toEqual(["相沢春人"]);
    // 承認待ちのファイルへ書く中身なので、欄も増えないこと
    for (const item of found[0].items) expect(item).not.toHaveProperty("markedNarrator");
    expect(describeNarratorMove(found[0].items[0]).reason).toBe(
      "第12話は、地の文が「余」で語られる、ほかの語り手の場面だけの話です。語り手の取り違えで入った疑いがあります。" +
        "その場面の語り手を決められず、場面に名前の出る人物もいないので、外すだけになります。"
    );
  });

  test("推敲：話ごとに引いても作品の語り手そのもの。視点の札へ渡す形も同じ。版は上げない", () => {
    const work = resolveWorkNarrator(narration("俺"), people);
    expect(episodeNarratorOf(work, people, { chapterStart: 12, chapterEnd: 12 })).toBe(work);
    expect(work && viewpointNarratorsOf(work, people)).toEqual(work && viewpointNarratorOf(work, people));
    expect(viewpointNarratorsOf(work, people)).not.toHaveProperty("forChapters");
    expect(PROOFREAD_VERSION).toBe("1.14");
  });

  test("再読込：断りの文は今のまま。版は上げない", () => {
    const excerpts = sources.map(({ label, text }) => ({ label, text: text.trim() }));
    const foreign = enrichForeignNarratorOf(hero, excerpts, sources, base, people);
    expect(foreign).toEqual({
      note: {
        narratorName: "相沢春人",
        narratorFirstPerson: "俺",
        forms: [{ firstPerson: "余", speaker: null }],
      },
      excerptForms: [[], ["余"]],
    });
    const prompt = buildEnrichPrompt({
      workTitle: "作品",
      kind: "character",
      target: { kindLabel: "登場人物", name: "相沢春人", currentSettings: "" },
      excerpts,
      foreignNarrator: foreign,
    });
    expect(prompt).toContain(
      "--- 第12話 ---\n［注意：この抜粋には、地の文の語り手が相沢春人でない場面があります。" +
        "地の文が一人称「余」で語られている場面の語り手は、相沢春人（地の文の一人称「俺」）ではありません。" +
        "その場面の地の文の「余」の行動・考え・一人称を、相沢春人の資料に付けないでください。］\n"
    );
    expect(SETTINGS_ENRICH_VERSION).toBe("2.4");
  });
});
