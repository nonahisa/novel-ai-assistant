import type { Character } from "../models/character";
import type { FactModality, StoryFact } from "../models/storyFact";
import type {
  CandidateConfidence,
  CandidateType,
  ContradictionCandidate,
} from "./contradictionMatch";
import { formatRelativeTime } from "./relativeTime";
import {
  STORY_FACT_EXTRACT_VERSION,
  type KnownCharacterEntry,
} from "../prompts/storyFactExtract";

/**
 * 矛盾検知の新しい道（設計書6.88）の第4段——**機械が挙げた候補を、
 * 既存の1件ずつの検証（6.10.5）へ渡せる形に写す**ところ。
 *
 * ここに置いてあるのは、AIもファイルも触らない純粋な部分だけである。
 * 写し方と報告の文は**実データで何度も直すことになる**（P-12 の実測が
 * そうだった）ので、features の中に閉じ込めると外から一度も測れない。
 *
 * VS Code APIに依存しない。
 */

/**
 * 提案パネルに出すときの分類名（タブ）。
 *
 * **P-12 の「矛盾」とは別のタブに出す。** 作者の裁定で両方を
 * しばらく並行させる（6.88.9）ので、同じタブへ混ぜると
 * どちらの道が何を見つけたのかを見比べられない。
 */
export const FACT_CONTRADICTION_CATEGORY = "矛盾（事実の照合）";

/**
 * 事実の抽出（P-37）のキャッシュの鍵。
 *
 * **既知の topic の一覧は入れない。** topic はチャンクを処理するたびに
 * 増えるので、鍵へ混ぜると2回目以降は毎回ぜんぶ再送になり、
 * キャッシュがまったく効かなくなる。topic は「同じ事柄に同じ語を
 * 付けさせる」ための助けであって、答えの正しさを決めるものではない。
 */
export function factExtractCacheKey(input: {
  providerId: string;
  model: string;
}): {
  feature: string;
  promptVersion: string;
  providerId: string;
  model: string;
} {
  return {
    feature: "story_fact_extract",
    promptVersion: STORY_FACT_EXTRACT_VERSION,
    providerId: input.providerId,
    model: input.model,
  };
}

/**
 * 設定資料から組んだ事実か（`core/factsFromRecords.ts` が作るもの）。
 *
 * id の形が `fact:<人物id>:<項目>:<連番>` なので、本文から抜いた
 * `fact:<話数>:<行>:<連番>` とは先頭で見分けられる。**本文の行が無い**
 * （`lineRange` が `[0, 0]`）ので、引用も前後の文脈も出せない。
 */
export function isRecordFact(fact: StoryFact): boolean {
  return /^fact:char_/u.test(fact.id);
}

/** どう書かれていたか。台詞と地の文を同じ強さで見せない（6.88.3） */
const MODALITY_LABELS: Record<FactModality, string> = {
  narration: "地の文",
  dialogue: "台詞",
  thought: "心の声",
  rumor: "伝聞",
  lie_suspect: "嘘の疑い",
};

/** 確信度を、作者が読む言葉にする */
const CONFIDENCE_LABELS: Record<CandidateConfidence, string> = {
  high: "高",
  medium: "中",
  low: "低",
};

/** 値の無い事実（死亡イベントなど）は、項目名だけで示す */
function valueLabel(fact: StoryFact): string {
  return fact.value.trim().length === 0
    ? fact.predicate
    : `${fact.predicate}＝${fact.value}`;
}

/**
 * 候補の片側を、作者が読む1行にする。
 *
 * **設定資料から組んだ側は、本文の場所を名乗らせない。** 資料の事実は
 * 話の先頭（0行目）に置いてあるだけで、そこに本文があるわけではない。
 * 「第3話 0行目」と書くと、作者はありもしない行を見に行く。
 */
export function describeFactSide(
  fact: StoryFact,
  /** 体と心の照合で、心の側へ付け替えた事実（6.88.14、作者の判断⑥）。印を添える */
  reassigned?: ReadonlyMap<string, MindReassignment>
): string {
  if (isRecordFact(fact)) return `設定資料では『${valueLabel(fact)}』`;
  const place =
    fact.chapter !== null
      ? `第${fact.chapter}話 ${fact.lineRange[0]}行目`
      : `${fact.lineRange[0]}行目`;
  const time = fact.storyTime ? `・${formatRelativeTime(fact.storyTime)}` : "";
  const moved = reassigned?.get(fact.id);
  const mark = moved ? `（${describeMindReassignment(moved)}）` : "";
  return `${place}・${MODALITY_LABELS[fact.modality]}${time}：${valueLabel(fact)}${mark}`;
}

