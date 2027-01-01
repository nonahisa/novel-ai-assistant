import { isRecord } from "./isRecord";
import { parseRecord, sameValue, timeOf } from "./jsonCompare";
import { detectJsonFileFormat, formatJsonForFile } from "./jsonFileFormat";
import type { KeyedListDecision } from "./keyedListMerge";
import { parseManuscriptFace } from "./manuscriptFace";

/**
 * 2台が別々に書き換えた作品の設定（`.aiwriter/config.json`）を、欄ごとに合わせる（設計書5.5.18）。
 * **純粋関数だけ。**
 *
 * 前は「自動で書かれるもの」に数えていて、ぶつかると訊かずにこの端末の側だけを残していた。作品の設定が
 * 作品名と置き場だけだったころの決まりで、いまは告知のハッシュタグ・シリーズ・種類・名前の系統・メモの印と、
 * **作者が決めた値が入っている**（2026-12-24）。
 *
 * 片側だけが変えた欄はその側を採り、両側が違う値に変えた欄は作者に訊く。機械が書く欄だけは
 * （`MACHINE_FIELDS`）、訊いても作者に選ぶ手がかりが無いので決めておく。
 */

/** 欄の中をもう一段、欄ごとに見るもの。中の欄は別々に決めるので、まとめて1つと見ると訊かなくてよい所で訊く */
const NESTED_FIELDS: ReadonlySet<string> = new Set(["announce", "series"]);

/**
 * 機械が書く欄と、両側で違うときの決め方（この端末の側・もう1台の側 → 残す値）。**訊かない。**
 * 欄ごとの時刻は無いので、「新しいほう」は言えない。
 *
 * - `workUid`（Rittoku IME とドライブが作品を見分ける番号）：もう1台の側。先に GitHub かドライブへ届いて
 *   いるので、ほかの機械がもうそれで見分けている
 * - `createdAt`：古いほう（作った日時なので）。読めなければこの端末の側
 * - `pdfExport`（［PDF出力］で前回選んだ紙と範囲）：この端末の側。書き出すたびに製品が書く控えで、作品の
 *   中身ではない。訊くと、2台で書き出すたびに同期が止まる
 */
const MACHINE_FIELDS: ReadonlyMap<string, (ours: unknown, theirs: unknown) => unknown> = new Map([
  ["workUid", (_ours: unknown, theirs: unknown) => theirs],
  ["pdfExport", (ours: unknown) => ours],
  [
    "createdAt",
    (ours: unknown, theirs: unknown) => {
      const [oursAt, theirsAt] = [timeOf(ours), timeOf(theirs)];
      return oursAt !== undefined && theirsAt !== undefined && theirsAt < oursAt ? theirs : ours;
    },
  ],
]);

/** 作者に見せる欄の呼び名。無い欄は、欄の名前のまま言う */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  workTitle: "作品名",
  manuscriptDir: "本文の保存先",
  settingsDir: "設定の保存先",
  announce: "告知の設定",
  series: "シリーズのつながり",
  kind: "作品の種類",
  nameOrigin: "名前の系統",
  pdfExport: "PDF出力の前回の設定",
  memoMarkers: "メモの印",
  noteArticles: "note の記事",
  manuscriptFace: "原稿を開く画面",
};

/** 作品の設定か（git が返す道。区切りは `/` でも円記号でもよい） */
export function isWorkConfigPath(filePath: string): boolean {
  return /(^|\/)\.aiwriter\/config\.json$/.test(
    filePath.split(String.fromCharCode(92)).join("/")
  );
}

