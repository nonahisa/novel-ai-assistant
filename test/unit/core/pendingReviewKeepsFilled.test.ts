import { describe, expect, test } from "vitest";
import { assembleCharacterReview } from "../../../src/core/pendingReview";
import { emptyCharacter, keepAuthorOnlyMarks, type Character } from "../../../src/models/character";

/**
 * 更新案は、積んだ時点の人物の写し。そのあとで「読み・容姿の補完」や編集の画面が入れた読みと容姿の細目が、
 * 承認で消えない（1.39.0 の見直しで見つけた。2027-01-01）。
 */
const looks = { age: null, height: null, build: null, hair: "黒い長髪", eyes: null, skin: null, distinctive: null, clothing: null } as unknown as Character["physical"];
const current: Character = { ...emptyCharacter("char_001", "灯"), reading: "あかり", physical: looks, personality: "静か" };
const proposal: Character = { ...emptyCharacter("char_001", "灯"), personality: "静か／頑固" };
const review = (character: Character) =>
  assembleCharacterReview([{ filePath: "p.json", kind: "update", character } as never], [current], []);

describe("積んだあとに入れた読みと容姿", () => {
  test("承認で書く人物に残り、差分にも「消える」と出ない", () => {
    const { items } = review(proposal);
    expect(items[0].update.character).toMatchObject({ physical: looks, reading: "あかり", personality: "静か／頑固" });
    expect(items[0].diff.changes.map((one) => one.label)).toEqual(["性格"]);
    expect(keepAuthorOnlyMarks(proposal, current)).toMatchObject({ physical: looks, reading: "あかり" });
  });

  test("あとから空にした容姿は、案の古い写しで戻さない", () => {
    expect(keepAuthorOnlyMarks({ ...proposal, physical: looks }, { ...current, physical: null }).physical).toBeNull();
  });

  test("読みを直す案と、名前を直す案の読みは、案のまま", () => {
    expect(keepAuthorOnlyMarks({ ...proposal, reading: "ともり" }, current).reading).toBe("ともり");
    expect(keepAuthorOnlyMarks({ ...proposal, name: "蓮" }, current).reading).toBeNull();
  });

  test("新しく作る案の容姿は、案のもの", () => {
    expect(keepAuthorOnlyMarks({ ...proposal, physical: looks }, {}).physical).toEqual(looks);
  });
});
