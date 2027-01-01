import { readMemoMarkers } from "../core/memoMarkerStore";
import type { MemoMarkers } from "../core/memoMarkers";
import * as vscode from "vscode";
import { conflictFixHint } from "../core/syncEntryNames";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import {
  AFTERWORD_FILE,
  BOOK_BLOCK_LABELS,
  BOOK_DIR,
  BOOK_FILE,
  activeBookBlocks,
  defaultBookConfig,
  parseBookConfig,
  resolveBookBlocks,
  type BookConfig,
} from "../models/book";
import { scanWork } from "../core/scanner";
import { unreadableFolderStop } from "../core/unreadableFolders";
import { readTextFile, type TextFileContent } from "../core/textFile";
import { bookChaptersOf } from "../core/bookChapters";
import { atomicWriteFile } from "../core/atomicWrite";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import { readWorkKind } from "../core/workKindStore";
import { readWorkFormat } from "../core/workFormatStore";
import { bookHeading } from "../core/episodeLabel";
import { episodeGroupLabels } from "../core/chapterGrouping";
import { ChapterStore } from "../core/chapterStore";
import type { Chapter } from "../models/chapter";
import { timestampedFileNameCandidates } from "../core/timestampedFileName";
import { notationModeFor } from "../core/manuscriptRender";
import {
  buildEpub,
  fontMediaType,
  imageMediaType,
  type EpubBlock,
  type EpubBookCharacter,
  type EpubChapter,
  type EpubFont,
  type EpubFonts,
  type EpubIllustration,
} from "../core/epubPackage";
import {
  selectBookCharacters,
  toCharacterEntry,
} from "../core/epubCharacterPage";
import {
  buildCharacterIconIndex,
  resolveCharacterIconPath,
} from "../core/characterIconLookup";
import { collectMaterialImages } from "./materialImages";
import { rubyLayoutSetting } from "./rubyLayoutSetting";
import { CharacterStore } from "../core/characterStore";
import {
  countParagraphs,
  describeDroppedPlacements,
  describePlacementOverflow,
  missingEpisodeNotices,
  placementsIn,
} from "../core/epubXhtml";
import { episodePathFor } from "../core/bookStore";
import {
  describeCoverUse,
  readCoverSource,
  type CoverSide,
  type CoverSource,
} from "../core/coverBake";
import { canRunProcesses, randomUuid } from "../core/runtime";
import {
  collectOrnamentCatalogue,
  type OrnamentCatalogue,
} from "../core/epubOrnamentFolder";
import {
  BUILTIN_ORNAMENTS,
  unknownOrnamentIds,
  type OrnamentDef,
} from "../core/epubOrnaments";
import { revealFolder } from "../views/openDocument";
import { logFailure, useLogFile } from "../core/logger";

/**
 * 本文からEPUB3の電子書籍を組んで書き出す（設計書6.65.4の第1段）。
 *
 * **原稿は読むだけで、1文字も書き換えない。** 空行の詰めもページの
 * 割りも書き出し時の変換であって、原稿ファイルには触れない。挿絵の
 * 位置も book.json が持ち、原稿へ目印を書き込まない（設計書6.65.10）。
 *
 * ## 挿絵の1枚で本を止めない
 *
 * 画像が読めなければ**その挿絵だけ**飛ばし、位置が本文より後ろなら
 * 末尾へ置く。どちらも完了通知で伝える——本が出ないより、ずれたことが
 * 分かるほうがよい。ただし黙って捨てもしない。
 *
 * ## 本の設計図が無くても1回は出せる
 *
 * `設定/書籍/book.json` を読むが、**無ければ作品名から既定値で組む**。
 * 第1段には設計図を作る画面が無い（第2段で作る）ので、ここで止めると
 * 誰も本を出せない。**壊れていたときだけは止める**——勝手に直して
 * 上書きすると、作者が書いた値が黙って消える（他の台帳と同じ約束）。
 *
 * ## 書き出し先は `.aiwriter/exports/`
 *
 * PDF出力と同じ慣習。組み直せるものなので `.gitignore` で除外済み
 * （`core/workRegistry.ts` の `IGNORED_PATHS`）。**既存ファイルへは
 * 書かない**——名前がぶつかったら秒・連番で別名にする。
 */
