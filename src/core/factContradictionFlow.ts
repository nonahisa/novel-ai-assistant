import type { StoryFact } from "../models/storyFact";
import {
  locateChunkLine,
  segmentAtLine,
  type Chunk,
} from "./chunker";
import {
  validateStoryFactResult,
  type RejectedStoryFact,
} from "./storyFactValidation";
import {
  buildFactVerifyIssue,
  linesAround,
  type KnownCharacterTable,
  type MindReassignment,
  type TravelStageStats,
} from "./factContradiction";
import {
  CONTRADICTION_VERIFY_DEATH_VERSION,
  CONTRADICTION_VERIFY_IDENTITY_VERSION,
  CONTRADICTION_VERIFY_KNOWLEDGE_VERSION,
  CONTRADICTION_VERIFY_TRAVEL_BASE_VERSION,
  CONTRADICTION_VERIFY_TRAVEL_VERSION,
  CONTRADICTION_VERIFY_VERSION,
  type DeathVerifyMaterial,
  type IdentityVerifyMaterial,
  type KnowledgeVerifyMaterial,
  type TravelVerifyMaterial,
} from "../prompts/contradictionVerify";
import type {
  ContradictionCandidate,
  TravelTime,
  WhereaboutsEntry,
} from "./contradictionMatch";
import type { Location } from "../models/location";
import {
  allowedFactContradictionSides,
  type AllowedFactContradiction,
  type FactContradictionMark,
} from "../models/allowedFactContradiction";
import { buildLocationResolver } from "./locationConsistency";
import { canonicalPredicate } from "./predicateArity";
import {
  buildSceneClock,
  describeTimeCue,
  sceneTimeMarkerKey,
  type SceneClock,
  type SceneClockEpisode,
  type SceneTimeMarkers,
} from "./sceneClock";
import { mentionsAgeless } from "./ageArithmetic";
import type { VerifyOutcome } from "./contradictionVerifyValidation";
import { buildTravelTable, type PendingTravelDistance } from "./travelTable";
import { buildWhereabouts } from "./whereabouts";

/**
 * 矛盾検知（事実の照合。設計書6.88）の**道筋そのもの**のうち、
 * AIもファイルも触らない部分。
 *
 * 元は `features/checkFactContradictions.ts` の中に閉じていた
 * （0.46.0〜0.46.3）。**外から一度も測れなかった**ので、0.67.2 で
 * ここへ出した——MCP の口（`mcp/tools/factContradiction.ts`）と
 * 拡張機能の画面が、**同じ判定を通る**ようにするためである。
 * 写しを作ると、製品と測定がずれて「製品に無い不具合を見つけた」ことになる。
 *
 * VS Code APIに依存しない。
 */

/**
 * 次のチャンクへ引き継ぐ topic の上限。
 *
 * **際限なく足すと、チャンクが進むほど指示だけが太る。** topic は
 * 「同じ事柄に同じ語を付けさせる」ための助けなので、直近のものが効けばよい。
 */
export const TOPIC_CARRY_LIMIT = 60;

/** 検証へ渡す前後の行数（設計書6.88の第4段。作者への指示どおり±5行） */
export const VERIFY_CONTEXT_LINES = 5;

/**
 * 提案パネルへ渡す1件。
 *
 * **既存の矛盾の項目と同じ並びにしてある。** パネル側は
 * `ContradictionViewItem` へ写すだけで、描画も操作も使い回せる。
 */
export interface FactContradictionIssue {
  filePath: string;
  /** 元のファイルでの行（1始まり）。まとめたチャンクは戻してある */
  line: number;
  chunkHash: string;
  excerpt: string;
  /** 候補の型（設定・時系列・状態・知識・視点・規則） */
  category: string;
  settingSays: string;
  textSays: string;
  note: string;
  confidence: "high" | "medium" | "low";
  /** ［これは意図的］で容認リストへ入れる中身（設計書6.88.8） */
  fact: FactContradictionMark;
}

