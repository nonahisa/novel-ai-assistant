import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import { canRunProcesses } from "../core/runtime";
import { conflictFixHint } from "../core/syncEntryNames";
import * as paths from "../core/paths";
import type { EpisodeFile, WorkEntry } from "../models/types";
import { scanWork } from "../core/scanner";
import { readTextFile, writeTextFilePreservingFormat } from "../core/textFile";
import { decodeBytes } from "../core/textDecode";
import { readWorkFormat } from "../core/workFormatStore";
import {
  collectedLabelIndex,
  episodeTitle,
  formatChapterLabel,
  isCollectedFile,
} from "../core/episodeLabel";
import { logFailure, logLine, useLogFile, workLog } from "../core/logger";
import {
  countMemosByTag,
  DEFAULT_MEMO_MARKERS,
  memoColorVars,
  memoTagClass,
  nearestMemo,
  parseMemos,
  unclosedCommentMemo,
  unclosedMemoCommentLine,
  memoHint,
  type MemoMarkers,
  memoLineRemoval,
  removeMemoLine,
  restoreMemoLine,
  sortMemos,
  type MemoPosition,
  type RemovedMemoLine,
  type SceneMemo,
} from "../core/sceneMemo";
import {
  SCENE_MEMO_FORMER_TITLES,
  SCENE_MEMO_TITLE,
  sceneMemoToMarkdown,
} from "../core/sceneMemoMarkdown";
import {
  arrangeRows,
  currentFirst,
  EDITOR_PROPOSAL_TAG,
  findingHeadline,
  findingLabelOf,
  findingNote,
  findingToneClass,
  findingToneVars,
  mergeNoteRows,
  tagTonesOf,
  nextNoteRow,
  prevNoteRow,
  proposalHeadline,
  proposalNote,
  type NoteRow,
  type PlacedFinding,
  type PlacedProposal,
} from "../core/sceneMemoRows";
import { planSceneMemoFollow, type SceneMemoFollowPanel } from "../core/sceneMemoFollow";
import { isFromFrontText } from "../core/frontText";
import { locateFindingsCarrying, sessionLineEdits } from "../core/lineEditJournal";
import { isSjisMarkFinding, placeSjisMarkFindings } from "../core/sjisMarkFinding";
import { isMisreadFinding } from "../core/readingMisreadLabel";
import { isSettingsReadingFinding } from "../core/readingMisread";
import { findingAppliesDirectly, findingFileKey, findingRestoreOf } from "../core/findingSource";
import { CharacterStore } from "../core/characterStore";
import { findDuplicateGroups } from "../core/characterDuplicateGroups";
import { noteTypoDecision } from "./typoLearning";
import type { FindingFixOutcome } from "./proposalPanel";
import { runBodyEdit } from "../core/ledgerQueue";
import type { FindingAdviceOutcome } from "./findingAdvice";
import type { FindingAdviceExample } from "../core/findingAdviceValidation";
import {
  FindingStore,
  findingsRetentionDays,
  visibleFindings,
} from "./findingStore";
import {
  buildSceneMemoPanelHtml,
  buildSceneMemoUnrestorableHtml,
} from "../views/sceneMemoPanelHtml";
import { openGeneratedMarkdown } from "../views/openDocument";
import { listenForFocusWithoutPointer } from "../views/pickerFocus";
import { revealTextLocation, type RevealInManuscript } from "./revealLocation";
import {
  lastManuscriptCaret,
  removeMemoLineInOpenManuscript,
  restoreMemoLineInOpenManuscript,
} from "./manuscriptEditor";
import { createNonce } from "../core/webviewNonce";
import { messageOf } from "../core/errorMessage";

/**
 * シーンメモのパネル（設計書6.40.4）。
 *
 * 作者の指示（2026-08-29）：「シーンメモは、フロートチップ方式だけでなく、
 * パネルを横に並べて確認できるようにしてください。パネルには次に飛ばすのと
 * 戻る機能を付けてください」。
 *
 * **原稿エディタの横**（`ViewColumn.Beside`）に開く。作品ごとに1枚。
 *
 * ## AIの指摘も、ここへ位置順で混ぜる（設計書6.96.5）
 *
 * 作者の指示（2026-09-19）：「ファイルを開いたら、そのファイルに関係する
 * 提案を種類にこだわらず、該当位置順でまとめて右側に幅を取らない感じで
 * 並べる機能が欲しい」。置き場の裁定は「シーンメモに統合してください」。
 *
 * **混ぜるのは画面の上だけである。** 付箋は本文の中、指摘は
 * `.aiwriter/findings.jsonl`。並べ方（話数 → 行、同じ行はまとめる）は
 * `core/sceneMemoRows.ts` が決め、ここは**本文を読んで渡す**のと
 * **押されたものを受ける**のを受け持つ（`core` から `vscode` を触らない）。
 *
 * ## 本文の書き換えは、既存の経路だけを通る
 *
 * 「済みにする」はメモの行を本文から消す。**原稿エディタで開いていれば
 * その文書へ `WorkspaceEdit`、開いていなければ
 * `writeTextFilePreservingFormat`**（ハッシュ照合つき）。
 * `atomicWriteFile` を直に呼ぶ道は作らない（規則1・6.40.6）。
 *
 * ## 編集者の提案も、ここへ位置順で混ぜる（作者の指示 2026-11-08）
 *
 * 「編集からの提案も校正メモにうつしてください」。作者モードでは、台帳
 * （`proposals.jsonl`）の未決を読んで並べる（`deps.loadEditorProposals`）。決める
 * 操作（採る・見送る・読んだ）は `deps.decideEditorProposal` が提案パネルのころと
 * 同じ道（`acceptProposal`）で行う。**この画面に本文を書き換える処理を書かない。**
 *
 * 修正案の無い指摘の行は［本文へ］で原稿のその行へ飛ぶ（作者の裁定 2026-10-04。
 * 以前の［提案へ］はやめ、提案パネルへ移る口は上の帯の［提案パネル］1つにした）。
 * 修正案の無い推敲の指摘には［AIに相談］も出す（行のすぐ下に短い助言を出す。P-47）。
 *
 * **AIの指摘を本文へ当てる処理は、この画面には書かない**（6.96.5）。
 * 修正案のある指摘の［直す］は1手で本文へ当たるが（作者の裁定、2026-10-03）、
 * 当てるのは提案パネルの［適用］と同じ関数である（`deps.applyFinding`）。
 * 6.11.1 の「3つの形を同じ配列へ混ぜない」は、本文の適用処理が設定資料の
 * 更新を掴んで壊れるのを防ぐためにある。ここに写しの適用処理を作ると、
 * その線を画面の側から破ることになる。
 */

const openPanels = new Map<string, SceneMemoPanel>();

/**
 * 書き出す文書の呼び名と、記録に残すときの出どころ。
 *
 * **呼び名は `core/sceneMemoMarkdown.ts` の1つ**（見出しと置き場が
 * 食い違わないようにする）。
 */
const SCENE_MEMO_KIND = SCENE_MEMO_TITLE;

export interface SceneMemoDeps {
  /**
   * 原稿エディタで本文を示す口。
   *
   * **飛び先の経路は `revealLocation.ts` の1本だけ**（6.37.4）。
   * 引き受けられなければ素のエディタで開く。
   */
  revealInManuscript?: RevealInManuscript;
  /**
   * 提案パネルを開く口（上の帯の［提案パネル］。設計書6.96.5）。
   *
   * 行ごとの［提案へ］はやめた（作者の裁定 2026-10-04「提案へ、というのも
   * おかしい」）。修正案の無い指摘の行は［本文へ］で原稿のその行へ飛ぶ。
   * 矛盾の再チェック・伏線として登録・まとめて適用など、提案パネルにしか無い
   * 操作へ移る口を、パネルの上に1つだけ残す。指摘は置き場から提案パネルにも
   * 並ぶので、渡し直さなくてよい。
   *
   * **渡されなければ出さない**（押しても何も起きない口を作らない）。
   *
   * **見ていた作品を渡す**（作者の実機 2026-11-02）。渡さないと、提案パネルは
   * 前に見ていた別の作品のまま開く。
   */
  openProposals?: (work: WorkEntry) => void | Promise<void>;
  /**
   * 修正案の無い推敲の指摘について、短い助言を作る口（画面のボタンは
   * ［AIに相談］。P-47、`findingAdvice.ts`）。
   *
   * 答えは**押した指摘の行のすぐ下**に出す（作者の報告 2026-10-04「表示される
   * 位置が離れすぎています」）。本文にも置き場にも入らない。
   * `signal` は［止める］で中止する。
   *
   * **渡されなければ［AIに相談］を出さない。**
   */
  adviseFinding?: (
    work: WorkEntry,
    finding: PlacedFinding,
    signal: AbortSignal
  ) => Promise<FindingAdviceOutcome>;
  /**
   * 助言の下の「相談パネルで続ける」——その指摘を相談パネル（P-21）へ渡す口。
   *
   * 短い助言で足りないときだけ作者が押す。**渡されなければ出さない。**
   */
  consultFinding?: (work: WorkEntry, finding: PlacedFinding) => Promise<void>;
  /**
   * 修正案のあるAIの指摘を、1手で本文へ当てる口（画面のボタンは［直す］。
   * 作者の裁定 2026-10-03「［直す］1手で本文が直る」）。
   *
   * **当てるのは提案パネルの［適用］と同じ関数**（`primeFindings.applyFindingFromMemo`）。
   * 本文への適用をここへ書き直すと、検算・校閲ロック・記録が片方だけ直る日が来る。
   *
   * 渡されなければ、修正案のある指摘も［本文へ］（その行へ飛ぶだけ）になる。
   */
  applyFinding?: (
    work: WorkEntry,
    finding: PlacedFinding
  ) => Promise<FindingFixOutcome>;
  /**
   * ［直す］で当てた1件を戻す口（提案パネルの［戻す］と同じ関数）。
   * 渡されなければ、この画面に［戻す］を出さない（提案パネルの［戻す］は効く）。
   */
  undoFindingFix?: (
    work: WorkEntry,
    finding: PlacedFinding
  ) => Promise<FindingFixOutcome>;
  /**
   * この画面で退けたことを、提案パネルへ伝える口（設計書6.96.5）。
   *
   * **同じ指摘は2つの画面に出る。** こちらで見送っても、向こうの一覧に
   * 残っていると、作者は同じものを二度読むことになる。
   *
   * **呼ぶのは知らせるためだけ**——本文にも置き場にも触らない（置き場への
   * 追記はこの画面が済ませている）。渡されなければ、ただ知らせないだけで
   * 見送りそのものは効く。
   */
  noteFindingDismissed?: (work: WorkEntry, findingId: string) => void;
  /**
   * 事実の照合の行の［これは意図的］（設計書6.88.8）。提案パネルの同じボタンと同じ関数
   * （`ProposalPanel.markIntentional`）で、登録・置き場の判断・両方の画面の片付けまで済ませる。
   * **渡されなければ出さない**
   */
  markFindingIntentional?: (
    work: WorkEntry,
    finding: PlacedFinding
  ) => Promise<FindingFixOutcome>;
  /**
   * 読み間違いの見込みの行（設計書6.42.5）の［読みの辞書へ足す］——その行の語・句・読みを、
   * その話の読みの辞書へ作者の項目として足す口（`features/readingMisread.ts`）。
   *
   * **押したときだけ足す**（実装ルール2）。本文は変えない。足したら置き場に「採った」が足され、
   * 一覧から外れる。**渡されなければ出さない**（押しても何も起きない口を作らない）
   */
  addMisreadToDictionary?: (
    work: WorkEntry,
    finding: PlacedFinding
  ) => Promise<{ ok: true; detail: string } | { ok: false; reason: string }>;
  /**
   * 人物の重複の候補を、設定資料パネルの登場人物タブの候補の欄で開く口
   * （画面のボタンは［設定資料パネルで見る］。作者の裁定 2026-10-19 夜。設計書6.40.4）。
   *
   * **この画面には候補の一覧を置かない**——まとめる・別人にする操作は設定資料パネルの
   * 1か所にだけ置く。ここは件数を知らせて連れて行くだけ。
   * 設定資料パネルを直に読み込まないのは、パネルどうしが読み合う輪を作らないため
   * （繋ぐのは `extension.ts`）。**渡されなければ知らせも出さない**（押せない口を作らない）
   */
  openMergeCandidates?: (work: WorkEntry) => Promise<void>;
  /**
   * 台帳の未決の編集者の提案を読む口（作者の指示 2026-11-08。設計書6.96.5）。
   *
   * **作者モードのときだけ中身を返す**（`reviewProposals.ts` の
   * `loadEditorProposalsForMemo`。編集者モードでは空）。**渡されなければ並べない。**
   */
  loadEditorProposals?: (
    work: WorkEntry
  ) => Promise<ReadonlyArray<Omit<PlacedProposal, "filePath">>>;
  /**
   * 行の押し口（［採る］［読んだ］［見送る］）から、編集者の提案を決める口
   * （`reviewProposals.ts` の `decideEditorProposal`）。
   *
   * 提案パネルの［適用］と同じ道（校閲中の関門・`acceptProposal`・台帳への追記・
   * 決め終えたら送り返し）を通る。**渡されなければ押し口を出さない。**
   */
  decideEditorProposal?: (
    work: WorkEntry,
    proposal: PlacedProposal,
    decision: "accept" | "reject"
  ) => Promise<{ ok: boolean; reason?: string; detail?: string }>;
}

