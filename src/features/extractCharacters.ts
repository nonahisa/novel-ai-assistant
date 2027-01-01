import { confirmAiOf } from "../core/confirmMemory";
import { planPersonalitySummaries } from "../core/personalitySummary";
import { PERSONALITY_SUMMARY_VERSION } from "../prompts/personalitySummary";
import { reportStepStopped } from "../core/suiteAiSignals";
import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import { showLoadErrorNotice } from "./duplicateIdRepair";
import type { FeatureRunResult } from "../core/proofreadingSuite";
import * as path from "../core/paths";
import { WorkEntry } from "../models/types";
import { Character } from "../models/character";
import { AIRegistry, ensureConfigured } from "../ai/registry";
import {
  AIError,
  isConnectivityFailure,
  isFatalProviderFailure,
  recoveryForAIError,
  type ProviderId,
} from "../ai/types";
import { confirmProviderReachable } from "./aiConnectivity";
import { askExtractPace, describeExtractPace, type ExtractPace } from "./extractPace";
import { isLocalProviderId } from "../core/localProviders";
import { localAiDestinationNotice } from "./localAiDestination";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import {
  mergeAdjacentChunks,
  segmentsOf,
  Chunk,
  MIN_CHUNK_CHARS,
} from "../core/chunker";
import { chunksOfEpisodeFile, chunksOfSources } from "../core/episodeChunks";
// 分け直しの手順は1か所に置く（設計書6.27.10）。ここに写しを持つと、
// 逃げ道を直したときに片方だけが古いままになる
import { isContextOverflow, retryOnOverflow, splitForRetry } from "./chunkRetry";
import {
  CharacterStore,
  CharacterStoreError,
} from "../core/characterStore";
import { type MergeResult } from "../core/characterMerge";
import { findDuplicateGroups } from "../core/characterDuplicateGroups";
import {
  parseResult,
  type CharacterRejectionReason,
  type CharacterValidationResult,
  type CorrectedRelationRecord,
  type MovedAddressRelationRecord,
  type DroppedAliasRecord,
  type DroppedRelationRecord,
  type DroppedReadingRecord,
  type DroppedFirstPersonRecord,
  type DroppedSpeechStyleRecord,
  type RejectedCharacterCandidate,
  type RelationRejectionReason,
} from "../core/characterExtractionValidation";
import {
  describeRejectedNarrators,
  describeRejectedNarratorsForLog,
  selectNewNarratorNames,
} from "../core/rejectedNarratorNotice";
import { describeUnnamedNarratorOutcome } from "../core/unnamedNarrator";
import { describeNarratorResemblance, findMissingNarrator } from "../core/missingNarrator";
import type { ExcerptSource } from "../core/mentionExcerpts";
import { rereadMissingNarrator } from "./narratorReread";
import { extractNarratorNotesFor, workNarratorContextOf } from "../core/sceneNarrators";
import { blankMemoLines } from "../core/sceneMemo";
import {
  readNotifiedNarrators,
  rememberNotifiedNarrators,
} from "../core/narratorNoticeStore";
import {
  BASE_SYSTEM_PROMPT,
  characterExtractSchemaFor,
  CHARACTER_EXTRACT_VERSION,
  CharacterExtractResult,
  buildCharacterExtractPrompt,
} from "../prompts/characterExtract";
import { withAiTurnProgress } from "./aiTurn";
import { summarizePersonalities } from "./personalitySummaries";
import {
  logFailure,
  logStep,
  showLog,
  useLogFile,
  workLog,
  type WorkLog,
} from "../core/logger";
import {
  describeExtractionCancelled,
  describeExtractionLog,
} from "../core/runLog";
import { writeExtractedIndex } from "../core/extractedIndexStore";
import { readEpisodeContents } from "./extractionFreshness";
import {
  EPISODE_EXTRACT_LABEL,
  loadEpisodeMergeBase,
  recordEpisodeExtracted,
  resolveEpisodeTarget,
  stageEpisodeUpdates,
  warnNoBody,
  type EpisodeExtractRequest,
  type EpisodeMergeBase,
} from "./extractThisEpisode";
import {
  resolveMaxOutputTokens,
  resolveOutputLimitForSend,
  resolveOutputTokensForPlanning,
  truncatedOutputAdvice,
} from "../ai/outputLimit";
import { PendingUpdateStore } from "../core/pendingUpdates";
import { describeHeldChanges } from "../core/recordChanges";
import { applyPendingCharacterUpdates } from "./applyPendingUpdates";
import { stageNarratorMovesAfterExtraction } from "./narratorMovePending";
import { loadExcerptSources } from "../core/manuscriptSources";
import {
  describeSharedFirstPersonNotices,
  findSharedFirstPersonNotices,
} from "../core/sharedFirstPersonNotice";
import type { ProposalPanel } from "./proposalPanel";
import { ChunkCache } from "../core/chunkCache";
import { measureParts } from "../core/usageLog";
import {
  describeChunkSettings,
  readChunkSettings,
  resolveModelInfoOrWarn,
} from "./chunkSettings";
import {
  AbilitySystemStore,
  createAbilityStore,
  createLocationStore,
  createOrganizationStore,
  createWorldStore,
} from "../core/abilityStore";
import {
  SettingsExtractionAccumulator,
  settingsLoadErrors,
  type SettingsPersistResult,
} from "./extractSettings";
import {
  confirmRun,
  notifyDone,
  suggestAction,
  whenNoticePicked,
  type ConfirmPresave,
} from "../views/notify";
import { dirtyDocumentsInside, saveDirtyDocumentsOf, settleManuscriptsOf } from "./presave";
import { estimateCallsTimeFor } from "../ai/runTimeEstimate";
import { describeCallTimeEstimate } from "../core/etaEstimate";
import {
  callWithRateLimitWait,
  describeRateLimitGiveUp,
  newRateLimitRetryState,
  rateLimitWaitHooks,
} from "./rateLimitRetry";
// 既存の呼び出し側と試験が、ここから読んでいる
export {
  describeRateLimitGiveUp,
  rateLimitWaitMs,
  type RateLimitWaitState,
} from "./rateLimitRetry";

/**
 * 速さを測っていないときの、1チャンクあたりの決め打ちの秒数（設計書6.8.19）。
 *
 * **これまでの目安の値そのもの**である。速さの実測が台帳に入れば、送る量と
 * 速さから出した目安に替わる（`ai/runTimeEstimate.ts`）。ここで遅めの値へ
 * 変えると、測っていない機械すべてに当てずっぽうの数字が出る。
 */
const EXTRACT_FALLBACK_SECONDS_PER_CHUNK = 20;
/** 1話ずつ送る回（「ていねいに」・この話だけ）の、書く量の実測の名前（`GenerateMeta.outputGroup`） */
const EXTRACT_SINGLE_OUTPUT_GROUP = "single";

interface ExtractionFailure {
  chunk: Chunk;
  message: string;
  kind?: AIError["kind"];
}

/**
 * AIの読みをコードで検算して直した分（設計書6.18）。
 *
 * **件数を報告に出す。** 出さないと、資料が黙って変わったことになる。
 */
interface ValidationFixCounts {
  /** 憑依・転生などで体を共有する相手の呼び名を、別名から落としたもの */
  droppedSharedBodyAliases: DroppedAliasRecord[];
  /** 敬称の途中で切れた別名（「母親さ」）として落としたもの */
  droppedTruncatedAliases: DroppedAliasRecord[];
  /** 2人以上が名乗る姓（「中神」「中神くん」）として落としたもの */
  droppedSharedFamilyNameAliases: DroppedAliasRecord[];
  /** 自分の身内を指す別名（息子のレコードの「三門の母」）として落としたもの */
  droppedRelativeAliases: DroppedAliasRecord[];
  /** 本文で何人もをまとめて呼んでいる語（「お子さま」）として落としたもの */
  droppedPluralAliases: DroppedAliasRecord[];
  /** 推測・断りで、関係になっていなかった関係（「明記されていないが〜」） */
  droppedRelations: DroppedRelationRecord[];
  /** 向きが逆だった親族関係を直したもの */
  correctedRelations: CorrectedRelationRecord[];
  /** 関係の欄に入った呼び名を、呼称へ移したもの（2026-10-03） */
  movedAddressRelations: MovedAddressRelationRecord[];
  /** 根拠の台詞が本文の台詞に無い・指示の写しとして外した口調（2026-09-25） */
  droppedSpeechStyles: DroppedSpeechStyleRecord[];
  /** 名前と合わない読みを外したもの（作者の裁定、2026-10-01） */
  droppedReadings: DroppedReadingRecord[];
  /** 主人公でない語り手の場面の一人称として外したもの（2026-10-10） */
  droppedFirstPersons: DroppedFirstPersonRecord[];
}

function collectValidationFixes(
  target: ValidationFixCounts,
  validated: CharacterValidationResult
): void {
  target.droppedSharedBodyAliases.push(...validated.droppedSharedBodyAliases);
  target.droppedTruncatedAliases.push(...validated.droppedTruncatedAliases);
  target.droppedSharedFamilyNameAliases.push(
    ...validated.droppedSharedFamilyNameAliases
  );
  target.droppedRelativeAliases.push(...validated.droppedRelativeAliases);
  target.droppedPluralAliases.push(...validated.droppedPluralAliases);
  target.droppedRelations.push(...validated.droppedRelations);
  target.correctedRelations.push(...validated.correctedRelations);
  target.movedAddressRelations.push(...validated.movedAddressRelations);
  target.droppedSpeechStyles.push(...validated.droppedSpeechStyles);
  target.droppedReadings.push(...validated.droppedReadings);
  target.droppedFirstPersons.push(...(validated.droppedFirstPersons ?? []));
}

interface ExtractionSummaryCounts {
  added: number;
  updated: number;
  rejected: RejectedCharacterCandidate[];
  conflicts: number;
  /**
   * 作中の変化として自動で畳んだ件数。
   * 黙って書き換えたことにしないため、報告に出す（設計書6.18）。
   */
  folded: number;
  /**
   * 根拠（本文の引用）が無いので、本体の値を変えなかった変化の件数
   * （作者の裁定、2026-09-23）。変化としては記録してあり、要確認として
   * 設定資料パネルから認められる。**黙って据え置いたことにしない**
   */
  heldChanges: number;
  /**
   * 性格を以前の形（作中の変化・食い違い）から、面ごとに積む形へ移した人物
   * （作者の裁定、2026-09-24 夜）。**黙って書き換えたことにしない**
   */
  personalityMigrated: string[];
  /**
   * 作者が「別人だ」と決めた呼び名が付いていたため取り込まなかった候補（設計書6.5.8）。
   * 件数だけでなく中身も持つ——どのレコードに何が付いていたかを出さないと、
   * 作者は「更新0名」を抽出の失敗と読んでしまう。
   */
  rejectedDistinct: MergeResult["rejectedDistinct"];
  /**
   * 敬称違いの呼び方を、新規レコードにせず既存の人物へ寄せた分（設計書6.5.9）。
   * AIは敬称違いを別名として返さないので、寄せているのはコード側である。
   * 出さないと、作者からは「何も増えなかった」としか見えない。
   */
  honorificMerges: MergeResult["honorificMerges"];
  /**
   * 作者が退けた関係に一致したため、足さなかった関係（作者の裁定、2026-09-23）。
   * **黙って捨てない**——出さないと、作者は抽出が関係を読み落としたと思う
   */
  skippedRejectedRelations: MergeResult["skippedRejectedRelations"];
  /**
   * 名前の出てこない語り手として新しく作った記録の名前（2026-10-10）。
   * 作者が見ていない人物が増えるので、**黙って増やしたことにしない**
   */
  createdNarrators: string[];
  /** 同じ一人称の人物が2人以上いて、語り手を置けなかったもの */
  unplacedNarrators: MergeResult["unplacedNarrators"];
  failedChunks: number;
  saved: number;
  ambiguous: number;
  unsavedConflicts: number;
  cacheWarnings: number;
  /** 同じ人かもしれない人のまとまり（名前の並び） */
  mergeCandidates: string[][];
  /** AIの読みをコードで検算して直した分 */
  validationFixes: ValidationFixCounts;
  /** モブとして記録された人数。ネームドキャラと区別して示す */
  mobs: number;
  /** 既存人物への更新のうち、承認待ちに回した人数 */
  pendingUpdates: number;
  /** 前の回からの承認待ちのうち、この回では変わらなかった人数（重ねる回だけ） */
  waitingUpdates?: number;
  /**
   * 語り手を捨てた断りを、すでに画面に出した呼び名（作者の裁定、2026-10-01）。
   * 同じ呼び名は2回目から画面の断りへ並べない（操作ログには毎回残る）
   */
  notifiedNarrators: ReadonlySet<string>;
}

/**
 * 作品内の未保存文書を保存し、成功を再検査できた場合だけ実行を許可する。
 *
 * `askInPicker` は原稿エディターのキー（Ctrl+Alt+T など。設計書6.25.10）から
 * 呼んだときに立てる。**右下の知らせには Enter が届かない**——焦点は原稿に
 * 残ったままで、Enter を押すと本文に改行が入る。原稿を打っている最中に押す
 * キーなので未保存は毎回のように起きる。ほかの確認と同じ画面上部の選択窓で
 * 訊き、先頭（Enter）を「保存して実行」にする（作者の要望、2026-10-02）。
 * **メニューからの道は変えない**（作者が覚えている出方を崩さない）。
 */
export async function saveDirtyDocumentsBeforeExtraction(
  work: WorkEntry,
  /** 中止時の文言に埋め込む、実行しようとしている処理名 */
  actionLabel = "設定資料の抽出",
  options: { askInPicker?: boolean } = {}
): Promise<boolean> {
  // 打った直後は、画面の字がまだ文書へ当たっていない。数える前に当て終わるのを待つ
  if (!(await settleManuscriptsOf(work, actionLabel))) return false;
  const dirtyDocuments = dirtyDocumentsInside(work.folderPath);
  if (dirtyDocuments.length === 0) return true;

  const question = `未保存の変更が ${dirtyDocuments.length} 件あります。保存してから実行しますか？`;
  const accepted = options.askInPicker
    ? await confirmRun(question, "保存して実行", { work })
    : (await vscode.window.showWarningMessage(
        question,
        "保存して実行",
        "中止"
      )) === "保存して実行";
  if (!accepted) return false;
  // 保存の手順は確認の窓で保存する道（`features/presave.ts`）と同じものを通す
  return saveDirtyDocumentsOf(work, actionLabel);
}

/** 抽出して保存できる設定の種別 */
export type ExtractKind =
  | "characters"
  | "locations"
  | "abilities"
  | "organizations"
  | "world";

export const ALL_EXTRACT_KINDS: readonly ExtractKind[] = [
  "characters",
  "locations",
  "abilities",
  "organizations",
  "world",
];

