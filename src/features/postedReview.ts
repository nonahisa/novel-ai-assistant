import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import {
  POSTING_SITES,
  postingEpisodeKey,
  postingSiteInfo,
  type PostingLedger,
  type PostingSiteId,
} from "../models/posting";
import {
  applyReview,
  reviewRows,
  storiesShifted,
  suggestedMoves,
  undoReview,
  type ReviewChoice,
  type ReviewFiles,
  type ReviewRow,
  type ReviewStory,
  type ReviewUndo,
} from "../core/postedReview";
import { RECOVERY_DIRECTORY_NAME, atomicWriteFile } from "../core/atomicWrite";
import { episodePathFor } from "../core/episodePath";
import { hashText } from "../core/hash";
import { isFileNotFound } from "../core/fsErrors";
import { localDateKey } from "../core/localDate";
import { logFailure, useLogFile, workLog } from "../core/logger";
import { readMemoMarkers } from "../core/memoMarkerStore";
import * as path from "../core/paths";
import { postingTextHashes, postingUnitsOf } from "../core/postingBodyHash";
import { PostingStore } from "../core/postingStore";
import { scanWork } from "../core/scanner";
import { readTextFile } from "../core/textFile";
import { unreadableFolderStop } from "../core/unreadableFolders";
import { readWorkFormat } from "../core/workFormatStore";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { whenNoticePicked } from "../views/notify";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { withProgress } from "../views/progress";
import { postingLabelOf } from "./postingKit";
import { isPostingKitActive } from "./postingKitSession";

/**
 * 「投稿済みの見直し」（設計書6.68.11）。話ごとの「投稿済み」の付け外しと、別の話に付いた印の移し替え。
 *
 * **投稿サイトには触らない。** 変えるのは、こちらの投稿の記録だけ。自動では移さず、変える前に何が起きるかを見せ、
 * 直前の1回は元に戻せる
 */
const TITLE = "投稿済みの見直し";
const UNDO_FILE = "投稿済みの見直し.json";
const UNDO_LABEL = "元に戻す";
/** 確かめの窓に名前を並べる話の数 */
const NAMED = 10;

interface Stories {
  list: ReviewStory[];
  files: ReviewFiles;
}

const undoPath = (work: WorkEntry): string => path.join(work.folderPath, RECOVERY_DIRECTORY_NAME, UNDO_FILE);

/** @returns 投稿の記録を変えたか */
export async function reviewPosted(work: WorkEntry): Promise<boolean> {
  if (blockedByKit(work)) return false;
  const store = new PostingStore(work);
  try {
    const ledger = await store.load();
    const sites = POSTING_SITES.map((site) => site.id).filter(
      (id) => ledger.sites.some((entry) => entry.site === id) || ledger.posts.some((post) => post.site === id)
    );
    if (sites.length === 0) {
      void vscode.window.showInformationMessage(
        `「${work.title}」には投稿先も投稿の記録もありません。「投稿サイト設定」で投稿先を登録してからお試しください。`
      );
      return false;
    }
    const undo = await readUndo(work);
    const site = await pickSite(work, ledger, sites, undo);
    if (site === undefined) return false;
    if (site === "undo") return await undoLast(work);
    const stories = await readStories(work);
    if (!stories) return false;
    const rows = reviewRows(ledger, site, stories.list);
    const choice = await decide(work, site, rows, stories.list);
    if (!choice) return false;
    if (choice.add.length + choice.remove.length + choice.move.length === 0) {
      void vscode.window.showInformationMessage("投稿の記録は変えていません（付け外しがありませんでした）。");
      return false;
    }
    if (!(await confirmChoice(work, site, rows, choice, stories.list))) return false;
    // 確かめの窓を開いている間に、投稿の案内が始まっていることがある
    if (blockedByKit(work)) return false;

    const at = new Date().toISOString();
    const { ledger: next, change } = applyReview(ledger, site, choice, at);
    // **控えを先に書く。** 書けなければ記録も変えない（外した番号は、控えが無いと戻せない）
    const previous = await readBytes(undoPath(work));
    await writeUndo(work, { schemaVersion: "1", at, change, files: stories.files });
    try {
      await store.save(next);
    } catch (error) {
      await restoreUndo(work, previous);
      throw error;
    }
    const summary = `${postingSiteInfo(site).label}の「投稿済み」を見直しました（${countsOf(choice)}）。`;
    workLog(work.folderPath).step(`${work.title}：${summary}`);
    whenNoticePicked(
      vscode.window.showInformationMessage(`${summary}投稿サイトの話は変わりません。`, UNDO_LABEL),
      async (picked) => {
        if (picked === UNDO_LABEL && (await undoLast(work))) await vscode.commands.executeCommand("novelai.refresh");
      },
      { label: TITLE, workFolder: work.folderPath }
    );
    return true;
  } catch (error) {
    await fail(work, error);
    return false;
  }
}

