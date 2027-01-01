/**
 * 単話プロット（設計書6.36.2）を読み取る。
 *
 * 雛形（`resumeSheet.ts` の `buildEpisodePlotTemplate`）は3節――視点・
 * この話の目標・展開（箇条書き）――だが、**作者は見出しを言い換える。**
 * 「## 語り手の視点」と書かれた節を読み落として空を送ると、AIは材料の
 * 無いまま「緩んでいそうなところ」を作り出す（矛盾検知で実際に起きた形）。
 * そこで見出しは**言葉が含まれるか**で見分ける。
 *
 * **推測で埋めない。** 見出しが1つも無ければ、何も読み取らずに返す
 * ――全文を展開とみなすと、作者のメモ書きが箇条書きとしてAIへ渡る。
 *
 * VS Code APIに依存しない（画面もファイルも触らない純粋な読み取り）。
 */

import * as path from "./pathText";
import { paidCostLines } from "./paidUsageNotice";
import {
  EPISODE_PLOTS_DIR,
  episodePlotChapterFromFileName,
} from "./resumeSheet";

/** 箇条書きの1行。行番号は指摘から飛ぶために持つ（1始まり） */
export interface EpisodePlotItem {
  text: string;
  line: number;
}

export interface EpisodePlotDoc {
  /** この話の視点。書かれていなければ空 */
  viewpoint: string;
  /** この話の目標。書かれていなければ空 */
  goal: string;
  /** 展開の箇条書き。書かれていなければ空配列 */
  items: EpisodePlotItem[];
  /**
   * まだ書かれていない節の名前。
   *
   * **「無い」ことを黙らない。** 目標が空のまま P-27 を掛けると、
   * 「目標に向かっているか」という問い自体が成り立たない。
   */
  blanks: string[];
}

/** 節の名前。画面の断り書きにもそのまま出す（言い方を2か所に持たない） */
export const EPISODE_PLOT_SECTION_LABELS = [
  "視点",
  "この話の目標",
  "展開（箇条書き）",
] as const;

/**
 * 見出しの見分け方。
 *
 * **雛形の見出しと完全一致では見ない。** 作者が「## 語り手の視点」と
 * 書き換えても読めるようにする。順に当てるので、先に当たったものが勝つ。
 */
const SECTION_MARKS: ReadonlyArray<{
  key: "viewpoint" | "goal" | "items";
  mark: RegExp;
}> = [
  { key: "viewpoint", mark: /視点|語り手/ },
  { key: "goal", mark: /目標|狙い|目的/ },
  { key: "items", mark: /展開|流れ|できごと|出来事/ },
];

/**
 * 中身の無い行か。
 *
 * 雛形は空欄を「（一人称なら語り手は誰ですか。三人称なら、誰に寄り添って語りますか）」という問いかけで置いて
 * いる。**問いかけをそのままAIへ渡さない**――渡すと、AIはその問いを
 * 視点の中身として読む（指示の言葉が答えとして返る、と同じ形）。
 */
function isBlankLine(line: string): boolean {
  const body = line.trim();
  if (!body) return true;
  // 箇条書きの印だけの行（雛形の「- 」）
  if (/^([-*+・]|\d+[.)])\s*$/.test(body)) return true;
  // 丸ごと括弧書きの問いかけ・注釈
  if (/^[（(].*[）)]$/.test(body)) return true;
  if (/^<!--[\s\S]*-->$/.test(body)) return true;
  return false;
}

/** 箇条書きの印を落とす。印が無い行はそのまま中身として扱う */
function stripBullet(line: string): string {
  return line.trim().replace(/^([-*+・]|\d+[.)])\s*/, "").trim();
}

export function parseEpisodePlot(text: string): EpisodePlotDoc {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");

  const viewpoint: string[] = [];
  const goal: string[] = [];
  const items: EpisodePlotItem[] = [];
  let current: "viewpoint" | "goal" | "items" | null = null;

  lines.forEach((line, index) => {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const name = heading[1];
      // **文書の題は節ではない。** 予定の話（設計書6.4.8）は題を見出しに
      // 持つので、「視点の交代」のような題を視点の節と取り違えない
      if (/^#\s/.test(line) && /の単話プロット$/.test(name)) {
        current = null;
        return;
      }
      current =
        SECTION_MARKS.find((section) => section.mark.test(name))?.key ?? null;
      return;
    }
    if (current === null || isBlankLine(line)) return;

    if (current === "items") {
      // **印が無くても拾う。** 「-」を付けずに書く作者がいる。印の有無で
      // 落とすと、書いてあるのに「まだありません」と言うことになる
      items.push({ text: stripBullet(line), line: index + 1 });
      return;
    }
    (current === "viewpoint" ? viewpoint : goal).push(line.trim());
  });

  const blanks: string[] = [];
  if (viewpoint.length === 0) blanks.push(EPISODE_PLOT_SECTION_LABELS[0]);
  if (goal.length === 0) blanks.push(EPISODE_PLOT_SECTION_LABELS[1]);
  if (items.length === 0) blanks.push(EPISODE_PLOT_SECTION_LABELS[2]);

  return {
    viewpoint: viewpoint.join("\n"),
    goal: goal.join("\n"),
    items,
    blanks,
  };
}