export function decideWorkConfig(input: {
  base?: string;
  baseUnreadable?: boolean;
  ours: string;
  theirs: string;
}): KeyedListDecision {
  const ours = parseRecord(input.ours);
  const theirs = parseRecord(input.theirs);
  if (!ours || !theirs) {
    return { side: "conflict", reason: "作品の設定をJSONとして読み込めないため、合わせられません" };
  }
  if (sameValue(ours, theirs)) {
    return { side: "ours", reason: "作品の設定は、両方とも同じ内容です" };
  }
  if (!sameValue(ours.schemaVersion, theirs.schemaVersion)) {
    // 新しい形で書かれた側の欄を、古い形へ混ぜない
    return { side: "conflict", reason: "作品の設定の形の番号が両方で違います" };
  }
  const base = input.base === undefined ? undefined : parseRecord(input.base);
  if (input.baseUnreadable === true || (input.base !== undefined && !base)) {
    return {
      side: "conflict",
      reason: "分かれる前の作品の設定を読み込めないため、どちらが変えた欄かを決められません",
    };
  }

  const merged = withManuscriptFace(mergeConfigFields(base ?? {}, ours, theirs), base ?? {}, ours, theirs);
  if (merged.conflicts.length > 0) {
    const labels = merged.conflicts.map((key) => FIELD_LABELS[key] ?? key);
    return {
      side: "conflict",
      reason: `作品の設定の${labels.join("・")}が両方で違います`,
      // 画面に出す呼び名。英字の欄の名前は出さない
      fields: [...new Set(merged.conflicts.map((key) => FIELD_LABELS[key] ?? "そのほかの欄"))],
    };
  }
  if (sameValue(merged.value, ours)) {
    return { side: "ours", reason: "作品の設定を欄ごとに合わせると、この端末の側と同じになります" };
  }
  if (sameValue(merged.value, theirs)) {
    return { side: "theirs", reason: "作品の設定を欄ごとに合わせると、別の環境の側と同じになります" };
  }
  return {
    side: "merged",
    text: formatJsonForFile(
      merged.value,
      detectJsonFileFormat(new TextEncoder().encode(input.ours))
    ),
    reason: "作品の設定を、両方の変更とも合わせました",
  };
}

/** 開く画面を決める2つの欄。別々に合わせると「縦書を選んだのに note で開く」になるので、1組で決める */
const FACE_FIELDS = ["manuscriptFace", "noteArticles"] as const;

/**
 * 原稿を開く画面（設計書6.25.5）を合わせる。**訊かない**——画面の向きのために同期を止めない（選び直しも1回で済む）。
 *
 * - 片側だけが選んだ：その側
 * - 両側が違う画面を選んだ：選んだ時刻の新しいほう。時刻を読めない・同じなら、もう1台の側
 * - 前の欄 `noteArticles` は、勝った側に付いて行く
 *
 * どちらの側にも画面の記録が無い間（前のバージョンどうし）は、欄ごとの決まりのまま
 */
function withManuscriptFace(
  merged: { value: Record<string, unknown>; conflicts: string[] },
  base: Record<string, unknown>,
  ours: Record<string, unknown>,
  theirs: Record<string, unknown>
): { value: Record<string, unknown>; conflicts: string[] } {
  const ourChoice = parseManuscriptFace(ours.manuscriptFace);
  const theirChoice = parseManuscriptFace(theirs.manuscriptFace);
  // 知らない画面（新しいバージョンが足したもの）は、意味を知らないので欄ごとの決まりに任せる
  const unknown = (side: Record<string, unknown>, choice: unknown): boolean =>
    side.manuscriptFace !== undefined && choice === undefined;
  if ((!ourChoice && !theirChoice) || unknown(ours, ourChoice) || unknown(theirs, theirChoice)) return merged;

  const winner = pickFaceSide(
    { side: ours, at: timeOf(ourChoice?.chosenAt), chosen: ourChoice !== undefined },
    { side: theirs, at: timeOf(theirChoice?.chosenAt), chosen: theirChoice !== undefined },
    base
  );
  // 画面の記録が同じなら、違いは前のバージョンのパソコンが変えた noteArticles だけ。欄ごとの決まりで足りる
  if (!winner) return merged;
  const value = { ...merged.value };
  for (const key of FACE_FIELDS) {
    if (winner[key] === undefined) delete value[key];
    else value[key] = winner[key];
  }
  return { value, conflicts: merged.conflicts.filter((key) => !(FACE_FIELDS as readonly string[]).includes(key)) };
}

