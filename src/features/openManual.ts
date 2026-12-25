import {
  ACTION_TREE,
  prerequisiteNoteOf,
  visibleEntries,
  type ActionItem,
} from "../views/actionList";
import { STEP_MENU } from "../views/stepMenu";
import { canRunProcesses } from "../core/runtime";
import { extraGuideForHost } from "../core/featureGuide";
import { entranceOf } from "../core/actionEntrance";
import { keysForHost } from "../core/keyLabels";
import { openGeneratedMarkdown } from "../views/openDocument";

/**
 * 使い方のマニュアルを、その場で組み立てて開く。
 *
 * 作者は**プログラマではない**。操作は120個以上あり、メニューを開いて
 * ホバーで説明を1つずつ読むしかなかった。「できることを増やしておいて」
 * という要望（2026-08-28）に対して、**まず何ができるのかを一望できる紙**を
 * 用意する。
 *
 * ## 説明文を手で書かない
 *
 * 中身は `ACTION_TREE`（詳細メニュー）・`STEP_MENU`（作品づくりの流れ）・
 * `EXTRA_GUIDE`（画面と考え方）から作る。**AIへ渡している説明と同じ出どころ**
 * である（`featureGuide.ts`）。手書きのマニュアルを別に持つと、機能を足した
 * ときに必ず食い違い、しかも食い違ったことに誰も気づけない。
 *
 * ## 置き場は拡張機能の保管庫
 *
 * 実ファイルとして置く（`openGeneratedMarkdown`、設計書6.17.7）が、
 * **作品フォルダーへは書き出さない**。書き出すと、古いマニュアルが
 * GitHubへ同期されて残る。いつでも作り直せるものを、作者の作品と
 * 一緒に持ち歩かせない。作品に属さないので、渡す作品も無い。
 */

/** 画面に出すときの名前。タブの見出しにもなる */
export const MANUAL_TITLE = "使い方";

export async function openManual(): Promise<void> {
  await openGeneratedMarkdown(MANUAL_TITLE, buildUserManual());
}

/**
 * マニュアルの本文を組み立てる。
 *
 * VS Code の画面には触れないので、ここだけ単体テストできる。
 */
export function buildUserManual(): string {
  // **画面に無い操作を載せない。** 環境によって出さない操作があるので、
  // メニューと同じ規則で絞る（AIへ渡す一覧と同じ扱い）
  const allowsProcesses = canRunProcesses();

  return [
    manualHeader(),
    stepChapter(),
    actionChapter(allowsProcesses),
    guideChapter(),
  ].join("\n\n");
}

function manualHeader(): string {
  return [
    `# ${MANUAL_TITLE}`,
    "",
    "この拡張機能でできることを、いま入っているバージョンに合わせて書き出したものです。",
    "この文書は拡張機能の保管庫に置いてあり、GitHubへは同期しません。",
    "古いものは自動で消えるので、閉じて構いません。読みたくなったら",
    "詳細メニューの「ヘルプ → 使い方（マニュアル）」からいつでも開けます。",
    "",
    // 場面別案内への入口（作者の依頼、2026-09-23）。この文書は一覧なので、
    // 「どの順で押すか」を画面で示す案内はそちらへ渡す
    "新作の始め方や推敲・投稿の準備など、場面ごとの手順を画面で順に示してほしいときは、「ヘルプ → 場面別案内」から場面を選んでください。",
    "",
    "AIを呼ぶ操作には「AIを使う」と書いてあります。",
    "クラウドのAI（Claude・ChatGPT・Gemini・さくらのAI）は実行のたびに課金され、",
    "ClaudeはMax・Teamプランなら、claude.aiの設定で受け取る毎月のAPIクレジットの範囲で使えます。",
    "手元で動くAI（Ollama・LM Studio）は無料です。",
  ].join("\n");
}

/**
 * 作品づくりの流れ。
 *
 * **最初に読む人が知りたいのは「どの順でやるか」である。** 何ができるかの
 * 一覧（次の章）より先に置く。並びは `STEP_MENU` そのままで、
 * ここで順序を書き写さない。
 */
