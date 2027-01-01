import { keysForHost } from "../core/keyLabels";
import * as vscode from "vscode";
import { showQuickPickKeepingFocus } from "../views/pickerFocus";
import { hasUnsavedEdits } from "../core/documentDirty";
import { fileHolds, saveDocument } from "../core/documentSave";
import { toLf } from "../core/eolSpace";
import { fromUri } from "../core/paths";
import { cachedMemoMarkersForPath, readMemoMarkers } from "../core/memoMarkerStore";
import { DEFAULT_MEMO_MARKERS } from "../core/memoMarkers";
import * as path from "../core/paths";
import { isPlainTextManuscript } from "../core/markdownConversion";
import { notationModeFor } from "../core/manuscriptRender";
import { alreadyMarkdown, convertFolder, convertOne } from "./markdownConvert";
import {
  describeSiteNotation,
  findEmphasisSpans,
  findRubyAt,
  RUBY_MULTILINE_NOTE,
  fromSiteNotation,
  rubyEditReplacement,
  rubyNotationFor,
  validateEmphasis,
  validateRuby,
} from "../core/ruby";
import {
  postingCopyTargets,
  type PostingCopyTarget,
} from "../core/postingCopyTargets";
import type { PostingSiteId } from "../models/posting";
import {
  collectedEpisodeAt,
  sourceForPostingCopy,
} from "../core/episodeCopy";
// 合本の見出しの作り方は1か所に置く（写しを作らない）
import { collectedEpisodeLabel } from "./pickCollectedEpisode";
import type { WorkFormatKey } from "../core/workFormat";
import type { WorkEntry } from "../models/types";
// 貼り付け先ごとの分岐は、入口ではなく変換の側に置く（設計書6.84）
import { convertForPosting } from "../core/postingConvert";
import { keptParensFor } from "./parenRubyNotice";
import { showPostingCopyNotice } from "./postingCopyNotice";
import { askText, cancelItem, isCancelItem } from "../views/dialogs";
// 「本文が見つからない」ときの文言は1か所に置く（`extension.ts` と共用）
import { warnManuscriptNotOpen } from "./manuscriptTab";
import { stopsOnOtherWork, type FrontManuscriptTarget } from "./frontManuscriptTarget";

/**
 * ルビの操作（設計書6.12）。
 *
 * **ルビは `.md` でも `.txt` でも振れる**（作者の裁定、2026-09-15。0.64.6）。
 * **書き方をファイルに合わせる**ことで、元の懸念（投稿サイトの形をそのまま
 * 置いている原稿へ独自記法を混ぜると、元の場所へ戻せなくなる）は消える
 * ——`.txt` には投稿サイトの書き方（`｜漢字《かんじ》`）で入るので、
 * そのまま貼れば今までどおりルビになる。
 *
 * **傍点と「サイトのルビを取り込む」は `.md` だけ**（`requireMarkdown`）。
 * 傍点の書き方がサイトごとに違い、どちらで書くかを決められないためである。
 *
 * **本文を書き換えるのは「ルビを振る」だけ。** それも作者自身の編集操作で、
 * `editor.edit` を通すので取り消し（Ctrl+Z）が効く。
 * 投稿サイト向けの変換は**クリップボードへ出すだけ**で、原稿には触らない。
 */

/**
 * 本文を編集中かを確かめる。
 *
 * **`.txt` でも振れる**（作者の裁定、2026-09-15。0.64.6）。
 * それまでは `.md` へ変換するよう促していたが、**`.txt` のまま書いている
 * 作者には、ルビを直す道が無かった**——既にあるルビ（`｜漢字《かんじ》`）を
 * 選んでも「重ねられません」と断られ、投稿サイトから持ってきた原稿を
 * 手直しできなかった。
 *
 * **`.txt` には投稿サイトの書き方で振る**（`rubyNotationFor`）。
 * 内部記法を混ぜると、投稿サイトへ貼ったときに波括弧がそのまま出る。
 */
