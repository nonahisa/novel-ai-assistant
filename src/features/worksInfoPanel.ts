import * as vscode from "vscode";
import * as path from "../core/paths";
import { isFileNotFound } from "../core/fsErrors";
import { logFailure, useLogFile } from "../core/logger";
import { checkWorkPageUrl, workIdFromAnyPage } from "../core/postingSiteUrls";
import { PostingStore } from "../core/postingStore";
import { createNonce } from "../core/webviewNonce";
import type { WorkRegistry } from "../core/workRegistry";
import {
  applyCompletion,
  applySitePatch,
  buildWorkInfo,
  type WorkInfoApplied,
  type WorkInfoRow,
} from "../core/worksInfo";
import { parseWorksInfoMessage, type WorksInfoMessage } from "../core/worksInfoMessages";
import type { PostingLedger, PostingSiteId } from "../models/posting";
import type { WorkEntry } from "../models/types";
import { confirmRun } from "../views/notify";
import { listenForFocusWithoutPointer } from "../views/pickerFocus";
import { buildWorksInfoPanelHtml } from "../views/worksInfoPanelHtml";
import { NAROU_API_ATTRIBUTION } from "../core/narouApi";
import { NAROU_API_CONSENT_KEY, readNarouApiConsent } from "../core/narouApiGate";
import { fetchNarouApi, openNarouGuideline, setNarouApiAgreement, type NarouApiMemento, type NarouApiOutcome } from "./narouApiFetch";
import { wideViewColumn } from "./editorColumn";
import { readSynopsisDoc } from "./generateBlurb";
import { followPostingPage } from "./postingUrlFollow";

/**
 * 作品情報一覧（設計書6.68.10。作者の決定 D0215・D0217・D0220「この形で作る」）。
 *
 * 全作品を1行ずつ並べ、押すとその作品の投稿先を直せる。**git もネットも使わない**
 * （外のブラウザで開くのは、作者が押したときだけ）。
 */

let panel: vscode.WebviewPanel | undefined;

export interface WorksInfoPanelDeps {
  readonly registry: WorkRegistry;
  /** なろうAPIの同意と、取りにいった時刻の控え（`verifiedState(globalState)`） */
  readonly memento: NarouApiMemento;
  readonly isWeb: boolean;
  /** 左の作品一覧に出ている順の作品の id。まだ並んでいなければ空 */
  readonly shownOrder: () => readonly string[];
  /** 台帳を書き換えたあと（作品一覧の印・執筆統計を作り直す） */
  readonly onChanged: (work: WorkEntry) => Promise<void>;
}

