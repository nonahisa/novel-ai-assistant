import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import type { AIRegistry } from "../ai/registry";
import { AIError, recoveryForAIError } from "../ai/types";
import { AtomicWriteFileError, atomicWriteFile } from "../core/atomicWrite";
import { sha256Text } from "../core/hash";
import { isWebRuntime } from "../core/runtime";
import { scanWork } from "../core/scanner";
import { logFailure, logStep, useLogFile } from "../core/logger";
import { isToolAllowed } from "../core/externalAccessPermission";
import { ExternalAccessPermissionStore } from "../core/externalAccessPermissionStore";
import {
  RUN_REQUEST_DIRECTORY,
  RUN_REQUEST_TOOL,
  formatRunState,
  parseRunState,
  parseRunTicket,
  runIdOfFileName,
  runStateFileName,
  runTicketFileName,
  type RunFeatureDef,
  type RunStateRecord,
} from "../core/runRequest";
import {
  episodeBodyLabel,
  loadEpisodeBodies,
  needsSubtitle,
} from "../core/episodeBodies";
import { SynopsisStore } from "../core/synopsisStore";
import type { ChapterSynopsisSet } from "../models/synopsis";
import { parseSynopsisResult, validateSynopsisResult } from "../core/synopsisValidation";
import {
  SYNOPSIS_SCHEMA,
  SYNOPSIS_SYSTEM_PROMPT,
  SYNOPSIS_TEMPERATURE,
  buildSynopsisPrompt,
  synopsisPromptVersion,
} from "../prompts/synopsis";
import { CharacterStore } from "../core/characterStore";
import { ReaderTargetStore } from "../core/readerTargetStore";
import { readerTypeCacheMark } from "../core/readerTarget";
import type { ReaderProfile } from "../models/readerProfile";
import {
  resolveOutputLimitForSend,
  resolveOutputTokensForPlanning,
  truncatedOutputAdvice,
} from "../ai/outputLimit";
import { TYPO_CHECK_VERSION } from "../prompts/typoCheck";
import { PROOFREAD_VERSION } from "../prompts/proofread";
import { CONTRADICTION_CHECK_VERSION } from "../prompts/contradictionCheck";
import { CONTRADICTION_VERIFY_VERSION } from "../prompts/contradictionVerify";
import { factVerifyPromptVersion } from "../core/factContradictionFlow";
import { FORESHADOW_DETECT_VERSION } from "../prompts/foreshadowDetect";
import { DEVIATION_CHECK_VERSION } from "../prompts/deviationCheck";
import { checkTypos } from "./checkTypos";
import { checkProofread } from "./checkProofread";
import { checkContradictions } from "./checkContradictions";
import { checkForeshadows } from "./checkForeshadows";
import { checkDeviations } from "./checkDeviations";
import { checkFactContradictions } from "./checkFactContradictions";
import { STORY_FACT_EXTRACT_VERSION } from "../prompts/storyFactExtract";
import { collectOpening, generateOpeningCheck } from "./checkOpening";
import { runSettingsExtraction } from "./runRequestSettings";
import { probeGeneration } from "../ai/generationProbe";
import type { RunTestAiRow } from "../core/runRequest";
import { confirmProviderReachable } from "./aiConnectivity";
import { withAiTurnProgress } from "./aiTurn";
import { globalStorageRoot } from "./globalStoragePath";
import type {
  RunIndexDeps,
  RunMeasure,
  RunOutcome,
  RunRequestHandlerDeps,
} from "./runRequestHandler";
import type { RunIndexRow } from "../core/runRequest";
import { OllamaEmbeddingProvider } from "../ai/ollamaEmbedding";
import {
  abortSignalOf,
  buildVectorIndexForWorks,
  embeddingModelName,
  isVectorSearchEnabled,
} from "./vectorSearch";
import { withCancellableProgress } from "../views/progress";
import { bakeCoverForRequest, inspectCoverForRequest } from "./epubEditorPanel";
import { exportPdfForRequest, planPdfExportForRequest } from "./exportPdf";
import { exportEpubForRequest } from "./exportEpub";

/**
 * 外部AIから頼まれた実行の、VS Code 側の手足（設計書6.87.22）。
 *
 * 受け口の判断（`runRequestHandler.ts`）は VS Code を知らない。ここが保管庫・
 * 登録簿・許可の印・AIの割当・各機能の「結果を返すだけの実行口」をつなぐ。
 *
 * ## 結果を返すだけの実行口
 *
 * **既存のコマンドは叩かない。** コマンドは結果を提案パネルへ出し、「検知した」の
 * 記録（前回から書いた分の絞り込み）を付ける——外から頼まれた実行でそれをすると、
 * 作者の画面と記録が作者の知らないうちに動く。
 *
 * 代わりに**各機能の中身（`checkTypos` など）を直に呼ぶ**。中身は結果を返すだけで、
 * 画面へ出すのはコマンドの仕事である。**まとめ実行（設計書6.80）と同じ印**
 * （`suiteConfirmed`）を渡して、機能ごとの「続けますか」を飛ばす——量と料金の
 * 確認は受け口のモーダルが1回だけ取ってある。**札（6.76）は各機能が自分で取る**
 * （`suiteHoldsRun` は渡さない）ので、ほかの一括処理とは重ならない。
 * 送信の関所（`MeteredProvider`）と手元のAIの順番待ち（6.76.1）は、
 * 割当（`AIRegistry.resolve`）が返すプロバイダが必ず通す。
 *
 * **検算は各機能の中にある。** ここで写すと、製品と違う検算を通した結果を
 * 「製品の結果」として返すことになる（CLAUDE.md の「繰り返し起きた失敗」5）。
 *
 * **各話あらすじだけは中身が保存まで抱えている**（`generateSynopses` はあらすじの
 * 台帳を書き、ファイル名の変更も勧める）ので、生成と検算だけを行う口をここに持つ。
 */