export async function openSceneMemoPanel(
  context: vscode.ExtensionContext,
  work: WorkEntry,
  deps: SceneMemoDeps,
  options: {
    filePath?: string;
    /**
     * フォーカスを奪わずに出す。検知が終わって自動で開くときは true
     * （作者が Ctrl+Alt+M などで押したときは false＝これまでどおり）
     */
    preserveFocus?: boolean;
    /**
     * 開く列。既定は原稿の横（`Beside`）。拡張機能ホストの再起動で残ったタブを
     * 開き直すときだけ、そのタブが居た列を渡す
     */
    viewColumn?: vscode.ViewColumn;
  } = {}
): Promise<void> {
  const preserveFocus = options.preserveFocus === true;
  const existing = openPanels.get(work.id);
  if (existing) {
    await existing.revealAndReload(options.filePath, preserveFocus);
    return;
  }
  const webview = createSceneMemoWebview(
    work,
    options.viewColumn ?? vscode.ViewColumn.Beside,
    preserveFocus
  );
  const panel = new SceneMemoPanel(context, work, deps, webview, options.filePath);
  openPanels.set(work.id, panel);
  await panel.initialize();
}

/* ── 再起動・再読み込みのあとの引き取り（作者の裁定 2026-10-15） ── */

/** タブの題の頭。作品名はこのあとに続く（題から作品を引き直すのに使う） */
const SCENE_MEMO_TAB_PREFIX = "校正・メモパネル: ";

function createSceneMemoWebview(
  work: WorkEntry,
  viewColumn: vscode.ViewColumn,
  preserveFocus: boolean
): vscode.WebviewPanel {
  return vscode.window.createWebviewPanel(
    SCENE_MEMO_VIEW_TYPE,
    `${SCENE_MEMO_TAB_PREFIX}${work.title}`,
    // **原稿エディタの横へ開く**（作者の指示）。書きながら見るものなので、
    // 本文の上に重なっては用をなさない。検知が終わって自動で開くときは
    // フォーカスを原稿に残す（打っている手を止めない）
    { viewColumn, preserveFocus },
    { enableScripts: true, retainContextWhenHidden: true }
  );
}

/** 作品を台帳から引く口（`features` から台帳の本体を掴まないため、渡してもらう） */
export interface SceneMemoWorkLookup {
  findWorkById(id: string): WorkEntry | undefined;
  listWorks(): WorkEntry[];
}

/**
 * 画面の控え（`vscode.setState`）に入れる、引き取りの手がかり。
 * `post()` のたびに画面へ渡し、画面が控える
 */
