import { compareDriveLineage, DRIVE_DELETED, localDriveLineage, type DriveLineage, type DriveManifest } from "./driveSyncPlan";
import type { DriveSyncRecord, PendingPosting } from "./driveSyncRecord";
import { hashBytes } from "./hash";
import {
  EMPTY_POSTING_TEXT,
  mergeableParts,
  mergePostingLedgers,
  namesDisagree,
  needsStoryMerge,
  resumePosting,
  type PostingTexts,
  type PostingTrees,
} from "./postingLedgerMerge";
import { isPostingLedgerPath } from "./postingStoryShift";
import { isSettingsJsonPath } from "./settingsConflictRule";
import { storyStayer, type StoryTree } from "./postingStoryFollow";
import { decodeBytes } from "./textDecode";

/**
 * 投稿の記録を、話の並びに合わせて合わせる仕事を、Google ドライブの受け取りへつなぐ（設計書5.5.18）。
 * 合わせる決まりは GitHub の道と同じ部品（`postingLedgerMerge.ts`）で、ここは材料を作るだけ。
 *
 * 記録は話をファイルの名前で指す。片方で「投稿済み」にし、もう片方で話を差し込むと、ファイルごとの比べでは
 * どちらも「片方だけの変更」に見え、訊かれずに受け取った印が、差し込んだ別の話を指していた（2026-12-31 に再現）。
 *
 * **記録が動かない回も見る。** 記録を付けた側へ、差し込みだけがあとから届く回も、同じように印がずれる。
 *
 * **分かれる前の並び**は、ファイルごとに、両方の系譜に在るいちばん新しい中身から作る。話を受け取り終えると、
 * その中身が共通の祖先になって差し込みの跡が見えなくなるので、**話を受け取るのと同じ回に決め切る**。
 * 決め切れなかった回（記録を書けない・そこで落ちた）は、受け取る前の並びを控えに残してあり
 * （`PendingPosting`）、次の回は、その並びから続きを合わせる
 */
export interface DrivePostingPeer {
  manifest: DriveManifest;
}

interface Round<P> {
  peer: P;
  texts: Omit<PostingTexts, "ours">;
  trees: Pick<PostingTrees, "base" | "theirs">;
  /** 投稿先など、印のほかの欄は決められない。印だけを合わせ、そこは作者が選ぶ */
  asks: boolean;
}

export interface DrivePostingJob<P> {
  path: string;
  /** 手元の記録。無ければ、まだ何も記録していない */
  ours: string;
  tree: ReadonlyMap<string, string>;
  /** 続きを合わせる回の、受け取り始めの手元の並び。待つ間に付けた印は、この並びの名前で書いてある */
  now?: ReadonlyMap<string, string>;
  /** 手元の記録（`ours`）の中身の名前 */
  hash: string | undefined;
  rounds: Round<P>[];
  /** 全部の相手の並び。まだ選んでいない話に、別の話が入りうるかを見る */
  views: Pick<PostingTrees, "base" | "theirs">[];
  /** 受け取る前の並び。書き終えるまで控えに残す */
  pending: PendingPosting;
}

const isStoryPath = (path: string): boolean => /\.(txt|md)$/i.test(path);
const utf8 = (bytes: Uint8Array): string => new TextDecoder("utf-8").decode(bytes);

/** 両方の系譜に在る中身を、新しい順に。「新しい」は、どちらの頭からも近いこと（どの台でも同じ順になる） */
function sharedContents(a: DriveLineage | undefined, b: DriveLineage | undefined): string[] {
  if (!a || !b) return [];
  // 片方がもう片方の続きなら、続く前の頭がそれ。選び終えた系譜には古い中身も並ぶので、近さだけでは取り違える
  const relation = compareDriveLineage(a, b);
  const head = relation === "diverged" ? undefined : relation === "older" ? b.hash : a.hash;
  const [mine, other] = [[a.hash, ...a.ancestors], [b.hash, ...b.ancestors]];
  // 互いを祖先に持つ（一方へ戻した）ときは、どちらの頭も分かれる前ではない。選ぶと、2台が相手の物を採り合って入れ替わり続ける
  const near = mine
    .filter((hash) => other.includes(hash) && hash !== a.hash && hash !== b.hash)
    .map((hash) => ({ hash, far: Math.max(mine.indexOf(hash), other.indexOf(hash)) }))
    .sort((x, y) => x.far - y.far || (x.hash < y.hash ? -1 : 1))
    .map(({ hash }) => hash);
  return head === undefined ? near : [head, ...near];
}
const sharedContent = (a: DriveLineage | undefined, b: DriveLineage | undefined): string | undefined => sharedContents(a, b)[0];

