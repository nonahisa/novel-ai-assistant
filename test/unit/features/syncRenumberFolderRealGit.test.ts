import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { runGit } from "../../../src/core/git";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { window } from "../support/vscodeStub";
import { PLACE_SHAPES, twoMachinesTemplate, useRealFilesAndScreen, type Machine, type TwoMachines } from "../support/twoMachines";
import { slowGitTests } from "../support/slowGit";

slowGitTests();

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * 話の番号ずらしと、フォルダーの名前の変更が重なったとき（設計書5.5.18 ①）。
 *
 * どの答えを選んでも、**どの話もどこかに残り、1つのファイルに2つの話が混ざらない**こと。直した行も、
 * 同じ行を2台で直して片方を選んだときのほかは残ること。
 */
const screen = useRealFilesAndScreen();

/** 全部の組み合わせは数分かかるので、ふだんは絞る。同期の直しのときは NOVELAI_SYNC_MATRIX=1 で全部流す（=similar なら、似た話どうしで） */
const MATRIX = process.env.NOVELAI_SYNC_MATRIX;
const STORIES = ["甲", "乙", "丙", "丁"];
/** 似た話どうしでは、git が別の話を同じ話の改名と取り違える */
const isShared = (line: number): boolean => MATRIX === "similar" && line % 4 !== 3 && line !== 0;
const body = (story: string, edits: Record<number, string> = {}): string =>
  Array.from({ length: 12 }, (_, line) => edits[line] ?? (isShared(line) ? `どの話にもある${line + 1}行目。` : `${story}の話の${line + 1}行目。`)).join("\n") + "\n";
/** 並べた順に、第1話からの名前を付ける */
type Side = { folder: "same" | "renamed"; order: string[]; edits?: Record<string, Record<number, string>> };

const SCENARIOS: Array<[string, { here: Side; there: Side }]> = [
  ["手元はフォルダーの名前、もう1台は番号ずらし", {
    here: { folder: "renamed", order: STORIES },
    there: { folder: "same", order: ["新も", ...STORIES] },
  }],
  ["もう1台がフォルダーの名前、手元は番号ずらし", {
    here: { folder: "same", order: ["新手", ...STORIES] },
    there: { folder: "renamed", order: STORIES },
  }],
  ["両方がフォルダーの名前、もう1台は番号ずらしも", {
    here: { folder: "renamed", order: STORIES, edits: { 乙: { 1: "手元の直し乙" } } },
    there: { folder: "renamed", order: ["新も", ...STORIES], edits: { 乙: { 10: "もう1台の直し乙" } } },
  }],
  ["両方がフォルダーの名前と、違う所への差し込み", {
    here: { folder: "renamed", order: ["新手", ...STORIES], edits: { 丙: { 1: "手元の直し丙" } } },
    there: { folder: "renamed", order: ["甲", "乙", "新も", "丙", "丁"], edits: { 丙: { 10: "もう1台の直し丙" } } },
  }],
  ["両方がフォルダーの名前、手元は2話の入れ替え、同じ行も直す", {
    here: { folder: "renamed", order: ["乙", "甲", "丙", "丁"], edits: { 丁: { 5: "手元の丁" }, 甲: { 5: "手元の甲" } } },
    there: { folder: "renamed", order: STORIES, edits: { 丁: { 5: "もう1台の丁" }, 甲: { 5: "もう1台の甲" } } },
  }],
];
/** 答え方。`folder` はフォルダーの名前を訊かれたとき（出ない形もある）、`stories` は話を訊かれるたびに順に使う */
const ANSWERS: Array<{ how: string; folder: string; stories: string[] }> = [
  { how: "全部左", folder: "左の", stories: ["左の"] },
  { how: "全部右", folder: "右の", stories: ["右の"] },
  { how: "左にそろえ、話は右と左を交互", folder: "左の", stories: ["右の", "左の"] },
  { how: "右にそろえ、話は左と右を交互", folder: "右の", stories: ["左の", "右の"] },
  { how: "1件ずつ、左と右を交互", folder: "1件ずつ選ぶ", stories: ["左の", "右の"] },
  { how: "左にそろえ、話は両方とも残す", folder: "左の", stories: ["両方とも残す"] },
];

