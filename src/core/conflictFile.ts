/**
 * 競合マーカーの解析（設計書5.5.4）。
 *
 * 同一人物が環境を渡り歩いて書くため、「どちらが正しいか」は
 * 本人が見れば分かる。機械的なマージを試みるより、
 * **両方を並べて選ばせる方が速く確実**である。
 *
 * ここは判定と組み立てだけを行い、ファイルへは書かない。
 * 原稿への書き込みはgit自身にやらせる（`checkout --ours` など）。
 * この拡張機能は既存の原稿ファイルを上書きしない、という
 * 不変条件を崩さないためである。
 */

/** 競合している1か所 */
export interface ConflictHunk {
  /** 本文（LF区切り）の何行目から始まるか（0始まり） */
  startLine: number;
  /** この環境の版のラベル（`<<<<<<< HEAD` の HEAD の部分） */
  oursLabel: string;
  /** 別環境の版のラベル（`>>>>>>> origin/main` の右側） */
  theirsLabel: string;
  /** この環境の版の行 */
  ours: string[];
  /** 別環境の版の行 */
  theirs: string[];
  /** 共通の祖先（diff3形式のときだけ入る） */
  base?: string[];
}

export interface ConflictParseResult {
  hunks: ConflictHunk[];
  /** 開始と終了が噛み合っていない箇所があったか */
  malformed: boolean;
}

/**
 * 始まりの印。**git は、名前の変更が絡むと印を7文字より長く書く**（2台で別々の名前に変えた・同じ名前に変えた。
 * 札は必ず「版:道」になる）。7文字だけを探していて、印ごと原稿が記録・送信されていた（2026-12-25）。
 * 作者の飾りの線と取り違えないよう、長いものは札の形まで見る
 */
const START = /^(?:<{7}(?:\s(.*))?|<{8,10} (\S+?:\S.*))$/;

/** 印の行の目印（始まりと終わりだけ。「=======」は作者の飾りのことがあるので見ない） */
const MARKER_LINE = /^(?:(?:<{7}|>{7})(?:\s|$)|(?:<{8,10}|>{8,10}) \S+?:\S)/m;

/** 競合の始まりか終わりの印の行があるか（長い印も） */
export function hasMarkerLines(text: string): boolean {
  return MARKER_LINE.test(text);
}

/** 1つの食い違いの中の印は、始まりの印と同じ長さ */
function marksOf(startLine: string): { size: number; base: RegExp; separator: RegExp; end: RegExp } {
  const size = /^<*/.exec(startLine)?.[0].length ?? 7;
  return {
    size,
    base: new RegExp(`^\\|{${size}}(?:\\s(.*))?$`),
    separator: new RegExp(`^={${size}}\\s*$`),
    end: new RegExp(`^>{${size}}(?:\\s(.*))?$`),
  };
}

/**
 * 競合マーカーを読み取る。
 *
 * 入力は改行をLFへ揃えた本文（`decodeBytes` の `text`）を前提とする。
 * 元の改行コードは呼び出し側が保持しているので、ここでは扱わない。
 */
export function parseConflicts(text: string): ConflictParseResult {
  const lines = text.split("\n");
  const hunks: ConflictHunk[] = [];
  let malformed = false;

  let index = 0;
  while (index < lines.length) {
    const startMatch = START.exec(lines[index]);
    if (!startMatch) {
      index++;
      continue;
    }

    const startLine = index;
    const oursLabel = (startMatch[1] ?? startMatch[2] ?? "").trim();
    const marks = marksOf(lines[index]);
    const ours: string[] = [];
    const theirs: string[] = [];
    let base: string[] | undefined;
    let section: "ours" | "base" | "theirs" = "ours";
    let theirsLabel = "";
    let closed = false;

    index++;
    while (index < lines.length) {
      const line = lines[index];

      // マーカーの入れ子は解釈しない。手で編集途中の可能性が高く、
      // 想像で読み解くと誤った版を採用させてしまう
      if (START.test(line) && marksOf(line).size === marks.size) break;

      if (marks.base.test(line)) {
        section = "base";
        base = [];
        index++;
        continue;
      }
      if (marks.separator.test(line)) {
        section = "theirs";
        index++;
        continue;
      }
      const endMatch = marks.end.exec(line);
      if (endMatch) {
        theirsLabel = (endMatch[1] ?? "").trim();
        closed = true;
        index++;
        break;
      }

      if (section === "ours") ours.push(line);
      else if (section === "base") base?.push(line);
      else theirs.push(line);

      index++;
    }

    if (!closed) {
      malformed = true;
      continue;
    }
    hunks.push({ startLine, oursLabel, theirsLabel, ours, theirs, base });
  }

  return { hunks, malformed };
}

