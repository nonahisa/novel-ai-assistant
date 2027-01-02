import { hasUnsavedEdits } from "../core/documentDirty";
import { fileHolds, saveDocument } from "../core/documentSave";
import { createDocStateReporter, createFlagReporter } from "../core/docStateReporter";
import { createSyncAfterSave } from "../core/manuscriptSync";
import * as vscode from "vscode";
import {
  describeCurrentFont,
  listChoices,
} from "../core/manuscriptFonts";
import { markFontFor, rlineBarFontFor, tightenDashesFor } from "../core/markFont";
import { cancelItem, isCancelItem } from "../views/dialogs";
import * as paths from "../core/paths";
import { fromUri } from "../core/paths";
import { isEditorMode } from "../core/actorContext";
import { manuscriptAiReachMessage } from "../core/aiReachability";
import { editorLockOf } from "../core/fileLockStore";
import { reviewLockDetailFor, watchReviewLock } from "./manuscriptReviewLock";
import { refreshEditorLocksOnOpen } from "./editorLockRefresh";
import { scanWork } from "../core/scanner";
import { unreadableFolderStop } from "../core/unreadableFolders";
import { pathExists } from "../core/fileSystem";
import { nextEpisodeFileNameLike } from "../core/episodeRenumber";
import {
  isBlankEpisode,
  isBlankText,
  planLatestEpisode,
  findLatestEpisode,
} from "../core/latestEpisode";
import { buildManuscriptEditorHtml } from "../views/manuscriptEditorHtml";
import {
  answerScriptSurface,
  isScriptSurfaceMessage,
  type ScriptSurfaceIncoming,
} from "./scriptSurfaceHost";
import {
  answerNoteFormat,
  isNoteSurfaceMessage,
  type NoteFormatIncoming,
  type NoteTitleIncoming,
} from "./noteSurfaceHost";
import {
  answerNoteImage,
  isNoteImageMessage,
  noteImageWritableIn,
  NoteImagesLeft,
  tellCoverLeft,
  tellNoteImagesLeft,
  type NoteImageIncoming,
} from "./noteImageHost";
import {
  confirmNoteCoverOverwrite,
  isNoteCoverMessage,
  noteCoverMemo,
  noteCoverStartOf,
  noteCoverViewUri,
  rememberNoteCoverChoice,
  watchNoteCover,
  saveNoteCover,
  type NoteCoverAiOutcome,
  type NoteCoverIncoming,
  type NoteCoverMemento,
} from "./noteCoverHost";
import { noteCoverTitle } from "../core/noteCover";
import { noteTitleSlotOf } from "../core/noteTitle";
import { NOTE_CARD_FETCH_SETTING } from "./noteCardFetch";
import { NoteCardHost } from "./noteCardHost";
import { parseNoteBlocks } from "../core/noteMarkdown";
import {
  NOTE_KEY_PRIORITY_KEY,
  NOTE_KEY_PRIORITY_SETTING,
  readNoteKeyPriority,
  type NoteKeyPriority,
} from "../core/noteKeys";
import { resolveNoteImagePath } from "../core/noteSurface";
import { newEpisodeNameFor, offersNoteFace } from "../core/noteWork";
import { noteWorkOrUnset } from "../core/noteWorkStore";
import type { ManuscriptFace } from "../core/manuscriptFace";
import { rememberedFaceOrUnset } from "../core/manuscriptFaceStore";
import { announceManuscriptFace, chooseManuscriptFace, onRememberedFace } from "./manuscriptFaceChoice";
import { decidedOpeningViewType, openingViewTypeOf } from "./openingFace";
import { faceArrived, type FaceArrival } from "./reopenedFace";
import type { NotePreviewSurface } from "../core/notePreview";
import { canRunProcesses, hostPlatform } from "../core/runtime";
import {
  COMPOSITION_LINE_KEY,
  COMPOSITION_LINE_SETTING,
  readCompositionLine,
  type CompositionLine,
} from "../core/compositionLine";
import {
  isManuscriptEditorViewType,
  MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE,
  MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE,
  MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE,
  MANUSCRIPT_EDITOR_VIEW_TYPE,
  faceOfViewType,
  rememberedDirection,
  viewTypeForDirection,
  revealViewTypeFor,
  viewTypeForFile,
} from "../core/manuscriptViewTypes";
import {
  existingManuscriptTab,
  logForFile,
  manuscriptLedgerKey,
  markOwnOpening,
  manuscriptTabColumns,
  setManuscriptLogWorkOf,
  openManuscriptFile,
  bringManuscriptForward,
} from "./manuscriptTab";
import {
  collectTermSpans,
  notationModeFor,
  renderTermMarks,
} from "../core/manuscriptRender";
import {
  followKindAppearance,
  holdFaceDirection,
  pickFaceDirection,
  resolveInitialAppearance,
  restoresOwnDirection,
  settleCarriedAppearance,
  settleFaceDirections,
  takeCarriedAppearance,
} from "../core/manuscriptAppearance";
import type {
  DirectionFace,
  ManuscriptAppearance,
  SavedAppearance,
} from "../core/manuscriptAppearance";
import { isNoteStyleTarget } from "../core/noteStyle";
import { renderNotePreview } from "../core/notePreview";
import { readWorkFormat } from "../core/workFormatStore";
import { readWorkKind } from "../core/workKindStore";
import { cachedMemoMarkersForPath, readMemoMarkers } from "../core/memoMarkerStore";
import { workKindDef, type WorkKindKey } from "../core/workKind";
import { measureKindText } from "../core/kindMeasure";
import type { KindAppearance, KindAppearanceStore } from "../core/kindAppearance";
import { TERM_COLORS } from "../core/termColors";
import {
  computeDocumentEdit,
  fromLfOffset,
  toLf,
  toLfOffset,
} from "../core/eolSpace";
import {
  applySentEdit,
  combineSentEdits,
  createEditQueue,
  type ApplyOutcome,
  type EditAck,
  type SentEdit,
} from "../core/editQueue";
import { createPageSeq, type PageSeq } from "../core/pageSeq";
import { RenameLateEdits } from "../core/renameLateEdits";
import { noteManuscriptMoved, whereToOpen } from "./movedManuscripts";
import { stopOldNameWatch } from "./oldNameWatch";
import { ManuscriptFindingLines } from "./manuscriptFindingLines";
import {
  createScreenEditLedger,
  rebaseScreenEdit,
  screenTextHash,
  textFingerprint,
  type ScreenEditLedger,
} from "../core/screenEditRebase";
import { applyWithRebase } from "../core/screenEditRetry";
import {
  SAVE_APPLY_WAIT_MS,
  createAppliedTracker,
  describeSaveResult,
  editTakenByDocument,
  runSaveRequest,
  type AppliedTracker,
} from "../core/manuscriptSave";
import { createBurstGate } from "../core/burstGate";
import { shouldRememberCaret } from "../core/frontText";
import { KeyedLedger } from "../core/keyedLedger";
import {
  currentCountMode,
  excludeRubyFromCount,
  pickCount,
} from "../core/countSettings";
import { countEpisodeChars } from "../core/episodeCharCount";
import {
  collectedEpisodeStarts,
  planCollectedStep,
} from "../core/collectedFile";
import {
  findRubyAt,
  rubyEditReplacement,
  rubyNotationFor,
  validateEmphasis,
  findEmphasisSpans,
  validateRuby,
} from "../core/ruby";
import { postingCopySource } from "../core/episodeCopy";
// 合本の見出しの作り方は1か所に置く（写しを作らない）
import { collectedEpisodeLabel } from "./pickCollectedEpisode";
// 貼り付け先ごとの分岐は、入口ではなく変換の側に置く（設計書6.84）
import { convertForPosting } from "../core/postingConvert";
import { keptParensFor } from "./parenRubyNotice";
import { showPostingCopyNotice } from "./postingCopyNotice";
// 開く列の決め方は素のエディタと1本にする（`editorColumn.ts`）
import { columnForLocation } from "./editorColumn";
import {
  DEFAULT_MEMO_MARKERS,
  memoInsertOf,
  memoColorVars,
  memoLineRemoval,
  memoLineRestorePoint,
  type MemoMarkers,
  type RemovedMemoLine,
} from "../core/sceneMemo";
import {
  READ_ALOUD_MEMO_TEXT,
  buildReadingPlan,
  readingRangesOf,
  type ReadingSentence,
  isReadingMemoLine,
} from "../core/readAloud";
import type { ReadingSpan } from "../core/readingDictionary";
import type { VoicePlanUnit } from "../core/voiceCast";
import {
  bytesToBase64,
  isVoiceEngineId,
  voiceEngineDownPrompt,
  voiceEngineSlowPrompt,
  type RunningOtherEngine,
  type VoiceEngineId,
} from "../core/voiceEngine";
import { isReadAloudEngineChoice, type ReadAloudEngineChoice } from "./voiceEngineSettings";
import { IME_TEXT_MAX, mergeReadingSpans } from "../core/imeReading";
import { IME_WORD_BEFORE_MAX } from "../core/imeWordReading";
import { pickPostingTarget } from "./ruby";
import { registeredPostingSites } from "./postingCopyRegistered";
import { copyEmphasisFor } from "../core/postingCopyTargets";
import { askText } from "../views/dialogs";
import { logLine, useLogFile, workLog } from "../core/logger";
import { readTextFile } from "../core/textFile";
import type { TermHighlighter } from "../views/termHighlight";
import { characterNamesIn, type TermKind } from "../core/termIndex";
import type { EpisodeFile, WorkEntry, WorkStats } from "../models/types";
import {
  describeMarkdownSuggestion,
  shouldSuggestMarkdown,
} from "../core/markdownConversion";
import { auditEol, describeEolMismatch } from "../core/eolAudit";
import { countSiteNotation } from "../core/ruby";
import { notifyDone, suggestAction } from "../views/notify";
import { reclaimPickerFocus, showQuickPickKeepingFocus } from "../views/pickerFocus";
import { PRESS_FOCUS_BACK_MS } from "../views/pressFocusScript";
import { noteAuthorFocus } from "../views/stolenFocus";
import {
  buildManuscriptEditorsCard,
  manuscriptLocation,
  parseManuscriptStatusMessage,
  type ManuscriptEditorsCard,
  type ManuscriptStatusReport,
  type ManuscriptTabSnapshot,
} from "../core/manuscriptEditorStatus";
import {
  MANUSCRIPT_RESOLVE_GRACE_MS,
  confirmDisconnectedTabs,
  sameManuscriptFaceNote,
  unresolvedActiveTabs,
  type ManuscriptTabLook,
} from "../core/manuscriptDisconnect";
import {
  MANUSCRIPT_RELOAD_JUMP_STATE_KEY,
  makeManuscriptReloadJump,
  takeManuscriptReloadJump,
  type ManuscriptReloadJump,
} from "../core/manuscriptReloadJump";
import {
  MANUSCRIPT_READONLY_RESCUE_STATE_KEY,
  dropReadonlyRescue,
  makeReadonlyRescue,
  putReadonlyRescue,
  settleReadonlyRescue,
  takeReadonlyRescue,
  type ReadonlyRescueStore,
  type ReadonlyRescueWrite,
} from "../core/manuscriptReadonlyRescue";
import { createNonce } from "../core/webviewNonce";

/**
 * 原稿エディタ（設計書6.25）。
 *
 * 作者の指摘（2026-08-23）：VS Code 1.131 で入った Markdown の編集画面
 * （hybrid Markdown editor）では、用語ハイライト・右クリックの設定資料・
 * ルビの表示が**どれも効かない**。あちらは拡張機能から手を出せる作りに
 * なっていないので、**縦書きと投稿サイト対応まで含めて自前で持つ**。
 *
 * ## 原稿は VS Code に保存させる
 *
 * `CustomTextEditorProvider` を使う。**自前で書き込まない。**
 *
 * この拡張機能でいちばん重い決まりは「作者の原稿を壊さない」である。
 * 自分でファイルへ書くと、文字コード・改行・外で編集されたときの扱いを
 * すべて自分で正しくやることになる（`atomicWrite.ts` の上書き禁止も
 * 含めて）。`CustomTextEditorProvider` は**普通のテキストエディタと同じ
 * 文書（`TextDocument`）の上で動く**ので、
 *
 * - 保存・元に戻す（Ctrl+Z）・変更の印は VS Code のものがそのまま効く
 * - 外部ツールで書き換えられたときの読み直しも VS Code がやる
 * - 文字コードと改行の扱いは、普通に開いたときと1文字も変わらない
 *
 * **書き換えは `WorkspaceEdit` で、変わった1か所だけ**を当てる
 * （`textEdit.ts`）。全文を差し替えると、1文字打つたびに「全文を
 * 書き換えた」1手になり、Ctrl+Z が使い物にならなくなる。
 *
 * ## 既定のエディタにはしない
 *
 * `priority` は `option`。**`.md` を開いたら勝手にこれになる、という
 * ことにはしない。** 作者は普通のエディタも使う。開き方は
 * 「縦書きで開く」か、VS Code の「エディターを再度開く」から選ぶ。
 */

/*
  入口のIDは `core/manuscriptViewTypes.ts` にある。**作品一覧も同じIDを使う**
  （本文は横書きの原稿エディタで開く）ので、views から features を引かずに
  済むよう外へ出した。ここからは、これまでどおりの名前で再輸出する。
*/
export {
  MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE,
  MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE,
  MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE,
  MANUSCRIPT_EDITOR_VIEW_TYPE,
};

/*
  台帳の鍵と、原稿を開く共通の口は `manuscriptTab.ts` にある（2026-10-03。
  作品一覧・統計・第1話の作成など、この大きなファイルを取り込まない所からも
  同じ口を通すため）。鍵はこれまでどおりの名前で再輸出する。
*/
export { manuscriptLedgerKey };

/** その画面が、いま打っている列の前のタブか（並べた列で隣に打っている間は false）。読めなければ前にいるとみなす */
function isInFront(panel: Pick<vscode.WebviewPanel, "active">): boolean {
  try {
    return panel.active !== false;
  } catch {
    return false; // 閉じた画面
  }
}

/**
 * いま開いている原稿エディタ（原稿の場所 → その画面）。
 *
 * **入口ごとの provider ではなく、ここ1つに集める。** 縦書きと横書きで
 * `ManuscriptEditorProvider` の実体は2つあり、片方だけが台帳を持つと
 * 「横書きで開いていた原稿へは飛べない」という取りこぼしが出る。
 *
 * **同じ原稿に面がいくつあっても、全部を載せておく**（作者の報告、2026-10-03。
 * 設計書6.25.11）。縦と横の入口で1枚ずつ、または別の列にもう1枚開くと、
 * VS Code は同じ文書の面をもう1つ作る（`supportsMultipleEditorsPerDocument:
 * false` でも止まらない。1.138.0 で確かめた）。以前は `Map<鍵, 面>` で、
 * **2枚目が1枚目を上書きし、2枚目を閉じると鍵ごと消えた**——1枚目はまだ
 * 開いているのに台帳に無く、飛ぶ道がもう1枚開いていた。
 * 引くときは、前面・見えている面・最後に使った面の順に選ぶ。
 */
const openManuscripts = new KeyedLedger<OpenManuscript>((entry) => {
  try {
    return entry.panel.active ? 2 : entry.panel.visible ? 1 : 0;
  } catch {
    // 閉じかけの面は読めないことがある。いちばん後ろに回す
    return -1;
  }
});

/** 行へ飛んだときのカーソルの置き場（行の頭か、末尾か） */
export type RevealCaret = "head" | "end";

/** 台帳に載せる、開いている原稿エディター1枚ぶん */
interface OpenManuscript extends DirectionFace {
  panel: vscode.WebviewPanel;
  /** いま打鍵がこの画面に入るか（画面が知らせてくる。`bringManuscriptForward`） */
  holdsFocus(): boolean;
  /** 本文へ焦点を当てる（カーソルは動かさない） */
  takeFocus(): void;
  /**
   * その行を示す。
   *
   * **画面が動き出す前に頼まれることがある**（開いた直後に飛んでくる）。
   * まだ `ready` が来ていなければ覚えておき、来たときに出す。
   * 送っても捨てられるだけなので、待つほかにやりようがない。
   *
   * **画面は行を選ばず、カーソルを置いて行をしばらく光らせる**（作者の裁定、
   * 2026-10-03。設計書6.25.11）。`caret` は置き場で、既定は行の頭。
   * メモの行を足した直後だけ "end"（印のあとから打ち始める）。
   */
  revealLine(line: number, caret?: RevealCaret): void;
  /**
   * 字数と今日の量を測り直す（作者の指示、2026-08-29）。
   *
   * **保存のあと、執筆量を記録し終えてから呼ぶ**（`extension.ts`）。
   * 保存の知らせを自分で拾うと、記録より先に読むことがあり、
   * 「今日 +◯字」が1回分ずつ古くなる。
   */
  refreshCounts(): void;
  /**
   * 作品の種類を読み直し、字数と目安を送り直す（2026-09-25）。
   *
   * 種類を変えても、開いている画面は開いたときの種類で目安を測り続け、
   * エッセイに変えた直後に「読了 約N分」が出なかった。**組み方（縦横・
   * 台本の組み分け）は変えない**——組み直すには画面を開き直す必要があり、
   * 種類を変えたときの知らせもそう案内している。
   */
  refreshKind(): Promise<void>;
  /**
   * 作品のメモの印を読み直し、本文と字数を送り直す（設計書6.40.8）。
   * 印を切り替えたら、開いている画面の付箋の色と字数がその場で変わる
   */
  refreshMemoMarkers(): Promise<void>;
  /**
   * 用語の位置と持ち主（色・吹き出し・右クリックの当たり）を送り直す
   * （設計書6.5.8。2026-10-11）。
   *
   * 設定資料パネルで別名を別の人物に分けても、開いたままの画面は前に送った
   * 持ち主を持ち続け、「設定資料を見る」が古い人物の資料を出していた。
   * 本文を送る便（`send`）が用語も一緒に組むので、その便をもう一度出す。
   */
  resendTerms(): void;
  /** 校正の波線だけを送り直す（入り切りしたとき。設計書6.25.15） */
  resendFindingLines(): void;
  /**
   * 読み上げの列を出す（設計書6.42）。
   *
   * **`revealLine` と同じで、`ready` を待ってから送る。** 開いた直後の
   * 画面へ送っても、まだスクリプトが走っていないので捨てられる。
   * 詳細メニューの「原稿を読み上げる」は開くのと同時に頼むので、
   * ここを待たないと**開いたのに列が出ない**。
   */
  showReading(): void;
  /**
   * この画面が持っている文書（設計書6.40.4）。
   *
   * シーンメモの「済みにする」が、**打ちかけのまま開いている原稿**を
   * 書き換えるために要る。ディスクを直に書くと、開いている面の
   * （まだ保存していない）本文が勝った瞬間に消える。
   */
  document: vscode.TextDocument;
  /**
   * この画面がいま使っている見た目（設計書6.25.5）。
   *
   * 前後の話へ移るときに、そのまま次の画面へ持って行く。**画面が
   * 知らせてくるまでは `undefined`**（開いた直後の一瞬だけ）。
   */
  appearance(): ManuscriptAppearance | undefined;
  /**
   * 前の話から持って来た見た目を、**この画面へ直に当てる**（設計書6.25.5）。
   *
   * 開くときの見た目は `pendingAppearance` に置き、画面側が立ち上がりに
   * 1回だけ取り出す。**既に生きている画面は取りに来ない**——`openWith` は
   * そのタブを前に出すだけだからである。タブが開いているかどうかで
   * 引き継ぎが効いたり効かなかったりすると、作者には壊れて見える
   * （2026-09-12、9巡目に実機で確認）。
   */
  applyAppearance(next: ManuscriptAppearance): void;
  /**
   * 未送信の状態（窓の札に載せる。作者の裁定、2026-10-01）。
   * 画面からの知らせと、こちらで記録する時刻を持つ。**本文は持たない。**
   */
  status: ManuscriptEditorStatusState;
  /**
   * この画面から届いた便を、文書へ当て終わるまで待つ（設計書5.5.19）。
   *
   * 「すべて同期」が記録の前に保存するとき、**画面にだけある字を残したまま
   * 保存しない**ために使う。［保存］と同じ見張り（`AppliedTracker`）で待つ。
   */
  settle(timeoutMs: number): Promise<ManuscriptSettle>;
  /** 名前を変える間の受け口（設計書6.69「記事の題をファイル名へ」。manuscriptRenameFaces が使う） */
  rename: {
    /** 画面から最後に字が届いた時刻 */
    lastEditAt: number;
    /** 画面の Ctrl+S・［保存］の頼みが届いた時刻（保存が済む前） */
    lastSaveAskedAt: number;
    /** 打つのを止めてもらう。止められなければ undefined（変換中・返事が無い） */
    hold(): Promise<{ anchor: unknown } | undefined>;
    /** 止めるのをやめる（名前を変えなかったとき） */
    release(): void;
    /** これから届く字を待たせる。もう届いている字が当たっていなければ false */
    block(): Promise<boolean>;
    /** 待たせた字の行き先を決める（新しい場所か、変えなかったなら undefined） */
    settleMove(to: string | undefined): void;
  };
}

/** 画面の便を待った結果（`settleOpenManuscripts`） */
export type ManuscriptSettle = "applied" | "rejected" | "timeout" | "unsent";

/** 原稿エディター1つぶんの、窓の札に載せる状態（設計書6.25.9・6.87.17） */
interface ManuscriptEditorStatusState {
  /** 画面から最後に届いた状態（`unsentStatus`）。まだなら undefined */
  report?: ManuscriptStatusReport;
  reportedAt?: Date;
  /** こちらが最後に「入った」（editApplied の ok）と返した時刻 */
  lastAppliedAt?: Date;
  /** この画面から何か届いた最後の時刻 */
  lastHeardAt?: Date;
}

/*
  ── 窓の札へ原稿エディターの状態を載せる（作者の裁定、2026-10-01） ──

  2026-10-01 ノートPCで、拡張機能ホストが起動し直したあと打った約100字が
  原稿に届かず、作者が気づくまで外から分からなかった。画面の知らせは
  作者の目にしか届かないので、MCP の windows.list の札に載せる。

  **札を書き直すきっかけは「変わったとき」だけ**（画面からの状態・開け閉め・
  タブの出入り）。「最後に届いた時刻」と「最後に入った時刻」は打鍵のたびに
  進むが、それでは知らせない——札の門（`windowCardChangeKey`）も時刻を除いて
  比べるので、何か別の理由で書くときと5分ごとの打ち直しに一緒に載る。
*/

/** 原稿エディターのどれかから最後に何か届いた時刻（閉じた画面のぶんも残す） */
let lastHeardFromAnyManuscript: Date | undefined;
const statusListeners = new Set<() => void>();

function fireManuscriptStatusChanged(): void {
  for (const listener of [...statusListeners]) {
    try {
      listener();
    } catch {
      // 札を書く側の失敗で、原稿エディターを止めない
    }
  }
}

/**
 * 原稿エディターの状態が変わったとき（窓の札を書き直す合図）。
 * `vscode.Event<void>` と同じ形で渡せる。
 */
export function onDidChangeManuscriptStatus(listener: () => void): vscode.Disposable {
  statusListeners.add(listener);
  return { dispose: () => void statusListeners.delete(listener) };
}

/**
 * タブの出入りを見張る（受け持っていない原稿エディターを札に書くため）。
 *
 * **拡張機能ホストが起動し直すと、生きている画面に `resolveCustomTextEditor` が
 * 呼ばれ直さない**ので、新しいホストはタブの一覧からしか、その画面があることを
 * 知れない。タブの切り替えでも知らせは来るが、札の門が中身の変わらない書き込みを
 * 止める。
 */
export function watchManuscriptTabs(): vscode.Disposable {
  try {
    return vscode.window.tabGroups.onDidChangeTabs(() =>
      fireManuscriptStatusChanged()
    );
  } catch {
    // タブを読めない環境（古いVS Code・試験の代役）では見張らない
    return { dispose: () => undefined };
  }
}

/**
 * この拡張機能ホストで、つながりに来た（`resolveCustomTextEditor` が呼ばれた）
 * 原稿の鍵（`manuscriptLedgerKey`）。縦書き・横書きの入口で共有する。
 *
 * **台帳（`openManuscripts`）とは別に持つ。** 台帳へ載せるのは作品の種類を
 * 引くなどの await のあとなので、つながりに来てから数秒載らないことがある。
 * 台帳で判定すると、つながっている画面を「切れた」と見てしまう。こちらは
 * `resolveCustomTextEditor` の先頭（最初の await より前）で記録する。
 * 閉じても消さない——閉じたタブは一覧から消えるので判定に出てこない。
 */
const resolvedManuscriptKeys = new Set<string>();

/** 切れた原稿エディターの知らせの、既定のボタン */
export const RELOAD_WINDOW_ITEM = "ウィンドウを再読み込み";
/**
 * 切れた画面へ飛ぶときの、閉じて開き直すボタン（設計書6.25.11）。
 * 1回目はコピーを頼むだけで閉じない（`askDisconnectedReveal`）
 */
export const CLOSE_AND_REOPEN_ITEM = "閉じて開き直す";
/** コピーを頼んだあとの、閉じて開き直すボタン */
export const COPIED_CLOSE_AND_REOPEN_ITEM = "コピーしたので、閉じて開き直す";

/**
 * つながりの切れた原稿エディターを見張り、見つけたら知らせる
 * （作者の裁定、2026-10-02「起動し直したら、開いていた原稿エディターを
 * 開き直す」。設計書6.25.9）。判定の決まりは `core/manuscriptDisconnect.ts`。
 *
 * **起動した直後と、タブが変わるたびに見る。** 背景に回っていた切れた画面は、
 * 作者が前に出したときに初めて見られる（背景のタブは、ふつうに開いた
 * ウィンドウでもまだつながっていないので、見分けられない）。
 *
 * **勧めるのはウィンドウの再読み込み。** 再読み込みなら画面の控え（`setState` の
 * `rescue`）が残り、開き直したときに［戻す］で打った字を取り戻せる。タブを
 * 閉じて開き直すと控えが消えるので、その道は勧めない。
 */
export function watchDisconnectedManuscripts(
  /**
   * 作品の引き方。**記録の書き先を向けるのに使う**——起動し直した直後は書き先が
   * まだどこへも向いておらず、2026-10-03 の実機ではこの知らせの行が出力パネルに
   * しか残らなかった。引けなければ保管庫のログへ書く
   */
  workOf?: (filePath: string) => WorkEntry | undefined
): vscode.Disposable {
  const warned = new Set<string>();
  let pending: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const look = (): Array<ManuscriptTabLook & { uri: vscode.Uri }> =>
    manuscriptEditorTabs().map((tab) => ({
      key: manuscriptLedgerKey(tab.uri),
      active: tab.visible,
      uri: tab.uri,
    }));

  const check = (): void => {
    // 見張りの猶予が走っている間は重ねない（タブの知らせは保存のたびにも来る）。
    // 猶予が切れたときに、あとから前に出たタブを見直す
    if (disposed || pending) return;
    const earlier = unresolvedActiveTabs(look(), resolvedManuscriptKeys).filter(
      (key) => !warned.has(key)
    );
    if (earlier.length === 0) return;
    pending = setTimeout(() => {
      pending = undefined;
      if (disposed) return;
      const tabs = look();
      const lost = confirmDisconnectedTabs({
        earlier,
        tabs,
        resolved: resolvedManuscriptKeys,
        warned,
      });
      if (lost.length > 0) {
        for (const key of lost) warned.add(key);
        const names = lost.map((key) => {
          const found = tabs.find((tab) => tab.key === key);
          return found ? paths.basename(fromUri(found.uri)) : key;
        });
        // 記録は最初の画面の作品の書き先へ（作品が引けなければ保管庫へ倒れる）。
        // 共有の書き先は動かさない——ほかの命令の行が紛れるため
        const first = tabs.find((tab) => tab.key === lost[0]);
        void warnDisconnected(
          names,
          first ? workOf?.(fromUri(first.uri))?.folderPath : undefined
        );
      }
      // 猶予の間に別のタブが前に出ていたら、そちらを見直す
      check();
    }, MANUSCRIPT_RESOLVE_GRACE_MS);
  };

  check();
  let subscription: vscode.Disposable | undefined;
  try {
    subscription = vscode.window.tabGroups.onDidChangeTabs(() => check());
  } catch {
    // タブを読めない環境（古いVS Code・試験の代役）では見張らない
  }
  return {
    dispose: () => {
      disposed = true;
      if (pending) clearTimeout(pending);
      pending = undefined;
      subscription?.dispose();
    },
  };
}

async function warnDisconnected(
  names: readonly string[],
  workFolder?: string
): Promise<void> {
  const text = `原稿エディター：つながりの切れた画面を見つけた（${names.length}件。拡張機能ホストの起動し直しの見込み）`;
  if (workFolder) workLog(workFolder).line(text);
  else logLine(text);
  /*
    **モーダルにして、再読み込みを既定のボタンにする。** 本文の下の赤字は
    4秒で出るが、作者はそのまま打ち続け、タブを閉じて控えを失うことがある。
    右下の知らせは見落とされやすいので、手を止めてもらう。
  */
  const choice = await vscode.window.showWarningMessage(
    "拡張機能が更新・再起動されたため、開いていた原稿エディターとの接続が切れました。",
    {
      modal: true,
      detail:
        `対象：${names.join("、")}\n\n` +
        "このままでは、入力した文字が原稿に入りません。ウィンドウを再読み込みすると、再接続できます。" +
        "届いていなかった文字は、開き直したときに［戻す］で取り戻せます。\n\n" +
        "タブは閉じないでください（閉じると、届いていなかった文字の一時保存が消えます）。",
    },
    RELOAD_WINDOW_ITEM
  );
  if (choice === RELOAD_WINDOW_ITEM) {
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
  }
}

/** 原稿エディターのタブ（縦書き・横書きの入口のもの）。前に出ているかも添える */
function manuscriptEditorTabs(): Array<{ uri: vscode.Uri; visible: boolean }> {
  try {
    const found: Array<{ uri: vscode.Uri; visible: boolean }> = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const input: unknown = tab.input;
        if (
          input instanceof vscode.TabInputCustom &&
          isManuscriptEditorViewType(input.viewType)
        ) {
          found.push({ uri: input.uri, visible: tab.isActive });
        }
      }
    }
    return found;
  } catch {
    return [];
  }
}

/**
 * 窓の札に載せる、原稿エディターの状態（`core/manuscriptEditorStatus.ts`）。
 *
 * - **受け持っている画面**：台帳（`openManuscripts`）にあるもの
 * - **受け持っていない画面**：原稿エディターのタブはあるのに台帳に無いもの。
 *   拡張機能ホストが起動し直したあとの画面か、再読み込みのあとまだ作られて
 *   いない背景のタブ。どちらか見分ける手だてが無いので「状態は不明」と書く
 *
 * @param workOf 作品の引き方（文書の場所を作品からの相対にする）
 */
export function collectManuscriptEditorsCard(
  workOf: (filePath: string) => WorkEntry | undefined
): ManuscriptEditorsCard {
  const where = (uri: vscode.Uri): { work: string | null; location: string } => {
    const filePath = fromUri(uri);
    return manuscriptLocation(filePath, uri.toString(), workOf(filePath));
  };
  const editors = [...openManuscripts.values()].map((entry) => ({
    ...where(entry.document.uri),
    report: entry.status.report,
    reportedAt: entry.status.reportedAt,
    lastAppliedAt: entry.status.lastAppliedAt,
    lastHeardAt: entry.status.lastHeardAt,
  }));
  const tabs: ManuscriptTabSnapshot[] = manuscriptEditorTabs().map((tab) => ({
    key: manuscriptLedgerKey(tab.uri),
    ...where(tab.uri),
    visible: tab.visible,
  }));
  return buildManuscriptEditorsCard({
    editors,
    tabs,
    ownedKeys: openManuscripts.keys(),
    lastHeardAt: lastHeardFromAnyManuscript,
  });
}

/**
 * 次に開く原稿へ持って行く見た目（設計書6.25.5）。
 *
 * 「← 前の話」「次の話 →」で移るときに、**次に開くファイルの場所を
 * キーにして**置く。開いた画面が `ready` のときに1回だけ取り出す。
 *
 * **`openManuscripts` と同じで、provider ごとではなくここ1つに集める。**
 * 縦書きと横書きで `ManuscriptEditorProvider` の実体は2つあり、片方だけが
 * 持つと入口をまたいだときに取りこぼす。
 */
const pendingAppearance = new Map<string, ManuscriptAppearance>();
/** 「縦書きで開く」で開いている途中の原稿。開いた画面が1回だけ取り出す（種類の覚えより強くするため） */
const chosenVertical = new Set<string>();

/**
 * 原稿に入らなかった字の控え（設計書6.25.9）。画面が作り、画面が使う。
 *
 * `baseLength`・`baseHash` は**その本文の元になった文書**（画面に最後に
 * 届いた本文）の字数と指紋。戻すときに今の文書と比べ、控えたあとで原稿が
 * 外で変わっていたら確かめる。指紋の計算は画面側にあり、こちらは運ぶだけ。
 */
export interface ManuscriptRescue {
  docKey: string;
  text: string;
  at: number;
  baseLength: number;
  baseHash: string;
  /** 重なって原稿に入らなかった字の控え（帯の控え）か */
  conflict?: true;
}

/**
 * 画面から届いた控えの形を確かめる。**別の文書の控えは受け取らない**
 * （`docKey` が開いている文書と違えば捨てる）。
 */
export function parseManuscriptRescue(
  value: unknown,
  docKey: string
): ManuscriptRescue | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (
    record.docKey !== docKey ||
    typeof record.text !== "string" ||
    typeof record.at !== "number" ||
    typeof record.baseLength !== "number" ||
    typeof record.baseHash !== "string"
  ) {
    return undefined;
  }
  return {
    docKey,
    text: record.text,
    at: record.at,
    baseLength: record.baseLength,
    baseHash: record.baseHash,
    // 重なって入らなかった字の控えか（画面は［戻す］で必ず確かめを挟む）
    ...(record.conflict === true ? { conflict: true } : {}),
  };
}

/** 一度に預かる控えの数の上限（画面から届く値を信用しない） */
const MAX_CARRIED_RESCUES = 20;

/**
 * ［開き直す］で画面から届いた控えをまとめて確かめる（設計書6.25.9）。
 *
 * 控えの置き場は2つ（帯の控え `bands`・未送信の字の控え `rescue`。作者の裁定
 * 2026-10-04）。**両方を預かる**——片方だけ運ぶと、タブを閉じて開き直したときに
 * もう片方が消える。並びは帯→未送信（画面が開いたときに見せる順と同じ）。
 * 形の悪いもの・別の文書のものは捨てる。
 */
export function parseManuscriptRescues(
  bands: unknown,
  rescue: unknown,
  docKey: string
): ManuscriptRescue[] {
  const raw = [...(Array.isArray(bands) ? bands : []), rescue];
  const parsed: ManuscriptRescue[] = [];
  for (const value of raw) {
    const one = parseManuscriptRescue(value, docKey);
    if (one) parsed.push(one);
    if (parsed.length >= MAX_CARRIED_RESCUES) break;
  }
  return parsed;
}

/**
 * ［開き直す］で新しい画面へ持って行く控え（設計書6.25.9）。
 *
 * **文書の場所をキーに置き、開いた画面が `ready` のときに1回だけ取り出す**
 * （`pendingAppearance` と同じ形）。拡張機能の中のメモリにしか置かない——
 * 拡張機能ホストが起き直す場合は、画面の状態（`setState`）のほうが残る。
 */
const pendingRescue = new Map<string, ManuscriptRescue[]>();

/**
 * 原稿エディタで最後にカーソルがあった場所（設計書6.40.4）。
 *
 * シーンメモの「次へ」「戻る」が、どこを起点にするかを決めるために持つ。
 * **原稿エディタは `TextEditor` を持たない**ので、VS Code の
 * `activeTextEditor` からは取れない。
 *
 * **開いている面が閉じても消さない。** 閉じた直後に「次へ」を押したときに、
 * 作品の先頭へ飛ばされるより、さっきまで居た場所の次へ進むほうが自然である。
 */
let lastCaret: { filePath: string; line: number } | undefined;

export function lastManuscriptCaret():
  | { filePath: string; line: number }
  | undefined {
  return lastCaret;
}

/**
 * 最後に前へ出ていた原稿エディターの面（設計書6.25.11。2026-10-04）。
 *
 * **開いていない話へ飛ぶときの向きを決めるのに使う。** 「いま前に出ている
 * タブ」（`activeManuscriptViewType`）だけを見ていると、提案パネルや
 * 校正・メモパネル（右の列）の行を押したときは前にあるのがパネルなので
 * 向きが分からず、縦書きで書いている人の次の話が横書きで開いた
 * （画面の自動テスト `findingJumpVertical.test.ts` で見つかった）。
 *
 * 向き（viewType）ではなく**面そのもの**を持つのは、その面が閉じたあとに
 * 古い向きを引き継がないため（閉じた面の向きは、もう「書いている向き」ではない）。
 */
let lastFrontPanel: vscode.WebviewPanel | undefined;

/**
 * 開いていない話を、どちらの入口（縦・横）で開くか——**作者がいま書いている向き**。
 *
 * 見る面は、前に出ている原稿エディター、無ければ最後に前へ出ていた原稿エディター
 * （その面が閉じていれば無し）。
 *
 * **入口（viewType）ではなく、画面の見た目の向きで決める。** 横書きの入口で開いた
 * 面も、画面の［縦書きにする］や「縦書きで開く」（既にタブがあれば画面の中で
 * 切り替える。6.25.11）で縦書きになる。入口だけを見ると、縦書きで書いている
 * 人の次の話が横書きで開く。見た目をまだ知らせていない面（開いた直後）だけ、
 * 入口で代える。
 *
 * @returns 見る面が無ければ undefined（呼んだ側が作品のタイプで決める）
 */
function writingManuscriptViewType(): string | undefined {
  const fromTab = activeManuscriptViewType();
  const all = openManuscripts.values();
  const reference =
    all.find((open) => {
      try {
        return open.panel.active;
      } catch {
        return false;
      }
    }) ??
    (lastFrontPanel
      ? all.find((open) => open.panel === lastFrontPanel)
      : undefined);
  const vertical = reference?.appearance()?.vertical;
  if (typeof vertical === "boolean") {
    return vertical
      ? MANUSCRIPT_EDITOR_VIEW_TYPE
      : MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE;
  }
  return fromTab ?? reference?.panel.viewType;
}

/*
  ── Rittoku IME へ「いまの作品」と向きを知らせる口（設計書6.13.7） ──

  前に出ている原稿エディター（無ければ最後に前へ出ていた面）の原稿と向き。
  IME へ知らせる側（features/imeCurrentWork.ts）が、面が前に来たとき・向きを
  替えたときに読み直す。ここは知らせるきっかけを鳴らすだけで、何を書くかは決めない。
*/
const frontListeners = new Set<() => void>();

function fireFrontManuscriptChanged(): void {
  for (const listener of [...frontListeners]) {
    try {
      listener();
    } catch {
      // 知らせる側の失敗で、原稿エディターを止めない
    }
  }
}

/** 原稿エディターの面が前に来た・前の面の向きが替わったとき */
export function onDidChangeFrontManuscript(listener: () => void): vscode.Disposable {
  frontListeners.add(listener);
  return { dispose: () => void frontListeners.delete(listener) };
}

/**
 * 前に出ている原稿エディターの原稿と向き。前に無ければ、最後に前へ出ていた面
 * （閉じていれば無し）。`active` はいま前に出ているか。
 *
 * 向きは画面の見た目（［縦書きにする］で替わる）。まだ見た目を知らせていない面
 * （開いた直後）だけ入口で代える——`writingManuscriptViewType` と同じ考え方。
 */
export function frontManuscript():
  | { filePath: string; vertical: boolean; active: boolean }
  | undefined {
  const all = openManuscripts.values();
  const isActive = (open: OpenManuscript): boolean => {
    try {
      return open.panel.active;
    } catch {
      return false;
    }
  };
  const activeOne = all.find(isActive);
  const reference =
    activeOne ??
    (lastFrontPanel ? all.find((open) => open.panel === lastFrontPanel) : undefined);
  if (!reference) return undefined;
  const vertical = reference.appearance()?.vertical;
  return {
    filePath: fromUri(reference.document.uri),
    vertical:
      typeof vertical === "boolean"
        ? vertical
        : // 脚本の入口も縦書きの入口と同じく設定に従う（既定は縦）。note の入口は横だけ
          reference.panel.viewType !== MANUSCRIPT_EDITOR_HORIZONTAL_VIEW_TYPE &&
          reference.panel.viewType !== MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE,
    active: activeOne !== undefined,
  };
}

/**
 * その原稿を開いている画面の、字数と今日の量を測り直す。
 *
 * 開いていなければ何もしない。呼ぶのは保存を記録し終えたところ1か所だけ。
 */
export function refreshManuscriptCounts(filePath: string): void {
  // 同じ原稿の面が2枚あれば、両方の字数を揃える（片方だけ古い字数にしない）
  for (const open of openManuscripts.all(manuscriptLedgerKey(filePath))) {
    open.refreshCounts();
  }
}

/**
 * 開いている原稿**すべて**の字数を測り直す（2026-09-25）。
 *
 * 保存で目標に届いたときに呼ぶ。内訳の一言（「今日の目標に届きました」）は
 * どの話かを見ない（1日・1月の達成は全作品で共有）ので、同じ日なら
 * どの原稿にも出るのが正しい。保存した原稿だけを測り直していたため、
 * **先に開いてあった別の話の画面には一言が出なかった**（ノートPCの
 * 実機確認：第1話には出て第2話には出なかった）。
 *
 * 達成の無い保存では呼ばない。開いている原稿の数だけ作品の合計を
 * 読みに行くので、保存のたびには重い。
 */
export function refreshAllManuscriptCounts(): void {
  for (const open of openManuscripts.values()) open.refreshCounts();
}

/**
 * 開いている原稿**すべて**へ、用語の位置と持ち主を送り直す（設計書6.5.8。
 * 2026-10-11）。
 *
 * 設定資料パネルの保存のあとに呼ぶ（`extension.ts` の見張り）。**色分けの控え
 * （`highlighter.invalidate()`）を捨ててから呼ぶこと**——送る便は控えから
 * 用語を引くので、先に呼ぶと古い持ち主をもう一度送ってしまう。
 *
 * どの作品の原稿かは見分けない。資料を変えていない作品の原稿は、同じ用語を
 * 送り直すだけで見た目は変わらない。
 */
export function refreshAllManuscriptTerms(): void {
  for (const open of openManuscripts.values()) open.resendTerms();
}

/** 開いている原稿**すべて**へ、校正の波線を送り直す（［表示］の入り切りは、全部の原稿にそろって効く） */
function resendAllFindingLines(): void {
  for (const open of openManuscripts.values()) open.resendFindingLines();
}

/**
 * 開いている原稿**すべて**へ、右クリックの AI の項目の状態を送り直す（設計書6.120）。
 * AI に届くかの見張りが、灰色の顔ぶれが変わったときに呼ぶ。動き出す前の画面には
 * 届かないが、そちらは `ready` のあとに1回送る
 */
export function refreshAllManuscriptAiReach(): void {
  const message = manuscriptAiReachMessage();
  for (const open of openManuscripts.values()) {
    void Promise.resolve(open.panel.webview.postMessage(message)).catch(
      () => undefined
    );
  }
}

/**
 * 開いている原稿エディターのうち、`isTarget` が選んだ原稿の便を当て終わるまで
 * 待ち、**当て終わらなかった面だけ**を返す（設計書5.5.19。作者の裁定 2026-10-04）。
 *
 * 「すべて同期」が記録の前に保存するときに使う。画面は打った字を待たずに
 * 送る（変換中を除く）ので、ふだんは届いた便を当て終えるのを待てば、
 * 画面の字は文書に入っている。**書き込みはここではしない**——保存は
 * 呼び出し側が VS Code の文書の保存（`TextDocument.save()`）で行う。
 *
 * 変換中（確定前）の字は、画面がまだ送っていないので待ちようがない。
 */
export async function settleOpenManuscripts(
  isTarget: (filePath: string) => boolean,
  timeoutMs: number = SAVE_APPLY_WAIT_MS
): Promise<Array<{ filePath: string; result: Exclude<ManuscriptSettle, "applied"> }>> {
  const faces = openManuscripts
    .values()
    .filter((open) => isTarget(fromUri(open.document.uri)));
  const results = await Promise.all(
    faces.map(async (open) => ({
      filePath: fromUri(open.document.uri),
      result: await open.settle(timeoutMs),
    }))
  );
  return results.filter(
    (one): one is { filePath: string; result: Exclude<ManuscriptSettle, "applied"> } =>
      one.result !== "applied"
  );
}

/**
 * 開いている原稿すべてに、作品の種類を読み直させる（2026-09-25）。
 *
 * 種類を変えたあとに呼ぶ。読み直すのは字数の目安だけ（`refreshKind`）。
 * どの作品の原稿かは見分けない——種類は作品ごとに覚えてあり、変えていない
 * 作品の原稿は同じ種類を読み直すだけで、見た目は変わらない。
 */
export async function refreshManuscriptKinds(): Promise<void> {
  await Promise.all(
    [...openManuscripts.values()].map((open) => open.refreshKind())
  );
}

/**
 * 開いている原稿すべてに、作品のメモの印を読み直させる（設計書6.40.8）。
 * 印を切り替えたあとと、作品の設定（config.json）を手で直して保存したあとに呼ぶ
 */
export async function refreshManuscriptMemoMarkers(): Promise<void> {
  await Promise.all(
    [...openManuscripts.values()].map((open) => open.refreshMemoMarkers())
  );
}

/**
 * 名前が変わる原稿の見た目を、**新しい名前のほうへ持って行く**
 * （0.51.5。0.47.9 の積み残し⑦。設計書6.25.5）。
 *
 * `.txt` を `.md` にすると、**ファイルの名前が変わる**。見た目（縦横・
 * 大きさ・組んで書く）は原稿ごとに画面が覚えている値なので、名前が変われば
 * 覚えていた値の宛先も変わり、**開き直したときに設定の既定へ戻る**。
 * 中身は同じ原稿なのに縦書きが横書きになるので、作者から見れば壊れている。
 *
 * **名前を変える前に呼ぶ。** 変えたあとでは、元の名前の画面はもう閉じている。
 * 開いていなければ何もしない（覚えている値が無いので、持って行くものも無い）。
 */
export function carryAppearanceToRenamed(from: string, to: string): void {
  const now = openManuscripts.get(manuscriptLedgerKey(from))?.appearance();
  if (!now) return;
  pendingAppearance.set(manuscriptLedgerKey(to), now);
}

/**
 * 名前が変わって**無くなったほう**の原稿の面を閉じる（設計書6.12.1）。
 *
 * ## 閉じないと何が起きるか
 *
 * 残った面は、もう無いファイルを指している。作者がそこへ戻って打ち、
 * 保存した瞬間に**消えたはずの `.txt` が復活する**（VS Code は無くなった
 * ファイルへも保存できる）。同じ話が `.txt` と `.md` の2つになり、走査は
 * 両方を話として数え、以後どちらが本物か分からなくなる。
 *
 * ## ここ1つに集める理由（0.75.4）
 *
 * **MD化の促し（6.12.6）だけがこの始末をしていた。** 詳細メニューや
 * 右クリックから変換したときは面が開いたまま残り、同じ危なさが残っていた
 * （0.75.3 の記録）。**入口は3つ、始末は1つ**にする。呼ぶのは変換の
 * 唯一の口（`renamePreservingContent`）で、1件でもフォルダーまるごとでも通る。
 *
 * **未保存なら閉じない。** 打ちかけを巻き添えにするほうが重い
 * （変換の前に保存を通しているので、ここへ来るのは保存できなかった場合だけ）。
 *
 * @param to 新しい名前。残った面からの保存に気づくために控える（`movedManuscripts.ts`）
 */
export function closeRenamedManuscript(from: string, to?: string): void {
  if (to !== undefined) noteManuscriptMoved(from, to);
  // 前の改名の見張りは、名前がまた変わったら的外れになる（話数の付け替えはここを通らない。stopOldNameWatch）
  stopOldNameWatch(from);
  // **同じ原稿の面が2枚あれば、両方閉じる**（6.25.11）。1枚でも残すと、
  // そこから保存したときに消えたはずの .txt が復活する
  const faces = openManuscripts.all(manuscriptLedgerKey(from));
  if (faces.length === 0) return;

  const dirty = vscode.workspace.textDocuments.some(
    (document) =>
      manuscriptLedgerKey(document.uri) === manuscriptLedgerKey(from) && hasUnsavedEdits(document)
  );
  if (dirty) {
    logForFile(
      from,
      `原稿エディタ：${from} は未保存のため、面を閉じませんでした（打ちかけを消さない）。`
    );
    return;
  }

  logForFile(from, `原稿エディタ：名前が変わったため ${from} の面を閉じます。`);
  for (const open of faces) open.panel.dispose();
}

/** 画面が打つのを止めた返事を待つ上限（隠れている画面でも、ふつうはすぐ返る） */
const RENAME_HOLD_WAIT_MS = 2000;
/** 届いている字が当たり終わっているかの確かめ。当たっていればその場で返る */
const RENAME_BLOCK_WAIT_MS = 300;
/** VS Code が面を新しい名前へ移し終えるのを待つ上限。長くすると、打っていた面が消えて見える */
const RENAME_TAB_WAIT_MS = 300;
/** 新しい面が立ち上がるまで、見ていた場所を預かる長さ（あとで開いたときに古い場所を当てない） */
const RENAME_PLACE_FRESH_MS = 30_000;

/** 名前が変わる原稿の、前の面で見ていた場所（新しい面の立ち上がりで1回だけ取り出す） */
const pendingPlace = new Map<string, { anchor: unknown; at: number }>();

function pendingPlaceKey(key: string, viewType: string): string {
  return JSON.stringify([key, viewType]);
}

/** 名前を変える原稿の面をまとめて扱う口（設計書6.69「記事の題をファイル名へ」） */
export interface ManuscriptRenameFaces {
  /** 開いている面の数 */
  count: number;
  /** 最後に字が届いてからの長さ。面が無ければ Infinity */
  idleMs(): number;
  /** 最後に画面で保存を押してからの長さ。面が無い・押していなければ Infinity */
  saveIdleMs(): number;
  /** 全部の面に打つのを止めてもらう。1枚でも止められなければ false */
  hold(): Promise<boolean>;
  block(): Promise<boolean>;
  /** 改名を始める直前に呼ぶ。見ていた場所と、面の居場所を控える */
  prepare(to: string, viewType?: string): void;
  /**
   * 名前が変わった。待たせた字を新しい名前へ回し、書いていた所で開き直す。
   * `viewType` を渡すと、前と違う入口で開く（ふつうの原稿の画面 → 原稿（note））
   */
  moved(to: string, viewType?: string): Promise<void>;
  /** 変えなかった。打てるように戻し、待たせた字をいつもどおり当てる */
  release(): void;
}

export function manuscriptRenameFaces(from: string): ManuscriptRenameFaces {
  const faces = openManuscripts.all(manuscriptLedgerKey(from));
  const anchors = new Map<OpenManuscript, unknown>();
  let places: Array<{
    viewType: string;
    column: vscode.ViewColumn | undefined;
    active: boolean;
    visible: boolean;
  }> = [];
  return {
    count: faces.length,
    idleMs: () =>
      Math.min(Infinity, ...faces.map((face) => Date.now() - face.rename.lastEditAt)),
    saveIdleMs: () =>
      Math.min(Infinity, ...faces.map((face) => Date.now() - face.rename.lastSaveAskedAt)),
    hold: async () => {
      const held = await Promise.all(faces.map((face) => face.rename.hold()));
      held.forEach((one, index) => {
        if (one) anchors.set(faces[index], one.anchor);
      });
      return held.every((one) => one !== undefined);
    },
    block: async () =>
      (await Promise.all(faces.map((face) => face.rename.block()))).every(Boolean),
    prepare: (to, nextViewType) => {
      places = [];
      for (const face of faces) {
        try {
          const { viewType, viewColumn, active, visible } = face.panel;
          places.push({ viewType, column: viewColumn, active, visible });
          const anchor = anchors.get(face);
          if (anchor && typeof anchor === "object") {
            pendingPlace.set(pendingPlaceKey(manuscriptLedgerKey(to), nextViewType ?? viewType), {
              // 前に出ていなかった面には焦点を当てない（作者がいま居る所から奪わない）
              anchor: { ...anchor, focus: active },
              at: Date.now(),
            });
          }
        } catch {
          // 止めたあとに作者が閉じた面。開き直さない
        }
      }
    },
    moved: async (to, viewType) => {
      if (lastCaret && paths.isSamePath(lastCaret.filePath, from)) {
        lastCaret = { filePath: to, line: lastCaret.line };
      }
      // VS Code が自分で移した面は前の入口のまま。残すと、開く口がそちらを前に出して終わる
      if (viewType !== undefined) await closeOtherFacesOf(to, viewType);
      for (const face of faces) face.rename.settleMove(to);
      // 書いていた面を先に。あとの面は、もう開いていれば何もしない
      places.sort((a, b) => Number(b.active) - Number(a.active));
      for (const place of places) {
        await reopenRenamedFace(to, viewType === undefined ? place : { ...place, viewType });
      }
    },
    release: () => {
      for (const face of faces) {
        face.rename.settleMove(undefined);
        face.rename.release();
      }
    },
  };
}

/**
 * その原稿の、別の入口のタブを閉じる（VS Code が名前の変わった面を移すのを、少しだけ待ってから）。
 * 未保存なら閉じない——閉じる前の問いが割り込み、打ちかけを捨てる道ができる
 */
async function closeOtherFacesOf(filePath: string, viewType: string): Promise<void> {
  const key = manuscriptLedgerKey(filePath);
  const others = (): vscode.Tab[] =>
    vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        (tab) =>
          tab.input instanceof vscode.TabInputCustom &&
          isManuscriptEditorViewType(tab.input.viewType) &&
          tab.input.viewType !== viewType &&
          manuscriptLedgerKey(tab.input.uri) === key
      );
  await waitFor(() => (others().length > 0 ? true : undefined), RENAME_TAB_WAIT_MS);
  const unsaved = vscode.workspace.textDocuments.some(
    (document) => manuscriptLedgerKey(document.uri) === key && hasUnsavedEdits(document)
  );
  if (unsaved) return;
  /*
    この短い間に打った字が、まだ画面にだけあるかもしれない。打つのを止めてもらい、残っていれば閉じない。
    まだ何も届いていない画面は立ち上がりの途中で、打てていないので待たない
  */
  const faces = openManuscripts
    .all(key)
    .filter((face) => face.panel.viewType !== viewType && face.status.lastHeardAt !== undefined);
  const held = await Promise.all(
    faces.map(async (face) => (await face.rename.hold()) !== undefined && (await face.rename.block()))
  );
  const typed = vscode.workspace.textDocuments.some(
    (document) => manuscriptLedgerKey(document.uri) === key && hasUnsavedEdits(document)
  );
  if (typed || held.includes(false)) {
    for (const face of faces) {
      face.rename.settleMove(undefined);
      face.rename.release();
    }
    return;
  }
  for (const tab of others()) await vscode.window.tabGroups.close(tab);
  // 止める直前に送られた字が後から届いたら、開き直す画面の原稿へ回す
  for (const face of faces) face.rename.settleMove(filePath);
}

/**
 * 名前の変わった原稿を、書いていた面・列で開き直す。
 *
 * VS Code は、開いていた面を自分で新しい名前へ移すことがある（E2E の renameSubtitleAppearance で
 * 見た）。移っていれば開かない。**裏にあったタブは裏のまま**——作者がいま見ている面を替えない。
 */
async function reopenRenamedFace(
  to: string,
  place: { viewType: string; column: vscode.ViewColumn | undefined; active: boolean; visible: boolean }
): Promise<void> {
  const uri = paths.toUri(to);
  const key = manuscriptLedgerKey(uri);
  const moved = await waitFor(
    () =>
      vscode.window.tabGroups.all.some((group) =>
        group.tabs.some(
          (tab) =>
            tab.input instanceof vscode.TabInputCustom &&
            tab.input.viewType === place.viewType &&
            manuscriptLedgerKey(tab.input.uri) === key
        )
      )
        ? true
        : undefined,
    RENAME_TAB_WAIT_MS
  );
  // 同じ原稿を2枚で開いていたときの、裏の1枚は開き直さない（開く口は同じ原稿の2枚目を作らない）
  if (!place.active && (moved || manuscriptTabColumns(key).length > 0)) return;
  // `background` は型の定義に無いが、VS Code の openWith は受け取る（開くだけで前に出さない）
  const options: vscode.TextDocumentShowOptions & { background?: boolean } = {
    ...(place.column === undefined ? {} : { viewColumn: place.column }),
    preserveFocus: !place.active,
    preview: false,
    ...(place.visible ? {} : { background: true }),
  };
  await openManuscriptFile(uri, place.viewType, options);
}

/** 「← 前の話」「次の話 →」を押したときに、次に何をするか */
export type NeighborStep =
  /** その添字の話を開く */
  | { kind: "open"; index: number }
  /** 開かずに、この文言だけを伝える */
  | { kind: "notice"; message: string }
  /** 次の話数を作って開く */
  | { kind: "create" };

/** 前の画面から持って来た見た目。note の面は横書きだけなので、縦書きの話から来ても横で始める */
function carriedInto(
  noteSurface: boolean,
  carried: ManuscriptAppearance | undefined
): ManuscriptAppearance | undefined {
  return noteSurface && carried ? { ...carried, vertical: false } : carried;
}

/**
 * 前後の話をどうするかを決める（設計書6.25.5）。
 *
 * **端に来たときの文言まで、ここが持つ。** 「最初の話です。」と
 * 「最新話です。」は押した結果そのものなので、画面を開かずに確かめられる
 * 形にしておく。ファイルを開く・作るのは呼び出し側の仕事である。
 *
 * @param currentIsBlank いま開いている本文が白紙か。**保存前の中身で見る**
 *   （打ちかけを白紙と数えない）。最終話のときだけ効く
 */
export function planNeighborStep(input: {
  /** いまの話の添字（0始まり） */
  at: number;
  /** 話の総数 */
  count: number;
  direction: "prev" | "next";
  currentIsBlank: boolean;
  /**
   * 最終話の先へ**新しい話を作らない**（Alt+↑／Alt+↓ から来たとき。
   * 作者の裁定、2026-10-02）。キーは手が滑って押しやすく、押しただけで
   * ファイルが1つ増えるのは困る。作るのはボタン（「次の話 →」）だけにする
   */
  noCreate?: boolean;
}): NeighborStep {
  if (input.direction === "prev") {
    if (input.at === 0) return { kind: "notice", message: "最初の話です。" };
    return { kind: "open", index: input.at - 1 };
  }
  if (input.at < input.count - 1) return { kind: "open", index: input.at + 1 };
  // 最終話。白紙なら作らない（「最新話を書く」と同じ考え方。
  // 押すたびに空のファイルが増えるのを避ける）
  if (input.currentIsBlank) return { kind: "notice", message: "最新話です。" };
  if (input.noCreate) return { kind: "notice", message: "最後の話です。" };
  return { kind: "create" };
}

/**
 * カーソル行の**上**に、空の付箋の行を挿す（設計書6.40.3）。
 *
 * **本文の書き換えは `WorkspaceEdit` を通す。** 打ちかけを抱えた文書へ
 * ディスクから書くと、開いている面の内容が勝った瞬間に消える。
 *
 * 中身を先に訊く形にはしない——思いついたことを打つ前に一手挟むことになる。
 *
 * @param line 1始まり。読めない値なら先頭に置く
 * @param options `body` は印のあとに置く中身（省略すると空の付箋）。
 *   `reveal` を false にすると、挿した行へ**飛ばない**——読み上げ中の
 *   「引っかかった」（設計書6.42）は、聞いている最中に画面が動くと困る
 */
/**
 * その原稿の作品のメモの印（設計書6.40.8）。原稿を開いたときに読んだもの
 * （`memoMarkerStore.ts` の覚え。切り替えると書いた側が上書きする）。引けなければ既定
 */
export function memoMarkersOf(document: vscode.TextDocument): MemoMarkers {
  return cachedMemoMarkersForPath(fromUri(document.uri)) ?? DEFAULT_MEMO_MARKERS;
}

export async function insertMemoLineAbove(
  document: vscode.TextDocument,
  line: number,
  options: { body?: string; reveal?: boolean } = {}
): Promise<boolean> {
  const index = memoInsertIndex(document, line);
  /*
    **作品の印で挿す**（設計書6.40.8）。`//` を外した作品では、オンの印のうち最初のもの
    （囲みだけなら `<!-- … -->`）。既定の `// ` で挿すと、その作品では本文の行になってしまう
  */
  const insert = memoInsertOf(memoMarkersOf(document));

  const change = new vscode.WorkspaceEdit();
  change.insert(
    document.uri,
    new vscode.Position(index, 0),
    `${insert.prefix}${options.body ?? ""}${insert.suffix}\n`
  );
  if (!(await vscode.workspace.applyEdit(change))) {
    // **黙って終わらない。** 押しても何も起きないときの手がかりを残す
    logForFile(
      fromUri(document.uri),
      `メモ：${fromUri(document.uri)} の ${index + 1}行目に付箋を挿せませんでした。`
    );
    void vscode.window.showWarningMessage(
      "メモの行を挿せませんでした。もう一度お試しください。"
    );
    return false;
  }

  // 挿した行へカーソルを送る（原稿エディタで開いていれば）。
  // **打ち始められる場所に居ないと、付箋を足した意味がない**——行の頭に
  // 置くと打った字が「//」の前に入って印が壊れるので、**末尾**（印のあと）に置く
  if (options.reveal !== false) {
    openManuscripts.get(manuscriptLedgerKey(document.uri))?.revealLine(index + 1, "end");
  }
  return true;
}

/**
 * 付箋を挿す行（0始まり）。1始まりの `line` の**上**＝その行の頭。
 *
 * 挿す処理と「直前の行を見る」処理（`insertReadingMemo`）で同じ位置を
 * 使うため1か所に置く。ずれると、見た行と挿した行が食い違う。
 */
function memoInsertIndex(document: vscode.TextDocument, line: number): number {
  return Math.min(
    Math.max((Number.isFinite(line) ? line : 1) - 1, 0),
    Math.max(document.lineCount - 1, 0)
  );
}

/**
 * 読み上げの「⚑ 引っかかった」の印を、読んでいる文の上に挿す（設計書6.42）。
 *
 * **直前の行がすでに同じ印なら挿さない**（`"already"`。不具合、2026-10-17）。
 * 止めて［▶ 続ける］で読み直すと［⚑］がまた押せるようになり、同じ文で
 * もう一度押すと同じ行がもう1つ入っていた。画面の側の「押せない間」だけでは
 * 防げない（計画が届いたあとの押下なので、画面の持つ行番号は正しい）。
 * 見分けは**拡張機能側の文書**で行う——本文を持っている側が決めれば、
 * 画面と食い違わない。
 */
export async function insertReadingMemo(
  document: vscode.TextDocument,
  line: number
): Promise<"inserted" | "already" | "failed"> {
  const index = memoInsertIndex(document, line);
  if (index > 0 && isReadingMemoLine(document.lineAt(index - 1).text, memoMarkersOf(document))) {
    return "already";
  }
  // **飛ばない**（`reveal: false`）。聞いている最中に画面が動くと、
  // どこを読んでいたのか分からなくなる
  const ok = await insertMemoLineAbove(document, line, {
    body: READ_ALOUD_MEMO_TEXT,
    reveal: false,
  });
  return ok ? "inserted" : "failed";
}

/**
 * 原稿エディタが最後に居た場所へ、付箋を挿す（コマンドの受け口）。
 *
 * 原稿エディタで開いていなければ `false`。呼んだ側が、素のエディタで
 * 挿す道へ回る。
 */
export async function addMemoToOpenManuscript(): Promise<boolean> {
  const caret = lastCaret;
  if (!caret) return false;
  const key = manuscriptLedgerKey(caret.filePath);
  const open = openManuscripts.get(key);
  if (!open) return false;
  // 列を渡して前に出す（列なしだと前面の列に2枚目ができる。6.25.11）
  bringManuscriptForward(open, key);
  return await insertMemoLineAbove(open.document, caret.line);
}

/**
 * 右クリックの「メモ追加」の受け口（画面の `addMemo`）。
 *
 * **編集者モードでは本文に行を挿さない**（設計書5.6.1.1。作者の指示 2026-11-01）。
 * その行への意見を、提案として置く。繋ぎが無ければ何もしない
 * （挿す道へ落とすと、編集部が本文を書き換えてしまう）
 *
 * @param line 1始まり
 */
export async function addMemoFromManuscript(
  document: vscode.TextDocument,
  line: number,
  proposeByHand: ManuscriptEditorDeps["proposeByHand"]
): Promise<void> {
  if (isEditorMode()) {
    const index = Math.max(0, Math.min(line - 1, document.lineCount - 1));
    const at = new vscode.Position(index, 0);
    await proposeByHand?.(document, new vscode.Range(at, at), "memo");
    return;
  }
  await insertMemoLineAbove(document, line);
}

/**
 * 原稿エディタが最後に居た場所（文書と1始まりの行）。開いていなければ undefined。
 *
 * 編集者モードの「ここにメモを追加」が使う。本文に行を挿さず、その行への
 * 意見を提案として置く（`features/handProposal.ts`）ので、挿す処理は通さない。
 */
export function openManuscriptCaret():
  | { document: vscode.TextDocument; line: number }
  | undefined {
  const caret = lastCaret;
  if (!caret) return undefined;
  const open = openManuscripts.get(manuscriptLedgerKey(caret.filePath));
  if (!open) return undefined;
  return { document: open.document, line: caret.line };
}

/** 画面から届いた行（1始まり）。数でない・0 以下は「分からない」とし、1話目とみなさない */
export function manuscriptLineOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;
}

/**
 * 前面の原稿エディターに、選んでいる所で「直しを提案する」を頼ませる
 * （コマンドの受け口。編集者モード）。
 *
 * 選んでいる所は画面の中にしか無いので、傍点のキー（`askNotationInActiveManuscript`）と
 * 同じく画面へ送り返し、画面が右クリックと同じ頼み（`proposeEdit`）を送ってくる。
 *
 * @returns 前面に原稿エディターがあって送れたら true
 */
export function askProposeEditInActiveManuscript(): boolean {
  for (const open of openManuscripts.values()) {
    let active = false;
    try {
      active = open.panel.active;
    } catch {
      continue;
    }
    if (!active) continue;
    void open.panel.webview.postMessage({ type: "askProposeEdit" });
    return true;
  }
  return false;
}

/**
 * 前面の原稿エディターに、選んでいる語へルビ・傍点を付ける頼みを出させる
 * （傍点のキー Ctrl+Alt+K。設計書6.25.10）。
 *
 * **選んでいる語は画面の中にしかない**（原稿エディターは `TextEditor` を
 * 持たない）ので、こちらでは付けられない。画面へ送り返し、画面がキーの道
 * （選んでいなければ一言出す）を通して、右クリックと同じ頼みを送ってくる。
 *
 * @returns 前面に原稿エディターがあって送れたら true。無ければ呼んだ側が
 *   素のエディターの道へ回る
 */
export function askNotationInActiveManuscript(kind: "ruby" | "emphasis"): boolean {
  for (const open of openManuscripts.values()) {
    let active = false;
    try {
      active = open.panel.active;
    } catch {
      // 閉じかけの面は読めないことがある。飛ばす
      continue;
    }
    if (!active) continue;
    void open.panel.webview.postMessage({ type: "askNotation", kind });
    return true;
  }
  return false;
}

/**
 * 「縦書き表示」（`novelai.openVertical`）で原稿を縦書きにして見せる。
 *
 * その原稿のタブが無ければ、これまでどおり縦書きの入口で開く。
 * **あれば、そのタブを前に出して画面の中で縦書きへ切り替える**
 * （作者の裁定、2026-10-03。設計書6.25.11）。
 */
export async function openManuscriptVertical(asked: vscode.Uri): Promise<void> {
  const place = existingManuscriptTab(manuscriptLedgerKey(asked)) ? fromUri(asked) : await whereToOpen(fromUri(asked));
  if (place === undefined) return;
  const uri = paths.isSamePath(place, fromUri(asked)) ? asked : paths.toUri(place);
  const key = manuscriptLedgerKey(uri);
  chosenVertical.add(key);
  let reused: boolean;
  try {
    ({ reused } = await openManuscriptFile(uri, MANUSCRIPT_EDITOR_VIEW_TYPE));
  } catch (error) {
    chosenVertical.delete(key);
    throw error;
  }
  if (!reused) return;
  /*
    **既にタブがあった**（横書きの入口で開いている等）。そのタブを前に出した
    だけなので、縦書きは画面の中で切り替える——画面の［縦書きにする］と
    同じ結果になる。縦書きの入口でもう1枚開くと、同じ原稿の2枚目ができる
    （作者の裁定、2026-10-03。設計書6.25.11）。
  */
  const live = await waitFor(() => openManuscripts.get(key));
  const now = live?.appearance();
  if (!live || !now) {
    chosenVertical.delete(key);
    logForFile(
      fromUri(uri),
      `原稿エディタ：${fromUri(uri)} のタブを前に出しましたが、画面の見た目を読めなかったため縦書きへ切り替えていません。画面の［縦書きにする］を押してください。`
    );
    return;
  }
  chosenVertical.delete(key);
  if (now.vertical) return;
  // 同じ話を並べて見ている間なら、この向きも面ごとの物（画面の［縦書きにする］と同じ。台帳 D0075）
  if (holdFaceDirection(openManuscripts.all(key), live)) tellOwnDirection(key);
  live.applyAppearance({ ...now, vertical: true });
}

/** 面ごとの向きの印を、同じ話の面の控えへ入れる（ウィンドウの読み込み直しに備える。設計書6.25.5） */
function tellOwnDirection(key: string): void {
  for (const face of openManuscripts.all(key)) {
    void face.panel.webview.postMessage({ type: "ownDirection", on: face.ownDirection });
  }
}

/** 同じ話を開いている原稿エディターのタブの数。まだつながっていないタブも入る */
function openFacesOf(key: string): number {
  return manuscriptEditorTabs().filter((tab) => manuscriptLedgerKey(tab.uri) === key).length;
}

/**
 * 読み上げのために原稿を開いて、列を出す（設計書6.42。詳細メニューの入口）。
 *
 * **どの原稿を読むかは、作者が「いま見ているもの」に合わせる。** 探す順は3つ。
 *
 * 1. 原稿エディタで最後に居た原稿——**この画面は `TextEditor` を持たない**
 *    ので、`activeTextEditor` からは辿れない（`addSceneMemo` と同じ事情）
 * 2. 素のエディタで開いている本文（.txt / .md）
 * 3. その作品の最後の話（何も開いていないときの受け皿）
 *
 * 開くのは**タイプに合わせた入口**（作品一覧から本文を開いたときと同じ既定。
 * 小説は横書き、脚本は縦書き。設計書6.70）。
 *
 * **読み始めはしない。** 声の一覧は非同期に揃うので、開いた瞬間に読ませると
 * 声が無いまま始めることになる。押していないのに声が出るのも驚く。
 */
export async function openManuscriptForReading(work: WorkEntry): Promise<void> {
  const picked = await pickReadAloudTarget(work);
  const filePath = picked && !existingManuscriptTab(manuscriptLedgerKey(picked)) ? await whereToOpen(picked) : picked;
  if (picked && !filePath) return;
  if (!filePath) {
    void vscode.window.showInformationMessage(
      "読み上げる本文が見つかりませんでした。本文を開いてから実行してください。"
    );
    return;
  }

  const key = manuscriptLedgerKey(filePath);
  const open = openManuscripts.get(key);
  if (open) {
    // 列を渡して前に出す（列なしだと前面の列に2枚目ができる。6.25.11）
    bringManuscriptForward(open, key);
    open.showReading();
    return;
  }

  // タブが既にあれば、その入口と列で前に出す（同じ原稿の2枚目を作らない。
  // 6.25.11）。共通の口がそれを判断する
  await openManuscriptFile(
    filePath,
    // **ここで別の決め方をしない**——作品一覧から開いたときと同じ入口にする（設計書6.25.5・6.70）
    await openingViewTypeOf(work, filePath)
  );
  /*
    **台帳に載るまで待つ**（`revealLine` と同じ事情。開いた直後はまだ載らない）。

    **ここは長めに待つ**（0.51.7。作者の報告、2026-09-08）。既定の1.5秒は、
    その原稿をこの起動ではじめて開くとき——画面の組み立てと本文の読み込みが
    同時に走るとき——に足りないことがある。`openWith` は既に返っているので、
    **作者の目にはもう原稿が開いて見えている。** 足りないのは読み上げの列だけ
    なので、数秒待つほうが「押しても何も起きない」より良い。
  */
  const opened = await waitFor(
    () => openManuscripts.get(key),
    READ_ALOUD_LEDGER_WAIT_MS
  );
  if (!opened) {
    /*
      **画面に出す**（0.51.7。作者の依頼、2026-09-08
      「空振りしたときは、ログではなく画面に出してください。
      『押しても何も起きない』は作者がいちばん困る形です」）。

      それまではログ1行だけだった。作者から見ると完全に沈黙する——
      作品を選んだのに何も開かず、知らせも出ない。
      **次にできることまで書く。** 読み上げは原稿エディタの中にもあるので、
      そちらから押せば同じことができる。
    */
    logForFile(
      filePath,
      `読み上げ：${filePath} を開けなかったため、読み上げの列を出せませんでした。`
    );
    void vscode.window.showWarningMessage(
      `「${paths.basename(filePath)}」の読み上げを始められませんでした。` +
        "作品一覧からこの話を開いて、原稿エディターの上の列の［出力］→［読み上げ］を押してください。"
    );
    return;
  }
  opened.showReading();
}

/**
 * そのファイルが、その作品のフォルダーの中にあるか（レビュー指摘、2026-08-29）。
 *
 * **読み上げる原稿を決めるとき、候補は3つとも作品の外を指しうる。**
 * 原稿エディタの台帳は作品をまたいで覚えているし、素のエディタで開いている
 * ファイルは拡張子しか見ていない。濾さないと、READMEや設計書を読み上げる。
 *
 * 比べ方は共通の `paths.isPathInside` に任せる（2026-09-23。以前はここに
 * 同じ判定の写しがあった）。**前方一致では足りない**——`いじめられっ子2` は
 * `いじめられっ子` の中ではない。
 *
 * **同じ道（作品フォルダーそのもの）は false。** 読む対象は本文であって、
 * フォルダーではない。名前を残したのは、呼ぶ側（`extension.ts`）で
 * 「作品の中か」という問いがそのまま読めるようにするため。
 */
export function isInsideWork(folderPath: string, filePath: string): boolean {
  return paths.isPathInside(folderPath, filePath);
}

/** 読み上げる原稿を決める（上の3つの順で探す）。見つからなければ undefined */
async function pickReadAloudTarget(
  work: WorkEntry
): Promise<string | undefined> {
  const caret = lastCaret;
  if (
    caret &&
    openManuscripts.has(manuscriptLedgerKey(caret.filePath)) &&
    // **台帳は作品をまたぐ。** 別の作品を開いたままここへ来ることがある
    isInsideWork(work.folderPath, caret.filePath)
  ) {
    return caret.filePath;
  }

  const active = vscode.window.activeTextEditor?.document.uri;
  if (active) {
    const filePath = fromUri(active);
    const lower = filePath.toLowerCase();
    if (
      (lower.endsWith(".txt") || lower.endsWith(".md")) &&
      // 拡張子だけを見ると、READMEや設計書を読み上げてしまう
      isInsideWork(work.folderPath, filePath)
    ) {
      return filePath;
    }
  }

  try {
    const { episodes } = await scanWork(work);
    // 走査は作品の本文フォルダーだけを見るが、**受け皿でも同じ濾しを通す**
    // （3つの候補で判定が違うと、どれが通ったのかを追えなくなる）
    for (let i = episodes.length - 1; i >= 0; i--) {
      if (isInsideWork(work.folderPath, episodes[i].filePath)) {
        return episodes[i].filePath;
      }
    }
  } catch (error) {
    // **走査に失敗しても、押しても何も起きないで終わらせない**（下で断る）
    // 作品は分かっているので、その作品の書き先へ直接書く
    workLog(work.folderPath).line(
      `読み上げ：${work.title} の話を走査できませんでした（${
        error instanceof Error ? error.message : String(error)
      }）。`
    );
  }
  return undefined;
}

/** 「済みにする」がどう終わったか（呼んだ側が理由を出せるようにする） */
export type MemoLineRemoval =
  /** 消した。`removed` は帯の［戻す］で元へ差し込むための控え（6.40.4） */
  | { kind: "removed"; removed: RemovedMemoLine }
  /** この原稿は原稿エディタで開いていない（呼んだ側がディスクを書く） */
  | { kind: "not_open" }
  /** 行が読み込んだときのものと違う（本文が変わっている） */
  | { kind: "changed" };

/**
 * 原稿エディタで開いている本文から、メモの行を消す（設計書6.40.4）。
 *
 * **開いている原稿はディスクではなく文書を書き換える。** 打ちかけを
 * 抱えたまま `writeTextFilePreservingFormat` を通すと、そちらは
 * 「未保存の変更がある」として断るか、断らなければ打ちかけを消す。
 *
 * **消す前に、その行が読み込んだときのものか確かめる。** 一覧を作ってから
 * 押すまでの間に本文が変わっていることがあり、行番号だけで消すと
 * **別の行が消える。**
 *
 * @param line 1始まり
 */
export async function removeMemoLineInOpenManuscript(
  filePath: string,
  line: number,
  expectedRaw: string
): Promise<MemoLineRemoval> {
  const open = openManuscripts.get(manuscriptLedgerKey(filePath));
  if (!open) return { kind: "not_open" };

  const document = open.document;
  const index = line - 1;
  if (index < 0 || index >= document.lineCount) return { kind: "changed" };
  // 戻すための控えは、**消す前の文書の字**から作る（改行も文書のものになる）。
  // 中身の照合もここで済む（囲み〔<!-- ～ -->〕なら囲み全体を、作品の印で照らす）
  const removed = memoLineRemoval(document.getText(), line, expectedRaw, memoMarkersOf(document));
  if (!removed) return { kind: "changed" };
  const last = index + removed.lineCount - 1;
  if (last >= document.lineCount) return { kind: "changed" };

  const change = new vscode.WorkspaceEdit();
  // **行まるごと（改行を含めて）消す。** 本文だけを消すと空行が残り、
  // 段落の切れ目が増えてしまう。囲みは囲みの行を全部消す
  change.delete(
    document.uri,
    new vscode.Range(
      document.lineAt(index).range.start,
      document.lineAt(last).rangeIncludingLineBreak.end
    )
  );
  if (!(await vscode.workspace.applyEdit(change))) {
    logForFile(
      filePath,
      `原稿エディタ：メモの行を消せませんでした（${filePath} ${line}行目）。`
    );
    return { kind: "changed" };
  }
  return { kind: "removed", removed };
}

/** 帯の［戻す］がどう終わったか（呼んだ側が理由を出せるようにする） */
export type MemoLineRestore =
  /** 戻した */
  | { kind: "restored" }
  /** この原稿は原稿エディタで開いていない（呼んだ側がディスクを書く） */
  | { kind: "not_open" }
  /** 消したあとに本文が変わり、元の位置が確かめられない */
  | { kind: "changed" };

/**
 * ［済み］で消したメモの行を、原稿エディタで開いている文書へ戻す
 * （設計書6.40.4。作者の裁定 2026-10-04「［済み］の直後に戻す帯を出す」）。
 *
 * **消すときと同じく、文書へ `WorkspaceEdit` で差し込む。** 原稿エディタの
 * 中の Ctrl+Z は画面の取り消しで、拡張機能の側から書き換えた［済み］の
 * 記録を持たないので、戻す口はこちらに置く。
 *
 * 元の位置は `core/sceneMemo.ts` の `memoLineRestorePoint` が決める
 * （ディスクを書き直す経路と同じ判定。上下の隣の行が変わっていれば断る）。
 */
export async function restoreMemoLineInOpenManuscript(
  filePath: string,
  removed: RemovedMemoLine
): Promise<MemoLineRestore> {
  const open = openManuscripts.get(manuscriptLedgerKey(filePath));
  if (!open) return { kind: "not_open" };

  const document = open.document;
  const point = memoLineRestorePoint(document.getText(), removed);
  if (!point) return { kind: "changed" };

  const change = new vscode.WorkspaceEdit();
  change.insert(document.uri, document.positionAt(point.offset), point.insert);
  if (!(await vscode.workspace.applyEdit(change))) {
    logForFile(
      filePath,
      `原稿エディタ：済みにしたメモの行を戻せませんでした（${filePath} ${removed.line}行目）。`
    );
    return { kind: "changed" };
  }
  return { kind: "restored" };
}

/**
 * 読み上げのために開くときの、待つ上限（0.51.7）。
 *
 * **既定より長くする。** その原稿をこの起動ではじめて開くときは、
 * 画面の組み立てと本文の読み込みが同時に走るので1.5秒では足りないことがある。
 * ここで諦めると、作者には「押しても何も起きない」ように見える。
 */
const READ_ALOUD_LEDGER_WAIT_MS = 5000;

/** 台帳に載るのを待つ上限。これを過ぎたら「開けなかった」とみなす */
const LEDGER_WAIT_MS = 1500;
/** 見に行く間隔 */
const LEDGER_POLL_MS = 50;

/**
 * 取れるようになるまで待つ。上限まで取れなければ undefined。
 *
 * **`vscode.openWith` の完了は、台帳に載ったことを意味しない。**
 * 台帳へ載せるのは `resolveCustomTextEditor` で、そちらは非同期に走る。
 * 待たずに引くと「開いていない」と読めてしまい、呼び出し側が同じ原稿を
 * 素のエディタでも開く（1つの原稿が2つの面で開く）。
 *
 * **台帳を直接見ずに、取り方（`get`）を受け取る。** そうしておけば、
 * VS Codeの画面を作らずに待ち方だけを確かめられる。
 */
export async function waitFor<T>(
  get: () => T | undefined,
  budgetMs: number = LEDGER_WAIT_MS,
  pollMs: number = LEDGER_POLL_MS
): Promise<T | undefined> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const value = get();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) return undefined;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * MD化の案内をもう出したファイル（この起動中だけ覚える）。
 *
 * 断られたぶんは端末に残す（`deps.markdownDeclined`）。こちらは
 * 「開くたびに同じ案内が出る」のを止めるためだけのもので、
 * VS Code を開き直せば1度は出る——**断りではなく、後回しだから**である。
 */
const markdownAsked = new Set<string>();

/**
 * 改行コードを**もう調べた**ファイル（この起動中だけ覚える）。
 *
 * **「出した」ではなく「調べた」を覚える。** 揃っていたファイルにも印を
 * 付けておかないと、開き直すたびに作品の全話を見に行くことになる。
 *
 * **断りは残さない。** 揃えるかどうかはそのときの都合で決まる話なので、
 * VS Code を開き直せばまた1度だけ出る（`markdownAsked` と同じ考え方）。
 */
const eolNoticeChecked = new Set<string>();

/**
 * 画面へ出す字数。**数え方は作品一覧とまったく同じにする**（作者の裁定
 * 2026-09-06）。ここだけ違う数字が出ると、どちらが本当か分からなくなる。
 *
 * 数え方（頭書きを外す・合本を話ごとに割る・ルビは `.md` のときだけ外す）は
 * `core/episodeCharCount.ts` の1か所に集めてある——ここへ写しを作ると、
 * 片方だけが直る日が来る。実際、頭書きで 5,529字 と 5,672字 に割れ、
 * 合本では後書き・リアクションのぶんが約1万字ずれていた。
 *
 * @param ext 開いているファイルの拡張子（`.md` / `.txt`）。**設定だけで
 *   決めない**——ルビの読みを外すのは Markdown のときだけである
 */
export function countForDisplay(text: string, ext: string, memoMarkers?: MemoMarkers): number {
  return pickCount(
    countEpisodeChars(text, { ext, excludeRuby: excludeRubyFromCount(), memoMarkers }),
    currentCountMode()
  );
}

/**
 * 字数（`sendCount`）を決めるものの全部。**どれか1つでも違えば数え直す**
 * （覚えた字数を使い回すのは、これが全部同じときだけ。動作の高速化、2026-11-27）。
 * 数えの関数（`countEpisodeChars`・`measureKindText`）はこれ以外の設定を読まない
 */
interface CountInput {
  readonly text: string;
  readonly ext: string;
  /** メモの印（`MemoMarkers` を JSON にしたもの。中身で比べる） */
  readonly markersKey: string;
  readonly excludeRuby: boolean;
  readonly mode: ReturnType<typeof currentCountMode>;
  readonly kind: WorkKindKey | undefined;
}

function sameCountInput(a: CountInput, b: CountInput): boolean {
  return (
    a.ext === b.ext &&
    a.markersKey === b.markersKey &&
    a.excludeRuby === b.excludeRuby &&
    a.mode === b.mode &&
    a.kind === b.kind &&
    a.text === b.text
  );
}

/** 開いている原稿の拡張子（小文字・ドット付き）。数え方の判断に使う */
function extensionOf(document: vscode.TextDocument): string {
  return paths.extname(fromUri(document.uri)).toLowerCase();
}

/**
 * 同じファイルを指しているか。
 *
 * **文字列の一致では足りない。** Windowsではドライブ文字の大小や
 * 区切りの表れ方が経路によって違う。ブラウザ版では、開いた文書の場所の
 * 日本語が符号化されて来る（2026-09-24）。比べ方は `paths.isSamePath` の1か所。
 * 取り違えると「いま開いている話」が見つからず、前後の話へ移れない。
 */
function samePath(left: string, right: string): boolean {
  return paths.isSamePath(left, right);
}

/**
 * 話を新しく作るときの名前の決まり。**`novelai.addEpisode` と揃える**
 * （揃えないと、同じ作品の中でファイル名の形が2種類できる）。
 */
function episodeNaming(): { digits: number; extension: string } {
  const config = vscode.workspace.getConfiguration("novelai");
  return {
    digits: config.get<number>("episodeNumberDigits", 3),
    extension: config.get<string>("episodeFileExtension", ".txt"),
  };
}

/**
 * いまアクティブなタブで開いている本文の場所（作者の実機報告、2026-09-06）。
 *
 * **中身は `manuscriptTab.ts` にある。** VS Code 1.131 の新しいMarkdown編集画面
 * （hybrid Markdown editor）でも同じ判定が要るようになり、ルビ側
 * （`features/ruby.ts`）からも使うことになったため切り出した。ここからの
 * 再輸出は、これまでの読み口（`features/manuscriptEditor`）を残すためのもの。
 */
export { activeManuscriptTabUri } from "./manuscriptTab";

/**
 * 開いているタブのうち、本文を開いているもの（原稿エディタ・素のエディタ）。
 * **各グループでアクティブなタブを先に並べる。**
 *
 * `activeManuscriptTabUri` は「いまアクティブなタブ」しか見ない。設定資料
 * パネルの「ルビを追加」のように**WebView の中のボタンから呼ばれる**操作では、
 * 押した時点でアクティブなのは必ずそのパネルなので、原稿エディタで本文を
 * 開いていても一度も見つからなかった（実機、2026-09-06）。
 * 全グループのタブから拾えば、隣のグループで開いている本文も分かる。
 */
export function openManuscriptTabUris(): vscode.Uri[] {
  try {
    const active: vscode.Uri[] = [];
    const others: vscode.Uri[] = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const uri = manuscriptTabUri(tab.input);
        if (!uri) continue;
        (tab.isActive ? active : others).push(uri);
      }
    }
    return [...active, ...others];
  } catch {
    // タブを読めない環境（古いVS Code・試験の代役）では「開いていない」扱い
    return [];
  }
}

function manuscriptTabUri(input: unknown): vscode.Uri | undefined {
  if (input instanceof vscode.TabInputText) return input.uri;
  if (
    input instanceof vscode.TabInputCustom &&
    isManuscriptEditorViewType(input.viewType)
  ) {
    return input.uri;
  }
  return undefined;
}

/**
 * いまアクティブなタブが原稿エディタなら、その入口のID。
 *
 * **開いていない原稿へ飛ぶときに、どちらの向きで開くかを決める。**
 * 縦書きで書いている人の画面に横書きが出ると、書いていた向きが変わる。
 */
function activeManuscriptViewType(): string | undefined {
  try {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    const input: unknown = tab?.input;
    if (!(input instanceof vscode.TabInputCustom)) return undefined;
    if (isManuscriptEditorViewType(input.viewType)) return input.viewType;
    return undefined;
  } catch {
    // タブの種類を読めない環境（古いVS Code・試験の代役）では、
    // 「原稿エディタではない」として素のエディタへ譲る
    return undefined;
  }
}

/**
 * その作品の種類（設計書6.70・6.109）。**読めなければ undefined。**
 *
 * 設定が無い・壊れている作品でも、開けなくなってはいけない。
 * そのときは小説と同じ扱いで、これまでどおり横書きになる。
 */
async function kindOf(work: WorkEntry): Promise<WorkKindKey | undefined> {
  try {
    return await readWorkKind(work);
  } catch {
    return undefined;
  }
}

/** その入口が、はじめにどちらの向きで開くか */
export type ManuscriptOrientation =
  /** 設定（`manuscriptEditor.vertical`）に従う */
  | "setting"
  /** 必ず横書き */
  | "horizontal";

/** 画面から届く用件 */
type Incoming =
  | {
      type: "ready";
      /**
       * 画面が覚えていた見た目（設計書6.25.5）。
       *
       * **開くときの向き・大きさ・面を決めるのはこちら。** 覚えていた値・
       * 前の話から持って来た値・入口で決まった向き・設定の既定を突き合わせる
       * 規則が2か所にあると、片方だけが直る日が来る。
       */
      saved?: SavedAppearance;
    }
  /**
   * 打たれた本文（LF空間）。`seq` は画面が付けた便の番号で、
   * **入ったかどうかをこの番号で返す**（`editApplied`。設計書6.25.9）
   */
  | {
      type: "edit";
      text: string;
      seq?: number;
      /**
       * 元にした本文の指紋（`core/screenEditRebase.ts`。設計書6.25.9）。
       * 本体の変更が画面へ届く前に打たれた便でも、その変更を戻さないために使う
       */
      base?: string;
    }
  /**
   * 画面の［保存］（設計書6.25.9。作者の裁定 2026-10-01）。`seq` は直前に
   * 送った edit の番号で、**その便まで当て終わってから保存する**。結果は
   * `saveResult` で返す。`sync` は［保存・同期］を押したとき（Ctrl+S では付かない。設計書6.124.4）
   */
  | { type: "saveRequest"; seq: number; sync?: unknown }
  /** 画面が保存の返事を待ちきれなかった。保存があとで済んでも、同期は始めない */
  | { type: "saveSyncCancel" }
  | { type: "count"; text: string }
  // ask は頼みの番号。選び直し（select）に付けて返す（画面が、前の頼みの分を捨てる）
  | { type: "ruby"; text: string; start: number; end: number; ask?: number }
  | { type: "emphasis"; text: string; start: number; end: number; ask?: number }
  | {
      type: "copyForPosting";
      /**
       * カーソルの行（1始まり。読めなければ0）。
       *
       * **合本のときだけ効く。** 1ファイルに全話が入っていると、どの話を
       * コピーするのかがカーソルの位置でしか分からない（設計書6.12.1）。
       */
      line?: number;
      /**
       * 選んだ範囲（LF空間の位置）。選んでいなければ -1。
       *
       * **選んでいればその範囲だけを変換する**（作者の裁定、2026-09-21）。
       * 右クリックからは話ぜんぶしか写せず、部分を選んでも全文が入っていた。
       */
      start?: number;
      end?: number;
    }
  /**
   * 選んだところを**記法のまま**クリップボードへ（設計書6.12.8）。
   *
   * 普通のコピー（Ctrl+C）は貼り先に合わせて形が変わるので、素の
   * VS Code エディタへ貼ると字だけになる。記法で貼りたいときの逃げ道。
   */
  | { type: "copyNotation"; text: string }
  /**
   * 右クリックの「貼り付け」（作者の裁定、2026-09-28）。画面の中からは
   * クリップボードを読めないので、こちらで読んで `clipboardText` で返す。
   * **本文へ入れるのは画面**（打鍵と同じ送りで `edit` が来る）
   */
  | { type: "clipboardRead" }
  /**
   * 校閲中の帯の［連携を解除…］（設計書6.25.12）。確かめは解除の命令の側で出す
   */
  | { type: "revokeEditorAccess" }
  /**
   * 右クリックの「コピー」「切り取り」で、画面の中の copy が断られたときの逃げ道。
   * 写したら `clipboardWritten`（`id` と成否）を返す——**切り取りは、成功の返事が
   * 来るまで字を消さない**（写せなかったのに消すと字がどこにも残らない）
   */
  | { type: "clipboardWrite"; text: string; id?: number }
  | { type: "openTerm"; id: string; kind: TermKind }
  /**
   * 右クリックの時点で、**開いている**資料パネルへ該当項目を出す
   * （作者の指示、2026-08-28）。開いていなければ何もしない——
   * 開くのは品書きの「設定資料を見る」（openTerm）だけ。
   */
  | { type: "previewTerm"; id: string; kind: TermKind }
  | { type: "chat"; start: number; end: number }
  /**
   * 口述で入れた範囲を、AIに整えてもらう（設計書6.83）。
   *
   * `from` は「口述」を押したときのカーソル、`to` は「整える」を押した
   * ときのカーソル（開始より前なら文末）。**どちらもLF空間の位置**で、
   * 文書の位置へ直すのはこちらの仕事である。
   *
   * `text` はその範囲の本文（LF空間）。**位置だけでは足りない**——画面の
   * 打鍵が文書へ届く前に押されると、同じ位置が別の場所を指す。
   */
  | { type: "dictationClean"; from: number; to: number; text: string }
  /**
   * 書体を選ぶ。
   *
   * `installed` は**画面が測った**「この端末に入っている書体」。
   * 測れなかったときは省く（全部並べる。測れないことを「入っていない」と
   * 読み替えると、選べるものが消える）
   */
  | { type: "pickFont"; installed?: string[] }
  /** ［表示］の［校正の波線］の入り切り（設計書6.25.15） */
  | { type: "findingLines"; shown: boolean }
  /**
   * 見た目が変わった（設計書6.25.5）。
   *
   * 向き・大きさ・面を変えるたびに届く（画面が覚える `remember()` と
   * 同じ場所から出る）。**前後の話へ移ったときに、同じ見た目で開くため**に
   * 持っておく。書体は設定から読むので、ここには入らない。
   */
  | {
      type: "appearance";
      vertical: boolean;
      size: number;
      compose: boolean;
      /** 作者が［表示］やキーで変えた欄。作品の種類の覚えにするのはこれだけ */
      chosen?: "vertical" | "size";
    }
  /** 打つのを止めた返事（名前を変える前。設計書6.69「記事の題をファイル名へ」） */
  | { type: "renameHeld"; id?: unknown; ok?: unknown; anchor?: unknown }
  /** 名前を変えるために止めている間に、保存を押した */
  | { type: "renameSave"; sync?: unknown }
  /** 最新話を書く（設計書6.25.5） */
  | { type: "openLatest" }
  /**
   * 前の話・次の話（作者の指示、2026-08-29）。
   *
   * **どの話かを決めるのはこちら。** 画面はファイルの並びを知らない
   * （走査の結果を持っているのは拡張機能側である）。
   */
  | {
      type: "openNeighbor";
      direction: "prev" | "next";
      /**
       * カーソルの行（1始まり。読めなければ0）。
       *
       * **合本のときだけ効く。** 1ファイルに全話が入っているときは、
       * どの話に居るかがカーソルの位置でしか分からない（設計書6.25.5）。
       */
      line?: number;
      /** 最終話の先へ新しい話を作らない（Alt+↑／Alt+↓ から。planNeighborStep） */
      noCreate?: boolean;
    }
  /**
   * 画面側で起きたことを記録する（設計書6.34）。
   *
   * 組んで書く面の安全弁（記法→DOM→記法 の往復が一致しないとき）は、
   * **黙って開かないだけ**では何が起きたか誰にも分からない。通知は出さず、
   * ログには必ず残す。
   */
  | { type: "log"; text: string }
  /**
   * 打った字が原稿に入らないまま、作者が［開き直す］を押した（設計書6.25.9）。
   *
   * `rescue` は画面が控えた本文。**タブを閉じて開き直すと画面の状態は
   * 引き継がれない**ので、こちらで預かって新しい画面へ渡す。形は信用せず
   * `parseManuscriptRescue` で確かめる。`bands` は帯の控え（重なって入らなかった
   * 字・前回の控え。2026-10-04 に未送信の字の控えと置き場を分けた）
   */
  | { type: "reopen"; rescue?: unknown; bands?: unknown }
  /**
   * 帯の控えを［戻す］か［捨てる］で片づけた（設計書6.25.9）。同じ本文の控えを
   * 作業場の覚え（読み取り専用の原稿の控え）に持っていれば消す。形は信用しない
   */
  | { type: "rescueSettled"; docKey?: unknown; text?: unknown }
  /**
   * 未送信の状態が変わった（知らせの出し下げ・段・控えの有無。作者の裁定、
   * 2026-10-01）。窓の札（MCP の `windows.list`）に載せる。形は信用せず
   * `parseManuscriptStatusMessage` で確かめる
   */
  | { type: "unsentStatus"; status?: unknown }
  /** カーソル行の**上**に `// ` の行を挿す（設計書6.40.3） */
  | { type: "addMemo"; line: number }
  /**
   * 選んだ所への直しを、提案として置く（編集者モードの右クリック。設計書5.6.1.1）。
   * 位置はLF空間。選んでいなければ -1
   */
  | { type: "proposeEdit"; start: number; end: number }
  /** シーンメモのパネルを横に開く（設計書6.40.4） */
  | { type: "openMemos" }
  /**
   * 上の列の［校正］の品書きから、この話の校正を走らせる（作者の判断 2026-11-02）。
   * `check` は画面から届く値なので、繋ぎの側が表（`MANUSCRIPT_PROOF_CHECKS`）で確かめる
   */
  | { type: "runProofCheck"; check?: unknown }
  /**
   * ［出力］→［投稿］の品書きから、この話の投稿の操作を呼ぶ（作者の決定 2026-11-08）。
   * `action` は画面から届く値なので、繋ぎの側が表（`MANUSCRIPT_POSTING_ACTIONS`）で確かめる
   */
  | { type: "runPosting"; action?: unknown }
  /**
   * ［入力］→「テキストファイルから」「Word から」（作者の決定 2026-11-08。設計書6.25.13）。
   * `source` は画面から届く値なので、ここで "text"・"word"・"backup"（0.150.0）かを確かめる
   */
  | { type: "importEpisode"; source?: unknown }
  /** ［出力］→「PDF（この話）」（0.150.0）。合本ではどの話かを行で知る（1始まり） */
  | { type: "exportEpisodePdf"; line?: unknown }
  /** 執筆再開の資料を開く（設計書6.36。右クリックから。0.76.7） */
  | { type: "resumeWriting" }
  /**
   * この話の単話プロットを右の列に開く（設計書6.36・6.25。上のバーと右クリック）。
   * カーソルの行を添える——合本ではどの話かが位置でしか分からない
   */
  | { type: "openEpisodePlot"; line?: number }
  /**
   * ［補助］→［設定一括抽出］（この話だけの抽出。設計書6.17.2）。
   * 合本ではどの話かを行で知る（1始まり。0 は分からない）
   */
  | { type: "extractThisEpisode"; line?: unknown }
  /**
   * カーソルが動いた（設計書6.40.4）。
   *
   * **画面側で200ミリ秒まとめてから届く。** 打鍵のたびに来ると、
   * パネルが1文字ごとにいちばん近い付箋を数え直すことになる。
   */
  | { type: "caret"; line: number }
  /*
    ── 読み上げ（音読推敲。設計書6.42） ──
  */
  /**
   * 読み上げの計画を作ってほしい。
   *
   * **本文は画面が持っているものを送り返させる。** こちらの文書と画面の
   * 表示は120ミリ秒ずれることがあり（`scheduleSend`）、こちらの本文で
   * 計画を作ると、光らせる位置が打った分だけずれる。
   */
  | {
      type: "readingPlan";
      text: string;
      voiced?: boolean;
      /** 人物の声で読むときの、［声］で選んだエンジン（0.146.0。拡張機能の側で形を確かめる） */
      engine?: string;
      /** ［▶ 読む］で読み始めたときの頼みか（読んでいる途中の取り直しでは付かない）。一言はこのときだけ出す */
      start?: boolean;
    }
  /**
   * 人物の声で読む文の音を作ってほしい（設計書6.42.3）。`planId` は届いた計画の
   * 番号で、いまの計画と違えば作らない（打って計画が変わった後の古い頼み）。
   * `gen` は画面の鳴らす世代で、そのまま返す（画面が古い答えを捨てる目印）
   */
  | { type: "voiceAudio"; planId: number; index: number; rate: number; gen: number }
  /**
   * 人物の声の操作（設計書6.42.3）。`run` は［台詞の話者と感情（AI）］、`open` は
   * ［台詞の一覧］、`assign` は［声の割り当て］、`export` は［音声に書き出す］（設計書6.42.4）、`status` は列の一言の問い合わせ
   */
  | {
      type: "voiceCast";
      action: "run" | "open" | "assign" | "export" | "status";
      text: string;
      /** ［声］で選んだエンジン（0.146.0。割り当てと書き出しで使う） */
      engine?: string;
    }
  /** ［声］の選択を覚える（端末ごと。"os"・"aivisspeech"・"voicevox"） */
  | { type: "readingEngine"; engine: string }
  /** 読んでいる文の行に、シーンメモの印を置く */
  | { type: "readingMark"; line: number }
  /** 選ばれた声を覚える（端末ごと。作品には書かない） */
  | { type: "readingVoice"; name: string }
  /**
   * 読みの辞書（設計書6.42.1）。`run` は［読みを確かめる（AI）］、
   * `open` は［読みの一覧］、`status` は列を開いたときの様子の問い合わせ。
   * **本文は画面が持っているものを送らせる**（句はこの本文から探す）
   */
  | { type: "readingDictionary"; action: "run" | "open" | "status"; text: string }
  /**
   * 変換を1回確定した（設計書6.42.2）。`kana` は変換中に最後にかなだけだった字、
   * `committed` は確定した字。**確定のときに1回だけ届く**（変換中の1字ごとには来ない）。
   * `previous` は、この確定が直前の確定のすぐ後ろへ間を置かずに続いたときだけ付く
   * 前の確定（姓と名を分けて確定する打ち方。拡張機能の側でつないで名前と照らす）。
   * `before` は変換を始めた所の直前に見えていた字（末尾 `IME_WORD_BEFORE_MAX` 字）。
   * 名前以外の語を読みの辞書への提案にするとき、句を打った所から求めるのに使う
   */
  | {
      type: "imeReading";
      kana: string;
      committed: string;
      previous?: { kana: string; committed: string };
      before?: string;
    }
  /**
   * 「noteに貼ったときの見た目」の面を開いた・閉じた（設計書6.69）。
   *
   * **開いているあいだだけ組む。** 本文ぜんたいをHTMLへ組んで送る道は
   * 0.25.2で一度やめている（打つたびに千の段落を組んでいた）。
   * SNS記事は短いとはいえ、閉じている面のために組む理由は無い。
   */
  | { type: "notePreview"; on: boolean }
  /**
   * 作者が押さずに、画面が焦点を受けた（VS Code 本体が戻した）。確認の窓が出ていれば
   * 窓へ焦点を戻す（`views/pickerFocus.ts`。2026-11-13）
   */
  | { type: "focusWithoutPointer" }
  /** 読み込みの終わりに、まだ前にいるかを訊く（別のタブへ移っていたら、本文へ焦点を入れない） */
  | { type: "askFront" }
  /** 画面が焦点を受けた・失った。いま書いている画面を前に出し直さないため（`bringManuscriptForward`） */
  | { type: "paneFocus"; on: boolean }
  /** 脚本の面（入口「原稿（脚本）」）だけが送る用件（設計書6.70.3。features/scriptSurfaceHost.ts） */
  | ScriptSurfaceIncoming
  /**
   * 脚本の面の［台本の書式への変換］（設計書6.70.4）。画面の本文を添える——原稿にまだ
   * 入っていない字があるうちに始めると、その字の無い原稿を変換してしまう
   */
  | { type: "scriptConvert"; text?: unknown }
  /** ［表示］の「note の画面で書く」「ふつうの原稿の画面で書く」（設計書6.69。features/noteFaceSwitch.ts） */
  | { type: "noteFace" }
  /** note の面（入口「原稿（note）」）だけが送る用件（設計書6.69。features/noteSurfaceHost.ts） */
  | NoteFormatIncoming
  /** note の面の題の欄（本文に題の行が無いときだけ送る。設計書6.69「書く面の題と扉絵の場所」） */
  | NoteTitleIncoming
  /** note の面の扉絵の窓だけが送る用件（設計書6.122。features/noteCoverHost.ts） */
  | NoteCoverIncoming
  /** note の面へ作者の画像を入れる口（扉絵の枠と文中。設計書6.69「画像を入れる口」。features/noteImageHost.ts） */
  | NoteImageIncoming;

/**
 * 人物の声で朗読する口（設計書6.42.3）。実体は `features/voiceReading.ts`。
 * **どれも作者向けの文で失敗を返す**（投げない）。原因は決め打ちしない。
 */
export interface VoiceReadingDeps {
  /** この環境で使えるか。ブラウザ版では手元のエンジンに届かないので使えない */
  usable(): { ok: true } | { ok: false; reason: string };
  /**
   * 計画の文ごとに声を決める（そのエンジンの話者の一覧を引く）。割り当てた声が引けなければ
   * 代わりの声で読み、`notice` に一言を添える
   */
  plan(
    filePath: string,
    text: string,
    sentences: readonly ReadingSentence[],
    engine: VoiceEngineId,
    /** `start`：［▶ 読む］で読み始めたときの計画か（声づくりの速さの見張りを始め直す） */
    options?: { start?: boolean }
  ): Promise<
    { units: VoicePlanUnit[]; notice?: string } | { problem: string; engineDown?: true; engineSlow?: true }
  >;
  /**
   * 文の音（WAV）を作る。先の数文も並べて作っておく（先読み）。声づくりが読む速さに追いつかない
   * 状態が続いたら、1回の読み上げで1回だけ `slowNotice` を添える
   */
  audio(
    units: readonly VoicePlanUnit[],
    index: number,
    rate: number
  ): Promise<
    { wav: Uint8Array; slowNotice?: string } | { problem: string; engineDown?: true; engineSlow?: true }
  >;
  /** 列の一言（推定した台詞の数・声の割り当て） */
  status(filePath: string, text: string): Promise<string>;
  runCast(filePath: string, text: string): Promise<void>;
  manageCast(filePath: string, text: string): Promise<void>;
  /**
   * 選んだエンジンに届かなかったとき、もう片方が動いているかを1回だけ短く問い合わせる（0.146.0）。
   * 外のホストなら先に確認を通す。省略できる（無ければ今までの窓だけ）
   */
  otherEngineRunning?(engine: VoiceEngineId): Promise<RunningOtherEngine | undefined>;
  /** 声の割り当て。選べるのは `engine` の話者で、選んだ声にはその印を付けて書く */
  assignVoices(filePath: string, engine: VoiceEngineId): Promise<void>;
  /**
   * 人物の声で音声（MP3）に書き出す（設計書6.42.4）。画面が持っている本文で書き出す。
   * 編集者モード・ブラウザ版では理由を出して何もしない（画面でも出していない）
   */
  exportAudio(filePath: string, text: string, engine: VoiceEngineId): Promise<void>;
}

export interface ManuscriptEditorDeps {
  highlighter: TermHighlighter;
  /**
   * その本文が属する作品（登録簿で引く。設計書6.68.2）。
   *
   * **用語索引（`highlighter.indexFor`）で代用しない。** あちらは
   * 設定資料を読めたときにしか作品を返さないので、**まだ資料を1件も
   * 抽出していない作品では `undefined` になる**。作品を知りたいだけの
   * ところであれを使うと、書き始めたばかりの作品でだけ挙動が変わる。
   */
  workOf(filePath: string): WorkEntry | undefined;
  /**
   * 用語から設定資料を開く。extension.ts の登録と同じ道を通す。
   *
   * `from` はいま開いている本文。**話数を数え直さずに渡す**（設計書6.92）。
   * 資料の側で「その話に出る人どうし」だけに絞るのに使う。話数の解釈は
   * `episodeParser.ts` の1本に寄せてあるので、ここではファイルの場所だけ渡す。
   */
  openSettings(
    work: WorkEntry,
    kind: TermKind,
    id: string,
    from?: { filePath: string }
  ): Promise<void>;
  /**
   * **開いている**資料パネルへ該当項目を出す（無ければ何もしない）。
   * 右クリックのたびに新しいパネルを開いては、作者の画面を奪ってしまう。
   */
  previewTerm(
    work: WorkEntry,
    kind: TermKind,
    id: string,
    from?: { filePath: string }
  ): Promise<void>;
  /**
   * 選んだところをAIに相談する。
   *
   * **相談パネルは「いま開いている本文」を普通のエディタから受け取る。**
   * 原稿エディタには `TextEditor` が無いので、同じ文書を横に開いてから
   * 渡す。開かずに相談を始めると、**前に開いていた別の作品について
   * 答えることになる**。
   */
  openChat(
    document: vscode.TextDocument,
    range: vscode.Range | undefined
  ): Promise<void>;
  /**
   * 編集者モードで、選んだ所（メモなら行）への手書きの提案を置く（設計書5.6.1.1）。
   * **本文には書かない。** 作品の引き当てと提案の組み立ては extension.ts の繋ぎ側
   */
  proposeByHand?(
    document: vscode.TextDocument,
    range: vscode.Range,
    kind: "edit" | "memo"
  ): Promise<void>;
  /**
   * 作品ぜんたいの字数（内訳に出す。作者の指示、2026-08-29）。
   *
   * **走査は作品一覧の結果を借りる。** 開いたときと保存したときにしか
   * 呼ばないが、それでも4万字の作品を独立に読み直す理由は無い。
   */
  workStats(work: WorkEntry): Promise<WorkStats>;
  /**
   * 作品の本文ファイル一覧（改行コードの案内に使う。設計書5.4.2）。
   *
   * **`workStats` と同じく、作品一覧の走査結果を借りる。** 開くたびに
   * 全話を読み直すと、19話の作品で1回開くごとに19ファイル読むことになる。
   */
  workEpisodes(work: WorkEntry): Promise<EpisodeFile[]>;
  /**
   * この原稿で今日書いた純文字数（設計書6.3）。
   * 記録を止めている作者には `undefined` が返る（0と書かない）。
   */
  todayFileCount(work: WorkEntry, filePath: string): Promise<number | undefined>;
  /**
   * 目標に届いた日の一言（設計書6.3.8）。字数の内訳のいちばん上に出す。
   *
   * **この画面では祝わない**（風船も札も出さない）。書いている最中に
   * 画面が動くと手が止まるので、文字で添えるだけにする。省略できる
   * 形にしてあるのは、祝う係が無くても原稿エディタは成り立つため。
   */
  cheerFor?(work: WorkEntry): Promise<string | undefined>;
  /**
   * 執筆量の基準を置き直す（設計書6.3.2）。
   *
   * **拡張機能が本文ファイルを作った直後に呼ぶ。** 記録は「ファイル数が
   * 変わった回は数えない」（投稿サイトからの取り込みを執筆に数えないため）
   * という決まりで動いている。「次の話 →」や「最新話を書く」で空の話を
   * 作ったあと、作者がそこへ書いて保存すると**その回がこの決まりに当たり、
   * 「今日 +0字」になって以後も数えられない。**
   *
   * ここで空のファイルごと基準に入れておけば、次の保存は差分として数えられる。
   */
  rebaseline(work: WorkEntry): Promise<void>;
  /**
   * 読み仮名の入った `.txt` を `.md` にする（作者の指示、2026-08-29）。
   *
   * **既存の変換と同じ経路を通す**（`features/markdownConvert.ts` の
   * `convertOne`）。ここで名前を変える手順を書き起こすと、
   * 「中のルビも直す」（設計書6.12.4）が抜けた別物ができる。
   * 変換後のパスを返す。断られた・失敗したときは undefined。
   */
  convertToMarkdown(filePath: string): Promise<string | undefined>;
  /** MD化の案内を「今はしない」と断られたファイル（端末に残す） */
  markdownDeclined(): readonly string[];
  /** 断られたことを覚える */
  declineMarkdown(filePath: string): Promise<void>;
  /**
   * 口述で入れた範囲を整える（設計書6.83）。
   *
   * **繋ぐのは `extension.ts` だけ。** ここから整文の機能を直に読み込むと、
   * 原稿エディタがAIの登録簿を抱えることになる（相談・シーンメモと同じ理由）。
   * 省略できる形にしてあるのは、この画面が口述なしでも成り立つため。
   */
  dictationClean?: (
    document: vscode.TextDocument,
    range: vscode.Range
  ) => Promise<void>;
  /**
   * シーンメモのパネルを横に開く（設計書6.40.4）。
   *
   * **繋ぐのは `extension.ts` だけ。** ここからパネルを直に読み込むと、
   * パネル側もこちらを読むので輪になる（相関図・年表と同じ理由）。
   * 省略できる形にしてあるのは、この画面がメモの機能なしでも成り立つため。
   */
  openSceneMemos?: (filePath: string) => Promise<void>;
  /**
   * 執筆再開の資料（設計書6.36）を開く。右クリックの品書きから呼ぶ
   * （作者の依頼、2026-09-23「原稿エディター内でも呼び出せたらいいな」）。
   *
   * **渡すのは原稿のパス。** 作品はこの原稿のものを繋ぎの側が引く——
   * コマンドを引数なしで呼ぶと、作品が複数あるときに訊き直してしまう。
   * **繋ぐのは `extension.ts` だけ**（シーンメモと同じ理由）。
   */
  resumeWriting?: (filePath: string) => Promise<void>;
  /**
   * 上の列の［校正］の品書き（作者の判断 2026-11-02）。誤字脱字・推敲・表記ゆれ・
   * まとめて校正を、**原稿エディターのキー（Ctrl+Alt+T／P／H／A）と同じ道**で走らせる。
   *
   * **渡すのは原稿のパス。** 作品と話は繋ぎの側がこの原稿から引く（訊き直さない）。
   * **繋ぐのは `extension.ts` だけ**——校正の命令はあちらにしか無い。
   */
  runProofCheck?: (filePath: string, check: unknown) => Promise<void>;
  /**
   * ［出力］→［投稿］の品書き（作者の決定 2026-11-08）。投稿ヘルパーへ渡す（この話の投稿）・
   * 投稿サイト設定・投稿と読者の反応を、**作品一覧の右クリックと同じ命令**で呼ぶ。
   *
   * **渡すのは原稿のパス。** 作品と話は繋ぎの側がこの原稿から引く（訊き直さない）。
   * **繋ぐのは `extension.ts` だけ**——投稿の命令はあちらにしか無い。
   */
  runPosting?: (filePath: string, action: unknown) => Promise<void>;
  /**
   * 脚本の面の［台本の書式への変換］（設計書6.70.4）。**作品一覧の右クリックと同じ命令**で、
   * 渡すのは原稿のパスだけ（作品と話は繋ぎの側が引く）
   */
  convertToScriptFormat?: (filePath: string) => Promise<void>;
  /**
   * 原稿（note）の扉絵の窓の［AI 配色］（設計書6.122。P-56）。**繋ぐのは `extension.ts` だけ**
   * ——AI の登録簿はあちらにしか無い。渡すのは原稿のパスと、拡張機能の側で原稿から決めた題だけ
   * （本文は渡さない）。繋がっていなければ画面は既定の配色だけで作る
   */
  askNoteCoverDesign?: (
    filePath: string,
    input: { title: string; mood: unknown; fallbackIndex: number }
  ) => Promise<NoteCoverAiOutcome>;
  /** 扉絵の形と連載名の覚え（作品ごと・この端末。設計書6.122）。無ければ毎回、初めの値で始める */
  noteCoverChoices?: NoteCoverMemento;
  /**
   * ［入力］→「テキストファイルから」「Word から」（作者の決定 2026-11-08。設計書6.25.13）。
   * 選んだファイルを開いている話へ取り込む（空ならその話へ、入っていれば次の話・
   * 最後に加える・上書きを訊く）。
   *
   * **繋ぐのは `extension.ts` だけ。** 取り込みは話の番号をずらすので `core/git.ts`
   * （`node:child_process`）に届く——ここから静的に読むと、ブラウザ版が起動時に落ちる。
   * 新しい話を作ったら、その場所を返す（いまの見た目のまま開くのはこちら）。
   *
   * `backup` は［入力］→「バックアップから」（0.150.0）。バックアップの中の話を選んで
   * 開いている作品へ足す（何話も足せる。足す先の決まりは同じ）
   */
  importEpisode?: (
    document: vscode.TextDocument,
    source: "text" | "word" | "backup"
  ) => Promise<{ newFilePath?: string } | undefined>;
  /**
   * ［出力］→「PDF（この話）」（0.150.0。設計書6.25.13）。開いている話だけを、作品の
   * ［PDF出力］と同じ組み方で印刷用のファイルにしてブラウザで開く。合本ならカーソルの
   * 行の話だけ（`line` は1始まり）。**繋ぐのは `extension.ts` だけ**（作品の引き方と
   * ブラウザ版の断り方があちらにある）
   */
  exportEpisodePdf?: (document: vscode.TextDocument, line: number) => Promise<void>;
  /**
   * この話の単話プロットを右の列に開く（設計書6.36。作者の依頼、2026-09-23
   * 「エディターから単話プロット参照したいです」）。
   *
   * **渡すのは原稿の場所・中身・カーソルの行。** どの話か（合本ならカーソルの
   * 行の話）と作品は繋ぎの側が決める。**繋ぐのは `extension.ts` だけ**
   * （シーンメモと同じ理由。ここから単話プロットの機能を直に読むと輪になる）。
   */
  openEpisodePlot?: (filePath: string, rawText: string, line: number) => Promise<void>;
  /**
   * ［補助］→［設定一括抽出］（この話だけの抽出。設計書6.17.2）。
   *
   * **渡すのは原稿の場所とカーソルの行だけ。** 作品と話は繋ぎの側がこの原稿から引く
   * （前面のタブから推し量らない。別の列の面を押した直後は、まだ前のタブが前面のことがある）。
   * 行が分からなければ undefined——1話目とみなすと、合本で違う話を AI へ送る。
   * **繋ぐのは `extension.ts` だけ**——命令はあちらにしか無い。
   */
  extractThisEpisode?: (filePath: string, line: number | undefined) => Promise<void>;
  /**
   * 原稿の画面が前面に来た（別の話へ移った）ことを外へ知らせる（設計書6.36）。
   *
   * **片方向である。** 受け手は、右に単話プロットが見えているときだけ
   * その話のものへ切り替える。見えていなければ何もしない。
   */
  onManuscriptShown?: (filePath: string, rawText: string, line: number) => void;
  /**
   * カーソルが動いたことを外へ知らせる（設計書6.40.4）。
   *
   * **片方向である。** パネルは受けていちばん近い付箋を光らせるだけで、
   * こちらの本文を動かすのは、パネルの行が押されたときだけ。
   */
  onCaretMoved?: (filePath: string, line: number) => void;
  /**
   * その本文が、いま前にある本文か（設計書6.40.4。決まりは `core/frontText.ts`）。
   *
   * 「最後のカーソル」を、裏に回った面から遅れて届いた知らせで上書きしないために使う。
   * 無ければ今までどおり、届いた知らせを全部覚える。
   */
  isFromFrontText?: (filePath: string) => boolean;
  /**
   * 読み上げに使う声の名前（設計書6.42）。
   *
   * **端末に覚える**（`globalState`）。どの声が入っているかは端末ごとに
   * 違うので、作品フォルダーへ書くと同期先で存在しない声を指す。
   * 省略できる形にしてあるのは、この画面が読み上げ無しでも成り立つため。
   */
  readAloudVoice?: () => string | undefined;
  /** 原稿の画面の見た目の、作品の種類ごとの覚え（設計書6.25.5） */
  kindAppearance?: KindAppearanceStore;
  /** 校正の波線を出すか（［表示］の入り切り。端末に覚える。無ければ出す。設計書6.25.15） */
  findingLinesShown?: () => boolean;
  saveFindingLinesShown?: (shown: boolean) => Promise<void>;
  /** 選ばれた声を覚える */
  saveReadAloudVoice?: (name: string) => Promise<void>;
  /** ［声］の選択（OSの声・AivisSpeech・VOICEVOX。端末に覚える。設計書6.42.3） */
  readAloudEngine?: () => ReadAloudEngineChoice;
  saveReadAloudEngine?: (choice: ReadAloudEngineChoice) => Promise<void>;
  /**
   * 人物の声で朗読する（AivisSpeech／VOICEVOX。設計書6.42.3）。
   *
   * **繋ぐのは `extension.ts` だけ**（読みの辞書と同じ理由——原稿エディタに
   * AIの登録簿を抱えさせない）。省略できる形にしてあるのは、この画面が
   * OSの声だけでも読み上げられるため。
   */
  voiceReading?: VoiceReadingDeps;
  /**
   * 読み上げの読みの辞書（設計書6.42.1）。
   *
   * **繋ぐのは `extension.ts` だけ。** ここからAIの機能を直に読み込むと、
   * 原稿エディタがAIの登録簿を抱えることになる（口述の整文と同じ理由）。
   * 省略できる形にしてあるのは、この画面が辞書なしでも読み上げられるため。
   * 作品に属さない原稿では、どれも何もしない（辞書の置き場が無い）。
   */
  readingDictionary?: {
    /** 読み上げに当てる範囲と、一覧の様子（失敗しても投げない） */
    summary(filePath: string, text: string): Promise<ReadingDictionaryView>;
    /** AIで作る（作り直す） */
    run(filePath: string, text: string): Promise<void>;
    /** 一覧を見る・直す・消す */
    manage(filePath: string, text: string): Promise<void>;
  };
  /**
   * 設定資料の名前の読み（設計書6.42.2）。
   *
   * **繋ぐのは `extension.ts` だけ**（読みの辞書と同じ理由）。省略できる形に
   * してあるのは、この画面が名前の読みなしでも読み上げられるため。
   * 作品に属さない原稿では、どれも何もしない。
   */
  nameReadings?: {
    /** 読み上げに当てる、名前の読みの範囲（設定資料の読み、無ければIMEで打った読み） */
    spans(filePath: string, text: string): Promise<ReadingSpan[]>;
    /**
     * 変換1回ぶんを控えへ足し、裁定どおりに設定資料の読みを埋める。名前以外の語は
     * 読みの辞書への提案として控える（失敗しても投げない）
     */
    record(
      filePath: string,
      kana: string,
      committed: string,
      previous?: { kana: string; committed: string },
      before?: string
    ): Promise<void>;
  };
  /**
   * ウィンドウの再読み込みをまたいで「この原稿の、この行へ飛ぶ」を覚える所
   * （`workspaceState`。設計書6.25.11）。**作業場ごと**にする——再読み込みは
   * 同じ作業場を開き直すので、別のウィンドウの原稿へ飛ばないようにする。
   * 省略できる形にしてあるのは、この画面が覚えなしでも成り立つため。
   * 渡すのは守りで包んだ口（`verifiedState`。設計書5.7.8）
   */
  reloadJumps?: {
    get(key: string): unknown;
    update(key: string, value: unknown): PromiseLike<void>;
  };
  /**
   * 読み取り専用の原稿に打った字の控えを置く所（`workspaceState`。作者の裁定、
   * 2026-10-15 23時。設計書6.25.9）。タブを閉じると画面の控えは消えるので、
   * 次に同じ原稿を開いたときに帯の［戻す］で取り戻せるよう、こちらにも置く。
   * **作業場ごと**にする——原稿は作業場の中で開き直すのがふつうで、別の窓に
   * 開いている同じ作品の画面へ、こちらの控えを出さない。
   * 省略できる形にしてあるのは、この画面が覚えなしでも成り立つため。
   * 渡すのは守りで包んだ口（`verifiedState`。設計書5.7.8）
   */
  readonlyRescues?: {
    get(key: string): unknown;
    update(key: string, value: unknown): PromiseLike<void>;
  };
  /**
   * 原稿（note）の面で、作者が自分で保存した（Ctrl+S・［保存］）。記事の題をファイル名へ
   * 反映するかを訊く入口（設計書6.69）。待たせないように、受けた側で続きを走らせる
   */
  noteSavedByAuthor?(document: vscode.TextDocument): void;
  /**
   * 上の1行の［保存・同期］（作者の決定 2026-12-28。設計書6.124.4）。**繋ぐのは `extension.ts`
   * だけ**——同期の部品は git の子プロセスを読むので、ここから読み込むとブラウザ版で落ちる。
   * 省けば［保存］だけ
   */
  syncTarget?: {
    /** この原稿の作品に同期先があるか（持っている控えを読むだけ） */
    has(filePath: string): boolean;
    /** 同期の状態・登録・送り先が替わったかもしれない */
    onDidChange(listener: () => void): vscode.Disposable;
    /** この原稿の作品の置き場だけを同期する。答えは待たない */
    sync(filePath: string): void;
  };
  /**
   * ［表示］の「note の画面で書く」「ふつうの原稿の画面で書く」（設計書6.69）。`toNote` は
   * 原稿（note）へ替えるか。**繋ぐのは `extension.ts` だけ**（替える側がこの画面の部品を読むので輪になる）
   */
  switchNoteFace?(filePath: string, toNote: boolean): Promise<void>;
}

/** 読み取り専用の原稿の控えを置く覚え（作業場の覚えを `verifiedState` で包んだもの） */
export type ReadonlyRescueMemento = NonNullable<ManuscriptEditorDeps["readonlyRescues"]>;

/**
 * 読み取り専用の原稿の控えを書く（変わったときだけ）。
 * **書く口はここ1か所**（`mementoWrites.test.ts` が数える。設計書5.7.8）——原稿エディターと、
 * 素のエディターで校閲中の話に打った字を戻すところ（`editorLockRevert.ts`。0.141.1）の両方がここを通る。
 * 書けなくても打鍵の流れは止めない。記録だけ残す
 */
export async function writeReadonlyRescueStore(
  store: ReadonlyRescueMemento | undefined,
  write: ReadonlyRescueWrite
): Promise<void> {
  if (!write.changed || !store) return;
  const value: ReadonlyRescueStore | undefined = write.value;
  try {
    await store.update(MANUSCRIPT_READONLY_RESCUE_STATE_KEY, value);
  } catch (error) {
    logLine(
      `原稿エディタ：読み取り専用の原稿の控えを作業場の覚えへ書けませんでした：${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

/** 素のエディターの打った字を、原稿エディターと同じ控えへ回す（`editorLockRevert.ts`） */
export async function rescueTypedText(
  store: ReadonlyRescueMemento | undefined,
  location: vscode.Uri,
  text: string,
  base: string,
  now: number = Date.now()
): Promise<void> {
  if (!store) return;
  const key = manuscriptLedgerKey(location);
  await writeReadonlyRescueStore(
    store,
    putReadonlyRescue(
      store.get(MANUSCRIPT_READONLY_RESCUE_STATE_KEY),
      makeReadonlyRescue(key, text, base, now),
      now
    )
  );
}

export class ManuscriptEditorProvider
  implements vscode.CustomTextEditorProvider
{
  constructor(
    private readonly deps: ManuscriptEditorDeps,
    /**
     * この入口の向き。
     *
     * **縦書きの入口は設定に従う。** `manuscriptEditor.vertical` は
     * 0.19.0からある設定で、既定は縦。**必ず縦に決め打つと、その設定が
     * 黙って無視される**（横で書く人が設定していたら、その指定が消える）。
     */
    private readonly orientation: ManuscriptOrientation = "setting",
    /** 開き直すときに使う入口のID（「最新話を書く」で同じ向きを保つ） */
    private readonly viewType: string = MANUSCRIPT_EDITOR_VIEW_TYPE
  ) {
    // 画面の外の関数（モジュールの関数）も、同じ引き方で記録の書き先を決める
    setManuscriptLogWorkOf((filePath) => deps.workOf(filePath));
  }

  /**
   * つながりの切れた画面を閉じる前に、本文のコピーを頼んだ原稿の鍵
   * （`askDisconnectedReveal`）。次に同じ原稿へ飛ぶとき「コピーした」と答えられる
   */
  private readonly copyAskedKeys = new Set<string>();

  /**
   * 画面ごとに、最後に数えた字数（`sendCount`）。同じ本文を二度数えないための覚え。
   * 画面を閉じれば一緒に消える（WeakMap）
   */
  private readonly lastCounts = new WeakMap<
    vscode.WebviewPanel,
    { input: CountInput; value: number; measure: string | undefined }
  >();

  /**
   * 再読み込みをまたぐ「この行へ飛ぶ」を書く（undefined で消す）。
   * **書く口はここ1か所**（`mementoWrites.test.ts` が数える。設計書5.7.8）
   */
  private async writeReloadJump(
    value: ManuscriptReloadJump | undefined
  ): Promise<void> {
    await this.deps.reloadJumps?.update(MANUSCRIPT_RELOAD_JUMP_STATE_KEY, value);
  }

  /** 読み取り専用の原稿の控えを、いま覚えにある値で読む（無ければ undefined） */
  private readReadonlyRescues(): unknown {
    return this.deps.readonlyRescues?.get(MANUSCRIPT_READONLY_RESCUE_STATE_KEY);
  }

  /**
   * 読み取り専用の原稿の控えを書く（変わったときだけ）。
   * **書く口はここ1か所**（`mementoWrites.test.ts` が数える。設計書5.7.8）。
   * 書けなくても打鍵の流れは止めない（画面の控えは残っている）。記録だけ残す
   */
  private async writeReadonlyRescues(write: ReadonlyRescueWrite): Promise<void> {
    await writeReadonlyRescueStore(this.deps.readonlyRescues, write);
  }

  /**
   * 開いた本文の作品の種類（設計書6.70・6.109）。**引けなければ undefined。**
   *
   * 作品を探す道は、用語索引と同じもの（`indexFor`）を通す。**別の探し方を
   * 増やさない**——同じファイルに対して「色が付く作品」と「組み方を決める
   * 作品」が食い違うと、原因の分からない見た目の違いになる。
   */
  private async kindOfDocument(
    document: vscode.TextDocument
  ): Promise<WorkKindKey | undefined> {
    try {
      const found = await this.deps.highlighter.indexFor(fromUri(document.uri));
      return found ? await kindOf(found.work) : undefined;
    } catch {
      // 索引を作れない作品（設定資料が壊れている等）でも、原稿は開ける
      return undefined;
    }
  }

  /**
   * 開いた本文の作品の、設定資料の人物の呼び名（脚本の面の役名の候補。設計書6.70.3）。
   *
   * 用語の色と同じ索引（`indexFor`）から引く——人物の読み方を2つに増やさない。
   * **モブは入らない**（索引がモブを載せないため。役名の候補が数十人の通行人で埋まらない）。
   * 引けなければ空（本文の確かな台詞の役名だけが候補になる）
   */
  private async characterNamesOf(document: vscode.TextDocument): Promise<string[]> {
    try {
      const found = await this.deps.highlighter.indexFor(fromUri(document.uri));
      if (!found) return [];
      return characterNamesIn(found.index);
    } catch {
      return [];
    }
  }

  /**
   * 開いた本文の作品のメモの印を読み、覚えに入れる（設計書6.40.8）。
   *
   * **設定が壊れていても原稿は開ける**（画面の色分けと字数の表示だけの話）。そのときは
   * 既定の印で見せ、理由はログに残す。投稿・書き出し・AI の入口は、それぞれが読み直して
   * 止まる（ここで黙って既定にしても、外へ出るものには効かない）
   */
  private async loadMemoMarkers(document: vscode.TextDocument): Promise<void> {
    try {
      const found = await this.deps.highlighter.indexFor(fromUri(document.uri));
      if (found) await readMemoMarkers(found.work);
    } catch (error) {
      logForFile(
        fromUri(document.uri),
        `原稿エディタ：メモの印を読めませんでした（既定の // で表示します）：${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  }

  async resolveCustomTextEditor(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    // つながりに来たことを、最初の await より前に記録する（`watchDisconnectedManuscripts`）
    resolvedManuscriptKeys.add(manuscriptLedgerKey(document.uri));
    // 作者が「エディターを再度開く」で選んだ画面かは、来た時点の控えで見分ける。これも最初の await より前に
    let arrival: FaceArrival | undefined = faceArrived(manuscriptLedgerKey(document.uri), this.viewType);
    // 下の待ちの間に閉じられることがある（名前が変わって VS Code が移した画面を、製品がすぐ閉じる）
    let closedEarly = false;
    const closing = panel.onDidDispose(() => {
      closedEarly = true;
    });
    /*
      **note の面は、作品フォルダーの中の画像を読めるようにする**（入口「原稿（note）」。
      設計書6.69）。読める場所は作品フォルダーだけに絞る（原稿に書いた道ひとつで、手元の
      どのファイルでも画面に出せる形にしない）。作品の外の原稿では何も読ませない。
      ほかの入口はこれまでどおり
    */
    const noteSurface = this.viewType === MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE;
    const noteWorkFolder = noteSurface
      ? this.deps.workOf(fromUri(document.uri))?.folderPath
      : undefined;
    panel.webview.options = noteSurface
      ? {
          enableScripts: true,
          localResourceRoots: noteWorkFolder ? [paths.toUri(noteWorkFolder)] : [],
        }
      : { enableScripts: true };
    /*
      **作品の種類は、画面を組み立てる前に決める**（設計書6.70・6.109）。台本は
      柱・ト書き・台詞を組み分けるので、あとから知らせる形にすると
      開いた直後だけ小説の組み方で出て、1拍おいて組み直ることになる。

      引けなければ undefined＝これまでどおりの画面（作品の外のファイルでも、
      開けなくなってはいけない）。字数の目安（台本の分数など）も同じ種類で出す
      ——開いている間に種類を変えても、組み方と目安が別々の種類を指さない。
    */
    const kind = await this.kindOfDocument(document);
    /*
      **脚本の面は、入口で決まる**（入口「原稿（脚本）」。設計書6.70.3）。組み方は台本のもの
      にする——台本以外の作品をこの入口で開いたときも、作者が脚本として書くと選んだので
      柱・ト書き・台詞で組む（字数の目安の種類は作品の種類のまま。measureKind）
    */
    const scriptSurface = this.viewType === MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE;
    // 作品のメモの印を読んでおく（以後は `memoMarkersOf` が覚えを引く。設計書6.40.8）
    await this.loadMemoMarkers(document);
    /** この作品で作者が選んだ画面（設計書6.25.5）。変わったら `onRememberedFace` で届く */
    const faceWork = this.deps.workOf(fromUri(document.uri));
    let remembered: ManuscriptFace | undefined = faceWork && (await rememberedFaceOrUnset(faceWork));
    closing.dispose();
    if (closedEarly) return;
    /*
      **ここから、受け口と「閉じたら台帳から外す」を付け終わるまで `await` を挟まない**（設計書6.25.11）。挟むと、
      その間に閉じた画面が「開いている原稿」に残り、画面の最初の知らせも取りこぼす（1.40.0 の開発中に起きた）
    */
    panel.webview.html = buildManuscriptEditorHtml(
      createNonce(),
      panel.webview.cspSource,
      scriptSurface ? "script" : kind,
      // ブラウザ版では「PDF（この話）」を隠す（作品の［PDF出力］と同じ。設計書5.8.16）
      {
        canRunProcesses: canRunProcesses(),
        // 続くダッシュを詰めるのは Mac だけ（core/markFont.ts の tightenDashesFor。設計書6.34.5）。
        // 組み方は画面を組み立てた時点で決まり、開き直すまで変わらない
        tightenDashes: tightenDashesFor(
          hostPlatform(),
          vscode.workspace.getConfiguration("novelai").get<unknown>("manuscriptEditor.tightenDashes")
        ),
        // 脚本の面の印（上の列の台本の操作・役名の揃えと色・場面の札）。ほかの入口では付けない
        ...(scriptSurface ? { scriptSurface: true } : {}),
        // ［台本の書式への変換］は台本の作品だけ（ほかの種類の話をこの入口で開いたときは出さない。設計書6.70.4）
        ...(scriptSurface && kind === "script" && !isEditorMode() ? { scriptConvert: true } : {}),
        // note の面の印（上の列の記法のボタン・貼り付け後の画像・目次・カード。設計書6.69）
        ...(noteSurface ? { noteSurface: true } : {}),
      }
    );
    /*
      **カードの題名と絵の覚え**（note の面だけ。設定を切った人の画面では問い合わせない。
      noteCardHost.ts）。書く面も［貼り付け後］もこの1つを読み、画面を閉じれば一緒に消える
    */
    const noteCards = noteSurface
      ? new NoteCardHost({
          text: () => toLf(document.getText()),
          markers: () => memoMarkersOf(document),
          visible: () => panel.visible,
          log: (text) => void this.logForDocument(document, text),
          onInfo: () => sendCards(),
        })
      : undefined;
    /**
     * 題名か絵が取れた。**書く面へは本文を添えずにカードだけを送る**（打っている最中に本文の便を
     * 増やさない）。［貼り付け後］は組み直したものが要るので、開いているときだけ今までどおり送り直す
     */
    const sendCards = (): void => {
      if (!noteCards) return;
      if (notePreviewWanted) {
        void send().catch(() => undefined);
        return;
      }
      void Promise.resolve(
        panel.webview.postMessage({ type: "noteCards", ...noteCards.message(toLf(document.getText())) })
      ).catch(() => undefined);
    };
    /*
      **字数の目安を測る種類は、あとから読み直せるように別に持つ**
      （2026-09-25）。組み方（上の `kind`）は画面を組み立てた時点で決まり、
      開き直すまで変わらない。目安は数字を出し直すだけなので、種類を
      変えたらその場で新しい種類に合わせる（`refreshKind`）。
    */
    let measureKind = kind;
    /** 縦書・横書の画面だけに効く。note は横書きだけ、脚本の向きは種類の記録が持つ */
    const directionOfWork = (): boolean | undefined =>
      noteSurface || scriptSurface ? undefined : rememberedDirection(remembered, measureKind);
    /** 見た目の覚えに使う種類。脚本の面は、作品の種類によらず台本（組み方と同じ） */
    const appearanceKind = (): WorkKindKey | undefined => (scriptSurface ? "script" : measureKind);
    const appearanceOfKind = (): KindAppearance => {
      const now = appearanceKind();
      const kept = now ? (this.deps.kindAppearance?.of(now) ?? {}) : {};
      // note の面は横書きだけ
      return noteSurface ? { ...kept, vertical: undefined } : kept;
    };

    /**
     * 作者が「エディターを再度開く」で選んだ画面を、作品の記録にする（台帳 D0286）。
     *
     * **同じ話をほかの列にも並べて見ている間は、その面だけの選択**なので記録しない（台帳 D0075）
     */
    const rememberReopened = async (face: ManuscriptFace): Promise<void> => {
      const faces = openManuscripts.all(key);
      // 同じ列の面は、いま替えた元の画面（閉じかけで、まだ見えていることになっている）
      if (faces.some((one) => one !== entry && one.isShown() && one.panel.viewColumn !== panel.viewColumn)) {
        if (face === "vertical" || face === "horizontal") {
          pickFaceDirection(faces, entry);
          tellOwnDirection(key);
        }
        return;
      }
      /*
        台本の作品は、note を選んだときのほかは脚本で開く（`decidedViewTypeFor`）。note をやめたときだけ
        「脚本」に戻し、ふだんの縦書・横書への開き直しは、その場だけにする
      */
      const script = measureKind === "script" && face !== "note";
      if (script && remembered !== "note") return;
      const chosen = script ? "script" : face;
      let undoKind: (() => Promise<unknown> | undefined) | undefined;
      const kindNow = appearanceKind();
      if (kindNow && (chosen === "vertical" || chosen === "horizontal")) {
        // 同じ種類で最後に選んだ向き（台帳 D0290）。［元に戻す］で、こちらも前へ
        const before = this.deps.kindAppearance?.of(kindNow).vertical;
        await this.deps.kindAppearance?.save(kindNow, { vertical: chosen === "vertical" }, panel);
        undoKind = () => this.deps.kindAppearance?.save(kindNow, { vertical: before });
      }
      if (!faceWork) return;
      const result = await chooseManuscriptFace(faceWork, chosen, panel);
      if (result?.kind === "written") announceManuscriptFace(faceWork, chosen, result.before, undoKind);
    };

    /**
     * この原稿の記法（設計書6.12）。
     *
     * `.txt` は投稿サイトの形をそのまま保つ決まりなので、ルビも傍点も
     * `｜漢字《かんじ》` `《《強調》》` で書かれている。**記法のまま
     * 見せるのではなく、こちらで組んで見せる**（作者の依頼、2026-08-29
     * 「テキストファイルもルビなどを再現して、同様に表示できるように」）。
     *
     * ファイルの名前で決まるので、開いている間は変わらない。
     */
    const notation = notationModeFor(fromUri(document.uri));

    /**
     * 組んで書く面で写したときの、素のテキストの傍点の書き方（設計書6.12.8。
     * 作者の裁定、2026-09-25 朝）。**.md のときだけ効く**——.txt は書いてある
     * 投稿サイトの記法をそのまま載せる。
     *
     * **開いたときに1回だけ引く。** `send` は打つたびに走るので、そのたびに
     * 投稿状態の台帳を読まない。台帳を読めなくても止めない
     * （`registeredPostingSites` が空を返し、カクヨムの書き方になる）。
     */
    const copyEmphasis =
      notation === "curly"
        ? registeredPostingSites(
            this.deps.workOf(fromUri(document.uri))
          ).then(copyEmphasisFor)
        : Promise.resolve(copyEmphasisFor([]));

    /**
     * 「noteに貼ったときの見た目」の面が開いているか（設計書6.69）。
     *
     * 画面から届く知らせで切り替わる。**閉じているあいだは組まない。**
     */
    let notePreviewWanted = false;

    /**
     * 画面がいま使っている見た目（設計書6.25.5）。
     *
     * 変わるたびに画面から届く。前後の話へ移るときに持って行く。
     */
    let appearanceNow: ManuscriptAppearance | undefined;
    /**
     * 最初の `update` に添える、この原稿を開くときの見た目。
     *
     * **添えるのは1回だけ。** 送るたびに添えると、作者がそのあと変えた
     * 大きさや向きを、打鍵のたびに送り返す値が押し戻してしまう。
     */
    let initialAppearance: ManuscriptAppearance | undefined;
    /**
     * ［開き直す］で前の画面から預かった控え（設計書6.25.9）。
     * 最初の `update` に1回だけ添える。
     */
    let carriedRescue: ManuscriptRescue[] | undefined;
    /**
     * 画面の便の「元の本文」の控え帳（設計書6.25.9。作者の裁定「塞ぐ」、2026-10-04）。
     * 画面へ送った本文と、当て終えた画面の本文を覚える。本体の変更が画面へ
     * 届く前に打たれた便を、その変更を戻さずに当て直すために使う
     */
    const ledger: ScreenEditLedger = createScreenEditLedger();
    /*
      **この画面の便を何番まで裁き終えたか**（設計書6.25.9。2026-11-02）。当てた・
      重なって控えへ回した・入らなかったのどれでも進める。画面へ本文を送るとき、
      本文と一緒に読んで添える（handledSeq）。画面はこれより新しい便を送っていれば、
      その本文は打った字を知らないと分かり、描き直しに使わない。
      **当てた便では、当て終えてから進める**——先に進めると「番号は新しいのに
      本文は打つ前」の便ができ、画面が打つ前の本文で描き直す（直したかった形そのもの）
    */
    let handledSeq = 0;
    /**
     * 画面の番号の数え方。画面だけが読み込み直すと番号は1から始まり直すので、本体の中では
     * 通しの番号に直して比べる（core/pageSeq.ts。`handledSeq`・便・保存の待ちは、どれも通しの番号）
     */
    const pageSeq = createPageSeq();
    /** 最後に画面へ送った本文に添えた handledSeq（裁く前の本文を送ったかを見る） */
    let handledSeqSent = 0;
    const markHandled = (item: SentEdit): void => {
      if (typeof item.seq === "number" && item.seq > handledSeq) handledSeq = item.seq;
    };

    /*
      note の面の書く面の画像（見たまま。設計書6.69「書く面の見たまま編集」）。在り処ごとの答えを覚えておき、
      **打つたびにファイルを確かめない**（在るものは覚えたまま、無かったものは少し置いて確かめ直す）
    */
    const noteImageCache = new Map<string, NoteImageSeen>();
    // 保存したが本文に入ったと分からない画像（画面が閉じたら置き場所を知らせる。設計書6.69「画像を入れる口」）
    const noteImagesLeft = new NoteImagesLeft(tellNoteImagesLeft);
    // 書く面の扉絵の枠の絵（設計書6.69。noteCoverMemo）
    const noteCover = noteCoverMemo(() =>
      noteCoverViewUri({
        work: this.deps.workOf(fromUri(document.uri)),
        episodePath: fromUri(document.uri),
        toWebview: (location) => panel.webview.asWebviewUri(location),
        log: (text) => void this.logForDocument(document, text),
      })
    );

    // note の面の［貼り付け後］の足し（画像・カード。noteSurfaceExtras）
    const noteSurfaceExtras = () => noteSurfaceExtrasFor(document, panel, noteWorkFolder, noteCards);

    /**
     * ［表示］の「note の画面で書く」を出すか（note の面では、戻すボタンがいつも在る）。
     * 打つたびに作品の設定を読まないように覚え、種類か印が変わったら読み直す（`refreshKind`）
     */
    let noteFaceOffer: boolean | undefined;
    const readNoteFaceOffer = async (): Promise<boolean> => {
      const filePath = fromUri(document.uri);
      const work = noteSurface ? undefined : this.deps.workOf(filePath);
      if (!work) return false;
      return offersNoteFace({
        filePath,
        folderPath: work.folderPath,
        noteWork: await noteWorkOrUnset(work),
        format: await readWorkFormat(work),
        kind: await kindOf(work),
      });
    };

    const send = async (): Promise<void> => {
      const found = await this.deps.highlighter.indexFor(
        fromUri(document.uri)
      );
      const index = found?.index;
      /*
        **この原稿はSNS記事か**（設計書6.69）。形式の在り処はプロットの
        「形式」の節ひとつ（`core/workFormatStore.ts`。読んだ結果は
        向こうが覚えているので、打つたびにファイルを読むことにはならない）。
        作品を引けなければ `undefined` を渡し、判定はファイル名へ落ちる。
      */
      const format = found ? await readWorkFormat(found.work) : undefined;
      // note の入口で開いた原稿は、作品の形式に関わらず note の組み方（設計書6.69）
      const noteLike = noteSurface || isNoteStyleTarget(fromUri(document.uri), format);
      noteFaceOffer ??= await readNoteFaceOffer();
      const emphasis = await copyEmphasis;
      /*
        note の面の［貼り付け後］の足し（画像・カード）。**開いているあいだだけ**用意する。
        画像は在るかを確かめてから画面の場所へ（無いファイルを画面に頼ませない）。
        ここも本文を読む前に済ませる（下の「本文は、待ちが全部済んでから読む」）
      */
      const noteExtras =
        noteSurface && notePreviewWanted ? await noteSurfaceExtras() : undefined;
      // 書く面の画像の行に出す画像（作品フォルダーの中に在るものだけ。本文を読む前に済ませる）
      const noteImages = noteSurface
        ? await noteImageUrisFor(document, panel, noteWorkFolder, noteImageCache)
        : undefined;
      const coverUri = noteSurface ? await noteCover.now() : undefined;
      /*
        **本文は、待ちが全部済んでから読む**（ノートPCの観測、2026-09-30）。
        先頭で読んでいたときは、先の便が上の待ちで遅れて後の便に追い越され、
        画面へ1字古い本文が遅れて届いた。画面はそれを外からの変更と見て組み直し、
        カーソルがずれ、「！」」が「」！」と入った。読んでから postMessage まで
        待ちを挟まなければ、あとから届く便ほど本文が新しい。

        **画面へはLF区切りで渡す**（core/eolSpace.ts）。textareaは値を
        LFへ正規化するので、CRLFのまま渡すと本文・用語の位置・組んで書く面の
        安全弁がすべて1行ごとに1文字ずつずれる（実際にずれていた）
      */
      const text = toLf(document.getText());
      // 本文と同じ瞬間に読む（間に待ちを挟むと、番号と本文が食い違う）
      const textHandledSeq = handledSeq;
      handledSeqSent = textHandledSeq;
      // 画面はこの本文を取り込めば、次の便の元にする（指紋で送ってくる）
      ledger.rememberSent(text);
      await panel.webview.postMessage({
        type: "update",
        text,
        // 送る瞬間に前にいるか（裏にいれば、画面は本文へ焦点を入れない）
        front: isInFront(panel),
        // この本文が、画面の便を何番まで含んでいるか（上の handledSeq）
        handledSeq: pageSeq.toPage(textHandledSeq),
        // note風の組版と、切り替えボタンの出し入れ（設計書6.69）
        noteLike,
        // ［表示］の画面の切り替え：note の面では戻すボタン、ほかの面では出す作品だけ
        noteFace: noteSurface ? "plain" : noteFaceOffer ? "note" : "none",
        // 書く面の画像の行の画像（note の面だけ。在り処 → 画面の場所）
        ...(noteImages ? { noteImages } : {}),
        // URL だけの行のカードの字と、まだ送っていない絵（note の面だけ。設計書6.69「書く面のカード」）
        ...(noteCards ? noteCards.message(text) : {}),
        // 書く面の扉絵の枠と題の欄（note の面だけ。題の欄の手がかりは本文から決まる。設計書6.69）
        ...(coverUri !== undefined
          ? { noteCover: coverUri, noteTitle: noteTitleSlotOf(text, fromUri(document.uri)) }
          : {}),
        // 書式のキーを受けるか（note の面だけ。設定「キーの優先」。設計書6.69「書式のキー」）
        ...(noteSurface ? { noteKeyPriority: noteKeyPriorityNow() } : {}),
        // 編集者モードか（右クリックに「直しを提案する」を出す。設計書5.6.1.1）。
        // モードは途中で切り替わるので、便のたびに添える
        editorMode: isEditorMode(),
        /*
          「noteに貼ったときの見た目」。**開いているあいだだけ組む**
          （閉じている面のために本文ぜんたいを組む理由が無い）。
        */
        ...(noteLike && notePreviewWanted
          ? {
              notePreview: renderNotePreview(
                text,
                memoMarkersOf(document),
                noteExtras?.surface()
              ),
            }
          : {}),
        // **組んで書く面も、この記法で組む**（画面側に写しを持たせない）
        notation,
        // 写したときの傍点の書き方（素のテキストの側。設計書6.12.8）
        copyEmphasis: emphasis,
        /*
          **組み上がりのHTMLはもう送らない**（0.25.2）。
          送り先だった「読む」面・「並べる」面は、0.24.14で切り替えの
          ボタンが無くなった時点から**開く道が無く**、画面側は届いたHTMLを
          溜めるだけになっていた。4万字の本文では段落が千を超えるので、
          打つたびにそれを組んでいたことになる。
        */
        // **打つ面に重ねる用語の色**（設計書6.25.6）。
        // 打つ面は textarea なので、中の一部だけを飾れない。
        // 同じ本文を重ねて、用語のところだけ色を付ける（それ以外は透明）
        marks: renderTermMarks(text, index, memoMarkersOf(document)),
        // その作品のメモの印（設計書6.40.8）。組んで書く面が付箋の行を見分けるのに使う
        memoMarkers: memoMarkersOf(document),
        // 右クリックで「どの用語の上か」を知るために使う。
        // textarea の中に要素は無いので、当たり判定を要素で取れない
        terms: collectTermSpans(text, index),
        // 校正の波線（設計書6.25.15）。控えから位置を決めるだけで、ここでは待たない
        findingLines: { shown: findingLinesShown(), lines: findingLines.linesFor(text) },
        hasTerms: (index?.size ?? 0) > 0,
        // **色分けの凡例は送らない**（作者の指示、2026-08-28
        // 「文字の色分け説明は不要です」）。色の意味は設定資料パネルの
        // タブが同じ色で示す
        colors: colorsFor(),
        ...readAppearance(appearanceOfKind().fontFamily),
        // **開くときの見た目は、こちらが決めて渡す**（設計書6.25.5）。
        // 前の話から持って来た値・入口の向き・設定の既定を突き合わせるのは
        // core/manuscriptAppearance.ts の仕事で、画面は受け取って当てるだけ
        ...(initialAppearance ? { initialAppearance } : {}),
        // 読み上げの声は設定ではなく**端末の覚え**なので、deps から取る
        // （設計書6.42）。覚えていなければ画面が最初の声を選ぶ
        readAloudVoice: this.deps.readAloudVoice?.(),
        /*
          人物の声で読めるか（設計書6.42.3）。**使えない環境では、選択肢を
          消さずに押せなくして理由を出す**（ブラウザ版はこの PC のエンジンに届かない）
        */
        voiceEngine: this.deps.voiceReading
          ? this.deps.voiceReading.usable()
          : { ok: false, reason: "この画面では人物の声を使えません" },
        readAloudEngine: this.deps.readAloudEngine?.() ?? "os",
        /*
          **取り消し・やり直しで戻ったときだけ添える**（設計書6.25.8）。
          添えてあれば、画面は差分からカーソルをずらすのをやめ、
          ここへ置く。添えなければ今までどおり。
        */
        ...(undoCaret === undefined ? {} : { undoCaret }),
        /*
          **どの文書かを画面へ知らせる**（設計書6.25.9）。画面は原稿に
          入らなかった字を控えるときにこれを添え、開き直したときに同じ
          文書の控えだけを使う
        */
        docKey: key,
        ...(carriedRescue && carriedRescue.length > 0 ? { rescues: carriedRescue } : {}),
      });
      // 添えるのは最初の1回だけ（送り直すたびに当て直させない）
      initialAppearance = undefined;
      carriedRescue = undefined;
      undoCaret = undefined;
      // 本文が変わった・画面が見えた・設定が変わったときは、必ずここを通る（カードの問い合わせの間合い）
      noteCards?.look();
      await this.sendCount(panel, text, document, measureKind);
    };

    /**
     * 台帳へ載せる（誤字脱字の提案から、この画面へ飛べるようにする）。
     *
     * **`ready` を待ってから行を示す。** 開いた直後の画面へ送っても、
     * まだスクリプトが走っていないので捨てられる（設定資料パネルの
     * `whenReady` と同じ事情）。
     */
    let webviewReady = false;
    const findingLinesShown = (): boolean => this.deps.findingLinesShown?.() ?? true;
    /** 指摘だけが変わったときは、本文の便を増やさずに線だけを送る */
    const sendFindingLines = (): void => {
      // 動き出す前の画面には送らない（最初の本文の便に乗る）
      if (!webviewReady) return;
      const text = toLf(document.getText());
      void Promise.resolve(
        panel.webview.postMessage({
          type: "findingLines",
          text,
          shown: findingLinesShown(),
          lines: findingLines.linesFor(text),
        })
      ).catch(() => undefined);
    };
    const findingLines = new ManuscriptFindingLines({
      work: () => this.deps.workOf(fromUri(document.uri)),
      filePath: () => fromUri(document.uri),
      shown: findingLinesShown,
      changed: sendFindingLines,
    });
    panel.onDidDispose(() => findingLines.dispose());
    void findingLines.reload();
    let pendingReveal: { line: number; caret: RevealCaret } | undefined;
    /** 読み上げの列を頼まれたが、画面がまだ動き出していない（設計書6.42） */
    let pendingReading = false;
    /**
     * 人物の声で読む計画（設計書6.42.3）。**文ごとの声はこちらが持ち、画面は
     * 番号で音を頼むだけ**——画面から届く文字列やスタイルIDで合成しない
     */
    let voicePlan: { id: number; units: VoicePlanUnit[] } | undefined;
    /*
      **エンジンに届かなかったら、画面の真ん中に窓を出す**（2026-11-07 作者の実機確認：
      列の文だけでは「しばらくわかりませんでした。ポップアップさせてください」）。
      待たずに出す——受け口が窓の答えを待つと、ほかの頼み（保存など）が止まる
    */
    let engineDownAsking = false;
    const askUseOsVoice = (engine: VoiceEngineId): void => {
      if (engineDownAsking) return;
      engineDownAsking = true;
      /*
        窓にはどちらのエンジンかを入れる（0.146.0）。出す前に、もう片方のエンジンが動いているかを
        1回だけ短く問い合わせ、動いていれば［〇〇で読む］を足す（ノートPCの実機確認）。
        問い合わせが投げても窓は出す（今までの窓に戻すだけ）
      */
      const voiceReading = this.deps.voiceReading;
      void Promise.resolve(voiceReading?.otherEngineRunning?.(engine))
        .catch(() => undefined)
        .then((running) => {
          const prompt = voiceEngineDownPrompt("read", engine, running);
          const buttons = prompt.useOtherEngine
            ? [prompt.useOtherEngine, prompt.useOsVoice]
            : [prompt.useOsVoice];
          return Promise.resolve(
            vscode.window.showWarningMessage(prompt.message, { modal: true, detail: prompt.detail }, ...buttons)
          ).then(async (picked) => {
            if (picked !== undefined && picked === prompt.useOtherEngine && running) {
              // ［声］をそちらへ切り替えて覚え、いまの場所から読む（画面の voiceUseOtherEngine）
              await panel.webview.postMessage({ type: "useOtherEngine", engine: running.engine });
            } else if (picked === prompt.useOsVoice) {
              await panel.webview.postMessage({ type: "useOsVoice" });
            }
          });
        })
        .catch(() => undefined)
        .finally(() => {
          engineDownAsking = false;
        });
    };
    /*
      **待てる時間のうちに答えが来なかったら、届かないときとは別の窓**（0.147.1。ノートPCの実機確認：
      遅い PC で声づくりが30秒を超え、動いているエンジンに「繋がりませんでした」と出て止まった）。
      もう片方のエンジンへの問い合わせも［OSの声で読む］も付けない——エンジンは届いている見込みが
      あり、そちらを勧めるのは筋違い。窓は1つずつ（先読みの失敗が重なっても重ねない）。答えは待たない
    */
    let engineSlowAsking = false;
    const tellEngineSlow = (engine: VoiceEngineId): void => {
      if (engineSlowAsking) return;
      engineSlowAsking = true;
      const prompt = voiceEngineSlowPrompt("read", engine);
      void Promise.resolve(
        vscode.window.showWarningMessage(prompt.message, { modal: true, detail: prompt.detail })
      )
        .catch(() => undefined)
        .finally(() => {
          engineSlowAsking = false;
        });
    };
    let voicePlanSeq = 0;
    const revealLineNow = (line: number, caret: RevealCaret): void => {
      void panel.webview.postMessage({ type: "revealLine", line, caret });
    };
    const showReadingNow = (): void => {
      void panel.webview.postMessage({ type: "showReading" });
    };
    /** 前の話から持って来た見た目。画面が動き出す前に頼まれたら覚えておく */
    let pendingApply: ManuscriptAppearance | undefined;
    /** 画面が焦点を持っているか。知らせが来るまでは持っていないとみなす（今までどおり前に出す） */
    let paneFocused = false;
    const applyAppearanceNow = (next: ManuscriptAppearance): void => {
      void panel.webview.postMessage({ type: "applyAppearance", appearance: next });
    };
    /** この画面が前にいるかを、画面へ知らせる（裏の画面が焦点を取ると、前で打った字がこの話に入る） */
    const postFront = (): void => {
      void panel.webview.postMessage({ type: "front", on: isInFront(panel) });
    };
    /** 打つのを止めた返事を待っている頼み（番号 → 受け口） */
    const renameHeldWaiters = new Map<number, (held: { anchor: unknown } | undefined) => void>();
    let renameHoldSeq = 0;
    /** 名前を変えている間に届いた字を、行き先が決まるまで待たせる */
    const lateEdits = new RenameLateEdits();
    /** 止めている間に保存を押したか。名前が変わったら、新しい名前の原稿を保存する */
    let saveHeld = false;
    /** そのとき押したのが［保存・同期］か */
    let syncHeld = false;
    const saveMoved = async (to: string): Promise<vscode.TextDocument | undefined> => {
      // 待たせた字が新しい名前へ入ってから
      await appliedTracker.waitFor(pageSeq.latest(), SAVE_APPLY_WAIT_MS);
      return this.saveRenamed(to);
    };
    const postRename = async (message: { type: "renameHold"; id?: number; on: boolean }): Promise<void> => {
      try {
        await panel.webview.postMessage(message);
      } catch {
        // 閉じた画面。返事は来ないので、待ちの上限で「止められなかった」になる
      }
    };
    const key = manuscriptLedgerKey(document.uri);
    const entry: OpenManuscript = {
      panel,
      holdsFocus: () => paneFocused,
      takeFocus: () => void panel.webview.postMessage({ type: "takeFocus" }),
      revealLine: (line: number, caret: RevealCaret = "head"): void => {
        /*
          **飛んだ先を、こちらで「最後のカーソル」として覚える**（設計書6.40.4。
          画面の自動テスト `sceneMemoJumps.test.ts` で見つかった、2026-10-04）。
          画面のカーソルの知らせを待つと、2つの理由で古い起点が残る。
          ・画面は同じ行に居るあいだは知らせない（`lastCaretLine`）。前に一度
            知らせた行へ飛ばされると黙ったままで、［次へ］が前の話から数え直し、
            同じ行へ何度も戻された（4回目の［次へ］で止まった）
          ・開いたばかりの面の知らせは遅れて届く（2.5秒かかった例がある）
          飛ぶ先はここで決まっているので、知らせを待つ理由が無い。
          作者があとでカーソルを動かせば、その知らせで上書きされる
        */
        if (line > 0) {
          lastCaret = { filePath: fromUri(document.uri), line };
        }
        if (!webviewReady) {
          pendingReveal = { line, caret };
          return;
        }
        /*
          **本文の便が待っていたら、先に送ってから示す**（2026-10-03）。
          メモの行を足した直後（Ctrl+/）は、本文の便（scheduleSend の120ミリ秒）
          より先に「この行を示す」が画面へ着き、あとから着いた本文で組み直す
          ときに、カーソルが元の位置（字数で数えた所）へ戻されていた
        */
        if (sendTimer) {
          void sendNow().then(() => revealLineNow(line, caret));
          return;
        }
        revealLineNow(line, caret);
      },
      showReading: (): void => {
        if (!webviewReady) {
          pendingReading = true;
          return;
        }
        showReadingNow();
      },
      refreshCounts: (): void => {
        void this.sendFootCounts(panel, document);
      },
      refreshMemoMarkers: async (): Promise<void> => {
        await this.loadMemoMarkers(document);
        // 画面が動き出す前なら送らない（`ready` で最初の便と一緒に届く）
        if (!webviewReady) return;
        // 本文と一緒に新しい印を送る（組んで書く面の付箋の色と、打つ面の蛍光ペン）
        await send();
        await this.sendCount(panel, toLf(document.getText()), document, measureKind);
      },
      refreshKind: async (): Promise<void> => {
        measureKind = await this.kindOfDocument(document);
        const offered = noteFaceOffer;
        noteFaceOffer = await readNoteFaceOffer();
        if (webviewReady && offered !== undefined && offered !== noteFaceOffer) {
          void send().catch(() => undefined);
        }
        // 画面が動き出す前なら送らない（`ready` で最初の字数と一緒に届く）
        if (!webviewReady) return;
        await this.sendCount(
          panel,
          toLf(document.getText()),
          document,
          measureKind
        );
      },
      resendTerms: (): void => {
        /*
          画面が動き出す前なら送らない（`ready` で最初の便を送るとき、
          捨てたあとの控えから用語を引く）。`sendNow` ではなく `send` を
          直に呼ぶ——`sendNow` はこの台帳の札より後ろで定義していて、
          札を台帳へ載せた直後に呼ばれると、まだ使えない
        */
        if (!webviewReady) return;
        void send().catch(() => undefined);
      },
      resendFindingLines: sendFindingLines,
      document,
      appearance: (): ManuscriptAppearance | undefined => appearanceNow,
      ownDirection: false,
      isShown: () => {
        try {
          return panel.visible;
        } catch {
          // 閉じかけの面は読めないことがある。並べているとは数えない
          return false;
        }
      },
      applyAppearance: (next: ManuscriptAppearance): void => {
        // **`revealLine` と同じで、`ready` を待ってから送る**
        if (!webviewReady) {
          pendingApply = next;
          return;
        }
        applyAppearanceNow(next);
      },
      status: {} as ManuscriptEditorStatusState,
      settle: async (timeoutMs: number): Promise<ManuscriptSettle> => {
        // 画面が「届いていない」と知らせている（受け手を失った等）。待っても入らない
        if (entry.status.report?.unsent) return "unsent";
        if (pageSeq.latest() === 0) return "applied";
        /*
          「入れられなかった」（rejected）は、画面が見回りで送り直す。通れば
          見張りは「入った」へ戻るので、ここで止めても行き止まりにはならない。
          重なって画面の控え（［戻す］の帯）へ回した便は「入った」扱いで返る
          ——どちらを採るかは作者が帯で選ぶもので、同期では待たない
        */
        return appliedTracker.waitFor(pageSeq.latest(), timeoutMs);
      },
      rename: {
        lastEditAt: 0,
        lastSaveAskedAt: -Infinity,
        hold: (): Promise<{ anchor: unknown } | undefined> => {
          const id = ++renameHoldSeq;
          return new Promise((resolve) => {
            const timer = setTimeout(() => {
              renameHeldWaiters.delete(id);
              resolve(undefined);
            }, RENAME_HOLD_WAIT_MS);
            renameHeldWaiters.set(id, (held) => {
              clearTimeout(timer);
              renameHeldWaiters.delete(id);
              resolve(held);
            });
            void postRename({ type: "renameHold", id, on: true });
          });
        },
        release: (): void => void postRename({ type: "renameHold", on: false }),
        block: async (): Promise<boolean> => {
          lateEdits.hold(toLf(document.getText()));
          return (await entry.settle(RENAME_BLOCK_WAIT_MS)) === "applied";
        },
        settleMove: (to: string | undefined): void => {
          lateEdits.settle(to);
          // 変えなかったときは、画面が戻したところで頼み直す
          if (saveHeld && to !== undefined) {
            const sync = syncHeld;
            void saveMoved(to).then((saved) => {
              if (saved && sync && this.deps.syncTarget?.has(to)) this.deps.syncTarget.sync(to);
            });
          }
          saveHeld = false;
          syncHeld = false;
        },
      },
    };
    /*
      **同じ原稿の2枚目なら、記録に残す**（6.25.11）。2026-10-03 の実機では、
      何が2枚目を開いたのかを示す行が1つも無く、台帳から落ちた理由を
      追えなかった。2枚目そのものは止めない——縦と横を並べて見比べたい
      作者もいる。こちらの道（飛ぶ・読み上げ）が2枚目を作らないようにしてある。
      **タブの数でも見る**——拡張機能ホストを起動し直したあとは台帳が空で、
      切れた面の隣に同じ原稿の面がつながっても、台帳だけでは1枚目に見える
    */
    const already = openManuscripts.all(key).length;
    openManuscripts.add(key, entry);
    const faceNote = sameManuscriptFaceNote({
      ledgerFaces: already,
      tabColumns: manuscriptTabColumns(key),
      viewType: this.viewType,
      column: panel.viewColumn,
    });
    if (faceNote) {
      // 載せてから書く（ログの作品を引く await で、台帳に載るのを遅らせない）。
      // 書き先は作品へ向けてから書く（起動し直した直後は、まだどこへも向いていない）
      void this.logForDocument(document, faceNote);
    }
    // 窓の札に「受け持っている原稿エディター」が増えた
    fireManuscriptStatusChanged();
    panel.onDidDispose(() => {
      // **閉じた面だけを外す。** 鍵ごと消すと、同じ原稿のもう1枚が
      // 開いたまま台帳から落ちる（2026-10-03 の不具合）
      openManuscripts.remove(key, entry);
      // 画面の控えの印は消さない。窓を閉じるときもここを通ることがあり、消すと次に開いたときに戻せない
      // （残っても、読むのは同じ話のタブが2つあるときだけ）
      settleFaceDirections(openManuscripts.all(key));
      if (lastFrontPanel === panel) lastFrontPanel = undefined;
      fireManuscriptStatusChanged();
    });
    // 開いた瞬間に前へ出ている面は、前に出た知らせ（onDidChangeViewState）が
    // 来ないことがあるので、ここでも覚える
    try {
      if (panel.active) {
        lastFrontPanel = panel;
        fireFrontManuscriptChanged();
      }
    } catch {
      // 試験の代役など、active を読めない面では覚えない
    }

    const subscriptions: vscode.Disposable[] = [];
    /** 校閲中の帯の見張り（画面の ready で張る。閉じたら外す。設計書6.25.12） */
    let reviewLockWatch: { dispose(): void } | undefined;
    subscriptions.push(new vscode.Disposable(() => reviewLockWatch?.dispose()));
    // 閉じたら、待っていたカードの問い合わせも始めない
    if (noteCards) subscriptions.push(noteCards);
    subscriptions.push(new vscode.Disposable(() => noteImagesLeft.close()));
    // 製品の外で置き換えた・置いた・消した扉絵に気づいたら、枠の絵を出し直す（設計書6.69）
    if (noteSurface) {
      subscriptions.push(
        watchNoteCover({
          work: this.deps.workOf(fromUri(document.uri)),
          episodePath: fromUri(document.uri),
          log: (text) => void this.logForDocument(document, text),
          recheck: async () => {
            if (await noteCover.recheck()) await send();
          },
        })
      );
    }

    /**
     * 文書が変わるたびに送り直すが、**まとめてから送る**。
     *
     * 打った本文はこちらへ即座に届き、文書が変わり、その文書をまた
     * 画面へ送り返す。4万字の本文を1語ごとに組み立て直すと、
     * 打っている手が止まる（作者が実機で当たった「変換が途中で止まる」）。
     *
     * **打っている面は画面側が持っている**ので、少し遅れて届いても困らない。
     */
    let sendTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleSend = (): void => {
      if (sendTimer) clearTimeout(sendTimer);
      sendTimer = setTimeout(() => {
        sendTimer = undefined;
        void send();
      }, 120);
    };
    /**
     * 待っている便を取りやめ、いま送る（まとめて送る120ミリ秒を待てないとき）。
     * 失敗は握って返す（呼び出し側は続きの処理を止めない）
     */
    const sendNow = (): Promise<void> => {
      if (sendTimer) {
        clearTimeout(sendTimer);
        sendTimer = undefined;
      }
      return send().catch(() => undefined);
    };

    /**
     * 取り消し・やり直しで戻ったとき、カーソルを置く場所（LF空間の位置）。
     *
     * **取り消しは「外からの書き換え」ではない**（作者の実機報告、2026-09-15。
     * 設計書6.25.8）。画面は届いた本文と手元の本文の差を見て、
     * **共通部分より後ろのカーソルを増減分だけずらす**——別の窓で前に文字が
     * 足されたときは正しいが、**取り消しでは二重に動く**。
     *
     * 作者の言葉：「カーソルが復元する箇所より後ろでだけ起きています。
     * 復元で増えた文字数分、後ろにうごいている印象です」——これは
     * まさにその式（`at + delta`）そのものである。
     *
     * そこで、取り消し・やり直しのときだけ**置くべき位置を添えて送る**。
     * ふつうのエディタと同じで、**戻した箇所へカーソルが行く**のが正しい。
     */
    let undoCaret: number | undefined;

    /**
     * 文書に未保存があるかを画面へ知らせる（上の［保存］の字。設計書6.124.4）。
     *
     * **本文の便（120ミリ秒まとめて送る）には乗せない。** 打った字の返事（`editApplied`）より
     * あとに届くと、打った直後に一瞬「保存済み」と出る。`isDirty` だけで決めないのは、本体と
     * 食い違うことがあるため（core/documentDirty.ts）。同じ値は送り直さない
     */
    const docState = createDocStateReporter({
      isReady: () => webviewReady,
      isUnsaved: () => hasUnsavedEdits(document),
      post: (unsaved) => {
        try {
          void Promise.resolve(panel.webview.postMessage({ type: "docState", unsaved })).catch(() => undefined);
        } catch {
          // 閉じた画面へは送れない
        }
      },
    });
    try {
      // 保存のあと、タブの未保存の印は文書の印より遅れて下りる。見直さないと「保存」のまま残る
      subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(() => docState.report()));
    } catch {
      // タブを読めない環境（試験の代役など）では、文書の変更と保存の知らせだけで見る
    }
    /** 同期先があるかを画面へ知らせる（［保存］を［保存・同期］にするか。設計書6.124.4） */
    const syncTargetState = createFlagReporter({
      isReady: () => webviewReady,
      read: () => this.deps.syncTarget?.has(fromUri(document.uri)) ?? false,
      post: (has) => {
        try {
          void Promise.resolve(panel.webview.postMessage({ type: "syncTarget", has })).catch(() => undefined);
        } catch {
          // 閉じた画面へは送れない
        }
      },
    });
    if (this.deps.syncTarget) subscriptions.push(this.deps.syncTarget.onDidChange(() => syncTargetState.report()));
    /** 保存のあとに同期する約束（［保存・同期］を押したときだけ） */
    const syncAfterSave = createSyncAfterSave();
    /*
      外からの変更の記録は、**ひと続きの最初の1回だけ**書く（0.81.4）。
      同じ原稿を普通のエディタでも開いて打つと、1文字ごとに1行入っていた。
      5秒手が止まれば、ひと続きが終わったと見る
    */
    const externalChangeGate = createBurstGate(5000);

    subscriptions.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.toString() !== document.uri.toString()) return;
        docState.report();
        /*
          便の外で文書が変わった（傍点を外した・取り消し・外で書き換わって読み直した等）。
          便で当てた字の「保存されていない」はもう分からないので忘れる——覚えたままだと、
          取り消して保存済みの本文へ戻した文書を「打った字が入っていません」と言う
        */
        if (!selfEditing && event.contentChanges.length > 0) editNotTaken = false;
        /*
          **取り消し・やり直しは、外からの書き換えと分ける**（設計書6.25.8）。
          戻した箇所の**うしろの端**へカーソルを置く（ふつうのエディタと同じ）。
          複数の変更がまとまって届くので、**いちばん後ろの変更**を採る。
        */
        const undone =
          event.reason === vscode.TextDocumentChangeReason.Undo ||
          event.reason === vscode.TextDocumentChangeReason.Redo;
        if (undone && event.contentChanges.length > 0) {
          const last = event.contentChanges[event.contentChanges.length - 1];
          // **LF空間で数える**（画面へはLFで渡すため。core/eolSpace.ts）
          undoCaret = toLfOffset(
            document.getText(),
            last.rangeOffset + last.text.length
          );
          void this.logForDocument(
            document,
            `原稿エディタ：${event.reason === vscode.TextDocumentChangeReason.Undo ? "取り消し" : "やり直し"}で戻ったので、カーソルを戻した箇所（${undoCaret}文字目）へ置きます`
          );
        }
        // **外からの変更は、送った事実をログに残す**（実機確認 A-20）。
        // 画面が古いままという報告があり、こちらが送っていないのか、
        // 画面が捨てているのかを切り分ける手がかりが無かった。
        // 自分の applyEdit による変更は毎打鍵で起きるので残さない
        if (!selfEditing && !undone && event.contentChanges.length > 0) {
          // **普通のエディタで打っている間は、ひと続きの最初の1回だけ**（0.81.4）。
          // 前のひと続きで書かなかった回数を添える（黙って減らさない）
          const burst = externalChangeGate.hit(Date.now());
          if (burst) {
            void this.logForDocument(
              document,
              `原稿エディタ：${paths.basename(fromUri(document.uri))} が外で変わったので画面へ送り直します（${event.contentChanges.length}か所）` +
                (burst.skippedBefore > 0
                  ? `。前の続けざまの変更${burst.skippedBefore}回は記録を省きました`
                  : "")
            );
          }
        }
        scheduleSend();
      }),
      new vscode.Disposable(() => {
        if (sendTimer) clearTimeout(sendTimer);
      })
    );

    // 色はテーマで変わる（明るい配色と暗い配色で読める色が違う）。
    // 切り替わったら送り直す
    subscriptions.push(
      vscode.window.onDidChangeActiveColorTheme(() => {
        void send();
      })
    );

    // **見た目の設定を変えたら、その場で効かせる**（設計書6.25.3）。
    // 0.19.0の書体の設定は、変えても**開き直すまで効かなかった**。
    // 設定を直したのに何も起きなければ、作者は壊れていると受け取る
    subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        // 作者／編集者の切り替え（novelai.mode）も送り直す。右クリックの
        // 「直しを提案する」の出し入れは本文の便に乗っている（設計書5.6.1.1）
        // 変換中の線（設計書6.25.2）も同じ便に乗るので、変えたらその場で入力欄を切り替える
        if (
          !event.affectsConfiguration("novelai.manuscriptEditor") &&
          !event.affectsConfiguration("novelai.mode") &&
          !event.affectsConfiguration(COMPOSITION_LINE_SETTING) &&
          !(noteSurface && event.affectsConfiguration(NOTE_KEY_PRIORITY_SETTING)) &&
          !(noteSurface && event.affectsConfiguration(`novelai.${NOTE_CARD_FETCH_SETTING}`))
        ) {
          return;
        }
        void send();
      })
    );

    // 同じ種類の別の原稿で見た目を変えたら、開いているこの原稿もそろえる（設計書6.25.5）
    const following = this.deps.kindAppearance?.onDidChange((changed, source, change) => {
      if (changed !== appearanceKind() || !webviewReady) return;
      if (source !== panel && appearanceNow) {
        // note の面は横書きだけ。左右に並べた同じ話は、面ごとの向きのまま（台帳 D0075）
        const held = change.vertical !== undefined && holdFaceDirection(openManuscripts.all(key), entry);
        if (held) tellOwnDirection(key);
        // 画面を選んである作品は、ほかの作品で向きを替えても動かない（台帳 D0290）
        const next = followKindAppearance(appearanceNow, change, noteSurface || held || directionOfWork() !== undefined);
        if (next) applyAppearanceNow(next);
      }
      // 書体は、送るたびに添える（readAppearance）
      if (appearanceOfKind().fontFamily !== undefined) void send().catch(() => undefined);
    });
    if (following) subscriptions.push(following);

    /*
      同じ作品で画面を選んだ（ほかの話・もう1台・［元に戻す］）。縦書・横書はその場でそろえる。**note・脚本との
      行き来は、次に開いたときから**——打っている面を閉じない
    */
    subscriptions.push(
      onRememberedFace((work, face, source) => {
        if (work.id !== faceWork?.id || face === remembered) return;
        remembered = face;
        // 「note の画面で書く」を出すかも、次の便で決め直す
        noteFaceOffer = undefined;
        if (source === panel || !webviewReady || !appearanceNow || noteSurface || scriptSurface) return;
        if (face === "note" || face === "script") return;
        const vertical = directionOfWork() ?? appearanceOfKind().vertical;
        if (vertical === undefined || vertical === appearanceNow.vertical) return;
        if (holdFaceDirection(openManuscripts.all(key), entry)) {
          tellOwnDirection(key);
          return;
        }
        applyAppearanceNow({ ...appearanceNow, vertical });
      })
    );

    /**
     * **このファイルそのものを見張る**（設計書6.25.7、実機確認 A-20）。
     *
     * 本文が外から書き換わったとき（ルビの適用・AIの反映・別の窓・
     * Git の復元）、VS Code は開いている文書を読み直し、その変更が
     * `onDidChangeTextDocument` で届いて画面へ送り直される——はずだが、
     * **ワークスペースの外にある本文は、タブが裏に回っていると読み直されない**
     * （本物の VS Code 1.90 で測った、2026-09-07。ワークスペースの中なら
     * 裏でも読み直される）。ファイル1本ぶんの監視を張るだけで、VS Code は
     * 外の本文も読み直すようになる（同じ実験で確認）。
     *
     * 監視の知らせそのものは使わない。読み直しは VS Code に任せ、
     * こちらは少し待ってから「本当に読み直されたか」を見て、
     * 読み直されていなければログに残す（原因を追う手がかり）。
     */
    try {
      const filePath = fromUri(document.uri);
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(
          paths.toUri(paths.dirname(filePath)),
          paths.basename(filePath)
        )
      );
      let verifyTimer: ReturnType<typeof setTimeout> | undefined;
      const scheduleVerify = () => {
        if (verifyTimer) clearTimeout(verifyTimer);
        verifyTimer = setTimeout(() => {
          verifyTimer = undefined;
          void this.verifyReloaded(document);
        }, 1500);
      };
      watcher.onDidChange(scheduleVerify);
      watcher.onDidCreate(scheduleVerify);
      subscriptions.push(
        watcher,
        new vscode.Disposable(() => {
          if (verifyTimer) clearTimeout(verifyTimer);
        })
      );
    } catch {
      // 監視を張れない環境（古い VS Code・試験の代役）では、これまでどおり
      // VS Code の読み直しだけに頼る
    }

    // **表示に戻ったら送り直す。** 裏に回っているあいだに届いた変更を
    // 画面が取りこぼしていても、見えた瞬間に文書の中身へ揃う
    subscriptions.push(
      panel.onDidChangeViewState((event) => {
        postFront();
        // 裏にいる間に扉絵が置き換わっていても、見えた瞬間に新しい絵で出す
        if (event.webviewPanel.visible) noteCover.forget();
        if (event.webviewPanel.visible) {
          void send();
          // 裏にいる間に、もう1台や MCP が指摘を足した・片づけたかもしれない
          void findingLines.reload();
          docState.resend();
          syncTargetState.resend();
          /*
            **字数（作品の合計・今日・一言）も測り直す**（2026-09-25）。
            裏にいたあいだに別の話の保存で目標に届いても、この画面の一言は
            開いたときのままだった（第1話には出て第2話には出なかった）。
            日が替わったあとの古い一言もここで消える
          */
          void this.sendFootCounts(panel, document);
        }
        // 前面に来た＝この話を書き始めた。右に単話プロットが見えていれば、
        // この話のものへ切り替えてもらう（設計書6.36。片方向）
        if (event.webviewPanel.active) {
          // 前に出た面を「最後に使った面」にする（同じ原稿の面が2枚あるとき、
          // 飛ぶ先として選ぶ。6.25.11）
          openManuscripts.touch(key, entry);
          // 開いていない話へ飛ぶときの向きは、この面に揃える（6.25.11）
          lastFrontPanel = panel;
          // Rittoku IME へ、いまの作品と向きを知らせる（設計書6.13.7）
          fireFrontManuscriptChanged();
          const filePath = fromUri(document.uri);
          this.deps.onManuscriptShown?.(
            filePath,
            document.getText(),
            lastCaret?.filePath === filePath ? lastCaret.line : 0
          );
        }
      })
    );

    panel.onDidDispose(() => {
      for (const item of subscriptions) item.dispose();
    });

    /**
     * 画面から届いた本文を、**1つずつ順に**文書へ当てる。
     *
     * ここを通していなかったために、作者が実機で当たった
     * 「改行すると空行が入る」が起きていた（2026-08-24、設計書6.25.2）。
     * 理由は `core/editQueue.ts` に書いてある。
     */
    /** 自分の書き換えを文書へ当てている最中か（外からの変更と見分ける） */
    let selfEditing = false;
    /**
     * どの便まで当て終えたか（［保存］が、頼まれた便まで待ってから保存する
     * ために使う。設計書6.25.9、作者の裁定 2026-10-01）
     */
    const appliedTracker = createAppliedTracker();
    /**
     * 差のある便を当てたのに、文書が未保存にならなかったか（読み取り専用の原稿。
     * 保存されるか、便の外で文書が変わったら下ろす）。保存もされないので、
     * ［保存］が「保存しました」と言わないためにこれを見る。**ふつうに入った便では
     * 立てない**——書き終わりの知らせで未保存の印だけが下りた原稿（2026-12-11）を、
     * 読み取り専用と取り違える
     * （core/manuscriptSave.ts の appliedButNeverSaved。2026-10-15）
     */
    let editNotTaken = false;
    /** この原稿が書き終わった回数（［保存］が、走っている本体の保存の終わりを待つのに使う） */
    let savedCount = 0;
    subscriptions.push(
      vscode.workspace.onDidSaveTextDocument((saved) => {
        if (saved.uri.toString() !== document.uri.toString()) return;
        editNotTaken = false;
        savedCount += 1;
        docState.report();
      })
    );
    /**
     * 読み取り専用と分かった最初の便を当てる前の本文（＝ファイルにある本文）。
     * 拡張機能の側の控えの「元」にする（作者の裁定、2026-10-15 23時。設計書6.25.9）。
     * 読み取り専用でもメモリ上の文書には字が入るので、2便目以降の「当てる前の本文」は
     * 打った字を含む——それを元にすると、開き直したときの［戻す］が毎回
     * 「控えたあとで原稿が変わっています」の確かめを挟む。入ったら下ろす
     */
    let readonlyBase: string | undefined;
    /**
     * **入ったかどうかを、便の番号で画面へ返す**（設計書6.25.9。作者の報告、
     * 2026-09-28「×ボタンで消したら400文字ぐらいが消えました」）。
     *
     * 画面は、返事の来ない便があると帯を出して送り直す。こちらが入れられ
     * なかったときも ok:false で返し、**画面にだけ字が残っている**ことを
     * 作者に見える形にする。
     */
    const reportApplied = (ack: EditAck): void => {
      // 窓の札の「最後に入った時刻」。札を書き直す合図にはしない（打鍵のたびに来る）
      if (ack.ok) entry.status.lastAppliedAt = new Date();
      appliedTracker.markApplied(ack.seq, ack.ok);
      // 返事より先に、文書が未保存になったことを届ける（逆だと、画面は一瞬「保存済み」と見る）
      docState.report();
      try {
        void Promise.resolve(panel.webview.postMessage({ ...ack, seq: pageSeq.toPage(ack.seq) })).catch(() => {
          /* 閉じたあとに届いた便。返す先はもう無い */
        });
      } catch {
        // 閉じた画面へは返せない（閉じる直前に送った便が遅れて着いたとき）
      }
    };
    /**
     * 1便を当てる（設計書6.25.9。作者の裁定「塞ぐ」、2026-10-04）。
     *
     * 便の元の本文が今の文書と違えば、**画面がまだ知らない変更**（傍点を外した・
     * 提案を当てた・メモの行を足した等。画面へは `scheduleSend` の120ミリ秒で
     * 遅れて届く）がある。そのまま差を当てると、その変更が戻る。打った所だけを
     * 今の文書へ当て直し、重なって当て直せなければ当てずに画面へ控えさせる。
     */
    const applyScreenEdit = async (item: SentEdit): Promise<ApplyOutcome> => {
      if (await lateEdits.route(item.text, (to, base, text) => this.carryLateEdit(to, base, text))) {
        // この文書には入っていない（下の校閲中と同じく、前に入った同じ本文の覚えを残さない）
        ledger.rememberRejected(item.text, item.base);
        markHandled(item);
        return "conflict";
      }
      /*
        **編集部が校閲中の話は、文書へ入れない**（作者の裁定、2026-10-28「書けなくする」）。
        打った字は画面の控えへ回し、画面へ本文を送り直して見た目を文書に合わせる。
        鍵が読めないときは書かせる側へ倒す（作者の原稿を触れなくしない）。
        判断は下の「読んでから当てるまで待ちを挟まない」区間の前に済ませる
      */
      if (await this.lockedByEditor(document)) {
        void this.logForDocument(
          document,
          `原稿エディタ：編集者が校閲中の話なので、打った字（${item.text.length}字）を原稿へ入れずに画面の控えへ回しました`
        );
        /*
          **拡張機能の側にも控える**（読み取り専用の道と同じ。作者の裁定、2026-10-15 23時）。
          画面の控えだけだと、タブを閉じたときに打った字が消える。閉じても、7日のうちに
          同じ話を開けば［戻す］で画面へ戻せる。原稿は書き換えない
        */
        const lockedBefore = toLf(document.getText());
        if (readonlyBase === undefined) readonlyBase = lockedBefore;
        void this.writeReadonlyRescues(
          putReadonlyRescue(
            this.readReadonlyRescues(),
            makeReadonlyRescue(key, item.text, readonlyBase, Date.now()),
            Date.now()
          )
        );
        /*
          **重なっていても必ず「入れなかった」と覚える**（2026-12-26）。打って消して打ち直した字は、
          前に入ったときと同じ本文になる。覚え直さないと台帳には「入っている本文」として残り、
          鍵が外れたあとの続きの便だけが入って、この字は原稿に無いのに控えの帯が下りた
        */
        ledger.rememberRejected(item.text, ledger.decide(item, lockedBefore).baseKey);
        // 裁いた（入れない）。送る本文を画面が受け取れるよう、送る前に進める
        markHandled(item);
        sendNow();
        return "conflict";
      }
      // 読んでから当てるまで待ちを挟まない（間に本体の変更が入ると、判断が古くなる）
      // 当てる前の本文（読み取り専用と分かったときの控えの元にも使う。readonlyBase）
      let before = "";
      /*
        **断られたら、今の文書を読み直して当て直す**（2026-12-23）。保存の直前の置き換え
        （Shift_JIS の「〜」）などと同じ瞬間に打つと、VS Code は文書が変わったとして断る。
        そのまま裁いたことにすると、置き換えだけが入った本文で画面が組み直され、打った字が消えた
      */
      const { decision, result: attempted } = await applyWithRebase({
        decide: () => {
          before = toLf(document.getText());
          return ledger.decide(item, before);
        },
        apply: (text) => this.applyEdit(document, text),
        wait: async (ms) => {
          // 待っている間の変更は、この便のものではない（外からの変更として扱う）
          selfEditing = false;
          await new Promise((resolve) => setTimeout(resolve, ms));
          selfEditing = true;
        },
      });
      if (decision.kind === "conflict") {
        ledger.rememberRejected(item.text, decision.baseKey);
        void this.logForDocument(
          document,
          decision.reason === "overlap"
            ? `原稿エディタ：打った字が、画面へまだ届いていない変更と同じ所に重なったので、原稿へ入れずに画面の控えへ回しました（${item.text.length}字。画面の［戻す］で打った字のほうへ戻せます）`
            : `原稿エディタ：打った字の元になった本文が分からないので、原稿へ入れずに画面の控えへ回しました（${item.text.length}字。画面の［戻す］で打った字のほうへ戻せます）`
        );
        /*
          画面へ今の本文を届ける（届かないと、画面は古い本文の上に打ち続ける）。
          **断った直後だけは待たずに送る**（作者の裁定、2026-10-04。設計書6.25.9）。
          120ミリ秒まとめる送り（scheduleSend）は続く変更で延びるので、届く前に
          作者が［それでも戻す］を押すと、画面は古い本文を元にした便を送り、
          もう一度断られていた。
          **送る前に裁いた番号を進める**——進めないと、画面はこの本文を「打った字を
          知らない本文」として捨て、古い本文の上に打ち続ける
        */
        markHandled(item);
        sendNow();
        return "conflict";
      }
      let result = attempted ?? "failed";
      /*
        判断したあと、当てている間に変わった分も見る（`before` は当てる直前の本文）。
        最後の1回を断られたのがその変更のせいだと、`rebased` だけでは気づけない
      */
      const screenIsBehind = decision.rebased || toLf(document.getText()) !== before;
      if (result === "failed" && screenIsBehind) {
        /*
          当て直しても入らず、文書には画面の知らない変更がある。このあと届く本文で画面は
          組み直されるので、送り直しに任せると打った字が画面から消える。重なったときと
          同じ道で、打った本文を画面の控え（［戻す］の帯）へ回す
        */
        ledger.rememberRejected(item.text, decision.baseKey);
        void this.logForDocument(
          document,
          `原稿エディタ：打った字を当て直しても原稿へ入らなかったので、画面の控えへ回しました（${item.text.length}字。画面の［戻す］で打った字のほうへ戻せます）`
        );
        markHandled(item);
        sendNow();
        return "conflict";
      }
      // 当て終えた（文書はもうこの便を含む）。ここで初めて進める
      markHandled(item);
      /*
        **差が無くても、裁く前の本文を送っていたら送り直す**（2026-11-02）。画面は
        その本文を捨てている。当てた便なら文書が変わって送り直しが走るが、差の無い便
        では何も起きず、捨てた本文に混ざっていた本体の変更（当て直しで文書には
        入っている）や用語の色が、次に文書が変わるまで画面へ届かない
      */
      if (result === "noop" && handledSeqSent < handledSeq) sendNow();
      /*
        読み取り専用の原稿では、断った便の字も文書（メモリ上）には入っている。
        画面が送り直すと差が無いので「入った」になり、赤字が下りて控えが消える
        ——ファイルには入っていないのに。保存されないまま未保存でもない間は、
        差の無い便も「入らなかった」で返す（2026-10-15）
      */
      if (result === "noop" && editNotTaken && !document.isDirty) result = "ignored";
      if (result === "ignored") editNotTaken = true;
      if (result === "ignored") {
        /*
          **拡張機能の側にも控える**（作者の裁定、2026-10-15 23時。設計書6.25.9）。
          読み取り専用のままタブを閉じると、VS Code は確認を出さず、画面の控えも消える。
          控えるのは画面が送った全文（画面の控え rescue と同じもの）。原稿は書き換えない
        */
        if (readonlyBase === undefined) readonlyBase = before;
        void this.writeReadonlyRescues(
          putReadonlyRescue(
            this.readReadonlyRescues(),
            makeReadonlyRescue(key, item.text, readonlyBase, Date.now()),
            Date.now()
          )
        );
        ledger.rememberRejected(item.text, decision.baseKey);
        return "readonly";
      }
      if (result === "applied" && readonlyBase !== undefined) {
        /*
          この画面で読み取り専用だった原稿に、字が入って未保存になった（設定を外した）。
          ここから先は VS Code の保存と閉じる前の確認が字を守るので、こちらの控えは要らない。
          **はじめから書ける原稿では消さない**——前回の控えの帯をまだ選んでいないうちに
          打ち始めても、選ぶまでは控えを残す（打つたびに覚えを読まない理由でもある）
        */
        readonlyBase = undefined;
        void this.writeReadonlyRescues(
          dropReadonlyRescue(this.readReadonlyRescues(), key, Date.now())
        );
      }
      const ok = result === "applied" || result === "noop";
      if (ok) {
        ledger.rememberApplied(item.text);
        if (decision.rebased) {
          void this.logForDocument(
            document,
            "原稿エディタ：画面へまだ届いていない変更があったので、打った字をその変更のあとの本文へ当て直しました"
          );
        }
      } else {
        ledger.rememberRejected(item.text, decision.baseKey);
      }
      return ok;
    };
    const queueEdit = createEditQueue<SentEdit>(
      async (item) => {
        selfEditing = true;
        let outcome: ApplyOutcome = false;
        try {
          outcome = await applySentEdit(
            item,
            () => applyScreenEdit(item),
            reportApplied,
            (error) => {
              // 入ったか分からない便は「入れなかった」側に覚える（続きの便は、重なれば控えへ回る）
              ledger.rememberRejected(item.text, item.base);
              logForFile(
                fromUri(document.uri),
                `原稿エディタ：打った内容を文書へ当てる途中で失敗しました：${
                  error instanceof Error ? error.message : String(error)
                }`
              );
            }
          );
        } finally {
          selfEditing = false;
          // 当てる途中で投げた便も裁いたことにする（画面は見回りで送り直す。
          // 進めないままだと、この画面は本体の本文をいつまでも受け取らない）
          markHandled(item);
        }
        if (outcome === false || outcome === "readonly") {
          this.warnEditRejected(document, outcome === "readonly" ? "ignored" : "failed");
        }
      },
      // 当てている間に届いた便は、元の本文をつなげて畳む（core/editQueue.ts）
      (older, newer) => combineSentEdits(older, newer, textFingerprint)
    );

    panel.webview.onDidReceiveMessage(async (message: Incoming) => {
      /*
        **この画面から何か届いた時刻を覚える**（窓の札。作者の裁定 2026-10-01）。
        届かなくなった（拡張機能ホストが受け取れない）ことを外から推し量るため。
        札を書き直す合図にはしない——打鍵のたびに保管庫へ書くことになる
      */
      const heardAt = new Date();
      entry.status.lastHeardAt = heardAt;
      lastHeardFromAnyManuscript = heardAt;
      switch (message.type) {
        case "unsentStatus": {
          // 決めた項目だけを拾う（本文が混ざっていても札へ流さない）
          const report = parseManuscriptStatusMessage(message.status);
          if (!report) break;
          entry.status.report = report;
          entry.status.reportedAt = heardAt;
          fireManuscriptStatusChanged();
          break;
        }

        case "ready":
          noteImagesLeft.restarted();
          // 画面が動き出し直したら、便の番号も1から始まり直す
          pageSeq.restarted();
          /*
            **編集者が校閲中の話なら、帯と赤い枠で知らせる**（設計書6.25.12。作者の裁定 2026-11-07）。
            0.138.0 までは右下の知らせだけで、面は書けるように見えた。帯が出るので、開いたときの
            右下の知らせはやめた（打ったときの知らせは関所に残す）。画面が読み込み直したとき
            （ready がもう一度来る）は、見張りを張り直して今の状態を送り直す
          */
          reviewLockWatch?.dispose();
          reviewLockWatch = watchReviewLock({
            work: () => this.deps.workOf(fromUri(document.uri)),
            filePath: fromUri(document.uri),
            post: (reviewMessage) => panel.webview.postMessage(reviewMessage),
            editorMode: isEditorMode,
          });
          {
            // 話を開くたびに、その作品の鍵の台帳を取りに行く（渡している作品だけ。5分あける）
            const openedWork = this.deps.workOf(fromUri(document.uri));
            if (openedWork) void refreshEditorLocksOnOpen(openedWork).catch(() => undefined);
          }
          /*
            **開くときの見た目は、最初の update に添えて渡す**（設計書6.25.5）。
            画面が覚えていた値（message.saved）はここで初めて届く。
            前の話から持って来た値は**1回きり**で、取り出したら消える。
          */
          const facing = {
            saved: message.saved,
            // 再起動では面が1つずつ戻るので、つながった面でなくタブで数える
            facesOpen: noteSurface ? 0 : openFacesOf(key),
          };
          if (restoresOwnDirection(facing.saved, facing.facesOpen)) entry.ownDirection = true;
          // 「エディターを再度開く」で選んだ画面なら、この1回は選んだ向きで出し、作品の記録にもする
          const reopened = arrival?.chosen() === true;
          arrival = undefined;
          const reopenedFace = reopened ? faceOfViewType(this.viewType) : undefined;
          initialAppearance = resolveInitialAppearance({
            ...facing,
            // 同じ面の画面が読み込み直しただけなら、いま見せていた形のまま出す（面ごとの向きを、種類の覚えで戻さない）
            carry: carriedInto(noteSurface, takeCarriedAppearance(pendingAppearance, key) ?? appearanceNow),
            work: directionOfWork(),
            kind: appearanceOfKind(),
            chosenVertical: chosenVertical.delete(key),
            ...(reopenedFace === "vertical" || reopenedFace === "horizontal"
              ? { chosen: reopenedFace === "vertical" }
              : {}),
            ...readOrientation(this.orientation),
          });
          // ［開き直す］で預かった控えも、立ち上がりの1回だけ取り出す
          carriedRescue = pendingRescue.get(key);
          pendingRescue.delete(key);
          {
            /*
              **読み取り専用の原稿の控えも、後ろに並べて渡す**（作者の裁定、2026-10-15
              23時。設計書6.25.9）。タブを閉じても、次に開いたときに既存の帯
              （「前回、原稿に入らなかった字があります」［戻す］）で取り戻せる。
              **ここでは消さない**——作者が選ぶ前にもう一度閉じても失わない。
              画面は同じ本文を1つにまとめ、原稿と同じ本文（もう入っている）は出さない
            */
            const kept = takeReadonlyRescue(this.readReadonlyRescues(), key, Date.now());
            if (kept) {
              carriedRescue = [...(carriedRescue ?? []), kept];
              await this.logForDocument(
                document,
                `原稿エディタ：読み取り専用で原稿に入らなかった字の控え（${kept.text.length}字、${new Date(kept.at).toLocaleString()}）を画面へ渡しました。`
              );
            }
          }
          // 読み込み直した画面には、前に送ったカードの絵が残っていない
          noteCards?.forgetSent();
          await send();
          webviewReady = true;
          docState.resend();
          syncTargetState.resend();
          if (reopenedFace) {
            void rememberReopened(reopenedFace).catch((error: unknown) =>
              this.logForDocument(
                document,
                `原稿エディタ：選んだ画面を記録できませんでした：${error instanceof Error ? error.message : String(error)}`
              )
            );
          }
          {
            // 名前が変わって開き直した面なら、前の面で見ていた所へ戻す
            const placeKey = pendingPlaceKey(key, this.viewType);
            const place = pendingPlace.get(placeKey);
            pendingPlace.delete(placeKey);
            if (place && Date.now() - place.at < RENAME_PLACE_FRESH_MS) {
              void Promise.resolve(
                panel.webview.postMessage({ type: "restorePlace", anchor: place.anchor })
              ).catch(() => undefined);
            }
          }
          // 右クリックの AI の項目の状態（設計書6.120）。変わったときは見張りが送り直す
          void Promise.resolve(
            panel.webview.postMessage(manuscriptAiReachMessage())
          ).catch(() => undefined);
          /*
            **再読み込みの前に頼まれた行を、ここで示す**（設計書6.25.11。作者の
            裁定 2026-10-15）。つながりの切れた画面へ飛ぼうとして作者が
            ［ウィンドウを再読み込み］を選んだとき、頼みは作業場の覚えに残っている。
            ほかの「この行を示す」が先に頼まれていれば、そちらを優先する（新しい頼み）
          */
          if (this.deps.reloadJumps) {
            const taken = takeManuscriptReloadJump(
              this.deps.reloadJumps.get(MANUSCRIPT_RELOAD_JUMP_STATE_KEY),
              key,
              new Date()
            );
            if (taken.clear) await this.writeReloadJump(undefined);
            if (taken.line !== undefined && pendingReveal === undefined) {
              await this.logForDocument(
                document,
                `原稿エディタ：再読み込みの前に頼まれた${taken.line}行目を示します。`
              );
              lastCaret = { filePath: fromUri(document.uri), line: taken.line };
              revealLineNow(taken.line, "head");
            }
          }
          // 開くのを待ってもらっていた「この行を示す」を、ここで出す
          if (pendingReveal !== undefined) {
            const { line, caret } = pendingReveal;
            pendingReveal = undefined;
            revealLineNow(line, caret);
          }
          // 待ってもらっていた「前の話の見た目を当てる」を、ここで出す
          if (pendingApply) {
            const next = pendingApply;
            pendingApply = undefined;
            applyAppearanceNow(next);
          }
          // 開くのと同時に頼まれていた「読み上げの列」を、ここで出す
          if (pendingReading) {
            pendingReading = false;
            showReadingNow();
          }
          // 「次の話」で新しく開いた画面は、前面に来た知らせ（ViewState）が
          // 出ない。立ち上がった時点で、右の単話プロットに追いついてもらう
          if (panel.active) {
            this.deps.onManuscriptShown?.(
              fromUri(document.uri),
              document.getText(),
              0
            );
          }
          // 字数は**本文より後**でよい（作品ぜんたいの走査が要る）。
          // 待たせると、開いた直後の本文の表示まで遅れる
          void this.sendFootCounts(panel, document);
          // 読み仮名の入った .txt なら、MD化を勧める（作者の指示、2026-08-29）
          void this.suggestMarkdown(document);
          // 改行コードが作品の多数派と違うなら、1度だけ知らせる
          // （作者の依頼、2026-09-12。設計書5.4.2）
          void this.noticeEolMismatch(document);
          break;

        case "edit":
          // 番号の付いた便は、同期の前の待ち（settle）がこの番号まで待つ（receive が覚える）
          entry.rename.lastEditAt = Date.now();
          await queueEdit({
            text: message.text,
            ...(typeof message.seq === "number" ? { seq: pageSeq.receive(message.seq) } : {}),
            ...(typeof message.base === "string" ? { base: message.base } : {}),
          });
          break;

        case "count":
          await this.sendCount(panel, message.text, document, measureKind);
          break;

        case "renameSave":
          if (lateEdits.movedTo === undefined) {
            saveHeld = true;
            if (message.sync === true) syncHeld = true;
          } else {
            const movedTo = lateEdits.movedTo;
            const saved = await saveMoved(movedTo);
            if (saved && message.sync === true && this.deps.syncTarget?.has(movedTo)) this.deps.syncTarget.sync(movedTo);
          }
          break;

        case "saveSyncCancel":
          syncAfterSave.cancel();
          break;

        case "saveRequest": {
          entry.rename.lastSaveAskedAt = Date.now();
          // 印のある便（［保存・同期］を押した）だけ。Ctrl+S は同じ道を通るが、印が付かない
          if (message.sync === true) syncAfterSave.ask(message.seq);
          /** 保存が済んだら同期を始めてよいか。**画面の旗を信じず、いま同期先があるかを見直す** */
          const takeSync = (filePath: string, saved: boolean): boolean =>
            syncAfterSave.settle(message.seq, saved) && this.deps.syncTarget?.has(filePath) === true;
          /*
            名前が変わったあとも残った画面（未保存で閉じられなかった面など）からの保存は、新しい名前へ。
            古い名前の文書を保存すると、消えたはずのファイルが戻る
          */
          const to = await lateEdits.destination();
          if (to !== undefined) {
            const saved = await saveMoved(to);
            const syncing = takeSync(to, saved !== undefined);
            await Promise.resolve(
              panel.webview.postMessage({
                type: "saveResult",
                seq: message.seq,
                ok: saved !== undefined,
                ...(syncing ? { syncing: true } : {}),
                ...(saved
                  ? { chars: countForDisplay(saved.getText(), extensionOf(saved), memoMarkersOf(saved)) }
                  : { reason: `名前が「${paths.basename(to)}」に変わっています。そちらの原稿を開いて保存してください` }),
              })
            ).catch(() => undefined);
            if (syncing) this.deps.syncTarget?.sync(to);
            break;
          }
          await this.saveFromButton(
            document,
            panel,
            message.seq,
            appliedTracker,
            pageSeq,
            () => editNotTaken,
            () => savedCount,
            (saved) => takeSync(fromUri(document.uri), saved)
          );
          break;
        }

        case "renameHeld":
          if (typeof message.id === "number") {
            renameHeldWaiters.get(message.id)?.(
              message.ok === true ? { anchor: message.anchor } : undefined
            );
          }
          break;

        case "ruby":
          await this.insertRuby(document, panel, message, "ruby");
          break;

        case "emphasis":
          await this.insertRuby(document, panel, message, "emphasis");
          break;

        case "copyForPosting":
          await this.copyForPosting(document, message.line ?? 0, {
            start: message.start ?? -1,
            end: message.end ?? -1,
          });
          break;

        case "copyNotation": {
          // **記法をそのまま写すだけ。** 変換も検証もしない
          // （投稿サイト用の変換は `copyForPosting` の仕事）
          if (message.text.length === 0) break;
          await vscode.env.clipboard.writeText(message.text);
          notifyDone(
            `選んだ${message.text.length.toLocaleString("ja-JP")}字を、` +
              "ルビと傍点の記法のままクリップボードへ入れました。"
          );
          break;
        }

        case "revokeEditorAccess": {
          const lockedWork = this.deps.workOf(fromUri(document.uri));
          if (lockedWork) {
            await vscode.commands.executeCommand("novelai.revokeEditorAccess", {
              type: "work",
              work: lockedWork,
            });
          }
          break;
        }

        case "clipboardRead": {
          // 読めなければ空で返す（画面が「貼れる字がありません」と出す）。
          // 返さないと、画面は頼んだまま待ち続ける
          let text = "";
          try {
            text = await vscode.env.clipboard.readText();
          } catch (error) {
            logForFile(
              fromUri(document.uri),
              `原稿エディター：クリップボードを読めませんでした（${
                error instanceof Error ? error.message : String(error)
              }）`
            );
          }
          await panel.webview.postMessage({ type: "clipboardText", text });
          break;
        }

        case "clipboardWrite": {
          let ok = false;
          if (typeof message.text === "string" && message.text.length > 0) {
            try {
              await vscode.env.clipboard.writeText(message.text);
              ok = true;
            } catch (error) {
              logForFile(
                fromUri(document.uri),
                `原稿エディター：クリップボードへ写せませんでした（${
                  error instanceof Error ? error.message : String(error)
                }）`
              );
            }
          }
          if (typeof message.id === "number") {
            await panel.webview.postMessage({ type: "clipboardWritten", id: message.id, ok });
          }
          break;
        }

        case "openTerm": {
          const found = await this.deps.highlighter.indexFor(
            fromUri(document.uri)
          );
          if (!found) {
            // **黙って戻らない**（作者の報告、2026-08-28「用語上で右クリック
            // したとき、パネルの説明は切り替わりません」）。ここで落ちると
            // 押しても何も起きないので、どこで止まったかを残す
            // 作品が引けなかった場面なので、書き先は保管庫へ倒れる
            logForFile(
              fromUri(document.uri),
              "原稿エディタ：右クリックの設定資料——この原稿が属する作品を" +
                "見つけられませんでした"
            );
            return;
          }
          await this.deps.openSettings(found.work, message.kind, message.id, {
            filePath: fromUri(document.uri),
          });
          break;
        }

        case "previewTerm": {
          // 右クリックの時点の追従。作品が分からなければ黙って何もしない
          // （品書き自体は出ており、openTerm 側にログがある）
          const found = await this.deps.highlighter.indexFor(
            fromUri(document.uri)
          );
          if (!found) return;
          await this.deps.previewTerm(found.work, message.kind, message.id, {
            filePath: fromUri(document.uri),
          });
          break;
        }

        case "openLatest":
          await this.openLatestEpisode(document);
          break;

        case "openNeighbor":
          await this.openNeighborEpisode(
            document,
            message.direction,
            message.line ?? 0,
            message.noCreate === true
          );
          break;

        case "pickFont":
          await pickFont(message.installed, appearanceKind(), this.deps.kindAppearance);
          break;

        case "appearance": {
          // 前後の話へ移るときに、この値をそのまま次の画面へ持って行く
          // （設計書6.25.5）。覚えるのは画面の側で、こちらは写しを持つだけ
          const verticalBefore = appearanceNow?.vertical;
          appearanceNow = {
            vertical: message.vertical,
            size: message.size,
            compose: message.compose,
          };
          // 縦と横を切り替えた（または最初の見た目が届いた）。前の面なら
          // Rittoku IME の向きを書き直す（設計書6.13.7）。大きさだけの変更では鳴らさない
          if (verticalBefore !== message.vertical && lastFrontPanel === panel) {
            fireFrontManuscriptChanged();
          }
          // 作者が変えたときだけ、作品の種類の覚えにする（開いた・引き継いだだけでは覚えない）
          const changedKind = appearanceKind();
          // 左右に並べた同じ話では、押した面の向きだけを替え、種類の覚えにしない（作者の決定、台帳 D0075）
          if (message.chosen === "vertical" && !noteSurface) {
            const picked = pickFaceDirection(openManuscripts.all(key), entry);
            tellOwnDirection(key);
            if (picked === "face") break;
            /*
              note を選んだ作品の話を、ふつうの原稿の画面で書いている（［表示］の「ふつうの原稿の画面で書く」・`.txt`
              の話）。**その場だけの画面なので、どこにも記録しない**（台帳 D0292）——記録すると、ここで［縦書きに
              する］を押しただけで note の画面が外れる
            */
            if (remembered === "note" && !scriptSurface) break;
          }
          if (changedKind && (message.chosen === "size" || (message.chosen === "vertical" && !noteSurface))) {
            await this.deps.kindAppearance?.save(changedKind, { [message.chosen]: message[message.chosen] }, panel);
          }
          // 縦書・横書は、作品の記録にもする（台帳 D0286）。脚本の画面と台本の作品の向きは、種類の記録だけが持つ
          if (message.chosen === "vertical" && faceWork && !noteSurface && !scriptSurface && measureKind !== "script") {
            await chooseManuscriptFace(faceWork, message.vertical ? "vertical" : "horizontal", panel);
          }
          break;
        }

        case "log":
          await this.logForDocument(document, `原稿エディタ：${message.text}`);
          break;

        case "reopen":
          await this.reopenForRescue(
            document,
            panel,
            parseManuscriptRescues(message.bands, message.rescue, key)
          );
          break;

        case "rescueSettled": {
          // 別の文書の知らせ・形の悪い知らせは捨てる（画面から届く値を信用しない）
          if (message.docKey !== key || typeof message.text !== "string") break;
          const settled = settleReadonlyRescue(
            this.readReadonlyRescues(),
            key,
            message.text,
            Date.now()
          );
          if (settled.changed) {
            await this.writeReadonlyRescues(settled);
            await this.logForDocument(
              document,
              `原稿エディタ：読み取り専用で入らなかった字の控え（${message.text.length}字）を、作者が選んだので作業場の覚えから消しました。`
            );
          }
          break;
        }

        case "addMemo":
          // 変換の確定を待って足すときは、確定した字の便のすぐあとに届く。字が原稿へ入ってから足す
          await appliedTracker.waitFor(pageSeq.latest(), SAVE_APPLY_WAIT_MS);
          await addMemoFromManuscript(document, message.line, this.deps.proposeByHand);
          break;

        case "proposeEdit": {
          // 画面の位置はLF空間。文書の位置へ直してから範囲にする（相談と同じ）
          const source = document.getText();
          const start = message.start >= 0 ? message.start : 0;
          const end = message.end > start ? message.end : start;
          await this.deps.proposeByHand?.(
            document,
            new vscode.Range(
              document.positionAt(fromLfOffset(source, start)),
              document.positionAt(fromLfOffset(source, end))
            ),
            "edit"
          );
          break;
        }

        case "openMemos":
          await this.deps.openSceneMemos?.(fromUri(document.uri));
          break;

        case "resumeWriting":
          await this.deps.resumeWriting?.(fromUri(document.uri));
          break;

        case "runProofCheck":
          await this.deps.runProofCheck?.(fromUri(document.uri), message.check);
          break;

        case "runPosting":
          await this.deps.runPosting?.(fromUri(document.uri), message.action);
          break;

        case "importEpisode": {
          // 画面から届く値を信用しない（知らない入口は捨てる）
          if (
            message.source !== "text" &&
            message.source !== "word" &&
            message.source !== "backup"
          ) {
            break;
          }
          const imported = await this.deps.importEpisode?.(document, message.source);
          // 新しい話を作ったら、**いま見ている見た目のまま開く**（「次の話」と同じ。設計書6.25.5）
          if (imported?.newFilePath) {
            await this.openAsManuscript(imported.newFilePath, document);
          }
          break;
        }

        case "exportEpisodePdf": {
          // 画面から届く行を信用しない（数でなければ1話目＝0 として扱う）
          const line =
            typeof message.line === "number" && Number.isFinite(message.line)
              ? Math.max(0, Math.floor(message.line))
              : 0;
          await this.deps.exportEpisodePdf?.(document, line);
          break;
        }

        case "openEpisodePlot":
          await this.deps.openEpisodePlot?.(
            fromUri(document.uri),
            document.getText(),
            message.line ?? 0
          );
          break;

        case "extractThisEpisode":
          await this.deps.extractThisEpisode?.(fromUri(document.uri), manuscriptLineOf(message.line));
          break;

        case "readingPlan": {
          /*
            **文へ割るのはこちら**（`core/readAloud.ts`）。画面の中に置くと
            確かめようがないうえ、ルビの記法は原稿の種類で違う（設計書6.12）。
            **本文は画面が送ってきたものをそのまま使う**——こちらの文書で
            作ると、打った直後は120ミリ秒ぶん位置がずれる。

            読みの辞書（設計書6.42.1）があれば、**声へ渡す写しだけ**を
            辞書の読みへ差し替える。毎回読み直すので、［読みを確かめる］や
            一覧での直しは、次の［▶ 読む］からそのまま効く
          */
          const dictionary = await this.deps.readingDictionary?.summary(
            fromUri(document.uri),
            message.text
          );
          /*
            設定資料の名前の読み（設計書6.42.2）は**辞書のあと**に合わせる——
            辞書は文脈つきで、その場所の読みを決めたものだから勝たせる。
            作者のルビは `buildReadingPlan` が記法に掛かる範囲を使わないので、
            どちらよりも勝つ。名前の読みが取れなくても読み上げは止めない
          */
          let names: ReadingSpan[] = [];
          try {
            names =
              (await this.deps.nameReadings?.spans(fromUri(document.uri), message.text)) ?? [];
          } catch (error) {
            await this.logForDocument(
              document,
              `読み上げ：設定資料の名前の読みを使えませんでした（${
                error instanceof Error ? error.message : String(error)
              }）`
            );
          }
          const readings = mergeReadingSpans(dictionary?.spans ?? [], names);
          /*
            **読む範囲（題と本文）を添える**（2026-11-08 作者の答え。設計書6.42）。
            計画からは頭の欄・前書き・後書きの文が既に外れている。画面はこの範囲で、
            カーソルが飛ばす欄の中なら題（無ければ本文の頭）から読み始める。null は全部を読む
          */
          const readable = readingRangesOf(message.text);
          const voiceReading = this.deps.voiceReading;
          if (message.voiced === true && voiceReading) {
            /*
              **人物の声で読む**（設計書6.42.3）。台詞と地の文の境目でも切り、
              文ごとの声を決めてこちらへ控える。エンジンに繋がらなければ
              理由を添えて返す（画面は止めて理由を出す。OSの声の道は残る）
            */
            const sentences = buildReadingPlan(message.text, notation, readings, {
              memoMarkers: memoMarkersOf(document),
              splitDialogue: true,
            });
            const usable = voiceReading.usable();
            // **画面から届く値を信用しない**——エンジンは2つの名前のどちらかだけ受ける
            const engine = isVoiceEngineId(message.engine) ? message.engine : undefined;
            const planned = !usable.ok
              ? { problem: usable.reason }
              : engine === undefined
                ? { problem: "［声］で読むエンジン（AivisSpeech・VOICEVOX）を選び直してください。" }
                : await voiceReading.plan(fromUri(document.uri), message.text, sentences, engine, {
                    start: message.start === true,
                  });
            voicePlanSeq++;
            if ("problem" in planned) {
              voicePlan = undefined;
              await panel.webview.postMessage({
                type: "readingPlan",
                sentences,
                readable,
                textLength: message.text.length,
                voiced: true,
                // 画面は「いま選んでいるエンジンの計画か」で受けるので、頼まれたエンジンをそのまま返す
                engine: message.engine,
                planId: voicePlanSeq,
                voiceProblem: planned.problem,
              });
              if ("engineDown" in planned && planned.engineDown && engine) askUseOsVoice(engine);
              else if ("engineSlow" in planned && planned.engineSlow && engine) tellEngineSlow(engine);
              break;
            }
            voicePlan = { id: voicePlanSeq, units: planned.units };
            /*
              割り当てた声がこのエンジンで引けなかった（0.146.0）。**読み始めたときだけ**一言出す——
              読んでいる途中に打つと計画を取り直すので、毎回出すと文ごとに出ることになる。
              答えは待たない（受け口を止めない）
            */
            if (planned.notice && message.start === true) {
              void Promise.resolve(vscode.window.showInformationMessage(planned.notice)).catch(
                () => undefined
              );
            }
            await panel.webview.postMessage({
              type: "readingPlan",
              sentences: sentences.map((sentence, i) => ({
                ...sentence,
                gapMs: planned.units[i]?.gapMs ?? 0,
                who: planned.units[i]?.who ?? "",
              })),
              readable,
              textLength: message.text.length,
              voiced: true,
              engine,
              planId: voicePlanSeq,
            });
            break;
          }
          await panel.webview.postMessage({
            type: "readingPlan",
            sentences: buildReadingPlan(message.text, notation, readings, { memoMarkers: memoMarkersOf(document) }),
            readable,
            // 画面が「自分が送った本文の計画か」を確かめるための目印
            textLength: message.text.length,
          });
          break;
        }

        case "voiceAudio": {
          /*
            **画面から届く値を信用しない**——番号と速さの形を見て、いまの計画の
            番号のときだけ作る。作った音は世代を添えて返す（画面が古い答えを捨てる）
          */
          const voiceReading = this.deps.voiceReading;
          const plan = voicePlan;
          if (
            !voiceReading ||
            !plan ||
            message.planId !== plan.id ||
            !Number.isInteger(message.index) ||
            message.index < 0 ||
            message.index >= plan.units.length ||
            typeof message.rate !== "number" ||
            typeof message.gen !== "number"
          ) {
            break;
          }
          const result = await voiceReading.audio(plan.units, message.index, message.rate);
          await panel.webview.postMessage({
            type: "voiceAudio",
            planId: message.planId,
            index: message.index,
            gen: message.gen,
            ...("wav" in result
              ? { wav: bytesToBase64(result.wav) }
              : { problem: result.problem }),
          });
          if ("engineDown" in result && result.engineDown) {
            askUseOsVoice(plan.units[message.index].engine);
          } else if ("engineSlow" in result && result.engineSlow) {
            tellEngineSlow(plan.units[message.index].engine);
          }
          /*
            声づくりが読む速さに追いつかない（0.146.0。ノートPCの実機確認）。1回の読み上げで1回だけ
            届くので、そのまま出す。答えは待たない。もう片方のエンジンへ切り替えるボタンは置かない——
            そちらで速くなるかはまだ測っていないので、勧める形にしない
          */
          if ("slowNotice" in result && result.slowNotice) {
            void Promise.resolve(vscode.window.showInformationMessage(result.slowNotice)).catch(
              () => undefined
            );
          }
          break;
        }

        case "voiceCast": {
          const voiceReading = this.deps.voiceReading;
          const filePath = fromUri(document.uri);
          if (!voiceReading) {
            await panel.webview.postMessage({ type: "voiceCastStatus", note: "" });
            break;
          }
          const usable = voiceReading.usable();
          if (!usable.ok) {
            // **ほかの道から呼ばれても理由を出す**（設計書5.8.16。画面では押せなくしてある）
            if (message.action !== "status") {
              void vscode.window.showInformationMessage(usable.reason);
            }
            await panel.webview.postMessage({ type: "voiceCastStatus", note: usable.reason });
            break;
          }
          const text = typeof message.text === "string" ? message.text : "";
          // **画面から届く値を信用しない**。エンジンの名前でなければ、割り当ても書き出しもしない
          const engine = isVoiceEngineId(message.engine) ? message.engine : undefined;
          try {
            if (message.action === "run") await voiceReading.runCast(filePath, text);
            else if (message.action === "open") await voiceReading.manageCast(filePath, text);
            else if (message.action === "assign" || message.action === "export") {
              if (engine === undefined) {
                void vscode.window.showInformationMessage(
                  "［声］で人物の声（AivisSpeech か VOICEVOX）を選んでから、もう一度お試しください。"
                );
              } else if (message.action === "assign") {
                await voiceReading.assignVoices(filePath, engine);
              } else {
                /*
                  ［音声に書き出す］（設計書6.42.4）。0.143.0 から受け口にこの枝が無く、画面の
                  ボタンは様子を返すだけだった（右クリックの道だけが書き出した）。0.146.0 で直した
                */
                await voiceReading.exportAudio(filePath, text, engine);
              }
            }
          } finally {
            // どの操作のあとも、失敗しても様子を返す（画面は返るまでボタンを押せなくしている）
            await panel.webview.postMessage({
              type: "voiceCastStatus",
              note: await voiceReading.status(filePath, text),
            });
          }
          break;
        }

        case "readingEngine":
          // 知らない値は覚えない（画面から届く値を信用しない）
          if (isReadAloudEngineChoice(message.engine)) {
            await this.deps.saveReadAloudEngine?.(message.engine);
          }
          break;

        case "readingDictionary": {
          const filePath = fromUri(document.uri);
          const dictionary = this.deps.readingDictionary;
          if (!dictionary) {
            await panel.webview.postMessage({ type: "readingDictionaryStatus", note: "" });
            break;
          }
          try {
            if (message.action === "run") {
              await dictionary.run(filePath, message.text);
            } else if (message.action === "open") {
              await dictionary.manage(filePath, message.text);
            }
          } finally {
            /*
              **どの操作のあとも、失敗しても、列の様子を出し直す。** 画面は
              押したボタンをこの知らせが届くまで押せなくしているので、
              返さないと二度と押せなくなる
            */
            const view = await dictionary.summary(filePath, message.text);
            await panel.webview.postMessage({
              type: "readingDictionaryStatus",
              note: readingDictionaryNote(view),
            });
          }
          break;
        }

        case "imeReading":
          /*
            **画面から届く値を信用しない**——形と長さを見てから渡す。
            **待たない**：名前を確定するたびに来るので、設定資料を読み書きする間、
            ほかの知らせ（次の打鍵の送り）を止めない
          */
          if (isImeTextPair(message)) {
            // 前の確定は形が合うときだけ添える。合わなければ捨てて、いまの確定だけを見る
            // （つなげない側に倒す）
            const previous: unknown = message.previous;
            void this.deps.nameReadings?.record(
              fromUri(document.uri),
              message.kana,
              message.committed,
              isImeTextPair(previous)
                ? { kana: previous.kana, committed: previous.committed }
                : undefined,
              imeBeforeOf(message.before)
            );
          }
          break;

        case "readingMark":
          /*
            **挿さなかったときは、画面へそう返す。** 画面は［⚑］を「次の計画が
            届くまで」押せなくしているが、本文が変わらなければ計画は届かない。
            返さないと、読み終えるまで［⚑］が押せないままになる
          */
          if ((await insertReadingMemo(document, message.line)) !== "inserted") {
            await panel.webview.postMessage({ type: "readingMarkSkipped" });
          }
          break;

        case "readingVoice":
          await this.deps.saveReadAloudVoice?.(message.name);
          break;

        case "findingLines":
          await this.deps.saveFindingLinesShown?.(message.shown === true);
          resendAllFindingLines();
          break;

        case "focusWithoutPointer":
          reclaimPickerFocus("原稿エディター");
          break;

        case "askFront":
          postFront();
          break;

        case "paneFocus":
          paneFocused = message.on === true;
          if (paneFocused) {
            noteAuthorFocus(() => {
              // 少し待つ：この画面の「失った」が遅れて着くことがある。押した直後なら、画面が自分で戻す
              // （views/pressFocusScript.ts）。戻った画面を出し直すと、その間の打鍵が消える
              setTimeout(() => {
                // 別のタブへ移ったあと・閉じたあとの原稿は呼び戻さない
                if (openManuscripts.get(key) !== entry || !panel.active) return;
                bringManuscriptForward(entry, key);
              }, PRESS_FOCUS_BACK_MS * 3);
            });
          }
          break;

        case "noteFace":
          // 待たない。替える途中で、この画面の返事（打つのを止めた）を受け取る
          void this.deps.switchNoteFace?.(fromUri(document.uri), !noteSurface);
          break;

        case "scriptRead":
        case "scriptRoles":
        case "scriptSwitch":
        case "scriptMove":
          // 脚本の面の入口で開いた画面にだけ答える（ほかの入口の画面はこの用件を送らない）
          if (scriptSurface && isScriptSurfaceMessage(message)) {
            await answerScriptSurface(message, {
              characterNames: () => this.characterNamesOf(document),
              post: (reply) => void Promise.resolve(panel.webview.postMessage(reply)).catch(() => undefined),
              log: (text) => void this.logForDocument(document, text),
            });
          }
          break;

        case "scriptConvert":
          // 脚本の面の入口で開いた画面にだけ答える（ほかの入口の画面はこの用件を送らない）
          if (!scriptSurface) break;
          if (typeof message.text !== "string" || toLf(document.getText()) !== message.text) {
            void vscode.window.showWarningMessage(
              "入力した文字がまだ原稿に入っていないため、変換を始めていません。少し待ってから、もう一度お試しください。"
            );
            break;
          }
          await this.deps.convertToScriptFormat?.(fromUri(document.uri));
          break;

        case "noteFormat":
        case "noteTitle":
          // note の面の入口で開いた画面にだけ答える（ほかの入口の画面はこの用件を送らない）
          if (noteSurface && isNoteSurfaceMessage(message)) {
            answerNoteFormat(
              message,
              (reply) => void Promise.resolve(panel.webview.postMessage(reply)).catch(() => undefined),
              (text) => void this.logForDocument(document, text)
            );
          }
          break;

        case "noteCoverOpen":
        case "noteCoverAsk":
        case "noteCoverSave":
          // 扉絵の窓（設計書6.122）。note の面の入口で開いた画面にだけ答える
          if (noteSurface && isNoteCoverMessage(message)) {
            await answerNoteCover(message, {
              document,
              work: this.deps.workOf(fromUri(document.uri)),
              ask: this.deps.askNoteCoverDesign,
              choices: this.deps.noteCoverChoices,
              left: noteImagesLeft,
              post: (reply) => void Promise.resolve(panel.webview.postMessage(reply)).catch(() => undefined),
              log: (text) => void this.logForDocument(document, text),
              // 保存したら枠を新しい絵へ
              onSaved: () => {
                noteCover.forget();
                void send().catch(() => undefined);
              },
            });
          }
          break;

        case "noteImagePick":
        case "noteImageUris":
        case "noteImageCover":
        case "noteImageSave":
        case "noteImagePlaced":
          // 作者の画像を入れる口（設計書6.69）。note の面の入口で開いた画面にだけ答える
          if (noteSurface && isNoteImageMessage(message)) {
            await answerNoteImage(message, {
              documentUri: document.uri,
              work: this.deps.workOf(fromUri(document.uri)),
              editorMode: isEditorMode(),
              readOnly: readonlyBase !== undefined,
              text: () => toLf(document.getText()),
              writable: () => noteImageWritableIn(document),
              left: noteImagesLeft,
              toWebview: (location) => panel.webview.asWebviewUri(location),
              post: (reply) => void Promise.resolve(panel.webview.postMessage(reply)).catch(() => undefined),
              log: (text) => void this.logForDocument(document, text),
              onCoverSaved: () => {
                noteCover.forget();
                void send().catch(() => undefined);
              },
              // 「まだ無い」と覚えていると、足した行の画像がしばらく出ない
              onImageSaved: (src) => void noteImageCache.delete(src),
            });
          }
          break;

        case "notePreview":
          // **開いたその場で組んで返す**（次に打つまで空のままにしない）
          notePreviewWanted = message.on;
          if (notePreviewWanted) await send();
          break;

        case "caret": {
          // **覚えるのはこちら。** 画面はファイルの場所を知らない
          if (message.line > 0) {
            const filePath = fromUri(document.uri);
            /*
              画面はカーソルを 200ms まとめて送るので、別の話へ替えた直後に裏へ回った面の
              知らせが遅れて届く。前に出た話がもう自分のカーソルを送ったあとなら、それを
              上書きしない——［次へ］が前の話から数え、メモが前の話へ挿さる（1.14.10）。
              捨てるのはこの場合だけ（決まりの理由は `shouldRememberCaret`）
            */
            const isFront = this.deps.isFromFrontText;
            if (!isFront || shouldRememberCaret(filePath, lastCaret?.filePath, isFront)) {
              lastCaret = { filePath, line: message.line };
            }
            // 横のパネル・単話プロットは、受け口が前の本文かを見る（同じ決まり）
            this.deps.onCaretMoved?.(filePath, message.line);
          }
          break;
        }

        case "chat": {
          // 画面の位置はLF空間。文書の位置へ直してから範囲にする
          const source = document.getText();
          await this.deps.openChat(
            document,
            message.start >= 0 && message.end > message.start
              ? new vscode.Range(
                  document.positionAt(fromLfOffset(source, message.start)),
                  document.positionAt(fromLfOffset(source, message.end))
                )
              : undefined
          );
          break;
        }

        case "dictationClean": {
          // 画面の位置はLF空間。文書の位置へ直してから範囲にする（相談と同じ）。
          // **前後は入れ替えて受ける**——画面は「カーソルが開始より前なら
          // 文末まで」に直して送るが、逆さの範囲がここまで来ても壊さない
          const source = document.getText();
          const head = Math.min(message.from, message.to);
          const tail = Math.max(message.from, message.to);
          const range = new vscode.Range(
            document.positionAt(fromLfOffset(source, head)),
            document.positionAt(fromLfOffset(source, tail))
          );
          // **画面と文書が揃っているかを確かめてから渡す。** 打鍵が文書へ
          // 届くのは少し遅れるので、話し終えてすぐ押すと位置だけが先に着く
          // ——ずれた範囲を整えると、口述していないところまで書き換わる。
          // 比べるのはLF空間（画面はCRLFを知らない）
          if (toLf(document.getText(range)) !== message.text) {
            void vscode.window.showWarningMessage(
              "本文の反映を待っています。もう一度お試しください。"
            );
            break;
          }
          await this.deps.dictationClean?.(document, range);
          break;
        }
      }
    });
  }

  /**
   * その原稿を原稿エディタで開いて、行を示す（作者の依頼、2026-08-28）。
   *
   * 「誤字脱字から開く場合は、現在メインで開いているエディターと同じ
   * エディターで開いたうえで場所を示してください」。提案パネルの「飛ぶ」は
   * 素のテキストエディタしか開かず、**縦書きで書いていた面から追い出されて
   * いた**。
   *
   * 引き受けられたときだけ true を返す。false のときは、呼んだ側が
   * これまでどおり素のエディタで開く——**押しても何も起きない、を作らない。**
   *
   * 引き受けるのは次の3つである。
   *
   * 1. その原稿を原稿エディタで開いている（前に出して、行を示す）
   * 2. 開いてはいないが、**いま見ているタブが原稿エディタ**（＝作者は
   *    この画面で書いている）。同じ向きの入口で開いてから示す
   * 3. どちらでもないが、**その原稿が登録された作品の話**である
   *    （作者の指示、2026-08-29「本文ファイルは原稿エディター横書きで開く」）。
   *    作品一覧から開いたときと同じ既定にそろえる
   *
   * 話でないファイル（プロット・設定資料）は、これまでどおり素のエディタへ譲る。
   *
   * **どの枝で降りたかを必ず残す。** 「押しても何も起きない」が実機で
   * 起きたとき（2026-08-29）、どこで止まったのかを示すものが1つも無かった。
   */
  async revealLine(askedPath: string, line: number): Promise<boolean> {
    // 開いていない話は、もう無い名前かもしれない。無ければ知らせてあるので、標準の画面で開き直させない
    const filePath = existingManuscriptTab(manuscriptLedgerKey(askedPath)) ? askedPath : await whereToOpen(askedPath);
    if (filePath === undefined) return true;
    const uri = paths.toUri(filePath);
    const key = manuscriptLedgerKey(filePath);

    const open = openManuscripts.get(key);
    if (open) {
      /*
        **列を渡して前に出す**（作者の実機、2026-10-03。3回目）。列なしの
        `reveal()` は「いま前面の列」へ開く——校正・メモパネル（右の列）の行を
        押すと、右の列に同じ原稿のタブができて画面がそちらへ移り、左が空白で
        残った。新しい面は作られない（resolve されない）ので、6.25.11 の
        「2枚目」の記録にも出なかった
      */
      bringManuscriptForward(open, key);
      open.revealLine(line);
      return true;
    }
    logForFile(
      filePath,
      `原稿エディタ：${filePath} は台帳にありません（鍵: ${key}）。開き直します。`
    );

    // タブが既にあれば、そのタブを前に出す（同じ原稿の2枚目を作らない。6.25.11）
    const viaTab = await this.revealInExistingTab(filePath, line);
    if (viaTab !== undefined) return viaTab;

    // **いま開いている向きが最優先**（縦書きで書いている人の画面を横にしない）。
    // 前に出ているのがパネル（右の列）なら、最後に前へ出ていた原稿の向きを使う
    // （向きは入口でなく画面の見た目で見る。`writingManuscriptViewType`）。
    // どちらも無ければ、その作品のタイプに合わせた入口で開く（設計書6.70）。
    // 台本の話は、向きに関わらず脚本の面で開く（設計書6.70.3。revealViewTypeFor）
    const episodeWork = await this.registeredEpisodeWork(filePath);
    // 作者が選んだ画面（作品の記録・種類の記録）があれば、それが先（設計書6.25.5）
    const viewType =
      (episodeWork && (await decidedOpeningViewType(episodeWork, filePath))) ??
      revealViewTypeFor(
        episodeWork ? await kindOf(episodeWork) : undefined,
        episodeWork !== undefined,
        writingManuscriptViewType()
      );
    if (!viewType) {
      logForFile(
        filePath,
        `原稿エディタ：${filePath} は作品の話ではないため、素のエディタへ譲ります。`
      );
      return false;
    }

    /*
      **開く列を決めてから開く**（作者の報告、2026-09-19）。ここも列を
      渡しておらず、VS Code の既定どおり「いま前面の列」へ開いていた。
      シーンメモのパネル（原稿の右）から、まだ開いていない話へ飛ぶと、
      原稿がパネルの列へ飛び込んで左の面が置き去りになる。
      既に開いている面を前に出す道（上の `open`）も、列を渡さないと同じことが
      起きる（0.96.19 で列を渡すようにした）。
    */
    const choice = columnForLocation(filePath);
    logForFile(
      filePath,
      `原稿エディタ：${filePath} を開きます（${choice.reason}）。`
    );
    await openManuscriptFile(uri, viewType, choice.column);
    /*
      **台帳に載るまで待つ。**

      台帳へ載せるのは `resolveCustomTextEditor` で、そちらは非同期に走る。
      `openWith` が戻った時点で載っている保証は無く、載っていないと false を
      返して、呼び出し側が**同じファイルを素のエディタでも開く**（1つの原稿が
      2つの面で開く）。開いた直後に取りに行くのが早すぎるだけなので、
      少しだけ待てばよい。
    */
    const opened = await waitFor(() => openManuscripts.get(key));
    // **開けなかったときは引き受けない。** ここで true を返すと、
    // 押しても何も起きないまま終わる（素のエディタへも行かない）
    if (!opened) {
      logForFile(
        filePath,
        `原稿エディタ：${filePath} を開けなかったため、行を示せませんでした（鍵: ${key}）。`
      );
      return false;
    }
    opened.revealLine(line);
    return true;
  }

  /**
   * 台帳に無い原稿でも、**タブが既にあるなら、そのタブを前に出して**行を示す
   * （作者の報告、2026-10-03。設計書6.25.11）。
   *
   * 台帳に無くてもタブが残っていることがある——背景でまだ画面が作られて
   * いないタブや、台帳から落ちた面である。ここで別の入口（縦と横）や別の列を
   * 渡すと、VS Code は**同じ原稿の2枚目**を作る。同じ入口・同じ列の
   * `openWith` は前に出すだけで済む（1.138.0 で確かめた）。
   *
   * @returns タブが無ければ undefined（呼んだ側が今までどおり開く）。
   *   あれば、示せたかどうか
   */
  private async revealInExistingTab(
    filePath: string,
    line: number
  ): Promise<boolean | undefined> {
    const key = manuscriptLedgerKey(filePath);
    const existing = existingManuscriptTab(key);
    if (!existing) return undefined;
    // 前に出すのは共通の口に任せる（タブの入口と列を使う。記録もそちらが残す）
    await openManuscriptFile(filePath, existing.viewType, existing.column);
    const shown = await waitFor(() => openManuscripts.get(key));
    if (!shown) {
      // 拡張機能ホストが起動し直したあとの面は、つながり直さない
      logForFile(
        filePath,
        `原稿エディタ：${filePath} のタブを前に出しましたが、画面とつながりませんでした（鍵: ${key}）。`
      );
      return this.askDisconnectedReveal(filePath, key, existing, line);
    }
    shown.revealLine(line);
    return true;
  }

  /**
   * 飛び先の原稿の画面がつながりの切れたものだったとき、どうするかを作者に訊く
   * （作者の裁定 2026-10-15。設計書6.25.11）。
   *
   * **素のエディタへは譲らない。** 譲ると同じ話の2枚目ができ、どちらで書けば
   * よいのか分からなくなる（0.106.6 までの振る舞い）。
   *
   * **黙ってタブを閉じない。** 届いていなかった字の控えは切れた画面の中
   * （`setState`）にしか無く、タブを閉じると消える。こちらからは控えがあるか
   * どうかも分からない（画面の知らせは前の拡張機能ホストへ送られている）。
   * だから既定は［ウィンドウを再読み込み］（控えが残る）にして、その行は
   * 再読み込みのあとに示す（`core/manuscriptReloadJump.ts`）。
   *
   * 閉じて開き直す道も残す。ただし**1回目は閉じない**——閉じる前に作者自身が
   * 切れた画面の［本文をコピー］を押す必要があり、問いの窓が開いている間は
   * 画面を触れないため、コピーしてからもう一度選んでもらう。2回目の問いで
   * 「コピーした」と答えたときだけ閉じる。
   *
   * @returns いつも true（取りやめでも、素のエディタは開かない）
   */
  private async askDisconnectedReveal(
    filePath: string,
    key: string,
    existing: { viewType: string; column: vscode.ViewColumn },
    line: number
  ): Promise<boolean> {
    const name = paths.basename(filePath);
    const copied = this.copyAskedKeys.has(key);
    const closeItem = copied ? COPIED_CLOSE_AND_REOPEN_ITEM : CLOSE_AND_REOPEN_ITEM;
    const choice = await vscode.window.showWarningMessage(
      `「${name}」の原稿エディターは、拡張機能の再起動で接続が切れています。`,
      {
        modal: true,
        detail:
          `ウィンドウを再読み込みすると、再接続してから${line}行目を示します。` +
          "届いていなかった文字も、開き直したときに［戻す］で取り戻せます。\n\n" +
          "タブを閉じて開き直すこともできます。ただし、届いていなかった文字の一時保存が消えるため、" +
          "先に原稿エディターの［本文をコピー］でコピーし、別の場所に保存してください。",
      },
      RELOAD_WINDOW_ITEM,
      closeItem
    );

    if (choice === RELOAD_WINDOW_ITEM) {
      // 覚えてから再読み込みする（再読み込みでこの拡張機能も読み込み直される）
      await this.writeReloadJump(makeManuscriptReloadJump(key, line, new Date()));
      logForFile(
        filePath,
        `原稿エディタ：${filePath} の画面がつながっていないため、ウィンドウを再読み込みします（再読み込みのあと${line}行目を示す）。`
      );
      await vscode.commands.executeCommand("workbench.action.reloadWindow");
      return true;
    }

    if (choice === CLOSE_AND_REOPEN_ITEM) {
      this.copyAskedKeys.add(key);
      logForFile(
        filePath,
        `原稿エディタ：${filePath} を閉じて開き直す前に、本文のコピーを頼みました。`
      );
      await vscode.window.showInformationMessage(
        "閉じる前に、接続の切れた原稿エディターで［本文をコピー］を押してください。",
        {
          modal: true,
          detail:
            "コピーしたら、もう一度その行を選んでください。［コピーしたので、閉じて開き直す］が選べます。\n\n" +
            "画面の上に「前回、原稿に入らなかった文字があります」が出ているときも、閉じると消えます。" +
            "迷ったら、閉じずに［ウィンドウを再読み込み］を選んでください。",
        }
      );
      return true;
    }

    if (choice === COPIED_CLOSE_AND_REOPEN_ITEM) {
      this.copyAskedKeys.delete(key);
      await this.closeAndReopenDisconnected(filePath, key, existing, line);
      return true;
    }

    // 取りやめ（Esc）。素のエディタも開かない——開くと同じ話の2枚目ができる
    logForFile(
      filePath,
      `原稿エディタ：${filePath} の画面がつながっていませんが、作者が取りやめたので何もしません。`
    );
    return true;
  }

  /**
   * つながりの切れた画面のタブを閉じ、同じ列・同じ入口で開き直してその行を示す
   * （`reopenForRescue` と同じ道。ただし控えは受け取れない——切れた画面とは
   * 話せないので、作者に先にコピーしてもらっている）。
   */
  private async closeAndReopenDisconnected(
    filePath: string,
    key: string,
    existing: { viewType: string; column: vscode.ViewColumn },
    line: number
  ): Promise<void> {
    const tab = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .find(
        (candidate) =>
          candidate.input instanceof vscode.TabInputCustom &&
          candidate.input.viewType === existing.viewType &&
          manuscriptLedgerKey(candidate.input.uri) === key
      );
    if (!tab) {
      logForFile(
        filePath,
        `原稿エディタ：${filePath} を開き直そうとしましたが、タブが見つかりませんでした。`
      );
      return;
    }
    // VS Code の普通の閉じ方で閉じる（未保存なら保存するかを作者が選べる）
    const closed = await vscode.window.tabGroups.close(tab);
    if (!closed) {
      logForFile(
        filePath,
        `原稿エディタ：${filePath} のタブが閉じられなかったため、開き直しを取りやめました。`
      );
      return;
    }
    logForFile(
      filePath,
      `原稿エディタ：${filePath} のつながりの切れたタブを閉じ、${existing.column}列目へ開き直します（入口: ${existing.viewType}）。`
    );
    // 共通の口を通す（タブはもう無いので、渡した入口と列で新しく開く。6.25.11）
    await openManuscriptFile(filePath, existing.viewType, existing.column);
    const opened = await waitFor(() => openManuscripts.get(key));
    if (!opened) {
      logForFile(
        filePath,
        `原稿エディタ：${filePath} を開き直しましたが、画面とつながらず、行を示せませんでした。`
      );
      return;
    }
    opened.revealLine(line);
  }

  /**
   * その原稿が、登録された作品の「話」なら、その作品。
   *
   * **開く画面を決めるのは中身であって、拡張機能の都合ではない。**
   * 本文（話）なら原稿エディタ、それ以外（プロット・設定資料）は
   * 素のエディタ、という切り分けを、作品一覧と同じ基準で行う。
   *
   * **作品まで返す。** 開く向きの既定はタイプで決まる（設計書6.70）ので、
   * 「話かどうか」だけでは足りない。
   *
   * 走査は、その原稿を原稿エディタで開いていないときにしか通らない
   * （開いていれば台帳で当たる）ので、飛ぶたびに走ることはない。
   */
  private async registeredEpisodeWork(
    filePath: string
  ): Promise<WorkEntry | undefined> {
    try {
      const found = await this.deps.highlighter.indexFor(filePath);
      if (!found) return undefined;
      const { episodes } = await scanWork(found.work);
      const isEpisode = episodes.some((episode) =>
        samePath(episode.filePath, filePath)
      );
      return isEpisode ? found.work : undefined;
    } catch (error) {
      // **走査に失敗しても、飛べなくならない。** 素のエディタへ譲る
      logForFile(
        filePath,
        `原稿エディタ：${filePath} が作品の話かを確かめられませんでした（${
          error instanceof Error ? error.message : String(error)
        }）。`
      );
      return undefined;
    }
  }

  /**
   * 画面の本文を文書へ返す。**変わった1か所だけ**を当てる。
   */
  /**
   * 外で書き換わった本文を、VS Code が読み直したかを確かめる。
   *
   * 読み直されていなければ画面は古いままで、そこから書くと外の変更を
   * 巻き戻しかねない（保存時の VS Code の照合で止まりはする）。直せは
   * しないので、**ログに残して原因を追えるようにする。**
   * 打ちかけ（未保存）の文書は VS Code が読み直さない決まりなので見ない。
   */
  private async verifyReloaded(document: vscode.TextDocument): Promise<void> {
    if (document.isClosed || hasUnsavedEdits(document)) return;
    let disk: string;
    try {
      disk = (await readTextFile(fromUri(document.uri))).text;
    } catch {
      // 削除→作り直しの途中。作り直しの知らせで改めて確かめる
      return;
    }
    if (disk === toLf(document.getText())) return;
    await this.logForDocument(
      document,
      `原稿エディタ：${paths.basename(fromUri(document.uri))} が外で書き換えられましたが、VS Code が文書を読み直していません（画面が古いままの恐れ。閉じて開き直してください）`
    );
  }

  /**
   * 原稿エディタのログを、**その原稿の作品の `actions.log` へ**残す
   * （49 の指摘、2026-09-08：この画面は `useLogFile` を一度も呼んでおらず、
   * 「変換中の本文を捨てた」「外で変わった」の手がかりが出力チャンネルにしか
   * 出ていなかった——出力チャンネルは VS Code を閉じると消える）。
   *
   * 書き先は呼ぶたびに引き直す。ほかの機能が別の作品のログへ向け直して
   * いることがあるためで、覚えておくと別の作品のファイルへ書く。
   * 作品が引けなければ、これまでどおり出力チャンネルだけに出る。
   */
  private async logForDocument(
    document: vscode.TextDocument,
    text: string
  ): Promise<void> {
    // 共有の書き先は動かさず、呼び出しごとに作品の書き先を持つ（0.127.3 のあと）。
    // 登録簿で引けなければ、設定資料の索引でも引いてみる
    const filePath = fromUri(document.uri);
    let folder = this.deps.workOf(filePath)?.folderPath;
    if (!folder) {
      try {
        folder = (await this.deps.highlighter.indexFor(filePath))?.work
          .folderPath;
      } catch {
        // 作品を引けなくてもログは出す
      }
    }
    if (folder) workLog(folder).line(text);
    else logLine(text);
  }

  /**
   * 画面の本文を文書へ当てる。
   *
   * @returns `"applied"`＝差を当てて、文書が画面の本文になった。`"noop"`＝変わる所が
   *   無かった。`"failed"`＝VS Code が当てられなかったと返した。`"ignored"`＝当てたと
   *   返したのに文書が未保存にならなかった（読み取り専用の原稿。保存されない）。
   *   画面へ「入ったか」を返すのに使う（設計書6.25.9）
   */
  private async applyEdit(
    document: vscode.TextDocument,
    next: string
  ): Promise<"applied" | "noop" | "failed" | "ignored"> {
    // **差分はLF空間で取り、位置だけを文書の空間へ戻す**（core/eolSpace.ts）。
    // 文書ぜんたいをCRLFへ揃えてから差分を取ると、LFだけの行が混ざった
    // ファイルでは、その行から打った位置までが丸ごと差分になり、
    // **触っていない行の改行まで書き換わる**
    const edit = computeDocumentEdit(
      document.getText(),
      next,
      document.eol === vscode.EndOfLine.CRLF
    );
    if (!edit) return "noop";

    const change = new vscode.WorkspaceEdit();
    change.replace(
      document.uri,
      new vscode.Range(
        document.positionAt(edit.start),
        document.positionAt(edit.end)
      ),
      edit.insert
    );
    /*
      当てている間に、未保存の印が一度でも付いたか。**あとで見るだけでは足りない**
      （2026-12-11）——書き込みの途中で当てると、当てて付いた印が、書き終わりの知らせで
      すぐ下りる。印が無いので読み取り専用と取り違え、入った字を「入らなかった」と言う
    */
    let dirtySeen = false;
    const watching = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() === document.uri.toString() && document.isDirty) {
        dirtySeen = true;
      }
    });
    try {
      return await this.applyDocumentEdit(document, change, edit, () => dirtySeen || document.isDirty);
    } finally {
      watching.dispose();
    }
  }

  /** `applyEdit` の続き。差を当てて、文書が受け取ったかまでを見る */
  private async applyDocumentEdit(
    document: vscode.TextDocument,
    change: vscode.WorkspaceEdit,
    edit: { start: number; end: number },
    takenByDocument: () => boolean
  ): Promise<"applied" | "failed" | "ignored"> {
    const applied = await vscode.workspace.applyEdit(change);
    if (!applied) {
      // **黙って捨てない。** 当たらなかった場合、このあと文書の側の本文が
      // 画面へ送り返され、打った内容が消えたように見える。理由が残っていないと
      // 「勝手に消えた」としか分からない
      logForFile(
        fromUri(document.uri),
        `原稿エディタ：打った内容を文書へ当てられませんでした（${edit.start}〜${edit.end}）。`
      );
      return "failed";
    }
    /*
      **true が返っても、入ったとは限らない。** 設定 files.readonlyInclude で
      読み取り専用になった原稿では、applyEdit は true を返し文書（メモリ上）の
      本文も変わるのに、**未保存の印が付かず、保存もされない**（2026-10-15、
      画面の自動テストで確かめた。本文を見比べても気づけない）。入ったと返すと、
      画面は字を手放し、［保存］は「保存しました」と言い、閉じても確認が出ないまま
      字が消える。差のある便を当てたのに未保存にならなければ、入らなかったことに
      する（core/manuscriptSave.ts の editTakenByDocument）
    */
    if (!(await editTakenByDocument(takenByDocument))) {
      logForFile(
        fromUri(document.uri),
        `原稿エディタ：打った内容を文書へ当てたのに、文書が未保存になりませんでした（${edit.start}〜${edit.end}。原稿が読み取り専用の見込み。保存されません）。`
      );
      return "ignored";
    }
    return "applied";
  }

  /**
   * 編集部が校閲中の話か（作者モードのときだけ）。**打ったときに確かめて知らせる**
   * （1分に1回まで。［連携を解除…］を添える）。開いたときは画面の帯で知らせる
   * （`manuscriptReviewLock.ts`。0.139.0）。帯が出ていれば画面は字を打たせないので、
   * ここへ来るのは画面の止め方の抜け道（変換の字など）か、鍵が画面へ届く前の打鍵である。
   */
  private async lockedByEditor(document: vscode.TextDocument): Promise<boolean> {
    if (isEditorMode()) return false;
    const filePath = fromUri(document.uri);
    const work = this.deps.workOf(filePath);
    if (!work) return false;
    let lock;
    try {
      lock = await editorLockOf(work, filePath);
    } catch {
      return false;
    }
    if (!lock) return false;
    const key = `locked:${document.uri.toString()}`;
    const now = Date.now();
    const last = this.editRejectedNotified.get(key);
    if (last === undefined || now - last >= 60_000) {
      this.editRejectedNotified.set(key, now);
      /*
        名前は帯と同じ GitHub の名前（git の名前は出さない。0.141.1）。名前を読むのを待たずに
        返す——打った字を入れないと決めるのを、知らせの文を組む読みで遅らせない
      */
      const held = lock;
      void reviewLockDetailFor(work, held)
        .then((detail) =>
          vscode.window.showWarningMessage(
            `「${paths.basename(filePath)}」は編集者が校閲中のため、編集できません（${detail}）。`,
            "連携を解除…"
          )
        )
        .then((action) => {
          if (action === "連携を解除…") {
            void vscode.commands.executeCommand("novelai.revokeEditorAccess", { type: "work", work });
          }
        });
    }
    return true;
  }

  /** 最後に「入れられませんでした」と知らせた時刻（原稿ごと） */
  private readonly editRejectedNotified = new Map<string, number>();

  /**
   * 打った字を文書へ入れられなかったことを、作者に知らせる（設計書6.25.9）。
   *
   * **ログだけでは足りない。** 作者はログを見ないまま閉じる（2026-09-28 の
   * 報告では、画面にだけ残った字が×で消えた）。画面の帯（届かない便を
   * 見張っている）と同じことを、VS Code の知らせでも出す——画面の側が
   * 動いていない場合にも見えるようにするため。
   *
   * **1分に1回まで。** 打つたびに失敗していると、語ごとに知らせが積もる。
   */
  /**
   * 画面の［保存］（設計書6.25.9。作者の裁定 2026-10-01）。
   *
   * **頼まれた便まで当て終わってから保存する**（順序と判定は
   * `core/manuscriptSave.ts`）。保存は VS Code の `document.save()` に任せる
   * ——文字コード・改行の保持と、外での変更との突き合わせは VS Code の
   * 保存の道がすでに持っている（Ctrl+S と同じ道。原稿へ自前で書かない）。
   *
   * 結果は字数つきで画面へ返し、操作ログへ1行残す。返せなくても（画面が
   * 閉じた）記録は残す。
   */
  private async saveFromButton(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    seq: number,
    tracker: AppliedTracker,
    /** 画面の番号を、本体の通しの番号に直す（当て終わりはそちらで数えている） */
    pageSeq: PageSeq,
    /** 差のある便を当てたのに、未保存にならなかったか（読み取り専用の原稿） */
    editNotTaken: () => boolean,
    /** この原稿が書き終わった回数 */
    savedCount: () => number,
    /** 保存の結果を渡し、続けて同期を始めてよいかを訊く（［保存・同期］。設計書6.124.4） */
    takeSync: (saved: boolean) => boolean
  ): Promise<void> {
    const target = typeof seq === "number" ? seq : 0;
    // 受付を返す待ちより先に直す（待つ間に画面が読み込み直すと、土台が変わる）
    const lastEdit = pageSeq.fromPage(target);
    /*
      **受け取ったその場で受付を返す**（本体の判断、2026-10-01）。画面は受付を
      3秒、結果を30秒待つ。結果だけを返すと、保存に時間がかかったときに
      「拡張機能に届いていません」と誤って出る
    */
    try {
      await panel.webview.postMessage({ type: "saveAccepted", seq: target });
    } catch {
      // 閉じた画面へは返せない。保存は続ける（頼まれた保存はする）
    }
    const result = await runSaveRequest(target, {
      waitApplied: () => tracker.waitFor(lastEdit, SAVE_APPLY_WAIT_MS),
      isDirty: () => document.isDirty,
      save: () => Promise.resolve(document.save()),
      // 内訳の「このファイル」と同じ数え方（画面に出す数と食い違わせない）
      text: () => toLf(document.getText()),
      chars: (text) => countForDisplay(text, extensionOf(document), memoMarkersOf(document)),
      savedCount,
      /*
        当てたのに未保存にならず、保存もされていない＝読み取り専用の原稿
        （2026-10-15）。ふつうの原稿では立たない
      */
      appliedButNeverSaved: editNotTaken,
      savedOnDisk: (text) => fileHolds(fromUri(document.uri), text),
    });
    await this.logForDocument(
      document,
      `原稿エディタ：${paths.basename(fromUri(document.uri))} を${describeSaveResult(result)}`
    );
    const syncing = takeSync(result.ok);
    if (syncing) result.syncing = true;
    try {
      await panel.webview.postMessage(result);
    } catch {
      // 閉じた画面へは返せない。記録は上で残した
    }
    // 保存の結果を返してから始める。**待たない**（確認の窓が開いている間、画面の頼みを止めない）
    if (syncing) this.deps.syncTarget?.sync(fromUri(document.uri));
    /*
      **作者が自分で保存したと言えるのは、この道だけ**（設計書6.69「記事の題をファイル名へ」）。
      Ctrl+S も画面が拾ってここへ来る（askSave）。VS Code の保存の知らせの理由（Manual）では、
      同期や検知の前にこちらが呼ぶ `document.save()` と見分けられない。答えは待たない
    */
    if (result.ok && this.viewType === MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE) {
      this.deps.noteSavedByAuthor?.(document);
    }
  }

  /** 名前を変えている間に押された保存を、新しい名前の原稿で済ませる。できなければ知らせる */
  private async saveRenamed(to: string): Promise<vscode.TextDocument | undefined> {
    try {
      const document = await vscode.workspace.openTextDocument(paths.toUri(to));
      if (!hasUnsavedEdits(document) || (await saveDocument(document)).written) return document;
    } catch (error) {
      logForFile(
        to,
        `原稿エディタ：名前を変える間に頼まれた保存ができませんでした：${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    void vscode.window.showWarningMessage(
      `「${paths.basename(to)}」を保存できていません。もう一度、保存してください。`
    );
    return undefined;
  }

  /**
   * 名前を変えている間に届いた字を、新しい名前の原稿へ当てる（設計書6.69「記事の題をファイル名へ」）。
   * 画面は止めてあるので、ここへ来るのは止める前に確定した変換など、わずかな字だけ。
   * 重なって当てられなければ、新しい面の［戻す］で取り戻せるように控える
   */
  private async carryLateEdit(to: string, base: string, text: string): Promise<void> {
    if (text === base) return;
    const uri = paths.toUri(to);
    let applied = false;
    try {
      const document = await vscode.workspace.openTextDocument(uri);
      const rebased = rebaseScreenEdit(base, text, toLf(document.getText()));
      if (rebased.kind === "apply") {
        const result = await this.applyEdit(document, rebased.text);
        applied = result === "applied" || result === "noop";
      }
    } catch (error) {
      logForFile(
        to,
        `原稿エディタ：名前を変える間に打った字を当てられませんでした：${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    if (applied) {
      logForFile(to, "原稿エディタ：名前を変える間に打った字を、新しい名前の原稿へ入れました。");
      return;
    }
    await this.writeReadonlyRescues(
      putReadonlyRescue(
        this.readReadonlyRescues(),
        makeReadonlyRescue(manuscriptLedgerKey(uri), text, base, Date.now()),
        Date.now()
      )
    );
    void vscode.window.showWarningMessage(
      `「${paths.basename(to)}」の名前を変える間に入力した文字を、原稿へ入れられませんでした。この原稿を閉じて開き直すと、［戻す］で取り戻せます。`
    );
  }

  private warnEditRejected(
    document: vscode.TextDocument,
    /** `"ignored"`＝当てたのに未保存にならなかった（読み取り専用の原稿） */
    kind: "failed" | "ignored"
  ): void {
    const key = document.uri.toString();
    const now = Date.now();
    const last = this.editRejectedNotified.get(key);
    if (last !== undefined && now - last < 60_000) return;
    this.editRejectedNotified.set(key, now);
    const name = paths.basename(fromUri(document.uri));
    if (kind === "ignored") {
      /*
        読み取り専用の原稿（2026-10-15）。送り直しても同じ理由で入らないので、
        何をすればよいか（控える）と、どこで決まっているか（設定）を出す
      */
      void this.logForDocument(
        document,
        `原稿エディタ：${name} へ打った字が入りませんでした（文書が未保存にならない。読み取り専用の見込み）。画面にだけ字が残っています`
      );
      void vscode.window.showWarningMessage(
        /*
          「閉じると消えます」とはもう書かない（作者の裁定、2026-10-15 23時）。拡張機能の
          側にも控えを置くので、7日のうちに同じ原稿を開けば［戻す］で画面へ戻せる。
          それでも原稿ファイルには入らないので、控えるよう頼むのは変えない
        */
        `「${name}」は読み取り専用になっているため、原稿エディターで入力した文字が保存されません。` +
          "画面の下に出ている［本文をコピー］でコピーし、別の場所に保存してください（閉じても、7日のうちに同じ原稿を開けば［戻す］で画面へ戻せます）。" +
          "読み取り専用は VS Code の設定（files.readonlyInclude など）で決まっています。"
      );
      return;
    }
    void this.logForDocument(
      document,
      `原稿エディタ：${name} へ打った字を入れられませんでした。画面にだけ字が残っています`
    );
    void vscode.window.showWarningMessage(
      `原稿エディターで入力した文字を「${name}」へ入れられませんでした。` +
        "画面の字はまだ原稿ファイルに入っていません。閉じる前に、本文の下に出ている" +
        "「本文をコピー」でコピーし、別の場所に保存してください。"
    );
  }

  private async sendCount(
    panel: vscode.WebviewPanel,
    text: string,
    // 画面から届く本文にはファイル名が付いていないので、開いている文書から取る
    document: vscode.TextDocument,
    /** 作品の種類（設計書6.109）。小説・不明なら目安を添えない */
    kind?: WorkKindKey
  ): Promise<void> {
    const ext = extensionOf(document);
    const memoMarkers = memoMarkersOf(document);
    const input: CountInput = {
      text,
      ext,
      markersKey: JSON.stringify(memoMarkers),
      excludeRuby: excludeRubyFromCount(),
      mode: currentCountMode(),
      kind,
    };
    /*
      **同じ本文を二度数えない**（動作の高速化、2026-11-27）。打った1便につき、
      画面の「数えて」（"count" の便）と、文書が変わって本文を送り返すときの
      2回ここへ来る。どちらも同じ本文なので、数えた結果を覚えておいて使い回す。
      **便は2回とも今までどおり送る**（画面に出る字数と、出る時機は変わらない）。
      数えに効くもの（本文・拡張子・メモの印・ルビの扱い・純／総・種類）が
      1つでも違えば数え直す
    */
    const last = this.lastCounts.get(panel);
    let value: number;
    let measure: string | undefined;
    if (last && sameCountInput(last.input, input)) {
      ({ value, measure } = last);
    } else {
      /*
        字数と目安は**同じ数えの結果**から出す（`countForDisplay` と同じ数え方）。
        種類ごとの目安（台本の分数・漫画のページ数など）も、字数と同じ数え方の
        本文（頭書きを外し、ルビは .md のときだけ外す）から測る——字数と
        目安が別の本文を見ていると、同じ話で数字が噛み合わなくなる
      */
      const counts = countEpisodeChars(text, { ext, excludeRuby: input.excludeRuby, memoMarkers });
      value = pickCount(counts, input.mode);
      measure = kind ? measureKindText(kind, text, counts, memoMarkers)?.short : undefined;
      this.lastCounts.set(panel, { input, value, measure });
    }
    try {
      await panel.webview.postMessage({
        type: "count",
        ...(measure ? { measure } : {}),
        // **上の字数と、内訳の「このファイル」はこの数字を使う**（作者の指示、2026-08-29）。
        // 画面側で数え直すと、純／総の設定やルビの扱いが食い違う。
        // 上の帯にも同じ字数を出していたが、重複なので消した（同日の指示）
        value,
      });
    } catch {
      // 数えている間に閉じた画面。出す先が無いだけなので、呼び手へ投げない
    }
  }

  /**
   * 「作品 ◯◯字」と「今日 +◯◯」を送る（作者の指示、2026-08-29）。
   *
   * **打鍵ごとには送らない。** 開いたときと、保存を記録し終えたとき
   * （`refreshManuscriptCounts`）の2回だけ。作品の合計は全話の走査が要り、
   * 1打鍵ごとに数え直すと打つ手が止まる。その間の増減は、画面側が
   * 「このファイルの字数の差」を足して見せる。
   *
   * `fileAtBase` を一緒に送るのは、その差を取るための基準である
   * （測った瞬間のこのファイルの字数）。
   */
  private async sendFootCounts(
    panel: vscode.WebviewPanel,
    document: vscode.TextDocument
  ): Promise<void> {
    const filePath = fromUri(document.uri);
    const found = await this.deps.highlighter.indexFor(filePath);
    // 作品に属さない原稿では、このファイルの字数だけを出す（作品も今日も無い）
    if (!found) return;

    try {
      const stats = await this.deps.workStats(found.work);
      const today = await this.deps.todayFileCount(found.work, filePath);
      const cheer = await this.deps.cheerFor?.(found.work);
      await panel.webview.postMessage({
        type: "counts",
        cheer,
        workTotal: pickCount(stats.totals, currentCountMode()),
        fileAtBase: countForDisplay(
          toLf(document.getText()),
          extensionOf(document)
        ),
        today,
      });
    } catch (error) {
      // **字数が出ないだけで、書くほうは止めない。** 黙って諦めずに残す
      logForFile(
        filePath,
        `原稿エディタ：字数を出せませんでした（${
          error instanceof Error ? error.message : String(error)
        }）。`
      );
    }
  }

  /**
   * 読み仮名の入った `.txt` を開いたら、MD化を勧める（作者の指示、2026-08-29）。
   *
   * **控えめに1度だけ。** 断られたらそのファイルでは二度と出さないし、
   * 断られていなくても、同じ画面で開き直すたびには出さない
   * （`markdownAsked`）。毎回促すと、案内そのものが邪魔になる。
   */
  private async suggestMarkdown(document: vscode.TextDocument): Promise<void> {
    const filePath = fromUri(document.uri);
    if (markdownAsked.has(paths.pathKeyForComparison(filePath))) return;

    const counts = countSiteNotation(document.getText());
    if (
      !shouldSuggestMarkdown(filePath, counts, this.deps.markdownDeclined())
    ) {
      return;
    }
    markdownAsked.add(paths.pathKeyForComparison(filePath));

    const picked = await suggestAction({
      message: describeMarkdownSuggestion(counts),
      runLabel: ".mdにする",
      laterLabel: "今はしない",
      remember: { id: "suggest.markdownConversion" },
    });
    if (picked === "later") {
      await this.deps.declineMarkdown(filePath);
      return;
    }
    if (picked !== "run") return;

    /*
      **先に保存する。** 変換はディスク上のファイルの名前を変えるので、
      打ちかけを抱えたまま変えると、その中身は行き場を失う（開いていた面が
      無くなったファイルを指したままになる）。操作メニューからのMD化も
      同じ手順を踏んでいる（`saveDirtyDocumentsBeforeExtraction`）。
    */
    if (hasUnsavedEdits(document) && !(await document.save())) {
      void vscode.window.showWarningMessage(
        "保存できなかったため、.md にしませんでした。" +
          "保存してから、メニューの「作品執筆 → 原稿整備 → 本文 .md 化」でお試しください。"
      );
      return;
    }

    const converted = await this.deps.convertToMarkdown(filePath);
    if (!converted) return;

    /*
      **元の .txt の面は、変換そのものが閉じている**（0.75.4）。

      以前はここで閉じていたが、そうすると**促しから変換したときだけ**
      面が閉じ、詳細メニューや右クリックからでは残っていた。始末は
      変換の唯一の口（`renamePreservingContent` → `closeRenamedManuscript`）
      へ移してある。閉じる時点は変わらない（新しい .md を開く前）。
    */

    // 変換すると元のファイルは消える（名前が変わる）。同じ入口で開き直す
    await this.openAsManuscript(converted);
  }

  /**
   * 改行コードが作品の多数派と違ったら、1度だけ知らせる
   * （作者の依頼、2026-09-12。設計書5.4.2）。
   *
   * **こちらからは変えない。** 出すのは案内と「作品ごと揃える」の入口だけで、
   * 実際に書き換えるのは作者が押したときである（保持が原則）。
   *
   * **同じファイルには、この起動中は1度だけ**（`eolNoticeShown`）。
   * 開き直すたびに出すと、案内そのものが読まれなくなる。
   */
  private async noticeEolMismatch(
    document: vscode.TextDocument
  ): Promise<void> {
    const filePath = fromUri(document.uri);
    const key = paths.pathKeyForComparison(filePath);
    if (eolNoticeChecked.has(key)) return;

    // **作品に属さない原稿では出さない。** 比べる相手（多数派）が無い
    const work = this.deps.workOf(filePath);
    if (!work) return;

    // **調べる前に印を付ける。** 揃っていたファイルにも印が残るので、
    // 開き直すたびに全話を読み直すことがなくなる
    eolNoticeChecked.add(key);

    let entries;
    try {
      const episodes = await this.deps.workEpisodes(work);
      entries = episodes.map((episode) => ({
        filePath: episode.filePath,
        eol: episode.eol ?? null,
        hasMixedEol: episode.hasMixedEol ?? false,
      }));
    } catch {
      // 走査できなくても、書くほうは止めない
      return;
    }

    const mine = entries.find(
      (entry) => paths.pathKeyForComparison(entry.filePath) === key
    );
    if (!mine || mine.eol === null) return;

    const audit = auditEol(entries);
    if (audit.majority === null) return;
    const differs = audit.differing.some(
      (differing) => paths.pathKeyForComparison(differing) === key
    );
    if (!differs) return;

    const majorityCount = entries.filter(
      (entry) =>
        !entry.hasMixedEol &&
        entry.eol === audit.majority &&
        paths.pathKeyForComparison(entry.filePath) !== key
    ).length;

    const picked = await suggestAction({
      message: describeEolMismatch({
        eol: mine.eol,
        hasMixedEol: mine.hasMixedEol,
        majority: audit.majority,
        majorityCount,
      }),
      runLabel: "作品ごと揃える",
      laterLabel: "今はしない",
      remember: { id: "suggest.eolUnify" },
    });
    if (picked !== "run") return;

    // **作品を指定して呼ぶ。** 引数無しだと作品選択からやり直させてしまう
    await vscode.commands.executeCommand("novelai.unifyEol", {
      type: "work" as const,
      work,
    });
  }

  /**
   * 選んだところにルビ・傍点を入れる。
   *
   * **「読む」面から押されたときは、位置が分からない。**
   * 組み立てたHTMLの選択範囲を本文の位置へ戻すのは当てにならない
   * （ルビの読み仮名や色分けの印が混ざる）ので、そのときは
   * 「書く面で選んでください」と断る。黙って別のところへ入れない。
   */
  private async insertRuby(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    message: { text: string; start: number; end: number; ask?: number },
    kind: "ruby" | "emphasis"
  ): Promise<void> {
    const label = kind === "ruby" ? "ルビ" : "傍点";
    const filePath = fromUri(document.uri);

    /*
      **傍点の付いた所で押されたら、外す**（作者の裁定、2026-10-03。設計書6.34.2）。
      `.txt` の確認より先に見る——`.txt` の傍点（《《強調》》）は付けられないが、
      外すのは字を残すだけなので、どちらの書き方でも迷わない。
    */
    if (
      kind === "emphasis" &&
      message.start >= 0 &&
      (await this.removeEmphasisIfAny(document, panel, message))
    ) {
      return;
    }

    /*
      **ルビは `.txt` でも入れられる**（作者の裁定、2026-09-15。0.64.6）。
      `.txt` には投稿サイトの書き方（`｜漢字《かんじ》`）で入るので、
      そのまま貼れば今までどおりルビになる——**書き方をファイルに合わせる**
      ことで、「投稿サイトから持ってきた形をそのまま保つ」という元の狙いは
      保たれる。

      **傍点だけは `.md` のまま。** `.txt` の傍点はサイトごとに書き方が違い
      （カクヨムは `《《強調》》`、なろうは `｜強調《・・》`）、
      どちらで書くかを決められない。
    */
    if (kind === "emphasis" && !filePath.toLowerCase().endsWith(".md")) {
      void vscode.window.showWarningMessage(
        `${label}はMarkdown（.md）のファイルで使えます。`,
        {
          modal: true,
          detail:
            "テキスト（.txt）では、傍点の書き方が投稿サイトごとに違うため、" +
            "どちらで書くかを決められません。\n" +
            "（ルビを振る・直すのは .txt のままでもできます）\n\n" +
            // **できない約束をしない**（0.51.8。作者の報告、2026-09-08）。
            // ここは「中身は1文字も変わりません」と言っていたが、MD化は
            // 投稿サイトの書き方のルビ・傍点を直す（設計書6.12.4）。
            // 言い方は `core/markdownConversion.ts` の促しと揃える
            "メニューの「作品執筆 → 原稿整備 → 本文 .md 化」で" +
            "変えられます（変わるのは読み仮名の書き方だけで、" +
            "本文の言葉は1文字も変わりません）。",
        }
      );
      return;
    }

    if (message.start < 0) {
      void vscode.window.showInformationMessage(
        `${label}は「書く」面で入れてください。` +
          "読む面では、組み立てた表示の上で選択しているため、" +
          "本文のどこを指しているかを確認できません。"
      );
      return;
    }

    // 画面の位置はLF空間なので、文書の位置へ直してから使う。
    // 直さないと、CRLFの原稿では1行につき1文字ずつ後ろを指し、
    // 下の「今もその文字か」の確認が必ず落ちてルビが振れなかった
    const original = document.getText();
    let start = fromLfOffset(original, message.start);
    let end = fromLfOffset(original, message.end);
    let base = message.text;

    /*
      **すでにルビがあるところで「ルビを振る」は、編集である**（設計書6.34.2）。
      作者の報告（2026-09-12）：「ルビがあるところを選択してルビを打とうとすると、
      重ねられませんと出ます。ユーザーがその操作をするときは編集したいんだと
      思います」。どの記法を指しているかの判定は `findRubyAt` の1か所に置く。

      **編集にするのは、選択が記法の内側に収まっているときだけ。**
      `あ{漢字|かんじ}い` を丸ごと選んだときに編集にすると「あ」「い」が
      黙って落ちるし、新規に振ると記法が入れ子になる。どちらも原稿を壊すので、
      はみ出す選択は何もせずに断る。
    */
    const nearby =
      kind === "ruby" ? findRubyAt(original, start, end) : undefined;
    if (nearby && !nearby.contained) {
      void vscode.window.showInformationMessage(
        "ルビの上には重ねられません。ルビを1つだけ選ぶと読みを直せます。"
      );
      return;
    }
    const editing = nearby;
    if (editing) {
      start = editing.start;
      end = editing.end;
      // 照合（下の「今もその文字か」）は記法まるごとで行う
      base = original.slice(editing.start, editing.end);
    }

    if (!editing && start === end) {
      if (kind === "emphasis") {
        void vscode.window.showInformationMessage(
          "傍点を付ける文字を選んでから実行してください。"
        );
        return;
      }
      // ルビは、直前の漢字のまとまりを拾う（普通のエディタと同じ扱い）
      const before = original.slice(0, start);
      const match = before.match(/[一-鿿々々ヶ]+$/u);
      if (!match) {
        void vscode.window.showInformationMessage(
          "ルビを振る文字を選んでから実行してください。" +
            "（漢字の直後なら、選ばなくても拾います）"
        );
        return;
      }
      start -= match[0].length;
      base = match[0];
    }

    let inserted: string;
    if (editing) {
      const reading = await askText({
        title: `「${editing.base}」の読みを直す`,
        prompt: "空にして確定すると、ルビを外します",
        // いまの読みを入れておく。直したいのは多くの場合1文字である
        value: editing.reading,
        placeHolder: "よみがな",
        // **空だけは通す**（ルビを外す道）。それ以外の検算は今までどおり
        validateInput: (value) =>
          value.trim()
            ? (validateRuby(editing.base, value) ?? undefined)
            : undefined,
      });
      // Esc（undefined）は何もしない。空文字は「外す」なので通す
      if (reading === undefined) return;
      // **元の書き方のまま戻す**（0.64.6）。`.txt` の `｜漢字《かんじ》` を
      // `{漢字|かんじ}` に変えると、投稿サイトへ貼ってもルビにならない
      inserted = rubyEditReplacement(editing.base, reading, editing.notation);
    } else if (kind === "ruby") {
      const reading = await askText({
        title: `「${base}」の読み`,
        prompt: "ひらがな・カタカナで入力してください",
        placeHolder: "よみがな",
        validateInput: (value) => validateRuby(base, value) ?? undefined,
      });
      if (!reading) return;
      // **書き方はファイルの種類で決める**（0.64.6）
      inserted = rubyEditReplacement(
        base,
        reading,
        rubyNotationFor(filePath)
      );
    } else {
      const problem = validateEmphasis(base);
      if (problem) {
        void vscode.window.showWarningMessage(problem);
        return;
      }
      inserted = `{{${base}}}`;
    }

    // **入れる直前に、選んだところが今もその文字かを確かめる。**
    // 読みを打っている間に、別の経路で本文が変わっていることがある
    const now = document.getText().slice(start, end);
    if (now !== base) {
      void vscode.window.showWarningMessage(
        `${label}を入れませんでした。` +
          "読みを入力している間に本文が変わったため、" +
          "選んだところが同じ文字ではなくなっています。"
      );
      return;
    }

    const change = new vscode.WorkspaceEdit();
    change.replace(
      document.uri,
      new vscode.Range(document.positionAt(start), document.positionAt(end)),
      inserted
    );
    // **入れられたかを確かめる。** 直前のハッシュ照合を通っても、
    // 書き込みそのものは失敗しうる（文書が閉じられた・読み取り専用）。
    // 見ないまま先へ進むと、入っていないのに選び直しだけが起きて、
    // 作者には「振ったのに反映されない」としか見えない
    // （シーンメモの挿入と同じ扱いに揃える。0.28.2）
    if (!(await vscode.workspace.applyEdit(change))) {
      logForFile(
        fromUri(document.uri),
        `${label}：${fromUri(document.uri)} の ${start}〜${end} に入れられませんでした。`
      );
      void vscode.window.showWarningMessage(
        `${label}を入れられませんでした。もう一度お試しください。`
      );
      return;
    }

    // 入れたところを選び直す。続けて直したくなることが多い。
    // **画面へ返す位置はLF空間へ戻す**（入れた記法に改行は無いので、
    // 長さはどちらの空間でも同じ）
    const lfStart = toLfOffset(document.getText(), start);
    await panel.webview.postMessage({
      type: "select",
      ask: message.ask,
      start: lfStart,
      end: lfStart + inserted.length,
      // どの本文での位置か（画面へは、この知らせのほうが本文より先に届く）
      forText: screenTextHash(toLf(document.getText())),
    });
  }

  /**
   * 選んだ範囲に傍点が1字でも掛かっていれば、その傍点を外す（設計書6.34.2）。
   *
   * **記法だけを消して字は残す。** 掛かった傍点が複数あれば、全部を1回の
   * 書き換えで外す（Ctrl+Z 1回で戻る）。書き換えは打鍵やルビと同じく
   * 開いている文書への `WorkspaceEdit`（作者自身の編集なので取り消しが効く）。
   *
   * @returns 傍点が掛かっていた（外した・外せなかったを問わず、付ける道へは進まない）
   */
  private async removeEmphasisIfAny(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    message: { start: number; end: number; ask?: number }
  ): Promise<boolean> {
    // 画面の位置はLF空間。文書の位置へ直してから探す（ルビと同じ）
    const original = document.getText();
    const start = fromLfOffset(original, message.start);
    const end = fromLfOffset(original, message.end);
    const spans = findEmphasisSpans(
      original,
      start,
      end,
      notationModeFor(fromUri(document.uri))
    );
    if (spans.length === 0) return false;

    // 探したのと同じ本文へ、間を置かずに当てる（読みを訊く間が無いので、
    // ルビのような「今もその文字か」の確かめは要らない）
    const change = new vscode.WorkspaceEdit();
    for (const span of spans) {
      change.replace(
        document.uri,
        new vscode.Range(
          document.positionAt(span.start),
          document.positionAt(span.end)
        ),
        span.base
      );
    }
    if (!(await vscode.workspace.applyEdit(change))) {
      logForFile(
        fromUri(document.uri),
        `傍点：${fromUri(document.uri)} の ${start}〜${end} の傍点を外せませんでした。`
      );
      void vscode.window.showWarningMessage(
        "傍点を外せませんでした。もう一度お試しください。"
      );
      return true;
    }

    // 外したところ（字だけになった範囲）を選び直す。付け直したくなったら
    // そのままもう一度押せばよい
    const first = spans[0];
    const last = spans[spans.length - 1];
    const removed = spans.reduce(
      (sum, span) => sum + (span.end - span.start - span.base.length),
      0
    );
    const now = document.getText();
    const lfStart = toLfOffset(now, first.start);
    const lfEnd = toLfOffset(now, last.end - removed);
    await panel.webview.postMessage({
      type: "select",
      ask: message.ask,
      start: lfStart,
      end: lfEnd,
      forText: screenTextHash(toLf(now)),
    });
    return true;
  }

  /**
   * 投稿サイトの記法に直してコピーする。
   *
   * **原稿には触らない。** 貼り付ける先はサイトの投稿欄である。
   * 選択は使わず本文全体を出す——画面の選択範囲は「読む」面と
   * 「書く」面で意味が違い、どちらの意味で出したのかが作者に伝わらない。
   */
  /**
   * 最新話を開く。白紙でなければ、次の話を作って開く（設計書6.25.5）。
   *
   * **同じ向きの入口で開き直す。** 縦書きで書いていた人が、次の話だけ
   * 横書きで開かれると困る。
   */
  private async openLatestEpisode(
    document: vscode.TextDocument
  ): Promise<void> {
    const found = await this.deps.highlighter.indexFor(fromUri(document.uri));
    if (!found) {
      void vscode.window.showWarningMessage(
        "この原稿の作品が分かりませんでした。作品として登録されているかご確認ください。"
      );
      return;
    }

    const scan = await scanWork(found.work);
    const { episodes, manuscriptDir } = scan;
    // 最新話が読めないフォルダーの中にあると、手前の話を最新と取り違え、同じ番号の話をもう1つ作る
    const blocked = unreadableFolderStop("最新話を決められませんでした", found.work, scan);
    if (blocked) {
      void vscode.window.showWarningMessage(blocked);
      return;
    }

    // **白紙かどうかは、いま開いている本文で判断できることがある。**
    // 同じファイルなら読み直さない（保存前の状態が正しい）
    const current = fromUri(document.uri);
    const noteWork = await noteWorkOrUnset(found.work);
    const plan = planLatestEpisode(
      episodes,
      (episode) =>
        // いま開いている話は、**保存前の中身**で見る（打ちかけを白紙にしない）。
        // ほかは走査が数えた文字数で見る（読み直さない）
        samePath(episode.filePath, current)
          ? isBlankText(document.getText())
          : isBlankEpisode(episode),
      episodeNaming(),
      // **既存の話の名前の流儀に揃える**（`episode_0001_題.md` の作品に
      // `019.txt` を作らない。設定は話が1つも無いときの初期値）
      (chapter, rule) =>
        newEpisodeNameFor(
          nextEpisodeFileNameLike({
            latestFileName: findLatestEpisode(episodes)?.fileName ?? null,
            number: chapter,
            fallback: rule,
          }),
          noteWork
        )
    );

    if (plan.kind === "open") {
      if (samePath(plan.episode.filePath, current)) {
        void vscode.window.showInformationMessage(
          "いま開いているのが最新話です。このまま書けます。"
        );
        return;
      }
      // **いま見ている見た目のまま開く**（設計書6.25.5）
      await this.openAsManuscript(plan.episode.filePath, document);
      return;
    }

    await this.createAndOpen(
      found.work,
      manuscriptDir,
      plan.fileName,
      document
    );
  }

  /**
   * 前の話・次の話を開く（作者の指示、2026-08-29）。
   *
   * **並びは走査の結果そのまま**（`scanWork` の episodes）。話数で並べ直す
   * のは走査の仕事で、ここでやると2か所に並べ方が生まれる。
   *
   * 次の話の決め方は3通りある。
   *
   * | いまの話 | どうするか |
   * |---|---|
   * | 後ろに話がある | それを開く |
   * | 最終話で、**白紙** | 「最新話です。」と伝えるだけ（作らない） |
   * | 最終話で、本文がある | 次の話数を作って開く |
   *
   * 白紙のときに作らないのは「最新話を書く」と同じ考え方である
   * （押すたびに空のファイルが増えるのを避ける。設計書6.25.5）。
   *
   * **合本（1ファイルに全話）を開いているあいだは、ファイルではなく
   * 話を切り替える**（作者の指示、2026-09-10）。ファイル単位で動かすと、
   * 全話が1つしか無いので「最初の話です。」としか言えない。
   *
   * @param caretLine 画面のカーソル行（1始まり。読めなければ0）。
   *   合本のときだけ使う——どの話に居るかは位置でしか分からない
   */
  private async openNeighborEpisode(
    document: vscode.TextDocument,
    direction: "prev" | "next",
    caretLine = 0,
    noCreate = false
  ): Promise<void> {
    const current = fromUri(document.uri);

    /*
      合本の中を先に見る。**走査より前に見る**のは、合本は作品の中で
      1ファイルにしか当たらず、ファイルの並びを調べても答えが出ないため。
      端（最初の話で「前へ」・最後の話で「次へ」）に来たときだけ、
      これまでどおりファイルの前後へ出る。
    */
    const starts = collectedEpisodeStarts(document.getText());
    if (starts.length >= 2) {
      const step = planCollectedStep({ starts, caretLine, direction });
      if (step.kind === "reveal") {
        // 開き直さない（同じファイルなので、行を示すだけでよい）
        const open = openManuscripts.get(manuscriptLedgerKey(document.uri));
        open?.revealLine(step.line);
        return;
      }
    }

    const found = await this.deps.highlighter.indexFor(current);
    if (!found) {
      void vscode.window.showInformationMessage(
        "この原稿は作品の話として認識できません。"
      );
      return;
    }

    const scan = await scanWork(found.work);
    const { episodes, manuscriptDir } = scan;
    const at = episodes.findIndex((episode) =>
      samePath(episode.filePath, current)
    );
    if (at < 0) {
      // 作品には属しているが、本文フォルダーの外にある（プロットなど）
      void vscode.window.showInformationMessage(
        "この原稿は作品の話として認識できません。"
      );
      return;
    }

    // ここから先は最終話のとき、**保存前の中身で白紙かを見る**
    // （打ちかけを白紙にしない）
    const step = planNeighborStep({
      at,
      count: episodes.length,
      direction,
      currentIsBlank: isBlankText(document.getText()),
      noCreate,
    });
    if (step.kind === "notice") {
      void vscode.window.showInformationMessage(step.message);
      return;
    }
    if (step.kind === "open") {
      // **いま見ている見た目のまま開く**（作者の依頼、2026-09-12。
      // 設計書6.25.5）。話を行き来するたびに縦横や大きさが戻ると、
      // 移るたびに指定し直すことになる
      await this.openAsManuscript(episodes[step.index].filePath, document);
      return;
    }

    // 後ろの話が読めないフォルダーの中にあると、最終話と取り違えて同じ番号の話を作る。
    // 在る話へ移るのは止めない（上で済んでいる）
    const blocked = unreadableFolderStop("次の話を作っていません", found.work, scan);
    if (blocked) {
      void vscode.window.showWarningMessage(blocked);
      return;
    }

    /*
      次の話数の決め方は「最新話を書く」と同じものを使う（`planLatestEpisode`）。
      **ここは「最終話に本文がある」と分かっている場面**なので、白紙の判定は
      常に false を返す＝必ず「次を作る」枝へ入る。
    */
    const noteWork = await noteWorkOrUnset(found.work);
    const plan = planLatestEpisode(
      episodes,
      () => false,
      episodeNaming(),
      // **既存の話の名前の流儀に揃える**（`episode_0001_題.md` の作品に
      // `019.txt` を作らない。設定は話が1つも無いときの初期値）
      (chapter, rule) =>
        newEpisodeNameFor(
          nextEpisodeFileNameLike({
            latestFileName: findLatestEpisode(episodes)?.fileName ?? null,
            number: chapter,
            fallback: rule,
          }),
          noteWork
        )
    );
    if (plan.kind !== "create") return;
    await this.createAndOpen(
      found.work,
      manuscriptDir,
      plan.fileName,
      document
    );
  }

  /**
   * 白紙の話を作って開く。**既にあるなら作らない**（上書き禁止）。
   *
   * 「最新話を書く」と「次の話」で分け合う。作り方が2つあると、
   * 片方だけがファイル名の決まりから外れる日が来る。
   */
  private async createAndOpen(
    work: WorkEntry,
    manuscriptDir: string,
    fileName: string,
    /** ここから移ってきた原稿。見た目を引き継ぐために要る（設計書6.25.5） */
    from?: vscode.TextDocument
  ): Promise<void> {
    const filePath = paths.join(manuscriptDir, fileName);
    if (await pathExists(filePath)) {
      // 走査の取りこぼしなど。**上書きしない**
      await this.openAsManuscript(filePath, from);
      return;
    }
    await vscode.workspace.fs.writeFile(
      paths.toUri(filePath),
      new TextEncoder().encode("")
    );
    // 作った話の作品のログへ（前面の作品や直前の作品へ流さない。0.81.4）
    useLogFile(work.folderPath);
    logLine(`原稿エディタ：${fileName} を作成`);
    // **執筆量の基準を置き直す**（設計書6.3.2）。ここで入れておかないと、
    // このあと作者が書いて保存した回が「ファイル数が変わった」に当たり、
    // その分が「今日 +0字」になって消える
    await this.deps.rebaseline(work);
    notifyDone(`${fileName} を作りました。`);
    await this.openAsManuscript(filePath, from);
  }

  /**
   * 打った字が原稿に入らない画面を、同じ文書のまま開き直す（設計書6.25.9）。
   *
   * **押せる時点で、ここへ届いている。** 届いたことをまず返す（画面は返事が
   * 来なければ「ウィンドウの再読み込み」を案内する）。
   *
   * **閉じるのは VS Code の普通の閉じ方（タブを閉じる）で行う。** 文書に
   * 未保存の変更があれば、VS Code が保存するかを訊く。`panel.dispose()` で
   * 黙って閉じると、未保存の文書をどう扱うかを作者が選べない。
   * 取りやめられたら開き直さず、画面へ「開き直せなかった」を返す。
   *
   * 控えは `pendingRescue` に置き、新しい画面が立ち上がるときに渡す
   * ——**タブを閉じると画面の状態（setState）は引き継がれない**ため。
   */
  private async reopenForRescue(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    rescues: ManuscriptRescue[]
  ): Promise<void> {
    await panel.webview.postMessage({ type: "reopenAccepted" });
    const key = manuscriptLedgerKey(document.uri);
    const column = panel.viewColumn;
    const tab = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .find(
        (candidate) =>
          candidate.input instanceof vscode.TabInputCustom &&
          candidate.input.viewType === this.viewType &&
          manuscriptLedgerKey(candidate.input.uri) === key
      );
    if (!tab) {
      await this.logForDocument(
        document,
        "原稿エディタ：開き直そうとしましたが、この原稿のタブが見つかりませんでした"
      );
      await panel.webview.postMessage({ type: "reopenResult", ok: false });
      return;
    }
    if (rescues.length > 0) pendingRescue.set(key, rescues);
    await this.logForDocument(
      document,
      `原稿エディタ：打った字が原稿に入らないため、開き直します（控え${
        rescues.length > 0
          ? `${rescues.length}件：${rescues.map((one) => `${one.text.length}字`).join("・")}`
          : "なし"
      }）`
    );
    const closed = await vscode.window.tabGroups.close(tab);
    if (!closed) {
      // 保存の確認で取りやめた等。控えは画面の状態に残っている
      pendingRescue.delete(key);
      await this.logForDocument(
        document,
        "原稿エディタ：開き直しを取りやめました（タブが閉じられませんでした）"
      );
      await panel.webview.postMessage({ type: "reopenResult", ok: false });
      return;
    }
    markOwnOpening(document.uri, this.viewType);
    await vscode.commands.executeCommand(
      "vscode.openWith",
      document.uri,
      this.viewType,
      column
    );
  }

  /**
   * 同じ向きの原稿エディタで開く。
   *
   * @param from ここから移ってきた原稿。渡すと、その画面の見た目
   *   （縦横・大きさ・組んで書く）を次の画面へ引き継ぐ（設計書6.25.5）
   */
  private async openAsManuscript(
    filePath: string,
    from?: vscode.TextDocument
  ): Promise<void> {
    if (from) this.carryAppearance(from, filePath);
    /*
      **移ってきた原稿エディタの列に開く**（2026-09-23、ノートPCの実機確認）。

      列を渡さないと、VS Code は「いま前面の列」へ開く。［単話プロット］を
      押すと単話プロットが右の列に開いて前面になるので、その直後に
      ［次の話 →］を押すと、次の話が右の列へ入り、左は元の話のまま・
      単話プロットは隠れた。押したのは左の原稿エディタなので、前面が
      どこであれ、その画面が居る列を使う。

      `from` が無い（変換で元の面が閉じた）ときや、列を読めないときは
      これまでどおり VS Code に任せる。
    */
    const column = from
      ? openManuscripts.get(manuscriptLedgerKey(from.uri))?.panel.viewColumn
      : undefined;
    /*
      **移る先の話が既に別の入口・別の列で開いていれば、そのタブを前に出す**
      （作者の裁定、2026-10-03。設計書6.25.11）。入口と列は「タブが無いとき」の
      既定で、あるときは共通の口がタブの入口と列を使う——ここで決め打つと、
      同じ話の2枚目ができる。見た目は上の `carryAppearance` が生きている画面へ
      直に当てるので、入口が違っても縦横は引き継がれる。
    */
    const opened = await openManuscriptFile(
      paths.toUri(filePath),
      await this.neighborViewType(filePath, from),
      column
    );
    if (opened.reused) await this.settleCarried(filePath);
  }

  /**
   * 前後の話・最新話へ移るときの入口。いまの画面のまま移る。
   *
   * **縦書・横書は、いま見えている向きの入口にする**——見た目は引き継ぐので、前の入口をそのまま使うと、横書の入口
   * に縦書きが出て、次に作者が「エディターを再度開く」で「原稿（横書）」を選んでも何も起きない（設計書6.25.5）。
   * note を選んだ作品の `.md` は、ふつうの原稿の画面から移ったときも note。note の入口は `.md` だけなので、
   * `.txt` の話へは横書
   */
  private async neighborViewType(filePath: string, from?: vscode.TextDocument): Promise<string> {
    const work = this.deps.workOf(filePath);
    const decided = work && (await decidedOpeningViewType(work, filePath));
    if (decided === MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE) return decided;
    const entrance = viewTypeForFile(this.viewType, filePath);
    if (entrance === MANUSCRIPT_EDITOR_SCRIPT_VIEW_TYPE || entrance === MANUSCRIPT_EDITOR_NOTE_VIEW_TYPE) return entrance;
    const vertical = from && openManuscripts.get(manuscriptLedgerKey(from.uri))?.appearance()?.vertical;
    return vertical === undefined ? entrance : viewTypeForDirection(vertical);
  }

  /**
   * 前に出すだけで済んだとき、その原稿へ置いた見た目を片づける（設計書6.25.11）。
   *
   * 台帳に無い背景のタブは、前に出すと画面が立ち上がって `ready` で見た目を
   * 取り出すことがある。**`openWith` が戻った時点ではまだ取り出されていない**
   * （台帳へ載るのも `ready` も後から非同期に来る）ので、すぐ消すと引き継ぎが
   * 落ちる。台帳に載るのを少し待ち、載ればその画面へ直に当て
   * （`ready` の前なら画面側が待つ）、載らなければ捨てる。
   */
  private async settleCarried(filePath: string): Promise<void> {
    const key = manuscriptLedgerKey(filePath);
    // 何も置いていない（生きている画面へ直に当て済み等）なら待つ理由が無い
    if (!pendingAppearance.has(key)) return;
    const live = await waitFor(() => openManuscripts.get(key));
    const outcome = settleCarriedAppearance(pendingAppearance, key, live);
    if (outcome === "discarded") {
      logForFile(
        filePath,
        `原稿エディタ：${filePath} のタブを前に出しましたが、画面が立ち上がらなかったため、前の話の見た目は引き継がずに捨てました（後日開いたときに古い見た目が当たらないように）。`
      );
    }
  }

  /**
   * いま見ている画面の見た目を、次に開く原稿へ持たせる（設計書6.25.5）。
   *
   * **置くだけで、当てるのは開いた画面の側**（`ready` のときに1回だけ
   * 取り出す）。開く前に当てる先の画面はまだ無い。
   *
   * 画面がまだ見た目を知らせていなければ何も置かない——そのときは、
   * これまでどおり覚えていた値と設定の既定で開く。
   */
  private carryAppearance(
    from: vscode.TextDocument,
    toFilePath: string
  ): void {
    const now = openManuscripts
      .get(manuscriptLedgerKey(from.uri))
      ?.appearance();
    if (!now) return;
    const to = manuscriptLedgerKey(toFilePath);
    /*
      **既に開いている原稿には、置かずに直に当てる。** そのときの
      `openWith` はそのタブを前に出すだけで、新しい画面は立ち上がらない
      ＝置いても誰も取りに来ない（取り出しは立ち上がりの1回きり）。

      **0.50.3 まではここで素通りしていた。** そのため、いちど開いた
      タブへ移ると縦横・大きさ・面が引き継がれず、作者から見ると
      「効いたり効かなかったりする」状態だった（2026-09-12、9巡目に
      実機で確認——0018 を縦書きにして「次の話 →」を押すと、既に
      開いていた 9901 が横書きで出た）。生きている画面には送る口
      （`applyAppearance`）があるので、置き去りにせずそちらへ渡す。
    */
    const live = openManuscripts.get(to);
    if (live) {
      live.applyAppearance(now);
      return;
    }
    pendingAppearance.set(to, now);
  }

  /**
   * コピー（投稿サイト用）（設計書6.12.1）。
   *
   * @param caretLine 画面のカーソル行（1始まり。読めなければ0）。
   *   **合本のときだけ使う**——どの話をコピーするのかは位置でしか分からない
   * @param selection 選んだ範囲（LF空間。選んでいなければ `start` が負）。
   *   **選んでいればその範囲だけ**を変換する（作者の裁定、2026-09-21）。
   *   右クリックからは話ぜんぶしか写せず、部分を選んでも全文が入っていた
   */
  private async copyForPosting(
    document: vscode.TextDocument,
    caretLine = 0,
    selection: { start: number; end: number } = { start: -1, end: -1 }
  ): Promise<void> {
    /*
      **訊き方は普通のエディタと同じものを使う**（`features/ruby.ts`）。
      画面ごとに選択肢の言葉が違うと、同じ操作に見えなくなる。

      **訊くのは貼り付け先だけ。1度だけ**（設計書6.12.4）。以前は記法を
      先に訊き、傍点が入っているときだけサイトを訊く2段だった。サイトが
      決まれば記法は決まるので、記法を訊く画面は要らない。
    */
    /*
      **作品は登録簿で引く**（`workOf`、設計書6.68.2）。用語索引
      （`highlighter.indexFor`）は**設定資料が1件も無い作品では引けない**
      ので、書き始めたばかりの作品では登録済みの投稿先が先頭に来なかった。
      同じ操作の並びが作品によって変わるのは、作者からは不具合に見える。
    */
    const work = this.deps.workOf(fromUri(document.uri));
    const target = await pickPostingTarget(
      // 作品が引けないことはある（登録していないファイルを開いたとき）。
      // そのときは並びが既定に戻るだけで、コピー自体はできる
      await registeredPostingSites(work)
    );
    if (!target) return;

    /*
      **選んだところがあれば、そこだけ**（作者の裁定、2026-09-21。
      設計書6.12.8）。作者の報告：「部分選択でコピーして右クリックも
      ページ全体」。頭書きも合本の切り分けも通さない——選んだ範囲が
      そのまま作者の言う「ここ」である。
    */
    const whole = document.getText();
    const picked =
      selection.start >= 0 && selection.end > selection.start
        ? // 画面の位置はLF空間。CRLF の原稿でもずれないよう直してから切る
          whole.slice(
            fromLfOffset(whole, selection.start),
            fromLfOffset(whole, selection.end)
          )
        : undefined;

    /*
      **どこを写すかの判断は `core/episodeCopy.ts` が持つ**（設計書6.12.8）。
      選んだところ → 合本のカーソルの居る話 → 頭書きを外した本文、の順。
      画面を持ち込まずに測れるよう、判断だけを外へ出してある。
    */
    const { source, selected, collected } = postingCopySource(
      whole,
      caretLine,
      picked
    );

    /*
      **シーンメモを落とすのは変換の側**（`convertForPosting`、設計書6.84）。
      この画面ではメモを消さずに見せているので、外へ出す唯一の口である
      ここで落としていたが、**noteではコードの中の `//` を落としてはいけない**
      ——記法を読み分けられるところでだけ落とす。

      **貼り付け先ごとの分岐も、入口には書かない。** noteはMarkdownを
      そのまま解釈するので記法の置き換えだけでは足りず、3つの入口が
      別々に分岐を持つと、貼ったときの形が入口によって違うことになる。
    */
    // 作品のメモの印（設計書6.40.8）。作品の外の原稿なら既定。壊れた設定では投げる
    const conversion = convertForPosting(source, target, {
      memoMarkers: work ? await readMemoMarkers(work) : DEFAULT_MEMO_MARKERS,
      keptParens: await keptParensFor(work, target.site),
    });

    await vscode.env.clipboard.writeText(conversion.text);
    /*
      **何をコピーしたかを出す**（設計書6.12.1）。合本は取り違えに
      その場で気づけるよう、話が分かる言い方にする。**合本でないときの
      文言は変えない**——覚えている言葉を一緒に変えない。
    */
    const length = conversion.text.length.toLocaleString("ja-JP");
    const scope = selected
      ? // 選んだところだけを写したことを、はっきり言う。黙って一部だけを
        // 写すと、作者は全文が入ったつもりで貼る
        `選んだところ（${length}字）`
      : collected
        ? `${collectedEpisodeLabel(
            collected,
            // 作品が引けないことはある。そのときは既定の数え方になるだけ
            work ? await readWorkFormat(work) : undefined
          )}（${length}字）`
        : "本文全体";
    await showPostingCopyNotice({
      conversion,
      source: selected ? undefined : source,
      sourcePath: fromUri(document.uri),
      collected: selected ? undefined : collected,
      site: target.site,
      work,
      summary:
        `${scope}を${target.label}の書き方に変換して、` +
        "クリップボードへ入れました。原稿はそのままです。",
    });
  }
}

/**
 * 見た目の設定を読む。
 *
 * **縦書きかどうかは「はじめの向き」だけ**を決める。画面で切り替えた
 * 状態はその原稿ごとに覚える（`vscode.setState`）ので、設定を書き換えても
 * すでに開いている原稿の向きは変わらない。
 */
/**
 * 書体を選んでもらい、設定へ書き戻す（設計書6.25.3）。
 *
 * **作品の種類ごとに覚える**（作者の決定 2026-12-25、台帳 D0028）。原稿ごとにすると、新しい話を開くたびに
 * 書体が戻る。種類が分からない原稿（作品の外のファイル）は、設定へ書く。まだ選んでいない種類は設定の書体に従う。
 *
 * **入っていない書体も並べて、入っていないと書く。** 消すと
 * 「あるはずのものが無い」に見え、なぜ選べないのかが分からない
 * （`processAvailability.ts` と同じ考え方）。
 */
async function pickFont(
  installed: string[] | undefined,
  kind: WorkKindKey | undefined,
  kept: KindAppearanceStore | undefined
): Promise<void> {
  const config = vscode.workspace.getConfiguration("novelai");
  const current = (
    (kind && kept?.of(kind).fontFamily) ??
    config.get<string>("manuscriptEditor.fontFamily", "")
  ).trim();
  const available = installed ? new Set(installed) : undefined;

  const all = listChoices(current, available);
  const toItem = (font: (typeof all)[number]) => ({
    label: (font.selected ? "$(check) " : "") + font.label,
    description: font.kind,
    value: font.value,
  });
  const choices = all.filter((font) => font.installed).map(toItem);
  const missing = all.filter((font) => !font.installed).map(toItem);
  // 入っていない書体は後ろにまとめ、区切りの見出しで1回だけ言う（行ごとの説明は置かない。設計書6.82.1）
  const separator: vscode.QuickPickItem = {
    label: "この端末に無い書体（選ぶと、近い書体で表示されます）",
    kind: vscode.QuickPickItemKind.Separator,
  };

  const picked = await showQuickPickKeepingFocus(
    [...choices, ...(missing.length > 0 ? [separator, ...missing] : []), cancelItem()],
    {
      title: `原稿の書体（${kind && kept ? `${workKindDef(kind).label}。` : ""}いま: ${describeCurrentFont(current)}）`,
      placeHolder: "本文に使う書体を選んでください",
      matchOnDescription: true,
    }
  );
  if (!picked || isCancelItem(picked)) return;

  const value = "value" in picked ? picked.value : undefined;
  if (value === undefined || value === current) return;

  if (kind && kept) {
    await kept.save(kind, { fontFamily: value });
    return;
  }
  await config.update(
    "manuscriptEditor.fontFamily",
    value,
    vscode.ConfigurationTarget.Global
  );
}

/**
 * 送るたびに添える見た目の設定。
 *
 * **書体をここで読むから、前の話へ移っても同じ書体で出る。** 作品の種類ごとの覚え
 * （`pickFont`）があればそれ、無ければ設定の書体。設定が変わったときは
 * `onDidChangeConfiguration` で開いている画面へ送り直す。
 */
function readAppearance(fontOfKind: string | undefined): {
  fontFamily: string;
  /**
   * ダッシュ「――」と三点リーダ「……」だけに当てる書体（設計書6.34）。
   *
   * **本文の書体と分けて送る。** 游明朝・ＭＳ 明朝・游ゴシックのダッシュは
   * 字送りより線が短く、2本並べても繋がらない（作者の実機、2026-09-21）。
   * 字を持ってはいるので、CSSの引き当てでは後ろへ落ちてくれない
   * ——判定は `core/markFont.ts` が持つ
   */
  markFontFamily: string;
  /** 右傍線の入力欄の「―」だけに当てる書体。替えなければ空（`rlineBarFontFor`） */
  rlineBarFontFamily: string;
  /** 読み上げの速さの既定（設計書6.42）。列で変えたぶんは書き戻さない */
  readAloudRate: number;
  /**
   * 変換中の線を出す側（設計書6.25.2）。右でも、使うのは縦書きのときだけ——
   * どの入力欄にするかは画面が向きと EditContext の有無を見て決める
   */
  compositionLine: CompositionLine;
} {
  const config = vscode.workspace.getConfiguration("novelai");
  const fontFamily = (fontOfKind ?? config.get<string>("manuscriptEditor.fontFamily", "")).trim();
  /*
    作者が書体を選んでいないときに、**実際に描かれる書体**（作者の裁定、
    2026-09-22）。作者のノートの既定は切れる書体（等幅）で、選んでいない
    ときだけ隙間が出ていた。VS Code の編集用フォントが画面の既定になるので、
    その設定値をそのまま渡す——先頭を取り出して判定するのは
    `core/markFont.ts` の仕事なので、ここで切り分けない
  */
  const editorFontFamily = vscode.workspace
    .getConfiguration("editor")
    .get<string>("fontFamily", "");
  const markFontFamily = markFontFor(fontFamily, editorFontFamily);
  return {
    fontFamily,
    markFontFamily,
    rlineBarFontFamily: rlineBarFontFor(markFontFamily),
    readAloudRate: clampReadAloudRate(
      config.get<number>("manuscriptEditor.readAloudRate", 1)
    ),
    compositionLine: readCompositionLine(config.get<unknown>(COMPOSITION_LINE_KEY)),
  };
}

/** 設定「キーの優先」のいまの値（`core/noteKeys.ts`） */
function noteKeyPriorityNow(): NoteKeyPriority {
  return readNoteKeyPriority(vscode.workspace.getConfiguration("novelai").get<unknown>(NOTE_KEY_PRIORITY_KEY));
}

/** 書く面の画像の在り処を確かめた答え（uri が無ければ、確かめた時点では無かった） */
export interface NoteImageSeen {
  uri?: string;
  at: number;
}

/** 無かった画像を確かめ直すまでの間（書きかけの道を打つたびに確かめない） */
export const NOTE_IMAGE_RECHECK_MS = 3000;

/**
 * note の面の書く面（見たまま。設計書6.69「書く面の見たまま編集」）の画像の行に出す画像：本文の `![説明](道)` の
 * うち、作品フォルダーの中に**在る**画像だけを画面の場所へ（`resolveNoteImagePath`）。
 * 外・http・見つからないものは渡さない（画面はその行の字を隠さず、記法のまま見せる）。
 * 試験（`test/unit/features/noteImageUris.test.ts`）のために書き出す
 */
export async function noteImageUrisFor(
  document: vscode.TextDocument,
  panel: vscode.WebviewPanel,
  workFolder: string | undefined,
  cache: Map<string, NoteImageSeen>
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!workFolder) return out;
  const documentPath = fromUri(document.uri);
  const sources = new Set<string>();
  for (const block of parseNoteBlocks(toLf(document.getText()), memoMarkersOf(document))) {
    if (block.kind === "image") sources.add(block.src);
  }
  const now = Date.now();
  for (const src of sources) {
    const seen = cache.get(src);
    if (seen && (seen.uri !== undefined || now - seen.at < NOTE_IMAGE_RECHECK_MS)) {
      if (seen.uri !== undefined) out[src] = seen.uri;
      continue;
    }
    const resolved = resolveNoteImagePath(documentPath, src, workFolder);
    let uri: string | undefined;
    if (resolved) {
      try {
        await vscode.workspace.fs.stat(paths.toUri(resolved));
        uri = panel.webview.asWebviewUri(paths.toUri(resolved)).toString();
      } catch {
        // 無いファイルは渡さない（書きかけの道で、画面に壊れた絵を出さない）
      }
    }
    cache.set(src, { ...(uri !== undefined ? { uri } : {}), at: now });
    if (uri !== undefined) out[src] = uri;
  }
  return out;
}

/**
 * 扉絵の窓の用件に答える（設計書6.122）。
 *
 * - 題は**ここで原稿から決める**（画面から届いた字は使わない。AI へ本文を送らない約束を画面しだいにしない）
 * - 編集者モードでは扉絵を作らない（設定フォルダーへ書くため。設計書5.6。画面も［扉絵］を隠す）
 * - 保存は `features/noteCoverHost.ts` の `saveNoteCover`（同じ名前があれば上書きの前に確かめる）
 */
async function answerNoteCover(
  message: NoteCoverIncoming,
  ctx: {
    document: vscode.TextDocument;
    work: WorkEntry | undefined;
    ask: ManuscriptEditorDeps["askNoteCoverDesign"];
    choices: NoteCoverMemento | undefined;
    /** 画面が閉じたか（上書きの確かめを待つ間に、名前を変えて閉じることがある） */
    left: NoteImagesLeft;
    post: (reply: Record<string, unknown>) => void;
    log: (text: string) => void;
    onSaved?: () => void;
  }
): Promise<void> {
  const filePath = fromUri(ctx.document.uri);
  const title = noteCoverTitle({
    text: toLf(ctx.document.getText()),
    fileName: filePath,
    memoMarkers: memoMarkersOf(ctx.document),
  });
  if (message.type === "noteCoverOpen") {
    ctx.post({ type: "noteCoverInit", title, ...noteCoverStartOf(ctx.choices, ctx.work, title) });
    return;
  }
  if (isEditorMode()) {
    const reason = "編集者モードでは扉絵を作れません";
    ctx.post(
      message.type === "noteCoverAsk"
        ? { type: "noteCoverAiEnded", kind: "cancelled", reason }
        : { type: "noteCoverSaved", kind: "failed", message: reason }
    );
    return;
  }
  if (!ctx.work) {
    const reason = "作品フォルダーの外の原稿のため、扉絵を作れません（作品一覧に登録した作品の原稿で開いてください）";
    ctx.post(
      message.type === "noteCoverAsk"
        ? { type: "noteCoverAiEnded", kind: "cancelled", reason }
        : { type: "noteCoverSaved", kind: "failed", message: reason }
    );
    return;
  }
  const work = ctx.work;

  if (message.type === "noteCoverAsk") {
    if (!ctx.ask) {
      ctx.post({ type: "noteCoverAiEnded", kind: "failed" });
      return;
    }
    const raw = (message as { fallbackIndex?: unknown }).fallbackIndex;
    const fallbackIndex = typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 0;
    let outcome: NoteCoverAiOutcome;
    try {
      outcome = await ctx.ask(filePath, { title, mood: message.mood, fallbackIndex });
    } catch (error) {
      ctx.log(`扉絵：AI に配色を頼めませんでした：${error instanceof Error ? error.message : String(error)}`);
      outcome = { kind: "failed" };
    }
    ctx.post(
      outcome.kind === "done"
        ? { type: "noteCoverDesign", title, design: outcome.design, source: outcome.source }
        : { type: "noteCoverAiEnded", kind: outcome.kind }
    );
    return;
  }

  const saved = await saveNoteCover({
    work,
    episodePath: filePath,
    dataUrl: message.dataUrl,
    confirmOverwrite: confirmNoteCoverOverwrite,
    log: ctx.log,
  });
  const left = tellCoverLeft(saved, ctx.left);
  if (saved.kind === "saved" && !left) ctx.onSaved?.();
  const { form, series } = message;
  const remembered = await rememberNoteCoverChoice({
    result: saved,
    store: ctx.choices,
    work,
    title,
    form,
    series,
    log: ctx.log,
  });
  // 閉じた画面へ送ると投げる
  if (left) return;
  ctx.post(
    saved.kind === "saved"
      ? { type: "noteCoverSaved", kind: "saved", relative: saved.relative, remembered }
      : saved.kind === "failed"
        ? { type: "noteCoverSaved", kind: "failed", message: saved.message }
        : { type: "noteCoverSaved", kind: "cancelled" }
  );
}

/**
 * note の面の［貼り付け後］に渡す足し（設計書6.69）。
 *
 * - 画像：本文の `![説明](道)` のうち、作品フォルダーの中に**在る**画像だけを画面の場所へ
 *   （`resolveNoteImagePath`。外・http・見つからないものは今までどおりの枠）
 * - カード：取れている題名と絵を渡すだけ。**ここからは問い合わせない**（いつ問い合わせるかは
 *   noteCardHost.ts が1か所で決める。ここで頼むと、打っている途中の URL の抜け道になる）
 */
async function noteSurfaceExtrasFor(
  document: vscode.TextDocument,
  panel: vscode.WebviewPanel,
  workFolder: string | undefined,
  cards: NoteCardHost | undefined
): Promise<{ surface(): NotePreviewSurface }> {
  const documentPath = fromUri(document.uri);
  const shown = new Map<string, string>();
  const sources = new Set<string>();
  for (const block of parseNoteBlocks(toLf(document.getText()), memoMarkersOf(document))) {
    if (block.kind === "image") sources.add(block.src);
  }
  for (const src of sources) {
    const resolved = resolveNoteImagePath(documentPath, src, workFolder);
    if (!resolved) continue;
    const uri = paths.toUri(resolved);
    try {
      await vscode.workspace.fs.stat(uri);
      shown.set(src, panel.webview.asWebviewUri(uri).toString());
    } catch {
      // 無いファイルは枠のまま（書きかけの道で、画面に壊れた絵を出さない）
    }
  }
  return {
    surface: () => ({
      imageUri: (src) => shown.get(src),
      cardInfo: (url) => cards?.known(url),
    }),
  };
}

/**
 * 入口と設定が決める向き（開くときに1度だけ使う。設計書6.25.5）。
 *
 * `forceVertical` は**向きを決め打つ**という意味である。「原稿（横書）」で
 * 開いたなら、その原稿が縦を覚えていても横で開く。前の話からの引き継ぎと、作品の種類の覚えは、
 * これより強い（`resolveInitialAppearance`）。
 */
function readOrientation(orientation: ManuscriptOrientation): {
  verticalDefault: boolean;
  forceVertical?: boolean;
} {
  const config = vscode.workspace.getConfiguration("novelai");
  return {
    verticalDefault:
      orientation === "horizontal"
        ? false
        : config.get<boolean>("manuscriptEditor.vertical", true),
    ...(orientation === "horizontal" ? { forceVertical: false } : {}),
  };
}

/**
 * **設定に書かれた値**を、画面の列が扱える 0.5〜2.0 へ畳む（設計書6.42）。
 *
 * 畳むのは設定の値だけで、作者が列で選んだ速さには触らない（あちらは
 * 0.5〜2 の選択肢しか持たない）。
 *
 * **`package.json` の `minimum`/`maximum` は案内であって、強制ではない。**
 * `settings.json` へ直接 `10` と書けばその値が届く。範囲の外の `rate` は、
 * 環境によっては**声が一言も出ない**（黙って失敗する）ので、ここで畳む。
 */
export function clampReadAloudRate(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(2, Math.max(0.5, value));
}

/** 読みの辞書の様子（設計書6.42.1。`readingDictionary.summary` の答え） */
export interface ReadingDictionaryView {
  /** 読み上げに当てる範囲（元の本文の位置） */
  spans: ReadingSpan[];
  /** 使っている項目の数（消した項目は数えない） */
  active: number;
  /** 句が本文に見当たらない項目の数 */
  missing: number;
  /** 辞書が読めなかったときの理由 */
  problem?: string;
  /**
   * IMEで打った読みの提案の数（設計書6.42.2。［読みの一覧］で採る・見送る）。
   * 省くと0とみる
   */
  imeSuggestions?: number;
}

/**
 * 読み上げの列に出す、辞書の様子の一言。
 *
 * **見当たらない項目があれば作り直しを促す**——本文を直して句が消えると、
 * その場所の読みは効かなくなる（効かない項目を黙って抱えたままにしない）。
 * IMEの読みの提案があれば、その数を横に出す（辞書が空でも出す。提案は
 * ［読みの一覧］で採るまで読み上げに使わないので、気づける所に数を置く）。
 */
export function readingDictionaryNote(view: ReadingDictionaryView): string {
  if (view.problem) return view.problem;
  const parts: string[] = [];
  if (view.active > 0) {
    const head = `読みの辞書：${view.active}件`;
    parts.push(
      view.missing === 0
        ? head
        : `${head}（本文に見当たらない${view.missing}件。` +
            "本文を直したなら［読みを確かめる］で作り直せます）"
    );
  }
  const suggestions = view.imeSuggestions ?? 0;
  if (suggestions > 0) parts.push(`IMEの読みの提案：${suggestions}件`);
  return parts.join("　");
}

/** いまのテーマに合う色を選ぶ */
function colorsFor(): Record<string, string> {
  const dark =
    vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Dark ||
    vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.HighContrast;
  // シーンメモの蛍光ペンとタグの色（設計書6.40.3）。
  // **16進は `core/sceneMemo.ts` にしかない**（写しを置かない）
  const colors: Record<string, string> = memoColorVars(dark);
  for (const [kind, pair] of Object.entries(TERM_COLORS)) {
    colors[kind] = dark ? pair.dark : pair.light;
  }
  return colors;
}

/**
 * 画面から届いたIMEの読みの組が、形と長さの合うものか（設計書6.42.2）。
 * **画面から届く値を信用しない**——かなと確定の字が、空でない・上限以下の文字列であること
 */
function isImeTextPair(value: unknown): value is { kana: string; committed: string } {
  if (typeof value !== "object" || value === null) return false;
  const { kana, committed } = value as Record<string, unknown>;
  return (
    typeof kana === "string" &&
    typeof committed === "string" &&
    kana.length > 0 &&
    committed.length > 0 &&
    kana.length <= IME_TEXT_MAX &&
    committed.length <= IME_TEXT_MAX
  );
}

/**
 * 画面から届いた「変換を始めた所の直前の字」（設計書6.42.2）。**画面から届く値を
 * 信用しない**——文字列でなければ無かったことにし、長ければ末尾だけを使う
 * （句を探す手がかりで、無くても句は1か所だけの所から求まる）
 */
export function imeBeforeOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.slice(-IME_WORD_BEFORE_MAX);
}