export async function exportEpub(work: WorkEntry): Promise<void> {
  const composed = await composeEpubExport(work);
  if (!composed.ok) {
    // 知らせの重さは以前のまま（本文が無い＝案内、組める本文が無い＝注意、ほかは誤り）
    if (composed.level === "info") {
      void vscode.window.showInformationMessage(composed.message);
    } else if (composed.level === "warning") {
      void vscode.window.showWarningMessage(composed.message);
    } else {
      await vscode.window.showErrorMessage(composed.message);
    }
    return;
  }
  const { target, chapters, conflicted, notices, cover, backCover } = composed;

  const droppedNote =
    conflicted.length > 0
      ? `\nどちらの文を残すか決まっていない${conflicted.length}件は除外しました（${conflicted.join(
          "、"
        )}）。`
      : "";
  // 挿絵のずれ・読めなかった画像・入らなかった書体は、
  // **本が出たあとに必ず伝える**
  const noticeText = noticeLines(notices);
  const action = await vscode.window.showInformationMessage(
    `EPUBを書き出しました（${chapters}話）。\n${target}` +
      describeCoverUse(cover, backCover) +
      droppedNote +
      noticeText,
    "フォルダーを開く"
  );
  if (action === "フォルダーを開く") await revealFolder(target);
}

/**
 * 外部AIから頼まれた［EPUB出力］（`run.request` の `exportEpub`。2026-10-16 の棚卸しの10件目）。
 *
 * 組み立ては［EPUB出力］と同じ（`composeEpubExport`）で、表紙も同じ拾い方（焼いた画像 →
 * 元の絵 → 無し。［表紙を焼く］で焼いてあればそれが入る）。**知らせもフォルダーも出さない**
 * ——作ったファイルの場所（作品フォルダーからの相対）と数字・断りを返すだけ。
 */
export async function exportEpubForRequest(
  work: WorkEntry
): Promise<
  | {
      ok: true;
      filePath: string;
      bytes: number;
      chapters: number;
      conflicted: string[];
      notices: string[];
      cover: string;
    }
  | { ok: false; reason: string; nextAction?: string }
> {
  const composed = await composeEpubExport(work);
  if (!composed.ok) return { ok: false, reason: composed.message };
  return {
    ok: true,
    filePath: path.relative(work.folderPath, composed.target).replace(/\\/g, "/"),
    bytes: composed.bytes,
    chapters: composed.chapters,
    conflicted: composed.conflicted,
    notices: composed.notices,
    cover: describeCoverUse(composed.cover, composed.backCover).trim(),
  };
}

type EpubExportOutcome =
  | {
      ok: true;
      /** 作ったファイル（絶対パス） */
      target: string;
      bytes: number;
      /** 本に入った話の数（合本は話ごと） */
      chapters: number;
      conflicted: string[];
      /** 本は出たが指定どおりにならなかったこと（挿絵のずれ・読めなかった画像など） */
      notices: string[];
      cover: CoverSource | null;
      backCover: CoverSource | null;
    }
  | { ok: false; level: "info" | "warning" | "error"; message: string };

/**
 * 読む → 組む → 書く（2026-10-16 に［EPUB出力］の本体から切り出した）。**画面には
 * 何も出さない**——知らせは呼ぶ側が持つ。外部AIの依頼もここを通して同じ本を作る。
 * 失敗の文言は以前のまま。記録（ログ）はここで残す。
 */