function blockedByKit(work: WorkEntry): boolean {
  if (!isPostingKitActive(work.id)) return false;
  void vscode.window.showWarningMessage(
    `「${work.title}」の投稿の案内が開いているため、投稿済みの記録は変えていません。案内を終えてから、もう一度お試しください。`
  );
  return true;
}

async function fail(work: WorkEntry, error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  useLogFile(work.folderPath);
  logFailure(TITLE, { 作品: work.title, 内容: message });
  await vscode.window.showErrorMessage(`投稿の記録は変えていません。${message}`);
}

const countsOf = (choice: ReviewChoice): string =>
  [
    choice.move.length > 0 ? `移した ${choice.move.length}話` : "",
    choice.remove.length > 0 ? `外した ${choice.remove.length}話` : "",
    choice.add.length > 0 ? `付けた ${choice.add.length}話` : "",
  ].filter(Boolean).join("・");

async function pickSite(
  work: WorkEntry,
  ledger: PostingLedger,
  sites: readonly PostingSiteId[],
  undo: ReviewUndo | undefined
): Promise<PostingSiteId | "undo" | undefined> {
  if (sites.length === 1 && !undo) return sites[0];
  const picked = await showQuickPickKeepingFocus(
    [
      ...sites.map((site) => ({
        label: postingSiteInfo(site).label,
        description: `投稿済み ${ledger.posts.filter((post) => post.site === site).length}件`,
        pick: site as PostingSiteId | "undo",
      })),
      ...(undo
        ? [{
            label: "$(discard) 前回の見直しを元に戻す",
            description: `${localDateKey(new Date(undo.at))}・${postingSiteInfo(undo.change.site).label}`,
            pick: "undo" as const,
          }]
        : []),
      cancelItem(),
    ],
    { title: `${work.title}：${TITLE}`, placeHolder: "見直す投稿先を選んでください", ignoreFocusOut: true }
  );
  return picked && !isCancelItem(picked) && "pick" in picked ? picked.pick : undefined;
}

/** 全部の話を読み、本文の印を取る。読めない話・残す文が決まっていない話は、印なしの行にする */
async function readStories(work: WorkEntry): Promise<Stories | undefined> {
  const scan = await scanWork(work);
  const blocked = unreadableFolderStop("投稿済みの見直しを始めていません", work, scan);
  if (blocked) {
    void vscode.window.showWarningMessage(blocked);
    return undefined;
  }
  const [format, markers] = [await readWorkFormat(work), await readMemoMarkers(work)];
  const stories: Stories = { list: [], files: {} };
  await withProgress("投稿したときの本文と、いまの話を見比べています…", async () => {
    for (const episode of scan.episodes) {
      const episodePath = episodePathFor(work.folderPath, episode.filePath);
      try {
        const { text, hasConflictMarkers } = await readTextFile(episode.filePath);
        stories.files[episodePath] = hashText(text);
        for (const unit of postingUnitsOf(text, episode.subtitle).units) {
          stories.list.push({
            target: { episodePath, ...(unit.collected ?? {}) },
            label: postingLabelOf(episode, unit.collected, format),
            ...(hasConflictMarkers ? {} : { hashes: postingTextHashes(unit.subtitle, unit.body, markers) }),
          });
        }
      } catch (error) {
        logFailure(`${TITLE}（本文の読み込み）`, { ファイル: episode.fileName, 内容: error instanceof Error ? error.message : String(error) });
        stories.list.push({ target: { episodePath }, label: postingLabelOf(episode, undefined, format) });
      }
    }
  });
  return stories;
}