export interface RunRequestDepsInput {
  context: vscode.ExtensionContext;
  findWork(folder: string): WorkEntry | undefined;
  /** 登録済みの全作品（索引づくりの `scope: "all"`） */
  listWorks(): WorkEntry[];
  aiRegistry: AIRegistry;
  log(line: string): void;
}

/**
 * 索引づくりの手足（設計書6.87.23）。**1作品のコマンドと同じ芯**
 * （`buildVectorIndexForWorks` → `buildVectorIndexCore`）を通す——作り方も置き場も
 * 作者が「検索索引作成／更新」を押したときと同じ。進捗と中止は右下に出る。
 *
 * **作者が画面から索引づくりを回している最中なら、終わるまで待ってから始める**
 * （作者の裁定 2026-10-05。断らない）。列は芯が持つので、ここでは中止の印を渡すだけ。
 */
function createIndexDeps(input: RunRequestDepsInput): RunIndexDeps<WorkEntry> {
  return {
    enabled: isVectorSearchEnabled,
    model: embeddingModelName,
    listWorks: input.listWorks,
    check: async () => {
      const check = await new OllamaEmbeddingProvider().check();
      return check.ok
        ? { ok: true }
        : { ok: false, reason: check.error.message, nextAction: check.error.nextStep };
    },
    build: async (works) => {
      const provider = new OllamaEmbeddingProvider();
      const rows = await withCancellableProgress(
        "検索用の索引を作っています（外部AIからの依頼）",
        async (progress, token) =>
          await buildVectorIndexForWorks(works, provider, {
            isCancelled: () => token.isCancellationRequested,
            report: (message) => progress.report({ message }),
            // 作者が画面から索引づくりを回していれば、終わるまで待つ（芯の順番待ち）。
            // 待っている間も右下の中止で抜けられるように、中止の印を渡す
            signal: abortSignalOf(token),
          })
      );
      return rows.map(
        (row): RunIndexRow => ({
          workTitle: row.work.title,
          folder: row.work.folderPath,
          status: row.status,
          ...(row.result
            ? {
                built: row.result.built,
                reused: row.result.reused,
                removed: row.result.removed,
                total: row.result.total,
                failedScenes: row.result.failed,
                bytes: row.result.bytes,
              }
            : {}),
          seconds: Math.round(row.seconds * 10) / 10,
          ...(row.reason ? { reason: row.reason } : {}),
        })
      );
    },
  };
}

