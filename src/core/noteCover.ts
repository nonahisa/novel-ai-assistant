// `./paths` ではなく `./pathText`（vscode を持ち込まない。noteMarkdown.ts と同じ理由）
import * as path from "./pathText";
import { extractEpisodeParts } from "./episodeCopy";
import { parseEpisodeFileName } from "./episodeParser";
import { toNoteMarkdown } from "./noteMarkdown";
import type { MemoMarkers } from "./memoMarkers";

/**
 * note の扉絵（見出し画像）の案1の決まり（作者の答え 2026-12-12〜13「案3」＝案1を先に。設計書6.122）。
 *
 * - **絵は製品が描く**（原稿（note）の画面の canvas。写真や絵は描かず、図案と題字だけ）
 * - **AI に決めさせるのは配色と図案と題字の置き場だけ**。送るのは記事の題と雰囲気の語だけで、本文は送らない
 * - AI の答えは信用しない：色の形・鍵が製品の一覧にあるか・字と背景のコントラストをここで確かめ、
 *   だめなら製品の既定の配色に落とす（実装ルール3）
 *
 * 図案・置き場・既定の配色の一覧は**ここ1か所**が持つ。画面の台本（`views/noteCoverScript.ts`）は
 * これを JSON で埋めて使い、写しを作らない（写すと、AI が選べる鍵と画面が描ける鍵がずれる）。
 *
 * VS Code API には依存しない（純粋関数）。
 */

/** 扉絵の大きさ（note の推奨。約 1.91:1） */
export const NOTE_COVER_SIZE = { width: 1280, height: 670 } as const;

/** 図案の鍵（製品が描ける種類。写真や絵は描かない） */
export const NOTE_COVER_PATTERNS = ["plain", "gradient", "stripes", "dots", "waves"] as const;
export type NoteCoverPattern = (typeof NOTE_COVER_PATTERNS)[number];

/** 題字の置き場の鍵 */
export const NOTE_COVER_PLACEMENTS = ["center", "bottomLeft", "topLeft", "bottomRight"] as const;
export type NoteCoverPlacement = (typeof NOTE_COVER_PLACEMENTS)[number];

/**
 * 扉絵の形（作者の頼み 2026-12-20）。`title` は題だけ（前からの形）、`series` は左の帯と連載名＋題。
 * **置き場の鍵・`NoteCoverDesign` には足さない**：そこは AI に選ばせる一覧（P-56）で、足すと頼み方が変わる。
 * 形と連載名は作者が窓で選ぶ
 */
export const NOTE_COVER_FORMS = [
  { key: "title", label: "題だけ" },
  { key: "series", label: "連載名と題" },
] as const;

/** 題字を組む枠（px）。`x` は揃える側の端（中央なら真ん中）、`anchor` は枠の中で行を寄せる側 */
export interface NoteCoverBox {
  x: number;
  align: "left" | "center" | "right";
  top: number;
  bottom: number;
  width: number;
  anchor: "top" | "middle" | "bottom";
}

/**
 * 字を置かない下の帯の高さ（全体の約2割）。
 * X に貼ると、絵の左下に題の札が重なって、そこに置いた字が隠れる（作者の画面で確認 2026-12-20）
 */
export const NOTE_COVER_BOTTOM_CLEAR = Math.round(NOTE_COVER_SIZE.height * 0.2);

const TEXT_BOTTOM = NOTE_COVER_SIZE.height - NOTE_COVER_BOTTOM_CLEAR;
const MARGIN = 96;
const CORNER_WIDTH = Math.round(NOTE_COVER_SIZE.width * 0.68) - MARGIN;
/** 連載名と題の左右の余白。note のカードは絵の左右を切って見せるので、隅の置き場より広く空ける */
const SERIES_MARGIN = 168;

