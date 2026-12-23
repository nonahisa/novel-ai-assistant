import type { ScreenEditDecision } from "./screenEditRebase";

/**
 * 画面で打った字の便を、**断られたら今の文書を読み直して当て直す**（設計書6.25.9。2026-12-23）。
 *
 * VS Code は、書き換えを渡してから当てるまでの間に文書が変わると、その書き換えを断る
 * （`applyEdit` が false）。Shift_JIS の原稿では、保存の直前に「〜」を「～」へ置き換えるので、
 * 保存と同時に打つと起きる。断られた便を「裁いた」ことにすると、置き換えだけが入った本文で
 * 画面が組み直され、**打った字が画面からも原稿からも消えた**（ノートPCの E2E）。
 *
 * 断られた理由が「文書が変わった」なら、変わったあとの文書へ当て直せば入る。
 *
 * vscode に依存しない（単体テストで、断られる瞬間を確かに起こすため）。
 */

/** 文書へ当てた結果（`manuscriptEditor.ts` の `applyEdit` と同じ） */
export type EditResult = "applied" | "noop" | "failed" | "ignored";

/**
 * 当て直すまでの待ち（ミリ秒）。初めは、変わったあとの文書がこちらへ届くのを待つだけの長さ。
 * 合わせて1.5秒より短くする——［保存］は、頼まれた便が当たるのを2秒まで待つ
 */
const RETRY_WAITS_MS = [10, 40, 100, 250, 500];

export interface ApplyWithRebaseDeps {
  /** いまの文書を読んで、どう当てるかを決める。**当てる直前に毎回呼ぶ**（待ちを挟まない） */
  decide(): ScreenEditDecision;
  apply(text: string): Promise<EditResult>;
  wait(ms: number): Promise<void>;
}

/**
 * @returns 最後の決め方と結果。重なって当てなかったときは `result` が無い。
 *   断られ続けたら `"failed"`（字は画面にだけある）
 */
export async function applyWithRebase(
  deps: ApplyWithRebaseDeps
): Promise<{ decision: ScreenEditDecision; result?: EditResult }> {
  for (let attempt = 0; ; attempt += 1) {
    const decision = deps.decide();
    if (decision.kind === "conflict") return { decision };
    const result = await deps.apply(decision.text);
    if (result !== "failed" || attempt >= RETRY_WAITS_MS.length) return { decision, result };
    await deps.wait(RETRY_WAITS_MS[attempt]);
  }
}