/** 道（NFC）→ 中身。消えたファイルは入れない */
const treeOf = (files: Iterable<readonly [string, string | undefined]>): Map<string, string> =>
  new Map([...files].flatMap(([path, hash]) => (hash === undefined || hash === DRIVE_DELETED ? [] : [[path.normalize("NFC"), hash] as const])));

/** 話の中身を読む口。手元・もう1台・元の文の置き場のどこかに在る物を、中身の名前で引く */
export class DriveContents {
  private readonly held = new Map<string, Uint8Array>();
  constructor(private readonly readBase: (hash: string) => Promise<Uint8Array | undefined>) {}

  add(hash: string, bytes: Uint8Array): void {
    this.held.set(hash, bytes);
  }

  has(hash: string): boolean {
    return this.held.has(hash);
  }

  async bytesOf(hash: string): Promise<Uint8Array | undefined> {
    const held = this.held.get(hash);
    if (held) return held;
    const stored = await this.readBase(hash);
    // 名前と中身が合わない物は、無いのと同じ（直さない）
    if (stored === undefined || hashBytes(stored) !== hash) return undefined;
    this.held.set(hash, stored);
    return stored;
  }

  /**
   * 見比べるための文。**どこにも残っていない前の中身は、空の文として渡す**——比べる文が無ければ
   * 「どの話の物か言えない印」になり、番号を外して次に出すとき1度訊く側へ倒れる。
   * git の道のように止めないのは、待っても戻らない（置き場は話ごとに8つまで）ため
   */
  readonly story = async (hash: string): Promise<string> => {
    const bytes = await this.bytesOf(hash);
    if (bytes === undefined) return "";
    try {
      return decodeBytes(bytes).text;
    } catch {
      return "";
    }
  };
}

/**
 * この受け取りで、話の並びに合わせて決める投稿の記録。無ければ空。**何も書かない。**
 *
 * もう1台の話のうち手元に無い中身は、ここで全部読んでおく。話を書き始めたあとで読めなくなると、
 * 話だけが進んで印がずれたまま残る
 */
