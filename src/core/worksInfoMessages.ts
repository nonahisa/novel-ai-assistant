import { POSTING_SITES, WORK_COMPLETIONS, type PostingSiteId, type WorkCompletion } from "../models/posting";
import { WORK_INFO_FIELDS, type WorkInfoSitePatch } from "./worksInfo";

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
  /** 保存していない字があるまま移ろうとした。`to` は画面が戻しに使うだけの札 */
  | { type: "confirmLeave"; to: string };

const MAX_TEXT = 4000;

export function parseWorksInfoMessage(raw: unknown): WorksInfoMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (value.type === "ready") return { type: "ready" };
  if (value.type === "confirmLeave") {
    return isText(value.to) ? { type: "confirmLeave", to: value.to } : null;
  }
  const { workId } = value;
  if (!isText(workId) || workId === "") return null;
  switch (value.type) {
    case "openBlurb":
    case "configureSites":
      return { type: value.type, workId };
    case "saveCompletion": {
      const [from, to] = [completionOf(value.from), completionOf(value.to)];
      return from === undefined || to === undefined ? null : { type: "saveCompletion", workId, from, to };
    }
  }
  const site = POSTING_SITES.find((info) => info.id === value.site)?.id;
  if (!site) return null;
  switch (value.type) {
    case "openPage":
      return { type: "openPage", workId, site };
    case "checkUrl":
      return typeof value.seq === "number" && isText(value.url) && isText(value.siteWorkId)
        ? { type: "checkUrl", workId, site, seq: value.seq, url: value.url, siteWorkId: value.siteWorkId }
        : null;
    case "saveSite": {
      const patch = patchOf(value.patch);
      return patch ? { type: "saveSite", workId, site, patch } : null;
    }
  }
  return null;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_TEXT;
}

/** undefined は「形が違う」。null は「決めない」 */
function completionOf(value: unknown): WorkCompletion | null | undefined {
  if (value === null) return null;
  return WORK_COMPLETIONS.find((one) => one === value);
}

function patchOf(raw: unknown): WorkInfoSitePatch | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const patch: WorkInfoSitePatch = {};
  for (const field of WORK_INFO_FIELDS) {
    const change = value[field];
    if (change === undefined) continue;
    if (typeof change !== "object" || change === null) return null;
    const { from, to } = change as Record<string, unknown>;
    if (!isText(from) || !isText(to)) return null;
    patch[field] = { from, to };
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