/**
 * 体と心の照合で、体の持ち主の名で抜かれた心の項目（一人称・口調・性格）を、
 * その場面で体を動かしていた心の側の人物へ付け替えたことの印（作者の判断⑥）。
 *
 * **事実そのものに欄は足さない**（6.88.3 の形を保つ）。付け替えは照合のための写しの
 * 上だけで、作者の人物の記録には書かない
 */
export interface MindReassignment {
  /** 体の持ち主（事実がもともと付いていた人物）の id と名前 */
  bodyId: string;
  bodyName: string;
  /** 付け替えた先（その場面の心）の id と名前 */
  mindId: string;
  mindName: string;
}

/** 付け替えの印を、作者が読む1句にする */
export function describeMindReassignment(moved: MindReassignment): string {
  return `${moved.bodyName}の体で${moved.mindName}の心が話している場面なので、${moved.mindName}の事実として照合`;
}

/** 検証（P-12b）へ渡す「指摘」の形。既存の `AcceptedContradiction` と同じ並び */
export interface FactVerifyIssue {
  /** 観点。**候補の型をそのまま渡す**（6.88.2の型で数えたいため） */
  category: string;
  excerpt: string;
  settingSays: string;
  textSays: string;
  note: string;
}

/**
 * 機械が挙げた候補を、1件ずつの検証（6.10.5）が読める形へ写す。
 *
 * **前側を `settingSays`、後側を `textSays` に置く。** 検証のプロンプトは
 * 「設定では／本文では」と書かれているが、判断そのものは
 * 「この2つが同時に成り立つか」だけを見ている。前後を入れ替えると、
 * 「まだ明かされていない」の判定（前側が後の話なら怪しむ）が逆になる。
 */
export function buildFactVerifyIssue(input: {
  candidate: ContradictionCandidate;
  left: StoryFact;
  right: StoryFact;
  /**
   * 後側の事実が書かれている本文の行。
   *
   * **引用は本文の行そのものを渡す。** 検証は「引用が本文と違う」を
   * 却下の理由に持っているので、こちらで言い換えた文を渡すと
   * 本物の候補まで落ちる。読めなかった・資料由来のときは省略する。
   */
  rightLineText?: string;
  /** 体と心の照合で心の側へ付け替えた事実（作者の判断⑥）。両側の書き方に印を添える */
  reassigned?: ReadonlyMap<string, MindReassignment>;
}): FactVerifyIssue {
  const { candidate, left, right, reassigned } = input;
  const quoted = input.rightLineText?.trim() ?? "";
  return {
    category: candidate.type,
    // 資料由来の側には本文が無いので、資料の書き方をそのまま引用に置く
    excerpt:
      !isRecordFact(right) && quoted.length > 0
        ? quoted
        : describeFactSide(right, reassigned),
    // 資料の側の根拠（移動の照合の所要時間）は「設定では」に添える。
    // 判定は本文の前後しか見ないので、添えないと「時間が経ったので移動できた」と読む
    settingSays: candidate.basis
      ? `${describeFactSide(left, reassigned)}。${candidate.basis}`
      : describeFactSide(left, reassigned),
    textSays: describeFactSide(right, reassigned),
    note: `${candidate.reason}（確信度: ${CONFIDENCE_LABELS[candidate.confidence]}）`,
  };
}

/**
 * 該当行の前後を、行番号付きで切り出す。
 *
 * @param firstLineNumber その本文の1行目に振る番号。ファイル全体なら1、
 *   チャンクなら `chunk.startLine + 1`（`withLineNumbers` と揃える）
 */
export function linesAround(
  text: string,
  line: number,
  around: number,
  firstLineNumber = 1
): string {
  const lines = text.split("\n");
  const target = line - firstLineNumber;
  const from = Math.max(0, target - around);
  const to = Math.min(lines.length, target + around + 1);
  return lines
    .slice(from, to)
    .map((body, index) => `${firstLineNumber + from + index}: ${body}`)
    .join("\n");
}

/**
 * 候補を型ごとに数えて1行にする。
 *
 * **型ごとに検出率と誤検知率を測る**（6.88.7）ので、総数だけでは足りない。
 * 0件なら空文字（うまくいった回のログを汚さない）。
 */
