import * as vscode from "vscode";
import * as path from "./paths";
import { isNotFound } from "./fileRead";

/**
 * 台帳（提案・鍵・履歴など）を、**書き足す前に**読む（2026-12-24）。
 *
 * 台帳はどれも「今ある中身を読む → 足す → 全部を書く」。読みだけが失敗して書きが通ると、空とみなした台帳が
 * 新しい1行で上書きされ、それまでの分が消える（同期される台帳なら、もう1台の分も）。そこで**「無い」ときだけ
 * 空とし、ほかの失敗は投げて書かせない。**
 *
 * **並べるだけ・守るだけの読みには使わない。** 鍵が読めないことで作者の保存が止まる、のように巻き添えが出る。
 * そちらは今までどおり、読めなければ空で動かす。
 */

/** 読み直すまでの待ち。ウイルス対策や同期のアプリが一瞬つかんでいるだけなら、これで通る */
const RETRY_DELAYS_MS: readonly number[] = [50, 200];

/** 台帳を読めなかったので、書かずに止めた。文は作者に見せられる形 */
export class LedgerUnreadableError extends Error {
  constructor(target: string, cause: unknown) {
    super(
      `記録のファイル（${path.basename(target)}）を読めなかったので、書き足すのをやめました。` +
        `前の記録は消えていません。少し待ってから、もう一度お試しください（${cause instanceof Error ? cause.message : String(cause)}）。`
    );
    this.name = "LedgerUnreadableError";
  }
}

/**
 * 今の中身。**無いと分かったときだけ undefined**（空のファイルとは分ける）。ほかの失敗は、少し待って
 * 読み直しても続けば**元の失敗をそのまま投げる**（作者への文は、何を書こうとしていたかを知る呼び手が付ける）。
 *
 * 「在れば書き換え、無ければ作る」口が、書く前に使う。
 */
export async function readBytesIfExists(target: string): Promise<Uint8Array | undefined> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await vscode.workspace.fs.readFile(path.toUri(target));
    } catch (error) {
      if (isNotFound(error)) return undefined;
      if (attempt >= RETRY_DELAYS_MS.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/** 台帳の今の中身。**無ければ空、読めなければ投げる**（`LedgerUnreadableError`） */
export async function readLedgerBytes(target: string): Promise<Uint8Array> {
  try {
    return (await readBytesIfExists(target)) ?? new Uint8Array();
  } catch (error) {
    throw new LedgerUnreadableError(target, error);
  }
}

/** 台帳の今の中身を文字で。無ければ空、読めなければ投げる */
export async function readLedgerText(target: string): Promise<string> {
  return new TextDecoder().decode(await readLedgerBytes(target));
}

/**
 * JSON の控え（見送りの鍵など）を、書く前に読む。**読めなければ投げる。**
 * 無い・JSON として壊れているなら undefined（作り直せる控えなので、壊れていれば作り直す。前からの決まり）
 */
export async function readLedgerJson(target: string): Promise<unknown> {
  const text = await readLedgerText(target);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