async function requireManuscript(): Promise<vscode.TextEditor | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    /*
      **ここは `TextEditor` が要る。** ルビ・傍点は `editor.edit` を通して
      作者自身の編集として本文へ入れる（だからCtrl+Zで戻せる）。
      VS Code 1.131 の新しいMarkdown編集画面（hybrid Markdown editor）は
      `TextEditor` を持たないので、当て先が無く、ここで断るしかない
      ——ファイルへ直接書けば、画面が抱えている未保存の内容と食い違う。

      断るのは変えないが、**言い方は変える。** 本文を開いている作者に
      「本文を開いてから」と言うと打つ手が無くなるので、状況で文言を分ける
      （`manuscriptNotOpenMessage`）。開くだけの操作（縦書き・横書き・
      組んで書く）はこの制限を受けない。
    */
    warnManuscriptNotOpen();
    return undefined;
  }

  const filePath = fromUri(editor.document.uri);
  if (filePath.toLowerCase().endsWith(".md")) return editor;

  // **本文でないファイルは断る。** 設定資料のJSONや、関係のないファイルへ
  // ルビを入れても意味が無い
  if (!isPlainTextManuscript(filePath)) {
    void vscode.window.showWarningMessage(
      "ルビは本文のファイル（.md / .txt）で使えます。"
    );
    return undefined;
  }

  /*
    **勧誘のダイアログは出さない**（0.64.6）。以前はここで「.md にしませんか」
    と問い、断ると操作そのものが終わっていた。`.txt` のままでも振れるように
    した以上、**押すたびに手を止めさせる理由が無い。** `.md` を勧める話は
    README と「本文を .md にする」の操作に残してある。
  */
  return editor;
}

/**
 * `.md` を編集中かを確かめる。`.txt` なら変換を勧める。
 *
 * **`.md` でなければ意味を成さない操作だけが、こちらを通る**（0.64.6で
 * `requireManuscript` と分けた）。
 *
 * - **傍点**：`.txt` の傍点はサイトごとに書き方が違う（カクヨムは
 *   `《《強調》》`、なろうは `｜強調《・・》`）。どちらで書くかを決められない
 * - **投稿サイトのルビを取り込む**：サイトの書き方を**この拡張機能の
 *   書き方へ直す**操作である。`.txt` へ行うと、直した先がまた
 *   `.txt` に合わない書き方になる
 *
 * **`.txt` なら、断るだけで終わらせない。** 作者は使いたくて押している。
 * 使えない理由と、使えるようにする道を同時に出す。
 */
