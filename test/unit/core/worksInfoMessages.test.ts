import { expect, test } from "vitest";
import { parseWorksInfoMessage } from "../../../src/core/worksInfoMessages";

test("形の合うものだけを通す", () => {
  const save = { type: "saveSite", workId: "w", site: "neopage", patch: { genre: { from: "", to: "SF" } } };
  expect(parseWorksInfoMessage(save)).toEqual(save);
  expect(parseWorksInfoMessage({ type: "saveCompletion", workId: "w", from: null, to: "ongoing" })).toEqual({ type: "saveCompletion", workId: "w", from: null, to: "ongoing" });
  expect(parseWorksInfoMessage({ type: "confirmLeave", to: "" })).toEqual({ type: "confirmLeave", to: "" });
});

test.each([
  null,
  { type: "unknown", workId: "w", site: "note" },
  { type: "openPage", workId: "w", site: "other" },
  { type: "openPage", site: "note" },
  { type: "saveCompletion", workId: "w", from: null, to: "完結" },
  { type: "saveSite", workId: "w", site: "note", patch: {} },
  { type: "saveSite", workId: "w", site: "note", patch: { note: { from: "", to: "x" } } },
  { type: "saveSite", workId: "w", site: "note", patch: { genre: { from: "", to: 1 } } },
  { type: "saveSite", workId: "w", site: "note", patch: { genre: { from: "", to: "あ".repeat(5000) } } },
])("合わないものは捨てる %#", (raw) => expect(parseWorksInfoMessage(raw)).toBeNull());
