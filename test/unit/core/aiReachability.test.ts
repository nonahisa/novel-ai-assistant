import { describe, expect, test } from "vitest";
import {
  AI_COMMAND_FEATURES,
  AI_GRAY_HINTS,
  AiReachabilityStore,
  aiGrayReasonFor,
  aiGrayReasonForCommand,
  aiUnavailableButtons,
  aiUnavailableMessage,
  grayReasonOfFailure,
  type AiProbeOutcome,
} from "../../../src/core/aiReachability";
import {
  allActions,
  disabledHint,
  explainDisabled,
  findAction,
  isActionEnabled,
  isAiGrayHint,
  REQUIRES_WORK_HINT,
} from "../../../src/core/actionTree";
import { PROCESSES_BLOCKED_HINT } from "../../../src/core/processAvailability";

/*
  AI を使う項目の灰色（設計書6.120。作者の決め 2026-11-30「種類に関わらず、AI設定が
  完了して疎通していれば黒、疎通していなければ灰色」）。

  **灰色になる場合と黒のままの場合を必ず両方見る。** 片方だけでは、何も灰色にしない
  実装（あるいは全部灰色にする実装）が満点になる。
*/

describe("機能ごとの判定の表", () => {
  const resolved = { model: "gemma4:e4b" };

  test("割り当てが無ければ「AI未設定」", () => {
    expect(aiGrayReasonFor(undefined, undefined)).toBe("unset");
    // 確かめた結果があっても、割り当てが無ければ同じ
    expect(aiGrayReasonFor(undefined, { ok: true })).toBe("unset");
  });

  test("まだ確かめていなければ黒（起動直後に全部を灰色にしない）", () => {
    expect(aiGrayReasonFor(resolved, undefined)).toBeUndefined();
  });

  test("届いたら黒", () => {
    expect(aiGrayReasonFor(resolved, { ok: true })).toBeUndefined();
  });

  test("鍵が無い（未設定の印）なら「AI未設定」", () => {
    expect(grayReasonOfFailure({ notConfigured: true })).toBe("unset");
    expect(aiGrayReasonFor(resolved, { ok: false, reason: "unset" })).toBe("unset");
  });

  test.each(["not_running", "timeout"])("%s は「AIに届かない」", (kind) => {
    expect(grayReasonOfFailure({ kind })).toBe("unreachable");
  });

  test.each(["authentication_failed", "permission_denied"])(
    "%s は「鍵が使えない」",
    (kind) => {
      expect(grayReasonOfFailure({ kind })).toBe("keyRejected");
    }
  );

  test("一覧の口が見つからない（model_not_found）は「AI未設定」", () => {
    expect(grayReasonOfFailure({ kind: "model_not_found" })).toBe("unset");
  });

  test("選んだモデルが一覧に無いと分かったら「AI未設定」。ほかのモデルなら黒", () => {
    const outcome: AiProbeOutcome = { ok: true, modelMissing: ["gemma4:e4b"] };
    expect(aiGrayReasonFor(resolved, outcome)).toBe("unset");
    expect(aiGrayReasonFor({ model: "qwen3:8b" }, outcome)).toBeUndefined();
  });

  test.each(["insufficient_credit", "rate_limited", "bad_response", "unknown", undefined])(
    "残高切れ・回数の上限・分からない失敗（%s）は黒のまま（一覧では決められない）",
    (kind) => {
      const reason = grayReasonOfFailure({ kind });
      expect(reason).toBeUndefined();
      expect(aiGrayReasonFor(resolved, { ok: false, reason })).toBeUndefined();
    }
  );
});

