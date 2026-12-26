import { fileReader, isNotFound } from "./fileRead";
import { mapLimit } from "./mapLimit";
import * as path from "./paths";

/**
 * 1件1ファイルの設定資料を、フォルダーごとまとめて読む（設計書6.107）。人物とほかの資料が同じものを使う。
 *
 * 1件ずつ待って読むと、起動の直後は待つたびに順番待ちが付き、話を開くまでに0.5秒かかっていた（2026-12-26 の測り）。
 *
 * **返す順は一覧の順。** 番号の重なりは「一覧で先のほうを採る」ので、読み終わった順に渡すと、開くたびに
 * 別の資料が出る。中身の解釈と、壊れていたときの扱いは呼び手が決める
 */

/** 同時に読む数。設定資料は1件数KBなので、待つ回数を減らすほうを採る */
const READ_TOGETHER = 32;

export type RecordFile = { name: string; fullPath: string } & (
  | { bytes: Uint8Array }
  /** 読めなかった。1件の失敗で、ほかの資料まで読めないことにしない */
  | { error: unknown }
);

/** フォルダーが無ければ空。一覧そのものを読めなければ投げる（「無い」とみなさない） */
export async function readRecordFiles(directory: string): Promise<RecordFile[]> {
  const reader = await fileReader();
  let entries;
  try {
    entries = await reader.readDirectory(directory);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
  const names = entries
    // `_index.json` などは資料ではない
    .filter(([name, kind]) => kind === "file" && name.endsWith(".json") && !name.startsWith("_"))
    .map(([name]) => name);
  return mapLimit(names, READ_TOGETHER, async (name): Promise<RecordFile> => {
    const fullPath = path.join(directory, name);
    try {
      return { name, fullPath, bytes: await reader.readFile(fullPath) };
    } catch (error) {
      return { name, fullPath, error };
    }
  });
}
