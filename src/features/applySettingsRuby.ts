import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import * as path from "../core/paths";
import { fromUri } from "../core/paths";
import type { WorkEntry } from "../models/types";
import { scanWork } from "../core/scanner";
import {
  decodeBytes,
  readTextFile,
  writeTextFilePreservingFormat,
} from "../core/textFile";
import {
  applyRubyInsertions,
  buildRubyConfirm,
  canHoldSettingsRuby,
  canRevertRuby,
  countByTerm,
  describeRubyResults,
  excludeRubyTerms,
  planRubyInsertions,
  rubyTermTotals,
  splitSingleCharTerms,
  type RubyFileResult,
  type RubyScope,
  type RubyTerm,
} from "../core/settingsRuby";
import { rubyNotationFor } from "../core/ruby";
import { manualActor, recordEdit } from "../core/actorContext";
import { editHistoryFile } from "../core/editHistoryFormat";
import { episodeTitle, formatChapterLabel } from "../core/episodeLabel";
import { openManuscriptTabUris } from "./manuscriptEditor";
import { logFailure, logStep, useLogFile } from "../core/logger";
import { withCancellableProgress } from "../views/progress";
import { cancelItem, isCancelItem } from "../views/dialogs";

/**
 * 設定資料の読み仮名を、本文のルビとして振る（設計書6.12.5）。
 *
 * 作者の指示（2026-08-23）：「設定資料のパネルに『ルビを追加』という
 * ボタンを追加してください。すべてのページか、開いているページか、
 * 特定の話数だけかを選択できるようにしてください」。
 *
 * ## 本文を書き換える操作である
 *
 * 設定資料の画面から押すが、変わるのは**原稿のほう**である。だから
 * 原稿を守る手順をそのまま通す——読み込み時のハッシュを照合し、
 * 文字コードと改行を保って書き戻す（設計書5.4.1）。
 *
 * **`.txt` にも振る**（作者の裁定、2026-10-24 夜）。`.txt` には投稿サイトの
 * 書き方（`｜漢字《かんじ》`）で入れる——手で振るルビ（設計書6.12.7）と同じ。
 *
 * **振る前に、どこへ何件入るかを話ごとに見せる。** まとめて何十件も
 * 入る操作なので、押した結果を見てから決められるようにする。
 */

