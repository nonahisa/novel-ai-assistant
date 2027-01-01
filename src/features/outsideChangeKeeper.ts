import * as vscode from "vscode";
import * as paths from "../core/paths";
import { keepRecoveryCopy, pruneManagedRecoveries } from "../core/atomicWrite";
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
/** 1回の保存の間に控える中身の数。断られた保存では書き終わりの知らせが来ないので、溜め続けない */
const SAVING_TEXTS = 8;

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

  /** 保存の始まりから書き終わりまでに、画面に在った中身（打ち足し・保存の直前の置き換えを含む）。書かれたのは、このどれか */
  const saving = new Map<string, string[]>();
  /** 書き終わりの知らせを受けた文書の版。同じ版の「未保存でなくなった」では覚え直さない */
  const savedVersion = new Map<string, number>();
  /** 比べる元が無いまま保存したことを、もうログに書いた */
  const unknownTold = new Set<string>();

  /**
   * いまのファイルの中身を「最後に読んだ中身」にする。**画面に在った中身（`shown`）のどれかと同じときだけ。**
   * 保存を待たせない所でだけ呼ぶ。
   *
   * **「未保存でない」を、読み直した証拠にしない。** 打った最初の1字は、未保存の印が付く前に届く。打った字を
   * 取り消したときは、外の版を読み直さないまま未保存でなくなる。合わなければ、前に覚えた中身をそのまま使う
   */
  const look = (document: vscode.TextDocument, shown: readonly string[], saved = false): void => {
    // どの作品かは保存のときに見る。起動のときに戻ったタブは、作品の一覧を読み終える前に開く
    if (!readable(document)) return;
    const key = keyOf(document);
    const uri = document.uri;
    // 保存のあとの覚え直しの途中で次の字が来ても、順に済ませる（追い越すと、古い中身のまま次の保存が来る）
    const previous = looking.get(key);
    const run = (async () => {
      try {
        await previous;
        const stat = await vscode.workspace.fs.stat(uri);
        const before = seen.get(key);
        // 打つたびに読まない。ファイルが動いていなければ、覚えた中身のまま
        if (!saved && before && stat.mtime === before.mtime && stat.size === before.size) return;
        const text = toLf(decodeBytes(await vscode.workspace.fs.readFile(uri)).text);
        if (shown.includes(text)) {
          seen.set(key, { mtime: stat.mtime, size: stat.size, text });
          unknownTold.delete(key);
        } else if (saved) {
          // 書いたあと、ここで読むまでの間に外で書き換わったか、VS Code と違う読み方をした。外の版を覚えると、次の
          // 保存で消えるのに気づけない。前の中身のままだと、自分の書いた分を外の版と取り違える。分からないことにする
          seen.delete(key);
        }
      } catch {
        if (saved) seen.delete(key);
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
    if (!before) {
      // 守れていないことが、あとから分かるように残す（働いていなくても、画面には何も出ないため）
      if (!unknownTold.has(key)) {
        unknownTold.add(key);
        failed(document, "外での書き換えを確認できませんでした", new Error("比べる元の中身を覚えていません"));
      }
      return undefined;
    }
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
    // タイムラインの欄は、設定を入れ、VS Code が 1.145 以降のときだけ出る。どの設定でも開ける道だけを案内する
    void vscode.window
      .showWarningMessage(
        `ほかのソフトが書き換えた内容を、控えに残しました。${saved}戻すときは、［${OPEN_KEEP}］から開いて、必要な箇所をコピーしてください。このお知らせを閉じたあとは、原稿と同じ場所の「.novelai-recovery」フォルダーから開けます。`,
        OPEN_KEEP
      )
      .then((picked) => {
        if (picked === OPEN_KEEP) void vscode.commands.executeCommand("vscode.open", paths.toUri(recoveryPath));
      });
  };

  const lookNow = (document: vscode.TextDocument): void => {
    if (!document.isDirty && readable(document)) look(document, [toLf(document.getText())]);
  };
  for (const document of vscode.workspace.textDocuments) lookNow(document);

  const watching = [
    vscode.workspace.onDidOpenTextDocument(lookNow),
    // VS Code がファイルを読み直した（同期・製品が書いた分もここを通る）か、打たれたか。どちらかは中身で見分ける。
    // 読み直しは、未保存の印が下りる前に中身が届くこともあるので、印だけの知らせ（中身が空）でも見る
    vscode.workspace.onDidChangeTextDocument((event) => {
      const { document } = event;
      if (!readable(document)) return;
      const key = keyOf(document);
      const texts = saving.get(key);
      if (texts && event.contentChanges.length > 0 && texts.length < SAVING_TEXTS) texts.push(toLf(document.getText()));
      if (document.isDirty) return;
      // 保存では、印の下りた知らせのすぐあとに書き終わりの知らせが来る。そちらに任せる
      void Promise.resolve().then(() => {
        if (savedVersion.get(key) !== document.version && !document.isClosed) lookNow(document);
      });
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      seen.delete(keyOf(document));
      for (const map of [pending, writing, saving, savedVersion]) map.delete(keyOf(document));
      unknownTold.delete(keyOf(document));
    }),
    vscode.workspace.onWillSaveTextDocument((event) => {
      const { document } = event;
      if (!watched(document)) return;
      const key = keyOf(document);
      const text = toLf(document.getText());
      const written = writing.get(key);
      writing.set(key, text);
      saving.set(key, [text]);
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
      savedVersion.set(key, document.version);
      look(document, [...(saving.get(key) ?? []), toLf(document.getText())], true);
      saving.delete(key);
      // 控えが保存のあとまでかかることがある。済んでから知らせる
      const work = pending.get(key);
      pending.delete(key);
      void work?.then((note) => note && tell(document, note));
    }),
  ];
  return { dispose: () => watching.forEach((one) => one.dispose()) };
}
