import * as vscode from "vscode";
import { hashBytes } from "../core/hash";
import { fileReader, isFileAbsent } from "../core/fileRead";
import { bytesOfOutput, type GitCommandRunner } from "../core/git";
import { logStep, useLogFile } from "../core/logger";
import * as path from "../core/paths";
import { keepPreviousVersion } from "../core/previousVersionStore";
import { PREVIOUS_VERSIONS_DIR } from "../core/previousVersions";
import { readRepoTop } from "../core/recordGuard";
import { autostashTime, listAutostashes, storiesLeftInStash } from "../core/strandedAutostash";
import { bodyWriteRefusal } from "../core/textFile";
import { decodeBytes } from "../core/textDecode";
import { hasUnsavedEdits } from "../core/documentDirty";
import { formatDayTime } from "../core/timestampedFileName";
import { AIWRITER_DIR, CONFIG_FILE } from "../models/types";
import { cancelItem } from "../views/dialogs";
import { whenNoticePicked } from "../views/notify";
import { openInDefaultEditor } from "../views/openDocument";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { registeredConflictProvider } from "./resolveConflicts";

/**
 * 同期の退避に残った文を、話ごとに今の本文と並べて見せる（設計書5.5.18 ①。作者の決定 D0080、2026-12-26）。
 *
 * **ここは原稿を書かない。** 右に本物の本文を開くだけで、戻す所は作者が差分の画面の矢印で選び、保存も作者がする。
 * 退避も消さない。手元の VS Code だけで動く（`strandedDraftNotice.ts` が、押されたときに読み込む）
 */

const TIMEOUT_MS = 15_000;
const EXTRACT = "別ファイルに取り出す";
const OTHERS = "ほかの話";
const OPEN = "開く";
const REPLACEMENT_CHARACTER = String.fromCharCode(0xfffd);

interface LeftDraft {
  /** 退避の番号（記録の名前） */
  id: string;
  /** 退避を作った時刻 */
  at: Date;
  /** 置き場の根からの道 */
  story: string;
}

interface Scene {
  cwd: string;
  root: string;
  run: GitCommandRunner;
}

/** 今の本文に無い文が残っている話を選んでもらい、並べて見せる */
export async function chooseLeftDraft(cwd: string, run: GitCommandRunner): Promise<void> {
  const scene: Scene = { cwd, root: await readRepoTop(cwd, run), run };
  // 知らせが出てから押すまでに、戻し終えた話があるかもしれない。押すたびに全部の退避を調べ直す
  const { drafts, unread } = await collectLeftDrafts(scene);
  const missed = unread ? "確認できなかった退避があります。" : "";
  if (drafts.length === 0) {
    void (unread
      ? vscode.window.showWarningMessage("退避の文を確認できませんでした。退避は削除されていません。")
      : vscode.window.showInformationMessage("今の本文にない退避の文はもうありません。"));
    return;
  }
  const picked = await showQuickPickKeepingFocus(
    [
      ...drafts.map((draft) => ({
        label: nameOf(draft.story),
        description: `${formatDayTime(draft.at)} の退避`,
        detail: draft.story,
        draft,
      })),
      cancelItem(),
    ],
    { title: "退避の文", placeHolder: `${missed}見る話`, ignoreFocusOut: true }
  );
  if (picked && "draft" in picked) await showLeftDraft(scene, picked.draft);
}

/** 新しい退避から順に並べる。読めない退避があっても、読めた分は出す */
async function collectLeftDrafts(scene: Scene): Promise<{ drafts: LeftDraft[]; unread: boolean }> {
  const ids = await listAutostashes(scene.cwd, scene.run);
  const drafts: LeftDraft[] = [];
  let unread = ids === undefined;
  for (const id of ids ?? []) {
    const stories = await storiesLeftInStash(scene.cwd, scene.root, id, scene.run);
    if (stories?.length === 0) continue;
    const at = stories && (await autostashTime(scene.cwd, id, scene.run));
    if (!stories || !at) {
      unread = true;
      continue;
    }
    drafts.push(...stories.map((story) => ({ id, at, story })));
  }
  return { drafts, unread };
}