export function describeCandidateTypes(
  candidates: ReadonlyArray<{ type: CandidateType }>
): string {
  if (candidates.length === 0) return "";
  const counts = new Map<CandidateType, number>();
  for (const candidate of candidates) {
    counts.set(candidate.type, (counts.get(candidate.type) ?? 0) + 1);
  }
  // 多い順。同数なら型の名前で並べて、実行ごとに順が揺れないようにする
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([type, count]) => `${type} ${count}件`)
    .join("、");
}

export interface FactRunSummary {
  /** AIへ実際に送ったチャンク数と、その分母 */
  chunksDone: number;
  chunksTotal: number;
  /** 処理済みで飛ばした数 */
  skippedChunks: number;
  /** 応答を読み取れなかったチャンク数 */
  failedChunks: number;
  /** 受理した事実（本文から抜いたぶん） */
  acceptedFacts: number;
  /** 設定資料から組んだ事実 */
  recordFacts: number;
  /** 検算で弾いた件数と、その内訳（`describeStoryFactRejections`） */
  rejectedFacts: number;
  rejectionNote: string;
  /** 機械が挙げた候補の件数と、型ごとの内訳 */
  candidates: number;
  /** 作者が意図的と登録してあったので落とした候補（容認リスト。設計書6.88.8） */
  allowedSkipped?: number;
  candidateNote: string;
  /** 検証を通った件数と、取り下げの内訳（`describeVerifyResults`） */
  kept: number;
  verifyNote: string;
  cancelled: boolean;
  /**
   * 移動の照合の工程ごとの件数（`buildTravelMaterial`）。組まなかった回は省略。
   *
   * **表が0組なら、照合していないと書く。** 黙っていると「移動の食い違いは
   * 無かった」と読める——場所の記録に距離が1つも無いだけかもしれない。
   */
  travel?: TravelStageStats;
  /** 体と心の照合の件数（`runIdentityCues`。6.88.14）。組まなかった回は省略 */
  identity?: IdentityCueStats;
}

/** 体と心の照合で数えたもの（`core/identityCues.ts` の `runIdentityCues`） */
export interface IdentityCueStats {
  /**
   * 心と体の記録が無く、AIを呼ばなかった（作者の判断①）。人物の編集の
   * 「心と体が別の人物」へ案内する
   */
  noDwellings: boolean;
  /** 体と心の id に結べた記録の組 */
  pairs: number;
  /** 体の持ち主が人物の記録に見つからず、照合に使えなかった記録 */
  unlinkedDwellings: number;
  /** P-53 を送った（控えから返したものを含む）チャンク */
  chunks: number;
  /** 検算を通った場面の読み（「分からない」は含まない） */
  readings: number;
  /** 「分からない」と答えた読み */
  unknownReadings: number;
  /** 検算で捨てた読みと遷移 */
  rejected: number;
  /** 検算を通った本文の遷移 */
  transitions: number;
  /** 心の側へ付け替えた心の項目（一人称・口調・性格。作者の判断⑥） */
  reassignedFacts: number;
  /** 心が1人に決まらず、照合から外した心の項目 */
  excludedFacts: number;
  /**
   * 心と体の記録に無い読み（組が無い・範囲の外）。完了の知らせで案内する（作者の判断③）。
   * 先頭の数件だけ持つ
   */
  unrecorded: Array<{ chapter: number | null; evidence: string; bodyName: string; mindName: string }>;
  /** 記録に無い読みの総数（`unrecorded` は先頭だけ） */
  unrecordedTotal: number;
  /** AIへ送れなかった・読めなかった回 */
  failures: number;
  /**
   * 測定で原因を追うための内訳（MCP の `stages.identity` に出る。完了の知らせには出さない）。
   * 引用は頭の20字だけ（作者の原稿の本文を長く出さない）。人物は名前で出す
   */
  details: IdentityCueDetails;
}

