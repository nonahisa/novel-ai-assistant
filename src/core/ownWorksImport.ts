import {
  siteProfile,
  withSiteFacts,
  withSiteProfile,
  withSites,
  withSiteWorkNumber,
  type PostingLedger,
  type PostingSiteId,
} from "../models/posting";
import { normalizeWorkTitle } from "./backupMatch";
import { ownWorkItemKey, type OwnWorkItem } from "./ownWorksEnvelope";
import { workPageUrlFromWorkId } from "./postingSiteRecords";
import { workIdFromAnyPage } from "./postingSiteUrls";
import { planReaderStatsPostingSite, suggestWorksByTitle } from "./readerStatsHelperLink";
import { comparableLedgerWorkId, ownWorkKey } from "./unregisteredOwnWorks";
import { workInfoSiteLabel } from "./worksInfo";

/**
 * ヘルパーから届いた作品の一覧を、登録済みの作品へ当てる（設計書6.68.10。作者の決定 D0215）。
 *
 * - **自動で決めるのは、番号が同じときだけ。** 題が近いものは「おすすめ」に出し、作者が1行ずつ選ぶ
 * - 別の番号が入っている作品には書かない。替えるのは、作品の画面で作者がする
 * - タグと連載の状態は「サイトから届いた値」（`siteFacts`）へ。作者が打つ欄と作者が決めた状態には触らない
 *
 * `vscode` に触らない。
 */

/** 枠（作品一覧の「未登録の自分の作品」）へ並べる、の選び。作品の id と重ならない字 */
export const OWN_WORK_TO_FRAME = "#frame";

export interface OwnWorksTarget {
  readonly workId: string;
  readonly title: string;
  /** null は読めなかった台帳 */
  readonly ledger: PostingLedger | null;
}

export interface OwnWorkRow {
  readonly key: string;
  readonly siteLabel: string;
  readonly title: string;
  readonly number: string;
  /** registered＝番号が同じ作品がある・choose＝作者が選ぶ・held＝決められない（理由は message） */
  readonly state: "registered" | "choose" | "held";
  readonly message: string;
  /** registered の相手。変わることが無ければ changes は空 */
  readonly workId: string;
  readonly workTitle: string;
  readonly changes: readonly string[];
  readonly suggested: readonly string[];
  /** 選べない作品（別の番号が入っている） */
  readonly taken: readonly string[];
  readonly canFrame: boolean;
  /** はじめに選んでおくもの。空は「登録しない」 */
  readonly initial: string;
}

/** その作品の、そのサイトの番号。欄が空でも、作品ページのURLに番号があれば読む */
function numberOf(ledger: PostingLedger, site: PostingSiteId): string | undefined {
  const profile = siteProfile(ledger, site);
  const id = profile?.workId?.trim() || workIdFromAnyPage(site, profile?.workUrl ?? "");
  return id ? comparableLedgerWorkId(site, id) : undefined;
}

