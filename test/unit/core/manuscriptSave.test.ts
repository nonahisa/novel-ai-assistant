import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SAVE_APPLY_WAIT_MS,
  SAVE_RUNNING_WAIT_MS,
  createAppliedTracker,
  EDIT_TAKEN_WAIT_MS,
  describeSaveResult,
  editTakenByDocument,
  runSaveRequest,
  type SaveSteps,
} from "../../../src/core/manuscriptSave";

/**
 * 原稿エディターの［保存］（作者の裁定、2026-10-01。設計書6.25.9）。
 *
 * 拡張機能ホストが起動し直して画面の受け手が居なくなると、打った字が届かない
 * まま残る（2026-10-01 ノートPCで約100字）。画面には自分でファイルを書く力が
 * 無いので、**保存できたかを確実に知らせる**。
 *
 * 拡張機能の側で守ること：**頼まれた便（seq）までを当て終わってから保存する。**
 * 先に保存すると、最後に打った字が入る前のファイルを「保存しました」と言う。
 */

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function steps(overrides: Partial<SaveSteps> = {}): SaveSteps & { saved: number } {
  const state = { saved: 0, dirty: true };
  return {
    get saved() {
      return state.saved;
    },
    waitApplied: async () => "applied",
    isDirty: () => state.dirty,
    save: async () => {
      state.saved += 1;
      state.dirty = false;
      return true;
    },
    text: () => "本文",
    chars: () => 120,
    savedOnDisk: async () => false,
    savedCount: () => 0,
    ...overrides,
  };
}

/** 待ちの入る頼みを、時計を進めて終わらせる */
async function finish<T>(running: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(SAVE_RUNNING_WAIT_MS + 1000);
  return running;
}

describe("便の番号までを当ててから保存する", () => {
  it("頼まれた便より前の便が当たっただけでは保存しない。頼まれた便が当たってから保存する", async () => {
    const tracker = createAppliedTracker();
    const order: string[] = [];
    let dirty = true;
    const s = steps({
      waitApplied: (seq) => tracker.waitFor(seq, SAVE_APPLY_WAIT_MS),
      save: async () => {
        order.push("save");
        dirty = false;
        return true;
      },
      isDirty: () => dirty,
    });
    const running = runSaveRequest(3, s);
    tracker.markApplied(2, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(order, "便3が当たる前に保存した").toEqual([]);
    tracker.markApplied(3, true);
    order.push("applied3");
    const result = await running;
    expect(order).toEqual(["applied3", "save"]);
    expect(result).toEqual({ type: "saveResult", seq: 3, ok: true, chars: 120 });
  });

  it("当てている間に畳まれて番号が飛んでも、それより新しい便が当たれば待ちは解ける", async () => {
    const tracker = createAppliedTracker();
    const waiting = tracker.waitFor(3, SAVE_APPLY_WAIT_MS);
    tracker.markApplied(5, true);
    await expect(waiting).resolves.toBe("applied");
  });

  it("もう当たり終えた便なら待たない", async () => {
    const tracker = createAppliedTracker();
    tracker.markApplied(4, true);
    await expect(tracker.waitFor(4, SAVE_APPLY_WAIT_MS)).resolves.toBe("applied");
  });

  it("頼まれた便が「入れられなかった」なら、保存しない", async () => {
    const tracker = createAppliedTracker();
    const waiting = tracker.waitFor(2, SAVE_APPLY_WAIT_MS);
    tracker.markApplied(2, false);
    await expect(waiting).resolves.toBe("rejected");

    const s = steps({ waitApplied: async () => "rejected" });
    const result = await runSaveRequest(2, s);
    expect(s.saved).toBe(0);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/入れられません/);
  });

  it("待ちが過ぎても便が当たらなければ、保存せず ok:false を返す", async () => {
    const tracker = createAppliedTracker();
    const waiting = tracker.waitFor(7, SAVE_APPLY_WAIT_MS);
    await vi.advanceTimersByTimeAsync(SAVE_APPLY_WAIT_MS);
    await expect(waiting).resolves.toBe("timeout");

    const s = steps({ waitApplied: async () => "timeout" });
    const result = await runSaveRequest(7, s);
    expect(s.saved).toBe(0);
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });
});

