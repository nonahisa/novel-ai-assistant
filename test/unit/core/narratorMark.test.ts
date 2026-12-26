import { describe, expect, test } from "vitest";
import { mergeExtractedCharacters } from "../../../src/core/characterMerge";
import { unifyCharacters } from "../../../src/core/characterUnify";
import {
  formatNarratorChaptersForEdit,
  markedNarratorFor,
  markedNarratorsIn,
  NarratorMarkEditError,
  parseNarratorChaptersEdit,
} from "../../../src/core/narratorMark";
import { showsNarratorField } from "../../../src/core/narratorFieldShown";
import { applyCharacterEdits, SettingsEditError } from "../../../src/core/settingsEdit";
import {
  emptyCharacter,
  keepAuthorOnlyMarks,
  parseCharacter,
  type Character,
} from "../../../src/models/character";

/**
 * 作者が付ける「地の文の語り手」の印（作者の答え 2026-12-06。設計書6.5.9）。
 *
 * 語り手はこれまで、地の文の一人称と人物資料から**推測で**決めていた
 * （`detectNarrator`）。印は作者が付け外しするもので、AIの抽出・マージ・
 * 提案の採用では動かさない（CLAUDE.md 規則2。主人公の印・宿りと同じ扱い）。
 */

function person(id: string, name: string, firstPerson: string | null, overrides: Partial<Character> = {}): Character {
  return {
    ...emptyCharacter(id, name),
    firstPerson: { default: firstPerson, variants: [] },
    ...overrides,
  };
}

describe("印の読み込み", () => {
  test("印の無い古い資料は、そのまま読める（欄を足さない）", () => {
    const character = parseCharacter({ id: "char_001", name: "灯" });

    expect("narrates" in character).toBe(false);
  });

  test("すべての話（範囲なし）と、話の範囲つきの印を読める", () => {
    expect(parseCharacter({ id: "char_001", name: "灯", narrates: {} }).narrates).toEqual({});
    expect(
      parseCharacter({ id: "char_001", name: "灯", narrates: { fromChapter: 3, untilChapter: 10 } }).narrates
    ).toEqual({ fromChapter: 3, untilChapter: 10 });
  });

  test("壊れた形は読み込みエラーにする（黙って捨てない）", () => {
    expect(() => parseCharacter({ id: "char_001", name: "灯", narrates: true })).toThrow();
    expect(() => parseCharacter({ id: "char_001", name: "灯", narrates: { fromChapter: 0 } })).toThrow();
    expect(() =>
      parseCharacter({ id: "char_001", name: "灯", narrates: { fromChapter: "三" } })
    ).toThrow();
    expect(() =>
      parseCharacter({ id: "char_001", name: "灯", narrates: { fromChapter: 9, untilChapter: 4 } })
    ).toThrow();
  });
});

describe("範囲の欄の読み書き", () => {
  test("空欄は「すべて」。書いた範囲は読み戻しても変わらない", () => {
    expect(parseNarratorChaptersEdit("")).toEqual({});
    expect(parseNarratorChaptersEdit("すべて")).toEqual({});
    expect(parseNarratorChaptersEdit("第3話〜第10話")).toEqual({ fromChapter: 3, untilChapter: 10 });
    expect(parseNarratorChaptersEdit("３〜１０")).toEqual({ fromChapter: 3, untilChapter: 10 });
    expect(parseNarratorChaptersEdit("第5話〜")).toEqual({ fromChapter: 5 });
    expect(parseNarratorChaptersEdit("〜第8話")).toEqual({ untilChapter: 8 });
    for (const mark of [{}, { fromChapter: 3, untilChapter: 10 }, { fromChapter: 5 }, { untilChapter: 8 }, { fromChapter: 4, untilChapter: 4 }]) {
      expect(parseNarratorChaptersEdit(formatNarratorChaptersForEdit(mark))).toEqual(mark);
    }
  });

  test("読めない範囲は止める", () => {
    expect(() => parseNarratorChaptersEdit("そのうち")).toThrow(NarratorMarkEditError);
    expect(() => parseNarratorChaptersEdit("第9話〜第4話")).toThrow(/前です/);
    expect(() => parseNarratorChaptersEdit("第0話〜")).toThrow(/1から/);
  });
});

