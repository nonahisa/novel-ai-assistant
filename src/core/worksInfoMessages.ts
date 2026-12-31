import type { PostingSiteId, WorkCompletion } from "../models/posting";
import {
  isShortText,
  readCompletionOrNull,
  readPostingSiteId,
  readWorkInfoSitePatch,
  type WorkInfoSitePatch,
} from "../models/postingInfoPatch";

/**
 * 作品情報一覧の画面（WebView）から届く知らせの形（設計書6.68.10）。
 * **画面から来た値は信用しない。** 形の合わないものは null にして捨てる。
 */
export type WorksInfoMessage =
  | { type: "ready" }
  | { type: "openPage"; workId: string; site: PostingSiteId }
  | { type: "checkUrl"; workId: string; site: PostingSiteId; seq: number; url: string; siteWorkId: string }
  | { type: "saveSite"; workId: string; site: PostingSiteId; patch: WorkInfoSitePatch }
  | { type: "saveCompletion"; workId: string; from: WorkCompletion | null; to: WorkCompletion | null }
  | { type: "openBlurb"; workId: string }
  | { type: "configureSites"; workId: string }
  /** ネオページの作品の登録に使う情報を、ヘルパーへ渡す形でコピーする */
  | { type: "copyNewWork"; workId: string }
  /** なろうAPI（押した作品の1つだけ）。使い方の取り決めの確かめは `features/narouApiFetch.ts` */
  | { type: "narouGuideline" }
  | { type: "narouAgree"; checked: boolean }
  | { type: "narouFetch"; workId: string }
  /** ヘルパーの一覧。クリップボードを読む・選んだとおりに登録する（`to` は作品の id か枠の札） */
  | { type: "importRead" }
  | { type: "importApply"; choices: { key: string; to: string }[] }
  /** 保存していない字があるまま移ろうとした。`to` は画面が戻しに使うだけの札 */
  | { type: "confirmLeave"; to: string };

export function parseWorksInfoMessage(raw: unknown): WorksInfoMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (value.type === "ready" || value.type === "narouGuideline" || value.type === "importRead") return { type: value.type };
  if (value.type === "importApply") {
    if (!Array.isArray(value.choices)) return null;
    const choices: { key: string; to: string }[] = [];
    for (const one of value.choices as unknown[]) {
      const { key, to } = (one ?? {}) as Record<string, unknown>;
      if (!isShortText(key) || !isShortText(to) || to === "") return null;
      choices.push({ key, to });
    }
    return { type: "importApply", choices };
  }
  if (value.type === "narouAgree") {
    return typeof value.checked === "boolean" ? { type: "narouAgree", checked: value.checked } : null;
  }
  if (value.type === "confirmLeave") {
    return isShortText(value.to) ? { type: "confirmLeave", to: value.to } : null;
  }
  const { workId } = value;
  if (!isShortText(workId) || workId === "") return null;
  switch (value.type) {
    case "openBlurb":
    case "configureSites":
    case "copyNewWork":
    case "narouFetch":
      return { type: value.type, workId };
    case "saveCompletion": {
      const [from, to] = [readCompletionOrNull(value.from), readCompletionOrNull(value.to)];
      return from === undefined || to === undefined ? null : { type: "saveCompletion", workId, from, to };
    }
  }
  const site = readPostingSiteId(value.site);
  if (!site) return null;
  switch (value.type) {
    case "openPage":
      return { type: "openPage", workId, site };
    case "checkUrl":
      return typeof value.seq === "number" && isShortText(value.url) && isShortText(value.siteWorkId)
        ? { type: "checkUrl", workId, site, seq: value.seq, url: value.url, siteWorkId: value.siteWorkId }
        : null;
    case "saveSite": {
      const patch = readWorkInfoSitePatch(value.patch);
      return patch ? { type: "saveSite", workId, site, patch } : null;
    }
  }
  return null;
}
