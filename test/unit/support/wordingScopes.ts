/**
 * くだけた言い方の見張り（`casualWording.ts`）が見るファイルの範囲。
 *
 * 1回目（同期）と2回目（投稿・AI）の範囲をここに置くのは、3回目の `cross/screenWording.test.ts` が
 * 「この2つを除いた全部」を見るため。試験のファイルから読むと、その試験まで一緒に走る。
 */

/** 同期と受け渡し（`src/` からの道）。文を借りている先も入れる */
export const SYNC_SCOPE =
  /^(core\/(autoResendPlan|conflictFile|drive\w*|git[A-Z]\w*|git|github\w*|handoffPlan|syncAllPlan|syncEntryNames|syncPresave|syncTarget|ignoredCollisions|libraryMerge|massDeleteText|mergeGuard|mergePreview|unsentMark|editorFetchTrouble|postingLedgerMerge|workPickNotes|googleLogin|googleOAuth|googleClientConfig)|features\/(addWorkFromGithub|addWorkFromGithubWeb|driveSync|driveWorkImport|gitOnboarding|gitRestore|gitSync|githubRepoPicker|googleDriveAuth|handoffSync|joinAsEditor|mergeIntoLibrary|offerLibraryMerge|renamedApart|resolveConflicts|resolveDivergence|resolveSyncTarget|revokeEditorAccess|shareWithEditor|strandedDraftCompare|strandedDraftNotice|syncAllWorks|syncDigest|deleteEditingRepository|editingAutomation|autoResend|finishReview|leftMarkers|missingWorksNotice|postingPlace|largeFilesIgnore|editingSite))\.ts$/;

/** 投稿・書き出し・取り込み・AI・相談（`src/` からの道）。まとまりごとに分けて持つ */
export const POSTING_AI_SCOPES: ReadonlyArray<readonly [what: string, files: RegExp, atLeast: number]> = [
  [
    "投稿・出し直し・新話投稿・投稿の記録",
    /^(core\/(posting(?!LedgerMerge)\w*|posted\w*|episodeCopy|narou(Api|ApiGate|Ruby)|announce\w*|snsShare|newWorkEnvelope|finishNewWork|finishReportDoc|ownWorks\w*|ownWorkPendingStats|unregistered\w*|worksInfo\w*|workInfo\w*|publicUrl|chapterEnvelope|outbox\w*)|features\/(posting(?!Place)\w*|posted\w*|episodeCopy|narou\w*|generateAnnouncement|copyNewWorkForHelper|finishNewWork|openForHelper|openSiteLink|worksInfoPanel|collectUnregisteredWorks|unregisteredOwnWorks|ownWork\w*|importOutboxInbox|publicFetch)|models\/posting\w*|views\/(narouNotesPanelHtml|worksInfoPanelHtml))\.ts$/,
    60,
  ],
  [
    "書き出し（PDF・EPUB・note・ZIP）",
    /^(core\/(epub\w*|print\w*|pdfExportConfig|noteExport|noteEnvelope|noteMarkdown|noteLinkGaps|notePreview|workZip|coverBake\w*|docx\w*|bookStore|neopage\w*|wordManuscript)|features\/(export(Epub|Pdf|NeopageImport)|epubEditorPanel|importWorkFromZip|noteEnvelopeParts)|models\/book|views\/epubEditorPanelHtml)\.ts$/,
    25,
  ],
  [
    "取り込み（なろう・カクヨム・note・写真・合本）",
    /^(core\/(backup\w*|collected\w*|photo\w*|noteBackup\w*|noteHtmlToMarkdown|noteArticleMatch|noteLibrary\w*|episodeImport|episodeBackupImport|importRecordMarkdown|alphapolisBackup|narouBackup|splitCollected|imageInput|workCollection|pngDecode)|features\/(import(ChaptersFromBackup|NoteBackup|NoteExport|Posted)|manuscriptImport|manuscriptBackupImport|backup\w*|docxImport|photoTranscribe|addCollection|addEpisodeFiles|splitCollectedFile|pickCollectedEpisode|wordDrop|dropTargetPick|noteBackupImages|noteWork)|views\/photoTranscribePanelHtml)\.ts$/,
    40,
  ],
  [
    "AI の接続・実行・失敗・中止・順番待ち",
    /^(ai\/\w+|core\/(ai(Activity|Reachability|Sequence)|localAi\w*|localModelUnload|lmstudioChat|ollama\w*|strata\w*|model(Experts|MemoryFit|Tuning\w*)|contextProbe\w*|paidUsageNotice|largerModelAdvice|failureNextStep|chunk\w*|parallelChunks|remoteLocalAi|endpointNotice|exclusiveCommands|featureAssignment|output(Ceiling|Probe)|sendVolume|tuning\w*|bundled\w*|truncatedResponse|usageLog|wholeReadConsent|etaEstimate|processAvailability|runRequest)|features\/(ai\w+|localAi\w*|assignFeatureAI|chunk\w*|measureContext|rateLimitRetry|reportAIError|setup(LmStudio|Ollama|VectorSearch|Wizard)|unloadLocalModels|largerModelOffer|forgetTuning|showTuningStats|tuning\w*|remoteLocalAi|selectOllamaExecutable|suiteAi\w*|runRequestHandler|vectorSearch|diagnoseWeb)|views\/progress)\.ts$/,
    100,
  ],
  [
    "AIに相談",
    /^(core\/(chat(?!ter|ModelNotes)\w*|productQuestion|workChatMaterials|readerAdviceChat)|features\/(workChatPanel|applyChatEdit|chatSettingsSync|findingConsult)|views\/workChatPanelHtml)\.ts$/,
    15,
  ],
];
