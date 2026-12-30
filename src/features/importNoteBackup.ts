import * as vscode from "vscode";
import { CONFIG_SCHEMA_VERSION, DEFAULT_SETTINGS_DIR, type WorkEntry } from "../models/types";
import {
  withPost,
  withSiteEpisodeId,
  type PostingLedger,
  type PostingRecord,
  type PostingSiteId,
} from "../models/posting";
import { isEditorMode } from "../core/actorContext";
import { atomicWriteFile } from "../core/atomicWrite";
import { formatCount } from "../core/charCount";
import { countEpisodeChars } from "../core/episodeCharCount";
import { currentCountMode, excludeRubyFromCount, pickCount } from "../core/countSettings";
import { isConflictSideFile, sideFileName } from "../core/conflictFile";
import { episodePathFor } from "../core/episodePath";
import { isNotFound } from "../core/fileRead";
import { readBytesIfExists } from "../core/ledgerRead";
import { findLibraries } from "../core/libraryHome";
import { logFailure, logLine, useLogFile, workLog } from "../core/logger";
import { resolveManuscriptDir } from "../core/manuscriptFolder";
import { memoMarkerLabels, resolveMemoMarkers, type MemoMarkers } from "../core/memoMarkers";
import {
  parseNoteBackupClipboard,
  type NoteBackupArticle,
  type NoteBackupList,
  type NoteBackupMagazine,
  type NoteBackupMagazines,
} from "../core/noteBackupEnvelope";
import { matchNoteArticle, noteBodyPlain, sameAsSentToNote, type NoteArticleMatch } from "../core/noteArticleMatch";
import { noteBackupBody, type NoteBackupBody } from "../core/noteBackupHtml";
import { hasNoteExportAddress, noteExportBody } from "../core/noteExport";
import { withEmbedLinks, withoutNoteToc } from "../core/noteLinkGaps";
import { noteAssetRefusal, noteImageAddresses, withNoteImageSources } from "../core/noteImageLinks";
import {
  missingNoteArticles,
  NOTE_ARTICLE_DIR,
  NOTE_DRAFT_DIR,
  noteAccountFolderName,
  noteAccountOf,
  noteArticleFileName,
  noteArticleImages,
  noteArticleText,
  noteDateKey,
  noteLocalTitle,
  sameNoteText,
  withNoteAccount,
  withNoteArticle,
  withNoteDraft,
  withNoteArticleImages,
  withNoteList,
  type JsonObject,
  type NoteMagazineArrival,
} from "../core/noteLibrary";
import {
  loadNoteArticles,
  NoteLibraryStoreError,
  updateNoteArticles,
  updateNoteMagazines,
} from "../core/noteLibraryStore";
import { countNoteMemoLines } from "../core/noteMarkdown";
import * as path from "../core/paths";
import { writePlotSections } from "../core/plotFile";
import { PostingStore, PostingStoreError } from "../core/postingStore";
import { scanWork } from "../core/scanner";
import { roundTripsInShiftJis } from "../core/sjisFallback";
import { unreadableFolderStop } from "../core/unreadableFolders";
import {
  decodeBytes,
  getOpenDocumentText,
  hasUnsavedChanges,
  writeTextFilePreservingFormat,
  type TextFileContent,
  type WriteTextFailureReason,
} from "../core/textFile";
import { hasConflictMarkers } from "../core/textDecode";
import { formatDayTime } from "../core/timestampedFileName";
import { WORK_FORMATS } from "../core/workFormat";
import { invalidateWorkFormat, readWorkFormat } from "../core/workFormatStore";
import { readConfiguredWorkKind } from "../core/workKindStore";
import { readWorkConfig, scaffoldWorkFolder, updateWorkConfig, workPaths } from "../core/workRegistry";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { whenNoticePicked } from "../views/notify";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import {
  missedImagesNote,
  type PlacedImages,
  type ArrivedImages,
  placeArrivedCover,
  placeArrivedImages,
  presentSources,
  readArrivedImages as readFromNote,
  savedImagesNote,
  wantedCover,
} from "./noteBackupImages";
import { isPostingKitActive } from "./postingKitSession";
import type { ResolveHost } from "./publicFetch";

/**
 * ヘルパーから届いた note の記事のバックアップを受け取る（`vscode://…/import-note` と、メニューの
 * 「note記事取込」。設計書6.121「前からある記事の取り込み」）。
 *
 * 封筒は作者が note の1画面でアイコンを押すたびに1つ届く。**少しずつ入ってくる前提**で、同じ封筒が何度
 * 来ても重ねない。照らしは題でなく note の記事の番号で行い、番号の在り処は投稿の記録（`posts[]` の
 * `siteEpisodeId`）1つにする——小説の話を note に出した記録と同じ所なので、どちらも同じ引き方で見つかる。
 *
 * ## 手元の記事を上書きしない
 *
 * 同じ番号の記事が手元にあって中身が違えば、違いを見せて選んでもらう。**置き換えは決して先頭に置かない**——
 * 買っていない有料の記事では無料の部分だけが届き、封筒からは見分けられない（ヘルパーの設計書「4.9の3」）。
 *
 * ## 画像と扉絵は、note の画像の置き場からだけ読む
 *
 * 読むのは `noteBackupImages.ts`（相手・大きさ・時間の決まりもそこ）。本文の画像は書く画面で入れたときと同じ
 * `記事/画像/` に、扉絵は扉絵の枠の場所に置く。**読めなくても記事は入れる**（画像は note のアドレスのまま残る）。
 * 原稿に書けなかったときは、置いた画像を消す。
 *
 * もう一度取り込んだときは、手元の本文が道・届く本文がアドレスになるので、控えの組（`images`）でそろえてから
 * 比べる。前に取り込んでアドレスのまま残っている画像は、作者がボタンを押したときだけ替える。
 */

export interface NoteBackupImportDeps {
  /** 登録された作品 */
  listWorks(): readonly WorkEntry[];
  /** 新しく作ったフォルダーを作品として登録する */
  registerNewWork(folderPath: string, title: string): Promise<WorkEntry | undefined>;
  /** 前から在るフォルダーを作品として登録する */
  registerExistingWork(folderPath: string, title: string): Promise<WorkEntry | undefined>;
  /** 作品に書いたあと。`manuscripts` は原稿のファイルを作った・置き換えたか（執筆量の基準を置き直す） */
  afterChange(work: WorkEntry, change: { manuscripts: boolean }): Promise<void> | void;
  /** 記事を原稿の画面で開く */
  openArticle(filePath: string): Promise<unknown>;
  /** 名前を引く口（試験で差し替える。省けば本物） */
  resolveHost?: ResolveHost;
  /** note のエクスポートからまとめて取り込む回（`importNoteExport.ts`）。1本ごとの知らせと更新を、終わりの1回にまとめる */
  batch?: NoteImportBatch;
}

export interface NoteImportBatch {
  /** 本文の画像を ZIP から読む（note へは読みに行かない） */
  images(addresses: readonly string[]): ArrivedImages;
  /** 手元の記事の画像と、ZIP の画像の組（比べる前に両側をそろえる） */
  sources(id: string, local: string): ReadonlyMap<string, string>;
  told(message: string, problem: boolean): void;
  changed(work: WorkEntry, manuscripts: boolean): void;
}

const SITE: PostingSiteId = "note";
const OPEN = "開く";
const SAVE_IMAGES = "画像の保存";
const PRESS_AGAIN = "note の画面で、統合小説執筆環境ヘルパーのアイコンを押してから、もう一度お試しください。";

/** 作者に見せる理由で止める合図（この文がそのまま出る） */
export class ImportStopped extends Error {}

/** 取り込みの途中か。違いを選ぶ窓が出ている間に次の封筒を読むと、同じ記事を2つ作りうる */
let running = false;

export function importNoteBackup(deps: NoteBackupImportDeps): Promise<void> {
  return exclusively(() => run(deps));
}

/** 取り込みを1つだけ走らせ、失敗を作者への文にする。クリップボードとエクスポートの両方の入口が通る */
export async function exclusively(task: () => Promise<void>): Promise<void> {
  useLogFile(undefined);
  logLine("note記事取込の呼び出しを受けました。");
  if (isEditorMode()) {
    void vscode.window.showWarningMessage(
      "編集者モードでは、note の記事の取り込みはできません（作者の環境で行ってください）。"
    );
    return;
  }
  if (running) {
    void vscode.window.showInformationMessage(
      "前の note の取り込みが終わっていません。窓が出ていれば答え、出ていなければ少し待ってから、もう一度アイコンを押してください。"
    );
    return;
  }
  running = true;
  try {
    await task();
  } catch (error) {
    logFailure("note記事取込", { 内容: messageOf(error) });
    if (error instanceof ImportStopped) {
      void vscode.window.showWarningMessage(error.message);
      return;
    }
    // 知らない失敗は英語の生の文が混じるので、画面には出さない（ログには残す）
    const known = error instanceof NoteLibraryStoreError || error instanceof PostingStoreError;
    void vscode.window.showErrorMessage(
      known ? error.message : "note のバックアップを取り込めませんでした。詳しくはログを見てください。"
    );
  } finally {
    running = false;
  }
}