/** 事実が本文のどこに書かれていたか */
export interface FactPlace {
  filePath: string;
  line: number;
}

export interface FactCollectInput {
  /** AIの応答をJSONとして読んだもの */
  raw: unknown;
  chunk: Chunk;
  table: KnownCharacterTable;
  /**
   * チャンクの内訳から話数が引けなかったときの落とし先。
   *
   * **無ければ null のまま置く**（推測で埋めない）。
   */
  chapterOfFile?: (filePath: string) => number | null;
}

export interface FactCollectResult {
  /** 受理して、行を元のファイルへ戻した事実 */
  accepted: StoryFact[];
  /** 事実の id → 本文の場所 */
  places: Map<string, FactPlace>;
  rejected: RejectedStoryFact[];
  /** このチャンクで出てきた topic（重複なし）。**呼ぶ側が既知の一覧へ足す** */
  topics: string[];
  /**
   * 元のファイルへ戻せなかった行番号。
   *
   * **黙って落とさない**（設計書6.8）。捨てた件数を返して、
   * 呼ぶ側がログへ残せるようにする。
   */
  unlocatableLines: number[];
}

/**
 * 1チャンクぶんの応答を検算して、本文の場所まで確定させる。
 *
 * **`StoryFact` に file を足さない**（設計書6.88.3の形を保つ）。照合器は
 * 本文の場所を知らなくてよく、知らせると「どのファイルか」で条件分岐したく
 * なる。行も別に持つのは、**まとめたチャンクでは `withLineNumbers` の
 * 番号が元ファイルの行ではない**ため——`locateChunkLine` を通して戻した
 * 値を、判定と提案パネルの両方が使う。
 */
export function collectFactsFromChunk(
  input: FactCollectInput
): FactCollectResult {
  const { chunk, table } = input;
  const lineCount = chunk.text.split("\n").length;
  const validated = validateStoryFactResult(input.raw, {
    chunkLineStart: chunk.startLine + 1,
    chunkLineEnd: chunk.startLine + lineCount,
    chapter: chunk.chapterStart,
    knownCharacterIds: table.ids,
    knownNames: table.names,
  });

  const accepted: StoryFact[] = [];
  const places = new Map<string, FactPlace>();
  const topics: string[] = [];
  const unlocatableLines: number[] = [];

  for (const fact of validated.accepted) {
    // **まとめたチャンクの行番号は、元のファイルへ戻す。**
    // 戻さずに使うと、2話目以降の事実が1話目の行を指す
    const at = locateChunkLine(chunk, fact.lineRange[0]);
    if (!at) {
      // 戻せない行は捨てる。どこの話か決められない
      unlocatableLines.push(fact.lineRange[0]);
      continue;
    }
    const end = locateChunkLine(chunk, fact.lineRange[1]);
    // **話数はチャンクの内訳から引く。** ファイル単位で引くと、
    // 合本（全話が1ファイル）では走査が返す先頭の話数になり、
    // どの話の事実も全部「第1話」になる。内訳が無いときだけ
    // ファイルへ退く。読めなければ null のまま——推測で埋めない
    const chapter =
      segmentAtLine(chunk, fact.lineRange[0])?.chapterStart ??
      input.chapterOfFile?.(at.filePath) ??
      null;
    accepted.push({
      ...fact,
      chapter,
      lineRange: [at.line, end?.line ?? at.line],
    });
    places.set(fact.id, { filePath: at.filePath, line: at.line });
    if (fact.topic && !topics.includes(fact.topic)) topics.push(fact.topic);
  }

  return {
    accepted,
    places,
    rejected: validated.rejected,
    topics,
    unlocatableLines,
  };
}

/** 候補の両側と、本文のどこを指すか */
export interface CandidateSides {
  left: StoryFact;
  right: StoryFact;
  /** 作者が飛ぶ先。**後ろ側の事実のもの**（無ければ前側へ落とす） */
  place: FactPlace;
  /**
   * 後ろ側の事実が本文から抜けたものか。
   *
   * **前側の行を「後ろ側の引用」にしない。** 後ろ側が資料由来のときは
   * `place` が前側の場所になっているので、行の本文を引用に使ってはいけない。
   */
  rightInBody: boolean;
}

