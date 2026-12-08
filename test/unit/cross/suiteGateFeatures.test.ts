import { describe, expect, test } from "vitest";
import { PROOFREADING_CHECKS } from "../../../src/core/proofreadingSuite";
import { AI_COMMAND_FEATURES } from "../../../src/core/aiReachability";
import { ASSIGNED_FEATURE } from "../../../src/features/proofreadingSuite";
import { FINISH_STEPS } from "../../../src/core/finishNewWork";
import { FINISH_ASSIGNED_FEATURE } from "../../../src/features/finishNewWork";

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

/*
  支援機能全工程実行も同じ（1.14.1）。資料・あらすじ・紹介文・章立ての段は校正の表に
  無いので、全工程実行の表（`FINISH_ASSIGNED_FEATURE`）で見る。表に無い段は始める
  前の確かめも段の範囲も空になり、関所の知らせが出たまま「走り切った」扱いに戻る
*/
describe("全工程実行の段と、命令の関所が同じ機能を見る", () => {
  test.each(FINISH_STEPS.filter((step) => step.usesAI))("$label", (step) => {
    expect(FINISH_ASSIGNED_FEATURE[step.id]).toBeDefined();
    expect(AI_COMMAND_FEATURES[step.command]).toEqual([FINISH_ASSIGNED_FEATURE[step.id]]);
  });
});
