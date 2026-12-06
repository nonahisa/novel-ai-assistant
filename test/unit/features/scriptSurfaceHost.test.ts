import { describe, expect, test } from "vitest";
import {
  answerScriptSurface,
  isScriptSurfaceMessage,
  type ScriptSurfaceIncoming,
} from "../../../src/features/scriptSurfaceHost";

/**
 * 脚本の面の受け答え（設計書6.70.3）。**答えるだけで、文書にもファイルにも書かない**
 * （書き換えは画面が打った字と同じ道で送る）。画面から届く値は信用しない。
 */

async function ask(
  message: ScriptSurfaceIncoming,
  names: string[] = []
): Promise<{ posted: Array<Record<string, unknown>>; logs: string[] }> {
  const posted: Array<Record<string, unknown>> = [];
  const logs: string[] = [];
  await answerScriptSurface(message, {
    characterNames: async () => names,
    post: (reply) => void posted.push(reply),
    log: (text) => void logs.push(text),
  });
  return { posted, logs };
}

describe("脚本の面の受け答え", () => {
  test("用件の見分け", () => {
    expect(isScriptSurfaceMessage({ type: "scriptRead" })).toBe(true);
    expect(isScriptSurfaceMessage({ type: "edit" })).toBe(false);
    expect(isScriptSurfaceMessage(null)).toBe(false);
  });

  test("読み分けは、番号を添えて返す（設定資料の人物で 名前：本文 を台詞に読む）", async () => {
    const { posted } = await ask(
      { type: "scriptRead", seq: 3, text: "○駅前\n千尋：行こう" },
      ["千尋"]
    );
    expect(posted).toHaveLength(1);
    expect(posted[0].type).toBe("scriptReading");
    expect(posted[0].seq).toBe(3);
    const lines = new Map(posted[0].lines as Array<[string, { k: string }]>);
    expect(lines.get("千尋：行こう")?.k).toBe("serifu");
  });

  test("行の種類の切り替えは、替えた行とカーソルを返す", async () => {
    const { posted } = await ask({
      type: "scriptSwitch",
      seq: 1,
      line: "　雨音。",
      to: "hashira",
      caret: 1,
    });
    expect(posted[0]).toEqual({ type: "scriptSwitched", seq: 1, to: "hashira", after: "○雨音。", caret: 1 });
  });

  test("台詞へ替えるのに役名が無ければ、役名を訊くよう返す", async () => {
    const { posted } = await ask({ type: "scriptSwitch", seq: 2, line: "　やあ", to: "serifu", caret: 0 });
    expect(posted[0]).toMatchObject({ seq: 2, needsRole: true });
    expect(posted[0].after).toBeUndefined();
  });

  test("Tab は空の行でだけ巡る。中身のある行には何も返さない（画面は何も替えない）", async () => {
    const blank = await ask({ type: "scriptSwitch", seq: 4, line: "", to: "togaki", caret: 0, tab: true });
    expect(blank.posted[0]).toMatchObject({ to: "togaki", after: "　", caret: 1 });
    const full = await ask({ type: "scriptSwitch", seq: 5, line: "　雨", to: "togaki", caret: 0, tab: true });
    expect(full.posted[0]).toEqual({ type: "scriptSwitched", seq: 5 });
  });

  test("場面の移しは、移した本文と柱の行と行数を返す", async () => {
    const { posted } = await ask({
      type: "scriptMove",
      seq: 6,
      text: "○一\n　あ。\n○二\n　い。\n",
      from: 1,
      to: 0,
    });
    expect(posted[0]).toEqual({
      type: "scriptMoved",
      seq: 6,
      text: "○二\n　い。\n○一\n　あ。\n",
      start: 0,
      lines: 2,
    });
  });

  test("形の合わない頼みには答えない（記録だけ残す）", async () => {
    const bad = await ask({
      type: "scriptSwitch",
      seq: 7,
      line: "　あ",
      to: "nonsense" as never,
      caret: 0,
    });
    expect(bad.posted).toEqual([]);
    expect(bad.logs).toHaveLength(1);
    const noSeq = await ask({ type: "scriptRead", seq: -1, text: "" });
    expect(noSeq.posted).toEqual([]);
  });
});
