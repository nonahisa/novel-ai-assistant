import * as vscode from "vscode";
import * as path from "../core/paths";
import { isEditorMode, manualActor, recordEdit } from "../core/actorContext";
import { editHistoryFile } from "../core/editHistoryFormat";
import { keysForHost } from "../core/keyLabels";
import { logStep, useLogFile } from "../core/logger";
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
 * 自動変換 → プレビュー（差分の画面）→ 残し方を選ぶ → 保存。**走るのは作者がメニューで選んだ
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
  const conversion = convertScriptText(shown.text, {
    roles: await input.characterNames(),
    memoMarkers,
  });
  if (conversion.changed.length === 0) {
    void vscode.window.showInformationMessage(
      `「${name}」に直す行はありませんでした` +
        (conversion.unsure.length > 0 ? `（迷った行 ${conversion.unsure.length}）。` : "。")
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
        (result.keptPath ? `・変換前の写し ${path.basename(result.keptPath)}` : ""),
    });
  }
  report(name, conversion, result, shown.document !== undefined);
  return result.ok || result.keptPath !== undefined;
}

type Choice = "keep" | "overwrite";

interface ChoiceItem extends vscode.QuickPickItem {
  action?: Choice;
  /** 迷った行（1始まり）。選ぶとプレビューのその行を見せて、一覧に戻る */
  unsureLine?: number;
}

/**
 * 差分の画面を出して、残し方を選んでもらう。閉じた・Esc は「変換しない」（undefined）。
 *
 * **差分を見ている間も、選ぶ窓は消えない**（`ignoreFocusOut`）。作者は差分の画面を触って
 * 読み比べるので、そのたびに消えると選べなくなる（競合の見比べで実際に起きた。2026-10-11）。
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

  const choices: ChoiceItem[] = [
    { label: "$(history) 以前のバージョンを残して上書き", action: "keep" },
    { label: "$(save) そのまま上書き", action: "overwrite" },
  ];
  const unsure: ChoiceItem[] = conversion.unsure.map((line) => ({
    label: `${line.line}行目`,
    description: line.reason,
    detail: excerpt(line.text),
    unsureLine: line.line,
  }));
  if (unsure.length > 0) {
    unsure.unshift({
      label: `迷った行 ${unsure.length}（変えません）`,
      kind: vscode.QuickPickItemKind.Separator,
    });
  }

  try {
    await showDiff(conversion.changed[0].line);
    for (;;) {
      const picked = await showQuickPickKeepingFocus(
        [...choices, cancelItem("変換しない"), ...unsure],
        { title: `${name}：${counts}`, ignoreFocusOut: true }
      );
      if (!picked) return undefined;
      if ("unsureLine" in picked && picked.unsureLine !== undefined) {
        await showDiff(picked.unsureLine);
        continue;
      }
      return "action" in picked ? picked.action : undefined;
    }
  } finally {
    await closeDiffTab(left);
    provider.dispose();
  }
}

/** 選び終わった差分のタブを閉じる。残すと、書いたあとの原稿と違う「今の原稿」が開いたままになる */
async function closeDiffTab(left: vscode.Uri): Promise<void> {
  try {
    const tabs = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        (tab) =>
          tab.input instanceof vscode.TabInputTextDiff &&
          tab.input.original.toString() === left.toString()
      );
    if (tabs.length > 0) await vscode.window.tabGroups.close(tabs);
  } catch (error) {
    // 閉じられなくても変換には関わらない（読み取り専用の仮の文書なので、作者が閉じればよい）
    logStep(`差分の画面を閉じられませんでした（${error instanceof Error ? error.message : String(error)}）`);
  }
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
  result: ScriptConvertWriteResult,
  viaDocument: boolean
): void {
  const kept = result.keptPath
    ? `変換前の原稿は「${PREVIOUS_VERSIONS_DIR}」フォルダーの「${path.basename(result.keptPath)}」にあります。`
    : "";
  if (!result.ok) {
    void vscode.window.showWarningMessage(`${result.message}${kept}`);
    return;
  }
  const undo = viaDocument ? keysForHost("Ctrl+Z で元に戻せます。") : "";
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
