import type { GitCommandRunner } from "./git";
import { isSameFile, isUnsupported, nameOnDisk } from "./ignoredCollisions";
import { readRepoTop } from "./repoTop";

/**
 * 大文字と小文字（Mac では濁点の書き方も）だけが違う名前が2つとも記録に入っている話（`番外A.txt` と `番外a.txt`）や、片方だけある所へもう片方が
 * 届く形（受付 T0113）。
 *
 * Windows・Mac では2つの名前が同じ1つのファイルを指す。git は消えたほうの名前でファイルを消し、残るほうは
 * 「変わっていない」と見て置き直さない。手元から話が消え、次の同期が「消した」と記録して GitHub からも消す。
 *
 * **起きてから置き直すのではなく、先に消えるほうの名前を索引から外す。** 索引に無い名前のファイルを、git は消さない
 */

/** 取り込み方。`forward`＝早送り／`merge`＝合流（分かれた所から先だけを見る）／`replace`＝`reset --hard` */
export type TwinMode = "forward" | "merge" | "replace";

const TIMEOUT_MS = 30_000;
const MERGE_TREE_TIMEOUT_MS = 60_000;
/** 話の多い書庫で一覧が途中で切れると、毎回止まる */
const MAX_OUTPUT = 64 * 1024 * 1024;
const NUL = String.fromCharCode(0);
const fieldsOf = (stdout: string): string[] => stdout.split(NUL).filter((one) => one !== "");
const keyOf = (name: string): string => name.normalize("NFC").toLowerCase();

export const TWINS_NOT_SETTLED =
  "大文字と小文字だけが違う名前の話があり、このパソコンの文が消えないことを確認できなかったため、取り込みを中止しました。" +
  "少し待ってから、もう一度お試しください";

/** 同じ1つのファイルを指す2つの名前。`here` がこのパソコンのディスクにある名前 */
export interface NameClash {
  here: string;
  other: string;
  /** `other` が、分かれたあとに足された名前か。このパソコンの話の名前を変えれば、両方とも残る */
  arriving: boolean;
}

export interface TwinPlan {
  /** 置き場の根 */
  root: string;
  /** 取り込む前に索引から外す名前。消えて届くが、同じファイルを指すほかの名前が残る */
  drop: string[];
  /** 取り込むと、このパソコンの文が別の名前の文で置き換わる。**取り込まずに止める** */
  clash?: NameClash;
  /** 外す前の形で合流した結果。外す名前があるときだけ。**合わせた結果は、これと同じでなければならない** */
  after?: MergeShape;
  /** 外す名前と、残る話の名前（最初の1組） */
  dropped?: NameClash;
}

/** 名前 → 「モード 種類 番号」 */
type Tree = Map<string, string>;

