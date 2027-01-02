import { describe, expect, test } from "vitest";
import { applyFindingToText } from "../../../src/core/findingApply";
import { collectFindingLines, type FindingLine } from "../../../src/core/findingLines";
import { FINDING_LINE_SOURCE } from "../../../src/core/findingLineScript";
import { LineEditJournal } from "../../../src/core/lineEditJournal";
import { SJIS_MARK_FINDING_LABEL } from "../../../src/core/sjisMarkFinding";
import type { FindingView } from "../../../src/models/finding";

interface Box { left: number; top: number; right: number; bottom: number }
const api = new Function(`${FINDING_LINE_SOURCE}\nreturn { flShift, flRuns, flWave };`)() as {
  flShift(lines: readonly FindingLine[], sent: string, now: string): FindingLine[];
  flRuns(boxes: readonly Box[], vertical: boolean): { at: number; from: number; to: number }[];
  flWave(run: { at: number; from: number; to: number }, vertical: boolean): string;
};

function finding(part: Partial<FindingView> & { original: string }): FindingView {
  return {
    id: `id-${part.original}-${part.target ?? ""}-${part.targetOffset ?? ""}`,
    time: "2027-01-02T00:00:00.000Z",
    file: "第1話.txt",
    hintLine: 1,
    target: "",
    suggestion: "",
    before: "",
    after: "",
    message: "",
    category: "typo",
    label: "誤字脱字",
    status: "pending",
    ...part,
  } as FindingView;
}

function linesOf(text: string, findings: FindingView[], journal = new LineEditJournal()): FindingLine[] {
  return collectFindingLines(findings, text, journal, (file) => file);
}
const words = (text: string, lines: readonly FindingLine[]): string[] =>
  lines.map((line) => text.slice(line.start, line.end));

describe("線を引く範囲", () => {
  test("直す語だけに引き、色はパネルと同じ印", () => {
    const text = "朝になった。\n彼は走てた。";
    const lines = linesOf(text, [
      finding({ original: "彼は走てた。", target: "走てた", suggestion: "走ってた", hintLine: 2 }),
    ]);
    expect(words(text, lines)).toEqual(["走てた"]);
    expect(lines[0]).toMatchObject({ start: 9, tone: "finding-typo" });
  });

  test("直す語の無い矛盾は、引いた文の全体", () => {
    const text = "彼の目は青い。髪は黒い。";
    const lines = linesOf(text, [
      finding({ original: "彼の目は青い。", category: "contradiction", label: "矛盾" }),
    ]);
    expect(words(text, lines)).toEqual(["彼の目は青い。"]);
    expect(lines[0].tone).toBe("finding-contradiction");
  });

  test("引いた文が行をまたいでも、全体に引く", () => {
    const text = "序。\n目は青い。\n髪は黒い。\n了。";
    const quoted = "目は青い。\n髪は黒い。";
    const lines = linesOf(text, [
      finding({ original: quoted, hintLine: 2, category: "contradiction", label: "矛盾" }),
    ]);
    expect(words(text, lines)).toEqual([quoted]);
  });

  test("同じ行に同じ文が2つあれば、矛盾には引かない", () => {
    const text = "はい。いいえ。はい。";
    expect(linesOf(text, [finding({ original: "はい。", category: "contradiction", label: "矛盾" })])).toEqual([]);
  });

  test("本文に無い・行が変わった指摘には引かない", () => {
    expect(linesOf("別の文。", [finding({ original: "彼は走てた。", target: "走てた", suggestion: "走ってた" })])).toEqual([]);
    expect(
      linesOf("よい。よい。とても。", [
        finding({ original: "よい。よい。", target: "よい", targetOffset: 3, suggestion: "良い" }),
      ])
    ).toEqual([]);
  });

  test("「Shift_JIS に無い字」の行には引かない", () => {
    const text = "これは〓です。";
    expect(linesOf(text, [finding({ original: text, target: "〓", suggestion: "", label: SJIS_MARK_FINDING_LABEL })])).toEqual([]);
  });

  test("線の付いた語と、［修正する］が直す語は同じ（同じ語が並ぶ行）", () => {
    const text = "よい。よい。よい。";
    for (const targetOffset of [0, 3, 6]) {
      const row = finding({ original: text, target: "よい", targetOffset, suggestion: "良い" });
      const [line] = linesOf(text, [row]);
      const applied = applyFindingToText(text, { ...row, line: 1 });
      expect(applied.kind === "applied" && applied.at).toBe(line.start);
      expect(line.start).toBe(targetOffset);
    }
  });
});

