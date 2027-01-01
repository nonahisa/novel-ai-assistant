import * as path from "./paths";
import * as vscode from "vscode";
import { isDirectory, listDirectory, pathExists } from "./fileSystem";
import { parseEpisodeFileName } from "./episodeParser";
import { isPreviousVersionsPath } from "./previousVersions";
import {
  AIWRITER_DIR,
  CONFIG_FILE,
  DEFAULT_MANUSCRIPT_DIR,
  DEFAULT_SETTINGS_DIR,
  type EpisodeKind,
} from "../models/types";

/**
 * 書庫（設計書5.7）。
 *
 * **1つのフォルダーの下に、作品フォルダーを並べた形。** その全体が1つの
 * Gitリポジトリになる。作者はこの形で運用していたが、拡張機能は
 * 「1フォルダー＝1作品」としか見ておらず、取り寄せたリポジトリ全体を
 * 1作品として登録していた（2026-08-21、作者の指摘）。
 *
 * ```
 * HisasNovels/          ← 書庫。ここが1リポジトリ
 * ├─ .git/
 * ├─ いじめられっ子/      ← 作品
 * │  ├─ .aiwriter/config.json
 * │  ├─ 本文/
 * │  └─ 設定/
 * └─ 教科書チート/        ← 作品
 * ```
 *
 * **1リポジトリなので、取り寄せも同期も1回で全作品に効く。** これが
 * 作品ごとにリポジトリを分ける形に対する利点である。
 *
 * 代わりに、**編集部を書庫へ招くことはできない。** GitHubの権限は
 * リポジトリ単位でしかかけられず、招いた時点で全作品が読めてしまう。
 * 編集部へ渡すときは、その作品だけを入れたリポジトリを別に切り出す（5.7.5）。
 */

/** 書庫の中で見つかった、作品らしいフォルダー */
export interface WorkCandidate {
  /** フォルダーの絶対パス */
  folderPath: string;
  /** 既定の作品名（フォルダー名） */
  title: string;
  /**
   * 設定ファイル（`.aiwriter/config.json`）があるか。
   * あれば、この拡張機能で作られた作品だと確実に言える。
   */
  hasConfig: boolean;
  /** すでに登録済みか。登録済みのものは二重に足さない */
  alreadyRegistered: boolean;
}

/** 走査の結果。作品が見つからなかった理由を、呼び出し側が説明できるようにする */
export type CollectionScan =
  | { kind: "collection"; works: WorkCandidate[] }
  /** 指定されたフォルダー自体が作品だった（書庫ではない） */
  | { kind: "single_work" }
  /**
   * 自分も作品に見えるが、**中にも作品が並んでいる。**
   *
   * **機械には決められない。** 書庫の直下に `.aiwriter/config.json` が
   * 残っていることがある（書庫の仕組みができる前に、その全体を1作品として
   * 登録した名残）。実際、作者の `HisasNovels` がこの形だった（2026-08-22）。
   *
   * 以前は「自分が作品なら中を見ない」としていたため、**書庫なのに
   * 1作品と判定され、中の作品を登録する道に入れなかった。**
   */
  | { kind: "work_with_children"; works: WorkCandidate[] }
  /** 中に作品らしいフォルダーが1つも無かった */
  | { kind: "no_works" }
  | { kind: "unreadable"; detail: string };

/**
 * 走査から外すフォルダー。
 *
 * `.git` の中まで潜ると、作品名に見えるフォルダーを拾いかねない。
 * `node_modules` は作品フォルダーにまず現れないが、作者が別の用途で
 * 使っているフォルダーを書庫にしている場合に備える。
 */
const SKIPPED_DIRS = new Set([
  ".git",
  AIWRITER_DIR,
  ".novelai-recovery",
  "node_modules",
  "exports",
]);

/**
 * そのフォルダーが作品かどうか。
 *
 * **設定ファイルがあれば確実。** 無い場合は、本文か設定のフォルダーがあるかで
 * 見当を付ける。作者が手で並べたフォルダーには設定ファイルが無いためである。
 *
 * **本文のフォルダー名は作品ごとに変えられる**（`config.json` の
 * `manuscriptDir`）が、設定ファイルが無いなら既定の名前しかありえない。
 */
