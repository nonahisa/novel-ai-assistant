import { confirmAiOf, type ConfirmAi } from "../core/confirmMemory";
import { noBodyNotice } from "../core/unreadableFolders";
import { reportStepStopped } from "../core/suiteAiSignals";
import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import type { StoryFact } from "../models/storyFact";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import {
  AIError,
  isFatalProviderFailure,
  recoveryForAIError,
  type AIProvider,
} from "../ai/types";
import {
  resolveOutputTokensForPlanning,
  resolveOutputTokensForSend,
} from "../ai/outputLimit";
import {
  describeChunkScope,
  splitMergedChunk,
  withLineNumbers,
  type Chunk,
} from "../core/chunker";
import { ChunkCache } from "../core/chunkCache";
import { measureParts } from "../core/usageLog";
import { resolveModelInfoOrWarn } from "./chunkSettings";
import { collectManuscriptChunks } from "./manuscriptChunks";
import { isContextOverflow, retryOnOverflow } from "./chunkRetry";
import {
  callWithRateLimitWait,
  newRateLimitRetryState,
  rateLimitGiveUpNote,
  rateLimitWaitHooks,
  sleepUnlessAborted,
  type RateLimitRetryHooks,
} from "./rateLimitRetry";
import { CharacterStore } from "../core/characterStore";
import { createLocationStore } from "../core/abilityStore";
import type { Location } from "../models/location";
import {
  describeIdentityCues,
  type IdentityCueStats,
  type MindReassignment,
  type TravelStageStats,
} from "../core/factContradiction";
import type { SceneClockEpisode } from "../core/sceneClock";
import { judgeAges } from "../core/ageArithmetic";
import {
  isTravelDistanceChunk,
  plannedTravelCueCalls,
  runTravelCues,
  sceneTimeCueCacheKey,
  travelDistanceCacheKey,
  travelDistanceChunkId,
  type TravelCueAskRequest,
} from "../core/travelCues";
import {
  buildIdentityLedger,
  identityChunkId,
  isIdentityChunk,
  runIdentityCues,
  sceneMindCacheKey,
  type IdentityCueAskRequest,
} from "../core/identityCues";
import {
  PendingSettingsUpdateStore,
  TravelDistanceDismissedHistory,
} from "../core/pendingSettingsUpdates";
import { readTextFile } from "../core/textFile";
import {
  afterlifeMarksFromCharacters,
  factsFromCharacters,
} from "../core/factsFromRecords";
import {
  findCandidatesExceptAllowed,
  matchedAllowKey,
  type ContradictionCandidate,
} from "../core/contradictionMatch";
import {
  describeStoryFactRejections,
  type StoryFactRejection,
} from "../core/storyFactValidation";
import {
  buildFactVerifyIssue,
  buildKnownCharacterTable,
  describeCandidateTypes,
  describeFactRun,
  factExtractCacheKey,
  linesAround,
} from "../core/factContradiction";
/*
  **道筋そのものは `core/` にある**（0.67.2）。ここに閉じていたころは
  外から一度も測れず、6.88 が効くのかどうかが分からなかった。
  MCP の口（`mcp/tools/factContradiction.ts`）と**同じ判定を通す**。
*/
import {
  buildFactContradictionIssue,
  withSimilarAllowedNote,
  candidateSidesOf,
  collectFactsFromChunk,
  factVerifyPromptVersion,
  factVerifySourceOf,
  settleVerifyOutcome,
  identityVerifyMaterialOf,
  deathVerifyMaterialOf,
  knowledgeVerifyMaterialOf,
  travelVerifyMaterialOf,
  lineTextOf,
  type FactVerifySource,
  parseFactJsonObject,
  TOPIC_CARRY_LIMIT,
  VERIFY_CONTEXT_LINES,
  type FactContradictionIssue,
  type FactPlace,
} from "../core/factContradictionFlow";
import {
  buildStoryFactExtractPrompt,
  STORY_FACT_EXTRACT_SCHEMA,
  STORY_FACT_EXTRACT_SYSTEM_PROMPT,
  STORY_FACT_EXTRACT_TEMPERATURE,
  STORY_FACT_EXTRACT_VERSION,
} from "../prompts/storyFactExtract";
import {
  buildContradictionVerifyPrompt,
  CONTRADICTION_VERIFY_SCHEMA,
  CONTRADICTION_VERIFY_SYSTEM_PROMPT,
  CONTRADICTION_VERIFY_TEMPERATURE,
  type DeathVerifyMaterial,
  type IdentityVerifyMaterial,
  type KnowledgeVerifyMaterial,
  type TravelVerifyMaterial,
  type VerifyRejectReason,
} from "../prompts/contradictionVerify";
import {
  describeVerifyResults,
  parseVerifyOutcome,
  undecidedOutcome,
  type VerifyOutcome,
} from "../core/contradictionVerifyValidation";
import {
  startRunEta,
  withCancellableProgress,
  type CheckProgress,
} from "../views/progress";
import { estimateRunTimeText } from "../ai/runTimeEstimate";
import type { SuiteAwareOptions } from "../core/proofreadingSuite";
import { withAiTurn } from "./aiTurn";
import { confirmProviderReachable } from "./aiConnectivity";
import { paidCostLines } from "../core/paidUsageNotice";
import { confirmRun } from "../views/notify";
import {
  logFailure,
  responseExcerptForLog,
  useLogFile,
  workLog,
} from "../core/logger";
import { localAiDestinationLine } from "./localAiDestination";
import { FindingStore } from "./findingStore";
import { factContradictionFindingId } from "../core/findingSource";
import { AllowedFactContradictionStore } from "../core/allowedFactContradictionStore";
import type { AllowedFactContradiction } from "../models/allowedFactContradiction";

/**
 * 矛盾検知（事実の照合）——機械照合層の第4段（設計書6.88）。
 *
 * ## P-12 と何が違うのか
 *
 * P-12（`checkContradictions.ts`）は、本文と設定資料を丸ごとAIに見せて
 * 「食い違いを挙げよ」と頼む。**精度がモデルの賢さと指示文の言い回しに
 * 全部かかっている**ため、締めれば見逃し、緩めれば誤検出で、綱引きから
 * 出られない（実測では `gemma4:26b` が仕込んだ矛盾を2件中0件しか拾わなかった）。
 *
 * こちらは綱引きの場所を変える。
 *
 * 1. AIには**事実**だけを抜かせる（P-37。ローカルの小さいモデルで足りる）
 * 2. 食い違いは**機械**が決める（`core/contradictionMatch.ts`。確定的で安い）
 * 3. 絞り込まれた候補2か所だけを、**高精度のモデル**が1件ずつ判定する
 *    （既存の P-12b をそのまま使う。割当キーは `contradiction`）
 *
 * ## P-12 は消さない
 *
 * 作者の裁定で**しばらく並行**させる（6.88.9）。同じ評価セットで両方を
 * 測ってから、切り替えるかを決める。だから提案パネルの分類も別にしてある
 * （`FACT_CONTRADICTION_CATEGORY`）——同じタブへ混ぜると見比べられない。
 *
 * ## 設定資料が無くても走る
 *
 * P-12 は照らし合わせる相手が無いと動かせなかったが、こちらは**事実を
 * 本文から抜く**ので、資料が1件も無くても本文どうしの食い違いは出せる。
 * 資料があれば `factsFromCharacters` で事実に混ぜる（6.88.5の第2段）。
 */

/**
 * 「まとめたせいで入り切らなかった。分けて試し直す」の印。
 *
 * **`undefined`（この本文は飛ばす）と区別する。** 同じ値にすると、
 * 切り詰められたチャンクが黙って捨てられる。
 */
const RETRY_SMALLER = Symbol("retry-smaller");

/**
 * 提案パネルへ渡す1件。**形は `core/factContradictionFlow.ts` にある。**
 *
 * 呼ぶ側（`extension.ts`・提案パネル）がここから取れるように、
 * 名前だけ通しておく（写しは作らない）。
 */
export type { FactContradictionIssue };