interface SceneMemoRestoreState {
  workId: string;
  currentFile: string | null;
  /** ［この話に固定］（設計書6.40.4）。再読み込みのあとも固定したまま戻す */
  pinned: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 戻ってきたパネルが、どの作品のものか。
 *
 * **先に控えの作品 id、無ければタブの題の作品名。** 拡張機能ホストの再起動では
 * 控えが届かず（パネルそのものを掴めない）、題しか手がかりが無い。
 * 同じ題の作品が2つあれば当て推量で選ばない——違う作品の付箋を出すより、
 * 開き直してもらうほうが害が小さい。
 */
export function workForRestoredPanel(
  state: unknown,
  title: string,
  works: SceneMemoWorkLookup
): WorkEntry | undefined {
  if (isRecord(state) && typeof state.workId === "string") {
    const byId = works.findWorkById(state.workId);
    if (byId) return byId;
  }
  if (!title.startsWith(SCENE_MEMO_TAB_PREFIX)) return undefined;
  const name = title.slice(SCENE_MEMO_TAB_PREFIX.length);
  const matched = works.listWorks().filter((work) => work.title === name);
  return matched.length === 1 ? matched[0] : undefined;
}

/**
 * 校正・メモパネルを、新しい拡張機能が引き取れるようにする（実機確認リスト 156）。
 *
 * 以前は復元の口が無く、拡張機能ホストが再起動すると（自動更新・「拡張機能ホストを
 * 再起動」）、パネルは画面に残るのに新しい拡張機能はそれを知らず、行を押しても
 * 誰も受けなかった。道は2つある（2026-10-15 に母艦の画面テストで確かめた）：
 *
 * - **ウィンドウの再読み込み**：VS Code が serializer の口へパネルと控えを渡す。
 *   そのパネルをそのまま自分のものとして配線する
 * - **拡張機能ホストの再起動**：serializer は**呼ばれない**（もう出来上がった
 *   パネルなので VS Code は復元しない）。見えるのはタブだけで、パネルは掴めない。
 *   そこで**同じ列へ開き直してから、残ったタブを閉じる**
 */
export function registerSceneMemoPanelRestore(
  context: vscode.ExtensionContext,
  deps: SceneMemoDeps,
  works: SceneMemoWorkLookup
): void {
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(SCENE_MEMO_VIEW_TYPE, {
      deserializeWebviewPanel: async (webview: vscode.WebviewPanel, state: unknown) => {
        await adoptRestoredPanel(context, deps, works, webview, state);
      },
    })
  );
  /*
    **少し待ってから残ったタブを探す。** 再読み込みのときは、復元を待っている
    タブも同じ形でタブの一覧に並ぶ。先に serializer へ渡る機会を与え、引き取れた
    作品のタブには触らない（`replaceOrphanTabs` の中で確かめる）
  */
  setTimeout(() => {
    void replaceOrphanTabs(context, deps, works).catch((error: unknown) => {
      logFailure("校正・メモパネル：再起動のあとに残ったタブを開き直せませんでした", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, ORPHAN_SWEEP_DELAY_MS);
}

const ORPHAN_SWEEP_DELAY_MS = 1_000;

async function adoptRestoredPanel(
  context: vscode.ExtensionContext,
  deps: SceneMemoDeps,
  works: SceneMemoWorkLookup,
  webview: vscode.WebviewPanel,
  state: unknown
): Promise<void> {
  const work = workForRestoredPanel(state, webview.title, works);
  if (!work) {
    logLine(`校正・メモパネル：再読み込みで戻った「${webview.title}」の作品が分からないため、案内に替えました`);
    showUnrestorable(webview);
    return;
  }
  if (openPanels.has(work.id)) {
    // 1作品1枚の約束（`openPanels` が作品ごとに1つ）を守る。先に開いたほうを残す
    webview.dispose();
    return;
  }
  const currentFile =
    isRecord(state) && typeof state.currentFile === "string" ? state.currentFile : undefined;
  const pinned = isRecord(state) && state.pinned === true;
  const panel = new SceneMemoPanel(context, work, deps, webview, currentFile, pinned);
  openPanels.set(work.id, panel);
  // 起き直した直後は共有の書き先がまだ決まっていないので、作品の記録へ直に書く
  workLog(work.folderPath).line(`校正・メモパネル：再読み込みのあと「${work.title}」のパネルを引き取りました`);
  await panel.initialize();
}

/** このパネルのタブか（VS Code は種類の頭に `mainThreadWebview-` を付けて渡す） */
function isSceneMemoTab(tab: vscode.Tab): boolean {
  const input: unknown = tab.input;
  return (
    input instanceof vscode.TabInputWebview &&
    (input.viewType === SCENE_MEMO_VIEW_TYPE ||
      input.viewType.endsWith(`-${SCENE_MEMO_VIEW_TYPE}`))
  );
}

async function replaceOrphanTabs(
  context: vscode.ExtensionContext,
  deps: SceneMemoDeps,
  works: SceneMemoWorkLookup
): Promise<void> {
  const orphans: Array<{ tab: vscode.Tab; viewColumn: vscode.ViewColumn }> = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (isSceneMemoTab(tab)) orphans.push({ tab, viewColumn: group.viewColumn });
    }
  }
  for (const { tab, viewColumn } of orphans) {
    const work = workForRestoredPanel(undefined, tab.label, works);
    // 引き取り済み（再読み込みで serializer に渡ってきた）なら、それは生きている
    if (work && openPanels.has(work.id)) continue;
    /*
      **開き直してから閉じる。** 先に閉じると、列にほかのタブが無いとき列ごと
      畳まれて、原稿の横の位置が崩れる。フォーカスは奪わない（作者は原稿を
      書いている最中かもしれない）
    */
    if (work) {
      await openSceneMemoPanel(context, work, deps, { viewColumn, preserveFocus: true });
      workLog(work.folderPath).line(
        `校正・メモパネル：拡張機能ホストの再起動のあとに残った「${work.title}」のパネルを、${viewColumn}列目へ開き直しました`
      );
    } else {
      const webview = vscode.window.createWebviewPanel(
        SCENE_MEMO_VIEW_TYPE,
        tab.label,
        { viewColumn, preserveFocus: true },
        { enableScripts: false }
      );
      context.subscriptions.push(webview);
      showUnrestorable(webview);
      logLine(
        `校正・メモパネル：拡張機能ホストの再起動のあとに残った「${tab.label}」の作品が分からないため、案内に替えました`
      );
    }
    await vscode.window.tabGroups.close(tab, true);
  }
}

/**
 * 作品が分からないときの画面。**押しても誰も受けない一覧を残さない**——作者には
 * 壊れているのか対象外なのかが分からない。文と開き直し方だけを出し、受け口は持たない
 */
function showUnrestorable(webview: vscode.WebviewPanel): void {
  webview.webview.options = { enableScripts: false };
  webview.webview.html = buildSceneMemoUnrestorableHtml(webview.webview.cspSource);
}

/**
 * 原稿エディタのカーソルが動いたことを、開いているパネルへ伝える。
 *
 * **開いていなければ何もしない。** 見ていない画面のために本文を読み直す
 * 必要はない。**片方向**——パネルは光らせるだけで、本文は動かさない。
 */
export function noteSceneMemoCaret(filePath: string, line: number): void {
  // **いま前にある本文からの知らせだけを追う。** 原稿の画面はカーソルを 200ms まとめて送るので、
  // 別の話へ替えた直後に、裏へ回った面の知らせが遅れて届き、パネルを前の話へ戻した
  // （2026-12-07、E2E memoPanelFollowEpisode）。`followSceneMemoEpisode` より前で捨てる——
  // 中で捨てると、ピンを外したときの追いつき先（lastSeenEpisode）が古い話に書き換わる
  if (!isCaretFromFrontText(filePath)) return;
  // 話の替わり目（合本の中で別の話へ入ったときなど）も、ピンも、追う決め方と同じ1か所で決める
  void followSceneMemoEpisode(filePath, line, followWorkLookup);
}

/**
 * 見張り（`watchSceneMemoFollow`）が知っている「いま前にある本文」。見張りが立っていない間
 * （試しの一部・起動の途中）は undefined で、カーソルの知らせを今までどおり追う。
 */
let followFront:
  | {
      frontManuscript: SceneMemoFollowSources["frontManuscript"];
      /** 最後に前へ出た本文（原稿の画面・文字の画面のどちらの道でも）。比べる表記 */
      lastFrontKey: string | undefined;
    }
  | undefined;

/**
 * カーソルの知らせの本文が、いま前にある本文か（決まりは `core/frontText.ts` の1か所）。
 *
 * 見張りの2つの道が控えた本文で包んで渡す。右の単話プロットの追従と、原稿エディターの
 * 「最後のカーソル」も `extension.ts` からこれを使う（同じ遅れた知らせを受けるため。1.14.10）。
 * 見張りが立っていない間は、今までどおり追う。
 */
export function isCaretFromFrontText(filePath: string): boolean {
  if (!followFront) return true;
  return isFromFrontText(filePath, followFront.frontManuscript(), followFront.lastFrontKey);
}

/* ── 開いている話に連動する（作者の頼み 2026-12-06。設計書6.40.4） ── */

/** 本文の道から、その本文が属する作品を引く口（登録簿は `extension.ts` が持つ） */
export type SceneMemoFindWork = (filePath: string) => WorkEntry | undefined;

/**
 * 最後に前へ出た話。**ピンが入っている間も覚えておく**——ピンを外した瞬間に、
 * いま作者が書いている話へ追いつくため
 */
let lastSeenEpisode: { filePath: string; line: number | undefined } | undefined;
/** 最後に渡された作品の引き方。カーソルの知らせ（引き方を持たない道）とピンを外したときに使う */
let followWorkLookup: SceneMemoFindWork = () => undefined;

/**
 * 前に出た本文に、開いている校正・メモパネルを合わせる（設計書6.40.4）。
 *
 * **どのパネルを何に替えるかは `core/sceneMemoFollow.ts` の1か所が決める。** ここは
 * パネルの様子を渡して、決まったことを当てるだけ。
 *
 * **焦点は奪わない。** パネルの中身を描き直すだけで、前に出す（`reveal`）・作る・
 * コマンドを撃つことはしない——作者は原稿を打っている最中である。
 *
 * パネルが1枚も開いていなければ何もしない（見ていない画面のために走査しない）。
 */
export async function followSceneMemoEpisode(
  filePath: string,
  line: number | undefined,
  findWork: SceneMemoFindWork
): Promise<void> {
  lastSeenEpisode = { filePath, line };
  followWorkLookup = findWork;
  if (openPanels.size === 0) return;

  const panels = [...openPanels.values()];
  const fileKey = paths.pathKeyForComparison(filePath);
  // 開いているパネルの話ならその作品（走査済みの一覧で分かる）。無ければ登録簿から引く
  const covering = panels.find((panel) => panel.covers(filePath));
  const toWork = covering ? covering.currentWork : findWork(filePath);
  const step = planSceneMemoFollow(
    panels.map((panel) => panel.followState(filePath)),
    { workId: toWork?.id, fileKey }
  );
  if (!step) return;
  const target = openPanels.get(step.panelWorkId);
  if (!target) return;
  if (step.kind === "work") {
    if (toWork) await target.followWork(toWork, filePath, line);
    return;
  }
  target.showEpisode(filePath, line);
}

/** 前に出た原稿を知る道（`extension.ts` が本物を渡す。試しでは代役を渡す） */
export interface SceneMemoFollowSources {
  /** 原稿エディターの面が前に来た・前の面の向きが替わった（`manuscriptEditor.ts`） */
  onDidChangeFrontManuscript: (listener: () => void) => { dispose(): void };
  /** 前に出ている原稿エディターの原稿（`manuscriptEditor.ts` の `frontManuscript`） */
  frontManuscript: () => { filePath: string; active: boolean } | undefined;
  /** 文字の画面（素のエディター）が前に来た */
  onDidChangeActiveTextEditor: (
    listener: (editor: { document: { uri: vscode.Uri } } | undefined) => void
  ) => { dispose(): void };
  findWork: SceneMemoFindWork;
}

/**
 * 話を切り替える道を見張って、校正・メモパネルを追わせる（設計書6.40.4）。
 *
 * - **原稿の画面**（縦書・横書・脚本）：`TextEditor` を持たないので `activeTextEditor` では
 *   辿れない（`manuscriptEditor.ts` の `openManuscriptForReading` の注）。原稿エディターが
 *   面の前に来たとき鳴らす知らせ（`onDidChangeViewState` から）を聞き、前の原稿を読む。
 *   **前に出ている（`active`）ときだけ**採る——`frontManuscript` は前に無いとき最後の面を
 *   返すので、パネルを押しただけで古い話を掴む
 * - **文字の画面**：前に来た editor の文書。**editor が無い知らせは捨てる**（焦点がパネルへ
 *   移っただけで、話が替わったのではない）
 * - ［前の話］［次の話］は、どちらかの画面を前に出すので、上の2つで拾える
 * - 原稿のカーソル（合本の中の話の替わり目）は `noteSceneMemoCaret` が同じ決め方へ渡す。
 *   **いま前にある本文からの知らせだけ**（上の2つの道が控えた本文と比べる）
 */
export function watchSceneMemoFollow(sources: SceneMemoFollowSources): vscode.Disposable {
  followWorkLookup = sources.findWork;
  const front0 = sources.frontManuscript();
  const state: NonNullable<typeof followFront> = {
    frontManuscript: sources.frontManuscript,
    lastFrontKey: front0?.active ? paths.pathKeyForComparison(front0.filePath) : undefined,
  };
  followFront = state;
  const subscriptions = [
    sources.onDidChangeFrontManuscript(() => {
      const front = sources.frontManuscript();
      if (!front?.active) return;
      state.lastFrontKey = paths.pathKeyForComparison(front.filePath);
      const caret = lastManuscriptCaret();
      const line =
        caret && paths.pathKeyForComparison(caret.filePath) === paths.pathKeyForComparison(front.filePath)
          ? caret.line
          : undefined;
      void followSceneMemoEpisode(front.filePath, line, sources.findWork);
    }),
    sources.onDidChangeActiveTextEditor((editor) => {
      if (!editor) return;
      const filePath = paths.fromUri(editor.document.uri);
      state.lastFrontKey = paths.pathKeyForComparison(filePath);
      void followSceneMemoEpisode(filePath, undefined, sources.findWork);
    }),
  ];
  return {
    dispose: () => {
      subscriptions.forEach((item) => item.dispose());
      // 外した見張りの控えで、あとのカーソルの知らせを捨て続けない
      if (followFront === state) followFront = undefined;
    },
  };
}

/**
 * 本文が保存されたら、一覧を作り直す。
 *
 * 開いているパネルのうち、そのファイルを含む作品のものだけが読み直す。
 */
export async function refreshSceneMemos(filePath: string): Promise<void> {
  for (const panel of openPanels.values()) {
    if (panel.covers(filePath)) await panel.reload();
  }
}

/**
 * 指摘の判断が済んだことを、開いているパネルへ伝える（設計書6.96.5）。
 *
 * **同じ指摘は2つの画面に出る。** 提案パネルで採る・退けると置き場には
 * 追記されるが、こちらは**本文の保存でしか読み直さない**ため、片付けた
 * はずの指摘が横に残り続けていた。
 *
 * 開いていなければ何もしない（見ていない画面のために本文を読み直さない）。
 */
export async function refreshSceneMemoFindings(workId: string): Promise<void> {
  const panel = openPanels.get(workId);
  if (panel) await panel.reload();
}

/**
 * 人物の重複の候補の知らせだけを数え直す（設計書6.40.4）。
 *
 * 設定資料パネルで候補を片づけるたびに呼ばれる。**本文は読み直さない**——
 * 人物を1組まとめただけで70万字の合本を読み直すと、片づける手が止まる。
 */
export async function refreshSceneMemoMergeNotice(workId: string): Promise<void> {
  const panel = openPanels.get(workId);
  if (panel) await panel.recountMergeCandidates();
}

/**
 * 人物の重複の候補の数（詳細メニューの印と同じ数え方。`extension.ts` の mergeCandidates）。
 * **読めなければ0**——知らせが出ないだけで実害はない
 */
async function countMergeCandidates(work: WorkEntry): Promise<number> {
  try {
    const loaded = await new CharacterStore(work).loadAll();
    return findDuplicateGroups(loaded.characters).length;
  } catch {
    return 0;
  }
}

/**
 * 次の／前のメモへ飛ぶ（コマンド。設計書6.40.4）。
 *
 * **パネルが開いていなくても飛べる。** 作者がキー割当だけで使う道である。
 * 開いていれば、そちらの光る行も追いつく（本文が動けばカーソルの
 * 知らせが返ってくる）。
 */
export async function jumpSceneMemo(
  work: WorkEntry,
  direction: "next" | "prev",
  deps: SceneMemoDeps
): Promise<void> {
  const collected = await collectMemos(work, deps);
  /*
    **指摘も回る**（設計書6.96.5）。作者が直したい順は、付箋とAIの指摘を
    分けた順ではなく本文の順である。一覧では位置順に混ぜておきながら、
    飛ぶときだけ付箋しか止まらないのでは、混ぜた意味が半分になる。
  */
  const rows = mergeNoteRows(
    collected.memos,
    collected.findings,
    collected.order,
    collected.proposals
  );
  if (rows.length === 0) {
    void vscode.window.showInformationMessage(
      `「${work.title}」の本文にメモはありません。` +
        `${memoHint(collected.memoMarkers)}。`
    );
    return;
  }

  const current = currentPosition(collected.files);
  const target =
    direction === "next"
      ? nextNoteRow(rows, current, collected.order)
      : prevNoteRow(rows, current, collected.order);
  if (!target) return;

  await revealTextLocation(
    target.filePath,
    target.line,
    deps.revealInManuscript,
    SCENE_MEMO_KIND,
    work
  );
}

/* ── 材料を集める ──────────────────────────────── */

interface CollectedMemos {
  memos: SceneMemo[];
  /**
   * いまの本文の位置まで決まったAIの指摘（設計書6.96.3）。
   *
   * **「消えた」ものはもう入っていない**——`locateFindings` が落とす。
   * ここで捨て直す処理を書くと、捨て方が2か所に分かれる。
   */
  findings: PlacedFinding[];
  /** 作者モードの、台帳の未決の編集者の提案（2026-11-08） */
  proposals: PlacedProposal[];
  files: EpisodeFile[];
  /** 話数順のファイルの並び（次へ・戻るの順序の元） */
  order: string[];
  /** 読めなかった話。**黙って落とさない** */
  notices: string[];
  /**
   * 合本ファイルの中身（道 → 生の本文）。**合本のときだけ入れる。**
   *
   * メモの行からその話の見出しを引くのに要る。ばらのファイルでは
   * ファイル単位の見出しで足りるので、抱えない——合本は70万字ある。
   */
  collectedTexts: Map<string, string>;
  /** その作品のメモの印（設計書6.40.8）。［済み］で消すときも同じ組で照らす */
  memoMarkers: MemoMarkers;
}

/**
 * `Finding.file`（作品フォルダーからの相対パス）と、走査で得た絶対パスを
 * **同じ表記へ揃える**ための鍵。
 *
 * **ここがずれると、指摘が1件も出ない。** `locateFindings` は
 * 「ファイル表記 → 全文」の Map を `Finding.file` そのままで引くので、
 * 区切り文字が食い違うだけで全件が黙って消える（エラーにもならない）。
 * **表記を決めるのは `core/findingSource.ts` の1か所**で、記録する側も
 * ここも同じ関数を通す——写しを置くと、片方だけが直る日が来る。
 */
function fileKeyOf(work: WorkEntry, filePath: string): string {
  return findingFileKey(work.folderPath, filePath);
}

/**
 * 付箋と指摘を集める。
 *
 * **本文を読むのはここだけ**である。位置の探し直し
 * （`core/findingLocation.ts`）は `vscode` に触れないので、本文は
 * こちらが渡す。読み終えたら手放す——合本は70万字あり、指摘の数だけ
 * 抱え続けると開いている間ずっと居座る。
 */
async function collectMemos(
  work: WorkEntry,
  deps: SceneMemoDeps
): Promise<CollectedMemos> {
  // **先に指摘を読む。** どのファイルの全文が要るかは、指摘が決める
  const { stored, marks } = await loadVisibleFindings(work);
  const wanted = new Set(
    [...stored, ...marks.filter((mark) => mark.status === "pending")].map((finding) => fileKeyOf(work, finding.file))
  );

  // **走査が読んだバイトを使い回す**（下の読みの言い分）
  const scan = await scanWork(work, { keepBytes: true });
  // 作品のメモの印（設計書6.40.8）。壊れた設定では投げる（パネルが理由を出す）
  const memoMarkers = await readMemoMarkers(work);
  const memos: SceneMemo[] = [];
  const notices: string[] = [];
  const order: string[] = [];
  const collectedTexts = new Map<string, string>();
  /** 指摘の位置を探し直すための本文（鍵 → 全文）。使い終えたら捨てる */
  const findingTexts = new Map<string, string>();
  /** 鍵 → 絶対パス。指摘は相対パスしか持たないので、開くために要る */
  const absolutePaths = new Map<string, string>();

  for (const episode of scan.episodes) {
    order.push(episode.filePath);
    const key = fileKeyOf(work, episode.filePath);
    absolutePaths.set(key, episode.filePath);
    if (episode.hasConflictMarkers) {
      // どちらが本文か決められないファイルは触らない（原稿を壊さない）
      notices.push(`${episode.fileName} は、どちらの文を残すか決まっていないため読みません。`);
      continue;
    }
    try {
      /*
        **走査が読んだバイトから本文にする**（動作の高速化、2026-11-27）。走査は
        一括読みで全話を読み終えている。ここで全話を `vscode.workspace.fs` で
        1つずつ読み直すと、作品のファイルが変わるたびに話数ぶんの往復が並んでいた。
        本文にする関数は読み直しと同じ `decodeBytes`（改行を LF に揃え、文字コードも
        同じ見分け）なので、付箋・指摘の位置は前と変わらない。走査が読めなかった
        ファイルと、バイトを添えない走査（試験の代役）では、これまでどおり読み直す
      */
      const bytes = scan.bytes?.get(episode.filePath);
      const content = bytes ? decodeBytes(bytes) : await readTextFile(episode.filePath);
      memos.push(...parseMemos(content.text, episode.filePath, memoMarkers));
      // 閉じていない囲みは、付箋の代わりに「閉じていない」の行を出す（設計書6.40.8）
      const unclosed = unclosedMemoCommentLine(content.text, memoMarkers);
      if (unclosed !== null) memos.push(unclosedCommentMemo(episode.filePath, unclosed));
      if (isCollectedFile(episode.collectedCount)) {
        collectedTexts.set(
          paths.pathKeyForComparison(episode.filePath),
          content.text
        );
      }
      if (wanted.has(key)) findingTexts.set(key, content.text);
    } catch (error) {
      // **数えて残す。** 黙って落とすと、その話のメモが無いことにされる
      notices.push(`${episode.fileName} を読み込めませんでした。`);
      workLog(work.folderPath).failure("校正・メモパネル：本文の読み込み", {
        ファイル: episode.filePath,
        詳細: messageOf(error),
      });
    }
  }

  const located = [
    /*
      **同じ行の片方を当てて原文が消えた指摘は、写し直して並べる**（設計書6.96.5。
      モバイル版の実機 2026-12-08）。置き場の原文は書き換えず、このパソコンで当てた
      書き換えの控え（`sessionLineEdits`）から計算する。作者が手で直した行は写さない
    */
    ...locateFindingsCarrying(
      // 鍵の表記を揃えてから渡す（`fileKeyOf` の言い分）
      stored.map((finding) => ({ ...finding, file: fileKeyOf(work, finding.file) })),
      findingTexts,
      sessionLineEdits,
      (key) => absolutePaths.get(key)
    ),
    // 〓の行は〓そのものと1対1で突き合わせる（前後の字を直しても、〓が残れば出る。設計書5.4.2）
    ...placeSjisMarkFindings(
      marks.map((finding) => ({ ...finding, file: fileKeyOf(work, finding.file) })),
      findingTexts
    ),
  ].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  findingTexts.clear();

  const findings: PlacedFinding[] = [];
  for (const finding of located) {
    const filePath = absolutePaths.get(finding.file);
    // 走査に無いファイルの指摘は、開く先が無いので出さない
    if (!filePath) continue;
    findings.push({ ...finding, filePath });
  }

  const proposals = await collectEditorProposals(work, deps, absolutePaths, notices);

  return {
    memos: sortMemos(memos, order),
    findings,
    proposals,
    files: scan.episodes,
    order,
    notices,
    collectedTexts,
    memoMarkers,
  };
}

/**
 * 台帳の未決の編集者の提案を、本文の場所へ結び付ける（作者の指示 2026-11-08）。
 *
 * **指摘と違い、位置が見つからなくても捨てない。** 指摘は「消えたら捨てる」
 * （6.96.3）が、提案を捨てると作者が見送れず、未決のまま送り返しが永久に走らない。
 * 行は台帳のまま出す——採る側（`acceptProposal`）がその行で照らし、合わなければ
 * 理由を返す。走査に無いファイルも、作品の場所と繋いだ道で出す。
 *
 * **読めなくても一覧全体は止めない**（付箋と指摘は出す）。理由はログへ、画面には1文。
 */
async function collectEditorProposals(
  work: WorkEntry,
  deps: SceneMemoDeps,
  absolutePaths: ReadonlyMap<string, string>,
  notices: string[]
): Promise<PlacedProposal[]> {
  if (!deps.loadEditorProposals) return [];
  try {
    const rows = await deps.loadEditorProposals(work);
    return rows.map((row) => {
      const joined = paths.join(work.folderPath, row.file);
      return {
        ...row,
        filePath: absolutePaths.get(fileKeyOf(work, joined)) ?? joined,
      };
    });
  } catch (error) {
    notices.push("編集者の提案を読み込めませんでした。");
    workLog(work.folderPath).failure("校正・メモパネル：編集者の提案の読み込み", {
      作品: work.title,
      詳細: messageOf(error),
    });
    return [];
  }
}

/**
 * 残してある指摘のうち、**並べてよいもの**だけを読む（設計書6.96.4）。
 *
 * 期限切れと、判断の済んだものは `visibleFindings` が落とす。
 * **ファイルからは消さない**——消えるのは作者が明示の操作をしたときだけ。
 *
 * **「Shift_JIS に無い字」の行（`marks`）は別に、判断も日付も見ずに全部返す**（設計書5.4.2）。
 * 〓が本文に残る限り出す行なので日付で隠さず、見送った行も自分の〓を取っておくために突き合わせへ
 * 入れる（`placeSjisMarkFindings` が未決のものだけを並べる）
 */
async function loadVisibleFindings(work: WorkEntry) {
  const all = await new FindingStore(work).load();
  return {
    stored: visibleFindings(
      all.filter((finding) => !isSjisMarkFinding(finding)),
      findingsRetentionDays()
    ),
    marks: all.filter(isSjisMarkFinding),
  };
}

/**
 * いまの位置（次へ・戻るの起点）。
 *
 * **原稿エディタは `TextEditor` を持たない**ので、まずそちらが覚えている
 * カーソルを見る。無ければ素のエディタ、それも無ければ**その話の先頭**
 * として扱う（設計書6.40.4）。
 */
function currentPosition(files: readonly EpisodeFile[]): MemoPosition | null {
  const caret = lastManuscriptCaret();
  if (caret && belongsTo(files, caret.filePath)) return caret;

  const editor = vscode.window.activeTextEditor;
  if (editor) {
    const filePath = paths.fromUri(editor.document.uri);
    if (belongsTo(files, filePath)) {
      return { filePath, line: editor.selection.active.line + 1 };
    }
  }
  return null;
}

function belongsTo(
  files: readonly EpisodeFile[],
  filePath: string
): boolean {
  const key = paths.pathKeyForComparison(filePath);
  return files.some(
    (file) => paths.pathKeyForComparison(file.filePath) === key
  );
}

/* ── 画面 ──────────────────────────────────── */

/** 画面から届く用件 */
type PanelMessage =
  | { type: "ready" }
  | { type: "next" }
  | { type: "prev" }
  | { type: "reveal"; filePath: string; line: number }
  | { type: "done"; filePath: string; line: number; raw: string }
  /** 修正案のあるAIの指摘を、提案パネルの［適用］と同じ道で本文へ当てる（6.96.5） */
  | { type: "fix"; findingId: string }
  /** 修正案の無い推敲の指摘について、行の下に短い助言を出す（P-47。設計書6.96.5） */
  | { type: "consult"; findingId: string }
  /** 考えている途中の助言を止める */
  | { type: "stopAdvice"; findingId: string }
  /** 行の下の助言を閉じる */
  | { type: "closeAdvice"; findingId: string }
  /** 助言の下の「相談パネルで続ける」 */
  | { type: "consultInChat"; findingId: string }
  /** 上の帯の［提案パネル］ */
  | { type: "openProposals" }
  /** 人物の重複の候補の知らせの［設定資料パネルで見る］（設計書6.40.4） */
  | { type: "openMergeCandidates" }
  /** 帯に出ている直近の1手（［直す］か［済み］）を戻す */
  | { type: "undoFix" }
  /** AIの指摘を退ける。**追記で残す**だけで、指摘の行は書き換えない */
  | { type: "dismissFinding"; findingId: string }
  /** 事実の照合の行の［これは意図的］（設計書6.88.8） */
  | { type: "markIntentional"; findingId: string }
  /** 読み間違いの見込みの行の［読みの辞書へ足す］（設計書6.42.5） */
  | { type: "addReading"; findingId: string }
  | { type: "openSettings" }
  /**
   * 編集者の提案を決める（［採る］［読んだ］は accept、［見送る］は reject）。
   * 決める中身は拡張機能の側（`deps.decideEditorProposal`）にある
   */
  | { type: "decideProposal"; proposalId: string; decision: "accept" | "reject" }
  | { type: "filter"; onlyCurrent: boolean; tag: string; query: string }
  /** ［この話に固定］（設計書6.40.4） */
  | { type: "pin"; pinned: boolean }
  | { type: "export" };

/** ［済み］で消したメモ（帯の［戻す］で元へ差し込む） */
interface DoneStep {
  kind: "done";
  filePath: string;
  /** 元の位置を確かめるための控え（上下の隣の行を含む） */
  removed: RemovedMemoLine;
  /** 帯に出す話の呼び名。消す前に引いておく（読み直すと引けなくなる） */
  label: string;
}

/**
 * 行の下に出している助言（P-47）。
 *
 * **拡張機能の側で持つ。** 画面は一覧を届くたびに作り直す（カーソルが
 * 動いただけでも描き直す）ので、画面の中に置くと消える。鍵は指摘の id
 * （行番号は読み直しで変わる）。
 */
type AdviceView =
  | { status: "thinking" }
  | {
      status: "answered";
      point: string;
      examples: FindingAdviceExample[];
      noNeed: boolean;
      cached: boolean;
    }
  | { status: "failed"; reason: string };

/** 上の帯の［戻す］で戻せる、直近の1手 */
type UndoableStep = { kind: "fix"; finding: PlacedFinding } | DoneStep;

/**
 * シーンメモの画面の種類。**提案パネルが、シーンメモの列を探すのに使う**
 * （右の列を基準にする。作者の指示、2026-09-23）
 */
export const SCENE_MEMO_VIEW_TYPE = "novelai.sceneMemos";

class SceneMemoPanel {
  private readonly panel: vscode.WebviewPanel;

  private memos: SceneMemo[] = [];
  /** 最後に読んだ作品のメモの印（設計書6.40.8）。［済み］・［戻す］・案内に使う */
  private memoMarkers: MemoMarkers = DEFAULT_MEMO_MARKERS;
  /** いまの本文の位置まで決まったAIの指摘（設計書6.96.5） */
  private findings: PlacedFinding[] = [];
  /** 作者モードの、台帳の未決の編集者の提案（2026-11-08） */
  private proposals: PlacedProposal[] = [];
  private files: EpisodeFile[] = [];
  private order: string[] = [];
  private notices: string[] = [];
  private chapterLabels = new Map<string, { label: string; title: string }>();
  /**
   * 合本の中のメモだけ、1件ずつの見出しを持つ（`memoKey` を鍵にする）。
   *
   * ファイル単位の見出しは合本では「第1〜219話」という範囲表記になり、
   * どの話のメモか分からなかった（2026-09-12）。
   */
  private memoLabels = new Map<string, { label: string; title: string }>();

  /** いま開いている話。カーソルの知らせで動く */
  private currentFile: string | null = null;
  /** 光らせる付箋（カーソルにいちばん近いもの） */
  private activeKey = "";

  private onlyCurrent = false;
  private tag = "";
  private query = "";

  /**
   * ［この話に固定］（作者の頼み 2026-12-06。設計書6.40.4）。入れている間は、話を
   * 切り替えても追わない
   */
  private pinned = false;
  /**
   * 作品を替える読み込みの番号。**最後に頼まれた替え先だけを当てる**——A→B→A と速く
   * 替えると、遅れて終わった B の読み込みがあとから一覧を上書きする
   */
  private followTicket = 0;
  /** 読んでいる途中の作品の替え先（同じ行き先の撃ち直しを止める。`followWork`） */
  private pendingFollow:
    | { workId: string; fileKey: string; line: number | undefined }
    | undefined;
  private disposed = false;

  /**
   * 上の帯に出す、戻せる直近の1手（「直しました ［戻す］」「メモを済みに
   * しました ［戻す］」）。
   *
   * **一覧の行には置けない**——当てた指摘は判断が済み、済ませたメモは
   * 本文から消えて、どちらも一覧から外れる。
   *
   * **［直す］と［済み］で1つの枠を分け合う**（作者の裁定 2026-10-04
   * 「［直す］と同じ形にする」）。次の手がこの枠を取るので、帯は次の操作で
   * 入れ替わる。それより前の［直す］は提案パネルの［戻す］で戻せる
   * （行が「適用済み」で残っている）。それより前の［済み］は Git の復元か、
   * VS Code の「元に戻す」（開いている話のとき）で戻す。
   */
  private lastUndoable: UndoableStep | null = null;

  /** 人物の重複の候補の数（上の知らせ。0なら出さない。設計書6.40.4） */
  private mergeCandidateCount = 0;

  /** 行の下に出している助言（指摘の id → 中身） */
  private readonly advice = new Map<string, AdviceView>();
  /** 考えている途中の助言の止め口（［止める］） */
  private readonly adviceAborts = new Map<string, AbortController>();

  constructor(
    context: vscode.ExtensionContext,
    /**
     * 出している作品。**作品をまたいで話を切り替えると替わる**（`followWork`。
     * 設計書6.40.4）ので readonly にしない
     */
    private work: WorkEntry,
    private readonly deps: SceneMemoDeps,
    /**
     * 配線するパネル。**新しく作ったものも、再読み込みで戻ってきたものも
     * 同じ配線を通す**（受け口・中身・閉じたときの片づけが2か所に分かれると、
     * 片方だけ直す事故が起きる）
     */
    panel: vscode.WebviewPanel,
    filePath?: string,
    /** 再読み込みの前に［この話に固定］が入っていたか（画面の控えから） */
    pinned = false
  ) {
    this.currentFile = filePath ?? lastManuscriptCaret()?.filePath ?? null;
    this.pinned = pinned && this.currentFile !== null;

    this.panel = panel;
    // 戻ってきたパネルは、前の版の設定のまま来るので書き直す
    this.panel.webview.options = { enableScripts: true };
    context.subscriptions.push(this.panel);
    this.panel.onDidDispose(() => {
      this.disposed = true;
      // 作品を替えていることがあるので、作ったときの作品ではなく今の作品の鍵で外す
      if (openPanels.get(this.work.id) === this) openPanels.delete(this.work.id);
      // 閉じたら考えている途中の助言も止める（答えを出す先が無い）
      for (const controller of this.adviceAborts.values()) controller.abort();
      this.adviceAborts.clear();
    });

    this.panel.webview.html = buildSceneMemoPanelHtml(
      createNonce(),
      this.panel.webview.cspSource
    );
    // 押さずに焦点を受けたら、出ている窓へ焦点を戻す（ほかのパネルと同じ。設計書6.81）
    listenForFocusWithoutPointer(this.panel.webview, "校正・メモパネル");
    this.panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.handleMessage(message as PanelMessage);
    });
  }

