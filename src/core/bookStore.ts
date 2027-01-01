import { hasUnsavedEdits } from "./documentDirty";
import * as vscode from "vscode";
import { isFileNotFound } from "./fsErrors";
import * as path from "./paths";
import { fromUri } from "./paths";
import type { WorkEntry } from "../models/types";
import {
  BOOK_DIR,
  BOOK_FILE,
  defaultBookConfig,
  parseBookConfig,
  type BookConfig,
} from "../models/book";
import { readWorkConfig, workPaths } from "./workRegistry";
import { hashBytes } from "./textFile";
import { atomicWriteFile, RECOVERY_DIRECTORY_NAME } from "./atomicWrite";
import { readBytesIfExists } from "./ledgerRead";
import { workLog } from "./logger";

/**
 * 本の設計図（`設定/書籍/book.json`）の読み書き（設計書6.65.6）。
 *
 * **作者が手で開いて直すJSONであり、別の端末からも同期で降ってくる。**
 * エディター画面を開いたまま外で直されたとき、画面の中の古い値で
 * 上書きすると、作者が書いたものが黙って消える。人物（`characterStore`）・
 * 設定資料（`settingsStore`）と同じ約束をここでも守る。
 *
 *   - 読み込み時のハッシュを覚え、保存の直前に照合する。食い違えば止める
 *   - 壊れたJSONは修復しない。読めないと言って止まる
 *   - エディタに未保存の変更があれば書き込まない
 *
 * ## 正規ファイルの世代退避は無い
 *
 * 書き込みは `atomicWriteFile` の**指定なし**（一時ファイル→置き換え）で
 * ある。人物のような世代退避は持たない代わりに、**照合で外部変更を
 * はじく**のと、`設定/` がGit管理下で「復元」から戻せることに頼る
 * （CLAUDE.mdの実装ルール2、`SettingsStore` と同じ形）。
 *
 * ただし**未保存の下書きだけは `.novelai-recovery` へ控える**
 * （`stashDraft`）。WebViewのタブは閉じる前に引き止められないので、
 * 閉じた瞬間に画面の編集が消えてしまうためである。控えは1つだけで、
 * 正規の book.json には触れない。**控えには「どの設計図から書き始めたか」
 * （ハッシュ）も一緒に入れる**——退避したあとに外で直された設計図を、
 * 古い下書きの復元で押し流さないため（設計書6.65.7）。
 */

export type BookStoreErrorKind =
  | "modified_externally"
  | "invalid_json"
  | "unsaved_changes"
  | "not_loaded";

export class BookStoreError extends Error {
  constructor(
    message: string,
    readonly kind: BookStoreErrorKind,
    /** 作者に見せる場所。通知から開けるようにするために持つ */
    readonly filePath?: string
  ) {
    super(message);
    this.name = "BookStoreError";
  }
}

/**
 * 退避した下書きが、**どの設計図から書き始めたか**（設計書6.65.7）。
 *
 * 中身だけを控えると、退避したあとに外（別の窓・GitHub同期・編集部）で
 * book.json が正しく直されていても気づけない。復元した瞬間に、その更新が
 * 画面の古い値で押し流される——保存の関所（`assertSaveAllowed`）は
 * 「開いてから変わっていないか」しか見ないので、**開き直したあとの復元は
 * 素通りする**。
 */
export type DraftBase =
  /** その中身から書き始めた */
  | { kind: "hash"; hash: string }
  /** 退避した時点では book.json が無かった（新しく作りかけていた） */
  | { kind: "absent" }
  /** 基準を控えていない（0.35.5 までの形式）。**分からないので疑う** */
  | { kind: "unknown" };

export interface StashedDraft {
  config: BookConfig;
  base: DraftBase;
}

/** 控えは在るのに、いまは読めない（ほかのアプリが掴んでいるなど）。無いのとは違う */
export const UNREADABLE_DRAFT = "unreadable";

export class BookStore {
  private target: string | null = null;
  /**
   * 読み込んだときの中身のハッシュ。
   *
   * **ファイルが無かったときは null。** 「無かった」と「読んでいない」を
   * 分けないと、外で作られた設計図に気づかず上書きしてしまう。
   */
  private snapshot: string | null = null;
  private loaded = false;
  /**
   * 作者の答え（復元する・捨てる）をまだもらっていない控えが在る。読めなかった控えと、
   * 「下書きは残す」・Esc で残した控え。**保存でも、次の退避でも、黙って消さない**
   */
  private draftAwaitingAnswer = false;

