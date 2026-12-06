/**
 * 脚本の面（入口「原稿（脚本）」。設計書6.70.3、作者の決定 2026-11-18・2026-12-06）の
 * 土台になる純粋関数。
 *
 * - 案A：行の種類の切り替え（ボタン・Alt+1〜4・空の行の頭の Tab）と、台詞の役名の候補
 * - 案F：役名を揃える列と、役名ごとの色
 * - 案E：場面（柱から次の柱の前まで）の札と、場面の移し
 *
 * **画面は、ここが返した答えを当てるだけ**（読み分けを画面の台本へ写さない）。画面は
 * 拡張機能へ本文を渡して答えをもらい、変わった本文を自分の打った字と同じ道
 * （文書へ変わった所だけを当てる）で送る。
 *
 * **ここは原稿を書き換えない。** 返すのは「こう替えられる」という行・本文だけで、
 * 当てるのは作者の操作（ボタン・キー・札の引きずり）があったときだけ。読み分けに
 * 迷った行は、迷いのまま返す（作者の答え 2026-11-18「組んで見せるだけ」）。
 *
 * vscode に触らない。
 */

import { countChars } from "./charCount";
import { classifyScriptLine, SCRIPT_ROLE_MAX } from "./scriptLines";
import {
  readScriptText,
  switchScriptLineKind,
  type ScriptSwitchKind,
} from "./scriptReading";

// ── 場面（案E） ─────────────────────────────────────

/** 柱1つぶんの場面 */
export interface ScriptScene {
  /** 柱の行の番号（0から） */
  start: number;
  /** 次の柱の行の番号（無ければ本文の終わり）。この行は含まない */
  end: number;
  /** 柱（頭の ○ を外したもの） */
  hashira: string;
  /** 出る人（台詞の話し手。出た順、重なりなし） */
  roles: string[];
  /** 最初のト書き（頭の字下げを外したもの。音・転換は除く。無ければ空） */
  firstTogaki: string;
  /** 字数（空白・改行・ルビの読みを数えない） */
  chars: number;
}

export interface ScriptSceneLayout {
  /** 本文を `\n` で割った行（`\r` は行に残る） */
  lines: string[];
  /** 頭（最初の柱より前）の終わり。この行から最初の場面が始まる */
  headEnd: number;
  scenes: ScriptScene[];
  /** 本文が改行で終わるか（最後の空の要素を、どの場面にも入れない） */
  endsWithNewline: boolean;
}

/**
 * 柱の行か。**確かな柱（行頭の ○・〇）だけを場面の境にする。**
 *
 * 候補の柱（◯ や `場所（夜）`）を境にすると、作者が柱のつもりで書いていない行で
 * 場面が割れ、移したときに思わぬ行まで動く。画面の太字の柱と同じ判定
 * （`classifyScriptLine`）にそろえる。
 */
function isSceneHead(line: string): boolean {
  return classifyScriptLine(line) === "hashira";
}

/**
 * 本文を、頭と場面に分ける。`characterNames`（設定資料の人物）を渡すと、`名前：本文` の
 * 形の台詞の話し手も札の「出る人」に入る
 */
export function splitScriptScenes(
  text: string,
  characterNames: readonly string[] = []
): ScriptSceneLayout {
  const all = text.split("\n");
  const endsWithNewline = all.length > 1 && all[all.length - 1] === "";
  // 末尾の改行は、どの場面にも入れない（移したあとも最後に残す）
  const lines = endsWithNewline ? all.slice(0, -1) : all;
  const starts: number[] = [];
  lines.forEach((line, index) => {
    if (isSceneHead(line)) starts.push(index);
  });
  const headEnd = starts.length > 0 ? starts[0] : lines.length;

  // 役名は全文の読みから取る（候補の台詞「名前：本文」の話し手も、作品の人物で決まる）
  const reading = readScriptText(
    lines.map((line) => line.replace(/\r$/, "")).join("\n"),
    characterNames
  );
  const scenes = starts.map((start, at): ScriptScene => {
    const end = at + 1 < starts.length ? starts[at + 1] : lines.length;
    const roles: string[] = [];
    let firstTogaki = "";
    for (let index = start; index < end; index++) {
      const read = reading.lines[index];
      if (read.kind === "serifu" && read.role && !roles.includes(read.role)) {
        roles.push(read.role);
      }
      if (!firstTogaki && read.kind === "togaki" && !read.cue) {
        firstTogaki = lines[index].replace(/\r$/, "").replace(/^[　 \t]+/, "");
      }
    }
    return {
      start,
      end,
      hashira: lines[start].replace(/\r$/, "").slice(1),
      roles,
      firstTogaki,
      chars: countChars(lines.slice(start, end).join("\n")).net,
    };
  });
  return { lines, headEnd, scenes, endsWithNewline };
}

