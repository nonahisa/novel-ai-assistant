import { readMemoMarkers } from "../core/memoMarkerStore";
import { DEFAULT_MEMO_MARKERS, memoInsertOf, type MemoMarkers } from "../core/memoMarkers";
import * as vscode from "vscode";
import { listenForFocusWithoutPointer, showQuickPickKeepingFocus } from "../views/pickerFocus";
import { canRunProcesses } from "../core/runtime";
import { keysForHost } from "../core/keyLabels";
import { conflictFixHint } from "../core/syncEntryNames";
import { wideViewColumn } from "./editorColumn";
import * as path from "../core/paths";
import type { EpisodeFile, WorkEntry } from "../models/types";
import type { Character } from "../models/character";
import {
  AFTERWORD_FILE,
  BOOK_BLOCK_LABELS,
  BOOK_BLOCK_TYPES,
  BOOK_DIR,
  activeBookBlocks,
  canAddBookBlock,
  canRemoveBookBlock,
  canResumeBookBlock,
  canSuspendBookBlock,
  dropBookBlock,
  insertBookBlockAfter,
  isBookBlockSuspended,
  isBookImageBlock,
  moveBookBlock,
  pageLayoutVertical,
  parseBookConfig,
  removeBookBlockAt,
  resolveBookBlocks,
  setBookBlockSuspended,
  type BookBlock,
  type BookBlockType,
  type BookBodyPosition,
  type BookConfig,
  type BookImageBlock,
  type PageLayoutBlockType,
} from "../models/book";
import {
  BookStore,
  BookStoreError,
  episodePathFor,
  UNREADABLE_DRAFT,
  type DraftBase,
} from "../core/bookStore";
import { ChapterStore } from "../core/chapterStore";
import type { Chapter } from "../models/chapter";
import {
  episodeGroupLabels,
  formatChapterRange,
  groupEpisodesByChapter,
} from "../core/chapterGrouping";
import { startChapterAt } from "./manageChapters";
import { askText, cancelItem, isCancelItem } from "../views/dialogs";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import type { RunCoverRow, RunCoverSpec, RunCoverTitleBlock } from "../core/runRequest";
import type { RunCoverInspect } from "./runRequestHandler";
import {
  BAKED_COVER_FILES,
  bakedCoverInfo,
  bakedCoverPath,
  deleteBakedCover,
  coverLookKey,
  describeBakedPreview,
  describeUnbakedPreview,
  readImageDataUrl,
  saveBakedCover,
  type CoverSide,
} from "../core/coverBake";
import {
  IMAGE_DIALOG_FILTERS,
  MATERIALS_DIR,
  imageChoiceItem,
  imageUsageLabels,
  isImageFileName,
  pickImportName,
  sortImageChoices,
  workRelativePath,
} from "../core/epubImagePick";
import { notifyDone } from "../views/notify";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import { bookChapterBodies, bookChaptersOf } from "../core/bookChapters";
import { readWorkFormat } from "../core/workFormatStore";
import { readWorkKind } from "../core/workKindStore";
import type { WorkKindKey } from "../core/workKind";
import type { WorkFormatKey } from "../core/workFormat";
import {
  bookHeading,
  episodeTitle,
  formatChapterLabel,
} from "../core/episodeLabel";
import { notationModeFor, tokenizeLine } from "../core/manuscriptRender";
import type { NotationMode } from "../core/manuscriptRender";
import {
  buildChapterFragment,
  countParagraphs,
  describeMissingFaceImage,
  describeMissingIllustrationImage,
  describePlacementOverflow,
  missingEpisodeNotices,
  placementsIn,
  splitParagraphs,
  type EpubChapterSource,
  type EpubIllustrationPlacement,
} from "../core/epubXhtml";
import {
  AFTERWORD_HEADING,
  buildAfterwordFragment,
  buildBackCoverFragment,
  buildColophonFragment,
  buildCoverFragment,
  buildEpubCss,
  buildPlateFragment,
  buildTitlePageFragment,
  buildTocFragment,
  buildTocLabel,
  scopeCssForPreview,
} from "../core/epubPackage";
import {
  buildCharacterPageFragment,
  selectBookCharacters,
  toCharacterEntry,
} from "../core/epubCharacterPage";
import {
  buildCharacterIconIndex,
  characterIconNotice,
  resolveCharacterIconPath,
} from "../core/characterIconLookup";
import { collectMaterialImages } from "./materialImages";
import { rubyLayoutSetting } from "./rubyLayoutSetting";
import { CharacterStore } from "../core/characterStore";
import {
  collectOrnamentCatalogue,
  type OrnamentCatalogue,
} from "../core/epubOrnamentFolder";
import {
  BUILTIN_ORNAMENTS,
  unknownOrnamentIds,
  type OrnamentDef,
} from "../core/epubOrnaments";
import { buildEpubEditorPanelHtml } from "../views/epubEditorPanelHtml";
import { openInDefaultEditor } from "../views/openDocument";
import { atomicWriteFile } from "../core/atomicWrite";
import { exportEpub } from "./exportEpub";
import { logFailure, useLogFile } from "../core/logger";
import type { OpenBookEditor } from "./episodeLedgers";
import { createNonce } from "../core/webviewNonce";

/**
 * EPUBエディター（設計書6.65.6。第2段）。
 *
 * 左の欄で本の設計図（`設定/書籍/book.json`）を編み、右で本の見た目を
 * 確かめる。**プレビューは書き出しと同じ断片・同じCSS**を使う
 * （`core/epubPackage.ts`）。画面用の組版をもう1つ持つと、直したほうだけが
 * 本物になり「見た目どおり」が壊れる。
 *
 * ## 道を2本にしない
 *
 * 「EPUBを書き出す」ボタンは第1段のコマンドと同じ `exportEpub` を呼ぶ。
 * こちらで組み立て直すと、メニューから書き出した本と画面から書き出した本が
 * 別物になる。
 *
 * ## 本文は読むだけ
 *
 * プレビューの本文は1話目の冒頭だけを読む。原稿には一切書き込まない。
 * 本文の変更は、パネルを開き直したときに取り込む（欄を触るたびに全話を
 * 読み直すと、題名を打つだけで作品全体を走査することになる）。
 */

/**
 * 開いているパネルとその状態。
 *
 * **状態をパネルと一緒に持つ。** 受け取り手（`onDidReceiveMessage`）は
 * 1度しか登録できないので、開き直しで読み直した設計図を受け取り手へ
 * 届けるには、両方が同じ入れ物を見ている必要がある。
 */
interface PanelState {
  panel: vscode.WebviewPanel;
  work: WorkEntry;
  store: BookStore;
  /** 画面の中のいまの値 */
  current: BookConfig;
  /** 最後にファイルへ書いた値。こことの差が「未保存」 */
  saved: BookConfig;
  source: PreviewSource;
  /**
   * 話ごとの段落数（設計書6.65.10）。
   *
   * **読んだ話だけが入る。** 数えていない話について「位置が本文より
   * 後ろです」とは言えない（嘘になる）。話を選んだときと、開いた時点で
   * 指定のある話について数える。
   */
  paragraphs: Map<string, number>;
  /**
   * 焼いた画像に焼かれているはずの見た目（`coverLookKey`。精査 R19、
   * 設計書6.65.9の14）。**いまの欄の値がこれと違えば、プレビューは見本を
   * 描き直して「まだ焼いていません」と出す。**
   *
   * 焼いたPNGからは何が焼かれているかを読めないので、**焼いたときの値を
   * 覚える**。開いた時点では保存済みの設計図（`saved`）の値を置く——保存した
   * 設計図と焼いた画像が揃っていると見なす（ここが違っていても、いままでどおり
   * 焼いた日時の注記が出るだけで、見本に切り替わらない）。**覚えるのは
   * パネルの中だけ**で、設計図にも下書きの控え（`book.json.draft`）にも入れない。
   */
  bakedLooks: Record<CoverSide, string>;
  /**
   * 画面が準備できた（`ready` を受けて、最初の一式を送った）とき解ける。
   * 外部AIからの焼く依頼（`bakeCoverForRequest`）が、開いたばかりのパネルへ
   * 頼む前に待つ——受け手が居ないうちに送った知らせは届かない
   */
  ready: Promise<void>;
  markReady: () => void;
}

/** 保存済みの設計図から、焼いた画像の見た目の基準を作る（開いた時点） */
function initialBakedLooks(saved: BookConfig): Record<CoverSide, string> {
  return {
    front: coverLookKey(saved, "front"),
    back: coverLookKey(saved, "back"),
  };
}

/** プレビューに使う本文の材料。パネルを開いたときに1度だけ集める */
interface PreviewSource {
  episodes: PreviewEpisode[];
  /**
   * 走査そのままの話（設計書6.65.15の段C）。
   *
   * **章立ての束ねと、「ここから新しい章」に渡すために持つ。**
   * `PreviewEpisode` は画面へ渡す形なので、台帳の側が必要とする
   * `EpisodeFile` は落ちている。
   */
  episodeFiles: EpisodeFile[];
  /** 話数の言い方を決める作品の形式（章の範囲「第1話〜第5話」に使う） */
  format: WorkFormatKey | undefined;
  /** その作品のメモの印（設計書6.40.8）。プレビューの段落から落とす行 */
  memoMarkers: MemoMarkers;
  /**
   * 作品の種類（設計書6.109）。本文の行の組み方（台本の柱・ト書き・台詞など）を
   * **書き出しと同じに**画面へ当てるために持つ
   */
  kind: WorkKindKey | undefined;
  /**
   * 話と章の一覧（設計書6.65.15の段C）。
   *
   * **章の行は台帳から写したもの**で、画面では直せない（6.66が正）。
   * 章を足したときだけ組み直す。
   */
  outline: OutlineEntry[];
  /** 1話目（競合を含まない最初の話）。無ければ null */
  firstChapter: EpubChapterSource | null;
  /** その1話目を book.json ではどう指すか（挿絵の絞り込みに使う） */
  firstChapterPath: string | null;
  notice: string | null;
  /**
   * 登場人物一覧に載る人（設計書6.65.11）。
   *
   * **欄を切り替えるたびに台帳を読み直さない**ので、開いたときに1度だけ
   * 集める（本文と同じ扱い）。台帳を直したら、パネルを開き直せば入る。
   */
  characters: PreviewCharacter[];
  /**
   * あとがきの原稿（設計書6.65.15）。**中身が無ければ null**（面も出ない）。
   *
   * 本文と同じで、**開いたときに1度だけ**読む。書いたものをプレビューへ
   * 映すには、パネルを開き直す（欄を触るたびに読み直さない）。
   */
  afterword: PreviewAfterword | null;
  /**
   * 飾りの図録（設計書6.65.17）。
   *
   * **開いたときに1度だけ集める**（本文・人物・あとがきと同じ扱い）。
   * `設定/書籍/飾り/` へ .svg を足したら、パネルを開き直せば選べるようになる
   * ——欄を触るたびにフォルダーを走査すると、題名を打つあいだ何度も読む。
   */
  ornaments: OrnamentCatalogue;
}

/** あとがきの原稿。組版は本文とまったく同じ経路を通る */
interface PreviewAfterword {
  text: string;
  notation: NotationMode;
}

/** 一覧に載る人物1人。**台帳の項目を全部は持たない**（設計書6.65.11） */
interface PreviewCharacter {
  name: string;
  reading: string | null;
  summary: string;
  /**
   * 人物イラストの場所（作品フォルダからの相対パス）。
   *
   * **無い・読めない・外を指しているものは null**。その人物は名前だけに
   * なる（本と同じ振る舞い）。
   */
  iconPath: string | null;
}

/** 目次と、挿絵の欄の「話を選ぶ」に出す1話 */
interface PreviewEpisode {
  /** book.json の `episodePath` と同じ形（作品フォルダからの相対パス） */
  path: string;
  /** 番号＋題（挿絵の「話を選ぶ」欄など、目次以外でも使う既定の見え方） */
  label: string;
  /**
   * 目次の見出しの形（設計書6.65.15）。`label` から番号と題を分けて持つ
   * ——目次だけ `tocEntryStyle` に従って組み替えるため。
   */
  numberLabel: string;
  title: string | null;
  group: string;
  /** 絶対パス。**画面へは渡さない**（作品の外を教える必要が無い） */
  filePath: string;
  notation: NotationMode;
  /**
   * 未解決の競合を含むか（設計書6.65.10）。
   *
   * **この話は本から外れる**（`exportEpub` が外す）。走査が既に見ている
   * ので、ここで本文を読み直さずに分かる。
   */
  conflicted: boolean;
}

/**
 * 話と章の一覧の1行（設計書6.65.15の段C）。
 *
 * **章の行は読み取り専用**である。章立ての台帳（6.66）が正なので、
 * 直すのは作品一覧の右クリックからで、この一覧では選ぶこともできない。
 */
type OutlineEntry =
  | { kind: "chapter"; label: string }
  | { kind: "episode"; path: string; label: string };

/**
 * 本の並びの1行（設計書6.65.15の段C）。
 *
 * **呼び名も「消せるか」も拡張機能側で決める。** 画面が面の呼び名を持つと、
 * 種類を増やしたときに2か所を直すことになる（`BOOK_BLOCK_LABELS` が1か所）。
 */
interface BlockRow {
  type: BookBlockType;
  label: string;
  /** 行に添える一言（口絵・扉絵の画像の場所）。無ければ null */
  detail: string | null;
  imagePath?: string;
  caption?: string;
  /** 削除のボタンを出すか。**本文だけ false**（1冊にちょうど1つ） */
  removable: boolean;
  /**
   * 保留中か（設計書6.65.15の段D）。行は薄く出し、「保留」の印を添える
   * ——**消えたのではなく、本に入らないだけ**だと分かるようにする。
   */
  suspended: boolean;
  /**
   * 保留にできるか。**本文だけ false**（本文の無い本になる）。
   *
   * 「本文かどうか」の判断を画面へ写さないための項目である（削除の
   * `removable` と同じ扱い）。
   */
  suspendable: boolean;
}

/**
 * 右クリックの「この後ろに挿入」に並べる種類（設計書6.65.15の段D）。
 *
 * **呼び名も「置けるか」も拡張機能側で決める。** 段Cまでは右のパレットの
 * 押せる・押せないだったものが、段Dでメニューの行になった——出す場所が
 * 変わっただけで、判断の持ち主は変えていない。
 */
interface InsertTypeEntry {
  key: string;
  /** メニューに出す呼び名（`BOOK_BLOCK_LABELS` の1か所から取る） */
  label: string;
  /** 置けるか。**置けないものはメニューに出さない**（作者の指定） */
  enabled: boolean;
  reason: string;
}

/**
 * 焼いた画像を画面で見せるための一式（設計書6.65.8）。
 *
 * **中身は持たない。** 画面は `asWebviewUri` で読むので、要るのは在りかと
 * 「いつ焼いたか」だけである。
 */
interface BakedPreview {
  uri: string;
  bakedAt: Date;
}

const openPanels = new Map<string, PanelState>();

