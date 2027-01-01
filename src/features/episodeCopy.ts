import { readMemoMarkers } from "../core/memoMarkerStore";
import * as vscode from "vscode";
import * as path from "../core/paths";
import type { EpisodeFile, WorkEntry } from "../models/types";
import { extractEpisodeParts } from "../core/episodeCopy";
import { convertForPosting } from "../core/postingConvert";
import { keptParensFor } from "./parenRubyNotice";
import { showPostingCopyNotice } from "./postingCopyNotice";
import { readTextFile } from "../core/textFile";
import { checkSubtitleRetitle, currentFileTitle } from "../core/episodeRenameName";
// 貼り付け先を訊く画面は1つにする（写すと、片方だけ選べる先が増える）
import { pickPostingTarget } from "./ruby";
import { registeredPostingSites } from "./postingCopyRegistered";
// 合本かどうかの判断と、話の選ばせ方は1か所に置く（写しを作らない）
import {
  collectedEpisodeLabel,
  pickCollectedEpisode,
} from "./pickCollectedEpisode";
import { readWorkFormat } from "../core/workFormatStore";
import { recordEdit } from "../core/actorContext";
import { editHistoryFile } from "../core/editHistoryFormat";
import { logFailure, useLogFile } from "../core/logger";
import { formatChapterLabel, stripChapterLabel } from "../core/episodeLabel";
import { notifyDone } from "../views/notify";
import { askText } from "../views/dialogs";
import { followEpisodeFileRenames, renameFollowNotice } from "./episodeLedgers";
import { noteCoverFileName } from "../core/noteCover";
import { ownWriteOf } from "../core/runningSaves";
import { scanWork } from "../core/scanner";
import {
  carryAppearanceToRenamed,
  closeRenamedManuscript,
} from "./manuscriptEditor";
import { moveNoteCover } from "./noteCoverHost";

/**
 * 話のサブタイトル・本文をコピーする／ファイル名にサブタイトルを付ける
 * （設計書6.2.3）。
 *
 * **投稿するときの手作業を減らす。** 投稿欄はサブタイトルと本文が別々の
 * 入力になっている。毎話、ファイルを開いてヘッダーを避けて本文を選んで、
 * ルビを書き換えて……を繰り返すのは、書く時間を削る。
 */

/** サブタイトルだけをクリップボードへ */
export async function copySubtitle(episode: EpisodeFile): Promise<void> {
  const parts = await read(episode);
  if (!parts) return;

  if (!parts.subtitle) {
    void vscode.window.showWarningMessage(
      `${episode.fileName} からサブタイトルを読み取れませんでした。` +
        "ファイルの中の【タイトル】か、ファイル名から読み取ります。"
    );
    return;
  }
  await vscode.env.clipboard.writeText(parts.subtitle);
  notifyDone(
    `「${parts.subtitle}」をコピーしました。`
  );
}

/**
 * 本文を、投稿サイトの形にしてクリップボードへ。
 *
 * **原稿には触らない。** 貼り付ける先はサイトの投稿欄であって、
 * 手元の原稿を投稿サイト記法へ変えてしまうと次に書くときに困る（6.12.1）。
 */
