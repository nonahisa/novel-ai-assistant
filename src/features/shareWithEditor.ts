import * as path from "../core/paths";
import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import {
  fastForwardKeepingEdits,
  fetchRemote,
  readSyncStatus,
  LEDGER_MAX_OUTPUT,
  runGit,
  pullFastForward,
  parseStatusPorcelainPaths,
  type GitCommandRunner,
} from "../core/git";
import { dropFromIndex, putBack, readTwinPlan, TWINS_NOT_SETTLED } from "../core/caseTwins";
import { findDifferentFrom, findUnrecordedOverwrites, IGNORED_CHECK_FAILED, readIgnoredCollisions } from "../core/ignoredCollisions";
import { describeIgnoredCollision, describeUnrecordedCollision } from "../core/syncEntryNames";
import { atomicWriteFile } from "../core/atomicWrite";
import { sha256Bytes } from "../core/hash";
import { RECOVERY_DIRECTORY_NAME } from "../core/recoveryDirectoryName";
import { timestampedFileNameCandidates } from "../core/timestampedFileName";
import { cloneRepository, cloneWithGh } from "../core/gitClone";
import { runSerialized } from "../core/ledgerQueue";
import { readLedgerText } from "../core/ledgerRead";
import { isFileAbsent } from "../core/fileRead";
import { FileLockStore } from "../core/fileLockStore";
import { ProposalStore } from "../core/proposalStore";
import { ProposerLoginStore } from "../core/proposerLogins";
import { EditHistory } from "../core/editHistory";
import { HISTORY_DIRECTORY, HISTORY_FILE } from "../core/editHistoryFormat";
import { normalizeFile } from "../models/fileLock";
import {
  editorLockedFiles,
  EDITOR_SHARE_MANIFEST_PATH,
  hasLockedUnder as lockedUnder,
  isLockedFile,
  isRecoveryDirectoryName,
  manifestKey,
  nextShareManifest,
  parseShareManifest,
  shareManifestText,
  splitPreviousManifest,
} from "../core/editorShareRules";
import {
  addRemote,
  commitAll,
  createGithubRepositoryWithFreeName,
  currentBranch,
  ensureGithubAuthToken,
  ghAvailable,
  ghCreateRepositoryWithFreeName,
  hasCommits,
  hasGithubSession,
  initRepository,
  pushSetUpstream,
  rememberGithubCredential,
  repositoryDescription,
  runCommand,
} from "../core/gitSetup";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import {
  autoEditingDestination,
  describeLockRange,
  editingFolderName,
  editingPlaceProblem,
  editingQueueKey,
  LEDGER_FILES,
  mergeProposalJsonl,
  normalizeRelativeKey,
  planShareSource,
  replacedDirectories,
  SHARED_FILES,
} from "../core/editingRepo";
import {
  cloneUrlOf,
  editingRepositoryBaseName,
  fetchRepositoryPrivacy,
  inviteCollaborator,
  invitationsUrl,
} from "../core/githubCollaboration";
import { githubComRepoRef, parseGithubRepoRef, type GithubRepoRef } from "../core/githubRepoRef";
import { isNestedLocation } from "../core/locationCompare";
import { resolveManuscriptDir } from "../core/manuscriptFolder";
import {
  acceptManuscriptEntry,
  isKnownNonManuscript,
  MANUSCRIPT_TREE_DEPTH,
} from "../core/manuscriptFolderRule";
import { defaultParentForNewFolder, pickNewFolderParent } from "./pickFolder";
import { logFailure, logStep, useLogFile } from "../core/logger";
import { describeTooLargeToRecord, findLargeFilesToRecord } from "../core/gitLargeFiles";
import { indexLockedText } from "../core/gitFailureReason";
import { isWorkFolderPresent } from "../core/workFolderPresence";
import { findMissingWorksAt, noticeMissingWorks } from "./missingWorksNotice";
import { checkDeletionBeforeSend, commitAllAsking, forgetSentDeletions } from "./massDeletionAsk";
import { parkStrandedDraft } from "./strandedDraftNotice";
import { withProgress } from "../views/progress";
import { whenNoticePicked } from "../views/notify";
import { askText, cancelItem, isCancelItem } from "../views/dialogs";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { isEditorMode } from "../core/actorContext";
// 型だけ。`reviewProposals.ts` は静的に読まない（あちらがこのファイルを動的に読む）
import type { EditorReceiveOutcome } from "./reviewProposals";

/**
 * 編集部へ作品を渡し、提案を受け取る（設計書5.7.5）。
 *
 * **書庫へ編集部を招くことはできない。** GitHubの権限はリポジトリ単位で
 * しかかけられないので、招いた時点で全作品が読めてしまう。渡す作品だけを
 * 入れたリポジトリを別に切り出す。
 *
 * 送り出すのは本文と設定資料だけ。**編集部はそこへ書かない**ので、
 * 送り出すたびにまるごと置き換えてよい。提案だけは両方向で混ぜる
 * （承認・却下は作者が書くため）。
 *
 * ## 1回で済ませる（作者の裁定、2026-10-28）
 *
 * 置き場もリポジトリ名も訊かない。初回だけ編集部の GitHub 名を訊き、
 * リポジトリを作って送り、招待まで通す。
 */

/** 編集用フォルダーの場所を覚えておく先。**同期しない**（端末ごとの事情） */
const POINTER_FILE = "editing.json";

export interface EditingPointer {
  /** 編集用フォルダーの絶対パス */
  folderPath: string;
  /** 最後に送り出した日時（ISO8601） */
  sharedAt?: string;
  /**
   * 招待を通した編集部の GitHub 名。**招待が通ったときだけ覚える。**
   *
   * pointer は端末ごとで同期しない。別の機械では訊き直す（意図した制約）。
   */
  editorLogin?: string;
}

function pointerPath(work: WorkEntry): string {
  return path.join(workPaths(work).aiwriter, "cache", POINTER_FILE);
}

export async function readPointer(
  work: WorkEntry
): Promise<EditingPointer | undefined> {
  try {
    const bytes = await vscode.workspace.fs.readFile(
      path.toUri(pointerPath(work))
    );
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const folderPath = (parsed as Record<string, unknown>).folderPath;
    if (typeof folderPath !== "string" || folderPath.length === 0) {
      return undefined;
    }
    return parsed as EditingPointer;
  } catch {
    // 覚えていないだけ。次で決め直せばよい
    return undefined;
  }
}

export async function writePointer(
  work: WorkEntry,
  pointer: EditingPointer
): Promise<void> {
  const target = pointerPath(work);
  await vscode.workspace.fs.createDirectory(
    path.toUri(path.dirname(target))
  );
  // **場所を覚えるだけのファイルである。** 失っても決め直せるので、
  // 原子的な書き込みの仕組みまでは要らない
  await vscode.workspace.fs.writeFile(
    path.toUri(target),
    new TextEncoder().encode(`${JSON.stringify(pointer, null, 2)}\n`)
  );
}

// 送り先と相手の記録（`.aiwriter/editing.json`）の読み書きは、ブラウザ版の束からも読むため
// `editingSite.ts` へ分けた（実装ルール7）。今までの呼び口を壊さないよう、ここからも出す
export {
  forgetEditorLogin,
  forgetRemoteUrl,
  readSite,
  writeSite,
  type EditingSite,
} from "./editingSite";
import { readSite, readSiteIfReadable, writeSite, type EditingSite } from "./editingSite";
import { keysForHost } from "../core/keyLabels";

/**
 * この端末の、編集用フォルダーの場所の覚え（cache）を消す（設計書5.7.5.4）。
 *
 * 編集用リポジトリを消したあと、覚えが残っていると次の「編集者へ受け渡し」が古いフォルダーを
 * 使い回し（`planShareSource` の `reuse`）、消えた送り先へ送ろうとして止まる。覚えを消せば
 * 新しく作る道（`create`。置き場は `-2` などの新しいフォルダー）へ進む。**フォルダーそのものは
 * 消さない**（作者のファイルが入っている）。覚えは決め直せる控えなので、消してよい
 */
export async function forgetPointer(work: WorkEntry): Promise<void> {
  try {
    await vscode.workspace.fs.delete(path.toUri(pointerPath(work)));
  } catch {
    // 初めから無い。消すものが無いだけ
  }
}

/** 2つの GitHub の指し方が同じリポジトリか（大小・`.git`・形の違いを吸収する） */
export function sameRepository(left: string, right: string): boolean {
  const a = parseGithubRepoRef(left);
  const b = parseGithubRepoRef(right);
  if (!a || !b) return false;
  return (
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.repo.toLowerCase() === b.repo.toLowerCase()
  );
}

/**
 * 在るか。**「無い」のほかの失敗は投げる**（2026-12-24）。無いとみなすと、写しから話を消したまま送る・
 * 渡してある作品を「まだ渡していない」と言う・送り先のリポジトリをもう1つ作る、へ流れる
 */
async function exists(target: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(path.toUri(target));
    return true;
  } catch (error) {
    if (isFileAbsent(error)) return false;
    throw unreadable(target, error);
  }
}

/** 在れば中身、無ければ空。**在るのに読めなければ投げる**（校閲中の印・相手の提案の行を「無い」と読まない） */
async function readTextIfAny(target: string): Promise<string> {
  return readLedgerText(target);
}