async function run(deps: NoteBackupImportDeps): Promise<void> {
  let text: string;
  try {
    text = await vscode.env.clipboard.readText();
  } catch (error) {
    logLine(`note のバックアップを受け取るためにクリップボードを読めませんでした：${messageOf(error)}`);
    throw new ImportStopped("クリップボードを読めなかったため、note のバックアップを取り込めませんでした。");
  }
  const parsed = parseNoteBackupClipboard(text);
  if (!parsed.ok) {
    // 理由だけを記録する。**クリップボードの中身も指紋も残さない**（作者の私物）
    if (parsed.kind === "invalid") {
      logLine(`note のバックアップを取り込みませんでした：${parsed.reason}`);
      void vscode.window.showWarningMessage(parsed.reason);
      return;
    }
    logLine("クリップボードに note のバックアップが入っていませんでした。");
    void vscode.window.showInformationMessage(`クリップボードに note のバックアップがありませんでした。${PRESS_AGAIN}`);
    return;
  }
  const envelope = parsed.envelope;
  logLine(`note のバックアップ（種類 ${envelope.kind}${"id" in envelope ? `、番号 ${envelope.id}` : ""}）を受け取りました。`);

  const works = deps.listWorks();
  if (works.length === 0) {
    throw new ImportStopped(
      "作品が1つも登録されていないため、note のバックアップを取り込めませんでした。" +
        "「新規作品」か「フォルダー登録」で作品を1つ登録すると、その隣に note の記事の置き場を作れます。"
    );
  }
  const loaded = await loadWorks(works);
  switch (envelope.kind) {
    case "article":
      return importArticle(envelope, loaded, deps);
    case "list":
      return importList(envelope, loaded, deps);
    case "magazine":
      return importMagazine(envelope, loaded, deps);
    case "magazines":
      return importMagazines(envelope, loaded, deps);
  }
}

/** 本文の画像と扉絵を読む。まとめての回は ZIP から（扉絵はエクスポートに無い） */
async function readArrivedImages(
  deps: NoteBackupImportDeps,
  input: Parameters<typeof readFromNote>[0]
): Promise<ArrivedImages> {
  return deps.batch ? deps.batch.images(input.addresses) : readFromNote({ ...input });
}

/* ── 作品の記録を読む ────────────────────────────── */

export interface LoadedWork {
  readonly work: WorkEntry;
  /** 投稿の記録。読めなければ無い */
  readonly ledger?: PostingLedger;
  /** 控えに書いてあるアカウント名 */
  readonly account?: string;
  /** 控え（記事の画像の組を引く）。読めなければ無い */
  readonly articles?: JsonObject;
  /** 投稿の記録か控えを読めなかった理由。**無いのとは分ける** */
  readonly problem?: string;
  /** 同じ番号の記録が2件以上ある記事の、照らす記録（`duplicatesOf`） */
  readonly preferred?: ReadonlyMap<string, PostingRecord>;
  /** 控えのほうを読めなかった（どのアカウントの作品かが分からない） */
  readonly accountUnknown?: boolean;
}

/** 全部の作品の記録を読む。並べて読む（作品の数だけ順に待つと、遅い置き場で窓が出るまでが長い） */
export function loadWorks(works: readonly WorkEntry[]): Promise<LoadedWork[]> {
  return Promise.all(works.map(loadWork));
}

export async function loadWork(work: WorkEntry): Promise<LoadedWork> {
  let entry: LoadedWork = { work };
  try {
    const ledger = await new PostingStore(work).load();
    entry = { ...entry, ledger, preferred: await duplicatesOf(work, ledger) };
  } catch (error) {
    entry = { ...entry, problem: messageOf(error) };
  }
  try {
    const articles = await loadNoteArticles(work);
    const account = noteAccountOf(articles);
    entry = { ...entry, ...(articles ? { articles } : {}), ...(account ? { account } : {}) };
  } catch (error) {
    entry = { ...entry, problem: entry.problem ?? messageOf(error), accountUnknown: true };
  }
  if (entry.problem) {
    // 並べて読むので、書き先の決まった口で残す（共有の書き先を替えると、ほかの作品の行が混ざる）
    workLog(work.folderPath).line(`note のバックアップの入れ先を探す途中で、投稿の記録か控えを読めませんでした：${entry.problem}`);
  }
  return entry;
}

/** 手元にある note の記事の番号（全部の作品の投稿の記録から） */
function heldArticleIds(loaded: readonly LoadedWork[]): Set<string> {
  return new Set(
    loaded.flatMap((entry) => (entry.ledger?.posts ?? []).filter((post) => post.site === SITE).map((post) => post.siteEpisodeId ?? ""))
  );
}

export function recordOf(entry: LoadedWork, id: string): PostingRecord | undefined {
  return entry.preferred?.get(id) ?? entry.ledger?.posts.find((post) => post.site === SITE && post.siteEpisodeId === id);
}

/**
 * 同じ番号の記録が2件以上ある記事（2台で別々の名前に変えたあとなど）の、照らす記録。**ファイルの在るほう**を、
 * どちらも在れば道の順で先のものを選ぶ。先頭の1件だけを見ると、もう無いほうに当たって、在る記事をもう1つ作る
 */
async function duplicatesOf(work: WorkEntry, ledger: PostingLedger): Promise<Map<string, PostingRecord>> {
  const byId = new Map<string, PostingRecord[]>();
  for (const post of ledger.posts) {
    if (post.site !== SITE || !post.siteEpisodeId) continue;
    byId.set(post.siteEpisodeId, [...(byId.get(post.siteEpisodeId) ?? []), post]);
  }
  const chosen = new Map<string, PostingRecord>();
  for (const [id, posts] of byId) {
    if (posts.length < 2) continue;
    const sorted = [...posts].sort((a, b) => (a.episodePath < b.episodePath ? -1 : a.episodePath > b.episodePath ? 1 : 0));
    chosen.set(id, sorted[0]);
    for (const post of sorted) {
      if (!(await maybeThere(path.join(work.folderPath, post.episodePath)))) continue;
      chosen.set(id, post);
      break;
    }
  }
  return chosen;
}

/** そのファイルが在るか。確かめられないものは「在る」とみなす（「無い」とみなすと、もう1つ作る） */
async function maybeThere(filePath: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(path.toUri(filePath));
    return true;
  } catch (error) {
    return !isNotFound(error);
  }
}

/** 投稿の記録を読めなかった作品の断り（そこに同じ記事があるかは確かめられていない） */
function unreadableNote(loaded: readonly LoadedWork[]): string {
  const titles = loaded.filter((entry) => !entry.ledger).map((entry) => `「${entry.work.title}」`);
  return titles.length > 0 ? `${titles.join("")}の投稿の記録を読めなかったため、そこに同じ記事があるかは確かめていません。` : "";
}

/* ── 入れる作品を決める ───────────────────────────── */

/**
 * アカウントの作品を決める（設計書6.121「まとまりの単位は note のアカウント」）。
 *
 * 控えに書いてあるアカウント名 → フォルダー名 `note_<アカウント名>` の順で引く。どちらも無いときだけ、
 * 作ってよいかを1度訊く（決まれば控えに書くので、次からは訊かない）。**推し量って決めない。**
 */
export async function resolveAccountWork(
  account: string | undefined,
  loaded: readonly LoadedWork[],
  deps: NoteBackupImportDeps
): Promise<LoadedWork | undefined> {
  if (account === undefined) {
    return pickWork(loaded, "note のアカウント名を読めませんでした。どの作品に入れるかを選んでください");
  }
  const hits = accountWorks(account, loaded);
  if (hits.length === 1) return readable(hits[0]);
  if (hits.length > 1) return pickWork(hits, `アカウント「${account}」の作品が2つ以上あります。入れる作品を選んでください`);

  // ここから先は「まだ無い」と言い切る。控えを読めない作品があるうちは言えない
  const unknown = loaded.find((entry) => entry.accountUnknown);
  if (unknown) {
    throw new ImportStopped(
      `「${unknown.work.title}」の記録を読めないため、どの作品がアカウント「${account}」のものかを決められませんでした。` +
        `取り込んでいません。${unknown.problem ?? ""}`
    );
  }
  return askNewAccountWork(account, noteAccountFolderName(account), loaded, deps);
}

/** 控えのアカウント名か、フォルダーの名前で決まる作品（ふつうは0か1つ） */
export function accountWorks(account: string | undefined, loaded: readonly LoadedWork[]): readonly LoadedWork[] {
  if (account === undefined) return [];
  const known = loaded.filter((entry) => entry.account === account);
  if (known.length > 0) return known;
  const folderName = noteAccountFolderName(account).toLowerCase();
  return loaded.filter(
    (entry) => entry.account === undefined && path.basename(entry.work.folderPath).toLowerCase() === folderName
  );
}

/** 入れる先に決まった作品。記録を読めないなら、書き換えずに止める */
function readable(entry: LoadedWork): LoadedWork {
  if (entry.problem) {
    throw new ImportStopped(`「${entry.work.title}」の記録を読めないため、取り込んでいません。${entry.problem}`);
  }
  return entry;
}

type PlaceItem = vscode.QuickPickItem & { place: { kind: "create" | "register"; folderPath: string } | { kind: "other" } };