export async function copyBodyForPosting(
  /** 登録してある投稿先を先頭に出すために要る（設計書6.68.2） */
  work: WorkEntry,
  episode: EpisodeFile
): Promise<void> {
  const parts = await read(episode);
  if (!parts) return;

  /*
    **合本（1ファイルに全話）なら、どの話かを訊く**（設計書6.12.1）。

    この入口はファイルを名指しするだけで、カーソルが無い——どの話に
    用があるのかを知る手立てが無い。訊かずに1話目にすると、押した人には
    取り違えたことが分からない。以前は**全話が区切り行と頭書きごと**
    クリップボードへ入っていた（2026-09-12）。
  */
  const format = await readWorkFormat(work);
  const picked = await pickCollectedEpisode(parts.text, format);
  // **取りやめたら何もしない**（`null` は「合本ではない」で、別物）
  if (picked === undefined) return;
  const body = picked ? picked.body : parts.body;

  /*
    **訊くのは貼り付け先だけ。1度だけ**（設計書6.12.4）。

    以前は「どの形で書き出すか（記法）」を訊いてから、傍点が入っている
    ときだけ「どのサイトへ貼るか」を訊く2段だった。1段目は記法を訊いて
    おり、作者は自分の貼り付け先がどの記法に当たるのかを逆算させられて
    いた。**サイトが決まれば記法は決まる**（`POSTING_SITES`）。
    傍点の有無で訊く回数が変わるのも、作者からは「なぜ今日は2回訊かれる
    のか」が分からない。
  */
  const target = await pickPostingTarget(await registeredPostingSites(work));
  if (!target) return;

  // 貼り付け先ごとの分岐は変換の側にある（`convertForPosting`、設計書6.84）
  // ——noteはMarkdownをそのまま解釈するので、記法の置き換えだけでは足りない
  // **1話まるごとなので、前後の空行は落とす**（設計書6.84）。ヘッダーを
  // 外した本文はその直後の空行から始まることが多く、そのまま貼ると
  // 投稿欄の1行目が空いた状態で公開される
  const conversion = convertForPosting(body, target, {
    trimEdges: true,
    // 作品のメモの印（設計書6.40.8）。壊れた設定では投げる——黙って既定にすると選んだ印の行が出る
    memoMarkers: await readMemoMarkers(work),
    keptParens: await keptParensFor(work, target.site),
  });
  if (!conversion.text) {
    void vscode.window.showWarningMessage(
      `${episode.fileName} に本文が見つかりませんでした。`
    );
    return;
  }

  await vscode.env.clipboard.writeText(conversion.text);
  /*
    **何をコピーしたかを出す**（設計書6.12.1）。合本は話を選ばせるので、
    取り違えにその場で気づけるよう、話が分かる言い方にする。
    **合本でないときの文言は変えない**——覚えている言葉を一緒に変えない。
  */
  const what = picked ? collectedEpisodeLabel(picked, format) : "本文";
  await showPostingCopyNotice({
    conversion,
    source: body,
    sourcePath: episode.filePath,
    collected: picked ?? undefined,
    site: target.site,
    work,
    summary:
      `${what}（${conversion.text.length.toLocaleString("ja-JP")}字）を` +
      `${target.label}の書き方でコピーしました。原稿は変更していません。`,
    // この入口は以前から通知で出していた（出し方を変えない）
    withoutButtons: "popup",
  });
}

/**
 * ファイル名にサブタイトルを付ける・付け直す（設計書6.68.2）。
 *
 * **話数の部分は変えない。** そこは並び順を決めており、変えると
 * 作品の順序が崩れる。題の部分だけを足す・入れ替える。
 *
 * 本文の【タイトル】から読んだ題が、いまファイル名に付いている題と違えば、確認の窓で
 * その名前を見せる（［変える］か［打ち直す］）。同じとき・【タイトル】が読めないときは、
 * 題を打つ入力欄を出す（すでに題の付いた話でも付け直せるように。2026-11-22 作者の答え）。
 * 中身（本文の【タイトル】）は変えない。
 *
 * @returns 名前を変えたか
 */
