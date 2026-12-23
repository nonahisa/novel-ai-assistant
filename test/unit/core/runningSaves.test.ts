import { describe, expect, test } from "vitest";
import { RunningSaves, ownWriteOf, trackOwnWrite } from "../../../src/core/runningSaves";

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

  test("自分が頼んだ保存では、静かな間を数え直さない", () => {
    const saves = new RunningSaves();
    saves.asked("a", 0);
    const settled = saves.own("a", true);
    saves.started("a", 3000);
    expect(saves.quietFor("a", 3100), "書いている間は静かでない").toBe(0);
    saves.finished("a", 3200);
    settled(3200);
    expect(saves.quietFor("a", 3200)).toBe(3200);
  });
  test("自分の保存の間に作者の保存が重なったら、数え直す", () => {
    const saves = new RunningSaves();
    const settled = saves.own("a", true);
    saves.started("a", 3000);
    saves.finished("a", 3100);
    saves.started("a", 3150);
    settled(3200);
    expect(saves.quietFor("a", 3200)).toBe(0);
    saves.finished("a", 3300);
    expect(saves.quietFor("a", 3400)).toBe(100);
  });
  test("未変更なら自分の保存は書かない。間に来た始まりは、ほかの保存のもの", () => {
    const saves = new RunningSaves();
    const settled = saves.own("a", false);
    saves.started("a", 3000);
    saves.finished("a", 3100);
    settled(3100);
    expect(saves.quietFor("a", 3100)).toBe(0);
  });
  test("待つのをやめたあとも書いていたら、終わるまで静かとは言わない", () => {
    const saves = new RunningSaves();
    const settled = saves.own("a", true);
    saves.started("a", 3000);
    settled(13_000);
    expect(saves.runningFor("a", 13_000)).toBe(10_000);
    saves.finished("a", 14_000);
    expect(saves.quietFor("a", 14_500)).toBe(500);
  });
  test("終わりの知らせが来ない保存の印は、閉じたら捨てる。走っていなければ何もしない", () => {
    const saves = new RunningSaves();
    saves.started("a", 0);
    saves.closed("a", 100);
    expect(saves.runningFor("a", 200)).toBeUndefined();
    expect(saves.quietFor("a", 200)).toBe(100);
    saves.closed("a", 500);
    expect(saves.quietFor("a", 600)).toBe(500);
  });
});

test("書いている途中の保存は、書き終わると覚えから外れる（失敗でも）", async () => {
  const good = Promise.resolve(true);
  trackOwnWrite("a", good);
  expect(ownWriteOf("a")).toBe(good);
  await good;
  await Promise.resolve();
  expect(ownWriteOf("a")).toBeUndefined();
  const bad = Promise.reject(new Error("書けない"));
  trackOwnWrite("a", bad);
  await bad.catch(() => undefined);
  await Promise.resolve();
  expect(ownWriteOf("a")).toBeUndefined();
});
