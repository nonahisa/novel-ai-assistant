import * as vscode from "vscode";
import * as paths from "../core/paths";
import { keepRecoveryCopy, pruneManagedRecoveries } from "../core/atomicWrite";
import { hasUnsavedEdits } from "../core/documentDirty";
import { toLf } from "../core/eolSpace";
import { workLog } from "../core/logger";
import { decodeBytes } from "../core/textDecode";
import { SUPPORTED_EXTENSIONS, type WorkEntry } from "../models/types";

/**
 * 保存していない文字がある間に、ほかのソフト（編集ソフト・同期）が同じファイルを書き換えていたら、保存で消える前に
 * 控えて知らせる（受付 T0108。設計書6.25.7）。
 *
 * VS Code も書く直前に外での変更を確かめるが、断るのは**時刻が新しく、かつ大きさが違うとき**だけ（1.141.0 のコード）。
 * 「雨」を「雪」に直すだけで大きさは同じになり、同期のソフトが前の時刻のまま置いた版も、知らせなしに上書きされる。
 * 断られたあとに作者が［上書き］を選んだ保存と、設定で「上書き」を選んでいる保存も、ここを通る。
 *
 * - 保存は止められないし、止めない。控えが間に合わなくても保存は通す
 * - 知らせるのは、保存が済んでから。VS Code が断った保存では、控えるだけで何も言わない（VS Code が知らせる）
 * - ふだんの保存で増えるのは、更新の時刻と大きさを見る1回だけ。どちらも前のままなら中身は読まない
 * - 比べるのは「VS Code が最後に読んだか書いたときのファイルの中身」と、いまのファイルの中身。製品や同期が書いて
 *   VS Code が読み直した分は、読み直した時点で「最後に読んだ中身」になるので、外の変更と数えない
 * - **見てから VS Code が書くまでの、わずかな間に外が変わった分は控えられない**（書く口は VS Code の中にある）
 */

/** 保存を待たせる上限。VS Code の持ち時間は全体で1.5秒で、Shift_JIS の置き換えもその枠を使う */
const WAIT_MS = 500;
const OPEN_KEEP = "控えを開く";

/** 外の版のこと。`sure` は、中身が違うと確かめられたか */
interface Note {
  sure: boolean;
  recoveryPath?: string;
}

interface Seen {
  mtime: number;
  size: number;
  /** 改行をそろえた中身。改行の種類だけの違いは、失う文が無いので数えない */
  text: string;
}

export interface OutsideChangeDeps {
  workOf(filePath: string): WorkEntry | undefined;
}

