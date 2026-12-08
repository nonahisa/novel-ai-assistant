import { describe, expect, it } from "vitest";
import {
  LineEditJournal,
  locateFindingsCarrying,
} from "../../../src/core/lineEditJournal";
import type { Finding } from "../../../src/models/finding";

/**
 * 当てた1行の書き換えの控えと、同じ行の残りの写し直し（設計書6.96.5）。
 * 計算そのものは `carryFindingOverEdit`（`findingApply.test.ts`）。ここは控えのたどり方と、
 * 「控えの後に誰も手を入れていないときだけ写す」を見る。
 */

const FILE = "C:/小説/姉と兄/本文/003.txt";
const LINE = "　姉ががそう言った。";
const gaga = { original: LINE, target: "がが" };

/** 「姉→兄」を当てた控え */
function afterAne(journal = new LineEditJournal()): LineEditJournal {
  journal.record(FILE, 1, LINE, { at: 1, removed: "姉", inserted: "兄" });
  return journal;
}

describe("LineEditJournal.carry", () => {
  it("同じ行の書き換えのあと、原文を書き換えた後の形へ写す", () => {
    const carried = afterAne().carry(FILE, gaga, "　兄ががそう言った。\n二行目\n");
    expect(carried).toEqual({ kind: "carried", original: "　兄ががそう言った。", line: 1 });
  });

  it("2回の書き換えを順にたどる", () => {
    const journal = afterAne();
    journal.record(FILE, 1, "　兄ががそう言った。", { at: 6, removed: "言った", inserted: "告げた" });
    expect(journal.carry(FILE, gaga, "　兄ががそう告げた。\n")).toEqual({
      kind: "carried",
      original: "　兄ががそう告げた。",
      line: 1,
    });
  });

  it("直す語が書き換わった（重なる）なら broken", () => {
    const carried = afterAne().carry(FILE, { original: LINE, target: "姉が" }, "　兄ががそう言った。\n");
    expect(carried).toEqual({ kind: "broken", line: 1 });
  });

  it("控えの後に作者が手でその行を直していたら写さない", () => {
    expect(afterAne().carry(FILE, gaga, "　兄ががそう叫んだ。\n")).toEqual({ kind: "none" });
  });

  it("別のファイルの控えでは写さない", () => {
    expect(afterAne().carry("C:/小説/姉と兄/本文/004.txt", gaga, "　兄ががそう言った。\n")).toEqual({
      kind: "none",
    });
  });

  it("重なった直しを戻せば、元の原文のまま（写すものが無い）", () => {
    const journal = afterAne();
    journal.record(FILE, 1, "　兄ががそう言った。", { at: 1, removed: "兄", inserted: "姉" });
    expect(journal.carry(FILE, { original: LINE, target: "姉が" }, `${LINE}\n`)).toEqual({ kind: "none" });
  });

  it("写して当てた指摘を戻せば、また写せる（当てた書き換えは、控えの上では自分と重なる）", () => {
    const journal = afterAne();
    // がが→が を写した原文で当てた
    journal.record(FILE, 1, "　兄ががそう言った。", { at: 2, removed: "がが", inserted: "が" });
    // ［戻す］
    journal.record(FILE, 1, "　兄がそう言った。", { at: 2, removed: "が", inserted: "がが" });
    expect(journal.carry(FILE, gaga, "　兄ががそう言った。\n")).toEqual({
      kind: "carried",
      original: "　兄ががそう言った。",
      line: 1,
    });
  });

  it("直す語の無い指摘（矛盾など）は写さない（今までどおり外れる）", () => {
    expect(afterAne().carry(FILE, { original: LINE, target: "" }, "　兄ががそう言った。\n")).toEqual({
      kind: "none",
    });
  });

  it("改行を含む書き換えは控えない（行番号が当てにならない）", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, LINE, { at: 1, removed: "姉", inserted: "兄\n" });
    expect(journal.carry(FILE, gaga, "　兄\nがそう言った。\n")).toEqual({ kind: "none" });
  });

  it("控えの書き換えが、その行の字と合わなければ控えない", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, LINE, { at: 1, removed: "兄", inserted: "姉" });
    expect(journal.carry(FILE, gaga, `${LINE}\n`)).toEqual({ kind: "none" });
  });
});