/** 読めなかったので止めた。文は作者に見せられる形 */
function unreadable(target: string, cause: unknown): Error {
  return new Error(
    `「${path.basename(target)}」を読み込めなかったため、中止しました。編集者用のコピーは前のままです。` +
      `外付けドライブやクラウドの接続と、フォルダーを開けるかを確認してから、もう一度お試しください` +
      `（${messageOf(cause)}）。`
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 提案ファイルの、作品フォルダーからの相対パス */
const PROPOSAL_RELATIVE = path.join(".aiwriter", "proposals", "proposals.jsonl");

/** GitHub のユーザー名として受ける形（先頭の `@` は落とす） */
function cleanLogin(raw: string): string {
  return raw.trim().replace(/^@/, "");
}

/** 前に招いた編集者の候補（名前と、その人に渡した作品の名前） */
export interface EditorCandidate {
  login: string;
  workTitles: string[];
}

/**
 * 前に招いた編集者を、登録済みの作品の記録（`.aiwriter/editing.json`）から集める（設計書5.5.11.2）。
 *
 * いまの編集者（`editorLogin`）と、解除する前の編集者（`formerEditorLogin`）の両方を拾う。
 * 名前は大文字小文字を区別せずにまとめる（GitHub の名前は区別しない）。
 * **この作品の前の編集者を先頭に**置く（同じ人へ渡し直すのがいちばん多い）
 */
export async function collectEditorCandidates(
  work: WorkEntry,
  works: readonly WorkEntry[],
  read: (one: WorkEntry) => Promise<EditingSite> = readSite
): Promise<EditorCandidate[]> {
  const byKey = new Map<string, EditorCandidate>();
  const ordered = [work, ...works.filter((one) => one.id !== work.id)];
  for (const one of ordered) {
    const site = await read(one).catch((): EditingSite => ({}));
    for (const raw of [site.formerEditorLogin, site.editorLogin]) {
      const login = raw ? cleanLogin(raw) : "";
      if (!/^[A-Za-z0-9-]+$/.test(login)) continue;
      const key = login.toLowerCase();
      const found = byKey.get(key) ?? { login, workTitles: [] };
      if (!found.workTitles.includes(one.title)) found.workTitles.push(one.title);
      byKey.set(key, found);
    }
  }
  return [...byKey.values()];
}

/**
 * 編集者の GitHub ユーザー名を訊く。取りやめたら `undefined`、あとで招くなら `""`。
 *
 * **前に招いた編集者がいれば、候補から選べる**（作者の答え 2026-11-29「前に招いた編集者を候補に出す」）。
 * 選んでも招く前の確かめの窓（渡す確認の中の「〇〇さんを共同編集者として招待します」）は残る。
 * 候補が無ければ、これまでの入力欄（解除のあとは前の編集者の名前を初めの値に入れる。2026-11-07）。
 */
export async function askEditorLogin(
  site: EditingSite,
  candidates: readonly EditorCandidate[] = []
): Promise<string | undefined> {
  if (candidates.length > 0) {
    type Row = vscode.QuickPickItem & { login?: string; choice?: "type" | "later" };
    const rows: Row[] = [
      ...candidates.map((candidate): Row => ({
        label: `$(person) ${candidate.login}`,
        description: candidate.workTitles.join("・"),
        login: candidate.login,
      })),
      { label: "", kind: vscode.QuickPickItemKind.Separator },
      { label: "$(edit) ほかの人の名前を入力する", choice: "type" },
      { label: "$(clock) あとで招く", choice: "later" },
    ];
    const picked = await showQuickPickKeepingFocus([...rows, cancelItem()], {
      title: "招待する編集者",
      placeHolder: "編集者の GitHub ユーザー名を選んでください",
      ignoreFocusOut: true,
    });
    if (!picked || isCancelItem(picked)) return undefined;
    if ("login" in picked && picked.login) return picked.login;
    if ("choice" in picked && picked.choice === "later") return "";
    if (!("choice" in picked) || picked.choice !== "type") return undefined;
    return typeEditorLogin(undefined);
  }
  return typeEditorLogin(site.formerEditorLogin);
}

async function typeEditorLogin(initial: string | undefined): Promise<string | undefined> {
  const asked = await askText({
    title: "編集者の GitHub ユーザー名",
    prompt:
      "編集者の方の GitHub ユーザー名（招待を送ります。あとで招待する場合は空のまま Enter）",
    placeHolder: "例: octocat",
    ...(initial ? { value: initial } : {}),
    ignoreFocusOut: true,
    validateInput: (value) => {
      const login = cleanLogin(value);
      if (login.length === 0) return null;
      return /^[A-Za-z0-9-]+$/.test(login)
        ? null
        : "半角の英数字と - だけが使えます";
    },
  });
  return asked === undefined ? undefined : cleanLogin(asked);
}

/** 送り先 `origin` があるか（リポジトリを作り終えているか） */
export async function hasOrigin(
  folder: string,
  run: GitCommandRunner
): Promise<boolean> {
  if (!(await exists(path.join(folder, ".git")))) return false;
  const result = await run(["remote", "get-url", "origin"], folder, 15_000);
  return result.code === 0 && result.stdout.trim().length > 0;
}

/**
 * 作品を編集部へ渡せる形にして、GitHubへ送り、編集部を招く。
 *
 * **本文と設定はまるごと置き換える。** 編集部がそこへ書かないので、
 * 消して作り直しても失うものが無い。差分を考えないぶん取り違えも起きない。
 *
 * @param works 登録済みの作品（既定の置き場を決めるのに使う。作品の中は避ける）
 */
export async function shareWithEditor(
  work: WorkEntry,
  works: readonly WorkEntry[] = [work],
  deps: { run?: GitCommandRunner } = {}
): Promise<void> {
  if (isEditorMode()) {
    void vscode.window.showWarningMessage(
      "編集者モードでは、作品を編集者へ渡せません（作者の操作です）。"
    );
    return;
  }

  const run = deps.run ?? runGit;

  /*
    **作品（または同じ置き場の登録済みの作品）のフォルダーが見つからなければ、写す前に止める**
    （2026-11-14。設計書5.5.14）。写しは編集用フォルダーの本文と設定を**まるごと置き換える**ので、
    写すものが無いまま進むと、編集用リポジトリでは原稿を全部消した記録になり、編集者の側へ
    原稿が消えた形で届く。置き場を決める・名前を訊く・確認する前に止める（編集用フォルダーには
    何も書かない）
  */
  const gone = await findMissingWorksAt(work.folderPath, works, run);
  if (gone.length > 0) {
    const present = works.find((one) => !gone.some((missing) => missing.id === one.id));
    noticeMissingWorks(present?.folderPath, gone, "share");
    return;
  }

  rememberRegisteredWorks(works);

  const pointer = await readPointer(work);
  /*
    **送り先の記録を読めなければ、始めない**（2026-12-24）。「無い」と読むと、もう渡してある作品に
    2つ目のリポジトリを作り、相手の名前も訊き直す
  */
  const site = await readSiteIfReadable(work);
  if (!site) {
    useLogFile(work.folderPath);
    logFailure("編集者へ渡す：送り先の記録を読めない", { 作品: work.title });
    void vscode.window.showErrorMessage(
      "編集者へ渡していません。送り先の記録（.aiwriter/editing.json）を読み込めず、前に渡したリポジトリが分からないためです。" +
        "少し待ってから、もう一度お試しください。続くときは、そのファイルの中身が破損していないかを確認してください。"
    );
    return;
  }
  let destination = pointer?.folderPath;
  // **別の機械で渡した作品**：送り先の URL は同期される `.aiwriter/editing.json` にある。
  // この機械に編集用フォルダーが無ければ、新しく作らずにそのリポジトリを取り寄せて使う
  let cloneFrom: string | undefined;
  const source = planShareSource({
    pointerFolderExists: !!destination && (await exists(destination)),
    rememberedRemoteUrl: site.remoteUrl,
  });
  if (source !== "reuse") {
    destination = await decideDestination(work, works);
    if (!destination) return;
    if (source === "clone") {
      /*
        **github.com と確かめてから使う**（セキュリティ点検 2026-11-21）。この URL は同期される
        作品フォルダーから読むので、書き換えられていれば GitHub の鍵を別のホストへ送ってしまう。
        確かめた持ち主と名前から github.com の URL に組み直し、記録の文字列そのものは使わない
      */
      const ref = site.remoteUrl ? githubComRepoRef(site.remoteUrl) : undefined;
      if (!ref) {
        useLogFile(work.folderPath);
        logFailure("編集者へ渡す：送り先が github.com のリポジトリではない", {
          作品: work.title,
          // 鍵入りの URL でも、ログの書き込みの口（`redactSecrets`）が伏せる
          送り先: site.remoteUrl ?? "（無し）",
        });
        void vscode.window.showErrorMessage(
          "編集部へ渡すのを中止しました。作品フォルダーの .aiwriter/editing.json に書かれた送り先が、github.com のリポジトリではありません。",
          {
            modal: true,
            detail:
              "GitHub の認証情報を別の場所へ送信しないため、ダウンロードしませんでした。心当たりがなければ、そのファイルの remoteUrl を削除してから、もう一度渡してください（新しいリポジトリを作ります）。",
          }
        );
        return;
      }
      cloneFrom = cloneUrlOf(ref);
    }
  }
  if (!destination) return;
  const target: string = destination;

  const repositoryExists = cloneFrom !== undefined || (await hasOrigin(target, run));

  // **招待は初回だけ。** 招待が通った名前は `.aiwriter/editing.json` に覚えている
  // （条件は「今回作ったか」ではなく「名前が覚えられているか」。作成のあとで送信が
  // 止まっても、次の回で招待が抜けない）
  let editorLogin = site.editorLogin ?? pointer?.editorLogin;
  if (!editorLogin) {
    const asked = await askEditorLogin(site, await collectEditorCandidates(work, works));
    // 取りやめたら、何も始めない
    if (asked === undefined) return;
    editorLogin = asked || undefined;
  }

  const needsSignIn = !repositoryExists && !(await hasGithubSession());
  const confirmed = await vscode.window.showWarningMessage(
    repositoryExists
      ? `「${work.title}」の本文と設定資料を、編集者へ再送信しますか。`
      : `「${work.title}」を編集者へ渡します。` +
          "GitHubに非公開のリポジトリを作って送信します。",
    {
      modal: true,
      detail: [
        "本文と設定資料を、編集用のフォルダーへすべてコピーして送信します。",
        "",
        "【送信するもの】本文・設定資料・提案のやり取り",
        "【送信しないもの】キャッシュ・ログ・回復用のファイル・これまでの履歴",
        "",
        "編集者はこのリポジトリだけを閲覧できます。ほかの作品は渡りません。",
        "編集者が書けるのは提案だけで、本文は変更されません。",
        ...(repositoryExists
          ? []
          : [
              "",
              "原稿が外部のサービス（GitHub）へ送信されます。" +
                "リポジトリは非公開で作り、非公開になったことを確認してから送信します。" +
                "名前は自動で付けます（同じ名前があれば末尾に -2 などを付けます）。",
            ]),
        ...(!(site.editorLogin ?? pointer?.editorLogin) && editorLogin
          ? ["", `${editorLogin} さんを共同編集者として招待します。`]
          : []),
        ...(needsSignIn
          ? [
              "",
              "次に VS Code の許可と、ブラウザで GitHub の承認を求められます。" +
                "どちらも［許可］／［Authorize］を押してください。",
            ]
          : []),
        "",
        `保存先: ${target}`,
      ].join("\n"),
    },
    repositoryExists ? "送り直す" : "渡す"
  );
  if (!confirmed) return;

  // **同じ編集用フォルダーの作業は1本ずつ**（自動の送り返し・取り込みと重ならない）
  const result = await runSerialized(editingQueueKey(target), async () =>
    withProgress("編集者へ渡す準備をしています…", async (): Promise<PushOutcome> => {
      if (cloneFrom) {
        const cloned = await cloneEditingRepository(cloneFrom, target);
        if (!cloned.ok) return { ok: false, detail: cloned.detail };
      }
      return sendToEditor(work, target, { run, pointer, site, works, askDeletion: true });
    })
  );

  if (!result.ok) {
    // **記録の直前に書き先を向ける**（0.43.3 と同じ）
    useLogFile(work.folderPath);
    logFailure("編集者へ受け渡し", { 作品: work.title, 詳細: result.detail });
    whenNoticePicked(
      vscode.window.showErrorMessage(
        `編集者へ渡せませんでした: ${result.detail}`,
        "ログを表示",
        "閉じる"
      ),
      async (action) => {
        if (action === "ログを表示") {
          await vscode.commands.executeCommand("novelai.showLog");
        }
      },
      { label: "編集者へ受け渡し", workFolder: work.folderPath }
    );
    return;
  }

  // 招待。**失敗しても、渡したこと自体は成功のまま**
  let invite: InviteNotice = { kind: "none" };
  const ref = result.ref;
  const knownLogin = site.editorLogin ?? pointer?.editorLogin;
  if (!knownLogin && result.outcome === "pushed") {
    invite = ref
      ? await inviteEditor(editorLogin, ref, result.viaAccount === true)
      : { kind: "skipped" };
  }

  await writePointer(work, {
    folderPath: target,
    sharedAt: new Date().toISOString(),
  });
  // 送り先と、招待が通った名前（通らなかったら次に訊き直す）を、同期される場所へ
  const nextSite: EditingSite = {
    ...(result.ref ? { remoteUrl: cloneUrlOf(result.ref) } : site.remoteUrl ? { remoteUrl: site.remoteUrl } : {}),
    ...(invite.kind === "invited" || invite.kind === "already"
      ? { editorLogin: invite.login }
      : knownLogin
        ? { editorLogin: knownLogin }
        : {}),
    // 前の編集者の名前は消さない（実装ルール2。次に解除したときに新しい名前で書き換わる）
    ...(site.formerEditorLogin ? { formerEditorLogin: site.formerEditorLogin } : {}),
  };
  await writeSite(work, nextSite);

  // 範囲が校閲中で送らなかったものがあれば、そう言う
  if (result.skippedLocked && result.skippedLocked.length > 0) {
    void vscode.window.showInformationMessage(skippedLockedMessage(result.skippedLocked));
  }

  // **結末で知らせを分ける**（0.74.12）。`ok` だけを見て一律に
  // 「編集部を招いてください」と出していたため、`gh` が無くて送れて
  // いないときにも招けと言い、［GitHubで開く］は何もしないボタンだった
  const notice = shareNoticeFor(result.outcome ?? "pushed", work.title, invite);
  // **ボタンが押されるのを待たずに戻る**（`whenNoticePicked`）。待つと、知らせが
  // 通知センターへ沈んだあいだ「『編集部へ渡す』はいま動いています」が出続け、
  // 自動の送り返しも札を見て控え続ける（作者の実機、2026-10-30）
  const repositoryUrl = result.repositoryUrl;
  whenNoticePicked(
    vscode.window.showInformationMessage(notice.message, ...notice.actions),
    async (next) => {
      if (next === SIGN_IN_ACTION) {
        // **渡し直すだけ**（渡す確認の窓はもう一度出る）。サインインは送る段で VS Code が求める
        // （`ensureGithubAuthToken`。いまある VS Code のサインインの道。鍵の種類は増やさない）
        await shareWithEditor(work, works, deps);
      } else if (next === "リンクを写す" && notice.link) {
        await vscode.env.clipboard.writeText(notice.link);
      } else if (next === "GitHubで開く" && repositoryUrl) {
        await vscode.env.openExternal(vscode.Uri.parse(repositoryUrl));
      }
    },
    { label: "編集者へ受け渡し", workFolder: work.folderPath }
  );
}

/** 送れなかったときの知らせのボタン（設計書5.5.11.2。作者の答え 2026-11-29） */
export const SIGN_IN_ACTION = "サインインする";

/** 招待の結末（知らせの文を組むために持ち回る） */
export type InviteNotice =
  | { kind: "invited"; login: string; link: string }
  | { kind: "already"; login: string }
  | { kind: "failed"; login: string; detail: string }
  /** 名前を入れなかった／招待に使うサインインが無かった */
  | { kind: "skipped" }
  /** 招待の対象外（送り直し） */
  | { kind: "none" };

/**
 * GitHub の鍵を取る（招待・権利の取り消し・非公開の確認が使う）。
 *
 * **サインインの窓を新しく出さない。** VS Code のアカウントで作った／すでにサインインが
 * あるときはその鍵。無ければ `gh` の鍵（`gh auth token`）を借りる。どちらも無ければ `undefined`。
 */
export async function acquireGithubToken(
  viaAccount: boolean,
  deps: {
    token?: () => Promise<string | undefined>;
    hasSession?: () => Promise<boolean>;
    ghToken?: () => Promise<string | undefined>;
  } = {}
): Promise<string | undefined> {
  const getToken = deps.token ?? ensureGithubAuthToken;
  const hasSession = deps.hasSession ?? (() => hasGithubSession());
  return viaAccount || (await hasSession())
    ? await getToken()
    : await (deps.ghToken ?? ghAuthToken)();
}

/**
 * 編集部を招く。トークンは VS Code の GitHub アカウントから取る。
 *
 * **サインインの窓を新しく出さない。** アカウントの道で作ったか、すでに
 * サインインがあるときはその鍵で招く。無ければ `gh` が持っている鍵
 * （`gh auth token`）を借りる——`gh` だけで作った作者にも「招待まで自動」を
 * 通すため（作者の裁定 2026-10-28）。どちらも無ければ、手で招く案内に落とす。
 */
export async function inviteEditor(
  login: string | undefined,
  ref: GithubRepoRef,
  viaAccount: boolean,
  deps: {
    token?: () => Promise<string | undefined>;
    hasSession?: () => Promise<boolean>;
    ghToken?: () => Promise<string | undefined>;
    invite?: typeof inviteCollaborator;
  } = {}
): Promise<InviteNotice> {
  if (!login) return { kind: "skipped" };
  const token = await acquireGithubToken(viaAccount, deps);
  if (!token) return { kind: "skipped" };

  const invited = await (deps.invite ?? inviteCollaborator)(token, ref, login);
  if (!invited.ok) {
    logFailure("編集者の招待", { 相手: login, 理由: invited.reason, 詳細: invited.detail });
    return { kind: "failed", login, detail: invited.detail };
  }
  logStep(
    `編集者を招いた: ${login}（${ref.owner}/${ref.repo}／` +
      `${invited.outcome === "invited" ? "招待" : "すでに共同編集者"}）`
  );
  return invited.outcome === "invited"
    ? { kind: "invited", login, link: invitationsUrl(ref) }
    : { kind: "already", login };
}

/**
 * 編集用フォルダーの置き場を決める。**訊かない。**
 *
 * 既定の置き場の下の `編集部/<編集用フォルダー名>`。作品フォルダーの中になるとき、
 * 既定の置き場が決められないときだけ、従来の選ぶ画面へ落とす。
 * 同じ名前が既にあるときは、中身を巻き込まないよう `-2`… の空いている名前にする。
 */
async function decideDestination(
  work: WorkEntry,
  works: readonly WorkEntry[]
): Promise<string | undefined> {
  const home = await defaultParentForNewFolder(works.length > 0 ? works : [work]);
  if (home) {
    for (let suffix = 1; suffix <= 9; suffix++) {
      const candidate = autoEditingDestination(home, work.title, suffix);
      // 作品フォルダーの中は入れ子のリポジトリになる。ほかの作品の中も同じ
      if (works.some((one) => isNestedLocation(candidate, one.folderPath))) break;
      if (isNestedLocation(candidate, work.folderPath)) break;
      if (!(await exists(candidate))) return candidate;
    }
  }
  return chooseDestination(work, works);
}

/**
 * 編集用フォルダーを、GitHub の最新へ早送りする（送り直しの前、リポジトリがあるときだけ）。
 *
 * **写す前にやる。** 編集部が先に提案を送っていると、そのまま送って断られる。
 * 写したあとでは未記録の変更ができていて取り込めない。
 *
 * @returns 失敗したときだけ結果を返す（止める）。進めてよいなら `undefined`
 */
export async function prepareEditingFolder(
  folder: string,
  run: GitCommandRunner,
  registeredWorks?: readonly WorkEntry[],
  options: {
    /** 合わせ直しで消える物を控えへ写したら呼ぶ */
    onKept?: (kept: KeptBeforeReset) => void;
    /** 写しの元の作品のフォルダー（`ReconcileOptions.source`） */
    source?: string;
  } = {}
): Promise<PushOutcome | undefined> {
  if (!(await hasOrigin(folder, run))) return undefined;
  const status = await readSyncStatus(folder, run);
  // **上流がまだ無いときは取り寄せない。** 初回の送信が途中で止まったフォルダーでは、
  // 取り寄せる先が無く、ここで失敗すると以後ずっと止まる。送信（push -u）に任せる
  if (status.kind !== "tracked") return undefined;

  // 編集用フォルダーの中身は、提案・鍵の台帳以外すべて作者の側から作り直せる。
  // 両方の台帳を混ぜて取っておき、相手の最新へ合わせてから台帳を戻す
  const reconcile = async (): Promise<PushOutcome | undefined> => {
    const reconciled = await reconcileDiverged(folder, run, { registeredWorks, source: options.source });
    if (reconciled.ok && reconciled.kept) options.onKept?.(reconciled.kept);
    return reconciled.ok ? undefined : { ok: false, detail: reconciled.detail };
  };
  // 食い違ったまま残っているフォルダー（前に止まったもの）も、早送りでは二度と進めない
  if (status.unmerged > 0) return reconcile();
  await parkStrandedDraft(folder, run, { quiet: true });
  const pulled = await fastForwardKeepingEdits(folder, run);
  if (pulled.ok) return undefined;
  // 分かれている・同期から外した物とぶつかる・残っていた変更が GitHub の新しい内容と重なる。**止めると、以後ずっと渡せなくなる**
  if (pulled.failure.kind !== "failed" && pulled.failure.kind !== "interrupted") return reconcile();
  return { ok: false, detail: pulled.failure.detail };
}

/**
 * 分かれてしまった編集用フォルダー（または編集部の作業フォルダー）を、相手の最新に合わせ直す。
 *
 * 1. fetch する
 * 2. **台帳（提案・鍵・編集履歴）を、手元と相手の両方から混ぜて取っておく**
 *    （`mergeProposalJsonl`。どちらの行も消さない）
 * 3. `reset --hard @{u}` で相手の最新に合わせる
 * 4. 混ぜた台帳を書き戻す（記録と送信は呼び出し側）
 *
 * 台帳以外（本文・設定資料）は、作者の側が写し直す／編集部の側は書かないので、
 * 相手の側をそのまま使ってよい。ただし、このフォルダーに直に書いた物が無いとは言えないので、`reset` で消える物は
 * **先に控えへ写す**（`keepBeforeReset`）。止めると、写しかけが残っただけで以後ずっと渡せなくなる
 */
export interface ReconcileOptions {
  /**
   * 台帳3本（提案・鍵・編集履歴）以外に、変更か送れていない記録があれば**止める**
   * （編集部の側。`reset --hard` は黙って消すので、消えるものが無いと確かめてからだけ走らせる）。
   * 作者の側の編集用フォルダーは、提案・鍵の台帳以外すべて作者の側から作り直せるので付けない。
   */
  ledgerOnly?: boolean;
  /**
   * 登録済みの作品。**どの作品も含まず、どの作品の中でもない**フォルダーにだけ
   * `reset --hard` を走らせる（作者が選んだ置き場が書庫そのものだったとき、書庫に走らせない）。
   */
  registeredWorks?: readonly WorkEntry[];
  /** 写しの元の作品のフォルダー。ここに同じ中身で在る物は、写し直せるので控えへ写さない */
  source?: string;
}

export async function reconcileDiverged(
  folder: string,
  run: GitCommandRunner,
  options: ReconcileOptions = {}
): Promise<{ ok: true; kept?: KeptBeforeReset } | { ok: false; detail: string }> {
  // **reset の前に確かめる**（消えてからでは遅い）
  if (options.registeredWorks) {
    const problem = editingPlaceProblem(
      folder,
      options.registeredWorks.map((one) => one.folderPath)
    );
    if (problem) {
      return {
        ok: false,
        detail:
          "この場所は登録済みの作品を含む／作品の中にあるため、GitHub の最新の内容への更新（reset）を実行しませんでした。" +
          "編集用フォルダーは、作品とは別の新しい場所にしてください。",
      };
    }
  }
  const fetched = await fetchRemote(folder, run);
  if (!fetched.ok) {
    return { ok: false, detail: fetched.detail ?? "GitHub からダウンロードできませんでした" };
  }
  if (options.ledgerOnly) {
    const outside = await changesBeyondLedgers(folder, run);
    if (outside === undefined || outside.length > 0) {
      return {
        ok: false,
        detail:
          outside === undefined
            ? "作業フォルダーの状態を読み込めなかったため、GitHub の最新の内容に更新しませんでした。"
            : `記録（提案・ロック・編集履歴）以外に、変更か未送信の記録があるため、GitHub の最新の内容への更新を中止しました（${outside
                .slice(0, 3)
                .join("、")}${outside.length > 3 ? " ほか" : ""}）。` +
              // 編集部の側でだけ通る道（`ledgerOnly`）。「GitHubと同期」は詳細メニューから外し、
              // 編集者の「保存・同期」は受け取るだけなので、書き換えの戻し方を言う（2026-11-01）
              keysForHost("本文などの変更は、VS Code のソース管理（左の枝分かれの印）で、その話を右クリックして") +
              "「変更を破棄」を選ぶと戻せます。戻してから、もう一度お試しください。",
      };
    }
  }
  // このあとの reset は、同期から外してあるファイルも黙って上書きする
  // 確かめた記録と合わせる記録が同じになるよう、先頭を番号で1回だけ決める
  const upstream = await run(["rev-parse", "-q", "--verify", "@{upstream}^{commit}"], folder, 15_000);
  const latest = upstream.stdout.trim();
  const ignored =
    upstream.code === 0 && latest !== "" ? await readIgnoredCollisions(folder, latest, "replace", run) : undefined;
  if (ignored === undefined) return { ok: false, detail: IGNORED_CHECK_FAILED };
  // 台帳は、下で両方の行を混ぜてから書き戻すので、上書きされてよい
  const stop = ignored.stop.filter((one) => !(LEDGER_FILES as readonly string[]).includes(normalizeRelativeKey(one)));
  // 編集者の作業フォルダーは、作者の作品から作り直せる写しではない。消える物があれば止める
  if (options.ledgerOnly && stop.length > 0) return { ok: false, detail: describeIgnoredCollision(stop) };
  const fresh = await findUnrecordedOverwrites(folder, latest, run);
  if (fresh === undefined) return { ok: false, detail: IGNORED_CHECK_FAILED };
  const lost = fresh.filter((one) => !(LEDGER_FILES as readonly string[]).includes(normalizeRelativeKey(one)));
  if (options.ledgerOnly && lost.length > 0) return { ok: false, detail: describeUnrecordedCollision(lost) };
  const merged = new Map<string, string>();
  for (const relative of LEDGER_FILES) {
    let local: string;
    try {
      local = await readTextIfAny(path.join(folder, ...relative.split("/")));
    } catch (error) {
      // このあとの reset は手元の台帳を捨てる。読めないまま進むと、まだ送っていない行が消える
      return { ok: false, detail: messageOf(error) };
    }
    const shown = await run(["show", `${latest}:${relative}`], folder, 15_000, { maxOutput: LEDGER_MAX_OUTPUT });
    if (shown.code !== 0) {
      // 「読めない」を「無い」と読むと、下の書き戻しが GitHub の側の行を消す。無いと分かったときだけ空とみなす
      const listed = await run(["ls-tree", "-z", "--name-only", latest, "--", relative], folder, 15_000);
      if (listed.code !== 0 || listed.stdout !== "") {
        return { ok: false, detail: `GitHub の ${relative} を読み込めなかったため、GitHub の最新の内容に更新しませんでした。もう一度お試しください。` };
      }
    }
    const remote = shown.code === 0 ? shown.stdout : "";
    const mixed = mergeProposalJsonl(local, remote);
    if (mixed.text.length > 0) merged.set(relative, mixed.text);
  }
  let kept: KeptBeforeReset | undefined;
  if (!options.ledgerOnly) {
    const saved = await keepBeforeReset(folder, latest, [...stop, ...lost], run, options.source);
    if (!saved.ok) return saved;
    kept = saved.kept;
  }
  // 大文字と小文字だけが違う名前の片方が消えていると、git は残るほうの話のファイルまで消す（受付 T0113）
  const plan = await readTwinPlan(folder, latest, "replace", run);
  if (!plan || !(await dropFromIndex(plan.root, plan.drop, run))) return { ok: false, detail: TWINS_NOT_SETTLED };
  const reset = await run(["reset", "--hard", latest], folder, 30_000);
  if (reset.code !== 0) {
    if (reset.code > 0) await putBack(plan.root, plan.drop, run);
    return {
      ok: false,
      detail: `GitHub の最新の内容に更新できませんでした: ${
        indexLockedText(reset.stderr) ?? (reset.stderr || reset.stdout).trim()
      }`,
    };
  }
  for (const [relative, text] of merged) {
    const target = path.join(folder, ...relative.split("/"));
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
    await vscode.workspace.fs.writeFile(path.toUri(target), new TextEncoder().encode(text));
  }
  logStep(`分かれた編集用フォルダーを、台帳を混ぜて合わせ直した（${folder}）`);
  return { ok: true, ...(kept ? { kept } : {}) };
}

/** 編集用フォルダーを合わせ直す・写し直す前に、控えへ写した物 */
export interface KeptBeforeReset {
  /** 控えの場所。中は、編集用フォルダーと同じ並び */
  place: string;
  count: number;
}

/**
 * `reset --hard` で消える物を、編集用フォルダーの根の `.novelai-recovery` へ写す。台帳は行を混ぜるので写さない。
 *
 * 場所が根なのは、写し直し（`copyForEditor`）が本文と設定のフォルダーをまるごと消すため。送信に入らないよう、写す前に
 * この機械だけの除外（`.git/info/exclude`）へ書く（写しの `.gitignore` は作者のもので、除外の行があるとは限らない）
 */
async function keepBeforeReset(
  folder: string,
  latest: string,
  /** 記録に無いもの（新しいファイル・同期から外したもの）のうち、届く物に上書きされるもの。フォルダーは末尾が `/` */
  unrecorded: readonly string[],
  run: GitCommandRunner,
  source: string | undefined
): Promise<{ ok: true; kept?: KeptBeforeReset } | { ok: false; detail: string }> {
  const stopped = (why: string) => ({
    ok: false as const,
    detail:
      `編集用フォルダー（${folder}）を GitHub の最新の内容に更新する前に、失われるファイルのバックアップを作成できなかったため、何も変更せずに中止しました。` +
      `そのフォルダーを開いているアプリを閉じてから、もう一度お試しください（${why}）。`,
  });
  const changed = await changesBeyondLedgers(folder, run);
  const untracked = await run(["ls-files", "--others", "--exclude-standard", "-z"], folder, 15_000);
  if (!changed || untracked.code !== 0) return stopped("変わったファイルを確認できませんでした");
  // 記録していない新しいファイルは、届く物とぶつかる分（`unrecorded`）だけが消える
  const survives = new Set(untracked.stdout.split(String.fromCharCode(0)).map(normalizeRelativeKey));
  const different = await findDifferentFrom(folder, latest, changed.filter((one) => !survives.has(one)), run);
  if (!different) return stopped("受信する内容と比較できませんでした");
  try {
    const candidates = new Set([...different, ...(await expandFolders(folder, unrecorded))]);
    // 送り直すたびに変わる控えは、写し直しが作り直す
    candidates.delete(EDITOR_SHARE_MANIFEST_PATH);
    const files: string[] = [];
    for (const file of candidates) {
      // 送信が断られたあとは、写したばかりの話が全部「送っていない」になる。作品に同じ中身で在る物まで写さない
      if (source !== undefined && (await sameInWork(source, file, await bytesOf(folder, file)))) continue;
      files.push(file);
    }
    if (files.length === 0) return { ok: true };
    return { ok: true, kept: await copyToRecovery(folder, files, "合わせ直す前", run) };
  } catch (error) {
    return stopped(messageOf(error));
  }
}

/** フォルダーの中の1つを読む（`/` 区切りの相対） */
async function bytesOf(root: string, file: string): Promise<Uint8Array> {
  return vscode.workspace.fs.readFile(path.toUri(path.join(root, ...file.split("/"))));
}

/** 作品の側の同じ場所に、同じ中身で在るか。作品の側を読めなければ（無い・同じ名前のフォルダー）、無いものとする */
async function sameInWork(source: string, file: string, here: Uint8Array): Promise<boolean> {
  const original = await bytesOf(source, file).then((bytes) => bytes, () => undefined);
  return original !== undefined && here.length === original.length && here.every((byte, at) => byte === original[at]);
}

/** git は、中に別の置き場があるフォルダーなどを `名前/` の1件で返す。中のファイルに開く */
async function expandFolders(folder: string, names: readonly string[]): Promise<string[]> {
  const files: string[] = [];
  for (const one of names) {
    if (!one.endsWith("/")) files.push(one);
    else for (const inside of await walkFiles(path.join(folder, one.slice(0, -1)))) files.push(`${one}${inside}`);
  }
  return files;
}

/** 編集用フォルダーの中の `files` を、送信に入らない控えの置き場へ、同じ並びで写す */
async function copyToRecovery(
  folder: string,
  files: readonly string[],
  /** 控えのフォルダーの名前の頭 */
  when: string,
  run: GitCommandRunner
): Promise<KeptBeforeReset> {
  const home = await recoveryHomeOutOfGit(folder, run);
  let place = "";
  for (const name of timestampedFileNameCandidates(when, new Date(), "")) {
    place = path.join(home, name);
    if (!(await exists(place))) break;
  }
  for (const file of files) {
    const target = path.join(place, ...file.split("/"));
    await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
    await atomicWriteFile(target, await bytesOf(folder, file), { mode: "create" });
  }
  logStep(`${when}に、消える ${files.length}件を控えへ写した（${place}）：${files.join("、")}`);
  return { place, count: files.length };
}

/**
 * 写し直し（`copyForEditor`）で消える・置き換わる物のうち、**編集用フォルダーに直に書いた物**を控えへ写す（2026-12-26）。
 *
 * 写し直しは本文と設定をまるごと置き換えるので、編集用フォルダーを開いて書いた話は、記録していなければどこにも
 * 残らない。見るのは記録していない変更と、同期から外した物だけ（記録した分は履歴に在る）。作品に同じ中身で在る物と、
 * **前にこの機能が写したまま残っている物**（`COPIED_FILE`）は写さない——記録できずに止まるたび・同期から外した物を
 * 作品で直すたびに、前の作品の中身の控えが増える
 *
 * @throws 控えを作れなければ投げる（写し直さずに止める）
 */
async function keepBeforeCopy(
  folder: string,
  source: string,
  /** 写し直しで消える・置き換わる物か（`copyForEditor` の決め方そのもの） */
  touches: Touches,
  run: GitCommandRunner
): Promise<KeptBeforeReset | undefined> {
  // 初めて渡すとき（置き場は新しいフォルダーで、まだ何も無い）
  if (!(await exists(folder))) return undefined;
  try {
    if (!(await exists(path.join(folder, ".git")))) {
      if ((await vscode.workspace.fs.readDirectory(path.toUri(folder))).length === 0) return undefined;
      // 前に渡したとき git の用意だけができなかった・`.git` だけが欠けた形。**先に用意すれば、全部が「記録していない物」に
      // なり、下の道で控えられる。** 控えだけを先に作ると、あとで始まる記録に入って編集者へ送られる
      const ready = await initRepository(folder, run);
      if (!ready.ok) throw new Error(ready.detail ?? "記録の準備ができませんでした");
    }
    const known = await readCopied(folder, run);
    const files: string[] = [];
    for (const [file, bytes] of await unrecordedFiles(folder, touches, run)) {
      if (known[file] === sha256Bytes(bytes) || (await sameInWork(source, file, bytes))) continue;
      files.push(file);
      known[file] = sha256Bytes(bytes);
    }
    if (files.length === 0) return undefined;
    const kept = await copyToRecovery(folder, files, "写し直す前", run);
    // このあとの写しが止まって押し直しても、同じ物をもう1つ控えない
    await writeCopied(folder, known, run);
    return kept;
  } catch (error) {
    throw new Error(
      `編集用フォルダー（${folder}）に直接保存したファイルのバックアップを作成できなかったため、編集者へは渡していません。` +
        `そのフォルダーを開いているアプリを閉じてから、もう一度お試しください（${messageOf(error)}）。`
    );
  }
}

/** 写し直しで消える・置き換わる物か（編集用フォルダーの根からの道） */
type Touches = (relative: string) => boolean;

/** 編集用フォルダーで記録していない物（新しい・直した・同期から外した）のうち、写し直しに掛かる物と、その中身 */
async function unrecordedFiles(folder: string, touches: Touches, run: GitCommandRunner): Promise<Map<string, Uint8Array>> {
  const changed = await run(["status", "--porcelain", "-z", "--untracked-files=all"], folder, 15_000);
  const ignored = await run(["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], folder, 15_000);
  if (changed.code !== 0 || ignored.code !== 0) throw new Error("変わったファイルを確認できませんでした");
  const names = [
    ...parseStatusPorcelainPaths(changed.stdout),
    ...ignored.stdout.split(String.fromCharCode(0)).filter((one) => one !== ""),
  ].map(normalizeRelativeKey);
  const found = new Map<string, Uint8Array>();
  for (const file of await expandFolders(folder, names.filter((one) => one.endsWith("/") || touches(one)))) {
    // 台帳は行を混ぜる。写した印はこの機能が書く。OS が作り直す物は、控えても毎回増えるだけ
    if (!touches(file) || (LEDGER_FILES as readonly string[]).includes(file) || file === EDITOR_SHARE_MANIFEST_PATH) continue;
    if (/(^|\/)(thumbs\.db|desktop\.ini|\.ds_store)$/i.test(file)) continue;
    try {
      found.set(file, await bytesOf(folder, file));
    } catch (error) {
      // 直に消した物は、控えるものが無い（同じ名前のフォルダーに替わったときは、中の物が別に並ぶ）。在るのに読めないなら止める
      if (!isFileAbsent(error) && !(await isFolder(path.join(folder, ...file.split("/"))))) throw error;
    }
  }
  return found;
}

async function isFolder(target: string): Promise<boolean> {
  try {
    return ((await vscode.workspace.fs.stat(path.toUri(target))).type & vscode.FileType.Directory) !== 0;
  } catch {
    return false;
  }
}

/**
 * この機能が写したまま、編集用フォルダーで記録されずに残っている物の、中身のハッシュ（道 → ハッシュ）。
 *
 * 「前に写した物」と「直に書いた物」は、git の状態だけでは見分けられない。写した印（目録）は編集者へ届くので、ここには
 * 足せない。送信に入らない `.git` の中に置く。**無くしても、控えが1つ余分に増えるだけ**
 */
const COPIED_FILE = "novelai-copied.json";

async function copiedPath(folder: string, run: GitCommandRunner): Promise<string> {
  const asked = await run(["rev-parse", "--git-path", COPIED_FILE], folder, 15_000);
  const answer = asked.stdout.trim();
  if (asked.code !== 0 || answer === "") throw new Error("バックアップの保存先を確認できませんでした");
  return path.isAbsolute(answer) ? answer : path.join(folder, answer);
}

async function readCopied(folder: string, run: GitCommandRunner): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readTextIfAny(await copiedPath(folder, run)));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((one): one is [string, string] => typeof one[1] === "string"));
  } catch {
    return {};
  }
}

