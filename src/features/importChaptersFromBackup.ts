import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import * as path from "../core/paths";
import type { WorkEntry } from "../models/types";
import type { Chapter, ChapterSet } from "../models/chapter";
import { siteProfile, type PostingLedger } from "../models/posting";
import { planOutlineEpisodeIds, type OutlineEpisodeIdEntry } from "../core/postedEnvelope";
import {
  applyQueuedPostingUpdates,
  isPostingKitActive,
  queuePostingUpdate,
  type QueuedPostingUpdate,
} from "./postingKitSession";
import { ChapterStore, ChapterStoreError } from "../core/chapterStore";
import { episodePathFor } from "../core/bookStore";
import {
  addMissingChapters,
  replaceChapters,
  describeChapterImportPlan,
  localOutlineOf,
  matchOutlineEpisodes,
  planChapterImport,
  type ChapterImportPlan,
  type LocalOutlineSource,
  type OutlineEpisode,
} from "../core/chapterOutline";
import { parseChaptersClipboard } from "../core/chapterEnvelope";
import { formatChapterLabel } from "../core/episodeLabel";
import { logFailure, logLine, useLogFile } from "../core/logger";
import { PostingStore, PostingStoreError } from "../core/postingStore";
import { scanWork } from "../core/scanner";
import { unreadableFolderStop } from "../core/unreadableFolders";
import { readTextFile } from "../core/textFile";
import { readWorkFormat } from "../core/workFormatStore";
import {
  BACKUP_FILE_EXTENSIONS,
  inspectWorkBackup,
  WorkZipError,
} from "../core/workZip";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { confirmRun, confirmRunOrChoose, notifyDone } from "../views/notify";
import { withProgress } from "../views/progress";
import { showBackupOpenDialog } from "./backupPickFolder";
import { keysForHost } from "../core/keyLabels";

/**
 * バックアップから章立てだけを取り込む（残課題 B7。設計書6.66.6）。
 *
 * 作者の問い（2026-09-23）：「なろうやカクヨムのバックアップから章立ては
 * 読み取れませんでしたか？」
 *
 * ## 出どころ
 *
 * - **小説家になろう・アルファポリス**：バックアップのファイル（ZIP／.txt）を選ぶ。
 *   章の題はバックアップの中にある（`WorkZipInspection.outline`）
 * - **カクヨム**：バックアップに章が無い。ヘルパーが作品管理の画面の「大見出し」を
 *   読んでクリップボードへ置く（`chapterEnvelope.ts`）。ヘルパーから呼ばれたときは
 *   `vscode://…/import-chapters` で始まる
 *
 * ## 守り（実装ルール1・2）
 *
 * - **本文には1文字も触らない。** 書くのは `設定/章立て.json` だけ（`ChapterStore`）
 * - **章立てが既にあれば上書きしない。** 違いを並べ、「足りない章だけ足す」
 *   「置き換える」「やめる」から作者が選ぶ
 * - **話を推測で割り当てない。** 合わない話が1つでもあれば、一覧で見せて止める
 *   （照らし方は `chapterOutline.ts` の1か所）
 * - 確認のあいだに外で章立てが変わっていれば、`ChapterStore` の照合が保存を止める
 *
 * AIは呼ばない。
 */

/** 取り込んだあとにすること（作品一覧を作り直す） */
export interface ChapterImportDeps {
  /** 登録された作品（ヘルパーから呼ばれたとき、どの作品かを探す） */
  listWorks(): readonly WorkEntry[];
  /** 章立てを書き換えたあと */
  afterChange(work: WorkEntry): void;
}

/**
 * 作品一覧・詳細メニューの「章立て取込（バックアップから）」。
 *
 * @returns 章立てを書き換えたか
 */
