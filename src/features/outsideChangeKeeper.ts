import * as vscode from "vscode";
import * as paths from "../core/paths";
import { keepRecoveryCopy, pruneManagedRecoveries } from "../core/atomicWrite";
import { hasUnsavedEdits } from "../core/documentDirty";
import { toLf } from "../core/eolSpace";
import { workLog } from "../core/logger";
import { decodeBytes } from "../core/textDecode";
import { SUPPORTED_EXTENSIONS, type WorkEntry } from "../models/types";

/**
 * 保存していない文字がある間に、ほかのソフト（編集ソフト・同期）が同じファイルを書き換えていて、VS Code がそれに気づかずに
 * 上書きするとき、消える前に控える（受付 T0108。設計書6.25.9）。
 *
 * VS Code は書く直前に外での変更を確かめるが、見るのは更新の時刻と大きさで、**時刻が新しくても大きさが同じなら
 * 変わっていないとみなして書く**（1.141.0 のコード）。「雨」を「雪」に直すだけで大きさは同じになる。
 * 同期のソフトが前の時刻のまま置いた版も、時刻が新しくないので書く。時刻が新しくて大きさも違えば、VS Code が断って
 * 知らせるので、ここでは何もしない。
 *
 * - 保存は止められないし、止めない。控えが間に合わなくても保存は通す
 * - ふだんの保存で増えるのは、更新の時刻を見る1回だけ。時刻も大きさも前のままなら中身は読まない
 * - 比べるのは「VS Code が最後に読んだか書いたときのファイルの中身」と、いまのファイルの中身。製品や同期が書いて
 *   VS Code が読み直した分は、読み直した時点で「最後に読んだ中身」になるので、外の変更と数えない
 */

/** 保存を待たせる上限。VS Code の持ち時間は全体で1.5秒で、Shift_JIS の置き換えもその枠を使う */
const WAIT_MS = 500;
const OPEN_KEEP = "控えを開く";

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
  const pending = new Map<string, Promise<void>>();
  /** 控えた（控えられなかった）外の版。保存が済んだら知らせる */
  const found = new Map<string, { recoveryPath?: string }>();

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

  const keepIfReplaced = async (
    document: vscode.TextDocument,
    text: string,
    written: string | undefined,
    waiting: () => boolean
  ): Promise<void> => {
    const key = keyOf(document);
    await looking.get(key);
    const before = seen.get(key);
    if (!before) return;
    const filePath = paths.fromUri(document.uri);
    const stat = await vscode.workspace.fs.stat(document.uri);
    const sameSize = stat.size === before.size;
    if (sameSize ? stat.mtime === before.mtime : stat.mtime > before.mtime) return;
    const bytes = await vscode.workspace.fs.readFile(document.uri);
    const now = toLf(decodeBytes(bytes).text);
    // 待ちきれずに保存が進んでいたら、読んだのは自分が書いた中身かもしれない
    if (!waiting()) throw new Error("時間内に読めませんでした");
    // 時刻だけが新しい・外の版がこれから書く中身と同じ・自分が書いた中身、なら失う文は無い
    if (now === before.text || now === text || now === written) return;
    const note: { recoveryPath?: string } = {};
    found.set(key, note);
    const copy = await keepRecoveryCopy(filePath, bytes);
    note.recoveryPath = copy.path;
    await pruneManagedRecoveries(filePath, copy.path);
  };

  const tell = (document: vscode.TextDocument, note: { recoveryPath?: string }): void => {
    const filePath = paths.fromUri(document.uri);
    const name = paths.basename(filePath);
    const head = `「${name}」は、保存する前に、ほかのソフトか別のパソコンで書き換えられていました。入力した内容を保存したので、ファイルにその書き換えは入っていません。`;
    const { recoveryPath } = note;
    const work = deps.workOf(filePath);
    workLog(work?.folderPath).line(
      `保存：${name} は外で書き換えられていました。外の版の控え：${recoveryPath ? paths.basename(recoveryPath) : "残せませんでした"}`
    );
    if (!recoveryPath) {
      void vscode.window.showWarningMessage(`${head}書き換えられた内容の控えも残せませんでした。書き換えた側のソフトで、内容を確かめてください。`);
      return;
    }
    void vscode.window
      .showWarningMessage(
        `${head}書き換えられた内容は控えに残しました。［${OPEN_KEEP}］か、エクスプローラーの下のタイムラインの「書き換える前の控え」から開いて、必要な所を写してください。`,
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
      found.delete(keyOf(document));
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
      found.delete(key);
      let waiting = true;
      const work = keepIfReplaced(document, text, written, () => waiting).catch((error: unknown) => {
        workLog(deps.workOf(paths.fromUri(document.uri))?.folderPath).line(
          `保存の前に、外での書き換えを確かめられませんでした（${paths.basename(paths.fromUri(document.uri))}）：${error instanceof Error ? error.message : String(error)}`
        );
      });
      // **失敗も遅れも、保存を止めない**（遅れが続くと、VS Code はこの受け口を呼ばなくなる）
      let timer: ReturnType<typeof setTimeout> | undefined;
      event.waitUntil(
        Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, WAIT_MS)))]).finally(() => {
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
      void (pending.get(key) ?? Promise.resolve()).then(() => {
        const note = found.get(key);
        if (!note || !found.delete(key)) return;
        tell(document, note);
      });
    }),
  ];
  return { dispose: () => watching.forEach((one) => one.dispose()) };
}
