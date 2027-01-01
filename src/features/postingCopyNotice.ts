import * as vscode from "vscode";
import { rememberLineChecked } from "./postingLineCheck";
import * as path from "../core/paths";
import { noteCopyMessage, type PostingConversion } from "../core/postingConvert";
import { pathExists } from "../core/fileSystem";
import { logFailure, useLogFile } from "../core/logger";
import { postingSiteInfo, type PostingSiteId } from "../models/posting";
import type { WorkEntry } from "../models/types";
import { revealFolder } from "../views/openDocument";
import { notifyDone } from "../views/notify";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import {
  canDrawPostedRange,
  copiedEpisodeDoubt,
  postingPageFor,
  revisionPageFor,
  type CopiedEpisode,
  type PostingPage,
} from "./postingCopyRegistered";
import { openSiteLink } from "./openSiteLink";
import { longNarouRubyNotice } from "../core/narouRuby";
import { parenRubyCopyNotice } from "./parenRubyNotice";

/**
 * 「コピー（投稿サイト用）」のあとの知らせ（設計書6.84）。
 *
 * **noteだけ、言うことが増える。** noteの本文欄はMarkdownをそのまま
 * 解釈するが、**題名・目次・画像は貼り付けでは入らない**。そこを黙って
 * いると、貼ったあとで「画像が消えた」と探すことになる。
 *
 * **投稿ページを開くボタンを添える**（作者の依頼、2026-09-23）。コピーの
 * 次にすることは、そのサイトの投稿欄を開いて貼ることだからである。
 * もう出した話では、新しい話のページではなく編集画面か管理画面を開く
 * （決め方は `postingCopyRegistered.ts` の `postingPageFor`）。**押したときだけ開く**——
 * 勝手に開かないし、投稿サイトへは何も書き込まない（6.68.1）。
 *
 * 件数と次の操作（ボタン）を伴うので、**ボタンがあるときは通知**で出す
 * （設計書6.81の規則3）。ボタンが1つも無いほかの3サイトはこれまでどおりで、
 * **文言も出し方も変えない**——覚えている言葉を一緒に変えない。
 *
 * **押されるのを待たずに戻る。** ボタン付きの通知は、閉じられるまで
 * 返事が来ない（通知センターへ沈んだだけでは来ない）。待つと、コピーを
 * 「済んだ」と数える側（画面で指しながらの案内、設計書6.104）が、
 * 作者が通知を閉じるまで止まる。
 */