/**
 * 候補から、判定と提案パネルが要るものを一度に引く。
 *
 * **判定とパネルで別々に引かない。** 別々に組むと、AIへ見せた引用と
 * 作者の画面に出る引用が食い違い、「AIは何を見て採用したのか」が
 * 追えなくなる。
 *
 * 両側とも設定資料由来なら `undefined`——**本文の飛び先が無い**ので、
 * いまは出せない（資料どうしの食い違いは `conflicts` が既に作者へ回している）。
 */
export function candidateSidesOf(input: {
  candidate: ContradictionCandidate;
  factById: ReadonlyMap<string, StoryFact>;
  places: ReadonlyMap<string, FactPlace>;
}): CandidateSides | undefined {
  const left = input.factById.get(input.candidate.left);
  const right = input.factById.get(input.candidate.right);
  if (!left || !right) return undefined;

  const rightPlace = input.places.get(right.id);
  const place = rightPlace ?? input.places.get(left.id);
  if (!place) return undefined;

  return { left, right, place, rightInBody: rightPlace !== undefined };
}

/**
 * 候補を提案パネルの1件に写す。
 *
 * `chunkHash` には**候補の指紋**を入れておく——本文の
 * チャンクを跨いで組んだ候補なので、チャンクの指紋は持てない。
 * 「これは意図的」を登録するときの鍵は別で、`fact.key`（候補の `allowKey`）。
 */
export function buildFactContradictionIssue(input: {
  candidate: ContradictionCandidate;
  sides: CandidateSides;
  /** 後ろ側の事実が書かれている本文の行。資料由来・読めなければ省略 */
  rightLineText?: string;
  /** 判定（P-12b）で分かったこと。判定していなければ省略 */
  explanation?: string;
  /** 体と心の照合で心の側へ付け替えた事実（作者の判断⑥）。両側の書き方に印を添える */
  reassigned?: ReadonlyMap<string, MindReassignment>;
  /** 人物 id → 作者が読む名前。容認リストに残す写しにだけ使う（指紋は id のまま） */
  names?: ReadonlyMap<string, string>;
}): FactContradictionIssue {
  const issue = buildFactVerifyIssue({
    candidate: input.candidate,
    left: input.sides.left,
    right: input.sides.right,
    rightLineText: input.rightLineText,
    reassigned: input.reassigned,
  });
  const explanation = input.explanation ?? "";
  /*
    **移動の照合の候補で、残したのに説明が「矛盾とは言えない」と逆を向いていたら、
    説明だけ伏せる**（作者の裁定、2026-10-25 夜）。e4b は旅の台で判定を「採用」にしながら
    「「その頃」という表現は…矛盾とは断定できない」と書いた。指摘は残し、補足には
    機械の根拠（所要時間。経過はもとの補足の `reason` にある）だけを添える
  */
  const reversed =
    factVerifySourceOf(input.candidate) === "travel" && isReversedAdoptionExplanation(explanation);
  const note = reversed
    ? appendBasis(issue.note, input.candidate.basis ?? "")
    : appendNote(issue.note, explanation);
  return {
    filePath: input.sides.place.filePath,
    line: input.sides.place.line,
    chunkHash: input.candidate.fingerprint,
    excerpt: issue.excerpt,
    category: issue.category,
    settingSays: issue.settingSays,
    textSays: issue.textSays,
    note,
    confidence: input.candidate.confidence,
    fact: factContradictionMarkOf(input.candidate, input.sides, input.names),
  };
}

