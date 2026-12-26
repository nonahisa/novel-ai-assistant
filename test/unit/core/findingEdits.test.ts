import * as fs from "node:fs";
import * as nodePath from "node:path";
import { describe, expect, it } from "vitest";
import { editLineOf, neededEdits, resolveStoredFindings } from "../../../src/core/findingEdits";
import { applyFindingToText } from "../../../src/core/findingApply";
import { locateAppliedFinding } from "../../../src/core/appliedFindings";
import { LineEditJournal, carriedAimStands, storedAimIsSure, unsureAimReason } from "../../../src/core/lineEditJournal";
import { lineAmongTwins } from "../../../src/core/findingSource";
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
    // 機械が重いと、1回の比は跳ねる（配布の検査で16.5になった）。全部の控えをなめる作りなら何回測っても
    // 16倍に近いので、どれか1回が収まればよい
    const ratios: number[] = [];
    while (ratios.length < 6 && !ratios.some((ratio) => ratio < 10)) ratios.push(best(large) / best(small));
    expect(Math.min(...ratios), `測った比：${ratios.join("、")}`).toBeLessThan(10);
  });
});

/** 置き場の行を手で組んで、読む側の決まりを1つずつ見る */
describe("置き場の行から読む（決まりを1つずつ）", () => {
  const L0 = "よい、よい、よい";
  const found = (id: string, over: object = {}): object => ({
    kind: "finding", id, time: at(0), file: FILE, hintLine: 2, original: L0, target: "よい", suggestion: "良い",
    before: "前の行。", after: "後の行。", message: "", category: "notation", label: "表記ゆれ", ...over,
  });
  /** `index` つめの語を指す、行ぜんたいの指摘 */
  const whole = (id: string, index: number, over: object = {}): object =>
    found(id, { targetAt: { offset: index * 3, target: "よい" }, ...over });
  const edit = (second: number, after: string, place: number, over: object = {}): object => ({
    kind: "edit", time: at(second), file: FILE, line: 2, at: place, removed: "よい", inserted: "良い", after, ...over,
  });
  const accepted = (id: string, second: number, over: object = {}): object => ({
    kind: "decision", findingId: id, time: at(second), status: "accepted", note: "", edited: true, ...over,
  });
  const read = (id: string, ...lines: object[]): FindingView =>
    resolveStoredFindings(parseFindingLines(lines.map((line) => JSON.stringify(line)).join("\n"))).find((view) => view.id === id)!;
  const by = (id: string, act = "applied"): object => ({ by: { id, act } });

  it("自分の番号の控えでも、替えた字が指摘と違えば、当てた所にしない", () => {
    const odd = edit(10, "夜、よい、よい", 0, { ...by("a"), inserted: "夜" });
    expect(read("a", whole("a", 0), odd, accepted("a", 10))).toMatchObject({ targetOffset: -1 });
    expect(read("a", whole("a", 0), odd, accepted("a", 10)).applied).toBeUndefined();
    expect(read("a", whole("a", 1), odd).targetOffset).toBe(-1);
  });

  it("当て終えた指摘は、同じ文の行の書き換えに、この行だと書いてあるときだけ乗る。位置が違えば断る", () => {
    const first = [whole("a", 0), edit(10, "良い、よい、よい", 0, by("a")), accepted("a", 10)];
    const next = (over: object): object => edit(20, "良い、よい、良い", 6, { twin: true, ...over });
    expect(read("a", ...first, next({})).applied?.line).toBe("良い、よい、よい");
    expect(read("a", ...first, next({ targets: { a: 0 } })).applied).toEqual({ at: 0, line: "良い、よい、良い" });
    const wrong = read("a", ...first, next({ targets: { a: 3 } }));
    expect([wrong.applied, wrong.targetOffset]).toEqual([undefined, -1]);
  });

  it("残りの指摘も同じ。位置の -1 と、書いた側の見ていた位置との食い違いは、並べて断る", () => {
    const next = (over: object): object => edit(10, "良い、よい、よい", 0, { twin: true, ...over });
    expect(read("b", whole("b", 2), next({})).original).toBe(L0);
    expect(read("b", whole("b", 2), next({ targets: { b: 6 } }))).toMatchObject({ original: "良い、よい、よい", targetOffset: 6 });
    expect(read("b", whole("b", 2), next({ targets: { b: 3 } }))).toMatchObject({ targetOffset: -1, carriedLine: "良い、よい、よい" });
    expect(read("b", whole("b", 2), next({ targets: { b: -1 } }))).toMatchObject({ targetOffset: -1 });
    expect(read("b", whole("b", 2), next({ targets: { b: "6" } }))).toMatchObject({ targetOffset: -1 });
  });

  it("行ぜんたいを持たない指摘は、書いてある位置に語が無ければ乗らない", () => {
    const lone = found("c", { original: "よい朝", target: "よい" });
    const note = edit(10, "彼のよい夜だ。", 1, { removed: "は", inserted: "の", targets: { c: 0 } });
    expect(read("c", lone, note).carriedLine).toBeUndefined();
    expect(read("c", lone, note).hintLine).toBe(2);
  });

  it("「採った」のに当てた控えが無ければ、ほかの指摘の控えがあっても断る。覚え書きのある「採った」は触らない", () => {
    const other = [whole("b", 2), edit(10, "よい、よい、良い", 6, by("b")), accepted("b", 10)];
    expect(read("a", whole("a", 0), ...other, accepted("a", 5)).targetOffset).toBe(-1);
    const done = read("a", whole("a", 0), ...other, accepted("a", 20, { edited: undefined, note: "出先で済みにした" }));
    expect([done.original, done.applied]).toEqual([L0, undefined]);
    // 1.17.2 までが当てたもの：たどれた行の、その位置へ当てたと読む
    expect(read("a", whole("a", 0), ...other, accepted("a", 20, { edited: undefined })).applied).toEqual({ at: 0, line: "良い、よい、良い" });
  });

  it("当てたあとに「どの語か決められない」記録が足されても、当てた所は控えで決まる", () => {
    const view = read("a", whole("a", 0), edit(10, "良い、よい、よい", 0, by("a")), accepted("a", 10), whole("a", 0, { time: at(20), hintLine: 9, targetAt: { offset: -1, target: "よい" } }));
    expect(view.applied).toEqual({ at: 0, line: "良い、よい、よい" });
    expect(locateAppliedFinding(view, "前の行。\n良い、よい、よい\n後の行。")).toBe(2);
  });

  it("番号を共有する別の行の、前後の行では見分けない。行番号の合う記録があれば、その前後の行を使う", () => {
    const here = whole("a", 0);
    const elsewhere = whole("a", 0, { hintLine: 7, before: "別の前。", after: "別の後。" });
    const done = [edit(10, "良い、よい、よい", 0, by("a")), accepted("a", 10)];
    expect(read("a", here, elsewhere, ...done)).toMatchObject({ hintLine: 2, before: "前の行。", after: "後の行。" });
    const third = whole("a", 0, { hintLine: 9, before: "三の前。", after: "三の後。" });
    expect(read("a", third, elsewhere, ...done)).toMatchObject({ before: "", after: "" });
    // 控えに書いてあれば、それが確か
    const beside = { before: "控えの前。", after: "控えの後。" };
    expect(read("a", here, elsewhere, edit(10, "良い、よい、よい", 0, { ...by("a"), beside }), accepted("a", 10))).toMatchObject(beside);
  });

  it("隣の行を製品が書き換えていれば、その後の文で照らす。同じ文の行がほかにもある書き換えは、隣とは言えない", () => {
    const done = [whole("a", 0), edit(10, "良い、よい、よい", 0, by("a")), accepted("a", 10)];
    const near = (over: object): object => ({ kind: "edit", time: at(20), file: FILE, line: 1, at: 0, removed: "前", inserted: "先", after: "先の行。", ...over });
    expect(read("a", ...done, near({}))).toMatchObject({ before: "先の行。", after: "後の行。" });
    expect(read("a", ...done, near({ twin: true }))).toMatchObject({ before: "前の行。" });
    // 当てる前に隣が替わっていても、検知したときの文から追う
    expect(read("a", done[0], near({ time: at(5) }), ...done.slice(1))).toMatchObject({ before: "先の行。" });
  });

  it("直す語が製品の直しで無くなった指摘は、本文のどこにも無い。別の行の記録もある番号なら、そちらを探す", () => {
    const text = "前の行。\n良い朝\n後の行。\nよい朝だ。";
    const lone = found("c", { original: "よい朝" });
    const taken = edit(10, "良い朝", 0, { targets: { c: 0 } });
    expect(locateFinding(read("c", lone, taken), text)).toEqual({ status: "lost" });
    expect(locateFinding(read("c", found("c", { original: "よい朝", hintLine: 4 }), lone, taken), text)).toMatchObject({ line: 4 });
  });

  it("読めなかった行の欄（空文字）は、空の行と同じと見ない", () => {
    const view = read("a", found("a", { original: "よい", lineAtDetection: 3 }));
    expect(view.lineAtDetection).toBe("");
    expect(locateFinding(view, "前の行。\n\n後の行。")).toEqual({ status: "lost" });
  });

  it("検知と同じミリ秒の控えは、置き場で後に書いたものだけを重ねる", () => {
    const same = edit(10, "良い、よい、よい", 0);
    const record = whole("b", 2, { time: at(10) });
    expect(read("b", same, record).original).toBe(L0);
    expect(read("b", record, same).original).toBe("良い、よい、よい");
  });

  it("行ぜんたいを持たない指摘は、書き換えで同じ語が行に増えたら、写した後の行を持つ", () => {
    const lone = found("c", { original: "よい", target: "よい" });
    const note = (after: string, inserted: string): object =>
      edit(10, after, 3, { removed: "人", inserted, targets: { c: 0 } });
    expect(read("c", lone, note("よい、よい。", "よい")).carriedLine).toBe("よい、よい。");
    expect(read("c", lone, note("よい、犬。", "犬")).carriedLine).toBeUndefined();
  });

  it("同じ語が並ぶ行で当てた指摘は、別の行の記録しか残っていなくても、当てた行を持つ", () => {
    const lone = found("c", { original: "よい", hintLine: 7 });
    const view = read("c", lone, edit(10, "良い、よい、よい", 0, by("c")), accepted("c", 10));
    expect(view.lineAtDetection).toBe(L0);
    // AIの指摘は、検知のときに行を持たない
    const ai = found("c", { original: "よい", hintLine: 7, label: "誤字脱字", message: "誤変換", category: "typo" });
    expect(read("c", ai, edit(10, "良い、よい、よい", 0, by("c")), accepted("c", 10)).lineAtDetection).toBeUndefined();
  });

  it("その行を指す指摘が無ければ、控えを書かない。言い切れない古い記録は、位置を書かない", () => {
    const lines = (...items: object[]): FindingLine[] => parseFindingLines(items.map((item) => JSON.stringify(item)).join("\n"));
    const write = (stored: FindingLine[]) =>
      editLineOf(stored, { file: FILE, isSameFile: (file) => file === FILE, textBefore: `前の行。\n${L0}\n後の行。`, line: 2, edit: { at: 0, removed: "よい", inserted: "良い" }, time: at(10) });
    expect(write(lines(whole("a", 1, { original: "別の行のよい", targetAt: { offset: 4, target: "よい" }, hintLine: 3 })))).toBeUndefined();
    // 1.17.1 までの3つめの記録：窓に同じ語が2つあり、位置の欄が無い
    expect(write(lines(found("old", { original: "、よい、よい" })))).toBeUndefined();
    expect(write(lines(whole("a", 1)))).toMatchObject({ after: "良い、よい、よい" });
  });

  it("片づけでは、検知の前60分までの控えと、残る指摘を当てた控えを残す", () => {
    const kept = (second: number, over: object = {}): number =>
      neededEdits(parseFindingLines([whole("a", 0, { time: at(7200) }), edit(second, "良い、よい、よい", 0, over)].map((line) => JSON.stringify(line)).join("\n"))).size;
    expect([kept(7300), kept(3700), kept(3500), kept(3500, by("a")), kept(3500, by("b"))]).toEqual([1, 1, 0, 1, 0]);
  });
});