async function composeEpubExport(work: WorkEntry): Promise<EpubExportOutcome> {
  const scan = await scanWork(work);
  // **抜けた話のある本を「書き出しました」と言わない**（設計書5.4.1）。組んだあとでは見分けられない
  const blocked = unreadableFolderStop("書き出していません", work, scan);
  if (blocked) return { ok: false, level: "error", message: blocked };
  // 作品のメモの印（設計書6.40.8）。本へ入れない行を決める。壊れた設定では投げる
  const memoMarkers = await readMemoMarkers(work);
  if (scan.episodes.length === 0) {
    return {
      ok: false,
      level: "info",
      message: `「${work.title}」に本文のファイルが見つかりません。`,
    };
  }

  let config: BookConfig;
  try {
    config = await readBookConfig(work);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // **記録の直前に書き先を向ける**（0.43.3 と同じ）。向けないと
    // 出力チャンネル止まりで、VS Code を閉じると消える
    useLogFile(work.folderPath);
    logFailure("本の設計図の読み込み", { 作品: work.title, 内容: message });
    return {
      ok: false,
      level: "error",
      message:
        `設定/${BOOK_DIR}/${BOOK_FILE} を読み込めませんでした。${message}` +
        "　直してからもう一度お試しください（自動では書き換えません）。",
    };
  }

  const format = await readWorkFormat(work);

  const chapters: EpubChapter[] = [];
  /** 競合マーカーが残っている話。組んでも読めない本になるので外す */
  const conflicted: string[] = [];
  /**
   * 本は出るが、指定どおりにならなかったことを作者へ伝える言葉
   * （設計書6.65.10・6.65.11）。
   *
   * **本は出す。** 挿絵の位置がずれた・画像が1枚読めなかった・人物の
   * イラストが無い・書体が読めない——どれも本ごと出ないほうが困る。
   * ただし黙って捨てもしないので、完了通知にまとめて出す。
   */
  const notices: string[] = [];
  /** 読んだ画像。同じ絵を何話でも使えるので、1度読んだら覚えておく */
  const images = new Map<string, Uint8Array | null>();

  // **指し先の話が無い指定は、どの話にも入らない。** 改題・移動で必ず
  // 起きるので、入らなかったことを先に伝える（設計書6.65.10）。
  // 競合を含む話も「ある」と数える——そちらは別の言葉で既に伝えている
  notices.push(
    ...missingEpisodeNotices(
      scan.episodes.map((episode) =>
        episodePathFor(work.folderPath, episode.filePath)
      ),
      config
    )
  );

  /**
   * 目次の束ね名（設計書6.66.4の3）。
   *
   * **章立ての台帳があれば台帳が正**で、無ければ従来のファイル名由来の
   * 束ねに倒す。台帳が読めなかったときも本は出す（章はまとめ方であって
   * 本文ではない）が、**黙って従来の束ねに戻さない**——目次の章が
   * 変わった理由が作者に分からなくなる。
   */
  let chapterLedger: Chapter[] = [];
  try {
    chapterLedger = (await new ChapterStore(work).load()).chapters;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("EPUBの章立て", { 作品: work.title, 内容: message });
    notices.push(
      `章立ての記録を読み込めなかったため、目次は話数の並びでまとめました（${message}）`
    );
  }
  const groupLabels = episodeGroupLabels(
    scan.episodes,
    chapterLedger,
    work.folderPath
  );

  for (const episode of scan.episodes) {
    let file: TextFileContent;
    try {
      file = await readTextFile(episode.filePath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      useLogFile(work.folderPath);
      logFailure("EPUBの組み立て", {
        ファイル: episode.fileName,
        内容: message,
      });
      return {
        ok: false,
        level: "error",
        message: `${episode.fileName} を読み込めませんでした。${message}`,
      };
    }
    const heading = bookHeading(episode, format);
    const episodePath = episodePathFor(work.folderPath, episode.filePath);
    // **未解決の競合をそのまま組まない。** マーカーと両方の版が混ざった本は
    // 読めないうえ、配ってから気づくことになる（PDF出力と同じ）
    if (file.hasConflictMarkers) {
      conflicted.push(episode.fileName);
      // **その話に置いた挿絵・改ページも一緒に消える。** 話が外れたことしか
      // 言わないと、挿絵が入らない理由が作者に分からない（設計書6.65.10）
      const dropped = describeDroppedPlacements(heading, {
        illustrations: placementsIn(config.illustrations, episodePath).length,
        pageBreaks: placementsIn(config.pageBreaks, episodePath).length,
      });
      if (dropped) notices.push(dropped);
      continue;
    }
    // 投稿サイトからDLしたファイルは、先頭にヘッダーが付いている。
    // 合本（1ファイルに複数話）は話ごとに割って、1話＝1章で組む
    // （設計書6.65.15。切り分けは `core/bookChapters.ts` が1か所で持つ）
    const parts = bookChaptersOf(episode, file.text, format);
    if (parts.length === 0) {
      // 合本の区切りだけがあって、どの話にも本文が無かった。**黙って
      // 減らさない**——話が本に入らなかった理由は、作者にしか直せない
      notices.push(
        `${episode.fileName} には本に入る本文がありませんでした（区切りだけの合本です）。`
      );
      continue;
    }

    for (const [index, part] of parts.entries()) {
      // **挿絵・改ページの指定はファイル単位**（`book.json` は話の中の
      // どこかまでは持たない）。合本では最初の話にだけ効かせる——全部の話へ
      // 配ると、1つの指定で同じ絵が何枚も入る。位置が本文より後ろへ出た
      // ことは、いままでどおり `collectPlacements` が伝える
      const placements =
        index === 0
          ? await collectPlacements({
              work,
              memoMarkers,
              config,
              episodePath,
              heading: part.heading,
              body: part.body,
              images,
              notes: notices,
            })
          : { illustrations: [], pageBreaks: [] };

      chapters.push({
        // 目次の見出しの形（設計書6.65.15）は番号と題を別々に持つ。
        // **本文側の `<h2>`（= heading）はいつも番号＋題のまま**——ここで
        // 別々に持つのは目次だけの都合である
        heading: part.heading,
        numberLabel: part.numberLabel,
        title: part.title,
        // 目次を「章ごとに区切る」にしたときの束ね名（設計書6.65.6・6.66.4の3）。
        // 読み取れなければ空文字が返り、一覧のまま出る。**合本の各話は、
        // その合本ファイルの束ねに揃う**（章立ての台帳もファイル単位である）
        group: groupLabels.get(episodePath) ?? "",
        body: part.body,
        // **話ごとに記法を見る。** 1つの作品に `.md` と `.txt` が混ざる
        notation: notationModeFor(episode.fileName),
        illustrations: placements.illustrations,
        pageBreaks: placements.pageBreaks,
      });
    }
  }

  if (chapters.length === 0) {
    // **理由で言い分ける。** 競合が1つも無いのに「競合解決で直して」と
    // 言われると、作者は在りもしないマーカーを探すことになる
    return {
      ok: false,
      level: "warning",
      message:
        conflicted.length > 0
          ? "選んだ話はすべて、どちらの文を残すか決まっていないため、書き出しませんでした。" +
            conflictFixHint(canRunProcesses())
          : "本に入れられる本文がありませんでした。" + noticeLines(notices),
    };
  }

  // **表紙と裏表紙は別々に捕まえる。** まとめて捕まえていたので、裏表紙が
  // 読めないときにも coverImagePath を直せと案内していた（直す先が違う）
  let settings: string;
  let cover: CoverSource | null;
  try {
    settings = await settingsDir(work);
    cover = await readCoverSource(
      work.folderPath,
      settings,
      "front",
      config.coverImagePath
    );
  } catch (error) {
    return { ok: false, level: "error", message: coverFailureMessage(work, "front", error) };
  }

  let backCover: CoverSource | null;
  try {
    // **裏表紙も表紙と同じ拾い方**（焼いた→元→無し）。焼くまで裏表紙が
    // 出ないと、場所を指定した作者に何も起きない理由が分からない
    backCover = await readCoverSource(
      work.folderPath,
      settings,
      "back",
      config.backCoverImagePath
    );
  } catch (error) {
    return { ok: false, level: "error", message: coverFailureMessage(work, "back", error) };
  }

  // **登場人物一覧と書体は、どちらも失敗で本を止めない**（設計書6.65.11）。
  // 台帳が読めない・イラストが1枚読めない・書体が読めない——いずれも
  // 本は出し、何が入らなかったかを完了通知で伝える
  // **台帳を読むのは、人物紹介の面が並びにあるときだけ**（設計書6.65.15の
  // 段C）。元は `characterPage.enabled` を見ていたが、段Cで並びが正に
  // なったので、置いてある面の中身だけを集める。**保留の面は数えない**
  // （段D）——本に入らない面のために台帳を読んでも、本の中身は変わらない
  const characters = activeBookBlocks(resolveBookBlocks(config)).some(
    (block) => block.type === "characters"
  )
    ? await collectCharacters(work, config.characterPage.showIcons, notices)
    : [];
  const fonts = await collectFonts(work, config.fonts, notices);
  // 飾りの図録（設計書6.65.17）。**画面とまったく同じ集め方**を通す
  // ——別々に集めると、画面で選べた飾りが本に入らないことが起きる
  const ornaments = await collectOrnaments(work, settings, config, notices);
  // 面の並び（設計書6.65.15）。**中身を読めなかった面だけを外す**
  // ——口絵1枚のために本そのものが出ないほうが困る（挿絵と同じ流儀）
  const blocks = await collectBlocks({
    work,
    config,
    settings,
    images,
    notices,
  });

  let epub: Uint8Array;
  try {
    epub = buildEpub({
      config,
      memoMarkers,
      chapters,
      cover,
      backCover,
      characters,
      fonts,
      blocks,
      ornaments,
      // 本を見分ける唯一の札。書き出すたびに新しい本として扱われる
      identifier: `urn:uuid:${randomUuid()}`,
      modified: isoSeconds(new Date()),
      // 本文の行の組み方は種類で決まる（設計書6.109。台本は柱・ト書き・台詞）
      kind: await readWorkKind(work),
      rubyLayout: rubyLayoutSetting(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("EPUBの組み立て", { 作品: work.title, 内容: message });
    return { ok: false, level: "error", message: `本を組めませんでした。${message}` };
  }

  let target: string;
  try {
    target = await writeExport(work, epub);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("EPUBの書き出し", { 作品: work.title, 内容: message });
    return { ok: false, level: "error", message: `EPUBを保存できませんでした。${message}` };
  }

  return {
    ok: true,
    target,
    bytes: epub.byteLength,
    chapters: chapters.length,
    conflicted,
    notices,
    cover,
    backCover,
  };
}

/** 伝えることを行に分ける。無ければ空文字（余計な改行を足さない） */
function noticeLines(notices: readonly string[]): string {
  return notices.length > 0 ? `\n${notices.join("\n")}` : "";
}

/**
 * 表紙・裏表紙が読めなかったことを伝える（設計書6.65.8）。
 *
 * **どちらの面かで、直す先が違う。** 案内する項目名（`coverImagePath` /
 * `backCoverImagePath`）を取り違えると、作者は合っている行を睨むことになる。
 */
function coverFailureMessage(
  work: WorkEntry,
  side: CoverSide,
  error: unknown
): string {
  const label = side === "back" ? "裏表紙" : "表紙";
  const field = side === "back" ? "backCoverImagePath" : "coverImagePath";
  const message = error instanceof Error ? error.message : String(error);

  useLogFile(work.folderPath);
  logFailure("表紙画像の読み込み", {
    作品: work.title,
    面: label,
    内容: message,
  });
  return (
    `${label}の画像を読み込めませんでした。${message}` +
    `　設定/${BOOK_DIR}/${BOOK_FILE} の ${field} を確認してください。`
  );
}

/**
 * その話の挿絵とページ分割を集める（設計書6.65.10）。
 *
 * **1枚の失敗で本を止めない。** 画像が読めなければその挿絵だけ飛ばし、
 * 位置が本文より後ろなら末尾へ置く。どちらも `notes` に積んで、
 * 完了通知で作者へ伝える（黙って捨てない）。
 */
async function collectPlacements(input: {
  work: WorkEntry;
  config: BookConfig;
  episodePath: string;
  heading: string;
  body: string;
  images: Map<string, Uint8Array | null>;
  notes: string[];
  memoMarkers: MemoMarkers;
}): Promise<{ illustrations: EpubIllustration[]; pageBreaks: number[] }> {
  // 段落の数え方は `epubXhtml.ts` が1か所で持つ（詰める前の段落番号）
  const paragraphs = countParagraphs(input.body, input.memoMarkers);
  const illustrations: EpubIllustration[] = [];

  for (const item of placementsIn(
    input.config.illustrations,
    input.episodePath
  )) {
    const data = await readIllustration(
      input.work,
      input.images,
      item.imagePath,
      input.notes
    );
    // 画像が無い挿絵は入らない。**ずれの警告も出さない**——入らなかった
    // ものの位置を言われても、作者にできることが増えない
    if (!data) continue;

    if (item.afterParagraph > paragraphs) {
      input.notes.push(
        describePlacementOverflow(input.heading, {
          kind: "illustration",
          afterParagraph: item.afterParagraph,
        })
      );
    }
    illustrations.push({
      afterParagraph: item.afterParagraph,
      sourcePath: item.imagePath,
      data,
      caption: item.caption,
    });
  }

  const pageBreaks: number[] = [];
  for (const item of placementsIn(input.config.pageBreaks, input.episodePath)) {
    if (item.afterParagraph > paragraphs) {
      input.notes.push(
        describePlacementOverflow(input.heading, {
          kind: "pageBreak",
          afterParagraph: item.afterParagraph,
        })
      );
    }
    pageBreaks.push(item.afterParagraph);
  }

  return { illustrations, pageBreaks };
}

/**
 * 面の並びを、中身つきで集める（設計書6.65.15）。
 *
 * **読めなかった面だけを外す。** 口絵の画像が1枚無い、あとがきをまだ
 * 書いていない——どれも本ごと出ないほうが困る（挿絵と同じ流儀）。
 * 外したことは通知に積むが、**あとがきの原稿がまだ無いときだけは黙る**
 * ——既定の並びにはあとがきの面が入っているので、書かない作者にも
 * 毎回言うことになるからである。
 *
 * **保留の面は、ここへ来る前に落とす**（設計書6.65.15の段D）。中身を読みに
 * 行かないので画像1枚ぶんの手間も省けるし、**外したことも言わない**
 * ——作者が自分で保留にしたのだから、書き出すたびに知らせる用は無い
 * （読めなかった面の通知と混ざると、直すべきものが埋もれる）。
 */
async function collectBlocks(input: {
  work: WorkEntry;
  config: BookConfig;
  settings: string;
  images: Map<string, Uint8Array | null>;
  notices: string[];
}): Promise<EpubBlock[]> {
  const blocks: EpubBlock[] = [];

  for (const block of activeBookBlocks(resolveBookBlocks(input.config))) {
    if (block.type === "frontIllustration" || block.type === "sectionArt") {
      const label = BOOK_BLOCK_LABELS[block.type];
      const data = await readWorkImage({
        work: input.work,
        images: input.images,
        imagePath: block.imagePath,
        label,
        skipped: `この${label}の面は入れていません。`,
        notes: input.notices,
      });
      if (!data) continue;
      blocks.push({
        type: block.type,
        sourcePath: block.imagePath,
        data,
        caption: block.caption,
      });
      continue;
    }

    if (block.type === "afterword") {
      const text = await readAfterword(input.work, input.settings, input.notices);
      if (text === null) continue;
      blocks.push({
        type: "afterword",
        // `.md` なので `{漢字|かんじ}` の記法で読む（本文と同じ見分け方）
        notation: notationModeFor(AFTERWORD_FILE),
        text,
      });
      continue;
    }

    blocks.push({ type: block.type });
  }

  return blocks;
}

/**
 * あとがきの原稿を読む（設計書6.65.15）。**入らないときは null。**
 *
 * - まだ無い … 黙って面を出さない（上の説明のとおり）
 * - 読めない・競合がある … 通知に出して面を出さない
 * - 中身が空 … 通知に出す（作者は書いたつもりでいる）
 *
 * 空かどうかは**本へ出る段落があるか**で見る。付箋（`//`）だけの雛形は
 * 本に1文字も出ないので、書いていないのと同じに扱う（本の側の判断と
 * 揃える。`core/epubPackage.ts`）。
 */
async function readAfterword(
  work: WorkEntry,
  settings: string,
  notices: string[]
): Promise<string | null> {
  const target = path.join(settings, BOOK_DIR, AFTERWORD_FILE);
  const where = `設定/${BOOK_DIR}/${AFTERWORD_FILE}`;

  let file: TextFileContent;
  try {
    file = await readTextFile(target);
  } catch (error) {
    if (
      error instanceof vscode.FileSystemError &&
      error.code === "FileNotFound"
    ) {
      return null;
    }
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("あとがきの読み込み", { 作品: work.title, 内容: message });
    notices.push(`${where} を読み込めませんでした。あとがきの面は入れていません。`);
    return null;
  }

  // 未解決の競合をそのまま組まない（本文とまったく同じ扱い）
  if (file.hasConflictMarkers) {
    notices.push(
      `${where} は、どちらの文を残すか決まっていないため、あとがきの面は入れていません。`
    );
    return null;
  }

  if (countParagraphs(file.text, await readMemoMarkers(work)) === 0) {
    notices.push(
      `${where} にまだ本文がないため、あとがきの面は入れていません。`
    );
    return null;
  }

  return file.text;
}

/**
 * 登場人物一覧に載せる人を集める（設計書6.65.11）。
 *
 * **台帳は読むだけで、1文字も書き換えない**（原稿と同じ扱い）。
 *
 * **台帳が読めなくても本は出す。** 人物一覧が入らなかったことを伝えて、
 * 残りの面で本を組む——設定資料の不具合で本文が配れなくなるほうが困る。
 */
async function collectCharacters(
  work: WorkEntry,
  showIcons: boolean,
  notices: string[]
): Promise<EpubBookCharacter[]> {
  let loaded: Awaited<ReturnType<CharacterStore["loadAll"]>>;
  try {
    loaded = await new CharacterStore(work).loadAll();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("登場人物一覧の読み込み", { 作品: work.title, 内容: message });
    notices.push(
      `登場人物の設定を読み込めませんでした（${message}）。登場人物一覧は入れていません。`
    );
    return [];
  }

  // 壊れた人物ファイルは `loadAll` が読み飛ばす。**黙って減らさない**
  if (loaded.errors.length > 0) {
    notices.push(
      `登場人物の設定のうち${loaded.errors.length}件は読み込めなかったため、一覧に含まれていません` +
        `（${loaded.errors.map((entry) => entry.file).join("、")}）。`
    );
  }

  const selected = selectBookCharacters(loaded.characters);
  if (selected.length === 0) {
    notices.push(
      "登場人物一覧に掲載できる人物がいませんでした" +
        "（対象は「登場済み・モブでない・公開」の人物に限ります）。"
    );
    return [];
  }

  const characters: EpubBookCharacter[] = [];
  /** 読んだ人物イラスト。同じ絵を2人で使うことは無いが、読み直しは避ける */
  const icons = new Map<string, Uint8Array | null>();

  /**
   * 素材置き場の索引（作者の指定、2026-09-13）。**添えるときだけ作る**
   * ——イラストを出さない本のためにフォルダーを掘っても意味が無い。
   */
  const iconIndex = showIcons
    ? buildCharacterIconIndex(await collectMaterialImages(work.folderPath))
    : new Map<string, string>();

  for (const character of selected) {
    const entry = toCharacterEntry(character);
    const iconPath = showIcons
      ? resolveCharacterIconPath(character, iconIndex)
      : null;
    // **イラストが読めなくても、その人を落とさない。** 名前だけ載せる
    const data = iconPath
      ? await readCharacterIcon(work, icons, iconPath, notices)
      : null;

    characters.push({
      name: entry.name,
      reading: entry.reading,
      summary: entry.summary,
      icon: iconPath && data ? { sourcePath: iconPath, data } : null,
    });
  }

  return characters;
}

/**
 * 人物イラストを読む。**読めなければ null**（その人物は名前だけ）。
 *
 * 1枚につき1度だけ伝える（挿絵と同じ）。
 */
async function readCharacterIcon(
  work: WorkEntry,
  icons: Map<string, Uint8Array | null>,
  iconPath: string,
  notices: string[]
): Promise<Uint8Array | null> {
  const cached = icons.get(iconPath);
  if (cached !== undefined) return cached;

  // **本を組む前に種類を確かめる。** 組み立ての途中で落ちると、
  // イラスト1枚のために本そのものが出ない
  try {
    imageMediaType(iconPath, "人物イラスト");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notices.push(`${message}この人物は名前だけにしました。`);
    icons.set(iconPath, null);
    return null;
  }

  try {
    const data = await vscode.workspace.fs.readFile(
      path.toUri(path.join(work.folderPath, iconPath))
    );
    icons.set(iconPath, data);
    return data;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("人物イラストの読み込み", {
      作品: work.title,
      場所: iconPath,
      内容: message,
    });
    notices.push(
      `人物イラスト「${iconPath}」を読み込めませんでした。この人物は名前だけにしました。`
    );
    icons.set(iconPath, null);
    return null;
  }
}

/**
 * 同梱する書体を読む（設計書6.65.11）。
 *
 * **読めなければ組み込まずに本を出す。** 字が変わらないだけで、本文は
 * 読める（`serif` が最後に控えている）。黙って落とさず、通知に出す。
 *
 * **ライセンスの確認はしない・できない。** 埋め込みが許諾されているかは
 * 作者の責任である（設計書6.65.3。画面に注意書きを常に出してある）。
 */
async function collectFonts(
  work: WorkEntry,
  fonts: BookConfig["fonts"],
  notices: string[]
): Promise<EpubFonts> {
  return {
    body: await readFont(work, fonts.body, "本文用の書体", notices),
    heading: await readFont(work, fonts.heading, "見出し用の書体", notices),
  };
}

/**
 * 飾りの図録を集める（設計書6.65.17）。**書体・挿絵と同じ流儀**である。
 *
 * **飾りのために本を止めない。** フォルダーが読めない・SVGが検査に落ちた・
 * 設計図の id が図録に無い——どれも本は出し、何が入らなかったかを完了通知で
 * 伝える。飾り1つのために本そのものが出ないほうが困る。
 */
async function collectOrnaments(
  work: WorkEntry,
  settings: string,
  config: BookConfig,
  notices: string[]
): Promise<readonly OrnamentDef[]> {
  let collected: OrnamentCatalogue;
  try {
    collected = await collectOrnamentCatalogue(settings);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("飾りの読み込み", { 作品: work.title, 内容: message });
    notices.push(
      "飾りのフォルダーを読み込めませんでした。組み込みの飾りだけで組んでいます。"
    );
    return BUILTIN_ORNAMENTS;
  }

  for (const item of collected.rejected) {
    notices.push(`飾り「${item.id}.svg」は本に入れられません：${item.reason}`);
  }

  // **設計図に書いてあるのに図録に無い飾り**（共通フォルダーを外した、
  // 作品の飾りを消した）。本では「なし」になるので、黙って出さない
  const unknown = unknownOrnamentIds(
    [config.tocOrnament, config.colophonOrnament, config.titlePageOrnament],
    collected.catalogue
  );
  if (unknown.length > 0) {
    const message = `設計図の飾り「${unknown.join(
      "」「"
    )}」が見つかりませんでした。その面は飾りなしで組んでいます。`;
    useLogFile(work.folderPath);
    logFailure("飾りの照合", { 作品: work.title, 内容: message });
    notices.push(message);
  }

  return collected.catalogue;
}

async function readFont(
  work: WorkEntry,
  relativePath: string | null,
  label: string,
  notices: string[]
): Promise<EpubFont | null> {
  if (!relativePath) return null;

  // 種類は book.json の検証も見ているが、手編集されるJSONなので
  // 組み立ての前にもう一度確かめる（表紙・挿絵と同じ）
  try {
    fontMediaType(relativePath, label);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notices.push(`${message}この書体は組み込んでいません。`);
    return null;
  }

  try {
    return {
      fileName: relativePath,
      data: await vscode.workspace.fs.readFile(
        path.toUri(path.join(work.folderPath, relativePath))
      ),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(work.folderPath);
    logFailure("書体の読み込み", {
      作品: work.title,
      場所: relativePath,
      内容: message,
    });
    notices.push(
      `${label}「${relativePath}」を読み込めませんでした。この書体は組み込んでいません。`
    );
    return null;
  }
}

/**
 * 挿絵の画像を読む。**読めなければ null**（その挿絵だけ飛ばす）。
 *
 * 同じ絵を何度でも使えるので、読んだ結果は覚えておく。読めなかったことも
 * 覚えて、1枚につき1度だけ伝える（同じ絵を10か所で使っていたら10回
 * 叱られる、ということにしない）。
 */
async function readIllustration(
  work: WorkEntry,
  images: Map<string, Uint8Array | null>,
  imagePath: string,
  notes: string[]
): Promise<Uint8Array | null> {
  return readWorkImage({
    work,
    images,
    imagePath,
    label: "挿絵",
    skipped: "この挿絵は飛ばしました。",
    notes,
  });
}

/**
 * 作品フォルダの中の画像を1枚読む。**読めなければ null。**
 *
 * 挿絵（設計書6.65.10）と口絵・扉絵（6.65.15）が共に使う。**呼び分けるのは
 * 呼び名と、入らなかったときの言い方だけ**にしてある——同じ失敗を2通りの
 * 言葉で伝えると、作者は別のことが起きたと読む。
 */
async function readWorkImage(input: {
  work: WorkEntry;
  /** 読んだ画像の覚え。読めなかったことも覚える（1枚につき1度だけ言う） */
  images: Map<string, Uint8Array | null>;
  imagePath: string;
  label: string;
  /** 入らなかったことの言い方（「この挿絵は飛ばしました。」） */
  skipped: string;
  notes: string[];
}): Promise<Uint8Array | null> {
  const cached = input.images.get(input.imagePath);
  if (cached !== undefined) return cached;

  // **本を組む前に種類を確かめる。** 組み立ての途中で落ちると、
  // 画像1枚のために本そのものが出ない
  try {
    imageMediaType(input.imagePath, input.label);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    input.notes.push(`${message}${input.skipped}`);
    input.images.set(input.imagePath, null);
    return null;
  }

  try {
    const data = await vscode.workspace.fs.readFile(
      path.toUri(path.join(input.work.folderPath, input.imagePath))
    );
    input.images.set(input.imagePath, data);
    return data;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    useLogFile(input.work.folderPath);
    logFailure("画像の読み込み", {
      作品: input.work.title,
      種類: input.label,
      場所: input.imagePath,
      内容: message,
    });
    input.notes.push(
      `${input.label}の画像「${input.imagePath}」を読み込めませんでした。${input.skipped}`
    );
    input.images.set(input.imagePath, null);
    return null;
  }
}

/** `設定/` の場所。作品設定でフォルダ名を変えていればそれに従う */
async function settingsDir(work: WorkEntry): Promise<string> {
  return workPaths(work, await readWorkConfig(work)).settings;
}

/**
 * 本の設計図を読む。**無ければ作品名から既定値**、壊れていれば例外。
 */
async function readBookConfig(work: WorkEntry): Promise<BookConfig> {
  const target = path.join(await settingsDir(work), BOOK_DIR, BOOK_FILE);

  let bytes: Uint8Array;
  try {
    bytes = await vscode.workspace.fs.readFile(path.toUri(target));
  } catch (error) {
    if (
      error instanceof vscode.FileSystemError &&
      error.code === "FileNotFound"
    ) {
      return defaultBookConfig(work.title);
    }
    throw error;
  }

  return parseBookConfig(
    JSON.parse(new TextDecoder().decode(bytes)),
    work.title
  );
}

/** 書き出し先。**新規作成だけ**を使い、名前がぶつかったら別名にする */
async function writeExport(work: WorkEntry, epub: Uint8Array): Promise<string> {
  const config = await readWorkConfig(work);
  const directory = path.join(workPaths(work, config).aiwriter, EXPORT_DIR);
  await vscode.workspace.fs.createDirectory(path.toUri(directory));

  const target = await freshExportPath(directory, new Date());
  await atomicWriteFile(target, epub, { mode: "create" });
  return target;
}

/** 組み直せるものの置き場所。`.gitignore` で除外済み（PDF出力と同じ） */
const EXPORT_DIR = "exports";

/** まだ使われていない保存先を決める。名前の作り方は `timestampedFileName.ts` */
async function freshExportPath(directory: string, at: Date): Promise<string> {
  for (const name of timestampedFileNameCandidates("電子書籍", at, ".epub")) {
    const target = path.join(directory, name);
    try {
      await vscode.workspace.fs.stat(path.toUri(target));
    } catch {
      // 読めない＝まだ無い。ここへ書く
      return target;
    }
  }
  throw new Error("書き出し先の名前を決められませんでした。");
}

/**
 * `dcterms:modified` の形（`2026-09-03T01:23:45Z`）。
 *
 * **ミリ秒は付けない。** EPUB3の仕様が秒までと決めており、
 * `toISOString()` そのままだと検証器（epubcheck）が警告を出す。
 */
function isoSeconds(at: Date): string {
  return `${at.toISOString().slice(0, 19)}Z`;
}
