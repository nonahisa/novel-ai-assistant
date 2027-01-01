/**
 * AIの指摘を数日残すための置き場（設計書6.96）。
 *
 * **作者の指示**（2026-09-19）：「提案が一回ごとに消えるのは面倒なので、
 * 位置把握を厳にして数日保存する機能が欲しい」。
 *
 * ## ここは下書き置き場であって、台帳ではない
 *
 * 保存するのは**指摘そのもの**（どこに・何が・なぜ）と**作者の判断**だけ
 * である。設定資料・人物・伏線・章立てへは1バイトも書かないし、本文も
 * 1文字も書き換えない（6.96.2・6.96.6）。「検知結果を自動で保存しない」
 * という従来の方針が禁じていたのは、**AIの言ったことを確かめずに作者の
 * データへ流し込む**ことであって、下書きを残すことではない。
 *
 * ## 形は編集部の提案（`models/proposal.ts`）に揃える
 *
 * 1行1件の追記のみ。**本体は書き換えず、採った・退けたは別の行を足す。**
 * 同期されるファイルなので、同じ行を両方の機械が書き換える形にすると、
 * 競合したときにどちらかの記録が消える。
 *
 * ## 行番号は鍵ではない
 *
 * `hintLine` は**検知したときの行番号**にすぎない。三日ぶんの編集に
 * 耐えるため、開くたびに `original` を本文から探し直す（6.96.3、
 * `core/findingLocation.ts`）。番号（`id`）にも行を混ぜない——混ぜると、
 * 本文が1行ずれただけで同じ指摘が別物になり、退けたはずのものが復活する。
 */

import { comparesWholeLine, readLineAtDetection, readStoredTarget } from "./targetOffset";
import {
  parseFactContradictionMark,
  type FactContradictionMark,
} from "./allowedFactContradiction";

/**
 * 置き場のファイル名（`.aiwriter/` の直下）。
 *
 * **拡張機能（`features/findingStore.ts`）と MCP（`mcp/tools/proposeFinding.ts`）が
 * 同じ名前を見る。** 写しを置くと、片方だけ名前を変えた日に外から置いた指摘が
 * 画面へ届かなくなる（しかも何のエラーも出ない）。
 */
export const FINDINGS_FILE_NAME = "findings.jsonl";

/** 指摘の種類。**画面で分けるためではなく、出どころを残すため** */
export type FindingCategory =
  | "typo"
  | "notation"
  | "proofread"
  | "contradiction"
  | "deviation"
  | "other";

