import { describe, expect, it } from "vitest";
import {
  JOURNAL_SINCE_SLACK_MS,
  LineEditJournal,
  carryAroundDetection,
  carryStoredFinding,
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

describe("時刻の余裕・元の形への戻り・読めない時刻（2回目のレビュー）", () => {
  const SENTENCE = "兄は来た。姉は言う。";
  const T = Date.parse("2026-12-09T10:03:00.000Z");
  /** 10:03 に同じ行の「兄→姉」を当てた控え */
  function brotherToSister(): LineEditJournal {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, SENTENCE, { at: 0, removed: "兄", inserted: "姉" }, T);
    return journal;
  }
  const stored = (original: string, time: string) => ({
    original,
    target: "姉",
    hintLine: 1,
    time,
  });

  it("置き場の時刻（検知を書き終えた時刻）が控えより後でも、余裕のうちの控えはたどる", () => {
    // 10:00 に読み始め、10:05 に書いた指摘（2つ目の「姉は」）。10:03 の控えを落とすと1つ目へ当たる
    const carried = carryStoredFinding(
      brotherToSister(),
      FILE,
      stored("姉は", "2026-12-09T10:05:00.000Z"),
      "姉は来た。姉は言う。\n"
    );
    expect(carried).toEqual({ kind: "broken", line: 1 });
  });

  it("書き換えのあとに検知した指摘（原文が書き換えに触れない）は、余裕のうちの控えをたどっても断られない", () => {
    const carried = carryStoredFinding(
      brotherToSister(),
      FILE,
      stored("姉は言", "2026-12-09T10:05:00.000Z"),
      "姉は来た。姉は言う。\n"
    );
    expect(carried).toEqual({ kind: "none" });
  });

  it("余裕（60分）より前の控えはたどらない", () => {
    expect(JOURNAL_SINCE_SLACK_MS).toBe(60 * 60 * 1000);
    const carried = carryStoredFinding(
      brotherToSister(),
      FILE,
      stored("姉は", "2026-12-09T11:04:00.000Z"),
      "姉は来た。姉は言う。\n"
    );
    expect(carried).toEqual({ kind: "none" });
  });

  it("検知より前の控えから始まる鎖が「元の形に戻る」で解けても、検知のあとの控えで重なるなら断る（3回目のレビュー）", () => {
    // 10:03 兄→姉 → 検知は「姉は来た。姉は言う。」を読み、1つ目の「姉は」を 10:05 に書く → 10:10 姉→兄（戻す）
    const journal = brotherToSister();
    journal.record(FILE, 1, "姉は来た。姉は言う。", { at: 0, removed: "姉", inserted: "兄" }, Date.parse("2026-12-09T10:10:00.000Z"));
    const finding = stored("姉は", "2026-12-09T10:05:00.000Z");
    const text = `${SENTENCE}\n`;
    // 原文はまだ在る（2つ目の句）ので、原文が在るときの照合として引く
    expect(carryAroundDetection(journal, FILE, { ...finding, line: 1 }, finding.time, text, true)).toEqual({
      kind: "broken",
      line: 1,
    });
  });

  it("余裕つきと余裕なしの結果が食い違えば、原文が在るときは断り、消えたときは写さない", () => {
    // 余裕つきでは 10:03 の控えで写せ、余裕なし（10:05 から）では控えが無い
    const late = new LineEditJournal();
    late.record(FILE, 1, LINE, { at: 1, removed: "姉", inserted: "兄" }, Date.parse("2026-12-09T10:03:00.000Z"));
    const time = "2026-12-09T10:05:00.000Z";
    const text = "　兄ががそう言った。\n";
    expect(carryAroundDetection(late, FILE, { ...gaga, line: 1 }, time, text, false)).toEqual({ kind: "none" });
    expect(carryAroundDetection(late, FILE, { ...gaga, line: 1 }, time, text, true)).toEqual({
      kind: "broken",
      line: 1,
    });
  });

  it("写して当てたあと、同じ行の直しを全部戻して元の形に戻ったら、重なりと言わない", () => {
    const journal = afterAne(); // E1 姉→兄
    journal.record(FILE, 1, "　兄ががそう言った。", { at: 2, removed: "がが", inserted: "が" }); // E2 指摘を当てた
    journal.record(FILE, 1, "　兄がそう言った。", { at: 1, removed: "兄", inserted: "姉" }); // E3 姉→兄を戻した
    journal.record(FILE, 1, "　姉がそう言った。", { at: 2, removed: "が", inserted: "がが" }); // E4 指摘を戻した
    expect(journal.carry(FILE, { ...gaga, line: 1 }, `${LINE}\n`)).toEqual({ kind: "none" });
  });

  it("時刻が読めなければ控えを引かない", () => {
    expect(afterAne().carry(FILE, { ...gaga, since: Number.NaN }, "　兄ががそう言った。\n")).toEqual({
      kind: "none",
    });
    expect(
      carryStoredFinding(afterAne(), FILE, { ...gaga, hintLine: 1, time: "読めない" }, "　兄ががそう言った。\n")
    ).toEqual({ kind: "none" });
  });
});

describe("同じ所を2つの検知が挙げたとき（動画の撮影で見つけた。2026-12-31）", () => {
  // 誤字脱字と推敲が同じ重なりを挙げ、片方を［直す］で直した
  const before = "「残念ですが、もしそれがもしそれができたとしたら」";
  const after = "「残念ですが、もしそれができたとしたら」";
  const row = (suggestion: string): Finding =>
    ({
      id: "f1",
      time: new Date(Date.now() - 1000).toISOString(),
      file: "本文/003.txt",
      category: "proofread",
      label: "推敲",
      original: before,
      target: "もしそれがもしそれができたとしたら",
      suggestion,
      message: "冗長",
      hintLine: 1,
      before: "",
      after: "",
    }) as unknown as Finding;
  const fixed = () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, before, { at: before.indexOf("もし"), removed: "もしそれがもしそれが", inserted: "もしそれが" });
    return journal;
  };
  const list = (finding: Finding, text: string, journal: LineEditJournal) =>
    locateFindingsCarrying([finding], new Map([["本文/003.txt", text]]), journal, () => FILE);

  it("残りの指摘も同じ直しなら、もう済んでいるので並べない", () => {
    expect(list(row("もしそれができたとしたら"), after, fixed())).toEqual([]);
  });

  it("直し方が違うなら、今までどおり残す", () => {
    expect(list(row("もしも、それができたとしたら"), after, fixed())).toHaveLength(1);
  });

  it("［戻す］で元の文に戻れば、また並ぶ", () => {
    const journal = fixed();
    journal.record(FILE, 1, after, { at: before.indexOf("もし"), removed: "もしそれが", inserted: "もしそれがもしそれが" });
    expect(list(row("もしそれができたとしたら"), before, journal)).toHaveLength(1);
  });

  it("直したあとに同じ行の別の所も直していたら、残す（決めつけない）", () => {
    const journal = fixed();
    journal.record(FILE, 1, after, { at: after.indexOf("残念"), removed: "残念", inserted: "無念" });
    expect(list(row("もしそれができたとしたら"), after.replace("残念", "無念"), journal)).toHaveLength(1);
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
