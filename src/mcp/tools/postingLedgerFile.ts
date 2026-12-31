import * as nodePath from "node:path";
import { emptyPostingLedger, POSTING_FILE, readPostingLedger, type PostingLedger } from "../../models/posting";
import { DEFAULT_SETTINGS_DIR } from "../../models/types";
import { decodeBytes } from "../../core/textDecode";
import { readBytesIfExists } from "./readIfExists";
import { describeError, McpToolError } from "./shared";

/** 投稿の台帳を読む（無ければ空）。**壊れていれば断る。直さない**（実装ルール2） */
export function readPostingLedgerFs(folder: string): PostingLedger {
  const file = nodePath.join(nodePath.resolve(folder), DEFAULT_SETTINGS_DIR, POSTING_FILE);
  try {
    const bytes = readBytesIfExists(file);
    return bytes === undefined ? emptyPostingLedger() : readPostingLedger(JSON.parse(decodeBytes(bytes).text)).ledger;
  } catch (error) {
    throw new McpToolError(`${DEFAULT_SETTINGS_DIR}/${POSTING_FILE} を読めませんでした（直していません）：${describeError(error)}`);
  }
}