async function requireMarkdown(): Promise<vscode.TextEditor | undefined> {
  const editor = await requireManuscript();
  if (!editor) return undefined;

  const filePath = fromUri(editor.document.uri);
  if (filePath.toLowerCase().endsWith(".md")) return editor;

  const answer = await vscode.window.showWarningMessage(
    "この操作はMarkdown（.md）でだけ使えます。",
    {
      modal: true,
      detail:
        "テキスト（.txt）では、傍点の書き方が投稿サイトごとに違うため、" +
        "どちらで書くかを決められません。\n" +
        "（ルビを振る・直すのは .txt のままでもできます）\n\n" +
        // **できない約束をしない**（0.51.6）。0.16.0 から、MD化は
        // 投稿サイトの書き方のルビ・傍点を直すようになっている（設計書6.12.4）。
        // 「中身は1文字も変えず」「名前を .txt に戻すだけで元どおり」は、
        // どちらも事実と違っていた（作者の実機報告、2026-09-08）
        "名前を .md に変えます。文字コードも改行も、書いた字もそのままです。\n" +
        "投稿サイトの書き方のルビ・傍点があれば、この拡張機能の書き方へ直します" +
        "（直す前の本文はバックアップが残ります）。",
    },
    "このファイルを .md にする",
    "このフォルダーの .txt をまとめて .md にする"
  );
  if (!answer) return undefined;

  // 未保存のまま名前を替えると、打ちかけの字が、もう無い .txt のタブに取り残される
  const whole = answer !== "このファイルを .md にする";
  const unsaved = vscode.workspace.textDocuments.filter(
    (document) =>
      document !== editor.document &&
      whole &&
      isPlainTextManuscript(fromUri(document.uri)) &&
      path.isSamePath(path.dirname(fromUri(document.uri)), path.dirname(filePath)) &&
      hasUnsavedEdits(document)
  );
  if (hasUnsavedEdits(editor.document)) unsaved.unshift(editor.document);
  for (const document of unsaved) {
    const name = path.basename(fromUri(document.uri));
    // もう .md に替わった話の .txt を保存すると、.txt が復活して同じ話が2つになる
    const already = await alreadyMarkdown(fromUri(document.uri));
    if (already !== undefined) {
      void vscode.window.showWarningMessage(
        `${name} は、すでに ${path.basename(already)} に替わっています。${name} のタブに残っている、保存していない文字を ${path.basename(already)} にコピーしてから、もう一度お試しください。`
      );
      return undefined;
    }
    if ((await saveDocument(document)).pending) {
      void vscode.window.showWarningMessage(
        `${name} にまだ保存していない文字があるため、.md にしていません。保存してから、もう一度お試しください。`
      );
      return undefined;
    }
  }
  const selection = editor.selection;
  const before = editor.document.getText();

  const converted = whole ? await convertFolder(filePath) : await convertOne(filePath);
  if (!converted) return undefined;
  // まとめて替えたとき、この話だけ替えられずにほかの話が返ることがある（わけは知らせてある）。別の話へ付けない
  const stem = (name: string): string => path.basename(name).slice(0, -path.extname(name).length).toLowerCase();
  if (stem(converted) !== stem(filePath)) return undefined;
  // 替えている間に打った字は .md へ入っていない
  if (hasUnsavedEdits(editor.document) || editor.document.getText() !== before) {
    void vscode.window.showWarningMessage(
      `${path.basename(converted)} に替えている間に入力した文字が、元の .txt のタブに残っています。${path.basename(converted)} にコピーしてください。`
    );
    return undefined;
  }

  // 変換した .md を開き直す。作者は続きを書こうとしている
  const document = await vscode.workspace.openTextDocument(
    path.toUri(converted)
  );
  // 保存していない字があると、ファイルとはいつまでも同じにならない。待たずに、その話を見せる
  if (hasUnsavedEdits(document)) {
    await vscode.window.showTextDocument(document);
    void vscode.window.showWarningMessage(
      `${path.basename(converted)} に、まだ保存していない文字があります。保存してから、選び直してもう一度お試しください。`
    );
    return undefined;
  }
  if (!(await showsFile(document, converted))) {
    void vscode.window.showWarningMessage(
      `${path.basename(converted)} の読み直しが終わっていないため、続きをしていません。少し待ってから、選び直してもう一度お試しください。`
    );
    return undefined;
  }
  // 選んでいなければ、選ばない形のまま開く（渡さないと、前に .md で選んでいた所が戻り、そこへ付く）
  if (selection.isEmpty) return vscode.window.showTextDocument(document, { selection });
  /*
    **選んだ所までの字が前と同じときだけ、同じ場所を選び直す。** 替えるときに中のルビの
    書き方を直すと字がずれ、もう .md になっていた話では中身そのものが違うことがある。
    前の範囲のまま当てると、選んでいない字に傍点が付く（2026-12-27）
  */
  const samePlace = (opened: vscode.TextEditor): boolean =>
    textUpTo(before, selection.end) === textUpTo(opened.document.getText(), selection.end);
  const opened = await vscode.window.showTextDocument(document);
  // 開いている間にも打てるので、選び直したあとにもう一度比べる
  const selected = samePlace(opened) ? await vscode.window.showTextDocument(document, { selection }) : undefined;
  if (selected === undefined || !samePlace(selected)) {
    void vscode.window.showInformationMessage(
      `${path.basename(converted)} を開きました。文字の位置が変わったため、もう一度選び直してから実行してください。`
    );
    return undefined;
  }
  return selected;
}