export function watchOutsideChanges(deps: OutsideChangeDeps): vscode.Disposable {
  /** VS Code が最後に読んだか書いたときの、ファイルの中身 */
  const seen = new Map<string, Seen>();
  const looking = new Map<string, Promise<void>>();
  /** 保存の前の確かめ。済むまで、知らせを待つ */
  const pending = new Map<string, Promise<Note | undefined>>();

  const keyOf = (document: vscode.TextDocument): string => paths.pathKeyForComparison(paths.fromUri(document.uri));
  const readable = (document: vscode.TextDocument): boolean =>
    document.uri.scheme !== "untitled" &&
    SUPPORTED_EXTENSIONS.some((ext) => paths.fromUri(document.uri).toLowerCase().endsWith(ext));
  const watched = (document: vscode.TextDocument): boolean =>
    readable(document) && deps.workOf(paths.fromUri(document.uri)) !== undefined;

  /** 直前の保存で書こうとした中身。書き終わりの知らせが遅れても、自分が書いた分を外の変更と取り違えない */
  const writing = new Map<string, string>();

  /**
   * いまのファイルの中身を「最後に読んだ中身」にする。**保存を待たせない所でだけ呼ぶ。**
   *
   * 保存のあとでなければ、画面の中身と同じときだけ覚える。打った字を取り消すと、外の版を読み直さないまま
   * 未保存でなくなることがあり、そこで外の版を覚えると、次の保存で消えるのに気づけない
   */
  const look = (document: vscode.TextDocument, saved: boolean): void => {
    // どの作品かは保存のときに見る。起動のときに戻ったタブは、作品の一覧を読み終える前に開く
    if (!readable(document)) return;
    const key = keyOf(document);
    const uri = document.uri;
    const shown = saved ? undefined : toLf(document.getText());
    const run = (async () => {
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        const text = toLf(decodeBytes(await vscode.workspace.fs.readFile(uri)).text);
        if (shown === undefined || shown === text) seen.set(key, { mtime: stat.mtime, size: stat.size, text });
        else if (seen.get(key)?.text !== shown) seen.delete(key);
      } catch {
        // 分からないままにする。比べられないときは、何もしない
        seen.delete(key);
      }
    })();
    looking.set(key, run);
    void run.then(() => {
      if (looking.get(key) === run) looking.delete(key);
    });
  };

  const failed = (document: vscode.TextDocument, what: string, error: unknown): undefined => {
    const filePath = paths.fromUri(document.uri);
    workLog(deps.workOf(filePath)?.folderPath).line(
      `保存の前に、${what}（${paths.basename(filePath)}）：${error instanceof Error ? error.message : String(error)}`
    );
    return undefined;
  };

  /** 外で書き換わっていれば控える。書き換わっていなければ undefined */
  const keepIfReplaced = async (
    document: vscode.TextDocument,
    text: string,
    written: string | undefined,
    waiting: () => boolean
  ): Promise<Note | undefined> => {
    const key = keyOf(document);
    await looking.get(key);
    const before = seen.get(key);
    if (!before) return undefined;
    const stat = await vscode.workspace.fs.stat(document.uri);
    if (stat.size === before.size && stat.mtime === before.mtime) return undefined;
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(document.uri);
    } catch (error) {
      failed(document, "外で書き換えられた中身を読めませんでした", error);
      return { sure: false };
    }
    // 待ちきれずに保存が進んでいたら、読んだのは自分が書いた中身かもしれない。控えにしない
    if (!waiting()) return { sure: false };
    const now = toLf(decodeBytes(bytes).text);
    // 時刻だけが新しい・外の版がこれから書く中身と同じ・自分が書いた中身、なら失う文は無い
    if (now === before.text || now === text || now === written) return undefined;
    const filePath = paths.fromUri(document.uri);
    try {
      const copy = await keepRecoveryCopy(filePath, bytes);
      await pruneManagedRecoveries(filePath, copy.path);
      return { sure: true, recoveryPath: copy.path };
    } catch (error) {
      failed(document, "外で書き換えられた中身を控えられませんでした", error);
      return { sure: true };
    }
  };

  const tell = (document: vscode.TextDocument, note: Note): void => {
    const filePath = paths.fromUri(document.uri);
    const name = paths.basename(filePath);
    // 知らせは畳まれて先頭しか見えないことがある。控えがあるかどうかを先に言う
    const saved = `「${name}」には、いま保存した内容が入っています。`;
    const { recoveryPath, sure } = note;
    workLog(deps.workOf(filePath)?.folderPath).line(
      `保存：${name} は外で書き換えられてい${sure ? "ました" : "た可能性があります（中身を読めませんでした）"}。外の版の控え：${recoveryPath ? paths.basename(recoveryPath) : "残せませんでした"}`
    );
    if (!recoveryPath) {
      void vscode.window.showWarningMessage(
        (sure
          ? "ほかのソフトが書き換えた内容を、控えに残せませんでした。"
          : "ほかのソフトが書き換えた可能性がありますが、内容を確認できず、控えに残せませんでした。") +
          `${saved}書き換えた側のソフトで、内容を確認してください。`
      );
      return;
    }
    void vscode.window
      .showWarningMessage(
        `ほかのソフトが書き換えた内容を、控えに残しました。${saved}戻すときは、［${OPEN_KEEP}］か、エクスプローラーの下のタイムラインの「書き換える前の控え」から開いて、必要な所を写してください。`,
        OPEN_KEEP
      )
      .then((picked) => {
        if (picked === OPEN_KEEP) void vscode.commands.executeCommand("vscode.open", paths.toUri(recoveryPath));
      });
  };

  for (const document of vscode.workspace.textDocuments) if (!hasUnsavedEdits(document)) look(document, false);

  const watching = [
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (!hasUnsavedEdits(document)) look(document, false);
    }),
    // 未保存でないのに中身が変わった＝VS Code がファイルを読み直した（同期・製品が書いた分もここを通る）
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.contentChanges.length > 0 && !hasUnsavedEdits(event.document)) look(event.document, false);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      seen.delete(keyOf(document));
      pending.delete(keyOf(document));
      writing.delete(keyOf(document));
    }),
    vscode.workspace.onWillSaveTextDocument((event) => {
      const { document } = event;
      if (!watched(document)) return;
      const key = keyOf(document);
      const text = toLf(document.getText());
      const written = writing.get(key);
      writing.set(key, text);
      let waiting = true;
      const work = keepIfReplaced(document, text, written, () => waiting).catch((error: unknown) =>
        failed(document, "外での書き換えを確認できませんでした", error)
      );
      // **失敗も遅れも、保存を止めない**（遅れが続くと、VS Code はこの受け口を呼ばなくなる）
      let timer: ReturnType<typeof setTimeout> | undefined;
      event.waitUntil(
        Promise.race([work.then(() => undefined), new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), WAIT_MS)))]).finally(() => {
          waiting = false;
          clearTimeout(timer);
        })
      );
      pending.set(key, work);
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!watched(document)) return;
      const key = keyOf(document);
      look(document, true);
      // 控えが保存のあとまでかかることがある。済んでから知らせる
      const work = pending.get(key);
      pending.delete(key);
      void work?.then((note) => note && tell(document, note));
    }),
  ];
  return { dispose: () => watching.forEach((one) => one.dispose()) };
}