export async function planDrivePostings<P extends DrivePostingPeer>(input: {
  record: DriveSyncRecord;
  local: ReadonlyMap<string, string>;
  peers: readonly P[];
  contents: DriveContents;
  /** もう1台の中身。目録と合わなければ undefined */
  fetch: (peer: P, path: string, hash: string) => Promise<Uint8Array | undefined>;
  /** いまの決まりに任せる記録（大きすぎて送れていない等） */
  skip?: (path: string) => boolean;
}): Promise<DrivePostingJob<P>[]> {
  const { peers, contents, record } = input;
  const ledgers = new Set([...input.local.keys(), ...peers.flatMap((peer) => [...peer.manifest.files.keys()]), ...(record.pendingPostings?.keys() ?? [])]);
  // 1.37.1 までは、投稿の記録の前の中身を置き場に置いていない。設定資料の控えに在る分で補う
  for (const [path, text] of record.settingsBases) {
    if (isPostingLedgerPath(path)) contents.add(hashBytes(new TextEncoder().encode(text)), new TextEncoder().encode(text));
  }
  const jobs: DrivePostingJob<P>[] = [];

  const textOf = async (peer: P, path: string, hash: string): Promise<string | undefined> => {
    let bytes = await contents.bytesOf(hash);
    if (bytes === undefined && peer.manifest.files.get(path)?.hash === hash) {
      bytes = await input.fetch(peer, path, hash);
      if (bytes) contents.add(hash, bytes);
    }
    return bytes && utf8(bytes);
  };

  for (const path of ledgers) {
    if (!isPostingLedgerPath(path) || !isSettingsJsonPath(path) || input.skip?.(path)) continue;
    const held = record.pendingPostings?.get(path);
    const { local, lineage } = held ?? { local: input.local, lineage: record.lineage };
    const mineOf = (name: string): DriveLineage | undefined => localDriveLineage(lineage.get(name), local.get(name));
    const mine = mineOf(path);
    const tree = treeOf(local);
    if (held?.text !== undefined && mine) contents.add(mine.hash, new TextEncoder().encode(held.text));
    // どちらかで記録のファイルごと消した回は、今までの決まりのまま（続きを待つ間に消した回も）
    if (mine?.hash === DRIVE_DELETED || (held?.text !== undefined && !input.local.has(path))) continue;
    const viewOf = (peer: P): Pick<PostingTrees, "base" | "theirs"> => {
      const names = new Set([...local.keys(), ...peer.manifest.files.keys()]);
      return {
        base: treeOf([...names].map((name) => [name, sharedContent(mineOf(name), peer.manifest.files.get(name))])),
        theirs: treeOf([...peer.manifest.files].map(([name, lineage]) => [name, lineage.hash])),
      };
    };
    const seen = peers.map((peer) => ({ peer, view: viewOf(peer) }));
    const rounds: (Round<P> & { crossed: boolean })[] = [];
    let ours: string | undefined = held ? (held.text ?? EMPTY_POSTING_TEXT) : undefined;
    let usable = true;
    for (const { peer, view } of seen) {
      let trees = view;
      const other = peer.manifest.files.get(path);
      if (other?.hash === DRIVE_DELETED) {
        // もう1台は記録のファイルごと消した。この台の記録が残る回は、もう1台で動いた話の並びにだけ合わせる
        const text = mine && compareDriveLineage(mine, other) !== "newer" ? await textOf(peer, path, mine.hash) : undefined;
        if (text === undefined || !namesDisagree(text, tree, view.theirs)) continue;
        ours = text;
        rounds.push({ peer, texts: { path, base: text, theirs: text }, trees: { base: tree, theirs: tree }, asks: false, crossed: true });
        continue;
      }
      if (mine?.hash === other?.hash) {
        // 記録は同じ中身なのに、並びが違う。記録の名前が、どちらかでは別の話を指している
        const text = mine && (await textOf(peer, path, mine.hash));
        if (text === undefined || !namesDisagree(text, tree, trees.theirs)) continue;
        ours = text;
        rounds.push({ peer, texts: { path, base: text, theirs: text }, trees, asks: false, crossed: true });
        continue;
      }
      const shared = sharedContent(mine, other);
      ours = mine === undefined ? EMPTY_POSTING_TEXT : await textOf(peer, path, mine.hash);
      const theirs = other === undefined ? EMPTY_POSTING_TEXT : await textOf(peer, path, other.hash);
      if (ours === undefined || theirs === undefined) {
        usable = false;
        break;
      }
      // 分かれる前の記録がこの台に無ければ（ほかの台で合わせた物）、もっと前の物で代える。片方で外した印が
      // 戻ることはあっても、別の話には付かない。どれも無ければ、別々に作った物として扱う
      let base: string | undefined;
      for (const hash of sharedContents(mine, other)) {
        if (hash !== DRIVE_DELETED) base = await textOf(peer, path, hash);
        if (base !== undefined || hash === DRIVE_DELETED) break;
      }
      let texts = { path, ...(base === undefined ? {} : { base }), theirs };
      // ほかの台が、この台の記録を受け取って続けている。印はそちらに入っていて、外した印だけがここに残っている。
      // 分かれる前から何も変えていない物として扱う（並びは、受け取り終えた並びと中身で比べる）
      if (base !== undefined && other && shared !== other.hash && peers.some((one) => compareDriveLineage(other, one.manifest.files.get(path) ?? other) === "newer")) {
        texts = { path, base, theirs: base };
        trees = { base: view.base, theirs: view.base };
      }
      const parts = mergeableParts({ ...texts, ours });
      if (parts === "none") {
        usable = false;
        break;
      }
      // 話を動かしたのが、記録を付けたのとは別の台のこともある（3台のとき）。ほかの台の並びとも見比べる
      const crossed =
        [tree, ...seen.filter((one) => one.peer !== peer).map((one) => one.view.theirs)].some((to) =>
          needsStoryMerge({ ...texts, ours: ours as string }, { ...trees, ours: to })
        ) ||
        // もう1台の記録をそのまま受け取れば足りる回も、話だけ書けて記録を書けないと名前がずれる
        namesDisagree(ours, tree, view.theirs);
      // もう1台の記録が古いだけなら、合わせる物が無い
      if (crossed || shared !== other?.hash) rounds.push({ peer, texts, trees, asks: parts === "posts", crossed });
    }
    // 前の回の続きは、合わせる相手がいなくても、記録の名前を今の並びへ移す
    if (held && !usable) rounds.length = 0;
    else if (!usable || (!held && !rounds.some((round) => round.crossed))) continue;
    if (ours === undefined) continue;
    for (const { peer } of seen) {
      for (const [name, lineage] of peer.manifest.files) {
        if (lineage.hash === DRIVE_DELETED || !isStoryPath(name) || contents.has(lineage.hash)) continue;
        const bytes = await input.fetch(peer, name, lineage.hash);
        if (bytes) contents.add(lineage.hash, bytes);
      }
    }
    const kept = (name: string): boolean => isStoryPath(name) || name === path;
    const pending = held ?? {
      ...(mine === undefined ? {} : { text: ours }),
      local: new Map([...local].filter(([name]) => kept(name))),
      lineage: new Map([...lineage].filter(([name]) => kept(name))),
    };
    jobs.push({ path, ours, tree, hash: local.get(path), ...(held ? { now: treeOf(input.local) } : {}), rounds, views: seen.map((one) => one.view), pending });
  }
  return jobs;
}