export function createRunRequestDeps(
  input: RunRequestDepsInput
): RunRequestHandlerDeps<WorkEntry> {
  const directory = (): string =>
    path.join(globalStorageRoot(input.context), RUN_REQUEST_DIRECTORY);
  const fileOf = (name: string): string => path.join(directory(), name);

  return {
    isWeb: isWebRuntime,
    now: () => Date.now(),
    // 受けた VS Code。試験用の VS Code（.vscode-test の下）が受けたら run.result が一言添える
    handledBy: () => ({ version: vscode.version, appRoot: vscode.env.appRoot }),
    hash: sha256Text,
    readTicket: async (id) => {
      const text = await readText(fileOf(runTicketFileName(id)));
      return text === undefined ? undefined : parseRunTicket(text);
    },
    claim: async (state) => {
      await vscode.workspace.fs.createDirectory(path.toUri(directory()));
      try {
        // **新しく作るだけ**（`mode: "create"`）。既にあれば＝もう誰かが受けた
        await atomicWriteFile(fileOf(runStateFileName(state.id)), encode(state), {
          mode: "create",
        });
        return true;
      } catch (error) {
        if (error instanceof AtomicWriteFileError && error.kind === "path_conflict") {
          return false;
        }
        throw error;
      }
    },
    writeState: async (state) => {
      /*
        **保管庫の中の、拡張機能だけが書くファイル**なので、上書きの経路（指定なし）で
        置き換える。作者の原稿でも台帳でもない（`atomicWrite.ts` の経路①）
      */
      await atomicWriteFile(fileOf(runStateFileName(state.id)), encode(state));
    },
    listStates: async () => {
      let entries: [string, vscode.FileType][];
      try {
        entries = await vscode.workspace.fs.readDirectory(path.toUri(directory()));
      } catch {
        return [];
      }
      const states: RunStateRecord[] = [];
      for (const [name] of entries) {
        if (runIdOfFileName(name)?.kind !== "state") continue;
        const text = await readText(fileOf(name));
        const parsed = text === undefined ? undefined : parseRunState(text);
        if (parsed) states.push(parsed);
      }
      return states;
    },
    findWork: input.findWork,
    isAllowed: async (work, client) =>
      isToolAllowed(await new ExternalAccessPermissionStore(work).load(), client, RUN_REQUEST_TOOL),
    resolveAi: (def) => {
      const resolved = input.aiRegistry.resolve(def.assigned);
      if (!resolved) return undefined;
      return {
        providerId: resolved.provider.id,
        providerName: resolved.provider.displayName,
        model: resolved.model,
        paid: resolved.provider.isPaid,
      };
    },
    measure: (work, file, def) =>
      def?.feature === "opening" ? measureOpening(work) : measureTarget(work, file),
    confirm: async (message, detail, button = "実行", more = []) => {
      /*
        **［詳しく］は2枚目の窓で開く**（設計書7.1.1）。モーダルの説明は畳めない
        ので、詳しい行を足した窓で訊き直す。先頭のボタンは「実行」のまま
        （統合テストと E2E がこの並びで押す）
      */
      const moreLabel = "詳しく";
      const lines = more.filter((line) => line.trim() !== "");
      const first = await vscode.window.showWarningMessage(
        message,
        { modal: true, detail },
        button,
        ...(lines.length > 0 ? [moreLabel] : [])
      );
      if (first === button) return true;
      if (first !== moreLabel) return false;
      return (
        (await vscode.window.showWarningMessage(
          message,
          { modal: true, detail: [detail, "", `${moreLabel}：`, ...lines].join("\n") },
          button
        )) === button
      );
    },
    run: (def, work, filePaths) => runFeature(def, work, input.aiRegistry, filePaths),
    describeFailure: (error) => {
      if (error instanceof AIError) {
        return {
          reason: error.message,
          errorKind: error.kind,
          // **種別ごとに次の操作を1つ**（規則5）。サービス名は決め打ちしない
          nextAction: recoveryForAIError(error),
        };
      }
      return { reason: error instanceof Error ? error.message : String(error) };
    },
    warn: (message) => void vscode.window.showWarningMessage(message),
    info: (message) => void vscode.window.showInformationMessage(message),
    log: input.log,
    index: createIndexDeps(input),
    /*
      表紙を焼く（2026-10-15）。焼くのは EPUBエディターの画面（［表紙を焼く］と同じ関数）。
      AIを呼ばず、本文も読まない
    */
    cover: {
      inspect: (work, spec) => inspectCoverForRequest(work, spec),
      bake: (work, spec) => bakeCoverForRequest(input.context, work, spec),
    },
    /*
      AI接続確認（2026-10-16）。［AI接続確認］コマンドと同じ2段を、コマンドを叩かずに
      直に呼ぶ（コマンドは結果を知らせにしか出さず、返さない）
    */
    testAi: {
      resolve: () => {
        const resolved = input.aiRegistry.resolve("default");
        if (!resolved) return undefined;
        return {
          providerId: resolved.provider.id,
          providerName: resolved.provider.displayName,
          model: resolved.model,
          paid: resolved.provider.isPaid,
        };
      },
      run: () => runTestAi(input.aiRegistry),
    },
    /*
      書き出し（2026-10-16 の棚卸しの10件目）。［PDF出力］［EPUB出力］と同じ組み立てを、
      訊く段・ブラウザ・フォルダーを開く知らせを通さずに呼ぶ。新しいファイルを作るだけ
    */
    export: {
      inspect: async (work, feature) => {
        /*
          PDF は、組むときと同じ関数で紙・向き・範囲を決めて確認の窓に並べる
          （作者の裁定 2026-10-16 夜の3。前回の［PDF出力］の設定、無ければ文庫・縦書き・全話）。
          確認は作者が押すまでほかの操作を止めるモーダルなので、押してから組むまでに
          前回の設定が変わることは、ふつうは無い
        */
        if (feature === "exportPdf") {
          const plan = await planPdfExportForRequest(work);
          if (!plan.ok) return plan;
          const scan = await scanWork(work);
          return { ok: true, episodeCount: scan.episodes.length, pdfPlan: plan.lines };
        }
        const scan = await scanWork(work);
        return scan.episodes.length === 0
          ? {
              ok: false,
              reason: `「${work.title}」に本文のファイルが見つかりません。`,
              nextAction: "本文のファイルを作品フォルダーに入れてから頼んでください",
            }
          : { ok: true, episodeCount: scan.episodes.length };
      },
      run: async (work, feature) => {
        if (feature === "exportPdf") {
          const made = await exportPdfForRequest(work);
          if (!made.ok) return made;
          return {
            ok: true,
            row: {
              format: "pdf",
              filePath: made.filePath,
              bytes: made.bytes,
              chapters: made.chapters,
              conflicted: made.conflicted,
              notices: made.notices,
            },
          };
        }
        const made = await exportEpubForRequest(work);
        if (!made.ok) return made;
        return {
          ok: true,
          row: {
            format: "epub",
            filePath: made.filePath,
            bytes: made.bytes,
            chapters: made.chapters,
            conflicted: made.conflicted,
            notices: made.notices,
            cover: made.cover,
          },
        };
      },
    },
  };
}

