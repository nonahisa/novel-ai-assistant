import { realpath } from "node:fs/promises";
import * as path from "./pathText";
import { forgetPlaceAlias, isTextuallyInside, rememberPlaceAlias } from "./placeAlias";

const sameText = (a: string, b: string): boolean =>
  path.folderKeyForComparison(a) === path.folderKeyForComparison(b);

/** 1つのフォルダーに待つ上限。つながっていないネットワークドライブで、同期を待たせない */
export const REAL_PLACE_WAIT_MS = 1_000;

/** 上限を過ぎても答えが来ていないフォルダー。答えが来るまで、同じことを重ねて訊かない */
const unanswered = new Set<string>();

type RealPathReader = (folder: string) => Promise<string>;

/**
 * 登録の道のうち、どの根の中にも文字の上で見えないものの、本当の場所を覚える（`placeAlias.ts`）。
 *
 * 文字で合う道では、ディスクに訊かない。上限までに答えが来なければ何も覚えない
 * ——今までの比べ方のまま進み、同期は止めない。
 */
export async function learnRealPlaces(
  roots: readonly string[],
  folders: readonly string[],
  options: { read?: RealPathReader; waitMs?: number } = {}
): Promise<void> {
  if (roots.length === 0) return;
  const unseen = folders.filter((folder) => !roots.some((root) => isTextuallyInside(root, folder)));
  await Promise.all(unseen.map((folder) => learnWithin(folder, options)));
}

async function learnWithin(
  folder: string,
  { read = realpath, waitMs = REAL_PLACE_WAIT_MS }: { read?: RealPathReader; waitMs?: number }
): Promise<void> {
  const key = path.folderKeyForComparison(folder);
  if (unanswered.has(key)) return;
  unanswered.add(key);
  // 遅れて届いた答えも覚える（次の同期から効く）
  const asking = learn(folder, read).finally(() => unanswered.delete(key));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  await Promise.race([asking, limit]);
  clearTimeout(timer);
}

async function learn(folder: string, read: RealPathReader): Promise<void> {
  const realOf = (one: string): Promise<string | undefined> => read(one).catch(() => undefined);
  // フォルダーが無い作品（外した・移した）は、在る親までさかのぼって訊く
  let from = folder;
  let found = await realOf(from);
  while (found === undefined) {
    const parent = path.dirname(from);
    if (sameText(parent, from)) return;
    from = parent;
    found = await realOf(from);
  }
  let to: string = found;
  if (sameText(from, to)) {
    forgetPlaceAlias(folder);
    return;
  }
  /*
    同じ名前が続くあいだ、親へ広げて覚える（となりの作品も読み替えられるように）。
    **親も本当に対応しているときだけ**——作品だけがリンクのとき、となりの無関係な
    フォルダーまで置き場の中と読まない
  */
  while (path.basename(from).toLowerCase() === path.basename(to).toLowerCase()) {
    const parent: string = path.dirname(from);
    const realParent: string = path.dirname(to);
    if (sameText(parent, from) || sameText(realParent, to) || sameText(parent, realParent)) break;
    const real = await realOf(parent);
    if (real === undefined || !sameText(real, realParent)) break;
    from = parent;
    to = realParent;
  }
  rememberPlaceAlias(from, to);
}
