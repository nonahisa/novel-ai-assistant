import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import type { AIRegistry } from "../ai/registry";
import { ensureConfigured } from "../ai/registry";
import { AIError, isFatalProviderFailure, recoveryForAIError } from "../ai/types";
import { resolveOutputTokensForPlanning, resolveOutputTokensForSend } from "../ai/outputLimit";
import { estimateRunTimeText } from "../ai/runTimeEstimate";
import {
  checkIntroduction,
  introductionChoices,
  planIntroductions,
  withIntroduction,
  type IntroductionPlan,
} from "../core/characterIntroduction";
import { describeDecisionBlockedByLoadErrors } from "../core/characterPairDecision";
import { CharacterStore } from "../core/characterStore";
import { confirmAiOf } from "../core/confirmMemory";
import { logFailure, responseExcerptForLog, useLogFile, workLog } from "../core/logger";
import { paidCostLines } from "../core/paidUsageNotice";
import {
  buildCharacterIntroductionPrompt,
  CHARACTER_INTRODUCTION_RULES,
  CHARACTER_INTRODUCTION_SCHEMA,
  CHARACTER_INTRODUCTION_SYSTEM_PROMPT,
  CHARACTER_INTRODUCTION_TEMPERATURE,
  CHARACTER_INTRODUCTION_VERSION,
} from "../prompts/characterIntroduction";
import { confirmRun, whenNoticePicked } from "../views/notify";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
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
 * 人物の紹介文を「何者か」の1つにまとめる（設計書6.18、P-57。作者の答え 2026-12-29、D0176①）。
 *
 * 1人に1回、話ごとの紹介（変化の記録）だけを AI に読ませる。本文は送らない。検算を通った答えだけを、
 * いまの紹介とは別の欄に置く。通らなければ何も書かず、今までの紹介のままにする。
 *
 * **AI の割当は「設定資料の抽出」を借りる**（同じ資料を作る仕事）
 */

/** 出力の実測に使う機能名（`meta.feature` と同じ） */
const FEATURE = "character_introduction";

export interface IntroductionRunResult {
  made: number;
  /** 前にまとめたまま、材料が変わっていない人数 */
  upToDate: number;
  /** 答えが検算を通らなかった人数。紹介は前のまま */
  rejected: number;
  /** AI の失敗・保存できなかった人数 */
  failed: number;
  aiFailures: AIError[];
  cancelled: boolean;
}

