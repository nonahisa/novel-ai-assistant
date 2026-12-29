import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * メニューから押した操作は、選んだ作品で動き、訊かない（設計書6.124.5）。
 *
 * メニューの上に作品名が出ているので、名指しと同じに扱う。訊くのは、選んだ作品が無いときだけ。
 *
 * 決め方の表は `workTargetOrder.test.ts`、印を渡す側は `core/mainMenuEntrances.test.ts` が見る。
 * ここでは **`activate` の中の繋ぎ**をソースの形で確かめる（`activate` は単体で動かせない）。
 */
const source = readFileSync(
  resolve(__dirname, "../../../src/extension.ts"),
  "utf8"
);

describe("メニューから押したら、選んだ作品で動かす繋ぎ", () => {
  test("コマンド登録の包みが、印を押した時点の選んだ作品に替える", () => {
    expect(source).toMatch(
      /const fromDetailMenu = isDetailMenuArgs\(args\[0\]\);\s*if \(fromDetailMenu\) \{\s*args = \[selectedWorkRefFor\(command\), \.\.\.args\.slice\(1\)\];/
    );
  });

  test("選ばせる印を立てるのは、渡す作品が無かったときだけ", () => {
    expect(source).toMatch(
      /fromDetailMenu && args\[0\] === undefined \? \{\} : undefined/
    );
  });

  test("作品を決める所と種類の関門は、同じ決め方（decideWorkTarget）を通る", () => {
    for (const name of ["async function resolveWorkUnrouted(", "function workOfCommandArgs("]) {
      const start = source.indexOf(name);
      expect(start, name).toBeGreaterThan(-1);
      const body = source.slice(start, source.indexOf("\n}\n", start));
      expect(body).toContain("decideWorkTarget({");
      expect(body).toContain("detailMenuAsk !== undefined");
    }
  });

  test("前提の関門は、自分で作品を決めずに resolveWork へ任せる", () => {
    const start = source.indexOf("const guardPrerequisites = async (");
    const body = source.slice(start, source.indexOf("\n  };\n", start));
    expect(body).toContain("given?.work ?? (await resolveWork(undefined, registry))");
    expect(body).not.toContain("activeTextEditor");
  });
});
