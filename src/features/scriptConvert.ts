import * as vscode from "vscode";
import * as path from "../core/paths";
import { isEditorMode, manualActor, recordEdit } from "../core/actorContext";
import { editHistoryFile } from "../core/editHistoryFormat";
import { keysForHost } from "../core/keyLabels";
import { logStep, useLogFile } from "../core/logger";
import { isEpisodeSeparatorLine } from "../core/metadataParser";
import { readMemoMarkers } from "../core/memoMarkerStore";
import type { MemoMarkers } from "../core/memoMarkers";
import { PREVIOUS_VERSIONS_DIR } from "../core/previousVersions";
import { convertScriptText, type ScriptConversion } from "../core/scriptConvert";
import { readWorkKind } from "../core/workKindStore";
import { scriptOnlyMessage } from "../core/workTypeVisibility";
import type { WorkEntry } from "../models/types";
import { cancelItem } from "../views/dialogs";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import {
  readScriptManuscript,
  writeScriptConversion,
  type ScriptConvertWriteResult,
  type ScriptManuscript,
} from "./scriptConvertWrite";

/**
 * 台本の書式への変換（設計書6.70.4。作者の依頼 2026-12-09）の、画面の流れ。
 *
 * 自動変換 → プレビュー（差分の画面）→ 右下の知らせで残し方を選ぶ → 保存。**走るのは作者がメニューで選んだ
 * ときだけ**で、選ぶまで原稿には何も書かない。読む・書くの守りは `scriptConvertWrite.ts`。
 */

/** 操作の名前（メニュー・知らせで同じ字を使う） */
export const SCRIPT_CONVERT_LABEL = "台本の書式への変換";

/** 差分の左右に出す、読み取り専用の仮の文書の置き場 */
const PREVIEW_SCHEME = "novelai-script-convert";
let previewSequence = 0;

export interface ScriptConvertInput {
  work: WorkEntry;
  filePath: string;
  /** 設定資料の人物の呼び名（脚本の面の読み分けに渡すものと同じ） */
  characterNames(): Promise<readonly string[]>;
}

/**
 * 1話を変換する。
 *
 * @returns 原稿か作品フォルダーの中身が変わったか（作品一覧を読み直すかの判断に使う）
 */
export async function convertEpisodeToScriptFormat(input: ScriptConvertInput): Promise<boolean> {
  const { work, filePath } = input;
  const name = path.basename(filePath);
  useLogFile(work.folderPath);

  if (isEditorMode()) {
    void vscode.window.showInformationMessage(
      "編集者モードでは本文を変換できません（編集部は本文を書き換えず、提案として置きます）。"
    );
    return false;
  }
  let memoMarkers: MemoMarkers;
  try {
    memoMarkers = await readMemoMarkers(work);
  } catch (error) {
    // 印が読めないまま進めると、付箋の行まで書き換える。**種類より先に読む**——作品の設定が
    // 壊れていると種類も小説と読まれ、「台本の作品で使います」という違う理由が出る
    void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
    return false;
  }
  if ((await readWorkKind(work)) !== "script") {
    void vscode.window.showInformationMessage(scriptOnlyMessage(SCRIPT_CONVERT_LABEL));
    return false;
  }

  const read = await readScriptManuscript(filePath);
  if (!read.ok) {
    void vscode.window.showWarningMessage(read.message);
    return false;
  }
  const shown = read.manuscript;
  // 合本（話の区切りが2つ以上）は、話ごとの頭の欄を見分ける道がここには無い。欄まで書き換えうるので止める
  if (shown.text.split("\n").filter(isEpisodeSeparatorLine).length > 1) {
    void vscode.window.showWarningMessage(
      `「${name}」には複数の話が入っているため、変換しません。「話ごとのファイル分割」で分けてから、もう一度お試しください。`
    );
    return false;
  }
  const conversion = convertScriptText(shown.text, {
    roles: await input.characterNames(),
    memoMarkers,
  });
  if (conversion.changed.length === 0) {
    void vscode.window.showInformationMessage(
      `「${name}」に直す行はありませんでした` +
        (conversion.unsure.length > 0 ? `（迷った行 ${conversion.unsure.length}）。` : "。") +
        outOfScope(conversion)
    );
    return false;
  }

  const choice = await chooseWithPreview(name, shown, conversion);
  useLogFile(work.folderPath);
  if (!choice) {
    logStep(`台本の書式への変換：変換しない（${name}）`);
    return false;
  }
  const result = await writeScriptConversion({
    work,
    shown,
    conversion,
    keep: choice === "keep",
    at: new Date(),
  });
  if (result.ok && result.saved) {
    await recordEdit(work, {
      actor: manualActor(),
      action: "台本の書式へ変換した",
      // 名前だけにしない（ほかの章の同じ名前の話と取り違える。0.130.4）
      file: editHistoryFile(work.folderPath, filePath),
      detail:
        `直した行 ${conversion.changed.length}・迷った行 ${conversion.unsure.length}` +
        (result.keptPath ? `・変換前のコピー ${path.basename(result.keptPath)}` : ""),
    });
  }
  report(name, conversion, result);
  return result.ok || result.keptPath !== undefined;
}