async function decide(
  work: WorkEntry,
  site: PostingSiteId,
  rows: readonly ReviewRow[],
  stories: readonly ReviewStory[]
): Promise<ReviewChoice | undefined> {
  const title = `${work.title}：${postingSiteInfo(site).label}の${TITLE}`;
  const moves = suggestedMoves(rows, stories);
  if (moves.length > 0) {
    const way = await showQuickPickKeepingFocus(
      [
        {
          label: `$(arrow-swap) 本文が同じ話へ移す（${moves.length}話）`,
          detail: `${moves.slice(0, 3).map((move) => `${move.from.label}→${move.toLabel}`).join("、")}${moves.length > 3 ? ` ほか${moves.length - 3}話` : ""}`,
          way: "move" as const,
        },
        { label: "$(checklist) 1話ずつ付け外しする", way: "each" as const },
        cancelItem(),
      ],
      { title, placeHolder: "投稿したときの本文が、現在は別の話の本文と同じ「投稿済み」があります", ignoreFocusOut: true }
    );
    if (!way || isCancelItem(way) || !("way" in way)) return undefined;
    if (way.way === "move") return { remove: [], add: [], move: moves };
  }
  const picked = await showQuickPickKeepingFocus(
    rows.map((row) => ({ label: row.label, description: describe(row), picked: row.record !== undefined, row })),
    {
      title,
      placeHolder: "印の付いている話が「投稿済み」です。付け外しして OK を押すと、変更内容を確認する画面が表示されます",
      canPickMany: true,
      matchOnDescription: true,
      ignoreFocusOut: true,
    }
  );
  if (!picked) return undefined;
  const on = new Set(picked.map((item) => item.row.key));
  return {
    remove: rows.filter((row) => row.record && !on.has(row.key)).map((row) => row.key),
    add: rows.filter((row) => !row.record && on.has(row.key)).map((row) => row.target),
    move: [],
  };
}

function describe(row: ReviewRow): string {
  const { record } = row;
  if (!record) return "";
  const at = Date.parse(record.postedAt);
  return [
    record.importedBaseline || !Number.isFinite(at) ? "投稿日の記録なし" : `${localDateKey(new Date(at))} に投稿`,
    record.siteEpisodeId ? `番号 ${record.siteEpisodeId}` : "",
    row.missing ? "いまの原稿に無い話" : "",
    row.sameAs ? `投稿した本文は${row.sameAs.label}と同じ` : "",
  ].filter(Boolean).join("・");
}

const named = (labels: readonly string[]): string =>
  labels.slice(0, NAMED).join("、") + (labels.length > NAMED ? ` ほか${labels.length - NAMED}話` : "");

async function confirmChoice(
  work: WorkEntry,
  site: PostingSiteId,
  rows: readonly ReviewRow[],
  choice: ReviewChoice,
  stories: readonly ReviewStory[]
): Promise<boolean> {
  const { label } = postingSiteInfo(site);
  const off = rows.filter((row) => choice.remove.includes(row.key));
  const numbers = off.filter((row) => row.record?.siteEpisodeId).length;
  const nameOf = new Map(stories.map((story) => [postingEpisodeKey(story.target), story.label]));
  const parts: string[] = [];
  if (choice.move.length > 0) {
    parts.push(
      `移す（${choice.move.length}話）：${named(choice.move.map((move) => `${move.from.label}→${move.toLabel}`))}\n` +
        "投稿した日・サイトの話の番号・出し直しの記録も一緒に移します。印がなくなった話は、「新話投稿」で新しい話として案内します。"
    );
  }
  if (off.length > 0) {
    parts.push(
      `外す（${off.length}話）：${named(off.map((row) => row.label))}\n` +
        `「新話投稿」で、新しい話として案内するようになります。${label}に公開済みの話を外すと、同じ話を2本公開するおそれがあります。` +
        (numbers > 0 ? `\nサイトの話の番号（${numbers}件）と、出し直しの記録も外れます。` : "")
    );
  }
  if (choice.add.length > 0) {
    parts.push(
      `投稿済みにする（${choice.add.length}話）：${named(choice.add.map((target) => nameOf.get(postingEpisodeKey(target)) ?? target.episodePath))}\n` +
        "「新話投稿」で、新しい話として案内しなくなります。"
    );
  }
  parts.push(`投稿サイトの話は変わりません。直前の1回は、もう一度「${TITLE}」を開くと元に戻せます。`);
  const go = "変更する";
  const answer = await vscode.window.showWarningMessage(
    `「${work.title}」の${label}の「投稿済み」を変えますか？`,
    { modal: true, detail: parts.join("\n\n") },
    go
  );
  return answer === go;
}