export interface Finding {
  /** 指摘を指すための番号。判断の記録がこれを指す */
  id: string;
  /** いつ検知したか（ISO 8601）。**期限（6.96.4）の起点** */
  time: string;
  /** 作品フォルダーからの相対パス（無理なら呼び出し側が渡した形のまま） */
  file: string;
  /**
   * 検知したときの行番号（1始まり）。
   *
   * **鍵ではなく手がかりである。** 同じ原文が何度も出るときに、
   * どれを指していたのかを決めるためだけに使う。
   */
  hintLine: number;
  /** 本文に実在するはずの原文。**探し直しの鍵はこれ** */
  original: string;
  /** `original` の中で実際に置き換える範囲。無い指摘もある（矛盾など） */
  target: string;
  /**
   * `original` の中で `target` が始まる位置（1.17.2〜）。無ければ最初に出る語。
   * 同じ語が1行に並ぶ行の指摘だけが持ち、そのとき `original` は行ぜんたい
   * （`models/targetOffset.ts`）。
   *
   * 番号（`id`）には、**この欄があるときだけ**混ぜる。同じ行の指摘は原文も直す語も同じに
   * なるので、混ぜないと1件に畳まれる。欄の無い指摘の番号は変わらない。
   *
   * **ファイルにはこの名前で書かない**（`toStoredTarget`。古い版が別の語へ当てないため）
   */
  targetOffset?: number;
  /**
   * 検知したときの行ぜんたい（`models/targetOffset.ts`）。コードが窓を組む指摘のうち、同じ語が
   * 行に2つ以上あるものだけが持つ。**番号（`id`）には混ぜない**（前の採否の記録が効かなくなる）。
   * 無い記録（1.17.2 まで）は、今までどおり原文だけで照らす
   */
  lineAtDetection?: string;
  /** 置き換えた後。無い指摘もある（矛盾・逸脱は直し方を出さない） */
  suggestion: string;
  /** 原文の直前にあった本文。同じ語が何度も出る作品で絞るため */
  before: string;
  /** 原文の直後にあった本文 */
  after: string;
  /** なぜ挙げたか。作者が判断するための材料 */
  message: string;
  /** どの検知から出たか */
  category: FindingCategory;
  /**
   * 記録したときの**分類名**（提案パネルのタブの名前。「矛盾（事実の照合）」など）。
   *
   * **`category` だけでは足りない**（設計書6.88.9）。「矛盾」と
   * 「矛盾（事実の照合）」はどちらも `contradiction` だが、作者はこの2つを
   * **並行させて見比べる**と決めてある。種類しか残さないと、戻したときに
   * 片方のタブへ混ざり、比べるという目的そのものが成り立たない。
   *
   * 古い記録には無いので空のこともある（そのときは種類から決める）。
   */
  label: string;
  /**
   * 左右に並べて見せる指摘（矛盾・プロット逸脱）。置き換えの指摘には無い。
   *
   * **見出しごと残す。** 矛盾は「設定では／本文では」、逸脱は
   * 「プロットでは／この話では」で言葉が違う。決め打ちで組み直すと、
   * 逸脱の指摘が「設定では」と読める形で戻ってしまう。
   */
  compared?: FindingComparison;
  /**
   * どのAIが出した指摘か（設計書6.49.7）。
   *
   * **作者が採った率をモデルごとに数えるために要る。** 置き場から戻した
   * 指摘を何日か後に採ったとき、その時点の割当を引くと、あいだに割当を
   * 替えていれば別のモデルの手柄になる。出したときに控えておく。
   *
   * **番号（`id`）には混ぜない。** 同じ箇所の同じ直しを別のモデルが出したら、
   * 作者にとっては同じ指摘である（二重に並べない）。
   *
   * 0.89.6 までの記録には無い（そのときは数えない）。
   */
  producer?: FindingProducer;
  /**
   * 外から置かれた指摘か（MCP `novel.propose` の `kind: "finding"`。作者の裁定、2026-10-01）。
   *
   * **無ければ、拡張機能の中のAIが出したもの。** 外部AI（Claude Code など）が
   * 内部AIの代わりに回した指摘を、提案パネルの行で見分けられるように持つ。
   * `producer` とは分ける——あちらは採った率を数える鍵で、モデル名が分からない
   * ときは持てない。こちらは名乗り（接続元）だけでも持つ。
   *
   * **番号（`id`）には混ぜない。** 同じ箇所の同じ直しを中と外の両方が出したら、
   * 作者にとっては同じ指摘である。
   */
  origin?: FindingOrigin;
  /**
   * 置いたときの本文の指紋（設計書5.4.4）。外から置いた指摘だけが持つ。
   *
   * **当てるかどうかの鍵ではない。** 位置は開くたびに原文で探し直し
   * （6.96.3）、当てる直前にもう一度原文を照らす。ここは「置いたあとで
   * 原稿が変わったか」を作者に添えて見せるためにある——1つ当てただけで
   * 同じ話の残りが全部止まる形にはしない。
   */
  fingerprint?: FindingFingerprint;
  /**
   * 矛盾検知（事実の照合）の食い違いの中身（設計書6.88.8）。**これがある行にだけ
   * ［これは意図的］を出す**。上の `fingerprint`（本文の指紋）とは別物。
   *
   * **番号（`id`）には混ぜない**（番号の作り方を変えると、前に退けた記録が効かなくなる）。
   * 1.15.7 までの記録には無い
   */
  fact?: FactContradictionMark;
}

/** 指摘を出したAI（`Finding.producer`） */
export interface FindingProducer {
  providerId: string;
  model: string;
}

/** 外から置いた指摘の出どころ（`Finding.origin`） */
export interface FindingOrigin {
  kind: "external";
  /** 接続元の名乗り（`claude-code` など）。**自己申告**なので身元の証明ではない */
  client: string;
  /** 置いた側が申告したモデル名。分からなければ空 */
  model: string;
}

/** 置いたときの本文の指紋（`Finding.fingerprint`） */
export interface FindingFingerprint {
  /** ファイル全体のハッシュ（`readTextFile` の `hash` と同じ作り方） */
  fileHash: string;
  /** 検算したチャンクのハッシュ。無ければ空 */
  chunkHash: string;
}

/**
 * 出どころを、提案パネルの行に出す言葉にする。
 *
 * 「外部AI（claude-code・claude-sonnet-4-5）」のように、**接続元とモデルを
 * 並べる**。名乗りが無ければ「名乗りなし」と書く——空にすると、何から
 * 来たのか分からない行になる。
 */
export function describeFindingOrigin(origin: FindingOrigin): string {
  const client = origin.client.trim() || "名乗りなし";
  const model = origin.model.trim();
  return model ? `外部AI（${client}・${model}）` : `外部AI（${client}）`;
}

/** 左右に並べる指摘の中身（`Finding.compared`） */
export interface FindingComparison {
  /** 左の見出し（「設定では」「プロットでは」） */
  leftLabel: string;
  left: string;
  /** 右の見出し（「本文では」「この話では」） */
  rightLabel: string;
  right: string;
  /** 補足（逸脱の行範囲など）。無ければ空 */
  note: string;
}