/** 対象の話を選ぶ */
async function pickScope(
  work: WorkEntry
): Promise<{ files: string[]; label: string } | undefined> {
  const scan = await scanWork(work, { announce: true });
  // **.txt にも振る**（作者の裁定、2026-10-24 夜）。0.111.4 までは内部記法で
  // しか書けなかったので .md に限っていたが、いまは書き方をファイルの種類で
  // 選ぶ（`rubyNotationFor`。手で振るルビと同じ）
  const rubyable = scan.episodes.filter((episode) =>
    canHoldSettingsRuby(episode.filePath)
  );

  if (rubyable.length === 0) {
    await vscode.window.showWarningMessage("ルビを振れる本文がありません。", {
      modal: true,
      detail: "この作品に、本文（.txt・.md）の話が見つかりませんでした。",
    });
    return undefined;
  }

  // **押した時点でアクティブなのは設定資料パネルである。** このボタンは
  // パネルの中にあるので、`activeTextEditor` だけを見ると「いま開いている話」は
  // 一度も出ない（実機、2026-09-06）。開いているタブ全部から本文を探す
  const candidates = [
    vscode.window.activeTextEditor?.document.uri,
    ...openManuscriptTabUris(),
  ]
    .filter((uri): uri is vscode.Uri => uri !== undefined)
    .map((uri) => fromUri(uri));
  // タブの場所はブラウザ版では符号化された形、話の場所は生の日本語で来る
  const openOne = candidates
    .map((candidate) =>
      rubyable.find((episode) => path.isSamePath(episode.filePath, candidate))
    )
    .find((episode) => episode !== undefined);

  const items: Array<
    vscode.QuickPickItem & { choice?: "all" | "open" | "pick" }
  > = [
    {
      label: "$(book) すべての話",
      description: `${rubyable.length}話`,
      detail: "この作品の本文すべてが対象です",
      choice: "all",
    },
  ];
  if (openOne) {
    items.push({
      label: "$(file) いま開いている話",
      description: path.basename(openOne.filePath),
      detail: openOne.filePath,
      choice: "open",
    });
  }
  items.push({
    label: "$(list-selection) 話を選ぶ",
    description: "複数選べます",
    detail: "話数の一覧から、振りたいものだけを選びます",
    choice: "pick",
  });

  const picked = await showQuickPickKeepingFocus<
    vscode.QuickPickItem & { choice?: "all" | "open" | "pick" }
  >([...items, cancelItem()], {
    title: "どこにルビを振りますか",
    placeHolder: openOne
      ? undefined
      : "本文を開いていれば「いま開いている話」も選べます",
    ignoreFocusOut: true,
  });
  if (!picked || isCancelItem(picked) || !picked.choice) return undefined;

  if (picked.choice === "all") {
    return {
      files: rubyable.map((episode) => episode.filePath),
      label: `すべての話（${rubyable.length}話）`,
    };
  }
  if (picked.choice === "open" && openOne) {
    return {
      files: [openOne.filePath],
      label: path.basename(openOne.filePath),
    };
  }

  const chosen = await showQuickPickKeepingFocus(
    rubyable.map((episode) => {
      const chapter = formatChapterLabel(episode);
      const title = episodeTitle(episode, chapter);
      return {
        label: [chapter, title].filter(Boolean).join(" ") || episode.fileName,
        description: episode.fileName,
        filePath: episode.filePath,
      };
    }),
    {
      canPickMany: true,
      title: "ルビを振る話を選んでください",
      placeHolder: "複数選べます",
      ignoreFocusOut: true,
    }
  );
  if (!chosen || chosen.length === 0) return undefined;
  return {
    files: chosen.map((item) => item.filePath),
    label: `選んだ${chosen.length}話`,
  };
}

/**
 * どこまで振るかを訊く。
 *
 * **既定は「各話の最初の1回だけ」。** 投稿作品でよくある形で、
 * 出てくるたびに振ると読みにくくなる。ただし作者の好みなので、
 * すべてに振る道も同じ画面に出す。
 */
async function confirm(
  results: readonly RubyFileResult[],
  terms: { usable: readonly RubyTerm[]; singleChar: readonly RubyTerm[] },
  scopeLabel: string,
  excluded: readonly string[] = []
): Promise<boolean> {
  const total = results.reduce((sum, entry) => sum + entry.count, 0);
  if (total === 0) {
    await vscode.window.showInformationMessage(
      "ルビを振るところが見つかりませんでした。",
      {
        modal: true,
        detail: [
          "設定資料に読み仮名のある名前が、本文に見つかりませんでした。",
          "",
          "・すでにルビが振ってあるところには、重ねて振りません",
          "・読み仮名の入っていないレコードは対象外です",
          ...(terms.singleChar.length > 0
            ? ["・1文字の語は、ほかの語の一部に当たるので対象外です"]
            : []),
        ].join("\n"),
      }
    );
    return false;
  }

  // **文言を組むのは `core/settingsRuby.ts`。** 数（見出しの「N件」・話ごと・
  // 語ごと）が同じ配列から出ていることを、単体テストで見張るためである
  const { title, detail } = buildRubyConfirm({
    results,
    terms,
    scopeLabel,
    fileName: (filePath) => path.basename(filePath),
    excluded,
  });

  const answer = await vscode.window.showWarningMessage(
    title,
    { modal: true, detail },
    "振る"
  );
  return answer === "振る";
}

/** どこまで振るかを先に訊く */
async function pickRubyScope(): Promise<RubyScope | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      {
        label: "$(list-ordered) 各話の最初の1回だけ",
        detail:
          "投稿作品でよくある形です。出てくるたびに振ると読みにくくなります",
        scope: "first" as const,
      },
      {
        label: "$(list-unordered) 出てくるところすべて",
        detail: "同じ名前に何度もルビが付きます",
        scope: "all" as const,
      },
      cancelItem(),
    ],
    {
      title: "同じ名前が何度も出てきたら",
      placeHolder: "あとから1件ずつ消すこともできます",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked)) return undefined;
  return "scope" in picked ? picked.scope : undefined;
}