async function readBytes(filePath: string): Promise<Uint8Array | undefined> {
  try {
    return await vscode.workspace.fs.readFile(path.toUri(filePath));
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
}

/** 控えを読む。壊れていれば無いものとして扱う（見直しそのものは止めない） */
async function readUndo(work: WorkEntry): Promise<ReviewUndo | undefined> {
  try {
    const bytes = await readBytes(undoPath(work));
    if (!bytes) return undefined;
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Partial<ReviewUndo>;
    const { change, files, at } = value;
    const lists = [change?.removed?.posts, change?.removed?.revisions, change?.added?.posts, change?.added?.revisions];
    const known = POSTING_SITES.some((site) => site.id === change?.site);
    return value.schemaVersion === "1" && known && typeof at === "string" && files && lists.every(Array.isArray) ? (value as ReviewUndo) : undefined;
  } catch (error) {
    logFailure(`${TITLE}（控えの読み込み）`, { 作品: work.title, 内容: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

async function writeUndo(work: WorkEntry, undo: ReviewUndo): Promise<void> {
  const target = undoPath(work);
  await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
  await atomicWriteFile(target, new TextEncoder().encode(`${JSON.stringify(undo, null, 2)}\n`));
}

/** 記録を書けなかった回は、前の控えへ戻す（前回の見直しを、まだ元に戻せるように） */
async function restoreUndo(work: WorkEntry, previous: Uint8Array | undefined): Promise<void> {
  try {
    if (previous) await atomicWriteFile(undoPath(work), previous);
    else await vscode.workspace.fs.delete(path.toUri(undoPath(work)));
  } catch (error) {
    logFailure(`${TITLE}（控えの後始末）`, { 作品: work.title, 内容: error instanceof Error ? error.message : String(error) });
  }
}

/** 直前の見直しを元に戻す。見直しのあとに話の並びや、その話の記録が変わっていれば、何も書かずに断る */
async function undoLast(work: WorkEntry): Promise<boolean> {
  if (blockedByKit(work)) return false;
  try {
    const undo = await readUndo(work);
    const refuse = (why: string): boolean => {
      void vscode.window.showWarningMessage(`元に戻していません。${why}投稿の記録は変えていません。「${TITLE}」で1話ずつ付け外しできます。`);
      return false;
    };
    if (!undo) return refuse("前回の見直しのバックアップが見つかりません。");
    const stories = await readStories(work);
    if (!stories) return false;
    if (storiesShifted(undo.files, stories.files, undo.change)) {
      return refuse("見直しのあとに、話の差し込みや名前の変更などで話の並びが変わっています。");
    }
    const store = new PostingStore(work);
    const back = undoReview(await store.load(), undo.change);
    if (!back) return refuse("見直しのあとに、その話の投稿の記録が変わっています。");
    await store.save(back);
    await restoreUndo(work, undefined);
    workLog(work.folderPath).step(`${work.title}：前回の「${TITLE}」を元に戻しました`);
    void vscode.window.showInformationMessage(`${postingSiteInfo(undo.change.site).label}の「投稿済み」を、見直しの前に戻しました。`);
    return true;
  } catch (error) {
    await fail(work, error);
    return false;
  }
}