export type FindingStatus = "pending" | "accepted" | "dismissed";

/**
 * 作者の判断。
 *
 * **指摘そのものは書き換えず、これを足す。** 片方の機械で退けたものが
 * もう片方でも退くのは、この形なら自然に成立する（6.96.4）。
 */
export interface FindingDecision {
  findingId: string;
  time: string;
  /**
   * `accepted`＝採った（本文へ当てた） / `dismissed`＝退けた /
   * **`pending`＝戻した**（判断そのものを取り消した）。
   *
   * **3つ目が要る。** 適用を「戻す」と本文は元へ返るのに、置き場には
   * 「採った」が残ったままになり、その指摘は二度と一覧へ出てこなかった。
   * 追記しかしない作りなので、取り消しも**打ち消す行を足す**形でしか
   * 書けない（前の行を書き換えると、そこが同期の衝突点になる）。
   */
  status: FindingStatus;
  /** 作者の覚え書き。無ければ空 */
  note: string;
  /**
   * 当てた書き換えの控え（`FindingEdit`）を一緒に残した「採った」。**控えが無ければ、欠けたと分かる**
   * （1.17.2 までに当てたものは控えを持たないので、これが無いと見分けられない）
   */
  edited?: true;
}

/**
 * 原稿箱の取り込み（MCP `outbox.import`。設計書6.115）が判断の行に残す覚え書き。
 *
 * **ここに1つだけ置く。** 覚え書きを書く側（`core/outboxImport.ts`）と、提案パネルの
 * 「当てたもの」（`core/appliedFindings.ts`。誰がどこで当てたかを覚え書きから読む）が
 * 同じ文字列を見る。写しを置くと、片方の言い回しを直した日に「当てたもの」から
 * 黙って消える。モデルへ置いたのは、書く側が `fs` を静的に読む
 * `mcp/tools/outbox.ts` だった頃に、画面の側から import できなかったため
 * （ブラウザ版の束が起動時に落ちる。実装ルール7）。いまはどちらも `core` にある。
 */
export const OUTBOX_DECISION_NOTES = {
  /** ［直す］——AIの修正案を出先で当てた */
  fix: "出先で直した",
  /** ［済み］——本文には触れていない */
  done: "出先で済みにした",
  /** ［採らない］ */
  reject: "出先で採らなかった",
  /** ［自分で直す］の元のAIの指摘（本文に入ったのは作者の文で、AIの修正案ではない） */
  editOriginal: "出先で自分で直した",
  /** ［自分で直す］で足した、作者の文の置き換えの行 */
  authorEdit: "出先で作者が自分の文に置き換えた",
} as const;

/**
 * 提案パネルの［直した］（作者の知らせ 2026-12-06。設計書6.96.5）が判断の行に残す覚え書き。
 *
 * 判断は `accepted`（採った）で残す。**新しい印の値は足さない**——知らない値の行は
 * `parseFindingLines` が捨てるので、古い版の機械の片づけ（`prune`）で行ごと消える。
 * 覚え書きで見分けるので、「当てたもの」（`appliedByOf` は知らない覚え書きを並べない）にも
 * 出ない。原稿箱の［済み］（`OUTBOX_DECISION_NOTES.done`）と同じ作り
 */
export const FINDING_FIXED_BY_AUTHOR_NOTE = "提案パネルで直したと印を付けた";

/**
 * その判断が提案パネルの［直した］か。**「採った（本文へ当てた）」と混ぜない**ために、
 * 読む側（タイムライン・MCP の `pending.list`・開いたときの戻し）はここで見分ける
 */
export function isFixedByAuthorDecision(
  decision: Pick<FindingDecision, "status" | "note"> | undefined
): boolean {
  return decision?.status === "accepted" && decision.note === FINDING_FIXED_BY_AUTHOR_NOTE;
}

/**
 * 矛盾検知（事実の照合）の［これは意図的］（設計書6.88.8）が判断の行に残す覚え書き。
 *
 * 判断は `dismissed`（退けた）で残す（新しい印の値を足さない理由は
 * `FINDING_FIXED_BY_AUTHOR_NOTE` と同じ）。**次の実行を抑えるのは容認リストの指紋**で、
 * この判断の番号ではない。番号は引用だけから作るので、番号で抑えると同じ行の別の
 * 食い違いまで隠れる——`FindingStore.dismissedIds` はこの覚え書きの判断を数えない
 */
export const FINDING_INTENTIONAL_NOTE = "意図的な食い違いとして登録した";

export function isIntentionalDecision(
  decision: Pick<FindingDecision, "status" | "note"> | undefined
): boolean {
  return decision?.status === "dismissed" && decision.note === FINDING_INTENTIONAL_NOTE;
}

