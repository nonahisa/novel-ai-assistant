import fs from "node:fs";
import fsp from "node:fs/promises";

/*
  試験が作った一時フォルダーの後片づけ。

  Windows では、書いたばかりのファイルをウイルス対策や索引づくりがまだ開いていて、消せずに落ちることがある
  （EBUSY・ENOTEMPTY）。確かめたいこととは関係が無いので、少し待ってやり直す。
  試験の中で「作者が消した」を真似る削除には使わない。fs を差し替える試験でも使わない（差し替えた物が呼ばれる）
*/
const CLEANUP = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

export function removeTempFolder(folder: string): void {
  fs.rmSync(folder, CLEANUP);
}

export async function removeTempFolderAsync(folder: string): Promise<void> {
  await fsp.rm(folder, CLEANUP);
}