async function askNewAccountWork(
  account: string,
  folderName: string,
  loaded: readonly LoadedWork[],
  deps: NoteBackupImportDeps
): Promise<LoadedWork | undefined> {
  const items: PlaceItem[] = [];
  for (const library of findLibraries(loaded.map((entry) => entry.work))) {
    const folderPath = path.join(library.folderPath, folderName);
    // 別の機械から同期で届いただけで、この機械に登録していないことがある
    const exists = await folderExists(folderPath);
    items.push({
      label: exists ? `$(library) 「${folderName}」の登録` : `$(new-folder) 「${folderName}」の新規作成`,
      detail: folderPath,
      place: { kind: exists ? "register" : "create", folderPath },
    });
  }
  items.push({ label: "$(folder-opened) ほかの作品へ追加", place: { kind: "other" } });
  const picked = await showQuickPickKeepingFocus([...items, cancelItem("取り込まずに終わる")], {
    title: "note の記事の置き場",
    placeHolder: `アカウント「${account}」の作品がまだありません`,
    ignoreFocusOut: true,
  });
  if (!picked || isCancelItem(picked) || !("place" in picked)) {
    logLine("note の記事の置き場を決めなかったので、取り込みませんでした。");
    return undefined;
  }
  const { place } = picked;
  if (place.kind === "other") {
    // ほかのアカウントの作品には入れない（混ざると、どちらの記事かを分けられない）
    return pickWork(
      loaded.filter((entry) => entry.account === undefined),
      `アカウント「${account}」の記事を入れる作品を選んでください（次からは訊きません）`
    );
  }
  const work =
    place.kind === "create"
      ? await createAccountWork(place.folderPath, folderName, deps)
      : await registerAccountWork(place.folderPath, folderName, deps);
  return readable(await loadWork(work));
}

async function pickWork(candidates: readonly LoadedWork[], placeHolder: string): Promise<LoadedWork | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      ...candidates.map((entry) => ({ label: entry.work.title, description: entry.work.folderPath, entry })),
      cancelItem("取り込まずに終わる"),
    ],
    { title: "note の記事を入れる作品", placeHolder, ignoreFocusOut: true }
  );
  if (!picked || isCancelItem(picked) || !("entry" in picked)) {
    logLine("note の記事を入れる作品を選ばなかったので、取り込みませんでした。");
    return undefined;
  }
  return readable(picked.entry);
}

async function folderExists(folderPath: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(path.toUri(folderPath));
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw new ImportStopped(`「${folderPath}」があるかを確かめられなかったため、取り込んでいません（${messageOf(error)}）。`);
  }
}

/**
 * アカウントの作品を作る。種類は「エッセイ・記事」、形式は「SNS記事」（note に並べるエッセイの組み合わせ。
 * 設計書6.109.1）。形式の在り処はプロットなので、その節だけの `設定/plot.md` ができる
 */
async function createAccountWork(folderPath: string, title: string, deps: NoteBackupImportDeps): Promise<WorkEntry> {
  try {
    await scaffoldWorkFolder(folderPath, title, { withPlot: false, kind: "essay", manuscriptDir: NOTE_ARTICLE_DIR });
  } catch (error) {
    throw new ImportStopped(`「${folderPath}」を作れなかったため、取り込んでいません（${messageOf(error)}）。`);
  }
  const work = await registered(deps.registerNewWork(folderPath, title), folderPath);
  try {
    await writePlotSections(work, { format: WORK_FORMATS.find((format) => format.key === "sns")?.label ?? "" });
    invalidateWorkFormat(work.id);
  } catch (error) {
    // 形式が無くても記事は入る。並べ方の既定が変わるだけなので、止めずに記録へ残す
    useLogFile(work.folderPath);
    logLine(`note の記事の置き場に、形式（SNS記事）を書けませんでした：${messageOf(error)}`);
  }
  return work;
}

async function registerAccountWork(folderPath: string, title: string, deps: NoteBackupImportDeps): Promise<WorkEntry> {
  try {
    // 作品の設定が無いフォルダーなら、note の置き方で作ってから登録する（登録の既定は「本文」フォルダー）
    await updateWorkConfig({ id: "", title, folderPath, registeredAt: "" }, () => undefined, {
      createIfMissing: () => ({
        schemaVersion: CONFIG_SCHEMA_VERSION,
        workTitle: title,
        manuscriptDir: NOTE_ARTICLE_DIR,
        settingsDir: DEFAULT_SETTINGS_DIR,
        createdAt: new Date().toISOString(),
        kind: "essay",
      }),
    });
  } catch (error) {
    throw new ImportStopped(`「${folderPath}」の作品の設定を読み書きできなかったため、取り込んでいません（${messageOf(error)}）。`);
  }
  return registered(deps.registerExistingWork(folderPath, title), folderPath);
}

async function registered(result: Promise<WorkEntry | undefined>, folderPath: string): Promise<WorkEntry> {
  let work: WorkEntry | undefined;
  let reason = "";
  try {
    work = await result;
  } catch (error) {
    reason = `（${messageOf(error)}）`;
  }
  if (work) return work;
  throw new ImportStopped(
    `「${folderPath}」を作品として登録できなかったため、取り込んでいません${reason}。` +
      "「フォルダー登録」でそのフォルダーを登録してから、もう一度アイコンを押してください。"
  );
}

/* ── 記事 ────────────────────────────────────── */

export async function importArticle(
  envelope: NoteBackupArticle,
  loaded: readonly LoadedWork[],
  deps: NoteBackupImportDeps
): Promise<void> {
  const read = deps.batch ? noteExportBody(envelope) : noteBackupBody(envelope.html, envelope.images);
  // 画面から写した本文には、note が作る目次が混ざり、埋め込みは字に化けている。エクスポートにはどちらも無い
  const body = deps.batch ? read : { ...read, text: withEmbedLinks(withoutNoteToc(read.text)) };
  if (body.broken || body.text.trim() === "") {
    throw new ImportStopped(
      (body.broken
        ? "note の記事の本文が途中で切れているため、取り込んでいません。"
        : "note の記事の本文に、入れられる字も画像もありませんでした。取り込んでいません。") + PRESS_AGAIN
    );
  }
  /*
    区切りに「=======」と打った記事などは、入れると「同期の食い違いが残ったファイル」と読まれ、AI の操作も
    次の取り込みも止まる（`textDecode.ts` の hasConflictMarkers。原稿ぜんぶに共通の決まり）。字を変えて
    入れると note と違う文になるので、入れずに、わけと次にすることを言う
  */
  if (hasConflictMarkers(body.text)) {
    throw new ImportStopped(
      "note の記事に、同期の食い違いの印と同じ行（「=======」「<<<<<<<」「>>>>>>>」のどれか）があるため、取り込んでいません。" +
        "note でその行を区切り線などに替えて公開し直してから、もう一度アイコンを押してください。"
    );
  }

  const holders = loaded.filter((entry) => recordOf(entry, envelope.id) !== undefined);
  const ofAccount = holders.filter((entry) => envelope.account !== undefined && entry.account === envelope.account);
  const holder =
    holders.length <= 1
      ? holders[0]
      : ofAccount.length === 1
        ? ofAccount[0]
        : await pickWork(holders, "この記事の番号が、2つ以上の作品に記録されています。照らす作品を選んでください");
  if (holders.length > 1 && !holder) return;

  if (holder) {
    /*
      番号で決まった作品には、アカウント名を書かない。小説の話を note に出した記録に当たることがあり、
      書くと、その小説の作品がアカウントの作品になって、次の記事から小説の中へ入る
    */
    const { account: _account, ...unnamed } = envelope;
    const record = recordOf(holder, envelope.id);
    if (record && (await reconcileHeld(unnamed, body, holder.work, record, deps))) return;
    // 前のファイルが無い。VS Code の外で名前を変えただけかもしれないので、置く前にその作品の中を探す
    if ((await settleLocalArticle(unnamed, body, [holder], holder, deps)) === "done") return;
    await placeArticle(unnamed, body, holder.work, unreadableNote(loaded), deps);
    return;
  }
  /*
    置き場を訊く前に、手元で書いた同じ記事を探す。見つかって結べば置き場は要らないので、手元に原稿のある
    記事で、空の作品だけができることが無い
  */
  const hits = accountWorks(envelope.account, loaded);
  const known = hits.length === 1 ? readable(hits[0]) : undefined;
  const searched = await worksToSearch(known, loaded);
  if ((await settleLocalArticle(envelope, body, searched, known, deps)) === "done") return;
  const entry = known ?? (await resolveAccountWork(envelope.account, loaded, deps));
  if (!entry) return;
  if (!searched.some((one) => one.work.id === entry.work.id)) {
    if ((await settleLocalArticle(envelope, body, [entry], entry, deps)) === "done") return;
  }
  await placeArticle(envelope, body, entry.work, unreadableNote(loaded), deps);
}

/**
 * 同じ番号の記事が手元にあるとき。済んだら true、ファイルが無くなっていて入れ直すなら false。
 *
 * 台帳を書かないので、投稿キットの案内が開いていてもよい
 */