async function writeCopied(folder: string, files: Record<string, string>, run: GitCommandRunner): Promise<void> {
  await atomicWriteFile(await copiedPath(folder, run), new TextEncoder().encode(`${JSON.stringify(files, null, 2)}\n`));
}

/**
 * 写したまま記録されずに残った物を覚える。**作品といま同じ中身の物と、前に覚えた中身のままの物だけ**
 * （写したあとに直に書かれた物は覚えない）
 */
async function rememberCopied(folder: string, source: string, touches: Touches, run: GitCommandRunner): Promise<void> {
  try {
    if (!(await exists(path.join(folder, ".git")))) return;
    const known = await readCopied(folder, run);
    const left: Record<string, string> = {};
    for (const [file, bytes] of await unrecordedFiles(folder, touches, run)) {
      const hash = sha256Bytes(bytes);
      if (known[file] === hash || (await sameInWork(source, file, bytes))) left[file] = hash;
    }
    if (JSON.stringify(left) !== JSON.stringify(known)) await writeCopied(folder, left, run);
  } catch (error) {
    // 覚えられなくても、次に渡すとき控えが1つ余分に増えるだけ。渡した結果は変えない
    logStep(`編集用フォルダーへ写した物を覚えられなかった（${folder}）：${messageOf(error)}`);
  }
}

