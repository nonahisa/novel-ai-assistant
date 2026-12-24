import fs from "node:fs";
import { endsMidLine } from "../../core/jsonlAppend";

/**
 * 1行1件の台帳へ足す（MCP の側の、ただ1つの追記の口）。`text` は改行で終わる形で渡す。
 *
 * **追記だけ（`a`）。** 複数のクライアント・複数の機械が同時に書いても、行が並ぶだけで両方残る。
 * 前の行が途中で切れていれば（電源・同期の途中・空き不足）、改行から始める——つなげて書くと、
 * 切れた行と一緒に、いま足す1件まで読めなくなる。
 */
export function appendLinesToFile(target: string, text: string): void {
  fs.appendFileSync(target, `${mayEndMidLine(target) ? "\n" : ""}${text}`, "utf8");
}

/**
 * 行の途中で終わっているか。見るのは最後の1バイトだけ（記録は長くなる）。
 *
 * **読めなくても、足すのはやめない**（ほかのアプリが掴んでいる・読みだけ禁じてある）。終わり方が
 * 分からないので改行から始める。改行で終わっていたなら空の行が1つできるが、読む側はどれも飛ばす
 */
function mayEndMidLine(target: string): boolean {
  let file: number;
  try {
    file = fs.openSync(target, "r");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
  try {
    const { size } = fs.fstatSync(file);
    if (size === 0) return false;
    const last = new Uint8Array(1);
    return fs.readSync(file, last, 0, 1, size - 1) !== 1 || endsMidLine(last);
  } catch {
    return true;
  } finally {
    fs.closeSync(file);
  }
}