/**
 * 当てた指摘と同じ番号の指摘が、行の変わったあとの検知でまた挙がったときに足す判断の行の覚え書き。
 *
 * 「よい。よい。」の1つめを当てて検知し直すと、残った1つは原文も直す語も1つめと同じで、番号も同じに
 * なる。「採った」が残ったままだと、校正・メモパネルから隠れる。作者の操作ではないので、
 * タイムラインには出さない
 */
export const FINDING_FOUND_AGAIN_NOTE = "同じ行の別の語の指摘として、また挙がった";

/**
 * 製品が本文の1行を書き換えた控え（1.17.3〜。設計書6.8.9）。**書き換え1回につき1行だけ**足す。
 *
 * 指摘の行は書き直さず、読むときに控えを順にたどって、残りの指摘の指す所と［戻す］の手がかりを
 * 計算する（`core/findingEdits.ts` の `resolveStoredFindings`）。指摘ごとに控えると、1行に
 * 60個並ぶ行で 110KB の置き場が 8.8MB になった。
 *
 * **古い版はこの種類の行を知らず、読み飛ばす**（`parseFindingLines` が捨てる）。元の指摘の行は
 * 変えないので、古い版での動きは控えの無いときと同じになる
 */
export interface FindingEdit {
  /** 書き換えた時刻。**たどる順はこれで決める**（同期で行が混ざると、置き場の並びは当てにならない） */
  time: string;
  /** `Finding.file` と同じ表記 */
  file: string;
  /** 書き換えた行（1始まり）。**行を見分ける鍵ではない**（見分けるのは文） */
  line: number;
  /** その行の中で書き換えた位置 */
  at: number;
  removed: string;
  inserted: string;
  /** 書き換えた後の行ぜんたい。書き換える前の行は、ここから計算で出す（`lineBeforeOf`） */
  after: string;
  /** この書き換えで当てた・戻した指摘。編集者の提案など、置き場に無いものなら無い */
  by?: { id: string; act: "applied" | "undone" };
  /** 書き換える前の行と同じ文の行が、本文にほかにもあった。文だけでは、どの行の指摘か決められない */
  twin?: true;
  /**
   * 文だけでは「この行の・この語」と言い切れない指摘の、書き換える前の行での直す語の位置
   * （番号 → 0始まり）。行ぜんたいを持たない指摘（同じ語が行に1つだけ）と、`twin` の行の指摘。
   * `-1` は、どの行の指摘か決められなかった
   */
  targets?: Record<string, number>;
  /**
   * 書き換えた行の、前後の中身のある行（`Finding.before`・`after` と同じ取り方）。**書き換える前か後の
   * 行と同じ文の行が、本文にほかにもあるときだけ持つ。** 同じ文の行の指摘は番号も同じになり、指摘の行の
   * 前後の文は、最後に記録した行のものしか残っていない
   */
  beside?: { before: string; after: string };
}

/** 当てた所。修正案を入れた位置と、当てた直後の行ぜんたい（［戻す］の手がかり） */
export interface FindingAppliedPlace {
  at: number;
  line: string;
}

export type FindingLine =
  | ({ kind: "finding" } & Finding)
  | ({ kind: "edit" } & FindingEdit)
  | ({ kind: "decision" } & FindingDecision);

/** 指摘と判断を突き合わせた、いまの状態 */
export interface FindingView extends Finding {
  status: FindingStatus;
  /** いま効いている判断（最後の1件）。一覧・採否はこれを見る */
  decision?: FindingDecision;
  /**
   * その指摘に付いた判断を全部、**起きた順**（ファイルの並び）に。
   *
   * タイムラインの欄（設計書6.119.1）が1回ずつの採否を並べるために持つ。
   * `decision` だけだと、［適用］→［戻す］で「採った」の回が消え、欄の
   * その回の行が操作ログの「反映した」に替わっていた（作者の裁定
   * 2026-11-06 夕「「採った」のまま残す」）。**ファイルの形は変えていない**——
   * 判断の行はもともと追記で全部残っており、ここで畳まずに並べるだけ。
   * 手で組み立てた値には無いことがある（そのときは `decision` だけを見る）。
   */
  decisions?: FindingDecision[];
  /** 当てた所。控え（`FindingEdit`）から計算する。**いま「採った」のときだけ意味がある** */
  applied?: FindingAppliedPlace;
  /**
   * 控えをたどって指す所を写した指摘の、写した後の行ぜんたい。**いまの行がこれと一字でも違えば
   * 当てない。** 同じ文の行がほかにもあるなら、前後の行で1つに決まるときだけ当てる
   */
  carriedLine?: string;
  /**
   * 直す語が、製品のほかの直しでもう行に無い。**本文のどこにも無いことにする**——原文だけで探すと、
   * 同じ字を含む別の行へ移る
   */
  gone?: true;
  /** 同じ行の別の直しと重なって写せなかった。並べるが、当てるのは理由を出して断る */
  overlapped?: true;
  /**
   * 検知を書き終える少し前に製品が書き換えた行。いまの行がこれと同じなら、検知が書き換えの前の
   * 本文を読んでいたおそれがあり、どの語か決められない（`carryAroundDetection` と同じ決まり）
   */
  suspectLine?: string;
  /**
   * 同じ検知が、同じ文の別の行も指していた（番号は文の中身から作るので、2か所が1件に畳まれる）。
   * 片方が消えても、残りも指摘された所なので、そちらを指してよい
   */
  twinPlace?: true;
}

