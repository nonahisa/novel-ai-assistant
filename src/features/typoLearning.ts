import * as vscode from "vscode";
import { isEditorMode } from "../core/actorContext";
import { applyFindingToText, type FindingReplacement } from "../core/findingApply";
import { messageOf } from "../core/errorMessage";
import { workLog } from "../core/logger";
import * as path from "../core/paths";
import { readTextFile } from "../core/textFile";
import {
  describeTypoLearning,
  parseTypoLearning,
  standingPairs,
  typoContext,
  type TypoLearningPair,
  type TypoLearningRow,
} from "../core/typoLearning";
import type { FindingProducer } from "../models/finding";
import type { WorkEntry } from "../models/types";
import { revealFolder } from "../views/openDocument";
import { confirmRun, notifyDone } from "../views/notify";
import { cancelItem } from "../views/dialogs";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { canRunProcesses } from "../core/runtime";

/**
 * 誤字脱字の指摘を適用・無視したときに、直す前後の字と前後の文を貯める（設計書6.8.22）。
 *
 * - **置き場は拡張機能の保管庫で、作品フォルダーの外。** GitHub・Google ドライブ・編集部へ送る物は
 *   作品フォルダーの中から選ばれるので、ここには届かない
 * - 設定がオンで、確認の窓で［貯める］を押してあるときだけ残す。押した印は保管庫のファイルに置く
 *   （`globalState` は、開いているほかの窓へすぐには伝わらない）
 * - **残せなくても、適用・無視は止めない。** ログにも原稿の字は書かない
 */

const SETTING = "typoLearning.collect";
export const TYPO_LEARNING_SETTING = `novelai.${SETTING}`;
const LABEL = "誤字脱字の学習用データ";

let folder: string | undefined;
/** 書き込みを1列に並べる（適用と元に戻すを続けて押しても、順が入れ替わらないように） */
let writing: Promise<unknown> = Promise.resolve();

/** 保管庫の場所を渡す。拡張機能の起動のときに1度呼ぶ */
export function configureTypoLearning(storageRoot: string): void {
  folder = path.join(storageRoot, "typo-learning");
}

const pairsFile = (root: string) => path.join(root, "pairs.jsonl");
const consentFile = (root: string) => path.join(root, "consent.json");

export interface TypoDecisionInput {
  work: WorkEntry;
  /** 指摘の番号。無ければ、元に戻したときに打ち消せないので残さない */
  id: string | undefined;
  decision: TypoLearningPair["decision"];
  producer: FindingProducer | undefined;
  finding: FindingReplacement;
  /** 直す前の本文と、行の中で直す字が始まる所。無視のときは渡さず、ファイルから探す */
  source: { text: string; at: number } | { filePath: string };
}

/** 適用・無視した1件を残す。**投げない** */
export async function noteTypoDecision(input: TypoDecisionInput): Promise<void> {
  const { id, producer, finding } = input;
  // ほかの人の原稿は残さない。どのAIが出したか分からない指摘も残さない
  if (!folder || !id || !producer || isEditorMode() || !isOn()) return;
  const root = folder;
  await inLine(input.work, async () => {
    if (!(await hasConsent(root))) return;
    let text: string;
    let at: number;
    if ("text" in input.source) {
      ({ text, at } = input.source);
    } else {
      text = (await readTextFile(input.source.filePath)).text;
      const found = applyFindingToText(text, finding);
      if (found.kind !== "applied") return;
      at = found.at;
    }
    await append(root, {
      v: 1,
      kind: "pair",
      id,
      workId: input.work.id,
      time: new Date().toISOString(),
      origin: "ai",
      decision: input.decision,
      providerId: producer.providerId,
      model: producer.model,
      target: finding.target,
      suggestion: finding.suggestion,
      ...typoContext(text, finding.line, at, finding.target.length),
    });
  });
}

/** 元に戻した1件を打ち消す。貯めるのを止めたあとでも、貯めてある分は打ち消す。**投げない** */
export async function noteTypoUndone(work: WorkEntry, id: string | undefined): Promise<void> {
  if (!folder || !id || !canRunProcesses()) return;
  const root = folder;
  await inLine(work, async () => {
    const { rows } = await load(root);
    if (!standingPairs(rows).some((pair) => pair.id === id && pair.workId === work.id)) return;
    await append(root, { v: 1, kind: "undo", id, workId: work.id, time: new Date().toISOString() });
  });
}

async function inLine(work: WorkEntry, run: () => Promise<void>): Promise<void> {
  const next = writing.then(run).catch((error: unknown) => {
    workLog(work.folderPath).failure(`${LABEL}を残せませんでした`, { 詳細: messageOf(error) });
  });
  writing = next;
  await next;
}

function isOn(): boolean {
  return canRunProcesses() && vscode.workspace.getConfiguration("novelai").get<boolean>(SETTING) === true;
}

const nodeFs = () => import("node:fs/promises");

