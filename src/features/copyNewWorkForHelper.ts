import * as vscode from "vscode";
import { buildNewWorkEnvelope, isNewWorkTag, NEOPAGE_NEW_WORK_URL, NEW_WORK_LIMITS } from "../core/newWorkEnvelope";
import { PostingStore } from "../core/postingStore";
import { POSTING_SITES, siteFactsFor, siteProfile, type PostingLedger } from "../models/posting";
import type { WorkEntry } from "../models/types";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { readSynopsisDoc } from "./generateBlurb";
import { openSiteLink } from "./openSiteLink";

/** ほかのサイトのタグを集める。作者が打った値を先に、無いサイトは届いた値を使う */
export function tagsForNewWork(ledger: PostingLedger): string[] {
  const tags = POSTING_SITES.flatMap(({ id }) => {
    const own = siteProfile(ledger, id)?.tags;
    return own?.length ? own : siteFactsFor(ledger, id)?.tags ?? [];
  });
  return [...new Set(tags.map((tag) => tag.trim()))].filter(isNewWorkTag);
}

/**
 * ネオページの作品の登録に使う作品名・あらすじ・タグを、ヘルパーへ渡す形でコピーし、登録画面を開く
 * （設計書6.79.11）。台帳は書き換えない。登録したあとの番号は、作者が投稿先に追加して入れる。
 */
export async function copyNewWorkForHelper(work: WorkEntry): Promise<void> {
  const [ledger, synopsis] = await Promise.all([new PostingStore(work).load(), readSynopsisDoc(work)]);
  let tags = tagsForNewWork(ledger);
  if (tags.length > NEW_WORK_LIMITS.tags) {
    // どれを落とすかは作者が決める
    const picked = await showQuickPickKeepingFocus(
      tags.map((tag, index) => ({ label: tag, picked: index < NEW_WORK_LIMITS.tags })),
      { canPickMany: true, title: `ネオページに付けるタグ（${NEW_WORK_LIMITS.tags}個まで）`, placeHolder: "付けるタグを選んで、OKを押してください" }
    );
    if (!picked) return;
    tags = picked.map((item) => item.label);
  }
  const envelope = buildNewWorkEnvelope({ title: work.title, synopsis: synopsis.blurb, tags });
  if (!envelope.ok) {
    void vscode.window.showWarningMessage(envelope.message);
    return;
  }
  await vscode.env.clipboard.writeText(envelope.text);
  const how =
    "作品の登録用にコピーしました。開いたネオページの登録画面で、統合小説執筆環境ヘルパーのボタンを押すと入ります。" +
    "ジャンルと登録のボタンは、ご自身で押してください。";
  if (envelope.omitted) void vscode.window.showWarningMessage(envelope.omitted + how);
  else void vscode.window.showInformationMessage(how);
  await openSiteLink(NEOPAGE_NEW_WORK_URL);
}
