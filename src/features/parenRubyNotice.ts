import { logFailure, useLogFile } from "../core/logger";
import { unescapedKeptNotice } from "../core/narouRuby";
import { undecidedParenRubies } from "../core/parenRuby";
import { ParenRubyKeptStore } from "../core/parenRubyKeptStore";
import { postingSiteInfo, type PostingSiteId } from "../models/posting";
import type { ParenRubyKept } from "../models/parenRubyKept";
import type { WorkEntry } from "../models/types";

/** なろう宛てのコピーで縦線を置く「そのまま」。ほかのサイトでは使わない。読めなければ、縦線を足さずにコピーする */
export async function keptParensFor(work: WorkEntry | undefined, site: PostingSiteId | undefined): Promise<ParenRubyKept[]> {
  return work && site === "narou" ? loadKept(work) : [];
}

async function loadKept(work: WorkEntry): Promise<ParenRubyKept[]> {
  try {
    return (await new ParenRubyKeptStore(work).load()).kept;
  } catch (error) {
    // 読めないときは多めに知らせる。コピーは止めない
    useLogFile(work.folderPath);
    logFailure("丸括弧ルビの「そのまま」を読めなかった", { work: work.title, error });
    return [];
  }
}

/**
 * 投稿用にコピーした話に、まだ決めていない丸括弧があるときの一言（設計書6.12.9）。無ければ undefined。
 * **ルビだとは言い切らない。** ふつうの補足かもしれず、決めるのは作者
 */
export async function parenRubyCopyNotice(work: WorkEntry | undefined, source: string, site: PostingSiteId | undefined): Promise<string | undefined> {
  if (!work || site === undefined || undecidedParenRubies(source, site, []) === 0) return undefined;
  const kept = await loadKept(work);
  const count = undecidedParenRubies(source, site, kept);
  const leftNote = site === "narou" ? unescapedKeptNotice(source, kept) : "";
  return count === 0 ? leftNote || undefined : `漢字のあとの丸括弧が${count}か所あり、${postingSiteInfo(site).label}ではルビに${site === "narou" ? "なります" : "なりません"}。${leftNote}`;
}
