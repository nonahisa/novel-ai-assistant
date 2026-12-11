import * as fs from "node:fs";
import * as nodePath from "node:path";
import { describe, expect, it } from "vitest";
import { editLineOf, neededEdits, resolveStoredFindings } from "../../../src/core/findingEdits";
import { applyFindingToText } from "../../../src/core/findingApply";
import { locateAppliedFinding } from "../../../src/core/appliedFindings";
import { LineEditJournal, storedAimIsSure } from "../../../src/core/lineEditJournal";
import { locateFinding } from "../../../src/core/findingLocation";
import { parseFindingLines, type FindingLine, type FindingView } from "../../../src/models/finding";

/**
 * 製品が行を書き換えた控え（1回に1行。設計書6.8.9）を、読むときにたどる。
 *
 * ここは「つながらないときに、別の語・別の行へ当てない」ことを主に見る。画面からの一続きは
 * `test/unit/features/restartSameLine.test.ts`、出先のページは `outboxPageLogic.test.ts`。
 */

const FILE = "本文/001.txt";
const BORN = Date.parse("2026-12-10T00:00:00.000Z");
const at = (second: number): string => new Date(BORN + second * 1000).toISOString();

/** 作り物の作品。置き場の行と本文を持ち、製品と同じ順（本文 → 控え → 判断）で書く */
class Work {
  lines: FindingLine[] = [];
  constructor(public text: string) {}

  /** `line` 行目の `index` つめの語の指摘（1つめは窓と行、2つめからは行ぜんたいと位置） */
  detect(id: string, line: number, word: string, to: string, index: number, time = at(0), label = "表記ゆれ"): void {
    const rows = this.text.split("\n");
    const row = rows[line - 1];
    let place = row.indexOf(word);
    for (let count = 0; count < index; count++) place = row.indexOf(word, place + word.length);
    expect(place).toBeGreaterThan(-1);
    const many = row.indexOf(word) !== row.lastIndexOf(word);
    this.lines.push({
      kind: "finding", id, time, file: FILE, hintLine: line, target: word, suggestion: to,
      before: rows[line - 2] ?? "", after: rows[line] ?? "", message: "", category: "notation", label,
      ...(index === 0 ? { original: word, ...(many ? { lineAtDetection: row } : {}) } : { original: row, targetOffset: place }),
    });
  }

  views = (lines = this.lines): Map<string, FindingView> => new Map(resolveStoredFindings(lines).map((view) => [view.id, view]));

  /** いま当てるとどうなるか。断るなら undefined */
  wouldApply(id: string, lines = this.lines): string | undefined {
    const view = this.views(lines).get(id)!;
    if (view.status !== "pending") return undefined;
    const where = locateFinding(view, this.text);
    if (where.status === "lost" || !storedAimIsSure(view, this.text, where.line, new LineEditJournal(), undefined)) return undefined;
    const applied = applyFindingToText(this.text, { ...view, line: where.line });
    return applied.kind === "applied" ? applied.text : undefined;
  }

  apply(id: string, time: string): void {
    const view = this.views().get(id)!;
    const line = locateFinding(view, this.text);
    const next = this.wouldApply(id);
    if (next === undefined || line.status === "lost") throw new Error(`当たらない：${id}`);
    const before = this.text.split("\n")[line.line - 1];
    const applied = applyFindingToText(this.text, { ...view, line: line.line });
    if (applied.kind !== "applied") throw new Error("当たらない");
    this.note(line.line, { at: applied.at, removed: view.target, inserted: view.suggestion }, time, { id, act: "applied" });
    expect(before).not.toBe("");
    this.text = next;
    this.lines.push({ kind: "decision", findingId: id, time, status: "accepted", note: "", edited: true });
  }

  undo(id: string, time: string): void {
    const view = this.views().get(id)!;
    const line = locateAppliedFinding(view, this.text);
    if (line === undefined) throw new Error(`戻せない：${id}`);
    const edit = { at: view.applied!.at, removed: view.suggestion, inserted: view.target };
    this.note(line, edit, time, { id, act: "undone" });
    this.lines.push({ kind: "decision", findingId: id, time, status: "pending", note: "適用を戻した" });
    this.edit(line, edit);
  }

