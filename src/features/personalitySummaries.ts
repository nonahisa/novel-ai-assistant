import type { AIProvider } from "../ai/types";
import { AIError, isFatalProviderFailure } from "../ai/types";
import { resolveOutputTokensForPlanning, resolveOutputTokensForSend } from "../ai/outputLimit";
import { responseExcerptForLog, workLog } from "../core/logger";
import {
  checkPersonalitySummary,
  personalitySummaryOf,
  planPersonalitySummaries,
  type PersonalityMaterial,
} from "../core/personalitySummary";
import type { Character, CharacterIntroduction } from "../models/character";
import type { WorkEntry } from "../models/types";
import {
  buildPersonalitySummaryPrompt,
  PERSONALITY_SUMMARY_RULES,
  PERSONALITY_SUMMARY_SCHEMA,
  PERSONALITY_SUMMARY_SYSTEM_PROMPT,
  PERSONALITY_SUMMARY_TEMPERATURE,
  PERSONALITY_SUMMARY_VERSION,
} from "../prompts/personalitySummary";
import { withAiTurnProgress } from "./aiTurn";
import { callWithRateLimitWait, newRateLimitRetryState, rateLimitWaitHooks, sleepUnlessAborted } from "./rateLimitRetry";

/**
 * 性格の要約を AI に作らせる（設計書6.5.10、P-59。作者の答え D0271「抽出するたびに作ります」）。
 * 送るのは性格の記録だけで、本文は送らない
 */

const LABEL = "性格の要約";
/** 出力の実測に使う機能名（`meta.feature` と同じ） */
const FEATURE = "personality_summary";

/** 1人ぶん。検算を通らなければ undefined（理由はログへ）。AI の失敗は投げる */
export async function makePersonalitySummary(
  work: WorkEntry,
  provider: AIProvider,
  model: string,
  material: PersonalityMaterial,
  abort: AbortSignal
): Promise<CharacterIntroduction | undefined> {
  const response = await provider.generate({
    systemPrompt: PERSONALITY_SUMMARY_SYSTEM_PROMPT,
    userPrompt: buildPersonalitySummaryPrompt(work.title, material),
    model,
    temperature: PERSONALITY_SUMMARY_TEMPERATURE,
    maxOutputTokens: resolveOutputTokensForSend(provider.id, model, FEATURE),
    plannedOutputTokens: resolveOutputTokensForPlanning(provider.id, model, FEATURE),
    jsonSchema: PERSONALITY_SUMMARY_SCHEMA,
    disableThinking: true,
    signal: abort,
    // `numCtx` は渡さない。受け皿が送る量から決めて必ず明示する（実装ルール6）
    meta: { feature: FEATURE, workFolder: work.folderPath },
  });
  const checked = checkPersonalitySummary(answerIn(response.text), material, PERSONALITY_SUMMARY_RULES);
  if ("reason" in checked) {
    workLog(work.folderPath).failure(`${LABEL}：使えない答え`, {
      人物: material.name,
      理由: checked.reason,
      応答: responseExcerptForLog(response.text),
    });
    return undefined;
  }
  return personalitySummaryOf(checked.text, material, { model, promptVersion: PERSONALITY_SUMMARY_VERSION });
}

/**
 * 要約の要る人物ぶんを作る。**失敗しても投げない**——抽出の結果は、要約が作れなくても保存する。
 * 途中でやめたら、できた分だけを返す
 */
export async function summarizePersonalities(
  work: WorkEntry,
  provider: AIProvider,
  model: string,
  characters: readonly Character[]
): Promise<Map<string, CharacterIntroduction>> {
  const made = new Map<string, CharacterIntroduction>();
  const targets = planPersonalitySummaries(characters, PERSONALITY_SUMMARY_VERSION);
  if (targets.length === 0) return made;
  const log = workLog(work.folderPath);
  try {
    await withAiTurnProgress("人物の性格をまとめています", { label: "性格の要約" }, async (progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      const rateLimit = newRateLimitRetryState();
      for (const [index, { character, material }] of targets.entries()) {
        if (token.isCancellationRequested) break;
        const position = `${index + 1}/${targets.length}人目`;
        progress.report({ message: `${position}：${character.name}` });
        try {
          const summary = await callWithRateLimitWait(
            () => makePersonalitySummary(work, provider, model, material, controller.signal),
            rateLimit,
            rateLimitWaitHooks({
              sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
              report: (message) => progress.report({ message }),
              log: log.step,
              position: () => position,
            })
          );
          if (summary) made.set(character.id, summary);
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted") break;
          log.failure(LABEL, { 人物: character.name, 詳細: error instanceof Error ? error.message : String(error) });
          if (error instanceof AIError && isFatalProviderFailure(error.kind)) break;
        }
      }
    });
  } catch (error) {
    log.failure(LABEL, { 詳細: error instanceof Error ? error.message : String(error) });
  }
  log.step(`${LABEL}：${made.size}人（対象 ${targets.length}人）`);
  return made;
}

function answerIn(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as { personality?: unknown }).personality : undefined;
  } catch {
    return undefined;
  }
}
