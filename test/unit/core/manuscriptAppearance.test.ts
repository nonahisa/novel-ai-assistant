import { describe, expect, it } from "vitest";
import {
  MANUSCRIPT_SIZE_DEFAULT,
  resolveInitialAppearance,
  settleCarriedAppearance,
  takeCarriedAppearance,
} from "../../../src/core/manuscriptAppearance";
import type { ManuscriptAppearance } from "../../../src/core/manuscriptAppearance";
import { followKindAppearance, holdFaceDirection, pickFaceDirection, settleFaceDirections, type DirectionFace } from "../../../src/core/manuscriptAppearance";
import { buildManuscriptEditorHtml } from "../../../src/views/manuscriptEditorHtml";

/**
 * 原稿エディタの見た目の引き継ぎ（設計書6.25.5）。
 *
 * 作者の依頼（2026-09-12）は「前の話や次の話でファイル間を動いた場合、
 * 縦書き横書き、書体、倍率は元の設定に合わせて」。前後の話は**新しい画面**
 * を開くので、画面が覚えている値（`vscode.getState`）は引き継がれない。
 */

const carried: ManuscriptAppearance = {
  vertical: false,
  size: 20,
  compose: true,
};

describe("resolveInitialAppearance", () => {
  it("持って来た見た目は、その原稿が覚えていた値より強い", () => {
    // 前の話で横書き・20・組んで書くにして「次の話 →」を押した場面。
    // 次の話が縦書き・16を覚えていても、いま見ている見た目で開く
    expect(
      resolveInitialAppearance({
        saved: { vertical: true, size: 16, compose: false },
        carry: carried,
        verticalDefault: true,
      })
    ).toEqual({ vertical: false, size: 20, compose: true });
  });

  it("持って来た値が無ければ、その原稿が覚えていた値で開く", () => {
    expect(
      resolveInitialAppearance({
        saved: { vertical: false, size: 24, compose: false },
        verticalDefault: true,
      })
    ).toEqual({ vertical: false, size: 24, compose: false });
  });

  it("どちらも無ければ、設定の既定と初期値で開く", () => {
    expect(resolveInitialAppearance({ verticalDefault: true })).toEqual({
      vertical: true,
      size: MANUSCRIPT_SIZE_DEFAULT,
      // **組んで書くが標準**（作者の指定、2026-08-29）
      compose: true,
    });
    expect(resolveInitialAppearance({ verticalDefault: false })).toEqual({
      vertical: false,
      size: MANUSCRIPT_SIZE_DEFAULT,
      compose: true,
    });
  });

  /**
   * **0.63.1 まで、ここは逆だった**（入口 ＞ 引き継ぎ）。2026-09-15に直した。
   *
   * 「次の話 →」「最新話を書く」で開くときの入口は、**作者が選び直した
   * ものではない**——前のタブの viewType がそのまま渡るだけである。
   * 本文を開くときの既定は横書きの入口なので、**横書きで開いた原稿を
   * 「縦書きにする」で縦にしてから次へ進むと、毎回横書きに戻っていた**
   * （実機、2026-09-15。A-13の項目20）。
   *
   * メニューの「縦書きで開く」は引き継ぎを置かない（`vscode.openWith` を
   * 呼ぶだけ）ので、**引き継ぎが在る＝作者は入口を選び直していない**と読める。
   */
  it("持って来た向きは、受け継いだだけの入口より強い", () => {
    expect(
      resolveInitialAppearance({
        saved: { vertical: false, size: 16, compose: true },
        // 縦書きで見ていた原稿から「次の話 →」を押した
        carry: { vertical: true, size: 20, compose: false },
        // 受け継いだ入口は横書き（本文を開くときの既定）
        forceVertical: false,
        verticalDefault: false,
      })
    ).toEqual({ vertical: true, size: 20, compose: false });
  });

  it("持って来た向きが横書きなら、横書きのまま開く", () => {
    expect(
      resolveInitialAppearance({
        saved: { vertical: true, size: 16, compose: true },
        carry: { vertical: false, size: 20, compose: false },
        forceVertical: false,
        verticalDefault: true,
      })
    ).toEqual({ vertical: false, size: 20, compose: false });
  });

  it("引き継ぎが無いときは、入口が覚えていた値より強い", () => {
    // メニューで「原稿（横書）で開く」を選んだとき。ここは変えていない
    expect(
      resolveInitialAppearance({
        saved: { vertical: true, size: 16, compose: true },
        forceVertical: false,
        verticalDefault: true,
      })
    ).toEqual({ vertical: false, size: 16, compose: true });
  });

  it("古い覚えに欠けがあっても、欠けたところだけ既定で埋める", () => {
    expect(
      resolveInitialAppearance({ saved: { size: 18 }, verticalDefault: true })
    ).toEqual({ vertical: true, size: 18, compose: true });
  });

  it("画面が扱えない大きさは畳む", () => {
    expect(
      resolveInitialAppearance({ saved: { size: 400 }, verticalDefault: true })
        .size
    ).toBe(40);
    expect(
      resolveInitialAppearance({ saved: { size: 1 }, verticalDefault: true })
        .size
    ).toBe(9);
    expect(
      resolveInitialAppearance({
        saved: { size: Number.NaN },
        verticalDefault: true,
      }).size
    ).toBe(MANUSCRIPT_SIZE_DEFAULT);
  });
});

