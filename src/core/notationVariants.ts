import { OKURIGANA_GROUPS } from "./okuriganaVariants";
import { tcyRuns } from "./tateChuYoko";
import { FULLWIDTH_DIGITS } from "./digitWidth";
import { quotedSpans, type QuotedSpan } from "./quotedSpans";
import {
  KOYOBUN_PAIRS,
  KOYOBUN_REFERENCES_FOR_EXISTING_PAIRS,
  type KoyobunPair,
  type KoyobunReference,
} from "./koyobunNotationTable";
/**
 * 表記ゆれ検知（P-13）の判定部分。
 *
 * **AIを使わない。** プロンプト設計書P-13は「ルールベースを主とし、AIは補助」
 * としている。v1はルールベースだけで完結させ、機械では決められない組
 * （「振り返る／振りかえる」のような送り仮名ゆれ）は扱わない。
 *
 * 公用文の書き分け（`koyobunNotationTable.ts`。設計書6.8.9）も同じ「両方の書き方が
 * 出ている語だけ」の決まりで組にし、公用文の書き方は参考として添える。
 *
 * 誤字脱字検知（P-09）との違いは**作品全体を一度に見る**ことである。
 * 「良い」が12回・「よい」が3回、と数えて初めて「揃っていない」と言えるので、
 * チャンク単位では判定できない。
 *
 * VS Code APIに依存しない。
 */

/** 走査する1ファイル分の材料 */
export interface NotationSource {
  filePath: string;
  /** 本文（投稿サイトのメタデータヘッダーを除いたもの） */
  body: string;
  /**
   * `body` の1行目が元ファイルの何行目か（1始まり）。
   *
   * 指摘の適用は元ファイルの行番号で行うため、ヘッダーを剥がした分を
   * ここで戻す。誤字脱字検知で行番号がずれた事故と同じ落とし穴。
   */
  startLine: number;
  /**
   * 何話めの本文か（「何話あたりから変わったか」に使う。`notationShift.ts`）。
   * **並びの分からない本文には付けない。** 付いていなくても、組の探し方は変わらない
   */
  episode?: NotationEpisode;
}

/** 作品の並びの中の1話 */
export interface NotationEpisode {
  /** 並びの中の何番目か（0始まり）。話数ではない——話数は抜けたり重なったりする */
  order: number;
  /** 画面に出す見出し（「第12話」）。1つに決まらないときは null */
  label: string | null;
}

export interface NotationOccurrence {
  filePath: string;
  /** 元ファイル基準の行番号（1始まり） */
  line: number;
  lineText: string;
  /** 行内の開始位置（0始まり） */
  column: number;
  /** 何話めの出現か。材料（`NotationSource`）に付いていたときだけ持つ */
  episode?: NotationEpisode;
}

export interface NotationVariantForm {
  /** 置き換えに使う表記（活用する語は字の部分だけ。例：「て行」） */
  surface: string;
  /**
   * 画面に出す形（例：「て行く」）。**置き換える表記と違うときだけ持つ。**
   * 公用文の書き分けの補助的な用法は、活用しても字の部分だけを置き換えるので、
   * 表記（「て行」）のままでは読みにくい
   */
  display?: string;
  occurrences: NotationOccurrence[];
}

export interface NotationVariantGroup {
  /** 何を手掛かりに見つけた組か */
  kind: "proper_noun" | "kana_kanji" | "okurigana" | "digit_width" | "koyobun";
  /** 組を一意に識別するキー。無視の記録に使う */
  key: string;
  /** 画面に出す見出し（例:「良い ↔ よい」） */
  label: string;
  /** 出現の多い順。先頭が「揃える先」の既定になる */
  forms: NotationVariantForm[];
  /**
   * 公用文の書き方の参考（設計書6.8.9）。**揃える先の既定は変えない**——
   * 公用文の決まりは小説の決まりではなく、どちらへ揃えるかは作者が選ぶ
   */
  reference?: KoyobunReference;
}

/**
 * かな⇔漢字の表記ゆれとして扱う組。
 *
 * **網羅より精度を採る。** 「事／こと」「時／とき」「為／ため」のような
 * 頻出語は、漢字側が熟語の一部（事件・時間・行為）に紛れるため、
 * 部分一致のこの一覧には入れない。これらは公用文の書き分けの表
 * （`koyobunNotationTable.ts`）が、前後の字で形式名詞の形だけに絞って拾う。
 * **ここへは足さない**——この一覧は推敲の関門（`suggestsOpeningKanji`）と
 * IME への決めごと（`notationChoiceOf`）にも使われており、「事」「時」を足すと
 * ほぼすべての文が「ひらくよう勧める語を含む」ことになる。
 *
 * `exclude` は、かな側がより長い語の一部になる場合に外すためのもの。
 * 「よい」は「つよい（強い）」「こころよい（快い）」の一部になる。
 */