describe("保存の成否と字数を返す", () => {
  it("保存できたら ok:true と保存後の字数", async () => {
    const s = steps();
    const result = await runSaveRequest(1, s);
    expect(s.saved).toBe(1);
    expect(result).toEqual({ type: "saveResult", seq: 1, ok: true, chars: 120 });
  });

  it("変わっていない文書は、ファイルが同じ本文なら保存済みとして返す", async () => {
    const s = steps({ isDirty: () => false, save: async () => false, savedOnDisk: async () => true });
    const result = await runSaveRequest(1, s);
    expect(result.ok).toBe(true);
    expect(result.chars).toBe(120);
  });

  it("保存が false を返したら ok:false", async () => {
    const s = steps({ save: async () => false });
    const result = await finish(runSaveRequest(1, s));
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it("保存が投げたら ok:false で、理由にエラーの文を残す", async () => {
    const s = steps({
      save: async () => {
        throw new Error("EACCES: 書き込めません");
      },
    });
    const result = await runSaveRequest(1, s);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/EACCES/);
  });

  it("保存したと言われても、まだ未保存のままなら ok:false", async () => {
    const s = steps({ save: async () => true, isDirty: () => true });
    const result = await finish(runSaveRequest(1, s));
    expect(result.ok).toBe(false);
  });

  it("操作ログの1行に、成否・便の番号・字数か理由が入る", () => {
    expect(describeSaveResult({ type: "saveResult", seq: 4, ok: true, chars: 88 })).toMatch(
      /保存しました.*便4.*88字/
    );
    expect(
      describeSaveResult({ type: "saveResult", seq: 5, ok: false, reason: "読み取り専用" })
    ).toMatch(/保存できませんでした.*便5.*読み取り専用/);
  });
});

/*
  読み取り専用の原稿（設定 files.readonlyInclude）。2026-10-15 の画面の自動テスト
  （test/e2e/manuscriptReadonly.test.ts の A）で、applyEdit は true を返し文書の本文も
  変わるのに未保存の印が付かず、［保存］が「保存しました」と言った。ファイルは元のまま。
*/
describe("当てた字が保存されない文書（読み取り専用）", () => {
  it("当てた時点で未保存になっていれば、待たずに「入った」", async () => {
    let asked = 0;
    const taken = editTakenByDocument(() => {
      asked += 1;
      return true;
    });
    await expect(taken).resolves.toBe(true);
    expect(asked).toBe(1);
  });

  it("未保存の印が少し遅れて付いても「入った」（入った字を入らなかったと言わない）", async () => {
    let dirty = false;
    const taken = editTakenByDocument(() => dirty, EDIT_TAKEN_WAIT_MS);
    await vi.advanceTimersByTimeAsync(50);
    dirty = true;
    await vi.advanceTimersByTimeAsync(50);
    await expect(taken).resolves.toBe(true);
  });

  it("待っても未保存にならなければ「入らなかった」", async () => {
    const taken = editTakenByDocument(() => false, EDIT_TAKEN_WAIT_MS);
    await vi.advanceTimersByTimeAsync(EDIT_TAKEN_WAIT_MS + 50);
    await expect(taken).resolves.toBe(false);
  });

  it("入ったと数えた字が一度も保存されず、未保存でもないなら「保存しました」と言わない", async () => {
    // 読み取り専用の原稿の保存は、VS Code が何も書かずに false を返す
    const s = steps({ isDirty: () => false, save: async () => false, appliedButNeverSaved: () => true });
    const result = await runSaveRequest(3, s);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/保存されていません/);
    expect(result.reason).toMatch(/本文をコピー/);
  });

  it("未変更の文書の保存は今までどおり保存済みとして返す（打った字が保存済みなら）", async () => {
    const s = steps({ isDirty: () => false, save: async () => false, appliedButNeverSaved: () => false, savedOnDisk: async () => true });
    const result = await runSaveRequest(1, s);
    expect(result.ok).toBe(true);
  });

  it("未保存の文書なら、入ったかの確かめを挟まずに保存する", async () => {
    let asked = 0;
    const s = steps({
      appliedButNeverSaved: () => {
        asked += 1;
        return true;
      },
    });
    const result = await runSaveRequest(1, s);
    expect(s.saved).toBe(1);
    expect(result.ok).toBe(true);
    expect(asked).toBe(0);
  });
});

