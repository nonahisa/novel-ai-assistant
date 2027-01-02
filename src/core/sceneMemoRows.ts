// 場所を比べるための正規化だけを使う。`paths` ごと取り込むと `vscode` が
// 付いてくるので、純粋な側を直に指す（`core/sceneMemo.ts` と同じ理由）
import { THEME_ORANGE } from "./themeOrange";
import { describeTargetOrdinal } from "../models/targetOffset";
import type { FindingLocationStatus } from "./findingLocation";
import { LINE_CHANGED_NOTE, unsureAimReason } from "./lineEditJournal";
import * as paths from "./pathText";
import {
  fileRanker,
  MEMO_TAG_COLORS,
  memoTagClass,
  type SceneMemo,
} from "./sceneMemo";
// 「矛盾（事実の照合）」の分類名。写さずに検知の側の定数を読む
import { FACT_CONTRADICTION_CATEGORY } from "./factContradiction";
import { SJIS_MARK_FINDING_LABEL } from "./sjisMarkFinding";
import { isMisreadFinding, MISREAD_FINDING_LABEL } from "./readingMisreadLabel";
import type { Finding, FindingCategory } from "../models/finding";

/**
 * 作者の付箋とAIの指摘を、1本の並びに混ぜる（設計書6.96.5）。
 *
 * 作者の指示（2026-09-19）：「ファイルを開いたら、そのファイルに関係する
 * 提案を種類にこだわらず、該当位置順でまとめて右側に幅を取らない感じで
 * 並べる機能が欲しい」。
 *
 * ## 混ぜるのは画面の上だけである
 *
 * 付箋は**本文の中**（`// TODO …` の行）、指摘は
 * `.aiwriter/findings.jsonl`。**置き場は分かれたままで、この線は動かさない**
 * （6.96.5）。ここがするのは、2つの列を**位置の順に一列へ並べ直す**ことだけ
 * である。
 *
 * ## なぜ `core` に置くか
 *
 * 並び順と「同じ行のまとめ方」は、**この製品が作者へ約束した順序**である
 * （話数 → 行。種類では分けない）。パネルの中に書くと `vscode` 抜きでは
 * 試せず、画面を動かさないと崩れに気づけない。純粋な関数にしておけば、
 * 単体テストが毎回見張る。
 */

/**
 * 指摘を、いまの本文の場所へ結び付けたもの。
 *
 * `Finding.file` は**作品フォルダーからの相対パス**で、`hintLine` は
 * 検知した日の行番号である。どちらもそのままでは開けないので、
 * **絶対パスと探し直した行**を呼び出し側（パネル）が添える
 * （`core/findingLocation.ts` の `locateFindings` が行を出す）。
 */
export interface PlacedFinding extends Finding {
  /** 本文の在りか。押したらここへ飛ぶ */
  filePath: string;
  /** いまの本文での行（1始まり）。**保存してある `hintLine` ではない** */
  line: number;
  /** 探し直した結果。`changed` なら、行が書き換わっていて当てられないことを添える */
  located?: FindingLocationStatus;
}

/**
 * 編集者の提案を、いまの本文の場所へ結び付けたもの（作者の指示 2026-11-08
 * 「編集からの提案も校正メモにうつしてください」。設計書6.96.5）。
 *
 * **指摘（`PlacedFinding`）とは別の形にする。** 指摘の［直す］は
 * `applyFinding` の道を通り、提案の［採る］は `acceptProposal` の道を通る。
 * 同じ形に混ぜると、提案が指摘の適用処理に掴まれて壊れる（6.11.1 と同じ理由）。
 *
 * **置き場は `proposals.jsonl` のまま**（5.7.5.8）。指摘の置き場には写さない。
 */