async function readTree(root: string, ref: string, run: GitCommandRunner): Promise<Tree | undefined> {
  const listed = await run(["ls-tree", "-r", "-z", "--full-tree", ref], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  if (listed.code !== 0) return undefined;
  return new Map(fieldsOf(listed.stdout).map((row) => [row.slice(row.indexOf("\t") + 1), row.slice(0, row.indexOf("\t"))]));
}

/** 新しい名前 → 前の名前。git が名前の変更と読んだもの。調べられなければ空（組と言えないので、止める側になる） */
async function readRenames(root: string, from: string, to: string, run: GitCommandRunner): Promise<Map<string, string>> {
  const result = await run(["diff-tree", "-r", "-M", "-z", "--name-status", "--diff-filter=R", from, to], root, TIMEOUT_MS, {
    maxOutput: MAX_OUTPUT,
  });
  const fields = result.code === 0 ? fieldsOf(result.stdout) : [];
  const renames = new Map<string, string>();
  for (let at = 0; at + 2 < fields.length; at += 3) renames.set(fields[at + 2], fields[at + 1]);
  return renames;
}

export interface MergeShape {
  tree: Tree;
  /** 食い違って、作者に訊く名前 */
  asked: Set<string>;
}

/**
 * 合流の結果の形。**推し量らず、git に作らせる**（作業の木には触らない）。名前の変更と直しが重なった話も、git と同じに
 * まとまる。2.38 より前の git は作れないので、3つの記録を名前ごとに比べて代える（重なった話は「2つ残る」とみて止める側になる）
 */
async function readMergeShape(
  root: string,
  base: Tree,
  mine: Tree,
  theirs: Tree,
  target: string,
  run: GitCommandRunner
): Promise<MergeShape | undefined> {
  const merged = await run(["merge-tree", "--write-tree", "--no-messages", "-z", "HEAD", target], root, MERGE_TREE_TIMEOUT_MS, {
    maxOutput: MAX_OUTPUT,
  });
  const fields = fieldsOf(merged.stdout);
  if ((merged.code === 0 || merged.code === 1) && /^[0-9a-f]{40,64}$/.test((fields[0] ?? "").trim())) {
    const tree = await readTree(root, fields[0].trim(), run);
    return tree && { tree, asked: new Set(fields.slice(1).map((row) => row.slice(row.indexOf("\t") + 1))) };
  }
  if (!isUnsupported(merged)) return undefined;
  const shape: MergeShape = { tree: new Map(), asked: new Set() };
  for (const name of new Set([...mine.keys(), ...theirs.keys()])) {
    const [was, now, next] = [base.get(name), mine.get(name), theirs.get(name)];
    const settled = next === was || next === now ? now : now === was ? next : (now ?? next);
    if (settled === undefined) continue;
    shape.tree.set(name, settled);
    if (now !== was && next !== was && now !== next) shape.asked.add(name);
  }
  return shape;
}

/**
 * `target` を取り込むと、**同じ1つのファイルを指す名前**がどうなるか。調べられなければ undefined（取り込まないこと）。
 *
 * 取り込んだ結果に残る名前で決める。
 * - ほかの名前が残り、消える名前がある → 消える名前を索引から外せば、git は残る話のファイルを消さない
 * - 2つ以上残り、そのどれかの文を取り込みが書く・作者に訊く → 書いた文が、手元にある別の名前の話を上書きする。合流を
 *   やめると、git は「足された名前」を消すつもりで手元の話を消す。どちらも防げないので止める
 *
 * 手元の記録にどの名前も無ければ、失う文が無いので止めない
 */
export async function readTwinPlan(
  cwd: string,
  target: string,
  mode: TwinMode,
  run: GitCommandRunner
): Promise<TwinPlan | undefined> {
  const mine = await readTree(cwd, "HEAD", run);
  const theirs = await readTree(cwd, target, run);
  if (!mine || !theirs) return undefined;
  const groups = new Map<string, Set<string>>();
  for (const name of [...mine.keys(), ...theirs.keys()]) {
    const key = keyOf(name);
    groups.set(key, (groups.get(key) ?? new Set()).add(name));
  }
  const alike = [...groups.values()].filter((names) => names.size > 1);
  const plan: TwinPlan = { root: cwd, drop: [] };
  // ふつうの作品はここで終わる
  if (alike.length === 0) return plan;

  const root = await readRepoTop(cwd, run);
  plan.root = root;
  let after: MergeShape | undefined = { tree: theirs, asked: new Set() };
  let base = mine;
  let baseRef = "";
  if (mode === "merge") {
    const from = await run(["merge-base", "HEAD", target], root, TIMEOUT_MS);
    // 始まりが別々の置き場は、呼び手の側で断る
    if (from.code === 1) return plan;
    baseRef = from.stdout.trim();
    const tree = from.code === 0 ? await readTree(root, baseRef, run) : undefined;
    if (!tree) return undefined;
    base = tree;
    after = await readMergeShape(root, base, mine, theirs, target, run);
  }
  if (!after) return undefined;

  let renames: { mine: Map<string, string>; theirs: Map<string, string> } | undefined;
  /** 同じ話の名前を、2台が大小だけ違う名前に変えた組か。git が1組の食い違いにし、どちらを残すか訊ける（`renamedApart.ts`） */
  const isOneStory = async (here: string, other: string): Promise<boolean> => {
    if (baseRef === "" || base.has(here) || base.has(other) || theirs.has(here) || mine.has(other)) return false;
    renames ??= { mine: await readRenames(root, baseRef, "HEAD", run), theirs: await readRenames(root, baseRef, target, run) };
    const before = renames.mine.get(here);
    return before !== undefined && before === renames.theirs.get(other);
  };

  // 手元の記録にあるかでは決めない。Mac の git は、濁点を分けて書いた名前の話を記録するとき、1字の名前でも足す
  const arrives = (here: string, other: string): boolean =>
    theirs.has(other) && !base.has(other) && theirs.get(here) === base.get(here);

  for (const names of alike) {
    const held = [...names].filter((name) => mine.has(name));
    if (held.length === 0) continue;
    const real = (await nameOnDisk(root, held[0])) ?? held[0];
    const here = names.has(real) ? real : held[0];
    const one: string[] = [];
    for (const name of names) {
      if (name === here || (await isSameFile(`${root}/${name}`, `${root}/${here}`))) one.push(name);
    }
    const left = one.filter((name) => after.tree.has(name));
    const written = left.some((name) => after.asked.has(name) || after.tree.get(name) !== mine.get(name));
    if (left.length > 1 && written && mode !== "replace") {
      // 届く名前があれば、そちらを言う（手元に3つ以上並ぶとき）
      const other = left.find((name) => !mine.has(name)) ?? (left.find((name) => name !== here) as string);
      if (left.length === 2 && (await isOneStory(here, other))) continue;
      plan.clash ??= { here, other, arriving: arrives(here, other) };
      continue;
    }
    // 残るのが届いて初めて増える名前だけ（大小だけの改名）なら、git が自分で合わせる
    const stays = left.find((name) => mine.has(name));
    const gone = one.filter((name) => mine.has(name) && !after.tree.has(name));
    if (stays === undefined || gone.length === 0) continue;
    plan.drop.push(...gone);
    plan.after = after;
    plan.dropped ??= { here: stays, other: gone[0], arriving: false };
  }
  return plan;
}

/**
 * 合わせた結果を、**外す前の形で合流した結果と同じにする**。外した記録があると、git は「こちらが消した」と読み、もう1台で
 * 名前の変わった話や、手元で足したよく似た話まで食い違いに数える。本当は食い違っていないので、訊かずに計算のとおりの文にする。
 * 直した名前を返す。同じにできなければ undefined（合わせるのをやめること）
 */
export async function settleAsPlanned(root: string, after: MergeShape, run: GitCommandRunner): Promise<string[] | undefined> {
  const listed = await run(["ls-files", "-s", "-z", "--full-name"], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  if (listed.code !== 0) return undefined;
  const recorded = new Map<string, string>();
  const conflicts = new Map<string, Map<string, string>>();
  for (const row of fieldsOf(listed.stdout)) {
    const name = row.slice(row.indexOf("\t") + 1);
    const [mode, oid, stage] = row.slice(0, row.indexOf("\t")).split(" ");
    if (stage === "0") recorded.set(name, `${mode} ${oid}`);
    else conflicts.set(name, (conflicts.get(name) ?? new Map<string, string>()).set(stage, `${mode} ${oid}`));
  }
  const wantedOf = (name: string): string | undefined => {
    const entry = after.tree.get(name)?.split(" ");
    return entry && `${entry[0]} ${entry[2]}`;
  };
  for (const name of new Set([...after.tree.keys(), ...recorded.keys()])) {
    if (!after.asked.has(name) && !conflicts.has(name) && recorded.get(name) !== wantedOf(name)) return undefined;
  }
  const rows: string[] = [];
  const rewrite: string[] = [];
  const settled: string[] = [];
  for (const [name, at] of conflicts) {
    if (after.asked.has(name)) continue;
    const wanted = wantedOf(name);
    if (wanted === undefined) return undefined;
    rows.push(`0 ${"0".repeat(wanted.length - wanted.indexOf(" ") - 1)}\t${name}`, `${wanted}\t${name}`);
    settled.push(name);
    // 片方にだけある話は、その文のままディスクにある。同じ文を置き直して、作者のファイルの改行を変えない
    const [ours, theirs] = [at.get("2"), at.get("3")];
    if ((ours && theirs) || (ours ?? theirs) !== wanted) rewrite.push(name);
  }
  if (rows.length > 0 && !(await writeIndex(root, rows, run))) return undefined;
  if (rewrite.length === 0) return settled;
  const placed = await run(["checkout-index", "-f", "-z", "--stdin"], root, TIMEOUT_MS, { input: rewrite.map((name) => name + NUL).join("") });
  return placed.code === 0 ? settled : undefined;
}

/**
 * 記録に2つ並んでいて、**ディスクの上では1つのファイルになる名前の組**のうち、いま同期を止めているもの。
 *
 * 片方の名前の文は、このパソコンには置けない。git は「変わった」と数え続けるので、取り込みが毎回止まる。
 * どちらの文を残すかは決められないので、直さずに作者へ伝える。調べられなければ undefined（ふつうの知らせになるだけ）
 */
export async function readBlockingTwins(root: string, run: GitCommandRunner): Promise<NameClash | undefined> {
  const status = await run(["status", "--porcelain", "-z", "--no-renames", "--untracked-files=no"], root, TIMEOUT_MS);
  const listed = await run(["ls-tree", "-r", "-z", "--name-only", "--full-tree", "HEAD"], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  if (status.code !== 0 || listed.code !== 0) return undefined;
  const changed = new Set(fieldsOf(status.stdout).map((row) => keyOf(row.slice(3))));
  const first = new Map<string, string>();
  for (const name of fieldsOf(listed.stdout)) {
    const key = keyOf(name);
    const before = first.get(key);
    if (before === undefined) first.set(key, name);
    else if (changed.has(key) && (await isSameFile(`${root}/${before}`, `${root}/${name}`))) {
      const here = (await nameOnDisk(root, name)) ?? name;
      return { here, other: here === name ? before : name, arriving: false };
    }
  }
  return undefined;
}

/** 話のファイルの名前を変える場所と、変え方。作品一覧には、話の名前を変える項目が無い */
export const renameInFolder = (what: string): string =>
  `作品一覧で作品を右クリックして「作品フォルダを開く」を選び、${what}を、まったく別の名前（うしろに「手元」と付けるなど）に変えてから、もう一度お試しください`;

/** 取り込めないわけと、抜け方。**消える物があるときは、先に写すことを言う** */
export function describeNameClash({ here, other, arriving }: NameClash): string {
  // 違うのがフォルダーの名前なら、そのフォルダーまでの道で言う（変えるのは中の話ではない）
  const [mine, theirs] = [here.split("/"), other.split("/")];
  const at = mine.findIndex((part, index) => part !== theirs[index]);
  const upTo = (parts: string[]): string => parts.slice(0, at + 1).join("/");
  const [a, b] = [upTo(mine), upTo(theirs)];
  const kind = at < mine.length - 1 ? "フォルダー" : "ファイル";
  // 濁点の書き方だけの違いは、並べても同じ字に見える
  const looksSame = here.normalize("NFC") === other.normalize("NFC");
  const why = looksSame
    ? `「${a}」という${kind}が2つあります。濁点や半濁点の記録のしかたが違うだけで、同じ名前に見えます。このパソコンには片方しか保存できません。`
    : `「${a}」と「${b}」は、大文字と小文字だけが違う名前です。このパソコンには片方しか保存できません。`;
  if (arriving) {
    return (
      `まだ取り込んでいません。${why}\n` +
      `${renameInFolder(`このパソコンの「${a}」`)}。両方とも残ります。`
    );
  }
  return (
    `まだ取り込んでいません。${why}\n` +
    `先に、GitHub の画面で${looksSame ? "2つとも" : `「${a}」と「${b}」を`}開き、必要な文をコピーしてください（もう無いものは、GitHub の変更の履歴で開けます）。` +
    `次に、${renameInFolder(`このパソコンの「${a}」`)}。どちらの文を残すか選ぶ画面が出たら、2つの文を見比べて選んでください。` +
    "送信すると、GitHub に前からあった名前は消え、新しい名前の話になります。消えた名前の文も、GitHub の変更の履歴には残ります。"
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
  const listed = await run(["ls-tree", "-r", "-z", "--full-tree", "HEAD"], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  const wanted = new Set(names);
  const rows = fieldsOf(listed.stdout).filter((row) => wanted.has(row.slice(row.indexOf("\t") + 1)));
  if (rows.length > 0) await writeIndex(root, rows, run);
}