export async function showPostingCopyNotice(input: {
  conversion: PostingConversion;
  /** note以外のときの知らせの文。入口ごとの文言をそのまま使う */
  summary: string;
  /** 1話まるごとを写したときの、変換する前の本文。選んだ所だけのコピーでは渡さない */
  source?: string;
  /**
   * ボタンが1つも無いときの出し方。既定はステータスバー（`notifyDone`）。
   * **作品一覧の右クリックだけは、以前から通知で出していた**ので `"popup"`
   * ——出し方を入口ごとに変えないまま、ここへ寄せる
   */
  withoutButtons?: "status" | "popup";
  /**
   * コピー元のファイルの場所。**画像の在り処を組み立てるために要る**
   * （本文に書いてあるのは、たいてい相対パス）。分からなければ渡さない
   */
  sourcePath?: string;
  /** 合本から1話を写したときの、その話。投稿済みかを話ごとに引くため */
  collected?: CopiedEpisode["collected"];
  /** 貼り付け先のサイト。記法だけで決まる書き出し先（別記法・HTML）には無い */
  site?: PostingSiteId;
  /** 台帳を読むための作品。引けなければ渡さない（ボタンが出ないだけ） */
  work?: WorkEntry;
}): Promise<void> {
  // **済んだ記録（`notifyDone`）を、コピーした作品のログへ**（0.81.4）。
  // 作品が引けないときは向け直さない（呼ぶ側が向けた先を残す）
  if (input.work) useLogFile(input.work.folderPath);
  const { work, site } = input;
  const copied: CopiedEpisode = { sourcePath: input.sourcePath, collected: input.collected };
  const page = await postingPageFor(work, site, copied);
  const openPage = page && site ? openPageLabel(site, page) : undefined;
  const openPicked = async (): Promise<void> => {
    if (work && site) await openPageFor(work, site, copied);
  };

  const note = input.conversion.note;
  if (!note) {
    const parens = input.source === undefined ? undefined : await parenRubyCopyNotice(work, input.source, site);
    const summary = input.summary + (longNarouRubyNotice(input.conversion.text, site) ?? "");
    // 直す所のある知らせは、すぐ消える帯に出さない
    const popup = input.withoutButtons === "popup" || summary !== input.summary;
    const openParens = "丸括弧ルビ一覧";
    const buttons = [...(openPage ? [openPage] : []), ...(parens ? [openParens] : [])];
    if (buttons.length === 0) {
      if (popup) {
        void vscode.window.showInformationMessage(summary);
      } else {
        notifyDone(input.summary);
      }
      return;
    }
    whenPicked(
      input.work,
      vscode.window.showInformationMessage(summary + (parens ?? ""), ...buttons),
      async (picked) => {
        if (picked === undefined) return;
        if (picked === openPage) await openPicked();
        if (picked === openParens) await vscode.commands.executeCommand("novelai.openParenRuby", { type: "work", work });
      }
    );
    return;
  }

  const copyTitle = "題名をコピー";
  const openImages = "画像のフォルダーを開く";
  const imagePath = await firstImagePath(
    input.sourcePath,
    note.images[0]?.path
  );

  const buttons: string[] = [];
  if (note.title) buttons.push(copyTitle);
  if (imagePath) buttons.push(openImages);
  // 題名・画像のあとに並べる。noteで先に要るのは、貼ったあとの手当てのほう
  if (openPage) buttons.push(openPage);

  whenPicked(
    input.work,
    vscode.window.showInformationMessage(
      noteCopyMessage(note, input.conversion.text.length),
      ...buttons
    ),
    async (picked) => {
      if (picked === copyTitle && note.title) {
        // **本文を上書きする。** 題名欄へ入れるのは本文を貼ったあとなので、
        // ここで持ち替えるのがいちばん手数が少ない
        await vscode.env.clipboard.writeText(note.title);
        // 押されるのは知らせが沈んだあとのことが多い。**その間にほかの操作が
        // 書き先を変えている**ので、記録の直前に向け直す（0.81.4）
        if (input.work) useLogFile(input.work.folderPath);
        notifyDone(`題名「${note.title}」をクリップボードへ入れました。`);
        return;
      }
      if (picked === openImages && imagePath) {
        // ドラッグ＆ドロップでnoteへ上げられるように、置き場所を見せる
        await revealFolder(imagePath);
        return;
      }
      if (picked && picked === openPage) await openPicked();
    }
  );
}

/**
 * 通知のボタンが押されたら動かす。**押されるのを待たない**（上の説明）。
 *
 * 待たない代わりに、**失敗を握りつぶさない**。呼んだ側はもう戻っているので、
 * ここで記録して作者に伝える。
 */
function whenPicked(
  /** 記録の書き先（作品のログファイル）。引けなければ既定の場所へ */
  work: WorkEntry | undefined,
  shown: Thenable<string | undefined>,
  act: (picked: string | undefined) => Promise<void>
): void {
  void Promise.resolve(shown)
    .then(act)
    .catch((error: unknown) => {
      // **記録の直前に書き先を向ける**（postingCopyRegistered.ts と同じ）
      useLogFile(work?.folderPath);
      logFailure("投稿サイト用のコピー：知らせのボタン", {
        work: work?.title,
        error,
      });
      void vscode.window.showWarningMessage(
        "ボタンの操作をやり遂げられませんでした。詳しくはログを見てください。"
      );
    });
}

/** ボタンの名前。押すと開く画面を言う */
function openPageLabel(site: PostingSiteId, page: PostingPage): string {
  const { label } = postingSiteInfo(site);
  if (page.kind === "new") return `${label}の投稿ページを開く`;
  if (page.page.kind === "episode") return `${label}の編集画面を開く`;
  return page.page.kind === "work" ? `${label}の管理画面を開く` : `${label}の作品一覧を開く`;
}

/**
 * ボタンが押されたときに開く。**どこを開くかは、押された時点の台帳で決め直す**——知らせは沈んだまま
 * 残るので、押すまでの間に「投稿しました」が記録されていることがある。
 *
 * 出したかどうかを記録から言えないときは、先に訊く。答えなければ何も開かない（公開済みの話を新しい話の
 * ページへ貼ると、同じ話が2本公開される。作者の実機 2026-12-24）。「もう出している」と答えても、ここでは台帳に
 * 書かない——コピーは投稿の記録を付ける入口ではないため。書くのは「どの話まで」の一覧で選んだときだけ
 */
