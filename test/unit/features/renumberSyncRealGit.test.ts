import * as fs from "node:fs";
import * as nodePath from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { scanWork } from "../../../src/core/scanner";
import { insertEpisodeBefore } from "../../../src/features/insertEpisode";
import { removeEpisodeAndRenumber } from "../../../src/features/removeEpisode";
import { renumberSyncCheck } from "../../../src/features/renumberSync";
import { window } from "../support/vscodeStub";
import { PLACE_SHAPES, twoMachinesTemplate, useRealFilesAndScreen, type TwoMachines } from "../support/twoMachines";

// ログは書かない（作品の `.aiwriter/logs/` に書くと、git の状態が試験の見たい形からずれる）
vi.mock("../../../src/core/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(actual).map(([name, one]) => [name, typeof one === "function" ? vi.fn() : one]));
});

/**
 * 話数の付け替え（6.67）の前に、もう1台の変更を受け取り終えているかを、**本物の git で**見る。
 * 古い話数の抽出や加筆があとから混ざると、番号からは見分けられない
 */
const screen = useRealFilesAndScreen();

describe.each(PLACE_SHAPES)("話数の付け替えの前の確かめ（%s・本物の git）", { timeout: 300_000 }, (shape) => {
  const template = twoMachinesTemplate(shape);
  let two: TwoMachines;
  const names = (): string[] => fs.readdirSync(nodePath.join(two.here.work, "本文")).sort();
  const NUMBERED = { "本文/第11話.txt": "十一話の文。\n", "本文/第12話.txt": "十二話の文。\n" };

  beforeEach(() => {
    screen.reset();
    window.showInputBox = (async () => "新しい話") as never;
    two = template.copy();
    two.sendFromThere(NUMBERED, "話を足す");
    two.here.git("merge", "-q", "--ff-only", "origin/main");
  }, 300_000);

  const operate = async (kind: "挿入" | "削除", target = "第11話.txt"): Promise<boolean> => {
    const { work } = two;
    const { episodes } = await scanWork(work);
    const episode = episodes.find((one) => one.fileName === target);
    if (!episode) throw new Error("見本の話がありません");
    return (await (kind === "挿入" ? insertEpisodeBefore : removeEpisodeAndRenumber)(work, episode, episodes)).changed;
  };

  test.each(["挿入", "削除"] as const)("%s：GitHub に、まだ受け取っていない変更があれば、始めずに［保存・同期］を案内する", async (kind) => {
    screen.answers.push("付け替える", "削除する");
    two.sendFromThere({ "設定/メモ.md": "第11話に出てくる。\n" }, "もう1台の抽出");
    // 取り寄せていない（この PC は、まだ知らない）形に戻す
    two.here.git("update-ref", "refs/remotes/origin/main", "HEAD");
    const before = names();
    expect(await operate(kind)).toBe(false);
    expect(names()).toEqual(before);
    expect(screen.text()).toContain(`話を${kind}していません`);
    expect(screen.text()).toContain("［保存・同期］を押してから");
  });

  test.each(["挿入", "削除"] as const)("%s：受け取り終えていれば、もう1台の送り忘れを確認の窓で言って、始められる", async (kind) => {
    screen.answers.push("付け替える", "削除する");
    expect(await operate(kind)).toBe(true);
    expect(screen.text()).toContain("まだ［保存・同期］していない変更があれば");
    expect(names().filter((name) => name.includes("第13話")).length).toBe(kind === "挿入" ? 1 : 0);
    expect(names().filter((name) => name.includes("第12話")).length).toBe(kind === "挿入" ? 1 : 0);
  });

  test("GitHub へつながらなければ、確かめられなかったと言って、作者に任せる", async () => {
    two.here.git("remote", "set-url", "origin", nodePath.join(two.here.root, "無い場所"));
    const before = names();
    expect(await operate("挿入")).toBe(false);
    expect(screen.text()).toContain("確かめられませんでした");
    expect(names()).toEqual(before);
  });

  test("もう1台の執筆の統計だけが届いていないなら、止めない", async () => {
    two.sendFromThere({ ".aiwriter/stats/daily.json": "{}\n" }, "統計");
    screen.answers.push("付け替える");
    expect(await operate("挿入")).toBe(true);
  });

  test("末尾の話の削除は、話数がずれないので、受け取りを待たせない", async () => {
    two.sendFromThere({ "設定/メモ.md": "メモ。\n" }, "もう1台の直し");
    screen.answers.push("削除する");
    expect(await operate("削除", "第12話.txt")).toBe(true);
  });
});

test("書庫では、ほかの作品だけの遅れでは止めない", { timeout: 300_000 }, async () => {
  const two = twoMachinesTemplate("書庫").copy();
  screen.reset();
  fs.writeFileSync(nodePath.join(two.there.root, "作品A", "メモ.md"), "作品Aだけの変更。\n");
  two.sendFromThere({}, "作品Aの直し");
  expect((await renumberSyncCheck(two.work, "話を挿入していません")).stop).toBeUndefined();
  expect((await renumberSyncCheck(two.works[0], "話を挿入していません")).stop).toContain("［保存・同期］");
});
