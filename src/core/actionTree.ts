import { keysForHost } from "./keyLabels";
import {
  AI_GRAY_HINTS,
  AI_GRAY_NEXT_STEPS,
  aiGrayReasonOfCommand,
  type AiGrayReason,
} from "./aiReachability";
import { isWindowsHost } from "./runtime";
import {
  describeBlocked,
  EDITOR_BLOCKED_HINT,
  isCommandAllowed,
  type WorkMode,
} from "./editorMode";
import {
  describeProcessesBlocked,
  isCommandAvailableInRuntime,
  PROCESSES_BLOCKED_HINT,
} from "./processAvailability";
import {
  prerequisiteNote,
  prerequisiteOf,
  type Prerequisite,
  type PrerequisiteAlternative,
} from "./prerequisites";
// 上限の値は**定数から引く**（説明文に書き写すと、変えたときに画面だけ古くなる）
import { MAX_ISSUES_PER_1000_CHARS } from "../prompts/proofread";
// 執筆統計のサイトのタブの言い方（タブの字面と揃える。2026-11-01）
import { READER_SITE_TABS_HINT } from "./readerSiteTabNames";

/**
 * 操作メニュー。
 *
 * コマンドパレットからしか呼べない操作は、名前を知らないと探せないため、
 * 作者は存在に気づけない。かといって右クリックメニューに全部載せると
 * 項目が増えて選びにくくなる。そこで、押せる操作の一覧として独立したビューに出す。
 *
 * **3階層にする（分類 → 小分類 → 操作）。** 操作が34件になり、2階層では
 * 1つの分類に10項目以上が並んでしまう。作者が「何をしたいか」から辿れるよう、
 * 機能の実装単位ではなく**作業の目的**で分ける（設計書6.17）。
 *
 * **木と判断はここ（core）、並びは `mainMenuModel.ts`、画面は `views/mainMenuHtml.ts`**（2026-10-01。残課題 R6）。
 * 相談へ渡す使い方の束（`core/featureGuide.ts`）がこの木から作られるので、
 * 外から呼ぶ相談（MCP）も製品と同じ束を組めるよう、`vscode` の要らない
 * 部分だけを切り出した（設計書6.87.3）。画面側は `views/actionList.ts` から
 * これまでどおり同じ名前で読める（そちらが丸ごと出し直している）。
 */

/** 件数を出す種類。何の件数かで出し分ける */
export type ActionCounter =
  | "pendingUpdates"
  | "staleImeDictionary"
  /** 同一人物とみられる組の数。まとめないと資料が二重になる */
  | "mergeCandidates";

export interface ActionItem {
  kind: "action";
  /** 実行するコマンドID */
  command: string;
  label: string;
  /**
   * 名前のうしろに付いていた括弧の補足（作者の裁定、2026-09-06）。
   *
   * **ビューは幅が狭い。** 「AIチューニング（測って設定を合わせる）」の
   * ように名前へ説明を足すと、途中で切れて肝心の名前のほうが読めない。
   *
   * **消すのではなく、置き場所を変える。** ここへ移した文は、
   * ツールチップと、相談へ送る束（`featureGuide.ts`）の両方に出る。
   * `package.json` の `title` は変えない——コマンドパレットは名前だけで
   * 探す場所なので、そこでは補足が付いていたほうが見つけやすい。
   */
  note?: string;
  /** 一覧で label の右に薄字で出る補足 */
  description?: string;
  /** codicon の名前 */
  icon: string;
  /** 押したときに作品を必要とする操作か */
  requiresWork: boolean;
  /** ホバーで出す説明。何が起きるかを1文で伝える */
  detail: string;
  /**
   * AIを呼ぶ操作か。末尾に「AI」の印を出す。
   *
   * クラウドのAIは実行のたびに課金される。押す前に見分けられないと、
   * 作者は料金の発生する操作を知らずに押すことになる。
   */
  usesAI?: boolean;
  /** 末尾に件数を出す。0件のときは出さない */
  counter?: ActionCounter;
  /**
   * ブラウザ版のVS Codeでだけ出す操作か。
   *
   * **この作品の原則は「消さずに押せなくして理由を出す」である**
   * （`processAvailability.ts`、編集者モード）。ここはその例外にあたる。
   *
   * 押せなくする理由は「この環境では動かない」だが、こちらは逆で、
   * **手元のVS Codeでも動く。ただし出番が無い**。動くものを灰色で並べても
   * 「なぜ押せないのか」を説明できず、メニューが1行ぶん長くなるだけである。
   *
   * **コマンドは登録したままにする。** 手元で必要になったとき
   * （「登録したのに一覧が空」の切り分けなど）は、コマンドパレットから呼べる。
   */
  browserOnly?: boolean;
  /**
   * 対応する Rittoku IME があるパソコンでだけ出す操作か（学習した文字変換の同期。設計書5.5.23）。
   * IME の無い人・前のバージョンの人には、押しても使えない理由しか出せないので並べない
   */
  needsWorkLearning?: boolean;
  /**
   * メニューの分類には並べないが、**実体はここに置いたままにする**操作か
   * （設計書6.56.3）。
   *
   * ただし、`mainMenuModel.ts` の `SHOWN_THOUGH_HIDDEN` に挙げた5つ（校正・メモパネル・
   * AIに相談（大きく開く）・伏線手動追加・伏線状態変更・コピー（投稿サイト用））は、この印が
   * あっても分類に並ぶ（設計書6.124.5）。印は、相談やマニュアルで入口を添える目印として残る。
   *
   * **消してしまうと、写しが生まれる。** 探す欄・マニュアル（`stepMenu.ts`）・相談は、
   * コマンドIDで見出しと説明をこの木から引く。ここから消すと、あちらが自前の見出しを
   * 持つことになり、**2か所を直さないと食い違う**状態へ戻ってしまう。
   *
   * 「消さずに出さない」は、この作品で繰り返し採っている形である
   * （`processAvailability.ts` の「押せなくして理由を出す」、
   * `browserOnly` の「動くが出番が無い」）。
   */
  hiddenFromActionList?: boolean;
  /**
   * メニューに並べるモード（無ければ両方）。
   *
   * **作者と編集者で、同じ用事の入口が違う**ときに使う（作者の判断 2026-11-01）。
   * 作者は「編集部の提案を見る」（受け取って並べる）、編集者は「編集部提案確認」
   * （置いた提案の数を見る）。両方を並べると、作者には同じものが2つに見える。
   * 押せなくして理由を出す（`isCommandAllowed`）のは「その人にはできない操作」で、
   * こちらは「その人には別の入口がある操作」なので出さない。
   */
  shownInModes?: readonly WorkMode[];
  /**
   * いまはほかの入口にまとめた**旧入口**か。値はいまの入口のコマンドID
   * （2026-09-25 深夜の実接続の測定）。
   *
   * 相談へ渡す目次と説明の束（`core/featureGuide.ts`）に**載せない**。
   * `hiddenFromActionList` だけでは目次に名前が残り、AIがその旧名を操作名として
   * 案内した（「ターゲット読者診断」。作者は詳細メニューで探せない）。補足で
   * 「旧入口。いまは〜」と添えても、小さいモデルは名前のほうを写した。
   *
   * 旧名で頼まれたとき（「ターゲット読者診断を実行して」）は、手順書き
   * （`core/procedures.ts`）がいまの入口へ導く。コマンドそのものはパレットに残る。
   */
  supersededBy?: string;
  /**
   * この操作が動くために先に要るもの（設計書6.94／`core/prerequisites.ts`）。
   *
   * **文章ではなくデータで持つ。** 前提はこれまで `detail` の中の一文に
   * しか書かれておらず、117操作のうち4つだけだった。しかも相談へ渡す
   * ときの切り詰めで落ちていたので、AIは前提を知らないまま答えていた。
   *
   * **推測で増やさない。** `detail` に根拠が書いてあるものだけを足す。
   * 当て推量で並べると、実際には動く操作の前で作者の手が止まる。
   */
  needs?: readonly Prerequisite[];
  /**
   * 前提が無くても同じ目的にたどり着ける、代わりの操作。
   *
   * 作者の指示（2026-09-18）「代替で実行できるようにもしてください」。
   * **名前を出すだけで終わらせない**——足りないと分かった場面から、
   * その場で代わりの操作へ移れるようにする。
   */
  insteadOf?: PrerequisiteAlternative;
}

export interface ActionSection {
  kind: "section";
  label: string;
  icon: string;
  items: ActionItem[];
  /**
   * 末尾に件数を出す。0件のときは出さない。
   *
   * **分類と操作の両方に出していても、その間の小分類に出さないと
   * 意味がない。** 分類（資料管理）を開いた作者に見えるのは小分類の
   * 行だけで、そこに印が無いと、どれを開けば件数の元があるのか分からない
   * （実機で発覚、2026-08-14）。
   */
  counter?: ActionCounter;
}

export interface ActionGroup {
  kind: "group";
  label: string;
  icon: string;
  entries: Array<ActionItem | ActionSection>;
  /** 分類を閉じたままでも気づけるよう、中身の件数をここにも出す */
  counter?: ActionCounter;
  /** ホバーで出す説明。分類そのものの但し書きを添えるのに使う */
  tooltip?: string;
  /**
   * 見出しを挟まず、中の1つの操作をそのまま最上位に出すか
   * （作者の指定、2026-09-23「相談パネルを開く」）。
   *
   * **木の形（分類 → 操作）は崩さない。** 相談へ渡す機能の一覧・
   * マニュアル・件数の印は分類を歩いて操作を拾うので、最上位に
   * 素の操作を置く形に変えると、その全部に「分類でないもの」の
   * 扱いを足すことになる。変えるのは画面の出し方だけにする。
   *
   * 中身はちょうど1つの操作であること（`actionList.test.ts` が見る）。
   */
  standalone?: boolean;
}

/**
 * 操作メニューの中身。**この配列が画面の順序そのもの**である。
 *
 * 「AIを使う」ものには usesAI を立てる。文言ではなく印で示すのは、
 * 一覧を眺めたときに料金の発生する操作だけが浮き上がるようにするため。
 */