export async function openEpubEditorPanel(
  context: vscode.ExtensionContext,
  work: WorkEntry,
  /**
   * 焦点を奪わずに開く（外部AIからの焼く依頼。作者が別の所で書いている最中でも、
   * 打っている手を止めない）。作者が開くときは渡さない
   */
  options: { preserveFocus?: boolean } = {}
): Promise<void> {
  const store = new BookStore(work);

  let saved: BookConfig;
  try {
    saved = await store.load();
  } catch (error) {
    await reportLoadFailure(work, error);
    return;
  }

  // **前回、未保存のまま閉じられていたら聞く**（設計書6.65.6）。
  // 画面の中の編集は、タブを閉じた瞬間に消える——WebViewには「閉じる前の
  // 確認」を出す口が無いので、閉じたときに控えておいて、ここで戻す
  const current = await restoreStashedDraft(store, saved);

  const source = await collectSource(work);
  // 指定のある話だけ、開いた時点で段落数を数えておく。**位置のずれを
  // 書き出して初めて知るのでは遅い**（設計書6.65.10）
  const paragraphs = await countPlacedEpisodes(source, current);

  const existing = openPanels.get(work.id);
  if (existing) {
    // **開き直しは読み直しである。** 外で直された設計図と、書き足された
    // 本文をここで取り込む（画面の未保存の変更は捨てる）
    existing.panel.reveal();
    await showReloaded(existing, { store, saved, current, source, paragraphs });
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    "novelai.epubEditor",
    `EPUB: ${work.title}`,
    options.preserveFocus
      ? { viewColumn: wideViewColumn(), preserveFocus: true }
      : wideViewColumn(),
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      // **作者のイラストを画面に出すのはここが初めて**（設計書6.65.8）。
      // 作品フォルダを許さないと `asWebviewUri` のURIでも読み込まれない。
      // 許すのは作品フォルダだけ——ここを広げると、作品と関係のない
      // ファイルまでWebViewから読めることになる
      localResourceRoots: [path.toUri(work.folderPath)],
    }
  );
  let markReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const state: PanelState = {
    panel,
    work,
    store,
    current,
    saved,
    source,
    paragraphs,
    bakedLooks: initialBakedLooks(saved),
    ready,
    markReady,
  };

  openPanels.set(work.id, state);
  context.subscriptions.push(panel);
  panel.onDidDispose(() => {
    openPanels.delete(work.id);
    // **閉じたあとで拾えるようにしておく**（設計書6.65.6）。
    // 閉じる前に引き止められない以上、ここが最後の機会である。
    // `void` で放すのは、`onDidDispose` が待ってくれないため
    void stashOnClose(state);
  });

  panel.webview.html = buildEpubEditorPanelHtml(
    createNonce(),
    panel.webview.cspSource
  );

  // 窓が出ている間に押さずに焦点を受けたら、窓へ戻す（views/pickerFocus.ts）
  listenForFocusWithoutPointer(panel.webview, "EPUBの設計図");
  panel.webview.onDidReceiveMessage(async (message: unknown) => {
    const parsed = message as {
      type?: string;
      config?: Record<string, unknown>;
      side?: string;
      dataUrl?: string;
      episodePath?: string;
      /** 並びの編集（設計書6.65.15の段C）。位置は画面が覚えている */
      index?: number;
      direction?: number;
      /** ドラッグ（設計書6.65.15の段D）。掴んだ面と、落とした隙間 */
      from?: number;
      before?: number;
      blockType?: string;
      imagePath?: string;
      caption?: string;
      /** 画像の投入口・選択画面（設計書6.65.15）。どの面へ、どちらの道で */
      target?: string;
      mode?: string;
      /** 保留の切り替え（設計書6.65.15の段D）。真なら保留、偽なら解除 */
      suspended?: boolean;
      /** 外部AIからの焼く依頼の番号と、画面が描いた題名の範囲（2026-10-15） */
      requestId?: string;
      titleBlock?: unknown;
      canvasWidth?: number;
      canvasHeight?: number;
      reason?: string;
    };

    if (parsed.type === "ready") {
      // HTMLを流し込んだ直後は受け手がまだ居ない。
      // 画面から準備完了を知らせてもらってから送る（ほかのパネルと同じ）
      panel.webview.postMessage({
        type: "book",
        data: await panelData(state),
      });
      state.markReady();
      return;
    }

    if (parsed.type === "episode") {
      // 段落の一覧は**本文を読まないと作れない**。選ばれた話だけ読む
      // （欄を触るたびに全話を読み直すと、題名を打つだけで作品全体を
      // 走査することになる）
      await sendParagraphs(state, parsed.episodePath ?? "");
      return;
    }

    if (!parsed.config) return;

    const merged = mergeConfig(state.current, parsed.config, work.title);
    if (merged.error) {
      // 表紙の場所のように、作者が字で書く欄がある。**読めない値は
      // そのまま伝える**——「読み取れませんでした」だけでは、
      // どこを直せばよいのか分からない
      panel.webview.postMessage({
        type: "status",
        text: merged.error,
        isError: true,
      });
      return;
    }
    state.current = merged.config;

    if (parsed.type === "change") {
      panel.webview.postMessage({
        type: "preview",
        data: await previewData(state),
      });
      return;
    }

    if (parsed.type === "imageData") {
      await sendImageData(state, coverSide(parsed.side));
      return;
    }

    if (parsed.type === "bake") {
      if (parsed.requestId !== undefined) {
        /*
          外部AIからの焼く依頼の返事。**待っている依頼が無ければ保存しない**——
          時間切れで諦めた依頼の画像が、あとから作者の焼いた画像を置き換えないため
        */
        const waiter = takeBakeWaiter(parsed.requestId, state, coverSide(parsed.side));
        if (!waiter) return;
        await bakeCover(state, waiter.spec.side, parsed.dataUrl ?? "", {
          waiter,
          titleBlock: parsed.titleBlock,
          canvasWidth: parsed.canvasWidth,
          canvasHeight: parsed.canvasHeight,
        });
        return;
      }
      await bakeCover(state, coverSide(parsed.side), parsed.dataUrl ?? "");
      return;
    }

    if (parsed.type === "unbake") {
      await removeBakedCover(state, coverSide(parsed.side));
      return;
    }

    if (parsed.type === "bakeFailed") {
      if (parsed.requestId !== undefined) {
        // 外部AIからの焼く依頼が焼けなかった。理由を頼んだ側へ返す（作者の画面は騒がせない）
        const waiter = takeBakeWaiter(parsed.requestId, state, coverSide(parsed.side));
        waiter?.resolve({
          ok: false,
          reason:
            parsed.reason === "noCanvas"
              ? "EPUBエディターの画面に合成の面（canvas）が出ていなかったので、焼きませんでした" +
                "（画面の外では、縦書きの本の書字方向を受け継がず、確かめたいことが確かめられません）。"
              : "EPUBエディターで、合成した画像を取り出せませんでした（元イラストが読めない・canvas が汚れた、など）。",
          nextAction: "作者に EPUBエディターの表紙の面を開いてもらってから、もう一度頼んでください",
        });
        return;
      }
      // canvas から画像を取り出せなかった。**画面の不具合なので、
      // 作者にできることは開き直すことだけ**である
      const side = coverSide(parsed.side);
      panel.webview.postMessage({
        type: "status",
        text:
          `${sideLabel(side)}の合成結果を取り出せませんでした。` +
          "パネルを開き直してからもう一度お試しください。",
        isError: true,
      });
      return;
    }

    // 並びの編集（設計書6.65.15の段C）。**どれも `blocks` を作り直すだけ**で、
    // 原稿にも台帳にも触らない（章区切りだけが例外で、下の `addChapter`）
    if (parsed.type === "insertBlock") {
      await insertBlock(state, parsed.blockType ?? "", parsed.index ?? -1);
      return;
    }

    if (parsed.type === "moveBlock") {
      await moveBlockAt(
        state,
        parsed.index ?? -1,
        parsed.direction === -1 ? -1 : 1
      );
      return;
    }

    if (parsed.type === "dropBlock") {
      // ドラッグで落とした（設計書6.65.15の段D）。取りやめ（Escや枠の外）は
      // 画面が知らせてこないので、ここへ来る＝どこかへ落ちた、である
      await dropBlockAt(state, parsed.from ?? -1, parsed.before ?? -1);
      return;
    }

    if (parsed.type === "removeBlock") {
      await removeBlockAt(state, parsed.index ?? -1);
      return;
    }

    if (parsed.type === "suspendBlock") {
      // 保留の切り替え（設計書6.65.15の段D）。**面は消えない**
      await setSuspended(state, parsed.index ?? -1, parsed.suspended === true);
      return;
    }

    if (parsed.type === "blockEdit") {
      await editImageBlock(state, parsed.index ?? -1, {
        imagePath: parsed.imagePath ?? "",
        caption: parsed.caption ?? "",
      });
      return;
    }

    if (parsed.type === "pickImage") {
      // 画像の投入口と選択画面（作者の依頼、2026-09-13）。
      // **4つの面が同じ道を通る**（表紙・裏表紙・口絵・扉絵）
      await pickImageInto(
        state,
        parsed.target ?? "",
        parsed.mode === "choose" ? "choose" : "import",
        parsed.index ?? -1
      );
      return;
    }

    if (parsed.type === "addChapter") {
      // **章は blocks に入らない**（台帳が正。設計書6.65.15・6.66）
      await addChapter(state);
      return;
    }

    if (parsed.type === "openAfterword") {
      // **原稿は作者が書く**（設計書6.65.15）。ここは入口だけを用意する
      await openAfterword(state);
      return;
    }

    if (parsed.type === "save") {
      if (!(await saveDraft(work, state))) return;
      panel.webview.postMessage({ type: "status", text: "保存しました" });
      return;
    }

    if (parsed.type === "export") {
      // **書き出しは `設定/書籍/book.json` を読む。** 画面の中の値と
      // 食い違ったまま書き出すと、見ていたものと違う本が出てくる
      if (isDirty(state)) {
        const answer = await vscode.window.showWarningMessage(
          "画面の変更がまだ保存されていません。保存してから書き出しますか？",
          { modal: true },
          "保存して書き出す"
        );
        if (answer !== "保存して書き出す") return;
        if (!(await saveDraft(work, state))) return;
      }
      await exportEpub(work);
    }
  });
}

/** 画面から届いた面の名。知らない値は表紙として扱う（無視より安全） */
function coverSide(raw: string | undefined): CoverSide {
  return raw === "back" ? "back" : "front";
}

function sideLabel(side: CoverSide): string {
  return side === "back" ? "裏表紙" : "表紙";
}

/* ---- 本の並びを編む（設計書6.65.15の段C） -------------------------- */

/** 画面の右上に出す一言。ここを通しておくと、送り忘れの形が揃う */
function status(state: PanelState, text: string, isError = false): void {
  state.panel.webview.postMessage({ type: "status", text, isError });
}

/**
 * 並びを差し替える。**必ず `parseBookConfig` を通す**（`mergeConfig`）。
 *
 * 画面から来た並びをそのまま設計図へ入れると、**受け取ってもらえない
 * book.json を保存してしまう**（絵の場所が空の口絵、2つある表紙）。
 * 読めない形なら、そう言って画面の値は据え置く。
 *
 * @param selectBlock 直したあとに選ばせたい行。省略すると画面の選びが残る
 */
async function applyBlocks(
  state: PanelState,
  blocks: readonly BookBlock[],
  selectBlock?: number
): Promise<boolean> {
  const merged = mergeConfig(
    state.current,
    { blocks: [...blocks] },
    state.work.title
  );
  if (merged.error) {
    status(state, merged.error, true);
    return false;
  }

  state.current = merged.config;
  // **面を出し直してから status を送る**（先に送ると、面の出し直しが消す。
  // 焼いた画像を消すときと同じ順序）
  const data = await previewData(state);
  state.panel.webview.postMessage({
    type: "preview",
    data: selectBlock === undefined ? data : { ...data, selectBlock },
  });
  return true;
}

/** 画面から届いた種類。知らない値は受け取らない（黙って別の面にしない） */
function blockTypeOf(raw: string): BookBlockType | null {
  return (BOOK_BLOCK_TYPES as readonly string[]).includes(raw)
    ? (raw as BookBlockType)
    : null;
}

/**
 * 選んでいる面の後ろへ1つ挿す。
 *
 * **口絵・扉絵は、絵の場所を先に訊く。** 絵の無い面は設計図が受け取らない
 * ので（`models/book.ts`）、空のまま挿すと保存できない本ができる。
 */
async function insertBlock(
  state: PanelState,
  rawType: string,
  index: number
): Promise<void> {
  const type = blockTypeOf(rawType);
  if (!type) return;

  const blocks = resolveBookBlocks(state.current);
  const label = BOOK_BLOCK_LABELS[type];

  let block: BookBlock;
  if (type === "frontIllustration" || type === "sectionArt") {
    const imagePath = await askText({
      title: `${label}を入れる`,
      prompt: `${label}にする画像の場所を、作品フォルダからの相対パスで書いてください。`,
      placeHolder: "素材/口絵.png",
      validateInput: (value) =>
        value.trim() ? undefined : "画像の場所を書いてください。",
    });
    if (!imagePath?.trim()) return;
    block = { type, imagePath: imagePath.trim(), caption: "" };
  } else {
    block = { type };
  }

  const next = insertBookBlockAfter(blocks, index, block);
  if (!next) {
    status(state, `${label}は1冊に1つだけです。既に本の並びに入っています。`, true);
    return;
  }

  const at = index < 0 || index >= blocks.length ? blocks.length : index + 1;
  if (!(await applyBlocks(state, next, at))) return;
  status(
    state,
    `${label}を入れました（「保存」を押すと book.json に保存されます）`
  );
}

/** 面を1つ上下へ動かす。端では何も起きない（画面でも押せなくしてある） */
async function moveBlockAt(
  state: PanelState,
  index: number,
  direction: -1 | 1
): Promise<void> {
  const blocks = resolveBookBlocks(state.current);
  const next = moveBookBlock(blocks, index, direction);
  if (!next) return;
  await applyBlocks(state, next, index + direction);
}

/**
 * 掴んだ面を、落とした隙間へ動かす（設計書6.65.15の段D。作者の指定）。
 *
 * **並びの計算は `dropBookBlock` が持つ**（画面は「どの行のどちら側で
 * 離したか」だけを測る）。落とし先が元と同じ・範囲の外なら null が返り、
 * **何も起きない**——Escで取りやめたときや枠の外で離したときに、並びが
 * 黙って変わらないのはこの一本道による。
 *
 * **本文も動かせる**（外せないだけ）。章の後ろに置く本のように、本文の
 * 位置を変える組み方があるので、移動まで縛らない。
 */
async function dropBlockAt(
  state: PanelState,
  from: number,
  before: number
): Promise<void> {
  const blocks = resolveBookBlocks(state.current);
  const next = dropBookBlock(blocks, from, before);
  if (!next) return;

  // 動かした面をそのまま選ばせる（続けて設定を触れるように）
  await applyBlocks(state, next, before > from ? before - 1 : before);
}

/** 面を1つ外す。**本文は外せない**（画面にも削除のボタンを出していない） */
async function removeBlockAt(state: PanelState, index: number): Promise<void> {
  const blocks = resolveBookBlocks(state.current);
  if (!canRemoveBookBlock(blocks, index)) {
    status(
      state,
      "本文は1冊にちょうど1つのため、本の並びから外せません。",
      true
    );
    return;
  }

  const label = BOOK_BLOCK_LABELS[blocks[index].type];
  const next = removeBookBlockAt(blocks, index);
  if (!next) return;
  // 消した行の1つ手前を選ばせる（末尾を消したときに選びが宙に浮かない）
  if (!(await applyBlocks(state, next, Math.max(0, index - 1)))) return;
  status(state, `${label}を本の並びから外しました`);
}

/**
 * 面の保留を切り替える（設計書6.65.15の段D。作者の依頼、2026-09-04）。
 *
 * **保留は消すことの代わりではない。** 面は並びに残り、選べば編集画面も
 * プレビューも出る——表紙を2案持って見比べるための道である。本へ入らない
 * のは書き出しとプレビューの組み立て（`activeBookBlocks`）が外すから。
 *
 * **断るときは必ず理由を言う。** できないことは2つあり、直し方が違う：
 * 本文の保留（そもそもできない）と、同じ種類の有効な面が居る解除
 * （もう片方を先に保留か削除にすれば通る）。
 */
async function setSuspended(
  state: PanelState,
  index: number,
  suspended: boolean
): Promise<void> {
  const blocks = resolveBookBlocks(state.current);
  const block = blocks[index];
  if (!block) return;

  const label = BOOK_BLOCK_LABELS[block.type];
  const next = setBookBlockSuspended(blocks, index, suspended);
  if (!next) {
    const reason = suspendRefusal(blocks, index, suspended, label);
    if (reason) status(state, reason, true);
    return;
  }

  // 切り替えた面をそのまま選ばせる（2案を見比べる流れが途切れない）
  if (!(await applyBlocks(state, next, index))) return;
  status(
    state,
    suspended
      ? `${label}を保留にしました（本には入りませんが、選べば見比べられます）`
      : `${label}の保留を解除しました（本に入ります）`
  );
}