describe("打った分だけずらす", () => {
  /** 同じ結果になる打ち方の全部（消した字と同じ字を打ち直した回は、もっと小さい打ち方と同じ） */
  function sameEdits(text: string, now: string, maxCut: number): { at: number; cut: number }[] {
    const found: { at: number; cut: number }[] = [];
    for (let cut = 0; cut <= maxCut; cut++) {
      const added = now.length - text.length + cut;
      if (added < 0) continue;
      for (let at = 0; at + cut <= text.length; at++) {
        if (now.startsWith(text.slice(0, at)) && now.slice(at + added) === text.slice(at + cut)) found.push({ at, cut });
      }
    }
    return found;
  }

  /** どこかで0〜3字を消して何かを打つ、を総当たりにし、違う字に引いた数と、触っていないのに消した数を数える */
  function everyEdit(text: string, lines: readonly FindingLine[], inserts: readonly string[]) {
    let wrong = 0;
    let lost = 0;
    let kept = 0;
    for (let at = 0; at <= text.length; at++) {
      for (let cut = 0; cut <= 3 && at + cut <= text.length; cut++) {
        for (const insert of inserts) {
          if (cut === 0 && insert === "") continue;
          const now = text.slice(0, at) + insert + text.slice(at + cut);
          const moved = api.flShift(lines, text, now);
          for (const line of moved) {
            // 残った線は、触っていない線のどれかを正しくずらしたものでなければならない
            const honest = sameEdits(text, now, cut).some((edit) =>
              lines.some((old) => {
                const before = old.to <= edit.at;
                const after = old.from >= edit.at + edit.cut;
                const shift = before ? 0 : now.length - text.length;
                return (before || after) && old.start + shift === line.start && old.end - old.start === line.end - line.start;
              })
            );
            if (honest) kept++;
            else wrong++;
          }
          const untouched = lines.filter((old) => old.to <= at || old.from >= at + cut).length;
          lost += Math.max(0, untouched - moved.length);
        }
      }
    }
    return { wrong, lost, kept };
  }

  test("違う字に引いた数は0、触っていないのに消した数はわずか", () => {
    const text = "朝になった。\n彼は走てた。とても早い。\nよい。よい。よい。\n目は青い。";
    const lines = linesOf(text, [
      finding({ original: "彼は走てた。", target: "走てた", suggestion: "走ってた", hintLine: 2 }),
      finding({ original: "とても早い。", target: "早い", suggestion: "速い", hintLine: 2 }),
      finding({ original: "よい。よい。よい。", target: "よい", targetOffset: 3, suggestion: "良い", hintLine: 3 }),
      finding({ original: "目は青い。", category: "contradiction", label: "矛盾", hintLine: 4 }),
    ]);
    expect(lines).toHaveLength(4);
    const result = everyEdit(text, lines, ["", "あ", "い", "。", "よい。", "\n", "走てた", "とても長い一文。"]);
    expect(result.wrong).toBe(0);
    // 同じ字が続いて、入れた所が決まらない回だけ消える
    expect(result.lost / (result.kept + result.lost)).toBeLessThan(0.03);
  });

  test("同じ語が並ぶ行の頭に字を足しても、隣の語へ乗り移らない", () => {
    const text = "よい。よい。";
    const lines = linesOf(text, [finding({ original: text, target: "よい", targetOffset: 3, suggestion: "良い" })]);
    expect(lines).toHaveLength(1);
    expect(api.flShift(lines, text, "よい。" + text)).toEqual([]);
    expect(api.flShift(lines, text, "序\n" + text)).toEqual([]);
  });

  test("変換中の字が掛かる線だけが消え、ほかは残る", () => {
    const text = "あれは走てた。\n空は早い。";
    const lines = linesOf(text, [
      finding({ original: "あれは走てた。", target: "走てた", suggestion: "走ってた" }),
      finding({ original: "空は早い。", target: "早い", suggestion: "速い", hintLine: 2 }),
    ]);
    const now = "あれはっ走てた。\n空は早い。";
    expect(words(now, api.flShift(lines, text, now))).toEqual(["早い"]);
  });
});

describe("線の形", () => {
  const box = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom });

  test("縦書きは列ごとに字の右、横書きは行ごとに字の下", () => {
    expect(
      api.flRuns([box(80, 0, 96, 16), box(80, 16, 96, 32), box(50, 0, 66, 16)], true)
    ).toEqual([{ at: 96, from: 0, to: 32 }, { at: 66, from: 0, to: 16 }]);
    expect(
      api.flRuns([box(0, 10, 16, 26), box(16, 10, 32, 26), box(0, 40, 16, 56)], false)
    ).toEqual([{ at: 26, from: 0, to: 32 }, { at: 56, from: 0, to: 16 }]);
  });

  test("縦中横の段差は外側に揃えてつなぎ、ルビの外へ出た線は分ける", () => {
    expect(api.flRuns([box(81, 0, 92, 16), box(80, 16, 96, 32)], true)).toEqual([{ at: 96, from: 0, to: 32 }]);
    expect(api.flRuns([box(80, 0, 104, 16), box(80, 16, 96, 32)], true)).toHaveLength(2);
  });

  test("大きさの無い箱（改行）は飛ばし、離れた箱はつながない", () => {
    expect(api.flRuns([box(0, 10, 16, 26), box(16, 10, 16, 26), box(60, 10, 76, 26)], false)).toHaveLength(2);
  });

  test("線は字の範囲からはみ出さない", () => {
    const d = api.flWave({ at: 26, from: 3, to: 20 }, false);
    const xs = [...d.matchAll(/[ML]([\d.]+) /g)].map((hit) => Number(hit[1]));
    expect(Math.min(...xs)).toBe(3);
    expect(Math.max(...xs)).toBe(20);
    expect(api.flWave({ at: 96, from: 0, to: 4 }, true).startsWith("M97.0 0.0")).toBe(true);
  });
});