async function showLeftDraft(scene: Scene, draft: LeftDraft): Promise<void> {
  const name = nameOf(draft.story);
  const shown = await scene.run(["show", `${draft.id}:${draft.story}`], scene.cwd, TIMEOUT_MS, { asBytes: true });
  if (shown.code !== 0) {
    void vscode.window.showWarningMessage(`「${name}」の退避の文を読み込めませんでした。退避は削除されていません。`);
    return;
  }
  const bytes = bytesOfOutput(shown.stdout);
  const kept = decodeBytes(bytes).text;
  const now = await readCurrent(path.join(scene.root, draft.story));
  let message: string;
  if (kept.includes(REPLACEMENT_CHARACTER)) {
    message = `「${name}」の退避の文は文字コードを読み取れないため並べて表示できません。`;
  } else if (now.kind === "unreadable") {
    message = `「${name}」の今の本文を読み込めないため並べて表示できません。`;
  } else {
    await openDiff(name, kept, now);
    message = now.why
      ? `「${name}」は${now.why}、閲覧のみ可能です。左が退避の文、右が今の本文です。`
      : `「${name}」：左が退避の文、右が今の本文です。変わった箇所の矢印を押して保存すると、その箇所だけ退避の文に戻ります。`;
  }
  const close = showEntrance();
  whenNoticePicked(
    vscode.window.showInformationMessage(message, EXTRACT, OTHERS),
    async (picked) => {
      close();
      if (picked === EXTRACT) await extract(scene, draft, bytes);
      if (picked === OTHERS) await chooseLeftDraft(scene.cwd, scene.run);
    },
    { label: "退避の文" }
  );
}

let entrance: vscode.StatusBarItem | undefined;

/**
 * 右下の知らせは、差分を読んでいる間に通知の一覧へ沈む。答えるまで、開き直す口を下の帯に出しておく。
 * 1つだけ（次の話を並べたら置き換える）。返すのは、この分を消す口
 */
function showEntrance(): () => void {
  entrance?.dispose();
  const own = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
  own.text = "$(bell) 退避の文：取り出し・ほかの話";
  own.command = "notifications.showList";
  own.show();
  entrance = own;
  return () => {
    own.dispose();
    if (entrance === own) entrance = undefined;
  };
}

type Current =
  | { kind: "unreadable" }
  /** `why` は、右を読むだけにする理由（「…ため」）。無ければ `uri` の本物の本文を開いてよい */
  | { kind: "read"; uri: vscode.Uri; text: string; why?: string };

/**
 * 今の本文と、それを差分の画面で直してもらってよいか。
 *
 * **右を本物にするのは、VS Code が保存しても触っていない所が1バイトも変わらないと言える話だけ。**
 * 素の画面の保存は、製品の書き戻し（`writeTextFilePreservingFormat`）を通らない
 */
async function readCurrent(filePath: string): Promise<Current> {
  const uri = path.toUri(filePath);
  let bytes: Uint8Array;
  try {
    bytes = await (await fileReader()).readFile(filePath);
  } catch (error) {
    return isFileAbsent(error)
      ? { kind: "read", uri, text: "", why: "今の本文のファイルがないため" }
      : { kind: "unreadable" };
  }
  const { text, encoding, hasMixedEol, hasConflictMarkers } = decodeBytes(bytes);
  if (text.includes(REPLACEMENT_CHARACTER)) return { kind: "unreadable" };
  const only = (why: string, shown = text): Current => ({ kind: "read", uri, text: shown, why });
  if (hasConflictMarkers) return only("2台の文の印（「<<<<<<<」など）が残っているため");
  if (encoding === "shift_jis") return only("文字コードが Shift_JIS のため");
  if (hasMixedEol) return only("改行コードが混ざっているため");
  if (await bodyWriteRefusal(filePath)) return only("編集者が校閲中のため");
  const document = await vscode.workspace.openTextDocument(uri);
  if (hasUnsavedEdits(document)) return only("未保存の文字があるため", document.getText());
  if (!savesBackAsIs(document.getText(), bytes, encoding === "utf8-bom")) {
    return only("保存すると編集していない箇所も変わるため");
  }
  return { kind: "read", uri, text };
}