/** 候補から、容認リスト（設計書6.88.8）へ入れる1件の中身を組む */
function factContradictionMarkOf(
  candidate: ContradictionCandidate,
  sides: CandidateSides,
  names: ReadonlyMap<string, string> = new Map()
): FactContradictionMark {
  // 体と心の照合は値も人物の id なので、主語と同じく名前へ直す
  const readable = (text: string) => names.get(text) ?? text;
  return {
    key: candidate.allowKey,
    scope: candidate.allowScope,
    type: candidate.type,
    subject: readable(candidate.subject),
    predicate: candidate.predicate,
    before: readable(candidate.values[0] ?? ""),
    after: readable(candidate.values[1] ?? ""),
    beforeChapter: sides.left.chapter,
    afterChapter: sides.right.chapter,
  };
}

/**
 * 外れた［これは意図的］の登録に似た指摘へ、そう添える（作者の決定 2026-12-26、台帳 D0077。設計書6.88.8）。
 *
 * 登録の鍵は抽出の値の文そのものなので、本文を直して言い回しが変わると外れて出直す。鍵を緩めると
 * 別の食い違いまで隠れるので、隠さずに、同じ人物・項目・話の組の登録があったことだけを伝える。
 *
 * **今回どの候補にも当たらなかった登録とだけ比べる。** まだ効いている登録の隣に出た指摘は、
 * 言い直しではなく別の食い違いである。値に同じ字が1つも無い物にも添えない（`sharesValueLetter`）
 *
 * @param matchedKeys 今回の候補に当たった登録の鍵
 */
export function withSimilarAllowedNote(
  issue: FactContradictionIssue,
  allowed: readonly AllowedFactContradiction[],
  matchedKeys: ReadonlySet<string>
): FactContradictionIssue {
  const wanted = pairKeyOf(issue.fact);
  if (wanted === undefined) return issue;
  const similar = allowed.filter(
    (entry) => !matchedKeys.has(entry.key) && pairKeyOf(entry) === wanted && sharesValueLetter(entry, issue.fact)
  );
  if (similar.length === 0) return issue;
  // 同じ組に登録がいくつもあれば、あとで登録した物を見せる
  const latest = similar.reduce((best, entry) => (entry.decidedAt >= best.decidedAt ? entry : best));
  const said =
    `前に意図的とした物に似ています（前の登録：${allowedFactContradictionSides(latest)}` +
    `${similar.length > 1 ? `。ほか${similar.length - 1}件` : ""}）。別の食い違いのこともあります。`;
  return { ...issue, note: `${said}${issue.note}` };
}

/**
 * 両側の値のどれかが、同じ字を持つか（並びは入れ替わってよい）。
 *
 * 同じ人物・項目・話の組でも、値がまったく違えば別の食い違いである（けがの場所と傷の数など）。
 * ひらがなは送り仮名や助詞でどの値にも出るので数えない。数字（漢数字も）・記号・「ー」「々」も同じ
 */
function sharesValueLetter(entry: FactContradictionMark, now: FactContradictionMark): boolean {
  const lettersOf = (mark: FactContradictionMark): string[] =>
    [...`${mark.before}${mark.after}`.normalize("NFKC").toLowerCase()].filter(
      (char) => /\p{L}/u.test(char) && !/[\p{Lm}\p{Script=Hiragana}〇一二三四五六七八九十百千万]/u.test(char)
    );
  const known = new Set(lettersOf(entry));
  return lettersOf(now).some((char) => known.has(char));
}

/** 人物・項目・話の組。どれかが分からなければ undefined（似ていると言えない） */
function pairKeyOf(mark: FactContradictionMark): string | undefined {
  if (!mark.subject || !mark.predicate) return undefined;
  if (mark.beforeChapter === null && mark.afterChapter === null) return undefined;
  return JSON.stringify([mark.subject, canonicalPredicate(mark.predicate), mark.beforeChapter, mark.afterChapter]);
}