const CATEGORIES: ReadonlySet<string> = new Set<FindingCategory>([
  "typo",
  "notation",
  "proofread",
  "contradiction",
  "deviation",
  "other",
]);

/**
 * 指摘の番号を作る。
 *
 * **同じ指摘が二度出ても1件で済むようにする。** 検知を何度走らせても
 * 同じ場所・同じ直しなら同じ番号になるので、一覧が同じもので埋まらない。
 *
 * **行番号を含めない**（6.96.3）。含めると、本文を1行足しただけで
 * 同じ指摘が別の番号になり、退けた記録が効かなくなる。
 *
 * **分類名（`label`）は含める。** 「矛盾」と「矛盾（事実の照合）」は
 * 同じ本文の同じ箇所を、別の根拠で挙げることがある。種類だけで番号を
 * 作ると2つが1件に潰れ、**並行して見比べる**（6.88.9）ができなくなる。
 */
export function findingId(
  file: string,
  original: string,
  target: string,
  suggestion: string,
  category: string,
  label = "",
  /**
   * 同じ行の同じ語を見分ける位置（`Finding.targetOffset`）。**無ければ番号は今までと同じ**。
   * `-1`（決められない）も混ぜない——見分けにならず、前に見送った記録が効かなくなるだけ
   */
  targetOffset?: number
): string {
  // 絶対パスと相対パスが混ざって来るので、ファイル名だけで揃える
  // （`dismissKey` と同じ理由。同じ作品の中で名前は重ならない）
  const fileName = file.split(/[\\/]/).pop() ?? file;
  const source =
    `${fileName}|${original}|${target}|${suggestion}|${category}|${label}` +
    (targetOffset === undefined || targetOffset < 0 ? "" : `|@${targetOffset}`);
  // 短い決定的な番号。暗号用途ではないので簡単な畳み込みで足りる
  let hash = 0;
  for (const char of source) {
    hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  }
  return `f${hash.toString(36)}`;
}

/**
 * 1行1件を読む。
 *
 * **読めない行は捨てて、読める行は残す。** 同期の競合で1行が壊れたときに、
 * 無事な指摘まで見えなくしない。競合マーカーの行も落とす
 * （`core/proposalStore.ts` の `parseProposalLines` と同じ作法）。
 */
export function parseFindingLines(text: string): FindingLine[] {
  const lines: FindingLine[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(<<<<<<<|=======|>>>>>>>)/.test(line)) continue;
    try {
      const parsed = toFindingLine(JSON.parse(line));
      if (parsed) lines.push(parsed);
    } catch {
      // 壊れた行は捨てる
    }
  }
  return lines;
}

function toFindingLine(value: unknown): FindingLine | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;

  if (record.kind === "finding") {
    const id = str(record.id);
    const file = str(record.file);
    const original = str(record.original);
    /*
      **原文の無い指摘は読まない。** 位置を探し直す手がかりが原文なので、
      それが無いと「どこの話か」を永久に決められない（6.96.3）。
    */
    if (!id || !file || !original) return undefined;
    return {
      kind: "finding",
      id,
      time: str(record.time),
      file,
      hintLine: typeof record.hintLine === "number" ? record.hintLine : 0,
      original,
      ...readStoredTarget(record),
      ...readLineAtDetection(record.lineAtDetection),
      suggestion: str(record.suggestion),
      before: str(record.before),
      after: str(record.after),
      message: str(record.message),
      category: toCategory(record.category),
      label: str(record.label),
      compared: toComparison(record.compared),
      producer: toProducer(record.producer),
      origin: toOrigin(record.origin),
      fingerprint: toFingerprint(record.fingerprint),
      fact: parseFactContradictionMark(record.fact),
    };
  }

  if (record.kind === "edit") return toEditLine(record);

  if (record.kind === "decision") {
    const findingId = str(record.findingId);
    const status = record.status;
    if (!findingId || !isStatus(status)) {
      return undefined;
    }
    return {
      kind: "decision",
      findingId,
      time: str(record.time),
      status,
      note: str(record.note),
      ...(record.edited === true ? { edited: true as const } : {}),
    };
  }
  return undefined;
}

