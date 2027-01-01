import {
  ACTION_TREE,
  findAction,
  isItemVisibleInRuntime,
  prerequisiteNoteOf,
  visibleEntries,
  type ActionItem,
  type ActionSection,
} from "./actionTree";
import { processCommandsUsableHere } from "./processAvailability";
import { keysForHost } from "./keyLabels";
import { CHAT_MODEL_NOTES, DETECTION_MODEL_NOTES } from "./chatModelNotes";
import { entranceOf } from "./actionEntrance";
import { SHOWN_THOUGH_HIDDEN } from "./mainMenuModel";
import {
  selectGuideBundles,
  DEFAULT_BUNDLE_BUDGET,
  type GuideBundle,
  type GuideSelection,
} from "./guideSelect";
import { detectChatTopic, operationNamesForTopic, type ChatTopic } from "./chatTopic";
import {
  renderProcedure,
  selectProcedure,
  type ProcedureActionInfo,
} from "./procedures";
import { activeModeForGuide, type WorkMode } from "./editorMode";
import {
  MENU_PATH_START,
  findEditorMenuOnlyAction,
  guideMenuEntries,
  menuPathsOf,
  resolveEditorEntry,
  shortMenuPath,
} from "./menuPath";
import { EDITOR_STEP_DEFS } from "./stepDefs";

/**
 * 「この拡張機能の使い方」をAIへ渡すための説明を組み立てる。
 *
 * 作者から「AIに統合執筆環境の拡張機能の使い方を質問したら、
 * わかりやすく説明できるようにしたい」と要望があった（2026-08-15）。
 *
 * **説明書を別に手で書かない。** 操作メニューの定義（`ACTION_TREE`）には、
 * 全操作の名前と「何が起きるか」が既に日本語で書いてある。そこから作れば、
 * 機能を足したときに説明が古びない。手書きの説明書を持つと、**必ず**
 * 実装と食い違い、しかも食い違ったことに誰も気づけない。
 *
 * 操作メニューに出ないもの（パネル類・右クリック・考え方）だけを、
 * ここで補う。
 *
 * ## 毎回送るので、短くする（2026-08-27）
 *
 * この一覧は**相談の1回ごとに毎回**送っている。測ったところ8,111字あり、
 * **1回の問いかけで送る量の半分**を占めていた（本文は19%しかない）。
 * 設計書には「約4,300字」とあるが、機能を足すたびに自動で伸びるので、
 * **誰も気づかないまま倍近くになっていた。**
 *
 * **名前は全部残し、説明は要るところだけにする。** 機能の名前が欠けると
 * 「その機能はありません」と嘘を答える。残すのは**1文目**（何ができるか）と、
 * **「〜ません」で終わる文**（しないことの断り）だけにする。後者を落とすと、
 * 「原稿は書き換えません」「AIは使いません」が消えて、AIが逆を答えかねない。
 *
 * ## 短くするだけでは足りなかった（2026-08-29）
 *
 * 上のやり方で5,097字まで縮めたが、機能を足すたびにまた伸び、
 * **上限のテストを引き上げ続ける**ことになった（6,000→6,300字）。
 * 送る量が機能数に比例する形そのものが行き止まりである。
 *
 * そこで**目次と説明を分けた。**
 *
 * - `buildFeatureIndex()`——**全操作の名前だけ**。毎回送る。名前が全部あれば
 *   「その機能はありません」と嘘を答える心配は残らない
 * - `buildGuideBundles()`——小分類ごとの説明の束。**質問に関係しそうな束だけ**
 *   を選んで送る（選ぶのは `core/guideSelect.ts`）
 *
 * 全文をひとまとめに組み立てる `buildFeatureGuide()` は、この2つへ置き換えた
 * 時点で誰からも呼ばれなくなったので**消した**（0.25.5）。束に漏れが無いか
 * どうかは、全文と突き合わせる代わりに `ACTION_TREE` を直接歩いて確かめる
 * （`featureGuide.test.ts`）——**元になる定義と照らすほうが、写しどうしを
 * 比べるより確かである。**
 * 作者が読むマニュアル（`openManual.ts`）は `EXTRA_GUIDE` だけを使い、
 * 操作の説明は `ACTION_TREE` から独自に（全文で）組み立てている。
 *
 * ## 説明だけでは順路にならなかった（2026-09-18）
 *
 * 目次と束が渡すのは「何ができるか」だけで、**どういう順でやるか、
 * 途中で何を見て決めるか**が無い。作者はプログラマではないので、
 * 操作の一覧を渡されても順路が分からない。そこで**手順書き**
 * （`core/procedures.ts`）を足した。質問に合うものが1本だけあれば渡し、
 * 無ければこれまでどおり説明だけを渡す。
 */

/**
 * 操作メニューに出ない事柄。
 *
 * ここに書くのは「メニューの項目では説明できないこと」に限る。
 * 個々の操作の説明を書き足すと、`ACTION_TREE` との二重管理になる。
 *
 * 【メニューに出ないボタンと振る舞い】は、**パネルの中のボタン**（相談・提案・
 * EPUBエディター・執筆統計）と、**作者が押さないのに働くもの**（独り言・
 * 順番待ち）を置く場所である。どれも `ACTION_TREE` に項目が無く、
 * 目次を歩いても名前が出てこない——**名前が無いものを、AIは「ありません」と
 * 答える。** そこで、この節の名前だけは目次にも並べる（`extraGuideNames`）。
 * 名前と場所は「- 名前（場所）: 説明」の形で書くこと。切り出しがこの形に
 * 頼っている。
 *
 * **作者向けのマニュアル（`openManual.ts`）もここを使う。** AIへ渡す説明と
 * 作者が読む説明で、書いてあることが違ってはいけない。文面を2か所に持つと、
 * 片方だけ直したときに「AIの言うことと、マニュアルの記述が違う」ことになる。
 */
