import { backupEpisodesOf, localEpisodeBodies } from "./backupMerge";
import {
  describeMatchBy,
  type BackupIdentity,
  type BackupMatch,
} from "./backupMatch";
import { BODY_SIMILARITY_MIN_CHARS } from "./bodyCompare";
import type { WorkZipInspection } from "./workZip";

/**
 * 本文の一致率で、同じ作品の候補を足す（設計書6.100「照合（同じ作品か）」。
 * 作者の指示 2026-09-19、作者の答え 2026-12-06「要る」）。
 *
 * カクヨムとアルファポリスのバックアップには作品IDが無く、題しか比べられない。
 * 題を変えて出し直した作品は題では当たらないので、**本文が近い作品も候補に
 * 並べる**。比べる部品は `bodyCompare.ts` の `bodySimilarity`（写しを作らない）。
 *
 * ## 決まり
 *
 * - **候補に足すだけで、当てない。** 本文だけで当たった作品は1件でも必ず
 *   選ばせる（`ambiguous`）。題の似た別の作品（「〜別視点バージョン〜」）や
 *   書き出しだけ同じ別の作品も上位に紛れうるので、作者が題と一致率を見て決める
 * - **IDで当たったら本文は見ない**（`needsBodyMatch`）。IDは作品ごとに1つなので
 *   それより強い手がかりは無く、全作品の本文を読む手間だけが増える
 * - **台帳にこのサイトの別の作品IDがある作品は、題が違っても本文が近くても候補に
 *   入れない**（`hasDifferentSiteId`。同じ書き出しで別の作品を出していることがある。
 *   IDのほうが確か）
 * - **閾値は低め**（推敲ぶんのずれが常に乗るため）。数と測り方は下の定数
 *
 * ## 比べる範囲（処理量）
 *
 * 全作品の全文は比べない。**両側とも頭から `BODY_MATCH_MAX_CHARS` 字まで、
 * 多くても `BODY_MATCH_MAX_EPISODES` 話まで**。同じ作品かどうかは頭の数話で
 * 十分に分かり（作り物の台では、頭の2話だけでも推敲した同じ作品は 0.88 以上）、
 * 比べる計算は作品ごとに一定で済む（話の順を決める走査は呼ぶ側が持ち、
 * 作品ごとに全ファイルを一括で読む。ここで解くのは頭の話だけ）。
 *
 * VS Code API には依存しない（原稿を読むのは呼ぶ側）。
 */

/**
 * 候補に足す一致率の下限（0〜1）。
 *
 * 作り物の台（`test/unit/core/backupBodyMatch.test.ts`。互いに別の8作品）で
 * 測った値（2026-12-08、連続4字の Dice 係数、頭から6,000字）：
 * - 別の作品どうしの最大：0.083
 * - 推敲した同じ作品の最小：0.475（片方に最初の話が無い形。言い回しの差し替え・
 *   行の足し引き・話の数の違い・ルビの記法の違いはどれもこれより高い）
 * - 書き出しの800字だけ同じ別の作品：0.288
 *
 * 0.2 は、別の作品の最大の2倍より上で、推敲した同じ作品の最小よりずっと下に
 * 置いた。書き出しだけ同じ別の作品は超えうるが、候補に並べて一致率を見せれば
 * 作者が見分けられる（推敲した同じ作品よりはっきり低い）。
 */
export const BODY_MATCH_THRESHOLD = 0.2;

/** 比べる本文の字数の上限（空白を除く。両側とも頭から） */
export const BODY_MATCH_MAX_CHARS = 6000;

/** 比べる話の数の上限（1話が短い作品で、ファイルを読みすぎないため） */
export const BODY_MATCH_MAX_EPISODES = 10;

/** 本文で足す候補の数の上限（多すぎると選ぶ意味が無くなる） */
export const BODY_MATCH_MAX_CANDIDATES = 5;

/** 1作品ぶんの本文の一致率 */
export interface BodyMatch {
  readonly workId: string;
  /** 0〜1 */
  readonly ratio: number;
}

/**
 * 話の本文を頭から並べ、上限の字数・話数で切る（比べる材料）。
 */
export function bodyHeadForMatch(bodies: readonly string[]): string {
  const pieces: string[] = [];
  let remaining = BODY_MATCH_MAX_CHARS;
  for (const body of bodies.slice(0, BODY_MATCH_MAX_EPISODES)) {
    if (remaining <= 0) break;
    const chars = Array.from(body);
    let end = 0;
    for (; end < chars.length && remaining > 0; end++) {
      if (!/\s/u.test(chars[end])) remaining--;
    }
    pieces.push(chars.slice(0, end).join(""));
  }
  return pieces.join("\n");
}

/** 比べる材料が上限まで揃ったか（手元の話をこれ以上読まなくてよいか） */
export function bodyHeadIsFull(head: string, episodesRead: number): boolean {
  return (
    episodesRead >= BODY_MATCH_MAX_EPISODES ||
    head.replace(/\s+/gu, "").length >= BODY_MATCH_MAX_CHARS
  );
}

/** バックアップの頭の本文（見出し・前書き・リアクションを外した本文） */
export function backupBodyHead(inspection: WorkZipInspection): string {
  return bodyHeadForMatch(backupEpisodesOf(inspection).map((episode) => episode.body));
}

/**
 * 手元の原稿の頭の本文。**バックアップと同じ読み方**（`localEpisodeBodies`）を通し、
 * 競合マーカーのあるファイルと読めなかったファイルは入れない。
 *
 * @param files 本文のファイルを話の順に並べたもの（読めなければ text は null）
 */