export const ACTION_TREE: readonly ActionGroup[] = [
  {
    kind: "group",
    label: "執筆データ",
    icon: "graph",
    entries: [
      // **全作品を先頭に置く**（作者の指定、2026-08-16）。
      // 目標（1日・1月）は作品を問わず共有する値なので、達成率はこちらが正しい。
      // 作品ごとの画面を先に出すと、他の作品へ書いた分が入らない数字を
      // 先に見ることになる
      {
        kind: "action",
        command: "novelai.showAllWorksWritingStats",
        label: "全作品執筆統計",
        icon: "graph-scatter",
        requiresWork: true,
        detail:
          "全作品を合わせた執筆量のグラフ\n\n" +
          "・目標（1日・1月）は作品を問わず共有\n\n" +
          "・達成率はこちらが正確",
      },
      {
        kind: "action",
        command: "novelai.showWritingStats",
        label: "執筆統計",
        icon: "graph-line",
        requiresWork: true,
        detail:
          "日次・週次・月次・年次の執筆量のグラフ\n\n" +
          "・目標を決めていれば達成率も\n\n" +
          "・話ごとの文字数一覧（長さの偏り）も同じ画面",
      },
      /*
        **作品目標設定は、執筆統計のすぐ下に置く**（作者の裁定、2026-09-23
        「執筆統計の領域では？」）。締切・あと何字・1日あたり何字は
        執筆量パネルに出るので、決める場所と見る場所を隣に並べる。
        以前は「作品ごとの設定」（一度決めればしばらく変えないもの）に
        しまってあった。
      */
      {
        kind: "action",
        command: "novelai.setWorkGoals",
        label: "作品目標設定",
        icon: "target",
        requiresWork: true,
        detail:
          "作品ごとの目標の設定\n\n" +
          "・1記事あたりの目標文字数（文字数一覧の「長い・短い」の基準に）\n\n" +
          "・応募先の締切日・作品の文字量・日間目標\n\n" +
          "・入れると執筆統計に「あと何日・あと何字・1日あたり何字」\n\n" +
          "・設定の1日・1月の目標は全作品で共有",
      },
      /*
        スケジュール（設計書6.111）。**作品目標設定のすぐ下**——応募先の締切が
        そのまま公募のスケジュールのマイルストーンになるので、決める場所の隣に置く。
      */
      {
        kind: "action",
        command: "novelai.openSchedule",
        label: "スケジュール",
        icon: "calendar",
        requiresWork: true,
        detail:
          "締切・発売日・連載開始から段取りを逆算して並べる\n\n" +
          "・公募・自費出版・出版社・WEB連載。1つの作品にいくつでも\n\n" +
          "・縦が時間、横が作品。作業のある作品だけ並ぶ\n\n" +
          "・間に合わないときは「あと○日足りない」\n\n" +
          "・設定フォルダーに入るので同期で機器間を行き来する",
      },
      {
        kind: "action",
        command: "novelai.showEditHistory",
        label: "編集履歴",
        icon: "history",
        requiresWork: true,
        detail:
          "誰が何を直したかの一覧\n\n" +
          "・作者・編集者・AIの3つに色分け\n\n" +
          "・編集者と一緒に書くときに使う\n\n" +
          "この画面から履歴は変えられない。",
      },
    ],
  },

  {
    kind: "group",
    label: "作品管理",
    icon: "repo",
    entries: [
      // **小分類には入れない。** 置き場（GitHub）でも始め方でもなく、
      // 登録済みの作品そのものを直す操作なので、分類の直下に置く。
      // 右クリック（作品を右クリック →「作品名変更」）と同じ操作
      {
        kind: "action",
        command: "novelai.renameWork",
        label: "作品名変更",
        icon: "edit",
        requiresWork: true,
        detail:
          "作品の呼び名の変更\n\n" +
          "・一覧の表示名と `.aiwriter/config.json` の題\n\n" +
          "・プロットの先頭の見出し\n\n" +
          "・自分で書き換えた見出しは触らない\n\n" +
          "フォルダー名は変えない。",
      },
      // **小分類には入れない**（作品名の変更と同じ理由）。置き場でも始め方でも
      // なく、登録済みの作品そのものの決めごとなので、分類の直下に置く
      {
        kind: "action",
        command: "novelai.setSeries",
        label: "シリーズ連結",
        icon: "link",
        requiresWork: true,
        detail:
          "同じ世界・同じ人物を書いている作品どうしを結ぶ\n\n" +
          "・つなげるのは同じフォルダーに並んでいる作品だけ\n\n" +
          "・借りるのは人物・場所・能力・組織の名前と読み仮名だけ\n\n" +
          "・用語の色分け・ルビ・IME辞書・表記ゆれの材料に足す\n\n" +
          "・抽出で同じ名前が出ても候補として並べるだけ\n\n" +
          "中身は読まず、相手の資料も書き換えない。",
      },
      /*
        **メモ追加は詳細メニューに残す**（作者の裁定、2026-09-23 問7 B）。
        置き場は作品名変更・シリーズ連結の並び——どれも登録済みの作品
        そのものに足す・直す操作で、原稿にも設定資料にも入らない。
        作品一覧の右クリック（作品の行と「メモ」の枝）からも同じものが押せる。
      */
      {
        kind: "action",
        command: "novelai.addWorkMemo",
        label: "メモ追加",
        icon: "note",
        requiresWork: true,
        detail:
          "この作品のためのメモを1つ作る\n\n" +
          "・保存先は `設定/メモ/題名.md`\n\n" +
          "・作品一覧の「メモ」から開ける\n\n" +
          keysForHost("・創作メモ集からは右クリックの「このメモを作品へ移管」で移せる\n\n") +
          "話数・文字数・あらすじ・投稿・校正のどれにも入らない。",
      },
      /*
        **作品の入口を3つに畳む**（設計書6.97.4）。作者の言葉
        （2026-09-19）「メニュー構造も自然とそうなるようにできればよい」。

        以前は「新作開始」「既存作追加」の2つで、始め方（プロット／本文）と
        置き場（フォルダー／GitHub）という**別の軸**が混ざっていた。
        分け直す線は**作者が何をしたいか**である——これから書くのか、
        もう書いてあるものを入れるのか、別の環境から取り寄せるのか。

        **どれも行き先は書庫になる**（6.97.2）。そこは画面では訊かず、
        `features/newWorkHome.ts` が黙って決めて一行で伝える。

        **コマンドIDは変えていない。** 変えると、作者のキーバインド・
        手順書き（`core/procedures.ts`）・相談の案内が一斉にずれる。
      */
      {
        kind: "section",
        label: "新規執筆開始",
        icon: "new-folder",
        items: [
          {
            kind: "action",
            command: "novelai.createWorkWithPlot",
            label: "プロット起点",
            icon: "list-tree",
            requiresWork: false,
            detail:
              "作品フォルダーを作り、設定/plot.md を用意して開く\n\n" +
              "・ログライン・テーマ・世界観・あらすじの見出しつき\n\n" +
              "・これまでの作品と同じフォルダーの中に作る",
          },
          {
            kind: "action",
            command: "novelai.createWorkFromManuscript",
            label: "本文起点",
            icon: "edit",
            requiresWork: false,
            detail:
              "作品フォルダーと第1話のファイルを作って開く\n\n" +
              "・プロットは作らない（あとから「プロット自力作成」で足せる）\n\n" +
              "・これまでの作品と同じフォルダーの中に作る",
          },
        ],
      },
      {
        kind: "section",
        label: "既存原稿登録",
        icon: "folder-opened",
        items: [
          // **書庫の中にある作品は、選ばせずに拾う**（設計書6.97.4）。
          // OSのフォルダー選びを開くと、目的のフォルダーへ辿り着くまでに
          // 何度も潜ることになる（2026-09-19、実機で6回）。別の機械で
          // `git pull` したあとも、ファイルはあるのに登録だけが無い状態になる。
          // **既定の道にしたいので、「フォルダー登録」より上に置く**
          {
            kind: "action",
            command: "novelai.collectUnregisteredWorks",
            label: "未登録作品検索",
            icon: "library",
            requiresWork: false,
            detail:
              "書庫の中の、まだ登録していない作品の一覧\n\n" +
              "・フォルダーを選ぶ画面は開かない\n\n" +
              "・書庫の場所は登録済みの作品から分かる\n\n" +
              "・選んだものだけを登録\n\n" +
              "・下書きのフォルダーは、チェックを外せば登録されない",
          },
          {
            kind: "action",
            command: "novelai.addWork",
            label: "フォルダー登録",
            icon: "folder-opened",
            requiresWork: false,
            detail:
              "すでに原稿があるフォルダーを作品として登録\n\n" +
              "・投稿サイトからダウンロードしたファイルの入ったフォルダーも可\n\n" +
              "・中に作品が並んでいるフォルダー（書庫）ならまとめて登録",
          },
          // **ZIPのまま渡せる道**（設計書6.99）。投稿サイトのバックアップは
          // ZIPで降ってくるので、展開してからフォルダーを選ぶ手間が
          // 「初めて使う人」の最初の壁になっていた
          {
            kind: "action",
            command: "novelai.importWorkFromZip",
            label: "バックアップ取込",
            icon: "file-zip",
            requiresWork: false,
            detail:
              "投稿サイトからダウンロードしたZIPをそのまま作品にする\n\n" +
              "・展開・作品フォルダーの用意・登録までを一度に\n\n" +
              "・作品名は about.txt のタイトルから（次の画面で直せる）\n\n" +
              "・キャッチコピー・紹介文・ジャンル・タグは資料の下書きに",
          },
          // **バックアップ取込の隣に置く**（設計書6.121）。どちらも投稿先に出した原稿を手元へ入れる操作で、
          // 違うのは渡され方だけ（あちらは ZIP、こちらはヘルパーがクリップボードへ置いたもの）。
          // ふだんはヘルパーが合図で呼ぶので、ここは合図を切っているときの入口になる
          {
            kind: "action",
            command: "novelai.importNoteBackup",
            label: "note記事取込",
            note: "バックアップから",
            icon: "note",
            // どの作品に入るかはアカウント名で決まる。無ければ作るかを訊く
            requiresWork: false,
            detail:
              "note に出した記事を手元の原稿にする\n\n" +
              "・統合小説執筆環境ヘルパー（ブラウザ拡張）が note の画面からコピーしたものを、クリップボードから取り込む\n\n" +
              "・記事の本文、記事の一覧、マガジンの並びの3つに対応\n\n" +
              "・note のエクスポート（全記事が入った ZIP）も、ダウンロードフォルダーから選んで取り込める\n\n" +
              "・手元に同じ記事があって中身が違えば、違いを見て選べる\n\n" +
              "・画像は note のアドレスのまま\n\n" +
              "この拡張機能が note へ通信することはない。",
          },
          // **Word で書いてきた作者の入口**（設計書6.85）。以前は .txt の
          // MD化の隣（原稿づくり）に置いていたが、**原稿を外から入れる側**
          // なので既存原稿登録へ移した（作者の裁定 B6、2026-09-23）。
          // 作品の外にある .docx も変換でき、登録前の原稿に使うのがふつうである
          {
            kind: "action",
            command: "novelai.convertDocxToMarkdown",
            label: "Word 原稿変換",
            note: "docx をまとめて変換",
            icon: "file-code",
            // 作品の外にある .docx も変換できる（登録前の原稿がふつう）
            requiresWork: false,
            detail:
              "フォルダーの中の Word 文書（.docx）をまとめて .md に\n\n" +
              "・ルビは {漢字|かんじ}、傍点は {{強調}} として持ち帰る\n\n" +
              "・元の .docx はそのまま残る\n\n" +
              "・同じ名前の .md があれば上書きしない\n\n" +
              "・画像・表・脚注・コメントは入らない（件数は知らせる）\n\n" +
              "・古い形式の .doc は不可。Word で .docx に保存し直す",
          },
        ],
      },
      {
        kind: "section",
        label: "クラウド取得",
        icon: "cloud-download",
        items: [
          {
            kind: "action",
            command: "novelai.addWorkFromGithub",
            label: "GitHubから追加",
            icon: "cloud-download",
            requiresWork: false,
            detail:
              "別の環境で書いている作品をGitHubからダウンロードして登録\n\n" +
              "・新しいPCで続きを書き始めるときに使う\n\n" +
              "・複数の作品が入ったリポジトリならまとめて登録",
          },
          {
            kind: "action",
            command: "novelai.importWorkFromDrive",
            label: "ドライブから追加",
            icon: "cloud",
            requiresWork: false,
            detail:
              "Google ドライブの作品をダウンロードして登録\n\n" +
              "・新しいフォルダーへ保存し、送り先を Google ドライブにする\n\n" +
              "・既にあるフォルダーへはダウンロードしない",
          },
        ],
      },
      {
        kind: "section",
        label: "GitHub作品管理",
        icon: "github",
        items: [
          // **GitHubへ載せる入口を、ここに置く**（設計書5.7.9）。
          // 以前は「拡張機能の設定 → セットアップを開始」の中にあり、
          // 作者が作品管理の下を探して見つけられなかった（2026-08-22）
          {
            kind: "action",
            command: "novelai.setupGithub",
            label: "GitHub初期設定",
            // 補足の「はじめて」は外した。名前の「初期設定」が同じことを言う
            icon: "repo-push",
            requiresWork: true,
            detail:
              "リポジトリの作成から最初の送信までの案内\n\n" +
              "・同じフォルダーに並んでいる作品はまとめて1つのリポジトリへ\n\n" +
              "・この作品だけを分けることもできる\n\n" +
              "新しく作るリポジトリは非公開に固定。",
          },
          // **「送った」と言い切れる口を1つ持つ**（設計書6.15.1。作者の指示、
          // 2026-09-21）。機械を行き来する前に、これだけ押せばよい。
          //
          // **同期の入口はこれ1つ**（作者の判断 2026-11-01）。以前は「全作品同期」
          // 「同期」「分岐合流」「競合解決」も並び、「同期」の中にまた同じ処理
          // （保存してそろえる）があった。押すと今の状態を見て要る段だけを進め、
          // 分岐・競合はその場のボタンで開く（命令そのものは知らせのボタンや
          // 作品一覧の右クリックから呼ばれるので残してある）
          {
            kind: "action",
            command: "novelai.saveAndSync",
            label: "保存・同期",
            icon: "save-all",
            requiresWork: false,
            detail:
              "開いている原稿を保存して、GitHub か Google ドライブと同期する\n\n" +
              "・現在の状態を確認し、記録・受信・送信のうち必要なものだけを行う\n\n" +
              "・同じリポジトリに入っている作品も、まとめて1回の確認で同期する\n\n" +
              "・2台で同じ箇所を書き換えていたら、残す文を選ぶ画面へその場で進む\n\n" +
              "編集者モードでは受信だけ（送信は「校閲終了・返却」）。",
          },
          {
            kind: "action",
            command: "novelai.switchSyncDestination",
            label: "送り先の切り替え",
            icon: "arrow-swap",
            requiresWork: true,
            detail:
              "この作品の同期先（GitHub か Google ドライブ）の切り替え\n\n" +
              "・Google ドライブの作品では、［保存・同期］が「送信 → 受信」になる\n\n" +
              "・未送信の変更・選択していない食い違い・未保存のファイルがあると切り替えない",
          },
          {
            kind: "action",
            command: "novelai.imeWorkLearning",
            label: "学習した文字変換の同期",
            icon: "sync",
            requiresWork: true,
            needsWorkLearning: true,
            detail:
              "学習した文字変換を、ほかのパソコンやスマホと同期する\n\n" +
              "・同期するのは、Rittoku IME が執筆中に学習した変換\n\n" +
              "・あなただけが閲覧できる非公開の GitHub の作品に限り、原稿と一緒に記録する\n\n" +
              "・同期の開始と停止は、このパソコンごと\n\n" +
              "・GitHub の記録の削除も、ここから",
          },
          {
            kind: "action",
            command: "novelai.googleDriveSetup",
            label: "Google接続設定",
            icon: "cloud",
            requiresWork: false,
            detail:
              "Google ドライブとつなぐクライアントを入れて、ログインする\n\n" +
              "・Google Cloud で作ったデスクトップ アプリのクライアント\n\n" +
              "・ダウンロードした JSON のファイルを読み込むか、クライアント ID を入れる",
          },
          {
            kind: "action",
            command: "novelai.googleDriveLogout",
            label: "Googleログアウト",
            icon: "sign-out",
            requiresWork: false,
            detail: "このパソコンに保存した Google のログイン情報を削除する\n\n・ドライブに保存した作品は削除しない",
          },
          {
            kind: "action",
            command: "novelai.gitRestore",
            label: "復元",
            icon: "history",
            requiresWork: true,
            detail:
              "GitHubに送った記録から、原稿を以前の状態へ戻す\n\n" +
              "・戻す前に今の内容を退避するため、やり直せる",
          },
        ],
      },
      /*
        **編集部と組むときの操作を、ここへ1つに集める**（作者の裁定、
        2026-09-23 問4 A）。

        以前は、引き渡し（編集部共有・編集部提案取込）がここに、
        校閲ロックと提案の確認が「校正・校閲」のいちばん下に分かれていた
        （作者の指示、2026-08-22）。作者／編集者の切り替えは詳細メニューに
        出していなかった（2026-08-31）。**3か所に散っていると、編集部と
        組む日にどこを開けばよいか分からない。** 簡単ステップメニューの
        「6. 編集部校正・校閲」と同じ仲間で1つにする。

        並びは作業の順：自分の側を編集者にするか決める → 渡す → 札を掛ける
        → 提案を取り寄せる → 1件ずつ決める。
      */
      {
        kind: "section",
        label: "編集者連携",
        icon: "organization",
        items: [
          {
            kind: "action",
            command: "novelai.switchMode",
            label: "作者／編集者切替",
            icon: "person",
            requiresWork: false,
            // **詳細メニューにまた出す**（作者の裁定、2026-09-23 問4 A）。
            // 2026-08-31 に外して設定管理の `novelai.mode` へ寄せたが、
            // 編集部と組む操作をこの小分類へ集めたので、その先頭に置く。
            // 設定管理からも今までどおり切り替えられる
            detail:
              "この環境を「編集者」として使う状態への切り替え\n\n" +
              "・編集者は本文の校正・校閲だけを行える\n\n" +
              "・編集者の方と一緒に書くときに使う\n\n" +
              "・いつでも作者へ戻せる\n\n" +
              "編集者モードでは、本文を書き換えず提案として置く。",
          },
          {
            kind: "action",
            command: "novelai.shareWithEditor",
            label: "編集者へ受け渡し",
            icon: "repo-push",
            requiresWork: true,
            detail:
              "この作品だけの非公開リポジトリを作って送り、編集者を招待する\n\n" +
              "・リポジトリの場所と名前は自動。初回だけ編集者の GitHub 名を訊く\n\n" +
              "・送るのは本文と設定資料\n\n" +
              "・ほかの作品は渡らない\n\n" +
              "編集者が書けるのは提案だけ。本文は書き換わらない。",
          },
          {
            kind: "action",
            command: "novelai.joinAsEditor",
            label: "編集者として参加",
            icon: "organization",
            requiresWork: false,
            detail:
              "作者から届いたリンクを貼って、編集者として参加する\n\n" +
              "・招待の受諾・ダウンロード・登録まで1回で済む\n\n" +
              "・続けて、この環境を編集者モードにする\n\n" +
              "編集者モードでは本文を書き換えず、提案として置く。",
          },
          // **以前は「校正・校閲」のいちばん下に置いていた**（作者の指示、
          // 2026-08-22）。作者が1人で回す検知と、相手のいる作業を分けるため
          // だった。2026-09-23 の裁定（問4 A）で、その指定をこの小分類への
          // 集約に置き換えた——相手のいる作業だけの並びなので、分ける目的は
          // こちらのほうがよく果たせる。
          //
          // **作者の画面には出さない**（作者の判断 2026-11-01）。作者の環境に
          // 編集者だけの操作が並ぶと、押しても使えないものが混じる。編集者が
          // 外し忘れた印を作者が外すのは「編集者連携を解除」から（設計書5.6.1.2）。
          // コマンドパレットからは今までどおり呼べる
          {
            kind: "action",
            command: "novelai.toggleReviewLock",
            label: "校閲開始／終了",
            icon: "lock",
            requiresWork: true,
            shownInModes: ["editor"],
            detail:
              "開いているファイルを「校閲中」にする\n\n" +
              "・作者が直そうとすると、誰がいつから見ているかが出る\n\n" +
              "・ファイル単位。他の話は今までどおり書ける\n\n" +
              "・終わったら、もう一度選んで解除する\n\n" +
              keysForHost("修正は、検知の［適用］か、本文を選んで右クリックの「修正提案」で提案として置く。"),
          },
          // 校閲中に、編集部が自分の言葉で直しと意見を置く（作者の決定 2026-11-01）。
          // 右クリックにしか無いと見つからないので、札を掛ける操作の隣にも出す。
          // 作者モードでは押したときに理由を出す（`proposeEditFromCommand`）
          {
            kind: "action",
            command: "novelai.proposeEditByHand",
            label: "修正提案",
            icon: "edit",
            requiresWork: true,
            shownInModes: ["editor"],
            detail:
              "本文で選んだ所に、修正案と理由を提案として置く\n\n" +
              "・先に本文で修正したい所を選んでから押す\n\n" +
              "・修正案を空にすると、意見だけを送れる\n\n" +
              keysForHost("・右クリックからも出せる\n\n") +
              "編集者モードで使う。本文は書き換わらない。",
          },
          {
            kind: "action",
            command: "novelai.finishReviewAndReturn",
            label: "校閲終了・返却",
            icon: "check-all",
            requiresWork: true,
            shownInModes: ["editor"],
            detail:
              "校閲中にしているファイルのロックを外し、提案を作者へ返す\n\n" +
              "・送るのは提案・ロック・編集履歴だけ\n\n" +
              "・本文に未記録の変更があれば、送らずに止める\n\n" +
              "編集者モードで使う。",
          },
          /*
            **取込と確認を1つにした**（作者の判断 2026-11-01「1つにまとめる」）。
            自動の同期で先に受け取られていると、取込は「すべて取り込み済み」で終わり、
            提案がどこにあるのか分からなかった。旧「編集部提案取込」
            （`novelai.collectEditorProposals`）はここへ回すだけにして、木から外した
          */
          {
            kind: "action",
            command: "novelai.viewEditorProposals",
            label: "編集者の提案一覧",
            icon: "inbox",
            requiresWork: true,
            shownInModes: ["author"],
            detail:
              // 並べる先は校正・メモパネル（作者の指示 2026-11-08「編集からの提案も校正メモに
              // うつしてください」。それまでは提案パネル）
              "編集者の提案を GitHub から受信して、未決の分を校正・メモパネルへ並べる\n\n" +
              "・新しく届いた分が無くても、まだ決めていない提案があれば並べる\n\n" +
              "・受信できなかったときも、手元にある分を並べる\n\n" +
              "・採るか見送るかは1件ずつ作者が決める（意見は［読んだ］）\n\n" +
              "本文には触らない。",
          },
          {
            kind: "action",
            command: "novelai.revokeEditorAccess",
            label: "編集者連携を解除",
            icon: "debug-disconnect",
            requiresWork: true,
            detail:
              "編集者と決裂したときに、作者の側から連携を解く\n\n" +
              "・校閲中の印を外す\n\n" +
              "・GitHub で編集者の書き込みの権利を外す\n\n" +
              "作者モードで使う。",
          },
          /*
            解除の終わりに訊くのに加え、あとから消す入口（作者の決定 2026-11-07。設計書5.7.5.4）。
            決めていない提案・校閲中の印・解除前なら消さずに理由を出す
          */
          {
            kind: "action",
            command: "novelai.deleteEditingRepository",
            // メニューの幅（全角9字）に収めるため「編集用」を外した。小分類「編集者連携」の中に
            // あるので、作品の書庫のリポジトリとは取り違えない見込み（作者の○ 2026-11-30）。
            // 確認の窓では「編集用のリポジトリ（owner/repo）」と名前まで書く
            label: "リポジトリ削除",
            note: "編集用",
            icon: "trash",
            requiresWork: true,
            shownInModes: ["author"],
            detail:
              "編集者との連携を解除したあとに、GitHub の編集用リポジトリを消す\n\n" +
              "・消すと元に戻せない\n\n" +
              "・作品の原稿・設定資料と、このパソコンの編集用フォルダーは消さない\n\n" +
              "・決めていない提案や校閲中の印が残っていれば、消さずに理由を出す",
          },
          {
            kind: "action",
            command: "novelai.reviewProposals",
            label: "編集者提案確認",
            icon: "inbox",
            requiresWork: true,
            // 作者は上の「編集部の提案を見る」から入る（作者の判断 2026-11-01）。
            // 編集者の環境では、置いた提案の数を見る入口として今までどおり出す
            shownInModes: ["editor"],
            detail:
              "編集者が出した直しの提案を1件ずつ確認\n\n" +
              "・採るか見送るかを決める\n\n" +
              "・本文に入るのは採ると決めたものだけ\n\n" +
              "編集者は本文を書き換えない。",
          },
        ],
      },
      {
        /*
          **一度決めれば、しばらく変えないもの**をここへ集める（設計書6.56）。

          作者の指摘「表に出ている状態のものが多くあります。たくさんあり
          すぎて目が滑ります」（2026-08-31）。これらは執筆のたびに押すもの
          ではないのに、毎日使う操作と同じ高さに並んでいた。

          **作品ごとの決めごとなので、作品管理へ移した**（作者の裁定、
          2026-09-23）。以前は「拡張機能の設定」の中にあり、拡張機能全体の
          設定（設定管理・AI）と作品ごとの決めごとが同じ束に混ざっていた。
          作品目標設定だけは執筆データへ移した（見る場所の隣に置く）。
        */
        kind: "section",
        label: "作品別設定",
        icon: "settings-gear",
        items: [
          {
            kind: "action",
            command: "novelai.setPlotBasics",
            label: "形式・ジャンル",
            icon: "tag",
            requiresWork: true,
            detail:
              "短編・短編集・長編・大長編・SNS記事・創作メモ集とジャンルの選択\n\n" +
              "・選んだ内容はプロットへ書く\n\n" +
              "・ジャンルにはどこの投稿先のものかを添える\n\n" +
              "・なろう20・カクヨム12・アルファポリス16・ネオページ59\n\n" +
              "・投稿先は複数選べる\n\n" +
              "プロットの他の部分には触らない。",
          },
          {
            kind: "action",
            command: "novelai.setWorkKind",
            // 形式（長さ）の隣に置く。**形式とは別の軸**（設計書6.109）
            label: "作品の種類",
            note: "小説・台本など",
            icon: "symbol-class",
            requiresWork: true,
            detail:
              "小説・台本（脚本・シナリオ）・漫画の原作・エッセイ・歌詞の選択\n\n" +
              "・変わるのは新しい話の雛形・字数の目安・原稿エディタとPDFの組み方\n\n" +
              "・台本は400字詰めの枚数と分数の目安が出て、縦書きで開く\n\n" +
              "本文は書き換えない。",
          },
          /*
            **メモ（付箋）の印**（設計書6.40.8。作者の決定 2026-11-14 夜）。作品ごとの決めごと
            なので、種類の隣に置く。VS Code の設定画面では作品を選べないため、ここが入口になる
          */
          {
            kind: "action",
            command: "novelai.setMemoMarkers",
            label: "メモの印",
            note: "//・%% など",
            icon: "note",
            requiresWork: true,
            detail:
              "行の頭に書くとメモ（付箋）になる印を、作品ごとに選ぶ\n\n" +
              "・// と ／／（既定）・\\\\ と ＼＼・￥￥・%% と ％％・<!-- ～ -->\n\n" +
              "・複数を同時に選べる\n\n" +
              "・新しくオンにする印で始まる行があれば、件数と場所を見せてから切り替える\n\n" +
              "本文は書き換えない。",
          },
          {
            kind: "action",
            command: "novelai.manageCustomFields",
            // **名前は「設定資料」、中身はいまは人物だけ**（作者の裁定、
            // 2026-09-23 問11 B）。場所・組織などへ広げるのは別の作業
            label: "設定資料項目追加",
            icon: "list-selection",
            requiresWork: true,
            detail:
              "人物設定に、作品に必要な項目を足す\n\n" +
              "・いまは人物だけ（場所・組織などには足せない）\n\n" +
              "・「誕生日」「身長」など\n\n" +
              "・足した項目は全員の設定資料に並ぶ\n\n" +
              "外しても入力済みの内容は消えない。",
          },
          {
            kind: "action",
            command: "novelai.configureAnnouncement",
            label: "SNS告知設定",
            note: "ハッシュタグ・URL",
            icon: "gear",
            requiresWork: true,
            detail:
              "更新告知に付けるハッシュタグと作品ページのURL\n\n" +
              "・作品ごとに記録する（告知のたびに入れ直さない）",
          },
          /*
            **「執筆データ」から移した**（0.66.2。作者の実機確認、2026-09-16
            「どこに表示されるかわからなかった」）。執筆統計や年表と並んでいて、
            **安全の設定を探している人の目には入らなかった。**

            **許可は作品ごとに決めるもの**なので、ここが置き場所として正しい。
          */
          {
            kind: "action",
            command: "novelai.toggleExternalAccess",
            label: "外部AI許可／取消",
            icon: "shield",
            requiresWork: true,
            note: "MCPサーバー経由",
            detail:
              "外部のAIにこの作品を読ませるかの設定\n\n" +
              "・相手は Claude Code など\n\n" +
              "・既定は拒否。許可するまで、外部のAIは1文字も読み取れない\n\n" +
              "・許可は接続元ごと・機能ごと。使おうとしたときに画面で訊く\n\n" +
              "・いま許可しているものを見て取り消せる\n\n" +
              "・読まれた記録は「編集履歴」で確認",
          },
          /*
            **許可の隣に置く**（設計書6.87.15 柱5）。指示書を置くことと、
            外から読ませてよいと決めることは**別々**で、どちらも作品ごとに
            決める。並べておかないと、指示書を置いただけで「読めるように
            なった」と読まれる。
          */
          {
            kind: "action",
            command: "novelai.writeAiInstructions",
            label: "外部AI指示書設置",
            icon: "book",
            requiresWork: true,
            note: "Claude Code・Codex・Gemini CLI ほか",
            detail:
              "外部のAI向けの決まりを書いた指示書を作品フォルダーへ置く\n\n" +
              "・相手は複数選べる（中身は同じ。置き先と頭の数行だけが違う）\n\n" +
              "・MCPサーバーの登録（`.mcp.json` など）も一緒に書く\n\n" +
              "・既にあるファイルは、退避を訊いてから置き換える\n\n" +
              "・読ませるかは「外部AI許可／取消」で決める\n\n" +
              "置いただけでは、外部AIはまだ1文字も読み取れない。",
          },
          /*
            **外部AIの2つの隣に置く**（設計書6.87.18）。こちらは作品を選ばない
            ——登録は Claude Code のユーザー全体へ入る。
          */
          {
            kind: "action",
            command: "novelai.connectClaudeCode",
            // 14字まで（ビューが狭い）。「とつなぐ」は補足と説明で言う
            label: "Claude Code接続",
            icon: "plug",
            requiresWork: false,
            usesAI: false,
            note: "会話でセットアップ",
            detail:
              "Claude Code にこの拡張機能の MCP サーバーを登録する\n\n" +
              "・実行する前に、何をどこへ書くかを表示して確認する\n\n" +
              "・接続したら、Claude Code のチャットで「/」から「novel-ai-assistant:setup」を選ぶと、" +
              "会話しながら最初の作品までセットアップできる\n\n" +
              "・作品を作る・入れるのは拡張機能で、どの段もいつもの確認が出る\n\n" +
              "・作品を読ませるかは「外部AI許可／取消」で別に決める",
          },
        ],
      },
    ],
  },

  /*
    **「執筆支援」を工程で割った**（作者の裁定、2026-09-24 B10②）。
    束の名前は簡単ステップメニューの段の名前（番号を除く）にそろえる：
    新作構想 → 作品執筆 → 自己校正 → 投稿脱稿 → 電子出版等。
    **2つのメニューが同じ地図になる**——ステップで覚えた段の名前を、
    詳細メニューでもそのまま探せる。

    以前は「執筆支援」1つの束に46項目が並び、中の半分はAIを使わない
    操作だった（投稿・ルビ・改行コードなど）。AIの印は操作ごとに付く。
  */
  {
    kind: "group",
    label: "新作構想",
    icon: "list-tree",
    entries: [
      /*
        **束の先頭に置く**（作者の指示、2026-09-19「初心者が初めて使う
        ところを魅せたい」）。

        どの工程の束にも収まらない。この操作は資料の抽出（資料管理）・
        あらすじ・プロット・広報支援・校正・校閲を**またいで**走らせる。
        登録したばかりの作品を前にした人が次に開くのは、登録（作品管理）の
        次の工程であるこの束なので、AI支援の入口としてここへ出す。
      */
      {
        kind: "action",
        command: "novelai.finishNewWork",
        label: "支援機能全工程実行",
        icon: "rocket",
        requiresWork: true,
        usesAI: true,
        /*
          **`needs` は付けない。** 前提（設定資料・あらすじ・プロット）は、
          この操作自身が順に作っていく。関門を立てると、作りに行く操作の
          前で「先に作ってください」と止められることになる。
        */
        detail:
          "AIでできることを順に全部実行\n\n" +
          "・設定資料の抽出・各話あらすじ・プロットの逆算\n\n" +
          "・紹介文・キャッチコピー・校正一式・章立ての提案\n\n" +
          "・既にあるもの（設定資料・あらすじ・プロット）の段は飛ばす\n\n" +
          "・実行する段と送る量は始める前に1回だけ確認\n\n" +
          "・終わったら結果を1枚の文書にまとめて開く\n\n" +
          "・途中で中止すると残りは実行しない\n\n" +
          "本文は1文字も書き換えない（指摘は校正・メモパネルへ）。",
      },
      /*
        **プロットの操作をこの束にまとめる**（作者の裁定、2026-09-23）。
        作品全体のプロットも1話ぶんのプロットも、**書く前に筋を決める**
        という同じ場面で使う（簡単ステップメニューでは単話プロット作成を
        「3. 作品執筆」の執筆の場に置いている。書きながら次の話を決める
        入口として）。
      */
      {
        kind: "action",
        command: "novelai.createPlot",
        label: "プロット自力作成",
        icon: "list-tree",
        requiresWork: true,
        detail:
          "設定/plot.md を開く\n\n" +
          "・無ければ書き出しを用意して作る\n\n" +
          "・見出しも順番も自由（決まった欄を埋める形ではない）\n\n" +
          "・書きかけがあれば、そのまま開くだけ",
      },
      // **プロットを書く場（設計書6.4.8）。** 「つくる」の次に置く——
      // 作ったプロットを育てるときは、たいていこちらから入る
      {
        kind: "action",
        command: "novelai.openPlotMode",
        label: "プロットモード",
        icon: "book",
        requiresWork: true,
        detail:
          "左に 設定/plot.md、右に作業パネル\n\n" +
          "・節の目次（押すとその行へ移る）\n\n" +
          "・まだ立てていない見出しの候補\n\n" +
          "・話の並び（単話プロットの有無・文字数・章名・あらすじの冒頭）\n\n" +
          "・書くのは左のエディタ",
      },
      {
        kind: "action",
        command: "novelai.plotInterview",
        label: "対話式プロット作成",
        icon: "comment-discussion",
        requiresWork: true,
        usesAI: true,
        detail:
          "始め方を選ぶと、AIが次に決める1点を尋ねる\n\n" +
          "・始め方は5つ：着想から掘る・場面から広げる・結末から逆算する・型に当てはめる・項目を順に埋める\n\n" +
          "・問いごとに、着想に沿った候補が3〜4つ出る。選んでも自分で書いてもよい\n\n" +
          "・「ここまでをプロットに書く」を押したときだけプロットへ書く\n\n" +
          "候補を出すのはAI、決めるのは作者。",
      },
      {
        kind: "action",
        command: "novelai.generatePlot",
        label: "プロット逆算",
        icon: "sparkle",
        requiresWork: true,
        usesAI: true,
        // 前提は説明文の最後の一文（「各話あらすじを材料にするため…」）が
        // 根拠。文はそのまま残す——画面のホバーで読めるほうが親切である。
        // 中身は `core/prerequisites.ts` の表（外部AIの口と共用する）
        ...prerequisiteOf("novelai.generatePlot"),
        detail:
          "本文からログライン・テーマ・世界観・あらすじを組み直す\n\n" +
          "・空の項目だけ埋める\n\n" +
          "・書かれている項目は置き換えるかを選べる\n\n" +
          "・材料は各話あらすじ。先にあらすじを作っておく\n\n" +
          "作者が既に書いた項目を、確認せずに書き換えない。",
      },
      {
        kind: "action",
        command: "novelai.createEpisodePlot",
        label: "単話プロット作成",
        icon: "checklist",
        requiresWork: true,
        detail:
          "その話の「視点・目標・展開」を書く雛形\n\n" +
          "・保存先は 設定/episode-plots/第N話.md\n\n" +
          "・既にあるものは上書きせず、そのまま開く\n\n" +
          "筋書きはAIに作らせない。書くのは作者。",
      },
      /*
        **名付けの段階で使う**（設計書6.37.5。簡単ステップメニューの
        「2. 新作構想」と同じ置き場）。響きの重なりは、増えてから直すより、
        付けるときに気づくほうが安い。

        人物名の3つ（点検 → 変更 → 資料反映）は使う順に並べたまま
        （作者の裁定、2026-09-23 問6 A）、あとの2つは画面から外した
        （2026-09-24 B10①）。以前は資料管理の「人物名」の小分類だった。
      */
      {
        kind: "action",
        command: "novelai.checkNames",
        label: "名前点検",
        icon: "symbol-key",
        requiresWork: true,
        // 判定そのものはAIを使わない。画面の中の「候補を出す」だけがAI
        detail:
          "響きの重なっている名前の洗い出し\n\n" +
          "・「ミナ」と「ミナモト」、「アリア」と「アリサ」など\n\n" +
          "・判定は読みと表記の規則だけ\n\n" +
          "・人物ごとの登場箇所を見て、その行へ飛べる\n\n" +
          "・AIを使うのは画面の中の「候補を出す」だけ",
      },
      {
        kind: "action",
        command: "novelai.renameCharacter",
        label: "人物名変更",
        icon: "replace-all",
        // **詳細メニューには出さない**（作者の裁定、2026-09-24 B10①）。
        // 名前点検の画面の「付け替える」から入る操作である。
        // コマンドパレットからも呼べる
        hiddenFromActionList: true,
        requiresWork: true,
        detail:
          "登場人物の名前を、姓・名・別名までまとめて付け替え\n\n" +
          "・対応表を確認してから実行\n\n" +
          "・本文の置き換えは提案パネルへ（1件ずつも、まとめても）\n\n" +
          "押しただけでは本文は変わらない。",
      },
      {
        kind: "action",
        command: "novelai.applyRenameToRecords",
        label: "人物名変更の資料反映",
        icon: "references",
        // **詳細メニューには出さない**（作者の裁定、2026-09-24 B10①）。
        // 人物名変更が済んだときの知らせのボタンから入る（`nameRename.ts`）。
        // コマンドパレットからも呼べる
        hiddenFromActionList: true,
        requiresWork: true,
        detail:
          "直前の付け替えを設定資料・プロット・あらすじ・伏線の記録にも\n\n" +
          "・本文の適用が終わってから実行\n\n" +
          "作者メモと資料用の補足には触らない。",
      },
    ],
  },

  {
    kind: "group",
    label: "作品執筆",
    icon: "edit",
    entries: [
      /*
        **相談と、助言の出発点を決める診断をまとめる**（作者の裁定、
        2026-09-23 問3 A）。

        作家タイプ診断は、以前はヘルプの先頭にあった（はじめて開いた人の
        入口。設計書6.90）。**診断の答えが助言の出発点になる**ので、相談の
        隣へ移した。はじめての人への案内はヘルプの「使い方」の説明に残す。

        **助言方針と、あなた自身の読者タイプは画面から外す**（作者の裁定、
        2026-09-23）。作家タイプ診断を押すと「書き方／助言の受け方／
        読者としての好み／全部」から選べるので、入口を1つにした。
        コマンドは残す——コマンドパレットと相談の中から今までどおり呼べる。
      */
      {
        kind: "section",
        label: "相談・助言",
        icon: "comment-discussion",
        items: [
          /*
            **診断の入口はここ1つ**（作者の裁定、2026-09-23）。押すと
            「書き方（5問）／助言の受け方（9問）／読者としての好み（9問）／
            全部やる」から選ぶ（`features/writerDiagnosis.ts`）。
            はじめて開いた人が知りたい「自分は何から始めればよいか」
            （設計書6.90）は、書き方の5問のあとの案内が答える。
          */
          {
            kind: "action",
            command: "novelai.runWriterDiagnosis",
            label: "作家タイプ診断",
            note: "はじめの案内",
            icon: "compass",
            requiresWork: false,
            detail:
              // **数を約束しない**（0.52.3。数は選ぶ画面で事実として出す）
              "いくつか答えると、書き方に合わせて次にすることを案内\n\n" +
              "・押すと「書き方／助言の受け方／読者としての好み／全部」から選ぶ\n\n" +
              "・助言の受け方は、相談でのAIの言い方の出発点になる\n\n" +
              "・似た1問は答えを共有する（もう片方では選んだ状態で出る）\n\n" +
              "AIは呼ばない。",
          },
          // 「横のパネルへ移動」の項目はここにも「…」メニューにも**置かない**
          // （作者の指定、2026-09-03「使い道がありません」。0.29.8で足したものの
          // 取り消し）。横の細いパネル（novelai.openChat）は、本文の右クリックと、
          // メニューの「AIに相談」から開く
          //
          // 相談の助言方針（設計書6.86）。**画面からは外した**（作者の裁定、
          // 2026-09-23）——作家タイプ診断の「助言の受け方（9問）」が同じ9問を
          // 聞く。コマンドは残し、コマンドパレットと相談の中から今までどおり呼べる
          {
            kind: "action",
            command: "novelai.setAdvicePolicy",
            label: "助言方針",
            note: "診断",
            icon: "person",
            hiddenFromActionList: true,
            requiresWork: true,
            // 質問に答えるだけ。AIは呼ばない（会話ログからの推定はしない）
            usesAI: false,
            detail:
              "9つの質問で決める、AIの助言の入り方\n\n" +
              "・読者志向・自分志向・嗜好志向の3つを測る\n\n" +
              "・11のタイプのどれかに決まる\n\n" +
              "・決めるのは出発点。あとは相談での発言から推定で動く\n\n" +
              "・いつでもやり直せる。消せば素の状態\n\n" +
              "答えは作者の手元にだけ残る。GitHubには送らない。",
          },
          // 作者自身の読者タイプ（設計書6.101）。**助言方針の隣に置く**——
          // どちらも作者ごとの答えで、AIを呼ばず、単独では何も書き換えない。
          // 作品ごとの「ターゲット読者診断」とは別物なので、並べない。
          // **画面からは外した**（助言方針と同じ理由。作家タイプ診断の
          // 「読者としての好み（9問）」が同じ9問を聞く）
          {
            kind: "action",
            command: "novelai.setAuthorReaderType",
            label: "あなた自身の読者タイプ",
            note: "診断",
            icon: "book",
            hiddenFromActionList: true,
            requiresWork: true,
            // 質問に答えるだけ。AIは呼ばない
            usesAI: false,
            detail:
              "9つの質問で測る、あなた自身が読者として求めるもの\n\n" +
              "・作品の宛先ではなく、あなたが読むときの話\n\n" +
              "・その作品のターゲット読者との違いが出る\n\n" +
              "・上下はない。効く相手が違うだけ\n\n" +
              "・いつでもやり直せる。消せる\n\n" +
              "答えは作者の手元にだけ残る。作品にもGitHubにも入らない。",
          },
          /*
            **相談パネルを開くは、相談・助言のいちばん下**（作者の指定、2026-09-23。
            いったんメニューのいちばん下に単独で置いたが、相談の束の中へ）
          */
          {
            kind: "action",
            command: "novelai.openChat",
            // 名前は「AIに相談」（本文の右クリックと同じ）。大きく開くほうは名前で分ける
            // （作者の判断 2026-11-14。副ラベルでは見分けない）
            label: "AIに相談",
            icon: "comment-discussion",
            // 開くだけで作品は要らない（作品を選ぶのは相談の中）
            requiresWork: false,
            // 「AIに相談（大きく開く）」と同じ扱い。開いた先の相談でAIを呼び、
            // クラウドのAIなら料金が出るので、押す前に見分けられるようにする
            usesAI: true,
            detail:
              "左の「AIに相談」パネルを開く\n\n" +
              "・開いている本文について、横で相談する\n\n" +
              keysForHost("・範囲を選んでから本文の右クリックでも開ける\n\n") +
              "・本文の領域に大きく開くのはパネルの「メインに表示」\n\n" +
              "原稿は書き換えない。",
          },
          // **大きく開くほうは、横に開くほうの後ろに置く**（作者の判断 2026-11-02 で
          // 名前が同じ「AIに相談」になった）。ラベルで頼まれたとき（MCP の guide.spotlight・
          // 相談の答えの中の名前）は先に並ぶ項目へ解けるので、作者に見えているほうが光る
          {
            kind: "action",
            command: "novelai.openChatPanel",
            // **見出しと中身を合わせる**（作者の報告、2026-08-31）。
            // 「AIに相談する」とだけ書いてあったので、押すと本文の領域に
            // 大きく開くことが読めなかった——`package.json` のコマンド名は
            // はじめから「AIに相談する（大きく開く）」で、こちらだけがずれていた。
            // **開き方は名前で言う**（作者の判断 2026-11-14。2026-11-02 に同じ名前へ
            // そろえて副ラベルで分けたが、副ラベルは置かない決まりになった）。
            // `package.json` の title「AIに相談（大きく開く）」と同じ
            label: "AIに相談（大きく開く）",
            icon: "comment-discussion",
            // 近い入口は横のパネルの「メインに表示」ボタン（作者の指定、2026-09-03）。
            // メニューの分類にも並ぶ（`SHOWN_THOUGH_HIDDEN`。設計書6.124.5）
            hiddenFromActionList: true,
            // 作品のファイルを開いていないと材料が無く、
            // 「作品のファイルを開いてください」としか答えられない
            requiresWork: true,
            usesAI: true,
            detail:
              "開いているファイルについてAIに相談（本文の領域に大きく開く）\n\n" +
              "・本文・プロット・設定資料のどれでも\n\n" +
              "・返事に付く選択肢を押して次へ\n\n" +
              "・誤字脱字の検知、資料の抽出もその場から\n\n" +
              "・会話はMarkdownのメモに保存\n\n" +
              "・プロット／紹介文／各話あらすじは、確認して押すと書き込み\n\n" +
              keysForHost("・横の小さいパネルは本文の右クリックから\n\n") +
              "原稿は書き換えない。",
          },
        ],
      },
      /*
        **「その他支援」を2つに割った**（0.33.8、設計書6.17）。

        きっかけは相談へ渡す説明の束である。小分類ひとまとまりがそのまま
        1つの束になるので（`core/featureGuide.ts`）、20項目まで育った
        「その他支援」は1,499字——上限1,500の**1字下**だった。次の1操作で
        落ちる状態で、そこで上限を上げれば「送る量が機能数に比例する」
        行き止まり（設計書6.27）へ戻る。**上限ではなく小分類を割った。**

        **線は、作者が押す場面で引いた。** 原稿を書き、整えている最中に
        押す操作（ここ）と、書き上がったものを外へ出す操作（下の
        「投稿・出力」）は、同じ日でも違う時間に押す。

        **名前は「原稿整備」、置き場は校正・校閲の上**（作者の裁定、
        2026-09-23）。書きながら整える操作なので、見直す操作より前に来る。
        **原稿エディターにもある操作は画面から外した**（問5 A。シーンメモ
        一覧・原稿読み上げ・口述文整形・縦書き表示・ルビ付与・傍点付与）。
        エディターの上のバー・右クリック・コマンドパレットからは今までどおり
        使え、木にも残してある（簡単ステップメニューが見出しを引くため）。
      */
      {
        kind: "section",
        label: "原稿整備",
        icon: "edit",
        items: [
          // **書き始めの操作を先頭に置く**（設計書6.36.4）。資料生成や
          // 新作開始の並びではない——**今日の続きを書き始めるとき**に通る。
          // 単話プロット作成は2026-09-23に「プロット」の小分類へ移した
          {
            kind: "action",
            command: "novelai.resumeWriting",
            label: "再開用資料",
            icon: "debug-continue",
            requiresWork: true,
            detail:
              "前回どこまで書いたかを1枚にまとめて開く\n\n" +
              "・前話までのあらすじ・未回収の伏線・単話プロット\n\n" +
              "・押した瞬間に出る\n\n" +
              "AIは呼ばない。原稿は書き換えない。",
          },
          // **構成を組み立てる操作なので、書き始めの並びに置く**（設計書6.66.4）。
          // 原稿の誤りを探す「校正・校閲」でも、読者に見せる文章を作る
          // 「広報支援」でもなく、作者が作品の形を決めるための操作である
          {
            kind: "action",
            command: "novelai.proposeChapters",
            label: "章立て提案",
            icon: "list-tree",
            requiresWork: true,
            usesAI: true,
            detail:
              "どこで章に区切るかと、その章の名前の案\n\n" +
              "・材料は話のサブタイトルと各話あらすじ\n\n" +
              "・案は提案パネルへ。承認した章だけが章立てに入る\n\n" +
              "本文は送らない。原稿は書き換わらない。",
          },
          // 章立ての提案のすぐ後に置く。どちらも作品の章の形を決める操作で、
          // こちらは原稿に残っている見出しをそのまま使う（AIを呼ばない）
          {
            kind: "action",
            command: "novelai.chaptersFromHeadings",
            label: "章見出し反映",
            icon: "list-tree",
            requiresWork: true,
            detail:
              "話の頭に残っている【第1章】のような見出しを章立てにする\n\n" +
              "・なろうの合本を話ごとに分けた作品向け\n\n" +
              "・章立てが空の作品だけ。章立てにする前に一覧で確認する\n\n" +
              "AIは呼ばない。原稿は書き換わらない。",
          },
          // 上と同じ仲間。こちらは原稿の外（投稿サイトのバックアップ・作品管理の画面）にある
          // 章立てを読む（残課題 B7）。既にある作品にも、章立てだけを足せる
          {
            kind: "action",
            command: "novelai.importChaptersFromBackup",
            // 狭いサイドバーで切れないよう短くした（作者の裁定、2026-10-03）。
            // 「取込」は外から持ち込む操作の言い方（バックアップ取込・編集部提案取込）
            label: "章立て取込",
            note: "バックアップから",
            icon: "list-tree",
            requiresWork: true,
            detail:
              "投稿サイトのバックアップから、章立てだけを取り込む\n\n" +
              "・なろう・アルファポリスはバックアップのファイルから。カクヨムはヘルパーで作品管理の画面から\n\n" +
              "・話は題と話数で照合する。合わない話があれば中止する\n\n" +
              "・章立てが既にあれば上書きせず、違いを見せて選ぶ\n\n" +
              "AIは呼ばない。原稿は書き換わらない。",
          },
          // **書き始めの並びに置く**（設計書6.40.4）。前回の付箋を見ながら
          // 続きを書くための画面で、資料生成や新作開始の仲間ではない
          {
            kind: "action",
            command: "novelai.openSceneMemos",
            // **呼び名は「校正・メモパネル」**（作者の裁定、2026-10-03。旧称
            // 「シーンメモ一覧」、2026-09-23 問13 B）。付箋だけでなく校正の
            // 指摘（6.96）も位置順に並べる画面になったので、中身に名前を合わせた
            label: "校正・メモパネルを開く",
            icon: "note",
            // 原稿エディターの右クリックと、メニューの上の「校正・メモ」、
            // コマンドパレットから開く。分類にも並ぶ（`SHOWN_THOUGH_HIDDEN`。設計書6.124.5）
            hiddenFromActionList: true,
            requiresWork: true,
            detail:
              "本文の中の付箋（行頭が // の行）を原稿の横に一覧\n\n" +
              "・「次へ」「戻る」で話をまたいで飛べる\n\n" +
              "・メモは投稿用・PDF・文字数にもAIにも渡らない\n\n" +
              "AIは呼ばない。",
          },
          // **MD化したい理由はルビだけではない**（プレビューで読みたい、
          // 見出しを使いたい）。以前は「ルビを振る」を押したときにだけ
          // 現れる救済の道で、作者から「どこから操作すればいいのでしょうか？」
          // と訊かれた（2026-08-22）。ルビの手前に置く
          {
            kind: "action",
            command: "novelai.convertToMarkdown",
            label: "本文 .md 化",
            icon: "markdown",
            requiresWork: true,
            detail:
              "本文の .txt を .md に変える\n\n" +
              "・ルビやプレビューが使えるようになる\n\n" +
              "・直すのは名前と、投稿サイトの書き方のルビ・傍点だけ\n\n" +
              "・字そのもの・文字コード・改行はそのまま\n\n" +
              "・作品ぜんぶか、開いている1件かを選べる\n\n" +
              "直す前の本文はバックアップが残る。",
          },
          // **改行コードの食い違いは、外のツールで表に出る**（設計書5.4.2）。
          // MD化の隣に置く——どちらも「原稿の中身ではなく、入れ物の形を
          // 揃える」操作で、作者が押したときだけ動く
          {
            kind: "action",
            command: "novelai.unifyEol",
            label: "改行コード統一",
            icon: "list-selection",
            requiresWork: true,
            detail:
              "多数派と違う改行コード（LF / CRLF）をまとめて統一する\n\n" +
              "・他のツールで開いたときの全行変更・行ずれを防ぐ\n\n" +
              "・実行したときだけ変える。保存や同期では統一しない\n\n" +
              "本文は1文字も変えない（文字コードも末尾の改行もそのまま）。",
          },
          // **文字コードも、入れ物の形を揃える操作**（設計書5.4.2、0.149.0）。改行の統一の隣に置く
          {
            kind: "action",
            command: "novelai.convertToUtf8",
            label: "原稿 UTF-8 変換",
            icon: "file-binary",
            requiresWork: true,
            detail:
              "Shift_JIS の原稿を UTF-8 にする\n\n" +
              "・♡や絵文字など、Shift_JIS に無い字もそのまま書けるようになる\n\n" +
              "・この話だけか、作品の Shift_JIS の話すべてかを選べる\n\n" +
              "・押したときだけ変える。保存や同期では変えない\n\n" +
              "本文の字と改行はそのまま。変える前の原稿はバックアップが残る。",
          },
          // **VS Code の Markdown 編集画面では、こちらの機能が効かない**
          // （設計書6.25）。用語の色分けもルビの表示も出ないので、
          // 読み書きする面そのものを用意した
          {
            kind: "action",
            command: "novelai.openVertical",
            // 開いているファイルに対して働くので、作品の登録は要らない
            requiresWork: false,
            // **詳細メニューには出さない**（作者の書き込み「不要」、2026-09-23）。
            // 原稿エディターの上の列の［表示］→［縦書きにする］と、本文の右クリックに
            // 同じ道がある。コマンドパレットからも呼べる
            hiddenFromActionList: true,
            // 素のエディターの右クリックと同じ名前（作者の判断 2026-11-02）。開く向きは
            // 設定 manuscriptEditor.vertical と原稿ごとの切り替えで決まり、縦書きとは限らない
            label: "原稿エディターで開く",
            icon: "book",
            detail:
              "開いている本文を原稿エディター（縦書き・横書き）で開き直す\n\n" +
              "・ルビと傍点が振り仮名・圏点として出る\n\n" +
              keysForHost("・用語が色分けされ、右クリックから設定資料へ\n\n") +
              "・横書きへの切り替えと投稿サイト用のコピーも同じ画面",
          },
          // **耳で聞くと、目では気づかないものが見つかる**（設計書6.42）。
          // 原稿エディタを開く操作の直後に置く——読み上げはあの画面の中の
          // 機能で、資料生成や新作開始の仲間ではない
          {
            kind: "action",
            command: "novelai.readManuscriptAloud",
            label: "原稿読み上げ",
            note: "音読推敲",
            icon: "unmute",
            // **詳細メニューには出さない**（作者の裁定、2026-09-23 問5 A）。
            // 原稿エディターの上の列の［出力］→［読み上げ］が同じ入口。コマンドパレット
            // からも呼べる
            hiddenFromActionList: true,
            usesAI: false,
            requiresWork: true,
            detail:
              "原稿エディタを開いて、読み上げの列を出す\n\n" +
              "・読んでいる文を光らせながら進む\n\n" +
              "・「引っかかった」でメモを残す（そこで一時停止）\n\n" +
              "・OSの声で読む。料金はかからない\n\n" +
              "原稿は外へ出ない。メモの1行以外は書き換えない。",
          },
          // **声で書いた分を、本文の形へ直す**（設計書6.83）。読み上げの
          // 隣に置く——どちらも原稿エディタの中の機能で、耳と口で書くための
          // 道具である（資料生成や新作開始の仲間ではない）
          {
            kind: "action",
            command: "novelai.dictationClean",
            // 開いているファイルに対して働くので、作品の登録は要らない
            requiresWork: false,
            // **詳細メニューには出さない**（作者の裁定、2026-09-23 問5 A）。
            // 原稿エディターの上の列の［入力］→［口述］→［整える］が同じ入口（0.145.0 で下の欄から移した）。
            // 普通のエディターではコマンドパレットから呼ぶ
            hiddenFromActionList: true,
            label: "口述文整形",
            icon: "mic",
            usesAI: true,
            detail:
              "声で入れた文に句読点と改行を入れて整える\n\n" +
              "・同音異義の誤変換を直す\n\n" +
              "・文頭の「えーと」のような言いよどみを取る\n\n" +
              "・対象は選んだところ（原稿エディターなら上の列の［入力］→［口述］→［整える］）\n\n" +
              keysForHost("・Ctrl+Z で元に戻せる\n\n") +
              "・声を文字にするのはOSの音声入力\n\n" +
              "・Windows：Win+H／Mac：音声入力のキー（初めは fnキーを2回。システム設定で変えられる）\n\n" +
              "言葉は足さない・削らない・言い換えない。",
          },
          // **手で書いた分を、写真から下書きにする**（設計書6.117）。口述の隣に
          // 置く——どちらも、原稿エディターの外で書いたものを本文へ入れる道具
          {
            kind: "action",
            command: "novelai.transcribePhotos",
            // 狭いサイドバーで切れないよう9字に収める（`menuLabelWidth.test.ts`）。
            // コマンドパレットの名前は「写真から書き起こし（手書き）」
            label: "写真から書き起こし",
            note: "手書き",
            icon: "device-camera",
            requiresWork: true,
            usesAI: true,
            detail:
              "手書きのノートを撮った写真を、AIに一字一句書き起こさせる\n\n" +
              "・写真ごとに向きを直し、見開きは左右に切ってから送る\n\n" +
              "・外のAIへ送るときは、送る前に毎回確認する\n\n" +
              "・読み取れない字は〓。写真と並べて直してから、新しい話として保存するか、開いている話へ差し込む\n\n" +
              "挿入の印や取り消し線の扱いはAIに決めさせない。",
          },
          {
            kind: "action",
            command: "novelai.addRuby",
            // 開いているファイルに対して働くので、作品の登録は要らない
            requiresWork: false,
            // **詳細メニューには出さない**（作者の指示、2026-08-31）。
            // 2026-09-23 に簡単ステップメニューの「入力補助」からも外した
            // （問8 A）。原稿エディターの上の列の［補助］→［ルビ］と右クリック、
            // .md の右クリック、コマンドパレットから使う
            hiddenFromActionList: true,
            label: "ルビ付与",
            icon: "text-size",
            detail:
              "選んだ文字にルビ（振り仮名）を付ける\n\n" +
              "・漢字の直後なら、選ばなくても拾う\n\n" +
              // .txt でも振れる（0.64.6。features/ruby.ts）。.txt には投稿サイトの書き方で入る
              "・.md でも .txt でも振れる（.txt は投稿サイトの書き方）\n\n" +
              keysForHost("・.md はプレビュー（Ctrl+Shift+V）で振り仮名として出る"),
          },
          {
            kind: "action",
            command: "novelai.addEmphasis",
            requiresWork: false,
            hiddenFromActionList: true,
            label: "傍点付与",
            icon: "three-bars",
            detail:
              "選んだ文字に傍点（強調の点）を付ける\n\n" +
              "・範囲を選んでから押す\n\n" +
              "・傍点の付いた所なら外れる\n\n" +
              "・使えるのは Markdown（.md）のファイルだけ",
          },
        ],
      },
    ],
  },

  {
    kind: "group",
    label: "自己校正",
    icon: "search-fuzzy",
    entries: [
      {
        kind: "section",
        label: "校正・校閲",
        icon: "search-fuzzy",
        items: [
          // **分類の先頭に置く**（設計書6.80）。1つずつ押して回るのが
          // ここでの常なので、まとめて走らせる入口を最初に見せる
          {
            kind: "action",
            command: "novelai.runProofreadingSuite",
            label: "校正一括実行",
            icon: "checklist",
            requiresWork: true,
            usesAI: true,
            detail:
              // 冒頭診断と伏線の検知は、まとめ実行から外した（作者の指示
              // 2026-11-08「冒頭分析と伏線の検知は校正ではない」）。それぞれの
              // 項目から1つずつ走らせる（`core/proofreadingSuite.ts` の `inSuite`）
              "校正・校閲の検知を、選んだものだけ順に実行\n\n" +
              "・表記ゆれ・誤字脱字・推敲・異字同訓・プロット逸脱・矛盾\n\n" +
              "・実行するものは毎回選べる（前回の選択を記録している）\n\n" +
              "・順番は軽いものから重いものへ固定\n\n" +
              "・結果は右の列の校正・メモパネルへ\n\n" +
              "・途中で中止すると残りは実行しない\n\n" +
              "本文は書き換えない。",
          },
          {
            kind: "action",
            command: "novelai.checkTypos",
            label: "誤字脱字検知",
            icon: "search-fuzzy",
            requiresWork: true,
            usesAI: true,
            detail:
              "誤変換・脱字・衍字など、明らかな入力ミスの検知\n\n" +
              "・指摘は右の列の校正・メモパネルへ\n\n" +
              "・内容を確認してから1件ずつ適用・見送るを選ぶ\n\n" +
              "自動では書き換えない。",
          },
          {
            kind: "action",
            command: "novelai.manageKeepWords",
            // **誤字脱字検知のすぐ下に置く**（作者の指示、2026-09-01）。
            // 指摘を見て「これは直さなくていい」と思った、その場で足す
            // ものなので、設定として離れた場所に置くと辿り着けない
            label: "指摘対象外管理",
            icon: "circle-slash",
            requiresWork: true,
            detail:
              "誤字脱字と推敲で指摘しない語の登録\n\n" +
              "・方言・口癖・独自の言い回し（「はよ」「あらへん」など）\n\n" +
              "・固有名詞は登録しなくても守られる\n\n" +
              "・保存先は 設定/keep_words.json\n\n" +
              "・矛盾検知（事実の照合）で「これは意図的」とした食い違いも、ここで外せる",
          },
          {
            kind: "action",
            command: "novelai.checkNotation",
            label: "表記ゆれ検知",
            icon: "symbol-text",
            requiresWork: true,
            detail:
              "同じ語が2通りで書かれている箇所を作品全体から探す\n\n" +
              "・「良い／よい」など\n\n" +
              "・どちらに統一するかは組ごとに作者が選ぶ\n\n" +
              "AIは呼ばない。",
          },
          {
            kind: "action",
            command: "novelai.checkProofread",
            label: "推敲",
            icon: "edit",
            requiresWork: true,
            usesAI: true,
            detail:
              "読みにくい箇所だけの指摘\n\n" +
              "・冗長な言い回し・同じ語の繰り返し\n\n" +
              "・係り受けの曖昧さ・長すぎる文\n\n" +
              "・読みに詰まる漢字・語尾の単調さ\n\n" +
              "・視点のずれ（語り手が知り得ない他人の心など）\n\n" +
              // **上限の値を書き写さない**（2026-09-18 に 3 → 5 へ変えた）
              `・1000字あたり${MAX_ISSUES_PER_1000_CHARS}件まで\n\n` +
              "語彙・文体・描写の増減、書き方の癖には触れない。",
          },
          {
            kind: "action",
            command: "novelai.checkIjiDokun",
            label: "異字同訓",
            icon: "symbol-text",
            requiresWork: true,
            usesAI: true,
            detail:
              "同じ訓で字の違う漢字の使い分けの提案\n\n" +
              "・計る／測る／量る、熱い／暑い など\n\n" +
              "・文化審議会国語分科会「『異字同訓』の漢字の使い分け例（報告）」をもとにした目安\n\n" +
              "送るのは該当する文だけ。意図した書き分けなら無視してよい。",
          },
          {
            kind: "action",
            command: "novelai.checkDeviations",
            label: "プロット逸脱検知",
            icon: "compass",
            requiresWork: true,
            usesAI: true,
            // 根拠は説明文の「先にプロットを書いておいてください」
            ...prerequisiteOf("novelai.checkDeviations"),
            detail:
              "プロットに無い展開・前へ進んでいない箇所の検知\n\n" +
              "・先にプロットが要る（「プロット自力作成」か「プロット逆算」）\n\n" +
              "・プロットのほうが古いこともある\n\n" +
              "・伏線や人物の掘り下げは逸脱として扱わない\n\n" +
              "本文は書き換えない。",
          },
          // 単話プロットの判定は、作品全体の逸脱の隣に置く（設計書6.36.3）。
          // 物差しが「作品全体のプロット」か「その話の箇条書き」かの違いで、
          // 作者が見るのは同じ場面である
          {
            kind: "action",
            command: "novelai.checkEpisodePlot",
            label: "単話プロット検査",
            icon: "check-all",
            requiresWork: true,
            usesAI: true,
            // 根拠は説明文の「先に『単話プロット作成』で展開を書いて…」
            ...prerequisiteOf("novelai.checkEpisodePlot"),
            detail:
              "単話プロット（視点・目標・展開）の検査\n\n" +
              "・目標に向かっていない展開、停滞・重複を指摘\n\n" +
              "・本文を書いたあとなら箇条書きと本文の食い違いも\n\n" +
              "・どちらを掛けるかは実行時に選ぶ\n\n" +
              "・先に「単話プロット作成」で展開を書いておく\n\n" +
              "本文もプロットも書き換えない。直し方も書かせない。",
          },
          {
            kind: "action",
            command: "novelai.checkContradictions",
            label: "矛盾検知",
            icon: "warning",
            requiresWork: true,
            usesAI: true,
            /*
              **矛盾検知の入口は1つ**（作者の裁定 A7・計画 C1、2026-09-23）。
              押すと「両方／設定と本文だけ／話どうしだけ」を選ぶ（`extension.ts`
              の登録）。以前は「矛盾を検知」（設定との照合）と「矛盾検知
              （事実の照合）」（話どうし）が並んでいて、どちらを押せばよいか
              作者に決めさせていた。

              前提（設定資料）と代わりの道（話どうしの照合）は `core/prerequisites.ts`
              の表（外部AIの口と共用する）。**設定資料が無ければ、押した時点で
              関門（`features/prerequisiteGate.ts`）が知らせ**、話どうしの照合へ
              その場で進める。
            */
            ...prerequisiteOf("novelai.checkContradictions"),
            detail:
              "設定との食い違いと、話どうしの食い違いの検知\n\n" +
              "・押すと「両方／設定との照合だけ／話どうしだけ」を選ぶ\n\n" +
              "・両方はAIを2回に分けて呼ぶ（時間と料金は2つの足し算）\n\n" +
              "・設定との照合は「設定ではこう／本文ではこう」を並べる\n\n" +
              "・話どうしは、本文から取り出した事実を拡張機能が自動で照合する\n\n" +
              "・設定資料が無ければ、押す前に知らせて話どうしだけ実行する\n\n" +
              "本文は書き換えない。どちらを直すかは作者が決める。",
          },
          // **矛盾検知の2つ目の道**（設計書6.88）。**画面からは外した**
          // （作者の裁定、2026-09-23）——上の「矛盾検知」が、押したときに
          // この道も選べる。コマンドは残し、コマンドパレットから片方だけ
          // 走らせたい人と、前提の関門の「代わりの道」が使う
          {
            kind: "action",
            command: "novelai.checkFactContradictions",
            label: "矛盾検知",
            // 名前が上と同じなので、どちらの道かを補足で分ける。
            // **括弧は名前に入れない**（ビューは幅が狭い。actionList.test.ts）
            note: "事実の照合",
            icon: "warning",
            hiddenFromActionList: true,
            requiresWork: true,
            usesAI: true,
            detail:
              "本文から取り出した事実どうしの照合\n\n" +
              "・AIには「何が書いてあるか」だけを取り出させる\n\n" +
              "・食い違いの判定は拡張機能が機械的に行う\n\n" +
              "・候補だけを、もう一度AIが1件ずつ確認する\n\n" +
              "・設定資料が無くても使える\n\n" +
              "本文は書き換えない。",
          },
          // 場所の位置関係の照合だけを単独で（設計書6.93.9 の順6。作者の裁定
          // 2026-10-09 夜）。AIを使わない。矛盾検知の終わりにも同じ照合が走る
          {
            kind: "action",
            command: "novelai.checkLocationConsistency",
            label: "位置関係の照合",
            // 幅に収めるため、何の位置関係かとAIを使わないことは補足へ
            note: "場所・AIなし",
            icon: "location",
            requiresWork: true,
            detail:
              "場所の資料に書いた位置関係どうしの食い違いを確認する\n\n" +
              "・含む関係の輪、方角の食い違い、距離の食い違いの3つ\n\n" +
              "・結果は矛盾検知と同じ「矛盾」に並ぶ（AIの指摘は消えない）\n\n" +
              "・本文に根拠の無い食い違いは「場所の資料を開く」行になる\n\n" +
              "AIは呼ばない（無料）。本文も資料も書き換えない。",
          },
          // 矛盾検知（事実の照合）で見送った距離を戻す（設計書6.88.13。作者の裁定
          // 2026-10-27「載せる」）。見送りは矛盾検知の結果から起きるので、その近くに
          // 置く。名前は全角9字に収めるため「の提案」を落とした（パレットの名前は
          // 長いまま。actionList.test.ts の例外表）
          {
            kind: "action",
            command: "novelai.restoreDismissedTravelDistances",
            label: "見送った距離の復帰",
            icon: "history",
            requiresWork: true,
            detail:
              "矛盾検知で見送った距離の提案を、一覧から選んで戻す\n\n" +
              "・戻した距離は、次の矛盾検知でまた提案される\n\n" +
              "・外すのは見送りの記録だけ\n\n" +
              "AIは呼ばない（無料）。本文も場所の資料も書き換えない。",
          },
          // 伏線は矛盾の隣に置く（設計書6.35.4）。矛盾検知の指摘から
          // 「伏線として登録」で飛んでくるので、行き先が近いほうが辿れる
          {
            kind: "action",
            command: "novelai.checkForeshadows",
            label: "伏線検知",
            icon: "eye",
            requiresWork: true,
            usesAI: true,
            detail:
              "後の展開を予告・示唆している記述の検知\n\n" +
              "・謎めいた言及・意味ありげな小道具・説明されない違和感\n\n" +
              "・候補は右の列の「提案」パネルへ\n\n" +
              "・登録するものを1件ずつ選ぶ\n\n" +
              "・登録済みの伏線と重なる候補は出さない\n\n" +
              "伏線の記録へは何も自動で入らない。",
          },
          // **伏線の並びは、使う順**（作者の裁定、2026-09-23）：
          // 検知 → 手動追加 → 状態変更 → 回収確認 → 一覧。見つける・足す・
          // 決め直すの3つを先に置き、確かめる・眺めるを後ろへ回す
          // （簡単ステップメニューの「4. 自己校正」も同じ順）
          {
            kind: "action",
            command: "novelai.addForeshadow",
            label: "伏線手動追加",
            icon: "add",
            // 2026-09-24 に当時の一覧から外したが（B10①）、段のメニューを無くしたときに
            // 入口が消えるので、分類に並べている（`SHOWN_THOUGH_HIDDEN`。設計書6.124.5）
            hiddenFromActionList: true,
            requiresWork: true,
            detail:
              "短い名・何を示唆しているか・張った話数を入れて登録\n\n" +
              "・話数は空のままでよい\n\n" +
              "AIは呼ばない。",
          },
          {
            kind: "action",
            command: "novelai.setForeshadowStatus",
            label: "伏線状態変更",
            icon: "checklist",
            // 分類に並べている（手動追加と同じ。`SHOWN_THOUGH_HIDDEN`）
            hiddenFromActionList: true,
            requiresWork: true,
            detail:
              "伏線を「回収済み」「意図して開けたまま」「未回収」に変える\n\n" +
              "・「意図して開けたまま」はここからしか選べない\n\n" +
              "AIは呼ばない。",
          },
          {
            kind: "action",
            command: "novelai.checkForeshadowResolution",
            label: "伏線回収確認",
            icon: "check-all",
            requiresWork: true,
            usesAI: true,
            detail:
              "未回収の伏線が、その後の話で回収されたかの確認\n\n" +
              "・回収済みの印も提案\n\n" +
              "・「提案」パネルの「伏線の回収」で1件ずつ決める\n\n" +
              "・未回収が無ければAIは呼ばない",
          },
          {
            kind: "action",
            command: "novelai.openForeshadows",
            label: "伏線一覧",
            icon: "list-unordered",
            requiresWork: true,
            detail:
              "登録した伏線の一覧\n\n" +
              "・未回収のものが上\n\n" +
              "・「第◯話で張った」「第◯話で回収」と引用が並ぶ\n\n" +
              "AIは呼ばない。",
          },
          /*
            **出先の原稿箱の取り込み**（設計書6.115「GitHub 経由」。作者の裁定
            2026-10-04「取り込みボタンが欲しいです」）。出先でさばくのは、この分類の
            検知が挙げた指摘なので、同じ並びに置く（片づけは並びのいちばん後ろのまま。6.96.4）
          */
          {
            kind: "action",
            command: "novelai.importOutboxInbox",
            label: "原稿箱取込",
            icon: "inbox",
            requiresWork: true,
            detail:
              "出先の原稿箱で押したもの（採否・メモ・直した文）を作品へ入れる\n\n" +
              "・GitHub と同期して届いた受け取り箱（.aiwriter/inbox）を読む\n\n" +
              "・本文が出先で見たときと違えば入れず、理由を出す\n\n" +
              "・取り込んだ箱は inbox/done へ移し、次の同期で送る",
          },
          /*
            **検知の並びのすぐ後ろ、伏線の一覧の下に置く**（設計書6.96.4）。

            片づける相手は、この分類の検知が挙げた指摘そのものである。
            「作品ごとの設定」へ置くと、日数の設定と同じ棚に見えて
            **押すと消える操作**だと伝わらない。1日に何度も押すものでは
            ないので、毎日通る検知の下で構わない。
          */
          {
            kind: "action",
            command: "novelai.pruneFindings",
            label: "期限切れ指摘消去",
            icon: "trash",
            requiresWork: true,
            detail:
              "保存日数（既定3日）を過ぎたAIの指摘を消す\n\n" +
              "・期限を過ぎた指摘は一覧から隠れているだけで、消えていない\n\n" +
              "・何件消えるかを見せて、確認してから消す\n\n" +
              "・消すと元に戻せない\n\n" +
              "本文にも設定資料にも触らない。",
          },
        ],
      },
      /*
        **診断の類を、校正・校閲から出す**（作者の裁定、2026-09-23）。
        誤りを探す操作ではなく、**読者にどう見えるか**を見る道具である。
        校正・校閲のすぐ下に置く——見直しのあとに、読者の目で確かめる。
      */
      {
        kind: "section",
        label: "読者診断",
        icon: "telescope",
        items: [
          {
            kind: "action",
            command: "novelai.checkOpening",
            label: "冒頭診断",
            icon: "telescope",
            requiresWork: true,
            usesAI: true,
            detail:
              "第1話の冒頭（約3,000字）だけの診断\n\n" +
              "・いつ・どこで・誰が・何を・なぜ・どのように が伝わるか\n\n" +
              "・続きを読みたくなる引きがあるか\n\n" +
              "本文は書き換えない。",
          },
          /*
            **「ターゲット読者」は1つの入口**（設計書6.108.6。作者の指摘、
            2026-09-22 未明）。ターゲット読者診断・ターゲットシート・3つの輪を
            統合し、中を3段（狙い → 書き方の判断 → 本文の実像）にして1枚の
            シートへ落とす。冒頭診断の隣に置くのは 6.91 のときと同じ理由——
            どちらも**読者にどう見えるか**を見る道具である。
          */
          {
            kind: "action",
            command: "novelai.openTargetReader",
            label: "ターゲット読者",
            icon: "target",
            requiresWork: true,
            usesAI: true,
            detail:
              "この作品の読者を、3段で決めて1枚のシートにまとめる\n\n" +
              "・1 狙い：どんな読者に読んでもらいたいか（11の層から2つまで）\n\n" +
              "・2 書き方の判断：この作品での書き方を9問（AIなし）\n\n" +
              "・3 本文の実像：冒頭とプロットをAIが読む\n\n" +
              "・シートに一致度・ずれ・広げる／絞る・3つの輪・推移\n\n" +
              "・タイトルとサブタイトルの適合度も測れる（AI）\n\n" +
              "・途中でやめても、済んだ段だけでシートを作る\n\n" +
              "本文は書き換えない。",
          },
          /*
            旧3つの入口は**消さずに隠す**（6.108.6）。詳細メニューには上の
            「ターゲット読者」だけが出る。

            作者の裁定（2026-09-23）「ターゲットシートと3つの輪は完全統合。
            読者診断はそのままでいい」——ターゲット読者診断はこれまでどおり
            動き、**ターゲットシートと3つの輪は「ターゲット読者」を開く**
            （`core/commandForwards.ts`）。名前に「（ターゲット読者へ）」を
            付けて、押すと別の入口が開くと分かるようにした。
          */
          /*
            **相談の目次にも載せない**（`supersededBy`。2026-09-25 深夜の実接続の
            測定）。隠しただけでは目次に名前が残り、AIが旧名を案内した。
          */
          {
            kind: "action",
            command: "novelai.runReaderTargetDiagnosis",
            label: "ターゲット読者診断",
            icon: "person",
            hiddenFromActionList: true,
            supersededBy: "novelai.openTargetReader",
            requiresWork: true,
            usesAI: true,
            detail:
              "この作品が誰に向いているかを2つの側から出す\n\n" +
              "・「向けているつもり」はいくつか答える（AIなし）\n\n" +
              "・「書けているもの」は冒頭とプロットをAIが読む\n\n" +
              "・値打ちはその差\n\n" +
              "・3つの軸（読み慣れ・読む姿勢・求めるもの）で11通り\n\n" +
              "・作品ごとに持てる\n\n" +
              "本文は書き換えない。",
          },
          // ターゲットシート（設計書6.108）。押すと「ターゲット読者」を開く
          // （シートは「いまの材料でシートを作り直す」で同じ紙が出る）
          {
            kind: "action",
            command: "novelai.openTargetSheet",
            label: "ターゲットシート",
            note: "ターゲット読者へ",
            icon: "target",
            hiddenFromActionList: true,
            requiresWork: true,
            detail:
              "「ターゲット読者」を開く（シートはそちらに統合した）\n\n" +
              "・「いまの材料でシートを作り直す」で同じ紙が出る\n\n" +
              "AIは呼ばない。本文は書き換えない。",
          },
          // 3つの輪（設計書6.101）。押すと「ターゲット読者」を開く
          // （3つの輪はシートの中の節だけになった。単独の紙は作らない）
          {
            kind: "action",
            command: "novelai.showThreeCircles",
            label: "3つの輪",
            note: "ターゲット読者へ",
            icon: "circle-outline",
            hiddenFromActionList: true,
            requiresWork: true,
            detail:
              "「ターゲット読者」を開く（3つの輪はシートの中の節に統合した）\n\n" +
              "・シートを作ると「3つの輪」の節に出る\n\n" +
              "AIは呼ばない。本文は書き換えない。",
          },
          /*
            **似た場面は読者診断の末尾に置く**（設計書6.19.10）。誤りを探す
            道具ではなく、**読者が「前にも読んだ」と感じるか**を見る道具である。
            良し悪しは言わない（候補を並べるだけ）。

            校正・校閲に置くと、その束の説明にある「描写」と名前の「場面」が
            そろい、「この場面の描写を良くしたい」という作品の相談まで
            使い方の質問と見分けられてしまう（`chatTopic.test.ts`）。
          */
          {
            kind: "action",
            command: "novelai.findSimilarScenes",
            label: "類似場面検出",
            note: "別の話どうしの似た場面",
            icon: "copy",
            requiresWork: true,
            detail:
              "別の話どうしで、似た場面・似た説明の組を並べる\n\n" +
              "・近い順に並ぶ。選ぶと2つを並べて開く\n\n" +
              "・良し悪しは言わない（意図した繰り返しかは作者が決める）\n\n" +
              "・ベクトル検索の準備と検索索引が要る\n\n" +
              "AIは呼ばない。本文は書き換えない。",
          },
        ],
      },
    ],
  },

  {
    kind: "group",
    label: "投稿脱稿",
    icon: "rocket",
    // IME辞書が古いままだと、抽出した語が変換に出ない。
    // 閉じたままでも気づけるよう、束にも出す（6.17.1）
    counter: "staleImeDictionary",
    entries: [
      {
        kind: "section",
        label: "広報支援",
        icon: "megaphone",
        items: [
          {
            kind: "action",
            command: "novelai.generateCatchphrases",
            label: "キャッチコピー案",
            icon: "megaphone",
            requiresWork: true,
            usesAI: true,
            detail:
              "方向性の違う3案を30字以内で\n\n" +
              "・謎・引き型／感情・関係性型／世界観・スケール型\n\n" +
              "・選ぶ・手直しする・別の案を出す から選べる\n\n" +
              "・採らなかった案は記録して、次は違う案を出す",
          },
          {
            kind: "action",
            command: "novelai.generateWorkBlurb",
            label: "作品紹介文",
            icon: "book",
            requiresWork: true,
            usesAI: true,
            detail:
              "投稿サイトに載せる紹介文（300〜400字）の案\n\n" +
              "・材料はプロット・冒頭の本文・各話あらすじ\n\n" +
              "・見てから採用を決める",
          },
          {
            kind: "action",
            command: "novelai.generateAnnouncement",
            label: "更新SNS告知文作成",
            icon: "megaphone",
            requiresWork: true,
            usesAI: true,
            detail:
              "選んだ話の、ネタバレしない告知文\n\n" +
              "・X用・活動報告用・後書き用の3種\n\n" +
              "・ハッシュタグとURLは設定から付く\n\n" +
              "貼るのは作者。投稿サイトへは書き込まない。",
          },
        ],
      },
      /*
        **書き上がったものを外へ出す操作**（0.33.8）。投稿・設定資料の
        受け渡し・IME辞書。上の「原稿整備」から割った片割れである。
        印刷と電子書籍（PDF・EPUB）は2026-09-24に「電子出版等」の束へ移した
        （簡単ステップメニューの「7. 電子出版等」と同じ置き場）。

        **投稿サイトルビ取込**だけは向きが逆（外から入れる）が、
        投稿サイトとのやり取りという場面は同じなので、こちらへ置く。
      */
      {
        kind: "section",
        label: "投稿・出力",
        icon: "export",
        // 分類と操作の両方に出しても、その間の小分類に無いと辿れない（6.17.1）。
        // **印は「IME辞書出力」が入っているこちらへ付ける**——割ったときに
        // 置き去りにすると、閉じたままの小分類で古びていることに気づけない
        counter: "staleImeDictionary",
        items: [
          {
            kind: "action",
            command: "novelai.copyForPosting",
            // 開いているファイルに対して働くので、作品の登録は要らない
            requiresWork: false,
            // 原稿エディターの上の列の［出力］→［投稿］の「コピー（投稿サイト用）」と右クリック、作品一覧の
            // 話の右クリック、コマンドパレットから使う。メニューの分類にも並ぶ
            // （`SHOWN_THOUGH_HIDDEN`。設計書6.124.5）。新話投稿の案内の中でも変換してコピーする
            hiddenFromActionList: true,
            // **名前は3つの入口で揃える**（作者の裁定、2026-10-03）——作品一覧の
            // 話の右クリック（`copyBodyForPosting`）と原稿エディターの右クリックも
            // 「コピー（投稿サイト用）」。何を写すかの違いは説明文で言う
            label: "コピー（投稿サイト用）",
            icon: "clippy",
            detail:
              "開いているファイルの本文を、投稿サイトの書き方でクリップボードへ\n\n" +
              "・範囲を選んでいれば、そこだけ\n" +
              "・ルビと傍点を貼り付け先の書き方に直す\n" +
              // 2026-09-06 の作者の裁定で、傍点の有無にかかわらず貼り付け先を
              // 1度だけ訊く形になった（`core/postingCopyTargets.ts`）。並べるサイトは
              // `POSTING_SITES` と揃える（`postingCopyDetail.test.ts`）
              "・貼り付け先（なろう・カクヨム・アルファポリス・note・ネオページ）を1度だけ訊く\n\n" +
              "原稿は書き換えない。",
          },
          // **投稿の入口**（設計書6.68）。1話ぶんの貼り付け作業を、変換・
          // コピー・ページを開く・記録までひと続きにしたもの。以前は
          // 「コピー（投稿サイト用）」（旧「投稿サイト用に変換してコピー」）の隣に置いていたが、そちらは
          // 2026-09-23 に画面から外した（上の説明）ので、この小分類の先頭になる
          {
            kind: "action",
            command: "novelai.postNewEpisode",
            label: "新話投稿",
            icon: "rocket",
            requiresWork: true,
            detail:
              "未投稿の話の、変換→コピー→投稿ページ→記録の案内\n\n" +
              "・なろう・カクヨム・アルファポリス・note・ネオページ\n\n" +
              "・「ヘルパーへ渡す形でコピー」も選べる。一度選ぶと次からはじめからその形\n\n" +
              "・ヘルパーへは公開日時も渡せる（note を除く）。なろうは前書き・後書きと割り込みの番号も\n\n" +
              "・統合小説執筆環境ヘルパーはブラウザ拡張。投稿画面の欄を埋める\n\n" +
              "・送信は作者が行う\n\n" +
              "この拡張機能が投稿サイトへ書き込むことはない。原稿も書き換えない。",
          },
          {
            kind: "action",
            command: "novelai.reviewPosted",
            label: "投稿済みの見直し",
            icon: "checklist",
            requiresWork: true,
            detail:
              "話ごとの「投稿済み」の付け外し\n\n" +
              "・投稿したときの本文が別の話と同じ印は、その話へ移す案を出す\n\n" +
              "・変える前に、変わる話と起きることを確認する\n\n" +
              "・直前の1回は元に戻せる\n\n" +
              "投稿サイトの話は変わらない。",
          },
          {
            kind: "action",
            command: "novelai.configurePostingSites",
            label: "投稿サイト設定",
            icon: "settings-gear",
            requiresWork: true,
            detail:
              "この作品を出すサイトの追加・変更・取り外し\n\n" +
              "・投稿ページのURLの変更\n\n" +
              "・「どの話まで投稿済みか」の引き直し\n\n" +
              "・作品ID・作品ページのURL・ジャンル（どれも空でよい）\n\n" +
              "サイトを外しても、これまでの投稿の記録は消えない。",
          },
          // **設定の隣に置く**（設計書6.68.5）。作品情報を入れる画面と、
          // そこで見た順位を書き足す操作は、同じ場面で使う
          {
            kind: "action",
            command: "novelai.recordRanking",
            label: "ランキング記録",
            icon: "graph",
            requiresWork: true,
            detail:
              "投稿サイトで見た順位の書き留め\n\n" +
              "・訊くのはサイト→種別→順位の3つ\n\n" +
              "・履歴は" + READER_SITE_TABS_HINT + "\n\n" +
              "サイトから自動で取ってくることはない。",
          },
          // **順位の隣に置く**（設計書6.79.7）。どちらも「投稿したあとに
          // サイトで見た数字を書き留める」操作で、使う場面が同じである
          {
            kind: "action",
            command: "novelai.importReaderStats",
            label: "読者反応自動取込",
            icon: "clippy",
            requiresWork: true,
            // 「〜ない」で終わる断りは、相談へ渡す束にも残る（`featureGuide` の
            // `shorten`）。**しないことの断りは、言い切りの文で書く**
            detail:
              "ヘルパーが読んだPV・評価などを投稿の記録へ書き足す\n\n" +
              "・統合小説執筆環境ヘルパーはブラウザ拡張。クリップボード経由で取り込む\n\n" +
              "・ヘルパーが読むのはカクヨムとNarou.fun（なろうの数）。ほかは手入力\n\n" +
              "この拡張機能が投稿サイトへ通信することはない。",
          },
          {
            kind: "action",
            command: "novelai.recordReaderStats",
            label: "読者反応手動入力",
            icon: "heart",
            requiresWork: true,
            detail:
              "サイトで見たPV・評価・いいねの書き留め\n\n" +
              "・訊くのはサイト→範囲→粒度→数値の順\n\n" +
              "・読めた数字だけでよい\n\n" +
              "・履歴は" + READER_SITE_TABS_HINT + "\n\n" +
              "サイトから自動で取ってくることはない。",
          },
          {
            kind: "action",
            command: "novelai.openWorksInfo",
            label: "作品情報一覧",
            icon: "list-flat",
            requiresWork: true,
            detail:
              "全作品の投稿先・状態・最後の投稿日・未入力の数を1行ずつ\n\n" +
              "・作品名を押すと、作品ページのURL・番号・ジャンル・タグを直せる\n\n" +
              "・投稿先の印を押すと、作品ページをブラウザで開く\n\n" +
              "投稿サイトは読みに行かない。",
          },
          {
            kind: "action",
            command: "novelai.importRuby",
            // 開いているファイルに対して働くので、作品の登録は要らない
            requiresWork: false,
            label: "投稿サイトルビ取込",
            icon: "arrow-down",
            detail:
              "｜漢字《かんじ》 を ｛漢字｜かんじ｝ の形へ直す\n\n" +
              "・すでに投稿した原稿を持ち込んだときに使う\n\n" +
              "・何件変わるかを先に見せる",
          },
          {
            kind: "action",
            command: "novelai.openParenRuby",
            label: "丸括弧ルビ一覧",
            icon: "list-selection",
            requiresWork: true,
            detail:
              "漢字(かな) と書いた所を全話から集め、選んだ所だけをルビに直す\n\n" +
              "・一覧の行を押すと、その場所へ飛ぶ\n\n" +
              "・［原稿に反映］を押すまで、原稿は変わらない",
          },
          // **書き出しの並びの頭に置く**（設計書6.68.9）。投稿サイトへ渡すファイルで、
          // 下の設定資料・IME辞書の書き出しと同じく「ファイルを作る」操作。
          // 名前は狭いサイドバーに収まる長さ（全角9字）。txt を作ることは note で添える
          {
            kind: "action",
            command: "novelai.exportNeopageImport",
            label: "ネオページ一括出力",
            note: "txt",
            icon: "export",
            requiresWork: true,
            detail:
              "全話を、ネオページの一括インポートで読める1つのtxtにする\n\n" +
              "・話ごとに【エピソードタイトル】と題\n\n" +
              "・ルビと傍点はネオページの書き方。地の文の丸括弧がルビにならないよう | を置く\n\n" +
              "・10万字を超える話があれば止める\n\n" +
              "原稿は書き換えない。上げるのは作者。",
          },
          {
            kind: "action",
            command: "novelai.generateSettingsDocs",
            label: "設定資料集出力",
            icon: "export",
            requiresWork: true,
            detail:
              "抽出済みのJSONから、読むための設定資料集を書き出す\n\n" +
              "・押すと種類を選ぶ（すべて・人物・場所・能力・組織・世界観・各話あらすじ）\n\n" +
              "・JSONの手直しや、まとめ・更新の反映のあとに使う\n\n" +
              "AIは呼ばない。",
          },
          {
            kind: "action",
            command: "novelai.exportSettingsForAudience",
            label: "提供先別出力",
            icon: "mail",
            requiresWork: true,
            detail:
              "渡す相手に合わせて項目を絞った設定資料を書き出す\n\n" +
              "・編集部向け／イラスト・デザイン発注向け／紹介向け\n\n" +
              "・「第M〜N話の情報だけ」も選べる\n\n" +
              "・形式は Markdown／HTML／CSV／PDF／Word と、人物相関図だけ、前回との差分\n\n" +
              "・含めた項目と含めなかった項目はファイルの冒頭に\n\n" +
              "AIは呼ばない。",
          },
          {
            kind: "action",
            command: "novelai.exportImeDictionary",
            label: "IME辞書出力",
            icon: "symbol-keyword",
            requiresWork: true,
            // 書き出したあと取り込むのは作者の手作業で、自動化する手段が
            // どのIMEにも無い（6.13.5）。設定資料を増やしても書き出し直すまで
            // 変換に出ないので、古くなったことを知らせる
            counter: "staleImeDictionary",
            detail:
              "作品の固有名詞と造語を、IMEのユーザー辞書の形で書き出す\n\n" +
              "・人物・場所・能力・組織と造語\n\n" +
              "・取り込むと変換候補に出るようになる",
          },
        ],
      },
    ],
  },

  /*
    **印刷と電子書籍**（簡単ステップメニューの「7. 電子出版等」と同じ中身）。
    以前は「投稿・出力」の中にあった（2026-09-24 B10②で束を分けた）。
  */
  {
    kind: "group",
    label: "電子出版等",
    icon: "package",
    entries: [
      {
        kind: "action",
        command: "novelai.exportPdf",
        label: "PDF出力",
        note: "印刷用",
        icon: "file-pdf",
        requiresWork: true,
        detail:
          "本文を印刷用に組版してブラウザで開く\n\n" +
          "・ブラウザの印刷で「PDFに保存」を選ぶとPDFに\n\n" +
          "・縦書き（文庫・A5）と横書き（A4）\n\n" +
          "・ルビ・傍点も組む\n\n" +
          "原稿は書き換えない。AIは呼ばない。",
      },
      // **エディターが上、書き出しが下**（作者の指定、2026-09-04）。
      // 「本を編んでから出す」という作業の順に合わせる
      {
        kind: "action",
        command: "novelai.openEpubEditor",
        label: "EPUBエディター",
        note: "試作",
        icon: "book",
        requiresWork: true,
        detail:
          "本の見た目を確認しながら決める画面\n\n" +
          "・書誌情報・組み方・目次・奥付・表紙・挿絵・登場人物一覧・書体\n\n" +
          "・左を変えると、右のプレビューが書き出しと同じ組版で追従\n\n" +
          "・表紙と裏表紙は、元イラストに題名や作者名を重ねて焼ける\n\n" +
          "・挿絵とページ分割は段落を選んで置く\n\n" +
          "・保存先は `設定/書籍/book.json`。そのまま書き出せる\n\n" +
          "原稿は書き換えない。AIは呼ばない。",
      },
      {
        kind: "action",
        command: "novelai.exportEpub",
        label: "EPUB出力",
        note: "試作",
        icon: "book",
        requiresWork: true,
        // **エディター内の書き出しボタンに一本化**（作者の指定、
        // 2026-09-04）。コマンド自体はエディターから使うので木には残す
        hiddenFromActionList: true,
        // 「まだ土台の段階です」と書いていたら、相談の束選びが
        // 「この段落は…」という本文の相談に当たってしまった
        // （二文字組みの「の段」で拾われる）。言い回しで避ける
        detail:
          "本文をEPUB3に組んで `.aiwriter/exports/` へ書き出す\n\n" +
          "・Kindle・honto などのリーダーで開ける\n\n" +
          "・縦書き・横書き、ルビ・傍点、目次、奥付\n\n" +
          "・表紙と裏表紙（題名を重ねて焼いた画像も使える）\n\n" +
          "・話の途中の挿絵とページ分割、登場人物一覧、同梱する書体\n\n" +
          "・書誌情報や挿絵の位置は `設定/書籍/book.json`\n\n" +
          "・EPUBエディターで編める。無ければ作品名で組む\n\n" +
          "原稿は書き換えない。AIは呼ばない。",
      },
    ],
  },

  {
    kind: "group",
    label: "資料管理",
    icon: "library",
    // 承認待ちの更新は、分類を開かないと気づけない。閉じたままでも見えるようにする
    counter: "pendingUpdates",
    entries: [
      {
        kind: "section",
        label: "資料抽出",
        icon: "wand",
        // 「設定資料更新分反映」がこの中にある。分類を開いた作者が、
        // どの小分類を開けばよいか印だけで辿れるようにする
        counter: "pendingUpdates",
        items: [
          {
            kind: "action",
            command: "novelai.extractSettings",
            label: "一括抽出",
            icon: "sparkle",
            requiresWork: true,
            usesAI: true,
            detail:
              "本文から人物・場所・能力・組織・世界観をまとめて抽出\n\n" +
              "・続けて設定資料集も作る\n\n" +
              "・種別ごとに実行するより一度で済む。最初はこれ",
          },
          {
            kind: "action",
            command: "novelai.extractSettingsEpisode",
            // 並ぶ「一括抽出」と見分けるため、「単話プロット」と同じ言い方（作者の答え 2026-12-24）。
            // ボタンの名前は補足に置く（ツールチップと、相談の目次に出る）
            label: "単話設定抽出",
            note: "原稿エディターでは［設定一括抽出］",
            icon: "sparkle",
            requiresWork: true,
            usesAI: true,
            detail:
              "開いている話だけをAIに読ませて、人物・場所・能力・組織・世界観をまとめて抽出\n\n" +
              "・話を開いてから押す。全話が1ファイルの原稿では、カーソルのある話だけ\n\n" +
              "・原稿エディターの［補助］→［設定一括抽出］、コマンドパレットの「設定一括抽出（この話）」と同じ",
          },
          // 種別ごとの抽出。AIへの問い合わせは絞らない（1回の応答に全種別が
          // 入っている）が、応答はチャンク単位でキャッシュされるため、
          // 2種類目からはAIを呼ばずに保存だけを行う。料金も待ち時間も増えない
          {
            kind: "action",
            command: "novelai.extractCharactersOnly",
            label: "人物抽出",
            icon: "person",
            requiresWork: true,
            usesAI: true,
            detail:
              "本文から登場人物だけを取り出して保存\n\n" +
              "・既にいる人物への変更は「設定資料更新分反映」へ回す\n\n" +
              "・「一括抽出」済みならAIは呼び直さない",
          },
          {
            kind: "action",
            command: "novelai.extractLocationsOnly",
            label: "場所抽出",
            icon: "location",
            requiresWork: true,
            usesAI: true,
            detail:
              "本文から場所だけを取り出して保存\n\n" +
              "・「一括抽出」済みならAIは呼び直さない",
          },
          {
            kind: "action",
            command: "novelai.extractAbilitiesOnly",
            // 呼び名は「能力」にそろえる（作者の判断 2026-11-02。設定資料パネルのタブも「能力」）
            label: "能力抽出",
            icon: "zap",
            requiresWork: true,
            usesAI: true,
            detail:
              "本文から能力だけを取り出して保存\n\n" +
              "・呼び方は作品に合わせる（スキル・魔法など）\n\n" +
              "・「一括抽出」済みならAIは呼び直さない",
          },
          {
            kind: "action",
            command: "novelai.extractOrganizationsOnly",
            label: "組織抽出",
            icon: "organization",
            requiresWork: true,
            usesAI: true,
            detail:
              "本文から組織だけを取り出して保存\n\n" +
              "・人物の所属からも拾う\n\n" +
              "・「一括抽出」済みならAIは呼び直さない",
          },
          {
            kind: "action",
            command: "novelai.extractWorldOnly",
            label: "世界観抽出",
            icon: "globe",
            requiresWork: true,
            usesAI: true,
            detail:
              "本文から世界観だけを取り出して保存\n\n" +
              "・「一括抽出」済みならAIは呼び直さない",
          },
          // **各話あらすじは資料抽出に置く**（作者の裁定、2026-09-23）。以前は
          // 広報支援にあったが、本文から作る資料で、読むのは「紹介文・
          // あらすじ閲覧」。章立て提案やサブタイトルの材料にもなる
          {
            kind: "action",
            command: "novelai.generateSynopses",
            label: "各話あらすじ",
            icon: "list-ordered",
            requiresWork: true,
            usesAI: true,
            detail:
              "話ごとの150字以内のあらすじ\n\n" +
              "・ファイル名が数字だけの話には15字以内のサブタイトル案も\n\n" +
              "・本文を変えていない話は作り直さない",
          },
          {
            kind: "action",
            command: "novelai.summarizeIntroductions",
            label: "人物紹介まとめ",
            icon: "person",
            requiresWork: true,
            usesAI: true,
            detail:
              "話ごとに書かれた紹介を、その人が何者かの1つにまとめる\n\n" +
              "・AIは1人に1回。本文は読み直さない\n\n" +
              "・前後を見て、使う人を選ぶ\n\n" +
              "・手で直した人物は変えない",
          },
          {
            kind: "action",
            command: "novelai.fillCharacterDetails",
            label: "読み・容姿の補完",
            icon: "symbol-color",
            requiresWork: true,
            usesAI: true,
            detail:
              "空いている読みと、髪・目・服装などの細目の案を本文から作る\n\n" +
              "・AIへ送るのは、外見が書いてありそうな所だけ\n\n" +
              "・根拠の文を見て、入れる物を選ぶ",
          },
          {
            kind: "action",
            command: "novelai.groupWorldItems",
            label: "世界観まとめ",
            icon: "list-tree",
            requiresWork: true,
            usesAI: true,
            detail:
              "細かく分かれた世界観の項目を、題材ごとの見出しの下にまとめる案を作る\n\n" +
              "・案を見て選ぶまで、設定資料は変わらない\n\n" +
              "・まとめても項目の中身は変わらず、あとから外せる\n\n" +
              "・本文は読み直さない",
          },
          {
            kind: "action",
            command: "novelai.unifyCharacters",
            label: "人物重複統合",
            icon: "merge",
            requiresWork: true,
            counter: "mergeCandidates",
            detail:
              "同じ人物が別々に登録されてしまった組をまとめる\n\n" +
              "・「リン」と「リンセップ・アウクト」など\n\n" +
              "・どちらの名前を残すかは作者が選ぶ",
          },
          {
            kind: "action",
            command: "novelai.applyPendingUpdates",
            // **名前は「設定資料」、中身はいまは人物だけ**（作者の裁定、
            // 2026-09-23 問11 B）。場所・組織などへ広げるのは別の作業で、
            // それまでは説明に「いまは人物だけ」と書いて名前と中身のずれを隠さない
            label: "設定資料更新分反映",
            icon: "check-all",
            requiresWork: true,
            counter: "pendingUpdates",
            detail:
              "抽出で見つかった既存人物への更新の反映\n\n" +
              "・いまは人物だけ（場所・組織などの更新は対象外）\n\n" +
              "内容を確認するまで書き換えない。",
          },
        ],
      },
      {
        kind: "section",
        label: "資料閲覧",
        icon: "book",
        items: [
          {
            kind: "action",
            command: "novelai.openSettingsPanel",
            label: "設定資料集閲覧",
            icon: "book",
            requiresWork: true,
            detail:
              "抽出した登場人物・能力・場所・組織・世界観の一覧\n\n" +
              "・その場で書き換えられる\n\n" +
              "・AIに項目を埋めさせる、相談する もできる",
          },
          {
            kind: "action",
            command: "novelai.openRelationGraph",
            label: "人物相関図",
            icon: "type-hierarchy",
            requiresWork: true,
            // 材料は抽出済みの関係・呼称・所属で、AIは呼ばない
            detail:
              "登場人物のつながりの図\n\n" +
              "・所属ごとに全員を並べた図と、1人を中心に見る図\n\n" +
              "・［印刷］は、渡す相手と話の範囲を選んでA4横の紙に\n\n" +
              "・人物詳細の「相関図」からは、その人を中心に開く\n\n" +
              "・材料は抽出済みの関係・呼称・所属だけ\n\n" +
              "AIは呼ばない。",
          },
          // 台詞の話者（設計書6.42.6。作者の答え 2027-01-01、D0270）。人物を見る物の並び
          {
            kind: "action",
            command: "novelai.openSpeakers",
            label: "台詞の話者",
            icon: "comment-discussion",
            requiresWork: true,
            detail:
              "全話の台詞と、話した人の一覧\n\n" +
              "・［話者の推定］でAIが話者を付ける。分からない台詞は「不明」のまま残る\n\n" +
              "・名前を押すと直せる。直した話者は、推定し直しても変わらない\n\n" +
              "・原稿は変わらない",
          },
          // 場所の略図（設計書6.93.10。作者の裁定 2026-10-09 夜）。相関図の隣に置く
          {
            kind: "action",
            command: "novelai.openLocationSketch",
            label: "場所の略図",
            icon: "map",
            requiresWork: true,
            detail:
              "場所どうしの位置を方角と距離で置いた図\n\n" +
              "・方角と距離がそろった所だけ決まった位置として描く\n\n" +
              "・足りない所は点線で仮に置き、手がかりの無い場所は棚に並べる\n\n" +
              "・点を引っ張って動かせる（場所の資料に残る）\n\n" +
              "・食い違う位置関係は赤い線。押すと提案パネルの行へ\n\n" +
              "AIは呼ばない。",
          },
          // 年表と作中時期・別筋登録は資料閲覧に置く（作者の指定、2026-09-23。
          // 「作品の年表は設定資料閲覧」。以前は執筆統計の隣だったが、書いた量の
          // 記録ではなく作品の中身を見る画面である）
          {
            kind: "action",
            command: "novelai.openChronicle",
            label: "年表",
            icon: "list-ordered",
            requiresWork: true,
            detail:
              "話数順と時系列順で並べた、話ごとの出来事\n\n" +
              "・人物・変化・能力・呼称・伏線・あらすじを1枚に\n\n" +
              "AIは呼ばない。",
          },
          {
            kind: "action",
            command: "novelai.editTimeline",
            label: "作中時期・別筋登録",
            icon: "calendar",
            requiresWork: true,
            detail:
              "年表を時系列順に並べるための、作中の時期と別の筋の登録\n\n" +
              "・時期は「十年前・火事の夜」など\n\n" +
              "・筋はIF編・夢・劇中劇",
          },
          {
            kind: "action",
            command: "novelai.openSynopsisDocs",
            // 小分類「資料閲覧」の下なので「閲覧」を落とした（2026-10-03。
            // 狭いサイドバーで切れないよう）。パレットの名前は「閲覧」を残す
            label: "紹介文・あらすじ",
            icon: "preview",
            requiresWork: true,
            // **感情曲線（盛り上がりの推移）はこの文書の中の一節**であって、
            // 独立した項目ではない。言葉がメニューのどこにも無く
            // 「盛り上がり曲線がどこにあるか分からない」（作者、2026-08-27）
            // となったので、ここに書いて検索で当たるようにする
            detail:
              "作品紹介文と各話あらすじのプレビュー\n\n" +
              "・synopsis.md\n\n" +
              "・感情曲線（各話の盛り上がりの推移）もこの中\n\n" +
              "・まだ無ければ、作る操作を案内",
          },
          /*
            **場面検索は資料閲覧に置く**（設計書6.19.10）。相談ではなく、
            本文を「見る」道具である——AIへ問いを投げるのではなく、当たりそうな
            箇所を並べて、押すとその箇所を開く。相談パネルの検索と同じ部品を使う。
          */
          {
            kind: "action",
            command: "novelai.searchScenes",
            label: "場面検索",
            note: "言葉で本文を探す",
            icon: "search",
            requiresWork: true,
            detail:
              "言葉で本文の場面を探し、押すとその箇所を開く\n\n" +
              "・例：「主人公が初めて剣を握った場面」\n\n" +
              "・ベクトル検索の準備が済んでいれば、言い回しが違っても意味で探す\n\n" +
              "・準備が無くても、語句一致で探す\n\n" +
              "AIは呼ばない。本文は書き換えない。",
          },
        ],
      },
    ],
  },

  {
    kind: "group",
    // **束の名前は「環境設定」**（2026-10-03。旧「統合小説執筆環境設定」、
    // その前は「拡張機能の設定」）。狭いサイドバーで「統合小説執筆…」と
    // 切れていた（作者の裁定「長い名前を短くする」）。この拡張機能の中の
    // メニューなので、製品名を落としても何の設定かは変わらない。
    // 作品ごとの決めごとは作品管理へ移したので、ここに残るのは拡張機能
    // 全体の設定（設定管理・AI）と、最初に一度だけ使う設定（初回設定。
    // 2026-09-24 B10③）である
    label: "環境設定",
    icon: "settings-gear",
    entries: [
      {
        kind: "action",
        command: "novelai.openExtensionSettings",
        label: "設定管理",
        icon: "settings",
        requiresWork: false,
        detail:
          "文字数の数え方・執筆目標・AIの応答待ち時間などの設定\n\n" +
          "・この拡張機能の設定だけを絞り込んで出す",
      },
      /*
        **設定管理へしまう**（作者の指定、2026-09-13。設計書6.56.3）。

        「確認省略解除」（旧「訊かない確認の見直し」）は、押す機会がめったに無い
        後始末である。表に出しておくと、日々使う操作の中に混ざって
        目が滑る（4つの設定を移したときと同じ判断）。

        **消さずに、しまう。** コマンドパレットからは今までどおり呼べ、
        設定管理の `novelai.confirm.remembered` の説明からも押せる。
      */
      {
        kind: "action",
        command: "novelai.manageConfirmSkips",
        hiddenFromActionList: true,
        label: "確認省略解除",
        icon: "question",
        requiresWork: false,
        detail: "「以降は訊かない」にした確認を、また訊くように戻す",
      },
      {
        kind: "section",
        label: "AI",
        icon: "hubot",
        items: [
          {
            kind: "action",
            command: "novelai.setupAI",
            label: "AI設定",
            icon: "settings-gear",
            requiresWork: false,
            detail:
              "使うAIとモデルの選択\n\n" +
              "・手元で動く Ollama・LM Studio や、Gemini・さくらのAI・ChatGPT・Claude などから選ぶ",
          },
          {
            kind: "action",
            // **詳細メニューには出さない**（設定管理へ移した。設計書6.56.3）
            hiddenFromActionList: true,
            command: "novelai.assignFeatureAI",
            label: "機能別AI割当",
            icon: "list-selection",
            requiresWork: false,
            detail:
              "機能ごとに使うAIを分ける\n\n" +
              "・割り当てない機能は、AI設定で選んだ既定のAIを使う\n\n" +
              "・いちばん重い設定資料の抽出は手元の無料AI（Ollama）で実用になる",
          },
          {
            kind: "action",
            command: "novelai.testAI",
            label: "AI接続確認",
            icon: "plug",
            requiresWork: false,
            detail:
              "設定したAIに接続できるかの確認\n\n" +
              "・抽出が失敗するときは、まずここ",
          },
          {
            kind: "action",
            command: "novelai.unloadLocalModels",
            label: "手元のAIモデル解放",
            icon: "debug-disconnect",
            requiresWork: false,
            detail:
              "Ollama・LM Studio で読み込み中のモデルを、メモリーから解放する\n\n" +
              "・AIを使っていないのにパソコンが重いとき、メモリーが足りないときに使う",
          },
          {
            kind: "action",
            command: "novelai.manageTypoLearning",
            label: "誤字の学習用データ",
            icon: "database",
            requiresWork: false,
            detail:
              "誤字脱字の指摘を適用・無視した分を、このパソコンに貯める\n\n" +
              "・初めは停止。貯めるだけで、学習はしない",
          },
          {
            kind: "action",
            // **詳細メニューには出さない**（設定管理へ移した。設計書6.56.3）
            hiddenFromActionList: true,
            command: "novelai.selectOllamaExecutable",
            label: "Ollama実行ファイル位置",
            icon: "folder-opened",
            requiresWork: false,
            detail:
              // Mac・Linux の実行ファイルに .exe は付かない
              `${isWindowsHost() ? "ollama.exe" : "ollama"} の場所の指定\n\n` +
              "・Ollamaを自動で見つけられないときに使う",
          },
          // 流し受信の入切は、0.43.x で配布版の設定
          // `novelai.ollama.streaming` になった。開発ビルド限定の
          // 切り替えボタンは 0.45.0 で撤去（設計書6.63.1）
        ],
      },
      /*
        **別のパソコンの手元のAI**（設計書6.78の18。名前はモバイル版と同じ）。「AI」の段に混ぜると
        ［接続の確認］が［AI接続確認］の真下に並び、どちらを押すのか見分けられない。
        見出しで「別のパソコン」の話だと分かるよう、段を分けた
      */
      {
        kind: "section",
        label: "別のパソコンのAI",
        icon: "remote",
        items: [
          {
            kind: "action",
            command: "novelai.registerRemoteAi",
            label: "パソコンの登録",
            icon: "add",
            requiresWork: false,
            detail:
              "別のパソコンの手元のAIを、このパソコンの代わりに使う\n\n" +
              "・Tailscale のアドレス（https://〜.ts.net）だけ\n\n" +
              "・種類ごとに1台",
          },
          {
            kind: "action",
            command: "novelai.checkRemoteAi",
            label: "接続の確認",
            icon: "plug",
            requiresWork: false,
            detail: "登録したパソコンに接続できるかの確認\n\n・モデルの一覧を問い合わせるだけで、本文は送らない",
          },
          {
            kind: "action",
            command: "novelai.unregisterRemoteAi",
            label: "登録の解除",
            icon: "close",
            requiresWork: false,
            detail: "登録をやめて、このパソコンの手元のAIに戻す",
          },
        ],
      },
      /*
        **最初に一度だけ使う設定を、ここへ畳む**（作者の裁定、2026-09-24
        B10③）。導入（画面からは外したまま）・チューニング・書庫へのまとめ。
        毎日押すものではないのに、日々の操作と同じ高さに並んでいた。

        **GitHub初期設定は作品管理に残す。** 作者が作品管理の下を探して
        見つけられなかった実績がある（設計書5.7.9「入口は、その操作を
        したくなる場所に置く」）。
      */
      {
        kind: "section",
        label: "初回設定",
        icon: "rocket",
        items: [
          {
            kind: "action",
            // **詳細メニューには出さない**（設定管理へ移した。設計書6.56.3）
            hiddenFromActionList: true,
            command: "novelai.runFullSetup",
            label: "セットアップ",
            note: "必要なものを入れる",
            icon: "checklist",
            requiresWork: false,
            detail:
              "足りないものを一覧で見せて、選んだものを入れる\n\n" +
              "・Ollama本体・会話モデル・埋め込みモデル・Git・GitHub CLI\n\n" +
              "・それぞれ何のために要るのかも並べる\n\n" +
              "・入れる前に、何を・どれだけ取得するかを必ず確認\n\n" +
              "拡張機能を入れただけでは、AIを使う機能は動かない。",
          },
          {
            kind: "action",
            // **詳細メニューには出さない**（設定管理へ移した。設計書6.56.3）
            hiddenFromActionList: true,
            command: "novelai.setupOllama",
            label: "Ollama導入",
            icon: "cloud-download",
            requiresWork: false,
            detail:
              "無料でオフラインでも使えるOllamaの導入案内\n\n" +
              "・入っているか・起動しているか・モデルがあるかを順に確認\n\n" +
              "・足りないものだけを案内",
          },
          {
            kind: "action",
            // **詳細メニューには出さない**（設定管理へ移した。設計書6.56.3）
            hiddenFromActionList: true,
            command: "novelai.setupLmStudio",
            label: "LM Studio導入",
            icon: "cloud-download",
            requiresWork: false,
            detail:
              "鍵も課金も要らない、もう1つの手元のAIの導入案内\n\n" +
              "・起動・サーバーの開始・モデルの読み込みはLM Studioの画面で\n\n" +
              "・手順を案内して、できたところで再確認する",
          },
          {
            kind: "action",
            command: "novelai.measureContext",
            label: "AIチューニング",
            note: "測って設定を合わせる",
            icon: "symbol-ruler",
            requiresWork: false,
            usesAI: true,
            detail:
              "そのモデルが実際に読める長さと、必要な待ち時間の実測\n\n" +
              // **押してから選ぶ**（作者の依頼、2026-09-13）。読める長さは
              // 数分、書ける長さは遅いモデルで1時間以上かかる
              "・押すと「読める長さだけ」「書ける長さだけ」「両方」から選ぶ\n\n" +
              "・読める長さだけなら数分\n\n" +
              "・測った値は、いま選んでいるモデルの設定として記録する\n\n" +
              "・有料AIでは実行前に見込みを出す",
          },
          {
            kind: "action",
            command: "novelai.showTuningStats",
            // 2026-10-03 に「AIチューニング実測一覧」から短くした（狭い
            // サイドバーで切れていた）。チューニングは測ることなので「実測」は重なる
            label: "AIチューニング一覧",
            icon: "graph",
            requiresWork: false,
            // **AIの印は付けない。** 測った値を並べるだけで、AIを呼ばない
            // （有料AIでも料金は出ない）
            detail:
              "AIチューニングで測った値の、モデルごとの一覧\n\n" +
              "・出力の速い順に並ぶ\n\n" +
              "測り直さない。AIは呼ばない。",
          },
          {
            kind: "action",
            command: "novelai.forgetTuning",
            // 2026-10-03 に「AIチューニング記録削除」から短くした。消すのは
            // 測った記録だけ（説明の1行目に書いてある）
            label: "AIチューニング削除",
            icon: "trash",
            requiresWork: false,
            // 記録を消すだけで、AIは呼ばない
            usesAI: false,
            detail:
              "測った記録をモデルごとに消す\n\n" +
              "・同梱の値は消せない（測り直すと上書きされる）",
          },
          // **散らばった作品を1つの書庫へ寄せる道**（設計書5.7.10）。
          // すでに作品ごとに分けて置いている作者のための入口で、一度寄せれば
          // 二度は押さない。以前は GitHub初期設定の隣にあったが、2026-09-24 に
          // 初回設定へ畳んだ（B10③）。説明の2行目で GitHub初期設定へつなぐ
          {
            kind: "action",
            command: "novelai.mergeIntoLibrary",
            label: "書庫集約",
            icon: "library",
            requiresWork: false,
            detail:
              "別々の場所の作品を1つの書庫（フォルダー）へコピーする\n\n" +
              "・そのあと「GitHub初期設定」で書庫まるごとを1リポジトリに\n\n" +
              "元のフォルダーは消さない。",
          },
        ],
      },
      {
        kind: "section",
        // **「相談で使う検索」では、何が起きるのか分からない**
        // （作者の指摘、2026-08-19）。検索は手段であって、
        // 作者が得たいのは**相談の答えがよくなること**である
        label: "AI相談強化",
        icon: "search-fuzzy",
        items: [
          {
            kind: "action",
            // **詳細メニューには出さない**（設定管理へ移した。設計書6.56.3）
            hiddenFromActionList: true,
            command: "novelai.setupVectorSearch",
            // 補足の「ベクトルDB」は外した。名前の「ベクトル検索」が同じことを言う
            // （作者の裁定、2026-09-23 問9 A。「ベクトル探索」ではなく、
            // 索引の2つと同じ「検索」に揃えた）
            label: "ベクトル検索準備",
            icon: "search-fuzzy",
            requiresWork: false,
            detail:
              "質問に近い場面を本文・設定資料・あらすじから探して渡す仕組み\n\n" +
              "・入れなくても語句一致で探す\n\n" +
              "・入れると言い換えでの質問にも当たりやすくなる\n\n" +
              "・モデルの取得（約1.2GB）と作品ごとの索引づくりが要る\n\n" +
              "・性能の低いパソコンでは入れないままでよい",
          },
          {
            kind: "action",
            // **詳細メニューには出さない**（設定管理へ移した。設計書6.56.3）
            hiddenFromActionList: true,
            command: "novelai.buildVectorIndex",
            label: "検索索引作成／更新",
            icon: "database",
            requiresWork: true,
            detail:
              "作品の本文・設定資料・あらすじから索引を作る\n\n" +
              "・変わっていない場面は作り直さない\n\n" +
              "・手元のOllamaで行う。料金はかからない",
          },
          {
            kind: "action",
            // **詳細メニューには出さない**（設定管理へ移した。設計書6.56.3）
            hiddenFromActionList: true,
            command: "novelai.clearVectorIndex",
            // 名前は「検索索引作成／更新」と対にしておく。
            // 片方だけ言い回しを変えると、並べたときに対応が見えない
            // （「／」はどちらか一方をする、「・」は両方をする——作者の裁定、
            // 2026-09-23 問10 A）
            label: "検索索引削除",
            icon: "trash",
            requiresWork: true,
            // **「置き場所を空けます」では、押す判断ができない**
            // （作者の指摘、2026-08-19）。作者が知りたいのは
            // 「消すと何が悪くなるか」と「元へ戻せるか」である
            detail:
              "この作品の索引を消す\n\n" +
              "・相談は語句一致に戻る（言い換えで見つけにくくなる）\n\n" +
              "・削除するのは、空き容量が足りないときと、索引が破損したとき\n\n" +
              "・いつでも作り直せる\n\n" +
              "本文・設定資料・あらすじは何も変わらない。",
          },
        ],
      },
    ],
  },

  {
    kind: "group",
    label: "ヘルプ",
    icon: "question",
    entries: [
      /*
        **いちばん上は使い方。** 以前は作家タイプ診断を先頭に置いていた
        （はじめて開いた人の入口。設計書6.90）が、作品執筆の「相談・助言」
        （2026-09-24 までは「執筆支援」の中）へ移した（作者の裁定、2026-09-23 問3 A）。はじめての人への案内は
        「使い方」の説明に残してある。何ができるのかを一望したい人が来る
      */
      {
        kind: "action",
        command: "novelai.openManual",
        label: "使い方",
        note: "マニュアル",
        icon: "book",
        requiresWork: false,
        detail:
          "この拡張機能でできることを1つの文書にまとめて開く\n\n" +
          "・作品づくりの流れ・全部の操作・画面の説明\n\n" +
          "・いま入っているバージョンに合わせて作る\n\n" +
          // **はじめての人の入口を、ここにも残す**（作者の裁定、2026-09-23
          // 問3 A）。作家タイプ診断をヘルプから移したので、ヘルプを開いた
          // はじめての人が「何から始めるか」の道を見失わないようにする
          "・はじめてなら「作品執筆 › 相談・助言 › 作家タイプ診断」から\n\n" +
          "保存はしない（閉じてよい）。",
      },
      // 場面別案内（作者の依頼、2026-09-23）。中身は相談の「画面で案内して
      // もらう」と同じ手順書き（`features/sceneGuide.ts`）。作品の要否は場面ごと
      {
        kind: "action",
        command: "novelai.openSceneGuide",
        label: "場面別案内",
        icon: "map",
        requiresWork: false,
        detail:
          "場面を選ぶと、押す場所を順に光らせて案内する\n\n" +
          "・新作の始め方・原稿の登録・推敲・矛盾・投稿の準備・読者など\n\n" +
          "・案内は相談パネルに出る。押すのは作者（代わりに押すこともできる）\n\n" +
          "・作品が要る場面は、作品を登録してから\n\n" +
          "AIは呼ばない。",
      },
      {
        kind: "action",
        command: "novelai.showLog",
        label: "ログ表示",
        icon: "output",
        requiresWork: false,
        detail:
          "AIが返したエラーの詳細の記録\n\n" +
          "・抽出が失敗して理由が分からないときに開く",
      },
      // ログ表示の隣に置く（設計書8.5）。ログを見て困ったら、そのまま報告へ進める
      {
        kind: "action",
        command: "novelai.exportIssueReport",
        label: "障害報告用の記録",
        icon: "report",
        requiresWork: false,
        detail:
          "不具合を伝えるための記録を、テキスト1枚に書き出す\n\n" +
          "・前半の要約は Discord の /不具合報告 の欄にそのまま貼れる\n\n" +
          "・後半はログの該当行。ファイルごと添付する\n\n" +
          "・原稿の本文・AIの応答・人物名・作品名・鍵は伏せる\n\n" +
          "・書き出す前に、入れるものと伏せるものを確認できる\n\n" +
          "外へは送らない。貼るのは作者。",
      },
      // 障害報告の隣に置く（1.0.0）。記録を貼る先の /不具合報告 もこのサーバーにある
      {
        kind: "action",
        command: "novelai.openCommunity",
        label: "コミュニティ",
        note: "Discord",
        icon: "organization",
        requiresWork: false,
        detail:
          "使う人どうしの Discord のサーバーを、ブラウザで開く\n\n" +
          "・使い方の質問・不具合の報告（/不具合報告）・機能の提案ができる\n\n" +
          "開くだけで、作品や原稿は送らない。",
      },
      {
        kind: "action",
        command: "novelai.openChatLog",
        label: "相談ログ",
        icon: "comment-discussion",
        requiresWork: true,
        detail:
          "AIとの相談のやり取りの記録\n\n" +
          "・何を材料にAIが何を答えたかを後から確認できる\n\n" +
          "・渡した場面・検索語・所要時間つき\n\n" +
          "・原稿の一部を含む\n\n" +
          "・残さないなら設定 `novelai.chatLog.enabled` を切る\n\n" +
          "GitHubへは送らない。",
      },
      {
        kind: "action",
        command: "novelai.diagnoseWeb",
        label: "動作診断",
        note: "ブラウザ版の確認用",
        icon: "pulse",
        requiresWork: false,
        // **手元のVS Codeでは出さない**（作者の指定、2026-08-26）。
        // ブラウザ版で保存できないときの切り分けに作ったもので、手元では
        // 出番が無い。手元で要るときはコマンドパレットから呼べる
        browserOnly: true,
        // **ブラウザ版の詳細メニューからも外す**（作者の書き込み「削除で」、
        // 2026-09-23）。コマンドは残し、コマンドパレットから呼ぶ。
        // `browserOnly` は残す——相談へ渡す機能の一覧（手元では出さない）が見る
        hiddenFromActionList: true,
        detail:
          "いまの環境でファイルに何ができるかを実際に試す\n\n" +
          "・フォルダーを作る・書く・読む・移す・消す\n\n" +
          "・使い捨ての場所で試して、終わったら消す\n\n" +
          "・ブラウザ版で保存できないときの原因調べに使う\n\n" +
          "原稿には触らない。",
      },
      // **一番下に置く**（作者の指定、2026-08-16）。
      // 版を見るのは不具合を伝えるときだけで、日々の作業では使わない
      {
        kind: "action",
        command: "novelai.showVersion",
        label: "バージョン確認",
        icon: "info",
        requiresWork: false,
        detail:
          "この拡張機能のバージョンと、いまの環境の表示\n\n" +
          "・VS Codeのバージョン・選んでいるAI・意味検索の入切\n\n" +
          "・そのまま貼り付けられる形でコピーできる\n\n" +
          "・変更履歴もここから開ける",
      },
    ],
  },

];