/** 名前を替えた直後の画面は、中のルビを直す前の本文のことがある。ファイルに追いつくのを待つ長さ */
const RELOAD_WAIT_MS = 5000;
const RELOAD_STEP_MS = 50;

/** 開いた文書が、ファイルの中身と同じになったか。古い本文へ当てると、画面とファイルが食い違う */
async function showsFile(document: vscode.TextDocument, filePath: string): Promise<boolean> {
  for (let waited = 0; ; waited += RELOAD_STEP_MS) {
    if (await fileHolds(filePath, toLf(document.getText()))) return true;
    if (waited >= RELOAD_WAIT_MS) return false;
    await new Promise((resolve) => setTimeout(resolve, RELOAD_STEP_MS));
  }
}

/** 先頭からその場所までの字（改行の種類の違いは見ない） */
function textUpTo(text: string, end: vscode.Position): string {
  const lines = text.split(/\r\n|\r|\n/u).slice(0, end.line + 1);
  if (lines.length > end.line) lines[end.line] = lines[end.line].slice(0, end.character);
  return lines.join("\n");
}


/**
 * 選択した文字にルビを振る。
 *
 * 選択が無ければ、カーソルの前にある漢字のまとまりを拾う。
 * **いちいち選択させない。** 書いている流れの中で使うものなので。
 */
export async function addRuby(): Promise<void> {
  // **.txt でも振れる**（0.64.6）。書き方はファイルの種類で分ける
  const editor = await requireManuscript();
  if (!editor) return;

  const document = editor.document;
  let range: vscode.Range = editor.selection;

  /*
    **行をまたいだ選択は、読みを聞く前に断る**（0.51.4。0.47.7 の積み残し⑥）。

    記法（`{漢字|かんじ}`）は行をまたげない。これまでは、読みを入力させた
    あとで `validateRuby` が弾いていた。しかも理由が「使えない記号が
    入っています」——改行を記号の一組に混ぜていたためで、選んだところに
    そんな記号は無い。**待たせたうえに、何を直せばよいのか分からない
    断り方**になっていた。
  */
  if (range.start.line !== range.end.line) {
    void vscode.window.showInformationMessage(RUBY_MULTILINE_NOTE);
    return;
  }

  /*
    **すでにルビがあるところで押されたら、重ねるのではなく直す**
    （設計書6.34.2）。判定は `findRubyAt` の1か所で、組んで書く面と同じ。

    **編集にするのは、選択が記法の内側に収まっているときだけ。**
    はみ出して選ぶと、編集にすれば選んだ平文が黙って落ち、新規に振れば
    記法が入れ子になる。どちらも原稿を壊すので、そこは何もせずに断る。
  */
  const nearby = findRubyAt(
    document.lineAt(range.start.line).text,
    range.start.character,
    range.end.character
  );
  if (nearby && !nearby.contained) {
    void vscode.window.showInformationMessage(
      "ルビの上には重ねられません。ルビを1つだけ選ぶと読みを直せます。"
    );
    return;
  }
  const editing = nearby;
  if (editing) {
    const target = new vscode.Range(
      range.start.line,
      editing.start,
      range.start.line,
      editing.end
    );
    const reading = await askText({
      title: `「${editing.base}」の読みを直す`,
      prompt: "空にして確定すると、ルビを外します",
      // いまの読みを入れておく。直したいのは多くの場合1文字である
      value: editing.reading,
      placeHolder: "よみがな",
      // **空だけは通す**（ルビを外す道）。それ以外の検算は今までどおり
      validateInput: (value) =>
        value.trim()
          ? (validateRuby(editing.base, value) ?? undefined)
          : undefined,
    });
    // Esc（undefined）は何もしない。空文字は「外す」なので通す
    if (reading === undefined) return;
    await editor.edit((builder) => {
      builder.replace(
        target,
        // **元の書き方のまま戻す**（0.64.6）。`.txt` の `｜漢字《かんじ》` を
        // `{漢字|かんじ}` に変えると、投稿サイトへ貼ってもルビにならない
        rubyEditReplacement(editing.base, reading, editing.notation)
      );
    });
    return;
  }

  if (range.isEmpty) {
    const line = document.lineAt(range.start.line).text;
    const before = line.slice(0, range.start.character);
    // 直前の漢字（々・ヶも含む）のまとまり
    const match = before.match(/[\u4E00-\u9FFF\u3005々ヶ]+$/u);
    if (!match) {
      void vscode.window.showInformationMessage(
        "ルビを振る文字を選んでから実行してください。" +
          "（漢字の直後なら、選ばなくても拾います）"
      );
      return;
    }
    range = new vscode.Range(
      range.start.line,
      range.start.character - match[0].length,
      range.start.line,
      range.start.character
    );
  }

  const base = document.getText(range);
  const reading = await askText({
    title: `「${base}」の読み`,
    prompt: "ひらがな・カタカナで入力してください",
    placeHolder: "よみがな",
    validateInput: (value) => validateRuby(base, value) ?? undefined,
  });
  if (!reading) return;

  await editor.edit((builder) => {
    builder.replace(
      range,
      // **書き方はファイルの種類で決める**（0.64.6）。`.md` はこの拡張機能の
      // 書き方、`.txt` は投稿サイトの書き方（`rubyNotationFor`）
      rubyEditReplacement(
        base,
        reading,
        rubyNotationFor(fromUri(document.uri))
      )
    );
  });
}

