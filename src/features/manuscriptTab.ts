import * as vscode from "vscode";
import * as path from "../core/paths";
import { fromUri } from "../core/paths";
import { isManuscriptEditorViewType, viewTypeForFile } from "../core/manuscriptViewTypes";
import { SUPPORTED_EXTENSIONS } from "../models/types";
import { logLine, workLog } from "../core/logger";
import type { WorkEntry } from "../models/types";
import { isPickerOpen } from "../views/pickerFocus";
import { whereToOpen } from "./movedManuscripts";

// ログの書き先：下の logForFile が、ファイルから作品を引いて作品ごとに決める
// （引けない登録外のファイルだけ、共有の書き先＝保管庫のまま）

let workOfForLog: ((filePath: string) => WorkEntry | undefined) | undefined;

/** 記録の書き先を決める作品の引き方を渡す（原稿エディターの入口が起動時に渡す） */
export function setManuscriptLogWorkOf(
  workOf: ((filePath: string) => WorkEntry | undefined) | undefined
): void {
  workOfForLog = workOf;
}

/**
 * 原稿エディターの記録を、**その原稿の作品の `actions.log` へ**書く。
 *
 * 共有の書き先（`useLogFile`）は動かさず、呼び出しごとに `workLog` で書き先を持つ
 * （0.127.3 のあと。命令の入口で書き先を外すので、決めずに書いた行は保管庫へ行く。
 * 共有の値を書き換えると、同時に動いているほかの操作の行がこの作品へ紛れる）。
 * 作品が引けない（登録外のファイル）ときは、これまでどおり共有の書き先（保管庫）へ。
 */
export function logForFile(filePath: string, text: string): void {
  let folder: string | undefined;
  try {
    folder = workOfForLog?.(filePath)?.folderPath;
  } catch {
    // 引けなくても記録は出す
  }
  if (folder) workLog(folder).line(text);
  else logLine(text);
}

/**
 * 「いま作者が見ている本文」を、タブの側から見つける（設計書6.25.4）。
 *
 * **`vscode.window.activeTextEditor` だけでは足りない。** 本文を開く画面は
 * 素のエディタだけではなく、この拡張機能の原稿エディタ（WebView）や、
 * VS Code 1.131 の新しいMarkdown編集画面（hybrid Markdown editor）でも開く。
 * どちらも `TextEditor` を持たないので `activeTextEditor` は undefined になり、
 * そこだけを見ているコマンドは、本文を開いている作者に
 * 「本文のファイルを開いてから実行してください」と言い返していた
 * （実機、2026-09-12。「縦書きで開く」がhybridの画面から使えなかった）。
 *
 * ここは**タブの中身だけ**を見るので、`features` からも `extension.ts` からも
 * 同じ答えを引ける。判定と文言をこの1か所に置いてあるのは、同じ形のコマンドを
 * 足すたびに写しが増えて、直し漏れた側だけが使えなくなるのを防ぐためである。
 */

/** いまアクティブなタブが、カスタムエディタで開いている本文なら、その中身 */
interface ActiveCustomManuscript {
  uri: vscode.Uri;
  /** この拡張機能の原稿エディタで開いているか（hybridなど他の画面なら false） */
  ours: boolean;
}

/** その場所は本文（`.txt` / `.md`）か */
function isManuscriptFile(uri: vscode.Uri): boolean {
  const extension = path.extname(fromUri(uri)).toLowerCase();
  return (SUPPORTED_EXTENSIONS as readonly string[]).includes(extension);
}

/**
 * いまアクティブなタブが、カスタムエディタで開いている本文かを見る。
 *
 * **VS Code 側の viewType の名前を決め打ちしない。** hybrid Markdown editor の
 * IDは VS Code の都合で変わりうるので、当てにすると次の更新で黙って効かなくなる。
 * ここで確かめるのは「本文のファイルを、カスタムエディタで開いている」ことだけで、
 * この拡張機能の原稿エディタかどうかは `ours` で区別する。
 *
 * 読めない環境（古いVS Code・試験の代役）では undefined を返し、
 * 呼び出し側はこれまでどおり `activeTextEditor` の道へ落ちる。
 */
