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

/** 写しを置く場所（作品フォルダーの直下）。**置く側も、走査から外す側もこれで決める** */
export function previousVersionsFolder(workFolder: string): string {
  return path.join(workFolder, PREVIOUS_VERSIONS_DIR);
}

/** 名前が「以前のバージョン」か。Mac は濁点を分けた字（NFD）で返すことがあるので、組んでから比べる */
function isFolderName(name: string): boolean {
  return name.normalize("NFC") === PREVIOUS_VERSIONS_DIR;
}

/**
 * そのフォルダーが、作品の「以前のバージョン」か。
 *
 * **作品フォルダーの直下だけ。** 深い所の同じ名前のフォルダーは作者の章でありうるので、
 * 名前だけで外すと、その中の話が一覧から黙って消える。
 */
export function isPreviousVersionsFolder(workFolder: string, folderPath: string): boolean {
  return (
    isFolderName(path.basename(folderPath)) &&
    path.normalizeForComparison(path.dirname(folderPath)) ===
      path.normalizeForComparison(path.dirname(previousVersionsFolder(workFolder)))
  );
}

/**
 * **作品フォルダーからの相対の道**が、写しか（「以前のバージョン」そのものと、その中）。
 *
 * 直下のほか、書庫の根を作品として登録したときの `作品B/以前のバージョン/` も、写しの名前の形を
 * していれば写しとみなす（`isPreviousVersionCopy`）。
 */
export function isPreviousVersionsPath(relative: string): boolean {
  return isFolderName(relative.split(/[\\/]+/)[0] ?? "") || isPreviousVersionCopy(relative);
}

/**
 * 括弧の中に書く、何の写しか。「退避の文」は、同期の退避から取り出した文（設計書5.5.18 ①）。
 * 足すときは、すぐ下の形にも足す（足さないと、書庫の根から数える所で話に見える）
 */
export type PreviousVersionLabel = "変換前" | "退避の文";

/** 下の `previousVersionFileNames` が作る名前の形 */
const COPY_NAME = /（(?:変換前|退避の文) \d{4}-\d{2}-\d{2} \d{4}(?: \d+)?）\.[^.]+$/;

/**
 * 道の根が作品フォルダーとは限らない所で、写しのファイルを見分ける（同期で変わったファイルの件数
 * 〔git の返す道は置き場の根から〕・書庫の根を作品として登録した走査・何作も固めた ZIP。どれも
 * 作品の名前が頭に付く）。
 *
 * 根が分からないので、フォルダーの名前と**写しの名前の形の両方**で決める。作者の章フォルダーの
 * 話は名前の形が違うので、外れない。
 */
export function isPreviousVersionCopy(relative: string): boolean {
  const segments = relative.normalize("NFC").split(/[\\/]+/);
  return isFolderName(segments[segments.length - 2] ?? "") && COPY_NAME.test(segments[segments.length - 1]);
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
  tries: number = PREVIOUS_VERSION_NAME_TRIES,
  label: PreviousVersionLabel = "変換前"
): string[] {
  const extension = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - extension.length);
  const stamp =
    `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ` +
    `${pad2(at.getHours())}${pad2(at.getMinutes())}`;
  const names = [`${stem}（${label} ${stamp}）${extension}`];
  for (let n = 2; n <= tries; n += 1) {
    names.push(`${stem}（${label} ${stamp} ${n}）${extension}`);
  }
  return names;
}