interface KanaKanjiPair {
  kanji: string;
  kana: string;
  exclude?: string[];
}

export const KANA_KANJI_PAIRS: readonly KanaKanjiPair[] = [
  { kanji: "良い", kana: "よい", exclude: ["つよい", "こころよい"] },
  { kanji: "出来る", kana: "できる" },
  { kanji: "下さい", kana: "ください" },
  { kanji: "全て", kana: "すべて" },
  { kanji: "様々", kana: "さまざま" },
  { kanji: "色々", kana: "いろいろ" },
  { kanji: "沢山", kana: "たくさん" },
  { kanji: "殆ど", kana: "ほとんど" },
  { kanji: "是非", kana: "ぜひ" },
  { kanji: "何故", kana: "なぜ" },
  { kanji: "或いは", kana: "あるいは" },
  { kanji: "直ぐ", kana: "すぐ" },
  { kanji: "丁度", kana: "ちょうど" },
  { kanji: "折角", kana: "せっかく" },
  { kanji: "頑張る", kana: "がんばる" },
  { kanji: "大丈夫", kana: "だいじょうぶ" },
  { kanji: "綺麗", kana: "きれい" },
  { kanji: "素敵", kana: "すてき" },
  { kanji: "呟く", kana: "つぶやく" },
  { kanji: "微笑む", kana: "ほほえむ" },
  { kanji: "貴方", kana: "あなた" },
  { kanji: "尚", kana: "なお", exclude: ["なおさら", "なおも"] },
];

/**
 * この文に、**ひらくよう勧めている語**（`KANA_KANJI_PAIRS` の漢字側）が
 * 入っているか。
 *
 * 推敲の音読みの関門（`onyomiReading.ts`）が使う。関門は「音読みを
 * つないだだけの熟語をひらこうとしていないか」で落とすが、**当て字にも
 * 音読みで一致するものがある**——丁（チョウ）＋度（ド）＝ちょうど、
 * 沢（タク）＋山（サン）＝たくさん、是（ゼ）＋非（ヒ）＝ぜひ。
 * これらは常用漢字表に無い使い方なので、本当はひらくよう勧めたい。
 *
 * **例外の一覧を新しく作らない**（作者の裁定、2026-09-12）。この一覧は
 * 既に「ひらくことを勧める語」として作者が決めたものなので、そのまま
 * 例外として使う。二重管理にならず、足すときも1か所で済む。
 *
 * なお表記ゆれの検知そのものは**漢字とかなの両方が本文にあるとき**しか
 * 出ない（揺れを見る仕組みだから）。漢字で通している箇所は表記ゆれから
 * 届かないので、推敲の側で落としてはいけない。
 */
export function suggestsOpeningKanji(text: string): boolean {
  return KANA_KANJI_PAIRS.some((pair) => text.includes(pair.kanji));
}

export interface DetectNotationOptions {
  /** 登録済みの固有名詞（人物・場所・能力・組織の name + aliases） */
  properNouns: string[];
  /**
   * 公用文の書き分け（`koyobunNotationTable.ts`）の組も探すか。**既定は探す**
   * （作者の答え 2026-12-06「既定で入」）。製品も MCP も同じ既定にする
   */
  koyobun?: boolean;
}

/**
 * 作品全体から表記ゆれの組を集める。
 *
 * **2つ以上の表記が実際に本文へ出ている組だけを返す。** 片方しか
 * 使われていなければ、それは揺れていない。この条件だけで誤検出の
 * 大半が落ちる（たまたま拾った1件が単独で報告されることがなくなる）。
 *
 * **例外は半角数字の組（`digit_width`）だけ**である。あちらは「揺れを
 * 揃える」のではなく「半角のままなら全角にするよう促す」ためにあるので、
 * 全角が1度も出ていなくても組を返す（理由は `detectDigitWidthVariants`）。
 */
export function detectNotationVariants(
  sources: NotationSource[],
  options: DetectNotationOptions
): NotationVariantGroup[] {
  const groups: NotationVariantGroup[] = [
    ...detectProperNounVariants(sources, options.properNouns),
    ...detectKanaKanjiVariants(sources),
    ...(options.koyobun === false ? [] : detectKoyobunVariants(sources)),
    ...detectOkuriganaVariants(sources),
    ...detectDigitWidthVariants(sources),
  ];

  // 揺れの大きい（出現数の多い）組から見せる。作者は上から片付けられる
  return foldSubsumedGroups(groups).sort(
    (left, right) => total(right) - total(left)
  );
}