describe("当てた行を、作者が手で直したあと（locateAppliedFinding）", () => {
  const view = {
    hintLine: 2, original: "よい", target: "よい", suggestion: "良い", before: "前。", after: "後。",
    applied: { at: 3, line: "それで良い。" },
  };
  it("戻せる行が1つだけで、行番号か前後の行が合えば、その行", () => {
    expect(locateAppliedFinding(view, "前。\nそれで良い。え。\n後。")).toBe(2);
    expect(locateAppliedFinding(view, "足した。\n前。\nそれで良い。え。\n後。")).toBe(3);
  });
  it("戻せる行が2つあれば決めない。1つでも、行番号も前後も合わなければ決めない", () => {
    expect(locateAppliedFinding(view, "前。\n彼は良い。\nそれで良い。え。\n後。")).toBeUndefined();
    expect(locateAppliedFinding(view, "ア。\nイ。\nウ。\n彼は良い。\nエ。")).toBeUndefined();
  });
});

describe("同じ文の行を見分ける（lineAmongTwins）", () => {
  const text = "前。\n同じ。\n中。\n同じ。\n後。";
  const tell = (before: string, after: string, hintLine: number) => lineAmongTwins(text, "同じ。", { before, after, hintLine });
  it("前後が両方合う行は、記録した行番号と違っていても、その行", () => {
    expect([tell("前。", "中。", 4), tell("中。", "後。", 2), tell("前。", "中。", 9)]).toEqual([2, 4, 2]);
  });
  it("片方しか合わないときは、記録した行番号の行と食い違えば決めない", () => {
    expect([tell("前。", "無い。", 2), tell("前。", "無い。", 9), tell("前。", "無い。", 4)]).toEqual([2, 2, undefined]);
  });
  it("どちらの行にも同じだけ合う・どこにも合わない・手がかりが無いときは決めない", () => {
    expect([tell("中。", "中。", 2), tell("無い。", "無い。", 2), tell("", "", 2)]).toEqual([undefined, undefined, undefined]);
    expect(lineAmongTwins("同じ。\n空", "同じ。", { before: "", after: "", hintLine: 9 })).toBe(1);
    // 手がかりが無いのを、話の頭の行と読まない
    expect(lineAmongTwins("同じ。\n中。\n同じ。\n後。", "同じ。", { before: "", after: "", hintLine: 9 })).toBeUndefined();
  });
});

