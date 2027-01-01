import * as vscode from "vscode";
import * as paths from "../core/paths";
import type { WorkEntry } from "../models/types";
import { atomicWriteFile } from "../core/atomicWrite";
import { decodePngDataUrl } from "../core/coverBake";
import {
  NOTE_COVER_DIR,
  NOTE_COVER_MAX_BYTES,
  NOTE_COVER_SIZE,
  noteCoverChoiceKey,
  noteCoverChoiceOf,
  noteCoverChoiceToKeep,
  noteCoverFileName,
  noteCoverPath,
  noteCoverSkipNotice,
  noteCoverStart,
  pngSize,
  sniffNoteCoverMime,
  type NoteCoverChoice,
  type NoteCoverDesign,
} from "../core/noteCover";
import {
  POSTING_ENVELOPE_IMAGE_LIMITS,
  noteImageBytesOf,
  postingCoverProblem,
  type PostingEnvelopeCover,
  type PostingEnvelopeImage,
} from "../core/postingEnvelope";
import { bytesToBase64 } from "../core/noteEnvelope";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import { sharedFolderWatchHub, type FolderWatchHub } from "./folderWatchHub";

/**
 * note の扉絵（案1。設計書6.122）の、拡張機能の側の受け答えと保存と、封筒へ載せる口。
 *
 * - 画面（原稿（note）の扉絵の窓）から届く用件の形を検める（画面から届く値を信用しない）
 * - 保存は `<設定>/note扉絵/<記事の名前>.png`。**同じ名前の扉絵があれば、上書きする前に確かめる**
 *   （作者が手で置いた画像かもしれない。黙って上書きしない）
 * - 投稿キットの note の封筒へ、その話の扉絵を `cover` で載せる（ヘルパー 1.3.0）
 *
 * AI に配色を頼む道は `features/noteCoverAi.ts`（登録簿を持つ `extension.ts` が繋ぐ）。
 * **読み書きは `vscode.workspace.fs` と `paths.toUri` だけ**——ブラウザ版でも同じ道（設計書5.8）。
 */

/** 画面から届く扉絵の用件（note の面だけが送る） */
export type NoteCoverIncoming =
  | { type: "noteCoverOpen" }
  | { type: "noteCoverAsk"; mood?: unknown; seq?: unknown }
  | { type: "noteCoverSave"; dataUrl?: unknown; form?: unknown; series?: unknown };

const NOTE_COVER_TYPES = new Set(["noteCoverOpen", "noteCoverAsk", "noteCoverSave"]);

/** 扉絵の用件か（型の名前だけを見る。中身は受ける側が確かめる） */
export function isNoteCoverMessage(message: unknown): message is NoteCoverIncoming {
  return (
    typeof message === "object" &&
    message !== null &&
    NOTE_COVER_TYPES.has(String((message as { type?: unknown }).type))
  );
}

/** AI に頼んだ結果（画面へ返す形。`features/noteCoverAi.ts` が作る） */
export type NoteCoverAiOutcome =
  | { kind: "done"; design: NoteCoverDesign; source: "ai" | "fallback" }
  | { kind: "cancelled" }
  | { kind: "failed" };

/**
 * 画面から届く dataURL の上限（字）。1280×670 の PNG はふつう数百KB〜数MB。
 * 扉絵の上限 10MB を base64 にした長さ＋頭の分で切り、それより長いものは復元する前に断る
 */
const DATA_URL_MAX = Math.ceil((NOTE_COVER_MAX_BYTES * 4) / 3) + 64;

export type NoteCoverSaveResult =
  | { kind: "saved"; filePath: string; relative: string }
  | { kind: "cancelled" }
  | { kind: "failed"; message: string };