/**
 * 採用の判定に付いた説明が、矛盾ではないと言っているか（作者の裁定、2026-10-25 夜）。
 *
 * **語はごく小さな一覧に絞る。** 確かめの段へ送る文（「両立の理由になりません」「同時に
 * 成り立ちません」）は、採用の説明にそのまま写って返ってくる（CLAUDE.md「繰り返し起きた
 * 失敗」3番）。それを逆向きと読まないよう、否定の形（「両立しない」）や指示の文の言い回しには
 * 当たらない語だけを置く
 */
const REVERSED_ADOPTION =
  /矛盾とは(?:言え|いえ|断定でき|断言でき|限ら)ない|矛盾(?:では|じゃ)(?:ない|ありません)|矛盾(?:しない|しません|していない|していません)|両立(?:する|します|している|できる)|食い違って(?:い)?ない|問題(?:は)?ない/u;

export function isReversedAdoptionExplanation(explanation: string): boolean {
  return REVERSED_ADOPTION.test(explanation);
}

/** 機械の根拠を補足へ足す（判定の説明を伏せたとき） */
function appendBasis(note: string, basis: string): string {
  const extra = basis.trim();
  if (!extra) return note;
  return note.trim() ? `${note.trim()}（根拠: ${extra}）` : `根拠: ${extra}`;
}

/** 移動の照合へ渡す材料（`findContradictionCandidates` の `travelTimes`・`whereabouts`） */
export interface TravelMaterial {
  travelTimes: TravelTime[];
  whereabouts: WhereaboutsEntry[];
  /** 工程ごとの件数。完了報告（`describeFactRun` の `travel`）へそのまま渡す */
  stats: TravelStageStats;
  /** 組んだ時計。P-52 へ何を訊くか（`travelCues.ts` の `planTimeCueRequests`）が場面の頭を引く */
  clock: SceneClock;
  /** 時計に入れたAIの読み（P-52）。判定へ渡す時の手がかりにも同じものを使う */
  aiMarkers?: SceneTimeMarkers;
}

/**
 * 移動の照合の材料を組む（設計書6.88。**AIを使わない**第1段）。
 *
 * - 所要時間の表：場所の記録の距離の関係から（`travelTable.ts`）
 * - 所在：事実を台帳の場所に引き、着いた出来事からも導く（`whereabouts.ts`）
 * - 時計：各話の日付と段落の頭の語から（`sceneClock.ts`）
 *
 * **拡張機能（`features/checkFactContradictions.ts`）と MCP
 * （`mcp/tools/factContradiction.ts`）の両方がここを呼ぶ。** 写しを作ると、
 * 製品と測定がずれる（6.88.10）。ファイルを読むのは呼ぶ側の仕事で、
 * ここは渡された中身だけで決める。
 *
 * `episodes` の `filePath` は**事実の置き場所（`places`）と同じ書き方**で渡す
 * ——時計は「どのファイルの何行目か」で引く。
 */
export function buildTravelMaterial(input: {
  locations: readonly Location[];
  facts: readonly StoryFact[];
  places: ReadonlyMap<string, FactPlace>;
  episodes: readonly SceneClockEpisode[];
  /** 承認待ちの距離（P-51。設計書6.88.13）。無ければ設定資料の距離だけ */
  pendingDistances?: readonly PendingTravelDistance[];
  /** 場面の頭のAIの読み（P-52）。無ければ時計は決まった語と日付だけで読む */
  aiMarkers?: SceneTimeMarkers;
}): TravelMaterial {
  const table = buildTravelTable(input.locations, input.pendingDistances);
  const clock = buildSceneClock(input.episodes, input.aiMarkers);
  const whereabouts = buildWhereabouts({
    facts: input.facts,
    places: input.places,
    resolver: buildLocationResolver(input.locations),
    clock,
  });
  return {
    travelTimes: table.travelTimes,
    whereabouts: whereabouts.entries,
    stats: {
      ...whereabouts.stats,
      tablePairs: table.stats.comparedPairs,
    },
    clock,
    ...(input.aiMarkers ? { aiMarkers: input.aiMarkers } : {}),
  };
}