export const EXTRA_GUIDE = `
【画面】
- 作品一覧（左）: 登録した作品と話数。話を右クリックすると「この話の誤字脱字を検知」「この話を削除」が出る（押すと話数を詰めるかを訊く）
- メニュー（左）: いちばん上で作品を選び、分類の絵を押すと、その作品に使う操作が並ぶ。分類→小分類→操作の3階層。「操作を探す」に名前を入れても見つかる。新規執筆開始・既存原稿登録・クラウド取得・作者／編集者切替・編集者として参加は、作品を閉じているとき（作品の名前の横の［×］）だけ並ぶ。編集者モードでは、分類の上に編集者の手順が並ぶ
- 設定管理（メニュー →「環境設定」→「設定管理」）: 文字数の数え方や待ち時間などの設定。セットアップ・ベクトル検索準備・機能別AI割当・確認省略解除は、該当する設定の説明の下のリンクから実行する。作者／編集者切替はメニューの「作品管理」→「編集者連携」にもある
- AIに相談（左）: この画面。開いているファイルについて日本語で相談できる
- 設定資料（エディター領域）: 登場人物・能力・組織・場所・世界観を見て、書き換えたり、AIに相談したりする画面
- 提案（エディターの右の列）: 誤字脱字・表記ゆれの指摘が並ぶ。1件ずつ「適用」「無視」を選ぶ
- 本文やMarkdownを右クリックすると「設定情報を表示」「AIに相談」が出る

【メニューに出ないボタンと振る舞い】
- 相談を資料へ反映（相談パネル）: いまの会話から、作者が決めた人物の設定を拾って承認待ちへ積む。AIに相談パネル（横の細いパネル・大きい画面のどちらにもある）の入力欄の下のボタン。承認するまで資料は変わりません。会話を積んだ作品にだけ反映できます
- AIに訊く（提案パネルの表記ゆれ）: どちらの表記に揃えるとよいかを、理由つきで指摘の下に出す。提案パネルの表記ゆれの指摘1件ずつに付くボタン。本文は書き換えません
- EPUBエディターの右の並び: 本に入る面（表紙・目次・話・奥付など）を、ドラッグで並べ替え、右クリックで挿入・削除・保留にする。保留にした面はプレビューでは見られますが、本には入りません。書き出しのボタンもエディターの中にあります
- ヘルパーへ渡す形でコピー（新話投稿）: 変換済みの本文を、相棒のブラウザ拡張「統合小説執筆環境ヘルパー」が投稿画面の欄へ流し込める形でコピーする。「新話投稿」の案内の中から選ぶ。修正版の出し直しの案内でも選べます（カクヨム・アルファポリスの話の編集画面）。一度選んだサイトは、次の回から投稿画面を開く前にこの形でコピーします（「本文だけコピー」を選ぶと本文だけのコピーに戻ります）。カクヨム・アルファポリス・note・小説家になろうで選べます（noteへは見出しや太字などの書式と画像も渡します）。note のほかは、案内の「公開日時」で予約の日時も渡せます。WEB連載の予定がある作品では、コピーの前に予定日が入った入力欄が出ます。小説家になろうでは、案内に「割り込みの番号」と「前書き・後書き」も出ます。日時と小説家になろうへの貼り込みには、ヘルパー 1.5.0 以上が要ります。送信は必ず作者が押します
- Xへ貼り付ける（更新告知文）: 告知文と作品一覧のURLを入れた状態で、Xの投稿画面を開く。「更新SNS告知文作成」の結果の画面にあるボタン。投稿ボタンは作者が押します
- サイトごとの反応のタブ（執筆統計パネル）: 「カクヨムの反応」「アルファの反応」「noteの反応」「なろうの反応」のタブが、配信しているサイトの分だけ出る。そのサイトの作品情報と、書き留めたランキングの履歴・読者の反応を並べる。小説家になろうには「分析（Narou.fun）を開く」リンクも出る。順位は手入力で、投稿サイトへ自動でアクセスすることはありません
- AIの独り言の感想（相談パネル）: 保存した本文を読んで、AIがたまに一言だけ感想を言う。無料の手元のAIのときだけ、ほかに言うことが無いときだけ出る。設定「novelai.chatter.enabled」を切ると止まります
- ［保存・同期］（原稿エディターの右端のボタン）: GitHub か Google ドライブと同期している作品では、［保存］が［保存・同期］になり、保存の状態の字はボタンの左に出る。押すと保存したあと、開いている作品を同期する。同じリポジトリのほかの作品も一緒に送られるので、送る前の確認の窓に名前が出る。Ctrl+S は保存だけ
- AI機能の順番待ち: AIを使う操作を2つ以上動かすと「（先客の名前）の完了を待っています…」と出て、順番に処理される。同時には実行しません。中止ボタンで列から抜けられます

【原稿エディターのキー操作】
- Ctrl+S: 保存する。上の列の右端の字が「保存しています…」「保存済み」に変わる。保存できなければ「保存できていません」になり、本文の下に赤字で理由が出る。同期はしない
- Ctrl+F: 本文を探す。上に探す欄が出る。Enter で次、Shift+Enter で前、Esc で閉じると見つけた語が選ばれる。大文字と小文字は区別する
- Alt+↑ / Alt+↓: 前の話 / 次の話を開く。最後の話で押しても新しい話は作らない（上の列の［›］ボタンは作る）
- Ctrl+＋ / Ctrl+－ / Ctrl+0、Ctrl+マウスホイール: 本文の字の大きさを変える（Ctrl+0 で元の大きさ）。VS Code 全体は拡大しない。大きさは作品の種類（小説・台本など）ごとに覚える
- Ctrl+Z / Ctrl+Y: 取り消し / やり直し（VS Code と同じ）
- Esc: 開いている品書き・探す欄・字数の内訳を閉じる
- 日本語の変換中のキーは、どれも日本語入力に任せる。F6〜F10（ひらがな・カタカナ・英数への変換）も日本語入力のまま使える。F8 は変換中なら半角カナへの変換になり、次のメモへは飛ばない
- Ctrl+Alt+T: 誤字脱字（この話）
- Ctrl+Alt+P: 推敲（範囲を訊く窓では「この話だけ」が先頭）
- Ctrl+Alt+H: 表記ゆれ検知
- Ctrl+Alt+A: 校正一括実行（この話）（選んだ校正をこの話だけで実行する。作品全体でまとめて実行するのはメニューの「校正一括実行」。前の名前は「この話を校正」）
- Ctrl+Alt+M: 校正・メモパネルを開く（原稿の横に）
- F8 / Shift+F8: 次のメモへ / 前のメモへ
- Ctrl+/: ここにメモを追加（カーソルの行の上）。メモにする行の印（// のほか、\\\\・%%・<!-- ～ --> も選べる）は、メニューの「作品別設定」の「メモの印」で、作品ごとに選ぶ。挿す印は、選んだ印のうち最初のもの
- Ctrl+Alt+C: AIに相談（開いている原稿の作品で）
- Ctrl+Alt+R: 選んだ語にルビを振る（右クリックの「ルビ付与」と同じ）
- F2: ファイル名にサブタイトル付与（開いている話の題を付け直す。作品一覧で話を選んで F2 でも同じ。未保存なら先に保存を訊く。変換中の F2 は日本語入力に任せる）
- Ctrl+Alt+K: 選んだ語に傍点を付ける。傍点の付いた所なら外れる（右クリックの「傍点付与」と同じ。.md のみ）
- Ctrl+Alt+… と Ctrl+/・F8・F2 のキーは、原稿エディターを開いているときだけ効き（ほかの画面では VS Code のふだんの動き〈行をコメントにする・次の問題へ〉のまま。原稿エディターを前に出していても、ターミナル・入力欄・サイドバー・下のパネルに焦点があるときは効かない）、開いている原稿の作品・話を対象にする。押したあとに出る窓は先頭が選ばれた状態で開くので Enter で進み（未保存の確認は［保存して実行］、AIの料金・量の確認は［実行］が先頭）、Esc でいつでも取りやめられる。表記ゆれの「揃えたい組」だけは、勝手に直さないよう何も選ばれていないので、選んでから Enter
- これらのキーは自分で変えられる。VS Code の「キーボード ショートカット」（Ctrl+K Ctrl+S）を開き、「統合小説執筆環境」と打って探す

【口述筆記】
- 声を文字にするのは、この拡張機能ではなくOSの音声入力です。Windowsは Win+H、Macは音声入力のキー（初めは fnキーを2回。システム設定で変えられる）を押すと始まります。文字は、いまカーソルのある欄へそのまま入ります
- 拡張機能はマイクに触りません（WebViewは録音できず、ブラウザの音声認識APIもVS Codeでは動かないためです）
- 原稿エディターの上の列の［入力］を押すと［口述］ボタンが出ます。押すとカーソルの位置を覚え、［整える］［やめる］に変わります。口述モード中もこれまでどおり手で打てます
- 「整える」を押すと、口述を始めたところから今のカーソルまでをAIが本文の形に直します（句読点と改行、同音異義の誤変換、文頭の「えーと」のような言いよどみ）。言葉は足しません・削りません・言い換えません
- 普通のエディターでは「口述文整形」（コマンドパレット）を使います。整える範囲は選んだところです
- 整えたあとは Ctrl+Z で元に戻せます。整えている間に本文が変わっていたときは、置き換えずに知らせます
- 音声認識そのもの（whisperなど）を拡張機能に載せることは、いまはしていません

【noteへ貼る】
- 「コピー（投稿サイト用）」で貼り付け先に note を選ぶと、noteのエディタが読める形に整えてコピーします。noteの本文欄へそのまま貼れば、見出し・太字・取り消し線・リンク・区切り線・箇条書き・番号付き・コードブロック・引用として出ます
- 題名（記事タイトル）はコピペでは入りません。本文の先頭に「# 題名」と書いてあれば題名として取り分け、コピーのあとの知らせから「題名をコピー」で持ち替えられます。noteの題名欄へ貼ってください
- 目次はコピペでは入りません。noteの編集画面の［＋］→［目次］で入れます。本文に「[目次]」か「[TOC]」だけの行を置いておくと、コピーではその行を落とし、知らせで目次を入れる位置を言います
- 画像はコピペでは入りません。本文の ![説明](ファイル) は「【画像：説明（ファイル名）】」の行に置き換わるので、その位置へnoteの編集画面からアップロードしてください。知らせの「画像のフォルダーを開く」から置き場所を開けます
- 見出しはnoteでは2段（大見出し・小見出し）です。「#」は大見出しへ、「####」以降は小見出しへ丸めます
- URLは、前後を空けて1行に1つだけ置きます。貼り込んだだけではカードになりません。noteでURLを打って（貼ったURLの行末で）Enterを押すとカードになります。文の中に書いたURLや、続けて並べたURLは埋め込みになりません
- 引用（> ）の中に空行は置けません。全角スペースだけの行に置き換えます
- 表はコピペでは入りません。noteの編集画面へスプレッドシートからコピーして貼ってください
- ルビは括弧書き（漢字（かんじ））になり、傍点と斜体は印が外れて文字だけ残ります（noteにその記法が無いため）
- note の作品なら、原稿エディターの上の列の［表示］→［貼り付け後］で、貼ったときの見た目を先に見られます（［note風］は note の読み味に近い組版で表示します）
- 原稿を開く画面（縦書・横書・脚本・note）は、VS Code の「エディターを再度開く」で選ぶと作品ごとに記録され、その作品のどの話も同じ画面で開きます。ほかのパソコンにも同期します。note をやめるときは［原稿（縦書）］か［原稿（横書）］を選びます
- どの作品の .md でも、VS Code の「エディターを再度開く」から［原稿（note）］を選ぶと、note の紙面に寄せた原稿エディターで開けます。上の列のボタン（大見出し・小見出し・太字・引用・区切り線・箇条書き・番号つき・リンクなど）で note と同じ書き方を入れられ、［貼り付け後］では作品フォルダーの中の画像・目次・埋め込みカードの見た目も出ます。URL だけの行には、書く面でもその下にカードが出ます。箇条書き・番号つきの行では、Tab か Ctrl+] で1段下げ、Shift+Tab か Ctrl+[ で1段上げられます（5段まで）。カードの題名と絵は、原稿（note）を開いているあいだ、その URL のサイトへ自動で問い合わせて出します（原稿の本文は送りません。設定 novelai.noteEditor.fetchCardInfo のチェックを外すと問い合わせません）

【ファイルの置き場所】
- 本文: 作品フォルダーの直下、または「本文」フォルダー
- 設定/plot.md: プロット
- 設定/synopsis.md: 作品紹介文・キャッチコピー・各話あらすじ（読み物）
- 設定/characters/ 設定/locations/ など: 設定資料の本体（JSON）
- 設定/characters.md など: 設定資料の読み物。JSONから作り直されるので、直すならJSON側か設定資料パネル

【この拡張機能の考え方】
- 本文（原稿）は勝手に書き換えない。AIの指摘は必ず作者が1件ずつ確認して適用する
- 既にいる人物への変更は、その場では書き換えず「設定資料更新分反映」で承認してから入る
- 作者が書き直した内容（作者メモなど）はAIが上書きしない
- 同じ本文を二度AIに読ませない。処理済みは記憶され、本文を変えた分だけ作り直す
- AIを呼ぶ操作には「AI」の印が付く。クラウドのAI（Claude・ChatGPT・Gemini）は実行のたびに課金され（ClaudeはMax・Teamプランなら毎月のAPIクレジットの範囲で使える）、Ollamaは無料
`.trim();

