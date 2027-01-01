import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import * as path from "../core/paths";
import { fromUri } from "../core/paths";
import type { WorkEntry } from "../models/types";
import { canRunProcesses } from "../core/runtime";
import {
  atomicWriteFile,
  KeepingReplaceError,
  pruneManagedRecoveries,
  replaceKeepingRecovery,
} from "../core/atomicWrite";
import {
  AI_INSTRUCTION_TARGETS,
  AI_INSTRUCTION_TEMPLATE_PATH,
  AiInstructionFormatError,
  applyUsageToInstructionBody,
  buildAiInstructionDocument,
  mergeCodexToml,
  mergeMcpServersJson,
  type AiInstructionTarget,
  type McpRegistration,
} from "../core/aiInstructions";
import type { AiInstructionUsage } from "../core/aiInstructionUsage";
import { AiInstructionUsageStore } from "../core/aiInstructionUsageStore";
import { hashBytes } from "../core/hash";
import { readBytesIfExists } from "../core/ledgerRead";
import { PAGE_TEMPLATES } from "../core/outboxTemplate";
// **保管庫の場所は1か所で決める**（助言方針の控えも同じ場所へ置くため）
import { globalStorageRoot } from "./globalStoragePath";
import { logLine, useLogFile } from "../core/logger";
import { verifiedState } from "../core/verifiedMemento";
import { SERVER_NAME } from "../mcp/version";
import { cancelItem } from "../views/dialogs";
import { notifyDone } from "../views/notify";

/**
 * AI用の指示書を作品フォルダーへ置く（設計書6.87.15 柱5）。
 *
 * **書き込みは拡張機能から**（設計書5.5.1 と同じ。作者の操作を起点にする）。
 * 外部AIに自分で置かせると、何が置かれたのかを作者が見ないまま決まる。
 *
 * **相手は複数選べる。** 同じ作品を Claude Code でも Gemini CLI でも
 * 開くことがあり、どちらか一方しか置けない理由が無い。
 *
 * **使い方も選べる**（設計書6.87.14 の末尾、作者の指示 2026-09-18）。
 * 作品フォルダーを開いて使うか、開かずに使うか——置き先と、指示書の頭の
 * 数行が変わる。**本文は1つのまま。**
 */

/** 束（MCPサーバー）の場所を覚えておく鍵（`globalState`。作品をまたいで共通） */
const KEY_BUNDLE_PATH = "novelai.mcpBundlePath";

/**
 * 版に依らない置き場へ写した束の名前と、写した中身の印。
 *
 * **拡張機能のフォルダー名には版が入る**
 * （`…\extensions\nonahisa.novel-ai-assistant-0.70.11\dist\mcp-server.mjs`）。
 * その道をそのまま `.mcp.json` へ書くと、**VS Code が拡張機能を更新した
 * 瞬間に、存在しない場所を指す**——作者には「先週は動いていたのに、
 * Claude Code が道具を見つけられなくなった」としか見えない。
 * だから `globalStorageUri` の下（版が変わっても動かない場所）へ写してから
 * 登録する。
 */
const STABLE_BUNDLE_NAME = "mcp-server.mjs";
const STABLE_BUNDLE_STAMP = "mcp-server.stamp";

/** 指示書を置いたときの結果（報告のために集める） */
interface WriteOutcome {
  readonly target: AiInstructionTarget;
  readonly instruction: string;
  /** 何をしたか（「置きました」「同じ内容だったので触っていません」など） */
  readonly instructionNote: string;
  readonly registration?: string;
  readonly registrationNote?: string;
  /**
   * 登録ファイルが**この機械に置かれた**か（書いた・既に同じものがあった、
   * のどちらも真）。**「この登録は同期されない」と断るのは、実際に
   * 登録がある回だけ**にするために持つ——置き先が「ローカルLLM・そのほか」
   * だけの回に言っても、作者には何のことか分からない。
   */
  readonly registrationPresent?: boolean;
}