/**
 * 書き換えの控え。**形が違えば行ごと捨てる**——控えが欠ければ行の文がつながらず、断る側へ倒れる。
 * 入れた字がその位置に無い控えも、書き換える前の行を出せないので捨てる
 */
function toEditLine(record: Record<string, unknown>): FindingLine | undefined {
  const { time, file, line, at, removed, inserted, after, by, twin, targets, beside } = record;
  if (typeof time !== "string" || Number.isNaN(Date.parse(time))) return undefined;
  if (typeof file !== "string" || !file || !isPosition(line) || !isPosition(at)) return undefined;
  if (typeof removed !== "string" || typeof inserted !== "string" || typeof after !== "string") return undefined;
  if (!after.startsWith(inserted, at) || /[\r\n]/u.test(removed + after)) return undefined;
  const found: Record<string, number> = {};
  if (targets !== undefined) {
    if (typeof targets !== "object" || targets === null) return undefined;
    for (const [id, place] of Object.entries(targets as Record<string, unknown>)) {
      // 読めない位置は「決められない」。欄ごと捨てると、この行の指摘でないことになる
      found[id] = isPosition(place) ? place : -1;
    }
  }
  let mine: FindingEdit["by"];
  if (by !== undefined) {
    if (typeof by !== "object" || by === null) return undefined;
    const { id, act } = by as Record<string, unknown>;
    if (typeof id !== "string" || !id || (act !== "applied" && act !== "undone")) return undefined;
    mine = { id, act };
  }
  let near: FindingEdit["beside"];
  if (beside !== undefined) {
    if (typeof beside !== "object" || beside === null) return undefined;
    const sides = beside as Record<string, unknown>;
    near = { before: str(sides.before), after: str(sides.after) };
  }
  return {
    kind: "edit",
    time,
    file,
    line,
    at,
    removed,
    inserted,
    after,
    ...(mine ? { by: mine } : {}),
    ...(twin === undefined ? {} : { twin: true as const }),
    ...(targets === undefined ? {} : { targets: found }),
    ...(near ? { beside: near } : {}),
  };
}

/** 書き換える前の行 */
export function lineBeforeOf(edit: Pick<FindingEdit, "at" | "removed" | "inserted" | "after">): string {
  return edit.after.slice(0, edit.at) + edit.removed + edit.after.slice(edit.at + edit.inserted.length);
}