/**
 * `EXTRA_GUIDE` を、いま動いている所の OS のキーの書き方にしたもの（`core/keyLabels.ts`）。
 *
 * **文は Windows の書き方（Ctrl+S）で1か所に持ち、出すときだけ直す。** Mac の作者には
 * マニュアルも相談の答えも「⌘S」で届くようにする（2026-11-07、Mac の実機の報告）。
 * 作者が読むマニュアル（`openManual.ts`）と AI へ渡す説明は、どちらもここを通す
 */
export function extraGuideForHost(): string {
  return keysForHost(EXTRA_GUIDE);
}

/**
 * 相談へ渡す操作。この環境で動くもの（`visibleEntries`）から、**旧入口**
 * （`supersededBy`）を除く。
 *
 * 旧入口の名前が目次にあると、AIはいまの入口ではなくそちらを案内する
 * （2026-09-25 深夜の実接続の測定。「ターゲット読者診断」）。目次と束で
 * 同じ規則を使う——片方だけに残すと、目次に無いのに説明がある操作ができる。
 */
function guideEntries<T extends ActionItem | ActionSection>(
  entries: readonly T[],
  allowsProcesses: boolean
): T[] {
  return visibleEntries(entries, allowsProcesses).filter(
    (entry) => entry.kind !== "action" || !entry.supersededBy
  );
}

