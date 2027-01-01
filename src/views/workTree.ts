import * as vscode from "vscode";
import { toUri, join as joinPath } from "../core/paths";
import {
  foldersToProbeForGit,
  groupWorksByLibrary,
  libraryLayoutToShow,
  type LibraryGroup,
} from "../core/workLibraries";
import { folderKeyForComparison } from "../core/pathText";
import { EpisodeFile, WorkEntry, WorkStats } from "../models/types";
import { emptyCounts, formatCount, toManuscriptPages } from "../core/charCount";
import {
  episodeListLabel,
  episodeTitle,
  formatChapterLabel,
  isCollectedFile,
} from "../core/episodeLabel";
import { describeChapterHint } from "../core/episodeChapterHint";
import {
  checkWorkEpisodeNumbers,
  describeWorkEpisodeNumbers,
  workEpisodeNumberMarks,
} from "../core/episodeNumberCheck";
import { workTypeContextValue } from "../core/workTypeVisibility";
import { workRowLabel } from "../core/workRowLabel";
import { describeLibraryHeading } from "../core/gitSyncStatusText";
import type { GitSyncStatus } from "../core/git";
import { readWorkFormat } from "../core/workFormatStore";
import type { WorkFormatKey } from "../core/workFormat";
import { resolveWorkKind, type WorkKindKey } from "../core/workKind";
import { measureKindCounts } from "../core/kindMeasure";
import {
  scanWork,
  summarizeScanTimings,
  type ScanTiming,
} from "../core/scanner";
import type { Chapter } from "../models/chapter";
import { ChapterStore } from "../core/chapterStore";
import {
  chapterNodeId,
  formatChapterRange,
  groupEpisodesByChapter,
} from "../core/chapterGrouping";
import { manuscriptViewTypeFor } from "../core/manuscriptViewTypes";
import { listWorkMemos, type WorkMemo } from "../core/workMemos";
import { PostingStore } from "../core/postingStore";
import {
  emptyPostingLedger,
  postingSiteInfo,
  postingSiteLabels,
  unpostedSites,
  workCompletionLabel,
  type PostingLedger,
} from "../models/posting";
import { episodePathFor } from "../core/bookStore";
import { SynopsisStore } from "../core/synopsisStore";
import { synopsisKey } from "../models/synopsis";
import { WorkRegistry, findWorkForFile } from "../core/workRegistry";
import {
  WORK_LIST_SNAPSHOT_KEY,
  buildWorkListSnapshot,
  readWorkListSnapshot,
  snapshotEntryFor,
  type WorkListSnapshotEntry,
  type WorkListSnapshotStore,
} from "../core/workListSnapshot";
import {
  currentCountMode,
  pickCount,
  countModeLabel,
} from "../core/countSettings";
import {
  ownWorkKey,
  ownWorkLabel,
  hiddenUnregisteredOwnWorks,
  registeredSiteWorkKeys,
  visibleUnregisteredOwnWorks,
  type UnregisteredOwnWork,
} from "../core/unregisteredOwnWorks";
import { processCommandsUsableHere } from "../core/processAvailability";
import { keysForHost } from "../core/keyLabels";
import type { SyncedWork } from "../core/syncedWorkList";
import { newestOf, orderByRecentEdit } from "../core/workRecency";

/**
 * 作品一覧の走査を同時に走らせる数（設計書6.1.2）。
 *
 * **1件ずつだと、待ち時間が作品の数だけ積み上がる。** `scanWork` は
 * ファイルを1つずつ読むので、作品16件・573ファイルのノートPCでは
 * 一覧が出るまで17秒かかっていた（2026-09-21の計測）。
 *
 * **4にしたのは控えめにするため。** 読み先が OneDrive やネットワーク
 * ドライブのとき、同時の要求を増やすと相手側で詰まって却って遅くなる。
 * 増やすかどうかは、この形で測り直してから決める。
 */
const SCAN_CONCURRENCY = 4;

/** 開いたときの点検のあいだ、状態のまだ無い書庫の見出しに出す説明 */
export const SYNC_CHECKING_HEADING = "同期を確かめています…";

/** 「ほかの機械の作品」を確かめている間、見出しの下に出す1行 */
export const OTHER_MACHINE_CHECKING_TEXT = "確かめています…";

/** 1作品の走査結果（一覧が持つぶん） */
interface LoadedWork {
  episodes: EpisodeFile[];
  stats: WorkStats;
  /** 設定ファイルに書かれた種類（設計書6.109。走査が読んだものを借りる） */
  configuredKind?: WorkKindKey;
  /** 走査が中を読めなかったフォルダー（設計書5.4.1）。ふつうは空 */
  unreadableFolders: readonly string[];
}

/** 前回の一覧の控え（設計書6.107）を使うための口 */
export interface WorkTreeSnapshotOptions {
  /** 控えの置き場（拡張機能の保管庫）。無ければ控えを使わない */
  snapshot?: WorkListSnapshotStore;
  /**
   * 控えで一覧を描いたときに1回だけ呼ぶ。起動の計測で、**控えで描いた
   * 時刻と走査で描いた時刻を分けて**記録するため（`onFirstRender` は
   * これまでどおり走査で描き終えたときに来る）。
   *
   * @param shown 控えの数字で出した作品の数
   * @param total 一覧に出した作品の数（控えに無い作品も含む）
   */
  onSnapshotRender?: (shown: number, total: number) => void;
}

export type TreeNode =
  | LibraryNode
  | WorkNode
  | ChapterNode
  | EpisodeNode
  | MemoFolderNode
  | MemoFileNode
  | MessageNode
  | OwnWorksHeaderNode
  | OwnWorkFrameNode
  | GuideActionNode
  | OtherMachineWorksHeaderNode
  | OtherMachineWorkNode;

/**
 * 「ほかの機械の作品」を出すための口（設計書5.5.11.1）。
 *
 * 一覧（設定の同期で届いたもの）を持ち、この機械に無いものを選ぶのは
 * `features/syncedWorkList.ts`。`views` から `features` を読み込まないよう、口で受け取る。
 * ブラウザ版と編集者モードでは渡されないか、空を返す。
 */
export interface OtherMachineWorksSource {
  /** この機械に無い作品 */
  list(): readonly SyncedWork[];
  /**
   * この機械の作品を読み終える前で、ほかの機械の作品がありそうなとき true
   * （作者の要望 2026-12-05。見出しを先に出し、その下に「確かめています」）
   */
  isChecking?(): boolean;
  readonly onDidChange: vscode.Event<void>;
}

/** 「ほかの機械の作品」の見出し。作品の行（と未登録の自分の作品）の後ろに1つだけ置く */
export class OtherMachineWorksHeaderNode {
  readonly type = "otherMachineWorksHeader" as const;
  /**
   * 中身が増減しても見出しは同じ行のまま差し替える（`OwnWorksHeaderNode` と同じ理由）。
   * `checking` の間は、作品の行の代わりに「確かめています」の1行を下に置く
   */
  constructor(
    public works: OtherMachineWorkNode[],
    public checking = false
  ) {}
}

/** ほかの機械の作品1つ。名前だけで、中身（話）は無い */
export class OtherMachineWorkNode {
  readonly type = "otherMachineWork" as const;
  constructor(public readonly work: SyncedWork) {}
}

/**
 * 「未登録の自分の作品」の枠を出すための口（作者の指示 2026-11-01。設計書6.99.8）。
 *
 * 覚え（保管庫）を持つのは `features/unregisteredOwnWorks.ts`。一覧はここから受け取り、
 * **登録した作品の台帳と同じサイト・作品IDのものを外して**並べる（台帳は一覧を出すときに
 * 読んでいる）。`views` から `features` を読み込まないよう、関数で受け取る。
 */
export interface OwnWorksSource {
  /** 覚えている作品（出さないを選んだもの・登録済みも含む） */
  list(): readonly UnregisteredOwnWork[];
  /** バックアップを待っているか */
  isWaiting(entry: UnregisteredOwnWork): boolean;
  /** 覚え・待ちが変わった */
  readonly onDidChange: vscode.Event<void>;
  /**
   * 一覧を描くたびに、いま登録済みのサイト・作品ID（と題）の組を渡す。**答えは待たない**
   * ——覚えを書き換えるのは受けた側で、書き換えたら `onDidChange` で描き直しを求める
   */
  noticeRegistered?(registered: ReadonlySet<string>): void;
  /**
   * 読者の反応の控えが残っているか。覚えが空でも控えがあれば、描くたびに登録済みの組を渡す
   * （題で覚えから外れたのに控えだけが残った作品の分を、ここで取り込むため。2026-11-01 作者の実機）
   */
  hasPendingStats?(): boolean;
}

/**
 * 「未登録の自分の作品」の見出し。作品の行の後ろに1つだけ置く（作品の行ではない）。
 * 枠が1つも無ければ作らない
 */
export class OwnWorksHeaderNode {
  readonly type = "ownWorksHeader" as const;
  /** 枠が増減しても見出しは同じ行のまま差し替える（`WorkNode` と同じ理由） */
  constructor(
    public frames: OwnWorkFrameNode[],
    /** 出さないにした作品の数。1つ以上なら右クリックに［非表示の作品の再表示］ */
    public hiddenCount = 0
  ) {}
}

/**
 * 登録した作品が0件のときに枠の上へ置く、登録の入口の行（リーダーの指示 2026-11-01）。
 * 押すとそのコマンドが動く。並びと文言は package.json の viewsWelcome（空のときの案内）と同じ
 */
export class GuideActionNode {
  readonly type = "guideAction" as const;
  constructor(
    public readonly label: string,
    public readonly command: string,
    public readonly icon: string
  ) {}
}

/** 0件のときの案内（viewsWelcome の文と4つのボタンを行にしたもの） */
function noWorksGuideNodes(): TreeNode[] {
  return [
    new MessageNode("まだ作品が登録されていません。"),
    new GuideActionNode("バックアップ取込", "novelai.importWorkFromZip", "file-zip"),
    new GuideActionNode("フォルダー登録", "novelai.addWork", "folder-opened"),
    new GuideActionNode("新規作品を作成", "novelai.createWork", "new-file"),
    new GuideActionNode("GitHubから追加", "novelai.addWorkFromGithub", "github"),
  ];
}

/** 枠1つ。題とサイト名だけで、中身（話）は無い */
export class OwnWorkFrameNode {
  readonly type = "ownWorkFrame" as const;
  constructor(
    public readonly entry: UnregisteredOwnWork,
    public readonly waiting: boolean
  ) {}
}

/**
 * 書庫の段（設計書6.97.7）。書庫があれば（1つでも）、作品の行の上に入る。
 *
 * 作品の行・話の行・右クリックには関わらない（作品の行はそのまま子になるだけ）。
 * `type` は新しい値にして、作品の行を探す処理（`type === "work"`）に当たらないようにする。
 */
export class LibraryNode {
  readonly type = "library" as const;
  constructor(
    public readonly library: LibraryGroup,
    /** この書庫に入る作品の行（画面に出ているのと同じオブジェクトを使う） */
    public readonly works: WorkNode[]
  ) {}
}

/**
 * 作品の行。
 *
 * **字数・失敗の理由・タイプ・種類は、同じ行のまま書き換える**（0.105.2）。
 * 1作品だけ読み直したとき、VS Code へは「この行を描き直して」と、**画面に
 * 出ているのと同じオブジェクト**を渡す必要がある（拡張機能ホストは行を
 * オブジェクトで引き、知らないオブジェクトは黙って捨てる）。行を作り直すと
 * 一覧を丸ごと描き直すしかなく、そのあいだ右クリックの命令に行が渡らない
 * （`WorkTreeProvider.refresh` の説明）。
 */
export class WorkNode {
  readonly type = "work" as const;
  constructor(
    public readonly work: WorkEntry,
    public stats: WorkStats,
    /**
     * 走査に失敗した理由。成功なら `undefined`。
     *
     * **登録されている以上、読めなくても一覧には出す。** 隠すと
     * 「登録したのに出てこない」という、原因の分からない終わり方になる。
     */
    public loadError?: string,
    /**
     * 作品のタイプ（設計書6.70）。右クリックを絞る印
     * （`contextValue`）に織り込む。
     *
     * **描画（`getTreeItem`）は同期なので、ここで持たせておく**
     * （話・章のノードと同じ理由）。
     */
    public format?: WorkFormatKey,
    /** 作品の種類（設計書6.109）。吹き出しの目安（台本の分数など）に使う */
    public kind?: WorkKindKey,
    /**
     * 走査の前に控えから出した行か（設計書6.107）。走査の結果なら `undefined`。
     *
     * - `"stale"`：前回の値を出している。**最新だと思わせない**よう行に
     *   「前回の値」と添える
     * - `"pending"`：控えに無い作品（前回のあとに登録した等）。数字が無いので
     *   「読み込み中」とだけ出す
     */
    public readonly snapshot?: "stale" | "pending"
  ) {}
}