/**
 * 投稿サイト用に変換してクリップボードへ。
 *
 * **原稿には触らない。** 貼り付ける先はサイトの投稿欄であって、
 * 手元の原稿を投稿サイト記法へ変えてしまうと、次に書くときに困る。
 *
 * @returns クリップボードへ入れたか。**取りやめたら `false`**（原稿が
 *   開いていない・貼り付け先の窓を閉じた）。画面で指しながらの案内が、
 *   押しただけの回を「済んだ」と数えないために要る（設計書6.104）
 */
export async function copyForPosting(
  /**
   * 投稿状態の台帳に登録してある投稿先（設計書6.68.2）。
   * **選択肢の並びを決めるためだけ**に使うので、読めなければ空でよい
   */
  registered: readonly PostingSiteId[] = [],
  /** 見出しの数え方（「第◯話」「◯本目」）。引けなければ渡さない */
  format?: WorkFormatKey,
  /**
   * どの作品か。**コピーのあとに投稿ページを開くボタンのため**に使う
   * （台帳の投稿ページのURL）。引けなければ渡さない——ボタンが出ないだけ
   */
  work?: WorkEntry
): Promise<boolean> {
  // **読むだけなので .txt も通す**（0.64.6）。原稿には触らない
  const editor = await requireManuscript();
  if (!editor) return false;

  const target = await pickPostingTarget(registered);
  if (!target) return false;

  const selection = editor.selection;
  /*
    **合本（1ファイルに全話）なら、カーソルの居る話だけを渡す**
    （設計書6.12.1）。以前は全話が区切り行と頭書きごと入っていた。
    いま居る話の決め方は、原稿エディタの「前の話・次の話」と同じ
    規則を通る（`collectedEpisodeAt`）。

    **選んであるときは、いままでどおり選択が優先。** 範囲を選んだのは
    作者の意思であり、話の切れ目より強い。
  */
  const collected = selection.isEmpty
    ? collectedEpisodeAt(editor.document.getText(), selection.active.line + 1)
    : undefined;

  // 選択が無いときは、カクヨム形式の頭書きを外した本文だけを渡す
  // （`sourceForPostingCopy`）——ヘッダーごと貼ると題名が二重に入る。
  // **シーンメモを落とすのは変換の側**（`convertForPosting`）
  // ——noteではコードの中の `//` を落としてはいけないので、
  // 記法を読み分けられるところでだけ落とす
  const source = sourceForPostingCopy(
    editor.document.getText(),
    selection.isEmpty ? undefined : editor.document.getText(selection),
    collected?.body
  );

  /*
    **傍点の有無で、訊かれる回数を変えない**（作者の裁定、2026-09-06）。

    以前は「傍点が入っているときだけ、貼り付け先を訊く」形だった。
    訊いても答えが変わらないなら訊かない、という筋は通っていたが、
    **同じ操作なのに原稿の中身によって手順が変わる**——作者からは
    「なぜ今日は2回訊かれるのか」が分からない。貼り付け先を1度だけ
    訊き、記法はそこから引く。
  */
  // 作品のメモの印（設計書6.40.8）。作品が引けなければ、開いたときに読んだ印（無ければ既定）
  const conversion = convertForPosting(source, target, {
    memoMarkers: work
      ? await readMemoMarkers(work)
      : cachedMemoMarkersForPath(fromUri(editor.document.uri)) ?? DEFAULT_MEMO_MARKERS,
    keptParens: await keptParensFor(work, target.site),
  });

  await vscode.env.clipboard.writeText(conversion.text);
  // **何をコピーしたかを出す**（設計書6.12.1）。合本は取り違えに
  // その場で気づけるよう、話が分かる言い方にする。**それ以外の文言は
  // 変えない**——覚えている言葉を一緒に変えない
  const scope = !selection.isEmpty
    ? "選んだ範囲"
    : collected
      ? `${collectedEpisodeLabel(collected, format)}（${conversion.text.length.toLocaleString(
          "ja-JP"
        )}字）`
      : "本文全体";
  await showPostingCopyNotice({
    conversion,
    source: selection.isEmpty ? source : undefined,
    sourcePath: fromUri(editor.document.uri),
    collected,
    site: target.site,
    work,
    summary:
      `${scope}を${target.label}の書き方に変換して、` +
      "クリップボードへ入れました。原稿はそのままです。",
  });
  return true;
}