/** 移動の照合の判定へ渡す、前側の箇所の前後の行数（後ろ側の ±5行より狭くてよい。1文の所在を見せるだけ） */
export const TRAVEL_LEFT_CONTEXT_LINES = 2;

/**
 * 候補を判定（P-12b）へ渡すときの文面の種類。移動の照合から来た候補だけ専用の文面
 * （travel 1.0）にする。**拡張機能と MCP の両方がここで決める**（写しを作らない。6.88.10）
 */
export function factVerifySourceOf(
  candidate: Pick<ContradictionCandidate, "origin">
): FactVerifySource {
  if (candidate.origin === "travel") return "travel";
  // 体と心の照合から来た候補も専用の文面（identity 1.0。母艦の判断④）
  if (candidate.origin === "identity") return "identity";
  // 死亡後の登場から来た候補も専用の文面（death 1.0。2026-10-26 の実測 2回目）
  if (candidate.origin === "death") return "death";
  // 知識の照合から来た候補も専用の文面（knowledge 1.0。2026-12-23）
  if (candidate.origin === "knowledge") return "knowledge";
  return "settled";
}

/** 却下の説明が、時がたったことを言っているか */
const TIME_PASSED = /経過|成長|歳月|月日|年(?:が|は|も)?(?:たっ|経っ|過ぎ)/u;

/**
 * 判定（P-12b）の答えに、コードで決まっていることを当てる。**拡張機能と MCP の両方が、
 * 判定を読んだすぐあとに通す**（控えから返った答えにも効く。控えは生の応答を持つので、
 * 判定の版も鍵も変えずに済む）。
 *
 * - 年齢の引き算が合わない候補（`ageConflict`）は、「時間の経過」での取り下げを受け取らない。
 *   26b は「四十年たったので自然な変化」と、数を比べずに取り下げた（2026-12-23、jikei-10）。
 *   嘘・引用違いなどの理由と、年を取らない理由を挙げた取り下げは受け取る
 * - topic を寄せた候補（`needsVerify`）は、確かめられなければ出さない
 */
export function settleVerifyOutcome(
  candidate: Pick<ContradictionCandidate, "ageConflict" | "needsVerify">,
  outcome: VerifyOutcome
): VerifyOutcome {
  if (candidate.needsVerify && outcome.undecided) return { ...outcome, keep: false };
  if (!candidate.ageConflict || outcome.keep || mentionsAgeless(outcome.explanation)) {
    return outcome;
  }
  const byTime =
    outcome.reason === "作中の変化" ||
    (outcome.reason === "そもそも食い違っていない" && TIME_PASSED.test(outcome.explanation));
  if (!byTime) return outcome;
  return {
    keep: true,
    explanation: "確認の段階では時間の経過として取り下げたが、年齢の差が経った年数と合わないため残した",
    confidence: outcome.confidence,
    undecided: false,
  };
}

/** 判定（P-12b）へ送る文面の種類 */
export type FactVerifySource = "settled" | "travel" | "identity" | "death" | "knowledge";

/**
 * 判定の答えの控えの鍵に入れる版。**移動の照合の候補だけ** travel の版と印を足す。
 * 本命の文面は変えていないので、ほかの候補の控えは作り直さない（実装ルール4。
 * 直す前の判定が控えから返ると、直した文面を測れない）
 */
