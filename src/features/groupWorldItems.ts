import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import type { AIRegistry } from "../ai/registry";
import { ensureConfigured } from "../ai/registry";
import { AIError, isFatalProviderFailure, recoveryForAIError } from "../ai/types";
import { resolveOutputTokensForPlanning, resolveOutputTokensForSend } from "../ai/outputLimit";
import { estimateRunTimeText } from "../ai/runTimeEstimate";
import { createWorldStore } from "../core/abilityStore";
import { confirmAiOf } from "../core/confirmMemory";
import { responseExcerptForLog, useLogFile, workLog } from "../core/logger";
import { paidCostLines } from "../core/paidUsageNotice";
import {
  currentWorldGroupProposals,
  planWorldGrouping,
  readWorldGroupingAnswer,
  settleWorldGroupProposals,
  worldGroupHeadings,
  type WorldGroupProposal,
} from "../core/worldGrouping";
import { readWorldGroupDraft, writeWorldGroupDraft } from "../core/worldGroupDraftStore";
import {
  buildWorldGroupingPrompt,
  WORLD_GROUPING_SCHEMA,
  WORLD_GROUPING_SYSTEM_PROMPT,
  WORLD_GROUPING_TEMPERATURE,
  WORLD_GROUPING_VERSION,
} from "../prompts/worldGrouping";
import { confirmRun } from "../views/notify";
import { confirmProviderReachable } from "./aiConnectivity";
import { withAiTurnProgress } from "./aiTurn";
import { showLoadErrorNotice } from "./duplicateIdRepair";
import { localAiDestinationLine } from "./localAiDestination";
import {
  callWithRateLimitWait,
  newRateLimitRetryState,
  rateLimitGiveUpNote,
  rateLimitWaitHooks,
  sleepUnlessAborted,
} from "./rateLimitRetry";

/**
 * 世界観の項目を、題材ごとのまとまりに分ける案を作る（設計書6.5.14、P-58。作者の答え 2026-12-29、D0176②）。
 *
 * 作るのは案だけで、**設定資料には何も書かない。** 作者が設定資料パネルで組を見て選んだ分だけ、
 * 項目にまとまりの名前が付く。
 *
 * **AI の割当は「設定資料の抽出」を借りる**（同じ資料を作る仕事）
 */

/** 出力の実測に使う機能名（`meta.feature` と同じ） */
const FEATURE = "world_grouping";
const LABEL = "世界観まとめ";

export interface WorldGroupingRunResult {
  /** 作者に見せる案の数。`waiting` は、前に作ってまだ選んでいない案があったので、AI に訊かなかった */
  proposals: number;
  waiting: boolean;
  failed: number;
  aiFailures: AIError[];
  cancelled: boolean;
}