export function localBodyHead(files: readonly { readonly text: string | null }[]): string {
  return bodyHeadForMatch(
    localEpisodeBodies(
      files.map((file, index) => ({
        relPath: String(index),
        manuscriptName: String(index),
        text: file.text,
      }))
    )
  );
}

/** 本文が短すぎて比べられないか（呼ぶ側が全作品を読む前に止めるため） */
export function isTooShortForBodyMatch(head: string): boolean {
  return head.replace(/\s+/gu, "").length < BODY_SIMILARITY_MIN_CHARS;
}

/** 本文の一致率を測る要があるか。**IDで当たったら測らない** */
export function needsBodyMatch(match: BackupMatch): boolean {
  if (match.kind === "matched") return match.by !== "id";
  if (match.kind === "ambiguous") return match.by !== "id";
  return true;
}

/**
 * 照合の結果に、本文の一致率の手がかりを足す。**書かない・訊かない**（純粋な判断だけ）。
 *
 * - 当たりなし → 閾値を超えた作品があれば、それだけを候補にして選ばせる（`by: "body"`）
 * - 題で1つに当たった → 本文で別の作品も近ければ両方を候補にして選ばせる。
 *   当たった作品だけなら当たりのまま、一致率を添える
 * - 候補が既にある → 後ろへ、一致率の高い順に足す
 *
 * @param ratios 測れた作品の一致率（測れなかった作品は入れない）
 * @param excludedWorkIds 台帳にこのサイトの別の作品IDがある作品（`hasDifferentSiteId`）。
 *   `differentId` は題で当たった作品しか持たないので、題の違う作品はここで外す
 */
export function addBodyMatches(
  match: BackupMatch,
  ratios: readonly BodyMatch[],
  excludedWorkIds: readonly string[] = []
): BackupMatch {
  if (!needsBodyMatch(match)) return match;

  const excluded = new Set([
    ...match.differentId.map((entry) => entry.workId),
    ...excludedWorkIds,
  ]);
  const usable = ratios.filter((entry) => !excluded.has(entry.workId));
  const ratioOf = new Map(usable.map((entry) => [entry.workId, entry.ratio]));
  const hits = usable
    .filter((entry) => entry.ratio >= BODY_MATCH_THRESHOLD)
    .sort((a, b) => b.ratio - a.ratio)
    .map((entry) => entry.workId);
  const ratiosFor = (ids: readonly string[]): Record<string, number> => {
    const picked: Record<string, number> = {};
    for (const id of ids) {
      const value = ratioOf.get(id);
      if (value !== undefined) picked[id] = value;
    }
    return picked;
  };

  if (match.kind === "matched") {
    const others = hits
      .filter((id) => id !== match.workId)
      .slice(0, BODY_MATCH_MAX_CANDIDATES);
    if (others.length === 0) {
      return { ...match, bodyRatios: ratiosFor([match.workId]) };
    }
    const workIds = [match.workId, ...others];
    return {
      kind: "ambiguous",
      by: match.by,
      workIds,
      differentId: match.differentId,
      addedByBody: others,
      bodyRatios: ratiosFor(workIds),
    };
  }

  if (match.kind === "ambiguous") {
    const others = hits
      .filter((id) => !match.workIds.includes(id))
      .slice(0, BODY_MATCH_MAX_CANDIDATES);
    const workIds = [...match.workIds, ...others];
    return {
      ...match,
      workIds,
      ...(others.length > 0 ? { addedByBody: others } : {}),
      bodyRatios: ratiosFor(workIds),
    };
  }

  const top = hits.slice(0, BODY_MATCH_MAX_CANDIDATES);
  if (top.length === 0) return match;
  return {
    kind: "ambiguous",
    by: "body",
    workIds: top,
    differentId: match.differentId,
    addedByBody: top,
    bodyRatios: ratiosFor(top),
  };
}

/** 作者に見せる一致率（「本文の一致 82%」） */
export function describeBodyRatio(ratio: number): string {
  return `本文の一致 ${Math.round(ratio * 100)}%`;
}

const NO_IDENTITY: BackupIdentity = { site: null, workId: null, title: "" };

/**
 * 候補1つに添える理由（「題の一部が一致・本文の一致 82%」）。言えることが無ければ undefined。
 *
 * **題の理由と一致率の両方を並べる。** 題の似た別の作品が本文でも上位に来たとき、
 * 作者は両方を見て見分ける。
 */
export function describeCandidate(
  match: BackupMatch,
  workId: string,
  identity: BackupIdentity = NO_IDENTITY
): string | undefined {
  const parts: string[] = [];
  if (match.kind === "matched" && match.workId === workId) {
    parts.push(describeMatchBy(match.by, identity));
  }
  if (
    match.kind === "ambiguous" &&
    match.by !== "body" &&
    match.workIds.includes(workId) &&
    !(match.addedByBody ?? []).includes(workId)
  ) {
    parts.push(describeMatchBy(match.by, identity));
  }
  const ratio =
    match.kind === "none" ? undefined : match.bodyRatios?.[workId];
  if (ratio !== undefined) parts.push(describeBodyRatio(ratio));
  return parts.length > 0 ? parts.join("・") : undefined;
}

/**
 * 候補が並ぶときの見出しに添える理由（「題の一部が一致・本文が近い」）。
 */
export function describeAmbiguousReason(
  match: Extract<BackupMatch, { kind: "ambiguous" }>,
  identity: BackupIdentity
): string {
  const reason = describeMatchBy(match.by, identity);
  return match.by !== "body" && (match.addedByBody ?? []).length > 0
    ? `${reason}・${describeMatchBy("body", identity)}`
    : reason;
}
