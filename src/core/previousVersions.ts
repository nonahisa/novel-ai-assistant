import * as path from "./pathText";
import { pad2 } from "./pad2";

/**
 * 「以前のバージョン」フォルダー（設計書6.70.4。作者の答え 2026-12-10）の名前と、写しの名付け方。
 *
 * 台本の書式への変換の前に、変える前の原稿を作品フォルダーの直下のここへ写す。消さないかぎり
 * 残り、GitHub の同期にも入る（`.gitignore` の外す一覧には足さない）。
 *
 * **中の写しは話ではない。** 写しの名前は「第1話 出会い（変換前 …）.txt」のように話数が読めるので、
 * 外し忘れた走査では同じ話が2つある状態になる。フォルダーの名前はここの定数だけを使い、外している所は
 * `test/unit/cross/previousVersionsExcluded.test.ts` が見張る。
 *
 * ここは vscode に触らない（書くのは `previousVersionStore.ts`。MCP・モバイル版も名前だけを使う）。
 */
export const PREVIOUS_VERSIONS_DIR = "以前のバージョン";

/** 作品フォルダーからの相対の道が、「以前のバージョン」の中か（または、そのフォルダーそのものか） */
export function isPreviousVersionsPath(relative: string): boolean {
  return relative.split(/[\\/]+/).includes(PREVIOUS_VERSIONS_DIR);
}

/** 同じ分に何度も変換したときに試す名前の数。これを超えたら写しを諦める（原稿も書き換えない） */
export const PREVIOUS_VERSION_NAME_TRIES = 100;

/**
 * 写しの名前の候補を、試す順に並べる。
 *
 * 「話のファイル名の幹（変換前 2026-12-10 0812）.txt」。同じ名前があれば番号を足す
 * （「…0812 2）」）。拡張子は元のまま。番号を括弧の中に入れるのは、幹の後ろに数字が付くと
 * 話数や改稿の番号に見えるため。
 */
export function previousVersionFileNames(
  fileName: string,
  at: Date,
  tries: number = PREVIOUS_VERSION_NAME_TRIES
): string[] {
  const extension = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - extension.length);
  const stamp =
    `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ` +
    `${pad2(at.getHours())}${pad2(at.getMinutes())}`;
  const names = [`${stem}（変換前 ${stamp}）${extension}`];
  for (let n = 2; n <= tries; n += 1) {
    names.push(`${stem}（変換前 ${stamp} ${n}）${extension}`);
  }
  return names;
}