/**
 * 短いほうが長いほうに含まれる組を、長いほうへ畳む（作者の実機報告、2026-09-06）。
 *
 * 「おばあさん」の一部を「オバアサン」に変えた本文を検知すると、
 * **「ばあさん ↔ バアサン」（73回/2回）と「おばあさん ↔ オバアサン」（8回/2回）が
 * 別々の組として並んだ。** 同じ書き換えなのに2行あるので、作者には
 * 「どちらを選べばよいのか」が分からない。
 *
 * **消すのではなく、重なりを除いてから数え直す。** 「ばあさん」が
 * 「おばあさん」と関係なく単独で出ている作品もあり、その分は本物の揺れ
 * である。長いほうの出現と位置が重なる分だけを短いほうから引き、
 * 残りが揺れ（2表記以上）でなくなったときだけ組ごと落とす。
 */
export function foldSubsumedGroups(
  groups: readonly NotationVariantGroup[]
): NotationVariantGroup[] {
  const result: NotationVariantGroup[] = [];

  for (const group of groups) {
    const covering = groups.filter(
      (other) => other !== group && subsumes(other, group)
    );
    if (covering.length === 0) {
      result.push(group);
      continue;
    }

    const covered = coveredRanges(covering);
    const forms = group.forms
      .map((form) => ({
        surface: form.surface,
        occurrences: form.occurrences.filter(
          (occurrence) => !isCovered(covered, occurrence, form.surface.length)
        ),
      }))
      .filter((form) => form.occurrences.length > 0)
      .sort((left, right) => right.occurrences.length - left.occurrences.length);

    // 重なりを除くと1表記しか残らない＝この組の揺れは長いほうで説明できる
    if (forms.length < 2) continue;

    result.push({
      ...group,
      label: forms.map((form) => form.surface).join(" ↔ "),
      forms,
    });
  }

  return result;
}

/**
 * `outer` の表記が `inner` の表記をすべて呑み込んでいるか。
 *
 * 「どちらの表記も、相手のどれかに真に含まれている」ことを求める。
 * 片方だけが含まれる組（「良い ↔ よい」と「つよい ↔ ツヨイ」のような形）は
 * 別の揺れなので畳まない。
 */
function subsumes(
  outer: NotationVariantGroup,
  inner: NotationVariantGroup
): boolean {
  return inner.forms.every((form) =>
    outer.forms.some(
      (other) =>
        other.surface.length > form.surface.length &&
        other.surface.includes(form.surface)
    )
  );
}

/**
 * 「どのファイルの何行目か」の鍵。
 *
 * **区切りは `\u0000` とエスケープで書く**——生のNULを置くと、gitとgrepが
 * このファイルをバイナリ扱いし、差分も検索も効かなくなる
 * (`test/unit/cross/sourceHygiene.test.ts` が止める)。ファイル名に現れない字なので、
 * 行番号との境目が混ざらない。
 */
function lineKey(occurrence: NotationOccurrence): string {
  return `${occurrence.filePath}\u0000${occurrence.line}`;
}

/** 長いほうの組が占めている場所（ファイル・行・列の範囲） */
function coveredRanges(
  groups: readonly NotationVariantGroup[]
): Map<string, Array<[number, number]>> {
  const ranges = new Map<string, Array<[number, number]>>();
  for (const group of groups) {
    for (const form of group.forms) {
      for (const occurrence of form.occurrences) {
        const key = lineKey(occurrence);
        const list = ranges.get(key) ?? [];
        list.push([occurrence.column, occurrence.column + form.surface.length]);
        ranges.set(key, list);
      }
    }
  }
  return ranges;
}

function isCovered(
  ranges: Map<string, Array<[number, number]>>,
  occurrence: NotationOccurrence,
  length: number
): boolean {
  const list = ranges.get(lineKey(occurrence));
  if (!list) return false;
  return overlaps(list, occurrence.column, length);
}

function total(group: NotationVariantGroup): number {
  return group.forms.reduce((sum, form) => sum + form.occurrences.length, 0);
}

/**
 * 固有名詞のひらがな・カタカナ揺れ。
 *
 * 作品固有の造語ほど揺れやすく、しかも辞書があるので機械的に確かめられる。
 * 漢字を含む名前は、かなへ開いた形を機械では作れないため対象外
 * （読み仮名を使う手はあるが、姓名の一部だけが一致して誤検出になる）。
 */
function detectProperNounVariants(
  sources: NotationSource[],
  properNouns: string[]
): NotationVariantGroup[] {
  const registered = new Set(
    properNouns.map((name) => name.trim()).filter(Boolean)
  );
  const groups: NotationVariantGroup[] = [];
  const seen = new Set<string>();

  for (const name of registered) {
    const other = switchKanaScript(name);
    if (!other || other === name) continue;

    // 両方が登録済みなら、作者が意図して使い分けている（別名として登録済み）
    if (registered.has(other)) continue;

    // 短い名前は、別の語の一部にたまたま一致しやすい（「シル」→「しる」）
    if (other.length < 3) continue;

    const key = [name, other].sort().join("|");
    if (seen.has(key)) continue;
    seen.add(key);

    const forms = collectForms(sources, [
      { surface: name },
      { surface: other },
    ]);
    if (forms.length < 2) continue;

    groups.push({
      kind: "proper_noun",
      key: `proper_noun:${key}`,
      label: forms.map((form) => form.surface).join(" ↔ "),
      forms,
    });
  }

  return groups;
}

