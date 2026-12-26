import { describe, expect, it } from "vitest";
import { applyFindingToText, carriedAimOf, type FindingReplacement } from "../../../src/core/findingApply";
import { buildFinding } from "../../../src/core/findingSource";
import { carryAroundDetection, LineEditJournal, locateFindingsCarrying } from "../../../src/core/lineEditJournal";
import { ijiDokunFindingOf, validateIjiDokunAnswers } from "../../../src/core/ijiDokunValidation";
import { misreadTargetOf } from "../../../src/core/readingMisread";
import { uniqueTargetOf } from "../../../src/core/uniqueContext";
import { parseFindingLines, resolveFindings, type Finding } from "../../../src/models/finding";
import { toStoredTarget } from "../../../src/models/targetOffset";
import { absPath } from "../support/osPath";

/**
 * 同じ語が並ぶ行を、指摘が出たあとに作者が手で直したとき、残った指摘が次の語へ当たらないこと
 * （設計書6.8.9）。「よい。よい。」の1つめを手で「素敵」に直し、残った1つめの行を［適用］すると
 * 2つめが替わっていた。
 */

const FOLDER = absPath("作品");
const FILE = "本文/001.txt";

const at = (line: string, column: number, word: string, suggestion: string): FindingReplacement => ({
  line: 1,
  ...uniqueTargetOf(line, column, word.length),
  suggestion,
});

function stored(line: string, finding: FindingReplacement): { row: Finding; json: string } {
  const built = buildFinding(
    FOLDER,
    { filePath: `${FOLDER}/${FILE}`, message: "", category: "notation", label: "表記ゆれ", ...finding },
    `${line}\n次の行。`,
    "2026-12-11T00:00:00.000Z"
  );
  if (!built) throw new Error("組めない");
  const json = JSON.stringify({ kind: "finding", ...toStoredTarget(built) });
  return { row: resolveFindings(parseFindingLines(json))[0], json };
}

describe("同じ語が並ぶ行の1つめ・2つめ", () => {
  it.each([
    ["1つめを手で替えた", 0, "素敵。よい。"],
    ["1つめの前に書き足した", 0, "とてもよい。よい。"],
    ["行の終わりだけを直した", 0, "よい。よい！"],
    ["2つめの窓の前を直した", 3, "よい、よい。"],
  ])("%s行には当てない", (_name, column, current) => {
    const finding = at("よい。よい。", column, "よい", "良い");
    expect(applyFindingToText(current, finding)).toEqual({ kind: "originalMissing" });
    // 置き場を通しても同じ
    const { row } = stored("よい。よい。", finding);
    expect(applyFindingToText(current, { ...row, line: 1 })).toEqual({ kind: "originalMissing" });
  });

  it("1つしか無い語の指摘は、行のほかの所を直しても今までどおり当たる（欄も付けない）", () => {
    const finding = at("朝はよい。", 2, "よい", "良い");
    expect(Object.keys(finding).sort()).toEqual(["line", "original", "suggestion", "target"]);
    expect(applyFindingToText("　今朝はよい。", finding)).toMatchObject({ kind: "applied", text: "　今朝は良い。" });
    expect(stored("朝はよい。", finding).json).not.toContain("lineAtDetection");
  });

  it("読み間違いの見込み・異字同訓も、検知したときの行を持つ", () => {
    expect(misreadTargetOf("灯、灯", 0, 1, "site").lineAtDetection).toBe("灯、灯");
    const accepted = validateIjiDokunOne("音楽を聞く。話を聞く。");
    expect(ijiDokunFindingOf(accepted).lineAtDetection).toBe("音楽を聞く。話を聞く。");
  });

  it("番号には混ぜない。壊れた欄は、当てない側へ倒す", () => {
    const { row, json } = stored("よい。よい。", at("よい。よい。", 0, "よい", "良い"));
    const { lineAtDetection: _line, ...without } = row;
    expect(stored("よい。", at("よい。", 0, "よい", "良い")).row.id).toBe(without.id);
    for (const broken of [0, null, {}]) {
      const read = resolveFindings(
        parseFindingLines(JSON.stringify({ ...JSON.parse(json), lineAtDetection: broken }))
      )[0];
      expect(applyFindingToText("よい。よい。", { ...read, line: 1 })).toEqual({ kind: "originalMissing" });
    }
  });
});