export async function looksLikeWork(
  folderPath: string
): Promise<{ isWork: boolean; hasConfig: boolean }> {
  const hasConfig = await pathExists(
    path.join(folderPath, AIWRITER_DIR, CONFIG_FILE)
  );
  if (hasConfig) return { isWork: true, hasConfig: true };

  if (await hasWorkFolders(folderPath)) return { isWork: true, hasConfig: false };

  // **話数ファイルが直下に並んでいる形もある**（2026-08-22、作者の環境で判明）。
  //
  // 「本文」フォルダを作らず、作品フォルダーへ直に `001.txt` を置く運用である。
  // ここを見ていなかったため、**書庫の中の作品が1つも作品と認識されず**、
  // 書庫まるごとが1作品として登録された（328ファイル・996,040字という、
  // 複数作品の話が混ざった一覧になった）。
  return { isWork: await hasEpisodeFiles(folderPath), hasConfig: false };
}

/** 「本文」か「設定」のフォルダーがあるか */
async function hasWorkFolders(folderPath: string): Promise<boolean> {
  return (
    (await isDirectory(path.join(folderPath, DEFAULT_MANUSCRIPT_DIR))) ||
    (await isDirectory(path.join(folderPath, DEFAULT_SETTINGS_DIR)))
  );
}

/**
 * 直下に話数として読めるファイルがあるか。
 *
 * **書庫そのものを作品と誤認しない。** 書庫の直下にも `README.md` や
 * `characters.json` は置かれるが、それらは話数として読めない。
 */
async function hasEpisodeFiles(folderPath: string): Promise<boolean> {
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(path.toUri(folderPath));
  } catch {
    return false;
  }

  for (const [name, kind] of entries) {
    if (kind !== vscode.FileType.File) continue;
    if (isEpisodeFileName(name)) return true;
  }
  return false;
}

/**
 * その名前が本文（話数のファイル）に見えるか。
 *
 * **「本編以外」で通してはいけない。** 読み取れなかったものは `不明` に
 * なるので、`README.md` や `プロンプト雛形.txt` まで本文として数えて
 * しまい、**書庫そのものを作品と誤認する**（テストが捕まえた）。
 */
function isEpisodeFileName(name: string): boolean {
  const extension = path.extname(name).toLowerCase();
  if (extension !== ".txt" && extension !== ".md") return false;
  const parsed = parseEpisodeFileName(name);

  // 話数が読めれば本文
  if (parsed.chapterStart !== null) return true;
  // 話数は無くても、種別が読めれば本文（`プロローグ.txt` など）
  return NAMED_KINDS.has(parsed.kind);
}

/** 話数が無くても本文と分かる種別。`不明` と `本編` は含めない */
const NAMED_KINDS = new Set<EpisodeKind>(["プロローグ", "エピローグ", "幕間"]);

/**
 * その作品フォルダーに、本文のファイルがいくつあるか。
 *
 * **登録する前に、どれくらいの分量かを見せるためだけのもの**（設計書6.97・5.7.3）。
 * 作品として登録すれば `scanner.ts` がきちんと数えるので、ここは
 * **設定ファイルを読まずに済ませる**（まだ登録していない＝設定ファイルが
 * 無いこともある相手なので、読めることを当てにできない）。
 *
 * 見るのは「作品フォルダーの直下」と「既定の本文フォルダーの中（章ごとの
 * フォルダーに分けてある形も1階層だけ）」。**数えられなければ 0 を返す**
 * ——数えられないことを理由に、拾う候補から外してはいけない。
 */
export async function countEpisodeFiles(folderPath: string): Promise<number> {
  const manuscript = path.join(folderPath, DEFAULT_MANUSCRIPT_DIR);
  // 直下に話数を並べる形と、本文フォルダーを使う形の両方がある
  const direct = await countIn(folderPath, false);
  const inside = await countIn(manuscript, true);
  return direct + inside;
}

/** そのフォルダーの中の本文を数える。`descend` なら章フォルダーも1階層見る */
async function countIn(folderPath: string, descend: boolean): Promise<number> {
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(path.toUri(folderPath));
  } catch {
    return 0;
  }

  let count = 0;
  for (const [name, kind] of entries) {
    if (kind === vscode.FileType.File) {
      if (isEpisodeFileName(name)) count += 1;
      continue;
    }
    if (!descend) continue;
    if (SKIPPED_DIRS.has(name) || name.startsWith(".")) continue;
    count += await countIn(path.join(folderPath, name), false);
  }
  return count;
}

/**
 * 書庫の中の作品を探す。
 *
 * **子フォルダーの1階層だけを見る。** 深く潜ると、設定フォルダーの中や
 * 本文の下の章フォルダーまで作品として拾ってしまう。書庫は
 * 「作品を並べただけ」の浅い形にする、という決めごとでもある。
 *
 * @param isRegistered すでに登録済みかを判定する（呼び出し側の登録簿を使う）
 */
