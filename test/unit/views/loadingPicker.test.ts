import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * 確かめの間も先に開く選ぶ窓（`views/loadingPicker.ts`。作者の要望 2026-12-05）。
 *
 * - 窓はすぐ開き、あとから行・印・薄い字を差し替えられる。末尾には必ず「取りやめる」
 * - 出ている間は WebView に取られた焦点を窓へ戻す（設計書6.81）
 * - 結果は1回だけ確定する。閉じたあとの差し替えは捨てる
 */

const logFailure = vi.fn();
vi.mock("../../../src/core/logger", () => ({
  logFailure: (...args: unknown[]) => logFailure(...args),
  logStep: vi.fn(),
}));

import { showLoadingPicker, type LoadingPickerHandle } from "../../../src/views/loadingPicker";
import { reclaimPickerFocus, resetPickerFocusForTest } from "../../../src/views/pickerFocus";
import { commands, lastQuickPick, resetLastQuickPick } from "../support/vscodeStub";

type Row = { label: string; id?: string };

beforeEach(() => {
  resetLastQuickPick();
  resetPickerFocusForTest();
  logFailure.mockReset();
});

describe("showLoadingPicker", () => {
  test("すぐ開き、差し替えた行の末尾にも「取りやめる」を置く。取りやめは undefined", async () => {
    let handle: LoadingPickerHandle<Row> | undefined;
    const result = showLoadingPicker<Row>(
      { title: "題", placeholder: "確かめています…", items: [{ label: "先の行" }], busy: true },
      (h) => {
        handle = h;
      }
    );
    const picker = lastQuickPick!;
    expect(picker.shown).toBe(true);
    expect(picker.busy).toBe(true);
    expect(picker.items.map((i) => i.label)).toEqual(["先の行", "$(close) 取りやめる"]);
    await vi.waitFor(() => expect(handle).toBeDefined());
    handle!.update({ items: [{ label: "あとの行" }], busy: false, placeholder: "選んでください" });
    expect(picker.items.map((i) => i.label)).toEqual(["あとの行", "$(close) 取りやめる"]);
    expect(picker.busy).toBe(false);
    expect(picker.placeholder).toBe("選んでください");
    picker.accept(picker.items[1]);
    expect(await result).toBeUndefined();
    expect(handle!.open).toBe(false);
  });

  test("行を替えても選ばれた行は動かさない。矢印で選び直したら、その行を保つ", async () => {
    let handle: LoadingPickerHandle<Row> | undefined;
    const result = showLoadingPicker<Row>(
      { title: "題", placeholder: "", items: [{ label: "記録" }], busy: true },
      (h) => {
        handle = h;
      }
    );
    const picker = lastQuickPick!;
    await vi.waitFor(() => expect(handle).toBeDefined());
    expect(picker.activeItems.map((i) => i.label)).toEqual(["記録"]);
    handle!.update({ items: [{ label: "先頭" }, { label: "記録" }] });
    expect(picker.activeItems.map((i) => i.label)).toEqual(["記録"]);
    // 矢印で「先頭」へ動かしたら、次の差し替えでも「先頭」のまま
    picker.moveActive(picker.items[0]);
    handle!.update({ items: [{ label: "別" }, { label: "記録" }, { label: "先頭" }] });
    expect(picker.activeItems.map((i) => i.label)).toEqual(["先頭"]);
    // 同じ名前の行が無くなれば、本物と同じく先頭へ
    handle!.update({ items: [{ label: "新しい行" }] });
    expect(picker.activeItems.map((i) => i.label)).toEqual(["新しい行"]);
    picker.hide();
    await result;
  });

  test("出ている間は焦点を窓へ戻す。閉じたら戻さない", async () => {
    const called: string[] = [];
    const original = commands.executeCommand;
    commands.executeCommand = (async (command: string) => {
      called.push(command);
    }) as typeof commands.executeCommand;
    try {
      const result = showLoadingPicker<Row>({ title: "題", placeholder: "", items: [] }, () => undefined);
      reclaimPickerFocus("原稿エディター");
      expect(called).toEqual(["workbench.action.focusQuickOpen"]);
      lastQuickPick!.hide();
      await result;
      resetPickerFocusForTest();
      reclaimPickerFocus("原稿エディター");
      expect(called).toHaveLength(1);
    } finally {
      commands.executeCommand = original;
    }
  });

  test("finish で閉じた値が勝ち、あとの閉じる知らせで取りやめに変わらない。閉じたあとの差し替えは捨てる", async () => {
    let handle: LoadingPickerHandle<Row> | undefined;
    const result = showLoadingPicker<Row>({ title: "題", placeholder: "", items: [] }, (h) => {
      handle = h;
    });
    await vi.waitFor(() => expect(handle).toBeDefined());
    const picker = lastQuickPick!;
    handle!.finish({ label: "貼り付け", id: "paste" });
    picker.hide();
    expect(await result).toEqual({ label: "貼り付け", id: "paste" });
    expect(picker.disposed).toBe(true);
    handle!.update({ items: [{ label: "遅れて届いた行" }] });
    expect(picker.items.map((i) => i.label)).toEqual(["$(close) 取りやめる"]);
  });

  test("読み込みが投げても窓は壊れず、印を下ろしてログへ残す", async () => {
    const result = showLoadingPicker<Row>({ title: "題", placeholder: "", items: [], busy: true }, async () => {
      throw new Error("こわれた");
    });
    const picker = lastQuickPick!;
    await vi.waitFor(() => expect(picker.busy).toBe(false));
    expect(logFailure).toHaveBeenCalledWith("選ぶ窓の読み込み（題）", { 詳細: "こわれた" });
    picker.hide();
    expect(await result).toBeUndefined();
  });
});