describe("takeCarriedAppearance", () => {
  it("取り出せるのは1回だけ（2回目は無い）", () => {
    const pending = new Map<string, ManuscriptAppearance>([
      ["c:/works/002.md", carried],
    ]);
    expect(takeCarriedAppearance(pending, "c:/works/002.md")).toEqual(carried);
    // 置きっぱなしにすると、あとでふつうに開いたときに古い見た目が蘇り、
    // その原稿が覚えている値を黙って押し流す
    expect(takeCarriedAppearance(pending, "c:/works/002.md")).toBeUndefined();
    expect(pending.size).toBe(0);
  });

  it("置かれていない原稿では何も返さない", () => {
    const pending = new Map<string, ManuscriptAppearance>();
    expect(takeCarriedAppearance(pending, "c:/works/001.md")).toBeUndefined();
  });
});

describe("settleCarriedAppearance（前に出すだけだったときの始末。設計書6.25.11）", () => {
  const key = "c:/works/002.md";

  it("タブがあって前に出しただけで、画面が立ち上がらなかったら、置いた見た目は残らない", () => {
    const pending = new Map<string, ManuscriptAppearance>([[key, carried]]);
    expect(settleCarriedAppearance(pending, key, undefined)).toBe("discarded");
    // 残すと、後日この原稿を新しく開いたときに古い見た目が当たる
    expect(pending.has(key)).toBe(false);
  });

  it("前に出したことで画面が立ち上がった（台帳に載った）なら、その画面へ直に当てる", () => {
    const pending = new Map<string, ManuscriptAppearance>([[key, carried]]);
    const applied: ManuscriptAppearance[] = [];
    const live = { applyAppearance: (next: ManuscriptAppearance) => applied.push(next) };
    expect(settleCarriedAppearance(pending, key, live)).toBe("applied");
    expect(applied).toEqual([carried]);
    expect(pending.has(key)).toBe(false);
  });

  it("立ち上がった画面が先に取っていったなら、二重に当てない", () => {
    const pending = new Map<string, ManuscriptAppearance>();
    const applied: ManuscriptAppearance[] = [];
    const live = { applyAppearance: (next: ManuscriptAppearance) => applied.push(next) };
    expect(settleCarriedAppearance(pending, key, live)).toBe("none");
    expect(applied).toEqual([]);
  });

  it("ほかの原稿に置いた見た目には触らない", () => {
    const other = "c:/works/003.md";
    const pending = new Map<string, ManuscriptAppearance>([[other, carried]]);
    expect(settleCarriedAppearance(pending, key, undefined)).toBe("none");
    expect(pending.get(other)).toEqual(carried);
  });
});

describe("画面と拡張機能の結び", () => {
  const html = buildManuscriptEditorHtml("NONCE123", "vscode-resource:");

  it("画面は、覚えていた値を添えて名乗る", () => {
    // これが欠けると、拡張機能側は覚えていた値を知らずに既定で決めてしまう
    expect(html).toContain('{ type: "ready", saved: saved }');
  });

  it("画面は、見た目が変わるたびに知らせる", () => {
    expect(html).toContain('type: "appearance"');
  });

  it("画面は、決まった見た目を受け取って当てる", () => {
    // もとは「message.initialAppearance」の1行だけを見ていた。この字は
    // 見張りの条件と、中の3つの参照（vertical/size/compose を取り出す行）の
    // あわせて4か所にあるので、見張りの条件（一度だけ当てるための印
    // appearanceApplied を && で繋いでいる箇所）を消して「覚えていた値を
    // 条件抜きで押し流す」形にしても、中の参照が残るので通ってしまう形
    // だった。見張りの条件そのものを見る。
    expect(html).toContain(
      "if (message.initialAppearance && !appearanceApplied) {"
    );
  });

  it("画面は、見た目の決め方を写し持たない", () => {
    /*
      **規則は core/manuscriptAppearance.ts ただ1か所**（写しを置かない。
      termColors.ts と同じ考え方）。0.47.9 より前は、入口の向きと設定の
      既定を突き合わせる規則が画面側にもあった。
    */
    expect(html).not.toContain("verticalDefault");
    expect(html).not.toContain("forceVertical");
  });
});