describe("確かめの覚え（間あけ・重ねない・8秒・変わったときだけ知らせる）", () => {
  function clock(start = 0): { now: () => number; advance: (ms: number) => void } {
    let t = start;
    return { now: () => t, advance: (ms) => (t += ms) };
  }

  test("同じプロバイダは5分あける", async () => {
    const time = clock();
    const store = new AiReachabilityStore({ now: time.now });
    let probes = 0;
    const probe = async (): Promise<AiProbeOutcome> => {
      probes++;
      return { ok: true };
    };
    await store.check("ollama", probe);
    time.advance(4 * 60 * 1000);
    await store.check("ollama", probe);
    expect(probes).toBe(1);
    time.advance(60 * 1000);
    await store.check("ollama", probe);
    expect(probes).toBe(2);
  });

  test("設定を変えたとき（force）は5分を待たない", async () => {
    const time = clock();
    const store = new AiReachabilityStore({ now: time.now });
    let probes = 0;
    const probe = async (): Promise<AiProbeOutcome> => {
      probes++;
      return { ok: true };
    };
    await store.check("gemini", probe);
    time.advance(1000);
    await store.check("gemini", probe, true);
    expect(probes).toBe(2);
  });

  test("プロバイダが違えば間あけは別々", async () => {
    const store = new AiReachabilityStore({ now: () => 0 });
    let probes = 0;
    const probe = async (): Promise<AiProbeOutcome> => {
      probes++;
      return { ok: true };
    };
    await store.check("ollama", probe);
    await store.check("claude", probe);
    expect(probes).toBe(2);
  });

  test("走っている確かめには相乗りする（同じプロバイダへ2本出さない）", async () => {
    const store = new AiReachabilityStore();
    let probes = 0;
    let release: (value: AiProbeOutcome) => void = () => undefined;
    const probe = (): Promise<AiProbeOutcome> => {
      probes++;
      return new Promise((resolve) => (release = resolve));
    };
    const first = store.check("ollama", probe);
    const second = store.check("ollama", probe, true);
    release({ ok: true });
    await Promise.all([first, second]);
    expect(probes).toBe(1);
  });

  test("8秒で返らなければ「AIに届かない」として切り上げる", async () => {
    const store = new AiReachabilityStore({ timeoutMs: 20 });
    const outcome = await store.check(
      "claude",
      () => new Promise<AiProbeOutcome>(() => undefined)
    );
    expect(outcome).toEqual({ ok: false, reason: "unreachable" });
    expect(store.outcomeOf("claude")).toEqual({ ok: false, reason: "unreachable" });
  });

  test("確かめの口が落ちたら、分からない失敗として黒のまま", async () => {
    const store = new AiReachabilityStore();
    const outcome = await store.check("claude", async () => {
      throw new Error("壊れた");
    });
    expect(outcome).toEqual({ ok: false });
    expect(aiGrayReasonFor({ model: "m" }, outcome)).toBeUndefined();
  });

  test("結果が変わったときだけ知らせる", async () => {
    const time = clock();
    const store = new AiReachabilityStore({ now: time.now });
    let fired = 0;
    store.onDidChange(() => fired++);
    await store.check("ollama", async () => ({ ok: true }), true);
    expect(fired).toBe(1);
    await store.check("ollama", async () => ({ ok: true }), true);
    expect(fired).toBe(1);
    await store.check("ollama", async () => ({ ok: false, reason: "unreachable" }), true);
    expect(fired).toBe(2);
  });
});

describe("知らせの文とボタン", () => {
  test("AI が無い：文と［AIの設定］だけ", () => {
    expect(aiUnavailableMessage("誤字脱字の検知", undefined, "unset")).toBe(
      "誤字脱字の検知に使う AI がありません。"
    );
    expect(aiUnavailableButtons("unset", undefined)).toEqual(["AIの設定"]);
  });

  test("届かない：AI の名前を差し込み、［再試行］と、手元なら起動のボタン", () => {
    expect(aiUnavailableMessage("誤字脱字の検知", "Ollama", "unreachable")).toBe(
      "誤字脱字の検知に使う AI（Ollama）に届きません。"
    );
    expect(aiUnavailableButtons("unreachable", "Ollamaを起動")).toEqual([
      "Ollamaを起動",
      "再試行",
      "AIの設定",
    ]);
    // クラウド・別のパソコンには起動のボタンを出さない
    expect(aiUnavailableButtons("unreachable", undefined)).toEqual(["再試行", "AIの設定"]);
  });

  test("鍵が使えない：文と［AIの設定］だけ（再試行しても通らない）", () => {
    expect(aiUnavailableMessage("誤字脱字の検知", "Gemini", "keyRejected")).toBe(
      "誤字脱字の検知に使う AI の鍵が使えません。"
    );
    expect(aiUnavailableButtons("keyRejected", undefined)).toEqual(["AIの設定"]);
  });

  test("サービス名を決め打ちしない（差し込んだ名前だけが出る）", () => {
    const message = aiUnavailableMessage("推敲", "LM Studio", "unreachable");
    expect(message).toContain("LM Studio");
    expect(message).not.toContain("Ollama");
  });
});