export async function writeAiInstructions(
  context: vscode.ExtensionContext,
  work: WorkEntry
): Promise<void> {
  // **記録は作品のログファイルへ**。束を写せなかったときの理由は、
  // 出力チャンネルだけに出しても VS Code を閉じた時点で消える
  useLogFile(work.folderPath);

  const template = await readTemplate(context);
  if (template === undefined) return;

  const targets = await pickTargets();
  if (!targets) return;

  const usage = await pickUsage();
  if (!usage) return;

  // **置き先は使い方で変わる。** 開かずに使うなら、作品とは別の
  // フォルダー（AIに開かせる場所）へ置く
  const root =
    usage === "open-work" ? work.folderPath : await pickDetachedRoot(work);
  if (!root) return;

  // 開かずに使うときだけ、頭に「作品はここにある」の数行を足す
  const body = applyUsageToInstructionBody(template, usage, work.folderPath);

  const registration = await resolveRegistration(context, targets);
  // 束が見つからなかったときも指示書は置く（登録は作者が後から足せる）。
  // ここで全部やめると、**指示書という文章そのものは置けるのに**
  // 「MCPが無いから何もできない」と読める行き止まりになる

  const existing = await findExistingInstructions(root, targets);
  const keepBackup = await askAboutExisting(existing);
  if (keepBackup === undefined) return;

  const outcomes: WriteOutcome[] = [];
  const failures: string[] = [];

  for (const target of targets) {
    const instructionPath = path.join(root, target.instructionPath);
    // 登録ファイルを書けない置き先には、束の場所を指示書の頭へ書き添える
    const document = buildAiInstructionDocument(target, body, registration);
    try {
      const note = await placeDocument(instructionPath, document, keepBackup);
      const outcome: WriteOutcome = {
        target,
        instruction: target.instructionPath,
        instructionNote: note,
        ...(await placeRegistration(root, target, registration)),
      };
      outcomes.push(outcome);
    } catch (error) {
      // **1つの相手で止まっても、ほかの相手は最後まで置く**
      // （チャンク単位の失敗と同じ作法）。指示書だけ置けていることも
      // あるので、どこで止まったかが分かる文をそのまま出す
      failures.push(`${target.label}：${errorText(error)}`);
    }
  }

  /*
    **選んだことを覚える。** 編集履歴の画面（設計書6.87.9）で
    「直接読んだぶんは記録に残らない」と断るために要る——覚えないと、
    記録が実態より少なく見えることを作者に伝えられない。

    置けたものが1つも無ければ覚えない（何も起きていないため）。
  */
  if (outcomes.length > 0) {
    try {
      await new AiInstructionUsageStore(work).save(usage);
    } catch {
      // 控えが書けなくても、指示書は置けている。**報告を止めない**
    }
  }

  report(work, root, usage, outcomes, failures, registration);
}

/**
 * 雛形を読む。**同梱してあるものを読む**（`docs/skills/novel-assist.md`）。
 *
 * 写しをソースへ持たず、配布物に本物を入れてある（`.vscodeignore` で
 * この1ファイルだけ除外から外してある）。読めないときは**作り直さずに断る**
 * ——ここで組み立て始めると、雛形と中身が別物になる。
 */
async function readTemplate(
  context: vscode.ExtensionContext
): Promise<string | undefined> {
  const file = path.toUri(
    path.join(fromUri(context.extensionUri), AI_INSTRUCTION_TEMPLATE_PATH)
  );
  try {
    const bytes = await vscode.workspace.fs.readFile(file);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    await vscode.window.showWarningMessage(
      "AI用の指示書のもとになるファイルが見つかりませんでした。",
      {
        modal: true,
        detail:
          `拡張機能の中の「${AI_INSTRUCTION_TEMPLATE_PATH}」を読もうとしましたが、開けませんでした。\n\n` +
          "拡張機能を入れ直すか、リポジトリから直接お使いください。",
      }
    );
    return undefined;
  }
}