/**
 * 控えの置き場。送信に入らないと確かめた場所を返す。
 *
 * 作者の `.gitignore` が「全部外して、要る物だけ戻す」書き方だと、その打ち消しは `.git/info/exclude` より強く、
 * 控えが編集者へ送られる。そのときは `.git` の中に置く（git は自分の置き場を記録しない）
 */
async function recoveryHomeOutOfGit(folder: string, run: GitCommandRunner): Promise<string> {
  await excludeRecoveryFromGit(folder, run);
  // 拡張子で戻す書き方もあるので、本文と同じ形の名前で訊く
  const samples = [".txt", ".md", ".json", ""].map((ending) => `${RECOVERY_DIRECTORY_NAME}/x/x${ending}`);
  const asked = await run(["check-ignore", "--no-index", "--", ...samples], folder, 15_000);
  const ignored = asked.stdout.split(/\r?\n/).filter((one) => one !== "");
  if (asked.code === 0 && ignored.length === samples.length) return path.join(folder, RECOVERY_DIRECTORY_NAME);
  const inside = await run(["rev-parse", "--git-path", RECOVERY_DIRECTORY_NAME], folder, 15_000);
  const answer = inside.stdout.trim();
  if (inside.code !== 0 || answer === "") throw new Error("バックアップを送信の対象から外せませんでした");
  return path.isAbsolute(answer) ? answer : path.join(folder, answer);
}

/** 控えの置き場を、このフォルダーの git だけから外す（`.git/info/exclude`）。もう外れていれば何もしない */
async function excludeRecoveryFromGit(folder: string, run: GitCommandRunner): Promise<void> {
  const rule = `/${RECOVERY_DIRECTORY_NAME}/`;
  const asked = await run(["rev-parse", "--git-path", "info/exclude"], folder, 15_000);
  if (asked.code !== 0 || asked.stdout.trim() === "") throw new Error("バックアップを送信の対象から外せませんでした");
  const answer = asked.stdout.trim();
  const file = path.isAbsolute(answer) ? answer : path.join(folder, answer);
  const current = await readTextIfAny(file);
  if (current.split(/\r?\n/).includes(rule)) return;
  await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(file)));
  const lead = current === "" || current.endsWith("\n") ? current : `${current}\n`;
  await atomicWriteFile(file, new TextEncoder().encode(`${lead}${rule}\n`));
}

/** 控えへ写した物があれば、終わりに場所を言う */
function tellKeptBeforeReset(kept: readonly KeptBeforeReset[]): void {
  for (const { place, count } of kept) {
    void vscode.window.showInformationMessage(
      `編集用フォルダーにあった、いまの作品と内容が違うファイル ${count}件をバックアップに残しました。バックアップの保存先：${place}`
    );
  }
}

/**
 * 台帳3本以外の、変更か送れていない記録のパス。読めなければ `undefined`。
 *
 * `status --porcelain`（作業ツリーの変更）と、`@{u}...HEAD`（上流との分かれ目から
 * 手元の側で触ったパス＝送れていない記録）を合わせて見る。
 */
export async function changesBeyondLedgers(
  folder: string,
  run: GitCommandRunner
): Promise<string[] | undefined> {
  const working = await run(
    ["status", "--porcelain", "-z", "--untracked-files=all"],
    folder,
    15_000
  );
  if (working.code !== 0) return undefined;
  const unpushed = await run(["diff", "--name-only", "-z", "@{u}...HEAD"], folder, 15_000);
  if (unpushed.code !== 0) return undefined;
  const changed = [
    ...parseStatusPorcelainPaths(working.stdout),
    ...unpushed.stdout.split(String.fromCharCode(0)).filter((name) => name !== ""),
  ];
  const ledgers = new Set<string>(LEDGER_FILES);
  return [...new Set(changed.map(normalizeRelativeKey))].filter((name) => !ledgers.has(name));
}

/**
 * 送信が断られたか。**fetch してから、相手が先に進んでいる（behind）かで見る**
 * （エラー文から原因を当てない）。
 */
export async function pushWasRejected(
  folder: string,
  run: GitCommandRunner
): Promise<boolean> {
  const fetched = await fetchRemote(folder, run);
  if (!fetched.ok) return false;
  const status = await readSyncStatus(folder, run);
  return status.kind === "tracked" && status.behind > 0;
}

/**
 * 登録済みの作品（直近に分かったもの）。送り返しなど、作品を1つしか受け取らない入口でも
 * 「置き場が書庫を含まないか」を確かめられるよう、分かった時点で覚えておく。
 */
let knownWorks: readonly WorkEntry[] = [];

export function rememberRegisteredWorks(works: readonly WorkEntry[]): void {
  knownWorks = works;
}

/** この作品と、覚えている登録済みの作品（重複は道で除く） */
function worksFor(work: WorkEntry, given?: readonly WorkEntry[]): WorkEntry[] {
  const seen = new Set<string>();
  const result: WorkEntry[] = [];
  for (const one of [work, ...(given ?? []), ...knownWorks]) {
    const key = one.folderPath;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(one);
  }
  return result;
}

/** 送り返しの付き物：渡し方の細部（試験で差し替える） */
export interface SendContext {
  /** 登録済みの作品（置き場の安全の確認に使う） */
  works?: readonly WorkEntry[];
  run: GitCommandRunner;
  pointer?: EditingPointer;
  site: EditingSite;
  /** 記録の題 */
  message?: string;
  /** 作者が押した道か。写しから話がまとめて消える形のとき、止めずに訊く */
  askDeletion?: boolean;
  /** `false` ならリポジトリを作らない（自動の送り返し） */
  allowCreate?: boolean;
  /** 非公開の確認で使う口 */
  verify?: VerifyDeps;
  /** `setUpAndPush` へ渡す差し替え（試験用） */
  setUp?: SetUpAndPushDeps;
}

/** 非公開の確認で差し替えられる口 */
export interface VerifyDeps {
  token?: () => Promise<string | undefined>;
  hasSession?: () => Promise<boolean>;
  ghToken?: () => Promise<string | undefined>;
  fetchImpl?: typeof fetch;
}

/**
 * **覚えている送り先と違う origin は、非公開と確かめるまで送らない。**
 *
 * 置き場を作者が選ぶ道で、origin を持つ既存のフォルダーを選ぶと、非公開かどうかを
 * 確かめずに原稿が出ていく。この機能が作った送り先（`.aiwriter/editing.json` の
 * `remoteUrl` と同じ）は作成時に確かめてあるので飛ばす。確かめられなければ送らない。
 */
export async function verifyKnownDestination(
  folder: string,
  site: EditingSite,
  run: GitCommandRunner,
  deps: VerifyDeps = {}
): Promise<PushOutcome | undefined> {
  if (!(await hasOrigin(folder, run))) return undefined;
  const origin = (await run(["remote", "get-url", "origin"], folder, 15_000)).stdout.trim();
  if (site.remoteUrl && sameRepository(site.remoteUrl, origin)) return undefined;

  const refuse = (why: string): PushOutcome => ({
    ok: false,
    detail:
      `この編集用フォルダーの送り先が非公開かどうかを確認できなかったため、送信を中止しました（${why}）。` +
      "原稿が公開のリポジトリへ送信されるのを防ぐためです。",
  });
  const ref = parseGithubRepoRef(origin);
  if (!ref) return refuse("送り先を GitHub のリポジトリとして確認できません");
  const token = await acquireGithubToken(false, deps);
  if (!token) return refuse("確認に必要な GitHub のサインインがありません");
  const privacy = await fetchRepositoryPrivacy(token, ref, deps.fetchImpl);
  if (!privacy.ok) return refuse(privacy.detail);
  if (!privacy.isPrivate) return refuse("公開のリポジトリです");
  return undefined;
}

