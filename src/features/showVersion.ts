import * as vscode from "vscode";
import { fromUri } from "../core/paths";
import * as path from "../core/paths";
import { AIRegistry } from "../ai/registry";
import { isVectorSearchEnabled } from "./vectorSearch";
import { notifyDone } from "../views/notify";
import { hostPlatform } from "../core/runtime";
import type { WorkEntry } from "../models/types";
import { readWindowIdentity, type WindowIdentity } from "./windowCard";

/**
 * 拡張機能の版と、いまの環境を出す。
 *
 * ## なぜ版だけで終わらせないか
 *
 * 版が分かっても、**不具合を伝えるときに要るのはその周りの情報**である。
 * 「どのAIで」「VS Codeはいくつで」「意味検索は入か」が分からないと、
 * こちらは同じ状態を作れない。作者が画面を写して送るより、
 * **そのまま貼れる文字列**にしておくほうが手間がかからない。
 *
 * ## 版はpackage.jsonから取る
 *
 * ここに数字を書くと、版を上げたときに直し忘れて**実際と違う版を
 * 名乗る**。それは「直したはずの不具合が直っていない」と誤解させる。
 */

export interface VersionInfo {
  displayName: string;
  version: string;
  vscodeVersion: string;
  platform: string;
  /** 選ばれているAI。未設定なら undefined */
  ai?: { provider: string; model: string; paid: boolean };
  vectorSearch: boolean;
  /**
   * どの窓・どの機械か（作者の依頼「B2」、2026-09-22 未明）。
   *
   * MCP の `windows.list` の札と**同じ中身**を出す——2台で作業するとき、
   * 画面の表示と機械の返事を突き合わせられるように。省略すると出さない。
   */
  window?: WindowIdentity;
}

/**
 * 貼り付けられる形にまとめる。
 *
 * VS Code APIに触れないので、ここだけ単体テストできる。
 */
export function buildVersionReport(info: VersionInfo): string {
  const lines = [
    `${info.displayName} ${info.version}`,
    "",
    ...windowLines(info.window),
    `VS Code: ${info.vscodeVersion}`,
    `OS: ${info.platform}`,
    info.ai
      ? `AI: ${info.ai.provider} / ${info.ai.model}${info.ai.paid ? "（有料）" : "（無料）"}`
      : "AI: 未設定",
    `意味検索: ${info.vectorSearch ? "入" : "切"}`,
    // ライセンスもここで明示する（作者の依頼、2026-10-25「足してください」）。
    // 法律上の条件は配布物に同梱した2つのファイルで満たしている。ここは見つけやすくするため
    `ライセンス: MIT（同梱の ${LICENSE_FILES.join("・")}）`,
  ];
  return lines.join("\n");
}

/**
 * 配布物に同梱するライセンスの表示（`scripts/releaseSupport.mjs` の許可リストと同じ名前）。
 * リポジトリでは `LICENSE` だが、vsce が梱包するときに `LICENSE.txt` へ名前を変える
 */
const LICENSE_FILES = ["LICENSE.txt", "THIRD-PARTY-NOTICES.md"] as const;

/**
 * 窓と機械の行。**版のすぐ下に置く**——2台で見比べるときに最初に要るのは
 * 「どの窓か」で、AIや意味検索の行はその次である。
 *
 * - 取れない機械の名前は**空で名乗らない**（行ごと出さない）
 * - 開発ホストの行は**そうであるときだけ**出す。普段の窓で「いいえ」を
 *   毎回読ませる必要は無い
 */
function windowLines(window: WindowIdentity | undefined): string[] {
  if (!window) return [];
  const works = window.works.length > 0 ? `（作品: ${window.works.join("・")}）` : "";
  const lines = [`窓: ${window.name ?? "（フォルダーを開いていない窓）"}${works}`];
  if (window.machineName) lines.push(`パソコン: ${window.machineName}`);
  if (window.developmentHost) {
    lines.push("拡張機能開発ホスト: はい（手元のソースで動いています）");
  }
  return lines;
}

