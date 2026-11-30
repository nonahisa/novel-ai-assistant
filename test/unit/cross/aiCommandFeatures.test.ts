import { describe, expect, test } from "vitest";
import { AI_COMMAND_FEATURES } from "../../../src/core/aiReachability";
import { ASSIGNED_FEATURE } from "../../../src/features/proofreadingSuite";

/*
  灰色の判定の対応表（`core/aiReachability.ts`）は、まとめ実行の段の割り当て
  （`features/proofreadingSuite.ts`）と同じ集まりでなければならない。core からは
  features を引けないので表を2つ持っている。**片方だけ段を足すと、届く段が
  あるのに灰色になる（か、その逆）**ので、ここで食い違いを止める（設計書6.120）。
*/
describe("まとめ実行の段と、灰色の対応表", () => {
  test("校正のまとめ実行の機能の集まりが一致する", () => {
    const suite = new Set(Object.values(ASSIGNED_FEATURE));
    expect(new Set(AI_COMMAND_FEATURES["novelai.runProofreadingSuite"])).toEqual(suite);
  });

  test("支援機能全工程実行は、校正の段をすべて含み、抽出も含む", () => {
    const finish = new Set(AI_COMMAND_FEATURES["novelai.finishNewWork"]);
    for (const feature of Object.values(ASSIGNED_FEATURE)) {
      expect(finish.has(feature), feature).toBe(true);
    }
    expect(finish.has("extract")).toBe(true);
  });
});