/** VS Code が開いた字を UTF-8 で書くと、元のバイトに戻るか（設定の文字コードで開いている・CR だけの改行 など） */
function savesBackAsIs(opened: string, bytes: Uint8Array, bom: boolean): boolean {
  const body = bom ? bytes.subarray(3) : bytes;
  return hashBytes(new TextEncoder().encode(opened)) === hashBytes(body);
}

/** 差分の画面を開く。左はいつも読むだけ */
async function openDiff(name: string, kept: string, now: Extract<Current, { kind: "read" }>): Promise<void> {
  const provider = registeredConflictProvider();
  if (!provider) throw new Error("見比べる画面の準備ができていません");
  const key = `stranded-${Date.now()}`;
  await vscode.commands.executeCommand(
    "vscode.diff",
    // **名前に .txt・.md を付けない。** 左右がどちらも原稿エディターの割り当てに当たると、VS Code は差分も
    // 原稿エディターで開き、矢印が出ない。片方でも外れれば素の差分になる
    provider.register(key, "退避の文", kept),
    now.why ? provider.register(key, "今の本文", now.text) : now.uri,
    `${name}：退避の文 ↔ 今の本文`,
    // 原稿のタブが仮の開き方のとき、差分で入れ替わって消えないようにする
    { preview: false }
  );
}

/**
 * 退避の文を、新しいファイルに写す。今の本文は書き換えない。
 *
 * 置き場は作品の「以前のバージョン」。話の一覧・字数・投稿・抽出がすでに外している所で、作者にも見え、同期にも入る
 */
async function extract(scene: Scene, draft: LeftDraft, bytes: Uint8Array): Promise<void> {
  const file = path.join(scene.root, draft.story);
  const workFolder = await workFolderOf(scene.root, file);
  useLogFile(workFolder);
  const kept = await keepPreviousVersion({
    workFolder: workFolder ?? scene.root,
    episodePath: file,
    bytes,
    at: draft.at,
    label: "退避の文",
  });
  if (!kept.ok) {
    logStep(`退避の文を取り出せなかった（${draft.story}：${kept.detail}）`);
    void vscode.window.showErrorMessage(`退避の文を取り出せませんでした。${kept.detail}`);
    return;
  }
  logStep(`退避の文を取り出した（${draft.story} → ${kept.filePath}）`);
  whenNoticePicked(
    vscode.window.showInformationMessage(
      `「${PREVIOUS_VERSIONS_DIR}」フォルダーに「${path.basename(kept.filePath)}」を作成しました。`,
      OPEN,
      OTHERS
    ),
    async (picked) => {
      if (picked === OPEN) await openInDefaultEditor(kept.filePath);
      if (picked === OTHERS) await chooseLeftDraft(scene.cwd, scene.run);
    },
    { label: "退避の文の取り出し" }
  );
}

/** その話の作品フォルダー（書庫では置き場の根と違う）。話に近い側から、作品の設定のある所を探す */
async function workFolderOf(root: string, file: string): Promise<string | undefined> {
  const reader = await fileReader();
  for (let folder = path.dirname(file); ; folder = path.dirname(folder)) {
    try {
      await reader.stat(path.join(folder, AIWRITER_DIR, CONFIG_FILE));
      return folder;
    } catch (error) {
      // 読めないだけの所を「作品ではない」と読むと、別の作品へ置いてしまう
      if (!isFileAbsent(error)) throw error;
    }
    if (path.isSamePath(folder, root) || path.dirname(folder) === folder) return undefined;
  }
}

function nameOf(story: string): string {
  return story.slice(story.lastIndexOf("/") + 1).replace(/\.(txt|md)$/i, "");
}