// 0.45.0 まで、この下に「テスト中」の分類を機械的に足していた
// （`docs/実機確認リスト.md` から作った写し）。統合テストと機械の確認が
// 育ち、F5の道具ごと撤去した（作者の指示、2026-09-10。設計書6.26）。

// 「設定情報を表示」（novelai.showSettingsForTerm）はここに置かない。
// 本文にカーソルを置いた状態で実行する操作なので、操作メニューから押しても
// 対象が定まらず動かない。本文の右クリックメニューにだけ出す。
// 取り込み（gitPull）と送信（gitPush）も置かない。「同期」の中から選べる。

/**
 * 表示する分類を選ぶ。
 *
 * 作品が1つも登録されていないと、作品を要する操作は押しても
 * 「作品が登録されていません」と言われるだけなので出さない。
 * 押せないボタンを並べても、作者には理由が分からない。
 * 中身が空になった小分類・分類も出さない。
 */
/**
 * 作品が無いときに、作品を必要とする操作をどう扱うか。
 *
 * **消さずに出して、押せなくする**（作者の指示、2026-08-17）。
 *
 * 以前は消していた。そのため作品を登録していない状態では、
 * 6つある分類のうち**3つが丸ごと消え**（執筆データ・執筆AI支援・資料管理）、
 * 残る操作は13件だけだった。**初めて使う人には、そもそも何ができる
 * 拡張機能なのかが分からない。**
 *
 * 押せない項目には理由を添える。**「使えない」だけでは、どうすれば
 * 使えるのかが分からない。**
 */