function isPosition(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * 指摘と判断を突き合わせる。**書き換えの控えは重ねない**——置き場を読む側は
 * `resolveStoredFindings`（`core/findingEdits.ts`）を通す（`models` は `core` の計算を呼べない）。
 *
 * **判断は後から来たものが勝つ。** 退けてから考え直して採ることもある。
 * 追記だけの作りなので、時刻の新しいほうを見る。
 */
export function resolveFindings(lines: readonly FindingLine[]): FindingView[] {
  const findings = new Map<string, Finding>();
  const history = new Map<string, FindingDecision[]>();
  const twins = new Set<string>();

  for (const line of lines) {
    if (line.kind === "finding") {
      const last = findings.get(line.id);
      // 1回の検知の記録は、時刻がそろっている（`recordFindings`）
      if (last?.time !== line.time) twins.delete(line.id);
      else if (last.hintLine !== line.hintLine) twins.add(line.id);
      /*
        **同じ番号が2回来たら、後から来たものを採る。** 提案
        （`resolveProposals`）が先勝ちなのは編集部が書くものだからで、
        こちらは同じ機能が検知し直した結果である——`hintLine` と前後の
        本文が新しいほうが、探し直しの手がかりとして確かである。
      */
      findings.set(line.id, line);
      continue;
    }
    if (line.kind === "edit") continue;
    const { kind: _kind, ...decisionOnly } = line;
    const past = history.get(line.findingId);
    if (past) past.push(decisionOnly);
    else history.set(line.findingId, [decisionOnly]);
  }
  const decisions = latestFindingDecisions(lines);

  const views: FindingView[] = [];
  for (const finding of findings.values()) {
    const decision = decisions.get(finding.id);
    views.push({
      ...finding,
      status: decision?.status ?? "pending",
      decision,
      decisions: history.get(finding.id) ?? [],
      ...(twins.has(finding.id) ? { twinPlace: true as const } : {}),
    });
  }
  return views;
}

/**
 * 番号ごとの、最後の判断（採った・退けた・戻した）。
 *
 * **指摘の行が無い判断も返す。** `resolveFindings` は指摘の行があるものしか
 * 返さないが、検知し直す前に「もう退けた番号か」を引く側（提案パネルへ渡す前の
 * 矛盾検知（事実の照合）。設計書6.88.8）は、指摘の行が書かれなかった判断
 * （原文が本文に無く `buildFinding` が組まなかった指摘への［無視］）も見る必要がある。
 * 勝ち負けの決まりは `resolveFindings` と同じものを、ここ1か所に置く。
 */
export function latestFindingDecisions(
  lines: readonly FindingLine[]
): Map<string, FindingDecision> {
  const decisions = new Map<string, FindingDecision>();
  for (const line of lines) {
    if (line.kind !== "decision") continue;
    const existing = decisions.get(line.findingId);
    /*
      **同じ時刻なら、後から書かれた行が勝つ。** 時刻はミリ秒までしか無く、
      「適用してすぐ戻す」は同じミリ秒に収まる——古いほうを残す作りだと、
      本文は元へ戻っているのに置き場は「採った」のままになり、その指摘は
      二度と一覧へ出てこない（追記しかしないので、**ファイルの並びが
      そのまま起きた順**である）。
    */
    if (!existing || !isNewer(existing.time, line.time)) {
      decisions.set(line.findingId, line);
    }
  }
  return decisions;
}

/**
 * 新しい検知に置き換わった指摘の番号（設計書6.8.9）。
 *
 * 同じ語が並ぶ行の指摘は行ぜんたいで照らすので、行が変わったあとに検知し直すと別の番号で
 * 記録される。前の記録を残すと、同じ語に2件並ぶ（「もう一度検知してください」も消えない）。
 * 行が変わっていなければ番号が同じで、記録の時刻も新しくなる——時刻の古いまま残っているのは、
 * 行の変わった前の記録だけである
 */
export function supersededFindingIds(findings: readonly Finding[]): Set<string> {
  const keyOf = (finding: Finding): string =>
    JSON.stringify([finding.file, finding.hintLine, finding.label, finding.target, finding.suggestion]);
  const newest = new Map<string, number>();
  for (const finding of findings) {
    const time = Date.parse(finding.time);
    if (Number.isNaN(time) || finding.suggestion === "") continue;
    newest.set(keyOf(finding), Math.max(time, newest.get(keyOf(finding)) ?? time));
  }
  return new Set(
    findings
      .filter(
        (finding) =>
          comparesWholeLine(finding) && Date.parse(finding.time) < (newest.get(keyOf(finding)) ?? 0)
      )
      .map((finding) => finding.id)
  );
}

/** AIが本文から写した文で番号が決まる種類（`dismissedTwinIds`） */
const TWIN_CATEGORIES: ReadonlySet<FindingCategory> = new Set(["proofread", "contradiction", "deviation"]);

/**
 * 前に退けた指摘と、引いた文の両端の句読点だけが違う、未処理の指摘（作者の知らせ 2027-01-01。矛盾・プロット逸脱は
 * 受付 T0103）。AIが引いた文を写す種類だけを見る。誤字脱字と表記ゆれの見送りは、直す語と案で覚えるので要らない。
 *
 * 番号は引いた文の字から作るので、AIが「。」まで写したかどうかで別の番号になり、退けた記録が効かない。
 * 番号の作り方を変えると前の記録が全部外れるので、読むときに照らす。作者が未処理へ戻したものは外さない。
 * ［これは意図的］は食い違いごとの登録で抑えるので、ここでは数えない（同じ文の別の食い違いまで隠れる）
 */
export function dismissedTwinIds(findings: readonly FindingView[]): Set<string> {
  const bare = (text: string): string => text.replace(/^[\s、。，．]+|[\s、。，．]+$/gu, "");
  const keyOf = (finding: Finding): string | undefined => {
    const original = bare(finding.original);
    const suggestion = bare(finding.suggestion);
    // 句読点そのものを直す案は、両端を落とすと見分けが付かない
    if (!TWIN_CATEGORIES.has(finding.category) || original === "" || original === suggestion) return undefined;
    const name = finding.file.split(/[\\/]/).pop();
    // 同じ行の同じ語を位置で見分けている指摘は、片方を退けても、もう片方は残す
    return JSON.stringify([name, finding.label, original, bare(finding.target), suggestion, finding.targetOffset ?? -1]);
  };
  const dismissed = new Set(findings.filter((one) => one.status === "dismissed" && !isIntentionalDecision(one.decision)).map(keyOf));
  dismissed.delete(undefined);
  return new Set(
    findings
      .filter((one) => one.status === "pending" && !one.decision && dismissed.has(keyOf(one)))
      .map((one) => one.id)
  );
}

/**
 * その指摘が期限切れか（設計書6.96.4）。
 *
 * **隠すためだけの判定である。** ここが `true` を返しても、ファイルからは
 * 消さない——時計のずれや、ノートPCを久しぶりに開いたときに、
 * **作者が見る前に消える**のを防ぐため。消えるのは作者が明示の操作を
 * したときだけ。
 *
 * @param retentionDays 残す日数。`0` 以下なら無期限（何も隠さない）
 */
export function isFindingExpired(
  time: string,
  retentionDays: number,
  now: Date
): boolean {
  if (!(retentionDays > 0)) return false;
  const created = Date.parse(time);
  // **日時が読めない指摘は隠さない。** 消せるものより見られるほうを採る
  if (Number.isNaN(created)) return false;
  const elapsed = now.getTime() - created;
  // 未来の日時（時計のずれ）も隠さない
  if (elapsed < 0) return false;
  return elapsed > retentionDays * 24 * 60 * 60 * 1000;
}

/**
 * 片づける（＝置き場から本当に消す）対象の番号（設計書6.96.4）。
 *
 * **同じ番号が2度書かれていることがある**（記録は追記のみで、前の行を
 * 探さない）。**1行でも期限内のものがあれば残す**——`resolveFindings` は
 * 後から来たほうを採るので、期限内の行があればそれがいまの中身である。
 * 古い行だけを見て消すと、**まだ3日経っていない指摘が消える。**
 *
 * **判断の行が期限内なら、その指摘も残す。** 提案パネルの「当てたもの
 * （直近◯日）」は判断した時刻を起点に並べるので、検知の時刻だけで消すと、
 * 検知は古いが昨日当てた指摘が、欄に出ているのに［戻す］ごと消える。
 * 当てたか退けたかは区別しない——どちらも作者が最近その指摘を見た印で、
 * 退けた記録だけ先に消えると、検知し直したときに退けたはずのものが戻る。
 */
export function expiredFindingIds(
  lines: readonly FindingLine[],
  retentionDays: number,
  now: Date
): Set<string> {
  const doomed = new Set<string>();
  const alive = new Set<string>();
  for (const line of lines) {
    // 書き換えの控えは、製品が隣を直しただけで増える。作者が見た印ではないので期限を延ばさない
    if (line.kind === "edit") continue;
    if (line.kind !== "finding") {
      if (!isFindingExpired(line.time, retentionDays, now)) {
        alive.add(line.findingId);
      }
      continue;
    }
    if (isFindingExpired(line.time, retentionDays, now)) doomed.add(line.id);
    else alive.add(line.id);
  }
  for (const id of alive) doomed.delete(id);
  return doomed;
}

function isNewer(candidate: string, current: string): boolean {
  const left = Date.parse(candidate);
  const right = Date.parse(current);
  if (Number.isNaN(left)) return false;
  if (Number.isNaN(right)) return true;
  return left > right;
}

/** 判断の印。**知らない値は読まない**（勝手に「退けた」ことにしない） */
function isStatus(value: unknown): value is FindingStatus {
  return value === "accepted" || value === "dismissed" || value === "pending";
}

/**
 * 左右に並べる指摘（`Finding.compared`）を読む。
 *
 * **無い記録のほうが多い。** 置き換えの指摘（誤字脱字など）は持たないし、
 * 0.68.2 までに残した矛盾の記録にも入っていない。読めなければ
 * `undefined` を返し、戻す側が従来どおり1文で出す。
 */
function toComparison(value: unknown): FindingComparison | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const left = str(record.left);
  const right = str(record.right);
  // 左右のどちらも空なら、並べて見せる意味が無い
  if (!left && !right) return undefined;
  return {
    leftLabel: str(record.leftLabel),
    left,
    rightLabel: str(record.rightLabel),
    right,
    note: str(record.note),
  };
}