  constructor(private readonly work: WorkEntry) {}

  /** 設計図の場所。作品設定で `設定/` の名前を変えている場合にも従う */
  async filePath(): Promise<string> {
    if (!this.target) {
      const config = await readWorkConfig(this.work);
      this.target = path.join(
        workPaths(this.work, config).settings,
        BOOK_DIR,
        BOOK_FILE
      );
    }
    return this.target;
  }

  /**
   * 設計図を読む。**無ければ作品名から既定値**（書き出しと同じ扱い）。
   *
   * 壊れていたら `invalid_json` で止める。このとき読み込み済みにしないので、
   * 続けて保存しようとしても弾かれる——**読めなかったものを画面の値で
   * 塗り替えない**ためである。
   */
  async load(): Promise<BookConfig> {
    const target = await this.filePath();
    this.loaded = false;
    this.snapshot = null;

    let bytes: Uint8Array | null = null;
    try {
      bytes = await vscode.workspace.fs.readFile(path.toUri(target));
    } catch (error) {
      if (!isFileNotFound(error)) throw error;
    }

    if (!bytes) {
      this.loaded = true;
      return defaultBookConfig(this.work.title);
    }

    let config: BookConfig;
    try {
      config = parseBookConfig(
        JSON.parse(new TextDecoder().decode(bytes)),
        this.work.title
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new BookStoreError(
        `設定/${BOOK_DIR}/${BOOK_FILE} を読み込めませんでした。${detail}` +
          "　直してからもう一度お試しください（自動では書き換えません）。",
        "invalid_json",
        target
      );
    }

    this.snapshot = hashBytes(bytes);
    this.loaded = true;
    return config;
  }

  /** 設計図を書く。**読み込み後に外で変わっていたら書かない** */
  async save(config: BookConfig): Promise<void> {
    if (!this.loaded) {
      throw new BookStoreError(
        "本の設計図を読み込めていないため保存しませんでした。画面を開き直してください。",
        "not_loaded",
        this.target ?? undefined
      );
    }

    const target = await this.filePath();
    await this.assertSaveAllowed(target);

    const bytes = new TextEncoder().encode(
      `${JSON.stringify(config, null, 2)}\n`
    );
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
    await atomicWriteFile(target, bytes);
    this.snapshot = hashBytes(bytes);
  }

  /**
   * 保存してよいかを確かめる。手本は `SettingsStore.assertSaveAllowed`。
   *
   * 「読み込み時と同じ中身がそこにある」ことだけを許す。
   * 消えていた・作られていた・書き換わっていた、のどれも止める。
   */
  private async assertSaveAllowed(target: string): Promise<void> {
    const unsaved = this.dirtyDocumentPath(target);
    if (unsaved) {
      throw new BookStoreError(
        "エディタで開いている book.json に未保存の変更があるため保存しませんでした。" +
          "先にそちらを保存するか閉じてください。",
        "unsaved_changes",
        target
      );
    }

    let current: Uint8Array | null = null;
    try {
      current = await vscode.workspace.fs.readFile(path.toUri(target));
    } catch (error) {
      if (!isFileNotFound(error)) throw error;
    }

    if (!current) {
      // 読み込んだときも無かったのなら、これが最初の1つになる
      if (this.snapshot === null) return;
      throw new BookStoreError(
        externalChangeMessage("読み込んだあとに削除されました"),
        "modified_externally",
        target
      );
    }

    if (this.snapshot === null) {
      throw new BookStoreError(
        externalChangeMessage("画面を開いたあとに作られました"),
        "modified_externally",
        target
      );
    }

    if (hashBytes(current) !== this.snapshot) {
      throw new BookStoreError(
        externalChangeMessage("外部で変更されています"),
        "modified_externally",
        target
      );
    }
  }

  /**
   * 未保存のまま閉じられた画面の控え（設計書6.65.6）。
   *
   * **WebViewのタブには「閉じる前の確認」を出せない**（VS Codeの
   * `WebviewPanel` に、閉じるのを引き止める口が無い）。押した瞬間に
   * 画面ごと消えるので、消える前にここへ置いておき、次に開いたときに
   * 「復元／捨てる」を出す。
   *
   * **1つしか持たない**（世代を積まない）。ここに入るのは「まだ
   * book.json になっていない下書き」であって、正規のファイルの控えでは
   * ないので、いちばん新しいものだけが意味を持つ。ただし、答えをもらって
   * いない控えの上には書かない（`setAsideOlderDraft`）。
   */
  private async draftPath(): Promise<string> {
    const target = await this.filePath();
    return path.join(
      path.dirname(target),
      RECOVERY_DIRECTORY_NAME,
      `${BOOK_FILE}.draft`
    );
  }

  /**
   * 未保存の下書きを退避する。**正規の book.json には触れない。**
   *
   * 失敗しても投げない——閉じる途中で呼ばれるので、ここで例外を出しても
   * 作者に見せる画面がもう無い（控えが取れなかったことは、次に開いても
   * 「復元しますか」が出ないことで分かる）。
   */
  async stashDraft(config: BookConfig): Promise<boolean> {
    try {
      let target = await this.draftPath();
      await vscode.workspace.fs.createDirectory(
        path.toUri(path.dirname(target))
      );
      if (this.draftAwaitingAnswer && !(await this.setAsideOlderDraft(target))) {
        // 前の控えを動かせない（掴まれている）。上書きせず、今回の分を別の名前で残す
        target = asideName(target);
        workLog(this.work.folderPath).line(`EPUBエディターの保存していない編集を控えました：${target}`);
      }
      // **控えは `{ baseHash, draft }` の形で書く**（2026-09-06）。
      // `baseHash` は退避した時点の book.json のハッシュで、null は
      // 「そのときファイルが無かった」。読み込めていないときは項目ごと
      // 落として「基準不明」にする（null と混ぜない）
      const envelope = {
        ...(this.loaded ? { baseHash: this.snapshot } : {}),
        draft: config,
      };
      await atomicWriteFile(
        target,
        new TextEncoder().encode(`${JSON.stringify(envelope, null, 2)}\n`)
      );
      return true;
    } catch {
      return false;
    }
  }

  /** 答えをもらっていない前の控えを、別の名前へ移す。元の名前が空いたら true */
  private async setAsideOlderDraft(target: string): Promise<boolean> {
    const older = asideName(target);
    try {
      await vscode.workspace.fs.rename(path.toUri(target), path.toUri(older), { overwrite: false });
      workLog(this.work.folderPath).line(`EPUBエディターの前の控えを、別の名前で残しました：${older}`);
      return true;
    } catch (error) {
      return isFileNotFound(error);
    }
  }

  /**
   * 退避してある下書き。無ければ null、在るのに読めなければ `UNREADABLE_DRAFT`。
   *
   * **ここで投げない。** 控えが読めない・壊れているだけで、EPUBエディターが
   * 開けなくなるのは困る。壊れている（JSON として読めない）控えは null を返すが、
   * ファイルは消さずに残す。
   */
  async readStashedDraft(): Promise<StashedDraft | typeof UNREADABLE_DRAFT | null> {
    let bytes: Uint8Array | undefined;
    try {
      bytes = await readBytesIfExists(await this.draftPath());
    } catch {
      this.draftAwaitingAnswer = true;
      return UNREADABLE_DRAFT;
    }
    if (!bytes) return null;
    this.draftAwaitingAnswer = true;
    try {
      const envelope = unwrapDraft(JSON.parse(new TextDecoder().decode(bytes)));
      return {
        config: parseBookConfig(envelope.draft, this.work.title),
        base: envelope.base,
      };
    } catch {
      return null;
    }
  }

  /**
   * 控えの挿絵・ページ位置の指し先を、話の付け替えに合わせる（設計書6.67.3）。付け替えた数を返す。
   *
   * 設計図が変わらない付け替え（保存した挿絵が無い作品）では基準のハッシュも変わらず、復元すると
   * 作者の挿絵が、差し込んだ別の話に付く。**いつの控えか（`baseHash`）は変えない。**
   * 読めない控えはそのまま残す（開くときに知らせる）。
   */
  async followStashedDraft(move: (episodePath: string) => string | undefined): Promise<number> {
    const target = await this.draftPath();
    const bytes = await readBytesIfExists(target);
    if (!bytes) return 0;
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return 0;
    }
    const draft = unwrapDraft(raw).draft as Record<string, unknown> | null;
    if (typeof draft !== "object" || draft === null) return 0;
    let changed = 0;
    for (const entry of [draft.illustrations, draft.pageBreaks].flatMap((list) => (Array.isArray(list) ? list : [])) as unknown[]) {
      const placed = entry as { episodePath?: unknown } | null;
      if (typeof placed?.episodePath !== "string") continue;
      const to = move(placed.episodePath);
      if (to === undefined) continue;
      placed.episodePath = to;
      changed++;
    }
    if (changed > 0) await atomicWriteFile(target, new TextEncoder().encode(`${JSON.stringify(raw, null, 2)}\n`));
    return changed;
  }