/**
 * どこへ貼るかを訊く（設計書6.12.4）。
 *
 * **1段しか訊かない。** サイトを選べば記法も傍点の書き方も決まるので、
 * 記法を先に訊く画面は要らない（`core/postingCopyTargets.ts`）。
 */
export async function pickPostingTarget(
  registered: readonly PostingSiteId[]
): Promise<PostingCopyTarget | undefined> {
  const picked = await showQuickPickKeepingFocus(
    [
      ...postingCopyTargets(registered).map((target) => ({
        label: target.label,
        // **上に来ている理由を、その場に出す。** 並びだけを変えると
        // 「なぜこの順なのか」が作者に分からない
        description: target.registered ? "投稿先に登録済み" : "",
        detail: target.detail,
        target,
      })),
      cancelItem(),
    ],
    {
      title: "どこへ貼りますか",
      placeHolder: "選んだ先の書き方に変換して、クリップボードへ入れます",
      ignoreFocusOut: true,
    }
  );
  if (!picked || isCancelItem(picked)) return undefined;
  return "target" in picked ? picked.target : undefined;
}

/**
 * 投稿サイトの記法を取り込む。
 *
 * すでにサイトへ投稿した原稿を持ち込んだときに使う。
 * **本文を書き換えるので、何件変わるかを先に見せる。**
 */
