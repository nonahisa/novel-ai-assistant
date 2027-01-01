// TypeScript 7 は JS 版のコンパイラ API を持たないため、構文木を読むテストだけ 5.9 を別名で入れて使う。
import * as ts from "typescript-js-api";

/** ソースの中の、画面に出うる文字列1つ（テンプレートは `${}` で切れた1かけらずつ） */
export interface ScreenLiteral {
  readonly line: number;
  /** ソースに書いてあるままの字（引用符つき） */
  readonly raw: string;
  /** 値としての字 */
  readonly text: string;
}

/** ログへ書く呼び出しか（`logStep`・`workLog(…).step`・`aiCallLog(…).line` など） */
function isLogCall(call: ts.CallExpression, file: ts.SourceFile): boolean {
  const target = call.expression;
  if (ts.isIdentifier(target)) return /^(log[A-Z]\w*|log|logger|trace|debug)$/.test(target.text);
  if (!ts.isPropertyAccessExpression(target)) return false;
  const receiver = target.expression.getText(file);
  if (/^console$/.test(receiver)) return true;
  if (/(^|\.)(log|logger)\w*$|Log\([\s\S]*\)$/.test(receiver)) return true;
  return /^log([A-Z]\w*)?$/.test(target.name.text);
}

/** 画面に出ない所か（ログの呼び出しの中、知らせに付けるログ用の名前） */
function isHidden(node: ts.Node, file: ts.SourceFile): boolean {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isCallExpression(current)) {
      if (isLogCall(current, file)) return true;
    }
    if (
      ts.isPropertyAssignment(current) &&
      current.name.getText(file) === "label" &&
      ts.isObjectLiteralExpression(current.parent) &&
      current.parent.properties.some((one) => one.name?.getText(file) === "workFolder")
    ) {
      return true;
    }
  }
  return false;
}

/** 1つのソースから、ログとコメントを除いた文字列を、出てくる順に返す */
export function screenLiterals(fullPath: string, body: string): ScreenLiteral[] {
  const file = ts.createSourceFile(fullPath, body, ts.ScriptTarget.Latest, true);
  const found: ScreenLiteral[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      !isHidden(node, file)
    ) {
      found.push({
        line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        raw: node.getText(file),
        text: node.text,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}