export async function reconcileHeld(
  envelope: NoteBackupArticle,
  body: NoteBackupBody,
  work: WorkEntry,
  record: PostingRecord,
  deps: NoteBackupImportDeps,
  /** いま結んだばかり（番号をいま記録した） */
  bound = false
): Promise<boolean> {
  useLogFile(work.folderPath);
  const filePath = path.join(work.folderPath, record.episodePath);
  const name = path.basename(filePath);
  if (!path.isPathInside(work.folderPath, filePath)) {
    throw new ImportStopped(`投稿の記録にある「${record.episodePath}」が作品の外を指しているため、取り込んでいません。`);
  }
  const bytes = await readManuscript(filePath, name);
  if (!bytes) {
    const again = await showQuickPickKeepingFocus(
      [{ label: "$(new-file) 新しいファイルで追加", again: true }, cancelItem("取り込まずに終わる")],
      {
        title: envelope.title || name,
        placeHolder: `取り込み済みの「${record.episodePath}」が見つかりません`,
        ignoreFocusOut: true,
      }
    );
    if (again && "again" in again) return false;
    logLine(`記事 ${envelope.id} のファイル（${record.episodePath}）が見つからず、入れ直さないことを選びました。`);
    return true;
  }
  const local = decodeBytes(bytes);
  if (local.hasConflictMarkers) {
    throw new ImportStopped(
      `手元の「${name}」に、同期の食い違いの印（<<<<<<<）が残っているため、取り込んでいません。印を片づけてから、もう一度お試しください。`
    );
  }
  // 題が空の封筒は「読めなかった」。手元の題を付けて比べ、置き換えても題を消さない
  const title = envelope.title || noteLocalTitle(local.text);
  const arrived = noteArticleText(title, body.text);
  const kept = await keepArticleDetails(work, envelope);
  // 手元は道・届いた本文はアドレスなので、控えの組でそろえてから比べる
  const sources = new Map([...(await articleImages(work, envelope.id)), ...(deps.batch?.sources(envelope.id, local.text) ?? [])]);
  const inSources = (text: string) => withNoteImageSources(text, sources);
  const lead = bound ? `手元の「${name}」と結びました。` : "";
  const memoMarkers = resolveMemoMarkers((await readWorkConfig(work))?.memoMarkers);
  if (
    sameNoteText(inSources(withEmbedLinks(withoutNoteToc(local.text))), inSources(arrived)) ||
    sameAsSentToNote({ text: local.text, fileName: name, memoMarkers }, { title: envelope.title, body: body.text })
  ) {
    logLine(`記事 ${envelope.id} は手元の ${record.episodePath} と同じ中身でした${bound ? "（番号だけを記録しました）" : ""}。`);
    const cover = await saveHeldCover(work, filePath, record, envelope, deps);
    // 前に取り込んだ記事の画像。勝手に原稿を書き換えず、ボタンを置く
    const left = canReplace(record, name) ? noteAddressesIn(local.text).length : 0;
    await changed(deps, work, { manuscripts: false });
    notify(work, filePath, deps, {
      problems: [kept, missedImagesNote([], cover.missed)],
      done:
        (bound
          ? `「${title || name}」を手元の「${name}」と結びました（記事の番号だけを記録しました）。本文は変えていません。`
          : `「${title || name}」は取り込み済みで、中身も同じでした。`) +
        savedImagesNote(0, cover.saved) +
        (left > 0 ? `本文の画像${left}枚は note のアドレスのままです。` : ""),
      ...(left > 0 ? { action: { label: SAVE_IMAGES, run: () => saveLeftImages(work, filePath, envelope.id, deps) } } : {}),
    });
    return true;
  }

  const shownLocal = getOpenDocumentText(filePath) ?? local.text;
  // 画像の行が、書き方だけの違いとして並ばないように、手元と同じ書き方にして見せる
  const raw = new Set(noteImageAddresses(shownLocal));
  const answer = await askDifference({
    title: title || name,
    name,
    memoMarkers,
    local: shownLocal,
    arrived: withNoteImageSources(arrived, new Map([...sources].filter(([url]) => !raw.has(url)))),
    canReplace: canReplace(record, name),
  });
  const incoming = { envelope, text: arrived, sources };
  if (answer === "side") {
    const cover = await saveHeldCover(work, filePath, record, envelope, deps);
    await placeBeside(work, filePath, incoming, local.text, kept + missedImagesNote([], cover.missed), lead + savedImagesNote(0, cover.saved), deps);
  } else if (answer === "replace") {
    await replaceArticle(work, filePath, title || name, local, incoming, { problems: [kept, ...body.problems, memoLinesNote(body, memoMarkers)], lead }, deps);
  } else {
    logLine(`記事 ${envelope.id} は、手元のままにしました（${record.episodePath}）。`);
    // 本文を替えなくても、扉絵の枠が空なら入れる（手元で直した記事ほど、ここを通る）
    const cover = await saveHeldCover(work, filePath, record, envelope, deps);
    if (bound || cover.saved) await changed(deps, work, { manuscripts: false });
    tell(
      deps,
      kept +
        missedImagesNote([], cover.missed) +
        (bound
          ? `「${title || name}」を手元の「${name}」と結びました。本文は手元のままです。`
          : `「${title || name}」は手元のままにしました。`) +
        savedImagesNote(0, cover.saved)
    );
  }
  return true;
}

/** 手元に在る記事の扉絵の枠が空なら、届いた扉絵を入れる。本文には触らない */
async function saveHeldCover(
  work: WorkEntry,
  filePath: string,
  record: PostingRecord,
  envelope: NoteBackupArticle,
  deps: NoteBackupImportDeps
): ReturnType<typeof placeArrivedCover> {
  // 合本は1つのファイルに何話も入っているので、1話の扉絵を付けない
  const single = record.chapter === undefined && record.order === undefined;
  const wanted = single ? await wantedCover(work, filePath, envelope.cover) : undefined;
  const read = await readArrivedImages(deps, { work, addresses: [], cover: wanted });
  return placeArrivedCover(work, filePath, read.cover);
}

/**
 * 本文を丸ごと書き換えてよい記事か。合本の1話や .txt の話（小説の話を note に出した記録）は、ほかの話が
 * 消えるか、note の記法が字のまま入る
 */
export function canReplace(record: PostingRecord, name: string): boolean {
  return record.chapter === undefined && record.order === undefined && /\.md$/iu.test(name);
}

/** 届いた本文と、手元に保存した画像の組 */
interface Incoming {
  readonly envelope: NoteBackupArticle;
  readonly text: string;
  readonly sources: ReadonlyMap<string, string>;
}

/** 控えにある、その記事の画像の組。読めなければ空（比べが「違う」へ倒れ、作者に訊く） */
async function articleImages(work: WorkEntry, id: string): Promise<Map<string, string>> {
  try {
    return noteArticleImages(await loadNoteArticles(work), id);
  } catch (error) {
    logLine(`note の記事の画像の控えを読めませんでした：${messageOf(error)}`);
    return new Map();
  }
}

/** 本文に残っている、note の画像の置き場のアドレス */
function noteAddressesIn(text: string): string[] {
  return noteImageAddresses(text).filter((address) => noteAssetRefusal(address) === undefined);
}

/**
 * 前に取り込んだ記事の本文に残っているアドレスの画像を保存し、本文を手元の道に替える（作者が押したときだけ）。
 *
 * 読むのに時間がかかるので、読み終えてから原稿を読み直して当てる（待つ間に打った字を戻さない）
 */
async function saveLeftImages(work: WorkEntry, filePath: string, id: string, deps: NoteBackupImportDeps): Promise<void> {
  const name = path.basename(filePath);
  if (running) {
    void vscode.window.showWarningMessage(
      "画像は保存していません。note の取り込みがまだ終わっていません。終わってから、もう一度アイコンを押してください。"
    );
    return;
  }
  running = true;
  try {
    useLogFile(work.folderPath);
    const before = await editableArticle(work, filePath, name);
    const known = await presentSources(work, filePath, await articleImages(work, id));
    const addresses = noteAddressesIn(before.text).filter((address) => !known.has(address));
    const read = await readArrivedImages(deps, { work, addresses });
    useLogFile(work.folderPath);
    const local = await editableArticle(work, filePath, name);
    // ほかの場所のアドレスは、作者が書いたもの。数にも入れない
    const count = noteAddressesIn(local.text).length;
    const images = await placeArrivedImages({
      work,
      articlePath: filePath,
      text: local.text,
      known,
      read,
      writable: writableOf(local),
      only: (address) => noteAssetRefusal(address) === undefined,
    });
    const note = missedImagesNote(images.missed);
    const changedCount = count - images.missed.length;
    if (changedCount === 0) {
      void vscode.window.showWarningMessage(note || `「${name}」に、note のアドレスのままの画像はもうありません。`);
      return;
    }
    await writeArticle(filePath, images, local, (reason) => `「${name}」は書き換えていません。${SAVE_FAILURE[reason] ?? REPLACE_FAILURE[reason]}`);
    logLine(`${name} の画像${changedCount}枚を、手元の画像に替えました（前の文は控えに残しました）。`);
    const kept = await keepArticleImages(work, id, images.pairs);
    // 画像の行は字数に入らないので、執筆量の基準は置き直さない（置き直すと、今日書いた字が消える）
    await changed(deps, work, { manuscripts: false });
    notify(work, filePath, deps, {
      problems: [note, kept],
      done: `「${name}」の画像${changedCount}枚を保存し、本文を手元の画像に替えました。`,
    });
  } catch (error) {
    if (!(error instanceof ImportStopped)) throw error;
    logFailure("note の画像の保存", { ファイル: filePath, 内容: error.message });
    void vscode.window.showWarningMessage(error.message);
  } finally {
    running = false;
  }
}

/** 画像の保存で書き換えてよい、いまの原稿。だめなら、わけを言って止める */
async function editableArticle(work: WorkEntry, filePath: string, name: string): Promise<TextFileContent> {
  const again = "もう一度アイコンを押してください。";
  if (isPostingKitActive(work.id)) {
    throw new ImportStopped(`「${work.title}」の投稿キットの案内が開いているため、画像を保存していません。案内を終えてから、${again}`);
  }
  if (hasUnsavedChanges(filePath)) {
    throw new ImportStopped(`「${name}」に保存していない変更があるため、画像を保存していません。保存してから、${again}`);
  }
  const bytes = await readManuscript(filePath, name);
  if (!bytes) {
    throw new ImportStopped(`「${name}」が見つからないため、画像を保存していません（名前が変わったか移されました）。${again}`);
  }
  const local = decodeBytes(bytes);
  if (local.hasConflictMarkers) {
    throw new ImportStopped(`「${name}」に、同期の食い違いの印（<<<<<<<）が残っているため、画像を保存していません。印を片づけてから、${again}`);
  }
  return local;
}