/**
 * 編集用フォルダーへ写して、記録して、送る（手動の「渡す」と自動の送り返しの本体）。
 *
 * 順は 送り先の確認 → 取り寄せ（分かれていれば台帳を混ぜて合わせ直す）→ 写す → 送る。
 * 送信が断られたら（fetch して相手が先に進んでいたら）合わせ直して**もう1回だけ**送る。
 * **呼び出し側が、編集用フォルダーごとの順番待ち（`editingQueueKey`）に載せる。**
 */
export async function sendToEditor(
  work: WorkEntry,
  destination: string,
  ctx: SendContext
): Promise<PushOutcome> {
  const kept: KeptBeforeReset[] = [];
  try {
    return await sendToEditorUnguarded(work, destination, ctx, (one) => kept.push(one));
  } catch (error) {
    // 読めないものがあって止めた（`copyForEditor` など）。まだ記録も送信もしていない
    return { ok: false, detail: messageOf(error), stopped: true };
  } finally {
    // 送れなかったときも、合わせ直しは済んでいる
    tellKeptBeforeReset(kept);
  }
}

async function sendToEditorUnguarded(
  work: WorkEntry,
  destination: string,
  ctx: SendContext,
  onKept: (kept: KeptBeforeReset) => void
): Promise<PushOutcome> {
  const run = ctx.run;

  // **写す作品のフォルダーが無ければ、写さない**（2026-11-14。設計書5.5.14）。写しはまるごと
  // 置き換えるので、無いまま写すと原稿を全部消した記録を編集者へ送る。作者が押した「渡す」は
  // 手前（`shareWithEditor`）で知らせて止めている。ここは採否の自動の送り返し（知らせは出さない）の守り
  if (!(await isWorkFolderPresent(work.folderPath))) {
    return {
      ok: false,
      detail: `作品のフォルダーが見つからないため、編集者用のコピーを作成していません（${work.title}）。`,
    };
  }

  const config = await readWorkConfig(work);
  const paths = workPaths(work, config ?? undefined);

  // **写す前に、置き場が作品を含まない・作品の中でもないと確かめる。** 写しは置き換え対象の
  // フォルダーを消し、合わせ直しは `reset --hard` を走らせる。置き場が書庫そのものだと両方が
  // 作者の原稿に届く
  const registered = worksFor(work, ctx.works);
  const placeProblem = editingPlaceProblem(
    destination,
    registered.map((one) => one.folderPath)
  );
  if (placeProblem) {
    return {
      ok: false,
      detail:
        "この編集用フォルダーは、登録済みの作品を含む／作品の中にあるため、使えません" +
        "（作者の原稿を上書きするおそれがあります）。作品とは別の新しい場所へ渡し直してください。",
    };
  }

  const verified = await verifyKnownDestination(destination, ctx.site, run, ctx.verify);
  if (verified) return verified;
  const prepared = await prepareEditingFolder(destination, run, registered, { onKept, source: work.folderPath });
  if (prepared) return prepared;

  let touches: Touches = () => false;
  const copy = async () => {
    const result = await copyForEditor(paths, destination, config?.manuscriptDir, config?.settingsDir, async (replaces) => {
      touches = replaces;
      const kept = await keepBeforeCopy(destination, work.folderPath, replaces, run);
      if (kept) onKept(kept);
    });
    // 送る前にも覚える。送っている間に作品で直した資料は、終わりには「作品と同じ」でなくなる
    await rememberCopied(destination, work.folderPath, touches, run);
    return result;
  };
  let copied = await copy();
  // 写し終えたら場所を覚える。送信で止まっても、やり直しが同じ場所を使える
  await writePointer(work, { ...ctx.pointer, folderPath: destination });

  const setUp: SetUpAndPushDeps = {
    run,
    ...(ctx.message ? { message: ctx.message } : {}),
    ...(ctx.allowCreate === false ? { allowCreate: false } : {}),
    ...(ctx.askDeletion ? { askDeletion: true } : {}),
    // 作って非公開と確かめたら、すぐ送り先を覚える（送信が止まっても、別の機械や次の回が
    // 2つ目のリポジトリを作らない）
    onCreated: async (info) => {
      await writeSite(work, { ...(await readSite(work)), remoteUrl: info.cloneUrl });
    },
    ...ctx.setUp,
  };
  try {
    let result = await setUpAndPush(work, destination, setUp);
    if (!result.ok && !result.tooLarge && !result.stopped && (await pushWasRejected(destination, run))) {
      logStep(`編集用フォルダーへの送信が断られたので、台帳を混ぜて合わせ直して送り直す（${work.title}）`);
      const reconciled = await reconcileDiverged(destination, run, { registeredWorks: registered, source: work.folderPath });
      if (!reconciled.ok) return { ok: false, detail: reconciled.detail };
      if (reconciled.kept) onKept(reconciled.kept);
      copied = await copy();
      result = await setUpAndPush(work, destination, setUp);
    }
    return { ...result, skippedLocked: copied.skippedLocked };
  } finally {
    await rememberCopied(destination, work.folderPath, touches, run);
  }
}

/** 鍵を覚えさせてから取り寄せる。通らなければ `gh` で取り寄せる。失敗したら途中のフォルダーを消す */
export async function cloneWithCredential(
  token: string | undefined,
  url: string,
  destination: string
): Promise<{ ok: true } | { ok: false; detail: string }> {
  // **宛先が既にあれば取り寄せない。** 失敗のあとの後始末で宛先を消すので、作者が選んだ
  // 既存のフォルダーを丸ごと消さないよう、消してよいのは**この関数が自分で作ったとき
  // だけ**にする（先に無いことを確かめる）
  if (await exists(destination)) {
    return {
      ok: false,
      detail: `「${destination}」はすでに存在します。中身を失わないため、ダウンロードしませんでした。`,
    };
  }
  /*
    **鍵を渡すなら、送り先は github.com に限る**（セキュリティ点検 2026-11-21）。確かめた持ち主と
    名前から組み直した URL を使う。鍵を持たない取り寄せ（試験の手元のリポジトリ）はそのまま通す
  */
  let source = url;
  if (token) {
    const ref = githubComRepoRef(url);
    if (!ref) {
      return {
        ok: false,
        detail: "送り先が github.com のリポジトリではないため、GitHub の認証情報を送信せずに中止しました。",
      };
    }
    source = cloneUrlOf(ref);
  }
  const parent = path.dirname(destination);
  await vscode.workspace.fs.createDirectory(path.toUri(parent));
  // `git credential approve` の作業ディレクトリは、あるフォルダーでなければならない
  if (token) await rememberGithubCredential(token, source, parent);

  let result = await cloneRepository(source, destination);
  // 保管の仕組みが無い環境では、鍵が効かず認証で断られる。gh が使えるなら回す
  if (!result.ok && result.needsAuth && (await ghAvailable())) {
    result = await cloneWithGh(source, destination);
  }
  if (result.ok) return { ok: true };
  // **途中のフォルダーを残さない。** 残ると次の回が「すでに存在します」で止まる
  // （取り寄せる前にこのフォルダーが無かったことは、呼び出し側が確かめてある）
  try {
    await vscode.workspace.fs.delete(path.toUri(destination), {
      recursive: true,
      useTrash: false,
    });
  } catch {
    // 無ければ消すものも無い
  }
  return { ok: false, detail: result.detail ?? "理由は不明です" };
}

/** 別の機械で渡した編集用リポジトリを、この機械へ取り寄せる */
async function cloneEditingRepository(
  url: string,
  destination: string
): Promise<{ ok: true } | { ok: false; detail: string }> {
  const token = (await acquireGithubToken(false)) ?? (await ensureGithubAuthToken());
  return cloneWithCredential(token, url, destination);
}

/** 送り返しで範囲を飛ばしたときの知らせ */
export function skippedLockedMessage(skipped: readonly string[]): string {
  return `${describeLockRange([...skipped])}は編集者が校閲中のため送信していません。`;
}

/** 置き場所を聞く。**作品フォルダーの中には置かせない**（入れ子のリポジトリになる） */
export async function chooseDestination(
  work: WorkEntry,
  works: readonly WorkEntry[] = [work]
): Promise<string | undefined> {
  // **既定の場所を明示する**（設計書6.97.6）。渡さないとVS Codeは
  // 「最後に使った場所」を開く。見出しで「書庫の外を勧めます」と書いておいて、
  // 窓が作品フォルダーの中で開くのでは案内になっていない。
  //
  // **渡すのはこの作品だけ。** `shareWithEditor` は登録簿を受け取らないので、
  // ほかの作品の場所は見ていない。この作品の書庫の1つ上が既定になる
  const parentPath = await pickNewFolderParent({
    purpose: "編集用フォルダーの保存先を選択（書庫の外をおすすめします）",
    openLabel: "ここに置く",
    works: [work],
  });
  if (!parentPath) return undefined;

  const name = await askText({
    title: "編集用フォルダーの名前",
    prompt: "編集者へ渡すフォルダーの名前",
    value: editingFolderName(work.title),
    ignoreFocusOut: true,
    validateInput: (value) => {
      const trimmed = value.trim();
      if (trimmed.length === 0) return "名前を入力してください";
      if (/[/\\:*?"<>|]/.test(trimmed)) {
        return "フォルダー名に使えない文字が含まれています";
      }
      return null;
    },
  });
  if (!name) return undefined;

  const destination = path.join(parentPath, name.trim());

  // 作品フォルダーの中へ置くと、書庫のリポジトリに入れ子で入ってしまう。
  // **判定は `isNestedLocation` に任せる**——以前はここで独自に比べており、
  // 大文字小文字の違いを見ていなかった（置き場は作者がダイアログで選ぶので、
  // 登録時の `work.folderPath` と綴りだけが違う道になりうる）
  const problem = editingPlaceProblem(destination, [
    work.folderPath,
    ...works.map((one) => one.folderPath),
  ]);
  if (problem === "insideWork") {
    void vscode.window.showErrorMessage(
      "作品フォルダーの中には保存できません。リポジトリが入れ子になり、" +
        "書庫の記録に混ざります。別の場所を選んでください。"
    );
    return undefined;
  }
  if (problem === "containsWork") {
    void vscode.window.showErrorMessage(
      "作品を含むフォルダー（書庫そのものなど）は、編集用フォルダーにできません。" +
        "別の場所を選んでください。"
    );
    return undefined;
  }
  // **すでにある場所は断る。** 取り寄せの失敗の後始末や、合わせ直しが、作者の既存の
  // フォルダーの中身を消しうる。新しい名前の場所だけを使う
  if (await exists(destination)) {
    void vscode.window.showErrorMessage(
      `「${destination}」はすでに存在します。中身を失わないため、使えません。` +
        "まだ使っていない名前を指定してください。"
    );
    return undefined;
  }
  return destination;
}

/**
 * 本文・設定・提案を編集用フォルダーへ写す。
 *
 * **本文と設定は消してから写す。** 作品側で消した話が編集用に残り続けると、
 * 編集部は無い話を校閲することになる。
 *
 * 外へ出してあるのは試験のため（`shareWithEditor.test.ts`）。渡すかどうかの
 * 確認は `shareWithEditor` が持つので、外の呼び出し口としては使わない。
 */
export async function copyForEditor(
  paths: ReturnType<typeof workPaths>,
  destination: string,
  manuscriptDir: string | undefined,
  settingsDir: string | undefined,
  /** 写しから何かを消す直前に呼ぶ。投げれば、消さずに止まる */
  beforeReplace?: (touches: Touches) => Promise<void>
): Promise<{ skippedLocked: string[] }> {
  // **写しに触る前に、写す側を全部読めるか確かめる。** 下は「先に消してから写す」ので、途中で読めないと
  // 話が消えた写しを編集者へ送ってしまう
  const inspected = await inspectSource(paths);
  await vscode.workspace.fs.createDirectory(path.toUri(destination));

  /*
    **台帳（提案・鍵）は最初に混ぜる。** 鍵は両方向に流す——作者が解除した行を
    編集部へ届けるためで、編集部の側の鍵が作者へ届くのは取り込みの側。
    混ぜたあとの編集用フォルダーの鍵を見て、**編集部が校閲中の話は消さず・写さない**
    （校閲中に作者の版で上書きすると、編集部の読んでいる本文が足元から変わる）。
  */
  const ledgers: { relative: string; incoming: string }[] = [];
  for (const relative of [PROPOSAL_RELATIVE, LOCK_RELATIVE]) {
    ledgers.push({ relative, incoming: await readTextIfAny(path.join(paths.root, relative)) });
    // 写しの側も、書き始める前に読めると確かめる（1本目だけ書いて止まらないように）
    await readTextIfAny(path.join(destination, relative));
  }
  for (const { relative, incoming } of ledgers) {
    await mergeProposalsInto(path.join(destination, relative), incoming);
  }
  const locked = await editorLockedPaths(destination);
  // 校閲中かの見分け（綴りの大小を問わない突き合わせ）は core の決まり（モバイル版と同じ）
  const isLocked = (relative: string): boolean => isLockedFile(locked, relative);
  /** 実際に飛ばした話（作品の綴りのまま）。鍵があっても何もしなかったものは載せない */
  const skipped = new Map<string, string>();
  const skip = (relative: string): void => {
    skipped.set(normalizeFile(relative), manifestKey(relative));
  };
  /** この置き換え対象のフォルダーの中に、校閲中の話があるか */
  const hasLockedUnder = (name: string): boolean => lockedUnder(locked, name);

  /*
    **本文の場所は、走査と同じ決め方で決める**（`resolveManuscriptDir`）。
    以前は本文フォルダーを決め打ちで写していたため、`manuscriptDir: 本文` の
    まま原稿を直下に置いた作品では、空の `本文/` を写すだけで**本文が1つも
    渡らなかった**（「現代ダンジョンのインフラ担当」）。走査と別の決め方を
    持つと、作者の一覧に出る話と編集部へ渡る話が食い違う。
  */
  const { manuscriptAtRoot, rootCopies } = inspected;

  const settingsName = settingsDir ?? path.basename(paths.settings);
  const replaced = replacedDirectories(
    manuscriptDir ?? path.basename(paths.manuscript),
    settingsName
  );
  const sources = new Map([
    [path.basename(paths.manuscript), paths.manuscript],
    [path.basename(paths.settings), paths.settings],
  ]);

  // 前回の目録に載っていて、今回は直下から写さないもの（2 で消す）
  const previousManifest = await readShareManifest(destination);
  // 消すもの・校閲中で残すものの分け方は core の決まり（モバイル版と同じ）。
  // 2つは別のファイルなので、分けて回しても消す・確かめる結果は変わらない
  const previousPlan = splitPreviousManifest(previousManifest, rootCopies, locked);

  if (beforeReplace) {
    // 下の 1〜3 と `SHARED_FILES` の写しが、消す・置き換える物と同じ範囲。Mac の git は濁点を合わせた形で返す
    const keyOf = (relative: string): string => normalizeFile(relative).normalize("NFC");
    const folders = replaced
      .map((name) => path.join(destination, name))
      .filter((target) => !sameLocation(target, destination))
      .map((target) => `${keyOf(path.relative(destination, target))}/`);
    const files = new Set([...previousPlan.remove, ...rootCopies].map(keyOf));
    for (const relative of SHARED_FILES) {
      if (await exists(path.join(paths.root, relative))) files.add(keyOf(relative));
    }
    await beforeReplace((relative) => {
      const key = keyOf(relative);
      if (isLocked(relative)) return false;
      if (files.has(key) || folders.some((one) => key.startsWith(one))) return true;
      // ファイルとフォルダーが入れ替わっていると、写しは名前ごと置き換える
      return folders.includes(`${key}/`) || [...files].some((one) => key.startsWith(`${one}/`));
    });
  }

  // 1. 置き換えるフォルダーを、編集用の側から先に消す
  for (const name of replaced) {
    const target = path.join(destination, name);
    // **編集用フォルダーそのものは消さない。** `manuscriptDir: "."` の作品だと
    // 名前が「.」になり、消すと `.git` ごと編集用リポジトリが無くなる
    if (sameLocation(target, destination)) continue;
    if (!(await exists(target))) continue;
    if (hasLockedUnder(name)) {
      // 範囲があるときは、校閲中でない話だけを消す（校閲中の話は残す）
      for (const file of await walkFiles(target)) {
        if (isLocked(`${manifestKey(name)}/${file}`)) {
          skip(`${manifestKey(name)}/${file}`);
          continue;
        }
        await vscode.workspace.fs.delete(path.toUri(path.join(target, ...file.split("/"))), {
          useTrash: false,
        });
      }
      continue;
    }
    await vscode.workspace.fs.delete(path.toUri(target), {
      recursive: true,
      useTrash: false,
    });
  }

  // 2. 前回この機能が直下へ写した原稿のうち、今回は写さないものを消す。
  // 作品側で消した話・本文フォルダーへ移した話が残ると、編集部は無い話を
  // 校閲することになる。
  //
  // **消すのは控えに載っているものだけ。** 編集用の直下を「原稿に見える
  // 名前」で選んで消すと、作者が既存のフォルダーを渡し先に選んでいたとき、
  // そこにあった無関係の .txt/.md まで消える。控えが無い（初回・控えが
  // 読めない）ときは、直下からは何も消さない
  // 校閲中の話は、作者の側で消えていても消さない
  for (const previous of previousPlan.lockedKept) {
    if (await exists(path.join(destination, ...previous.split("/")))) skip(previous);
  }
  for (const previous of previousPlan.remove) {
    const target = path.join(destination, ...previous.split("/"));
    if (!(await exists(target))) continue;
    await vscode.workspace.fs.delete(path.toUri(target), { useTrash: false });
  }

  // 3. 写す
  for (const name of replaced) {
    const source = sources.get(name) ?? path.join(paths.root, name);
    const target = path.join(destination, name);
    if (sameLocation(target, destination)) continue;
    // **直下で書く作品の本文フォルダーは写さない。** 中に原稿が無い
    // （だから直下と決まった）ので、写しても空のフォルダーが行くだけ
    if (manuscriptAtRoot && sameLocation(source, paths.manuscript)) continue;
    // 有無は**消す前に確かめた答え**を使う。ここで調べ直して「無い」と出ると、消したまま送る
    if (!inspected.present.has(source)) continue;
    if (hasLockedUnder(name)) {
      // 範囲があるときは、本文を1件ずつ写す（校閲中の話は写さない）
      for (const file of await walkFiles(source)) {
        if (isLocked(`${manifestKey(name)}/${file}`)) {
          skip(`${manifestKey(name)}/${file}`);
          continue;
        }
        const to = path.join(target, ...file.split("/"));
        await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(to)));
        await vscode.workspace.fs.copy(
          path.toUri(path.join(source, ...file.split("/"))),
          path.toUri(to),
          { overwrite: true }
        );
      }
      await removeRecoveryDirectories(target);
      continue;
    }
    await vscode.workspace.fs.copy(
      path.toUri(source),
      path.toUri(target),
      { overwrite: true }
    );
    await removeRecoveryDirectories(target);
  }

  // 直下で書く作品は、原稿を1つずつ同じ相対位置へ写す。**作品の根を
  // まるごと写さない**——キャッシュ・ログ・書庫の `.git` まで付いていく。
  // 編集部の側も `config.json` は同じ（`manuscriptDir: 本文`）で、本文
  // フォルダーが無いので同じ決め方で直下を歩き、同じ話が見える
  for (const relative of rootCopies) {
    if (isLocked(relative)) {
      skip(relative);
      continue;
    }
    const target = path.join(destination, relative);
    await vscode.workspace.fs.createDirectory(
      path.toUri(path.dirname(target))
    );
    await vscode.workspace.fs.copy(
      path.toUri(path.join(paths.root, relative)),
      path.toUri(target),
      { overwrite: true }
    );
  }
  await assertCopied(inspected.stories, destination, isLocked);
  // **写し終えてから控える。** 途中で失敗したときに「写した」と控えると、
  // 次の回に写っていないものを消しにいく（存在を確かめるので害は無いが、
  // 控えと実物がずれる）
  // 校閲中で残した話も控えに残す（鍵が解けたあとの送り直しで、作者の側で消えていれば消すため）
  await writeShareManifest(
    destination,
    nextShareManifest(rootCopies, previousManifest, locked)
  );

  for (const relative of SHARED_FILES) {
    const source = path.join(paths.root, relative);
    if (!(await exists(source))) continue;
    const target = path.join(destination, relative);
    await vscode.workspace.fs.createDirectory(
      path.toUri(path.dirname(target))
    );
    await vscode.workspace.fs.copy(
      path.toUri(source),
      path.toUri(target),
      { overwrite: true }
    );
  }

  // 提案と鍵の台帳は、冒頭で混ぜてある（承認・却下は作者が書くので、置き換えると
  // 編集部の提案が消える）
  return { skippedLocked: [...skipped.values()] };
}