/** どの相手へ置くかを選ぶ（複数可） */
async function pickTargets(): Promise<AiInstructionTarget[] | undefined> {
  const picked = await showQuickPickKeepingFocus(
    AI_INSTRUCTION_TARGETS.map((target) => ({
      label: target.label,
      description: target.instructionPath,
      detail: target.detail,
      target,
    })),
    {
      canPickMany: true,
      title: "AI用の指示書を、どの相手向けに置きますか",
      placeHolder: "いくつでも選べます（中身は同じで、置き先と頭の数行だけが違います）",
      ignoreFocusOut: true,
    }
  );
  if (!picked || picked.length === 0) return undefined;
  return picked.map((item) => item.target);
}

/**
 * 使い方を選ぶ（設計書6.87.14 の末尾）。
 *
 * **選ばせる前に、違いをその場で見せる。** 「MCP を通すか通さないか」では
 * 作者に伝わらない——**原稿が黙って読まれるかどうか**の言葉で書く。
 */
async function pickUsage(): Promise<AiInstructionUsage | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      {
        label: "作品フォルダーを開いて使う",
        description: "いまのやり方。手軽",
        detail:
          "AIに作品フォルダーそのものを開かせます。手引きは自動で効きますが、" +
          "開いたAIは原稿を直接読み取れます——そのときは許可をお尋ねできず、編集履歴にも残りません。",
        usage: "open-work" as const,
      },
      {
        label: "作品を開かずに使う",
        description: "原稿を黙って読ませない",
        detail:
          "AIには別のフォルダーを開かせ、手引きに作品の場所を書きます。" +
          "原稿はこの拡張機能（MCP）を通してしか読み取れないため、読むたびに許可をお尋ねし、編集履歴に残ります。",
        usage: "keep-closed" as const,
      },
      // Escでも閉じられるが、それを知らない人には出口が無いように見える
      cancelItem(),
    ],
    {
      title: "AIに、この作品をどう使わせますか",
      placeHolder: "原稿が黙って読まれるかどうかが変わります",
      ignoreFocusOut: true,
    }
  );
  return picked && "usage" in picked ? picked.usage : undefined;
}

/**
 * 「作品を開かずに使う」ときの置き先を選んでもらう。
 *
 * **作品フォルダー（とその親）を選んだら、選び直してもらう。** そこへ置くと
 * AIは結局その作品を開くことになり、前者と同じになる——**選んだつもりの
 * 守りが無い状態**がいちばん悪い。
 */
async function pickDetachedRoot(work: WorkEntry): Promise<string | undefined> {
  for (;;) {
    const selected = await vscode.window.showOpenDialog({
      title: "AIに開かせるフォルダーを選んでください（作品フォルダー以外）",
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: "ここへ手引きを置く",
    });
    if (!selected || selected.length === 0) return undefined;

    const chosen = fromUri(selected[0]);
    if (!reachesWork(chosen, work.folderPath)) return chosen;

    const again = "選び直す";
    const answer = await vscode.window.showWarningMessage(
      "そのフォルダーからは、作品の原稿がそのまま見えます。",
      {
        modal: true,
        detail:
          `選ばれたのは「${chosen}」で、作品（${work.folderPath}）そのもの、` +
          "またはその作品を含む場所です。\n\n" +
          "ここへ置くと「作品フォルダーを開いて使う」と同じことになり、" +
          "AIは原稿を直接読み取れます（許可も記録もありません）。\n\n" +
          "作品の外に、AI用のフォルダーを選んでください。",
      },
      again
    );
    if (answer !== again) return undefined;
  }
}

/** 選んだフォルダーを開くと、作品の中まで見えるか */
function reachesWork(chosen: string, workFolder: string): boolean {
  const relative = path.relative(chosen, workFolder);
  // 空文字＝同じ場所。外を指していなければ、作品は選んだ場所の中にある
  return relative === "" || !path.goesOutside(chosen, relative);
}