type Choice = "keep" | "overwrite";

// 知らせのボタンは4つ並ぶと長い字が「変換し…」のように切れ、する・しないのどちらとも読める
// （2026-12-10 の E2E の写真）。短い字にして、意味は知らせの文で補う
const KEEP = "残して上書き";
const OVERWRITE = "そのまま上書き";
const CANCEL = "やめる";

/** 最初の直す行がここまでなら、差分は原稿の頭から見せる（頭の行も直す行も、開いた画面に入る） */
const HEAD_LINES = 15;

/**
 * 差分の画面を出して、残し方を選んでもらう。選ばなければ「変換しない」（undefined）。
 *
 * ## 選ぶ所は右下の知らせ
 *
 * 上の選ぶ窓（QuickPick）は差分の頭の数行を隠し、短い話では前後が読めなかった（画面の自動テスト、
 * 2026-12-10）。知らせは差分を隠さない。**ボタンつきの知らせは10秒ほどで右下から消え、通知の一覧
 * （ベル）へ入る**（VS Code の決まり。拡張機能からは出したままにできない）ので、選び終わるまで
 * 下の帯に入口を置き、押せば一覧が開いて選べるようにする。
 *
 * ## 差分を閉じたら「変換しない」
 *
 * 知らせを出さない設定（おやすみモード）では、答えが永久に返らない。待ち続けると、二度目に押しても
 * 「いま動いています」と断られる。差分のタブを閉じれば抜けられるようにし、そのあとで残った知らせの
 * ボタンが押されても何も書かない。
 *
 * 左右とも仮の文書にするのは、選んでいる間に原稿を打っても見せたものが動かないようにするため
 * ——「以前のバージョン」に残すのは、ここで左に見せた中身である。
 */