/**
 * 保留を切り替えられない理由（設計書6.65.15の段D）。
 *
 * **言えることが無ければ null。** 範囲の外や、既にその状態になっている
 * ときは「押しても何も起きない」でよい（並びが変わらないので、作者に
 * できることも無い）。
 */
function suspendRefusal(
  blocks: readonly BookBlock[],
  index: number,
  suspended: boolean,
  label: string
): string | null {
  const block = blocks[index];
  if (!block) return null;

  if (suspended) {
    return block.type === "body"
      ? "本文は保留にできません（本文のない本になります）。"
      : null;
  }
  // 解除できないのは「同じ種類の有効な面が居る」ときだけである
  // （`canResumeBookBlock`）。**黙って2つ有効にしない**
  return isBookBlockSuspended(block) && !canResumeBookBlock(blocks, index)
    ? `${label}は1冊に1つだけです。先にもう片方を保留にするか、削除してください。`
    : null;
}

/** 口絵・扉絵の欄（絵の場所と解説文）を書き換える */
async function editImageBlock(
  state: PanelState,
  index: number,
  values: { imagePath: string; caption: string }
): Promise<void> {
  const blocks = resolveBookBlocks(state.current);
  const block = blocks[index];
  if (!block || !isBookImageBlock(block)) return;

  const next = blocks.map((entry, position) =>
    position === index
      ? {
          ...(entry as BookImageBlock),
          imagePath: values.imagePath.trim(),
          caption: values.caption.trim(),
        }
      : entry
  );
  await applyBlocks(state, next);
}

/* ---- 画像の投入口と選択画面（作者の依頼、2026-09-13） --------------- */

/**
 * 画像を入れる先。
 *
 * **4つの面（表紙・裏表紙・口絵・扉絵）が同じ2つのボタンから入る。**
 * それまでは表紙が文字欄、口絵・扉絵は入力ダイアログと道が割れており、
 * どちらも作品フォルダからの相対パスを手で打つしかなかった。
 */
type ImageTarget = "cover" | "backCover" | "block";

/** 画面から届いた行き先。知らない値は受け取らない（別の面へ入れない） */
function imageTargetOf(raw: string): ImageTarget | null {
  return raw === "cover" || raw === "backCover" || raw === "block" ? raw : null;
}

/** 一覧に出す画像の上限。**作品フォルダが写真置き場でも画面が固まらないように** */
const MAX_LISTED_IMAGES = 300;

/** 走査で入らないフォルダー。隠しフォルダー（`.git` など）は名前で外す */
const SKIP_IMAGE_DIRS = new Set(["node_modules", "exports"]);

/**
 * 選んだ画像を、指された面へ入れる。
 *
 * **取りやめたら何も起きない。** 選ぶのを止めた（Escや「取りやめる」）
 * ときは相対パスが返ってこないので、設計図にも画面にも触れずに戻る。
 */
async function pickImageInto(
  state: PanelState,
  rawTarget: string,
  mode: "import" | "choose",
  index: number
): Promise<void> {
  const target = imageTargetOf(rawTarget);
  if (!target) return;

  // 口絵・扉絵は、選んでいる行がまだ画像の面であることを先に確かめる
  // （並びを触ったあとの古い index で、別の面を書き換えないため）
  if (target === "block") {
    const block = resolveBookBlocks(state.current)[index];
    if (!block || !isBookImageBlock(block)) return;
  }

  const picked =
    mode === "choose"
      ? await chooseWorkImage(state)
      : await importImage(state);
  if (!picked) return;

  await applyPickedImage(state, target, index, picked);
}

/** 入れた先の呼び名。**通知にも画面にも同じ言葉を出す**（`BOOK_BLOCK_LABELS`） */
function imageTargetLabel(
  state: PanelState,
  target: ImageTarget,
  index: number
): string {
  if (target === "cover") return BOOK_BLOCK_LABELS.cover;
  if (target === "backCover") return BOOK_BLOCK_LABELS.backCover;
  const block = resolveBookBlocks(state.current)[index];
  return block ? BOOK_BLOCK_LABELS[block.type] : "画像の面";
}

/**
 * 決まった相対パスを、設計図と画面へ入れる。
 *
 * **保存はしない。** ほかの欄と同じで、book.json へ残るのは「保存」を
 * 押したときである（画像を選んだだけで台帳が変わると、見比べている
 * 途中の案が確定してしまう）。
 */
async function applyPickedImage(
  state: PanelState,
  target: ImageTarget,
  index: number,
  relativePath: string
): Promise<void> {
  const label = imageTargetLabel(state, target, index);

  if (target === "block") {
    const block = resolveBookBlocks(state.current)[index];
    if (!block || !isBookImageBlock(block)) return;
    // **解説文はそのまま残す。** 絵を差し替えただけで文が消えると、
    // 書き直しになる
    await editImageBlock(state, index, {
      imagePath: relativePath,
      caption: block.caption,
    });
  } else {
    const key =
      target === "cover" ? "coverImagePath" : "backCoverImagePath";
    const merged = mergeConfig(
      state.current,
      { [key]: relativePath },
      state.work.title
    );
    if (merged.error) {
      status(state, merged.error, true);
      return;
    }
    state.current = merged.config;

    // 文字欄の中身は画面が持っているので、決まった場所を書き戻す。
    // **面を出し直してから status を送る**（先に送ると出し直しが消す）
    state.panel.webview.postMessage({
      type: "imagePicked",
      field: key,
      imagePath: relativePath,
    });
    state.panel.webview.postMessage({
      type: "preview",
      data: await previewData(state),
    });
  }

  status(
    state,
    `${label}に ${relativePath} を入れました（「保存」を押すと book.json に保存されます）`
  );
}

/**
 * 画像を取り込む（投入口）。
 *
 * **作品フォルダの外を選んだら `素材/` へ写す。** 元のファイルは消さないし
 * 動かさない——作者の絵の置き場所を拡張機能が決めてよいものではない。
 * それでも写すのは、本に要る画像が作品フォルダの中で揃っていないと、
 * GitHubへ送った先やほかの端末で本が組めなくなるためである。
 *
 * **中を選んだときは写さない。** 同じ絵が2つになると、どちらを直せば本が
 * 変わるのか分からなくなる。
 */
async function importImage(state: PanelState): Promise<string | null> {
  const picked = await vscode.window.showOpenDialog({
    title: "本に入れる画像を選ぶ",
    openLabel: "この画像を使う",
    canSelectMany: false,
    canSelectFolders: false,
    filters: IMAGE_DIALOG_FILTERS,
    // 作品フォルダから開く（たいていは作品の近くに置いてある）
    defaultUri: path.toUri(state.work.folderPath),
  });

  const source = picked?.[0];
  if (!source) return null;

  const sourcePath = path.fromUri(source);
  // 絞り込みは画面の都合であって、約束ではない（名前を打てば何でも選べる）
  if (!isImageFileName(sourcePath)) {
    await vscode.window.showWarningMessage(
      `${path.basename(sourcePath)} は画像として扱えません。` +
        "png・jpg・jpeg・gif・webp のどれかを選んでください。"
    );
    return null;
  }

  const inside = workRelativePath(state.work.folderPath, sourcePath);
  if (inside) {
    notifyDone(`作品フォルダの中の画像のため、コピーせずにそのまま使います：${inside}`);
    return inside;
  }

  return await copyIntoMaterials(state, source, sourcePath);
}

/**
 * 外の画像を `素材/` へ写す。
 *
 * **同じ名前があっても上書きしない**（CLAUDE.md 実装ルール2）。書き込みは
 * 新規作成の経路（`mode: "create"`）だけを使い、名前は
 * `timestampedFileName.ts` の規則で避ける——作者が置いた絵を、取り込みの
 * ついでに消さないためである。
 */
async function copyIntoMaterials(
  state: PanelState,
  source: vscode.Uri,
  sourcePath: string
): Promise<string | null> {
  const folder = path.join(state.work.folderPath, MATERIALS_DIR);

  let bytes: Uint8Array;
  try {
    bytes = await vscode.workspace.fs.readFile(source);
  } catch (error) {
    await reportImageFailure(state, "画像の読み込み", sourcePath, error);
    return null;
  }

  const name = pickImportName(
    path.basename(sourcePath),
    await fileNamesIn(folder),
    new Date()
  );
  if (!name) {
    status(state, "コピー先の名前を決められませんでした。", true);
    return null;
  }

  try {
    await vscode.workspace.fs.createDirectory(path.toUri(folder));
    await atomicWriteFile(path.join(folder, name), bytes, { mode: "create" });
  } catch (error) {
    await reportImageFailure(state, "画像の取り込み", sourcePath, error);
    return null;
  }

  const relative = `${MATERIALS_DIR}/${name}`;
  // **写した先は通知に残す**（`views/notify.ts` の分け方の3）。
  // 名前が変わったときに、どこへ入ったのかを追えないと困る
  void vscode.window.showInformationMessage(
    `画像を作品フォルダへコピーしました。\n${relative}\n` +
      "選んだ元のファイルは、そのまま残っています。"
  );
  return relative;
}

/** そのフォルダーにある名前。**無いフォルダーは「空」と同じ扱い**でよい */
async function fileNamesIn(folder: string): Promise<Set<string>> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(
      path.toUri(folder)
    );
    // フォルダーの名前も入れる。同じ名前のフォルダーがあれば作成は失敗する
    return new Set(entries.map(([name]) => name));
  } catch {
    return new Set();
  }
}

/**
 * 作品フォルダに入っている画像から選ぶ（選択画面）。
 *
 * **`素材/` に限らず走査する。** どこへ置くかは作者が決めることなので、
 * 決め打ちにすると「置いたのに出てこない」になる。
 */
async function chooseWorkImage(state: PanelState): Promise<string | null> {
  const found = await collectWorkImages(state.work.folderPath);

  if (found.length === 0) {
    // **行き止まりにしない。** 1枚も無いなら、取り込む道へそのまま渡す
    const importLabel = "画像を取り込む…";
    const answer = await vscode.window.showInformationMessage(
      "作品フォルダには画像がまだありません。" +
        "ほかの場所にある画像は「画像を取り込む…」から入れられます。",
      importLabel
    );
    return answer === importLabel ? await importImage(state) : null;
  }

  const usage = imageUsageLabels(state.current);
  const items = sortImageChoices(
    found.map((relativePath) => ({
      relativePath,
      usedBy: usage.get(relativePath) ?? [],
    }))
  ).map((choice) => ({
    ...imageChoiceItem(choice),
    relativePath: choice.relativePath,
  }));

  const picked = await showQuickPickKeepingFocus(
    [...items, cancelItem("取りやめる")],
    {
      title:
        found.length >= MAX_LISTED_IMAGES
          ? `入っている画像から選ぶ（先頭${MAX_LISTED_IMAGES}件）`
          : "入っている画像から選ぶ",
      placeHolder: "どの画像を入れますか？",
      // 場所でも探せるようにする（同じ名前の絵がフォルダー違いで並ぶため）
      matchOnDescription: true,
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked)) return null;

  return (picked as { relativePath?: string }).relativePath ?? null;
}

/**
 * 作品フォルダの中の画像を集める。
 *
 * 走る深さは原稿の走査（`core/scanner.ts`）と同じにする。作品の並べ方は
 * 作者ごとに違うので、浅いと見つからず、際限が無いと戻ってこない。
 */
async function collectWorkImages(workFolder: string): Promise<string[]> {
  const found: string[] = [];
  // 焼いた表紙は合成の結果であって、作者が選ぶ絵ではない（設計書6.65.8）
  const baked = new Set(Object.values(BAKED_COVER_FILES));

  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 5 || found.length >= MAX_LISTED_IMAGES) return;

    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(path.toUri(current));
    } catch {
      return;
    }

    for (const [name, type] of entries) {
      if (found.length >= MAX_LISTED_IMAGES) return;
      // 隠しフォルダー（`.git`・`.novelai-recovery`）には作者の絵は無い
      if (name.startsWith(".")) continue;

      if (type === vscode.FileType.Directory) {
        if (SKIP_IMAGE_DIRS.has(name)) continue;
        await walk(path.join(current, name), depth + 1);
        continue;
      }
      if (type !== vscode.FileType.File) continue;
      if (!isImageFileName(name) || baked.has(name)) continue;

      const relative = workRelativePath(
        workFolder,
        path.join(current, name)
      );
      if (relative) found.push(relative);
    }
  };

  await walk(workFolder, 0);
  return found;
}

/** 取り込みの失敗。**理由を捨てない**（記録の書き先を作品へ向けてから残す） */
async function reportImageFailure(
  state: PanelState,
  what: string,
  sourcePath: string,
  error: unknown
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  useLogFile(state.work.folderPath);
  logFailure(what, {
    作品: state.work.title,
    場所: sourcePath,
    内容: message,
  });
  status(state, `${what}に失敗しました。${message}`, true);
  await vscode.window.showErrorMessage(`${what}に失敗しました。${message}`);
}

/**
 * 章区切りを入れる（設計書6.65.15・6.66）。
 *
 * **並びには入れない。** 章立ての台帳（`設定/章立て.json`）が正なので、
 * 書き込みは作品一覧と同じ道（`startChapterAt`）を通す——ハッシュ照合も
 * 重複の判定も、そちらが1か所で持っている。
 */
async function addChapter(state: PanelState): Promise<void> {
  const episodes = state.source.episodeFiles;
  if (episodes.length === 0) {
    status(state, "本文の話が見つからないため、章を始められません。", true);
    return;
  }

  const items = episodes.map((episode) => ({
    label: bookHeading(episode, state.source.format),
    description: episode.fileName,
    episode,
  }));
  const picked = await showQuickPickKeepingFocus(
    [...items, cancelItem()],
    {
      title: "章区切りを入れる",
      placeHolder: "どの話から章を始めますか？",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked)) return;

  const chosen = (picked as { episode?: EpisodeFile }).episode;
  if (!chosen) return;
  if (!(await startChapterAt(state.work, chosen))) return;

  // 台帳が変わった。一覧を組み直し、作品一覧にも反映させる
  await refreshChapterViews(state);
  state.panel.webview.postMessage({
    type: "preview",
    data: await previewData(state),
  });
  await vscode.commands.executeCommand("novelai.refresh");
  status(state, "章立ての記録へ保存しました（本の並びには入りません）");
}

/**
 * 台帳を読み直して、章に関わる画面の材料を作り直す（設計書6.66.4の3）。
 *
 * **一覧の行と目次の束ねを、必ず一緒に直す。** 章を足したのに目次の
 * 束ねが古いままだと、同じ画面の中で章の切れ目が2通りに見える。
 */
async function refreshChapterViews(state: PanelState): Promise<void> {
  const chapters = await loadChapterLedger(state.work);
  const labels = episodeGroupLabels(
    state.source.episodeFiles,
    chapters,
    state.work.folderPath
  );
  for (const episode of state.source.episodes) {
    episode.group = labels.get(episode.path) ?? "";
  }
  state.source.outline = collectOutline(state.work, state.source, chapters);
}

/** `設定/` の場所。作品設定でフォルダ名を変えていればそれに従う */
async function settingsDir(work: WorkEntry): Promise<string> {
  return workPaths(work, await readWorkConfig(work)).settings;
}

/**
 * 元イラストの中身を画面へ渡す（`readImageDataUrl` の説明を参照）。
 *
 * **読めなくても止めない。** 画面は「絵の無い合成」として静かに諦める
 * ——ここで通知を出すと、場所を打っている途中の1文字ごとに叱ることになる。
 */
async function sendImageData(
  state: PanelState,
  side: CoverSide
): Promise<void> {
  const relative =
    side === "back"
      ? state.current.backCoverImagePath
      : state.current.coverImagePath;

  let dataUrl: string | null = null;
  if (relative) {
    try {
      dataUrl = await readImageDataUrl(state.work.folderPath, relative);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // **記録の直前に書き先を向ける**（0.43.3 と同じ）。向けないと
      // 出力チャンネル止まりで、VS Code を閉じると消える
      useLogFile(state.work.folderPath);
      logFailure("表紙の元イラストの読み込み", {
        作品: state.work.title,
        場所: relative,
        内容: message,
      });
    }
  }

  state.panel.webview.postMessage({ type: "imageData", side, dataUrl });
}