/** 置き場（と連載名の形）ごとの題字の枠。画面の台本はこれを JSON で埋めて使う */
export const NOTE_COVER_BOXES: Readonly<Record<NoteCoverPlacement | "series", NoteCoverBox>> = {
  center: {
    x: NOTE_COVER_SIZE.width / 2,
    align: "center",
    top: NOTE_COVER_BOTTOM_CLEAR,
    bottom: TEXT_BOTTOM,
    width: NOTE_COVER_SIZE.width - MARGIN * 2,
    anchor: "middle",
  },
  topLeft: { x: MARGIN, align: "left", top: MARGIN, bottom: TEXT_BOTTOM, width: CORNER_WIDTH, anchor: "top" },
  bottomLeft: { x: MARGIN, align: "left", top: MARGIN, bottom: TEXT_BOTTOM, width: CORNER_WIDTH, anchor: "bottom" },
  bottomRight: {
    x: NOTE_COVER_SIZE.width - MARGIN,
    align: "right",
    top: MARGIN,
    bottom: TEXT_BOTTOM,
    width: CORNER_WIDTH,
    anchor: "bottom",
  },
  series: {
    x: SERIES_MARGIN,
    align: "left",
    top: 176,
    bottom: TEXT_BOTTOM,
    width: NOTE_COVER_SIZE.width - SERIES_MARGIN * 2,
    anchor: "top",
  },
};

/** 連載名の形の、左の帯の幅と、連載名の上端・字の大きさ（px） */
export const NOTE_COVER_SERIES_STYLE = { band: 24, top: 88, size: 36 } as const;

/** 扉絵の配色と図案と置き場（色は `#RRGGBB`） */
export interface NoteCoverDesign {
  /** 背景の色 */
  background: string;
  /** 差し色（図案の線・点・波と、グラデーションの行き先） */
  accent: string;
  /** 題字の色 */
  text: string;
  pattern: NoteCoverPattern;
  placement: NoteCoverPlacement;
}

/**
 * 斜線・点・波を描くときの差し色の濃さ（0〜1）。画面の台本も同じ値で描く。
 * 題字の下に図案が重なるので、コントラストはこの濃さで混ぜた色とも測る
 */
export const NOTE_COVER_PATTERN_ALPHA = 0.35;

/**
 * 題字と背景のコントラストの下限（WCAG の通常の文字の 4.5:1）。
 * 題字は大きいので 3:1 でも読めるが、スマホの一覧で小さく出るので厳しいほうに合わせる
 */
export const NOTE_COVER_MIN_CONTRAST = 4.5;

/**
 * 製品の既定の配色（［別の配色］で順に試す。AI が使えないときもこれで作れる）。
 * **どれもコントラストの下限を満たす**（`test/unit/core/noteCover.test.ts` が見張る）
 */
export const NOTE_COVER_PRESETS: readonly NoteCoverDesign[] = [
  { background: "#1F2A44", accent: "#3E5C8A", text: "#F5F1E8", pattern: "gradient", placement: "center" },
  { background: "#F4EFE6", accent: "#C9B79C", text: "#3B2F2F", pattern: "stripes", placement: "bottomLeft" },
  { background: "#0F3D3E", accent: "#2E7D6B", text: "#F2F7F5", pattern: "waves", placement: "center" },
  { background: "#FFFFFF", accent: "#D8D8D8", text: "#222222", pattern: "dots", placement: "topLeft" },
  { background: "#5B1F2B", accent: "#8E3B4A", text: "#FFF4E6", pattern: "plain", placement: "bottomRight" },
  { background: "#EAF2F8", accent: "#A9C7E0", text: "#1B3A57", pattern: "waves", placement: "bottomLeft" },
  { background: "#2B2B2B", accent: "#555555", text: "#F0E6D2", pattern: "stripes", placement: "center" },
  { background: "#FFF8E1", accent: "#F2C46D", text: "#4A3000", pattern: "gradient", placement: "topLeft" },
];

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

/** `#RRGGBB` を 0〜255 の3つへ */
function rgbOf(hex: string): [number, number, number] {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
}