function activeCustomManuscriptTab(): ActiveCustomManuscript | undefined {
  try {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    const input: unknown = tab?.input;
    if (!(input instanceof vscode.TabInputCustom)) return undefined;
    if (isManuscriptEditorViewType(input.viewType)) {
      return { uri: input.uri, ours: true };
    }
    return isManuscriptFile(input.uri)
      ? { uri: input.uri, ours: false }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * いまアクティブなタブが本文を開いているなら、その場所。
 *
 * **原稿エディタでも、VS Code のMarkdown編集画面でも同じ答えを返す。**
 * 場所さえ分かれば自前の画面で開き直せるので、ここで断る理由が無い
 * （「縦書きで開く」「横書きで開く」「組んで書く」は、開き直すだけの操作）。
 */
export function activeManuscriptTabUri(): vscode.Uri | undefined {
  return activeCustomManuscriptTab()?.uri;
}

/**
 * 前に出ているタブが開いているファイルの場所。本文かどうかは問わない。
 *
 * **素のエディタ（`TabInputText`）でも原稿エディタ（`TabInputCustom`）でも
 * 同じ答えを返す。** 「校閲開始／終了」のように、ファイルを押さえるだけで
 * 中身を書き換えない操作は、どの画面で開いていても場所さえ分かれば足りる。
 * `activeTextEditor` だけを見ていると、原稿エディタ（既定の開き方）で開いた
 * 話では空になり、「開いてから実行してください」で止まっていた（2026-10-12）。
 *
 * パネル（WebView）など、ファイルを指さないタブなら undefined。
 */
export function activeTabFileUri(): vscode.Uri | undefined {
  try {
    const input: unknown = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (input instanceof vscode.TabInputText) return input.uri;
    if (input instanceof vscode.TabInputCustom) return input.uri;
  } catch {
    // 読めない環境（古いVS Code・試験の代役）では「開いていない」と同じ扱い
  }
  return undefined;
}

/**
 * いまアクティブなタブが、この拡張機能以外のカスタムエディタで本文を開いているなら、
 * その場所（hybrid Markdown editor がこれに当たる）。
 *
 * **本文を書き換える操作は、ここから先へ進めない。** ルビ・傍点は
 * `editor.edit`（作者自身の編集操作なのでCtrl+Zが効く）で本文へ書き込むが、
 * hybridの画面は `TextEditor` を持たないので、そもそも編集の当て先が無い。
 * ファイルへ直接書けば、画面が抱えている未保存の内容と食い違う。
 */
export function activeForeignManuscriptTabUri(): vscode.Uri | undefined {
  const active = activeCustomManuscriptTab();
  return active && !active.ours ? active.uri : undefined;
}

/**
 * 「本文が見つからない」ときに出す文言。
 *
 * **状況で分ける。** 何も開いていないのと、開いてはいるがこの操作では
 * 扱えないのとでは、作者が次に取る行動が違う。後者に「本文を開いてから」と
 * 言うと、開いている本人には打つ手が無くなる（実機、2026-09-12）。
 */
export function manuscriptNotOpenMessage(): string {
  if (activeForeignManuscriptTabUri()) {
    return (
      "開いているのは VS Code の Markdown 画面です。" +
      "作品一覧から開き直すと、この操作が使えます。"
    );
  }
  return "本文のファイルを開いてから実行してください。";
}

/** 上の文言を警告として出す。**写しを作らず、必ずここを通す** */
export function warnManuscriptNotOpen(): void {
  void vscode.window.showWarningMessage(manuscriptNotOpenMessage());
}

/**
 * 原稿エディターの台帳の鍵（作者の報告、2026-08-29「誤字脱字パネルから本文に飛びません」）。
 *
 * **登録・削除・照会を、この1本に通す。** 以前は登録側が
 * `document.uri.toString()`、照会側が `paths.toUri(filePath).toString()` で
 * 別々に組み立てていた。同じファイルでも、Windowsのドライブ文字の大小
 * （`c:` と `C:`）や、日本語を含む道の百分率符号化の仕方が経路によって
 * 違えば、文字列は一致しない。**開いているのに「開いていない」と判定され、
 * 押しても何も起きない**という終わり方になる。
 *
 * 比べ方は、この作品がほかの場所で使っているもの（`samePath`）と揃える。
 * 原稿を開く共通の口（下の `openManuscriptFile`）もタブをこの鍵で探すので、
 * `manuscriptEditor.ts` からここへ移した（向こうは再輸出している）。
 */
export function manuscriptLedgerKey(location: string | vscode.Uri): string {
  const filePath = typeof location === "string" ? location : fromUri(location);
  return path.pathKeyForComparison(filePath);
}

/**
 * その原稿の、原稿エディターのタブ（あれば入口と列）。
 *
 * 同じ原稿のタブが2つあれば、**その列で前に出ているもの**を選ぶ
 * （作者がいま見ている面）。どれも背景なら、最初に見つかったもの。
 * タブを読めない環境では undefined（これまでどおりの開き方へ）。
 */
export function existingManuscriptTab(
  key: string
): { viewType: string; column: vscode.ViewColumn } | undefined {
  try {
    let fallback: { viewType: string; column: vscode.ViewColumn } | undefined;
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const input: unknown = tab.input;
        if (
          !(input instanceof vscode.TabInputCustom) ||
          !isManuscriptEditorViewType(input.viewType) ||
          manuscriptLedgerKey(input.uri) !== key
        ) {
          continue;
        }
        const found = { viewType: input.viewType, column: group.viewColumn };
        if (tab.isActive) return found;
        fallback ??= found;
      }
    }
    return fallback;
  } catch {
    return undefined;
  }
}