// ── 外部AIからの焼く依頼（MCP の run.request の coverBake。2026-10-15）──────────

/** 画面が焼き終えた（焼けなかった）返事 */
type CoverBakeReply =
  | {
      ok: true;
      filePath: string;
      bytes: number;
      titleBlock?: unknown;
      canvasWidth?: number;
      canvasHeight?: number;
    }
  | { ok: false; reason: string; nextAction?: string };

interface CoverBakeWaiter {
  workId: string;
  spec: RunCoverSpec;
  resolve(reply: CoverBakeReply): void;
}

/** 画面の返事に添えて届いたもの（`bakeCover` へ渡す） */
interface BakeRequestReply {
  waiter: CoverBakeWaiter;
  titleBlock?: unknown;
  canvasWidth?: number;
  canvasHeight?: number;
}

/**
 * 返事を待っている焼く依頼（番号 → 待ち手）。**1回で取り去る**——同じ番号の返事が
 * 2度来ても、2度は保存しない。
 */
const bakeWaiters = new Map<string, CoverBakeWaiter>();

/**
 * 画面の返事に合う待ち手を取り出す。作品と面が依頼と違えば取り出さない
 * （画面から届いた番号を、そのまま信用しない）
 */
function takeBakeWaiter(
  requestId: string,
  state: PanelState,
  side: CoverSide
): CoverBakeWaiter | undefined {
  const waiter = bakeWaiters.get(requestId);
  if (!waiter || waiter.workId !== state.work.id || waiter.spec.side !== side) return undefined;
  bakeWaiters.delete(requestId);
  return waiter;
}

/** 画面の返事を待つ時間。大きな元イラストの読み込みと受け渡しを見込む */
const COVER_REQUEST_TIMEOUT_MS = 60_000;

/**
 * 題名にだけ、依頼の体裁を当てた設計図（**写しを作るだけ**。焼けたあとで `bakeCover` が
 * これを画面の欄へ当てる。book.json は作者が［保存］を押すまで変わらない）
 */
function withCoverOverride(config: BookConfig, spec: RunCoverSpec): BookConfig {
  const key = spec.side === "back" ? "backCoverLayout" : "coverLayout";
  const layout = config[key];
  return {
    ...config,
    [key]: {
      ...layout,
      title: { ...layout.title, visible: true, vertical: spec.vertical, size: spec.size },
    },
  };
}

function coverBlockType(side: CoverSide): BookBlockType {
  return side === "back" ? "backCover" : "cover";
}

/** 作品フォルダーからの相対パス（区切りは `/`。MCP の `cover.ink` へそのまま渡せる形） */
function workRelative(work: WorkEntry, filePath: string): string {
  return path.relative(work.folderPath, filePath).split("\\").join("/");
}

/**
 * 焼けるか（確認を出す前に見る）。**本文は読まない。**
 *
 * パネルが開いていれば画面のいまの値、開いていなければ保存済みの設計図で見る。
 * 元イラストの指定が無い・見つからない・本の並びに面が無い、のどれかなら焼けない
 * ——画面の［表紙を焼く］も、そのときは押せない（合成の欄が畳まれている）。
 */
export async function inspectCoverForRequest(
  work: WorkEntry,
  spec: RunCoverSpec
): Promise<RunCoverInspect> {
  const label = sideLabel(spec.side);
  let config: BookConfig;
  const open = openPanels.get(work.id);
  if (open) {
    config = open.current;
  } else {
    try {
      config = await new BookStore(work).load();
    } catch (error) {
      return {
        ok: false,
        reason: `本の設計図（book.json）を読み込めませんでした：${error instanceof Error ? error.message : String(error)}`,
        nextAction: "作者に EPUBエディターを開いてもらい、知らせのとおり直してから頼んでください",
      };
    }
  }
  const relative = spec.side === "back" ? config.backCoverImagePath : config.coverImagePath;
  if (!relative) {
    return {
      ok: false,
      reason: `${label}の元イラストが指定されていないので、焼けません（焼くのは元イラストに題名を重ねた画像です）。`,
      nextAction: `作者に EPUBエディターで${label}の元イラストを選んでもらってから頼んでください`,
    };
  }
  try {
    await vscode.workspace.fs.stat(path.toUri(path.join(work.folderPath, relative)));
  } catch {
    return {
      ok: false,
      reason: `${label}の元イラスト（${relative}）が見つかりません。`,
      nextAction: `作者に EPUBエディターで${label}の元イラストを選び直してもらってから頼んでください`,
    };
  }
  if (!resolveBookBlocks(config).some((block) => block.type === coverBlockType(spec.side))) {
    return {
      ok: false,
      reason: `本の並びに${label}の面がありません。`,
      nextAction: `作者に EPUBエディターの並びへ${label}を足してもらってから頼んでください`,
    };
  }
  const settings = await settingsDir(work);
  return {
    ok: true,
    bookVertical: config.writingMode === "vertical",
    bakedExists: (await bakedCoverInfo(settings, spec.side)) !== null,
    bakedRelative: workRelative(work, bakedCoverPath(settings, spec.side)),
  };
}

/**
 * 外部AIからの依頼で、表紙を焼く（設計書6.65.9・6.87.22）。
 *
 * **［表紙を焼く］と同じ関数（画面の `bake`）で、画面に出ている canvas に焼く。**
 * 確かめたいのは作者の VS Code で縦書きの本の題名が立って焼けるかなので、画面の外の
 * canvas では意味が無い（親の書字方向を受け継がない）。そこで：
 *
 * 1. パネルが無ければ焦点を奪わずに開き、あれば前に出す（**開き直さない**——開き直しは
 *    画面の未保存の変更を捨てる）
 * 2. 焼いた画像を出している面には canvas が無いので、見本を描き直す側へ倒してから
 *    その面を選ばせる
 * 3. 題名にだけこの1回の体裁を当てて焼かせ、返事を待つ（時間切れあり）
 *
 * 焼けたら、その体裁を画面の欄にも当てる（作者の裁定、2026-10-17。欄・見本・焼いた画像を
 * 揃えるため）。**book.json には書かない**——画面は「未保存の変更あり」になり、設計図に
 * 残るのは作者が［保存］を押したときだけ。焼く保存は［表紙を焼く］と同じ \`bakeCover\` が行う。
 */
export async function bakeCoverForRequest(
  context: vscode.ExtensionContext,
  work: WorkEntry,
  spec: RunCoverSpec
): Promise<{ ok: true; row: RunCoverRow } | { ok: false; reason: string; nextAction?: string }> {
  const label = sideLabel(spec.side);
  let state = openPanels.get(work.id);
  if (!state) {
    await openEpubEditorPanel(context, work, { preserveFocus: true });
    state = openPanels.get(work.id);
    if (!state) {
      return {
        ok: false,
        reason: "EPUBエディターを開けませんでした（理由は作者の画面の知らせと作品のログにあります）。",
        nextAction: "作者の画面の知らせを確かめてもらってください",
      };
    }
  } else {
    state.panel.reveal(undefined, true);
  }
  const panelState = state;

  if (!(await withTimeout(panelState.ready.then(() => true), COVER_REQUEST_TIMEOUT_MS))) {
    return { ok: false, reason: "EPUBエディターの画面が準備できませんでした（時間切れ）。" };
  }

  const index = resolveBookBlocks(panelState.current).findIndex(
    (block) => block.type === coverBlockType(spec.side)
  );
  if (index < 0) {
    return { ok: false, reason: `本の並びに${label}の面がありません。` };
  }

  const previousLook = panelState.bakedLooks[spec.side];
  // 焼いた画像を出している面は canvas を置かない。見本を描き直す側へ倒す（焼いた後で覚え直す）
  panelState.bakedLooks[spec.side] = "";
  const requestId = createNonce();
  const reply = new Promise<CoverBakeReply>((resolve) => {
    bakeWaiters.set(requestId, { workId: work.id, spec, resolve });
  });
  panelState.panel.webview.postMessage({
    type: "preview",
    data: { ...(await previewData(panelState)), selectBlock: index },
  });
  panelState.panel.webview.postMessage({
    type: "bakeRequest",
    side: spec.side,
    vertical: spec.vertical,
    size: spec.size,
    requestId,
  });

  const result = await withTimeout(reply, COVER_REQUEST_TIMEOUT_MS);
  bakeWaiters.delete(requestId);
  if (!result || !result.ok) {
    // 焼けなかった。見本の基準を戻して、面を出し直す（焼いた画像はそのまま）
    if (panelState.bakedLooks[spec.side] === "") panelState.bakedLooks[spec.side] = previousLook;
    panelState.panel.webview.postMessage({ type: "preview", data: await previewData(panelState) });
    return result
      ? { ok: false, reason: result.reason, nextAction: result.nextAction }
      : {
          ok: false,
          reason: `EPUBエディターから応答がありませんでした（${COVER_REQUEST_TIMEOUT_MS / 1000}秒）。`,
          nextAction: "作者に EPUBエディターの表紙の面が出ているかを見てもらってから、もう一度頼んでください",
        };
  }

  const drawn = readTitleBlock(result.titleBlock);
  const layout = spec.side === "back" ? panelState.current.backCoverLayout : panelState.current.coverLayout;
  return {
    ok: true,
    row: {
      side: spec.side,
      filePath: workRelative(work, result.filePath),
      bytes: result.bytes,
      cover: spec,
      bookWritingMode: panelState.current.writingMode === "vertical" ? "vertical" : "horizontal",
      title: drawn?.text ?? (panelState.current.title || work.title),
      titleColor: drawn?.color ?? layout.title.color,
      canvasWidth: finiteOr(result.canvasWidth, 0),
      canvasHeight: finiteOr(result.canvasHeight, 0),
      ...(drawn ? { titleBlock: drawn.block } : {}),
      vscodeVersion: vscode.version,
    },
  };
}

/**
 * 画面が描いた題名の範囲を読む。**画面から届いた値は形を確かめる**（数でないものは捨てる）
 */
function readTitleBlock(
  value: unknown
): { block: RunCoverTitleBlock; text?: string; color?: string } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const numbers = ["left", "top", "width", "height", "fontSize", "lines"] as const;
  if (numbers.some((key) => typeof record[key] !== "number" || !Number.isFinite(record[key]))) {
    return undefined;
  }
  return {
    block: {
      left: record.left as number,
      top: record.top as number,
      width: record.width as number,
      height: record.height as number,
      fontSize: record.fontSize as number,
      lines: record.lines as number,
      vertical: record.vertical === true,
    },
    ...(typeof record.text === "string" ? { text: record.text.slice(0, 200) } : {}),
    // 3桁か6桁だけ（測る側の parseHexColor が読める形）
    ...(typeof record.color === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu.test(record.color)
      ? { color: record.color }
      : {}),
  };
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 決まった時間で諦める（諦めたら undefined） */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 合成した画像を `設定/書籍/` へ焼く（設計書6.65.8）。
 *
 * **合成の指定（book.json）はここでは保存しない。** 焼いた画像と設計図は
 * 別の持ち物で、まとめて書くと「保存に失敗したので画像も焼けなかった」の
 * ような分かりにくい止まり方をする。未保存があることは status で伝える。
 */
async function bakeCover(
  state: PanelState,
  side: CoverSide,
  dataUrl: string,
  request?: BakeRequestReply
): Promise<void> {
  const label = sideLabel(side);

  let target: string;
  let bytes: number;
  try {
    const settings = await settingsDir(state.work);
    const saved = await saveBakedCover(settings, side, dataUrl);
    target = saved.filePath;
    bytes = saved.bytes;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(state.work.folderPath);
    logFailure("表紙の合成", {
      作品: state.work.title,
      面: label,
      内容: message,
    });
    state.panel.webview.postMessage({
      type: "status",
      text: message,
      isError: true,
    });
    // 外部AIの依頼なら、頼んだ側へも理由を返す（作者の画面の知らせは同じに出す）
    // **知らせを閉じるのを待つ前に返す**（作者が閉じるまで待つと、頼んだ側は時間切れになる）
    request?.waiter.resolve({ ok: false, reason: `${label}を焼けませんでした。${message}` });
    await vscode.window.showErrorMessage(`${label}を焼けませんでした。${message}`);
    return;
  }

  // **焼いた見た目を覚え直す**（精査 R19）。焼く知らせには画面のいまの欄が
  // 添えてあり、受け口で `state.current` へ取り込み済みなので、焼けたものは
  // いまの値である。覚え直さないと、焼いた直後も「まだ焼いていません」が残る。
  //
  // **外部AIの依頼で焼いたときは、焼いた体裁を欄（`state.current`）にも当てる**
  // （作者の裁定、2026-10-17「焼いた体裁を欄にも反映する」）。欄を元のままにすると、
  // 焼いた直後なのに「まだ焼いていません」が出て、右上の「焼きました」と食い違った。
  // **book.json へは書かない**——`saved` は変えないので「未保存の変更あり」になり、
  // 設計図に残るのは作者が［保存］を押したときだけ（作者のデータを勝手に上書きしない）
  if (request) {
    state.current = withCoverOverride(state.current, request.waiter.spec);
    // 画面の欄は画面が持っているので、その面の合成の欄だけ書き戻す。
    // **欄全体（`book`）は送らない**——場所を書く前の挿絵のように、設計図に載らず
    // 欄の中にだけある打ちかけを消してしまう。面を出し直す前に送る（見本は欄から描く）
    state.panel.webview.postMessage({
      type: "coverLayout",
      side,
      layout: side === "back" ? state.current.backCoverLayout : state.current.coverLayout,
    });
  }
  state.bakedLooks[side] = coverLookKey(state.current, side);
  request?.waiter.resolve({
    ok: true,
    filePath: target,
    bytes,
    titleBlock: request.titleBlock,
    canvasWidth: request.canvasWidth,
    canvasHeight: request.canvasHeight,
  });

  const unsaved = isDirty(state)
    ? request
      ? "（外部AIの依頼の体裁を欄にも当てました。合成の指定はまだ未保存です。「保存」で book.json へ残ります）"
      : "（合成の指定はまだ未保存です。「保存」で book.json へ残ります）"
    : "";
  // **焼いたら面を出し直す。** 本へ入るのは焼いた画像なので、プレビューも
  // そちらへ切り替わらないと、画面と本の中身が食い違う（設計書6.65.8）
  state.panel.webview.postMessage({
    type: "preview",
    data: await previewData(state),
  });
  state.panel.webview.postMessage({
    type: "status",
    text: `${label}を焼きました${unsaved}`,
  });
  void vscode.window.showInformationMessage(
    `${label}を焼きました。\n${target}\n` +
      `次の書き出しから、この画像が${label}になります。`
  );
}

/**
 * 焼いた画像を消す（設計書6.65.8）。
 *
 * ## なぜ消す道が要るのか
 *
 * 焼いた画像は元イラストより先に拾われる。**焼いたあとで元イラストを
 * 差し替えても、`coverImagePath` を空にしても、本には古い焼き上がりが
 * 入り続ける**（作者からは「直したのに変わらない」と見える）。消す道を
 * 置けば、どちらの場合も「画面で見えているもの＝本に入るもの」へ戻せる。
 *
 * **消すのは `設定/書籍/` の `_合成済み` の2つだけ**である。場所は
 * `bakedCoverPath` から取り（`core/coverBake.ts`）、組み立てでは作らない
 * ——作者が手で置いた表紙を消す道を、間違っても作らないため。
 */