export const REQUIRES_WORK_HINT = "作品を登録すると使えます";

/** 対応する Rittoku IME があるか。`extension.ts` が確かめてから入れる。入れない所（MCP・試験）では無いものとして扱う */
let workLearningAvailable = false;

/** 変わったら true（メニューを作り直す） */
export function setWorkLearningAvailable(available: boolean): boolean {
  const changed = workLearningAvailable !== available;
  workLearningAvailable = available;
  return changed;
}

/**
 * その操作を、いまの環境の操作メニューに出すか。
 *
 * **出す・出さないをここだけで決める。** 画面（`getChildren`）とAIへ渡す
 * 機能の一覧（`featureGuide`）の両方が通るので、片方だけ直して
 * 「メニューに無い操作をAIが案内する」形にしない。
 */
export function isItemVisibleInRuntime(
  item: ActionItem,
  runtimeAllowsProcesses: boolean
): boolean {
  // 外部プロセスを起動できる＝手元のVS Code
  if (item.browserOnly && runtimeAllowsProcesses) return false;
  if (item.needsWorkLearning && !workLearningAvailable) return false;
  // **ブラウザ版で使えない操作は隠す**（作者の裁定、2026-10-31「ブラウザー版も
  // 隠す」。設計書5.8.5）。押せなくして理由を出す受け皿（`isActionEnabled`・
  // `explainDisabled`）は、キー割り当てなどから直に呼ばれたときのために残す
  return isCommandAvailableInRuntime(item.command, runtimeAllowsProcesses);
}