/** 体と心の照合の内訳（`IdentityCueStats.details`） */
export interface IdentityCueDetails {
  /** 検算を通った場面の読み（「分からない」は mind が "分からない"） */
  readings: Array<{ chapter: number | null; line: number; body: string; mind: string; evidence: string }>;
  /** 検算を通った本文の遷移（体が書かれていなければ body は null） */
  transitions: Array<{ chapter: number | null; line: number; kind: string; body: string | null; mind: string; evidence: string }>;
  /** 検算で捨てた読みと遷移の、理由ごとの数 */
  rejectedByReason: Record<string, number>;
  /**
   * 体の持ち主でない心がいる場面ごとの判定（`dwellingSceneVerdicts`）。
   * in_range＝記録の範囲の中／described＝本文の遷移あり／carried＝遷移で入った心が続いている／flagged＝候補
   */
  scenes: Array<{ chapter: number | null; line: number; body: string; mind: string; verdict: string }>;
  /**
   * 組の体の名で抜かれた心の項目（一人称・口調・話し方・性格）の扱い（作者の判断⑥）。
   * reassigned＝心の側へ付け替え／excluded＝心が決まらず外した／owner＝場面の心が体の持ち主／
   * out_of_range＝記録の範囲の外（本人のまま）
   */
  mindFacts: Array<{ chapter: number | null; line: number; subject: string; predicate: string; outcome: string }>;
}

/** 心と体の記録が無い作品で、AIの段をしなかったときの案内（作者の判断①） */
export const IDENTITY_CUES_NO_DWELLINGS_NOTE =
  "心と体の記録が無いので体と心の照合はしていません（人物の編集の「心と体が別の人物」で記録してください）";

/**
 * 記録に無い読みの案内（作者の判断③）。**宿りは提案しない**——作者だけが付け外しする欄で、
 * 承認待ちに置いても取り込みで落ちる（6.5.13）。作者のデータには何も書かない
 */
export function describeUnrecordedReadings(stats: IdentityCueStats): string {
  if (stats.unrecordedTotal === 0) return "";
  const shown = stats.unrecorded
    .map(
      (entry) =>
        `${entry.chapter !== null ? `第${entry.chapter}話` : ""}「${entry.evidence}」` +
        `（${entry.bodyName}の体に${entry.mindName}の心）`
    )
    .join("、");
  const more = stats.unrecordedTotal > stats.unrecorded.length ? `ほか${stats.unrecordedTotal - stats.unrecorded.length}件` : "";
  return `本文で別の心が入っている読み（${shown}${more}）が心と体の記録にありません`;
}

/** 体と心の照合の段を、作者が読む1句にする */
export function describeIdentityCues(stats: IdentityCueStats): string {
  if (stats.noDwellings) return IDENTITY_CUES_NO_DWELLINGS_NOTE;
  const parts = [
    `心と体の記録 ${stats.pairs}組`,
    stats.unlinkedDwellings > 0 ? `体の持ち主が見つからない記録 ${stats.unlinkedDwellings}件` : "",
    `訊いたチャンク ${stats.chunks}件`,
    `場面の読み ${stats.readings}件` +
      (stats.unknownReadings > 0 ? `（分からない ${stats.unknownReadings}件）` : "") +
      (stats.rejected > 0 ? `（捨てた ${stats.rejected}件）` : ""),
    `本文の遷移 ${stats.transitions}件`,
    stats.reassignedFacts > 0 ? `心の側へ付け替えた事実 ${stats.reassignedFacts}件` : "",
    stats.excludedFacts > 0 ? `心が決まらず照合から外した事実 ${stats.excludedFacts}件` : "",
    stats.unrecordedTotal > 0 ? `記録の無い組 ${stats.unrecordedTotal}件` : "",
    stats.failures > 0 ? `AIの失敗 ${stats.failures}回` : "",
  ].filter(Boolean);
  const guide = describeUnrecordedReadings(stats);
  return `体と心の照合（${parts.join("・")}）${guide ? `。${guide}` : ""}`;
}

/** 移動の照合の材料が、どの工程で何件残ったか */
export interface TravelStageStats {
  /** 所在の形をした事実（居場所の項目名・着いた出来事） */
  whereaboutsFacts: number;
  /** 地の文で、台帳の場所に引けたもの */
  resolved: number;
  /** 時計（作中のいつか）に載ったもの */
  clocked: number;
  /** 所要時間の表の組（1日以上） */
  tablePairs: number;
  /** AIで抜いた手がかり（P-51・P-52。設計書6.88.13）。AIの段を通らなかった回は無い */
  aiCues?: TravelCueStats;
}