  async initialize(): Promise<void> {
    await this.load();
  }

  async reload(): Promise<void> {
    await this.load();
  }

  async revealAndReload(filePath?: string, preserveFocus = false): Promise<void> {
    this.panel.reveal(this.revealColumn(preserveFocus), preserveFocus);
    // ［この話に固定］が入っていれば、開き直しでも固定した話のまま（6.40.4）
    if (filePath && !this.pinned) this.currentFile = filePath;
    // 開きっぱなしのパネルは、そのあと書かれた付箋を知らない
    await this.load();
  }

  /**
   * 開いているパネルを前に出す列。
   *
   * **作者が押して開くとき**（Ctrl+Alt+M など。`preserveFocus` が偽）は
   * これまでどおり `ViewColumn.Beside`（いま前面の列の横）。
   *
   * **検知が終わって自動で前に出すとき**（作者の裁定 2026-10-04）は、
   * **パネルがいま居る列のまま**前に出す。`Beside` で前に出すと、同じ右の列に
   * 提案パネルが重なっていたときに、パネルがさらに右の3列目へ移った
   * （画面の自動テスト `test/e2e/checkOpensMemoPanel.test.ts` で見つかった）。
   * ただし、その列の前面が原稿（原稿エディター・素のエディター）なら、原稿の上に
   * 重ねないよう、これまでどおり横へ出す（6.25.11 の「原稿の列を空けない」）。
   *
   * 「前面の列」（`activeTabGroup`）では決めない。原稿エディターの中の
   * キー（Ctrl+Alt+T など）は画面から拡張機能へ渡る道もあり、そのとき前面の
   * 列が原稿の列とは限らない。見るのは、パネルが居る列に何が出ているかだけ
   */
  private revealColumn(preserveFocus: boolean): vscode.ViewColumn {
    if (!preserveFocus) return vscode.ViewColumn.Beside;
    const own = this.panel.viewColumn;
    if (own === undefined) return vscode.ViewColumn.Beside;
    try {
      const group = vscode.window.tabGroups.all.find(
        (candidate) => candidate.viewColumn === own
      );
      const input: unknown = group?.activeTab?.input;
      const manuscriptInFront =
        input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText;
      return manuscriptInFront ? vscode.ViewColumn.Beside : own;
    } catch {
      // 列を読めない環境では、これまでどおり横へ出す
      return vscode.ViewColumn.Beside;
    }
  }

