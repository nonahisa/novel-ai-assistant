import { normalizeFile, parseLockEvents, resolveLocks } from "../models/fileLock";
import { EDITOR_SHARE_MANIFEST_FILE, LEDGER_DIRECTORY } from "./editingRepo";
import { RECOVERY_DIRECTORY_NAME } from "./recoveryDirectoryName";

/**
 * 編集部へ渡す写し（編集用の写し。設計書5.7.5）に**何を入れるか**の決まり。
 *
 * - **編集部が校閲中の話（編集部の鍵がある話）は、消さず・写さない。** 校閲中に作者の版で
 *   上書きすると、編集部の読んでいる本文が足元から変わる
 * - 直下で書く作品の原稿は、写したものを**写しの印（目録。`editor-share-manifest.json`）**に
 *   控える。送り直しで消してよいのは、前回この機能が写したものだけ
 * - 回復先（`.novelai-recovery`）は写しに入れない
 *
 * **`vscode` に触らない。** 写す口（`features/shareWithEditor.ts` の `copyForEditor`）は
 * `vscode.workspace.fs` で消す・写すので、モバイル版は import できない。モバイル版は手元に
 * 写しのフォルダーを持たず GitHub の API で直に送るが、パソコンと同じ写しになるよう、
 * 決まりはここに置いて両方が通す。消す・写す・在るかの確かめは呼ぶ側が持つ。
 *
 * 道はすべて作品（写し）の根からの相対で、`/` 区切りで持つ。
 */

/** 写しの印（目録）の、写しの根からの相対（`/` 区切り） */
export const EDITOR_SHARE_MANIFEST_PATH = `${LEDGER_DIRECTORY}/${EDITOR_SHARE_MANIFEST_FILE}`;

/** 目録の中の道は `/` 区切りで持つ（Windows と他の機械で同じ形にする） */
export function manifestKey(relative: string): string {
  return relative.replace(/\\/g, "/");
}

/**
 * 鍵の台帳（`locks.jsonl` の文字列）から、**編集部が押さえているファイル**を取り出す。
 *
 * 突き合わせは `normalizeFile`（小文字・区切りの統一）に揃える。鍵の `file` は小文字で
 * 記録されるので、大文字を含む道（`Manuscript/Chapter03.txt`）が素通りして校閲中の話を
 * 上書き・削除していたことがある。作者が押さえている鍵は数えない（作者の書きかけは渡す）
 */
export function editorLockedFiles(lockText: string): Set<string> {
  const locked = new Set<string>();
  for (const lock of resolveLocks(parseLockEvents(lockText)).values()) {
    if (lock.holderKind === "editor") locked.add(normalizeFile(lock.file));
  }
  return locked;
}

/** その道が校閲中か（綴りの大小・区切りの違いを問わない） */
export function isLockedFile(locked: ReadonlySet<string>, relative: string): boolean {
  return locked.has(normalizeFile(relative));
}

/**
 * 置き換えるフォルダー（本文・設定資料）の中に、校閲中の話があるか。
 * あれば、フォルダーをまるごと消す・写すのをやめ、1件ずつ（校閲中の話を飛ばして）扱う
 */
export function hasLockedUnder(locked: ReadonlySet<string>, directory: string): boolean {
  const prefix = `${normalizeFile(directory)}/`;
  return [...locked].some((key) => key.startsWith(prefix));
}

/** 回復先（`.novelai-recovery`）のフォルダーの名前か。写しに入れない */
export function isRecoveryDirectoryName(name: string): boolean {
  return name === RECOVERY_DIRECTORY_NAME;
}

/** 回復先の中のファイルか（1件ずつ送るモバイル版が、写しから外すのに使う） */
export function isInsideRecoveryDirectory(relative: string): boolean {
  return manifestKey(relative).split("/").slice(0, -1).some(isRecoveryDirectoryName);
}

/**
 * 目録を読む。**無い・読めない・形が違うときは空**（何も消さない側へ倒す）。
 *
 * 目録は作者のデータではなくこの機能が書くものなので、壊れていたら次に写したときに
 * 書き直してよい。ただし壊れた目録を手がかりに消すことはしない。`..` を含む道や
 * 絶対パスは、写しの外を指しうるので使わない。
 */
export function parseShareManifest(text: string): string[] {
  if (text.trim().length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    const files =
      typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>).files
        : undefined;
    if (!Array.isArray(files)) return [];
    return files.filter(
      (entry): entry is string =>
        typeof entry === "string" &&
        entry.length > 0 &&
        !entry.startsWith("/") &&
        !/^[A-Za-z]:/.test(entry) &&
        !entry.split("/").some((part) => part === ".." || part === "")
    );
  } catch {
    return [];
  }
}

/** 目録の中身（書くバイトの元。パソコンとモバイル版で1字も違わないようにここで作る） */
export function shareManifestText(files: readonly string[]): string {
  return `${JSON.stringify({ files: files.map(manifestKey) }, null, 2)}\n`;
}

/**
 * 前回の目録に載っていて、今回は直下から写さないものの扱いを分ける。
 *
 * - `remove`：写しから消す（作品の側で消した話・本文フォルダーへ移した話。残ると編集部は
 *   無い話を校閲する）。在るかの確かめは呼ぶ側
 * - `lockedKept`：校閲中なので、作者の側で消えていても消さない（在れば「飛ばした話」に数える）
 *
 * **消すのは目録に載っているものだけ。** 直下を「原稿に見える名前」で選んで消すと、写しに
 * あった無関係の .txt/.md まで消える。
 *
 * @param rootCopies 今回、直下から写す原稿
 */
export function splitPreviousManifest(
  previous: readonly string[],
  rootCopies: readonly string[],
  locked: ReadonlySet<string>
): { remove: string[]; lockedKept: string[] } {
  const keep = new Set(rootCopies.map(manifestKey));
  const remove: string[] = [];
  const lockedKept: string[] = [];
  for (const entry of previous) {
    if (keep.has(manifestKey(entry))) continue;
    if (isLockedFile(locked, entry)) lockedKept.push(entry);
    else remove.push(entry);
  }
  return { remove, lockedKept };
}

/**
 * 次の目録に載せるもの：今回直下から写した原稿と、**校閲中で残した前回の分**
 * （鍵が解けたあとの送り直しで、作者の側で消えていれば消すため）。
 * 写し終えてから書く（途中で失敗したときに「写した」と控えない）
 */
export function nextShareManifest(
  rootCopies: readonly string[],
  previous: readonly string[],
  locked: ReadonlySet<string>
): string[] {
  return [...rootCopies, ...splitPreviousManifest(previous, rootCopies, locked).lockedKept];
}
