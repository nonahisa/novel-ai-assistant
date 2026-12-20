import { describe, expect, it } from "vitest";
import { NOTE_CARD_WAIT_MS, NoteCardPace } from "../../../src/core/noteCardPace";

/**
 * カードの題名と絵を、いつ問い合わせるか（作者の答え 2026-12-20「最初から入にする」。設計書6.69「問い合わせる間合い」）。
 *
 * 既定で問い合わせるようになったので、**打っている途中の URL のサイトへは1回も知らせが飛ばない**ことを
 * 時計の偽物で見る（本物の時計を待たない）。
 */
function bench(first: string[]) {
  let now = 0;
  let timer: { at: number; run: () => void } | undefined;
  const state = { urls: first, visible: true, asked: [] as string[][] };
  const pace = new NoteCardPace({
    urls: () => state.urls,
    visible: () => state.visible,
    ask: (urls) => state.asked.push([...urls]),
    now: () => now,
    setTimer: (run, ms) => (timer = { at: now + ms, run }),
    clearTimer: (handle) => {
      if (timer === handle) timer = undefined;
    },
  });
  return {
    pace,
    state,
    waiting: () => timer !== undefined,
    /** 本文が変わって、便が1つ出た */
    type: (urls: string[]) => {
      state.urls = urls;
      pace.look();
    },
    /** 時計を進める（その間に来る予約を順に走らせる） */
    pass: (ms: number) => {
      const until = now + ms;
      while (timer && timer.at <= until) {
        const due = timer;
        timer = undefined;
        now = due.at;
        due.run();
      }
      now = until;
    },
    /** これまでに頼んだ URL（重なりを除く） */
    asked: () => [...new Set(state.asked.flat())],
  };
}

describe("問い合わせる間合い", () => {
  it("開いたときにもう在った URL は、すぐ問い合わせる", () => {
    const b = bench(["https://a.example/"]);
    b.pace.look();
    expect(b.asked()).toEqual(["https://a.example/"]);
    expect(b.waiting()).toBe(false);
  });

  it("打っている途中は0回。打つ手が止まって2秒たったら、打ち終えた URL だけを1つ問い合わせる", () => {
    const b = bench([]);
    b.pace.look();
    const typed = "https://note.com/a/n/b1";
    for (let length = "https://n".length; length <= typed.length; length++) {
      b.type([typed.slice(0, length)]);
      b.pass(400);
    }
    expect(b.asked()).toEqual([]);
    b.pass(NOTE_CARD_WAIT_MS - 401);
    expect(b.asked()).toEqual([]);
    b.pass(1);
    expect(b.asked()).toEqual([typed]);
  });

  it("URL を打ち終えて続きの本文を打っていても、その URL の字が変わらなければ2秒で問い合わせる", () => {
    const b = bench([]);
    b.pace.look();
    for (let i = 0; i < 10; i++) {
      b.type(["https://a.example/"]);
      b.pass(300);
    }
    expect(b.asked()).toEqual(["https://a.example/"]);
  });

  it("待つ間に URL が変わっていたら、便がまだ来ていなくても、前の字では問い合わせない", () => {
    const b = bench([]);
    b.pace.look();
    b.type(["https://a.example/"]);
    b.pass(1900);
    // 打ち続けていて、便（look）はまだ出ていない
    b.state.urls = ["https://a.example/b"];
    b.pass(1900);
    expect(b.asked()).toEqual([]);
    b.pass(NOTE_CARD_WAIT_MS);
    expect(b.asked()).toEqual(["https://a.example/b"]);
  });

  it("消した URL は問い合わせない。書き直したら2秒を数え直す", () => {
    const b = bench([]);
    b.pace.look();
    b.type(["https://a.example/"]);
    b.pass(1000);
    b.type([]);
    b.pass(5000);
    expect(b.asked()).toEqual([]);
    b.type(["https://a.example/"]);
    b.pass(1999);
    expect(b.asked()).toEqual([]);
    b.pass(1);
    expect(b.asked()).toEqual(["https://a.example/"]);
  });

  it("見えていない画面では始めない。見えたときの look で始める", () => {
    const b = bench(["https://a.example/"]);
    b.state.visible = false;
    b.pace.look();
    b.type(["https://a.example/", "https://b.example/"]);
    b.pass(10_000);
    expect(b.asked()).toEqual([]);
    b.state.visible = true;
    b.pace.look();
    expect(b.asked()).toEqual(["https://a.example/", "https://b.example/"]);
  });

  it("画面を閉じたら、待っていた予約を捨て、もう問い合わせない", () => {
    const b = bench([]);
    b.pace.look();
    b.type(["https://a.example/"]);
    expect(b.waiting()).toBe(true);
    b.pace.dispose();
    expect(b.waiting()).toBe(false);
    b.pace.look();
    b.pass(10_000);
    expect(b.asked()).toEqual([]);
  });
});
