import { confirmAiOf } from "../core/confirmMemory";
import { noBodyNotice } from "../core/unreadableFolders";
import { reportStepStopped } from "../core/suiteAiSignals";
import { readMemoMarkers } from "../core/memoMarkerStore";
import { targetsFor, toBrief } from "../core/foreshadowTargets";
import * as vscode from "vscode";
import { showLoadErrorNotice } from "./duplicateIdRepair";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import type { Foreshadow } from "../models/foreshadow";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import {
  AIError,
  isFatalProviderFailure,
  recoveryForAIError,
} from "../ai/types";
import {
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import {
  describeChunkScope,
  mergeAdjacentChunks,
  splitMergedChunk,
  type Chunk,
} from "../core/chunker";
import { chunksOfEpisodeFile } from "../core/episodeChunks";
import { ChunkCache } from "../core/chunkCache";
import { measureParts } from "../core/usageLog";
import {
  describeChunkSettings,
  readChunkSettings,
  resolveModelInfoOrWarn,
} from "./chunkSettings";
import { isContextOverflow, retryOnOverflow } from "./chunkRetry";
import {
  callWithRateLimitWait,
  newRateLimitRetryState,
  rateLimitGiveUpNote,
  rateLimitWaitHooks,
  sleepUnlessAborted,
  type RateLimitRetryHooks,
} from "./rateLimitRetry";
import { formatChapterLabel } from "../core/episodeLabel";
import { readWorkFormat } from "../core/workFormatStore";
import {
  addForeshadow,
  createForeshadowStore,
  saveOrUpdateForeshadow,
} from "../core/foreshadowStore";
import {
  buildForeshadowDetectPrompt,
  FORESHADOW_DETECT_SCHEMA,
  FORESHADOW_DETECT_SYSTEM_PROMPT,
  FORESHADOW_DETECT_TEMPERATURE,
  FORESHADOW_DETECT_VERSION,
} from "../prompts/foreshadowDetect";
import {
  buildForeshadowResolvePrompt,
  FORESHADOW_RESOLVE_SCHEMA,
  FORESHADOW_RESOLVE_SYSTEM_PROMPT,
  FORESHADOW_RESOLVE_TEMPERATURE,
  FORESHADOW_RESOLVE_VERSION,
} from "../prompts/foreshadowResolve";
import {
  openForeshadowsFingerprint,
  parseForeshadowDetectResult,
  parseForeshadowResolveResult,
  validateForeshadowCandidates,
  describeRejectReasons,
  validateForeshadowResolutions,
  type AcceptedForeshadowCandidate,
  type AcceptedForeshadowResolution,
  type KnownForeshadow,
} from "../core/foreshadowValidation";
import {
  describeProposalVerdictLog,
  type RecordUpdateVerdict,
} from "../core/recordUpdateLog";
import {
  startRunEta,
  type CheckProgress,
} from "../views/progress";
import { estimateRunTimeText } from "../ai/runTimeEstimate";
import type { SuiteAwareOptions } from "../core/proofreadingSuite";
import { withAiTurnProgress } from "./aiTurn";
import { concurrentChunksFor, runOrderedQueue } from "../core/parallelChunks";
import { confirmProviderReachable } from "./aiConnectivity";
import { paidCostLines } from "../core/paidUsageNotice";
import { confirmRun } from "../views/notify";
import {
  logFailure,
  responseExcerptForLog,
  useLogFile,
  workLog,
  type WorkLog,
} from "../core/logger";
import type { ProposalPanel, RecordUpdateViewItem } from "./proposalPanel";
import { sha1Text } from "../core/hash";
import { loadExcerptSources } from "../core/manuscriptSources";
import { manuscriptItems } from "../core/retrievalCorpus";
import { passagesWithin } from "../core/semanticRank";
import {
  foreshadowQueryText,
  narrowTargetsByMeaning,
} from "../core/foreshadowRelevance";
import {
  checkVectorsNote,
  describeVectorUnavailable,
  embedTexts,
  isVectorUseInChecksEnabled,
  openCheckVectors,
  type CheckVectors,
} from "./vectorSearch";
import { localAiDestinationLine } from "./localAiDestination";

/**
 * 伏線の配置・回収の自動検知（P-25 / P-26、設計書6.35.2・6.35.3）。
 *
 * **何も自動で保存しない。** 検知の結果は提案パネルへ並べ、作者が
 * 「登録」「回収済みにする」を押したものだけが台帳へ入る。矛盾からの
 * 転送（6.35.4）が直接保存してよいのは、あれが作者の操作そのものだからで、
 * ここは違う。
 *
 * 骨格は矛盾検知（`checkContradictions.ts`）・プロット逸脱検知に合わせる。
 * 検知の作りを1本ずつ変えると、キャッシュの鍵や中止の扱いが揃わなくなる。
 */

/** まとめたせいで入り切らなかった。分けて試し直す印（矛盾検知と同じ） */
const RETRY_SMALLER = Symbol("retry-smaller");

export interface ForeshadowDetectRunResult {
  candidates: AcceptedForeshadowCandidate[];
  /** 本文に無い引用など、弾いた件数 */
  rejectedCount: number;
  /** 既に台帳にあるので出さなかった件数 */
  duplicateCount: number;
  /** 応答が読めなかったチャンク数 */
  failedChunks: number;
  /** 落ちた回の失敗（終わりの知らせの、次の一手を選ぶ）。読み取れなかった答えは入らない */
  aiFailures: AIError[];
  /** **本文そのものを読めなかった話の数**（AIへ渡せていない。ログに詳細） */
  unreadableEpisodes: number;
  cancelled: boolean;
}

/** 回収の候補1件。**どの伏線の話かを持ち回る**（画面に名前を出すため） */
export interface ForeshadowResolutionProposal {
  foreshadow: Foreshadow;
  resolution: AcceptedForeshadowResolution;
}

export interface ForeshadowResolveRunResult {
  proposals: ForeshadowResolutionProposal[];
  rejectedCount: number;
  failedChunks: number;
  /** 落ちた回の失敗（終わりの知らせの、次の一手を選ぶ）。読み取れなかった答えは入らない */
  aiFailures: AIError[];
  /** **本文そのものを読めなかった話の数**（AIへ渡せていない。ログに詳細） */
  unreadableEpisodes: number;
  cancelled: boolean;
  /** 見に行った未回収の件数。0件のときは実行そのものを断る */
  openCount: number;
}

// ── 配置の検知（P-25）─────────────────────────────

export interface CheckForeshadowsOptions extends SuiteAwareOptions {
  /**
   * 話を絞る（設計書6.8.7）。指定しなければ作品全体。
   *
   * **「はじめの10話だけ試す」ためにある。** モデルを替えて比べたい時期に、
   * 比べるたび全話へ賭けるのでは試せない（作者の指摘、2026-09-20）。
   */
  filePaths?: string[];
  /**
   * 進み具合の届け先（作者の報告、2026-08-29）。
   * 提案パネルへ出すために使う。渡されなければ何もしない
   */
  onProgress?: CheckProgress;
}

export async function checkForeshadows(
  work: WorkEntry,
  registry: AIRegistry,
  options: CheckForeshadowsOptions = {}
): Promise<ForeshadowDetectRunResult | undefined> {
  useLogFile(work.folderPath);
  // 以後の行はこの作品のログへ書き続ける（AIを待つあいだに別の作品の画面が
  // 開かれても紛れない。`workLog` の説明、2026-10-10 の実機）
  const log = workLog(work.folderPath);

  const resolved = await ensureConfigured(registry, "foreshadow");
  if (!resolved) return undefined;

  const ledger = await loadLedger(work);
  if (!ledger) return undefined;

  // **取れなければ止める**（設計書6.27.10）。以前はここで `?? 8192` へ
  // 黙って落ちており、131,072のモデルでもチャンクが1,500字になって
  // キャッシュが全滅し、呼び出し回数が十数倍になっていた
  const info = await resolveModelInfoOrWarn({
    registry,
    feature: "foreshadow",
    provider: resolved.provider,
    model: resolved.model,
    actionLabel: "伏線の検知",
  });
  if (!info) return undefined;

  // **本文を空にしてプロンプトを組み、その字数を固定費とする**（設計書6.27.10）。
  // 台帳が育つと「既に登録済みの見出し」が伸びる。伸びた分だけ本文を
  // 痩せさせないと、上限を超えて本文の後半が黙って捨てられる
  const detectOverheadChars =
    FORESHADOW_DETECT_SYSTEM_PROMPT.length +
    buildForeshadowDetectPrompt({
      chapterLabel: "",
      chunkText: "",
      knownLabels: ledger.records
        .map((record) => record.label.trim())
        .filter(Boolean)
        // 実際に送るときと同じ絞り方（`known.slice(-60)`）で測る
        .slice(-60),
    }).length;
  // **応答の見込みに実測を使う**（設計書6.65.16の2）
  const outputTuning = { providerId: resolved.provider.id, model: resolved.model };
  const chunkSettings = readChunkSettings(
    info.contextWindow,
    {
      overheadChars: detectOverheadChars,
      outputTokens: resolveOutputTokensForPlanning(
        outputTuning.providerId,
        outputTuning.model,
        "foreshadow_detect"
      ),
    },
    // 機能名を添えると、待ち時間の上限に収まる大きさにもする（2026-09-23）
    { ...outputTuning, feature: "foreshadow_detect" }
  );
  const { chunks, chapterLabelByFile, unreadableEpisodes } = await collectChunks(
    work,
    chunkSettings,
    // 範囲を絞ったときは、その話だけを読む（設計書6.8.7）
    options.filePaths ? { filePaths: options.filePaths } : {}
  );
  if (chunks.length === 0) {
    vscode.window.showWarningMessage(noBodyNotice("伏線を検知していません", unreadableEpisodes, "検知できる本文がありませんでした。"));
    return undefined;
  }

  const cache = new ChunkCache(work);
  await cache.load();
  // **台帳の指紋は混ぜない**（設計書6.35.2）。既に登録済みの名前は
  // プロンプトへ渡すが、それは「同じものを出させない」ための助けであって、
  // 重なりを落とすのはコード側（`validateForeshadowCandidates`）である。
  // 混ぜると、伏線を1件登録するたびに作品全体を送り直すことになる
  const cacheKeyBase = {
    feature: "foreshadow_detect",
    promptVersion: FORESHADOW_DETECT_VERSION,
    providerId: resolved.provider.id,
    model: resolved.model,
  };

  const pending = chunks.filter((chunk) => !cache.get(chunk.hash, cacheKeyBase));
  if (pending.length > 0) {
    // **モデル名を渡す。** LM Studioをこの場から起こしたとき、
    // 起こした直後に読み込ませるために要る（`aiConnectivity.ts`）
    if (
      !(await confirmProviderReachable(
        resolved.provider,
        "伏線の検知",
        resolved.model
      ))
    ) {
      return undefined;
    }
    const detail = [
      `${chunks.length}チャンク中 ${pending.length}件を処理します` +
        `（処理済み ${chunks.length - pending.length}件はスキップ）。`,
      // **どれくらいかかるかを先に出す**（設計書6.8.19）
      estimateRunTimeText({
        providerId: resolved.provider.id,
        model: resolved.model,
        feature: "foreshadow_detect",
        count: pending.length,
        // 送る本文の量。読み込みの時間を足す（設計書6.8.19）
        inputChars: pending.map((chunk) => chunk.text.length),
      }),
      `既に登録されている伏線: ${ledger.records.length}件`,
      "",
      "伏線の記録へは何も自動で入りません。 候補を「提案」パネルへ並べますので、",
      "登録するものを1件ずつ選んでください。",
      localAiDestinationLine(resolved.provider.id),
      resolved.provider.isPaid
        ? `\n${paidCostLines(resolved.provider.displayName).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    if (options.suiteConfirmed) {
      // まとめ実行が先に1回だけ確認している（設計書6.80）。
      // **飛ばした中身はログへ残す**（既に登録済みの件数と課金の断り）
      log.step(`伏線の検知：まとめ実行のため確認を省略\n${detail}`);
    } else {
      const confirmed = await confirmRun(
        `${work.title} の伏線を検知します。`,
        "実行",
        { detail, remember: { id: "ai.run.checkForeshadows", ai: confirmAiOf(resolved.provider, resolved.model) }, work }
      );
      if (!confirmed) return undefined;
    }
  }

  log.step(
    `伏線の検知を開始: ${work.title} / ${resolved.provider.displayName} / ` +
      `${resolved.model} / ${chunks.length}チャンク / ` +
      `${describeChunkSettings(chunkSettings)} / v${FORESHADOW_DETECT_VERSION}`
  );

  const provider = resolved.provider;
  const model = resolved.model;
  // num_ctx の確保にも同じ見込みを使う（設計書6.65.16の2）
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    outputTuning.providerId,
    outputTuning.model,
    "foreshadow_detect"
  );
  // **場所の確保（上）と、実際に送る上限（下）は別物である**（設計書6.77の
  // 第2段）。上を上限として送ると、測っていないモデルでは上限が設定値の
  // 半分になり、長い応答が途中で切れる
  const sendOutputTokens = resolveOutputTokensForSend(
    outputTuning.providerId,
    outputTuning.model,
    "foreshadow_detect"
  );
  // **既に台帳にあるものは出さない**（設計書6.35.2）。処理しながら
  // 増やしていくので、同じ候補が隣のチャンクから二度出ることもなくなる
  const known: KnownForeshadow[] = ledger.records.map((record) => ({
    label: record.label,
    plantedQuote: record.plantedQuote,
  }));

  const candidates: AcceptedForeshadowCandidate[] = [];
  let rejectedCount = 0;
  const rejectReasons: Array<{ reason: string }> = [];
  let duplicateCount = 0;
  let failedChunks = 0;
  const aiFailures: AIError[] = [];
  let cancelled = false;
  // 待っても直らない失敗を掴んだら、残りのチャンクは試さない
  let fatalFailure = "";
  // レート上限で待った回数と時間（チャンクをまたいで数える）
  const rateLimit = newRateLimitRetryState();
  // **終了ログでも使うので、進捗の輪の外に置く**（設計書6.77）。
  // 中に閉じ込めると「何件中何件で終えたか」を書けない
  let done = 0;
  let total = 0;

  // **ほかの一括処理と重ならないよう、実行の札を取る**（設計書6.76）。
  // 関所（送信を1件ずつ）だけだと、機能どうしが交互に流れて
  // モデルの読み込み直しが往復する
  await withAiTurnProgress(
    "伏線になりそうな記述を探しています",
    {
      label: "伏線の検知",
      onCancelled: () => (cancelled = true),
      // **まとめ実行から呼ばれたら、札は取らない**（設計書6.76・6.80）。
      // まとめ実行のほうが丸ごと持っているので、ここで取ると自分の札を
      // 自分で待つ形になり、永久に進まない
      alreadyHeld: options.suiteHoldsRun,
    },
    async (progress, token) => {
      // **輪に入る直前に時計を作る**（設計書6.8.19）
      const runEta = startRunEta();
      const controller = new AbortController();
      token.onCancellationRequested(() => {
        cancelled = true;
        controller.abort();
      });

      // まとめたチャンクが切り詰められたら、話ごとに分けて試し直す。
      // 処理中に増えるので `for...of` ではなく番号で回す（矛盾検知と同じ）
      const queue = [...chunks];
      // **分母は、実際にAIへ送る件数**（作者の指摘、2026-09-06）。
      // 全件にすると、処理済みが多い実行で数字が動かず、止まって見える
      total = pending.length;
      const skippedChunks = chunks.length - pending.length;

      for (let cursor = 0; cursor < queue.length; cursor++) {
        if (token.isCancellationRequested) break;
        if (fatalFailure) break;
        const chunk = queue[cursor];

        const cached = cache.get(chunk.hash, cacheKeyBase);
        const raw = cached ?? (await ask(chunk));
        if (cached === undefined) {
          done++;
          const eta = runEta.step(done, total);
          progress.report({
            message: `${done}/${total}${eta.suffix}`,
            increment: 100 / Math.max(total, 1),
          });
          // 提案パネルにも同じ進みを出す（作者は結果が出る場所で待っている）
          options.onProgress?.(done, total, skippedChunks, eta.remaining);
        }

        if (raw === RETRY_SMALLER) {
          const parts = splitMergedChunk(chunk);
          if (parts.length > 1) {
            queue.splice(cursor + 1, 0, ...parts);
            total += parts.length;
            log.step(
              `切り詰められたため ${parts.length} 話に分けて試し直します: ${chunk.hash}`
            );
          } else {
            failedChunks++;
          }
          continue;
        }
        // 上限に入らなかった。まとめたぶんを戻す→半分に割る→諦める
        if (raw instanceof AIError) {
          const retry = retryOnOverflow(chunk, raw);
          if (retry.kind === "split") {
            queue.splice(cursor + 1, 0, ...retry.parts);
            total += retry.parts.length;
            log.step(`${chunk.hash}: ${retry.note}`);
          } else {
            // **黙って飛ばさない。** 理由を残して次のチャンクへ進む
            failedChunks++;
            aiFailures.push(raw);
            log.failure("伏線の検知", {
              チャンク: chunk.hash,
              理由: retry.note,
            });
          }
          continue;
        }
        if (raw === undefined) continue;

        const validated = validateForeshadowCandidates(raw, chunk, known);
        for (const entry of validated.rejected) {
          if (entry.reason === "duplicate") duplicateCount++;
          else rejectedCount++;
          // **理由を捨てない。** 数だけでは、次に直すのがプロンプトなのか
          // 照合なのか分からない（設計書6.35.7）
          rejectReasons.push({ reason: entry.reason });
        }
        for (const candidate of validated.accepted) {
          candidates.push(candidate);
          // 次のチャンクで同じものが出ないよう、その場で覚える
          known.push({
            label: candidate.label,
            plantedQuote: candidate.quote,
          });
        }
      }

      async function ask(chunk: Chunk): Promise<unknown | undefined> {
        try {
          // **`known` から毎回組み立てる。** 以前は開始時の写しを渡して
          // いたため、この実行中に受け入れた候補が反映されず、AIが同じ候補を
          // 何度も出し、そのたびに検証側が捨てていた（送る量も減らない）
          const knownLabels = known
            .map((entry) => entry.label.trim())
            .filter(Boolean);
          const userPrompt = buildForeshadowDetectPrompt({
            chapterLabel:
              describeChunkScope(chunk, (filePath) =>
                chapterLabelByFile.get(filePath)
              ) || "話数不明",
            chunkText: chunk.text,
            // **多すぎると本文が押し出される。** 直近に登録したものから渡す
            knownLabels: knownLabels.slice(-60),
          });

          // **レート上限は、示された時間だけ待って同じチャンクをやり直す**
          // （`rateLimitRetry.ts`。さくらは毎分の上限が低く、1本ずつでも当たる）
          const response = await callWithRateLimitWait(() => provider.generate({
            systemPrompt: FORESHADOW_DETECT_SYSTEM_PROMPT,
            userPrompt,
            model,
            // 取り出すだけの仕事なので揺らさない
            temperature: FORESHADOW_DETECT_TEMPERATURE,
            maxOutputTokens: sendOutputTokens,
            plannedOutputTokens,
            jsonSchema: FORESHADOW_DETECT_SCHEMA as unknown as object,
            disableThinking: true,
            signal: controller.signal,
            meta: {
              feature: "foreshadow_detect",
              workFolder: work.folderPath,
              parts: measureParts(userPrompt, {
                本文: chunk.text.length,
                既存の伏線: knownLabels.join("").length,
              }),
            },
          }), rateLimit, rateLimitHooks(progress, controller.signal, () => `${done + 1}/${total}`, log));

          if (response.truncated || !response.text.trim()) {
            log.failure("伏線の検知", {
              チャンク: chunk.hash,
              理由: "応答が上限で切り詰められました",
            });
            return RETRY_SMALLER;
          }

          const parsed = parseForeshadowDetectResult(response.text);
          if (!parsed) {
            failedChunks++;
            log.failure("伏線の検知", {
              チャンク: chunk.hash,
              理由: "応答を読み取れません",
              応答: responseExcerptForLog(response.text),
            });
            return undefined;
          }
          // 繰り返しで途中止めした答えも控え、印を残す（設計書6.77 の 15）
          await cache.set(chunk.hash, cacheKeyBase, parsed, {
            stoppedEarly: response.stoppedEarly,
          });
          return parsed;
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted") {
            return undefined;
          }
          // **入らなかったときは、失敗として数える前に分け直しへ回す**
          // （設計書6.27.10）
          if (isContextOverflow(error)) return error;
          // **同じ失敗を積まない。** 環境側の失敗はどのチャンクでも同じに
          // なるので、1回目で止めて理由を1つだけ残す（作者のログで9件並んだ）
          if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
            // まとめ実行の段なら「途中で止まった」と渡す（設計書6.120.7）
            reportStepStopped("foreshadow", error, resolved?.provider.displayName);
            fatalFailure = `${rateLimitGiveUpNote(rateLimit)}${error.message} ${recoveryForAIError(error)}`.trim();
            log.step(`残りのチャンクは試しません: ${fatalFailure}`);
          }
          failedChunks++;
          if (error instanceof AIError) aiFailures.push(error);
          log.failure("伏線の検知", {
            チャンク: chunk.hash,
            詳細: describeError(error),
          });
          return undefined;
        }
      }
    }
  );

  await saveCache(cache);

  log.step(
    // **「n/N（失敗 m件）」から書き出す**（ほかの検知と同じ形）。
    // 件数だけでは、何チャンク見終えたのかが読み取れなかった
    `伏線の検知を終了: ${done}/${total}（失敗 ${failedChunks}件 / ` +
      `候補 ${candidates.length}件 / 既存と重なり ${duplicateCount}件 / ` +
      `本文と合わない ${rejectedCount}件 / ` +
      `本文を開けなかった話 ${unreadableEpisodes}件` +
      (cancelled ? " / 中止された" : "") +
      // **止めた理由を残す。** 「読めなかった1件」だけでは、残りを
      // 試していないことが読み取れない
      (fatalFailure
        ? ` / ${fatalFailure} のため残りは試していません`
        : "") +
      "）" +
      // 却下の内訳。**数だけでは次の一手が決まらない**（設計書6.35.7）
      (rejectReasons.length > 0 ? `
  却下の内訳: ${describeRejectReasons(rejectReasons)}` : "")
  );

  return {
    candidates,
    rejectedCount,
    duplicateCount,
    failedChunks,
    aiFailures,
    unreadableEpisodes,
    cancelled,
  };
}

/**
 * 配置の候補を提案パネルへ出す（設計書6.35.2）。
 *
 * **設定資料の更新と同じ形に載せる。** どちらも「1件ずつ承認して保存する」
 * 提案であり、描画も適用の道も既にある。新しい入れ物を作ると、作者の判断を
 * 保つ仕掛け（作品ごと・分類ごとの控え）をもう一度書くことになる。
 */
export function showForeshadowCandidates(
  panel: ProposalPanel,
  work: WorkEntry,
  candidates: readonly AcceptedForeshadowCandidate[]
): void {
  // **画面のidから元の候補へ戻れるようにする。** 並び順で引くと、
  // 画面側で並べ替えたときに別の候補を登録することになる
  const byId = new Map<string, AcceptedForeshadowCandidate>();
  const items: RecordUpdateViewItem[] = candidates.map((candidate, index) => {
    const id = `f:${candidate.chunkHash}:${index}`;
    byId.set(id, candidate);
    return {
      id,
      name: candidate.label,
      changes: [
        `${chapterText(candidate.chapter)}で張られています`,
        `引用：「${candidate.quote}」`,
        ...(candidate.note ? [`示唆：${candidate.note}`] : []),
      ],
      source: path.basename(candidate.filePath),
      status: "pending" as const,
      applyLabel: CANDIDATE_APPLY_LABEL,
    };
  });

  // **1件ずつ、作品のログへ残す**（0.102.10。設計書6.35.2）。1件ずつでも
  // まとめて登録でもこの口を通る。件数の行はまとめの輪を持つパネルが書く
  const logVerdict = (
    candidate: AcceptedForeshadowCandidate,
    verdict: RecordUpdateVerdict
  ): void =>
    workLog(work.folderPath).line(
      describeProposalVerdictLog({
        // 下の `showRecordUpdates` へ渡す分類名と同じ語
        category: "伏線の候補",
        verdict,
        applyLabel: CANDIDATE_APPLY_LABEL,
        kindLabel: "伏線",
        name: candidate.label,
        detail: `${chapterText(candidate.chapter)}で張られています`,
        via: "提案パネル",
      })
    );

  panel.showRecordUpdates(
    work,
    items,
    async (id) => {
      const candidate = byId.get(id);
      if (!candidate) return { ok: false, reason: "対象が見つかりません。" };
      try {
        // **保存は台帳の口を通す**（`addForeshadow`）。IDの採番と
        // ハッシュ照合がそこにあり、書き方を写すと必ずどれかを落とす
        await addForeshadow(work, {
          label: candidate.label,
          note: candidate.note,
          plantedChapter: candidate.chapter,
          plantedQuote: candidate.quote,
          source: "ai",
          // 元はAIの読みなので、作者が確定させた記述とは区別する
          autoGenerated: true,
        });
        logVerdict(candidate, "applied");
        return { ok: true };
      } catch (error) {
        const detail = describeError(error);
        logFailure("伏線の登録に失敗", {
          伏線: candidate.label,
          詳細: detail,
        });
        return { ok: false, reason: detail };
      }
    },
    // 見送りは台帳に何も書かない。**候補は台帳に無い**ので、片付ける先が無い。
    // 押したことだけはログへ残す（何を見送ったかを後から追えるように）
    async (id) => {
      const candidate = byId.get(id);
      if (candidate) logVerdict(candidate, "dismissed");
      return { ok: true };
    },
    // 分類名は文字列のまま渡す（まとめ実行の表と、呼び出しの引数の中で
    // 突き合わせる試験がある。`proofreadingSuite.test.ts`）
    "伏線の候補"
  );
}

/** 配置の候補の押しボタンの語（画面とログで同じ語を使う） */
const CANDIDATE_APPLY_LABEL = "登録";
/** 回収の候補の押しボタンの語 */
const RESOLUTION_APPLY_LABEL = "回収済みにする";

// ── 回収の検知（P-26）─────────────────────────────

export async function checkForeshadowResolution(
  work: WorkEntry,
  registry: AIRegistry,
  options: CheckForeshadowsOptions = {}
): Promise<ForeshadowResolveRunResult | undefined> {
  useLogFile(work.folderPath);
  // 以後の行はこの作品のログへ書き続ける（AIを待つあいだに別の作品の画面が
  // 開かれても紛れない。`workLog` の説明、2026-10-10 の実機）
  const log = workLog(work.folderPath);

  const ledger = await loadLedger(work);
  if (!ledger) return undefined;

  // **未回収が無ければAIを呼ばない**（設計書6.35.3）。
  // 「意図して開けたまま」は作者が回収しないと決めたものなので外す
  const open = ledger.records.filter((record) => record.status === "open");
  if (open.length === 0) {
    vscode.window.showInformationMessage(
      "未回収の伏線がありません。" +
        "「伏線検知」や「伏線手動追加」で登録してから実行してください。"
    );
    return undefined;
  }

  const resolved = await ensureConfigured(registry, "foreshadow");
  if (!resolved) return undefined;

  // 検知と同じく、取れなければ止める（黙って 8,192 へ落ちない）
  const info = await resolveModelInfoOrWarn({
    registry,
    feature: "foreshadow",
    provider: resolved.provider,
    model: resolved.model,
    actionLabel: "伏線の回収の確認",
  });
  if (!info) return undefined;

  // **本文を空にしてプロンプトを組み、その字数を固定費とする**（設計書6.27.10）。
  // 未回収の伏線は1件も減らないまま増えることがあり、ここがいちばん育つ。
  // 実際に渡すのは話数で絞った分だけなので、**全件で測るのは安全側**である
  const resolveOverheadChars =
    FORESHADOW_RESOLVE_SYSTEM_PROMPT.length +
    buildForeshadowResolvePrompt({
      chapterLabel: "",
      chunkText: "",
      foreshadows: open.map(toBrief),
    }).length;
  // **応答の見込みに実測を使う**（設計書6.65.16の2）
  const outputTuning = { providerId: resolved.provider.id, model: resolved.model };
  const chunkSettings = readChunkSettings(
    info.contextWindow,
    {
      overheadChars: resolveOverheadChars,
      outputTokens: resolveOutputTokensForPlanning(
        outputTuning.providerId,
        outputTuning.model,
        "foreshadow_resolve"
      ),
    },
    // 機能名を添えると、待ち時間の上限に収まる大きさにもする（2026-09-23）
    { ...outputTuning, feature: "foreshadow_resolve" }
  );
  // **話をまたいでまとめない。** 「張った話より後か」を話数で決めるので、
  // 前後の話が1つの塊になっていると、その判断ができなくなる
  const { chunks, chapterLabelByFile, unreadableEpisodes } = await collectChunks(
    work,
    chunkSettings,
    { merge: false }
  );
  if (chunks.length === 0) {
    vscode.window.showWarningMessage(noBodyNotice("伏線の回収を確かめていません", unreadableEpisodes, "確かめられる本文がありませんでした。"));
    return undefined;
  }

  const cache = new ChunkCache(work);
  await cache.load();
  // **台帳が変われば、同じ本文でも判定が変わる**（設計書6.35.3）。
  // 未回収の集合を鍵に混ぜないと、伏線を足したのに前回の結果が返り続ける
  const cacheKeyBase = {
    feature: "foreshadow_resolve",
    promptVersion: `${FORESHADOW_RESOLVE_VERSION}:${openForeshadowsFingerprint(
      open
    )}`,
    providerId: resolved.provider.id,
    model: resolved.model,
  };

  // 見に行くのは、その本文より前に張られた伏線があるチャンクだけである
  const byChapter = chunks
    .map((chunk) => ({ chunk, targets: targetsFor(open, chunk) }))
    .filter((entry) => entry.targets.length > 0);
  /*
    **意味の近い箇所だけへ絞る**（設計書6.19.10。作者の依頼 2026-09-23 の2）。

    作者が「検知にもベクトル検索を使う」を入れたときだけ。**切のとき（既定）は
    これまでと同じ組を、同じ鍵で送る。** 絞った箇所は鍵を分ける——全部の伏線を
    掛けた答えと、絞って掛けた答えを同じ鍵に入れると、あとで設定を切ったときに
    絞った答え（＝見ていない伏線がある）が返り、回収を見逃す。
  */
  const meaning = await narrowResolutionByMeaning(work, open, byChapter);
  const targeted = meaning.entries
    .filter((entry) => entry.targets.length > 0)
    .map((entry) => ({
      ...entry,
      key: entry.narrowed
        ? {
            ...cacheKeyBase,
            promptVersion:
              `${cacheKeyBase.promptVersion}:rel` +
              sha1Text(entry.targets.map((target) => target.id).join("\u0000")).slice(0, 16),
          }
        : cacheKeyBase,
    }));
  if (targeted.length === 0) {
    vscode.window.showInformationMessage(
      noBodyNotice(
        "伏線の回収を確かめていません",
        unreadableEpisodes,
        "未回収の伏線より後の本文がありません。（伏線を張った話より後の話でしか、回収は確かめられません）"
      )
    );
    return undefined;
  }

  const pending = targeted.filter(
    (entry) => !cache.get(entry.chunk.hash, entry.key)
  );
  if (pending.length > 0) {
    if (
      !(await confirmProviderReachable(
        resolved.provider,
        "伏線の回収の確認",
        resolved.model
      ))
    ) {
      return undefined;
    }
    const confirmed = await confirmRun(
      `${work.title} の伏線の回収を確かめます。`,
      "実行",
      {
        detail: [
          `未回収の伏線 ${open.length}件を、${targeted.length}か所の本文と` +
            `照らします（うち ${pending.length}件を処理。` +
            `処理済み ${targeted.length - pending.length}件はスキップ）。`,
          // 意味の近さで絞るときだけ出す（設計書6.19.10。既定では空）
          describeResolutionMeaning(meaning),
          "",
          "伏線の記録へは何も自動で入りません。 回収されたと読める箇所を「提案」パネルへ",
          "並べますので、回収済みにするものを1件ずつ選んでください。",
          localAiDestinationLine(resolved.provider.id),
          resolved.provider.isPaid
            ? `\n${paidCostLines(resolved.provider.displayName).join("\n")}`
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
        remember: { id: "ai.run.checkForeshadowResolutions", ai: confirmAiOf(resolved.provider, resolved.model) },
        work,
      }
    );
    if (!confirmed) return undefined;
  }

  log.step(
    `伏線の回収の確認を開始: ${work.title} / ${resolved.provider.displayName} / ` +
      `${resolved.model} / 未回収 ${open.length}件 / ${targeted.length}か所 / ` +
      `v${FORESHADOW_RESOLVE_VERSION}`
  );
  // **絞ったなら、どれだけ絞ったかを残す**（見逃しを後から測る手がかり）。
  // 使わない設定（既定）では何も書かない
  if (meaning.vectors.kind === "on") {
    log.step(
      meaning.embedFailed
        ? "伏線の回収の確認：伏線を埋め込めなかったため、絞らずに全部の箇所を照らします"
        : `伏線の回収の確認：意味の近さで絞りました（伏線1つにつき上位${FORESHADOW_KEEP_PER_RECORD}か所。` +
            `組 ${meaning.pairsBefore}→${meaning.pairsAfter}、箇所 ${byChapter.length}→${targeted.length}）`
    );
  } else if (meaning.vectors.kind === "unavailable") {
    log.step(
      `伏線の回収の確認：ベクトル検索は使えないため、絞らずに照らします（${describeVectorUnavailable(meaning.vectors.reason)}）`
    );
  }

  const provider = resolved.provider;
  const model = resolved.model;
  // num_ctx の確保にも同じ見込みを使う（設計書6.65.16の2）
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    outputTuning.providerId,
    outputTuning.model,
    "foreshadow_resolve"
  );
  // 確保と上限は別物（設計書6.77の第2段。検知側と同じ理由）
  const sendOutputTokens = resolveOutputTokensForSend(
    outputTuning.providerId,
    outputTuning.model,
    "foreshadow_resolve"
  );
  const byId = new Map(open.map((record) => [record.id, record]));

  const proposals: ForeshadowResolutionProposal[] = [];
  const seen = new Set<string>();
  let rejectedCount = 0;
  const rejectReasons: Array<{ reason: string }> = [];
  let failedChunks = 0;
  const aiFailures: AIError[] = [];
  let cancelled = false;
  // 待っても直らない失敗を掴んだら、残りのチャンクは試さない
  let fatalFailure = "";
  // レート上限で待った回数と時間（検知側と同じ）
  const rateLimit = newRateLimitRetryState();
  // 終了ログで使うので、進捗の輪の外に置く（検知側と同じ理由）
  let done = 0;
  let total = 0;

  // **ほかの一括処理と重ならないよう、実行の札を取る**（設計書6.76）
  await withAiTurnProgress(
    "伏線が回収されたかを見ています",
    { label: "伏線の回収の確認", onCancelled: () => (cancelled = true) },
    async (progress, token) => {
      // **輪に入る直前に時計を作る**（設計書6.8.19）
      const runEta = startRunEta();
      const controller = new AbortController();
      token.onCancellationRequested(() => {
        cancelled = true;
        controller.abort();
      });

      // **上限に入らなかったチャンクは、小さくして試し直す**（設計書6.27.10）。
      // 分け直した分は、受け取り（`settle`）が親の直後へ差し込む。
      //
      // **クラウドのAIへは3つまで同時に送る**（設計書6.76.3）。掛ける伏線は
      // チャンクごとに先に決めてあり、前のチャンクの答えを次へ渡さないので、
      // 同時に送れる。「1つの伏線に回収は1つ、話の早いほうを採る」は受け取りが
      // チャンクの順なので変わらない。
      // （**検知の側は同時に送らない。** 受け入れた候補を次のチャンクの指示へ
      // 渡しており、同時に送ると同じ候補が重ねて出る）
      // **分母は、実際にAIへ送る件数**（作者の指摘、2026-09-06）
      total = pending.length;
      const skippedChunks = targeted.length - pending.length;
      type Entry = (typeof targeted)[number];
      type Sent = {
        raw: unknown;
        /** 控えへの書き込み。受け取りの順で行うため、送る側では書かずに持つ */
        writes: Array<() => Promise<void>>;
      };
      await runOrderedQueue<Entry, Sent>(targeted, {
        concurrency: concurrentChunksFor(provider.id),
        canStart: () => !token.isCancellationRequested && !fatalFailure,
        // レート上限で待っているあいだは、残りを新しく送らない
        holdBeforeStart: () => rateLimit.activeWait,
        send: async (entry) => {
          const writes: Array<() => Promise<void>> = [];
          const cached = cache.get(entry.chunk.hash, entry.key);
          const raw =
            cached ?? (await ask(entry.chunk, entry.targets, entry.key, writes));
          if (cached === undefined) {
            // 進みは終わった数で出す（同時に送ると、終わる順は送った順と揃わない）
            done++;
            const eta = runEta.step(done, total);
            progress.report({
              message: `${done}/${total}${eta.suffix}`,
              increment: 100 / Math.max(total, 1),
            });
            // 提案パネルにも同じ進みを出す（作者は結果が出る場所で待っている）
            options.onProgress?.(done, total, skippedChunks, eta.remaining);
          }
          return { raw, writes };
        },
        settle: async (entry, sent) => {
          for (const write of sent.writes) await write();
          const raw = sent.raw;
          if (raw instanceof AIError) {
            const retry = retryOnOverflow(entry.chunk, raw);
            if (retry.kind === "split") {
              // **分けたら、その断片に掛かる伏線を選び直す。** 元の組を
              // そのまま持ち回すと、張った話より前の本文にまで掛けてしまう
              // **絞った箇所は、絞った組のまま分ける**（設計書6.19.10）。
              // 分けたとたんに全部の伏線を掛け直すと、絞った意味が無くなり、
              // 鍵（絞った組の印）と送る中身も食い違う
              const parts = retry.parts
                .map((chunk) => ({
                  chunk,
                  targets: targetsFor(entry.narrowed ? entry.targets : open, chunk),
                  narrowed: entry.narrowed,
                  key: entry.key,
                }))
                .filter((part) => part.targets.length > 0);
              total += parts.length;
              log.step(`${entry.chunk.hash}: ${retry.note}`);
              return parts;
            }
            // **黙って飛ばさない。** 理由を残して次のチャンクへ進む
            failedChunks++;
            aiFailures.push(raw);
            log.failure("伏線の回収の確認", {
              チャンク: entry.chunk.hash,
              理由: retry.note,
            });
            return undefined;
          }
          if (raw === undefined) return undefined;

          const validated = validateForeshadowResolutions(
            raw,
            entry.chunk,
            entry.targets
          );
          rejectedCount += validated.rejected.length;
          rejectReasons.push(...validated.rejected.map((entry) => ({ reason: entry.reason })));
          for (const resolution of validated.accepted) {
            // **1つの伏線に回収は1つでよい。** 話の早いほうから見ているので、
            // 先に見つかったものを採る（あとの話でも触れられることはある）
            if (seen.has(resolution.id)) continue;
            const foreshadow = byId.get(resolution.id);
            if (!foreshadow) continue;
            seen.add(resolution.id);
            proposals.push({ foreshadow, resolution });
          }
          return undefined;
        },
      });

      async function ask(
        chunk: Chunk,
        targets: readonly Foreshadow[],
        cacheKey: typeof cacheKeyBase,
        /** 控えへの書き込みをここへ積む（受け取りの順で書くため。設計書6.76.3） */
        writes: Array<() => Promise<void>>
      ): Promise<unknown | undefined> {
        try {
          const userPrompt = buildForeshadowResolvePrompt({
            chapterLabel:
              describeChunkScope(chunk, (filePath) =>
                chapterLabelByFile.get(filePath)
              ) || "話数不明",
            chunkText: chunk.text,
            foreshadows: targets.map(toBrief),
          });

          // レート上限は待ってやり直す（検知側と同じ）
          const response = await callWithRateLimitWait(() => provider.generate({
            systemPrompt: FORESHADOW_RESOLVE_SYSTEM_PROMPT,
            userPrompt,
            model,
            temperature: FORESHADOW_RESOLVE_TEMPERATURE,
            maxOutputTokens: sendOutputTokens,
            plannedOutputTokens,
            jsonSchema: FORESHADOW_RESOLVE_SCHEMA as unknown as object,
            disableThinking: true,
            signal: controller.signal,
            meta: {
              feature: "foreshadow_resolve",
              workFolder: work.folderPath,
              parts: measureParts(userPrompt, {
                本文: chunk.text.length,
                未回収の伏線: targets
                  .map((target) => target.label + target.plantedQuote)
                  .join("").length,
              }),
            },
          }), rateLimit, rateLimitHooks(progress, controller.signal, () => `${done}/${total}`, log));

          if (response.truncated || !response.text.trim()) {
            failedChunks++;
            log.failure("伏線の回収の確認", {
              チャンク: chunk.hash,
              理由: "応答が上限で切り詰められました",
            });
            return undefined;
          }

          const parsed = parseForeshadowResolveResult(response.text);
          if (!parsed) {
            failedChunks++;
            log.failure("伏線の回収の確認", {
              チャンク: chunk.hash,
              理由: "応答を読み取れません",
              応答: responseExcerptForLog(response.text),
            });
            return undefined;
          }
          writes.push(() =>
            cache.set(chunk.hash, cacheKey, parsed, {
              stoppedEarly: response.stoppedEarly,
            })
          );
          return parsed;
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted") {
            return undefined;
          }
          // **入らなかったときは、失敗として数える前に分け直しへ回す**
          // （設計書6.27.10）
          if (isContextOverflow(error)) return error;
          // **同じ失敗を積まない。** 環境側の失敗はどのチャンクでも同じに
          // なるので、1回目で止めて理由を1つだけ残す（作者のログで9件並んだ）
          if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
            // まとめ実行の段なら「途中で止まった」と渡す（設計書6.120.7）
            reportStepStopped("foreshadow", error, resolved?.provider.displayName);
            fatalFailure = `${rateLimitGiveUpNote(rateLimit)}${error.message} ${recoveryForAIError(error)}`.trim();
            log.step(`残りのチャンクは試しません: ${fatalFailure}`);
          }
          failedChunks++;
          if (error instanceof AIError) aiFailures.push(error);
          log.failure("伏線の回収の確認", {
            チャンク: chunk.hash,
            詳細: describeError(error),
          });
          return undefined;
        }
      }
    }
  );

  await saveCache(cache);

  log.step(
    // 検知側と同じ形（n/N（失敗 m件）から書き出す）
    `伏線の回収の確認を終了: ${done}/${total}（失敗 ${failedChunks}件 / ` +
      `候補 ${proposals.length}件 / 本文と合わない ${rejectedCount}件 / ` +
      `本文を開けなかった話 ${unreadableEpisodes}件` +
      (cancelled ? " / 中止された" : "") +
      // **止めた理由を残す。** 「読めなかった1件」だけでは、残りを
      // 試していないことが読み取れない
      (fatalFailure
        ? ` / ${fatalFailure} のため残りは試していません`
        : "") +
      "）" +
      // 却下の内訳。**数だけでは次の一手が決まらない**（設計書6.35.7）
      (rejectReasons.length > 0 ? `
  却下の内訳: ${describeRejectReasons(rejectReasons)}` : "")
  );

  return {
    proposals,
    rejectedCount,
    failedChunks,
    aiFailures,
    unreadableEpisodes,
    cancelled,
    openCount: open.length,
  };
}

/**
 * 回収の候補を提案パネルへ出す（設計書6.35.3）。
 *
 * **押して初めて `resolved` になる。** 誤って回収済みの印が付くと、
 * 作者は安心して回収を忘れる（設計書6.35.3）。
 */
export function showForeshadowResolutions(
  panel: ProposalPanel,
  work: WorkEntry,
  proposals: readonly ForeshadowResolutionProposal[]
): void {
  const byId = new Map<string, ForeshadowResolutionProposal>();
  const items: RecordUpdateViewItem[] = proposals.map((proposal, index) => {
    const id = `fr:${proposal.foreshadow.id}:${index}`;
    byId.set(id, proposal);
    return {
      id,
      name: proposal.foreshadow.label,
      changes: [
        `${chapterText(proposal.foreshadow.plantedChapter)}で張った` +
          (proposal.foreshadow.plantedQuote
            ? `：「${proposal.foreshadow.plantedQuote}」`
            : ""),
        `${chapterText(proposal.resolution.chapter)}で回収` +
          `：「${proposal.resolution.quote}」`,
        ...(proposal.resolution.note ? [proposal.resolution.note] : []),
      ],
      source: path.basename(proposal.resolution.filePath),
      status: "pending" as const,
      applyLabel: RESOLUTION_APPLY_LABEL,
    };
  });

  // **1件ずつ、作品のログへ残す**（0.102.10。設計書6.35.3）。引用は写さず、
  // 張った話と回収の話だけを言う
  const logVerdict = (
    proposal: ForeshadowResolutionProposal,
    verdict: RecordUpdateVerdict
  ): void =>
    workLog(work.folderPath).line(
      describeProposalVerdictLog({
        // 下の `showRecordUpdates` へ渡す分類名と同じ語
        category: "伏線の回収",
        verdict,
        applyLabel: RESOLUTION_APPLY_LABEL,
        kindLabel: "伏線",
        name: proposal.foreshadow.label,
        detail:
          `${chapterText(proposal.foreshadow.plantedChapter)}で張った→` +
          `${chapterText(proposal.resolution.chapter)}で回収`,
        via: "提案パネル",
      })
    );

  panel.showRecordUpdates(
    work,
    items,
    async (id) => {
      const proposal = byId.get(id);
      if (!proposal) return { ok: false, reason: "対象が見つかりません。" };
      try {
        // **更新も台帳の口を通す**（読んでから書く／退避してから作り直す）
        await saveOrUpdateForeshadow(work, proposal.foreshadow, {
          status: "resolved",
          resolvedChapter: proposal.resolution.chapter,
          resolvedQuote: proposal.resolution.quote,
        });
        logVerdict(proposal, "applied");
        return { ok: true };
      } catch (error) {
        const detail = describeError(error);
        logFailure("伏線の回収の記録に失敗", {
          伏線: proposal.foreshadow.label,
          詳細: detail,
        });
        return { ok: false, reason: detail };
      }
    },
    // 見送っても台帳は変わらない（未回収のまま残る）。押したことだけはログへ
    async (id) => {
      const proposal = byId.get(id);
      if (proposal) logVerdict(proposal, "dismissed");
      return { ok: true };
    },
    "伏線の回収"
  );
}

// ── 意味の近さで絞る（設計書6.19.10）─────────────────

/**
 * 伏線1つにつき、意味の近い箇所を何か所まで照らすか。
 *
 * 値の決め方は設計書6.19.10（手元の作品の回収済みの伏線で、回収の箇所が
 * 近さの何番目に来るかを測った）。**小さくするほど送る回数は減り、
 * 見逃しは増える。**
 */
export const FORESHADOW_KEEP_PER_RECORD = 5;

interface ResolutionEntry {
  chunk: Chunk;
  targets: Foreshadow[];
  narrowed: boolean;
}

interface ResolutionMeaning {
  entries: ResolutionEntry[];
  vectors: CheckVectors;
  /** 伏線×箇所の組の数。絞る前と後（確認の画面と記録に出す） */
  pairsBefore: number;
  pairsAfter: number;
  /** 伏線の埋め込みに失敗して、絞らなかったか */
  embedFailed: boolean;
}

/**
 * 伏線ごとに、意味の近い箇所だけへ掛け直す。**使わない設定（既定）・
 * 使えない・埋め込みに失敗した、のどれでも、渡された組をそのまま返す。**
 *
 * 箇所の問いは、その箇所に丸ごと入っている場面の、索引に既にあるベクトル
 * （`passagesWithin`）。伏線の側だけはその場で埋め込む（数件〜数十件で、
 * 手元の Ollama に1回投げる程度）。
 */
async function narrowResolutionByMeaning(
  work: WorkEntry,
  open: readonly Foreshadow[],
  entries: ReadonlyArray<{ chunk: Chunk; targets: Foreshadow[] }>
): Promise<ResolutionMeaning> {
  const pairsBefore = entries.reduce((sum, entry) => sum + entry.targets.length, 0);
  const unchanged = (vectors: CheckVectors, embedFailed = false): ResolutionMeaning => ({
    entries: entries.map((entry) => ({ ...entry, narrowed: false })),
    vectors,
    pairsBefore,
    pairsAfter: pairsBefore,
    embedFailed,
  });
  // 使わない設定では、全話を読み直すこともしない
  if (!isVectorUseInChecksEnabled()) return unchanged({ kind: "off" });
  // 埋め込みを待つので、共有の書き先でなく作品へ束ねて書く（`workLog`）
  const log = workLog(work.folderPath);

  let items: ReturnType<typeof manuscriptItems> = [];
  try {
    const sources = (await loadExcerptSources(work)).sources;
    items = sources.flatMap((source) => manuscriptItems(source.label, source.text));
  } catch (error) {
    log.failure("伏線の回収の確認：本文の読み込み（意味の近さで絞るため）", {
      詳細: describeError(error),
    });
    return unchanged({ kind: "unavailable", reason: "noIndex" });
  }

  const vectors = await openCheckVectors(
    work,
    items.map((item) => item.hash)
  );
  if (vectors.kind !== "on") return unchanged(vectors);

  const embedded = await embedTexts(open.map(foreshadowQueryText));
  if (!embedded) return unchanged(vectors, true);
  const foreshadowVectors = new Map<string, Float32Array>();
  open.forEach((record, at) => {
    const vector = embedded[at];
    if (vector) foreshadowVectors.set(record.id, vector);
  });

  const hashById = new Map(items.map((item) => [item.id, item.hash]));
  const narrowed = narrowTargetsByMeaning(
    entries.map((entry, at) => ({
      key: String(at),
      targets: entry.targets,
      vectors: passagesWithin(entry.chunk.text, items)
        .map((id) => vectors.lookup(hashById.get(id) ?? ""))
        .filter((vector): vector is Float32Array => vector !== undefined),
    })),
    foreshadowVectors,
    FORESHADOW_KEEP_PER_RECORD,
    // 張った話そのものは、近さの枠の外で必ず残す（同じ話での回収もある）
    (record, key) => {
      const chunk = entries[Number(key)]?.chunk;
      return (
        chunk !== undefined &&
        record.plantedChapter !== null &&
        chunk.chapterStart === record.plantedChapter
      );
    }
  );
  const result = entries.map((entry, at) => ({
    chunk: entry.chunk,
    targets: narrowed[at].targets,
    narrowed: narrowed[at].narrowed,
  }));
  return {
    entries: result,
    vectors,
    pairsBefore,
    pairsAfter: result.reduce((sum, entry) => sum + entry.targets.length, 0),
    embedFailed: false,
  };
}

/** 確認の画面へ出す1行。使わない設定では空 */
function describeResolutionMeaning(meaning: ResolutionMeaning): string {
  if (meaning.vectors.kind === "unavailable") {
    return checkVectorsNote(meaning.vectors, "伏線ごとに意味の近い箇所だけを照らせます");
  }
  if (meaning.vectors.kind !== "on") return "";
  if (meaning.embedFailed) {
    return "（伏線の意味の近さを測れなかったため、これまでどおり全部の箇所を照らします。理由は記録に残しました）";
  }
  return (
    `伏線ごとに、意味の近い${FORESHADOW_KEEP_PER_RECORD}か所までを照らします` +
    `（ベクトル検索。伏線と箇所の組 ${meaning.pairsBefore}組のうち${meaning.pairsAfter}組）。` +
    "近さの上位に入らない箇所での回収は見逃します。"
  );
}

// ── 共通 ────────────────────────────────────

/** 台帳を読む。**読めないファイルがあることは黙らない** */
async function loadLedger(
  work: WorkEntry
): Promise<{ records: Foreshadow[] } | undefined> {
  try {
    const loaded = await createForeshadowStore(work).loadAll();
    if (loaded.errors.length > 0) {
      showLoadErrorNotice(
        work,
        "warning",
        `読み込めない伏線が ${loaded.errors.length} 件あります（${loaded.errors
          .map((error) => error.file)
          .join("、")}）。残りだけを見ます。`,
        loaded.errors
      );
    }
    return { records: loaded.records };
  } catch (error) {
    void vscode.window.showErrorMessage(
      `伏線の記録を読み込めませんでした：${describeError(error)}`
    );
    return undefined;
  }
}

/**
 * そのチャンクで回収を見る対象。
 *
 * **張った話以降の本文に掛ける。** 張る前に回収はできないので、
 * 前の話へ掛けても誤検知が増えるだけである。**同じ話は対象に含める**
 * （0.24.10）——短い話では同じ話の中で張って回収する型がよくあり、
 * 外すとその伏線は永遠に未回収のまま残る。張った箇所そのものを
 * 回収と言い張る誤検知は、検証側が弾く（`planted_echo`）。
 * **話数が分からないもの（どちらか一方でも null）は外さない**——
 * 前後を決められないのに落とすと、話数の読めないファイルで
 * 回収が一度も見つからなくなる。
 */
// `targetsFor`・`toBrief` は core/foreshadowTargets.ts（拡張機能と MCP で共有）

interface CollectedChunks {
  chunks: Chunk[];
  /** ファイルごとの見出し。**まとめたチャンクでも内訳ごとに引ける** */
  chapterLabelByFile: Map<string, string>;
  /**
   * 読めなかった話の数。
   *
   * **黙って落とさない。** 文字コードの壊れた話やロックされた話が1つあると、
   * その話だけ検知の対象から抜けるのに、作者には「その話には何も無い」と
   * 見える。誤字脱字検知の `failedChunks` と同じく、完了報告に添える。
   */
  unreadableEpisodes: number;
}

/**
 * 本文をチャンクに分ける（矛盾検知と同じ手順）。
 *
 * @param merge 隣どうしをまとめてよいか。回収の確認では**まとめない**
 */
async function collectChunks(
  work: WorkEntry,
  chunkSettings: ReturnType<typeof readChunkSettings>,
  options: { merge?: boolean; filePaths?: string[] } = {}
): Promise<CollectedChunks> {
  const scan = await scanWork(work, { announce: !options.filePaths });
  const memoMarkers = await readMemoMarkers(work);
  const format = await readWorkFormat(work);
  const chunks: Chunk[] = [];
  const chapterLabelByFile = new Map<string, string>();
  let unreadableEpisodes = 0;

  // **絞り込みは読む前に掛ける**（設計書6.8.7）。読んでから捨てると、
  // 対象外の話まで開くことになり、絞った意味が半分になる
  const targets = options.filePaths
    ? scan.episodes.filter((episode) =>
        options.filePaths!.includes(episode.filePath)
      )
    : scan.episodes;

  for (const episode of targets) {
    // 競合マーカーのあるファイルはAI処理をブロックする
    if (episode.hasConflictMarkers) continue;
    let text: string;
    try {
      text = (await readTextFile(episode.filePath)).text;
    } catch (error) {
      // **記録して数える。** 黙って落とすと、その話は検知の対象から
      // 抜けたのに、作者には「何も無かった」と見える
      unreadableEpisodes++;
      logFailure("伏線の検知：本文の読み込み", {
        ファイル: episode.filePath,
        詳細: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (!text.trim()) continue;

    // **合本は話ごとに切る**（`core/episodeChunks.ts`）。丸ごと切ると
    // 全チャンクの話数が先頭の話数になり、候補が全部「第1話で張られた」に
    // なる（作者の報告、2026-09-12）。回収の確認ではまとめない指定が来るので、
    // そのときは合本の中もまとめない（0を渡す）
    for (const chunk of chunksOfEpisodeFile(
      episode.filePath,
      text,
      episode,
      {
        maxChars: chunkSettings.chunk.chars,
        memoMarkers,
        mergeChars: options.merge === false ? 0 : chunkSettings.mergeChars,
      }
    )) {
      chunks.push(chunk);
    }
    chapterLabelByFile.set(
      episode.filePath,
      formatChapterLabel(episode, format) || episode.fileName
    );
  }

  if (options.merge === false || chunkSettings.mergeChars <= 0) {
    return { chunks, chapterLabelByFile, unreadableEpisodes };
  }

  // **1話ずつ送ると、指示のほうが本文より大きい**（設計書6.23）。
  // まとめたチャンクでも、引用がどの話のものかは内訳から戻せる
  // （`locateQuoteInChunk`）
  return {
    chunks: mergeAdjacentChunks(chunks, { maxChars: chunkSettings.mergeChars }),
    chapterLabelByFile,
    unreadableEpisodes,
  };
}

function chapterText(chapter: number | null): string {
  // 話数を推測で埋めない。分からないことは分からないと書く
  return chapter === null ? "話数不明" : `第${chapter}話`;
}

/**
 * レート上限で待つときの、進み具合の表示とログ。
 *
 * 待ちは最大90秒続くので、黙っていると止まって見える（誤字脱字・人物抽出と同じ表示）。
 */
function rateLimitHooks(
  progress: vscode.Progress<{ message?: string; increment?: number }>,
  signal: AbortSignal,
  position: () => string,
  /** 処理の始めに作品へ束ねた記録係（途中で別の作品へ紛れないように） */
  log: WorkLog
): RateLimitRetryHooks {
  return rateLimitWaitHooks({
    sleep: (ms) => sleepUnlessAborted(ms, signal),
    report: (message) => progress.report({ message }),
    log: log.step,
    position,
  });
}

function describeError(error: unknown): string {
  if (error instanceof AIError) {
    return `${error.message} ${recoveryForAIError(error)}`.trim();
  }
  return error instanceof Error ? error.message : String(error);
}

/** キャッシュは再生成できるので、書けなくても検知の結果はそのまま返す */
async function saveCache(cache: ChunkCache): Promise<void> {
  try {
    await cache.save();
  } catch {
    // 次回は処理済みのチャンクをもう一度送ることになるだけ
  }
}