/**
 * 「OS:」の欄に出す名前。
 *
 * **ブラウザ版には OS の名前が無い**（`process` が無い）。以前は
 * `process.platform` を素で読んでいて、ブラウザ版で押すと
 * `process is not defined` の窓が出て落ちた（2026-09-23、実機）。
 * 不具合を伝えるための表示なので、「ブラウザ版で動いている」こと自体が要る情報になる。
 */
export function platformLabel(platform: string | undefined): string {
  return platform ?? "ブラウザ版";
}

export async function showVersion(
  context: vscode.ExtensionContext,
  registry: AIRegistry,
  /** 登録簿の作品。窓で開いている作品の名前を引く（省略すると作品を添えない） */
  listWorks: () => readonly WorkEntry[] = () => []
): Promise<void> {
  // 版の表示は「いま何を既定にしているか」を見せるだけなので、割当を見ない
  const resolved = registry.resolve("default");
  const packageJson = context.extension.packageJSON as {
    displayName?: string;
    version?: string;
  };

  const report = buildVersionReport({
    displayName: packageJson.displayName ?? "統合小説執筆環境",
    version: packageJson.version ?? "（不明）",
    vscodeVersion: vscode.version,
    platform: platformLabel(hostPlatform()),
    ai: resolved
      ? {
          provider: resolved.provider.displayName,
          model: resolved.model,
          paid: resolved.provider.isPaid,
        }
      : undefined,
    vectorSearch: isVectorSearchEnabled(),
    window: await readWindowIdentity(context, listWorks()),
  });

  const copy = "コピー";
  const changelog = "変更履歴を見る";
  const license = "ライセンスを見る";
  const picked = await vscode.window.showInformationMessage(
    report.split("\n")[0],
    { modal: true, detail: report.split("\n").slice(2).join("\n") },
    copy,
    changelog,
    license
  );

  if (picked === license) {
    await openLicenseFiles(context);
    return;
  }

  if (picked === copy) {
    await vscode.env.clipboard.writeText(report);
    notifyDone(
      "コピーしました。不具合を伝えるときに貼り付けてください。"
    );
    return;
  }
  if (picked === changelog) {
    // 拡張機能に同梱してある。どのエディターで開くかは作者の設定に任せる
    const file = path.toUri(
      path.join(fromUri(context.extensionUri), "CHANGELOG.md")
    );
    try {
      await vscode.workspace.fs.stat(file);
      await vscode.commands.executeCommand("vscode.open", file);
    } catch {
      vscode.window.showWarningMessage(
        "変更履歴が見つかりませんでした。GitHubのCHANGELOG.mdをご覧ください。"
      );
    }
  }
}

/**
 * 同梱のライセンスの表示を開く（本体の MIT と、同梱ライブラリの表示）。
 *
 * 配布物では `LICENSE.txt`、拡張機能開発ホスト（リポジトリから起こした窓）では
 * `LICENSE` なので、両方を順に探す。見つからなければ GitHub を案内する
 */
async function openLicenseFiles(context: vscode.ExtensionContext): Promise<void> {
  const root = fromUri(context.extensionUri);
  const candidates = [["LICENSE.txt", "LICENSE"], ["THIRD-PARTY-NOTICES.md"]];
  let opened = 0;
  for (const names of candidates) {
    for (const name of names) {
      const file = path.toUri(path.join(root, name));
      try {
        await vscode.workspace.fs.stat(file);
        await vscode.commands.executeCommand("vscode.open", file);
        opened++;
        break;
      } catch {
        // 次の名前を試す
      }
    }
  }
  if (opened === 0) {
    vscode.window.showWarningMessage(
      "ライセンスの表示が見つかりませんでした。GitHubのLICENSEとTHIRD-PARTY-NOTICES.mdをご覧ください。"
    );
  }
}