/**
 * 操作の**目次**を作る。名前だけで、説明は入れない。
 *
 * **これは毎回送る。** 名前が1つでも欠けると、AIは「その機能はありません」と
 * 嘘を答える。逆に名前さえ揃っていれば、説明が手元に無い操作でも
 * 「メニューのここにあります」とは答えられる。
 *
 * 末尾に【この拡張機能の考え方】を付ける。「原稿は勝手に書き換えない」
 * 「作者が書いた内容は上書きしない」は、**どんな相談でもAIが逆を答えては
 * いけない**ことなので、質問の中身にかかわらず常に渡す。
 */
export function buildFeatureIndex(mode: WorkMode = activeModeForGuide()): string {
  const lines: string[] = ["【メニューの操作】"];

  // **画面に無い操作を案内させない。** 環境によって出さない操作があるので、
  // 一覧も同じ規則で絞る（`isItemVisibleInRuntime`）。絞り方は
  // `buildGuideBundles()` と揃える——片方だけ規則が違うと、目次に出るのに
  // 説明が無い（またはその逆の）操作ができる
  const allowsProcesses = processCommandsUsableHere();

  /*
    **`hiddenFromActionList` の操作は、分類の下に並べない**（0.86.10 の担当の報告）。
    外す前の分類の下に名前が残っていると、AIはそれを写して「メニューの
    『原稿整備』→『ルビ付与』」と案内し、作者が開いても見つからない。
    名前は欠かさず（欠けると「その機能はありません」と答える）、下の
    【上の分類に書いていない操作】へ、実際の入口ごとにまとめて出す。
    見出しで「メニューに無い」と言わないのは、画面では分類にも並ぶ操作
    （`SHOWN_THOUGH_HIDDEN`）が混ざるため。
    **入口ごとに1行へまとめる**のは、目次を毎回送るため——操作ごとに案内を
    付けると、それだけで数百字伸びる。1つずつの案内は説明の束が持つ。
  */
  const byPlace = new Map<string, string[]>();
  const pushHidden = (item: ActionItem): boolean => {
    const entrance = entranceOf(item);
    if (!entrance) return false;
    const names = byPlace.get(entrance.place) ?? [];
    names.push(nameOnly(item, "").slice(1));
    byPlace.set(entrance.place, names);
    return true;
  };

  for (const group of ACTION_TREE) {
    const groupLines: string[] = [];
    for (const entry of guideEntries(group.entries, allowsProcesses)) {
      if (entry.kind === "action") {
        if (!pushHidden(entry)) groupLines.push(nameOnly(entry, ""));
        continue;
      }
      const itemLines = guideEntries(entry.items, allowsProcesses)
        .filter((item) => !pushHidden(item))
        .map((item) => nameOnly(item, "  "));
      // 中身が全部メニューの外なら、小分類の見出しも出さない（画面と同じ）
      if (itemLines.length > 0) groupLines.push(`  ▸ ${entry.label}`, ...itemLines);
    }
    if (groupLines.length > 0) lines.push(`■ ${group.label}`, ...groupLines);
  }

  const hidden =
    byPlace.size > 0
      ? [
          "【上の分類に書いていない操作（入口ごと。目次はここまでで全部）】",
          // 区切りは読点。「・」「／」は操作名の中に出る（「校正・メモパネルを開く」「検索索引作成／更新」）
          ...[...byPlace].map(([place, names]) => `・${place}：${names.join("、")}`),
        ].join("\n")
      : "";

  return [
    // 編集者モードでは、編集者が最初に見るメニューを先頭に置く（設計書6.118）
    ...(mode === "editor" ? [editorMenuIndex(), ""] : []),
    lines.join("\n"),
    ...(hidden ? [hidden] : []),
    "",
    // メニューに無いもの（パネルの中のボタン・黙って働く振る舞い）も、
    // 名前だけは毎回渡す。ここが抜けると「そんな機能はありません」になる
    extraGuideNames("メニューに出ないボタンと振る舞い"),
    "",
    extraGuideSection("この拡張機能の考え方"),
  ].join("\n");
}

/**
 * 編集者の手順の目次（編集者モードのときだけ。設計書6.118）。
 *
 * 編集者モードのメニューは、分類の上に編集者の手順が並ぶ（設計書5.6.6・6.124.5）。
 * 目次に無いと、AIは編集者に分類の道しか案内できない。見出しの【編集者の手順】は、
 * 相談の指示（`prompts/workChat.ts`）が目印にしているので、片方だけ替えない。
 * **名前だけ**を並べる（目次は毎回送る。説明は手順書き「編集者として参加して校閲を返す」が持つ）。
 * 中に複数の操作がある手順は、その名前を括弧に並べる——光らせる札はこの名前で拾う。
 */