/** 形と連載名の覚えを置く所（端末の `globalState` を `verifiedState` で包んだもの。設計書5.7.8） */
export interface NoteCoverMemento {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** 窓を開いたときの形と連載名（作品が無い原稿・覚えが無い・値が壊れているときは初めの値） */
export function noteCoverStartOf(
  store: NoteCoverMemento | undefined,
  work: WorkEntry | undefined,
  title: string
): Required<NoteCoverChoice> {
  const remembered = work && noteCoverChoiceOf(store?.get(noteCoverChoiceKey(work.id)));
  return noteCoverStart(remembered, work?.title, title);
}

/**
 * 保存できた扉絵の形と連載名を、作品ごとに覚える。**保存が済んだときだけ**（やめた・失敗したときは覚えない）。
 * 覚えられなくても扉絵は保存できているので、失敗にせずログへ残す。返すのは覚えたかどうか
 */
export async function rememberNoteCoverChoice(input: {
  result: NoteCoverSaveResult;
  store: NoteCoverMemento | undefined;
  work: WorkEntry;
  title: string;
  form: unknown;
  series: unknown;
  log: (text: string) => void;
}): Promise<boolean> {
  if (!input.store || input.result.kind !== "saved") return false;
  const saved = noteCoverChoiceOf({ form: input.form, series: input.series });
  if (!saved) {
    input.log("扉絵：画面から届いた形か連載名が合わないので、覚えませんでした");
    return false;
  }
  const remembered = noteCoverChoiceOf(input.store.get(noteCoverChoiceKey(input.work.id)));
  const next = noteCoverChoiceToKeep(saved, remembered, input.work.title, input.title);
  try {
    await input.store.update(noteCoverChoiceKey(input.work.id), next);
    return true;
  } catch (error) {
    input.log(`扉絵：形と連載名を覚えられませんでした：${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** 作品の設定フォルダー（作品設定でフォルダー名を変えていればそれに従う） */
async function settingsDirOf(work: WorkEntry): Promise<string> {
  return workPaths(work, await readWorkConfig(work)).settings;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(paths.toUri(filePath));
    return true;
  } catch {
    return false;
  }
}

/** 今ある扉絵を替える前の確かめ（扉絵の窓の［保存］と、手持ちの画像を入れる口の両方が通る） */
export async function confirmNoteCoverOverwrite(relative: string): Promise<boolean> {
  return (
    (await vscode.window.showWarningMessage(
      `扉絵 ${relative} はもうあります。上書きしますか`,
      { modal: true, detail: "上書きすると、前の扉絵は残りません。" },
      "上書き"
    )) === "上書き"
  );
}

/**
 * 画面の canvas から届いた扉絵を保存する。
 *
 * - PNG の印と 1280×670 を確かめる（届いたものを信用しない。`decodePngDataUrl` の検めを使い回す）
 * - 同じ名前の扉絵があれば `confirmOverwrite` で確かめる。断られたら書かない
 * - 無いときは新規作成だけの道（あいだに置かれたら上書きせずに失敗する）、あるときは確かめてから置き換え
 */
export async function saveNoteCover(input: {
  work: WorkEntry;
  episodePath: string;
  dataUrl: unknown;
  confirmOverwrite: (relative: string) => Promise<boolean>;
  /** 失敗の知らせに添える、作者が次にすること。省けば扉絵の窓の［保存］のもの */
  retry?: string;
  log: (text: string) => void;
}): Promise<NoteCoverSaveResult> {
  const retry = input.retry ?? "扉絵の窓を閉じて開き直してから、もう一度［保存］を押してください。";
  if (typeof input.dataUrl !== "string" || input.dataUrl.length > DATA_URL_MAX) {
    input.log("扉絵：画面から届いた画像の形か大きさが合わないので保存しませんでした");
    return { kind: "failed", message: `扉絵を保存できませんでした（画像を取得できませんでした）。${retry}` };
  }
  let bytes: Uint8Array;
  try {
    bytes = decodePngDataUrl(input.dataUrl);
  } catch (error) {
    // 断りの文は表紙の合成のもの（「焼いた表紙」）なので、作者へは扉絵の言い方で出し、元の文はログへ
    input.log(`扉絵：画面から届いた画像を復元できませんでした：${error instanceof Error ? error.message : String(error)}`);
    return { kind: "failed", message: `扉絵を保存できませんでした（画像を取得できませんでした）。${retry}` };
  }
  const size = pngSize(bytes);
  if (!size || size.width !== NOTE_COVER_SIZE.width || size.height !== NOTE_COVER_SIZE.height) {
    input.log(`扉絵：届いた画像の大きさが ${NOTE_COVER_SIZE.width}×${NOTE_COVER_SIZE.height} ではありません（${size ? `${size.width}×${size.height}` : "読めない"}）`);
    return { kind: "failed", message: `扉絵を保存できませんでした（画像の大きさが合いません）。${retry}` };
  }

  let settingsDir: string;
  try {
    settingsDir = await settingsDirOf(input.work);
  } catch (error) {
    // 作品設定が壊れていれば直さずに止める（実装ルール2。理由はログへ）
    input.log(`扉絵：作品設定を読めないので保存しませんでした：${error instanceof Error ? error.message : String(error)}`);
    return { kind: "failed", message: "作品設定（.aiwriter/config.json）を読み込めないため、扉絵を保存できませんでした。" };
  }
  const target = noteCoverPath(settingsDir, input.episodePath);
  const relative = paths.relative(input.work.folderPath, target).split("\\").join("/");
  const already = await exists(target);
  if (already && !(await input.confirmOverwrite(relative))) return { kind: "cancelled" };

  try {
    await vscode.workspace.fs.createDirectory(paths.toUri(paths.dirname(target)));
    /*
      無いときは②の新規作成だけの道（確かめたあとで誰かが置いたら、上書きせずに止まる）。
      あるときは作者が［上書き］を選んだので①の置き換え（扉絵は本文でも設定資料でもない生成物）
    */
    await atomicWriteFile(target, bytes, already ? undefined : { mode: "create" });
  } catch (error) {
    input.log(`扉絵：保存できませんでした（${target}）：${error instanceof Error ? error.message : String(error)}`);
    return {
      kind: "failed",
      message: `扉絵を ${relative} へ保存できませんでした。少し待ってから、${input.retry ?? "もう一度［保存］を押してください。"}`,
    };
  }
  return { kind: "saved", filePath: target, relative };
}

/** その記事の扉絵がもう在るか。作品設定が読めなければ投げる */
export async function hasNoteCover(work: WorkEntry, episodePath: string): Promise<boolean> {
  return exists(noteCoverPath(await settingsDirOf(work), episodePath));
}

/** 取り込んだ記事の扉絵として置ける絵か（種類は中身の頭の印で、大きさはヘルパーと同じ数え方で見る） */
export function usableNoteCover(bytes: Uint8Array): boolean {
  return (
    sniffNoteCoverMime(bytes) !== undefined &&
    noteImageBytesOf(4 * Math.ceil(bytes.length / 3)) <= NOTE_COVER_MAX_BYTES
  );
}

/**
 * note から届いた扉絵を、扉絵の枠の場所へ置く。**在る扉絵は、確かめずにそのまま残す**（作者が作ったものかも
 * しれない）。名前は `.png` のまま：中身が JPEG・WebP でも、枠とヘルパーへ渡す道は中身の頭の印で読む
 *
 * @returns 置いたら true、もう在れば false。書けなければ投げる
 */
export async function placeNoteCover(work: WorkEntry, episodePath: string, bytes: Uint8Array): Promise<boolean> {
  const target = noteCoverPath(await settingsDirOf(work), episodePath);
  if (await exists(target)) return false;
  await vscode.workspace.fs.createDirectory(paths.toUri(paths.dirname(target)));
  try {
    await atomicWriteFile(target, bytes, { mode: "create" });
    return true;
  } catch (error) {
    // 確かめてから書くまでの間に置かれた
    if (await exists(target)) return false;
    throw error;
  }
}

/**
 * 書く面の扉絵の枠に出す絵の、画面で読める場所（設計書6.69「書く面の題と扉絵の場所」）。
 *
 * - その話の扉絵（`<設定>/note扉絵/<記事の名前>.png`）が在るときだけ返す。無ければ undefined（枠は「＋ 扉絵」）
 * - **作品フォルダーの外の設定フォルダーは読ませない**（画面が読める場所は作品フォルダーだけ。
 *   `localResourceRoots`。原稿の画像の行と同じ線引き）
 * - 場所に `?v=<更新時刻>` を付ける。上書き保存は同じ名前なので、付けないと枠が古い絵のまま残る
 * - 作品設定が読めないときは出さない（直さずに止める。理由はログへ）
 *
 * 打つたびには呼ばない（開いたときと、扉絵を保存したあとだけ。呼ぶ側が覚える）
 */
export async function noteCoverViewUri(input: {
  work: WorkEntry | undefined;
  episodePath: string;
  toWebview: (uri: vscode.Uri) => { toString(): string };
  log: (text: string) => void;
}): Promise<string | undefined> {
  if (!input.work) return undefined;
  let settingsDir: string;
  try {
    settingsDir = await settingsDirOf(input.work);
  } catch (error) {
    input.log(`扉絵：作品設定を読めないので、枠に扉絵を出しません：${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  const target = noteCoverPath(settingsDir, input.episodePath);
  if (!paths.isPathInside(input.work.folderPath, target)) return undefined;
  let mtime: number;
  try {
    const stat = await vscode.workspace.fs.stat(paths.toUri(target));
    if (stat.type & vscode.FileType.Directory) return undefined;
    mtime = stat.mtime;
  } catch {
    return undefined;
  }
  const base = input.toWebview(paths.toUri(target)).toString();
  return `${base}${base.includes("?") ? "&" : "?"}v=${mtime}`;
}

/**
 * 記事の名前が変わったとき、扉絵（`<設定>/note扉絵/<記事の名前>.png`）の名前も合わせる。
 * 合わせないと、記事の扉絵が画面からも封筒からも消えて見える（設計書6.69「記事の題をファイル名へ」）。
 * 新しい名前の絵が既にあれば、どちらにも触らない。
 *
 * 扉絵は記事の名前（フォルダーを含まない）で引くので、別のフォルダーの同じ名前の話と1枚を分け合う。
 * `sharedWithOthers` が true なら動かさずに写す（動かすと、もう一方の記事から扉絵が消える）。
 *
 * @returns 作者に伝える理由（動かした・動かす絵が無いなら undefined）
 */
export async function moveNoteCover(
  work: WorkEntry,
  from: string,
  to: string,
  /** 古い名前の扉絵を、ほかの話も使っているか（扉絵があるときだけ訊く。作品を走査するため） */
  sharedWithOthers: () => Promise<boolean>
): Promise<string | undefined> {
  const settingsDir = await settingsDirOf(work);
  const sourcePath = noteCoverPath(settingsDir, from);
  const source = paths.toUri(sourcePath);
  const target = noteCoverPath(settingsDir, to);
  // 記事のフォルダーや拡張子だけが変わった
  if (sourcePath === target) return undefined;
  try {
    await vscode.workspace.fs.stat(source);
  } catch {
    return undefined;
  }
  // 英字の大小だけの違いは同じ1枚なので、写す相手が居ない
  const sameFile = paths.isSamePath(sourcePath, target);
  try {
    if (!sameFile && (await sharedWithOthers())) {
      await vscode.workspace.fs.copy(source, paths.toUri(target), { overwrite: false });
    } else {
      await vscode.workspace.fs.rename(source, paths.toUri(target), { overwrite: false });
    }
    return undefined;
  } catch {
    // 大小だけの違いなら、名前を直せなくても同じ絵が見つかる
    if (sameFile) return undefined;
    return (
      `扉絵の名前を記事に合わせられませんでした。「${NOTE_COVER_DIR}」の「${noteCoverFileName(from)}」を、` +
      `「${noteCoverFileName(to)}」に変えてください（同じ名前の絵があれば、どちらを使うかを選んでください）。`
    );
  }
}

/**
 * 投稿キットの note の封筒へ載せる扉絵を読む（その話の `<設定>/note扉絵/<記事の名前>.png`）。
 *
 * - 無ければ何も載せず、知らせも出さない（扉絵を作っていない話がふつう）
 * - 頭の印で形を決め（PNG・JPEG・WebP）、1枚 10MB・`images` との合計 25MB をヘルパーと同じ式で数える。
 *   超えたら載せずに理由を返す（本文の貼り込みは止めない）
 */
export async function noteCoverForEnvelope(input: {
  workFolder: string | undefined;
  episodePath: string | undefined;
  images: readonly PostingEnvelopeImage[];
  work?: WorkEntry;
  onReadError?: (location: string, error: unknown) => void;
}): Promise<{ cover?: PostingEnvelopeCover; notice?: string }> {
  if (!input.workFolder || !input.episodePath || !input.work) return {};
  /*
    作品設定が読めないとき（壊れた JSON など）は扉絵を載せずに進む。
    扉絵のために本文の貼り込みまで止めない（理由はログへ）
  */
  let settingsDir: string;
  try {
    settingsDir = await settingsDirOf(input.work);
  } catch (error) {
    input.onReadError?.(input.work.folderPath, error);
    return {};
  }
  const location = noteCoverPath(settingsDir, input.episodePath);
  const fileName = `${NOTE_COVER_DIR}/${noteCoverFileName(input.episodePath)}`;
  const imagesBytes = input.images.reduce((sum, image) => sum + noteImageBytesOf(image.data.length), 0);

  let size: number;
  try {
    const stat = await vscode.workspace.fs.stat(paths.toUri(location));
    if (stat.type & vscode.FileType.Directory) return {};
    size = stat.size;
  } catch {
    return {};
  }
  // 読む前に大きさを見る（10MB を超えるファイルを読み込んで捨てない）
  const helperBytes = noteImageBytesOf(4 * Math.ceil(size / 3));
  if (helperBytes > NOTE_COVER_MAX_BYTES) return { notice: noteCoverSkipNotice(fileName, "tooLarge") };
  if (imagesBytes + helperBytes > POSTING_ENVELOPE_IMAGE_LIMITS.bytesTotal) {
    return { notice: noteCoverSkipNotice(fileName, "totalTooLarge") };
  }
  let bytes: Uint8Array;
  try {
    bytes = await vscode.workspace.fs.readFile(paths.toUri(location));
  } catch (error) {
    input.onReadError?.(location, error);
    return {};
  }
  const mime = sniffNoteCoverMime(bytes);
  if (!mime) return { notice: noteCoverSkipNotice(fileName, "format") };
  const cover: PostingEnvelopeCover = { mime, data: bytesToBase64(bytes) };
  // 読んだ中身で数え直す（大きさを見てから読むまでに書き換わることがある）
  const problem = postingCoverProblem(cover, imagesBytes);
  if (problem === "too-large") return { notice: noteCoverSkipNotice(fileName, "tooLarge") };
  if (problem === "total-too-large") return { notice: noteCoverSkipNotice(fileName, "totalTooLarge") };
  if (problem) return { notice: noteCoverSkipNotice(fileName, "format") };
  return { cover };
}

/** 枠の絵を確かめ直すまでの間。打つたびにファイルを見ない（書く面の画像の行と同じ考え） */
export const NOTE_COVER_RECHECK_MS = 3000;

/** 書く面の扉絵の枠に出す絵の場所の覚え（`noteCoverMemo`） */
export interface NoteCoverMemo {
  /** いまの絵の場所。無ければ空文字（画面は「＋ 扉絵」の空の枠） */
  now(): Promise<string>;
  /** 忘れる（この窓で扉絵を保存したとき） */
  forget(): void;
  /** すぐ確かめ直す。前に答えた絵と変わっていれば true（呼ぶ側が画面へ送り直す） */
  recheck(): Promise<boolean>;
}

/**
 * 書く面の扉絵の枠に出す絵の場所の覚え（設計書6.69「書く面の題と扉絵の場所」）。
 *
 * **覚えたままにしない。** 扉絵は製品の外でも変わる（作者や母艦が直に置く・別の機械から git で届く）。
 * 前は扉絵の窓で保存したときだけ忘れていたので、開き直すまで古い枠のままだった（2026-12-20）。
 * 「無い」も同じに確かめ直す（無かった所へ置かれるのがいちばん多い）
 */
export function noteCoverMemo(
  load: () => Promise<string | undefined>,
  clock: () => number = Date.now
): NoteCoverMemo {
  let seen: { uri: string; at: number } | undefined;
  // 確かめている間に忘れた・確かめ直したら、先に始めた方の（古い）答えを覚えない
  let turn = 0;
  const check = async (): Promise<string> => {
    const mine = ++turn;
    const uri = (await load()) ?? "";
    if (mine === turn) seen = { uri, at: clock() };
    return uri;
  };
  return {
    now: async () => (seen && clock() - seen.at < NOTE_COVER_RECHECK_MS ? seen.uri : check()),
    forget: () => {
      turn += 1;
      seen = undefined;
    },
    recheck: async () => {
      const before = seen?.uri;
      return (await check()) !== before;
    },
  };
}

/**
 * その話の扉絵のファイルが変わったら `recheck` を呼ぶ。
 *
 * フォルダーの見張りだけに頼らない：開いているフォルダーの外やブラウザ版では鳴らないことが
 * あるので、**窓が前に戻ったとき**にも確かめる（ほかのアプリで絵を置いて VS Code へ戻る、の順がふつう）
 */
export function watchNoteCover(input: {
  work: WorkEntry | undefined;
  episodePath: string;
  recheck: () => Promise<void>;
  log: (text: string) => void;
  /** 省けば製品で共有する1つ */
  hub?: FolderWatchHub;
}): vscode.Disposable {
  const items: Array<{ dispose(): unknown }> = [];
  let closed = false;
  const run = () => {
    if (closed) return;
    input.recheck().catch((error: unknown) => {
      input.log(`扉絵：枠の絵を確かめ直せませんでした：${error instanceof Error ? error.message : String(error)}`);
    });
  };
  const work = input.work;
  if (work) {
    void (async () => {
      try {
        const settingsDir = await settingsDirOf(work);
        if (closed) return;
        const key = paths.normalizeForComparison(noteCoverPath(settingsDir, input.episodePath));
        // 自前では張らない（作品フォルダーごとに1本へ束ねてある。folderWatchHub.ts）
        items.push(
          (input.hub ?? sharedFolderWatchHub()).subscribe({
            root: work.folderPath,
            accepts: (filePath) => paths.normalizeForComparison(filePath) === key,
            onEvent: run,
          })
        );
      } catch {
        // 作品設定が読めないときは、窓が戻ったときと、打ったときの確かめ直しに頼る
      }
    })();
    try {
      items.push(
        vscode.window.onDidChangeWindowState((state) => {
          if (state.focused) run();
        })
      );
    } catch {
      // 試験の代役などで窓の知らせが無いとき
    }
  }
  return new vscode.Disposable(() => {
    closed = true;
    for (const item of items) item.dispose();
  });
}
