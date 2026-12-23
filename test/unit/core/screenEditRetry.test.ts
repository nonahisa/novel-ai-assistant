import { describe, expect, test } from "vitest";
import { applyWithRebase, type EditResult } from "../../../src/core/screenEditRetry";
import { createScreenEditLedger, textFingerprint } from "../../../src/core/screenEditRebase";

/**
 * 保存の直前の置き換え（「〜」→「～」）と同じ瞬間に打った字が、画面からも原稿からも消えた
 * （2026-12-23、ノートPCの E2E composeImeClickPlace で1回。設計書6.25.9）。
 *
 * 文書が同時に変わると、VS Code は打った字の書き換えを断る（`applyEdit` が false）。
 * そのまま「裁いた」ことにすると、置き換えだけが入った本文で画面が組み直され、打った字が消える。
 * ここでは時間の揺れに頼らず、「当てている間に文書が変わり、断られる」を作り物の文書で起こす。
 */

const BEFORE = "男は意外にも若かった。";
const TWO = "男は意外にも〜〜若かった。";
const THREE = "男は意外にも〜〜〜若かった。";
const TWO_REPLACED = "男は意外にも～～若かった。";

function fakeDocument(start: string) {
  let text = start;
  /** 次の書き換えの最中に、ほかの書き換えが先に入る（書き換えは断られる） */
  const interruptions: Array<() => void> = [];
  const waits: number[] = [];
  return {
    get text() {
      return text;
    },
    set: (next: string) => {
      text = next;
    },
    waits,
    interruptWith: (next: string) => interruptions.push(() => (text = next)),
    refuse: () => interruptions.push(() => undefined),
    apply: async (next: string): Promise<EditResult> => {
      const interruption = interruptions.shift();
      if (interruption) {
        interruption();
        return "failed";
      }
      if (next === text) return "noop";
      text = next;
      return "applied";
    },
    wait: async (ms: number) => {
      waits.push(ms);
    },
  };
}

/** 画面が2字目まで打ち終え、本体がそれを当て終えた所まで進めた控え帳 */
function ledgerAfterTwo() {
  const ledger = createScreenEditLedger();
  ledger.rememberSent(BEFORE);
  ledger.rememberApplied(TWO);
  return ledger;
}

const third = { text: THREE, base: textFingerprint(TWO) };

describe("当てている間に文書が変わって断られた便", () => {
  test("いまの文書を読み直して当て直すので、打った字も置き換えも残る", async () => {
    const ledger = ledgerAfterTwo();
    const doc = fakeDocument(TWO);
    doc.interruptWith(TWO_REPLACED);

    const { decision, result } = await applyWithRebase({
      decide: () => ledger.decide(third, doc.text),
      apply: doc.apply,
      wait: doc.wait,
    });

    expect(result).toBe("applied");
    expect(decision).toMatchObject({ kind: "apply", rebased: true });
    expect(doc.text).toBe("男は意外にも～～〜若かった。");
  });

  test("変わった所と打った所が重なったら、当てずに重なったと返す（画面の［戻す］へ回る）", async () => {
    const ledger = ledgerAfterTwo();
    const doc = fakeDocument(TWO);
    doc.interruptWith("男は、とても老けていた。");

    const { decision, result } = await applyWithRebase({
      decide: () => ledger.decide(third, doc.text),
      apply: doc.apply,
      wait: doc.wait,
    });

    expect(decision.kind).toBe("conflict");
    expect(result).toBeUndefined();
    expect(doc.text).toBe("男は、とても老けていた。");
  });

  test("文書が変わらないまま断られ続けたら、回数を区切って失敗を返す（同じ字を二重に入れない）", async () => {
    const ledger = ledgerAfterTwo();
    const doc = fakeDocument(TWO);
    for (let i = 0; i < 50; i += 1) doc.refuse();

    const { decision, result } = await applyWithRebase({
      decide: () => ledger.decide(third, doc.text),
      apply: doc.apply,
      wait: doc.wait,
    });

    expect(result).toBe("failed");
    expect(decision).toMatchObject({ kind: "apply", rebased: false });
    expect(doc.text).toBe(TWO);
    // ［保存］は便が当たるのを2秒まで待つ。その中に収める
    expect(doc.waits.length).toBeGreaterThan(0);
    expect(doc.waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThan(1_500);
  });

  test("断られたと返ったのに、じつは入っていたときは二重に入れない", async () => {
    const ledger = ledgerAfterTwo();
    const doc = fakeDocument(TWO);
    doc.interruptWith(THREE);

    const { result } = await applyWithRebase({
      decide: () => ledger.decide(third, doc.text),
      apply: doc.apply,
      wait: doc.wait,
    });

    expect(result).toBe("noop");
    expect(doc.text).toBe(THREE);
  });

  test("1回で入った・差が無い・読み取り専用のときは、待たずにそのまま返す", async () => {
    for (const expected of ["applied", "noop", "ignored"] as const) {
      const ledger = ledgerAfterTwo();
      const doc = fakeDocument(TWO);
      let calls = 0;
      const { result } = await applyWithRebase({
        decide: () => ledger.decide(third, doc.text),
        apply: async () => {
          calls += 1;
          return expected;
        },
        wait: doc.wait,
      });
      expect(result).toBe(expected);
      expect(calls).toBe(1);
      expect(doc.waits).toEqual([]);
    }
  });
});