/**
 * その原稿の、原稿エディターのタブが居る列（縦・横の入口のもの。並びは見つけた順）。
 *
 * 台帳（`openManuscripts`）と違い、**拡張機能ホストを起動し直したあとも数えられる**
 * （タブは VS Code が覚えている）。同じ原稿の面が増えたときの記録に使う（6.25.11）。
 * タブを読めない環境では空。
 */
export function manuscriptTabColumns(key: string): number[] {
  try {
    const columns: number[] = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const input: unknown = tab.input;
        if (
          input instanceof vscode.TabInputCustom &&
          isManuscriptEditorViewType(input.viewType) &&
          manuscriptLedgerKey(input.uri) === key
        ) {
          columns.push(group.viewColumn);
        }
      }
    }
    return columns;
  } catch {
    return [];
  }
}

/** 製品が開き始めてから、画面がつながりに来るまでを待つ間 */
const OWN_OPENING_MS = 10_000;
/** 製品が開いている途中の画面：話の鍵 → 入口と時刻 */
const ownOpenings = new Map<string, { viewType: string | undefined; at: number }>();

/**
 * 製品が、この話をこの入口で開く。**`vscode.openWith` の直前に必ず呼ぶ**——呼ばないと、作者が「エディターを再度
 * 開く」で選んだものと読み、作品の開く画面が勝手に替わる（`reopenedFace.ts`）
 *
 * @param viewType 省くと、どの入口で来ても製品のもの（話数の付け替えで VS Code が移す画面。入口は VS Code が決める）
 */
export function markOwnOpening(location: string | vscode.Uri, viewType?: string): void {
  ownOpenings.set(manuscriptLedgerKey(location), { viewType, at: Date.now() });
}

/**
 * つながりに来た画面が、製品の開いたものか。1回だけ答える。**別の入口の画面が来たときも印を捨てる**——前に出すだけ
 * で終わった印が残ると、作者が続けて画面を選び直したときに見落とす
 */
export function takeOwnOpening(key: string, viewType: string): boolean {
  const own = ownOpenings.get(key);
  ownOpenings.delete(key);
  return own !== undefined && (own.viewType === undefined || own.viewType === viewType) && Date.now() - own.at <= OWN_OPENING_MS;
}

