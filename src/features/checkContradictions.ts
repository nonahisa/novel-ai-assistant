import { confirmAiOf } from "../core/confirmMemory";
import { noBodyNotice } from "../core/unreadableFolders";
import { reportStepStopped } from "../core/suiteAiSignals";
import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import type { WorkEntry } from "../models/types";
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
import {
  describeChunkScope,
  halveMergedChunk,
  locateChunkLine,
  splitMergedChunk,
  withLineNumbers,
  type Chunk,
} from "../core/chunker";
import { isLocalProviderId } from "../core/localProviders";
import {
  describeWholeReadConsent,
  WHOLE_READ_CONSENT_LABEL,
} from "../core/wholeReadConsent";
import { ChunkCache, type CacheKeyBase } from "../core/chunkCache";
import { measureParts } from "../core/usageLog";
import {
  capabilityCacheTag,
  capabilityProfile,
  contradictionSpeechCheck,
  describeCapability,
  describeContradictionCapabilityForAuthor,
  describeSpeechCheckSkipped,
} from "../ai/capability";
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
import {
  buildFutureFacts,
  describeFutureKnownAt,
  type FutureFactEntry,
  type FutureFactsList,
} from "../core/contradictionFutureFacts";
import {
  buildContradictionTermIndex,
  carryOverBodyText,
  createContradictionMaterial,
  describeMissedCharacters,
  mergeMissedCharactersByEpisode,
  promptVersionWithAsOfChanges,
  promptVersionWithAsOfWorld,
  promptVersionWithCarryOver,
  promptVersionWithNarrator,
  promptVersionWithStoryDates,
  CARRY_OVER_DEFAULT_CHAPTERS,
  type CarryOverBody,
  type CarryOverResult,
  type MissedCharacters,
  type MissedCharactersInChunk,
  type RelevantOptions,
  type RelevantSettings,
} from "../core/contradictionMaterial";
import {
  buildStoryDateSources,
  describeStoryDates,
  readStoryDates,
  type StoryDate,
} from "../core/storyCalendar";
import { CharacterStore } from "../core/characterStore";
import {
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../core/abilityStore";
import { SynopsisStore } from "../core/synopsisStore";
import { settingsFingerprint } from "../core/settingsSummary";
import { worldviewMaxChars } from "../core/worldviewSelect";
import {
  buildPastScenes,
  pastSceneMaxChars,
  promptVersionWithPastScenes,
  type PastSceneIndex,
  type PastSceneSemantic,
} from "../core/pastSceneSelect";
// 過去の場面の抜粋と検証の段の組み立ては、MCP と同じものを通す（2026-09-26）
import {
  appendVerifyNote,
  buildContradictionPastSceneIndex,
  buildContradictionVerifyUserPrompt,
  futureVerifyMaterial,
  contradictionVerifyCacheSource,
  contradictionVerifyPromptVersion,
  describeKnownAt,
  knownAtScopeOf,
  selectContradictionPastScenes,
} from "../core/contradictionAssembly";
import {
  checkVectorsNote,
  describeVectorUnavailable,
  openCheckVectors,
} from "./vectorSearch";
import { loadExcerptSources } from "../core/manuscriptSources";
import type { ExcerptSource } from "../core/mentionExcerpts";
import {
  buildContradictionCheckPrompt,
  CONTRADICTION_CATEGORIES,
  CONTRADICTION_CHECK_SCHEMA,
  CONTRADICTION_CHECK_SYSTEM_PROMPT,
  CONTRADICTION_CHECK_SYSTEM_PROMPT_STRICT,
  CONTRADICTION_CHECK_TEMPERATURE,
  CONTRADICTION_CHECK_VERSION,
  CONTRADICTION_TOM_TOOLS,
  LIGHT_CATEGORIES,
  contradictionFuturePromptVersion,
  replyToContradictionToolCall,
  type ContradictionCategory,
} from "../prompts/contradictionCheck";
import {
  CONTRADICTION_VERIFY_SCHEMA,
  CONTRADICTION_VERIFY_SYSTEM_PROMPT,
  CONTRADICTION_VERIFY_TEMPERATURE,
  type VerifyRejectReason,
} from "../prompts/contradictionVerify";
import {
  describeVerifyResults,
  parseVerifyOutcome,
  keepWithdrawnSpeechAsLow,
  undecidedOutcome,
  type VerifyOutcome,
} from "../core/contradictionVerifyValidation";
import { buildKnownAtIndex,
  contradictionKey,
  parseContradictionResult,
  sortContradictions,
  validateContradictions,
  type AcceptedContradiction,
  type KnownAtScope,
} from "../core/contradictionValidation";
import {
  startRunEta,
  withCancellableProgress,
  type CheckProgress,
} from "../views/progress";
import { estimateRunTimeText, lookupCallSpeeds } from "../ai/runTimeEstimate";
import {
  describeSendVolume,
  describeSentAgainstPlanned,
  type PlannedSendTotal,
} from "../core/sendVolume";
import {
  mustConfirmBeforeSending,
  planContradictionSends,
} from "../core/contradictionSendPlan";
import type { SuiteAwareOptions } from "../core/proofreadingSuite";
import { withAiTurn } from "./aiTurn";
import { concurrentChunksFor, runOrderedQueue } from "../core/parallelChunks";
import { confirmProviderReachable } from "./aiConnectivity";
import { paidCostLines } from "../core/paidUsageNotice";
import {
  logFailure,
  responseExcerptForLog,
  useLogFile,
  workLog,
} from "../core/logger";
// 落とした理由の内訳は、通知ではなく操作ログへ残す（設計書6.8）
import { summarizeReasons } from "../core/checkRunCounts";
import { hashText } from "../core/textFile";
import { confirmRun } from "../views/notify";
import { findAction } from "../core/actionTree";
import { cancelItem } from "../views/dialogs";
import { localAiDestinationLine } from "./localAiDestination";

/**
 * 矛盾検知（P-12、設計書6.10.1）。
 *
 * 既に作った設定資料を「正」として本文と突き合わせる。ただし
 * **設定側が古い・誤っていることがある**（抽出はAIがやっており、
 * 作者が直していない項目も多い）。したがって、
 *
 * - **何も自動で直さない。** 誤字脱字と違い、どちらが正しいかは作者にしか決められない
 * - 指摘は「設定ではこう／本文ではこう」を並べるだけにする
 * - 解決の道を2つ出す（本文を直す／設定を直す）
 *
 * **設定が無い作品では実行しない。** 照らし合わせる相手が無いのに
 * AIへ投げると、本文だけを見て「矛盾していそうなこと」を作り出す。
 */

/**
 * 設定資料が無いときに言う次の一手。**名前はメニューの項目から引く**（作者の判断
 * 2026-11-01）。「設定資料をまとめて抽出」と書いていたが、メニューの名前は
 * 「一括抽出」で、その名前では見つからない。写すと名前を変えた日に片方だけ古くなる
 */
export function extractSettingsHint(): string {
  const label = findAction("novelai.extractSettings")?.label ?? "一括抽出";
  return `先に「${label}」を実行してください。`;
}

/**
 * 「まとめたせいで入り切らなかった。分けて試し直す」の印。
 *
 * **`undefined`（この本文は飛ばす）と区別する。** 同じ値にすると、
 * 切り詰められたチャンクが黙って捨てられる。
 */
const RETRY_SMALLER = Symbol("retry-smaller");

export interface ContradictionRunResult {
  issues: AcceptedContradiction[];
  /** 本文に無い引用など、弾いた件数 */
  rejectedCount: number;
  /** 応答が読めなかったチャンク数 */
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
  cancelled: boolean;
  /** 処理したチャンク数 */
  processedChunks: number;
  /**
   * 検証で何件を取り下げたか（設計書6.10.5）。
   *
   * **黙って消さない。** 内訳が見えないと、指摘が少ないのが
   * 「本当に無い」のか「消しすぎている」のか作者に分からない。
   */
  verifyNote: string;
  /**
   * **突き合わせなかった人物があることの断り**（設計書6.10.6）。
   * 落ちた話が無ければ空文字。
   *
   * **穴は塞がない。塞がずに、落としたことを言う。** 材料が落ちても結果は
   * 「矛盾なし」と出るので、これが無いと作者には**突き合わせていないのか、
   * 突き合わせて問題が無かったのか**が区別できない。誰を落としたかの詳細は
   * 操作ログ（`logStep`）にある。
   */
  missedNote: string;
  /**
   * **台詞の口調を照らさなかったことの断り**（P-12 1.9、2026-09-26）。
   * 口調の指示を送った回は空文字。
   *
   * 小さいモデルには口調の指示を送らないので、口調の食い違いは結果に出ない。
   * これが無いと作者には「口調は合っていた」と見える（`missedNote` と同じ考え方）。
   * 判定はプロンプトへ送る側と同じ `contradictionSpeechCheck` を通す。
   */
  speechNote: string;
}

export interface CheckContradictionsOptions extends SuiteAwareOptions {
  /** 話を絞る。指定しなければ作品全体 */
  filePaths?: string[];
  /**
   * 本文を読む段の進み具合の届け先（作者の報告、2026-08-29）。
   *
   * 検証の段は `onVerifyProgress` へ**別に**届ける。数え方（見つけた指摘の
   * 件数）も分母も違うので、同じ札の下へ流すと数が戻って見える。
   */
  onProgress?: CheckProgress;
  /**
   * 検証の段（設計書6.10.5）の進み具合の届け先。単位は「件」。
   *
   * 当初はここを流しておらず、本文を読み終えたあと提案パネルの進みが
   * 「12/12チャンク」で止まったまま検証が続く形だった。検証はAIを
   * 指摘1件につき1回呼ぶので、件数が多いと**止まって見える時間が長い**。
   * 別の札（「検出した矛盾を検証」）で件数を流す
   */
  onVerifyProgress?: CheckProgress;
  /**
   * 前の話を何話ぶん引き継いで人物を探すか（設計書6.10.6）。
   *
   * **既定は `CARRY_OVER_DEFAULT_CHAPTERS`（2話）。** 一人称で語る主人公は
   * 自分の名前を言わないので、その話では主人公の設定が材料に1つも載らない
   * ——直前の話の本文も索引にかければ拾える。0.70.5 で測るための口として
   * 足し、**測ってから 0.73.3 で既定にした**（6.102「測ってから言う」）。
   * 値を変える口は MCP の `options.carryOver`。
   */
  carryOverChapters?: number;
  /**
   * 読み方（作者の裁定 A3⑤、2026-09-23。設計書6.10.7）。**既定は分けて読む**
   * （これまでどおり）。まるごと読むのは、押したときに作者が選んだときだけ
   * （`pickContradictionReadMode`）。まとめ実行からは来ない。
   */
  readMode?: ContradictionReadMode;
}

/** 矛盾検知の読み方 */
export type ContradictionReadMode = "chunked" | "whole";

/**
 * 押したときに出す、読み方の選択肢（A3⑤）。**先頭は分けて読む**——これまで
 * どおりの形を、何も考えずに選べる位置に置く。
 *
 * 作者の問い「全量読み込みの同意がなくても実行可能な状態になるということ
 * でしょうか？」への答えが、この2つが**並んでいる**ことである——分けて読む
 * 矛盾検知はそのまま残り、まるごと読むのは別の選択肢。
 */
export const CONTRADICTION_READ_MODE_CHOICES: ReadonlyArray<{
  readonly mode: ContradictionReadMode;
  readonly label: string;
  /** 名前で足りないこと（外へ送る注意）があるものだけ。説明の行は置かない（設計書6.82.1） */
  readonly detail?: string;
}> = [
  {
    mode: "chunked",
    label: "分けて読む（これまでどおり）",
  },
  {
    mode: "whole",
    label: "まるごと読む",
    detail: "クラウドのAIでは本文がまるごと外へ出るので、毎回確かめます。",
  },
];

/**
 * 読み方を訊く（A4 の裁定どおり、画面上部の選択窓で）。取りやめたら undefined。
 */
export async function pickContradictionReadMode(): Promise<
  ContradictionReadMode | undefined
> {
  const picked = await showQuickPickKeepingFocus(
    [
      ...CONTRADICTION_READ_MODE_CHOICES.map((choice) => ({
        label: choice.label,
        detail: choice.detail,
        mode: choice.mode,
      })),
      cancelItem("取りやめる"),
    ],
    {
      title: "矛盾検知：読み方を選ぶ",
      placeHolder: "どちらで読みますか",
      ignoreFocusOut: true,
    }
  );
  if (!picked || !("mode" in picked)) return undefined;
  return picked.mode;
}

/**
 * 矛盾検知で、何と何を突き合わせるか（作者の裁定 A7・計画 C1、2026-09-23）。
 *
 * - `both`：設定との照合（P-12）のあと、話どうしの照合（6.88）
 * - `settings`：設定資料と本文の照合だけ
 * - `facts`：本文から取り出した事実どうしの照合だけ
 */
export type ContradictionRoute = "both" | "settings" | "facts";

/**
 * 押したときに出す、突き合わせ方の選択肢。**先頭は両方**——入口を1つに
 * まとめた目的が「どちらを押せばよいか作者に決めさせない」ことなので、
 * 何も考えずに選べる位置に両方を置く。
 *
 * **確認が2回出ることを先に言う。** 両方はAIを2回に分けて呼び、それぞれ
 * 走る前に処理量の確認が出る。時間と料金は2つの足し算になる。
 */
export const CONTRADICTION_ROUTE_CHOICES: ReadonlyArray<{
  readonly route: ContradictionRoute;
  readonly label: string;
}> = [
  // 説明の行は置かない（設計書6.82.1）。「両方」を先頭に、1つずつをその下に並べる。
  // 両方は走る前の確認が2回出て、料金はそこで見える
  {
    route: "both",
    label: "両方（設定との照合 → 話どうしの照合）",
  },
  {
    route: "settings",
    label: "設定との照合だけ",
  },
  {
    route: "facts",
    label: "話どうしの照合だけ",
  },
];

/** 突き合わせ方を訊く。取りやめたら undefined */
export async function pickContradictionRoute(): Promise<
  ContradictionRoute | undefined
> {
  const picked = await showQuickPickKeepingFocus(
    [
      ...CONTRADICTION_ROUTE_CHOICES.map((choice) => ({
        label: choice.label,
        route: choice.route,
      })),
      cancelItem("取りやめる"),
    ],
    {
      title: "矛盾検知：何と何を突き合わせるか",
      placeHolder: "どれを実行しますか",
      ignoreFocusOut: true,
    }
  );
  if (!picked || !("route" in picked)) return undefined;
  return picked.route;
}

export async function checkContradictions(
  work: WorkEntry,
  registry: AIRegistry,
  options: CheckContradictionsOptions = {}
): Promise<ContradictionRunResult | undefined> {
  useLogFile(work.folderPath);
  // 以後の行はこの作品のログへ書き続ける（AIを待つあいだに別の作品の画面が
  // 開かれても紛れない。`workLog` の説明、2026-10-10 の実機）
  const log = workLog(work.folderPath);

  const resolved = await ensureConfigured(registry, "contradiction");
  if (!resolved) return undefined;
  /** まるごと読むか（A3⑤）。区切り方と確認と、切り詰められたときの戻し方が変わる */
  const wholeRead = options.readMode === "whole";

  // **モデルの情報を先に1回だけ引く。** チャンクの大きさも、観点の絞りも、
  // 世界観に回してよい字数も、すべてここから決まる（設計書6.27.10）。
  // 2回引くと、2回の結果が食い違ったときにどちらで動いたのか分からなくなる。
  //
  // **取れなければ止める。** 以前はここで `?? 8192` へ黙って落ちており、
  // 131,072のモデルでもチャンクが1,500字になってキャッシュが全滅していた
  const info = await resolveModelInfoOrWarn({
    registry,
    feature: "contradiction",
    provider: resolved.provider,
    model: resolved.model,
    actionLabel: "矛盾検知",
  });
  if (!info) return undefined;
  const tier = info.tier;

  // 地力の足りないモデルには観点を絞って渡す（設計書6.28）。
  // **鍵より先に決める。** 観点が変われば答えも変わるので、
  // 鍵にも反映しなければ古い結果が再利用される
  //
  // **パラメータ数も渡す**（設計書6.10.8）。矛盾検知の抑制は、観点の絞りとは
  // 別の境目（20B）で決まる——ティアでは代わりにならない
  const capabilityInput = {
    tier,
    providerId: resolved.provider.id,
    parameterSize: info.parameterSize,
  };
  const capability = capabilityProfile(capabilityInput);
  /*
    **小さいモデルには、抑制を残した版を送る**（設計書6.10.8）。

    1.6 でゆるめて得をしたのは 26b 以上だけで、`e4b` と `12b` では
    当たりが増えないまま誤検出だけ増えた。**「疑わしい」の線引きは、
    モデルの大きさと一対**なので、大きさで送り分ける。
  */
  const systemPrompt = capability.suppressUncertainContradictions
    ? CONTRADICTION_CHECK_SYSTEM_PROMPT_STRICT
    : CONTRADICTION_CHECK_SYSTEM_PROMPT;
  // **口調の指示も、抑制版と一対で外す**（P-12 1.9）。小さいモデルは
  // 口調の指示で余計な指摘が増え、答え付きの台の当たりが減った。
  // 判定は結果の断り（`speechNote`）と同じ関数を通す
  const speechCheck = contradictionSpeechCheck(
    capability.suppressUncertainContradictions
  );
  // 地力の足りないモデルでは観点を絞る。1回の負荷を下げないと検出漏れが増える
  const categories: readonly ContradictionCategory[] =
    capability.narrowContradictionCategories
      ? LIGHT_CATEGORIES
      : CONTRADICTION_CATEGORIES;

  // **参照資料の上限は、モデルの上限に対する割合で決める**（設計書6.27.10）。
  // 固定30,000字のままだと、32kのモデルでは本文を1文字も足さないうちに溢れる
  const material = await collectSettings(
    work,
    worldviewMaxChars(info.contextWindow),
    options
  );
  if (!material) return undefined;
  // 下の入れ子の関数では、上の `if (!material) return` による絞り込みが
  // 効かない（関数宣言は巻き上がるので、絞り込みの前に呼ばれうるとみなされる）。
  // **ここで束ねる。** 過去の場面を引く関数が、鍵を決める段（＝下の
  // `settings` の宣言より前）から呼ばれるので、束ねる場所も前へ出してある
  const settings = material;

  // **本文を空にしてプロンプトを組み、その字数を固定費とする。**
  // 見込みの定数を置くと、プロンプトの改訂に置いていかれて必ず追い越される。
  //
  // 人物・場所はチャンクに出てきた名前だけを載せるので、**切る前には
  // 測れない**。測れる分（指示＋世界観の見込み）をここで引き、測れない分は
  // 送る直前の関所（`ai/contextGuard.ts`）と、逃げ道（`chunkRetry.ts`）が受ける
  const overheadChars =
    // **実際に送るほうで測る。** 抑制を残した版は少し短いので、
    // 送らない版の長さで見込むと固定費が実際とずれる
    systemPrompt.length +
    buildContradictionCheckPrompt({
      chapterLabel: "",
      chunkTextWithLineNumbers: "",
      characterDetails: "",
      locationDetails: "",
      worldviewSummary: "",
      previousSynopses: "",
      categories,
      futureFacts: "",
      speechCheck,
    }).length +
    material.referenceBudgetChars;

  // **応答の見込みに実測を使う**（設計書6.65.16の2）
  const outputTuning = { providerId: resolved.provider.id, model: resolved.model };
  /*
    **`contradiction_check` の実測で通す**（設計書6.77の第3段）。

    この1組を、本体（過去向き）と未来向きの**両方**が使う——同じ
    `generate` 呼び出しで、記録の名前だけが `mode` で変わるためである。
    計画（チャンクの大きさ）は走り始めに1回しか決められないので、
    ここで向きごとに変えると**計画と関所が食い違う**（まさに直している
    ことをやり直すことになる）。実測では本体10,229・未来8,570で、
    **大きいほうが本体**なので、本体で通せば未来側が足りなくなることは無い。
  */
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    outputTuning.providerId,
    outputTuning.model,
    "contradiction_check"
  );
  // **場所の確保（上）と、実際に送る上限（下）は別物である**（設計書6.77の
  // 第2段）。上を上限として送ると、測っていないモデルでは上限が設定値の
  // 半分になり、長い応答が途中で切れる
  const sendOutputTokens = resolveOutputTokensForSend(
    outputTuning.providerId,
    outputTuning.model,
    "contradiction_check"
  );
  /*
    **検証は別に見込む**（設計書6.77の第3段）。指摘1件ごとに1回呼ぶ短い
    仕事で、実測は本体の4分の1（2,459 対 10,229）である。本体の見込みを
    そのまま使うと、要らない席を4倍空けたまま何十回も呼ぶことになる。
  */
  const verifyPlannedOutputTokens = resolveOutputTokensForPlanning(
    outputTuning.providerId,
    outputTuning.model,
    "contradiction_verify"
  );
  const verifySendOutputTokens = resolveOutputTokensForSend(
    outputTuning.providerId,
    outputTuning.model,
    "contradiction_verify"
  );
  const tasks = await collectManuscriptChunks({
    work,
    info,
    options,
    fixedCost: { overheadChars, outputTokens: plannedOutputTokens },
    // 機能名を添えると、待ち時間の上限に収まる大きさにもする（2026-09-23）
    outputTuning: { ...outputTuning, feature: "contradiction_check" },
    logLabel: "矛盾検知",
    /*
      **まるごと読むときは、文脈長と出力の上限から区切る**（A3⑤）。

      区切りは話の切れ目に落ちる。**区切りのあいだで持ち越すのは、分けて
      読むときと同じ材料だけ**——前の話までのあらすじ（【これまでの経緯】）、
      名前の出る過去の場面の抜粋（6.74）、直前2話の人物（6.10.6）、その時点の
      設定資料。**前の区切りで出た指摘は持ち越さない**（検証を通る前の指摘を
      次の前提にすると、誤りが連鎖する）。
    */
    wholeRead,
  });
  const { chunks, chapterLabelByFile, chunkNote, unreadableEpisodes } = tasks;
  if (chunks.length === 0) {
    vscode.window.showWarningMessage(noBodyNotice("矛盾を検知していません", unreadableEpisodes, "検知できる本文がありませんでした。"));
    return undefined;
  }

  // **過去の関連場面の索引を、ここで1回だけ作る**（設計書6.74）。
  // チャンクごとに全話を読み直すと、作品の大きさぶんだけ二乗で効く。
  //
  // **チャンクの割当（`overheadChars`）には足していない。** 人物・場所の
  // 設定と同じく、チャンクに出た名前しだいで量が変わる材料なので、
  // 切る前には測れない。入るかどうかは送る直前の関所（`ai/contextGuard.ts`）と
  // 逃げ道（`chunkRetry.ts`）が受ける——ここで見込みを足すと、抜粋が0件の
  // 作品まで本文の割当が痩せ、チャンクの切れ目が変わってキャッシュが飛ぶ
  const pastSceneBudget = pastSceneMaxChars(info.contextWindow);
  // **全話の本文はここで1回だけ読む。** 過去の場面の索引（6.74）と、
  // 前の話の本文（6.10.6）が同じものを見る
  const episodeSources = await collectEpisodeSources(work);
  // **渡りうるときだけ組む**（0.32.6のレビュー）。合本（1ファイルに全話）の
  // 作品では、全チャンクが合本の最小話数を名乗るので抜粋は必ず0件になる。
  // それでも索引を組み、確認ダイアログでは「渡します」と告げていた
  /*
    **意味の近い前の場面も渡すか**（設計書6.19.10。作者の依頼 2026-09-23 の2）。

    作者が「検知にもベクトル検索を使う」を入れ、索引が本文に追いついている
    ときだけ。**切のとき（既定）は `off` で、抜粋も鍵もこれまでと1文字も
    変わらない。** 索引のベクトルだけを使い、Ollama は呼ばない
    （`openCheckVectors` の注釈）。
  */
  const checkVectors = await openCheckVectors(
    work,
    buildPastScenes(episodeSources).map((scene) => scene.hash)
  );
  const pastSceneIndex = collectPastScenes(
    episodeSources,
    chunks.map((chunk) => chunk.chapterStart),
    checkVectors.kind === "on" ? { lookup: checkVectors.lookup } : undefined
  );
  /** 名前で入った場面・意味で入った場面の数（終わりの記録に出す） */
  const pastSceneTally = { byName: 0, byMeaning: 0, chunksWithMeaning: 0 };
  /** チャンクごとの抜粋。鍵を決めるときと送るときで、同じものを使う */
  const pastSceneByChunk = new Map<string, string>();

  /*
    **前の話の本文**（設計書6.10.6）。2つの用途で使う。

    1. 引き継ぎ（`carryOverChapters`）——**材料へ人物を足す**。既定は2話
       （0.73.3。作者の裁定）
    2. **落としたことを言う**——直前の1話だけを見て、「物語の流れでは居る
       はずなのに、この話の材料から落ちた人物」を数える。**材料は変えない**

    2 は既定でも要るので、本文は必ず要る。**読むのは1回だけ**——
    `collectPastScenes` と同じものを見るので、分けて読むと話数ぶんの
    ファイルを二度読むことになる。
  */
  const carryOverChapters =
    options.carryOverChapters ?? CARRY_OVER_DEFAULT_CHAPTERS;
  const carryOverBodies = carryOverBodiesOf(episodeSources);
  /*
    **作中の日付**（設計書6.10.9）。**作品ぜんぶで1回だけ読む。**

    本文とあらすじに書かれた「十月三日」のような表記をコードで読み取り、
    日数の差まで数えておく——**引き算はAIにさせない**（26bでも27bでも
    3回とも見逃した仕込みがある）。読み取れなければ空の並びで、
    これまでと1文字も変わらない材料が送られる。
  */
  const storyDates: StoryDate[] = readStoryDates(
    buildStoryDateSources(settings.synopsisTexts, carryOverBodies)
  );
  /** チャンクごとの日付の欄。鍵を決めるときと送るときで、同じものを使う */
  const storyDatesByChunk = new Map<string, string>();
  /** チャンクごとの引き継ぎ。鍵を決めるときと送るときで、同じものを使う */
  const carryOverByChunk = new Map<string, CarryOverResult>();
  /** チャンクごとの「直前の1話」。**材料には入らない**（数えるためだけ） */
  const previousBodyByChunk = new Map<string, string>();
  /**
   * チャンクごとの材料。**鍵を決めるときと送るときで、同じものを使う**
   * （`pastScenesFor`・`carryOverFor` と同じ理由）。
   *
   * 語り手（設計書6.10.6）が鍵にも文面にも効くようになったので、両方から
   * 材料が要る——チャンクごとに二度組むと、作品の大きさぶんだけ無駄に効く
   */
  const materialByChunk = new Map<string, RelevantSettings>();

  // **設定が変われば、同じ本文でも答えが変わる。**
  // 材料のハッシュをキャッシュの鍵へ入れないと、設定を直したのに
  // 古い指摘が出続ける
  const cache = new ChunkCache(work);
  await cache.load();
  const cacheKeyBase = {
    feature: "contradiction_check",
    // 絞らないときは印が空になるので、`high` のモデルの鍵はこれまでと
    // 同じままになる（有料AIで処理済みのキャッシュを飛ばさない）
    promptVersion:
      `${CONTRADICTION_CHECK_VERSION}:` +
      `${capabilityCacheTag(capability, "contradiction")}${material.fingerprint}`,
    providerId: resolved.provider.id,
    model: resolved.model,
  };

  // **向きが違えば答えも違う。** 同じ鍵に入れると、片方が他方を上書きする
  // 【あとの話で判明する事実】の欄は future にしか出ないので、その版はこちらの鍵にだけ
  // 入れる（本命の処理済みを道連れにしない。`contradictionFuturePromptVersion`）
  const futureKeyBase = {
    ...cacheKeyBase,
    promptVersion: contradictionFuturePromptVersion(cacheKeyBase.promptVersion),
    feature: "contradiction_future",
  };
  // 検証は別のプロンプトなので、版も別に持つ。
  // **出どころ（本命／あとで判明する事実）ごとに分ける**（P-12b 1.3）——future へは
  // 文面が違う。本命の鍵は 1.2 のときと1文字も変わらない
  const verifyKeyBaseFor = (source: "settled" | "future") => ({
    feature: "contradiction_verify",
    // 検証のプロンプトは観点で変わらないので、観点の印は混ぜない。
    // **抑制の印だけは混ぜる**（P-12b 1.1 の抑制版、裁定⑧）——小さいモデルへは文面が違う
    promptVersion: contradictionVerifyPromptVersion(
      capability.suppressUncertainContradictions,
      material.fingerprint,
      source
    ),
    providerId: resolved.provider.id,
    model: resolved.model,
  });
  const verifyKeyBases = {
    settled: verifyKeyBaseFor("settled"),
    future: verifyKeyBaseFor("future"),
  };

  // **鍵は渡す抜粋ごとに変える**（設計書6.74）。過去の話を書き直したら、
  // 同じチャンクでも答えが変わりうる（settingsFingerprint と同じ理屈）
  const pending = chunks.filter(
    (chunk) => !cache.get(chunk.hash, keyWithPastScenes(cacheKeyBase, chunk))
  );
  /**
   * 確認で示した送る量（全呼び出しの合計）。送り終えたら、実際に送った量と
   * 並べて操作ログへ残す。確認を出さない回（送るものが無い）は undefined
   */
  let plannedTotal: PlannedSendTotal | undefined;
  /** 実際に送った字数と回数（検出の段。検証の段は別に数えない） */
  let sentChars = 0;
  let sentCalls = 0;

  /*
    **送る予定の一覧を、確認の前に作る**（A3①、2026-09-23）。

    本文と一緒に送る設定資料や、引き継ぎ（`carryOver`。既定2話）で増えた
    人物も含めて数えるため、送るときと同じ組み立て（`promptFor`）で
    プロンプトを組んで字数を取る。照らし合わせる相手が無い区切りは送らない。

    **「あとで判明する事実」との突き合わせも積む**（ノートPCの実機、
    0.76.1、2026-09-23）。同じ本文をもう一度送る2回目の呼び出しで、
    ここを本命だけで数えていたので、まるごと読むときの同意画面に
    「送る量: 約63,420字」（本命だけ）と、同意の文面が自分で足した
    「約127,986字」（2回ぶん）が並んだ。**確認に出す量は、時間の見積もりも
    同意の文面も、すべてこの一覧から数える。**

    **確認を出すかどうかも、この一覧で決める**（2026-09-23）。以前は
    「処理済みでない本命の件数」で決めていたので、本命が全部処理済みで
    2回目だけが残っている状態（前回2回目の途中で中止したときなど）では、
    確認もクラウドの同意も出さないまま2回目を送っていた。作者の決まり
    ——**確認を通らずに送る道があってはならない**。
  */
  const sendPlan = planContradictionSends(chunks, {
    // 輪の中の `cached ?? ask(...)` と同じ判定にする（null も「無い」扱い）
    settledCached: (chunk) =>
      cache.get(chunk.hash, keyWithPastScenes(cacheKeyBase, chunk)) != null,
    futureCached: (chunk) => cache.get(chunk.hash, futureKeyBase) != null,
    settledChars: (chunk) => {
      const built = promptFor(chunk, "settled");
      return built ? sendCharsOf(built) : undefined;
    },
    futureChars: (chunk) => {
      const facts = settings.futureFactsFor(chunk.text, chunk.chapterStart).text;
      if (!facts) return undefined;
      const built = promptFor(chunk, "future", facts);
      return built ? sendCharsOf(built) : undefined;
    },
  });
  /*
    **検証だけが残っている指摘も数える**（同じ穴の別の口、2026-09-23）。

    検証（1件ずつの問い直し。設計書6.10.5）も別のキャッシュを持つ。本文を
    読む段が全部処理済みでも、前回検証の途中で中止した・検証の応答が
    切り詰められた（決めかねた答えは覚えない）ときは、今回その指摘の検証を
    送る。これも確認を通す。
  */
  const pendingVerifies = countPendingVerifies();
  /**
   * まるごと読み、しかもクラウドへ**本文を**送るか（同意を取る）。
   *
   * 本文を読む段を1回も送らず、検証だけを送る回は同意を取らない——検証が
   * 送るのは指摘の前後の数行で、本文はまるごと出ない。それでも確認は出す
   */
  const cloudWhole =
    wholeRead &&
    !isLocalProviderId(resolved.provider.id) &&
    sendPlan.sends.length > 0;
  if (mustConfirmBeforeSending(sendPlan, pendingVerifies)) {
    // **モデル名を渡す。** LM Studioをこの場から起こしたとき、
    // 起こした直後に読み込ませるために要る（`aiConnectivity.ts`）
    if (
      !(await confirmProviderReachable(
        resolved.provider,
        "矛盾検知",
        resolved.model
      ))
    ) {
      return undefined;
    }
    // 本文を読む段を送らない回（検証だけ）は、送る量の合計を出さない
    // （0字と並べると、何も送らないように読める）
    plannedTotal = sendPlan.sends.length > 0 ? sendPlan.total : undefined;
    const sendChars = sendPlan.sends.map((send) => send.chars);
    const futureOnly = sendPlan.chunkCount - sendPlan.settled.length;
    const detail = [
      sendPlan.chunkCount > 0
        ? `${chunks.length}チャンク中 ${sendPlan.chunkCount}件を処理します` +
          `（処理済み ${chunks.length - sendPlan.chunkCount}件はスキップ）。`
        : `${chunks.length}チャンクとも、本文を読む段は処理済みです。`,
      // **本命が処理済みで、2回目だけを送る区切りがあることを黙らない。**
      // 「処理済み」と数えた区切りの本文が、もう一度送られる
      futureOnly > 0
        ? `うち${futureOnly}件は、「あとで判明する事実」との突き合わせだけを送ります。`
        : "",
      pendingVerifies > 0
        ? `処理済みの区切りで見つかっていた指摘${pendingVerifies}件の検証も行います` +
          "（1件ずつ、前後の数行を送ります）。"
        : "",
      // **どれくらいかかるかを先に出す**（設計書6.8.19）。219話では
      // 6時間規模になるので、「夜に回すか、いま回すか」を決める材料が要る
      sendChars.length > 0
        ? estimateRunTimeText({
            providerId: resolved.provider.id,
            model: resolved.model,
            feature: "contradiction_check",
            // **呼ぶ回数で数える**（2回目の突き合わせを含む）。送る量と同じ一覧
            count: sendChars.length,
            // 送るぶんそのもの（指示・設定資料・本文）。読み込みの時間を足す（設計書6.8.19）
            inputChars: sendChars,
          })
        : "",
      // クラウドでまるごと読むときは、同意の文面が送る量を言う（同じ画面に
      // 2度書かない）
      cloudWhole || !plannedTotal ? "" : describeSendVolume(plannedTotal),
      `材料: 人物${material.characterCount}人 / 場所${material.locationCount}件 / ` +
        `世界観${material.worldCount}件`,
      // **送る量が増えることを黙らない**（設計書6.74）。過去の本文を
      // 足すので、有料AIでは料金にも効く
      pastSceneIndex
        ? (checkVectors.kind === "on"
            ? "前の話の本文からも、名前の出てくる場面と、意味の近い場面" +
              "（ベクトル検索）を探して渡します"
            : "前の話の本文からも、名前の出てくる場面を探して渡します") +
          `（${pastSceneIndex.size}か所から最大${pastSceneBudget}字）。`
        : "",
      // 使う設定なのに使えないときだけ、何をすれば使えるかを添える
      pastSceneIndex ? checkVectorsNote(checkVectors, "意味の近い前の場面も渡せます") : "",
      // **引き継ぐことを黙らない**（設計書6.10.6）。本文は送らないが、
      // 載る人物が増えるので、指摘の数も変わる
      carryOverChapters > 0
        ? `直前の${carryOverChapters}話に出てきた人物の設定も、` +
          "名前が出ていない話へ引き継ぎます（前の話の本文は送りません）。"
        : "",
      "",
      "この機能は本文を書き換えません。 設定と食い違う箇所を並べるだけで、",
      "どちらを直すかは作者が決めます（設定側が古いこともあります）。",
      // **モデルの地力で変わる断りは、1か所にまとめてある**
      // （`ai/capability.ts`。ログ向けの `describeCapability` の隣）。
      // 作者向けの文言とログの文言が食い違わないようにするため
      describeContradictionCapabilityForAuthor(capability),
      // **観点を絞ると鍵が変わり、キャッシュが総入れ替えになる。**
      // 何も変えていないのに全件が対象になると、作者は不具合だと思う
      pending.length === chunks.length && chunks.length > 1
        ? "\n（見る観点が前回から変わっているため、今回はすべて送り直します）"
        : "",
      localAiDestinationLine(resolved.provider.id),
      resolved.provider.isPaid
        ? `\n${paidCostLines(resolved.provider.displayName, sendChars.length).join("\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");

    /*
      **まるごと読むときの確認**（A3⑤、2026-09-23。設計書6.10.7）。

      - **クラウドなら毎回同意を取る。** 作品が丸ごと1つのサービスへ渡る。
        「以降は訊かない」を出さず、まとめ実行から来ても飛ばさない
      - **手元なら同意は取らない**（原稿が外へ出ない）。確認は時間の目安の
        ために出すが、分けて読むときの「以降は訊かない」は持ち込まない
        ——同じ id にすると、分けて読むほうで覚えた答えで黙って走る
    */
    let wholeNote = "";
    if (cloudWhole) {
      const tokensPerChar = lookupCallSpeeds(
        resolved.provider.id,
        resolved.model,
        "contradiction_check"
      ).tokensPerChar;
      wholeNote = describeWholeReadConsent({
        // **サービス名を決め打ちしない**（規則5）。プロバイダの表示名を使う
        serviceName: resolved.provider.displayName,
        // **本文の量と区切りの数も、送る予定の一覧から数える。** 処理済みで
        // ない本命（`pending`）で数えると、2回目だけを送る回に「0字・0回」と
        // 言いながら本文を送ることになる
        bodyChars: sendPlan.distinctBodyChars,
        pieces: sendPlan.chunkCount,
        // **確認の本体と同じ合計を渡す。** ここで足し直すと、同じ画面に
        // 違う数が2つ並ぶ（0.76.1 の実機で起きた）
        volume: sendPlan.total,
        tokensPerChar,
        maxOutputTokensPerCall: sendOutputTokens,
      });
    } else if (wholeRead) {
      wholeNote =
        "手元のAIで読むので、原稿は外へ出ません。" +
        "作品を文脈長と出力の上限まで詰めて、話をまたいで読ませます。";
    }

    if (options.suiteConfirmed && !cloudWhole) {
      // まとめ実行が先に1回だけ確認している（設計書6.80）。
      // **飛ばした中身はログへ残す**——観点を絞ったことや、過去の場面を
      // 足したことは、この確認の中にしか書かれていない
      log.step(`矛盾検知：まとめ実行のため確認を省略\n${detail}`);
    } else {
      // 大きいモデルの案内はここでは出さない（作者の裁定 2026-10-25
      // 「誤字脱字だけ残す」。モデルを自分から勧めないため）
      const confirmed = await confirmRun(
        cloudWhole
          ? `${work.title} の本文を、まるごと ${resolved.provider.displayName} へ送って矛盾を検知します。`
          : wholeRead
            ? `${work.title} の矛盾を、まるごと読んで検知します。`
            : `${work.title} の矛盾を検知します。`,
        cloudWhole ? WHOLE_READ_CONSENT_LABEL : "実行",
        {
          kind: cloudWhole ? "warning" : undefined,
          detail: [wholeNote, detail].filter(Boolean).join("\n\n"),
          remember: wholeRead ? undefined : { id: "ai.run.checkContradictions", ai: confirmAiOf(resolved.provider, resolved.model) },
          // 推し量った作品なら「訊かない」を覚えていても訊く
          work,
        }
      );
      if (!confirmed) return undefined;
    }
  }

  log.step(
    `矛盾検知を開始: ${work.title} / ${resolved.provider.displayName} / ` +
      `${resolved.model}（${describeCapability(capabilityInput, capability, "contradiction")}） / ` +
      `${chunks.length}チャンク / ${chunkNote} / ` +
      `v${CONTRADICTION_CHECK_VERSION}`
  );
  // **ベクトル検索を使ったかを残す**（設計書6.19.10）。使わない設定（既定）では
  // 何も書かない——これまでの記録の形を変えない
  if (checkVectors.kind === "on") {
    log.step(
      `矛盾検知：前の話の場面を、名前と意味の近さ（ベクトル検索）で選びます` +
        `（索引に載っている場面 ${checkVectors.covered}/${checkVectors.total}）`
    );
  } else if (checkVectors.kind === "unavailable") {
    log.step(
      `矛盾検知：ベクトル検索は使えないため、前の話の場面は名前だけで選びます（${describeVectorUnavailable(checkVectors.reason)}）`
    );
  }

  /*
    **落としたことを言う**（設計書6.10.6）。

    材料に載るのは**本文に名前が出た人物だけ**なので、一人称で語る話では
    主人公の設定が1つも載らない（作者の219話で44話＝20%）。それでも結果は
    「矛盾なし」と出るため、作者には**突き合わせていないのか、突き合わせて
    問題が無かったのか**が区別できない。**穴は塞がない。落としたことを言う。**

    **AIを呼ぶ前に、全チャンクぶんを数える。** 処理済み（キャッシュ）の
    チャンクでも落ちていることは変わらないので、送るチャンクだけを見ると
    「2回目だけ何も言わない」ことになる。

    **引き継ぎ（既定2話）で塞げた回は、ここに出ない。** 出るのは引き継いで
    なお落ちた回だけ——作者の219話では2話ぶんにあたる。
  */
  const missedByEpisode = missedCharactersByEpisode();
  for (const entry of missedByEpisode) {
    log.step(
      // **手がかりの名前（登場話数・直前の話）を作者向けの文へ出さない。**
      // どちらで拾ったかは内部の都合で、作者に要るのは「見ていない」事実
      `矛盾検知：${entry.label}は「${entry.names.join("」「")}」の設定を` +
        "突き合わせていません（その話に登場するはずですが、" +
        "本文に名前が出ないため材料に載りませんでした）"
    );
  }
  // 完了の知らせへ出す1行。**落ちた話が0なら空**（毎回出る断りは読まれない）
  const missedNote = describeMissedCharacters(missedByEpisode);

  // 下の入れ子の関数では、上の `if (!resolved) return` による絞り込みが
  // 効かない（あとから書き換わりうるとみなされる）。ここで束ねておく
  const provider = resolved.provider;
  const model = resolved.model;

  /**
   * 検出した1件。**検証まで、どのチャンクの何行目かを持ち回る**
   * （設計書6.10.5）。前後の本文を渡すのに要る
   */
  // source は、どちらの突き合わせから来た指摘か（取り下げを low で残すかの判断と、
  // 確かめの段の文面に使う）。futureFacts は、future の指摘のときに検出の段へ渡した
  // 事実の一覧（確かめの段の「この設定が分かる話」を引く。P-12b 1.3）
  const found: Array<{ issue: AcceptedContradiction; chunk: Chunk } & VerifyOrigin> = [];
  let rejectedCount = 0;
  /**
   * 検証で落とした理由。**最後にまとめて操作ログへ出す**（設計書6.8）。
   * 総数だけでは、指摘が少ないのが「本当に無い」のか「消しすぎ」なのか
   * 切り分けられない
   */
  const rejectedReasons: string[] = [];
  const verifyRejected: Array<{ reason?: VerifyRejectReason }> = [];
  let verifyUndecided = 0;
  let failedChunks = 0;
  const aiFailures: AIError[] = [];
  let cancelled = false;
  // 待っても直らない失敗を掴んだら、残りのチャンクは試さない
  let fatalFailure = "";
  // レート上限で待った回数と時間（チャンクをまたいで数える。`rateLimitRetry.ts`）
  const rateLimit = newRateLimitRetryState();
  /**
   * 検出の段の進み（何チャンク見たか／分母）。**中の関数ではなく、ここに置く。**
   *
   * 最後に「矛盾検知を終了」の1行を残すのに要る（誤字脱字側と同じ形）。
   * 中止や失敗で抜けた回でも、抜けたところまでの数がそのまま残る。
   *
   * **数えるのは、実際にAIへ送ったものだけである**（作者の指摘、
   * 2026-09-06）。キャッシュ命中まで分母に入れると、実際には1件しか
   * 動かない実行が「1/7」のまま止まったように見える。分母は分け直しで
   * 増えるので、`pending.length` とは別に持つ。
   */
  let chunksDone = 0;
  let chunksTotal = pending.length;
  /** 処理済みで飛ばした数。分母が小さくなっている断りとして画面へ添える */
  const skippedChunks = chunks.length - pending.length;
  let processedChunks = 0;

  /**
   * 検証を通った指摘。**札を取る前に置く**——順番待ちの最中に中止されると
   * 下の処理そのものが行われないので、中で宣言すると参照できない
   */
  const issues: AcceptedContradiction[] = [];

  // **検出と検証は、ひと続きの仕事として1つの札で回す**（設計書6.76）。
  // 関所（送信を1件ずつ）だけでは、ほかの一括処理と交互に流れて
  // モデルの読み込み直しが往復する。検証だけ別の札にすると、
  // 本文を読む段と検証の段のあいだに別の機能が割り込む
  await withAiTurn(
    {
      label: "矛盾の検知",
      onCancelled: () => (cancelled = true),
      // **まとめ実行から呼ばれたら、札は取らない**（設計書6.76・6.80）。
      // まとめ実行のほうが丸ごと持っているので、ここで取ると自分の札を
      // 自分で待つ形になり、永久に進まない
      alreadyHeld: options.suiteHoldsRun,
    },
    async () => {
      await withCancellableProgress("矛盾を検知しています", async (progress, token) => {
        // **輪に入る直前に時計を作る**（設計書6.8.19）。ここから先の
        // 実時間を、済んだ件数で割って残りを見積もる
        const runEta = startRunEta();
        const controller = new AbortController();
        token.onCancellationRequested(() => {
          cancelled = true;
          controller.abort();
        });

        // **まとめたチャンクは、切り詰められたら分けて試し直す**（設計書6.23）。
        // 部分的なJSONは読めないので、まとめたせいで入り切らなかったのなら
        // 元の大きさで出し直すほうがよい。分け直した分は、受け取り（`settle`）が
        // 親の直後へ差し込む。
        //
        // **クラウドのAIへは3つまで同時に送る**（設計書6.76.3）。1つのチャンクの
        // 中の「本命 → あとで判明する事実」は順に送る（本命が通ったときだけ後者を
        // 問うため）。受け取りと控えへの書き込みはチャンクの順に行う
        type FutureFacts = ReturnType<typeof settings.futureFactsFor>;
        type Sent = {
          raw: unknown;
          future?: { raw: unknown; facts: FutureFacts };
          /** 控えへの書き込み。受け取りの順で行うため、送る側では書かずに持つ */
          writes: Array<() => Promise<void>>;
        };
        await runOrderedQueue<Chunk, Sent>(chunks, {
          concurrency: concurrentChunksFor(provider.id),
          canStart: () => !token.isCancellationRequested && !fatalFailure,
          // レート上限で待っているあいだは、残りを新しく送らない
          holdBeforeStart: () => rateLimit.activeWait,
          send: async (chunk) => {
            const writes: Array<() => Promise<void>> = [];
            const cached = cache.get(chunk.hash, keyWithPastScenes(cacheKeyBase, chunk));
            const raw = cached ?? (await ask(chunk, "settled", "", writes));
            // **キャッシュ命中は数えない。** 進みが一気に飛んで待ち時間が
            // 読めなくなるうえ、分子が分母（送る件数）を超える。
            // 進みは終わった数で出す（同時に送ると、終わる順は送った順と揃わない）
            if (cached === undefined) {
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
            }
            if (raw === undefined || raw === RETRY_SMALLER || raw instanceof AIError) {
              return { raw, writes };
            }
            // **あとで判明する事実とも突き合わせる**（設計書6.10.4）。
            // 「まだ知らない」ではなく「両立しない」を探す、逆向きの見方である
            const facts = settings.futureFactsFor(chunk.text, chunk.chapterStart);
            if (!facts.text) return { raw, writes };
            const futureCached = cache.get(chunk.hash, futureKeyBase);
            const futureRaw =
              futureCached ?? (await ask(chunk, "future", facts.text, writes));
            return { raw, future: { raw: futureRaw, facts }, writes };
          },
          settle: async (chunk, sent) => {
            for (const write of sent.writes) await write();
            const raw = sent.raw;
            if (raw === RETRY_SMALLER) {
              // **まるごと読むときは半分ずつに戻す**（A3⑤）。1話ずつまで戻すと
              // 30話の区切りが30回の「分けて読む」になり、選んだ意味が消える。
              // 半分でも切り詰められれば、次の周でもう一度ここを通る
              const parts = wholeRead ? halveMergedChunk(chunk) : splitMergedChunk(chunk);
              if (parts.length > 1) {
                chunksTotal += parts.length;
                log.step(
                  wholeRead
                    ? `切り詰められたため ${parts.length} つの区切りに分けて試し直します: ${chunk.hash}`
                    : `切り詰められたため ${parts.length} 話に分けて試し直します: ${chunk.hash}`
                );
                return parts;
              }
              failedChunks++;
              return undefined;
            }
            // 上限に入らなかった。**まとめたぶんを戻す→半分に割る→諦める**の順で、
            // 諦めるときは理由を残す（設計書6.27.10）
            if (raw instanceof AIError) {
              const retry = retryOnOverflow(chunk, raw);
              if (retry.kind === "split") {
                chunksTotal += retry.parts.length;
                log.step(`${chunk.hash}: ${retry.note}`);
                return retry.parts;
              }
              failedChunks++;
              aiFailures.push(raw);
              log.failure("矛盾検知", { チャンク: chunk.hash, 理由: retry.note });
              return undefined;
            }
            if (raw === undefined) return undefined;

            collect(raw, chunk, SETTLED_ORIGIN);

            // **入らなかった向きは、ここでは分け直さない。** この段は
            // 「あとで判明する事実」との突き合わせで、本命（settled）が
            // 通ったチャンクの補足である。分け直すと同じ本文を二重に数える
            const future = sent.future;
            if (
              future &&
              future.raw !== undefined &&
              future.raw !== RETRY_SMALLER &&
              !(future.raw instanceof AIError)
            ) {
              collect(future.raw, chunk, futureOrigin(future.facts));
            }
            processedChunks++;
            return undefined;
          },
        });

        /** 応答を検証して、どのチャンクの指摘かを覚えておく */
        function collect(raw: unknown, chunk: Chunk, origin: VerifyOrigin): void {
          // 出どころを渡す——future の台詞だけ、検算の扱いが1か所変わる（設計書6.10.5）
          const validated = validateContradictions(raw, chunk, { source: origin.source });
          rejectedCount += validated.rejected.length;
          rejectedReasons.push(
            ...validated.rejected.map((entry) => entry.reason)
          );
          for (const issue of validated.accepted) {
            found.push({ issue, chunk, ...origin });
          }
        }

        async function ask(
          chunk: Chunk,
          mode: "settled" | "future",
          futureFacts: string,
          /** 控えへの書き込みをここへ積む（受け取りの順で書くため。設計書6.76.3） */
          writes: Array<() => Promise<void>>
        ): Promise<unknown | undefined> {
          // **照らし合わせる相手が無いチャンクは飛ばす。**
          // 材料なしで問うと、本文だけを見て矛盾を作り出す
          const built = promptFor(chunk, mode, futureFacts);
          if (!built) return undefined;

          try {
            const {
              userPrompt,
              relevant,
              bodyWithLines,
              previousSynopses,
              pastScenes,
            } = built;

            // **送る直前に数える**（送った量を、確認で示した量と並べるため）。
            // 失敗して答えが返らなくても、本文は外へ出ている
            sentChars += sendCharsOf(built);
            sentCalls++;
            // **レート上限は、示された時間だけ待って同じチャンクをやり直す**
            // （`rateLimitRetry.ts`）
            const response = await callWithRateLimitWait(
              () =>
                provider.generate({
              systemPrompt,
              userPrompt,
              model,
              // 事実の突き合わせなので揺らさない
              temperature: CONTRADICTION_CHECK_TEMPERATURE,
              maxOutputTokens: sendOutputTokens,
              plannedOutputTokens,
              jsonSchema: CONTRADICTION_CHECK_SCHEMA as unknown as object,
              /*
                **道具として渡す**（`prompts/contradictionCheck.ts`）。

                呼ばせるためではなく、**説明をモデルの道具一覧へ常に載せる**
                ため。呼ばれなくても読まれることで効く（unused-tool 効果）。
                プロンプト本文の段（書かせる場）とは役が違うので、両方置く。

                **道具に対応していないプロバイダは黙って無視する**ので、
                Ollama 以外へ回ってもこれまでどおり動く。
              */
              tools: CONTRADICTION_TOM_TOOLS,
              // 道具だけを呼んだ手番は本文が空になる。受けが無いと
              // 「空の応答」で丸ごと落ちるので、1往復だけ受ける
              onToolCall: replyToContradictionToolCall,
              disableThinking: true,
              signal: controller.signal,
              meta: {
                feature:
                  mode === "future" ? "contradiction_future" : "contradiction_check",
                workFolder: work.folderPath,
                parts: measureParts(userPrompt, {
                  本文: bodyWithLines.length,
                  人物: relevant.characters.length,
                  場所: relevant.locations.length,
                  // 2026-11-15 から載る材料。**新しく増えた材料は独立した項目で測る**
                  組織: relevant.organizations.length,
                  能力: relevant.abilities.length,
                  // ここだけ上限が無かった（設計書6.27.6の穴2）。いまは
                  // `WORLDVIEW_MAX_CHARS` で頭を打つが、**実測はまだ無い**ので、
                  // 何字になるのかを測れるよう独立した項目として出し続ける
                  世界観: relevant.worldview.length,
                  あらすじ: previousSynopses.length,
                  未来の事実: futureFacts.length,
                  // **新しく増えた材料は、独立した項目で測る**（設計書6.74）。
                  // 上限（モデル比）が妥当かは実測を見てからでないと決められない
                  過去場面: pastScenes.length,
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

            if (response.truncated || !response.text.trim()) {
              // まとめたせいで入り切らなかったのなら、元の大きさなら通る見込みが
              // ある。**捨てるより試すほうがよい**（部分的なJSONは解析できない）
              log.failure("矛盾検知", {
                チャンク: chunk.hash,
                理由: "応答が上限で切り詰められました",
              });
              return RETRY_SMALLER;
            }

            const parsed = parseContradictionResult(response.text);
            if (!parsed) {
              failedChunks++;
              log.failure("矛盾検知", {
                チャンク: chunk.hash,
                理由: "応答を読み取れません",
                応答: responseExcerptForLog(response.text),
              });
              return undefined;
            }
            writes.push(() =>
              cache.set(
                chunk.hash,
                mode === "future"
                  ? futureKeyBase
                  : keyWithPastScenes(cacheKeyBase, chunk),
                parsed,
                // 繰り返しで途中止めした答えも控え、印を残す（設計書6.77 の 15）
                { stoppedEarly: response.stoppedEarly }
              )
            );
            return parsed;
          } catch (error) {
            if (error instanceof AIError && error.kind === "aborted") return undefined;
            // **入らなかったときは、失敗として数える前に分け直しへ回す**
            // （設計書6.27.10）。そのまま数えると、そのチャンクは一度も
            // 見られないまま「失敗1件」で終わる
            if (isContextOverflow(error)) return error;
            // **同じ失敗を積まない。** 環境側の失敗はどのチャンクでも同じに
            // なるので、1回目で止めて理由を1つだけ残す（作者のログで9件並んだ）
            if (error instanceof AIError && isFatalProviderFailure(error.kind)) {
              // まとめ実行の段なら「途中で止まった」と渡す（設計書6.120.7）
              reportStepStopped("contradiction", error, resolved?.provider.displayName);
              fatalFailure = `${rateLimitGiveUpNote(rateLimit)}${error.message} ${recoveryForAIError(error)}`.trim();
              log.step(`残りのチャンクは試しません: ${fatalFailure}`);
            }
            failedChunks++;
            if (error instanceof AIError) aiFailures.push(error);
            log.failure("矛盾検知", {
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
      });

      // ── 検証（設計書6.10.5）─────────────────────────
      //
      // **検出は本文を読みながら行う。** 1回で何十行も見て、設定も世界観も
      // 突き合わせるので、1件ずつを吟味する余裕が無い。ここでは**1件だけ**を
      // 見て、「これは本当に矛盾か」を問い直す。
      if (found.length > 0 && !cancelled) {
        await withCancellableProgress(
          "検出した矛盾を検証しています",
          async (progress, token) => {
            const controller = new AbortController();
            token.onCancellationRequested(() => {
              cancelled = true;
              controller.abort();
            });

            let done = 0;
            for (const entry of found) {
              if (token.isCancellationRequested) break;
              progress.report({
                message: `${++done}/${found.length}`,
                increment: 100 / found.length,
              });
              // 提案パネルにも同じ進みを出す（本文を読む段とは別の札で）
              options.onVerifyProgress?.(done, found.length);

              const outcome = await verify(
                entry.issue,
                entry.chunk,
                entry,
                controller,
                // 待つあいだの表示は確かめの段の進み（何件目か）で出す
                rateLimitWaitHooks({
                  sleep: (ms) => sleepUnlessAborted(ms, controller.signal),
                  report: (message) => progress.report({ message }),
                  log: log.step,
                  position: () => `${done}/${found.length}`,
                })
              );
              if (outcome.undecided) verifyUndecided++;
              // あとの話から来た台詞が「発言者の誤り」で取り下げられたら、消さずに
              // 確信度 low で残す（2026-10-19。判断は core の1か所）
              const keptLow = keepWithdrawnSpeechAsLow(
                entry.issue,
                outcome,
                entry.source
              );
              if (keptLow) {
                log.step(
                  `検証で取り下げ（発言者の誤り）を確信度 low で残す: ${entry.issue.excerpt.slice(0, 20)}`
                );
              } else if (!outcome.keep) {
                verifyRejected.push({ reason: outcome.reason });
                log.step(
                  `検証で取り下げ: ${entry.issue.excerpt.slice(0, 20)} ` +
                    `（${outcome.reason}／${outcome.explanation}）`
                );
                continue;
              }

              // **どのファイルの何行目かを、ここで確定させる。** まとめた
              // チャンクではAIが返す行番号がまとめた本文の通し番号になっており、
              // そのまま使うと別の話のファイルの、まったく違う行を指す
              const at = locateChunkLine(entry.chunk, entry.issue.line);
              if (!at) {
                // 戻せない行は捨てる。どこの話か決められない。
                // **どの行だったかを残す**（設計書6.8）。まとめ方を疑うときの
                // 唯一の手掛かりになる
                log.step(
                  `矛盾検知：行番号 ${entry.issue.line} を元のファイルへ戻せず除外`
                );
                rejectedCount++;
                continue;
              }
              issues.push({
                ...entry.issue,
                filePath: at.filePath,
                line: at.line,
                // 検証で分かったことは、作者の判断材料になる
                // （low で残すときは、説明まで含めた補足を core が作っている）
                ...(keptLow ?? {
                  note: appendVerifyNote(entry.issue.note, outcome.explanation),
                }),
              });
            }
          }
        );
      }
    }
  );

  await cache.save();

  // **同意した量と送った量を並べて残す**（ノートPCの実機、0.76.1）。
  // 確認で示した量は上限寄りなので下回るのは普通。超えたらそう書く
  if (plannedTotal) {
    log.step(
      `矛盾検知：${describeSentAgainstPlanned({
        planned: plannedTotal,
        sentChars,
        sentCalls,
      })}`
    );
  }

  const verifyNote = describeVerifyResults(verifyRejected, verifyUndecided);
  if (verifyNote) log.step(`矛盾検知の検証: ${verifyNote}`);
  // 意味で足した場面の数。**指摘の根拠になったか、誤検知の種になったかを
  // 後から測る手がかり**（見逃しと誤検出の両方を測る。CLAUDE.md の失敗2）
  if (checkVectors.kind === "on") {
    log.step(
      `矛盾検知：前の話の場面は、名前で${pastSceneTally.byName}件・` +
        `意味の近さで${pastSceneTally.byMeaning}件` +
        `（意味で足したチャンク ${pastSceneTally.chunksWithMeaning}件）`
    );
  }

  const accepted = sortContradictions(dedupe(issues));

  /*
    **開始したら、必ず終了の1行を残す**（実機確認 2026-09-05）。

    これまでは「矛盾検知を開始」のあと、検証の取り下げ行で途切れていた。
    操作ログだけを見ると、終わったのか途中で落ちたのかが分からない。
    誤字脱字側（`checkTypos.ts`）と同じ形にそろえる。

    中止・打ち切りでもここへ来る——`withAiTurn` は札を取れなければ本体を
    走らせずに戻り、ループの `break` も関数の外へは抜けないため、
    どの経路でも「そこまで何チャンク見たか」が残る。
    分母は分け直しで増えた後の数（`chunksTotal`）。
  */
  if (rejectedReasons.length > 0) {
    // 種別の名前をそのまま出す（`core/contradictionValidation.ts` の
    // `RejectedContradiction` に、それぞれの意味が書いてある）
    log.step(
      `矛盾検知：検証で除外 ${rejectedReasons.length}件` +
        `（${summarizeReasons(rejectedReasons)}）`
    );
  }
  log.step(
    `矛盾検知を終了: ${chunksDone}/${chunksTotal}` +
      `（失敗 ${failedChunks}件 / 指摘 ${accepted.length}件` +
      ` / 検証で取り下げ ${verifyRejected.length}件` +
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
    failedChunks,
    aiFailures,
    unreadableEpisodes,
    cancelled,
    processedChunks,
    verifyNote,
    missedNote,
    speechNote: describeSpeechCheckSkipped(speechCheck),
  };

  /**
   * そのチャンクへ送るプロンプトを組む。**照らし合わせる相手が無ければ undefined**
   * （送らない）。
   *
   * **送るときと、押す前に送る量を数えるときの両方がここを通る**（A3①、
   * 2026-09-23）。数える側に別の組み立てを書くと、引き継ぎ（`carryOver`）で
   * 増えた人物のような「送るものにだけ効く差」が見積もりから抜ける。
   */
  function promptFor(
    chunk: Chunk,
    mode: "settled" | "future",
    futureFacts = ""
  ):
    | {
        userPrompt: string;
        relevant: RelevantSettings;
        bodyWithLines: string;
        previousSynopses: string;
        pastScenes: string;
      }
    | undefined {
    // **まとめたチャンクでは、いちばん前の話に合わせる。**
    // うしろに合わせると、前半の話にとって「まだ分かっていないこと」を
    // 材料に渡すことになる（設計書6.10.3）
    //
    // **引き継ぎは人物を索引で見つけるためだけ**（設計書6.10.6）。
    // 引き継いだ本文そのものはプロンプトへ入らない
    const relevant = materialFor(chunk);
    if (!relevant.hasAnything) return undefined;

    const bodyWithLines = withLineNumbers(chunk);
    const previousSynopses = settings.synopsesBefore(chunk.chapterStart);
    // **「あとで判明する事実」の向きには渡さない**（設計書6.74）。
    // あちらは本命（settled）が通ったチャンクの補足で、既に実データで
    // 測ってある。入力を増やすと、測った結果と別のものになる
    const pastScenes = mode === "future" ? "" : pastScenesFor(chunk);
    const userPrompt = buildContradictionCheckPrompt({
      // **まとめたチャンクは、話が1つとは限らない。**
      // 1つ目の話の名前だけを渡すと、2話目以降の本文を
      // 1話目だと言って読ませることになる
      chapterLabel: describeChunkScope(chunk, (filePath) =>
        chapterLabelByFile.get(filePath)
      ),
      chunkTextWithLineNumbers: bodyWithLines,
      characterDetails: relevant.characters,
      locationDetails: relevant.locations,
      // **組織・能力は設定の欄なので、向き（settled／future）を問わず渡す**
      // （1.10）。空なら欄ごと出ない
      organizationDetails: relevant.organizations,
      abilityDetails: relevant.abilities,
      worldviewSummary: relevant.worldview,
      previousSynopses,
      categories,
      futureFacts,
      pastScenes,
      // **日付の引き算はこちらで済ませて渡す**（設計書6.10.9）。
      // 読み取れなければ空文字で、欄そのものが出ない。
      //
      // **「あとで判明する事実」の向きには渡さない**（`pastScenes` と同じ）。
      // あちらの鍵（`futureKeyBase`）には欄の印が付かないので、渡すと
      // **同じ鍵に別の材料で得た答え**が入る
      storyDates: mode === "future" ? "" : storyDatesFor(chunk),
      // **地の文の「俺」が誰かを名指しする**（設計書6.10.6）。
      // 決められなければ undefined で、欄そのものが出ない
      narrator: relevant.narrator ?? undefined,
      speechCheck,
    });
    return { userPrompt, relevant, bodyWithLines, previousSynopses, pastScenes };
  }

  /**
   * 1回の呼び出しで送る字数（指示＋組んだプロンプト）。**数え方はここ1つ。**
   * 押す前の見積もり（送る予定）と、送るときの数え（送った量）が同じ関数を
   * 通るので、同意した量と送った量が同じ物差しで並ぶ。
   */
  function sendCharsOf(built: { userPrompt: string }): number {
    return systemPrompt.length + built.userPrompt.length;
  }

  /**
   * そのチャンクへ渡す、過去の関連場面（設計書6.74）。無ければ空文字。
   *
   * **同じチャンクを2度引かない。** 鍵を決めるときと、実際に送るときの
   * 2回要る——揺れると鍵と中身が食い違う。`select` は決定的なので
   * 引き直しても同じ結果になるが、覚えておくほうが速い。
   */
  function pastScenesFor(chunk: Chunk): string {
    const remembered = pastSceneByChunk.get(chunk.hash);
    if (remembered !== undefined) return remembered;

    // **名前が1つも出ないチャンクでは、名前では引かない。** 検索語が無いまま
    // 引くと無関係な場面が並び、従来より悪くなる（＝そのときは従来と同じ入力）。
    // 意味の近さで引くのは索引を渡したときだけで、下限より遠い場面は入れない
    // 引き方は MCP と同じ関数（`core/contradictionAssembly.ts`）
    const detail = selectContradictionPastScenes(
      pastSceneIndex,
      chunk,
      settings.namesIn(chunk.text),
      pastSceneBudget
    );
    pastSceneTally.byName += detail.byName;
    pastSceneTally.byMeaning += detail.byMeaning;
    if (detail.byMeaning > 0) pastSceneTally.chunksWithMeaning++;
    pastSceneByChunk.set(chunk.hash, detail.text);
    return detail.text;
  }

  /**
   * そのチャンクへ引き継ぐ前の話の本文（設計書6.10.6）。無ければ空。
   *
   * **同じチャンクを2度引かない**（`pastScenesFor` と同じ理由）。鍵を
   * 決めるときと、実際に材料を組むときの2回要る。
   */
  function carryOverFor(chunk: Chunk): CarryOverResult {
    const remembered = carryOverByChunk.get(chunk.hash);
    if (remembered !== undefined) return remembered;

    // **まとめたチャンクは、いちばん前の話に合わせる**（`relevantFor` へ渡す
    // 話数と同じ）。うしろに合わせると、前半の話にとって「まだ分かって
    // いないこと」を引き継ぐことになる
    const carried = carryOverBodyText({
      bodies: carryOverBodies,
      chapter: chunk.chapterStart,
      chapters: carryOverChapters,
    });
    carryOverByChunk.set(chunk.hash, carried);
    return carried;
  }

  /**
   * そのチャンクへ渡す、作中の日付の欄（設計書6.10.9）。無ければ空文字。
   *
   * **同じチャンクで二度組まない**（`carryOverFor` と同じ理由）。鍵を
   * 決める段と、実際に送る段の2回要る。
   *
   * **その話より後の日付は渡さない**（設計書6.10.3。`synopsesBefore` と
   * 同じ基準）。**話数の読めないチャンクでは欄を出さない**——どこまでが
   * 「まだ分かっていないこと」かを決められないので、全部の日付を並べると
   * 先の話の日付まで見せることになる。
   */
  function storyDatesFor(chunk: Chunk): string {
    const remembered = storyDatesByChunk.get(chunk.hash);
    if (remembered !== undefined) return remembered;

    // **まとめたチャンクは、いちばん前の話に合わせる**（`carryOverFor` と同じ）
    const described =
      chunk.chapterStart === null
        ? ""
        : describeStoryDates(storyDates, chunk.chapterStart);
    storyDatesByChunk.set(chunk.hash, described);
    return described;
  }

  /**
   * そのチャンクへ渡す材料（設計書6.10.3・6.10.6）。
   *
   * **同じチャンクで二度組まない**（`carryOverFor` と同じ理由）。鍵を決める
   * 段（語り手が印になる）と、実際に送る段の2回要る。索引を引き直しても
   * 同じ結果になるが、作品の大きさぶんだけ無駄に効く。
   *
   * **「落としたことを言う」ための呼び出しとは分ける。** あちらは
   * `previousBodyText` を足して呼ぶので、返るものが違う（`missedCharacters`）。
   */
  function materialFor(chunk: Chunk): RelevantSettings {
    const remembered = materialByChunk.get(chunk.hash);
    if (remembered !== undefined) return remembered;

    // **まとめたチャンクでは、いちばん前の話に合わせる**（設計書6.10.3）
    const relevant = settings.relevantFor(chunk.text, chunk.chapterStart, {
      carryOverText: carryOverFor(chunk).text,
    });
    materialByChunk.set(chunk.hash, relevant);
    return relevant;
  }

  /**
   * そのチャンクの**直前の1話**の本文（設計書6.10.6「落としたことを言う」）。
   *
   * **材料には入らないし、鍵にも混ぜない。** 見るのは「物語の流れでは
   * 居るはずなのに落ちた人物」を数えるためだけなので、プロンプトは
   * 1文字も変わらない——変えるとキャッシュが飛び、測り直しになる。
   *
   * **1話ぶんだけ**遡る。遡るほど「もう居ない人物」が並び、毎回騒がしくなる。
   */
  function previousBodyFor(chunk: Chunk): string {
    const remembered = previousBodyByChunk.get(chunk.hash);
    if (remembered !== undefined) return remembered;

    const previous = carryOverBodyText({
      bodies: carryOverBodies,
      // まとめたチャンクは、いちばん前の話に合わせる（`carryOverFor` と同じ）
      chapter: chunk.chapterStart,
      chapters: 1,
    }).text;
    previousBodyByChunk.set(chunk.hash, previous);
    return previous;
  }

  /**
   * 話ごとに、**直前の話には名前が出ているのに、この話の材料へ載らなかった
   * 人物**（設計書6.10.6）。落ちていない話は並べない。
   *
   * **材料に載らなかった人物を全部は挙げない。** 登場人物が40人いれば
   * 1話に出るのは数人なので、毎回37人が並んで騒がしくなる。
   *
   * **数えるのはチャンク単位、言うのは話単位なので、最後にまとめる**
   * （`mergeMissedCharactersByEpisode`。0.70.12）。1話が2つのチャンクへ
   * 割れて、人物が後半にだけ登場している場合、前半だけを見て
   * 「突き合わせていません」と言うと嘘になる。
   *
   * **落ちていないチャンクも渡す。** 積を取るのに要る（片方に載って
   * いれば、その話では突き合わせている）。
   */
  function missedCharactersByEpisode(): MissedCharacters[] {
    const perChunk: MissedCharactersInChunk[] = [];
    for (const chunk of chunks) {
      // **送るときと同じ材料で数える。** 引き継ぎ（`carryOver`）が効いて
      // いれば、その人物は載っているので落ちていない
      const names = settings.relevantFor(chunk.text, chunk.chapterStart, {
        carryOverText: carryOverFor(chunk).text,
        previousBodyText: previousBodyFor(chunk),
      }).missedCharacters;
      const label = describeChunkScope(chunk, (filePath) =>
        chapterLabelByFile.get(filePath)
      );
      perChunk.push({
        // 話数の読めない本文でも、どこの話かは言う（ログで辿れるように）
        label: label || `${chunk.index + 1}番目のまとまり`,
        names,
        chapter: chunk.chapterStart,
      });
    }
    return mergeMissedCharactersByEpisode(perChunk);
  }

  /**
   * 渡した抜粋・引き継いだ本文・名指しした語り手を鍵に混ぜる
   * （設計書6.74・6.10.6）。
   *
   * **どれも無いときは混ぜない。** 混ぜると、何も足していないチャンクの
   * 鍵まで変わり、これまで処理済みだったぶんが無駄に飛ぶ。**語り手の欄も
   * 出る回と出ない回があるので、版ではなくここで区別する**（欄が出ない
   * 作品の処理済みを道連れにしない）。
   */
  function keyWithPastScenes(base: CacheKeyBase, chunk: Chunk): CacheKeyBase {
    const scenes = pastScenesFor(chunk);
    const carried = carryOverFor(chunk);
    const { narrator, trimmedFutureChanges, trimmedFutureWorld } = materialFor(chunk);
    // 日付の欄も出る回と出ない回があるので、版ではなくここで区別する
    // （日付の読めない作品の処理済みを道連れにしない。6.10.9）
    const dates = storyDatesFor(chunk);
    // 先の話の変化を材料から削った回は、0.89.0 までの漏れた材料で出した
    // 答えを使い回さない（2026-09-25 精査 F1）。先の話の世界観を外した回も
    // 同じ（2026-09-26 の比べ。0.89.18 までは世界観だけ話数で絞っていなかった）
    if (
      !scenes &&
      !carried.text &&
      !narrator &&
      !dates &&
      !trimmedFutureChanges &&
      !trimmedFutureWorld
    ) {
      return base;
    }
    return {
      ...base,
      promptVersion: promptVersionWithAsOfWorld(
        promptVersionWithAsOfChanges(
          promptVersionWithStoryDates(
            promptVersionWithNarrator(
              promptVersionWithCarryOver(
                promptVersionWithPastScenes(base.promptVersion, scenes),
                carried.text
              ),
              narrator
            ),
            dates
          ),
          trimmedFutureChanges
        ),
        trimmedFutureWorld
      ),
    };
  }

  /**
   * 検証の答えを覚えておく鍵。**確認の前に数えるときと、検証するときの
   * 両方がここを通る**（片方だけ変わると、数えた件数と送る件数がずれる）
   */
  function verifyCacheKey(
    issue: AcceptedContradiction,
    chunk: Chunk,
    origin: VerifyOrigin
  ): string {
    // 「この設定が分かる話」も鍵に入れる（2026-10-17）。空なら以前の鍵のまま
    return hashText(
      contradictionVerifyCacheSource(
        chunk.hash,
        issue.line,
        issue.excerpt,
        issue.settingSays,
        knownAtOf(issue, chunk, origin),
        // future では照らした事実の文と note も文面に入る（P-12b 1.4）。鍵にも入れる
        origin.source === "future"
          ? futureVerifyMaterial(issue, chunk, origin.futureFacts)
          : undefined
      )
    );
  }

  /**
   * 検証へ渡す「この設定が分かる話」。鍵と送る文面の両方がここを通る。
   * 小さいモデルへは直す前の引き方で渡す（A21 の作者の裁定①、2026-10-19。
   * 線引きは検出の段の抑制版と同じ `suppressUncertainContradictions`）。
   *
   * **「あとで判明する事実」から来た指摘は、検出の段へ渡した事実の一覧から引く**
   * （P-12b 1.3、作者の裁定 2026-10-19 夜「C」）。`settingSays` の文から引くと、
   * AI の言い換えや頭書きで空になり、小さいモデルへ事実と逆の案内が渡った。
   * 大きいモデルも小さいモデルも同じ引き方にする（引くのは判明の話そのもので、
   * A21 の裁定①で避けた「初出の話」ではない）
   */
  function knownAtOf(
    issue: AcceptedContradiction,
    chunk: Chunk,
    origin: VerifyOrigin
  ): string {
    if (origin.source === "future") {
      return describeFutureKnownAt(issue, origin.futureFacts, knownAtScopeOf(issue, chunk));
    }
    return settings.knownAtFor(
      issue.settingSays,
      knownAtScopeOf(issue, chunk),
      capability.suppressUncertainContradictions
    );
  }

  /**
   * 本文を読む段では送らない（処理済みの答えを引く）区切りから出る指摘の
   * うち、**検証がまだのもの**の数（2026-09-23）。
   *
   * 本文を読む段を1回も送らなくても、この数が1以上なら検証を送る。確認を
   * 出すかどうかを決めるのに要る。**今回送る区切りの指摘は数えない**——
   * AIの答えが返るまで何件出るか分からない（その回は本文を読む段の確認が
   * 必ず出る）。
   */
  function countPendingVerifies(): number {
    const sentSettled = new Set(sendPlan.settled.map((chunk) => chunk.hash));
    const sentFuture = new Set(sendPlan.future.map((chunk) => chunk.hash));
    const keys = new Set<string>();
    const add = (raw: unknown, chunk: Chunk, origin: VerifyOrigin): void => {
      // 輪の `collect` と同じ検算にする（数えた件数と送る件数を食い違わせない）
      for (const issue of validateContradictions(raw, chunk, { source: origin.source }).accepted) {
        const key = verifyCacheKey(issue, chunk, origin);
        // 本命と future で鍵の版が違うので、出どころも混ぜて数える
        if (cache.get(key, verifyKeyBases[origin.source]) === undefined) {
          keys.add(`${origin.source}:${key}`);
        }
      }
    };
    for (const chunk of chunks) {
      if (sentSettled.has(chunk.hash)) continue;
      // 輪と同じく、本命の答えが無ければ2回目へ進まない
      const settledRaw = cache.get(chunk.hash, keyWithPastScenes(cacheKeyBase, chunk));
      if (settledRaw == null) continue;
      add(settledRaw, chunk, SETTLED_ORIGIN);
      if (sentFuture.has(chunk.hash)) continue;
      const futureFacts = settings.futureFactsFor(chunk.text, chunk.chapterStart);
      if (!futureFacts.text) continue;
      const futureRaw = cache.get(chunk.hash, futureKeyBase);
      if (futureRaw != null) add(futureRaw, chunk, futureOrigin(futureFacts));
    }
    return keys.size;
  }

  /** 1件だけを見て、本当に矛盾かを問い直す */
  async function verify(
    issue: AcceptedContradiction,
    chunk: Chunk,
    origin: VerifyOrigin,
    controller: AbortController,
    waitHooks: RateLimitRetryHooks
  ): Promise<VerifyOutcome> {
    const key = verifyCacheKey(issue, chunk, origin);
    const verifyKeyBase = verifyKeyBases[origin.source];
    const cached = cache.get(key, verifyKeyBase);
    if (cached !== undefined) {
      return parseVerifyOutcome(
        typeof cached === "string" ? cached : JSON.stringify(cached)
      );
    }

    try {
      /*
        **確かめの段も、レート上限は示された時間だけ待って同じ1件を送り直す**
        （2026-10-26、さくらの Kimi）。素の呼び出しだったので、429 が
        「検証できませんでした」のまま画面に残った（誤検出7件のうち6件）。
        待ちの状態は検出の段と同じものを使う——合計の上限は「最後に通ってから」
        数えるので、段をまたいでも通っているあいだは諦めない。
        送った回数・字数（sentCalls・sentChars）は、確認で示す量に確かめの段を
        含めていないので、ここでも数えない（送り直しで数を増やさないのも検出の段と同じ）
      */
      const response = await callWithRateLimitWait(
        () =>
          provider.generate({
        systemPrompt: CONTRADICTION_VERIFY_SYSTEM_PROMPT,
        // 組み立ては MCP と同じ関数（`core/contradictionAssembly.ts`）
        userPrompt: buildContradictionVerifyUserPrompt({
          chapterLabel: describeChunkScope(chunk, (filePath) =>
            chapterLabelByFile.get(filePath)
          ),
          chunk,
          issue,
          // 指摘には「どの項目の話か」が付いてこないので、検出の段が書いた文のまま引く。
          // 以前は "role" 決め打ちで、外見や状態の指摘では当たらなかった
          settingKnownAt: knownAtOf(issue, chunk, origin),
          // 小さいモデルへは、話数の記録が無いときの書き方を変える（P-12b 1.1 の抑制版、裁定⑧）
          smallModel: capability.suppressUncertainContradictions,
          // 「あとで判明する事実」から来た指摘には、その出どころを伝える（P-12b 1.3）
          source: origin.source,
          // 照らした事実の文そのものも渡す（P-12b 1.4。AI の書いた settingSays に頼らない）
          ...(origin.source === "future" ? { futureFacts: origin.futureFacts } : {}),
        }),
        model,
        temperature: CONTRADICTION_VERIFY_TEMPERATURE,
        maxOutputTokens: verifySendOutputTokens,
        plannedOutputTokens: verifyPlannedOutputTokens,
        jsonSchema: CONTRADICTION_VERIFY_SCHEMA as unknown as object,
        disableThinking: true,
        signal: controller.signal,
        // 指摘1件ごとに1回呼ぶ。**件数が多いと、本体より重くなりうる**ので
        // 別の機能名で数える
        meta: { feature: "contradiction_verify", workFolder: work.folderPath },
          }),
        rateLimit,
        waitHooks
      );

      if (response.truncated || !response.text.trim()) {
        return undecidedOutcome("応答が切り詰められました");
      }
      await cache.set(key, verifyKeyBase, response.text, {
        stoppedEarly: response.stoppedEarly,
      });
      return parseVerifyOutcome(response.text);
    } catch (error) {
      if (error instanceof AIError && error.kind === "aborted") {
        return undecidedOutcome("取りやめました");
      }
      // **検証できなかったら通す。** 通信の失敗で本物の指摘を消さない
      log.failure("矛盾の検証", {
        引用: issue.excerpt.slice(0, 40),
        詳細: error instanceof Error ? error.message : String(error),
      });
      return undecidedOutcome("検証できませんでした");
    }
  }
}

/**
 * 指摘がどちらの突き合わせから来たか（確かめの段の文面・控えの鍵・話数の引き方を分ける。
 * P-12b 1.3）。future のときは、検出の段へ渡した事実の一覧も持ち回る
 */
type VerifyOrigin =
  | { source: "settled" }
  | { source: "future"; futureFacts: readonly FutureFactEntry[] };

const SETTLED_ORIGIN: VerifyOrigin = { source: "settled" };

function futureOrigin(list: FutureFactsList): VerifyOrigin {
  return { source: "future", futureFacts: list.facts };
}

/** 同じ箇所の同じ指摘が、重なったチャンクから二重に出ることがある */
function dedupe(items: AcceptedContradiction[]): AcceptedContradiction[] {
  const seen = new Set<string>();
  const out: AcceptedContradiction[] = [];
  for (const item of items) {
    const key = contradictionKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

interface SettingsMaterial {
  characterCount: number;
  locationCount: number;
  worldCount: number;
  /** 設定の中身のハッシュ。変われば検知をやり直す */
  fingerprint: string;
  /**
   * 参照資料に見込む字数（世界観）。チャンクの大きさを決めるのに使う。
   * 中身は `core/contradictionMaterial.ts`。
   */
  referenceBudgetChars: number;
  /**
   * @param chapter その本文が何話か。**その時点で分かっていることだけ**を返す
   * @param options 引き継ぐ本文（設計書6.10.6）。省略すると従来どおり
   */
  relevantFor(
    text: string,
    chapter: number | null,
    options?: RelevantOptions
  ): RelevantSettings;
  /** その本文に出てくる、索引にある語（設計書6.74） */
  namesIn(text: string): string[];
  /**
   * その本文より**あと**で判明する事実（設計書6.10.4）。
   * 無ければ文面は空文字。事実の一覧は、確かめの段で話数を引くのに使う（P-12b 1.3）
   */
  futureFactsFor(text: string, chapter: number | null): FutureFactsList;
  /** その設定が何話で分かるか。検証で使う（設計書6.10.5） */
  knownAtFor(settingSays: string, scope: KnownAtScope, smallModel: boolean): string;
  synopsesBefore(chapter: number | null): string;
  /**
   * 話ごとのあらすじ（設計書6.10.9）。**作中の日付を読むのに要る。**
   *
   * `synopsesBefore` は「その話より前」を文面に組んだものなので、日付を
   * 読む材料には使えない——**その話自身のあらすじ**に日付が書かれている
   * ことが多い（台の第2話「十月三日、雨。」）。
   */
  synopsisTexts: readonly { chapter: number | null; synopsis: string }[];
}

/**
 * 突き合わせる設定を集める。
 *
 * **本文に出てくるものだけを渡す。** 全部渡すと入力が膨らむうえ、
 * 出てこない人物の設定まで見て「登場していない」を矛盾にしてくる。
 */
async function collectSettings(
  work: WorkEntry,
  /** そのモデルで世界観に使ってよい字数（`worldviewMaxChars`） */
  worldviewMax: number,
  /** まとめ実行の印。前提が無いときの伝え方が変わる（設計書6.80） */
  suite: SuiteAwareOptions
): Promise<SettingsMaterial | undefined> {
  const [characters, locations, abilities, organizations, world] =
    await Promise.all([
      new CharacterStore(work).loadAll(),
      createLocationStore(work).loadAll(),
      createAbilityStore(work).loadAll(),
      createOrganizationStore(work).loadAll(),
      createWorldStore(work).loadAll(),
    ]);

  const people = characters.characters.filter((character) => !character.isMob);
  const places = locations.records;
  const worldItems = world.records;
  // 組織と能力も照らす相手にする（2026-11-15 作者の決定）
  const organizationRecords = organizations.records;
  const abilityRecords = abilities.records;

  if (
    people.length === 0 &&
    places.length === 0 &&
    worldItems.length === 0 &&
    organizationRecords.length === 0 &&
    abilityRecords.length === 0
  ) {
    // **まとめ実行では、ここで作者を止めない**（設計書6.80）。走らせられない
    // ことに変わりはないが、この前提は矛盾検知だけのものなので、残りの検知
    // （誤字脱字・伏線など）まで巻き添えで止まるのは筋が通らない。
    // 理由を持ち帰って、最後のまとめへ一言として並べる
    if (suite.suiteConfirmed) {
      // **「失敗」と言わせない**（作者の指摘、2026-09-06）。短い理由は
      // 内訳の括弧へ、次の一手はまとめの末尾へ、と行き先を分けて渡す
      suite.noteMissing?.(`矛盾は、${extractSettingsHint()}`, "設定資料がまだ無いため");
      return undefined;
    }
    const answer = await vscode.window.showWarningMessage(
      "突き合わせる設定資料がまだありません。",
      {
        modal: true,
        detail:
          "矛盾検知は、作った設定資料と本文を照らし合わせる機能です。" +
          "設定が無いまま実行すると、AIは本文だけを見て" +
          "「矛盾していそうなこと」を作り出します。\n\n" +
          extractSettingsHint(),
      },
      "設定資料を抽出する"
    );
    if (answer === "設定資料を抽出する") {
      await vscode.commands.executeCommand("novelai.extractSettings", {
        type: "work",
        work,
      });
    }
    return undefined;
  }

  // 本文に出てくるものを探すための索引。用語ハイライトと同じ作り。
  // **組み方は core に置いてある**——ここと試す側で別々に組むと、別名の
  // 広げ方が食い違って「テストでは当たるのに実機では当たらない」が起きる
  // **組織・能力はこの索引に入れない**（材料の組み立て役が別の索引で探す。
  // 混ぜると過去の場面を引く語が変わる。`buildOrganizationAbilityIndex`）
  const index = buildContradictionTermIndex({ people, places });

  // **材料の組み立ては core の純粋関数へ出した**（設計書6.10.3）。
  // features の中に閉じていた頃は、外から一度も測れなかった
  const material = createContradictionMaterial({
    people,
    places,
    worldItems,
    organizations: organizationRecords,
    abilities: abilityRecords,
    index,
    worldviewMax,
  });

  const characterById = new Map(people.map((item) => [item.id, item]));

  // 設定が変われば同じ本文でも答えが変わる。**更新時刻ではなく中身**で見る
  // （抽出は中身が同じでも updatedAt を書き換えるため。以前ここに
  // updatedAt が混ざっており、抽出のたびに全チャンクのキャッシュが飛んでいた）
  //
  // **組織・能力も混ぜる**（2026-11-15）。材料に載るようになったので、
  // 混ぜないと組織の説明を直しても古い指摘が出続ける
  const fingerprint = settingsFingerprint({
    people,
    places,
    worldItems,
    organizations: organizationRecords,
    abilities: abilityRecords,
  });

  let synopses: Array<{ chapter: number | null; synopsis: string }> = [];
  try {
    synopses = (await new SynopsisStore(work).load()).episodes.map((item) => ({
      chapter: item.chapter,
      synopsis: item.synopsis,
    }));
  } catch {
    // あらすじが無くても矛盾検知はできる。時系列の確認が弱くなるだけ
  }

  // **どの値が何話で分かるか**の索引（設計書6.10.5）。検証で使う
  // 鍵の組み立ては buildKnownAtIndex に集めてある。書く側と読む側が
  // 別々に鍵を作っていた頃、区切りがずれて**読みが一度も当たらなかった**
  const knownAt = buildKnownAtIndex(people);

  return {
    characterCount: people.length,
    locationCount: places.length,
    worldCount: worldItems.length,
    fingerprint,
    referenceBudgetChars: material.referenceBudgetChars,
    relevantFor: (text, chapter, relevantOptions) =>
      material.relevantFor(text, chapter, relevantOptions),
    namesIn: (text) => material.namesIn(text),
    futureFactsFor(text, chapter) {
      // 組み立ては core（`buildFutureFacts`）。文面は直す前と1バイトも変えていない
      // ——`contradiction_future` の控えの鍵は文面を含まないので、変えると
      // 同じ鍵に別の材料で得た答えが入る
      if (chapter === null) return buildFutureFacts([], null);
      const found: (typeof people)[number][] = [];
      for (const match of index.find(text)) {
        if (match.entry.kind !== "character") continue;
        const character = characterById.get(match.entry.id);
        if (character) found.push(character);
      }
      return buildFutureFacts(found, chapter);
    },
    // 書き方は MCP と同じ関数（`core/contradictionAssembly.ts`）
    knownAtFor: (settingSays, scope, smallModel) =>
      describeKnownAt(knownAt, settingSays, scope, { smallModel }),
    synopsesBefore(chapter) {
      if (chapter === null) return "";
      // **その話より前だけを渡す。** 後の話を渡すと、まだ書かれていない
      // 展開と食い違うことを「矛盾」と言い出す
      return synopses
        .filter((item) => item.chapter !== null && item.chapter < chapter)
        .slice(-12)
        .map((item) => `第${item.chapter}話: ${item.synopsis}`)
        .join("\n");
    },
    // **読み取りは呼ぶ側でやる**（設計書6.10.9）。ここはあらすじを渡すだけで、
    // 日付を読むのは本文と一緒に1回だけ（作品ぜんぶで1度）
    synopsisTexts: synopses,
  };
}

/**
 * 全話の本文を読む。**1回の検知で1回だけ**（設計書6.74・6.10.6）。
 *
 * 用途が2つある——過去の関連場面の索引（6.74）と、前の話の本文
 * （6.10.6の引き継ぎ・落としたことを言う）。**別々に読んでいたのを
 * ここへ寄せた**（0.70.10）。落としたことを言うのは既定でも要るので、
 * 分けたままだと**毎回、話数ぶんのファイルを二度読む**ことになる。
 *
 * **読めなくても検知は続ける。** どちらも補助の材料であり、無ければ
 * 従来どおりの入力に戻るだけである。ここで止めると、本文が1つ壊れて
 * いるだけで矛盾検知そのものが使えなくなる。
 *
 * 本文の読み方は既存の作法（`loadExcerptSources`）に合わせる——合本は
 * 中の話ごとに分かれ、シーンメモは抜かれる。**写しを作らない。**
 */
async function collectEpisodeSources(
  work: WorkEntry
): Promise<ExcerptSource[]> {
  try {
    return (await loadExcerptSources(work)).sources;
  } catch (error) {
    logFailure("矛盾検知：本文の読み込み（過去の場面・前の話）", {
      詳細: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/** 読んだ本文を、話数つきの形へ移す（設計書6.10.6） */
function carryOverBodiesOf(
  sources: readonly ExcerptSource[]
): CarryOverBody[] {
  return sources.map((source) => ({
    chapter: source.chapter ?? null,
    text: source.text,
  }));
}

/**
 * 過去の場面の索引を作る（設計書6.74）。
 *
 * **1件も渡りようがない作品では、索引を組まない**（0.32.6のレビュー）。
 * 合本（1ファイルに全話）はチャンクの話数がファイル単位に決まるため、
 * どのチャンクにも「自分より前の話の場面」が存在しない。索引作り
 * （BM25）はそこそこ重く、確認ダイアログの一文も嘘になる。
 *
 * **索引を組むところまでを守りで囲う**（0.70.12で戻した）。本文の読み込みを
 * 1本化したときに、この3行が try/catch の外へ出ていた。過去の場面は補助の
 * 材料なので、**組めなくても検知は続ける**——ここで投げると、本文が1つ
 * 壊れているだけで矛盾検知そのものが使えなくなる。
 */
function collectPastScenes(
  sources: readonly ExcerptSource[],
  /** チャンクの話数。**渡りうるかの判断に要る**（`anyPastSceneReachable`） */
  chunkChapters: readonly (number | null)[],
  /** 意味の近さも測るときだけ渡す（設計書6.19.10）。無ければ名前だけ */
  semantic?: PastSceneSemantic
): PastSceneIndex | undefined {
  try {
    // 組み方は MCP と同じ関数（`core/contradictionAssembly.ts`）
    return buildContradictionPastSceneIndex(sources, chunkChapters, semantic);
  } catch (error) {
    logFailure("矛盾検知：過去の場面の索引づくり", {
      詳細: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}