export interface FactContradictionRunResult {
  issues: FactContradictionIssue[];
  /** 機械が挙げた候補の件数（判定に回した数。作者が退けた・意図的とした候補は含まない） */
  candidateCount: number;
  /**
   * 作者が［これは意図的］で登録してあったので、判定へ回さず出さなかった候補の件数
   * （容認リスト。設計書6.88.8）。どの入口の実行でも落とし、黙って減らさない
   */
  allowedSkipped: number;
  /**
   * 作者が前に退けたので、判定へ回さず出さなかった候補の件数（`skipDismissed`。
   * 設計書6.88.8）。完了の知らせに添える——黙って減らさない
   */
  dismissedSkipped: number;
  /** 受理した事実（本文から抜いたぶん） */
  acceptedFacts: number;
  /** 検算で弾いた事実 */
  rejectedFacts: number;
  /** 応答を読み取れなかったチャンク数 */
  failedChunks: number;
  /** 落ちた回の失敗（終わりの知らせの、次の一手を選ぶ）。読み取れなかった答えは入らない */
  aiFailures: AIError[];
  /** 本文そのものを読めなかった話の数（ログに詳細） */
  unreadableEpisodes: number;
  cancelled: boolean;
  processedChunks: number;
  /** 検算で弾いた理由の内訳。0件なら空文字 */
  rejectionNote: string;
  /** 判定で取り下げた件数と理由の内訳。0件なら空文字 */
  verifyNote: string;
  /** 候補の型ごとの内訳。0件なら空文字 */
  candidateNote: string;
  /**
   * 体と心の照合の1句（`describeIdentityCues`。設計書6.88.14）。完了の知らせに出す——
   * 心の側へ付け替えた件数と、心と体の記録に無い読みの案内（作者の判断③⑥）。照合まで進まなければ空文字
   */
  identityNote: string;
}

export interface CheckFactContradictionsOptions extends SuiteAwareOptions {
  /** 話を絞る。指定しなければ作品全体 */
  filePaths?: string[];
  /** 本文から事実を抜く段の進み具合の届け先。単位は「チャンク」 */
  onProgress?: CheckProgress;
  /** 候補を1件ずつ判定する段の進み具合の届け先。単位は「件」 */
  onVerifyProgress?: CheckProgress;
  /**
   * 置き場（findings.jsonl）で作者が退けた番号の候補を、判定の前に落とす（設計書6.88.8）。
   *
   * **結果を提案パネルへ渡す道（コマンド）だけが立てる。** 外から頼む実行
   * （`runRequestRunners.ts`）は検知の当たり外れを測る口なので、作者の判断で
   * 減らさずに返す
   */
  skipDismissed?: boolean;
}

/** 判定の覚えを引く鍵（登録済みの場面の次に挙がった候補だけ、指紋と別の鍵を持つ） */
function verifyIdOf(candidate: ContradictionCandidate): string {
  return candidate.verifyId ?? candidate.fingerprint;
}

