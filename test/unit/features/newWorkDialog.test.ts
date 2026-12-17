import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 新規作品の名前と種類を1つの窓で訊く（`features/newWorkDialog.ts`。設計書6.97.9、
 * 作者の答え「案3」2026-12-13）。
 *
 * - 打った字が作品名、行が種類。種類の行は打った字で消えない（`alwaysShow`）
 * - 名前が通らない間は Enter で決まらず、断りを窓の題に出す
 * - 字を打つと VS Code は選び位置を先頭へ戻す。**作者が選んだ種類を守る**
 * - Esc・「取りやめる」で取りやめ
 */

vi.mock("../../../src/core/logger", () => ({
  logStep: vi.fn(),
  logFailure: vi.fn(),
}));

import { askNewWork } from "../../../src/features/newWorkDialog";
import { resetPickerFocusForTest } from "../../../src/views/pickerFocus";
import { lastQuickPick, resetLastQuickPick, type StubQuickPickItem } from "../support/vscodeStub";

type Row = StubQuickPickItem & { workKind?: string; __cancel?: true; alwaysShow?: boolean };

beforeEach(() => {
  resetLastQuickPick();
  resetPickerFocusForTest();
});

/** 手で動かす時計（VS Code の「先頭へ戻す」と作者の矢印を、時間で分けるため） */
function clock(start = 10_000): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

function rowOf(kind: string): Row {
  const row = (lastQuickPick!.items as Row[]).find((item) => item.workKind === kind);
  expect(row, `種類 ${kind} の行`).toBeDefined();
  return row!;
}