export interface PlacedProposal {
  /** 台帳の提案の番号（`proposals.jsonl` の `id`） */
  id: string;
  /** 本文の在りか（作品フォルダーと台帳の相対パスを繋いだもの） */
  filePath: string;
  /** 台帳の相対パス（採るときに `acceptProposal` へそのまま渡す） */
  file: string;
  /**
   * 台帳の行（1始まり）。**画面では探し直さない**——採る側（`acceptProposal`）がこの行と
   * `lineText` で照らす。行がずれて採る側が移した先で当てるときも、ここは台帳の行のまま
   */
  line: number;
  original: string;
  target: string;
  /** 原文の中で直す語が始まる位置（台帳の `targetOffset`）。採るときそのまま渡す。無ければ最初に出る語 */
  targetOffset?: number;
  /** どの検知から出たか（台帳の `category`）。窓の作りが古い提案を、採るときに見分ける（6.8.9） */
  category?: string;
  suggestion: string;
  /** 画面に出す理由（「編集者の修正：…」「（kmizu の提案）」まで添えたもの） */
  reason: string;
  /** 直した案が空＝意見だけ（［読んだ］で片づける。本文は変えない） */
  opinionOnly: boolean;
  /**
   * 提案を出した時刻（台帳の `time`）。採るとき、これより前に当てた同じ行の直しは
   * たどらない（設計書6.96.5。`LineEditJournal.carry` の `since`）
   */
  time?: string;
  /**
   * 届いたときの行の文（台帳の `lineText`。1.15.8〜）。採るとき `acceptProposal` へそのまま渡し、
   * 行のずれを探す手がかりにする（設計書6.96.5）。古い台帳の行には無い
   */
  lineText?: string;
  /** 届いたときの、提案の行より上のメモでない行の数（台帳の `bodyLine`）。`lineText` と一緒に渡す */
  bodyLine?: number;
  /** 同じ数の確かめ専用の控え（台帳の `bodyLineAt`）。`lineText` と一緒に渡す */
  bodyLineAt?: number;
}

/** 校正・メモパネルで、編集者の提案に付ける種類の名前（札と絞り込みの言葉） */
export const EDITOR_PROPOSAL_TAG = "編集者の提案";

/** 一覧に並ぶ1行。**付箋・指摘・編集者の提案のどれか1つ**で、混ざった型は作らない */
export type NoteRow =
  | {
      kind: "memo";
      filePath: string;
      line: number;
      /** 直前の行と同じ場所か。**同じなら、場所の表示をまとめる**（6.96.5） */
      sameLine: boolean;
      memo: SceneMemo;
    }
  | {
      kind: "finding";
      filePath: string;
      line: number;
      sameLine: boolean;
      finding: PlacedFinding;
    }
  | {
      kind: "proposal";
      filePath: string;
      line: number;
      sameLine: boolean;
      proposal: PlacedProposal;
    };

/**
 * 同じ行に並んだときの前後。**作者が書いたものを先に読ませる**。
 * 人（編集者）が書いた提案は、機械の指摘より先に置く
 */
function kindRank(row: NoteRow): number {
  if (row.kind === "memo") return 0;
  return row.kind === "proposal" ? 1 : 2;
}

/**
 * 付箋と指摘を、**話数 → 行**の順で一列にする（設計書6.96.5）。
 *
 * **種類で分けない。** 作者が直すときの順序は種類ではなく本文の順である
 * ——誤字を全部直してから推敲を全部見る、という直し方を人はしない。
 *
 * @param fileOrder 話数順のファイルの並び（走査の結果を持つ側が渡す）。
 *   ここに無いファイルは後ろへ回る（**捨てない**）
 * @param proposals 編集者の提案（作者モードだけ。2026-11-08）。種類で分けず同じ並びに入れる
 */
export function mergeNoteRows(
  memos: readonly SceneMemo[],
  findings: readonly PlacedFinding[],
  fileOrder?: readonly string[],
  proposals: readonly PlacedProposal[] = []
): NoteRow[] {
  const rows: NoteRow[] = [
    ...memos.map<NoteRow>((memo) => ({
      kind: "memo",
      filePath: memo.filePath,
      line: memo.line,
      sameLine: false,
      memo,
    })),
    ...findings.map<NoteRow>((finding) => ({
      kind: "finding",
      filePath: finding.filePath,
      line: finding.line,
      sameLine: false,
      finding,
    })),
    ...proposals.map<NoteRow>((proposal) => ({
      kind: "proposal",
      filePath: proposal.filePath,
      line: proposal.line,
      sameLine: false,
      proposal,
    })),
  ];

  // **届いた順を最後の決め手にする。** 同じ行に同じ種類が2件来たとき、
  // 並べ直すたびに上下が入れ替わると、押そうとした行が逃げる
  return markSameLine(sortNoteRows(rows, fileOrder));
}