  /** 人物の重複の候補だけを数え直して描き直す（`refreshSceneMemoMergeNotice`） */
  async recountMergeCandidates(): Promise<void> {
    if (!this.deps.openMergeCandidates) return;
    const count = await countMergeCandidates(this.work);
    if (count === this.mergeCandidateCount) return;
    this.mergeCandidateCount = count;
    this.post();
  }

  /** その本文が、この作品の話か（保存の知らせを振り分ける） */
  covers(filePath: string): boolean {
    return belongsTo(this.files, filePath);
  }

  /** 出している作品（追う決め方へ渡す） */
  get currentWork(): WorkEntry {
    return this.work;
  }

  /** 追う決め方（`core/sceneMemoFollow.ts`）へ渡す、このパネルの様子 */
  followState(filePath: string): SceneMemoFollowPanel {
    return {
      workId: this.work.id,
      currentKey: this.currentKey,
      pinned: this.pinned,
      coversFile: this.covers(filePath),
    };
  }

  /**
   * 同じ作品の中で、出す話を替える・光る行を付け替える（設計書6.40.4）。
   *
   * **読み直さない。** 話が替わっただけで本文は変わっていないので、いま持っている
   * 一覧の「この話」と光る行を付け替えて描き直すだけでよい（合本は70万字ある）。
   * 替えてよいか（ピン）は呼ぶ前に `planSceneMemoFollow` が決めている。
   *
   * @param line 原稿のカーソルの行。分からなければ光る行は付けない
   */
  showEpisode(filePath: string, line: number | undefined): void {
    // 作品を替える読み込みの途中なら、それより新しいこちらを採る
    this.followTicket += 1;
    this.pendingFollow = undefined;
    // **話が変わったら、件数と並びも変わる**（「この話 N件」「この話だけ」と見出し）。
    // 光る行が同じでも描き直す必要がある
    const movedFile = this.currentKey !== paths.pathKeyForComparison(filePath);
    this.currentFile = filePath;

    const near = line === undefined ? undefined : nearestMemo(this.memos, filePath, line);
    const key = near ? memoKey(near) : movedFile ? "" : this.activeKey;
    if (key === this.activeKey && !movedFile) return;
    this.activeKey = key;
    this.post();
  }

  /**
   * 作品をまたいで話が替わった。その作品の一覧へ替える（設計書6.40.4）。
   *
   * **読み終えてから、替えてよいかをもう一度確かめる。** 読む間にピンが入った・
   * その作品のパネルが別に開いた・もっと新しい切り替えが来た・その本文が話では
   * なかった（走査の一覧に無い）ときは替えない。
   */
  async followWork(work: WorkEntry, filePath: string, line: number | undefined): Promise<void> {
    /*
      **同じ行き先を読んでいる途中なら、撃ち直さない**（行だけ控える）。別の作品の原稿が
      前に出た直後は、パネルはまだ前の作品なので、カーソルの知らせが届くたびに同じ
      「作品ごと替える」が来る。撃ち直すと走査が重なり、動かし続ける間は替わらない
    */
    const fileKey = paths.pathKeyForComparison(filePath);
    const pending = this.pendingFollow;
    if (pending && pending.workId === work.id && pending.fileKey === fileKey) {
      pending.line = line;
      return;
    }
    this.followTicket += 1;
    const ticket = this.followTicket;
    const mine = { workId: work.id, fileKey, line };
    this.pendingFollow = mine;
    try {
      await this.followWorkNow(work, filePath, ticket, mine);
    } finally {
      if (this.pendingFollow === mine) this.pendingFollow = undefined;
    }
  }

  private async followWorkNow(
    work: WorkEntry,
    filePath: string,
    ticket: number,
    request: { line: number | undefined }
  ): Promise<void> {
    let collected: CollectedMemos;
    try {
      collected = await collectMemos(work, this.deps);
    } catch (error) {
      // 追えなかっただけで、作者の手は止めない（前の作品の一覧のまま残す）
      workLog(work.folderPath).failure("校正・メモパネル：開いている話に合わせられませんでした", {
        作品: work.title,
        内容: messageOf(error),
      });
      return;
    }
    if (ticket !== this.followTicket || this.disposed || this.pinned) return;
    if (openPanels.has(work.id)) return;
    if (!belongsTo(collected.files, filePath)) return;

    openPanels.delete(this.work.id);
    this.work = work;
    openPanels.set(work.id, this);
    // 頭の「校正・メモパネル: 」は残す（再起動のあと、題から作品を引き直すのに使う）
    this.panel.title = `${SCENE_MEMO_TAB_PREFIX}${work.title}`;
    // 前の作品の［戻す］と助言は、もうこの一覧の話ではない
    this.lastUndoable = null;
    for (const controller of this.adviceAborts.values()) controller.abort();
    this.adviceAborts.clear();
    this.advice.clear();
    // タグの選び口は作品ごとに中身が違う（文字で探す・この話だけは作品をまたいでも意味が同じ）
    this.tag = "";
    this.currentFile = filePath;
    this.activeKey = "";
    try {
      await this.applyCollected(collected);
    } catch (error) {
      workLog(work.folderPath).failure("校正・メモパネル：開いている話に合わせられませんでした", {
        作品: work.title,
        内容: messageOf(error),
      });
      return;
    }
    // 読む間に届いたカーソルの行（撃ち直さずに控えたもの）も、ここで当てる
    const line = request.line;
    if (line !== undefined) {
      const near = nearestMemo(this.memos, filePath, line);
      const key = near ? memoKey(near) : "";
      if (key !== this.activeKey) {
        this.activeKey = key;
        this.post();
      }
    }
  }

  /**
   * ［この話に固定］を入れる・外す（設計書6.40.4）。外したら、いま前の話へ追いつく
   * （固定していた間に作者が移った先）。
   */
  private setPinned(pinned: boolean): void {
    this.pinned = pinned && this.hasEpisode();
    this.post();
    if (!this.pinned && lastSeenEpisode) {
      void followSceneMemoEpisode(lastSeenEpisode.filePath, lastSeenEpisode.line, followWorkLookup);
    }
  }

  private async load(): Promise<void> {
    const work = this.work;
    try {
      const collected = await collectMemos(work, this.deps);
      // 読む間に作品を替えていたら、古い作品の一覧で上書きしない
      if (this.work !== work) return;
      await this.applyCollected(collected);
    } catch (error) {
      const detail = messageOf(error);
      workLog(work.folderPath).failure("校正・メモパネル", { 作品: work.title, 内容: detail });
      void vscode.window.showErrorMessage(
        `校正・メモパネルを読み込めませんでした。${detail}`
      );
    }
  }

  /** 読んだ一覧をパネルへ移して描く（読み直し・作品の切り替えで同じ道を通す） */
  private async applyCollected(collected: CollectedMemos): Promise<void> {
    this.memos = collected.memos;
    this.memoMarkers = collected.memoMarkers;
    this.findings = collected.findings;
    this.proposals = collected.proposals;
    this.files = collected.files;
    this.order = collected.order;
    this.notices = collected.notices;
    await this.loadLabels(collected.collectedTexts);
    // 開く口が無ければ数えない（知らせを出さないので、読むだけ無駄になる）
    if (this.deps.openMergeCandidates) {
      this.mergeCandidateCount = await countMergeCandidates(this.work);
    }
    // **提案パネルの［戻す］で戻されたら、帯を下げる**（指摘がまた並んでいる）。
    // 残すと、もう戻っているものに［戻す］が出たままになる。
    // ［済み］の帯は、ここでは下げない——開いている話の［済み］は未保存で、
    // ディスクから読み直した一覧にはそのメモがまだ居るので、同じ見方を
    // すると出した瞬間に消える
    const step = this.lastUndoable;
    if (
      step?.kind === "fix" &&
      this.findings.some((finding) => finding.id === step.finding.id)
    ) {
      this.lastUndoable = null;
    }
    // 一覧から消えた指摘（直した・見送った）の助言は捨てる
    for (const id of [...this.advice.keys()]) {
      if (!this.findings.some((finding) => finding.id === id)) {
        this.adviceAborts.get(id)?.abort();
        this.adviceAborts.delete(id);
        this.advice.delete(id);
      }
    }
    // 消えた付箋を光らせたままにしない
    if (!this.memos.some((memo) => memoKey(memo) === this.activeKey)) {
      this.activeKey = "";
    }
    this.post();
  }

  /**
   * 話の呼び名。**作品の形式に従う**（SNS記事は「投稿3」になる）。
   *
   * **合本の中のメモは、行からその話の見出しを引く**（設計書6.40.4）。
   * ファイル単位の見出しを使い回すと、全メモに範囲表記（「第1〜219話」）が
   * 付いて、どの話のメモか分からない。題は付けない——合本のファイルが持つ
   * 題は**その話の題ではない**ので、「第2話　全話まとめ」と並んでしまう。
   *
   * @param collectedTexts 合本ファイルの中身（`collectMemos` が読んだもの）。
   *   ここで作り終えたら手放す——70万字を抱え続けない
   */
  private async loadLabels(collectedTexts: Map<string, string>): Promise<void> {
    const format = await readWorkFormat(this.work);
    this.chapterLabels = new Map();
    this.memoLabels = new Map();
    for (const file of this.files) {
      const key = paths.pathKeyForComparison(file.filePath);
      const label = formatChapterLabel(file, format) || file.fileName;
      this.chapterLabels.set(key, {
        label,
        title: episodeTitle(file, label) ?? "",
      });

      const text = collectedTexts.get(key);
      if (text === undefined) continue;
      // 索引は1ファイルにつき1度だけ作る（メモの数だけ解析し直さない）
      const index = collectedLabelIndex(text, label, format);
      for (const memo of this.memos) {
        if (paths.pathKeyForComparison(memo.filePath) !== key) continue;
        this.memoLabels.set(memoKey(memo), {
          label: index.labelAt(memo.line),
          title: "",
        });
      }
    }
  }

  /** いま処理している行（指摘・提案・付箋ごと） */
  private readonly busyRows = new Set<unknown>();

  /**
   * 行への操作。**同じ行の2度めだけ**を止める。別の行の操作は止めない——パネル全体の「作業中」に
   * すると、描き直しの間に押した次の行が黙って捨てられる。失敗・例外でも印は外れる
   */
  private async onRow(key: unknown, task: () => Promise<void>): Promise<void> {
    if (this.busyRows.has(key)) return;
    this.busyRows.add(key);
    try {
      await task();
    } finally {
      this.busyRows.delete(key);
    }
  }

