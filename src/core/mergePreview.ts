/**
 * 分岐したときに「畳めるか」を、畳む前に見る（設計書5.5.16）。
 *
 * **`git merge-tree --write-tree` を使う。** 作業ツリーにもブランチにも触らずに、
 * 畳んだ結果のツリーを算出して衝突を教えてくれる。**押す前に何が起きるかを
 * 出せる**ので、5.5.14（すべて同期）の確認画面と同じ形にできる。
 *
 * **判定を「ファイル名が重なるか」で行ってはならない。** 作者の置き場で実際に
 * 起きた分岐では、重なった6件のうち5件は**両方の環境で同じ原稿を取り込んだ**
 * もので、中身まで同じだった。名前で見ていたら、畳める分岐が行き止まりになる。
 *
 * ここは純粋関数だけを置く（vscodeにもプロセスにも触らない）。
 * 実際に走らせるのは `features/resolveDivergence.ts`。
 */

import { isLearningPath } from "./imeWorkLearningPaths";

export type MergePreviewKind =
  /** 衝突なく畳める */
  | "clean"
  /** 衝突する */
  | "conflicted"
  /** gitが古くて判定できない（`--write-tree` は Git 2.38 以降） */
  | "unsupported"
  /** 走らせられなかった */
  | "failed";

export interface MergePreview {
  kind: MergePreviewKind;
  /** 衝突したファイル（リポジトリからの相対パス）。2台で別々の名前に変えた1組は、手元の名前の1件だけ */
  conflicts: string[];
  /** そのうち、拡張機能が自動で書くもの。規則で畳める */
  autoWritten: string[];
  /** 作者のもの。**機械が決めない**（設計書5.5.4） */
  authored: string[];
  /** 畳んだ結果のツリー。衝突が無いときだけ意味を持つ */
  tree?: string;
  detail?: string;
}

/**
 * 予測を取るためのgitの引数。
 *
 * - `--write-tree`：結果のツリーを作る（**作業ツリーは変わらない**）
 * - `--name-only`：衝突したファイル名だけを出す
 * - `-z`：NUL区切り。**原稿のファイル名には何が入っているか分からない**ので、
 *   引用や改行で壊れない形で受け取る
 */
export function mergeTreeArgs(ours: string, theirs: string): string[] {
  return ["merge-tree", "--write-tree", "--name-only", "-z", ours, theirs];
}

/** 同じ話を、2台で別々の名前に変えた1組（設計書5.5.18 ①） */
export interface RenamedApart {
  /** 元の名前（どちらのパソコンにも、もう無い） */
  from: string;
  /** このパソコンで付けた名前 */
  here: string;
  /** もう1台で付けた名前 */
  there: string;
}

/**
 * `merge-tree -z` の答えから、2台で別々の名前に変えた組を読む。
 *
 * 食い違ったファイルの一覧のあと、空の1つをはさんで、知らせが「道の数・道…・種類・文」の並びで続く
 */
export function parseRenamedApart(stdout: string): RenamedApart[] {
  return readConflictMessages(stdout).pairs;
}

/** 知らせを、別々の名前に変えた組と、ほかの種類の衝突に出てくる名前とに分ける */
function readConflictMessages(stdout: string): { pairs: RenamedApart[]; elsewhere: Set<string> } {
  const fields = stdout.split("\0");
  const found: RenamedApart[] = [];
  const elsewhere = new Set<string>();
  for (let at = fields.indexOf("") + 1; at > 0 && at < fields.length; ) {
    const count = Number(fields[at]);
    if (!Number.isInteger(count) || count < 1) break;
    const [from, here, there] = fields.slice(at + 1, at + 1 + count);
    const kind = fields[at + 1 + count] ?? "";
    if (kind === "CONFLICT (rename/rename)" && count === 3) found.push({ from, here, there });
    else if (kind.startsWith("CONFLICT")) for (const name of fields.slice(at + 1, at + 1 + count)) elsewhere.add(name);
    at += count + 3;
  }
  return { pairs: found, elsewhere };
}

