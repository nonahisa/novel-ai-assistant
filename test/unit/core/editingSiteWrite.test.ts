import { describe, expect, test } from "vitest";
import {
  editingSiteFileText,
  parseEditingSiteRecord,
  withEditingSite,
} from "../../../src/core/editingSiteText";

/**
 * 編集の記録（`.aiwriter/editing.json`）を書く決まり（1.14.6 に `features/editingSite.ts` の
 * `writeSite` から移した純粋な部分）。`vscode` を読まずに import できる（モバイル版が取り込める）
 * ことの確かめも兼ねる。
 */
describe("編集の記録を書く決まり", () => {
  test("3項目だけを入れ替え、知らない項目は位置ごと残す。新しい項目は末尾へ", () => {
    const record = parseEditingSiteRecord(
      '{\n  "remoteUrl": "https://github.com/a/old.git",\n  "futureKey": {"x": 1},\n  "formerEditorLogin": "old"\n}\n'
    );
    expect(record).toBeDefined();
    const next = withEditingSite(record ?? {}, {
      remoteUrl: "https://github.com/a/new.git",
      editorLogin: "kmizu",
    });
    expect(editingSiteFileText(next)).toBe(
      '{\n  "remoteUrl": "https://github.com/a/new.git",\n  "futureKey": {\n    "x": 1\n  },\n  "editorLogin": "kmizu"\n}\n'
    );
  });

  test("入力の値は書き換えない", () => {
    const record = { editorLogin: "kmizu", other: true };
    withEditingSite(record, {});
    expect(record).toEqual({ editorLogin: "kmizu", other: true });
  });

  test("空の項目は消す（解除で名前を忘れる道）", () => {
    expect(withEditingSite({ editorLogin: "kmizu", other: 1 }, { editorLogin: "" })).toEqual({ other: 1 });
  });

  test("空のファイルは {}。壊れた JSON・配列・オブジェクトでないものは undefined（直さずに止める）", () => {
    expect(parseEditingSiteRecord("")).toEqual({});
    expect(parseEditingSiteRecord("  \n")).toEqual({});
    expect(parseEditingSiteRecord("{壊れ")).toBeUndefined();
    expect(parseEditingSiteRecord("[]")).toBeUndefined();
    expect(parseEditingSiteRecord("null")).toBeUndefined();
    expect(parseEditingSiteRecord('"文字"')).toBeUndefined();
  });

  test("まだ無いファイルへ書く中身", () => {
    expect(editingSiteFileText(withEditingSite({}, { remoteUrl: "u" }))).toBe('{\n  "remoteUrl": "u"\n}\n');
  });
});