/**
 * まだ選んでいない話のうち、どれを選んでも同じ話のまま（字を直しただけ）の物を除く。
 * 除かないと、同じ行を両方で直しただけで、公開した話の番号が外れる
 */
async function mayBecomeOther<P>(
  job: DrivePostingJob<P>,
  settled: StoryTree,
  unsettled: ReadonlySet<string>,
  read: (hash: string) => Promise<string>
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const path of [...unsettled].map((one) => one.normalize("NFC"))) {
    for (const { base, theirs } of job.views) {
      const sides = [theirs, job.tree, settled].filter((side) => side.has(path));
      const stayed = await Promise.all(sides.map((other) => storyStayer({ base, other, read })(path)));
      if (theirs.get(path) !== settled.get(path) && stayed.includes(false)) out.add(path);
    }
  }
  return out;
}

/**
 * 話を受け取り終えたあとの記録。決められなければ undefined。
 *
 * 相手が2台以上なら、1台ずつ順に合わせる。1台目と合わせた記録は、受け取り終えた並びの名前になっている
 *
 * @param merged 受け取り終えた、手元の今の並び
 * @param unsettled 作者がまだ選んでいない・受け取れなかった話。あとで別の話の文が入りうるので、
 *   その名前の印は、どの話の物とも決めない
 * @param now 受け取りの間に書き換わっていた、いまの記録
 */
export async function settleDrivePosting<P>(
  job: DrivePostingJob<P>,
  merged: ReadonlyMap<string, string>,
  unsettled: ReadonlySet<string>,
  contents: DriveContents,
  now?: string
): Promise<string | undefined> {
  // 続きを待つ間の作者の直しを、前の並びの名前の記録へ当ててから合わせる
  const resumed = job.now && now !== undefined ? resumePosting(job.ours, now) : undefined;
  if (job.now && now !== undefined && !resumed) return undefined;
  let [text, tree] = [resumed?.ours ?? job.ours, job.tree];
  const doubts = new Set<unknown>();
  const settled = treeOf(merged);
  const waiting = await mayBecomeOther(job, settled, unsettled, contents.story);
  const alone = { texts: { path: job.path, base: text, theirs: text }, trees: { base: job.tree, theirs: job.tree } };
  for (const [index, { texts, trees }] of (job.rounds.length > 0 ? job.rounds : [alone]).entries()) {
    // 途中で付いた印は、1台目との回で入る。もう一度渡すと、そこで外した番号が「あとから届いた番号」に見える
    const late = index === 0 ? (resumed?.added ?? now) : undefined;
    const next = await mergePostingLedgers(
      { ...texts, ours: text, ...(late === undefined ? {} : { now: late }) },
      { ...trees, ours: tree, merged: settled, read: contents.story, unsettled: waiting, ...(job.now ? { now: job.now } : {}) },
      { keepOurRest: true, doubts }
    );
    if (next === undefined) return undefined;
    [text, tree] = [next, settled];
  }
  return text;
}