/**
 * 原稿を原稿エディターで開く。**原稿を開く道はすべてここを通す**
 * （作者の裁定、2026-10-03「直す」。設計書6.25.11）。
 *
 * **同じ原稿のタブが既にあれば、そのタブの入口と列で開く**（＝前に出すだけ）。
 * VS Code は、別の入口（縦と横）や別の列へ `openWith` すると、同じ原稿の
 * **2枚目の面**を作る（`supportsMultipleEditorsPerDocument: false` でも
 * 止まらない。1.138.0 で確かめた。**テキスト型のカスタムエディターでは
 * VS Code がこの指定を受け取らず true に決め打ちしている**——1.90／1.138／1.140 の
 * `$registerTextEditorProvider` で確かめた）。同じ入口・同じ列なら前に出すだけで済む。
 * 2枚の面が同じ文書を抱えると、片方で打った字がもう片方へ送られ、
 * 打ちかけが入れ替わる危なさがある（規則1）。
 *
 * タブが無い（・読めない）ときは、頼まれた入口と列で開く（これまでどおり）。
 *
 * **作者が意図して入口を替える操作はここを通さない**——VS Code の
 * 「エディターを再度開く」は VS Code 自身が開き、打った字が入らない画面の
 * 開き直し（`reopenForRescue`）は同じタブを閉じてから開く。
 *
 * @param viewType タブが無いときの入口（作品の種類で決まる既定など）
 * @param column タブが無いときの列（`ViewColumn` か、`viewColumn` を持つ指定）
 * @returns 実際に使った入口と、既存のタブを前に出したか。ファイルがもう無くて開かなかったときは
 *   `missing: true`（作者には知らせてある）
 */
export async function openManuscriptFile(
  location: string | vscode.Uri,
  viewType: string,
  column?: vscode.ViewColumn | vscode.TextDocumentShowOptions
): Promise<{ viewType: string; reused: boolean; missing?: true }> {
  const uri = typeof location === "string" ? path.toUri(location) : location;
  const existing = existingManuscriptTab(manuscriptLedgerKey(location));
  if (existing) {
    // 前に出すだけで済ませる。入口か列が違うと2枚目になる
    logForFile(
      fromUri(uri),
      `原稿エディタ：${fromUri(uri)} のタブが${existing.column}列目にあるので、そのタブを前に出します（入口: ${existing.viewType}）。`
    );
    markOwnOpening(uri, existing.viewType);
    await vscode.commands.executeCommand(
      "vscode.openWith",
      uri,
      existing.viewType,
      existing.column
    );
    return { viewType: existing.viewType, reused: true };
  }
  const place = await whereToOpen(fromUri(uri));
  if (place === undefined) {
    logForFile(fromUri(uri), `原稿エディタ：${fromUri(uri)} が無いので、開きませんでした。`);
    return { viewType, reused: false, missing: true };
  }
  if (!path.isSamePath(place, fromUri(uri))) {
    logForFile(place, `原稿エディタ：${fromUri(uri)} は名前が変わっているので、${place} を開きます。`);
    return openManuscriptFile(place, viewTypeForFile(viewType, place), column);
  }
  // **新しく開くときも1行残す**（6.25.11）。2026-10-03 の実機では、同じ原稿の
  // 2枚目が何から開いたのかを示す行が無く、この口を通ったかどうかも言えなかった
  logForFile(
    fromUri(uri),
    `原稿エディタ：${fromUri(uri)} のタブが無いので、新しく開きます（入口: ${viewType}／列: ${describeColumn(column)}）。`
  );
  markOwnOpening(uri, viewType);
  await vscode.commands.executeCommand("vscode.openWith", uri, viewType, withoutEarlyFocus(column));
  return { viewType, reused: false };
}

/**
 * 新しく開く画面へ、VS Code に焦点を入れさせない（`preserveFocus`）。**画面が読み終わってから自分で入れる**
 * （`views/frontFocusScript.ts` の enter。前にいるかを訊いてから）。
 *
 * VS Code に任せると「焦点を入れて」の便が画面の用意まで溜まり、作者が別の話へ移ったあとに届いて、裏の画面が
 * 焦点を取る。そこから本文の欄へ移るまでの0.2〜0.3秒に打った字は、どこにも入らない（Mac、2027-01-02）。
 *
 * **ほかの列へ開くときは付けない**——付けるとその列が前にならず、画面は裏にいると答えられて焦点を受けない
 */
function withoutEarlyFocus(
  column: vscode.ViewColumn | vscode.TextDocumentShowOptions | undefined
): vscode.ViewColumn | vscode.TextDocumentShowOptions | undefined {
  const options = typeof column === "object" ? column : { viewColumn: column };
  const target = options.viewColumn;
  if (target !== undefined && target !== vscode.ViewColumn.Active) {
    try {
      if (target !== vscode.window.tabGroups.activeTabGroup.viewColumn) return column;
    } catch {
      return column; // タブを読めない環境では、これまでどおり
    }
  }
  return { ...options, preserveFocus: true };
}