async function removeBakedCover(
  state: PanelState,
  side: CoverSide
): Promise<void> {
  const label = sideLabel(side);

  let removed: string | null;
  try {
    removed = await deleteBakedCover(await settingsDir(state.work), side);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(state.work.folderPath);
    logFailure("焼いた表紙の削除", {
      作品: state.work.title,
      面: label,
      内容: message,
    });
    state.panel.webview.postMessage({
      type: "status",
      text: message,
      isError: true,
    });
    await vscode.window.showErrorMessage(
      `${label}の焼いた画像を消せませんでした。${message}`
    );
    return;
  }

  if (!removed) {
    // 消すものが無い。**画面は何も変わらない**ので、出し直しもしない
    state.panel.webview.postMessage({
      type: "status",
      text: `${label}の焼いた画像はありません。`,
    });
    return;
  }

  // 面を出し直してから status を送る（先に送ると、面の出し直しが消す）
  state.panel.webview.postMessage({
    type: "preview",
    data: await previewData(state),
  });
  state.panel.webview.postMessage({
    type: "status",
    text: `${label}の焼いた画像を消しました`,
  });
  void vscode.window.showInformationMessage(
    `${label}の焼いた画像を消しました。\n${removed}\n${describeAfterUnbake(
      state,
      side
    )}`
  );
}

/** 消したあと、次の書き出しで何が入るか。**本と同じ拾い順で言う** */
function describeAfterUnbake(state: PanelState, side: CoverSide): string {
  const label = sideLabel(side);
  const source =
    side === "back"
      ? state.current.backCoverImagePath
      : state.current.coverImagePath;

  if (source) {
    return `次の書き出しからは、元イラスト（${source}）が${label}になります。`;
  }
  return side === "back"
    ? "元イラストの指定もないため、裏表紙の面は本に入りません。"
    : "元イラストの指定もないため、題名だけの扉が表紙になります。";
}

/**
 * 閉じられた画面の未保存の編集を控える（設計書6.65.6）。
 *
 * **WebViewのタブには「閉じますか」を出せない。** VS Codeの
 * `WebviewPanel` には閉じるのを引き止める口が無く、`onDidDispose` は
 * 既に閉じたあとに来る。そこで、消える前の値をここで退避し、次に開いた
 * ときに「復元しますか」を出す（`restoreStashedDraft`）。
 *
 * 未保存が無ければ何もしない——毎回控えを書くと、書き換えていない作品でも
 * `.novelai-recovery` に古い下書きが残り続ける。
 */
async function stashOnClose(state: PanelState): Promise<void> {
  if (!isDirty(state)) return;
  await state.store.stashDraft(state.current);
}

/**
 * 前回、未保存のまま閉じられていたら聞く（設計書6.65.6）。
 *
 * **黙って戻さない。** 外で book.json を直したあとに開いたとき、
 * 古い下書きが勝手にかぶさると、直したはずの値が消えたように見える。
 *
 * 答えたら控えは捨てる。**Escで閉じたときは残す**——答えていないので、
 * 次に開いたときにもう一度聞く（そのあいだに保存しても消さない）。
 *
 * **退避したあとに設計図が外で変わっていたら訊き方を変える**
 * （`askAfterExternalChange`、設計書6.65.7）。
 */
async function restoreStashedDraft(
  store: BookStore,
  saved: BookConfig
): Promise<BookConfig> {
  const stashed = await store.readStashedDraft();
  if (!stashed) return saved;
  if (stashed === UNREADABLE_DRAFT) {
    // 「無い」とは分けて言う。待たせない（読めなくても、今の設計図では書き始められる）
    void vscode.window.showWarningMessage(
      "前回、保存せずに閉じたEPUBエディターの下書きを読み込めませんでした（下書きは残してあります）。" +
        "ほかのアプリで開いていれば閉じてから、EPUBエディターを開き直してください。"
    );
    return saved;
  }

  // **控えたときの設計図と、いま読んだ設計図を比べる**（設計書6.65.7）。
  // 閉じているあいだに外で直されていたら、訊き方を変える
  if (!store.draftBaseMatchesLoaded(stashed.base)) {
    return await askAfterExternalChange(
      store,
      stashed.config,
      saved,
      stashed.base.kind
    );
  }

  const restore = "復元する";
  const discard = "捨てる";
  const answer = await vscode.window.showWarningMessage(
    "前回のEPUBエディターに、保存していない編集が残っています。" +
      "画面のタブを閉じたときの内容です。復元しますか？",
    { modal: true },
    restore,
    discard
  );
  if (answer !== restore && answer !== discard) return saved;

  await store.clearStashedDraft();
  return answer === restore ? stashed.config : saved;
}

/**
 * 控えを取ったあとに設計図が外で変わっていたときの訊き方（設計書6.65.7）。
 *
 * **復元を既定にしない。** 下書きは「古い設計図＋画面の編集」なので、
 * そのまま載せると、別の窓・GitHub同期・編集部から入った**正しい更新が
 * 消える**。しかも保存の関所（`assertSaveAllowed`）は「開いてから変わって
 * いないか」しか見ないため、開き直したあとの復元は素通りしてしまう——
 * ここで止めなければ、誰も気づけない。
 *
 * **控えを残す出口を用意する。** 「今の設計図を使う」は答えではあるが
 * 下書きを捨てる決心ではないので、控えは残して次に開いたときも訊く。
 *
 * **言い切れることだけを言う。** 0.35.5 までの控えは基準を持っていない
 * （`DraftBase.kind === "unknown"`）ので、外で直されたかどうかは
 * **分かっていない**。そこで「変わっています」と断言すると、入っても
 * いない更新を作者に探しに行かせる。訊く3択は同じでよい——どちらの場合も
 * 「復元すると今の設計図を捨てる」ことに変わりはない。
 */
async function askAfterExternalChange(
  store: BookStore,
  draft: BookConfig,
  saved: BookConfig,
  baseKind: DraftBase["kind"]
): Promise<BookConfig> {
  const keep = "今の設計図を使う（下書きは残す）";
  const overwrite = "下書きで上書きする";
  const discard = "捨てる";
  const reason =
    baseKind === "unknown"
      ? "ただし、いつの下書きか特定できないため確認します" +
        "（退避したあとに設計図が変わっている可能性があります）。"
      : // 自分で［保存］したあとでも起きる（「下書きは残す」と答えて直し、保存して開き直した）。わけは書かない
        "ただし、退避したあとに設計図が保存されています。";
  const answer = await vscode.window.showWarningMessage(
    "前回のEPUBエディターに、保存していない編集が残っています。" +
      reason +
      "復元すると今の設計図を捨てます。",
    { modal: true },
    keep,
    overwrite,
    discard
  );

  // Escで閉じたときも「今の設計図」。**答えていないので控えは残す**
  if (answer === overwrite) {
    await store.clearStashedDraft();
    return draft;
  }
  if (answer === discard) {
    await store.clearStashedDraft();
  }
  return saved;
}

/** 画面の値をファイルへ書く。書けたら true（呼び出し側はそこで続ける） */
async function saveDraft(work: WorkEntry, state: PanelState): Promise<boolean> {
  try {
    await state.store.save(state.current);
  } catch (error) {
    await reportSaveFailure(work, state.panel, error);
    return false;
  }
  state.saved = state.current;
  // **閉じたときの控えは、ここでは消さない**（2026-12-24）。答えをもらった控えは、答えたときに
  // もう消してある。ここに残っているのは、読めなかった控えか、作者が「下書きは残す」と答えた控え
  state.panel.webview.postMessage({
    type: "preview",
    data: await previewData(state),
  });
  return true;
}

/** 画面へ渡すもの一式（最初の1回だけ。欄の値も含む） */
async function panelData(state: PanelState) {
  return {
    title: `${state.work.title} の本`,
    filePath: await state.store.filePath(),
    config: state.current,
    ...(await previewData(state)),
  };
}

/**
 * 欄を触るたびに作り直すもの（面とCSS）。
 *
 * **ファイルを見に行くので非同期である。** 焼いた画像があるか、挿絵の
 * 画像が置かれているか——どちらも「いま」の状態を見せないと、画面と本の
 * 中身が食い違う（覚え込むと、作者が画像を置いても警告が消えない）。
 */
async function previewData(state: PanelState) {
  const vertical = state.current.writingMode === "vertical";
  const baked = await bakedCovers(state);
  const missingImages = await missingIllustrationImages(state);
  // 口絵・扉絵の画像（設計書6.65.15）。**面ごと本に入らない**ので、
  // 画面でも面を出さずに理由を言う（挿絵と同じ「覚え込まない」扱い）
  const missingFaces = await missingFaceImages(state);
  const blocks = resolveBookBlocks(state.current);

  return {
    // 本の並び（右の縦の列）と、右クリックで挿せる種類（設計書6.65.15の段D）
    blocks: blockRows(blocks),
    insertTypes: insertTypeEntries(blocks),
    // **書き出しと同じCSS**を、画面の枠の中へ閉じ込めただけのもの。
    // 同梱する書体も当てる（設計書6.65.11）——本と同じ字面で確かめられ
    // ないと、書体を選ぶ意味が無い
    css: scopeCssForPreview(
      buildEpubCss(
        vertical,
        {
          bodyHref: fontUri(state, state.current.fonts.body),
          headingHref: fontUri(state, state.current.fonts.heading),
        },
        // 面ごとの体裁（作者の依頼、2026-09-13）。**書き出しと同じCSS**を
        // 通す——ここで渡し忘れると、選んだ体裁が画面にだけ出ない
        state.current.pageLayouts ?? {},
        // 種類ごとの行の組み方（設計書6.109）。同じ理由で書き出しと揃える
        state.source.kind,
        // 本文の札と同じ組み方を渡す（下の3つの面も）
        rubyLayoutSetting()
      ),
      ".epub-page"
    ),
    pages: buildPages(state, vertical, baked, missingFaces),
    // 飾りの選択肢と、取り込めなかった飾りの理由（設計書6.65.17）。
    // **画面は飾りを1つも知らない**ので、選択肢はここから届ける
    ornamentChoices: ornamentChoices(state),
    ornamentNotice: ornamentNotice(state),
    characterNotice: characterNotice(state),
    compose: {
      front: composeState(state, "front", baked.front),
      back: composeState(state, "back", baked.back),
    },
    // 本文の面で選ぶ話と、その間に挟まる章（設計書6.65.15の段C）。
    // **絶対パスは渡さない**（作品の外を画面へ教える必要が無い）
    outline: state.source.outline,
    placementWarnings: placementWarnings(state, missingImages, missingFaces),
    notice: state.source.notice,
    dirty: isDirty(state),
  };
}

/**
 * プレビューで使う飾りの図録（設計書6.65.17）。
 *
 * **書き出しとまったく同じ図録**（開いたときに集めたもの）を、目次・中表紙・
 * 奥付の断片へ渡す。ここで組み込みだけに倒すと、作品の飾りを選んだ本が
 * 画面では飾りなしに見えて、書き出すと出る——「見た目どおり」が壊れる。
 */
function ornaments(state: PanelState): readonly OrnamentDef[] {
  return state.source.ornaments.catalogue;
}

/**
 * 飾りを選ぶ欄の中身（設計書6.65.17）。
 *
 * **図録の並びをそのまま出す**（組み込み → 作品の飾り → 共通）。出どころは
 * 呼び名に添える——同じ名前の飾りが2つ見えたときに、どちらを選んでいるのか
 * 分からなくなるのを防ぐ。
 *
 * **設計図に書かれている id が図録に無ければ、その行を足す。** 足さないと
 * `<select>` がその値を持てず、次に保存したときに**作者が選んだ飾りが空へ
 * 書き換わる**（book.json の読みで知らない id を落とさないのと同じ守り）。
 */
function ornamentChoices(
  state: PanelState
): Array<{ value: string; label: string }> {
  const catalogue = state.source.ornaments.catalogue;
  const choices = catalogue.map((item) => ({
    value: item.id,
    label:
      item.source === "work"
        ? `${item.label}（作品の飾り）`
        : item.source === "shared"
          ? `${item.label}（共通）`
          : item.label,
  }));

  const config = state.current;
  for (const id of unknownOrnamentIds(
    [
      config.tocOrnament,
      config.colophonOrnament,
      config.titlePageOrnament,
    ],
    catalogue
  )) {
    choices.push({ value: id, label: `${id}（見つかりません：本では飾りなし）` });
  }

  return choices;
}

/**
 * 飾りについての注記（設計書6.65.17）。
 *
 * 取り込めなかった飾りの理由と、名前がぶつかって使われなかった飾りを出す。
 * **黙って落とさない**——置いたのに選べない理由が作者に分からない。
 */
function ornamentNotice(state: PanelState): string {
  const { rejected, shadowed, catalogue } = state.source.ornaments;
  const lines = rejected.map(
    (item) => `飾り「${item.id}.svg」は使えません：${item.reason}`
  );
  for (const id of shadowed) {
    lines.push(
      `飾り「${id}.svg」は、同じ名前の飾りが先にあるため使いません（組み込みの飾りは上書きできません）。`
    );
  }

  const config = state.current;
  const unknown = unknownOrnamentIds(
    [config.tocOrnament, config.colophonOrnament, config.titlePageOrnament],
    catalogue
  );
  if (unknown.length > 0) {
    lines.push(
      `設計図の飾り「${unknown.join(
        "」「"
      )}」が見つかりません（本では飾りなしになります）。`
    );
  }

  // **ここではログへ書かない。** この関数はプレビューを組み直すたび
  // （打鍵のたび）に呼ばれるので、同じ行がログを埋める。取り込めなかった
  // 飾りは開いたときに1度（`collectOrnamentCatalogue`）、設計図の知らない
  // id は書き出しのときに1度（`exportEpub`）記録している
  return lines.join("\n");
}

/**
 * 本の並びの行（設計書6.65.15の段C）。
 *
 * **呼び名は `BOOK_BLOCK_LABELS` の1か所から取る。** 通知にも画面にも
 * 同じ言葉が出る（種類を増やしたときに直す場所を増やさない）。
 */
function blockRows(blocks: readonly BookBlock[]): BlockRow[] {
  return blocks.map((block, index) => ({
    type: block.type,
    label: BOOK_BLOCK_LABELS[block.type],
    // 口絵・扉絵は同じ呼び名の面が並ぶので、どの絵かを添える
    detail: isBookImageBlock(block) ? block.imagePath : null,
    imagePath: isBookImageBlock(block) ? block.imagePath : undefined,
    caption: isBookImageBlock(block) ? block.caption : undefined,
    removable: canRemoveBookBlock(blocks, index),
    // 保留（設計書6.65.15の段D）。**解除できるかはここで決めない**
    // ——同じ種類の有効な面が居るかは押したときに見て、理由を言って断る
    // （「押しても無反応」を作らないための、挿入と同じ扱い）
    suspended: isBookBlockSuspended(block),
    suspendable: canSuspendBookBlock(blocks, index),
  }));
}

/**
 * 「この後ろに挿入」に並べる種類（設計書6.65.15の段D）。
 *
 * **置ける種類だけがメニューに出る**（作者の指定）——1冊に1つの面が既に
 * 置いてあれば、その行は出さない。理由の文言は残してある：断るときに
 * 同じ言葉を使うためで（`insertBlock`）、言い方を2つ持たない。
 */
function insertTypeEntries(blocks: readonly BookBlock[]): InsertTypeEntry[] {
  const entries: InsertTypeEntry[] = BOOK_BLOCK_TYPES.map((type) => {
    const label = BOOK_BLOCK_LABELS[type];
    if (canAddBookBlock(blocks, type)) {
      return {
        key: type,
        label,
        enabled: true,
        reason: keysForHost(`${label}の面を、右クリックした面の後ろへ入れます。`),
      };
    }
    return {
      key: type,
      label,
      enabled: false,
      reason:
        type === "body"
          ? "本文は1冊にちょうど1つです（増やすことも外すこともできません）。"
          : `${label}は1冊に1つだけです。既に本の並びに入っています。`,
    };
  });

  // 章区切りは面ではない（台帳が正。設計書6.66）ので、いつでも挿せる
  entries.push({
    key: "chapter",
    label: "章区切り",
    enabled: true,
    reason:
      "どの話から章を始めるかを選び、章立ての記録へ保存します（本の並びには入りません）。",
  });
  return entries;
}

/**
 * 話を選ぶ欄に出す名前（設計書6.65.10）。
 *
 * **競合の印がある話は本から外れる**（`exportEpub` が外す）のに、欄には
 * ふつうに並んでいた。挿絵や改ページを置いても入らない理由が分からない。
 *
 * **選べなくはしない。** 競合を直せばそのまま入るので、指定は残してよい
 * ——伝えるのは「いまのままでは本に入らない」ことだけである。
 */