/**
 * AI接続確認の中身（［AI接続確認］コマンドと同じ2段）。
 *
 * 1. 接続（`testConnection`）——モデル一覧などが引けるか
 * 2. 生成（`probeGeneration`）——**一覧が引けても生成できるとは限らない**
 *    （残高不足・権限不足は一覧では表に出ない。実際に起きた）
 *
 * **繋がらなかったのも答え**として返す。次の操作は種別ごとに1つ（規則5）。
 */
async function runTestAi(registry: AIRegistry): Promise<RunTestAiRow> {
  const resolved = registry.resolve("default");
  if (!resolved) {
    return {
      ok: false,
      stage: "connect",
      message: "AIが設定されていません。",
      nextAction: "「AI設定」から使うAIを選んでください",
    };
  }
  const connection = await resolved.provider.testConnection();
  if (!connection.ok) {
    return {
      ok: false,
      stage: "connect",
      message: connection.message,
      nextAction: "AIを起動し、接続先設定を確認してください",
    };
  }
  const probe = await probeGeneration(resolved.provider, resolved.model);
  if (!probe.ok) {
    if (probe.error) {
      // **エラーの本文を捨てない**（規則5）。画面には出さなくてもログへ
      logFailure("AI接続の確認（外部AIからの依頼・生成の試行）", {
        種別: probe.error.kind,
        詳細: probe.error.detail,
        モデル: resolved.model,
      });
    }
    return {
      ok: false,
      stage: "generate",
      message: probe.message ?? "生成できませんでした。",
      ...(probe.error
        ? { errorKind: probe.error.kind, nextAction: recoveryForAIError(probe.error) }
        : {}),
    };
  }
  const info = await registry.resolveModelInfo("default");
  const modelInfo = info
    ? `${info.displayName}（${info.parameterSize ?? "?"} / 文脈 ${info.contextWindow}）`
    : undefined;
  return {
    ok: true,
    stage: "done",
    message: `${connection.message} 生成も確認しました。`,
    ...(modelInfo ? { modelInfo } : {}),
  };
}

/**
 * 冒頭診断の送る量。**送るのは第1話の冒頭だけ**（上限 `OPENING_EXCERPT_MAX_CHARS`）
 * ——作品全体の字数を確認に出すと、送る量の提示が嘘になる。材料の集め方は
 * コマンドと同じ（`collectOpening`）。
 */
async function measureOpening(work: WorkEntry): Promise<RunMeasure> {
  const collected = await collectOpening(work);
  if (!collected.ok) return { ok: false, reason: collected.reason };
  const chars = collected.material.openingText.length;
  return {
    ok: true,
    bodyChars: chars,
    episodeCount: 1,
    filePaths: [],
    targetLabel: `第1話の冒頭 ${chars.toLocaleString("ja-JP")}字`,
  };
}

function encode(state: RunStateRecord): Uint8Array {
  return new TextEncoder().encode(formatRunState(state));
}

async function readText(filePath: string): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(path.toUri(filePath)));
  } catch {
    return undefined;
  }
}

/**
 * 送る量を見積もる。**走査（`scanWork`）が数えた字数をそのまま使う**
 * （独自に数えると、確認に出す量と実際が食い違う）。
 */
async function measureTarget(work: WorkEntry, file: string | undefined): Promise<RunMeasure> {
  const scan = await scanWork(work, { announce: file === undefined });
  if (scan.episodes.length === 0) {
    return { ok: false, reason: "本文ファイルが見つかりません。" };
  }
  if (file === undefined) {
    const usable = scan.episodes.filter((episode) => !episode.hasConflictMarkers);
    return {
      ok: true,
      bodyChars: usable.reduce((total, episode) => total + episode.counts.gross, 0),
      episodeCount: usable.length,
      // 作品全体は「絞らない」で渡す（各機能の既定の範囲と同じにする）
      filePaths: [],
      targetLabel: `作品全体（${usable.length}話）`,
    };
  }
  const wanted = path.join(work.folderPath, file);
  const episode = scan.episodes.find((candidate) => path.isSamePath(candidate.filePath, wanted));
  if (!episode) {
    return {
      ok: false,
      reason: `指定された話が見つかりません（${file.slice(0, 80)}）。`,
      nextAction: "novel.scan の filePath を渡してください",
    };
  }
  if (episode.hasConflictMarkers) {
    // **競合マーカーのあるファイルはAIに掛けない**（規則1）
    return {
      ok: false,
      reason: `${episode.fileName} は、どちらの文を残すか決まっていません。`,
      nextAction: "残す文を選んでから頼んでください",
    };
  }
  return {
    ok: true,
    bodyChars: episode.counts.gross,
    episodeCount: 1,
    filePaths: [episode.filePath],
    targetLabel: episode.fileName,
  };
}