/** 鍵の台帳の、作品フォルダーからの相対パス */
const LOCK_RELATIVE = path.join(".aiwriter", "locks", "locks.jsonl");
/** 編集履歴の、作品フォルダーからの相対パス（編集者の行を作者の側へ取り込む。設計書5.7.5.9） */
const HISTORY_RELATIVE = path.join(".aiwriter", HISTORY_DIRECTORY, HISTORY_FILE);

/**
 * 編集用フォルダーの鍵の台帳から、**編集部が押さえているファイル**を取り出す
 * （`normalizeFile` の形。取り出し方は core の `editorLockedFiles`）。
 */
export async function editorLockedPaths(folder: string): Promise<Set<string>> {
  return editorLockedFiles(await readTextIfAny(path.join(folder, LOCK_RELATIVE)));
}

/** 写す側の下調べ（`copyForEditor`。写しに触る前に終える） */
interface SourceInspection {
  /** 在ると確かめた、置き換え対象のフォルダー（本文・設定）の絶対パス */
  present: Set<string>;
  manuscriptAtRoot: boolean;
  /** 作品の直下から写す原稿（根からの相対パス） */
  rootCopies: string[];
  /** 編集者へ渡る話の全部（作品の根からの相対。`/` 区切り） */
  stories: string[];
}

/**
 * 写す側の一覧と有無を、**消す前に**全部確かめる。1つでも読めない・本文が1話も無いなら投げる。
 */
async function inspectSource(paths: ReturnType<typeof workPaths>): Promise<SourceInspection> {
  const present = new Set<string>();
  const inFolder = new Map<string, string[]>();
  for (const folder of [paths.manuscript, paths.settings]) {
    // 本文か設定のフォルダーを作品の根にした形（「.」）では、根ごとは歩かない（`.git` や書庫の中まで入る）
    if (sameLocation(folder, paths.root) || !(await exists(folder))) continue;
    present.add(folder);
    inFolder.set(folder, await walkFiles(folder));
  }
  const manuscriptAtRoot = sameLocation(await resolveManuscriptDir(paths), paths.root);
  const accept = acceptManuscriptEntry(paths.settings, paths.root);
  const inside = (inFolder.get(paths.manuscript) ?? [])
    .filter((file) => !file.split("/").some((part) => part.startsWith(".")))
    .map((file) => path.join(paths.manuscript, ...file.split("/")))
    .filter((full) => accept(path.basename(full), "file", full));
  // 置き場の決め方は、一覧を読めないと「本文フォルダーは空」と読む。中に話があるのに直下と決まったら、
  // 読みが揺れている。そのまま進むと本文フォルダーを写しから消す
  if (manuscriptAtRoot && inside.length > 0 && !sameLocation(paths.manuscript, paths.root)) {
    throw unreadable(paths.manuscript, "本文の保存先を決められませんでした");
  }
  const rootCopies = manuscriptAtRoot ? await listRootManuscripts(paths.root, paths.settings) : [];
  const stories = manuscriptAtRoot
    ? rootCopies.map(manifestKey)
    : inside.map((full) => manifestKey(path.relative(paths.root, full)));
  if (stories.length === 0) {
    throw new Error("この作品には本文が1話もないため、編集者へ渡していません。編集者用のコピーは前のままです。");
  }
  return { present, manuscriptAtRoot, rootCopies, stories };
}

/**
 * 写し終えた写しに、渡すはずの話が全部あるか。足りなければ投げて、記録も送信もさせない
 * （校閲中で写さなかった話は数えない）
 */
async function assertCopied(
  stories: readonly string[],
  destination: string,
  isLocked: (relative: string) => boolean
): Promise<void> {
  for (const story of stories) {
    if (isLocked(story)) continue;
    if (await exists(path.join(destination, ...story.split("/")))) continue;
    throw new Error(
      `編集者用のコピーの話が、作品と一致していません（${story}）。編集者へは送信していません。もう一度お試しください。`
    );
  }
}

/** フォルダーの中のファイルを、フォルダーからの相対（`/` 区切り）で並べる。**読めないフォルダーがあれば投げる** */
async function walkFiles(root: string, prefix = ""): Promise<string[]> {
  const folder = path.join(root, ...(prefix ? prefix.split("/") : []));
  let entries: Array<[string, vscode.FileType]>;
  try {
    entries = await vscode.workspace.fs.readDirectory(path.toUri(folder));
  } catch (error) {
    throw unreadable(folder, error);
  }
  const files: string[] = [];
  for (const [name, type] of entries) {
    const relative = prefix ? `${prefix}/${name}` : name;
    if (type === vscode.FileType.Directory) {
      files.push(...(await walkFiles(root, relative)));
    } else if (type === vscode.FileType.File) {
      files.push(relative);
    }
  }
  return files;
}

/**
 * 直下へ写した原稿の控え（編集用フォルダーの中に置く）。
 *
 * 送り直すときに消してよいのは「前回この機能が写したもの」だけである。
 * それを知る手段がこの控えしか無い。
 */
// MCP サーバーが「編集用の写し」の印として読む（名前は1か所で持つ。core の `EDITOR_SHARE_MANIFEST_PATH`）
const SHARE_MANIFEST_RELATIVE = path.join(...EDITOR_SHARE_MANIFEST_PATH.split("/"));

/**
 * 前回の控えを読む。**無い・読めない・形が違うときは空**（何も消さない側へ倒す。
 * 読み方は core の `parseShareManifest`）。
 */
async function readShareManifest(destination: string): Promise<string[]> {
  return parseShareManifest(
    await readTextIfAny(path.join(destination, SHARE_MANIFEST_RELATIVE))
  );
}

async function writeShareManifest(
  destination: string,
  files: readonly string[]
): Promise<void> {
  const target = path.join(destination, SHARE_MANIFEST_RELATIVE);
  await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
  // **場所を覚えるだけの控えである**（`writePointer` と同じ考え方）。失っても
  // 次の回に直下を消さないだけで、原稿は壊れない
  await vscode.workspace.fs.writeFile(
    path.toUri(target),
    new TextEncoder().encode(shareManifestText(files))
  );
}

function sameLocation(a: string, b: string): boolean {
  return path.normalizeForComparison(a) === path.normalizeForComparison(b);
}

/**
 * 作品の根から歩いたときに、原稿として拾うファイルを並べる（根からの相対パス）。
 *
 * **選び方は走査と同じ部品を使う**（`acceptManuscriptEntry`・
 * `isKnownNonManuscript`、深さは `MANUSCRIPT_TREE_DEPTH`、`.` で始まる名前は
 * 飛ばす）。ここで別の選び方をすると、作者の一覧に出る話と編集部へ渡る話が
 * 食い違う。README・LICENSE・AIへの指示書・設定フォルダー・`.aiwriter` は
 * 入らない。
 *
 * 中身は読まない（写すのは `copy` に任せ、バイトをそのまま運ぶ）。
 */
async function listRootManuscripts(
  root: string,
  settings: string
): Promise<string[]> {
  const accept = acceptManuscriptEntry(settings, root);
  const result: string[] = [];
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > MANUSCRIPT_TREE_DEPTH) return;
    let entries: Array<[string, vscode.FileType]>;
    try {
      entries = await vscode.workspace.fs.readDirectory(path.toUri(current));
    } catch (error) {
      // 一括読み（`readTextTree`）は読めないフォルダーを飛ばすが、ここで飛ばすとその章が抜けたまま渡る
      throw unreadable(current, error);
    }
    for (const [name, type] of entries) {
      if (name.startsWith(".")) continue;
      const full = path.join(current, name);
      if (type === vscode.FileType.Directory) {
        if (!accept(name, "directory", full)) continue;
        await walk(full, depth + 1);
      } else if (type === vscode.FileType.File) {
        if (!accept(name, "file", full)) continue;
        if (isKnownNonManuscript(full, root, settings)) continue;
        result.push(path.relative(root, full));
      }
    }
  };
  await walk(root, 0);
  return result;
}

/**
 * 写した中から、回復用の退避（`.novelai-recovery`）を消す。
 *
 * **写す前に除けない。** `vscode.workspace.fs.copy` はフォルダーをまるごと
 * 写す口しか持たず、除外を渡せない。1件ずつ写す形に書き直すと本文の写しが
 * 遅くなるうえ、写し漏れの道が増える。**写してから消す。**
 *
 * 退避は元のファイルと同じ階層に作られる（`atomicWrite.ts` の
 * `recoveryDirectoryFor`）。本文の下にも設定の下にもでき、深さが決まらない
 * ので、写した先をたどって名前で消す。
 *
 * 渡す先は編集部の手元である。**直す前の版が5世代ぶん一緒に行くと、
 * 編集部はどれが今の原稿か分からない**（`.gitignore` があるのでgitには
 * 乗らないが、フォルダーごと手渡すと付いていく）。
 */