function episodeChoiceLabel(episode: PreviewEpisode): string {
  return episode.conflicted
    ? `${episode.label}（競合のため本から外れます）`
    : episode.label;
}

/**
 * 焼いた画像の在りかと時刻（設計書6.65.8）。
 *
 * **読めなくても画面は開く。** 作品設定が読めないときは「焼いていない」と
 * 同じ扱いにする——本へ入らないことに変わりはない。
 */
async function bakedCovers(
  state: PanelState
): Promise<Record<CoverSide, BakedPreview | null>> {
  let settings: string;
  try {
    settings = await settingsDir(state.work);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(state.work.folderPath);
    logFailure("焼いた表紙の確認", { 作品: state.work.title, 内容: message });
    return { front: null, back: null };
  }

  const read = async (side: CoverSide): Promise<BakedPreview | null> => {
    const info = await bakedCoverInfo(settings, side);
    if (!info) return null;
    return {
      // 焼いた画像は `設定/書籍/` の中、つまり作品フォルダの中にある
      // （`localResourceRoots` が許している範囲）
      uri: state.panel.webview
        .asWebviewUri(path.toUri(info.filePath))
        .toString(),
      bakedAt: info.bakedAt,
    };
  };

  return { front: await read("front"), back: await read("back") };
}

/**
 * 画像の見つからない挿絵（設計書6.65.10）。
 *
 * **本に入らないことを、書き出す前に伝える。** 欄には行があるので、
 * 場所を打ち間違えていても「入る」ように見えていた。
 *
 * **覚え込まない。** 作者が画像を置いた瞬間に警告が消えてほしいので、
 * 面を作り直すたびに見に行く（同じ場所は1度だけ）。
 */
async function missingIllustrationImages(state: PanelState): Promise<string[]> {
  const checked = new Set<string>();
  const missing: string[] = [];

  for (const item of state.current.illustrations) {
    if (checked.has(item.imagePath)) continue;
    checked.add(item.imagePath);
    if (!(await exists(state.work, item.imagePath))) {
      missing.push(item.imagePath);
    }
  }

  return missing;
}

/**
 * 画像の見つからない口絵・扉絵（設計書6.65.15）。
 *
 * 返すのは「場所 → 面の呼び名」である。**面を出さない判断と、警告の文の
 * 両方が同じものを見る**——片方だけ直すと、面が消えているのに理由が
 * 出ない（またはその逆）ことになる。
 *
 * 挿絵と同じく**覚え込まない**（作者が画像を置いた瞬間に警告が消える）。
 *
 * **保留の面は見ない**（設計書6.65.15の段D）。本に入らないものについて
 * 「絵が見つかりません」と言っても、作者にできることは無い——書き出し側と
 * 同じ判断（`activeBookBlocks`）に揃える。
 */
async function missingFaceImages(
  state: PanelState
): Promise<Map<string, string>> {
  const missing = new Map<string, string>();
  const checked = new Set<string>();

  for (const block of activeBookBlocks(resolveBookBlocks(state.current))) {
    if (block.type !== "frontIllustration" && block.type !== "sectionArt") {
      continue;
    }
    if (checked.has(block.imagePath)) continue;
    checked.add(block.imagePath);
    if (!(await exists(state.work, block.imagePath))) {
      missing.set(block.imagePath, BOOK_BLOCK_LABELS[block.type]);
    }
  }

  return missing;
}

/**
 * 指定がそのとおりに入らないもの（設計書6.65.10）。
 *
 * **書き出しを待たずに、欄で見せる。** 原稿を書き直せば位置はずれ、
 * 改題すれば指し先が消える。言い方は `epubXhtml.ts` が1か所で持つので、
 * 書き出しの通知と食い違わない。
 *
 * 並びは「入らないもの（指し先が無い・画像が無い）」→「ずれたもの（位置の
 * 超過）」。入らないほうが直す用が大きい。
 */
function placementWarnings(
  state: PanelState,
  missingImages: readonly string[],
  missingFaces: ReadonlyMap<string, string>
): string[] {
  const labels = new Map(
    state.source.episodes.map((episode) => [episode.path, episode.label])
  );
  const notes: string[] = missingEpisodeNotices(labels.keys(), state.current);
  // 画像が置かれていない挿絵も「入らないもの」である（言い方は
  // `epubXhtml.ts` が1か所で持つので、書き出しの通知と食い違わない）
  notes.push(...missingImages.map(describeMissingIllustrationImage));
  // 口絵・扉絵は面ごと入らない（設計書6.65.15）
  for (const [imagePath, label] of missingFaces) {
    notes.push(describeMissingFaceImage(label, imagePath));
  }

  const check = (
    kind: "illustration" | "pageBreak",
    item: BookBodyPosition
  ): void => {
    const count = state.paragraphs.get(item.episodePath);
    // **数えていない話については黙る。** 読んでもいないのに
    // 「本文より後ろです」と言うと、当たっていても偶然になる
    if (count === undefined || item.afterParagraph <= count) return;
    notes.push(
      describePlacementOverflow(labels.get(item.episodePath) ?? item.episodePath, {
        kind,
        afterParagraph: item.afterParagraph,
      })
    );
  };

  for (const item of state.current.illustrations) check("illustration", item);
  for (const item of state.current.pageBreaks) check("pageBreak", item);
  return notes;
}

/**
 * 選ばれた話の段落を画面へ渡す（設計書6.65.10の「段落の一覧」）。
 *
 * **原稿は読むだけ。** 冒頭20字ほどを見せるのは、番号だけでは
 * どこを指しているのか作者に分からないためである。
 */
async function sendParagraphs(
  state: PanelState,
  episodePath: string
): Promise<void> {
  const episode = state.source.episodes.find(
    (entry) => entry.path === episodePath
  );
  if (!episode) {
    state.panel.webview.postMessage({
      type: "paragraphs",
      episodePath,
      items: [],
      notice: "この話の本文が見つかりません。",
    });
    return;
  }

  const body = await readEpisodeBody(episode);
  if (body === null) {
    state.panel.webview.postMessage({
      type: "paragraphs",
      episodePath,
      items: [],
      notice:
        "この話は、どちらの文を残すか決まっていないため読み込めませんでした（本にも入りません）。",
    });
    return;
  }

  const items = splitParagraphs(body, state.source.memoMarkers).map((paragraph) =>
    paragraphPreview(paragraph, episode.notation)
  );
  state.paragraphs.set(episodePath, items.length);

  state.panel.webview.postMessage({
    type: "paragraphs",
    episodePath,
    items,
    notice: null,
  });
  // 段落数が分かった。ずれの知らせを出し直す
  state.panel.webview.postMessage({
    type: "preview",
    data: await previewData(state),
  });
}

/**
 * 段落の冒頭。
 *
 * **記法は外して見せる。** `{漢字|かんじ}` のままでは20字のうち何字かが
 * 記号に食われ、どの場面なのか読み取れない（組むときと同じ `tokenizeLine`
 * を使う——記法の定義を増やさない）。
 */
function paragraphPreview(paragraph: string, notation: NotationMode): string {
  const plain = paragraph
    .split("\n")
    .map((line) =>
      tokenizeLine(line, notation)
        .map((token) => (token.kind === "ruby" ? token.base : token.text))
        .join("")
    )
    .join(" ")
    .trim();

  return plain.length > PREVIEW_CHARS
    ? `${plain.slice(0, PREVIEW_CHARS)}…`
    : plain;
}

const PREVIEW_CHARS = 20;

/**
 * 話の本文。読めない話・競合のある話は null（本にも入らない）。
 *
 * **合本は最初の話ぶんだけを返す。** 位置の指定（挿絵・改ページ）は
 * ファイル単位なので、書き出しも合本の最初の話にだけ効かせている
 * （`features/exportEpub.ts`）。段落の数え方をそちらへ揃えないと、
 * 画面で指した段落と挿絵の入る場所がずれる（設計書6.65.10）。
 */
async function readEpisodeBody(episode: PreviewEpisode): Promise<string | null> {
  try {
    const file = await readTextFile(episode.filePath);
    if (file.hasConflictMarkers) return null;
    return bookChapterBodies(file.text)[0] ?? "";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logFailure("EPUBエディターの段落一覧", {
      ファイル: episode.path,
      内容: message,
    });
    return null;
  }
}

/**
 * 位置指定のある話だけ、先に段落数を数える。
 *
 * 全話を読むと、開くたびに作品全体を走査することになる。**指定のある話
 * だけ**なら、たいていは数話で済む。
 */
async function countPlacedEpisodes(
  source: PreviewSource,
  config: BookConfig
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const wanted = new Set(
    [...config.illustrations, ...config.pageBreaks].map(
      (item) => item.episodePath
    )
  );

  for (const episode of source.episodes) {
    if (!wanted.has(episode.path) || counts.has(episode.path)) continue;
    const body = await readEpisodeBody(episode);
    if (body !== null) counts.set(episode.path, countParagraphs(body, source.memoMarkers));
  }

  return counts;
}

/**
 * 焼いた画像があるのに、そのあとで表紙の見た目を決める欄を変えたか
 * （精査 R19、作者の裁定 2026-09-26「変えるたびに画面の見本を描き直す」）。
 *
 * 真なら、プレビューは焼いた画像ではなく**見本（合成の canvas）を描き直し**、
 * 「まだ焼いていません」と出す。ファイルへ焼くのは今までどおり「焼く」を
 * 押したときだけで、書き出しに入るのも焼いた画像のままである。
 *
 * **元イラストの指定が無ければ偽**——見本を描く下絵が無いので、本に入る
 * 焼いた画像を出す（いままでどおり）。
 */
function showsUnbakedLook(
  state: PanelState,
  side: CoverSide,
  baked: BakedPreview | null
): boolean {
  if (!baked) return false;
  const relative =
    side === "back"
      ? state.current.backCoverImagePath
      : state.current.coverImagePath;
  if (!relative) return false;
  return coverLookKey(state.current, side) !== state.bakedLooks[side];
}

/**
 * 合成の欄を使えるか、使えないなら理由（設計書6.65.8）。
 *
 * **元イラストが無いときは、欄を消さずに畳んで理由を出す**
 * （`processAvailability.ts` と同じ流儀）。消してしまうと、作者は
 * 「合成ができない画面なのだ」と受け取ってしまう。
 */
function composeState(
  state: PanelState,
  side: CoverSide,
  baked: BakedPreview | null
) {
  const label = sideLabel(side);
  const relative =
    side === "back"
      ? state.current.backCoverImagePath
      : state.current.coverImagePath;

  // 焼いた画像は**元イラストの指定が無くても残っている**（本にも入る）。
  // 消す道は、合成の欄が畳まれていても押せるところに置く（設計書6.65.8）。
  // 焼いたあとに欄を変えていれば、見本を描き直していることを言う（R19）
  const bakedNote = baked
    ? {
        note: showsUnbakedLook(state, side, baked)
          ? describeUnbakedPreview(baked.bakedAt, `${label}を焼く`)
          : describeBakedPreview(baked.bakedAt),
        fileName: BAKED_COVER_FILES[side],
      }
    : null;

  if (!relative) {
    return {
      enabled: false,
      uri: null,
      reason:
        `${label}の元イラストが指定されていないため、合成の欄は使えません。` +
        `作品フォルダに画像を置き、上の欄にその場所（例：素材/${label}.png）を書いてください。`,
      baked: bakedNote,
    };
  }

  return {
    enabled: true,
    // 作品フォルダの中だけがWebViewから読める（`localResourceRoots`）
    uri: state.panel.webview
      .asWebviewUri(path.toUri(path.join(state.work.folderPath, relative)))
      .toString(),
    reason:
      `「${label}を焼く」を押すと 設定/${BOOK_DIR}/${BAKED_COVER_FILES[side]} へ保存され、` +
      "書き出しはその画像を使います。",
    baked: bakedNote,
  };
}

interface PreviewPage {
  label: string;
  html: string;
  note: string | null;
  vertical: boolean;
  /**
   * 合成の面のとき、どちらの面か。
   *
   * **中身のHTMLではなく canvas を置く。** 本へ入るのは画像1枚なので、
   * ここに「書き出しと同じ断片」というものが無い（設計書6.65.8）。
   */
  compose?: CoverSide;
  /**
   * 焼いたあとに合成の欄を変え、見本を描き直している面か（精査 R19）。
   * 画面は面の見出しに「まだ焼いていません」の印を付ける。本に入るのは
   * 焼いた画像のままなので、見本を本の中身と取り違えさせない。
   */
  unbaked?: boolean;
  /**
   * 本の並びの何行目の面か（設計書6.65.15の段C）。
   *
   * **画面は選んだ面のプレビューだけを出す。** 行と面を突き合わせるのは
   * 番号でしかできない——同じ呼び名の面（扉絵）が並ぶことがある。
   */
  blockIndex?: number;
  /**
   * 保留の面か（設計書6.65.15の段D）。
   *
   * **本には入らないが、選べば見える。** 見えなければ2案を見比べられない
   * ——保留を入れた目的そのものが果たせない。画面はこの印で「本には
   * 入りません」と添える（黙って入らないのが、いちばん困る）。
   */
  suspended?: boolean;
}

/**
 * プレビューに出す面。
 *
 * **本に入る面と、順番まで同じにする。** ここで足したり省いたりすると、
 * 見た目どおりに編集しているつもりで別の本ができる。並びは設計図の
 * `blocks`（設計書6.65.15）——書いていない本は既定の並び（表紙→
 * タイトルページ→目次→人物紹介→本文→あとがき→奥付→裏表紙）になる。
 *
 * **中身の無い面は、本と同じ条件で出さない**（載せる人の居ない人物一覧、
 * 画像の無い口絵、まだ書いていないあとがき、画像の無い裏表紙）。
 *
 * ## 保留の面は「出すが、本の組み立てには入れない」（設計書6.65.15の段D）
 *
 * 面そのものは作る——選べば見えないと、2案を見比べるという保留の目的が
 * 果たせない。**外れるのは本の組み立てのほう**で、たとえば保留の人物紹介は
 * 目次の「登場人物」の行を作らない（本には無い行を見ていることになる）。
 */
function buildPages(
  state: PanelState,
  vertical: boolean,
  baked: Record<CoverSide, BakedPreview | null>,
  missingFaces: ReadonlyMap<string, string>
): PreviewPage[] {
  const config = state.current;
  const source = state.source;
  const pages: PreviewPage[] = [];
  const blocks = resolveBookBlocks(config);
  // **本に入る面だけで、本の中身を決める**（設計書6.65.15の段D）
  const active = activeBookBlocks(blocks);
  // 登場人物一覧の面が本に入るか。**目次の行と面の有無を同じ条件で決める**
  // （片方だけ出ると、目次から飛べない行ができる。設計書6.65.11）。
  // **並びに置いてあるかで決める**——段Cで blocks が正になったので、
  // チェック欄（`characterPage.enabled`）はもう見ない
  const hasCharacters =
    active.some((block) => block.type === "characters") &&
    source.characters.length > 0;

  let index = -1;
  let suspended = false;
  const add = (page: PreviewPage | null): void => {
    if (page) pages.push({ ...page, blockIndex: index, suspended });
  };

  for (const block of blocks) {
    index++;
    suspended = isBookBlockSuspended(block);
    switch (block.type) {
      case "cover":
        add(coverPage(state, vertical, baked.front));
        break;
      case "halfTitle":
        add({
          label: "タイトルページ",
          html: buildTitlePageFragment(config, ornaments(state)),
          note: null,
          // 面ごとに向きを選べる（作者の依頼、2026-09-13）。**書き出しと
          // 同じ決め方**（選んでいなければ本の綴じ方向のまま）
          vertical: faceVertical(config, "halfTitle", vertical),
        });
        break;
      case "toc":
        add(tocPage(state, vertical, hasCharacters));
        break;
      // **保留でも、載る人が居れば面は出す**（比較のため。段D）。目次の
      // 行に出るかどうかは `hasCharacters`（本に入る面だけ）が決める
      case "characters":
        add(
          source.characters.length > 0
            ? charactersPage(state, faceVertical(config, "characters", vertical))
            : null
        );
        break;
      case "frontIllustration":
      case "sectionArt":
        add(platePage(state, block, vertical, missingFaces));
        break;
      case "body":
        add(bodyPage(state, vertical));
        break;
      case "afterword":
        add(afterwordPage(state, faceVertical(config, "afterword", vertical)));
        break;
      case "colophon": {
        // 縦中横も面の向きで決める（横組みの面で数字を潰さない）
        const faceOrientation = faceVertical(config, "colophon", vertical);
        add({
          label: "奥付",
          html: buildColophonFragment(config, faceOrientation, ornaments(state)),
          note: null,
          vertical: faceOrientation,
        });
        break;
      }
      case "backCover":
        add(backCoverPage(state, vertical, baked.back));
        break;
    }
  }

  return pages;
}