  note(line: number, edit: { at: number; removed: string; inserted: string }, time: string, by?: { id: string; act: "applied" | "undone" }): void {
    const entry = editLineOf(this.lines, { file: FILE, isSameFile: (file) => file === FILE, textBefore: this.text, line, edit, time, ...(by ? { by } : {}) });
    // 置き場を通した形で持つ（書けて、読み戻せること）
    if (entry) this.lines.push(...parseFindingLines(JSON.stringify({ kind: "edit", ...entry })));
  }

  edit(line: number, edit: { at: number; removed: string; inserted: string }): void {
    const rows = this.text.split("\n");
    rows[line - 1] = rows[line - 1].slice(0, edit.at) + edit.inserted + rows[line - 1].slice(edit.at + edit.removed.length);
    this.text = rows.join("\n");
  }
}

function three(body = "前の行。\nよい、よい、よい\n後の行。"): Work {
  const work = new Work(body);
  for (const index of [0, 1, 2]) work.detect(`w${index}`, 2, "よい", "良い", index);
  return work;
}
const middle = (text: string): string => text.split("\n")[1];

describe("控えをたどる", () => {
  it("当てる・戻すをどの順に重ねても、残りは狙った語に当たる。控えは1回に1行", () => {
    const work = three();
    work.apply("w1", at(10));
    expect(work.lines.filter((line) => line.kind === "edit")).toHaveLength(1);
    expect(middle(work.wouldApply("w0")!)).toBe("良い、良い、よい");
    expect(middle(work.wouldApply("w2")!)).toBe("よい、良い、良い");
    work.apply("w0", at(20));
    work.undo("w1", at(30));
    expect(middle(work.text)).toBe("良い、よい、よい");
    expect(middle(work.wouldApply("w1")!)).toBe("良い、良い、よい");
    expect(middle(work.wouldApply("w2")!)).toBe("良い、よい、良い");
  });

  it("作者が一字でも直した行には当てない。上に足した行は追える", () => {
    const work = three();
    work.apply("w1", at(10));
    work.text = `足した行。\n${work.text}`;
    expect(work.wouldApply("w2")).toBe("足した行。\n前の行。\nよい、良い、良い\n後の行。");
    work.text = work.text.replace("よい、良い、よい", "よい、良い、よいね");
    expect(work.wouldApply("w2")).toBeUndefined();
    expect(work.wouldApply("w0")).toBeUndefined();
  });

  it("同じミリ秒に当てて戻しても、検知と同じミリ秒でも、書いた順にたどる", () => {
    const work = three();
    work.apply("w1", at(0));
    work.undo("w1", at(0));
    work.apply("w0", at(0));
    expect(middle(work.wouldApply("w1")!)).toBe("良い、良い、よい");
    expect(middle(work.wouldApply("w2")!)).toBe("良い、よい、良い");
  });

  it("重なる書き換えのあとは並べて断る。書き換えが戻れば、また当てられる", () => {
    const work = new Work("前の行。\n姉が来た。姉がいる。\n後の行。");
    work.detect("ane", 2, "姉", "兄", 0);
    work.detect("ga", 2, "姉が", "姉は", 0);
    work.apply("ane", at(10));
    expect(work.views().get("ga")).toMatchObject({ overlapped: true, targetOffset: -1 });
    expect(work.wouldApply("ga")).toBeUndefined();
    work.undo("ane", at(20));
    expect(middle(work.wouldApply("ga")!)).toBe("姉は来た。姉がいる。");
    // 直す語がもう行に無いなら、並べない
    const gone = new Work("前の行。\n姉が来た。\n後の行。");
    gone.detect("ane", 2, "姉", "兄", 0);
    gone.detect("ga", 2, "姉が", "姉は", 0);
    gone.apply("ane", at(10));
    expect(locateFinding(gone.views().get("ga")!, gone.text)).toEqual({ status: "lost" });
  });
});