/** 作者の決定 2026-12-26、台帳 D0075「別々の向きにできるようにする」。設計書6.25.5 */
describe("左右に並べた同じ話だけ、面ごとに向きを持つ", () => {
  const face = (shown = true): DirectionFace & { shown: boolean } => ({
    shown,
    ownDirection: false,
    isShown() {
      return this.shown;
    },
  });
  const now = { vertical: true, size: 16, compose: true };

  it("並べている間に押した向きは、種類の覚えにしない。並べた面は、どちらも種類の向きに従わなくなる", () => {
    const [left, right] = [face(), face()];
    expect(pickFaceDirection([left, right], right)).toBe("face");
    expect([left.ownDirection, right.ownDirection]).toEqual([true, true]);
    expect(followKindAppearance(now, { vertical: false }, right.ownDirection)).toBeUndefined();
  });

  it("1つだけの面と、もう1枚が隠れている間は、今までどおり種類の覚えにする", () => {
    const only = face();
    expect(pickFaceDirection([only], only)).toBe("kind");
    const hidden = face(false);
    expect(pickFaceDirection([only, hidden], only)).toBe("kind");
    expect([only.ownDirection, hidden.ownDirection]).toEqual([false, false]);
  });

  it("面を閉じて1つになったら、また種類の向きに従う。いまの見た目は動かさない", () => {
    const [left, right] = [face(), face()];
    pickFaceDirection([left, right], right);
    settleFaceDirections([left, right]);
    expect(right.ownDirection).toBe(true);
    settleFaceDirections([right]);
    expect(right.ownDirection).toBe(false);
  });

  it("開き直しでは、印のある面だけが、同じ話のタブが2つあるときに控えの向きで出る", () => {
    // 種類は横、入口も横。右の面は縦を選んで閉じた
    const base = { kind: { vertical: false }, forceVertical: false, verticalDefault: false };
    const own = { vertical: true, size: 16, compose: true, ownDirection: true };
    expect(resolveInitialAppearance({ ...base, saved: own, facesOpen: 2 }).vertical).toBe(true);
    // 1面だけに減っていれば種類の覚え。印の無い控えも種類の覚え（D0028）
    expect(resolveInitialAppearance({ ...base, saved: own, facesOpen: 1 }).vertical).toBe(false);
    expect(resolveInitialAppearance({ ...base, saved: own }).vertical).toBe(false);
    expect(resolveInitialAppearance({ ...base, saved: { ...own, ownDirection: undefined }, facesOpen: 2 }).vertical).toBe(false);
    // 大きさは、並べていても種類ごと
    expect(resolveInitialAppearance({ ...base, kind: { size: 20 }, saved: own, facesOpen: 2 })).toMatchObject({ vertical: true, size: 20 });
    // 次の話へ持って来た見た目と「縦書きで開く」は、控えより強い
    expect(resolveInitialAppearance({ ...base, saved: own, facesOpen: 2, carry: { vertical: false, size: 16, compose: true } }).vertical).toBe(false);
    expect(resolveInitialAppearance({ ...base, saved: { ...own, vertical: false }, facesOpen: 2, chosenVertical: true }).vertical).toBe(true);
  });

  it("印が無くても、2枚以上見えていれば種類の向きに引かれない。並んだ面には印が残る", () => {
    const [left, right] = [face(), face()];
    expect(holdFaceDirection([left, right], left)).toBe(true);
    expect([left.ownDirection, right.ownDirection]).toEqual([true, true]);
  });

  it("1枚だけのとき・もう1枚が裏のときは、印の無い面は種類の向きに従う", () => {
    const [left, hidden] = [face(), face(false)];
    expect(holdFaceDirection([left], left)).toBe(false);
    expect(holdFaceDirection([left, hidden], left)).toBe(false);
    expect(holdFaceDirection([left, hidden], hidden)).toBe(false);
    // 見えている2枚の後ろに隠れた面は、並んでいるうちに入らない
    expect(holdFaceDirection([left, face(), hidden], hidden)).toBe(false);
    expect([left.ownDirection, hidden.ownDirection]).toEqual([false, false]);
  });

  it("面が別々の向きの間も、字の大きさはそろう。向きは動かさない", () => {
    expect(followKindAppearance(now, { size: 20 }, true)).toEqual({ ...now, size: 20 });
    expect(followKindAppearance(now, { vertical: false, size: 20 }, true)).toEqual({ ...now, size: 20 });
  });

  it("ほかの面で変えた欄だけに従う。同じ値なら送らない", () => {
    expect(followKindAppearance(now, { vertical: false }, false)).toEqual({ ...now, vertical: false });
    expect(followKindAppearance(now, { size: 20 }, false)).toEqual({ ...now, size: 20 });
    expect(followKindAppearance(now, { vertical: true }, false)).toBeUndefined();
    expect(followKindAppearance(now, { fontFamily: "" }, false)).toBeUndefined();
  });
});
