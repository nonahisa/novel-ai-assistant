import type { GitCommandRunner } from "./git";
import { isSameFile, nameOnDisk } from "./ignoredCollisions";

/**
 * 大文字と小文字（Mac では濁点の書き方も）だけが違う名前が2つとも記録に入っている話（`番外A.txt` と `番外a.txt`）の、片方が消えて届く形（受付 T0113）。
 *
 * Windows・Mac では2つの名前が同じ1つのファイルを指す。git は消えたほうの名前でファイルを消し、残るほうは
 * 「変わっていない」と見て置き直さない。手元から話が消え、次の同期が「消した」と記録して GitHub からも消す。
 *
 * **起きてから置き直すのではなく、先に消えるほうの名前を索引から外す。** 索引に無い名前のファイルを、git は消さない
 */

/** 取り込み方。`forward`＝早送り／`merge`＝合流（分かれた所から先だけを見る）／`replace`＝`reset --hard` */
export type TwinMode = "forward" | "merge" | "replace";

const TIMEOUT_MS = 10_000;
const NUL = String.fromCharCode(0);
const fieldsOf = (stdout: string): string[] => stdout.split(NUL).filter((one) => one !== "");
const keyOf = (name: string): string => name.normalize("NFC").toLowerCase();

export const TWINS_NOT_SETTLED =
  "大文字と小文字だけが違う名前の話があり、このパソコンの文が消えないことを確認できなかったため、取り込みを中止しました。" +
  "少し待ってから、もう一度お試しください";

/**
 * 消えて届く名前のうち、**残るほうの名前と同じ1つのファイルを指す**もの（置き場の根からの道）。
 * 調べられなければ undefined（取り込まないこと）
 */
export async function readVanishingTwins(
  root: string,
  target: string,
  mode: TwinMode,
  run: GitCommandRunner
): Promise<string[] | undefined> {
  let from = "HEAD";
  if (mode === "merge") {
    const base = await run(["merge-base", "HEAD", target], root, TIMEOUT_MS);
    // 始まりが別々の置き場には「消えた」が無い（合流そのものは、呼び手の側で断る）
    if (base.code === 1) return [];
    if (base.code !== 0) return undefined;
    from = base.stdout.trim();
  }
  const diff = (to: string, filter: string) =>
    run(["diff-tree", "-r", "-z", "--name-only", "--no-renames", ...(filter ? [filter] : []), from, to], root, TIMEOUT_MS);
  const removed = await diff(target, "--diff-filter=D");
  if (removed.code !== 0) return undefined;
  let gone = fieldsOf(removed.stdout);
  if (gone.length === 0) return [];

  const names = async (ref: string): Promise<string[] | undefined> => {
    const listed = await run(["ls-tree", "-r", "-z", "--name-only", "--full-tree", ref], root, TIMEOUT_MS);
    return listed.code === 0 ? fieldsOf(listed.stdout) : undefined;
  };
  const [here, there] = [await names("HEAD"), await names(target)];
  if (!here || !there) return undefined;
  const mine = new Set(here);
  // 手元にも前からある名前だけ。届いて初めて増える名前（大小だけの改名）は、git が自分で合わせる
  const stays = new Map(there.filter((name) => mine.has(name)).map((name) => [keyOf(name), name]));
  gone = gone.filter((name) => mine.has(name) && stays.has(keyOf(name)));
  if (gone.length > 0 && mode === "merge") {
    // こちらで直した話を、もう1台が消した形。作者に訊くので、外さない
    const changed = await diff("HEAD", "");
    if (changed.code !== 0) return undefined;
    const edited = new Set(fieldsOf(changed.stdout));
    gone = gone.filter((name) => !edited.has(name));
  }
  const same: string[] = [];
  for (const name of gone) {
    if (await isSameFile(`${root}/${name}`, `${root}/${stays.get(keyOf(name))}`)) same.push(name);
  }
  return same;
}

