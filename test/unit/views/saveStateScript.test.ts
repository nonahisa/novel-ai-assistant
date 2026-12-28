import { describe, expect, it } from "vitest";
import { SAVE_STATE_SOURCE } from "../../../src/views/saveStateScript";

/**
 * 上の1行の［保存］の字の決め方（設計書6.124.4）。
 *
 * **保存できていないのに「保存済み」と出すと、下の赤字を見落とす。** 入力は7つ
 * （うち文書の未保存は「まだ知らせが無い」を入れて3通り）なので、全部の組み合わせで確かめる。
 */

interface Input {
  unsentShown: boolean;
  saveFailShown: boolean;
  saveWaiting: boolean;
  docUnsaved: boolean | null;
  awaitingReply: boolean;
  textWaiting: boolean;
  composing: boolean;
}

const rules = new Function(
  `${SAVE_STATE_SOURCE}
  return { of: saveStateOf, labels: SAVE_STATE_LABELS, face: saveFaceOf };`
)() as {
  of(input: Input): string;
  labels: Record<string, string>;
  face(state: string, hasSyncTarget: boolean): { button: string; side: string };
};

const label = (input: Input): string => rules.labels[rules.of(input)];

const bools = [false, true];
const all: Input[] = [];
for (const unsentShown of bools)
  for (const saveFailShown of bools)
    for (const saveWaiting of bools)
      for (const docUnsaved of [false, true, null])
        for (const awaitingReply of bools)
          for (const textWaiting of bools)
            for (const composing of bools)
              all.push({ unsentShown, saveFailShown, saveWaiting, docUnsaved, awaitingReply, textWaiting, composing });

describe("上の［保存］の字", () => {
  it("組み合わせは全部で192通り", () => {
    expect(all).toHaveLength(192);
  });

  it("赤字が1つでも出ている間は、ほかがどうであれ「保存できていません」", () => {
    for (const input of all.filter((i) => i.unsentShown || i.saveFailShown)) {
      expect(label(input), JSON.stringify(input)).toBe("保存できていません");
    }
  });

  it("赤字が無く、保存の返事を待っている間は「保存しています…」", () => {
    for (const input of all.filter((i) => !i.unsentShown && !i.saveFailShown && i.saveWaiting)) {
      expect(label(input), JSON.stringify(input)).toBe("保存しています…");
    }
  });

  it("「保存済み」は、文書に未保存が無いと知らされ、ほかに何も残っていない1通りだけ", () => {
    const saved = all.filter((i) => label(i) === "保存済み");
    expect(saved).toEqual([
      {
        unsentShown: false,
        saveFailShown: false,
        saveWaiting: false,
        docUnsaved: false,
        awaitingReply: false,
        textWaiting: false,
        composing: false,
      },
    ]);
  });

  it("知らせが1度も来ていない間は「保存」（分からないときに保存済みと書かない）", () => {
    for (const input of all.filter((i) => i.docUnsaved === null)) {
      expect(label(input), JSON.stringify(input)).not.toBe("保存済み");
    }
    expect(
      label({
        unsentShown: false,
        saveFailShown: false,
        saveWaiting: false,
        docUnsaved: null,
        awaitingReply: false,
        textWaiting: false,
        composing: false,
      })
    ).toBe("保存");
  });

  it("同期先の無い作品では、ボタンの字は今までどおり状態そのもので、左の字は出さない", () => {
    for (const input of all) {
      expect(rules.face(rules.of(input), false), JSON.stringify(input)).toEqual({ button: label(input), side: "" });
    }
  });

  it("同期先のある作品では、どの組み合わせでもボタンは「保存・同期」で、状態は左の字に出る", () => {
    for (const input of all) {
      const face = rules.face(rules.of(input), true);
      expect(face.button, JSON.stringify(input)).toBe("保存・同期");
      // まだ保存していない・分からないときは何も書かない（「未保存」と言い切らない）
      expect(face.side, JSON.stringify(input)).toBe(label(input) === "保存" ? "" : label(input));
    }
  });

  it("文字列には、埋め込む先を壊す字（バッククォート・ドル記号と波かっこ）を置かない", () => {
    expect(SAVE_STATE_SOURCE).not.toContain(String.fromCharCode(96));
    expect(SAVE_STATE_SOURCE).not.toContain("$" + "{");
  });
});
