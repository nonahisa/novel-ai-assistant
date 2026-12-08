import { describe, expect, test } from "vitest";
import { editHistoryEntry, parseHistory } from "../../../src/core/editHistoryFormat";
import { manualActorOf, workModeOf } from "../../../src/core/editorMode";
import { appendJsonlBytes } from "../../../src/core/jsonlAppend";

/**
 * 編集履歴の1件の作り方と操作者の印（1.14.6 に `actorContext.ts` から移した純粋な部分）。
 * `vscode` を読まずに import できる（モバイル版が取り込める）ことの確かめも兼ねる。
 */
describe("編集履歴の1件", () => {
  test("項目の順は time・actor・actorName・action・file・detail。file と detail は無ければ空文字", () => {
    const entry = editHistoryEntry({
      time: "2026-12-08T01:00:00.000Z",
      actor: "author",
      actorName: "作者",
      action: "誤字を直した",
    });
    expect(new TextDecoder().decode(appendJsonlBytes(new Uint8Array(), [entry]))).toBe(
      '{"time":"2026-12-08T01:00:00.000Z","actor":"author","actorName":"作者","action":"誤字を直した","file":"","detail":""}\n'
    );
  });

  test("editorLogin は空でないときだけ末尾に入る", () => {
    const base = {
      time: "t",
      actor: "editor" as const,
      actorName: "Kota",
      action: "提案を採った",
      file: "第1章/episode_0001.md",
      detail: "走った→駆けた",
    };
    expect(JSON.stringify(editHistoryEntry({ ...base, editorLogin: "kmizu" }))).toBe(
      '{"time":"t","actor":"editor","actorName":"Kota","action":"提案を採った","file":"第1章/episode_0001.md","detail":"走った→駆けた","editorLogin":"kmizu"}'
    );
    expect(editHistoryEntry({ ...base, editorLogin: "" })).not.toHaveProperty("editorLogin");
  });

  test("書いた行を読み方（parseHistory）で読むと同じ中身に戻る", () => {
    const entry = editHistoryEntry({
      time: "2026-12-08T01:00:00.000Z",
      actor: "ai",
      actorName: "作者",
      action: "推敲を適用した",
      file: "a.md",
      editorLogin: "kmizu",
    });
    expect(parseHistory(JSON.stringify(entry))).toEqual([entry]);
  });
});

describe("操作者の印", () => {
  test("設定が editor のときだけ編集者。ほかは作者", () => {
    expect(workModeOf("editor")).toBe("editor");
    expect(workModeOf("author")).toBe("author");
    expect(workModeOf(undefined)).toBe("author");
    expect(workModeOf("Editor")).toBe("author");
  });

  test("手の操作の記録者は、モードのまま（AI は呼ぶ側が決める）", () => {
    expect(manualActorOf("editor")).toBe("editor");
    expect(manualActorOf("author")).toBe("author");
  });
});