/**
 * 読み仮名のある名前を集める。
 *
 * **別名は含めない。** 別名に読み仮名の欄が無いので、正しい読みが分からない。
 */
export function collectRubyTerms(
  records: ReadonlyArray<{ name: string; reading: string | null }>
): RubyTerm[] {
  const byText = new Map<string, RubyTerm>();
  for (const record of records) {
    const text = record.name?.trim();
    const reading = record.reading?.trim();
    if (!text || !reading) continue;
    // 名前が読みと同じなら振る意味がない（ひらがなの名前など）
    if (text === reading) continue;
    if (!byText.has(text)) byText.set(text, { text, reading });
  }
  return [...byText.values()];
}

/**
 * ルビの対象にできる資料の種類（設定資料パネルの4種と、シリーズの作品）。
 *
 * `series` は、つないだ作品から借りた名前と読み仮名（設計書6.95.3）。
 * **既定では選ばれない**（下の `pickRubyRecordKinds` を参照）。
 */
export interface RubyRecordGroup {
  kind: "character" | "ability" | "location" | "organization" | "series";
  label: string;
  records: ReadonlyArray<{ name: string; reading: string | null }>;
}

/** 読み仮名の入っているレコードの数（選ぶ画面の説明に出す） */
export function countReadable(
  records: ReadonlyArray<{ name: string; reading: string | null }>
): number {
  return records.filter(
    (record) =>
      record.name?.trim() &&
      record.reading?.trim() &&
      record.name.trim() !== record.reading.trim()
  ).length;
}

/**
 * どの種類の資料の読み仮名を振るかを選ぶ（作者の裁定、2026-09-08）。
 *
 * **既定は人物だけ。** 読みが要るのはほぼ人名で、場所や能力にまで振ると
 * 「教室」に {教室|きょうしつ} が付く（実機、2026-09-06）。ほかの種類は
 * 選べば入る。取りやめか、1つも選ばなければ undefined。
 */
export async function pickRubyRecordKinds(
  groups: readonly RubyRecordGroup[]
): Promise<Array<{ name: string; reading: string | null }> | undefined> {
  // `kind` は QuickPickItem が区切り線の種別として持っているので、名前を変える
  // （同じ名前で違う型を重ねると、交差型が never になって項目を作れない）
  type KindItem = vscode.QuickPickItem & { recordKind: RubyRecordGroup["kind"] };
  const items: KindItem[] = groups.map((group) => ({
    label: group.label,
    description: `読み仮名のある名前 ${countReadable(group.records)}語`,
    picked: group.kind === "character",
    recordKind: group.kind,
  }));
  const chosen = await showQuickPickKeepingFocus<KindItem>(items, {
    canPickMany: true,
    title: "どの資料の読み仮名を振りますか",
    placeHolder: "複数選べます。人物だけが既定です",
    ignoreFocusOut: true,
  });
  if (!chosen || chosen.length === 0) return undefined;
  const kinds = new Set(chosen.map((item) => item.recordKind));
  return groups
    .filter((group) => kinds.has(group.kind))
    .flatMap((group) => [...group.records]);
}