function detectKanaKanjiVariants(
  sources: NotationSource[]
): NotationVariantGroup[] {
  const groups: NotationVariantGroup[] = [];

  for (const pair of KANA_KANJI_PAIRS) {
    // **より長い語の一部は拾わない**（`isPartOfLongerWord`。R16）。
    // この一覧は「語」を揃えるためのもので、部分一致のままだと
    // 「真っ直ぐ」の中の「直ぐ」を「すぐ」の揺れとして挙げてしまう
    const forms = collectForms(sources, [
      { surface: pair.kanji, skip: isPartOfLongerWord },
      { surface: pair.kana, exclude: pair.exclude, skip: isPartOfLongerWord },
    ]);
    if (forms.length < 2) continue;

    const reference = existingPairReference(pair);
    groups.push({
      kind: "kana_kanji",
      key: kanaKanjiKey(pair),
      label: forms.map((form) => form.surface).join(" ↔ "),
      forms,
      ...(reference ? { reference } : {}),
    });
  }

  return groups;
}

function kanaKanjiKey(pair: KanaKanjiPair): string {
  return `kana_kanji:${pair.kanji}|${pair.kana}`;
}

/** 既にある組に添える公用文の参考（同じ語を公用文の組で二重に拾わないため、こちらへ添える） */
function existingPairReference(pair: KanaKanjiPair): KoyobunReference | undefined {
  const found = KOYOBUN_REFERENCES_FOR_EXISTING_PAIRS[`${pair.kanji}|${pair.kana}`];
  if (!found) return undefined;
  const surface = found.official === "kanji" ? pair.kanji : pair.kana;
  return {
    officialLabel: surface,
    officialSurface: surface,
    items: found.items,
    ...(found.proviso ? { proviso: found.proviso } : {}),
  };
}

/**
 * 公用文の書き分け（設計書6.8.9。表は `koyobunNotationTable.ts`）。
 *
 * **作品の中で両方の書き方が出ている語だけを返す**（ほかの組と同じ）。公用文の書き方は
 * 参考として組に添えるだけで、並べ方も揃える先の既定も変えない。
 *
 * 拾う位置は表の前後の字の決まりで絞る（「する事」は拾い、「事件」「願い事」は拾わない）。
 */
export function detectKoyobunVariants(
  sources: NotationSource[]
): NotationVariantGroup[] {
  const groups: NotationVariantGroup[] = [];
  for (const pair of KOYOBUN_PAIRS) {
    const forms: NotationVariantForm[] = [
      {
        surface: pair.kanji,
        ...(pair.kanjiLabel !== pair.kanji ? { display: pair.kanjiLabel } : {}),
        occurrences: findKoyobunOccurrences(sources, pair, "kanji"),
      },
      {
        surface: pair.kana,
        ...(pair.kanaLabel !== pair.kana ? { display: pair.kanaLabel } : {}),
        occurrences: findKoyobunOccurrences(sources, pair, "kana"),
      },
    ]
      .filter((form) => form.occurrences.length > 0)
      .sort((left, right) => right.occurrences.length - left.occurrences.length);
    if (forms.length < 2) continue;
    groups.push({
      kind: "koyobun",
      key: `koyobun:${pair.id}`,
      label: forms.map((form) => form.display ?? form.surface).join(" ↔ "),
      forms,
      reference: {
        officialLabel: pair.official === "kanji" ? pair.kanjiLabel : pair.kanaLabel,
        officialSurface: pair.official === "kanji" ? pair.kanji : pair.kana,
        items: pair.items,
        ...(pair.proviso ? { proviso: pair.proviso } : {}),
      },
    });
  }
  return groups;
}

/**
 * 表の1組の、漢字側かかな側の拾い方。
 *
 * 表の `before`・`after` が `(?` で始まれば、そのまま読み（後読み・否定の先読み）として使い、
 * それ以外は字の決まりとして後読み・先読みで包む
 */
