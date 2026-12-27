import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { whilePickerOpen } from "../../../src/views/pickerFocus";
import { noteAuthorFocus, noteMenuCreated, resetStolenFocus, returnStolenFocus, STEAL_WINDOW_MS } from "../../../src/views/stolenFocus";

/** 出来上がったメニューが、原稿を押したあとの焦点を取ったら返す（画面での動きは `test/e2e/menuFocusReturn.test.ts`） */
let called: string[] = [];
const back = () => void called.push("返した");
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  resetStolenFocus();
  called = [];
});
afterEach(() => {
  vi.useRealTimers();
});
const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("returnStolenFocus", () => {
  test("メニューを作り始めてから原稿が焦点を受けていれば、原稿へ返す。1回だけ", () => {
    noteMenuCreated();
    pass(200);
    noteAuthorFocus(back);
    pass(400);
    returnStolenFocus();
    expect(called).toEqual(["返した"]);
    returnStolenFocus();
    expect(called).toHaveLength(1);
  });

  test("原稿の焦点がメニューより前なら返さない（左の列を開いただけ）", () => {
    noteAuthorFocus(back);
    pass(10);
    noteMenuCreated();
    pass(100);
    returnStolenFocus();
    expect(called).toEqual([]);
  });

  test("先に、開いただけの焦点を受けていても、そのあと原稿へ移っていれば返す", () => {
    noteMenuCreated();
    returnStolenFocus();
    pass(100);
    noteAuthorFocus(back);
    pass(100);
    returnStolenFocus();
    expect(called).toHaveLength(1);
  });

  test("作ってから時間が過ぎたら返さない（作者がキーでメニューへ移った）", () => {
    noteMenuCreated();
    pass(200);
    noteAuthorFocus(back);
    pass(STEAL_WINDOW_MS);
    returnStolenFocus();
    expect(called).toEqual([]);
  });

  test("選ぶ窓が出ている間は返さない（窓へ戻す道に任せる）", async () => {
    noteMenuCreated();
    pass(200);
    noteAuthorFocus(back);
    await whilePickerOpen(async () => returnStolenFocus());
    expect(called).toEqual([]);
  });
});