export async function summarizeIntroductions(
  work: WorkEntry,
  registry: AIRegistry,
  /** 使う・使わないを入れ替えたあと。開いている画面を読み直す */
  onChanged: () => Promise<void>
): Promise<IntroductionRunResult | undefined> {
  useLogFile(work.folderPath);
  const log = workLog(work.folderPath);

  const store = new CharacterStore(work);
  const loaded = await store.loadAll();
  const blocked = describeDecisionBlockedByLoadErrors(loaded.errors);
  if (blocked) {
    showLoadErrorNotice(work, "error", blocked, loaded.errors);
    return undefined;
  }
  const plan: IntroductionPlan = planIntroductions(loaded.characters, CHARACTER_INTRODUCTION_VERSION);
  const { targets, upToDate } = plan;
  if (targets.length === 0) {
    // まとめ終わっているなら、使う人物を選ぶ窓を開く（知らせを閉じたあとでも、もう一度押せば選べる）
    if (introductionChoices(loaded.characters).length > 0) {
      if (await reviewIntroductions(work)) await onChanged();
    } else {
      void vscode.window.showInformationMessage(
        "まとめる人物はいません。話ごとに違う紹介が2つ以上ある人物が対象です。"
      );
    }
    return undefined;
  }

  const resolved = await ensureConfigured(registry, "extract");
  if (!resolved) return undefined;
  const { provider, model } = resolved;
  if (!(await confirmProviderReachable(provider, "人物紹介まとめ", model))) return undefined;

  const detail = [
    `${targets.length}人の紹介をまとめます。1人に1回、AI に訊きます` +
      `${upToDate > 0 ? `（変わっていない ${upToDate}人は飛ばします）` : ""}。`,
    estimateRunTimeText({
      providerId: provider.id,
      model,
      feature: FEATURE,
      count: targets.length,
      unit: "回",
    }),
    "",
    "送るのは話ごとの紹介だけです。本文は送りません。",
    "あなたが直した人物の紹介は変えません。",
    localAiDestinationLine(provider.id),
    provider.isPaid ? `\n${paidCostLines(provider.displayName).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const confirmed = await confirmRun(`${work.title} の人物の紹介をまとめます。`, "実行", {
    detail,
    remember: { id: "ai.run.summarizeIntroductions", ai: confirmAiOf(provider, model) },
    work,
  });
  if (!confirmed) return undefined;

  log.step(
    `人物紹介まとめを開始: ${work.title} / ${provider.displayName} / ${model} / ${targets.length}人 / ` +
      `v${CHARACTER_INTRODUCTION_VERSION}`
  );
  const plannedOutputTokens = resolveOutputTokensForPlanning(provider.id, model, FEATURE);
  const maxOutputTokens = resolveOutputTokensForSend(provider.id, model, FEATURE);
  const result: IntroductionRunResult = {
    made: 0,
    upToDate,
    rejected: 0,
    failed: 0,
    aiFailures: [],
    cancelled: false,
  };

  await withAiTurnProgress(
    "人物の紹介をまとめています",
    { label: "人物紹介まとめ", onCancelled: () => (result.cancelled = true) },
    async (progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      const rateLimit = newRateLimitRetryState();
      for (const [index, { character, material }] of targets.entries()) {
        if (token.isCancellationRequested) {
          result.cancelled = true;
          break;
        }
        const position = `${index + 1}/${targets.length}人目`;
        progress.report({ message: `${position}：${character.name}` });
        let text: string;
        try {
          const response = await callWithRateLimitWait(
            () =>
              provider.generate({
                systemPrompt: CHARACTER_INTRODUCTION_SYSTEM_PROMPT,
                userPrompt: buildCharacterIntroductionPrompt(work.title, material),
                model,
                temperature: CHARACTER_INTRODUCTION_TEMPERATURE,
                maxOutputTokens,
                plannedOutputTokens,
                jsonSchema: CHARACTER_INTRODUCTION_SCHEMA,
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
          text = response.text;
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted") {
            result.cancelled = true;
            break;
          }
          result.failed++;
          log.failure("人物紹介まとめ", {
            人物: character.name,
            詳細: error instanceof Error ? error.message : String(error),
          });
          if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
            void vscode.window.showErrorMessage(
              `人物の紹介のまとめを止めました。${rateLimitGiveUpNote(rateLimit)}${recoveryForAIError(error)}`
            );
            result.aiFailures.length = 0;
            break;
          }
          if (error instanceof AIError) result.aiFailures.push(error);
          continue;
        }

        const checked = checkIntroduction(introductionIn(text), material, CHARACTER_INTRODUCTION_RULES);
        if ("reason" in checked) {
          result.rejected++;
          log.failure("人物紹介まとめ：使えない答え", {
            人物: character.name,
            理由: checked.reason,
            応答: responseExcerptForLog(text),
          });
          continue;
        }
        try {
          // **読んだあとに変わっていたら書かない**（`update` が控えのハッシュと照らして投げる）。
          // 待つ間に作者が紹介を直していれば、その人物は次の回に任せる
          await store.update(
            withIntroduction(character, checked.text, material, {
              model,
              promptVersion: CHARACTER_INTRODUCTION_VERSION,
            })
          );
          result.made++;
        } catch (error) {
          result.failed++;
          logFailure("人物紹介まとめ：保存できませんでした", {
            人物: character.name,
            詳細: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  );
  return result;
}

const REVIEW_BUTTON = "前後を見て選ぶ";

/**
 * 終わりの知らせに［前後を見て選ぶ］を付ける。押されるのを待たない（待つと操作の札を持ったままになる）。
 * 窓は自分からは開かない（AI を待つ間に書いている原稿から、キーを取らないため）
 */
export function offerIntroductionReview(
  work: WorkEntry,
  message: string,
  onChanged: () => Promise<void>
): void {
  whenNoticePicked(
    vscode.window.showInformationMessage(message, REVIEW_BUTTON),
    async (picked) => {
      if (picked === REVIEW_BUTTON && (await reviewIntroductions(work))) await onChanged();
    },
    { label: "人物紹介まとめ", workFolder: work.folderPath }
  );
}

/**
 * まとめる前と後を並べ、使う人物を選んでもらう。変えたら true。まだ選んでいない人は、印を付けて出す
 */
export async function reviewIntroductions(work: WorkEntry): Promise<boolean> {
  const store = new CharacterStore(work);
  const choices = introductionChoices((await store.loadAll()).characters);
  if (choices.length === 0) return false;
  const picked = await showQuickPickKeepingFocus(
    choices.map((choice) => ({
      label: choice.character.name,
      description: `後：${choice.after}`,
      detail: `前：${choice.before}`,
      picked: choice.use !== "declined",
      choice,
    })),
    {
      canPickMany: true,
      title: "まとめた紹介を使う人物",
      placeHolder: "前の紹介のままにする人のチェックを外して、OKを押してください",
      matchOnDescription: true,
      ignoreFocusOut: true,
    }
  );
  if (!picked) return false;
  const using = new Set(picked.map((item) => item.choice.character.id));
  let changed = 0;
  const failed: string[] = [];
  for (const { character, use } of choices) {
    const introductionUse = using.has(character.id) ? "used" : "declined";
    if (use === introductionUse) continue;
    try {
      await store.update({ ...character, introductionUse });
      changed++;
    } catch (error) {
      failed.push(character.name);
      logFailure("人物紹介まとめ：使う・使わないの保存", {
        人物: character.name,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (failed.length > 0) {
    void vscode.window.showWarningMessage(
      `${failed.join("、")}の紹介は変えられませんでした。人物の資料が、選んでいる間に変わったようです。もう一度実行してください。`
    );
  }
  return changed > 0;
}

function introductionIn(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as { introduction?: unknown }).introduction
      : undefined;
  } catch {
    return undefined;
  }
}