/**
 * 場面 `from` を、場面 `to` の前へ移す（`to` が場面の数なら最後へ）。
 *
 * **行を並べ替えるだけで、字は1字も変えない**（長さも行の集まりも同じ）。頭（最初の
 * 柱より前）と末尾の改行は動かさない。同じ場所への移し・範囲の外は undefined。
 *
 * 移した本文は、画面が1回の編集として文書へ当てる（Ctrl+Z 1回で戻る）。
 */
export function moveScriptScene(
  text: string,
  from: number,
  to: number
): { text: string; movedLines: number; start: number } | undefined {
  const layout = splitScriptScenes(text);
  const count = layout.scenes.length;
  if (!Number.isInteger(from) || !Number.isInteger(to)) return undefined;
  if (from < 0 || from >= count || to < 0 || to > count) return undefined;
  if (to === from || to === from + 1) return undefined;
  const blocks = layout.scenes.map((scene) => layout.lines.slice(scene.start, scene.end));
  const moving = blocks[from];
  const order = blocks.filter((_, index) => index !== from);
  // 抜いたあとの並びで数え直す（後ろへ移すときは1つ詰まる）
  const at = to > from ? to - 1 : to;
  order.splice(at, 0, moving);
  const lines = [...layout.lines.slice(0, layout.headEnd), ...order.flat()];
  const joined = lines.join("\n") + (layout.endsWithNewline ? "\n" : "");
  // 移した場面の柱の行（画面がカーソルを置く）
  const start =
    layout.headEnd + order.slice(0, at).reduce((sum, block) => sum + block.length, 0);
  return { text: joined, movedLines: moving.length, start };
}

// ── 役名（案A・案F） ─────────────────────────────────

/** 役名の色の枠の数（画面の CSS が同じ数の色を持つ。views/scriptSurfaceScript.ts） */
export const SCRIPT_ROLE_COLOR_SLOTS = 8;

/**
 * 揃える列の上限（字）。役名がこれより長い台詞は、列からはみ出さずに自分の「「」の位置で
 * ぶら下げる（本文は無傷）。8字までにしたのは、揃えの列が右へ寄りすぎると、短い名前の
 * 台詞の行頭に大きな空きができて読みにくいため（見本 `案F_役名を揃える` の幅）
 */
export const SCRIPT_ALIGN_MAX = 8;

/** 名前から決まる最初の枠（同じ名前はいつも同じ枠を指す） */
function roleSlotSeed(name: string, slots: number): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash % slots;
}

/**
 * 役名に色の枠を当てる。**名前から決めた枠を先に使い、ぶつかったら次の空き枠へ。**
 *
 * 出た順だけで決めると、前に新しい人物の台詞を1行足しただけで全員の色が入れ替わる。
 * 名前から決めておけば、ぶつからない限り色は変わらない。枠より人が多ければ同じ色を
 * 分け合う（見分けにくくなるだけで、本文には触れない）
 */
export function assignScriptRoleColors(
  roles: readonly string[],
  slots: number = SCRIPT_ROLE_COLOR_SLOTS
): Map<string, number> {
  const colors = new Map<string, number>();
  const used = new Set<number>();
  for (const role of roles) {
    if (colors.has(role)) continue;
    let slot = roleSlotSeed(role, slots);
    if (used.size < slots) {
      while (used.has(slot)) slot = (slot + 1) % slots;
    }
    used.add(slot);
    colors.set(role, slot);
  }
  return colors;
}