/**
 * 章の折りたたみ（設計書6.66.3）。
 *
 * 章のある作品では、作品と話のあいだにこれが入る。**章の無い作品では
 * 作らない**——いままでどおり作品の直下に話が並ぶ。
 */
export class ChapterNode {
  readonly type = "chapter" as const;
  constructor(
    public readonly work: WorkEntry,
    public readonly chapter: Chapter,
    /** この章に入る話。開始の話が見つからない章では空 */
    public readonly episodes: EpisodeFile[],
    /** 開始の話が作品の中に見つからない（改題・削除が典型） */
    public readonly missingStart: boolean,
    /** 作品の形式。話数の言い方が変わる（EpisodeNode と同じ理由で持たせる） */
    public readonly format?: WorkFormatKey,
    /** 作品の種類。章の中の話へ渡す（EpisodeNode と同じ理由） */
    public readonly kind?: WorkKindKey
  ) {}
}

export class EpisodeNode {
  readonly type = "episode" as const;
  constructor(
    public readonly work: WorkEntry,
    public readonly episode: EpisodeFile,
    /**
     * 作品の形式。SNS記事では「第3話」ではなく「投稿3」と出す。
     *
     * **描画（`getTreeItem`）は同期なので、ここで持たせておく。**
     * 描画のたびにプロットを読むと、1回の描画でファイルを何十回も読む
     */
    public readonly format?: WorkFormatKey,
    /**
     * 作品の種類（設計書6.109）。**開く向き**（台本だけ縦書き）と
     * 吹き出しの目安を決める。形式と同じ理由でここに持たせる
     */
    public readonly kind?: WorkKindKey
  ) {}
}

/**
 * 作品ごとのメモの折りたたみ（設計書6.71）。
 *
 * **メモが1つも無い作品では作らない。** 使わない作者の一覧に空の枝を
 * 並べないためで、章の枝（6.66.3）と同じ考え方である。話の並びの
 * **後ろ**に置く——メモは原稿ではないので、原稿より前に来てはいけない。
 */
export class MemoFolderNode {
  readonly type = "memoFolder" as const;
  constructor(
    public readonly work: WorkEntry,
    public readonly memos: WorkMemo[],
    /** 作品の形式。右クリックの絞り込みに要る（ほかのノードと同じ理由） */
    public readonly format?: WorkFormatKey
  ) {}
}

/** メモ1つ。クリックで開き、右クリックから削除できる */
export class MemoFileNode {
  readonly type = "memoFile" as const;
  constructor(
    public readonly work: WorkEntry,
    public readonly memo: WorkMemo,
    public readonly format?: WorkFormatKey
  ) {}
}

export class MessageNode {
  readonly type = "message" as const;
  constructor(public readonly text: string) {}
}

/** 書庫の段の中も含めて、作品の行だけを取り出す */
/**
 * 根の並び（書庫の段と1作品だけの行）を新しい順にする（6.97.8）。書庫の時刻は中の
 * いちばん新しい作品、名前は書庫のフォルダー名。時刻の出どころは呼び手が渡す
 * （保存の読み直しで「並びが変わるか」を、新しい時刻で試すため）
 */
function orderTopLevel<T extends LibraryNode | WorkNode>(
  nodes: readonly T[],
  timeOf: (row: WorkNode) => number | undefined
): T[] {
  return orderByRecentEdit(
    nodes,
    (node) =>
      node instanceof LibraryNode ? newestOf(node.works.map(timeOf)) : timeOf(node),
    (node) => (node instanceof LibraryNode ? node.library.name : node.work.title)
  );
}

function workRowsOf(nodes: readonly TreeNode[]): WorkNode[] {
  const rows: WorkNode[] = [];
  for (const node of nodes) {
    if (node.type === "work") rows.push(node);
    else if (node.type === "library") rows.push(...node.works);
  }
  return rows;
}

