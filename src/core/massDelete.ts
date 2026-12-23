import { parseEpisodeFileName } from "./episodeParser";
import { AIWRITER_DIR, DEFAULT_SETTINGS_DIR } from "../models/types";

/**
 * **消えた物が多すぎるか**の見分け（設計書5.5.22、共通設計書2.8。2026-12-24）。
 *
 * 記録（コミット）と送信の前に使う。フォルダーが読めない・一覧が空で返った・本当に無い、のどれでも、
 * 「まとめて消えた形」はここで見つかる。作者が消したのかは機械には分からないので、呼び手が作者に訊く。
 *
 * **モバイル版の `platform/massDelete.ts` と同じ数え方**（作者の決定で2つの製品をそろえる）。境目を変えるときは両方を直す。
 * 突き合わせられるように、ここは vscode にも git にもファイルにも触らない（`massDelete.test.ts` が見張る）。
 *
 * 数えるのは**フォルダーごと**：書庫の1作品・1つの章だけが読めなかったとき、全体の中では少しに見えて素通りするため。
 * - 話：そのフォルダーの話の半分以上（1話だけのフォルダーなら、その1話）
 * - 話のほか（設定資料・台帳など）：2つ以上で、半分以上。`設定/人物/` のように細かく分かれているので、設定・台帳の
 *   フォルダーの下をまとめた数でも見る（1つずつ別のフォルダーにある物が全部消えたときに、素通りしないように）
 */
export interface MassDeletion {
  /** 消えた話（リポジトリの根からの道） */
  stories: string[];
  /** 話のほかの消えた物 */
  others: string[];
}

/**
 * 製品が片づけて空にする置き場（作品の `.aiwriter/` の下の名前）。**数に入れない。**
 *
 * 承認待ちは、作者がまとめて反映・破棄すると全部消えるのがふつう。数えると、承認のたびに確かめの窓が出て、
 * 本当に消えたときの窓まで読まずに押されるようになる。
 */
const SELF_CLEARING_FOLDERS: readonly string[] = [
  "pending-characters",
  "pending-settings",
  "pending-moves",
  "pending-ledger",
];

const partsOf = (path: string): string[] => path.split("/").slice(0, -1);
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const isSettingsPart = (part: string): boolean => part === DEFAULT_SETTINGS_DIR || part.startsWith(".");

/**
 * 話か。**作品の設定（置き場の名前）は読まずに決める**——設定ファイルごと読めない場面で働かなければならないため。
 * 設定フォルダーの名前を変えた作品では、その中の `.md` も話に数える（多めに訊く側へ外れる）
 */
export function isStoryPath(path: string): boolean {
  return /\.(txt|md)$/i.test(path) && !partsOf(path).some(isSettingsPart);
}

/** 設定・台帳のフォルダーまでの道（`作品/設定/`・`.aiwriter/`）。どちらでもなければ、その物のフォルダー */
function settingsRootOf(path: string): string {
  const parts = partsOf(path);
  const at = parts.findIndex(isSettingsPart);
  return at < 0 ? folderOf(path) : `${parts.slice(0, at + 1).join("/")}/`;
}

function isSelfCleared(path: string): boolean {
  const parts = partsOf(path);
  const at = parts.lastIndexOf(AIWRITER_DIR);
  return at >= 0 && SELF_CLEARING_FOLDERS.includes(parts[at + 1] ?? "");
}

/**
 * `before` は前の記録にあった道の全部、`deleted` は消したことになる道（**名前を替えただけの物は、呼ぶ側で除く**）。
 * 多すぎなければ undefined。多すぎるときは、多すぎるフォルダーの分だけでなく、消える物を全部返す（作者が全部見て決める）
 */
export function massDeletion(before: readonly string[], deleted: readonly string[]): MassDeletion | undefined {
  const count = (paths: readonly string[]): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const path of paths) {
      if (isSelfCleared(path)) continue;
      const keys = isStoryPath(path)
        ? [`話:${folderOf(path)}`]
        : new Set([`他:${folderOf(path)}`, `他:${settingsRootOf(path)}`]);
      for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  };
  const had = count(before);
  const tooMany = [...count(deleted)].some(
    ([key, gone]) => gone * 2 >= (had.get(key) ?? gone) && (key.startsWith("話") || gone >= 2)
  );
  if (!tooMany) return undefined;
  const gone = deleted.filter((path) => !isSelfCleared(path));
  return { stories: gone.filter(isStoryPath), others: gone.filter((path) => !isStoryPath(path)) };
}

/** 消える物の全部の道（作者に見せた組。答えのあとで増えていないかを照らす） */
export function massDeletionPaths(found: MassDeletion): string[] {
  return [...found.stories, ...found.others];
}

/** 見せた組に無い物が消えているか（窓を出している間に、別の話が消えた） */
export function hasUnseenDeletion(found: MassDeletion, seen: readonly string[]): boolean {
  const known = new Set(seen);
  return massDeletionPaths(found).some((path) => !known.has(path));
}

/**
 * 同じフォルダーに同じ話数の話が増えていれば、消えたのではなく**名前を替えて書き直した**とみなして除く。
 *
 * git は中身の似かたで改名を見分けるので、書き出しだけの第1話に題を付けて書き進めると「消えて、増えた」に見える。
 * 読めなかったときには話が増えることは無いので、ここで見落とすことは無い
 */
export function withoutRewritten(deleted: readonly string[], added: readonly string[]): string[] {
  const keyOf = (path: string): string | undefined => {
    if (!isStoryPath(path)) return undefined;
    const { chapterStart, chapterEnd } = parseEpisodeFileName(nameOf(path));
    return chapterStart === null ? undefined : JSON.stringify([folderOf(path), chapterStart, chapterEnd]);
  };
  const rewritten = new Set(added.map(keyOf).filter((key) => key !== undefined));
  return deleted.filter((path) => {
    const key = keyOf(path);
    return key === undefined || !rewritten.has(key);
  });
}