/** 役名として使える名前か（台詞の形 `役名「` の決まりと同じ） */
const ROLE_OK = new RegExp(`^[^\\s「」]{1,${SCRIPT_ROLE_MAX}}$`);

/**
 * 台詞へ替えるときの役名の候補（案A）。
 *
 * 並びは、**この本文で確かに台詞になっている役名（多い順、同じなら先に出た順）**、
 * そのあとに**設定資料の人物で本文にまだ台詞の無い人**。書いている台本の主な話し手を
 * 上に置き、設定資料だけの人物（まだ話していない）は下に置く。
 *
 * `preferred` は最初に選んでおく候補：その行より前で、**直前の話し手とは別の、
 * いちばん近い話し手**（掛け合いなら次はその人の番）。いなければ先頭。
 */
export function scriptRoleCandidates(
  text: string,
  characterNames: readonly string[],
  lineIndex: number
): { names: string[]; preferred: number } {
  const reading = readScriptText(text);
  const counts = new Map<string, number>();
  const speakersBefore: string[] = [];
  reading.lines.forEach((read, index) => {
    if (read.kind !== "serifu" || read.confidence !== "sure" || !read.role) return;
    counts.set(read.role, (counts.get(read.role) ?? 0) + 1);
    if (index < lineIndex) speakersBefore.push(read.role);
  });
  const fromText = [...counts.keys()].sort(
    (a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0)
  );
  const names: string[] = [];
  for (const name of [...fromText, ...characterNames]) {
    const trimmed = name.trim();
    if (!ROLE_OK.test(trimmed) || names.includes(trimmed)) continue;
    names.push(trimmed);
  }
  let preferred = 0;
  const last = speakersBefore[speakersBefore.length - 1];
  for (let at = speakersBefore.length - 1; at >= 0; at--) {
    if (speakersBefore[at] === last) continue;
    const found = names.indexOf(speakersBefore[at]);
    if (found >= 0) preferred = found;
    break;
  }
  return { names, preferred };
}

/**
 * 役名の欄の字数（画面に見える字）。ルビは親文字だけを数え、括弧の指示（`（奥から）`）は
 * 欄に入れて数える（台詞の頭の位置は、括弧の後ろの「「」で決まるため）
 */
export function scriptRoleCells(role: string): number {
  const visible = role
    .replace(/\{([^|}]+)\|[^}]*\}/g, "$1")
    .replace(/｜([^《》｜]+)《[^》]*》/g, "$1")
    .replace(/《[^》]*》/g, "");
  return Array.from(visible).length;
}

// ── 行の種類の切り替え（案A） ───────────────────────────

/** 印だけの行（中身の無い行）の種類。`empty` は何も無い行 */
export type ScriptBlankKind = "empty" | ScriptSwitchKind;

const BLANK_SERIFU = new RegExp(`^[^\\s「」]{1,${SCRIPT_ROLE_MAX}}「」?$`);
const BLANK_CUE = /^　(?:ＳＥ|SE|Ｍ|M|ＢＧＭ|BGM)[　 \t]*$/;

/**
 * 印だけの行の形（正規表現の本体。**文字列で持つ**）。画面の台本は Tab を押した瞬間に
 * 「奪うか、今までどおり通すか」を決める（拡張機能へ訊いてからでは遅い）ので、この
 * 文字列をそのまま埋め込む。`scriptBlankKind` も同じ文字列で見る（写しを置かない）
 */
export const SCRIPT_BLANK_LINE_PATTERN =
  "^(?:|\\u3000|[\\u25CB\\u3007]|[^\\s「」]{1," +
  SCRIPT_ROLE_MAX +
  "}「」?|\\u3000(?:ＳＥ|SE|Ｍ|M|ＢＧＭ|BGM)[\\u3000 \\t]*)$";
const BLANK_LINE = new RegExp(SCRIPT_BLANK_LINE_PATTERN);