export class WorkTreeProvider implements vscode.TreeDataProvider<TreeNode> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    TreeNode | TreeNode[] | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  /**
   * 作品を1つ読み終えるたびに、その作品IDを知らせる（設計書6.109.7）。
   *
   * メニューは、選んだ作品の種類や形式に合わない操作を灰色にする。種類は走査が読んだ設定ファイルにあるので、
   * **読み終えた合図**を受けて並べ直してもらう（メニューが自分で
   * 設定ファイルを読みに行くと、起動直後の読みが作品の数だけ増える。6.107）。
   */
  private readonly _onDidLoadWork = new vscode.EventEmitter<string>();
  readonly onDidLoadWork = this._onDidLoadWork.event;

  /** 走査結果のキャッシュ（作品ID -> 結果） */
  private cache = new Map<string, LoadedWork>();

  /**
   * 各話あらすじ（作品ID -> 話ごとの本文）。
   *
   * ホバーに出すために持つ。**あらすじはJSONにしか無く、
   * 読む場所が無かった。** 一覧の各話にカーソルを置いたときが、
   * いちばん自然に読める場所である。
   */
  private synopses = new Map<string, Map<string, string>>();

  /**
   * 章の台帳（作品ID -> 章の一覧、設計書6.66.3）。
   *
   * あらすじと同じく、**作品を開くたびに1回だけ読む**。章ノードは
   * 折りたたみのたびに描き直されるので、そこで読むとJSONを何度も開く。
   */
  private chapters = new Map<string, Chapter[]>();

  /**
   * 投稿状態（作品ID -> 台帳、設計書6.68.2）。
   *
   * あらすじ・章と同じく**作品を開くたびに1回だけ読む**。話の行は
   * 描き直しのたびに `getTreeItem` を通るので、そこで読むとJSONを
   * 何度も開くことになる。
   *
   * **読めなくても一覧は出す**（読めなければ印が出ないだけ）。
   */
  private posting = new Map<string, PostingLedger>();

  /**
   * 作品ごとのメモ（作品ID -> メモの一覧、設計書6.71）。
   *
   * 章・投稿と同じく**作品を開くたびに1回だけ読む**。フォルダの中を
   * 数えるだけとはいえ、描き直しのたびに読むとファイルを何度も開く。
   */
  private memos = new Map<string, WorkMemo[]>();

  /**
   * @param syncBadge GitHub同期に残っているものを短く表す文字列を返す。
   *   ツリーがGit連携そのものに依存しないよう、関数で受け取る。
   * @param syncTooltip その内訳（ホバーで読む）。
   *   **印は短くしか書けない。** 「記録待ち」と「送信待ち」が何を指すのかは
   *   言葉だけでは伝わりきらないので、ここで補う
   * @param onFirstRender 作品一覧を**初めて描き終えた**ときに1回だけ呼ぶ。
   *   起動の所要時間を計るために要る（設計書6.107）。**`core` へ
   *   `vscode` を持ち込めない**ので、印を打つのは `extension.ts` 側にし、
   *   ここは「描き終わった」ことだけを知らせる。
   *   引数は**そこまでに走った走査の計測をまとめたもの**（0.74.9）。
   *   読み（I/O）と数え・解析（CPU）のどちらが重いのかは、走査の中を
   *   刻まないと分からない——0.74.7 で読み口を Node の `fs` へ替えても
   *   一覧は25.1秒のままだった
   * @param onLoadingChanged 作品の走査を**始めたとき `true`・終えたとき
   *   `false`** を1回ずつ知らせる（設計書6.1.2）。走査が終わるまで
   *   `getChildren` は返らず、そのあいだツリーは空なので、VS Code は
   *   「まだ作品が登録されていません」の案内を出してしまう。**登録済みの
   *   作品があるのに「登録されていません」と出るのは、作者から見れば
   *   作品が消えたのと同じ**なので、走査中はそちらを出さないための印
   *   （`setContext`）を付け外しする。**`views` から `setContext` を
   *   直接呼ばない**（`onFirstRender` と同じ理由）ので、口だけを渡してもらう。
   *   第2引数は走査する作品の数（案内に添える）
   * @param snapshotOptions 前回の一覧の控え（設計書6.107）。`snapshot` が
   *   無ければ控えを使わず、これまでどおり走査を待って出す
   * @param syncStatus 作品の同期の状態（見張りの控え。git は呼ばない）。書庫の見出しに
   *   置き場ぜんぶの印と最後に記録した日を出すのに使う（設計書6.97.7）。`syncBadge` と
   *   同じく、ツリーが Git 連携そのものに依存しないよう関数で受け取る
   */
  constructor(
    private readonly registry: WorkRegistry,
    private readonly syncBadge?: (workId: string) => string | undefined,
    private readonly syncTooltip?: (workId: string) => string[],
    private readonly onFirstRender?: (summary: ScanTiming) => void,
    private readonly onLoadingChanged?: (
      loading: boolean,
      count: number
    ) => void,
    private readonly snapshotOptions: WorkTreeSnapshotOptions = {},
    private readonly syncStatus?: (workId: string) => GitSyncStatus | undefined,
    /**
     * 同期の状態を確かめている最中か（開いたときの点検。作者の要望 2026-12-05）。
     * 状態がまだ無い書庫の見出しに「確かめています」を出し、「何も無い」と見分ける
     */
    private readonly syncChecking?: () => boolean
  ) {
    // 登録・解除では残っている作品を読み直さない（`refreshRoot` の説明）
    registry.onDidChange(() => this.refreshRoot());
  }

  /**
   * 控えを使おうとしたか（起動で1回だけ）。
   *
   * **控えを出すのは最初の1回だけ。** 2回目以降の描き直しで出すと、
   * 走査の済んだ一覧が古い数字へ戻ってしまう。
   */
  private snapshotTried = false;

  /**
   * 控えを出したあと、裏の走査で組み上がった行（設計書6.107）。
   *
   * 走査が終わると描き直しを求め、VS Code が呼び直した `getChildren` で
   * **これをそのまま返す**（作品を読み直さない）。1回使ったら捨てる。
   */
  private warmedRoot: TreeNode[] | undefined;

  /**
   * 一覧の世代。`refresh()` のたびに進める。
   *
   * 裏の走査のあいだに作品が増減・解除されたら、その走査の行は
   * もう正しくない。世代が変わっていれば `warmedRoot` に載せない。
   */
  private rootGeneration = 0;

  /** 最後に保管庫へ書いた控えの中身（同じなら書き直さない） */
  private lastSavedSnapshot: string | undefined;

  /**
   * 走っている最中の走査（作品ID -> 走査）。
   *
   * 控えの行を開くと、裏の走査と同じ作品をもう一度読みにいく。
   * **同じ作品の走査が重なったら、先に走っているほうを待つ。**
   */
  private inflight = new Map<string, Promise<LoadedWork>>();

  /**
   * いま走っている作品一覧の走査の数。
   *
   * VS Code は描き直しを重ねて `getChildren(undefined)` を**前のものが
   * 返る前にもう一度**呼ぶことがある。数えずに付け外しすると、
   * 後から始まったほうが終わった時点で印が落ち、まだ走っている走査の
   * あいだに「登録されていません」が出てしまう。
   */
  private scanningCount = 0;

  /**
   * 初回の描画を知らせ終えたか。
   *
   * 一覧は折りたたみや作品の増減のたびに描き直されるので、
   * **2回目以降は知らせない**（知らせると「初回」が上書きされる）。
   */
  private firstRenderNotified = false;

  /**
   * 初回の描画までに走った走査の計測（設計書6.107）。
   *
   * **初回の描画まで**しか集めない。そのあとは作品を開くたびに
   * 走査が走るので、持ち続けると際限なく溜まる。知らせ終えたら捨てる。
   */
  private scanTimings: ScanTiming[] = [];

  /**
   * いま画面に出ている作品の行（作品ID -> 行）と、その並び（0.105.2）。
   *
   * 1作品だけ描き直すときに撃つ相手。**画面に出ているのと同じオブジェクト**
   * でないと、拡張機能ホストは黙って捨てる（`WorkNode` の説明）。一覧を
   * 丸ごと描き直したら空にする——取り直した行が返るまで、古い行を撃っても
   * 届かないので、そのあいだの読み直しは丸ごとの描き直しに倒す。
   */
  private rootRows = new Map<string, WorkNode>();
  private rootOrder: TreeNode[] = [];

  /** 作品ごとの、いちばん新しい読み直しの番号（古い読み直しの結果で上書きしない） */
  private rowTokens = new Map<string, number>();

  /** 走っている最中の1作品の読み直し（試験が終わりを待つため） */
  private pendingRows = new Set<Promise<void>>();

  /**
   * いちばん新しい走査を始めたときの作品の場所（作品ID -> 場所）。登録簿が
   * 変わったとき、**場所が変わった作品だけ**読み直すために控える（`refreshRoot`）。
   * 1作品ぶんの控えを捨てても消さない（走っている最中の走査の場所も比べるため）。
   */
  private scannedFolders = new Map<string, string>();

  /**
   * 作品一覧を読み直す。
   *
   * ## 1作品だけ（`workId` あり）：先に読んでから、その行だけを撃つ（0.105.2）
   *
   * **描き直しの合図の撃ち方で、右クリックの品書きが空振りする長さが決まる。**
   * VS Code 1.141.0 の拡張機能ホスト（`ExtHostTreeView`）を読んで確かめた：
   * - 引数なしで撃つと、「行の控え → 行の中身」の表を**全部**消す。画面が
   *   行を取り直すまで、どの行の右クリックにも行が渡らない（`undefined`）
   * - 行を渡して撃つと、消えるのは**その行の子だけ**。行そのものは残る
   * - 消えているのは「撃ってから `getChildren` が返るまで」。これまでは
   *   捨てて撃ってから走査していたので、**走査の時間だけ全部の行が引けなかった**
   *   （遅い機械で、作品を登録した直後・保存した直後の右クリックが空振りした）
   *
   * そこで、先に走査を済ませ（子の行に要る章・あらすじ・投稿・メモも読む）、
   * 画面に出ているその作品の行へ新しい値を入れてから、**その行だけ**を撃つ。
   * VS Code が子を取り直すときには、読み終えた値ですぐ返せる。
   *
   * 画面にまだ行が無い（一覧を描いていない・丸ごと描き直しの最中・控えの行を
   * 出している）ときは、これまでどおり丸ごと描き直す。
   *
   * ## 全部（引数なし）：丸ごと描き直す
   *
   * 作者が「最新の情報に更新」を押したとき、数え方の設定を変えたとき、
   * 書庫へまとめたとき（作品の場所が変わる）に使う。**全作品の数字が
   * 変わりうる**ので、行ごとに撃つ意味がない。いずれも作者の操作の直後に
   * 1回だけ起きる。
   */
  refresh(workId?: string): void {
    if (workId) {
      this.dropWork(workId);
      const row = this.rootRows.get(workId);
      // 控えの行（6.107）は裏の走査が差し替える最中なので、行ごとに撃たない
      if (row && row.snapshot === undefined) {
        this.track(this.refreshRow(row));
        return;
      }
    } else {
      this.inflight.clear();
      this.cache.clear();
      this.synopses.clear();
      this.chapters.clear();
      this.posting.clear();
      this.memos.clear();
      this.scannedFolders.clear();
      this.dropAllEpoch += 1;
    }
    this.redrawWholeList();
  }

  /**
   * 作品の登録・解除・作品名の変更のあとに、一覧を描き直す（0.105.2）。
   *
   * **行の顔ぶれが変わるので、丸ごと描き直すしかない**（増えた行を撃つ相手が
   * まだ無い）。ただし、残っている作品の走査結果は捨てない——これまでは
   * 全作品を読み直していたので、描き直しが返るまで（＝全作品の走査が
   * 終わるまで）どの行の右クリックも空振りした。残っている作品は控えから
   * すぐ返し、新しい作品だけを読む。
   *
   * **場所が変わった作品と、外れた作品は捨てる**（別のフォルダーの数字を
   * 出さない。同じIDで登録し直したときに古い数字を出さない）。
   */
  refreshRoot(): void {
    const folders = new Map(
      this.registry.list().map((work) => [work.id, work.folderPath])
    );
    for (const [id, folder] of this.scannedFolders) {
      if (folders.get(id) === folder) continue;
      this.dropWork(id);
      // 外れた作品は覚えておく理由が無い（場所が変わった作品は次の走査で書き直す）
      if (!folders.has(id)) this.scannedFolders.delete(id);
    }
    this.redrawWholeList();
  }

  /**
   * 保存したファイルの作品だけを読み直す（0.105.2）。
   *
   * これまでは**どのファイルを保存しても全作品を読み直していた**
   * （`onDidSaveTextDocument` → `refresh()`）。作品の外のファイル（VS Code の
   * 設定など）なら一覧の数字は変わらないので、何もしない。
   */
  refreshForFile(filePath: string): void {
    const work = findWorkForFile(this.registry.list(), filePath);
    if (work) this.refresh(work.id);
  }

  /** 走っている1作品の読み直しが、すべて終わるのを待つ（試験のため） */
  async settled(): Promise<void> {
    while (this.pendingRows.size > 0) {
      await Promise.all([...this.pendingRows]);
    }
  }

  /** 1作品ぶんの控えを捨てる。次に読むときは走査し直す */
  private dropWork(workId: string): void {
    this.inflight.delete(workId);
    this.cache.delete(workId);
    this.synopses.delete(workId);
    this.chapters.delete(workId);
    this.posting.delete(workId);
    this.memos.delete(workId);
    // 走っている走査は止められないので、印を進めて書き戻させない（`scanAndCache`）
    this.dropEpochs.set(workId, (this.dropEpochs.get(workId) ?? 0) + 1);
  }

  /**
   * 一覧を丸ごと描き直す（行の対応表が全部消える。`refresh` の説明）。
   * 呼ぶ所は、行ごとに撃てない理由を持っている所だけにする。
   */
  private redrawWholeList(): void {
    // 裏の走査の行は、もう正しくないかもしれない（設計書6.107）
    this.rootGeneration += 1;
    this.warmedRoot = undefined;
    // 読み直した一覧は今の印で描かれる。次の同期の知らせは必ず描き直す側に倒す
    this.lastSyncMarks = undefined;
    // 取り直した行が返るまで、古い行を撃っても届かない（`rootRows` の説明）
    this.rootRows.clear();
    this.rootOrder = [];
    // 作者が git init した・.git を消したあとの描き直しで、見分けを取り直す
    this.gitProbes.clear();
    this._onDidChangeTreeData.fire();
  }

  /** 「ほかの機械の作品」の口（`setOtherMachineWorksSource` で渡される。無ければ出さない） */
  private otherMachineWorks: OtherMachineWorksSource | undefined;

  /** いま画面に出している「ほかの機械の作品」の見出し */
  private otherHeader: OtherMachineWorksHeaderNode | undefined;

  /**
   * 「ほかの機械の作品」の口をつなぐ（設計書5.5.11.1）。変わったら見出しの行だけを
   * 描き直し、見出しが出る・消えるときだけ一覧を丸ごと描き直す（未登録の自分の作品と同じ）
   */
  setOtherMachineWorksSource(source: OtherMachineWorksSource): vscode.Disposable {
    this.otherMachineWorks = source;
    return source.onDidChange(() => {
      const { rows, checking } = this.otherMachineView();
      const shown = rows.length > 0 || checking;
      const header = this.otherHeader;
      if (header && shown) {
        // 確かめ中の1行から実際の行へ替わるときも、見出しの行だけ描き直す
        header.works = rows;
        header.checking = checking;
        this._onDidChangeTreeData.fire(header);
        return;
      }
      if (!header && !shown) return;
      this.redrawWholeList();
    });
  }

  private otherMachineRows(): OtherMachineWorkNode[] {
    return (this.otherMachineWorks?.list() ?? []).map((work) => new OtherMachineWorkNode(work));
  }

  /**
   * 「ほかの機械の作品」の行と、確かめ中か。行が1つでもあれば確かめ中にはしない
   * （読み終えた分は先に並べる）
   */
  private otherMachineView(): { rows: OtherMachineWorkNode[]; checking: boolean } {
    const rows = this.otherMachineRows();
    const checking = rows.length === 0 && (this.otherMachineWorks?.isChecking?.() ?? false);
    return { rows, checking };
  }

  /** 「未登録の自分の作品」の覚え（`setOwnWorksSource` で渡される。無ければ出さない） */
  private ownWorks: OwnWorksSource | undefined;

  /** いま画面に出している「未登録の自分の作品」の見出し（出していなければ undefined） */
  private ownHeader: OwnWorksHeaderNode | undefined;

  /**
   * 「未登録の自分の作品」の覚えをつなぐ（作者の指示 2026-11-01）。
   * 覚え・待ちが変わったら、**見出しの行だけ**を描き直す（作品の行は撃たない）。
   * 見出しが出る・消えるときだけ、一覧を丸ごと描き直す
   */
  setOwnWorksSource(source: OwnWorksSource): vscode.Disposable {
    this.ownWorks = source;
    return source.onDidChange(() => {
      void this.redrawOwnWorks().catch(() => {
        // 枠を描き直せなくても作品の行は出ている。次の描き直しで揃う
      });
    });
  }

  private async redrawOwnWorks(): Promise<void> {
    const works = this.registry.list();
    const { frames, hidden } = await this.ownFrames(works);
    const header = this.ownHeader;
    const shown = frames.length > 0 || hidden > 0;
    if (header && shown) {
      header.frames = frames;
      header.hiddenCount = hidden;
      this._onDidChangeTreeData.fire(header);
      return;
    }
    if (!header && !shown) return;
    this.redrawWholeList();
  }

  /**
   * 根の行の後ろに「未登録の自分の作品」を足す（枠も出さないにした作品も無ければそのまま）。
   *
   * **出さないにした作品だけが残っていても見出しは出す**——見出しの右クリックの
   * ［非表示の作品の再表示］が、戻す唯一の道だから。
   *
   * **登録した作品が0件のときは、枠の上に登録の案内と入口を置く**（リーダーの指示 2026-11-01）。
   * VS Code の「まだ作品が登録されていません」の案内（viewsWelcome）は一覧が空のときだけ
   * 出るので、枠の行があると消えてしまい、初めての人が登録の入口を見失う
   */
  private async withOwnWorks(
    nodes: TreeNode[],
    works: readonly WorkEntry[]
  ): Promise<TreeNode[]> {
    const { frames, hidden } = this.ownWorks
      ? await this.ownFrames(works)
      : { frames: [], hidden: 0 };
    this.ownHeader =
      frames.length > 0 || hidden > 0 ? new OwnWorksHeaderNode(frames, hidden) : undefined;
    /*
      「ほかの機械の作品」（設計書5.5.11.1）。新しい機械で作品が0件のときがいちばんの
      使いどころなので、そのときも登録の案内を上に置く（行があると viewsWelcome が消える）
    */
    const others = this.otherMachineView();
    this.otherHeader =
      others.rows.length > 0 || others.checking
        ? new OtherMachineWorksHeaderNode(others.rows, others.checking)
        : undefined;
    const tail: TreeNode[] = [
      ...(this.ownHeader ? [this.ownHeader] : []),
      ...(this.otherHeader ? [this.otherHeader] : []),
    ];
    if (tail.length === 0) return nodes;
    const guide = works.length === 0 ? noWorksGuideNodes() : [];
    return [...guide, ...nodes, ...tail];
  }

  /** 登録済みのサイトと作品IDの組（［非表示の作品の再表示］で登録済みを並べないため） */
  async registeredOwnWorkKeys(): Promise<Set<string>> {
    const works = this.registry.list();
    await Promise.all(works.map((work) => this.loadPosting(work)));
    return registeredSiteWorkKeys(
      works
        .map((work) => this.posting.get(work.id))
        .filter((ledger): ledger is PostingLedger => ledger !== undefined),
      // 台帳に作品IDの無い作品も、題が同じなら登録済みと見る（2026-11-01）
      works.map((work) => work.title)
    );
  }

  /**
   * 枠に出す作品と、出さないにした作品の数。**登録した作品の台帳と同じサイト・作品IDの
   * ものはどちらにも数えない。** 台帳は一覧の走査で読んでいる（完結の印と同じ控え）。
   * 読めなかった台帳は空と見る
   */
  private async ownFrames(
    works: readonly WorkEntry[]
  ): Promise<{ frames: OwnWorkFrameNode[]; hidden: number }> {
    const source = this.ownWorks;
    if (!source) return { frames: [], hidden: 0 };
    const list = source.list();
    // 覚えも控えも無いときだけ、台帳を読まずに帰る
    if (list.length === 0 && !source.hasPendingStats?.()) return { frames: [], hidden: 0 };
    const registered = await this.registeredOwnWorkKeys();
    // 登録済みになった作品を覚えから外し、控えておいた読者の反応をその作品へ移す
    // （枠の外の道で登録されたときに気づけるのは、ここで登録済みの組を取ったときだけ）
    source.noticeRegistered?.(registered);
    return {
      frames: visibleUnregisteredOwnWorks(list, registered).map(
        (entry) => new OwnWorkFrameNode(entry, source.isWaiting(entry))
      ),
      hidden: hiddenUnregisteredOwnWorks(list, registered).length,
    };
  }

  /** 画面に出した作品の行を控える（1作品だけ撃つ相手。`rootRows` の説明） */
  private rememberRoot(nodes: TreeNode[]): TreeNode[] {
    this.rootOrder = nodes;
    // 書庫の段の中の作品の行も、1作品だけ撃つ相手（`rootRows`）に入れる
    this.rootRows = new Map(
      workRowsOf(nodes).map((node) => [node.work.id, node])
    );
    return nodes;
  }

  /** いま画面に出ている順の、作品の id。読み終えていなければ空 */
  shownWorkIds(): string[] {
    return [...this.rootRows.keys()];
  }

  /** いま画面に出ている作品の行。読み終えていなければ undefined */
  workRow(workId: string): WorkNode | undefined {
    return this.rootRows.get(workId);
  }

  /**
   * 親の行（`TreeView.reveal` が使う）。
   *
   * 移す先は作品の行だけなので（`views/workTreeSelection.ts`）、書庫の段の中の作品にだけ
   * 段を返す。ほかの行の親は引かない
   */
  getParent(node: TreeNode): TreeNode | undefined {
    if (node.type !== "work") return undefined;
    return this.rootOrder.find(
      (root) => root.type !== "work" && workRowsOf([root]).includes(node)
    );
  }

  /**
   * 書庫の段を挟んで並べる（設計書6.97.7）。**段を出さないときは、作品の行をそのまま
   * 返す**。書庫が1つのときは、その置き場が git のリポジトリのときだけ段を出す
   * （`libraryLayoutToShow`。作者の答え 2026-11-30。見出しに同期の札と日付を載せる）。
   * git の置き場かは `.git` の有無（`stat`）と見張りの控えで決め、git は呼ばない。
   *
   * `.git` の有無は `stat` 1回ずつ（git は呼ばない）。控えの行（6.107）も走査の行も
   * 同じ登録簿から決めるので、控えから出した回と同じ分け方になる。
   */
  private async arrange(unordered: WorkNode[]): Promise<TreeNode[]> {
    if (unordered.length === 0) return unordered;
    /*
      **最近更新した作品を上に**（作者の頼み 2026-12-04。設計書6.97.8）。先に並べておけば、
      書庫の段の中も段の外も、この順のまま分かれる（`groupWorksByLibrary` は順を保つ）。
      書庫の段どうしは名前順のまま
    */
    const rows = orderByRecentEdit(
      unordered,
      (row) => row.stats.lastEditedAt,
      (row) => row.work.title
    );
    const works = rows.map((row) => row.work);
    const gitFolders = await this.foldersWithGit(works);
    const grouped = groupWorksByLibrary(works, gitFolders);
    const statusKnownRepo = (library: LibraryGroup): boolean =>
      library.works.some((work) => {
        const status = this.syncStatus?.(work.id);
        return status !== undefined && "root" in status;
      });
    const layout = libraryLayoutToShow(
      works,
      grouped,
      (library) =>
        gitFolders.has(folderKeyForComparison(library.folderPath)) ||
        statusKnownRepo(library)
    );
    // 1つだけの書庫を「git の置き場と分からない」で出さなかったときは控える。
    // 起動の直後は見張りの控えがまだ無いので、控えが付いたら並べ直す（`redrawIfChanged`）
    const [only] = grouped.libraries;
    this.libraryAwaitingStatus =
      grouped.libraries.length === 1 && only && layout.libraries.length === 0
        ? only.works.map((work) => work.id)
        : [];
    if (layout.libraries.length === 0) return rows;
    const byId = new Map(rows.map((row) => [row.work.id, row]));
    const pick = (list: readonly WorkEntry[]): WorkNode[] =>
      list
        .map((work) => byId.get(work.id))
        .filter((row): row is WorkNode => row !== undefined);
    // 書庫の段と1作品だけの行は、混ぜて新しい順に並べる（書庫の時刻は中のいちばん新しい作品。6.97.8）
    return orderTopLevel(
      [
        ...layout.libraries.map(
          (library) => new LibraryNode(library, pick(library.works))
        ),
        ...pick(layout.standalone),
      ],
      (row) => row.stats.lastEditedAt
    );
  }

  /** `.git` が在ったフォルダー（比較用の鍵）。調べられなかった所は「無い」に倒す */
  private async foldersWithGit(works: readonly WorkEntry[]): Promise<Set<string>> {
    const found = new Set<string>();
    await Promise.all(
      foldersToProbeForGit(works).map(async ({ key, folderPath }) => {
        let has = this.gitProbes.get(key);
        if (has === undefined) {
          try {
            await vscode.workspace.fs.stat(toUri(joinPath(folderPath, ".git")));
            has = true;
          } catch {
            has = false;
          }
          this.gitProbes.set(key, has);
        }
        if (has) found.add(key);
      })
    );
    return found;
  }

  /** `.git` の有無の控え（比較用の鍵 -> 有無）。丸ごと描き直すたびに捨てる */
  private gitProbes = new Map<string, boolean>();

  private track(work: Promise<void>): void {
    this.pendingRows.add(work);
    const done = (): void => {
      this.pendingRows.delete(work);
    };
    work.then(done, done);
  }

  /**
   * 1作品を読み直し、画面に出ているその行へ値を入れてから、その行だけを撃つ。
   */
  private async refreshRow(row: WorkNode): Promise<void> {
    const id = row.work.id;
    const token = (this.rowTokens.get(id) ?? 0) + 1;
    this.rowTokens.set(id, token);

    let stats: WorkStats;
    let loadError: string | undefined;
    let format: WorkFormatKey | undefined;
    let kind: WorkKindKey | undefined;
    try {
      const result = await this.load(row.work);
      format = await this.formatOf(row.work);
      kind = resolveWorkKind(result.configuredKind, format);
      stats = result.stats;
      /*
        **子の行に要るものも、撃つ前に読んでおく。** 撃つと VS Code はこの行の
        子（話・章・メモ）を表から消して取り直す。ここで読んでおけば、取り直しは
        控えからすぐ返り、話の行が引けない隙間が短くなる。
        読めなくても一覧は出す（`getChildren` が同じ扱いで理由を出す）
      */
      await this.loadSynopses(row.work);
      await this.loadPosting(row.work);
      await this.loadChapters(row.work).catch(() => undefined);
      await this.memoNodes(row.work, format);
    } catch (error) {
      // 全部の走査（`scanAll`）と同じく、失敗は行の理由に変える
      stats = { fileCount: 0, totals: emptyCounts(), conflictedCount: 0 };
      loadError = error instanceof Error ? error.message : String(error);
    }
    /*
      後から始まった読み直しがあれば、そちらに任せる（古い数字で上書きしない）。
      そのあいだに一覧が丸ごと描き直されて行が替わっていたら、撃っても
      届かない——取り直した行は、この読み直しの結果で描かれている
    */
    if (this.rowTokens.get(id) !== token || this.rootRows.get(id) !== row) return;
    const movesUp = this.wouldReorder(row, stats.lastEditedAt);
    row.stats = stats;
    row.loadError = loadError;
    row.format = format;
    row.kind = kind;
    this.saveSnapshot(this.rootOrder);
    /*
      **並びが変わるときだけ丸ごと描き直す**（6.97.8）。行だけを撃っても並びは
      変わらない。いちばん上の作品を書き続けている間は、これまでどおり行だけを撃つ
      （丸ごとの描き直しは右クリックの空振りの隙間を作る。`refresh` の説明）
    */
    if (movesUp) {
      this.redrawWholeList();
      return;
    }
    this._onDidChangeTreeData.fire(row);
  }

  /**
   * 新しい時刻にしたら、画面の並び（その作品の書庫の段の中か、根の並び）が変わるか（6.97.8）
   */
  private wouldReorder(row: WorkNode, lastEditedAt: number | undefined): boolean {
    const timeOf = (node: WorkNode): number | undefined =>
      node === row ? lastEditedAt : node.stats.lastEditedAt;
    const library = this.rootOrder.find(
      (node): node is LibraryNode => node instanceof LibraryNode && node.works.includes(row)
    );
    if (library) {
      const inside = orderByRecentEdit(library.works, timeOf, (node) => node.work.title);
      if (inside.some((node, index) => node !== library.works[index])) return true;
    }
    const top = this.rootOrder.filter(
      (node): node is LibraryNode | WorkNode =>
        node instanceof LibraryNode || node instanceof WorkNode
    );
    const ordered = orderTopLevel(top, timeOf);
    return ordered.some((node, index) => node !== top[index]);
  }

  /**
   * 走査結果はそのままに、表示だけ作り直す。
   *
   * 同期状態の表示のようにファイルの中身と無関係な変化で
   * `refresh()` を呼ぶと、作品ごとの全ファイル再走査が走ってしまう。
   *
   * **丸ごと描き直す**（0.105.2 で残した）。呼ぶのは数え方（純／総）の設定を
   * 変えたときで、全部の行の数字が変わる。作者の操作の直後に1回だけ起きる。
   */
  redraw(): void {
    this._onDidChangeTreeData.fire();
  }

  /**
   * 前回の `redrawIfChanged` で描いた同期の印（作品ID -> 印と内訳をつないだもの）。
   * 丸ごと描き直したら捨てる（読み直した一覧は、その時点の印で描かれているため）。
   */
  private lastSyncMarks: Map<string, string> | undefined;

  /**
   * 同期の印が前回と変わったときだけ描き直す（0.102.8）。
   *
   * **描き直しは、見た目が同じでも VS Code 側の行の対応表を消す。**
   * `onDidChangeTreeData` を引数なしで撃つと、拡張機能ホストはその場で
   * 「行の控え → 行の中身」の表を空にし、画面が `getChildren` を呼び直すまで
   * 埋まらない。その隙間に右クリックの品書きを押すと、命令に行が渡らない
   * （`undefined` になる）。同期の見張りはファイルが1つ書かれるたびに
   * 状態を読み直して知らせてくるので、印が同じままの描き直しが続き、
   * 作者には見えない形で隙間を作り続けていた。
   *
   * **変わったときも、印の変わった作品の行だけを撃つ**（0.105.2）。印は作品の
   * 行にしか出ないので、ほかの作品の行まで表から消す理由が無い（`refresh` の
   * 説明）。一覧をまだ描いていない・撃つ相手の行が無いときは丸ごと描き直す。
   */
  redrawIfChanged(): void {
    // 1つだけの書庫が、git の置き場だと控えで分かった——段を出すので丸ごと並べ直す（1回だけ）
    if (
      this.libraryAwaitingStatus.some((id) => {
        const status = this.syncStatus?.(id);
        return status !== undefined && "root" in status;
      })
    ) {
      this.libraryAwaitingStatus = [];
      this.lastSyncMarks = undefined;
      this._onDidChangeTreeData.fire();
      return;
    }
    const headings = this.redrawChangedLibraryHeadings();
    const marks = new Map(
      this.registry
        .list()
        .map((work) => [
          work.id,
          [
            this.syncBadge?.(work.id) ?? "",
            ...(this.syncTooltip?.(work.id) ?? []),
          ].join("\u0000"),
        ])
    );
    const previous = this.lastSyncMarks;
    this.lastSyncMarks = marks;
    if (!previous) {
      this._onDidChangeTreeData.fire();
      return;
    }
    const changed = new Set<string>();
    for (const [id, mark] of marks) if (previous.get(id) !== mark) changed.add(id);
    for (const id of previous.keys()) if (!marks.has(id)) changed.add(id);
    if (changed.size === 0 && headings.length === 0) return;
    const rows = [...changed].map((id) => this.rootRows.get(id));
    if (rows.some((row) => row === undefined)) {
      this._onDidChangeTreeData.fire();
      return;
    }
    // 書庫の見出しも、変わったものだけを同じ一撃で撃つ（画面に出ている同じオブジェクト）
    this._onDidChangeTreeData.fire([...headings, ...(rows as WorkNode[])]);
  }

  /**
   * 1つだけの書庫を、git の置き場と分からずに段を出さなかったときの、その作品たち
   * （`arrange` が控える。見張りの控えが付いたら並べ直す）
   */
  private libraryAwaitingStatus: string[] = [];

  /** 前回の `redrawIfChanged` で描いた書庫の見出し（書庫のフォルダー -> 説明） */
  private lastLibraryHeadings = new Map<string, string>();

  /**
   * 書庫の見出しの説明が前回から変わった書庫の段を返す（設計書6.97.7）。
   *
   * **作品の印だけを比べると、見出しが古いまま残る。** 記録・送信のあとは置き場ぜんぶの
   * 数が変わるが、その作品の行の印（その作品のぶん）は変わらないことがある。
   */
  private redrawChangedLibraryHeadings(): LibraryNode[] {
    const changed: LibraryNode[] = [];
    for (const node of this.rootOrder) {
      if (node.type !== "library") continue;
      // 比べる相手は**画面に描いた説明**（`getTreeItem` が控える）。まだ描いていない
      // 段は、描くときに新しい値で出るので撃たない
      const before = this.lastLibraryHeadings.get(node.library.folderPath);
      if (before === undefined) continue;
      const heading = this.libraryHeading(node) ?? "";
      if (before !== heading) {
        this.lastLibraryHeadings.set(node.library.folderPath, heading);
        changed.push(node);
      }
    }
    return changed;
  }

  /**
   * 書庫の見出しの説明。状態は見張りの控えを読むだけ（git は呼ばない）。書庫の作品は
   * 同じ置き場なので、置き場ぜんぶの数はどの作品の控えでも同じ——控えのある最初の作品を使う
   */
  private libraryHeading(node: LibraryNode): string | undefined {
    const status = node.works
      .map((row) => this.syncStatus?.(row.work.id))
      .find((found) => found !== undefined && "root" in found);
    const conflictedCount = node.works.reduce(
      (sum, row) => sum + row.stats.conflictedCount,
      0
    );
    // まだ状態を読んでいない置き場は、点検の最中なら「確かめています」と出す
    // （何も出さないと、確かめ中と「何も残っていない」が同じ見た目になる）
    if (!status && conflictedCount === 0 && this.syncChecking?.()) {
      return SYNC_CHECKING_HEADING;
    }
    return describeLibraryHeading({ status, conflictedCount });
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    if (node.type === "message") {
      const item = new vscode.TreeItem(node.text);
      item.contextValue = "message";
      return item;
    }

    /*
      「未登録の自分の作品」（作者の指示 2026-11-01）。**作品の行より控えめに**：見出しは
      本の印を使わず、枠は題とサイト名だけ。右クリックの印（contextValue）は作品の行と
      重ならない名前にする（`viewItem =~ /^work-/` の操作が枠に出ないように）
    */
    if (node.type === "guideAction") {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
      item.id = `guide:${node.command}`;
      item.contextValue = "guideAction";
      item.iconPath = new vscode.ThemeIcon(node.icon);
      item.command = { command: node.command, title: node.label };
      return item;
    }
    if (node.type === "otherMachineWorksHeader") {
      const item = new vscode.TreeItem(
        "ほかの機械の作品",
        vscode.TreeItemCollapsibleState.Expanded
      );
      item.id = "otherMachineWorks:header";
      item.contextValue = "otherMachineWorksHeader";
      item.iconPath = new vscode.ThemeIcon("remote-explorer");
      return item;
    }
    if (node.type === "otherMachineWork") {
      const item = new vscode.TreeItem(node.work.title, vscode.TreeItemCollapsibleState.None);
      item.id = `otherMachineWork:${node.work.remoteUrl.toLowerCase()}`;
      item.contextValue = "otherMachineWork";
      item.iconPath = new vscode.ThemeIcon("repo");
      // 取り寄せ先は名前だけでは分からないので、ホバーで URL を見せる
      item.tooltip = node.work.remoteUrl;
      /*
        **読み上げの名前は作品名にする。** VS Code は文字列の tooltip を行の読み上げの名前
        （aria-label）に使うので、置かないと URL が読まれる（2026-11-17、Mac の画面の自動テストで分かった）
      */
      item.accessibilityInformation = { label: node.work.title };
      return item;
    }
    if (node.type === "ownWorksHeader") {
      const item = new vscode.TreeItem(
        "未登録の自分の作品",
        // 出さないにした作品だけのときは開く中身が無い
        node.frames.length > 0
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.None
      );
      item.id = "ownWorks:header";
      // 出さないにした作品があるときだけ、右クリックに［非表示の作品の再表示］を出す
      item.contextValue = node.hiddenCount > 0 ? "ownWorksHeader-hasHidden" : "ownWorksHeader";
      item.iconPath = new vscode.ThemeIcon("inbox");
      item.description =
        `${node.frames.length}作品` +
        (node.hiddenCount > 0 ? `（出さない ${node.hiddenCount}）` : "");
      item.tooltip = new vscode.MarkdownString(
        [
          "**未登録の自分の作品**",
          "",
          "統合小説執筆環境ヘルパーが作品の管理画面で読んだ作品のうち、まだ登録していないものです。",
          "",
          // ブラウザ版では［バックアップ作成］を隠している（ダウンロードのフォルダーを見られない）
          processCommandsUsableHere()
            ? keysForHost("右クリックの［バックアップ作成］でサイトのバックアップの画面を開き、落としたファイルが届くと、そのまま取り込んで作品として登録します。")
            : keysForHost("サイトから落としたバックアップを、右クリックの［ファイル取込］で選ぶと作品として登録します。"),
          "ファイルを枠へドラッグして落としても取り込めます。",
        ].join("\n")
      );
      return item;
    }
    if (node.type === "ownWorkFrame") {
      const { entry } = node;
      const site = postingSiteInfo(entry.site).label;
      const item = new vscode.TreeItem(ownWorkLabel(entry), vscode.TreeItemCollapsibleState.None);
      item.id = `ownWork:${ownWorkKey(entry.site, entry.workId)}`;
      item.contextValue = "ownWorkFrame";
      item.iconPath = new vscode.ThemeIcon(node.waiting ? "loading~spin" : "cloud-download");
      item.description = `${site}${node.waiting ? "・バックアップ待ち" : ""}`;
      item.tooltip = new vscode.MarkdownString(
        [
          `**${ownWorkLabel(entry)}**`,
          "",
          `- サイト: ${site}`,
          `- 作品ID: ${entry.workId}`,
          `- 最後に届いた日時: ${entry.lastSeenAt}`,
          ...(node.waiting ? ["- バックアップが届くのを待っています（30分まで）"] : []),
        ].join("\n")
      );
      return item;
    }

    // **ステータスバーと同じ数え方にする。** 以前はここだけ純文字数で
    // 固定しており、総文字数を選んでいる作者には右下と一覧で違う数字が
    // 出続けていた（2026-08-21、作者の指摘）
    const mode = currentCountMode();
    const modeLabel = countModeLabel(mode);

    if (node.type === "library") {
      const item = new vscode.TreeItem(
        node.library.name,
        vscode.TreeItemCollapsibleState.Expanded
      );
      // 開閉はVS CodeがIDで覚える。作品（`work:`）の行と重ならない頭を付ける
      item.id = `library:${node.library.folderPath}`;
      item.contextValue = "library";
      item.iconPath = new vscode.ThemeIcon("library");
      // 置き場ぜんぶの印と最後に記録した日（モバイル版とそろえた。設計書6.97.7）
      const heading = this.libraryHeading(node);
      if (heading) item.description = heading;
      this.lastLibraryHeadings.set(node.library.folderPath, heading ?? "");
      item.tooltip = new vscode.MarkdownString(
        [
          `**${node.library.name}**`,
          "",
          `- 作品: ${node.works.length}作品`,
          "",
          "`" + node.library.folderPath + "`",
        ].join("\n")
      );
      return item;
    }

    if (node.type === "work") {
      const { work, stats } = node;
      // **作品名は省略して出す**（作者の裁定、2026-09-06）。全文はホバーに
      // 出しているので、確かめる場所は残っている。
      //
      // **印（同期・競合・読み込めない）は題の前に置く**（精査 R14、作者の
      // 裁定 2026-09-26）。行は後ろから切れるので、説明の後ろに添えた印は
      // 長い題に押し出されて読めなかった。字数は説明（後ろ）のまま
      // （`core/workRowLabel.ts`）
      const item = new vscode.TreeItem(
        workRowLabel(work.title, node.loadError ? ["⚠読み込めません"] : []),
        vscode.TreeItemCollapsibleState.Collapsed
      );
      // **行の id を作品で固定する。** id の無い行を VS Code は名前で覚えるので、
      // 印が名前に入った今は、印が増減するたびに別の行と見なして畳んでしまう
      // （章・メモの枝と同じく作品IDから作る。ほかの行と重ならない頭を付ける）
      item.id = `work:${work.id}`;
      // タイプを織り込む（設計書6.70.1）。右クリックの `when` はこれを見る。
      // 物語でない種類（エッセイ・歌詞）は後ろに種類も付く（6.109.7）
      item.contextValue = workTypeContextValue("work", node.format, node.kind);
      item.iconPath = new vscode.ThemeIcon("book");

      // 走査に失敗した作品は、字数の代わりに理由を出す。
      // 0字と表示すると「書いていない」と読めてしまう。印は名前の頭に
      // 出したので、説明は空にする（同じことを2度言わない）
      if (node.loadError) {
        item.iconPath = new vscode.ThemeIcon("warning");
        item.tooltip = new vscode.MarkdownString(
          [
            `**${work.title}**`,
            "",
            "フォルダーの中を読み込めませんでした。",
            "",
            `- 理由: ${node.loadError}`,
            "",
            `\`${work.folderPath}\``,
          ].join("\n")
        );
        return item;
      }
      // 控えに無い作品（設計書6.107）。数字が無いので、0字と出さずに待ちを伝える
      if (node.snapshot === "pending") {
        item.description = "読み込み中…";
        item.tooltip = new vscode.MarkdownString(
          [
            `**${work.title}**`,
            "",
            "いま作品の中を読み込んでいます。",
            "",
            `\`${work.folderPath}\``,
          ].join("\n")
        );
        return item;
      }
      // 未解決の競合は最優先で気づかせる。放置するとAI処理で原稿が壊れる
      // ——だから同期の印より前に置く
      const conflictMark =
        stats.conflictedCount > 0
          ? `⚠競合${stats.conflictedCount}件`
          : undefined;
      // GitHubとの差は「記録待ち2・送信待ち6」の形で短く出す（設計書5.5.17）。
      // 別の環境へ移る前に気づけるかどうかが分かれ目になる（設計書5.5.1）。
      // **数はその作品のぶんだけ**——書庫では置き場ぜんぶの数が全部の行に並ぶ
      const badge = this.syncBadge?.(work.id);
      const workMeasure = measureKindCounts(node.kind, stats.totals)?.detail;
      // 話数の重複・欠番（設計書5.4.5）。**走査が持っている話の並びから決める**
      // ——描画のたびにファイルを読まない。控えで描いた行（6.107）は並びを
      // まだ持たないので、印も出ない（走査が終われば描き直される）。
      // 同期・競合より後ろに置く：知らせるだけで、急ぎの手当てではないため
      const loaded = this.cache.get(work.id);
      const numberReport = loaded
        ? checkWorkEpisodeNumbers(loaded.episodes, node.format)
        : undefined;
      const numberMarks = numberReport
        ? workEpisodeNumberMarks(numberReport)
        : [];
      const marks = [conflictMark, badge, ...numberMarks];
      item.label = workRowLabel(work.title, marks);
      // 控えの値は**頭に「前回の値」と付ける**（設計書6.107）。行は後ろから
      // 切れるので、後ろに添えると長い作品名の行で読めなくなる
      const stale = node.snapshot === "stale";
      /*
        **完結・休載の作品だけ**、説明の後ろに小さく「完結」「休載」と添える
        （作者の指示 2026-11-01。休載は同じ日の判断で足した）。
        連載中は何も付けない（ほとんどの作品が連載中で、全部の行に字が並ぶとうるさい）。
        見るのは**作者が決めた印だけ**——サイトから届いた印は提案でしかないので、
        作者が「連載状態切替」で決めるまで一覧には出さない。台帳を読めない作品は印なし
      */
      const completion = this.posting.get(work.id)?.completion?.value;
      const statusLabel =
        completion !== undefined && completion !== "ongoing"
          ? workCompletionLabel(completion)
          : undefined;
      item.description = `${stale ? "（前回の値）" : ""}${
        stats.fileCount
      }ファイル / ${modeLabel}${formatCount(pickCount(stats.totals, mode))}字${
        statusLabel ? `・${statusLabel}` : ""
      }`;
      item.tooltip = new vscode.MarkdownString(
        [
          `**${work.title}**`,
          "",
          stale
            ? "_前回開いたときの値です。いま読み直しており、終われば差し替わります。_\n"
            : null,
          // 題の前の［］が何かを、ここで言う（印は短くしか書けない）
          marks.some((mark) => mark)
            ? "_題の前の［］は、同期・競合・話数の重複や欠番など、対応が必要なものの印です（内訳は下）。_\n"
            : null,
          `- 純文字数: ${formatCount(stats.totals.net)} 字`,
          `- 総文字数: ${formatCount(stats.totals.gross)} 字`,
          `- 原稿用紙換算: 約 ${formatCount(
            toManuscriptPages(stats.totals.manuscriptLines)
          )} 枚`,
          `- ファイル数: ${stats.fileCount}`,
          ...(statusLabel ? [`- 連載の状態: ${statusLabel}（作者が決めた印）`] : []),
          // 種類ごとの目安（台本の分数・エッセイの読了時間。設計書6.109）
          ...(workMeasure ? [`- ${workMeasure}`] : []),
          ...(this.syncTooltip?.(work.id) ?? []),
          ...(numberReport ? describeWorkEpisodeNumbers(numberReport) : []),
          stats.conflictedCount > 0
            ? `\n**どちらの文を残すか決まっていない話が ${stats.conflictedCount} 件あります。**\n` +
              "これらは文字数に含めていません。残す文を選んでから、執筆・AIの処理を行ってください。"
            : null,
          "",
          `\`${work.folderPath}\``,
        ]
          .filter((line) => line !== null)
          .join("\n")
      );
      return item;
    }

    if (node.type === "chapter") {
      // 開始の話が見つからない章も、黙って消さずに出す（設計書6.66.1）。
      // 名前のうしろに理由を書き、作者が直せるようにする
      const label = node.missingStart
        ? `${node.chapter.name}（開始の話が見つかりません）`
        : node.chapter.name;
      const item = new vscode.TreeItem(
        label,
        vscode.TreeItemCollapsibleState.Collapsed
      );
      item.contextValue = workTypeContextValue("chapter", node.format, node.kind);
      // **IDに名前を入れない。** 折りたたみの開閉はVS CodeがIDで
      // 覚えるので、名前から作ると改名のたびに開き直しになる（6.66.3）
      item.id = chapterNodeId(node.work.id, node.chapter.startEpisodePath);
      item.iconPath = new vscode.ThemeIcon(
        node.missingStart ? "warning" : "folder"
      );
      item.description = node.missingStart
        ? node.chapter.startEpisodePath
        : formatChapterRange(node.episodes, node.format);
      item.tooltip = new vscode.MarkdownString(
        [
          `**${node.chapter.name}**`,
          "",
          `- 開始の話: ${node.chapter.startEpisodePath}`,
          node.missingStart
            ? "\n開始の話が見つかりません。話の名前が変わったか、削除されています。" +
              "\n章を外すか、いまの話から章を始め直してください（話は消えません）。"
            : `- ${formatChapterRange(node.episodes, node.format)}`,
        ].join("\n")
      );
      return item;
    }

    if (node.type === "memoFolder") {
      // 件数は名前の中に出す。**行の右側（description）は空けておく**
      // ——話の行では文字数が出る場所で、そこに件数が並ぶと数字を読み違える
      const item = new vscode.TreeItem(
        `メモ（${node.memos.length}件）`,
        vscode.TreeItemCollapsibleState.Collapsed
      );
      item.contextValue = workTypeContextValue("memoFolder", node.format);
      // 開閉はVS CodeがIDで覚える。作品ごとに1つしか無いので作品IDで足りる
      item.id = `${node.work.id}:memo`;
      item.iconPath = new vscode.ThemeIcon("note");
      item.tooltip = new vscode.MarkdownString(
        [
          "**メモ**",
          "",
          "この作品のためのメモです。",
          "話数・文字数・あらすじ・投稿・校正のどれにも入りません。",
          "",
          keysForHost("右クリックの「メモ追加」から増やせます。"),
        ].join("\n")
      );
      return item;
    }

    if (node.type === "memoFile") {
      const item = new vscode.TreeItem(
        node.memo.title,
        vscode.TreeItemCollapsibleState.None
      );
      item.contextValue = workTypeContextValue("memoFile", node.format);
      // 話の行と同じ理由で、作品とファイルから決まる id を付ける（0.102.8）
      item.id = `memoFile:${node.work.id}:${node.memo.filePath}`;
      item.resourceUri = toUri(node.memo.filePath);
      item.iconPath = new vscode.ThemeIcon("note");
      /*
        **原稿エディタでは開かない**（設計書6.71）。

        話の行は原稿エディタ（6.25）へ渡しているが、メモは原稿ではない。
        用語の色分けもルビも要らない書き散らしの場なので、
        いつものMarkdownの画面で開く。
      */
      item.command = {
        command: "vscode.open",
        title: "メモを開く",
        arguments: [toUri(node.memo.filePath)],
      };
      item.tooltip = new vscode.MarkdownString(
        [`**${node.memo.title}**`, "", `\`${node.memo.filePath}\``].join("\n")
      );
      return item;
    }

    // episode
    const ep = node.episode;
    const item = new vscode.TreeItem(
      ep.fileName,
      vscode.TreeItemCollapsibleState.None
    );
    item.contextValue = workTypeContextValue("episode", node.format, node.kind);
    /*
      **行の id を作品と話のファイルで固定する**（0.102.8）。id の無い行を VS Code は
      「親の行・何番目か・名前」で覚えるので、話を挿入・削除して並びがずれたり、
      題の付け直しで名前が変わったりすると、同じ話が別の行として扱われる。
      ただし**これだけでは描き直しの隙間は閉じない**——隙間のあいだは id があっても
      行が渡らない（`redrawIfChanged` と `views/treeCommandNode.ts` の説明）。
      頭の `episode:` は、作品（`work:`）・章・メモの枝の id と重ならないため
    */
    item.id = `episode:${node.work.id}:${ep.filePath}`;
    item.resourceUri = toUri(ep.filePath);
    /*
      **本文は原稿エディタ（横書き）で開く**（作者の指示、2026-08-29）。

      これまでは `vscode.open` で素のエディタへ渡していたが、VS Code 1.131 の
      Markdown編集画面では用語の色分けもルビも右クリックの設定資料も効かない
      （設計書6.25）。書くための画面を持っているのに、一覧から開くと
      そちらへ行かないのでは、作者は毎回「エディターを再度開く」を通ることになる。

      **縦書きではなく横書きを既定にする。** 縦書きは画面の中のボタンと
      「エディターを再度開く」から選べる。ここで決め打つのは話（本文）だけで、
      プロット・あらすじ・設定資料は素のエディタのままである（この行は
      episode の枝にしかない）。

      **例外は台本**（設計書6.70・6.109）。台本は縦書きで組むのが普通なので、
      向きの既定を `manuscriptViewTypeFor` に決めさせる（開く場所ごとに
      違う既定を持たない）。**作者がその作品で選んだ画面があれば、受けた側
      （`novelai.openEpisode`）がそちらを使う**（設計書6.25.5）。

      **`vscode.openWith` を直に書かない**（作者の裁定、2026-10-03。設計書6.25.11）。
      同じ話が別の入口（縦と横）や別の列で開いていると、VS Code は2枚目を作る。
      `novelai.openEpisode` が共通の口を通し、タブがあればそのタブを前に出す。
      ここで渡す入口は「タブが無いとき」の既定である。
    */
    item.command = {
      command: "novelai.openEpisode",
      title: "開く",
      arguments: [toUri(ep.filePath), manuscriptViewTypeFor(node.kind)],
    };

    const chapterLabel = formatChapterLabel(ep, node.format);
    const episodeMeasure = measureKindCounts(node.kind, ep.counts)?.detail;
    const title = episodeTitle(ep, chapterLabel);
    // まだ出していないサイト（設計書6.68.2）。対象サイトを1つも登録して
    // いない作品では空になる＝印も出ない
    const unposted = this.unpostedSitesFor(node.work, ep);

    // 話数を先頭に出す。タイトルが長くても話数と文字数が隠れないようにするため。
    // label（太字側）は短く保ち、可変長のタイトルは description に置く。
    //
    // **創作メモ集では、番号の無いファイルは題名がそのまま見出しになる**
    // （設計書6.70）。メモに番号は要らない
    item.label = episodeListLabel(ep, chapterLabel, node.format);
    // タイトルの無い話でファイル名を出さないのは、行ごとに形が変わって
    // 一覧が読みにくくなるためである。話数はlabelに出ており、
    // ファイル名はホバーで確かめられる
    item.description = [
      title,
      // 合本は1ファイルに全話が入っている。何話ぶんかが分からないと、
      // 巨大な1話に見えてしまう。
      //
      // **2話以上のときだけ出す。** 投稿サイトのダウンロードには、
      // 1話ずつ別ファイルなのに区切り行（「エピソードN開始」）が
      // 入っている形がある。そこに「1話ぶん」と出しても何も伝わらず、
      // **同じ一覧の中で行の形だけが変わって読みにくい**
      // （2026-08-21、作者が実機で気づいた）
      isCollectedFile(ep.collectedCount) ? `${ep.collectedCount}話分` : null,
      `${modeLabel}${formatCount(pickCount(ep.counts, mode))}字`,
      // **残っているシーンメモ**（設計書6.40.5）。0件なら出さない
      // ——無いものの印で行の形が変わると、一覧が読みにくくなる
      ep.memoBadge ? ep.memoBadge : null,
      // **未投稿のサイト数**（設計書6.68.2）。0件なら出さない。
      // どのサイトが遅れているかはホバーで読む（印は短くしか書けない）
      unposted.length > 0 ? `未投稿${unposted.length}` : null,
    ]
      .filter((part): part is string => part !== null)
      .join("　");

    if (ep.hasConflictMarkers) {
      // 競合を含むファイルは、話数や文字数より先にそれを伝える
      item.iconPath = new vscode.ThemeIcon(
        "warning",
        new vscode.ThemeColor("problemsWarningIcon.foreground")
      );
      item.description = "⚠ 残す文が決まっていません（文字数は未集計）";
    } else if (ep.isInitialName && !ep.metaTitle) {
      item.iconPath = new vscode.ThemeIcon("circle-outline");
    } else if (ep.chapterHint?.status === "inferred") {
      // **補った話数は印を変える**（設計書6.2）。規則で読んだ話と同じ印だと、
      // ホバーを開くまで補ったことに気づけない
      item.iconPath = new vscode.ThemeIcon("info");
    } else if (ep.kind === "不明" && node.format !== "memo") {
      // **創作メモ集では「？」を出さない**（設計書6.70）。番号を持たない
      // ファイルが普通なので、印を付けると全部のメモが不備に見える
      item.iconPath = new vscode.ThemeIcon("question");
    } else {
      item.iconPath = new vscode.ThemeIcon("file-text");
    }

    // サイト記載の文字数と計測値がずれていれば警告を出す
    let mismatchNote: string | null = null;
    if (ep.declaredCharCount !== null) {
      const diffNet = ep.counts.net - ep.declaredCharCount;
      const diffGross = ep.counts.gross - ep.declaredCharCount;
      const closest = Math.abs(diffNet) <= Math.abs(diffGross) ? "純" : "総";
      const diff = Math.abs(diffNet) <= Math.abs(diffGross) ? diffNet : diffGross;
      if (diff !== 0) {
        mismatchNote = `記載 ${formatCount(
          ep.declaredCharCount
        )}字 との差: ${diff > 0 ? "+" : ""}${formatCount(diff)}（${closest}文字数比）`;
      } else {
        mismatchNote = `記載 ${formatCount(
          ep.declaredCharCount
        )}字 と一致（${closest}文字数）`;
      }
    }

    // あらすじはJSONにしか無く、読む場所が無かった。
    // その話にカーソルを置いたときが、いちばん自然に読める場所である
    const synopsis = this.synopsisFor(node.work, ep);

    item.tooltip = new vscode.MarkdownString(
      [
        `**${
          ep.metaTitle ??
          ([chapterLabel, title].filter((part) => part).join("　") ||
            ep.fileName)
        }**`,
        "",
        synopsis ? `${synopsis}\n` : null,
        // 一覧からファイル名を外したので、ホバーでは必ず出す
        `- ファイル: ${ep.fileName}`,
        `- 種別: ${ep.kind}`,
        // **創作メモ集で「判定不能」と書かない**（設計書6.70）。
        // 番号を振らないのが普通で、直すべき不備ではない
        chapterLabel
          ? `- 話数: ${chapterLabel}`
          : node.format === "memo"
            ? null
            : "- 話数: 判定不能",
        // **補った話数は、規則で読んだものと見分けられるように出す**
        // （設計書6.2）。どこから読んだかが分かれば、違っていたときに
        // ファイル名を直せばよいと分かる
        describeChapterHint(ep.chapterHint),
        isCollectedFile(ep.collectedCount)
          ? `- 全話が1ファイルに入っています（${ep.collectedCount}話分）。話ごとに分けて扱います`
          : null,
        `- 純文字数: ${formatCount(ep.counts.net)} 字`,
        `- 総文字数: ${formatCount(ep.counts.gross)} 字`,
        `- 段落数: ${ep.counts.paragraphs}`,
        // 種類ごとの目安（台本の分数・エッセイの読了時間。設計書6.109）
        episodeMeasure ? `- ${episodeMeasure}` : null,
        // **どのサイトが遅れているかを、ここで読めるようにする**（6.68.2）
        unposted.length > 0
          ? `- まだ出していないサイト: ${postingSiteLabels(unposted)}`
          : null,
        ep.hasMetadata ? "- 投稿サイト形式のヘッダーを検出（本文のみ計測）" : null,
        mismatchNote ? `- ${mismatchNote}` : null,
        ep.metaUpdatedAt ? `- 更新日時: ${ep.metaUpdatedAt}` : null,
        ep.isInitialName && !ep.metaTitle
          ? "\n_ファイル名が初期状態です（サブタイトル未設定）_"
          : null,
      ]
        .filter((l) => l !== null)
        .join("\n")
    );

    return item;
  }

  async getChildren(node?: TreeNode): Promise<TreeNode[]> {
    if (!node) {
      const works = this.registry.list();
      /*
        **裏の走査で組み上がった行があれば、それを返す**（設計書6.107）。
        控えを出したあと、走査が終わって描き直しを求めた回である。
        作品を読み直さない（読み終えたばかりなので）。
      */
      const warmed = this.warmedRoot;
      if (warmed) {
        this.warmedRoot = undefined;
        return this.withOwnWorks(this.rememberRoot(warmed), works);
      }
      /*
        **控えがあれば、走査を待たずに出す**（設計書6.107）。ノートPCでは
        走査が終わるまで14〜105秒、1行も出なかった。走査は裏で回し、
        終わったら描き直しを求めて差し替える。

        **控えの回にも「未登録の自分の作品」を出す**（2026-11-01、作者の実機で枠が出なかった）。
        0.119.0 までは「台帳を読むと急いで出す意味が無くなる」として控えの回に出さず、
        走査が終わった回（上の `warmed`）だけで出していた。裏の走査が長引く・終わらない作品が
        1つでもあると、枠がいつまでも出ない。登録済みかを見るのに要るのは各作品の投稿状態
        （小さな JSON）だけで、原稿の走査より桁違いに軽い
      */
      const quick = await this.renderFromSnapshot(works);
      if (quick) {
        return this.withOwnWorks(this.rememberRoot(quick), works);
      }
      /*
        **走査のあいだ、案内を「読み込んでいます」に差し替える**（設計書6.1.2）。

        `getChildren` は全作品を読み終えるまで返らず、そのあいだツリーは
        空なので、VS Code は `viewsWelcome`（「まだ作品が登録されていません」＋
        登録ボタン4つ）を出す。**16作品の環境では34秒ものあいだ、登録済みの
        作品があるのに「登録されていません」と出ていた**（2026-09-21、
        作者のノートPCの計測）。作者から見れば作品が消えたのと同じである。

        **0件なら知らせない。** そのときは従来の案内がそのまま正しい。
      */
      const scanning = works.length > 0;
      if (scanning) this.noteLoading(true, works.length);
      try {
        const nodes = await this.scanAll(works);
        this.finishScan(nodes);
        return this.withOwnWorks(this.rememberRoot(await this.arrange(nodes)), works);
      } finally {
        // **途中で失敗しても印を落とす。** 落とし忘れると、
        // 作品が0件になったあとも「読み込んでいます」が出たままになる
        if (scanning) this.noteLoading(false, works.length);
      }
    }

    if (node.type === "library") return node.works;
    if (node.type === "ownWorksHeader") return node.frames;
    if (node.type === "otherMachineWorksHeader") {
      // 確かめている間は、行の代わりに1行だけ（この機械の作品の行は先に出ていて押せる）
      return node.checking ? [new MessageNode(OTHER_MACHINE_CHECKING_TEXT)] : node.works;
    }
    if (
      node.type === "ownWorkFrame" ||
      node.type === "guideAction" ||
      node.type === "otherMachineWork"
    ) {
      return [];
    }

    if (node.type === "work") {
      // 走査に失敗していれば、開いたときに理由を出す。
      // 「本文ファイルがありません」と出すと、原因を取り違える
      if (node.loadError) {
        return [new MessageNode(`⚠ 読み込めません: ${node.loadError}`)];
      }
      let result;
      try {
        result = await this.load(node.work);
      } catch (error) {
        return [
          new MessageNode(
            `⚠ 読み込めません: ${
              error instanceof Error ? error.message : String(error)
            }`
          ),
        ];
      }
      const format = await this.formatOf(node.work);
      const kind = resolveWorkKind(result.configuredKind, format);
      // メモの枝は話の後ろに置く（設計書6.71）。**原稿より前に来ない**
      const memos = await this.memoNodes(node.work, format);

      if (result.episodes.length === 0) {
        // 本文はまだ無くても、メモだけ書き始めている作品はある
        return [
          new MessageNode("本文ファイルがありません（txt / md）"),
          ...memos,
        ];
      }
      await this.loadSynopses(node.work);
      await this.loadPosting(node.work);

      /*
        章の台帳を読む（設計書6.66.3）。

        **読めなくても話は出す。** 章はまとめ方であって、話そのものでは
        ない。台帳が壊れているからといって作品が空に見えるのでは、
        作者は何が起きたのか分からない。理由を1行足したうえで、
        いままでどおりの並び（章なし）を出す。
      */
      let chapters: Chapter[];
      try {
        chapters = await this.loadChapters(node.work);
      } catch (error) {
        return [
          new MessageNode(
            `⚠ 章立てを読み込めません: ${
              error instanceof Error ? error.message : String(error)
            }`
          ),
          ...result.episodes.map((e) => new EpisodeNode(node.work, e, format, kind)),
          ...memos,
        ];
      }

      // 章が1つも無ければ、いままでどおり作品の直下に話を並べる
      if (chapters.length === 0) {
        return [
          ...result.episodes.map((e) => new EpisodeNode(node.work, e, format, kind)),
          ...memos,
        ];
      }

      const grouped = groupEpisodesByChapter(
        result.episodes,
        chapters,
        node.work.folderPath
      );
      return [
        // 最初の章より前の話は、章ノードより前に並べる（6.66.1）
        ...grouped.ungrouped.map((e) => new EpisodeNode(node.work, e, format, kind)),
        ...grouped.groups.map(
          (group) =>
            new ChapterNode(
              node.work,
              group.chapter,
              group.episodes,
              group.missingStart,
              format,
              kind
            )
        ),
        ...memos,
      ];
    }

    if (node.type === "chapter") {
      return node.episodes.map(
        (e) => new EpisodeNode(node.work, e, node.format, node.kind)
      );
    }

    if (node.type === "memoFolder") {
      return node.memos.map(
        (memo) => new MemoFileNode(node.work, memo, node.format)
      );
    }

    return [];
  }

  /**
   * 全作品の走査が終わったときの後始末。
   *
   * **初回の描画が終わったことを、1回だけ知らせる**（設計書6.107）。
   * 作品ごとの走査が終わってノードが揃った時点が「作品一覧が出るまで」に
   * 当たる。控えを先に出した起動でも、この合図は**走査が終わった時点**で
   * 来る——控えで描いた時刻は `onSnapshotRender` で別に知らせる。整備
   * （`maintenanceTrigger`）はこの合図で起きるので、控えで描いただけでは
   * 起きない（走査と取り合わないため）。
   *
   * **計測のために一覧を壊さない。** 知らせ先が落ちても、
   * 起動の数字が1行残らないだけで、作品一覧は出す。
   */
  private finishScan(nodes: readonly TreeNode[]): void {
    if (!this.firstRenderNotified) {
      this.firstRenderNotified = true;
      try {
        // **走査の内訳も一緒に渡す**（設計書6.107）。一覧が出るまでの
        // 時間のうち、読みと数え・解析がどれだけを占めたかが分かる
        this.onFirstRender?.(summarizeScanTimings(this.scanTimings));
      } catch {
        // 知らせ先（extension.ts）で記録済み。ここでは一覧を優先する
      }
      this.scanTimings = [];
    }
    this.saveSnapshot(nodes);
  }

  /**
   * 控えから一覧を組む（起動で1回だけ。設計書6.107）。
   *
   * 使えないとき（保管庫が無い・控えが空か壊れている・登録簿の作品に
   * 1つも当たらない・もう走査で描いた）は `undefined` を返し、呼び手は
   * これまでどおり走査を待つ。
   *
   * **並びと顔ぶれは登録簿に従う。** 控えにだけある作品（解除した作品）は
   * 出さず、控えに無い作品は「読み込み中」の行で出す。
   */
  private async renderFromSnapshot(
    works: readonly WorkEntry[]
  ): Promise<TreeNode[] | undefined> {
    const store = this.snapshotOptions.snapshot;
    if (!store || this.snapshotTried || this.firstRenderNotified) return undefined;
    this.snapshotTried = true;
    if (works.length === 0) return undefined;

    const snapshot = readWorkListSnapshot(store);
    let shown = 0;
    const rows = works.map((work) => {
      const entry = snapshotEntryFor(work, snapshot);
      if (!entry) {
        return new WorkNode(
          work,
          { fileCount: 0, totals: emptyCounts(), conflictedCount: 0 },
          undefined,
          undefined,
          undefined,
          "pending"
        );
      }
      shown += 1;
      return new WorkNode(
        work,
        {
          fileCount: entry.fileCount,
          totals: { ...entry.totals },
          conflictedCount: entry.conflictedCount,
          ...(entry.lastEditedAt !== undefined ? { lastEditedAt: entry.lastEditedAt } : {}),
        },
        undefined,
        entry.format,
        // 種類は控えたときに決めたもの（設定ファイルを読み直さない。6.109）
        entry.kind,
        "stale"
      );
    });
    // 1件も当たらなければ、「読み込み中」だけが並ぶ一覧になる。
    // それなら走査を待つ従来の出し方（「N作品を読み込み中」の案内）のほうが分かる
    if (shown === 0) return undefined;

    // 書庫の段を挟む（走査の行と同じ分け方。`stat` だけで、作品は読まない）
    const nodes = await this.arrange(rows);
    try {
      this.snapshotOptions.onSnapshotRender?.(shown, works.length);
    } catch {
      // 計測のために一覧を壊さない（onFirstRender と同じ扱い）
    }
    void this.warmUp(works);
    return nodes;
  }

  /**
   * 控えを出したあと、裏で全作品を走査する（設計書6.107）。
   *
   * 走査のあいだは「読み込み中」の印を立てる（行は出ているが、数字が
   * 古いことを一覧の見出しでも伝える）。終わったら行を `warmedRoot` に
   * 置いて描き直しを求める——VS Code が呼び直した `getChildren` が
   * それを返す。
   */
  private async warmUp(works: readonly WorkEntry[]): Promise<void> {
    const generation = this.rootGeneration;
    this.noteLoading(true, works.length);
    try {
      const nodes = await this.scanAll(works);
      this.finishScan(nodes);
      // 走査のあいだに作品が増減・解除されたら、この行は使わない
      // （`refresh()` が描き直しを求めており、次の描画で走査し直す）
      const arranged = await this.arrange(nodes);
      if (generation === this.rootGeneration) this.warmedRoot = arranged;
    } finally {
      this.noteLoading(false, works.length);
      /*
        **ここは丸ごと描き直す**（0.105.2 で残した）。控えの行と走査の行は
        別のオブジェクトで、差し替えそのものが目的だから（行ごとに撃つと、
        控えの「前回の値」の行が残る）。起動で1回だけ起き、行の名前から
        「前回の値」が消えるので、画面の自動テストの `waitTreeSettled` でも待てる
      */
      this._onDidChangeTreeData.fire();
    }
  }

  /**
   * 走査の結果を控えに書く（設計書6.107）。
   *
   * **読めなかった作品は控えない**（次の起動で「読み込み中」の行になる。
   * 理由の文は走査のたびに変わりうるので、古い理由を出さない）。
   * **中身が前回書いたものと同じなら書かない**——同期の印が変わるたびに
   * 一覧は描き直されるので、そのたびに保管庫へ書くことになる。
   * 書けなくても一覧は止めない（次の起動が走査を待つだけ）。
   */
  private saveSnapshot(nodes: readonly TreeNode[]): void {
    const store = this.snapshotOptions.snapshot;
    if (!store) return;
    const entries: WorkListSnapshotEntry[] = [];
    for (const node of workRowsOf(nodes)) {
      if (node.loadError || node.snapshot) continue;
      entries.push({
        id: node.work.id,
        folderPath: node.work.folderPath,
        fileCount: node.stats.fileCount,
        totals: { ...node.stats.totals },
        conflictedCount: node.stats.conflictedCount,
        ...(node.format ? { format: node.format } : {}),
        ...(node.kind ? { kind: node.kind } : {}),
        ...(node.stats.lastEditedAt !== undefined
          ? { lastEditedAt: node.stats.lastEditedAt }
          : {}),
      });
    }
    const key = JSON.stringify(entries);
    if (key === this.lastSavedSnapshot) return;
    this.lastSavedSnapshot = key;
    try {
      void Promise.resolve(
        store.update(
          WORK_LIST_SNAPSHOT_KEY,
          buildWorkListSnapshot(entries, new Date().toISOString())
        )
      ).catch(() => {
        // 書けなければ、次の起動は走査を待つだけ。もう一度書けるよう印を戻す
        this.lastSavedSnapshot = undefined;
      });
    } catch {
      this.lastSavedSnapshot = undefined;
    }
  }

  /**
   * メモの枝（0件なら空）。
   *
   * **読めなくても一覧は出す。** メモは原稿ではないので、置き場を読めない
   * ことで作品が空に見えてはいけない（枝が出ないだけで済ませる）。
   */
  private async memoNodes(
    work: WorkEntry,
    format?: WorkFormatKey
  ): Promise<MemoFolderNode[]> {
    let memos = this.memos.get(work.id);
    if (!memos) {
      try {
        memos = await listWorkMemos(work);
      } catch {
        memos = [];
      }
      this.memos.set(work.id, memos);
    }
    return memos.length > 0 ? [new MemoFolderNode(work, memos, format)] : [];
  }

  /**
   * 作品のタイプ（設計書6.70）。**読めなくても一覧は出す。**
   *
   * プロットが壊れている・まだ無い作品では「決めていない」扱いになり、
   * いままでどおり全部の操作が右クリックに出る（隠しすぎない）。
   */
  private async formatOf(work: WorkEntry): Promise<WorkFormatKey | undefined> {
    try {
      return await readWorkFormat(work);
    } catch {
      return undefined;
    }
  }

  /**
   * 章の台帳を読み込む（作品ごとに1回）。
   *
   * **描画のたびに読まない。** 章ノードは話の数だけ描き直されるので、
   * そのたびにJSONを読むと1回の描画で何度もファイルを開くことになる
   * （あらすじ・作品の形式と同じ扱い）。
   */
  private async loadChapters(work: WorkEntry): Promise<Chapter[]> {
    const cached = this.chapters.get(work.id);
    if (cached) return cached;
    // **失敗は覚えない。** 作者がJSONを直したら、開き直すだけで
    // 読めるようになってほしい（あらすじと違い、章は一覧の形を変える）
    const set = await new ChapterStore(work).load();
    this.chapters.set(work.id, set.chapters);
    return set.chapters;
  }

  /**
   * 投稿状態を読み込む（作品ごとに1回）。**読めなくても一覧は出す。**
   *
   * 章と違って一覧の形を変えるものではなく、行に印を足すだけなので、
   * 台帳が壊れていることは印が出ないことで足りる（理由はキットを
   * 実行したときに出る）。
   */
  private async loadPosting(work: WorkEntry): Promise<void> {
    if (this.posting.has(work.id)) return;
    let ledger = emptyPostingLedger();
    try {
      ledger = await new PostingStore(work).load();
    } catch {
      // 読めない台帳は「サイト未登録」と同じ扱い。印が出ないだけ
    }
    this.posting.set(work.id, ledger);
  }

  /**
   * その話で、まだ出していないサイト。
   *
   * **対象サイトを1つも登録していない作品では常に空**（＝印を出さない）。
   * 投稿キットを使わない作者の一覧に「未投稿」が全話ぶん並ばないようにする。
   */
  private unpostedSitesFor(work: WorkEntry, episode: EpisodeFile) {
    const ledger = this.posting.get(work.id);
    if (!ledger || ledger.sites.length === 0) return [];
    return unpostedSites(
      ledger,
      episodePathFor(work.folderPath, episode.filePath)
    );
  }

  /**
   * あらすじを読み込む。読めなくても一覧は出す。
   *
   * ホバーに添えるだけの情報なので、失敗しても作品一覧を止めない。
   */
  private async loadSynopses(work: WorkEntry): Promise<void> {
    if (this.synopses.has(work.id)) return;
    const byKey = new Map<string, string>();
    try {
      const set = await new SynopsisStore(work).load();
      for (const episode of set.episodes) {
        byKey.set(
          synopsisKey(episode.fileName, episode.chapter),
          episode.synopsis
        );
      }
    } catch {
      // 壊れていても一覧は出す。理由は生成時に知らせている
    }
    this.synopses.set(work.id, byKey);
  }

  /** その話のあらすじ。無ければ undefined */
  private synopsisFor(work: WorkEntry, episode: EpisodeFile): string | undefined {
    const byKey = this.synopses.get(work.id);
    if (!byKey) return undefined;
    // 合本は1ファイルに複数話が入るので、話数だけでは引けない
    return byKey.get(synopsisKey(episode.fileName, episode.chapterStart));
  }

  /**
   * 走査中であることを外へ知らせる（設計書6.1.2）。
   *
   * **走っている数を数える。** 描き直しが重なると `getChildren(undefined)`
   * は前のものが返る前にもう一度呼ばれる。数えずに付け外しすると、
   * あとから始まったほうが終わった時点で印が落ちてしまう。
   *
   * **知らせ先が落ちても一覧は出す**（`onFirstRender` と同じ扱い）。
   * 案内文が切り替わらないだけで、作品は並ぶ。
   */
  private noteLoading(loading: boolean, count: number): void {
    const before = this.scanningCount;
    this.scanningCount = Math.max(0, before + (loading ? 1 : -1));
    // 0↔1 をまたいだときだけ知らせる（true→false が1回ずつになる）
    if ((before === 0) === (this.scanningCount === 0)) return;
    try {
      this.onLoadingChanged?.(this.scanningCount > 0, count);
    } catch {
      // 知らせ先（extension.ts）で記録済み。ここでは一覧を優先する
    }
  }

  /**
   * 作品一覧の走査を**同時に4つまで**でまとめて行う（設計書6.1.2）。
   *
   * 以前は作品を1件ずつ順番に `await` していた。`scanWork` は
   * `vscode.workspace.fs` でファイルを1つずつ読むので、**待ち時間が
   * 作品の数だけ積み上がる**——作者のノートPC（16作品・573ファイル）では
   * 一覧が出るまで **17秒** かかっていた（2026-09-21の計測）。
   *
   * **並びは登録簿の順のまま返す。** 先に終わった作品から詰めると、
   * 一覧の並びが起動のたびに変わってしまう。
   *
   * **同時に走らせる数は4**。多くすれば速くなるとは限らない——読み先が
   * OneDrive やネットワークドライブのとき、要求を増やすと相手側で
   * 詰まる。**走査そのもの（`core/scanner.ts`）は触っていない**ので、
   * 増やすかどうかは次の計測を見てから決める。
   */
  private async scanAll(works: readonly WorkEntry[]): Promise<WorkNode[]> {
    const nodes: WorkNode[] = new Array<WorkNode>(works.length);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next++;
        if (index >= works.length) return;
        const w = works[index];
        /*
          **1件の失敗で一覧全体を消さない。**

          以前はここで `await` した走査が1つでも失敗すると、`getChildren`
          ごと失敗し、**登録済みの作品が1件も出ない**（VS Codeは空の
          ツリーと見なして「まだ作品が登録されていません」を出す）。
          登録は済んでいるのに何も出ない、という原因の分からない
          見え方になっていた（2026-08-22、作者のブラウザ版で発生）。

          **並列にしても同じ。** `Promise.all` は1件の拒否で全体を捨てる
          ので、失敗はここで受け止めてノードに変える。
        */
        try {
          const result = await this.load(w);
          // タイプは右クリックの絞り込みに要る（設計書6.70.1）。
          // 読み取り自体は `workFormatStore` が作品ごとに覚えているので、
          // 一覧を描き直すたびにプロットを読み直すことにはならない
          const format = await this.formatOf(w);
          nodes[index] = new WorkNode(
            w,
            result.stats,
            undefined,
            format,
            // 種類は走査が読んだ設定ファイルから決める（読み直さない。6.109）
            resolveWorkKind(result.configuredKind, format)
          );
        } catch (error) {
          nodes[index] = new WorkNode(
            w,
            { fileCount: 0, totals: emptyCounts(), conflictedCount: 0 },
            error instanceof Error ? error.message : String(error)
          );
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(SCAN_CONCURRENCY, works.length) }, () =>
        worker()
      )
    );
    /*
      作品の行の「完結」の印に要る投稿状態を読む（作者の指示 2026-11-01）。行は畳んだまま
      描かれるので、話の行を開くまで待つと印が出ない。**走査の4件の枠の外で読む**——
      枠の中で待つと、次の作品の走査の始まりが台帳の読み込みのぶん遅れる。
      読めない台帳は印なし（`loadPosting` が受け止める。一覧は止めない）
    */
    await Promise.all(works.map((w) => this.loadPosting(w)));
    return nodes;
  }

  private load(work: WorkEntry): Promise<LoadedWork> {
    const cached = this.cache.get(work.id);
    if (cached) return Promise.resolve(cached);
    // 同じ作品の走査が走っていれば、それを待つ（控えの行を開いたとき。6.107）
    const running = this.inflight.get(work.id);
    if (running) return running;
    const scan = this.scanAndCache(work);
    this.inflight.set(work.id, scan);
    // `refresh()` のあとに始まった走査の札を消さない（同じものだけ外す）
    const clear = (): void => {
      if (this.inflight.get(work.id) === scan) this.inflight.delete(work.id);
    };
    scan.then(clear, clear);
    return scan;
  }

  private async scanAndCache(work: WorkEntry): Promise<LoadedWork> {
    const epoch = this.dropEpochOf(work.id);
    // 走査を**始めた時点で**場所を控える。走っている最中に場所が変わっても、
    // `refreshRoot` が食い違いに気づいて捨てられるように
    this.scannedFolders.set(work.id, work.folderPath);
    const result = await scanWork(work);
    // **初回の描画までに走ったものだけ控える**（設計書6.107）。
    // キャッシュに載せないのは、計測が走査1回ごとの値だからである
    if (!this.firstRenderNotified) this.scanTimings.push(result.timing);
    const value: LoadedWork = {
      episodes: result.episodes,
      stats: result.stats,
      configuredKind: result.configuredKind,
      unreadableFolders: result.unreadableFolders ?? [],
    };
    /*
      **走っているあいだに捨てられた走査は、控えに書き戻さない**（0.105.2）。
      捨てる（`dropWork`・丸ごとの `refresh()`）のは、その作品の中身や場所が
      変わったからである。走っている走査そのものは止められないので、書き戻すと
      古い場所・古い中身の数字が控えに残り、次の描き直しがそれを出す。
      待っていた呼び手には結果を返す（その呼び手の描画は、どのみち描き直される）
    */
    if (this.dropEpochOf(work.id) === epoch) this.cache.set(work.id, value);
    this._onDidLoadWork.fire(work.id);
    return value;
  }

  /** 作品ごとに、控えを捨てた回数（丸ごと捨てた回数と合わせて1つの印にする） */
  private dropEpochs = new Map<string, number>();
  private dropAllEpoch = 0;

  private dropEpochOf(workId: string): string {
    return `${this.dropAllEpoch}:${this.dropEpochs.get(workId) ?? 0}`;
  }

  /**
   * 走査で分かった、設定ファイルに書かれた種類（設計書6.109.7）。
   * **まだ読んでいない作品と、書かれていない作品は undefined**——
   * どちらも「隠さない」側に倒れる（書かれていなければ小説か台本で、
   * どちらも物語である）。
   */
  scannedKindOf(workId: string): WorkKindKey | undefined {
    return this.cache.get(workId)?.configuredKind;
  }

  /** 走査済みの話数情報を返す（コマンド側から利用） */
  async getEpisodes(work: WorkEntry): Promise<EpisodeFile[]> {
    return (await this.load(work)).episodes;
  }

  /**
   * 話の番号を振る・付け替える操作が使う一覧（読めなかったフォルダーつき。設計書5.4.1）。
   *
   * 控えに読めなかったフォルダーがあれば、読み直してから返す。控えのままだと、読めるように
   * なったあとに押し直しても止まり続ける
   */
  async getEpisodesForNumbering(
    work: WorkEntry
  ): Promise<{ episodes: EpisodeFile[]; unreadableFolders: readonly string[] }> {
    const known = await this.load(work);
    if (known.unreadableFolders.length === 0) return known;
    this.refresh(work.id);
    return this.load(work);
  }

  /**
   * 走査済みの集計を返す（コマンド側から利用）。
   *
   * 執筆量の記録は保存のたびに作品全体の字数を測る。ここを通せば
   * ツリーの描き直しと走査結果を共有でき、1回の保存で2度走査しない。
   */
  async getStats(work: WorkEntry): Promise<WorkStats> {
    return (await this.load(work)).stats;
  }
}

// 話数の見出しとタイトルの作り方は core/episodeLabel.ts に置いた。
// 話ごとの文字数一覧でも同じ見出しを使うため、2か所に書かない