/** 画像の道の書き方：Shift_JIS の原稿では、書けない字を %XX にする */
function writableOf(local: TextFileContent): ((ch: string) => boolean) | undefined {
  return local.encoding === "shift_jis" ? roundTripsInShiftJis : undefined;
}

/** 画像を置いたあとの原稿の書き戻し。書けなければ、置いた画像を消してから止める */
async function writeArticle(
  filePath: string,
  images: PlacedImages,
  local: TextFileContent,
  say: (reason: WriteTextFailureReason) => string
): Promise<void> {
  let result: Awaited<ReturnType<typeof writeTextFilePreservingFormat>>;
  try {
    result = await writeTextFilePreservingFormat(filePath, images.text, local, local.hash);
  } catch (error) {
    await images.undo();
    throw error;
  }
  if (result.ok) return;
  await images.undo();
  logFailure("取り込んだ note の本文の書き戻し", { ファイル: filePath, 理由: result.reason, 内容: result.detail ?? "" });
  throw new ImportStopped(say(result.reason));
}

/* ── 手元で書いた同じ記事 ──────────────────────────── */

/** 手元の、番号の付いていない原稿1つ */
interface LocalArticle {
  readonly entry: LoadedWork;
  readonly filePath: string;
  readonly name: string;
  readonly text: string;
  /** その作品の付箋の印（字数を作品一覧と同じに数えるため） */
  readonly memoMarkers: MemoMarkers;
  readonly match: NoteArticleMatch;
  /** 題も本文も、取り込んだときに置くものと1字も違わない */
  readonly identical: boolean;
}

/**
 * 同じ記事を探す作品：入れる先と、同じ書庫の note の記事の作品（種類が「エッセイ・記事」か、形式が「SNS記事」。
 * 前からある SNS記事 の作品は種類が書かれていない。設計書6.109.1）。
 *
 * **小説の作品は、入れる先でなければ見ない**——話の数が多く、題の同じ話に当たっても別物のため。入れる先が
 * まだ決まっていなければ、どの書庫にも置かれうるので、全部の書庫の note の記事の作品を見る
 */
async function worksToSearch(target: LoadedWork | undefined, loaded: readonly LoadedWork[]): Promise<LoadedWork[]> {
  const found: LoadedWork[] = target ? [target] : [];
  for (const entry of loaded) {
    if (entry === target) continue;
    if (target && !path.isSameFolder(path.dirname(entry.work.folderPath), path.dirname(target.work.folderPath))) continue;
    const isNote =
      (await readConfiguredWorkKind(entry.work)) === "essay" || (await readWorkFormat(entry.work)) === "sns";
    if (isNote) found.push(entry);
  }
  return found;
}

/**
 * 手元で書いた同じ記事があれば、それと結ぶ（母艦の決め 2026-12-24）。`done`＝結んだ・取り込まずに終わる、
 * `none`＝同じ記事は無い・別の記事として足す。
 *
 * **1字も違わないものが1つだけなら訊かない**（番号を書けずに終わった回のやり直しで、2つ目ができないように）。
 * ほかは、題が同じか、中身がほぼ同じものを見せて訊く。作者は手元で書いてから note に出すので、黙って別の
 * ファイルを足すと、同じ記事が2つ並び、どちらが本物か分からなくなる
 */
async function settleLocalArticle(
  envelope: NoteBackupArticle,
  body: NoteBackupBody,
  scope: readonly LoadedWork[],
  /** アカウントの作品と決まっているもの（控えにアカウント名を書いてよいのはここだけ） */
  accountWork: LoadedWork | undefined,
  deps: NoteBackupImportDeps
): Promise<"done" | "none"> {
  const found = await findLocalArticles(envelope, body, scope);
  if (found.length === 0) return "none";
  const identical = found.filter((one) => one.identical);
  const picked = identical.length === 1 ? identical[0] : await askLocalArticle(envelope, body, found);
  if (picked === "stop") {
    logLine(`記事 ${envelope.id} は、手元の同じ題か中身の記事を見て、取り込まずに終えました。`);
    return "done";
  }
  if (picked === "separate") return "none";
  const { account: _account, ...unnamed } = envelope;
  await bindArticle(picked.entry === accountWork ? envelope : unnamed, body, picked, deps);
  return "done";
}

export async function findLocalArticles(
  envelope: NoteBackupArticle,
  body: NoteBackupBody,
  scope: readonly LoadedWork[]
): Promise<LocalArticle[]> {
  const arrived = { title: envelope.title, plain: noteBodyPlain(body.text) };
  const found: LocalArticle[] = [];
  for (const entry of scope) {
    // 投稿の記録を読めない作品は、番号の付いた記事かどうかが分からない（読めないことは、置いたあとの知らせで言う）
    if (!entry.ledger) continue;
    const { work } = entry;
    const sources = noteArticleImages(entry.articles, envelope.id);
    const numbered = new Set(
      entry.ledger.posts.filter((post) => post.site === SITE && post.siteEpisodeId).map((post) => post.episodePath)
    );
    let scan: Awaited<ReturnType<typeof scanWork>>;
    let memoMarkers: ReturnType<typeof resolveMemoMarkers>;
    try {
      scan = await scanWork(work, { keepBytes: true });
      memoMarkers = resolveMemoMarkers((await readWorkConfig(work))?.memoMarkers);
    } catch (error) {
      throw new ImportStopped(
        `「${work.title}」の中を読めず、手元に同じ記事があるかを確かめられないため、取り込んでいません（${messageOf(error)}）。`
      );
    }
    const blocked = unreadableFolderStop("取り込んでいません", work, scan);
    if (blocked) throw new ImportStopped(blocked);
    for (const episode of scan.episodes) {
      // 合本は、どの話のことかをファイルで指せない
      if (episode.collectedCount !== null || numbered.has(episodePathFor(work.folderPath, episode.filePath))) continue;
      const bytes = scan.bytes?.get(episode.filePath) ?? (await readManuscript(episode.filePath, episode.fileName));
      if (!bytes) continue;
      const { text } = decodeBytes(bytes);
      const match = matchNoteArticle(arrived, { text, fileName: episode.fileName, memoMarkers });
      const identical = sameNoteText(
        withNoteImageSources(text, sources),
        withNoteImageSources(noteArticleText(envelope.title || noteLocalTitle(text), body.text), sources)
      );
      if (!match && !identical) continue;
      found.push({
        entry,
        filePath: episode.filePath,
        name: episode.fileName,
        text,
        memoMarkers,
        match: match ?? { sameTitle: false, near: true, nearness: 1 },
        identical,
      });
    }
  }
  // 題も中身も近いものを先に
  const rank = (one: LocalArticle) => (one.match.sameTitle ? 1 : 0) + one.match.nearness;
  return found.sort((a, b) => rank(b) - rank(a));
}

type LocalItem = vscode.QuickPickItem & { answer: LocalArticle | "separate" };

async function askLocalArticle(
  envelope: NoteBackupArticle,
  body: NoteBackupBody,
  found: readonly LocalArticle[]
): Promise<LocalArticle | "separate" | "stop"> {
  const items: LocalItem[] = [];
  for (const one of found) {
    items.push({
      label: found.length === 1 ? "$(link) この記事と結ぶ" : `$(link) 「${one.name}」と結ぶ`,
      detail: [
        ...(found.length === 1 ? [one.name] : []),
        `「${one.entry.work.title}」`,
        await modifiedText(one.filePath),
        articleChars(one.text, one.name, one.memoMarkers),
      ]
        .filter((part) => part !== "")
        .join("・"),
      answer: one,
    });
  }
  items.push({ label: "$(new-file) 別の記事として追加", answer: "separate" });
  const what = found.some((one) => one.match.sameTitle) ? "同じ題の記事" : "ほぼ同じ中身の記事";
  const picked = await showQuickPickKeepingFocus([...items, cancelItem("取り込まずに終わる")], {
    title:
      found.length === 1
        ? `${what}が手元にあります。この記事ですか？`
        : `${what}が手元に${found.length}つあります。どの記事ですか？`,
    placeHolder: [
      `届いた記事：${envelope.title || "（題は読めませんでした）"}`,
      ...(envelope.date ? [`${noteDateKey(envelope.date)} 公開`] : []),
      // 手元の字数は題の行を含むので、届いたほうも同じ形（題＋本文）にして数える
      articleChars(noteArticleText(envelope.title, body.text)),
    ].join("・"),
    ignoreFocusOut: true,
  });
  return picked && !isCancelItem(picked) && "answer" in picked ? picked.answer : "stop";
}

/**
 * 窓に出す字数「1,234字」。**数え方は作品一覧とまったく同じ**（`core/episodeCharCount.ts`）。
 * 違う数だと、一覧のどの記事のことか見分けられない。届いた本文は note の記法なので `.md` として数える
 */
function articleChars(text: string, fileName = "届いた記事.md", memoMarkers?: MemoMarkers): string {
  return `${formatCount(countArticle(text, fileName, memoMarkers))}字`;
}

function countArticle(text: string, fileName: string, memoMarkers?: MemoMarkers): number {
  const counts = countEpisodeChars(text, {
    ext: path.extname(fileName).toLowerCase(),
    excludeRuby: excludeRubyFromCount(),
    memoMarkers,
  });
  return pickCount(counts, currentCountMode());
}

/** 「更新 2026-12-01 10:20」。読めなければ空（見分けの手がかりなので、無くても訊ける） */
async function modifiedText(filePath: string): Promise<string> {
  try {
    const { mtime } = await vscode.workspace.fs.stat(path.toUri(filePath));
    return mtime > 0 ? `更新 ${formatDayTime(new Date(mtime))}` : "";
  } catch {
    return "";
  }
}

