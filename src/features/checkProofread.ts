import { confirmAiOf } from "../core/confirmMemory";
import { reportStepStopped } from "../core/suiteAiSignals";
import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import {
  AIError,
  isFatalProviderFailure,
  recoveryForAIError,
  type GenerateResult,
  type ModelInfo,
} from "../ai/types";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import {
  withLineNumbers,
  mergeAdjacentChunks,
  splitMergedChunk,
  type Chunk,
} from "../core/chunker";
import {
  chunksOfSources,
  episodeBodySources,
  type EpisodeBodySource,
} from "../core/episodeChunks";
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
} from "./rateLimitRetry";
import {
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import { blankMemoLines, type MemoMarkers } from "../core/sceneMemo";
import type { KeepWord } from "../models/keepWord";
import {
  buildProofreadPrompt,
  issueBudget,
  MAX_ISSUES_PER_1000_CHARS,
  PROOFREAD_SCHEMA,
  PROOFREAD_SYSTEM_PROMPT,
  PROOFREAD_TEMPERATURE,
  PROOFREAD_VERSION,
} from "../prompts/proofread";
import {
  locateProofreadIssue,
  parseProofreadResult,
  sortProofreadIssues,
  validateProofreadIssues,
  type AcceptedProofreadIssue,
  type ViewpointNarrator,
} from "../core/proofreadValidation";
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
import {
  logFailure,
  logStep,
  responseExcerptForLog,
  useLogFile,
  workLog,
} from "../core/logger";
import { noBodyNotice } from "../core/unreadableFolders";
// 落とした理由の内訳は、通知ではなく操作ログへ残す（設計書6.8）
import { summarizeReasons } from "../core/checkRunCounts";
import { KeepWordStore } from "../core/keepWordStore";
import { confirmRun, type ConfirmPresave } from "../views/notify";
import {
  buildStyleNote,
  collectWorkStyle,
  readNarrativePerson,
} from "../core/workStyle";
import { CharacterStore } from "../core/characterStore";
import type { Character } from "../models/character";
import { isKeptWord } from "../models/keepWord";
import {
  describeNarratorNameSlip,
  episodeNarratorOf,
  findNarratorNameSlips,
  resolveWorkNarrator,
  viewpointNarratorsOf,
} from "../core/narratorNameSlip";
import { findWordMeanings } from "../core/wordMeaningScan";
import { describeWordMeaning, WORD_MEANING_REASON } from "../core/wordMeaningTable";
import { localAiDestinationLine } from "./localAiDestination";

/**
 * 推敲支援（P-10、設計書6.9.1）。
 *
 * **「できるだけシンプル」が要求である。** 文体の大幅改変はしない。
 * 冗長・同語反復・係り受け・長すぎる文・漢字ひらき・語尾単調・視点の7つだけを見る
 * （漢字ひらき・語尾単調はプロンプト1.5、視点は1.10で追加）。視点のうち
 * 「語り手の名前が地の文に出る」形だけは、AIではなくコードが数える（設計書6.9.2）。
 *
 * **いちばん危ないのは出しすぎること。** 誤字脱字には正解があるが
 * 推敲には無く、AIはどの文にも何かしら言える。`MAX_ISSUES_PER_1000_CHARS`
 * で切る（`core/proofreadValidation.ts`）。
 *
 * 指摘の形は誤字脱字と同じ（`original`/`target`/`suggestion`）なので、
 * **提案パネルの適用の仕組みをそのまま使う。**
 */

export interface ProofreadIssue extends Omit<AcceptedProofreadIssue, "reason"> {
  /** 「言葉の意味」はコードだけが付ける札（設計書6.9.5）。AIの答えには出てこない */
  reason: AcceptedProofreadIssue["reason"] | typeof WORD_MEANING_REASON;
  filePath: string;
  chunkHash: string;
}

export interface ProofreadRunResult {
  issues: ProofreadIssue[];
  /** 本文に無い原文・上限超過などで弾いた件数 */
  rejectedCount: number;
  /** 上限で切ったぶん（作者へ「絞りました」と伝えるため） */
  overBudgetCount: number;
  /**
   * 語尾単調で、数え直したら4連続に届かなかったぶん（作者の報告、2026-09-04）。
   *
   * **黙って捨てない。** AIが数え違えているという事実は、この機能の
   * 当たり具合を測るときの手掛かりになる
   */
  monotonyDroppedCount: number;
  /**
   * 語尾単調で、**同じ連続を指していたのでまとめたぶん**
   * （作者の報告、2026-09-05）。
   *
   * AIは同じ並びを別々の指摘として何枚も返してくる。錨をコードの数えた
   * 連続へ付け替えると重なりが見えるので、1枚に畳む。
   * **黙って減らさない**——作者には「同じ場所の話が何件あったか」を伝える
   */
  monotonyMergedCount: number;
  failedChunks: number;
  /** 落ちた回の失敗（終わりの知らせの、次の一手を選ぶ）。読み取れなかった答えは入らない */
  aiFailures: AIError[];
  /** **本文そのものを読めなかった話の数**（見ていない。ログに詳細。`checkDeviations.ts` と同じ） */
  unreadableEpisodes: number;
  cancelled: boolean;
}

export interface CheckProofreadOptions extends SuiteAwareOptions {
  /** 話を絞る。指定しなければ作品全体 */
  filePaths?: string[];
  /**
   * 進み具合の届け先（作者の報告、2026-08-29）。
   * 提案パネルへ出すために使う。渡されなければ何もしない
   */
  onProgress?: CheckProgress;
  /**
   * 作品の中の未保存（作者の判断 2026-11-02。`features/presave.ts`）。
   * 確認の窓に「未保存の N 件を保存してから実行します」と書き、［実行］で保存する
   */
  presave?: ConfirmPresave;
  /**
   * 保存つきの確認で、作者がもう［実行］を選んだ（保存した本文で読み直す2回目）。
   * 確認は出さない。**外から渡さない**——このファイルの中の読み直しだけが立てる
   */
  presaved?: boolean;
}

export async function checkProofread(
  work: WorkEntry,
  registry: AIRegistry,
  options: CheckProofreadOptions = {}
): Promise<ProofreadRunResult | undefined> {
  useLogFile(work.folderPath);
  // 以後の行はこの作品のログへ書き続ける（AIを待つあいだに別の作品の画面が
  // 開かれても紛れない。`workLog` の説明、2026-10-10 の実機）
  const log = workLog(work.folderPath);

  const resolved = await ensureConfigured(registry, "proofread");
  if (!resolved) return undefined;

  // **モデル情報はここで1回だけ引く**（設計書6.27.10）。以前はチャンクを
  // 作る側が引き、取れないときは黙って `?? 8192` へ落ちていた——131,072の
  // モデルでもチャンクが1,500字になり、キャッシュが全滅して呼び出し回数が
  // 十数倍になる。作者には「急に遅くなった」としか見えない
  const info = await resolveModelInfoOrWarn({
    registry,
    feature: "proofread",
    provider: resolved.provider,
    model: resolved.model,
    actionLabel: "推敲",
  });
  if (!info) return undefined;

  // **応答の見込みに実測を使う**（設計書6.65.16の2）
  const outputTuning = { providerId: resolved.provider.id, model: resolved.model };
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    outputTuning.providerId,
    outputTuning.model,
    "proofread"
  );
  // **場所の確保（上）と、実際に送る上限（下）は別物である**（設計書6.77の
  // 第2段）。上を上限として送ると、測っていないモデルでは上限が設定値の
  // 半分になり、長い応答が途中で切れる
  const sendOutputTokens = resolveOutputTokensForSend(
    outputTuning.providerId,
    outputTuning.model,
    "proofread"
  );

  const prepared = await collectChunks(work, info, options, outputTuning);
  if (!prepared) return undefined;
  const {
    chunks,
    narrativeStyle,
    keepWords,
    styleNote,
    archaicWork,
    narratorSlips,
    wordMeanings,
    viewpointNarrator,
    unreadableEpisodes,
  } = prepared;
  if (chunks.length === 0) {
    vscode.window.showWarningMessage(
      noBodyNotice("推敲していません", unreadableEpisodes, "推敲できる本文がありませんでした。")
    );
    return undefined;
  }

  const cache = new ChunkCache(work);
  await cache.load();
  const cacheKeyBase = {
    feature: "proofread",
    promptVersion: PROOFREAD_VERSION,
    providerId: resolved.provider.id,
    model: resolved.model,
  };

  const pending = chunks.filter((chunk) => !cache.get(chunk.hash, cacheKeyBase));
  // **未保存があるときは、処理済みばかりでも確認を出す**（作者の判断 2026-11-02）。
  // ここで読んだのは保存前のファイルなので「処理済み」は当てにならない。
  // 確認で保存してから読み直す
  const presaveCount = options.presave?.count ?? 0;
  if (pending.length > 0 || presaveCount > 0) {
    // **モデル名を渡す。** LM Studioをこの場から起こしたとき、
    // 起こした直後に読み込ませるために要る（`aiConnectivity.ts`）
    if (
      !(await confirmProviderReachable(resolved.provider, "推敲", resolved.model))
    ) {
      return undefined;
    }
    const maxIssues = chunks.reduce(
      (sum, chunk) => sum + issueBudget(chunk.text.length),
      0
    );
    const detail = [
      `${chunks.length}チャンク中 ${pending.length}件を処理します` +
        `（処理済み ${chunks.length - pending.length}件はスキップ）。`,
      // **どれくらいかかるかを先に出す**（設計書6.8.19）
      estimateRunTimeText({
        providerId: resolved.provider.id,
        model: resolved.model,
        feature: "proofread",
        count: pending.length,
        // 送る本文の量。読み込みの時間を足す（設計書6.8.19）
        inputChars: pending.map((chunk) => chunk.text.length),
      }),
      // **まとめ方を変えると、キャッシュが総入れ替えになる。** 何も
      // 変えていないのに全件が対象になると、作者は不具合だと思う
      pending.length === chunks.length && chunks.length > 1
        ? "（前回から本文の分け方が変わっているため、今回はすべて送り直します）"
        : "",
      "",
      // 見る観点の列挙と「書き換えません」は置かない（設計書6.82.1）。観点は結果の
      // 分類（提案パネルの見出し）に出る。処理量・時間・料金・件数の上限は残す
      // **上限の値を書き写さない。** 定数を変えたときに、画面だけが
      // 古い数字を言い続ける（2026-09-18 に 3 → 5 へ変えて気づいた）
      `指摘は多くても ${maxIssues}件までに絞ります（1000字あたり${MAX_ISSUES_PER_1000_CHARS}件）。`,
      "",
      "本文は書き換えません。 指摘を1件ずつ確認して適用します。",
      localAiDestinationLine(resolved.provider.id),
      resolved.provider.isPaid
        ? `\n${paidCostLines(resolved.provider.displayName).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    if (options.suiteConfirmed) {
      // まとめ実行が先に1回だけ確認している（設計書6.80）。
      // **飛ばした中身はログへ残す**——絞り込みの上限や課金の断りは、
      // この確認の中にしか書かれていない
      log.step(`推敲：まとめ実行のため確認を省略\n${detail}`);
    } else if (options.presaved) {
      log.step("推敲：保存つきの確認で実行が選ばれたので、保存した本文で読み直しました");
    } else {
      // 大きいモデルの案内はここでは出さない（作者の裁定 2026-10-25
      // 「誤字脱字だけ残す」。モデルを自分から勧めないため）
      const confirmed = await confirmRun(
        `${work.title} の推敲を行います。`,
        "実行",
        {
          detail,
          remember: { id: "ai.run.checkProofread", ai: confirmAiOf(resolved.provider, resolved.model) },
          // 推し量った作品なら「訊かない」を覚えていても訊く
          work,
          presave: options.presave,
        }
      );
      if (!confirmed) return undefined;
      // 保存した。**読んだ本文は保存前のもの**なので、初めから読み直す
      // （見積もりの数も、保存した本文で数え直したものになる）
      if (presaveCount > 0) {
        return checkProofread(work, registry, {
          ...options,
          presave: undefined,
          presaved: true,
        });
      }
    }
  }

  log.step(
    `推敲を開始: ${work.title} / ${resolved.provider.displayName} / ` +
      `${resolved.model} / ${chunks.length}チャンク / v${PROOFREAD_VERSION}`
  );

  const provider = resolved.provider;
  const model = resolved.model;

  const issues: ProofreadIssue[] = [];
  let rejectedCount = 0;
  /**
   * 検証で落とした理由。**最後にまとめて操作ログへ出す**（設計書6.8）。
   * チャンクごとに出すと、19話ぶんで同じ行がログを埋める
   */
  const rejectedReasons: string[] = [];
  let overBudgetCount = 0;
  let monotonyDroppedCount = 0;
  let monotonyMergedCount = 0;
  let failedChunks = 0;
  const aiFailures: AIError[] = [];
  let cancelled = false;
  // 待っても直らない失敗を掴んだら、残りのチャンクは試さない
  let fatalFailure = "";
  // レート上限で待った回数と時間（チャンクをまたいで数える。`rateLimitRetry.ts`）
  const rateLimit = newRateLimitRetryState();
  /**
   * 何チャンクまでAIへ送ったか。**最後に「推敲を終了」の1行を残すのに要る**
   * （誤字脱字・矛盾と同じ形。`test/unit/cross/checkEndLog.test.ts`）。
   *
   * **数えるのは送ったものだけである**（作者の指摘、2026-09-06）。
   * キャッシュ命中まで分母に入れると、実際には1件しか動かない実行が
   * 「1/7」のまま止まったように見える。分母は分け直しで増えるので、
   * `pending.length` とは別に持つ。
   */
  let chunksDone = 0;
  let chunksTotal = pending.length;
  /** 処理済みで飛ばした数。分母が小さくなっている断りとして画面へ添える */
  const skippedChunks = chunks.length - pending.length;

  // **ほかの一括処理と重ならないよう、実行の札を取る**（設計書6.76）。
  // 関所（送信を1件ずつ）だけだと、機能どうしが交互に流れて
  // モデルの読み込み直しが往復する
  await withAiTurnProgress(
    "推敲しています",
    {
      label: "推敲",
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

      // **切り詰められたら、まとめたぶんを話ごとに戻して試し直す。**
      // まとめると出力も増えるので、上限に当たる見込みが上がる。
      // 分け直した分は、受け取り（`settle`）が親の直後へ差し込む。
      //
      // **クラウドのAIへは3つまで同時に送る**（設計書6.76.3）。受け取りは
      // チャンクの順なので、指摘の並びと控えへの書き込みは1つずつのころと同じ
      type Sent =
        | { kind: "cached"; raw: unknown }
        | { kind: "asked"; asked: AskResult };
      await runOrderedQueue<Chunk, Sent>(chunks, {
        concurrency: concurrentChunksFor(provider.id),
        canStart: () => !token.isCancellationRequested && !fatalFailure,
        // レート上限で待っているあいだは、残りを新しく送らない
        holdBeforeStart: () => rateLimit.activeWait,
        send: async (chunk) => {
          const cached = cache.get(chunk.hash, cacheKeyBase);
          if (cached !== undefined) return { kind: "cached", raw: cached };
          const asked = await ask(chunk);
          // **キャッシュ命中は数えない。** 進みが一気に飛んで待ち時間が
          // 読めなくなるうえ、分子が分母（送る件数）を超える。
          // 進みは終わった数で出す（同時に送ると、終わる順は送った順と揃わない）
          chunksDone++;
          const eta = runEta.step(chunksDone, chunksTotal);
          progress.report({
            message: `${chunksDone}/${chunksTotal}${eta.suffix}`,
            increment: 100 / Math.max(chunksTotal, 1),
          });
          // 提案パネルにも同じ進みを出す（作者は結果が出る場所で待っている）
          options.onProgress?.(
            chunksDone,
            chunksTotal,
            skippedChunks,
            eta.remaining
          );
          return { kind: "asked", asked };
        },
        settle: async (chunk, sent) => {
          let raw: unknown | undefined;
          if (sent.kind === "cached") {
            raw = sent.raw;
          } else {
            const asked = sent.asked;
            if (asked.ok) {
              raw = asked.value;
              // 繰り返しで途中止めした答えも控え、印を残す（設計書6.77 の 15）。
              // **控えへは受け取りの順で書く**（同時に送っても書き込みの形を変えない）
              await cache.set(chunk.hash, cacheKeyBase, asked.value, {
                stoppedEarly: asked.stoppedEarly,
              });
            } else if (asked.overflow) {
              // 上限に入らなかった。まとめたぶんを戻す→半分に割る→諦める
              const retry = retryOnOverflow(chunk, asked.overflow);
              if (retry.kind === "split") {
                chunksTotal += retry.parts.length;
                log.step(`${chunk.hash}: ${retry.note}`);
                return retry.parts;
              }
              // **黙って飛ばさない。** 理由を残して次のチャンクへ進む
              failedChunks++;
              aiFailures.push(asked.overflow);
              log.failure("推敲", { チャンク: chunk.hash, 理由: retry.note });
            } else if (asked.truncated) {
              const parts = splitMergedChunk(chunk);
              if (parts.length > 1) {
                chunksTotal += parts.length;
                return parts;
              }
              // **1話だけでも切り詰められたら、もう分ける先が無い。** ここで数えないと、
              // その話は推敲されていないのに終わりの1行が「失敗 0件」になり、済んだように
              // 見える（0.107.2 まで）。誤字脱字と同じく失敗1件と数える。理由は `ask` が
              // 「応答が上限で切り詰められました」「応答が空でした」としてログへ残している
              failedChunks++;
            }
          }
          if (raw === undefined) return undefined;

          const validated = validateProofreadIssues(
            raw,
            chunk,
            keepWords,
            viewpointNarrator,
            // 文語調の作品では漢字ひらきを落とす（プロンプト設計書 P-10）
            archaicWork
          );
          rejectedCount += validated.rejected.length;
          // **落とした理由を残す**（設計書6.8）。総数だけでは、指摘が少ないのが
          // 「本当に無い」のか「検証で消しすぎ」なのか切り分けられない
          rejectedReasons.push(...validated.rejected.map((entry) => entry.reason));
          overBudgetCount += validated.rejected.filter(
            (entry) => entry.reason === "over_budget"
          ).length;
          monotonyDroppedCount += validated.rejected.filter(
            (entry) => entry.reason === "not_monotonous"
          ).length;
          monotonyMergedCount += validated.rejected.filter(
            (entry) => entry.reason === "monotony_duplicate"
          ).length;
          for (const issue of validated.accepted) {
            // **どのファイルの何行目かを、ここで確定させる。** まとめたチャンクでは
            // AIが返す行番号がまとめた本文の通し番号になっており、そのまま使うと
            // 別の話のファイルの、まったく違う行を書き換える。
            // 語尾単調の説明文（行範囲が入る）も、ここで組み上がる
            const located = locateProofreadIssue(chunk, issue);
            if (!located) {
              // **どの行だったかを残す**（設計書6.8）。まとめ方を疑うときの
              // 唯一の手掛かりになる
              log.step(`推敲：行番号 ${issue.line} を元のファイルへ戻せず除外`);
              rejectedCount++;
              continue;
            }
            issues.push({ ...located, chunkHash: chunk.hash });
          }
          return undefined;
        },
      });

      /**
       * 応答。切り詰められたとき（印が無いまま空で返ったときを含む）、
       * または**上限に入らなかったとき**だけ、小さくして試し直す（設計書6.27.10）。
       * `truncated` は「話ごとに戻してよい」の印として使う
       */
      type AskResult =
        | { ok: true; value: unknown; stoppedEarly?: GenerateResult["stoppedEarly"] }
        | { ok: false; truncated: boolean; overflow?: AIError };

      async function ask(chunk: Chunk): Promise<AskResult> {
        try {
          const bodyWithLines = withLineNumbers(chunk);
          const userPrompt = buildProofreadPrompt({
            chunkTextWithLineNumbers: bodyWithLines,
            narrativeStyle,
            styleNote,
            maxIssues: issueBudget(chunk.text.length),
          });

          // **レート上限は、示された時間だけ待って同じチャンクをやり直す**
          // （`rateLimitRetry.ts`。さくらは毎分の上限が低く、1本ずつでも当たる）
          const response = await callWithRateLimitWait(
            () =>
              provider.generate({
            systemPrompt: PROOFREAD_SYSTEM_PROMPT,
            userPrompt,
            model,
            // 言い回しの提案なので、事実の突き合わせより少しだけ揺らす
            temperature: PROOFREAD_TEMPERATURE,
            maxOutputTokens: sendOutputTokens,
            plannedOutputTokens,
            jsonSchema: PROOFREAD_SCHEMA as unknown as object,
            disableThinking: true,
            signal: controller.signal,
            meta: {
              feature: "proofread",
              workFolder: work.folderPath,
              parts: measureParts(userPrompt, {
                本文: bodyWithLines.length,
                作法: styleNote.length,
              }),
            },
              }),
            rateLimit,
              rateLimitWaitHooks({
                sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
                report: (message) => progress.report({ message }),
                log: log.step,
                position: () => `${chunksDone}/${chunksTotal}`,
              })
            );

          const parsed = parseProofreadResult(response.text);
          if (!parsed) {
            // **切り詰められたのなら、まとめたせいかもしれない。**
            // 話ごとに戻せば通る見込みがある（捨てるより試すほうがよい）。
            // **印が無くても、空で返ったら同じに扱う**（作者の裁定、2026-10-15 の3）。
            // 提供元によっては上限に当たっても印を立てずに空を返し、誤字脱字は
            // その形も話ごとに戻していた（`checkTypos.ts` の `!res.text.trim()`）。
            // 空でない読めない答えは戻さない——壊れた答えを返し続けるモデルで、
            // 送る回数だけが増えるため（誤字脱字と同じ線）
            const empty = !response.text.trim();
            const splittable = response.truncated === true || empty;
            if (!splittable) failedChunks++;
            log.failure("推敲", {
              チャンク: chunk.hash,
              理由: response.truncated
                ? "応答が上限で切り詰められました"
                : empty
                  ? "応答が空でした"
                  : "応答を読み取れません",
              応答: responseExcerptForLog(response.text),
            });
            return { ok: false, truncated: splittable };
          }
          // 控えへの書き込みは受け取り（`settle`）で、チャンクの順に行う
          return { ok: true, value: parsed, stoppedEarly: response.stoppedEarly };
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted") {
            return { ok: false, truncated: false };
          }
          // **入らなかったときは、失敗として数える前に分け直しへ回す**。
          // そのまま数えると、そのチャンクは一度も推敲されないまま終わる
          if (isContextOverflow(error)) {
            return { ok: false, truncated: false, overflow: error };
          }
          // **同じ失敗を積まない。** 環境側の失敗はどのチャンクでも同じに
          // なるので、1回目で止めて理由を1つだけ残す（作者のログで9件並んだ）
          if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
            // まとめ実行の段なら「途中で止まった」と渡す（設計書6.120.7）
            reportStepStopped("proofread", error, resolved?.provider.displayName);
            fatalFailure = `${rateLimitGiveUpNote(rateLimit)}${error.message} ${recoveryForAIError(error)}`.trim();
            log.step(`残りのチャンクは試しません: ${fatalFailure}`);
          }
          failedChunks++;
          if (error instanceof AIError) aiFailures.push(error);
          log.failure("推敲", {
            チャンク: chunk.hash,
            詳細:
              error instanceof AIError
                ? `${error.message} ${recoveryForAIError(error)}`
                : error instanceof Error
                  ? error.message
                  : String(error),
          });
          return { ok: false, truncated: false };
        }
      }
    }
  );

  await cache.save();

  if (rejectedReasons.length > 0) {
    // 種別の名前をそのまま出す（`core/proofreadValidation.ts` の
    // `RejectedProofreadIssue` に、それぞれの意味が書いてある）
    log.step(
      `推敲：検証で除外 ${rejectedReasons.length}件` +
        `（${summarizeReasons(rejectedReasons)}）`
    );
  }
  if (monotonyDroppedCount > 0) {
    // **どれだけ数え違えていたかを残す。** この観点は実モデルでの当たり具合を
    // まだ測れていないので、記録が測る手掛かりになる
    log.step(
      `語尾単調：数え直して4連続未満だったため${monotonyDroppedCount}件除外`
    );
  }
  if (monotonyMergedCount > 0) {
    log.step(`語尾単調：同じ連続の重複${monotonyMergedCount}件をまとめた`);
  }

  /*
    **語り手の名前が地の文に出る所は、コードが数えたものを並べる**（設計書6.9.2）。

    上限（`issueBudget`）には数えない——AIの出しすぎを抑える網であって、
    コードが本文から数えた箇所を削るためのものではない。
    **作者が「直さない」と決めた語を含むなら出さない**（AIの指摘と同じ扱い）。
    **AIが同じ行に「視点」を出していたら、コードの側を残す**——説明が
    語り手と名前を名指しし、修正案も持っているので、作者には読みやすい。
  */
  const slipsShown = narratorSlips.filter(
    (slip) => !isKeptWord(slip.original, keepWords)
  );
  const slipLines = new Set(
    slipsShown.map((slip) => `${slip.filePath}|${slip.line}`)
  );
  const withoutDuplicates = issues.filter(
    (issue) =>
      issue.reason !== "視点" || !slipLines.has(`${issue.filePath}|${issue.line}`)
  );
  const accepted = sortProofreadIssues<ProofreadIssue>([
    ...withoutDuplicates,
    ...slipsShown,
    // 意味を取り違えやすい言葉（設計書6.9.5）。同じく上限には数えない
    ...wordMeanings.filter((issue) => !isKeptWord(issue.target, keepWords)),
  ]);

  /*
    **開始したら、必ず終了の1行を残す**（実機確認 2026-09-06）。

    これまでは「推敲を開始」のあと、検証の取り下げ行で途切れていた。
    操作ログだけを見ると、終わったのか途中で落ちたのかが分からず、
    完走しているのに作者が待ち続けた。誤字脱字・矛盾と同じ形にそろえる。

    中止・打ち切りでもここへ来る——`withAiTurnProgress` は札を取れなければ
    本体を走らせずに戻り、ループの `break` も関数の外へは抜けないため、
    どの経路でも「そこまで何チャンク見たか」が残る。
  */
  log.step(
    `推敲を終了: ${chunksDone}/${chunksTotal}` +
      `（失敗 ${failedChunks}件 / 指摘 ${accepted.length}件` +
      ` / 検証で除外 ${rejectedCount}件` +
      (skippedChunks > 0 ? ` / 処理済み ${skippedChunks}件はスキップ` : "") +
      (chunksTotal > pending.length
        ? ` / 入り切らず ${chunksTotal - pending.length}回に分けた`
        : "") +
      (cancelled ? " / 中止された" : "") +
      (fatalFailure ? " / 途中で打ち切った" : "") +
      "）"
  );

  return {
    issues: accepted,
    rejectedCount,
    overBudgetCount,
    monotonyDroppedCount,
    monotonyMergedCount,
    failedChunks,
    aiFailures,
    unreadableEpisodes,
    cancelled,
  };
}

/**
 * 本文を読み、固定費を測り、その残りでチャンクへ切る。
 *
 * **読むのと切るのを分けてある**（設計書6.27.10）。切る大きさは、指示と
 * 作法が何字あるかを測ってからでないと決められないが、その作法（styleNote）を
 * 決めるには本文が要る。読む → 測る → 切る、の順にすれば一度で済む。
 *
 * 作法（人称・文語かどうか）は呼び出し側でも使うので、一緒に返す。
 */
async function collectChunks(
  work: WorkEntry,
  /** 呼び出し側が引いたモデル情報。**ここでは引き直さない**（1回だけ引く） */
  info: ModelInfo,
  options: CheckProofreadOptions,
  /** 未チューニングの安全既定・書ける量の絞り込み用（設計書6.65.16） */
  outputTuning: { providerId: string; model: string }
): Promise<
  | {
      chunks: Chunk[];
      /** 作品の人称・文体（プロットから読む）。無くても推敲はできる */
      narrativeStyle: string;
      /** 作者が「直さない」と決めた語 */
      keepWords: KeepWord[];
      /** AIへ渡す作法の説明 */
      styleNote: string;
      /**
       * 作品が文語調か（文体メモと同じ判定）。検算で漢字ひらきを落とすのに使う。
       * 文体メモと同じ値から取るので、AIへ伝えた前提と検算の前提がずれない
       */
      archaicWork: boolean;
      /** コードで見つけた、語り手の名前が地の文に出る所（設計書6.9.2） */
      narratorSlips: ProofreadIssue[];
      /** コードで見つけた、意味を取り違えやすい言葉（設計書6.9.5） */
      wordMeanings: ProofreadIssue[];
      /**
       * 作品全体で決まった語り手（検算の視点の札へ渡す）。決まらなければ null。
       * 代名詞の無い一人称の場面を語り手の場面と見なすのに使う（設計書6.9.2）
       */
      viewpointNarrator: ViewpointNarrator | null;
      /** 見る対象なのに、本文を読めなかった話の数 */
      unreadableEpisodes: number;
    }
  | undefined
> {
  const scan = await scanWork(work, { announce: !options.filePaths });
  const memoMarkers = await readMemoMarkers(work);
  const isTarget = (filePath: string): boolean =>
    !options.filePaths ||
    options.filePaths.some(
      (wanted) =>
        path.resolve(wanted).toLowerCase() ===
        path.resolve(filePath).toLowerCase()
    );

  // **切る前の本文をいったん溜める**（設計書6.27.10）
  const sources: EpisodeBodySource[] = [];
  /*
    **語り手を決めるための本文は、絞っても全話から取る**（設計書6.9.2）。
    1話だけでは一人称の数が決める下限に届かない（台の第1話は「俺」が9回で、
    下限は10回）。1話だけ推敲したときに限って黙る、という食い違いを作らない。
    読むだけで、AIへは送らない。
  */
  const narrationBodies: string[] = [];
  let unreadableEpisodes = 0;

  for (const episode of scan.episodes) {
    // 競合マーカーのあるファイルはAI処理をブロックする
    if (episode.hasConflictMarkers) continue;
    let text: string;
    try {
      text = (await readTextFile(episode.filePath)).text;
    } catch (error) {
      // **記録して数える。** 黙って落とすと、作者には「その話には何も無かった」と見える。
      // 語り手を決めるためだけに読む話（対象の外）は、見ていない話に数えない
      if (isTarget(episode.filePath)) unreadableEpisodes++;
      logFailure("推敲：本文の読み込み", {
        ファイル: episode.filePath,
        詳細: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    // **合本は話ごとに分ける**（`core/episodeChunks.ts`）。丸ごと1つに
    // すると、全チャンクの話数が先頭の話数になる
    const parts = episodeBodySources(episode.filePath, text, episode);
    narrationBodies.push(...parts.map((part) => blankMemoLines(part.body, memoMarkers)));
    if (isTarget(episode.filePath)) sources.push(...parts);
  }

  const { issues: narratorSlips, viewpointNarrator } =
    await findNarratorSlipsInSources(work, sources, narrationBodies.join("\n"), memoMarkers);

  const wordMeanings = findWordMeaningsInSources(sources, memoMarkers);

  const narrativeStyle = await readNarrativePerson(work);
  // 作者が「直さない」と決めた語。推敲は原文まるごとを置き換えるので、
  // 含まれていたら指摘ごと出さない
  const keepWords = await new KeepWordStore(work).loadWords();

  // **誤字脱字と同じ作法を渡す**（設計書6.8.14）。片方だけに渡すと、
  // 同じ本文について機能ごとに違う前提で判断することになる
  const workStyle = collectWorkStyle({
    // 全話を繋いで見る。1話だけでは一人称も文語かも決められない。
    // **シーンメモは落とす**（`splitIntoChunks` が本文から消すのと同じ）
    bodyText: sources.map((source) => blankMemoLines(source.body, memoMarkers)).join("\n"),
    narrativePerson: narrativeStyle,
    keepWords: keepWords.map((entry) => entry.word),
  });
  const styleNote = buildStyleNote(workStyle);

  // **本文を空にしてプロンプトを組み、その字数を固定費とする**（設計書6.27.10）。
  // `maxIssues` は本文の長さで変わるが、桁は変わらない（数字1つ）ので0で測る
  const overheadChars =
    PROOFREAD_SYSTEM_PROMPT.length +
    buildProofreadPrompt({
      chunkTextWithLineNumbers: "",
      narrativeStyle,
      styleNote,
      maxIssues: 0,
    }).length;

  // **設定を見るようにした**（設計書6.23）。以前はここだけ設定を無視して
  // いつも自動で決めており、作者が字数を指定しても効かなかった
  const chunkSettings = readChunkSettings(
    info.contextWindow,
    {
      overheadChars,
      outputTokens: resolveOutputTokensForPlanning(
        outputTuning.providerId,
        outputTuning.model,
        "proofread"
      ),
    },
    // 機能名を添えると、待ち時間の上限に収まる大きさにもする（2026-09-23）
    { ...outputTuning, feature: "proofread" }
  );
  const maxChars = chunkSettings.chunk.chars;

  // 合本の中の話だけは、ここで元の大きさまで詰め直す（写しは作らない）
  const chunks: Chunk[] = chunksOfSources(sources, {
    memoMarkers,
    maxChars,
    mergeChars: chunkSettings.mergeChars,
  });

  logStep(`推敲のチャンク: ${describeChunkSettings(chunkSettings)}`);

  // **1話ずつ送ると、指示のほうが本文より大きい。** 誤字脱字と同じ理由で
  // 隣どうしをまとめる（設計書6.8.10）。返ってきた行番号は
  // `locateChunkLine` で元のファイルへ戻す
  const mergeChars = chunkSettings.mergeChars;
  return {
    chunks:
      mergeChars > 0
        ? mergeAdjacentChunks(chunks, { maxChars: mergeChars })
        : chunks,
    narrativeStyle,
    keepWords,
    styleNote,
    archaicWork: workStyle.archaic,
    narratorSlips,
    wordMeanings,
    viewpointNarrator,
    unreadableEpisodes,
  };
}

/**
 * 意味を取り違えやすい言葉（敷居が高い・破天荒 など）を、**コードで**拾う（設計書6.9.5）。
 *
 * AIを呼ばないので処理量はかからず、処理済みの話でも毎回出る。**修正案は必ず空**
 * ——どちらの意味で使っているかはコードでは分からず、直すかどうかは作者が決める
 * （提案パネルは、修正案が空なら［適用］を出さず「まとめて適用」でも掴まない）。
 */
function findWordMeaningsInSources(
  sources: readonly EpisodeBodySource[],
  memoMarkers: MemoMarkers
): ProofreadIssue[] {
  const issues = sources.flatMap((source) =>
    findWordMeanings(source.body, memoMarkers).map(
      (hit): ProofreadIssue => ({
        filePath: source.filePath,
        // 合本から切り出した話は、元ファイルの行へ戻す
        line: source.lineOffset + hit.line,
        original: hit.original,
        target: hit.target,
        suggestion: "",
        reason: WORD_MEANING_REASON,
        explanation: describeWordMeaning(hit.entry),
        // 「低」は既定で隠れる
        confidence: "medium",
        chunkHash: `wordMeaning:${path.basename(source.filePath)}`,
      })
    )
  );
  logStep(`推敲：意味を取り違えやすい言葉 ${issues.length}件`);
  return issues;
}

/**
 * 語り手の名前が地の文に三人称で出る所を、**コードで**探す（設計書6.9.2）。
 *
 * AIを呼ばないので処理量はかからない。結果は推敲の「視点」の札で並べる
 * （新しい画面は作らない）。**分からないときは黙る**——語り手が決まらない・
 * その話が語り手の一人称でない・名前がほかの人物と重なる、のどれでも出さない。
 *
 * **人物の資料に読めないファイルがあれば探さない。** 読めなかった人物と
 * 苗字が重なっていても分からず、その苗字を語り手のものとして拾ってしまう。
 *
 * **決まった語り手も一緒に返す**（2026-10-10）。AIの視点の札の検算が、
 * 代名詞の無い一人称の場面を語り手の場面と見なすのに使う。決め方を
 * ここと検算とで分けない（片方だけ決まる日を作らない）ので、黙る条件も同じ。
 */
async function findNarratorSlipsInSources(
  work: WorkEntry,
  sources: readonly EpisodeBodySource[],
  workBodyText: string,
  memoMarkers: MemoMarkers
): Promise<{ issues: ProofreadIssue[]; viewpointNarrator: ViewpointNarrator | null }> {
  const none = { issues: [], viewpointNarrator: null };
  if (sources.length === 0) return none;
  let people: Character[];
  try {
    const loaded = await new CharacterStore(work).loadAll();
    if (loaded.errors.length > 0) {
      logStep(
        `推敲：人物の資料に読めないファイルが${loaded.errors.length}件あるため、` +
          "語り手の名前の確認は行いません"
      );
      return none;
    }
    people = loaded.characters;
  } catch (error) {
    logStep(
      `推敲：人物の資料を読めないため、語り手の名前の確認は行いません（${
        error instanceof Error ? error.message : String(error)
      }）`
    );
    return none;
  }

  const workNarrator = resolveWorkNarrator(workBodyText, people);
  const viewpointNarrator = viewpointNarratorsOf(workNarrator, people);
  if (!viewpointNarrator) return none;

  const issues: ProofreadIssue[] = [];
  const skipped: string[] = [];
  for (const source of sources) {
    // 作者の「地の文の語り手」の印のある話は、その話の語り手で見る（設計書6.5.9）
    const narrator = episodeNarratorOf(workNarrator, people, source);
    const found = findNarratorNameSlips({ text: source.body, narrator, people, memoMarkers });
    if (found.skipped) skipped.push(found.skipped);
    for (const slip of found.slips) {
      issues.push({
        filePath: source.filePath,
        // 合本から切り出した話は、元ファイルの行へ戻す
        line: source.lineOffset + slip.line,
        original: slip.original,
        target: slip.original,
        suggestion: slip.suggestion,
        reason: "視点",
        explanation: describeNarratorNameSlip(slip),
        confidence: "medium",
        // 提案パネルの見分けに使う。AIのチャンクとは別物なので、鍵の形を変える
        chunkHash: `narrator:${path.basename(source.filePath)}`,
      });
    }
  }
  logStep(
    `推敲：語り手（${
      workNarrator
        ? `「${workNarrator.firstPerson}」＝${workNarrator.name}`
        : "作者の指定した話だけ"
    }）の名前が` +
      `地の文に出る所 ${issues.length}件` +
      (skipped.length > 0 ? `（見なかった話 ${summarizeReasons(skipped)}）` : "")
  );
  return { issues, viewpointNarrator };
}