/**
 * MCP の登録に書く中身を決める。
 *
 * **束（`dist/mcp-server.mjs`）は配布物に入っている**（設計書6.87.8。
 * 2026-09-18 に同梱へ方針を変えた）。だから①拡張機能の中にあれば使う——
 * 配布版でも開発ホストでも、ふつうはここで決まり、作者は何も訊かれない。
 * ②③は、束を消してしまった等でここに無かったときの逃げ道である
 * （②前に選んだ場所を覚えていれば使う ③作者に選んでもらう）。
 * **選ばなければ登録は書かない**（指示書だけ置く）。
 */
async function resolveRegistration(
  context: vscode.ExtensionContext,
  targets: readonly AiInstructionTarget[]
): Promise<McpRegistration | undefined> {
  /*
    **登録ファイルを書く置き先が1つも無くても、場所は突き止める**
    （0.70.2）。「ローカルLLM・そのほか」は登録ファイルを持たないが、
    **指示書の頭に束の場所を書き添える**ので値が要る
    （`buildToolLocationPreamble`）。

    ただし**そのために作者へ尋ねない。** 下の①②（同梱・前に選んだ場所）で
    静かに決まらなければ、書き添えずに済ませる——文章の1行のために
    ファイル選択の画面を出すのは、釣り合わない。
  */
  const needsFile = targets.some((target) => target.registrationPath);

  if (!canRunProcesses()) {
    // ブラウザ版では `node` を起こせない。**消さずに理由を出す**（設計書5.8.5）。
    // **断るのは、登録ファイルを書くつもりだったときだけ**——書く先が
    // 無い置き先で「登録は書けません」と言っても、作者には何のことか分からない
    if (!needsFile) return undefined;
    await vscode.window.showInformationMessage(
      "ブラウザ版では、MCPサーバーの登録は保存できません（外部プロセスを起動できないためです）。",
      { modal: true, detail: "指示書だけを置きます。登録は手元のVS Codeからどうぞ。" }
    );
    return undefined;
  }

  const bundled = path.join(
    fromUri(context.extensionUri),
    "dist",
    "mcp-server.mjs"
  );
  // **同梱の束は、そのままの道を登録しない**（版が入ったフォルダーの中なので、
  // 拡張機能を更新すると切れる）。版に依らない場所へ写してから登録する
  if (await exists(bundled)) {
    return registrationFor(await stableBundlePath(context, bundled));
  }

  const remembered = context.globalState.get<string>(KEY_BUNDLE_PATH);
  if (remembered && (await exists(remembered))) {
    return registrationFor(remembered);
  }

  // 登録ファイルを書かないなら、ここで静かに諦める（②の理由）
  if (!needsFile) return undefined;

  const choose = "ファイルの場所を選ぶ";
  const skip = "登録は書かずに、指示書だけ置く";
  const answer = await vscode.window.showInformationMessage(
    "MCPサーバーのファイル（dist/mcp-server.mjs）が見つかりませんでした。",
    {
      modal: true,
      detail:
        "ふだんは拡張機能に同梱されているものを使います。見つからないのは、" +
        "拡張機能の中の「dist/mcp-server.mjs」が失われているか、" +
        "リポジトリから直接動かしていて、このファイルをまだ作っていない場合です" +
        "（その場合は `npm run build` で作れます）。\n\n" +
        "場所を選ぶと、次からはそれを使います。",
    },
    choose,
    skip
  );
  if (answer !== choose) return undefined;

  const selected = await vscode.window.showOpenDialog({
    title: "MCPサーバーのファイル（mcp-server.mjs）を選んでください",
    canSelectMany: false,
    filters: { "MCPサーバーのファイル": ["mjs", "js"] },
  });
  if (!selected || selected.length === 0) return undefined;

  const chosen = fromUri(selected[0]);
  // **確かめて書く**（設計書5.7.8。消えると次も同じ場所を選ばされる）。
  // 選んだ束はこの回の登録に使えるので、覚えられなくても進める
  await verifiedState(context.globalState)
    .update(KEY_BUNDLE_PATH, chosen)
    .catch((error: unknown) =>
      logLine(
        "MCPサーバーの束の場所を覚えられませんでした：" +
          (error instanceof Error ? error.message : String(error))
      )
    );
  return registrationFor(chosen);
}