/**
 * その面が縦書きになるか（作者の依頼、2026-09-13）。
 *
 * **書き出しと同じ決め方**（`pageLayoutVertical`）を通す。ここで別の
 * 決め方をすると、画面と本の向きが食い違う。
 */
function faceVertical(
  config: BookConfig,
  type: PageLayoutBlockType,
  bookVertical: boolean
): boolean {
  return pageLayoutVertical(type, config.pageLayouts, bookVertical);
}

/**
 * 表紙の面。**書き出しと同じ拾い順**（焼いた→元→無し。設計書6.65.8）。
 *
 * 焼いたあとも合成の途中経過を見せていたので、元イラストを差し替えたり
 * `coverImagePath` を空にしたりすると、画面と本の中身が食い違っていた。
 */
function coverPage(
  state: PanelState,
  vertical: boolean,
  baked: BakedPreview | null
): PreviewPage {
  const config = state.current;
  if (baked && showsUnbakedLook(state, "front", baked)) {
    // 焼いたあとに欄を変えた（精査 R19）。**見本だけを描き直す**——本に
    // 入るのは焼いた画像のままなので、印（`unbaked`）と注記でそう言う
    return {
      label: "表紙",
      html: "",
      compose: "front",
      unbaked: true,
      note: describeUnbakedPreview(baked.bakedAt, "表紙を焼く"),
      vertical,
    };
  }
  if (baked) {
    return {
      label: "表紙",
      // 本へ入るのと同じ組み方（画像1枚を敷く断片）で見せる
      html: buildCoverFragment(config, { href: baked.uri }, ornaments(state)),
      note: describeBakedPreview(baked.bakedAt),
      vertical,
    };
  }
  if (config.coverImagePath) {
    return {
      label: "表紙",
      // 中身は canvas が描く。**ここで組んだHTMLは使わない**
      html: "",
      compose: "front",
      note:
        "元イラストに、下の欄で選んだ文字を重ねた見た目です。" +
        "「表紙を焼く」を押すまでは、元イラストがそのまま入ります。",
      vertical,
    };
  }
  return {
    label: "表紙",
    html: buildCoverFragment(config, null, ornaments(state)),
    note:
      "表紙の画像が指定されていないため、題名だけの扉が表紙になります" +
      "（次のタイトルページと同じ組み方です）。",
    vertical,
  };
}

/** 目次の面。**競合の印がある話は、本にも目次にも入らない** */
function tocPage(
  state: PanelState,
  vertical: boolean,
  hasCharacters: boolean
): PreviewPage {
  const config = state.current;
  const source = state.source;
  // プレビューに並べると、本には無い行を見ていることになる
  const listed = source.episodes.filter((entry) => !entry.conflicted);
  const dropped = source.episodes.length - listed.length;

  return {
    label: "目次",
    html: buildTocFragment(
      listed.map((entry) => ({
        // プレビューでは飛ばない。見た目は行き先で変わらない
        href: "#",
        // **書き出しと同じ組み替えを通す**（`tocEntryStyle`。設計書
        // 6.65.15）。ここだけ `entry.label`（番号＋題の固定形）を出すと、
        // 見た目どおりに編集できるという要件が崩れる
        label: buildTocLabel(
          {
            heading: entry.label,
            fileName: entry.path,
            numberLabel: entry.numberLabel,
            title: entry.title,
          },
          config.tocEntryStyle
        ),
        group: entry.group,
      })),
      {
        pattern: config.tocPattern,
        ornament: config.tocOrnament,
        ornaments: ornaments(state),
        colophonHref: "#",
        vertical,
        // **登場人物一覧・あとがきの行は、書き出しと同じ条件で入れる**
        // （6.65.11・6.65.15）。片方だけ入れると、本には有る行が
        // プレビューだけ無い（あるいはその逆）ことになる
        charactersHref: hasCharacters ? "#" : null,
        afterwordHref: state.source.afterword ? "#" : null,
        // 面ごとの体裁（作者の依頼、2026-09-13）。書き出しと同じものを渡す
        pageLayouts: config.pageLayouts,
      }
    ),
    note: tocNote(source.episodes.length, dropped),
    vertical,
  };
}

/** 登場人物一覧の面（設計書6.65.11） */
function charactersPage(state: PanelState, vertical: boolean): PreviewPage {
  const config = state.current;
  return {
    label: "登場人物",
    html: buildCharacterPageFragment(
      state.source.characters.map((character) => ({
        name: character.name,
        reading: character.reading,
        summary: character.summary,
        iconHref:
          config.characterPage.showIcons && character.iconPath
            ? imageUri(state, character.iconPath)
            : null,
      })),
      // 面ごとの体裁（作者の依頼、2026-09-13）。書き出しと同じものを渡す
      config.pageLayouts,
      // ルビの範囲も書き出しと同じ（画面と本の見え方を揃える）
      config.characterPage.rubyMode,
      rubyLayoutSetting()
    ),
    note:
      "設定資料から組んだ面です（名前と紹介文だけが入ります）。" +
      "内容を直すときは設定資料を直してください。",
    vertical,
  };
}

/**
 * 口絵・扉絵の面（設計書6.65.15）。**画像が無ければ面を出さない**
 * （本と同じ。理由は欄の警告で言う）。
 */
function platePage(
  state: PanelState,
  block: BookImageBlock,
  vertical: boolean,
  missingFaces: ReadonlyMap<string, string>
): PreviewPage | null {
  const label = BOOK_BLOCK_LABELS[block.type];
  if (missingFaces.has(block.imagePath)) return null;

  return {
    label,
    html: buildPlateFragment(
      {
        // 画面は `asWebviewUri` のURIで読む（本ではZIPの中の機械名になる）
        href: imageUri(state, block.imagePath),
        caption: block.caption,
        label,
      },
      vertical
    ),
    note: `${label}は1枚で1つの面になります（本文の組み方には入りません）。`,
    vertical,
  };
}

/** 本文の面。**冒頭に収まっている指定だけを出す**（設計書6.65.10） */
function bodyPage(state: PanelState, vertical: boolean): PreviewPage | null {
  const source = state.source;
  if (!source.firstChapter) return null;

  // プレビューが読んでいるのは1話目の冒頭だけなので、その先の指定まで
  // 当てはめると「本文より後ろだから末尾へ」が働いて、実際の本と違う
  // 場所に挿絵が出る
  const shown = countParagraphs(source.firstChapter.body, source.memoMarkers);
  const placed = placementsFor(state, source.firstChapterPath, shown);

  return {
    label: "本文の冒頭",
    html: buildChapterFragment(source.firstChapter, {
      collapseBlankLines: state.current.collapseBlankLines,
      memoMarkers: state.source.memoMarkers,
      illustrations: placed.illustrations,
      pageBreaks: placed.pageBreaks,
      // 画面は1枚の面なので実際には割れない。印だけ置く（6.65.10）
      markPageBreaks: true,
      vertical,
      kind: source.kind,
      rubyLayout: rubyLayoutSetting(),
    }),
    note:
      "1話目の冒頭だけを表示しています（本には全話が入ります）。" +
      (placed.hidden
        ? "冒頭より後ろの挿絵・改ページは、ここには表示されません。"
        : ""),
    vertical,
  };
}

/**
 * あとがきの面（設計書6.65.15）。**原稿が無ければ面ごと出ない。**
 *
 * 組版は本文とまったく同じ（`buildAfterwordFragment`）。原稿を読むのは
 * パネルを開いたときだけなので、書いたものを映すには開き直す。
 */
function afterwordPage(
  state: PanelState,
  vertical: boolean
): PreviewPage | null {
  const afterword = state.source.afterword;
  if (!afterword) return null;

  return {
    label: AFTERWORD_HEADING,
    html: buildAfterwordFragment(afterword, {
      collapseBlankLines: state.current.collapseBlankLines,
      memoMarkers: state.source.memoMarkers,
      vertical,
      pageLayouts: state.current.pageLayouts,
      rubyLayout: rubyLayoutSetting(),
    }),
    note:
      `設定/${BOOK_DIR}/${AFTERWORD_FILE} を組んだ面です。` +
      "書き直したら、このパネルを開き直すと反映されます。",
    vertical,
  };
}

/**
 * 裏表紙の面（設計書6.65.8）。表紙と同じく「焼いた→元→無し」の順で
 * 入るので、焼く前でも面そのものは出る。
 */
function backCoverPage(
  state: PanelState,
  vertical: boolean,
  baked: BakedPreview | null
): PreviewPage | null {
  if (baked && showsUnbakedLook(state, "back", baked)) {
    // 表紙と同じ（精査 R19）。見本を描き直し、まだ焼いていないと言う
    return {
      label: "裏表紙",
      html: "",
      compose: "back",
      unbaked: true,
      note:
        "本の最終面（奥付の後ろ）になります。" +
        describeUnbakedPreview(baked.bakedAt, "裏表紙を焼く"),
      vertical,
    };
  }
  if (baked) {
    return {
      label: "裏表紙",
      html: buildBackCoverFragment({ href: baked.uri }),
      note:
        "本の最終面（奥付の後ろ）になります。" +
        describeBakedPreview(baked.bakedAt),
      vertical,
    };
  }
  if (state.current.backCoverImagePath) {
    return {
      label: "裏表紙",
      html: "",
      compose: "back",
      note:
        "本の最終面（奥付の後ろ）になります。" +
        "「裏表紙を焼く」を押すまでは、元イラストがそのまま入ります。",
      vertical,
    };
  }
  return null;
}

/**
 * 目次の面に添える一言。
 *
 * **入らない話があることは、目次を見た時点で分かるようにする**
 * （設計書6.65.10）。競合を直せば入るので、消えたのではなく「いまは
 * 入らない」と言う。
 */
function tocNote(total: number, dropped: number): string | null {
  const notes: string[] = [];
  if (total === 0) notes.push("本文が見つからないため、目次は空です。");
  if (dropped > 0) {
    notes.push(`競合の印がある${dropped}話は、本にも目次にも入りません。`);
  }
  return notes.length > 0 ? notes.join("") : null;
}

/**
 * 挿絵と改ページのうち、プレビューに出せるもの（設計書6.65.10）。
 *
 * 画像は `asWebviewUri` で見せる。**作品フォルダの中だけ**がWebViewから
 * 読める（`localResourceRoots`）ので、外を指すパスはそもそも book.json の
 * 検証で弾かれている。
 */
function placementsFor(
  state: PanelState,
  episodePath: string | null,
  shownParagraphs: number
): {
  illustrations: EpubIllustrationPlacement[];
  pageBreaks: number[];
  hidden: boolean;
} {
  if (!episodePath) return { illustrations: [], pageBreaks: [], hidden: false };

  const withinView = <T extends BookBodyPosition>(items: readonly T[]): T[] =>
    items.filter((item) => item.afterParagraph <= shownParagraphs);

  // 話の突き合わせ方は `epubXhtml.ts` が1か所で持つ（書き出しと同じ規則）
  const illustrations = placementsIn(state.current.illustrations, episodePath);
  const pageBreaks = placementsIn(state.current.pageBreaks, episodePath);
  const shownIllustrations = withinView(illustrations);
  const shownBreaks = withinView(pageBreaks);

  return {
    illustrations: shownIllustrations.map((item) => ({
      afterParagraph: item.afterParagraph,
      href: imageUri(state, item.imagePath),
      caption: item.caption,
    })),
    pageBreaks: shownBreaks.map((item) => item.afterParagraph),
    hidden:
      shownIllustrations.length < illustrations.length ||
      shownBreaks.length < pageBreaks.length,
  };
}

/** 作品フォルダの中の画像を、WebViewから読める形にする */
function imageUri(state: PanelState, relativePath: string): string {
  return state.panel.webview
    .asWebviewUri(path.toUri(path.join(state.work.folderPath, relativePath)))
    .toString();
}

/**
 * 同梱する書体を、WebViewから読める形にする（設計書6.65.11）。
 *
 * 画面のCSPに `font-src` を足してある（`views/epubEditorPanelHtml.ts`）。
 * **読めなくても止めない**——`@font-face` が空振りするだけで、`serif` が
 * 受け止める（本のときと同じ）。
 */
function fontUri(state: PanelState, relativePath: string | null): string | null {
  return relativePath ? imageUri(state, relativePath) : null;
}

/**
 * 登場人物一覧の欄に出す一言（設計書6.65.11）。
 *
 * **「出す」を選んだのに何も起きない**ことがあるので、その理由をここで
 * 伝える。台帳の絞り（登場済み・モブでない・公開）は本と同じなので、
 * 画面で見えないものは本にも入らない。
 */
function characterNotice(state: PanelState): string | null {
  // **本に入るときだけ言う**（設計書6.65.15の段C・段D）。並びに置いて
  // いない面や、保留にした面について「◯人が載ります」と言うと、出ない面の
  // 話をしたことになる（`activeBookBlocks` を通して書き出しと揃える）
  const placed = activeBookBlocks(resolveBookBlocks(state.current)).some(
    (block) => block.type === "characters"
  );
  if (!placed) return null;

  const characters = state.source.characters;
  if (characters.length === 0) {
    return (
      "掲載できる人物がいないため、この面は本に入りません" +
      "（対象は「登場済み・モブでない・公開」の人物に限ります）。"
    );
  }

  const base = `${characters.length}人を掲載します。`;
  // イラストを添えない本で絵の話をしても仕方がない
  if (!state.current.characterPage.showIcons) return base;

  // **黙って名前だけにしない。** 誰に付かなかったかと、どうすれば付くかを
  // 言う（作者の指定、2026-09-13。前は「見つかりません」で終わっており、
  // `icon` 欄を埋める画面が無いので打つ手が分からなかった）
  const missing = characters
    .filter((character) => character.iconPath === null)
    .map((character) => character.name);
  return `${base}${characterIconNotice(characters.length, missing)}`;
}

/**
 * プレビューの材料を集める。
 *
 * **原稿は読むだけ**で、読むのも1話目の冒頭までである。見出しは
 * 走査の結果（ファイル名とヘッダー）から作れるので、全話を開く必要はない
 * （挿絵の欄で話を選んだときだけ、その話を読む）。
 */