/**
 * 指摘を出したAI（`Finding.producer`）を読む。
 *
 * **片方でも欠けていれば読まない**（`undefined`）。モデルの名前だけ、
 * プロバイダだけでは、どのモデルの手柄か決められない。
 */
function toProducer(value: unknown): FindingProducer | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const providerId = str(record.providerId);
  const model = str(record.model);
  if (!providerId || !model) return undefined;
  return { providerId, model };
}

/**
 * 外から置いた印（`Finding.origin`）を読む。
 *
 * **知らない種類は読まない**（`undefined`）。読めないものを「中のAI」と
 * 見なすのは、出どころを消すのと同じだが、ここで勝手に「外部AI」と
 * 名乗らせるよりはよい——種類はいま `external` の1つしか無い。
 */
function toOrigin(value: unknown): FindingOrigin | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind !== "external") return undefined;
  return { kind: "external", client: str(record.client), model: str(record.model) };
}

/** 置いたときの指紋（`Finding.fingerprint`）を読む。ファイルの指紋が無ければ読まない */
function toFingerprint(value: unknown): FindingFingerprint | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const fileHash = str(record.fileHash);
  if (!fileHash) return undefined;
  return { fileHash, chunkHash: str(record.chunkHash) };
}

function toCategory(value: unknown): FindingCategory {
  // 知らない種類で止めない。並べる側は種類で分けないので害が無い
  return typeof value === "string" && CATEGORIES.has(value)
    ? (value as FindingCategory)
    : "other";
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}