export async function renameWithSubtitle(
  work: WorkEntry,
  episode: EpisodeFile
): Promise<boolean> {
  const parts = await read(episode);
  if (!parts) return false;

  // **題から話数を落としてから足す。** 投稿サイトのヘッダーには
  // 「第15話　イジメっ子襲撃」と話数込みで入っている。そのまま足すと
  // `episode_0015_第15話　イジメっ子襲撃.txt` になり、**話数が二重になる**
  // （2026-08-21、作者の指摘）。一覧の見出しは既に `stripChapterLabel` を
  // 通しているのに、ここだけ通っていなかった
  const label = formatChapterLabel(episode);
  const subtitle = stripChapterLabel(parts.subtitle, label);

  // **いまファイル名に付いている題は、ファイル名から読む。** `episode.subtitle` は
  // 走査（scanner.ts）がファイル名に題が無いと【タイトル】で埋めるので、それを渡すと
  // 「既に付いている」と取り違えて止まる（2026-11-04 画面テストで見つかった）
  const nameSubtitle = currentFileTitle(episode.fileName);
  // 【タイトル】から作った名前も、話数・日付・種類が変わるなら確認の窓を出さず打つ欄へ回す
  const fromBodyCheck = subtitle ? checkSubtitleRetitle(episode.fileName, subtitle) : undefined;
  const fromBody = fromBodyCheck?.ok ? fromBodyCheck.fileName : undefined;

  if (fromBody) {
    const answer = await vscode.window.showWarningMessage(
      "ファイル名を変えます。",
      {
        modal: true,
        detail:
          `${episode.fileName}\n  ↓\n${fromBody}\n\n` +
          "変わるのは名前だけです。内容は変わりません。\n" +
          "話数の部分（並び順を決めている部分）はそのまま残します。",
      },
      "変える",
      "打ち直す"
    );
    if (answer === "変える") {
      return applyEpisodeRename(work, episode, fromBody, "ファイル名にサブタイトルを付けた", fromBody);
    }
    if (answer !== "打ち直す") return false;
  }

  // 打つ欄の初めの値：【タイトル】から読めた題、無ければいまファイル名に付いている題
  const typed = await askText({
    title: `${episode.fileName} のサブタイトル`,
    value: subtitle?.trim() || nameSubtitle || "",
    validateInput: (value) => {
      const check = checkSubtitleRetitle(episode.fileName, stripChapterLabel(value, label) ?? "");
      return check.ok ? undefined : check.reason;
    },
  });
  if (typed === undefined) return false;
  const check = checkSubtitleRetitle(episode.fileName, stripChapterLabel(typed, label) ?? "");
  if (!check.ok) {
    void vscode.window.showInformationMessage(check.reason);
    return false;
  }
  return applyEpisodeRename(
    work,
    episode,
    check.fileName,
    "ファイル名のサブタイトルを付け直した",
    `${episode.fileName} → ${check.fileName}`
  );
}

/** 書いている途中の保存を待つ上限。返ってこない保存のために、作者の改名を止めたままにしない */
const OWN_WRITE_WAIT_MS = 10_000;

/**
 * 話のファイルの名前を変え、パスで話を指す記録を付け替える（名前を変える道はここを通す）。
 *
 * 開いている原稿エディターの見た目の持ち越し → 上書きしない改名 → 古い名前の面を閉じる →
 * 扉絵 → 編集の記録 → 記録の付け替え（章立て・本の設計図・年表・投稿状態・読みの辞書・
 * 話数の無い話の各話あらすじ） → 知らせ、の順。
 */
