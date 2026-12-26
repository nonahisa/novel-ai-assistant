import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { runGit, type GitCommandRunner } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, resolveWorkConflicts, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import {
  EPISODE,
  OTHER_EPISODE,
  PLACE_SHAPES,
  episode,
  twoMachinesTemplate,
  useRealFilesAndScreen,
  type TwoMachines,
} from "../support/twoMachines";

// ログは書かない（作品の `.aiwriter/logs/` に書くと、git の状態が試験の見たい形からずれる）
vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * ［保存・同期］の途中でパソコンが眠ったとき（設計書5.5.18）。
 *
 * git の時間切れは、眠っていた間も数える。起きた瞬間に、そのとき動いていた git が1つ切られ、
 * 呼び手には -1 が返る。切られた git が仕事を終えていたか（`done`）、始める前だったか（`notYet`）は、
 * 眠った間合いで変わる。**どの命令で切れても、2台の文が残り、押し直せば終わること**を、本物の git で確かめる。
 *
 * ふだんは、いちばん長い道（同じ行を直した書庫）の、合わせる・記録する・送る命令だけを切る。
 * `SLEEP_ALL=1` で全部の形・全部の命令を切る（約25分。2026-12-26 に約500通りで、消えた文は0）。
 */
const ALL = process.env["SLEEP_ALL"] === "1";
type Cut = "done" | "notYet";

const screen = useRealFilesAndScreen();
const MARKERS = /^\+?(<<<<<<<|=======|>>>>>>>)( |$)/m;
const HERE = "手元で直した行";
const THERE = "もう1台が直した行";

/** 設定（`-c x=y`）を飛ばした、命令の名前 */
const verbOf = (args: readonly string[]): string => {
  let at = 0;
  while (args[at] === "-c") at += 2;
  return args[at] ?? "";
};
/** 置き場を変える命令（終わってから切れたのと、始める前に切れたのとで、残る形が違う） */
const WRITES = new Set(["add", "branch", "checkout", "commit", "fetch", "merge", "push", "rm", "stash", "update-index"]);

const KEY_WRITES = new Set(["commit", "merge", "push"]);

const SCENES: ReadonlyArray<{ name: string; there: Record<string, string>; here: Record<string, string>; pick?: string }> = [
  { name: "別の話どうし", there: { [EPISODE]: episode(THERE) }, here: { [OTHER_EPISODE]: `${HERE}\n` } },
  { name: "同じ話の離れた行", there: { [EPISODE]: episode(THERE) }, here: { [EPISODE]: episode("二行目", HERE) } },
  { name: "同じ行", there: { [EPISODE]: episode(THERE) }, here: { [EPISODE]: episode(HERE) }, pick: "左の文を残す" },
];