  /**
   * 控えの基準が、**いま読んだ設計図と同じか**（設計書6.65.7）。
   *
   * **基準が分からない控え（旧形式）は「違う」に倒す。** 分からないまま
   * 黙って復元すると、外で入った更新を消したことに誰も気づけない。
   * 訊いて答えてもらうほうが安い。
   */
  draftBaseMatchesLoaded(base: DraftBase): boolean {
    if (!this.loaded) return false;
    if (base.kind === "hash") return this.snapshot === base.hash;
    if (base.kind === "absent") return this.snapshot === null;
    return false;
  }

  /**
   * 退避を捨てる（復元しても、捨てると答えても、答えたら消す）。
   * **答えをもらったときだけ呼ぶ。** 保存できたときには呼ばない——そこに残っているのは、
   * 読めなかった控えか、作者が「残す」と答えた控えである
   */
  async clearStashedDraft(): Promise<void> {
    this.draftAwaitingAnswer = false;
    try {
      await vscode.workspace.fs.delete(path.toUri(await this.draftPath()));
    } catch {
      // 無ければそれでよい。消せないことで画面を止めない
    }
  }

  /**
   * 同じファイルが未保存のまま開かれていないか。
   *
   * Windowsは大文字小文字を区別しないので、文字列の一致では見分けられない
   * （`settingsStore.ts` の `isSamePath` と同じ判定）。
   */
  private dirtyDocumentPath(target: string): string | undefined {
    const open = vscode.workspace.textDocuments.find(
      (document) => path.isSamePath(fromUri(document.uri), target) && hasUnsavedEdits(document)
    );
    return open && fromUri(open.uri);
  }
}

