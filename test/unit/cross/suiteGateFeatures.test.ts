import { describe, expect, test } from "vitest";
import { PROOFREADING_CHECKS } from "../../../src/core/proofreadingSuite";
import { AI_COMMAND_FEATURES } from "../../../src/core/aiReachability";
import { ASSIGNED_FEATURE } from "../../../src/features/proofreadingSuite";

/*
  校正のまとめ実行の段の範囲（`ASSIGNED_FEATURE`）と、命令の包みの関所が見る機能
  （`AI_COMMAND_FEATURES`）が同じであること（設計書6.120.7）。

  **ずれると、段の入口の関所が範囲の外になり、知らせを出して待つ元の不具合に戻る**
  （1.10.0 の「誤字脱字検知に使う AI の鍵が使えません。」）。落ちるテストが他に無い。
*/
describe("まとめ実行の段と、命令の関所が同じ機能を見る", () => {
  test.each(PROOFREADING_CHECKS.filter((check) => check.usesAI))(
    "$label",
    (check) => {
      expect(AI_COMMAND_FEATURES[check.command]).toEqual([ASSIGNED_FEATURE[check.id]]);
    }
  );
});