describe("写したあとに作者が書き足した行（carriedAimStands）", () => {
  const aim = { original: "姉ががいる。", target: "がが", carriedLine: "彼は良い人で、姉ががいる。" };
  const stands = (line: string, rest = ""): boolean => carriedAimStands(aim, `前。\n${line}${rest}`, 2);
  it("離れた所への書き足しなら、まだ指す", () => {
    expect([stands(aim.carriedLine), stands(`${aim.carriedLine}そう言う。`), stands(`今日、${aim.carriedLine}`)]).toEqual([true, true, true]);
  });
  it("前に同じ字ができた・指す文に触れた・同じ文が本文にほかにもあるときは、指すと言えない", () => {
    expect([stands(`姉ががいる。${aim.carriedLine}`), stands("彼は良い人で、姉ががいた。"), stands(`${aim.carriedLine}え。`, "\n姉ががいる。")]).toEqual([false, false, false]);
  });
  it("断るときの理由は、ほかの直しで書き換わったこと（「直す字が2つ以上」と言わない）", () => {
    expect(unsureAimReason({ label: "誤字脱字", note: "衍字", ...aim }, "")).toContain("書き換わっていて");
    expect(unsureAimReason({ label: "誤字脱字", note: "衍字", original: "がががが", target: "がが" }, "")).toContain("2つ以上");
  });
});