/**
 * AIを掛けられる中身があるか。
 *
 * **展開の箇条書きだけを条件にする。** 視点と目標は判断を助ける材料だが、
 * 無くても「停滞・重複」は見られる。逆に箇条書きが空なら、P-27 も P-28 も
 * 照らす相手が無い（プロットが無いまま逸脱検知を掛けさせないのと同じ）。
 */
export function isEpisodePlotWritten(doc: EpisodePlotDoc): boolean {
  return doc.items.length > 0;
}

/**
 * AIを掛けられないとき、その理由。掛けられるなら undefined。
 *
 * **外部AIの口（MCP）で「揃っているか」を言う場所は2つある**——走査
 * （`novel.scan` の prerequisites）と、プロンプトを組む所（`novel.prompt`
 * の episodePlot）。走査はファイルが**ある**かだけを見ていたので、
 * ひな形のままの単話プロットを「揃っている」と返し、続く prompt が
 * 「展開がまだ書かれていません」と断る食い違いが起きた（2026-10-01、
 * ノートPCのセッションが作者の原稿相談で踏んだ）。**判定も理由の文も
 * ここ1つにして、両方から呼ぶ。**
 *
 * **ひな形のままかどうかを分けて言う。** 3つの欄がどれも空なら作者は
 * まだ手を付けていない（作っただけ）。視点や目標だけ書いてあるなら、
 * 足りないのは展開だけである——直す所が違うので、言い方も変える。
 */
export function episodePlotUnwrittenReason(
  doc: EpisodePlotDoc
): string | undefined {
  if (isEpisodePlotWritten(doc)) return undefined;
  if (doc.blanks.length === EPISODE_PLOT_SECTION_LABELS.length) {
    return "ひな形のままです（視点・目標・展開のどれもまだ書かれていません）。";
  }
  return "展開（箇条書き）がまだ書かれていません。";
}

/** 単話プロット1件の判定（書かれているか。読めなかったものは null） */
export interface EpisodePlotJudgement {
  written: boolean | null;
  /** 書かれていないときの理由 */
  reason?: string;
}

/**
 * 単話プロットの本文から、書かれているかを判定する。
 *
 * **画面の関門と外部AIの口が同じ関数を通る**（写すと判定が割れる）。
 */
export function judgeEpisodePlotText(text: string): EpisodePlotJudgement {
  const reason = episodePlotUnwrittenReason(parseEpisodePlot(text));
  return reason ? { written: false, reason } : { written: true };
}

/**
 * 単話プロットが揃っていない理由。揃っていれば undefined。
 *
 * **1つでも書かれていれば揃っている**（6.94.6 の粗さ。どの話を見るかは
 * 前提を見たあとに決まる）。**読めなかったものは揃っている扱い**——
 * 読めないことを理由に断ると、壊れたファイルが1つある作品では何も呼べなくなる。
 */
export function episodePlotShortfall(
  entries: readonly (EpisodePlotJudgement & { plotPath: string })[],
  options: { forExternalAi?: boolean } = {}
): string | undefined {
  if (entries.some((entry) => entry.written !== false)) return undefined;
  if (entries.length === 0) return "単話プロットのファイルがまだありません。";
  if (entries.length === 1) {
    return `${entries[0].plotPath} はありますが、${entries[0].reason ?? ""}`;
  }
  // 道具名の案内は外部AIの口にだけ足す。画面の関門にも同じ文が出るので、
  // 既定では付けない（2026-10-01、ブラウザ版の実機確認で画面に出ていた）
  return (
    `${entries.length}件ありますが、どれも展開（箇条書き）が書かれていません。` +
    (options.forExternalAi
      ? "話ごとの様子は novel.scan の episodePlots にあります。"
      : "")
  );
}