async function chooseWithPreview(
  name: string,
  shown: ScriptManuscript,
  conversion: ScriptConversion
): Promise<Choice | undefined> {
  const texts = new Map<string, string>();
  previewSequence += 1;
  const uriOf = (label: string, text: string): vscode.Uri => {
    // 名前に .txt・.md を付けない（付けると原稿エディターの割り当てに当たりうる）
    const uri = vscode.Uri.from({ scheme: PREVIEW_SCHEME, path: `/${previewSequence}/${label}` });
    texts.set(uri.toString(), text);
    return uri;
  };
  const left = uriOf("今の原稿", shown.text);
  const right = uriOf("変換後", conversion.text);
  const provider = vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, {
    provideTextDocumentContent: (uri) => texts.get(uri.toString()) ?? "",
  });
  const counts = `直す行 ${conversion.changed.length}・迷った行 ${conversion.unsure.length}`;
  const showDiff = (line: number): Thenable<unknown> =>
    vscode.commands.executeCommand(
      "vscode.diff",
      left,
      right,
      `${name}：今の原稿 ↔ 変換後（${counts}）`,
      {
        // 原稿のタブが仮の開き方（preview）のとき、差分で入れ替わって消えないようにする
        preview: false,
        selection: new vscode.Range(
          new vscode.Position(line - 1, 0),
          new vscode.Position(line - 1, 0)
        ),
      }
    );

  let closed: DiffClosedWatch | undefined;
  let entrance: vscode.StatusBarItem | undefined;
  try {
    const first = conversion.changed[0].line;
    await showDiff(first <= HEAD_LINES ? 1 : first);
    closed = watchDiffClosed(left);
    entrance = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
    entrance.text = "$(bell) 台本の変換：残し方を選ぶ";
    entrance.command = "notifications.showList";
    entrance.show();

    const unsureLabel = `迷った行 ${conversion.unsure.length}`;
    const buttons = [KEEP, OVERWRITE, CANCEL, ...(conversion.unsure.length > 0 ? [unsureLabel] : [])];
    const message =
      `「${name}」：直す行 ${conversion.changed.length}` +
      (conversion.unsure.length > 0 ? `・迷った行 ${conversion.unsure.length}（迷った行は変えません）` : "") +
      `。［${KEEP}］は、変換前の原稿を「${PREVIOUS_VERSIONS_DIR}」フォルダーに置きます。` +
      outOfScope(conversion);
    for (;;) {
      const notice = Promise.resolve(vscode.window.showInformationMessage(message, ...buttons));
      const answer = await Promise.race([notice, closed.promise]);
      if (answer === DIFF_CLOSED) {
        // 拡張機能からは知らせを消せない。残ったボタンが押されたら、書かなかったことを伝える
        void notice.then((late) => {
          if (late === undefined || late === CANCEL) return;
          void vscode.window.showInformationMessage(
            `差分の画面を閉じたため、「${name}」は変換していません。もう一度「${SCRIPT_CONVERT_LABEL}」を押してください。`
          );
        });
        return undefined;
      }
      if (answer === KEEP) return "keep";
      if (answer === OVERWRITE) return "overwrite";
      if (answer !== unsureLabel) return undefined;
      const line = await pickUnsureLine(name, conversion, closed.promise);
      // 一覧を出している間に差分を閉じた。知らせをもう一度出さずに抜ける
      if (closed.closed) return undefined;
      if (line !== undefined) await showDiff(line);
    }
  } finally {
    entrance?.dispose();
    closed?.dispose();
    await closeDiffTab(left);
    provider.dispose();
  }
}

/** 迷った行の一覧を出す。選んだ行（1始まり）を返す。閉じたら undefined */
async function pickUnsureLine(
  name: string,
  conversion: ScriptConversion,
  closed: Promise<typeof DIFF_CLOSED>
): Promise<number | undefined> {
  const rows: Array<vscode.QuickPickItem & { unsureLine: number }> = conversion.unsure.map((line) => ({
    label: `${line.line}行目`,
    description: line.reason,
    detail: excerpt(line.text),
    unsureLine: line.line,
  }));
  // 一覧を出したまま差分を閉じたら、一覧も閉じる（残ると、選んでも見せる差分が無い）
  const cancel = new vscode.CancellationTokenSource();
  void closed.then(() => cancel.cancel());
  const picked = await showQuickPickKeepingFocus(
    [...rows, cancelItem("一覧を閉じる")],
    { title: `${name}：迷った行 ${rows.length}（変えません）`, ignoreFocusOut: true },
    cancel.token
  );
  return picked && "unsureLine" in picked ? picked.unsureLine : undefined;
}

const DIFF_CLOSED = Symbol("diffClosed");

