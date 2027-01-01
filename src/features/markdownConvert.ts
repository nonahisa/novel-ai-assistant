import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import * as path from "../core/paths";
import { fromUri } from "../core/paths";
import {
  describeRefusal,
  isPlainTextManuscript,
  planConversion,
  planFolderConversion,
  type ConversionPlan,
} from "../core/markdownConversion";
import type { WorkEntry } from "../models/types";
import { readWorkConfig, workPaths } from "../core/workRegistry";
import { resolveManuscriptDir } from "../core/manuscriptFolder";
import {
  readTextFile,
  writeTextFilePreservingFormat,
  type WriteTextFileResult,
} from "../core/textFile";
import { countSiteNotation, fromSiteNotation } from "../core/ruby";
import { cancelItem, isCancelItem } from "../views/dialogs";
import {
  followRenamedEpisodeFiles,
  renameFollowNotice,
  type EpisodeFileRename,
} from "./episodeLedgers";
import {
  carryAppearanceToRenamed,
  closeRenamedManuscript,
} from "./manuscriptEditor";

/**
 * 本文の `.txt` を `.md` にする（設計書6.12.1）。
 *
 * **名前を変える段は、中身を1文字も変えない。** 文字コードも改行も、
 * 書いた本文もそのまま残る。Markdownとして書き換えると（見出しを付ける、
 * 空行を詰めるなど）、それは原稿の改変になる。
 * **例外は投稿サイトの記法の取り込みだけ**（下の `importNotation`）——
 * `｜漢字《かんじ》` などをこの拡張機能の記法へ直すので、本文のバイトが変わる。
 * そこは原稿を守る書き戻し（`writeTextFilePreservingFormat`）を通す。
 *
 * ## 入口を独立させた理由
 *
 * **もとは「ルビを振る」を押したときにだけ現れる救済の道だった。**
 * `.txt` でルビを使おうとした作者へ「ルビは .md でしか使えません」と
 * 断ったうえで、その場で変換を申し出る形である（いまは .txt でもルビを
 * 振れる。0.64.6。.md に限るのは傍点とサイトのルビの取り込み）。
 *
 * **しかしMD化したい理由はルビだけではない**（プレビューで読みたい、
 * 見出しを使いたい）。作者から「どこから操作すればいいのでしょうか？」と
 * 訊かれた（2026-08-22）——**機能はあるのに辿り着けない**、
 * GitHubへ載せる入口と同じ形の抜けだった（5.7.9）。
 */

/** 同じフォルダーにある名前の一覧（拡張子込み） */
export async function siblingNames(filePath: string): Promise<string[]> {
  const dir = path.toUri(path.dirname(filePath));
  try {
    const entries = await vscode.workspace.fs.readDirectory(dir);
    return entries
      .filter(([, kind]) => kind === vscode.FileType.File)
      .map(([name]) => name);
  } catch {
    return [];
  }
}

/** もとの .txt が無く、同じ名前の .md だけが在るときの、その .md の名前 */
function convertedNameIn(filePath: string, names: readonly string[]): string | undefined {
  const source = path.basename(filePath).toLowerCase();
  if (names.some((name) => name.toLowerCase() === source)) return undefined;
  const target = `${source.slice(0, -path.extname(source).length)}.md`;
  return names.find((name) => name.toLowerCase() === target);
}

/** もうほかで .md に替わっている話（.txt は無く、同じ名前の .md だけがある）なら、その .md */
export async function alreadyMarkdown(filePath: string): Promise<string | undefined> {
  const name = convertedNameIn(filePath, await siblingNames(filePath));
  return name === undefined ? undefined : path.join(path.dirname(filePath), name);
}

/**
 * 作品一覧の右クリックとメニューから、1件だけ変換する。もう .md に替わっている話なら、そう言う
 * （知らせと傍点の道は、替わった .md をその場で開くので言わなくてよい）
 */
export async function convertOneFromMenu(filePath: string): Promise<string | undefined> {
  const already = await alreadyMarkdown(filePath);
  if (already !== undefined) {
    void vscode.window.showInformationMessage(
      `${path.basename(filePath)} は、もう ${path.basename(already)} に替わっています。`
    );
  }
  return convertOne(filePath);
}