export async function importChaptersFromBackup(work: WorkEntry): Promise<boolean> {
  const source = await showQuickPickKeepingFocus(
    [
      {
        label: "バックアップのファイルから",
        description: "小説家になろう・アルファポリス",
        detail: "ダウンロードしたバックアップ（ZIP／テキスト）の章の見出しを読み込みます。",
        value: "file" as const,
      },
      {
        label: "ヘルパーで読んだ章立てから",
        description: "カクヨム",
        detail:
          "カクヨムのバックアップには章が入っていません。作品管理の画面で、" +
          keysForHost("統合小説執筆環境ヘルパーの右クリック「章立てを統合小説執筆環境へ渡す」を押してから選んでください（クリップボードから読み込みます）。"),
        value: "clipboard" as const,
      },
      cancelItem("取りやめる"),
    ],
    {
      title: `「${work.title}」に章立てを取り込む（原稿は書き換えません）`,
      placeHolder: "章立ての読み込み元を選んでください",
      ignoreFocusOut: true,
    }
  );
  if (!source || isCancelItem(source) || !("value" in source)) return false;

  const outline =
    source.value === "file"
      ? await outlineFromBackupFile()
      : await outlineFromClipboard(work);
  if (!outline) return false;
  const changed = await applyChapterOutline(work, outline.outline, outline.sourceName);
  // ヘルパーの章立てには話の番号も載る（6.68.8）。章立てを書いたかに関わらず写す
  if (source.value === "clipboard") {
    await recordOutlineEpisodeIds(work, outline.outline, outline.droppedEpisodeIds ?? 0);
  }
  return changed;
}

/**
 * ヘルパーから呼ばれたとき（`vscode://nonahisa.novel-ai-assistant/import-chapters`）。
 *
 * **作品は作品IDで探す。** 投稿サイトの設定にカクヨムの作品IDを登録した作品が
 * ちょうど1つならそこへ、そうでなければ作者に選んでもらう（推し量って決めない）。
 */
export async function importChaptersFromHelper(deps: ChapterImportDeps): Promise<void> {
  /*
    **届いたことを最初に記録する**（2026-10-11 実機）。読者の反応の受け口は「呼び出しで受けました」と
    残すのに、章立ては黙っていた。作者が「章の確認が出なかった」と言ったとき、呼び出しが
    VS Code まで届かなかったのか、届いてから止まったのかを記録から分けられなかった。
  */
  useLogFile(undefined);
  logLine("ヘルパーから章立ての呼び出しを受けました。");
  const read = await readChaptersClipboard("uri");
  if (!read) return;

  const works = deps.listWorks();
  if (works.length === 0) {
    void vscode.window.showInformationMessage(
      "章立てを取り込む作品がありません。先に作品を登録してください。"
    );
    return;
  }
  const byId = read.workId ? await workByKakuyomuId(works, read.workId) : undefined;
  useLogFile(undefined);
  logLine(
    `章立て（${read.outline.length}話、カクヨムの作品ID ${read.workId ?? "なし"}）を` +
      (byId
        ? `「${byId.title}」へ当てます。`
        : "読みました。作品IDで決まらなかったので、取り込む作品を選んでもらいます。")
  );
  const work = byId ?? (await askWork(works));
  if (!work) return;

  const chaptersChanged = await applyChapterOutline(work, read.outline, "カクヨムの作品管理の画面");
  /*
    **話の番号は章立てとは別に写す**（6.68.8）。取りこぼしを埋めるのは、章立てが前と同じで
    章立ての取り込みが何もせずに終わる回（いちばん多い）なので、その結果を待たずに走らせる
  */
  const idsChanged = await recordOutlineEpisodeIds(work, read.outline, read.droppedEpisodeIds);
  if (chaptersChanged || idsChanged) deps.afterChange(work);
}

