import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { libraryHomeFromNode } from "../../../src/features/newWorkHome";

/**
 * 作品一覧の書庫の行の右クリック［新規作品］（設計書6.97.9）。
 *
 * **押した書庫に作る。** 置き場は訊かず、名前と種類の窓だけを出す。行が渡らなかったとき
 * （描き直しの隙間）は、［新規作品を作成］と同じ道で置き場から決める。
 */

describe("libraryHomeFromNode", () => {
  test("書庫の行なら、その書庫を置き場にし、題に書庫の名前を添える", () => {
    const node = { type: "library", library: { folderPath: "C:/作品/小説", name: "小説", works: [] }, works: [] };
    expect(libraryHomeFromNode(node)).toEqual({ folderPath: "C:/作品/小説", note: "「小説」に作ります" });
  });

  test("書庫の行でなければ undefined（置き場を訊く道へ戻る）", () => {
    expect(libraryHomeFromNode(undefined)).toBeUndefined();
    expect(libraryHomeFromNode(null)).toBeUndefined();
    expect(libraryHomeFromNode({ type: "work", work: { folderPath: "C:/作品/小説/雨の駅" } })).toBeUndefined();
    expect(libraryHomeFromNode({ type: "library", library: { folderPath: "" } })).toBeUndefined();
    expect(libraryHomeFromNode({ type: "library" })).toBeUndefined();
  });
});

describe("配線", () => {
  const extension = readFileSync("src/extension.ts", "utf8");
  const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
    contributes: { menus: Record<string, Array<{ command: string; when?: string }>> };
  };

  test("書庫の行の右クリックに出て、コマンドパレットには出ない", () => {
    const menu = manifest.contributes.menus["view/item/context"].find(
      (entry) => entry.command === "novelai.createWorkInLibrary"
    );
    expect(menu?.when).toBe("view == novelai.works && viewItem =~ /^library$/");
    const palette = manifest.contributes.menus.commandPalette.find(
      (entry) => entry.command === "novelai.createWorkInLibrary"
    );
    expect(palette?.when).toBe("false");
  });

  test("押した行から置き場を決めて、新規作品の道へ渡す", () => {
    const at = extension.indexOf('registerCommand("novelai.createWorkInLibrary"');
    expect(at).toBeGreaterThan(-1);
    const body = extension.slice(at, at + 400);
    expect(body).toContain("createNewWork(undefined, { step: \"create\" }, libraryHomeFromNode(node))");
  });

  test("置き場が決まっていれば、置き場を訊かない", () => {
    const at = extension.indexOf("async function createNewWork(");
    const body = extension.slice(at, at + 2500);
    expect(body).toMatch(/let home = fixedHome;\s*if \(!home\) \{[\s\S]*?resolveNewWorkHome\(/);
  });
});