/** 位置の前後。負なら a が前（`core/sceneMemo.ts` の並べ方と同じ） */
function comparePlace(
  rank: (filePath: string) => number,
  a: { filePath: string; line: number },
  b: { filePath: string; line: number }
): number {
  return rank(a.filePath) - rank(b.filePath) || a.line - b.line;
}

/**
 * 「次へ」「戻る」で回る先（設計書6.96.5）。
 *
 * **付箋だけでなく、AIの指摘も回る。** 作者が直したい順は、付箋と指摘を
 * 分けた順ではなく**本文の順**である——一覧を位置順に混ぜておきながら、
 * 飛ぶときだけ付箋しか止まらないのでは、混ぜた意味が半分になる。
 *
 * **末尾なら先頭へ回る**（付箋だけのころと同じ。`nextMemo`）。起点が
 * 無い（どこも開いていない）ときは先頭を返す。
 *
 * @param rows `mergeNoteRows` を通したもの（並べ替えはここでもう一度する
 *   ——パネルは「いま開いている話を先頭へ」入れ替えたものを持っており、
 *   その並びで飛ぶと話をまたいだ順序が狂う）
 */
export function nextNoteRow(
  rows: readonly NoteRow[],
  current: { filePath: string; line: number } | null,
  fileOrder?: readonly string[]
): NoteRow | undefined {
  const sorted = sortNoteRows(rows, fileOrder);
  if (sorted.length === 0) return undefined;
  if (!current) return sorted[0];
  const rank = fileRanker(rows, fileOrder);
  return (
    sorted.find((row) => comparePlace(rank, row, current) > 0) ?? sorted[0]
  );
}

/** いまの位置の前の1件。**先頭なら末尾へ回る** */
export function prevNoteRow(
  rows: readonly NoteRow[],
  current: { filePath: string; line: number } | null,
  fileOrder?: readonly string[]
): NoteRow | undefined {
  const sorted = sortNoteRows(rows, fileOrder);
  if (sorted.length === 0) return undefined;
  if (!current) return sorted[sorted.length - 1];
  const rank = fileRanker(rows, fileOrder);
  const before = sorted.filter((row) => comparePlace(rank, row, current) < 0);
  return before.length > 0
    ? before[before.length - 1]
    : sorted[sorted.length - 1];
}

/** 話数 → 行の順（同じ行なら付箋が先）。**飛ぶ順序はいつもこれ** */
function sortNoteRows(
  rows: readonly NoteRow[],
  fileOrder?: readonly string[]
): NoteRow[] {
  const rank = fileRanker(rows, fileOrder);
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        comparePlace(rank, a.row, b.row) ||
        kindRank(a.row) - kindRank(b.row) ||
        a.index - b.index
    )
    .map((entry) => entry.row);
}

/**
 * 直前と同じ場所の行に印を付ける。
 *
 * **画面は場所の表示（「第3話　18行目」）を1度だけ出す**ので、2件目から
 * 行が下にぶら下がって見える。まとめるのは表示だけで、行そのものは減らない。
 *
 * **並びを変えたあとにも呼べる**ようにしてある。パネルは「いま開いている話 →
 * その他」で二分するが、この並べ方はファイル単位で切るので、同じ場所の行が
 * 離れ離れになることはない。
 */
export function markSameLine(rows: readonly NoteRow[]): NoteRow[] {
  let previous = "";
  return rows.map((row) => {
    // **行番号を先に置く**（`memoKey` と同じ理由）。道の中に区切りと同じ
    // 文字があっても、数字が先なら最初の区切りで必ず割れる
    const key = `${row.line}:${paths.pathKeyForComparison(row.filePath)}`;
    const sameLine = key === previous;
    previous = key;
    return { ...row, sameLine };
  });
}

