import { describe, expect, test } from "vitest";
import { ghRequirementState } from "../../../src/features/setupWizard";

/** 初期設定の gh の行（設計書5.5.11.2）。VS Code でつないでいれば gh のログインを促さない */
describe("ghRequirementState", () => {
  test("gh が入っていてログインがまだでも、VS Code のサインインがあれば促さない", () => {
    const state = ghRequirementState("needsLogin", true);
    expect(state.present).toBe(true);
    expect(state.needsLogin).toBeUndefined();
    expect(state.note).toContain("VS Code のアカウント");
  });

  test("サインインが無ければ、これまでどおり「ログインがまだ」", () => {
    expect(ghRequirementState("needsLogin", false)).toEqual({ id: "gh", present: false, needsLogin: true });
  });

  test("入っていない・ログイン済みは、サインインの有無で変わらない", () => {
    expect(ghRequirementState("missing", true)).toEqual({ id: "gh", present: false, needsLogin: false });
    expect(ghRequirementState("ready", false)).toEqual({ id: "gh", present: true, needsLogin: false });
  });
});