function hexOf(rgb: readonly number[]): string {
  return (
    "#" +
    rgb
      .map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

/** 2色を混ぜる（`t` は b の割合） */
export function mixHex(a: string, b: string, t: number): string {
  const ca = rgbOf(a);
  const cb = rgbOf(b);
  return hexOf(ca.map((value, i) => value + (cb[i] - value) * t));
}

/** 相対輝度（WCAG 2.x の式） */
function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 2色のコントラスト比（1〜21） */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * 題字の下に来うる色（背景のほか、図案が重なる所の色）。
 * グラデーションは差し色まで行くので差し色そのものとも測る
 */
function colorsUnderTitle(design: Pick<NoteCoverDesign, "background" | "accent" | "pattern">): string[] {
  switch (design.pattern) {
    case "plain":
      return [design.background];
    case "gradient":
      return [design.background, design.accent];
    default:
      return [design.background, mixHex(design.background, design.accent, NOTE_COVER_PATTERN_ALPHA)];
  }
}

/** 題字と、その下に来うる色のうち、いちばん低いコントラスト */
export function titleContrast(design: NoteCoverDesign): number {
  return Math.min(...colorsUnderTitle(design).map((under) => contrastRatio(design.text, under)));
}

/** 字の色を直すときの候補（白と墨） */
const TEXT_FALLBACKS = ["#FFFFFF", "#111111"] as const;

/**
 * 題字のコントラストが足りなければ、字の色を白か墨のよいほうへ直す。
 * どちらでも足りなければ undefined（呼ぶ側は既定の配色へ落とす）
 */
export function fixTitleContrast(design: NoteCoverDesign): { design: NoteCoverDesign; fixed: boolean } | undefined {
  if (titleContrast(design) >= NOTE_COVER_MIN_CONTRAST) return { design, fixed: false };
  const best = TEXT_FALLBACKS.map((text) => ({ ...design, text }))
    .map((candidate) => ({ candidate, ratio: titleContrast(candidate) }))
    .sort((left, right) => right.ratio - left.ratio)[0];
  return best.ratio >= NOTE_COVER_MIN_CONTRAST ? { design: best.candidate, fixed: true } : undefined;
}

export interface NoteCoverCheck {
  design: NoteCoverDesign;
  /** ai＝AI の答えを使った（字の色だけ直したものを含む）／fallback＝既定の配色に落とした */
  source: "ai" | "fallback";
  /** 直したこと・捨てた理由（ログへ残す。黙って落とさない） */
  notes: string[];
}

/**
 * AI の答えを確かめる（実装ルール3「AIの出力を信用しない」）。
 *
 * - 色が3つとも `#RRGGBB` でなければ、既定の配色に落とす（色の形が崩れた答えは、ほかも当てにしない）
 * - 図案・置き場の鍵が製品の一覧に無ければ、その欄だけ既定の配色のものにする
 * - 題字のコントラストが足りなければ、字の色を白か墨へ直す。それでも足りなければ既定の配色に落とす
 *
 * @param fallbackIndex 落とすときに使う既定の配色の番号（`NOTE_COVER_PRESETS` の並び）
 */
export function checkNoteCoverDesign(raw: unknown, fallbackIndex = 0): NoteCoverCheck {
  const fallback = NOTE_COVER_PRESETS[
    ((fallbackIndex % NOTE_COVER_PRESETS.length) + NOTE_COVER_PRESETS.length) % NOTE_COVER_PRESETS.length
  ];
  const notes: string[] = [];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { design: fallback, source: "fallback", notes: ["答えが JSON のオブジェクトではありません"] };
  }
  const value = raw as Record<string, unknown>;
  const colors = ["background", "accent", "text"] as const;
  const badColor = colors.find((key) => typeof value[key] !== "string" || !HEX_COLOR.test(value[key] as string));
  if (badColor) {
    return {
      design: fallback,
      source: "fallback",
      notes: [`色の形が #RRGGBB ではありません（${badColor}：${JSON.stringify(value[badColor])}）`],
    };
  }
  const pattern = (NOTE_COVER_PATTERNS as readonly unknown[]).includes(value.pattern)
    ? (value.pattern as NoteCoverPattern)
    : undefined;
  if (!pattern) notes.push(`図案の鍵が一覧にありません（${JSON.stringify(value.pattern)}）。既定の図案にしました`);
  const placement = (NOTE_COVER_PLACEMENTS as readonly unknown[]).includes(value.placement)
    ? (value.placement as NoteCoverPlacement)
    : undefined;
  if (!placement) {
    notes.push(`題字の位置の名前が一覧にありません（${JSON.stringify(value.placement)}）。既定の位置にしました`);
  }
  const design: NoteCoverDesign = {
    background: (value.background as string).toUpperCase(),
    accent: (value.accent as string).toUpperCase(),
    text: (value.text as string).toUpperCase(),
    pattern: pattern ?? fallback.pattern,
    placement: placement ?? fallback.placement,
  };
  const fixed = fixTitleContrast(design);
  if (!fixed) {
    return {
      design: fallback,
      source: "fallback",
      notes: [...notes, "題字と背景のコントラストが、字の色を直しても足りません"],
    };
  }
  if (fixed.fixed) {
    notes.push(`題字と背景のコントラストが足りないので、字の色を ${fixed.design.text} にしました`);
  }
  return { design: fixed.design, source: "ai", notes };
}

/* ── 題と雰囲気の語 ───────────────────────────── */

/** AI へ送る雰囲気の語の上限（字）。窓の欄も同じ上限で切る */
export const NOTE_COVER_MOOD_MAX = 40;
/** AI へ送る題の上限（字）。note の題の上限（全角140字）より短く切る。配色を決めるのに長い題は要らない */
export const NOTE_COVER_TITLE_MAX = 100;

/** 制御文字（改行・タブを含む）を空白にする。プロンプトの形を崩させない */
function flattenText(text: string, max: number): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f ? " " : ch;
  }
  return Array.from(out.replace(/\s+/g, " ").trim()).slice(0, max).join("");
}