  private async handleMessage(message: PanelMessage): Promise<void> {
    try {
      switch (message.type) {
        case "ready":
          this.post();
          return;
        case "next":
        case "prev":
          await this.jump(message.type);
          return;
        case "reveal": {
          // **押した行を先に光らせる**（「次へ」の jump と同じ理由。2026-10-03）。
          // カーソルの知らせが返るまでの間、前の行が光ったままだと
          // どの行へ飛んだのかが本文の光りと結びつかない
          const pressed = this.memos.find(
            (memo) =>
              memo.line === message.line &&
              paths.pathKeyForComparison(memo.filePath) ===
                paths.pathKeyForComparison(message.filePath)
          );
          if (pressed) {
            this.activeKey = memoKey(pressed);
            this.currentFile = message.filePath;
            this.post();
          }
          await this.reveal(message.filePath, message.line);
          return;
        }
        case "done":
          // 読み直しまで押さえる。同じ付箋が続く行では、消したあとの同じ行に次の付箋が来ている
          await this.onRow(JSON.stringify(["done", message.filePath, message.line, message.raw]), () =>
            this.markDone(message.filePath, message.line, message.raw)
          );
          return;
        case "fix":
          await this.fix(message.findingId);
          return;
        case "consult":
          await this.consult(message.findingId);
          return;
        case "stopAdvice":
          this.adviceAborts.get(message.findingId)?.abort();
          return;
        case "closeAdvice":
          this.adviceAborts.get(message.findingId)?.abort();
          this.adviceAborts.delete(message.findingId);
          this.advice.delete(message.findingId);
          this.post();
          return;
        case "consultInChat":
          await this.consultInChat(message.findingId);
          return;
        case "openProposals":
          await this.deps.openProposals?.(this.work);
          return;
        case "openMergeCandidates":
          await this.deps.openMergeCandidates?.(this.work);
          return;
        case "undoFix":
          // 名前は［直す］の帯のころのまま（画面の部品を同じにしたため）。
          // 戻すのは、帯に出ている直近の1手である
          await this.undoLast();
          return;
        case "dismissFinding":
          await this.onRow(`finding:${message.findingId}`, () =>
            this.dismissFinding(message.findingId)
          );
          return;
        case "markIntentional":
          await this.onRow(`finding:${message.findingId}`, () =>
            this.markIntentional(message.findingId)
          );
          return;
        case "openSettings":
          // 作品一覧の右クリックと同じ形（作品を名指し）で設定資料集を開く
          await vscode.commands.executeCommand("novelai.openSettingsPanel", {
            type: "work",
            work: this.work,
          });
          return;
        case "addReading":
          await this.onRow(`finding:${message.findingId}`, () => this.addReading(message.findingId));
          return;
        case "decideProposal":
          await this.decideProposal(message.proposalId, message.decision);
          return;
        case "filter":
          this.onlyCurrent = message.onlyCurrent;
          this.tag = message.tag;
          this.query = message.query;
          this.post();
          return;
        case "pin":
          this.setPinned(message.pinned);
          return;
        case "export":
          await this.exportMarkdown();
          return;
      }
    } catch (error) {
      const detail = messageOf(error);
      workLog(this.work.folderPath).failure("校正・メモパネル", { 作品: this.work.title, 内容: detail });
      void vscode.window.showErrorMessage(
        `校正・メモパネルでエラーが起きました。${detail}`
      );
    }
  }

  /**
   * 「次へ」「戻る」（設計書6.96.5）。
   *
   * **付箋だけでなく、AIの指摘にも止まる。** 直したい順は本文の順であって、
   * 誰が書いたかの順ではない。
   *
   * **絞り込みは効かせる。** 「この話だけ」にしているのに話をまたいで
   * 飛ぶと、一覧に無い行へ連れて行かれる。
   */
  private async jump(direction: "next" | "prev"): Promise<void> {
    const rows = mergeNoteRows(
      this.matchedMemos(),
      this.matchedFindings(),
      this.order,
      this.matchedProposals()
    );
    const current = currentPosition(this.files);
    const target =
      direction === "next"
        ? nextNoteRow(rows, current, this.order)
        : prevNoteRow(rows, current, this.order);
    if (!target) return;
    // **光る行は先に付け替える。** 本文が動いてカーソルの知らせが返るまで
    // 少し間があり、その間だけ前の行が光っていると押した手応えが無い
    // （光らせるのは付箋だけ——指摘は開くたびに位置が決まり直すので、
    // `nearestMemo` の付け直しと噛み合わない）
    this.activeKey = target.kind === "memo" ? memoKey(target.memo) : "";
    this.currentFile = target.filePath;
    this.post();
    await this.reveal(target.filePath, target.line);
  }

  private async reveal(filePath: string, line: number): Promise<void> {
    await revealTextLocation(
      filePath,
      line,
      this.deps.revealInManuscript,
      SCENE_MEMO_KIND,
      this.work
    );
  }

  /**
   * 「済みにする」——メモの行を本文から消す（設計書6.40.4）。
   *
   * **1件ずつ確認しない。** メモは作者の付箋で、消えても原稿は無傷である
   * （取り消しは上の帯の［戻す］。作者の裁定 2026-10-04）。ただし
   * **消す前に、その行が読み込んだときのものかは必ず確かめる。**
   *
   * 消せたら帯を出す。**原稿エディタの中の Ctrl+Z では戻らない**——あれは
   * 画面の取り消しで、拡張機能の側から書き換えた［済み］の記録を持たない。
   */
  private async markDone(
    filePath: string,
    line: number,
    raw: string
  ): Promise<void> {
    // 帯の見出しは**消す前に**引いておく。読み直したあとは、合本の
    // メモ1件ずつの見出し（`memoLabels`）からこのメモが消えて引けない
    const label = this.doneLabelOf(filePath, line);
    // 待つ間にパネルが別の作品へ替わったら、前の作品の［戻す］の帯を出さない（6.40.4）
    const work = this.work;

    // 1. 原稿エディタで開いていれば、その文書を書き換える
    const inEditor = await removeMemoLineInOpenManuscript(filePath, line, raw);
    // 開いている原稿の印の覚えはその原稿を開いたときのもの。ディスクを書く道はパネルの印で照らす
    if (inEditor.kind === "removed") {
      if (this.work === work) this.lastUndoable = {
        kind: "done",
        filePath,
        removed: inEditor.removed,
        label,
      };
      await this.load();
      return;
    }
    if (inEditor.kind === "changed") {
      void vscode.window.showWarningMessage(
        "本文が変わっているため、このメモを消しませんでした。" +
          "一覧を作り直します。"
      );
      await this.load();
      return;
    }

    // 2. 開いていなければ、ディスクを書き換える。
    //    **ハッシュ照合つきの経路だけを通る**（規則1）
    await runBodyEdit(filePath, () => this.removeMemoFromFile(work, filePath, line, raw, label));
    await this.load();
  }

  /** 付箋の行をファイルから消す（`markDone` の続き。読むところから `runBodyEdit` の中で走る） */
  private async removeMemoFromFile(
    work: WorkEntry,
    filePath: string,
    line: number,
    raw: string,
    label: string
  ): Promise<void> {
    const content = await readTextFile(filePath);
    const next = removeMemoLine(content.text, line, raw, this.memoMarkers);
    const removed = memoLineRemoval(content.text, line, raw, this.memoMarkers);
    if (next === null || removed === null) {
      void vscode.window.showWarningMessage(
        "本文が変わっているため、このメモを消しませんでした。" +
          "一覧を作り直します。"
      );
      return;
    }

    const result = await writeTextFilePreservingFormat(
      filePath,
      next,
      content,
      content.hash
    );
    if (result.ok) {
      if (this.work === work) this.lastUndoable = { kind: "done", filePath, removed, label };
    } else {
      // 作品のログファイルへ残す（49 の指摘、2026-09-08）
      useLogFile(this.work.folderPath);
      logLine(
        `校正・メモパネル：${filePath} の ${line}行目のメモを消せませんでした（${result.reason}）。`
      );
      void vscode.window.showWarningMessage(
        describeWriteFailure(result.reason)
      );
    }
  }

  /**
   * ［直す］——修正案のある指摘を、1手で本文へ当てる（設計書6.96.5。
   * 作者の裁定 2026-10-03「［直す］1手で本文が直る」）。
   *
   * **当てるのは提案パネルの［適用］と同じ関数**（`deps.applyFinding`）。
   * ここに写しの適用処理を書かない。位置は**保存してある `hintLine` ではなく、
   * いまの行**を渡す（6.96.3）。
   *
   * 当てたら置き場に「採った」が足され、一覧から消える（読み直しは向こうが
   * 知らせてくるが、ここでも読み直す——知らせは開いているパネルにしか届かない）。
   */
  private async fix(findingId: string): Promise<void> {
    const finding = this.findings.find((item) => item.id === findingId);
    if (!finding) return;
    const applyFinding = this.deps.applyFinding;
    // 当てる口が無い・当てられない種類は、本文のその行へ飛ぶだけにする
    // （［本文へ］と同じ。直し方は作者が決める）
    if (!applyFinding || !findingAppliesDirectly(finding)) {
      await this.reveal(finding.filePath, finding.line);
      return;
    }

    const work = this.work;
    let outcome: FindingFixOutcome | undefined;
    // 押さえるのは当て終わるまで。読み直しの間の2度めは、当てる側が「もう決めた」と見て何もしない
    await this.onRow(`finding:${findingId}`, async () => {
      outcome = await applyFinding(work, finding);
    });
    if (!outcome) return;
    if (outcome.ok) {
      // 待つ間にパネルが別の作品へ替わったら、前の作品の［戻す］の帯を出さない（6.40.4）
      if (this.work === work) this.lastUndoable = { kind: "fix", finding };
      if (outcome.detail) void vscode.window.showInformationMessage(outcome.detail);
    } else if (outcome.reason) {
      void vscode.window.showWarningMessage(
        `この指摘を本文に適用できませんでした。${outcome.reason}`
      );
    }
    await this.load();
  }

  /**
   * 上の帯の［戻す］。帯に出ている直近の1手（［直す］か［済み］）を戻す。
   */
  private async undoLast(): Promise<void> {
    const step = this.lastUndoable;
    if (!step) return;
    // 戻している途中の2度めを止める。そのあいだに別の行を［直す］して帯が替わっていれば、別の1手である
    await this.onRow(step, () =>
      step.kind === "done"
        ? runBodyEdit(step.filePath, () => this.undoDone(step))
        : this.undoFix(step)
    );
  }

  /**
   * ［直す］で当てた1件を戻す（設計書6.96.5）。
   *
   * **戻すのは提案パネルの［戻す］と同じ関数**（`deps.undoFindingFix`）。
   * 戻すと置き場に「戻した」が足され、その指摘がまた一覧に並ぶ。
   */
  private async undoFix(step: Extract<UndoableStep, { kind: "fix" }>): Promise<void> {
    const undo = this.deps.undoFindingFix;
    if (!undo) return;
    const outcome = await undo(this.work, step.finding);
    if (outcome.ok) {
      // 待つ間に別の行を［直す］していたら、その帯は残す
      if (this.lastUndoable === step) this.lastUndoable = null;
    } else if (outcome.reason) {
      void vscode.window.showWarningMessage(
        `直したところを戻せませんでした。${outcome.reason}`
      );
    }
    await this.load();
  }

  /**
   * ［済み］で消したメモの行を、元の位置へ戻す（設計書6.40.4。作者の裁定
   * 2026-10-04「［済み］の直後に戻す帯を出す。［直す］と同じ形にする」）。
   *
   * **書き戻しは［済み］と同じ2つの経路**——原稿エディタで開いていれば
   * その文書へ `WorkspaceEdit`、開いていなければ
   * `writeTextFilePreservingFormat`（ハッシュ照合つき）。
   *
   * **元の位置が分からなければ、理由を出して何もしない**（実装ルール1）。
   * 位置は上下の隣の行で確かめる（`core/sceneMemo.ts` の
   * `memoLineRestorePoint`。2つの経路で同じ判定を使う）。
   */
  private async undoDone(step: DoneStep): Promise<void> {
    // 1. 原稿エディタで開いていれば、その文書へ差し込む
    const inEditor = await restoreMemoLineInOpenManuscript(
      step.filePath,
      step.removed
    );
    if (inEditor.kind === "restored") {
      if (this.lastUndoable === step) this.lastUndoable = null;
      await this.load();
      return;
    }
    if (inEditor.kind === "changed") {
      // 位置が分からないものは、何度押しても戻らない。帯は下げる
      if (this.lastUndoable === step) this.lastUndoable = null;
      void vscode.window.showWarningMessage(
        describeRestoreRefusal(step.removed.raw)
      );
      await this.load();
      return;
    }

    // 2. 開いていなければ、ディスクを書き直す。**ハッシュ照合つきの経路だけ**
    const content = await readTextFile(step.filePath);
    const next = restoreMemoLine(content.text, step.removed);
    if (next === null) {
      if (this.lastUndoable === step) this.lastUndoable = null;
      void vscode.window.showWarningMessage(
        describeRestoreRefusal(step.removed.raw)
      );
      await this.load();
      return;
    }
    const result = await writeTextFilePreservingFormat(
      step.filePath,
      next,
      content,
      content.hash
    );
    if (result.ok) {
      if (this.lastUndoable === step) this.lastUndoable = null;
    } else {
      // 帯は残す——未保存の変更などは、作者が片づければもう一度押せる
      useLogFile(this.work.folderPath);
      logLine(
        `校正・メモパネル：${step.filePath} の ${step.removed.line}行目のメモを戻せませんでした（${result.reason}）。`
      );
      void vscode.window.showWarningMessage(
        describeWriteFailure(result.reason, "戻す")
      );
    }
    await this.load();
  }

  /**
   * ［済み］の帯に出す場所（「第3話　2行目」の「第3話」）。
   * 押された行の付箋から引く（合本ではメモ1件ずつの見出し）。
   */
  private doneLabelOf(filePath: string, line: number): string {
    const memo = this.memos.find(
      (item) =>
        item.line === line &&
        paths.pathKeyForComparison(item.filePath) ===
          paths.pathKeyForComparison(filePath)
    );
    return memo ? this.labelOf(memo).label : this.labelAt(filePath).label;
  }