/**
 * 新しく取り込んだ作品に、バックアップの章立てを置く（`importWorkFromZip.ts` から）。
 *
 * **訊かずに立てる。** いま作ったばかりの作品で、作者が付けた章はまだ無い
 * ——確認を1つ増やすより、立てたことを記録と知らせで言うほうが「打鍵ゼロ」（6.99）に
 * 合う。それでも**章立てが空でなければ触らない**（念のための守り。実装ルール2）。
 *
 * **合本のままでは章の2つ目以降を置けない**（章立てはファイルしか指せない。6.66.4）。
 * なろう・アルファポリスの取り込みは合本1つを置くので、章が2つ以上あれば
 * 立てずに、「話ごとのファイル分割」で章が立つことを伝える（分ける操作が
 * 同じ見出しから章を立てる。`collectedSections.ts` の `planSplitSections`）。
 * 取り込みで勝手に分けないのは、取り込みが原稿を1文字も変えずに置く約束だから（6.66.5）。
 *
 * @returns 記録と知らせに書く一文。章の見出しが無ければ undefined
 */
export async function placeImportedChapters(
  work: WorkEntry,
  outline: readonly OutlineEpisode[]
): Promise<{ readonly created: number; readonly note: string } | undefined> {
  if (!outline.some((episode) => episode.part !== null)) return undefined;
  try {
    const store = new ChapterStore(work);
    const set = await store.load();
    if (set.chapters.length > 0) return undefined;
    const plan = planChapterImport({
      outline,
      locals: await readLocalOutline(work),
      existing: set.chapters,
    });
    if (plan.kind === "create") {
      await store.save({ ...set, chapters: [...plan.chapters] });
      return {
        created: plan.chapters.length,
        note:
          `章立てを${plan.chapters.length}個立てました（${plan.chapters
            .slice(0, 3)
            .map((chapter) => `「${chapter.name}」`)
            .join("")}${plan.chapters.length > 3 ? "ほか" : ""}）。` +
          "章立ての記録に保存しただけで、原稿は書き換えていません。",
      };
    }
    if (plan.kind === "insideCollected") {
      return {
        created: 0,
        note:
          `章の見出しが${plan.count}個あります。全話が1つのファイルに入っているため、章立てはまだ立てていません。` +
          keysForHost("作品一覧でそのファイルを右クリックして「話ごとのファイル分割」を選ぶと、分けるときに章も立ちます。"),
      };
    }
    // 題だけが違う話（titleByNumber）も、ここでは訊けないので立てない。
    // 話数で当てるのは作者が選んだときだけ（メニューの取り込みでは確かめる窓が出る）
    return {
      created: 0,
      note:
        "バックアップに章の見出しはありますが、章立ては立てませんでした。" +
        keysForHost("作品を右クリックして「章立て取込（バックアップから）」を選ぶと、理由を確認できます。"),
    };
  } catch (error) {
    // **章が立たなくても、取り込みそのものは成り立っている**（下書きと同じ扱い）
    report("取り込んだ作品の章立て", work, error);
    return {
      created: 0,
      note: "章立てを立てられませんでした（記録に理由を残しました）。「章立て取込（バックアップから）」でもう一度お試しください。",
    };
  }
}

/* ── 読む ─────────────────────────────────────────────── */

interface OutlineSource {
  readonly outline: readonly OutlineEpisode[];
  /** 確認の画面に出す出どころの名前 */
  readonly sourceName: string;
  /** ヘルパーの章立てで、形が崩れていて捨てた話の番号の数（6.68.8） */
  readonly droppedEpisodeIds?: number;
}

async function outlineFromBackupFile(): Promise<OutlineSource | undefined> {
  const picked = await showBackupOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: "この章立てを読む",
    title: "章立てを読むバックアップを選ぶ（ZIP／テキスト）",
    filters: { "バックアップ（ZIP／テキスト）": [...BACKUP_FILE_EXTENSIONS] },
  });
  if (!picked) return undefined;
  const filePath = path.fromUri(picked);
  try {
    const bytes = await withProgress("バックアップを読んでいます…", async () =>
      vscode.workspace.fs.readFile(picked)
    );
    // **取り込みと同じ読み方を通す**（`inspectWorkBackup`）。読むだけで、1文字も書かない
    const inspection = inspectWorkBackup(bytes, path.basename(filePath));
    return { outline: inspection.outline, sourceName: path.basename(filePath) };
  } catch (error) {
    if (error instanceof WorkZipError) {
      await vscode.window.showWarningMessage(error.message, {
        modal: true,
        detail: error.detail,
      });
      return undefined;
    }
    useLogFile(undefined);
    logFailure("章立ての取り込み：バックアップを読めなかった", {
      ファイル: filePath,
      詳細: error instanceof Error ? error.message : String(error),
    });
    void vscode.window.showErrorMessage(
      `バックアップを読み込めませんでした：${error instanceof Error ? error.message : String(error)}`
    );
    return undefined;
  }
}

