import { screenLiterals } from "./screenLiterals";
import { srcSources } from "./srcSources";

/**
 * 画面に出る文の、くだけた言い方の見張り（作者の決定 D0334・D0336・D0342、2027-01-01）。
 *
 * 言い換えの表は `~/.claude/dev-helper/data/手順/画面の言葉の表_モバイル版_20270101.md`。
 * 直しは画面のまとまりごとに進めるので、**言葉の表はここに1つ、見る範囲は試験ごと**に持つ
 * （`cross/syncWording.test.ts`・`cross/postingAiWording.test.ts`）。
 */
export const CASUAL: ReadonlyArray<readonly [word: RegExp, instead: string]> = [
  [/取り寄せ/, "ダウンロード・追加"],
  [/確かめ/, "確認"],
  [/もう一度押し/, "もう一度お試しください（名前を言うなら ［○○］を押してください）"],
  [/ネットにつなが|(GitHub|ドライブ)とつなが|つながって(いま|から)/, "接続"],
  [/機械/, "端末・パソコン"],
  [/台帳|目録|系譜/, "記録・ファイルの一覧・変更の履歴"],
  [/(?<!読み込)読め(な|ま|ず)/, "読み込めません"],
  [/書けません/, "保存できません"],
  [/招[くいけ]/, "招待"],
  [/断られ/, "拒否されました・許可されませんでした"],
  [/そろえ|そろって|揃/, "同期・統一"],
  [/無くな/, "見つからない・削除された"],
  [/同じ(所|ところ)/, "同じ箇所"],
  [/写し|写[すせ]/, "コピー"],
  [/控え/, "バックアップ・同期の記録"],
  [/置き場(?!所)/, "保存先・リポジトリ"],
  [/(?<!見)送りました|送れませ|送れなかった|送っていません|受け取りました|受け取れませ|受け取れなかった/, "送信・受信"],
  [/ので、/, "ため、"],
  [/済んでから/, "完了後に"],
  [/照ら[しせす]/, "照合・確認"],
  [/壊れて/, "破損している"],
  [/つながりま|つながらな/, "接続できません"],
];

export interface Found {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

export interface CasualScope {
  /** 見るファイル（`src/` からの道） */
  readonly scope: RegExp;
  /** まるごと見ないファイルと、その理由 */
  readonly skipped: ReadonlyArray<readonly [file: string, reason: string]>;
  /** 残してあるボタンと項目の名前（作者が名前の表で見ている途中）。替えたらここから消す */
  readonly names: ReadonlyArray<readonly [file: string, name: string]>;
  /** 名前ではないが残す文と、その理由 */
  readonly allowed: ReadonlyArray<readonly [file: string, snippet: string, reason: string]>;
}

/** HTML の台本（何行もあるテンプレート）から、コメントを抜く。`${}` で切れたコメントは端まで抜く */
function withoutComments(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[\s\S]*?\*\//, "")
    .replace(/(^|\s)\/\/[^\n]*/g, "$1")
    .replace(/(\/\*|<!--)[\s\S]*$/, "");
}

const isCasual = (text: string): boolean => CASUAL.some(([word]) => word.test(text));

export function findCasual(file: string, fullPath: string, body: string): Found[] {
  return screenLiterals(fullPath, body)
    .filter((one) => isCasual(one.text))
    .flatMap((one) => {
      // HTML の台本は1つが何百行もあるので、当たった行だけを出す
      const isScript = one.text.includes("\n") && /^\s*(<[a-z!/]|\/[*/]|function |const |var )/m.test(one.text);
      const lines = isScript || file.startsWith("views/")
        ? withoutComments(one.text).split("\n").map((line) => line.trim())
        : [one.text];
      return lines.filter(isCasual).map((text) => ({ file, line: one.line, text }));
    });
}

/** 直していない文（`left`）と、もう無いのに許してある行（`unused`） */
export function checkCasual(input: CasualScope): { /** 見たファイルの数。減ったら、名前が変わって見落としている */ files: number; left: string[]; unused: unknown[] } {
  const isName = (found: Found, [file, name]: readonly [string, string]): boolean =>
    found.file === file && found.text === name;
  const isAllowed = (found: Found, [file, snippet]: readonly [string, string, string]): boolean =>
    found.file === file && found.text.includes(snippet);

  const sources = srcSources().filter(({ file }) => input.scope.test(file));
  const findings = sources
    .filter(({ file }) => !input.skipped.some(([skipped]) => skipped === file))
    .flatMap(({ file, fullPath, body }) => findCasual(file, fullPath, body));
  return {
    files: sources.length,
    left: findings
      .filter(
        (found) =>
          !input.names.some((one) => isName(found, one)) && !input.allowed.some((one) => isAllowed(found, one))
      )
      .map((found) => {
        const instead = CASUAL.filter(([word]) => word.test(found.text)).map(([, words]) => words);
        return `${found.file}:${found.line} ${found.text.trim()} → ${instead.join("／")}`;
      }),
    unused: [
      ...input.names.filter((one) => !findings.some((found) => isName(found, one))),
      ...input.allowed.filter((one) => !findings.some((found) => isAllowed(found, one))),
    ],
  };
}