export function buildOwnWorkRows(items: readonly OwnWorkItem[], targets: readonly OwnWorksTarget[]): OwnWorkRow[] {
  const unreadable = targets.filter((target) => target.ledger === null);
  return items.map((item) => {
    const key = ownWorkItemKey(item);
    const matched: OwnWorksTarget[] = [];
    const taken: string[] = [];
    for (const target of targets) {
      const number = target.ledger ? numberOf(target.ledger, item.site) : undefined;
      if (!number) continue;
      if (ownWorkKey(item.site, number) === key) matched.push(target);
      else taken.push(target.workId);
    }
    const base = {
      key,
      siteLabel: workInfoSiteLabel(item.site),
      title: item.title,
      number: item.workId,
      message: "",
      workId: "",
      workTitle: "",
      changes: [],
      suggested: [],
      taken,
      canFrame: false,
      initial: "",
    };
    if (matched.length > 1) {
      const names = matched.map((target) => `「${target.title}」`).join("・");
      return { ...base, state: "held", message: `同じ番号が${names}に登録されています。` };
    }
    if (matched.length === 1) {
      const applied = applyOwnWork(matched[0].ledger as PostingLedger, item);
      return { ...base, state: "registered", workId: matched[0].workId, workTitle: matched[0].title, changes: applied.ok ? applied.changes : [] };
    }
    // 読めない作品のものかもしれない。別の作品や枠へ入れると、同じ作品が2つになる
    if (unreadable.length > 0) {
      const names = unreadable.map((target) => `「${target.title}」`).join("・");
      return { ...base, state: "held", message: `投稿の記録を読み込めない作品（${names}）があるため、登録できません。` };
    }
    const suggested = suggestWorksByTitle(
      targets.filter((target) => !taken.includes(target.workId)).map((target) => ({ id: target.workId, title: target.title })),
      item.title
    );
    // 題が同じ登録済みの作品があると、枠は出ない（`isRegisteredOwnWork`）
    const sameTitle = targets.some((target) => normalizeWorkTitle(target.title) === normalizeWorkTitle(item.title));
    const canFrame = item.fromOwnList && !sameTitle;
    return { ...base, state: "choose", suggested, canFrame, initial: canFrame && suggested.length === 0 ? OWN_WORK_TO_FRAME : "" };
  });
}

export type OwnWorkApplied =
  | { readonly ok: true; readonly ledger: PostingLedger; readonly changes: readonly string[] }
  | { readonly ok: false; readonly message: string };

/** 1作品ぶんを台帳へ当てる。**空いている欄だけを埋める。** 変わらなければ `changes` は空で、保存しなくてよい */
export function applyOwnWork(ledger: PostingLedger, item: OwnWorkItem): OwnWorkApplied {
  const { site } = item;
  const known = numberOf(ledger, site);
  if (known && ownWorkKey(site, known) !== ownWorkItemKey(item)) {
    return { ok: false, message: `${workInfoSiteLabel(site)}に別の番号（${known}）が登録されています。` };
  }
  const changes: string[] = [];
  const profile = siteProfile(ledger, site) ?? {};
  let next = ledger;
  const addNumber = !profile.workId?.trim();
  // 番号からページを組めるサイトは、URL の欄を埋めなくても開ける
  const addPage = !profile.workUrl?.trim() && item.pageUrl !== undefined && !workPageUrlFromWorkId(site, item.workId);
  if (addNumber || addPage) {
    next = withSiteProfile(next, site, {
      ...profile,
      ...(addNumber ? { workId: item.workId } : {}),
      ...(addPage ? { workUrl: item.pageUrl } : {}),
    });
    if (addNumber) changes.push("番号");
    if (addPage) changes.push("作品ページ");
  }
  if (!known) {
    // 投稿先にも足す（作者の依頼 2026-10-12）。前から番号の分かる作品では、外した投稿先を戻さない
    const plan = planReaderStatsPostingSite(ledger, site, item.workId, { kind: "add" });
    if (plan.kind === "add") {
      next = withSites(next, [...next.sites, plan.entry]);
      changes.push("投稿先");
    }
  }
  const before = next;
  const facts = withSiteFacts(next, {
    site,
    readAt: item.readAt,
    ...(item.tags ? { tags: item.tags } : {}),
    ...(item.completion ? { completion: item.completion } : {}),
  });
  if (facts.changed) {
    next = facts.ledger;
    const [was, now] = [before, next].map((one) => one.siteFacts?.find((entry) => entry.site === site));
    if (was?.tags?.join("\n") !== now?.tags?.join("\n")) changes.push("サイトのタグ");
    if (was?.completion !== now?.completion) changes.push("サイトの状態");
  }
  if (item.siteWorkNumber) {
    const numbered = withSiteWorkNumber(next, site, item.siteWorkNumber, item.readAt);
    if (numbered && numbered !== next) {
      next = numbered;
      changes.push("小説番号");
    }
  }
  return { ok: true, ledger: changes.length > 0 ? next : ledger, changes };
}