describe("検知し直し", () => {
  it("検知より前の書き換えは重ねない。検知の少し前の書き換えで指す所がずれうる行は断る", () => {
    const body = "前の行。\n兄が来て、姉が笑った。\n後の行。";
    const work = new Work(body);
    work.detect("ani", 2, "兄", "姉", 0);
    // 検知が本文を読んだのは書き換えの前（「姉」は1つ）。置き場へ書いたのは後
    work.apply("ani", at(10));
    const late = new Work(body);
    late.detect("ane", 2, "姉", "姉さん", 0, at(11));
    work.lines.push(...late.lines);
    expect(work.text).toContain("姉が来て、姉が笑った。");
    expect(work.views().get("ane")!.suspectLine).toBe("姉が来て、姉が笑った。");
    expect(work.wouldApply("ane")).toBeUndefined();
    // 書き換えのあとの本文を読んだ検知（行を持つ）は、当たる
    work.detect("ane2", 2, "姉", "姉さん", 1, at(12));
    expect(middle(work.wouldApply("ane2")!)).toBe("姉が来て、姉さんが笑った。");
  });
});

describe("同じ文の行が2つあるとき", () => {
  const twins = (around: [string, string, string]): Work => {
    const work = new Work(`${around[0]}\nよい、よい\n${around[1]}\nよい、よい\n${around[2]}`);
    work.detect("top", 2, "よい", "良い", 0);
    work.detect("under", 4, "よい", "良い", 1);
    return work;
  };

  it("前後の行で決まれば、その行の指摘だけを写す", () => {
    const work = twins(["朝。", "昼。", "夜。"]);
    work.apply("top", at(10));
    expect(work.lines.at(-2)).toMatchObject({ kind: "edit", twin: true });
    // 4行目の指摘は、4行目のまま
    expect(work.wouldApply("under")).toBe("朝。\n良い、よい\n昼。\nよい、良い\n夜。");
  });

  it("決まらなければ、写さずに断る", () => {
    const work = twins(["間。", "間。", "間。"]);
    // 2行目を、提案など置き場に無い直しで書き換えた
    const edit = { at: 0, removed: "よい", inserted: "良い" };
    work.note(2, edit, at(10));
    work.edit(2, edit);
    expect(work.lines.at(-1)).toMatchObject({ targets: { top: -1, under: -1 } });
    expect(work.wouldApply("under")).toBeUndefined();
    expect(work.wouldApply("top")).toBeUndefined();
  });

  it("写したあとの行と同じ文を作者がもう1つ書いても、別の行には当てない", () => {
    const work = three();
    work.apply("w1", at(10));
    work.text = `よい、良い、よい\n${work.text}`;
    expect(work.wouldApply("w2")).toBe("よい、良い、よい\n前の行。\nよい、良い、良い\n後の行。");
    work.text = "よい、良い、よい\n間。\nよい、良い、よい";
    expect(work.wouldApply("w2")).toBeUndefined();
  });
});

describe("置き場が欠ける・混ざる・切れる", () => {
  /** 5手進めた置き場。`good` は、どの指摘をいま当ててもよい形 */
  function walked(): { work: Work; good: Set<string | undefined> } {
    const work = new Work("前の行。\nよい、よい、よい、よい\n後の行。");
    for (const index of [0, 1, 2, 3]) work.detect(`w${index}`, 2, "よい", "良い", index);
    work.apply("w1", at(10));
    work.apply("w3", at(20));
    work.undo("w1", at(30));
    work.apply("w0", at(40));
    expect(middle(work.text)).toBe("良い、よい、よい、良い");
    const good = new Set([undefined, work.wouldApply("w1"), work.wouldApply("w2")]);
    return { work, good };
  }

  it("2台の追記が混ざって並びが替わっても、時刻の順にたどる", () => {
    const { work } = walked();
    const edits = work.lines.filter((line) => line.kind === "edit");
    const rest = work.lines.filter((line) => line.kind !== "edit");
    const mixed = [...rest.slice(0, 4), ...edits.reverse(), ...rest.slice(4)];
    expect(middle(work.wouldApply("w1", mixed)!)).toBe("良い、良い、よい、良い");
    expect(middle(work.wouldApply("w2", mixed)!)).toBe("良い、よい、良い、良い");
  });

  it("どの行が欠けても・途中で切れても、当たるのは狙った語だけ", () => {
    const { work, good } = walked();
    const raw = work.lines.map((line) => JSON.stringify(line));
    let refused = 0;
    for (let drop = 0; drop < raw.length; drop++) {
      for (const lines of [
        work.lines.filter((_, index) => index !== drop),
        parseFindingLines([...raw.slice(0, drop), raw[drop].slice(0, raw[drop].length >> 1)].join("\n")),
      ]) {
        for (const view of resolveStoredFindings(lines)) {
          const result = work.wouldApply(view.id, lines);
          const own = view.id === "w1" ? "良い、良い、よい、良い" : view.id === "w2" ? "良い、よい、良い、良い" : undefined;
          expect(good.has(result) && (result === undefined || middle(result) === own), `${drop} ${view.id} ${result}`).toBe(true);
          if (result === undefined) refused += 1;
          // ［戻す］も、当てた語のほかへは向かない
          if (view.status === "accepted" && view.applied && locateAppliedFinding(view, work.text) !== undefined) {
            expect(view.applied.at).toBe(view.id === "w0" ? 0 : 9);
          }
        }
      }
    }
    expect(refused).toBeGreaterThan(0);
  });

  it("当てた控えだけが欠けた「採った」は、文脈で探さずに［戻す］を断る。控えの無い古い「採った」は今までどおり", () => {
    const work = three();
    work.apply("w0", at(10));
    const lost = work.lines.filter((line) => line.kind !== "edit");
    expect(locateAppliedFinding(work.views(lost).get("w0")!, work.text)).toBeUndefined();
    const old = lost.map((line) => (line.kind === "decision" ? { ...line, edited: undefined } : line));
    expect(locateAppliedFinding(work.views(old).get("w0")!, work.text)).toBe(2);
  });
});