async function append(root: string, row: TypoLearningRow): Promise<void> {
  const fs = await nodeFs();
  await fs.mkdir(root, { recursive: true });
  // 前の行が途中で切れていても、この行まで読めなくならないように、頭にも改行を置く
  await fs.appendFile(pairsFile(root), `\n${JSON.stringify(row)}\n`, "utf8");
}

async function load(root: string): Promise<{ rows: TypoLearningRow[]; bytes: number }> {
  const fs = await nodeFs();
  try {
    const body = await fs.readFile(pairsFile(root), "utf8");
    return { rows: parseTypoLearning(body), bytes: Buffer.byteLength(body) };
  } catch (error) {
    if (isMissing(error)) return { rows: [], bytes: 0 };
    throw error;
  }
}

async function hasConsent(root: string): Promise<boolean> {
  const fs = await nodeFs();
  return fs.access(consentFile(root)).then(
    () => true,
    () => false
  );
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "ENOENT";
}

async function setCollecting(on: boolean): Promise<void> {
  await vscode.workspace.getConfiguration("novelai").update(SETTING, on, vscode.ConfigurationTarget.Global);
}

/** 確認の窓。［貯める］を押したら、押した印を置いて true */
async function askConsent(root: string): Promise<boolean> {
  const agreed = await confirmRun(
    "原稿の文の一部を、このパソコンに貯めます。\n" +
      "誤字脱字の指摘を適用・無視するたびに、直す前後の字と、その段落と前後1段落を残します。\n" +
      "置き場は作品フォルダーの外です。GitHub・Google ドライブ・編集部には送りません。\n" +
      "作品を削除しても、記録を停止しても、貯めた分は残ります。消すときは、メニュー「環境設定」→「AI」→" +
      `「${LABEL}」→「すべて削除」を選びます。`,
    "貯める",
    { kind: "warning" }
  );
  if (!agreed) return false;
  const fs = await nodeFs();
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(consentFile(root), `${JSON.stringify({ time: new Date().toISOString() })}\n`, "utf8");
  return true;
}

/**
 * 設定の画面や設定ファイルから直に変えたとき。オンなら同じ確認の窓を出し、［貯める］を押すまで残さない。
 * オフにしたら押した印を消し、次にオンにしたときにまた訊く
 */
export async function reconcileTypoLearningConsent(): Promise<void> {
  if (!folder || !canRunProcesses()) return;
  const root = folder;
  if (!isOn()) {
    const fs = await nodeFs();
    await fs.rm(consentFile(root), { force: true });
    return;
  }
  // 開いている窓の数だけ訊かない
  if ((await hasConsent(root)) || !vscode.window.state.focused) return;
  if (!(await askConsent(root)) && isOn()) await setCollecting(false);
}

/** メニュー「環境設定」→「AI」→「誤字脱字の学習用データ」 */
export async function manageTypoLearning(): Promise<void> {
  if (!folder) return;
  const root = folder;
  await writing;
  const { rows, bytes } = await load(root);
  const collecting = isOn() && (await hasConsent(root));
  type Choice = vscode.QuickPickItem & { act?: "start" | "stop" | "open" | "delete" };
  const items: Choice[] = [
    collecting ? { label: "$(debug-stop) 記録の停止", act: "stop" } : { label: "$(record) 記録の開始", act: "start" },
    ...(bytes > 0
      ? [
          { label: "$(folder-opened) 置き場を開く", act: "open" } as Choice,
          { label: "$(trash) すべて削除", act: "delete" } as Choice,
        ]
      : []),
  ];
  const picked = await showQuickPickKeepingFocus([...items, cancelItem() as Choice], {
    title: `${LABEL}（${collecting ? "記録中" : "停止中"}）`,
    placeHolder: `貯まった件数：${describeTypoLearning(rows, bytes)}`,
  });
  if (picked?.act === "start") {
    if (!(await askConsent(root))) return;
    await setCollecting(true);
    notifyDone("誤字脱字の指摘を適用・無視した分を、貯めはじめます。");
  } else if (picked?.act === "stop") {
    await setCollecting(false);
    await reconcileTypoLearningConsent();
    notifyDone("記録を停止しました。貯めた分は残っています。");
  } else if (picked?.act === "open") {
    await revealFolder(root);
  } else if (picked?.act === "delete") {
    await deleteAll(root, standingPairs(rows).length);
  }
}

async function deleteAll(root: string, count: number): Promise<void> {
  const agreed = await confirmRun(
    `貯めた ${count}件をすべて削除します。元に戻せません。\n` +
      "元に戻した指摘の字も消えます。原稿と、指摘を適用・無視した結果は変わりません。",
    "すべて削除",
    { kind: "warning" }
  );
  if (!agreed) return;
  const fs = await nodeFs();
  await writing;
  await fs.rm(pairsFile(root), { force: true });
  notifyDone("貯めた学習用データを、すべて削除しました。");
}