/**
 * そのモードでメニューの画面に並べない操作（`shownInModes`）。
 *
 * **画面に出すかどうかだけ**の話なので、`isItemVisibleInRuntime` には混ぜない。
 */
export function commandsHiddenForMode(mode: WorkMode): Set<string> {
  const hidden = new Set<string>();
  const visit = (item: ActionItem): void => {
    if (item.shownInModes && !item.shownInModes.includes(mode)) {
      hidden.add(item.command);
    }
  };
  for (const group of ACTION_TREE) {
    for (const entry of group.entries) {
      if (entry.kind === "action") visit(entry);
      else entry.items.forEach(visit);
    }
  }
  return hidden;
}

/** 分類・小分類の中身を、いまの環境に合わせて絞る */
export function visibleEntries<T extends ActionItem | ActionSection>(
  entries: readonly T[],
  runtimeAllowsProcesses: boolean
): T[] {
  return entries.filter(
    (entry) =>
      entry.kind !== "action" ||
      isItemVisibleInRuntime(entry, runtimeAllowsProcesses)
  );
}

/**
 * その操作をいま押せるか。
 *
 * **編集者モードでは、本文の校正・校閲だけを押せる**（設計書5.6）。
 * 消さずに押せなくするのは、既存の「作品を登録すると使えます」と同じ考えで、
 * **何ができないのかが見えないと、編集部は壊れていると思う**ためである。
 */