/** 窓に打った雰囲気の語を、送れる形に整える（空なら空文字） */
export function noteCoverMood(raw: unknown): string {
  return typeof raw === "string" ? flattenText(raw, NOTE_COVER_MOOD_MAX) : "";
}

/**
 * note の記事の題の決め方（設計書6.84。投稿キットの封筒の題と扉絵の題字で共有する）：
 * 本文が `# 題` で始まればその字 → 話のサブタイトル → 呼ぶ側が渡す最後の手（話の見出し・ファイル名）
 */
export function pickNoteArticleTitle(
  markdownTitle: string | undefined | null,
  subtitle: string | undefined | null,
  fallback: string
): string {
  return markdownTitle?.trim() || subtitle?.trim() || fallback;
}

/**
 * 記事の題（原稿のファイルの中身とファイル名から）。
 * 頭書き（【タイトル】）があればそれをサブタイトルに、本文は頭書きを除いた所で `# 題` を見る
 */
export function noteArticleTitleOf(input: { text: string; fileName: string; memoMarkers?: MemoMarkers }): string {
  const base = path.basename(input.fileName);
  const parts = extractEpisodeParts(input.text, parseEpisodeFileName(base).subtitle);
  const markdownTitle = toNoteMarkdown(parts.body, { memoMarkers: input.memoMarkers }).title;
  return pickNoteArticleTitle(markdownTitle, parts.subtitle, path.basename(base, path.extname(base)));
}

/** 扉絵の題字にする記事の題 */
export function noteCoverTitle(input: { text: string; fileName: string; memoMarkers?: MemoMarkers }): string {
  return flattenText(noteArticleTitleOf(input), NOTE_COVER_TITLE_MAX);
}

/** 連載名の上限（字）。窓の欄も同じ上限で切る。1行に収まらない分は画面が「…」で切る */
export const NOTE_COVER_SERIES_MAX = 60;

/**
 * 連載名の欄の初めの値。**作品の名前**を使う（note には作品の単位が無く、続き物の記事は1つの作品フォルダーに
 * 入っている。作品設定の `series.name` は作品どうしをつなぐ名前で、記事の連載名ではない）。
 * 記事の題と同じなら空（同じ字が2つ並ぶ）
 */
export function noteCoverSeries(workTitle: string | undefined, title: string): string {
  const series = flattenText(workTitle ?? "", NOTE_COVER_SERIES_MAX);
  return series === title ? "" : series;
}

/* ── 形と連載名の覚え（作品ごと。作者の答え 2026-12-23） ───── */

export type NoteCoverForm = (typeof NOTE_COVER_FORMS)[number]["key"];