/** 機能ごとの実行口。**白名簿に無い機能はここに来ない**（受け口が先に断る） */
async function runFeature(
  def: RunFeatureDef,
  work: WorkEntry,
  registry: AIRegistry,
  filePaths: string[]
): Promise<RunOutcome> {
  // 作品全体なら絞らない（空の配列を渡すと「1話も無い」になる）
  const scope = filePaths.length > 0 ? { filePaths } : {};
  const notStarted: RunOutcome = {
    ok: false,
    reason:
      `${def.label}を始められませんでした（AIが未設定・繋がらない・作者が途中の確認で止めた、など）。` +
      "理由は作者の画面と作品のログに出ています。",
    nextAction: "作者の画面の知らせを確かめてもらってください",
  };

  switch (def.feature) {
    case "typo": {
      const result = await checkTypos(work, registry, { ...scope, suiteConfirmed: true });
      if (!result) return notStarted;
      return {
        ok: true,
        promptVersion: TYPO_CHECK_VERSION,
        findings: result.issues.map((issue) => toFinding(issue, work)),
        dropped: {
          count: result.rejectedCount + result.alreadyAppliedCount,
          notes: [
            `本文と合わない・行を戻せない指摘 ${result.rejectedCount}件`,
            `前回適用済みの直しと同じ ${result.alreadyAppliedCount}件`,
          ],
        },
        failures: {
          count: result.failedChunks,
          notes: failureNotes(result.failedChunks, result.totalChunks, result.timedOutChunks),
        },
        cancelled: result.cancelled,
      };
    }
    case "proofread": {
      const result = await checkProofread(work, registry, { ...scope, suiteConfirmed: true });
      if (!result) return notStarted;
      return {
        ok: true,
        promptVersion: PROOFREAD_VERSION,
        findings: result.issues.map((issue) => toFinding(issue, work)),
        dropped: {
          count: result.rejectedCount + result.overBudgetCount + result.monotonyDroppedCount,
          notes: [
            `本文に無い原文・上限超過など ${result.rejectedCount}件`,
            `件数の上限で切った ${result.overBudgetCount}件`,
            `語尾単調で数え直すと届かなかった ${result.monotonyDroppedCount}件`,
            `同じ連続を指していたのでまとめた ${result.monotonyMergedCount}件`,
          ],
        },
        failures: {
          count: result.failedChunks + result.unreadableEpisodes,
          notes: [
            ...failureNotes(result.failedChunks),
            ...(result.unreadableEpisodes > 0
              ? [`本文を読めなかった話 ${result.unreadableEpisodes}話`]
              : []),
          ],
        },
        cancelled: result.cancelled,
      };
    }
    case "contradiction": {
      let missing: string | undefined;
      const result = await checkContradictions(work, registry, {
        ...scope,
        // **分けて読む**（まとめ実行と同じ。まるごと読むのは作者が画面で選んだときだけ）
        readMode: "chunked",
        suiteConfirmed: true,
        noteMissing: (note, reason) => {
          missing = reason ? `${reason}。${note}` : note;
        },
      });
      if (missing) return { ok: false, reason: missing };
      if (!result) return notStarted;
      return {
        ok: true,
        promptVersion: `${CONTRADICTION_CHECK_VERSION}|verify:${CONTRADICTION_VERIFY_VERSION}`,
        findings: result.issues.map((issue) => toFinding(issue, work)),
        dropped: {
          count: result.rejectedCount,
          notes: [
            `本文に無い引用など ${result.rejectedCount}件`,
            // 口調を照らさなかった断り（P-12 1.9）も、突き合わせなかった人物と
            // 同じ並びに出す——外部AIが「口調は合っていた」と読まないように
            ...[result.verifyNote, result.missedNote, result.speechNote].filter(Boolean),
          ],
        },
        failures: {
          count: result.failedChunks + result.unreadableEpisodes,
          notes: [
            ...failureNotes(result.failedChunks),
            ...(result.unreadableEpisodes > 0
              ? [`本文を読めなかった話 ${result.unreadableEpisodes}話`]
              : []),
          ],
        },
        cancelled: result.cancelled,
      };
    }
    case "foreshadow": {
      const result = await checkForeshadows(work, registry, { ...scope, suiteConfirmed: true });
      if (!result) return notStarted;
      return {
        ok: true,
        promptVersion: FORESHADOW_DETECT_VERSION,
        findings: result.candidates.map((candidate) => toFinding(candidate, work)),
        dropped: {
          count: result.rejectedCount + result.duplicateCount,
          notes: [
            `本文と合わない候補 ${result.rejectedCount}件`,
            `既に台帳にある ${result.duplicateCount}件`,
          ],
        },
        failures: {
          count: result.failedChunks + result.unreadableEpisodes,
          notes: [
            ...failureNotes(result.failedChunks),
            ...(result.unreadableEpisodes > 0
              ? [`本文を読めなかった話 ${result.unreadableEpisodes}話`]
              : []),
          ],
        },
        cancelled: result.cancelled,
      };
    }
    case "deviation": {
      let missing: string | undefined;
      const result = await checkDeviations(work, registry, {
        ...scope,
        suiteConfirmed: true,
        noteMissing: (note, reason) => {
          missing = reason ? `${reason}。${note}` : note;
        },
      });
      if (missing) return { ok: false, reason: missing };
      if (!result) return notStarted;
      return {
        ok: true,
        promptVersion: DEVIATION_CHECK_VERSION,
        findings: result.issues.map((issue) => toFinding(issue, work)),
        dropped: {
          count: result.rejectedCount + result.ungroundedCount,
          notes: [
            `本文と合わない指摘 ${result.rejectedCount}件`,
            `照らした先がプロットに無かった ${result.ungroundedCount}件`,
            ...(result.plotTrimmedNote ? [result.plotTrimmedNote] : []),
          ],
        },
        failures: {
          count: result.failedChunks + result.unreadableEpisodes,
          notes: [
            ...failureNotes(result.failedChunks),
            ...(result.unreadableEpisodes > 0
              ? [`本文を読めなかった話 ${result.unreadableEpisodes}話`]
              : []),
          ],
        },
        cancelled: result.cancelled,
      };
    }
    case "synopsis":
      return runSynopses(work, registry, filePaths);
    case "opening":
      return runOpening(work, registry);
    case "factContradiction": {
      const result = await checkFactContradictions(work, registry, {
        ...scope,
        suiteConfirmed: true,
      });
      if (!result) return notStarted;
      return {
        ok: true,
        // 移動の照合・体と心の照合・死亡後の登場・知識の候補は判定の文面が違う（travel・identity・death・knowledge）ので、その版も並べる
        promptVersion: `${STORY_FACT_EXTRACT_VERSION}|verify:${factVerifyPromptVersion("travel")}|verify:${factVerifyPromptVersion("identity")}|verify:${factVerifyPromptVersion("death")}|verify:${factVerifyPromptVersion("knowledge")}`,
        findings: result.issues.map((issue) => toFinding(issue, work)),
        dropped: {
          count: result.rejectedFacts,
          notes: [
            `本文と合わない事実 ${result.rejectedFacts}件`,
            `機械が挙げた候補 ${result.candidateCount}件（判定に回した数）`,
            // 作者の容認リスト（設計書6.88.8）で落とした数。黙って減らさない
            ...(result.allowedSkipped > 0
              ? [`作者が意図的と登録した候補 ${result.allowedSkipped}件は出していません`]
              : []),
            // 判定で取り下げた理由・候補の内訳も同じ並びに出す（外部AIが「全部通った」と読まないように）
            ...[result.rejectionNote, result.verifyNote, result.candidateNote].filter(Boolean),
          ],
        },
        failures: {
          count: result.failedChunks + result.unreadableEpisodes,
          notes: [
            ...failureNotes(result.failedChunks),
            ...(result.unreadableEpisodes > 0
              ? [`本文を読めなかった話 ${result.unreadableEpisodes}話`]
              : []),
          ],
        },
        cancelled: result.cancelled,
      };
    }
    case "settings":
      return runSettingsExtraction(work, registry, filePaths);
    case "testAI":
      // AI接続確認も受け口が別の道（`handleTestAiRequest`）へ分ける
      return { ok: false, reason: "AI接続確認はこの口では実行しません。" };
    case "vectorIndex":
      // 索引づくりは受け口が別の道（`handleIndexRequest`）へ分けるので、ここへは来ない
      return { ok: false, reason: "索引づくりはこの口では実行しません。" };
    case "coverBake":
      // 表紙を焼くのも受け口が別の道（`handleCoverRequest`）へ分ける
      return { ok: false, reason: "表紙を焼く依頼はこの口では実行しません。" };
    case "exportPdf":
    case "exportEpub":
      // 書き出しも受け口が別の道（`handleExportRequest`）へ分ける
      return { ok: false, reason: "書き出しの依頼はこの口では実行しません。" };
  }
}

