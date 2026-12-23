import { describe, expect, test } from "vitest";
import { RunningSaves } from "../../../src/core/runningSaves";

/** 走っている保存の見張り（設計書6.69「記事の題をファイル名へ」） */
describe("走っている保存", () => {
  test("始まりから終わりまでは静かでない。終わってからの長さを測る", () => {
    const saves = new RunningSaves();
    expect(saves.quietFor("a", 100)).toBe(Infinity);
    saves.started("a", 100);
    expect([saves.runningFor("a", 5100), saves.quietFor("a", 5100)]).toEqual([5000, 0]);
    saves.finished("a", 5200);
    expect([saves.runningFor("a", 6200), saves.quietFor("a", 6200)]).toEqual([undefined, 1000]);
    expect(saves.quietFor("b", 6200), "ほかのファイルには響かない").toBe(Infinity);
  });
  test("途中で取りやめた保存は、次の保存の終わりで片づく（数が残らない）", () => {
    const saves = new RunningSaves();
    saves.started("a", 0);
    saves.started("a", 10);
    saves.finished("a", 20);
    expect(saves.runningFor("a", 30)).toBeUndefined();
  });
  test("作者が保存を押した時刻も、静かな間を延ばす。走っている印は消さない", () => {
    const saves = new RunningSaves();
    saves.asked("a", 100);
    expect(saves.quietFor("a", 150)).toBe(50);
    saves.started("a", 200);
    saves.asked("a", 300);
    expect(saves.runningFor("a", 400)).toBe(200);
  });
});