describe.each(PLACE_SHAPES)("番号ずらしとフォルダーの名前の変更が重なったとき（%s・本物の git）", { timeout: 120_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  const before = shape === "書庫" ? "作品B" : "本文";
  const inner = shape === "書庫" ? "本文/" : "";
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    screen.answers.push("同期する（1件ずつ選ぶ）", "同期する", "1件ずつ選ぶ", "次へ");
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 120_000);

  const write = (machine: Machine, folder: string, side: Pick<Side, "order" | "edits">): void => {
    const at = nodePath.join(machine.root, folder, inner);
    for (const name of fs.readdirSync(at)) if (/^第\d+話\.txt$/.test(name)) fs.rmSync(nodePath.join(at, name));
    side.order.forEach((story, index) =>
      fs.writeFileSync(nodePath.join(at, `第${index + 1}話.txt`), body(story, side.edits?.[story]))
    );
  };
  const change = (machine: Machine, side: Side, suffix: string): string => {
    const folder = side.folder === "renamed" ? `${before}_${suffix}` : before;
    if (folder !== before) machine.git("mv", before, folder);
    write(machine, folder, side);
    machine.git("add", "-A");
    machine.git("commit", "-qm", `${suffix}の変更`);
    return folder;
  };

  const scenarios = MATRIX ? SCENARIOS : SCENARIOS.slice(2);
  const answers = MATRIX ? ANSWERS : ANSWERS.filter(({ how }) => how.includes("交互") && !how.startsWith("1件"));
  test.each(scenarios.flatMap(([name, sides]) => answers.map((answer) => ({ name, sides, ...answer }))))(
    "$name（$how）",
    async ({ sides, folder: folderAnswer, stories }) => {
      write(two.there, before, { order: STORIES });
      two.there.git("add", "-A");
      two.there.git("commit", "-qm", "4話");
      two.there.git("push", "-q", "origin", "HEAD:main");
      two.here.git("pull", "-q", "--ff-only");
      change(two.there, sides.there, "もう1台");
      two.there.git("push", "-q", "origin", "HEAD:main");
      two.here.git("fetch", "-q");
      const folder = change(two.here, sides.here, "手元");
      if (shape === "書庫") two.works[1] = { ...two.works[1], folderPath: nodePath.join(two.here.root, folder) };
      let asked = 0;
      const picker = window.showQuickPick;
      window.showQuickPick = async (items: unknown, options?: unknown) => {
        const { title } = (options ?? {}) as { title?: string };
        screen.picks.push(title?.startsWith("フォルダー「") ? folderAnswer : stories[asked++ % stories.length]);
        return picker(items, options);
      };

      await syncAllWorks({
        registry: { list: () => two.works } as unknown as WorkRegistry,
        monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
        run: runGit,
      });

      const files = two.here
        .git("-c", "core.quotePath=false", "ls-files")
        .split("\n")
        .filter((file) => file.endsWith(".txt") && file.startsWith(before))
        .map((file) => ({ file, text: fs.readFileSync(nodePath.join(two.here.root, file), "utf8") }));
      const told = `\n${files.map(({ file, text }) => `${file}：${text.split("\n")[0]}`).join("\n")}\n--\n${screen.text()}`;
      expect(two.here.git("status", "--porcelain").trim(), told).toBe("");
      expect(two.here.git("rev-parse", "HEAD"), told).toBe(two.here.git("rev-parse", "@{u}"));

      const all = [...new Set([...sides.here.order, ...sides.there.order])];
      for (const { file, text } of files) {
        expect(text, file).not.toMatch(/^(<{7,}|>{7,})/m);
        expect(all.filter((story) => text.includes(`${story}の話の`)), `${file} に話が混ざった${told}`).toHaveLength(1);
      }
      for (const story of all) {
        expect(files.filter(({ text }) => text.includes(`${story}の話の12行目`)).length, `「${story}」が無い${told}`).toBeGreaterThan(0);
      }
      // 同じ行を2台で直した所のほかは、直した行がどれも残る
      const whole = files.map(({ text }) => text).join("");
      for (const [mine, other] of [[sides.here, sides.there], [sides.there, sides.here]]) {
        for (const [story, lines] of Object.entries(mine.edits ?? {})) {
          for (const [line, text] of Object.entries(lines)) {
            const rival = other.edits?.[story]?.[Number(line)];
            if (rival === undefined) expect(whole, `「${text}」が無い${told}`).toContain(text);
            else expect(whole.includes(text) || whole.includes(rival), `「${text}」も「${rival}」も無い${told}`).toBe(true);
          }
        }
      }
    }
  );
});