/*
  話を book.json でどう指すか（`episodePathFor`、設計書6.65.10）は
  `episodePath.ts` へ移した（2026-10-16。MCP から章の束ねを使うため）。
  ここから引く呼び出し側はそのままでよいように、名前は通しておく。
*/
export { episodePathFor } from "./episodePath";

/** 前の控えと並べて残すときの名前（時刻つき。`.draft` で終わらないので、次に開いても訊かない） */
function asideName(draftPath: string): string {
  return `${draftPath}.${Date.now()}`;
}

/** 外部変更で止めたときの言い方。作者が次に何をすればよいかまで書く */
function externalChangeMessage(reason: string): string {
  return (
    `本の設計図（${BOOK_DIR}/${BOOK_FILE}）が${reason}。` +
    "画面の内容で上書きしないよう保存を中止しました。" +
    "パネルを開き直してください。"
  );
}

/**
 * 控えのファイルから、下書きと基準を取り出す。
 *
 * **旧形式（下書きの中身をそのまま書いていた 0.35.5 まで）も読める。**
 * 控えは作者が書いた編集そのものなので、形が古いというだけで捨てない。
 * ただし基準は分からないので `unknown` にして、復元の前に訊く側へ回す。
 */
function unwrapDraft(raw: unknown): { draft: unknown; base: DraftBase } {
  if (typeof raw === "object" && raw !== null && "draft" in raw) {
    const record = raw as { draft: unknown; baseHash?: unknown };
    if (typeof record.baseHash === "string") {
      return {
        draft: record.draft,
        base: { kind: "hash", hash: record.baseHash },
      };
    }
    // null は「退避した時点でファイルが無かった」。項目ごと無ければ基準不明
    if (record.baseHash === null) {
      return { draft: record.draft, base: { kind: "absent" } };
    }
    return { draft: record.draft, base: { kind: "unknown" } };
  }
  return { draft: raw, base: { kind: "unknown" } };
}
