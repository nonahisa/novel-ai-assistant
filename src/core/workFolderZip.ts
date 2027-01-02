import { unzipSync } from "fflate";
import { isReservedFileName } from "./noteTitleFileName";
import { isUnsafeZipEntryName, WorkZipError, WORK_ZIP_SIZE_LIMITS, type WorkZipSizeLimits } from "./workZip";

/**
 * 作品をまるごと固めた ZIP（モバイル版の［書き出す（ZIP）］）を読む（設計書6.99.9。T0137・D0404）。
 *
 * 投稿サイトのバックアップとは中身が違う。本文のほかに設定資料・記録・絵が入っているので、
 * `.txt` と `.md` だけを `本文/` の下へ移す読み方（`workZip.ts`）を通すと、残りが知らせなしに落ちる。
 *
 * 見分けるのは `.aiwriter/` の中のファイル。投稿サイトのバックアップには無い。
 * VS Code API に依存しない。読むだけで、1文字も書かない。
 */

/** OS が固めるときに足す物。作品の中身ではないので、見分けにも数えない */
function isOsExtra(name: string): boolean {
  return /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$|\._[^/]*$)/i.test(name);
}

/**
 * 作品をまるごと固めた ZIP なら、いちばん外のフォルダー（`題/`。中身だけを固めた物は空文字）。違えば null。
 * モバイル版も同じ見分け方をする。変えるときは知らせる
 */
export function workFolderRootOf(entryNames: readonly string[]): string | null {
  const names = entryNames.map((name) => name.replace(/\\/g, "/")).filter((name) => !isOsExtra(name));
  const hasLedger = (root: string): boolean =>
    names.some((name) => name.startsWith(`${root}.aiwriter/`) && !name.endsWith("/"));
  if (hasLedger("")) return "";
  const outer = new Set(names.map((name) => name.slice(0, name.indexOf("/") + 1)));
  const [only] = [...outer];
  return outer.size === 1 && only && hasLedger(only) ? only : null;
}