export type ConflictChoice = "ours" | "theirs";

/**
 * 競合マーカーを取り除いて、選んだ側だけの本文を組み立てる。
 *
 * **すべての箇所に同じ選択を適用する。** 箇所ごとに選ばせる形は
 * 作らない。1ファイルの中で版が混ざると、前後のつながりが壊れた
 * 原稿ができあがり、しかもそれに気づきにくい。
 */
export function resolveConflicts(text: string, choice: ConflictChoice): string {
  const lines = text.split("\n");
  const parsed = parseConflicts(text);
  if (parsed.hunks.length === 0) return text;

  const result: string[] = [];
  let cursor = 0;

  for (const hunk of parsed.hunks) {
    // マーカーの手前まではそのまま
    for (let line = cursor; line < hunk.startLine; line++) {
      result.push(lines[line]);
    }
    result.push(...(choice === "ours" ? hunk.ours : hunk.theirs));
    cursor = endLineOf(lines, hunk.startLine) + 1;
  }
  for (let line = cursor; line < lines.length; line++) {
    result.push(lines[line]);
  }
  return result.join("\n");
}

/**
 * 競合マーカーの入ったファイルから、選んだ側の文だけを残したバイト列を作る（`resolveConflicts` のバイト版）。
 *
 * **残す行は、元のバイトのまま置く。** マーカーの行と、選ばなかった側の行を取り除くだけなので、
 * 文字コード・改行・BOM を変えない。2台で文字コードの違う原稿がぶつかっても、選んだ側の字は化けない。
 * 印はどの文字コードでも同じ並びなので、文字に直さずに見分けられる（Shift_JIS でも、行の頭に
 * 2バイト目は来ない）。
 *
 * マーカーが1つも読めない・閉じていないときは undefined（想像で補わない）。**2台の文の境目が決められない
 * ときも同じ**——作者の本文に「=======」だけの行（見出しの下線・飾り）があると、git の区切りと見分けが
 * 付かない。1つ目を区切りと決めると、残すはずの段落がもう一方の文に混ざって消える（2026-12-24）。
 *
 * @param endsWithoutNewline 選んだ側の版が、もともと末尾に改行を持たないか。git は末尾の文がぶつかると
 *   印を置くために改行を足すので、足した分を戻す
 */
export function keepConflictSide(
  bytes: Uint8Array,
  choice: ConflictChoice,
  endsWithoutNewline = false
): Uint8Array | undefined {
  const lines = splitLines(bytes);
  const kept: Uint8Array[] = [];
  let hunks = 0;
  /** 最後のマーカーのあとに、まだ何も置いていないか（＝ぶつかった所が末尾か） */
  let atEnd = false;
  let section: "outside" | "ours" | "base" | "theirs" = "outside";
  /** いま開いている食い違いの、印の長さ */
  let size = 7;
  for (const line of lines) {
    const found = section === "outside" ? markOf(line, "<>") : markOf(line, "<|=>", size);
    if (section === "outside" && found) size = found.size;
    const mark = found?.symbol;
    if (section === "outside") {
      // 食い違いの外に閉じる印だけがある。前に印ごと記録された文が、もう一度食い違った形
      if (mark === ">") return undefined;
      if (mark === "<") section = "ours";
      else {
        kept.push(line);
        atEnd = false;
      }
      continue;
    }
    if (mark === "<") return undefined;
    if (mark === "|") {
      if (section !== "ours") return undefined;
      section = "base";
    } else if (mark === "=") {
      if (section === "theirs") return undefined;
      section = "theirs";
    } else if (mark === ">") {
      section = "outside";
      hunks++;
      atEnd = true;
    } else if (section === choice) kept.push(line);
  }
  if (section !== "outside" || hunks === 0) return undefined;

  const joined = concatBytes(kept);
  if (!atEnd || !endsWithoutNewline || joined.at(-1) !== LF) return joined;
  return joined.slice(0, joined.at(-2) === CR ? -2 : -1);
}

