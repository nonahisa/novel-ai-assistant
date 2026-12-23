import * as vscode from "vscode";
import { DEFAULT_RUBY_LAYOUT, parseRubyLayout, type RubyLayout } from "../core/rubyLayout";

/** 設定の鍵（`novelai.` から後ろ） */
const RUBY_LAYOUT_SETTING = "export.rubyAlign";

/** PDF・EPUB のルビの組み方。書き出しと EPUBエディターの見本が同じものを読む */
export function rubyLayoutSetting(): RubyLayout {
  return parseRubyLayout(
    vscode.workspace.getConfiguration("novelai").get<string>(RUBY_LAYOUT_SETTING, DEFAULT_RUBY_LAYOUT)
  );
}