/** 移動の照合で AI に抜かせた手がかりの数（`core/travelCues.ts` の `runTravelCues`） */
export interface TravelCueStats {
  /**
   * 場所の記録が2つ未満で、AIの段をしなかった（作者の判断③）。
   * 距離を置く先が無いので、設定資料の抽出へ案内する
   */
  noLocations: boolean;
  /** P-51 を送った（控えから返したものを含む）チャンク */
  distanceChunks: number;
  /** 検算を通った距離 */
  distancesAccepted: number;
  /** 検算で捨てた距離 */
  distancesRejected: number;
  /**
   * 作者が前に見送った距離に当たり、提案も照合もしなかったもの（鍵ごとに1件。
   * 作者の裁定 2026-10-26「見送ったものはもう出さない」）。黙って落とさず数を出す
   */
  distancesDismissed: number;
  /** 承認待ちへ置いた場所（距離を足す案の数） */
  proposedLocations: number;
  /** P-52 を送った場面の頭（上限まで） */
  timeCueRequests: number;
  /** 上限（30回）を超えて訊かなかった場面の頭 */
  timeCueSkipped: number;
  /** 時計に入れたAIの読み（経過の分かったもの） */
  timeCuesApplied: number;
  /** 検算に通らず「分からない」として扱ったもの */
  timeCuesCut: number;
  /** AIへ送れなかった・読めなかった回 */
  failures: number;
}

/** 場所の記録が無い作品で、AIの段をしなかったときの案内（作者の判断③） */
export const TRAVEL_CUES_NO_LOCATIONS_NOTE =
  "距離を置く場所の記録がありません（設定資料の抽出で場所を作ってください）";

/** AIの手がかりの段を、作者が読む1句にする */
export function describeTravelCues(cues: TravelCueStats): string {
  if (cues.noLocations) return TRAVEL_CUES_NO_LOCATIONS_NOTE;
  const parts = [
    `本文の距離 ${cues.distancesAccepted}件` +
      (cues.distancesRejected > 0 ? `（捨てた ${cues.distancesRejected}件）` : ""),
    cues.distancesDismissed > 0 ? `前に見送った距離 ${cues.distancesDismissed}件は出していません` : "",
    cues.proposedLocations > 0
      ? `設定資料へ提案 ${cues.proposedLocations}か所（承認待ち）`
      : "",
    cues.timeCueRequests > 0
      ? `場面の頭の時の手がかり ${cues.timeCuesApplied}/${cues.timeCueRequests}件` +
        (cues.timeCuesCut > 0 ? `（分からないとした ${cues.timeCuesCut}件）` : "")
      : "",
    cues.timeCueSkipped > 0 ? `上限で訊かなかった場面 ${cues.timeCueSkipped}件` : "",
    cues.failures > 0 ? `AIの失敗 ${cues.failures}回` : "",
  ].filter(Boolean);
  return `AIの手がかり（${parts.join("・")}）`;
}

/** 移動の照合の工程を、作者が読む1句にする */
export function describeTravelStages(travel: TravelStageStats): string {
  const counts =
    `所在の事実 ${travel.whereaboutsFacts}件・場所に引けた ${travel.resolved}件・` +
    `時計に載った ${travel.clocked}件`;
  const stages =
    travel.tablePairs === 0
      ? `所要時間の表が0組なので移動の照合はしていません（${counts}）`
      : `移動の照合（${counts}・所要時間の表 ${travel.tablePairs}組）`;
  return travel.aiCues ? `${stages} / ${describeTravelCues(travel.aiCues)}` : stages;
}

/**
 * 完了報告の1行（設計書6.10.5・6.88）。
 *
 * **黙って消さない。** 事実を何件弾いたか、候補を何件挙げたか、
 * 検証で何件取り下げたかが見えないと、指摘が少ないのが
 * 「本当に無い」のか「どこかで消しすぎている」のか切り分けられない。
 * この道は工程が4つ（抽出→検算→機械照合→判定）あり、
 * **どの工程で減ったのかが分からないと、次に直す場所が決まらない。**
 */
