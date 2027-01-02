import type { GitCommandResult, GitCommandRunner } from "./git";
import { isSameFile, isUnsupported, nameOnDisk } from "./ignoredCollisions";
import { keysForHost } from "./keyLabels";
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
  /** もう手元にある話の、別の書き方で新しく届く名前。ファイルは書かせず、`share` で文を割り当てる */
  arrive: string[];
  /** 取り込んだあと、同じ文をもう片方の名前にも割り当てる行（`shareText`） */
  share: string[];
  /** 取り込むと、このパソコンの文が別の名前の文で置き換わる。**取り込まずに止める** */
  clash?: NameClash;
  /** 合流した結果。外す名前があるときだけ */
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
  /** git が作った結果の番号。古い git で作れなければ無い */
  id?: string;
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
    return tree && { tree, id: fields[0].trim(), asked: new Set(fields.slice(1).map((row) => row.slice(row.indexOf("\t") + 1))) };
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
 *   やめると、git は「足された名前」を消すつもりで手元の話を消す。どちらも防げないので止める。ただし、手元だけにある
 *   文が無く、届いた新しい文が1種類なら、話1つの直しが届いただけなので止めない（`takesOneText`）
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
  const plan: TwinPlan = { root: cwd, drop: [], arrive: [], share: [] };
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

  /**
   * 並んだ名前を話1つとみて、**手元だけにある文が無く、届いた新しい文が1種類**なら、その文（そうでなければ undefined）。
   * ディスクには話が1つしか無いので、取り込めばその文になる。手元の文が前の記録のどれかと同じなら、失うものは無い
   * （前の同期が、もう片方へ写しただけの形も含む）。手元のファイルを直していれば、git が取り込みを断る
   */
  const takesOneText = (left: readonly string[]): string | undefined => {
    const local = new Set(left.map((name) => mine.get(name)));
    const before = left.map((name) => base.get(name));
    const arrived = new Set(left.filter((name) => after.tree.get(name) !== mine.get(name)).map((name) => after.tree.get(name)));
    const settled =
      local.size === 1 &&
      left.every((name) => mine.has(name) && base.has(name) && !after.asked.has(name)) &&
      before.includes(mine.get(left[0])) &&
      arrived.size === 1;
    if (settled) return [...arrived][0];
    // 分かれる前の文が1つで、そこから変わった文も1つまで。前の文のままの名前には、変わった文を入れてよい
    const old = new Set(before.filter((text): text is string => text !== undefined));
    const fresh = new Set(left.map((name) => after.tree.get(name)).filter((text) => text !== undefined && !old.has(text)));
    if (old.size !== 1 || fresh.size > 1 || left.some((name) => after.asked.has(name))) return undefined;
    // 新しく届いた名前だけが違う文なら、よく似た名前の別の話かもしれない
    const another = left.some((name) => !mine.has(name) && !old.has(after.tree.get(name) ?? "") && left.some((one) => after.tree.get(one) !== after.tree.get(name)));
    return another ? undefined : [...fresh, ...old][0];
  };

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
      const text = left.length === one.length ? takesOneText(left) : undefined;
      if (text !== undefined) {
        const fresh = left.filter((name) => !mine.has(name));
        plan.share.push(...left.filter((name) => fresh.includes(name) || after.tree.get(name) !== text).map((name) => `${text}\t${name}`));
        if (fresh.length > 0) {
          plan.arrive.push(...fresh);
          plan.after = after;
          plan.dropped ??= { here, other: fresh[0], arriving: true };
        }
        continue;
      }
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
  `${keysForHost("作品一覧で作品を右クリックして「作品フォルダを開く」を選び")}、${what}を、まったく別の名前（うしろに「手元」と付けるなど）に変えてから、もう一度お試しください`;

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
    "選ばなかった文と、前からあった名前は、GitHub の一覧に表示されなくなることがあります（変更の履歴には残ります）。"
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
  run: GitCommandRunner
): Promise<boolean> {
  if (names.length === 0) return true;
  const head = await run(["rev-parse", "HEAD"], root, TIMEOUT_MS);
  if (head.code !== 0) return false;
  const none = "0".repeat(head.stdout.trim().length);
  return writeIndex(root, names.map((name) => `0 ${none}\t${name}`), run);
}