async function collectSource(work: WorkEntry): Promise<PreviewSource> {
  const scan = await scanWork(work);
  const format = await readWorkFormat(work);
  const kind = await readWorkKind(work);
  const ornaments = await collectOrnaments(work);
  // 作品のメモの印（設計書6.40.8）。プレビューだけなので、読めなければ既定で見せる
  // （書き出しの側は読み直して止まる）
  const memoMarkers = await readMemoMarkers(work).catch(() => DEFAULT_MEMO_MARKERS);

  if (scan.episodes.length === 0) {
    return {
      episodes: [],
      episodeFiles: [],
      format,
      memoMarkers,
      kind,
      outline: [],
      firstChapter: null,
      firstChapterPath: null,
      notice: `「${work.title}」に本文のファイルが見つかりません。`,
      // 本文がまだ無くても、人物一覧の欄は使える（設定資料は別に育つ）
      characters: await collectCharacters(work),
      afterword: await collectAfterword(work),
      ornaments,
    };
  }

  // **台帳は1度だけ読む。** 目次の束ねと段Cの一覧が別々に読むと、
  // 読んだ間に外で直されたときに画面の中で食い違う
  const chapters = await loadChapterLedger(work);
  const groupLabels = episodeGroupLabels(
    scan.episodes,
    chapters,
    work.folderPath
  );

  const episodes: PreviewEpisode[] = scan.episodes.map((episode) => {
    const numberLabel = formatChapterLabel(episode, format);
    const relative = episodePathFor(work.folderPath, episode.filePath);
    return {
      // book.json の `episodePath` と同じ作り方を通す（書き出しと共用）
      path: relative,
      label: bookHeading(episode, format),
      numberLabel,
      title: episodeTitle(episode, numberLabel),
      // 目次の束ね名は**台帳が正**（設計書6.66.4の3）。台帳が無ければ
      // 従来のファイル名由来の束ねに倒れる。**書き出しと同じ部品**を通す
      group: groupLabels.get(relative) ?? "",
      filePath: episode.filePath,
      notation: notationModeFor(episode.fileName),
      // **走査が既に見ている**ので、ここで本文を読み直さなくてよい
      // （競合のある話は本から外れる。設計書6.65.10）
      conflicted: episode.hasConflictMarkers,
    };
  });

  const first = await readFirstChapter(scan.episodes, format, work.folderPath);
  const source: PreviewSource = {
    episodes,
    episodeFiles: [...scan.episodes],
    format,
    memoMarkers,
    kind,
    // 章立ては台帳から写す（下で組む。段Cの一覧に章の行が挟まる）
    outline: [],
    firstChapter: first.chapter,
    firstChapterPath: first.episodePath,
    notice: first.notice,
    characters: await collectCharacters(work),
    afterword: await collectAfterword(work),
    ornaments,
  };
  source.outline = collectOutline(work, source, chapters);
  return source;
}

/**
 * 飾りの図録を集める（設計書6.65.17）。
 *
 * **読めなくても画面は開く。** 作品設定が読めないときは組み込みの飾りだけに
 * なる——飾りが8種に減るより、本の設計図を編めないほうが困る（焼いた表紙の
 * 確認と同じ判断）。
 */
async function collectOrnaments(work: WorkEntry): Promise<OrnamentCatalogue> {
  try {
    return await collectOrnamentCatalogue(await settingsDir(work));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("EPUBの飾りの読み込み", { 作品: work.title, 内容: message });
    return { catalogue: [...BUILTIN_ORNAMENTS], rejected: [], shadowed: [] };
  }
}

/**
 * 章立ての台帳を読む。**読めなくても画面は開く**（章の無い作品として扱う）。
 *
 * 章はまとめ方であって話ではないので、本文の一覧が空に見えるほうが
 * 害が大きい（作品一覧と同じ判断）。
 */
async function loadChapterLedger(work: WorkEntry): Promise<Chapter[]> {
  try {
    return (await new ChapterStore(work).load()).chapters;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("EPUBエディターの章立て", { 作品: work.title, 内容: message });
    return [];
  }
}

/**
 * 話と章の一覧を組む（設計書6.65.15の段C・6.66）。
 *
 * **章の束ね方は作品一覧と同じ部品**（`groupEpisodesByChapter`）を通す。
 * ここで別に束ねると、一覧の章の切れ目とこの画面の切れ目がずれる。
 *
 * **台帳が読めなくても話は出す**（`loadChapterLedger` が空を返す）。章は
 * まとめ方であって話ではないので、本文の一覧が空に見えるほうが害が大きい
 * （作品一覧と同じ判断）。
 */
function collectOutline(
  work: WorkEntry,
  source: PreviewSource,
  chapters: readonly Chapter[]
): OutlineEntry[] {
  const labels = new Map(
    source.episodes.map((episode) => [
      episode.path,
      episodeChoiceLabel(episode),
    ])
  );
  const out: OutlineEntry[] = [];
  const addEpisodes = (list: readonly EpisodeFile[]): void => {
    for (const episode of list) {
      const relative = episodePathFor(work.folderPath, episode.filePath);
      out.push({
        kind: "episode",
        path: relative,
        label: labels.get(relative) ?? episode.fileName,
      });
    }
  };

  const grouping = groupEpisodesByChapter(
    source.episodeFiles,
    chapters,
    work.folderPath
  );
  // 最初の章より前の話は章なし。作品一覧と同じ並べ方である
  addEpisodes(grouping.ungrouped);
  for (const group of grouping.groups) {
    out.push({
      kind: "chapter",
      // 指し先の無い章も**黙って消さない**（作品一覧と同じ言い方）
      label: group.missingStart
        ? `${group.chapter.name}（開始の話が見つかりません）`
        : `${group.chapter.name}（${formatChapterRange(
            group.episodes,
            source.format
          )}）`,
    });
    addEpisodes(group.episodes);
  }
  return out;
}

/**
 * あとがきの原稿を読む（設計書6.65.15）。**中身が無ければ null。**
 *
 * 空かどうかは**本へ出る段落があるか**で見る（書き出しと同じ判断。
 * 付箋（`//`）だけの雛形は「まだ書いていない」）。読めなくても画面は
 * 開く——あとがきの面が出ないだけで、ほかの欄は使える。
 */
async function collectAfterword(
  work: WorkEntry
): Promise<PreviewAfterword | null> {
  let target: string;
  try {
    target = path.join(await settingsDir(work), BOOK_DIR, AFTERWORD_FILE);
  } catch {
    return null;
  }

  try {
    const file = await readTextFile(target);
    // 未解決の競合を含む原稿は本にも入らない（本文と同じ扱い）
    if (file.hasConflictMarkers) return null;
    if (countParagraphs(file.text, await readMemoMarkers(work).catch(() => DEFAULT_MEMO_MARKERS)) === 0) return null;
    return { text: file.text, notation: notationModeFor(AFTERWORD_FILE) };
  } catch {
    // まだ書いていないのが普通の状態である（通知も記録もしない）
    return null;
  }
}

/**
 * あとがきの原稿を開く（設計書6.65.15）。**無ければ雛形を作ってから開く。**
 *
 * 作るのは `mode: "create"`（新規作成だけ）である——既にある原稿を
 * 上書きする道は、間違っても作らない（作者が書いたものを消さない）。
 * 雛形は**見出しの無い空**で、付箋の行を1つだけ置く（付箋は本に入らない
 * ので、書き出しても面は増えない）。
 */
async function openAfterword(state: PanelState): Promise<void> {
  const work = state.work;
  let target: string;
  try {
    target = path.join(await settingsDir(work), BOOK_DIR, AFTERWORD_FILE);
  } catch (error) {
    await reportAfterwordFailure(work, state.panel, error);
    return;
  }

  try {
    await vscode.workspace.fs.stat(path.toUri(target));
  } catch {
    try {
      await vscode.workspace.fs.createDirectory(
        path.toUri(path.dirname(target))
      );
      await atomicWriteFile(
        target,
        new TextEncoder().encode(afterwordTemplate(await readMemoMarkers(work))),
        { mode: "create" }
      );
    } catch (error) {
      await reportAfterwordFailure(work, state.panel, error);
      return;
    }
  }

  await openInDefaultEditor(target);
  state.panel.webview.postMessage({
    type: "status",
    text: `${AFTERWORD_FILE} を開きました（書いたあとにパネルを開き直すと、プレビューに反映されます）`,
  });
}

/**
 * あとがきの雛形。
 *
 * **見出しは書かない**（本の側で「あとがき」を立てる）。行頭の `//` は
 * シーンメモの印（設計書6.40）で、本にも字数にも入らない。
 *
 * **印は作品の印で書く**（設計書6.40.8）。`//` を外した作品で `//` の雛形を置くと、
 * 案内の行が本に入ってしまう。挿す印は付箋を足すときと同じ（`memoInsertOf`）
 */
function afterwordTemplate(markers: MemoMarkers): string {
  const insert = memoInsertOf(markers);
  const mark = insert.prefix.trim();
  return [
    `${insert.prefix}ここにあとがきを書いてください。この行（先頭が「${mark}」）は本に入りません。${insert.suffix}`,
    `${insert.prefix}見出しの「あとがき」は本に自動で付くため、書かなくてかまいません。${insert.suffix}`,
    "",
    "",
  ].join("\n");
}

async function reportAfterwordFailure(
  work: WorkEntry,
  panel: vscode.WebviewPanel,
  error: unknown
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  useLogFile(work.folderPath);
  logFailure("あとがきの原稿を開く", { 作品: work.title, 内容: message });
  panel.webview.postMessage({
    type: "status",
    text: `${AFTERWORD_FILE} を開けませんでした。${message}`,
    isError: true,
  });
  await vscode.window.showErrorMessage(
    `${AFTERWORD_FILE} を開けませんでした。${message}`
  );
}

/**
 * 登場人物一覧に載る人を集める（設計書6.65.11）。
 *
 * **台帳は読むだけ**である。絞り方（登場済み・モブでない・公開）は
 * `epubCharacterPage.ts` が1か所で持つので、書き出しと食い違わない。
 *
 * **読めなくても画面は開く。** 人物一覧が空になるだけで、書誌情報や
 * 本文のプレビューは使える（設定資料の不具合で編集できなくなるほうが困る）。
 */
async function collectCharacters(
  work: WorkEntry
): Promise<PreviewCharacter[]> {
  let characters: Character[];
  try {
    characters = (await new CharacterStore(work).loadAll()).characters;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("EPUBエディターの登場人物一覧", {
      作品: work.title,
      内容: message,
    });
    return [];
  }

  // 素材置き場の索引（作者の指定、2026-09-13）。画面と本で同じ引き方をする
  const iconIndex = buildCharacterIconIndex(
    await collectMaterialImages(work.folderPath)
  );

  const out: PreviewCharacter[] = [];
  for (const character of selectBookCharacters(characters)) {
    const entry = toCharacterEntry(character);
    const iconPath = resolveCharacterIconPath(character, iconIndex);
    out.push({
      name: entry.name,
      reading: entry.reading,
      summary: entry.summary,
      // **画面でも「読めるか」を先に見る。** 本では読めない絵を落として
      // 名前だけにするので、見えているものと出来上がりを揃える
      iconPath: iconPath && (await exists(work, iconPath)) ? iconPath : null,
    });
  }
  return out;
}

/** 作品フォルダの中のファイルがあるか。読めないものは「無い」と同じ */
async function exists(work: WorkEntry, relativePath: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(
      path.toUri(path.join(work.folderPath, relativePath))
    );
    return true;
  } catch {
    return false;
  }
}

/** 冒頭に出す1話。競合マーカーのある話は本にも入らないので飛ばす */
async function readFirstChapter(
  episodes: readonly EpisodeFile[],
  format: WorkFormatKey | undefined,
  workFolder: string
): Promise<{
  chapter: EpubChapterSource | null;
  episodePath: string | null;
  notice: string | null;
}> {
  for (const episode of episodes) {
    let text: string;
    let conflicted: boolean;
    try {
      const file = await readTextFile(episode.filePath);
      text = file.text;
      conflicted = file.hasConflictMarkers;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      useLogFile(workFolder);
      logFailure("EPUBエディターのプレビュー", {
        ファイル: episode.fileName,
        内容: message,
      });
      return {
        chapter: null,
        episodePath: null,
        notice: `${episode.fileName} を読み込めませんでした。${message}`,
      };
    }
    if (conflicted) continue;

    // **本と同じ切り分けを通す**（設計書6.65.15）。合本のファイルでは、
    // 本の1章目＝合本の1話目なので、プレビューもその話を見せる
    const first = bookChaptersOf(episode, text, format)[0];
    if (!first) continue;

    return {
      chapter: {
        heading: first.heading,
        body: excerpt(first.body),
        notation: notationModeFor(episode.fileName),
      },
      episodePath: episodePathFor(workFolder, episode.filePath),
      notice: null,
    };
  }

  return {
    chapter: null,
    episodePath: null,
    notice:
      "どの話も、どちらの文を残すか決まっていません。" + conflictFixHint(canRunProcesses()),
  };
}

/** 冒頭だけを取る。全文を画面へ送っても、見えるのは最初の数行である */
function excerpt(body: string): string {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let length = 0;
  for (const line of lines) {
    out.push(line);
    length += line.length;
    if (out.length >= EXCERPT_LINES || length >= EXCERPT_CHARS) break;
  }
  return out.join("\n");
}

const EXCERPT_LINES = 40;
const EXCERPT_CHARS = 800;

/**
 * 画面から届いた値を設計図へ重ねる。
 *
 * **検証は `parseBookConfig` に通す。** 画面の選択肢しか送られてこない
 * はずだが、通しておけば「知らない値が入った設計図」を書かずに済む。
 * 表紙の場所のように画面が持たない項目は、読み込んだ値をそのまま運ぶ。
 */
function mergeConfig(
  current: BookConfig,
  patch: Record<string, unknown>,
  workTitle: string
): { config: BookConfig; error: null } | { config: BookConfig; error: string } {
  try {
    return {
      config: parseBookConfig(
        { ...current, ...patch, characterPage: characterPagePatch(current, patch) },
        workTitle
      ),
      error: null,
    };
  } catch (error) {
    // 表紙の場所は作者が字で書く欄なので、**読めない値の中身をそのまま
    // 伝える**。画面はいまの値のまま据え置く（勝手に直さない）
    const message = error instanceof Error ? error.message : String(error);
    return { config: current, error: message };
  }
}

/**
 * 登場人物一覧の指定だけは、**中を混ぜて重ねる**（設計書6.65.15の段C）。
 *
 * 画面が送ってくるのはイラストの有無（`showIcons`）だけである。丸ごと
 * 差し替えると、作者が book.json に手で書いた `enabled` が既定へ落ちる
 * ——「チェック欄の値は書き換えない」という段Cの約束をここで守る。
 */
function characterPagePatch(
  current: BookConfig,
  patch: Record<string, unknown>
): unknown {
  const incoming = patch.characterPage;
  if (incoming === undefined || incoming === null) return current.characterPage;
  if (typeof incoming !== "object") return incoming;
  return { ...current.characterPage, ...(incoming as Record<string, unknown>) };
}

function isDirty(state: PanelState): boolean {
  return JSON.stringify(state.current) !== JSON.stringify(state.saved);
}

/** 読み直した設計図と本文を、開いている画面へ出す */
async function showReloaded(
  state: PanelState,
  next: Pick<PanelState, "store" | "saved" | "current" | "source" | "paragraphs">
): Promise<void> {
  Object.assign(state, next);
  state.bakedLooks = initialBakedLooks(next.saved);
  state.panel.webview.postMessage({ type: "book", data: await panelData(state) });
}

/** 話の付け替え（設計書6.67.3）から、開いている画面を見る口。起動のときに差し込む */
export const openEpubEditors: OpenBookEditor = {
  hasUnsaved(work) {
    const state = openPanels.get(work.id);
    return state !== undefined && isDirty(state);
  },
  async reload(work) {
    const state = openPanels.get(work.id);
    if (!state || isDirty(state)) return;
    try {
      const store = new BookStore(work);
      const saved = await store.load();
      const source = await collectSource(work);
      const paragraphs = await countPlacedEpisodes(source, saved);
      // 読んでいる間に作者が触った・閉じたなら、画面の変更を捨てない
      if (openPanels.get(work.id) !== state || isDirty(state)) return;
      await showReloaded(state, { store, saved, current: saved, source, paragraphs });
    } catch (error) {
      useLogFile(work.folderPath);
      logFailure("話の付け替えのあとの、EPUBエディターの読み直し", { 詳細: String(error) });
    }
  },
};

async function reportLoadFailure(
  work: WorkEntry,
  error: unknown
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  useLogFile(work.folderPath);
  logFailure("本の設計図の読み込み", { 作品: work.title, 内容: message });
  await vscode.window.showErrorMessage(message);
}

async function reportSaveFailure(
  work: WorkEntry,
  panel: vscode.WebviewPanel,
  error: unknown
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  useLogFile(work.folderPath);
  logFailure("本の設計図の保存", {
    作品: work.title,
    種類: error instanceof BookStoreError ? error.kind : "unknown",
    内容: message,
  });
  panel.webview.postMessage({ type: "status", text: message, isError: true });
  await vscode.window.showErrorMessage(message);
}