describe("作者だけが付け外しする", () => {
  test("作者が画面で付ければ付き、外せば欄ごと消える", () => {
    const marked = applyCharacterEdits(person("char_001", "灯", "僕"), {
      narrates: "1",
      narratesChapters: "第3話〜第10話",
    });
    expect(marked.narrates).toEqual({ fromChapter: 3, untilChapter: 10 });

    const all = applyCharacterEdits(person("char_001", "灯", "僕"), { narrates: "1", narratesChapters: "" });
    expect(all.narrates).toEqual({});

    const cleared = applyCharacterEdits(marked, { narrates: "", narratesChapters: "第3話〜第10話" });
    expect("narrates" in cleared).toBe(false);
  });

  test("印を付けずに範囲だけ書いたら断る。空欄のままなら、ほかの欄の保存を止めない", () => {
    const plain = person("char_001", "灯", "僕");
    for (const narratesChapters of ["第3話〜第10話", "すべて"]) {
      expect(() => applyCharacterEdits(plain, { narratesChapters })).toThrow("印を付けて");
      expect(() => applyCharacterEdits(plain, { narrates: "", narratesChapters })).toThrow("印を付けて");
    }
    expect(applyCharacterEdits(plain, { narratesChapters: "", role: "郵便局員" }).role).toBe("郵便局員");
    // 印を外すのと一緒に範囲も書き換えたら、どちらのつもりか分からない
    const marked = person("char_001", "灯", "僕", { narrates: { fromChapter: 3 } });
    expect(() => applyCharacterEdits(marked, { narrates: "", narratesChapters: "第5話〜" })).toThrow("印を付けて");
  });

  test("欄が届かなければ印は動かない（三人称の作品で欄を出さないとき）", () => {
    const marked = person("char_001", "灯", "僕", { narrates: { fromChapter: 2 } });
    const edited = applyCharacterEdits(marked, { role: "郵便局員" });

    expect(edited.narrates).toEqual({ fromChapter: 2 });
  });

  test("AIの提案を採る経路（authorConfirmed: false）では動かさない", () => {
    const marked = person("char_001", "灯", "僕", { narrates: {} });
    const edited = applyCharacterEdits(marked, { narrates: "" }, { authorConfirmed: false });
    expect(edited.narrates).toEqual({});

    const plain = applyCharacterEdits(person("char_002", "要", "俺"), { narrates: "1" }, { authorConfirmed: false });
    expect("narrates" in plain).toBe(false);
  });

  test("読めない範囲は保存を止める", () => {
    expect(() =>
      applyCharacterEdits(person("char_001", "灯", "僕"), { narrates: "1", narratesChapters: "いつか" })
    ).toThrow(SettingsEditError);
  });

  test("承認待ちの写しで、いまの記録の印を戻さない・消さない", () => {
    const current = person("char_001", "灯", "僕", { narrates: { fromChapter: 3 } });
    expect(keepAuthorOnlyMarks(person("char_001", "灯", "僕"), current).narrates).toEqual({ fromChapter: 3 });

    const stale = person("char_001", "灯", "僕", { narrates: {} });
    expect("narrates" in keepAuthorOnlyMarks(stale, person("char_001", "灯", "僕"))).toBe(false);
  });

  test("抽出のマージは印を書き換えない", () => {
    const marked = person("char_001", "灯", "僕", { narrates: { fromChapter: 3, untilChapter: 10 } });
    const result = mergeExtractedCharacters([marked], [
      { data: { name: "灯", role: "郵便局の窓口", firstPerson: "僕" }, chapters: [12] },
    ]);
    const merged = result.characters.find((character) => character.id === "char_001");

    expect(merged?.narrates).toEqual({ fromChapter: 3, untilChapter: 10 });
    const fresh = result.characters.filter((character) => character.id !== "char_001");
    for (const character of fresh) expect("narrates" in character).toBe(false);
  });

  test("「重複をまとめる」は、どちらかにある印を引き継ぐ。両方なら範囲を合わせる", () => {
    const { unified } = unifyCharacters(
      person("char_003", "相沢春人", "俺"),
      person("char_001", "春人", "俺", { narrates: { fromChapter: 2, untilChapter: 5 } })
    );
    expect(unified.narrates).toEqual({ fromChapter: 2, untilChapter: 5 });

    const { unified: both } = unifyCharacters(
      person("char_003", "相沢春人", "俺", { narrates: { fromChapter: 6 } }),
      person("char_001", "春人", "俺", { narrates: { fromChapter: 2, untilChapter: 5 } })
    );
    expect(both.narrates).toEqual({ fromChapter: 2 });

    const { unified: plain } = unifyCharacters(
      person("char_003", "相沢春人", "俺"),
      person("char_001", "春人", "俺")
    );
    expect("narrates" in plain).toBe(false);
  });
});

