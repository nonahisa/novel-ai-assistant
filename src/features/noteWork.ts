import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { workLog } from "../core/logger";
import { isNoteFolderName, noteAssociationPattern, planNoteAssociation } from "../core/noteWork";
import { readNoteWork, writeNoteWork } from "../core/noteWorkStore";
import * as paths from "../core/paths";
import { fromUri } from "../core/paths";
import { WorkConfigMissingError } from "../core/workKindStore";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";

/**
 * 「この作品は note の記事」の印を訊く・変える・VS Code の割り当てへ写す
 * （作者の頼み 2026-12-26、台帳 D0081。設計書6.69）。
 */

const YES = "はい";
const NO = "いいえ";

/**
 * 印の無い作品で1回だけ訊く。「いいえ」も覚え、窓を閉じたら覚えない（次にまた訊く）。
 *
 * @returns 答え。窓を閉じた・書けなかったら undefined
 */
export async function askNoteWork(work: WorkEntry): Promise<boolean | undefined> {
  const picked = await vscode.window.showInformationMessage(
    `「${work.title}」は、note の記事を書く作品ですか？`,
    {
      modal: true,
      detail:
        "［はい］新しい投稿を note の画面で書けるようにし、この作品の記事を、VS Code のファイル一覧から開いたときも note の画面で開きます。\n" +
        "［いいえ］今までどおりです。\n\n" +
        "あとから、詳細メニューの「作品別設定」の「note の記事（はい・いいえ）」で変えられます。",
    },
    YES,
    NO
  );
  if (picked === undefined) return undefined;
  return (await saveNoteWork(work, picked === YES)) ? picked === YES : undefined;
}

/**
 * 新規投稿のとき。フォルダー名が note_ で始まり、まだ答えていない作品だけ訊く。
 *
 * @returns 印。`"cancelled"` は、訊いた窓を閉じた（投稿を作らずに終える）
 */
export async function noteWorkForNewEpisode(
  work: WorkEntry
): Promise<boolean | undefined | "cancelled"> {
  const known = await readNoteWork(work);
  if (known !== undefined || !isNoteFolderName(work.folderPath)) return known;
  return (await askNoteWork(work)) ?? "cancelled";
}

/**
 * 印をあとから変える（詳細メニューの「作品別設定」）。
 *
 * @returns 変えたら true
 */
export async function setNoteWork(work: WorkEntry): Promise<boolean> {
  let current: boolean | undefined;
  try {
    current = await readNoteWork(work);
  } catch (error) {
    // 壊れた設定は直さずに止める（実装ルール2）
    void vscode.window.showErrorMessage(`note の記事の設定を選べませんでした。${messageOf(error)}`);
    return false;
  }
  const item = (label: string, value: boolean, detail: string) => ({
    label,
    value: value as boolean | undefined,
    description: value === current ? "いまの設定" : undefined,
    detail,
  });
  const picked = await showQuickPickKeepingFocus(
    [
      item(YES, true, "新しい投稿を note の画面で書き、記事をいつも note の画面で開く"),
      item(NO, false, "新しい話を、ふつうの原稿の画面で書く"),
      { ...cancelItem(), value: undefined } as never,
    ],
    {
      title: `「${work.title}」は note の記事の作品か`,
      placeHolder: "いまある話の名前と本文は変えません",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked) || picked.value === undefined || picked.value === current) return false;
  if (!(await saveNoteWork(work, picked.value))) return false;
  void vscode.window.showInformationMessage(
    picked.value
      ? `「${work.title}」を note の記事の作品にしました。新しい投稿は note の画面で開きます。` +
          "いまある話は、開いてから［表示］の［note の画面で書く］で替えられます。"
      : `「${work.title}」を note の記事の作品から外しました。いまある話の名前と本文は変えていません。`
  );
  return true;
}

async function saveNoteWork(work: WorkEntry, value: boolean): Promise<boolean> {
  try {
    await writeNoteWork(work, value);
  } catch (error) {
    void vscode.window.showErrorMessage(
      `note の記事の設定を保存できませんでした。${messageOf(error)}` +
        (error instanceof WorkConfigMissingError
          ? "作品一覧でこの作品の登録を解除し、同じフォルダーを登録し直すと作られます（本文と設定資料のファイルはそのまま残ります）。"
          : "")
    );
    return false;
  }
  await applyNoteAssociation(work, value);
  return true;
}

/**
 * 印に合わせて、開いているフォルダーの設定（作者全体の設定ではない）に割り当ての1行を足す・消す。
 *
 * 出来なくても話は書けるので投げない。**何もしなかったわけは、作品のログに残す。**
 */
export async function applyNoteAssociation(work: WorkEntry, wanted: boolean): Promise<void> {
  const log = (text: string): void =>
    workLog(work.folderPath).line(`note の記事の割り当て（${wanted ? "足す" : "外す"}）：${text}`);
  try {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const holder = folders
      .filter((folder) => paths.isPathInside(fromUri(folder.uri), work.folderPath))
      // 入れ子で開いているときは、いちばん近いフォルダーから数える
      .sort((a, b) => fromUri(b.uri).length - fromUri(a.uri).length)[0];
    if (!holder) {
      log("作品が、いま開いているフォルダーの中に無いため、何もしていません。");
      return;
    }
    const made = noteAssociationPattern({
      scheme: holder.uri.scheme,
      workspaceFolder: fromUri(holder.uri),
      sharedWindow: folders.length > 1,
      manuscriptFolder: workPaths(work, await readWorkConfig(work)).manuscript,
      workFolder: work.folderPath,
    });
    if ("reason" in made) {
      log(`${made.reason}。何もしていません。`);
      return;
    }
    const settings = vscode.workspace.getConfiguration("workbench");
    const plan = planNoteAssociation(
      settings.inspect<unknown>("editorAssociations")?.workspaceValue,
      made.pattern,
      wanted
    );
    if (plan.kind === "none") {
      if (plan.reason) log(`${plan.reason}。何もしていません（${made.pattern}）。`);
      return;
    }
    await settings.update("editorAssociations", plan.value, vscode.ConfigurationTarget.Workspace);
    log(`ワークスペースの設定を書きました（${made.pattern}）。`);
  } catch (error) {
    log(`書けませんでした。何もしていません：${messageOf(error)}`);
  }
}

/**
 * 起動のとき、もう1台で付けた・外した印を割り当てへ写す。
 * もう合っていれば書かないので、2台で開くたびに設定が書き換わることは無い。
 */
export async function syncNoteAssociations(works: readonly WorkEntry[]): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const work of works) {
    // 開いているフォルダーの外の作品は、設定ファイルも読まない（作品が多いと起動が遅くなる）
    if (!folders.some((folder) => paths.isPathInside(fromUri(folder.uri), work.folderPath))) continue;
    try {
      const marked = await readNoteWork(work);
      // 決めていない作品の行には触らない（作者が手で書いたものかもしれない）
      if (marked !== undefined) await applyNoteAssociation(work, marked);
    } catch (error) {
      workLog(work.folderPath).line(`note の記事の割り当て：設定を読めませんでした：${messageOf(error)}`);
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