export function factVerifyPromptVersion(
  source: FactVerifySource,
  /**
   * 承認待ちの距離を使った候補か（`ContradictionCandidate.pendingDistance`）。
   * 省くと最新の travel の版（版を並べて見せる所が使う）。**控えの鍵を組む所は必ず渡す**——
   * 承認待ちを使わない候補の文面は 1.0 と同じなので、1.0 の控えをそのまま使う
   */
  pendingDistance?: boolean
): string {
  // 体と心の照合の候補は identity の版と印（`1.2:identity1.0`）。本命の控えは作り直さない
  if (source === "identity") {
    return `${CONTRADICTION_VERIFY_VERSION}:identity${CONTRADICTION_VERIFY_IDENTITY_VERSION}`;
  }
  // 死亡後の登場の候補は death の版と印（`1.2:death1.1`）。本命の控えは作り直さない
  if (source === "death") {
    return `${CONTRADICTION_VERIFY_VERSION}:death${CONTRADICTION_VERIFY_DEATH_VERSION}`;
  }
  // 知識の照合の候補は knowledge の版と印（`1.2:knowledge1.0`）。本命の控えは作り直さない
  if (source === "knowledge") {
    return `${CONTRADICTION_VERIFY_VERSION}:knowledge${CONTRADICTION_VERIFY_KNOWLEDGE_VERSION}`;
  }
  if (source !== "travel") return CONTRADICTION_VERIFY_VERSION;
  const travel =
    pendingDistance === false
      ? CONTRADICTION_VERIFY_TRAVEL_BASE_VERSION
      : CONTRADICTION_VERIFY_TRAVEL_VERSION;
  return `${CONTRADICTION_VERIFY_VERSION}:travel${travel}`;
}

/**
 * 移動の照合から来た候補の、判定へ渡す材料（travel 1.0）。ほかの候補なら undefined。
 *
 * 判定は後ろ側の ±5行しか見ないので、前側の所在（第2話2行目「リナは王都にいた」）が
 * 窓の外にあると、何と食い違うのかが本文で確かめられない。前側が窓の外なら、その前後も渡す。
 */
export function travelVerifyMaterialOf(input: {
  candidate: Pick<ContradictionCandidate, "origin" | "basis" | "reason" | "pendingDistance">;
  /** 前側の事実の本文の場所。資料由来なら省略 */
  leftPlace?: FactPlace;
  /** 前側の事実が書かれた本文（ファイルまるごと）。読めなければ省略 */
  leftSourceText?: string;
  /** 後ろ側の事実の本文の場所（判定の窓の中心） */
  rightPlace: FactPlace;
  /** 後ろ側の行の本文。段落の頭の時の手がかりを読む */
  rightLineText?: string;
  /** 時計に入れたAIの読み（`TravelMaterial.aiMarkers`）。後ろ側の行に付いていれば手がかりに出す */
  aiMarkers?: SceneTimeMarkers;
}): TravelVerifyMaterial | undefined {
  if (factVerifySourceOf(input.candidate) !== "travel") return undefined;
  const { leftPlace, rightPlace } = input;
  const leftInWindow =
    leftPlace !== undefined &&
    leftPlace.filePath === rightPlace.filePath &&
    Math.abs(leftPlace.line - rightPlace.line) <= VERIFY_CONTEXT_LINES;
  const leftContext =
    leftPlace && !leftInWindow && input.leftSourceText !== undefined
      ? linesAround(input.leftSourceText, leftPlace.line, TRAVEL_LEFT_CONTEXT_LINES)
      : "";
  return {
    travelTime: input.candidate.basis ?? "",
    reading: input.candidate.reason,
    timeCue: describeTimeCue(
      input.rightLineText ?? "",
      input.aiMarkers?.get(sceneTimeMarkerKey(rightPlace.filePath, rightPlace.line))
    ),
    leftContext,
    // 承認待ちの距離を使った候補だけ、判定に1文足す（travel 1.1）。使わない候補は 1.0 の文面
    ...(input.candidate.pendingDistance ? { pendingDistance: true } : {}),
  };
}

/**
 * 体と心の照合から来た候補の、判定へ渡す材料（identity 1.0）。ほかの候補なら undefined。
 * 心と体の記録（`basis`）とコードの読み（`reason`）。どちらもコードが組んだ文
 */
export function identityVerifyMaterialOf(
  candidate: Pick<ContradictionCandidate, "origin" | "basis" | "reason">
): IdentityVerifyMaterial | undefined {
  if (factVerifySourceOf(candidate) !== "identity") return undefined;
  return { record: candidate.basis ?? "", reading: candidate.reason };
}