interface FaceSide {
  side: Record<string, unknown>;
  at: number | undefined;
  chosen: boolean;
}

/** 勝った側。画面の記録が両側で同じなら undefined */
function pickFaceSide(ours: FaceSide, theirs: FaceSide, base: Record<string, unknown>): Record<string, unknown> | undefined {
  const same = (left: Record<string, unknown>, right: Record<string, unknown>): boolean =>
    sameValue(left.manuscriptFace, right.manuscriptFace);
  if (same(ours.side, theirs.side)) {
    // 画面の記録が同じなら、違うのは前のバージョンのパソコンが変えた noteArticles だけ。画面のことでは訊かない
    return bothChanged("noteArticles", base, ours.side, theirs.side) ? theirs.side : undefined;
  }
  if (same(base, ours.side)) return theirs.side;
  if (same(base, theirs.side)) return ours.side;
  // 片側が［元に戻す］で記録を消し、もう片側が選んだなら、選んだ側
  if (ours.chosen !== theirs.chosen) return ours.chosen ? ours.side : theirs.side;
  return ours.at !== undefined && theirs.at !== undefined && ours.at > theirs.at ? ours.side : theirs.side;
}

function bothChanged(
  key: string,
  base: Record<string, unknown>,
  ours: Record<string, unknown>,
  theirs: Record<string, unknown>
): boolean {
  return !sameValue(ours[key], theirs[key]) && !sameValue(base[key], ours[key]) && !sameValue(base[key], theirs[key]);
}

/**
 * 空の形を「欄が無い」と同じに読む欄（読む側の `parseWorkConfig` で確かめてある）。中の欄もここに並べる。
 * 片側が欄を作っただけ（ハッシュタグ無しでURLだけ入れた）を、変えたと数えない。**ここに無い欄は、空の形も
 * 値とみなす**——この製品の知らない欄で空に意味があると、消した・付けたが知らせなく戻る（2026-12-24）
 */
const EMPTY_IS_NONE: ReadonlySet<string> = new Set([
  ...["announce", "hashtags", "workUrl"],
  ...["series", "name", "related"],
  ...["kind", "nameOrigin", "pdfExport", "workUid", "createdAt"],
]);

function isNone(key: string, value: unknown): boolean {
  if (value === undefined || value === null) return true;
  return EMPTY_IS_NONE.has(key) && (value === "" || (Array.isArray(value) && value.length === 0));
}

function sameField(key: string, left: unknown, right: unknown): boolean {
  return (isNone(key, left) && isNone(key, right)) || sameValue(left, right);
}

/**
 * @param parent 中の欄を見ているときの、外側の欄（作者に言う名前はこちら）
 */
function mergeConfigFields(
  base: Record<string, unknown>,
  ours: Record<string, unknown>,
  theirs: Record<string, unknown>,
  parent?: string
): { value: Record<string, unknown>; conflicts: string[] } {
  const value: Record<string, unknown> = {};
  const conflicts: string[] = [];
  for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    const b = base[key];
    const o = ours[key];
    const t = theirs[key];
    const machine = parent === undefined ? MACHINE_FIELDS.get(key) : undefined;
    let picked: unknown;
    if (sameField(key, o, t)) picked = o ?? t;
    else if (sameField(key, b, t)) picked = o;
    else if (sameField(key, b, o)) picked = t;
    else if (parent === undefined && NESTED_FIELDS.has(key) && isRecord(o) && isRecord(t)) {
      const inner = mergeConfigFields(isRecord(b) ? b : {}, o, t, key);
      if (inner.conflicts.length > 0) conflicts.push(key);
      picked = inner.value;
    } else if (machine && !isNone(key, o) && !isNone(key, t)) picked = machine(o, t);
    else conflicts.push(key);
    // 片側で消した欄は、消えたままにする
    if (picked !== undefined) value[key] = picked;
  }
  return { value, conflicts };
}