/**
 * 「設計を検査」（P-27）の確認に添える説明。
 *
 * **何を送るのかを、押す前に言い切る。** ここで送るのは箇条書きだけで、
 * 本文は1文字も出ない——それが分かるかどうかで、作者が押せるかが変わる。
 *
 * 空欄のある節は先に断る（材料が欠けたまま掛けると、AIは材料の無いところを
 * 作り出す）。有料のAIなら、課金されることもここで言う。
 */
export function describeEpisodePlotDesignConfirm(options: {
  items: number;
  blanks: readonly string[];
  /** 有料AIのときだけ、その名前。無料なら省く */
  paidProvider?: string;
}): string {
  return [
    `展開の箇条書き ${options.items}件を送ります（本文は送りません）。`,
    "",
    "プロットは書き換えません。 気になるところを並べるだけで、",
    "直し方は書かせません（直すかどうかは作者が決めます）。",
    options.blanks.length > 0
      ? `\nまだ書かれていない節があります：${options.blanks.join("・")}`
      : "",
    options.paidProvider ? `\n${paidCostLines(options.paidProvider, 1).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * 「本文と照合」（P-28）の確認に添える説明。
 *
 * こちらは**本文も送る**ので、字数を出す。入り切らないぶんを切るときは、
 * **黙って切らない**（どこまで送ったのか分からないと、指摘の抜けを
 * 不具合と読み違える）。
 */
export function describeEpisodePlotContrastConfirm(options: {
  bodyLength: number;
  items: number;
  droppedChars: number;
  paidProvider?: string;
}): string {
  return [
    `本文 ${options.bodyLength}字と、展開の箇条書き ${options.items}件を送ります。`,
    options.droppedChars > 0
      ? `この話は長いため、後ろの ${options.droppedChars}字は送りません。`
      : "",
    "",
    "本文もプロットも書き換えません。 食い違いを並べるだけで、",
    "箇条書きのほうが古いこともあります。",
    options.paidProvider ? `\n${paidCostLines(options.paidProvider, 1).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * 単話プロットのAI判定の、完了の知らせに並べる項目。
 *
 * **黙って減らさない。** 検証で捨てた件数と内訳（`item_not_found` など）を
 * 出さないと、P-27の全滅型の失敗——箇条書きを1つも指せていない——が
 * 「指摘0件」に見えて気づけない。
 *
 * 書かれていない節（設計を検査）と、送らなかった字数（本文と照合）も
 * 同じ理由で添える。0件を「問題なし」と読ませない。
 */
export function episodePlotCompletionParts(result: {
  findings: number;
  rejectedCount: number;
  rejectSummary: string;
  /** 設計の検査だけ。まだ書かれていない節の名前 */
  blanks?: readonly string[];
  /** 本文との照合だけ。長さの上限で送らなかった字数 */
  droppedChars?: number;
}): string[] {
  const parts = [`指摘 ${result.findings}件`];
  if (result.rejectedCount > 0) {
    parts.push(`捨てた ${result.rejectedCount}件（${result.rejectSummary}）`);
  }
  if (result.blanks && result.blanks.length > 0) {
    parts.push(`まだ書かれていない節：${result.blanks.join("・")}`);
  }
  if (result.droppedChars && result.droppedChars > 0) {
    parts.push(`長さの上限を超えた ${result.droppedChars}字は、AIに送信していません`);
  }
  return parts;
}

/**
 * 単話プロットの検査（P-27）の完了の知らせの末尾の一言（プロンプト設計書1.9）。
 *
 * **指摘0件を黙らない**。0件のときに何も書かないと、「AIが何も
 * 言わなかった」のか「直す所が無い」のかが分からない。ただし**失敗した
 * ときは書かない**——読めなかった回を「見当たりません」と言うと、
 * 確かめていないことを確かめたことにしてしまう。
 */
export function episodePlotReviewTail(result: {
  findingCount: number;
  failed: boolean;
}): string {
  if (result.failed) return "";
  return result.findingCount > 0
    ? "プロットは書き換えていません。 直すかどうかは作者が決めます。"
    : "直すべき所は見当たりません。";
}

/**
 * そのファイルが単話プロットなら、その話数（設計書6.36.3）。
 *
 * **置き場まで見る。** 名前だけで決めると、本文の「第3話.md」を単話
 * プロットとして扱ってしまう。区切りはWindowsで `\`、ブラウザ上の作品で
 * `/` と変わるので、突き合わせは `paths` に任せる。
 */
export function episodePlotChapterOfPath(filePath: string): number | null {
  if (path.basename(path.dirname(filePath)) !== EPISODE_PLOTS_DIR) return null;
  return episodePlotChapterFromFileName(path.basename(filePath));
}