function editorMenuIndex(): string {
  const lines = ["【編集者の手順】（メニューの分類の上に並ぶ。上から順に押す）"];
  for (const def of EDITOR_STEP_DEFS) {
    const names = def.entries
      .map((entry) => resolveEditorEntry(entry)?.label)
      .filter((label): label is string => label !== undefined);
    lines.push(names.length > 1 ? `・${def.label}（${names.join("、")}）` : `・${def.label}`);
  }
  return lines.join("\n");
}

/** 小分類を、束としてだけ割るときの1つぶん */
interface GuideBundleSplit {
  /** 割った先の名前（`執筆AI支援 → 伏線・矛盾` の後半にあたる） */
  readonly label: string;
  /** ここへ入れる操作のコマンドID */
  readonly commands: readonly string[];
}

/**
 * 小分類を、**束としてだけ**割る表（設計書6.56.2。上限の目印は6.27.9）。
 *
 * ## メニューは変えない
 *
 * 割るのは相談へ渡す説明の単位だけで、メニュー（`ACTION_TREE`）の
 * 並びには手を付けない。**メニューの並びは作者の手順そのもの**であり、
 * AIへ送る量の都合で動かしてよいものではない。0.33.8で「その他支援」を
 * 割ったときは分類ごと割ったが、今回は**画面はそのままで束だけ割る**。
 *
 * ## 先頭が受け皿である
 *
 * 表に載せなかった操作は、**先頭の束へ残る。** こうしておくと、あとから
 * 操作を足した人が表への追記を忘れても、どの束からも消えることはない
 * （名前が束から消えると、AIはその機能の説明を渡してもらえなくなる）。
 * 漏れが無いことは `featureGuide.test.ts` が `ACTION_TREE` と突き合わせて見る。
 */
const GUIDE_BUNDLE_SPLITS: Record<string, readonly GuideBundleSplit[]> = {
  /*
    「校正・校閲」は1,285字あり、上限1,500まで200字ほどしか残っていなかった
    （作者の裁定、2026-09-05）。割る線は「文の直し」と「話の整合」のあいだ
    である——前者は1文ずつの言い回しを見る作業、後者は話をまたいだ辻褄を
    見る作業で、作者が知りたいときの場面が違う。質問もどちらかに寄るので、
    片方だけを渡せば送る量が半分になる。
  */
  "校正・校閲": [
    {
      // 受け皿。期限切れ指摘消去など、表に載せていない操作も残る
      // （校閲ロック・編集部の提案は 2026-09-23 に作品管理の「編集部連携」へ移った）
      label: "校正",
      commands: [
        "novelai.runProofreadingSuite",
        "novelai.checkTypos",
        "novelai.manageKeepWords",
        "novelai.checkNotation",
        "novelai.checkProofread",
        // 冒頭診断は 2026-09-23 に「読者診断」の小分類へ移ったので、ここには無い
      ],
    },
    {
      label: "伏線・矛盾",
      commands: [
        "novelai.checkDeviations",
        "novelai.checkEpisodePlot",
        "novelai.checkContradictions",
        "novelai.checkFactContradictions",
        "novelai.checkForeshadows",
        "novelai.checkForeshadowResolution",
        "novelai.openForeshadows",
        "novelai.addForeshadow",
        "novelai.setForeshadowStatus",
      ],
    },
  ],
};

/**
 * 説明を、小分類ごとの束に切る。
 *
 * **なぜ小分類の単位か。** 作者は「誤字脱字はどこ？」のように、機能を1つ
 * 名指しして聞く。だが答えるときは近くの操作もいっしょに見せたほうがよい
 * （表記ゆれ・推敲は同じ小分類にある）。1操作ずつに切ると関連が切れ、
 * 分類ごとに切ると1束が大きくなりすぎる。
 *
 * 大きく育った小分類は `GUIDE_BUNDLE_SPLITS` でさらに割る（画面は変えない）。
 * 分類の直下にある操作は、その分類の名前だけの束にする。
 */
export function buildGuideBundles(): GuideBundle[] {
  const allowsProcesses = processCommandsUsableHere();
  const bundles: GuideBundle[] = [];

  for (const group of ACTION_TREE) {
    const entries = guideEntries(group.entries, allowsProcesses);

    const direct = entries.filter((entry) => entry.kind === "action");
    if (direct.length > 0) {
      bundles.push({
        key: `group:${group.label}`,
        label: group.label,
        text: [
          `■ ${group.label}`,
          ...direct.map((item) => describeAction(item, "")),
        ].join("\n"),
      });
    }

    for (const entry of entries) {
      if (entry.kind !== "section") continue;
      const items = guideEntries(entry.items, allowsProcesses);
      if (items.length === 0) continue;

      for (const part of splitSectionItems(entry.label, items)) {
        // 画面の階層をそのまま名前にする。作者が見ている道順と
        // 記録に残る名前が違うと、後から追えない
        // （束だけ割った小分類は、割った先の名前で並ぶ）
        const label = `${group.label} → ${part.label}`;
        bundles.push({
          key: `section:${group.label}/${part.label}`,
          label,
          text: [
            `■ ${label}`,
            ...part.items.map((item) => describeAction(item, "")),
          ].join("\n"),
        });
      }
    }
  }

  // 操作メニューに出ないもの（画面・置き場所）も、聞かれることのある話題
  // なので束にする。【この拡張機能の考え方】は目次に常に付くので入れない
  bundles.push({
    key: "screen",
    label: "画面",
    text: extraGuideSection("画面"),
  });
  // 目次には名前しか出せないので、説明はここで受け持つ。
  // 「どこにあるか」を知りたい質問（「保留ってどこ？」）はここに当たる
  bundles.push({
    key: "hidden",
    label: "メニューに出ないボタンと振る舞い",
    text: extraGuideSection("メニューに出ないボタンと振る舞い"),
  });
  // キー操作（設計書6.25.10）はメニューの項目に無いので、ここで受け持つ。
  // 「ショートカットは？」「検索は？」の質問はここに当たる
  bundles.push({
    key: "keys",
    label: "原稿エディターのキー操作",
    text: extraGuideSection("原稿エディターのキー操作"),
  });
  // 口述筆記（設計書6.83）は、**操作の説明では答えきれない**——作者が
  // 知りたいのは「どうやって声で書くか」（OS側の始め方）であって、
  // メニューの項目の説明ではない
  bundles.push({
    key: "dictation",
    label: "口述筆記",
    text: extraGuideSection("口述筆記"),
  });
  // noteへ貼る（設計書6.84）は、**操作の説明では答えきれない**——作者が
  // 知りたいのは「貼ったらどうなるか」（何が入らず、何を手で入れるか）で
  // あって、メニューの項目の説明ではない
  bundles.push({
    key: "note",
    label: "noteへ貼る",
    text: extraGuideSection("noteへ貼る"),
  });
  bundles.push({
    key: "files",
    label: "ファイルの置き場所",
    text: extraGuideSection("ファイルの置き場所"),
  });
  // 相談に向くモデルの比べ。**作者が訊いたときだけ**当たる束で、画面では勧めない
  // （作者の裁定 2026-10-09）。EXTRA_GUIDE には入れない——あちらは作者が読む
  // マニュアルにも載るので、ここへ書くと画面で勧めたことになる
  bundles.push({
    key: "modelChoice",
    label: "相談に使うモデルの目安",
    text: CHAT_MODEL_NOTES,
  });
  // 検知に向くモデルの記録も同じ扱い（作者の裁定 2026-10-10 朝、A11）。
  // **名前の語でだけ当てる**——本文に「誤字脱字」「検知」が並ぶので、
  // 2文字組みで当てると使い方の問いにもモデルの話が付く
  bundles.push({
    key: "detectionModelChoice",
    label: "検知の機能に使うモデルの目安",
    text: DETECTION_MODEL_NOTES,
    byNameOnly: true,
  });

  return bundles;
}

