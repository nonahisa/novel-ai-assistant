import * as vscode from "vscode";
import { manuscriptLedgerKey, takeOwnOpening } from "./manuscriptTab";

/**
 * 作者が VS Code の「エディターを再度開く」で、原稿の画面（縦書・横書・脚本・note）を選んだかを見分ける
 * （作者の声 2027-01-01「何回エディター直しても縦書きで出ます」。設計書6.25.5）。
 *
 * VS Code は「選んで開いた」ことを教えない。**同じ話の別の画面を、製品でない者が替えたとき**だけを、選んだと読む。
 * - 同じ話の別の画面が閉じてすぐ、新しい画面が来た
 * - 同じ列に別の画面が並んだまま、新しい画面が来た（元のタブがまだ閉じていない・「別のエディターで開く」）
 *
 * 数えないもの：製品が開いた画面（作品一覧・前後の話など。`markOwnOpening`）、ウィンドウの復元、閉じていた話を
 * エクスプローラーから開いたもの、別の列に並べて開いたもの。
 */

/** 閉じたばかりのタブを「替えた」と読む間。VS Code は新しい画面を作る前後で、元のタブを閉じる */
const REPLACED_WITHIN_MS = 2_000;
/** 閉じたタブの控えを持つ長さ（画面の立ち上がりが遅いことがある） */
const CLOSED_KEPT_MS = 60_000;

/** 閉じたタブ：話の鍵 → 画面の種類と時刻 */
const closed = new Map<string, Array<{ type: string; at: number }>>();
/** 起動した時点で在ったタブ。**復元された画面は、いつ立ち上がっても「選んだ」と読まない**（裏のタブは後から来る） */
let restored = new Set<string>();

interface Face {
  key: string;
  /** 入口の ID。文字だけの画面は "text" */
  type: string;
}

const TEXT = "text";
const nameOf = (face: Face): string => JSON.stringify([face.key, face.type]);

function faceOf(tab: vscode.Tab): Face | undefined {
  const input: unknown = tab.input;
  if (input instanceof vscode.TabInputText) return { key: manuscriptLedgerKey(input.uri), type: TEXT };
  if (input instanceof vscode.TabInputCustom) return { key: manuscriptLedgerKey(input.uri), type: input.viewType };
  return undefined;
}

/** タブの開け閉めを見張る。起動のときに1回だけ呼ぶ */
export function watchReplacedFaces(): vscode.Disposable {
  closed.clear();
  restored = new Set();
  try {
    for (const tab of vscode.window.tabGroups.all.flatMap((group) => group.tabs)) {
      const face = faceOf(tab);
      if (face) restored.add(nameOf(face));
    }
    return vscode.window.tabGroups.onDidChangeTabs((event) => {
      const now = Date.now();
      for (const tab of event.closed) {
        const face = faceOf(tab);
        if (!face) continue;
        restored.delete(nameOf(face));
        const kept = (closed.get(face.key) ?? []).filter((one) => now - one.at <= CLOSED_KEPT_MS);
        closed.set(face.key, [...kept, { type: face.type, at: now }]);
      }
    });
  } catch {
    // タブを読めない環境では見分けない（作品の記録どおりに開く）
    return { dispose: () => undefined };
  }
}

/** 立ち上がってきた画面1つ */
export interface FaceArrival {
  /**
   * 作者が選んで替えた画面か。画面が動き出したとき（`ready`）に1回だけ訊く——立ち上がりの途中では、
   * 元のタブが閉じた知らせがまだ届いていないことがある
   */
  chosen(): boolean;
}

/** 画面がつながりに来た。**最初の await より前に呼ぶ**（製品が開いた印と、来た時刻を控える） */
export function faceArrived(key: string, viewType: string): FaceArrival {
  const at = Date.now();
  const ours = takeOwnOpening(key, viewType);
  const wasThere = restored.delete(nameOf({ key, type: viewType }));
  return {
    chosen() {
      const replaced = (closed.get(key) ?? []).some((one) => one.type !== viewType && one.at >= at - REPLACED_WITHIN_MS);
      closed.delete(key);
      if (ours || wasThere) return false;
      return replaced || besideAnother(key, viewType);
    },
  };
}

/** その画面が前に出ている列に、同じ話の別の画面も並んでいるか */
function besideAnother(key: string, viewType: string): boolean {
  try {
    return vscode.window.tabGroups.all.some((group) => {
      const faces = group.tabs.map((tab) => ({ tab, face: faceOf(tab) })).filter((one) => one.face?.key === key);
      return (
        faces.some(({ tab, face }) => tab.isActive && face?.type === viewType) &&
        faces.some(({ face }) => face?.type !== viewType)
      );
    });
  } catch {
    return false;
  }
}