function stepChapter(): string {
  const lines: string[] = ["## 作品づくりの流れ", ""];

  for (const step of STEP_MENU) {
    lines.push(`### ${step.label}`, "", plain(step.detail), "");
    for (const entry of step.entries) {
      if (entry.kind === "placeholder") {
        // 予定の項目も残す。**消すと「まだ無い」ことが伝わらない**
        lines.push(`- ${entry.label}（まだ使えません）: ${plain(entry.detail)}`);
        continue;
      }
      if (entry.kind === "section") {
        lines.push(`- ${entry.label}`);
        for (const item of entry.items) lines.push(`  ${actionLine(item, false)}`);
        continue;
      }
      lines.push(actionLine(entry, false));
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

/** 詳細メニューにある操作を、メニューと同じ並びで全部出す */
function actionChapter(allowsProcesses: boolean): string {
  const lines: string[] = [
    "## 操作の一覧",
    "",
    "詳細メニュー（左の一覧）に並んでいるものと同じ順です。",
    "一部の操作はメニューに出さず、原稿エディター・設定管理・簡単ステップメニューなどから使います（その旨を添えてあります）。",
    "",
  ];

  for (const group of ACTION_TREE) {
    lines.push(`### ${group.label}`, "");
    for (const entry of visibleEntries(group.entries, allowsProcesses)) {
      if (entry.kind === "action") {
        lines.push(actionLine(entry));
        continue;
      }
      lines.push("", `#### ${entry.label}`, "");
      for (const item of visibleEntries(entry.items, allowsProcesses)) {
        lines.push(actionLine(item));
      }
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

/**
 * 画面と考え方。
 *
 * `EXTRA_GUIDE` はAIへ渡すための平文なので、見出しの印
 * （墨付き括弧）だけをMarkdownの見出しへ直して載せる。
 * **中身の文は書き換えない**——書き換えると、AIの言うことと
 * マニュアルの記述が違うことになる。
 */
function guideChapter(): string {
  // キーの書き方だけは作者の OS に合わせる（AI へ渡す説明と同じ直し方。featureGuide.ts の extraGuideForHost）
  const body = extraGuideForHost().split("\n")
    .map((line) => {
      const heading = /^【(.+)】$/.exec(line.trim());
      return heading ? `### ${heading[1]}` : line;
    })
    .join("\n");

  return ["## 画面と考え方", "", body].join("\n");
}

function actionLine(action: ActionItem, noteLocation = true): string {
  const mark = action.usesAI ? "（AIを使う）" : "";
  // **メニューの表示名から外した補足は、ここでは名前に戻す**（2026-09-06）。
  // ビューは幅が狭いので短くしたが、マニュアルは幅で困らないうえ、
  // 名前だけでは何の操作か分からないものがある（「使い方」「セットアップ」）
  const note = action.note ? `（${action.note}）` : "";
  // 前提と代わりの道も、同じ出どころ（`ACTION_TREE` の `needs`・`insteadOf`）
  // から出す。手で書くと、足したときにマニュアルだけが古いままになる
  const needs = prerequisiteNoteOf(action);
  const tail = needs ? ` ${needs}` : "";
  // 入口と説明は、それぞれ「右クリック」に添え書きを付けてから1行につなぐので、つないだあとで1回整える
  // （1行に1つだけ。2026-11-13 Mac の画面テスト）
  return keysForHost(`- ${action.label}${note}${mark}${noteLocation ? whereToFind(action) : ""}: ${plain(action.detail)}${tail}`);
}

/**
 * 詳細メニューに**出ない**操作には、実際の入口を添える（設計書6.56.3）。
 *
 * マニュアルは冒頭で「詳細メニューに並んでいるものと同じ順です」と言う。
 * 0.29.8 で一部の操作を画面から隠したので、そのまま載せると**メニューに
 * 無いものを「ある」と書く**ことになる（作者の指示「マニュアル更新も
 * お願いします」2026-09-02）。
 *
 * 入口の導き方と例外の表は `actionEntrance.ts` にある——**相談の目次も
 * 同じものを引く**（0.86.10 の担当の報告。目次だけが入口を持たず、
 * AIがメニューに無い道を案内していた）。
 */
function whereToFind(action: ActionItem): string {
  const entrance = entranceOf(action);
  return entrance ? `（${entrance.text}）` : "";
}

/**
 * 説明文を、マニュアルの1行へ収める形に直す。
 *
 * 落とすのは画面用の強調の印——メニューのホバーは `MarkdownString` なので
 * 印が効くが、こちらは本文の中に混ざると読みにくいだけである。記号そのものを
 * 文字列に書かない（画面に出す文字を見張る試験に引っかかる）。
 *
 * **改行も畳む**（0.75.7。説明文を二段組みに書き換えたとき）。マニュアルは
 * 「- 名前: 説明」の一覧で、説明は1行に収まる前提である。改行をそのまま
 * 流すと2行目以降が箇条書きの外へこぼれ、**そこで一覧が切れる**。
 * 事柄は「・」で始まるので、畳んでも切れ目は読み取れる。
 */
function plain(text: string): string {
  return text
    .split("*".repeat(2))
    .join("")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(" ");
}
