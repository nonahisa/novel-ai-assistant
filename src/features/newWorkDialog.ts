import * as vscode from "vscode";
import * as path from "../core/paths";
import { logStep } from "../core/logger";
import { checkNewWorkName } from "../core/newWorkName";
import { DEFAULT_WORK_KIND, WORK_KINDS, type WorkKindKey } from "../core/workKind";
import { cancelItem, isCancelItem } from "../views/dialogs";
import { whilePickerOpen } from "../views/pickerFocus";

/**
 * 新規作品の名前と種類を、1つの窓で訊く（設計書6.97.9。作者の答え「案3」2026-12-13）。
 *
 * 前は作品名・種類・形式・始め方と窓が4枚続いた（置き場を入れて最大5回）。作者の頼みは
 * 「もっと簡単に」。**上の欄に打った字を作品名、下の行を種類**にして、1回の Enter で
 * 決める。形式は「いまは決めない」、始め方は「本文から」で作り、あとで変える
 * （「形式・ジャンル」「作品の種類」）。
 *
 * `showQuickPick` は選んだ行しか返さず、欄に打った字を受け取れない。**打った字を
 * 名前として読む**ために、欄の字（`value`）を読める `createQuickPick` で組む。
 * VS Code 1.90 の窓には入力欄の下の断りの行（`validationMessage`）が無いので、
 * 名前の断りは窓の題に出す。
 */

export interface NewWorkAnswer {
  /** 作品名（前後の空白を落とした形。そのままフォルダー名になる） */
  title: string;
  kind: WorkKindKey;
}

export interface AskNewWorkOptions {
  /** 窓の題に出す、置き場の一行（「「小説」に作ります」など） */
  note: string;
  /** 断りの文に添える置き場の名前（書庫のフォルダー名） */
  placeName?: string;
  /** 置き場にいまある名前（同じ名前を断る。`readFolderNames`） */
  existingNames: readonly string[];
  /** 名前が分かっていれば、窓の欄に入れておく（Claude Code からの依頼。設計書6.87.18） */
  initialTitle?: string;
  /** 種類が決まっていれば、その行だけを出す（同上） */
  fixedKind?: WorkKindKey;
  /** 試験用の時計 */
  now?: () => number;
}

type Row = vscode.QuickPickItem & { workKind?: WorkKindKey };

/**
 * 字を打った直後に来た「選び位置の移動」を、VS Code が先頭へ戻したものとみなす間合い。
 *
 * **VS Code は、欄の字が変わるたびに選び位置を先頭の行へ戻す**（行を絞り直すため）。
 * 矢印で「台本」を選んでから名前を直すと「小説」に戻り、気づかずに Enter を押せば
 * 小説で作られる。打った字が種類の名前に当たると、その行が上へ並び替わって選ばれる
 * こともある（作品名「台本の練習」）。戻す知らせと字の知らせは続けて届くので、
 * この間合いの中の移動は作者の矢印ではないとみなし、作者が選んでいた種類へ戻す。
 * 作者が矢印を押してから 0.15 秒の内に字を打つことはまず無い。
 */
const RESET_WINDOW_MS = 150;