describe("askNewWork", () => {
  test("種類の行を WORK_KINDS の順に並べ、末尾に「取りやめる」。どれも打った字で消えない", () => {
    void askNewWork({ note: "「小説」に作ります", existingNames: [] });
    const picker = lastQuickPick!;
    const rows = picker.items as Row[];
    expect(rows.map((row) => row.workKind ?? row.label)).toEqual([
      "novel",
      "script",
      "manga",
      "essay",
      "lyrics",
      "$(close) 取りやめる",
    ]);
    expect(rows.every((row) => row.alwaysShow === true)).toBe(true);
    expect(picker.title).toBe("「小説」に作ります");
    expect(picker.ignoreFocusOut).toBe(true);
    expect(picker.shown).toBe(true);
    // 先頭の「小説」が既定の選び位置
    expect((picker.activeItems[0] as Row).workKind).toBe("novel");
    picker.hide();
  });

  test("名前を打って Enter で、名前（前後の空白を落とす）と選んだ種類を返す", async () => {
    const time = clock();
    const result = askNewWork({ note: "n", existingNames: [], now: time.now });
    const picker = lastQuickPick!;
    picker.typeValue("  雨の駅 ");
    time.advance(1_000);
    picker.accept(rowOf("script"));
    expect(await result).toEqual({ title: "雨の駅", kind: "script" });
    expect(picker.disposed).toBe(true);
  });

  test("空の名前では決まらず、題に断りを出す。打てば題が置き場の一行に戻る", async () => {
    const result = askNewWork({ note: "「小説」に作ります", existingNames: [] });
    const picker = lastQuickPick!;
    // 開いたばかりの空の窓では、まだ断らない
    expect(picker.title).toBe("「小説」に作ります");
    picker.accept(rowOf("novel"));
    expect(picker.title).toBe("作品名を入力してください");
    expect(picker.disposed).toBe(false);
    picker.typeValue("雨の駅");
    expect(picker.title).toBe("「小説」に作ります");
    picker.accept(rowOf("novel"));
    expect(await result).toEqual({ title: "雨の駅", kind: "novel" });
  });

  test("置き場に同じ名前があれば、打った時点で題に断りを出し、Enter でも決まらない", async () => {
    const result = askNewWork({ note: "「小説」に作ります", placeName: "小説", existingNames: ["雨の駅"] });
    const picker = lastQuickPick!;
    picker.typeValue("雨の駅");
    expect(picker.title).toBe("「小説」に「雨の駅」がもうあります。別の名前にしてください");
    picker.accept(rowOf("novel"));
    expect(picker.disposed).toBe(false);
    picker.typeValue("雨の駅・続");
    expect(picker.title).toBe("「小説」に作ります");
    picker.accept(rowOf("novel"));
    expect(await result).toEqual({ title: "雨の駅・続", kind: "novel" });
  });

  test("使えない字を打つと題に断りを出す", () => {
    void askNewWork({ note: "n", existingNames: [] });
    const picker = lastQuickPick!;
    picker.typeValue("雨/駅");
    expect(picker.title).toContain("使えない文字");
    picker.hide();
  });

  test("「取りやめる」と Esc（窓が閉じる）は undefined", async () => {
    const time = clock();
    const first = askNewWork({ note: "n", existingNames: [], now: time.now });
    lastQuickPick!.typeValue("雨の駅");
    time.advance(1_000);
    lastQuickPick!.accept((lastQuickPick!.items as Row[]).find((row) => row.__cancel === true)!);
    expect(await first).toBeUndefined();

    const second = askNewWork({ note: "n", existingNames: [] });
    lastQuickPick!.typeValue("雨の駅");
    lastQuickPick!.hide();
    expect(await second).toBeUndefined();
  });

  test("名前が分かっていれば窓の字に入れておく", async () => {
    const result = askNewWork({ note: "n", existingNames: [], initialTitle: "依頼の作品" });
    const picker = lastQuickPick!;
    expect(picker.value).toBe("依頼の作品");
    picker.accept(rowOf("essay"));
    expect(await result).toEqual({ title: "依頼の作品", kind: "essay" });
  });

  test("種類が決まっていれば、その種類の行だけを出す", async () => {
    const result = askNewWork({ note: "n", existingNames: [], fixedKind: "manga" });
    const picker = lastQuickPick!;
    expect((picker.items as Row[]).map((row) => row.workKind ?? "cancel")).toEqual(["manga", "cancel"]);
    expect((picker.activeItems[0] as Row).workKind).toBe("manga");
    picker.typeValue("港の話");
    picker.accept(rowOf("manga"));
    expect(await result).toEqual({ title: "港の話", kind: "manga" });
  });

  describe("字を打っても、作者が選んだ種類を保つ", () => {
    test("選び位置が先頭へ戻された直後に字の知らせが来たら、選んだ種類へ戻す", () => {
      const time = clock();
      void askNewWork({ note: "n", existingNames: [], now: time.now });
      const picker = lastQuickPick!;
      // 作者が矢印で「台本」へ
      picker.moveActive(rowOf("script"));
      time.advance(2_000);
      // 名前を直す：VS Code が先頭（小説）へ戻し、続けて字の知らせが来る
      picker.moveActive(rowOf("novel"));
      time.advance(1);
      picker.typeValue("台本の練習");
      expect((picker.activeItems[0] as Row).workKind).toBe("script");
      picker.hide();
    });

    test("字の知らせのあとに先頭へ戻す知らせが来ても、選んだ種類へ戻す", () => {
      const time = clock();
      void askNewWork({ note: "n", existingNames: [], now: time.now });
      const picker = lastQuickPick!;
      picker.moveActive(rowOf("lyrics"));
      time.advance(2_000);
      picker.typeValue("詩");
      time.advance(1);
      picker.moveActive(rowOf("novel"));
      expect((picker.activeItems[0] as Row).workKind).toBe("lyrics");
      picker.hide();
    });

    test("名前を打ち終えてから矢印で選んだ種類は、そのまま選ばれる", async () => {
      const time = clock();
      const result = askNewWork({ note: "n", existingNames: [], now: time.now });
      const picker = lastQuickPick!;
      picker.typeValue("雨の駅");
      time.advance(2_000);
      picker.moveActive(rowOf("essay"));
      expect((picker.activeItems[0] as Row).workKind).toBe("essay");
      picker.accept(rowOf("essay"));
      expect(await result).toEqual({ title: "雨の駅", kind: "essay" });
    });

    test("打った直後の Enter は、VS Code が上げた行でなく作者が選んでいた種類で決める", async () => {
      const time = clock();
      const result = askNewWork({ note: "n", existingNames: [], now: time.now });
      const picker = lastQuickPick!;
      picker.moveActive(rowOf("script"));
      time.advance(2_000);
      picker.typeValue("エッセイ");
      time.advance(10);
      // 選び位置を戻す便が届く前に、VS Code が名前に当たった行で決めた
      picker.accept(rowOf("essay"));
      expect(await result).toEqual({ title: "エッセイ", kind: "script" });
    });

    test("打った直後の Enter が「取りやめる」に当たっても、取りやめにしない", async () => {
      const time = clock();
      const result = askNewWork({ note: "n", existingNames: [], now: time.now });
      const picker = lastQuickPick!;
      picker.typeValue("取りやめ");
      time.advance(10);
      picker.accept((picker.items as Row[]).find((row) => row.__cancel === true)!);
      expect(await result).toEqual({ title: "取りやめ", kind: "novel" });
    });

    test("打ってから間を置いて「取りやめる」を押せば取りやめ", async () => {
      const time = clock();
      const result = askNewWork({ note: "n", existingNames: [], now: time.now });
      const picker = lastQuickPick!;
      picker.typeValue("雨の駅");
      time.advance(1_000);
      picker.accept((picker.items as Row[]).find((row) => row.__cancel === true)!);
      expect(await result).toBeUndefined();
    });

    test("何も選んでいなければ、打っても先頭の「小説」のまま", () => {
      const time = clock();
      void askNewWork({ note: "n", existingNames: [], now: time.now });
      const picker = lastQuickPick!;
      picker.moveActive(rowOf("novel"));
      time.advance(1);
      picker.typeValue("雨");
      expect((picker.activeItems[0] as Row).workKind).toBe("novel");
      picker.hide();
    });
  });
});