const LF = 0x0a;
const CR = 0x0d;

/** 改行（LF）ごとに分ける。改行も含めて返す */
function splitLines(bytes: Uint8Array): Uint8Array[] {
  const lines: Uint8Array[] = [];
  let from = 0;
  while (from < bytes.length) {
    const at = bytes.indexOf(LF, from);
    const to = at < 0 ? bytes.length : at + 1;
    lines.push(bytes.subarray(from, to));
    from = to;
  }
  return lines;
}

/**
 * その行がマーカーなら、その記号と長さ。`among` に無い記号は見ない（`parseConflicts` の読み方と同じ）。
 * `size` を渡せば、その長さの印だけ（食い違いの中）。渡さなければ、7文字か、札の付いた長い印（食い違いの外）
 */
function markOf(line: Uint8Array, among: string, size?: number): { symbol: string; size: number } | undefined {
  const symbol = String.fromCharCode(line[0] ?? 0);
  if (!among.includes(symbol)) return undefined;
  let length = 1;
  while (line[length] === line[0]) length++;
  if (size === undefined ? length < 7 || length > 10 : length !== size) return undefined;
  const isEnd = (one: number | undefined): boolean => one === undefined || one === CR || one === LF;
  // 後ろは空白か行末（続けて並んだ飾りの線と取り違えない）
  const next = line[length];
  if (!isEnd(next) && next !== 0x20 && next !== 0x09) return undefined;
  // 長い印は、札（「版:道」）まで見る（`START` と同じ）
  if (size === undefined && length > 7 && !/^ \S+?:\S/.test(asciiOf(line.subarray(length)))) return undefined;
  if (symbol !== "=") return { symbol, size: length };
  // 「=======」の行は、後ろに字があれば本文（`marksOf` の separator と同じ）
  return line.subarray(length).every((one) => one === 0x20 || one === 0x09 || one === CR || one === LF)
    ? { symbol, size: length }
    : undefined;
}