export function isActionEnabled(
  item: ActionItem,
  hasWork: boolean,
  mode: WorkMode = "author",
  /** 外部プロセス（git・Ollama）を起動できる環境か。既定はできる扱い（手元） */
  runtimeAllowsProcesses = true
): boolean {
  if (!isCommandAllowed(item.command, mode)) return false;
  if (!isCommandAvailableInRuntime(item.command, runtimeAllowsProcesses)) {
    return false;
  }
  return hasWork || !item.requiresWork;
}

/**
 * 押せない（か、灰色にする）理由。**「使えない」だけでは、どうすればよいか分からない**
 *
 * **4つ目の理由（AI に届かない。設計書6.120）だけは押せる。** `isActionEnabled` は
 * true のままで、画面は灰色に描くが押す口（command）を残す。押すとその場で確かめ直し、
 * だめなら理由と次の操作を出す（作者の決め 2026-11-30「灰色で残し、押すと理由と次の操作」）。
 * 先の3つ（編集者モード・ブラウザ版・作品未登録）が当たれば、そちらを出す。
 *
 * @param aiGray AI を使う項目の灰色の理由を引く口。既定は見張りが置いた判定
 *   （`core/aiReachability.ts`。見張りが動いていなければ何も灰色にしない）
 */
export function disabledHint(
  item: ActionItem,
  hasWork: boolean,
  mode: WorkMode = "author",
  runtimeAllowsProcesses = true,
  aiGray: (command: string) => AiGrayReason | undefined = aiGrayReasonOfCommand
): string | undefined {
  if (!isCommandAllowed(item.command, mode)) return EDITOR_BLOCKED_HINT;
  if (!isCommandAvailableInRuntime(item.command, runtimeAllowsProcesses)) {
    return PROCESSES_BLOCKED_HINT;
  }
  if (!hasWork && item.requiresWork) return REQUIRES_WORK_HINT;
  if (item.usesAI) {
    const reason = aiGray(item.command);
    if (reason) return AI_GRAY_HINTS[reason];
  }
  return undefined;
}