export async function checkFactContradictions(
  work: WorkEntry,
  registry: AIRegistry,
  options: CheckFactContradictionsOptions = {}
): Promise<FactContradictionRunResult | undefined> {
  useLogFile(work.folderPath);
  // 以後の行はこの作品のログへ書き続ける（AIを待つあいだに別の作品の画面が
  // 開かれても紛れない。`workLog` の説明、2026-10-10 の実機）
  const log = workLog(work.folderPath);

  // **抽出は `factExtract` の割当で動かす**（6.88.9）。定型のJSON化なので
  // ローカルの小さいモデルで足り、判定（`contradiction`）とは分けて選べる
  const resolved = await ensureConfigured(registry, "factExtract");
  if (!resolved) return undefined;

  // **モデルの情報を先に1回だけ引く。** チャンクの大きさはここから決まる。
  // 取れなければ止める（黙って既定値へ落ちると、キャッシュが全滅する）
  const info = await resolveModelInfoOrWarn({
    registry,
    feature: "factExtract",
    provider: resolved.provider,
    model: resolved.model,
    actionLabel: "矛盾検知（事実の照合）",
  });
  if (!info) return undefined;

  const provider = resolved.provider;
  const model = resolved.model;

  /*
    **容認リスト（設計書6.88.8）は、AIを呼ぶ前に読めることを確かめる。** 壊れていたら
    直さず止める。空として進めると、作者が「意図的」と決めた食い違いが黙って戻り、
    判定のAIも余計に呼ぶ。事実の取り出しのあとで気づくと、そこまでの送信が無駄になる
  */
  const allowedStore = new AllowedFactContradictionStore(work);
  let allowed: readonly AllowedFactContradiction[];
  try {
    allowed = (await allowedStore.load()).entries;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    log.failure("矛盾検知（事実の照合）", { 段: "意図的とした食い違いの一覧", 詳細: detail });
    void vscode.window.showErrorMessage(
      `${detail} 矛盾検知（事実の照合）は実行していません。ファイルを直してからやり直してください。`
    );
    return undefined;
  }

  // **設定資料が無くても走る。** 読めなかったら空で続ける——事実は本文から
  // 抜けるので、資料は「あれば混ぜる」材料にすぎない
  const characters = await loadCharacters(work);
  const table = buildKnownCharacterTable(characters);
  const nameById = new Map(characters.map((character) => [character.id, character.name]));
  /**
   * 既にある人物レコードから組んだ事実（設計書6.88.5の第2段）。
   *
   * **1回だけ組む。** 照合と完了報告の両方が数を要るので、2度組むと
   * 「照合に使った数」と「報告した数」が静かに食い違う余地ができる。
   */
  const recordFacts = factsFromCharacters(characters);
  // 心と体の記録（宿り）がある人物は「死亡後の登場」から外す（作者の裁定
  // 2026-10-24「設定資料から除く」）。体と心の照合（6.88.14）が渡す遷移と合わせて効く
  // （記録の範囲が死んだ話より前に終わる人物は、本文の幽霊・転生の遷移でしか外れない）
  const afterlives = afterlifeMarksFromCharacters(characters);
  // 場所の記録（移動の照合の所要時間の表と、所在の引き当て）。読めなくても止めない
  const locations = await loadLocations(work);

  // **本文を空にしてプロンプトを組み、その字数を固定費とする。**
  // 見込みの定数を置くと、プロンプトの改訂に置いていかれて必ず追い越される
  const overheadChars =
    STORY_FACT_EXTRACT_SYSTEM_PROMPT.length +
    buildStoryFactExtractPrompt({
      chunkText: "",
      chapterLabel: "",
      chapterNumber: null,
      knownCharacters: table.entries,
      knownTopics: [],
    }).length;

  // **応答の見込みに実測を使う**（設計書6.65.16の2）
  const outputTuning = { providerId: provider.id, model };
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    outputTuning.providerId,
    outputTuning.model,
    "story_fact_extract"
  );
  // **場所の確保（上）と、実際に送る上限（下）は別物である**（設計書6.77）
  const sendOutputTokens = resolveOutputTokensForSend(
    outputTuning.providerId,
    outputTuning.model,
    "story_fact_extract"
  );

  const tasks = await collectManuscriptChunks({
    work,
    info,
    options,
    fixedCost: { overheadChars, outputTokens: plannedOutputTokens },
    // 機能名を添えると、待ち時間の上限に収まる大きさにもする（2026-09-23）
    outputTuning: { ...outputTuning, feature: "story_fact_extract" },
    logLabel: "矛盾検知（事実の照合）",
  });
  const { chunks, chapterLabelByFile, chapterByFile, chunkNote } = tasks;
  if (chunks.length === 0) {
    vscode.window.showWarningMessage(noBodyNotice("事実を照合していません", tasks.unreadableEpisodes, "検知できる本文がありませんでした。"));
    return undefined;
  }

  const cache = new ChunkCache(work);
  await cache.load();
  // **既知の topic は鍵に入れない**（`factExtractCacheKey` のコメント）
  const extractKeyBase = factExtractCacheKey({ providerId: provider.id, model });
  /*
    判定の覚えの鍵。**判定のAI（`contradiction` の割当）の id とモデル名で組む**
    （2026-09-23）。

    以前は取り出しのAIの id とモデル名を入れていたので、判定のAIを替えても
    前のAIの判定がそのまま使われていた（実装ルール4：鍵は内容＋AI＋モデル＋版）。
    判定のAIは候補が出てから引くので、鍵もそのときに組む。判定は別の
    プロンプトなので、版も別に持つ
  */
  const verifyKeyFor = (
    verifier: { provider: AIProvider; model: string },
    // 移動の照合・体と心の照合の候補は文面が違う（travel 1.0／identity 1.0）ので、版も分ける
    source: FactVerifySource = "settled",
    // 承認待ちの距離を使った移動の候補だけ文面が 1.1。使わない候補は 1.0 の控えをそのまま使う
    pendingDistance = false
  ) => ({
    feature: "fact_contradiction_verify",
    promptVersion: factVerifyPromptVersion(source, pendingDistance),
    providerId: verifier.provider.id,
    model: verifier.model,
  });
  /**
   * この回に接続を確かめたAIとモデル。判定のAIが同じなら、確かめ直さない。
   *
   * **モデルまで揃ったときだけ同じとみなす。** LM Studioは接続の確認の
   * 流れで起こしたとき、渡したモデルを読み込む（`aiConnectivity.ts`）ので、
   * モデルが違えば判定のモデルは読み込まれていない
   */
  let reached: { providerId: string; model: string } | undefined;

  const pending = chunks.filter((chunk) => !cache.get(chunk.hash, extractKeyBase));
  /*
    移動の照合の AI の手がかり（P-51・P-52。設計書6.88.13）。抽出と同じ割当で回す。
    **P-51 の処理済みでない送り先も、送る前の確認の条件に入れる**——P-37 が全部
    処理済みでも、場所の一覧が変わった回などは P-51 だけを送ることがある
  */
  const travelDistanceKey = travelDistanceCacheKey({ providerId: provider.id, model });
  const timeCueKey = sceneTimeCueCacheKey({ providerId: provider.id, model });
  const travelPlan = plannedTravelCueCalls(chunks, locations);
  const travelPending =
    travelPlan.distance === 0
      ? 0
      : chunks.filter(
          (chunk) =>
            isTravelDistanceChunk(chunk, locations) &&
            cache.get(travelDistanceChunkId(chunk, locations), travelDistanceKey) === undefined
        ).length;
  const travelDetail =
    travelPlan.distance > 0
      ? `移動の照合の手がかりとして、本文の距離の読み取り ${travelPending}回（処理済みはスキップ）と、` +
        `場面の頭の時の経過の読み取り 最大${travelPlan.timeCue}回を同じAIで行います。` +
        "読み取った距離は、設定資料へ承認待ちの提案として置きます。"
      : "";
  /*
    体と心の照合（P-53。設計書6.88.14）。抽出と同じ割当で回す。心と体の記録が無い作品では
    1回も送らない（作者の判断①）。処理済みでない送り先も、送る前の確認の条件に入れる
  */
  const sceneMindKey = sceneMindCacheKey({ providerId: provider.id, model });
  const identityLedger = buildIdentityLedger(characters);
  const identityTargets = chunks.filter((chunk) => isIdentityChunk(chunk, identityLedger));
  const identityPending = identityTargets.filter(
    (chunk) => cache.get(identityChunkId(chunk, identityLedger), sceneMindKey) === undefined
  ).length;
  const identityDetail =
    identityTargets.length > 0
      ? `体と心の照合として、心と体の記録の名前を含む本文 ${identityPending}件（処理済みはスキップ）から、` +
        "場面ごとに体を動かしている心を同じAIで読み取ります。人物の記録は書き換えません。"
      : "";
  /** 移動の手がかりで実際に AI へ送った回数（進みの表示用。控えから返したものは数えない） */
  let travelAsked = 0;
  /**
   * AIへ送る前の確認を、この回に通ったか（2026-09-23）。
   *
   * **確認を通らずに送る道があってはならない**（作者の決まり）。取り出しが
   * 全部処理済みでも、判定（1件ずつの問い直し）は別のキャッシュなので残って
   * いることがある。そのときは判定の前に確認を出すため、ここで覚えておく。
   * まとめ実行から来たときは、まとめ実行が先に確認している（設計書6.80）
   */
  let confirmedToSend = options.suiteConfirmed === true;
  /**
   * この回の確認で同意を取ったAI。まとめ実行から来たときは undefined（まとめ実行が確認した）。
   *
   * 最初の確認は「候補は矛盾検知に割り当てたAIが確かめます」と判定まで含めて訊くので、
   * **判定のAIも「以降は訊かない」の照らし合わせに入れる**（セキュリティ点検「中」、2026-11-21）。
   * 入れないと、覚えた答えで素通りした回に、判定の割当だけ有料のクラウドへ替えても
   * 訊かれずに候補が送られる。判定のAIは候補が出てから `ensureConfigured` で引き直すので、
   * そのとき引いたAIがここに無ければ、判定の前にもう一度訊く
   */
  let confirmedAi: readonly ConfirmAi[] | undefined;
  /** 取り出しのAIと、いま引ける判定のAI（`resolve` は画面を出さない。割当が無ければ取り出しだけ） */
  const consentAi = (): ConfirmAi[] => {
    const verifier = registry.resolve("contradiction");
    const list = [confirmAiOf(provider, model)];
    if (verifier && (verifier.provider.id !== provider.id || verifier.model !== model)) {
      list.push(confirmAiOf(verifier.provider, verifier.model));
    }
    return list;
  };
  if (pending.length > 0 || travelPending > 0 || identityPending > 0) {
    // **モデル名を渡す。** LM Studioをこの場から起こしたとき、
    // 起こした直後に読み込ませるために要る（`aiConnectivity.ts`）
    if (
      !(await confirmProviderReachable(
        provider,
        "矛盾検知（事実の照合）",
        model
      ))
    ) {
      return undefined;
    }
    reached = { providerId: provider.id, model };
    const detail = [
      `${chunks.length}チャンク中 ${pending.length}件から事実を取り出します` +
        `（処理済み ${chunks.length - pending.length}件はスキップ）。`,
      // **どれくらいかかるかを先に出す**（設計書6.8.19）
      estimateRunTimeText({
        providerId: provider.id,
        model,
        // 台帳の鍵は `meta.feature` と同じものでなければ引けない
        feature: "story_fact_extract",
        count: pending.length,
        // 送る本文の量。読み込みの時間を足す（設計書6.8.19）
        inputChars: pending.map((chunk) => chunk.text.length),
      }),
      table.entries.length > 0
        ? `人物 ${table.entries.length}人の対応表を渡します。`
        : "人物がまだ登録されていないため、人物は本文の表記のまま扱います。",
      "",
      "AIには「矛盾」ではなく「本文に書いてあること」だけを取り出させ、",
      "食い違いの判定は、AIではなく拡張機能が行います。",
      // 確認のダイアログは素のテキストである。Markdownの記号を混ぜると
      // そのまま「**」が見える（`plainTextUi.test.ts`）
      "本文は書き換えません。",
      travelDetail,
      identityDetail,
      // 判定だけ別のAIになりうることを黙らない（有料のAIなら料金にも効く）
      "見つかった候補は、矛盾検知に割り当てたAIが1件ずつ確認します。",
      localAiDestinationLine(provider.id),
      provider.isPaid
        ? `\n${paidCostLines(provider.displayName).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    if (options.suiteConfirmed) {
      // まとめ実行が先に1回だけ確認している（設計書6.80）。
      // **飛ばした中身はログへ残す**
      log.step(`矛盾検知（事実の照合）：まとめ実行のため確認を省略\n${detail}`);
    } else {
      const ai = consentAi();
      const confirmed = await confirmRun(
        `${work.title} の事実を取り出して照合します。`,
        "実行",
        { detail, remember: { id: "ai.run.checkFactContradictions", ai }, work }
      );
      if (!confirmed) return undefined;
      confirmedAi = ai;
    }
    confirmedToSend = true;
  }

  log.step(
    `矛盾検知（事実の照合）を開始: ${work.title} / ${provider.displayName} / ` +
      `${model} / ${chunks.length}チャンク / ${chunkNote} / ` +
      `v${STORY_FACT_EXTRACT_VERSION}`
  );

  /** 本文から受理した事実 */
  const facts: StoryFact[] = [];
  /**
   * 事実の id → 本文の場所。
   *
   * **`StoryFact` に file を足さない**（設計書6.88.3の形を保つ）。照合器は
   * 本文の場所を知らなくてよく、知らせると「どのファイルか」で条件分岐したく
   * なる。行もここへ持つのは、**まとめたチャンクでは `withLineNumbers` の
   * 番号が元ファイルの行ではない**ため——`locateChunkLine` を通して戻した
   * 値を、判定と提案パネルの両方が使う。
   */
  const factPlaces = new Map<string, { filePath: string; line: number }>();
  /** 既知の topic。走らせながら集めて、次のチャンクへ渡す */
  const knownTopics: string[] = [];
  const rejections: Array<{ reason: StoryFactRejection }> = [];
  /** チャンクの中を指していたのに、元のファイルへ戻せなかった事実 */
  let unlocatable = 0;

  let failedChunks = 0;
  const aiFailures: AIError[] = [];
  let cancelled = false;
  /** 待っても直らない失敗を掴んだら、残りのチャンクは試さない */
  let fatalFailure = "";
  // レート上限で待った回数と時間（チャンクをまたいで数える。`rateLimitRetry.ts`）
  const rateLimit = newRateLimitRetryState();
  /**
   * 進み（何チャンク見たか／分母）。**数えるのは、実際にAIへ送ったものだけ**
   * である。キャッシュ命中まで分母に入れると、1件しか動かない実行が
   * 止まったように見える。
   */
  let chunksDone = 0;
  let chunksTotal = pending.length;
  const skippedChunks = chunks.length - pending.length;
  let processedChunks = 0;

  /** 判定を通った候補 */
  const issues: FactContradictionIssue[] = [];
  const verifyRejected: Array<{ reason?: VerifyRejectReason }> = [];
  let verifyUndecided = 0;
  /** 確かめられなかったので出さなかった候補（topic を寄せたもの） */
  let verifyWithheld = 0;
  let candidates: ContradictionCandidate[] = [];
  /** 作者が前に退けたので落とした候補の件数（`skipDismissed`） */
  let dismissedSkipped = 0;
  /** 作者が「意図的」と登録してあったので落とした候補の件数（容認リスト） */
  const allowedHits = new Set<string>();
  /**
   * 候補ごとの両側（`resolveSides` の結果）。**退けたかを見る段と判定の段で2度引かない**——
   * 引くたびに「本文の場所が無い候補を除外」のログが重なる
   */
  const sidesMemo = new Map<ContradictionCandidate, ResolvedSides | undefined>();
  /** 移動の照合の工程ごとの件数（照合まで進まなかった回は無い） */
  let travelStats: TravelStageStats | undefined;
  /** 体と心の照合の件数（照合まで進まなかった回は無い） */
  let identityStats: IdentityCueStats | undefined;
  /** 心の側へ付け替えた事実（作者の判断⑥）。候補の両側の書き方に印を添える */
  let reassigned: ReadonlyMap<string, MindReassignment> = new Map();
  const readSource = createSourceReader();

  // **抽出と判定は、ひと続きの仕事として1つの札で回す**（設計書6.76）。
  // 別の札にすると、あいだに他の一括処理が割り込んでモデルの読み込み直しが
  // 往復する
  await withAiTurn(
    {
      label: "矛盾の検知（事実の照合）",
      onCancelled: () => (cancelled = true),
      // **まとめ実行から呼ばれたら、札は取らない**（設計書6.76・6.80）。
      // まとめ実行のほうが丸ごと持っているので、ここで取ると自分の札を
      // 自分で待つ形になり、永久に進まない
      alreadyHeld: options.suiteHoldsRun,
    },
    async () => {
      await withCancellableProgress(
        "本文から事実を取り出しています",
        async (progress, token) => {
          // **輪に入る直前に時計を作る**（設計書6.8.19）
          const runEta = startRunEta();
          const controller = new AbortController();
          token.onCancellationRequested(() => {
            cancelled = true;
            controller.abort();
          });

          // **まとめたチャンクは、切り詰められたら分けて試し直す**（6.23）。
          // 処理中に増えるので配列で持つ
          const queue = [...chunks];

          for (let cursor = 0; cursor < queue.length; cursor++) {
            if (token.isCancellationRequested) break;
            if (fatalFailure) break;
            const chunk = queue[cursor];

            const cached = cache.get(chunk.hash, extractKeyBase);
            const raw = cached ?? (await ask(chunk, controller));
            if (cached === undefined) {
              chunksDone++;
              const eta = runEta.step(chunksDone, chunksTotal);
              progress.report({
                message: `${chunksDone}/${chunksTotal}${eta.suffix}`,
                increment: 100 / Math.max(chunksTotal, 1),
              });
              options.onProgress?.(
                chunksDone,
                chunksTotal,
                skippedChunks,
                eta.remaining
              );
            }

            if (raw === RETRY_SMALLER) {
              const parts = splitMergedChunk(chunk);
              if (parts.length > 1) {
                queue.splice(cursor + 1, 0, ...parts);
                chunksTotal += parts.length;
                log.step(
                  `切り詰められたため ${parts.length} 話に分けて試し直します: ${chunk.hash}`
                );
              } else {
                failedChunks++;
              }
              continue;
            }
            // 上限に入らなかった。**まとめたぶんを戻す→半分に割る→諦める**の順
            if (raw instanceof AIError) {
              const retry = retryOnOverflow(chunk, raw);
              if (retry.kind === "split") {
                queue.splice(cursor + 1, 0, ...retry.parts);
                chunksTotal += retry.parts.length;
                log.step(`${chunk.hash}: ${retry.note}`);
              } else {
                failedChunks++;
                aiFailures.push(raw);
                log.failure("矛盾検知（事実の照合）", {
                  チャンク: chunk.hash,
                  理由: retry.note,
                });
              }
              continue;
            }
            if (raw === undefined) continue;

            collect(raw, chunk);
            processedChunks++;
          }

          /** 応答を検算して、本文の場所まで確定させる（判定は `core/` にある） */
          function collect(raw: unknown, chunk: Chunk): void {
            const got = collectFactsFromChunk({
              raw,
              chunk,
              table,
              chapterOfFile: (filePath) => chapterByFile.get(filePath) ?? null,
            });
            rejections.push(...got.rejected);
            facts.push(...got.accepted);
            for (const [id, place] of got.places) factPlaces.set(id, place);
            for (const topic of got.topics) {
              if (!knownTopics.includes(topic)) knownTopics.push(topic);
            }
            for (const line of got.unlocatableLines) {
              // **黙って落とさない**（設計書6.8）
              unlocatable++;
              log.step(
                `矛盾検知（事実の照合）：行番号 ${line} を元のファイルへ戻せず除外`
              );
            }
          }

          async function ask(
            chunk: Chunk,
            controller: AbortController
          ): Promise<unknown | undefined> {
            try {
              const bodyWithLines = withLineNumbers(chunk);
              const userPrompt = buildStoryFactExtractPrompt({
                chunkText: bodyWithLines,
                // **まとめたチャンクは、話が1つとは限らない**（設計書6.23）
                chapterLabel: describeChunkScope(chunk, (filePath) =>
                  chapterLabelByFile.get(filePath)
                ),
                chapterNumber: chunk.chapterStart,
                knownCharacters: table.entries,
                // 直近のものだけを渡す（指示だけが太らないように）
                knownTopics: knownTopics.slice(-TOPIC_CARRY_LIMIT),
              });

              // **レート上限は、示された時間だけ待って同じチャンクをやり直す**
              // （`rateLimitRetry.ts`）
              const response = await callWithRateLimitWait(
                () =>
                  provider.generate({
                systemPrompt: STORY_FACT_EXTRACT_SYSTEM_PROMPT,
                userPrompt,
                model,
                // 事実の書き写しなので揺らさない
                temperature: STORY_FACT_EXTRACT_TEMPERATURE,
                maxOutputTokens: sendOutputTokens,
                plannedOutputTokens,
                jsonSchema: STORY_FACT_EXTRACT_SCHEMA as unknown as object,
                disableThinking: true,
                signal: controller.signal,
                meta: {
                  feature: "story_fact_extract",
                  workFolder: work.folderPath,
                  parts: measureParts(userPrompt, {
                    本文: bodyWithLines.length,
                    人物: table.entries.length,
                    topic: knownTopics.length,
                  }),
                },
                  }),
                rateLimit,
                  rateLimitWaitHooks({
                    sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
                    report: (message) => progress.report({ message }),
                    log: log.step,
                    position: () => `${chunksDone + 1}/${chunksTotal}`,
                  })
                );

              if (response.truncated || !response.text.trim()) {
                // まとめたせいで入り切らなかったのなら、元の大きさなら通る
                // 見込みがある。**捨てるより試すほうがよい**
                log.failure("矛盾検知（事実の照合）", {
                  チャンク: chunk.hash,
                  理由: "応答が上限で切り詰められました",
                });
                return RETRY_SMALLER;
              }

              const parsed = parseFactJsonObject(response.text);
              if (!parsed) {
                failedChunks++;
                log.failure("矛盾検知（事実の照合）", {
                  チャンク: chunk.hash,
                  理由: "応答を読み取れません",
                  応答: responseExcerptForLog(response.text),
                });
                return undefined;
              }
              // 繰り返しで途中止めした答えも控え、印を残す（設計書6.77 の 15）
              await cache.set(chunk.hash, extractKeyBase, parsed, {
                stoppedEarly: response.stoppedEarly,
              });
              return parsed;
            } catch (error) {
              if (error instanceof AIError && error.kind === "aborted") {
                return undefined;
              }
              // **入らなかったときは、失敗として数える前に分け直しへ回す**
              if (isContextOverflow(error)) return error;
              // **同じ失敗を積まない。** 環境側の失敗はどのチャンクでも同じ
              if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
                // まとめ実行の段なら「途中で止まった」と渡す（設計書6.120.7）
                reportStepStopped("factExtract", error, provider.displayName);
                fatalFailure = `${rateLimitGiveUpNote(rateLimit)}${error.message} ${recoveryForAIError(error)}`.trim();
                log.step(`残りのチャンクは試しません: ${fatalFailure}`);
              }
              failedChunks++;
              if (error instanceof AIError) aiFailures.push(error);
              log.failure("矛盾検知（事実の照合）", {
                チャンク: chunk.hash,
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

      if (cancelled) return;

      // ── 機械照合（設計書6.88.6。**AIを使わない**）──────────
      //
      // 既にある人物レコードから組んだ事実も混ぜる（6.88.5の第2段。下の matchFacts）。
      // 場面の組と遷移は、心と体の記録と P-53 から組む（6.88.14。下の runIdentityCues）。
      // 設定資料の宿りの印でも幽霊・転生・憑依を外す（上の afterlives）
      // 移動の照合の材料（所要時間の表・所在・時計）。MCP の口と同じ関数で組む。
      // 時計は本文の行で引くので、事実の置き場所と同じファイル名で本文を渡す
      const episodes: SceneClockEpisode[] = [];
      for (const [filePath, chapter] of chapterByFile) {
        episodes.push({ filePath, chapter, text: (await readSource(filePath)) ?? "" });
      }
      // 移動の照合の AI の手がかり（P-51・P-52。設計書6.88.13）。MCP の口と同じ関数で回す。
      // 場所の記録が2つ未満なら AI を呼ばずに第1段の材料だけを返す（作者の判断③）
      // 作者が前に見送った距離は、提案も照合もしない（作者の裁定 2026-10-26）
      const dismissedKeys = await new TravelDistanceDismissedHistory(work).load();
      const cues = await withCancellableProgress(
        "移動の手がかりを読んでいます",
        async (progress, token) => {
          const controller = new AbortController();
          token.onCancellationRequested(() => {
            cancelled = true;
            controller.abort();
          });
          return runTravelCues({
            locations,
            facts,
            places: factPlaces,
            episodes,
            chunks,
            isCancelled: () => cancelled || Boolean(fatalFailure),
            dismissedKeys,
            ask: (request) =>
              askTravelCue(request, controller, (message) =>
                progress.report({ message })
              ),
          });
        }
      );
      if (cancelled) return;
      const travel = cues.material;
      travelStats = travel.stats;
      // 判定へ渡す時の手がかりも、時計に入れた AI の読みと同じものを使う
      const travelMarkers = travel.aiMarkers;
      // 読み取った距離を、設定資料へ承認待ちの提案として置く（同じ場所の案は合わせる）
      if (cues.proposals.length > 0) {
        const store = new PendingSettingsUpdateStore(work);
        let staged = 0;
        for (const proposal of cues.proposals) {
          try {
            await store.stage("location", [proposal.record], {
              source: "fact",
              reason: proposal.reason,
            });
            staged += 1;
          } catch (error) {
            // 置けなくても照合は続ける（承認待ちが壊れていたら直さずに止めた結果）
            log.failure("矛盾検知（事実の照合）", {
              場所: proposal.record.name,
              理由: `距離の提案を承認待ちへ置けませんでした: ${error instanceof Error ? error.message : String(error)}`,
            });
          }
        }
        cues.stats.proposedLocations = staged;
      }
      // 体と心の照合（P-53。設計書6.88.14）。MCP の口と同じ関数で回す。
      // 心と体の記録が無い作品では AI を呼ばずに案内だけ返す（作者の判断①）
      const identity = await withCancellableProgress(
        "体と心の場面を読んでいます",
        async (progress, token) => {
          const controller = new AbortController();
          token.onCancellationRequested(() => {
            cancelled = true;
            controller.abort();
          });
          return runIdentityCues({
            characters,
            facts,
            places: factPlaces,
            episodes,
            chunks,
            isCancelled: () => cancelled || Boolean(fatalFailure),
            ask: (request) =>
              askTravelCue(request, controller, (message) => progress.report({ message })),
          });
        }
      );
      if (cancelled) return;
      identityStats = identity.stats;
      reassigned = identity.reassigned;
      // 場面の表示用の事実の場所を足す（候補の飛び先。事実の列には入れない）
      for (const [id, place] of identity.scenePlaces) factPlaces.set(id, place);
      // 照合へ渡す本文の事実は、心の項目を付け替え・外したあとの写し（作者の判断⑥）
      const matchFacts = [...identity.facts, ...recordFacts];
      /*
        **作者が［これは意図的］とした食い違いを落とす**（容認リスト。設計書6.88.8）。
        ここで読み直すのは、取り出しに何十分もかかり、そのあいだに作者が提案パネルで
        登録することがあるため。読み直せなければ、始めに読めた一覧で続ける
        （空として進めない。取り出しも無駄にしない）
      */
      await reloadAllowed();
      const found = findCandidatesExceptAllowed(
        {
          facts: matchFacts,
          transitions: identity.transitions,
          scenes: identity.scenes,
          dwellings: identity.dwellings,
          // 心と体の記録が無い作品では `identity.names` が空なので、人物の表を下に敷く（MCP の口と同じ）
          names: new Map([...nameById, ...identity.names]),
          afterlives,
          travelTimes: travel.travelTimes,
          whereabouts: travel.whereabouts,
          // 年齢と経った年数の引き算（6.88.6。MCP の口と同じ関数）
          ageVerdicts: judgeAges({
            facts: identity.facts,
            places: factPlaces,
            episodes,
            characters,
          }),
        },
        allowed.map((entry) => entry.key)
      );
      candidates = found.candidates;
      for (const key of found.matchedKeys) allowedHits.add(key);
      const factById = new Map(
        [...matchFacts, ...identity.sceneFacts].map((fact) => [fact.id, fact])
      );

      /*
        **作者が退けた候補は、判定の前に落とす**（設計書6.88.8）。

        校正・メモパネルは置き場の判断を見て隠すが、提案パネルの行の番号は
        `f:チャンク:行:並び` なので、VS Code を開き直す・行がずれると、退けた
        指摘が未処理として並び直していた。置き場での番号はパネルが［無視］で
        書くのと同じ式（`factContradictionFindingId`）で、パネルへ渡す1件
        （`toIssue`）の場所と引用から作る。判定の前に落とすので、退けたものを
        確かめ直すためにAIを呼ばない（有料なら料金にもなる）。
        候補の両側が引けないものは、判定の段でも出ないので、ここでは数えずに残す
      */
      if (options.skipDismissed) {
        const dismissed = await new FindingStore(work).dismissedIds();
        if (dismissed.size > 0) {
          const kept: ContradictionCandidate[] = [];
          for (const candidate of candidates) {
            const sides = await resolveSides(candidate, factById);
            const at = sides && toIssue(candidate, sides, undefined);
            const id = at && factContradictionFindingId(work.folderPath, at);
            if (id !== undefined && dismissed.has(id)) {
              dismissedSkipped++;
              continue;
            }
            kept.push(candidate);
          }
          candidates = kept;
        }
      }

      // ── 判定（既存の1件ずつの検証。設計書6.10.5）──────────
      //
      // **候補が0件ならAIを呼ばない。** 呼ぶだけ無駄で、有料のAIなら
      // 料金にもなる。
      if (candidates.length === 0) return;

      // 判定は `contradiction` の割当で動かす（6.88.9。抽出＝ローカルで
      // 足りる／判定＝高精度、と分けられるようにする）
      const verifier = await ensureConfigured(registry, "contradiction");
      if (!verifier) {
        // **候補を消さない。** 判定できなかっただけなので、そのまま出して
        // 「確かめていない」と断る（検証できないことを、指摘を消す理由にしない）
        log.step("矛盾検知（事実の照合）：判定のAIが選べないため、候補をそのまま出します");
        for (const candidate of candidates) {
          // 見込みの低い候補（topic を寄せたもの）だけは、確かめずに出さない
          if (candidate.needsVerify) {
            verifyWithheld++;
            continue;
          }
          const sides = await resolveSides(candidate, factById);
          if (sides) issues.push(toIssue(candidate, sides, undefined));
        }
        verifyUndecided = issues.length;
        return;
      }

      /*
        **取り出しが全部処理済みで、判定だけを送る回も確認を通す**（2026-09-23）。

        確認は「取り出しが処理済みでない区切り」があるときにしか出して
        いなかったので、判定だけが残っている状態——前回判定の途中で中止した、
        判定の応答が切り詰められた（決めかねた答えは覚えない）、人物の設定
        資料を直して新しい候補が出た——では、確認を出さないまま判定のAIを
        呼んでいた。判定は別の割当（`contradiction`）で動くので、有料の
        クラウドでもありうる。

        **候補は取り出しのあとでしか分からない**ので、確認はここで出す
        （札を持ったまま訊くことになるが、送らずに済ませる道はこれしかない）。

        **接続の確認は、確認のダイアログとは別に判定のAIへ通す**（2026-09-23）。
        取り出しから始まる回やまとめ実行の回は、確認のダイアログを済ませて
        いても、接続を確かめたのは取り出しのAIだけである。判定のAIが別なら、
        確かめないまま送ることになる。覚えた判定だけで済むなら送らないので
        確かめない
      */
      const verifyKeyOf = (candidate: ContradictionCandidate) =>
        verifyKeyFor(verifier, factVerifySourceOf(candidate), candidate.pendingDistance === true);
      const unverified = candidates.filter(
        (candidate) => cache.get(verifyIdOf(candidate), verifyKeyOf(candidate)) === undefined
      ).length;
      if (unverified > 0) {
        const alreadyReached =
          reached !== undefined &&
          reached.providerId === verifier.provider.id &&
          reached.model === verifier.model;
        if (
          !alreadyReached &&
          !(await confirmProviderReachable(
            verifier.provider,
            "矛盾検知（事実の照合）",
            verifier.model
          ))
        ) {
          cancelled = true;
          return;
        }
        // 最初の確認で同意を取ったAIに、いま引いた判定のAIが入っていなければ訊く
        // （確認のあとで判定の割当が変わった・最初の確認のときは引けなかった）
        const verifierConsented =
          confirmedAi === undefined ||
          confirmedAi.some(
            (item) =>
              item.providerId === verifier.provider.id && item.model === verifier.model
          );
        if (!confirmedToSend || !verifierConsented) {
          const detail = [
            `本文から事実を取り出す段は処理済みです（${chunks.length}チャンク）。`,
            `見つかった候補 ${unverified}件を、矛盾検知に割り当てたAI` +
              `（${verifier.provider.displayName} / ${verifier.model}）が1件ずつ確認します。`,
            "送るのは候補の前後の数行だけです。本文は書き換えません。",
            localAiDestinationLine(verifier.provider.id),
            verifier.provider.isPaid
              ? `\n${paidCostLines(verifier.provider.displayName, unverified).join("\n")}`
              : "",
          ]
            .filter(Boolean)
            .join("\n");
          const confirmed = await confirmRun(
            `${work.title} の事実の照合で見つかった候補を確認します。`,
            "実行",
            // 取り出しから始まる回と同じ id——「以降は訊かない」の答えを揃える
            { detail, remember: { id: "ai.run.checkFactContradictions", ai: confirmAiOf(verifier.provider, verifier.model) }, work }
          );
          if (!confirmed) {
            cancelled = true;
            return;
          }
        }
      }

      await withCancellableProgress(
        "見つかった候補を確認しています",
        async (progress, token) => {
          const controller = new AbortController();
          token.onCancellationRequested(() => {
            cancelled = true;
            controller.abort();
          });

          let done = 0;
          for (const candidate of candidates) {
            if (token.isCancellationRequested) break;
            progress.report({
              message: `${++done}/${candidates.length}`,
              increment: 100 / candidates.length,
            });
            options.onVerifyProgress?.(done, candidates.length);

            const sides = await resolveSides(candidate, factById);
            if (!sides) continue;

            const issue = buildFactVerifyIssue({
              candidate,
              left: sides.left,
              right: sides.right,
              rightLineText: sides.rightLineText,
              reassigned,
            });
            // 移動の照合の候補だけ、所要時間・コードの読み・前側の前後を添える（travel 1.0）
            const leftPlace = factPlaces.get(sides.left.id);
            const travel = travelVerifyMaterialOf({
              candidate,
              leftPlace,
              leftSourceText: leftPlace ? await readSource(leftPlace.filePath) : undefined,
              rightPlace: sides.place,
              rightLineText: sides.rightLineText,
              aiMarkers: travelMarkers,
            });
            const answered = await verify({
              source: factVerifySourceOf(candidate),
              travel,
              // 体と心の照合の候補だけ、心と体の記録とコードの読みを添える（identity 1.0）
              identity: identityVerifyMaterialOf(candidate),
              // 死亡後の登場の候補だけ、コードの読みと死亡の箇所の前後を添える（death 1.0）
              death: deathVerifyMaterialOf({
                candidate,
                leftPlace,
                leftSourceText: leftPlace ? await readSource(leftPlace.filePath) : undefined,
                rightPlace: sides.place,
              }),
              // 知識の照合の候補だけ、口にした人物・コードの読み・口にした所の前後を添える（knowledge 1.0）
              knowledge: knowledgeVerifyMaterialOf({
                candidate,
                leftPlace,
                leftSourceText: leftPlace ? await readSource(leftPlace.filePath) : undefined,
                names: nameById,
              }),
              provider: verifier.provider,
              model: verifier.model,
              chapterLabel:
                chapterLabelByFile.get(sides.place.filePath) ?? "",
              context: sides.context,
              issue,
              // **前側の話数を渡す。** 検証は「まだ明かされていない」を
              // 見分けるのにこれを使う（前側が後の話なら怪しむ）
              knownAt:
                sides.left.chapter !== null ? `第${sides.left.chapter}話` : "",
              fingerprint: verifyIdOf(candidate),
              cacheKey: verifyKeyOf(candidate),
              controller,
              // 待つあいだの表示は確かめの段の進み（何件目か）で出す
              waitHooks: rateLimitWaitHooks({
                sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
                report: (message) => progress.report({ message }),
                log: log.step,
                position: () => `${done}/${candidates.length}`,
              }),
            });

            // コードで決まっていること（年齢の引き算・確かめが要る候補）を当てる（MCP の口と同じ関数）
            const outcome = settleVerifyOutcome(candidate, answered);
            if (outcome.undecided && !outcome.keep) {
              verifyWithheld++;
              log.step(`判定できず出していません: ${issue.excerpt.slice(0, 20)}（${outcome.explanation}）`);
              continue;
            }
            if (outcome.undecided) verifyUndecided++;
            if (!outcome.keep) {
              verifyRejected.push({ reason: outcome.reason });
              log.step(
                `判定で取り下げ: ${issue.excerpt.slice(0, 20)} ` +
                  `（${outcome.reason}／${outcome.explanation}）`
              );
              continue;
            }

            issues.push(toIssue(candidate, sides, outcome.explanation));
          }
        }
      );
    }
  );

  await cache.save();

  /*
    **返す直前に、もう一度一覧を読んで落とす**（設計書6.88.8）。確かめの段は1件ずつAIへ
    訊くので何分もかかり、そのあいだに作者が同じ食い違いを登録することがある。落とさずに
    返すと、提案パネルが「また挙がった」とみて登録した行を未処理へ戻す。
    候補からも外すのは、完了の知らせの「残り」と「登録済み」を同じ1件で数えないため
  */
  if (candidates.length > 0) {
    await reloadAllowed();
    const keys = new Set(allowed.map((entry) => entry.key));
    const isLateAllowed = (target: { allowKey: string; fingerprint: string }): boolean => {
      const key = matchedAllowKey(target, keys);
      if (key !== undefined) allowedHits.add(key);
      return key !== undefined;
    };
    candidates = candidates.filter((candidate) => !isLateAllowed(candidate));
    const left = issues.filter(
      (issue) => !isLateAllowed({ allowKey: issue.fact.key, fingerprint: issue.chunkHash })
    );
    // 当たった登録が出そろったので、外れた登録に似た指摘へそう添える（作者の決定、台帳 D0077）
    issues.splice(0, issues.length, ...left.map((issue) => withSimilarAllowedNote(issue, allowed, allowedHits)));
  }
  const allowedSkipped = allowedHits.size;

  const rejectionNote = describeStoryFactRejections(rejections);
  const verifyNote = describeVerifyResults(verifyRejected, verifyUndecided, verifyWithheld);
  const candidateNote = describeCandidateTypes(candidates);

  if (unlocatable > 0) {
    log.step(
      `矛盾検知（事実の照合）：元のファイルへ戻せない事実 ${unlocatable}件を除外`
    );
  }
  /*
    **開始したら、必ず終了の1行を残す。** どの工程で減ったのかが分からないと、
    次に直す場所が決まらない——この道は工程が4つある（設計書6.88.1）。
  */
  log.step(
    describeFactRun({
      chunksDone,
      chunksTotal,
      skippedChunks,
      failedChunks,
      acceptedFacts: facts.length,
      recordFacts: recordFacts.length,
      rejectedFacts: rejections.length,
      rejectionNote,
      candidates: candidates.length,
      allowedSkipped,
      candidateNote,
      kept: issues.length,
      verifyNote,
      cancelled,
      travel: travelStats,
      identity: identityStats,
    })
  );

  if (dismissedSkipped > 0) {
    // 機械の候補の数（上の1行）は、退けた候補を落としたあとの数である
    log.step(
      `矛盾検知（事実の照合）：作者が前に退けた候補 ${dismissedSkipped}件は判定へ回さず、出していません`
    );
  }

  return {
    issues,
    candidateCount: candidates.length,
    allowedSkipped,
    dismissedSkipped,
    acceptedFacts: facts.length,
    rejectedFacts: rejections.length,
    failedChunks,
    aiFailures,
    unreadableEpisodes: tasks.unreadableEpisodes,
    cancelled,
    processedChunks,
    rejectionNote,
    verifyNote,
    candidateNote,
    identityNote: identityStats ? describeIdentityCues(identityStats) : "",
  };

  /**
   * 容認リストを読み直す。読めなければ、直前に読めた一覧のまま続ける
   * （空として進めない。ここまでに送った分も無駄にしない）
   */
  async function reloadAllowed(): Promise<void> {
    try {
      allowed = (await allowedStore.load()).entries;
    } catch (error) {
      log.failure("矛盾検知（事実の照合）", {
        段: "意図的とした食い違いの一覧の読み直し",
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 移動の照合の AI の手がかり（P-51・P-52）と、体と心の照合の場面の読み（P-53）を1回訊く。
   * `runTravelCues`・`runIdentityCues` の `ask`。
   *
   * - 控え（チャンクキャッシュ）にあれば送らない。鍵は内容の指紋＋プロバイダ＋モデル＋版
   * - **確認を通らずに送る道を作らない。** P-52 は比べられない組が出てから決まるので、
   *   P-37・P-51 が全部処理済みだった回は、最初に送る前にここで確認する
   * - 1回の失敗で全体を止めない（undefined を返し、数えるのは `runTravelCues`）。
   *   待っても直らない失敗を掴んだら、残りは送らない
   */
  async function askTravelCue(
    request: TravelCueAskRequest | IdentityCueAskRequest,
    controller: AbortController,
    report: (message: string) => void
  ): Promise<unknown | undefined> {
    const key =
      request.stage === "distance"
        ? travelDistanceKey
        : request.stage === "sceneMind"
          ? sceneMindKey
          : timeCueKey;
    const cached = cache.get(request.cacheId, key);
    if (cached !== undefined) return cached;
    if (fatalFailure || cancelled) return undefined;
    if (!confirmedToSend) {
      if (
        !(await confirmProviderReachable(provider, "矛盾検知（事実の照合）", model))
      ) {
        cancelled = true;
        return undefined;
      }
      reached = { providerId: provider.id, model };
      // P-53 の送り先は最初の確認の条件に入っているので、ここへ来るのはふつう P-52 だけ。
      // それでも P-53 で来たときに、違う中身を確かめさせない
      const sceneMind = request.stage === "sceneMind";
      const confirmed = await confirmRun(
        sceneMind
          ? `${work.title} の体と心の照合の場面を読み取ります。`
          : `${work.title} の移動の照合の手がかりを読み取ります。`,
        "実行",
        {
          detail: [
            "本文から事実を取り出す段は処理済みです。",
            sceneMind
              ? `心と体の記録の名前を含む本文 ${identityPending}件から、場面ごとに体を動かしている心を AI（${provider.displayName} / ${model}）に読み取らせます。`
              : `場面の頭の時の経過を、最大${travelPlan.timeCue}回 AI（${provider.displayName} / ${model}）に読み取らせます。`,
            sceneMind
              ? "本文も人物の記録も書き換えません。"
              : "送るのは場面の切り替わりの前後の数段落だけです。本文は書き換えません。",
            localAiDestinationLine(provider.id),
            provider.isPaid ? `\n${paidCostLines(provider.displayName).join("\n")}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
          // 取り出しから始まる回と同じ id——「以降は訊かない」の答えを揃える
          remember: { id: "ai.run.checkFactContradictions", ai: confirmAiOf(provider, model) },
          work,
        }
      );
      if (!confirmed) {
        cancelled = true;
        return undefined;
      }
      confirmedToSend = true;
      // この確認は読み取りのAIだけを名乗るので、判定のAIは判定の前に訊く
      confirmedAi = [confirmAiOf(provider, model)];
    }

    const feature =
      request.stage === "distance"
        ? "travel_distance_extract"
        : request.stage === "sceneMind"
          ? "scene_mind_extract"
          : "scene_time_cue";
    travelAsked += 1;
    report(
      `${
        request.stage === "distance"
          ? "本文の距離"
          : request.stage === "sceneMind"
            ? "体と心の場面"
            : "場面の頭の時の手がかり"
      } ${travelAsked}回目`
    );
    try {
      const response = await callWithRateLimitWait(
        () =>
          provider.generate({
            systemPrompt: request.systemPrompt,
            userPrompt: request.userPrompt,
            model,
            temperature: request.temperature,
            maxOutputTokens: resolveOutputTokensForSend(provider.id, model, feature),
            plannedOutputTokens: resolveOutputTokensForPlanning(provider.id, model, feature),
            jsonSchema: request.schema as object,
            disableThinking: true,
            signal: controller.signal,
            meta: { feature, workFolder: work.folderPath },
          }),
        rateLimit,
        rateLimitWaitHooks({
          sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
          report,
          log: log.step,
          position: () => feature,
        })
      );
      if (response.truncated || !response.text.trim()) {
        log.failure("矛盾検知（事実の照合）", {
          段: feature,
          理由: "応答が上限で切り詰められました",
        });
        return undefined;
      }
      const parsed = parseFactJsonObject(response.text);
      if (!parsed) {
        log.failure("矛盾検知（事実の照合）", {
          段: feature,
          理由: "応答を読み取れません",
          応答: responseExcerptForLog(response.text),
        });
        return undefined;
      }
      await cache.set(request.cacheId, key, parsed, {
        stoppedEarly: response.stoppedEarly,
      });
      return parsed;
    } catch (error) {
      if (error instanceof AIError && error.kind === "aborted") return undefined;
      if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
        // まとめ実行の段なら「途中で止まった」と渡す（設計書6.120.7）
        reportStepStopped("factExtract", error, provider.displayName);
        fatalFailure = `${rateLimitGiveUpNote(rateLimit)}${error.message} ${recoveryForAIError(error)}`.trim();
        log.step(`残りの手がかりは読みません: ${fatalFailure}`);
      }
      log.failure("矛盾検知（事実の照合）", {
        段: feature,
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

  /** 候補の両側と、本文から読み取った引用・前後 */
  interface ResolvedSides {
    left: StoryFact;
    right: StoryFact;
    place: FactPlace;
    rightInBody: boolean;
    /** 後ろ側の事実が書かれている本文の行。資料由来なら undefined */
    rightLineText?: string;
    /** その行の前後（行番号つき）。本文が読めなければ空文字 */
    context: string;
  }

  /**
   * 候補から、判定と提案パネルが要るものを一度に引く。
   *
   * **どちらを指すかの判断は `core/` にある**（`candidateSidesOf`）。
   * ここがするのは本文を読むことだけ——判定とパネルで別々に組むと、
   * AIへ見せた引用と作者の画面に出る引用が食い違い、
   * 「AIは何を見て採用したのか」が追えなくなる。
   */
  async function resolveSides(
    candidate: ContradictionCandidate,
    factById: Map<string, StoryFact>
  ): Promise<ResolvedSides | undefined> {
    if (sidesMemo.has(candidate)) return sidesMemo.get(candidate);
    const resolved = await resolveSidesOnce(candidate, factById);
    sidesMemo.set(candidate, resolved);
    return resolved;
  }

  async function resolveSidesOnce(
    candidate: ContradictionCandidate,
    factById: Map<string, StoryFact>
  ): Promise<ResolvedSides | undefined> {
    const sides = candidateSidesOf({ candidate, factById, places: factPlaces });
    if (!sides) {
      // 両側とも資料由来なら**本文の飛び先が無い**ので、いまは出せない
      // （資料どうしの食い違いは `conflicts` が既に作者へ回している）
      log.step(
        `矛盾検知（事実の照合）：本文の場所が無い候補を除外（${candidate.fingerprint}）`
      );
      return undefined;
    }

    const source = await readSource(sides.place.filePath);
    return {
      ...sides,
      // **前側の行を「後ろ側の引用」にしない。** 後ろ側が資料由来のときは
      // ここが前側の場所になっているので、行の本文は渡さない
      rightLineText: sides.rightInBody
        ? lineTextOf(source, sides.place.line)
        : undefined,
      context: source
        ? linesAround(source, sides.place.line, VERIFY_CONTEXT_LINES)
        : "",
    };
  }

  /** 候補を提案パネルの1件に写す */
  function toIssue(
    candidate: ContradictionCandidate,
    sides: ResolvedSides,
    explanation: string | undefined
  ): FactContradictionIssue {
    return buildFactContradictionIssue({
      candidate,
      sides,
      rightLineText: sides.rightLineText,
      explanation,
      reassigned,
      names: nameById,
    });
  }

  /** 1件だけを見て、本当に矛盾かを問い直す（既存の P-12b をそのまま使う） */
  async function verify(input: {
    provider: AIProvider;
    model: string;
    chapterLabel: string;
    context: string;
    issue: ReturnType<typeof buildFactVerifyIssue>;
    knownAt: string;
    /**
     * 文面の種類（`factVerifySourceOf`）。移動の照合なら travel、体と心の照合なら identity、
     * 死亡後の登場なら death、知識の照合なら knowledge
     */
    source: FactVerifySource;
    /** 移動の照合の材料（`travelVerifyMaterialOf`）。ほかの候補なら undefined */
    travel: TravelVerifyMaterial | undefined;
    /** 体と心の照合の材料（`identityVerifyMaterialOf`）。ほかの候補なら undefined */
    identity: IdentityVerifyMaterial | undefined;
    /** 死亡後の登場の材料（`deathVerifyMaterialOf`）。ほかの候補なら undefined */
    death: DeathVerifyMaterial | undefined;
    /** 知識の照合の材料（`knowledgeVerifyMaterialOf`）。ほかの候補なら undefined */
    knowledge: KnowledgeVerifyMaterial | undefined;
    fingerprint: string;
    /** 判定の覚えの鍵（`verifyKeyFor`。判定のAIのもの） */
    cacheKey: ReturnType<typeof verifyKeyFor>;
    controller: AbortController;
    /** レート上限の待ち（中止できる待ち・表示・ログ） */
    waitHooks: RateLimitRetryHooks;
  }): Promise<VerifyOutcome> {
    // 指紋は（型・主語・項目・両側の値）から作るので、同じ食い違いなら
    // 同じ値になる。判定をやり直さずに済む
    const cached = cache.get(input.fingerprint, input.cacheKey);
    if (cached !== undefined) {
      return parseVerifyOutcome(
        typeof cached === "string" ? cached : JSON.stringify(cached)
      );
    }

    try {
      /*
        **判定も、レート上限は示された時間だけ待って同じ1件を送り直す**
        （2026-10-26、さくらの Kimi。矛盾検知の確かめの段と同じ穴）。
        待ちの状態は抽出の段と同じものを使う（合計の上限は「最後に通ってから」）
      */
      const response = await callWithRateLimitWait(
        () =>
          input.provider.generate({
        systemPrompt: CONTRADICTION_VERIFY_SYSTEM_PROMPT,
        userPrompt: buildContradictionVerifyPrompt({
          chapterLabel: input.chapterLabel,
          contextWithLineNumbers: input.context,
          excerpt: input.issue.excerpt,
          settingSays: input.issue.settingSays,
          textSays: input.issue.textSays,
          category: input.issue.category,
          settingKnownAt: input.knownAt,
          source: input.source,
          travel: input.travel,
          identity: input.identity,
          death: input.death,
          knowledge: input.knowledge,
        }),
        model: input.model,
        temperature: CONTRADICTION_VERIFY_TEMPERATURE,
        maxOutputTokens: resolveOutputTokensForSend(
          input.provider.id,
          input.model,
          "fact_contradiction_verify"
        ),
        plannedOutputTokens: resolveOutputTokensForPlanning(
          input.provider.id,
          input.model,
          "fact_contradiction_verify"
        ),
        jsonSchema: CONTRADICTION_VERIFY_SCHEMA as unknown as object,
        disableThinking: true,
        signal: input.controller.signal,
        meta: {
          feature: "fact_contradiction_verify",
          workFolder: work.folderPath,
        },
          }),
        rateLimit,
        input.waitHooks
      );

      if (response.truncated || !response.text.trim()) {
        return undecidedOutcome("応答が切り詰められました");
      }
      await cache.set(input.fingerprint, input.cacheKey, response.text, {
        stoppedEarly: response.stoppedEarly,
      });
      return parseVerifyOutcome(response.text);
    } catch (error) {
      if (error instanceof AIError && error.kind === "aborted") {
        return undecidedOutcome("取りやめました");
      }
      // **判定できなかったら通す。** 通信の失敗で本物の候補を消さない
      log.failure("矛盾の判定（事実の照合）", {
        引用: input.issue.excerpt.slice(0, 40),
        詳細: error instanceof Error ? error.message : String(error),
      });
      return undecidedOutcome("判定できませんでした");
    }
  }
}

/**
 * 人物レコードを読む。
 *
 * **読めなくても止めない。** 資料は「あれば混ぜる」材料で、事実そのものは
 * 本文から抜ける。ここで止めると、資料の壊れた1件で機能ごと使えなくなる。
 */
async function loadCharacters(work: WorkEntry) {
  try {
    const loaded = await new CharacterStore(work).loadAll();
    // モブは資料が薄く、対応表を太らせるだけなので外す（P-12 と揃える）
    return loaded.characters.filter((character) => !character.isMob);
  } catch (error) {
    logFailure("矛盾検知（事実の照合）：人物の読み込み", {
      詳細: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/**
 * 場所の記録を読む。
 *
 * **読めなくても止めない。** 場所は移動の照合の材料で、無ければ移動の照合を
 * しないだけである（完了報告に「表が0組」と出る）。壊れた1件は直さずに飛ばす
 * （`loadAll` が読めたものだけを返す）。
 */
async function loadLocations(work: WorkEntry): Promise<Location[]> {
  try {
    const loaded = await createLocationStore(work).loadAll();
    for (const error of loaded.errors) {
      logFailure("矛盾検知（事実の照合）：場所の読み込み", {
        ファイル: error.file,
        詳細: error.message,
      });
    }
    return loaded.records;
  } catch (error) {
    logFailure("矛盾検知（事実の照合）：場所の読み込み", {
      詳細: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/**
 * 本文を1回だけ読む口を作る。判定は同じファイルを何度も引く。
 *
 * **実行のたびに新しく作る。** モジュールに置いたままにすると、作者が
 * 本文を直しても前の実行で読んだ中身を引き続けることになる。
 */
function createSourceReader(): (
  filePath: string
) => Promise<string | undefined> {
  const cache = new Map<string, string | undefined>();
  return async (filePath) => {
    if (cache.has(filePath)) return cache.get(filePath);
    let text: string | undefined;
    try {
      text = (await readTextFile(filePath)).text;
    } catch {
      // 読めなければ前後の文脈なしで判定する（候補ごと捨てるよりよい）
      text = undefined;
    }
    cache.set(filePath, text);
    return text;
  };
}