/** 1件だけ変換する。変換後のパスを返す */
export async function convertOne(
  filePath: string
): Promise<string | undefined> {
  const names = await siblingNames(filePath);
  const decision = planConversion(filePath, names);
  if (!decision.plan) {
    /*
      **もう .md に替わっている話なら、断らずにその .md を返す。** 「読み仮名が入っています」の
      知らせは押すまで残るので、ほかの操作で替えたあとにも押せる。.txt はもう無く、上書きする
      物も無いのに「そちらの本文が消えます」と出していた（2026-12-27）
    */
    const already = decision.refusal === "target_exists" ? convertedNameIn(filePath, names) : undefined;
    if (already) {
      // 元の名前の面が残っていると、そこへ打って保存したときに .txt が復活する（未保存の面は閉じない）
      closeRenamedManuscript(filePath, path.join(path.dirname(filePath), already));
      return path.join(path.dirname(filePath), already);
    }
    void vscode.window.showErrorMessage(
      `変換できませんでした。${describeRefusal(decision.refusal!)}`
    );
    return undefined;
  }
  try {
    await renamePreservingContent(decision.plan);
  } catch (error) {
    void vscode.window.showErrorMessage(
      `変換できませんでした: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return undefined;
  }
  // **名前を変えたら、中のルビ・傍点も直す**（設計書6.12.4）
  const imported = await importNotation(decision.plan.to);
  // **パスで話を指す台帳（投稿状態など）も付け替える**（6.68.2。0.125.4）。
  // 拡張子が変わると相対パスも変わり、投稿済みの話が「未投稿」に見える
  const followed = await followRenamedEpisodeFiles([
    { fromPath: decision.plan.from, toPath: decision.plan.to },
  ]);
  const notice = renameFollowNotice(
    `${path.basename(filePath)} を ${path.basename(decision.plan.to)} にしました。` +
      describeImported([imported]),
    followed
  );
  if (notice.warn) void vscode.window.showWarningMessage(notice.text);
  else void vscode.window.showInformationMessage(notice.text);
  return decision.plan.to;
}

/** フォルダーの .txt をまとめて変換する。もとのファイルに当たる変換後のパスを返す */
export async function convertFolder(
  filePath: string
): Promise<string | undefined> {
  const dir = path.dirname(filePath);
  const names = await siblingNames(filePath);
  const targets = names
    .filter((name) => isPlainTextManuscript(name))
    .map((name) => path.join(dir, name))
    .sort();

  const { plans, skipped } = planFolderConversion(targets, names);
  if (plans.length === 0) {
    void vscode.window.showWarningMessage("変換できる .txt がありませんでした。");
    return undefined;
  }

  const done: string[] = [];
  const renamed: EpisodeFileRename[] = [];
  const failed: string[] = [];
  for (const plan of plans) {
    try {
      await renamePreservingContent(plan);
      done.push(plan.to);
      renamed.push({ fromPath: plan.from, toPath: plan.to });
    } catch (error) {
      // **1件失敗しても残りは進める。** 途中で止めると、
      // どこまで終わったのかが作者に分からない
      failed.push(
        `${path.basename(plan.from)}（${
          error instanceof Error ? error.message : String(error)
        }）`
      );
    }
  }

  // **名前を変えたら、中のルビ・傍点も直す**（設計書6.12.4）
  const imported = [];
  for (const target of done) imported.push(await importNotation(target));

  // **パスで話を指す台帳（投稿状態など）も付け替える**（6.68.2。0.125.4）。
  // 済んだ分だけを渡す（失敗した話の記録は元の名前のまま正しい）
  const followed = await followRenamedEpisodeFiles(renamed);
  const notes = [`${done.length}件を .md にしました。` + describeImported(imported)];
  if (skipped.length > 0) {
    notes.push(
      `${skipped.length}件は見送りました：` +
        skipped
          .map(
            (entry) =>
              `${path.basename(entry.file)}（${describeRefusal(entry.refusal)}）`
          )
          .join("、")
    );
  }
  if (failed.length > 0) {
    notes.push(`${failed.length}件は失敗：${failed.join("、")}`);
  }
  const notice = renameFollowNotice(notes.join(" "), followed);
  if (notice.warn) void vscode.window.showWarningMessage(notice.text);
  else void vscode.window.showInformationMessage(notice.text);

  const mine = plans.find((plan) => plan.from === filePath);
  // 名前を替えられなかった話の .md は無い
  return mine && done.includes(mine.to) ? mine.to : done[0];
}

/**
 * 名前だけを変える。
 *
 * **中身を読み書きしない。** 読んで書き直すと、文字コードや改行の
 * 扱いを1つ間違えただけで原稿が壊れる。名前を変えるだけなら、
 * 中身に触れる余地がそもそも無い。
 */
export async function renamePreservingContent(
  plan: ConversionPlan
): Promise<void> {
  /*
    **開いている画面の見た目を、新しい名前のほうへ持って行く**
    （0.51.5。0.47.9 の積み残し⑦。設計書6.25.5）。

    見た目（縦横・大きさ・組んで書く）は原稿ごとに覚える値なので、
    名前が変わると宛先も変わり、開き直したときに設定の既定へ戻る。
    中身は同じ原稿なのに縦書きが横書きになるので、作者から見れば壊れている。

    **名前を変える前に呼ぶ。** 変えたあとでは、元の名前の画面はもう閉じている。
    ここは変換の唯一の口なので、1件でもフォルダーまるごとでもここを通る。
  */
  carryAppearanceToRenamed(plan.from, plan.to);

  await vscode.workspace.fs.rename(path.toUri(plan.from), path.toUri(plan.to), {
    // **上書きしない。** 既にあるなら planConversion が止めているが、
    // その後に作られている場合もある
    overwrite: false,
  });

  /*
    **名前が変わったら、元の名前で開いている面を閉じる**（0.75.4）。

    これまでは**MD化の促し（6.12.6）だけ**が閉じており、詳細メニューや
    右クリックからの変換では面が残っていた。残った面はもう無いファイルを
    指しているので、そこへ打って保存すると**消えたはずの `.txt` が復活する**。

    **変換が済んでから閉じる。** 名前を変える前に閉じると、`fs.rename` が
    失敗したときに面だけが消える。**閉じるのは新しい `.md` を開く前**でよい
    （促しもその順で、あとにすると開いた面が `dispose` に巻き込まれる）。
  */
  closeRenamedManuscript(plan.from, plan.to);
}

/**
 * すでに入っているルビ・傍点を、この拡張機能の書き方へ直す（設計書6.12.4）。
 *
 * 作者の指示（2026-08-23）：「テキスト形式の中にルビや傍点がすでにある
 * ときは、MD形式に変換してください」。
 *
 * **投稿サイトから持ってきた本文には、すでに `｜漢字《かんじ》` が入って
 * いる。** 名前を `.md` に変えただけでは、プレビューでルビとして表示されず、
 * 「ルビを振る」の対象にもならない。**MD化の意味が半分しかない。**
 *
 * ## ここだけは中身を書き換える
 *
 * 名前を変えるだけの処理（`renamePreservingContent`）と違い、本文の
 * バイトが変わる。だから**原稿を守る手順をそのまま通す**——
 * 読み込み時のハッシュを照合し、文字コードと改行を保って書き戻す
 * （`writeTextFilePreservingFormat`。設計書5.4.1）。
 *
 * @returns 直した件数。0なら書き込んでいない
 */
export async function importNotation(
  filePath: string
): Promise<{ ok: boolean; ruby: number; emphasis: number; reason?: string }> {
  let content;
  try {
    content = await readTextFile(filePath);
  } catch (error) {
    return {
      ok: false,
      ruby: 0,
      emphasis: 0,
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  const counts = countSiteNotation(content.text);
  if (counts.ruby === 0 && counts.emphasis === 0) {
    return { ok: true, ruby: 0, emphasis: 0 };
  }

  const converted = fromSiteNotation(content.text);
  if (converted === content.text) return { ok: true, ruby: 0, emphasis: 0 };

  const result = await writeTextFilePreservingFormat(
    filePath,
    converted,
    content,
    content.hash
  );
  if (!result.ok) {
    return { ok: false, ruby: 0, emphasis: 0, reason: describeWriteFailure(result) };
  }
  return { ok: true, ruby: counts.ruby, emphasis: counts.emphasis };
}

/**
 * 直したルビ・傍点の件数を、報告へ添える。
 *
 * **0件なら何も足さない。** ルビの入っていない本文で「ルビ0件」と
 * 出しても、読ませるだけ無駄である。
 */
function describeImported(
  results: ReadonlyArray<{
    ok: boolean;
    ruby: number;
    emphasis: number;
    reason?: string;
  }>
): string {
  const ruby = results.reduce((total, entry) => total + entry.ruby, 0);
  const emphasis = results.reduce((total, entry) => total + entry.emphasis, 0);
  const failed = results.filter((entry) => !entry.ok);

  const parts: string[] = [];
  if (ruby > 0) parts.push(`ルビ${ruby}件`);
  if (emphasis > 0) parts.push(`傍点${emphasis}件`);

  const notes: string[] = [];
  if (parts.length > 0) {
    notes.push(`${parts.join("と")}を、この拡張機能の書き方へ直しました。`);
  }
  if (failed.length > 0) {
    // **黙って諦めない。** 名前は変わったのに中身が直っていない状態なので、
    // 作者は「ルビを取り込む」を自分で押す必要がある
    notes.push(
      `${failed.length}件は中の記法を直せませんでした（${
        failed[0].reason ?? "理由なし"
      }）。「投稿サイトルビ取込」からやり直せます。`
    );
  }
  return notes.length > 0 ? ` ${notes.join(" ")}` : "";
}

function describeWriteFailure(result: WriteTextFileResult): string {
  if (result.ok) return "";
  switch (result.reason) {
    case "unsaved_changes":
      return "開いたまま直していない変更があります（保存してからお試しください）";
    case "conflict_markers":
      return "競合の印（<<<<<<<）が残っています";
    case "modified_externally":
      return "読み込んだあとに、他の場所から変更されました";
    default:
      return result.detail ?? "書き込めませんでした";
  }
}

/**
 * 操作メニューから呼ぶ。**何を対象にするかを、まず決める。**
 *
 * ファイルを右クリックしたときは対象が決まっているので訊かない
 * （`convertOne` を直に呼ぶ）。メニューから押したときは、いま開いている
 * 1件なのか本文まるごとなのかが分からないので、そこだけ選んでもらう。
 */
export async function convertToMarkdown(work: WorkEntry): Promise<boolean> {
  const active = vscode.window.activeTextEditor;
  const activePath = active ? fromUri(active.document.uri) : undefined;
  // 前に出ているのが別の作品の話なら、候補にしない（選んだ作品のつもりで別の原稿の名前を変えさせない）
  const activeIsText =
    activePath !== undefined &&
    isPlainTextManuscript(activePath) &&
    path.isPathInside(work.folderPath, activePath);

  const folder = await manuscriptFolder(work);
  const count = await countPlainText(folder);

  const items: Array<
    vscode.QuickPickItem & { choice?: "folder" | "one" }
  > = [];

  if (count > 0) {
    items.push({
      label: "$(files) この作品の本文をまとめて .md にする",
      description: `${count}件`,
      detail: `${folder} の中の .txt が対象です`,
      choice: "folder",
    });
  }
  if (activeIsText && activePath) {
    items.push({
      label: "$(file) いま開いているファイルだけ .md にする",
      description: path.basename(activePath),
      detail: activePath,
      choice: "one",
    });
  }

  if (items.length === 0) {
    void vscode.window.showInformationMessage(
      "変換できる .txt が見つかりませんでした。本文がすでに .md か、本文フォルダーが空です。"
    );
    return false;
  }

  const picked = await showQuickPickKeepingFocus<
    vscode.QuickPickItem & { choice?: "folder" | "one" }
  >([...items, cancelItem()], {
    title: "本文を .md にする",
    placeHolder: "名前を .md に変え、ルビ・傍点の書き方を直します",
    ignoreFocusOut: true,
  });
  if (!picked || isCancelItem(picked) || !picked.choice) return false;

  if (picked.choice === "one" && activePath) {
    return Boolean(await convertOneFromMenu(activePath));
  }

  // **まとめて変えるときは、件数を見せてから確認する。**
  // 名前が変わるとGitからは「消して作った」に見えるので、
  // 何件動くのかを知らせてから実行する
  const answer = await vscode.window.showWarningMessage(
    `${count}件の .txt を .md にしますか？`,
    {
      modal: true,
      detail: [
        // **できない約束をしない**（0.51.6。作者の実機報告 2026-09-08）。
        // ここは以前「中身は1文字も変えません」「名前を .txt に戻すだけで
        // 元どおりです」と言っていたが、**どちらも事実と違う**——
        // 0.16.0 から、投稿サイトの書き方のルビ・傍点を直すようになっている
        // （設計書6.12.4）。名前を戻しても記法は戻らない。
        // **作者の原稿についての約束**なので、実際の動きに合わせる。
        "名前を .md に変えます。文字コードと改行はそのままです。",
        "本文に投稿サイトの書き方のルビ・傍点（｜漢字《かんじ》・《《強調》》）が" +
          "あれば、この拡張機能の書き方へ直します（字そのものは変えません）。",
        "直す前の本文は、同じ場所の .novelai-recovery にバックアップが残ります。",
        "",
        "同じ名前の .md がすでにあるものは、上書きせずに飛ばします。",
      ].join("\n"),
    },
    "変換する"
  );
  if (answer !== "変換する") return false;

  // フォルダーの中の1件を起点にすれば、そのフォルダーがまるごと対象になる
  const names = await vscode.workspace.fs.readDirectory(path.toUri(folder));
  const first = names.find(
    ([name, kind]) =>
      kind === vscode.FileType.File && isPlainTextManuscript(name)
  );
  if (!first) return false;
  return Boolean(await convertFolder(path.join(folder, first[0])));
}

/**
 * 本文の置き場。
 *
 * **本文フォルダーが無ければ（空で、直下に原稿があっても）、作品フォルダーの
 * 直下を見る**。判定は一覧の走査と同じ `resolveManuscriptDir`（話数ファイルを
 * 直に置く作者がいる）。
 */
async function manuscriptFolder(work: WorkEntry): Promise<string> {
  let config;
  try {
    config = await readWorkConfig(work);
  } catch {
    config = undefined;
  }
  return resolveManuscriptDir(workPaths(work, config));
}

async function countPlainText(folder: string): Promise<number> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(
      path.toUri(folder)
    );
    return entries.filter(
      ([name, kind]) =>
        kind === vscode.FileType.File && isPlainTextManuscript(name)
    ).length;
  } catch {
    return 0;
  }
}