async function openPageFor(
  work: WorkEntry,
  site: PostingSiteId,
  copied: CopiedEpisode
): Promise<void> {
  const { label } = postingSiteInfo(site);
  const page = await postingPageFor(work, site, copied);
  if (page?.kind === "revise") return openPostingPage(page.page.url);
  if (!page) {
    void vscode.window.showInformationMessage(
      `${label}の、開く画面を決められませんでした。もう投稿した話なら、${label}で編集画面を開いて貼り替えてください。`
    );
    return;
  }
  const doubt = await copiedEpisodeDoubt(work, site, copied);
  if (doubt === "none") return openPostingPage(page.url);

  const canDraw = await canDrawPostedRange(work, copied);
  const picked = await showQuickPickKeepingFocus(
    [
      ...(canDraw
        ? [
            {
              label: "$(list-ordered) もう公開している",
              detail: "どの話まで公開したかを、次の一覧で選びます",
              range: true,
            },
          ]
        : []),
      {
        label: canDraw ? "$(edit) 記録せずに、この話を直す画面を開く" : "$(edit) もう公開している",
        detail: "この話を直す画面を開きます",
        posted: true,
      },
      { label: "$(rocket) まだ出していない", detail: "新しい話の投稿ページを開きます", posted: false },
      cancelItem(),
    ],
    {
      title: `コピーした話を、${label}へもう出していますか`,
      placeHolder:
        doubt === "oldLine"
          ? "まとめて付けた「投稿済み」が正しいかを確かめます"
          : "投稿の記録からは分かりませんでした",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked)) return;
  if ("range" in picked && copied.sourcePath) {
    // 記録を足すのは、作者がこの一覧で選んだときだけ。どちらの画面かは、足した記録で決め直す
    const { drawPostedRange } = await import("./postingKit.js");
    if (!(await drawPostedRange(work, site, copied.sourcePath))) return;
    const settled = await postingPageFor(work, site, copied);
    if (settled) await openPostingPage(settled.kind === "revise" ? settled.page.url : settled.url);
    return;
  }
  if (!("posted" in picked)) return;
  if (!picked.posted) {
    if (doubt === "oldLine") await rememberLineChecked(work.id, [site]);
    return openPostingPage(page.url);
  }
  const revision = await revisionPageFor(work, site, copied);
  if (revision) return openPostingPage(revision.url);
  void vscode.window.showInformationMessage(
    `${label}の、この話の編集画面を開いて貼り替えてください（こちらからは開けませんでした）。`
  );
}

/**
 * 投稿サイトの画面を開く。**既定のブラウザ**で開く（特定のブラウザを決め打ちしない）。
 *
 * **開くだけ。** ページの中身は読まないし、貼り付けも投稿も作者がする（6.68.1）。
 */
async function openPostingPage(url: string): Promise<void> {
  // Chrome でなければ初回だけ案内してから開く（`openSiteLink`）
  await openSiteLink(url);
}

/** Windowsの絶対パス（`C:\…`）。**URLの仕組み（scheme）と見分ける** */
const DRIVE_LETTER = /^[A-Za-z]:[\\/]/;

/**
 * 本文に書いてある画像の在り処を、実際の場所へ。
 *
 * **外のURLは開かない。** 手元にファイルが無いので、開いても空振りする。
 * ただし `C:\画像\cat.png` は**URLではない**——`C:` を仕組み（scheme）と
 * 読んでいたころは、手元にある画像を「外のもの」として断っていた。
 * ドライブレターを先に見分ける。
 *
 * **実在しないものは返さない。** 本文のパスが間違っている・画像をまだ
 * 用意していないことはふつうにあり、そのときボタンを出しても空振りする
 * ——押しても何も起きないボタンは、作者には壊れたようにしか見えない。
 */
async function firstImagePath(
  sourcePath: string | undefined,
  written: string | undefined
): Promise<string | undefined> {
  if (!sourcePath || !written) return undefined;
  if (!DRIVE_LETTER.test(written) && /^[a-z][a-z0-9+.-]*:/i.test(written)) {
    return undefined;
  }

  const candidate = path.isAbsolute(written)
    ? written
    : path.join(path.dirname(sourcePath), written);
  try {
    return (await pathExists(candidate)) ? candidate : undefined;
  } catch {
    // 権限や一時的な障害で確かめられないだけなら、出口は残す
    return candidate;
  }
}
