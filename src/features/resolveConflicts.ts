import * as path from "../core/paths";
import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import type { WorkEntry } from "../models/types";
import { scanWork } from "../core/scanner";
import { isNoteMagazinePath, isNoteMagazineText } from "../core/ledgerListMerge";
import {
  bodyWriteRefusal,
  decodeBytes,
  encodeForNewFile,
  hasUnsavedChanges,
  readTextFile,
  settleConflictedText,
  type TextFileContent,
} from "../core/textFile";
import {
  atomicWriteFile,
  createManagedRecoveryPath,
  newestRecoveryHolding,
  pruneManagedRecoveries,
} from "../core/atomicWrite";
import { isNotFound } from "../core/fileRead";
import { sha256Bytes } from "../core/hash";
import {
  checkoutSide,
  keepSideOfConflict,
  readRepoRoot,
  readUnmergedFiles,
  readUnmergedStages,
  settleAsIs,
  settleAsRemoved,
  showStage,
  unmergedPaths,
  type GitCommandRunner,
} from "../core/git";
import { classifyConflicts } from "../core/divergenceScan";
import { isAppendOnlyPath } from "../core/mergePreview";
import { findLeftMarkers } from "./leftMarkers";
import { saveAndSyncLabel } from "../core/syncEntryNames";
import {
  decideByUpdatedAt,
  decideSettingsConflict,
  isSettingsJsonPath,
} from "../core/settingsConflictRule";
import { isWorkConfigPath } from "../core/workConfigMerge";
import {
  describeChoicePlaceholder,
  describeConflict,
  describeKeepBoth,
  FIX_BY_HAND_GUIDE,
  keepBothExample,
  keepConflictSide,
  listFileNames,
  parseConflicts,
  sideFileName,
  sideNames,
  type ConflictParseResult,
} from "../core/conflictFile";
import { hasMarkerLines } from "../core/conflictMarkers";
import { toLf } from "../core/eolSpace";
import { describeConflictFields } from "../core/recordFieldLabels";
import { readMachineName } from "./windowCard";
import { countChars, formatCount } from "../core/charCount";
import { logFailure, logStep, showLog, useLogFile } from "../core/logger";
import { lastAuthorOf, readOperationInProgress, runGit } from "../core/git";
import type { ConflictWalkStart } from "../core/divergenceScan";
import { cancelItem } from "../views/dialogs";
import { openInDefaultEditor } from "../views/openDocument";
import { whenNoticePicked } from "../views/notify";

/**
 * 競合の解決（設計書5.5.4）。
 *
 * 同一人物が書いている以上「どちらが正しいか」は本人が見れば分かる。
 * 機械的なマージは試みず、**両方を並べて選ばせる**。
 *
 * **設計書からの変更：専用WebViewではなくVS Code標準の差分エディタを使う。**
 * 小説は1行が短く段落が多いので、差分は行単位で横に並べて読むのが
 * いちばん分かりやすい。標準の差分エディタは折り返し・移動・検索が
 * そのまま効き、作者が普段使っている表示設定も反映される。
 * 同じものをHTMLで作り直しても劣化版にしかならない。
 *
 * **原稿は、見せたとおりの文にする**（2026-12-24）。以前は `checkout --ours` で片側の版を丸ごと
 * 書き戻していた。見せている左右の文には、食い違っていない所の直しが両側とも入っているので、
 * 丸ごと戻すと、もう1台だけが直した別の行が、見えていたのに消えた。選んだ側の行だけを残した中身を、
 * 本文の書き戻しと同じ守り（`settleConflictedText`）で書き、git には「決まった」とだけ伝える。
 * 設定資料のJSONは、行を混ぜると形が壊れうるので、今までどおり片側の版を git に書き戻させる
 * （見せるのもその版）。
 */

/** 差分エディタへ読み取り専用の本文を出すための仕組み */
export const CONFLICT_SCHEME = "novelai-conflict";

export class ConflictContentProvider
  implements vscode.TextDocumentContentProvider
{
  private readonly contents = new Map<string, string>();

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? "";
  }

  /** 本文を登録して、それを指すURIを返す */
  register(key: string, label: string, text: string): vscode.Uri {
    const uri = vscode.Uri.from({
      scheme: CONFLICT_SCHEME,
      // **鍵は伏せ字にしてから入れる。** 分かれた履歴の見比べは作品の id の代わりに
      // 置き場の根を渡すので、Mac・Linux では鍵が「/」で始まり、道が「//…」に
      // なって vscode が断る（UriError。Mac の e2e で見比べが開かなかった、0.133.2）。
      // 鍵は画面に出ない（見出しは label と vscode.diff の題）ので、読めなくてよい
      path: `/${encodeURIComponent(key)}/${label}`,
    });
    this.contents.set(uri.toString(), text);
    return uri;
  }

  clear(): void {
    this.contents.clear();
  }
}

export interface ConflictedFile {
  /** 作品フォルダーからの相対パス */
  relativePath: string;
  absolutePath: string;
  parsed: ConflictParseResult;
  /** gitがマージ未解決としているか。していればgitに版を書き戻させられる */
  unmerged: boolean;
}

export interface ResolveConflictsOptions {
  run?: GitCommandRunner;
  provider: ConflictContentProvider;
}

/**
 * 画面へ登録済みの見比べ用の置き場。
 *
 * **差分エディタは、登録した仕組みからしか本文を読めない**
 * （`registerTextDocumentContentProvider`）。同期の中から合流するときは
 * 呼び出しの経路が違うので、その場で作った置き場を渡しても中身が出ない。
 * 登録した1つをここで覚えておき、経路を問わず同じものを使う。
 */
let registeredProvider: ConflictContentProvider | undefined;

/** `extension.ts` が画面へ登録したときに呼ぶ */
export function useConflictProvider(
  provider: ConflictContentProvider | undefined
): void {
  registeredProvider = provider;
}

/** 画面へ登録してある見比べ用の置き場（退避の文の画面が借りる。`strandedDraftCompare.ts`） */
export function registeredConflictProvider(): ConflictContentProvider | undefined {
  return registeredProvider;
}

export interface WalkConflictsOptions {
  run?: GitCommandRunner;
  /** 省略時は `useConflictProvider` で登録されたものを使う */
  provider?: ConflictContentProvider;
  /**
   * 確認の窓で先に選んだ始め方（作者の裁定、2026-10-01 案2）。
   * あれば入口の窓（全部、新しいほうを採る／1件ずつ選ぶ）を出さない。
   * `manuscriptsOnly` で設定資料が出てきたときだけは、入口の窓で訊く
   */
  start?: ConflictWalkStart;
  /**
   * このパソコンの名前（差分の見出しと選択肢に出す）。`null` は名前が無い
   * （ブラウザ版など）。省けばここで読む——呼び出し側が既に読んでいれば渡す
   */
  machineName?: string | null;
}

/**
 * 見比べの相手。
 *
 * **作品ではなく置き場（リポジトリ）を渡せる形にしてある**（設計書5.5.18）。
 * 同期の中で合流するときは、衝突しているのは置き場ぜんぶであって、
 * どの作品のファイルかは分かれていない（書庫では1つの置き場に複数の作品が
 * 入っている）。`WorkEntry` はこの形をそのまま満たすので、
 * 既存の呼び出しはそのまま通る。
 */
export interface ConflictScope {
  id: string;
  title: string;
  /** gitに渡すときの基点。作品フォルダーか、置き場の根 */
  folderPath: string;
}

/** 1件ぶんの見比べが、どう終わったか */
export type ReviewOutcome =
  /** どちらかの版で確定した */
  | "resolved"
  /** 作者が選ばずに閉じた */
  | "cancelled"
  /**
   * 選んだが、確定できなかった（書き戻しや別ファイルの作成に失敗した）。
   * **「選ばずに閉じた」とは分ける**——閉じたときの訊き直し（「選ばずに
   * 閉じました」）を、失敗のあとに出すと事実と違う
   */
  | "failed"
  /** 「自分で直す」を選んだ。ファイルを開いてある */
  | "manual"
  /** マーカーを読み取れず、こちらからは確定できなかった */
  | "unreadable";