export interface WorkFolderFile {
  /** 作品のフォルダーからの道（`/` 区切り） */
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface WorkFolderZip {
  readonly files: readonly WorkFolderFile[];
  /** 入れなかった物（作品のフォルダーからの道） */
  readonly skipped: readonly string[];
  /** `.aiwriter/config.json` の中身。無ければ null */
  readonly configText: string | null;
}

/** 開くだけで動く形式。作品に要らないので、投稿サイトのバックアップと同じく置かない */
const RUNNABLE = /\.(exe|com|scr|msi|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|reg|dll|jar|sh|command|app)$/i;

/** 作品に入れない物か。`ignored` は機械ごとの物の一覧（`workRegistry.ts`。末尾が `/` ならその下の全部） */
function isLeftOut(path: string, ignored: readonly string[]): boolean {
  const lower = path.toLowerCase();
  if (isOsExtra(path) || RUNNABLE.test(path)) return true;
  // 履歴は持ち込まない（前の置き場の同期先や hooks まで付いてくる）
  if (lower.split("/").includes(".git")) return true;
  // 書きかけの一時ファイル
  if (/(^|\/)(\.tmp-[^/]*|\.novelai-[^/]*\.tmp)$/.test(lower)) return true;
  // 表示の設定は作品の一部（note の記事の開き方など）。タスクや起動の設定は持ち込まない
  if (lower.startsWith(".vscode/") && lower !== ".vscode/settings.json") return true;
  return ignored.some((rule) => {
    const known = rule.toLowerCase();
    return known.endsWith("/") ? `${lower}/`.startsWith(known) : lower === known;
  });
}

/**
 * パソコンで固め直した ZIP は、名前が Shift_JIS や印の無い UTF-8 のことがあり、1バイト1字に化けて届く。
 * 全部の名前が1バイトの字だけのときに限って読み直す（1つでもふつうの日本語があれば、化けていない）
 */
function repairNames(names: readonly string[]): Map<string, string> {
  const same = new Map(names.map((name) => [name, name]));
  const isByteName = (name: string): boolean => [...name].every((ch) => ch.charCodeAt(0) <= 0xff);
  if (!names.every(isByteName) || !names.some((name) => /[\u0080-\u00ff]/.test(name))) return same;
  for (const encoding of ["utf-8", "shift_jis"]) {
    try {
      const decoder = new TextDecoder(encoding, { fatal: true });
      return new Map(
        names.map((name) => [name, decoder.decode(Uint8Array.from(name, (ch) => ch.charCodeAt(0)))])
      );
    } catch {
      // この文字コードではない。次を試す
    }
  }
  return same;
}

function some(names: readonly string[]): string {
  return names.slice(0, 5).join("、") + (names.length > 5 ? ` ほか${names.length - 5}件` : "");
}

/**
 * 読んで、そのまま置ける形にする。作品をまるごと固めた ZIP でなければ null。
 *
 * 置けない物が1つでもあれば、1件も渡さずに投げる（半分だけの作品を作らない）
 */
export function readWorkFolderZip(
  zipBytes: Uint8Array,
  ignored: readonly string[],
  limits: WorkZipSizeLimits = WORK_ZIP_SIZE_LIMITS
): WorkFolderZip | null {
  const rawNames: string[] = [];
  try {
    // 名前だけを見る（展開しない）
    unzipSync(zipBytes, { filter: (file) => (rawNames.push(file.name), false) });
  } catch {
    // ZIP として読めないことは、いつもの読み方（`inspectWorkZip`）が理由つきで言う
    return null;
  }
  if (workFolderRootOf(rawNames) === null) return null;

  const repaired = repairNames(rawNames);
  const nameOf = (raw: string): string => (repaired.get(raw) ?? raw).replace(/\\/g, "/").normalize("NFC");
  const unsafe = rawNames.map(nameOf).filter((name) => !isOsExtra(name) && isUnsafeZipEntryName(name));
  if (unsafe.length > 0) {
    throw new WorkZipError(
      "このZIPには、作品フォルダーの外を指すファイル名が入っています。",
      `安全のため、1件も取り込みませんでした。\n\nそのような名前：${some(unsafe)}`
    );
  }
  const root = workFolderRootOf(rawNames.map(nameOf)) ?? "";

  const skipped: string[] = [];
  const wanted = new Map<string, string>();
  const taken = new Map<string, string>();
  const clashes: string[] = [];
  for (const raw of rawNames) {
    const name = nameOf(raw);
    if (name.endsWith("/")) continue;
    if (!name.startsWith(root) || isLeftOut(name.slice(root.length), ignored)) {
      skipped.push(name.startsWith(root) ? name.slice(root.length) : name);
      continue;
    }
    const path = name.slice(root.length);
    const key = path.toLowerCase();
    const before = taken.get(key);
    if (before !== undefined) clashes.push(`${before} と ${path}`);
    taken.set(key, path);
    wanted.set(raw, path);
  }
  // Windows と Mac は大文字と小文字を同じ名前とみなすので、後の物が先の物を消す
  if (clashes.length > 0) {
    throw new WorkZipError(
      "このZIPには、同じ名前とみなされるファイルが2つずつ入っています。",
      `片方が失われるため、1件も取り込みませんでした。\n\n${some(clashes)}`
    );
  }
  const unusable = [...wanted.values()].filter((path) =>
    path.split("/").some((part) => part === "" || /[<>"|?*]|[. ]$/.test(part) || isReservedFileName(part))
  );
  if (unusable.length > 0) {
    throw new WorkZipError(
      "このZIPには、パソコンで使えないファイル名が入っています。",
      `途中で止まらないように、1件も取り込みませんでした。名前を変えてから、もう一度書き出してください。\n\n${some(unusable)}`
    );
  }

  let total = 0;
  const tooLarge: string[] = [];
  const raw = unzipChecked(zipBytes, (file) => {
    const path = wanted.get(file.name);
    if (path === undefined) return false;
    const size = Math.max(file.size, file.originalSize);
    total += size;
    if (size > limits.perEntry) tooLarge.push(path);
    return size <= limits.perEntry && total <= limits.total;
  });
  if (tooLarge.length > 0 || total > limits.total) {
    throw new WorkZipError(
      "このZIPは、展開すると大きすぎるため取り込みませんでした。",
      tooLarge.length > 0 ? `大きすぎるもの：${some(tooLarge)}` : "中のファイルの合計が上限を超えました。"
    );
  }

  const files = [...wanted]
    .map(([name, path]) => ({ path, bytes: raw[name] }))
    .sort((a, b) => a.path.localeCompare(b.path, "ja"));
  const config = files.find((file) => file.path === ".aiwriter/config.json");
  return { files, skipped, configText: config ? new TextDecoder().decode(config.bytes) : null };
}

function unzipChecked(
  bytes: Uint8Array,
  filter: (file: { name: string; size: number; originalSize: number }) => boolean
): Record<string, Uint8Array> {
  try {
    return unzipSync(bytes, { filter });
  } catch (error) {
    throw new WorkZipError(
      "ZIPファイルとして読み込めませんでした。",
      `ファイルが途中で切れていないか、ご確認ください。（${error instanceof Error ? error.message : String(error)}）`
    );
  }
}