export async function scanCollection(
  root: string,
  isRegistered: (folderPath: string) => boolean
): Promise<CollectionScan> {
  // **自分が作品に見えても、中を見る。**
  // 以前はここで打ち切っていたが、書庫の直下に設定ファイルが残っている
  // ことがあり（過去に全体を1作品として登録した名残）、そのせいで
  // 中の作品を登録する道に入れなかった（2026-08-22、作者の環境で判明）
  const self = await looksLikeWork(root);

  let entries: string[];
  try {
    entries = await listDirectory(root);
  } catch (error) {
    // 自分が作品なら、中を読めなくても1作品として扱える
    if (self.isWork) return { kind: "single_work" };
    return {
      kind: "unreadable",
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  // **自分が作品なら、その作品の置き場（本文・設定）は子の作品にしない。**
  // 本文フォルダーに `001.txt` があるだけで「話を直に並べた作品」に見え、
  // ふつうの作品を登録し直すたびに「作品にも書庫にも見えます」と問われていた
  // （2026-09-26、統合テストを書いていて判明）。「中の1件」を選ぶと、
  // 本文フォルダーが別の作品として登録されてしまう
  const ownFolders = self.isWork
    ? await structureFolderKeys(root)
    : new Set<string>();

  const works: WorkCandidate[] = [];
  /** 設定ファイルか「本文」「設定」のフォルダーを持つ子があったか */
  let certainChild = false;
  for (const name of entries) {
    if (SKIPPED_DIRS.has(name) || name.startsWith(".")) continue;
    // 作品の直下の、変換前の写し（設計書6.70.4）。話数の読める名前が並ぶので、外さないと子の作品に見える
    if (self.isWork && isPreviousVersionsPath(name)) continue;
    const folderPath = path.join(root, name);
    if (ownFolders.has(path.folderKeyForComparison(folderPath))) continue;
    if (!(await isDirectory(folderPath))) continue;

    const judged = await looksLikeWork(folderPath);
    if (!judged.isWork) continue;
    certainChild ||= judged.hasConfig || (await hasWorkFolders(folderPath));

    works.push({
      folderPath: path.normalize(folderPath),
      title: name,
      hasConfig: judged.hasConfig,
      alreadyRegistered: isRegistered(path.normalize(folderPath)),
    });
  }

  // **本文のある作品の中の、番号つきのファイルだけのフォルダー（`プロット/01_あらすじ.md` など）は、別の作品ではない**
  // （2027-01-01）。設定ファイルだけが残った書庫の、話を直に並べた作品と同じ形なので、親に本文が在るかで見分ける。
  // 親の本文が直下のファイルだけなら、書庫に置いた番号つきのメモ（`00_覚え書き.md`）かもしれない。番号つきの
  // ファイルを持つ子が2つ以上並んでいたら、決めずに訊く
  if (
    self.isWork &&
    !certainChild &&
    works.length > 0 &&
    ((await hasManuscriptInFolder(root)) || (works.length === 1 && (await hasEpisodeFiles(root))))
  ) {
    return { kind: "single_work" };
  }

  if (works.length === 0) {
    // 中に作品が無いなら、これまでどおり
    return self.isWork ? { kind: "single_work" } : { kind: "no_works" };
  }

  // 作品名の順に並べる。登録簿の並びと揃えて、見つけやすくする
  works.sort((a, b) => a.title.localeCompare(b.title, "ja"));

  // **どちらとも取れるときは、作者に決めてもらう。**
  // 「機械が判断できることを人に聞かない」が方針だが、ここは
  // 機械には判断できない（両方の性質を持っている）
  return self.isWork
    ? { kind: "work_with_children", works }
    : { kind: "collection", works };
}

/**
 * その作品の本文の置き場（既定か、設定ファイルの指すフォルダー）に、本文のファイルがあるか。
 *
 * **本文フォルダーがあるだけでは数えない。** 書庫の全体を1作品として登録した名残には、空の「本文」も残りうる。
 * 本文の置き場が作品の根そのものなら見ない（中の章フォルダーと、並んだ作品とを見分けられない）
 */
async function hasManuscriptInFolder(root: string): Promise<boolean> {
  for (const dir of [await configuredManuscriptDir(root), DEFAULT_MANUSCRIPT_DIR]) {
    if (!dir || path.isAbsolute(dir)) continue;
    const relative = path.relative(root, path.resolve(root, dir));
    if (!relative || path.goesOutside(root, relative)) continue;
    if ((await countIn(path.join(root, relative), true)) > 0) return true;
  }
  return false;
}

/**
 * 作品の構成に含まれる、直下のフォルダー（比べるための鍵）。
 *
 * **設定ファイルが指す場所を先に見る。** 作者は本文フォルダーの名前を
 * 変えられる（`manuscriptDir`。設計書5.1）ので、「本文」という名前だけで
 * 外すと、「原稿」に話を置いた作品でまた問うことになる。
 *
 * **既定の名前も合わせて外す。** 設定ファイルが無い作品は既定の名前しか
 * ありえず、名前を変えた作品に「本文」が残っていても、それは作品ではない
 * （作品の中に「本文」という名の別の作品を置く形は考えない）。
 *
 * 本文を `原稿/本編` のように深い場所へ置いた作品では、**入り口の `原稿` を
 * 外す。** 見ているのは直下の1階層だけで、その下まで作品かを問わないため。
 *
 * **作品の根そのもの（`.` など）を指す値は外す対象にしない。** 外すものが
 * 無いのではなく、根の下の章フォルダーと、書庫に並んだ作品とを、ここでは
 * 見分けられない（5.7.6。書庫の直下に設定ファイルが残った形と同じになる）。
 */
async function structureFolderKeys(root: string): Promise<Set<string>> {
  const dirs = [
    ...(await configuredDirs(root)),
    DEFAULT_MANUSCRIPT_DIR,
    DEFAULT_SETTINGS_DIR,
  ];
  const keys = new Set<string>();
  for (const dir of dirs) {
    if (path.isAbsolute(dir)) continue;
    const relative = path.relative(root, path.resolve(root, dir));
    if (!relative || path.goesOutside(root, relative)) continue;
    const first = relative.split(/[\\/]/u)[0];
    if (!first) continue;
    keys.add(path.folderKeyForComparison(path.join(root, first)));
  }
  return keys;
}

/**
 * 設定ファイルに書かれた本文・設定の置き場。読めなければ空。
 *
 * **ここでは厳しく検めない。** 走査は登録の前の見当付けで、壊れた設定
 * ファイルを直す場でも、それを理由に止める場でもない（登録の側が
 * `parseWorkConfig` で検めて、読めない理由を作者へ出す）。読めなければ
 * 既定の名前だけで外す。
 */
async function configuredDirs(root: string): Promise<string[]> {
  const { manuscriptDir, settingsDir } = await configuredPlaces(root);
  return [manuscriptDir, settingsDir].filter((dir): dir is string => dir !== undefined);
}

async function configuredManuscriptDir(root: string): Promise<string | undefined> {
  return (await configuredPlaces(root)).manuscriptDir;
}

async function configuredPlaces(root: string): Promise<{ manuscriptDir?: string; settingsDir?: string }> {
  let raw: unknown;
  try {
    const bytes = await vscode.workspace.fs.readFile(
      path.toUri(path.join(root, AIWRITER_DIR, CONFIG_FILE))
    );
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const value = raw as Record<string, unknown>;
  const dirOf = (dir: unknown): string | undefined =>
    typeof dir === "string" && dir.trim() ? dir.trim() : undefined;
  return { manuscriptDir: dirOf(value.manuscriptDir), settingsDir: dirOf(value.settingsDir) };
}

/**
 * 走査の結果を、作者に読める言葉にする。
 *
 * **「見つかりませんでした」だけでは次の手が分からない。** どういう形を
 * 探しているのかを添える。
 */
export function describeScan(scan: CollectionScan, root: string): string {
  const name = path.basename(root);
  switch (scan.kind) {
    case "single_work":
      return (
        `「${name}」は作品そのもののようです（本文か設定のフォルダーが直下にあります）。` +
        "書庫として登録するのではなく、「作品を追加」から1作品として登録してください。"
      );
    case "no_works":
      return (
        `「${name}」の中に作品が見つかりませんでした。` +
        "書庫は、作品のフォルダーを並べた形を想定しています" +
        `（それぞれの中に「${DEFAULT_MANUSCRIPT_DIR}」か「${DEFAULT_SETTINGS_DIR}」のフォルダーがある形）。`
      );
    case "unreadable":
      return `「${name}」を読み込めませんでした: ${scan.detail}`;
    case "collection":
      return `${scan.works.length}件の作品が見つかりました。`;
    case "work_with_children":
      return (
        `「${name}」は作品にも書庫にも見えます` +
        `（設定ファイルがあり、中にも${scan.works.length}件の作品が並んでいます）。`
      );
  }
}