/**
 * メニューから選んだ作品へ、クリップボードの章立てを当てる。
 *
 * **作品IDが食い違えば止める。** 選んだ作品にカクヨムの作品IDが登録してあり、
 * ヘルパーが読んだ画面の作品IDと違うなら、別の作品の章立てである。
 * 題の照らし合わせで止まることも多いが、ここで先に言うほうが作者に分かりやすい。
 */
async function outlineFromClipboard(work: WorkEntry): Promise<OutlineSource | undefined> {
  const read = await readChaptersClipboard("menu");
  if (!read) return undefined;
  if (read.workId) {
    let known: string | undefined;
    try {
      known = siteProfile(await new PostingStore(work).load(), "kakuyomu")?.workId?.trim();
    } catch {
      // 投稿の記録を読めなければ、作品IDでは確かめない（題と話数の照らし合わせは通る）
    }
    if (known && known !== read.workId) {
      void vscode.window.showWarningMessage(
        `クリップボードの章立ては、別の作品（カクヨムの作品ID ${read.workId}）のものです。` +
          `「${work.title}」に登録されている作品IDは ${known} です。取り込みませんでした。`
      );
      return undefined;
    }
  }
  return {
    outline: read.outline,
    sourceName: "カクヨムの作品管理の画面",
    droppedEpisodeIds: read.droppedEpisodeIds,
  };
}

/** クリップボードの章立てを読む。**章立てでなければ中身には触れない**（クリップボードは作者の私物） */
async function readChaptersClipboard(
  trigger: "menu" | "uri"
): Promise<
  | { outline: readonly OutlineEpisode[]; workId: string | null; droppedEpisodeIds: number }
  | undefined
> {
  let text: string;
  try {
    text = await vscode.env.clipboard.readText();
  } catch (error) {
    useLogFile(undefined);
    logLine(
      `章立てを取り込むためにクリップボードを読めませんでした：${
        error instanceof Error ? error.message : String(error)
      }`
    );
    void vscode.window.showWarningMessage(
      "クリップボードを読み込めなかったため、章立てを取り込めませんでした。"
    );
    return undefined;
  }
  const parsed = parseChaptersClipboard(text);
  if (!parsed.ok) {
    // 理由だけを記録する。**クリップボードの中身は残さない**（作者の私物。読者の反応の受け口と同じ線）
    useLogFile(undefined);
    logLine(
      parsed.kind === "invalid"
        ? `クリップボードの章立てを読めませんでした：${parsed.reason}`
        : "クリップボードに章立てが入っていませんでした。"
    );
    if (parsed.kind === "invalid") {
      void vscode.window.showWarningMessage(parsed.reason);
      return undefined;
    }
    void vscode.window.showInformationMessage(
      (trigger === "uri"
        ? "クリップボードに章立てがありませんでした。"
        : "クリップボードに、ヘルパーで読んだ章立てがありませんでした。") +
        keysForHost("カクヨムの作品管理の画面を開き、統合小説執筆環境ヘルパーの右クリック「章立てを統合小説執筆環境へ渡す」を押してから、もう一度お試しください。")
    );
    return undefined;
  }
  return {
    outline: parsed.outline,
    workId: parsed.workId,
    droppedEpisodeIds: parsed.droppedEpisodeIds,
  };
}