interface ReviewOptions extends ResolveConflictsOptions {
  /**
   * 出さない選択肢。
   *
   * - 合流の途中では「自分で直す」を出さない。**やめれば `merge --abort` で
   *   全部戻る**ので、手で直した内容もそこで消える（設計書5.5.18）
   * - 設定資料のJSONでは「両方を残す」を出さない。別ファイルへ逃がすと
   *   `設定/` に読めない名前のJSONが増え、次の抽出が拾ってしまう
   */
  omit?: ReadonlyArray<"both" | "manual">;
  /** 「いまの原稿のまま確定」を出すか（手で印を消して保存しただけの形から抜ける道） */
  asIs?: boolean;
  /** 確定したことを個別に知らせない（まとめて知らせる側が使う） */
  quiet?: boolean;
  /** このパソコンの名前。`null`・省略なら「このパソコン」とだけ出す */
  machineName?: string | null;
  /**
   * 「両方とも残す」で作った別ファイル（置き場からの道、`/` 区切り）を足す先。
   *
   * **ここでは git に足さない**（索引へ入れない）。合流の途中で足すと、
   * やめたときの `merge --abort` が索引ごと戻し、別ファイルが消えるおそれがある。
   * 記録の直前に、合流する側（`foldDivergence`）がまとめて足す
   */
  sideFiles?: string[];
  /**
   * 合わせた直後の中身の指紋（合流の途中だけ）。**これと違うファイルには、作者の手が入っている**
   * （選ぶ窓が出ている間も、原稿はエディターで開ける）。その文はどの記録にも無い
   */
  asMerged?: ReadonlyMap<string, string>;
  /** 作者が手を入れた文を控えへ写したファイル（置き場からの道）を足す先 */
  kept?: string[];
  /**
   * 一覧を選ばずに閉じたとき、もう一度出すか（作者の裁定、2026-10-11「閉じない＋訊き直す」）。
   * true を返したら同じ一覧をもう一度出す。省けば、閉じたら「選ばずに閉じた」で終わる
   */
  onClosed?: () => Promise<boolean>;
}

/** その作品の、競合の印が残っている話を集める */
export async function findConflictedFiles(
  work: WorkEntry,
  run?: GitCommandRunner
): Promise<ConflictedFile[]> {
  const unmerged = new Set(await unmergedPaths(work.folderPath, run));
  const scan = await scanWork(work, { announce: true });
  const files: ConflictedFile[] = [];

  for (const episode of scan.episodes) {
    if (!episode.hasConflictMarkers) continue;
    const file = await readTextFile(episode.filePath);
    const relative = toRepositoryRelative(work.folderPath, episode.filePath);
    files.push({
      relativePath: relative,
      absolutePath: episode.filePath,
      parsed: parseConflicts(file.text),
      unmerged: unmerged.has(relative),
    });
  }
  return files;
}

/** 作品フォルダーからの相対パスを、gitへ渡せる形（`/` 区切り）にする */
export function toRepositoryRelative(
  workFolder: string,
  filePath: string
): string {
  return path.relative(workFolder, filePath).split(path.sep).join("/");
}

/**
 * ［残す文を選ぶ］の入口。**どの形で止まっていても、ここから抜けられるようにする**（設計書5.5.4）。
 *
 * 来る形は2つ。(1) git が食い違ったままとしている置き場（作者やほかの道具が git を直に使った、合流の途中で
 * VS Code が落ちた）。(2) 競合の印ごと記録されてしまった話（git は食い違いと言わない）。
 *
 * (1) は**置き場ぜんぶを見る**。書庫では、ボタンが渡す作品と食い違った作品が別のことがあり、作品の中だけを
 * 見ると「決まっていない話はありません」と答えて、同じ所を回る。
 */
export async function resolveWorkConflicts(
  work: WorkEntry,
  options: ResolveConflictsOptions
): Promise<void> {
  // **この先の記録は、その作品のログファイルへ残す**（0.43.3 と同じ）。
  // 1件ずつの処理は置き場（`ConflictScope`）しか受け取らないので、入口で向ける
  useLogFile(work.folderPath);
  const root = await readRepoRoot(work.folderPath, options.run);
  const place: ConflictScope = { id: work.id, title: work.title, folderPath: root ?? work.folderPath };
  let settled = root ? await settleRuledFiles(place, options.run) : 0;

  const machineName = await readMachineName();
  for (;;) {
    const files = await collectUndecided(work, place, root !== undefined, options.run);
    if (files.length === 0) {
      vscode.window.showInformationMessage(
        settled > 0
          ? `残す文がすべて決まりました。「${saveAndSyncLabel()}」を押すと、記録して送信します。`
          : `「${work.title}」に、どちらの文を残すか決まっていない話はありません。`
      );
      return;
    }

    const picked = await showQuickPickKeepingFocus(
      [
        ...files.map((one) => ({
          label: `$(warning) ${path.basename(one.file.relativePath)}`,
          description:
            one.file.parsed.hunks.length > 0 || one.file.parsed.malformed
              ? describeConflict(one.file.parsed)
              : "印は残っていません（内容を確認して決めます）",
          detail: one.file.relativePath,
          one,
        })),
        cancelItem(),
      ],
      {
        title: `どちらの文を残すか決まっていない話（${files.length}件）`,
        placeHolder: "内容を見比べるファイルを選んでください",
      }
    );
    if (!picked || !("one" in picked)) return;

    const { file, scope } = picked.one;
    // 同じ話を2台で別々の名前に変えたものは、2つの名前を1組で訊く
    const provider = options.provider;
    const { findRenamedApart, reviewRenamedApart } = await import("./renamedApart.js");
    const pair = (
      await findRenamedApart(scope.folderPath, files.filter((one) => one.scope === scope).map((one) => one.file.relativePath), options.run)
    ).find((one) => one.here === file.relativePath || one.there === file.relativePath);
    if (pair) {
      const outcome = await reviewRenamedApart(scope.folderPath, pair, { run: options.run, provider, keepCopy: keepRecoveryCopy });
      if (outcome !== "resolved") return;
      settled++;
      continue;
    }
    const json = file.relativePath.toLowerCase().endsWith(".json");
    const outcome = await reviewConflict(scope, file, {
      ...options,
      machineName,
      // JSONを別ファイルへ逃がすと、`設定/` に読めない名前のJSONが増える
      ...(json ? { omit: ["both"] as const } : {}),
      // 手で印を消して保存しただけの形（git は食い違ったままとしている）から抜ける道
      asIs: file.unmerged && file.parsed.hunks.length === 0 && !file.parsed.malformed,
    });
    if (outcome !== "resolved") return;
    settled++;
  }
}

/** 残す文が決まっていない1件と、その道の基点（置き場の根か、作品） */
interface UndecidedFile {
  scope: ConflictScope;
  file: ConflictedFile;
}

/** 残す文が決まっていないファイル。git が食い違ったままとしているもの（置き場ぜんぶ）が先 */
async function collectUndecided(
  work: WorkEntry,
  place: ConflictScope,
  inRepository: boolean,
  run: GitCommandRunner | undefined
): Promise<UndecidedFile[]> {
  const unresolved = inRepository ? ((await readUnmergedFiles(place.folderPath, run)) ?? []) : [];
  const found: UndecidedFile[] = [];
  for (const relative of unresolved) {
    found.push({ scope: place, file: await buildConflictedFile(place, relative) });
  }
  // 印ごと記録されたもの。こちらはボタンが渡した作品の中を見る（［保存・同期］の知らせは、その作品を渡す）
  const recorded = inRepository ? await findLeftMarkers(place.folderPath, [work], run ?? runGit) : [];
  for (const relative of recorded.flatMap((one) => one.files)) {
    if (unresolved.includes(relative)) continue;
    found.push({ scope: place, file: { ...(await buildConflictedFile(place, relative)), unmerged: false } });
  }
  // 印が途中まで消えている話は、話の走査でだけ見つかる
  for (const file of await scanMarkedEpisodes(work, run)) {
    if (file.unmerged || found.some((one) => path.isSamePath(one.file.absolutePath, file.absolutePath))) continue;
    found.push({ scope: work, file });
  }
  return found;
}

/**
 * 話の走査で、印の残っている話を集める。走査できなければ空（作品の設定ファイルに印が残っていると、
 * 作品そのものが開けない。設定ファイルは上で一覧に出ているので、そこから直せる）
 */
