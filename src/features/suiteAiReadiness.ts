import { runSetupWizard, type AIRegistry } from "../ai/registry";
import type { ProofreadingCheck } from "../core/proofreadingSuite";
import { canRunProcesses } from "../core/runtime";
import { withProgress } from "../views/progress";
import { localStartLabel, startOllamaWithProgress } from "./aiConnectivity";
import { checkProvidersInUse } from "./aiReachabilityWatch";
import { ASSIGNED_FEATURE, type SuiteAiBlock, type SuiteAiDeps } from "./proofreadingSuite";

/**
 * 校正のまとめ実行が AI の登録簿に頼む所の実物（設計書6.120.7）。
 *
 * まとめ実行（`features/proofreadingSuite.ts`）は登録簿を直に引かず、ここを
 * 差し込まれて使う——試験で差し替えるため。
 */
export function suiteAiDeps(registry: AIRegistry): SuiteAiDeps {
  return {
    async check(checks: readonly ProofreadingCheck[]): Promise<readonly SuiteAiBlock[]> {
      /*
        **5分の間あけを待たずに確かめ直す**（灰色の覚えが古いまま「使えない」と
        言わない。鍵を直した直後も同じ）。確かめはモデルの一覧を読むだけで、
        文章は送らない（設計書6.120.2。料金は出ない）。手元の AI の宛先が PC の
        外でまだ［送る］と答えていなければ確かめない（未確かめ＝黒のまま走らせ、
        機能の側が今までどおり訊く）
      */
      const ids = new Set<string>();
      for (const check of checks) {
        const feature = ASSIGNED_FEATURE[check.id];
        const resolved = feature ? registry.resolve(feature) : undefined;
        if (resolved) ids.add(resolved.provider.id);
      }
      if (ids.size > 0) {
        await withProgress("AIに届くか確かめています…", () =>
          checkProvidersInUse(registry, true, ids)
        );
      }
      return checks.flatMap((check): SuiteAiBlock[] => {
        const feature = ASSIGNED_FEATURE[check.id];
        if (!feature) return [];
        const reason = registry.grayReasonOf(feature);
        if (!reason) return [];
        return [
          {
            id: check.id,
            reason,
            aiName: registry.resolve(feature)?.provider.displayName,
          },
        ];
      });
    },
    async fix(reason) {
      // 届かないは設定の窓では直らない（起動か接続先）。押されたら確かめ直すだけ
      if (reason === "unreachable") return;
      await runSetupWizard(registry);
    },
    async startLabel(blocks) {
      /*
        **起こせるのは手元の Ollama だけ**（作者の答え 2026-12-06。まとめ実行の外の
        ［Ollamaを起動］と同じ部品）。ブラウザ版は外のプロセスを起こせないので、
        宛先を確かめる部品（Node 専用）を読み込む前に断る（実装ルール7）
      */
      if (!canRunProcesses()) return undefined;
      const reachesOllama = blocks.some((block) => {
        if (block.reason !== "unreachable") return false;
        const feature = ASSIGNED_FEATURE[block.id];
        return feature ? registry.resolve(feature)?.provider.id === "ollama" : false;
      });
      if (!reachesOllama) return undefined;
      // 宛先が PC の外なら undefined（押しても必ず失敗する）
      return localStartLabel("ollama");
    },
    start: () => startOllamaWithProgress(),
    stepScope(check) {
      const feature = ASSIGNED_FEATURE[check.id];
      const resolved = feature ? registry.resolve(feature) : undefined;
      return {
        features: feature ? [feature] : [],
        providerIds: resolved ? [resolved.provider.id] : [],
        aiName: resolved?.provider.displayName,
      };
    },
  };
}
