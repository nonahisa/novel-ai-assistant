import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import {
  WINDOW_CARD_DIRECTORY,
  WINDOW_CARD_STALE_AFTER_MS,
  describeWindowCards,
  parseWindowCard,
  shortMachineName,
  type WindowCard,
  type WindowCardView,
} from "../../core/windowCard";
import { mcpGlobalStorageRoot } from "../globalStorage";

/**
 * いまどの窓がどの版で動いているかを返す（MCP の道具 `windows.list`。
 * 作者の依頼、2026-09-22）。
 *
 * **読むだけ。** 拡張機能が保管庫へ書いた「窓の札」（`core/windowCard.ts`）を
 * 並べて返す。札を消すのも直すのも拡張機能の側で、ここは1バイトも書かない
 * ——古い札を片づけたくなっても、**それが本当に閉じた窓の札かは、
 * こちらからは決められない**（眠っていた窓は起きれば打ち直す）。
 *
 * **作品の中身は1文字も読まない。** 札にあるのは版・窓の名前・開いている
 * フォルダーの場所だけなので、作品フォルダーの許可（6.87.10）の対象外で、
 * `mcp.version` と同じ扱いにしてある（`folder` を取らない）。
 *
 * **1枚壊れていても一覧は止めない。** 読めなかった札はファイル名と理由を
 * `unreadable` に添えて返す——黙って落とすと、「窓が1つ足りない」理由が
 * 呼んだ側に分からない。
 */

export interface WindowsListResult {
  /**
   * このサーバーが走っている機械の名前（`shortMachineName`）。
   *
   * **一覧が「どの機械の窓か」を返事そのものに書く。** 札は機械ごとの
   * 保管庫にあるので、ここに並ぶのは1台ぶんだけである（0.83.x、作者の依頼「B2」）。
   */
  machineName: string | null;
  /** 札を探した場所。**見つからないときに、どこを見たかを伝えるため** */
  storage: string | null;
  windows: WindowCardView[];
  unreadable: { file: string; reason: string }[];
  note: string;
}

/**
 * このサーバーが走っている機械の名前。`mcp.version` と `windows.list` が通す。
 *
 * 札を書く拡張機能と同じ `shortMachineName` で均す——片方だけ均し方が
 * 違うと、同じ機械の名前が食い違って見える。**取れなくても失敗にしない**
 * （版を訊いただけで落ちる道具にしない）。
 */
export function mcpMachineName(): string | null {
  try {
    return shortMachineName(os.hostname());
  } catch {
    return null;
  }
}

export function windowsList(now: Date = new Date()): WindowsListResult {
  const root = mcpGlobalStorageRoot();
  const machineName = mcpMachineName();
  const staleMinutes = Math.round(WINDOW_CARD_STALE_AFTER_MS / 60_000);
  const note =
    `probablyClosed は、記録が ${staleMinutes} 分より長く書き直されていない窓です` +
    "（閉じたときに記録を消し損ねたもの。眠っていた窓は起きれば戻ります）。" +
    "窓の記録はこの機械の保管庫にあるので、別の機械の窓は出ません（machineName がこの機械）。" +
    "manuscripts は原稿エディターの未送信の状態です（unsent・stage・unsentSeconds・" +
    "pendingEdits・lengthGap・rescueKept。本文は載りません）。記録は状態が変わったときと" +
    "5分ごとにしか書き直さないので、silentSeconds（最後に画面から何か届いてからの秒数）は" +
    "実際より最大5分ほど長く出ることがあります。stateUnknown が true なら、この拡張機能ホストが" +
    "受け持っていない原稿エディターがあり（orphanTabs）、その状態は分かりません。";

  if (!root) {
    return {
      machineName,
      storage: null,
      windows: [],
      unreadable: [],
      note:
        "保管庫の場所が分かりませんでした（MCPサーバーのファイルの場所が読めず、" +
        "NOVELAI_GLOBAL_STORAGE も指定されていません）。" +
        note,
    };
  }

  const directory = nodePath.join(root, ...WINDOW_CARD_DIRECTORY);
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    // まだ1つも札が無い（拡張機能を起動していない・古い版）。失敗にしない
    return {
      machineName,
      storage: directory,
      windows: [],
      unreadable: [],
      note:
        "窓の記録が1つもありません（この機械で拡張機能がまだ起動していないか、" +
        "窓の記録を書かない古いバージョンが動いています）。" +
        note,
    };
  }

  const cards: WindowCard[] = [];
  const unreadable: { file: string; reason: string }[] = [];
  for (const name of names.sort()) {
    // 書きかけの一時ファイル（`atomicWriteFile` の `.tmp`）は札ではない
    if (!name.endsWith(".json")) continue;
    let text: string;
    try {
      text = fs.readFileSync(nodePath.join(directory, name), "utf8");
    } catch (error) {
      unreadable.push({
        file: name,
        reason: `読めませんでした: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const card = parseWindowCard(text);
    if (!card) {
      unreadable.push({ file: name, reason: "窓の記録の形になっていません" });
      continue;
    }
    cards.push(card);
  }

  return {
    machineName,
    storage: directory,
    windows: describeWindowCards(cards, now),
    unreadable,
    note,
  };
}