/**
 * 手元の記事と結ぶ：番号を投稿の記録へ足し、公開日時と扉絵のアドレスを控える。**本文は変えない。**
 * 中身が違えば、そのまま違いを見せて選んでもらう（閉じても、結んだことは残る）
 */
async function bindArticle(
  envelope: NoteBackupArticle,
  body: NoteBackupBody,
  local: LocalArticle,
  deps: NoteBackupImportDeps
): Promise<void> {
  const { work } = local.entry;
  useLogFile(work.folderPath);
  stopWhilePostingKitOpen(work);
  if (hasConflictMarkers(local.text)) {
    throw new ImportStopped(
      `手元の「${local.name}」に、同期の食い違いの印（<<<<<<<）が残っているため、結んでいません。印を片づけてから、もう一度お試しください。`
    );
  }
  // 窓を見ている間に名前が変わっていれば、番号を書く前に止める。書くと、無いファイルに番号が付く
  if (!(await readManuscript(local.filePath, local.name))) {
    throw new ImportStopped(
      `手元の「${local.name}」が見つからなくなったため、結んでいません（窓を見ている間に、名前が変わったか移されました）。もう一度アイコンを押すと、探し直します。`
    );
  }
  const store = new PostingStore(work);
  const ledger = await store.load();
  const episodePath = episodePathFor(work.folderPath, local.filePath);
  await stopIfArrived(work, ledger, envelope.id, "結んでいません", episodePath);
  const other = ledger.posts.find((post) => post.site === SITE && post.episodePath === episodePath && post.siteEpisodeId);
  if (other && other.siteEpisodeId !== envelope.id) {
    throw new ImportStopped(`手元の「${local.name}」には、別の記事の番号が付きました。結んでいません。もう一度アイコンを押してください。`);
  }
  const next = withArticleNumber(ledger, episodePath, envelope, false);
  try {
    await store.save(next);
  } catch (error) {
    throw new ImportStopped(`手元の「${local.name}」と結べませんでした（${messageOf(error)}）。何も変えていません。`);
  }
  logLine(`記事 ${envelope.id} を、手元の ${episodePath} と結びました。`);
  const record = next.posts.find((post) => post.site === SITE && post.siteEpisodeId === envelope.id);
  // 番号を書いた直後に無くなり、「新しいファイルで追加」を選んだとき
  if (record && !(await reconcileHeld(envelope, body, work, record, deps, true))) {
    await placeArticle(envelope, body, work, "", deps);
  }
}

/**
 * 読み直した投稿の記録に、同じ番号の別の記事が届いていれば止める（窓を見ている間に、ほかの機械の取り込みが
 * 同期で届いたとき）。そのまま進むと、同じ記事のファイルが2つでき、番号もこちらへ移る。
 *
 * 指しているファイルが無い記録は、入れ直しの道なので止めない
 */
async function stopIfArrived(
  work: WorkEntry,
  ledger: PostingLedger,
  id: string,
  notDone: string,
  /** いまから番号を付けるファイル（もう付いているのは、同じ結び方なので構わない） */
  episodePath?: string
): Promise<void> {
  const arrived = ledger.posts.find(
    (post) => post.site === SITE && post.siteEpisodeId === id && post.episodePath !== episodePath
  );
  if (!arrived) return;
  const filePath = path.join(work.folderPath, arrived.episodePath);
  const name = path.basename(filePath);
  if (!path.isPathInside(work.folderPath, filePath) || !(await readManuscript(filePath, name))) return;
  throw new ImportStopped(
    `窓を見ている間に、同じ番号の記事「${name}」が「${work.title}」に届いたため、${notDone}。もう一度アイコンを押すと、届いた記事と比べます。`
  );
}

/** 「// 」で始まる段落などは、手元ではメモの行になる。無ければ空 */
function memoLinesNote(body: NoteBackupBody, markers: MemoMarkers): string {
  const count = countNoteMemoLines(body.text, markers);
  return count === 0
    ? ""
    : `メモの印（${memoMarkerLabels(markers)}）で始まる行が${count}行あります。手元ではメモになり、もう一度 note へ出すと抜けます。本文にするなら、行の頭の印を替えてください。`;
}

/** 案内は読んだときの台帳で保存する。ここで書くと、案内の保存が「外部で変更」で止まる */
export function stopWhilePostingKitOpen(work: WorkEntry): void {
  if (!isPostingKitActive(work.id)) return;
  throw new ImportStopped(
    `「${work.title}」の投稿キットの案内が開いているため、取り込んでいません。案内を終えてから、もう一度アイコンを押してください。`
  );
}

/** まだ手元に無い記事を置き、番号を投稿の記録へ足す */
export async function placeArticle(
  envelope: NoteBackupArticle,
  body: NoteBackupBody,
  work: WorkEntry,
  note: string,
  deps: NoteBackupImportDeps,
  /** まだ公開していない下書き。投稿の記録には書かず（投稿済みに見える）、控えにだけ場所を残す */
  draft = false
): Promise<void> {
  useLogFile(work.folderPath);
  stopWhilePostingKitOpen(work);
  // **読むのは台帳を読む前。** 待つ間に、ほかの機械の取り込みが同期で届くことがある
  const articles = await articleFolder(work);
  const folder = draft ? path.join(articles, NOTE_DRAFT_DIR) : articles;
  if (draft) await vscode.workspace.fs.createDirectory(path.toUri(folder));
  const known = await presentSources(work, path.join(folder, "記事.md"), await articleImages(work, envelope.id));
  const wholeText = noteArticleText(envelope.title, body.text);
  const read = await readArrivedImages(deps, {
    work,
    addresses: noteImageAddresses(wholeText).filter((address) => !known.has(address)),
    cover: envelope.cover,
  });
  useLogFile(work.folderPath);
  stopWhilePostingKitOpen(work);
  const store = new PostingStore(work);
  const ledger = await store.load();
  await stopIfArrived(work, ledger, envelope.id, "取り込んでいません");
  const memoLines = memoLinesNote(body, resolveMemoMarkers((await readWorkConfig(work))?.memoMarkers));
  const names = await namesIn(folder);
  const fileName = noteArticleFileName({
    folder,
    id: envelope.id,
    text: wholeText,
    existing: names,
    ...(envelope.date ? { dateKey: noteDateKey(envelope.date) } : {}),
  });

  const filePath = path.join(folder, fileName);
  const images = await placeArrivedImages({ work, articlePath: filePath, text: wholeText, known, read });
  if (hasNoteExportAddress(images.text)) {
    // ZIP の画像を置けなかった。仮のアドレスのまま入れると、note のどの画像だったかが分からなくなる
    await images.undo();
    throw new ImportStopped(`「${envelope.title || fileName}」の画像を「画像」フォルダーに置けなかったため、取り込んでいません。`);
  }
  try {
    await atomicWriteFile(filePath, utf8(images.text), { mode: "create" });
  } catch (error) {
    await images.undo();
    logFailure("note の記事の書き込み", { ファイル: filePath, 内容: messageOf(error) });
    throw new ImportStopped(`「${fileName}」を書けなかったため、取り込んでいません。詳しくはログを見てください。`);
  }

  const label = envelope.title || fileName;
  // 番号より先に控える。番号を書けずに終わっても、次の取り込みが画像の組で「同じ中身」と分かる
  const kept = await keepArticleDetails(work, envelope, images.pairs);
  try {
    if (draft) await keepDraftPlace(work, envelope, filePath);
    else await store.save(withArticleNumber(ledger, episodePathFor(work.folderPath, filePath), envelope, true));
  } catch (error) {
    await changed(deps, work, { manuscripts: true });
    throw new ImportStopped(
      `「${label}」の記事の番号を、投稿の記録に書けませんでした（${messageOf(error)}）。` +
        `記事は「${fileName}」に置いてあります。もう一度アイコンを押すと、番号だけを記録します。`
    );
  }
  const cover = await placeArrivedCover(work, filePath, read.cover);
  await changed(deps, work, { manuscripts: true });
  logLine(`記事 ${envelope.id} を ${episodePathFor(work.folderPath, filePath)} に置きました。`);
  notify(work, filePath, deps, {
    problems: [
      kept,
      missedImagesNote(images.missed, cover.missed),
      ...body.problems,
      memoLines,
      // 下書きに題が無いのはふつうのこと。知らせるほどではない
      ...(envelope.title === "" && !draft ? ["題を読めなかったので、題の行は入れていません。"] : []),
      note,
    ],
    done:
      `「${label}」を「${work.title}」へ取り込みました（${fileName}）。` +
      savedImagesNote(images.pairs.size, cover.saved),
  });
}

/** 記事の番号を投稿の記録へ。公開日時が分からない記事は、日時を知らない記録の印（`importedBaseline`）を付ける */
function withArticleNumber(
  ledger: PostingLedger,
  episodePath: string,
  envelope: NoteBackupArticle,
  created: boolean
): PostingLedger {
  /*
    見つからなくなったファイルを指す前の記録は、この記事の記録に付け替える（同じ番号を2つの話が持たないように）。
    いま作ったファイルと同じ名前の、別の記事の記録は外す——残すと、その記事の知らない欄まで `withPost` が引き継ぐ
  */
  const posts = ledger.posts.filter((post) => {
    if (post.site !== SITE) return true;
    const sameArticle = post.siteEpisodeId === envelope.id;
    return post.episodePath === episodePath ? sameArticle || !created : !sameArticle;
  });
  const base = { ...ledger, posts };
  /*
    前から在る記事に投稿キットの記録があれば、番号だけを足す（作者が答えた日時を塗り替えない）。
    いま作ったファイルなら、同じ名前の記録は前に消えた別の記事のものなので、この記事の記録にする
  */
  const recorded = !created && posts.some((post) => post.site === SITE && post.episodePath === episodePath);
  const posted = recorded
    ? base
    : withPost(base, episodePath, SITE, new Date(envelope.date ?? envelope.readAt).toISOString());
  const numbered = withSiteEpisodeId(posted, episodePath, SITE, envelope.id);
  if (!numbered) throw new ImportStopped("記事の番号を投稿の記録に入れられませんでした。取り込んでいません。");
  if (recorded || envelope.date) return numbered;
  return {
    ...numbered,
    posts: numbered.posts.map((post) =>
      post.site === SITE && post.siteEpisodeId === envelope.id ? { ...post, importedBaseline: true } : post
    ),
  };
}