export async function importRuby(target: FrontManuscriptTarget): Promise<void> {
  // `requireMarkdown` は .txt の名前を変えることがある。違う作品なら、その窓も出さない
  const front = vscode.window.activeTextEditor;
  if (front && stopsOnOtherWork(fromUri(front.document.uri), target)) return;
  const editor = await requireMarkdown();
  if (!editor) return;

  const selection = editor.selection;
  const range = selection.isEmpty
    ? new vscode.Range(
        0,
        0,
        editor.document.lineCount - 1,
        editor.document.lineAt(editor.document.lineCount - 1).text.length
      )
    : selection;
  const source = editor.document.getText(range);
  const converted = fromSiteNotation(source);

  if (converted === source) {
    void vscode.window.showInformationMessage(
      "投稿サイトのルビ・傍点の記法は見つかりませんでした。"
    );
    return;
  }

  // 何件変わるかを数えて示す。黙って本文を書き換えない
  const filePath = fromUri(editor.document.uri);
  const work = target.workOf(filePath);
  const answer = await vscode.window.showWarningMessage(
    `${describeSiteNotation(source)}を、この拡張機能の書き方へ直します。よろしいですか。`,
    {
      modal: true,
      detail:
        `作品：${work?.title ?? "登録していない原稿"}\n` +
        `ファイル：${path.basename(filePath)}\n\n` +
        keysForHost("取り消し（Ctrl+Z）で元へ戻せます。"),
    },
    "直す"
  );
  if (answer !== "直す") return;

  await editor.edit((builder) => {
    builder.replace(range, converted);
  });
}

/**
 * 選んだ文字に傍点を付ける。
 *
 * **ルビと違い、選択が要る。** ルビは漢字の直後という手がかりがあるが、
 * 傍点は「どこを強調したいか」が作者にしか分からない。
 */
export async function addEmphasis(): Promise<void> {
  /*
    **傍点の付いた所で押されたら、外す**（作者の裁定、2026-10-03。設計書6.34.2）。
    `.md` の確認（`.txt` なら .md 化を勧める）より先に見る——外すのは字を
    残すだけなので、`.txt` の《《強調》》でも迷わない。
  */
  const current = vscode.window.activeTextEditor;
  if (current && (await removeEmphasisInEditor(current))) return;

  const editor = await requireMarkdown();
  if (!editor) return;

  const range = editor.selection;
  if (range.isEmpty) {
    void vscode.window.showInformationMessage(
      "傍点を付ける文字を選んでから実行してください。"
    );
    return;
  }

  const base = editor.document.getText(range);
  const problem = validateEmphasis(base);
  if (problem) {
    void vscode.window.showWarningMessage(problem);
    return;
  }

  await editor.edit((builder) => {
    builder.replace(range, `{{${base}}}`);
  });
}

/**
 * 選んだ範囲（なければカーソル）に傍点が1字でも掛かっていれば、その傍点を外す。
 *
 * 判定は `findEmphasisSpans` の1か所（原稿エディターと同じ答え）。書き換えは
 * `editor.edit`（作者自身の編集なので Ctrl+Z が効く）。本文でないファイルは見ない。
 *
 * @returns 傍点が掛かっていた（付ける道へは進まない）
 */
async function removeEmphasisInEditor(editor: vscode.TextEditor): Promise<boolean> {
  const document = editor.document;
  const filePath = fromUri(document.uri);
  if (!filePath.toLowerCase().endsWith(".md") && !isPlainTextManuscript(filePath)) {
    return false;
  }
  const text = document.getText();
  const spans = findEmphasisSpans(
    text,
    document.offsetAt(editor.selection.start),
    document.offsetAt(editor.selection.end),
    notationModeFor(filePath)
  );
  if (spans.length === 0) return false;

  const applied = await editor.edit((builder) => {
    for (const span of spans) {
      builder.replace(
        new vscode.Range(document.positionAt(span.start), document.positionAt(span.end)),
        span.base
      );
    }
  });
  if (!applied) {
    void vscode.window.showWarningMessage(
      "傍点を外せませんでした。もう一度お試しください。"
    );
  }
  return true;
}
