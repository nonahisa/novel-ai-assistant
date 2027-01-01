import { runSetupWizard, type AIRegistry, type AssignableFeature } from "../ai/registry";
import type { ProofreadingCheckId } from "../core/proofreadingSuite";
import { canRunProcesses } from "../core/runtime";
import { withProgress } from "../views/progress";
import { localStartLabel, startOllamaWithProgress } from "./aiConnectivity";
import { checkProvidersInUse } from "./aiReachabilityWatch";
import { ASSIGNED_FEATURE } from "./proofreadingSuite";
import type { SuiteAiBlock, SuiteAiDeps, SuiteAiItem } from "./suiteAiRun";

/**
 * まとめて走らせる操作が AI の登録簿に頼む所の実物（設計書6.120.7）。
 *
 * 校正のまとめ実行（`features/proofreadingSuite.ts`）と支援機能全工程実行
 * （`features/finishNewWork.ts`）は登録簿を直に引かず、ここを差し込まれて使う——
 * 試験で差し替えるため。
 *
 * @param assigned 段の id から機能の割り当てを引く表。省けば校正のまとめ実行の表。
 *   全工程実行は資料・あらすじの段も持つので、自分の表（`FINISH_ASSIGNED_FEATURE`）
 *   を渡す。**表に無い段は確かめず、範囲も空になる**（知らせが出たままになる）ので、
 *   表と命令の関所が同じ機能を見ることは `suiteGateFeatures.test.ts` が見張る
 */
export function suiteAiDeps<Id extends string = ProofreadingCheckId>(
  registry: AIRegistry,
  assigned: Readonly<Record<string, AssignableFeature>> = ASSIGNED_FEATURE
): SuiteAiDeps<Id> {
  const featureOf = (id: string): AssignableFeature | undefined => assigned[id];
  return {
    async check(items: readonly SuiteAiItem<Id>[]): Promise<readonly SuiteAiBlock<Id>[]> {
      /*
        **5分の間あけを待たずに確かめ直す**（灰色の覚えが古いまま「使えない」と
        言わない。鍵を直した直後も同じ）。確かめはモデルの一覧を読むだけで、
        文章は送らない（設計書6.120.2。料金は出ない）。手元の AI の宛先が PC の
        外でまだ［送る］と答えていなければ確かめない（未確かめ＝黒のまま走らせ、
        機能の側が今までどおり訊く）
      */
      const ids = new Set<string>();
      for (const item of items) {
        const feature = featureOf(item.id);
        const resolved = feature ? registry.resolve(feature) : undefined;
        if (resolved) ids.add(resolved.provider.id);
      }
      if (ids.size > 0) {
        await withProgress("AIに接続できるか確認しています…", () =>
          checkProvidersInUse(registry, true, ids)
        );
      }
      return items.flatMap((item): SuiteAiBlock<Id>[] => {
        const feature = featureOf(item.id);
        if (!feature) return [];
        const reason = registry.grayReasonOf(feature);
        if (!reason) return [];
        return [
          {
            id: item.id,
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
        const feature = featureOf(block.id);
        return feature ? registry.resolve(feature)?.provider.id === "ollama" : false;
      });
      if (!reachesOllama) return undefined;
      // 宛先が PC の外なら undefined（押しても必ず失敗する）
      return localStartLabel("ollama");
    },
    start: () => startOllamaWithProgress(),
    stepScope(item) {
      const feature = featureOf(item.id);
      const resolved = feature ? registry.resolve(feature) : undefined;
      return {
        features: feature ? [feature] : [],
        providerIds: resolved ? [resolved.provider.id] : [],
        aiName: resolved?.provider.displayName,
      };
    },
  };
}