/**
 * 登録に使う束の場所を、**作者に尋ねずに**決める（「Claude Code とつなぐ」
 * 設計書6.87.18）。同梱の束があれば版に依らない場所へ写した道、無ければ
 * 前に選んだ場所。どちらも無ければ undefined（呼んだ側が断る）。
 *
 * 決め方は `resolveRegistration` の①②と同じ。**2か所で別々に決めない**
 * ——片方だけが古い場所を指すと、同じ機械に2つの束が走る。
 */
export async function resolveStableBundlePath(
  context: vscode.ExtensionContext
): Promise<string | undefined> {
  if (!canRunProcesses()) return undefined;
  const bundled = path.join(fromUri(context.extensionUri), "dist", "mcp-server.mjs");
  if (await exists(bundled)) return stableBundlePath(context, bundled);
  const remembered = context.globalState.get<string>(KEY_BUNDLE_PATH);
  if (remembered && (await exists(remembered))) return remembered;
  return undefined;
}

function registrationFor(bundlePath: string): McpRegistration {
  return { name: SERVER_NAME, command: "node", args: [bundlePath] };
}

/**
 * 同梱の束を、版に依らない場所（`globalStorageUri` の下）へ写す。
 *
 * **毎回は写さない。** 写し直すと束の更新時刻が変わり、走っている MCP
 * サーバーが「起動後に束が作り直された＝古い」と言い続ける
 * （`mcp/staleness.ts` の判定2）。中身の印（ハッシュ）を隣へ置いておき、
 * **同じ中身なら1バイトも触らない**。
 *
 * **写せなかったときは、これまでどおり拡張機能の中の道を返す**
 * （実装ルール5の「黙って失敗しない」）。版が変わると切れる道だが、
 * いま何も登録されないよりはよい。理由はログへ残す。
 *
 * ブラウザ版は `resolveRegistration` の手前で折り返しているので、ここへは
 * 来ない。それでも読み書きは `vscode.workspace.fs` だけで済ませてある
 * （実装ルール7。`node:fs` を持ち込まない）。
 */
/**
 * **同梱の束を、版に依らない場所へ写し直す**（0.71.0）。
 *
 * **起動のたびに呼ぶ。** 写さないと、拡張機能を更新したあと作者が
 * 「AI用の指示書を置く」を走らせるまで、**古い束が静かに走り続ける**——
 * しかも `mcp/staleness.ts` の版の突き合わせは、写し先に `package.json`
 * が無いので効かない。**起動時に写し直せば、束の更新時刻が変わるので
 * 判定2（起動後に束が作り直された）が拾う。**
 *
 * **静かに済ませる。** 作者に用のある話ではないので、画面には何も出さない
 * （失敗しても、次に指示書を置くときに写し直される）。
 */
export async function refreshStableBundle(
  context: vscode.ExtensionContext
): Promise<void> {
  if (!canRunProcesses()) return;
  const bundled = path.join(
    fromUri(context.extensionUri),
    "dist",
    "mcp-server.mjs"
  );
  if (!(await exists(bundled))) return;
  await stableBundlePath(context, bundled);
}

async function stableBundlePath(
  context: vscode.ExtensionContext,
  source: string
): Promise<string> {
  try {
    const root = globalStorageRoot(context);
    const copy = path.join(root, STABLE_BUNDLE_NAME);
    const stamp = path.join(root, STABLE_BUNDLE_STAMP);

    const bytes = await vscode.workspace.fs.readFile(path.toUri(source));
    const digest = hashBytes(bytes);
    // 出先のページ（原稿箱 6.115・原稿エディター 6.116）の雛形も束の隣へ写す（MCP の outbox.pack が道を返す）
    await copyPageTemplates(root, path.dirname(path.dirname(source)));
    if ((await readIfExists(stamp)) === digest && (await exists(copy))) {
      return copy;
    }

    await vscode.workspace.fs.createDirectory(path.toUri(root));
    /*
      **上書きの経路（指定なし）でよい。** ここは拡張機能の保管庫に置く
      写しであって、作者が書いたデータではない——退避して残す値打ちが無い
      （実装ルール2の「3経路」のうち①）。元は同梱物なので、いつでも作り直せる。
    */
    await atomicWriteFile(copy, bytes);
    await atomicWriteFile(stamp, new TextEncoder().encode(digest));
    return copy;
  } catch (error) {
    logLine(
      "MCPサーバーの束を拡張機能の保管庫へ写せませんでした。" +
        "拡張機能の中の場所を登録します（拡張機能を更新すると切れます）：" +
        errorText(error)
    );
    return source;
  }
}