/**
 * 拡張機能が自動で書くファイルか。
 *
 * **ここを広く取ってはいけない。** `.aiwriter/` の下には作者の判断が要るものも
 * 入っている。
 *
 * | 場所 | 畳めるか | 理由 |
 * |---|---|---|
 * | `.aiwriter/stats/` | 畳める | 端末ごとのファイル。読み込むときに合算する（5.5.6） |
 * | `.aiwriter/cache/` | 畳める | 作り直せる |
 * | `.aiwriter/ime/` | 畳める | 学習した文字変換の記録。1台が1ファイルだけを書く。**もう1台の側を残す**（5.5.23） |
 * | `.aiwriter/config.json` | **畳めない** | 告知のハッシュタグ・シリーズ・種類・メモの印など、作者が決めた値が入っている。欄ごとに合わせる（`workConfigMerge.ts`。2026-12-24） |
 * | `.aiwriter/history/`・提案・ロック | **両方の行を残す** | 追記型なので、両方の行を残せば正しい記録になる（`editHistory.ts`）。見分けるのは `isAppendOnlyPath` |
 * | `.aiwriter/pending-characters/`・`pending-settings/` | 畳める | **AIの提案で、まだ資料になっていない。** 再抽出で作り直せる（5.5.18。`pending-settings/` は人物以外の承認待ち、2026-09-23〜） |
 * | `.aiwriter/pending-ledger/` | **畳めない** | 外部AIの台帳の案（章立て・伏線・予定の段。6.87.24）。**再抽出では戻らない**ので、片側を黙って残すと、もう片方の機械で置かれた案（作者がまだ見ていない）が消える。作者に訊く（作者の裁定 2026-10-16 夜の6） |
 * | `.aiwriter/extracted.json` | **畳めない** | 抽出済みの話の記録。正しくは両方の和集合で、片方を残すと再抽出が走る |
 * | `.aiwriter/readings/` | **畳めない**（一覧に載せないので既定で作者に訊く） | 読み上げの読みの辞書。作者が直した読み・消した印（墓標）を含み、片方を残すともう片方の機械での直しが消える（設計書6.42.1） |
 * | `.aiwriter/photo-transcribe-request.json` | **畳めない** | 写真の書き起こしの「AIへの頼み」。作者が書いた文で、片方を残すともう片方の頼みが消える（設計書6.117.7） |
 * | `設定/_schema/` | 畳める | AI向けのスキーマ。次の生成で作り直される（`settingsConflictRule.ts` と同じ判断。0.45.1） |
 * | `設定/{abilities,characters,locations,organizations,world}.md` | 畳める | 設定資料集の書き出し先。次の書き出しで作り直される（0.45.1）。**名指しの5つだけ**——`synopsis.md` のようなあらすじは作者が手で直す |
 * | 原稿・設定資料 | **畳めない** | 作者のもの |
 *
 * **作者の手元で本物の分岐が起きて、生成物を20件のうち11件も1件ずつ選ばされた**
 * （2026-09-11、49 の実測）。`_schema/` と設定資料集の `.md` がここに無く、
 * 「本文」として作者への問いに回っていた。**`.md` は名指しで足す**——
 * `設定/` 直下の `.md` を一律に畳めるとすると、作者が手で直す `synopsis.md`
 * の書き直しが黙って片側へ寄る。
 *
 * **`pending-characters/` は 0.45.0 で畳める側へ移した**（設計書5.5.18）。
 * 承認前の提案なので作者の手はまだ入っておらず、片側を残しても抽出を
 * やり直せば同じものが出てくる。ここを作者への問いに数えていたため、
 * 「同期のたびに解決を求められるのに、中身は自分が書いたものではない」
 * という状態になっていた。
 */
