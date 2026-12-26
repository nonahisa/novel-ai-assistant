import * as path from "../core/paths";
import * as vscode from "vscode";
import type { WorkEntry } from "../models/types";
import { pathExists } from "../core/fileSystem";
import { resolveManuscriptDir } from "../core/manuscriptFolder";
import { buildPlotTemplate } from "../core/plotTemplate";
import { manuscriptViewTypeFor } from "../core/manuscriptViewTypes";
import { openManuscriptFile } from "./manuscriptTab";
import { PLOT_FILE, readWorkConfig, workPaths } from "../core/workRegistry";
import {
  firstEpisodeFileName,
  newEpisodeTemplate,
} from "../core/episodeTemplate";
import type { WorkFormatKey } from "../core/workFormat";
import type { WorkKindKey } from "../core/workKind";
import { readWorkKind } from "../core/workKindStore";
import { isNoteArticleFile, noteWorkOrUnset } from "../core/noteWorkStore";
import { openInDefaultEditor } from "../views/openDocument";

/**
 * 新規作品の始め方（設計書6.4）。
 *
 * **プロットを立ててから書く作者と、書きながら考える作者がいる。**
 * 新規作品の窓（`newWorkDialog.ts`）では訊かず、本文から始める（設計書6.97.9。
 * 窓を減らしてほしいという作者の頼み、2026-12-13）。プロットから始めたい作者は
 * 詳細メニューの「プロット起点」から入る。
 *
 * 選ばなかったほうへは、あとからでも移れる。プロットは
 * 「プロットを作る」で足せるし、本文は「新規話数ファイルを追加」で作れる。
 */

export type WorkStartMode = "plot" | "manuscript";

/**
 * そのタイプでは、始め方を訊かずに本文から始めるか（設計書6.70）。
 *
 * **創作メモ集にプロットは無い。** 「プロットから始めますか」と訊いても
 * 選びようがなく、選ばせたところで書くのはメモである。訊かずに
 * 最初のメモを開く（形式を書き留めるための `設定/plot.md` だけは作るが、
 * プロットの見出し一式は並べない——`updatePlotMarkdown` は頼まれた節
 * しか書かない）。
 */
export function skipsStartModeQuestion(format?: WorkFormatKey): boolean {
  return format === "memo";
}

/**
 * プロットを開く。無ければテンプレートから作る。
 *
 * 既にあるファイルには触れない。書きかけのプロットをテンプレートで
 * 上書きしては、作者の作業が消えてしまう。
 */
export async function openPlotFile(work: WorkEntry): Promise<void> {
  const plotPath = await ensurePlotFile(work);
  // 作者が .md に割り当てたエディターで開く（設計書6.17.6）
  await openInDefaultEditor(plotPath);
}

/**
 * プロットの在り処を返す。無ければテンプレートから作る。
 *
 * **開くところは呼び手に任せる。** プロットモード（設計書6.4.8）は
 * 目次から行へ飛ばすために `TextEditor` の実体を要るので、
 * 割り当て任せの `vscode.open` では受け取れない。作るかどうかの判断だけを
 * ここに置けば、**書きかけのプロットをテンプレートで上書きしない**という
 * 約束は1か所で守られる。
 */
export async function ensurePlotFile(work: WorkEntry): Promise<string> {
  const config = await readWorkConfig(work);
  const settingsDir = workPaths(work, config).settings;
  const plotPath = path.join(settingsDir, PLOT_FILE);

  if (await pathExists(plotPath)) return plotPath;

  await vscode.workspace.fs.createDirectory(path.toUri(settingsDir));
  await vscode.workspace.fs.writeFile(
    path.toUri(plotPath),
    // 書き出しの見出しは種類で変わる（設計書6.109。台本なら人物表と箱書き）
    new TextEncoder().encode(
      buildPlotTemplate(work.title, await readWorkKind(work))
    )
  );
  vscode.window.showInformationMessage(
    `「${work.title}」のプロット（${PLOT_FILE}）を作りました。`
  );
  return plotPath;
}

/**
 * 第1話（創作メモ集なら最初のメモ）のファイルを作って開く。
 *
 * ファイル名の付け方は「新規話数ファイルを追加」と同じ決まりに従う
 * （`firstEpisodeFileName`）。最初の1件だけ別の形になると、
 * 話数の解析でつまずくし、2件目と並びが揃わない。
 */
export async function createFirstEpisodeFile(
  work: WorkEntry,
  /**
   * 作ったときだけ呼ぶ。**執筆量の基準を置き直す**ために使う（設計書6.3.2）。
   *
   * 記録は「ファイル数が変わった回は数えない」（投稿サイトからの取り込みを
   * 執筆に数えないため）ので、空の第1話を作ったまま置いておくと、
   * **作者が書いて最初に保存した回がその決まりに当たり、「今日 +0字」に
   * なって以後も数えられない。**
   */
  onCreated?: (work: WorkEntry) => Promise<void>,
  /**
   * 作品の形式（設計書6.70）。創作メモ集なら「無題.md」から始める。
   */
  format?: WorkFormatKey,
  /**
   * 作品の種類（設計書6.109）。台本なら雛形から始め、縦書きで開く。
   * 小説・省略なら、これまでどおり空のファイルを横書きで開く。
   */
  kind?: WorkKindKey
): Promise<string | undefined> {
  const config = await readWorkConfig(work);
  const p = workPaths(work, config);
  // 本文フォルダーを持たない形で登録された作品では作品ルートへ置く。
  // 判定は一覧の走査と同じ関数（空の本文フォルダーの扱いも揃う）
  const manuscriptDir = await resolveManuscriptDir(p);

  const settings = vscode.workspace.getConfiguration("novelai");
  const naming = {
    digits: settings.get<number>("episodeNumberDigits", 3),
    extension: settings.get<string>("episodeFileExtension", ".txt"),
  };
  const usual = path.join(manuscriptDir, firstEpisodeFileName(format, naming));
  // 印を付ける前に作った第1話が在れば、そちらを開く（同じ話を2つの名前で作らない）
  const filePath = (await pathExists(usual))
    ? usual
    : path.join(manuscriptDir, firstEpisodeFileName(format, naming, await noteWorkOrUnset(work)));

  // 既にあるなら作らずに開く。中身を消してはいけない
  if (!(await pathExists(filePath))) {
    await vscode.workspace.fs.writeFile(
      path.toUri(filePath),
      // 小説以外は形（台本なら柱・ト書き・台詞）を置いておく（設計書6.109）
      new TextEncoder().encode(newEpisodeTemplate(kind))
    );
    // 作ったときだけ基準を置き直す。既にあったなら、記録はもう追えている
    await onCreated?.(work);
  }

  // **本文は原稿エディタで開く**（作者の指定、2026-08-29。作品一覧の
  // クリックと同じ既定に揃える）。向きは種類で決まる（台本だけ縦書き）。
  // 既にあった第1話が別の入口で開いていれば、そのタブを前に出す（6.25.11）
  await openManuscriptFile(
    filePath,
    manuscriptViewTypeFor(kind, await isNoteArticleFile(work, filePath))
  );
  return filePath;
}