/**
 * 出先のページの雛形（原稿箱 設計書6.115・原稿エディター 6.116）を、写した束の隣へ置く。
 *
 * **束と同じ扱い**：同じ中身なら1バイトも触らない。写せなくても束の写しは
 * 止めない（雛形が無ければ MCP は拡張機能の中を探す）。理由はログへ残す。
 */
async function copyPageTemplates(root: string, extensionRoot: string): Promise<void> {
  for (const template of PAGE_TEMPLATES) {
    try {
      const source = path.join(extensionRoot, ...template.relative);
      if (!(await exists(source))) continue;
      const bytes = await vscode.workspace.fs.readFile(path.toUri(source));
      const copy = path.join(root, template.copyName);
      if (await exists(copy)) {
        const current = await vscode.workspace.fs.readFile(path.toUri(copy));
        if (hashBytes(current) === hashBytes(bytes)) continue;
      }
      await vscode.workspace.fs.createDirectory(path.toUri(root));
      // 上書きの経路（指定なし）でよい。同梱物の写しで、いつでも作り直せる（束と同じ）
      await atomicWriteFile(copy, bytes);
    } catch (error) {
      logLine(`出先のページの雛形（${template.copyName}）を拡張機能の保管庫へ写せませんでした：` + errorText(error));
    }
  }
}

/** 既に指示書があるものを挙げる（同じ中身かどうかはここでは見ない） */
async function findExistingInstructions(
  root: string,
  targets: readonly AiInstructionTarget[]
): Promise<string[]> {
  const found: string[] = [];
  for (const target of targets) {
    if (await exists(path.join(root, target.instructionPath))) {
      found.push(target.instructionPath);
    }
  }
  return found;
}

/**
 * 既にあるファイルをどうするかを訊く。
 *
 * **黙って上書きしない。** `AGENTS.md`・`GEMINI.md` は、作者や別の道具が
 * 既に置いていることが多いファイルである（この作品のリポジトリにもある）。
 *
 * 返り値：`true`＝退避してから置く／`false`＝そのまま置き換える／
 * `undefined`＝やめる。**何も無ければ訊かない**（退避する対象が無いので `false`）。
 */
async function askAboutExisting(
  existing: readonly string[]
): Promise<boolean | undefined> {
  if (existing.length === 0) return false;

  const backup = "退避してから置く";
  const overwrite = "そのまま置き換える";
  const answer = await vscode.window.showWarningMessage(
    `次のファイルは、この作品にもうあります：${existing.join("、")}`,
    {
      modal: true,
      detail:
        "「退避してから置く」を選ぶと、いまの中身を .novelai-recovery フォルダーにコピーしてから置き換えます（5世代まで残ります）。\n\n" +
        "「そのまま置き換える」は、いまの中身が残りません。",
    },
    backup,
    overwrite
  );
  if (answer === backup) return true;
  if (answer === overwrite) return false;
  return undefined;
}

/**
 * 1つのファイルを置く。在れば `replaceFile` で置き換え、無ければ新しく作る（実装ルール2）。
 */
export async function placeDocument(
  target: string,
  body: string,
  keepBackup: boolean
): Promise<string> {
  const bytes = new TextEncoder().encode(body);
  const current = await readBytesIfExists(target);

  if (current !== undefined) {
    if (new TextDecoder("utf-8").decode(current) === body) return "同じ中身が置いてあったため、変更していません";
    await replaceFile(target, bytes, current, keepBackup);
    return keepBackup ? "退避してから置き換えました" : "置き換えました";
  }

  await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(target)));
  await atomicWriteFile(target, bytes, { mode: "create" });
  return "置きました";
}