/**
 * 冒頭診断を**生成と検算だけ**行う（診断の文書を作者の画面に開かない）。
 *
 * 組み立て・検算はコマンドと同じ部品（`generateOpeningCheck`）。違うのは、
 * コマンドが結果を文書として開くことだけ。**ここで開くと、外から頼まれた
 * 実行で作者の画面が動く**（`runSynopses` が保存しないのと同じ理由）。
 */
async function runOpening(work: WorkEntry, registry: AIRegistry): Promise<RunOutcome> {
  const resolved = registry.resolve("generate");
  if (!resolved) {
    return {
      ok: false,
      reason: "冒頭診断に使うAIがまだ設定されていません。",
      nextAction: "AI設定（または機能別AI割当）で使うAIを選んでください",
    };
  }
  const collected = await collectOpening(work);
  if (!collected.ok) return { ok: false, reason: collected.reason };
  if (!(await confirmProviderReachable(resolved.provider, "冒頭の診断", resolved.model))) {
    return {
      ok: false,
      reason: "AIに繋がりませんでした。",
      nextAction: "AIを起動し、接続先設定を確認してください",
    };
  }
  useLogFile(work.folderPath);
  // 作者の「走らせる」は受け口のモーダルで取ってある
  logStep(
    `外部AIからの依頼で冒頭診断を走らせます: ${work.title} / ${resolved.provider.displayName} / ` +
      `${resolved.model}`
  );
  const generated = await generateOpeningCheck(
    work,
    resolved,
    collected.material,
    "外部AIからの依頼：冒頭を診断しています"
  );
  switch (generated.kind) {
    case "cancelled":
      return {
        ok: true,
        promptVersion: "",
        findings: [],
        dropped: { count: 0, notes: [] },
        failures: { count: 0, notes: [] },
        cancelled: true,
      };
    case "failed": {
      const error = generated.error;
      if (error instanceof AIError) {
        // **種別ごとに次の操作を1つ**（規則5）
        return {
          ok: false,
          reason: error.message,
          errorKind: error.kind,
          nextAction: recoveryForAIError(error),
        };
      }
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    case "unreadable":
      return {
        ok: false,
        reason: "冒頭診断の応答を読み取れませんでした（応答の中身は作品のログにあります）。",
      };
    case "done":
      return {
        ok: true,
        promptVersion: generated.promptVersion,
        // 診断は1件（6要素の判定・ほめる所・直す方向）。本文の抜粋は検算済みの引用だけ
        findings: [generated.report],
        dropped: { count: 0, notes: [] },
        failures: { count: 0, notes: [] },
        cancelled: false,
      };
  }
}

function failureNotes(failed: number, total?: number, timedOut?: number): string[] {
  if (failed === 0) return [];
  const notes = [
    total !== undefined
      ? `${total}チャンク中 ${failed}件を送れませんでした（未検査）`
      : `${failed}チャンクを送れませんでした（未検査）`,
  ];
  if (timedOut) notes.push(`うち時間切れ ${timedOut}件`);
  notes.push("理由は作品のログにあります。");
  return notes;
}

/**
 * 指摘を、保管庫へ書く形にする。**ファイルは作品フォルダーからの相対パス**
 * （`novel.scan` と同じ指し方。頼んだ側がそのまま話を引ける）。キャッシュの鍵
 * （`chunkHash`）は頼んだ側に意味が無いので落とす。
 */
function toFinding(issue: object, work: WorkEntry): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...(issue as Record<string, unknown>) };
  delete copy.chunkHash;
  // 事実の照合の、容認リストへ入れる控え（設計書6.88.8）。画面のボタンのためのもので、
  // 中身は settingSays・textSays と同じ
  delete copy.fact;
  if (typeof copy.filePath === "string" && path.isAbsolute(copy.filePath)) {
    copy.filePath = path.relative(work.folderPath, copy.filePath);
  }
  return copy;
}

