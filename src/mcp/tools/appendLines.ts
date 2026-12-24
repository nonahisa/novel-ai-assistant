import fs from "node:fs";
import { endsMidLine } from "../../core/jsonlAppend";

/**
 * 1行1件の台帳へ足す（MCP の側の、ただ1つの追記の口）。`text` は改行で終わる形で渡す。
 *
 * **追記だけ（`a+`）。** 複数のクライアント・複数の機械が同時に書いても、行が並ぶだけで両方残る。
 * 前の行が途中で切れていれば（電源・同期の途中・空き不足）、改行から始める——つなげて書くと、
 * 切れた行と一緒に、いま足す1件まで読めなくなる。見るのは最後の1バイトだけ（記録は長くなる）。
 */
export function appendLinesToFile(target: string, text: string): void {
  const file = fs.openSync(target, "a+");
  try {
    const { size } = fs.fstatSync(file);
    const last = new Uint8Array(1);
    const read = size > 0 ? fs.readSync(file, last, 0, 1, size - 1) : 0;
    fs.appendFileSync(file, `${read === 1 && endsMidLine(last) ? "\n" : ""}${text}`, "utf8");
  } finally {
    fs.closeSync(file);
  }
}