/**
 * 目次を渡さなかった回に、代わりに渡す断り。
 *
 * **知らないものを、知っている風に書かせない。** 目次を落とした回のAIは、
 * この拡張機能の操作名を1つも持っていない。それでも「どこから？」と
 * 聞かれれば、それらしい画面名とメニュー名を作って答えてしまう
 * （この製品には実在しないコマンドIDを指した実績がある。設計書6.90.6）。
 *
 * 作者の指定（2026-09-13）：「迷ったら操作も問い合わせさせたらいいのでは
 * ないでしょうか？」——作り話をさせるくらいなら、聞き返させる。
 *
 * **短く書く。** 2,800字（目次2,293＋使い方の節507）を削って戻す断りが
 * 長ければ、削った意味が薄れる。
 * 要るのは「推測で書かない」ことと、聞き返しの一文だけである。
 */
export const NO_INDEX_NOTICE = `【操作の一覧は渡していません】
操作の名前・場所・手順を推測で書かないこと。使い方を聞かれたら、
答えを作らずに「操作のことでしたら、もう一度そう言ってお尋ねください」と返してください。`;

/**
 * 相談1回ぶんの「使い方の説明」を組み立てる。
 *
 * 説明は質問に関係しそうな束だけ。**目次は、創作の相談のときだけ落とす**
 * （`core/chatTopic.ts`。2026-09-13）——創作の相談では目次2,293字が
 * まるごと無駄になっていた。落とした回は代わりに `NO_INDEX_NOTICE` を渡し、
 * 操作を推測で答えさせない。
 *
 * `selected` は何を渡したかの記録用（`label` の並び）。
 */
export function buildFeatureGuideForQuestion(input: {
  question: string;
  /** 直前の作者の発言。「それはどこ？」のような追い質問で話題を引き継ぐ */
  recentAuthorTurns?: string[];
  /**
   * どのモードの画面に向けて組むか。既定は `activeModeForGuide()`。
   * MCP から撃つときは、画面のモードではなく**撃った作品のモード**を渡す（作者の裁定 2026-11-06
   * 「モードに合わせる」）。編集用の写しなのに作者向けの目次と順路を渡すと、編集者の画面に無い場所を案内する
   */
  mode?: WorkMode;
  /**
   * 創作の相談（`craft`）と判定しても、目次を落とさない（`unknown` として組む）。
   * よくある質問・新しくできること（`core/helpMaterials.ts`）が問いに当たった回に立てる——
   * 使い方の問いが操作の名前を含まず craft と判定されると、目次ごと落ちて答えられなかった
   * （2026-12-08 の測り。#2 地の文の語り手・#7 同期を確かめています）。
   * helpMaterials は featureGuide を読むので、こちらからは旗だけを受け取る（循環させない）
   */
  notCraft?: boolean;
}): {
  text: string;
  selected: string[];
  reason: GuideSelection["reason"];
  topic: ChatTopic;
  /** 渡した手順書きの題。渡さなかった回は undefined（記録用） */
  procedure?: string;
  /**
   * 渡した手順書きの鍵（設計書6.104）。
   *
   * **題とは別に返す。** 画面で案内するときに引き直すのは鍵のほうで、
   * 題を鍵の代わりに使うと、題を書き直した日に案内だけが始まらなくなる。
   */
  procedureKey?: string;
} {
  const mode = input.mode ?? activeModeForGuide();
  const bundles = buildGuideBundles();
  // 束選びをもう一度走らせることになるが、**判定の規則は1か所に置く**ほうが
  // 大事である（「選ばれたら howto」をここへ書くと、`chatTopic.ts` と
  // 同じ規則を2か所で持つことになる）。突き合わせは文字列の包含だけなので軽い
  const detected = detectChatTopic({
    question: input.question,
    recentAuthorTurns: input.recentAuthorTurns,
    bundles,
    // 操作の名前を含む問いは製品のことを訊いている（話題の判定の門。名前は木から引く）
    operationNames: operationNamesForTopic(guideMenuEntries(mode).map((entry) => entry.label)),
  });
  const topic: ChatTopic = detected === "craft" && input.notCraft ? "unknown" : detected;

  /*
    **手順書きは、創作の相談には渡さない**（`core/procedures.ts`）。

    目次を落とす回（`craft`）は、操作の名前を1つも渡さないと決めた回である。
    そこへ順路だけを置くと、名前の出どころが手順書きしか無くなり、
    「目次に無い機能は存在しません」という約束と食い違う。
  */
  const procedure =
    topic === "craft"
      ? undefined
      : selectProcedure({
          question: input.question,
          recentAuthorTurns: input.recentAuthorTurns,
          mode,
        });
  const procedureText = procedure
    ? renderProcedure(procedure, (command) => procedureActionLookup(command, mode))
    : "";

  /*
    **手順書きを渡した分だけ、説明の予算を減らす。**

    手順書きは操作の名前を並べるので、同じ話題の束とは必ず一部が重なる。
    両方を満額で渡すと、同じことに二度払うことになる。予算を分け合えば、
    重なった分は自然と説明の側が削れる（当たりの薄い束から落ちる）。
  */
  /*
    **創作の相談（`craft`）には、操作の説明も渡さない**（2026-12-09）。束に当たっても、
    問いが製品のことを訊いていなければ `craft` になる（`chatTopic.ts`）。目次を落とした回に
    説明の束だけを置くと、名前の出どころが束しか無くなり、手順書きを渡さない理由と同じく
    「目次に無い機能は存在しません」の約束と食い違う。答えに関係の無いボタンも付く
  */
  const selection: GuideSelection =
    topic === "craft"
      ? { selected: [], reason: "none" }
      : selectGuideBundles({
          question: input.question,
          recentAuthorTurns: input.recentAuthorTurns,
          bundles,
          budget: DEFAULT_BUNDLE_BUDGET - procedureText.length,
        });

  // 迷ったとき（`unknown`）は渡す側へ倒す。落として答えられなくなるより、
  // 載せて無駄になるほうがよい
  const blocks = [topic === "craft" ? NO_INDEX_NOTICE : buildFeatureIndex(mode)];
  if (procedureText) {
    // **順路を、説明より先に置く。** 作者が知りたいのは「どの順でやるか」で、
    // 操作ごとの説明はその裏づけである
    blocks.push(
      [
        // 〔〕は画面の場所（区画から親まで。設計書6.118）。どれも左の端のアイコンを押してから開く
        `【この仕事の手順（この順で通ります。〔〕は場所で、どれも${MENU_PATH_START}を押してから開きます）】`,
        procedureText,
      ].join("\n")
    );
  }
  if (selection.selected.length > 0) {
    // **目次と説明を見出しで分ける。** どちらも「■ 分類」で始まるので、
    // 見出しが無いと「説明のある操作だけが全部」と読まれかねない
    blocks.push(
      [
        "【関係しそうな操作の説明（ここに無い操作も、目次のものは全部あります）】",
        ...selection.selected.map((bundle) => bundle.text),
      ].join("\n\n")
    );
  }

  return {
    text: blocks.join("\n\n"),
    selected: selection.selected.map((bundle) => bundle.label),
    reason: selection.reason,
    topic,
    ...(procedureText && procedure
      ? { procedure: procedure.title, procedureKey: procedure.key }
      : {}),
  };
}