describe.each(ALL ? PLACE_SHAPES : (["書庫"] as const))("［保存・同期］の途中で眠ったとき（%s・本物の git）", (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  let provider: ConflictContentProvider;

  const start = (scene: (typeof SCENES)[number]): void => {
    screen.reset();
    screen.answers.push("同期する", "次へ");
    if (scene.pick) screen.picks.push(scene.pick);
    provider = new ConflictContentProvider();
    useConflictProvider(provider);
    two = template.copy();
    two.sendFromThere(scene.there);
    for (const [file, body] of Object.entries(scene.here)) two.here.write(file, body);
  };
  const sync = (run: GitCommandRunner): Promise<void> =>
    syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run,
    });
  /** その文が、いまの原稿か履歴か控えのどこに在るか */
  const whereIs = (text: string): string[] => {
    const found: string[] = [];
    for (const file of [EPISODE, OTHER_EPISODE]) if (two.here.exists(file) && two.here.read(file).includes(text)) found.push(file);
    if (two.here.git("log", "--all", "-p", "--format=%h").includes(text)) found.push("履歴");
    return found;
  };
  const markersAnywhere = (): boolean =>
    MARKERS.test(two.here.git("log", "--all", "-p", "--format=%h")) ||
    MARKERS.test(two.remoteText(EPISODE));

  beforeEach(() => screen.reset());

  test.each(ALL ? SCENES : SCENES.slice(-1))("$name：どの git が切れても、文が残り、押し直せば2台の文がそろう", async (scene) => {
    start(scene);
    const calls: string[][] = [];
    await sync(async (args, ...rest) => (calls.push(args), runGit(args, ...rest)));
    const settled = { episode: two.remoteText(EPISODE), other: two.remoteText(OTHER_EPISODE) };

    const troubles: string[] = [];
    let chosen = 0;
    for (const [index, args] of calls.entries()) {
      const verb = verbOf(args);
      if (!ALL && !KEY_WRITES.has(verb)) continue;
      for (const cut of (WRITES.has(verb) ? ["done", "notYet"] : ["notYet"]) as Cut[]) {
        start(scene);
        const where = `${index + 1}番目 git ${args.filter((one) => one !== "-c").slice(0, 5).join(" ")}（${cut}）`;
        let count = 0;
        await sync(async (given, ...rest) => {
          if (count++ !== index) return runGit(given, ...rest);
          if (cut === "done") await runGit(given, ...rest);
          return { code: -1, stdout: "", stderr: "" };
        }).catch((error: unknown) => troubles.push(`${where}：例外 ${String(error)}`));

        if (whereIs(HERE).length === 0) troubles.push(`${where}：手元の文がどこにも無い`);
        if (!two.here.git("log", "--all", "-p", "--format=%h").includes(THERE)) troubles.push(`${where}：もう1台の文が無い`);
        if (markersAnywhere()) troubles.push(`${where}：競合の印を記録した`);
        const said = screen.shown.at(-1) ?? "";

        // 起きて押し直す
        screen.reset();
        screen.answers.push("同期する", "次へ");
        if (scene.pick) screen.picks.push(scene.pick);
        await sync(runGit).catch((error: unknown) => troubles.push(`${where}：押し直しの例外 ${String(error)}`));
        // 合わせ終わった所で切れると、2台の文が並んだまま止まる。知らせの［残す文を選ぶ］から決めて、もう一度押す
        if (screen.buttons.includes("残す文を選ぶ") && two.here.git("ls-files", "-u").trim() !== "") {
          chosen++;
          // 話を選び、残す文を選ぶ
          screen.picks.splice(0, screen.picks.length, "第1話", scene.pick);
          await resolveWorkConflicts(two.works[0], { provider });
          screen.answers.push("同期する", "次へ");
          await sync(runGit);
        }
        if (markersAnywhere()) troubles.push(`${where}：押し直しで競合の印を記録した`);
        const now = { episode: two.remoteText(EPISODE), other: two.remoteText(OTHER_EPISODE) };
        if (now.episode !== settled.episode || now.other !== settled.other) {
          troubles.push(
            `${where}：押し直しても終わらない／文が違う\n    1回目の知らせ：${said.replace(/\n/g, " ")}\n    2回目の知らせ：${screen.text().replace(/\n/g, " ")}\n    GitHub：${JSON.stringify(now)}\n    手元：${JSON.stringify(two.here.read(EPISODE))}`
          );
        }
        if (two.here.git("ls-files", "-u").trim() !== "") troubles.push(`${where}：食い違ったまま残っている`);
        fs.rmSync(nodePath.dirname(two.here.root), { recursive: true, force: true, maxRetries: 5 });
      }
    }
    // 切る命令が1つも無ければ、何も確かめていない
    expect(calls.map(verbOf)).toEqual(expect.arrayContaining([...KEY_WRITES]));
    expect(troubles).toEqual([]);
    if (scene.pick) expect(chosen, "合わせ終わった所で切れた形").toBe(1);
  }, ALL ? 1_800_000 : 300_000);
});