/**
 * MCP の登録を書く。**丸ごと置き換えず、このサーバーの項目だけを足す／直す。**
 *
 * 既にあるファイルは**必ず退避してから**書き換える——他の道具の登録が
 * 入っていることがあり、こちらの読み違いで消えたときに戻せる道を残す。
 */
export async function placeRegistration(
  root: string,
  target: AiInstructionTarget,
  registration: McpRegistration | undefined
): Promise<{
  registration?: string;
  registrationNote?: string;
  registrationPresent?: boolean;
}> {
  if (!target.registrationPath || !target.registrationFormat) return {};
  if (!registration) {
    return {
      registration: target.registrationPath,
      registrationNote: "MCPサーバーのファイルの場所が決まらなかったため、登録していません",
      registrationPresent: false,
    };
  }

  const file = path.join(root, target.registrationPath);
  const existing = await readBytesIfExists(file);
  const current = existing && decodeRegistration(existing, target.registrationPath);
  const next =
    target.registrationFormat === "json"
      ? mergeMcpServersJson(current, registration, target.registrationPath)
      : mergeCodexToml(current, registration);

  if (current === next) {
    return {
      registration: target.registrationPath,
      registrationNote: "同じ登録が入っていたため、変更していません",
      registrationPresent: true,
    };
  }

  const bytes = new TextEncoder().encode(next);
  if (existing !== undefined) {
    await replaceFile(file, bytes, existing, true);
    return {
      registration: target.registrationPath,
      registrationNote: "退避してから、この登録だけを足しました（他の登録はそのままです）",
      registrationPresent: true,
    };
  }

  await vscode.workspace.fs.createDirectory(path.toUri(path.dirname(file)));
  await atomicWriteFile(file, bytes, { mode: "create" });
  return {
    registration: target.registrationPath,
    registrationNote: "登録を書きました",
    registrationPresent: true,
  };
}

/**
 * 登録のファイルを文字にする。**UTF-8 で読めなければ止める**——読めない字を「�」にしたまま書き戻すと、
 * ほかの道具の設定が化ける
 */
function decodeRegistration(bytes: Uint8Array, label: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new AiInstructionFormatError(
      `「${label}」の文字コードが UTF-8 ではないため、変更せずに中止しました。` +
        "ファイルを開いて UTF-8 で保存し直してから、もう一度お試しください。"
    );
  }
}

/**
 * 既存ファイルの置き換え。**消してから作らない**（2026-12-26。設計書5.4.1）——作るほうが失敗すると、作者や
 * ほかの道具が書いたファイルが、その場所から無くなった。
 *
 * 退避する（`keepBackup`）なら置き場に共通の口。しないなら、作者が「いまの中身は残らない」と選んだので控えは
 * 作らず、変わっていないことだけ照らして上書きで入れ替える
 */
async function replaceFile(
  target: string,
  bytes: Uint8Array,
  current: Uint8Array,
  keepBackup: boolean
): Promise<void> {
  const changed = (): Error =>
    new Error("読んでいる間に、ほかのアプリが書き換えたため、置いていません。もう一度お試しください。");
  if (!keepBackup) {
    const latest = await readBytesIfExists(target);
    if (!latest || hashBytes(latest) !== hashBytes(current)) throw changed();
    await atomicWriteFile(target, bytes);
    return;
  }
  try {
    const written = await replaceKeepingRecovery(target, bytes, hashBytes(current));
    if (written.kind === "changed") throw changed();
  } catch (error) {
    if (error instanceof KeepingReplaceError) throw new Error(error.messageFor(path.basename(target)));
    throw error;
  }
  // 確かめの窓で「5世代まで残ります」と約束している
  await pruneManagedRecoveries(target);
}