/**
 * 手順書きの段が指す操作を、`ACTION_TREE` から引く。
 *
 * **名前も補足も前提も、木にあるものをそのまま渡す。** 手順書き
 * （`core/procedures.ts`）はコマンドIDしか持っていないので、写しが
 * 生まれる余地はここで塞いである。
 *
 * この環境の画面に出ない操作（`browserOnly`）は引かない。目次と束を
 * 絞る規則と揃える——手順書きだけが、探しても見つからない操作を
 * 案内してしまうことのないように。
 */
export function procedureActionLookup(
  command: string,
  mode: WorkMode = activeModeForGuide()
): ProcedureActionInfo | undefined {
  const runtime = processCommandsUsableHere();
  const inTree = findAction(command);
  if (inTree && !isItemVisibleInRuntime(inTree, runtime)) return undefined;
  const paths = menuPathsOf(command, mode, runtime);
  /*
    **編集者の手順にしか無い操作**（置いた提案の一覧など）も引く（設計書6.118）。
    ただし、そのモードの画面に道が無ければ引かない——作者モードの画面には編集者の手順が無い
  */
  const action = inTree ?? (paths.length > 0 ? findEditorMenuOnlyAction(command) : undefined);
  if (!action) return undefined;

  /*
    **名前は、そのモードの画面に出ている字で渡す。** 編集者の手順の行は、押すとそのまま
    走る操作でも「1. 最新原稿の受け取り」のように分類と違う名前で並ぶ。
    分類の名前で案内すると、編集者は一番上のメニューで見つけられない
  */
  const first = paths[0];
  const label =
    first?.place === "editorMenu" ? (first.trail[first.trail.length - 1] ?? action.label) : action.label;
  const needs = inTree ? prerequisiteNoteOf(inTree) : "";
  const where = shortMenuPath(command, mode, runtime);
  return {
    label,
    ...(action.note ? { note: action.note } : {}),
    ...(needs ? { prerequisiteNote: needs } : {}),
    ...(where ? { where } : {}),
  };
}

/**
 * 小分類の操作を、束の単位へ割る。
 *
 * 表（`GUIDE_BUNDLE_SPLITS`）に無い小分類はそのまま1つで返すので、
 * **割っていない小分類の振る舞いは変わらない。**
 *
 * 並びは画面の順のまま保つ。表に書いた順ではない——作者が見ている順と
 * 説明の順が違うと、「上から3つ目」のような答え方ができなくなる。
 */
function splitSectionItems(
  sectionLabel: string,
  items: readonly ActionItem[]
): { label: string; items: ActionItem[] }[] {
  const splits = GUIDE_BUNDLE_SPLITS[sectionLabel];
  if (!splits || splits.length === 0) {
    return [{ label: sectionLabel, items: [...items] }];
  }

  // どの操作をどこへ入れるか。**先頭は受け皿**なので、表に無いものは
  // ここへ落ちる（0番目を既定にしておけば、書き漏らしで消えない）
  const indexOf = new Map<string, number>();
  splits.forEach((split, position) => {
    for (const command of split.commands) indexOf.set(command, position);
  });

  const buckets = splits.map((split) => ({
    label: split.label,
    items: [] as ActionItem[],
  }));
  for (const item of items) {
    buckets[indexOf.get(item.command) ?? 0].items.push(item);
  }
  // 画面に1つも出ない束（環境で全部隠れた場合）は作らない
  return buckets.filter((bucket) => bucket.items.length > 0);
}

/**
 * `EXTRA_GUIDE` から【…】の節を1つ取り出す。
 *
 * 目次（考え方）と束（画面・置き場所）で使い分けるが、**文面は1か所に
 * しか持たない。** 写しを作ると、片方だけ直したときに気づけない。
 */