export async function applySettingsRuby(
  work: WorkEntry,
  terms: readonly RubyTerm[]
): Promise<boolean> {
  if (terms.length === 0) {
    await vscode.window.showInformationMessage(
      "読み仮名の入っている資料がありません。",
      {
        modal: true,
        detail:
          "人物・能力・場所などの「読み」を埋めてから、もう一度お試しください。",
      }
    );
    return false;
  }

  const target = await pickScope(work);
  if (!target) return false;

  const scope = await pickRubyScope();
  if (!scope) return false;

  // **1文字の語は、ここで外す。** 「因」が「原因」に当たるような当たり方を
  // するので、数える段階から対象にしない（設計書6.12.5）
  const { usable, singleChar } = splitSingleCharTerms(terms);

  // **どこへ何件入るかを、先に数える。** 本文はまだ書き換えない
  const results: RubyFileResult[] = [];
  for (const filePath of target.files) {
    try {
      const content = await readTextFile(filePath);
      const insertions = planRubyInsertions(content.text, usable, scope);
      results.push({
        filePath,
        count: insertions.length,
        byTerm: countByTerm(insertions),
      });
    } catch (error) {
      results.push({
        filePath,
        count: 0,
        skipped: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const excluded = await pickExcludedTerms(results);
  if (!excluded) return false;
  const kept = excludeRubyTerms(results, excluded);
  if (excluded.size > 0) {
    // 外したことは作品のログにも残す（あとで「なぜ振られていないのか」を追えるように）
    useLogFile(work.folderPath);
    logStep(`設定資料からのルビ：外した語 ${[...excluded].join("、")}`);
  }

  if (
    !(await confirm(kept, { usable, singleChar }, target.label, [...excluded]))
  ) {
    return false;
  }

  return writeAll(work, kept, usable, scope, excluded);
}

/**
 * 語ごとに振るかを選ぶ（作者の裁定、2026-10-03「語ごとに外せるようにする」）。
 *
 * 2文字以上の語が、別の語の一部として当たることがある（長いほうを
 * 登録していないとき）。それまでは語ごとの件数を見て気づき、全部やめる
 * しかなかった。**既定は全部選んだまま**で、外した語だけ振らない。
 *
 * **外した語は覚えない（1回ごと）。** 外すかどうかは「今回の本文で、その語が
 * どこに当たったか」で決まる。覚えると、別の話・別の回の正しい当たりまで
 * 黙って飛ばす。範囲・種類の選択も覚えていないのと揃える（設計書6.12.5）。
 *
 * 当たった語が1つだけなら訊かない（外すことは、やめることと同じ）。
 * 取りやめ（Esc）なら undefined。
 */
async function pickExcludedTerms(
  results: readonly RubyFileResult[]
): Promise<Set<string> | undefined> {
  const totals = rubyTermTotals(results);
  if (totals.length <= 1) return new Set();

  type TermItem = vscode.QuickPickItem & { termText: string };
  const items: TermItem[] = totals.map((entry) => ({
    label: entry.term.text,
    description: `${entry.count}件　${entry.term.reading}`,
    picked: true,
    termText: entry.term.text,
  }));
  const chosen = await showQuickPickKeepingFocus<TermItem>(items, {
    canPickMany: true,
    title: "ルビを振る語を選んでください",
    placeHolder:
      "外したい語のチェックを外してください（ほかの語の一部に当たっている語など）",
    ignoreFocusOut: true,
  });
  if (!chosen) return undefined;
  if (chosen.length === 0) {
    // **全部外したのに「見つかりませんでした」と言わない**（事実と違う）
    void vscode.window.showInformationMessage(
      "すべての語を外したので、ルビは振りませんでした。"
    );
    return undefined;
  }
  const keep = new Set(chosen.map((item) => item.termText));
  return new Set(
    totals.map((entry) => entry.term.text).filter((text) => !keep.has(text))
  );
}

/**
 * 振ったあとの1話。**「元に戻す」に必要なものだけを控える。**
 *
 * `recoveryPath` は書き換える前の本文の退避先、`hashAfter` は振った直後の
 * 本文のハッシュ。戻す前に本文が変わっていないかを、これで確かめる。
 */
interface AppliedRuby {
  filePath: string;
  count: number;
  recoveryPath?: string;
  hashAfter?: string;
}

/**
 * 書き戻す。**1件失敗しても残りは進める。**
 *
 * **数えたときの本文を、そのまま書き戻さない。** 数えてから作者が確認する
 * までの間に、本文が変わっていることがある。古い本文を書き戻すと、
 * **その間の書き込みが消える。** 直前に読み直し、**そこから数え直して**
 * から入れる（設計書5.4.1）。件数が変わることはあるので、最後の報告には
 * 実際に入った数を出す。
 */
async function writeAll(
  work: WorkEntry,
  results: readonly RubyFileResult[],
  terms: readonly RubyTerm[],
  scope: RubyScope,
  /** 作者が外した語。振らないが、長い語として場所は取る（`planRubyInsertions`） */
  excluded: ReadonlySet<string>
): Promise<boolean> {
  const done: AppliedRuby[] = [];
  const failed: RubyFileResult[] = [];
  const targets = results.filter((entry) => entry.count > 0);

  await withCancellableProgress("ルビを振っています…", async (progress, token) => {
    let index = 0;
    for (const entry of targets) {
      if (token.isCancellationRequested) break;
      progress.report({
        message: `${path.basename(entry.filePath)}（${++index}/${targets.length}）`,
      });

      try {
        const current = await readTextFile(entry.filePath);
        const insertions = planRubyInsertions(
          current.text,
          terms,
          scope,
          excluded
        );
        if (insertions.length === 0) continue;

        const result = await writeTextFilePreservingFormat(
          entry.filePath,
          // **書き方はファイルの種類で決める**（`.md` は内部記法、`.txt` は
          // 投稿サイトの書き方。手で振るルビと同じ `rubyNotationFor`）
          applyRubyInsertions(
            current.text,
            insertions,
            rubyNotationFor(entry.filePath)
          ),
          current,
          current.hash
        );
        if (result.ok) {
          // 戻すときのために、退避先と「振った直後の姿」を控える。
          // 読み直しに失敗しても振ったこと自体は成功なので、
          // hashAfter を欠いたまま記録する（その話は戻せない）
          let hashAfter: string | undefined;
          try {
            hashAfter = (await readTextFile(entry.filePath)).hash;
          } catch {
            hashAfter = undefined;
          }
          done.push({
            filePath: entry.filePath,
            count: insertions.length,
            recoveryPath: result.recoveryPath,
            hashAfter,
          });
          // **同期される編集履歴にも残す**（設計書5.6）。
          // 本文をまとめて書き換える操作なので、いつ誰が振ったかが
          // 残っていないと、あとから経緯をたどれない
          await recordEdit(work, {
            actor: manualActor(),
            action: "設定資料からルビを振った",
            // 名前だけにしない（ほかの章の同じ名前の話と取り違える。0.130.4）
            file: editHistoryFile(work.folderPath, entry.filePath),
            detail: `${insertions.length}件（${
              scope === "first" ? "各話の最初の1回だけ" : "出てくるところすべて"
            }）`,
          });
        } else {
          failed.push({
            ...entry,
            skipped: describeFailure(result.reason),
          });
        }
      } catch (error) {
        failed.push({
          ...entry,
          skipped: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });

  // 作品のログファイルへ残す（0.43.3 と同じ。向けないと出力チャンネル止まり）
  useLogFile(work.folderPath);
  const total = done.reduce((sum, entry) => sum + entry.count, 0);
  if (done.length > 0) {
    logStep(`設定資料からルビを振った: ${done.length}話・${total}件`);
  }

  if (failed.length > 0) {
    for (const entry of failed) {
      logFailure("設定資料からのルビ", {
        ファイル: path.basename(entry.filePath),
        詳細: entry.skipped ?? "（理由なし）",
      });
    }
    const answer = await vscode.window.showWarningMessage(
      `${done.length}話に${total}件のルビを振りました。${failed.length}話は振れませんでした。`,
      {
        modal: true,
        detail: describeRubyResults(failed, (filePath) =>
          path.basename(filePath)
        ),
      },
      // 振れた話だけでも戻せるようにする。ここで出さないと、
      // 一部が失敗した回だけ戻す手段が無くなる
      ...(done.length > 0 ? ["元に戻す"] : [])
    );
    if (answer === "元に戻す") await revertRubyApplication(work, done);
    return done.length > 0;
  }

  // **通知の答えを待たない。** ここで待つと、押されなかった場合に
  // 通知が消えるまで呼び出し元が止まる
  void vscode.window
    .showInformationMessage(
      `${done.length}話に、${total}件のルビを振りました。`,
      "元に戻す"
    )
    .then((answer) =>
      answer === "元に戻す" ? revertRubyApplication(work, done) : undefined
    );
  return done.length > 0;
}

/**
 * 振ったルビを、退避してある本文から書き戻す（設計書6.12.5）。
 *
 * **Ctrl+Z では戻せない。** `writeTextFilePreservingFormat` は
 * 「削除→作り直し」で書くので、VS Codeの取り消し履歴に載らない。
 * 退避（`.novelai-recovery` の `.bak`）は前からあったが、名前がハッシュなので
 * 作者には見つけられなかった（実機で判明、2026-09-06）。
 *
 * **振ったあとに書き足された話は戻さない。** 退避した本文で上書きすると、
 * その書き足しが消える。ハッシュで確かめて、違っていれば飛ばす。
 */
async function revertRubyApplication(
  work: WorkEntry,
  applied: readonly AppliedRuby[]
): Promise<void> {
  const reverted: AppliedRuby[] = [];
  const skipped: Array<{ filePath: string; reason: string }> = [];

  await withCancellableProgress("ルビを戻しています…", async (progress, token) => {
    let index = 0;
    for (const entry of applied) {
      if (token.isCancellationRequested) break;
      progress.report({
        message: `${path.basename(entry.filePath)}（${++index}/${applied.length}）`,
      });

      try {
        if (!entry.recoveryPath || !entry.hashAfter) {
          skipped.push({
            filePath: entry.filePath,
            reason: "退避した本文の場所が分かりません",
          });
          continue;
        }

        const current = await readTextFile(entry.filePath);
        if (!canRevertRuby({ hashAfter: entry.hashAfter }, current.hash)) {
          skipped.push({
            filePath: entry.filePath,
            reason: "振ったあとに本文が変わっています",
          });
          continue;
        }

        const bytes = await vscode.workspace.fs.readFile(
          path.toUri(entry.recoveryPath)
        );
        // 書き戻しも原稿を守る手順を通す。これでルビ入りの版も退避される
        const result = await writeTextFilePreservingFormat(
          entry.filePath,
          decodeBytes(bytes).text,
          current,
          current.hash
        );
        if (!result.ok) {
          skipped.push({
            filePath: entry.filePath,
            reason: describeFailure(result.reason),
          });
          continue;
        }

        reverted.push(entry);
        await recordEdit(work, {
          actor: manualActor(),
          action: "設定資料のルビを戻した",
          file: editHistoryFile(work.folderPath, entry.filePath),
          detail: `${entry.count}件`,
        });
      } catch (error) {
        skipped.push({
          filePath: entry.filePath,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });

  if (reverted.length === 0 && skipped.length === 0) return; // 中止された

  useLogFile(work.folderPath);
  const total = reverted.reduce((sum, entry) => sum + entry.count, 0);
  if (reverted.length > 0) {
    logStep(`設定資料のルビを戻した: ${reverted.length}話・${total}件`);
  }

  if (skipped.length > 0) {
    for (const entry of skipped) {
      logFailure("設定資料のルビを戻す", {
        ファイル: path.basename(entry.filePath),
        詳細: entry.reason,
      });
    }
    await vscode.window.showWarningMessage(
      `${reverted.length}話のルビを戻しました。${skipped.length}話は戻せませんでした。`,
      {
        modal: true,
        detail: skipped
          .map((entry) => `　${path.basename(entry.filePath)}：${entry.reason}`)
          .join("\n"),
      }
    );
    return;
  }

  void vscode.window.showInformationMessage(
    `${reverted.length}話のルビを戻しました。`
  );
}

function describeFailure(reason: string): string {
  switch (reason) {
    case "unsaved_changes":
      return "開いたまま保存していない変更があります";
    case "conflict_markers":
      return "競合の印（<<<<<<<）が残っています";
    case "modified_externally":
      return "数えたあとに、他の場所から変更されました";
    default:
      return "書き込めませんでした";
  }
}