/** 公開日時・扉絵のアドレス・保存した画像の組を控える。書けなくても記事は入っているので、止めずに知らせの1文を返す */
async function keepArticleDetails(
  work: WorkEntry,
  envelope: NoteBackupArticle,
  images: ReadonlyMap<string, string> = new Map()
): Promise<string> {
  try {
    await updateNoteArticles(work, (current) =>
      withNoteArticleImages(withNoteArticle(current, envelope), envelope.id, noteAddressed(images))
    );
    return "";
  } catch (error) {
    logFailure("note の記事の控え", { 作品: work.title, 内容: messageOf(error) });
    return `公開日時と扉絵のアドレスを控えられませんでした（${messageOf(error)}）。`;
  }
}

/** エクスポートの仮のアドレスは控えない（ZIP を読むあいだだけの名前で、note のどの画像かを指さない） */
function noteAddressed(images: ReadonlyMap<string, string>): Map<string, string> {
  return new Map([...images].filter(([url]) => !hasNoteExportAddress(url)));
}

/** 保存した画像の組だけを控える。書けなければ知らせの1文を返す */
async function keepArticleImages(work: WorkEntry, id: string, images: ReadonlyMap<string, string>): Promise<string> {
  if (images.size === 0) return "";
  try {
    await updateNoteArticles(work, (current) => withNoteArticleImages(withNoteAccount(current, undefined), id, noteAddressed(images)));
    return "";
  } catch (error) {
    logFailure("note の記事の画像の控え", { 作品: work.title, 内容: messageOf(error) });
    return `保存した画像を控えられませんでした（${messageOf(error)}）。`;
  }
}

/** エクスポートの下書きが、手元のどのファイルかを控える */
export async function keepDraftPlace(work: WorkEntry, envelope: NoteBackupArticle, filePath: string): Promise<void> {
  await updateNoteArticles(work, (current) =>
    withNoteDraft(withNoteAccount(current, undefined), envelope.id, episodePathFor(work.folderPath, filePath), envelope.readAt)
  );
}

/** 記事を置くフォルダー。無ければ作る */
async function articleFolder(work: WorkEntry): Promise<string> {
  const config = await readWorkConfig(work);
  const places = workPaths(work, config);
  if (config?.manuscriptDir === NOTE_ARTICLE_DIR) {
    // git は空のフォルダーを運ばない。別の機械で「記事」が無いまま決めると、作品の直下に置いてしまう
    await vscode.workspace.fs.createDirectory(path.toUri(places.manuscript));
  }
  return resolveManuscriptDir(places);
}

async function namesIn(folder: string): Promise<string[]> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(path.toUri(folder));
    return entries.map(([name]) => name);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw new ImportStopped(`「${path.basename(folder)}」フォルダーの中を読めないため、取り込んでいません（${messageOf(error)}）。`);
  }
}

/** 手元の原稿。**無いと分かったときだけ undefined** */
export async function readManuscript(filePath: string, name: string): Promise<Uint8Array | undefined> {
  try {
    return await readBytesIfExists(filePath);
  } catch (error) {
    throw new ImportStopped(`手元の「${name}」を読めないため、取り込んでいません（${messageOf(error)}）。`);
  }
}

/* ── 手元と違うとき ──────────────────────────────── */

type Difference = "keep" | "side" | "replace";

const DIFF_SCHEME = "novelai-note-backup";
let diffSequence = 0;

/**
 * 違いを左右に並べて見せ、どうするかを選んでもらう。閉じたら「手元のまま」。
 *
 * 左右とも仮の文書にする：`.md` のまま開くと、VS Code の割り当てで原稿エディターが開くことがある
 */