async function removeRecoveryDirectories(target: string): Promise<void> {
  let entries: Array<[string, vscode.FileType]>;
  try {
    entries = await vscode.workspace.fs.readDirectory(path.toUri(target));
  } catch {
    // 読めないのは、そもそも写せていないということ。写しの失敗は
    // 呼び出し側（copy）が投げるので、ここでは黙って戻る
    return;
  }
  for (const [name, type] of entries) {
    if (type !== vscode.FileType.Directory) continue;
    const child = path.join(target, name);
    if (isRecoveryDirectoryName(name)) {
      await vscode.workspace.fs.delete(path.toUri(child), {
        recursive: true,
        useTrash: false,
      });
      continue;
    }
    await removeRecoveryDirectories(child);
  }
}

/** 提案ファイルへ、相手の行だけを足す */
async function mergeProposalsInto(
  targetPath: string,
  incoming: string
): Promise<number> {
  const existing = await readTextIfAny(targetPath);
  const merged = mergeProposalJsonl(existing, incoming);
  if (merged.text.length === 0) return 0;
  if (merged.added === 0 && merged.text === existing) return 0;
  await vscode.workspace.fs.createDirectory(
    path.toUri(path.dirname(targetPath))
  );
  await vscode.workspace.fs.writeFile(
    path.toUri(targetPath),
    new TextEncoder().encode(merged.text)
  );
  return merged.added;
}

/**
 * うまくいったときの**結末**。2つに分かれる（0.74.12。2026-10-28 に作り替え）。
 *
 * **`ok` だけでは足りない。** かつては結末が1つで、受け取る側は必ず
 * 「GitHubのSettings→Collaboratorsから編集部を招いてください」＋
 * ［GitHubで開く］を出していた。送っていないときにも招けと言い、
 * ボタンは押しても何も起きない（作者の実機報告、2026-09-21）。
 *
 * - `pushed`  … GitHubへ送るところまで通った
 * - `noRoute` … フォルダーは用意したが、送る道（VS Code の GitHub アカウント、
 *               `gh`）がどちらも使えないので送っていない
 */
export type ShareOutcome = "pushed" | "noRoute";

export interface PushOutcome {
  ok: boolean;
  detail: string;
  /** うまくいったとき（`ok`）の結末。失敗のときは無い */
  outcome?: ShareOutcome;
  repositoryUrl?: string;
  /** 送り先の持ち主とリポジトリ名（招待に使う） */
  ref?: GithubRepoRef;
  /** VS Code のアカウントでリポジトリを作ったか（招待のトークンがある道） */
  viaAccount?: boolean;
  /** 編集部が校閲中のため、送らなかった話（作品からの相対パス） */
  skippedLocked?: string[];
  /**
   * GitHub に送れない大きさのファイルがあるので、記録の前に止めた（設計書5.5.21）。
   * **送り直しの合わせ直しへ回さない**——未記録の写しのまま `reset --hard` を走らせないため
   */
  tooLarge?: boolean;
  /**
   * こちらの守りで、記録の前に止めた（読めない・まとめて消えた形。設計書5.5.22）。`tooLarge` と同じく、
   * 送り直しの合わせ直しへ回さない
   */
  stopped?: boolean;
}

/**
 * `setUpAndPush` が外から差し替えられるもの。**試験のためだけにある。**
 *
 * 製品の呼び出しは何も渡さない（既定が本物である）。
 */
export interface SetUpAndPushDeps {
  run?: GitCommandRunner;
  /** GitHub CLI が使えるか */
  ghAvailable?: () => Promise<boolean>;
  /** VS Code の GitHub アカウントのトークン。取れなければ `undefined` */
  getToken?: () => Promise<string | undefined>;
  /** VS Code のアカウントで、空いている名前を探しながら非公開リポジトリを作る */
  createViaAccount?: typeof createGithubRepositoryWithFreeName;
  /** gh で作る（送り先の登録も gh が行う） */
  createViaGh?: (
    cwd: string,
    baseName: string,
    description: string
  ) => Promise<{ ok: boolean; name?: string; detail?: string }>;
  /** gh で作ったリポジトリが非公開か。確かめられなければ `undefined` */
  ghIsPrivate?: (cwd: string, name: string) => Promise<boolean | undefined>;
  /** git の保管場所へ鍵を覚えさせる */
  rememberCredential?: typeof rememberGithubCredential;
  /**
   * `false` なら、リポジトリが無いときも作らずに失敗で返す（自動の送り返し用）。
   * 既定は `true`
   */
  allowCreate?: boolean;
  /** 記録の題 */
  message?: string;
  /** 作者が押した道か。写しから話がまとめて消える形のとき、止めずに訊く */
  askDeletion?: boolean;
  /**
   * リポジトリを作り、**非公開と確かめた直後**に呼ぶ。送り先を同期される場所へ覚えさせる
   * （送信が止まっても、別の機械や次の回が2つ目のリポジトリを作らないため）
   */
  onCreated?: (info: { cloneUrl: string }) => Promise<void>;
}

/** gh の道で、作ったリポジトリが非公開かを読む */
async function ghRepositoryIsPrivate(
  cwd: string,
  name: string
): Promise<boolean | undefined> {
  const result = await runCommand(
    "gh",
    ["repo", "view", name, "--json", "isPrivate", "--jq", ".isPrivate"],
    cwd,
    30_000
  );
  if (result.code !== 0) return undefined;
  const text = result.stdout.trim();
  if (text === "true") return true;
  if (text === "false") return false;
  return undefined;
}

/**
 * `gh` がサインインに使っている鍵を借りる（招待の口を叩くため）。
 * `gh` が無い・サインインしていなければ `undefined`
 */
async function ghAuthToken(): Promise<string | undefined> {
  if (!(await ghAvailable())) return undefined;
  const result = await runCommand("gh", ["auth", "token"], undefined, 15_000);
  if (result.code !== 0) return undefined;
  const token = result.stdout.trim();
  return token.length > 0 ? token : undefined;
}

/**
 * 編集用フォルダーをGitリポジトリにして送る。
 *
 * 初回は非公開のリポジトリを作る。**VS Code の GitHub アカウントの道を先**に試し、
 * 使えなければ `gh`。2回目以降は記録して送るだけ。
 *
 * **非公開で作られたと確かめてから送る**（`isPrivate === true`）。公開リポジトリへ
 * 原稿が出る事故を防ぐ唯一の防波堤である。確かめられなければ送らず、送り先の登録を
 * 外す（残すと、次の送信が確かめなしで通ってしまう）。
 *
 * 外へ出してあるのは試験のため（`shareWithEditor.test.ts`）。
 */
export async function setUpAndPush(
  work: WorkEntry,
  destination: string,
  deps: SetUpAndPushDeps = {}
): Promise<PushOutcome> {
  const run = deps.run ?? runGit;
  const hasGh = deps.ghAvailable ?? ghAvailable;
  const getToken = deps.getToken ?? ensureGithubAuthToken;
  const createViaAccount = deps.createViaAccount ?? createGithubRepositoryWithFreeName;
  const createViaGh =
    deps.createViaGh ??
    ((cwd, baseName, description) =>
      ghCreateRepositoryWithFreeName(cwd, baseName, description));
  const ghIsPrivate = deps.ghIsPrivate ?? ghRepositoryIsPrivate;
  const remember = deps.rememberCredential ?? rememberGithubCredential;

  const isRepo = await exists(path.join(destination, ".git"));
  if (!isRepo) {
    const initialized = await initRepository(destination, run);
    if (!initialized.ok) {
      return { ok: false, detail: initialized.detail ?? "リポジトリを作れませんでした" };
    }
  }

  /*
    **GitHub に送れない大きさのファイルがあれば記録しない**（設計書5.5.21）。写しは拡張機能が
    作るので、［.gitignore に足す］は出さない（足す先が写しの .gitignore になり、作品の側の
    ファイルは残る）。印（`tooLarge`）を付けて返し、送り直しの合わせ直しへ回さない
  */
  const large = await findLargeFilesToRecord(destination, run);
  if (large.files.length > 0) {
    useLogFile(work.folderPath);
    logFailure("編集部へ渡す記録：GitHub に送れない大きさのファイルがあるので記録しなかった", {
      作品: work.title,
      編集用フォルダー: destination,
      ファイル: large.files.map((one) => `${one.path}（${one.size}バイト）`).join("、"),
    });
    return { ok: false, detail: describeTooLargeToRecord(large.files), tooLarge: true };
  }

  const message = deps.message ?? `${work.title} を編集部へ渡す`;
  // 変えるものが無いのは失敗ではない。**判定は `commitAll` が持っている**
  // （gitの文言は環境の言語で変わるので、ここで正規表現を書かない）
  // 写しから話がまとめて消える形なら、作者が押した道では訊き、採否の自動の送り返しでは止めて知らせる（設計書5.5.22）
  const committed = deps.askDeletion
    ? await commitAllAsking(destination, message, run, "send", { acceptMarkers: true, place: "share" })
    : await commitAll(destination, message, run, { acceptMarkers: true });
  if (!committed.ok) {
    return {
      ok: false,
      detail: indexLockedText(committed.detail) ?? committed.detail ?? "記録できませんでした",
      ...(committed.stopped ? { stopped: true } : {}),
    };
  }

  if (!(await hasCommits(destination, run))) {
    return { ok: false, detail: "記録が1つも作られませんでした" };
  }

  const branch = await currentBranch(destination, run);

  let viaAccount = false;
  if (!(await hasOrigin(destination, run))) {
    if (deps.allowCreate === false) {
      return {
        ok: false,
        detail:
          "送り先のリポジトリがまだありません（先に「編集者へ受け渡し」を実行してください）",
      };
    }
    const baseName = editingRepositoryBaseName(work.title);
    const description = repositoryDescription(`${work.title}（編集者へ渡す用）`);

    const token = await getToken();
    if (token) {
      const created = await createViaAccount(token, baseName, description);
      if (!created.ok || !created.cloneUrl) {
        return { ok: false, detail: created.detail ?? "GitHubに作れませんでした" };
      }
      const createdName = created.name ?? baseName;
      const added = await addRemote(destination, created.cloneUrl, run);
      if (!added.ok) {
        return { ok: false, detail: added.detail ?? "送り先を登録できませんでした" };
      }
      // **鍵を git 側にも覚えさせる**（設計書5.5.12）。作るのは API、送るのは
      // 別プロセスの git なので、しないと送信でまた聞かれる
      await remember(token, created.cloneUrl, destination);
      if (created.isPrivate !== true) {
        // 送り先を外す。残すと、次の送信が非公開の確かめなしで通ってしまう
        await run(["remote", "remove", "origin"], destination, 15_000);
        return {
          ok: false,
          detail:
            `リポジトリ ${createdName} が非公開で作成されたことを確認できなかったため、` +
            "送信を中止しました。GitHubの画面で非公開になっているかを確認してください。",
        };
      }
      viaAccount = true;
      logStep(`編集用リポジトリを作成（VS Codeアカウント）: ${createdName}（private）`);
      await deps.onCreated?.({ cloneUrl: created.cloneUrl });
    } else if (await hasGh()) {
      const created = await createViaGh(destination, baseName, description);
      if (!created.ok) {
        return { ok: false, detail: created.detail ?? "GitHubに作れませんでした" };
      }
      const createdName = created.name ?? baseName;
      const isPrivate = await ghIsPrivate(destination, createdName);
      if (isPrivate !== true) {
        await run(["remote", "remove", "origin"], destination, 15_000);
        return {
          ok: false,
          detail:
            `リポジトリ ${createdName} が非公開で作成されたことを確認できなかったため、` +
            "送信を中止しました。GitHubの画面で非公開になっているかを確認してください。",
        };
      }
      logStep(`編集用リポジトリを作成（gh）: ${createdName}（private）`);
      const createdUrl = await remoteUrl(destination, run);
      const createdRef = createdUrl ? parseGithubRepoRef(createdUrl) : undefined;
      if (createdRef) await deps.onCreated?.({ cloneUrl: cloneUrlOf(createdRef) });
    } else {
      // フォルダーはできている。**送れていないことを、そう名乗る**
      return { ok: true, detail: "", outcome: "noRoute" };
    }
  }

  // 送る直前の関所（設計書5.5.22）。前の回に記録だけ済んで送れていない分も、ここで見る。
  // 初めて送るときは、向こうにまだ何も無いので見ない（比べる相手が無く、「確かめられない」で止まってしまう）
  const upstream = await run(["rev-parse", "-q", "--verify", "@{upstream}^{commit}"], destination, 15_000);
  if (upstream.code === 0) {
    const stopped = await checkDeletionBeforeSend(destination, run, deps.askDeletion === true, "share");
    if (stopped) return { ok: false, detail: stopped.reason, stopped: true };
  }
  const pushed = await pushSetUpstream(destination, branch, run);
  if (!pushed.ok) {
    return { ok: false, detail: pushed.detail ?? "送信できませんでした" };
  }
  await forgetSentDeletions(destination, run);
  const url = await remoteUrl(destination, run);
  return {
    ok: true,
    detail: "",
    outcome: "pushed",
    repositoryUrl: url,
    ref: url ? parseGithubRepoRef(url) : undefined,
    viaAccount,
  };
}

/** 渡し終わったときに出す知らせ */
export interface ShareNotice {
  message: string;
  /** 押せるボタン。並びのまま出す */
  actions: string[];
  /** ［リンクを写す］で写すリンク（招待したときだけ） */
  link?: string;
}

/**
 * 結末ごとの知らせを組む。
 *
 * **［GitHubで開く］は、送れたときだけ出す。** 送っていないのに出すと、
 * 押しても何も起きないボタンになる（開く先が無い）。
 *
 * 外へ出してあるのは試験のため。文言を写して測ると、直したときに
 * テストだけが古くなる。
 */