/**
 * いま開いている話の行を、先頭へ寄せる（設計書6.40。0.74.11）。
 *
 * 書いている場面のものが下のほうにあると、横に並べた意味が薄れる。
 *
 * **塊のまま動く。** 並びはファイル単位で切れているので、同じファイルの
 * 行どうしの順番は変わらない（話数の順で下のほうにあった話でも、
 * 中の並びはそのままで頭へ来る）。
 *
 * `currentKey` は **`pathKeyForComparison` を通した**形で渡す
 * （大文字小文字や区切りの違いで同じ話を別物にしないため）。
 * 開いている話が無ければ、並びは1つも動かない。
 *
 * **パネルの private メソッドだった**ものを、0.74.11 で外へ出した。
 * この並べ方は作者への約束（開いている話が先頭）なのに、画面を動かす
 * まで崩れに気づけない場所にあった。
 */
export function currentFirst<T extends { filePath: string }>(
  rows: readonly T[],
  currentKey: string | null
): T[] {
  if (!currentKey) return [...rows];
  const here = rows.filter(
    (row) => paths.pathKeyForComparison(row.filePath) === currentKey
  );
  const rest = rows.filter(
    (row) => paths.pathKeyForComparison(row.filePath) !== currentKey
  );
  return [...here, ...rest];
}

/**
 * 画面へ出す並びを整える（設計書6.40。0.74.11）。
 *
 * **順番が決まっている。** 先に「いま開いている話を先頭へ」、そのあとで
 * 「直前と同じ場所」の印を付け直す。逆にすると、**先頭へ来た行の印が
 * 入れ替え前のまま残る**——下のほうで2件目だった行が先頭に立っても
 * 「直前と同じ場所」を名乗り、場所の表示が消えたまま出る。
 *
 * `visibleRows()` が呼び分けていたこの順序を、1つの関数にまとめて
 * 試験で見張る（画面を動かさないと崩れに気づけない場所から出した）。
 */
export function arrangeRows(
  rows: readonly NoteRow[],
  currentKey: string | null
): NoteRow[] {
  if (!currentKey) return [...rows];
  return markSameLine(currentFirst(rows, currentKey));
}

/**
 * 指摘の種類の呼び名。
 *
 * **並べるためではなく、どこから来た指摘かを作者へ伝えるためにある**
 * （6.96.5。種類で並べ替えはしない）。知らない種類は「指摘」と呼ぶ——
 * 検知の機能が増えても、画面が空欄を出さないようにするため。
 */
export const FINDING_CATEGORY_LABELS: Record<FindingCategory, string> = {
  typo: "誤字",
  notation: "表記ゆれ",
  proofread: "推敲",
  contradiction: "矛盾",
  deviation: "プロット逸脱",
  other: "指摘",
};

export function findingCategoryLabel(category: FindingCategory): string {
  return FINDING_CATEGORY_LABELS[category] ?? FINDING_CATEGORY_LABELS.other;
}

/**
 * その指摘の呼び名。**記録してある分類名を先に使う**（設計書6.88.9）。
 *
 * 「矛盾」と「矛盾（事実の照合）」はどちらも種類が `contradiction` だが、
 * 作者はこの2つを並行させて見比べる。種類の呼び名だけで出すと、画面の上で
 * 一緒くたになる。古い記録（分類名を残していなかったころ）は種類から決める。
 */
export function findingLabelOf(finding: {
  category: FindingCategory;
  label?: string;
}): string {
  return finding.label || findingCategoryLabel(finding.category);
}