describe("話 n の地の文の語り手を、印から引く", () => {
  const haruto = person("char_001", "相沢春人", "俺");
  const prince = person("char_002", "殿下", "余");

  test("印が無ければ何も返さない（今の推測の動きのまま）", () => {
    expect(markedNarratorFor([haruto, prince], 1)).toBeNull();
    expect(markedNarratorsIn([haruto, prince], 1)).toEqual([]);
  });

  test("「すべて」の印は、どの話でもその人物を返す", () => {
    const people = [{ ...haruto, narrates: {} }, prince];
    expect(markedNarratorFor(people, 1)).toEqual({ firstPerson: "俺", name: "相沢春人", byAuthor: true });
    expect(markedNarratorFor(people, 40)).toEqual({ firstPerson: "俺", name: "相沢春人", byAuthor: true });
  });

  test("範囲の外の話では返さない", () => {
    const people = [{ ...haruto, narrates: { fromChapter: 3, untilChapter: 10 } }];
    expect(markedNarratorFor(people, 2)).toBeNull();
    expect(markedNarratorFor(people, 3)).toEqual({ firstPerson: "俺", name: "相沢春人", byAuthor: true });
    expect(markedNarratorFor(people, 10)).toEqual({ firstPerson: "俺", name: "相沢春人", byAuthor: true });
    expect(markedNarratorFor(people, 11)).toBeNull();
  });

  test("同じ話に印の人物が2人（場面で語り手が替わる）なら、一人称で絞る。絞れなければ決めない", () => {
    const people = [{ ...haruto, narrates: {} }, { ...prince, narrates: { fromChapter: 12, untilChapter: 12 } }];
    expect(markedNarratorsIn(people, 12).map((hint) => hint.name)).toEqual(["相沢春人", "殿下"]);
    expect(markedNarratorFor(people, 12)).toBeNull();
    expect(markedNarratorFor(people, 12, "余")).toEqual({ firstPerson: "余", name: "殿下", byAuthor: true });
    expect(markedNarratorFor(people, 12, "俺")).toEqual({ firstPerson: "俺", name: "相沢春人", byAuthor: true });
    expect(markedNarratorFor(people, 12, "僕")).toBeNull();
    // 1人しかいない話でも、違う一人称を指して訊かれたら答えない
    expect(markedNarratorFor(people, 5, "余")).toBeNull();
  });

  test("一人称の言い分けで語る印も引ける", () => {
    const people = [
      {
        ...haruto,
        firstPerson: { default: "俺", variants: [{ form: "僕", context: "敬語の場面", chapters: [4], evidence: null }] },
        narrates: {},
      },
    ];
    expect(markedNarratorFor(people, 4, "僕")).toEqual({ firstPerson: "僕", name: "相沢春人", byAuthor: true });
  });

  test("一人称の無い人物の印は、一人称を名指しできないので引かない", () => {
    const people = [person("char_009", "語り手", null, { narrates: {} })];
    expect(markedNarratorFor(people, 1)).toBeNull();
  });
});

describe("欄を出す作品", () => {
  const firstPersonEpisode =
    "俺は駅の階段を上った。" + "俺は窓口に立って、切手を数えた。".repeat(40) + "\n";
  const thirdPersonEpisode =
    "春人は駅の階段を上った。" + "春人は窓口に立って、切手を数えた。".repeat(40) + "\n";
  const scenes =
    thirdPersonEpisode +
    "◇◆◇◆\n" +
    "余は城の回廊を歩いた。余は父の背を思った。\n";

  test("三人称だけの作品には出さない", () => {
    expect(showsNarratorField([thirdPersonEpisode, thirdPersonEpisode], [])).toBe(false);
  });

  test("三人称の場面の地の文に一人称が1回だけ混じっても出さない（場面の線は2回）", () => {
    const slip = thirdPersonEpisode + "俺はもう帰りたい、と春人は思った。\n";
    expect(showsNarratorField([slip, thirdPersonEpisode], [])).toBe(false);
  });

  test("作品の地の文が一人称で語られていれば出す", () => {
    expect(showsNarratorField([firstPersonEpisode, firstPersonEpisode], [])).toBe(true);
  });

  test("一人称で語られる場面が1つだけなら出さない（三人称の地の文に心の声が混じった形）", () => {
    // 実データ「長命ハイエルフの投資運用」は23場面のうち1場面（「僕」2回）だけで出ていた
    expect(showsNarratorField([thirdPersonEpisode, scenes], [])).toBe(false);
  });

  test("一人称で語られる場面が2つ以上あれば出す（場面で語り手が替わる作品）", () => {
    expect(showsNarratorField([thirdPersonEpisode, scenes, scenes], [])).toBe(true);
  });

  test("印を付けた人物がいれば、判定が外れても出し続ける（作者が書いた値を見えなくしない）", () => {
    expect(
      showsNarratorField([thirdPersonEpisode], [person("char_001", "春人", "俺", { narrates: {} })])
    ).toBe(true);
  });
});