export async function askNewWork(options: AskNewWorkOptions): Promise<NewWorkAnswer | undefined> {
  const now = options.now ?? Date.now;
  const quickPick = vscode.window.createQuickPick<Row>();
  const kinds = options.fixedKind
    ? WORK_KINDS.filter((kind) => kind.key === options.fixedKind)
    : WORK_KINDS;
  const kindRows: Row[] = kinds.map((kind) => ({
    label: kind.label,
    detail: kind.description,
    // 打った字（作品名）で行が絞られて消えないように
    alwaysShow: true,
    // `kind` という名前は使えない——QuickPickItem の区切り線の指定と重なる
    workKind: kind.key,
  }));
  // Esc でも閉じられるが、それを知らない人には出口が無いように見える（views/dialogs.ts）
  const cancelRow: Row = { ...cancelItem(), alwaysShow: true };
  quickPick.items = [...kindRows, cancelRow];
  // 先頭（小説）が既定の選び位置。迷ったら Enter でこれまでどおりの小説になる
  const initialRow = kindRows.find((row) => row.workKind === DEFAULT_WORK_KIND) ?? kindRows[0];
  quickPick.activeItems = [initialRow];
  quickPick.title = options.note;
  quickPick.placeholder = options.fixedKind
    ? "作品名を入力して Enter"
    : "作品名を入力し、種類を選んで Enter（種類はあとから変えられます）";
  // 別のウィンドウへ目を移した拍子に消えると、名前の入力からやり直しになる
  quickPick.ignoreFocusOut = true;
  if (options.initialTitle !== undefined) quickPick.value = options.initialTitle;

  /** 作者が選んでいる種類の行と、選んだ時刻（古い順） */
  const history: Array<{ row: Row; at: number }> = [{ row: initialRow, at: -Infinity }];
  const chosen = (): Row => history[history.length - 1].row;
  let lastValueAt = -Infinity;

  /** 名前を確かめ、通らなければ題に断りを出す。空は Enter のときだけ言う */
  const showCheck = (onAccept: boolean) => {
    const check = checkNewWorkName(quickPick.value, options.existingNames, options.placeName);
    quickPick.title = !check.ok && (onAccept || !check.empty) ? check.reason : options.note;
    return check;
  };
  showCheck(false);

  try {
    // 出ている間に WebView（原稿エディター・パネル）が焦点を取り返したら、窓へ戻す（設計書6.81）。
    // 打った字を名前として読むため createQuickPick で組んでおり、showQuickPickKeepingFocus を通らない
    return await whilePickerOpen(
      () =>
        new Promise<NewWorkAnswer | undefined>((resolve) => {
          let settled = false;
          const finish = (answer: NewWorkAnswer | undefined) => {
            if (settled) return;
            settled = true;
            resolve(answer);
            quickPick.hide();
          };

          quickPick.onDidChangeActive((rows) => {
            const row = rows[0];
            if (!row || row === cancelRow || row.workKind === undefined) return;
            if (now() - lastValueAt <= RESET_WINDOW_MS && row !== chosen()) {
              // 字の知らせのあとに届いた「先頭へ戻す」。作者の選んだ種類へ戻す
              quickPick.activeItems = [chosen()];
              return;
            }
            history.push({ row, at: now() });
          });

          quickPick.onDidChangeValue(() => {
            const at = now();
            lastValueAt = at;
            // 字の知らせの直前に届いた「先頭へ戻す」を取り消す
            while (history.length > 1 && at - history[history.length - 1].at <= RESET_WINDOW_MS) {
              history.pop();
            }
            quickPick.activeItems = [chosen()];
            showCheck(false);
          });

          quickPick.onDidAccept(() => {
            /*
              **画面で選ばれて見えている行**で決める（作者が見たとおりに作る）。ただし字を
              打った直後の Enter は、選び位置を戻す便が VS Code に届く前に来ることがある
              （VS Code が先頭へ上げた行で決まり、名前が「取りやめる」に当たれば黙って閉じる）。
              その間合いの中は、作者が選んでいた種類で決める
            */
            const typedJustNow = now() - lastValueAt <= RESET_WINDOW_MS;
            const picked = typedJustNow
              ? chosen()
              : (quickPick.selectedItems[0] ?? quickPick.activeItems[0] ?? chosen());
            if (isCancelItem(picked)) {
              finish(undefined);
              return;
            }
            const check = showCheck(true);
            // 名前が通らない間は決めない。断りは題に出ている
            if (!check.ok) return;
            finish({ title: check.title, kind: picked.workKind ?? chosen().workKind ?? DEFAULT_WORK_KIND });
          });

          quickPick.onDidHide(() => finish(undefined));
          quickPick.show();
        })
    );
  } finally {
    quickPick.dispose();
  }
}

/**
 * 置き場（書庫）にいまある名前。同じ名前の作品を作らないために、窓を開く前に1回だけ読む。
 *
 * **まだ無い置き場は空**（書庫を初めて作るときは、作品フォルダーと一緒に作る）。
 * 読めなくても作るのは止めない——作る処理（`scaffoldWorkFolder`）が、すでにある
 * フォルダーへは書かずに断る。
 */
export async function readFolderNames(folderPath: string): Promise<string[]> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(path.toUri(folderPath));
    return entries.map(([name]) => name);
  } catch (error) {
    // ログの書き先：作品を作る前で向ける作品が無いので、既定の置き場（命令の入口で外してある）
    if (!(error instanceof vscode.FileSystemError && error.code === "FileNotFound")) {
      logStep(`新規作品の置き場の中を読めませんでした: ${error instanceof Error ? error.message : String(error)}`);
    }
    return [];
  }
}