async function scanMarkedEpisodes(work: WorkEntry, run: GitCommandRunner | undefined): Promise<ConflictedFile[]> {
  try {
    return await findConflictedFiles(work, run);
  } catch (error) {
    logFailure("印の残っている話を走査できなかった", {
      作品: work.title,
      詳細: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/**
 * 合流と同じ決まりで片づくもの（自動で書かれるもの・追記型の記録・設定資料）を先に片づける。
 * **作者に訊くのは、合流のときに訊くものだけ**にする（設計書5.5.18 の表）。
 *
 * 印の残っていない設定資料は、作者が手で直したものかもしれないので、規則で上書きしない（一覧で訊く）。
 *
 * @returns 片づけた件数
 */
async function settleRuledFiles(place: ConflictScope, run: GitCommandRunner = runGit): Promise<number> {
  const unresolved = (await readUnmergedFiles(place.folderPath, run)) ?? [];
  if (unresolved.length === 0) return 0;
  const { settleByRule, settleRemovedByBoth } = await import("./resolveDivergence.js");
  const fromStash = await isStashConflict(place.folderPath, run);
  // 片づける前の中身。あとで、置き換わったものの控えの場所を言う
  const before = await contentHashes(place.folderPath, unresolved);
  const present = await settleRemovedByBoth(place.folderPath, unresolved, run);
  let count = unresolved.length - present.length;
  const copied = new Set<string>();
  // 1件ずつ片づける。1つがつまずいても、残り（とくに台帳）を作者の選ぶ一覧へ回さない
  for (const relative of present) {
    const classified = classifyConflicts([relative]);
    if (classified.settings.length > 0) {
      const file = await buildConflictedFile(place, relative);
      if (file.parsed.hunks.length === 0) continue;
    }
    /*
      **訊かずに置き換える前に、いまの中身を控えへ写す**（2026-12-24）。止まった置き場では、作者がもう手を
      入れていることがあり、規則は git が持つ版だけを見て書き戻す。写せなければ規則に回さず、一覧で訊く。
      追記型の記録は、いまのファイルの行も混ぜて残すので写さない
    */
    if (classified.manuscripts.length === 0 && before.has(relative) && !isAppendOnlyPath(relative)) {
      if (!(await keepRecoveryCopy(path.join(place.folderPath, relative)))) continue;
      copied.add(relative);
    }
    const settled = await settleByRule(place.folderPath, classified, run, { fromStash });
    if (settled.failed) {
      logFailure("食い違ったままのファイルを規則で片づけられなかった", { 置き場: place.folderPath, 詳細: settled.failed });
    }
    count += settled.resolved.length;
  }
  const after = await contentHashes(place.folderPath, [...before.keys()]);
  // 控えを写したものだけを言う（上で写した分と、もう無い名前を外した分）。git が合わせたままの中身を戻しただけの
  // ものは写していない
  const replaced = [...before]
    .filter(([file, hash]) => hash !== UNREADABLE && !isAppendOnlyPath(file) && after.get(file) !== hash)
    .filter(([file]) => copied.has(file) || !after.has(file))
    .map(([file]) => file);
  if (replaced.length > 0) {
    vscode.window.showInformationMessage(
      `自動で処理したファイル（${listFileNames(replaced)}）の前の中身は、バックアップ（同じフォルダーの .novelai-recovery）に残しました。`
    );
  }
  return count;
}

/**
 * 退避した書きかけを戻すときの食い違いか（合流などの途中の印が無い）。
 *
 * **git の「ours」がこのパソコンの文なのは、合流のときだけ。** 退避の戻しでは、ours が取り込んだ
 * GitHub の文、theirs が書きかけになる。取り違えると、「このパソコン」を選んだ作者の直しが捨てられる。
 */
async function isStashConflict(folder: string, run: GitCommandRunner | undefined): Promise<boolean> {
  return (await readOperationInProgress(folder, run)) === undefined;
}

/** 並べて見せる片側 */
interface ConflictSide {
  text: string;
  /**
   * 残すと決めたときに置く中身（いまのファイルから、印の行と、選ばなかった側の行を除いたもの）。
   * 無ければ、git に片側の版を書き戻させる（設定資料のJSON・印の無い食い違い）
   */
  bytes?: Uint8Array;
  /** この側では、ファイルを消している */
  removed: boolean;
}

interface PreparedConflict {
  ours: ConflictSide;
  theirs: ConflictSide;
  /**
   * 2台が分かれる前には無かった名前か（別々の名前に変えた・片方が新しく足した）。
   * 片側に無いのは「消した」からではないので、そうは言わない
   */
  added: boolean;
  /**
   * いまのファイルが、作者が手で合わせて保存したものか（印は無く、git が持つどちらの版とも違う）。
   * **この文は、まだどの記録にも入っていない。** 選ぶ窓が出ている間にも起きるので、並べるたびに見る
   */
  handMade: boolean;
  /** 並べた時点のファイル。無ければ undefined（片方で消した話など） */
  current?: { hash: string; content: TextFileContent };
  /** 両方で違う欄の呼び名（設定資料・作品の設定で、言えるときだけ） */
  fields?: string[];
  /** 在るのに読めなかったか。**手が入っているか分からず、控えも写せない**ので、確定させない（設計書5.5.22） */
  unreadable: boolean;
}

/**
 * 1ファイルぶんの見比べと解決。
 *
 * **選んでいる間に原稿が書き換わったら、確定せずに並べ直す**（2026-12-24）。印の入った原稿はエディターで
 * 開けるので、作者がそのまま書き足して保存することがある。並べた時点の文で確定すると、書き足した文が消える。
 */
async function reviewConflict(
  work: ConflictScope,
  file: ConflictedFile,
  options: ReviewOptions
): Promise<ReviewOutcome> {
  let current = file;
  for (;;) {
    const outcome = await reviewOnce(work, current, options);
    if (outcome !== "changed") return outcome;
    current = { ...(await buildConflictedFile(work, file.relativePath)), unmerged: file.unmerged };
  }
}

async function reviewOnce(
  work: ConflictScope,
  file: ConflictedFile,
  options: ReviewOptions
): Promise<ReviewOutcome | "changed"> {
  const fileName = path.basename(file.relativePath);
  const fromStash = file.unmerged && (await isStashConflict(work.folderPath, options.run));
  const prepared = await prepareSides(work, file, fromStash, options.run);
  if (!prepared) {
    await vscode.window.showWarningMessage(
      `${fileName} の印（「<<<<<<<」や「=======」）から2台の文の境目を判別できず、2台の文を分けられませんでした。` +
        FIX_BY_HAND_GUIDE
    );
    await openFile(file.absolutePath);
    return "unreadable";
  }
  const { ours, theirs } = prepared;

  // **左右は「このパソコン」と「もう1台」で呼ぶ**（作者の裁定、2026-10-11）。
  // それまでは git の印（`origin/main:本文/第9話.txt`）がそのまま見出しに出ており、
  // 作者には何のことか読めなかった。印ごと記録された話だけは、どちらのパソコンの文かを言えない
  const names = sideNames(file.parsed, file.unmerged);
  const here =
    names.ofMachines && options.machineName ? `このパソコン（${options.machineName}）` : names.left;

  // **誰の版かを出す**（設計書5.5.4）。
  // 「別環境の版」とだけ出すと、編集部の直しが自分の書き忘れに見える。
  // 見分けが付かないまま捨てさせない。
  //
  // 取れなくても止めない。名前が無いだけで、比較そのものはできる
  const theirsAuthor = names.ofMachines
    ? await lastAuthorOf(
        work.folderPath,
        file.relativePath,
        fromStash ? "HEAD" : "MERGE_HEAD"
      ).catch(() => undefined)
    : undefined;
  // 退避してあった書きかけは、まだ誰の記録にもなっていない
  const oursAuthor =
    !names.ofMachines || fromStash
      ? undefined
      : await lastAuthorOf(work.folderPath, file.relativePath, "HEAD").catch(() => undefined);
  // 両方を並べて見せる。左がこのパソコン、右がもう1台
  const key = `${work.id}-${Date.now()}`;
  const leftUri = options.provider.register(key, here, ours.text);
  const rightUri = options.provider.register(key, names.right, theirs.text);
  await vscode.commands.executeCommand(
    "vscode.diff",
    leftUri,
    rightUri,
    `${fileName}：${names.left} ↔ ${names.right}`,
    { preview: true }
  );

  const oursCount = countChars(ours.text).net;
  const theirsCount = countChars(theirs.text).net;
  // 別ファイルの名前は一覧には出さない（幅に収まらず文が切れた。作者の裁定
  // 2026-10-11）。書いたあとの知らせと、そろえたあとの知らせで出す
  const sideName = sideFileName(
    fileName,
    new Date(),
    await namesInFolder(path.dirname(file.absolutePath))
  );

  // **選択肢の意味は変えない**（設計書5.5.4）。出す・出さないだけを場面で選ぶ
  const omitted = new Set(options.omit ?? []);
  // 片方で消した話は、別のファイルへ残す文が無い。読めない字のある版（git が文字に直せない）も写さない
  const unreadable = !theirs.bytes && (theirs.text === UNREADABLE_SIDE || theirs.text.includes(REPLACEMENT_CHARACTER));
  if (ours.removed || theirs.removed || unreadable) omitted.add("both");
  const noun = isWorkConfigPath(file.relativePath)
    ? "設定"
    : isSettingsJsonPath(file.relativePath)
      ? "資料"
      : "話";
  const kept = (side: "left" | "right"): string => {
    if (!names.ofMachines) return "原稿は選んだ文になります。もう一方の文は、履歴とバックアップに残ります。";
    const [mine, other] = side === "left" ? ["このパソコン", "もう1台"] : ["もう1台", "このパソコン"];
    // detail は全角40字ほどに収める。画面の幅を超えると途中で切れる
    // （2026-10-11、ノートPCで「別の機械 の直しを採り…」と切れていた）
    // 片側の版を丸ごと残す形（設定資料など）では、食い違っていない所も選んだ側の中身になる
    return ours.bytes
      ? `食い違った箇所は${mine}の文になり、${other}の文は原稿に残りません。`
      : `全体が${mine}の中身になり、${other}の中身は残りません。`;
  };
  const removedNote = (name: string): string =>
    prepared.added ? `${name}には、この名前の${noun}がありません` : `${name}では、この${noun}を削除しています`;
  const removedDetail = `選ぶと、この${noun}は削除されます。もう一方の文は、履歴かバックアップに残ります。`;
  const items: Array<vscode.QuickPickItem & { action: ConflictAction }> = [
    {
      label: `$(arrow-left) 左の文を残す（${names.left}）`,
      description: ours.removed
        ? removedNote(names.left)
        : `${formatCount(oursCount)}字` +
          (oursAuthor ? `／最後に編集したのは ${oursAuthor}` : ""),
      detail: ours.removed ? removedDetail : kept("left"),
      action: "ours",
    },
    {
      label: `$(arrow-right) 右の文を残す（${names.right}）`,
      // 編集部と書くときは、右が編集部の直しのことがある。誰の直しかを添える。
      // detail に置くと幅を超えて切れたので、短い形で説明の側へ寄せる
      // （「最後に触ったのは X」と「X の直しを採ります」は同じ人を指すので1つにする）
      description: theirs.removed
        ? removedNote(names.right)
        : `${formatCount(theirsCount)}字` +
          (theirsAuthor ? `／${theirsAuthor} の直しを採ります` : ""),
      detail: theirs.removed ? removedDetail : kept("right"),
      action: "theirs",
    },
  ];
  const asIsName = file.relativePath.toLowerCase().endsWith(".json") ? "いまの中身のまま確定" : "いまの原稿のまま確定";
  if ((options.asIs || prepared.handMade) && prepared.current) {
    // 手で印を消して保存した形。**書いた文をそのまま残す**のがいちばん多い答えなので、先頭に置く
    items.unshift({
      label: `$(check) ${asIsName}`,
      description: `${formatCount(countChars(prepared.current.content.text).net)}字`,
      detail: "自分で直して保存した文を、そのまま残します。",
      action: "asIs",
    });
  }
  if (!omitted.has("both")) {
    items.push({
      label: "$(files) 両方とも残す",
      // 別ファイルの名前は出さない（長く、detail が切れる）。名前は書いたあとの知らせで出す
      description: "原稿は左の文、右の文は別のファイルへ（迷ったときのおすすめ）",
      detail:
        `${names.ofMachines ? "もう1台の文" : "右の文"}は同じフォルダーの別のファイルへ残します。` +
        "あとで読み比べて直せます。",
      action: "both",
    });
  }
  /*
    **印の入っていないファイルを「2台の文が両方入った原稿」と言わない。** 作品の設定は、訊いている間も読めるように
    このパソコンの中身を置いてあり（`keepWorkConfigReadable`）、その途中で落ちると、印の無いまま止まる
  */
  const isMarked = file.parsed.hunks.length > 0 || file.parsed.malformed;
  const holdsOnlyHere =
    !isMarked &&
    !ours.removed &&
    !theirs.removed &&
    prepared.current !== undefined &&
    toLf(prepared.current.content.text) === toLf(ours.text) &&
    toLf(ours.text) !== toLf(theirs.text);
  if (!omitted.has("manual")) {
    items.push({
      label: "$(edit) 自分で直す",
      description: "ファイルを開く",
      detail: isMarked
        ? "2台の文が両方入った原稿を開きます。不要なほうを消して保存してください。"
        : `${holdsOnlyHere ? "いま入っているのは、このパソコンの内容だけです。" : ""}残したい形に直して保存してください。`,
      action: "manual",
    });
  }

  // **差分を読みに行っても閉じない**（ignoreFocusOut）。作者は差分の画面を
  // 触って読み比べるので、そのたびに一覧が消えると「選ばずに閉じた」になる
  // （2026-10-11、作者の実機確認で、選ぶ前に一覧が消えて最初へ戻った）
  const fields = describeConflictFields(prepared.fields ?? []);
  const placeHolder = describeChoicePlaceholder(file.parsed, names) + (fields ? `／${fields}` : "");
  const pickAction = async (): Promise<(typeof items)[number] | undefined> => {
    for (;;) {
      const picked = await showQuickPickKeepingFocus([...items, cancelItem()], {
        title: `${fileName}：どちらの文を残しますか`,
        placeHolder,
        ignoreFocusOut: true,
      });
      if (picked && "action" in picked) return picked;
      // 選ばずに閉じた。訊き直す口があれば訊き、［もう一度選ぶ］なら同じ一覧を出す
      if (!(await options.onClosed?.())) return undefined;
    }
  };
  const choice = await pickAction();
  if (!choice) return "cancelled";

  if (choice.action === "manual") {
    await openFile(file.absolutePath);
    void vscode.window.showInformationMessage(
      (isMarked
        ? FIX_BY_HAND_GUIDE
        : `${holdsOnlyHere ? `${fileName} に入っているのは、このパソコンの内容だけです。` : ""}残したい形に直して保存してください。`) +
        (file.unmerged
          ? `保存したら、もう一度「残す文を選ぶ」で「${asIsName}」を選びます。`
          : `保存したら、「${saveAndSyncLabel()}」を押すと送信できます。`)
    );
    return "manual";
  }

  const moved = await changedSinceShown(file, prepared);
  if (moved) {
    const again = await vscode.window.showWarningMessage(
      moved === "rewritten"
        ? `選んでいる間に、${fileName} が書き換わりました。いまの中身で選び直します。`
        : `${fileName} に、まだ保存していない書き換えがあります。保存してから、選び直してください。`,
      { modal: true, detail: "原稿は、まだ何も変えていません。" },
      PICK_AGAIN
    );
    return again === PICK_AGAIN ? "changed" : "cancelled";
  }
  if (choice.action === "asIs" && prepared.current && hasMarkerLines(prepared.current.content.text)) {
    // このまま確定すると、合わせた中身の検査で選んだ分が全部戻る（合流の外では、印ごと記録される）
    const again = await vscode.window.showWarningMessage(
      `${fileName} に、印の行（「<<<<<<<」や「>>>>>>>」）がまだ残っています。`,
      { modal: true, detail: "その行を消して保存してから、選び直してください。原稿は、まだ何も変えていません。" },
      PICK_AGAIN
    );
    return again === PICK_AGAIN ? "changed" : "cancelled";
  }

  const applied = await applyChoice(work, file, choice.action, {
    prepared,
    sideName,
    keptName: choice.action === "theirs" ? names.right : here,
    otherName: names.ofMachines ? "もう1台の文" : "右の文",
    fromStash,
    options,
  });
  return applied ? "resolved" : "failed";
}

type ConflictAction = "ours" | "theirs" | "both" | "manual" | "asIs";

/** 文字に直せなかったバイトの代わりに入る字（U+FFFD）。コードで作る（スキル shell-safety） */
const REPLACEMENT_CHARACTER = String.fromCharCode(0xfffd);

/**
 * 並べて見せる左右の文を組む。印が欠けていて分けられなければ undefined。
 *
 * - 本文に印が残っている → いまのファイルから、片側の行だけを残した中身（見せた文＝残る文）
 * - 設定資料のJSON・印の無い食い違い（片方で消した話、手で印を消した話）・印から境目を決められない話
 *   → git が持つ版（丸ごと）
 */
async function prepareSides(
  work: ConflictScope,
  file: ConflictedFile,
  fromStash: boolean,
  run: GitCommandRunner | undefined
): Promise<PreparedConflict | undefined> {
  let bytes: Uint8Array | undefined;
  let unreadable = false;
  try {
    bytes = await vscode.workspace.fs.readFile(path.toUri(file.absolutePath));
  } catch (error) {
    // 無いのは、片方で消した話など。git が持つ版で見比べる
    unreadable = !isNotFound(error);
  }
  const current = bytes ? { hash: sha256Bytes(bytes), content: decodeBytes(bytes) } : undefined;
  const known = file.unmerged ? (await readUnmergedStages(work.folderPath, run))?.get(file.relativePath) : undefined;
  const handMade =
    bytes !== undefined &&
    file.parsed.hunks.length === 0 &&
    known !== undefined &&
    known.has(2) &&
    known.has(3) &&
    (await differsFromBothSides(work.folderPath, file.relativePath, run));
  const swap = (git: { ours: ConflictSide; theirs: ConflictSide }): PreparedConflict => ({
    // ここから先の ours・theirs は、画面の言葉（左・右）で持つ
    ours: fromStash ? git.theirs : git.ours,
    theirs: fromStash ? git.ours : git.theirs,
    added: known !== undefined && !known.has(1),
    handMade,
    unreadable,
    ...(fields.length > 0 ? { fields } : {}),
    ...(current ? { current } : {}),
  });
  const stages = known
    ? {
        ours: await showStage(work.folderPath, file.relativePath, 2, run),
        theirs: await showStage(work.folderPath, file.relativePath, 3, run),
      }
    : undefined;

  const json = file.relativePath.toLowerCase().endsWith(".json");
  const fields = await conflictFieldNames(work, file, stages, known, run);
  /*
    **片側の版そのものに、前に記録された印が残っていることがある**（12-23 までの版が印ごと送った話を、
    2台で直した形）。前の印の上下は、このパソコン・もう1台と同じ向きとは限らない（取り込んだ文が上）。
    いまの食い違いと一緒に片側へ決めると、違う側の文が残る。版を丸ごと使い、前の印には触らない——
    印の残った話は `leftMarkers.ts` の知らせから、別に選べる
  */
  const oldMarkers = [stages?.ours, stages?.theirs].some((text) => text !== undefined && hasMarkerLines(text));
  // 食い違ったままの JSON は、git が持つ版を丸ごと使う（下）。印ごと記録された JSON には版が無いので、
  // 印の行を除いた中身を使う（JSON として読めるときだけ）
  if (bytes && file.parsed.hunks.length > 0 && !oldMarkers && (!json || !file.unmerged)) {
    const source = bytes;
    const side = (which: "ours" | "theirs"): ConflictSide | undefined => {
      const version = stages?.[which];
      const kept = keepConflictSide(source, which, version !== undefined && version !== "" && !version.endsWith("\n"));
      if (!kept || (json && !isReadableJson(kept))) return undefined;
      return { text: decodeBytes(kept).text, bytes: kept, removed: false };
    };
    const ours = side("ours");
    const theirs = side("theirs");
    if (ours && theirs) return swap({ ours, theirs });
  }
  // 印ごと記録された話は、git に片側の版が無い。どちらの側にも無いものは、選ぶものが無い
  if (!stages || !known || (!known.has(2) && !known.has(3))) return undefined;
  // **消したかどうかは、版の番号で見る。** 中身を読めなかったこと（大きすぎる など）を「消した」と読まない
  const whole = (text: string | undefined, stage: 2 | 3): ConflictSide => ({
    text: text ?? (known.has(stage) ? UNREADABLE_SIDE : ""),
    removed: !known.has(stage),
  });
  return swap({ ours: whole(stages.ours, 2), theirs: whole(stages.theirs, 3) });
}

/**
 * 設定資料・作品の設定の、両方で違う欄の呼び名。訊かずに合わせる決まり（`settingsConflictRule.ts`）が「決められない」と
 * 言った欄をそのまま出す。言えないもの（壊れた JSON・一覧など）は空
 */
async function conflictFieldNames(
  work: ConflictScope,
  file: ConflictedFile,
  stages: { ours: string | undefined; theirs: string | undefined } | undefined,
  known: ReadonlySet<number> | undefined,
  run: GitCommandRunner | undefined
): Promise<string[]> {
  if (!isSettingsJsonPath(file.relativePath)) return [];
  if (stages?.ours === undefined || stages.theirs === undefined) return [];
  const base = await showStage(work.folderPath, file.relativePath, 1, run);
  const decision = decideSettingsConflict({
    path: file.relativePath,
    base,
    baseUnreadable: base === undefined && known?.has(1) === true,
    ours: stages.ours,
    theirs: stages.theirs,
  });
  return decision.side === "conflict" ? (decision.fields ?? []) : [];
}

/**
 * いまのファイルが、git の持つ2つの版のどちらとも違うか。**改行の自動変換を通した中身で比べる**
 * （`hash-object --path`）。調べられなければ「違う」（控えを写し、作者に選んでもらう側へ倒す）
 */
async function differsFromBothSides(folder: string, relativePath: string, run: GitCommandRunner = runGit): Promise<boolean> {
  const sides = await run(["rev-parse", `:2:${relativePath}`, `:3:${relativePath}`], folder, 15_000);
  const now = await run(["hash-object", `--path=${relativePath}`, "--", relativePath], folder, 15_000);
  if (sides.code !== 0 || now.code !== 0) return true;
  return !sides.stdout.split(/\r?\n/).includes(now.stdout.trim());
}

/** 版はあるのに、中身を文字で受け取れなかった側に出す文（写真など大きなファイル） */
const UNREADABLE_SIDE = "（中身を文字で表示できません。選ぶと、この側のファイルがそのまま残ります）";

function isReadableJson(bytes: Uint8Array): boolean {
  try {
    JSON.parse(decodeBytes(bytes).text);
    return true;
  } catch {
    return false;
  }
}

/** 在るのに読めなかったファイルの指紋の代わり。どの中身の指紋とも同じにならない */
const UNREADABLE = "unreadable";

/** いまの中身の指紋（道 → 指紋）。無いファイルは入らない。**読めないファイルは「無い」とみなさず、`UNREADABLE` を入れる** */
async function contentHashes(folder: string, files: readonly string[]): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  for (const relative of files) {
    try {
      hashes.set(relative, sha256Bytes(await vscode.workspace.fs.readFile(path.toUri(path.join(folder, relative)))));
    } catch (error) {
      // 無いのは、片方で消した話など
      if (!isNotFound(error)) hashes.set(relative, UNREADABLE);
    }
  }
  return hashes;
}

/** 並べて見せてから、ファイルが変わったか。変わっていなければ undefined */
async function changedSinceShown(
  file: ConflictedFile,
  prepared: PreparedConflict
): Promise<"rewritten" | "unsaved" | undefined> {
  if (hasUnsavedChanges(file.absolutePath)) return "unsaved";
  let now: string | undefined;
  try {
    now = sha256Bytes(await vscode.workspace.fs.readFile(path.toUri(file.absolutePath)));
  } catch {
    // 無い。並べた時点でも無かったなら変わっていない
  }
  return now === prepared.current?.hash ? undefined : "rewritten";
}

/**
 * いまのファイルを、原稿の控えへ写す（`.novelai-recovery`。5世代）。写せなくても止めない。
 *
 * 返すのは「その中身が控えに在るか」。いちばん新しい控えが同じ中身なら、写さずに true
 * （選ぶ画面を開いて閉じるたびに同じ控えが増え、前の控えを押し出していた。2026-12-24）
 */
export async function keepRecoveryCopy(filePath: string): Promise<boolean> {
  try {
    const bytes = await vscode.workspace.fs.readFile(path.toUri(filePath));
    if (await newestRecoveryHolding(filePath, bytes)) return true;
    const copy = await createManagedRecoveryPath(filePath);
    await atomicWriteFile(copy, bytes, { mode: "create" });
    await pruneManagedRecoveries(filePath, copy);
    return true;
  } catch (error) {
    logFailure("残す文を選ぶ前の控えを写せなかった", {
      ファイル: path.basename(filePath),
      詳細: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

interface ApplyContext {
  prepared: PreparedConflict;
  /** 「両方とも残す」で作る別ファイルの名前（一覧を出す前に1回だけ決めたもの） */
  sideName: string;
  /** 原稿に残した側の呼び名（済んだ知らせに出す） */
  keptName: string;
  /** 別のファイルへ残す側の呼び名 */
  otherName: string;
  /** 退避した書きかけを戻すときの食い違いか（git の側が、画面の言葉と逆になる） */
  fromStash: boolean;
  options: ReviewOptions;
}

/**
 * フォルダーに今あるファイルの名前。別ファイルの名前が重ならないようにする。
 *
 * 読めなくても止めない——空として扱い、作るときの「新規作成だけ」
 * （`atomicWriteFile` の create）が、既にあるファイルを潰さないことを守る。
 */
async function namesInFolder(directory: string): Promise<Set<string>> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(
      path.toUri(directory)
    );
    return new Set(entries.map(([name]) => name));
  } catch {
    return new Set();
  }
}

/** 選んだ版で確定する。**確定できたときだけ true** */
async function applyChoice(
  work: ConflictScope,
  file: ConflictedFile,
  action: "ours" | "theirs" | "both" | "asIs",
  context: ApplyContext
): Promise<boolean> {
  let result = await keepTouchedText(file, context);
  if (result.ok) {
    // 「両方を残す」は、捨てる側を先に別ファイルへ逃がしてから確定する。
    // 逆にすると、書き出しに失敗したときに版が失われる
    if (action === "both" && !(await writeSideFile(file, context))) return false;
    result = await settle(work, file, action === "both" ? "ours" : action, context);
  }
  const fileName = path.basename(file.relativePath);
  if (!result.ok) {
    logFailure("競合の解決に失敗", {
      作品: work.title,
      ファイル: file.relativePath,
      詳細: result.detail ?? "（詳細なし）",
    });
    // **ボタンを待たない**（0.103.5）。競合の解決は同期の旗の中で走るので、
    // 待つと作者が閉じるまで自動の送り直しが控え続ける
    whenNoticePicked(
      vscode.window.showErrorMessage(
        `${fileName} の残す文を決められませんでした。${result.shown ?? "2台の文は、まだどちらも残っています。"}`,
        "ログを表示",
        "閉じる"
      ),
      (answer) => {
        if (answer === "ログを表示") showLog();
      },
      { label: "競合の解決の失敗の案内", workFolder: work.folderPath }
    );
    return false;
  }

  // まとめて知らせる側が呼ぶときは、1件ずつは出さない
  // （合流では最後に「設定資料 m件・本文 k件」と1回で出す。設計書5.5.18）
  if (!context.options.quiet) {
    vscode.window.showInformationMessage(
      action === "asIs"
        ? `${fileName} を、いまの中身のまま確定しました。`
        : file.unmerged
          ? `${fileName} を${context.keptName}の文で確定しました。`
          : `${fileName} の印を消して、「${context.keptName}」を残しました。`
    );
  } else if (action !== "asIs" && isTouchedByAuthor(file, context)) {
    vscode.window.showInformationMessage(
      `${fileName} に手で入力した文は、バックアップ（同じフォルダーの .novelai-recovery）に残しました。`
    );
  }
  return true;
}

/** 控えを写せなかったので、何も変えずに止めた、と伝える文 */
const RECOVERY_FAILED =
  "手で入力した文のバックアップを保存できなかったため、何も変更せずに中止しました。ディスクの空き容量を確認してから、もう一度お試しください。";

/** 決めた結果。`shown` は画面に出すわけ */
interface SettleResult {
  ok: boolean;
  detail?: string;
  shown?: string;
}

/**
 * 確定の前の関所。**別ファイルを書くより先に通す**（止めたのに別ファイルだけができると、「何も変えずに」が嘘になる）。
 *
 * **作者の手が入った文は、何をするより先に控えへ写す**（2026-12-24）。片側の文を選べば置き換わり、
 * 「いまの原稿のまま」と決めても、あとで合わせるのをやめれば合わせる前へ戻る。どちらでも、その文は
 * どの記録にも残らない。どんな形の手直しかは見分けない——見分けに漏れた形で、文が消えていた。
 * 写せなければ進まない。いまのファイルを読めないときも、手が入ったかが分からないので進まない。
 */
async function keepTouchedText(file: ConflictedFile, context: ApplyContext): Promise<SettleResult> {
  if (context.prepared.unreadable) {
    return {
      ok: false,
      detail: "いまのファイルを読み込めない",
      shown:
        `${path.basename(file.relativePath)} を読み込めなかったため、何も変更せずに中止しました。` +
        "ほかのアプリで開いていれば閉じてから、もう一度お試しください。",
    };
  }
  if (isTouchedByAuthor(file, context)) {
    if (!(await keepRecoveryCopy(file.absolutePath))) return { ok: false, detail: "バックアップを保存できない", shown: RECOVERY_FAILED };
    context.options.kept?.push(file.relativePath);
  }
  return { ok: true };
}

/** 決めた中身を置き、git に「決まった」と伝える */
async function settle(
  work: ConflictScope,
  file: ConflictedFile,
  side: "ours" | "theirs" | "asIs",
  context: ApplyContext
): Promise<SettleResult> {
  const run = context.options.run;
  if (side === "asIs") return settleAsIs(work.folderPath, file.relativePath, run);

  const chosen = context.prepared[side];
  if (chosen.removed) {
    if (!(await keepUnrecordedText(file, context))) return { ok: false, detail: "バックアップを保存できない", shown: RECOVERY_FAILED };
    return settleAsRemoved(work.folderPath, file.relativePath, run);
  }
  if (!chosen.bytes || !context.prepared.current) {
    const gitSide = context.fromStash ? (side === "ours" ? "theirs" : "ours") : side;
    if (!(await keepUnrecordedText(file, context))) return { ok: false, detail: "バックアップを保存できない", shown: RECOVERY_FAILED };
    return checkoutSide(work.folderPath, file.relativePath, gitSide, run);
  }

  if (!file.unmerged) {
    // 印ごと記録された話を直すのは、ふつうの本文の書き換え。編集者が校閲中の話には書かない。
    // （git の合流の途中では見ない——git が書き戻すのと同じで、止めると同期そのものが進まない）
    const refusal = await bodyWriteRefusal(file.absolutePath);
    if (refusal) return { ok: false, detail: refusal, shown: refusal };
  }
  const written = await settleConflictedText(file.absolutePath, chosen.bytes, context.prepared.current.hash);
  if (!written.ok) return { ok: false, detail: `${written.reason} ${written.detail ?? ""}`.trim() };
  // 印ごと記録された話は、git では食い違っていない。記録は「保存・同期」に任せる
  return file.unmerged ? settleAsIs(work.folderPath, file.relativePath, run) : { ok: true };
}

/** 合流の途中で、合わせた直後から中身が変わったか（＝作者の手が入った文か） */
function isTouchedByAuthor(file: ConflictedFile, context: ApplyContext): boolean {
  const { quiet, asMerged } = context.options;
  const now = context.prepared.current?.hash;
  return quiet === true && now !== undefined && now !== asMerged?.get(file.relativePath);
}

/**
 * git に中身を置き換えさせる前に、いまのファイルを控えへ写す。手で git を使って止まった置き場では、
 * 手元の文をまだ記録していないことがある。同期の合流の途中（`quiet`）は、始める前に記録してあり、
 * そのあとの手直しは `isTouchedByAuthor` で見ているので写さない。写せなければ false
 */
async function keepUnrecordedText(file: ConflictedFile, context: ApplyContext): Promise<boolean> {
  if (context.options.quiet || !context.prepared.current) return true;
  return keepRecoveryCopy(file.absolutePath);
}

/**
 * 捨てる側の版を別ファイルへ残す。
 *
 * **新規作成しかしない。** 既存ファイルがあれば止める。
 * 前回の競合で作ったファイルを黙って潰すと、そこにしか無い原稿が消える。
 */
async function writeSideFile(
  file: ConflictedFile,
  context: ApplyContext
): Promise<boolean> {
  const directory = path.dirname(file.absolutePath);
  const name = context.sideName;
  const target = path.join(directory, name);

  const { theirs, current } = context.prepared;
  const bytes = theirs.bytes ?? (current ? encodeForNewFile(theirs.text, current.content) : undefined);
  if (!bytes) {
    await vscode.window.showErrorMessage(
      `${name} を元の文字コード${current ? `（${current.content.encoding}）` : ""}で書き出せませんでした。` +
        "表せない文字が含まれています。手動で解決してください。"
    );
    return false;
  }

  try {
    await atomicWriteFile(target, bytes, { mode: "create" });
  } catch (error) {
    await vscode.window.showErrorMessage(
      `${name} を作成できませんでした。すでに同じ名前のファイルがあるか、` +
        `保存できない状態です。\n${
          error instanceof Error ? error.message : String(error)
        }`
    );
    return false;
  }

  // 合流の側が、記録の直前に git へ足す（ここで足すと、やめたときに消えうる）
  const slash = file.relativePath.lastIndexOf("/");
  context.options.sideFiles?.push(
    `${slash >= 0 ? file.relativePath.slice(0, slash + 1) : ""}${name}`
  );
  vscode.window.showInformationMessage(`${context.otherName}を「${name}」へ残しました。`);
  return true;
}

async function openFile(filePath: string): Promise<void> {
  await openInDefaultEditor(filePath);
}

/** 順に見比べた結果 */
export interface WalkConflictsResult {
  /**
   * 作者が**1件ずつ見比べて選んだ**ファイル。
   *
   * **一括で寄せたものはここに入れない。** 混ぜると、済んだあとの知らせが
   * 13件まとめて押した分まで「お選びいただきました」と言ってしまう
   * （作者の実測、2026-09-11）。実態と違う言い方は、次に同じ画面へ来たときに
   * 「自分が何を選んだのか」を思い出せなくする
   */
  resolved: string[];
  /** `resolved` のうち、別の名前と1組で1回だけ訊いた、もう1つの名前。**件数を数えるときは除く** */
  secondNames?: string[];
  /** 「全部、新しいほうを採る」で確定したファイル */
  bulkResolved: string[];
  /**
   * 「両方とも残す」で作った別ファイル（置き場からの道、`/` 区切り）。
   *
   * **まだ git に足していない。** 合流する側が、検査を通ったあと・記録の
   * 直前に足す（作者の裁定、2026-10-11「一緒に送る」）。途中でやめたときは
   * 足さない——別ファイルは作業ツリーに残り、原稿の写しが消えることはない。
   * `walkConflicts` は必ず入れる（省けるのは、差し替えの見比べのため）
   */
  sideFiles?: string[];
  /** 選ぶ窓が出ている間に作者が手を入れ、その文を控えへ写したファイル（置き場からの道） */
  kept?: string[];
  /** 途中でやめたか。**やめたら呼び出し側が `merge --abort` で全部戻す** */
  aborted: boolean;
  /**
   * やめたのが作者ではないか（見比べの画面を用意できない・選んだ版を書き戻せない）。
   *
   * 作者がやめたときは「途中でやめました。続けるには…」と次の一手を示すが
   * （2026-10-13 夜）、こちらの都合で止まったのに「やめました」と言うと事実と違う
   */
  unavailable?: boolean;
}

/** 「選ばずに閉じました」の窓のボタン */
const PICK_AGAIN = "もう一度選ぶ";
const STOP_FOLDING = "そろえるのをやめる";

/**
 * 選ぶ一覧を選ばずに閉じたとき、すぐ戻さずに1回訊く
 * （作者の裁定、2026-10-11「閉じない＋訊き直す」）。
 *
 * それまでは、差分を読みに行った拍子に一覧が消えただけで「選ばずに閉じた」
 * となり、そこまで選んだ分もふくめて最初からになっていた。
 * ［もう一度選ぶ］なら true（同じ一覧をもう一度出す）。
 */
async function askAfterClosed(): Promise<boolean> {
  const answer = await vscode.window.showWarningMessage(
    "選ばずに閉じました。原稿はまだ何も変えていません。",
    { modal: true },
    PICK_AGAIN,
    STOP_FOLDING
  );
  return answer === PICK_AGAIN;
}

/** 入口のボタン。**押された文字で分けるので、定数を1か所に置く** */
const KEEP_ALL_NEWEST = "全部、新しいほうを採る";
const ONE_BY_ONE = "1件ずつ選ぶ";

/**
 * 未解決のファイルを、**1件ずつ順に**選ばせる（設計書5.5.18）。
 *
 * これまでは QuickPick で「見比べるファイルを選んでください」と一覧を出し、
 * 1件解決すると終わっていた。**残りが何件あるのかも、次に何をすればよいのかも
 * 出ていなかった**——作者の言葉では「競合がぜんぜん消えません」。
 *
 * 合流の途中から呼ぶので、**選び終わるまで抜けない**。抜けた（やめた）ときは
 * `aborted` を立てて返し、呼び出し側がマージごと元へ戻す。
 * 中途半端に確定したファイルだけが残る状態を作らないためである。
 *
 * ## 「全部、新しいほうを採る」を先に出す（2026-09-11）
 *
 * 13作品ぶんの分岐が来たとき、**道が「1件ずつ選ぶ」しか無いと抜けられない**
 * （作者の実測。「全部最新を優先する選択肢をまず提示し、操作をシンプルに
 * してください」）。ただし**一括で寄せるのは設定資料のJSONだけ**にする——
 * 捨てた側は今のファイルから消える（抽出し直しても、変わっていない話の分は
 * 戻らない）が、作者がそう押したからである。**原稿は一括で寄せない。**
 * 作者の原稿を壊さないことが最優先の決まりであり、戻す手立ても無い。
 */
export async function walkConflicts(
  scope: ConflictScope,
  files: readonly string[],
  options: WalkConflictsOptions = {}
): Promise<WalkConflictsResult> {
  const resolved: string[] = [];
  const secondNames: string[] = [];
  const bulkResolved: string[] = [];
  const sideFiles: string[] = [];
  const kept: string[] = [];
  // 無いファイル（片方で消した話など）は入らない。あとで在れば、作者が書いたもの
  const asMerged = await contentHashes(scope.folderPath, files);
  const finish = (aborted: boolean, unavailable = false): WalkConflictsResult => ({
    resolved,
    secondNames,
    bulkResolved,
    sideFiles,
    kept,
    aborted,
    ...(unavailable ? { unavailable: true } : {}),
  });
  if (files.length === 0) return finish(false);

  const provider = options.provider ?? registeredProvider;
  if (!provider) {
    // 見比べる場所が無い。**確定させずに手を引く**——選ばせずに片側へ
    // 寄せるくらいなら、そろえるのをやめたほうがよい
    await vscode.window.showWarningMessage(
      "見比べの画面を用意できませんでした。同期を中止します。"
    );
    return finish(true, true);
  }

  // 同じ話を2台で別々の名前に変えたものは、2つの名前を1組で訊く（1つずつ訊くと、両方とも消せてしまう）
  const { askFolderName, findRenamedApart, groupByFolder, reviewRenamedApart, settleByFolder } = await import("./renamedApart.js");
  const pairs = await findRenamedApart(scope.folderPath, files, options.run);
  const pairOf = (file: string) => pairs.find((pair) => pair.here === file || pair.there === file);

  const settingsFiles = files.filter((file) => isSettingsJsonPath(file));
  // 入口の窓の件数も、訊く回数に合わせる（1組は1件）
  const start = await chooseStart(
    files.filter((file) => pairOf(file)?.there !== file),
    settingsFiles,
    options.start
  );
  if (start !== KEEP_ALL_NEWEST && start !== ONE_BY_ONE) {
    return finish(true);
  }
  const machineName =
    options.machineName === undefined
      ? await readMachineName()
      : options.machineName;

  /** 入口の窓が出ている間に作者が手を入れた設定資料なら、控えへ写す。写せなければ false（1件ずつ訊く側へ） */
  const keepTouchedSettings = async (relative: string): Promise<boolean> => {
    const now = (await contentHashes(scope.folderPath, [relative])).get(relative);
    if (now === undefined || (now !== UNREADABLE && now === asMerged.get(relative))) return true;
    if (!(await keepRecoveryCopy(path.join(scope.folderPath, relative)))) return false;
    kept.push(relative);
    vscode.window.showInformationMessage(
      `${path.basename(relative)} に手で入力した文は、バックアップ（同じフォルダーの .novelai-recovery）に残しました。`
    );
    return true;
  };

  let toReview: readonly string[] = files;
  if (start === KEEP_ALL_NEWEST) {
    // 決められなかったものは捨てずに見比べへ回す。**まとめて片づける道が、
    // 決められないものを黙って捨てる道になってはならない**
    const undecided: string[] = [];
    /** 更新時刻が無いなどで、新しいほうを言えなかった件数 */
    let noNewest = 0;
    for (const file of settingsFiles) {
      if (pairOf(file)) {
        undecided.push(file);
        continue;
      }
      // 一括で寄せた分は `bulkResolved` へ。**作者は選んでいない**ので、
      // 1件ずつ選んだ `resolved` とは分けたまま呼び出し側へ渡す
      if (!(await keepTouchedSettings(file))) {
        undecided.push(file);
        continue;
      }
      const outcome = await keepNewestSide(scope, file, options.run);
      if (outcome === "kept") bulkResolved.push(file);
      else undecided.push(file);
      if (outcome === "no_newest") noNewest++;
    }
    if (noNewest > 0) {
      // 押したのに片づかなかったわけを言う。いつもこのパソコンの側を残して「新しいほうに揃えました」と
      // 言うと、もう1台であとから直した分が知らせなく消える（2026-12-24）
      vscode.window.showInformationMessage(
        `設定資料 ${noNewest}件は、更新時刻がなく、新しいほうを判別できないため、1件ずつ選んでください。`
      );
    }
    toReview = [
      ...undecided,
      ...files.filter((file) => !isSettingsJsonPath(file)),
    ];
    if (toReview.length === 0) return finish(false);
  }

  // 1組は、先に来たほうの番で1回だけ訊く
  toReview = toReview.filter((file, index) => {
    const pair = pairOf(file);
    return !pair || toReview.indexOf(file === pair.here ? pair.there : pair.here) > index;
  });
  // フォルダーごと別々の名前に変えたなら、名前は1回だけ訊く。文も違う話だけが、下の1件ずつへ残る
  const nameFrom = new Map<string, "here" | "there">();
  for (const group of groupByFolder(pairs)) {
    const side = await askFolderName(group, askAfterClosed);
    if (!side) return finish(true);
    if (side === "each") continue;
    const settled = new Set<string>();
    for (const pair of group.pairs) {
      nameFrom.set(pair.here, side);
      const outcome = await settleByFolder(scope.folderPath, pair, side, {
        run: options.run,
        asMerged,
        kept,
        keepCopy: keepRecoveryCopy,
      });
      if (outcome === "failed") return finish(true, true);
      if (outcome === "ask") continue;
      // 作者が選んだのは1回なので、知らせの件数も1件にする
      secondNames.push(...(settled.size > 0 ? [pair.here] : []), pair.there);
      resolved.push(pair.here, pair.there);
      settled.add(pair.here).add(pair.there);
    }
    toReview = toReview.filter((file) => !settled.has(file));
  }
  for (const [index, relative] of toReview.entries()) {
    const pair = pairOf(relative);
    if (pair) {
      const outcome = await reviewRenamedApart(scope.folderPath, pair, {
        run: options.run,
        provider,
        asMerged,
        kept,
        keepCopy: keepRecoveryCopy,
        onClosed: askAfterClosed,
        nameFrom: nameFrom.get(pair.here),
      });
      if (outcome !== "resolved") return finish(true, outcome !== "cancelled");
      resolved.push(pair.here, pair.there);
      secondNames.push(pair.there);
      if (!(await askNext(relative, toReview.length - index - 1))) return finish(true);
      continue;
    }
    const file = await buildConflictedFile(scope, relative);
    const outcome = await reviewConflict(scope, file, {
      run: options.run,
      provider,
      // JSONを別ファイルへ逃がすと、`設定/` に読めない名前のJSONが増える
      omit: relative.toLowerCase().endsWith(".json")
        ? ["both", "manual"]
        : ["manual"],
      quiet: true,
      machineName,
      sideFiles,
      asMerged,
      kept,
      onClosed: askAfterClosed,
    });
    // 選ばずに閉じた（cancelled）のは作者。書き戻せなかった・読めなかったのは
    // こちらの都合なので、作者がやめたことにしない
    if (outcome !== "resolved") return finish(true, outcome !== "cancelled");
    resolved.push(relative);

    if (!(await askNext(relative, toReview.length - index - 1))) return finish(true);
  }

  return finish(false);
}

/** 1件決まったあと、残りへ進むか。残りが無ければ訊かずに true */
async function askNext(relative: string, remaining: number): Promise<boolean> {
  if (remaining === 0) return true;
  const next = await vscode.window.showInformationMessage(
    `${path.basename(relative)} を確定しました。`,
    {
      modal: true,
      detail:
        `残り ${remaining} 件です。\n\n` +
        "途中で中止すると、ここまで選んだ分も含めて元に戻します" +
        "（原稿が半分だけ入れ替わった状態を作らないためです）。",
    },
    "次へ"
  );
  return next === "次へ";
}

/**
 * 入口でどちらの道を行くか。押されたボタンの文字（取りやめなら undefined）を返す。
 *
 * **確認の窓で選んであれば、窓を出さない**（作者の裁定、2026-10-01 案2）。
 * ただし確認の窓が「選ぶ設定資料は無い」と見込んでいた（`manuscriptsOnly`）のに
 * 設定資料が来たら、**訊いていないことを決めずに**これまでどおり窓で訊く。
 */
async function chooseStart(
  files: readonly string[],
  settingsFiles: readonly string[],
  chosen: ConflictWalkStart | undefined
): Promise<string | undefined> {
  if (chosen === "newest") return KEEP_ALL_NEWEST;
  if (chosen === "oneByOne") return ONE_BY_ONE;
  if (chosen === "manuscriptsOnly" && settingsFiles.length === 0) return ONE_BY_ONE;

  // 一括で片づけられるものが無ければ、そのボタンは出さない。
  // **押しても何も減らないボタンは、迷わせるだけである**
  const buttons =
    settingsFiles.length > 0 ? [KEEP_ALL_NEWEST, ONE_BY_ONE] : [ONE_BY_ONE];
  return await vscode.window.showInformationMessage(
    describeWalkStart(files),
    { modal: true, detail: describeWalkStartDetail(files) },
    ...buttons
  );
}

/**
 * 設定資料の1件を、**更新時刻の新しいほう**で確定させる。
 *
 * **確定できたときだけ `kept`。** 片方の版が無い（追加と削除がぶつかった）ものや、書き戻せなかった
 * ものは `failed`、更新時刻では新しいほうを言えないもの（更新時刻の無い一覧など）は `no_newest` を返し、
 * 呼び出し側が1件ずつの見比べへ回す。
 */
async function keepNewestSide(
  scope: ConflictScope,
  relativePath: string,
  run: GitCommandRunner | undefined
): Promise<"kept" | "no_newest" | "failed"> {
  const ours = await showStage(scope.folderPath, relativePath, 2, run);
  const theirs = await showStage(scope.folderPath, relativePath, 3, run);
  if (ours === undefined || theirs === undefined) return "failed";

  // `マガジン/` の JSON は、note の並びとして読めるときだけ設定資料とみなす。作者が別の用で置いた物は選んでもらう
  if (isNoteMagazinePath(relativePath) && !(isNoteMagazineText(ours) && isNoteMagazineText(theirs))) return "no_newest";

  const decision = decideByUpdatedAt(ours, theirs);
  if (!decision) return "no_newest";
  if (!(await keepSideOfConflict(scope.folderPath, relativePath, decision.side, run))) {
    logFailure("設定資料をまとめて確定できなかった", {
      ファイル: relativePath,
      理由: decision.reason,
    });
    return "failed";
  }

  // **黙って片方へ寄せたことにしない。** どちらを採ったかを1行ずつ残す
  logStep(
    `設定資料をまとめて確定：${relativePath} → ` +
      `${decision.side === "ours" ? "取り込み先の版" : "合わせる側の版"}（${decision.reason}）`
  );
  return "kept";
}

/** 見比べを始める前に出す一言。**画面から切り離して試験できるようにする** */
export function describeWalkStart(files: readonly string[]): string {
  const settings = files.filter((file) => isSettingsJsonPath(file)).length;
  return (
    `同じ箇所を両方で変更したものが ${files.length}件あります` +
    `（設定資料 ${settings}件・原稿 ${files.length - settings}件）。`
  );
}

/**
 * 中身の内訳。**ファイル名を並べない。**
 *
 * 13作品ぶんの分岐では、名前を8件並べても「どの作品がどれだけ残っているか」
 * が分からない（作者の実測、2026-09-11）。作者が見たいのは
 * **どの作品で何件か**なので、置き場の先頭のフォルダー名で束ねて数える。
 */
export function describeWalkStartDetail(
  files: readonly string[],
  when: Date = new Date()
): string {
  const groups = groupByWork(files);
  const lines = groups.map(
    (group) =>
      `${group.name}：設定資料 ${group.settings}件／原稿 ${group.manuscripts}件`
  );
  const settings = groups.reduce((sum, group) => sum + group.settings, 0);

  const guidance =
    settings > 0
      ? `設定資料は「${KEEP_ALL_NEWEST}」で一度に決められます（資料を丸ごと新しいほうにするため、古い側のメモも失われます）。` +
        "原稿と、更新時刻のない設定資料は、1件ずつ確認していただきます。"
      : "どちらを残すかは、自動では判断できません。" +
        "1件ずつ両方を並べて表示します。残すほうを選択してください。";

  // 「両方とも残す」で何が起きるかを、選ぶ前に（作者、2026-10-13 夜）。
  // 原稿が無ければ「両方とも残す」は出ないので、添えない
  const example = keepBothExample(files, when);

  return [
    lines.join("\n"),
    "",
    guidance,
    ...(example ? [describeKeepBoth(example)] : []),
    "途中で中止すれば、原稿は元のままです。",
    "同期したあとでも、バックアップから同期する前の状態へすべて戻せます。",
  ].join("\n");
}

/** 作品ごとの件数 */
interface WorkConflictCount {
  name: string;
  settings: number;
  manuscripts: number;
}

/**
 * 先頭のフォルダー名で束ねる。
 *
 * 書庫では置き場の直下に作品フォルダーが並ぶ（設計書5.7.9）ので、
 * 先頭の区切りまでが作品の名前になる。区切りが無いものは置き場の直下に
 * あるファイルなので、まとめて1つの束にする。
 */
function groupByWork(files: readonly string[]): WorkConflictCount[] {
  const groups = new Map<string, WorkConflictCount>();
  for (const file of files) {
    // gitは `/` 区切りで返すが、呼び出し側が組んだ道が混ざることもある
    const normalized = file.split(path.sep).join("/");
    const cut = normalized.indexOf("/");
    const name = cut > 0 ? normalized.slice(0, cut) : "（リポジトリの直下）";
    const group = groups.get(name) ?? { name, settings: 0, manuscripts: 0 };
    if (isSettingsJsonPath(file)) group.settings++;
    else group.manuscripts++;
    groups.set(name, group);
  }
  return [...groups.values()];
}

/** 未解決の1件を、見比べられる形に組む */
async function buildConflictedFile(
  scope: ConflictScope,
  relativePath: string
): Promise<ConflictedFile> {
  const absolutePath = path.join(scope.folderPath, relativePath);
  let text = "";
  try {
    text = (await readTextFile(absolutePath)).text;
  } catch {
    // 読めなくても止めない（片方で消した話など）。索引から版を取れば見比べはできる
  }
  return { relativePath, absolutePath, parsed: parseConflicts(text), unmerged: true };
}