export function koyobunPattern(pair: KoyobunPair, side: "kanji" | "kana"): RegExp {
  const surface = side === "kanji" ? pair.kanji : pair.kana;
  const sideAfter = side === "kanji" ? pair.kanjiAfter : pair.kanaAfter;
  const before = pair.before
    ? pair.before.startsWith("(?")
      ? pair.before
      : `(?<=${pair.before})`
    : "";
  const after = [sideAfter, pair.after]
    .filter((part): part is string => Boolean(part))
    .map((part) => (part.startsWith("(?") && !part.startsWith("(?:") ? part : `(?=${part})`))
    .join("");
  return new RegExp(`${before}${escapeRegExp(surface)}${after}`, "gu");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 表の1組の、片側が本文に出てくる場所 */
export function findKoyobunOccurrences(
  sources: NotationSource[],
  pair: KoyobunPair,
  side: "kanji" | "kana"
): NotationOccurrence[] {
  return findPatternOccurrences(
    sources,
    koyobunPattern(pair, side),
    side === "kana" ? pair.kanaExclude : undefined
  );
}

/** 正規表現で拾う（行ごと）。`exclude` の語に重なる位置は数えない */
function findPatternOccurrences(
  sources: NotationSource[],
  pattern: RegExp,
  exclude?: readonly string[]
): NotationOccurrence[] {
  const found: NotationOccurrence[] = [];
  for (const source of sources) {
    const lines = source.body.split("\n");
    lines.forEach((lineText, index) => {
      const blocked = exclude?.length ? blockedRanges(lineText, [...exclude]) : undefined;
      for (const match of lineText.matchAll(pattern)) {
        const column = match.index ?? 0;
        if (blocked && overlaps(blocked, column, match[0].length)) continue;
        found.push({
          filePath: source.filePath,
          line: source.startLine + index,
          ...(source.episode ? { episode: source.episode } : {}),
          lineText,
          column,
        });
      }
    });
  }
  return found;
}

/**
 * 揃える先に選んだ表記を、IME へ渡す「表記と読み」にする（設計書6.8.9・6.13.7）。
 *
 * **かな⇔漢字の組だけ。** 読みが確かに分かるのはこの組だけで、かな側の表記が読みになる。
 * 送り仮名の組は漢字の読みを持っていない（推し量らない）。固有名詞は設定資料の語として
 * もう辞書に入っており、数字の幅は語ではない。
 *
 * @returns 渡せないとき（組の種類・組に無い表記）は undefined
 */
export function notationChoiceOf(
  group: Pick<NotationVariantGroup, "kind" | "key">,
  surface: string
): { surface: string; reading: string } | undefined {
  if (group.kind !== "kana_kanji") return undefined;
  const pair = KANA_KANJI_PAIRS.find((candidate) => kanaKanjiKey(candidate) === group.key);
  if (!pair || (surface !== pair.kanji && surface !== pair.kana)) return undefined;
  return { surface, reading: pair.kana };
}

/**
 * 送り仮名ゆれ（設計書6.13.6）。
 *
 * **厳選した一覧で見る**（`OKURIGANA_GROUPS`）。
 * 汎用の検出は実データで壊れた。語の切れ目を決めるには形態素解析が要り、
 * 無いままだと「今 / 今なら / 今さら」のような組が数百件挙がる。
 *
 * **長い表記から先に数える。** 「打合せ」を先に数えると、
 * 「打ち合わせ」の中の「合わせ」までは拾わないが、
 * 「申込」は「申込み」の一部なので**二重に数える**。
 * 長いほうを先に数え、短いほうからは除いてある。
 */
function detectOkuriganaVariants(
  sources: NotationSource[]
): NotationVariantGroup[] {
  const groups: NotationVariantGroup[] = [];

  for (const group of OKURIGANA_GROUPS) {
    // 長い順に並べ、短いものは「より長いもの」を除外して数える
    const ordered = [...group].sort((a, b) => b.length - a.length);
    const forms = collectForms(
      sources,
      ordered.map((surface, index) => ({
        surface,
        exclude: ordered.slice(0, index),
      }))
    );
    if (forms.length < 2) continue;

    groups.push({
      kind: "okurigana",
      key: `okurigana:${ordered.join("|")}`,
      label: forms.map((form) => form.surface).join(" ↔ "),
      forms,
    });
  }

  return groups;
}

/**
 * 単独の半角数字を、全角へ揃えるよう促す（作者の依頼、2026-09-12
 * 「表記揺れで、半角1文字の数字は全角にするよう促したほうが良いかも」）。
 *
 * 縦書きで半角の数字1文字は**横に寝る**。原稿エディタは1〜2文字を縦中横で
 * 立てるが（`tateChuYoko.ts`）、それは画面の見た目の手当てであって、
 * 投稿サイトやEPUBの組み方まで面倒は見られない。**全角で書いてあれば、
 * どこへ出しても寝ない。**
 *
 * ## 原則の例外：全角側が0件でも組を返す
 *
 * ほかの組は「2つ以上の表記が実際に本文へ出ている」ことを条件にしている。
 * ここだけは**全角の出現が0件でも返す**——作者の依頼は「揺れているものを
 * 揃える」ではなく「半角のままなら全角にするよう促す」ことだからである。
 * 一度も全角を使っていない原稿こそ、いちばん促す値打ちがある。
 * ただし**半角が1件も無ければ出さない**（直すものが無い）。
 *
 * ## 0〜9をまとめて1組にする（作者の指示、2026-09-12）
 *
 * 「1〜9の数字の指摘はまとめてかまいません」。0.48.0 では数字ごとに
 * 組を分けており、**最大10組が一覧に並んでいた**。
 *
 * **`0` も同じ組に入れる。** 作者の言葉は「1〜9」だが、`0` だけを外すと
 * `0` が単独の組として残り、まとめた意味が無くなる。
 *
 * 分けていた理由は「揃える先を1つ選ばせる」ためだったが、指摘の組み立て
 * （`features/checkNotation.ts`）は**出現1件ごとに置換先を決められる**。
 * 決め打ちだったのは選ばせ方のほうなので、そちらを「幅で選ぶ」形に変えた。
 *
 * **無視の記録（「今後直さない」）は、この変更では失われない。**
 * 鍵は組の `key` ではなく「ファイル名・行・対象・置換先」で作られている
 * （`core/typoIssueHistory.ts` の `dismissKey`）。`3` → `３` の記録は、
 * 組がまとまったあとも同じ鍵になる。
 *
 * ## 拾う範囲は縦中横と同じ規則
 *
 * **判定は `tateChuYoko.ts` の1つだけ**を使い、そのうち1文字の run に絞る。
 * 2文字以上（「12」「2026」）は促さない——縦中横で立つものを直させるのは
 * 余計なお世話で、作者の指定（「3文字以降は現行通り」）にも合わない。
 * 型番（「F5」「A-13」）が外れるのも、あちらの規則をそのまま引き継ぐ。
 */
function detectDigitWidthVariants(
  sources: NotationSource[]
): NotationVariantGroup[] {
  // **直す対象（半角）を先に、数字の昇順で並べる。** ほかの組のように
  // 「出現の多い順（先頭が揃える先の既定）」にはしない——この組の揃える先は
  // 表記ではなく幅で選ぶので（`checkNotation.ts` の `pickTargetForm`）、
  // 並び順が既定を決めることはない
  const halfForms: NotationVariantForm[] = [];
  const fullForms: NotationVariantForm[] = [];

  for (let digit = 0; digit <= 9; digit++) {
    const half = String(digit);
    const occurrences = findSingleDigitOccurrences(sources, half);
    if (occurrences.length > 0) halfForms.push({ surface: half, occurrences });
  }

  // 半角が1件も無ければ、促すものが無い
  if (halfForms.length === 0) return [];

  for (const full of FULLWIDTH_DIGITS) {
    const occurrences = findSingleFullWidthOccurrences(sources, full);
    if (occurrences.length > 0) fullForms.push({ surface: full, occurrences });
  }

  return [
    {
      kind: "digit_width",
      key: "digit_width",
      label: "半角の数字（0〜9）↔ 全角",
      forms: [...halfForms, ...fullForms],
    },
  ];
}

/**
 * 単独の半角数字が出てくる場所。
 *
 * `findOccurrences` を使えないのは、あちらが**ただの部分一致**だからである
 * （「2026」の中の「2」まで拾ってしまう）。縦中横と同じ規則で run を取り、
 * 長さ1のものだけを数える。
 */
function findSingleDigitOccurrences(
  sources: NotationSource[],
  digit: string
): NotationOccurrence[] {
  const found: NotationOccurrence[] = [];

  for (const source of sources) {
    const lines = source.body.split("\n");
    lines.forEach((lineText, index) => {
      for (const run of tcyRuns(lineText)) {
        if (run.end - run.start !== 1) continue;
        if (lineText[run.start] !== digit) continue;
        found.push({
          filePath: source.filePath,
          line: source.startLine + index,
          ...(source.episode ? { episode: source.episode } : {}),
          lineText,
          column: run.start,
        });
      }
    });
  }

  return found;
}

/**
 * **単独の全角数字**だけを拾う（半角側と同じ線）。
 *
 * `findOccurrences` は**ただの部分一致**なので、「２０２６年」の中の
 * 「２」まで拾ってしまう。半角側は縦中横の規則（`tcyRuns`）で
 * 1文字の並びだけに絞っているのに、全角側だけ素通しでは食い違う
 * ——「半角に揃える」を選んだときに、年号の途中の1文字が候補に並ぶ
 * （0.49.4 の検収で見つけた）。
 *
 * 単独とみなさないのは、**前後が数字・英字のとき**である。
 * 全角と半角のどちらの数字・英字も見る（「２0」「Ａ１」のような混ざった形）。
 */
function findSingleFullWidthOccurrences(
  sources: NotationSource[],
  digit: string
): NotationOccurrence[] {
  const neighbour = /[0-9A-Za-z\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]/u;
  const found: NotationOccurrence[] = [];

  for (const source of sources) {
    const lines = source.body.split(String.fromCharCode(10));
    lines.forEach((lineText, index) => {
      for (let at = 0; at < lineText.length; at++) {
        if (lineText[at] !== digit) continue;
        const before = at > 0 ? lineText[at - 1] : "";
        const after = at + 1 < lineText.length ? lineText[at + 1] : "";
        if (neighbour.test(before) || neighbour.test(after)) continue;
        found.push({
          filePath: source.filePath,
          line: source.startLine + index,
          ...(source.episode ? { episode: source.episode } : {}),
          lineText,
          column: at,
        });
      }
    });
  }

  return found;
}

/**
 * 拾った語が、**前後の字と一続きの、より長い語の一部か**
 * （作者の裁定、2026-09-26 朝。精査の粗 R16）。
 *
 * 実機で `すぐ ↔ 直ぐ` の「直ぐ」が「**真っ直ぐ**向かう」だった。「真っ直ぐ」は
 * 「まっすぐ（曲がらない）」という別の語で、「すぐ（直ちに）」へ揃えると
 * 意味の違う語を書き換える。
 *
 * **例外の一覧に足す形にはしない**（裁定）。「真っ直ぐ」を足しても
 * 「まっすぐ」「マッすぐ」が残り、語を1つ見つけるたびに足すことになる。
 * 前後の字の**種類**で決める。線引きは `test/unit/core/notationVariants.test.ts`
 * の「より長い語の一部は拾わない（R16）」に具体例で並べてある。
 *
 * ## 手掛かり1：直前が促音（っ・ッ）
 *
 * **語は促音から始まらない。** 促音は次の字と組んで1拍をなすので、その後ろに
 * 来る字は必ず同じ語の続きである（真っ直ぐ・まっすぐ）。一方、ふつうの文の
 * 「すぐ」「直ぐ」の前は、助詞や句読点や別の語の終わり（もうすぐ・今直ぐ）で、
 * 促音にはならない。
 *
 * ## 手掛かり2：漢字1字の語で、隣が漢字
 *
 * 「尚」のように漢字1字だけの語は、隣に漢字があれば熟語の一部である
 * （高尚・和尚・時期尚早・尚更）。ひとり立ちの「尚」は「尚、」「尚も」の
 * ように、かなや句読点が隣に来る。
 *
 * ## 前が漢字というだけでは弾かない
 *
 * **送り仮名の付いた語（直ぐ・良い）は、前の字が漢字でも弾かない。**
 * 「今直ぐ」は「今すぐ」の漢字表記で、本物の揺れである。前の字の種類では
 * 「今直ぐ」と「真直ぐ（っを送らない真っ直ぐ）」を分けられず、分けるには
 * 語の一覧が要る——それは裁定が退けた形なので、「真直ぐ」は拾ったままにする
 * （促音を送る「真っ直ぐ」のほうがずっと多く、実機で見つかったのもこちら）。
 */
export function isPartOfLongerWord(
  lineText: string,
  column: number,
  surface: string
): boolean {
  const before = column > 0 ? lineText[column - 1] : "";
  const after = lineText[column + surface.length] ?? "";

  if (before === "っ" || before === "ッ") return true;

  if (surface.length === 1 && isKanjiChar(surface)) {
    return isKanjiChar(before) || isKanjiChar(after);
  }
  return false;
}

/** CJK統合漢字と「々」。熟語の続きを見るためのもの */
function isKanjiChar(char: string): boolean {
  return char !== "" && /[一-鿿㐀-䶿々]/u.test(char);
}

/** 出現のあった表記だけを、多い順に返す */
function collectForms(
  sources: NotationSource[],
  candidates: Array<{
    surface: string;
    exclude?: string[];
    /** 拾った位置を捨てるかどうか（より長い語の一部なら true） */
    skip?: (lineText: string, column: number, surface: string) => boolean;
  }>
): NotationVariantForm[] {
  return candidates
    .map((candidate) => ({
      surface: candidate.surface,
      occurrences: findOccurrences(
        sources,
        candidate.surface,
        candidate.exclude
      ).filter(
        (occurrence) =>
          !candidate.skip?.(
            occurrence.lineText,
            occurrence.column,
            candidate.surface
          )
      ),
    }))
    .filter((form) => form.occurrences.length > 0)
    .sort((left, right) => right.occurrences.length - left.occurrences.length);
}

/**
 * その出現が台詞（「」『』）の中か。見分け方は `quotedSpans` に任せる
 * （入れ子・閉じ忘れの扱いを1か所に揃えるため）。
 *
 * **行の中だけで見る。** 出現は行ごとに拾っており、行をまたぐ台詞の続きは
 * 分からない。閉じない台詞は行末までを台詞と見る（`quotedSpans` の既定）。
 */
export function isInsideDialogue(
  occurrence: NotationOccurrence,
  length: number,
  /** その行の台詞の範囲。同じ行を何度も見る側が、数え直さずに渡せる */
  spans: readonly QuotedSpan[] = quotedSpans(occurrence.lineText)
): boolean {
  return spans.some(
    (span) =>
      span.start < occurrence.column &&
      occurrence.column + length <= span.end
  );
}

/**
 * **台詞の中にしか出ない書き方**（作者の裁定、2026-09-26 夕。残課題 J11）。
 *
 * 6歳の子の台詞だけ「だいじょうぶ」と平仮名にする、のような書き分けは
 * わざとのことがある。一覧の件数だけでは見分けられないので、手がかりを
 * 添える。**並べ方・件数・揃える先の既定は変えない**——わざとかどうかは
 * 作者が決める。
 *
 * 挙げるのは、**ほかの書き方が地の文に1度でも出ている**ときだけ。どれも
 * 台詞の中だけなら、書き分けの手がかりにならない。
 *
 * 数字の組（幅でまとめて出す）は見ない。
 */
export function dialogueOnlySurfaces(group: NotationVariantGroup): string[] {
  if (group.kind === "digit_width") return [];
  const inDialogueOnly = (form: NotationVariantForm): boolean =>
    form.occurrences.length > 0 &&
    form.occurrences.every((occurrence) =>
      isInsideDialogue(occurrence, form.surface.length)
    );
  const onlyInDialogue = group.forms.filter(inDialogueOnly);
  const someoneInNarration = group.forms.some((form) => !inDialogueOnly(form));
  return someoneInNarration ? onlyInDialogue.map((form) => form.surface) : [];
}

/** 本文から、その表記が出てくる場所をすべて拾う */
export function findOccurrences(
  sources: NotationSource[],
  surface: string,
  exclude?: string[]
): NotationOccurrence[] {
  const found: NotationOccurrence[] = [];
  if (!surface) return found;

  for (const source of sources) {
    const lines = source.body.split("\n");
    lines.forEach((lineText, index) => {
      const blocked = exclude?.length
        ? blockedRanges(lineText, exclude)
        : undefined;

      let from = 0;
      for (;;) {
        const column = lineText.indexOf(surface, from);
        if (column === -1) break;
        from = column + 1;
        if (blocked && overlaps(blocked, column, surface.length)) continue;
        found.push({
          filePath: source.filePath,
          line: source.startLine + index,
          ...(source.episode ? { episode: source.episode } : {}),
          lineText,
          column,
        });
      }
    });
  }

  return found;
}

/** 除外語が占めている範囲。ここに重なる一致は数えない */
function blockedRanges(
  lineText: string,
  exclude: string[]
): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const word of exclude) {
    if (!word) continue;
    let from = 0;
    for (;;) {
      const at = lineText.indexOf(word, from);
      if (at === -1) break;
      ranges.push([at, at + word.length]);
      from = at + 1;
    }
  }
  return ranges;
}