/**
 * 登録ファイルを置いた回にだけ出す断り（設計書5.5.7・6.87.15）。
 *
 * **登録には束への絶対パスが入るので、機械をまたげない。** 同期から
 * 外してあるが、外してあること自体を言わないと、作者は「デスクトップで
 * 置いたからノートPCでも使えるはず」と読む（2026-09-20 に実際そうなった）。
 * **指示書のほうは同期される**ので、そこも同じ息で言う——でないと
 * 「全部やり直し」と読まれる。
 */
export const REGISTRATION_IS_LOCAL_NOTE =
  "登録（.mcp.json など）は、このパソコンだけのものです。" +
  "別のパソコンでは、そのパソコンで一度この操作をしてください（指示書のほうは同期されます）。";

/**
 * 何を置いたかを報告する。
 *
 * **許可が相手ごとに分かれることを、ここで言う**（設計書6.87.14）。
 * 指示書を置いただけでは1文字も読めない——それを知らないと、作者は
 * 「置いたのに動かない」と読む。
 */
function report(
  work: WorkEntry,
  root: string,
  usage: AiInstructionUsage,
  outcomes: readonly WriteOutcome[],
  failures: readonly string[],
  registration: McpRegistration | undefined
): void {
  const lines = outcomes.map((outcome) => {
    const rows = [`■ ${outcome.target.label}`];
    rows.push(`　・${outcome.instruction}：${outcome.instructionNote}`);
    if (outcome.registration) {
      rows.push(`　・${outcome.registration}：${outcome.registrationNote}`);
    }
    return rows.join("\n");
  });

  const clients = outcomes
    .map((outcome) => outcome.target.clientName)
    .filter((name): name is string => Boolean(name));

  const notes = [
    // **使い方の結果を、置いた直後に言う**（設計書6.87.14 の末尾）。
    // 開いて使う作品では、記録が実態より少なく見える
    usage === "open-work"
      ? "この作品は「作品フォルダーを開いて使う」設定にしました。開いたAIは原稿を直接読み取れます——" +
        "その分は許可をお尋ねできず、編集履歴にも残りません（編集履歴の画面にも同じ断りが出ます）。"
      : `この作品は「作品を開かずに使う」設定にしました。手引きは「${root}」へ置き、` +
        "作品の場所を書き添えてあります。原稿はこの拡張機能を通してだけ読まれ、すべて編集履歴に残ります。",
    "許可は、外部AIが実際に使おうとしたときに画面でお尋ねします（既定は拒否です）。",
    clients.length > 1
      ? `許可は接続元ごとに分かれます（${clients.join("・")}）。` +
        "同じ作品でも、Claude Code に許した機能は Gemini CLI には効きません（そういう作りです）。"
      : "許可は接続元ごとに分かれます。別のAIから繋ぐと、あらためてお尋ねします。",
  ];
  // 登録ファイルが実際にあるときだけ。無い回に言っても通じない
  if (outcomes.some((outcome) => outcome.registrationPresent)) {
    notes.push(REGISTRATION_IS_LOCAL_NOTE);
  }
  if (!registration) {
    notes.push(
      "MCPサーバーの登録はしていません。指示書だけでは機能を呼び出せないため、登録は後から追加してください。"
    );
  }
  if (failures.length > 0) {
    notes.push(`置けなかったもの：\n${failures.join("\n")}`);
  }

  void vscode.window.showInformationMessage(
    usage === "open-work"
      ? `「${work.title}」にAI用の指示書を置きました。`
      : `「${work.title}」のためのAI用の指示書を、作品の外へ置きました。`,
    { modal: true, detail: [...lines, "", ...notes].join("\n") }
  );
  // 済んだ記録も、この作品のログへ（直前に触った作品へ流さない。0.81.4）
  useLogFile(work.folderPath);
  notifyDone(`AI用の指示書を置きました（${outcomes.length}件）`);
}

async function readIfExists(target: string): Promise<string | undefined> {
  try {
    const bytes = await vscode.workspace.fs.readFile(path.toUri(target));
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return undefined;
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(path.toUri(target));
    return true;
  } catch {
    return false;
  }
}

function errorText(error: unknown): string {
  if (error instanceof AiInstructionFormatError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