/** 作品ごとに覚える、扉絵の形と連載名。`series` の空文字は「作者が空にした」、欄が無いのは「初めの値のまま」 */
export interface NoteCoverChoice {
  form: NoteCoverForm;
  series?: string;
}

/** 覚えの鍵（この端末の globalState。設計書5.7.8） */
export function noteCoverChoiceKey(workId: string): string {
  return `novelai.noteCover.choice.${workId}`;
}

/**
 * 画面・保管庫から来た値を確かめる。知らない形・長すぎる連載名・違う型は undefined（初めの値で始める）。
 * 長い字を切って使わないのは、作者が打った覚えの無い字を絵に出さないため
 */
export function noteCoverChoiceOf(raw: unknown): NoteCoverChoice | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const { form, series } = raw as { form?: unknown; series?: unknown };
  const known = NOTE_COVER_FORMS.find((item) => item.key === form);
  if (!known) return undefined;
  if (series === undefined) return { form: known.key };
  if (typeof series !== "string" || Array.from(series).length > NOTE_COVER_SERIES_MAX) return undefined;
  return { form: known.key, series: flattenText(series, NOTE_COVER_SERIES_MAX) };
}

/** 窓を開いたときの形と連載名。覚えがあればそれ、無ければ「題だけ」と `noteCoverSeries` */
export function noteCoverStart(
  remembered: NoteCoverChoice | undefined,
  workTitle: string | undefined,
  title: string
): Required<NoteCoverChoice> {
  return {
    form: remembered?.form ?? NOTE_COVER_FORMS[0].key,
    series: remembered?.series ?? noteCoverSeries(workTitle, title),
  };
}

/**
 * 保存した扉絵の形と連載名から、覚える値を作る。
 * 連載名が初めの値（`noteCoverSeries`）のままなら、形だけを覚える。覚えると、作品の名前を変えても古い名前で始まり、
 * 題が作品の名前と同じ記事では同じ字が2つ並ぶ。
 * 初めの値が空でも、前に連載名を覚えていれば、欄に出ていた字を作者が空にしたので、空を覚える
 */
export function noteCoverChoiceToKeep(
  saved: NoteCoverChoice,
  remembered: NoteCoverChoice | undefined,
  workTitle: string,
  title: string
): NoteCoverChoice {
  const initial = noteCoverSeries(workTitle, title);
  const clearedByAuthor = initial === "" && remembered?.series !== undefined;
  return saved.series === initial && !clearedByAuthor ? { form: saved.form } : saved;
}

/* ── 題の折り返し ───────────────────────────── */

/**
 * 題の組み方をゆるめる（先に分ける所・「…」と言われた をあきらめる）のに要る、字の大きさの差（px）。
 * 絵を並べて決めた（2026-12-23）：「…」と言われた の題は、連載名の形では 76px の2行が 88px の3行より読みやすく
 * （差 12px）、隅の置き場では 64px の2行は小さすぎて 80px の3行がよい（差 16px）
 */
export const NOTE_COVER_LOOSEN_GAIN = 16;

/*
  画面の台本へは source を渡し、向こうで `new RegExp(…, "gu")` にする。台本へ正規表現を直に書くと、
  後読みを知らないブラウザで台本ごと読めなくなるため（作れなければ、1字ずつの折り返しへ戻る）
*/

/** 行の頭に置かない字（句読点・閉じ括弧・長音）。前の行の末へぶら下げる */
export const NOTE_COVER_NO_HEAD = "、。，．,.・：；？！?!ー」』）)】〉》〕…‥";

/**
 * 題を先に分ける所：読点・句点・！？…の後ろ／開きかぎの前／閉じかぎの後ろ。
 * 閉じかぎの後ろは、次がひらがなのときは分けない（「…」と言われた、は続けて読む）
 */
export const NOTE_COVER_TITLE_BREAK =
  "(?<=[、。！？…‥])(?![\\s、。，．,.・：；？！?!ー」』）)】〉》〕…‥])" +
  "|(?<=[^\\s「『（(【〈《〔])(?=[「『（(【〈《〔])" +
  "|(?<=[」』）)】〉》〕])(?=[^\\sぁ-ん、。，．,.・：；？！?!ー」』）)】〉》〕…‥])";

