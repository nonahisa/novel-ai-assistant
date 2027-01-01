import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { workspace } from "../support/vscodeStub";
import { heldByOtherApp, realDiskFs, type RealDiskHooks } from "../support/realDiskFs";
import type { WorkEntry } from "../../../src/models/types";
import { rewriteMarkdownFile, writePlotSections } from "../../../src/core/plotFile";
import { applyChatEdit, readChatEditTarget } from "../../../src/features/applyChatEdit";
import { removeTempFolderAsync } from "../support/tempFolder";

/**
 * plot.md・synopsis.md は作者の文書。**在るかどうかの確かめが1回失敗しただけで、
 * ひな形だけに作り直さない**こと（本物のディスク。設計書5.4、共通設計書2.8）。
 *
 * 在るのに「無い」と読むと、書きたい1つの節だけを持つ新しい文書を作り、作者の文を置き換えていた。
 */

const PLOT = "# 鉛の海\n\n## ログライン\n\n## テーマ\n作者が書いた、裏方の仕事の話\n";
const SYNOPSIS = "# 鉛の海\n\n## 作品紹介文\n\n作者が書いた紹介文。\n";

let folder = "";
let plotFile = "";
let synopsisFile = "";
let work: WorkEntry;
let hooks: RealDiskHooks;
const originalFs = workspace.fs;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "plotRead_"));
  plotFile = join(folder, "設定", "plot.md");
  synopsisFile = join(folder, "設定", "synopsis.md");
  await mkdir(join(folder, "設定"), { recursive: true });
  work = { id: "w1", title: "鉛の海", folderPath: folder, registeredAt: "2026-12-24T00:00:00.000Z" };
  hooks = {};
  workspace.fs = realDiskFs(hooks);
  workspace.textDocuments.length = 0;
});

afterEach(async () => {
  workspace.fs = originalFs;
  await removeTempFolderAsync(folder);
});

/** その名前のファイルを触る口を、指定の回数だけ断らせる */
function hold(name: string, times: number, which: "stat" | "readFile" | "both" = "both"): void {
  let left = times;
  const refuse = (file: string): void => {
    if (basename(file) === name && left > 0) {
      left -= 1;
      throw heldByOtherApp(file);
    }
  };
  if (which !== "readFile") hooks.stat = refuse;
  if (which !== "stat") hooks.readFile = refuse;
}

describe("plot.md の節を書く口", () => {
  test("在るかの確かめが1回失敗しても、作者の書いた節を残して、足す節だけを書く", async () => {
    await writeFile(plotFile, PLOT);
    hold("plot.md", 1);

    await writePlotSections(work, { logline: "新人が地下の配線を守る" });

    const after = await readFile(plotFile, "utf8");
    expect(after).toContain("作者が書いた、裏方の仕事の話");
    expect(after).toContain("新人が地下の配線を守る");
  });

  test("読めないままなら、書かずに止めて、元のままだと言う", async () => {
    await writeFile(plotFile, PLOT);
    hold("plot.md", Infinity);

    await expect(writePlotSections(work, { logline: "新しい案" })).rejects.toThrow(
      /プロット（plot\.md）を読み込めないため、保存を中止しました（元のままです）/
    );
    expect(await readFile(plotFile, "utf8")).toBe(PLOT);
  });

  test("無ければ、今までどおり作る", async () => {
    await writePlotSections(work, { format: "長編" });
    expect(await readFile(plotFile, "utf8")).toContain("長編");
    expect((await readdir(join(folder, "設定"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe("synopsis.md を書く口", () => {
  test("在るかの確かめが1回失敗しても、作者の文を消さない", async () => {
    await writeFile(synopsisFile, SYNOPSIS);
    hold("synopsis.md", 1);

    await rewriteMarkdownFile(synopsisFile, (current) => `${current}\n足した行\n`, "作品紹介文（synopsis.md）");

    expect(await readFile(synopsisFile, "utf8")).toBe(`${SYNOPSIS}\n足した行\n`);
  });

  test("読めないままなら書かずに止める", async () => {
    await writeFile(synopsisFile, SYNOPSIS);
    hold("synopsis.md", Infinity);

    await expect(
      rewriteMarkdownFile(synopsisFile, () => "ひな形だけ", "作品紹介文（synopsis.md）")
    ).rejects.toThrow(/作品紹介文（synopsis\.md）を読み込めないため/);
    expect(await readFile(synopsisFile, "utf8")).toBe(SYNOPSIS);
  });
});

/*
  相談の書き込みは、書く前の中身を控えて［元に戻す］に使う。読めないのを「空」と控えると、
  ［元に戻す］が作者の節を空にする（空への書き戻しは許してある）。
*/
describe("相談の書き込みの、書く前の控え", () => {
  test("読めなければ空として控えず、投げる", async () => {
    await writeFile(plotFile, PLOT);
    hold("plot.md", Infinity);

    await expect(readChatEditTarget(work, { kind: "plot", section: "theme" })).rejects.toThrow(
      /読み込めないため/
    );
  });

  test("一瞬だけ読めなくても、控えは作者の書いた中身", async () => {
    await writeFile(plotFile, PLOT);
    hold("plot.md", 1);

    const before = await readChatEditTarget(work, { kind: "plot", section: "theme" });
    await applyChatEdit(work, { target: { kind: "plot", section: "theme" }, content: "別の案", label: "" });
    await applyChatEdit(work, { target: { kind: "plot", section: "theme" }, content: before, label: "" });

    expect(await readFile(plotFile, "utf8")).toContain("作者が書いた、裏方の仕事の話");
  });

  test("まだ無いファイルは、空として控える", async () => {
    await expect(readChatEditTarget(work, { kind: "blurb" })).resolves.toBe("");
  });
});