/**
 * 印だけの行か。印だけなら、その種類。中身のある行は undefined。
 *
 * **Tab は「空の行の頭」でだけ種類を替える**（作者の答え 2026-11-18）。1回押すと行に印が
 * 入る（空の行→全角空白）ので、印だけの行も「空の行」として数えないと、2回目から
 * 巡らなくなる。
 */
export function scriptBlankKind(line: string): ScriptBlankKind | undefined {
  if (!BLANK_LINE.test(line)) return undefined;
  if (line === "") return "empty";
  if (line === "　") return "togaki";
  if (line === "○" || line === "〇") return "hashira";
  if (BLANK_CUE.test(line)) return "cue";
  if (BLANK_SERIFU.test(line)) return "serifu";
  return undefined;
}

/** 印だけの行を、その種類の印だけの行にする */
function blankLineOf(to: ScriptSwitchKind, role?: string): string | undefined {
  switch (to) {
    case "togaki":
      return "　";
    case "hashira":
      return "○";
    case "cue":
      return "　ＳＥ　";
    case "serifu":
      return role !== undefined && ROLE_OK.test(role) ? `${role}「」` : undefined;
  }
}

/**
 * 空の行の頭の Tab（案A）。ト書き→柱→台詞→音・転換→ト書き の順に替える。
 *
 * - 中身のある行は undefined（Tab を奪わない。今までどおりの動き）
 * - 台詞へ替えるのに役名が無いときは `{ to: "serifu" }` だけを返す（画面が役名の候補を
 *   出し、選んだ役名を添えて頼み直す）
 */
export function scriptTabCycle(
  line: string,
  role?: string
): { to: ScriptSwitchKind; line?: string } | undefined {
  const kind = scriptBlankKind(line);
  if (kind === undefined) return undefined;
  const order: readonly ScriptSwitchKind[] = ["togaki", "hashira", "serifu", "cue"];
  const to = kind === "empty" ? "togaki" : order[(order.indexOf(kind) + 1) % order.length];
  const next = blankLineOf(to, role);
  return next === undefined ? { to } : { to, line: next };
}

/**
 * 行の種類を替える（上の列のボタン・Alt+1〜4）。**頭の字だけを替え、本文の字は変えない。**
 *
 * 中身のある行は `switchScriptLineKind`（`scriptReading.ts`）に任せる。印だけの行は、
 * 印だけの行にする——`遠野「」` をト書きへ替えて `　「」` が残ると、作者が消すことになる。
 * 台詞に役名が無い・使えないときは undefined（画面が役名を訊く）。
 */
export function scriptSwitchLine(
  line: string,
  to: ScriptSwitchKind,
  role?: string
): string | undefined {
  if (scriptBlankKind(line) !== undefined) return blankLineOf(to, role);
  return switchScriptLineKind(line, to, role);
}

/**
 * 切り替えたあとのカーソルの位置（行の中の位置）。**本文の同じ字の前に置く。**
 *
 * 頭の字だけが替わるので、後ろの共通の部分では行末からの距離を保つ。台詞で包んで
 * 末尾に `」` が付いたときは、その前に置く（続きを打てるように）。
 */
export function caretAfterScriptSwitch(before: string, after: string, caret: number): number {
  const closed = after.endsWith("」") && !before.endsWith("」") ? 1 : 0;
  const body = after.slice(0, after.length - closed);
  let suffix = 0;
  const max = Math.min(before.length, body.length);
  while (
    suffix < max &&
    before[before.length - 1 - suffix] === body[body.length - 1 - suffix]
  ) {
    suffix++;
  }
  const at = Math.max(0, Math.min(before.length, caret));
  if (at >= before.length - suffix) return body.length - (before.length - at);
  return body.length - suffix;
}

// ── 画面へ渡す読み（案A・F・E） ───────────────────────────

/**
 * 1行の読み（画面が行の字から引く。同じ字の行は同じ読みになる——読み分けは行の字と
 * 作品の人物だけで決まるため）。
 *
 * - `k`：組み方（hashira・togaki・serifu）か、迷い（unsure）
 * - `c`：音・転換の印（ト書きと同じ字下げで色だけ変える）
 * - `n`：台詞の役名の欄の字数（揃えと、ぶら下げの幅）
 * - `d`：台詞の区切りの字（`「` か、`名前：本文` の `：`）
 * - `col`：役名の色の枠
 * - `why`：迷いの理由（画面の行に添える）
 */