describe("並べ直し（校正・メモパネル・開いたとき）", () => {
  const { row } = stored("よい。よい。", at("よい。よい。", 0, "よい", "良い"));
  const list = (body: string, journal = new LineEditJournal()) =>
    locateFindingsCarrying([row], new Map([[FILE, body]]), journal, (file) => file);

  it("行が変わっていなければ今までどおり。上に行が足されたら、その行へ移る", () => {
    expect(list("よい。よい。\n次の行。")).toMatchObject([{ line: 1, located: "found" }]);
    const [moved] = list("よい一行。\nよい。よい。\n次の行。");
    expect(moved).toMatchObject({ line: 2, located: "moved" });
    expect(applyFindingToText("よい一行。\nよい。よい。\n次の行。", moved)).toMatchObject({ kind: "applied" });
  });

  it("手で直されて語が残っていれば「書き換えられている」と添える形で残り、全部無くなれば外れる", () => {
    expect(list("素敵。よい。\n次の行。")).toMatchObject([{ line: 1, located: "changed" }]);
    expect(list("素敵。素敵。\n次の行。")).toEqual([]);
  });

  it("製品が当てた書き換えなら、断らずに写す（原文の字が変わらないときも）", () => {
    const journal = new LineEditJournal();
    journal.record(FILE, 1, "よい。よい。", { at: 3, removed: "よい", inserted: "良い" });
    const body = "よい。良い。\n次の行。";
    const [carried] = list(body, journal);
    expect(carried).toMatchObject({ original: "よい", line: 1, located: "moved" });
    expect(applyFindingToText(body, carried)).toMatchObject({ kind: "applied", text: "良い。良い。\n次の行。" });
    // そのあと手で直されたら、もう写さない
    expect(applyFindingToText("よい。良い！", { ...carried })).toEqual({ kind: "originalMissing" });
    expect(list("よい。良い！\n次の行。", journal)).toMatchObject([{ located: "changed" }]);
  });
});

describe("総当たり：手直しを1回はさむ", () => {
  function allLines(max: number): string[] {
    const lines: string[] = [];
    let layer = [""];
    for (let length = 1; length <= max; length++) {
      layer = layer.flatMap((head) => ["あ", "い", "、"].map((char) => head + char));
      lines.push(...layer);
    }
    return lines;
  }
  const starts = (line: string, word: string): number[] =>
    [...line].flatMap((_, index) => (line.startsWith(word, index) ? [index] : []));

  it("同じ語が2つ以上ある行：狙った語だけが替わるか、断る。製品が当てた書き換えなら断らない", () => {
    const wrong: string[] = [];
    let cases = 0;
    let carriedCount = 0;
    let carriedRefused = 0;
    for (const line of allLines(5)) {
      for (const word of ["あ", "い", "ああ", "あい"]) {
        const places = starts(line, word);
        if (places.length < 2) continue;
        for (const place of places) {
          const finding = at(line, place, word, "う");
          for (let from = 0; from <= line.length; from++) {
            for (let to = from; to <= Math.min(line.length, from + 3); to++) {
              for (const typed of ["", "あ", "い", "う", "あ、"]) {
                const current = line.slice(0, from) + typed + line.slice(to);
                if (current === line) continue;
                cases++;
                // 作者の直しが狙いの語に触れていたら、もう替える所は無い
                const left = to <= place ? place + typed.length - (to - from) : from >= place + word.length ? place : -1;
                const outcome = applyFindingToText(current, finding);
                if (outcome.kind === "applied" && outcome.at !== left) wrong.push(`${line}→${current}｜${word}@${place}`);

                const journal = new LineEditJournal();
                journal.record(FILE, 1, line, { at: from, removed: line.slice(from, to), inserted: typed });
                const carried = carryAroundDetection(journal, FILE, finding, "2026-12-11T00:00:00.000Z", current, false);
                if (carried.kind !== "carried") {
                  if (left !== -1) carriedRefused++;
                  continue;
                }
                carriedCount++;
                const again = applyFindingToText(current, { ...finding, ...carriedAimOf(carried) });
                if (again.kind !== "applied" || again.at !== left) wrong.push(`控え ${line}→${current}｜${word}@${place}`);
              }
            }
          }
        }
      }
    }
    expect(wrong.length, `${cases}件・写した${carriedCount}・写せず${carriedRefused}・外れ${wrong.length}：${wrong.slice(0, 3).join(" ／ ")}`).toBe(0);
    expect(cases).toBeGreaterThan(10000);
    expect(carriedCount).toBeGreaterThan(carriedRefused);
  });
});

function validateIjiDokunOne(line: string) {
  const candidate = {
    line: 1, column: 3, groupId: "kiku", kanji: "聞", target: "聞く", sentence: "音楽を聞く。", sentenceOffset: 3,
    original: "音楽を聞く", lineAtDetection: line,
  };
  const { accepted } = validateIjiDokunAnswers([{ id: 1, kanji: "聴", quote: "音楽を聞く" }], [candidate]);
  return accepted[0];
}
