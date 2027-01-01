import * as vscode from "vscode";
import { reportStepStopped } from "../core/suiteAiSignals";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import { AIError, isFatalProviderFailure, recoveryForAIError } from "../ai/types";
import {
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import { estimateRunTimeText } from "../ai/runTimeEstimate";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import { readMemoMarkers } from "../core/memoMarkerStore";
import { ChunkCache } from "../core/chunkCache";
import { sha1Text } from "../core/hash";
import { KeepWordStore } from "../core/keepWordStore";
import { isKeptWord } from "../models/keepWord";
import { confirmAiOf } from "../core/confirmMemory";
import { paidCostLines } from "../core/paidUsageNotice";
import { logFailure, responseExcerptForLog, useLogFile, workLog } from "../core/logger";
import { summarizeReasons } from "../core/checkRunCounts";
import type { SuiteAwareOptions } from "../core/proofreadingSuite";
import {
  findIjiDokunCandidatesInFile,
  mixedIjiDokunGroups,
  narrowIjiDokunCandidates,
  type IjiDokunCandidate,
} from "../core/ijiDokunScan";
import { IjiDokunChoiceStore } from "../core/ijiDokunChoiceStore";
import { ijiDokunGroupById } from "../core/ijiDokunTable";
import {
  ijiDokunFindingOf,
  parseIjiDokunAnswers,
  validateIjiDokunAnswers,
  type IjiDokunFinding,
} from "../core/ijiDokunValidation";
import {
  buildIjiDokunJudgePrompt,
  buildIjiDokunJudgeSchema,
  IJI_DOKUN_BATCH_SIZE,
  IJI_DOKUN_JUDGE_SYSTEM_PROMPT,
  IJI_DOKUN_JUDGE_TEMPERATURE,
  IJI_DOKUN_JUDGE_VERSION,
  type IjiDokunQuestion,
} from "../prompts/ijiDokunJudge";
import type { CheckProgress } from "../views/progress";
import { confirmRun, type ConfirmPresave } from "../views/notify";
import { confirmProviderReachable } from "./aiConnectivity";
import { withAiTurnProgress } from "./aiTurn";
import { localAiDestinationLine } from "./localAiDestination";
import {
  callWithRateLimitWait,
  newRateLimitRetryState,
  rateLimitGiveUpNote,
  rateLimitWaitHooks,
  sleepUnlessAborted,
} from "./rateLimitRetry";

/**
 * 異字同訓の使い分けの提案（設計書6.9.4、P-55）。
 *
 * 1段目（機械）が本文から組の字を送り仮名つきで拾い、2段目（AI）がその文と
 * 組の要点だけを読んで「使い分け例が示す字」を答え、検算（コード）を通ったものを
 * 提案パネルの分類「異字同訓」に並べる。**本文は書き換えない**——［適用］を
 * 押したときだけ、提案パネルの既存の道（`writeTextFilePreservingFormat`）で
 * 字だけを替える。
 *
 * **AI の割当は「推敲」を借りる**（表記ゆれの助言が「誤字脱字」を借りるのと
 * 同じ形）。推敲の仲間であり、ここだけ別の AI で動くと作者が驚く。
 */

/** 出力の実測と控えの鍵に使う機能名（`meta.feature` と同じ） */
export const IJI_DOKUN_FEATURE = "iji_dokun";

/** 確認ダイアログと記録に出す呼び名 */
const ACTION_LABEL = "異字同訓";

export interface IjiDokunIssue extends IjiDokunFinding {
  filePath: string;
  /** 控えの鍵（問い1件ごと）。提案パネルの番号にも使う */
  chunkHash: string;
}

export interface IjiDokunRunResult {
  issues: IjiDokunIssue[];
  /** 1段目で拾った文の数（AI へ送ったものと控えから読んだものの合計） */
  candidateCount: number;
  /** 検算で落とした数 */
  rejectedCount: number;
  /** 読み取れなかった・失敗した問い合わせの回数 */
  failedBatches: number;
  /** 落ちた回の失敗（終わりの知らせの、次の一手を選ぶ）。読み取れなかった答えは入らない */
  aiFailures: AIError[];
  /** **本文そのものを読めなかった話の数**（見ていない。ログに詳細） */
  unreadableEpisodes: number;
  cancelled: boolean;
}

export interface CheckIjiDokunOptions extends SuiteAwareOptions {
  /** 話を絞る。指定しなければ作品全体 */
  filePaths?: string[];
  onProgress?: CheckProgress;
  presave?: ConfirmPresave;
  /** 保存つきの確認で［実行］が選ばれた2回目。外から渡さない */
  presaved?: boolean;
}

interface LocatedCandidate {
  filePath: string;
  candidate: IjiDokunCandidate;
  /** 控えの鍵。同じ文・同じ語なら同じ答えになる */
  key: string;
}

/** 控えに置く答え。**読めた問い合わせの結果だけ**を置く（失敗は置かない） */
interface CachedAnswer {
  answer: unknown | null;
}

function keyOf(candidate: IjiDokunCandidate): string {
  return sha1Text(
    // 文の中の位置も入れる（同じ語が1文に2度あると、別の箇所の答えが当たってしまう）
    `${candidate.groupId}\u0000${candidate.kanji}\u0000${candidate.target}\u0000${candidate.sentenceOffset}\u0000${candidate.sentence}`
  );
}

/**
 * A（作品の中で字が混ざっていない組は訊かない）をかけるか。設定
 * `novelai.ijiDokun.onlyMixed`（作者の答え 2026-12-07：切り替えられるように、既定は入）。
 * 既定の true は package.json と揃える（`ijiDokunNarrowing.test.ts` が見張る）
 */
function onlyMixedIjiDokun(): boolean {
  return vscode.workspace.getConfiguration("novelai").get<boolean>("ijiDokun.onlyMixed", true);
}

interface CollectedCandidates {
  located: LocatedCandidate[];
  /** 作品の中で字が混ざっていない組だったので訊かなかった数（A） */
  unmixed: number;
  /** 作者が［この字で通す］と決めた字だったので訊かなかった数（B） */
  fixed: number;
  /** 見る対象なのに、本文を読めなかった話の数 */
  unreadableEpisodes: number;
}

async function collectCandidates(
  work: WorkEntry,
  filePaths: string[] | undefined
): Promise<CollectedCandidates> {
  const scan = await scanWork(work, { announce: !filePaths });
  const memoMarkers = await readMemoMarkers(work);
  const keepWords = await new KeepWordStore(work).loadWords();
  // 壊れていれば例外のまま上へ返す（直さず止める。実装ルール2）
  const fixedChoices = (await new IjiDokunChoiceStore(work).load()).choices;
  const isTarget = (filePath: string): boolean =>
    !filePaths ||
    filePaths.some(
      (wanted) =>
        path.resolve(wanted).toLowerCase() === path.resolve(filePath).toLowerCase()
    );
  const all: LocatedCandidate[] = [];
  // **字が混ざっているかは作品全体で数える**（範囲を1話に絞っても同じ答えにする）。
  // 手がかりの語の絞り（見る）の前で数える（`mixedIjiDokunGroups`）
  const usages: IjiDokunCandidate[] = [];
  let unreadableEpisodes = 0;
  for (const episode of scan.episodes) {
    // 競合マーカーのあるファイルは AI 処理を止める（実装ルール1）
    if (episode.hasConflictMarkers) continue;
    let text: string;
    try {
      text = (await readTextFile(episode.filePath)).text;
    } catch (error) {
      // **記録して数える。** 黙って落とすと「指摘 0件」と区別が付かない。
      // 字の混ざりを数えるためだけに読む話（対象の外）は、見ていない話に数えない
      if (isTarget(episode.filePath)) unreadableEpisodes++;
      logFailure("異字同訓：本文の読み込み", {
        ファイル: episode.filePath,
        詳細: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    usages.push(...findIjiDokunCandidatesInFile(text, memoMarkers, { ignoreQuiet: true }));
    if (!isTarget(episode.filePath)) continue;
    // 頭書き・後書き・シーンメモは本文ではない（行番号はファイルの行のまま返る）
    for (const candidate of findIjiDokunCandidatesInFile(text, memoMarkers)) {
      // 作者が「直さない」と決めた語を含むなら訊かない（推敲と同じ）
      if (isKeptWord(candidate.original, keepWords)) continue;
      all.push({ filePath: episode.filePath, candidate, key: keyOf(candidate) });
    }
  }
  const narrowed = narrowIjiDokunCandidates(
    all,
    (item) => item.candidate,
    onlyMixedIjiDokun() ? mixedIjiDokunGroups(usages) : null,
    fixedChoices
  );
  return {
    located: narrowed.kept,
    unmixed: narrowed.unmixed,
    fixed: narrowed.fixed,
    unreadableEpisodes,
  };
}

function questionsOf(batch: readonly LocatedCandidate[]): IjiDokunQuestion[] {
  return batch.flatMap((item, index) => {
    const group = ijiDokunGroupById(item.candidate.groupId);
    return group
      ? [
          {
            id: index + 1,
            sentence: item.candidate.sentence,
            sentenceOffset: item.candidate.sentenceOffset,
            target: item.candidate.target,
            kanji: item.candidate.kanji,
            group,
          },
        ]
      : [];
  });
}

export async function checkIjiDokun(
  work: WorkEntry,
  registry: AIRegistry,
  options: CheckIjiDokunOptions = {}
): Promise<IjiDokunRunResult | undefined> {
  useLogFile(work.folderPath);
  const log = workLog(work.folderPath);

  const resolved = await ensureConfigured(registry, "proofread");
  if (!resolved) return undefined;
  const { provider, model } = resolved;

  let collected: CollectedCandidates;
  try {
    collected = await collectCandidates(work, options.filePaths);
  } catch (error) {
    // 「この字で通す」の控えが壊れているなど。直さずに止め、場所を見せる（実装ルール2）
    const detail = error instanceof Error ? error.message : String(error);
    log.failure(ACTION_LABEL, { 理由: "材料を読めません", 詳細: detail });
    void vscode.window.showErrorMessage(`異字同訓の確認を始められませんでした。${detail}`);
    return undefined;
  }
  const { located } = collected;
  if (collected.unmixed > 0 || collected.fixed > 0) {
    log.step(
      `異字同訓：訊かなかった語 字が混ざっていない組 ${collected.unmixed}件・` +
        `「この字で通す」 ${collected.fixed}件`
    );
  }
  if (located.length === 0) {
    // 知らせは出さない。呼ぶ側の完了の知らせが「指摘 0件」と言う（まとめ実行の途中で
    // 窓を出して止めない）
    log.step("異字同訓：使い分けを確かめる語が本文にありませんでした（AI は呼んでいません）");
    return {
      issues: [],
      candidateCount: 0,
      rejectedCount: 0,
      failedBatches: 0,
      aiFailures: [],
      unreadableEpisodes: collected.unreadableEpisodes,
      cancelled: false,
    };
  }

  const cache = new ChunkCache(work);
  await cache.load();
  const cacheKeyBase = {
    feature: IJI_DOKUN_FEATURE,
    promptVersion: IJI_DOKUN_JUDGE_VERSION,
    providerId: provider.id,
    model,
  };
  const pending = located.filter((item) => cache.get(item.key, cacheKeyBase) === undefined);
  const batches: LocatedCandidate[][] = [];
  for (let at = 0; at < pending.length; at += IJI_DOKUN_BATCH_SIZE) {
    batches.push(pending.slice(at, at + IJI_DOKUN_BATCH_SIZE));
  }

  const presaveCount = options.presave?.count ?? 0;
  if (batches.length > 0 || presaveCount > 0) {
    if (!(await confirmProviderReachable(provider, ACTION_LABEL, model))) {
      return undefined;
    }
    const detail = [
      `使い分けを確認する文 ${located.length}件のうち ${pending.length}件を、` +
        `${batches.length}回に分けて AI に問い合わせます（確認済み ${located.length - pending.length}件はスキップ）。`,
      estimateRunTimeText({
        providerId: provider.id,
        model,
        feature: IJI_DOKUN_FEATURE,
        count: batches.length,
        unit: "回",
      }),
      "",
      "送るのは該当する文と使い分けの要点だけです。本文全体は送りません。",
      "本文は書き換えません。 指摘を1件ずつ確認して適用します。",
      localAiDestinationLine(provider.id),
      provider.isPaid ? `\n${paidCostLines(provider.displayName).join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    if (options.suiteConfirmed) {
      log.step(`異字同訓：まとめ実行のため確認を省略\n${detail}`);
    } else if (!options.presaved) {
      const confirmed = await confirmRun(`${work.title} の異字同訓の確認を行います。`, "実行", {
        detail,
        remember: { id: "ai.run.checkIjiDokun", ai: confirmAiOf(provider, model) },
        work,
        presave: options.presave,
      });
      if (!confirmed) return undefined;
      // 保存した。読んだ本文は保存前のものなので、初めから読み直す
      if (presaveCount > 0) {
        return checkIjiDokun(work, registry, {
          ...options,
          presave: undefined,
          presaved: true,
        });
      }
    }
  }

  log.step(
    `異字同訓を開始: ${work.title} / ${provider.displayName} / ${model} / ` +
      `${located.length}文（送る ${pending.length}文・${batches.length}回） / v${IJI_DOKUN_JUDGE_VERSION}`
  );

  const plannedOutputTokens = resolveOutputTokensForPlanning(provider.id, model, IJI_DOKUN_FEATURE);
  const sendOutputTokens = resolveOutputTokensForSend(provider.id, model, IJI_DOKUN_FEATURE);

  let failedBatches = 0;
  const aiFailures: AIError[] = [];
  let cancelled = false;
  const rejectedReasons: string[] = [];

  // **ほかの一括処理と重ならないよう、実行の札を取る**（設計書6.76。推敲と同じ）。
  // まとめ実行から呼ばれたら札はあちらが持っているので取らない（取ると自分を待つ）
  await withAiTurnProgress(
    "異字同訓を確認しています",
    {
      // 待ち表示に出る名前。文字のまま書く（札の配り先の試験がこの字を読む）
      label: "異字同訓",
      onCancelled: () => (cancelled = true),
      alreadyHeld: options.suiteHoldsRun,
    },
    async (progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => controller.abort());
      // **レート上限は、示された時間だけ待って同じ回をやり直す**（`rateLimitRetry.ts`。
      // さくらは毎分の上限が低く、1回ずつ送っても2回目から当たる。推敲と同じ形）
      const rateLimit = newRateLimitRetryState();
      for (let index = 0; index < batches.length; index++) {
        if (token.isCancellationRequested) {
          cancelled = true;
          break;
        }
        const batch = batches[index];
        progress.report({ message: `${index + 1}/${batches.length}回目` });
        options.onProgress?.(index, batches.length);
        const questions = questionsOf(batch);
        let text: string;
        try {
          const response = await callWithRateLimitWait(
            () =>
              provider.generate({
            systemPrompt: IJI_DOKUN_JUDGE_SYSTEM_PROMPT,
            userPrompt: buildIjiDokunJudgePrompt({ questions }),
            model,
            // 判断であって創作ではない
            temperature: IJI_DOKUN_JUDGE_TEMPERATURE,
            maxOutputTokens: sendOutputTokens,
            plannedOutputTokens,
            jsonSchema: buildIjiDokunJudgeSchema(questions),
            disableThinking: true,
            signal: controller.signal,
            // **`numCtx` は渡さない。** 送るのは文20件ほどなので、受け皿（Ollama は
            // `decideNumCtx`）が送る量から num_ctx を決めて必ず明示する（実装ルール6。
            // 表記ゆれの助言 `notationAdvice.ts` と同じ）
            meta: { feature: IJI_DOKUN_FEATURE, workFolder: work.folderPath },
              }),
            rateLimit,
            rateLimitWaitHooks({
              sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
              report: (message) => progress.report({ message }),
              log: log.step,
              position: () => `${index + 1}/${batches.length}回目`,
            })
          );
          if (response.truncated) {
            failedBatches++;
            log.failure(ACTION_LABEL, { 回: index + 1, 理由: "答えが途中で切れました" });
            continue;
          }
          text = response.text;
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted") {
            cancelled = true;
            break;
          }
          failedBatches++;
          // 本文は捨てない。通知に出さなくても、ログには残す（実装ルール5）
          log.failure(ACTION_LABEL, {
            回: index + 1,
            詳細: error instanceof Error ? error.message : String(error),
          });
          if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
            // まとめ実行の段なら「途中で止まった」と渡す（設計書6.120.7）。
            // 異字同訓は推敲の割り当てを借りるので、段の範囲も "proofread"
            reportStepStopped("proofread", error, resolved.provider.displayName);
            void vscode.window.showErrorMessage(
              `異字同訓の確認を止めました。${rateLimitGiveUpNote(rateLimit)}${recoveryForAIError(error)}`
            );
            // 次の一手はもう言ったので、終わりの知らせでは重ねない
            aiFailures.length = 0;
            break;
          }
          if (error instanceof AIError) aiFailures.push(error);
          continue;
        }

        const answers = parseIjiDokunAnswers(text);
        if (!answers) {
          failedBatches++;
          log.failure(ACTION_LABEL, {
            回: index + 1,
            理由: "答えを読み取れません",
            応答: responseExcerptForLog(text),
          });
          continue;
        }
        // 読めた答えだけを控える。答えの無い問いは「そのまま」と同じ扱い（null）
        for (const [position, item] of batch.entries()) {
          const answer = answers.find(
            (raw) =>
              typeof raw === "object" &&
              raw !== null &&
              (raw as { id?: unknown }).id === position + 1
          );
          await cache.set(item.key, cacheKeyBase, { answer: answer ?? null } satisfies CachedAnswer);
        }
        // 範囲外の番号・同じ番号の二度目は、控えへ入らないので、ここで数える
        const check = validateIjiDokunAnswers(
          answers,
          batch.map((item) => item.candidate)
        );
        for (const rejected of check.rejected) rejectedReasons.push(rejected.reason);
      }
      await cache.save();
    }
  );

  // **控えから組み立て直す**（送った分も、前回の分も同じ道）。検算は毎回通す
  const issues: IjiDokunIssue[] = [];
  for (const item of located) {
    const cached = cache.get(item.key, cacheKeyBase) as CachedAnswer | undefined;
    if (!cached || cached.answer === null) continue;
    // 控えの答えの番号は送ったときの位置なので、1件ずつ番号を1に直して検算する
    const answer =
      typeof cached.answer === "object" ? { ...(cached.answer as object), id: 1 } : cached.answer;
    const check = validateIjiDokunAnswers([answer], [item.candidate]);
    for (const accepted of check.accepted) {
      issues.push({ ...ijiDokunFindingOf(accepted), filePath: item.filePath, chunkHash: item.key });
    }
  }

  if (rejectedReasons.length > 0) {
    log.step(`異字同訓：検算で落とした ${rejectedReasons.length}件（${summarizeReasons(rejectedReasons)}）`);
  }

  return {
    issues,
    candidateCount: located.length,
    rejectedCount: rejectedReasons.length,
    failedBatches,
    aiFailures,
    unreadableEpisodes: collected.unreadableEpisodes,
    cancelled,
  };
}
