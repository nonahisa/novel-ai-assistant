/**
 * ネオページの作品の登録画面へ渡す封筒 `novelai-work`（設計書6.79.11。作者の決定 D0195
 * 「作品の登録も貼り込みしたいです」）。受けるのは投稿ヘルパーで、登録のボタンは作者が押す。
 *
 * ジャンルは載せない（画面の部品が選択を自分で持ち、字を入れても選んだことにならない）。
 * VS Code API には依存しない。
 */
const MARKER = "novelai-work";
export const NEW_WORK_ENVELOPE_VERSION = 1;

/** 作品の登録画面。連載と短編で同じ */
export const NEOPAGE_NEW_WORK_URL = "https://www.neopage.com/author/author-new-book";

/** ネオページの上限（字はコードポイント）。1つでも超えると、ヘルパーは何も入れずに止まる */
export const NEW_WORK_LIMITS = { title: 60, synopsis: 1000, tags: 8 } as const;

const lengthOf = (text: string): number => Array.from(text).length;

/** タグに使える字か。「、」「,」と改行は、サイトがタグの区切りに使う */
export function isNewWorkTag(tag: string): boolean {
  return tag.trim() !== "" && !/[、,\r\n]/.test(tag) && lengthOf(tag) <= 100;
}

export type NewWorkEnvelope =
  /** `omitted` は載せなかった物の説明。無ければ空 */
  | { readonly ok: true; readonly text: string; readonly omitted: string }
  | { readonly ok: false; readonly message: string };

export function buildNewWorkEnvelope(input: { title: string; synopsis: string; tags: readonly string[] }): NewWorkEnvelope {
  const title = input.title.trim();
  if (title === "" || /[\r\n]/.test(title)) return { ok: false, message: "作品名を読み込めないため、コピーしていません。" };
  if (lengthOf(title) > NEW_WORK_LIMITS.title) {
    return { ok: false, message: `作品名が${lengthOf(title)}字あり、ネオページの上限（${NEW_WORK_LIMITS.title}字）を超えています。コピーしていません。` };
  }
  const tags = [...new Set(input.tags.map((tag) => tag.trim()))].filter(isNewWorkTag);
  if (tags.length > NEW_WORK_LIMITS.tags) {
    return { ok: false, message: `タグが${tags.length}個あります。ネオページは${NEW_WORK_LIMITS.tags}個までです。コピーしていません。` };
  }
  const synopsis = input.synopsis.replace(/\r\n?/g, "\n").trim();
  // 切って渡すと、途中で終わるあらすじに気づけない。載せずに言う
  const tooLong = lengthOf(synopsis) > NEW_WORK_LIMITS.synopsis;
  return {
    ok: true,
    text: JSON.stringify({
      [MARKER]: NEW_WORK_ENVELOPE_VERSION,
      site: "neopage",
      title,
      ...(synopsis && !tooLong ? { synopsis } : {}),
      ...(tags.length > 0 ? { tags } : {}),
    }),
    omitted: tooLong
      ? `あらすじは含めていません（${lengthOf(synopsis)}字。ネオページの上限は${NEW_WORK_LIMITS.synopsis.toLocaleString("en-US")}字）。`
      : synopsis === ""
        ? "あらすじは空のため含めていません。"
        : "",
  };
}