export interface ExtractCharactersOptions {
  /**
   * 保存する種別。省略すると全種別。
   *
   * **AIへの問い合わせは絞らない。** P-04aのプロンプトは1回の応答で
   * 全種別を返すので、種別ごとにAIを呼ぶと本文を読む回数だけが増え、
   * 料金と時間が種別の数だけ膨らむのに結果は変わらない。
   *
   * 応答はチャンク単位でキャッシュされる（`feature: character_extract`）ため、
   * 「人物だけ抽出」のあとに「場所だけ抽出」を実行しても**AIは呼ばれず**、
   * 同じ応答から場所を取り出して保存するだけになる。
   * つまり種別を分けても、作者が払う金額と待ち時間は増えない。
   */
  kinds?: readonly ExtractKind[];
  /**
   * 提案パネル。**抽出のあとの「反映するか」をここへ出す**（設計書5.6・6.57.1）。
   *
   * 渡さないと `applyPendingCharacterUpdates` がダイアログの道へ落ちる。
   * **窓口が2つになると、片方を見落とす**——本文の直しは提案パネル、
   * 設定資料の更新は別のダイアログ、では作者が両方を見て回ることになる。
   *
   * 実際に渡し忘れていた（作者の指摘、2026-09-01）。抽出の完了報告から
   * 押す「更新分を反映」だけが、パネルを通らずダイアログを開いていた。
   */
  proposalPanel?: ProposalPanel;
  /**
   * 作品の中の未保存（作者の判断 2026-11-02。`features/presave.ts`）。
   * 確認の窓に「未保存の N 件を保存してから実行します」と書き、［実行］で保存する。
   * 人物設定の未保存もこの数に入る（作品のフォルダーの中なので）
   */
  presave?: ConfirmPresave;
  /**
   * 保存つきの確認で、作者がもう［実行］を選んだ（保存した本文で読み直す2回目）。
   * 確認も競合の問いも出さない。**外から渡さない**——このファイルの中の読み直しだけが立てる
   */
  presaved?: boolean;
  /**
   * この話だけを読む（作者の頼み 2026-12-23。設計書6.17.2「この話だけの抽出」）。
   * 省略すると作品全体（これまでどおり）。
   *
   * **新しい道は作らない。** 頼み方・検算・マージ・保存は作品全体とまったく同じで、
   * 違うのは送る塊（この話の分だけ）と、全話を読んだ前提の後始末をしないことだけ。
   * 作品の語り手は、これまでどおり**全話の本文から**決める（読むのは手元だけで、送らない）
   */
  episode?: EpisodeExtractRequest;
  /**
   * 送り方（`extractPace.ts`）。省略すると、選んで違いが出るときに作者へ訊く。
   * 渡すのは、このファイルの中の読み直し（保存つきの確認のあと）と、窓を出せない試験だけ
   */
  pace?: ExtractPace;
}

/**
 * 本文から登場人物・能力・場所を抽出して保存する。
 *
 * 戻り値は「設定が保存されたか」。
 * 中止・失敗のときに資料Markdownまで作り直しても意味がないため、
 * 呼び出し側が続けて資料を生成してよいかを判断できるようにしている。
 */