/**
 * 死亡後の登場から来た候補の、判定へ渡す材料（death 1.0）。ほかの候補なら undefined。
 *
 * 判定は後ろ側（あとで出てくる箇所）の ±5行しか見ないので、死亡の箇所（第2話7行目
 * 「祖母のハツが息を引き取った」）が窓の外にあると、誰がどう死んだと書かれたかを本文で
 * 確かめられない。窓の外なら、その前後も渡す（移動の照合の前側の前後と同じ組み方）
 */
export function deathVerifyMaterialOf(input: {
  candidate: Pick<ContradictionCandidate, "origin" | "reason">;
  /** 死亡の事実の本文の場所。資料由来なら省略 */
  leftPlace?: FactPlace;
  /** 死亡の事実が書かれた本文（ファイルまるごと）。読めなければ省略 */
  leftSourceText?: string;
  /** あとで出てくる事実の本文の場所（判定の窓の中心） */
  rightPlace: FactPlace;
}): DeathVerifyMaterial | undefined {
  if (factVerifySourceOf(input.candidate) !== "death") return undefined;
  const { leftPlace, rightPlace } = input;
  const leftInWindow =
    leftPlace !== undefined &&
    leftPlace.filePath === rightPlace.filePath &&
    Math.abs(leftPlace.line - rightPlace.line) <= VERIFY_CONTEXT_LINES;
  const deathContext =
    leftPlace && !leftInWindow && input.leftSourceText !== undefined
      ? linesAround(input.leftSourceText, leftPlace.line, TRAVEL_LEFT_CONTEXT_LINES)
      : "";
  return { reading: input.candidate.reason, deathContext };
}

/**
 * 知識の照合から来た候補の、判定へ渡す材料（knowledge 1.0）。ほかの候補なら undefined。
 *
 * 判定が見る ±5行は「知った」と書かれた所のもの。**知る手だて（立ち聞き）や当て推量の断りは、
 * 口にした所の近くに書かれる**ので、そちらの前後も同じ ±5行を渡す。2つの窓が重なっても
 * 省かない——口にした行だけが窓の端に入り、その手前の断りが切れることがある
 */
export function knowledgeVerifyMaterialOf(input: {
  candidate: Pick<ContradictionCandidate, "origin" | "reason" | "subject">;
  /** 口にした台詞の本文の場所 */
  leftPlace?: FactPlace;
  /** その台詞が書かれた本文（ファイルまるごと）。読めなければ省略 */
  leftSourceText?: string;
  /** 人物 id → 名前 */
  names?: ReadonlyMap<string, string>;
}): KnowledgeVerifyMaterial | undefined {
  if (factVerifySourceOf(input.candidate) !== "knowledge") return undefined;
  const { leftPlace } = input;
  return {
    speaker: input.names?.get(input.candidate.subject) ?? input.candidate.subject,
    reading: input.candidate.reason,
    spokenContext:
      leftPlace && input.leftSourceText !== undefined
        ? linesAround(input.leftSourceText, leftPlace.line, VERIFY_CONTEXT_LINES)
        : "",
  };
}

/** その行の本文。範囲の外なら undefined */
export function lineTextOf(
  text: string | undefined,
  line: number
): string | undefined {
  if (text === undefined) return undefined;
  return text.split("\n")[line - 1];
}

/** 判定で分かったことを、もとの補足へ足す */
export function appendNote(note: string, explanation: string): string {
  const extra = explanation.trim();
  if (!extra) return note;
  return note.trim() ? `${note.trim()}（判定: ${extra}）` : `判定: ${extra}`;
}

/**
 * 応答からJSONの本体を取り出す。読めなければ undefined。
 *
 * 前後に説明やコードフェンスを付けるモデルがあるので、いちばん外側の
 * `{`〜`}` だけを見る（ほかの検算器と同じ切り方）。
 */
export function parseFactJsonObject(
  text: string
): Record<string, unknown> | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