/** その理由が「AI に届かない」の灰色（押せる灰色）か */
export function isAiGrayHint(hint: string | undefined): boolean {
  return (
    hint !== undefined &&
    (Object.values(AI_GRAY_HINTS) as string[]).includes(hint)
  );
}

/**
 * 押せない理由に、次に取れる手を添える。
 *
 * **理由だけでは動けない。** 作品が無いなら登録の道を、
 * 編集者モードなら「作者の環境で」を、ブラウザ版なら代わりの道を言う。
 */
export function explainDisabled(
  item: ActionItem,
  hint: string | undefined
): string {
  if (hint === EDITOR_BLOCKED_HINT) return describeBlocked(item.command);
  if (hint === PROCESSES_BLOCKED_HINT) {
    return describeProcessesBlocked(item.command);
  }
  for (const [reason, text] of Object.entries(AI_GRAY_HINTS)) {
    if (hint === text) return AI_GRAY_NEXT_STEPS[reason as AiGrayReason];
  }
  return "「作品一覧」の「フォルダー登録」または「新規作品を作成」から登録。";
}

/** 木の中の操作をすべて取り出す（テストと整合性の確認用） */
export function allActions(): ActionItem[] {
  return ACTION_TREE.flatMap((group) =>
    group.entries.flatMap((entry) =>
      entry.kind === "section" ? entry.items : [entry]
    )
  );
}