describe("コマンドと機能の対応", () => {
  test("AI を使う項目は、すべて対応表にある（灰色にできない項目を残さない）", () => {
    const missing = allActions()
      .filter((item) => item.usesAI)
      .map((item) => item.command)
      .filter((command) => !AI_COMMAND_FEATURES[command]);
    expect(missing).toEqual([]);
  });

  test("対応表のコマンドは、どれも AI を使う項目である（古い行を残さない）", () => {
    for (const command of Object.keys(AI_COMMAND_FEATURES)) {
      expect(findAction(command)?.usesAI, command).toBe(true);
    }
  });

  test("まとめ実行は、全部の段が灰色のときだけ灰色", () => {
    const allGray = aiGrayReasonForCommand("novelai.finishNewWork", () => "unreachable");
    expect(allGray).toBe("unreachable");
    const oneReachable = aiGrayReasonForCommand("novelai.finishNewWork", (feature) =>
      feature === "proofread" ? undefined : "unreachable"
    );
    expect(oneReachable).toBeUndefined();
  });

  test("校正のまとめ実行は、AI が全部無くても灰色にしない（AI を使わない校正も選べる）", () => {
    // 灰色にすると、原稿エディターの「校正一括実行（この話）」で選ぶ画面が出なくなった（2026-12-01）
    expect(aiGrayReasonForCommand("novelai.runProofreadingSuite", () => "unset")).toBeUndefined();
    expect(aiGrayReasonForCommand("novelai.runProofreadingSuite", () => "unreachable")).toBeUndefined();
  });

  test("表に無いコマンドは灰色にしない", () => {
    expect(aiGrayReasonForCommand("novelai.addWork", () => "unset")).toBeUndefined();
  });
});

describe("メニューの判定（disabledHint）", () => {
  const typo = findAction("novelai.checkTypos")!;
  const unreachable = (): "unreachable" => "unreachable";
  const black = (): undefined => undefined;

  test("届かないと灰色の理由が出るが、押せる（isActionEnabled は true のまま）", () => {
    const hint = disabledHint(typo, true, "author", true, unreachable);
    expect(hint).toBe(AI_GRAY_HINTS.unreachable);
    expect(isAiGrayHint(hint)).toBe(true);
    expect(isActionEnabled(typo, true, "author", true)).toBe(true);
    expect(explainDisabled(typo, hint)).toContain("押すと再確認します");
  });

  test("届けば黒（理由を出さない）", () => {
    expect(disabledHint(typo, true, "author", true, black)).toBeUndefined();
  });

  test("鍵が使えない・AI未設定の短い理由", () => {
    expect(disabledHint(typo, true, "author", true, () => "keyRejected")).toBe("鍵が使えない");
    expect(disabledHint(typo, true, "author", true, () => "unset")).toBe("AI未設定");
  });

  test("今の3つの理由が先に出る（作品未登録・ブラウザ版）", () => {
    const needsWork = allActions().find((item) => item.usesAI && item.requiresWork)!;
    expect(disabledHint(needsWork, false, "author", true, unreachable)).toBe(REQUIRES_WORK_HINT);
    expect(isAiGrayHint(REQUIRES_WORK_HINT)).toBe(false);
    const processItem = allActions().find(
      (item) =>
        item.usesAI &&
        disabledHint(item, true, "author", false, black) === PROCESSES_BLOCKED_HINT
    );
    if (processItem) {
      expect(disabledHint(processItem, true, "author", false, unreachable)).toBe(
        PROCESSES_BLOCKED_HINT
      );
    }
  });

  test("AI を使わない項目は灰色にしない", () => {
    const plain = allActions().find((item) => !item.usesAI && !item.requiresWork)!;
    expect(disabledHint(plain, true, "author", true, unreachable)).toBeUndefined();
  });

  test("見張りが動いていなければ（既定の口）何も灰色にしない", () => {
    expect(disabledHint(typo, true)).toBeUndefined();
  });
});