/** 札の形を見るためだけの字（日本語は化けてよい。空白と「:」だけを見る） */
function asciiOf(bytes: Uint8Array): string {
  return Array.from(bytes, (one) => (one < 0x80 ? String.fromCharCode(one) : "x")).join("");
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

/** そのhunkを閉じている `>>>>>>>` の行番号 */
function endLineOf(lines: string[], startLine: number): number {
  const { end } = marksOf(lines[startLine]);
  for (let line = startLine + 1; line < lines.length; line++) {
    if (end.test(lines[line])) return line;
  }
  return lines.length - 1;
}

/**
 * 退避ファイルの目印。原稿と見分けるために名前へ必ず入る。
 *
 * 判断に迷う場合、片方を消すより両方残す方が安全である。
 * 原稿は失われた時の損害が大きく、あとから統合する手間の方が
 * はるかに軽い（設計書5.5.4）。
 */
const SIDE_FILE_MARKER = ".conflict-";

/**
 * 「両方を残す」で作った退避ファイルか。
 *
 * **退避ファイルは別環境の版の写しであって、原稿ではない。**
 * 走査が原稿として拾うと、同じ話数の本文が2つある状態になり、
 * 文字数が二重に数えられ、AIにも同じ話を2回送ることになる
 * （クラウドAIならそのまま料金になる）。
 */
export function isConflictSideFile(fileName: string): boolean {
  return fileName.includes(SIDE_FILE_MARKER);
}

/**
 * 印が残ると作者が困るファイルか：話・設定資料と、作品の設定（`.aiwriter/config.json`。印が残ると作品そのものが
 * 開けない）。ほかの `.aiwriter` の下は、作り直せるか、読むときに印の行を落とす
 */
export function isAuthoredFile(file: string): boolean {
  if (/(^|\/)\.aiwriter\/config\.json$/.test(file)) return true;
  return /\.(txt|md|json)$/i.test(file) && !/(^|\/)(\.|_schema\/)/.test(file);
}

/**
 * 「両方とも残す」で作る別ファイルの名前（設計書5.5.4）。
 *
 * **形は「元の名前.conflict-年-月-日-時分.拡張子」**（作者の裁定、2026-10-11）。
 * それまでは git の印（`origin/main:本文/第9話.txt` のような長い文字列）を
 * 32字で切って使っていたため、名前が途中で切れ、何の写しか読めなかった。
 * 日時なら、いつそろえたときの写しかが名前だけで分かる。
 *
 * `.conflict-` の目印は必ず残す。`isConflictSideFile` が、原稿の走査から
 * 外すのに使っている（写しを話数として二重に数えないため）。
 *
 * 同じ名前が既にあれば、末尾に -2, -3 … を付ける（`existing` に今ある名前を渡す）。
 * **既にあるファイルは決して潰さない**——前回の写しにしか無い原稿が消える。
 */
export function sideFileName(
  fileName: string,
  when: Date,
  existing: ReadonlySet<string> = new Set()
): string {
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const extension = dot > 0 ? fileName.slice(dot) : "";
  const base = `${stem}${SIDE_FILE_MARKER}${sideFileStamp(when)}`;
  let candidate = `${base}${extension}`;
  for (let attempt = 2; existing.has(candidate); attempt++) {
    candidate = `${base}-${attempt}${extension}`;
  }
  return candidate;
}

/** 別ファイルの名前に入れる日時（YYYY-MM-DD-HHmm。手元の時刻） */
export function sideFileStamp(when: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}` +
    `-${pad(when.getHours())}${pad(when.getMinutes())}`
  );
}

/**
 * 「両方とも残す」で何が起きるかを、選ぶ前に伝える文（作者、2026-10-13 夜
 * 「どうやって統合するかわからない」）。
 *
 * 選ぶ一覧の項目は幅で切れるので、確認の窓（複数行が読める）に出す。
 * `example` は作られる別ファイルの名前の例（`keepBothExample`）。無ければ例を省く。
 */
export function describeKeepBoth(example?: string): string {
  return (
    "「両方とも残す」を選ぶと、このパソコンの文が原稿になり、もう1台の文は同じフォルダーに" +
    `別のファイル${example ? `（例：${example}）` : ""}として残ります。` +
    "あとで読み比べて直せます。"
  );
}

/**
 * 見比べる候補のうち、「両方とも残す」が出るもの（原稿）の1件目から、
 * 別ファイルの名前の例を作る。原稿が無ければ undefined。
 *
 * 設定資料（.json）は「両方とも残す」を出さない（`設定/` に読めない名前の JSON が
 * 増えるため。`resolveConflicts.ts`）ので、例にも使わない。
 * 実際の名前は選んだときの時刻で決まるので、ここでの日時は目安である。
 */
export function keepBothExample(
  files: readonly string[],
  when: Date
): string | undefined {
  const first = files.find((file) => !file.toLowerCase().endsWith(".json"));
  if (!first) return undefined;
  const name = first.slice(first.lastIndexOf("/") + 1) || first;
  return sideFileName(name, when);
}

/**
 * 2台の文が食い違ったままのファイルがあるので、記録しなかったときの文（1行。改行を入れない——
 * 「すべて同期」の報告は、git の文と同じく行で絞る）。
 */
export function describeUndecidedText(files: readonly string[]): string {
  return (
    `2台で同じ所を直したファイルがあり（${listFileNames(files)}）、どちらの文を残すか決まっていません。` +
    "まだ記録していません。"
  );
}

/** 道の並びを、ファイルの名前で3件まで。残りは「ほか N件」 */
export function listFileNames(files: readonly string[]): string {
  const names = files.slice(0, 3).map((file) => file.slice(file.lastIndexOf("/") + 1));
  return names.join("、") + (files.length > 3 ? `、ほか${files.length - 3}件` : "");
}

/**
 * 左右の文の呼び名。
 *
 * - `machines`：git がいま食い違ったままとしている（合流の途中など）。左がこのパソコン、右がもう1台
 * - それ以外：**競合の印ごと記録されてしまった話**。印の札からは、どちらのパソコンの文かを言えない
 *   ——作ったパソコンと、受け取ったパソコンで「このパソコン」が入れ替わる。言えるのは事実だけにする
 */
export function sideNames(
  parsed: ConflictParseResult,
  machines: boolean
): { left: string; right: string; ofMachines: boolean } {
  if (machines) return { left: "このパソコン", right: "もう1台", ofMachines: true };
  const first = parsed.hunks[0];
  // git が、退避した書きかけを戻すときに書く札（2026-12-24 までのこの製品の取り込みで入った印）
  return /^Updated upstream/.test(first?.oursLabel ?? "") && /^Stashed changes/.test(first?.theirsLabel ?? "")
    ? { left: "前に取り込んだ文", right: "書きかけだった文", ofMachines: false }
    : { left: "上に書いてある文", right: "下に書いてある文", ofMachines: false };
}

/** 手で直すときの案内。**消す行を、そのままの字で言う** */
export const FIX_BY_HAND_GUIDE =
  "この話には、2台の文が両方入ったままです。" +
  "要らない方の文と、「<<<<<<<」「=======」「>>>>>>>」の行を消して保存してください。";

/** 競合の規模を1文で伝える */
export function describeConflict(parsed: ConflictParseResult): string {
  if (parsed.hunks.length === 0) {
    return parsed.malformed
      ? "競合マーカーが閉じていません。手で確認してください。"
      : "競合はありません。";
  }
  const lines = parsed.hunks.reduce(
    (total, hunk) => total + Math.max(hunk.ours.length, hunk.theirs.length),
    0
  );
  const note = parsed.malformed
    ? "（閉じていないマーカーもあります）"
    : "";
  return `${parsed.hunks.length}か所・最大${lines}行が食い違っています${note}`;
}

/**
 * どちらの文を残すかを選ぶ一覧の、入力欄の案内（作者の裁定、2026-10-11）。
 *
 * **左右がどちらの機械の文かを、ここで必ず言う。** 差分の見出しは小さく、
 * 作者は一覧の文だけを読んで選ぶことがある。違う箇所の数を添えるのは、
 * 1か所だけの違いか、話の大半が違うのかで、選び方の慎重さが変わるため。
 * 印を読めなかったとき（索引の版を並べたとき）は数を出さない。
 */
export function describeChoicePlaceholder(
  parsed: ConflictParseResult,
  names: { left: string; right: string; ofMachines: boolean } = sideNames(parsed, true)
): string {
  const head = names.ofMachines
    ? "左がこのパソコン、右がもう1台の文です"
    : `左が${names.left}、右が${names.right}です`;
  if (parsed.hunks.length === 0) return head;
  const lines = parsed.hunks.reduce(
    (total, hunk) => total + Math.max(hunk.ours.length, hunk.theirs.length),
    0
  );
  return `${head}（${parsed.hunks.length}か所・最大${lines}行が違います）`;
}
