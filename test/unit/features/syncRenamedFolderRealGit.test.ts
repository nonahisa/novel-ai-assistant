import { beforeEach, describe, expect, test, vi } from "vitest";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { runGit } from "../../../src/core/git";
import type { WorkRegistry } from "../../../src/core/workRegistry";
import { ConflictContentProvider, useConflictProvider } from "../../../src/features/resolveConflicts";
import { syncAllWorks } from "../../../src/features/syncAllWorks";
import type { GitSyncMonitorLike } from "../../../src/features/gitSyncStub";
import { PLACE_SHAPES, twoMachinesTemplate, useRealFilesAndScreen, type Machine, type TwoMachines } from "../support/twoMachines";

vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one])
  );
});

/**
 * フォルダーごと、2台で別々の名前に変えたとき（設計書5.5.18 ①）。
 *
 * git は、中の物を1つずつ「別々の名前に変えた」と渡し、同じ行が違えば2台の中身を印つきで両方入れる。
 * 自動で書かれる物は訊かずに片側を置くので、印の入った中身がそのまま置かれ、検査で毎回止まっていた。
 */
const screen = useRealFilesAndScreen();

describe.each(PLACE_SHAPES)("フォルダーを2台で別々の名前に変え、自動で書かれる物も両方で変わっているとき（%s・本物の git）", { timeout: 120_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;

  beforeEach(() => {
    screen.reset();
    // 作品が置き場のときの衝突は「設定_手元」の1件だけ（前の名前の「設定」は数えない）なので、本文と同じに1件ずつ訊く
    screen.answers.push(shape === "書庫" ? "同期する（1件ずつ選ぶ）" : "同期する", "次へ");
    screen.picks.push(...Array.from({ length: 12 }, () => "左の"));
    useConflictProvider(new ConflictContentProvider());
    two = template.copy();
  }, 120_000);

  // 作品のフォルダーごと名前を変えられるのは書庫だけ。作品が置き場のときは、中の設定フォルダーで見る
  const [folder, hereFolder, thereFolder, file] =
    shape === "書庫"
      ? ["作品B", "作品B_手元", "作品B_もう1台", ".aiwriter/stats/desk.json"]
      : ["設定", "設定_手元", "設定_もう1台", "characters.md"];
  const body = (middle: string): string => `${["一", "二", "三", "四"].join("\n")}\n${middle}\n${["六", "七", "八", "九"].join("\n")}\n`;
  const at = (machine: Machine, name: string): string => nodePath.join(machine.root, name, file);
  const renameFolder = (machine: Machine, to: string, middle: string): void => {
    machine.git("mv", folder, to);
    fs.writeFileSync(at(machine, to), body(middle));
    machine.git("add", "-A");
    machine.git("commit", "-qm", `${to} に変えた`);
  };

  test("選び終われば送られる。印は残らず、それぞれの側で書いた中身が残る", async () => {
    fs.mkdirSync(nodePath.dirname(at(two.there, folder)), { recursive: true });
    fs.writeFileSync(at(two.there, folder), body("もと"));
    two.there.git("add", "-A");
    two.there.git("commit", "-qm", "はじめ");
    two.there.git("push", "-q", "origin", "HEAD:main");
    two.here.git("pull", "-q", "--ff-only");
    renameFolder(two.there, thereFolder, "もう1台");
    two.there.git("push", "-q", "origin", "HEAD:main");
    two.here.git("fetch", "-q");
    renameFolder(two.here, hereFolder, "手元");
    if (shape === "書庫") two.works[1] = { ...two.works[1], folderPath: nodePath.join(two.here.root, hereFolder) };

    await syncAllWorks({
      registry: { list: () => two.works } as unknown as WorkRegistry,
      monitor: { refreshAll: async () => undefined } as unknown as GitSyncMonitorLike,
      run: runGit,
    });

    expect(screen.text()).not.toContain("検査に通らなかった");
    expect(screen.text()).toContain("を済ませました。");
    expect(two.here.git("status", "--porcelain").trim()).toBe("");
    expect(two.here.git("rev-parse", "HEAD"), screen.text()).toBe(two.here.git("rev-parse", "@{u}"));
    expect(fs.readFileSync(at(two.here, hereFolder), "utf8")).toBe(body("手元"));
    // もう1台の分も消さない（字数の記録は作り直せない）
    expect(fs.readFileSync(at(two.here, thereFolder), "utf8")).toBe(body("もう1台"));
    expect(two.here.git("log", "--all", "-p", "--format=%h")).not.toMatch(/^\+(<{7,}|>{7,})/m);
  });
});
