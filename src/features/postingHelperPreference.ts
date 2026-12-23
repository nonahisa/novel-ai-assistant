// ログの書き先：呼ぶ側が向ける（投稿キットが作品のログへ向けてから呼ぶ）
import { logFailure } from "../core/logger";
import { supportsPasteHelper } from "../core/postingEnvelope";
import { POSTING_SITES, type PostingSiteId } from "../models/posting";

/**
 * 「ヘルパーへ渡す形でコピー」を選んだサイトの覚え（設計書6.68.3。作者が選んだ「操作手順を減らす案」）。
 *
 * **覚えるのはサイトごと。** ヘルパー（ブラウザ拡張）が受けるサイトは限られ、同じ作者でも
 * 「カクヨムはヘルパーで、note は手で貼る」がありうるので、作品ごとではなくサイトで持つ。
 * ヘルパーは機械ごとに入れる拡張なので、置き場は保管庫（`globalState`）にし、作品の台帳
 * （Git で別の機械へ渡る）には入れない。
 *
 * **選んだことの無い人は何も変わらない。** 覚えが無ければ、投稿キットは今までどおり
 * 本文だけをコピーする。覚えは「本文だけコピー」を選ぶと消える。
 */
export const HELPER_SITES_KEY = "novelai.postingHelperSites.v1";

/** 保管庫のうち使う分（`vscode.Memento` と同じ形） */
export interface HelperMemory {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void>;
}

/** 保管庫が渡されていないとき（単体テストなど）の置き場。閉じれば消える */
function memoryOnly(): HelperMemory {
  const values = new Map<string, unknown>();
  return {
    get<T>(key: string, defaultValue: T): T {
      return values.has(key) ? (values.get(key) as T) : defaultValue;
    },
    update(key: string, value: unknown): Thenable<void> {
      values.set(key, value);
      return Promise.resolve();
    },
  };
}

let memory: HelperMemory = memoryOnly();

/** 保管庫を渡す（`extension.ts` の起動時に1回）。引数なしは覚えを空に戻す（試験用） */
export function usePostingHelperMemory(next: HelperMemory = memoryOnly()): void {
  memory = next;
}

/** 覚えているサイト。形の崩れた値・ヘルパーへ渡せないサイトは読まない */
function readSites(): PostingSiteId[] {
  const raw = memory.get<unknown>(HELPER_SITES_KEY, []);
  if (!Array.isArray(raw)) return [];
  return POSTING_SITES.map((info) => info.id).filter(
    (id) => raw.includes(id) && supportsPasteHelper(id)
  );
}

/** このサイトでは、はじめからヘルパー用にコピーするか */
export function prefersPasteHelper(site: PostingSiteId): boolean {
  return readSites().includes(site);
}

/**
 * 覚える／忘れる。変わらないときは書かない（選んだことの無い人の保管庫に何も足さない）。
 * 書けなくても投稿の流れは止めない（覚えは手数を減らすだけのもの）
 */
export async function setPasteHelperPreference(site: PostingSiteId, prefers: boolean): Promise<void> {
  const current = readSites();
  if (current.includes(site) === prefers) return;
  const next = prefers ? [...current, site] : current.filter((id) => id !== site);
  try {
    await memory.update(HELPER_SITES_KEY, next);
  } catch (error) {
    logFailure("ヘルパーへ渡すサイトの覚え", {
      サイト: site,
      内容: error instanceof Error ? error.message : String(error),
    });
  }
}