/**
 * 片方だけが直って届いた話の文を、もう片方の名前にも割り当てる。**ファイルには触らない**（もうその文になっている）。
 *
 * ディスクのファイルは1つなので、割り当てないと、もう片方は「直した」と数えられ続ける。英字の大小の組では
 * `git add` が名前を取り違え、記録しても消えない。できなくても、文は残っている
 */
export async function shareText(plan: TwinPlan, run: GitCommandRunner): Promise<void> {
  if (plan.share.length === 0 || !(await writeIndex(plan.root, plan.share, run))) return;
  // 割り当てただけの名前は時刻の控えが空で、取り込みを戻すときに git が「変わっている」と見て断る
  await run(["update-index", "-q", "--refresh"], plan.root, TIMEOUT_MS);
}

/**
 * `git add -A` が断ったときに、**同じ文で並んでいて、ディスクでは1つのファイルの名前**へ、いまの文を割り当てる。
 * 割り当てた名前を返す（呼び手は、それを除いて足し直す。`addExcept`）。無ければ空。
 *
 * フォルダーの大小だけが違う組（`番外B/話.txt` と `番外b/話.txt`）の両方が「直した」になると、git は
 * 1回の `add` で2つを足せずに断り、ほかの話も記録できなくなる。文が違う組は、どちらの話を直したのか決められないので触らない
 */