/**
 * 記録に2つ並んでいて、**ディスクの上では1つのファイルになる名前の組**のうち、いま同期を止めているもの。
 *
 * 片方の名前の文は、このパソコンには置けない。git は「変わった」と数え続けるので、取り込みが毎回止まる。
 * どちらの文を残すかは決められないので、直さずに作者へ伝える。調べられなければ undefined（ふつうの知らせになるだけ）
 */
export async function readBlockingTwins(root: string, run: GitCommandRunner): Promise<{ here: string; other: string } | undefined> {
  const status = await run(["status", "--porcelain", "-z", "--no-renames", "--untracked-files=no"], root, TIMEOUT_MS);
  const listed = await run(["ls-tree", "-r", "-z", "--name-only", "--full-tree", "HEAD"], root, TIMEOUT_MS);
  if (status.code !== 0 || listed.code !== 0) return undefined;
  const changed = new Set(fieldsOf(status.stdout).map((row) => keyOf(row.slice(3))));
  const first = new Map<string, string>();
  for (const name of fieldsOf(listed.stdout)) {
    const key = keyOf(name);
    const before = first.get(key);
    if (before === undefined) first.set(key, name);
    else if (changed.has(key) && (await isSameFile(`${root}/${before}`, `${root}/${name}`))) {
      const here = (await nameOnDisk(root, name)) ?? name;
      return { here, other: here === name ? before : name };
    }
  }
  return undefined;
}

/** 取り込めないわけと、抜け方。**GitHub から消える物があるので、先に写すことを言う** */
export function describeBlockingTwins({ here, other }: { here: string; other: string }): string {
  return (
    `まだ取り込んでいません。「${here}」と「${other}」は、大文字と小文字など書き方だけが違う名前で、このパソコンには片方しか保存できません。\n` +
    `「${other}」の文が必要なときは、先に GitHub の画面で開いてコピーしてください。次に、このパソコンの「${here}」をまったく別の名前（うしろに「手元」と付けるなど）に変えてから、もう一度お試しください。どちらの文を残すか選ぶ画面が出たら、このパソコンの文を選びます。` +
    "送信すると、GitHub では前の2つの名前が消え、新しい名前の話になります。"
  );
}

/**
 * 索引の行をそのまま書き換える。**名前は標準入力で渡す**——引数で渡すと、Mac の git は濁点の形（1字の「が」と、
 * 「か」＋濁点）をそろえてしまい、残すほうの名前に当たる（`core.precomposeunicode`）
 */
const writeIndex = async (root: string, rows: readonly string[], run: GitCommandRunner): Promise<boolean> =>
  (await run(["update-index", "-z", "--index-info"], root, TIMEOUT_MS, { input: rows.map((row) => row + NUL).join("") })).code === 0;

/** 名前だけを索引から外す。**ファイルには触らない** */
export async function dropFromIndex(
  root: string,
  names: readonly string[],
  run: GitCommandRunner,
  options: { onlyThese?: boolean } = {}
): Promise<boolean> {
  if (names.length === 0) return true;
  // 合流の前はこのあとすぐ記録するので、ほかに載せかけの物が混ざらないことを先に見る
  if (options.onlyThese && (await run(["diff-index", "--cached", "--quiet", "HEAD"], root, TIMEOUT_MS)).code !== 0) return false;
  const head = await run(["rev-parse", "HEAD"], root, TIMEOUT_MS);
  if (head.code !== 0) return false;
  const none = "0".repeat(head.stdout.trim().length);
  return writeIndex(root, names.map((name) => `0 ${none}\t${name}`), run);
}

/** 取り込みが断られたときに、外した名前を索引へ戻す。**ファイルには触らない** */
export async function putBack(root: string, names: readonly string[], run: GitCommandRunner): Promise<void> {
  if (names.length === 0) return;
  const listed = await run(["ls-tree", "-r", "-z", "--full-tree", "HEAD"], root, TIMEOUT_MS);
  const wanted = new Set(names);
  const rows = fieldsOf(listed.stdout).filter((row) => wanted.has(row.slice(row.indexOf("\t") + 1)));
  if (rows.length > 0) await writeIndex(root, rows, run);
}
