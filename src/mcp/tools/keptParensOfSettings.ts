import * as fs from "node:fs";
import * as nodePath from "node:path";
import { PAREN_RUBY_KEPT_FILE, parseParenRubyKeptSet, type ParenRubyKept } from "../../models/parenRubyKept";

/** 丸括弧ルビ一覧の「そのまま」（設計書6.12.10）。無いときだけ空。壊れていたら投げる（言い添えがルビになって出る） */
export function keptParensOfSettings(settingsFolder: string | undefined): ParenRubyKept[] {
  if (settingsFolder === undefined) return [];
  let text: string;
  try {
    text = fs.readFileSync(nodePath.join(settingsFolder, PAREN_RUBY_KEPT_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return parseParenRubyKeptSet(JSON.parse(text.replace(/^\uFEFF/, ""))).kept;
}
