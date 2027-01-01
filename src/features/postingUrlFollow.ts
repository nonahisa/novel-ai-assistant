import * as vscode from "vscode";
import { followNewEpisodeUrl, NEW_EPISODE_URL_FOLLOW_QUESTION, planNewEpisodeUrlOnWorkIdChange } from "../core/postingSiteUrls";
import { siteProfile, withSites, type PostingLedger, type PostingSiteId } from "../models/posting";

/**
 * 作品の番号を替えたら、投稿ページのURLを合わせるかを訊く（投稿サイト設定と同じ問い）。
 * 黙って残すと、新話投稿が前の番号の作品の投稿欄を開く
 */
export async function followPostingPage(before: PostingLedger, next: PostingLedger, site: PostingSiteId): Promise<PostingLedger> {
  const url = next.sites.find((entry) => entry.site === site)?.newEpisodeUrl;
  const plan = planNewEpisodeUrlOnWorkIdChange(site, url, siteProfile(before, site)?.workId, siteProfile(next, site)?.workId);
  if (plan.kind !== "ask") return next;
  const answer = await vscode.window.showInformationMessage(
    NEW_EPISODE_URL_FOLLOW_QUESTION,
    { modal: true, detail: `今の URL：${url ?? ""}\n合わせると：${plan.rebuilt}\n\n合わせなければ、今の URL のままにします。` },
    "合わせる"
  );
  return withSites(next, followNewEpisodeUrl(next.sites, site, plan.rebuilt, answer === "合わせる"));
}