/*
  書き込みの途中で字が入ると、VS Code 本体の文書は未保存のまま（●）なのに、書き終わりの
  知らせが拡張機能の側の isDirty を無条件で false にする。未保存でないから保存済み、と読むと、
  保存を頼まないまま「保存しました」と言う（2026-12-11、画面の自動テストの全件で1回。
  本物の VS Code での再現は src/test/saveDuringWrite.ts）。
*/
describe("未保存の印が、本体と食い違って下りている文書", () => {
  it("印が無くても保存を頼み、打った字をファイルへ入れてから「保存しました」と言う", async () => {
    let file = "古い本文";
    const s = steps({
      isDirty: () => false,
      save: async () => {
        file = "打った字の入った本文";
        return true;
      },
      savedOnDisk: async () => file === "打った字の入った本文",
    });
    const result = await runSaveRequest(2, s);
    expect(file).toBe("打った字の入った本文");
    expect(result.ok).toBe(true);
  });

  it("印が無く、保存もできず、ファイルの中身が違うなら「保存しました」と言わない", async () => {
    const s = steps({ isDirty: () => false, save: async () => false, savedOnDisk: async () => false });
    const result = await finish(runSaveRequest(2, s));
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it("保存を待つ間に続きを打ったら、頼んだときの本文がファイルにあれば「保存しました」", async () => {
    let text = "頼んだときの本文";
    let file = "古い本文";
    const s = steps({
      isDirty: () => text !== file,
      text: () => text,
      chars: (counted) => counted.length,
      save: async () => {
        file = text;
        text += "続き";
        return false;
      },
      savedOnDisk: async (wanted) => file === wanted,
    });
    const result = await runSaveRequest(2, s);
    expect(result.ok).toBe(true);
    // 字数も、保存された本文の字数（まだ入っていない続きを数えない）
    expect(result.chars).toBe("頼んだときの本文".length);
  });

  it("本体の保存の準備中に断られたら、書き終わりを待って、ファイルに入っていれば「保存しました」", async () => {
    let file = "古い本文";
    let saves = 0;
    let asked = 0;
    const s = steps({
      isDirty: () => false,
      save: async () => {
        asked += 1;
        return false;
      },
      savedOnDisk: async (wanted) => file === wanted,
      savedCount: () => saves,
    });
    const running = runSaveRequest(2, s);
    await vi.advanceTimersByTimeAsync(800);
    file = "本文";
    saves = 1;
    await vi.advanceTimersByTimeAsync(100);
    expect((await running).ok).toBe(true);
    expect(asked).toBe(1);
  });

  it("書き終わったのに打った字が入っていなければ、もう1回だけ頼む", async () => {
    let file = "古い本文";
    let saves = 0;
    let asked = 0;
    const s = steps({
      isDirty: () => false,
      save: async () => {
        asked += 1;
        if (asked === 1) return false;
        file = "本文";
        return true;
      },
      savedOnDisk: async (wanted) => file === wanted,
      savedCount: () => saves,
    });
    const running = runSaveRequest(2, s);
    await vi.advanceTimersByTimeAsync(100);
    saves = 1;
    await vi.advanceTimersByTimeAsync(100);
    expect((await running).ok).toBe(true);
    expect(asked).toBe(2);
  });

  it("書き終わりの知らせが来ないなら、頼み直さずに失敗を返す（本体の失敗の知らせを出し直させない）", async () => {
    let asked = 0;
    const s = steps({
      save: async () => {
        asked += 1;
        return false;
      },
    });
    const result = await finish(runSaveRequest(2, s));
    expect(result.ok).toBe(false);
    expect(asked).toBe(1);
  });

  it("書き終わるたびに別の字が残るときも、2回で止めて失敗を返す", async () => {
    let asked = 0;
    const s = steps({
      save: async () => {
        asked += 1;
        return false;
      },
      savedCount: () => asked,
    });
    const result = await finish(runSaveRequest(2, s));
    expect(result.ok).toBe(false);
    expect(asked).toBe(2);
  });

  it("読み取り専用の原稿では、待たず、頼み直さずに失敗を返す", async () => {
    let asked = 0;
    const s = steps({
      isDirty: () => false,
      save: async () => {
        asked += 1;
        return false;
      },
      appliedButNeverSaved: () => true,
    });
    const result = await runSaveRequest(2, s);
    expect(result.ok).toBe(false);
    expect(asked).toBe(1);
  });

  it("印の無いまま頼んだ保存は、操作ログの行で見分けられる", () => {
    expect(
      describeSaveResult({ type: "saveResult", seq: 2, ok: true, chars: 19, cleanBefore: true })
    ).toMatch(/未保存の印が無いまま頼んだ/);
    expect(describeSaveResult({ type: "saveResult", seq: 2, ok: true, chars: 19 })).not.toMatch(
      /未保存の印/
    );
  });
});