export interface ScriptSurfaceLine {
  k: "hashira" | "togaki" | "serifu" | "unsure";
  c?: 1;
  n?: number;
  d?: string;
  col?: number;
  why?: string;
}

/** 札に載せる場面（画面へ渡す形） */
export interface ScriptSurfaceScene {
  start: number;
  end: number;
  hashira: string;
  roles: string[];
  firstTogaki: string;
  chars: number;
}

export interface ScriptSurfaceReading {
  /** 行の字 → 読み（印の要らない行〔空行・付箋〕は載せない） */
  lines: Array<[string, ScriptSurfaceLine]>;
  /** 迷いの行の数 */
  unsure: number;
  /** 揃える列（字。0 なら揃えない） */
  align: number;
  /** 頭の終わり（場面の札の前の行数） */
  headEnd: number;
  scenes: ScriptSurfaceScene[];
}

/** 台詞の行の、役名と区切りの字（`役名「` か `名前：`） */
function roleHeadOf(line: string): { role: string; delimiter: string } | undefined {
  const quote = line.indexOf("「");
  const colon = line.search(/[：:]/);
  if (colon > 0 && (quote < 0 || colon < quote)) {
    return { role: line.slice(0, colon), delimiter: line[colon] };
  }
  if (quote > 0) return { role: line.slice(0, quote), delimiter: "「" };
  return undefined;
}

/**
 * 全文を読み、画面へ渡す形にする（案A の迷い・音・転換、案F の揃えと色、案E の札）。
 *
 * 人物は設定資料の呼び名（`characterNames`）と、本文で確かに台詞になっている役名。
 * **候補の読み（`千尋：…`・◯・半角空白の字下げ）も、本文はそのままで組む**（作者の
 * 答え 2026-11-18）。迷いの行は今の組み方のまま、波線で見せる。
 */
export function readScriptSurface(
  text: string,
  characterNames: readonly string[]
): ScriptSurfaceReading {
  const rawLines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const reading = readScriptText(rawLines.join("\n"), characterNames);
  const speakers: string[] = [];
  for (const read of reading.lines) {
    if (read.kind === "serifu" && read.role && !speakers.includes(read.role)) {
      speakers.push(read.role);
    }
  }
  const colors = assignScriptRoleColors(speakers);
  const lines = new Map<string, ScriptSurfaceLine>();
  let unsure = 0;
  let widest = 0;
  rawLines.forEach((line, index) => {
    const read = reading.lines[index];
    if (read.kind === "unsure") unsure++;
    if (lines.has(line)) return;
    if (read.kind === "blank" || read.kind === "memo") return;
    if (read.kind === "unsure") {
      lines.set(line, { k: "unsure", ...(read.reason ? { why: read.reason } : {}) });
      return;
    }
    if (read.kind === "serifu") {
      const head = roleHeadOf(line);
      const entry: ScriptSurfaceLine = { k: "serifu" };
      if (head) {
        entry.n = scriptRoleCells(head.role);
        entry.d = head.delimiter;
        widest = Math.max(widest, entry.n);
      }
      if (read.role && colors.has(read.role)) entry.col = colors.get(read.role);
      lines.set(line, entry);
      return;
    }
    lines.set(line, read.cue ? { k: read.kind, c: 1 } : { k: read.kind });
  });
  const layout = splitScriptScenes(text, characterNames);
  return {
    lines: [...lines],
    unsure,
    align: Math.min(widest, SCRIPT_ALIGN_MAX),
    headEnd: layout.headEnd,
    scenes: layout.scenes.map((scene) => ({
      start: scene.start,
      end: scene.end,
      hashira: scene.hashira,
      roles: scene.roles,
      firstTogaki: scene.firstTogaki,
      chars: scene.chars,
    })),
  };
}