/**
 * 指摘の種類ごとの色。**指摘の色を書くのはここだけ**（設計書6.96.5）。
 *
 * **種類ごとに分ける**（作者の要望 2026-10-04「推敲や誤字脱字等で色分けして
 * ください」「表示ジャンルすべてです」）。0.98.9 までは「並びを種類で分けない
 * なら色も分けない」として1色（紫）にしていたが、一覧を流し見して種類を
 * 拾えないと作者が困った。並びは今までどおり話数 → 行のまま。
 *
 * **VS Code のテーマの色（グラフの色）で受ける。** 明るい・暗い・ハイコントラストの
 * どのテーマでも、テーマの側が背景に対して読める色を持っている。`#…` は
 * テーマがその色を持たない環境のための既定（VS Code の既定の暗いテーマの値）。
 *
 * 付箋の色（`core/sceneMemo.ts` の `MEMO_TAG_COLORS`）と用語の色
 * （`core/termColors.ts`）とは別の表である。付箋は「あとで何をするか」、
 * 用語は「その語が何か」、こちらは「どの検知が挙げたか」の色。付箋の赤
 * （TODO）と誤字脱字の赤のように色相が近いものはあるが、付箋と指摘は
 * 帯の形（付箋は点線）と押せるボタンで見分けられる。**種類の名前の札は
 * 必ず残す**（色だけで見分けさせない）。
 */
export const FINDING_TONES = {
  typo: "var(--vscode-charts-red, #f14c4c)",
  notation: THEME_ORANGE,
  proofread: "var(--vscode-charts-blue, #3794ff)",
  contradiction: "var(--vscode-charts-purple, #b180d7)",
  // 「矛盾」と並行して見比べる種類（設計書6.88.9）なので、矛盾と別の色にする。
  // グラフの色は7色しか無いので、端末の色（テーマが必ず持つ）を借りる
  factContradiction: "var(--vscode-terminal-ansiMagenta, #bc3fbc)",
  deviation: "var(--vscode-charts-green, #89d185)",
  // 編集者の提案（2026-11-08 から校正・メモパネルに並ぶ）。AIの指摘と見分けるため、
  // グラフの色のうち指摘が使っていない黄色を当てる
  editorProposal: "var(--vscode-charts-yellow, #cca700)",
  // 読み間違いの見込み（設計書6.42.5）。グラフの色は使い切ったので、端末の色（テーマが必ず持つ）を借りる
  misread: "var(--vscode-terminal-ansiCyan, #11a8cd)",
  // 異字同訓（設計書6.9.4）。推敲の観点の1つなので、推敲の青に近い明るい青（端末の色を借りる）
  ijiDokun: "var(--vscode-terminal-ansiBrightBlue, #3b8eea)",
  // 知らない種類（外から置かれた指摘・これから足す検知）。勝手に強調しない
  other: "var(--vscode-charts-foreground, #cccccc)",
} as const;

export type FindingToneKey = keyof typeof FINDING_TONES;

/**
 * 分類名 → 色。**選び口に並びうる分類名はすべてここに置く**——記録する分類
 * （`core/findingSource.ts` の表）と古い記録の呼び名（`FINDING_CATEGORY_LABELS`）。
 * 足し忘れると `test/unit/core/noteTones.test.ts` が落ちる。
 */
const FINDING_LABEL_TONES: Readonly<Record<string, FindingToneKey>> = {
  誤字脱字: "typo",
  // 分類名を残していなかったころの「typo」の呼び名
  誤字: "typo",
  表記ゆれ: "notation",
  推敲: "proofread",
  // 推敲の観点の1つ（設計書6.9.4）。分類ごとに色を分ける決まりなので、推敲とは別の色
  異字同訓: "ijiDokun",
  矛盾: "contradiction",
  [FACT_CONTRADICTION_CATEGORY]: "factContradiction",
  プロット逸脱: "deviation",
  [EDITOR_PROPOSAL_TAG]: "editorProposal",
  // 保存の直前に「〓」にした字の説明（0.148.3）。AIの検知ではないので、検知の色は当てない
  [SJIS_MARK_FINDING_LABEL]: "other",
  [MISREAD_FINDING_LABEL]: "misread",
  指摘: "other",
};

/** その分類名に色が決まっているか（見張り用。画面は知らない名前も `other` で塗る） */
export function isKnownFindingLabel(label: string): boolean {
  return Object.prototype.hasOwnProperty.call(FINDING_LABEL_TONES, label);
}

/** 画面で使う印の名前（`finding-typo` など）。付箋の `memo-todo` と同じ並びに置く */
export function findingToneClass(label: string): string {
  const key = isKnownFindingLabel(label) ? FINDING_LABEL_TONES[label] : "other";
  return `finding-${key}`;
}