export function isAutoWrittenPath(filePath: string): boolean {
  // Windowsの区切り（\）を / に揃える。符号で書くのは、正規表現の中の
  // 円記号が読みにくいためである
  const normalized = filePath.replace(/[\u005C]/g, "/");
  return (
    /(^|\/)\.aiwriter\/stats\//.test(normalized) ||
    /(^|\/)\.aiwriter\/cache\//.test(normalized) ||
    // 学習した文字変換の記録。**残すのはもう1台の側**（`settleByRule`）。元はそれぞれの端末の IME が持つ
    isLearningPath(normalized) ||
    /(^|\/)\.aiwriter\/pending-characters\//.test(normalized) ||
    // 人物以外の承認待ち（2026-09-23〜）。置き場を分けただけで、
    // まだ資料になっていない提案であることは人物と同じ
    /(^|\/)\.aiwriter\/pending-settings\//.test(normalized) ||
    // 語り手の取り違えの移す案（0.102.3）。次の抽出で積み直せる提案である
    /(^|\/)\.aiwriter\/pending-moves\//.test(normalized) ||
    /*
      外部AIの台帳の案（`.aiwriter/pending-ledger/`。設計書6.87.24）は**ここに入れない**
      （作者の裁定 2026-10-16 夜の6）。ほかの承認待ちと違って再抽出では戻らないので、
      片側を黙って残すと、もう片方の機械で外部AIが置いた案が作者の目に触れずに消える。
      作者が1件ずつ選ぶ側（`classifyConflicts` の manuscripts）へ回す
    */
    // 設定資料の生成物（0.45.1）。設定フォルダーの名前は変えられるので
    // フォルダー名では縛らず、生成物の側の名前で見る
    /(^|\/)_schema\//.test(normalized) ||
    /(^|\/)(abilities|characters|locations|organizations|world)\.md$/.test(normalized)
  );
}

/**
 * 追記型の記録か。**畳むときは、どちらも捨てずに両方の行を残す。**
 *
 * `isAutoWrittenPath` と分けてあるのは、**片側を残すのではなく混ぜる**
 * からである。1行1件の追記しかしない決まりなので、分岐で起きるのは
 * 「行が混ざった」だけであり、**両方を残せば正しい記録になる**
 * （`editHistory.ts` の冒頭にそう書いてある）。片側を残すと、もう片方の
 * 環境で書かれた記録がそこで消える。
 *
 * **作者への問いに回してはならない。** 作者の手元で13作品ぶんの分岐が
 * 起き、これらが1件ずつの見比べに混ざって抜けられなくなった（2026-09-11）。
 * どちらを残すかを訊かれても、答えは「両方」しか無い。
 *
 * 混ぜるのは `editingRepo.ts` の `mergeProposalJsonl`（`lineKey` で同じ行を
 * 1つに畳む純粋関数）。実際に走らせるのは `features/resolveDivergence.ts`。
 *
 * **`history/` の直下の `.jsonl` と、提案・ロックの2つだけにする。**
 * `.aiwriter/` の下の `.jsonl` を一律に混ぜると、あとから追記型でない台帳が
 * 増えたときに黙って混ざる。`history/` は「記録の置き場」として決めてあり、
 * 置かれているもの（編集履歴 `edits.jsonl`・外からの利用とノック
 * `external.jsonl`・AIの指摘への判断 `ai-verdicts.jsonl`）はすべて1行1件の
 * 追記である。名指しにしていたため `external.jsonl` が漏れ、2台で書き足す
 * たびに合わせる処理が止まった（2026-09-28）。**`history/` へ台帳を足すときは、
 * 追記だけの形にすること。**
 */
export function isAppendOnlyPath(filePath: string): boolean {
  // Windowsの区切り（\）を / に揃える。符号で書くのは、正規表現の中の
  // 円記号が読みにくいためである
  const normalized = filePath.replace(/[\u005C]/g, "/");
  return (
    /(^|\/)\.aiwriter\/history\/[^/]+\.jsonl$/.test(normalized) ||
    /(^|\/)\.aiwriter\/proposals\/proposals\.jsonl$/.test(normalized) ||
    /(^|\/)\.aiwriter\/locks\/locks\.jsonl$/.test(normalized)
  );
}