export async function settleSameText(root: string, run: GitCommandRunner): Promise<string[]> {
  const listed = await run(["ls-files", "-s", "-z"], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  if (listed.code !== 0) return [];
  const groups = new Map<string, Array<{ name: string; entry: string }>>();
  for (const row of fieldsOf(listed.stdout)) {
    const [entry, name] = [row.slice(0, row.indexOf("\t")), row.slice(row.indexOf("\t") + 1)];
    groups.set(keyOf(name), [...(groups.get(keyOf(name)) ?? []), { name, entry }]);
  }
  const rows: string[] = [];
  const names: string[] = [];
  for (const group of groups.values()) {
    const [first] = group;
    // 印の最後の字は、食い違いの途中（0 でない）かどうか
    if (group.length < 2 || !first.entry.endsWith(" 0") || group.some(({ entry }) => entry !== first.entry)) continue;
    const same = await Promise.all(group.map(({ name }) => isSameFile(`${root}/${first.name}`, `${root}/${name}`)));
    if (same.includes(false)) continue;
    const text = await run(["hash-object", "-w", "--", first.name], root, TIMEOUT_MS);
    if (text.code !== 0) return [];
    const mode = first.entry.slice(0, first.entry.indexOf(" "));
    for (const { name } of group) {
      rows.push(`${mode} ${text.stdout.trim()}\t${name}`);
      names.push(name);
    }
  }
  return rows.length > 0 && (await writeIndex(root, rows, run)) ? names : [];
}

/** 渡した名前を除いて、全部を索引へ足す。`others` は、いつも除く道の書き方（`LEARNING_EXCLUDE`） */
export function addExcept(root: string, names: readonly string[], others: readonly string[], timeoutMs: number, run: GitCommandRunner): Promise<GitCommandResult> {
  const input = [":/", ...others, ...names.map((name) => `:(exclude,top,literal)${name}`)].join(NUL);
  return run(["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], root, timeoutMs, { input });
}

/** 取り込みが断られたときに、外した名前を索引へ戻す。**ファイルには触らない** */
export async function putBack(root: string, names: readonly string[], run: GitCommandRunner): Promise<void> {
  if (names.length === 0) return;
  const listed = await run(["ls-tree", "-r", "-z", "--full-tree", "HEAD"], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  const wanted = new Set(names);
  const rows = fieldsOf(listed.stdout).filter((row) => wanted.has(row.slice(row.indexOf("\t") + 1)));
  if (rows.length > 0) await writeIndex(root, rows, run);
}

const foldAscii = (name: string): string => name.replace(/[A-Z]/g, (one) => one.toLowerCase());

/**
 * 外した名前を、git も残る名前と同じと分かるか。**git がまとめて見るのは、英字の大小だけ**（`core.ignorecase` が true のとき）。
 * 濁点の書き方・全角の大小は別の名前に見えるので、外した名前のファイルを「知らないファイルが消える」と言って早送りを断る
 */
export async function gitSeesTwins(root: string, names: readonly string[], run: GitCommandRunner): Promise<boolean> {
  const folds = await run(["config", "--type=bool", "--get", "core.ignorecase"], root, TIMEOUT_MS);
  if (folds.stdout.trim() !== "true") return false;
  const listed = await run(["ls-files", "-z", "--full-name"], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  const left = new Set(fieldsOf(listed.stdout).map(foldAscii));
  return listed.code === 0 && names.every((name) => left.has(foldAscii(name)));
}

/** 一覧（tree）から名前を除いた一覧を作る。作れなければ undefined。**索引にもファイルにも触らない** */
async function treeWithout(root: string, tree: string, names: readonly string[], run: GitCommandRunner): Promise<string | undefined> {
  const listed = await run(["ls-tree", "-z", "--full-tree", tree], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  if (listed.code !== 0) return undefined;
  const rows: string[] = [];
  for (const row of fieldsOf(listed.stdout)) {
    const name = row.slice(row.indexOf("\t") + 1);
    if (names.includes(name)) continue;
    const inside = names.filter((one) => one.startsWith(`${name}/`)).map((one) => one.slice(name.length + 1));
    if (inside.length === 0) {
      rows.push(row);
      continue;
    }
    const [mode, type, id] = row.slice(0, row.indexOf("\t")).split(" ");
    const made = await treeWithout(root, id, inside, run);
    if (made === undefined) return undefined;
    // 空になったフォルダーは、記録に残さない
    if (made !== "") rows.push(`${mode} ${type} ${made}\t${name}`);
  }
  if (rows.length === 0) return "";
  const made = await run(["mktree", "-z"], root, TIMEOUT_MS, { input: rows.map((row) => row + NUL).join("") });
  return made.code === 0 ? made.stdout.trim() : undefined;
}

/**
 * git が断る組のときの早送り。**「前の記録」を、外した名前の無い形にして渡す**——git から見て、消える物が無くなる。
 * 手元の直し・記録していない新しいファイルと重なれば、`git merge --ff-only` と同じく、何も書き換えずに断る。
 * 同期から外してあるファイルは見ないので、呼ぶ前に確かめておくこと（`checkIgnoredFiles`）
 */
export async function forwardWithoutNames(
  root: string,
  names: readonly string[],
  target: string,
  run: GitCommandRunner,
  timeoutMs: number
): Promise<GitCommandResult> {
  const head = await run(["rev-parse", "HEAD"], root, TIMEOUT_MS);
  const before = head.code === 0 ? await treeWithout(root, head.stdout.trim(), names, run) : undefined;
  if (!before) return { code: 1, stdout: "", stderr: TWINS_NOT_SETTLED };
  // 中身は同じで時刻だけ違うファイルを、「直している」と読ませない（`git merge` は中で同じことをする）
  await run(["update-index", "-q", "--refresh"], root, timeoutMs);
  const moved = await run(["read-tree", "-m", "-u", before, target], root, timeoutMs);
  if (moved.code !== 0) return moved;
  const settled = await run(["update-ref", "-m", "merge: Fast-forward", "HEAD", target, head.stdout.trim()], root, TIMEOUT_MS);
  if (settled.code <= 0) return settled;
  // ファイルだけが進み、先頭の記録が進まなかった。元へ戻す。戻せなければ、途中で切れたのと同じに扱う
  const back = await run(["read-tree", "-m", "-u", target, before], root, timeoutMs);
  return back.code === 0 ? settled : { ...settled, code: -1 };
}

/**
 * もう手元にある話の別の書き方（`names`）が新しく届く回の早送り。**その名前のファイルは書かせない**——git は
 * 「知らないファイルが上書きされる」と断るか、手元の文の上に書く。文は、あとで `shareText` が割り当てる
 */
export async function forwardWithoutArrivals(
  root: string,
  names: readonly string[],
  target: string,
  run: GitCommandRunner,
  timeoutMs: number
): Promise<GitCommandResult> {
  const head = await run(["rev-parse", "HEAD"], root, TIMEOUT_MS);
  const after = head.code === 0 ? await treeWithout(root, target, names, run) : undefined;
  if (!after) return { code: 1, stdout: "", stderr: TWINS_NOT_SETTLED };
  await run(["update-index", "-q", "--refresh"], root, timeoutMs);
  const moved = await run(["read-tree", "-m", "-u", "HEAD", after], root, timeoutMs);
  if (moved.code !== 0) return moved;
  const settled = await run(["update-ref", "-m", "merge: Fast-forward", "HEAD", target, head.stdout.trim()], root, TIMEOUT_MS);
  if (settled.code <= 0) return settled;
  const back = await run(["read-tree", "-m", "-u", after, "HEAD"], root, timeoutMs);
  return back.code === 0 ? settled : { ...settled, code: -1 };
}

/**
 * 早送りの間だけ置く印（外したときの記録の番号）。送信はブランチだけなので、ほかの機械へは届かない。
 *
 * 早送りが途中で切れると、中の git がまだ動いていることがあり、その場では名前を索引へ戻せない。残したまま記録すると
 * 「消した」になるので、次に記録する前に戻す（`putBackInterrupted`）
 */
const DROPPED_MARK = "refs/novelai/dropped-names";

export async function markDropped(root: string, run: GitCommandRunner): Promise<boolean> {
  return (await run(["update-ref", DROPPED_MARK, "HEAD"], root, TIMEOUT_MS)).code === 0;
}

export async function unmarkDropped(root: string, run: GitCommandRunner): Promise<void> {
  await run(["update-ref", "-d", DROPPED_MARK], root, TIMEOUT_MS);
}

/** 前の早送りが途中で切れていたら、外したままの名前を索引へ戻す。**ファイルには触らない** */
export async function putBackInterrupted(root: string, run: GitCommandRunner): Promise<void> {
  const marked = await run(["rev-parse", "-q", "--verify", DROPPED_MARK], root, TIMEOUT_MS);
  if (marked.code !== 0 || marked.stdout.trim() === "") return;
  // 中の git が最後まで済ませていれば、先頭の記録にもう名前が無いので、何も当たらない。先頭が動いたかでは
  // 見分けない（作者がほかの話だけを記録しても動く）
  const gone = await run(["diff-index", "--cached", "--name-only", "--no-renames", "--diff-filter=D", "-z", "HEAD"], root, TIMEOUT_MS);
  const listed = await run(["ls-files", "-z", "--full-name"], root, TIMEOUT_MS, { maxOutput: MAX_OUTPUT });
  if (gone.code !== 0 || listed.code !== 0) return;
  const left = new Map(fieldsOf(listed.stdout).map((name) => [keyOf(name), name]));
  const dropped: string[] = [];
  for (const name of fieldsOf(gone.stdout)) {
    const other = left.get(keyOf(name));
    if (other !== undefined && (await isSameFile(`${root}/${name}`, `${root}/${other}`))) dropped.push(name);
  }
  await putBack(root, dropped, run);
  await unmarkDropped(root, run);
}