/**
 * 画面へ渡す指摘の色（`--novelai-finding-typo` などになる）。
 *
 * 付箋の色（`memoColorVars`）と違って明暗を選ばない——テーマの色そのものを
 * 渡すので、テーマが変われば画面の側で追う
 */
export function findingToneVars(): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(FINDING_TONES)) {
    vars[`finding-${key}`] = value;
  }
  return vars;
}

/**
 * 画面が規則を持つべき印の名前すべて（付箋の種類と指摘の種類）。
 *
 * **画面の CSS はこれから組む**（`views/sceneMemoPanelHtml.ts`）。手で
 * 並べると、種類を足したときに規則だけ抜けて、その種類が色無しで出る
 */
export function noteToneClasses(): string[] {
  return [
    ...Object.keys(MEMO_TAG_COLORS).map((kind) => `memo-${kind}`),
    ...Object.keys(FINDING_TONES).map((key) => `finding-${key}`),
  ];
}

/**
 * 絞り込みの選び口の項目 → 印の名前。
 *
 * 付箋のタグは付箋の色、指摘の種類は指摘の色。同じ語が両方にあれば
 * 選び口の項目は1つなので、付箋の色を使う（並びも付箋が先）
 */
export function tagTonesOf(
  memoTags: readonly string[],
  findingLabels: readonly string[]
): Record<string, string> {
  const tones: Record<string, string> = {};
  for (const tag of memoTags) tones[tag] = memoTagClass(tag);
  for (const label of findingLabels) {
    if (!Object.prototype.hasOwnProperty.call(tones, label)) {
      tones[label] = findingToneClass(label);
    }
  }
  return tones;
}

/**
 * 指摘の1行に出す文。
 *
 * **直し方があるなら、それを主文にする**（「見つめてた」→「見つめていた」）。
 * 矛盾と逸脱は直し方を出さないので、そのときは理由が主文になる——
 * 「どうする指摘なのか」が一目で分かる側を先に置く。
 */
export function findingHeadline(finding: Finding): string {
  // 同じ行に同じ見た目の指摘が並ぶときだけ、何番目の語かを添える
  return plainHeadline(finding) + describeTargetOrdinal(finding);
}

function plainHeadline(finding: Finding): string {
  // 読み間違いの見込み（設計書6.42.5）は、修正案（振るルビの記法）より「エンジンがどう読むか」が主文
  if (isMisreadFinding(finding) && finding.message) return finding.message;
  if (finding.suggestion && finding.target) {
    return `「${finding.target}」→「${finding.suggestion}」`;
  }
  return finding.message || finding.original;
}

/**
 * 編集者の提案の1行に出す文（主文）。
 *
 * 直しの提案は直し方を主文にする（指摘の `findingHeadline` と同じ形）。
 * 意見だけの提案は直し方が無いので、意見（理由）が主文になる。
 */
export function proposalHeadline(proposal: PlacedProposal): string {
  if (!proposal.opinionOnly && proposal.target) {
    return `「${proposal.target}」→「${proposal.suggestion}」${describeTargetOrdinal(proposal)}`;
  }
  return proposal.reason || proposal.original;
}

/** 編集者の提案の主文の下に添える補足。主文と同じものは繰り返さない */
export function proposalNote(proposal: PlacedProposal): string {
  if (proposal.opinionOnly) return "編集者の意見です（本文は変わりません）";
  return proposal.reason === proposalHeadline(proposal) ? "" : proposal.reason;
}

/** 主文の下に添える補足。主文と同じものは繰り返さない */
export function findingNote(finding: Finding & Pick<PlacedFinding, "located">): string {
  const message = finding.message === plainHeadline(finding) ? "" : finding.message;
  const aim =
    finding.targetOffset === -1
      ? unsureAimReason({ ...finding, note: finding.message }, "もう一度検知してください。")
      : finding.located === "changed"
        ? LINE_CHANGED_NOTE
        : "";
  return [aim, message].filter(Boolean).join(" ");
}