/** gitの返事を読む。**終了コードで分ける**（0＝衝突なし、1＝衝突あり） */
export function parseMergeTree(result: {
  code: number;
  stdout: string;
  stderr: string;
}): MergePreview {
  const empty = { conflicts: [], autoWritten: [], authored: [] };

  // `--write-tree` は Git 2.38 以降。古いgitでは「そんな指定は無い」と言われる
  if (looksUnsupported(result)) {
    return {
      kind: "unsupported",
      ...empty,
      detail: "この操作には Git 2.38 以降が必要です。",
    };
  }

  const fields = result.stdout.split("\0");
  const tree = fields[0]?.trim();

  if (result.code === 0) {
    return { kind: "clean", ...empty, tree: tree || undefined };
  }

  if (result.code !== 1) {
    return {
      kind: "failed",
      ...empty,
      detail: (result.stderr || result.stdout).trim() || "判定できませんでした。",
    };
  }

  // 1件目はツリー。そのあと空の欄が来るまでが衝突したファイル
  const listed: string[] = [];
  for (const field of fields.slice(1)) {
    if (field === "") break;
    listed.push(field);
  }
  // 2台で別々の名前に変えた1組は、元の名前・手元の名前・もう1台の名前の3つで並ぶ。訊くのは1回なので、
  // 手元の名前だけを残す。**手元の名前が並びに無い形は、数え方が分からないので減らさない**
  // 互い違いに変えた・番号をずらした形では、ある組のもう1台の名前が、別の組の手元の名前や、別の衝突の名前でもある。
  // それを引くと件数が足りず、0件（「衝突はありません」）にもなる
  const { pairs, elsewhere } = readConflictMessages(result.stdout);
  const kept = new Set([...elsewhere, ...pairs.map(({ here }) => here)]);
  const repeated = new Set(
    pairs
      .filter(({ here }) => listed.includes(here))
      .flatMap(({ from, there }) => [from, there])
      .filter((name) => !kept.has(name))
  );
  const counted = listed.filter((name) => !repeated.has(name));
  const conflicts = counted.length > 0 ? counted : listed;

  return {
    kind: "conflicted",
    conflicts,
    autoWritten: conflicts.filter(isAutoWrittenPath),
    authored: conflicts.filter((file) => !isAutoWrittenPath(file)),
    tree: tree || undefined,
  };
}

/** 自動で畳んでよいか。**作者のものが1件でもあれば畳まない** */
export function canFoldAutomatically(preview: MergePreview): boolean {
  if (preview.kind === "clean") return true;
  if (preview.kind !== "conflicted") return false;
  // 「原稿以外なら自動で」という例外は作らない。
  // 判定を1回間違えたら原稿が消える（設計書5.5.16）
  return preview.conflicts.length > 0 && preview.authored.length === 0;
}

/** 押す前に見せる一言 */
export function describeMergePreview(preview: MergePreview): string {
  switch (preview.kind) {
    case "clean":
      return "衝突はありません。そのまま合わせられます。";
    case "conflicted":
      if (preview.authored.length === 0) {
        return (
          `${preview.autoWritten.length}件が食い違っていますが、` +
          "どれも拡張機能が自動で書くファイルです。この端末の側を残して合わせられます。"
        );
      }
      return (
        `${preview.authored.length}件は作者が書いたものです。` +
        "どちらを残すかは自動で決められません。"
      );
    case "unsupported":
      return preview.detail ?? "この操作には新しいGitが必要です。";
    case "failed":
      return `合わせられるかを確認できませんでした: ${preview.detail ?? "理由は不明です"}`;
  }
}

function looksUnsupported(result: { code: number; stderr: string }): boolean {
  if (result.code === 0 || result.code === 1) return false;
  return /unknown option|usage: git merge-tree|not a git command/i.test(
    result.stderr
  );
}