export async function applyEpisodeRename(
  work: WorkEntry,
  episode: EpisodeFile,
  next: string,
  action: string,
  /** 編集の記録の詳細。サブタイトルを付けたときは元の名前が読めるので新しい名前だけ */
  detail: string,
  options: {
    /** 済んだ知らせの文（記事の題からの自動は、元の名前も書く）。省くと「○○ に変えました。」 */
    doneText?: string;
    /** 名前が変わったらすぐ呼ぶ（記録の付け替えは続くので、面の開き直しを待たせない） */
    onRenamed?: (target: string) => void;
    /** 呼ぶ側が持っている話の一覧。省くと、扉絵のある記事では作品を走査する */
    episodes?: readonly EpisodeFile[];
  } = {}
): Promise<boolean> {
  const target = path.join(path.dirname(episode.filePath), next);
  /*
    英字の大小だけの違いは、Windows では同じ1つのファイル。古い名前の面も新しい名前の面も同じ鍵なので、
    閉じると開いたばかりの新しい面まで閉じる。閉じなくても、保存先は同じファイルのまま
  */
  const caseOnly = path.isSamePath(episode.filePath, target);
  // 記事の題をファイル名へ反映する機能が書いている途中なら、書き終わりを待つ（無ければ待ちを挟まない）
  const writing = ownWriteOf(path.pathKeyForComparison(episode.filePath));
  if (writing) {
    await Promise.race([
      writing.catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, OWN_WRITE_WAIT_MS)),
    ]);
  }
  try {
    // **開いている原稿エディターの見た目を新しい名前へ持って行く**
    // （.md 化と同じ手当て。名前を変える前に取る。設計書6.25.5）
    if (!caseOnly) carryAppearanceToRenamed(episode.filePath, target);
    // **上書きしない。** 同じ名前があれば失敗させる
    await vscode.workspace.fs.rename(
      path.toUri(episode.filePath),
      path.toUri(target),
      { overwrite: false }
    );
    // 古い名前の面を閉じる（残すと保存で消えたはずのファイルが復活する。6.12.1）
    if (!caseOnly) closeRenamedManuscript(episode.filePath, target);
  } catch (error) {
    void vscode.window.showErrorMessage(
      `名前を変えられませんでした: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    // **記録の直前に書き先を向ける**（0.43.3 と同じ）
    useLogFile(work.folderPath);
    logFailure(`${action}改名に失敗`, {
      ファイル: episode.fileName,
      新しい名前: next,
    });
    return false;
  }

  // 面を開き直す前に動かす（あとだと、枠が空のまま開く）。失敗しても改名は済んでいる
  const coverProblem = await followNoteCover(work, episode.filePath, target, options.episodes);
  options.onRenamed?.(target);

  await recordEdit(work, {
    actor: "author",
    action,
    // **改名したあとの場所で残す**（0.130.4）。名前だけだとほかの章の同じ名前の話と
    // 取り違え、元の場所で残すと改名した話のタイムラインに出ない。
    file: editHistoryFile(work.folderPath, target),
    detail,
  });
  // **パスで話を指す台帳（投稿状態など）も付け替える**（6.68.2。0.125.4）。
  // 付け替えないと、投稿済みの話が「未投稿」に見える
  const summary = await followEpisodeFileRenames(work, [
    { fromPath: episode.filePath, toPath: target },
  ]);
  const notice = renameFollowNotice(options.doneText ?? `${next} に変えました。`, summary);
  // 扉絵の理由は同じ1枚に添える（知らせを何枚も重ねない）。済まなかったことを先に書く
  if (notice.warn || coverProblem) {
    void vscode.window.showWarningMessage(`${coverProblem ?? ""}${notice.text}`);
  } else notifyDone(notice.text);
  return true;
}

/** 記事の扉絵を新しい名前へ連れて行く（設計書6.69）。作者に伝える理由があれば返す */
async function followNoteCover(
  work: WorkEntry,
  from: string,
  to: string,
  known: readonly EpisodeFile[] | undefined
): Promise<string | undefined> {
  try {
    return await moveNoteCover(work, from, to, async () => {
      // 扉絵の名前は、保存先が大小を分けないことがあるので小文字でそろえて比べる
      const cover = noteCoverFileName(from).toLowerCase();
      try {
        const scan = known ? undefined : await scanWork(work);
        // 読めないフォルダーの記事が使っているかもしれない。下の「分からないとき」と同じ側へ倒す
        if (scan?.unreadableFolders?.length) return true;
        return (known ?? scan?.episodes ?? []).some(
          (one) =>
            !path.isSamePath(one.filePath, from) &&
            !path.isSamePath(one.filePath, to) &&
            noteCoverFileName(one.filePath).toLowerCase() === cover
        );
      } catch {
        // 分からないときは写す側へ倒す（余分な1枚は残るが、ほかの記事の扉絵は消えない）
        return true;
      }
    });
  } catch (error) {
    useLogFile(work.folderPath);
    logFailure("扉絵の名前を合わせられませんでした", {
      ファイル: path.basename(from),
      理由: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

async function read(
  episode: EpisodeFile
): Promise<
  // `text`（生の全文）は、合本から1話を取り出すために要る（設計書6.12.1）
  { subtitle: string | null; body: string; text: string } | undefined
> {
  try {
    const file = await readTextFile(episode.filePath);
    const parts = extractEpisodeParts(file.text, episode.subtitle);
    return { ...parts, text: file.text };
  } catch {
    void vscode.window.showErrorMessage(
      `${episode.fileName} を読み込めませんでした。`
    );
    return undefined;
  }
}