/**
 * 切らない所：漢字＋送り仮名1字＋漢字（食い違う・書き直す）。
 * ブラウザの言葉の切れ目（auto-phrase）は「食い／違って」と切る（2026-12-20 作者の指摘。Edge 159 でも切れた）
 */
export const NOTE_COVER_TITLE_KEEP =
  "(?<=\\p{Script=Han}[いきぎしじちみびりえけげせぜめべれ])(?=\\p{Script=Han})";

/**
 * 切らない所：閉じかぎとひらがなの間と、「…」と の後ろの「言われた」など（「…」と言われた、を1続きで見せる）。
 * 長くて組めない題では、こちらだけあきらめる
 */
export const NOTE_COVER_TITLE_KEEP_QUOTE =
  "(?<=[」』）)】〉》〕])(?=[ぁ-ん])|(?<=[」』）)】〉》〕]と)(?=[言思書聞呼答い])";

/* ── 置き場 ─────────────────────────────────── */

/** 扉絵の置き場（設定フォルダーの下） */
export const NOTE_COVER_DIR = "note扉絵";

/** 記事のファイル名から、扉絵のファイル名（拡張子を除いた名前＋ .png） */
export function noteCoverFileName(episodeFileName: string): string {
  const base = path.basename(episodeFileName);
  return `${path.basename(base, path.extname(base))}.png`;
}

/** 扉絵の場所（`<設定>/note扉絵/<記事の名前>.png`） */
export function noteCoverPath(settingsDir: string, episodePath: string): string {
  return path.join(settingsDir, NOTE_COVER_DIR, noteCoverFileName(episodePath));
}

/* ── 封筒へ載せる ─────────────────────────────── */

/** 扉絵として載せてよい形（ヘルパー 1.3.0 の `COVER_MIMES`。GIF は note の見出し画像に入らない） */
export const NOTE_COVER_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
export type NoteCoverMime = (typeof NOTE_COVER_MIMES)[number];

/** 扉絵1枚の上限（ヘルパーと同じ 10MB）。images との合計 25MB は `POSTING_ENVELOPE_IMAGE_LIMITS` */
export const NOTE_COVER_MAX_BYTES = 10 * 1024 * 1024;

/**
 * 中身の頭の印で形を決める（拡張子では決めない。ヘルパーの `COVER_SIGNATURES` と同じ印）。
 * 頭の印と mime が食い違うと、ヘルパーが扉絵を捨てる
 */
export function sniffNoteCoverMime(bytes: Uint8Array): NoteCoverMime | undefined {
  const starts = (sig: ReadonlyArray<number | null>) =>
    bytes.length >= sig.length && sig.every((value, i) => value === null || bytes[i] === value);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50])) return "image/webp";
  return undefined;
}

/**
 * PNG の縦横（IHDR）。PNG でない・短すぎるなら undefined。
 * 保存のときに 1280×670 かを見る（画面の canvas から届いたものを信用しない）
 */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (sniffNoteCoverMime(bytes) !== "image/png" || bytes.length < 24) return undefined;
  // 8バイトの印のあと、長さ4バイト・"IHDR"・幅4バイト・高さ4バイト
  if (String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== "IHDR") return undefined;
  const read = (at: number) => ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
  return { width: read(16), height: read(20) };
}

/** 扉絵を載せなかった理由 */
export type NoteCoverSkipReason = "format" | "tooLarge" | "totalTooLarge";

const COVER_SKIP_TEXT: Record<NoteCoverSkipReason, string> = {
  format: "PNG・JPEG・WebP として読み込めません",
  tooLarge: "10MBを超えています",
  totalTooLarge: "本文の画像と合わせて25MBを超えます",
};

/**
 * 扉絵を載せなかったときの知らせ（載せなかったことを先に言う）。
 * 本文の貼り込みは止めない（扉絵は飾り。ヘルパーも扉絵だけを捨てる）
 */
export function noteCoverSkipNotice(fileName: string, reason: NoteCoverSkipReason): string {
  return (
    `扉絵（${fileName}）はヘルパーへ渡す形に載せませんでした（${COVER_SKIP_TEXT[reason]}）。` +
    "note の画面で見出し画像を入れてください。"
  );
}