/* ── 話の番号を投稿の記録へ写す（6.68.8） ──────────────── */

/**
 * ヘルパーの章立ての行の番号（`episodeId`）を、照らせた話のカクヨムの投稿の記録へ写す。
 *
 * - 照らし方は章立てと同じ（題と話数。`matchOutlineEpisodes`）。照らせなかった行の番号は捨てる
 * - 投稿の記録が無い話には付けない（付ける先が無い）
 * - **別の番号がある話は、訊いてから替える**（まとめて1回だけ訊く）。同じ番号が別の話にあれば書かない
 * - 投稿キットの案内が開いている作品には書かず、案内へ預ける（`postingKitSession.ts`）
 * - 書くのは `設定/投稿状態.json` だけ（`PostingStore` の照合つき）。原稿には触らない
 *
 * @returns 投稿の記録を書いたか
 */
async function recordOutlineEpisodeIds(
  work: WorkEntry,
  outline: readonly OutlineEpisode[],
  droppedEpisodeIds: number
): Promise<boolean> {
  useLogFile(work.folderPath);
  if (droppedEpisodeIds > 0) {
    logLine(`章立ての話の番号のうち${droppedEpisodeIds}件は、形が正しくないので読みませんでした。`);
  }
  if (!outline.some((episode) => episode.episodeId)) return false;
  const site = "kakuyomu";

  const store = new PostingStore(work);
  let ledger: PostingLedger;
  try {
    ledger = await store.load();
  } catch (error) {
    // 壊れた台帳は直さずに止める（実装ルール2）。章立ての取り込みは済んでいる
    logFailure("章立ての話の番号：投稿状態の読み込み", {
      作品: work.title,
      種類: error instanceof PostingStoreError ? error.kind : "unknown",
      内容: error instanceof Error ? error.message : String(error),
    });
    void vscode.window.showWarningMessage(
      `投稿の記録を読み込めなかったため、話の番号は記録しませんでした：${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return false;
  }

  const locals = await readLocalOutlineOrWarn(work);
  if (!locals) return false;
  const plan = planOutlineEpisodeIds(outline, matchOutlineEpisodes(outline, locals), ledger, site);
  // どれもサイトの一覧の題と照らした話なので、確かめた印を付ける
  const updateOf = (entry: OutlineEpisodeIdEntry, answered: boolean): QueuedPostingUpdate => ({
    kind: "episode",
    site,
    target: entry.target,
    episodeId: entry.episodeId,
    allowReplace: answered,
    label: entry.label,
    checked: true,
    ...(answered ? { takeFromOthers: true } : {}),
  });
  const updates: QueuedPostingUpdate[] = plan.add.map((entry) => updateOf(entry, false));

  // 食い違いは、別の番号が付いている話と、番号が別の話の記録に付いている話の2通り。1度にまとめて訊く
  const differing = [
    ...plan.replace.map((entry) => ({ entry, now: `記録 ${entry.existing}` })),
    ...plan.held.map((entry) => ({ entry, now: `いまは別の話（${entry.holder}）の記録に付いています` })),
  ];
  if (differing.length > 0) {
    const replaceLabel = "届いた番号に替える";
    const answer = await vscode.window.showWarningMessage(
      `${differing.length}話の番号の記録が、カクヨムの作品管理の画面と食い違っています。画面の番号に替えますか？`,
      {
        modal: true,
        detail: differing
          .slice(0, 20)
          .map(({ entry, now }) => `${entry.label}：${now} → 画面 ${entry.episodeId}`)
          .concat(differing.length > 20 ? [`ほか${differing.length - 20}話`] : [])
          .join("\n"),
      },
      replaceLabel
    );
    if (answer === replaceLabel) {
      for (const { entry } of differing) updates.push(updateOf(entry, true));
      logLine(`番号の記録が食い違っていた${differing.length}話を、作者の答えで作品管理の画面の番号に替えます。`);
    } else {
      logLine(`番号の記録が食い違っていた${differing.length}話は、替えませんでした。`);
    }
  }
  for (const entry of plan.taken) {
    logLine(`${entry.label}の番号 ${entry.episodeId} は、同じ画面の別の話にも付いているので、記録しませんでした。`);
  }
  logLine(
    `章立ての話の番号：入れる ${updates.length}話・記録済み ${plan.same}話・投稿の記録が無い ${plan.noPost}話・` +
      `照らせなかった ${plan.unmatched}話・別の話と重なる ${plan.taken.length}話。`
  );

  const notes: string[] = [];
  if (plan.noPost > 0) notes.push(`投稿の記録がない${plan.noPost}話`);
  if (plan.unmatched > 0) notes.push(`手元の話と照合できなかった${plan.unmatched}話`);
  if (plan.taken.length > 0) notes.push(`同じ番号が2つの話に付いていた${plan.taken.length}話`);
  if (droppedEpisodeIds > 0) notes.push(`番号の形が正しくなかった${droppedEpisodeIds}話`);
  const skipped = notes.length > 0 ? `（${notes.join("・")}は記録していません）` : "";

  // 前から正しかった番号には、確かめた印だけを足す。件数には入れない（番号は変わらない）
  const confirms = plan.confirm.map((entry) => updateOf(entry, false));
  if (updates.length === 0 && confirms.length === 0) {
    if (notes.length > 0) {
      void vscode.window.showInformationMessage(`カクヨムの話の番号は記録しませんでした${skipped}。`);
    }
    return false;
  }

  if (await queueUpdatesIfKitActive(work, [...updates, ...confirms])) {
    if (updates.length === 0) return false;
    void vscode.window.showInformationMessage(
      `カクヨムの話の番号（${updates.length}話）を受信しました。投稿キットの案内を終えるときに記録します${skipped}。`
    );
    return false;
  }
  const applied = applyQueuedPostingUpdates(ledger, [...updates, ...confirms]);
  for (const item of applied.waiting) {
    logLine(`話の番号を記録できませんでした：${item.reason}`);
  }
  if (!applied.changed) return false;
  try {
    await store.save(applied.ledger);
  } catch (error) {
    logFailure("章立ての話の番号：投稿状態の保存", {
      作品: work.title,
      種類: error instanceof PostingStoreError ? error.kind : "unknown",
      内容: error instanceof Error ? error.message : String(error),
    });
    void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    return false;
  }
  if (updates.length === 0) {
    logLine(`前から記録していた${confirms.length}話の番号を、作品管理の画面の題と照らして確かめました。`);
    if (notes.length > 0) {
      void vscode.window.showInformationMessage(`カクヨムの話の番号は、新しく記録していません${skipped}。`);
    }
    return true;
  }
  const written = updates.length - applied.waiting.length;
  // 記録しなかった話があれば、消える知らせだけにせず残る知らせでも言う（黙って捨てない）
  notifyDone(
    `「${work.title}」のカクヨムの話の番号を${written}話分記録しました。` +
      "修正版を出し直すとき、話の編集画面を直接開きます。",
    notes.length > 0 ? [`カクヨムの話の番号を${written}話分記録しました${skipped}。`] : []
  );
  return true;
}

/** 投稿キットの案内が開いていれば預ける（案内の保存を止めないため。6.68.8） */
async function queueUpdatesIfKitActive(
  work: WorkEntry,
  updates: readonly QueuedPostingUpdate[]
): Promise<boolean> {
  if (!isPostingKitActive(work.id)) return false;
  for (const update of updates) await queuePostingUpdate(work.id, update);
  useLogFile(work.folderPath);
  logLine(`投稿キットの案内が開いているので、章立ての話の番号（${updates.length}話）を預かりました。`);
  return true;
}

/* ── 作品へ当てる ─────────────────────────────────────── */

/**
 * 章立てを作品へ当てる。確認を取ってから `ChapterStore` へ書く。
 *
 * @returns 章立てを書き換えたか
 */
export async function applyChapterOutline(
  work: WorkEntry,
  outline: readonly OutlineEpisode[],
  sourceName: string
): Promise<boolean> {
  const store = new ChapterStore(work);
  let set: ChapterSet | null;
  try {
    set = await store.load();
  } catch (error) {
    // **壊れた章立ては直さず止める**（実装ルール2）。計画は unreadable になる
    report("章立ての読み込み", work, error);
    set = null;
  }

  const locals = await readLocalOutlineOrWarn(work);
  if (!locals) return false;
  const plan = planChapterImport({
    outline,
    locals,
    existing: set ? set.chapters : null,
  });
  const chapters = await chooseChapters(work, plan, sourceName);
  if (!chapters || !set) return false;

  try {
    await store.save({ ...set, chapters: [...chapters] });
  } catch (error) {
    report("章立ての保存", work, error);
    void vscode.window.showErrorMessage(
      error instanceof Error ? error.message : String(error)
    );
    return false;
  }
  useLogFile(work.folderPath);
  notifyDone(
    `「${work.title}」の章立てを${chapters.length}個にしました（原稿は書き換えていません）。`
  );
  return true;
}

/**
 * 計画を見せて、書く章立てを決める。**書かないときは undefined。**
 */
async function chooseChapters(
  work: WorkEntry,
  plan: ChapterImportPlan,
  sourceName: string
): Promise<readonly Chapter[] | undefined> {
  const detail = [`読んだ元：${sourceName}`, "", ...describeChapterImportPlan(plan, sourceName)].join("\n");
  switch (plan.kind) {
    case "none":
      void vscode.window.showInformationMessage(
        keysForHost("章の見出しが見つかりませんでした。章は作品一覧の右クリック「ここから新しい章」で付けられます。")
      );
      return undefined;
    case "same":
    case "unreadable":
      void vscode.window.showInformationMessage(describeChapterImportPlan(plan, sourceName).join(""));
      return undefined;
    case "mismatch":
    case "insideCollected":
      await vscode.window.showWarningMessage("章立ては取り込みませんでした。", {
        modal: true,
        detail,
      });
      return undefined;
    case "titleByNumber": {
      /*
        **題だけが違う話は、作者が選んだときだけ話数で当てる**（2026-10-12 作者の裁定）。
        改題した話か、別の話かは作者にしか分からない。当てたあとは、ふだんの取り込みと
        同じ確認（章を立てる／既にある章立てとの違い）へ進む
      */
      const acceptLabel = "話数で当てて取り込む";
      const answer = await vscode.window.showWarningMessage(
        "話数は合いますが、題が違う話があります。話数で当てて取り込みますか？",
        { modal: true, detail },
        acceptLabel,
        "取り込まない"
      );
      useLogFile(work.folderPath);
      if (answer !== acceptLabel) {
        logLine(`章立ての取り込み：題の違う話が${plan.problems.length}話あり、取り込みませんでした。`);
        return undefined;
      }
      logLine(
        `章立ての取り込み：題の違う${plan.problems.length}話を、作者の選択で話数で当てました（` +
          plan.problems.map((problem) => problem.label).join("、") +
          "）。"
      );
      return chooseChapters(work, plan.accepted, sourceName);
    }
    case "create":
      return (await confirmRun(
        `バックアップの章立てから、章を${plan.chapters.length}個立てます。`,
        "章を立てる",
        { detail, work }
      ))
        ? plan.chapters
        : undefined;
    case "differs": {
      const added = addMissingChapters(plan.existing, plan.proposed);
      const canAdd = added.length > plan.existing.length;
      const addLabel = "足りない章だけ足す";
      const replaceLabel = "バックアップの章立てに置き換える";
      const answer = await confirmRunOrChoose(
        "この作品には既に章立てがあります。どうしますか？",
        canAdd ? addLabel : replaceLabel,
        {
          kind: "warning",
          work,
          detail: [
            detail,
            "",
            canAdd
              ? `「${addLabel}」：いまの章は名前も含めてそのまま残り、バックアップにだけある章が加わります。`
              : "",
            `「${replaceLabel}」：いまの章立てをバックアップのものに入れ替えます（話は消えません。この作品にだけある章は削除されます）。`,
          ]
            .filter((line) => line !== "")
            .join("\n"),
          choices: canAdd ? [replaceLabel] : [],
        }
      );
      if (!answer) return undefined;
      const replaced = replaceChapters(plan.existing, plan.proposed);
      if (answer.kind === "run") return canAdd ? added : replaced;
      return answer.label === replaceLabel ? replaced : undefined;
    }
  }
}

/**
 * 手元の話を、作品一覧に出る順で読む。**読めなかったファイルは、ファイル名の話数と題だけで照らす**
 * （1話読めないだけで全体を止めない）。フォルダーごと読めないときは、どの話があるかも
 * 分からないので投げる（文は作者に見せられる形）。
 */
async function readLocalOutline(work: WorkEntry) {
  const scan = await scanWork(work);
  // 抜けた話のある並びで章を当てると、章の始まりが隣の話にずれる（番号の記録も同じ）
  const blocked = unreadableFolderStop("取り込んでいません", work, scan);
  if (blocked) throw new Error(blocked);
  const format = await readWorkFormat(work);
  const sources = await withProgress("この作品の話を読んでいます…", async () => {
    const read: LocalOutlineSource[] = [];
    for (const episode of scan.episodes) {
      read.push({
        relPath: episodePathFor(work.folderPath, episode.filePath),
        label: formatChapterLabel(episode, format) || episode.fileName,
        fileNumber: episode.chapterStart,
        fileSubtitle: episode.subtitle,
        text: await readOrNull(work, episode.filePath),
      });
    }
    return read;
  });
  return localOutlineOf(sources);
}

async function readLocalOutlineOrWarn(
  work: WorkEntry
): Promise<Awaited<ReturnType<typeof readLocalOutline>> | undefined> {
  try {
    return await readLocalOutline(work);
  } catch (error) {
    report("章立ての取り込み：手元の話を読み込めなかった", work, error);
    void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

async function readOrNull(work: WorkEntry, filePath: string): Promise<string | null> {
  try {
    return (await readTextFile(filePath)).text;
  } catch (error) {
    useLogFile(work.folderPath);
    logFailure("章立ての取り込み：話を読めなかった", {
      ファイル: filePath,
      内容: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** 投稿サイトの設定にカクヨムの作品IDを登録した作品が、ちょうど1つならそれ */
async function workByKakuyomuId(
  works: readonly WorkEntry[],
  workId: string
): Promise<WorkEntry | undefined> {
  const found: WorkEntry[] = [];
  for (const work of works) {
    try {
      const ledger = await new PostingStore(work).load();
      if (siteProfile(ledger, "kakuyomu")?.workId?.trim() === workId) found.push(work);
    } catch {
      // 投稿の記録を読めない作品は候補にしない（選ぶ画面には出る）
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

async function askWork(works: readonly WorkEntry[]): Promise<WorkEntry | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      ...works.map((work) => ({ label: work.title, description: work.folderPath, work })),
      cancelItem("取り込まずに終わる"),
    ],
    {
      title: "章立てを取り込む作品（一覧から選びます）",
      placeHolder:
        "カクヨムの章立てを、どの作品へ取り込みますか（投稿サイトの設定に作品IDを登録すると、次からは確認しません）",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked) || !("work" in picked)) return undefined;
  return picked.work;
}

/** 失敗はログに残す（原因にたどり着けるように） */
function report(what: string, work: WorkEntry, error: unknown): void {
  useLogFile(work.folderPath);
  logFailure(what, {
    作品: work.title,
    種類: error instanceof ChapterStoreError ? error.kind : "unknown",
    内容: error instanceof Error ? error.message : String(error),
  });
}