/** 直前の話のあらすじを何件まで文脈として渡すか（`generateSynopses.ts` と同じ） */
const PREVIOUS_SYNOPSES_LIMIT = 3;

/**
 * 各話あらすじを**生成と検算だけ**行う（台帳へ書かない・ファイル名を変えない）。
 *
 * 組み立て（プロンプト・温度・出力の上限・スキーマ）は `generateSynopses.ts` と
 * 同じ部品を使う。**違うのは保存しないことと、作者が書いたあらすじ・変わって
 * いない話を飛ばさないこと**——頼まれたのは「いまの本文から作るとどうなるか」で、
 * 台帳の更新ではない。
 */
async function runSynopses(
  work: WorkEntry,
  registry: AIRegistry,
  filePaths: string[]
): Promise<RunOutcome> {
  const resolved = registry.resolve("generate");
  if (!resolved) {
    return {
      ok: false,
      reason: "あらすじに使うAIがまだ設定されていません。",
      nextAction: "AI設定（または機能別AI割当）で使うAIを選んでください",
    };
  }
  const scan = await scanWork(work, { announce: filePaths.length === 0 });
  const episodes =
    filePaths.length > 0
      ? scan.episodes.filter((episode) =>
          filePaths.some((filePath) => path.isSamePath(filePath, episode.filePath))
        )
      : scan.episodes;
  const loaded = await loadEpisodeBodies(episodes, await readMemoMarkers(work));
  if (loaded.bodies.length === 0) {
    return { ok: false, reason: "あらすじを作れる本文がありません（競合のある話は除きます）。" };
  }
  if (!(await confirmProviderReachable(resolved.provider, "各話あらすじの作成", resolved.model))) {
    return {
      ok: false,
      reason: "AIに繋がりませんでした。",
      nextAction: "AIを起動し、接続先設定を確認してください",
    };
  }

  // **読むだけ。** 壊れた台帳を直さない（規則2）——読めなければ前話の文脈なしで作る
  let set: ChapterSynopsisSet | undefined;
  try {
    set = await new SynopsisStore(work).load();
  } catch (error) {
    logFailure("外部AIからの依頼のあらすじ: 台帳を読めませんでした（前話の文脈なしで作ります）", {
      詳細: error instanceof Error ? error.message : String(error),
    });
  }
  let readerProfile: ReaderProfile | undefined;
  try {
    readerProfile = await new ReaderTargetStore(work).load();
  } catch {
    readerProfile = undefined;
  }
  const characterNames = (await new CharacterStore(work).loadAll()).characters
    .filter((character) => !character.isMob)
    .map((character) => character.name);
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    resolved.provider.id,
    resolved.model,
    "synopsis"
  );
  // 出どころごと受け取る（切り詰めの案内が直し方を言い分けるため。製品と同じ）
  const sendOutputLimit = resolveOutputLimitForSend(
    resolved.provider.id,
    resolved.model,
    "synopsis"
  );
  const sendOutputTokens = sendOutputLimit.tokens;

  const findings: Record<string, unknown>[] = [];
  const failureNotesList: string[] = [];
  let failed = 0;
  let rejectedSubtitles = 0;
  let cancelled = false;
  useLogFile(work.folderPath);
  logStep(
    `外部AIからの依頼で各話あらすじを作ります（保存しません）: ${work.title} / ` +
      `${resolved.provider.displayName} / ${resolved.model} / ${loaded.bodies.length}話`
  );

  // **ほかの一括処理と重ならないよう、実行の札を取る**（設計書6.76）
  await withAiTurnProgress(
    "外部AIからの依頼：あらすじを作っています",
    { label: "各話あらすじの生成（外部AIからの依頼）", onCancelled: () => (cancelled = true) },
    async (progress, token) => {
      let done = 0;
      for (const episode of loaded.bodies) {
        if (token.isCancellationRequested) {
          cancelled = true;
          break;
        }
        progress.report({
          message: `${done + 1}/${loaded.bodies.length} ${episodeBodyLabel(episode)}`,
        });
        const controller = new AbortController();
        const listener = token.onCancellationRequested(() => controller.abort());
        const label = episodeBodyLabel(episode);
        try {
          const response = await resolved.provider.generate({
            systemPrompt: SYNOPSIS_SYSTEM_PROMPT,
            userPrompt: buildSynopsisPrompt({
              chapterLabel: label,
              chapterText: episode.body,
              previousSynopses: previousSynopses(set, episode.chapter),
              characterNames: characterNames.slice(0, 100),
              needsSubtitle: needsSubtitle(episode),
              readerProfile,
            }),
            model: resolved.model,
            temperature: SYNOPSIS_TEMPERATURE,
            maxOutputTokens: sendOutputTokens,
            plannedOutputTokens,
            jsonSchema: SYNOPSIS_SCHEMA as unknown as object,
            disableThinking: true,
            signal: controller.signal,
            meta: { feature: "synopsis", workFolder: work.folderPath },
          });
          const parsed = parseSynopsisResult(response.text);
          const validated = parsed ? validateSynopsisResult(parsed) : undefined;
          if (!validated || !validated.synopsis) {
            failed++;
            failureNotesList.push(
              `${label}: ${
                !parsed
                  ? response.truncated
                    ? // 呼び出し元（外部のAI）へ返す文も、製品と同じ案内にそろえる
                      // （欄の形は変えない。作者の決定 2026-11-23）
                      truncatedOutputAdvice(sendOutputLimit, response)
                    : "応答を読み取れませんでした"
                  : "あらすじが空でした"
              }`
            );
            continue;
          }
          rejectedSubtitles += validated.rejectedSubtitles.length;
          findings.push({
            filePath: path.relative(work.folderPath, episode.file.filePath),
            chapter: episode.chapter,
            title: episode.title,
            synopsis: validated.synopsis,
            emotion: validated.emotion,
            ...(needsSubtitle(episode) ? { subtitles: validated.subtitles } : {}),
          });
        } catch (error) {
          if (error instanceof AIError && error.kind === "aborted" && token.isCancellationRequested) {
            cancelled = true;
            break;
          }
          failed++;
          // **種別ごとに次の操作を1つ**（規則5）
          failureNotesList.push(
            error instanceof AIError
              ? `${label}: ${error.message} ${recoveryForAIError(error)}`
              : `${label}: ${error instanceof Error ? error.message : String(error)}`
          );
        } finally {
          listener.dispose();
          done++;
        }
      }
    }
  );

  return {
    ok: true,
    promptVersion: synopsisPromptVersion({
      needsSubtitle: false,
      readerTypeMark: readerTypeCacheMark(readerProfile),
    }),
    findings,
    dropped: {
      count: rejectedSubtitles,
      notes: [`字数や形の合わないサブタイトル案 ${rejectedSubtitles}件`],
    },
    failures: { count: failed, notes: failureNotesList },
    cancelled,
  };
}

function previousSynopses(
  set: ChapterSynopsisSet | undefined,
  chapter: number | null
): string[] {
  if (!set || chapter === null) return [];
  return set.episodes
    .filter((item) => item.chapter !== null && item.chapter < chapter)
    .slice(-PREVIOUS_SYNOPSES_LIMIT)
    .map((item) => `第${item.chapter}話: ${item.synopsis}`);
}