/** コマンドIDから操作を引く。木に無ければ undefined */
export function findAction(command: string): ActionItem | undefined {
  return allActions().find((item) => item.command === command);
}

/**
 * ラベルとコマンドIDだけの一覧（設計書6.104。0.75.6）。
 *
 * AI の答えの中で名指しされた項目を拾う（`core/menuMentions.ts`）ときの
 * 照合先である。**作者モードはこの木だけで足りる**——メニューの分類も探す欄も、
 * この木から作る。編集者の手順にしか無い項目は `menuPath.ts` の `guideMenuEntries` が足す。
 */
export function menuEntries(): { label: string; command: string }[] {
  return allActions().map((item) => ({
    label: item.label,
    command: item.command,
  }));
}

/**
 * 前提の1行（相談・マニュアル・画面で同じ文を使う）。
 *
 * **代わりの道の名前は、木から引く。** ここで書き写すと、あちらの名前を
 * 変えたときにこの1行だけが古くなる（`stepMenu.ts` と同じ考え方）。
 */
export function prerequisiteNoteOf(item: ActionItem): string {
  const alternative = item.insteadOf
    ? findAction(item.insteadOf.command)
    : undefined;
  return prerequisiteNote({
    needs: item.needs,
    // 名前から外した補足（「事実の照合」）も戻す。名前だけでは
    // 「矛盾検知」が2つ並んで見分けられない
    ...(alternative
      ? {
          alternativeLabel: alternative.note
            ? `${alternative.label}（${alternative.note}）`
            : alternative.label,
        }
      : {}),
  });
}
