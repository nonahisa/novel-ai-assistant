import { describe, expect, test } from "vitest";
import {
  overlayPendingUpdates,
  restorePendingIdentity,
} from "../../../src/core/pendingMergeBase";
import type { PendingUpdate } from "../../../src/core/pendingReview";
import { emptyCharacter, type AddressTerm, type Character } from "../../../src/models/character";

/**
 * 承認待ちの更新案を、次のマージの土台にする（設計書6.17.2「この話だけの抽出」）。
 *
 * 入口から通す試験は `features/extractThisEpisode.test.ts`。ここでは、入口からは
 * 作りにくい組み合わせ（名前・番号の重なり・作者の印）だけを見る。
 */

const person = (id: string, name: string, patch: Partial<Character> = {}): Character => ({
  ...emptyCharacter(id, name),
  ...patch,
});

const pending = (character: Character, patch: Partial<PendingUpdate> = {}): PendingUpdate => ({
  character,
  filePath: `/work/.aiwriter/pending-characters/${character.id}.json`,
  ...patch,
});

const address = (targetName: string, authorLocked: boolean, term: string): AddressTerm => ({
  targetName,
  targetId: null,
  authorLocked,
  forms: [
    {
      term,
      category: null,
      context: null,
      firstChapter: 1,
      lastChapter: 1,
      status: "current",
      evidence: null,
    },
  ],
});

describe("更新案を重ねる", () => {
  test("案の無い人物は、台帳のものがそのまま（並びも変えない）", () => {
    const ledger = [person("char_001", "灯"), person("char_002", "澪")];

    const base = overlayPendingUpdates(ledger, [pending(person("char_002", "澪", { role: "妹" }))]);

    expect(base.characters[0]).toBe(ledger[0]);
    expect(base.characters.map((entry) => entry.name)).toEqual(["灯", "澪"]);
    expect(base.characters[1].role).toBe("妹");
    expect([...base.overlaid.keys()]).toEqual(["char_002"]);
  });

  test("新しく作る案（番号は仮）は重ねない", () => {
    const ledger = [person("char_000", "灯")];

    const base = overlayPendingUpdates(ledger, [
      pending(person("char_000", "別の人"), { kind: "creation" }),
    ]);

    expect(base.characters[0]).toBe(ledger[0]);
    expect(base.overlaid.size).toBe(0);
  });

  test("番号が重なった資料では、名前まで同じほうにだけ重ねる", () => {
    const ledger = [person("char_001", "灯"), person("char_001", "澪")];

    const base = overlayPendingUpdates(ledger, [pending(person("char_001", "澪", { role: "妹" }))]);

    expect(base.characters[0].role).toBeNull();
    expect(base.characters[1].role).toBe("妹");
  });

  test("作者だけが書く欄と印は、いまの台帳のもの", () => {
    const current = person("char_001", "灯", {
      authorNotes: "いまのメモ",
      exportNote: "いまの備考",
      isProtagonist: true,
      distinctFrom: [{ id: "char_002", name: "澪" }] as unknown as Character["distinctFrom"],
      rejectedRelations: [
        { target: "澪", relation: "姉", rejectedAt: "2026-12-01T00:00:00.000Z", via: "extraction" },
      ] as Character["rejectedRelations"],
    });
    const stale = person("char_001", "灯", {
      authorNotes: "古いメモ",
      role: "案内人",
      relations: [{ name: "澪", relation: "姉" }],
    });

    const [merged] = overlayPendingUpdates([current], [pending(stale)]).characters;

    expect(merged.role).toBe("案内人");
    expect(merged.authorNotes).toBe("いまのメモ");
    expect(merged.exportNote).toBe("いまの備考");
    expect(merged.isProtagonist).toBe(true);
    expect(merged.distinctFrom).toEqual(current.distinctFrom);
    // 作者が退けた関係は、案の写しに残っていても戻さない
    expect(merged.relations).toEqual([]);
    expect(merged.rejectedRelations).toEqual(current.rejectedRelations);
  });

  test("固定した呼称は台帳のもの。案だけにある呼称は残し、案に無い固定の呼称は足す", () => {
    const current = person("char_001", "灯", {
      addressTerms: [address("澪", true, "先輩"), address("蓮", true, "師匠")],
    });
    const stale = person("char_001", "灯", {
      addressTerms: [address("澪", false, "澪ちゃん"), address("凪", false, "凪くん")],
    });

    const [merged] = overlayPendingUpdates([current], [pending(stale)]).characters;

    expect(
      merged.addressTerms.map((entry) => [entry.targetName, entry.forms[0].term, entry.authorLocked])
    ).toEqual([
      ["澪", "先輩", true],
      ["凪", "凪くん", false],
      ["蓮", "師匠", true],
    ]);
  });
});

describe("名前が違う案", () => {
  test("名前を直す案は、台帳の名前でも案の名前でも引けて、最後に案の名前へ戻る", () => {
    const update = pending(person("char_001", "灯", { reading: "あかり", role: "案内人" }), {
      source: "plot",
      reason: "名前に直します",
    });

    const [base] = overlayPendingUpdates([person("char_001", "案内人")], [update]).characters;
    expect([base.name, ...base.aliases]).toEqual(["案内人", "灯"]);

    const restored = restorePendingIdentity({ ...base, reading: "あんないにん" }, update);
    expect(restored.name).toBe("灯");
    expect(restored.reading).toBe("あかり");
    expect(restored.aliases).toEqual([]);
  });

  test("抽出の案の上に名前の案を重ねたもの（出どころ無し・理由あり）も、名前の案として扱う", () => {
    const update = pending(person("char_001", "灯"), { reason: "名前に直します" });

    const [base] = overlayPendingUpdates([person("char_001", "案内人")], [update]).characters;

    expect(restorePendingIdentity(base, update).name).toBe("灯");
  });

  test("作者が確定させた役名の人物でも、出どころの無い名前の案を捨てない", () => {
    // 登場話数だけの抽出の案の上に、名前を直す案を重ねた形（出どころ無し・理由あり）
    const update = pending(
      person("char_001", "灯", { role: "案内人", appearedChapters: [1, 2] }),
      { reason: "名前に直します" }
    );
    const current = person("char_001", "案内人", { autoGenerated: false, appearedChapters: [1] });

    const [base] = overlayPendingUpdates([current], [update]).characters;

    // どちらの名前でも引ける（引けないと、同じ人物が新しく作られる）
    expect([base.name, ...base.aliases]).toEqual(["案内人", "灯"]);
    expect(base.autoGenerated).toBe(false);
    const restored = restorePendingIdentity(base, update);
    expect(restored.name).toBe("灯");
    expect(restored.role).toBe("案内人");
    expect(restored.appearedChapters).toEqual([1, 2]);
  });

  test("抽出の案を積んだあとに作者が名前を変えたら、古い名前へ戻さない", () => {
    const update = pending(person("char_001", "灯", { role: "案内人" }));
    const current = person("char_001", "月島 灯", { aliases: ["灯"], reading: "つきしまあかり" });

    const [base] = overlayPendingUpdates([current], [update]).characters;

    expect(base.name).toBe("月島 灯");
    expect(base.reading).toBe("つきしまあかり");
    expect(base.aliases).toEqual(["灯"]);
    expect(base.role).toBe("案内人");
    expect(restorePendingIdentity(base, update).name).toBe("月島 灯");
  });
});