interface DiffClosedWatch {
  promise: Promise<typeof DIFF_CLOSED>;
  /** もう閉じられたか */
  closed: boolean;
  dispose(): void;
}

/** 差分のタブがほかの列へ移るとき、「閉じた」と「開いた」が分かれて届く。落ち着くのを待つ長さ */
const TAB_SETTLE_MS = 200;

function diffTabs(left: vscode.Uri): vscode.Tab[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        tab.input instanceof vscode.TabInputTextDiff &&
        tab.input.original.toString() === left.toString()
    );
}

/** 差分のタブが閉じられるのを見張る */
function watchDiffClosed(left: vscode.Uri): DiffClosedWatch {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let subscription: vscode.Disposable | undefined;
  const watch: DiffClosedWatch = {
    promise: Promise.resolve(DIFF_CLOSED),
    closed: false,
    dispose: () => {
      if (timer) clearTimeout(timer);
      subscription?.dispose();
    },
  };
  watch.promise = new Promise<typeof DIFF_CLOSED>((resolve) => {
    subscription = vscode.window.tabGroups.onDidChangeTabs((event) => {
      if (event.closed.length === 0) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (diffTabs(left).length > 0) return;
        watch.closed = true;
        resolve(DIFF_CLOSED);
      }, TAB_SETTLE_MS);
    });
  });
  return watch;
}

/** 選び終わった差分のタブを閉じる。残すと、書いたあとの原稿と違う「今の原稿」が開いたままになる */
async function closeDiffTab(left: vscode.Uri): Promise<void> {
  try {
    const tabs = diffTabs(left);
    if (tabs.length > 0) await vscode.window.tabGroups.close(tabs);
  } catch (error) {
    // 閉じられなくても変換には関わらない（読み取り専用の仮の文書なので、作者が閉じればよい）
    logStep(`差分の画面を閉じられませんでした（${error instanceof Error ? error.message : String(error)}）`);
  }
}

/** 本文の途中から後ろが対象外のときの一言。無ければ空 */
function outOfScope(conversion: ScriptConversion): string {
  const { stoppedAt } = conversion;
  return stoppedAt ? `${stoppedAt.line}行目の「${excerpt(stoppedAt.text)}」から後ろは対象外です。` : "";
}

const EXCERPT_MAX = 40;

function excerpt(text: string): string {
  const trimmed = text.trim();
  const chars = Array.from(trimmed);
  return chars.length > EXCERPT_MAX ? `${chars.slice(0, EXCERPT_MAX).join("")}…` : trimmed;
}

function report(
  name: string,
  conversion: ScriptConversion,
  result: ScriptConvertWriteResult
): void {
  const kept = result.keptPath
    ? `変換前の原稿は「${PREVIOUS_VERSIONS_DIR}」フォルダーの「${path.basename(result.keptPath)}」にあります。`
    : "";
  if (!result.ok) {
    void vscode.window.showWarningMessage(`${result.message}${kept}`);
    return;
  }
  // ディスクへ書いた道は取り消しの履歴に載らない（見せたあとに原稿を閉じた・改行の混ざった原稿）
  const undo = result.via === "document" ? keysForHost("Ctrl+Z で元に戻せます。") : "";
  if (!result.saved) {
    // 届いていないことを先に書く（「変換しました」で始めると、保存まで済んだと読まれる）
    void vscode.window.showWarningMessage(
      `「${name}」を保存できませんでした。開いている原稿は変換後の中身になっています。原稿を保存してください。${undo}${kept}`
    );
    return;
  }
  logStep(`台本の書式への変換：${name}（直した行 ${conversion.changed.length}・迷った行 ${conversion.unsure.length}）`);
  void vscode.window.showInformationMessage(
    `「${name}」を台本の書式へ変換しました（直した行 ${conversion.changed.length}・迷った行 ${conversion.unsure.length}）。${undo}${kept}`
  );
}
