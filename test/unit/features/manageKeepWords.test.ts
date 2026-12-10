import * as path from "path";
import { beforeEach, describe, expect, test } from "vitest";
import { manageKeepWords } from "../../../src/features/manageKeepWords";
import { KeepWordStore } from "../../../src/core/keepWordStore";
import { AllowedFactContradictionStore } from "../../../src/core/allowedFactContradictionStore";
import type { WorkEntry } from "../../../src/models/types";
import { memoryFs } from "../support/memoryDisk";
import { Uri, window, workspace } from "../support/vscodeStub";
import { absPath } from "../support/osPath";

/**
 * 「指摘対象外管理」の窓に、事実の照合で［これは意図的］とした食い違いも並べて
 * 外せるようにする（設計書6.88.8）。
 */

const work: WorkEntry = {
  id: "w-manage",
  title: "坂の局",
  folderPath: absPath("novels", "manage"),
  registeredAt: "2026-12-10T00:00:00.000Z",
};
const ALLOWED = Uri.file(
  path.join(work.folderPath, "設定", "allowed_fact_contradictions.json")
).fsPath;

const disk = new Map<string, Uint8Array>();
/** 窓が出るたびに、頭から1つずつ選ぶ見出し（尽きたら閉じる） */
let picks: string[] = [];
let shown: Array<{ title: string; labels: string[]; descriptions: string[] }> = [];
let errors: string[] = [];
let confirmWith: string | undefined;

beforeEach(async () => {
  disk.clear();
  workspace.fs = memoryFs(disk) as typeof workspace.fs;
  picks = [];
  shown = [];
  errors = [];
  confirmWith = "外す";
  window.showQuickPick = (async (
    items: Array<{ label: string; description?: string }>,
    options: { title: string }
  ) => {
    shown.push({
      title: options.title,
      labels: items.map((item) => item.label),
      descriptions: items.map((item) => item.description ?? ""),
    });
    const want = picks.shift();
    return want === undefined ? undefined : items.find((item) => item.label.includes(want));
  }) as never;
  window.showWarningMessage = (async () => confirmWith) as never;
  window.showErrorMessage = (async (message: string) => {
    errors.push(message);
    return undefined;
  }) as never;
  await new KeepWordStore(work).add("はよ");
});

const register = () =>
  new AllowedFactContradictionStore(work).record({
    key: "aaa",
    scope: "scene",
    type: "状態",
    subject: "春人",
    predicate: "怪我",
    before: "左の足首",
    after: "右足のギプス",
    beforeChapter: 2,
    afterChapter: 4,
    decidedAt: "2026-12-10T00:00:00.000Z",
  });
const allowed = async () => (await new AllowedFactContradictionStore(work).load()).entries;

describe("指摘対象外管理の、意図的とした食い違い", () => {
  test("1件も無ければ、これまでと同じ窓のまま", async () => {
    await manageKeepWords(work);
    expect(shown[0].title).toBe("坂の局：指摘対象外の語（1件）");
    expect(shown[0].labels.join("\n")).not.toContain("意図的");
  });

  test("登録があれば語の下に並び、選んで外せる（語は減らない）", async () => {
    await register();
    picks = ["春人の怪我"];
    await manageKeepWords(work);

    expect(shown[0].title).toContain("意図的とした食い違い（1件）");
    expect(shown[0].labels.join("\n")).toContain("はよ");
    // 登録の効く範囲も、登録したときの知らせと同じ分け方で見える
    expect(shown[0].descriptions).toContain("この場面だけ・2026-12-10 に登録");
    expect(await allowed()).toEqual([]);
    // 外したあとの窓（2回目）には並ばない
    expect(shown[1].labels.join("\n")).not.toContain("春人");
    expect((await new KeepWordStore(work).load()).words).toHaveLength(1);
  });

  test("確かめの窓で閉じれば外さない", async () => {
    await register();
    confirmWith = undefined;
    picks = ["春人の怪我"];
    await manageKeepWords(work);
    expect(await allowed()).toHaveLength(1);
  });

  test("食い違いの一覧が壊れていても、理由を1回出して語の見直しは続けられる", async () => {
    disk.set(ALLOWED, new TextEncoder().encode("{ 壊れた"));
    confirmWith = "消す";
    picks = ["はよ"];
    await manageKeepWords(work);

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("allowed_fact_contradictions.json");
    expect((await new KeepWordStore(work).load()).words).toEqual([]);
    expect(new TextDecoder().decode(disk.get(ALLOWED))).toBe("{ 壊れた");
  });
});
