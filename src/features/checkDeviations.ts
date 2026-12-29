import { confirmAiOf } from "../core/confirmMemory";
import { noBodyNotice } from "../core/unreadableFolders";
import { reportStepStopped } from "../core/suiteAiSignals";
import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import { AIError, recoveryForAIError } from "../ai/types";
import {
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import { scanWork } from "../core/scanner";
import { readTextFile, hashText } from "../core/textFile";
import { blankMemoLines } from "../core/sceneMemo";
import { episodeBodySources, shiftLines } from "../core/episodeChunks";
import { ChunkCache } from "../core/chunkCache";
import { measureParts } from "../core/usageLog";
import {
  capabilityCacheTag,
  capabilityProfile,
  describeCapability,
} from "../ai/capability";
import { SynopsisStore } from "../core/synopsisStore";
import { referenceBudgetChars } from "../core/sizeBudget";
// **切り詰めは `core` に1つだけ置く**（0.66.4）。ここと MCP の道具
// （`mcp/tools/episode.ts`）が別々に持っていると、外から測ったときに
// 製品と違う量を送ることになる
import {
  DEVIATION_MAX_CHAPTER_CHARS,
  PLOT_MAX_CHARS,
  describePlotTrim,
  nearbyDeviationSynopses,
  trimPlotForDeviation,
} from "../core/plotForDeviation";
import { readPlotText } from "../core/plotFile";
import { truncationReasonForLog } from "../core/truncatedResponse";
import { parsePlotMarkdown, writtenPlotSections } from "../core/plotDoc";
import {
  collectedChapterLabel,
  formatChapterLabel,
} from "../core/episodeLabel";
import { readWorkFormat } from "../core/workFormatStore";
import {
  buildDeviationCheckPrompt,
  deviationBudget,
  DEVIATION_CHECK_SCHEMA,
  DEVIATION_CHECK_SYSTEM_PROMPT,
  DEVIATION_CHECK_TEMPERATURE,
  DEVIATION_CHECK_VERSION,
  DEVIATION_TYPES,
  LIGHT_DEVIATION_TYPES,
  type DeviationType,
} from "../prompts/deviationCheck";
import {
  parseDeviationResult,
  salvageDeviationResult,
  sortDeviations,
  validateDeviations,
  type AcceptedDeviation,
} from "../core/deviationValidation";
import {
  startRunEta,
  type CheckProgress,
} from "../views/progress";
import { estimateRunTimeText } from "../ai/runTimeEstimate";
import type { SuiteAwareOptions } from "../core/proofreadingSuite";
import { withAiTurnProgress } from "./aiTurn";
import { confirmProviderReachable } from "./aiConnectivity";
import { paidCostLines } from "../core/paidUsageNotice";
import { confirmRun } from "../views/notify";
import { confirmFormatFit } from "./formatFitPrompt";
import {
  logFailure,
  responseExcerptForLog,
  useLogFile,
  workLog,
} from "../core/logger";
import { localAiDestinationLine } from "./localAiDestination";

/**
 * プロット逸脱・間延び検知（P-11、設計書6.10.2）。
 *
 * **話ごとに見る。** チャンクへ割ると、切れ目の前後がどちらも
 * 「進んでいない」ように見え、間延びの判定が壊れる。
 *
 * **本文は書き換えない。** 逸脱は「プロットと違う」であって
 * 「間違い」ではない。**プロットのほうが古いこともある**（矛盾検知と同じ）。
 *
 * **プロットが無ければ実行しない。** 照らし合わせる相手が無いのに問うと、
 * AIは本文だけを見て「逸脱していそうなこと」を作り出す。
 */

export interface DeviationIssue extends AcceptedDeviation {
  filePath: string;
  chunkHash: string;
}

export interface DeviationRunResult {
  issues: DeviationIssue[];
  rejectedCount: number;
  /** 照らした先がプロットに無かった件数（作者へ伝える価値がある） */
  ungroundedCount: number;
  failedChunks: number;
  /** 落ちた回の失敗（終わりの知らせの、次の一手を選ぶ）。読み取れなかった答えは入らない */
  aiFailures: AIError[];
  /**
   * **本文そのものを読めなかった話の数**（AIへ渡せていない。ログに詳細）。
   *
   * **黙って落とさない。** 文字コードの壊れた話やロックされた話が1つあると、
   * その話だけ検知の対象から抜けるのに、作者には「その話には何も無い」と
   * 見える。
   */
  unreadableEpisodes: number;
  /**
   * プロットを切って送ったときの案内（切らなかったときは undefined）。
   *
   * **黙って切らない。** プロットの末尾を落として問うているのに、
   * 作者からは「その部分については何も指摘が無かった」と見える。
   * 完了報告に**一度だけ**出す（話ごとに繰り返さない）。
   */
  plotTrimmedNote?: string;
  cancelled: boolean;
}

/**
 * プロットにまわしてよい、モデルの上限に対する割合（設計書6.77の第2段、6.27.4）。
 *
 * **世界観と同じ扱いにする**——プロットも「参照資料」であり、逸脱検知に
 * とっては最重要の資料なので、資料の中では最大の枠（25%・30,000字）を与える。
 * 世界観（`worldviewSelect.ts`）と値を揃えてあるが、**寄せない**——
 * どれだけまわしてよいかは用途ごとの判断であり、片方の都合でもう片方が
 * 動くのを避ける（`sizeBudget.ts` が寄せるのは式だけ）。
 *
 * 頭打ちと切り方そのものは `core/plotForDeviation.ts` に置いてある。
 * **外から呼ぶ口（MCP）が同じものを通れるようにするため**で、
 * ここからは再輸出するだけにしてある（0.66.4）。
 */
const PLOT_CONTEXT_RATIO = 0.25;
export { PLOT_MAX_CHARS, describePlotTrim, trimPlotForDeviation };

/**
 * そのモデルでプロットに使ってよい字数。
 *
 * 131,072のモデルなら22,937字、8,192なら1,433字。固定字数だけだと、
 * モデルを小さいものに替えたときにそのまま溢れる（設計書6.27.10の穴2）。
 */
export function plotMaxChars(contextWindow: number | undefined): number {
  return referenceBudgetChars(
    contextWindow,
    PLOT_CONTEXT_RATIO,
    PLOT_MAX_CHARS
  );
}

export interface CheckDeviationsOptions extends SuiteAwareOptions {
  /**
   * 話を絞る（設計書6.8.7）。指定しなければ作品全体。
   *
   * **「はじめの10話だけ試す」ためにある。** モデルを替えて比べたい時期に、
   * 比べるたび全話へ賭けるのでは試せない（作者の指摘、2026-09-20）。
   */
  filePaths?: string[];
  /**
   * 進み具合の届け先（作者の報告、2026-08-29）。
   *
   * **この検知は話ごとに送る。** 数えているのはチャンクではなく話数なので、
   * 出す側（`extension.ts`）は単位を「話」にする
   */
  onProgress?: CheckProgress;
}

export async function checkDeviations(
  work: WorkEntry,
  registry: AIRegistry,
  options: CheckDeviationsOptions = {}
): Promise<DeviationRunResult | undefined> {
  useLogFile(work.folderPath);
  // 以後の行はこの作品のログへ書き続ける（AIを待つあいだに別の作品の画面が
  // 開かれても紛れない。`workLog` の説明、2026-10-10 の実機）
  const log = workLog(work.folderPath);

  // 短編集・SNS記事では、話が続かないので「プロットからの逸脱」が成り立たない
  if (!(await confirmFormatFit(work, "plotReverse"))) return undefined;

  const plot = await loadPlot(work, options);
  if (!plot) return undefined;

  const resolved = await ensureConfigured(registry, "deviation");
  if (!resolved) return undefined;

  const { episodes, unreadableEpisodes } = await collectEpisodes(
    work,
    options.filePaths
  );
  if (episodes.length === 0) {
    vscode.window.showWarningMessage(noBodyNotice("プロット逸脱を検知していません", unreadableEpisodes, "検知できる本文がありませんでした。"));
    return undefined;
  }

  const synopses = await loadSynopses(work);

  // 地力の足りないモデルでは種別を絞り、実行前に断る（設計書6.28）。
  // **この機能は話単位で送るので、コンテキスト長は要らない。**
  // モデル情報が取れなくても止めず、これまでと同じ判定へ落とす
  const modelInfo = await registry.resolveModelInfo("deviation");
  // **パラメータ数も渡す**（0.70.12）。この機能に抑制の仕組みは無いが、
  // 渡さないと `suppressUncertainContradictions` が「取れなかった」扱いで
  // 決まり、嘘の値が `CapabilityProfile` に載ったまま持ち回られる。
  // 次に誰かがこの札を使ったときに同じ罠を踏む
  const capabilityInput = {
    tier: modelInfo?.tier,
    providerId: resolved.provider.id,
    parameterSize: modelInfo?.parameterSize,
  };
  const capability = capabilityProfile(capabilityInput);

  // **プロットにも上限を置く**（設計書6.77の第2段）。プロットは話の数だけ
  // 繰り返し送られるので、ここだけ無上限だと長いプロットの作品で送る量が
  // 跳ね上がる。**話ごとの送信の外で一度だけ切る**——中で切ると、同じ案内を
  // 話数ぶん出すことになる
  const plotBudget = plotMaxChars(modelInfo?.contextWindow);
  const plotTrim = trimPlotForDeviation(plot, plotBudget);
  const plotText = plotTrim.text;
  const plotTrimmedNote = plotTrim.trimmed
    ? describePlotTrim(plotText.length, plot.length)
    : undefined;
  if (plotTrimmedNote) log.step(`プロット逸脱検知：${plotTrimmedNote}`);

  const cache = new ChunkCache(work);
  await cache.load();
  // **プロットが変われば、同じ本文でも答えが変わる。**
  // 含めないと、プロットを直したのに古い指摘が出続ける（矛盾検知と同じ）。
  // **鍵に入れるのは実際に送るほう**（切ったあと）である。全文で鍵を作ると、
  // モデルを小さいものに替えて送る量が変わったのに、前の答えを使い回す
  const cacheKeyBase = {
    feature: "deviation_check",
    // 見る種別が変われば答えも変わるので、鍵にも入れる。絞らないときは
    // 印が空になるので、`high` のモデルの鍵はこれまでと同じままになる
    promptVersion:
      `${DEVIATION_CHECK_VERSION}:` +
      `${capabilityCacheTag(capability, "deviation")}${hashText(plotText).slice(0, 16)}`,
    providerId: resolved.provider.id,
    model: resolved.model,
  };

  const pending = episodes.filter(
    (episode) => !cache.get(episode.hash, cacheKeyBase)
  );
  if (pending.length > 0) {
    // **モデル名を渡す。** LM Studioをこの場から起こしたとき、
    // 起こした直後に読み込ませるために要る（`aiConnectivity.ts`）
    if (
      !(await confirmProviderReachable(
        resolved.provider,
        "プロット逸脱の検知",
        resolved.model
      ))
    ) {
      return undefined;
    }
    const detail = [
      `${episodes.length}話中 ${pending.length}話を処理します` +
        `（処理済み ${episodes.length - pending.length}話はスキップ）。`,
      // **どれくらいかかるかを先に出す**（設計書6.8.19）
      estimateRunTimeText({
        providerId: resolved.provider.id,
        model: resolved.model,
        feature: "deviation_check",
        count: pending.length,
        // 1話ごとに本文とプロットを送る。読み込みの時間を足す（設計書6.8.19）
        inputChars: pending.map((episode) => episode.text.length + plotText.length),
        unit: "話",
      }),
      "",
      "本文は書き換えません。 プロットと違う箇所を並べるだけで、",
      "プロットのほうが古いこともあります。",
      // **実測に基づく断り。** 黙って動かして0件を返すより、
      // 先に「効かない」と言うほうがよい（設計書6.10.2）。
      // **「手元の」でも「Ollama」でもなく、地力で言う**——同じことは
      // LM Studio の小さいモデルでも、クラウドの小さいモデルでも起きる
      capability.warnDeviationIneffective
        ? "\n小さめのモデルでは、この機能はほとんど働きません。\n" +
          "実データで5回測ったところ、gemma4:e4b と gemma4:12b は\n" +
          "プロットに載せた話と外した話を見分けられませんでした。\n" +
          "20B以上のモデル（手元なら gemma4:26b など）か、\n" +
          "Claude・ChatGPT・Gemini をお使いください。\n" +
          "（このモデルでは「間延び」も見ません。判定が難しく的外れが増えるため）"
        : "",
      // 種別を絞ると鍵が変わり、キャッシュが総入れ替えになる
      pending.length === episodes.length && episodes.length > 1
        ? "\n（見る種別が前回から変わっているため、今回はすべて送り直します）"
        : "",
      localAiDestinationLine(resolved.provider.id),
      resolved.provider.isPaid
        ? `\n${paidCostLines(resolved.provider.displayName, pending.length).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    if (options.suiteConfirmed) {
      // まとめ実行が先に1回だけ確認している（設計書6.80）。
      // **飛ばした中身はログへ残す**——「小さめのモデルではほとんど働きません」
      // という実測に基づく断りは、この確認の中にしか書かれていない
      log.step(`プロット逸脱検知：まとめ実行のため確認を省略\n${detail}`);
    } else {
      const confirmed = await confirmRun(
        `${work.title} のプロット逸脱を検知します。`,
        "実行",
        { detail, remember: { id: "ai.run.checkDeviations", ai: confirmAiOf(resolved.provider, resolved.model) }, work }
      );
      if (!confirmed) return undefined;
    }
  }

  log.step(
    `プロット逸脱検知を開始: ${work.title} / ${resolved.provider.displayName} / ` +
      `${resolved.model}（${describeCapability(capabilityInput, capability, "deviation")}） / ` +
      `${episodes.length}話 / v${DEVIATION_CHECK_VERSION}`
  );

  const types: readonly DeviationType[] = capability.narrowDeviationTypes
    ? LIGHT_DEVIATION_TYPES
    : DEVIATION_TYPES;
  const provider = resolved.provider;
  const model = resolved.model;
  // **応答の見込みに実測を使う**（設計書6.65.16の2、6.77の第2段）。
  // 渡さないと、Ollamaの `num_ctx` が既定の8,192で確保される
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    resolved.provider.id,
    model,
    "deviation_check"
  );
  // **場所の確保（上）と、実際に送る上限（下）は別物である**（設計書6.77の
  // 第2段）。上を上限として送ると、測っていないモデルでは上限が設定値の
  // 半分になり、長い応答が途中で切れる
  const sendOutputTokens = resolveOutputTokensForSend(
    resolved.provider.id,
    model,
    "deviation_check"
  );

  const issues: DeviationIssue[] = [];
  let rejectedCount = 0;
  let ungroundedCount = 0;
  let failedChunks = 0;
  const aiFailures: AIError[] = [];
  let cancelled = false;
  /**
   * 何話をAIへ送ったか。**最後に「プロット逸脱検知を終了」の1行を残すのに
   * 要る**（誤字脱字・矛盾と同じ形。`test/unit/cross/checkEndLog.test.ts`）。
   * この検知はチャンクではなく話ごとに送るので、分母は `pending.length`
   * （＝実際に送る話数。処理済みは含めない。作者の指摘、2026-09-06）。
   */
  let episodesDone = 0;

  // **ほかの一括処理と重ならないよう、実行の札を取る**（設計書6.76）。
  // 関所（送信を1件ずつ）だけだと、機能どうしが交互に流れて
  // モデルの読み込み直しが往復する
  await withAiTurnProgress(
    "プロットとの食い違いを見ています",
    {
      label: "プロットからの逸脱の検知",
      // **まとめ実行から呼ばれたら、札は取らない**（設計書6.76・6.80）。
      // まとめ実行のほうが丸ごと持っているので、ここで取ると自分の札を
      // 自分で待つ形になり、永久に進まない
      alreadyHeld: options.suiteHoldsRun,
      onCancelled: () => (cancelled = true),
    },
    async (progress, token) => {
      // **輪に入る直前に時計を作る**（設計書6.8.19）。単位は「話」
      // ——この検知だけはチャンクではなく話ごとに送る
      const runEta = startRunEta("話");
      const controller = new AbortController();
      token.onCancellationRequested(() => {
        cancelled = true;
        controller.abort();
      });

      for (const episode of episodes) {
        if (token.isCancellationRequested) break;

        const cached = cache.get(episode.hash, cacheKeyBase);
        const raw = cached ?? (await ask(episode));
        // **キャッシュ命中は数えない**（作者の指摘、2026-09-06）。
        // 分母を全話にすると、実際に送るのが1話でも「1/19」と出て、
        // 数字が動かないまま数分待たされ、止まったように見える
        if (cached === undefined) {
          episodesDone++;
          const eta = runEta.step(episodesDone, pending.length);
          progress.report({
            message: `${episodesDone}/${pending.length}${eta.suffix}`,
            increment: 100 / Math.max(pending.length, 1),
          });
          // 提案パネルにも同じ進みを出す（作者は結果が出る場所で待っている）
          options.onProgress?.(
            episodesDone,
            pending.length,
            episodes.length - pending.length,
            eta.remaining
          );
        }
        if (raw === undefined) continue;

        const validated = validateDeviations(raw, {
          text: episode.text,
          // **照らすのは「送ったプロット」である。** 切り落とした先の一節を
          // 引いた指摘は、AIが見ていない箇所を当てたことになる（＝根拠が無い）
          plot: plotText,
        });
        rejectedCount += validated.rejected.length;
        ungroundedCount += validated.rejected.filter(
          (entry) => entry.reason === "plot_reference_not_found"
        ).length;
        for (const item of validated.accepted) {
          issues.push({
            ...item,
            // **元ファイルの行へ戻す。** 合本の中の話と、頭書きのある
            // ファイルは、送った本文の1行目がファイルの先頭ではない。
            // ずらさないと「該当箇所へ移動」が別の話の行を指す
            ...shiftLines(item, episode.lineOffset),
            filePath: episode.filePath,
            chunkHash: episode.hash,
          });
        }
      }

      async function ask(episode: Episode): Promise<unknown | undefined> {
        try {
          const bodyWithLines = withLineNumbers(episode.text);
          const surroundingSynopses = nearbyDeviationSynopses(
            synopses,
            episode.chapter
          );
          const userPrompt = buildDeviationCheckPrompt({
            chapterLabel: episode.label,
            plot: plotText,
            chapterTextWithLineNumbers: bodyWithLines,
            surroundingSynopses,
            types,
            maxIssues: deviationBudget(episode.text.length),
          });

          const response = await provider.generate({
            systemPrompt: DEVIATION_CHECK_SYSTEM_PROMPT,
            userPrompt,
            model,
            // 判断を伴うので、事実の突き合わせより少しだけ揺らす
            temperature: DEVIATION_CHECK_TEMPERATURE,
            maxOutputTokens: sendOutputTokens,
            plannedOutputTokens,
            jsonSchema: DEVIATION_CHECK_SCHEMA as unknown as object,
            disableThinking: true,
            signal: controller.signal,
            meta: {
              feature: "deviation_check",
              workFolder: work.folderPath,
              parts: measureParts(userPrompt, {
                本文: bodyWithLines.length,
                // **プロットは話の数だけ繰り返し送られる。** 長いプロットの
                // 作品ほど効いてくるので、**上限で切ったあとの**実際の量を測る
                プロット: plotText.length,
                あらすじ: surroundingSynopses.length,
              }),
            },
          });

          const parsed = parseDeviationResult(response.text);
          if (parsed) {
            // 繰り返しで途中止めした答えも控え、印を残す（設計書6.77 の 15）
            await cache.set(episode.hash, cacheKeyBase, parsed, {
              stoppedEarly: response.stoppedEarly,
            });
            return parsed;
          }

          /*
            **空白だけの行で埋まった応答は、閉じられるところまで読む**
            （残課題8。2026-09-22、さくらのAI `preview/gemma-4-31B-it` の第11話）。
            中身を書き終えたあと空白を出力上限まで書き続けた形で、閉じれば読める。

            **救った結果はキャッシュに覚えない。** 閉じ括弧はこちらが補った
            もので、AIが言い切った答えではない。次の実行で送り直させる
            （失敗から学習しない、と同じ向き。CLAUDE.md 規則5）
          */
          const salvaged = salvageDeviationResult(response.text);
          // **切り詰め・空白で埋まった・変な形で返った、を分ける**（設計書6.77の
          // 第2段）。一緒くたにすると、上限が足りないのかAIの気まぐれなのかが
          // 記録から分からず、直しようがない。空白で埋まったのは上限の不足
          // ではない（上げても空白が長くなるだけ）
          const reason =
            truncationReasonForLog(response) ?? "応答を読み取れません";
          if (salvaged) {
            log.step(
              `プロット逸脱検知（${episode.label}）：${reason}。` +
                "閉じられるところまでで読みました（この話の結果は覚えず、次の実行で送り直します）。"
            );
            return salvaged;
          }
          failedChunks++;
          log.failure("プロット逸脱検知", {
            話: episode.label,
            理由: reason,
            // 末尾の空白は落として残す。空白で埋まった回は、そのままだと
            // 抜粋の残りが空白で潰れ、中身のあとに何が起きたか読めない
            応答: responseExcerptForLog(response.text.trimEnd()),
          });
          return undefined;
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted") {
            return undefined;
          }
          /*
            まとめ実行・全工程実行の段なら、止まった理由を渡す（設計書6.120.7）。
            この機能は落ちた話を飛ばして次へ進むので、1話でも残高切れ・回数の上限・
            読み込めないで落ちれば、その段は走り切っていない
          */
          reportStepStopped("deviation", error, provider.displayName);
          failedChunks++;
          if (error instanceof AIError) aiFailures.push(error);
          log.failure("プロット逸脱検知", {
            話: episode.label,
            詳細:
              error instanceof AIError
                ? `${error.message} ${recoveryForAIError(error)}`
                : error instanceof Error
                  ? error.message
                  : String(error),
          });
          return undefined;
        }
      }
    }
  );

  await cache.save();

  const accepted = sortDeviations(issues) as DeviationIssue[];

  /*
    **開始したら、必ず終了の1行を残す**（実機確認 2026-09-06）。

    これまでは「プロット逸脱検知を開始」のあとが残らず、操作ログだけを
    見ると終わったのか途中で落ちたのかが分からなかった。実機確認では、
    完走しているのに気づけず作者が待ち続けた。誤字脱字・矛盾と同じ形にそろえる。

    中止でもここへ来る——`withAiTurnProgress` は札を取れなければ本体を
    走らせずに戻り、ループの `break` も関数の外へは抜けないため、
    どの経路でも「そこまで何話見たか」が残る。
  */
  log.step(
    `プロット逸脱検知を終了: ${episodesDone}/${pending.length}` +
      `（失敗 ${failedChunks}件 / 指摘 ${accepted.length}件` +
      ` / 検証で除外 ${rejectedCount}件` +
      (episodes.length > pending.length
        ? ` / 処理済み ${episodes.length - pending.length}話はスキップ`
        : "") +
      (cancelled ? " / 中止された" : "") +
      "）"
  );

  return {
    issues: accepted,
    rejectedCount,
    ungroundedCount,
    failedChunks,
    aiFailures,
    unreadableEpisodes,
    plotTrimmedNote,
    cancelled,
  };
}

/**
 * プロットを読む。
 *
 * **中身が空なら実行しない。** 見出しだけのテンプレートを渡しても、
 * 照らし合わせる相手にはならない。**ジャンル・モチーフ・形式・タイトル
 * だけが書かれている状態も同じ**（分類の覚書であって、筋書きではない）。
 */
async function loadPlot(
  work: WorkEntry,
  /** まとめ実行の印。前提が無いときの伝え方が変わる（設計書6.80） */
  suite: SuiteAwareOptions
): Promise<string | undefined> {
  const text = await readPlotText(work);
  // **数え方は前提の判定（6.94の関門）と同じ口を通す**（`writtenPlotSections`）。
  // 別々に数えると、「関門は通ったのに機能が走らない」「関門で止められたのに
  // 機能なら走れた」が起きる。ジャンルやモチーフだけの `plot.md` は
  // ここでも「無い」——タグの一覧に本文を突き合わせても逸脱は見つからない
  const written = writtenPlotSections(parsePlotMarkdown(text).sections);

  if (written.length === 0) {
    // **まとめ実行では、ここで作者を止めない**（設計書6.80）。プロットが
    // 要るのはこの検知だけなので、残りまで巻き添えで止めない。
    // 理由は最後のまとめへ一言として並べる
    if (suite.suiteConfirmed) {
      // **「失敗」と言わせない**（作者の指摘、2026-09-06）。短い理由は
      // 内訳の括弧へ、次の一手はまとめの末尾へ、と行き先を分けて渡す
      suite.noteMissing?.(
        "プロット逸脱は、「プロット自力作成」か「プロット逆算」で" +
          "プロットを作ってから実行してください。",
        "プロットがまだ無いため"
      );
      return undefined;
    }
    const answer = await vscode.window.showWarningMessage(
      "照らし合わせるプロットがまだありません。",
      {
        modal: true,
        detail:
          "この機能は、書いたプロットと本文を照らし合わせます。" +
          "プロットが無いまま実行すると、AIは本文だけを見て" +
          "「逸脱していそうなこと」を作り出します。\n\n" +
          "「プロット自力作成」で書くか、「プロット逆算」で" +
          "作ってから実行してください。",
      },
      "プロット逆算"
    );
    if (answer === "プロット逆算") {
      await vscode.commands.executeCommand("novelai.generatePlot", {
        type: "work",
        work,
      });
    }
    return undefined;
  }
  return text;
}

interface Episode {
  filePath: string;
  label: string;
  chapter: number | null;
  text: string;
  hash: string;
  /**
   * この本文が、元ファイルの何行目から始まるか（0始まり）。
   *
   * **合本は話ごとに送る**ので、AIへ振る行番号は話の中での通し番号になる。
   * 指摘を作者へ出すときに元ファイルの行へ戻す足がかりとして持つ。
   */
  lineOffset: number;
}

async function collectEpisodes(
  work: WorkEntry,
  filePaths?: string[]
): Promise<{ episodes: Episode[]; unreadableEpisodes: number }> {
  const scan = await scanWork(work, { announce: !filePaths });
  const memoMarkers = await readMemoMarkers(work);
  const format = await readWorkFormat(work);
  const out: Episode[] = [];
  let unreadableEpisodes = 0;

  // **絞り込みは読む前に掛ける**（設計書6.8.7）。読んでから捨てると、
  // 対象外の話まで開くことになり、絞った意味が半分になる
  const targets = filePaths
    ? scan.episodes.filter((episode) => filePaths.includes(episode.filePath))
    : scan.episodes;

  for (const episode of targets) {
    // 競合マーカーのあるファイルはAI処理をブロックする
    if (episode.hasConflictMarkers) continue;
    let text: string;
    try {
      /*
        **シーンメモはAIへ渡さない**（設計書6.40.2）。逸脱の検知は
        `splitIntoChunks` を通らず、読んだ本文をそのまま送るので、
        ここで落とす。**空行にする**（行ごと落とさない）のは、指摘の
        引用位置が元の本文とずれないようにするためである。
      */
      text = blankMemoLines((await readTextFile(episode.filePath)).text, memoMarkers);
    } catch (error) {
      // **記録して数える。** 黙って落とすと、その話は検知の対象から
      // 抜けたのに、作者には「何も無かった」と見える
      unreadableEpisodes++;
      logFailure("プロット逸脱の検知：本文の読み込み", {
        ファイル: episode.filePath,
        詳細: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    const fileLabel = formatChapterLabel(episode, format) || episode.fileName;
    // **合本は話ごとに送る**（`core/episodeChunks.ts`）。1つの塊にすると、
    // 全部が「第1話」の逸脱になるうえ、上限（`MAX_CHAPTER_CHARS`）で
    // 切ったあとの先頭だけしか見ないことになる
    for (const source of episodeBodySources(episode.filePath, text, episode)) {
      // **長い話は切る。** 切ったことは指摘の行番号から分かる
      // （上限は MCP の道具と同じ値を `core/plotForDeviation.ts` から取る）
      const body = source.body.slice(0, DEVIATION_MAX_CHAPTER_CHARS);
      if (!body.trim()) continue;
      out.push({
        filePath: source.filePath,
        // **見出しの決め方は `core/episodeLabel.ts` の1か所だけ**
        // （ここに「第◯話」と直に書いていたので、SNS記事・創作メモ集の
        // 作品でも合本の中だけが「第◯話」になっていた）
        label: collectedChapterLabel(source, fileLabel, format),
        chapter: source.chapterStart,
        text: body,
        hash: hashText(body),
        lineOffset: source.lineOffset,
      });
    }
  }
  return { episodes: out, unreadableEpisodes };
}

async function loadSynopses(
  work: WorkEntry
): Promise<Array<{ chapter: number | null; synopsis: string }>> {
  try {
    return (await new SynopsisStore(work).load()).episodes.map((item) => ({
      chapter: item.chapter,
      synopsis: item.synopsis,
    }));
  } catch {
    // あらすじが無くても逸脱は見られる。前後の繋がりが弱くなるだけ
    return [];
  }
}

/** 行番号を振る。`chunker.ts` の同名関数は Chunk 用なのでここに持つ */
function withLineNumbers(text: string): string {
  return text
    .split("\n")
    .map((line, index) => `${index + 1}: ${line}`)
    .join("\n");
}
