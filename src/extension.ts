import { hasUnsavedEdits } from "./core/documentDirty";
import { saveDocument } from "./core/documentSave";
import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "./views/pickerFocus";
import { pickExistingWorkFolder } from "./features/pickFolder";
import { fromUri, storageRootFrom } from "./core/paths";
import * as path from "./core/paths";
import { describeSyncTarget } from "./core/syncTarget";
import { SelectedWork } from "./core/selectedWork";
import { linkWorkTreeSelection } from "./views/workTreeSelection";
import { noteAuthorFocus } from "./views/stolenFocus";
import {
  WorkRegistry,
  findWorkForFile,
  readWorkConfig,
  scaffoldWorkFolder,
  workPaths,
} from "./core/workRegistry";
import type { WorkRegistryInitReport } from "./core/workRegistry";
import { checkDictionaryFreshness } from "./core/imeDictionaryStatus";
import {
  WorkTreeProvider,
  WorkNode,
  EpisodeNode,
  ChapterNode,
  MemoFolderNode,
  MemoFileNode,
  OwnWorkFrameNode,
  OtherMachineWorkNode,
  type TreeNode,
} from "./views/workTree";
import type { SyncedWorkList } from "./features/syncedWorkList";
import { requireTreeNode } from "./views/treeCommandNode";
import { describeTreeMenuCall, treeMenuCommandsFrom } from "./core/treeMenuLog";
import { formatCount } from "./core/charCount";
import {
  nextChapterNumber,
  nextDatedName,
  nextUntitledName,
  parseEpisodeFileName,
} from "./core/episodeParser";
// 新しい話の中身と、開く向き。どちらもタイプで変わる（設計書6.70）
import {
  newEpisodeExtension,
  newEpisodeTemplate,
} from "./core/episodeTemplate";
import { KindAppearanceStore } from "./core/kindAppearance";
import { manuscriptViewTypeFor } from "./core/manuscriptViewTypes";
import { rememberedFaceOrUnset } from "./core/manuscriptFaceStore";
import { explainManuscriptFace, refreshRememberedFace } from "./features/manuscriptFaceChoice";
import { openingViewTypeOf, setOpeningKindAppearance } from "./features/openingFace";
import { watchReplacedFaces } from "./features/reopenedFace";
import { newEpisodeNameFor } from "./core/noteWork";
import { switchNoteFace } from "./features/noteFaceSwitch";
import { noteWorkForNewEpisode, syncNoteAssociations } from "./features/noteWork";
import { nextEpisodeFileNameLike } from "./core/episodeRenumber";
import { WorkFolderWatchers } from "./features/workFolderWatch";
import { followManuscriptEdit } from "./features/manuscriptEditFollow";
import { sharedFolderWatchHub } from "./features/folderWatchHub";
import { askNoteCoverDesign } from "./features/noteCoverAi";
import { setStreamingSettingReader } from "./ai/ollamaStream";
import { findLatestEpisode } from "./core/latestEpisode";
import {
  describeSkippedFiles,
  scanWork,
  type ScanTiming,
} from "./core/scanner";
import { unreadableFolderStop } from "./core/unreadableFolders";
import { registerUnreadableFolderNotice } from "./features/unreadableFolderNotice";
import { createMaintenanceTrigger } from "./core/maintenanceTrigger";
import { SUPPORTED_EXTENSIONS, WorkEntry } from "./models/types";
import {
  AIRegistry,
  ASSIGNABLE_FEATURES,
  ASSIGNABLE_FEATURE_LABELS,
  runSetupWizard,
  whenAiSetupClosed,
  type AssignableFeature,
} from "./ai/registry";
import { bindStrataLogSource, desktopStrataLogSource } from "./ai/strataPortRecovery";
import { registerTuningNudge } from "./features/tuningNudge";
import {
  extractCharacters,
  saveDirtyDocumentsBeforeExtraction,
} from "./features/extractCharacters";
import { followExternalWrites } from "./features/followExternalWrite";
import {
  EPISODE_EXTRACT_LABEL,
  EPISODE_NOT_FOUND_MESSAGE,
} from "./features/extractThisEpisode";
import {
  episodeRequestFor,
  frontEpisodeRequest,
  lastCaretLineIn,
  type EpisodeExtractPick,
} from "./features/frontEpisode";
import { preparePresave, settleManuscriptsOf, type Presave } from "./features/presave";
// Node専用（node:child_process / node:path）。選ぶ操作の中で動的importする（設計書5.8.5）
import {
  createFirstEpisodeFile,
  openPlotFile,
  skipsStartModeQuestion,
  type WorkStartMode,
} from "./features/startWork";
import { askNewWork, readFolderNames } from "./features/newWorkDialog";
// 置き場を決める画面は、選ぶ操作の中で動的importする（下の createNewWork）。ここは型だけ
import type { NewWorkHome } from "./features/newWorkHome";
import { generateSettingsDocs } from "./features/generateSettingsDocs";
import { exportSettingsForAudience } from "./features/exportSettingsForAudience";
import { generateSynopses } from "./features/generateSynopses";
import {
  generateCatchphrases,
  generateWorkBlurb,
} from "./features/generateBlurb";
import {
  configureAnnouncement,
  generateAnnouncement,
} from "./features/generateAnnouncement";
import {
  findOpenSettingsPanel,
  hasOpenSettingsPanel,
  openSettingsPanel,
  setRelationGraphOpener,
  setSettingsChangeObserver,
} from "./features/settingsPanel";
import {
  openRelationGraph,
  refreshRelationGraph,
} from "./features/relationGraphPanel";
import { openChronicle, refreshChronicle } from "./features/chroniclePanel";
import {
  isCaretFromFrontText,
  jumpSceneMemo,
  noteSceneMemoCaret,
  openSceneMemoPanel,
  refreshSceneMemoFindings,
  refreshSceneMemoMergeNotice,
  refreshSceneMemos,
  registerSceneMemoPanelRestore,
  watchSceneMemoFollow,
  type SceneMemoDeps,
} from "./features/sceneMemoPanel";
import { editTimeline } from "./features/chronicleEdit";
import { unifyCharacterRecords } from "./features/unifyCharacters";
import { fillCharacterDetails } from "./features/fillCharacterDetails";
import { offerIntroductionReview, summarizeIntroductions } from "./features/summarizeIntroductions";
import { groupWorldItems } from "./features/groupWorldItems";
import { findDuplicateGroups } from "./core/characterDuplicateGroups";
import {
  configureTypoLearning,
  manageTypoLearning,
  reconcileTypoLearningConsent,
  TYPO_LEARNING_SETTING,
} from "./features/typoLearning";
import { CharacterStore } from "./core/characterStore";
import { isThisEpisodeRun, type ChatRunKind } from "./core/chatEdit";
import {
  applyPendingCharacterUpdates,
  primePendingRecordUpdates,
} from "./features/applyPendingUpdates";
// 数日残してある指摘を、開いたときに提案パネルへ戻す（設計書6.96.4）
import {
  applyFindingFromMemo,
  primeAppliedFindings,
  primeSavedFindings,
  undoFindingFromMemo,
} from "./features/primeFindings";
// 外部AIが置いた章立て・伏線・予定の段の案（作者の裁定 2026-10-16 の5）
import { countLedgerProposals, primeLedgerProposals } from "./features/ledgerProposals";
// 期限切れ指摘消去（設計書6.96.4）。**findings.jsonl を書き直す唯一の道**
import {
  chooseFindingsTarget,
  pruneFindings,
  pruneFindingsAcrossWorks,
} from "./features/pruneFindings";
import { importOutboxInbox } from "./features/importOutboxInbox";
import { renameWork } from "./features/renameWork";
import { exportImeDictionary } from "./features/exportImeDictionary";
import { exportEpisodePdf, exportPdf } from "./features/exportPdf";
import { exportEpub } from "./features/exportEpub";
import { openEpubEditorPanel, openEpubEditors } from "./features/epubEditorPanel";
import { manageCustomFields } from "./features/manageCustomFields";
import { TermHighlighter } from "./views/termHighlight";
import { findAction, setWorkLearningAvailable } from "./core/actionTree";
import { ActionCounts } from "./core/actionCounts";
import { searchMenu } from "./core/mainMenuModel";
import { MAIN_MENU_VIEW_ID, MainMenuPanel } from "./features/mainMenuPanel";
import { createMainMenuStateReader } from "./features/mainMenuState";
import {
  passAiCommandGate,
  passAiGate,
  startAiReachabilityWatch,
} from "./features/aiReachabilityWatch";
import { checkPrerequisites } from "./features/prerequisiteGate";
import { joinedWorksOf, readEditorMenuFacts } from "./features/editorMenuFacts";
import { showEditorProposalList } from "./features/editorProposalList";
import { showAuthorDecisionsPanel } from "./features/authorDecisionsPanel";
import {
  FOCUS_CHAT_KEY,
  SOLO_VIEW_KEY,
  chatHiddenBySolo,
  menuHiddenBySolo,
  resetViewVisibility,
  soloViewName,
} from "./views/viewVisibility";
import { PendingUpdateStore } from "./core/pendingUpdates";
import { PendingSettingsUpdateStore } from "./core/pendingSettingsUpdates";
import { PendingNarratorMoveStore } from "./core/pendingNarratorMoveStore";
// 作品を選ぶ場面で「未処理の提案が何件あるか」を出すために使う。
// 提案パネル（features/proposalPanel）が既に読んでいるので、束は増えない
import { ProposalStore } from "./core/proposalStore";
// 作品を選ぶ場面の補足（文言と並び順）。**文言そのものを試験から見たい**
// ので、VS Code に依存しない側へ出してある
import {
  divergenceNote,
  imeDictionaryNote,
  pendingProposalNote,
  pushWaitingNote,
  sortByPickOrder,
} from "./core/workPickNotes";
// gitコマンドが要る。動的importする（設計書5.8.5）
import {
  tryRegisterAsCollection,
  type CollectionOptions,
} from "./features/addCollection";
import { needsRedraw, needsRescan } from "./core/countSettings";
import { abbreviateTitle, isAbbreviated } from "./core/abbreviateTitle";
// 以下6つはgit・外部プロセス起動が要る。動的importする（設計書5.8.5）
// shareWithEditor, collectEditorProposals ← ./features/shareWithEditor
// restoreFromHistory ← ./features/gitRestore
// setupOllama ← ./features/setupOllama
// setupLmStudio ← ./features/setupLmStudio
// setupVectorSearch ← ./features/setupVectorSearch
// runFullSetup ← ./features/setupWizard
import { showVersion } from "./features/showVersion";
import {
  CharCountStatusBar,
  STATUS_BAR_TYPING_PAUSE_MS,
} from "./features/charCountStatusBar";
import { TypingPause } from "./core/typingPause";
import { chatLogPath, isChatLogEnabled } from "./core/chatLog";
import {
  buildVectorIndex,
  buildVectorIndexAll,
  embeddingModelName,
  isVectorSearchEnabled,
  removeVectorIndex,
} from "./features/vectorSearch";
import { searchScenes } from "./features/sceneSearch";
import { findSimilarScenes } from "./features/similarScenes";
import {
  registerProgressCancelCommand,
  withCancellableProgress,
  withProgress,
} from "./views/progress";
import type { ReadingSpan } from "./core/readingDictionary";
import { pathExists } from "./core/fileSystem";
import { resolveManuscriptDir } from "./core/manuscriptFolder";
import { describeTuningScope } from "./core/tuningScope";
import {
  disposeLog,
  logFailure,
  logLine,
  logStep,
  setFallbackLogRoot,
  showLog,
  useLogFile,
  workLog,
} from "./core/logger";
import { probeGeneration } from "./ai/generationProbe";
import { connectionCheckLogLine } from "./features/aiConnectionLog";
import { FETCH_CEILING_RECOVERY, type AIError } from "./ai/types";
import { completionStepFor } from "./core/failureNextStep";
import { setVerifiedStateReporter, verifiedState } from "./core/verifiedMemento";
import { globalPushRejections } from "./features/pushRejectionMemory";
import { leftDraftMemory } from "./features/strandedDraftNotice";
import {
  SettingsWatcher,
  notifyExternalChange,
} from "./features/watchSettings";
import { SelfWriteTracker } from "./core/externalChanges";
import { protectExternalEdits } from "./features/protectExternalEdits";
import { setWriteObserver } from "./core/atomicWrite";
// GitSyncMonitor・describeStatus・showGitSyncActions は node:child_process を
// 静的importする core/git.ts を読む。型だけ・バッジ描画用の関数だけを
// 安全に取り出す（設計書5.8.5）
import type { GitSyncMonitor } from "./features/gitSync";
import {
  describeSyncBadge,
  describeSyncTooltip,
  hasPendingSync,
} from "./core/gitSyncStatusText";
import { NullGitSyncMonitor, type GitSyncMonitorLike } from "./features/gitSyncStub";
import { canRunProcesses } from "./core/runtime";
import { destinationOf, driveWorkGitRefusal, readDestinations } from "./core/driveDestination";
import { hasSyncTarget, syncOnlyWorkArgs, syncOnlyWorkId } from "./core/manuscriptSync";
import { legacyVoiceEngine, type VoiceEngineId } from "./core/voiceEngine";
import {
  readAloudEngineChoiceOf,
  readEngineUrlSettings,
  storedReadAloudEngine,
} from "./features/voiceEngineSettings";
import {
  beginStartupTiming,
  formatStartupMillis,
} from "./core/startupTiming";
import { startLoopLagMeter, type LoopLagReport } from "./core/loopLag";
import { startStartupProfile } from "./core/startupProfiler";
import { readerKind, type ReaderKind } from "./core/fileRead";
import {
  describeProcessesBlocked,
  PROCESSES_BLOCKED_CONTEXT,
  processCommandsUsableHere,
} from "./core/processAvailability";
import {
  LM_AVAILABILITY_KEY,
  LM_AVAILABLE_CONTEXT,
  LmAvailabilityGate,
} from "./core/lmAvailability";
import { probeVsCodeLm } from "./ai/vscodeLmProvider";
import { installEditorLockGuard } from "./features/editorLockGuard";
import { watchOutsideChanges } from "./features/outsideChangeKeeper";
import { installShiftJisSaveGuard } from "./features/shiftJisSave";
import { exclusiveBusyMessage, exclusiveLabelOf } from "./core/exclusiveCommands";
import { characterNamesIn } from "./core/termIndex";
import { beginCommand, busyCommandFor, endCommand } from "./core/runningCommands";
import { isSyncBusyCommand } from "./core/autoResendPlan";
import { handleStaleBundleFailure } from "./features/staleBundleNotice";
// nextSetupStep, runSetupFlow も core/git.ts 経由。動的importする

import { resolveDeviceId } from "./core/device";
import {
  SessionStore,
  describeOtherDeviceSession,
} from "./core/sessionStore";
// CONFLICT_SCHEME・ConflictContentProvider・resolveWorkConflicts も
// core/git.ts 経由。競合はgit操作でしか起きないので、動的importする
import type { ConflictContentProvider as ConflictContentProviderType } from "./features/resolveConflicts";
import {
  checkTypos,
  resolveTypoScope,
  type TypoCheckRunResult,
} from "./features/checkTypos";
// 完了通知の件数は、提案パネルの見出しと同じ数え方をする（設計書6.8）
import { describeCheckRunCounts } from "./core/checkRunCounts";
import { describeCandidateCounts } from "./core/factContradiction";
import {
  decideWorkTarget,
  describeLikelyWorkReason,
  detailMenuPassesWork,
  isDetailMenuArgs,
  markInferredWork,
  orderByLikelyWork,
  type LikelyWorkHints,
} from "./core/workTarget";
import type { IncomingCount } from "./core/proposalBuckets";
import {
  checkNotation,
  describeNotationResult,
} from "./features/checkNotation";
import { generatePlot } from "./features/generatePlot";
// プロットモードの画面（設計書6.4.8）。plot.md は左の普通のエディタで書く
import { openPlotMode, refreshPlotMode } from "./features/plotModePanel";
import { consumeOwnPlotSave, syncPlotCharacters } from "./features/plotCharacterSync";
import { WORK_CHAT_VIEW_ID, WorkChatPanel } from "./features/workChatPanel";
// 校正・メモパネルの［AIに相談］（設計書6.96.5）。素のエディターを開かずに材料を渡す
import {
  adviceInputOf,
  collectFindingMaterial,
  consultFindingInChat,
  type FindingMaterialDeps,
} from "./features/findingConsult";
import { askFindingAdvice } from "./features/findingAdvice";
import { episodeLabel } from "./core/episodeLabel";
// 押すべき項目をサイドバーで光らせる（設計書6.104）
import { createActionSpotlight } from "./features/actionSpotlight";
import { ChatterService } from "./features/chatterService";
import { requestChatterComment } from "./features/chatterComment";
import { setPlotBasics } from "./features/setPlotBasics";
import { setWorkKind } from "./features/setWorkKind";
import { setMemoMarkers } from "./features/setMemoMarkers";
import { noticeUnclosedMemoComment } from "./features/memoCommentNotice";
import {
  invalidateWorkFormat,
  readWorkFormat,
} from "./core/workFormatStore";
import { invalidateWorkKind, readWorkKind } from "./core/workKindStore";
import { cachedMemoMarkersForPath, readMemoMarkers } from "./core/memoMarkerStore";
import {
  isCommandVisibleForKind,
  kindFeatureOfCommand,
  kindMismatchMessage,
  scriptOnlyMessage,
  workTypeContextValue,
} from "./core/workTypeVisibility";
import {
  canRenumberOnDelete,
  EPISODE_DELETE_CHOICES,
  routeOfDeleteAnswer,
} from "./core/episodeDeleteChoice";
import { POSTING_MENU_ENTRIES } from "./core/postingMenu";
import { registerEpisodeTimeline } from "./features/episodeTimeline";
import { SETTINGS_DOC_CHOICES } from "./core/settingsDocChoices";
import {
  selectableWorkFormats,
  type WorkFormatDef,
  type WorkFormatKey,
} from "./core/workFormat";
import {
  alreadyRegisteredNotice,
  findSetupStep,
  type SetupRequest,
} from "./core/setupRequest";
import { handleSetupRequest } from "./features/setupRequestHandler";
import { handleRunRequest } from "./features/runRequestHandler";
import { createRunRequestDeps } from "./features/runRequestRunners";
// 作品タイプの在り処はプロットの `## 形式` ひとつ（設計書6.70）
import { writePlotSections } from "./core/plotFile";
import { statsDayKey } from "./core/writingStats";
import { setWorkGoals } from "./features/setWorkGoals";
import {
  importContestsFromClipboard,
  type ContestImportDeps,
} from "./features/contestImport";
import {
  checkContradictions,
  pickContradictionReadMode,
  pickContradictionRoute,
} from "./features/checkContradictions";
import {
  collectLocationContradictions,
  describeLocationRun,
} from "./features/checkLocationConsistency";
import type { SettingsKind } from "./core/settingsSummary";
// 矛盾検知のもう1つの道（設計書6.88）。入口は「矛盾検知」1つで、
// 押したときに選ぶ（2026-09-23）。コマンドはパレットと関門の代わりの道に残す
import { checkFactContradictions } from "./features/checkFactContradictions";
import { restoreDismissedTravelDistances } from "./features/restoreDismissedTravelDistances";
import { checkProofread } from "./features/checkProofread";
// 異字同訓の使い分けの提案（設計書6.9.4、P-55）
import { checkIjiDokun } from "./features/checkIjiDokun";
import { checkDeviations } from "./features/checkDeviations";
// 単話プロットのAI判定2種（P-27・P-28。設計書6.36.3）
import {
  checkEpisodePlotDesign,
  contrastEpisodePlot,
  pickEpisodePlotTarget,
  type EpisodePlotCheckRef,
} from "./features/checkEpisodePlot";
import {
  episodePlotChapterOfPath,
  episodePlotCompletionParts,
  episodePlotReviewTail,
} from "./core/episodePlotDoc";
import {
  EPISODE_PLOT_REVIEW_KIND,
  renderEpisodePlotReview,
} from "./core/episodePlotReview";
import { checkOpening } from "./features/checkOpening";
// 名前の点検と付け替え（設計書6.37）
import {
  openNameCheckPanel,
  refreshNameCheckPanel,
} from "./features/nameCheck";
import {
  announceRenameProposals,
  announceRenameSettled,
  applyRenameToRecords,
  clearPendingRename,
  describeRenameRecordsResult,
  loadPendingRename,
  pendingForRetry,
  renameCharacter,
  savePendingRename,
} from "./features/nameRename";
import { pruneAllLogs } from "./features/pruneLogs";
import { parseSynopsisMarkdown, SYNOPSIS_FILE } from "./core/synopsisDoc";
import { SynopsisStore } from "./core/synopsisStore";
import { getOpenDocumentText, hasUnsavedChanges, readTextFile } from "./core/textFile";
import { buildReadingPlan, type ReadingSentence } from "./core/readAloud";
import { notationModeFor } from "./core/manuscriptRender";
import { mergeReadingSpans } from "./core/imeReading";
import type { Mp3EncoderFactory, Mp3EncoderLike } from "./core/mp3Encode";
import {
  PROPOSALS_VIEW_ID,
  ProposalPanel,
  locationContradictionView,
  locationRecordView,
} from "./features/proposalPanel";
import { openLocationSketch } from "./features/locationSketchPanel";
import {
  WritingProgressTracker,
  boundaryHour,
  dailyGoal,
  monthlyGoal,
} from "./features/writingProgress";
import {
  connectCelebrations,
  createCelebrationService,
} from "./features/celebrations";
import {
  offerRankCelebrationIfOpen,
  openWritingStatsPanel,
  refreshOpenWritingStatsPanels,
  refreshWritingStatsAfterRepair,
  refreshWritingStatsPanel,
} from "./features/writingStatsPanel";
import { logRankCelebrationFailure, notifyRankEvents } from "./features/rankCelebrations";
import {
  openAllWorksWritingStatsPanel,
  refreshAllWorksWritingStatsPanel,
} from "./features/allWorksWritingStatsPanel";
import { openSchedulePanel, refreshSchedulePanel, watchWorkloadSettings } from "./features/schedulePanel";
import { openParenRubyPanel } from "./features/parenRubyPanel";
import { openSpeakerListPanel } from "./features/speakerListPanel";
import { openWorksInfoFromHelper, openWorksInfoPanel, type WorksInfoPanelDeps } from "./features/worksInfoPanel";
import { isWebRuntime } from "./core/runtime";
import { importHolidays } from "./features/holidayImport";
import { exportScheduleIcs } from "./features/scheduleCalendarExport";
import { startScheduleNotices } from "./features/scheduleNotify";
import {
  createEpisodePlot,
  resumeWriting,
} from "./features/resumeWriting";
// 単話プロットへの行き来（設計書6.36・6.25）。前後の話・プロットモード・原稿の横
import {
  followManuscriptEpisode,
  manuscriptEpisodePlotChapter,
  openEpisodePlotBesideManuscript,
  openNeighborEpisodePlot,
  visibleEpisodePlotOf,
} from "./features/episodePlotNav";
import { askText, cancelItem, isCancelItem } from "./views/dialogs";
import { manageKeepWords } from "./features/manageKeepWords";
import { manageConfirmSkips } from "./features/manageConfirmSkips";
import { AdvicePolicyStore } from "./core/advicePolicyStore";
import { WriterProfileStore } from "./core/writerProfileStore";
import type { AdviceProfile } from "./core/advicePolicy";
import type { AuthorReaderProfile } from "./core/authorReaderType";
import { setAdvicePolicy } from "./features/advicePolicyDiagnosis";
import { AuthorReaderTypeStore } from "./core/authorReaderTypeStore";
import {
  addForeshadowByHand,
  openForeshadows,
  registerForeshadowFromContradiction,
  setForeshadowStatus,
} from "./features/foreshadows";
import {
  checkForeshadowResolution,
  checkForeshadows,
  showForeshadowCandidates,
  showForeshadowResolutions,
} from "./features/checkForeshadows";
// 校正のまとめ実行（設計書6.80）。各コマンドは終わり方を戻り値で伝える——
// **止めた（cancelled）と失敗した（failed）は別物**で、残りを走らせるかが違う。
// ここの7コマンドが返すのは中止・完走と、前提が足りずに走らせなかった
// （`checkSkipped`）だけで、`CHECK_FAILED` を立てるのは
// AIの失敗を自分で掴んでいる機能の側（`checkOpening.ts`）である
import {
  collectSuiteEstimate,
  offerSkippedSuiteRerun,
  runProofreadingSuite,
  type ProofreadingSuiteDeps,
} from "./features/proofreadingSuite";
import { suiteAiDeps } from "./features/suiteAiReadiness";
// 転送だけをする旧コマンドの表（旧「ターゲットシート」「3つの輪」。2026-09-23）
import { COMMAND_FORWARDS } from "./core/commandForwards";
import {
  CHECK_CANCELLED,
  CHECK_COMPLETED,
  // 走ろうとして失敗した回を、取りやめと呼ばないために要る（設計書6.104）
  CHECK_FAILED,
  EPISODE_PROOFREADING_CHECKS,
  PROOFREADING_CHECKS,
  PROOFREADING_SUITE_COMMAND,
  checkSkipped,
  isSuiteConfirmed,
  isSuiteHoldingRun,
  suiteOnlyFileOf,
  type CheckCommandOutcome,
  type CheckRunOptions,
  type ProofreadingCheckId,
} from "./core/proofreadingSuite";
// 画面で指しながらの案内（設計書6.104）。ここで要るのは「済んだと数えて
// よいか」の判断だけで、案内そのものは相談パネルの側が持つ
import { announceCommandFinished } from "./core/guidedTour";
// 新しい作品を、ひと通り仕上げる。**まとめ実行と同じ決まり**で作ってあり、
// ここでも処理は持たない（走らせるのは既にあるコマンド）
import {
  FINISH_ASSIGNED_FEATURE,
  collectFinishEstimate,
  offerSkippedFinishRerun,
  runFinishNewWork,
  type FinishNewWorkDeps,
} from "./features/finishNewWork";
import {
  FINISH_NEW_WORK_COMMAND,
  FINISH_STEPS,
  type FinishStepId,
} from "./core/finishNewWork";
// 走らなかった段の走らせ直しの印（設計書6.120.7。走らせ直しも命令の包みを通す）
import { skippedRerunArgs, skippedRerunOf } from "./core/skippedRerunArgs";
import {
  extendMarkdownItWithRuby,
  type MarkdownItLike,
} from "./core/markdownItRuby";
import {
  addEmphasis,
  addRuby,
  copyForPosting,
  importRuby,
} from "./features/ruby";
import { notationTargetPath, stopsOnOtherWork, type FrontManuscriptTarget } from "./features/frontManuscriptTarget";
import {
  MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE,
  MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE,
  MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE,
  MANUSCRIPT_EDITOR_VIEW_TYPE,
  ManuscriptEditorProvider,
  activeManuscriptTabUri,
  askNotationInActiveManuscript,
  askProposeEditInActiveManuscript,
  lastManuscriptCaret,
  openManuscriptForReading,
  openManuscriptVertical,
  refreshAllManuscriptAiReach,
  refreshAllManuscriptCounts,
  refreshAllManuscriptTerms,
  refreshManuscriptCounts,
  refreshManuscriptKinds,
  refreshManuscriptMemoMarkers,
  collectManuscriptEditorsCard,
  onDidChangeManuscriptStatus,
  frontManuscript,
  onDidChangeFrontManuscript,
  watchManuscriptTabs,
  watchDisconnectedManuscripts,
  carryAppearanceToRenamed,
  closeRenamedManuscript,
  type ManuscriptEditorDeps,
} from "./features/manuscriptEditor";
// 「すべて同期」の記録の前の保存（設計書5.5.19）。VS Code の文書の保存を呼ぶだけで、Node 専用の部品は引かない
import { createSyncPresave } from "./features/presaveBeforeSync";
// 「本文が見つからない」ときの文言は1か所に置く（`features/ruby.ts` と共用）
import {
  activeForeignManuscriptTabUri,
  activeTabFileUri,
  openManuscriptFile,
  warnManuscriptNotOpen,
} from "./features/manuscriptTab";
import { isUtf8ConvertFileArg } from "./core/utf8ConvertHint";
import {
  isManuscriptKeyArgs,
  proofCheckCommand,
  postingActionCommand,
  workForFile,
} from "./core/manuscriptKeys";
import { registeredPostingSites } from "./features/postingCopyRegistered";
import { showEditHistory } from "./features/editHistoryPanel";
import { toggleExternalAccessPermission } from "./features/externalAccessPermission";
import { ExternalAccessWatcher } from "./features/externalAccessWatcher";
import { SpotlightRequestWatcher } from "./features/spotlightRequestWatcher";
import {
  refreshStableBundle,
  writeAiInstructions,
} from "./features/writeAiInstructions";
import {
  importAdviceProfileMirror,
  importWriterProfileMirror,
  refreshAdviceProfileMirror,
  refreshWriterProfileMirror,
} from "./features/adviceProfileMirror";
import { startWindowCard } from "./features/windowCard";
import {
  IME_FREQUENT_WORDS_ENABLED,
  startImeLink,
  type ImeLinkHandle,
} from "./features/imeCurrentWork";
import { startImeCommitLink } from "./features/imeCommitLink";
import { ImeTypingMerge, type ImeTypingItem } from "./core/imeAppLink";
import { startLocalAiGate } from "./features/localAiGate";
import { startNoticeRecorder } from "./features/noticeRecorder";
import { startWorksSnapshot } from "./features/worksSnapshot";
import { startAiAssignmentsSnapshot } from "./features/aiAssignmentsSnapshot";
import { isEditorMode } from "./core/actorContext";
import { syncEditorModeContext } from "./core/editorModeContext";
import { describeBlocked, setActiveModeForGuide } from "./core/editorMode";
import { conflictFixHint } from "./core/syncEntryNames";
import {
  globalDecisionMemory,
  rememberDecisionMemory,
} from "./features/decisionMemory";
import { rememberFetchTroubleMemory } from "./features/fetchTroubleMemory";
import { rememberLocalAiHostApproval } from "./features/localAiHostApproval";
import {
  decideEditorProposal,
  loadEditorProposalsForMemo,
  rememberMemoPanelRefresher,
  reviewProposals,
  showEditorProposals,
  toggleReviewLock,
} from "./features/reviewProposals";
import {
  proposeByHand,
  proposeEditFromCommand,
  type HandProposalKind,
} from "./features/handProposal";
import { addSceneMemoHere } from "./features/sceneMemoCommand";
import { offerFirstRunSetupInVsCode } from "./features/firstRun";
import { splitCollectedFile } from "./features/splitCollectedFile";
import {
  copyBodyForPosting,
  copySubtitle,
  renameWithSubtitle,
} from "./features/episodeCopy";
import { NoteTitleRenamer } from "./features/noteTitleRename";
import { noteManuscriptMoved, watchMovedManuscriptSaves } from "./features/movedManuscripts";
import { stopOldNameWatch } from "./features/oldNameWatch";
import {
  removeChapter,
  renameChapter,
  startChapterAt,
} from "./features/manageChapters";
import {
  addWorkMemo,
  removeWorkMemo,
  transferMemo,
} from "./features/manageWorkMemos";
import {
  configurePostingSites,
  postNewEpisode,
  notifyPostingUnknownValuesOnce,
  recordRanking,
  setWorkCompletion,
} from "./features/postingKit";
import { reviewPosted } from "./features/postedReview";
import { onPostingSaved, onPostingUnknownValues } from "./core/postingStore";
import { setEpisodeRenameStatsFollower, setEpisodeRenameWorkLookup, setOpenBookEditor } from "./features/episodeLedgers";
import {
  RenameDriftChecker,
  registerExplorerRenameFollow,
} from "./features/episodeRenameWatch";
import {
  importReaderStats,
  recordReaderStats,
} from "./features/readerStats";
import {
  ReaderStatsHelperLink,
  registerReaderStatsHelperLink,
} from "./features/readerStatsHelperLink";
import {
  defaultDownloadFolder as downloadFolderOfAuthor,
  ownWorkDropController,
  UnregisteredOwnWorks,
} from "./features/unregisteredOwnWorks";
import { initSiteLinkGuide } from "./features/openSiteLink";
import {
  proposeChapters,
  suggestChapterName,
} from "./features/proposeChapters";
import { chaptersFromHeadings } from "./features/chaptersFromHeadings";
import {
  importChaptersFromBackup,
  importChaptersFromHelper,
} from "./features/importChaptersFromBackup";
import { importPostedFromHelper } from "./features/importPosted";
import { importNoteBackup, type NoteBackupImportDeps } from "./features/importNoteBackup";
import { importNoteFromMenu } from "./features/importNoteExport";
import { usePostingPendingMemory } from "./features/postingKitSession";
import { usePostingHelperMemory } from "./features/postingHelperPreference";
import { usePostingLineMemory } from "./features/postingLineCheck";
import { usePostingPublishMemory } from "./features/postingPublishMemory";
import { settlePendingOnStartup } from "./features/postedPendingSettle";
import { countUnextractedEpisodes } from "./features/extractionFreshness";
import {
  describeChosenScope,
  recordCheck,
  resolveCheckScope,
} from "./features/typoCheckScope";
import { switchMode } from "./features/switchMode";
import {
  openGeneratedMarkdown,
  revealFolder,
  setGeneratedStorageRoot,
} from "./views/openDocument";
import { GENERATED_DIR } from "./core/generatedFiles";
import { setTuningStoreRoot } from "./core/modelTuningStore";
import { formatDayTime } from "./core/timestampedFileName";
import { notifyDone, whenNoticePicked } from "./views/notify";
import { setDuplicateIdRepairHost } from "./features/duplicateIdRepair";
import { initBackupPickFolder } from "./features/backupPickFolder";
import { keysForHost } from "./core/keyLabels";

/**
 * **この束を読み終えた時刻**（設計書6.107）。
 *
 * ここより上の `import` は、`activate` が呼ばれるより前に**全部**走る
 * （静的importは呼ばれなくても実行される。実装ルール7）。束の評価に
 * 何秒もかかっていると、`activate` の中をいくら刻んでも1つも印が
 * 付かないまま時間が過ぎる。**入口より前は入口からは測れない**ので、
 * ここで時刻を取っておき、入口で差を取る。
 *
 * `Date.now()` ではなく `performance.now()` を使うのは、時計合わせで
 * 巻き戻ると経過時間が負になるため（`core/startupTiming.ts` と同じ）。
 */
const MODULE_LOADED_AT = performance.now();

/**
 * 選んだ作品の記憶先（設計書6.124.5）。前のメニューが使っていた鍵を引き継ぐ。
 *
 * **IDだけを覚える。** 作品そのものを写すと、名前を変えたり登録から
 * 外したりしたときに、消えた作品を指したままになる（実在の確認は
 * 読むたびに `core/selectedWork.ts` が行う）。
 */
const SELECTED_WORK_KEY = "novelai.stepMenu.selectedWorkId";

/**
 * 相談が別に覚えていた作品（1.35 まで）。**読むだけで、もう書かない。**
 * 上の鍵がまだ空のときにだけ使う。
 */
const OLD_CHAT_WORK_KEY = "novelai.workChat.selectedWorkId";

/**
 * 起動の数字を書き出すまでに、開いたときの点検を待つ上限（設計書6.107）。
 *
 * **点検は回線しだいでいつまでも終わらない。** 待ちきると、作者が
 * いちばん知りたい「一覧が出るまで何秒か」が1行も残らなくなる。
 */
const STARTUP_HANDOFF_WAIT_MS = 10_000;

/**
 * MD化の案内を「今はしない」と断られたファイルの記憶先
 * （作者の指示、2026-08-29）。
 *
 * **端末に残す**（作品フォルダーへは書かない）。断りは作者ひとりの都合で
 * あって作品の設定ではないし、同期対象へ入れると、書いていないのに
 * 差分が出る（`writingStatsStore.ts` と同じ理由）。
 */
const MARKDOWN_DECLINED_KEY = "novelai.manuscript.markdownDeclined";

/**
 * 読み上げに使う声の記憶先（設計書6.42）。
 *
 * **端末に残す。** どの声が入っているかは端末ごとに違うので、作品フォルダーへ
 * 書くと、同期した先で存在しない声を指すことになる（MD化の断りと同じ理由）。
 */
const READ_ALOUD_VOICE_KEY = "novelai.readAloud.voice";
/** 校正の波線を出すか（原稿エディターの［表示］。設計書6.25.15） */
const FINDING_LINES_SHOWN_KEY = "novelai.manuscript.findingLines";

/**
 * 人物の声（AivisSpeech／VOICEVOX）で読むかの記憶先（設計書6.42.3）。
 * エンジンが入っているかは端末ごとに違うので、声の選択と同じく端末に残す。
 * 0.146.0 からはエンジンの名前を書く（OSの声は false。読み方は `readAloudEngineChoiceOf`）。
 */
const READ_ALOUD_ENGINE_KEY = "novelai.readAloud.engine";

/** 人物の声の実体（使うときに初めて読む。起動を重くしない） */
/** 測った声づくりの速さを残す先（activate で入れる。globalState を verifiedState で包んだもの） */
let voicePaceStore: import("./features/voiceReading.js").VoicePickMemory | undefined;

function loadVoiceReading(): Promise<typeof import("./features/voiceReading.js")> {
  return import("./features/voiceReading.js").then((loaded) => {
    // 読み戻しと保存先の指定は、係ごとに1回でよい（同じ値を入れ直しても害はないが、読み戻しは最初だけ）
    if (voicePaceStore && !voicePaceStoreUsed) {
      voicePaceStoreUsed = true;
      loaded.voiceReadingService().usePaceStore(voicePaceStore);
    }
    return loaded;
  });
}
let voicePaceStoreUsed = false;

/**
 * 人物の声で音声に書き出す（設計書6.42.4）の実体。朗読と同じく使うときに読む。
 * 原稿エディターの列と、作品一覧の話の右クリックの2つの入口から呼ぶ
 */
function loadVoiceExport(): Promise<typeof import("./features/voiceExport.js")> {
  return import("./features/voiceExport.js");
}

/** ブラウザ版で音声に書き出せない理由（朗読と同じく、手元のエンジンに届かない） */
const VOICE_EXPORT_BROWSER_REASON =
  "ブラウザ版の VS Code からは、この PC で動く音声合成のエンジン（AivisSpeech・VOICEVOX）に接続できないため、音声に書き出せません。手元の VS Code で開くと使えます。";

/** 編集者モードで呼ばれたときの理由（作者の機能。画面と右クリックでは出していない） */
const VOICE_EXPORT_EDITOR_REASON =
  "人物の声で音声書き出しは作者の機能です。編集者モードでは使えません。";

/** ブラウザ版で読み間違いを調べられない理由（人物の声のエンジンに届かない。設計書6.42.5） */
const MISREAD_CHECK_BROWSER_REASON =
  "ブラウザ版の VS Code からは、この PC で動く音声合成のエンジン（AivisSpeech・VOICEVOX）に接続できないため、読み間違いを調べられません。手元の VS Code で開くと使えます。";

/** 編集者モードで呼ばれたときの理由（人物の声は作者の機能） */
const MISREAD_CHECK_EDITOR_REASON =
  "読み間違い確認は、人物の声で読む作者の機能です。編集者モードでは使えません。";

/**
 * MP3 の変換の部品を読む（設計書6.42.4）。**拡張機能の束に入れず、`dist/lame.js` を
 * 使うときに読む**——LAME（LGPL-3.0）を別のファイルのまま配り、差し替えられるようにするため
 * （`esbuild.js` の `lame`）。`require` に渡すのは文字列の変数なので、esbuild は束ねない
 */
function mp3EncoderLoader(extensionPath: string): () => Promise<Mp3EncoderFactory> {
  return async () => {
    const file = path.join(extensionPath, "dist", "lame.js");
    const loaded = require(file) as {
      Mp3Encoder?: new (channels: number, sampleRate: number, kbps: number) => Mp3EncoderLike;
    };
    const Encoder = loaded.Mp3Encoder;
    if (typeof Encoder !== "function") {
      throw new Error(`MP3 の変換の部品（${file}）を読み込めませんでした`);
    }
    return (channels, sampleRate, kbps) => new Encoder(channels, sampleRate, kbps);
  };
}

/**
 * この起動が始まった時刻。
 *
 * **提案パネルの一覧は、端末に残らない。** VS Code を閉じると消えるので、
 * 「未適用0件」が「全部当てた」なのか「一覧ごと消えた」なのか区別が
 * つかない。前回の起動で作られた待ちかどうかは、これと突き合わせて見る
 * （名前の付け替えの資料反映。設計書6.37.3）。
 */
const SESSION_STARTED_AT = Date.now();

/** 待ちを作った時刻を、作者が読める形にする。読めない値はそのまま見せる */
function describeCreatedAt(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : formatDayTime(at);
}

/**
 * 前回までの起動で作られたものか。
 *
 * 真なら、提案パネルの「未適用0件」は当てにできない——全部を適用したのか、
 * 一覧ごと消えたのかが区別できない。**時刻が読めないときも真**にする
 * （案内を出しすぎるほうが、黙って進むより安全である）。
 */
function isFromEarlierSession(iso: string): boolean {
  const at = new Date(iso).getTime();
  return Number.isNaN(at) || at < SESSION_STARTED_AT;
}

/**
 * 校正のコマンドで、未保存の本文を保存してから走らせる（設計書6.80）。
 *
 * **保存できなかったのも「中止」として返す。** 作者が「中止」を選んだのと
 * 原因は違うが、**次の検知でも同じ理由でまた止まる**——保存できない文書は
 * そこに残ったままである。「失敗（`CHECK_FAILED`）は次へ進む」のは、
 * 次では起きないかもしれない失敗（AIのレート上限・応答の解析）に対する
 * 扱いであって、前提が欠けたままの状態には当てはまらない。
 *
 * @returns 保存できたら `undefined`。走らせられないときは、そのまま
 *   返してよい戻り値
 */
async function saveBeforeCheck(
  work: WorkEntry,
  actionLabel: string,
  /** 原稿エディターのキーから呼ばれた節点なら、確認を Enter で進める形にする */
  node?: unknown
): Promise<CheckCommandOutcome | undefined> {
  const saved = await saveDirtyDocumentsBeforeExtraction(work, actionLabel, {
    askInPicker: manuscriptKeyFileOf(node) !== undefined,
  });
  return saved ? undefined : CHECK_CANCELLED;
}

/**
 * 校正の検知の前の未保存を、**実行の確認の窓で保存する**形にして渡す
 * （作者の判断 2026-11-02。`features/presave.ts`）。
 *
 * それまでは範囲を選ぶ前に「未保存の変更が N 件あります。保存してから
 * 実行しますか？」と訊いていた（範囲・保存・実行の確認で3回）。いまは機能の
 * 確認の窓に1行書き、［実行］で保存する。
 *
 * **まとめ実行の中だけは、これまでどおり先に訊く**——機能の確認は飛ばされる
 * （まとめ側が1回だけ確認している）ので、確認の窓で保存する道が無い。まとめ側が
 * 始める前に保存しているので、ふつうはここで未保存は見つからない（走っている
 * 間に打った分だけ）。
 *
 * @returns 機能へ渡す保存の口（`presave`）。まとめ実行の中で取りやめたら undefined
 */
async function presaveForCheck(
  work: WorkEntry,
  actionLabel: string,
  node: unknown,
  options: CheckRunOptions | undefined
): Promise<{ presave?: Presave } | undefined> {
  if (isSuiteConfirmed(options)) {
    const unsaved = await saveBeforeCheck(work, actionLabel, node);
    return unsaved ? undefined : {};
  }
  // 打った直後に押しても、確認の窓の「未保存 N 件」を数え落とさない
  if (!(await settleManuscriptsOf(work, actionLabel))) return undefined;
  return { presave: preparePresave(work, actionLabel) };
}

/**
 * 原稿エディターのキー（package.json の keybindings。設計書6.25.10）から
 * 呼ばれたコマンドへ渡した節点と、そのとき開いていた原稿の場所。
 *
 * **節点そのものは普通の作品・話の節点と同じ形にする。** 関門（種類・前提）も
 * 作品の決め方（`resolveWork`）も、作品一覧の右クリックと同じ道を通るので、
 * 確認の出方が入口で変わらない。キーから来たことは
 * ここに控え、Enter で進める形にしたい所（保存の確認・範囲の先頭・相談の
 * 作品）だけが見る。WeakMap なので、節点を捨てれば控えも消える。
 */
const manuscriptKeyFiles = new WeakMap<object, string>();

/** 原稿から命令へ渡す節点を作れず、命令を走らせないときの印（`manuscriptNodeFor`） */
const STOP_MANUSCRIPT_COMMAND = Symbol("stopManuscriptCommand");

/** キーから来た節点なら、そのとき開いていた原稿の場所 */
function manuscriptKeyFileOf(node: unknown): string | undefined {
  return typeof node === "object" && node !== null
    ? manuscriptKeyFiles.get(node)
    : undefined;
}

export async function activate(
  context: vscode.ExtensionContext
): Promise<{ extendMarkdownIt<T extends MarkdownItLike>(md: T): T }> {
  voicePaceStore = verifiedState(context.globalState);
  // 送信を断られた覚えを、起動し直しても残す（作者の答え 2026-11-16。設計書5.5.21）
  globalPushRejections.attach(verifiedState(context.globalState), (error) =>
    logFailure("送信を断られた覚えを保管庫へ写せなかった", {
      詳細: error instanceof Error ? error.message : String(error),
    })
  );
  // 前のバージョンの取り込みが残した退避のうち、調べ終えたもの（設計書5.5.18 ①）
  leftDraftMemory.attach(verifiedState(context.globalState));
  /**
   * 起動の所要時間（設計書6.107）。
   *
   * 作者の機械ではメニューや作品一覧が出るまでに10秒以上かかるが、
   * 母艦でデータ量を測っても説明がつかない。**当てずっぽうで直さず、
   * 作者の機械で計る。** ここは入口なので、いちばん最初に作る。
   *
   * **束の読み込みにかかった時間も渡す。** ここへ来るまでに静的importが
   * 全部走っており、その時間は入口からの累積には入らない。
   */
  const startupTiming = beginStartupTiming(
    undefined,
    performance.now() - MODULE_LOADED_AT
  );

  /**
   * イベントループの遅れの見張り（設計書6.107。0.74.11）。
   *
   * **「読み 58,191ms」の正体を決めるために要る。** 同じ機械で Node に
   * 直接読ませれば698ファイルで255msなので、読み口そのものが遅いとは
   * 考えにくい。**遅れの合計が読みの待ちと釣り合えば「握られている」、
   * 釣り合わなければ「読み口が遅い」**と読める。
   *
   * **入口で始めて、作品一覧の初回描画で止める。** 走査が走っている
   * あいだを丸ごと覆う必要があるので、ここより後ろには置けない。
   */
  const loopLagMeter = startLoopLagMeter();

  /*
    **外部プロセスの要る命令を隠す印**（設計書5.8.16）。package.json の `when` は
    `!novelai.processesBlocked` なので、立てる前は「出す」側。ブラウザ版でだけ
    立つ。待たずに頼む（起動の道に待ちを足さない）
  */
  void vscode.commands.executeCommand(
    "setContext",
    PROCESSES_BLOCKED_CONTEXT,
    !processCommandsUsableHere()
  );
  // 編集者モードの出し分けの印（設定の読みに頼らない。0.134.8）
  void syncEditorModeContext();

  /**
   * どちらの読み口を選んだか（設計書6.107。0.74.11）。
   *
   * **「Node 側へ行っているはず」を数字にする。** 起動の1行へ添えるが、
   * 決まるのは動的 import のあとなので、掴んでおいて書くときに読む。
   * 走査より先に頼んでおけば、一覧が出るころには必ず入っている。
   */
  let startupReaderKind: ReaderKind | undefined;
  void readerKind().then((kind) => {
    startupReaderKind = kind;
  });

  /**
   * 作品が決まらない処理のログの置き場所（保管庫）。
   *
   * **入口で決める。** 渡すのは下の `setFallbackLogRoot` だが、起動の
   * プロファイル（下）も同じ場所へ書くので、値だけ先に作っておく。
   * `vscode-userdata:` を手元だけ OS のパスへ倒す判定は `storageRootFrom`
   * にある（手元とブラウザで扱いが逆になる。生成文書の置き場と同じ判定）。
   */
  const fallbackLogRoot = storageRootFrom(context.globalStorageUri);

  /*
    globalState の書き込みを確かめる包み（`core/verifiedMemento.ts`。設計書5.7.8）の
    当て直し・失敗をログへ流す口。**書き込みより先につなぐ**——起動の途中の
    書き込み（「はじめまして」の印など）こそ送り返しと重なりやすい。
  */
  setVerifiedStateReporter({
    onRepaired: (key) => {
      logFailure("保管庫の書き込みが遅れて消えたので当て直した", {
        鍵: key,
        詳細: "VS Code の globalState で、先の書き込みの送り返しが後から届いた",
      });
      // 消えていた間に「同意なし」で描いた執筆統計を、当て直した値で描き戻す（0.141.1）
      void refreshWritingStatsAfterRepair(key).catch(() => undefined);
    },
    onFailed: (key, error) =>
      logFailure("保管庫の書き込みが遅れて消え、当て直せなかった", {
        鍵: key,
        詳細: error instanceof Error ? error.message : String(error),
      }),
    onSkipped: (key) =>
      logStep(`保管庫の値（${key}）がほかの所で変わっていたので、当て直さなかった`),
  });
  /**
   * 待たずに覚える所（メニューの開閉・選んだ作品）。確かめて書き、
   * **残せなかったらログに残す**——投げ捨てにすると、確かめの失敗が
   * 誰にも受け取られない拒否になる。
   */
  const rememberInBackground = (key: string, value: unknown): void => {
    verifiedState(context.globalState)
      .update(key, value)
      .catch((error: unknown) =>
        logFailure("保管庫へ覚えられなかった", {
          鍵: key,
          詳細: error instanceof Error ? error.message : String(error),
        })
      );
  };

  /**
   * 出した知らせの記録（MCP の notices.recent。作者の承認 2026-09-24）。
   *
   * **入口のすぐ後ろで包む。** `vscode.window` の知らせの3つを包むので、
   * これより前に出た知らせは記録に残らない——起動の途中の知らせ
   * （フォルダーが見つからない、など）こそ実機確認で見たい。
   * ブラウザ版では何もしない（読む相手の MCP サーバーが走らない）。
   */
  const noticeRecorder = startNoticeRecorder(context);
  if (noticeRecorder) {
    context.subscriptions.push(noticeRecorder);
    flushNoticeRecorder = noticeRecorder.flush;
  }

  /**
   * 起動のプロファイル（設計書6.107。0.74.11）。
   *
   * **環境変数 `NOVELAI_STARTUP_PROFILE` を立てたときだけ動く。**
   * 立っていなければ `undefined` が返り、以降は何も起きない
   * （作者の環境では立てない。ノートで測るための仕掛けである）。
   */
  const startupProfile = await startStartupProfile({
    logRoot: fallbackLogRoot,
    onSaved: (filePath) => {
      // 起動は作品が決まらない処理なので、保管庫側のログへ書く
      useLogFile(undefined);
      logStep(`起動のプロファイルを書いた：${filePath}`);
    },
    onFailed: (error) => {
      logFailure("起動のプロファイル", {
        詳細: error instanceof Error ? error.message : String(error),
      });
    },
  });

  /**
   * いま走っている操作（設計書6.17.4の末尾）。
   *
   * **`activate` のスコープに置く。** 拡張機能ホストが再読み込みされれば
   * 箱ごと作り直されるので、解けないまま残ることがない。
   */
  const runningCommands = new Set<string>();

  /**
   * いま走っている同期の系の操作の数（設計書6.15.1、自動の送り直し）。
   *
   * `runningCommands` は2本目を断る操作しか覚えない（「取り込む」「送る」は
   * 塞いでいない）。自動の送り直しは、同期の系が1つでも走っていれば
   * 控える——同じ置き場へ git を2本走らせないため。数で持つのは、塞いで
   * いない操作が同時に2本走りうるからである。
   */
  let syncCommandsRunning = 0;
  /** 開いたときの点検が走っているか（これも自動の送り直しを控えさせる） */
  let startupHandoffRunning = false;
  /**
   * 自動の送り直しの試行が走っていれば、終わるまで待つ（上限30秒）。
   * 同期の系の操作は、始める前にこれを通す——同じ置き場へ git を
   * 2本走らせないため。送り直しの係ができるまでは空のまま
   */
  let waitForResend: (() => Promise<unknown>) | undefined;

  /**
   * 種類の関門（設計書6.109.7）。
   *
   * エッセイ・歌詞の作品では、人物・筋・伏線を扱う操作を右クリック・
   * メニューから隠している。**コマンドパレットからは呼べる**
   * （消さずに隠す）ので、押されたらここで「この種類の作品では使いません」と
   * 断る。黙って走らせると、人物のいない歌詞から人物を探して空の結果を返す。
   *
   * **作品が分からないときは断らない**（`"unknown"`）。作品を訊くのは
   * 前提の関門かコマンド自身の役目で、ここで先回りして訊くと、これまで
   * 出ていなかった問いが増える。前提の関門が作品を決めたあとで、もう一度見る。
   * **コマンド自身が作品選択を出す操作では、選ばれたあとには断れない**
   * （作品が複数あり、本文を開かずにパレットから押したときだけ。右クリック・
   * ステップ・本文を開いての実行では作品が分かるので必ず断れる）。
   */
  const guardWorkKind = async (
    command: string,
    args: unknown[]
  ): Promise<"run" | "stop" | "unknown"> => {
    if (kindFeatureOfCommand(command) === "anyKind") return "run";
    const work = workOfCommandArgs(registry, command, args);
    if (!work) return "unknown";
    let kind;
    try {
      kind = await readWorkKind(work);
    } catch {
      // 種類が読めないせいで操作を止めない（読めなければ小説と同じ扱い）
      return "run";
    }
    if (isCommandVisibleForKind(command, kind)) return "run";
    const label = findAction(command)?.label ?? exclusiveLabelOf(command) ?? command;
    void vscode.window.showInformationMessage(
      kindFeatureOfCommand(command) === "scriptOnly"
        ? scriptOnlyMessage(label)
        : kindMismatchMessage(label, kind)
    );
    return "stop";
  };

  /**
   * 前提（設定資料・あらすじ・プロット・単話プロット）の関門（設計書6.94）。
   *
   * **登録の口が1つなので、ここに置けば入口を選ばない。** メニュー・
   * コマンドパレット・右クリックのどこから押しても
   * 同じ案内になる。
   *
   * **実行の札を取る前に通す。** 関門は代わりの操作や前提を作る操作を
   * その場で走らせるので、札を握ったまま入ると自分の札を自分で待つ。
   *
   * @returns 走らせるなら、コマンドへ渡す引数（作品を解決したら差し替える）
   */
  const guardPrerequisites = async (
    command: string,
    args: unknown[]
  ): Promise<{ run: false } | { run: true; args: unknown[] }> => {
    const item = findAction(command);
    if (!item?.needs || item.needs.length === 0) return { run: true, args };
    // まとめ実行では作者を止めない（設計書6.80）。飛ばした理由は
    // 機能の側が最後のまとめへ並べる
    if (isSuiteConfirmed(args[1])) return { run: true, args };
    // 右クリックでファイルを指して呼ばれたなら、前提はその1件が担っている
    if (args[0] instanceof vscode.Uri) return { run: true, args };
    // 作品が1つも無いのは、この関門の話ではない（コマンドの側が案内する）
    if (registry.list().length === 0) return { run: true, args };

    const given = args[0] as WorkRef | undefined;
    // 作品の決め方は `resolveWork` の1つに任せる（設計書6.124.5）。ここで開いている
    // ファイルから決めると、上に出ている作品と違う作品で動くことがある
    const work = given?.work ?? (await resolveWork(undefined, registry));
    // 選ばずに閉じたなら、そこで終わり。もう一度選ばせない
    if (!work) return { run: false };

    if ((await checkPrerequisites(item, work)) !== "proceed") {
      return { run: false };
    }
    // **解決した作品を渡す。** そのままだと、コマンドの側でもう一度
    // 作品を選ばされる（同じことを2度聞かれる）
    const forwarded = [...args];
    if (!given) forwarded[0] = { type: "work", work } satisfies WorkRef;
    return { run: true, args: forwarded };
  };

  /**
   * コマンド登録の入口。**登録の口を1つにまとめておく。**
   *
   * 0.45.0 まではここで押した操作を記録していた（F5の開発ホスト限定。
   * 実機確認の道具ごと撤去した。設計書6.26）。包みそのものは残す——
   * 登録が1か所であることに検査が拠っており（`contributesShape.test.ts` は
   * この関数へ渡すコマンドIDを読んで、宣言と突き合わせる）、
   * 約90か所を素の `vscode.commands.registerCommand` へ散らす理由も無い。
   *
   * 0.49.3 から、**同じ操作の2本目をここで断る**（作者の報告 2026-09-12
   * 「すべて同期を2回押してしまうことがあったが、複数立ちあがった」）。
   * 対象は `exclusiveCommands.ts` に並べてあり、画面を開くだけのものは
   * 入っていない。**断りはモーダルにしない**——作者は誤って2回押しただけで、
   * 手を止めさせる場面ではない。
   *
   * さらに、**前提の関門をここで通す**（上の `guardPrerequisites`）。
   */
  /**
   * 操作が済んだことを知りたい人（設計書6.104）。
   *
   * **登録の口が1つであることに相乗りする。** 画面で指しながらの案内は、
   * 作者が自分で押したときにも次の段へ進む必要があるが、約90か所の
   * コマンドへ1行ずつ足して回るのは、足し忘れが必ず出る。
   *
   * 相談パネルはこの包みより後で組み立てるので、後から差し込める形に
   * してある（案内していないあいだは、呼ばれても最初の1行で戻る）。
   */
  let onCommandFinished: ((command: string) => void) | undefined;

  /**
   * 命令が終わるたびに、編集者の手順の進み具合を読み直す口（設計書5.6.6）。
   * 提案を置く・校閲の範囲を選ぶ・返すは、どれも台帳のファイルを書くだけで知らせを出さない。
   * 命令の終わりに読み直せば、押した手順の印がその場で「済み」に変わる。
   * メニューはこの包みより後で組み立てるので、後から差し込む
   */
  let afterAnyCommand: (() => void) | undefined;

  /**
   * 原稿エディターのキーから来た印（`{ source: "manuscriptEditor" }`）を、
   * **前面の原稿の作品・話の節点**へ直す（設計書6.25.10）。
   *
   * - 「この話の誤字脱字」は話の節点（`EpisodeNode`）を受けるので、話まで引く
   * - ほかは作品の節点（右クリックと同じ形）
   * - 前面が原稿エディターでない・登録した作品の中に無いときは、印を外して
   *   **今までどおりの道**（作品を訊く）へ戻す。推し量って別の作品で走らせない。
   *   話を引けない誤字脱字だけは、ここで一言出して止める（黙ると壊れて見える）
   *
   * @returns コマンドへ渡す引数。止めるなら undefined
   */
  const resolveManuscriptKeyArgs = async (
    command: string,
    args: unknown[]
  ): Promise<unknown[] | undefined> => {
    const rest = args.slice(1);
    const uri = activeForeignManuscriptTabUri()
      ? undefined
      : activeManuscriptTabUri();
    const filePath = uri ? fromUri(uri) : undefined;
    const node = await manuscriptNodeFor(command, filePath);
    return node === STOP_MANUSCRIPT_COMMAND ? undefined : [node, ...rest];
  };

  /**
   * 原稿の場所から、命令へ渡す節点を作る（キーと上の列の［校正］で共用）。
   *
   * 上の列の［校正］（作者の判断 2026-11-02）は、押した原稿が分かっているので
   * 前面のタブから引き直さない。**節点の作り方と控え（`manuscriptKeyFiles`）は
   * キーと同じ**にして、関門・保存の確認・範囲の先頭が入口で変わらないようにする。
   *
   * @returns 命令へ渡す第1引数（作品が分からなければ undefined＝作品を訊く道）。
   *   止めるなら `STOP_MANUSCRIPT_COMMAND`
   */
  const manuscriptNodeFor = async (
    command: string,
    filePath: string | undefined
  ): Promise<unknown> => {
    const work = filePath ? workForFile(registry.list(), filePath) : undefined;

    // 話の節点を受ける命令（この話の誤字脱字、［投稿］の「投稿ヘルパーへ渡す」＝この話を投稿する）。
    // 引数なしで呼ぶと、どちらも「どの行で押されたか」が無いと言って止まる（requireTreeNode）
    // 「校正一括実行（この話）」（作者の答え 2026-11-27）も話が要る。話として見つからないのに
    // 作品を訊く道へ落とすと、押した話でなく作品全体で校正が走る
    const suite = command === PROOFREADING_SUITE_COMMAND;
    if (
      command === "novelai.checkTyposForFile" ||
      command === "novelai.postThisEpisode" ||
      command === "novelai.renameWithSubtitle" ||
      command === "novelai.convertToScriptFormat" ||
      command === "novelai.extractSettingsEpisode" ||
      suite
    ) {
      const episode =
        work && filePath
          ? (await treeProvider.getEpisodes(work)).find((item) =>
              path.isSamePath(item.filePath, filePath)
            )
          : undefined;
      if (!work || !filePath || !episode) {
        void vscode.window.showInformationMessage(
          "開いている原稿が、登録した作品の話として見つかりませんでした。" +
            "作品一覧から話を開いてから押してください。"
        );
        return STOP_MANUSCRIPT_COMMAND;
      }
      if (suite) {
        // まとめ実行は作品の節点を受ける。控えには**走査が返した話の場所**を入れる
        // （プロット逸脱の絞りは厳密な一致で比べるので、開いたタブの書き方のままだと0話になる）
        const ref: WorkRef = { type: "work", work };
        manuscriptKeyFiles.set(ref, episode.filePath);
        return ref;
      }
      const node = new EpisodeNode(work, episode);
      manuscriptKeyFiles.set(node, filePath);
      return node;
    }

    if (!work || !filePath) return undefined;
    const ref: WorkRef = { type: "work", work };
    manuscriptKeyFiles.set(ref, filePath);
    return ref;
  };

  /*
    **作品一覧の右クリックの品書きに並ぶ命令**（0.105.2、`core/treeMenuLog.ts`）。
    入口で「行あり（種類）／行なし」を操作ログへ1行残す。品書きを押したのに
    何も起きないとき、届いたのか・行が渡らなかったのか・届かなかったのかを
    ログで分けるため。コマンドパレットから引数なしで呼ばれた回も「行なし」で
    残る（どちらから来たかは VS Code が教えてくれない）。
  */
  const treeMenuCommands = treeMenuCommandsFrom(
    context.extension.packageJSON,
    "novelai.works"
  );

  /** 本体が走っている命令の数（記録の書き先を外してよいかの判断に使う） */
  let commandsInFlight = 0;

  /**
   * AI に届かない灰色の命令の関所（設計書6.120）。AI の登録簿を作ったあとで置く
   * （登録簿はこの包みより後ろで作られる）
   */
  let aiCommandGate:
    | ((command: string, label: string | undefined) => Promise<boolean>)
    | undefined;

  const registerCommand: typeof vscode.commands.registerCommand = (
    command,
    callback,
    thisArg
  ) =>
    vscode.commands.registerCommand(command, async (...args: unknown[]) => {
      /*
        **記録の書き先は、命令の入口で外す**（作者の裁定 2026-11-05）。
        書き先は拡張機能の中で共有の1つの値なので、`useLogFile` を呼ばない
        命令は、直前に別の命令が決めた作品のログへ書いていた（試験で、前の試験の
        作品フォルダーにログが入っていた）。外せば既定の置き場（保管庫）へ行く。
        命令は自分で作品を決めるなら、そのとき `useLogFile` で向け直す。
        **ほかの命令が走っている間は外さない**——長い処理が後から行を書くとき、
        共有の値を外すとその行が保管庫へ逸れる（外さないのは今までと同じ振る舞い）
      */
      if (commandsInFlight === 0) useLogFile(undefined);
      /*
        **メニューから押した印は、最初に、押した時点の選んだ作品へ替える**
        （設計書6.124.5）。メニューの上に作品名が出ているので、名指しとして渡し、訊かない。選んだ作品が無ければ「引数なし」として届け、
        作品を決める所で選ばせる（`detailMenuAsk`）。印のまま渡すと、引数を作品の
        節点と読む命令が取り違える
      */
      const fromDetailMenu = isDetailMenuArgs(args[0]);
      if (fromDetailMenu) {
        args = [selectedWorkRefFor(command), ...args.slice(1)];
      }
      // 関門より先に残す（関門で止まった回も「届いた」ことは分かるように）
      if (treeMenuCommands.has(command)) {
        logStep(describeTreeMenuCall(command, args[0]));
      }
      // **原稿エディターのキーから来た印は、関門より先に節点へ直す**
      // （設計書6.25.10）。印のままだと、関門が作品を見つけられずに
      // 「作品を選択」を出す
      if (isManuscriptKeyArgs(args[0])) {
        const resolved = await resolveManuscriptKeyArgs(command, args);
        if (!resolved) return undefined;
        args = resolved;
      }
      // メニューから押したのに渡す作品が無かった回は、開いているファイルから
      // 推し量らずに選ばせる。押されるたびに置き直し、古い印を残さない
      const askToken =
        fromDetailMenu && args[0] === undefined ? {} : undefined;
      detailMenuAsk = askToken;
      // 種類の関門（設計書6.109.7）は前提の関門より先に通す。歌詞の作品で
      // 「先に人物を抽出しますか」と訊いても意味が無い
      // 関門で止まった回も、メニューの印を残さない（下の finally を通らない）
      const dropAsk = (): undefined => {
        if (askToken !== undefined && detailMenuAsk === askToken) {
          detailMenuAsk = undefined;
        }
        return undefined;
      };
      const kindGate = await guardWorkKind(command, args);
      if (kindGate === "stop") return dropAsk();
      /*
        **AI に届かない灰色の項目は、ここで確かめ直す**（設計書6.120。作者の決め
        2026-11-30）。灰色の項目・コマンドパレットのどちらから来ても同じ。灰色でなければ
        素通り。前提の関門（「先に人物を抽出しますか」）より先に置く——AI に届かないのに
        AI を使う前段を勧めても進めない。札（beginCommand）より前なので、知らせの答えを
        処理中の印を立てたまま待つことはない
      */
      if (
        aiCommandGate &&
        !(await aiCommandGate(command, findAction(command)?.label))
      ) {
        return dropAsk();
      }
      const gate = await guardPrerequisites(command, args);
      if (!gate.run) return dropAsk();
      args = gate.args;
      // 前提の関門が作品を決めた（作品選択で選ばれた）なら、その作品で見直す
      if (kindGate === "unknown" && (await guardWorkKind(command, args)) === "stop") {
        return dropAsk();
      }

      // 断りには**動いているほうの名前**を出す（同じ組の別の操作で止まることがある）
      const busyWith = busyCommandFor(runningCommands, command);
      if (!beginCommand(runningCommands, command)) {
        vscode.window.showInformationMessage(exclusiveBusyMessage(busyWith ?? command));
        return dropAsk();
      }
      const syncBusy = isSyncBusyCommand(command);
      if (syncBusy) syncCommandsRunning += 1;
      commandsInFlight += 1;
      try {
        // **数を増やしてから待つ。** 先に数えておけば、待っている間に
        // 送り直しの次の試行が始まることはない
        if (syncBusy && waitForResend) await waitForResend();
        const returned = await callback.apply(thisArg, args);
        /*
          **成功して返ったときだけ知らせる**（設計書6.104）。

          前提の関門で止まった回（上で return 済み）と、例外で落ちた回を
          数えると、やっていない段が「済んだ」ことになる。

          **戻り値も見る**（2026-09-21）。ここを見ずに知らせていたので、
          作品選択を閉じて取りやめても「正常に返った」だけで済んだ扱いに
          なり、案内が次の段へ進んでいた。判断は `core/guidedTour.ts` に
          置いてある——`activate` は単体で動かせないので、ここに条件を
          書くと確かめられないまま腐る。
        */
        announceCommandFinished(command, returned, onCommandFinished, (error) =>
          logFailure("操作の通知", {
            操作: command,
            理由: error instanceof Error ? error.message : String(error),
          })
        );
        return returned;
      } catch (error) {
        /*
          **拡張機能が裏で入れ替わったときだけ、受け止めて案内する**
          （設計書6.106）。

          VS Code が更新すると古い版のフォルダーが消えるのに、開いている
          ウィンドウは古い版を動かし続ける。この拡張機能はコマンドの本体を
          押されたときに読む作りなので、押した瞬間に「もう無いフォルダー」を
          探しに行って落ちる。作者の画面には素の「システム エラー」しか
          出ていなかった。

          **それ以外の失敗はそのまま投げ直す**（いまの振る舞いを変えない）。
        */
        if (!handleStaleBundleFailure(error, context.extensionPath, command)) {
          throw error;
        }
        return undefined;
      } finally {
        // **失敗しても、途中で止めても必ず解く。** 解き忘れると、その操作が
        // 二度と押せなくなる（重複起動より重い壊れ方）
        endCommand(runningCommands, command);
        commandsInFlight -= 1;
        if (syncBusy) syncCommandsRunning -= 1;
        // 作品を決めずに終わった操作の印も残さない（ほかの操作の印には触らない）
        dropAsk();
        afterAnyCommand?.();
      }
    });

  /**
   * 作品に属さない生成文書（使い方・診断・セットアップの内訳・IME辞書の
   * 手順）の置き場を、ここで一度だけ渡す（設計書6.17.7）。
   *
   * **各機能へ `context` を持ち回らない**——生成文書を開く場面は8か所あり、
   * そのすべてに引数を足すのは、この件と関係のないところまで書き換える
   * ことになる。`useLogFile` と同じ形にしてある
   */
  setGeneratedStorageRoot(
    vscode.Uri.joinPath(context.globalStorageUri, GENERATED_DIR)
  );

  /*
    **作品が決まらない処理のログも、ファイルに残す**（作者の裁定、
    2026-09-19）。置き場は生成文書と同じ考え方で、拡張機能の保管庫である。

    それまでは書庫に作品が2つ以上あると `logTargetWorkFolder` が
    `undefined` を返し、AIチューニングの記録が**どこにも残らなかった。**
    実機では12分かけて測った結果も、反映待ちで止まっていることも、
    通知が消えた時点で失われている。

    値そのものは `activate` の入口で作ってある（起動のプロファイルも
    同じ場所へ書くため）。`vscode-userdata:` を手元だけ OS のパスへ
    倒すのは `storageRootFrom`（生成文書の置き場と同じ判定）。
  */
  setFallbackLogRoot(fallbackLogRoot);

  /**
   * AIチューニングの台帳の置き場も、ここで一度だけ渡す（設計書6.49）。
   *
   * **待つ。** 台帳は最初のAI呼び出しから引かれる（待ち時間・読める長さ）
   * ので、読み込みを待たずに進むと、起動直後の1回だけ測った値が
   * 効かないことになる。読むのは小さなJSONひとつである。
   */
  await setTuningStoreRoot(context.globalStorageUri);
  startupTiming.mark("調整の台帳");

  /*
    **左のビューを、素の状態から始める**（作者の報告、2026-09-03
    「再起動したとき、詳細メニューの下に『AIに相談』が無いことがある」）。

    ビューの出し入れを決めている印（`novelai.focusChat`・`novelai.soloView`）を
    持っているのはVS Code側で、拡張機能ではない。**拡張機能ホストだけが
    再起動したとき、前の印はそのまま残る**——`soloView = 'menu'` が
    残っていれば、相談のビューだけ消えた状態で立ち上がる。理由は
    `viewVisibility.ts` にある。

    **ビューを前面に出したりはしない。** サイドバーを開けば見出しが在る、
    という状態に戻すだけである。
  */
  await resetViewVisibility((key, value) =>
    vscode.commands.executeCommand("setContext", key, value)
  );
  startupTiming.mark("ビューの表示");

  const registry = new WorkRegistry(context);

  // 編集部が校閲中の話を、作者が書けないようにする関所と、素のエディターへの警告
  // （作者の裁定、2026-10-28。ブラウザ版でも動く＝git を使わない）
  // 素のエディターで校閲中の話に打った字は、原稿エディターと同じ控えへ回す（0.141.1。設計書6.25.9）
  context.subscriptions.push(
    installEditorLockGuard(registry, { readonlyRescues: verifiedState(context.workspaceState) })
  );

  // 作者が VS Code で打って保存する道でも、Shift_JIS の話の「〜」などを黙って置き換える
  // （0.148.1。設計書5.4.2。VS Code は符号の無い字を「?」にして書くため）
  context.subscriptions.push(installShiftJisSaveGuard(registry));
  // 保存していない間に、外で書き換えられた本文を、気づかずに保存で消す前に控える（受付 T0108。設計書6.25.7）
  context.subscriptions.push(watchOutsideChanges({ workOf: (filePath) => workOfPath(registry, filePath) }));

  // 投稿状態の台帳に、この版が知らない値（連載の状態など）があったら一度だけ知らせる
  // （作者の判断 2026-11-01。台帳ごと止めず、その欄だけ読まずに持ち回る）
  context.subscriptions.push(onPostingUnknownValues(notifyPostingUnknownValuesOnce));

  /*
    **本文の .md 化は作品を受け取らない入口からも呼ばれる**（原稿エディター・ルビ）。
    名前を変えたあと投稿状態などの台帳を付け替えるのに作品が要るので、ファイルから
    作品を引く口をここで差し込む（設計書6.68.2。0.125.4）
  */
  setEpisodeRenameWorkLookup((filePath) => findWorkForPath(registry, filePath));
  context.subscriptions.push({ dispose: () => setEpisodeRenameWorkLookup(undefined) });

  /*
    **製品の外で変えた話の名前も、パスで話を指す台帳へ追わせる**（設計書6.68.2。作者の決定
    2026-11-04）。エクスプローラーの改名は訊かずに付け替え、OS・git pull の改名は次に
    作品を開いたときに訊く（`renameDriftChecker`。合図は下の2か所）
  */
  context.subscriptions.push(
    // 走査が読めなかったフォルダーを知らせる（設計書5.4.1）
    registerUnreadableFolderNotice(),
    registerExplorerRenameFollow((filePath) => findWorkForPath(registry, filePath))
  );
  const renameDriftChecker = new RenameDriftChecker({
    memento: verifiedState(context.globalState),
  });
  const checkRenameDriftOfActive = (): void => {
    const uri = activeManuscriptUri();
    if (!uri) return;
    void renameDriftChecker.checkOnEpisodeOpened(fromUri(uri), (filePath) =>
      findWorkForPath(registry, filePath)
    );
  };
  context.subscriptions.push(
    // 素のエディターで話を開いたとき
    vscode.window.onDidChangeActiveTextEditor(() => checkRenameDriftOfActive()),
    // 原稿エディター（WebView）は TextEditor を持たないので、タブの切り替えで見る
    vscode.window.tabGroups.onDidChangeTabs(() => checkRenameDriftOfActive()),
    // 登録簿を読み込む前に開いた話は作品を引けない。登録簿が変わったらその話をもう一度見る
    registry.onDidChange(() => {
      void renameDriftChecker.retryPendingOpen();
      checkRenameDriftOfActive();
    })
  );
  /*
    **起動のときに前面にある話も「開いた」に数える。** 話を開いたことでこの拡張機能が起きた場合、
    開いた合図（タブの切り替え）は起きる前に過ぎていて、二度と来ない。作者が「次に作品を開いた
    とき」と決めた時機をここで取りこぼさないため（2026-11-04 画面テストで見つかった）。
    起動の直後はまだ打ち始めていないので、書いている最中に割り込むことにはならない
  */
  checkRenameDriftOfActive();

  /*
    順位のお祝い（作者の指示 2026-11-02）。順位は手の記録・ヘルパーの取り込み・なろう殿堂入り
    APIのどの道からでも台帳の保存を通るので、ここ1か所で「入った・上がった」を見て知らせる。
    保存の流れは待たせない（知らせとお祝いは後から）
  */
  context.subscriptions.push(
    onPostingSaved((work, ledger) => {
      void notifyRankEvents(verifiedState(context.globalState), work, ledger)
        .then(() => offerRankCelebrationIfOpen(work))
        .catch((error: unknown) => logRankCelebrationFailure(work, error));
    })
  );

  /**
   * 作品一覧のビュー。**走査中の件数を見出しの右へ出す**ために持つ。
   *
   * 作られるのはもっと下（コマンドの登録のあと）なので、それまでは
   * `undefined`。**走査が始まるのはビューが作られたあと**なので、
   * 数が出ないまま終わることはない。
   */
  let worksView: vscode.TreeView<TreeNode> | undefined;

  /**
   * 作品一覧を走査しているあいだ、案内文を差し替える印（設計書6.1.2）。
   *
   * **「まだ作品が登録されていません」は、走査中にも出てしまう。**
   * `getChildren` が返るまでツリーは空で、VS Code は空のツリーに
   * `viewsWelcome` を出すためである。16作品のノートPCでは34秒のあいだ
   * それが出ていた（2026-09-21の計測）。登録ボタンが4つ並ぶので、
   * **作者から見ると作品が消えたのと区別がつかない。**
   *
   * **件数は案内文へは入れられない**（`viewsWelcome` の文言は
   * `package.json` に固定で、差し込みの仕組みが無い）。そこで
   * ビューの見出しの右（`description`）に出す。
   */
  const setWorksLoading = (loading: boolean, count: number): void => {
    void vscode.commands.executeCommand(
      "setContext",
      "novelai.worksLoading",
      loading
    );
    if (worksView) {
      worksView.description = loading ? `${count}作品を読み込み中` : undefined;
    }
  };

  /*
    **印は、起動のいちばん手前で立てる**（設計書6.1.2）。登録簿は
    globalState を読むだけなので、`list()` はここで既に使える——
    作品ごとの整備（`maintainWorks()`）を待つ必要は無い。以前はその
    整備のあとに立てており、**ノートPCでは20秒のあいだ「まだ作品が
    登録されていません」が出ていた**（2026-09-21の計測）。

    **0件なら立てない**——そのときは従来の案内がそのまま正しい。
  */
  setWorksLoading(registry.list().length > 0, registry.list().length);

  // GitHub同期の見張り。自動で走るのはfetch（取得のみ）だけで、
  // 取り込み・送信は作者がボタンを押したときにしか実行しない（設計書5.5.1）。
  // ブラウザ版（gitコマンドを起動できない）では、何もしない代役を使う（設計書5.8.5）
  //
  // **作品フォルダーの見張りは、フォルダーごとに1本へ束ねる**（残課題 C2、
  // 0.84.4。`features/folderWatchHub.ts`）。同期・本文・設定資料・単話プロットの
  // 見張りが同じ1本を分け合う。開いているフォルダーの外に再帰の見張りを
  // 張るたびに VS Code 本体がログへ警告を出すので、本数を作品数まで減らす。
  // **各機能へ必ずこの1つを渡す**（渡し忘れると、その機能だけ自前で張り、
  // 本数が元に戻る）
  const folderWatchHub = sharedFolderWatchHub();
  context.subscriptions.push(folderWatchHub);
  /** 送り先が Google ドライブの作品か（git でそろえない。設計書5.10.9） */
  const isDriveDestinationWork = (work: WorkEntry): boolean =>
    destinationOf(verifiedState(context.globalState), work.id) === "googleDrive";
  /** Google ドライブの作品なら、git の操作を断る理由を出して true */
  const refuseGitForDriveWork = (work: WorkEntry): boolean => {
    if (!isDriveDestinationWork(work)) return false;
    void vscode.window.showInformationMessage(driveWorkGitRefusal(work.title));
    return true;
  };
  const gitSync: GitSyncMonitorLike = canRunProcesses()
    ? new (await import("./features/gitSync.js")).GitSyncMonitor(registry, {
        folderWatchHub,
        // Google ドライブの作品は、見張りも取り込み・受け取り・送信をしない（設計書5.10.9）
        isGitDisabled: isDriveDestinationWork,
      })
    : new NullGitSyncMonitor();
  context.subscriptions.push(gitSync);
  /** 作品の送り先（GitHub ⇔ Google ドライブ）が替わった。globalState は知らせを出さない */
  const syncDestinationChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(syncDestinationChanged);

  /**
   * 作品を選ぶ場面へ出す、同期の状態（設計書5.5.1）。
   *
   * **どの作品を送ればよいのかが、選んだ後にしか分からなかった。**
   * 「GitHubへ送る」は作品を選ばせてから状態を見に行き、送るものが
   * 無ければ「送信するものはありません」と告げて終わる。作者から見ると
   * 選び直すしかなく、正解は総当たりでしか見つからない。
   * 作品一覧の印と同じ情報を、選ぶ場面にも出す。
   *
   * **数え直さない。** `statusFor` は見張りが持っている控えを読むだけなので、
   * 選択肢を出すたびに呼んでもgitは動かない。値は前回の取得時点のものだが、
   * 押した後の取得し直しはこれまでどおり行う（最終的な判断はそちら）。
   *
   * `tracked` 以外（gitを使っていない・リモートが無い等）は数が無いので、
   * 呼び出し側で補足を諦める。**印が出ないだけで実害はない**
   */
  const trackedSyncStatus = (workId: string) => {
    const status = gitSync.statusFor(workId);
    return status?.kind === "tracked" ? status : undefined;
  };

  /**
   * 作品フォルダーの整備を起こす（設計書6.107）。**1回しか起こさない。**
   *
   * **起こす場所は「作品一覧の初回描画のあと」**（0.74.9）。0.74.5 で
   * `activate` の末尾へ移したが、整備の `await` と作品一覧の走査は
   * **同じスレッドで取り合う**。0.74.7 で読み口を Node の `fs` へ替えても
   * 一覧は25.1秒のままで、整備のほうは「4番目 8.8秒、6番目 2.1秒」と
   * バラバラの位置で詰まった——走査が CPU を握っているあいだ、整備の
   * `await` が再開できずにいた形である。**一覧が出てから始めれば、
   * 取り合いそのものが起きない。**
   *
   * 印（「整備 開始」「整備」）はそのまま。**位置が後ろへ動くだけ**で、
   * 知らせ（無い作品・除外設定・未登録作品）も今までどおり出す。
   *
   * @param startNote 印へ添える一言。合図を待ちきって起こしたときだけ入る
   *   （`core/maintenanceTrigger.ts`）。下の「整備」の印に添える `note`
   *   （内訳）とは**別物**なので、名前を分けてある
   */
  let workMaintenanceStarted = false;
  const startWorkMaintenance = (startNote?: string): void => {
    /*
      **「一度だけ」を2か所で守る。** いつ起こすかの判断は
      `core/maintenanceTrigger.ts`（試験で守る）が持つが、起こす側にも
      印を残す。整備が2回走ると `.gitignore` の書き込みと知らせが
      二重になるので、ここは最後の砦である。
    */
    if (workMaintenanceStarted) return;
    workMaintenanceStarted = true;
    /*
      **AIの口の確かめも、整備と同じ合図で裏で起こす**（設計書5.9.3）。合図は
      作品一覧の初回描画で、来なければ上限（60秒）で起きる（`maintenanceTrigger`）。
      サイドバーを開かない起動でも確かめ直しが抜け落ちない。`void` で投げっぱなしにし、
      起動の道では待たない。同じ版なら中で何もせず戻る
    */
    void lmGate.recheckInBackground();
    startupTiming.mark("整備 開始", startNote);
    const maintainStartedAt = performance.now();
    void registry
      .maintainWorks((works) => {
        /*
          **書庫にあるのに登録されていない作品を、1行だけ知らせる**（設計書6.97・5.7.8）。
          知らせるのは `features` の仕事なので、`core` の登録簿へは口だけを渡す。
          動的に読むのは、起動の道に載せないため（押されたときに要るものである）。
        */
        void (async () => {
          try {
            const { noticeUnregisteredWorksSafely } = await import(
              "./features/collectUnregisteredWorks.js"
            );
            noticeUnregisteredWorksSafely(context, works);
          } catch (error) {
            logFailure("書庫の未登録作品の確認", {
              詳細: error instanceof Error ? error.message : String(error),
            });
          }
        })();
      })
      .then((report) => {
        const note = describeMaintainReport(report);
        startupTiming.mark("整備", note);
        /*
          **もう1行、単独でも書く**（設計書6.107）。整備は一覧の描画より
          後に終わることがあり、そのときは起動の1行（`report()`）が
          先に書き出されていて「整備」の印が載らない。**1行目の
          「整備 開始」に、この行の時間を足せば**、整備がいつ終わったかが
          分かる。
        */
        useLogFile(undefined);
        const order = describeMaintainOrder(report);
        logStep(
          `整備の所要時間：${formatStartupMillis(
            performance.now() - maintainStartedAt
          )}ms（作品 ${report.count}／${note}）` + (order ? ` ${order}` : "")
        );
      })
      .catch((error) => {
        // 整備で落ちても、起動も一覧も止めない
        logFailure("作品フォルダーの整備", {
          詳細: error instanceof Error ? error.message : String(error),
        });
      });
  };

  /*
    **合図が来ないときの保険**（設計書6.107。0.74.9）。

    VS Code が作品一覧の `getChildren` を呼ぶのは**ビューが見えたとき**
    なので、作者がサイドバーを一度も開かない起動では合図が来ない。
    そのままでは `.gitignore` の移行も「作品フォルダーが見つかりません」の
    知らせも、そのセッションでは出ない。**順番の問題ではなく抜け落ちである。**

    判断（一度だけ・上限で起こす）は `core/maintenanceTrigger.ts` にある
    ——`activate` は単体で動かせないので、試験で守れる形へ出してある。
  */
  const maintenanceTrigger = createMaintenanceTrigger((startNote) =>
    startWorkMaintenance(startNote)
  );
  context.subscriptions.push({
    dispose: () => maintenanceTrigger.dispose(),
  });

  /*
    **起動の数字を書き出す仕掛け**（設計書6.107）。

    出すのは「作品一覧の初回描画」と「開いたときの点検」の**遅いほう**が
    来た時点で1回だけ。どちらか片方で出すと、実際に作者が待たされている
    ほうが数字に入らない。

    **知らせは出さない。** 作者を止めずに、あとから読めればよい。
  */
  /*
    **VS Code のAIの口（`vscode.lm`）が働くか**（設計書5.9）。起動では globalState を
    同期で読んで印を立てるだけで、**待たない**（作者の前提、2026-10-31「起動を遅く
    しない」）。確かめは整備と同じ起こし役（`startWorkMaintenance`。作品一覧の
    初回描画か60秒の上限）で裏で起こし、同じ版のあいだは確かめない・一度隠したら戻さない。
  */
  const lmGate = new LmAvailabilityGate({
    version: String(
      (context.extension.packageJSON as { version?: unknown }).version ?? ""
    ),
    read: () => context.globalState.get(LM_AVAILABILITY_KEY),
    // 書いたら読み返す口を通す（設計書5.7.8。別の鍵の送り返しで消えると、
    // 次の起動で隠したはずのものが一瞬出てしまう）
    write: (record) => {
      // 残せなくても表示は続ける（呼び手は待たないので、投げると誰も受けない）
      void verifiedState(context.globalState)
        .update(LM_AVAILABILITY_KEY, record)
        .catch((error: unknown) =>
          logLine(
            "VS Code のAIの口の確かめの結果を覚えられませんでした：" +
              (error instanceof Error ? error.message : String(error))
          )
        );
    },
    publish: (show) => {
      void vscode.commands.executeCommand(
        "setContext",
        LM_AVAILABLE_CONTEXT,
        show
      );
    },
    probe: probeVsCodeLm,
  });
  lmGate.start();

  let startupTimingWritten = false;
  let firstRenderDone = false;
  // ブラウザ版では点検を走らせない（gitの子プロセスが起こせない）ので、
  // 最初から「待つものは無い」扱いにする
  let handoffPending = canRunProcesses();
  let handoffTimer: ReturnType<typeof setTimeout> | undefined;

  const writeStartupTiming = (): void => {
    if (startupTimingWritten) return;
    startupTimingWritten = true;
    if (handoffTimer !== undefined) clearTimeout(handoffTimer);
    /*
      **保管庫側のログへ書く**（`useLogFile(undefined)`）。起動は作品が
      決まらない処理なので、直前に触っていた作品のログへ紛れさせない。
      `logStep` は出力チャンネルにも同じ行を出す。
    */
    useLogFile(undefined);
    /*
      **読み口も添える**（設計書6.107。0.74.11）。「Node 側へ行っている
      はず」を数字にするためで、ここが `vscode` なら走査の読みが遅いのは
      当たり前になる。まだ決まっていなければ書かない（嘘を書かない）。
    */
    const reader = startupReaderKind ? `／読み口 ${startupReaderKind}` : "";
    logStep(
      `${startupTiming.report()}（作品 ${registry.list().length}${reader}）`
    );
  };

  const noteStartupHandoffDone = (label: string): void => {
    startupTiming.mark(label);
    handoffPending = false;
    if (firstRenderDone) writeStartupTiming();
  };

  const noteFirstWorkListRender = (summary: ScanTiming): void => {
    try {
      /*
        **ここで見張りを止める**（設計書6.107。0.74.11）。走査が走って
        いたあいだのイベントループの遅れが、この時点までの合計として出る。
        起動のプロファイルも同じ区間なので、一緒に締める。
      */
      const lag = loopLagMeter.stop();
      void startupProfile?.stop();
      startupTiming.mark(
        "作品一覧の初回描画",
        describeScanSummary(summary, lag)
      );
      firstRenderDone = true;
      if (!handoffPending) {
        writeStartupTiming();
        return;
      }
      /*
        **点検の終わりを待ちきらない。** 回線が遅いと `runStartupHandoff`
        は何十秒もかかることがあり、そのあいだ「一覧が出るまで何秒か」が
        どこにも残らない。10秒で見切って「点検 未了」と書いて出す。
      */
      handoffTimer = setTimeout(() => {
        startupTiming.mark("点検 未了");
        writeStartupTiming();
      }, STARTUP_HANDOFF_WAIT_MS);
      context.subscriptions.push({
        dispose: () => {
          if (handoffTimer !== undefined) clearTimeout(handoffTimer);
        },
      });
    } catch (error) {
      // 計測で作品一覧を壊さない。数字が1行残らないだけに留める
      logFailure("起動の所要時間の記録", {
        詳細: error instanceof Error ? error.message : String(error),
      });
    } finally {
      /*
        **一覧が出てから、作品フォルダーの整備を始める**（設計書6.107）。

        `finally` に置くのは、**計測が落ちても整備は起こすため**。
        上の `try` には早い `return` があるので、その道でも通る。
        上限の見張りが先に起こしていれば、ここは何もしない。
      */
      maintenanceTrigger.signal();
    }
  };

  const treeProvider = new WorkTreeProvider(
    registry,
    (workId) => describeSyncBadge(gitSync.statusFor(workId)),
    (workId) => describeSyncTooltip(gitSync.statusFor(workId)),
    noteFirstWorkListRender,
    setWorksLoading,
    {
      /*
        **前回の一覧の控え**（設計書6.107）。開いた瞬間に前回の値で行を出し、
        走査が終われば差し替える。置き場は登録簿と同じ globalState
        （作品フォルダーには書かない。この端末で早く出すためだけの控え）。
      */
      snapshot: context.globalState,
      /*
        **控えで描いた時刻は、走査で描いた時刻と別の印にする。**
        「作品一覧の初回描画」はこれまでどおり走査が終わった時刻で、
        整備もそちらの合図で起きる（控えで描いただけでは起こさない——
        走査と取り合うため）。
      */
      onSnapshotRender: (shown, total) => {
        try {
          startupTiming.mark(
            "作品一覧の控え描画",
            shown === total ? `控え ${shown}` : `控え ${shown}／作品 ${total}`
          );
        } catch (error) {
          logFailure("起動の所要時間の記録", {
            詳細: error instanceof Error ? error.message : String(error),
          });
        }
      },
    },
    // 書庫の見出しの置き場ぜんぶの札と最後に記録した日（設計書6.97.7）。控えを読むだけ
    (workId) => gitSync.statusFor(workId),
    // 開いたときの点検のあいだ、まだ状態の無い書庫の見出しに「確かめています」を出す
    () => gitSync.isChecking?.() ?? false
  );
  // 同期状態が変わっても本文は変わらないので、再走査はせず描き直すだけにする
  // **印が変わったときだけ**描き直す（0.102.8）。見た目の同じ描き直しでも、
  // そのあいだ右クリックの命令に行が渡らなくなる（`redrawIfChanged` の説明）
  gitSync.onDidChange(() => treeProvider.redrawIfChanged());
  // 確かめ中の札の上げ下げでは、書庫の見出しだけを引き直す（`onDidChange` とは分けた理由は
  // `GitSyncMonitor.onDidChangeChecking`）
  gitSync.onDidChangeChecking?.(() => treeProvider.redrawIfChanged());
  const aiRegistry = new AIRegistry(context);
  /*
    Strata の港が変わったときに今の口を探す、起動の記録の読み手（設計書6.123。2026-12-18）。
    **`AIRegistry` の中では繋がない。** 単体テスト・統合テストも `AIRegistry` を作るので、
    そこで繋ぐと試験が作者の本物の記録を読み、作者の PC の口へ訊きに行く（繋がなければ探さない）。
    読み手は Node の道で、ブラウザ版では読まずに「見つからない」を返す
  */
  bindStrataLogSource(desktopStrataLogSource);
  // 口が働かないと分かったら、AIの選択肢から外す（設計書5.9。戻すのは門番が決める）
  aiRegistry.setProviderHidden("vscode-lm", !lmGate.visible);
  context.subscriptions.push(
    lmGate.onDidChange((show) =>
      aiRegistry.setProviderHidden("vscode-lm", !show)
    )
  );
  // 測っていないモデルに切り替えたら、AIチューニングを一言勧める（設計書6.49.8）。
  // 選ぶ道（AI設定・機能別割当・大きいモデルの案内）はどれも選択の変更の
  // 合図を鳴らすので、見張るのはその1か所
  context.subscriptions.push(registerTuningNudge(context, aiRegistry));

  // 端末ID。「どの環境で書いたか」を区別するのに使う（設計書5.5.2）。
  // Gitへは同期しない。全環境が同じIDを名乗ると区別できなくなる
  // **確かめて書く**（消えると次の起動で別の端末IDが作られ、執筆量の記録が分かれる）
  const deviceId = await resolveDeviceId(verifiedState(context.globalState));

  // 執筆量の記録（設計書6.3）。走査は作品一覧の結果を借りるので、
  // 保存のたびにファイルを2度読むことはない
  // **話ごとの文字数も渡す**（作者の指示、2026-08-29「記録の持ち方を細かくして」）。
  // どちらも同じ走査結果のキャッシュを引くので、2度読むことにはならない
  const progress = new WritingProgressTracker(deviceId, async (work) => ({
    stats: await treeProvider.getStats(work),
    episodes: await treeProvider.getEpisodes(work),
  }));
  // 話の名前が変わったら、その話の今日の字数も新しい名前へ移し、開いている原稿の表示を出し直す
  setEpisodeRenameStatsFollower(async (work, renames, removedPath) => {
    await progress.followRenames(work, renames, removedPath);
    refreshAllManuscriptCounts();
  });
  context.subscriptions.push({ dispose: () => setEpisodeRenameStatsFollower(undefined) });
  setOpenBookEditor(openEpubEditors);
  context.subscriptions.push({ dispose: () => setOpenBookEditor(undefined) });

  // 目標の達成を祝う（設計書6.3.8）。判定は保存を記録し終えたときだけ。
  // 祝うのは執筆統計（風船・花火）と原稿エディタの字数（✓ と内訳の一言）の2か所
  const celebrations = createCelebrationService({
    globalState: verifiedState(context.globalState),
    works: () => registry.list(),
    deviceId,
    settings: () => ({
      dailyGoal: dailyGoal(),
      monthlyGoal: monthlyGoal(),
      boundaryHour: boundaryHour(),
    }),
  });
  connectCelebrations(celebrations);

  // 競合の見比べに使う読み取り専用の本文置き場。
  // 競合はgit操作でしか起きないので、ブラウザでは作らない（設計書5.8.5）
  let conflictProvider: ConflictContentProviderType | undefined;
  if (canRunProcesses()) {
    const resolveConflicts = await import("./features/resolveConflicts.js");
    conflictProvider = new resolveConflicts.ConflictContentProvider();
    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(
        resolveConflicts.CONFLICT_SCHEME,
        conflictProvider
      ),
      { dispose: () => conflictProvider?.clear() }
    );
  }

  // 本文中の用語を種類ごとに色分けし、ホバーで設定を出す
  const highlighter = new TermHighlighter(registry);
  context.subscriptions.push(highlighter);
  void highlighter.refresh();

  // 別のプラグインのAIやCLIが設定JSONを直接書くことがある。
  // エディターの保存イベントは起きないので、ファイルを直接監視する
  const selfWrites = new SelfWriteTracker();
  // 拡張機能の書き込みは、書き込み口の1か所で印を付ける。
  // これが無いと、自分が保存するたび「外部で変更されました」と出る
  // **受け口は1つだけ**なので、Rittoku IME の辞書の書き直し（設計書6.13.7）も
  // ここへ足す（別に setWriteObserver を呼ぶと、上の印付けが外れる）。
  // 設定資料の書き込み（パネル・抽出・承認待ちの反映）はみなこの口を通る
  setWriteObserver((filePath) => {
    selfWrites.markWriting(filePath);
    imeLink?.noteFileWritten(filePath);
  });
  context.subscriptions.push({ dispose: () => setWriteObserver(undefined) });

  // 競合の見比べは、同期の中からも呼ばれる（設計書5.5.18）。
  // **登録した置き場は1つ**なので、経路を問わず同じものを使う
  if (conflictProvider) {
    const resolveConflicts = await import("./features/resolveConflicts.js");
    resolveConflicts.useConflictProvider(conflictProvider);
    context.subscriptions.push({
      dispose: () => resolveConflicts.useConflictProvider(undefined),
    });
  }

  /**
   * IMEの読みを引き当てるための名前の写しを捨てる（設計書6.42.2）。
   * 写しは短い間しか持たないが、資料が変わったと分かったときは待たずに捨てる。
   * **まだ一度も読み込んでいなければ、読み込まない**（写しも無いので捨てる物が無い）
   */
  let imeReadingsLoaded = false;
  const forgetImeNames = (workId: string): void => {
    if (!imeReadingsLoaded) return;
    void import("./features/imeReadings.js").then((module) =>
      module.invalidateImeNameCache(workId)
    );
  };

  /**
   * 変換1回ぶん（打った読みと確定した字）を、名前の読みの控えと読みの辞書への提案へ渡す（設計書6.42.2）。
   * 原稿エディターの推し量り（composition）の道と、Rittoku IME の確定の知らせ（パイプ）の道が
   * **同じここを通る**——記録の行と、開いている設定資料パネルの読み直しを片方だけに
   * 書くと、もう片方の道で読みを埋めたあとの保存が「外で書き換えられた」で止まる
   */
  const recordImeTyping = async (
    filePath: string,
    kana: string,
    committed: string,
    previous?: { kana: string; committed: string },
    before?: string
  ): Promise<void> => {
    const work = workOfPath(registry, filePath);
    if (!work) return;
    try {
      const { recordImeComposition } = await import("./features/imeReadings.js");
      imeReadingsLoaded = true;
      const result = await recordImeComposition(work, kana, committed, previous, {
        episodePath: filePath,
        before,
      });
      if (
        result.captures.length === 0 &&
        result.words.length === 0 &&
        result.problems.length === 0
      ) {
        return;
      }
      useLogFile(work.folderPath);
      // 名前以外の語は読みの辞書への提案（設計書6.42.2）。新しく出たときだけ1行
      for (const word of result.words) {
        logLine(
          `IMEの読み：「${word.word}」を「${word.reading}」と打ちました（読みの辞書への提案）`
        );
      }
      for (const capture of result.captures) {
        // 別名の読みを埋めたものは別名で、名前の読みを埋めたものは名前で、拾った字と対応させる
        const filled = result.filled.filter(
          (item) => (item.alias ?? item.name.trim()) === capture.surface
        );
        logLine(
          `IMEの読み：「${capture.surface}」を「${capture.reading}」と打ちました` +
            (previous && !committed.includes(capture.surface)
              ? `（「${previous.committed}」と「${committed}」を続けて確定）`
              : "") +
            (filled.length > 0
              ? `。設定資料の読みが空だったので埋めました（${filled
                  // 別名の読みを埋めたときは、どの別名かも残す
                  .map((item) =>
                    item.alias ? `${item.name}の別名「${item.alias}」` : item.name
                  )
                  .join("、")}）`
              : "")
        );
      }
      for (const problem of result.problems) logLine(`IMEの読み：${problem}`);
      const panel = findOpenSettingsPanel(work.id);
      if (result.filled.length > 0 && panel) {
        // 開いている設定資料パネルを読み直す。読み直さないと、パネルが持つ
        // 読み込んだときの控えが古いまま残り、次の保存が「外で書き換えられた」で止まる。
        // 読み直しは詳細を描き直さないので、開いている項目の読みの欄へも映す
        await panel.refreshFromDisk();
        for (const item of result.filled) {
          panel.notifyReadingFilled(item.kind, item.id, item.reading, item.alias);
        }
      }
    } catch (error) {
      useLogFile(work.folderPath);
      logLine(
        `IMEの読み：控えへ足せませんでした（${
          error instanceof Error ? error.message : String(error)
        }）`
      );
    }
  };

  /**
   * 画面の推し量りとRittoku IME の確定の知らせを突き合わせてから照合へ渡す（設計書6.42.2）。
   * 同じ話・同じ字が預かる間（`IME_TYPING_HOLD_MS`）に両方から来たら、パイプの方を1回だけ使う
   */
  const imeTypingMerge = new ImeTypingMerge();
  const passImeTyping = (items: readonly ImeTypingItem[]): void => {
    for (const item of items) {
      void recordImeTyping(item.filePath, item.kana, item.committed, item.previous, item.before);
    }
  };
  const offerImeTyping = (item: ImeTypingItem): void => {
    const result = imeTypingMerge.offer(item, Date.now());
    passImeTyping(result.emit);
    if (result.flushAfterMs !== undefined) {
      setTimeout(() => passImeTyping(imeTypingMerge.flush(Date.now())), result.flushAfterMs);
    }
  };

  /**
   * 人物の声で読む文の計画（設計書6.42.3・6.42.4）。**原稿エディターの［▶ 読む］と同じ重ね方**
   * ——記法・読みの辞書・設定資料の名前の読み・台詞の境目で切る——にする。
   * 書き出しの入口（列と右クリック）はどちらもここを通す。違う作り方にすると、
   * 画面で聞いた読みと書き出した音の読みがずれる
   */
  const voiceSentencesFor = async (
    work: WorkEntry,
    filePath: string,
    text: string,
    /** 先に求めた読みの範囲（無ければここで求める） */
    readings?: readonly ReadingSpan[]
  ): Promise<ReadingSentence[]> =>
    buildReadingPlan(text, notationModeFor(filePath), readings ?? (await voiceReadingsFor(work, filePath, text)), {
      splitDialogue: true,
      // 作品のメモの印（設計書6.40.8）。メモの行は声にしない
      memoMarkers: await readMemoMarkers(work),
    });

  /**
   * 人物の声で読むときに、声へ渡す写しで差し替える読みの範囲（読みの辞書が先、設定資料の名前の読みが後）。
   * 書き出しの計画と、読み間違いの見込み（設計書6.42.5）が同じものを使う——違うと、送らない文を調べる
   */
  const voiceReadingsFor = async (
    work: WorkEntry,
    filePath: string,
    text: string
  ): Promise<ReadingSpan[]> => {
    const { readingDictionarySummary } = await import("./features/readingDictionary.js");
    const dictionary = await readingDictionarySummary({ work, episodePath: filePath, text });
    // 名前の読みが取れなくても止めない（朗読と同じ扱い。記録だけ残す）
    let names: Awaited<ReturnType<typeof import("./features/imeReadings.js")["imeNameReadingSpans"]>>["spans"] = [];
    try {
      const { imeNameReadingSpans } = await import("./features/imeReadings.js");
      imeReadingsLoaded = true;
      const result = await imeNameReadingSpans(work, text);
      if (result.problem) {
        useLogFile(work.folderPath);
        logLine(`音声に書き出す：IMEの読みの控えを使えませんでした（${result.problem}）`);
      }
      names = result.spans;
    } catch (error) {
      useLogFile(work.folderPath);
      logLine(
        `音声に書き出す：設定資料の名前の読みを使えませんでした（${error instanceof Error ? error.message : String(error)}）`
      );
    }
    return mergeReadingSpans(dictionary.spans, names);
  };

  /**
   * 人物の声で音声に書き出す（設計書6.42.4）。**ほかの道から呼ばれても理由を出す**
   * （ブラウザ版・編集者モードでは画面にも右クリックにも出していない。実装ルール7）
   */
  const runVoiceExport = async (
    filePath: string,
    text?: string,
    /** 原稿エディターの［声］で選んだエンジン。右クリックからは無い（端末に覚えた選択で決める） */
    chosenEngine?: VoiceEngineId
  ): Promise<void> => {
    if (!canRunProcesses()) {
      void vscode.window.showInformationMessage(VOICE_EXPORT_BROWSER_REASON);
      return;
    }
    if (isEditorMode()) {
      void vscode.window.showInformationMessage(VOICE_EXPORT_EDITOR_REASON);
      return;
    }
    const work = workOfPath(registry, filePath);
    if (!work) {
      void vscode.window.showInformationMessage("音声への書き出しは、作品に登録した原稿で使えます。");
      return;
    }
    let body = text;
    if (body === undefined) {
      // 右クリックから：開いていて未保存なら画面の本文、そうでなければファイル（読むだけ）
      try {
        const open = hasUnsavedChanges(filePath) ? getOpenDocumentText(filePath) : undefined;
        const read = open === undefined ? await readTextFile(filePath) : undefined;
        if (read?.hasConflictMarkers) {
          void vscode.window.showWarningMessage(
            "この話には Git の競合の印（<<<<<<<）が残っているため、音声に書き出しませんでした。競合を解消してから、もう一度お試しください。"
          );
          return;
        }
        body = (open ?? read?.text ?? "").replace(/\r\n?/g, "\n");
      } catch (error) {
        void vscode.window.showWarningMessage(
          `話のファイルを読み込めませんでした（${error instanceof Error ? error.message : String(error)}）。`
        );
        return;
      }
    }
    try {
      const readings = await voiceReadingsFor(work, filePath, body);
      const sentences = await voiceSentencesFor(work, filePath, body, readings);
      const [{ exportVoiceAudio }, { voiceReadingService }] = await Promise.all([
        loadVoiceExport(),
        loadVoiceReading(),
      ]);
      /*
        右クリックから来たら、端末に覚えた［声］の選択で決める。OSの声を選んでいたら、
        古い接続先の設定が指している側（前の版と同じエンジン）で書き出す
      */
      const remembered = readAloudEngineChoiceOf(context.globalState.get<unknown>(READ_ALOUD_ENGINE_KEY));
      const engine =
        chosenEngine ?? (remembered === "os" ? legacyVoiceEngine(readEngineUrlSettings()) : remembered);
      const service = voiceReadingService();
      const text = body;
      await exportVoiceAudio(
        {
          work,
          episodePath: filePath,
          text,
          sentences,
          engine,
          /*
            確認の窓の手前で、その話の読み間違いの見込みを1回だけ調べる（設計書6.42.5。作者の決定 2026-11-14 夜）。
            件数だけを窓に添え、**書き出しは止めない**。外のホストの確認の窓はここでは出さない（窓の順が変わる）
          */
          beforeConfirm: async () => {
            const outcome = await checkMisreadsFor(work, filePath, text, readings, engine, false);
            if (outcome.kind !== "checked") {
              logLine(`音声に書き出す：読み間違いの見込みは調べませんでした（${outcome.reason}）`);
              return undefined;
            }
            if (outcome.shown === 0) return undefined;
            void refreshSceneMemoFindings(work.id);
            return `読み間違いの見込み ${outcome.shown}件（校正・メモパネル）`;
          },
        },
        service,
        { mp3Encoder: mp3EncoderLoader(context.extensionPath) }
      );
    } catch (error) {
      // 読みの辞書が壊れているなど。**直さずに止めて理由を出す**（実装ルール2）
      useLogFile(work.folderPath);
      logLine(`音声に書き出す：止まりました（${error instanceof Error ? error.message : String(error)}）`);
      void vscode.window.showWarningMessage(
        `音声に書き出せませんでした（${error instanceof Error ? error.message : String(error)}）。`
      );
    }
  };

  /**
   * その話の読み間違いの見込みを調べる（設計書6.42.5）。命令と［音声に書き出す］の手前が同じ道を通す。
   * `askRemote` は外のホストへ本文を送る前の確認の窓を出してよいか（命令だけ true）
   */
  const checkMisreadsFor = async (
    work: WorkEntry,
    filePath: string,
    text: string,
    readings: readonly ReadingSpan[],
    engine: VoiceEngineId,
    askRemote: boolean,
    signal?: AbortSignal
  ) => {
    const [{ checkReadingMisreads }, { voiceReadingService }, { settingsNameReadings }] = await Promise.all([
      import("./features/readingMisread.js"),
      loadVoiceReading(),
      import("./features/imeReadings.js"),
    ]);
    return checkReadingMisreads(
      { work, episodePath: filePath, text, readings, engine },
      voiceReadingService(),
      {
        episodes: () => treeProvider.getEpisodes(work),
        names: () => settingsNameReadings(work),
        askRemote,
        ...(signal ? { signal } : {}),
      }
    );
  };

  /**
   * 命令「読み間違い確認」（設計書6.42.5）。開いている話、または作品一覧の話の右クリックから。
   * **ほかの道から呼ばれても理由を出す**（ブラウザ版・編集者モードでは画面にも右クリックにも出していない。実装ルール7）
   */
  const runMisreadCheck = async (filePath: string | undefined): Promise<void> => {
    if (!canRunProcesses()) {
      void vscode.window.showInformationMessage(MISREAD_CHECK_BROWSER_REASON);
      return;
    }
    if (isEditorMode()) {
      void vscode.window.showInformationMessage(MISREAD_CHECK_EDITOR_REASON);
      return;
    }
    if (!filePath) {
      void vscode.window.showInformationMessage(
        keysForHost("読み間違いを調べる話を原稿エディターで開くか、作品一覧の話を右クリックして「読み間違い確認」を選んでください。")
      );
      return;
    }
    const work = workOfPath(registry, filePath);
    if (!work) {
      void vscode.window.showInformationMessage("読み間違い確認は、作品に登録した原稿で使えます。");
      return;
    }
    let text: string;
    try {
      const open = hasUnsavedChanges(filePath) ? getOpenDocumentText(filePath) : undefined;
      const read = open === undefined ? await readTextFile(filePath) : undefined;
      if (read?.hasConflictMarkers) {
        void vscode.window.showWarningMessage(
          "この話には Git の競合の印（<<<<<<<）が残っているため、読み間違いを調べませんでした。競合を解消してから、もう一度お試しください。"
        );
        return;
      }
      text = (open ?? read?.text ?? "").replace(/\r\n?/g, "\n");
    } catch (error) {
      void vscode.window.showWarningMessage(
        `話のファイルを読み込めませんでした（${error instanceof Error ? error.message : String(error)}）。`
      );
      return;
    }
    // ［声］で選んだエンジン（書き出しの右クリックと同じ決め方。OSの声なら、古い接続先の設定が指す側）
    const remembered = readAloudEngineChoiceOf(context.globalState.get<unknown>(READ_ALOUD_ENGINE_KEY));
    const engine = remembered === "os" ? legacyVoiceEngine(readEngineUrlSettings()) : remembered;
    try {
      const readings = await voiceReadingsFor(work, filePath, text);
      const outcome = await withCancellableProgress("読み間違いを調べています", async (_progress, token) => {
        const controller = new AbortController();
        token.onCancellationRequested(() => controller.abort());
        return checkMisreadsFor(work, filePath, text, readings, engine, true, controller.signal);
      });
      if (outcome.kind === "stopped") {
        void vscode.window.showWarningMessage(outcome.reason);
        return;
      }
      if (outcome.kind === "skipped") {
        void vscode.window.showInformationMessage(outcome.reason);
        return;
      }
      if (outcome.shown === 0) {
        void vscode.window.showInformationMessage(
          outcome.found === 0
            ? "読み間違いの見込みは見つかりませんでした。"
            : `読み間違いの見込みは ${outcome.found}件ありましたが、どれも見送るか直してあります。`
        );
        return;
      }
      void vscode.window.showInformationMessage(
        `読み間違いの見込みが ${outcome.shown}件あります。校正・メモパネルに並べました。`
      );
      await showSceneMemos(work, filePath, true);
      await refreshSceneMemoFindings(work.id);
    } catch (error) {
      // 読みの辞書が壊れているなど。**直さずに止めて理由を出す**（実装ルール2）
      useLogFile(work.folderPath);
      logLine(`読み間違いを調べる：止まりました（${error instanceof Error ? error.message : String(error)}）`);
      void vscode.window.showWarningMessage(
        `読み間違いを調べられませんでした（${error instanceof Error ? error.message : String(error)}）。`
      );
    }
  };

  /**
   * 外で変わった資料を、画面へ映し直す（設計書5.4.9）。
   *
   * **読み直しの経路を1本にする。** 以前は知らせの3つのボタンが
   * それぞれ「索引を捨てる」「作品一覧を数え直す」を書いており、
   * **開いたままの設定資料パネルだけが誰からも読み直されていなかった**
   * （実機、2026-09-11）。外から人物を1人足しても消しても、タブは
   * 「登場人物(22)」のまま——「読み込み直すだけ」を押しても変わらず、
   * 窓ごと開き直すまで古い写しを見せ続けていた。
   *
   * 映す先が増えたときに書き忘れる形だったので、ここへ集める。
   * **同期（`gitSync`）の取り込みからも同じものを呼ぶ。**
   */
  const reloadAfterExternalChange = async (work: WorkEntry): Promise<void> => {
    workTypeMayHaveChanged(work.id);
    highlighter.invalidate();
    forgetImeNames(work.id);
    // 同期の取り込みもここを通る。Rittoku IME 向けの辞書を書き直す（設計書6.13.7）
    imeLink?.noteSettingsChanged(work);
    treeProvider.refresh(work.id);
    // 開いたままの原稿が古い中身で残らないようにする。待つので、同期の知らせは止めない
    void followExternalWrites(work.folderPath).catch((error: unknown) => logStep(`開いている原稿の読み直しに失敗しました：${String(error)}`));
    // 開いていなければ何もしない（勝手に画面を開かない）
    await findOpenSettingsPanel(work.id)?.refreshFromDisk();
  };

  // 番号の重なりの修正（設計書5.5.5.1）。読み直しは外の変更と同じ道を通す
  setDuplicateIdRepairHost({
    pendingRenameCharacterId: (workId) =>
      loadPendingRename(verifiedState(context.workspaceState), workId)?.characterId,
    deviceId: async () => deviceId,
    afterRepair: async (work, settled) => {
      // **読み直しより先に、開いている1件の番号を合わせる**（別の人物へ保存させない）
      findOpenSettingsPanel(work.id)?.followRenumbered(settled);
      await reloadAfterExternalChange(work);
      refreshActionBadges();
    },
  });

  const settingsWatcher = new SettingsWatcher(
    registry,
    selfWrites,
    (work, files) => {
      // 外で書き換わった設定資料も、Rittoku IME 向けの辞書へ映す（設計書6.13.7）。
      // 取り込むかの確認とは別——辞書は派生物で、ファイルが正本である
      imeLink?.noteSettingsChanged(work);
      void notifyExternalChange(work, files, {
        // 中身を見て取り込むかを決める。勝手に確定させない
        review: async () => {
          // まだ開いていなければ `openSettingsPanel` が読み込む。
          // **開いていれば reveal するだけ**なので、読み直しはこの後で行う
          const panel = await openSettingsPanel(context, work, aiRegistry);
          await reloadAfterExternalChange(work);
          // 直すか残すかを決めるための確認なので、欄の並ぶ編集の画面で見せる
          await panel.showEditing();
        },
        // **編集部の直しをAIから守る**（設計書5.5）。
        // GitHub経由の編集は拡張機能の画面を通らないので、
        // 印を付けないと次の抽出で上書きされる
        protect: async () => {
          await protectExternalEdits(work);
          await reloadAfterExternalChange(work);
        },
        reload: () => reloadAfterExternalChange(work),
      });
    },
    // 作品フォルダーの1本を分け合う（残課題 C2）
    folderWatchHub
  );
  context.subscriptions.push(settingsWatcher);

  // **取り込みのあいだは見張りを止める**（設計書5.5.18）。
  // gitが書いたファイルも外部変更として拾うため、止めないと
  // 同期のたびに「拡張機能の外で変更されました」が出る
  // （作者の指摘、2026-09-10）
  gitSync.setSettingsPause?.((work) => settingsWatcher.pause(work));
  context.subscriptions.push({
    dispose: () => gitSync.setSettingsPause?.(undefined),
  });

  // ステータスバーの進捗に添える中止ボタン用（コマンドパレットには出さない）
  context.subscriptions.push(registerProgressCancelCommand());

  // 本文で用語をクリックしたら、右側の資料をその項目へ切り替える。
  // 資料を開いていないときは何もしない（勝手に画面が割れると邪魔になる）
  //
  // **打鍵でもカーソルは動く**（作者の報告、2026-09-23「変換時に入力が飛ぶ」）。
  // 資料パネルが1つも無ければ、何も探さずに帰る。開いていても、クリック
  // 以外（打鍵・矢印キー）で動いたときは、打鍵が止まってから1回だけ追従させる
  // ——変換中の1打ごとに資料パネルを描き直させない
  const followTerm = async (
    editor: vscode.TextEditor,
    active: vscode.Position
  ): Promise<void> => {
    if (!hasOpenSettingsPanel()) return;
    const found = await highlighter.termAt(editor.document, active);
    if (!found) return;
    const panel = findOpenSettingsPanel(found.work.id);
    if (!panel) return;
    // **本文から開いたのだから、その話に出る人どうしに絞る**（設計書6.92）
    panel.setChapterContext(chapterOfPath(fromUri(editor.document.uri)));
    await panel.showRecord(found.entry.kind, found.entry.id);
  };
  let pendingFollow:
    | { editor: vscode.TextEditor; active: vscode.Position }
    | undefined;
  const followAfterTyping = new TypingPause(() => {
    const target = pendingFollow;
    pendingFollow = undefined;
    if (target) void followTerm(target.editor, target.active);
  });
  context.subscriptions.push(
    followAfterTyping,
    vscode.window.onDidChangeTextEditorSelection((event) => {
      if (!hasOpenSettingsPanel()) return;
      const active = event.selections[0].active;
      if (event.kind === vscode.TextEditorSelectionChangeKind.Mouse) {
        followAfterTyping.cancel();
        pendingFollow = undefined;
        void followTerm(event.textEditor, active);
        return;
      }
      pendingFollow = { editor: event.textEditor, active };
      // 待ち時間はステータスバーの字数とそろえる（どちらも「打ち終えてから
      // 追いつく」もので、別々の間合いにする理由が無い）
      followAfterTyping.typed(STATUS_BAR_TYPING_PAUSE_MS);
    })
  );

  /**
   * 原稿エディタ（設計書6.25）。
   *
   * **既定のエディタにはしない**（`package.json` の `priority` は `option`）。
   * 「縦書きで開く」か、VS Code の「エディターを再度開く」から選ぶ。
   *
   * **中身は縦書きと横書きで同じものを使う**（6.25.4）。違うのは、
   * 開いたときの向きだけである。
   */
  /**
   * 原稿で話が変わったら、右に見えている単話プロットを追いつかせる（設計書6.36）。
   *
   * **単話プロットが見えていなければ、原稿を読みも走査もしない**
   * （`visibleEpisodePlotOf` はタブの一覧を見るだけ）。カーソルが動くたびに
   * 呼ばれるので、単話プロットを開いていない作者には手間をかけない。
   * 失敗しても書く手は止めない（記録だけ残す）。
   */
  const followEpisodePlotOf = async (
    filePath: string,
    readText: () => string | undefined,
    line: number
  ): Promise<void> => {
    const work = workOfPath(registry, filePath);
    if (!work || !visibleEpisodePlotOf(work)) return;
    try {
      await followManuscriptEpisode(work, async () => {
        const text = readText();
        if (text === undefined) return null;
        return manuscriptEpisodePlotChapter(
          filePath,
          text,
          line,
          await treeProvider.getEpisodes(work)
        );
      });
    } catch (error) {
      useLogFile(work.folderPath);
      logFailure("単話プロットの追従", {
        原稿: filePath,
        内容: error instanceof Error ? error.message : String(error),
      });
    }
  };
  /** 開いている文書の中身（原稿エディタが持っている、保存前のもの） */
  const openDocumentText = (filePath: string): string | undefined => {
    // 比べ方は `isSamePath`（ブラウザ版では開いた文書の場所が符号化された形で来る）
    return vscode.workspace.textDocuments
      .find((document) => path.isSamePath(fromUri(document.uri), filePath))
      ?.getText();
  };
  // 原稿（note）の記事の題を、保存のあとに訊いてファイル名へ反映する（設計書6.69）
  const noteTitleRenamer = new NoteTitleRenamer({
    workOf: (filePath) => workOfPath(registry, filePath),
    episodesOf: (work) => treeProvider.getEpisodes(work),
    state: verifiedState(context.workspaceState),
    refresh: (workId) => treeProvider.refresh(workId),
  });
  // 走っている保存の途中で名前を変えないための見張り（保存の中身には触らない）
  context.subscriptions.push(
    vscode.workspace.onWillSaveTextDocument((event) => noteTitleRenamer.saveStarted(event.document)),
    vscode.workspace.onDidSaveTextDocument((document) => noteTitleRenamer.saveFinished(document)),
    vscode.workspace.onDidCloseTextDocument((document) => noteTitleRenamer.documentClosed(document)),
    // エクスプローラーでの改名（F2 などは、古い名前の面を閉じる所で伝える）
    vscode.workspace.onDidRenameFiles((event) => {
      for (const file of event.files) {
        stopOldNameWatch(fromUri(file.oldUri));
        noteManuscriptMoved(fromUri(file.oldUri), fromUri(file.newUri));
      }
    }),
    // 前の名前の画面が残っていて、保存で前の名前のファイルがまたできたら知らせる（受付 T0107）
    watchMovedManuscriptSaves((filePath) => workOfPath(registry, filePath))
  );
  // 作者が「エディターを再度開く」で画面を選んだかを見分ける（設計書6.25.5）。画面がつながりに来る前から見張る
  context.subscriptions.push(watchReplacedFaces());
  // 縦書き・文字の大きさ・書体を、作品の種類ごとに持つ（この PC だけ）。開く入口を決める所も同じものを見る
  const kindAppearance = new KindAppearanceStore(verifiedState(context.globalState));
  setOpeningKindAppearance(kindAppearance);
  const manuscriptDeps = {
    highlighter,
    noteSavedByAuthor: (document) => noteTitleRenamer.savedByAuthor(document),
    // 上の1行の［保存・同期］（設計書6.124.4）。見張りの控えと送り先の表を読むだけで、git は呼ばない
    syncTarget: {
      has: (filePath) => {
        const work = workOfPath(registry, filePath);
        return hasSyncTarget({
          canRunProcesses: canRunProcesses(),
          hasWork: work !== undefined,
          isDriveWork: work !== undefined && isDriveDestinationWork(work),
          gitKind: work && gitSync.statusFor(work.id)?.kind,
        });
      },
      onDidChange: (listener) =>
        vscode.Disposable.from(
          gitSync.onDidChange(listener),
          registry.onDidChange(listener),
          syncDestinationChanged.event(listener)
        ),
      // メニューと同じ命令を通す（二重起動の断り・送り直しとの順番・終わりの後始末が同じになる）
      sync: (filePath) => {
        const work = workOfPath(registry, filePath);
        if (!work) return;
        void Promise.resolve(
          vscode.commands.executeCommand("novelai.saveAndSync", syncOnlyWorkArgs(work.id))
        ).catch((error: unknown) => {
          logFailure("原稿エディターの［保存・同期］", {
            作品: work.title,
            詳細: error instanceof Error ? error.message : String(error),
          });
          void vscode.window.showErrorMessage(
            `「${work.title}」を同期できませんでした。原稿は保存してあります。ログを開いて、記録された内容を確認してください。`
          );
        });
      },
    },
    // ［表示］の「note の画面で書く」（設計書6.69）
    switchNoteFace: async (filePath, toNote) => {
      try {
        await switchNoteFace(filePath, toNote, {
          workOf: (target) => workOfPath(registry, target),
          quiet: (target) => noteTitleRenamer.quiet(target),
          refresh: (workId) => treeProvider.refresh(workId),
          markChanged: (work) => {
            treeProvider.refresh(work.id);
            void refreshManuscriptKinds();
          },
        });
      } catch (error) {
        void vscode.window.showErrorMessage(
          `書く画面を替えられませんでした。${error instanceof Error ? error.message : String(error)}`
        );
      }
    },
    // 再読み込みをまたいで「この行へ飛ぶ」を覚える（作業場ごと。設計書6.25.11）
    reloadJumps: verifiedState(context.workspaceState),
    // 読み取り専用の原稿に打った字の控え（作業場ごと。設計書6.25.9）
    readonlyRescues: verifiedState(context.workspaceState),
    // 扉絵の形と連載名の覚え（作品ごと・この端末。設計書6.122）
    noteCoverChoices: verifiedState(context.globalState),
    // **作品は登録簿で引く**（設計書6.68.2）。用語索引は設定資料が
    // 1件も無い作品では引けないので、作品を知りたいだけのところでは使わない
    workOf: (filePath) => workOfPath(registry, filePath),
    openSettings: async (work, kind, id, from) => {
      const panel = await openSettingsPanel(context, work, aiRegistry, {
        beside: true,
      });
      // **呼び合いは、その話に出る人どうしだけにする**（設計書6.92）。
      // 話数は原稿のファイル名から読む（数え方は episodeParser の1本だけ）
      if (from) panel.setChapterContext(chapterOfPath(from.filePath));
      // **用語から開くときは、一覧を畳んで出す**（作者の依頼、2026-08-28）。
      // 本文の隣に並ぶ狭い幅を一覧に取られると、肝心の資料が読めない
      await panel.showRecord(kind, id, { collapseList: true, view: "read" });
    },
    // 右クリックの時点で、**開いているパネルだけ**を追従させる
    // （作者の指示、2026-08-28）。開いていなければ何もしない——
    // 右クリックのたびに新しいパネルが開いては、作者の画面を奪う。
    // 一覧の畳みも触らない（作者が開けた一覧と喧嘩しないため）
    previewTerm: async (work, kind, id, from) => {
      const panel = findOpenSettingsPanel(work.id);
      if (!panel) return;
      if (from) panel.setChapterContext(chapterOfPath(from.filePath));
      await panel.showRecord(kind, id);
    },
    // 「AIに相談（選んだ所）」。校正・メモパネルの［AIに相談］も同じ関数を通る
    openChat: (document, range) => openChatWithRange(document, range),
    // 編集者モードの「直しを提案する」「メモ追加」（設計書5.6.1.1）。本文には書かない
    proposeByHand: async (document, range, kind) => {
      await proposeByHandInWork(registry, document, range, kind);
    },
    // 原稿エディタの字数（作者の指示、2026-08-29）。**走査は一覧のキャッシュを借りる**
    workStats: (work) => treeProvider.getStats(work),
    // 改行コードの案内（設計書5.4.2）も、走査は一覧の結果を借りる
    workEpisodes: (work) => treeProvider.getEpisodes(work),
    todayFileCount: (work, filePath) => progress.todayFileCount(work, filePath),
    // 目標に届いた日の一言（設計書6.3.8）。この画面では風船を上げない
    cheerFor: (work) => celebrations.cheerFor(work),
    // 空の話を作った直後に基準を置き直す（設計書6.3.2）。
    // **置き直さないと、そのあと書いた分が「今日 +0字」になって消える**
    rebaseline: (work) => progress.rebaseline(work),
    // MD化は**既存の変換と同じ経路**を通す（中のルビも直る。設計書6.12.4）
    convertToMarkdown: async (filePath) => {
      const { convertOne } = await import("./features/markdownConvert.js");
      return convertOne(filePath);
    },
    // 口述の整文（設計書6.83）。**繋ぐのはここだけ**——原稿エディタが
    // 整文を直に読み込むと、あの画面がAIの登録簿を抱えることになる。
    // **詳細メニューの操作と同じ関数を通す**（入口2つ・実体1つ）
    dictationClean: async (document, range) => {
      const { runDictationClean } = await import("./features/dictationClean.js");
      await runDictationClean(
        {
          document,
          range,
          work: workOfPath(registry, fromUri(document.uri)),
          // **原稿エディタからは「元に戻す」ボタンを出さない**——WebViewの
          // パネルにはアクティブなテキストエディタが無く、undo が効かない
          entry: "manuscriptEditor",
        },
        aiRegistry
      );
    },
    // 読み上げの読みの辞書（設計書6.42.1）。**繋ぐのはここだけ**——口述の
    // 整文と同じく、原稿エディタにAIの登録簿を抱えさせない。作品に属さない
    // 原稿では辞書の置き場が無いので、何もしない
    readingDictionary: {
      summary: async (filePath, text) => {
        const work = workOfPath(registry, filePath);
        if (!work) return { spans: [], active: 0, missing: 0 };
        const { readingDictionarySummary } = await import(
          "./features/readingDictionary.js"
        );
        return readingDictionarySummary({ work, episodePath: filePath, text });
      },
      run: async (filePath, text) => {
        const work = workOfPath(registry, filePath);
        if (!work) {
          void vscode.window.showInformationMessage(
            "読みの確かめは、作品に登録した原稿で使えます。"
          );
          return;
        }
        const { runReadingDictionary } = await import(
          "./features/readingDictionary.js"
        );
        await runReadingDictionary({ work, episodePath: filePath, text }, aiRegistry);
      },
      manage: async (filePath, text) => {
        const work = workOfPath(registry, filePath);
        if (!work) {
          void vscode.window.showInformationMessage(
            "読みの辞書は、作品に登録した原稿で使えます。"
          );
          return;
        }
        const { manageReadingDictionary } = await import(
          "./features/readingDictionary.js"
        );
        await manageReadingDictionary({ work, episodePath: filePath, text });
      },
    },
    // 設定資料の名前の読み（設計書6.42.2）。IMEで打った読みを拾って控え、
    // 裁定どおりに設定資料の読みを埋め、読み上げにも当てる。**打鍵の裏で動くので
    // 知らせを出さない**——失敗は記録（ログ）だけへ残す
    nameReadings: {
      spans: async (filePath, text) => {
        const work = workOfPath(registry, filePath);
        if (!work) return [];
        const { imeNameReadingSpans } = await import("./features/imeReadings.js");
        imeReadingsLoaded = true;
        const result = await imeNameReadingSpans(work, text);
        if (result.problem) {
          useLogFile(work.folderPath);
          logLine(`読み上げ：IMEの読みの控えを使えませんでした（${result.problem}）`);
        }
        return result.spans;
      },
      record: async (filePath, kana, committed, previous, before) => {
        // 画面の推し量りの確定は少し預かり、同じ字のRittoku IME の確定が来たらそちらを使う
        // （二重に数えない。来なければ今までどおり。ほかの IME を使う作者のため）
        offerImeTyping({ source: "composition", filePath, kana, committed, previous, before });
      },
    },
    // シーンメモ（設計書6.40.4）。**繋ぐのはここだけ**——原稿エディタが
    // パネルを直に読み込むと、パネル側もこちらを読むので輪になる
    openSceneMemos: async (filePath) => {
      await showSceneMemosFor(filePath);
    },
    // 執筆再開の資料（設計書6.36）。**開いている原稿の作品で開く**——
    // コマンドを引数なしで呼ぶと、作品が複数あるときに訊き直してしまう。
    // 登録した作品の外の原稿なら、メニューから押したときと同じ（作品を訊く）。
    // **コマンドを通す**のは、失敗の知らせと「動いている」札をメニューから
    // 押したときと揃えるため（画面からの知らせの受け口は失敗を拾わない）
    resumeWriting: async (filePath) => {
      const work = workOfPath(registry, filePath);
      await vscode.commands.executeCommand(
        "novelai.resumeWriting",
        work ? ({ type: "work", work } satisfies WorkRef) : undefined
      );
    },
    // 上の列の［校正］の品書き（作者の判断 2026-11-02）。**キーと同じ道**——
    // 節点はキーと同じ作り方（`manuscriptNodeFor`）で、押した原稿から引く。
    // 命令を通すので、関門・保存の確認・範囲の先頭（この話だけ）もキーと揃う
    runProofCheck: async (filePath, check) => {
      const command = proofCheckCommand(check);
      if (!command) {
        logStep(`原稿エディターの［校正］：知らない項目が届いたので無視しました（${String(check)}）`);
        return;
      }
      const node = await manuscriptNodeFor(command, filePath);
      if (node === STOP_MANUSCRIPT_COMMAND) return;
      await vscode.commands.executeCommand(command, node);
    },
    // 脚本の面の［台本の書式への変換］（設計書6.70.4）。**作品一覧の右クリックと同じ命令**を、
    // 押した原稿の話で呼ぶ（節点の作り方は［校正］と同じ `manuscriptNodeFor`）
    convertToScriptFormat: async (filePath) => {
      const command = "novelai.convertToScriptFormat";
      const node = await manuscriptNodeFor(command, filePath);
      if (node === STOP_MANUSCRIPT_COMMAND) return;
      await vscode.commands.executeCommand(command, node);
    },
    // 原稿（note）の扉絵の窓の［AI 配色］（設計書6.122。P-56）。登録簿はここにしか無い。
    // 送るのは題と雰囲気の語だけ（題は原稿エディターの側が原稿から決めたもの）
    askNoteCoverDesign: async (filePath, input) => {
      const work = workOfPath(registry, filePath);
      if (!work) return { kind: "cancelled" };
      return askNoteCoverDesign(aiRegistry, work, input);
    },
    // ［出力］→［投稿］の品書き（作者の決定 2026-11-08）。**作品一覧の右クリックと同じ命令**を、
    // 押した原稿の作品・話で呼ぶ（節点の作り方は［校正］と同じ `manuscriptNodeFor`）
    runPosting: async (filePath, action) => {
      const command = postingActionCommand(action);
      if (!command) {
        logStep(`原稿エディターの［投稿］：知らない項目が届いたので無視しました（${String(action)}）`);
        return;
      }
      const node = await manuscriptNodeFor(command, filePath);
      if (node === STOP_MANUSCRIPT_COMMAND) return;
      await vscode.commands.executeCommand(command, node);
    },
    /*
      ［入力］→「テキストファイルから」「Word から」（作者の決定 2026-11-08。設計書6.25.13）。
      **実体は動的 import**——話の番号をずらす道が `core/git.ts`（`node:child_process`）に
      届くため（「この話の前に挿入」と同じ約束。設計書5.8.5）。Word の読み（fflate）と
      本文の書き戻しはブラウザ版でも動くので、ボタンは隠さない（ブラウザ版では
      ［次の話として足す］だけを並べない。番号ずらしの道は中でさらに動的 import する）。
      **編集者モードでは取り込まない**（編集部は本文を書き換えず、提案として置く。設計書5.6）
    */
    importEpisode: async (document, source) => {
      if (isEditorMode()) {
        void vscode.window.showInformationMessage(
          "編集者モードでは本文へ取り込めません（編集部は本文を書き換えず、提案として追加します）。"
        );
        return undefined;
      }
      const filePath = fromUri(document.uri);
      const work = workOfPath(registry, filePath);
      if (!work) {
        void vscode.window.showWarningMessage(
          "この原稿の作品が分かりませんでした。作品として登録されているかご確認ください。"
        );
        return undefined;
      }
      const scan = await scanWork(work);
      // 次の話の番号も、割り込ませる場所も、全部の話の並びで決まる（設計書5.4.1）
      const blocked = unreadableFolderStop("取り込んでいません", work, scan);
      if (blocked) {
        void vscode.window.showErrorMessage(blocked);
        return undefined;
      }
      // 1行目（バックアップでは話の題）を題にしてファイル名に付けるときは、サブタイトルの
      // 案と同じ手当て（見た目を新しい名前へ持って行き、古い面を閉じる。設計書6.25.5）
      const renameHooks = {
        beforeRename: carryAppearanceToRenamed,
        afterRename: closeRenamedManuscript,
      };
      // 「バックアップから」（0.150.0）は同じ入口・同じ決まりで、話を何話も足せる道
      const result =
        source === "backup"
          ? await (
              await import("./features/manuscriptBackupImport.js")
            ).importBackupIntoWork({ work, filePath, scan, document, renameHooks })
          : await (
              await import("./features/manuscriptImport.js")
            ).importIntoEpisode({ work, filePath, source, scan, document, renameHooks });
      if (result.changed) {
        // 取り込んだ文は今日書いた字ではない。基準を置き直して、次の保存で
        // 「今日 +N字」に数えないようにする（新しく作った話も同じ。設計書6.3.2）
        await progress.rebaseline(work);
        treeProvider.refresh(work.id);
      }
      return { newFilePath: result.newFilePath };
    },
    /*
      ［出力］→「PDF（この話）」（0.150.0。設計書6.25.13）。作品の［PDF出力］と同じ組み方で
      開いている話だけを刷る。**ブラウザ版では止める**（ボタンは隠してあるが、ほかの道から
      届いたら理由を出す。［PDF出力］と同じ文言）。**編集者モードでも止める**（書き出しは
      編集者モードで開いていない。［PDF出力］と同じ）
    */
    exportEpisodePdf: async (document, line) => {
      if (!canRunProcesses()) {
        void vscode.window.showWarningMessage(describeProcessesBlocked("novelai.exportPdf"));
        return;
      }
      if (isEditorMode()) {
        void vscode.window.showWarningMessage(describeBlocked("novelai.exportPdf"));
        return;
      }
      const filePath = fromUri(document.uri);
      const work = workOfPath(registry, filePath);
      if (!work) {
        void vscode.window.showWarningMessage(
          "この原稿の作品が分かりませんでした。作品として登録されているかご確認ください。"
        );
        return;
      }
      // 紙は保存されている中身から組む。画面で打った最後の字まで出るよう、先に保存する
      if (hasUnsavedEdits(document)) {
        // 押したときの字がファイルに入っていればよい。保存の間に打ち足した字は、次に刷るときに入る
        if (!(await saveDocument(document)).written) {
          void vscode.window.showWarningMessage(
            "開いている話を保存できなかったため、PDF の作成を中止しました。保存してからもう一度お試しください。"
          );
          return;
        }
      }
      const scan = await scanWork(work);
      const episode = scan.episodes.find((entry) => path.isSamePath(entry.filePath, filePath));
      if (!episode) {
        void vscode.window.showWarningMessage(
          "この原稿は作品の話として認識できないため、PDF にできません。作品の本文フォルダーにある話を開いてください。"
        );
        return;
      }
      await exportEpisodePdf(work, episode, line);
    },
    // 単話プロットを右の列に開く（設計書6.36。作者の依頼、2026-09-23）。
    // **繋ぐのはここだけ**（シーンメモと同じ理由）。作品は開いている原稿のもの、
    // 走査は一覧の結果を借りる（`workEpisodes` と同じ）
    openEpisodePlot: async (filePath, rawText, line) => {
      const work = workOfPath(registry, filePath);
      if (!work) {
        void vscode.window.showWarningMessage(
          "この原稿の作品が分かりませんでした。作品として登録されているかご確認ください。"
        );
        return;
      }
      const episodes = await treeProvider.getEpisodes(work);
      await openEpisodePlotBesideManuscript(
        work,
        manuscriptEpisodePlotChapter(filePath, rawText, line, episodes)
      );
    },
    // ［補助］→［設定一括抽出］（設計書6.17.2「この話だけの抽出」。作者の答え 2026-12-24）。
    // **命令を通す**ので、関門（種類・AI・2度押し）と後始末がほかの入口と揃う
    extractThisEpisode: async (filePath, line) => {
      const command = "novelai.extractSettingsEpisode";
      const node = await manuscriptNodeFor(command, filePath);
      if (node === STOP_MANUSCRIPT_COMMAND) return;
      await vscode.commands.executeCommand(command, node, { line });
    },
    // 原稿で別の話へ移ったら、右に見えている単話プロットも追いつく（片方向）
    onManuscriptShown: (filePath, rawText, line) => {
      followChatTarget?.(filePath);
      void followEpisodePlotOf(filePath, () => rawText, line);
    },
    // カーソルの追従は片方向。パネルが開いていなければ何も起きない。
    // **合本だけ**は、カーソルの行で話が変わるので単話プロットも追いつく
    // **いま前にある本文からの知らせだけ**追う（校正・メモパネルと同じ決まり。1.14.10）。
    // 話を替えた直後に裏の面から遅れて届いた知らせで、単話プロットを前の話へ戻さない
    onCaretMoved: (filePath, line) => {
      noteSceneMemoCaret(filePath, line);
      if (!isCaretFromFrontText(filePath)) return;
      void followEpisodePlotOf(filePath, () => openDocumentText(filePath), line);
    },
    // 「最後のカーソル」（［次へ］［戻る］の起点・メモを挿す所）も同じ決まりで守る
    isFromFrontText: isCaretFromFrontText,
    // 読み上げの声（設計書6.42）。**端末ごと**に覚える
    kindAppearance,
    readAloudVoice: () => context.globalState.get<string>(READ_ALOUD_VOICE_KEY),
    findingLinesShown: () => context.globalState.get<boolean>(FINDING_LINES_SHOWN_KEY) !== false,
    saveFindingLinesShown: async (shown) => {
      await verifiedState(context.globalState).update(FINDING_LINES_SHOWN_KEY, shown);
    },
    saveReadAloudVoice: async (name) => {
      await verifiedState(context.globalState).update(READ_ALOUD_VOICE_KEY, name);
    },
    // 前の版の true（人物の声）は、古い接続先の設定が指している側として読む（0.146.0）
    readAloudEngine: () => readAloudEngineChoiceOf(context.globalState.get<unknown>(READ_ALOUD_ENGINE_KEY)),
    saveReadAloudEngine: async (choice) => {
      await verifiedState(context.globalState).update(READ_ALOUD_ENGINE_KEY, storedReadAloudEngine(choice));
    },
    /*
      人物の声で朗読する（設計書6.42.3）。**繋ぐのはここだけ**（読みの辞書と同じ）。
      実体は動的 import で読み、ブラウザ版では使えない理由を返す——vscode.dev から
      見た 127.0.0.1 は作者の PC ではないので、手元のエンジンに届かない（設計書5.8）
    */
    voiceReading: {
      usable: () =>
        canRunProcesses()
          ? { ok: true }
          : {
              ok: false,
              reason:
                "ブラウザ版の VS Code からは、この PC で動く音声合成のエンジン（AivisSpeech・VOICEVOX）に接続できません。手元の VS Code で開くと使えます。",
            },
      plan: async (filePath, text, sentences, engine, options) => {
        const { voiceReadingService } = await loadVoiceReading();
        return voiceReadingService().plan(
          workOfPath(registry, filePath),
          filePath,
          text,
          sentences,
          engine,
          options
        );
      },
      audio: async (units, index, rate) => {
        const { voiceReadingService } = await loadVoiceReading();
        return voiceReadingService().audio(units, index, rate);
      },
      // 選んだエンジンに届かなかったときだけ、もう片方を1回問い合わせる（0.146.0）
      otherEngineRunning: async (engine) => {
        const { voiceReadingService } = await loadVoiceReading();
        return voiceReadingService().otherEngineRunning(engine);
      },
      status: async (filePath, text) => {
        const work = workOfPath(registry, filePath);
        if (!work) return "人物の声の割り当ては、作品に登録した原稿で使えます";
        const { voiceCastStatus } = await loadVoiceReading();
        return voiceCastStatus({ work, episodePath: filePath, text });
      },
      runCast: async (filePath, text) => {
        const work = workOfPath(registry, filePath);
        if (!work) {
          void vscode.window.showInformationMessage(
            "台詞の話者と感情の推定は、作品に登録した原稿で使えます。"
          );
          return;
        }
        const { runVoiceCast } = await loadVoiceReading();
        await runVoiceCast({ work, episodePath: filePath, text }, aiRegistry);
      },
      manageCast: async (filePath, text) => {
        const work = workOfPath(registry, filePath);
        if (!work) {
          void vscode.window.showInformationMessage("台詞の一覧は、作品に登録した原稿で使えます。");
          return;
        }
        const { manageVoiceCast } = await loadVoiceReading();
        await manageVoiceCast({ work, episodePath: filePath, text });
      },
      assignVoices: async (filePath, engine) => {
        const work = workOfPath(registry, filePath);
        if (!work) {
          void vscode.window.showInformationMessage("声の割り当ては、作品に登録した原稿で使えます。");
          return;
        }
        const { assignVoices, voiceReadingService } = await loadVoiceReading();
        // よく使う声は端末の globalState に数える（確かめて書く口を通す。設計書5.7.8）
        await assignVoices(work, voiceReadingService(), engine, verifiedState(context.globalState));
      },
      // 音声に書き出す（設計書6.42.4）。画面が持っている本文と、［声］で選んだエンジンで書き出す（右クリックと同じ道）
      exportAudio: (filePath, text, engine) => runVoiceExport(filePath, text, engine),
    },
    markdownDeclined: () =>
      context.globalState.get<string[]>(MARKDOWN_DECLINED_KEY, []),
    declineMarkdown: async (filePath) => {
      // 「無ければ足す」で当てる（別の窓が同じころに断った分を消さない）
      await verifiedState(context.globalState).patch<string[]>(
        MARKDOWN_DECLINED_KEY,
        [],
        (declined) => (declined.includes(filePath) ? declined : [...declined, filePath])
      );
    },
  } satisfies ManuscriptEditorDeps;

  const manuscriptOptions = {
    webviewOptions: { retainContextWhenHidden: true },
    // **テキスト型のカスタムエディターでは効かない**（VS Code が true に決め打ちする。
    // 1.90／1.138／1.140 の束で確かめた）。同じ原稿の2枚目は、開く口
    // （`openManuscriptFile`）と前に出す口（`revealManuscriptPanelInPlace`）で防ぐ（6.25.11）
    supportsMultipleEditorsPerDocument: false,
  };

  /**
   * 提案パネルの「飛ぶ」から使う（作者の依頼、2026-08-28）。
   *
   * **台帳は入口ごとではなく1つ**（`manuscriptEditor.ts`）なので、
   * どちらの実体から呼んでも、縦書き・横書きの両方の画面が見つかる。
   */
  const manuscriptProvider = new ManuscriptEditorProvider(
    manuscriptDeps,
    "setting",
    MANUSCRIPT_EDITOR_VIEW_TYPE
  );

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      MANUSCRIPT_EDITOR_VIEW_TYPE,
      manuscriptProvider,
      manuscriptOptions
    ),
    // **同じ画面を、横書きで開く入口**（作者の依頼、2026-08-27。設計書6.25.4）。
    // VS Code の「エディターを再度開く」に2つ並ぶので、開くときに選べる
    vscode.window.registerCustomEditorProvider(
      MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE,
      new ManuscriptEditorProvider(
        manuscriptDeps,
        "horizontal",
        MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE
      ),
      manuscriptOptions
    ),
    // **同じ画面に、脚本の面の印を渡す入口**「原稿（脚本）」（作者の決定 2026-12-06。
    // 設計書6.70.3）。向きは縦書きの入口と同じく設定に従う
    vscode.window.registerCustomEditorProvider(
      MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE,
      new ManuscriptEditorProvider(
        manuscriptDeps,
        "setting",
        MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE
      ),
      manuscriptOptions
    ),
    // **同じ画面に、note の面の印を渡す入口**「原稿（note）」（作者の決定 2026-12-06。
    // 設計書6.69）。note は横書きの読み物なので、向きは横に決め打つ
    vscode.window.registerCustomEditorProvider(
      MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE,
      new ManuscriptEditorProvider(
        manuscriptDeps,
        "horizontal",
        MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE
      ),
      manuscriptOptions
    )
  );

  /**
   * 機械を行き来するときの土台（設計書6.15.1）。
   *
   * **`features/handoffSync.ts` は `core/git.ts`（`node:child_process`）を
   * 静的importする**ので、ここでは型も値も直に持たず、使う場面で
   * 動的importして渡す（設計書5.8.5）。
   */
  const handoffDeps = () => ({
    registry,
    monitor: gitSync,
    // 「送らずに閉じた」印は作品をまたいで1つ。作品設定ではなく globalState
    storage: verifiedState(context.globalState),
    pauseSettingsWatch: () => settingsWatcher.pause(),
    batchFileNotices: gitSync.beginBatchedFileNotices?.bind(gitSync),
    // 記録の前に、作品の中の未保存を保存する（設計書5.5.19）
    presave: createSyncPresave(),
    // 送り先が Google ドライブの作品は git でそろえない（設計書5.10.9。1つの作品で併用しない）
    skipWork: isDriveDestinationWork,
  });

  /*
    Google ドライブで2台をそろえる（設計書5.10.9。段階3）。**ブラウザ版では作らない**
    （手元で待ち受けられない。5.10.2）。部品はどれも動的 import——提供者は `node:http` を、
    IME の学習の同期は `node:child_process` を、使う場面で動的に読む（実装ルール7）
  */
  let driveDepsPromise: Promise<import("./features/driveSync").DriveSyncDeps | undefined> | undefined;
  const driveDeps = (): Promise<import("./features/driveSync").DriveSyncDeps | undefined> => {
    driveDepsPromise ??= (async () => {
      if (!canRunProcesses() || !conflictProvider) return undefined;
      const [{ createGoogleDriveAuth }, { readMachineName }] = await Promise.all([
        import("./features/googleDriveAuth.js"),
        import("./features/windowCard.js"),
      ]);
      const compare = conflictProvider;
      return {
        registry,
        storage: verifiedState(context.globalState),
        deviceId,
        deviceName: (await readMachineName()) ?? deviceId,
        auth: createGoogleDriveAuth(context.secrets),
        gitStatusOf: (workId: string) => gitSync.statusFor(workId),
        pauseSettingsWatch: () => settingsWatcher.pause(),
        compare,
        // 受け取りで手元のファイルが変わった。git の取り込みのあとと同じく作り直す（設計書5.5.8）
        afterReceived: async (work: WorkEntry) => {
          await reloadAfterExternalChange(work);
          await progress.rebaseline(work);
          updateStatusBar();
        },
      };
    })();
    return driveDepsPromise;
  };
  /** ［保存・同期］の Google ドライブの分（作品の「送る → 受け取る」と、IME の学習） */
  /** 学習した文字変換を GitHub で運ぶ係（設計書5.5.23）。対応する Rittoku IME があるパソコンでだけ働く */
  let workLearning: import("./features/imeWorkLearning").ImeWorkLearning | undefined;
  /** 送り先が Google ドライブの作品があるか（部品を読む前に、globalState だけで見る） */
  const hasDriveWorks = (): boolean => {
    const table = readDestinations(verifiedState(context.globalState));
    return registry.list().some((work) => table.get(work.id) === "googleDrive");
  };
  const runDriveSync = async (receiveOnly: boolean, onlyWork?: WorkEntry): Promise<void> => {
    // Google ドライブを使わない人の［保存・同期］では、部品を読みにも行かない
    if (!canRunProcesses() || !hasDriveWorks()) return;
    // ドライブの分の失敗で、続く GitHub の分を止めない
    try {
      const deps = await driveDeps();
      if (!deps) return;
      const drive = await import("./features/driveSync.js");
      await drive.syncDriveWorks(deps, {
        receiveOnly,
        quietWhenNothing: receiveOnly,
        ...(onlyWork ? { onlyWorkId: onlyWork.id } : {}),
      });
      // 開いている作品だけの同期（設計書6.124.4）では、作品の外の IME の学習は回さない
      if (!onlyWork && (await deps.auth.isLoggedIn())) {
        const ime = await import("./features/imeLearningSync.js");
        // GitHub で運んでいる間は、同じ学習をドライブでも運ばない（作者の決定 D0112：はじめは GitHub）
        if (ime.imeLearningSyncEnabled() && (await workLearning?.active())) {
          logLine("学習した文字変換は GitHub で同期しているので、Google ドライブでは運びません");
        } else await ime.syncImeLearning({
          client: deps.auth.driveClient(),
          version: String(context.extension.packageJSON.version),
        });
      }
    } catch (error) {
      logFailure("Google ドライブの同期", {
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  };

  context.subscriptions.push(
    // **1押しで 保存 → 記録 → 送信**（設計書6.15.1の②）。既存の「GitHubと
    // 同期」との違いは、**先に未保存を保存する**ところだけである
    // （あちらは未保存があると保存を促して止まる。設計書6.15の手順1）
    registerCommand("novelai.saveAndSync", async (arg?: unknown) => {
      if (!canRunProcesses()) {
        /*
          **ブラウザ版でも行き止まりにしない**（設計書5.8.9。作者の判断 2026-11-01）。
          同期の入口を「保存・同期」1つにまとめたので、ブラウザ版でソース管理へ
          案内していた「同期」の役目もここが持つ。gitコマンドは打てないが、
          保存してGitHubへ確定する道（ソース管理）は在る
        */
        const work = await resolveWork(undefined, registry, {
          title: "保存する作品を選択",
        });
        if (!work) return;
        const { showWebSyncGuide } = await import("./features/webSync.js");
        await showWebSyncGuide(work);
        return;
      }
      // 原稿エディターの［保存・同期］は、開いている作品の置き場だけ（設計書6.124.4）。
      // 登録から外れていたら何もしない（全部の同期へは広げない）
      const onlyId = syncOnlyWorkId(arg);
      const onlyWork = onlyId === undefined ? undefined : registry.list().find((work) => work.id === onlyId);
      if (onlyId !== undefined && !onlyWork) return;
      const { saveAndSyncAll } = await import("./features/handoffSync.js");
      await saveAndSyncAll({
        ...handoffDeps(),
        driveSync: () => runDriveSync(false, onlyWork),
        ...(onlyWork ? { onlyWork } : {}),
      });
    }),
    // Google ドライブの接続を設定（クライアントを入れる → ログイン。設計書5.10.9）
    registerCommand("novelai.googleDriveSetup", async () => {
      const deps = await driveDeps();
      if (!deps) {
        void vscode.window.showWarningMessage(describeProcessesBlocked("novelai.googleDriveSetup"));
        return;
      }
      await deps.auth.setup();
    }),
    registerCommand("novelai.googleDriveLogout", async () => {
      const deps = await driveDeps();
      if (!deps) {
        void vscode.window.showWarningMessage(describeProcessesBlocked("novelai.googleDriveLogout"));
        return;
      }
      await deps.auth.logout();
    }),
    // 作品の無い機械が、Google ドライブから作品を取り寄せる（新しいフォルダーへだけ。設計書5.10.9）
    registerCommand("novelai.importWorkFromDrive", async () => {
      const deps = await driveDeps();
      if (!deps) {
        void vscode.window.showWarningMessage(describeProcessesBlocked("novelai.importWorkFromDrive"));
        return;
      }
      const { importWorkFromDrive } = await import("./features/driveWorkImport.js");
      const entry = await importWorkFromDrive(deps);
      if (entry) {
        syncDestinationChanged.fire();
        treeProvider.refreshRoot();
        selectAddedWork([entry]);
      }
    }),
    // 作品ごとの送り先（GitHub ⇔ Google ドライブ）。未送信・食い違い・未保存を残したまま移らない（5.10.5）
    registerCommand("novelai.switchSyncDestination", async (node?: WorkNode) => {
      const deps = await driveDeps();
      if (!deps) {
        void vscode.window.showWarningMessage(describeProcessesBlocked("novelai.switchSyncDestination"));
        return;
      }
      const work = await resolveWork(node, registry, { title: "送り先を切り替える作品を選択" });
      if (!work) return;
      const drive = await import("./features/driveSync.js");
      await drive.switchSyncDestination(deps, work);
      syncDestinationChanged.fire();
      treeProvider.refresh(work.id);
    }),
    registerCommand("novelai.syncAllWorks", async () => {
      const { syncAllWorks } = await import("./features/syncAllWorks.js");
      // 同期の最中は、設定資料の見張りとファイル更新の知らせをまとめる
      // （設計書5.5.18）。ブラウザ版の代役は溜め込みを持たないので、
      // そのときは今までどおり素通しになる
      const batch = gitSync.beginBatchedFileNotices?.bind(gitSync);
      await syncAllWorks({
        registry,
        monitor: gitSync,
        // Google ドライブの作品は git でそろえず、飛ばしたことを結果の知らせに書く（設計書5.10.9）
        skipWork: isDriveDestinationWork,
        noteSkippedWorks: true,
        pauseSettingsWatch: () => settingsWatcher.pause(),
        batchFileNotices: batch,
        // 記録の前に、作品の中の未保存を保存する（作者の裁定、2026-10-04。設計書5.5.19）
        presave: createSyncPresave(),
      });
    }),
    // 別のPCとこちらの両方で書くと分岐する（設計書5.5.16）。
    // これまでは「Gitのクライアントで解決してください」で行き止まりだった
    registerCommand(
      "novelai.resolveDivergence",
      async (node?: WorkNode) => {
        /*
          **編集者モードでは使わせない**（作者の判断 2026-11-02）。詳細メニューは
          押せなくしてあるが、知らせのボタンや相談からも呼ばれうるので、入口でも
          止めて「校閲終了・返却」へ案内する（`describeBlocked`）
        */
        if (isEditorMode()) {
          void vscode.window.showInformationMessage(
            describeBlocked("novelai.resolveDivergence")
          );
          return;
        }
        // 合わせる相手は置き場（リポジトリ）だが、選んでもらうのは作品にする。
        // 作者が見ているのは作品であり、どの作品がどの置き場かは意識しなくてよい
        const work = await resolveWork(node, registry, {
          title: "どの作品の原稿を同期しますか",
          // 作品の補足を読みに他の画面へ目を移しても閉じない（2026-10-11、
          // 作者の実機確認で、選ぶ画面が途中で消えた）
          ignoreFocusOut: true,
          // **この操作は分かれた作品しか対象にならない**のに、選択肢では
          // それを見分けられなかった。ブラウザ版では代役が全作品に同じ状態を
          // 返すので、補足を出さない（同じ文字が並ぶだけで手掛かりにならない）
          annotate: canRunProcesses()
            ? async (candidate) => {
                const status = trackedSyncStatus(candidate.id);
                if (!status) return {};
                // **分かれているかは置き場（リポジトリ）の性質**であって、
                // 作品ごとには決まらない。合わせる相手も置き場なので、
                // ここは `ahead`／`behind`（置き場ぜんぶ）で見るのが正しい。
                // 同じ置き場の作品に同じ補足が並ぶのは、それが事実だから
                return divergenceNote(status);
              }
            : undefined,
        });
        if (!work) return;
        const { resolveDivergence } = await import(
          "./features/resolveDivergence.js"
        );
        await resolveDivergence({ registry, monitor: gitSync }, work);
        // 合わせ直しで承認待ちや設定資料が届いたかもしれない（メニューの印。2026-10-30、母艦の再レビュー）
        gitSync.notifyRepositoryChanged?.();
      }
    ),
    registerCommand("novelai.openVertical", async () => {
      const uri = activeManuscriptUri();
      if (!uri) {
        warnManuscriptNotOpen();
        return;
      }
      // 既にタブがあれば2枚目を作らず、そのタブを縦書きへ切り替える（6.25.11）
      await openManuscriptVertical(uri);
    }),
    /*
      作品一覧の話の行を押したとき（設計書6.25.11）。**パレットには出さない**
      （木の行が場所と入口を渡して呼ぶ）。行の `command` に `vscode.openWith` を
      直に書くと、同じ話が別の入口・別の列で開いているときに2枚目ができる。
      共通の口を挟むために、ここで受ける。
    */
    registerCommand(
      "novelai.openEpisode",
      async (uri?: vscode.Uri, viewType?: string) => {
        if (!uri) return;
        // 作者がその作品で選んだ画面で開く。行が持つ入口は、作品を引けないときの既定
        const location = fromUri(uri);
        const work = workOfPath(registry, location);
        await openManuscriptFile(
          uri,
          work ? await openingViewTypeOf(work, location) : (viewType ?? manuscriptViewTypeFor(undefined))
        );
      }
    ),
    /*
      原稿を読み上げる（音読推敲。設計書6.42）。

      **開いて列を出すところまで。** 読み始めるのは作者が押したときで、
      ここでは始めない（声の一覧は非同期に揃うので、開いた瞬間に読ませると
      声が無いまま始めることになる）。
    */
    registerCommand("novelai.readManuscriptAloud", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await openManuscriptForReading(work);
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.showSettingsForTerm",
      async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        const found = await highlighter.termAt(
          editor.document,
          editor.selection.active
        );
        if (!found) {
          vscode.window.showInformationMessage(
            "カーソル位置に登録済みの用語がありません。"
          );
          return;
        }
        const panel = await openSettingsPanel(
          context,
          found.work,
          aiRegistry,
          { beside: true }
        );
        // 本文の用語からの入口。原稿エディタの右クリックと同じ扱いにする
        // （呼び合いの絞り込みも同じ。設計書6.92）
        panel.setChapterContext(chapterOfPath(fromUri(editor.document.uri)));
        await panel.showRecord(found.entry.kind, found.entry.id, {
          collapseList: true,
          view: "read",
        });
      }
    )
  );

  /*
    「未登録の自分の作品」の枠（作者の指示 2026-11-01。設計書6.99.8）。覚えはこの端末の
    保管庫に置き、作品一覧の最後に枠を出す。取り込みは「バックアップ取込」と同じ道
    （`importWorkFromZip`）で、枠のサイトと作品ID を引き継ぐ
  */
  const ownWorks = new UnregisteredOwnWorks(verifiedState(context.globalState), {
    importAsNew: async (picked, known, unattended) => {
      const { importWorkFromZip } = await import("./features/importWorkFromZip.js");
      return importWorkFromZip(
        registry.list(),
        // 届いた物を訊かずに取り込んだ回は、作者の選んだ作品を替えない（書いている最中のことがある）
        (folderPath, title, options) => registerFolderAsWork(folderPath, title, options, !unattended),
        picked,
        known,
        unattended
      );
    },
    /*
      取り込んで登録したら、その作品の一覧の控えを捨てる。登録の直後の描き直しが、台帳に
      作品ID が書かれる前の空の台帳を控えに持つので、そのままだと「登録済みか」の見分けが
      古いまま残る（2026-11-01 作者の実機。控えの取り込みが黙って何もしなかった）
    */
    afterImport: async (work) => treeProvider.refresh(work.id),
    // 届いたバックアップを訊かずに取り込む前に、同じ作品がもう登録されていないか見る
    registeredKeys: () => treeProvider.registeredOwnWorkKeys(),
    /*
      管理画面で読んだ未登録の作品の読者の反応を、登録されたあとに取り込む（2026-11-01）。
      取り込みは束の取り込みと同じ関数（`importReaderStatsBundle`）を通る
    */
    importHeldStats: async (envelopes, lead, options) => {
      const { importHeldOwnWorkStats } = await import("./features/ownWorkHeldStatsImport.js");
      const result = await importHeldOwnWorkStats(envelopes, registry.list(), lead, options);
      for (const changed of result.changedWorks) {
        await refreshWritingStatsPanel(changed, deviceId);
      }
      return result.remaining;
    },
    // 控えておいた順位も、登録されたあとに取り込む（2026-11-02。知らせは出さない）
    importHeldRankings: async (rankings) => {
      const { importHeldOwnWorkRankings } = await import("./features/ownWorkHeldStatsImport.js");
      const result = await importHeldOwnWorkRankings(rankings, registry.list());
      for (const changed of result.changedWorks) {
        await refreshWritingStatsPanel(changed, deviceId);
      }
      return result.remaining;
    },
  });
  context.subscriptions.push(ownWorks, treeProvider.setOwnWorksSource(ownWorks));

  /** 作品情報一覧（設計書6.68.10）。メニューとヘルパーの合図の両方から開く */
  const worksInfoDeps: WorksInfoPanelDeps = {
    registry,
    memento: verifiedState(context.globalState),
    isWeb: isWebRuntime(),
    shownOrder: () => treeProvider.shownWorkIds(),
    onChanged: async (work) => {
      treeProvider.refresh(work.id);
      await refreshWritingStatsPanel(work, deviceId);
    },
    addToFrame: (items) => ownWorks.noteListed(items),
  };

  /*
    「ほかの機械の作品」（設計書5.5.11.1）。作品の名前と GitHub の URL だけを
    設定の同期で運び、この機械に無い作品を一覧の最後に並べる。
    **ブラウザ版では読みも書きもせず、同期の鍵も渡さない**（origin を読む git が無く、
    フォルダーの場所もこの機械の外にあるため。実装ルール7）。編集者モードでは
    読み書きも並べもしない（編集者の機械の作品を作者の一覧へ混ぜない）
  */
  let syncedWorks: SyncedWorkList | undefined;
  if (canRunProcesses()) {
    const { SyncedWorkList: SyncedWorkListClass, activateSyncedWorkList } = await import(
      "./features/syncedWorkList.js"
    );
    syncedWorks = new SyncedWorkListClass({
      state: verifiedState(context.globalState),
      works: () => registry.list(),
      enabled: () => !isEditorMode(),
    });
    context.subscriptions.push(
      syncedWorks,
      treeProvider.setOtherMachineWorksSource(syncedWorks),
      activateSyncedWorkList(
        (keys) => context.globalState.setKeysForSync(keys),
        syncedWorks,
        registry.onDidChange
      )
    );
  }

  const treeView = vscode.window.createTreeView("novelai.works", {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
    // 枠へバックアップのファイルを落として取り込む（作品の行・話の行への落としは受けない）
    dragAndDropController: ownWorkDropController(ownWorks),
  });
  // 走査中の件数を見出しへ出すために控える（設計書6.1.2）
  worksView = treeView;
  context.subscriptions.push(treeView);

  // メニューの操作に付く件数（未反映など）。メニューは選んだ作品の分だけを出し
  // （作者の実機報告、2026-09-05）、独り言は全作品の合計を使う。
  // **ここでは1作品ずつ数え、合計は受け取る側が作品ごとの和で作る**
  // （2026-10-29 の測定。選び直すたびに全作品の資料を読み直していた）
  const actionCounts = new ActionCounts(async (counter, workId) => {
    let total = 0;
    for (const work of registry.list().filter((entry) => entry.id === workId)) {
      try {
        if (counter === "pendingUpdates") {
          total += await new PendingUpdateStore(work).count();
          // 人物以外の承認待ち（2026-09-23〜）も同じ「更新分を反映」で扱う。
          // 設定資料パネルの件数と同じ置き場を数える（食い違わせない）
          total += await new PendingSettingsUpdateStore(work).count();
          // 語り手の取り違えの移す案（設計書6.5.12、0.102.3）も同じ提案パネルに並ぶ
          total += await new PendingNarratorMoveStore(work).count();
          // 外部AIの台帳の案（章立て・伏線・予定の段。設計書6.87.24）も
          // 「更新分を反映」から開く（`applyPendingCharacterUpdates` の primeLedger）
          total += await countLedgerProposals(work);
        } else if (counter === "staleImeDictionary") {
          // 書き出し済みの辞書より設定資料が新しい作品を数える。
          // 一度も書き出していない作品は数えない（催促にならないため）
          const config = await readWorkConfig(work);
          const freshness = await checkDictionaryFreshness(
            workPaths(work, config).settings
          );
          if (freshness.stale) total += 1;
        } else if (counter === "mergeCandidates") {
          // 同じ人物が別々に登録されている組を数える。
          // **まとめないと資料が二重になる**が、作者は
          // 「重複をまとめる」を開くまで気づけなかった
          const loaded = await new CharacterStore(work).loadAll();
          total += findDuplicateGroups(loaded.characters).length;
        }
      } catch {
        // 読めない作品は0件として扱う。印が出ないだけで実害はない
      }
    }
    return total;
  }, () => registry.list().map((work) => work.id));

  /*
    **選んだ作品**（設計書6.124.5）。メニュー・相談・作品一覧・メニューからの実行が、
    全部ここの1つを読む。ほかの所に「いまの作品」を持たせない。

    編集者モードで選べるのは、参加した作品だけ（設計書5.6.6）。フォルダーの印を読むまで
    分からないので控えを持ち、読み終わるまでは「選んでいない」と答える（覚えは消さない）
  */
  let joinedWorks: readonly WorkEntry[] = [];
  let joinedWorksRead = 0;
  const selectableWorks = (): readonly WorkEntry[] => (isEditorMode() ? joinedWorks : registry.list());
  const selectedWork = new SelectedWork<WorkEntry>({
    works: selectableWorks,
    workIdOfFile: (filePath) => findWorkForPath(registry, filePath)?.id,
    memory: {
      read: () => context.globalState.get<string>(SELECTED_WORK_KEY),
      readLegacy: () => context.globalState.get<string>(OLD_CHAT_WORK_KEY),
      write: (id) => rememberInBackground(SELECTED_WORK_KEY, id),
    },
  });
  selectedWorkNow = selectedWork;
  const refreshSelectableWorks = async (): Promise<void> => {
    const read = ++joinedWorksRead;
    if (isEditorMode()) {
      // 印を読めなければ絞らない
      const joined = await joinedWorksOf(registry.list()).catch(() => registry.list());
      // 読んでいる間に登録やモードが変わっていれば、あとから始まった回に任せる
      if (read !== joinedWorksRead) return;
      joinedWorks = joined;
    }
    selectedWork.worksChanged();
  };
  void refreshSelectableWorks();
  context.subscriptions.push(
    // 選んだ作品が同じでも、作品の並びと題は替わる。並びをそろえてからメニューを読み直す
    registry.onDidChange(() => void refreshSelectableWorks().then(() => mainMenu.refresh())),
    linkWorkTreeSelection({
      view: treeView,
      workRow: (workId) => treeProvider.workRow(workId),
      selected: selectedWork,
      picked: () =>
        noteAuthorFocus(
          () =>
            void vscode.commands.executeCommand("novelai.works.focus").then(undefined, (error: unknown) =>
              logFailure("作品一覧へ焦点を戻せなかった", { 詳細: error instanceof Error ? error.message : String(error) })
            )
        ),
    }),
    { dispose: () => { selectedWorkNow = undefined; } }
  );

  /** メニューが同期の状態を読ませた作品（1作品につき1回だけ。読みが重ならないように） */
  const syncStatusAsked = new Set<string>();
  /*
    **メニュー**（設計書6.124.5）。押す操作は全部ここに並び、上に出ている作品で動く。
    編集者モードでは、同じビューの中身が校閲の手順に替わる
  */
  const mainMenu = new MainMenuPanel({
    extensionUri: context.extensionUri,
    readState: createMainMenuStateReader({
      readJoinedWorks: refreshSelectableWorks,
      selectableWorks,
      selectedWork: () => selectedWork.work(),
      mode: () => (isEditorMode() ? "editor" : "author"),
      runtimeAllowsProcesses: processCommandsUsableHere,
      countOfWork: (workId, counter) => actionCounts.countOfWork(workId, counter),
      // **package.json から読む**——写しを置くと、上げ忘れた日に嘘をつく
      version: (context.extension.packageJSON as { version?: string }).version,
      readFacts: (work) =>
        readEditorMenuFacts(work, {
          syncStatus: (target) => {
            const status = gitSync.statusFor(target.id);
            /*
              **まだ一度も読んでいない作品は、ここで1回だけ読ませる**（取得はしない）。起動のときの点検が
              終わるまで同期の見張りの控えが空のことがあり（画面テストで90秒空のままの回があった）、
              そのあいだ「1. 最新原稿の受け取り」が「GitHub の状態を読めていません」のままになる。
              読み終えると見張りの知らせ（`onDidChange`）で描き直る
            */
            if (!status && canRunProcesses() && !syncStatusAsked.has(target.id)) {
              syncStatusAsked.add(target.id);
              void gitSync.refresh(target, { fetch: false, notify: false }).catch(() => undefined);
            }
            return status;
          },
          decisionMemory: globalDecisionMemory,
        }),
    }),
    currentWorkId: () => selectedWork.id(),
    currentMode: () => (isEditorMode() ? "editor" : "author"),
    runCommand: (command, args) => vscode.commands.executeCommand(command, ...args),
    selectWork: (id) => {
      const work = selectableWorks().find((entry) => entry.id === id);
      if (work) chooseWork(work);
    },
    closeWork: () => selectedWork.close(),
    search: searchMenu,
    /*
      光らせる頼みで、まだ開いていないメニューを出す。「他のメニュー非表示」や相談に集中する
      表示で隠れているときは、先に出し直す（隠れたままでは前へ出せない。`novelai.openChat` と同じ）
    */
    openView: async () => {
      if (menuHiddenBySolo(soloViewNow)) await setSoloView(undefined);
      if (chatFocusNow) await setChatFocus(false);
      await vscode.commands.executeCommand(`${MAIN_MENU_VIEW_ID}.focus`, { preserveFocus: true });
    },
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(MAIN_MENU_VIEW_ID, mainMenu, {
      // 探す欄に打った字と、開いた所を残す
      webviewOptions: { retainContextWhenHidden: true },
    }),
    // どこで作品が替わっても、上の作品名と下の並びをそろえる
    selectedWork.onDidChange(() => void mainMenu.refresh()),
    // 選んだ作品を読み直し終えたら、種類・形式で絞る並びも直す（設計書6.109.7）
    treeProvider.onDidLoadWork((workId) => {
      if (workId === selectedWork.id()) void mainMenu.refresh();
    }),
    // 同期の状態は、編集者の手順の印にだけ使う（提案を置くと「記録していない変更」が増える）
    gitSync.onDidChange(() => {
      if (isEditorMode()) void mainMenu.refresh();
    })
  );

  /*
    **AI に届くかの見張り**（設計書6.120。作者の決め 2026-11-30）。起動のあと1回・
    窓に戻ったとき・AI の設定を変えたときに確かめ、灰色の顔ぶれが変わったら
    メニューと原稿エディターの右クリックを描き直す
  */
  {
    aiRegistry.setReachabilityGate((feature) => passAiGate(aiRegistry, [feature]));
    aiCommandGate = (command, label) =>
      passAiCommandGate(aiRegistry, command, label);
    context.subscriptions.push(
      startAiReachabilityWatch(context, aiRegistry, () => {
        void mainMenu.refresh();
        refreshAllManuscriptAiReach();
      })
    );
  }

  /*
    命令の終わりには、選んでいる作品の同期の状態も読み直す（取得はしない）。提案を置くと
    「記録していない変更」が増え、それが「まだ返していません」の手がかりになる。
    **作者モードでは読まない**（手順が出ていないのに台帳を読みに行かない）
  */
  afterAnyCommand = () => {
    if (!isEditorMode()) return;
    void mainMenu.refresh();
    const work = selectedWork.work();
    if (work && canRunProcesses()) {
      void gitSync.refresh(work, { fetch: false, notify: false }).catch(() => undefined);
    }
  };

  /**
   * 未反映の件数を数え直す。抽出・反映のあと、作品を選び直したあとに呼ぶ。
   *
   * **作品が分かる呼び出しは `workId` を渡す**——その作品だけ数え直し、
   * 合計は覚えている他の作品との和で作る（2026-10-29 の測定）。渡さなければ
   * 全作品を数える（起動直後・登録簿の変化・提案パネルの戻り・外部アクセスの見張り）
   */
  const refreshActionBadges = (workId?: string): void => {
    void actionCounts.refresh(workId).then(() => mainMenu.refresh());
  };

  /**
   * 種類（作品の設定）か形式（プロット）が、この画面の外で書き換わったかもしれない——同期の取り込み・
   * 別の窓・外の道具。控えを捨てないと、メニューも一覧も前の種類のまま並ぶ
   */
  const workTypeMayHaveChanged = (workId?: string): void => {
    invalidateWorkFormat(workId);
    invalidateWorkKind(workId);
    void mainMenu.refresh();
  };

  /**
   * 作者が作品を選んだ（メニューの作品の欄・選ぶ窓）。どこから選んでも同じことをする
   */
  const chooseWork = (work: WorkEntry): void => {
    selectedWork.select(work.id);
    // 作者が作品を選んだのは「作品を開いた」合図。名前が変わった話があれば訊く（6.68.2）。
    // 話の名前を直せるのは作者だけ
    if (!isEditorMode()) void renameDriftChecker.checkOnOpen(work);
    // **件数は選んだ作品のもの**なので、切り替えたら出し直す。
    // **選び直したら全作品を数え直す**（86fcc341 より前と同じ。2026-10-30、母艦の再レビュー）。
    // MCP サーバー（別のプロセス）が承認待ちを書いた作品は、選んでいない作品でも
    // こちらに合図が来ない。選び直しは押す回数の少ない操作なので、見張りを足すより軽い
    refreshActionBadges();
  };

  /**
   * 作者が作品を追加した。その作品を選んだ作品にする（設計書6.124.5）。
   *
   * まとめて何作も登録した回は、どれを書くのか決まらないので選び直さない。編集者モードで
   * 選べるのは参加した作品だけで、参加の道は自分で選ぶ
   */
  const selectAddedWork = (added: readonly WorkEntry[]): void => {
    if (added.length === 1 && !isEditorMode()) selectedWork.select(added[0].id);
  };
  /*
    **モードを切り替えた瞬間に、メニューの中身を替える**（作者の指示 2026-11-01。
    設計書6.29.6）。編集者モードでは校閲の手順が上に並ぶ。
    「作者／編集者切替」を押した道だけでなく、設定画面で novelai.mode を直した道も
    同じに効くよう、設定の変化を見る
  */
  // 相談の目次・マニュアルが入口を言うときも、いまのモードで画面に出るかを見る
  // （`actionEntrance.ts` の `entranceOf`。2026-11-01）
  setActiveModeForGuide(isEditorMode() ? "editor" : "author");
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("novelai.mode")) return;
      void syncEditorModeContext();
      setActiveModeForGuide(isEditorMode() ? "editor" : "author");
      // 編集者モードで選べるのは参加した作品だけ
      void refreshSelectableWorks().then(() => mainMenu.refresh());
      /*
        **編集者モードへ切り替えたら、メニューを開いて前へ出す**（作者の指示 2026-11-05 夜
        「一番上に編集者専用のメニュー」）。ほかのビューを畳む命令は VS Code に無いので、
        前へ出すまでにする。起動のたびには出さない（`viewVisibility.ts` の考え方）
      */
      if (isEditorMode()) {
        // 前へ出せなくても切り替えは済んでいるので止めない。ただ黙らせず、ログに残す
        void vscode.commands.executeCommand(`${MAIN_MENU_VIEW_ID}.focus`).then(undefined, (error: unknown) =>
          logFailure("編集者モードのメニューを前へ出せなかった", {
            詳細: error instanceof Error ? error.message : String(error),
          })
        );
      }
    })
  );
  // 起動直後にも数える。前回の抽出で溜まったままのことがある
  refreshActionBadges();
  registry.onDidChange(() => refreshActionBadges());
  /*
    **git で置き場の中身が入れ替わったら、全部数え直す**（2026-10-30、母艦のレビュー）。
    取り込み・全作品同期・開いたときの点検・同期のあとの編集部の取り込みで、
    承認待ちや設定資料が届くことがある。どの作品に届いたかは分からないので全部数える
  */
  // **続けて届いた合図は1回へ畳む**（2026-10-30、母艦の再レビュー）。1回の操作の
  // 中で取り込みの終わりと同期の終わりが続くと、全作品の数え直しが2回走っていた
  let repositoryChangeTimer: ReturnType<typeof setTimeout> | undefined;
  const repositoryChanged = gitSync.onDidChangeRepositoryContents?.(() => {
    if (repositoryChangeTimer) clearTimeout(repositoryChangeTimer);
    repositoryChangeTimer = setTimeout(() => {
      repositoryChangeTimer = undefined;
      workTypeMayHaveChanged();
      refreshActionBadges();
    }, 500);
  });
  if (repositoryChanged) context.subscriptions.push(repositoryChanged);
  context.subscriptions.push(
    new vscode.Disposable(() => {
      if (repositoryChangeTimer) clearTimeout(repositoryChangeTimer);
    })
  );
  // **Ollama の流し受信の設定を、純粋な部品へ差し込む**（設計書6.63.1、0.42.0）。
  // `ai/ollamaStream.ts` は VS Code に依存しないので、設定の読み方はここで渡す
  setStreamingSettingReader(() =>
    vscode.workspace.getConfiguration("novelai").get<boolean>("ollama.streaming")
  );
  // **作品フォルダーの本文を見張り、外で変わったら一覧を数え直す**
  // （`features/workFolderWatch.ts`。保存のときだけでは、ルビの適用・
  // 同期・別のエディタでの書き換えが開き直すまで一覧に出なかった）
  /**
   * 本文の変化を指摘へ追いつかせる口。作者が本文で直した指摘を、提案パネルと
   * 校正・メモパネルから外す（作者の知らせ 2026-11-27。`features/manuscriptEditFollow.ts`）。
   * 提案パネルはこの下で作るので、作り終えて入れるまでは何もしない
   */
  let followEdits: ((work: WorkEntry, changedFiles: readonly string[]) => void) | undefined;
  const folderWatchers = new WorkFolderWatchers(
    (work, changedFiles) => {
      // 一覧の話の呼び方（第3話・3本目）も形式で決まるので、控えを捨てるのが先
      if (changedFiles.some((file) => path.basename(file).toLowerCase() === "plot.md")) workTypeMayHaveChanged(work.id);
      treeProvider.refresh(work.id);
      followEdits?.(work, changedFiles);
    },
    folderWatchHub,
    (work) => {
      workTypeMayHaveChanged(work.id);
      // もう1台で選んだ画面が同期で届いたら、開いている話の縦書き・横書きをその場でそろえる
      void refreshRememberedFace(work);
    }
  );
  folderWatchers.sync(registry.list());
  context.subscriptions.push(
    folderWatchers,
    registry.onDidChange(() => folderWatchers.sync(registry.list()))
  );

  /*
    **道案内の「作品を用意する」は、作品が実際に1つ以上あるときに済みにする**
    （`package.json` の walkthroughs の `onContext:novelai.hasWorks`）。
    押しただけで済みにすると、フォルダー選びを取りやめても印が付いた
    （2026-09-24、ブラウザ版で見つけた）。
  */
  const setHasWorks = (): void => {
    void vscode.commands.executeCommand(
      "setContext",
      "novelai.hasWorks",
      registry.list().length > 0
    );
  };
  setHasWorks();
  context.subscriptions.push(registry.onDidChange(setHasWorks));
  // もう1台で付けた・外した「note の記事」の印を、開いているフォルダーの割り当てへ写す（設計書6.69）
  void syncNoteAssociations(registry.list());

  /*
    **外部AIのノックを見つけて、その場で作者に尋ねる**（設計書6.87.14。
    作者の指示、2026-09-16「MCP承認を検知した場合は、拡張機能の画面上に
    ポップアップさせてください」）。

    MCPサーバーは別プロセスで、**VS Code が起動していなくても動く**ので、
    サーバーの側から画面は出せない。断った記録を見張って知らせる形にする
    ——起動したときにも一度読むので、**閉じている間のノックも出る。**
  */
  const externalAccessWatcher = new ExternalAccessWatcher(
    context,
    () => registry.list(),
    () => refreshActionBadges()
  );
  externalAccessWatcher.refresh();
  context.subscriptions.push(
    externalAccessWatcher,
    registry.onDidChange(() => externalAccessWatcher.refresh())
  );

  // 設定資料パネルからの保存を、本文の色分けと一覧へ届ける。
  // **パネルは長らくここを呼んでいなかった**ので、名前を変えても
  // 分けても、本文の用語ハイライトは古い人物を指したままだった
  setSettingsChangeObserver((work) => {
    highlighter.invalidate();
    forgetImeNames(work.id);
    // 開いている原稿エディターへも用語の位置と持ち主を送り直す（設計書6.5.8）。
    // invalidate() が引き直すのは素のテキストエディターの色だけで、原稿エディターは
    // 前に送った持ち主を持ち続け、別名を分けても「設定資料を見る」が古い人物を出した。
    // **控えを捨てたあとに呼ぶ**（先に呼ぶと古い控えから送ってしまう）
    refreshAllManuscriptTerms();
    treeProvider.refresh(work.id);
    refreshActionBadges(work.id);
    // 開いている相関図も読み直す（関係欄を直したら線の言葉が変わる。作者の依頼「B3」）。
    // 開いていなければ何もしない。承認待ちの反映や外での書き換えは、
    // 相関図の側の見張りが拾う（`relationGraphPanel.ts`）
    void refreshRelationGraph(work.id);
    // 校正・メモパネルの「人物の重複の候補が N組」も数え直す（設計書6.40.4）。本文は読み直さない
    void refreshSceneMemoMergeNotice(work.id);
  });
  context.subscriptions.push({
    dispose: () => setSettingsChangeObserver(undefined),
  });

  /**
   * 人物相関図の入口（設計書6.38）。
   *
   * 2つのパネルは互いを開く（設定資料の人物詳細から相関図へ、相関図から
   * 設定資料へ）。どちらかがもう一方を読み込むと輪になるので、繋ぐのは
   * ここだけにしてある。
   */
  const showRelationGraph = async (
    work: WorkEntry,
    characterId?: string
  ): Promise<void> => {
    await openRelationGraph(
      context,
      work,
      {
        openSettingsRecord: async (target, id) => {
          const panel = await openSettingsPanel(context, target, aiRegistry);
          await panel.showRecord("character", id, { view: "read" });
        },
        print: (target) => exportSettingsForAudience(target, "graph"),
      },
      characterId ? { characterId } : {}
    );
  };
  setRelationGraphOpener((work, characterId) =>
    showRelationGraph(work, characterId)
  );

  /**
   * 場所の略図の入口（設計書6.93.10）。相関図と同じく、設定資料パネルと
   * 提案パネルへの繋ぎはここだけに置く（略図の側から読み込むと輪になる）。
   */
  const showLocationSketch = async (
    work: WorkEntry,
    locationId?: string
  ): Promise<void> => {
    await openLocationSketch(
      context,
      work,
      {
        openSettingsRecord: async (target, id) => {
          const panel = await openSettingsPanel(context, target, aiRegistry);
          await panel.showRecord("location", id, { view: "read" });
        },
        /*
          赤い線を押したとき：照合を走らせ直して「矛盾」へ並べ（AI の指摘は
          消さない）、同じ食い違いの行を示して本文の同じ所を開く。照合は
          略図と同じ台帳から同じ並びで挙がるので、番号で同じ食い違いを引ける
        */
        openConflict: async (target, index) => {
          const run = await collectLocationContradictions(target);
          proposalPanel.showLocationContradictions(target, run.issues, run.recordIssues, {
            quiet: true,
          });
          const placedAt = run.issueSources.indexOf(index);
          const recordAt = run.recordSources.indexOf(index);
          const id =
            placedAt >= 0
              ? locationContradictionView(run.issues[placedAt], placedAt).id
              : recordAt >= 0
                ? locationRecordView(run.recordIssues[recordAt], recordAt).id
                : null;
          // 範囲の外へ外れた・資料が直された直後などで見つからなければ、そう言う
          if (!id || !(await proposalPanel.focusContradiction(target, id))) {
            void vscode.window.showInformationMessage(
              "この食い違いは、いまの資料ではもう挙がりませんでした。略図を開き直してください。"
            );
          }
        },
      },
      locationId ? { focusId: locationId } : {}
    );
  };
  context.subscriptions.push({
    dispose: () => setRelationGraphOpener(undefined),
  });

  /**
   * 年表の入口（設計書6.39）。
   *
   * 相関図と同じく、設定資料パネルと原稿エディタへの繋ぎはここだけに置く。
   * 年表の側からそれらを読み込むと、読み合いの輪ができる。
   */
  const showChronicle = async (work: WorkEntry): Promise<void> => {
    await openChronicle(context, work, {
      openSettingsRecord: async (target, id) => {
        const panel = await openSettingsPanel(context, target, aiRegistry);
        await panel.showRecord("character", id, { view: "read" });
      },
      // 本文へ飛ぶ道は1本だけ（`revealLocation.ts`）。原稿エディタで
      // 書いていればその画面のまま示し、素のエディタなら素のまま開く
      revealInManuscript: (filePath, line) =>
        manuscriptProvider.revealLine(filePath, line),
      editTimeline: (target) => editTimeline(target),
    });
  };

  /**
   * シーンメモのパネル（設計書6.40.4）。
   *
   * 飛び先は1本の経路だけ（`revealLocation.ts`）。原稿エディタで書いて
   * いればその画面のまま示し、素のエディタなら素のまま開く。
   */
  /**
   * 原稿エディターの本文と範囲を相談パネルへ渡して開く（右クリックの
   * 「AIに相談（選んだ所）」）。
   *
   * **本文を素のエディターで開かない**（作者の報告 2026-10-04。設計書6.25.10）。
   * 以前は相談パネルが素のエディターからしか本文を受け取れなかったので、
   * 同じ文書を `showTextDocument` で横の列に開いて渡しており、右クリックの
   * たびに3列目に素のエディターが開いていた。いまは文書と範囲をそのまま渡す。
   * 範囲が無ければ、原稿エディターのカーソルの行を中心に抜粋する。
   * **関数の宣言にしてある**——原稿エディターの繋ぎはこれより上で組むので、
   * `const` だと名前が先に要る
   */
  async function openChatWithRange(
    document: vscode.TextDocument,
    range: vscode.Range | undefined
  ): Promise<void> {
    const caret = lastManuscriptCaret();
    const caretHere =
      !range && caret && path.isSamePath(caret.filePath, fromUri(document.uri))
        ? document.lineAt(
            Math.min(Math.max(caret.line - 1, 0), Math.max(document.lineCount - 1, 0))
          ).range.start
        : undefined;
    workChatPanel.trackDocument(document, range, caretHere);
    await vscode.commands.executeCommand(`${WORK_CHAT_VIEW_ID}.focus`);
  }

  /**
   * 指摘の材料（一文と前後・話の題）を集める口。［AIに相談］と
   * 「相談パネルで続ける」が同じものを使う
   */
  const findingMaterialDeps: FindingMaterialDeps = {
    // 読むだけでタブは作らない。原稿エディターで開いていればその文書が返る
    openDocument: (filePath) =>
      Promise.resolve(vscode.workspace.openTextDocument(path.toUri(filePath))),
    episodeLabelOf: async (target, filePath) => {
      const scan = await scanWork(target);
      const episode = scan.episodes.find((item) =>
        path.isSamePath(item.filePath, filePath)
      );
      return episode ? episodeLabel(episode) : undefined;
    },
  };

  const sceneMemoDeps: SceneMemoDeps = {
    revealInManuscript: (filePath: string, line: number) =>
      manuscriptProvider.revealLine(filePath, line),
    /*
      上の帯の［提案パネル］（設計書6.96.5。作者の裁定 2026-10-04）。行ごとの
      ［提案へ］はやめ、修正案の無い指摘の行は［本文へ］で原稿のその行へ飛ぶ。
      提案パネルにしか無い操作（矛盾の再チェック・伏線として登録・まとめて適用）
      へ移る口として、ここだけ残す。指摘は置き場から提案パネルにも並ぶので、
      行を渡し直さない。作者が押したので、フォーカスごと移す
    */
    // 押したパネルの作品へ切り替えてから前に出す（作者の実機 2026-11-02）
    openProposals: (work) => proposalPanel.revealFor(work),
    /*
      ［AIに相談］——修正案の無い推敲の指摘について、短い助言を行のすぐ下に出す
      （P-47。作者の報告 2026-10-05「くどすぎます」「表示される位置が離れすぎて
      います」）。相談パネル（P-21）を通さない。割当は相談（2026-10-08）、課金の確認と
      キャッシュは `askFindingAdvice` が持つ
    */
    adviseFinding: async (work, finding, signal) => {
      const material = await collectFindingMaterial(work, finding, findingMaterialDeps);
      return await askFindingAdvice({
        work,
        registry: aiRegistry,
        material: adviceInputOf(material),
        signal,
      });
    },
    /*
      助言の下の「相談パネルで続ける」——押したときだけ相談パネルへ渡す。
      **素のエディターを開かない**（作者の報告 2026-10-04。以前は本文を横の列に
      開いて渡し、3列目ができた）。材料（話の題・行番号・一文と前後・指摘）を
      依頼文に入れ、相談の相手（文書とその行）を相談パネルへ直接渡す。
      使うAI・課金の確認は相談と同じ（`WorkChatPanel.askFromOutside` → `ask`）
    */
    consultFinding: async (work, finding) => {
      await consultFindingInChat(work, finding, {
        ...findingMaterialDeps,
        askFromOutside: (question, target) =>
          workChatPanel.askFromOutside(question, target),
      });
    },
    /*
      ［直す］——修正案のある指摘を1手で本文へ当てる（作者の裁定 2026-10-03）。
      当てるのも戻すのも提案パネルの［適用］［戻す］と同じ関数。
      **提案パネルは前へ出さない**（1手で済ませる裁定）
    */
    applyFinding: (work, finding) =>
      applyFindingFromMemo(work, proposalPanel, finding),
    undoFindingFix: (work, finding) =>
      undoFindingFromMemo(work, proposalPanel, finding),
    // シーンメモで見送ったものを、提案の一覧からも下げる（6.96.5）
    noteFindingDismissed: (work, findingId) =>
      proposalPanel.noteFindingDismissed(work, findingId),
    // 事実の照合の［これは意図的］（設計書6.88.8）。提案パネルのボタンと同じ関数
    markFindingIntentional: async (work, finding) =>
      finding.fact
        ? proposalPanel.markIntentional(work, {
            fact: finding.fact,
            filePath: finding.filePath,
            line: finding.line,
            excerpt: finding.original,
            findingId: finding.id,
          })
        : { ok: false, reason: "この指摘は意図的として登録できません。" },
    // 読み間違いの見込みの行の［読みの辞書へ足す］（設計書6.42.5）。押したときだけ辞書へ足す
    addMisreadToDictionary: async (work, finding) =>
      (await import("./features/readingMisread.js")).addMisreadToDictionary(work, finding),
    /*
      人物の重複の候補の知らせの［設定資料パネルで見る］（作者の裁定 2026-10-19 夜。
      設計書6.40.4・6.5.4）。設定資料パネルの登場人物タブの候補の欄で開く。
      まとめる・別人にする操作は設定資料パネルにだけ置く（校正・メモパネルに写さない）
    */
    openMergeCandidates: async (work) => {
      const panel = await openSettingsPanel(context, work, aiRegistry);
      await panel.showMergeCandidates();
    },
    /*
      編集者の提案（作者の指示 2026-11-08「編集からの提案も校正メモにうつしてください」。
      設計書6.96.5）。並べるのは作者モードだけ（編集者モードでは空が返る）。決める道は
      提案パネルのころと同じ `acceptProposal`（校閲中の関門・台帳への追記・送り返し）
    */
    loadEditorProposals: (work) => loadEditorProposalsForMemo(work),
    decideEditorProposal: (work, proposal, decision) =>
      decideEditorProposal(work, proposal, decision),
  };

  /*
    拡張機能ホストの再起動・ウィンドウの再読み込みのあと、画面に残った
    校正・メモパネルを引き取る（作者の裁定 2026-10-15。実機確認リスト 156）。
    口が無いと、残ったパネルの行を押しても誰も受けなかった
  */
  registerSceneMemoPanelRestore(context, sceneMemoDeps, {
    findWorkById: (id) => registry.get(id),
    listWorks: () => registry.list(),
  });

  /*
    校正・メモパネルを、開いている話に連動させる（作者の頼み 2026-12-06「校正メモパネルですが、
    開いたエディターに連動しないですね」。設計書6.40.4）。原稿の画面は activeTextEditor を
    持たないので、原稿エディターの「前に出ている原稿」の知らせから辿る。どの話を出すかは
    core/sceneMemoFollow.ts の1か所が決め、焦点は動かさない
  */
  context.subscriptions.push(
    watchSceneMemoFollow({
      onDidChangeFrontManuscript,
      frontManuscript,
      onDidChangeActiveTextEditor: (listener) => vscode.window.onDidChangeActiveTextEditor(listener),
      findWork: (filePath) => findWorkForPath(registry, filePath),
    })
  );

  const showSceneMemos = async (
    work: WorkEntry,
    filePath?: string,
    preserveFocus = false
  ): Promise<void> => {
    await openSceneMemoPanel(context, work, sceneMemoDeps, {
      ...(filePath ? { filePath } : {}),
      preserveFocus,
    });
  };

  /**
   * その本文が属する作品の、シーンメモのパネルを開く。
   *
   * **作品が分からなければ黙って諦めない。** 押しても何も起きないと、
   * 壊れているのか対象外なのかが作者に伝わらない。
   */
  const showSceneMemosFor = async (filePath: string): Promise<void> => {
    const found = await highlighter.indexFor(filePath);
    if (!found) {
      void vscode.window.showWarningMessage(
        "この原稿が属する作品が分かりませんでした。" +
          "作品として登録されているかご確認ください。"
      );
      return;
    }
    await showSceneMemos(found.work, filePath);
  };

  // 提案パネル（下段・出力やデバッグコンソールと同じ場所）。
  // 誤字脱字検知の結果をここへ表示する。0.22.24から作品ごとに
  // 置き場を分けて持つ。AIは「再チェック」（P-23）が使う。
  // 反映で承認待ちが減ったら、メニューの印を数え直す（0.23.2）。
  // 「飛ぶ」は、原稿エディタで書いていればその画面のまま示す（0.24.7）
  const proposalPanel = new ProposalPanel(
    aiRegistry,
    // 承認待ちを1件反映・見送りしたとき。**開いている設定資料パネルも読み直す**
    // （2026-09-23）——反映で資料が変わり、パネルの「反映待ちの更新が N 件」も
    // 減る。提案パネルは作品を教えてくれないので、開いているものを全部読み直す
    // （開いていなければ何もしない）
    () => {
      refreshActionBadges();
      for (const work of registry.list()) {
        void findOpenSettingsPanel(work.id)?.refreshFromDisk();
      }
    },
    (filePath, line) => manuscriptProvider.revealLine(filePath, line),
    // 開いたときに、溜まっている承認待ちを読み込む（0.45.0）。
    // **登録している作品ぶん見る**——ツリーの印は全作品の合計なので、
    // 表示中の1作品だけ読むと、印と噛み合わないままになる
    async (panel) => {
      for (const work of registry.list()) {
        try {
          await primePendingRecordUpdates(work, panel);
        } catch (error) {
          // 1つの作品が読めなくても、ほかの作品の分は出す。
          // 開いただけの場面なので、ダイアログは出さず記録に残す
          useLogFile(work.folderPath);
          logFailure("承認待ちの読み込みに失敗", {
            作品: work.title,
            詳細: error instanceof Error ? error.message : String(error),
          });
        }
        try {
          // **数日残してある指摘も戻す**（設計書6.96.4）。承認待ちとは
          // 置き場も期限も違うので、片方が読めなくても他方は出す
          await primeSavedFindings(work, panel);
        } catch (error) {
          useLogFile(work.folderPath);
          logFailure("残っている指摘の読み込みに失敗", {
            作品: work.title,
            詳細: error instanceof Error ? error.message : String(error),
          });
        }
        try {
          // **当てたものも読む**（作者の裁定 2026-10-04）。出先で当てた分も、
          // 起こし直す前に当てた分も、折り畳んだ欄から［戻す］で戻せるように
          await primeAppliedFindings(work, panel);
        } catch (error) {
          useLogFile(work.folderPath);
          logFailure("当てた指摘の読み込みに失敗", {
            作品: work.title,
            詳細: error instanceof Error ? error.message : String(error),
          });
        }
        /*
          **編集者の未決の提案は、提案パネルへ戻さない**（作者の指示 2026-11-08）。
          作者モードでは校正・メモパネルに並ぶ（パネルが開くたびに台帳から読む）。
          2026-11-01〜11-07 はここで選び欄へ静かに足していた（`primeEditorProposals`）
        */
        try {
          // **外部AIの台帳の案**（章立て・伏線・予定の段。設計書6.87.24）。
          // 採ったら台帳へ書き、章が変われば作品一覧の折りたたみを作り直す
          await primeLedgerProposals(work, panel, {
            onChaptersChanged: (changed) => treeProvider.refresh(changed.id),
            onPostingChanged: (changed) => treeProvider.refresh(changed.id),
          });
        } catch (error) {
          useLogFile(work.folderPath);
          logFailure("外部AIの台帳の案の読み込みに失敗", {
            作品: work.title,
            詳細: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  );
  // 見張りが本文の変化を知らせたら、提案パネルが照らし直し、校正・メモパネルが読み直す
  // （作者の知らせ 2026-11-27。上の `folderWatchers` が呼ぶ）
  followEdits = (work, changedFiles) =>
    void followManuscriptEdit(
      work,
      {
        // 提案パネルは知らせに乗って届いたファイルだけを照らし直す（動作の高速化、2026-11-27）
        noteManuscriptEdited: (changed, files) => proposalPanel.noteManuscriptEdited(changed, files),
        refreshFindings: refreshSceneMemoFindings,
      },
      changedFiles
    );
  // 自動の同期で編集者の提案が届いたとき、開いている校正・メモパネルを読み直すため
  // （2026-11-08 までは提案パネルの選び欄へ足していた）
  rememberMemoPanelRefresher(refreshSceneMemoFindings);
  // 編集者モードで、同期で届いた作者の採否を二度知らせないための覚え（作者の判断 2026-11-01）
  rememberDecisionMemory(verifiedState(context.globalState));
  // 編集者モードで、「置き場に届きません」を同じ作品で二度知らせないための覚え（設計書5.7.5.4）
  rememberFetchTroubleMemory(verifiedState(context.globalState));
  // 手元のAIの宛先が PC の外のとき、「送る」と答えたホストの覚え（設計書6.78の17）
  rememberLocalAiHostApproval(verifiedState(context.globalState));
  context.subscriptions.push(
    // 下段の面。**既定では出さない**（package.json の `when` が設定
    // `novelai.proposals.showInBottomPanel` を見る）。出したときのために登録は残す
    vscode.window.registerWebviewViewProvider(PROPOSALS_VIEW_ID, proposalPanel, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );
  context.subscriptions.push(
    /*
      **提案パネルを右の列に開く**（作者の指示、2026-09-23）。校正・メモパネルに
      並ばない種類（設定資料の更新・名前の付け替えなど）の結果が届いたときは、
      パネルの中からこのコマンドを呼ぶ（`{ preserveFocus: true }`）。誤字脱字など
      校正・メモパネルに並ぶ種類は、終わったら校正・メモパネルのほうを開く
      （作者の裁定 2026-10-04）。作者が押したときは引数なし＝フォーカスごと移す。
      閉じたあとで開き直す口でもある（下段と違い、閉じたら画面から消える）。
    */
    registerCommand("novelai.openProposals", (options?: { preserveFocus?: boolean }) => {
      proposalPanel.reveal({ preserveFocus: options?.preserveFocus === true });
    })
  );

  /**
   * 検知を走らせる間、提案パネルに進み具合を出す（作者の報告、2026-08-29）。
   *
   * 「下に動いているときのチャンク数がでないですね」——結果が出るのは
   * このパネルなのに、進み具合はステータスバーにしか出ていなかった。
   *
   * **消すのは `finally` に置く。** 中止・失敗のときは結果（`issues`）が
   * 届かないので、画面側の「結果が来たら消す」だけでは足りない。
   * 「3/12」が出たまま残るのが、いちばん困る形である。
   *
   * @param unit 数えているもの。話ごとに送る検知は「話」になる
   * @param run 2つ目の引数 `stage` は、**段が変わる検知**（矛盾検知の検証段）
   *   のための別の札。同じ札の下で分母の違う数を流すと数が戻って見えるので、
   *   段ごとに札と単位を分ける
   */
  async function withPanelProgress<T>(
    work: WorkEntry,
    label: string,
    run: (
      onProgress: (
        done: number,
        total: number,
        skipped?: number,
        remaining?: string
      ) => void,
      stage: (
        stageLabel: string,
        stageUnit: string
      ) => (
        done: number,
        total: number,
        skipped?: number,
        remaining?: string
      ) => void
    ) => Promise<T>,
    unit = "チャンク"
  ): Promise<T> {
    // `skipped` は「処理済みで飛ばした数」。分母がAIへ送る数だけになった
    // 代わりに、飛ばした件数を画面へ添える（作者の指摘、2026-09-06）
    const reporter =
      (stageLabel: string, stageUnit: string) =>
      (done: number, total: number, skipped = 0, remaining = "") =>
        proposalPanel.showRunning(
          work,
          stageLabel,
          done,
          total,
          stageUnit,
          skipped,
          // 残り時間の見当（設計書6.8.19）。まだ言えないうちは空文字
          remaining
        );
    try {
      return await run(reporter(label, unit), reporter);
    } finally {
      proposalPanel.finishRunning();
    }
  }

  // いま開いている画面について相談するパネル（P-21）
  // 相談から標準機能を起動する口（作者の許可、2026-08-15）。
  // **コマンド名を組み立てて executeCommand を呼ばない。** 種別で分岐する
  // ことで、AIが返した文字列がコマンド名になる余地を無くしている
  // 作者のタイプ別の助言方針（設計書6.86）。**`globalState` に置く**——
  // 受容度や自信度は、GitHubで編集部と共有してよい情報ではない
  // **方針が変わったら、そのつど控えを書き直す**（設計書6.86.7）。
  // 控えは `globalStorage` の下に置き、MCP サーバー（VS Code の外）が読む——
  // 書き出さないと、**外部AI経由の相談だけタイプの方針も調子も効かない**
  const advicePolicies = new AdvicePolicyStore(verifiedState(context.globalState), () => {
    void refreshAdviceProfileMirror(
      context,
      advicePolicies,
      registry.list()
    ).catch(() => undefined);
  });
  // 作家タイプ診断（設計書6.90）。**作者ごとに1つ**——段取りや出し先は
  // 作品を変えても大きくは変わらない癖なので、作品ごとに聞き直さない
  // **答えが変わったら控えを書き直す**（2026-09-23）。外部AI経由の相談にも
  // 段取りと直す時期を自動で乗せるため（助言方針の控えと同じ置き場・同じ道）
  const writerProfiles = new WriterProfileStore(verifiedState(context.globalState), () => {
    void refreshWriterProfileMirror(context, writerProfiles).catch(
      () => undefined
    );
  });
  // 作者自身の読者タイプ（設計書6.101）。**作品ではなく作者ごとに1つ**——
  // 「この作品は誰に届けるか」（6.91、作品ごと）とは別物で、
  // こちらは「あなた自身が読者として何を求めるか」である
  const authorReaderTypes = new AuthorReaderTypeStore(verifiedState(context.globalState));

  // 執筆スタイル（6.90）も相談へ渡す。渡すのは段取り（S1）と直す時期（S2）
  // だけで、資料の置き場・出し先は渡さない（作者の裁定、2026-09-14）。
  // ターゲット読者（6.91）は作品ごとのファイルにあるので、パネルが自分で読む
  // バックアップを選ぶ画面が、前に選んだフォルダーを覚えておく先
  // （相談パネルとメニューの取り込みで共有する。`backupPickFolder.ts`）
  initBackupPickFolder(verifiedState(context.globalState));
  const workChatPanel = new WorkChatPanel(registry, aiRegistry, {
    // 「そこを見せて」も本文へ飛ぶ1本の道を通る（`revealLocation.ts`。0.97.8）
    revealInManuscript: (filePath: string, line: number) =>
      manuscriptProvider.revealLine(filePath, line),
    run: async (work, kind, filePath) => {
      // 既にコマンドとして登録されているものへ渡す。
      // **ここで処理を書き直さない。** 二重に持つと、片方だけ直したときに
      // 「メニューからは動くのに相談からは動かない」という食い違いが出る。
      //
      // 検知（誤字脱字・推敲・逸脱・矛盾・表記ゆれ）は 2026-09-06 に
      // ここへ寄せた。
      // それまでは相談側が結果の出し方まで自前で持っており、0.35.1 で
      // 入れた「指摘 N件＝パネルに残る件数」の数え方が届いていなかった
      // ——推敲とプロット逸脱は完了の知らせが出ず、矛盾はマージ・除外の
      // 前の件数を「指摘 N件」と言っていた（設計書6.8.16）
      const command = CHAT_RUN_COMMANDS[kind];
      if (command) {
        // 作品を指定して呼ぶ。引数無しだと作品選択からやり直させてしまう。
        // **相談の対象として印を付ける**（作者の裁定、2026-09-23）——作品を
        // 名指ししたのではなく、相談パネルが対象にしていた作品で走るので、
        // 「以降は訊かない」を覚えていても確認を出す
        const ref: WorkRef = { type: "work", work: markInferredWork(work, "chat") };
        // この話だけの抽出（設計書6.17.2）は、どの話かも渡す。相談の画面が前にあると、
        // 命令の側は前に出ている原稿から話を決められない
        if (isThisEpisodeRun(kind) && filePath) {
          const pick: EpisodeExtractPick = { work: ref.work, episode: { filePath } };
          await vscode.commands.executeCommand(command, pick, { line: lastCaretLineIn(filePath) });
          return;
        }
        await vscode.commands.executeCommand(command, ref);
        return;
      }

      // 以下は、コマンドの側が受け取れない道だけが残る。
      // 未保存のまま読むと、画面と違う本文を検知してしまう。
      // **保存は実行の確認の窓で訊く**（作者の判断 2026-11-02。`features/presave.ts`）
      const presave = preparePresave(work, "誤字脱字の検知");

      // **「いま開いている話だけ」の誤字脱字は、ここに残る。**
      // コマンド（`novelai.checkTyposForFile`）は一覧の節点（`EpisodeNode`）
      // を受け取るので、場所しか持っていない相談パネルからは呼べない。
      // 通知だけは共通の `reportTypoCheckResult` を通す（件数の数え方を
      // 写さないため）
      const result = await withPanelProgress(
        work,
        "誤字脱字を検知",
        (onProgress) =>
          checkTypos(work, aiRegistry, {
            onProgress,
            presave,
            ...(kind === "checkTyposForFile" && filePath
              ? { filePaths: [filePath] }
              : {}),
          })
      );
      // **中止した回に「完了しました」を重ねない**（ノートPCの実機、2026-09-23）。
      // 中止の知らせは `checkTypos` が既に出している
      if (!result || result.cancelled) return;
      const shown = proposalPanel.showResults(work, result.issues);
      reportTypoCheckResult(
        kind === "checkTyposForFile"
          ? `${path.basename(filePath ?? "")} の誤字脱字検知`
          : "誤字脱字検知",
        result,
        shown
      );
    },
    // 相談からの「AIで再読込」（設計書6.31.3）。
    // **設定資料パネルの再読込をそのまま呼ぶ。** ここで処理を書き直すと、
    // 画面のボタンから押したときと結果が食い違う
    reload: async (work, kind, recordId, notes) => {
      const panel = await openSettingsPanel(context, work, aiRegistry);
      await panel.reloadRecordFromChat(kind, recordId, notes);
    },
  }, advicePolicies, writerProfiles, authorReaderTypes, selectedWork);
  // 相談パネルへ落とされたバックアップが、どの作品にも当たらなかったとき
  // （B13）。**メニューの「バックアップから取り込む」と同じ道へ渡す**——
  // 渡さないと、作者に同じファイルをもう一度選び直させることになる
  workChatPanel.setBackupImporter(async (picked) => {
    const { importWorkFromZip } = await import(
      "./features/importWorkFromZip.js"
    );
    await importWorkFromZip(
      registry.list(),
      (folderPath, title, options) =>
        registerFolderAsWork(folderPath, title, options),
      picked
    );
  });
  // 相談パネルへ落とされたバックアップと原稿の違いを、1か所ずつ提案パネルへ
  // 並べる（設計書6.99.7。作者の裁定、2026-09-23）。**提案パネルの実体は
  // ここにしか無い**ので、取り込みの口と同じ形で渡す
  workChatPanel.setBackupProposals((work, proposals) => {
    proposalPanel.showBackupDiffs(work, proposals);
  });
  // 相談パネルから話のファイルを足したあと（バックアップにあって手元に無い話）。
  // **`novelai.addEpisode` と同じ後始末**：一覧を読み直し、執筆量の基準を置き直す
  // （置き直さないと、次に書いた分が「今日 +0字」になって消える。設計書6.3.2）
  workChatPanel.setEpisodesAdded(async (work) => {
    treeProvider.refresh(work.id);
    await progress.rebaseline(work);
    updateStatusBar();
  });
  /*
    画面で指しながらの案内（設計書6.104。第1段）。

    押されたことを拾う口も、コマンド登録の包みに相乗りする形でここで繋ぐ
    ——案内していないあいだは何も起きない。
  */
  const actionSpotlight = createActionSpotlight(mainMenu);
  workChatPanel.setTourSpotlight(actionSpotlight);
  onCommandFinished = (command) => workChatPanel.notifyCommandRun(command);

  /*
    **外部AI（MCP）からの「この項目を光らせて」を拾う**（設計書6.104。
    0.75.6。作者の指示、2026-09-22「内部と外部のAIからメニュー操作して
    2回点滅を出せるようにしてください」）。

    ノックの見張り（6.87.14）と同じ形——別プロセスのMCPサーバーが
    `.aiwriter/history/spotlight.jsonl` へ1行書き、こちらが見張る。
    **光らせるだけで、命令は実行しない。**
  */
  const spotlightRequests = new SpotlightRequestWatcher(
    context,
    () => registry.list(),
    actionSpotlight
  );
  spotlightRequests.refresh();
  context.subscriptions.push(
    spotlightRequests,
    registry.onDidChange(() => spotlightRequests.refresh())
  );

  // 作品を選んでいないときの、選ぶ画面の並び（作者の判断 2026-11-02）
  likelyWorkHints = () => {
    const opened = activeManuscriptUri();
    return {
      manuscriptWorkId: opened
        ? findWorkForPath(registry, fromUri(opened))?.id
        : undefined,
      treeSelectedId: worksView?.selection.find(
        (item): item is WorkNode => item.type === "work"
      )?.work.id,
    };
  };

  // 原稿エディターで前に出た話も、素のエディターと同じように相談の対象にする（設計書6.25.10）
  followChatTarget = (filePath, restored) => {
    const document = vscode.workspace.textDocuments.find((one) => path.isSamePath(fromUri(one.uri), filePath));
    if (!document) return;
    workChatPanel.trackManuscript(document, () => {
      const caret = lastManuscriptCaret();
      return caret && path.isSamePath(caret.filePath, filePath) ? caret.line : undefined;
    }, { restored });
  };
  // 起動の途中で前に出た面の知らせは、上を預ける前に済んでいる
  const manuscriptAtStart = vscode.window.activeTextEditor ? undefined : activeManuscriptTabUri();
  if (manuscriptAtStart) followChatTarget(fromUri(manuscriptAtStart), true);

  context.subscriptions.push(
    workChatPanel,
    vscode.window.registerWebviewViewProvider(WORK_CHAT_VIEW_ID, workChatPanel, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    { dispose: () => { followChatTarget = undefined; } },
    // パネルへフォーカスが移ると activeTextEditor は undefined になるので、
    // 最後に開いていた本文を覚えておく
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      workChatPanel.trackEditor(editor);
    }),
    // アイコンを増やすと、同じ絵柄が並んで何のアイコンか分からなくなる
    // （実機で指摘、2026-08-15）。左サイドバーの中に置き、
    // メニューと本文の右クリックから開く形にした
    registerCommand("novelai.openChat", async (node?: unknown) => {
      /*
        **原稿エディターのキー（Ctrl+Alt+C）からは、その原稿の作品で相談する**
        （設計書6.25.10）。前に出た話は `followChatTarget` が覚えるが、そのあとに
        メニューで別の作品を選んでいることがある
      */
      if (manuscriptKeyFileOf(node) !== undefined) {
        const work = (node as WorkRef).work;
        if (workChatPanel.currentWorkId() !== work.id) {
          await workChatPanel.focusWork(work);
        }
      } else {
        // 呼ぶ前に、今開いている本文を確実に覚えさせる。
        // このコマンド自体はエディターのフォーカスを奪わないが、
        // パネルを開いた時点で activeTextEditor は取れなくなる
        workChatPanel.trackEditor(vscode.window.activeTextEditor);
      }
      /*
        **「他のメニュー非表示」で相談のビューが隠れていれば、先に出し直す**
        （作者の判断 2026-11-01）。隠れたままでは focus が効かず、相談パネルを
        開けない。案内は「左の『AIに相談』を開いて」と言うだけで、隠れたビューは
        作者には開きようがなかった。印を外して全部のメニューを戻す（相談だけを
        残すと、作者が残したメニューまで消える）
      */
      if (chatHiddenBySolo(soloViewNow)) await setSoloView(undefined);
      await vscode.commands.executeCommand(`${WORK_CHAT_VIEW_ID}.focus`);
    }),
    // 本文の領域に大きく開く（作者の要望、2026-08-28）。
    // **横の小さいパネル（novelai.openChat）は残す。** 範囲を選んで聞くときは
    // 本文が見えている必要があり、大きい画面では隠れてしまう
    registerCommand("novelai.openChatPanel", async (node?: unknown) => {
      // 開く前に、今の本文を覚えさせる（`openChat` と同じ理由）
      workChatPanel.trackEditor(vscode.window.activeTextEditor);
      /*
        **作品を渡されたら、その作品で相談する**（作者の判断 2026-11-02）。
        メニューから来たときは選んだ作品なので、もう合っている。違うのは
        右クリックなどで別の作品を指したとき。開く前に合わせるのは、前の作品で
        一瞬描かれないようにするため
      */
      if (isWorkRefArg(node) && workChatPanel.currentWorkId() !== node.work.id) {
        await workChatPanel.focusWork(node.work);
      }
      workChatPanel.openLargePanel();
    }),
    registerCommand("novelai.exitChatFocus", async () => {
      await setChatFocus(false);
    }),
    // 1つのメニューだけを残す（作者の依頼、2026-08-29）。
    // **入口はビューごとに分ける。** 「どのビューを残すか」を後から訊く形にすると、
    // 押したビューを残したいだけなのに選択画面が1枚挟まる
    registerCommand("novelai.soloWorks", () => setSoloView("works")),
    registerCommand("novelai.soloMenu", () => setSoloView("menu")),
    registerCommand("novelai.soloChat", () => setSoloView("chat")),
    registerCommand("novelai.showAllViews", () => setSoloView(undefined))
  );
  // 作品一覧と、3つのパネル（メニュー・提案・AIに相談）を登録し終えた所。ここまでが「画面の登録」（設計書6.107）
  startupTiming.mark("画面の登録");

  /**
   * 相談に集中する表示にする／戻す（設計書6.21.2）。
   *
   * 作品一覧と操作メニューを引っ込め、相談パネルへ場所を譲る。
   * `package.json` のビューの `when` が、この印を見て出し入れする。
   *
   * **戻す口を必ず用意する。** 消えたまま戻し方が分からないと、
   * 拡張機能が壊れたようにしか見えない。相談パネルの見出しに
   * 「作品一覧とメニューの表示」ボタンが出る。
   */
  async function setChatFocus(on: boolean): Promise<void> {
    // 印の名前は `viewVisibility.ts` が持つ。写しを作ると、
    // 起動時に戻すつもりの印と別のものを立ててしまう
    await vscode.commands.executeCommand("setContext", FOCUS_CHAT_KEY, on);
    chatFocusNow = on;
  }

  /**
   * 1つのメニューだけを残して、ほかを引っ込める（作者の依頼、2026-08-29）。
   *
   * 左側には3つのビュー（メニュー・作品一覧・AIに相談）が縦に並ぶ。畳んでも見出しの行は残るので、1つを大きく使いたい
   * ときに邪魔になる。
   *
   * 渡すのは残すビューの短い名前（"menu" | "works" | "chat"）で、
   * `package.json` のビューの `when` がこの印を見て出し入れする。
   * `undefined` を渡すと印が消えて、全部が戻る。
   *
   * **相談に集中する表示（`novelai.focusChat`）とは別に持つ。** どちらも
   * 「ほかを引っ込める」だが、focusChat は相談パネルを開く流れの中で自動的に
   * 掛かるもので、こちらは作者が明示的に選ぶもの。1つの印にまとめると、
   * プロット相談を終えたときに、作者が選んだ表示まで巻き戻ってしまう。
   *
   * **覚えない（globalState へ書かない）。** 閉じた状態のまま再起動すると、
   * 出し方を知らない作者には拡張機能が壊れたようにしか見えない。
   * 起動のたびに全部出るほうが、閉じ込め事故より安い。
   *
   * **覚えないだけでは足りなかった**（作者の報告、2026-09-03）。印を持つのは
   * VS Code側なので、拡張機能ホストだけが再起動すると前の印が残る。
   * 起動時に `resetViewVisibility` で入れ直している。
   */
  async function setSoloView(view: string | undefined): Promise<void> {
    const name = soloViewName(view);
    await vscode.commands.executeCommand("setContext", SOLO_VIEW_KEY, name);
    soloViewNow = name;
  }
  /**
   * いま立てている「1つだけ残す」の印。**`setContext` は書くだけで読み返せない**ので、
   * 相談を開くとき（`novelai.openChat`）に隠れているかを知るため、ここで控える。
   * 起動時は `resetViewVisibility` で印を外しているので、初めは undefined
   */
  let soloViewNow: string | undefined;
  /** いま相談に集中する表示か。光らせる前に、メニューが隠れているかを知るために控える */
  let chatFocusNow = false;

  // ─── AIの独り言（設計書6.21） ───
  const chatter = new ChatterService({
    resolveAi: () => {
      // 独り言は相談パネルへ出るものなので、相談の割当で有料かを見る
      const resolved = aiRegistry.resolve("chat");
      return resolved ? { paid: resolved.provider.isPaid } : undefined;
    },
    panelVisible: () => workChatPanel.isVisible(),
    post: (item, work, filePath) =>
      workChatPanel.postChatter(item, work, filePath),
    summary: async (work) => {
      const summary = await progress.summary(work);
      return summary
        ? {
            today: summary.today,
            written: summary.todayProgress.written,
            streak: summary.streak,
          }
        : undefined;
    },
    // **まだ設定資料へ取り込んでいない話の数**（設計書6.21.1）。
    // 更新時刻だけで見る。中身で比べるには全話をチャンクへ割ることになり、
    // 独り言のために払う費用としては大きすぎる
    unextractedEpisodes: (work) => countUnextractedEpisodes(work),
    counts: () => ({
      pendingUpdates: actionCounts.countOf("pendingUpdates"),
      mergeCandidates: actionCounts.countOf("mergeCandidates"),
    }),
    // **本文を読んだ感想**（設計書6.21.4）。相談パネルへ出るものなので、
    // 割当も相談（`chat`）に相乗りする。有料かどうかは向こうでも見る
    requestComment: (work, manuscriptPath, signal) =>
      requestChatterComment(
        work,
        manuscriptPath,
        () => aiRegistry.resolve("chat"),
        signal
      ),
  });
  chatter.start();
  context.subscriptions.push(chatter);

  // ─── ログの整理（設計書8.3） ───
  // **起動のときに1回だけ。** 書き込みのたびに全体を読み直すと、
  // 抽出のように何十回も書く処理が遅くなる。
  // 失敗しても何も言わない（整理できないことを知らせる必要はない）
  void pruneAllLogs(registry.list()).catch(() => undefined);

  // ─── MCP の束の写しを作り直す（設計書6.87.15） ───
  // **起動のたびに。** 作品へ書いた登録は、版に依らない場所へ写した束を
  // 指している。写さないと、拡張機能を更新したあと作者が「AI用の指示書を
  // 置く」を走らせるまで**古い束が静かに走り続ける**——道が切れるより
  // 気づきにくい。写し直せば更新時刻が変わるので、`mcp/staleness.ts` の
  // 判定2が拾って「開き直してください」と出る。
  // 失敗しても何も言わない（次に指示書を置くときに写し直される）
  void refreshStableBundle(context).catch(() => undefined);

  // ─── 窓の札（MCP の windows.list。作者の依頼 2026-09-22） ───
  // 2台で実機確認をするとき、どの窓がどの版で動いているかを
  // 外のセッションが聞けるように、保管庫へ札を書く。5分ごとに打ち直し、
  // 閉じるときに消す（`deactivate`）。ブラウザ版では書かない（読む相手が居ない）
  const windowCard = startWindowCard(context, {
    // 札の「開いている作品」は登録簿から引く。作品を足し外ししたら書き直す
    listWorks: () => registry.list(),
    onDidChangeWorks: registry.onDidChange,
    // 相談の作品（残課題 R7）。外から「いまどの作品の相談か」を見えるようにする。
    // 相談は選んだ作品で話すので（設計書6.124.5）、書き直すのは作品が替わったときだけ
    chatWorkId: () => workChatPanel.currentWorkId(),
    onDidChangeChatWork: (listener) => selectedWork.onDidChange(() => listener()),
    // 原稿エディターの未送信の状態（作者の裁定 2026-10-01。設計書6.25.9）。
    // 拡張機能ホストが起動し直したあと字が届かなかった件を、外から見えるようにする。
    // 書き直すのは状態が変わったときだけ（札の門が中身の同じ書き込みを止める）
    manuscripts: () =>
      collectManuscriptEditorsCard((filePath) => workOfPath(registry, filePath)),
    onDidChangeManuscripts: onDidChangeManuscriptStatus,
  });
  if (windowCard) {
    // 受け持っていない原稿エディター（起動し直す前の画面）をタブから拾う
    context.subscriptions.push(watchManuscriptTabs());
    context.subscriptions.push(windowCard);
    closeWindowCard = windowCard.close;
  }
  // ─── Rittoku IME へいまの作品を知らせる（設計書6.13.7。作者の答え 2026-11-15） ───
  // ブラウザ版・リモートでは始めない。IME の置き場が無い機械では何も書かない
  imeLink = startImeLink(context, {
    registry,
    state: verifiedState(context.globalState),
    frontManuscript,
    onDidChangeFrontManuscript,
    appVersion: String(context.extension.packageJSON.version ?? ""),
  });
  if (imeLink) closeImeLink = imeLink.close;
  // Rittoku IME の確定の知らせ（設計書6.13.8・6.42.2）。焦点のある原稿エディターで打った
  // 確定だけを、画面の推し量りと同じ照合（名前・別名・名前以外の語）へ渡す。
  // 姓と名をつなぐ照合も同じ。「変換を始めた所の直前の字」はパイプから来ないので渡さない
  startImeCommitLink(context, {
    frontManuscript,
    onCommit: (filePath, reading, text, previous) => {
      offerImeTyping({ source: "pipe", filePath, kana: reading, committed: text, previous });
    },
  });
  // 「よく使う語を選ぶ」を品書きへ出す鍵。出し始める（定数が true）まで立てない
  if (IME_FREQUENT_WORDS_ENABLED) {
    void vscode.commands.executeCommand("setContext", "novelai.imeFrequentWords", true);
  }

  // ─── 学習した文字変換の同期（設計書5.5.23。T0057） ───
  // 対応する Rittoku IME があると分かるまでは、メニューにも出さない。リモートの拡張機能からは手元の IME に届かない
  if (canRunProcesses() && !vscode.env.remoteName) {
    const { ImeWorkLearning } = await import("./features/imeWorkLearning.js");
    const { createWorkLearningEngine } = await import("./features/imeWorkLearningEngine.js");
    const { setWorkLearningHooks } = await import("./features/workLearningHooks.js");
    const learning = new ImeWorkLearning({
      engine: createWorkLearningEngine(),
      state: verifiedState(context.globalState),
      works: () => registry.list().filter((work) => !isDriveDestinationWork(work)),
      token: async (ask) => {
        if (ask) return (await import("./core/gitSetup.js")).ensureGithubAuthToken();
        // 同期の途中でサインインの窓を出さない
        return (await vscode.authentication.getSession("github", ["repo"], { silent: true }))?.accessToken;
      },
    });
    workLearning = learning;
    setWorkLearningHooks(learning);
    const refreshWorkLearning = async (): Promise<void> => {
      const available = await learning.available();
      if (setWorkLearningAvailable(available)) {
        void vscode.commands.executeCommand("setContext", "novelai.imeWorkLearning", available);
        void mainMenu.refresh();
      }
      if (available) await learning.receiveAll();
    };
    const refreshQuietly = (): void =>
      void refreshWorkLearning().catch((error: unknown) =>
        logFailure("学習した文字変換の同期", { 詳細: error instanceof Error ? error.message : String(error) })
      );
    // 取り込み・同期・開いたときの点検で、ほかの端末の分が届いたかもしれない
    const arrived = gitSync.onDidChangeRepositoryContents?.(refreshQuietly);
    if (arrived) context.subscriptions.push(arrived);
    context.subscriptions.push(new vscode.Disposable(() => setWorkLearningHooks(undefined)));
    // 起動の道を塞がない（エンジンの確かめは、プロセスを1つ起こす）
    refreshQuietly();
  }

  // つながりの切れた原稿エディター（拡張機能ホストの起動し直し）を見つけて、
  // ウィンドウの再読み込みを勧める（作者の裁定 2026-10-02。設計書6.25.9）。
  // 札と違ってブラウザ版でも起きうるので、札の有無に関わらず見張る。
  // 起動し直したホストでここまで来ないと働かないので、`package.json` の
  // `activationEvents` に `onStartupFinished` を持つ（後ろの原稿エディターを前に
  // 出しても `onCustomEditor` は開かない。2026-10-10。`activationEvents.test.ts`）
  context.subscriptions.push(
    watchDisconnectedManuscripts((filePath) => workOfPath(registry, filePath))
  );

  // ─── 手元のAIの重複起動の見張り（設計書6.76.1・6.76.2。作者の依頼 2026-09-25） ───
  // 別の窓・開発ホスト・MCP サーバーと、保管庫の札で順番を取る。札が空いて
  // いるのに GPU が忙しければ、管理の外の負荷として警告する。
  // ブラウザ版では動かさない（手元のAIを使わない）
  const localAiGateHandle = startLocalAiGate(context);
  if (localAiGateHandle) context.subscriptions.push(localAiGateHandle);

  // ─── 登録簿の写し（MCP の works.list。作者の承認 2026-09-24） ───
  // 登録簿は globalState にあって外から読めないので、起動時と変わるたびに
  // 保管庫へ写す。**写すだけで、登録簿を書き換える道は作らない**
  const worksSnapshot = startWorksSnapshot(context, {
    listWorks: () => registry.list(),
    onDidChangeWorks: registry.onDidChange,
  });
  if (worksSnapshot) context.subscriptions.push(worksSnapshot);

  // ─── AIの割り当ての写し（MCP の ai.settings。作者の裁定 2026-10-01） ───
  // 既定のAIと機能ごとの割り当ても globalState にあって外から読めないので、
  // 起動時と変わるたびに保管庫へ写す。**写すのはプロバイダとモデルの名前だけ**で、
  // 割り当てを書き換える道は作らない
  const aiAssignmentsSnapshot = startAiAssignmentsSnapshot(context, {
    readSource: () => ({
      defaultProvider: aiRegistry.selectedProviderId,
      defaultModel: aiRegistry.selectedModel,
      assignments: aiRegistry.assignments(),
      features: ASSIGNABLE_FEATURES.map((key) => ({
        key,
        label: ASSIGNABLE_FEATURE_LABELS[key],
      })),
      // MCP の novel.search が索引のモデルと照らす（0.99.19）
      vectorSearch: {
        enabled: isVectorSearchEnabled(),
        model: embeddingModelName(),
        endpoint: vscode.workspace
          .getConfiguration("novelai")
          .get<string>("ollama.endpoint", "http://localhost:11434"),
      },
    }),
    onDidChange: aiRegistry.onDidChangeSelection,
  });
  if (aiAssignmentsSnapshot) context.subscriptions.push(aiAssignmentsSnapshot);

  // ─── 助言方針の控え（設計書6.86.7） ───
  // **取り込んでから書き出す。** 外部AI経由の相談で動いた推定は
  // `globalStorage` の控えにしか無いので、先に取り込まないと次の書き出しで
  // 消える。取り込むのは「控えのほうが新しい」ときだけで、決められない
  // ときは手元（`globalState`）を残す。
  // 失敗しても何も言わない（画面に出すような話ではない。理由はログへ）
  void (async () => {
    await importAdviceProfileMirror(context, advicePolicies, registry.list());
    await refreshAdviceProfileMirror(context, advicePolicies, registry.list());
    // 執筆スタイルも同じ順（取り込んでから書き出す）
    await importWriterProfileMirror(context, writerProfiles);
    await refreshWriterProfileMirror(context, writerProfiles);
  })().catch(() => undefined);

  // ─── ステータスバー（現在開いているファイルの文字数） ───
  // **打鍵が止まってから数える**（作者の報告、2026-09-23「変換時に入力が飛ぶ」）。
  // 打鍵・カーソル移動の知らせは向こうで受ける。ここから呼ぶのは、保存や設定の
  // 変更のような打鍵でない知らせだけで、それはすぐ数え直す
  const charCountBar = new CharCountStatusBar({
    findWork: (filePath) => findWorkForPath(registry, filePath),
    summary: (work) => progress.summary(work),
    // 種類の目安（設計書6.109.7）。原稿エディタの字数と同じ部品で出す。
    // 種類は作品ごとに覚えてあるので、打鍵のたびに設定ファイルは読まない
    kindOf: (work) => readWorkKind(work),
  });
  context.subscriptions.push(charCountBar);
  const updateStatusBar = (): void => charCountBar.refreshNow();

  context.subscriptions.push(
    // **数え方の設定を変えたら、その場で反映する。** これまで受け口が
    // 無く、ファイルを開き直すまで古い数字のままだった（2026-08-21）
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!needsRedraw(event)) return;
      updateStatusBar();
      // ルビの扱いは走査のときに効くので、変わったら読み直す。
      // 純／総の切り替えは両方を数えてあるので、描き直すだけでよい
      if (needsRescan(event)) {
        treeProvider.refresh();
      } else {
        treeProvider.redraw();
      }
      // 執筆統計の「話ごとの文字数」も同じ数え方に従う（J1）。開いていれば描き直す
      void refreshOpenWritingStatsPanels(registry.list(), deviceId).catch(
        (error: unknown) =>
          logFailure("数え方の変更：執筆統計を描き直せなかった", {
            詳細: error instanceof Error ? error.message : String(error),
          })
      );
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      updateStatusBar();
      // 閉じていないメモの囲み（<!-- だけで --> が無い）を、同じ場所では1回だけ知らせる（設計書6.40.8）
      void noticeUnclosedMemoComment(registry.list(), document).catch((error: unknown) =>
        logFailure("保存：メモの囲みの確かめ", {
          詳細: error instanceof Error ? error.message : String(error),
        })
      );
      // 作品の設定（.aiwriter/config.json）を手で直したら、種類を読み直す
      // （設計書6.109。覚えているのは設定ファイルに書かれた分だけ）
      if (path.basename(document.fileName).toLowerCase() === "config.json") {
        invalidateWorkKind();
        // メモの印も読み直し、開いている原稿の付箋の色と字数を出し直す（設計書6.40.8）
        void refreshManuscriptMemoMarkers();
        // メニューの種類の絞り込みも読み直す（設計書6.109.7）
        void mainMenu.refresh();
      }
      // プロットを書き換えたら形式を読み直す。作者が「## 形式」を
      // 直したのに一覧が「第3話」のままでは、直った気がしない
      if (path.basename(document.fileName).toLowerCase() === "plot.md") {
        invalidateWorkFormat();
        // メニューも、タイプで絞ったものを並べ直す（設計書6.70.1）。
        // 忘れると、タイプを変えたのに前のタイプの並びが残る
        void mainMenu.refresh();
        // 「主要登場人物」に書き足した人を、設定資料の更新案として積む
        // （設計書6.4.9）。**台帳へは書かない**——承認待ちに積むだけで、
        // 反映は作者が「更新分を反映」で承認したときに起きる。
        // **こちらが自分で保存したとき（プロットモードの［入れる］）は走らせない**
        // （`consumeOwnPlotSave` の説明。案はもう［入れる］が置いている）
        if (!consumeOwnPlotSave(fromUri(document.uri), document.getText())) {
          void syncPlotCharactersOnSave(fromUri(document.uri));
        }
      }
      // **保存したファイルの作品だけを読み直す**（0.105.2）。これまでは何を保存しても
      // 全作品を読み直し、そのあいだ作品一覧の右クリックに行が渡らなかった
      // （`WorkTreeProvider.refresh` の説明）。作品の外のファイルなら何もしない
      treeProvider.refreshForFile(fromUri(document.uri));
      // 「直前にどの環境で書いていたか」を残す（設計書5.5.2）。
      // 開いただけでは書かない。何も書いていないのに作業ツリーが汚れ、
      // 未コミットの変更を理由に取り込みが止まるようになるため
      void recordEditedSession(fromUri(document.uri));
      // 保存した瞬間が、書いた量を数えられる唯一の機会である（設計書6.3）
      void recordWritingProgress(fromUri(document.uri));
      // 付箋を書き足したり消したりしたのは、保存で初めてディスクに残る。
      // **開いているパネルだけ**が読み直す（設計書6.40.4）
      void refreshSceneMemos(fromUri(document.uri));
      // プロットと単話プロットの保存で、プロットモードの目次と印を
      // 作り直す（設計書6.4.8。開き直さなくても追いつくようにする）
      void refreshPlotMode(fromUri(document.uri));
    })
  );
  updateStatusBar();

  /**
   * 話を開いたときの字数を、その日のその話の数え始めに置く（作者の答え、2026-11-12）。
   *
   * **「開いた」は VS Code が文書を読み込んだとき**（`onDidOpenTextDocument`）で捉える。
   * 原稿エディターもふつうのエディターも同じ文書を開くので、1か所で両方に効き、
   * 起動時に復元された文書は下の「いま開いている分」の走査で拾う。
   * 保存の受け口で起点を置くと、Ctrl+S が本体の保存と原稿エディターの［保存］の
   * 両方を走らせる順番しだいで起点が1字ずれた（0.148.6）。
   * 作品の外のファイル・話でないファイルには置かない（`recordWritingProgress` と同じ条件）。
   */
  const noteDocumentOpened = (document: vscode.TextDocument): void => {
    if (["git", "gitfs", "output", "untitled"].includes(document.uri.scheme)) return;
    const filePath = fromUri(document.uri);
    const ext = path.extname(filePath).toLowerCase();
    if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) return;
    const work = findWorkForPath(registry, filePath);
    if (!work) return;
    void progress.noteOpened(work, filePath);
  };
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(noteDocumentOpened)
  );
  for (const document of vscode.workspace.textDocuments) noteDocumentOpened(document);
  // 開いたまま日付をまたいだら、日付が変わったときの字数を新しい日の起点にする。
  // 日付の境目は執筆統計と同じ決まり（`boundaryHour`）。1分ごとに見れば足りる
  let lastDayKey = statsDayKey(new Date(), boundaryHour());
  const dayWatch = setInterval(() => {
    const day = statsDayKey(new Date(), boundaryHour());
    if (day === lastDayKey) return;
    lastDayKey = day;
    for (const document of vscode.workspace.textDocuments) noteDocumentOpened(document);
  }, 60_000);
  context.subscriptions.push({ dispose: () => clearInterval(dayWatch) });

  /**
   * 保存された本文の作品で、前回からの増減をその日の執筆量として記録する。
   *
   * 記録し終えてからステータスバーを出し直す。保存した直後に
   * 「今日 +0字」のままだと、書いたのに数えられていないように見える。
   */
  async function recordWritingProgress(filePath: string): Promise<void> {
    const ext = path.extname(filePath).toLowerCase();
    if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) return;
    const work = findWorkForPath(registry, filePath);
    if (!work) return;
    // 保存を「手を動かした」印として独り言へ渡す。
    // 書いている最中に話しかけないための基準になる
    chatter.noteEdit(work, filePath);
    const outcome = await progress.record(work);
    // **記録し終えてから、届いたかを見る**（設計書6.3.8）。下の2つの
    // 描き直し（原稿エディタの字数・執筆統計）より先に済ませ、その描き直しで祝いを出す
    const achieved = outcome ? await celebrations.afterSave(work, outcome) : [];
    updateStatusBar();
    // **記録し終えてから、原稿エディタの字数を測り直す**（作者の指示、
    // 2026-08-29）。先に読むと「今日 +◯字」が保存1回ぶん古いままになる
    // 目標に届いたら、**開いている原稿すべて**に一言を出す（2026-09-25）。
    // 保存した原稿だけだと、先に開いてあった別の話には一言が出なかった
    if (achieved.length > 0) {
      refreshAllManuscriptCounts();
    } else {
      refreshManuscriptCounts(filePath);
    }
    await refreshWritingStatsPanel(work, deviceId);
    await refreshAllWorksWritingStatsPanel(registry, deviceId);
  }

  /**
   * 保存された plot.md の「主要登場人物」を、更新案として積む（設計書6.4.9）。
   *
   * **前回と同じ内容なら何もしないし、何も言わない。** 保存のたびに同じ
   * 提案が積まれる画面にしない。失敗しても保存の流れを止めない
   * （書いている手を、資料の都合で止めない）。
   */
  async function syncPlotCharactersOnSave(filePath: string): Promise<void> {
    const work = findWorkForPath(registry, filePath);
    if (!work) return;
    try {
      await syncPlotCharacters(work);
    } catch (error) {
      workLog(work.folderPath).failure("プロットからの人物反映に失敗", {
        作品: work.title,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** 保存された本文が属する作品に、この環境の編集記録を残す */
  async function recordEditedSession(filePath: string): Promise<void> {
    const ext = path.extname(filePath).toLowerCase();
    if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(ext)) return;
    const work = findWorkForPath(registry, filePath);
    if (!work) return;
    try {
      await new SessionStore(work, deviceId).record(filePath);
    } catch (error) {
      // 記録できなくても執筆は続けられる。黙って諦めずログには残す
      workLog(work.folderPath).failure("最終編集環境の記録に失敗", {
        作品: work.title,
        詳細: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 別の環境が最近書いていたら知らせる（設計書5.5.2）。
   *
   * ロックはしない。同一人物なので、知らせれば本人が判断できる。
   * 作品ごとに1回だけ出す。開くたびに出ると読まれなくなる。
   */
  const sessionNotified = new Set<string>();
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(async (editor) => {
      if (!editor) return;
      const work = findWorkForPath(registry, fromUri(editor.document.uri));
      if (!work || sessionNotified.has(work.id)) return;
      sessionNotified.add(work.id);

      const other = await new SessionStore(work, deviceId).newerElsewhere();
      if (!other) return;
      vscode.window.showInformationMessage(
        `「${work.title}」を${describeOtherDeviceSession(other)}` +
          "取り込み忘れがないか確認してください。"
      );
    })
  );

  // ─── コマンド ───

  /**
   * 場所を1つ受け取って、作品として登録する。
   *
   * **入口が違っても、ここから先は同じ道を通す。** 「フォルダから追加」と
   * 「GitHubから追加」（ブラウザ版）は場所の決め方が違うだけで、書庫の
   * 見分け方も、登録後の集計も同じでよい。分けて書くと、片方だけ直る
   * （実際、登録後の集計を囲む修正は片方にしか入っていなかった）。
   */
  async function registerFolderAsWork(
    folderPath: string,
    /**
     * 作品名。渡されなければ作者に入力してもらう。
     *
     * **ブラウザ版の実動テスト（`npm run test:web`）が通るための口**
     * （設計書5.8.13）。入力画面は誰も押せないので、テストからは名前を
     * 添えて呼ぶ。作者が押したときは `undefined` のままで、これまでと
     * 同じ画面が出る
     */
    givenTitle?: string,
    /**
     * 呼び出し側が知っていること。
     *
     * **自分で作った作品フォルダーを登録するとき**（ZIPからの取り込み）は
     * `knownSingleWork` を立てる。渡さなければこれまでどおり、書庫かどうかを
     * 中身から見分ける
     */
    options: CollectionOptions = {},
    /** 登録した作品を、選んだ作品にするか（作者が押して追加した道だけ） */
    select = true
  ): Promise<WorkEntry | undefined> {
    // **書庫かもしれない。** 中に作品フォルダーが並んでいたら、
    // まとめて登録する（設計書5.7）。作品そのものならこれまで通り進む。
    // ただし呼び出し側が1作品だと知っているときは、訊かずに進む
    const collection = await tryRegisterAsCollection(
      registry,
      folderPath,
      options
    );
    if (collection.handled) {
      if (collection.added.length > 0) {
        if (select) selectAddedWork(collection.added);
        treeProvider.refreshRoot();
        highlighter.invalidate();
      }
      return undefined;
    }

    const defaultTitle = path.basename(folderPath);
    const title =
      givenTitle ??
      (await askText({
        prompt: "作品名を入力してください",
        value: defaultTitle,
        validateInput: (v) =>
          v.trim().length === 0 ? "作品名を入力してください" : null,
      }));
    if (title === undefined) return undefined;

    let entry: WorkEntry | undefined;
    try {
      entry = await registry.addExisting(folderPath, title.trim());
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await vscode.window.showErrorMessage(
        `作品フォルダを登録できませんでした。登録状態は変更されていません。\n${detail}`
      );
      return undefined;
    }
    if (!entry) return undefined;
    if (select) selectAddedWork([entry]);

    // **登録はもう済んでいる。** ここから先（文字数の集計）で失敗しても、
    // 一覧の更新まで巻き添えにしない。以前は `scanWork` を囲っておらず、
    // 集計で落ちると**登録できているのに画面が何も変わらなかった**
    // （2026-08-22、作者の環境で判明）
    try {
      const result = await scanWork(entry);
      // **数えなかったファイルがあれば一言添える**（0.81.1）。README などを
      // 黙って外すと、作者の思う話数と違ったときに確かめようがない
      const skipped = describeSkippedFiles(result);
      vscode.window.showInformationMessage(
        `「${entry.title}」を登録しました（${result.stats.fileCount}ファイル / ${formatCount(
          result.stats.totals.net
        )}字）${skipped ? `。${skipped}` : ""}`
      );
    } catch (error) {
      workLog(entry.folderPath).failure("登録後の集計", {
        作品: entry.title,
        詳細: error instanceof Error ? error.message : String(error),
      });
      vscode.window.showInformationMessage(
        `「${entry.title}」を登録しました（文字数の集計は後で行います）。`
      );
    }
    treeProvider.refresh(entry.id);
    highlighter.invalidate();

    /*
      **2作目を書庫の外へ登録したときだけ、1度だけ、まとめるかを訊く**
      （設計書6.97.3）。判断は `core/libraryHome.ts` にあるので、ここでは
      登録が済んだことだけを伝える。1作目・3作目以降・すでに同じ書庫の中、
      のいずれかなら、この呼び出しは何もせずに戻る。

      **登録の終わりを、この案内で待たせない**（`firstRun.ts` と同じ形）。
      ボタンの付いた案内は押されるまで消えないので、await すると
      「登録できた」が返るのがそこまで遅れる——ブラウザ版の実動テスト
      （画面を押せない）が止まってしまう。失敗はログへ残すだけにして、
      登録そのものは巻き添えにしない
    */
    const registered = registry.list();
    const added = entry;
    void (async () => {
      try {
        const { offerLibraryMergeInVsCode } = await import(
          "./features/offerLibraryMerge.js"
        );
        await offerLibraryMergeInVsCode(context, registered, added);
      } catch (error) {
        logFailure("書庫へまとめる案内", {
          詳細: error instanceof Error ? error.message : String(error),
        });
      }
      /*
        **書庫に作品が並んだときだけ、1度だけ、シリーズをつなぐかを訊く**
        （設計書6.95.4）。まとめる案内の**あと**に置くのは、2つの案内が
        同時に出ると、どちらに答えたのか分からなくなるためである。
        書庫の外の2作目なら上が出て、こちらは（隣が無いので）何もしない。
      */
      try {
        const { offerSeriesLinkInVsCode } = await import(
          "./features/offerSeriesLink.js"
        );
        await offerSeriesLinkInVsCode(context, registered, added);
      } catch (error) {
        logFailure("シリーズをつなぐ案内", {
          詳細: error instanceof Error ? error.message : String(error),
        });
      }
    })();
    return entry;
  }

  /**
   * 新しく作った作品フォルダーを登録簿へ足す。
   *
   * 登録簿へ書いても残らなければ `add` が投げる（設計書5.7.8。0.97.3）。
   * フォルダーはもうできているので、「フォルダー登録」で選び直せば登録できる
   * ことを添えて知らせる（黙って消えるより、やり直せる形にする）。
   */
  async function addCreatedWork(
    folderPath: string,
    title: string
  ): Promise<WorkEntry | undefined> {
    try {
      return await registry.add(folderPath, title);
    } catch (error) {
      vscode.window.showErrorMessage(
        `作品フォルダは作りましたが、登録できませんでした。` +
          `「フォルダー登録」で「${folderPath}」を選ぶと登録できます。\n` +
          (error instanceof Error ? error.message : String(error))
      );
      return undefined;
    }
  }

  context.subscriptions.push(
    registerCommand("novelai.addWork", async (argument?: unknown) => {
      // **場所と作品名を引数で渡せる**（設計書5.8.13）。ブラウザ版の実動テスト
      // （`npm run test:web`）は画面を押せないので、選択画面と入力画面を
      // 飛ばす道が要る。作者が押したときは引数が無く、これまで通り画面が出る
      const given = parseAddWorkArgument(argument);
      // 窓は書庫から開く（作品の `設定` の中など、最後に使った場所から
      // 始めない。2026-09-23 の実機確認）
      const folderPath =
        given?.folderPath ??
        (await pickExistingWorkFolder({ works: registry.list() }));
      // **フォルダー選びを閉じたら「取りやめ」と名乗る**（設計書6.104）。
      // 黙って戻ると、画面の案内が済んだものとして次の段へ行く
      if (!folderPath) return CHECK_CANCELLED;
      // 登録できた作品を返す。呼んだ側（テスト）が結果を確かめられる。
      // **ここは形を変えない**——ブラウザ版の実動テストが作品を受け取る。
      // `undefined` のときは「書庫としてまとめて登録した（成功）」と
      // 「作品名を閉じた（取りやめ）」が混ざっており、見分けが付かない
      return await registerFolderAsWork(folderPath, given?.title);
    })
  );

  /*
    **書庫にあるのに登録されていない作品を拾う**（設計書6.97・5.7.3）。

    OSのフォルダー選びを通さない道である。書庫の場所は登録済み作品から
    割り出せるので、作者に選ばせる必要が無い。「フォルダから追加」は
    **書庫の外**から入れる道として残してある。
  */
  context.subscriptions.push(
    registerCommand("novelai.collectUnregisteredWorks", async () => {
      const { collectUnregisteredWorks } = await import(
        "./features/collectUnregisteredWorks.js"
      );
      await collectUnregisteredWorks(registry, (added) => {
        selectAddedWork(added);
        treeProvider.refreshRoot();
        highlighter.invalidate();
      });
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.importWorkFromZip", async () => {
      // **登録は「フォルダから追加」と同じ道を通す。** 取り込み側は
      // 場所と題を決めるところまでで、そこから先（集計・一覧の更新）は
      // 写さない（設計書6.99）。**書庫の見分けだけは通らない**——
      // その作品フォルダーを作ったのは取り込み自身なので、
      // 「書庫かもしれない」と訊く相手がいない（6.99）
      const { importWorkFromZip } = await import(
        "./features/importWorkFromZip.js"
      );
      await importWorkFromZip(registry.list(), (folderPath, title, options) =>
        registerFolderAsWork(folderPath, title, options)
      );
    })
  );

  /*
    「未登録の自分の作品」の枠の右クリック（作者の指示 2026-11-01。設計書6.99.8）。
    枠から呼ばれたときだけ動く（コマンドパレットには出していない）
  */
  /*
    「ほかの機械の作品」の行の右クリックとインラインのボタン（設計書5.5.11.1）。
    行から呼ばれたときだけ動く（コマンドパレットには出していない）
  */
  const otherMachineWorkOf = (node: unknown): OtherMachineWorkNode | undefined => {
    if (!canRunProcesses()) {
      void vscode.window.showWarningMessage(describeProcessesBlocked("novelai.cloneSyncedWork"));
      return undefined;
    }
    if (node instanceof OtherMachineWorkNode) return node;
    void vscode.window.showInformationMessage(
      keysForHost("作品一覧の「ほかの機械の作品」の行を右クリックしてお使いください。")
    );
    return undefined;
  };
  context.subscriptions.push(
    registerCommand("novelai.cloneSyncedWork", async (node?: unknown) => {
      const row = otherMachineWorkOf(node);
      if (!row) return;
      const { addWorkFromGithub } = await import("./features/addWorkFromGithub.js");
      const entries = await addWorkFromGithub(registry, { url: row.work.remoteUrl });
      if (entries.length === 0) return;
      selectAddedWork(entries);
      // 登録で一覧の読み直しが走り、取り寄せた作品の行は「ほかの機械の作品」から消える
      treeProvider.refreshRoot();
      highlighter.invalidate();
    }),
    registerCommand("novelai.forgetSyncedWork", async (node?: unknown) => {
      const row = otherMachineWorkOf(node);
      if (row) await syncedWorks?.forget(row.work);
    })
  );

  const frameOf = (node: unknown): OwnWorkFrameNode | undefined => {
    if (node instanceof OwnWorkFrameNode) return node;
    void vscode.window.showInformationMessage(
      keysForHost("作品一覧の「未登録の自分の作品」の枠を右クリックしてお使いください。")
    );
    return undefined;
  };
  context.subscriptions.push(
    registerCommand("novelai.fetchOwnWorkBackup", async (node?: unknown) => {
      const frame = frameOf(node);
      if (frame) await ownWorks.fetchBackup(frame.entry);
    }),
    registerCommand("novelai.importOwnWorkBackupFile", async (node?: unknown) => {
      const frame = frameOf(node);
      if (frame) await ownWorks.importFromPicker(frame.entry);
    }),
    registerCommand("novelai.hideOwnWork", async (node?: unknown) => {
      const frame = frameOf(node);
      if (frame) await ownWorks.hide(frame.entry);
    }),
    // 見出しの右クリック。登録済みの作品は戻しても枠に出ないので並べない
    registerCommand("novelai.restoreHiddenOwnWorks", async () => {
      await ownWorks.restoreHidden(await treeProvider.registeredOwnWorkKeys());
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.createWork", async () => {
      // **取りやめ・失敗・完走をそのまま通す**（設計書6.104）
      return await createNewWork();
    }),
    /*
      作品一覧の書庫の行の右クリック［新規作品］（設計書6.97.9）。**押した書庫に作る**
      ——置き場は訊かず、名前と種類の窓だけを出す。行が渡らなかったとき（描き直しの
      隙間。`core/treeMenuLog.ts`）は、上の［新規作品を作成］と同じ道で置き場から決める
    */
    registerCommand("novelai.createWorkInLibrary", async (node?: unknown) => {
      const { libraryHomeFromNode } = await import("./features/newWorkHome.js");
      return await createNewWork(undefined, { step: "create" }, libraryHomeFromNode(node));
    })
  );

  // 操作メニューからは始め方を選んだ状態で入る。
  // 「プロット起点」を押した作者には、プロットを用意して開く（既定の「本文から」にしない）
  context.subscriptions.push(
    registerCommand("novelai.createWorkWithPlot", async () => {
      return await createNewWork("plot");
    }),
    registerCommand(
      "novelai.createWorkFromManuscript",
      async () => {
        return await createNewWork("manuscript");
      }
    )
  );

  /**
   * 新規作品を作る（設計書6.97.9）。
   *
   * **訊くのは、置き場（書庫が分かれているときだけ）と、名前と種類の1つの窓だけ。**
   * 形式は「いまは決めない」、始め方は「本文から書き始める」で作る——どちらもあとで
   * 変えられる（「形式・ジャンル」、「プロット自力作成」）。前は作品名・種類・形式・
   * 始め方と窓が続き（最大5回）、作者から「複雑です」と言われた（2026-12-13）。
   *
   * @param mode 始め方。渡されたらそれで作る（詳細メニューの「プロット起点」「本文起点」）
   */
  async function createNewWork(
    mode?: WorkStartMode,
    /**
     * 先に聞き取ってある答え（Claude Code からの依頼。設計書6.87.18）。
     * **答えのある問いは訊き直さない**——受け口の確認に全部並べて、作者が
     * 「始める」を押している。名前と種類の片方だけなら、もう片方を窓で訊く。
     * 形式・始め方の答えがあれば、既定の代わりにそれで作る
     */
    preset: SetupRequest = { step: "create" },
    /** 置き場が決まっていれば（作品一覧の書庫の行の右クリック）、置き場を訊かない */
    fixedHome?: NewWorkHome
  ): Promise<CheckCommandOutcome> {
    /*
      **行き先は書庫にする**（設計書6.97.2）。「書庫を作りますか」とは
      訊かない——初めて使う人は、書庫が何の役に立つのかをまだ知らない。
      すでに書庫があれば訊かずにそこへ入れ、分かれているときだけ訊く。
      決まった行き先は、下の窓の題に一行で添える。

      ブラウザ版でフォルダーを選ぶ道（開いているフォルダーから選ぶ。
      設計書5.8.8）は、この中の `pickFolder` がこれまでどおり受け持つ。
    */
    let home = fixedHome;
    if (!home) {
      const { resolveNewWorkHome } = await import("./features/newWorkHome.js");
      home = await resolveNewWorkHome(registry.list());
    }
    if (!home) return CHECK_CANCELLED;
    const parentPath = home.folderPath;

    /*
      **名前と種類は、フォルダーを作る前に1つの窓で訊く**（作ったあとで取り消されると、
      中身の無い作品フォルダーだけが残る）。依頼に両方あれば窓を出さない。
      同じ名前がもうあれば作る処理（`scaffoldWorkFolder`）が書かずに断る
    */
    let title = preset.title?.trim();
    let kind = preset.kind;
    if (title === undefined || title.length === 0 || kind === undefined) {
      const answer = await askNewWork({
        note: home.note,
        placeName: path.basename(parentPath),
        existingNames: await readFolderNames(parentPath),
        initialTitle: title,
        fixedKind: kind,
      });
      if (!answer) return CHECK_CANCELLED;
      title = answer.title;
      kind = answer.kind;
    }

    // 形式は既定で「いまは決めない」（`設定/plot.md` を作らない。あとで「形式・ジャンル」）
    const workType = presetWorkType(preset) ?? "unset";
    const format =
      workType === "unset" ? undefined : (workType.key as WorkFormatKey);

    /*
      **始め方は既定で「本文から書き始める」**（第1話を作って開く）。プロットは
      あとから「プロット自力作成」で足せる。詳細メニューの「プロット起点」と
      依頼の答えは、渡された始め方で作る。
      **創作メモ集はいつも本文（メモ）から**（設計書6.70）。プロットの無い形式なので、
      最初のメモ（無題.md）を開く。
    */
    const startMode: WorkStartMode = skipsStartModeQuestion(format)
      ? "manuscript"
      : (mode ?? preset.start ?? "manuscript");

    const folderPath = path.join(parentPath, title.trim());
    try {
      await scaffoldWorkFolder(folderPath, title.trim(), {
        withPlot: startMode === "plot",
        // 種類は作品の設定（.aiwriter/config.json）へ書く（設計書6.109）。
        // プロットの書き出しの見出しも種類で変わる
        kind,
      });
    } catch (e) {
      vscode.window.showErrorMessage(
        `作品フォルダの作成に失敗しました: ${String(e)}`
      );
      // **取りやめではなく失敗である。** 作者は押しており、止めたのは
      // こちらの都合なので、そう名乗る（まとめ実行は失敗では止まらない）
      return CHECK_FAILED;
    }

    const entry = await addCreatedWork(folderPath, title.trim());
    if (!entry) return CHECK_FAILED;
    selectAddedWork([entry]);

    /*
      **タイプの在り処はプロットの `## 形式` ひとつ**（設計書6.4.5・6.70）。

      `.aiwriter/config.json` にも持たせると二重管理になり、作者が
      プロットを書き換えたときにどちらが本当か分からなくなる。
      「本文から書き始める」を選んだ作品でも、タイプを決めたなら
      そのためだけに `設定/plot.md` を作る（決めなければ作らない）。
      **書くのは「形式」の節だけ**——`updatePlotMarkdown` は頼まれた節しか
      書かないので、創作メモ集にプロットの見出し一式が並ぶことはない。
    */
    if (workType !== "unset") {
      try {
        await writePlotSections(entry, { format: workType.label });
        invalidateWorkFormat(entry.id);
      } catch (e) {
        // タイプを書けなくても作品は作れている。**作業を止めない**
        vscode.window.showWarningMessage(
          `作品タイプをプロットに保存できませんでした（${String(e)}）。` +
            // メニューの名前と揃える（`actionTree.ts` の label）。
            // 画面の案内が、実際に押す項目と違う名前を言わないように
            "「形式・ジャンル」からやり直せます。"
        );
      }
    }

    treeProvider.refresh(entry.id);
    if (startMode === "plot") {
      await openPlotFile(entry);
      await startPlotAdvice(entry);
    } else {
      // 空の第1話を作ったら、執筆量の基準を置き直す（設計書6.3.2）。
      // **置き直さないと、作者が書いて最初に保存した分が消える**
      await createFirstEpisodeFile(
        entry,
        (work) => progress.rebaseline(work),
        format,
        kind
      );
    }
    return CHECK_COMPLETED;
  }

  /**
   * 新しい作品のプロット相談を始める（設計書6.21.2）。
   *
   * **プロットから始めるときだけ出す。** 「本文から書き始める」を選んだ作者は
   * 先に書きたいのであって、相談したいわけではない。
   *
   * 相談パネルへ場所を譲るため、作品一覧と操作メニューを引っ込める。
   * 白紙のプロットと相談窓を並べたいところなので、
   * 左側に一覧が3つ並んでいると相談窓が数行しか見えない。
   */
  async function startPlotAdvice(work: WorkEntry): Promise<void> {
    await setChatFocus(true);
    await vscode.commands.executeCommand(`${WORK_CHAT_VIEW_ID}.focus`);
    await workChatPanel.startPlotAdvice(work);
    // プロットを書く場所へ戻す。相談窓に居座ると、
    // 話を聞いたあとに書き始められない
    await openPlotFile(work);
  }

  /*
    公募の一覧（設計書6.3.6.1）。取り込んだ一覧は**この端末の置き場**（globalState）に
    持ち、作品へは応募先に選んだ1件だけを書く。作品目標設定と、ヘルパーからの
    呼び出し（下の読者の反応の受け口と同じ URI の受け口）の両方から使う。
  */
  const contestDeps: ContestImportDeps = {
    memory: verifiedState(context.globalState),
    listWorks: () => registry.list(),
    afterSave: (work) => refreshWritingStatsPanel(work, deviceId),
  };

  context.subscriptions.push(
    registerCommand(
      "novelai.createPlot",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await openPlotFile(work);
      }
    ),
    // プロットモード（設計書6.4.8）。**左に plot.md、右に作業パネル**。
    // パネルは読むだけ＋既存の操作の呼び出しだけで、書き込みの道は増やさない
    registerCommand(
      "novelai.openPlotMode",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        // AIを渡すのは「名前の候補を出す」（P-45）のため
        await openPlotMode(context, work, aiRegistry);
      }
    ),
    // 対話でプロットを作る（設計書6.4.7。0.86.2 で問答に作り直した）。
    // **作者の着想から、AIが1点ずつ候補を添えて尋ねる。決めるのは作者**
    registerCommand(
      "novelai.plotInterview",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        await workChatPanel.startPlotInterview(work);
        return CHECK_COMPLETED;
      }
    ),
    registerCommand(
      "novelai.setPlotBasics",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        await setPlotBasics(work);
        /*
          **ここが「作品タイプを後から変える」入口である**（設計書6.70）。

          書き換えたのはプロットのファイルそのものなので、保存の合図
          （`onDidSaveTextDocument`）は流れてこない。覚えている形式を
          捨てないと、一覧の見出しも右クリックもメニューも前のタイプの
          ままで、**変えたのに何も起きていないように見える。**
        */
        invalidateWorkFormat(work.id);
        treeProvider.refresh(work.id);
        void mainMenu.refresh();
        return CHECK_COMPLETED;
      }
    ),
    registerCommand(
      "novelai.setMemoMarkers",
      async (node?: WorkNode) => {
        // 作品の右クリックからなら、その作品（訊かない）。ほかの道からは作品を選ぶ
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        /*
          **メモの印を作品ごとに選ぶ入口**（設計書6.40.8）。本文は書き換えない。
          変わるのはどの行をメモと読むかなので、字数（一覧・状態バー）と開いている原稿の
          付箋の色をその場で出し直す
        */
        const changed = await setMemoMarkers(work);
        if (!changed) return CHECK_CANCELLED;
        treeProvider.refresh(work.id);
        updateStatusBar();
        await refreshManuscriptMemoMarkers();
        await refreshWritingStatsPanel(work, deviceId);
        return CHECK_COMPLETED;
      }
    ),
    registerCommand(
      "novelai.setNoteWork",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        // メニューから外した（台帳 D0286）。キー割り当てとパレットから呼ばれたら、いまの画面と替え方を示すだけ
        await explainManuscriptFace(work);
        return CHECK_COMPLETED;
      }
    ),
    registerCommand(
      "novelai.setWorkKind",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        /*
          **作品の種類をあとから変える入口**（設計書6.109）。本文は書き換えない。
          覚えている種類は書いた側（`writeWorkKind`）が捨てている。一覧は
          開く向き（台本だけ縦書き）と吹き出しの目安を種類から取るので描き直す
        */
        const changed = await setWorkKind(work);
        if (!changed) return CHECK_CANCELLED;
        treeProvider.refresh(work.id);
        // 状態バーの目安（読了 約N分など）もすぐ出し直す。呼ばないと、カーソルを
        // 動かすか開き直すまで前の種類のまま（「6字」のまま）だった（2026-10-04、
        // ノートPCの実機確認）。覚えていた種類は書いた側が捨てているので、新しい種類で数える
        updateStatusBar();
        // 開いている原稿の字数の目安（読了 約N分など）も新しい種類で出し直す。
        // 組み方は開き直すまで変わらない（変えたときの知らせがそう案内する）
        await refreshManuscriptKinds();
        // 開いている執筆統計の「目安」の列と「種類の目安」の札も出し直す
        // （ブラウザ版の実機確認、2026-09-25。閉じて開き直すまで出なかった）
        await refreshWritingStatsPanel(work, deviceId);
        // 種類で絞る並び（設計書6.109.7）も読み直す。覚えていた種類は書いた側が捨てている
        void mainMenu.refresh();
        return CHECK_COMPLETED;
      }
    ),
    registerCommand(
      "novelai.setWorkGoals",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await setWorkGoals(work, { contests: contestDeps, deviceId });
        // 目標を変えたら、開いているパネルの「あと何字」を出し直す
        await refreshWritingStatsPanel(work, deviceId);
        // 応募先はスケジュールの公募のマイルストーンでもある（設計書6.111.6）
        await refreshSchedulePanel({ registry, deviceId });
      }
    ),
    /*
      AIが応募先を提案する（設計書6.3.6.5、P-42）。**隠し機能**——詳細メニュー
      （ACTION_TREE）には載せず、コマンドパレットと相談（「応募先を提案して」）
      からだけ呼ぶ（作者の裁定、2026-09-23）。候補は完成予定から選び出したものに限る
    */
    registerCommand(
      "novelai.suggestContests",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        const { suggestContestsByAI } = await import("./features/contestSuggest.js");
        const outcome = await suggestContestsByAI(work, {
          ...contestDeps,
          deviceId,
          aiRegistry,
        });
        await refreshWritingStatsPanel(work, deviceId);
        return outcome;
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.generatePlot",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        // 未保存のまま読むと、画面と違う本文からプロットを組み立ててしまう
        if (!(await saveDirtyDocumentsBeforeExtraction(work, "プロットの逆算")))
          return;
        await generatePlot(work, aiRegistry);
      }
    )
  );

  context.subscriptions.push(
    registerCommand("novelai.addWorkFromGithub", async () => {
      // **ブラウザ版でも、別のリポジトリの作品を登録できる**（設計書5.8.12）。
      // 取り寄せる（`git clone`）代わりに、GitHubの中身を直に読む仕組みを指す。
      // 場所が決まったあとは「フォルダから追加」とまったく同じ道を通る
      if (!canRunProcesses()) {
        const { resolveGithubRepoFolder } = await import(
          "./features/addWorkFromGithubWeb.js"
        );
        const folderPath = await resolveGithubRepoFolder(
          registry.list().map((work) => work.folderPath)
        );
        if (!folderPath) return;
        await registerFolderAsWork(folderPath);
        return;
      }
      const { addWorkFromGithub } = await import(
        "./features/addWorkFromGithub.js"
      );
      const entries = await addWorkFromGithub(registry);
      if (entries.length === 0) return;
      selectAddedWork(entries);
      treeProvider.refreshRoot();
      // 取り寄せた作品の設定が用語ハイライトの材料になる
      highlighter.invalidate();
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.gitRestore",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (!canRunProcesses()) {
          vscode.window.showWarningMessage(
            "以前の状態への復元は、ブラウザ版では使えません。"
          );
          return;
        }
        const { restoreFromHistory } = await import(
          "./features/gitRestore.js"
        );
        await restoreFromHistory(work, {
          works: registry.list(),
          rebaseline: (target) => progress.rebaseline(target),
        });
        // 原稿が入れ替わったので、文字数もハイライトも作り直す
        treeProvider.refresh(work.id);
        highlighter.invalidate();
        refreshActionBadges(work.id);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.setupGithub",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (!canRunProcesses()) {
          vscode.window.showWarningMessage(
            "GitHub同期の設定はブラウザ版では使えません。"
          );
          return;
        }
        const { describeStatus } = await import("./features/gitSync.js");
        const { nextSetupStep, runSetupFlow } = await import(
          "./features/gitOnboarding.js"
        );
        // **どこを1つの置き場にするかを先に決める**（設計書5.7.9）。
        // 既定は「1つのリポジトリに複数の作品」なので、隣に作品が並んで
        // いれば、まとめる側を先に出して選んでもらう
        const { resolveSyncTarget } = await import(
          "./features/resolveSyncTarget.js"
        );
        const target = await resolveSyncTarget(work, registry.list());
        if (!target) return;

        // 状態を見てから、足りない一手だけを案内する（設計書5.5.4）
        const { readSyncStatus } = await import("./core/git.js");
        const status = await readSyncStatus(target.folderPath);
        const step = nextSetupStep(status);
        if (!step) {
          vscode.window.showInformationMessage(
            `${describeSyncTarget(target)} の同期の準備はすでに整っています。${describeStatus(status)}`
          );
          return;
        }
        // **1回押せば最後まで続けて進む**（作者の裁定、2026-10-26）。
        // 1手ごとに止まると、作者はメニューを3回押すことになり、止まった所で
        // 別の書庫の同期を誤って押した
        if (await runSetupFlow(target, status)) {
          await gitSync.refresh(work, { fetch: true, notify: false });
        }
      }
    )
  );

  context.subscriptions.push(
    registerCommand("novelai.setupOllama", async () => {
      if (!canRunProcesses()) {
        vscode.window.showWarningMessage(
          "Ollamaの導入案内はブラウザ版では使えません（ローカルで動くAIのため）。"
        );
        return;
      }
      const { setupOllama } = await import("./features/setupOllama.js");
      await setupOllama(aiRegistry);
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.setupLmStudio", async () => {
      if (!canRunProcesses()) {
        vscode.window.showWarningMessage(
          "LM Studioの導入案内はブラウザ版では使えません（ローカルで動くAIのため）。"
        );
        return;
      }
      const { setupLmStudio } = await import("./features/setupLmStudio.js");
      await setupLmStudio(aiRegistry);
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.runFullSetup", async () => {
      if (!canRunProcesses()) {
        vscode.window.showWarningMessage(
          "この案内はブラウザ版では使えません。AI設定から個別に設定してください。"
        );
        return;
      }
      const { runFullSetup } = await import("./features/setupWizard.js");
      await runFullSetup(aiRegistry);
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.openChatLog",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;

        const file = chatLogPath(work);
        try {
          await vscode.workspace.fs.stat(path.toUri(file));
        } catch {
          // 無いことと、切ってあることを区別して伝える。
          // 「まだ相談していない」のか「記録していない」のかで対処が違う
          const message = isChatLogEnabled()
            ? "相談のログはまだない。「AIに相談」すると作られる。"
            : "相談のログを残さない設定（novelai.chatLog.enabled）。";
          vscode.window.showInformationMessage(message);
          return;
        }
        await vscode.commands.executeCommand(
          "vscode.open",
          path.toUri(file)
        );
      }
    )
  );

  context.subscriptions.push(
    registerCommand("novelai.setupVectorSearch", async () => {
      if (!canRunProcesses()) {
        vscode.window.showWarningMessage(
          "意味検索の設定はブラウザ版では使えません（ローカルで動くAIのため）。"
        );
        return;
      }
      const { setupVectorSearch } = await import(
        "./features/setupVectorSearch.js"
      );
      await setupVectorSearch();
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.showVersion", async () => {
      // 窓の名前に添える「開いている作品」は登録簿から引く（windows.list と同じ）
      await showVersion(context, aiRegistry, () => registry.list());
    })
  );

  // 使い方のマニュアル。**中身はメニューの定義から作る**ので、
  // 機能を足しても書き足す手間が要らない（features/openManual.ts）
  context.subscriptions.push(
    registerCommand("novelai.openManual", async () => {
      const { openManual } = await import("./features/openManual.js");
      await openManual();
    }),
    // 場面別案内（作者の依頼、2026-09-23）。場面を選ぶと、相談の
    // 「画面で案内してもらう」と同じ案内が相談パネルに出る
    registerCommand("novelai.openSceneGuide", async () => {
      const { pickScene } = await import("./features/sceneGuide.js");
      const key = await pickScene(registry.list().length > 0);
      if (key) await workChatPanel.startGuidedTour(key);
    })
  );

  /*
    編集者モードで作品を選ぶ窓（作者の指示 2026-11-05 夜。設計書5.6.6）。
    参加している作品から選び直す。**作品を足す口も同じ選択肢に置く**——編集者が作品を
    切り替えようとして、目当ての作品がまだ無いと気づく場所がここだから
  */
  context.subscriptions.push(
    registerCommand("novelai.chooseEditorWork", async () => {
      // 参加した作品だけを並べる（自分の作品は出さない。設計書5.6.6）
      await refreshSelectableWorks();
      const works = selectableWorks();
      const current = selectedWork.work();
      // 名前はメニューの行と同じ（作者の答え 2026-11-29「メニューに使うなら「招待から作品を追加」」）
      const addLabel = "招待から作品を追加";
      const picked = await showQuickPickKeepingFocus(
        [
          ...works.map((work) => ({
            label: abbreviateTitle(work.title),
            description: work.id === current?.id ? "いま選んでいる作品" : work.folderPath,
            detail: isAbbreviated(work.title) ? work.title : undefined,
            work,
          })),
          { label: `$(add) ${addLabel}`, add: true as const },
          cancelItem(),
        ],
        { title: "校閲する作品", placeHolder: "下の手順と状態は、選んだ作品に効きます" }
      );
      if (!picked || isCancelItem(picked)) return;
      if ("add" in picked) {
        await vscode.commands.executeCommand("novelai.joinAsEditor");
        return;
      }
      if (!("work" in picked)) return;
      chooseWork(picked.work);
    }),
    // 置いた提案の一覧と、作者の採否（読むだけ。本文の場所へ飛べる）
    registerCommand("novelai.listPlacedProposals", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await showEditorProposalList(work, "placed", globalDecisionMemory);
    }),
    registerCommand("novelai.viewAuthorDecisions", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      // 作者の採否は横に残るパネルで見せる（作者の答え 2026-11-07。本文と見比べながら1件ずつ見る）
      await showAuthorDecisionsPanel(work, globalDecisionMemory);
    })
  );

  // 作品を選ぶ窓（コマンドパレットから）。選んだ作品は
  // メニュー・相談・作品一覧の全部に効く（設計書6.124.5）
  context.subscriptions.push(
    registerCommand("novelai.chooseStepWork", async () => {
      // 編集者モードで選べるのは参加した作品だけ（設計書5.6.6）
      if (isEditorMode()) {
        await vscode.commands.executeCommand("novelai.chooseEditorWork");
        return;
      }
      const works = registry.list();
      if (works.length === 0) {
        vscode.window.showInformationMessage("作品が登録されていません。");
        return;
      }
      const picked = await showQuickPickKeepingFocus(
        [
          ...works.map((work) => ({
            // 長い作品名は省略し、全文は2行目（detail）に出す（2026-09-06）
            label: abbreviateTitle(work.title),
            description: work.folderPath,
            detail: isAbbreviated(work.title) ? work.title : undefined,
            work,
          })),
          // Escでも閉じられるが、それを知らない人には出口が無いように見える
          cancelItem(),
        ],
        { title: "作品選択" }
      );
      if (!picked || !("work" in picked)) return;
      chooseWork(picked.work);
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.buildVectorIndex",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (!isVectorSearchEnabled()) {
          const open = "準備を開く";
          // **ボタンが押されるのを待たない**（ノートPCの実機、2026-09-23。
          // 抽出の完了の知らせと同じ直し）。待つと、知らせを閉じるまで
          // 索引づくりの「動いている」札を持ったままになる
          whenNoticePicked(
            vscode.window.showInformationMessage(
              "意味検索が「切」になっています。切のままでも相談は語句一致で場面を探すため、索引は不要です。",
              open
            ),
            async (picked) => {
              if (picked === open) {
                await vscode.commands.executeCommand("novelai.setupVectorSearch");
              }
            },
            { label: "検索用の索引", workFolder: work.folderPath }
          );
          return;
        }
        const result = await buildVectorIndex(work);
        if (!result) return;
        const size = (result.bytes / 1024 / 1024).toFixed(1);
        const head = result.cancelled ? "途中まで保存しました" : "索引ができました";
        vscode.window.showInformationMessage(
          `${head}：新しく${result.built}件、そのまま使えたもの${result.reused}件、` +
            `古くなって削除したもの${result.removed}件（全${result.total}件・` +
            `${result.seconds.toFixed(0)}秒・${size}MB）`
        );
      }
    )
  );

  context.subscriptions.push(
    registerCommand("novelai.buildVectorIndexAll", async () => {
      /*
        **登録済みの全作品を順に回す**（0.99.19）。外部AIからの依頼
        （run.request の vectorIndex）と同じ芯（`buildVectorIndexForWorks`）を通る。
        切のときの案内は1作品のコマンドと同じ
      */
      if (!isVectorSearchEnabled()) {
        const open = "準備を開く";
        whenNoticePicked(
          vscode.window.showInformationMessage(
            "意味検索が「切」になっています。切のままでも相談は語句一致で場面を探すため、索引は不要です。",
            open
          ),
          async (picked) => {
            if (picked === open) {
              await vscode.commands.executeCommand("novelai.setupVectorSearch");
            }
          },
          { label: "検索用の索引" }
        );
        return;
      }
      await buildVectorIndexAll(registry.list());
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.clearVectorIndex",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        const yes = "削除する";
        const picked = await vscode.window.showWarningMessage(
          `「${work.title}」の検索用の索引を削除します。本文や設定資料は変わりません。`,
          { modal: true },
          yes
        );
        if (picked !== yes) return;
        await removeVectorIndex(work);
        notifyDone("索引を削除しました。");
      }
    )
  );

  context.subscriptions.push(
    registerCommand("novelai.openExtensionSettings", async () => {
      // この拡張機能の設定だけに絞る。VS Code全体の設定を開くと、
      // 作者は目的の項目にたどり着けない。
      //
      // **IDを書き下さない。** `local.novel-ai-assistant` と決め打ちして
      // あったが、Marketplaceへ出すために publisher を `nonahisa` へ
      // 変えたときに追随せず、**設定画面が空になっていた**
      // （2026-08-18、配布直前の統合テストで発覚）。
      // `context.extension.id` なら publisher が変わっても付いてくる
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        `@ext:${context.extension.id}`
      );
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.manageConfirmSkips", async () => {
      // 作品に紐づかない（覚え書きは環境ごとの設定）ので、作品は取らない
      await manageConfirmSkips();
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.renameWork", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry, {
        title: "名前を変える作品を選択",
        // 作品に手を加える操作なので、選んだ作品を黙って使わない（J13 の広げ、2026-09-26）
        preferLast: false,
      });
      if (!work) return;
      // 一覧の更新は `registry.onDidChange` が受け持つ（登録・解除と同じ）
      await renameWork(registry, work);
    })
  );

  context.subscriptions.push(
    /*
      **シリーズとしてつなぐ**（設計書6.95）。登録時の案内からも、
      作品を引数で受け取れるようにしてある（`WorkEntry` がそのまま渡る）。

      動的importにしているのは、隣のフォルダーを読むところまで抱えており、
      つながない作品では一度も要らないためである（`mergeIntoLibrary` と同じ）。
    */
    registerCommand("novelai.setSeries", async (node?: WorkNode | WorkEntry) => {
      const work =
        node && "folderPath" in node
          ? (node as WorkEntry)
          : await resolveWork(node as WorkNode | undefined, registry, {
              title: "シリーズをつなぐ作品を選択",
            });
      if (!work) return;
      const { setSeries } = await import("./features/setSeries.js");
      if (await setSeries(work)) {
        // 借りた語が変わるので、色分けの索引を作り直す
        highlighter.invalidate();
      }
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.removeWork",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;

        /*
          **編集者モードでは「この作品の編集終了」として訊く**（作者の指示 2026-11-05 夜。
          設計書5.6.6）。中身は同じ登録の解除で、取り寄せたフォルダーは残す。返していない提案は
          解除するとメニューの手順から返せなくなるので、先に返すよう添える
        */
        const editor = isEditorMode();
        const confirmLabel = editor ? "編集を終える" : "登録を解除";
        const answer = await vscode.window.showWarningMessage(
          editor
            ? `「${work.title}」の編集を終えますか？`
            : `「${work.title}」の登録を解除しますか？\nフォルダとファイルは削除されません。`,
          editor
            ? {
                modal: true,
                detail:
                  "この作品の登録を解除します。ダウンロードしたフォルダーはそのまま残ります。\n" +
                  "置いた提案をまだ作者へ返していなければ、先に「6. 校閲終了・作者へ返却」を押してください。",
              }
            : { modal: true },
          confirmLabel
        );
        if (answer !== confirmLabel) return;

        await registry.remove(work.id);
        treeProvider.refresh();
      }
    )
  );

  context.subscriptions.push(
    registerCommand("novelai.refresh", () => {
      treeProvider.refreshRoot();
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.gitSync",
      async (arg?: WorkNode | { fromStatusBar: true }) => {
        /*
          **ステータスバーから押したときと、編集者モードでは「保存・同期」と同じ流れへ渡す**
          （作者の判断 2026-11-01）。同期の入口は1つにまとめた。ステータスバーはもう
          `novelai.saveAndSync` を直に呼ぶが、古い引数で呼ばれたときのために残す。
          編集者モードの作品ごとの一覧は記録・送信の項目を持つので、編集者には出さない
          （編集者が送るのは「校閲終了・返却」だけ。受け取りは「保存・同期」）
        */
        const fromStatusBar =
          arg !== undefined && "fromStatusBar" in arg && arg.fromStatusBar;
        if (fromStatusBar || isEditorMode()) {
          await vscode.commands.executeCommand("novelai.saveAndSync");
          return;
        }
        const node = arg as WorkNode | undefined;
        const work = await resolveWork(node, registry, {
          title: "同期する作品を選択",
          // **一覧の印をそのまま使う。** この先の同期メニューは記録・送信・
          // 受け取りのどれにも進めるので、状態を丸ごと見せるのが合っている。
          // 言い回しを作り直さないので、作品一覧の印と読み合わせられる
          annotate: canRunProcesses()
            ? async (candidate) => {
                const status = gitSync.statusFor(candidate.id);
                return {
                  // gitを使っていない作品には何も出さない（印と同じ扱い）
                  note: describeSyncBadge(status),
                  order: hasPendingSync(status) ? 1 : 0,
                };
              }
            : undefined,
        });
        if (!work) return;
        if (refuseGitForDriveWork(work)) return;
        if (!canRunProcesses()) {
          // 行き止まりにせず、VS Code のソース管理へ案内する（設計書5.8.9）
          const { showWebSyncGuide } = await import("./features/webSync.js");
          await showWebSyncGuide(work);
          return;
        }
        const { showGitSyncActions } = await import("./features/gitSync.js");
        await showGitSyncActions(gitSync as GitSyncMonitor, work);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.resolveConflicts",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (!canRunProcesses() || !conflictProvider) {
          vscode.window.showWarningMessage(
            "残す文を選ぶ画面は、ブラウザ版では使えません。"
          );
          return;
        }
        const { resolveWorkConflicts } = await import(
          "./features/resolveConflicts.js"
        );
        await resolveWorkConflicts(work, { provider: conflictProvider });
        treeProvider.refresh(work.id);
      }
    )
  );

  // Gitの操作でファイルが入れ替わったら、走査結果と用語の索引を作り直す。
  // pullで大量に変わるため、変わったことに気づかないまま
  // 古い文字数・古いハイライトを見せ続けないようにする（設計書5.5.8）
  context.subscriptions.push(
    gitSync.onDidChangeFiles(({ work }) => {
      // **開いている設定資料パネルも読み直す**（0.45.0）。取り込みの最中は
      // 外部変更の知らせを止めている（設計書5.5.18）ので、ここで読み直さないと
      // 受け取った資料が画面に出ないまま、古い写しを見せ続ける
      void reloadAfterExternalChange(work);
      // 取り込んだ分は「この環境で書いた量」ではない。
      // 数えると同じ文章を2台ぶん数えることになるので、基準だけ置き直す
      void progress.rebaseline(work).then(() => updateStatusBar());
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.gitPull",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry, {
          title: "GitHubから受け取る作品を選択",
          annotate: canRunProcesses()
            ? async (candidate) => {
                const status = trackedSyncStatus(candidate.id);
                if (!status) return {};
                // **その作品ぶんの数を主に出す。** 書庫（1つの置き場に複数の
                // 作品）では `behind` が置き場ぜんぶの合計になり、全作品に
                // 同じ数字が並ぶ。作品一覧の印で実際に起きた失敗で
                // （11作品すべてに「送信待ち13」と出た）、いま直している
                // 「どれを選べばよいか分からない」と同じことになる
                if (status.behindHere > 0) {
                  return {
                    note:
                      `受け取り ${status.behindHere}件` +
                      (status.behind !== status.behindHere
                        ? `（リポジトリの全作品では ${status.behind}件）`
                        : ""),
                    order: status.behindHere,
                  };
                }
                // 取り込みは置き場が単位なので、**この作品を選んでも
                // 他作品の分が入ってくる。** 「ありません」とだけ言うと、
                // 実際には取り込めることを隠すことになる
                if (status.behind > 0) {
                  return {
                    note: `この作品の分はありません（リポジトリの全作品では受け取り ${status.behind}件）`,
                    order: 0,
                  };
                }
                return { note: "受け取るものはありません", order: 0 };
              }
            : undefined,
        });
        if (!work) return;
        if (refuseGitForDriveWork(work)) return;
        if (!canRunProcesses()) {
          vscode.window.showWarningMessage(
            "GitHub同期はブラウザ版では使えません。"
          );
          return;
        }
        const { describeStatus } = await import("./features/gitSync.js");
        // 押した時点の状態で判断させるため、先に取得し直す
        const status = await gitSync.refresh(work, {
          fetch: true,
          notify: false,
        });
        if (status.kind !== "tracked" || status.behind === 0) {
          vscode.window.showInformationMessage(
            `${work.title}: ${describeStatus(status)}`
          );
          return;
        }
        await gitSync.pull(work);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.gitPush",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry, {
          title: "GitHubへ送る作品を選択",
          annotate: canRunProcesses()
            ? async (candidate) => {
                const status = trackedSyncStatus(candidate.id);
                if (!status) return {};
                // 受け取り側と同じ理由で、その作品ぶんの数を主に出す
                return pushWaitingNote(status);
              }
            : undefined,
        });
        if (!work) return;
        if (refuseGitForDriveWork(work)) return;
        if (!canRunProcesses()) {
          vscode.window.showWarningMessage(
            "GitHub同期はブラウザ版では使えません。"
          );
          return;
        }
        const { describeStatus } = await import("./features/gitSync.js");
        const status = await gitSync.refresh(work, {
          fetch: true,
          notify: false,
        });
        if (status.kind !== "tracked" || status.ahead === 0) {
          vscode.window.showInformationMessage(
            `${work.title}: ${describeStatus(status)}`
          );
          return;
        }
        await gitSync.push(work);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.openWorkFolder",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        // ブラウザではOSのフォルダーを開けないので、
        // VS Code の中のエクスプローラーで見せる（設計書5.8.10）
        await revealFolder(work.folderPath);
      }
    )
  );


  context.subscriptions.push(
    registerCommand(
      "novelai.showWritingStats",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        // 「AIに助言をもらう」（設計書6.79.7.3）は相談と同じ割当・同じ助言方針を使う
        await openWritingStatsPanel(context, work, deviceId, {
          ai: aiRegistry,
          advicePolicies,
        });
      }
    )
  );

  context.subscriptions.push(
    registerCommand("novelai.showAllWorksWritingStats", async () => {
      await openAllWorksWritingStatsPanel(context, registry, deviceId);
    })
  );

  // スケジュール（設計書6.111）。全作品を1枚に並べる（縦が時間、横が作品）。AIは使わない
  context.subscriptions.push(
    registerCommand("novelai.openSchedule", async () => {
      await openSchedulePanel(context, { registry, deviceId });
    }),
    // 祝日の一覧（6.111.12）。ふだんは同梱の一覧。押したときだけ取りに行く
    registerCommand("novelai.importHolidays", async () => {
      if (await importHolidays(context)) await refreshSchedulePanel({ registry, deviceId });
    }),
    // 大きなマイルストーンを .ics へ（6.111.15）。押したときだけ。置き場は作品の外
    registerCommand("novelai.exportScheduleIcs", async () => {
      await exportScheduleIcs(context, registry);
    })
  );
  // 作業量の割合・重なりの損を変えたら、開いている画面を描き直す
  watchWorkloadSettings(context, { registry, deviceId });
  // 段の開始・期日が近づいたら1日1回だけ知らせる（設定で切れる。起動の20秒後から）
  startScheduleNotices(context, registry, deviceId);

  // 執筆再開支援と単話プロット（設計書6.36）。**どちらもAIを呼ばない**。
  // 再開の1枚は読むだけ、単話プロットは新規作成だけ（上書きしない）
  context.subscriptions.push(
    registerCommand("novelai.resumeWriting", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await resumeWriting(work, deviceId);
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.createEpisodePlot", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return CHECK_CANCELLED;
      await createEpisodePlot(work);
      return CHECK_COMPLETED;
    })
  );

  /*
    単話プロットからの行き来（設計書6.36。作者の依頼、2026-09-23「プロットモードと
    単話プロットをうまくつないでくださいね」）。単話プロットを開いているときだけ、
    エディタのタイトルバーにボタンが出る（package.json の editor/title）。
    どの単話プロットかは、押されたタブ（引数の Uri）→前面のエディタ→前面のタブの順で見る。
  */
  const openedEpisodePlot = (
    arg: unknown
  ): { filePath: string; work: WorkEntry; column?: vscode.ViewColumn } | undefined => {
    const tabInput = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const uri =
      arg instanceof vscode.Uri
        ? arg
        : (vscode.window.activeTextEditor?.document.uri ??
          (tabInput instanceof vscode.TabInputText ||
          tabInput instanceof vscode.TabInputCustom
            ? tabInput.uri
            : undefined));
    const filePath = uri ? fromUri(uri) : undefined;
    if (!filePath || episodePlotChapterOfPath(filePath) === null) {
      void vscode.window.showInformationMessage(
        "単話プロット（設定/episode-plots/第N話.md）を開いてから使ってください。"
      );
      return undefined;
    }
    const work = workOfPath(registry, filePath);
    if (!work) {
      void vscode.window.showWarningMessage(
        "この単話プロットの作品が分かりませんでした。作品として登録されているかご確認ください。"
      );
      return undefined;
    }
    return {
      filePath,
      work,
      column: vscode.window.tabGroups.activeTabGroup.viewColumn,
    };
  };
  context.subscriptions.push(
    registerCommand("novelai.episodePlotToPlotMode", async (arg?: unknown) => {
      const target = openedEpisodePlot(arg);
      if (!target) return;
      await openPlotMode(context, target.work, aiRegistry);
    }),
    registerCommand("novelai.previousEpisodePlot", async (arg?: unknown) => {
      const target = openedEpisodePlot(arg);
      if (!target) return;
      await openNeighborEpisodePlot(
        target.work,
        await treeProvider.getEpisodes(target.work),
        target.filePath,
        "prev",
        target.column
      );
    }),
    registerCommand("novelai.nextEpisodePlot", async (arg?: unknown) => {
      const target = openedEpisodePlot(arg);
      if (!target) return;
      await openNeighborEpisodePlot(
        target.work,
        await treeProvider.getEpisodes(target.work),
        target.filePath,
        "next",
        target.column
      );
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.addEpisode",
      async (node?: WorkNode | EpisodeNode) => {
        const work =
          node instanceof EpisodeNode
            ? node.work
            : await resolveWork(node as WorkNode | undefined, registry);
        if (!work) return;

        const config = await readWorkConfig(work);
        const p = workPaths(work, config);

        // 本文フォルダを持たない既存作品では、作品ルートへ話数を追加する。
        // **一覧の走査と同じ関数で決める**——空の本文フォルダーが残って
        // いても、原稿が直下にあれば直下へ足す（一覧に出る場所と揃える）
        const manuscriptDir = await resolveManuscriptDir(p);

        const known = await treeProvider.getEpisodesForNumbering(work);
        const blocked = unreadableFolderStop("新しい話を作っていません", work, known);
        if (blocked) {
          void vscode.window.showErrorMessage(blocked);
          return;
        }
        // note の記事の作品か。フォルダー名が note_ で始まり、まだ決めていない作品だけ訊く（設計書6.69）
        const noteWork = await noteWorkForNewEpisode(work);
        if (noteWork === "cancelled") return;
        const { episodes } = known;
        const parsed = episodes.map((e) =>
          parseEpisodeFileName(e.fileName)
        );
        const next = nextChapterNumber(parsed);

        const cfg = vscode.workspace.getConfiguration("novelai");
        const digits = cfg.get<number>("episodeNumberDigits", 3);
        const configuredExt = cfg.get<string>("episodeFileExtension", ".txt");

        // SNS記事は投稿日で管理する（設計書6.4.6）。**同じ日に何本でも書ける**ので、
        // 今日の日付が埋まっていれば `_2`, `_3` と番号を足す。
        // 創作メモ集は題名で並ぶ（設計書6.70）ので「無題」から始める
        const format = await readWorkFormat(work);
        // メモだけは `.md`（設計書6.70。設定は「原稿をどの形で書くか」の話）
        const ext = newEpisodeExtension(format, configuredExt, noteWork);
        const usualName =
          format === "sns"
            ? `${nextDatedName(parsed, statsDayKey(new Date(), boundaryHour()))}${ext}`
            : format === "memo"
              ? nextUntitledName(
                  episodes.map((e) => e.fileName),
                  "無題",
                  ext
                )
              : // 既存の話の名前の流儀に揃える（実機確認 2026-09-07）
                nextEpisodeFileNameLike({
                  latestFileName: findLatestEpisode(episodes)?.fileName ?? null,
                  number: next,
                  fallback: { digits, extension: ext },
                });
        // 前の話の書き方を写すと拡張子も写る。note の記事の作品では、最後に .md へ揃える
        const defaultName = newEpisodeNameFor(usualName, noteWork);
        const fileName = await askText({
          prompt:
            format === "sns"
              ? "新規投稿ファイルの名前"
              : format === "memo"
                ? "新規メモの名前（題名がそのままファイル名になります）"
                : "新規話数ファイルの名前",
          value: defaultName,
          valueSelection: [0, defaultName.length - ext.length],
          validateInput: (v) => {
            const t = v.trim();
            if (t.length === 0) return "ファイル名を入力してください";
            if (/[/\\:*?"<>|]/.test(t))
              return "ファイル名に使えない文字が含まれています";
            const e = path.extname(t).toLowerCase();
            if (!(SUPPORTED_EXTENSIONS as readonly string[]).includes(e))
              return "拡張子は .txt か .md にしてください";
            return null;
          },
        });
        if (!fileName) return;

        const filePath = path.join(manuscriptDir, fileName.trim());
        if (await pathExists(filePath)) {
          vscode.window.showErrorMessage(
            "同じ名前のファイルがすでに存在します。"
          );
          return;
        }

        // 雛形と開く向きは種類で決まる（設計書6.109。台本は柱・ト書き・台詞の
        // 雛形から始め、縦書きで開く）。形式（長さ）では決めない
        const kind = await readWorkKind(work);
        await vscode.workspace.fs.writeFile(
          path.toUri(filePath),
          new TextEncoder().encode(newEpisodeTemplate(kind))
        );

        treeProvider.refresh(work.id);
        // **執筆量の基準を置き直す**（設計書6.3.2）。記録は「ファイル数が
        // 変わった回は数えない」ので、置き直さないと、このあと作者が書いて
        // 保存した回がその決まりに当たり「今日 +0字」になって消える
        await progress.rebaseline(work);
        // **本文は原稿エディタで開く**（作者の指定、2026-08-29。作品一覧の
        // クリックと同じ画面に揃える）
        await openManuscriptFile(
          filePath,
          // 「はい」を作品の設定に保存できなかった回も、答えたとおりに note の画面で開く
          await openingViewTypeOf(work, filePath, noteWork === true)
        );
      }
    )
  );

  context.subscriptions.push(
    /*
      写真から原稿を起こす（設計書6.117）。画面は作品ごとに1枚。
      新しい話を足したときの後始末（一覧・執筆量の基準・原稿エディターで開く）は
      「新しい話を作る」と同じものを渡す
    */
    registerCommand("novelai.transcribePhotos", async (node?: WorkNode | EpisodeNode) => {
      const work =
        node instanceof EpisodeNode
          ? node.work
          : await resolveWork(node as WorkNode | undefined, registry);
      if (!work) return;
      const { openPhotoTranscribe } = await import("./features/photoTranscribe.js");
      await openPhotoTranscribe(context, work, aiRegistry, {
        refreshTree: (target) => treeProvider.refresh(target.id),
        rebaseline: (target) => progress.rebaseline(target),
        openEpisode: async (target, filePath) => {
          await openManuscriptFile(
            filePath,
            await openingViewTypeOf(target, filePath)
          );
        },
      });
    })
  );

  // ─── AI関連コマンド ───

  context.subscriptions.push(
    registerCommand("novelai.setupAI", async () => {
      await runSetupWizard(aiRegistry);
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.assignFeatureAI", async () => {
      const { assignFeatureAI } = await import("./features/assignFeatureAI.js");
      const { loadVerdictCounts } = await import("./features/verdictStore.js");
      // 各行に「作者が採った率」を添える（設計書6.49.7）。書庫の全作品の合計
      await assignFeatureAI(aiRegistry, await loadVerdictCounts(registry.list()));
    })
  );

  context.subscriptions.push(
    // AIチューニング（設計書6.27.11・6.49）。作品は要らない。
    //
    // **機能キーを受け取る。** 時間切れの通知から呼ばれたときは、その機能の
    // 割当先（設計書6.28.9）を測らないと、測ったAIと切れたAIが別物になる。
    // コマンドパレットからは引数なしで来るので、そのときは既定を測る
    registerCommand("novelai.measureContext", async (feature?: unknown, target?: unknown) => {
      const { askTuningScope, isMeasureTarget, measureContext } = await import(
        "./features/measureContext.js"
      );
      // **何を測るかを先に訊く**（作者の依頼、2026-09-13）。読める長さは
      // 数分だが、書ける長さは遅いモデルで1時間以上かかる。押した瞬間に
      // 両方始まる形だと、数分で済ませたい作者が1時間付き合わされる
      const measuredFeature = isAssignableFeature(feature) ? feature : "default";
      const named = isMeasureTarget(target) ? target : undefined;
      /*
        **選ぶ画面に、測るモデルを出す**（実機確認リスト 419、2026-10-09）。
        引くのは副作用の無い `resolve`（設定ウィザードも LM Studio の読み込みも
        起こさない）。`ensureConfigured` はこれまでどおり選んだあと（測る中）で通す
        ——先に出すと、何を測るかを選ぶ前に設定の画面が出てしまう。
      */
      const resolvedForTitle = named ? undefined : aiRegistry.resolve(measuredFeature);
      const subject = named
        ? `${aiRegistry.getProvider(named.providerId)?.displayName ?? named.providerId} / ${named.model}`
        : resolvedForTitle
          ? `${resolvedForTitle.provider.displayName} / ${resolvedForTitle.model}`
          : undefined;
      const scope = await askTuningScope(subject);
      if (!scope) return;
      // **測定に作品は要らないが、ログの置き場所には要る**（設計書6.53）。
      // 出力パネルはVS Codeを閉じると消えるので、点滅や時間切れの原因を
      // 作者が後から追えるよう、`actions.log` にも残す。作品が決まらない
      // ときは保管庫へ倒す（`setFallbackLogRoot`）——書庫に作品が複数ある
      // 実機で、チューニングの記録が1行も残らなかった
      const logFolder = logTargetWorkFolder(registry);
      useLogFile(logFolder);
      /*
        **始まりと終わりを、呼ぶ側から残す。**

        測定の中身（判定・保存）は `features/measureContext.ts` の持ち物
        なので触らない。ここで要るのは「押したのに何も起きていないのか、
        まだ測っているのか」を後から見分けられることで、それは外側から
        1行ずつ書けば足りる。

        終わりの行は `finally` に置く。失敗や中止で抜けたときこそ
        「いつ終わったか」が要る（実機では反映待ちのダイアログに気づかず
        10分待った）。
      */
      logStep(`AIチューニング 開始（${describeTuningScope(scope)}）`);
      try {
        await measureContext(
          aiRegistry,
          measuredFeature,
          logFolder,
          scope,
          // 確認画面の「この大きいモデルの速さを測る」から来たときだけ名指しがある
          // （A3④）。割当を変える前に測るため
          named
        );
      } finally {
        useLogFile(logFolder);
        logStep("AIチューニング 終了");
      }
    })
  );

  context.subscriptions.push(
    // AIチューニングの実測一覧（作者の要望、2026-09-06）。
    // **測り直さない**ので、作品もAIの呼び出しも要らない
    registerCommand("novelai.showTuningStats", async () => {
      const { showTuningStats } = await import("./features/showTuningStats.js");
      const { verdictStatsSection } = await import("./features/verdictStore.js");
      // 表のあとに「作者が採った指摘の率」を足す（設計書6.49.7）。
      // 表示名はプロバイダ自身と割当の表から引く（写しを作らない）
      const labels = new Map<string, string>(
        aiRegistry
          .listProviders()
          .map((provider) => [provider.id, provider.displayName])
      );
      await showTuningStats(
        aiRegistry,
        await verdictStatsSection(
          registry.list(),
          (id) => labels.get(id) ?? id,
          (feature) => ASSIGNABLE_FEATURE_LABELS[feature]
        )
      );
    })
  );

  context.subscriptions.push(
    // 測った記録を、モデルごとに消す（作者の裁定、2026-09-18）。
    // 台帳を設定から保管庫のファイルへ移したぶん、**設定画面から
    // 消せなくなった**ので、消す口をこちらで持つ
    registerCommand("novelai.forgetTuning", async () => {
      const { forgetTuning } = await import("./features/forgetTuning.js");
      await forgetTuning(aiRegistry);
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.showLog", () => {
      showLog();
    })
  );

  // 障害報告用の記録の書き出し（設計書8.5）。作品は迷いようが無いときだけ決め、
  // 決まらなければ書き出す側で選ばせる（「作品を選ばない」も選べる）
  context.subscriptions.push(
    // コミュニティ（Discord）を開く（1.0.0。リンクは core/community.ts の1か所）
    registerCommand("novelai.openCommunity", async () => {
      const { COMMUNITY_DISCORD_URL } = await import("./core/community.js");
      const { openSiteLink } = await import("./features/openSiteLink.js");
      await openSiteLink(COMMUNITY_DISCORD_URL);
    }),
    registerCommand("novelai.exportIssueReport", async (node?: WorkNode) => {
      const fromNode = node ? await resolveWork(node, registry) : undefined;
      if (node && !fromNode) return;
      const folder = fromNode ? undefined : logTargetWorkFolder(registry);
      const preferred =
        fromNode ??
        (folder
          ? registry.list().find((entry) => path.isSamePath(entry.folderPath, folder))
          : undefined);
      const { exportIssueReport } = await import("./features/exportIssueReport.js");
      await exportIssueReport({
        context,
        aiRegistry,
        works: registry.list(),
        preferred,
        storageRoot: fallbackLogRoot,
      });
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.mergeIntoLibrary", async () => {
      const { mergeIntoLibrary } = await import(
        "./features/mergeIntoLibrary.js"
      );
      if (await mergeIntoLibrary(registry)) {
        treeProvider.refresh();
        highlighter.invalidate();
      }
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.diagnoseWeb", async () => {
      // 作品が登録されていればその中で試す。無ければ開いているフォルダーで
      const { diagnoseWeb } = await import("./features/diagnoseWeb.js");
      await diagnoseWeb(registry.list());
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.exportImeDictionary",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry, {
          title: "IME辞書を書き出す作品を選択",
          // **印は「何作品が古いか」しか言わない。** どの作品を書き出し直せば
          // よいのかは、選ぶ場面でしか分からなかった（作者の指摘、2026-08-27）。
          // 数え方は `ActionCounts` へ渡す staleImeDictionary と
          // 同じ式にする。別の式で見ると、印と内訳が食い違う
          annotate: async (candidate) => {
            try {
              const config = await readWorkConfig(candidate);
              const freshness = await checkDictionaryFreshness(
                workPaths(candidate, config).settings
              );
              return imeDictionaryNote(freshness);
            } catch {
              // 読めない作品は無印で返す。補足が出ないだけで実害はない
              return {};
            }
          },
        });
        if (!work) return;
        // 保管庫を渡すと、作者が外した語を覚えて次からも外したままにする
        await exportImeDictionary(work, verifiedState(context.globalState));
        // 外した語が変わったかもしれない。Rittoku IME 向けの辞書も揃える（設計書6.13.7）
        imeLink?.dictionaryExported(work);
        // 書き出したので「辞書が古い」の印を消す。
        // 残ったままだと、押しても消えない印を作者が気にし続けることになる
        refreshActionBadges(work.id);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.chooseImeFrequentWords",
      async (node?: WorkNode) => {
        // 品書きには出していない間も、ほかの道から呼ばれうる。理由を出して止める
        if (!IME_FREQUENT_WORDS_ENABLED) {
          void vscode.window.showInformationMessage("よく使う語の出力は、まだ始めていません。");
          return;
        }
        const work = await resolveWork(node, registry, {
          title: "常用語選択の作品を選択",
        });
        if (!work) return;
        const { chooseImeFrequentWords } = await import("./features/chooseImeFrequentWords.js");
        const changed = await chooseImeFrequentWords(work, verifiedState(context.globalState));
        // 選び終えたら、Rittoku IME 向けの辞書を書き直す
        if (changed) imeLink?.dictionaryExported(work);
      }
    ),
    registerCommand("novelai.imeWorkLearning", async (node?: WorkNode) => {
      // メニューには出していない間も、ほかの道から呼ばれうる。理由を出して止める
      if (!workLearning || !(await workLearning.available())) {
        void vscode.window.showInformationMessage("学習した文字変換の同期には、この機能に対応した Rittoku IME が必要です。");
        return;
      }
      const work = await resolveWork(node, registry, { title: "学習した文字変換を同期する作品を選択" });
      if (work) await workLearning.open(work);
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.exportPdf", async (node?: WorkRef) => {
      // メニューでは灰色にしてあるが、コマンドパレットからは押せてしまう。
      // 理由を出して止める（`gitRestore` と同じ形）
      if (!canRunProcesses()) {
        void vscode.window.showWarningMessage(
          describeProcessesBlocked("novelai.exportPdf")
        );
        return;
      }
      const work = await resolveWork(node, registry, {
        title: "PDFにする作品を選択",
      });
      if (!work) return;
      await exportPdf(work);
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.exportEpub", async (node?: WorkRef) => {
      // **`canRunProcesses()` で止めない。** PDF出力は外のブラウザを
      // 起こすので手元のVS Codeが要るが、こちらは作品フォルダへ
      // ファイルを1つ書くだけで、ブラウザ版でも成立する
      const work = await resolveWork(node, registry, {
        title: "EPUBにする作品を選択",
      });
      if (!work) return;
      await exportEpub(work);
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.exportNeopageImport", async (node?: WorkRef) => {
      // EPUB と同じく外のプロセスを使わない（保存は workspace.fs）ので、ブラウザ版でも止めない
      const work = await resolveWork(node, registry, {
        title: "ネオページ用txtにする作品を選択",
      });
      if (!work) return;
      const { exportNeopageImport } = await import("./features/exportNeopageImport.js");
      await exportNeopageImport(
        work,
        registry.list().map((entry) => entry.folderPath)
      );
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.openEpubEditor", async (node?: WorkRef) => {
      // 書き出しと同じく、外のアプリを起こさないのでブラウザ版でも開ける
      const work = await resolveWork(node, registry, {
        title: "EPUBエディターで開く作品を選択",
      });
      if (!work) return;
      await openEpubEditorPanel(context, work);
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.manageCustomFields",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await manageCustomFields(work);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.applyPendingUpdates",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry, {
          title: "更新分を反映する作品を選択",
          annotate: async (candidate) => {
            let count = 0;
            try {
              count =
                (await new PendingUpdateStore(candidate).count()) +
                (await new PendingSettingsUpdateStore(candidate).count()) +
                (await new PendingNarratorMoveStore(candidate).count()) +
                // 印（pendingUpdates）と同じ置き場を数える。食い違わせない
                (await countLedgerProposals(candidate));
            } catch {
              // 読めない作品は0件として扱う。補足が出ないだけ
            }
            return {
              note: count > 0 ? `未反映 ${count}件` : "未反映なし",
              order: count,
            };
          },
        });
        if (!work) return CHECK_CANCELLED;
        await applyPendingCharacterUpdates(work, proposalPanel, (options) =>
          primeLedgerProposals(
            work,
            proposalPanel,
            // パネルを開いたときの読み込み（loadPending）と同じ段取り
            {
              onChaptersChanged: (changed) => treeProvider.refresh(changed.id),
              onPostingChanged: (changed) => treeProvider.refresh(changed.id),
            },
            options
          )
        );
        treeProvider.refresh(work.id);
        // 名前や別名が変われば、本文で光る範囲も変わる
        highlighter.invalidate();
        // 承認待ちが減ったので、操作メニューの件数を数え直す
        refreshActionBadges(work.id);
        // 古い案の片付けで件数が変わる。設定資料パネルの入口も数え直す
        await findOpenSettingsPanel(work.id)?.refreshFromDisk();
        return CHECK_COMPLETED;
      }
    )
  );

  // 話ごとの紹介を「何者か」の1つにまとめる（設計書6.18。作者の答え 2026-12-29、D0176①）
  context.subscriptions.push(
    registerCommand("novelai.summarizeIntroductions", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry, { title: "人物の紹介をまとめる作品を選択" });
      if (!work) return CHECK_CANCELLED;
      const refresh = async (): Promise<void> => {
        highlighter.invalidate();
        await findOpenSettingsPanel(work.id)?.refreshFromDisk();
      };
      const result = await summarizeIntroductions(work, aiRegistry, refresh);
      if (!result) return CHECK_CANCELLED;
      await refresh();
      const parts = [`まとめた紹介 ${result.made}人`];
      if (result.rejected > 0) parts.push(`答えを使えず前のまま ${result.rejected}人`);
      if (result.failed > 0) parts.push(`できなかった ${result.failed}人（ログ参照）`);
      const headline = result.cancelled ? "人物紹介まとめ（途中で中止）" : "人物紹介まとめ";
      if (result.failed > 0 || result.made === 0) {
        notifyRunCompletion({ headline, parts, failedCount: result.failed, aiFailures: result.aiFailures });
      }
      if (result.made > 0) {
        offerIntroductionReview(
          work,
          `${work.title}：${result.made}人の紹介をまとめました。使う人を選ぶと、設定資料に出ます。`,
          refresh
        );
      }
      return result.cancelled ? CHECK_CANCELLED : CHECK_COMPLETED;
    })
  );

  // 空いている読みと容姿の細目を、本文から埋める案を作る（設計書6.126。作者の答え 2026-12-06）
  context.subscriptions.push(
    registerCommand("novelai.fillCharacterDetails", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry, { title: "読み・容姿を補う作品を選択" });
      if (!work) return CHECK_CANCELLED;
      const result = await fillCharacterDetails(work, aiRegistry, async () => {
        highlighter.invalidate();
        await findOpenSettingsPanel(work.id)?.refreshFromDisk();
      });
      if (!result) return CHECK_CANCELLED;
      if (result.failed > 0 || result.proposals === 0) {
        const parts = [`案 ${result.proposals}件`];
        if (result.failed > 0) parts.push(`できなかった ${result.failed}回（ログ参照）`);
        notifyRunCompletion({
          headline: result.cancelled ? "読み・容姿の補完（途中で中止）" : "読み・容姿の補完",
          parts,
          failedCount: result.failed,
          aiFailures: result.aiFailures,
        });
      }
      return result.cancelled ? CHECK_CANCELLED : CHECK_COMPLETED;
    })
  );

  // 世界観の項目を、題材ごとのまとまりに分ける案を作る（設計書6.5.14。作者の答え 2026-12-29、D0176②）
  context.subscriptions.push(
    registerCommand("novelai.groupWorldItems", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry, { title: "世界観をまとめる作品を選択" });
      if (!work) return CHECK_CANCELLED;
      const result = await groupWorldItems(work, aiRegistry);
      if (!result) return CHECK_CANCELLED;
      const show = async (): Promise<void> => {
        await (await openSettingsPanel(context, work, aiRegistry)).showWorldGroups();
      };
      // 前に作った案がまだ残っている。メニューを押したのは、それを見るためと読む
      if (result.waiting) {
        await show();
        return CHECK_COMPLETED;
      }
      await findOpenSettingsPanel(work.id)?.refreshFromDisk();
      if (result.failed > 0 || result.proposals === 0) {
        notifyRunCompletion({
          headline: result.cancelled ? "世界観まとめ（途中で中止）" : "世界観まとめ",
          parts: [
            `まとめる案 ${result.proposals}組`,
            ...(result.failed > 0 ? [`できなかった ${result.failed}回（ログ参照）`] : []),
          ],
          failedCount: result.failed,
          aiFailures: result.aiFailures,
        });
      }
      if (result.proposals > 0) {
        // 押されるのを待たない。画面は自分からは開かない（書いている原稿からキーを取らないため）
        whenNoticePicked(
          vscode.window.showInformationMessage(
            `${work.title}：世界観をまとめる案が${result.proposals}組できました。選ぶまで、設定資料は変わりません。`,
            "案を見る"
          ),
          async (picked) => {
            if (picked === "案を見る") await show();
          },
          { label: "世界観まとめ", workFolder: work.folderPath }
        );
      }
      return result.cancelled ? CHECK_CANCELLED : CHECK_COMPLETED;
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.unifyCharacters",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry, {
          title: "重複をまとめる作品を選択",
          // **印（例：13）は全作品の合計**なので、どの作品に何組あるかは
          // ここで出さないと分からない（作者の指摘、2026-08-27）。
          // 数え方は `ActionCounts` へ渡す mergeCandidates と
          // 同じ式にする。別の式で数えると、印の合計と内訳が食い違い、
          // どちらが正しいのか作者に判断できなくなる
          annotate: async (candidate) => {
            let count: number;
            try {
              const loaded = await new CharacterStore(candidate).loadAll();
              count = findDuplicateGroups(loaded.characters).length;
            } catch {
              // **読めない作品は無印で返す。** ここで0組と同じ言葉を出すと、
              // 「候補が無い」のか「読み取りに失敗した」のかを作者が
              // 区別できなくなる。補足が出ないだけで実害はない
              return {};
            }
            // 0組の作品も選択肢に残す（消さずに案内する）。
            // **0組でも言葉にする。** 見本（承認待ちの「未反映なし」）と
            // 同じ流儀で、空白は「読めなかった」の意味に取っておく
            return {
              note:
                count > 0 ? `同じ人物とみられる組が ${count}組` : "重複の候補なし",
              order: count,
            };
          },
        });
        if (!work) return CHECK_CANCELLED;
        await unifyCharacterRecords(work, async () => {
          const panel = await openSettingsPanel(context, work, aiRegistry);
          await panel.showMergeCandidates();
        });
        treeProvider.refresh(work.id);
        // まとめた側の名前は別名になる。索引を作り直さないと光らないままになる
        highlighter.invalidate();
        // 開いたままのパネルは自分では気づかない。
        // 消えたはずの人物が一覧に残り続ける
        await findOpenSettingsPanel(work.id)?.refreshFromDisk();
        refreshActionBadges(work.id);
        // 校正・メモパネルの「人物の重複の候補が N組」も数え直す（設計書6.40.4）
        await refreshSceneMemoMergeNotice(work.id);
        return CHECK_COMPLETED;
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.selectOllamaExecutable",
      async () => {
        if (!canRunProcesses()) {
          vscode.window.showWarningMessage(
            "Ollamaの選択はブラウザ版では使えません（ローカルで動くAIのため）。"
          );
          return;
        }
        const { selectOllamaExecutable } = await import(
          "./features/selectOllamaExecutable.js"
        );
        await selectOllamaExecutable();
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.openSettingsPanel",
      /*
        2つ目の引数 `record` は、開いたあとに示す資料（設計書6.93.9 の順6。
        提案パネルの「場所の資料を開く」行と、場所の略図の点から）
      */
      async (node?: WorkNode, record?: { kind: SettingsKind; id: string }) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        // **戻り値（画面そのもの）は結果ではない。** 開けたかどうかしか
        // 分からないので、済んだこととして返す
        const panel = await openSettingsPanel(context, work, aiRegistry);
        if (record?.kind && record.id) await panel.showRecord(record.kind, record.id, { view: "read" });
        return CHECK_COMPLETED;
      }
    )
  );

  // 人物相関図（設計書6.38）。引数に人物を取れる——設定資料パネルの
  // 「相関図」は、この道を通ってその人を中心に開く
  context.subscriptions.push(
    registerCommand(
      "novelai.openRelationGraph",
      async (node?: WorkNode, characterId?: string) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await showRelationGraph(work, characterId);
      }
    )
  );

  // 場所の略図（設計書6.93.10）。引数に場所を取れる——設定資料パネルの
  // 場所の「略図」は、この道を通ってその場所を選んだ状態で開く。AIは使わない
  context.subscriptions.push(
    registerCommand(
      "novelai.openLocationSketch",
      async (node?: WorkNode, locationId?: string) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await showLocationSketch(
          work,
          typeof locationId === "string" ? locationId : undefined
        );
      }
    )
  );

  // 年表（設計書6.39）。AIは使わない——材料はすべて既にある記録である
  context.subscriptions.push(
    registerCommand("novelai.openChronicle", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await showChronicle(work);
    })
  );

  /*
    場面検索と似た場面の検出（設計書6.19.10）。AIは使わない——相談と同じ
    ベクトル検索の索引（と語句一致）で探すだけ。本文へ飛ぶ道は1本だけ
    （`revealLocation.ts`）。原稿エディタで書いていればその画面のまま示す。
  */
  context.subscriptions.push(
    registerCommand("novelai.searchScenes", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await searchScenes(work, {
        revealInManuscript: (filePath, line) =>
          manuscriptProvider.revealLine(filePath, line),
      });
    }),
    registerCommand("novelai.findSimilarScenes", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await findSimilarScenes(work, {
        revealInManuscript: (filePath, line) =>
          manuscriptProvider.revealLine(filePath, line),
      });
    })
  );

  /*
    シーンメモ（設計書6.40）。AIは使わない——材料は本文の中の付箋だけ。

    **「次へ」「戻る」はパネルが開いていなくても効く。** 作者がキー割当
    （VS Code の設定）だけで使う道であり、そのために画面を開かせない。
  */
  context.subscriptions.push(
    /*
      2つ目の引数 `{ preserveFocus: true }` は、検知が終わって提案パネルの側から
      開くとき（作者の裁定 2026-10-04。`ProposalPanel.replaceContents`）。
      書いている手からフォーカスを奪わない。キー・メニューから押したときは無い
    */
    registerCommand(
      "novelai.openSceneMemos",
      async (node?: WorkNode, options?: { preserveFocus?: boolean }) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await showSceneMemos(work, undefined, options?.preserveFocus === true);
      }
    ),
    /*
      期限切れ指摘消去（設計書6.96.4）。

      **期限切れは隠れているだけで、ファイルには在る。** 消えるのはここを
      押したときだけで、機械は勝手に消さない——時計のずれや、ノートPCを
      久しぶりに開いたときに、**作者が見る前に消える**のを防ぐため。
    */
    registerCommand("novelai.pruneFindings", async (node?: WorkNode) => {
      // 作品の右クリックからは、その作品だけ
      if (node && node.type === "work") return pruneFindings(node.work);
      const works = registry.list();
      if (works.length === 0) {
        vscode.window.showInformationMessage("作品が登録されていません。");
        return;
      }
      if (works.length === 1) return pruneFindings(works[0]);
      /*
        **メニューから押したときは、必ず訊く**（作者の依頼、2026-09-23
        「全作品を選択できるようにしてください」）。`resolveWork` は画面で
        指している作品があれば訊かずにそれを使うので、そのままでは
        「すべての作品」を選ぶ機会が来ない。消す操作なので、黙って
        1作品に決めないほうが安全でもある。
      */
      const target = await chooseFindingsTarget(works);
      if (!target) return;
      if (target === "all") return pruneFindingsAcrossWorks(works);
      return pruneFindings(target);
    }),
    /*
      出先の原稿箱を取り込む（設計書6.115「GitHub 経由」）。同期のあとの知らせの
      ［取り込む］は作品を渡して呼ぶ（どの作品かは知らせが名指ししている）
    */
    registerCommand(
      "novelai.importOutboxInbox",
      async (node?: WorkNode | { type: "work"; work: WorkEntry }) => {
        const work =
          node && node.type === "work" ? node.work : await resolveWork(undefined, registry);
        if (!work) return;
        /*
          **先に GitHub から受け取る**（作者の判断 2026-11-01）。受け取りは同期の係の
          受け取るだけの口（`gitSync.receive`）1つに任せる：取り寄せて、遅れていれば早送りで
          取り込む。**問いも知らせも出さない**口なので、何と言うかは原稿箱の知らせの1つに
          まとまる（`gitSync.pull` は未記録の変更で問いを出してすぐ戻り、問いと「受け取れ
          なかった」が並んでいた）。受け取りの最中は「原稿箱に N件届いています」も出さない
        */
        await importOutboxInbox(work, {
          receive: async (target) => {
            if (!canRunProcesses() || !gitSync.receive) {
              return {
                kind: "skipped",
                reason: "ブラウザ版では GitHub から受信できないため、受信済みの分だけを確認しました。",
              };
            }
            const outcome = await gitSync.receive(target);
            switch (outcome.kind) {
              case "received":
              case "nothing":
                return { kind: "received" };
              case "skipped":
                return {
                  kind: "skipped",
                  reason: outcome.reason,
                  ...(outcome.next ? { next: outcome.next } : {}),
                };
              case "conflicted":
                return {
                  kind: "skipped",
                  reason:
                    "2台で同じ箇所を直して、どちらの文を残すか決まっていないファイルがあります。" +
                    conflictFixHint(true),
                  next: "saveAndSync",
                };
              case "failed":
                // **`skipped` に畳まない**（2026-11-02）。畳むと原稿箱の知らせが「受け取らなかった」
                // 理由の文になり、取り込んだ箱が手元に届いていた分だけだと言えなかった。
                // 何が悪かったかは受け取りの口がログへ残し済み（理由は当てない。実装ルール5）
                return { kind: "failed" };
            }
          },
        });
      }
    ),
    registerCommand("novelai.nextSceneMemo", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await jumpSceneMemo(work, "next", sceneMemoDeps);
    }),
    registerCommand("novelai.prevSceneMemo", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await jumpSceneMemo(work, "prev", sceneMemoDeps);
    }),
    /*
      「ここにメモを追加」。

      **原稿エディタを先に見る。** あちらは `TextEditor` を持たないので
      `activeTextEditor` からは辿れない（見ているのが原稿エディタでも、
      素のエディタで開いた別のファイルが「作業中」として返る）。
    */
    registerCommand("novelai.addSceneMemo", async () => {
      // 本体と、編集者モードでの分かれ道は features/sceneMemoCommand.ts（設計書5.6.1.1）
      await addSceneMemoHere((document, range, kind) =>
        proposeByHandInWork(registry, document, range, kind)
      );
    }),
    /*
      「直しを提案する」（編集者モード。設計書5.6.1.1。作者の指示 2026-11-01）。
      選んだ所への直した案と理由を、本文に書かず提案として置く。

      右クリックのほか、詳細メニュー（作品管理 → 編集部連携）からも押せる
      （作者の決定 2026-11-01）。モードの確かめ・原稿エディタへの頼み返し・
      選んでいないときの案内は features/handProposal.ts の `proposeEditFromCommand`
    */
    registerCommand("novelai.proposeEditByHand", async () => {
      await proposeEditFromCommand({
        askManuscript: () => askProposeEditInActiveManuscript(),
        activeEditor: () => vscode.window.activeTextEditor,
        propose: (document, range) =>
          proposeByHandInWork(registry, document, range, "edit"),
      });
    })
  );

  // 時期・系統を作る流れ（6.39.3）。年表の中からも同じ関数を呼ぶ
  context.subscriptions.push(
    registerCommand("novelai.editTimeline", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await editTimeline(work);
      // 開きっぱなしの年表が古いままでは、作った手応えがない
      await refreshChronicle(work.id);
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.generateSettingsDocs",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        /*
          **種類を選ぶ**（作者の判断 2026-11-02。`core/settingsDocChoices.ts`）。
          種類ごとの「一覧を生成」4つをここへまとめ、組織も選べるようにした。
          先頭の「すべて」は Enter だけで今までどおり全部を書き出す
        */
        const picked = await showQuickPickKeepingFocus(
          [
            ...SETTINGS_DOC_CHOICES.map((choice) => ({
              label: choice.label,
              description: choice.description,
              choice,
            })),
            cancelItem(),
          ],
          { title: `どの資料を書き出しますか（${abbreviateTitle(work.title)}）` }
        );
        if (!picked || !("choice" in picked)) return;
        await generateSettingsDocs(
          work,
          picked.choice.kinds ? { kinds: picked.choice.kinds } : {}
        );
      }
    )
  );

  // 提供先を選んだ書き出し（設計書6.75）。全部入りとは別のファイルを作る
  context.subscriptions.push(
    registerCommand(
      "novelai.exportSettingsForAudience",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await exportSettingsForAudience(work);
      }
    )
  );

  // 種別ごとの書き出し。JSONを1種類だけ直したときに、
  // その一覧だけを作り直せるようにする。
  // **パレットからは外した**（作者の判断 2026-11-02）。入口は「設定資料集出力」で
  // 種類を選ぶ形。ID を呼ぶ所が残っていても壊れないよう、命令は残す
  for (const [command, kind] of [
    ["novelai.generateCharacterDocs", "characters"],
    ["novelai.generateLocationDocs", "locations"],
    ["novelai.generateAbilityDocs", "abilities"],
    ["novelai.generateWorldDocs", "world"],
  ] as const) {
    context.subscriptions.push(
      registerCommand(command, async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await generateSettingsDocs(work, { kinds: [kind] });
      })
    );
  }

  /**
   * 種別ごとのAI抽出。
   *
   * **AIへの問い合わせは絞らない。** 1回の応答に全種別が入っており、
   * 応答はチャンク単位でキャッシュされる。そのため「人物を抽出」の
   * あとに「場所を抽出」を実行してもAIは呼ばれず、同じ応答から
   * 場所を取り出して保存するだけになる（料金も待ち時間も増えない）。
   */
  for (const [command, kind, label] of [
    ["novelai.extractCharactersOnly", "characters", "人物"],
    ["novelai.extractLocationsOnly", "locations", "場所"],
    ["novelai.extractAbilitiesOnly", "abilities", "能力"],
    ["novelai.extractOrganizationsOnly", "organizations", "組織"],
    ["novelai.extractWorldOnly", "world", "世界観"],
  ] as const) {
    context.subscriptions.push(
      registerCommand(command, async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        // 未保存は実行の確認の窓で保存する（作者の判断 2026-11-02。`features/presave.ts`）
        const saved = await extractCharacters(work, aiRegistry, {
          kinds: [kind],
          // 抽出後の「提案を見る」を提案パネルへ通す（設計書6.57.1）
          proposalPanel,
          presave: preparePresave(work, `${label}の抽出`),
        });
        if (saved !== "done") return;

        // 保存した種別の資料（Markdown）だけを作り直す
        await generateSettingsDocs(work, { kinds: [kind] });
        treeProvider.refresh(work.id);
        highlighter.invalidate();
        refreshActionBadges(work.id);
      })
    );
  }

  /*
    別のパソコンの Ollama・LM Studio を Tailscale の住所で登録する（設計書6.78の18）。
    **ブラウザ版では手元のAIを選べない**（5.8）ので、メニューからは隠し、ほかの道から
    呼ばれたら理由を出す（`processAvailability.ts`）
  */
  const remoteLocalAiHandler =
    (
      command: string,
      run: (remote: typeof import("./features/remoteLocalAi.js")) => Promise<unknown>
    ) =>
    async () => {
      if (!canRunProcesses()) {
        void vscode.window.showWarningMessage(describeProcessesBlocked(command));
        return;
      }
      await run(await import("./features/remoteLocalAi.js"));
    };
  context.subscriptions.push(
    registerCommand(
      "novelai.registerRemoteAi",
      remoteLocalAiHandler("novelai.registerRemoteAi", (remote) =>
        remote.registerRemoteLocalAi(remote.vscodeRemoteLocalAiDeps())
      )
    ),
    registerCommand(
      "novelai.checkRemoteAi",
      remoteLocalAiHandler("novelai.checkRemoteAi", (remote) =>
        remote.checkRegisteredRemoteLocalAi(remote.vscodeRemoteLocalAiDeps())
      )
    ),
    registerCommand(
      "novelai.unregisterRemoteAi",
      remoteLocalAiHandler("novelai.unregisterRemoteAi", (remote) =>
        remote.unregisterRemoteLocalAi(remote.vscodeRemoteLocalAiDeps())
      )
    )
  );

  configureTypoLearning(fallbackLogRoot);
  context.subscriptions.push(
    registerCommand("novelai.manageTypoLearning", async () => {
      if (!canRunProcesses()) {
        void vscode.window.showWarningMessage(describeProcessesBlocked("novelai.manageTypoLearning"));
        return;
      }
      await manageTypoLearning();
    }),
    // 設定の画面から直に変えたときも、確認の窓を通す
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(TYPO_LEARNING_SETTING)) void reconcileTypoLearningConsent();
    })
  );
  void reconcileTypoLearningConsent();

  context.subscriptions.push(
    registerCommand("novelai.unloadLocalModels", async () => {
      if (!canRunProcesses()) {
        void vscode.window.showWarningMessage(describeProcessesBlocked("novelai.unloadLocalModels"));
        return;
      }
      const unload = await import("./features/unloadLocalModels.js");
      await unload.unloadLocalModels(unload.vscodeUnloadDeps());
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.testAI", async () => {
      // 接続の確認は「AI設定で選んだAI」に対して行う。
      // 機能ごとの割当は、それぞれ割り当てるときに生成まで試している
      const resolved = aiRegistry.resolve("default");
      if (!resolved) {
        vscode.window.showInformationMessage(
          "AIが設定されていません。「AI設定」から設定してください。"
        );
        return;
      }
      const result = await withProgress("接続を確認しています…", () =>
        resolved.provider.testConnection()
      );
      // 3つの結果はどれも actions.log へ1行残す。知らせは消えると何も残らず、
      // 実機確認で裏付けられないため（features/aiConnectionLog.ts）
      logLine(
        connectionCheckLogLine(resolved.provider.id, resolved.model, {
          stage: "list",
          ok: result.ok,
          message: result.message,
          modelCount: result.modelCount,
        })
      );
      if (!result.ok) {
        vscode.window.showErrorMessage(result.message);
        return;
      }

      // モデル一覧が引けても生成できるとは限らない。
      // 残高不足・権限不足は一覧では表に出ず、
      // 抽出を走らせたあとで初めて分かることになる（実際に起きた）
      const probe = await withProgress("実際に生成できるか試しています…", () =>
        probeGeneration(resolved.provider, resolved.model)
      );
      if (!probe.ok) {
        const probeMessage = probe.message ?? "生成できませんでした。";
        // 前は AIError のときだけ複数行の記録を残していた。1行の形へ寄せ、
        // AIError でない例外（種別が無い）も残す
        logLine(
          connectionCheckLogLine(resolved.provider.id, resolved.model, {
            stage: "generate",
            ok: false,
            kind: probe.error?.kind,
            detail: probe.error?.detail,
            message: probeMessage,
          })
        );
        const action = await vscode.window.showErrorMessage(
          probeMessage,
          "ログを表示",
          "閉じる"
        );
        if (action === "ログを表示") showLog();
        return;
      }

      const info = await aiRegistry.resolveModelInfo("default");
      const detail = info
        ? `${info.displayName}（${info.parameterSize ?? "?"} / 文脈 ${
            info.contextWindow
          }）`
        : resolved.model;
      const doneMessage = `${result.message}\n使用中: ${detail}\n生成も確認しました。`;
      logLine(
        connectionCheckLogLine(resolved.provider.id, resolved.model, {
          stage: "done",
          ok: true,
          message: doneMessage,
        })
      );
      vscode.window.showInformationMessage(doneMessage);
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.extractSettings",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;

        // 未保存は実行の確認の窓で保存する（作者の判断 2026-11-02。`features/presave.ts`）。
        // 確認で取りやめた回は "cancelled" が返る
        const extracted = await extractCharacters(work, aiRegistry, {
          // 抽出後の「提案を見る」を提案パネルへ通す（設計書6.57.1）
          proposalPanel,
          presave: preparePresave(work, "設定資料の抽出"),
        });
        treeProvider.refresh(work.id);
        // 抽出で承認待ちが増えることがある。押さなくても気づけるよう数え直す
        refreshActionBadges(work.id);
        // 抽出で増えた用語を本文のハイライトへ反映する。
        // 設定JSONは拡張機能が直接書くのでエディタの保存イベントが起きず、
        // ここで作り直さないと再読み込みまで古い索引のままになる
        highlighter.invalidate();

        // 抽出したJSONから資料Markdownまで一度に作る。
        // 抽出結果の要約はすでに出しているので、成功は再通知しない。
        if (extracted === "done") {
          await generateSettingsDocs(work, { silent: true });
          return CHECK_COMPLETED;
        }
        /*
          **抽出できなかった回を「済んだ」と言わない。** 確認で断った・途中で
          中止した回は取りやめ、AIが未設定・本文が無い・保存に失敗した回は
          失敗と名乗る（精査 R15。以前は真偽だけで、取りやめも「失敗しました」
          と内訳に出ていた）。まとめ実行は失敗では止まらないので、残りの段は
          これまでどおり走る
        */
        if (extracted === "cancelled") return CHECK_CANCELLED;
        return CHECK_FAILED;
      }
    )
  );

  /*
    設定一括抽出（この話）（作者の頼み 2026-12-23。設計書6.17.2「この話だけの抽出」）。

    **作品を訊かない。** 前に出ている原稿の話だけを読むので、作品も話もそこから決まる。
    決まらなければ、別の作品で走らせずに理由を言って止める。

    入口は、原稿エディターの［補助］→［設定一括抽出］・詳細メニュー・相談・
    コマンドパレット。原稿エディターと相談は**話を指して**呼ぶ（前面のタブから推し量ると、
    別の列の面を押した直後や、相談の画面が前にあるときに外れる）
  */
  context.subscriptions.push(
    registerCommand(
      "novelai.extractSettingsEpisode",
      async (picked?: EpisodeExtractPick, at?: { line?: number }) => {
        // パレットの項目は隠してあるが、キーや別の命令から呼ばれることがある（設計書5.6）
        if (isEditorMode()) {
          void vscode.window.showWarningMessage(
            describeBlocked("novelai.extractSettingsEpisode")
          );
          return CHECK_CANCELLED;
        }
        const request = episodeRequestFor(picked?.episode?.filePath, at?.line, frontEpisodeRequest());
        const found = request
          ? workForFile(registry.list(), request.filePath)
          : undefined;
        // 相談から来た作品の印（`markInferredWork`）を落とさない。落とすと「以降は訊かない」が確認を飛ばす
        const work = found && picked?.work?.id === found.id ? picked.work : found;
        if (!request || !work) {
          void vscode.window.showWarningMessage(EPISODE_NOT_FOUND_MESSAGE);
          return CHECK_CANCELLED;
        }
        // 入口の関門は、前に出ている原稿と別の作品を見ていることがある。決まった作品で見直す
        const ref: WorkRef = { type: "work", work };
        if ((await guardWorkKind("novelai.extractSettingsEpisode", [ref])) === "stop") {
          return CHECK_CANCELLED;
        }
        // 打った直後に押されることが多い。打った字を文書へ当て終えてから未保存を数える
        if (!(await settleManuscriptsOf(work, EPISODE_EXTRACT_LABEL))) return CHECK_CANCELLED;

        const extracted = await extractCharacters(work, aiRegistry, {
          proposalPanel,
          presave: preparePresave(work, EPISODE_EXTRACT_LABEL),
          episode: request,
        });
        // ここから先は作品全体の一括抽出（上）と同じ後始末
        treeProvider.refresh(work.id);
        refreshActionBadges(work.id);
        highlighter.invalidate();
        if (extracted === "done") {
          await generateSettingsDocs(work, { silent: true });
          return CHECK_COMPLETED;
        }
        if (extracted === "cancelled") return CHECK_CANCELLED;
        return CHECK_FAILED;
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.manageKeepWords",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        await manageKeepWords(work);
        return CHECK_COMPLETED;
      }
    )
  );

  /*
    作家タイプ診断と、はじめの案内（設計書6.90。作者の依頼 2026-09-13）。

    **6.86 とは別の診断である。** あちらは人柄（AIの言い方を変える）、
    こちらはやり方（はじめに案内する操作を変える）。AIは呼ばない——
    はじめて使う日に、AIの準備ができていなくても最後まで通れるようにしてある。
  */
  context.subscriptions.push(
    registerCommand("novelai.runWriterDiagnosis", async () => {
      const { runWriterDiagnosis } = await import(
        "./features/writerDiagnosis.js"
      );
      await runWriterDiagnosis(writerDiagnosisDeps());
    })
  );

  /**
   * 診断の画面へ渡すもの。**押せない案内を並べないため**に、
   * 作品があるかと、いまの助言方針を見せる
   */
  function writerDiagnosisDeps() {
    return {
      profiles: writerProfiles,
      hasWork: () => registry.list().length > 0,
      /*
        はじめの案内で使う作品（設計書6.90.7）。ほかの操作と同じ決め方
        （1作だけならそれ・選んだ作品・無ければ選ばせる）をそのまま使う。
        案内の側で一度だけ呼ぶ
      */
      pickWork: () =>
        resolveWork(undefined, registry, {
          title: "はじめの案内で使う作品を選択",
        }),
      /*
        **9問の答えは、作者ごとの既定へ置く**（設計書6.90.2）。
        使用開始時にはまだ作品が1つも無いので、作品ごとの置き場には書けない。
        作品ができたら相談がここから始まる（`getEffective`）。
      */
      adviceDefault: {
        get: () => advicePolicies.getDefault(),
        set: (profile: AdviceProfile) => advicePolicies.setDefault(profile),
      },
      /*
        **「いま：」は相談で実際に使うものを出す**（点検、2026-09-23）。
        相談の対象の作品（開いているファイル、無ければ相談で選んだ作品）、
        それも無ければ登録が1作だけのときのその作品で引く。作品が決まらなければ
        既定——相談も、作品が決まらないときは既定を使う
      */
      adviceInUse: () => {
        const works = registry.list();
        const id =
          workChatPanel.currentWorkId() ??
          (works.length === 1 ? works[0].id : undefined);
        return advicePolicies.getFor(id);
      },
      // **読者としての好み（6.101）も、作家タイプ診断から答えられる**
      // （作者の裁定、2026-09-23。診断の入口を1つにした）
      authorReader: {
        get: () => authorReaderTypes.get(),
        set: (profile: AuthorReaderProfile) => authorReaderTypes.set(profile),
      },
    };
  }

  // 相談の助言方針（設計書6.86）。AIは呼ばない——答えるのは作者本人だけで、
  // 会話ログからの推定はしない
  context.subscriptions.push(
    registerCommand(
      "novelai.setAdvicePolicy",
      async (node?: WorkRef) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        // 読者タイプの記録を渡す——似た1問の答えを写すため（2026-09-23）
        await setAdvicePolicy(work, advicePolicies, authorReaderTypes.get());
      }
    )
  );

  /*
    作者自身の読者タイプ（設計書6.101）。AIは呼ばない——答えるのは作者本人。

    **作品を選ばせに行かない。** ここで保存するのは作者ごとの答えで、
    作品の情報ではない。作品が一つに定まるとき（節点から呼ばれた／
    登録が1作だけ）にだけ、その作品のターゲット読者と突き合わせて見せる。
    作品ごとの見え方は、ターゲット読者診断の紙のほうに出る。
  */
  context.subscriptions.push(
    registerCommand(
      "novelai.setAuthorReaderType",
      async (node?: WorkRef) => {
        const works = registry.list();
        const work =
          node && node.type === "work"
            ? node.work
            : works.length === 1
              ? works[0]
              : undefined;

        const { setAuthorReaderType } = await import(
          "./features/authorReaderTypeDiagnosis.js"
        );
        // 助言の受け方の記録を渡す——似た1問の答えを写すため（2026-09-23）。
        // 作品が定まればその作品の方針、無ければ作者ごとの既定
        await setAuthorReaderType(
          authorReaderTypes,
          work,
          advicePolicies.getFor(work?.id)
        );
      }
    )
  );

  // 伏線追跡（設計書6.35）。台帳と一覧・手で足す口・矛盾からの転送に加え、
  // 配置と回収の自動検知（P-25/P-26）。**検知は何も自動で保存しない**
  context.subscriptions.push(
    registerCommand(
      "novelai.openForeshadows",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry, { preferLast: true });
        if (!work) return;
        await openForeshadows(work);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.addForeshadow",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await addForeshadowByHand(work);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.setForeshadowStatus",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry, { preferLast: true });
        if (!work) return;
        await setForeshadowStatus(work);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.checkForeshadows",
      async (node?: WorkNode, options?: CheckRunOptions) => {
        const work = await resolveWork(node, registry, { preferLast: true });
        if (!work) return CHECK_CANCELLED;

        // 未保存のまま読むと、画面と違う本文から伏線を拾ってしまう
        const unsaved = await saveBeforeCheck(work, "伏線の検知");
        if (unsaved) return unsaved;

        const suiteConfirmed = isSuiteConfirmed(options);
        // **まとめ実行が札を持っているなら、機能側は取らない**（設計書6.76）
        const suiteHoldsRun = isSuiteHoldingRun(options);
        // **範囲を選べるのは誤字脱字だけではない**（設計書6.8.7）
        const scope = await resolveCheckScope(work, "foreshadow", {
          suiteConfirmed,
        });
        if (!scope) return CHECK_CANCELLED;
        const result = await withPanelProgress(
          work,
          "伏線を検知",
          (onProgress) =>
            checkForeshadows(work, aiRegistry, {
              filePaths: scope.filePaths,
              onProgress,
              suiteConfirmed,
              suiteHoldsRun,
            })
        );
        if (!result || result.cancelled) return CHECK_CANCELLED;

        // **絞って見たときも「検知した」と記録する**（誤字脱字と同じ）
        await recordCheck(work, "foreshadow");

        showForeshadowCandidates(proposalPanel, work, result.candidates);

        const parts = [`候補 ${result.candidates.length}件`];
        if (result.duplicateCount > 0) {
          // 黙って落とすと「なぜ出ないのか」が分からない
          parts.push(`既に登録済み ${result.duplicateCount}件を除外`);
        }
        if (result.rejectedCount > 0) {
          // 本文に無い箇所を「引用」してくることがある
          parts.push(`本文と合わない候補 ${result.rejectedCount}件を除外`);
        }
        if (result.failedChunks > 0) {
          parts.push(`読み取れなかった ${result.failedChunks}件`);
        }
        // **本文を開けなかった話は黙らない。** その話だけ検知の対象から
        // 抜けているのに、作者には「何も無かった」と見える
        if (result.unreadableEpisodes > 0) {
          parts.push(`読み込めなかった話 ${result.unreadableEpisodes}件（ログ参照）`);
        }
        notifyRunCompletion({
          headline: `伏線の検知${describeChosenScope(scope.kind)}`,
          parts,
          failedCount: result.failedChunks + result.unreadableEpisodes,
          aiFailures: result.aiFailures,
          tail:
            result.candidates.length > 0
              ? "伏線の記録へはまだ入れていません。 「提案」パネルで登録するものを選んでください。"
              : "",
        });
        return CHECK_COMPLETED;
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.checkForeshadowResolution",
      async (node?: WorkNode) => {
        /*
          **対になる `novelai.checkForeshadows` と流儀を揃えてある**
          （2026-09-21）。隣り合う機能なのにこちらだけ何も返さず、
          取りやめたことが呼んだ側へ伝わらなかった（設計書6.104）。
        */
        const work = await resolveWork(node, registry, { preferLast: true });
        if (!work) return CHECK_CANCELLED;

        // 未保存のまま読むと、画面と違う本文で回収を判定してしまう
        if (
          !(await saveDirtyDocumentsBeforeExtraction(work, "伏線の回収の確認"))
        ) {
          return CHECK_CANCELLED;
        }

        const result = await withPanelProgress(
          work,
          "伏線の回収を確認",
          (onProgress) =>
            checkForeshadowResolution(work, aiRegistry, { onProgress }),
          "か所"
        );
        if (!result || result.cancelled) return CHECK_CANCELLED;

        showForeshadowResolutions(proposalPanel, work, result.proposals);

        const parts = [
          `未回収 ${result.openCount}件のうち、回収されたと読める ${result.proposals.length}件`,
        ];
        if (result.rejectedCount > 0) {
          parts.push(`本文と合わない ${result.rejectedCount}件を除外`);
        }
        if (result.failedChunks > 0) {
          parts.push(`読み取れなかった ${result.failedChunks}件`);
        }
        if (result.unreadableEpisodes > 0) {
          parts.push(`読み込めなかった話 ${result.unreadableEpisodes}件（ログ参照）`);
        }
        notifyRunCompletion({
          headline: "伏線の回収の確認",
          parts,
          failedCount: result.failedChunks + result.unreadableEpisodes,
          aiFailures: result.aiFailures,
          tail:
            result.proposals.length > 0
              ? "伏線の記録はまだ変えていません。 「提案」パネルで確認してから決めてください。"
              : "",
        });
        return CHECK_COMPLETED;
      }
    )
  );

  /*
    校正のまとめ実行（設計書6.80）。

    **ここでは処理を持たない。** 走らせるのは既にあるコマンドで、確認・
    見積もり・札・通知は各機能のものをそのまま通す。まとめ側が持つのは
    「どれを・どの順で」と「終わったあとの内訳」だけである。
  */
  /**
   * 校正のまとめ実行へ渡すもの（作品全体・この話・走らなかった分の走らせ直しで共用）。
   * **AI の確かめ（設計書6.120.7）も、走らせ直しの口も、ここで1か所に組む**
   */
  const suiteAi = suiteAiDeps(aiRegistry);
  /*
    **走らなかった分の走らせ直しも、命令として呼ぶ**（設計書6.120.7）。関数を直に
    呼ぶと命令の包み（種類の関門・AI の関所・前提の関門・実行中の札・記録の書き先・
    終わりの知らせ）を通らず、まとめ実行の最中にもう1本が重なって始まった。
    何を走らせ直すかは第2引数の印（`core/skippedRerunArgs.ts`）で受け手へ渡す
  */
  const rerunSuite = async (
    work: WorkEntry,
    ids: readonly ProofreadingCheckId[],
    episodeFile: string | undefined
  ): Promise<void> => {
    await vscode.commands.executeCommand(
      PROOFREADING_SUITE_COMMAND,
      { type: "work", work } satisfies WorkRef,
      skippedRerunArgs(ids, episodeFile)
    );
  };
  const rerunFinish = async (
    work: WorkEntry,
    ids: readonly FinishStepId[]
  ): Promise<void> => {
    await vscode.commands.executeCommand(
      FINISH_NEW_WORK_COMMAND,
      { type: "work", work } satisfies WorkRef,
      skippedRerunArgs(ids)
    );
  };
  const suiteDepsFor = (
    work: WorkEntry,
    episodeFile: string | undefined,
    retryIds?: ProofreadingSuiteDeps["retryIds"]
  ): ProofreadingSuiteDeps => ({
    presave: preparePresave(work, episodeFile ? "校正一括実行（この話）" : "校正の一括実行"),
    memento: verifiedState(context.globalState),
    // 内訳は提案パネルの残り件数から数える（設計書6.37.3）。
    // 各機能の戻り値を覗くと、機能ごとに違う数え方を写すことになる
    remainingIn: (category) => proposalPanel.remainingIn(work, category),
    // 確認に出す量の見積もり。**取れなくても確認は出す**ので、
    // ここで失敗しても呼び出し側は止まらない
    estimate: (checks) => collectSuiteEstimate(work, aiRegistry, checks, episodeFile),
    episodeFile,
    ai: suiteAi,
    retryIds,
    // 終わりのまとめの［鍵を直して、走らなかった分だけ走らせる］。走らせ直しも
    // 命令の包みと同じ確認（処理量と料金の目安）を通す
    rerun: (ids) => rerunSuite(work, ids, episodeFile),
  });
  /*
    **鍵を登録し直したら、直前のまとめ実行で走らなかった機能を一度だけ訊く**
    （作者の頼み 2026-12-06 の4。設計書6.120.7）。鍵の知らせはどの鍵でも鳴るので、
    確かめ直して灰色が消えたときだけ訊く（`offerSkippedSuiteRerun`）
  */
  /**
   * 支援機能全工程実行へ渡すもの（ふだん・走らなかった段の走らせ直しで共用）。
   * AI の確かめ（設計書6.120.7）は校正のまとめ実行と同じ部品を、全工程実行の段の
   * 割り当て（資料・あらすじの段を含む表）で組む
   */
  const finishAi = suiteAiDeps<FinishStepId>(aiRegistry, FINISH_ASSIGNED_FEATURE);
  const finishDepsFor = (
    work: WorkEntry,
    retryIds?: FinishNewWorkDeps["retryIds"]
  ): FinishNewWorkDeps => ({
    // 内訳は提案パネルの残り件数から数える（設計書6.37.3）
    remainingIn: (category) => proposalPanel.remainingIn(work, category),
    // 確認に出す量の見積もり。**取れなくても確認は出す**
    estimate: (steps) => collectFinishEstimate(work, aiRegistry, steps),
    ai: finishAi,
    retryIds,
    // 終わりの知らせの［鍵を直して、走らなかった分だけ走らせる］。走らせ直しも
    // 命令の包みと同じ確認（処理量と料金の目安）を通す
    rerun: (ids) => rerunFinish(work, ids),
  });
  /*
    **鍵を登録し直したら、直前のまとめ実行・全工程実行で走らなかった分を一度だけ
    訊く**（作者の頼み 2026-12-06 の4。設計書6.120.7）。覚えは両方で1つなので、
    訊くのはどちらか一方だけ（直前に走らせたほう）
  */
  context.subscriptions.push(
    context.secrets.onDidChange(() => {
      // 鍵は AI の選び方の窓の途中で保存される。窓が閉じてから訊く（途中で窓を閉じさせない）
      whenAiSetupClosed(() => {
        void (async () => {
          await offerSkippedSuiteRerun(suiteAi, rerunSuite);
          await offerSkippedFinishRerun(finishAi, rerunFinish);
        })().catch((error: unknown) => {
          logFailure("走らなかった分の走らせ直し", {
            理由: error instanceof Error ? error.message : String(error),
          });
        });
      });
    })
  );

  context.subscriptions.push(
    registerCommand(
      PROOFREADING_SUITE_COMMAND,
      async (node?: WorkRef, rerunArgs?: unknown) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        /*
          **走らなかった分の走らせ直し**（設計書6.120.7）は、第2引数の印で来る。
          話の場所も印から読む（新しく作った節点は原稿の控えに載っていない）。
          段は「この話」かどうかで選べる一覧が違うので、その一覧にあるものだけ通す
        */
        const rerun = skippedRerunOf<ProofreadingCheckId>(rerunArgs, (file) =>
          (file ? EPISODE_PROOFREADING_CHECKS : PROOFREADING_CHECKS).map(
            (check) => check.id
          ),
          work.folderPath
        );
        if (rerun.kind === "invalid") {
          // 印なのに段が読めない・話の場所が作品の外。ふだんの実行（全部の段を選ぶ画面）へは落とさない
          useLogFile(work.folderPath);
          logFailure("校正のまとめ実行の走らせ直し", {
            理由: "走らせ直す機能か話の場所を読めなかったので、走らせませんでした",
          });
          return CHECK_CANCELLED;
        }
        /*
          **原稿エディターのキー（Ctrl+Alt+A）からは、保存の確認を先に済ませる**
          （設計書6.25.10）。中の検知はそれぞれ「未保存の変更があります」を
          右下の知らせで訊くが、そこには Enter が届かない。ここで保存して
          おけば、中の検知は未保存を見つけずに進む
        */
        /*
          **未保存は、まとめ実行の確認の窓で保存する**（作者の判断 2026-11-02）。
          中の検知はそのあとに走るので、未保存を見つけずに進む（キーから来ても
          メニューから来ても同じ）
        */
        /*
          **原稿エディターの「校正一括実行（この話）」と Ctrl+Alt+A は、押した話だけで回す**
          （作者の答え 2026-11-27）。命令は作品全体と同じで、原稿から来た印
          （`manuscriptNodeFor` が控えた話）があるときだけ話の道になる。詳細メニュー・
          手順の案内などほかの入口は印を持たないので、今までどおり作品全体
        */
        const episodeFile =
          rerun.kind === "rerun" ? rerun.episodeFile : manuscriptKeyFileOf(node);
        await runProofreadingSuite(
          work,
          suiteDepsFor(work, episodeFile, rerun.kind === "rerun" ? rerun.ids : undefined)
        );
        /*
          **まとめ実行そのものは、走り切ったことしか名乗れない。**
          中の1つ1つが取りやめられたかは `runProofreadingSuite` が
          内訳として作者へ出しており、戻り値では返ってこない。
          ここで作り直すと数え方が2通りになる（設計書6.80）。
        */
        return CHECK_COMPLETED;
      }
    )
  );

  /*
    新しい作品を、ひと通り仕上げる（作者の指示、2026-09-19）。

    **まとめ実行と同じで、ここでは処理を持たない。** 走らせるのは既にある
    コマンドで、確認・見積もり・札・通知は各機能のものをそのまま通す。
    まとめ側が持つのは「どの段を・どの順で」「既にある段を飛ばす判断」
    「終わったあとの1枚」だけである。
  */
  context.subscriptions.push(
    registerCommand(FINISH_NEW_WORK_COMMAND, async (node?: WorkRef, rerunArgs?: unknown) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      // 走らなかった段の走らせ直し（設計書6.120.7）。段の一覧にあるものだけ通す
      const rerun = skippedRerunOf<FinishStepId>(
        rerunArgs,
        () => FINISH_STEPS.map((step) => step.id),
        work.folderPath
      );
      if (rerun.kind === "invalid") {
        // 印なのに段が読めない。ふだんの実行（全部の段）へは落とさない
        useLogFile(work.folderPath);
        logFailure("支援機能全工程実行の走らせ直し", {
          理由: "走らせ直す段を読めなかったので、走らせませんでした",
        });
        return;
      }
      await runFinishNewWork(
        work,
        finishDepsFor(work, rerun.kind === "rerun" ? rerun.ids : undefined)
      );
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.checkTypos",
      async (node?: WorkNode, options?: CheckRunOptions) => {
        const work = await resolveWork(node, registry, { preferLast: true });
        if (!work) return CHECK_CANCELLED;

        // 未保存のまま読むと、画面と違う本文を検知してしまう。
        // **保存は実行の確認の窓で訊く**（作者の判断 2026-11-02。`presaveForCheck`）
        const prepared = await presaveForCheck(work, "誤字脱字の検知", node, options);
        if (!prepared) return CHECK_CANCELLED;
        const { presave } = prepared;

        // **前回から書いた分だけに絞れる**（設計書6.8.7）。
        // 聞く意味があるときだけ聞く（一度も検知していない・全部が対象・
        // 1件も無い、のいずれでも聞かない）
        const suiteConfirmed = isSuiteConfirmed(options);
        // **まとめ実行が札を持っているなら、機能側は取らない**（設計書6.76）
        const suiteHoldsRun = isSuiteHoldingRun(options);
        const scope = await resolveTypoScope(work, {
          suiteConfirmed,
          // 「校正一括実行（この話）」から来たら、その話だけ（作者の答え 2026-11-27）
          suiteOnlyFile: suiteOnlyFileOf(options),
        });
        if (!scope) return CHECK_CANCELLED;

        const result = await withPanelProgress(
          work,
          "誤字脱字を検知",
          (onProgress) =>
            checkTypos(work, aiRegistry, {
              filePaths: scope.filePaths,
              onProgress,
              suiteConfirmed,
              suiteHoldsRun,
              presave,
            })
        );
        /*
          **中止は完了ではない**（ノートPCの実機、2026-09-23）。`checkTypos` は
          中止を `cancelled: true` の結果で返すので、`!result` だけでは
          すり抜け、中止の知らせと「完了しました。指摘 9件」が同時に出ていた。
          まとめ実行も、ここで CHECK_COMPLETED を返すと中止したのに次へ進む。
          「検知した」の記録も付けない（次回、同じ話が対象に出るように）
        */
        if (!result || result.cancelled) return CHECK_CANCELLED;

        // **絞って見たときも「検知した」と記録する。**
        // 記録しないと、次回また同じ話が「前回から書いた分」に出る
        await recordCheck(work, "typo");

        const shown = proposalPanel.showResults(work, result.issues);
        reportTypoCheckResult(
          `誤字脱字検知${describeChosenScope(scope.kind)}`,
          result,
          shown
        );
        return CHECK_COMPLETED;
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.checkNotation",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;

        // 未保存のまま読むと、画面と違う本文を数えてしまう
        const unsaved = await saveBeforeCheck(work, "表記ゆれの検知", node);
        if (unsaved) return unsaved;

        const result = await checkNotation(work);
        if (!result || result.cancelled) return CHECK_CANCELLED;
        // **0組のまま確定は「今回は揃えない」**（作者の実機報告、2026-09-05）。
        // 選択画面が既に理由を伝えているので知らせを重ねず、提案パネルも
        // 触らない。ただし止める意思ではないので、まとめ実行は次へ進む
        if (result.noGroupsChosen) return CHECK_COMPLETED;

        const shown = proposalPanel.showResults(work, result.issues, "表記ゆれ");

        /*
          **0組でも黙らない**（作者の報告、2026-08-21。「黙ると壊れていると
          受け取られる」）。ここは長く「知らせるものが無い」として打ち切って
          おり、相談パネルからの道だけが言い切っていた——同じ機能で言うことが
          違う状態だったので、**言い方の持ち主を `describeNotationResult` に
          一本化した**（設計書6.8.16）。

          件数は**提案パネルに残った数**を渡す。検知が作った数をそのまま
          言うと、前に適用済み・解消済みだったものまで数えて、パネルの
          見出しと食い違う（0.35.1でほかの検知に入れた数え方）。
        */
        vscode.window.showInformationMessage(
          describeNotationResult(result, shown)
        );
        return CHECK_COMPLETED;
      }
    )
  );

  /**
   * 名前の付け替え（設計書6.37.3）。
   *
   * **本文は提案パネル経由でしか書き換えない。** ここでするのは
   * 「置き換えの候補を作ってパネルへ渡す」ことと、資料の対応表を
   * 待ちとして覚えておくことだけである。
   */
  const runRenameFlow = async (
    work: WorkEntry,
    characterId?: string,
    suggested?: { name: string; reading?: string }
  ): Promise<void> => {
    // **待ちは作品ごとに1つしか持てない。** 黙って上書きすると、前の
    // 付け替えの資料が旧名のまま取り残され、対応表も消えて直しようがなくなる
    const waiting = loadPendingRename(verifiedState(context.workspaceState), work.id);
    if (waiting) {
      /*
        **資料への反映へ、ここから進めるようにする**（2026-09-24 B10①）。
        「人物名変更の資料反映」は詳細メニューから外したので、名前を
        言うだけでは作者はメニューを探して見つけられない。入口は、付け替えを
        終えたときの知らせのボタンと、コマンドパレットと、この確認である。
        ボタンの名前はメニューの項目から引く（写すと付け替えで古くなる）。
      */
      const applyLabel =
        findAction("novelai.applyRenameToRecords")?.label ?? "資料にも反映";
      const answer = await vscode.window.showWarningMessage(
        `「${waiting.oldName}」→「${waiting.newName}」の資料への反映が、` +
          "まだ完了していません。",
        {
          modal: true,
          detail:
            `この待ちは ${describeCreatedAt(waiting.createdAt)} に作りました。\n` +
            "新しい付け替えを作り終えると、この対応表は置き換わります" +
            "（前の付け替えは、資料に反映できなくなります）。\n" +
            `先に「${applyLabel}」を実行することもできます。\n` +
            "ここで取りやめれば、いまの待ちはそのまま残ります。",
        },
        applyLabel,
        "破棄して新しく始める"
      );
      if (answer === applyLabel) {
        await vscode.commands.executeCommand("novelai.applyRenameToRecords", {
          type: "work",
          work,
        });
        return;
      }
      if (answer !== "破棄して新しく始める") return;
    }

    // 未保存のまま読むと、画面と違う本文を走査してしまう
    if (!(await saveDirtyDocumentsBeforeExtraction(work, "名前の付け替え"))) {
      return;
    }

    const result = await renameCharacter(work, {
      characterId,
      suggestedName: suggested?.name,
      suggestedReading: suggested?.reading,
    });
    if (!result) return;

    // 資料を直すのは本文の適用が終わってから。対応表をここで預かる
    await savePendingRename(verifiedState(context.workspaceState), work.id, result.pending);

    if (result.issues.length > 0) {
      proposalPanel.showResults(work, result.issues, "名前の付け替え");
    }
    // 資料への反映へそのまま進めるボタンを付ける（押さなければ何もしない。待たない）
    announceRenameProposals(work, result.issues.length, result.pending.oldName);
  };

  /*
    **本文の置き換えを決め終えたら、資料への反映を訊く**（作者の判断 2026-11-01）。
    最初の知らせは「適用が済んだら」と言うだけで、1件ずつ決めているうちに沈む。
    待ち（対応表）が残っている作品だけ訊く——資料へ反映し終えた作品や、
    待ちを破棄した作品では、決め終えても何も出さない
  */
  proposalPanel.setOnCategorySettled((work, category) => {
    if (category !== "名前の付け替え") return;
    const pending = loadPendingRename(verifiedState(context.workspaceState), work.id);
    if (!pending) return;
    announceRenameSettled(work, pending);
  });

  context.subscriptions.push(
    registerCommand("novelai.checkNames", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return CHECK_CANCELLED;
      await openNameCheckPanel(context, work, {
        registry: aiRegistry,
        // 「登場箇所」は提案パネルの「本文を見る」と同じ道を通す
        revealInManuscript: (filePath, line) =>
          manuscriptProvider.revealLine(filePath, line),
        startRename: (target, characterId, suggested) =>
          runRenameFlow(target, characterId, suggested),
      });
      return CHECK_COMPLETED;
    })
  );

  context.subscriptions.push(
    registerCommand("novelai.renameCharacter", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await runRenameFlow(work);
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.applyRenameToRecords",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;

        const pending = loadPendingRename(verifiedState(context.workspaceState), work.id);
        if (!pending) {
          vscode.window.showInformationMessage(
            "待っている付け替えがありません。先に「人物名変更」を実行してください。"
          );
          return;
        }

        // **本文が残っているうちに資料だけ直すと、両者が食い違う。**
        // 止めはしないが、数を出してから決めてもらう
        const remaining = proposalPanel.remainingIn(work, "名前の付け替え");
        const answer = await vscode.window.showWarningMessage(
          `「${pending.oldName}」→「${pending.newName}」を資料にも反映します。`,
          {
            modal: true,
            detail:
              (remaining > 0
                ? `提案パネルに、まだ適用していない本文の置き換えが${remaining}件あります。\n`
                : // **0件は「全部当てた」とは限らない。** 提案パネルの一覧は
                  // 端末に残らないので、閉じて開き直すと0件になる
                  isFromEarlierSession(pending.createdAt)
                  ? "提案パネルの一覧は VS Code を閉じると消えます。" +
                    `この待ちは ${describeCreatedAt(pending.createdAt)} に作った` +
                    "ものです。本文の適用が完了しているか確認してから進めてください。\n"
                  : "") +
              "人物・能力・場所・組織・世界観・プロット・あらすじ・伏線を直します。\n" +
              "作者メモ（authorNotes）と資料用の補足には触れません。\n" +
              "取り消しは Git の「復元」から行えます。",
          },
          "資料も直す"
        );
        if (answer !== "資料も直す") return;

        // 途中で落ちても、押し直したときに直した資料を元の名前へ戻さないように、1件ごとに預け直す
        const result = await applyRenameToRecords(work, pending, (next) =>
          savePendingRename(verifiedState(context.workspaceState), work.id, next)
        );
        // **直せなかったものが残っているうちは、待ちを消さない。** 消すと
        // 対応表ごと失われ、作者は同じ入力をやり直すしかなくなる。
        // もう一度実行すれば、残りだけが直る
        if (result.failures.length === 0) {
          await clearPendingRename(verifiedState(context.workspaceState), work.id);
        } else if (result.done) {
          // 姓と名の入れ替えは、直した資料へもう一度当てると元の名前へ戻る。済んだものも預かる
          await savePendingRename(
            verifiedState(context.workspaceState),
            work.id,
            pendingForRetry(pending, result)
          );
        }

        highlighter.invalidate();
        treeProvider.refresh(work.id);
        refreshActionBadges(work.id);
        await refreshNameCheckPanel(work);
        // 開きっぱなしの相関図は、旧名のノードを出したままになる（6.38）
        await refreshRelationGraph(work.id);

        const told = describeRenameRecordsResult(pending, result);
        if (result.failures.length > 0) {
          void vscode.window.showWarningMessage(
            `${told}読める形にしてから、もう一度「人物名変更の資料反映」を実行してください` +
              "（変更する名前の組は保持しているため、残りだけが直ります）。"
          );
        } else {
          void vscode.window.showInformationMessage(told);
        }
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.checkDeviations",
      async (node?: WorkNode, options?: CheckRunOptions) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;

        // 未保存のまま読むと、画面と違う本文を照らしてしまう
        const unsaved = await saveBeforeCheck(work, "プロット逸脱の検知");
        if (unsaved) return unsaved;

        // プロットが無いときの理由を受ける口（矛盾検知と同じ形。設計書6.80）
        let missing = "";
        let missingReason = "";
        const suiteConfirmed = isSuiteConfirmed(options);
        // **まとめ実行が札を持っているなら、機能側は取らない**（設計書6.76）
        const suiteHoldsRun = isSuiteHoldingRun(options);
        // **範囲を選べるのは誤字脱字だけではない**（設計書6.8.7）
        const scope = await resolveCheckScope(work, "deviation", {
          suiteConfirmed,
          suiteOnlyFile: suiteOnlyFileOf(options),
        });
        if (!scope) return CHECK_CANCELLED;
        const result = await withPanelProgress(
          work,
          "プロット逸脱を検知",
          (onProgress) =>
            checkDeviations(work, aiRegistry, {
              filePaths: scope.filePaths,
              onProgress,
              suiteConfirmed,
              suiteHoldsRun,
              noteMissing: (note, reason) => {
                missing = note;
                missingReason = reason ?? "";
              },
            }),
          "話"
        );
        // **「飛ばした」であって「失敗」ではない**（作者の指摘、2026-09-06）
        if (missing) return checkSkipped(missingReason, missing);
        if (!result || result.cancelled) return CHECK_CANCELLED;

        proposalPanel.showDeviations(work, result.issues);

        const parts = [`指摘 ${result.issues.length}件`];
        if (result.ungroundedCount > 0) {
          // 照らした先がプロットに無いものは、根拠を持たない指摘である
          parts.push(
            `プロットに無いものを引いた ${result.ungroundedCount}件を除外`
          );
        }
        if (result.failedChunks > 0) {
          parts.push(`読み取れなかった ${result.failedChunks}話`);
        }
        // **本文を開けなかった話は黙らない。** その話だけ検知の対象から
        // 抜けているのに、作者には「何も無かった」と見える
        if (result.unreadableEpisodes > 0) {
          parts.push(`読み込めなかった話 ${result.unreadableEpisodes}件（ログ参照）`);
        }
        // **プロットを切ったことも黙らない**（設計書6.77の第2段）。
        // 末尾を落として問うたのに、作者からは「そこには指摘が無かった」と
        // 見える。検知の中で**一度だけ**組み立てた案内をそのまま出す
        if (result.plotTrimmedNote) parts.push(result.plotTrimmedNote);

        // **絞って見たときも「検知した」と記録する**（誤字脱字と同じ）
        await recordCheck(work, "deviation");

        notifyRunCompletion({
          headline: `プロット逸脱の検知${describeChosenScope(scope.kind)}`,
          parts,
          failedCount: result.failedChunks + result.unreadableEpisodes,
          aiFailures: result.aiFailures,
          tail:
            result.issues.length > 0
              ? "本文は書き換えていません。 プロットのほうが古いこともあります。"
              : "",
        });
        return CHECK_COMPLETED;
      }
    )
  );

  /**
   * 単話プロットのAI判定2種（P-27・P-28、設計書6.36.3）。
   *
   * **入口は1つにまとめる。** どの話の、どちらの判定かは
   * `pickEpisodePlotTarget` が決める——プロットモードの一覧から来たときは
   * 両方分かっているので訊き返さず、単話プロットを開いた状態の右クリック
   * からはファイル名で話数が分かる。
   */
  context.subscriptions.push(
    registerCommand("novelai.checkEpisodePlot", async (arg?: unknown) => {
      const ref = asEpisodePlotRef(arg);
      // 開いているファイルが単話プロットなら、その話数を使う
      // （右クリック・コマンドパレットのどちらから来ても同じ）
      const uri =
        arg instanceof vscode.Uri
          ? arg
          : vscode.window.activeTextEditor?.document.uri;
      const openedPath = uri ? fromUri(uri) : undefined;
      const openedChapter = openedPath
        ? episodePlotChapterOfPath(openedPath)
        : null;

      const openedWork =
        openedPath && (arg instanceof vscode.Uri || openedChapter !== null)
          ? inferredWorkOfPath(registry, openedPath)
          : undefined;

      // 作品を渡されたら（メニュー・前提の関門）それが先。開いている単話プロットで
      // 決めるのは、渡されなかったときとファイルの右クリックだけ
      const work =
        ref?.work ??
        (isWorkRefArg(arg) ? arg.work : undefined) ??
        openedWork ??
        (await resolveWork(undefined, registry));
      if (!work) return;

      // 開いている単話プロットの話数は、同じ作品のときだけ使う。
      // 別の作品の話数で走らせると、頼んでいない話を検査する
      const chapterHere =
        openedChapter !== null && openedWork?.id === work.id
          ? openedChapter
          : undefined;
      const target = ref
        ? { chapter: ref.chapter, check: ref.check }
        : await pickEpisodePlotTarget(work, {
            ...(chapterHere === undefined ? {} : { chapter: chapterHere }),
          });
      if (!target) return;

      if (target.check === "design") {
        // **本文は読まないが、単話プロットは読む。** 書きかけのまま
        // 走らせると、画面と違う箇条書きを送ることになる
        if (
          !(await saveDirtyDocumentsBeforeExtraction(
            work,
            "単話プロットの検査"
          ))
        ) {
          return;
        }
        const result = await withPanelProgress(
          work,
          "単話プロットを検査",
          (onProgress) =>
            checkEpisodePlotDesign(work, target.chapter, aiRegistry, {
              onProgress,
            }),
          "件"
        );
        if (!result || result.cancelled) return;

        proposalPanel.showEpisodePlotFindings(
          work,
          result.plotPath,
          result.findings
        );
        // 空の節があると、見られる観点が減る。**黙って減らさない**
        const parts = episodePlotCompletionParts({
          findings: result.findings.length,
          rejectedCount: result.rejectedCount,
          rejectSummary: result.rejectSummary,
          blanks: result.blanks,
        });
        notifyRunCompletion({
          headline: `${result.chapterLabel}の単話プロットの検査`,
          parts,
          failedCount: result.failed ? 1 : 0,
          aiFailures: result.aiFailures,
          // **指摘0件を黙らない**（プロンプト設計書1.9）。失敗した回には言わない
          tail: episodePlotReviewTail({
            findingCount: result.findings.length,
            failed: result.failed,
          }),
        });
        /*
          **良いところは講評の紙で、指摘より先に読めるように開く**（1.9）。
          提案パネルは指摘を処理する一覧なので、ほめ言葉は混ぜない
          （`core/episodePlotReview.ts` の説明）。返らなかった回は開かない
          ——「返りませんでした」だけの紙を毎回増やさない
        */
        if (!result.failed && result.strengths.length > 0) {
          await openGeneratedMarkdown(
            EPISODE_PLOT_REVIEW_KIND,
            renderEpisodePlotReview({
              chapterLabel: result.chapterLabel,
              strengths: result.strengths,
              strengthsDropped: result.strengthsDropped,
              findingCount: result.findings.length,
            }),
            undefined,
            { work }
          );
        }
        return;
      }

      if (
        !(await saveDirtyDocumentsBeforeExtraction(
          work,
          "単話プロットと本文の照合"
        ))
      ) {
        return;
      }
      const result = await withPanelProgress(
        work,
        "本文と単話プロットを照合",
        (onProgress) =>
          contrastEpisodePlot(work, target.chapter, aiRegistry, { onProgress }),
        "件"
      );
      if (!result || result.cancelled) return;

      proposalPanel.showEpisodePlotContrast(
        work,
        result.plotPath,
        result.episodePath,
        result.findings
      );
      // **切った後ろは見ていない。** 0件を「食い違いなし」と読ませない
      const parts = episodePlotCompletionParts({
        findings: result.findings.length,
        rejectedCount: result.rejectedCount,
        rejectSummary: result.rejectSummary,
        droppedChars: result.droppedChars,
      });
      notifyRunCompletion({
        headline: `${result.chapterLabel}の本文と単話プロットの照合`,
        parts,
        failedCount: result.failed ? 1 : 0,
        aiFailures: result.aiFailures,
        tail:
          result.findings.length > 0
            ? "本文もプロットも書き換えていません。 箇条書きのほうが古いこともあります。"
            : "",
      });
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.checkProofread",
      async (node?: WorkNode, options?: CheckRunOptions) => {
        const work = await resolveWork(node, registry, { preferLast: true });
        if (!work) return CHECK_CANCELLED;

        // 未保存のまま読むと、画面と違う本文を推敲してしまう。
        // **保存は実行の確認の窓で訊く**（作者の判断 2026-11-02。`presaveForCheck`）
        const prepared = await presaveForCheck(work, "推敲", node, options);
        if (!prepared) return CHECK_CANCELLED;
        const { presave } = prepared;

        const suiteConfirmed = isSuiteConfirmed(options);
        // **まとめ実行が札を持っているなら、機能側は取らない**（設計書6.76）
        const suiteHoldsRun = isSuiteHoldingRun(options);
        // **範囲を選べるのは誤字脱字だけではない**（設計書6.8.7）。
        // 原稿エディターのキー（Ctrl+Alt+P）からは「この話だけ」が先頭に並ぶ
        const scope = await resolveCheckScope(work, "proofread", {
          suiteConfirmed,
          currentFile: manuscriptKeyFileOf(node),
          suiteOnlyFile: suiteOnlyFileOf(options),
        });
        if (!scope) return CHECK_CANCELLED;
        const result = await withPanelProgress(work, "推敲", (onProgress) =>
          checkProofread(work, aiRegistry, {
            filePaths: scope.filePaths,
            onProgress,
            suiteConfirmed,
            suiteHoldsRun,
            presave,
          })
        );
        if (!result || result.cancelled) return CHECK_CANCELLED;

        // **絞って見たときも「検知した」と記録する**（誤字脱字と同じ）
        await recordCheck(work, "proofread");

        const shown = proposalPanel.showResults(work, result.issues, "推敲");

        // **誤字脱字と同じ数え方にする**（設計書6.8）。前に適用済み・
        // 解消済みだったものを「指摘」に数えると、パネルの見出しと食い違う。
        /*
          **落とした総数も、誤字脱字と同じ関数に言わせる**（0.75.4）。

          以前はここだけ `rejected: 0` を渡し、落とした件数を
          「AIの指摘のうち ◯件を落とした」と直書きしていた。同じことを
          言うのに**推敲だけ言い方が違う**うえ、数え方を直すときに
          ここが取り残される（誤字脱字・矛盾・伏線は
          `describeCheckRunCounts` を通る）。

          落とした総数を出す理由は変わらない（作者の裁定、2026-09-12）
          ——黙ると、**製品が何件捨てたのかを作者が知る手立てが無い**。
          総数を先に出し、下の3行は「うち」を付けて**内数だと分かる**ようにする。
          理由の内訳までは出さない（調べたいときは操作ログにある）。
        */
        const parts = describeCheckRunCounts({
          shown: shown.remaining,
          alreadyHandled: shown.handled,
          rejected: result.rejectedCount,
        });
        if (result.overBudgetCount > 0) {
          // 黙って絞ると「これで全部」と受け取られる
          parts.push(`うち上限を超えた ${result.overBudgetCount}件を絞り込み`);
        }
        if (result.monotonyDroppedCount > 0) {
          // AIの「〜た。が5連続」を数え直して外したぶん（2026-09-04）
          parts.push(`うち語尾の数え違い ${result.monotonyDroppedCount}件`);
        }
        if (result.monotonyMergedCount > 0) {
          // 同じ並びに何枚も出ていたぶん（2026-09-05）。黙って減らさない
          parts.push(
            `うち語尾単調の同じ連続 ${result.monotonyMergedCount}件をまとめた`
          );
        }
        if (result.failedChunks > 0) {
          parts.push(`読み取れなかった ${result.failedChunks}件`);
        }
        if (result.unreadableEpisodes > 0) {
          parts.push(`読み込めなかった話 ${result.unreadableEpisodes}件（ログ参照）`);
        }
        /*
          **ひらいた語は、作品の中でゆらぐ**（作者の裁定、2026-09-17）。

          推敲は箇所ごとの提案なので、同じ「丁度」でも採った箇所だけが
          ひらがなになる。その受け皿が表記ゆれ検知で、あちらは
          **漢字とかなの2通りが本文に出ている組だけ**を拾う——つまり
          推敲で1件でも採った時点で、作品全体を揃えられる状態になる。

          知らせるのは漢字ひらきの指摘が出たときだけ。無いときに出すと、
          関係のない案内が毎回付いてくることになる。
        */
        const openedKanji = result.issues.some(
          (issue) => issue.reason === "漢字ひらき"
        );
        notifyRunCompletion({
          headline: `推敲${describeChosenScope(scope.kind)}`,
          parts,
          // 本文を読めなかった話も「見ていない部分」なので、完了と言わない
          failedCount: result.failedChunks + result.unreadableEpisodes,
          aiFailures: result.aiFailures,
          tail: openedKanji
            ? "ひらいた語は、表記ゆれ検知で作品全体を統一できます。"
            : "",
        });
        return CHECK_COMPLETED;
      }
    )
  );

  /*
    異字同訓の使い分けの提案（設計書6.9.4、P-55）。推敲の仲間なので、推敲の
    すぐ後に置く。結果は提案パネルの分類「異字同訓」に並び、本文は［適用］を
    押したときだけ書き換わる（提案パネルの既存の道）
  */
  context.subscriptions.push(
    registerCommand(
      "novelai.checkIjiDokun",
      async (node?: WorkNode, options?: CheckRunOptions) => {
        const work = await resolveWork(node, registry, { preferLast: true });
        if (!work) return CHECK_CANCELLED;
        const prepared = await presaveForCheck(work, "異字同訓", node, options);
        if (!prepared) return CHECK_CANCELLED;
        const { presave } = prepared;
        const suiteConfirmed = isSuiteConfirmed(options);
        const suiteHoldsRun = isSuiteHoldingRun(options);
        const scope = await resolveCheckScope(work, "ijiDokun", {
          suiteConfirmed,
          currentFile: manuscriptKeyFileOf(node),
          suiteOnlyFile: suiteOnlyFileOf(options),
        });
        if (!scope) return CHECK_CANCELLED;
        const result = await withPanelProgress(work, "異字同訓", (onProgress) =>
          checkIjiDokun(work, aiRegistry, {
            filePaths: scope.filePaths,
            onProgress,
            suiteConfirmed,
            suiteHoldsRun,
            presave,
          })
        );
        if (!result || result.cancelled) return CHECK_CANCELLED;
        await recordCheck(work, "ijiDokun");
        // 分類名は文字のまま書く（まとめ実行の表と突き合わせる試験が、この呼び出しの
        // 文字を読む。`IJI_DOKUN_CATEGORY` と同じ値であることも試験が見る）
        const shown = proposalPanel.showResults(work, result.issues, "異字同訓");
        const parts = describeCheckRunCounts({
          shown: shown.remaining,
          alreadyHandled: shown.handled,
          rejected: result.rejectedCount,
        });
        if (result.failedBatches > 0) {
          parts.push(`読み取れなかった ${result.failedBatches}回`);
        }
        if (result.unreadableEpisodes > 0) {
          parts.push(`読み込めなかった話 ${result.unreadableEpisodes}件（ログ参照）`);
        }
        notifyRunCompletion({
          headline: `異字同訓${describeChosenScope(scope.kind)}`,
          parts,
          failedCount: result.failedBatches + result.unreadableEpisodes,
          aiFailures: result.aiFailures,
          tail: "",
        });
        return CHECK_COMPLETED;
      }
    )
  );

  /*
    ターゲット読者診断（設計書6.91。作者の依頼、2026-09-13）。

    **作家タイプ診断（6.90）と対になる。** あちらは作者ごと・AIなし、
    こちらは**作品ごと**で、宣言（9問・AIなし）と実像（本文から読む・
    AIを使う）の2階建てである。作品を選ばせるので、作品一覧の節点からも
    詳細メニューからも入れる。
  */
  context.subscriptions.push(
    registerCommand(
      "novelai.runReaderTargetDiagnosis",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        // **結末を名乗って返す**（0.74.12）。手順書きの段になったので、
        // 「画面で案内してもらう」が次へ進んでよいかを判断できる必要がある
        if (!work) return CHECK_CANCELLED;

        const { runReaderTargetDiagnosis } = await import(
          "./features/readerTargetDiagnosis.js"
        );
        // 作者自身の読者タイプ（6.101）を渡す。**未診断なら undefined** で、
        // そのときは紙の突き合わせの節がまるごと出ない（推測で埋めない）
        return runReaderTargetDiagnosis(
          work,
          aiRegistry,
          authorReaderTypes.get()
        );
      }
    )
  );

  /*
    旧「ターゲットシート」「3つの輪」は、押すと「ターゲット読者」の入口を
    開く（作者の裁定、2026-09-23「ターゲットシートと3つの輪は完全統合。
    読者診断はそのままでいい」。表は `core/commandForwards.ts`）。

    **作品の節点をそのまま渡す**——作品一覧の節点や相談から押されたとき、
    転送先で作品を選び直させない。**結末もそのまま返す**（手順書きの段の
    「画面で案内してもらう」が、先へ進んでよいかを判断できるように）。
  */
  for (const forward of COMMAND_FORWARDS) {
    context.subscriptions.push(
      registerCommand(forward.from, (...args: unknown[]) =>
        vscode.commands.executeCommand(forward.to, ...args)
      )
    );
  }

  /*
    「ターゲット読者」——診断・シート・3つの輪を1つの入口に（設計書6.108.6。
    作者の指摘、2026-09-22 未明）。

    中は3段（狙い → 書き方の判断 → 本文の実像）で、どの段も1枚のシートへ
    落ちる。3つの輪はシートの中の節（単独の紙は作らない。2026-09-23）。
    旧「ターゲット読者診断」はそのまま残してあり、旧「ターゲットシート」
    「3つの輪」はここへ転送する（上）。

    作品は `resolveWork` が決める——相談から入れば、相談と同じ「選んだ作品」を
    そのまま使い、選び直させない（設計書6.124.5）。

    **結末を名乗って返す**（手順書きの段。`core/procedures.ts`）。
  */
  context.subscriptions.push(
    registerCommand("novelai.openTargetReader", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return CHECK_CANCELLED;

      const { runTargetReader } = await import("./features/targetReader.js");
      return runTargetReader(work, aiRegistry, {
        authorReader: authorReaderTypes.get(),
        // シートの「書けたものの実績」（書いた日数）で執筆の記録を読む
        deviceId,
      });
    })
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.checkOpening",
      async (node?: WorkNode, options?: CheckRunOptions) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;

        // 未保存のまま読むと、画面と違う冒頭を診断してしまう
        const unsaved = await saveBeforeCheck(work, "冒頭診断");
        if (unsaved) return unsaved;

        // **まとめ実行の印を受け取る**（設計書6.80）。受けないと、
        // 「校正の段では確認は出しません」と言った先で確認が出て、
        // 画面を離れた作者を待たせたまま止まる（2026-09-19の実機）。
        // 札は取らない機能なので `suiteHoldsRun` は渡さない
        const suiteConfirmed = isSuiteConfirmed(options);

        // **完了の通知を出さない。** 結果そのものが文書として開くので、
        // 「できました」を重ねると画面の手前に確認が1枚増えるだけになる
        return await checkOpening(work, aiRegistry, { suiteConfirmed });
      }
    )
  );

  /*
    **矛盾検知の入口は1つ**（作者の裁定 A7・計画 C1、2026-09-23）。

    以前は「矛盾を検知」（設定資料と本文の照合、P-12）と「矛盾検知
    （事実の照合）」（話どうしの照合、設計書6.88）が詳細メニューに並び、
    どちらを押せばよいかを作者に決めさせていた。押した入口で
    「両方／設定との照合だけ／話どうしだけ」を選ぶ形にまとめた。

    - **設定資料が無いとき**は、押した時点で前提の関門
      （`features/prerequisiteGate.ts`）が「設定との食い違いは見られません。
      話どうしの照合だけ走ります」と知らせ、話どうしの照合へ進める
      （`core/prerequisites.ts` の代わりの道）。ここまで来るのは設定資料が
      あるときだけである
    - **まとめ実行では訊かない。** これまでどおり設定との照合だけを走らせる
      ——まとめ実行の選択肢の並び（`core/proofreadingSuite.ts`）は変えない
    - **両方を選んだら、1つずつ走らせる。** それぞれ走る前に処理量の確認が
      出る（2つを1枚の見込みに合わせるのは、確認の作りを2つとも組み替える
      別の作業）。選ぶ画面で「確認は2回出る」ことを先に言う
    - **1つ目を取りやめたら、2つ目も走らせない。** 取りやめた作者に、続けて
      別の確認を出すと「止めたのに止まらない」に見える
  */
  context.subscriptions.push(
    registerCommand(
      "novelai.checkContradictions",
      async (node?: WorkNode, options?: CheckRunOptions) => {
        const work = await resolveWork(node, registry, { preferLast: true });
        if (!work) return CHECK_CANCELLED;

        if (isSuiteConfirmed(options)) {
          return await runSettingsContradictions(work, options);
        }
        const route = await pickContradictionRoute();
        if (!route) return CHECK_CANCELLED;

        const runFacts = () =>
          vscode.commands.executeCommand<CheckCommandOutcome | undefined>(
            "novelai.checkFactContradictions",
            { type: "work", work } satisfies WorkRef
          );
        if (route === "facts") return (await runFacts()) ?? CHECK_CANCELLED;

        const settingsOutcome = await runSettingsContradictions(work, options);
        if (route === "settings" || settingsOutcome === CHECK_CANCELLED) {
          return settingsOutcome;
        }
        await runFacts();
        return settingsOutcome;
      }
    )
  );

  /**
   * 設定資料と本文の照合（P-12）。上の「矛盾検知」の1つ目の道で、
   * まとめ実行からはこれだけが走る。
   */
  async function runSettingsContradictions(
    work: WorkEntry,
    options?: CheckRunOptions
  ): Promise<CheckCommandOutcome> {
    // 未保存のまま読むと、画面と違う本文を突き合わせてしまう
    const unsaved = await saveBeforeCheck(work, "矛盾検知");
    if (unsaved) return unsaved;

    // **前提が無くて走れなかった理由を受ける**（設計書6.80）。まとめ実行
    // では警告のダイアログを出す場が無いので、理由を持ち帰って最後の
    // まとめへ並べる。この口を足すのはコマンドの側である
    let missing = "";
    let missingReason = "";
    const suiteConfirmed = isSuiteConfirmed(options);
    // **まとめ実行が札を持っているなら、機能側は取らない**（設計書6.76）
    const suiteHoldsRun = isSuiteHoldingRun(options);
    // **範囲を選べるのは誤字脱字だけではない**（設計書6.8.7）。
    // 219話で6時間かかる検知こそ、「まず10話だけ試す」が要る
    const scope = await resolveCheckScope(work, "contradiction", {
      suiteConfirmed,
      suiteOnlyFile: suiteOnlyFileOf(options),
    });
    if (!scope) return CHECK_CANCELLED;
    /*
      **読み方を選ぶ**（作者の裁定 A3⑤、2026-09-23）。分けて読む矛盾検知は
      そのまま残り、まるごと読むのは並ぶ別の選択肢。**まとめ実行では訊かない**
      （これまでどおり分けて読む。画面を離れた作者を待たせない）
    */
    const readMode = suiteConfirmed
      ? "chunked"
      : await pickContradictionReadMode();
    if (!readMode) return CHECK_CANCELLED;
    const result = await withPanelProgress(
      work,
      "矛盾を検知",
      (onProgress, stage) =>
        checkContradictions(work, aiRegistry, {
          filePaths: scope.filePaths,
          readMode,
          onProgress,
          // 検証はAIを1件ずつ呼ぶので、別の札で件数を流す
          onVerifyProgress: stage("検出した矛盾を検証", "件"),
          suiteConfirmed,
          suiteHoldsRun,
          noteMissing: (note, reason) => {
            missing = note;
            missingReason = reason ?? "";
          },
        })
    );
    // **中止ではなく「飛ばした」にする。** 残りの検知はこの前提を
    // 要らないので、ここで列を止めると関係のない機能まで走らずに終わる。
    // 「失敗」とも言わない——壊れてはおらず、設定資料を足せば走る
    if (missing) return checkSkipped(missingReason, missing);
    if (!result || result.cancelled) return CHECK_CANCELLED;

    /*
      **場所の位置関係を機械で照らす**（設計書6.93.4）。AIは使わず、
      設定資料の場所の関係どうしの食い違い（含む関係の輪・方角・距離）を
      挙げる。同じ「矛盾」の分類へ、AIの指摘と同じ1回の差し替えで並べる
    */
    const locationRun = await collectLocationContradictions(work, scope.filePaths);

    // 矛盾が実は伏線だったときの逃げ道を添える（設計書6.35.4）
    const shown = proposalPanel.showContradictions(
      work,
      result.issues,
      (source) => registerForeshadowFromContradiction(work, source),
      locationRun.issues,
      locationRun.recordIssues
    );

    // **誤字脱字と同じ数え方にする**（設計書6.8）。捨てたぶんは、
    // すぐ下に元からある言い方（「本文と合わない指摘」）をそのまま使う
    const parts = describeCheckRunCounts({
      shown: shown.remaining,
      alreadyHandled: shown.handled,
      rejected: 0,
    });
    if (result.rejectedCount > 0) {
      // 本文に無い箇所を「引用」してくることがある。黙って捨てない
      parts.push(`本文と合わない指摘 ${result.rejectedCount}件を除外`);
    }
    // **検証で消したことを黙らない**（設計書6.10.5）。内訳が見えないと、
    // 指摘が少ないのが「本当に無い」のか「消しすぎ」なのか分からない
    if (result.verifyNote) parts.push(result.verifyNote);
    // **機械で照らした分を分けて言う**（設計書6.93.4）。AIの指摘と同じ一覧に
    // 並ぶので、どれがAIを通っていないかを数で示す
    parts.push(...describeLocationRun(locationRun, "うち"));
    if (result.failedChunks > 0) {
      parts.push(`読み取れなかった ${result.failedChunks}件`);
    }
    // **本文を開けなかった話は黙らない。** その話だけ検知の対象から
    // 抜けているのに、作者には「何も無かった」と見える
    if (result.unreadableEpisodes > 0) {
      parts.push(`読み込めなかった話 ${result.unreadableEpisodes}件（ログ参照）`);
    }
    // **絞って見たときも「検知した」と記録する。** 記録しないと、
    // 次回また同じ話が「前回から書いた分」に出る
    await recordCheck(work, "contradiction");

    notifyRunCompletion({
      headline: `矛盾検知${describeChosenScope(scope.kind)}`,
      parts,
      failedCount: result.failedChunks + result.unreadableEpisodes,
      aiFailures: result.aiFailures,
      // **突き合わせなかった人物があることを黙らない**（設計書6.10.6）。
      // 結果は「矛盾なし」と出るので、これが無いと作者には
      // 「見て問題が無かった」と区別が付かない。落ちた話が0なら空文字
      tail: [
        result.missedNote,
        // **口調を照らさなかったことも黙らない**（P-12 1.9）。小さいモデルでは
        // 口調の指示を送らないので、「口調は合っていた」と読まれないようにする
        result.speechNote,
        result.issues.length + locationRun.issues.length + locationRun.recordIssues.length > 0
          ? "本文は書き換えていません。 設定と本文のどちらを直すかは作者が決めてください。"
          : "",
      ]
        .filter(Boolean)
        .join(" "),
    });
    return CHECK_COMPLETED;
  }

  /*
    場所の位置関係の照合を単独で（設計書6.93.9 の順6。作者の裁定 2026-10-09 夜）。

    **AIを使わない・無料。** これまでは矛盾検知（P-12）の終わりにしか走らず、
    資料の位置関係を直したあとに確かめるだけでも AI の検知を待つ必要があった。
    略図（6.93.10）の前の検算としても押す。

    - 結果は矛盾検知と同じ「矛盾」の分類へ並べる。**AI の指摘は消さない**
      （`showLocationContradictions`）
    - **「前回から書いた分」の記録（`recordCheck`）は付けない。** AI の矛盾検知が
      走ったことにすると、次の矛盾検知で範囲が狭まり、まだ AI に見せていない話が
      抜ける
    - 作品全体を照らす（範囲は選ばせない）。台帳全体の照合で、読むのは本文の
      置き場を探すときだけなので軽い
  */
  context.subscriptions.push(
    registerCommand("novelai.checkLocationConsistency", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry, { preferLast: true });
      if (!work) return CHECK_CANCELLED;
      // 未保存のまま読むと、画面と違う本文に行を置いてしまう
      const unsaved = await saveBeforeCheck(work, "場所の位置関係の照合");
      if (unsaved) return unsaved;

      const run = await collectLocationContradictions(work);
      if (run.loadError) {
        void vscode.window.showErrorMessage(
          `場所の資料を読み込めなかったため、位置関係を照合できませんでした。${run.loadError}`
        );
        return CHECK_COMPLETED;
      }
      if (run.locationsWithRelations === 0) {
        // 照らす材料が無いのに「食い違い0件」と言うと、照らして無かったと読める
        void vscode.window.showInformationMessage(
          "位置関係を書いた場所がまだありません。設定資料パネルの場所の「位置関係」に書くか、資料を抽出してから押してください。"
        );
        return CHECK_COMPLETED;
      }
      const shown = proposalPanel.showLocationContradictions(
        work,
        run.issues,
        run.recordIssues
      );
      // 本文に置けない行があれば、提案パネルも開く（`showLocationContradictions` の中。
      // 矛盾検知の終わりと同じ決まり）
      const parts = describeCheckRunCounts({
        shown: shown.remaining,
        alreadyHandled: shown.handled,
        rejected: 0,
      });
      parts.push(...describeLocationRun(run, ""));
      notifyRunCompletion({
        headline: "場所の位置関係の照合",
        parts,
        failedCount: 0,
        tail:
          run.issues.length + run.recordIssues.length > 0
            ? "AIは使っていません。本文も資料も書き換えていません。どちらの記述を直すかは作者が決めてください。"
            : "AIは使っていません。",
      });
      return CHECK_COMPLETED;
    })
  );

  // 事実の照合で見送った距離を、見送りの記録から外す（作者の裁定 2026-10-26。設計書6.88.13）
  context.subscriptions.push(
    registerCommand("novelai.restoreDismissedTravelDistances", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry, { preferLast: true });
      if (!work) return;
      await restoreDismissedTravelDistances(work);
    })
  );

  /*
    矛盾検知（事実の照合。設計書6.88の第4段）。

    **「矛盾を検知」（P-12）とは別のコマンドにする。** 作者の裁定で
    しばらく並行させるので、片方を押したときにもう片方が動くと
    見比べられない。結果の置き場（提案パネルの分類）も別である。
  */
  context.subscriptions.push(
    registerCommand(
      "novelai.checkFactContradictions",
      async (node?: WorkNode, options?: CheckRunOptions) => {
        const work = await resolveWork(node, registry, { preferLast: true });
        if (!work) return CHECK_CANCELLED;

        // 未保存のまま読むと、画面と違う本文から事実を抜いてしまう
        const unsaved = await saveBeforeCheck(work, "矛盾検知（事実の照合）");
        if (unsaved) return unsaved;

        const result = await withPanelProgress(
          work,
          "本文から事実を取り出し",
          (onProgress, stage) =>
            checkFactContradictions(work, aiRegistry, {
              onProgress,
              // 判定はAIを1件ずつ呼ぶので、別の札で件数を流す
              onVerifyProgress: stage("見つかった候補を確認", "件"),
              suiteConfirmed: isSuiteConfirmed(options),
              suiteHoldsRun: isSuiteHoldingRun(options),
              // 結果は提案パネルへ並べるので、作者が退けた指摘は並べ直さない（設計書6.88.8）
              skipDismissed: true,
            })
        );
        if (!result || result.cancelled) return CHECK_CANCELLED;

        const shown = proposalPanel.showFactContradictions(work, result.issues);

        const parts = describeCheckRunCounts({
          shown: shown.remaining,
          alreadyHandled: shown.handled,
          rejected: 0,
        });
        // **どの工程で減ったのかを黙らない**（設計書6.88.1）。この道は
        // 抽出→検算→機械照合→判定の4工程があり、内訳が無いと
        // 「何も出ない」の原因をどこに探せばよいか分からない
        parts.push(`本文から取り出した事実 ${result.acceptedFacts}件`);
        if (result.rejectedFacts > 0) {
          parts.push(
            `読み取れなかった事実 ${result.rejectedFacts}件（${result.rejectionNote}）`
          );
        }
        // 意図的と登録済み・見送り済みで落とした数も、この1句に入る（設計書6.88.8）
        parts.push(
          describeCandidateCounts({
            candidates: result.candidateCount,
            candidateNote: result.candidateNote,
            allowedSkipped: result.allowedSkipped,
            dismissedSkipped: result.dismissedSkipped,
          })
        );
        if (result.verifyNote) parts.push(result.verifyNote);
        // 体と心の照合（設計書6.88.14）。心の側へ付け替えた件数と、心と体の記録に
        // 無い読みの案内を出す（作者の判断③⑥。人物の記録には書かない）
        if (result.identityNote) parts.push(result.identityNote);
        if (result.failedChunks > 0) {
          parts.push(`読み取れなかった ${result.failedChunks}件`);
        }
        // **本文を開けなかった話は黙らない。** その話だけ対象から抜けている
        if (result.unreadableEpisodes > 0) {
          parts.push(`読み込めなかった話 ${result.unreadableEpisodes}件（ログ参照）`);
        }
        notifyRunCompletion({
          headline: "矛盾検知（事実の照合）",
          parts,
          failedCount: result.failedChunks + result.unreadableEpisodes,
          aiFailures: result.aiFailures,
          tail:
            result.issues.length > 0
              ? "本文は書き換えていません。 どちらを直すかは作者が決めてください。"
              : "",
        });
        return CHECK_COMPLETED;
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.checkTyposForFile",
      async (picked?: EpisodeNode) => {
        // 行が渡らなければ黙らずに理由を出す（views/treeCommandNode.ts。以下の右クリックも同じ）
        const node = requireTreeNode(picked, "この話の誤字脱字を検知");
        if (!node) return;
        const work = node.work;

        // 未保存のまま読むと、画面と違う本文を検知してしまう。
        // **保存は実行の確認の窓で訊く**（作者の判断 2026-11-02。`presaveForCheck`）。
        // 確認の窓は画面上部の選択窓なので、原稿エディターのキーからでも Enter で進む
        const presave = preparePresave(work, "誤字脱字の検知");

        const result = await withPanelProgress(
          work,
          "誤字脱字を検知",
          (onProgress) =>
            checkTypos(work, aiRegistry, {
              filePaths: [node.episode.filePath],
              onProgress,
              presave,
            })
        );
        // 中止した回に「完了しました」を重ねない（`novelai.checkTypos` と同じ）
        if (!result || result.cancelled) return;

        const shown = proposalPanel.showResults(work, result.issues);
        reportTypoCheckResult(
          `${node.episode.fileName} の誤字脱字検知`,
          result,
          shown
        );
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.deleteEpisodeFile",
      async (picked?: EpisodeNode) => {
        const node = requireTreeNode(picked, "この話を削除");
        if (!node) return;

        // 削除は取り消せない操作の入口なので、ごみ箱経由にしたうえで
        // 未保存の変更があれば併せて捨てられる旨を伝える
        const dirtyNote = hasUnsavedChanges(node.episode.filePath)
          ? "未保存の変更も破棄されます。"
          : "";
        /*
          **「この話を削除」1つから、話数を詰めるかを訊く**（作者の判断
          2026-11-02。`core/episodeDeleteChoice.ts`）。詰められる話（番号で数える
          形式）だけ問いを出し、詰めるほうは今までの「話数を詰める削除」へ渡す
          ——付け替える話の一覧と最後の確認はそちらが出す。詰められない話は、
          今までどおり消すかだけを訊く
        */
        if (
          canRenumberOnDelete(
            workTypeContextValue("episode", node.format, node.kind)
          )
        ) {
          const choice = await vscode.window.showWarningMessage(
            `「${node.episode.fileName}」を削除します。あとの話の話数を詰めますか？`,
            {
              modal: true,
              detail:
                "どちらもごみ箱に移動します。元に戻すことができます。\n" +
                "・話数を詰める：あとの話の番号を1つずつ繰り上げる（次に付け替える話の一覧が出る）\n" +
                `・詰めない：この話のファイルだけを消し、番号は空いたままにする${dirtyNote ? `\n${dirtyNote}` : ""}`,
            },
            EPISODE_DELETE_CHOICES.renumber,
            EPISODE_DELETE_CHOICES.fileOnly
          );
          const route = routeOfDeleteAnswer(choice);
          if (!route) return;
          if (route === "renumber") {
            await vscode.commands.executeCommand(
              "novelai.removeEpisodeAndRenumber",
              node
            );
            return;
          }
        } else {
          const answer = await vscode.window.showWarningMessage(
            `${node.episode.fileName} を削除しますか？`,
            {
              modal: true,
              detail: `ごみ箱に移動します。元に戻すことができます。${dirtyNote}`,
            },
            "削除する"
          );
          if (answer !== "削除する") return;
        }

        try {
          await vscode.workspace.fs.delete(
            path.toUri(node.episode.filePath),
            { useTrash: true }
          );
        } catch (error) {
          vscode.window.showErrorMessage(
            `削除できませんでした: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
          return;
        }
        treeProvider.refresh(node.work.id);
        notifyDone(
          `${node.episode.fileName} を削除しました。`
        );
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.generateSynopses",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;

        // 未保存のまま読むと、画面と違う本文からあらすじを作ってしまう。
        // 保存の確認で「やめる」を選んだ回も取りやめである
        if (!(await saveDirtyDocumentsBeforeExtraction(work))) {
          return CHECK_CANCELLED;
        }

        const generated = await generateSynopses(work, aiRegistry);
        // サブタイトルの承認でファイル名が変わることがある
        treeProvider.refresh(work.id);

        // JSONのままでは作者が読めない。読める資料まで作って初めて完成する
        if (generated === "done") {
          await generateSettingsDocs(work, { silent: true });
          return CHECK_COMPLETED;
        }
        // **作れなかった回を「済んだ」と言わない。** 形式の確認や実行の確認で
        // 断った・途中で中止した回は取りやめ、それ以外は失敗（精査 R15。
        // `extractSettings` と同じ）
        if (generated === "cancelled") return CHECK_CANCELLED;
        return CHECK_FAILED;
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.openSynopsisDocs",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;

        // 紹介文と各話あらすじは1つの文書（設定/synopsis.md）にまとめている。
        // 中身は独立しているので、**それぞれ在るか無いかを別々に見て伝える**。
        // 以前は在るファイルだけを並べており、片方しか無いと黙ってそれを開いて
        // いたため「紹介文がのっていません」と見えていた（実機で発覚、2026-08-14）
        const config = await readWorkConfig(work);
        const settingsDir = workPaths(work, config).settings;
        const file = path.join(settingsDir, SYNOPSIS_FILE);

        let hasBlurb = false;
        try {
          const bytes = await vscode.workspace.fs.readFile(
            path.toUri(file)
          );
          hasBlurb = Boolean(
            parseSynopsisMarkdown(new TextDecoder().decode(bytes)).blurb.trim()
          );
        } catch {
          hasBlurb = false;
        }

        let hasEpisodes = false;
        try {
          hasEpisodes =
            (await new SynopsisStore(work).load()).episodes.length > 0;
        } catch {
          hasEpisodes = false;
        }

        type ViewerItem = vscode.QuickPickItem & {
          run: () => Thenable<unknown>;
        };
        const items: ViewerItem[] = [];

        if (hasBlurb || hasEpisodes) {
          const contains = [
            hasBlurb ? "作品紹介文" : "",
            hasEpisodes ? "各話あらすじ" : "",
          ].filter(Boolean);
          items.push({
            label: "$(book) 開いて読む",
            description: "synopsis.md",
            detail: `${contains.join("と")}が入っています。`,
            // **どのエディターで開くかは決め打ちしない。** `vscode.open` なら
            // 作者がVS Codeの「既定のエディター」に設定したもの（テキスト
            // エディター／Markdown Preview／Markdown Editor）で開く
            run: () =>
              vscode.commands.executeCommand(
                "vscode.open",
                path.toUri(file)
              ),
          });
        }

        // **コマンド経由で呼ばない。** ここでは作品が決まっているのに、
        // コマンドは引数無しだと作品選択からやり直させてしまう
        if (!hasBlurb) {
          items.push({
            label: "$(add) 作品紹介文を作る",
            description: "まだありません（AIを使います）",
            detail:
              "投稿サイトに掲載する紹介文。案を見てから採用を決められます。",
            run: () => generateWorkBlurb(work, aiRegistry),
          });
        }
        if (!hasEpisodes) {
          items.push({
            label: "$(add) 各話あらすじを作る",
            description: "まだありません（AIを使います）",
            detail: "話ごとに150字以内のあらすじを作り、この文書に記載します。",
            run: () => generateSynopses(work, aiRegistry),
          });
        }

        const missing = [
          hasBlurb ? "" : "作品紹介文",
          hasEpisodes ? "" : "各話あらすじ",
        ].filter(Boolean);
        const picked = await showQuickPickKeepingFocus(
          [...items, cancelItem()],
          {
            title: `${work.title} の紹介文・あらすじ`,
            placeHolder:
              missing.length === 0
                ? "開くものを選んでください"
                : `${missing.join("・")}はまだありません`,
          }
        );
        if (!picked || !("run" in picked)) return;
        await picked.run();
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.generateWorkBlurb",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        await generateWorkBlurb(work, aiRegistry);
        return CHECK_COMPLETED;
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.generateCatchphrases",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return CHECK_CANCELLED;
        await generateCatchphrases(work, aiRegistry);
        return CHECK_COMPLETED;
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.generateAnnouncement",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await generateAnnouncement(work, aiRegistry);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.configureAnnouncement",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await configureAnnouncement(work);
      }
    )
  );

  /*
    前に出ている原稿を書き換える操作（ルビ・傍点・投稿サイトルビ取込・口述文整形）が、
    メニューで選んでいる作品と違う作品の原稿を書き換えないための確かめ（設計書6.124.5）
  */
  const frontTargetOf = (arg: unknown): FrontManuscriptTarget => ({
    ...(isWorkRefArg(arg) ? { work: arg.work } : {}),
    workOf: (filePath) => workOfPath(registry, filePath),
  });
  const stopsNotation = (arg: unknown): boolean => {
    const filePath = notationTargetPath(frontManuscript());
    return filePath !== undefined && stopsOnOtherWork(filePath, frontTargetOf(arg));
  };
  context.subscriptions.push(
    /*
      **前面が原稿エディターなら、そちらへ頼む**（ルビのキー Ctrl+Alt+R・
      傍点のキー Ctrl+Alt+K。設計書6.25.10）。原稿エディターは TextEditor を
      持たないので、素のエディター向けの addRuby／addEmphasis だけでは
      「原稿を開いて」で終わる
    */
    registerCommand("novelai.addRuby", async (arg?: unknown) => {
      if (stopsNotation(arg)) return;
      if (askNotationInActiveManuscript("ruby")) return;
      await addRuby();
    }),
    registerCommand("novelai.addEmphasis", async (arg?: unknown) => {
      if (stopsNotation(arg)) return;
      if (askNotationInActiveManuscript("emphasis")) return;
      await addEmphasis();
    }),
    // **貼り付け先は1度だけ訊く**（設計書6.12.4）。登録済みの投稿先を
    // 先頭に並べたいが、画面側は作品を知らないので、どの作品かはここで引く
    registerCommand("novelai.copyForPosting", async () => {
      const work = activePostingCopyWork(registry);
      const copied = await copyForPosting(
        await registeredPostingSites(work),
        // 合本の1話をコピーしたときの見出しに使う（「第3話」「3本目」）。
        // 作品が引けないことはある——そのときは既定の数え方になるだけ
        work ? await readWorkFormat(work) : undefined,
        // コピーのあとに投稿ページを開くボタンのため（台帳のURL）
        work
      );
      // **原稿が開いていない回と、貼り付け先を閉じた回を数えない**
      // （設計書6.104）。どちらもクリップボードには何も入っていない
      return copied ? CHECK_COMPLETED : CHECK_CANCELLED;
    }),
    registerCommand("novelai.importRuby", (arg?: unknown) => importRuby(frontTargetOf(arg))),
    /*
      口述で入れた文を整える（設計書6.83）。

      **原稿エディタの「整える」と同じ関数を通す**（入口2つ・実体1つ）。
      こちらは普通のエディタで使う入口なので、範囲は**選択**で決める
      ——選んでいなければ、どこを整えるのか決めようがない。
    */
    registerCommand("novelai.dictationClean", async (arg?: unknown) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        void vscode.window.showInformationMessage(
          "整える本文を開いてから実行してください。"
        );
        return;
      }
      if (stopsOnOtherWork(fromUri(editor.document.uri), frontTargetOf(arg))) return;
      if (editor.selection.isEmpty) {
        void vscode.window.showInformationMessage(
          "口述で入れたところを選んでから実行してください。" +
            "（原稿エディターなら、上の列の［入力］→［口述］→［整える］で範囲を選ばずに使えます）"
        );
        return;
      }
      const { runDictationClean } = await import("./features/dictationClean.js");
      await runDictationClean(
        {
          document: editor.document,
          range: editor.selection,
          work: workOfPath(registry, fromUri(editor.document.uri)),
          entry: "editor",
        },
        aiRegistry
      );
    })
  );

  // **入口を2つ持たせる**（設計書6.12.1）。ファイルを右クリックしたときは
  // 対象が決まっているので訊かない。操作メニューからは、まとめてか1件かを選ぶ
  context.subscriptions.push(
    registerCommand(
      "novelai.convertToMarkdown",
      async (node?: EpisodeNode | WorkNode) => {
        const { convertOneFromMenu, convertToMarkdown } = await import(
          "./features/markdownConvert.js"
        );

        if (node && "episode" in node) {
          // 未保存のまま名前を変えると、書きかけが行き場を失う
          if (
            !(await saveDirtyDocumentsBeforeExtraction(node.work, "MD化"))
          ) {
            return;
          }
          if (!(await convertOneFromMenu(node.episode.filePath))) return;
          treeProvider.refresh(node.work.id);
          return;
        }

        const work = await resolveWork(node as WorkNode | undefined, registry);
        if (!work) return;
        if (!(await saveDirtyDocumentsBeforeExtraction(work, "MD化"))) return;
        if (!(await convertToMarkdown(work))) return;
        treeProvider.refresh(work.id);
      }
    )
  );

  // 人物の声で音声に書き出す（設計書6.42.4）。作品一覧の話の右クリックから。
  // 原稿エディターの列の［音声に書き出す］と同じ道（runVoiceExport）を通す
  context.subscriptions.push(
    registerCommand("novelai.exportVoiceAudio", async (node?: EpisodeNode) => {
      if (!node || !("episode" in node)) {
        void vscode.window.showInformationMessage(
          keysForHost("作品一覧の話を右クリックして「人物の声で音声書き出し」を選んでください。原稿エディターでは読み上げの列の［音声に書き出す］からも書き出せます。")
        );
        return;
      }
      await runVoiceExport(node.episode.filePath);
    })
  );

  // 読み間違いを調べる（設計書6.42.5）。作品一覧の話の右クリック、または開いている話（パレット）
  context.subscriptions.push(
    registerCommand("novelai.checkVoiceMisreadings", async (node?: EpisodeNode) => {
      const fromTree = node && "episode" in node ? node.episode.filePath : undefined;
      const open = activeManuscriptUri();
      await runMisreadCheck(fromTree ?? (open ? fromUri(open) : undefined));
    })
  );

  // **改行コードは、作者が押したときだけ揃える**（設計書5.4.2）。
  // 保持が原則なので、同期にも保存にも自動の変換は足していない
  context.subscriptions.push(
    registerCommand("novelai.unifyEol", async (node?: WorkRef) => {
      const work = await resolveWork(node, registry, { preferLast: false }); // 原稿の改行を書き換えるので既定にしない
      if (!work) return;
      const { unifyEol } = await import("./features/eolUnify.js");
      await unifyEol(work);
    })
  );

  /*
    **原稿の文字コードも、作者が押したときだけ変える**（設計書5.4.2、0.149.0）。
    「この原稿」は、作品一覧の話の右クリック・知らせのボタン（`utf8File`）・前に出ているタブの順に
    決める。どれも無ければ作品を訊いて、作品の Shift_JIS の話すべてを候補にする
  */
  context.subscriptions.push(
    registerCommand("novelai.convertToUtf8", async (arg?: unknown) => {
      let focusPath: string | undefined;
      let work: WorkEntry | undefined;
      if (arg instanceof EpisodeNode) {
        work = arg.work;
        focusPath = arg.episode.filePath;
      } else if (isUtf8ConvertFileArg(arg)) {
        focusPath = arg.filePath;
        work = findWorkForPath(registry, arg.filePath);
      } else if (isWorkRefArg(arg)) {
        work = arg.work;
      } else {
        const active = activeTabFileUri();
        const activePath = active ? fromUri(active) : undefined;
        const activeWork = activePath ? findWorkForPath(registry, activePath) : undefined;
        if (activeWork && activePath) {
          work = activeWork;
          focusPath = activePath;
        }
      }
      // 原稿のバイトを書き換えるので、選んだ作品を黙って使わない（改行の統一と同じ）
      work ??= await resolveWork(undefined, registry, { preferLast: false });
      if (!work) return;
      useLogFile(work.folderPath);
      const { convertToUtf8 } = await import("./features/convertToUtf8.js");
      await convertToUtf8({ work, focusPath });
    })
  );

  /*
    台本の書式への変換（設計書6.70.4）。「この話」は、作品一覧の話の右クリックと脚本の面の
    ボタン（どちらも話の節点を渡す）、パレットからは前に出ているタブの話
  */
  context.subscriptions.push(
    registerCommand("novelai.convertToScriptFormat", async (arg?: unknown) => {
      let node = arg instanceof EpisodeNode ? arg : undefined;
      if (!node) {
        const active = activeTabFileUri();
        const found = await manuscriptNodeFor(
          "novelai.convertToScriptFormat",
          active ? fromUri(active) : undefined
        );
        if (!(found instanceof EpisodeNode)) return;
        node = found;
      }
      const { work, episode } = node;
      const { convertEpisodeToScriptFormat } = await import("./features/scriptConvert.js");
      const changed = await convertEpisodeToScriptFormat({
        work,
        filePath: episode.filePath,
        characterNames: async () => {
          // 脚本の面の読み分けと同じ人物の一覧。引けなければ空（本文の確かな台詞の役名だけで読む）
          const found = await highlighter.indexFor(episode.filePath).catch(() => undefined);
          return found ? characterNamesIn(found.index) : [];
        },
      });
      if (changed) treeProvider.refresh(work.id);
    })
  );

  // **作品の登録は要らない**（設計書6.85）。Word で書いた原稿は、たいてい
  // まだ作品として登録していない。登録があるときだけ、既定のフォルダーを
  // 決めるために作品を訊く
  context.subscriptions.push(
    registerCommand(
      "novelai.convertDocxToMarkdown",
      async (node?: WorkNode) => {
        const { convertDocxToMarkdown } = await import(
          "./features/docxImport.js"
        );
        let work: WorkEntry | undefined;
        if (registry.list().length > 0) {
          work = await resolveWork(node, registry);
          // 作品を選ばずに閉じたのなら、そこで終わる
          if (!work) return;
        }
        await convertDocxToMarkdown(work);
        if (work) treeProvider.refresh(work.id);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.showEditHistory",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await showEditHistory(context, work);
      }
    )
  );

  // 「タイムライン」欄に話ごとの記録を出す（設計書6.119。設定で選んだときだけ）
  registerEpisodeTimeline(context, (filePath) => findWorkForPath(registry, filePath));

  context.subscriptions.push(
    registerCommand(
      "novelai.toggleExternalAccess",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await toggleExternalAccessPermission(work);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.writeAiInstructions",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await writeAiInstructions(context, work);
      }
    ),
    /*
      「Claude Code とつなぐ」（設計書6.87.18）。作品を選ばない——登録は
      Claude Code のユーザー全体へ入る。**Node の部品を抱えるので動的に読む**
      （実装ルール7。ブラウザ版では中で理由を出して断る）
    */
    registerCommand("novelai.connectClaudeCode", async () => {
      const { connectClaudeCodeInVsCode } = await import(
        "./features/connectClaudeCode.js"
      );
      await connectClaudeCodeInVsCode(context);
    })
  );

  /** 提案を見る作品を選ぶ（未決の数を添える。編集部の提案の3つの命令で共通） */
  const resolveProposalWork = (node?: WorkNode): Promise<WorkEntry | undefined> =>
    resolveWork(node, registry, {
      title: "提案を確認する作品を選択",
      // 提案は作品ごとに溜まる。**この操作には印が無い**ので、
      // 選ぶ場面が「どこに未処理が残っているか」を知る唯一の手がかりになる。
      // `pendingCount()` は提案の1ファイル（JSONL）を読むだけで済むので、
      // 選択肢を出すたびに呼んでも重くならない
      annotate: async (candidate) => {
        let count = 0;
        try {
          count = await new ProposalStore(candidate).pendingCount();
        } catch {
          // 読めない作品は0件として扱う。補足が出ないだけで実害はない
        }
        return pendingProposalNote(count);
      },
    });

  context.subscriptions.push(
    /*
      **編集部の提案を見る**（作者モード。作者の判断 2026-11-01「1つにまとめる」）。
      受け取り（以前の「編集部提案取込」）と並べる（以前の「編集部提案確認」）を1つにした。
      旧2つの ID はキー割り当てや外からの呼び出しを壊さないよう残し、ここへ回す
      （編集者モードの「編集部提案確認」は、置いた提案の数を見る道のまま）
    */
    registerCommand(
      "novelai.viewEditorProposals",
      async (node?: WorkNode) => {
        const work = await resolveProposalWork(node);
        if (!work) return;
        await showEditorProposals(work);
      }
    ),
    registerCommand(
      "novelai.reviewProposals",
      async (node?: WorkNode) => {
        const work = await resolveProposalWork(node);
        if (!work) return;
        if (isEditorMode()) {
          await reviewProposals(work);
          return;
        }
        await showEditorProposals(work);
      }
    ),
    registerCommand(
      "novelai.toggleReviewLock",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        await toggleReviewLock(work);
      }
    ),
    // 編集部へ渡す／提案を取り込む（設計書5.7.5）。
    // **書庫へ編集部を招けない**ので、その作品だけを切り出して渡す
    registerCommand(
      "novelai.shareWithEditor",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (!canRunProcesses()) {
          vscode.window.showWarningMessage(
            "編集者へ渡す操作はブラウザ版では使えません。"
          );
          return;
        }
        const { shareWithEditor } = await import(
          "./features/shareWithEditor.js"
        );
        // 登録済みの作品を渡す（既定の置き場を決めるとき、作品の中を避けるため）
        await shareWithEditor(work, registry.list());
      }
    ),
    // 編集部として参加する（招待の受諾・取り寄せ・登録・編集者モードまで1回で）
    registerCommand("novelai.joinAsEditor", async () => {
      if (!canRunProcesses()) {
        vscode.window.showWarningMessage(
          describeProcessesBlocked("novelai.joinAsEditor")
        );
        return;
      }
      const { joinAsEditor } = await import("./features/joinAsEditor.js");
      const joined = await joinAsEditor(registry);
      if (joined) {
        // 参加で登録した印（編集者モードのメニューは、この印のある作品だけを出す。設計書5.6.6）。
        // もう参加していた作品にも付ける（0.127.x までに参加した作品は印が無い）
        if (!joined.work.joinedAsEditor) await registry.markJoinedAsEditor(joined.work.id);
        // 参加した作品（もう参加していた作品）を選ぶ
        selectedWork.select(joined.work.id);
      }
    }),
    // 編集部との連携を解除する（作者モード専用。決裂したときの、作者側からの解除）
    registerCommand(
      "novelai.revokeEditorAccess",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (!canRunProcesses()) {
          vscode.window.showWarningMessage(
            describeProcessesBlocked("novelai.revokeEditorAccess")
          );
          return;
        }
        const { revokeEditorAccessFlow } = await import(
          "./features/revokeEditorAccess.js"
        );
        await revokeEditorAccessFlow(work);
      }
    ),
    // 編集用リポジトリを GitHub から消す（作者モード専用。設計書5.7.5.4、作者の決定 2026-11-07）
    registerCommand(
      "novelai.deleteEditingRepository",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (!canRunProcesses()) {
          vscode.window.showWarningMessage(
            describeProcessesBlocked("novelai.deleteEditingRepository")
          );
          return;
        }
        const { deleteEditingRepositoryFlow } = await import(
          "./features/deleteEditingRepository.js"
        );
        await deleteEditingRepositoryFlow(work);
      }
    ),
    // 校閲終了・返却（編集者モード専用）
    registerCommand(
      "novelai.finishReviewAndReturn",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (!canRunProcesses()) {
          vscode.window.showWarningMessage(
            describeProcessesBlocked("novelai.finishReviewAndReturn")
          );
          return;
        }
        const { finishReviewAndReturn } = await import(
          "./features/finishReview.js"
        );
        await finishReviewAndReturn(work, { works: registry.list() });
        /*
          返したあとの同期の状態（送っていない記録が0）を読み直す。返す処理は見張りを通さずに
          git を直に呼ぶので、読み直さないとメニューの手順の「6」がしばらく「まだ返していません」のまま
          （画面テスト editorMenuFlow で見つけた）
        */
        await gitSync.refresh(work, { fetch: false, notify: false }).catch(() => undefined);
      }
    ),
    // 旧「編集部提案取込」。受け取ったあと並べるところまで、新しい命令と同じにする
    registerCommand(
      "novelai.collectEditorProposals",
      async (node?: WorkNode) => {
        const work = await resolveProposalWork(node);
        if (!work) return;
        await showEditorProposals(work);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.splitCollectedFile",
      async (picked?: EpisodeNode) => {
        const node = requireTreeNode(picked, "話ごとのファイル分割");
        if (!node) return;
        // 未保存のまま読むと、画面と違う本文を分けてしまう
        if (
          !(await saveDirtyDocumentsBeforeExtraction(node.work, "ファイルの分割"))
        ) {
          return;
        }
        await splitCollectedFile(node.work, node.episode.filePath);
        treeProvider.refresh(node.work.id);
      }
    )
  );

  context.subscriptions.push(
    registerCommand(
      "novelai.copySubtitle",
      async (picked?: EpisodeNode) => {
        const node = requireTreeNode(picked, "サブタイトルをコピー");
        if (node) await copySubtitle(node.episode);
      }
    ),
    registerCommand(
      "novelai.copyBodyForPosting",
      async (picked?: EpisodeNode) => {
        const node = requireTreeNode(picked, "コピー（投稿サイト用）");
        if (!node) return;
        // 未保存のままコピーすると、画面と違う本文を渡してしまう
        if (
          !(await saveDirtyDocumentsBeforeExtraction(node.work, "本文のコピー"))
        ) {
          return;
        }
        await copyBodyForPosting(node.work, node.episode);
      }
    ),
    registerCommand(
      "novelai.renameWithSubtitle",
      async (picked?: EpisodeNode) => {
        const node = requireTreeNode(picked, "ファイル名にサブタイトル付与");
        if (!node) return;
        /*
          打ちかけのまま名前を変えない。未保存の面は古い名前に残り、あとで保存すると古い名前の
          ファイルが戻ってきて、同じ話が2つに割れる（右クリックの道も同じ。2026-11-27 に見つけた）。
          原稿エディターの F2 から来たときは選択窓（Enter で［保存して実行］）、メニューからは
          ほかのメニューと同じ右下の確認
        */
        if (
          !(await saveDirtyDocumentsBeforeExtraction(node.work, "サブタイトルの付け直し", {
            askInPicker: manuscriptKeyFileOf(node) !== undefined,
          }))
        ) {
          return;
        }
        if (await renameWithSubtitle(node.work, node.episode)) treeProvider.refresh(node.work.id);
      }
    ),
    /*
      作品一覧で F2（2026-11-22 作者の答え）。キーから呼ぶと行が渡らないので、選んでいる行を引く。
      右クリックと違い、キーは選んでいる行（矢印キー・左クリックで動く行）で押すので取り違えない
    */
    registerCommand("novelai.renameSelectedEpisode", async () => {
      const node = worksView?.selection[0];
      if (!(node instanceof EpisodeNode)) return;
      // 右クリックの道と同じく、打ちかけのまま名前を変えない。キーで来たので確認は選択窓
      if (
        !(await saveDirtyDocumentsBeforeExtraction(node.work, "サブタイトルの付け直し", { askInPicker: true }))
      ) {
        return;
      }
      if (await renameWithSubtitle(node.work, node.episode)) treeProvider.refresh(node.work.id);
    })
  );

  /*
    投稿キット（設計書6.68）。**投稿サイトへは書き込まない**——変換と
    コピー、投稿ページを開くこと、記録だけを機械が引き受ける。

    入口は2つある。作品から始めると**未投稿のいちばん古い話**、話から
    始めるとその話。どちらも未保存の本文を先に保存させる
    （画面と違う本文を投稿欄へ渡さないため。`copyBodyForPosting` と同じ）。
  */
  context.subscriptions.push(
    registerCommand("novelai.postNewEpisode", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry, { preferLast: false }); // 投稿に使うので既定にしない
      if (!work) return CHECK_CANCELLED;
      if (!(await saveDirtyDocumentsBeforeExtraction(work, "投稿の準備"))) {
        return CHECK_CANCELLED;
      }
      const result = await postNewEpisode(work, aiRegistry);
      // 未投稿の印が変わるので、記録したときだけ一覧を作り直す
      if (result.changed) treeProvider.refresh(work.id);
      /*
        **捨てていた戻り値を拾う**（設計書6.104）。済んだと数えるのは、
        **新しい話の投稿を記録したときだけ**（`postedNew`。設計書6.68.7、
        作者の裁定 2026-11-03 夜）。台帳が変わったか（`changed`）で数えると、
        出し直しの記録や初回の設定・番号の預かりだけで終えた回にも案内が先へ行く。
      */
      return result.postedNew ? CHECK_COMPLETED : CHECK_CANCELLED;
    }),
    registerCommand("novelai.postThisEpisode", async (picked?: EpisodeNode) => {
      const node = requireTreeNode(picked, "この話の投稿");
      if (!node) return;
      if (!(await saveDirtyDocumentsBeforeExtraction(node.work, "投稿の準備"))) {
        return;
      }
      const result = await postNewEpisode(node.work, aiRegistry, node.episode);
      if (result.changed) treeProvider.refresh(node.work.id);
    }),
    registerCommand("novelai.reviewPosted", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (work && (await reviewPosted(work))) treeProvider.refresh(work.id);
    }),
    registerCommand(
      "novelai.configurePostingSites",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        // **AIは呼ばない。** サイト・URL・作品情報・基準線を決めるだけ
        const result = await configurePostingSites(work);
        if (!result.changed) return;
        treeProvider.refresh(work.id);
        // 作品情報は執筆量パネルの「サイトの記録」に出る。開いたままの
        // パネルが古い値を映し続けないよう、その場で作り直す
        await refreshWritingStatsPanel(work, deviceId);
      }
    ),
    /*
      ランキングの記録（設計書6.68.5）。**サイトへは取りにいかない**——
      作者が画面で見た順位を台帳へ書き足すだけである。

      一覧は作り直さない。未投稿の印は順位では変わらず、記録のたびに
      作品一覧を組み直しても見た目は同じである。

      **執筆量パネルは作り直す。** 記録した順位が出るのはそこなので、
      開いたままだと「記録しました」と言われた順位が画面に無い。
    */
    /*
      作品の「連載中／完結」（作者の選択「両方」2026-11-01）。作者が決める印で、
      ヘルパーから届くサイトの印では書き換えない。**作品一覧の行も撃つ**——完結の作品には
      行に小さな印が付くので、順位の記録と違って一覧の見た目が変わる。
      執筆統計の「概要」にも出るので、開いていれば作り直す
    */
    // 作品情報一覧（設計書6.68.10）。作品を選ばずに、全作品を1行ずつ並べる。AI は使わない
    registerCommand("novelai.openWorksInfo", async () => {
      await openWorksInfoPanel(context, worksInfoDeps);
    }),
    registerCommand("novelai.openParenRuby", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await openParenRubyPanel(context, work, {
        revealInManuscript: (filePath, line) => manuscriptProvider.revealLine(filePath, line),
      });
    }),
    // 台詞の話者（設計書6.42.6）
    registerCommand("novelai.openSpeakers", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await openSpeakerListPanel(context, work, {
        registry: aiRegistry,
        revealInManuscript: (filePath, line) => manuscriptProvider.revealLine(filePath, line),
      });
    }),
    registerCommand("novelai.setWorkCompletion", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      const result = await setWorkCompletion(work);
      if (!result.changed) return;
      treeProvider.refresh(work.id);
      await refreshWritingStatsPanel(work, deviceId);
    }),
    /*
      作品の右クリックの「投稿と読者の反応…」（作者の判断 2026-11-02。
      `core/postingMenu.ts`）。投稿まわりの6つを1つの入口にまとめ、押すと選ぶ。
      **選んだ命令へ同じ作品を渡す**——渡さないと、右クリックで指した作品を
      もう一度選ばされる
    */
    registerCommand("novelai.postingAndReaders", async (node?: WorkNode) => {
      // 中に新話投稿（作品に手を加える操作。`preferLast: false`）があるので、入口でも
      // 選んだ作品を黙って使わない（別の作品の投稿へ進まないため）
      const work = await resolveWork(node, registry, { preferLast: false });
      if (!work) return;
      const picked = await showQuickPickKeepingFocus(
        [
          ...POSTING_MENU_ENTRIES.map((entry) => ({
            label: entry.label,
            description: entry.description,
            command: entry.command,
          })),
          cancelItem(),
        ],
        { title: `投稿と読者の反応（${abbreviateTitle(work.title)}）` }
      );
      if (!picked || !("command" in picked)) return;
      const ref: WorkRef = { type: "work", work };
      await vscode.commands.executeCommand(picked.command, ref);
    }),
    registerCommand("novelai.recordRanking", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      const result = await recordRanking(work);
      if (result.changed) await refreshWritingStatsPanel(work, deviceId);
    }),
    /*
      読者の反応（設計書6.79.7）。**順位と同じ扱い**——サイトへは取りに
      いかず、作者が打った値か、作者が自分で開いた管理画面から貼り込み係が
      作った封筒を受けるだけである。

      記録が出るのは執筆量パネルなので、そちらを作り直す（一覧は変わらない）。
    */
    registerCommand("novelai.importReaderStats", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      // まとめて渡された分（ヘルパー 0.9.0）は、登録した作品ぜんぶへ振り分ける
      const result = await importReaderStats(work, {
        works: registry.list(),
        /*
          登録の無い作品IDは、その場で作品に登録できるようにする（作者の裁定 2026-10-11）。
          **手で貼り付けたときは「登録しない」にしたIDでもボタンを出す**——覚えを取り消す道
        */
        register: {
          memory: verifiedState(context.globalState),
          manual: true,
          afterImport: (changed) => refreshWritingStatsPanel(changed, deviceId),
        },
        // 貼り付けた束のうち、本人しか開けない画面で読んだ未登録の作品を枠に出す（2026-11-01）
        noteOwnWorks: (envelopes) => ownWorks.note(envelopes),
        // 作品の決まらなかった順位は、未登録の自分の作品のものなら控える（2026-11-02）
        noteOwnRankings: (rankings, envelopes) => ownWorks.noteRankings(rankings, envelopes),
      });
      if (!result.changed) return;
      for (const changed of result.changedWorks ?? [work]) {
        await refreshWritingStatsPanel(changed, deviceId);
      }
    }),
    registerCommand("novelai.recordReaderStats", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      const result = await recordReaderStats(work);
      if (result.changed) await refreshWritingStatsPanel(work, deviceId);
    })
  );

  // 投稿サイトのリンクを開く口（`openSiteLink`）。Chrome でないとき初回だけ出す案内の覚え
  initSiteLinkGuide(verifiedState(context.globalState));

  /*
    ヘルパーから届いた番号の預かり（設計書6.68.8）。VS Code を閉じても残す（作者の答え
    2026-11-03 昼）ので、全体の保管庫に置き、開いたときに投稿の記録へ入れて片づける。
    起動を待たせないよう、終わりを待たずに走らせる（失敗はログに残る）
  */
  usePostingPendingMemory(verifiedState(context.globalState));
  // ヘルパー用にコピーすると覚えたサイト（機械ごと。設計書6.68.3）
  usePostingHelperMemory(verifiedState(context.globalState));
  // ヘルパーへ渡した公開日時と、なろうの前書き・後書きの下書き（設計書6.79.10）
  usePostingPublishMemory(verifiedState(context.globalState));
  usePostingLineMemory(verifiedState(context.globalState));
  void settlePendingOnStartup({
    listWorks: () => registry.list(),
    afterChange: (work) => treeProvider.refresh(work.id),
  });

  /*
    note の記事のバックアップの取り込み（設計書6.121）。ヘルパーの合図（下の受け口）と、合図を切っている
    作者がメニューから押す道の2つ。どちらもクリップボードの封筒を読む
  */
  const noteImportDeps = (onAdded?: (entry: WorkEntry) => void): NoteBackupImportDeps => {
    const told = async (adding: Promise<WorkEntry | undefined>): Promise<WorkEntry | undefined> => {
      const entry = await adding;
      if (entry) onAdded?.(entry);
      return entry;
    };
    return {
      listWorks: () => registry.list(),
      registerNewWork: (folderPath, title) => told(registry.add(folderPath, title)),
      registerExistingWork: (folderPath, title) => told(registry.addExisting(folderPath, title)),
      afterChange: async (work, change) => {
        treeProvider.refresh(work.id);
        // **執筆量の基準を置き直す**（設計書6.3.2）。置き直さないと、取り込んだ字が「今日書いた字」になる
        if (change.manuscripts) await progress.rebaseline(work);
      },
      openArticle: async (filePath) => {
        const work = workOfPath(registry, filePath);
        // 原稿（note）は .md だけを受ける。ほかの画面を選んである作品と .txt の話は、ふだんの画面で開く
        const note = /\.md$/iu.test(filePath) && !(work && (await rememberedFaceOrUnset(work)));
        return openManuscriptFile(
          filePath,
          note ? MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE : await openingViewTypeOf(work, filePath)
        );
      },
    };
  };
  const runNoteBackupImport = () => importNoteBackup(noteImportDeps());
  context.subscriptions.push(
    registerCommand("novelai.importNoteBackup", async () => {
      const added: WorkEntry[] = [];
      // メニューからは、ダウンロードフォルダーに在る note のエクスポート（ZIP）も選べる（D0188）
      await importNoteFromMenu(noteImportDeps((entry) => added.push(entry)), {
        list: async () => {
          const { listDownloadedZips } = await import("./core/downloadFolderNode.js");
          return listDownloadedZips(await downloadFolderOfAuthor());
        },
      });
      // 作者が押した回だけ、作った作品へ移る。ヘルパーの合図は、書いている途中に届く
      selectAddedWork(added);
    })
  );

  /*
    ヘルパーからの受け口（設計書6.79.7「ヘルパーからの受け口」）。ヘルパーが読者の反応を
    クリップボードへ置いて `vscode://…/import-reader-stats` を開く呼び出しと、
    VS Code に戻ったときの「取り込みますか」。**取り込み自体は上の
    「読者反応自動取込」と同じ処理**（`importReaderStats`）を通る。
  */
  context.subscriptions.push(
    ...registerReaderStatsHelperLink(
      new ReaderStatsHelperLink({
        listWorks: () => registry.list(),
        memory: verifiedState(context.globalState),
        afterImport: (work) => refreshWritingStatsPanel(work, deviceId),
        // 本人しか開けない画面で読んだ未登録の作品を、作品一覧の枠に出す（2026-11-01）
        noteOwnWorks: (envelopes) => ownWorks.note(envelopes),
        // 作品の決まらなかった順位は、未登録の自分の作品のものなら控える（2026-11-02）
        noteOwnRankings: (rankings, envelopes) => ownWorks.noteRankings(rankings, envelopes),
        // 公募の一覧（ヘルパー 0.12.0）。URI の受け口は1つしか持てないので、ここで渡す
        importContests: () => importContestsFromClipboard(contestDeps, "uri"),
        // カクヨムの章立て（ヘルパー 0.13.0。残課題 B7）。同じ受け口でパスを見分ける
        importChapters: () =>
          importChaptersFromHelper({
            listWorks: () => registry.list(),
            afterChange: (work) => treeProvider.refresh(work.id),
          }),
        // 投稿した話の番号（ヘルパー 0.20.0。設計書6.68.8）。同じ受け口でパスを見分ける
        importPosted: () =>
          importPostedFromHelper({
            listWorks: () => registry.list(),
            afterChange: (work) => treeProvider.refresh(work.id),
          }),
        // note の記事のバックアップ（ヘルパー 1.4.0。設計書6.121）。同じ受け口でパスを見分ける
        importNote: () => runNoteBackupImport(),
        // 自分の作品の一覧（設計書6.68.10。D0215）。同じ受け口でパスを見分ける
        importOwnWorks: () => openWorksInfoFromHelper(context, worksInfoDeps),
        // Claude Code からのセットアップの依頼（設計書6.87.18）。同じ受け口で見分ける
        handleSetupRequest: (query) =>
          handleSetupRequest(query, {
            confirm: async (message, detail) =>
              (await vscode.window.showInformationMessage(
                message,
                { modal: true, detail },
                "始める"
              )) === "始める",
            run: runSetupStep,
            warn: (message) => void vscode.window.showWarningMessage(message),
            log: (line) => {
              useLogFile(undefined);
              logLine(line);
            },
          }),
        // 外部AIから頼まれた実行（設計書6.87.22）。毎回作者に確かめてから走らせる
        handleRunRequest: (query) =>
          handleRunRequest(
            query,
            createRunRequestDeps({
              context,
              findWork: (folder) => registry.findByFolder(folder),
              listWorks: () => registry.list(),
              aiRegistry,
              log: (line) => {
                useLogFile(undefined);
                logLine(line);
              },
            })
          ),
      })
    )
  );

  /**
   * 依頼された段を呼ぶ（設計書6.87.18）。**どれも作者が画面で押せる既存の
   * 操作**で、その操作の確認（導入の同意・書庫の選択・許可の画面）は
   * そのまま出る。ここで確認を飛ばすものは無い。
   */
  async function runSetupStep(request: SetupRequest): Promise<void> {
    const def = findSetupStep(request.step);
    if (!def) return;
    if (request.step === "create") {
      await createNewWork(undefined, request);
      return;
    }
    if (request.step === "register") {
      // 前後の空白は受け口（`setupRequest.ts`）で落としてあるが、ここでも落とす
      // （MCP を通らない呼び手が来ても同じ形で比べる）
      const folderPath = (request.path ?? "").trim();
      /*
        **登録済みなら、止めずに次へ進める**（作者の報告、2026-09-24）。
        作者が既にあるフォルダーを挙げるのは自然なことで、登録済みなら
        この段はもう済んでいる。警告で止めると「うまくいかなかった」に見え、
        同じ依頼が繰り返される。比べ方は登録簿の重複の見方と同じ
        （ドライブ文字・フォルダー名の大小、末尾の区切りの違いを同じとみなす）。
        フォルダーが在るかより先に見る——登録簿を読むだけで済む
      */
      const registered = registry.findByFolder(folderPath);
      if (registered) {
        void vscode.window.showInformationMessage(
          alreadyRegisteredNotice(registered.title)
        );
        return;
      }
      try {
        await vscode.workspace.fs.stat(path.toUri(folderPath));
      } catch {
        void vscode.window.showWarningMessage(
          `登録しようとしたフォルダーが見つかりませんでした：${folderPath}`
        );
        return;
      }
      await vscode.commands.executeCommand(def.command, {
        folderPath,
        title: request.title,
      });
      return;
    }
    if (request.step === "external-access") {
      // 引き方は登録と同じ（末尾の区切りや大小の違いで「未登録」にしない）
      const work = registry.findByFolder(request.path ?? "");
      if (!work) {
        void vscode.window.showWarningMessage(
          "外部AIの許可は、登録済みの作品にだけ設定できます。先に作品を登録してください。"
        );
        return;
      }
      await toggleExternalAccessPermission(work);
      return;
    }
    // 導入・AI設定・ベクトル検索準備・作家タイプ診断は、引数を取らない
    await vscode.commands.executeCommand(def.command);
  }

  /*
    作品ごとのメモ（設計書6.71）。

    **触るのはメモのファイルだけ。** 原稿にも台帳にも書き込まない。
    移管は「移した元」と「移した先」の両方の一覧を作り直す
    ——片方だけだと、移したメモが2つの作品に見えたままになる。
  */
  context.subscriptions.push(
    registerCommand(
      "novelai.addWorkMemo",
      async (node?: WorkRef | MemoFolderNode | MemoFileNode) => {
        // メモの枝からも足せる。そちらは作品が分かっているので訊かない
        const work =
          node && (node.type === "memoFolder" || node.type === "memoFile")
            ? node.work
            : await resolveWork(node, registry);
        if (!work) return;
        if (await addWorkMemo(work)) treeProvider.refresh(work.id);
      }
    ),
    registerCommand("novelai.removeWorkMemo", async (picked?: MemoFileNode) => {
      const node = requireTreeNode(picked, "メモを削除（ごみ箱へ）");
      if (!node) return;
      if (await removeWorkMemo(node.work, node.memo)) {
        treeProvider.refresh(node.work.id);
      }
    }),
    registerCommand(
      "novelai.transferMemoToWork",
      async (picked?: EpisodeNode) => {
        const node = requireTreeNode(picked, "このメモを作品へ移管");
        if (!node) return;
        const moved = await transferMemo(node.work, node.episode, registry);
        if (!moved) return;
        treeProvider.refresh(moved.fromWorkId);
        treeProvider.refresh(moved.toWorkId);
      }
    )
  );

  /*
    章立て（設計書6.66.2）。**木のノードが引数に要る**ので、
    コマンドパレットには出さない（`package.json` の commandPalette）。
    台帳が変わったときだけ作品一覧を作り直す。
  */
  context.subscriptions.push(
    registerCommand("novelai.startChapter", async (picked?: EpisodeNode) => {
      const node = requireTreeNode(picked, "ここから新しい章");
      if (!node) return;
      if (await startChapterAt(node.work, node.episode)) {
        treeProvider.refresh(node.work.id);
      }
    }),
    registerCommand("novelai.renameChapter", async (picked?: ChapterNode) => {
      const node = requireTreeNode(picked, "章名変更");
      if (!node) return;
      if (await renameChapter(node.work, node.chapter)) {
        treeProvider.refresh(node.work.id);
      }
    }),
    registerCommand("novelai.removeChapter", async (picked?: ChapterNode) => {
      const node = requireTreeNode(picked, "章の解除");
      if (!node) return;
      if (await removeChapter(node.work, node.chapter)) {
        treeProvider.refresh(node.work.id);
      }
    })
  );

  /*
    章立てのAIの提案（P-31、設計書6.66.4）。

    **提案は台帳へ直接入らない。** 章分けの提案は提案パネルに並び、
    作者が承認した1件ずつが `ChapterStore` へ入る——入った時点で
    作品一覧を作り直す（折りたたみは台帳から作られるため）。

    章名の提案だけは、章ノードが引数に要るのでコマンドパレットに出さない。
  */
  context.subscriptions.push(
    registerCommand("novelai.proposeChapters", async (node?: WorkNode) => {
      const work = await resolveWork(node, registry);
      if (!work) return;
      await proposeChapters(work, aiRegistry, proposalPanel, {
        onChaptersChanged: () => treeProvider.refresh(work.id),
      });
    }),
    // 分け済みの話ごとのファイルの頭にある【第N章】から章を立てる。
    // AIは呼ばず、台帳が空のときだけ書く（features/chaptersFromHeadings.ts）
    registerCommand(
      "novelai.chaptersFromHeadings",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (await chaptersFromHeadings(work)) treeProvider.refresh(work.id);
      }
    ),
    // バックアップ（なろう・アルファポリス）やヘルパー（カクヨムの作品管理の画面）から
    // 章立てだけを取り込む。原稿は触らず、章立てがあれば上書きせずに選ばせる（残課題 B7）
    registerCommand(
      "novelai.importChaptersFromBackup",
      async (node?: WorkNode) => {
        const work = await resolveWork(node, registry);
        if (!work) return;
        if (await importChaptersFromBackup(work)) treeProvider.refresh(work.id);
      }
    ),
    registerCommand(
      "novelai.suggestChapterName",
      async (picked?: ChapterNode) => {
        const node = requireTreeNode(picked, "章名の提案");
        if (!node) return;
        if (await suggestChapterName(node.work, node.chapter, aiRegistry)) {
          treeProvider.refresh(node.work.id);
        }
      }
    )
  );

  /*
    話の挿入と削除（設計書6.67）。**木のノードが引数に要る**ので、
    コマンドパレットには出さない（`package.json` の commandPalette）。

    実装はgitの部品を静的に読まない（名前だけのコミットの中で動的に読む。
    ブラウザ版ではそのコミットだけ省く。設計書5.8.5・6.67）。
    ここは重い部品なので動的import（`await import(...)`）を通す。
  */
  context.subscriptions.push(
    registerCommand("novelai.insertEpisodeBefore", async (picked?: EpisodeNode) => {
      const node = requireTreeNode(picked, "この話の前に挿入");
      if (!node) return;
      const known = await treeProvider.getEpisodesForNumbering(node.work);
      const blocked = unreadableFolderStop("話を挿入していません", node.work, known);
      if (blocked) {
        void vscode.window.showErrorMessage(blocked);
        return;
      }
      const { insertEpisodeBefore } = await import("./features/insertEpisode.js");
      const result = await insertEpisodeBefore(node.work, node.episode, known.episodes);
      if (result.changed) treeProvider.refresh(node.work.id);
      if (result.newFilePath) {
        // 新規作成した回は「保存でファイル数が変わった回」に当たるため、
        // 執筆量の基準を置き直す（`novelai.addEpisode` と同じ理由、設計書6.3.2）
        await progress.rebaseline(node.work);
        // 開く画面は `novelai.addEpisode` と同じ決め方。横書きの入口に決め打ちすると、
        // 台本や縦書の作品で、差し込んだ話だけが横書きで開く
        await openManuscriptFile(
          result.newFilePath,
          await openingViewTypeOf(node.work, result.newFilePath)
        );
      }
    }),
    registerCommand(
      "novelai.removeEpisodeAndRenumber",
      async (picked?: EpisodeNode) => {
        const node = requireTreeNode(picked, "この話を削除（話数を詰める）");
        if (!node) return;
        const known = await treeProvider.getEpisodesForNumbering(node.work);
        const blocked = unreadableFolderStop("話を削除していません", node.work, known);
        if (blocked) {
          void vscode.window.showErrorMessage(blocked);
          return;
        }
        const { removeEpisodeAndRenumber } = await import(
          "./features/removeEpisode.js"
        );
        const result = await removeEpisodeAndRenumber(
          node.work,
          node.episode,
          known.episodes
        );
        if (result.changed) treeProvider.refresh(node.work.id);
      }
    )
  );

  context.subscriptions.push(
    registerCommand("novelai.switchMode", async () => {
      await switchMode();
      // 押せる操作が変わるので、メニューを読み直す
      void mainMenu.refresh();
    })
  );

  /*
    **VS Code を開いた時点で点検する**（設計書6.15.1の①）。

    これまでは「取得だけ」だった（`refreshAll({ fetch: true })`）。作者の
    指示（2026-09-21）で、**溜まっていれば送り、リモートだけ進んでいれば
    取り、両方に動きがあってもファイルが重ならなければ揃える**ところまで行う。
    重なっていたら手を止めて訊く。

    await しないのは、回線が遅い環境で拡張機能の起動を待たせないため。

    **ブラウザ版ではgitの子プロセスを起こせない**ので、これまでどおり
    代役の `refreshAll`（何もしない）で済ませる（設計書5.8.5）。
  */
  /*
    **開いたときに Google ドライブから受け取る**（設計書5.10.1。送り先が Google ドライブの作品だけ）。
    保存していない文書のある作品は受け取らない（`syncDriveWorks`）。起動を待たせない。
    何も変わらなければ知らせない。ログインの窓も見比べも自動では開かない（知らせのボタンから）。
    Rittoku IME の送り手の印は、設定が入っているときだけ起動のたびと1日1回書く（5.10.8）
  */
  if (canRunProcesses()) {
    void (async () => {
      try {
        await runDriveSync(true);
      } catch (error) {
        logFailure("開いたときの Google ドライブからの受け取り", {
          詳細: error instanceof Error ? error.message : String(error),
        });
      }
    })();
    const version = String(context.extension.packageJSON.version);
    // 送り手の印は、Google ドライブの作品がありログインしているときだけ（送れないのに書くと、
    // IME の同期のアプリが送るのをやめて誰も送らなくなる。設計書5.10.8）
    const writeSender = async () => {
      // GitHub で運んでいる間は、ドライブへは送らない（上の `runDriveSync`）
      if (!hasDriveWorks() || (await workLearning?.active())) return;
      const ime = await import("./features/imeLearningSync.js");
      await ime.refreshImeSender(version, async () => (await driveDeps())?.auth.isLoggedIn() ?? false);
    };
    void writeSender();
    const senderTimer = setInterval(() => void writeSender(), 24 * 60 * 60 * 1000);
    context.subscriptions.push({ dispose: () => clearInterval(senderTimer) });
  }

  if (canRunProcesses()) {
    void (async () => {
      const handoff = await import("./features/handoffSync.js");
      const deps = handoffDeps();

      // **印は、状態が変わるたびに付け直す**（設計書6.15.1）。`deactivate()`
      // は待たれないので、そこで書こうとすると印まで残らないことがある。
      // 消えるのは送り残しが無くなったとき＝送信が通ったときだけである
      context.subscriptions.push(
        gitSync.onDidChange(() => void handoff.refreshUnsentMark(deps))
      );
      // **閉じる前の問いは、ここで仕込む。** `deactivate()` は同期関数で
      // 動的importを待てないので、読み込み済みの関数を掴んでおく
      beforeClose = () => handoff.noticeBeforeClose(deps);

      /*
        **記録済みで送れていない分を、回線が戻ったら送り直す**（作者の裁定、
        2026-10-01。`features/autoResend.ts`）。送るだけで、取り込みや合流は
        しない。同期の系の操作・開いたときの点検・見張りの取り込み／送信が
        走っている間は控える。
      */
      const { AutoResender } = await import("./features/autoResend.js");
      const resender = new AutoResender({
        registry,
        monitor: gitSync,
        // Google ドライブの作品は git で送り直さない（設計書5.10.9）
        skipWork: isDriveDestinationWork,
        // 理由を返すと、見送ったときにその理由がログに1行残る（2026-10-11。
        // 旗が立ちっぱなしで黙って見送り続けた不具合の、次の手がかりにする）
        isSyncBusy: () =>
          syncCommandsRunning > 0
            ? "同期の操作が走っている"
            : startupHandoffRunning
              ? "開いたときの点検が終わっていない"
              : false,
        afterSent: () => handoff.refreshUnsentMark(deps),
      });
      context.subscriptions.push(resender);
      // 逆向きの排他：同期の操作・見張りの取り込み／送信は、走っている
      // 送り直しを待ってから始める（上限30秒。窓は出さない）
      waitForResend = () => resender.whenIdle();
      gitSync.setBeforeOperation?.(waitForResend);

      // 起動の所要時間（設計書6.107）。点検は回線の速さに左右されるので、
      // 始まりと終わりの両方を残さないと「遅いのは点検か、その手前か」が
      // 分からない
      startupTiming.mark("点検 開始");
      startupHandoffRunning = true;
      // 見張りは点検より先に始める。点検が落ちても送り直しは効くようにする
      // （点検が走っている間は `isSyncBusy` が控えさせる）
      resender.start();
      // 点検のあいだ、札と書庫の見出しに「確かめています」を出す（作者の要望 2026-12-05）。
      // 表示だけで、点検の順序と排他には関わらない。下ろすのは旗と同じ finally
      gitSync.setChecking?.(true);
      try {
        await handoff.runStartupHandoff(deps);
      } finally {
        startupHandoffRunning = false;
        gitSync.setChecking?.(false);
      }
      noteStartupHandoffDone("点検 終了");

      // 編集部から提案が届いていれば［提案を見る］付きで知らせる（作者の裁定、2026-10-28。
      // 2026-11-01 からパネルは勝手に開かない）。編集者モードでは、届いた作者の採否を知らせる。
      // 編集用リポジトリは書庫の同期の対象外なので、別口で取り寄せる。
      // **失敗しても点検（本来の同期）は止めない**——中で例外を外へ出さない
      try {
        const automation = await import("./features/editingAutomation.js");
        await automation.collectEditorInboxQuietly(registry.list());
      } catch (error) {
        logFailure("開いたときの編集者の提案の取り込み", {
          詳細: error instanceof Error ? error.message : String(error),
        });
      }
    })().catch((error) => {
      // 点検で落ちても拡張機能の起動は止めない
      logFailure("開いたときの点検", {
        詳細: error instanceof Error ? error.message : String(error),
      });
    });
  } else {
    void gitSync.refreshAll({ fetch: true });
  }

  /*
    **はじめて開いたときの声かけは、2つを続けて出す**（設計書6.90.3）。

      1. 作家タイプ診断（作者の依頼、2026-09-13「使用開始時に…」）
      2. 使うAIを選ぶ（作者の指示、2026-08-19）

    **診断を先にする。** 何をしたいかが決まる前にAIを選ばせても、
    何のために要るのかが分からない。診断の案内は**AIを使わない**ので、
    「いまある原稿を取り込む」「編集・校閲で使う」だけなら最後まで通る。

    **同時に2つ出さない。** 通知が2枚並ぶと、どちらに答えたのか分からなくなる。
    診断の声かけが片付いてから、AIの声かけを出す。

    どちらも await しないのは、選び終わるまで拡張機能の初期化が
    止まるのを避けるためである。
  */
  void (async () => {
    const { offerWriterDiagnosis } = await import(
      "./features/writerDiagnosis.js"
    );
    await offerWriterDiagnosis(writerDiagnosisDeps());
    await offerFirstRunSetupInVsCode(context, aiRegistry);
  })().catch((error: unknown) =>
    // 待たない道なので、ここで受けないと誰も受け取らない（AIの選択を
    // 残せなかったとき〔設計書5.7.8〕など）。ログに残す
    logFailure("はじめての声かけ（診断・AIの選択）", {
      詳細: error instanceof Error ? error.message : String(error),
    })
  );

  /*
    **整備をいつ起こすか、ここで決める**（設計書6.107。0.74.9）。

    ふだんは「作品一覧の初回描画」のあとに起こす。整備の `await` と
    一覧の走査が同じスレッドで取り合い、整備がバラバラの位置で何秒も
    詰まっていたためである。

    - **0件なら、その場で起こす。** 作品が無ければ走査も描画も起きないので、
      合図が当てにならない。整備そのものは0件でも走り、除外設定の知らせ
      だけが出る道になる
    - **1件以上なら、合図を待つ。ただし上限つき**（60秒）。サイドバーを
      一度も開かない起動では合図が来ないので、待ちきったら自分で起こす
  */
  if (registry.list().length === 0) maintenanceTrigger.signal();
  else maintenanceTrigger.arm();

  // ここまでが `activate` 本体（設計書6.107）。**画面が出るのはこのあと**
  // ——VS Code が作品一覧の `getChildren` を呼ぶのは、ここを抜けてからである
  startupTiming.mark("activate 終了");

  // **VS Code 標準のMarkdownプレビューへ差し込む**（設計書6.12）。
  // 独自のプレビュー画面を作らないのは、作者が既に使っている
  // プレビュー（Ctrl+Shift+V）でそのまま見えるほうが良いため
  return {
    extendMarkdownIt<T extends MarkdownItLike>(md: T): T {
      // プレビューしている文書の作品のメモの印（設計書6.40.8）。同期で組むので覚えを引く
      return extendMarkdownItWithRuby(md, {
        memoMarkersFor: (env) => {
          const document = (env as { currentDocument?: vscode.Uri } | undefined)?.currentDocument;
          return document ? cachedMemoMarkersForPath(path.fromUri(document)) : undefined;
        },
      });
    },
  };
}

/**
 * 作品ごとの整備に何ミリ秒かかったかを、1つの注記にまとめる（設計書6.107）。
 *
 * **合計だけでは、何を疑えばよいかが決まらない。** `stat`（フォルダーが
 * 在るかを訊くだけ）が重いならクラウドの取り寄せ、`.gitignore` が重いなら
 * 書き込みの遅さを疑う。16件が一様に遅いのか1件だけが突出しているのかは、
 * 最長の1件を並べれば読める。
 *
 * 数字の区切りは `formatStartupMillis` に揃える（同じ1行の中で書き方が
 * 混ざらないように）。
 */
function describeMaintainReport(report: WorkRegistryInitReport): string {
  return [
    // **順番待ちを先に出す**（設計書6.107。0.74.9）。ここが大きければ
    // 待たされていただけで、`stat` や `.gitignore` を疑っても始まらない
    `yield 合計 ${formatStartupMillis(report.yieldMs)}ms`,
    `stat 合計 ${formatStartupMillis(report.statMs)}ms`,
    `.gitignore 合計 ${formatStartupMillis(report.ignoreMs)}ms`,
    ...(report.slowestTitle
      ? [
          // **何番目かを添える。** 遅い作品が毎回入れ替わったので、
          // 「1件目だから遅い」のかを1行で見分けられるようにする
          `最長 ${report.slowestOrder}番目 ${
            report.slowestTitle
          } ${formatStartupMillis(report.slowestMs)}ms`,
        ]
      : []),
  ].join("／");
}

/**
 * 整備に回った作品を、回った順に全部並べる（設計書6.107）。
 *
 * **最長の1件だけでは、1回の計測で見分けがつかない。** ノートPCで3回
 * 測ると遅い作品が毎回入れ替わり、どれか1件が必ず8.7秒前後だった
 * （2026-09-21）。**1件目だから遅いのか、その作品が遅い置き場にあるのか**は、
 * 順番と題と数字を全部並べて、次の起動と突き合わせれば決まる。
 *
 * 16作品なら1行が長くなるが、**ログなので構わない**（通知には出さない）。
 * 0件なら空文字を返し、呼び出し側が行ごと落とす。
 */
function describeMaintainOrder(report: WorkRegistryInitReport): string {
  if (report.works.length === 0) return "";
  const parts = report.works.map(
    (item) =>
      `${item.order} ${item.title} yield ${formatStartupMillis(
        item.yieldMs
      )}／stat ${formatStartupMillis(item.statMs)}／ignore ${formatStartupMillis(
        item.ignoreMs
      )}`
  );
  return `順に：${parts.join(" → ")}`;
}

/**
 * 作品一覧の走査に何ミリ秒かかったかを、1つの注記にまとめる（設計書6.107）。
 *
 * **「一覧が出るまで25秒」だけでは、次に何を直せばよいか決まらない。**
 * 0.74.7 で読み口を Node の `fs` へ替えても一覧の時間は動かなかったので、
 * **I/O ではなく計算そのもの**が残っている疑いがある。読み・数え・解析を
 * 分けて出せば、次に刻む場所がその場で決まる。
 *
 * 合計は**同時に走った4本ぶんの足し算**なので、壁時計の時間より大きくなる。
 * それでよい——読みたいのは「どの作業がどれだけ CPU を食ったか」である。
 *
 * ファイルを1つも読んでいなければ、走査の部分は付けない（`undefined` を
 * 返すと、`mark` 側が括弧ごと落とす）。
 *
 * 0.74.11 で2つ足した。**読みを「下ごしらえ」と「読み」に割った**のと、
 * **イベントループの遅れ**（`core/loopLag.ts`）である。遅れの合計が読みの
 * 待ちと釣り合えば「握られている」、釣り合わなければ「読み口が遅い」。
 */
function describeScanSummary(
  summary: ScanTiming,
  lag?: LoopLagReport
): string | undefined {
  /*
    **遅れは、走査が0件でも出す**（設計書6.107。0.74.11）。作品が無くても
    「起動と同時に誰かが握っている」なら、それは読み口の話ではない。
  */
  const lagPart = lag
    ? [
        `ループの遅れ 合計 ${formatStartupMillis(
          lag.totalLagMs
        )}ms／最大 ${formatStartupMillis(lag.maxLagMs)}ms`,
      ]
    : [];
  if (summary.files === 0) {
    return lagPart.length > 0 ? lagPart[0] : undefined;
  }
  return [
    `走査 合計 ${formatStartupMillis(summary.totalMs)}ms（下ごしらえ ${
      formatStartupMillis(summary.prepMs)
    }／読み ${formatStartupMillis(summary.readMs)}／数え ${
      formatStartupMillis(summary.countMs)
    }／解析 ${formatStartupMillis(summary.parseMs)}）`,
    ...(summary.slowestFile
      ? [
          `最長 ${summary.slowestFile} ${formatStartupMillis(
            summary.slowestMs
          )}ms`,
        ]
      : []),
    `ファイル ${summary.files}`,
    ...lagPart,
  ].join("／");
}

/**
 * 閉じる前に、未送信を問う仕掛け（設計書6.15.1の④）。
 *
 * **`deactivate()` は同期関数で、動的importを待てない。** 起動時に
 * `features/handoffSync.ts` を読み込んだ時点で、ここへ関数を掴んでおく。
 * ブラウザ版では読み込まないので `undefined` のまま（gitが無いので問う相手もいない）。
 */
let beforeClose: (() => void) | undefined;

/**
 * 窓の札を消す（MCP の windows.list）。起動時に掴んでおく。
 *
 * **消すのは非同期なので、`deactivate()` から約束を返して待ってもらう。**
 * 待ち切られないこともあるが、そのときは札の `updatedAt` が古くなり、
 * MCP が「たぶん閉じた」と印を付ける（それが受け皿）。
 */
let closeWindowCard: (() => Promise<void>) | undefined;

/**
 * Rittoku IME との連動（設計書6.13.7）。起動時に作り、閉じるときに
 * 「作品なし」（`workUid: null`）を書く。札と同じく待ち切られないことがあり、
 * そのときは IME が知らせの古さ（15分）で閉じた扱いにする。
 */
let imeLink: ImeLinkHandle | undefined;
let closeImeLink: (() => Promise<void>) | undefined;

/**
 * 知らせの記録（MCP の notices.recent）の溜まっている分を書き出す。起動時に掴んでおく。
 * 札と同じく待ち切られないことがあるが、そのときは閉じる前の1秒ぶんが欠けるだけ。
 */
let flushNoticeRecorder: (() => Promise<void>) | undefined;

export function deactivate(): Promise<void> | undefined {
  /*
    **閉じる前に未送信を問う**（設計書6.15.1、作者の裁定 2026-09-21）。

    **これは確実には動かない。** VS Code は `deactivate()` の非同期の完了を
    待ち切らないので、問いが出ないまま閉じることがある。**通信や電池が
    切れる場面と同じ形の危なさである。**

    だから**これを唯一の守りにしていない**——出なかったときの受け皿が
    「送らずに閉じた」印（`globalState`）と、次に開いたときの点検である。

    **ここで落ちても後片付けは続ける。** 問いのために閉じ際の始末を
    落とすほうが重い
  */
  try {
    beforeClose?.();
  } catch (error) {
    logFailure("閉じる前の未送信の確認", {
      詳細: error instanceof Error ? error.message : String(error),
    });
  }

  // 後片付けは context.subscriptions に任せる。
  // ログだけは遅延生成でsubscriptionsに載っていないので個別に閉じる
  disposeLog();

  // 札は最後に消す（上の問いやログの片づけを、札の消去の待ちで遅らせない）。
  // 知らせの記録も溜まっている分を書き出す（閉じる直前の知らせを落とさない）
  if (!closeWindowCard && !flushNoticeRecorder && !closeImeLink) return undefined;
  return Promise.all([
    closeWindowCard?.().catch(() => undefined),
    closeImeLink?.().catch(() => undefined),
    flushNoticeRecorder?.().catch(() => undefined),
  ]).then(() => undefined);
}

/**
 * 「作品を追加」に渡された、場所と作品名（設計書5.8.13）。
 *
 * **ブラウザ版の実動テストのための口である。** `npm run test:web` は
 * ブラウザのVS Codeを立ち上げて拡張機能を動かすが、選択画面や入力画面を
 * 押す手が無い。そこでコマンドに引数を渡せるようにして、その2つを飛ばす。
 *
 * **形を確かめてから使う。** このコマンドは詳細メニュー・コマンドパレット・
 * 右クリックからも呼ばれ、そこでは別のもの（`Uri` など）が渡ってくる。
 * 欄が揃っていないものは「引数なし」と同じに扱い、これまでの画面を出す。
 */
/**
 * Claude Code から渡された形式（設計書6.87.18）を、作る画面の答えの形へ。
 * 渡されていなければ undefined（画面で訊く）。値は受け口で確かめてある
 */
function presetWorkType(preset: SetupRequest): WorkFormatDef | "unset" | undefined {
  if (preset.format === undefined) return undefined;
  if (preset.format === "unset") return "unset";
  return selectableWorkFormats().find((format) => format.key === preset.format);
}

function parseAddWorkArgument(
  arg: unknown
): { folderPath: string; title?: string } | undefined {
  if (typeof arg !== "object" || arg === null) return undefined;
  const candidate = arg as { folderPath?: unknown; title?: unknown };
  if (typeof candidate.folderPath !== "string") return undefined;
  if (candidate.folderPath.trim().length === 0) return undefined;
  const title =
    typeof candidate.title === "string" && candidate.title.trim().length > 0
      ? candidate.title.trim()
      : undefined;
  // 前後の空白は落として渡す（貼った場所に紛れ込む。2026-09-24）
  return { folderPath: candidate.folderPath.trim(), title };
}

/**
 * プロットモードの一覧から渡された引数か（設計書6.36.3）。
 *
 * **形を確かめてから使う。** 右クリック（`Uri`）・詳細メニュー（`WorkRef`）・
 * コマンドパレット（引数なし）と同じ口を通るので、名前だけで信じない。
 */
function asEpisodePlotRef(arg: unknown): EpisodePlotCheckRef | undefined {
  if (typeof arg !== "object" || arg === null) return undefined;
  const candidate = arg as Partial<EpisodePlotCheckRef>;
  if (candidate.type !== "episodePlot") return undefined;
  if (!candidate.work || typeof candidate.chapter !== "number") return undefined;
  if (candidate.check !== "design" && candidate.check !== "contrast") {
    return undefined;
  }
  return candidate as EpisodePlotCheckRef;
}

/**
 * そのファイルが属する作品を探す。
 * 深い作品フォルダを先に見て、入れ子の場合は内側を選ぶ。
 */
function findWorkForPath(
  registry: WorkRegistry,
  filePath: string
): WorkEntry | undefined {
  // 中身は `core/workRegistry.ts` の `findWorkForFile`（2026-09-24）。
  // ここに判定の写しがあり、ブラウザ版では登録簿の場所（生の日本語）と
  // 開いた本文の場所（符号化された形）が食い違って、作品を引けなかった
  // （下の欄に種類の目安も今日の執筆量も出なかった）
  return findWorkForFile(registry.list(), filePath);
}

/**
 * 開いているファイルから、**処理の対象として**作品を決める。
 *
 * `findWorkForPath` と引き方は同じで、**推し量ったという印**を付けて返す
 * （作者の裁定、2026-09-23。`core/workTarget.ts` の `markInferredWork`）。
 * 開いていたファイルが別の作品のものだっただけで、「以降は訊かない」の
 * 確認が黙って通らないようにする。
 *
 * **ステータスバーや保存時の記録には使わない**——そちらは確認を出さないので
 * 印は要らず、`findWorkForPath` のままでよい。
 */
/**
 * コマンドの引数と開いている画面から、**訊かずに分かる**作品を引く
 * （種類の関門、設計書6.109.7）。
 *
 * 右クリック・ステップは作品（`WorkRef` や一覧のノード）を、ファイルの
 * 右クリックは場所（`Uri`）を渡す。どれも無ければ開いている本文の作品、
 * 作品が1つしか無ければその作品。**それでも決まらなければ undefined**
 * ——ここで作品を選ばせない（選ぶのは前提の関門かコマンド自身）。
 */
function workOfCommandArgs(
  registry: WorkRegistry,
  command: string,
  args: readonly unknown[]
): WorkEntry | undefined {
  const first = args[0];
  if (first instanceof vscode.Uri) {
    return findWorkForPath(registry, fromUri(first));
  }
  if (first && typeof first === "object" && "work" in first) {
    const candidate = (first as { work?: unknown }).work;
    if (
      candidate &&
      typeof candidate === "object" &&
      typeof (candidate as WorkEntry).id === "string" &&
      typeof (candidate as WorkEntry).folderPath === "string"
    ) {
      return candidate as WorkEntry;
    }
  }
  const works = registry.list();
  if (findAction(command)?.requiresWork) {
    // 作品を渡されない操作は選んだ作品で動く（設計書6.124.5）。関門も同じ作品を見る。
    // 選んでいなければ、作品は選ぶ画面で決まる
    const decision = decideWorkTarget({
      registeredIds: works.map((work) => work.id),
      selectedWorkId: selectedWorkNow?.id(),
      fromMenu: detailMenuAsk !== undefined,
    });
    return decision.kind === "use"
      ? works.find((work) => work.id === decision.workId)
      : undefined;
  }
  // 開いているファイルに効く操作。原稿エディタ（WebView）で書いているときも、
  // その作品を見る（`activeTextEditor` だけだと原稿エディタでは空になる）
  const opened = activeManuscriptUri();
  if (opened) {
    const found = findWorkForPath(registry, fromUri(opened));
    if (found) return found;
  }
  return works.length === 1 ? works[0] : undefined;
}

function inferredWorkOfPath(
  registry: WorkRegistry,
  filePath: string
): WorkEntry | undefined {
  const work = findWorkForPath(registry, filePath);
  return work ? markInferredWork(work, "file") : undefined;
}

/**
 * いま作者が見ている本文（作者の実機報告、2026-09-06）。
 *
 * **素のエディタと原稿エディタの、どちらで開いていても同じ答えを返す。**
 * 原稿エディタはWebView（カスタムエディタ）なので `activeTextEditor` は
 * undefined になり、これを直に見ているコマンドは、原稿エディタで書いている
 * 作者に「本文のファイルを開いてから実行してください」と言い返していた
 * （「縦書きで開く」が原稿エディタから一度も使えなかった）。
 *
 * **VS Code 1.131 の新しいMarkdown編集画面（hybrid Markdown editor）も同じ。**
 * あちらも `TextEditor` を持たないので、エクスプローラーから `.md` を開いた
 * 作者が「縦書きで開く」を押すと、同じ断り文句で止まっていた
 * （実機、2026-09-12）。開き直すだけの操作に、場所以上のものは要らない。
 *
 * **判定を1本にまとめてあるので、同じ形のコマンドを足すときはここを通す。**
 * 順は素のエディタが先——タブが原稿エディタでも、作者がカーソルを置いて
 * いるのは素のエディタ側、ということがある。
 */
function activeManuscriptUri(): vscode.Uri | undefined {
  return (
    vscode.window.activeTextEditor?.document.uri ?? activeManuscriptTabUri()
  );
}

/**
 * 作品を持たない操作のログを、どの作品フォルダへ残すか。
 *
 * **作者に問いかけない。** AIチューニング（設計書6.49）のように作品を
 * 要さない操作でも、ログがファイルに残らないと原因を追えない
 * （出力パネルはVS Codeを閉じると消える）。かといって
 * 「どの作品のログに書きますか」と訊くのは、作者にとって意味の無い問いである
 * ——測っているのはモデルの性質であって、どの作品を選んでも結果は同じ。
 *
 * そこで**迷いようが無いときだけ**決める。開いているファイルの作品、
 * それも無ければ登録が1つのときのその作品。決められなければ undefined を
 * 返し、これまでどおり出力パネルにだけ残す（無理に書き先を作らない）。
 */
function logTargetWorkFolder(registry: WorkRegistry): string | undefined {
  // 原稿エディタで書いているときも、その作品のログへ残す
  const uri = activeManuscriptUri();
  const opened = uri ? findWorkForPath(registry, fromUri(uri)) : undefined;
  if (opened) return opened.folderPath;
  const works = registry.list();
  return works.length === 1 ? works[0].folderPath : undefined;
}

/**
 * 実行の結果を通知する。**一部でも失敗していれば「完了」と言わない。**
 *
 * 実データで、誤字脱字検知が3件中2件タイムアウトした回に
 * 「完了しました。指摘 0件 / 失敗 2チャンク」と出ていた
 * （作者のログ、2026-08-29）。作者からは「誤字が無かった」と読めるが、
 * 実際には**本文の3分の2を見ていない**。同じ形が伏線・逸脱・推敲・矛盾にも
 * あったので、通知の入口をここへ集めた（0.28.8）。
 *
 * 失敗があるときは、①見出しを「一部を処理できませんでした」に変え
 * ②通知そのものを警告にし ③**見ていない部分があること**を言葉で伝える。
 *
 * @param headline 「伏線の検知」のような処理の名前（「が完了しました」は付けない）
 * @param tail 成功時にだけ添える案内（「台帳へはまだ入れていません」など）
 */
function notifyRunCompletion(options: {
  headline: string;
  parts: string[];
  failedCount: number;
  /** 全体の件数。分かるときだけ渡す（「3件中2件」と言えるようにする） */
  totalCount?: number;
  /** 落ちた回の失敗。次の一手を1つ選ぶ（`core/failureNextStep.ts`） */
  aiFailures?: readonly AIError[];
  tail?: string;
  /**
   * 失敗に、待ち時間で切れた時間切れが混じっていたか。混じっていればチューニングへ
   * 誘う（6.49）。**Node の上限で切れたものは含めない**（`ceilingTimedOut` で渡す）
   */
  timedOut?: boolean;
  /**
   * 失敗に、Node の上限（約300秒）で切れた時間切れが混じっていたか
   * （`AIFetchCeilingTimeoutError`、2026-10-23）。混じっていれば、待ち時間では
   * 変わらないことと、送る量を減らす道を示す
   */
  ceilingTimedOut?: boolean;
  /** いま使うAIが有料か。**渡さないときは中立に言う**（誤って「無料」と言わない） */
  isPaid?: boolean;
  /** どの機能のAIを測らせるか。**渡さないと既定のAIを測って空振りする**（6.28.9） */
  tuningFeature?: AssignableFeature;
}): void {
  const summary = options.parts.join(" / ");

  if (options.failedCount > 0) {
    const total =
      options.totalCount !== undefined && options.totalCount > 0
        ? `${options.totalCount}件中`
        : "";
    // いちばん多い種別の一手を1つだけ言う（時間切れなら、下の2つの案内のどちらか）
    const step = completionStepFor(options);
    // 時間切れが1件でも混じっていれば、チューニングへ誘う（AI の側の一手があるときを除く）。
    // 料金の断りは、有料と分かっているときだけ強く言う
    const tuningNote = step.tuning
      ? "時間切れが起きています。「AIチューニングを実行」で、" +
        "このモデルに合った待ち時間を測れます" +
        (options.isPaid === true
          ? "（AIを呼び出すため料金がかかります）。"
          : options.isPaid === false
            ? "（AIを呼び出しますが、このAIは無料です）。"
            : "（AIを呼び出します。有料のAIでは料金がかかります）。")
      : "";
    // 壁で切れた分には、延ばす案内もチューニングの誘いも出さない。
    // 効く操作の文は相談の時間切れ（`recoveryForAIError`）と同じものを使う
    const ceilingNote = step.ceiling
      ? "VS Code の通信の上限（約300秒）で時間切れになった部分があります。" +
        "この上限は待ち時間の設定を延ばしても変わりません。" +
        FETCH_CEILING_RECOVERY
      : "";
    const buttons = step.tuning ? ["AIチューニングを実行"] : [];
    void vscode.window
      .showWarningMessage(
        `${options.headline}は一部を処理できませんでした（${total}${options.failedCount}件が失敗）。` +
          `${summary}。` +
          "失敗した部分は確認していないため、そこに何かあっても表示されていません。" +
          "ログで理由を確認し、もう一度実行してください（成功した部分は再利用されます）。" +
          step.note +
          ceilingNote +
          tuningNote,
        ...buttons
      )
      .then((answer) => {
        if (answer === "AIチューニングを実行") {
          // **その機能の割当先を測らせる。** 引数なしだと既定のAIを測り、
          // 割当が別なら「測ったのに直らない」ことになる
          void vscode.commands.executeCommand(
            "novelai.measureContext",
            options.tuningFeature
          );
        }
      });
    return;
  }

  void vscode.window.showInformationMessage(
    `${options.headline}が完了しました。${summary}。${options.tail ?? ""}`
  );
}

/**
 * コマンドの引数として来たものが、機能別割当のキーか。
 *
 * **一覧はコマンド側で持たない**（`ASSIGNABLE_FEATURES` が唯一の定義）。
 * コマンドは外から任意の値で叩けるので、知らない値は「既定」に落とす。
 */
function isAssignableFeature(value: unknown): value is AssignableFeature {
  return (
    typeof value === "string" &&
    (ASSIGNABLE_FEATURES as string[]).includes(value)
  );
}

/**
 * 誤字脱字検知の結果を要約して通知する。作品全体・1話単位のどちらからも呼ぶ。
 *
 * **件数は提案パネルに出たものを言う**（設計書6.8）。検知が返した件数を
 * そのまま言うと、前に適用済み・解消済みだったものまで数えてしまい、
 * 通知が「指摘 1件」なのにパネルの見出しは「誤字脱字 0件」になる
 * （2026-09-06、作者の実機報告）。
 *
 * @param shown `proposalPanel.showResults` が返した、一覧に残った件数
 */
function reportTypoCheckResult(
  label: string,
  result: TypoCheckRunResult,
  shown: IncomingCount
): void {
  const parts = describeCheckRunCounts({
    shown: shown.remaining,
    // 本文へ当てる前に落としたぶんと、パネルで既に片付いていたぶんの両方
    alreadyHandled: result.alreadyAppliedCount + shown.handled,
    rejected: result.rejectedCount,
  });
  notifyRunCompletion({
    headline: label,
    parts,
    failedCount: result.failedChunks,
    aiFailures: result.aiFailures,
    totalCount: result.totalChunks,
    // **時間切れが1件でもあれば、測って直せることを伝える。**
    // 有料かどうかも渡す——「実行しますか」と誘う以上、押す前に
    // 料金が出るのかどうかが分かっていなければならない。
    // **壁（Node の上限）で切れた分は数えない**（作者の裁定「壁のときは勧めない」、
    // 2026-10-23）。待ち時間を測り直しても、その壁は動かない
    timedOut: result.timedOutChunks - result.ceilingTimedOutChunks > 0,
    ceilingTimedOut: result.ceilingTimedOutChunks > 0,
    isPaid: result.usedPaidProvider,
    // 誤字脱字に割り当てたAIを測らせる（既定とは別のことがある）
    tuningFeature: "typo",
  });
}

/**
 * 選んだ作品（設計書6.124.5）。
 *
 * **`resolveWork` はモジュールの関数で、画面を持たない。** 実体は `activate()` の中で
 * 作るので、起動のときにここへ預ける。預ける前（起動の途中）は `undefined` で、作者に訊く。
 */
let selectedWorkNow: SelectedWork<WorkEntry> | undefined;

/** メニューから押した操作へ渡す、選んだ作品。渡さないなら undefined */
function selectedWorkRefFor(command: string): WorkRef | undefined {
  const work = selectedWorkNow?.work();
  return work && detailMenuPassesWork(command) ? { type: "work", work } : undefined;
}

/**
 * 作品を選ぶ画面で上に置く手がかりを訊く口（作者の判断 2026-11-02）。
 *
 * 推し量って走らせるためではなく、選ぶ画面の並びを決めるだけなので、外れても作者が
 * 見て選び直せる。預ける前（起動の途中）は並びを変えない。
 */
let likelyWorkHints: (() => LikelyWorkHints) | undefined;

/**
 * 原稿エディターで前に出た話を、相談の対象へ伝える口（2026-12-23）。
 *
 * 原稿エディターは相談パネルより先に登録され、開き直しでは起動の途中に前へ出た知らせが届く。
 * パネルを直に指すと、まだ作られていないものを触って落ちるので、作ったあとに預ける。
 */
let followChatTarget:
  | ((filePath: string, restored?: boolean) => void)
  | undefined;

/**
 * いま押された操作が、メニューから押されたのに渡す作品が無かったものか
 * （作品を選んでいない。`core/workTarget.ts` の `DETAIL_MENU_ARGS`）。
 *
 * 入っているあいだに作品を決める所（`resolveWork`）が呼ばれたら、
 * 選ぶ画面を出す。**最初の1回で使い切る**——コマンドが作品を決めたあとに
 * 呼ぶ別の処理まで訊き直さないため。入れ物は押されるたびに作り、
 * 包みが終わるときに自分の入れ物だけを片づける。
 */
let detailMenuAsk: object | undefined;

/** ツリーから呼ばれた場合はそのノード、コマンドパレットからは選択させる */
interface ResolveWorkOptions {
  /**
   * 作品ごとの補足。どれを選ぶべきかの判断材料を出す。
   *
   * **件数の印は全作品を合わせた数なので、それだけではどの作品に
   * 溜まっているのか分からない**（実機で発覚、2026-08-14）。
   * 承認待ちのように作品ごとに数が違うものは、選ぶ場面で内訳を見せる。
   */
  annotate?: (work: WorkEntry) => Promise<{ note?: string; order?: number }>;
  title?: string;
  /**
   * 作品を渡されずに動いたとき、訊かずに選んだ作品を使ってよいか（設計書6.124.5）。
   * 使った作品には「推し量った」印が付く。
   *
   * **省けば true。** 作品に手を加える操作（作品名の変更・改行の統一・投稿）だけ
   * false を渡し、押し間違いで別の作品に手を入れないようにする。このときは必ず訊き、
   * 一覧の並びも変えない（Enter だけで進むと、訊いた意味が無くなる）。
   */
  preferLast?: boolean;
  /**
   * 一覧の外を押しても閉じない（VS Code の `ignoreFocusOut`）。
   *
   * **既定では付けない。** 付けると Esc か［取りやめる］でしか閉じられず、
   * 気軽に開いて閉じる操作では邪魔になる。2台の原稿をそろえる操作のように、
   * 補足を読みながら選ぶ一覧だけが付ける（2026-10-11）
   */
  ignoreFocusOut?: boolean;
}

/**
 * コマンドへ「この作品で」と指定するための最小の入れ物。
 *
 * ツリーから呼ばれるときは `WorkNode` が来るが、相談パネルからのように
 * 作品だけが分かっている場合もある。`resolveWork` は種別と作品しか見ないので、
 * この形だけを要求する（`WorkNode` はそのまま渡せる）。
 */
export type WorkRef = Pick<WorkNode, "type" | "work">;

/**
 * 引数が作品の入れ物（`WorkRef`）か。引数を任意に受けるコマンド
 * （ほかの所からは引数なしで呼ばれる）で、作品を渡されたときだけ使うため
 */
function isWorkRefArg(value: unknown): value is WorkRef {
  if (typeof value !== "object" || value === null) return false;
  const ref = value as { type?: unknown; work?: unknown };
  return (
    ref.type === "work" &&
    typeof ref.work === "object" &&
    ref.work !== null &&
    typeof (ref.work as { id?: unknown }).id === "string"
  );
}

/**
 * 相談パネルから起動できる機能と、対応するコマンド。
 *
 * **校正・校閲だけは別扱い**（結果を提案パネルへ出すところまでが
 * 一続きで、そのパネルはここが持っているため）。それ以外は
 * **既にあるコマンドへそのまま渡す**。処理を二重に持つと、
 * 片方だけ直したときに「メニューからは動くのに相談からは動かない」
 * という食い違いが出る。
 */
const CHAT_RUN_COMMANDS: Partial<Record<ChatRunKind, string>> = {
  // 検知は 2026-09-06 にここへ寄せた（設計書6.8.16）。相談側に写しを置くと、
  // 件数の数え方・完了の知らせが片方だけ古くなる。**寄せられないのは
  // 「いま開いている話だけ」（checkTyposForFile）だけで、その理由は
  // `run` に書いてある**
  checkTypos: "novelai.checkTypos",
  // 表記ゆれは、コマンド側が0組で黙っていたので寄せられなかった。
  // その口を `describeNotationResult` に揃えて寄せた（2026-09-06）
  checkNotation: "novelai.checkNotation",
  checkProofread: "novelai.checkProofread",
  checkDeviations: "novelai.checkDeviations",
  checkContradictions: "novelai.checkContradictions",
  extractSettings: "novelai.extractSettings",
  extractThisEpisode: "novelai.extractSettingsEpisode",
  extractCharacters: "novelai.extractCharactersOnly",
  extractLocations: "novelai.extractLocationsOnly",
  extractAbilities: "novelai.extractAbilitiesOnly",
  extractOrganizations: "novelai.extractOrganizationsOnly",
  extractWorld: "novelai.extractWorldOnly",
  generateSettingsDocs: "novelai.generateSettingsDocs",
  openSettingsPanel: "novelai.openSettingsPanel",
  unifyCharacters: "novelai.unifyCharacters",
  applyPendingUpdates: "novelai.applyPendingUpdates",
  generateSynopses: "novelai.generateSynopses",
  generateWorkBlurb: "novelai.generateWorkBlurb",
  generateCatchphrases: "novelai.generateCatchphrases",
  openSynopsisDocs: "novelai.openSynopsisDocs",
  generatePlot: "novelai.generatePlot",
  // 隠し機能（設計書6.3.6.5）。詳細メニューには無く、ここと コマンドパレットからだけ
  suggestContests: "novelai.suggestContests",
};

/**
 * いま開いている本文の作品（設計書6.68.2）。
 *
 * 投稿先の台帳を読むのは `features/postingCopyRegistered.ts` に寄せてある——
 * 入口が3つあるので、読み方と失敗の扱いを写さない。
 */
function activePostingCopyWork(registry: WorkRegistry): WorkEntry | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return undefined;

  return workOfPath(registry, fromUri(editor.document.uri));
}

/**
 * そのファイルが属する作品（登録簿で引く）。
 *
 * **引き方を1か所に置く。** 普通のエディタ（`activePostingCopyWork`）と
 * 原稿エディタ（`ManuscriptEditorDeps.workOf`）が別々に引くと、同じ操作の
 * 結果が画面によって変わる。入れ子の作品では内側を選ぶ（`findWorkForPath`）。
 */
function workOfPath(
  registry: WorkRegistry,
  filePath: string
): WorkEntry | undefined {
  return findWorkForPath(registry, filePath);
}

/**
 * 開いている本文の作品を引いて、手書きの提案を置く（設計書5.6.1.1）。
 * 作品の外のファイルでは置き先の台帳が無いので、理由を出して止める
 */
async function proposeByHandInWork(
  registry: WorkRegistry,
  document: vscode.TextDocument,
  range: vscode.Range,
  kind: HandProposalKind
): Promise<void> {
  const work = workOfPath(registry, fromUri(document.uri));
  if (!work) {
    void vscode.window.showWarningMessage(
      "登録した作品の本文で実行してください（提案は作品ごとに置きます）。"
    );
    return;
  }
  await proposeByHand(work, document, range, kind);
}

/**
 * いま開いている本文の話数（設計書6.92）。
 *
 * **数え方を増やさない。** ファイル名の解釈は `episodeParser.ts` の
 * `parseEpisodeFileName` が持っており、合本・日付名・範囲（第3〜4話）の
 * 扱いもそこで決まっている。ここで正規表現を書くと、一覧や統計と
 * 食い違う話数が資料の絞り込みにだけ出る。
 *
 * 範囲のある話は先頭（`chapterStart`）で見る。日付で名付けた記事は
 * 話数を持たないので `null` になり、絞り込みは掛からない。
 */
function chapterOfPath(filePath: string): number | null {
  return parseEpisodeFileName(path.basename(filePath)).chapterStart;
}

/**
 * コマンドの対象の作品を決める。**決まったら、ログの書き先もその作品へ向ける**
 * （0.81.4）。
 *
 * ログの書き先は `useLogFile` で切り替える1つの共有の値で、向け直さないと
 * **直前に触った作品のログ**へ書く。実機では「教科書チート_確認用 の投稿先を
 * カクヨム にしました。」が、関係の無い `いじめられっ子_確認用` のログに
 * 入っていた。90余りのコマンドがここを通るので、入口で1度向けておく
 * （機能の側でも、記録の直前に向け直す。`logTargetBeforeNotifyDone.test.ts`）。
 */
async function resolveWork(
  node: WorkRef | undefined,
  registry: WorkRegistry,
  options: ResolveWorkOptions = {}
): Promise<WorkEntry | undefined> {
  const work = await resolveWorkUnrouted(node, registry, options);
  // 取りやめたときは向け直さない（何も起きていないので、記録も無い）
  if (work) useLogFile(work.folderPath);
  return work;
}

/**
 * 選ぶ一覧で作者が選んだ作品を、選んだ作品にする（設計書6.124.5）。
 *
 * 一覧が出るのは作品を選んでいないときなので、覚えないと次の操作でもう一度訊く。
 * **右クリックや知らせから渡された作品では替えない。** 別の作品に1回だけ何かをした
 * つもりなのに、相談やメニューの作品まで替わってしまう
 */
function rememberPickedWork(
  work: WorkEntry | undefined,
  options: ResolveWorkOptions
): WorkEntry | undefined {
  if (work && (options.preferLast ?? true)) selectedWorkNow?.select(work.id);
  return work;
}

async function resolveWorkUnrouted(
  node: WorkRef | undefined,
  registry: WorkRegistry,
  options: ResolveWorkOptions = {}
): Promise<WorkEntry | undefined> {
  if (node && node.type === "work") return node.work;

  const works = registry.list();
  if (works.length === 0) {
    vscode.window.showInformationMessage("作品が登録されていません。");
    return undefined;
  }

  /*
    順（1作品だけ → 選んだ作品 → 訊く）は `decideWorkTarget` が
    持つ（設計書6.124.5）。メニューの印を使うのは最初の1回だけ——コマンドが作品を
    決めたあとに呼ぶ別の処理まで訊き直さない
  */
  const fromMenu = detailMenuAsk !== undefined;
  detailMenuAsk = undefined;
  const decision = decideWorkTarget({
    registeredIds: works.map((work) => work.id),
    selectedWorkId: selectedWorkNow?.id(),
    fromMenu,
    preferLast: options.preferLast,
  });
  if (decision.kind === "use") {
    const found = works.find((work) => work.id === decision.workId);
    /*
      **推し量った作品には印を付けて返す**（作者の裁定、2026-09-23）。印の付いた
      作品は、「以降は訊かない」を選んであっても確認が出る（`views/notify.ts` の
      `confirmRun`）。選んだ作品を見落としたまま、長い処理が黙って走るのを防ぐ
    */
    if (found) {
      return decision.inferred
        ? markInferredWork(found, decision.inferred)
        : found;
    }
  }

  const title = options.title ?? "作品を選択";
  if (!options.annotate) {
    /*
      **いちばんありそうな作品を上へ**（作者の判断 2026-11-02）。書いている原稿 →
      作品一覧で選んでいる行の順。VS Code の一覧は先頭が選ばれた状態で開くので、
      当たっていれば Enter だけで進める。
      作品に手を加える操作（`preferLast: false`）は並べ替えない——Enter だけで
      別の作品に手が入るのを避けるため。
      （補足付きの一覧〈annotate〉は「溜まっている作品を上」の並びを持っている）
    */
    const ordered = orderByLikelyWork(
      works,
      (options.preferLast ?? true) ? (likelyWorkHints?.() ?? {}) : {}
    );
    const picked = await showQuickPickKeepingFocus(
      [
        ...ordered.map(({ work: w, reason }) => ({
          label: abbreviateTitle(w.title),
          // 先頭に置いた理由を見せる。黙って並びが変わると、作者には
          // 登録順が崩れたように見える
          description: reason
            ? `${describeLikelyWorkReason(reason)}　${w.folderPath}`
            : w.folderPath,
          // 省略したときだけ全文を添える。短い題にまで2行目を足すと、
          // 選ぶだけの窓が縦に伸びて読みにくくなる
          detail: isAbbreviated(w.title) ? w.title : undefined,
          work: w,
        })),
        // Escでも閉じられるが、それを知らない人には出口が無いように見える
        cancelItem(),
      ],
      { title, ignoreFocusOut: options.ignoreFocusOut }
    );
    return rememberPickedWork(
      picked && "work" in picked ? picked.work : undefined,
      options
    );
  }

  const notes = await Promise.all(works.map((work) => options.annotate!(work)));
  // 溜まっている作品を上に出す。作者はたいていそれを選びたい
  const items = sortByPickOrder(
    works.map((work, index) => ({
      // **長い作品名は省略する**（作者の裁定、2026-09-06）。右に出る
      // 「未反映3件」などの補足が、幅の外へ押し出されて読めなくなるため
      label: abbreviateTitle(work.title),
      description: notes[index].note ?? "",
      // 全文は2行目に出す（省略していなければ、これまでどおり置き場だけ）
      detail: isAbbreviated(work.title)
        ? `${work.title}（${work.folderPath}）`
        : work.folderPath,
      order: notes[index].order ?? 0,
      work,
    }))
  );

  const picked = await showQuickPickKeepingFocus(
    [...items, cancelItem()],
    { title, ignoreFocusOut: options.ignoreFocusOut }
  );
  return rememberPickedWork(
    picked && "work" in picked ? picked.work : undefined,
    options
  );
}