function overlaps(
  ranges: Array<[number, number]>,
  start: number,
  length: number
): boolean {
  const end = start + length;
  return ranges.some(([from, to]) => start < to && from < end);
}

const KATAKANA_START = 0x30a1;
const KATAKANA_END = 0x30f6;
const HIRAGANA_START = 0x3041;
const HIRAGANA_END = 0x3096;
const SCRIPT_GAP = 0x60;

/**
 * ひらがなとカタカナを入れ替える。
 *
 * かなだけで書かれた語にしか使わない。漢字や記号が混ざっていたら
 * `undefined` を返す（「ハルト君」のような形を変換しても意味がない）。
 * 長音符（ー）はどちらの表記でも同じ形なので、そのまま通す。
 */
export function switchKanaScript(value: string): string | undefined {
  let hasKatakana = false;
  let hasHiragana = false;
  let converted = "";

  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code >= KATAKANA_START && code <= KATAKANA_END) {
      hasKatakana = true;
      converted += String.fromCodePoint(code - SCRIPT_GAP);
      continue;
    }
    if (code >= HIRAGANA_START && code <= HIRAGANA_END) {
      hasHiragana = true;
      converted += String.fromCodePoint(code + SCRIPT_GAP);
      continue;
    }
    if (char === "ー" || char === "ゝ" || char === "ヽ") {
      converted += char;
      continue;
    }
    return undefined;
  }

  // 両方が混ざった語（「ハルとくん」等）は、揃えた形を機械では決められない
  if (hasKatakana === hasHiragana) return undefined;
  return converted;
}