export function shareNoticeFor(
  outcome: ShareOutcome,
  workTitle: string,
  invite: InviteNotice = { kind: "none" }
): ShareNotice {
  if (outcome === "noRoute") {
    return {
      message:
        `「${workTitle}」は、まだ編集者へ送信していません。GitHub へのサインインが完了していないためです` +
        "（VS Code の GitHub アカウントか `gh`（GitHub CLI）が必要です）。" +
        `［${SIGN_IN_ACTION}］を押すと、サインインしてからもう一度渡します。編集用フォルダーは用意してあります。`,
      actions: [SIGN_IN_ACTION, "閉じる"],
    };
  }
  switch (invite.kind) {
    case "invited":
      return {
        message:
          `「${workTitle}」を編集者へ渡し、${invite.login}さんを招待しました。` +
          `招待のリンク：${invite.link}`,
        actions: ["リンクを写す", "GitHubで開く", "閉じる"],
        link: invite.link,
      };
    case "already":
      return {
        message:
          `「${workTitle}」を編集者へ渡しました。` +
          `${invite.login}さんはすでに共同編集者です。`,
        actions: ["GitHubで開く", "閉じる"],
      };
    case "failed":
      return {
        message:
          `「${workTitle}」を編集者へ渡しました。ただし招待はできませんでした` +
          `（${invite.detail}）。GitHubの「Settings」→「Collaborators」から編集者を招待してください。`,
        actions: ["GitHubで開く", "閉じる"],
      };
    case "skipped":
      return {
        message:
          `「${workTitle}」を編集者へ渡しました。編集者はまだ招待していません。` +
          "GitHubの「Settings」→「Collaborators」から招待してください。",
        actions: ["GitHubで開く", "閉じる"],
      };
    case "none":
      return {
        message: `「${workTitle}」を編集者へ再送信しました。`,
        actions: ["GitHubで開く", "閉じる"],
      };
  }
}

async function remoteUrl(
  cwd: string,
  run: GitCommandRunner
): Promise<string | undefined> {
  const result = await run(["remote", "get-url", "origin"], cwd, 15_000);
  if (result.code !== 0) return undefined;
  const url = result.stdout.trim();
  if (url.length === 0) return undefined;
  // SSH形式（git@github.com:user/repo.git）はブラウザで開けない
  const ssh = /^git@([^:]+):(.+?)(?:\.git)?$/.exec(url);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  return url.replace(/\.git$/, "");
}

/** 提案の取り込みの結果 */
export type ImportResult =
  | { status: "noPointer" }
  | {
      status: "done";
      /** 取り寄せ（早送り）に失敗した。手元にある分だけ取り込んだ */
      pullFailed: boolean;
      /** 編集用フォルダーに提案が1件でもあったか */
      hadIncoming: boolean;
      /** 作品の台帳へ足した提案の件数 */
      added: number;
      /** 新しく編集部の鍵がかかったファイル（作品からの相対パス） */
      locksAcquired: string[];
      /** 編集部の鍵が解けたファイル */
      locksReleased: string[];
    };

/**
 * 編集部の提案と校閲の鍵を取り込む（**知らせを出さない**）。
 *
 * 手動の「編集部提案取込」と、同期のあとの自動の取り込みが、同じ中身を使う。
 * **本文には触らない。** 取り込むのは提案と鍵の台帳だけ。鍵は release の行も流れてくるので、
 * 解除も作者の側へ届く。台帳への書き込みは、提案・鍵それぞれの書き込みの鎖
 * （`ProposalStore`／`FileLockStore` の `mergeIncoming`）を通す。
 *
 * **編集用フォルダーごとの順番待ちに載る**（手動の渡す・送り返しと重ならない）。
 */
export async function importEditorProposalsQuietly(
  work: WorkEntry,
  run?: GitCommandRunner
): Promise<ImportResult> {
  const pointer = await readPointer(work);
  if (!pointer || !(await exists(pointer.folderPath))) {
    return { status: "noPointer" };
  }
  const folder = pointer.folderPath;
  return runSerialized(editingQueueKey(folder), async (): Promise<ImportResult> => {
    const runner = run ?? runGit;
    await parkStrandedDraft(folder, runner, { quiet: true });
    const pulled = await pullFastForward(folder, runner);

    /*
      **取り寄せが断られたとき、手元の台帳は古いかもしれない。** 分かれたままの編集用フォルダー
      （作者の写しが送れていない間に、編集部が先に送った）は、早送りできず、古い鍵を読み続ける
      （解除や新しい範囲が届かない）。状態で見分ける（エラー文は見ない）：
      - 分かれている（ahead と behind の両方）なら、台帳を混ぜて合わせ直す（`reconcileDiverged`。
        登録済みの作品を含む置き場には走らせない）
      - 合わせ直せない／遅れているだけで取り込めないときは、上流の台帳（`@{u}`）も混ぜて読む
    */
    let behindUpstream = false;
    if (!pulled.ok) {
      // 記録していない変更が写しに残っていると（受け渡しを途中で止めたあと）、取り込みは取り寄せる前に断る。
      // 取り寄せないと遅れにも気づけず、手元の古い台帳だけを読む
      const dirty = pulled.failure.kind === "dirty";
      if (dirty) await fetchRemote(folder, runner);
      const status = await readSyncStatus(folder, runner);
      if (status.kind === "tracked" && status.behind > 0) {
        behindUpstream = true;
        // 合わせ直しは、記録していない変更があるときには走らせない（上流の台帳を混ぜて読むだけにする）
        if (status.ahead > 0 && !dirty) {
          const reconciled = await reconcileDiverged(folder, runner, {
            registeredWorks: worksFor(work),
            source: work.folderPath,
          });
          if (reconciled.ok) {
            behindUpstream = false;
            tellKeptBeforeReset(reconciled.kept ? [reconciled.kept] : []);
          }
        }
      }
    }
    const readLedger = async (relative: string): Promise<string> => {
      const local = await readTextIfAny(path.join(folder, relative));
      if (!behindUpstream) return local;
      const shown = await runner(
        ["show", `@{u}:${normalizeRelativeKey(relative)}`],
        folder,
        15_000,
        { maxOutput: LEDGER_MAX_OUTPUT }
      );
      return shown.code === 0 ? mergeProposalJsonl(local, shown.stdout).text : local;
    };
    const incoming = await readLedger(PROPOSAL_RELATIVE);
    const incomingLocks = await readLedger(LOCK_RELATIVE);
    const incomingHistory = await readLedger(HISTORY_RELATIVE);

    /*
      **取り込んだ時点の編集者の GitHub 名を書き写す**（設計書5.7.5.9。作者の答え 2026-11-07）。
      台帳の `proposer` は編集者の git の名前で、画面には出さない。名前は `.aiwriter/editing.json`
      にしか無く、解除で消えるので、取り込むたびに提案ごと・履歴の行ごとに残しておく。
      覚えるのは**この回で新しく入った提案だけ**（前から台帳にある提案は、いつ誰から来たか分からない）
    */
    const editorLogin = (await readSite(work)).editorLogin ?? pointer.editorLogin;
    const proposals = new ProposalStore(work);
    const idsBefore = new Set((await proposals.loadOrThrow()).map((view) => view.id));
    const added =
      incoming.trim().length > 0 ? await proposals.mergeIncoming(incoming) : 0;
    if (added > 0 && editorLogin) {
      const fresh = (await proposals.load())
        .map((view) => view.id)
        .filter((id) => !idsBefore.has(id));
      try {
        await new ProposerLoginStore(work).remember(fresh, editorLogin);
      } catch (error) {
        // 名前の控えだけなので、鍵と履歴の取り込みは続ける
        useLogFile(work.folderPath);
        logFailure("提案を出した編集者の名前の控え", { 作品: work.title, 詳細: messageOf(error) });
      }
    }
    // 編集者の行（▲）を作者の編集履歴へ。**同じ行は二度入れない**（`pickIncomingEditorLines`）
    if (incomingHistory.trim().length > 0) {
      await new EditHistory(work).mergeIncomingEditorLines(incomingHistory, editorLogin);
    }

    let locksAcquired: string[] = [];
    let locksReleased: string[] = [];
    if (incomingLocks.trim().length > 0) {
      const store = new FileLockStore(work);
      const before = editorHeld(await store.load());
      await store.mergeIncoming(incomingLocks);
      const after = editorHeld(await store.load());
      locksAcquired = [...after].filter((file) => !before.has(file));
      locksReleased = [...before].filter((file) => !after.has(file));
    }
    return {
      status: "done",
      pullFailed: !pulled.ok,
      hadIncoming: incoming.trim().length > 0,
      added,
      locksAcquired,
      locksReleased,
    };
  });
}

/** 鍵の台帳だけを取りに行った結果（`refreshEditorLocksQuietly`） */
export type LockRefreshResult =
  | { status: "noPointer" }
  /** 取り寄せ（fetch）が通らなかった。手元の台帳のまま */
  | { status: "fetchFailed"; detail: string }
  | {
      status: "done";
      /** 新しく編集者の鍵がかかったファイル（作品からの相対パス） */
      locksAcquired: string[];
      /** 編集者の鍵が解けたファイル */
      locksReleased: string[];
    };

/**
 * 編集者の鍵の台帳だけを GitHub から取りに行く（設計書5.7.5.2。作者の裁定 2026-11-07）。
 *
 * 話を開いたときに呼ぶ。`importEditorProposalsQuietly` とは違い、**編集用フォルダーの作業木を
 * 動かさない**——`fetch` は取り寄せるだけで、`@{u}` の台帳は `git show` で読む。提案・本文・
 * 編集履歴には触らない（取り込みは同期のときの道に任せる）。作品の台帳へは
 * `FileLockStore.mergeIncoming` で足すだけ（実装ルール2）。
 *
 * 手元の編集用フォルダーの台帳も混ぜる（同期で取り寄せたのに、作品へまだ入っていない行の分）。
 * どちらも足すだけなので、二度混ぜても行は増えない。
 *
 * **編集用フォルダーごとの順番待ちに載る**（渡す・送り返し・取り込みと git が重ならない）。
 */
export async function refreshEditorLocksQuietly(
  work: WorkEntry,
  run: GitCommandRunner = runGit
): Promise<LockRefreshResult> {
  const pointer = await readPointer(work);
  if (!pointer || !(await exists(pointer.folderPath))) {
    return { status: "noPointer" };
  }
  const folder = pointer.folderPath;
  return runSerialized(editingQueueKey(folder), async (): Promise<LockRefreshResult> => {
    const fetched = await fetchRemote(folder, run);
    if (!fetched.ok) {
      return { status: "fetchFailed", detail: fetched.detail ?? "" };
    }
    const shown = await run(
      ["show", `@{u}:${normalizeRelativeKey(LOCK_RELATIVE)}`],
      folder,
      15_000,
      { maxOutput: LEDGER_MAX_OUTPUT }
    );
    const local = await readTextIfAny(path.join(folder, LOCK_RELATIVE));
    // 上流に台帳がまだ無い（`show` が通らない）ときは、手元の分だけ
    const upstream = shown.code === 0 ? shown.stdout : "";
    const incoming = mergeProposalJsonl(local, upstream).text;
    if (incoming.trim().length === 0) {
      return { status: "done", locksAcquired: [], locksReleased: [] };
    }
    const store = new FileLockStore(work);
    const before = editorHeld(await store.load());
    await store.mergeIncoming(incoming);
    const after = editorHeld(await store.load());
    return {
      status: "done",
      locksAcquired: [...after].filter((file) => !before.has(file)),
      locksReleased: [...before].filter((file) => !after.has(file)),
    };
  });
}

/** 編集部が押さえているファイル（`/` 区切りに揃えたもの） */
function editorHeld(locks: Map<string, { holderKind: string; file: string }>): Set<string> {
  const held = new Set<string>();
  for (const lock of locks.values()) {
    if (lock.holderKind === "editor") held.add(manifestKey(lock.file));
  }
  return held;
}

/** 鍵が動いたときの知らせの文（取り込みの手動・自動で共有する） */
export function describeLockChanges(result: {
  locksAcquired: readonly string[];
  locksReleased: readonly string[];
}): string[] {
  const messages: string[] = [];
  if (result.locksAcquired.length > 0) {
    messages.push(
      `編集者が${describeLockRange([...result.locksAcquired])}を校閲中です。` +
        "終わるまで、この範囲は編集できません。"
    );
  }
  if (result.locksReleased.length > 0) {
    messages.push(`${describeLockRange([...result.locksReleased])}の校閲が終わりました。`);
  }
  return messages;
}

/**
 * 編集部の提案を GitHub から受け取る（「編集部の提案を見る」の前半。作者の判断 2026-11-01）。
 *
 * **知らせを出さない。** 何件あるか・受け取れたかは、続けて並べる側
 * （`reviewProposals.ts` の `showEditorProposals`）が1つの知らせにまとめて言う。
 * 以前の「編集部提案取込」は、ここで「すべて取り込み済み」と言って終わっていたため、
 * 自動の同期で先に受け取られていると、作者には提案がどこにあるか分からなかった。
 *
 * **本文には触らない。** 取り込むのは提案と鍵の台帳だけ。例外は外へ出さず、失敗として返す。
 */
export async function receiveEditorProposals(
  work: WorkEntry,
  run?: GitCommandRunner
): Promise<EditorReceiveOutcome> {
  try {
    const result = await withProgress("編集者の提案を受信しています…", () =>
      importEditorProposalsQuietly(work, run)
    );
    if (result.status === "noPointer") return { kind: "notShared" };
    return {
      kind: "received",
      added: result.added,
      pullFailed: result.pullFailed,
      lockMessages: describeLockChanges(result),
    };
  } catch (error) {
    return {
      kind: "failed",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * 採否を、確認なしで編集部へ送り返す（自動の送り返し。作者の裁定、2026-10-28）。
 *
 * **リポジトリを作らない。** 渡してある作品（pointer とリポジトリがある）にだけ効く。
 * 中身は `sendToEditor`（取り寄せ → 写す → 記録 → 送る。断られたら台帳を混ぜて1回だけやり直す）。
 * **編集用フォルダーごとの順番待ちに載る。**
 */
export async function resendDecisionsQuietly(
  work: WorkEntry,
  run: GitCommandRunner = runGit,
  verify?: VerifyDeps
): Promise<PushOutcome & { skipped?: boolean }> {
  const pointer = await readPointer(work);
  if (!pointer || !(await exists(pointer.folderPath))) {
    return { ok: false, detail: "編集用フォルダーの記録がありません", skipped: true };
  }
  const destination = pointer.folderPath;
  return runSerialized(editingQueueKey(destination), async () => {
    if (!(await hasOrigin(destination, run))) {
      return {
        ok: false,
        detail: "編集用フォルダーの送り先がまだありません",
        skipped: true,
      };
    }
    const pushed = await sendToEditor(work, destination, {
      run,
      pointer,
      site: await readSite(work),
      allowCreate: false,
      message: `${work.title} の採否を編集部へ返す`,
      verify,
    });
    if (pushed.ok) {
      await writePointer(work, { ...pointer, sharedAt: new Date().toISOString() });
    }
    return pushed;
  });
}