/**
 * 開いている原稿の面を、**その面が居る列のまま**前に出す（設計書6.25.11）。
 *
 * **`panel.reveal()` を列なしで呼ばない。** 列が無いと VS Code は「いま前面の列」へ
 * 開く。原稿の面は「1つしか開けないもの」（Singleton）として扱われない
 * （テキスト型のカスタムエディターは `supportsMultipleEditorsPerDocument` が
 * 決め打ちで true）ので、既に開いている列を探し直してくれない。校正・メモパネル
 * （右の列）から行へ飛ぶと、右の列に同じ原稿のタブができて画面の実体がそちらへ
 * 移り、左のタブが空白で残った（作者の実機、2026-10-03。3回目）。
 *
 * 列は面が覚えているもの（`viewColumn`）を使い、読めなければタブの居る列を引く。
 * 焦点は移す（行を示したあと、そのまま打ち始められるように。これまでと同じ）。
 */
export function revealManuscriptPanelInPlace(
  panel: Pick<vscode.WebviewPanel, "reveal" | "viewColumn">,
  key: string
): void {
  const column = panel.viewColumn ?? existingManuscriptTab(key)?.column;
  if (column === undefined) {
    // どちらも読めないときだけ VS Code の既定に任せる。**理由は残す**——
    // 2枚目が出たとき、この枝を通ったかどうかが分からないと追えない
    // 鍵は場所の表記（ファイルの場所そのものではない）なので、引けなければ保管庫へ倒れる
    logForFile(
      key,
      `原稿エディタ：${key} の面の列が読めないため、列を指定せずに前に出します（前面の列に2枚目ができることがあります）。`
    );
    panel.reveal(undefined, false);
    return;
  }
  panel.reveal(column, false);
}

/** 前に出したあと、焦点が本文に戻ったかを見るまでの間。VS Code が中へ戻そうとするのは50ミリ秒後 */
export const FOCUS_BACK_CHECK_MS = 250;

/**
 * 開いている原稿の画面を前に出す。**いまそこで書いている画面なら、何もしない。**
 *
 * もう前にある画面でも、出し直すと VS Code は焦点をいったん画面の外枠へ移す（1.141 の
 * `webviewElement._doFocus`）。その間に打った字はどこにも入らず、控えにも残らない。F8 で次のメモへ飛んだ
 * 直後や、Ctrl+/ でメモの行を足した直後の打鍵が消えた（2026-12-26）。
 *
 * ほかの画面から飛んできたときは出し直すしかない。外枠から本文へ戻すのは、こちらの「行を示す」知らせの
 * 焦点だけで（VS Code の戻しは、前から開いている画面では効かない）、知らせが先に着くと、押し直すまで
 * 1字も入らない。少し待って、戻っていなければ戻す。**戻っているかは画面が見る**——画面は焦点を持っているのに、
 * 本文の欄だけが外れた形もある（Mac で1回）。拡張機能からは「持っている」としか見えない。
 * 遅い機械では、この頼みが、作者がコマンドパレットを開いたあとに届く。取り返さないのも画面が決める（2027-01-01）
 */
export function bringManuscriptForward(
  open: {
    panel: Pick<vscode.WebviewPanel, "reveal" | "viewColumn" | "active">;
    holdsFocus(): boolean;
    takeFocus(): void;
  },
  key: string
): void {
  if (open.panel.active && open.holdsFocus()) return;
  revealManuscriptPanelInPlace(open.panel, key);
  setTimeout(() => {
    try {
      // 待つ間に別のタブや窓へ移っていたら、そちらの焦点を取らない
      if (!open.panel.active || isPickerOpen()) return;
      open.takeFocus();
    } catch {
      // 待つ間に閉じられた画面（閉じた面は active を読むと投げる）
    }
  }, FOCUS_BACK_CHECK_MS);
}

/** 記録に書く列。指定が無ければ VS Code の既定（いま前面の列）になる */
function describeColumn(
  column: vscode.ViewColumn | vscode.TextDocumentShowOptions | undefined
): string {
  if (column === undefined) return "指定なし（前面の列）";
  if (typeof column === "number") return String(column);
  return column.viewColumn === undefined ? "指定なし（前面の列）" : String(column.viewColumn);
}