export async function groupWorldItems(work: WorkEntry, registry: AIRegistry): Promise<WorldGroupingRunResult | undefined> {
  useLogFile(work.folderPath);
  const log = workLog(work.folderPath);
  const loaded = await createWorldStore(work).loadAll();
  if (loaded.errors.length > 0) {
    showLoadErrorNotice(
      work,
      "error",
      `読み込めない世界観の資料が${loaded.errors.length}件あるため、まとめていません。先に直してください。`,
      loaded.errors
    );
    return undefined;
  }
  const items = loaded.records;
  const draft = await readWorldGroupDraft(work);
  const waiting = currentWorldGroupProposals(draft.proposals, items);
  if (waiting.length > 0) {
    return { proposals: waiting.length, waiting: true, failed: 0, aiFailures: [], cancelled: false };
  }
  const batches = planWorldGrouping(items);
  if (batches.length === 0) {
    void vscode.window.showInformationMessage(
      "まとめる項目はありません。AIが作り、まだどのまとまりにも入っていない世界観の項目が対象です。"
    );
    return undefined;
  }

  const resolved = await ensureConfigured(registry, "extract");
  if (!resolved) return undefined;
  const { provider, model } = resolved;
  if (!(await confirmProviderReachable(provider, LABEL, model))) return undefined;

  const count = batches.reduce((sum, batch) => sum + batch.items.length, 0);
  const detail = [
    `世界観の${count}件を、題材ごとに分ける案を作ります。AI に${batches.length}回問い合わせます。`,
    estimateRunTimeText({ providerId: provider.id, model, feature: FEATURE, count: batches.length, unit: "回" }),
    "",
    "送るのは項目の名前と、内容の初めの60字です。本文は送りません。",
    "設定資料は、案を見て選ぶまで変わりません。",
    localAiDestinationLine(provider.id),
    provider.isPaid ? `\n${paidCostLines(provider.displayName).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const confirmed = await confirmRun(`${work.title} の世界観をまとめる案を作ります。`, "実行", {
    detail,
    remember: { id: "ai.run.groupWorldItems", ai: confirmAiOf(provider, model) },
    work,
  });
  if (!confirmed) return undefined;

  log.step(`${LABEL}を開始: ${work.title} / ${provider.displayName} / ${model} / ${count}件 / v${WORLD_GROUPING_VERSION}`);
  const plannedOutputTokens = resolveOutputTokensForPlanning(provider.id, model, FEATURE);
  const maxOutputTokens = resolveOutputTokensForSend(provider.id, model, FEATURE);
  const result: WorldGroupingRunResult = { proposals: 0, waiting: false, failed: 0, aiFailures: [], cancelled: false };
  const found: WorldGroupProposal[] = [];

  await withAiTurnProgress(
    "世界観をまとめる案を作っています",
    { label: "世界観まとめ", onCancelled: () => (result.cancelled = true) },
    async (progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      const rateLimit = newRateLimitRetryState();
      for (const [index, batch] of batches.entries()) {
        if (token.isCancellationRequested) {
          result.cancelled = true;
          break;
        }
        const position = `${index + 1}/${batches.length}回目`;
        progress.report({ message: position });
        // 同じ分類を何回かに分けたとき、前の回の見出しを渡して名前をそろえる
        const headings = [
          ...new Set([
            ...worldGroupHeadings(items, batch.category),
            ...found.filter((one) => one.category === batch.category).map((one) => one.heading),
          ]),
        ];
        try {
          const response = await callWithRateLimitWait(
            () =>
              provider.generate({
                systemPrompt: WORLD_GROUPING_SYSTEM_PROMPT,
                userPrompt: buildWorldGroupingPrompt(work.title, batch, headings),
                model,
                temperature: WORLD_GROUPING_TEMPERATURE,
                maxOutputTokens,
                plannedOutputTokens,
                jsonSchema: WORLD_GROUPING_SCHEMA,
                disableThinking: true,
                signal: controller.signal,
                // `numCtx` は渡さない。受け皿が送る量から決めて必ず明示する（実装ルール6）
                meta: { feature: FEATURE, workFolder: work.folderPath },
              }),
            rateLimit,
            rateLimitWaitHooks({
              sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
              report: (message) => progress.report({ message }),
              log: log.step,
              position: () => position,
            })
          );
          const answer = parsed(response.text);
          if (answer === undefined) {
            result.failed++;
            log.failure(`${LABEL}：読めない答え`, { 回: position, 応答: responseExcerptForLog(response.text) });
            continue;
          }
          found.push(...readWorldGroupingAnswer(answer, batch));
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted") {
            result.cancelled = true;
            break;
          }
          result.failed++;
          log.failure(LABEL, { 回: position, 詳細: error instanceof Error ? error.message : String(error) });
          if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
            void vscode.window.showErrorMessage(
              `世界観をまとめる案を作るのを止めました。${rateLimitGiveUpNote(rateLimit)}${recoveryForAIError(error)}`
            );
            result.aiFailures.length = 0;
            break;
          }
          if (error instanceof AIError) result.aiFailures.push(error);
        }
      }
    }
  );

  // **待つ間に変わった資料と照らす。** 途中で止めても、できた分の案は残す
  const now = (await createWorldStore(work).loadAll()).records;
  const latest = await readWorldGroupDraft(work);
  const proposals = settleWorldGroupProposals(found, now, latest.declined);
  if (proposals.length > 0) await writeWorldGroupDraft(work, { ...latest, proposals });
  result.proposals = proposals.length;
  return result;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
