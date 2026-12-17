/**
 * 新規作品の名前の決まり（設計書6.97.9）。
 *
 * 作品名は**そのままフォルダー名になる**。名前と種類を1つの窓で訊く画面
 * （`features/newWorkDialog.ts`）が打つたびにこれで確かめ、断っている間は
 * Enter で決まらない。作ってから失敗すると、作者は窓を開き直して名前から
 * 打ち直すことになるので、作る前に断る。
 *
 * Claude Code からの依頼（`core/setupRequest.ts` の `checkWorkTitle`）も、
 * 使えない字の決まりはここから取る——「依頼で通した名前は、入力画面でも通る」
 * を1か所で守るため。
 *
 * VS Code API に依存しない。
 */

/** フォルダー名に使えない字（Windows の決まり。Mac・Linux でも避けておけば持ち運べる） */
const FORBIDDEN_FOLDER_CHARS = /[/\\:*?"<>|]/u;

/** フォルダー名に使えない字を含むか */
export function hasForbiddenFolderChars(value: string): boolean {
  return FORBIDDEN_FOLDER_CHARS.test(value);
}

export type NewWorkNameCheck =
  | { ok: true; title: string }
  | {
      ok: false;
      /** 窓に出す断りの一文 */
      reason: string;
      /**
       * 空で断ったか。**開いたばかりの空の窓で、いきなり断りを出さない**ために
       * 画面の側が見分ける（空は Enter を押したときだけ言う）
       */
      empty: boolean;
    };

/**
 * 名前を確かめる。
 *
 * @param value 窓に打たれた字（前後の空白は落として使う——貼り付けで紛れ込む）
 * @param existingNames 置き場（書庫）にいまあるフォルダー・ファイルの名前
 * @param placeName 断りの文に添える置き場の名前（書庫のフォルダー名）
 */
export function checkNewWorkName(
  value: string,
  existingNames: readonly string[],
  placeName?: string
): NewWorkNameCheck {
  // JavaScript の trim は全角の空白（U+3000）も落とす
  const title = value.trim();
  if (title.length === 0) {
    return { ok: false, reason: "作品名を入力してください", empty: true };
  }
  if (hasForbiddenFolderChars(title)) {
    return {
      ok: false,
      reason: "フォルダ名に使えない文字（/ \\ : * ? \" < > |）が含まれています",
      empty: false,
    };
  }
  const key = folderKey(title);
  if (existingNames.some((name) => folderKey(name) === key)) {
    return {
      ok: false,
      reason: placeName
        ? `「${placeName}」に「${title}」がもうあります。別の名前にしてください`
        : `「${title}」はもうあります。別の名前にしてください`,
      empty: false,
    };
  }
  return { ok: true, title };
}

/**
 * 同じフォルダーになる名前を同じ鍵にする。
 *
 * - **英字の大文字・小文字を区別しない**（Windows と Mac の既定では同じフォルダーになる）
 * - **合成済みと分解した仮名をそろえる**（Mac はファイル名を分解した形で返すことがある。
 *   「ガ」と「カ＋濁点」は画面では同じに見える）
 */
function folderKey(name: string): string {
  return name.trim().normalize("NFC").toLowerCase();
}