  /**
   * ［AIに相談］——修正案の無い推敲の指摘について、短い助言を行のすぐ下に出す
   * （P-47。作者の報告 2026-10-04「くどすぎます」「表示される位置が離れすぎて
   * います」。設計書6.96.5）。
   *
   * **本文にも置き場にも書かない。** 助言を読んで直すかどうかを決めるのは
   * 作者である。位置は**いまの行**を渡す（6.96.3）。
   * 同じ指摘で考えている途中なら、もう一度押しても重ねて呼ばない。
   */
  private async consult(findingId: string): Promise<void> {
    const finding = this.findings.find((item) => item.id === findingId);
    const advise = this.deps.adviseFinding;
    if (!finding || !advise) return;
    if (this.adviceAborts.has(findingId)) return;

    const controller = new AbortController();
    this.adviceAborts.set(findingId, controller);
    this.advice.set(findingId, { status: "thinking" });
    this.post();
    try {
      const outcome = await advise(this.work, finding, controller.signal);
      // 待つ間に閉じられた（止め口が外れた）なら、何もしない
      if (this.adviceAborts.get(findingId) !== controller) return;
      if (outcome.kind === "answered") {
        this.advice.set(findingId, {
          status: "answered",
          point: outcome.advice.point,
          examples: outcome.advice.examples,
          noNeed: outcome.advice.noNeed,
          cached: outcome.cached,
        });
      } else if (outcome.kind === "failed") {
        this.advice.set(findingId, { status: "failed", reason: outcome.reason });
      } else {
        // 断った・止めた——伝わっているので、行の下には何も残さない
        this.advice.delete(findingId);
      }
    } catch (error) {
      if (this.adviceAborts.get(findingId) !== controller) return;
      workLog(this.work.folderPath).failure("校正・メモパネル：AIに相談", {
        作品: this.work.title,
        詳細: messageOf(error),
      });
      this.advice.set(findingId, {
        status: "failed",
        reason: "AIに相談できませんでした。ログに理由が残っています。",
      });
    } finally {
      if (this.adviceAborts.get(findingId) === controller) {
        this.adviceAborts.delete(findingId);
      }
    }
    this.post();
  }

  /**
   * 助言の下の「相談パネルで続ける」。押したときだけ、今までの相談パネルへ渡す。
   */
  private async consultInChat(findingId: string): Promise<void> {
    const finding = this.findings.find((item) => item.id === findingId);
    if (!finding || !this.deps.consultFinding) return;
    await this.deps.consultFinding(this.work, finding);
  }

  /**
   * 「見送る」——退けたことを追記で残す（設計書6.96.4）。
   *
   * **指摘の行は書き換えない。** 追記だけの作りなので、同期の衝突で
   * どちらかの記録が消えることがない。片方の機械で退けたものは、
   * もう片方でも退く。
   */
  private async dismissFinding(findingId: string): Promise<void> {
    const finding = this.findings.find((item) => item.id === findingId);
    if (!finding) return;
    await new FindingStore(this.work).decide([
      {
        findingId,
        time: new Date().toISOString(),
        status: "dismissed",
        // 覚え書きを訊かない。1件ずつ理由を求めると、見送りが面倒になって
        // 指摘が溜まる（溜まった指摘は結局読まれない）
        note: "",
      },
    ]);
    // **向こうの一覧からも下げる**（6.96.5）。置き場への追記は済んでいるので、
    // ここは知らせるだけである
    this.deps.noteFindingDismissed?.(this.work, findingId);
    if (finding.suggestion && findingRestoreOf(finding)?.panelCategory === "誤字脱字") {
      await noteTypoDecision({
        work: this.work,
        id: findingId,
        decision: "dismissed",
        producer: finding.producer,
        finding: { ...finding, target: finding.target ?? "", suggestion: finding.suggestion },
        source: { filePath: finding.filePath },
      });
    }
    await this.load();
  }

  /**
   * 事実の照合の行の［これは意図的］（設計書6.88.8）。登録できなければ理由を出し、行は残す
   */
  private async markIntentional(findingId: string): Promise<void> {
    const finding = this.findings.find((item) => item.id === findingId);
    const mark = this.deps.markFindingIntentional;
    if (!finding?.fact || !mark) return;
    const outcome = await mark(this.work, finding);
    if (outcome.ok) {
      void vscode.window.showInformationMessage(
        outcome.detail ?? "意図的な食い違いとして登録しました。"
      );
    } else {
      void vscode.window.showWarningMessage(outcome.reason ?? "登録できませんでした。");
    }
    await this.load();
  }

  /**
   * 読み間違いの見込みの行の［読みの辞書へ足す］（設計書6.42.5）。足す中身は
   * `deps.addMisreadToDictionary`（読みの辞書の道）。足せなければ理由を出し、行は残す
   */
  private async addReading(findingId: string): Promise<void> {
    const finding = this.findings.find((item) => item.id === findingId);
    const add = this.deps.addMisreadToDictionary;
    if (!finding || !add) return;
    const outcome = await add(this.work, finding);
    if (outcome.ok) {
      void vscode.window.showInformationMessage(outcome.detail);
      // 向こう（提案パネル）にも同じ行が並んでいれば下げる（見送りと同じ知らせの口）
      this.deps.noteFindingDismissed?.(this.work, findingId);
    } else {
      void vscode.window.showWarningMessage(`読みの辞書へ足せませんでした。${outcome.reason}`);
    }
    await this.load();
  }

  /**
   * 編集者の提案を決める（作者の指示 2026-11-08。設計書6.96.5）。
   *
   * **決める処理はここに書かない**（`deps.decideEditorProposal`。提案パネルの
   * ［適用］と同じ `acceptProposal` の道）。決められなかったら理由を出し、
   * 行は残す（読み直せば台帳の未決のまま並ぶ）。
   */
  private async decideProposal(
    proposalId: string,
    decision: "accept" | "reject"
  ): Promise<void> {
    const proposal = this.proposals.find((item) => item.id === proposalId);
    const decide = this.deps.decideEditorProposal;
    if (!proposal || !decide) return;
    const outcome = await decide(this.work, proposal, decision);
    if (outcome.ok) {
      if (outcome.detail) void vscode.window.showInformationMessage(outcome.detail);
    } else if (outcome.reason) {
      void vscode.window.showWarningMessage(
        `この提案を決められませんでした。${outcome.reason}`
      );
    }
    await this.load();
  }

  /**
   * 書き出す1枚。**いま絞り込んで出ているものだけ**を、話ごとに並べる。
   *
   * **Markdownの組み立ては `core/sceneMemoMarkdown.ts` が持つ。**
   * ここへ記法を書くと、この feature のすべての文言が
   * 「記号を含んでよいもの」になってしまう。
   */
  private async exportMarkdown(): Promise<void> {
    await openGeneratedMarkdown(
      SCENE_MEMO_KIND,
      sceneMemoToMarkdown({
        workTitle: this.work.title,
        memos: this.visibleMemos(),
        totalCount: this.memos.length,
        placeOf: (memo) => this.labelOf(memo),
      }),
      { preview: false },
      // 前の名前（シーンメモ）の写しも片づける（2026-10-03 に名前を変えた）
      { work: this.work, formerKinds: SCENE_MEMO_FORMER_TITLES }
    );
  }

  /**
   * そのメモを置く場所の呼び名。
   *
   * **メモ1件ずつを鍵にする。** 合本では同じファイルの中でも話が変わるので、
   * ファイル単位では引けない。
   */
  private labelOf(memo: SceneMemo): { label: string; title: string } {
    return (
      this.memoLabels.get(memoKey(memo)) ??
      this.chapterLabels.get(paths.pathKeyForComparison(memo.filePath)) ?? {
        label: paths.basename(memo.filePath),
        title: "",
      }
    );
  }

  /** いま開いている話（比べるための表記） */
  private get currentKey(): string | null {
    return this.currentFile
      ? paths.pathKeyForComparison(this.currentFile)
      : null;
  }

  /** 絞り込みに当てはまる付箋（並べ替えはしない） */
  private matchedMemos(): SceneMemo[] {
    const currentKey = this.currentKey;
    const query = this.query.trim();
    return this.memos.filter((memo) => {
      const key = paths.pathKeyForComparison(memo.filePath);
      if (this.onlyCurrent && currentKey && key !== currentKey) return false;
      if (this.tag && memo.tag !== this.tag) return false;
      if (query && !`${memo.tag} ${memo.text}`.includes(query)) return false;
      return true;
    });
  }

  /**
   * 絞り込みに当てはまるAIの指摘。
   *
   * **タグの絞り込みは、指摘にも同じ言葉で効かせる**（種類の呼び名を
   * タグの代わりに見る）。片方にしか効かないと、絞り込んだ瞬間に
   * 指摘だけが消えて、消えた理由が画面から読み取れない。
   */
  private matchedFindings(): PlacedFinding[] {
    const currentKey = this.currentKey;
    const query = this.query.trim();
    return this.findings.filter((finding) => {
      const key = paths.pathKeyForComparison(finding.filePath);
      if (this.onlyCurrent && currentKey && key !== currentKey) return false;
      const label = findingLabelOf(finding);
      if (this.tag && label !== this.tag) return false;
      if (
        query &&
        !`${label} ${findingHeadline(finding)} ${finding.message} ${finding.original}`.includes(
          query
        )
      ) {
        return false;
      }
      return true;
    });
  }

  /**
   * 絞り込みに当てはまる編集者の提案。**タグの絞り込みは「編集者の提案」の
   * 言葉で効かせる**（指摘の種類の呼び名と同じ扱い）。
   */
  private matchedProposals(): PlacedProposal[] {
    const currentKey = this.currentKey;
    const query = this.query.trim();
    return this.proposals.filter((proposal) => {
      const key = paths.pathKeyForComparison(proposal.filePath);
      if (this.onlyCurrent && currentKey && key !== currentKey) return false;
      if (this.tag && this.tag !== EDITOR_PROPOSAL_TAG) return false;
      if (
        query &&
        !`${EDITOR_PROPOSAL_TAG} ${proposalHeadline(proposal)} ${proposal.reason} ${proposal.original}`.includes(
          query
        )
      ) {
        return false;
      }
      return true;
    });
  }

  /** 書き出す1枚の材料。**並びは「この話 → その他」**（付箋だけ） */
  private visibleMemos(): SceneMemo[] {
    return currentFirst(
      sortMemos(this.matchedMemos(), this.order),
      this.currentKey
    );
  }

  /**
   * 画面へ出す一覧。**付箋とAIの指摘を、話数 → 行の順に混ぜたもの**
   * （設計書6.96.5）。
   *
   * 並べ方そのものは `core/sceneMemoRows.ts` が決める。ここでするのは
   * 「いま開いている話を先頭へ」の入れ替えだけである。
   */
  private visibleRows(): NoteRow[] {
    /*
      **入れ替えと印の付け直しは、`core` が順番ごと持っている**
      （`arrangeRows`。0.74.11）。ここで2つを呼び分けていたころは、
      順番を取り違えても画面を動かすまで気づけなかった。
    */
    return arrangeRows(
      mergeNoteRows(
        this.matchedMemos(),
        this.matchedFindings(),
        this.order,
        this.matchedProposals()
      ),
      this.currentKey
    );
  }

  private post(): void {
    const rows = this.visibleRows();
    const currentKey = this.currentKey;
    const currentCount = currentKey
      ? this.memos.filter(
          (memo) => paths.pathKeyForComparison(memo.filePath) === currentKey
        ).length
      : 0;

    const byTag = countMemosByTag(this.memos);
    const breakdown = byTag
      .map((entry) => `${entry.tag} ${entry.count}`)
      .join("／");
    const total = this.memos.length + this.findings.length + this.proposals.length;

    void this.panel.webview.postMessage({
      type: "memos",
      data: {
        title: `校正・メモパネル：${this.work.title}`,
        countsLabel:
          (currentKey ? `この話 ${currentCount}件／` : "") +
          `作品 ${this.memos.length}件` +
          (breakdown ? `　（${breakdown}）` : "") +
          // **指摘は付箋と別に数える。** 作者が書いた件数と機械が挙げた
          // 件数が1つの数字に溶けると、どちらが増えたのか分からない
          (this.findings.length > 0
            ? `　AIの指摘 ${this.findings.length}件`
            : "") +
          // 編集者の提案も別に数える（作者が決める相手が人なので、機械の指摘と溶かさない）
          (this.proposals.length > 0
            ? `　${EDITOR_PROPOSAL_TAG} ${this.proposals.length}件`
            : ""),
        rows: rows.map((row) => this.toRow(row, currentKey)),
        hasCurrent: currentKey !== null,
        // いま出している作品と話（作者の頼み 2026-12-06。開いている話に連動する。6.40.4）
        showing: this.showingLabel(),
        pinned: this.pinned,
        canPin: this.hasEpisode(),
        // 書き出すのは付箋だけなので、指摘しか出ていないときは押せない
        hasMemosToExport: rows.some((row) => row.kind === "memo"),
        // 上の帯の［提案パネル］。開く口が渡されていなければ出さない
        canOpenProposals: this.deps.openProposals !== undefined,
        onlyCurrent: this.onlyCurrent,
        tag: this.tag,
        tags: this.tagChoices(byTag),
        // 選び口の項目ごとの色の印（作者の要望 2026-10-04「表示ジャンルすべてです」）
        tagTones: tagTonesOf(
          byTag.map((entry) => entry.tag),
          [
            ...this.findings.map(findingLabelOf),
            ...(this.proposals.length > 0 ? [EDITOR_PROPOSAL_TAG] : []),
          ]
        ),
        query: this.query,
        activeKey: this.activeKey,
        totalCount: this.memos.length,
        notice: this.notices.join(" "),
        // 人物の重複の候補の知らせ（設計書6.40.4）。一覧はここに置かず、設定資料パネルへ連れて行く
        mergeNotice: this.mergeNotice(),
        // 戻せる直近の1手（［直す］か［済み］）。戻す口が無ければ帯も出さない
        fixed: this.undoBanner(),
        emptyMessage:
          total === 0
            ? `この作品にメモはありません。${memoHint(this.memoMarkers)}（読者向けの出力とAIには渡りません）。`
            : "絞り込みに当てはまるものがありません。",
        // 付箋の色（明暗を選ぶ）と、指摘の種類の色（テーマの色そのもの）
        colors: { ...colorsFor(), ...findingToneVars() },
        // 画面が控える引き取りの手がかり（ウィンドウの再読み込みで serializer へ戻る）
        restore: {
          workId: this.work.id,
          currentFile: this.currentFile,
          pinned: this.pinned,
        } satisfies SceneMemoRestoreState,
      },
    });
  }

