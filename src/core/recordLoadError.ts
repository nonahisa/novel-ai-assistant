/**
 * 設定資料（1件1ファイル）の読み込みの失敗の形。
 *
 * 人物の `CharacterStore` とほかの `SettingsStore` が同じ形で返す。`vscode` に触らない。
 */

/** 「番号の重なり」で読めなかったことの印。**文言での判定をしないため**に持つ */
export interface DuplicateIdMark {
  /** 設定フォルダーの下の置き場（`characters` など） */
  directory: string;
  /** 重なった番号 */
  id: string;
  /** その番号のファイル全部の名前（一覧に出ている1件も含む） */
  files: string[];
}

export interface RecordLoadError {
  file: string;
  message: string;
  /** 番号の重なりで読めなかったときだけ持つ */
  duplicate?: DuplicateIdMark;
}

/** 読み込みの途中で番号の重なりに気づいたときに投げる。`recordLoadErrorOf` が印へ直す */
class DuplicateIdLoadError extends Error {
  constructor(
    message: string,
    readonly duplicate: DuplicateIdMark
  ) {
    super(message);
  }
}

/**
 * 読めた番号の控え。**同じ番号の2件目からは例外にする。**
 *
 * どれが先に読まれるかは一覧の順しだいなので、印には同じ番号のファイルを全部入れる。
 * `files` は1つの配列を分け合い、3件目が見つかると先の印にも加わる。
 */
export class LoadedIds {
  private readonly filesById = new Map<string, string[]>();

  constructor(private readonly directory: string) {}

  add(id: string, file: string, duplicateMessage: string): void {
    const files = this.filesById.get(id);
    if (!files) {
      this.filesById.set(id, [file]);
      return;
    }
    files.push(file);
    throw new DuplicateIdLoadError(duplicateMessage, { directory: this.directory, id, files });
  }
}

export function recordLoadErrorOf(file: string, error: unknown): RecordLoadError {
  return {
    file,
    message: error instanceof Error ? error.message : String(error),
    ...(error instanceof DuplicateIdLoadError ? { duplicate: error.duplicate } : {}),
  };
}

/**
 * 読めない資料があるので、新しい資料を足さずに止めた（2026-12-24）。文は作者に見せられる形で、
 * 「登録できませんでした：」などの後ろに続く。
 *
 * **番号は「読めた資料のいちばん大きい番号の次」で決まる。** 読めない1件を飛ばして足すと、
 * その番号をもう一度使い、読めるようになったあとに片方が「重複しています」で一覧から消える。
 */
export class RecordsUnreadableError extends Error {
  constructor(
    label: string,
    readonly errors: readonly RecordLoadError[]
  ) {
    const names = errors.slice(0, 3).map((error) => error.file).join("、");
    const rest = errors.length > 3 ? ` ほか${errors.length - 3}件` : "";
    super(
      `${label}の資料に読み込めないファイル（${names}${rest}）があり、このまま追加すると同じ番号の資料が2つできるためです。` +
        "中身が破損していれば直してから、ほかのソフトが使っているだけなら少し待ってから、もう一度お試しください。"
    );
    this.name = "RecordsUnreadableError";
  }
}

/** その失敗の中に、番号の重なりがあるか */
export function hasDuplicateIdError(
  errors: ReadonlyArray<{ duplicate?: DuplicateIdMark }>
): boolean {
  return errors.some((error) => error.duplicate !== undefined);
}
