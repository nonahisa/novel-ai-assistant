import { DRIVE_DELETED, localDriveLineage, type DriveLineage, type DriveManifest } from "./driveSyncPlan";
import type { DriveSyncRecord } from "./driveSyncRecord";
import { hashBytes } from "./hash";
import {
  canMergePosting,
  EMPTY_POSTING_TEXT,
  mergePostingLedgers,
  needsStoryMerge,
  type PostingTexts,
  type PostingTrees,
} from "./postingLedgerMerge";
import { isPostingLedgerPath } from "./postingStoryShift";
import { isSettingsJsonPath } from "./settingsConflictRule";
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
 * その中身が共通の祖先になって差し込みの跡が見えなくなるので、**話を受け取るのと同じ回に決め切る**
 */
export interface DrivePostingPeer {
  manifest: DriveManifest;
}

interface Round<P> {
  peer: P;
  texts: Omit<PostingTexts, "ours">;
  trees: Pick<PostingTrees, "base" | "theirs">;
}

export interface DrivePostingJob<P> {
  path: string;
  /** 手元の記録。無ければ、まだ何も記録していない */
  ours: string;
  tree: ReadonlyMap<string, string>;
  rounds: Round<P>[];
}

const isStoryPath = (path: string): boolean => /\.(txt|md)$/i.test(path);
const utf8 = (bytes: Uint8Array): string => new TextDecoder("utf-8").decode(bytes);

/** 両方の系譜に在る、いちばん新しい中身。「新しい」は、どちらの頭からも近いこと（どの台でも同じ物を選ぶ） */
function sharedContent(a: DriveLineage | undefined, b: DriveLineage | undefined): string | undefined {
  if (!a || !b) return undefined;
  const [mine, other] = [[a.hash, ...a.ancestors], [b.hash, ...b.ancestors]];
  return mine
    .filter((hash) => other.includes(hash))
    .map((hash) => ({ hash, far: Math.max(mine.indexOf(hash), other.indexOf(hash)) }))
    .sort((x, y) => x.far - y.far || (x.hash < y.hash ? -1 : 1))[0]?.hash;
}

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
  const { local, peers, contents, record } = input;
  const mineOf = (path: string): DriveLineage | undefined => localDriveLineage(record.lineage.get(path), local.get(path));
  const ledgers = new Set([...local.keys(), ...peers.flatMap((peer) => [...peer.manifest.files.keys()])]);
  const tree = treeOf(local);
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
    const mine = mineOf(path);
    // どちらかで記録のファイルごと消した回は、今までの決まりのまま
    if (mine?.hash === DRIVE_DELETED) continue;
    const rounds: (Round<P> & { crossed: boolean })[] = [];
    let ours: string | undefined;
    let usable = true;
    for (const peer of peers) {
      const other = peer.manifest.files.get(path);
      if (other?.hash === DRIVE_DELETED || mine?.hash === other?.hash) continue;
      const shared = sharedContent(mine, other);
      ours = mine === undefined ? EMPTY_POSTING_TEXT : await textOf(peer, path, mine.hash);
      const theirs = other === undefined ? EMPTY_POSTING_TEXT : await textOf(peer, path, other.hash);
      const base = shared === undefined || shared === DRIVE_DELETED ? undefined : await textOf(peer, path, shared);
      // 分かれる前の記録が残っていない（両方が変え、前の中身がどこにも無い）。今までどおり訊く
      if (ours === undefined || theirs === undefined || (shared !== undefined && shared !== DRIVE_DELETED && base === undefined)) {
        usable = false;
        break;
      }
      const names = new Set([...local.keys(), ...peer.manifest.files.keys()]);
      const trees = {
        base: treeOf([...names].map((name) => [name, sharedContent(mineOf(name), peer.manifest.files.get(name))])),
        theirs: treeOf([...peer.manifest.files].map(([name, lineage]) => [name, lineage.hash])),
      };
      const texts = { path, ...(base === undefined ? {} : { base }), theirs };
      if (!canMergePosting({ ...texts, ours })) {
        usable = false;
        break;
      }
      const crossed = needsStoryMerge({ ...texts, ours }, { ...trees, ours: tree });
      // もう1台の記録が古いだけなら、合わせる物が無い
      if (crossed || shared !== other?.hash) rounds.push({ peer, texts, trees, crossed });
    }
    if (!usable || ours === undefined || !rounds.some((round) => round.crossed)) continue;
    for (const { peer } of rounds) {
      for (const [name, lineage] of peer.manifest.files) {
        if (lineage.hash === DRIVE_DELETED || !isStoryPath(name) || contents.has(lineage.hash)) continue;
        const bytes = await input.fetch(peer, name, lineage.hash);
        if (bytes) contents.add(lineage.hash, bytes);
      }
    }
    jobs.push({ path, ours, tree, rounds });
  }
  return jobs;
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
  let [text, tree] = [job.ours, job.tree];
  const settled = treeOf(merged);
  const waiting = new Set([...unsettled].map((path) => path.normalize("NFC")));
  for (const { texts, trees } of job.rounds) {
    const next = await mergePostingLedgers(
      { ...texts, ours: text, ...(now === undefined ? {} : { now }) },
      { ...trees, ours: tree, merged: settled, read: contents.story, unsettled: waiting }
    );
    if (next === undefined) return undefined;
    [text, tree] = [next, settled];
  }
  return text;
}