export async function openWorksInfoPanel(
  context: vscode.ExtensionContext,
  deps: WorksInfoPanelDeps
): Promise<void> {
  if (deps.registry.list().length === 0) {
    void vscode.window.showInformationMessage("作品が登録されていません。");
    return;
  }
  if (panel) {
    panel.reveal();
    await postRows(panel, deps);
    return;
  }
  const created = vscode.window.createWebviewPanel("novelai.worksInfo", "作品情報一覧", wideViewColumn(), {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  panel = created;
  context.subscriptions.push(created);
  created.onDidDispose(() => {
    if (panel === created) panel = undefined;
  });
  created.webview.html = buildWorksInfoPanelHtml(createNonce(), created.webview.cspSource);
  // 窓が出ている間に押さずに焦点を受けたら、窓へ戻す（views/pickerFocus.ts）
  listenForFocusWithoutPointer(created.webview, "作品情報一覧");
  // 隠れている間に、投稿サイト設定や同期で変わっていることがある
  let shown = created.visible;
  created.onDidChangeViewState(() => {
    const came = created.visible && !shown;
    shown = created.visible;
    if (came) void postRows(created, deps).catch(reportError);
  });
  created.webview.onDidReceiveMessage(async (raw: unknown) => {
    const message = parseWorksInfoMessage(raw);
    if (!message) return;
    try {
      await handleMessage(created, message, deps);
    } catch (error) {
      reportError(error);
    }
  });
}

/** 行を先に出し、中身は読めた順に埋める */
async function postRows(target: vscode.WebviewPanel, deps: WorksInfoPanelDeps): Promise<void> {
  const works = inShownOrder(deps.registry.list(), deps.shownOrder());
  void target.webview.postMessage({
    type: "works",
    works: works.map((work) => ({ workId: work.id, title: work.title })),
  });
  postNarou(target, deps);
  await Promise.all(works.map((work) => postRow(target, work)));
}

/** なろうAPIの同意の様子。`agreed` は、覚え終えた直後に確かめ済みの答えを渡すとき */
function postNarou(target: vscode.WebviewPanel, deps: WorksInfoPanelDeps, agreed?: boolean): void {
  const consent = readNarouApiConsent(deps.memento.get<unknown>(NAROU_API_CONSENT_KEY, undefined));
  void target.webview.postMessage({
    type: "narou",
    state: { web: deps.isWeb, opened: consent.opened, agreed: agreed ?? consent.agreed, attribution: NAROU_API_ATTRIBUTION },
  });
}

function inShownOrder(works: readonly WorkEntry[], order: readonly string[]): WorkEntry[] {
  const place = new Map(order.map((id, index) => [id, index]));
  const at = (work: WorkEntry): number => place.get(work.id) ?? order.length;
  return [...works].sort((left, right) => at(left) - at(right));
}

/** 作品ごとの読み直しの番号。**遅れて届いた古い読みで、新しい行を上書きしない** */
const readings = new Map<string, number>();

async function postRow(target: vscode.WebviewPanel, work: WorkEntry): Promise<void> {
  const turn = (readings.get(work.id) ?? 0) + 1;
  readings.set(work.id, turn);
  const row = await readRow(work);
  if (readings.get(work.id) === turn) void target.webview.postMessage({ type: "row", row });
}

async function readRow(work: WorkEntry): Promise<WorkInfoRow> {
  const unread = (message: string): WorkInfoRow => ({ state: "error", workId: work.id, title: work.title, message });
  try {
    await assertFolder(work);
  } catch (error) {
    return unread(error instanceof Error ? error.message : String(error));
  }
  try {
    const [ledger, synopsis] = await Promise.all([new PostingStore(work).load(), readSynopsisDoc(work)]);
    return buildWorkInfo({ workId: work.id, title: work.title, ledger, blurb: synopsis.blurb });
  } catch (error) {
    logRead(work, error);
    return unread(error instanceof Error ? error.message : String(error));
  }
}

/**
 * 台帳は「無ければ空」と読む。フォルダーごと無い作品を空と読むと、無い所に台帳を作るので、
 * 読む前にも書く前にも確かめる
 */
async function assertFolder(work: WorkEntry): Promise<void> {
  try {
    await vscode.workspace.fs.stat(path.toUri(work.folderPath));
  } catch (error) {
    if (isFileNotFound(error)) throw new Error("作品のフォルダーが見つかりません。");
    logRead(work, error);
    throw new Error("作品のフォルダーを読めませんでした。");
  }
}

function logRead(work: WorkEntry, error: unknown): void {
  useLogFile(work.folderPath);
  logFailure("作品情報一覧：投稿の記録を読み書きできなかった", {
    作品: work.title,
    error: error instanceof Error ? error.message : String(error),
  });
}

async function handleMessage(
  target: vscode.WebviewPanel,
  message: WorksInfoMessage,
  deps: WorksInfoPanelDeps
): Promise<void> {
  switch (message.type) {
    case "ready":
      await postRows(target, deps);
      return;
    case "confirmLeave": {
      const leave = await confirmRun("保存していない変更があります。消して移りますか？", "消して移る", { kind: "warning" });
      if (leave) void target.webview.postMessage({ type: "leave", to: message.to });
      return;
    }
    case "checkUrl": {
      const read = workIdFromAnyPage(message.site, message.url);
      void target.webview.postMessage({
        type: "urlChecked",
        workId: message.workId,
        site: message.site,
        seq: message.seq,
        check: checkWorkPageUrl(message.site, message.url, message.siteWorkId) ?? null,
        siteWorkId: read ?? null,
      });
      return;
    }
    case "openPage": {
      const row = await readRow(workOf(deps, message.workId));
      // 開くのは台帳から引いたURLだけ（画面から届いた字は開かない）
      const url = row.state === "ready" ? row.sites.find((one) => one.site === message.site)?.openUrl : null;
      if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
      return;
    }
    case "saveSite":
      await save(target, deps, workOf(deps, message.workId), message.site, async (before) => {
        const applied = applySitePatch(before, message.site, message.patch);
        return applied.ok ? { ok: true, ledger: await followPostingPage(before, applied.ledger, message.site) } : applied;
      });
      return;
    case "saveCompletion":
      await save(target, deps, workOf(deps, message.workId), "completion", async (before) =>
        applyCompletion(before, message.from, message.to, new Date().toISOString())
      );
      return;
    case "narouGuideline": {
      const opened = await openNarouGuideline(deps.memento, (url) => vscode.env.openExternal(vscode.Uri.parse(url)));
      if (!opened) void vscode.window.showWarningMessage("ガイドラインを開けませんでした。もう一度押してください。");
      postNarou(target, deps);
      return;
    }
    case "narouAgree":
      try {
        postNarou(target, deps, await setNarouApiAgreement(deps.memento, message.checked));
      } catch (error) {
        postNarou(target, deps);
        throw error;
      }
      return;
    case "narouFetch": {
      const work = workOf(deps, message.workId);
      await inTurn(work.id, async () => {
        let outcome: NarouApiOutcome;
        try {
          await assertFolder(work);
          outcome = await fetchNarouApi(work, {
            memento: deps.memento,
            store: new PostingStore(work),
            fetch: (url) => fetch(url),
            isWeb: deps.isWeb,
          });
        } catch (error) {
          // 画面のボタンが「取得しています…」のまま戻らなくならないよう、必ず返事をする
          logRead(work, error);
          outcome = { kind: "failed", message: error instanceof Error ? error.message : String(error) };
        }
        void target.webview.postMessage({ type: "narouDone", workId: work.id, ok: outcome.kind === "done", message: outcome.message });
        await postRow(target, work);
        // 順位だけ取れなかった回も、作品の数は書いている
        if (outcome.kind !== "refused") await deps.onChanged(work);
      });
      return;
    }
    case "openBlurb": {
      const work = workOf(deps, message.workId);
      const has = (await readSynopsisDoc(work)).blurb.trim() !== "";
      await vscode.commands.executeCommand(has ? "novelai.openSynopsisDocs" : "novelai.generateWorkBlurb", { type: "work", work });
      await postRow(target, work);
      return;
    }
    case "configureSites": {
      const work = workOf(deps, message.workId);
      // 投稿ページのURLと「どの話まで投稿済みか」を訊く道を通す。飛ばして登録すると、全部の話が未投稿に見える
      await vscode.commands.executeCommand("novelai.configurePostingSites", { type: "work", work });
      await postRow(target, work);
      return;
    }
  }
}

/**
 * 台帳を読み直し、直しを当てて書く。**結果は必ず画面へ返す**——画面は答えが来るまで［保存］を押せなくしている
 */
async function save(
  target: vscode.WebviewPanel,
  deps: WorksInfoPanelDeps,
  work: WorkEntry,
  part: PostingSiteId | "completion",
  change: (before: PostingLedger) => Promise<WorkInfoApplied>
): Promise<void> {
  await inTurn(work.id, async () => {
    let applied: WorkInfoApplied;
    try {
      await assertFolder(work);
      const store = new PostingStore(work);
      const before = await store.load();
      applied = await change(before);
      if (applied.ok && applied.ledger !== before) await store.save(applied.ledger);
    } catch (error) {
      logRead(work, error);
      applied = { ok: false, message: `保存していません。${error instanceof Error ? error.message : String(error)}` };
    }
    // 結果を先に送る。画面は、書けた欄の打ちかけだけを片づけてから新しい行を受ける
    void target.webview.postMessage({
      type: "saved",
      workId: work.id,
      part,
      ok: applied.ok,
      message: applied.ok ? "" : applied.message,
      moved: !applied.ok && applied.moved === true,
    });
    await postRow(target, work);
    if (applied.ok) await deps.onChanged(work);
  });
}

/** 同じ作品の保存を1つずつ流す（続けて押したとき、2つ目が「外で変わった」で止まらないように） */
const turns = new Map<string, Promise<void>>();
function inTurn(workId: string, run: () => Promise<void>): Promise<void> {
  const next = (turns.get(workId) ?? Promise.resolve()).catch(() => undefined).then(run);
  turns.set(workId, next);
  return next;
}

function workOf(deps: WorksInfoPanelDeps, workId: string): WorkEntry {
  const work = deps.registry.get(workId);
  if (!work) throw new Error("その作品が見つかりません。画面を開き直してください。");
  return work;
}

function reportError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  logFailure("作品情報一覧：画面の操作に失敗した", { error: message });
  void vscode.window.showErrorMessage(message);
}
