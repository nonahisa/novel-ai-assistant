import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

/**
 * 目立たせないボタン（`action secondary`）に、目立つボタンの「重ねたときの背景」が掛からない（2027-01-02）。
 *
 * `button.action:hover` は `button.secondary` より強いので、背景だけが青に替わり、字は secondary の色のまま
 * 残って、明るい配色では読めなかった。同じ強さ以上の `button.action.secondary:hover` を置いて打ち消す。
 */
const VIEWS = path.resolve(__dirname, "../../../src/views");

test("目立つボタンに重ねたときの色を決めている画面は、目立たせないボタンの分も決めている", () => {
  const missing: string[] = [];
  for (const name of readdirSync(VIEWS).filter((one) => one.endsWith(".ts"))) {
    const source = readFileSync(path.join(VIEWS, name), "utf8");
    if (!/button\.action:hover/u.test(source) || !/\baction secondary\b/u.test(source)) continue;
    if (!/button\.action\.secondary:hover[^{]*\{[^}]*secondaryHoverBackground/u.test(source)) missing.push(name);
  }
  expect(missing).toEqual([]);
});