async function askDifference(input: {
  title: string;
  /** 手元のファイルの名前と、その作品の付箋の印（字数を数えるため） */
  name: string;
  memoMarkers: MemoMarkers;
  local: string;
  arrived: string;
  canReplace: boolean;
}): Promise<Difference> {
  // 比べる数なので、届いた本文も手元と同じ決まりで数える
  const localCount = countArticle(input.local, input.name, input.memoMarkers);
  const arrivedCount = countArticle(input.arrived, input.name, input.memoMarkers);
  diffSequence += 1;
  const uriOf = (label: string) => vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/${diffSequence}/${label}` });
  const left = uriOf("手元");
  const right = uriOf("届いた本文");
  const texts = new Map([
    [left.toString(), input.local],
    [right.toString(), input.arrived],
  ]);
  const provider = vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, {
    provideTextDocumentContent: (uri) => texts.get(uri.toString()) ?? "",
  });
  try {
    // 原稿のタブが仮の開き方のとき、差分で入れ替わって消えないようにする
    await vscode.commands.executeCommand("vscode.diff", left, right, `${input.title}：手元 ↔ 届いた本文`, { preview: false });
    const picked = await showQuickPickKeepingFocus(
      [
        // 閉じる道を兼ねる（閉じても「手元のまま」。同じ意味の行を2つ並べない）
        cancelItem("手元のまま"),
        { label: "$(files) 別のファイルで追加", action: "side" as const },
        ...(input.canReplace
          ? [
              {
                label: "$(replace-all) 届いた本文へ置換",
                detail:
                  arrivedCount < localCount
                    ? "届いた本文のほうが短いです。有料の記事では、無料の部分だけが届くことがあります"
                    : "手元の文は原稿に残りません（控えには残ります）",
                action: "replace" as const,
              },
            ]
          : []),
      ],
      {
        title: `「${input.title}」は、手元と中身が違います`,
        placeHolder: `左が手元（${formatCount(localCount)}字）、右が届いた本文（${formatCount(arrivedCount)}字）です`,
        ignoreFocusOut: true,
      }
    );
    return picked && "action" in picked ? picked.action : "keep";
  } finally {
    await closeDiff(left);
    provider.dispose();
  }
}

async function closeDiff(left: vscode.Uri): Promise<void> {
  try {
    const tabs = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => tab.input instanceof vscode.TabInputTextDiff && tab.input.original.toString() === left.toString());
    if (tabs.length > 0) await vscode.window.tabGroups.close(tabs);
  } catch (error) {
    // 読み取り専用の仮の文書なので、残っても作者が閉じればよい
    logLine(`note の記事の違いの画面を閉じられませんでした：${messageOf(error)}`);
  }
}

/** 手元に在る記事の隣へ、届いた本文の画像を置く（書き戻しはまだ） */
async function imagesForHeld(
  work: WorkEntry,
  filePath: string,
  incoming: Incoming,
  current: string,
  cover: string | undefined,
  writable: ((ch: string) => boolean) | undefined,
  deps: NoteBackupImportDeps
): Promise<{ body: PlacedImages; read: Awaited<ReturnType<typeof readArrivedImages>> }> {
  const known = await presentSources(work, filePath, incoming.sources);
  const read = await readArrivedImages(deps, {
    work,
    addresses: noteImageAddresses(incoming.text).filter((address) => !known.has(address)),
    cover,
  });
  useLogFile(work.folderPath);
  const body = await placeArrivedImages({
    work,
    articlePath: filePath,
    text: incoming.text,
    known,
    read,
    current,
    ...(writable ? { writable } : {}),
  });
  if (hasNoteExportAddress(body.text)) {
    await body.undo();
    throw new ImportStopped(`「${path.basename(filePath)}」の画像を「画像」フォルダーに置けなかったため、手元の記事は変えていません。`);
  }
  return { body, read };
}

/** 届いた本文を、手元の記事の隣へ別のファイルで置く（競合の「両方とも残す」と同じ名前。話の数には入らない） */
async function placeBeside(
  work: WorkEntry,
  filePath: string,
  incoming: Incoming,
  /** 手元の記事の、いまの本文（画像の番号を使い回さないため） */
  current: string,
  kept: string,
  lead: string,
  deps: NoteBackupImportDeps
): Promise<void> {
  const folder = path.dirname(filePath);
  const name = path.basename(filePath);
  const stem = name.slice(0, name.length - path.extname(name).length);
  const names = await namesIn(folder);
  for (const other of names.filter((one) => isConflictSideFile(one) && one.startsWith(`${stem}.`))) {
    const bytes = await readManuscript(path.join(folder, other), other);
    const inSources = (text: string) => withNoteImageSources(text, incoming.sources);
    if (!bytes || !sameNoteText(inSources(decodeBytes(bytes).text), inSources(incoming.text))) continue;
    notify(work, path.join(folder, other), deps, {
      problems: [kept],
      done: `${lead}届いた本文は、もう「${other}」に置いてあります。手元の「${name}」は変えていません。`,
    });
    return;
  }
  const images = await imagesForHeld(work, filePath, incoming, current, undefined, undefined, deps);
  const side = path.join(folder, sideFileName(name, new Date(), new Set(await namesIn(folder))));
  try {
    await atomicWriteFile(side, utf8(images.body.text), { mode: "create" });
  } catch (error) {
    await images.body.undo();
    logFailure("届いた note の本文を別のファイルに置く", { ファイル: side, 内容: messageOf(error) });
    throw new ImportStopped(`届いた本文を別のファイルに書けませんでした。手元の「${name}」は変えていません。詳しくはログを見てください。`);
  }
  const keptImages = await keepArticleImages(work, incoming.envelope.id, images.body.pairs);
  logLine(`届いた note の本文を ${path.basename(side)} に置きました（手元の ${name} は変えていません）。`);
  await changed(deps, work, { manuscripts: false });
  notify(work, side, deps, {
    problems: [kept, keptImages, missedImagesNote(images.body.missed)],
    // 話が2つに数えられないよう、作品一覧には並ばない名前。黙っていると、どこへ行ったかを探すことになる
    done: `${lead}届いた本文を「${path.basename(side)}」に置きました（作品一覧には並びません）。手元の「${name}」は変えていません。${savedImagesNote(images.body.pairs.size, false)}`,
  });
}

/** 手元の記事を届いた本文へ置き換える。本文の書き戻しの口を通す（読んだときと違えば書かない・前の文は控えに残る） */
async function replaceArticle(
  work: WorkEntry,
  filePath: string,
  label: string,
  local: TextFileContent,
  incoming: Incoming,
  say: { problems: readonly string[]; lead: string },
  deps: NoteBackupImportDeps
): Promise<void> {
  const wanted = await wantedCover(work, filePath, incoming.envelope.cover);
  const images = await imagesForHeld(work, filePath, incoming, local.text, wanted, writableOf(local), deps);
  await writeArticle(filePath, images.body, local, (reason) => `${say.lead}「${label}」は置き換えていません。${REPLACE_FAILURE[reason]}`);
  const kept = await keepArticleImages(work, incoming.envelope.id, images.body.pairs);
  const cover = await placeArrivedCover(work, filePath, images.read.cover);
  logLine(`${path.basename(filePath)} を、届いた note の本文に置き換えました（前の文は控えに残しました）。`);
  await changed(deps, work, { manuscripts: true });
  notify(work, filePath, deps, {
    problems: [...say.problems, kept, missedImagesNote(images.body.missed, cover.missed)],
    done:
      `${say.lead}「${label}」を届いた本文に置き換えました。前の文は控えに残っています。` +
      savedImagesNote(images.body.pairs.size, cover.saved),
  });
}

export const REPLACE_FAILURE: Readonly<Record<WriteTextFailureReason, string>> = {
  editor_locked: "編集部が校閲中の記事です。校閲が終わってから、もう一度お試しください。",
  modified_externally: "違いを見ている間に、手元の記事が変わりました。もう一度アイコンを押すと、今の中身と比べます。",
  path_conflict: "ほかのアプリがファイルを開いているか、書き込めない場所にあります。少し待ってから、もう一度お試しください。",
  conflict_markers: "届いた本文に、同期の食い違いの印と同じ行（<<<<<<< など）があります。",
  unsaved_changes: "手元の記事に、保存していない変更があります。保存してから、もう一度お試しください。",
  encoding_error: "手元の記事の文字コードで表せない字があります。",
};

/** 画像の保存で書き戻せなかったときの、置き換えと違う言い方 */
const SAVE_FAILURE: Partial<Record<WriteTextFailureReason, string>> = {
  modified_externally: "書き戻す間に、手元の記事が変わりました。もう一度アイコンを押してください。",
  conflict_markers: "手元の記事に、同期の食い違いの印（<<<<<<<）が残っています。",
};

/* ── 一覧とマガジン ───────────────────────────────── */

async function importList(envelope: NoteBackupList, loaded: readonly LoadedWork[], deps: NoteBackupImportDeps): Promise<void> {
  const entry = await resolveAccountWork(envelope.account, loaded, deps);
  if (!entry) return;
  useLogFile(entry.work.folderPath);
  const written = await updateNoteArticles(entry.work, (current) => withNoteList(current, envelope));
  await finishRecords(entry.work, deps, [
    written
      ? `note の記事の一覧（${envelope.articles.length}件）を「${entry.work.title}」に控えました。`
      : `note の記事の一覧（${envelope.articles.length}件）は、前に控えたものと同じでした。`,
    missingText(envelope.articles, loaded),
    unreadableNote(loaded),
  ]);
}

async function importMagazine(
  envelope: NoteBackupMagazine,
  loaded: readonly LoadedWork[],
  deps: NoteBackupImportDeps
): Promise<void> {
  const entry = await resolveAccountWork(envelope.account, loaded, deps);
  if (!entry) return;
  useLogFile(entry.work.folderPath);
  const written = await updateMagazines(entry.work, envelope.account, [
    { id: envelope.id, title: envelope.title, total: envelope.total, readAt: envelope.readAt, items: envelope.articles },
  ]);
  const name = envelope.title ? `マガジン「${envelope.title}」` : "マガジン（題は読めませんでした）";
  const count = envelope.articles.length;
  const partial = envelope.total !== undefined && envelope.total > count;
  await finishRecords(entry.work, deps, [
    partial
      ? `${name}は、${envelope.total}件のうち${count}件まで届きました。` +
        "マガジンの画面を下まで送ってからもう一度アイコンを押すと、残りも入ります。"
      : "",
    written > 0
      ? `${partial ? "届いた分の並び" : `${name}の並び（${count}件）`}を「${entry.work.title}」に控えました。`
      : `${partial ? "届いた分の並び" : `${name}の並び（${count}件）`}は、前に控えたものと同じでした。`,
    missingText(envelope.articles, loaded),
    unreadableNote(loaded),
  ]);
}

async function importMagazines(
  envelope: NoteBackupMagazines,
  loaded: readonly LoadedWork[],
  deps: NoteBackupImportDeps
): Promise<void> {
  const entry = await resolveAccountWork(envelope.account, loaded, deps);
  if (!entry) return;
  useLogFile(entry.work.folderPath);
  const written = await updateMagazines(
    entry.work,
    envelope.account,
    envelope.magazines.map((magazine) => ({
      id: magazine.id,
      title: magazine.title,
      total: magazine.count,
      readAt: envelope.readAt,
    }))
  );
  await finishRecords(entry.work, deps, [
    written > 0
      ? `マガジン${envelope.magazines.length}つの題を「${entry.work.title}」に控えました。`
      : `マガジン${envelope.magazines.length}つの題は、前に控えたものと同じでした。`,
    "中の記事の並びは、それぞれのマガジンの画面でアイコンを押すと入ります。",
  ]);
}

async function updateMagazines(
  work: WorkEntry,
  account: string | undefined,
  arrivals: readonly NoteMagazineArrival[]
): Promise<number> {
  const written = await updateNoteMagazines(work, arrivals);
  // どのアカウントの作品かは記事の一覧の控えが持つ（次から訊かずに決まるように）
  if (account !== undefined) await updateNoteArticles(work, (current) => withNoteAccount(current, account));
  return written;
}

function missingText(
  items: ReadonlyArray<{ readonly id: string; readonly own?: boolean }>,
  loaded: readonly LoadedWork[]
): string {
  const missing = missingNoteArticles(items, heldArticleIds(loaded));
  return missing > 0
    ? `まだ手元に無い記事が${missing}件あります。その記事の画面でアイコンを押すと取り込めます。`
    : "本人の記事は、どれも手元にあります。";
}

async function finishRecords(work: WorkEntry, deps: NoteBackupImportDeps, sentences: readonly string[]): Promise<void> {
  const message = sentences.filter((sentence) => sentence !== "").join("");
  logLine(message);
  await changed(deps, work, { manuscripts: false });
  void vscode.window.showInformationMessage(message);
}

/* ── 知らせ ───────────────────────────────────── */

/** 書いたあとの始末。ここが失敗しても取り込みは済んでいるので、「取り込めませんでした」とは言わない */
export async function changed(deps: NoteBackupImportDeps, work: WorkEntry, change: { manuscripts: boolean }): Promise<void> {
  if (deps.batch) {
    deps.batch.changed(work, change.manuscripts);
    return;
  }
  try {
    await deps.afterChange(work, change);
  } catch (error) {
    logFailure("note記事取込のあとの一覧と執筆量の更新", { 作品: work.title, 内容: messageOf(error) });
  }
}

/**
 * 終わりの知らせ。**入らなかったものを先に言う**（作者は最初の1文で成否を読む）。
 * ボタンの答えは待たない（待つと、次の封筒が「前の取り込みが終わっていない」で断られる）
 */
function notify(
  work: WorkEntry,
  filePath: string,
  deps: NoteBackupImportDeps,
  text: { problems: readonly string[]; done: string; action?: { label: string; run: () => unknown } }
): void {
  const problems = text.problems.filter((problem) => problem !== "");
  const message = [...problems, text.done].join("");
  if (deps.batch) {
    deps.batch.told(message, problems.length > 0);
    return;
  }
  const { action } = text;
  const buttons = [...(action ? [action.label] : []), OPEN];
  whenNoticePicked(
    problems.length > 0
      ? vscode.window.showWarningMessage(message, ...buttons)
      : vscode.window.showInformationMessage(message, ...buttons),
    (picked) => {
      if (picked === OPEN) return deps.openArticle(filePath);
      return action && picked === action.label ? action.run() : undefined;
    },
    { label: "note記事取込", workFolder: work.folderPath }
  );
}

function tell(deps: NoteBackupImportDeps, message: string): void {
  if (deps.batch) deps.batch.told(message, false);
  else void vscode.window.showInformationMessage(message);
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