describe("片づけで残す控え", () => {
  it("残っている指摘の読み方は、片づけの前と後で変わらない。指摘が無くなれば控えも残さない", () => {
    const work = three();
    work.apply("w1", at(10));
    work.detect("other", 3, "後", "あと", 0, at(7200));
    const keep = (ids: string[]): FindingLine[] => {
      const rest = work.lines.filter((line) => line.kind === "edit" || ids.includes(line.kind === "finding" ? line.id : line.findingId));
      const needed = neededEdits(rest);
      return rest.filter((line) => line.kind !== "edit" || needed.has(line));
    };
    const left = keep(["w2", "other"]);
    expect(left.some((line) => line.kind === "edit")).toBe(true);
    expect(work.views(left).get("w2")).toEqual(work.views().get("w2"));
    expect(keep(["other"]).some((line) => line.kind === "edit")).toBe(false);
    expect(keep([])).toEqual([]);
  });
});

describe("置き場を読む道", () => {
  it("控えを重ねない `resolveFindings` を、ほかの所から直に呼ばない", () => {
    const callers: string[] = [];
    const walk = (folder: string): void => {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const full = nodePath.join(folder, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".ts") && /\bresolveFindings\(/u.test(fs.readFileSync(full, "utf8"))) {
          callers.push(nodePath.relative("src", full).split("\\").join("/"));
        }
      }
    };
    walk("src");
    expect(callers.sort()).toEqual(["core/findingEdits.ts", "models/finding.ts"]);
  });
});

describe("速さ", () => {
  it("指摘と控えが4倍になっても、読むのにかかる時間は16倍にはならない（指摘ごとに全部の控えをなめない）", () => {
    const build = (count: number): FindingLine[] => {
      const lines: FindingLine[] = [];
      for (let at = 0; at < count; at++) {
        const row = `${at}番めの扉がよいと、よいと言った。`;
        const work = new Work(row);
        work.detect(`a${at}`, 1, "よい", "良い", 0);
        work.detect(`b${at}`, 1, "よい", "良い", 1);
        work.apply(`b${at}`, at % 2 === 0 ? new Date(BORN + 1000 + at).toISOString() : new Date(BORN + 9000 - at).toISOString());
        lines.push(...work.lines);
      }
      return lines;
    };
    const best = (lines: FindingLine[]): number =>
      Math.min(
        ...[1, 2, 3, 4, 5].map(() => {
          const from = performance.now();
          resolveStoredFindings(lines);
          return performance.now() - from;
        })
      );
    const small = build(1000);
    const large = build(4000);
    best(small);
    expect(best(large) / best(small)).toBeLessThan(10);
  });
});