export function describeFactRun(summary: FactRunSummary): string {
  const parts = [
    `事実 ${summary.acceptedFacts}件`,
    summary.recordFacts > 0 ? `設定資料から ${summary.recordFacts}件` : "",
    summary.rejectedFacts > 0
      ? `弾いた ${summary.rejectedFacts}件（${summary.rejectionNote}）`
      : "",
    summary.candidates > 0
      ? `候補 ${summary.candidates}件（${summary.candidateNote}）`
      : "候補 0件",
    // 候補の数は落としたあとの数なので、黙って減らさない（容認リスト。設計書6.88.8）
    summary.allowedSkipped
      ? `作者が意図的と登録した候補 ${summary.allowedSkipped}件は出していません`
      : "",
    // **候補が0件なら判定は走っていない。** 「採用0件」と書くと、
    // AIが見たうえで全部落としたように読める
    summary.candidates > 0 ? `採用 ${summary.kept}件` : "",
    summary.verifyNote,
    summary.travel ? describeTravelStages(summary.travel) : "",
    summary.identity ? describeIdentityCues(summary.identity) : "",
    summary.failedChunks > 0 ? `読み取れなかった ${summary.failedChunks}件` : "",
    summary.skippedChunks > 0
      ? `処理済み ${summary.skippedChunks}件はスキップ`
      : "",
    summary.cancelled ? "中止された" : "",
  ].filter(Boolean);

  return (
    `矛盾検知（事実の照合）を終了: ${summary.chunksDone}/${summary.chunksTotal}` +
    `（${parts.join(" / ")}）`
  );
}

/**
 * 完了の知らせに出す、機械の候補の1句（設計書6.88.8）。
 *
 * **落とした件数を、候補の数の中に入れて言う。** 「候補 0件」と「見送り済みの 2件は
 * 出していません」を別々に並べていたころ、全部落とした回は、無かったのか
 * 落としたのかが食い違って読めた
 */
export function describeCandidateCounts(counts: {
  /** 落としたあとに残った候補 */
  candidates: number;
  /** 残った候補の型ごとの内訳 */
  candidateNote: string;
  /** 作者が意図的と登録してあった件数 */
  allowedSkipped: number;
  /** 作者が前に見送った件数 */
  dismissedSkipped: number;
}): string {
  const skipped = [
    counts.allowedSkipped > 0 ? `意図的と登録済みの ${counts.allowedSkipped}件` : "",
    counts.dismissedSkipped > 0 ? `見送り済みの ${counts.dismissedSkipped}件` : "",
  ].filter(Boolean);
  if (skipped.length === 0) {
    return counts.candidates > 0
      ? `機械が挙げた候補 ${counts.candidates}件（${counts.candidateNote}）`
      : "機械が挙げた候補 0件";
  }
  const total = counts.candidates + counts.allowedSkipped + counts.dismissedSkipped;
  const rest =
    counts.candidates > 0
      ? `残り ${counts.candidates}件：${counts.candidateNote}`
      : "残り 0件";
  return `機械が挙げた候補 ${total}件（${skipped.join("・")}は出していません。${rest}）`;
}

export interface KnownCharacterTable {
  /** P-37 へ渡す対応表 */
  entries: KnownCharacterEntry[];
  /** 表記から id を引く表（`validateStoryFactResult` の `knownNames`） */
  names: Map<string, string>;
  /** 既知の id（`knownCharacterIds`） */
  ids: Set<string>;
}

/**
 * 人物レコードから、事実の抽出に渡す対応表を組む。
 *
 * **id で返させないと、同じ人物が場面ごとに別の主語になる**（「文佳」
 * 「密倉さん」「文佳ちゃん」）。機械照合は id で突き合わせるので、
 * ここで揃えておく。
 *
 * **2人以上が同じ表記を持つときは、その表記を表から落とす。** どちらの
 * 人物か決められないものを片方へ寄せると、別人の事実が1人に混ざって
 * 矛盾が生まれる。落とした表記は本文の表記のまま通る（検算の
 * `resolveActor` が、id の形でなければそのまま受ける）ので、
 * 事実そのものが消えるわけではない。
 */
export function buildKnownCharacterTable(
  characters: readonly Character[]
): KnownCharacterTable {
  const entries: KnownCharacterEntry[] = [];
  const ids = new Set<string>();
  /** 表記ごとに、名乗った人物の id。2人以上なら落とす */
  const claims = new Map<string, Set<string>>();

  for (const character of characters) {
    const name = character.name.trim();
    if (name.length === 0) continue;
    ids.add(character.id);
    const aliases = [
      ...new Set(
        character.aliases
          .map((alias) => alias.trim())
          .filter((alias) => alias.length > 0 && alias !== name)
      ),
    ];
    entries.push({ id: character.id, name, aliases });
    for (const label of [name, ...aliases]) {
      const bucket = claims.get(label);
      if (bucket) bucket.add(character.id);
      else claims.set(label, new Set([character.id]));
    }
  }

  const names = new Map<string, string>();
  for (const [label, owners] of claims) {
    if (owners.size !== 1) continue;
    names.set(label, [...owners][0]);
  }

  return { entries, names, ids };
}