describe("写さない側に倒す（作者の原稿を壊さない。2026-12-09 のレビュー）", () => {
  it("鎖の途中で、控えていない書き換え（作者の手直し）が挟まったら写さない", () => {
    const journal = afterAne();
    // 作者が手で「　兄ががなり立てた。」に直した（控えない）→ 同じ行の別の指摘「立→た」を当てた
    const handEdited = "　兄ががなり立てた。";
    journal.record(FILE, 1, handEdited, { at: handEdited.indexOf("立"), removed: "立", inserted: "た" });
    const carried = journal.carry(FILE, { original: "姉がが", target: "がが" }, "　兄ががなりたてた。\n");
    expect(carried).toEqual({ kind: "none" });
  });

  it("指摘の行を渡せば、その行の鎖だけをたどる", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, LINE, { at: 1, removed: "姉", inserted: "兄" });
    journal.record(FILE, 2, LINE, { at: 1, removed: "姉", inserted: "兄" });
    const text = "　兄ががそう言った。\n　兄ががそう言った。\n";
    expect(journal.carry(FILE, { ...gaga, line: 2 }, text)).toEqual({
      kind: "carried",
      original: "　兄ががそう言った。",
      line: 2,
    });
  });

  it("行を渡さず、同じ原文の鎖が2つの行で写せるなら決めない", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, LINE, { at: 1, removed: "姉", inserted: "兄" });
    journal.record(FILE, 2, LINE, { at: 1, removed: "姉", inserted: "兄" });
    const text = "　兄ががそう言った。\n　兄ががそう言った。\n";
    expect(journal.carry(FILE, gaga, text)).toEqual({ kind: "none" });
  });

  it("重なったあと、元の句と同じ字が別の所にできても、そこへは復帰しない", () => {
    const journal = new LineEditJournal();
    const steps: Array<[string, number, string, string]> = [
      ["兄は来た。姉は言う。", 0, "兄", "姉"],
      ["姉は来た。姉は言う。", 2, "来た", "着いた"],
      ["姉は着いた。姉は言う。", 1, "は", "が"],
      ["姉が着いた。姉は言う。", 7, "は", "も"],
    ];
    for (const [before, at, removed, inserted] of steps) {
      journal.record(FILE, 1, before, { at, removed, inserted });
    }
    const carried = journal.carry(FILE, { original: "姉は", target: "姉", line: 1 }, "姉が着いた。姉も言う。\n");
    expect(carried).toEqual({ kind: "broken", line: 1 });
  });

  it("同じ行の前に同じ句ができたら（原文はまだ在る）、重なりと答える", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, "　兄が来て、姉が笑った。", { at: 1, removed: "兄", inserted: "姉" });
    expect(
      journal.carry(FILE, { original: "姉", target: "姉", line: 1 }, "　姉が来て、姉が笑った。\n")
    ).toEqual({ kind: "broken", line: 1 });
  });

  it("指摘を検知したより前の控えはたどらない", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, LINE, { at: 1, removed: "姉", inserted: "兄" }, 1_000);
    expect(journal.carry(FILE, { ...gaga, since: 2_000 }, "　兄ががそう言った。\n")).toEqual({ kind: "none" });
    expect(journal.carry(FILE, { ...gaga, since: 500 }, "　兄ががそう言った。\n").kind).toBe("carried");
  });

  it("控えの鍵は百分率符号を解いて比べる（ブラウザ版の日本語の名前）。別のファイルは引かない", () => {
    const journal = new LineEditJournal();
    journal.record("vscode-vfs://github/a/b/本文/姉.txt", 1, LINE, { at: 1, removed: "姉", inserted: "兄" });
    const text = "　兄ががそう言った。\n";
    expect(
      journal.carry(`vscode-vfs://github/a/b/本文/${encodeURIComponent("姉")}.txt`, gaga, text).kind
    ).toBe("carried");
    expect(journal.carry("vscode-vfs://github/a/b/本文/兄.txt", gaga, text)).toEqual({ kind: "none" });
  });
});

describe("locateFindingsCarrying", () => {
  const finding = (id: string, target: string): Finding => ({
    id,
    time: "2026-12-08T00:00:00.000Z",
    file: "本文/003.txt",
    hintLine: 1,
    original: LINE,
    target,
    suggestion: "",
    before: "",
    after: "",
    message: "",
    category: "typo",
    label: "誤字脱字",
  });

  it("消えた指摘だけを写して戻し、番号は置き場のまま。重なるものは元の原文で残す", () => {
    const texts = new Map([["本文/003.txt", "　兄ががそう言った。\n"]]);
    const located = locateFindingsCarrying(
      [finding("f1", "がが"), finding("f2", "姉が")],
      texts,
      afterAne(),
      () => FILE
    );
    expect(located.map((item) => [item.id, item.original, item.line])).toEqual([
      ["f1", "　兄ががそう言った。", 1],
      ["f2", LINE, 1],
    ]);
  });

  it("控えに手がかりが無ければ、今までどおり落とす", () => {
    const texts = new Map([["本文/003.txt", "　兄ががそう言った。\n"]]);
    expect(locateFindingsCarrying([finding("f1", "がが")], texts, new LineEditJournal(), () => FILE)).toEqual([]);
  });
});