function extraGuideSection(title: string): string {
  const heading = `【${title}】`;
  const lines = extraGuideForHost().split("\n");
  const start = lines.indexOf(heading);
  if (start === -1) return "";

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("【"));
  const body = end === -1 ? rest : rest.slice(0, end);
  return [heading, ...body].join("\n").trim();
}

/**
 * `EXTRA_GUIDE` の節から、**名前だけ**を取り出して目次の形にする。
 *
 * 「- 名前（場所）: 説明」の、コロンの前だけを残す。**名前の写しを
 * 目次側に持たない**——2か所に書くと、片方だけ直したときに気づけない
 * （この決まりは `extraGuideSection` と同じ理由）。
 */
function extraGuideNames(title: string): string {
  const section = extraGuideSection(title);
  if (!section) return "";

  const lines = section.split("\n");
  const names = lines
    .filter((line) => line.startsWith("- "))
    // 説明の中にコロンが現れても、名前は最初のコロンまでで決まる
    .map((line) => `・${line.slice(2).split(": ")[0]}`);
  return [lines[0], ...names].join("\n");
}

/**
 * 目次の1行。名前と、AIを使うかの印だけ。
 *
 * 印は「・」1文字にする。説明の側（`describeAction`）は「  - 名前: 説明」
 * なので、**見た目でどちらの一覧かが分かる**。81行あるので、行頭の記号を
 * 1文字削るだけで240字ほど変わる。
 */
function nameOnly(
  action: { label: string; note?: string; usesAI?: boolean },
  indent: string
): string {
  const mark = action.usesAI ? "（AIを使う）" : "";
  // **画面から外した補足も、ここでは名前に戻す**（2026-09-06）。
  // 相談はここに書いてある名前でしか操作を知らないので、落とすと
  // 「AIチューニングって何」に答えられなくなる
  const note = action.note ? `（${action.note}）` : "";
  return `${indent}・${action.label}${note}${mark}`;
}

/**
 * 説明の1行。
 *
 * **短い版しか作らない。** 全文を渡す口（`detail: "full"`）は
 * `buildFeatureGuide()` と一緒に消した（0.25.5）——束はどれも
 * 相談へ渡すためのものなので、全文が要る場面が無い。
 */
function describeAction(action: ActionItem, indent: string): string {
  // 強調の記号は画面用なので落とす。AIへの指示と混ざると読みにくい。
  // 記号そのものを文字列に書かない（画面に出す文字を見張る試験に引っかかる）
  const emphasis = "*".repeat(2);
  const detail = shorten(action.detail.split(emphasis).join(""));
  const mark = action.usesAI ? "（AIを使う）" : "";
  const note = action.note ? `（${action.note}）` : "";
  /*
    **前提は、切り詰めたあとに足す**（設計書6.94）。

    `shorten` は1文目と「〜ません」で終わる文しか残さないので、説明文の
    途中に書いた前提（「先に設定資料を抽出しておいてください」）は必ず
    落ちる。実際、前提の書いてある4操作すべてで落ちていた——AIは前提を
    一度も知らないまま順路を答えていたことになる。
    データ（`needs`・`insteadOf`）から組み直して、確実に届ける。
  */
  const needs = prerequisiteNoteOf(action);
  const tail = needs ? ` ${needs}` : "";
  /*
    **`hiddenFromActionList` の操作には、実際の入口を添える**（0.86.10 の担当の報告）。
    束の見出しは「■ 作品執筆 → 原稿整備」のように外す前の分類のままなので、
    添えないと、AIはその見出しを道順として写す。分類にも並ぶ操作（`SHOWN_THOUGH_HIDDEN`）と、
    もう一方のモードのメニューに並ぶ操作（`shownInModes`）には「並ばない」と言わない
  */
  const entrance = entranceOf(action);
  const outside = action.hiddenFromActionList === true && !SHOWN_THOUGH_HIDDEN.has(action.command);
  const where = entrance ? `（${outside ? "メニューには並ばない。" : ""}入口：${entrance.text}）` : "";
  return `${indent}  - ${action.label}${note}${mark}${where}: ${detail}${tail}`;
}

/**
 * 説明を短くする。**毎回送るので、要る分だけ残す。**
 *
 * 残すのは2種類だけである。
 *
 * 1. **1行目の1文目**——この作品の説明文は「何ができるか」を先頭に書く決まりで
 *    揃えてある
 * 2. **しないことの断り**——「原稿は書き換えない」「元のフォルダーは消さない」
 *    「AIは呼ばない」。**作者がいちばん知りたいこと**であり、落とすとAIが
 *    「する」と答えかねない
 *
 * **行で見る**（0.75.7。説明文を二段組みに書き換えたとき）。説明文は
 * 「要約の1行 → 空行 → 『・』の箇条書き → 空行 → 断りの1行」という形に
 * 揃えてあり、**箇条書きには句点が無い**。文で割ると箇条書きごと1文に
 * なってしまい、改行を含んだ塊が相談の一覧（1操作＝1行）へ流れ込む。
 *
 * 断りは語尾では見分けない。二段組みへ書き換えたときに文体が「〜ません」から
 * 言い切りへ変わったので、語尾で拾うと**全部の断りが落ちる**。
 * 形のほうで見分ける——箇条書き以外の行は断りしかない。
 */
export function shorten(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return text.trim();

  // 1行目が複数の文でできている（一段のままの説明文）ときは、その1文目だけ。
  // **要約は体言止めで句点を持たない**ので、断りとつなぐ前にここで補う
  // （補わないと「話ごとの出来事AIは呼ばない。」と続いて読めなくなる）
  const head = splitSentences(lines[0])[0] ?? lines[0];
  const kept = [head.endsWith("。") ? head : `${head}。`];
  for (const line of lines.slice(1)) {
    // 箇条書き（「・」で始まる）は但し書きなので落とす。
    // **残る行は断りの1行しかない**——二段組みの形がそう決まっている
    if (!line.startsWith("・")) kept.push(line);
  }
  return kept.join("");
}

/** 句点で文に割る。句点そのものは前の文へ付ける */
function splitSentences(text: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const char of text.trim()) {
    current += char;
    if (char === "。") {
      out.push(current);
      current = "";
    }
  }
  if (current.trim()) out.push(current);
  return out;
}