  /**
   * 出している話が、この作品の話か。作品一覧から開いたときの話は、最後の原稿の
   * カーソル（別の作品のことがある）なので、話の一覧に無ければ「まだ無い」とする
   */
  private hasEpisode(): boolean {
    return this.currentFile !== null && this.covers(this.currentFile);
  }

  /**
   * 見出しの下に出す「いま出している作品と話」（設計書6.40.4）。話の呼び名は一覧の
   * 行と同じ引き方（作品の形式に従う）。話がまだ決まっていなければ作品名だけ
   */
  private showingLabel(): string {
    if (!this.hasEpisode()) return this.work.title;
    if (!this.currentFile) return this.work.title;
    const { label, title } = this.labelAt(this.currentFile);
    return [this.work.title, label, title].filter((part) => part !== "").join("　");
  }

  /** 人物の重複の候補の知らせの文。0組か、開く口が無ければ null（出さない） */
  private mergeNotice(): string | null {
    if (!this.deps.openMergeCandidates || this.mergeCandidateCount === 0) return null;
    return `人物の重複の候補が ${this.mergeCandidateCount}組あります`;
  }

  /**
   * 上の帯（設計書6.40.4・6.96.5）。**［直す］と［済み］で同じ部品を使う**
   * （作者の裁定 2026-10-04）。文言とボタンの説明だけが違う。
   */
  private undoBanner(): { text: string; undoTitle: string } | null {
    const step = this.lastUndoable;
    if (!step) return null;
    if (step.kind === "done") {
      return {
        text: `メモを済みにしました（${step.label}　${step.removed.line}行目）`,
        undoTitle: "済みにしたメモの行を、元の位置へ戻します",
      };
    }
    if (!this.deps.undoFindingFix) return null;
    // 読み間違いの見込みの主文は「エンジンがどう読むか」の文なので、振ったルビを書く（設計書6.42.5）
    const what = isMisreadFinding(step.finding)
      ? `「${step.finding.target}」にルビ「${step.finding.suggestion}」を振りました`
      : `${findingHeadline(step.finding)}に直しました`;
    return {
      text: `${what}（${
        this.labelAt(step.finding.filePath).label
      }　${step.finding.line}行目）`,
      undoTitle: "直す前の本文へ戻します（指摘はまた一覧に並びます）",
    };
  }

  /**
   * 絞り込みの選択肢。**付箋のタグと、AIの指摘の種類を同じ一覧に並べる。**
   *
   * 並べ替えは種類で分けないが（6.96.5）、**探すときは種類で絞れたほうが
   * よい**——「矛盾だけ見たい」は直す順序ではなく探し方の話である。
   * いま在るものだけを出す（無い種類を選べても空になるだけ）。
   */
  private tagChoices(
    byTag: ReadonlyArray<{ tag: string; count: number }>
  ): string[] {
    const choices = byTag.map((entry) => entry.tag);
    for (const finding of this.findings) {
      const label = findingLabelOf(finding);
      if (!choices.includes(label)) choices.push(label);
    }
    if (this.proposals.length > 0 && !choices.includes(EDITOR_PROPOSAL_TAG)) {
      choices.push(EDITOR_PROPOSAL_TAG);
    }
    return choices;
  }

  private toRow(row: NoteRow, currentKey: string | null): Record<string, unknown> {
    const isCurrent =
      currentKey !== null &&
      paths.pathKeyForComparison(row.filePath) === currentKey;
    // どの話を書いているか分からないうちは、「その他」と書かない
    // （何に対する「その他」なのかが伝わらない）
    const section =
      currentKey === null
        ? "この作品のメモ"
        : isCurrent
          ? "いま開いている話"
          : "その他の話";

    if (row.kind === "memo") {
      const memo = row.memo;
      const where = this.labelOf(memo);
      return {
        kind: "memo",
        key: memoKey(memo),
        filePath: memo.filePath,
        line: memo.line,
        sameLine: row.sameLine,
        tag: memo.tag,
        tagClass: memoTagClass(memo.tag),
        text: memo.text,
        note: "",
        raw: memo.raw,
        // 閉じていない囲みの知らせの行（設計書6.40.8）。［済み］を出さず［本文へ］だけ
        unclosed: memo.unclosed === true,
        chapterLabel: where.label,
        title: where.title,
        section,
      };
    }

    if (row.kind === "proposal") {
      const proposal = row.proposal;
      return {
        kind: "proposal",
        // 付箋（`行:道`）・指摘（`f:`）の鍵と重ならない形にする
        key: `p:${proposal.id}`,
        proposalId: proposal.id,
        filePath: proposal.filePath,
        line: proposal.line,
        sameLine: row.sameLine,
        tag: EDITOR_PROPOSAL_TAG,
        tagClass: findingToneClass(EDITOR_PROPOSAL_TAG),
        text: proposalHeadline(proposal),
        note: proposalNote(proposal),
        raw: "",
        chapterLabel: this.labelAt(proposal.filePath).label,
        title: this.labelAt(proposal.filePath).title,
        // 直しの提案は［採る］、意見は［読んだ］（提案パネルの［適用］［読んだ］と同じ）。
        // 決める口が無ければ押し口を出さない（押しても何も起きない口を作らない）
        proposalAction: this.deps.decideEditorProposal
          ? proposal.opinionOnly
            ? "read"
            : "accept"
          : null,
        section,
      };
    }

    const finding = row.finding;
    return {
      kind: "finding",
      // 付箋の鍵（`行:道`）と重ならない形にする。同じ一覧で引くため
      key: `f:${finding.id}`,
      findingId: finding.id,
      filePath: finding.filePath,
      line: finding.line,
      sameLine: row.sameLine,
      tag: findingLabelOf(finding),
      // 種類ごとの色（0.98.9 までは指摘は1色だった）
      tagClass: findingToneClass(findingLabelOf(finding)),
      text: findingHeadline(finding),
      note: findingNote(finding),
      raw: "",
      chapterLabel: this.labelAt(finding.filePath).label,
      title: this.labelAt(finding.filePath).title,
      // 修正案があれば［直す］（1手で当てる）、無ければ［本文へ］（6.96.5）。
      // 見送りはこの画面だけで完結するので、常に出る
      fixAction: this.fixActionOf(finding),
      // 読み間違いの見込み（設計書6.42.5）。［直す］を［ここにルビを振る］と呼び、［読みの辞書へ足す］を添える
      misread: isMisreadFinding(finding),
      canAddReading: isMisreadFinding(finding) && this.deps.addMisreadToDictionary !== undefined,
      // 事実の照合の食い違いの中身を持つ行だけ（設計書6.88.8。古い記録には無い）
      canMarkIntentional:
        finding.fact !== undefined && this.deps.markFindingIntentional !== undefined,
      // 出どころが設定資料の読みの行には、設定資料を直す口を添える
      fromSettings: isSettingsReadingFinding(finding),
      // 修正案の無い推敲の指摘には［AIに相談］も出す（作者の要望 2026-10-04）。
      // **口が無ければ出さない**（押しても何も起きない口を作らない）
      canConsult: this.canConsult(finding),
      // 行のすぐ下に出す助言（P-47）。無ければ出さない
      advice: this.advice.get(finding.id) ?? null,
      // 助言の下の「相談パネルで続ける」。口が無ければ出さない
      canConsultInChat: this.deps.consultFinding !== undefined,
      section,
    };
  }

  /**
   * 指摘の行に出す押し口（設計書6.96.5）。
   *
   * - `"apply"`：［直す］。修正案があり、当てる口が渡されているとき
   * - `"reveal"`：［本文へ］。修正案が無い（または当てる口が無い）とき。
   *   行の場所を押したときと同じ道（`revealTextLocation`）で原稿のその行へ飛ぶ。
   *   作者の裁定 2026-10-04——以前は［提案へ］（提案パネルへ渡す）だった
   */
  private fixActionOf(finding: PlacedFinding): "apply" | "reveal" {
    if (this.deps.applyFinding && findingAppliesDirectly(finding)) return "apply";
    return "reveal";
  }

  /**
   * ［AIに相談］を出すか。**修正案の無い推敲の指摘だけ**（作者の要望
   * 2026-10-04）。修正案のある指摘は［直す］で済み、矛盾・逸脱は直し方の
   * 前に「設定と本文のどちらが正しいか」を作者が決める種類なので出さない。
   */
  private canConsult(finding: PlacedFinding): boolean {
    return (
      this.deps.adviseFinding !== undefined &&
      finding.category === "proofread" &&
      this.fixActionOf(finding) !== "apply"
    );
  }

  /**
   * その場所の呼び名（AIの指摘用）。
   *
   * **付箋のように1件ずつの索引を持たない。** 指摘は開くたびに位置が
   * 決まり直すので、ファイル単位の見出しで引く。合本では範囲表記に
   * なるが、行番号は正しいので飛び先は変わらない。
   */
  private labelAt(filePath: string): { label: string; title: string } {
    return (
      this.chapterLabels.get(paths.pathKeyForComparison(filePath)) ?? {
        label: paths.basename(filePath),
        title: "",
      }
    );
  }
}

/**
 * 一覧の中で1件を指す鍵。**場所と行が決まれば1つに決まる。**
 *
 * **行番号を先に置く。** 場所を先にすると、道の中に区切りと同じ文字が
 * あったときに切れ目が読めなくなる。数字が先なら、最初の区切りで必ず割れる。
 */
function memoKey(memo: SceneMemo): string {
  return `${memo.line}:${paths.pathKeyForComparison(memo.filePath)}`;
}

/**
 * 書き込みに失敗した理由を、作者の言葉にする。
 *
 * @param action 「消す」（［済み］）か「戻す」（帯の［戻す］）。理由の言い方は同じ
 */
function describeWriteFailure(
  reason: string,
  action: "消す" | "戻す" = "消す"
): string {
  const didNot = action === "消す" ? "消しませんでした" : "戻しませんでした";
  const could = action === "消す" ? "消せませんでした" : "戻せませんでした";
  if (reason === "unsaved_changes") {
    return (
      `本文に保存していない変更があるため、メモを${didNot}。` +
      "保存してからもう一度お試しください。"
    );
  }
  if (reason === "modified_externally") {
    return (
      `本文が別のところで変わっているため、メモを${didNot}。` +
      "一覧を作り直してからもう一度お試しください。"
    );
  }
  if (reason === "conflict_markers") {
    return (
      `本文に、どちらの文を残すか決まっていない所があるため、メモを${didNot}。` +
      conflictFixHint(canRunProcesses())
    );
  }
  return `メモを${could}。ログに理由が残っています。`;
}

/**
 * 元の位置が確かめられず、済みにしたメモを戻さなかったときの案内。
 *
 * **メモの字を添える。** 戻せなかったメモは本文のどこにも残っていないので、
 * 作者が手で書き直せるように、ここで見せる。
 */
function describeRestoreRefusal(raw: string): string {
  return (
    "済みにしたあとで本文が変わり、元の位置が分からないため、メモを戻しませんでした。" +
    `戻すなら、手で書き直すか Git の復元をお使いください（消したメモ：${raw}）。`
  );
}

/**
 * いまのテーマに合う色を選ぶ（原稿エディタの `colorsFor` と同じ考え方）。
 *
 * **16進の値も選び方も `core/sceneMemo.ts` にしかない。** ここが決めるのは
 * 明るい配色と暗い配色のどちらか、だけである。
 */
function colorsFor(): Record<string, string> {
  return memoColorVars(isDarkTheme());
}

/** いま暗い配色か。**色の選び方は `core` にあり、ここは明暗を見るだけ** */
function isDarkTheme(): boolean {
  return (
    vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Dark ||
    vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.HighContrast
  );
}