export async function extractCharacters(
  work: WorkEntry,
  registry: AIRegistry,
  options: ExtractCharactersOptions = {}
): Promise<FeatureRunResult> {
  const saveKinds = new Set<ExtractKind>(options.kinds ?? ALL_EXTRACT_KINDS);
  // どの話かは、AI の設定より先に決める。話を開いていないだけなのに、AI の側の
  // 失敗を先に見せない
  const target = options.episode
    ? await resolveEpisodeTarget(work, options.episode, {
        unsaved: (options.presave?.count ?? 0) > 0,
      })
    : undefined;
  if (options.episode && !target) return "failed";
  /** 「（この話：第3話）」。作品全体なら空で、これまでの字と1文字も変わらない */
  const scopeNote = target ? `（この話：${target.label}）` : "";
  /**
   * 確認・知らせ・操作の記録に出す名前。**範囲を必ず入れる**——作品全体の抽出と
   * 同じ字だと、作者があとで記録を読んだときに、全話を読んだ回と取り違える
   */
  const runName = `設定資料の抽出${scopeNote}`;

  const resolved = await ensureConfigured(registry, "extract");
  if (!resolved) return "failed";

  // モデル情報はチャンクサイズを決めるのに使う。
  // 取得できないまま既定値で進むと、本来より細かく分割され、
  // ハッシュが変わって既存のキャッシュが全て無駄になる。
  // **手順は1か所にある**（`chunkSettings.ts`。設計書6.27.10）
  const modelInfo = await resolveModelInfoOrWarn({
    registry,
    feature: "extract",
    provider: resolved.provider,
    model: resolved.model,
    actionLabel: runName,
  });
  if (!modelInfo) return "failed";

  const contextWindow = modelInfo.contextWindow;
  // **応答の見込みに実測を使う**（設計書6.65.16の2）。台帳に書ける量の
  // 実測があればそれ、無ければ既定の見込み（8,192）を上限とする
  const outputTuning = { providerId: resolved.provider.id, model: resolved.model };
  const plannedOutputTokens = resolveOutputTokensForPlanning(
    outputTuning.providerId,
    outputTuning.model,
    "character_extract"
  );
  // **場所の確保（上）と、実際に送る上限（下）は別物である**（設計書6.77の
  // 第2段）。上を上限として送ると、測っていないモデルでは上限が設定値の
  // 半分になる。抽出のJSONは途中で切れると解析できず、**そのチャンクが
  // 丸ごと捨てられる**（呼び出し1回ぶんが無駄になる）
  // 出どころごと受け取る。割れない底まで切れたときの案内
  // （`truncatedOutputAdvice`）が、上限の出どころで直し方を言い分けるため
  const sendOutputLimit = resolveOutputLimitForSend(
    outputTuning.providerId,
    outputTuning.model,
    "character_extract"
  );
  const sendOutputTokens = sendOutputLimit.tokens;

  // **本文を空にしてプロンプトを組み、その字数を固定費とする**（設計書6.27.10）。
  // 抽出の指示はいちばん重く、P-04a v5.1 で約11,000字ある。ここを固定の
  // 見込み（12,000字）で持っていたため、プロンプトの改訂に置いていかれた。
  //
  // **既知の名前の一覧は、この測定に入っていない。** 一覧は人物設定を
  // 読んでから（＝チャンクを切ったあと）でないと作れず、しかも抽出が進む
  // あいだに育つ。上限（人物100・能力50・場所50・組織50・世界観150件）で
  // 頭打ちになる数千字ぶんは、送る直前の関所（`ai/contextGuard.ts`）と
  // 逃げ道（`chunkRetry.ts`）が受け止める
  const overheadChars =
    BASE_SYSTEM_PROMPT.length +
    buildCharacterExtractPrompt({
      chunkText: "",
      chapterLabel: "",
      knownCharacterNames: [],
    }).length;

  // 大きさの決め方は1か所へ集めてある（設計書6.23）
  const chunkSettings = readChunkSettings(
    contextWindow,
    {
      overheadChars,
      outputTokens: plannedOutputTokens,
    },
    // 機能名を添えると、待ち時間の上限に収まる大きさにもする（2026-09-23）
    { ...outputTuning, feature: "character_extract" }
  );
  const chunkChars = chunkSettings.chunk.chars;

  // 実際に使うコンテキスト長。**本文以外の量を見込まない**（設計書6.27.10）。
  // 以前は「本文＋固定12,000字」で計算していたが、固定である限り必ず
  // 追い越される。組み上がったプロンプトの実測から決める道
  // （`contextSizeForPrompt`）へ揃え、出力の見込みだけを渡す。

  const scan = await scanWork(work, { announce: !target });
  const memoMarkers = await readMemoMarkers(work);
  if (scan.episodes.length === 0) {
    vscode.window.showWarningMessage("本文ファイルが見つかりません。");
    return "failed";
  }

  // 1話が短い作品では、本文より指示のほうが大きい（実データで2〜3倍）。
  // 隣どうしをまとめて1回で送ると、呼び出し回数も送信量も減る。
  //
  // **決め方は `readChunkSettings` が持っている**（設計書6.23・6.58）。
  // ここには「`mergeChunkChars` を読み、既定は6,000」という**写し**が
  // 残っていた。そのため「モデルによって可変」を選んでいても、
  // **まとめ送信だけが 6,000字で頭打ち**になっていた——チャンクの上限を
  // 上げても束ねる量が増えない、という作者の指摘（2026-09-01）の原因である。
  // 自動のときは `resolveMergeChars` がチャンクの大きさまで詰める。
  const mergeChars = chunkSettings.mergeChars;

  // 競合マーカーを含むファイルはAI処理をブロックする
  const conflicted: string[] = [];
  /** この話だけの回で、読めなかったほかの話（語り手を決める本文から外す） */
  const unreadable: string[] = [];
  const rawChunks: Chunk[] = [];
  /** 「ていねいに」の塊。隣の話とまとめない（長い話が分かれるのは同じ） */
  const carefulChunks: Chunk[] = [];

  for (const ep of scan.episodes) {
    let file: Awaited<ReturnType<typeof readTextFile>>;
    try {
      file = await readTextFile(ep.filePath);
    } catch (error) {
      // この話は読めている。ほかの話が読めないだけで止めない
      if (!target) throw error;
      unreadable.push(ep.fileName);
      continue;
    }
    if (file.hasConflictMarkers) {
      conflicted.push(ep.fileName);
      continue;
    }
    // 全話が1ファイルに入っている形（合本）は、話ごとに分けて送る。
    // まとめて1つの塊にすると、抽出したものに登場話数が1つも付かない。
    // 後書き・リアクションも本文として送ってしまう。
    //
    // **切り方は `core/episodeChunks.ts` に1つだけ置いてある。** ここに
    // 書いてあった手当てを写しで持っていた機能（誤字脱字）と、持って
    // いなかった機能（伏線・推敲・矛盾）が分かれていた（2026-09-12）。
    //
    // `mergeChars` をそのまま渡すのは、**合本だけが Merge Chunk Chars の
    // 指定を無視する**のを避けるためである（設計書6.23）。合本の中の話は
    // もともと1つのファイルの続きで、分けたのは話数を付けるためであって
    // 呼び出しを増やすためではない——実データ（219話・70万字）では
    // 6,000字でまとめると174回になり、分ける前の41回から4倍以上に増えた。
    // 「まとめない」（0）を選んでいるときは、まとめないまま送る
    rawChunks.push(
      ...chunksOfEpisodeFile(ep.filePath, file.text, ep, {
        memoMarkers,
        maxChars: chunkChars,
        mergeChars,
      })
    );
    if (!target) {
      carefulChunks.push(
        ...chunksOfEpisodeFile(ep.filePath, file.text, ep, { memoMarkers, maxChars: chunkChars, mergeChars: 0 }).filter(
          (chunk) => chunk.text.trim() !== ""
        )
      );
    }
  }

  /** 作品全体の塊。この話だけの回でも、作品の語り手はこれから決める */
  const workChunks =
    mergeChars > 0
      ? mergeAdjacentChunks(rawChunks, { maxChars: mergeChars })
      : rawChunks;
  /*
    **送る塊。** この話だけの回は、この話の本文だけを切り直す。作品全体の塊から
    この話を含むものを選ぶと、まとめて送る設定のときに隣の話の本文まで送ってしまう。
    1話が大きければ分かれるのは作品全体と同じ（切り方も同じ部品なので、その話だけで
    1つの塊になる作品では、前に送った答えの控えがそのまま使える）
  */
  let chunks = target
    ? chunksOfSources([target.source], { memoMarkers, maxChars: chunkChars, mergeChars }).filter(
        (chunk) => chunk.text.trim() !== ""
      )
    : workChunks;

  if (target) {
    // この話に競合があれば、もう止めてある。ほかの話の競合では止めず、訊きもしない
    // （外したことは、始めたあとの記録に残す）
  } else if (conflicted.length > 0 && options.presaved) {
    // 1回目（保存の前）に作者が「除外して続行」を選んである。同じことを2回訊かない
    logStep(`設定資料の抽出：未解決の競合 ${conflicted.length} 件を除外（保存のあとの読み直し）`);
  } else if (conflicted.length > 0) {
    const proceed = await suggestAction({
      message:
        `どちらの文を残すか決まっていない話が ${conflicted.length} 件あります（${conflicted
          .slice(0, 3)
          .join(", ")}${conflicted.length > 3 ? " ほか" : ""}）。` +
        "これらのファイルは処理対象から除外されます。",
      runLabel: "除外して続行",
      laterLabel: "中止",
      kind: "warning",
      remember: { id: "conflict.skip.extractCharacters" },
    });
    if (proceed !== "run") return "cancelled";
  }

  if (chunks.length === 0) {
    if (target) warnNoBody(target.label);
    else vscode.window.showWarningMessage("処理できる本文がありません。");
    return "failed";
  }

  const store = new CharacterStore(work);
  /*
    **人物設定の未保存も、確認の窓で保存する**（作者の判断 2026-11-02）。
    作品のフォルダーの中にあるので、確認に書く未保存の数（`presave`）に入っている。
    ［実行］で保存してから読み直すので、ここでは止めない。数えたあとに増えた分は
    保存のあとの見直し（`saveDirtyDocumentsOf`）が拾って止める。
    確認を通らない道（`presave` を渡さない呼び出し）は、これまでどおり止める
  */
  const presaveCount = options.presave?.count ?? 0;
  if ((await store.dirtyDocumentPaths()).length > 0 && presaveCount === 0) {
    await vscode.window.showWarningMessage(
      "未保存の人物設定があります。人物設定を保存してから、もう一度実行してください。"
    );
    return "failed";
  }
  const loaded = await store.loadAll();
  // 能力・場所・組織・世界観も同じ（読めない1件の番号をもう一度使うと、同じ番号が2つできる）
  const loadErrors = [...loaded.errors, ...(await settingsLoadErrors(work, saveKinds))];

  if (loadErrors.length > 0) {
    const msg = loadErrors
      .map((e) => `${e.file}: ${e.message}`)
      .join("\n");
    showLoadErrorNotice(
      work,
      "error",
      `読み込めない設定ファイルがあります。上書きを避けるため処理を中止します。\n${msg}`,
      loadErrors,
      [
        {
          label: "詳細を表示",
          act: async () => {
            const doc = await vscode.workspace.openTextDocument({
              content: msg,
              language: "text",
            });
            await vscode.window.showTextDocument(doc);
          },
        },
        { label: "閉じる" },
      ]
    );
    return "failed";
  }

  // 書き先はここで作品へ向けておく。接続の確認で止まったときの記録は
  // この作品のものである（書き先を向けるだけで、まだ何も書かない）
  useLogFile(work.folderPath);

  const cache = new ChunkCache(work);
  await cache.load();

  // **鍵には、既に分かっている人物の顔ぶれも入る**（2026-09-24 夜）。
  // 人物が増えたら・名前を直したら読み直す。確認画面の件数と送る量も
  // この鍵で数えるので、読み直すぶんが見積もりにそのまま載る
  const cacheKeyBase = characterExtractCacheKey(
    resolved.provider.id,
    resolved.model,
    loaded.characters
  );

  const pendingOf = (list: readonly Chunk[]): Chunk[] =>
    list.filter((c) => !cache.get(c.hash, cacheKeyBase));

  /*
    **目安は送る量と速さから出す**（設計書6.8.19。ノートPCの実機、
    2026-09-23）。「1チャンク20秒」の決め打ちだけだった頃、CPUだけの
    Ollama で5チャンクが「目安 2 分」と出て、実際は約31分かかった。
    CPUだけの機械では本文の読み込みが時間の大半になる。

    送る字数は料金の目安（`buildExtractionCostNotice`）と同じ組み方で
    数える——指示・本文・既知の人物名。速さを測っていなければ、
    これまでの20秒へ落ちる（遅い値を勝手に仮定しない）。
  */
  const knownNamesForEstimate = buildKnownCharacterNamesForPrompt(
    loaded.characters,
    []
  );
  const estimateOf = (list: readonly Chunk[], single: boolean): string | undefined => {
    const estimate = estimateCallsTimeFor({
      providerId: resolved.provider.id,
      model: resolved.model,
      feature: "character_extract",
      outputGroup: single ? EXTRACT_SINGLE_OUTPUT_GROUP : undefined,
      inputChars: list.map(
        (chunk) =>
          BASE_SYSTEM_PROMPT.length +
          buildCharacterExtractPrompt({
            chunkText: chunk.text,
            chapterLabel: describeChunk(chunk),
            knownCharacterNames: knownNamesForEstimate,
          }).length
      ),
      fallbackSecondsPerCall: EXTRACT_FALLBACK_SECONDS_PER_CHUNK,
    });
    return estimate && describeCallTimeEstimate(estimate);
  };

  /*
    **作品全体の回は、送り方をそのつど選ぶ**（作者の答え 2026-12-24。`extractPace.ts`）。
    まとめると塊は必ず減るので、数が同じなら2つは同じ塊で、訊いても変わらない
    （まとめない設定のときも同じ）。
    種別ごとの抽出は、どちらかで全話を読んであれば、その答えから取り出すだけにする
    （訊いて違うほうを選ぶと、済んだはずの全話を送り直す）
  */
  let pace: ExtractPace | undefined;
  if (!target && mergeChars > 0 && carefulChunks.length !== chunks.length) {
    const pendingBy = { fast: pendingOf(chunks), careful: pendingOf(carefulChunks) };
    pace = options.pace;
    if (!pace && options.kinds) {
      if (pendingBy.careful.length === 0) pace = "careful";
      else if (pendingBy.fast.length === 0) pace = "fast";
    }
    pace ??= await askExtractPace(
      work,
      {
        fast: {
          pending: pendingBy.fast.length,
          done: chunks.length - pendingBy.fast.length,
          time: estimateOf(pendingBy.fast, false),
        },
        careful: {
          pending: pendingBy.careful.length,
          done: carefulChunks.length - pendingBy.careful.length,
          time: estimateOf(pendingBy.careful, true),
        },
      },
      { showCalls: !isLocalProviderId(resolved.provider.id), unsaved: presaveCount > 0 }
    );
    if (!pace) return "cancelled";
    if (pace === "careful") chunks = carefulChunks;
  }
  // 1話ずつ送る回は、1回に書く量が、まとめて送る回とまるで違う
  const single = pace === "careful" || target !== undefined;
  const outputGroup = single ? EXTRACT_SINGLE_OUTPUT_GROUP : undefined;

  // 未処理チャンクの件数を先に出して確認を取る
  const pending = pendingOf(chunks);
  /*
    **地の文の一人称の持ち主が、資料に1人もいない作品か**（D0162 の②。設計書6.5.9）。
    このまま AI が語り手を返さなければ、コードが「語り手（僕）」を登録し、その人の設定だけを
    もう1回読ませる。読んでいない話があると、語り手の名前がそこに出ているかもしれないので見ない。
    この話だけの回も同じ
  */
  const narratorSources =
    !target && saveKinds.has("characters") && conflicted.length + unreadable.length === 0
      ? await sourcesIfNarratorMissing(work, loaded.characters)
      : [];
  /** この回で AI を呼ぶことを、作者が確認で選んだか（処理済みだけの回は呼ばない） */
  let aiConfirmed = false;

  // **未保存があるときは、処理済みばかりでも確認を出す**（作者の判断 2026-11-02）。
  // ここで読んだのは保存前のファイルなので「処理済み」は当てにならない
  if (pending.length === 0 && presaveCount === 0) {
    // キャッシュだけで完結するのでAIには接続しない。
    // Ollamaが落ちていても再反映はできるため、ここで疎通を求めない。
    //
    // 種別ごとの抽出が安く済むのはここである。キャッシュの鍵に種別は
    // 入っていないので、一度どれかを抽出していれば、別の種別を選んでも
    // AIは呼ばれず、同じ応答から取り出して保存するだけになる
    vscode.window.showInformationMessage(
      (target ? `${runName}：この話は処理済みです。` : "すべてのチャンクが処理済みです。") +
        "AIは呼ばず、保存済みの応答から設定を取り出して反映します。"
    );
  } else {
    // AIを呼ぶ前に疎通を確認する。
    // ここで確認しないと、接続できないまま全チャンクを順に試し、
    // 待たされた末に「失敗 N 件」とだけ言われることになる。
    if (
      !(await confirmProviderReachable(
        resolved.provider,
        runName,
        resolved.model
      ))
    ) {
      return "failed";
    }

    const timeEstimate = estimateOf(pending, single);
    // 表示する上限と、実際に送る上限を同じ値にする。
    // 金額に関わる表示なので、送っていない上限を目安として出さない
    const configuredMaxOutputTokens = resolveMaxOutputTokens();
    const costNotice = buildExtractionCostNotice(
      resolved.provider.id,
      resolved.provider.isPaid,
      pending,
      // 目安は「実際に送るもの」で測る。裏付け用の全件ではなく、
      // プロンプトへ渡すぶん（人数で切ったもの）を渡す
      buildKnownCharacterNamesForPrompt(loaded.characters, []),
      configuredMaxOutputTokens
    );
    const message =
      // 作品全体の確認には題が無い（文は変えない）。この話だけの回は、どの話かを1行目に出す
      (target
        ? `${runName}${target.label.includes(target.fileName) ? "" : ` ${target.fileName}`}\n`
        : "") +
      (pace ? `読み方: ${describeExtractPace(pace)}\n` : "") +
      `${chunks.length} チャンク中 ${pending.length} 件を処理します` +
      `（処理済み ${chunks.length - pending.length} 件はスキップ）。\n` +
      `モデル: ${resolved.model}${localAiDestinationNotice(resolved.provider.id)} / ` +
      (timeEstimate ?? "目安は出せません") +
      "\n" +
      costNotice +
      (narratorSources.length > 0
        ? "\n地の文の語り手が見つからなければ、その人の設定を読むために、もう1回AIを呼びます。"
        : "") +
      (saveKinds.has("characters")
        ? "\n性格の記録が3つ以上ある人物は、短い要約も作ります（1人につき1回、AIを呼びます）。" +
          summaryCountNote(target ? 0 : planPersonalitySummaries(loaded.characters, PERSONALITY_SUMMARY_VERSION).length)
        : "");
    if (options.presaved) {
      // 保存つきの確認でもう［実行］が選ばれた読み直し（2回目）。同じことを訊かない
      logStep(
        `${runName}：保存つきの確認で実行が選ばれたので、保存した本文で読み直しました\n${message}`
      );
    } else {
      const confirmed = await confirmRun(message, "実行", {
        // **この話だけの回は、覚えも別にする**（`confirmMemory.ts`）
        remember: target
          ? { id: "ai.run.extractThisEpisode", ai: confirmAiOf(resolved.provider, resolved.model) }
          : {
              // 「ていねいに」は回数が何倍にもなる。「速く」で覚えた答えで、料金の目安を見せずに通さない
              id: pace === "careful" ? "ai.run.extractCharactersCareful" : "ai.run.extractCharacters",
              ai: confirmAiOf(resolved.provider, resolved.model),
            },
        // **どの作品かを確認画面に出す**（ノートPCの実機、2026-09-23）。
        // 詳細メニューの抽出は作品一覧の選択へ訊かずに進むので、一覧の
        // 行を誤ってクリックしていると、別の作品で確認まで進む
        work,
        presave: options.presave,
      });
      if (!confirmed) return "cancelled";
    }
    aiConfirmed = true;
    // 保存した。**読んだ本文と人物設定は保存前のもの**なので、初めから読み直す
    if (presaveCount > 0) {
      return extractCharacters(work, registry, {
        ...options,
        presave: undefined,
        presaved: true,
        // 選んだ送り方のまま読み直す（同じことを2回訊かない）
        pace,
      });
    }
  }

  /*
    **「開始」は、確認で「実行」が押されたあとに書く**（ノートPCの実機、
    2026-09-23）。確認より前に書いていたので、キャンセルした回にも
    作品のログへ「抽出を開始」の1行が残った——しかも誤って選ばれていた
    **作者の本物の作品**のログに。キャンセルした回は、その作品のログに
    何も書かない（何も始めていない）。

    止まったときに後から追えるよう、ここからのログをファイルにも残す
    （書き先は上で向けてある。確認のあいだに別の操作が向け直していても
    困らないよう、書く直前にもう一度向ける）。
  */
  useLogFile(work.folderPath);
  // **ここから先の行は、この作品のログへ書き続ける**（`workLog`）。AIを待つ
  // あいだに別の作品の画面が開かれると共有の書き先が向け直され、終わりの行が
  // 別の作品のログへ紛れた（2026-10-10 の実機、窓2つ）
  const log = workLog(work.folderPath);
  log.step(
    `抽出を開始: ${work.title}${scopeNote} / ${resolved.provider.displayName} / ` +
      `${resolved.model} / ${chunks.length}チャンク / ` +
      (pace ? `${describeExtractPace(pace)} / ` : "") +
      // **なぜこの大きさか**も残す。待ち時間に収めるために縮めた回
      // （2026-09-23）は、書かないと作者には設定が効いていないように見える
      `${describeChunkSettings(chunkSettings)} / v${CHARACTER_EXTRACT_VERSION}`
  );
  if (target && conflicted.length + unreadable.length > 0) {
    log.step(
      `${runName}：作品の語り手を決める本文から、ほかの話を外しました（` +
        [
          conflicted.length > 0 ? `残す文が決まっていない話 ${conflicted.length}件：${conflicted.join("・")}` : "",
          unreadable.length > 0 ? `読めない ${unreadable.length}件：${unreadable.join("・")}` : "",
        ]
          .filter(Boolean)
          .join(" / ") +
        "）"
    );
  }

  /**
   * AIの読みをコードで検算して直した分（設計書6.18）。
   * **黙って書き換えたことにしない**ので、件数を完了報告に出す。
   */
  const validationFixes: ValidationFixCounts = {
    droppedSharedBodyAliases: [],
    droppedTruncatedAliases: [],
    droppedSharedFamilyNameAliases: [],
    droppedRelativeAliases: [],
    droppedPluralAliases: [],
    droppedRelations: [],
    correctedRelations: [],
    movedAddressRelations: [],
    droppedSpeechStyles: [],
    droppedReadings: [],
    droppedFirstPersons: [],
  };
  const failures: ExtractionFailure[] = [];
  let cacheWarnings = 0;
  let cancelled = false;
  /** 実行中にAIへ接続できなくなり、残りのチャンクを諦めたか */
  let connectivityLost = false;
  let consecutiveConnectivityFailures = 0;
  /** レート上限で待った回数と合計時間。待ち続けないための歯止め */
  const rateLimit = newRateLimitRetryState();

  // 同じAI応答から能力・場所も取り出す。種別ごとにAIを呼ばないための仕組み。
  // 既存の総称が決まっていれば、チャンクごとに揺れないよう引き継ぐ。
  const abilitySystem = await new AbilitySystemStore(work).load();
  const existingAbilities = (await createAbilityStore(work).loadAll()).records;
  const existingLocations = (await createLocationStore(work).loadAll()).records;
  const existingOrganizations = (
    await createOrganizationStore(work).loadAll()
  ).records;
  const existingWorld = (await createWorldStore(work).loadAll()).records;
  const settings = new SettingsExtractionAccumulator(
    initialAbilityTermOf(abilitySystem)
  );
  /*
    **チャンクごとの受け入れ（検算 → 集める）は core にある**
    （`ExtractionReplay`。2026-10-02）。外部AIの抽出を資料へ保存する道
    （MCP `novel.extract.commit`）が同じ順を通るので、写しを持たない。

    既存の人物名（切れた別名を弾く裏付け）と、作者が手で書いた人物の名前
    （その人の別名はコードでも触らない。規則2）、既存の能力・場所・組織の
    名前（AIに「既知」として見せた名前）は、**ここで1回だけ**組まれる——
    チャンクごとに作り直すと、その回の抽出で増えた名前まで裏付けに混ざり、
    同じ資料でも実行のたびに結果が変わる
  */
  /*
    **作品の語り手は、全話を繋いだ本文で1回だけ決める**（2026-10-10。設計書6.5.12）。
    場面ごとに一人称の語り手が入れ替わる作品で、主人公でない語り手の場面の
    答えを主人公の記録にしないための断り書きと検算に使う。決め方は矛盾検知・
    推敲と同じ（`detectNarrator`）。決まらない作品では今までと何も変わらない
  */
  const workNarrator = workNarratorContextOf(
    workChunks.map((chunk) => blankMemoLines(chunk.text, memoMarkers)).join("\n"),
    loaded.characters
  );
  const replay = new ExtractionReplay(
    {
      characters: loaded.characters,
      abilities: existingAbilities,
      locations: existingLocations,
      organizations: existingOrganizations,
      world: existingWorld,
    },
    settings,
    workNarrator
  );
  const extractedAll = replay.extracted;
  /** 答えのある塊（控えから使った分と、この回に答えが返った分）。途中で止まったとき、次の回へ引き継ぐ */
  const answered: Chunk[] = [];
  const rejectedCandidates = replay.rejected;

  // **ほかの一括処理と重ならないよう、実行の札を取る**（設計書6.76）。
  // 関所（送信を1件ずつ）だけだと、機能どうしが交互に流れて
  // モデルの読み込み直しが往復する
  await withAiTurnProgress(
    `設定資料を抽出しています${scopeNote}`,
    { label: runName, onCancelled: () => (cancelled = true) },
    async (progress, token) => {
      const controller = new AbortController();
      token.onCancellationRequested(() => {
        cancelled = true;
        controller.abort();
      });

      let done = 0;

      /**
       * 処理待ちの列。**処理中に増えることがある。**
       * まとめて送ったせいで出力が切り詰められた場合、
       * 元の話ごとに分け直してここへ戻す（丸ごと捨てるより通る見込みがある）。
       */
      const queue = [...chunks];

      for (let position = 0; position < queue.length; position++) {
        const chunk = queue[position];
        if (token.isCancellationRequested) break;

        const cached = cache.get(chunk.hash, cacheKeyBase);
        if (cached) {
          // キャッシュにも能力・場所が入っている。同じ応答を使い回す
          const validated = replay.accept(
            cached as CharacterExtractResult,
            chunk
          );
          collectValidationFixes(validationFixes, validated);
          answered.push(chunk);
          done++;
          continue;
        }

        const label = describeChunk(chunk);
        progress.report({
          message: `${done + 1}/${queue.length}  ${label}`,
          increment: 100 / queue.length,
        });

        // 応答が返らないまま止まった場合、記録はこの行で終わる。
        // どのチャンクで止まったかが分かるようにしておく
        log.step(`AIへ送信: ${done + 1}/${queue.length} ${label}`);
        const startedAt = Date.now();

        // 既知の人物名を渡して同一人物判定を助ける。
        // **上限は人数で数える**（名前の件数で切ると、別名の多い作品で
        // 後ろの人物が丸ごと落ちる。`buildKnownCharacterNamesForPrompt`）
        const knownNames = buildKnownCharacterNamesForPrompt(
          loaded.characters,
          extractedAll
        );

        const known = {
          characters: knownNames,
          abilities: settings.knownAbilityNames(existingAbilities).slice(0, 50),
          locations: settings.knownLocationNames(existingLocations).slice(0, 50),
          organizations: settings
            .knownOrganizationNames(existingOrganizations)
            .slice(0, 50),
          // 世界観の見出しは15字以内と短く、これを渡す目的は
          // **同じ事柄が別の見出しで増えるのを防ぐこと**そのものである。
          // 219話の作品では50件では足りず、途中から効かなくなる
          worlds: settings.knownWorldNames(existingWorld).slice(0, 150),
        };
        const userPrompt = buildCharacterExtractPrompt({
          chunkText: chunk.text,
          chapterLabel: label,
          knownCharacterNames: known.characters,
          knownAbilityNames: known.abilities,
          knownLocationNames: known.locations,
          knownOrganizationNames: known.organizations,
          knownWorldNames: known.worlds,
          abilityTerm: settings.currentAbilityTerm() ?? undefined,
          // 主人公でない語り手の場面があるチャンクだけ断り書きを、作者の語り手の印が
          // 掛かる話だけ印の文を添える（5.10・2026-12-06。印の無い作品ではこれまでと同じ）
          ...extractNarratorNotesFor(chunk, workNarrator, loaded.characters),
        });

        const callAI = () =>
          resolved.provider.generate({
            systemPrompt: BASE_SYSTEM_PROMPT,
            userPrompt,
            model: resolved.model,
            temperature: 0.2,

            maxOutputTokens: sendOutputTokens,
            plannedOutputTokens,
            jsonSchema: characterExtractSchemaFor(resolved.provider.id),
            disableThinking: true,
            signal: controller.signal,
            meta: {
              feature: "character_extract",
              outputGroup,
              workFolder: work.folderPath,
              parts: measureParts(userPrompt, {
                本文: chunk.text.length,
                既知名: Object.values(known).reduce(
                  (sum, list) => sum + list.join("").length,
                  0
                ),
              }),
            },
          });

        try {
          // 無料枠は毎分の呼び出し回数が少なく、すぐ上限に当たる。
          // サーバーが待ち時間を指定してきたら守って同じチャンクをやり直す。
          // 上限で弾かれた呼び出しは課金対象にならないので、
          // 失敗として捨てるより待って続けるほうが作者の損が少ない。
          // 待ちの決まり（1回90秒まで・合計は「最後に通ってから」180秒）は
          // `rateLimitRetry.ts` に1つだけ置く。
          const res = await callWithRateLimitWait(
            callAI,
            rateLimit,
            rateLimitWaitHooks({
              sleep: (ms) => delay(ms, token),
              report: (message) => progress.report({ message }),
              log: log.step,
              position: () => `${done + 1}/${queue.length}`,
            })
          );

          // 応答が返った時点で接続は生きている。連続失敗の数え直し
          consecutiveConnectivityFailures = 0;
          log.step(
            `応答を受信: ${done + 1}/${queue.length} ${label} ` +
              `（${Math.round((Date.now() - startedAt) / 1000)}秒）`
          );

          if (res.truncated) {
            // 出力が入り切らなかったチャンクは、小さくして試し直す。
            // 部分的なJSONは解析できないので、ここで諦めると
            // この呼び出しぶんがまるごと無駄になる（実データで39件中33件）。
            //   1. まとめたものなら、元の話ごとに戻す
            //   2. 1話でも入り切らないなら、半分に割る
            // **底は `MIN_CHUNK_CHARS`（1,500字）。** 既定の1,000字だと、
            // 「割りすぎると文の途中で切れて誤検出のもとになる」という
            // `chunkRetry.ts` の底と食い違う（同じ本文が、通った道によって
            // 違う細かさまで割られる）
            const split = splitForRetry(chunk, MIN_CHUNK_CHARS);
            if (split && split.length > 1) {
              // **いま処理中の位置の直後へ挿す。** 末尾へ回してはいけない。
              // 抽出は既知の名前（`buildKnownCharacterNames`）を積みながら
              // 進むので、後回しにするとその話だけ**渡される既知名が変わる**
              // ——キャッシュの中身が「分け直しが起きたかどうか」に依存し、
              // 同じ本文・同じモデルでも回ごとに違う結果が残る
              queue.splice(position + 1, 0, ...split);
              // **同じ大きさの残りも、先に割っておく。**
              // 1件ずつ失敗を繰り返すと、その回数だけ呼び出しが無駄になる
              // （実データでは39チャンク中33件が同じ理由で失敗した）
              const tooBig = chunk.text.length;
              let presplit = 0;
              // いま挿した断片は既に割ってあるので、その後ろから見る
              for (
                let rest = position + 1 + split.length;
                rest < queue.length;
                rest++
              ) {
                if (
                  !shouldPresplitChunk({
                    chunkChars: queue[rest].text.length,
                    tooBigChars: tooBig,
                    // **キャッシュを先に引く。** 命中しているものを割ると、
                    // その命中を捨てたうえ二度と当たらない鍵を作る
                    cached:
                      cache.get(queue[rest].hash, cacheKeyBase) !== undefined,
                  })
                ) {
                  continue;
                }
                // ここも切り詰められた本人と同じ手順・同じ底で分ける。
                // 半分に割るだけだと、まとめたものの内訳が消える
                const smaller = splitForRetry(queue[rest], MIN_CHUNK_CHARS);
                if (!smaller || smaller.length <= 1) continue;
                queue.splice(rest, 1, ...smaller);
                presplit++;
              }
              log.step(
                `出力上限のため ${describeChunk(chunk)} を ${split.length}件へ分け直します` +
                  (presplit > 0
                    ? `（同じ大きさの残り ${presplit}件も先に分けます）`
                    : "")
              );
              done++;
              continue;
            }
            // **文言は自前で書かない**（作者の決定 2026-11-23）。読める長さに
            // 届いて切れた回に「出力上限を増やす」と言うと、直らない操作を
            // 勧めることになる。直し方の言い分けは共通の部品に任せる
            failures.push({
              chunk,
              message: truncatedOutputAdvice(sendOutputLimit, res),
            });
            done++;
            continue;
          }

          if (!res.text.trim()) {
            failures.push({
              chunk,
              message:
                "AIの応答が空でした。" +
                "出力上限とモデル設定を確認してください。",
            });
            done++;
            continue;
          }

          const parsed = parseResult(res.text);
          if (!parsed) {
            failures.push({
              chunk,
              message:
                "応答をJSONとして解析できませんでした。" +
                "出力上限とモデル設定を確認してください。",
            });
          } else {
            // AIに「既知の登場人物」として見せた顔ぶれ（既存＋この回の分）で
            // 検算する。その名前で返った人物は、本文に名前が無くても根拠なしに
            // しない（`ExtractionReplay.accept`）
            const validated = replay.accept(parsed, chunk);
            collectValidationFixes(validationFixes, validated);
            // 繰り返しで途中止めした答えも控え、印を残す（設計書6.77 の 15）
            await cache.set(chunk.hash, cacheKeyBase, parsed, {
              stoppedEarly: res.stoppedEarly,
            });
            answered.push(chunk);
          }
        } catch (e) {
          if (
            e instanceof AIError &&
            e.kind === "aborted" &&
            (cancelled || token.isCancellationRequested)
          ) {
            break;
          }

          // **入らなかったなら、小さくして試し直す**（設計書6.27.10）。
          // 出力が切り詰められたときと同じ扱いだが、こちらは送る前に
          // 分かっているので、無駄な呼び出しが1回も起きていない
          if (isContextOverflow(e)) {
            const retry = retryOnOverflow(chunk, e);
            if (retry.kind === "split") {
              // 切り詰められたときと同じく、**いま処理中の位置の直後へ挿す**
              // （末尾へ回すと、その話だけ渡される既知名が変わる）
              queue.splice(position + 1, 0, ...retry.parts);
              log.step(`${describeChunk(chunk)}: ${retry.note}`);
              done++;
              continue;
            }
            // 下限まで割っても入らない。**黙って飛ばさず、失敗として数える**
            failures.push({ chunk, message: retry.note });
            done++;
            continue;
          }

          failures.push(
            toExtractionFailure(log, chunk, e, {
              provider: resolved.provider.displayName,
              model: resolved.model,
            })
          );
          if (e instanceof AIError && isFatalProviderFailure(e.kind)) {
            // まとめ実行・全工程実行の段なら「途中で止まった」と渡す（設計書6.120.7）
            reportStepStopped("extract", e, resolved.provider.displayName);
            done++;
            break;
          }
          // 実行中にAIが落ちた・回線が切れた場合、残りも同じ理由で失敗する。
          // 単発の揺らぎは許容しつつ、連続したら待たせずに打ち切る。
          if (e instanceof AIError && isConnectivityFailure(e.kind)) {
            consecutiveConnectivityFailures++;
            if (
              consecutiveConnectivityFailures >= CONNECTIVITY_FAILURE_LIMIT
            ) {
              connectivityLost = true;
              done++;
              break;
            }
          }
          // 1チャンクの失敗で全体を止めない
        }

        done++;
      }

      log.step(
        `チャンクの処理を終了: ${done}/${queue.length} ` +
          `（失敗 ${failures.length}件${cancelled ? " / 中止された" : ""}）`
      );

      try {
        await cache.save();
      } catch {
        // キャッシュは再生成可能。人物抽出結果の永続化は継続する。
        cacheWarnings++;
      }
    }
  );

  if (cancelled) {
    // **中止も記録に残す**（作者の裁定、2026-09-19）。知らせは消えるので、
    // 「押したのに資料が増えていない」の理由が後から追えなくなる
    useLogFile(work.folderPath);
    log.step(describeExtractionCancelled(runName));
    notifyDone(
      `${runName}を中止しました。完了済みの処理は次回再利用されます。`
    );
    return "cancelled";
  }

  /** 承認待ちに回した更新の件数。要約で作者へ知らせる */
  let pendingUpdateCount = 0;
  /** そのうち、前からの更新案の上に積み直した件数 */
  let restagedCount = 0;
  /** 保留に失敗した場合の説明。要約の先頭へ足す */
  let settingsNoticePrefix = "";

  // 人物を保存しない指定なら、統合そのものを行わない。
  // これだけで承認待ちへの保留も新規保存も起きず、件数も0のままになる
  //
  // **マージと新規・既存の振り分けは core にある**（`planCharacterSave`。
  // 2026-10-02）。外部AIの抽出を資料へ保存する道が同じものを通る
  /*
    **この話だけの回は、承認待ちの更新案の上に合わせる**（`core/pendingMergeBase.ts`）。
    作品全体の回は毎回全話の答えを通すので台帳から作り直してよいが、1話ぶんで
    作り直すと、承認していないほかの話の登場話数と値が更新案から消える。
    頼み方・検算・控えの鍵に使った台帳（`loaded`）は差し替えない

    **送り方を選べる作品の、作品全体の回も同じ**（2026-12-24）。「ていねいに」で承認待ちになった値は、
    「速く」の答えには無いことがある。台帳から作り直すと、送り方を替えて回しただけで黙って消える
  */
  let episodeBase: EpisodeMergeBase | undefined;
  if ((target || pace) && saveKinds.has("characters")) {
    try {
      episodeBase = await loadEpisodeMergeBase(work, store);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log.step(`${runName}：合わせる相手を読めなかったので、保存しませんでした（${reason}）`);
      void vscode.window.showErrorMessage(
        `${target ? EPISODE_EXTRACT_LABEL : runName}の結果は保存していません。${reason}` +
          "直してから、もう一度実行してください（AIの答えは保存してあるため、呼び直しません）。"
      );
      return "failed";
    }
  }
  const characterPlan = saveKinds.has("characters")
    ? planCharacterSave(
        episodeBase?.characters ?? loaded.characters,
        extractedAll,
        workNarrator,
        // 読めなかった話が残る回では足さない（語り手の名前がそこに出ているかもしれない）
        failures.length === 0 && !connectivityLost ? narratorSources : []
      )
    : undefined;
  const merged = characterPlan?.merged;
  const missingNarrator = characterPlan?.missingNarrator;
  let narratorNote = "";
  if (characterPlan && merged && missingNarrator) {
    const at = characterPlan.created.findIndex(
      (character) => character.unnamedNarrator?.firstPerson === missingNarrator.firstPerson
    );
    if (at >= 0) {
      const name = characterPlan.created[at].name;
      let filled = 0;
      if (aiConfirmed) {
        try {
          const answer = await rereadMissingNarrator({
            work,
            provider: resolved.provider,
            model: resolved.model,
            record: characterPlan.created[at],
            missing: missingNarrator,
            characters: merged.characters,
          });
          if (typeof answer === "object") {
            characterPlan.created[at] = answer.record;
            filled = answer.filled;
          }
          log.step(
            `${runName}：「${name}」の設定の読み直し：` +
              (typeof answer === "object"
                ? `${filled}項目を記入`
                : answer === "cancelled"
                  ? "中止"
                  : "答えを読めなかった")
          );
        } catch (error) {
          // 読めなくても登録は残す。抽出の結果まで捨てない
          useLogFile(work.folderPath);
          logFailure(`「${name}」の設定の読み直しに失敗（登録は続行）`, {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (filled === 0) {
        narratorNote +=
          `\n「${name}」の設定は、まだ空です。設定資料で「${name}」を開き、［編集］→［AI］→［AIで再読込］を押すと記入の案が出ます。`;
      }
      const resemblance = describeNarratorResemblance(missingNarrator);
      if (resemblance) narratorNote += `\n${resemblance}`;
    }
  }
  const baseCounts: ExtractionSummaryCounts = {
    added: merged?.added.length ?? 0,
    updated: merged?.updated.length ?? 0,
    rejected: rejectedCandidates,
    conflicts: merged?.conflicts.length ?? 0,
    folded: merged?.folded.length ?? 0,
    heldChanges: merged?.heldChanges.length ?? 0,
    personalityMigrated: merged?.personalityMigrated ?? [],
    rejectedDistinct: merged?.rejectedDistinct ?? [],
    honorificMerges: merged?.honorificMerges ?? [],
    skippedRejectedRelations: merged?.skippedRejectedRelations ?? [],
    createdNarrators: (characterPlan?.created ?? [])
      .filter((character) => character.unnamedNarrator !== undefined)
      .map((character) => character.name),
    unplacedNarrators: merged?.unplacedNarrators ?? [],
    failedChunks: failures.length,
    saved: 0,
    ambiguous: 0,
    unsavedConflicts: 0,
    cacheWarnings,
    mergeCandidates: merged ? duplicateNames(merged) : [],
    validationFixes,
    mobs: merged?.characters.filter((character) => character.isMob).length ?? 0,
    pendingUpdates: 0,
    notifiedNarrators: await readNotifiedNarrators(work),
  };

  // 既存人物への変更は、その場では書き込まずに保留へ回す。
  // このプロジェクトは正規ファイルを上書きしないため以前は必ず失敗しており、
  // 作品を書き進めても既存人物の情報がまったく増えなかった。
  // 作者が内容を見て承認したときにだけ反映する。
  const newCharacters = characterPlan?.created ?? [];
  const updatedCharacters = characterPlan?.updated ?? [];

  /*
    **性格の要約を作る**（作者の答え D0271「抽出するたびに作ります」。設計書6.5.10）。
    既存の人物への変更は承認待ちに入るので、要約も同じ更新案に載せる（別に書くと、承認するまで
    前の性格の要約が出る）。変更の無い人物の分だけ、その場で書く。AI を使うと確認していない回
    （控えの答えだけで済む回）では呼ばない
  */
  if (characterPlan && aiConfirmed && !connectivityLost && !rateLimit.gaveUp) {
    const planned = [...newCharacters, ...updatedCharacters];
    const plannedIds = new Set(planned.map((character) => character.id));
    let untouched: Character[] = [];
    try {
      // 前からの更新案がある人物は書かない。案は人物を丸ごと持つので、いま書いても承認で消える
      const waiting = new Set((await new PendingUpdateStore(work).loadAll()).updates.map((update) => update.character.id));
      // 1話だけの抽出で、関わりのない人物ぶんまで AI を呼ばない
      untouched = target
        ? []
        : loaded.characters.filter((character) => !plannedIds.has(character.id) && !waiting.has(character.id));
    } catch (error) {
      // 更新案を読めなくても、抽出の結果は捨てない。変更の無い人物の要約を、次の回に回すだけ
      log.step(`性格の要約：更新案を読めないため、今回の変更がある人物だけにします: ${error instanceof Error ? error.message : String(error)}`);
    }
    const made = await summarizePersonalities(work, resolved.provider, resolved.model, [...planned, ...untouched]);
    for (const character of planned) {
      const summary = made.get(character.id);
      if (summary) character.personalitySummary = summary;
    }
    for (const character of untouched) {
      const personalitySummary = made.get(character.id);
      if (!personalitySummary) continue;
      try {
        // 待つ間に作者が直していれば、控えのハッシュと合わずに投げる。その人物は次の回に任せる
        await store.update({ ...character, personalitySummary });
      } catch (error) {
        log.step(`性格の要約を書けませんでした（${character.name}）: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  if (updatedCharacters.length > 0) {
    try {
      if (episodeBase) {
        const { staged, held } = await stageEpisodeUpdates(work, updatedCharacters, episodeBase);
        pendingUpdateCount = staged;
        restagedCount = updatedCharacters.filter((character) => episodeBase?.overlaid.has(character.id)).length;
        if (held.length > 0) {
          settingsNoticePrefix =
            `\n${held.join("・")} の変更は承認待ちにしていません。` +
            "読み込めない更新案が残っているためです（.aiwriter/pending-characters の中のファイルを確認してください）";
          log.step(`${runName}：読めない更新案があるため、承認待ちにしなかった人物：${held.join("・")}`);
        }
      } else {
        await new PendingUpdateStore(work).stage(updatedCharacters);
        pendingUpdateCount = updatedCharacters.length;
      }
      baseCounts.pendingUpdates = pendingUpdateCount;
    } catch (error) {
      settingsNoticePrefix =
        "\n既存人物の更新案を保留できませんでした: " +
        (error instanceof Error ? error.message : String(error));
    }
  }

  /*
    **承認待ちに重ねる回は、同じ答えなら「更新 0名」になる**（2026-12-24）。前からの分が
    残っていることを言わないと、作者は承認するものが無いと思う
  */
  const waitingUpdateCount = Math.max(0, (episodeBase?.overlaid.size ?? 0) - restagedCount);
  baseCounts.waitingUpdates = waitingUpdateCount;

  if (newCharacters.length > 0) {
    if ((await store.dirtyDocumentPaths()).length > 0) {
      await vscode.window.showWarningMessage(
        "保存直前に未保存の人物設定が見つかりました。作者の変更を保護するため、抽出結果は保存しませんでした。"
      );
      return "failed";
    }
    try {
      await store.saveAll(newCharacters);
      baseCounts.saved = newCharacters.length;
      /*
        **シリーズの作品に同じ名前があれば、候補として並べる**（6.95.3）。

        保存が終わってから訊くのは、写す先のレコードが要るためである。
        **自動では合体しない**——既定は「別人として扱う」で、作者が選んだ
        ものだけ紹介・読み仮名・別名を写す。つないでいなければ何も起きない。

        ここで失敗しても抽出は成功させる。つながりは味付けであって、
        設定資料を作るための前提ではない（設計書6.95.2）
      */
      try {
        const { offerSeriesCharacterMatches } = await import(
          "./seriesCharacterCandidates.js"
        );
        await offerSeriesCharacterMatches(work, newCharacters);
      } catch (error) {
        log.step(
          "シリーズの人物候補を出せませんでした: " +
            (error instanceof Error ? error.message : String(error))
        );
      }
    } catch (error) {
      if (!(error instanceof CharacterStoreError)) throw error;
      const persistence = persistenceCountsForSaveError(
        error,
        newCharacters
      );
      baseCounts.saved = persistence.saved;
      baseCounts.ambiguous = persistence.ambiguous;
      baseCounts.unsavedConflicts = persistence.unsaved;
      const classification = describeCharacterStoreError(error);
      const recovery = describeFailureRecoveries(failures);
      const hasSettingsFailure = failures.some((failure) =>
        failure.kind ? shouldOfferSettings(failure.kind) : false
      );
      const actions = [
        ...(failures.length > 0 ? ["詳細を表示"] : []),
        ...(error.recoveryPaths.length > 0 ? ["回復パスを表示"] : []),
        ...(hasSettingsFailure ? ["設定を開く"] : []),
      ];
      const protectionMessage =
        persistence.saved === 0 && persistence.ambiguous === 0
          ? "作者の変更を保護するため保存しませんでした。" +
            "抽出結果は未保存です。"
          : "作者の変更を保護するため保存処理を途中で停止しました。";
      const reconciliationMessage =
        persistence.ambiguous > 0
          ? "保存状態を確定できない人物があります。" +
            "保存先と回復ファイルを手動で照合してください。\n"
          : "";
      const failedSummary = buildExtractionSummary(baseCounts);
      await rememberNotifiedNarrators(
        work,
        baseCounts.notifiedNarrators,
        selectNewNarratorNames(baseCounts.rejected, baseCounts.notifiedNarrators)
      );
      const action = await vscode.window.showErrorMessage(
        `${target ? `${runName}：` : ""}${classification}${protectionMessage}\n${reconciliationMessage}` +
          failedSummary +
          (recovery ? `\n対応: ${recovery}` : ""),
        ...actions
      );
      if (action === "詳細を表示") {
        await showFailureDetails(failures);
      } else if (action === "回復パスを表示") {
        await showRecoveryPaths(error.recoveryPaths);
      } else if (action === "設定を開く") {
        await vscode.commands.executeCommand(
          "workbench.action.openSettings",
          `novelai.${resolved.provider.id}`
        );
      }
      return "failed";
    }
  }

  // 能力・場所を保存する。人物の保存が終わってから行うのは、
  // 人物側で保存を中止した場合に設定だけ書き込まれるのを避けるため。
  let settingsNotice = settingsNoticePrefix;
  /** 指示文として落とした決まり。**中身は操作ログにだけ残す**（下の log.step） */
  let echoedRules: string[] = [];
  /** 以前の抽出で保存されていた指示文。**今回落とした分とは分けて記録する** */
  let staleRules: string[] = [];
  try {
    const persisted = await settings.persist(work, saveKinds);
    settingsNotice = describeSettingsResult(persisted);
    echoedRules = persisted.counts.rejected
      .filter((item) => item.reason === "instruction_echo")
      .map((item) => item.name ?? "");
    staleRules = persisted.counts.staleRules;
  } catch (error) {
    // 設定の保存に失敗しても、人物の抽出結果は保存済みである。
    // 何が保存されなかったかを伝えて続行する。
    settingsNotice =
      "\n能力・場所は保存できませんでした: " +
      (error instanceof Error ? error.message : String(error));
  }

  /*
    **主人公の資料に、語り手の取り違えで入った疑いのある値があれば、別の人物へ
    移す案を承認待ちに積む**（作者の裁定 2026-10-10「提案パネルにも出す」。
    設計書6.5.12）。自動では動かさない——提案パネルで作者が承認したときだけ。
    同じ案・見送った案は積まない（`planNarratorMoveStaging`）。

    人物を保存しない指定の回は見ない。ここで失敗しても抽出は成功させる
    （記録に残すだけ）——移す案は抽出の結果ではなく、その後の見直しである。
  */
  let narratorMoveCount = 0;
  if (saveKinds.has("characters")) {
    try {
      narratorMoveCount = await stageNarratorMovesAfterExtraction(work);
      if (narratorMoveCount > 0) {
        log.step(`語り手の取り違えの疑いで、別の人物へ移す案を ${narratorMoveCount}件 承認待ちにしました`);
        settingsNotice +=
          `\n主人公の資料に、ほかの語り手の場面から入った疑いのある値があります。` +
          `別の人物へ移す案 ${narratorMoveCount}件を承認待ちにしました（「提案を見る」から確認できます）`;
      }
    } catch (error) {
      useLogFile(work.folderPath);
      logFailure("移す案（語り手の取り違え）を積めなかった（抽出は続行）", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // コードが登録した語り手について、作者が次にできること
  settingsNotice += narratorNote;
  if (narratorNote) log.step(narratorNote.trim());

  /*
    **主人公と同じ一人称の脇役が語る話から、主人公へ値が入ったかもしれないことを
    知らせる**（作者の裁定 2026-10-11「案B：知らせるだけ」。設計書6.5.12）。
    値は寄せも外しもしない——知らせるだけ。今回のマージで値が入った話だけを見る
    （`merged.landed`）ので、キャッシュの答えを通し直しただけの回は黙る。
    本文の読み方は移す案と同じ（`loadExcerptSources`）。失敗しても抽出は成功させる
  */
  const landed = merged?.landed ?? [];
  if (merged && landed.length > 0) {
    try {
      const { sources } = await loadExcerptSources(work);
      const sentences = describeSharedFirstPersonNotices(
        findSharedFirstPersonNotices({
          workBodyText: sources.map((source) => blankMemoLines(source.text, memoMarkers)).join("\n"),
          people: merged.characters,
          landed,
          episodes: sources,
          memoMarkers,
        })
      );
      for (const sentence of sentences) {
        log.step(sentence);
        settingsNotice += `\n${sentence}`;
      }
    } catch (error) {
      useLogFile(work.folderPath);
      logFailure("語り手の取り違えの知らせを組めなかった（抽出は続行）", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /*
    **途中で止まった回は、済んだ分の答えを次の回の鍵へ写す。** 鍵には知っている人物の顔ぶれが
    入るので、この回で見つけた人物を保存しただけで鍵が変わり、次は1話目から送り直していた。
    写すのは止まった回だけ——最後まで通った回のあとに人物が増えていれば、今までどおり読み直す
  */
  if (failures.length > 0 && answered.length > 0) {
    try {
      const nextKey = characterExtractCacheKey(
        resolved.provider.id,
        resolved.model,
        (await store.loadAll()).characters
      );
      let copied = 0;
      for (const chunk of answered) {
        const answer = cache.get(chunk.hash, cacheKeyBase);
        if (answer === undefined || cache.get(chunk.hash, nextKey) !== undefined) continue;
        await cache.set(chunk.hash, nextKey, answer, {
          stoppedEarly: cache.stoppedEarlyOf(chunk.hash, cacheKeyBase),
        });
        copied++;
      }
      if (copied > 0) await cache.save();
    } catch (error) {
      // 写せなくても、抽出の結果は保存済み（次の回が送り直しになるだけ）
      log.step(`済んだ分の答えを次の回へ引き継げませんでした: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /*
    **終わったことと、件数の内訳を記録に残す**（作者の裁定、2026-09-19）。

    知らせ（通知）は消えるので、「新規0名・更新0名」で終わった回に、
    除外や失敗のせいなのか、本当に増えるものが無かったのかを区別できな
    かった。`buildExtractionSummary` の文面をそのまま流さないのは、
    あちらが**画面用**で、改行や案内文が混ざって1行に収まらないためで
    ある（行で追えることが、ログでは効く）。
  */
  useLogFile(work.folderPath);
  log.step(
    describeExtractionLog({
      added: baseCounts.added,
      updated: baseCounts.updated,
      rejected: baseCounts.rejected.length,
      conflicts: baseCounts.conflicts,
      folded: baseCounts.folded,
      failedChunks: baseCounts.failedChunks,
      saved: baseCounts.saved,
      pendingUpdates: baseCounts.pendingUpdates,
      cacheWarnings: baseCounts.cacheWarnings,
      heldChanges: baseCounts.heldChanges,
    }, runName)
  );
  /*
    落とした指示文は、ここにだけ全文が残る。

    **何を捨てたのかを確かめる手立てを作者に残す**（画面には件数しか
    出さない）。検算が行きすぎて本物の決まりを消したとき、ログを見れば
    すぐ分かる。
  */
  if (echoedRules.length > 0) {
    log.step(
      `能力の決まりから、AIへの指示文がそのまま返ってきた ${echoedRules.length}件を外しました:\n` +
        echoedRules.map((rule) => `  ${rule}`).join("\n")
    );
  }
  /*
    **以前の抽出で保存されてしまった指示文も、ここに全文が残る。**

    上の行とは分けて出す——同じ見出しにまとめると、作者には「毎回同じ
    件数が出ている」ようにしか見えず、掃除が済んだのかどうかが分からない。
  */
  if (staleRules.length > 0) {
    log.step(
      `能力の決まりに前から入っていた指示文 ${staleRules.length}件を、保存のときに外しました:\n` +
        staleRules.map((rule) => `  ${rule}`).join("\n")
    );
  }
  /*
    **名前が決められずに落とした語り手らしき人物は、ここに全件が残る。**

    画面には代表を3件までしか並べない（案内が読まれなくなるため）。
    あとから「誰を落としたのか」を確かめる手立ては、ここにしかない。
  */
  const narratorLog = describeRejectedNarratorsForLog(baseCounts.rejected);
  if (narratorLog) log.step(narratorLog);
  // 語り手を「語り手（僕）」として作った・置けなかったことも、操作ログに残す
  const unnamedNarratorLog = describeUnnamedNarratorOutcome(
    baseCounts.createdNarrators,
    baseCounts.unplacedNarrators
  ).trim();
  if (unnamedNarratorLog) log.step(unnamedNarratorLog);

  // 作品全体の要約には題が無い（文は変えない）。この話だけの回は、どの話の件数かを1行目に、
  // 承認待ちにできなかった人物があれば、件数より先に出す
  const summary =
    (target ? `${runName}の結果${settingsNoticePrefix}\n` : "") +
    buildExtractionSummary(baseCounts) +
    settingsNotice;
  // いま画面へ出す断りに入った呼び名を覚える（次回から出さない）。
  // 先に文面を組んでから覚えるので、今回の断りには必ず載る
  await rememberNotifiedNarrators(
    work,
    baseCounts.notifiedNarrators,
    selectNewNarratorNames(baseCounts.rejected, baseCounts.notifiedNarrators)
  );
  const recovery = describeFailureRecoveries(failures);
  // 接続断で打ち切った場合、件数だけ見せても理由が伝わらないので先頭で明示する
  const connectivityNotice = connectivityLost
    ? "AIへ接続できなくなったため、残りのチャンクを中断しました。" +
      "AIが起動しているか、ネットワーク接続を確認してください。" +
      "完了済みの処理は次回再利用されます。\n"
    : rateLimit.gaveUp
      ? `${describeRateLimitGiveUp(rateLimit)}\n`
      : "";
  const message =
    connectivityNotice +
    (recovery ? `${summary}\n対応: ${recovery}` : summary);
  const hasSettingsFailure = failures.some((failure) =>
    failure.kind ? shouldOfferSettings(failure.kind) : false
  );
  const actions = [
    // **承認待ちがあるなら、いちばん上に置く**（作者の指摘、2026-09-01）。
    // 抽出のあとに作者が決めるのは「全部反映するか、1件ずつ選ぶか」で、
    // それを引き受けるのは提案パネルである（設計書5.6・6.57.1）
    ...(pendingUpdateCount > 0 || waitingUpdateCount > 0 || narratorMoveCount > 0 ? ["提案を見る"] : []),
    ...(failures.length > 0 ? ["詳細を表示", "ログを表示"] : []),
    ...(hasSettingsFailure ? ["設定を開く"] : []),
    ...(merged && duplicateNames(merged).length > 0 ? ["重複の候補を見る"] : []),
    ...(merged ? ["設定資料を見る"] : []),
  ];
  /*
    **完了の知らせは待たない**（ノートPCの実機、2026-09-23）。

    ボタン付きの知らせは、閉じられるまで返事が来ない。ここで待っていると
    抽出の「動いている」札を持ったままになり、知らせを閉じるまで同じ抽出を
    押しても「いま動いています」と断られた。そのあとに続く一覧の生成
    （`generateSettingsDocs`）も、閉じるまで始まらなかった。

    ボタンが押されたときの処理は、押されたときに走らせる（`whenNoticePicked`）。
  */
  const shown =
    failures.length > 0 ||
    cacheWarnings > 0 ||
    connectivityLost ||
    rateLimit.gaveUp ||
    (target && settingsNoticePrefix !== "") ||
    !merged
      ? vscode.window.showWarningMessage(message, ...actions)
      : vscode.window.showInformationMessage(message, ...actions);
  whenNoticePicked(
    shown,
    (action) =>
      handleCompletionAction(action, {
        work,
        failures,
        providerId: resolved.provider.id,
        proposalPanel: options.proposalPanel,
      }),
    { label: runName, workFolder: work.folderPath }
  );

  /*
    **別人として分けた記録に中身が入らなかったら、取り下げを持ちかける**
    （作者の裁定、2026-10-03。設計書6.5.8）。

    「見つからなかった」と言えるのは、全話を読み切って保存まで済んだとき
    だけである——中止（上で返っている）・失敗したチャンク・競合で外した話・
    接続断・分あたりの上限での打ち切り・更新案の保留の失敗があれば訊かない。
    **待たない**：完了の知らせと同じく、抽出の「動いている」札を持ったまま
    確認の画面を開いておかない（2026-09-23 の実機と同じ理由）
  */
  if (
    // この話だけでは、ほかの話に出ているかを確かめていない
    !target &&
    characterPlan &&
    failures.length === 0 &&
    conflicted.length === 0 &&
    !connectivityLost &&
    !rateLimit.gaveUp &&
    settingsNoticePrefix === ""
  ) {
    const updatedIds = new Set(updatedCharacters.map((record) => record.id));
    void import("./offerSeparationRetraction.js")
      .then(({ offerSeparationRetraction }) =>
        offerSeparationRetraction(work, loaded.characters, updatedIds)
      )
      .catch((error: unknown) =>
        log.step(
          "分けた記録の取り下げを訊けませんでした: " +
            (error instanceof Error ? error.message : String(error))
        )
      );
  }

  // **取り込んだ話を書き留める**（設計書6.21.3）。
  // 独り言が「あと何話ぶん残っているか」を数えるための記録である。
  //
  // **失敗した話があるときは書かない。** 取り込めていない話を
  // 「取り込んだ」と記録すると、そのまま黙ってしまう。
  //
  // **ここで転んでも、抽出の結果は捨てない。** 資料そのものは保存済みで、
  // これは数えるためだけの記録である
  if (failures.length === 0) {
    try {
      if (!target) await writeExtractedIndex(work, await readEpisodeContents(work));
      // 承認待ちにできなかった人物があれば、取り込んだことにしない
      else if (settingsNoticePrefix === "") await recordEpisodeExtracted(work, target);
    } catch (error) {
      log.line(
        `取り込んだ話の記録を書けませんでした: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  // ここまで来ていれば人物・能力・場所の保存を試みている。
  // 保存件数が0でも、既存の設定から資料は作り直せる
  return "done";
}

/**
 * 抽出の完了の知らせで押されたボタンの処理。
 *
 * **知らせを待たずに抽出を終えるため、ここへ切り出した**（上の
 * `whenNoticePicked`）。押されるのは抽出が戻ったあとなので、要るものは
 * 引数で受け取る。
 */
async function handleCompletionAction(
  action: string | undefined,
  context: {
    work: WorkEntry;
    failures: ExtractionFailure[];
    providerId: string;
    proposalPanel?: ProposalPanel;
  }
): Promise<void> {
  const { work, failures } = context;
  if (action === "提案を見る") {
    // **提案パネルへ渡す**（設計書5.6）。渡さないとダイアログの道へ落ち、
    // 本文の直しと設定資料の更新で窓口が2つに分かれる
    await applyPendingCharacterUpdates(work, context.proposalPanel);
  } else if (action === "詳細を表示") {
    await showFailureDetails(failures);
  } else if (action === "ログを表示") {
    showLog();
  } else if (action === "設定を開く") {
    await vscode.commands.executeCommand(
      "workbench.action.openSettings",
      `novelai.${context.providerId}`
    );
  } else if (action === "重複の候補を見る") {
    // 登場人物タブの候補の欄まで開く（D0166。抽出の終わりに見せて、1回で片づける）
    await vscode.commands.executeCommand("novelai.openSettingsPanel", { type: "work", work });
    const { findOpenSettingsPanel } = await import("./settingsPanel.js");
    await findOpenSettingsPanel(work.id)?.showMergeCandidates();
  } else if (action === "設定資料を見る") {
    /*
      **設定資料パネルを開く**（設計書6.57）。

      以前はここで `revealInExplorer` を呼び、人物フォルダをVS Codeの
      エクスプローラーで選ばせていた。**作品がワークスペースの外にあると
      これは効かない**——VS Codeは開いていないフォルダの中を指せないので、
      代わりに**いま開いているファイルが選ばれる**。作者の報告
      「一覧を開くを選択すると synopsis.md が開きます」（2026-09-01）は
      これで、`synopsis.md` はたまたま開いていたファイルだった。

      **作品フォルダは、ワークスペースの外にあるのがふつうである**
      （原稿は原稿の置き場所にあり、拡張機能の開発とは別の場所にある）。
      だからフォルダを指す道ではなく、**抽出した中身をそのまま見せる
      設定資料パネル**へ繋ぐ。ラベルの「一覧」も、フォルダではなく
      こちらを指している。

      **作品を引数で渡す**（設計書6.52）。渡さないと「どの作品ですか」と
      訊かれる——たったいまその作品を抽出したのに、である。
    */
    await vscode.commands.executeCommand("novelai.openSettingsPanel", {
      type: "work",
      work,
    });
  }
}

/**
 * 原因がはっきりしていて、こちらで書いた説明をそのまま出すべき失敗か。
 *
 * 定型文だけでは何をすればよいか伝わらないものに限る。
 * メッセージの組み立ては拡張機能側が行う（プロバイダーの応答本文を
 * そのまま流さない）。**ただしモデルの読み込み失敗だけは、AI側が言った
 * 理由を引用して組み立てている**——「約44.87GB必要で、続けると固まる
 * 見込みなので止めた」という数字は、こちらでは書けない。
 */
function hasSpecificMessage(kind: AIError["kind"]): boolean {
  return (
    kind === "insufficient_credit" ||
    kind === "model_load_failed" ||
    // 必要量と上限の数字が本文に入っている。**その数字こそが作者の手がかり**
    // なので、一般の言い回しへ丸めない（設計書6.27.10）
    kind === "context_overflow"
  );
}

function toExtractionFailure(
  /** 処理の始めに作品へ束ねた記録係（途中で別の作品へ紛れないように） */
  log: WorkLog,
  chunk: Chunk,
  error: unknown,
  /**
   * どのAIのどのモデルで起きたか。
   *
   * これが無いと、AIを切り替えたあとにログを見たとき、
   * 前のAIの失敗を今のAIのものと取り違える。実際に起きた
   * （Ollamaへ切り替えたのに、残っていたGeminiの上限エラーを
   * Ollamaの失敗だと読んでしまった）。
   */
  used?: { provider: string; model: string }
): ExtractionFailure {
  // 通知には出さない技術的な内容をログへ残す。
  // これが無いと、作者は「利用できませんでした」だけを見て手詰まりになる
  log.failure("AI呼び出しの失敗", {
    ファイル: describeChunk(chunk),
    使用中のAI: used ? `${used.provider} / ${used.model}` : "不明",
    種別: error instanceof AIError ? error.kind : "不明",
    詳細:
      error instanceof AIError
        ? error.detail
        : error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error),
  });

  if (!(error instanceof AIError)) {
    return {
      chunk,
      message:
        "AI処理で予期しないエラーが発生しました。" +
        "AI設定と拡張機能のログを確認してください。",
    };
  }

  const labels: Record<AIError["kind"], string> = {
    not_running: "AIに接続できませんでした。",
    model_not_found: "選択中のモデルを利用できませんでした。",
    timeout: "AIの応答が時間内に完了しませんでした。",
    bad_response: "AIの応答を利用できませんでした。",
    // 使っているのがGeminiでも「Claudeの…」と出ないよう、サービス名は書かない
    authentication_failed: "AIの認証に失敗しました。",
    permission_denied: "AIの利用権限がありません。",
    insufficient_credit: "AIサービスの残高が不足しています。",
    model_load_failed: "AIがモデルを読み込めませんでした。",
    context_overflow: "送る量がモデルの上限を超えています。",
    rate_limited: "AIのレート上限に達しました。",
    aborted: "AI処理が中断されました。",
    output_deadline: "AIが書くのを止めずに続けたため、打ち切りました。",
    unknown: "AI処理で予期しないエラーが発生しました。",
  };
  return {
    chunk,
    kind: error.kind,
    // 例外本文にはプロバイダの応答や認証情報が混ざり得るため表示しない。
    // ただし拡張機能側で組み立てた具体的な説明は、そのまま出したほうが役に立つ。
    message: hasSpecificMessage(error.kind)
      ? error.message
      : `${labels[error.kind]}${recoveryForAIError(error)}`,
  };
}

function buildExtractionSummary(counts: ExtractionSummaryCounts): string {
  const rejectedDetail =
    counts.rejected.length > 0
      ? ` / ${describeRejectedCandidates(counts.rejected)}`
      : "";
  // 名前が決められずに落ちた語り手らしき人物は、**件数だけでは伝わらない**。
  // 一人称の作品ではAIが外見まで読み取っていても「僕」としか呼べず、
  // 丸ごと消える（作者の報告、2026-09-24）。捨てたものが無ければ何も出さない
  const narratorDetail = describeRejectedNarrators(
    counts.rejected,
    counts.notifiedNarrators
  );
  // 統合候補は自動では反映しないので、作者が気づけるよう本文に出す
  const candidateDetail =
    counts.mergeCandidates.length > 0
      ? `\n同じ人かもしれない ${counts.mergeCandidates.length}組: ${describeMergeCandidates(
          counts.mergeCandidates
        )}（自動では統合していません）`
      : "";
  // 取り込まなかったことを黙らない。捨てた場面は資料に残らないので、
  // ここで言わないと作者には「なぜか増えなかった」としか見えない
  const distinctDetail =
    counts.rejectedDistinct.length > 0
      ? `\n作者が別人と決めた呼び名が付いた場面を ${
          counts.rejectedDistinct.length
        }件、取り込みませんでした（${describeDistinctRejections(
          counts.rejectedDistinct
        )}）`
      : "";
  // 敬称違いはAIが別名として返さないので、寄せているのはコードである
  // （設計書6.5.9）。**黙って寄せたことにしない**
  const honorificDetail =
    counts.honorificMerges.length > 0
      ? `\n敬称違いを既存の人物へ寄せた ${
          counts.honorificMerges.length
        }件（${describeHonorificMerges(counts.honorificMerges)}）`
      : "";
  // 作者が退けた関係は足さない（2026-09-23）。**黙って捨てたことにしない**
  const rejectedRelationDetail = describeSkippedRejectedRelations(
    counts.skippedRejectedRelations
  );
  // AIの読みをコードで直した分。**黙って書き換えたことにしない**
  const fixDetail = describeValidationFixes(counts.validationFixes);
  return (
    [
      `新規 ${counts.added}名（うちモブ ${counts.mobs}名）`,
      `更新 ${counts.updated}名`,
      `除外 ${counts.rejected.length}件`,
      `競合 ${counts.conflicts}件`,
      `作中の変化として記録 ${counts.folded}件`,
      `失敗 ${counts.failedChunks}チャンク`,
      `保存済み ${counts.saved}名`,
      `手動確認が必要 ${counts.ambiguous}名`,
      `保存競合による未保存 ${counts.unsavedConflicts}名`,
      `キャッシュ保存警告 ${counts.cacheWarnings}件`,
    ].join(" / ") +
    rejectedDetail +
    narratorDetail +
    // 名前の出てこない語り手を「語り手（僕）」として作った・置けなかった（2026-10-10）
    describeUnnamedNarratorOutcome(counts.createdNarrators, counts.unplacedNarrators) +
    candidateDetail +
    distinctDetail +
    honorificDetail +
    rejectedRelationDetail +
    fixDetail +
    // 根拠が無いので本体を据え置いた変化（作者の裁定、2026-09-23）。
    // **黙って据え置いたことにしない**。0件なら何も足さない
    describeHeldChanges(counts.heldChanges) +
    // 性格を面ごとに積む形へ移した人物（2026-09-24 夜）。0件なら何も足さない
    describePersonalityMigration(counts.personalityMigrated) +
    // 既存人物への変更は承認待ちに回る。件数を出さないと、
    // 作者は「更新0名」を見て何も増えなかったと思ってしまう
    (counts.pendingUpdates > 0
      ? `\n既存人物への更新 ${counts.pendingUpdates}名は承認待ちです（「設定資料更新分反映」から確認できます）`
      : "") +
    ((counts.waitingUpdates ?? 0) > 0
      ? `\n${counts.pendingUpdates > 0 ? "ほかに、" : ""}前からの承認待ちが${counts.waitingUpdates}名残っています` +
        (counts.pendingUpdates > 0 ? "" : "（「設定資料更新分反映」から確認できます）")
      : "")
  );
}

/**
 * 能力・場所の結果を説明する。
 * 該当が無い種別は行を出さない。能力体系の無い作品に
 * 「能力 0件」と表示しても意味がないため。
 */
function describeSettingsResult(result: SettingsPersistResult): string {
  const { counts } = result;
  const lines: string[] = [];

  const abilityTotal = counts.abilitiesAdded + counts.abilitiesUpdated;
  if (abilityTotal > 0) {
    const label = counts.abilityTerm ?? "能力";
    lines.push(
      `${label}: 新規 ${counts.abilitiesAdded}件 / 更新 ${counts.abilitiesUpdated}件`
    );
  }

  const organizationTotal =
    counts.organizationsAdded + counts.organizationsUpdated;
  if (organizationTotal > 0) {
    lines.push(
      `組織: 新規 ${counts.organizationsAdded}件 / 更新 ${counts.organizationsUpdated}件`
    );
  }

  const locationTotal = counts.locationsAdded + counts.locationsUpdated;
  if (locationTotal > 0) {
    lines.push(
      `場所: 新規 ${counts.locationsAdded}件 / 更新 ${counts.locationsUpdated}件`
    );
  }

  const worldTotal = counts.worldAdded + counts.worldUpdated;
  if (worldTotal > 0) {
    lines.push(
      `世界観: 新規 ${counts.worldAdded}件 / 更新 ${counts.worldUpdated}件`
    );
  }

  /*
    AIへ送った指示文が、そのまま「能力の決まり」として返ってくることがある
    （2026-09-19の実機確認。さくらのAIで6文が保存された）。

    **黙って捨てない。** 件数だけをここへ出し、落とした文そのものは操作
    ログへ残す（`extractCharacters` の logStep）。文が長いので、画面へ
    並べると件数の行が読めなくなる。
  */
  const echoedRules = counts.rejected.filter(
    (item) => item.reason === "instruction_echo"
  ).length;
  if (echoedRules > 0) {
    lines.push(
      `AIへの指示文がそのまま返ってきた ${echoedRules}件を、能力の決まりから外しました（操作ログに残してあります）。`
    );
  }

  /*
    **以前の抽出で保存されてしまった指示文の掃除**（作者の裁定、2026-09-19）。

    上の行と分けるのは、作者にとって別の出来事だからである。あちらは
    「いま混ざりかけたものを止めた」、こちらは「前に混ざってしまったものを
    片づけた」。まとめると、**掃除が終わった回も同じ件数が出続ける**ように
    見えて、直ったことが伝わらない。
  */
  if (counts.staleRules.length > 0) {
    lines.push(
      `古い指示文を ${counts.staleRules.length}件、能力の決まりから外しました（前の抽出で混ざったものです。操作ログに残してあります）。`
    );
  }

  if (counts.mergeCandidates.length > 0) {
    const shown = counts.mergeCandidates
      .slice(0, 3)
      .map(({ names }) => `「${names[0]}」と「${names[1]}」`)
      .join("、");
    const rest =
      counts.mergeCandidates.length > 3
        ? ` ほか${counts.mergeCandidates.length - 3}組`
        : "";
    lines.push(
      `同じものかもしれない組: ${shown}${rest}（自動では統合していません）`
    );
  }

  return lines.length > 0 ? `\n${lines.join("\n")}` : "";
}

/**
 * AIの読みをコードで検算して直した分を並べる。
 *
 * **件数だけでは足りない。** どの人物のどの呼び名を落としたのかを出さないと、
 * 作者は「別名が減った」ことに気づけず、直しが正しかったのかも確かめられない。
 */
function describeValidationFixes(fixes: ValidationFixCounts): string {
  const lines: string[] = [];

  if (fixes.droppedSharedBodyAliases.length > 0) {
    lines.push(
      `体を共有する相手（憑依・転生など）の呼び名を別名から ${
        fixes.droppedSharedBodyAliases.length
      }件 外しました（${describeDroppedAliases(fixes.droppedSharedBodyAliases)}）`
    );
  }
  if (fixes.droppedTruncatedAliases.length > 0) {
    lines.push(
      `途中で切れた別名を ${fixes.droppedTruncatedAliases.length}件 外しました（${
        describeDroppedAliases(fixes.droppedTruncatedAliases)
      }）`
    );
  }
  if (fixes.droppedSharedFamilyNameAliases.length > 0) {
    lines.push(
      `2人以上が名乗る姓（苗字）だった別名を ${
        fixes.droppedSharedFamilyNameAliases.length
      }件 外しました（${describeDroppedAliases(
        fixes.droppedSharedFamilyNameAliases
      )}）`
    );
  }
  if (fixes.droppedRelativeAliases.length > 0) {
    lines.push(
      `自分の身内を指す別名を ${fixes.droppedRelativeAliases.length}件 外しました（${
        describeDroppedAliases(fixes.droppedRelativeAliases)
      }）`
    );
  }
  if (fixes.droppedPluralAliases.length > 0) {
    lines.push(
      `何人もをまとめて呼んでいる別名を ${fixes.droppedPluralAliases.length}件 外しました（${
        describeDroppedAliases(fixes.droppedPluralAliases)
      }）`
    );
  }
  // **どの関係を捨てたかを見せる。** AIが「明記されていない」と断りながら
  // 書いた関係なので、作者が「それは本当にあった繋がりだ」と思えば
  // 手で足せるように、値をそのまま出す。
  //
  // **理由ごとに行を分ける**（作者の裁定、2026-09-19）。言い回しで落ちたのか
  // 関係の欄に文が入っていたのかが分からないと、次にどちらの網を直せばよいか
  // 決められない
  const relationDropLabels: ReadonlyArray<[RelationRejectionReason, string]> = [
    ["not_a_relation", "推測で書かれた関係"],
    ["sentence_shaped", "関係ではなく文が書かれていた関係"],
  ];
  for (const [reason, label] of relationDropLabels) {
    const entries = fixes.droppedRelations.filter(
      (entry) => entry.reason === reason
    );
    if (entries.length === 0) continue;
    const shown = entries
      .slice(0, 3)
      .map(
        (entry) =>
          `${entry.characterName} の「${entry.partner}」に付いた「${entry.relation}」`
      )
      .join("、");
    const rest = entries.length > 3 ? ` ほか${entries.length - 3}件` : "";
    lines.push(`${label}を ${entries.length}件 外しました（${shown}${rest}）`);
  }
  if (fixes.correctedRelations.length > 0) {
    const shown = fixes.correctedRelations
      .slice(0, 3)
      .map(
        (entry) =>
          `${entry.characterName} の「${entry.partner}」を「${entry.from}」から「${entry.to}」へ`
      )
      .join("、");
    const rest =
      fixes.correctedRelations.length > 3
        ? ` ほか${fixes.correctedRelations.length - 3}件`
        : "";
    lines.push(
      `関係の向きを ${fixes.correctedRelations.length}件 直しました（${shown}${rest}）`
    );
  }
  // 関係の欄に書かれていた呼び名を呼称へ移した分（2026-10-03）。
  // 相関図の呼び合いに出るようになるので、どの呼び名を移したかを見せる
  if (fixes.movedAddressRelations.length > 0) {
    const entries = fixes.movedAddressRelations;
    const shown = entries
      .slice(0, 3)
      .map(
        (entry) =>
          `${entry.characterName} から「${entry.partner}」への『${entry.term}』`
      )
      .join("、");
    const rest = entries.length > 3 ? ` ほか${entries.length - 3}件` : "";
    lines.push(
      `関係の欄に書かれていた呼び名を、呼称へ ${entries.length}件 移しました（${shown}${rest}）`
    );
  }
  // 口調（2026-09-25）。**人物は残し、口調の欄だけを外した分**を見せる。
  // 理由で行を分けるのは関係と同じ——指示の写しと根拠の無い読みとでは、
  // 次に直す場所（プロンプトか、照合の網か）が違う
  const speechDropLabels: ReadonlyArray<[
    (entry: DroppedSpeechStyleRecord) => boolean,
    string,
  ]> = [
    [
      (entry) => entry.reason === "instruction_echo",
      "指示の言葉がそのまま返ってきた口調",
    ],
    [
      (entry) =>
        entry.reason !== "instruction_echo" &&
        entry.reason !== "first_person_unquoted" &&
        entry.reason !== "first_person_unspoken" &&
        entry.reason !== "shared_quote",
      "根拠の台詞が本文の台詞に見当たらない口調",
    ],
    // 話の台詞のどこにも無い一人称を書いた分（作者の裁定 2026-10-17）。根拠の台詞は
    // 本文にあるので、上の「見当たらない」とは直す場所が違う（一人称の読み違い）
    [
      (entry) => entry.reason === "first_person_unspoken",
      "その話の台詞に無い一人称を書いた口調",
    ],
    // 同じ台詞が別の人物の根拠にも使われていた分（2026-10-01）。
    // どちらの台詞か決められないので、どちらの案も入れていない
    [
      (entry) => entry.reason === "shared_quote",
      "根拠の台詞が別の人物の口調の根拠と同じだった口調",
    ],
    // 一人称だけを外した分（3巡目の測定、2026-09-25）。口調の残りは資料に
    // 入っている（`kept`）ので、「口調を外した」とは分けて見せる
    [
      (entry) => entry.reason === "first_person_unquoted",
      "口調のうち、根拠の台詞に無い一人称",
    ],
  ];
  for (const [matches, label] of speechDropLabels) {
    const entries = fixes.droppedSpeechStyles.filter(matches);
    if (entries.length === 0) continue;
    const shown = entries
      .slice(0, 3)
      .map((entry) => `${entry.characterName} の「${entry.speechStyle}」`)
      .join("、");
    const rest = entries.length > 3 ? ` ほか${entries.length - 3}件` : "";
    lines.push(`${label}を ${entries.length}件 外しました（${shown}${rest}）`);
  }
  // 名前と合わない読み（別名の読みが入ったもの。2026-10-01）。読みの欄だけ外し、人物は残す
  if (fixes.droppedReadings.length > 0) {
    const shown = fixes.droppedReadings
      .slice(0, 3)
      .map((entry) => `${entry.characterName} の「${entry.reading}」`)
      .join("、");
    const rest =
      fixes.droppedReadings.length > 3
        ? ` ほか${fixes.droppedReadings.length - 3}件`
        : "";
    lines.push(
      `名前と合わない読みを ${fixes.droppedReadings.length}件 外しました（${shown}${rest}）`
    );
  }
  // 主人公でない語り手の場面の一人称（2026-10-10）。一人称の欄だけ外し、人物は残す
  if (fixes.droppedFirstPersons.length > 0) {
    const shown = fixes.droppedFirstPersons
      .slice(0, 3)
      .map((entry) => `${entry.characterName} の「${entry.firstPerson}」`)
      .join("、");
    const rest =
      fixes.droppedFirstPersons.length > 3
        ? ` ほか${fixes.droppedFirstPersons.length - 3}件`
        : "";
    lines.push(
      `ほかの語り手の場面の一人称を ${fixes.droppedFirstPersons.length}件 外しました（${shown}${rest}）`
    );
  }

  return lines.length > 0 ? `\n${lines.join("\n")}` : "";
}

function describeDroppedAliases(dropped: DroppedAliasRecord[]): string {
  const shown = dropped
    .slice(0, 3)
    .map((entry) => `${entry.characterName} の「${entry.alias}」`)
    .join("、");
  const rest = dropped.length > 3 ? ` ほか${dropped.length - 3}件` : "";
  return shown + rest;
}

/** 設定資料パネルの候補の欄と同じまとまり。今回どちらへ入れるか決まらなかった組も、漏れていれば足す */
function duplicateNames(merged: MergeResult): string[][] {
  const groups = findDuplicateGroups(merged.characters);
  const nameOf = new Map(merged.characters.map((character) => [character.id, character.name]));
  return [
    ...groups.map((group) => group.ids.map((id) => nameOf.get(id) ?? id)),
    ...merged.mergeCandidates
      .filter(
        (pair) =>
          pair.reason === "ambiguous" &&
          !groups.some((group) => pair.ids.every((id) => group.ids.includes(id)))
      )
      .map((pair) => [...pair.names]),
  ];
}

function describeMergeCandidates(candidates: readonly string[][]): string {
  const shown = candidates
    .slice(0, 5)
    .map((names) => names.map((name) => `「${name}」`).join("と"))
    .join("、");
  const rest =
    candidates.length > 5 ? ` ほか${candidates.length - 5}組` : "";
  return shown + rest;
}

/**
 * 別人と決めた呼び名で弾いた候補を、作者が確かめられる形で並べる。
 *
 * 件数だけだと、どのレコードのどの呼び名で弾いたのかが分からず、
 * 分ける判断が正しかったのかを見直せない。
 */
function describeDistinctRejections(
  rejections: MergeResult["rejectedDistinct"]
): string {
  const shown = rejections
    .slice(0, 3)
    .map((entry) => `${entry.characterName} に付いた「${entry.blockedName}」`)
    .join("、");
  const rest =
    rejections.length > 3 ? ` ほか${rejections.length - 3}件` : "";
  return shown + rest;
}

/**
 * 退けた関係に一致して足さなかった分（作者の裁定、2026-09-23）。0件なら空。
 *
 * 中身も3件まで出す——件数だけだと、退けた判断が正しかったのか
 * （止めてはいけない関係まで止めていないか）を作者が見直せない。
 * 取り消すのは設定資料パネルの関係欄の下（「退けた記録から外す」）。
 */
export function describeSkippedRejectedRelations(
  skipped: MergeResult["skippedRejectedRelations"]
): string {
  if (skipped.length === 0) return "";
  const shown = skipped
    .slice(0, 3)
    .map((entry) => `${entry.characterName} の「${entry.name}=${entry.relation}」`)
    .join("、");
  const rest = skipped.length > 3 ? ` ほか${skipped.length - 3}件` : "";
  return (
    `\n退けた関係を ${skipped.length}件足しませんでした（${shown}${rest}）。` +
    "取り消すときは設定資料パネルの関係欄の下から"
  );
}

/**
 * 敬称違いで寄せた分を、作者が確かめられる形で並べる。
 *
 * 件数だけだと、どの人物にどの呼び方が足されたのかが分からず、
 * 寄せ方が正しかったのか（別人を吸ってはいないか）を見直せない。
 */
function describeHonorificMerges(
  merges: MergeResult["honorificMerges"]
): string {
  const shown = merges
    .slice(0, 3)
    .map((entry) => `${entry.characterName} に「${entry.incomingName}」`)
    .join("、");
  const rest = merges.length > 3 ? ` ほか${merges.length - 3}件` : "";
  return shown + rest;
}

/**
 * 性格を面ごとに積む形へ移した人物（作者の裁定、2026-09-24 夜）。
 *
 * 移すと本体の性格が「A／B」になり、年表から性格の「変化」が消える。
 * **黙って書き換えたことにしない**ので名前を出す。0人なら何も足さない
 * （移すのは古い形の資料で1度きりなので、毎回は出ない）。
 */
export function describePersonalityMigration(names: readonly string[]): string {
  if (names.length === 0) return "";
  const shown = names.slice(0, 3).join("、");
  const rest = names.length > 3 ? ` ほか${names.length - 3}名` : "";
  return (
    `\n性格を「面ごとに積む」形へ移した人物 ${names.length}名（${shown}${rest}）。` +
    "以前「作中の変化」として並んでいた性格は、同時に成り立つ面として残しました。" +
    "本当に変わったものは、設定資料パネルの「性格の面」から「作中の変化にする」で記録できます"
  );
}

function describeCharacterStoreError(error: CharacterStoreError): string {
  const labels: Record<CharacterStoreError["kind"], string> = {
    modified_externally: "人物設定が読み込み後に変更されました。",
    path_conflict: "人物設定の保存先が競合しました。",
    unsaved_changes: "人物設定に未保存の変更があります。",
    io_error: "人物設定の保存中にファイル操作で失敗しました。",
  };
  return labels[error.kind];
}

function persistenceCountsForSaveError(
  error: CharacterStoreError,
  changedCharacters: Character[]
): { saved: number; ambiguous: number; unsaved: number } {
  const requestedIds = changedCharacters.map((character) => character.id);
  const requested = new Set(requestedIds);
  const claimed = new Set<string>();
  const takeKnown = (ids: string[]): number => {
    let count = 0;
    for (const id of ids) {
      if (!requested.has(id) || claimed.has(id)) continue;
      claimed.add(id);
      count++;
    }
    return count;
  };

  const progress = error.batchProgress;
  if (!progress) {
    return { saved: 0, ambiguous: 0, unsaved: requested.size };
  }

  const saved = takeKnown(progress.completedIds);
  const ambiguous = takeKnown(progress.ambiguousIds);
  const reportedUnsaved = takeKnown(progress.remainingIds);
  // 古いmockや将来の不完全な進捗でも、未分類の人物を保存済みとは扱わない。
  const unreported = [...requested].filter((id) => !claimed.has(id)).length;
  return {
    saved,
    ambiguous,
    unsaved: reportedUnsaved + unreported,
  };
}

function describeFailureRecoveries(failures: ExtractionFailure[]): string {
  return [...new Set(failures.map((failure) => failure.message))].join(" ");
}

async function showFailureDetails(
  failures: ExtractionFailure[]
): Promise<void> {
  if (failures.length === 0) return;
  const content = [
    ...failures.map(
      (failure) =>
        `${describeChunk(failure.chunk)}: ${failure.message}` +
        (failure.kind ? `（種別: ${failure.kind}）` : "")
    ),
    "",
    "AIが返した詳細は「表示 > 出力」の「小説AI執筆補助」に記録しています。",
    "原因が分からない場合は、そこの内容を確認してください。",
  ].join("\n");
  const doc = await vscode.workspace.openTextDocument({
    content,
    language: "text",
  });
  await vscode.window.showTextDocument(doc);
}

async function showRecoveryPaths(recoveryPaths: string[]): Promise<void> {
  const content = [...new Set(recoveryPaths)].join("\n");
  if (!content) return;
  const doc = await vscode.workspace.openTextDocument({
    content,
    language: "text",
  });
  await vscode.window.showTextDocument(doc);
}

/** 中止できる待機。中止されたら false */
function delay(
  ms: number,
  token: vscode.CancellationToken
): Promise<boolean> {
  return new Promise((resolve) => {
    if (token.isCancellationRequested) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      subscription.dispose();
      resolve(true);
    }, ms);
    const subscription = token.onCancellationRequested(() => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

/** 連続でこの回数だけ接続に失敗したら、残りのチャンクを試さず中断する */
const CONNECTIVITY_FAILURE_LIMIT = 3;

function shouldOfferSettings(kind: AIError["kind"]): boolean {
  return kind === "not_running" ||
    kind === "model_not_found" ||
    kind === "authentication_failed" ||
    kind === "permission_denied";
}

/** 課金の説明に出すサービス名 */
const CLOUD_SERVICE_NAMES: Partial<Record<ProviderId, string>> = {
  claude: "Claude API",
  openai: "OpenAI API",
  gemini: "Gemini API",
};

/** 実行前に、プロバイダごとの料金上の影響を明示する。 */
export function buildExtractionCostNotice(
  providerId: ProviderId,
  /**
   * 課金されるか。**プロバイダIDでは判断しない。** 以前は
   * `providerId === "ollama"` で見ていたため、同じく課金されない
   * LM Studio に課金の目安が出ていた（設計書6.28）。
   */
  paid: boolean,
  pendingChunks: Chunk[],
  knownCharacterNames: string[],
  configuredMaxOutputTokens: number
): string {
  if (!paid) {
    return "料金: 無料・手元で実行（API課金なし）";
  }

  // UTF-8の各バイトを1トークンとして数え、実際より少なく見せにくい
  // 上限寄りの概算にする。単価は変わりうるため金額には換算しない。
  // **ここでは切らない。** 渡ってくるのは送るぶんそのもの
  // （`buildKnownCharacterNamesForPrompt` が人数で切った一覧）なので、
  // 重ねて切ると実際より少ない目安を出してしまう
  const names = knownCharacterNames;
  const estimatedInputTokens = pendingChunks.reduce((total, chunk) => {
    const userPrompt = buildCharacterExtractPrompt({
      chunkText: chunk.text,
      chapterLabel: describeChunk(chunk),
      knownCharacterNames: names,
    });
    return (
      total +
      new TextEncoder().encode(BASE_SYSTEM_PROMPT).length +
      new TextEncoder().encode(userPrompt).length
    );
  }, 0);
  const perCall =
    Number.isInteger(configuredMaxOutputTokens) &&
    configuredMaxOutputTokens >= 1024
      ? configuredMaxOutputTokens
      : 8192;
  const totalOutputTokens = perCall * pendingChunks.length;

  const serviceName = CLOUD_SERVICE_NAMES[providerId] ?? "利用中のAIサービス";

  return [
    "【課金対象トークン量の目安（上限寄り）】",
    `入力: 約 ${estimatedInputTokens.toLocaleString("ja-JP")} トークン` +
      "（実際に送る予定のチャンクと指示文をUTF-8バイト数で保守的に概算）",
    `出力: 最大 ${totalOutputTokens.toLocaleString("ja-JP")} トークン` +
      `（設定上限 ${perCall.toLocaleString("ja-JP")} × ${pendingChunks.length} 回）`,
    `${serviceName}は実行すると利用量が加算されます。実際の金額はモデル、実使用量、` +
      "各社の現行料金によって変わります。無料枠の有無も提供元の条件によります。",
  ].join("\n");
}

/*
  **既知の人物名の組み立ては `core/knownCharacterNames.ts` にある**
  （0.64.3で移した）。ここから再輸出するので、**使う側の既定は今までどおり**。
  移したのは、MCP から同じプロンプトを組むためである（設計書6.87.8）。

  `buildKnownCharacterNames`（裏付け用の全件）・`characterExtractCacheKey`
  （使い回しの鍵）・`selectChangedCharacters`（変わった人物だけ）も
  2026-10-02 に core へ移した。外部AIの抽出を資料へ保存する道（MCP
  `novel.extract.commit`）が、製品と同じ検算とマージを通るためである。
*/
export {
  buildKnownCharacterNames,
  buildKnownCharacterNamesForPrompt,
  characterExtractCacheKey,
} from "../core/knownCharacterNames";
export { selectChangedCharacters } from "../core/externalExtractMerge";
import {
  buildKnownCharacterNamesForPrompt,
  characterExtractCacheKey,
} from "../core/knownCharacterNames";
import {
  ExtractionReplay,
  initialAbilityTermOf,
  planCharacterSave,
} from "../core/externalExtractMerge";

/**
 * 出力上限で切り詰められたあと、**まだ送っていないチャンクを先回りで
 * 分け直すか**を決める（判断だけで、副作用は持たない）。
 *
 * 切り詰められた本人と同じ大きさのものは、送っても同じ理由で失敗する
 * 見込みが高い。1件ずつ失敗を繰り返すと、その回数だけ呼び出しが無駄になる
 * （実データでは39チャンク中33件が同じ理由で失敗した）。
 *
 * **キャッシュに答えがあるものは分けない。** 分けると `wholeFile:false` の
 * 別のチャンクになり、ハッシュも変わる。つまり
 *
 *   - いま持っている命中を捨てる（そのチャンクをもう一度AIへ送ることになる）
 *   - **二度と当たらない鍵**を作る（次回はまた元の大きさで切り直されるため、
 *     分け直した断片のハッシュは残っても使われない）
 *
 * の2つが同時に起きる。そもそも送らないチャンクなので、失敗もしない。
 */
export function shouldPresplitChunk(options: {
  /** これから送るチャンクの字数 */
  chunkChars: number;
  /** 切り詰められたチャンクの字数 */
  tooBigChars: number;
  /** そのチャンクの答えがキャッシュにあるか */
  cached: boolean;
}): boolean {
  if (options.cached) return false;
  return options.chunkChars >= options.tooBigChars;
}

function describeRejectedCandidates(
  rejected: RejectedCharacterCandidate[]
): string {
  const labels: Record<CharacterRejectionReason, string> = {
    invalid_shape: "形式不正",
    invalid_name: "人物名不正",
    pronoun_name: "代名詞の名前",
    descriptive_name: "説明的な名前",
    non_person: "人物以外",
    collective: "集団",
    ungrounded: "本文根拠なし",
    foreign_narrator_scene: "ほかの語り手の場面",
  };
  const counts = new Map<CharacterRejectionReason, number>();
  for (const candidate of rejected) {
    counts.set(candidate.reason, (counts.get(candidate.reason) ?? 0) + 1);
  }
  const details = [...counts]
    .map(([reason, count]) => `${labels[reason]} ${count}`)
    .join("、");
  return `AI出力から除外 ${rejected.length} 件（${details}）`;
}

function describeChunk(chunk: Chunk): string {
  // まとめて送っているときは、何話ぶんかが分かるようにする。
  // 「第1話」とだけ出ると、進み具合と実際の処理量が食い違って見える
  if (segmentsOf(chunk).length > 1) {
    const labels = segmentsOf(chunk).map((segment) =>
      segment.chapterStart === null
        ? path.basename(segment.filePath)
        : `第${segment.chapterStart}話`
    );
    return `${labels[0]}〜${labels[labels.length - 1]}（${labels.length}話）`;
  }
  const name = path.basename(chunk.filePath);
  if (chunk.chapterStart === null) return name;
  const ch =
    chunk.chapterEnd !== null && chunk.chapterEnd !== chunk.chapterStart
      ? `第${chunk.chapterStart}〜${chunk.chapterEnd}話`
      : `第${chunk.chapterStart}話`;
  return chunk.index > 0 ? `${ch}(${chunk.index + 1})` : ch;
}

/** 地の文の一人称の持ち主が資料に1人もいなければ、作品の本文。いれば空（本文を読めないときも空） */
async function sourcesIfNarratorMissing(
  work: WorkEntry,
  people: readonly Character[]
): Promise<ExcerptSource[]> {
  try {
    const { sources, conflicted } = await loadExcerptSources(work);
    return conflicted.length === 0 && findMissingNarrator(sources, people) ? sources : [];
  } catch (error) {
    useLogFile(work.folderPath);
    logFailure("地の文の語り手を探す本文を読めなかった（抽出は続行）", {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/** 要約のまだ無い人物の数。初めて作る回は、登場人物の数だけAIを呼ぶことがある */
function summaryCountNote(count: number): string {
  return count === 0 ? "" : `いまの資料では${count}人です。今回の抽出で記録が増えた人物も加わります。`;
}
