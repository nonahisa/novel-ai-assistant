import { describe, expect, test } from "vitest";
import {
  formatMemoryGb,
  gpuTotalBytesOf,
  machineMemoryNoteFor,
  modelExceedsMachineMemory,
  withMemoryNote,
} from "../../../src/core/modelMemoryFit";

/**
 * 機械のメモリを超える手元のモデルを、選ぶ窓で前もって知らせる（設計書6.76.4）。
 * 元は 2026-11-06 の Mac の観察：8GB の Mac で gemma4:e2b（一覧の大きさ 7.5GB）が
 * 「requires 6.9 GiB but only 4.8 GiB are available」で載らなかった。
 */

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

describe("モデルが機械のメモリを超えるかの見込み", () => {
  test("8GB の Mac（GPU なし・空き約4.8GiB）で 7.5GB のモデルは超える", () => {
    const machine = { ramFreeBytes: 4.8 * GIB, ramTotalBytes: 8 * GIB };
    expect(modelExceedsMachineMemory(7.5e9, machine)).toBe(true);
  });

  test("作者の機械（GPU 8GB・RAM の空き 12GiB）で gemma4:e4b 程度（9.6GB）は超えない", () => {
    const machine = {
      ramFreeBytes: 12 * GIB,
      ramTotalBytes: 32 * GIB,
      gpuTotalBytes: 8188 * MIB,
    };
    expect(modelExceedsMachineMemory(9.6e9, machine)).toBe(false);
  });

  test("RAM の空き＋GPU とちょうど同じ大きさは超えない・1バイト多ければ超える", () => {
    const machine = { ramFreeBytes: 4 * GIB, ramTotalBytes: 16 * GIB, gpuTotalBytes: 8 * GIB };
    expect(modelExceedsMachineMemory(12 * GIB, machine)).toBe(false);
    expect(modelExceedsMachineMemory(12 * GIB + 1, machine)).toBe(true);
  });

  test("GPU が読めなければ RAM の空きだけで見る", () => {
    const machine = { ramFreeBytes: 6 * GIB, ramTotalBytes: 16 * GIB };
    expect(modelExceedsMachineMemory(6 * GIB, machine)).toBe(false);
    expect(modelExceedsMachineMemory(7 * GIB, machine)).toBe(true);
  });

  test("大きさが分からない・数が壊れていれば判定しない（注意を出さない側へ倒す）", () => {
    const machine = { ramFreeBytes: 1 * GIB, ramTotalBytes: 8 * GIB };
    expect(modelExceedsMachineMemory(undefined, machine)).toBe(false);
    expect(modelExceedsMachineMemory(0, machine)).toBe(false);
    expect(modelExceedsMachineMemory(Number.NaN, machine)).toBe(false);
    expect(
      modelExceedsMachineMemory(10 * GIB, { ramFreeBytes: Number.NaN, ramTotalBytes: 8 * GIB })
    ).toBe(false);
  });
});

describe("選ぶ窓の行に添える1行", () => {
  test("超えるときは、比べた数（RAM の空き・GPU）を名乗った見込みの文を出す", () => {
    const note = machineMemoryNoteFor(20e9, {
      ramFreeBytes: 6 * GIB,
      ramTotalBytes: 16 * GIB,
      gpuTotalBytes: 8188 * MIB,
    });
    expect(note).toBe(
      "$(warning) この機械のメモリ（RAM の空き 6GB・GPU 8GB）より大きいモデルです。読み込めないか、とても遅くなることがあります"
    );
  });

  test("GPU が読めない機械では RAM の空きだけを書く", () => {
    const note = machineMemoryNoteFor(7.5e9, { ramFreeBytes: 4.8 * GIB, ramTotalBytes: 8 * GIB });
    expect(note).toBe(
      "$(warning) この機械のメモリ（RAM の空き 4.8GB）より大きいモデルです。読み込めないか、とても遅くなることがあります"
    );
  });

  test("超えないとき・機械の数が無いとき（ブラウザ版・別のパソコン）は何も出さない", () => {
    expect(
      machineMemoryNoteFor(1e9, { ramFreeBytes: 8 * GIB, ramTotalBytes: 16 * GIB })
    ).toBeUndefined();
    expect(machineMemoryNoteFor(100e9, undefined)).toBeUndefined();
  });

  test("注意は説明の頭に置く（説明は1行で「…」に切れるので、後ろだと読めない）", () => {
    expect(withMemoryNote("注意", "対応: completion")).toBe("注意　対応: completion");
    expect(withMemoryNote("注意", undefined)).toBe("注意");
    expect(withMemoryNote(undefined, "対応: completion")).toBe("対応: completion");
    expect(withMemoryNote(undefined, undefined)).toBeUndefined();
  });
});

describe("数の扱い", () => {
  test("GPU が複数なら全体を足す（Ollama は複数の GPU に分けて載せられる）", () => {
    expect(
      gpuTotalBytesOf([
        { name: "A", memoryUsedMiB: 100, memoryTotalMiB: 8192, utilizationPercent: 0 },
        { name: "B", memoryUsedMiB: 100, memoryTotalMiB: 4096, utilizationPercent: 0 },
      ])
    ).toBe(12288 * MIB);
    expect(gpuTotalBytesOf([])).toBeUndefined();
  });

  test("GB の書き方：10未満は小数1桁、.0 は落とす、10以上は整数", () => {
    expect(formatMemoryGb(4.8 * GIB)).toBe("4.8GB");
    expect(formatMemoryGb(8188 * MIB)).toBe("8GB");
    expect(formatMemoryGb(15.6 * GIB)).toBe("16GB");
  });
});
