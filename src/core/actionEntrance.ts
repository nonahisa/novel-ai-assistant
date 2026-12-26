import { ACTION_TREE, type ActionItem } from "./actionTree";
import { SHOWN_THOUGH_HIDDEN } from "./mainMenuModel";
import { activeModeForGuide, type WorkMode } from "./editorMode";
import { keysForHost } from "./keyLabels";

/**
 * 詳細メニューに**出さない**操作（`hiddenFromActionList`）の、実際の入口
 * （設計書6.56.3）。
 *
 * **マニュアル（`openManual.ts`）と相談の目次（`featureGuide.ts`）が同じものを
 * 引く。** 以前はマニュアルだけが入口を添え、相談の目次は外す前の分類の下に
 * 名前を並べたままだった。AIはそれを写して「詳細メニューの『原稿整備』→
 * 『ルビ付与』」と案内し、作者が開いても見つからなかった（0.86.10 の担当の報告）。
 * 2か所に書くと片方だけ古くなるので、ここ1か所に置く。
 *
 * **どこにあるかは、手で書かずに導く。** 印があってもメニューに並べる操作
 * （`SHOWN_THOUGH_HIDDEN`）は、`ACTION_TREE` の分類から場所を引く。ほかは
 * 設定管理の説明のリンクから使う操作である。
 * 導き方では当てられない入口だけを `SPECIAL_ENTRANCES` に書く。
 */
export interface ActionEntrance {
  /**
   * 入口のまとまり（相談の目次で、同じ入口の操作を1行にまとめる見出し）。
   * 目次は毎回送るので、操作ごとに長い案内を付けると伸びすぎる
   */
  place: string;
  /** 入口の案内（マニュアルと説明の束に出す。括弧は付けない） */
  text: string;
}

/** メニューの中の場所（「作品執筆 → 相談・助言」）。分類の名前を書き写さず、並びの元から引く */
function placeInMenu(command: string): string {
  for (const group of ACTION_TREE) {
    for (const entry of group.entries) {
      if (entry.kind === "action") {
        if (entry.command === command) return group.label;
      } else if (entry.items.some((item) => item.command === command)) {
        return `${group.label} → ${entry.label}`;
      }
    }
  }
  throw new Error(`${command} が操作の一覧にありません`);
}

/** 原稿エディターの中にある操作のまとまり（目次の見出し） */
const IN_MANUSCRIPT_EDITOR = keysForHost("原稿エディター（上の列・右クリック）");

/**
 * 導き方では当てられない入口（作者の指定、2026-09-03）。
 *
 * 導き方で足りるのは、メニューの中にある操作だけ。
 * **入口がメニューの外にある操作**は当てられない——導きに
 * 任せると「設定管理の説明のリンクから」と、存在しない道を書いてしまう。
 *
 * **例外はここへ集める。** 説明文（`detail`）へ書き足す手もあるが、detail は
 * メニューのホバーにも出るので、入口の一文が3か所に散らばることになる。
 */
const SPECIAL_ENTRANCES: Readonly<Record<string, ActionEntrance>> = {
  // 相談の画面だけは入口がメニューの外にある——横の細いパネル（本文の
  // 右クリックから開く）の「メインに表示」ボタンが、大きく開くいちばん近い道
  "novelai.openChatPanel": {
    place: "「AIに相談」パネルの「メインに表示」",
    text:
      "横の「AIに相談」パネルの「メインに表示」ボタンから。" +
      `メニューの「${placeInMenu("novelai.openChatPanel")}」にもあります`,
  },
  // 入口をエディターの中へ一本化した（作者の指定、2026-09-04）
  "novelai.exportEpub": {
    place: "EPUBエディターの中",
    text: "EPUBエディターの中の「EPUBを書き出す」ボタンから",
  },
  /*
    **2026-09-23 のメニューの組み直しで画面から外したもの**（作者の裁定）。
    どれも入口がメニューの外（原稿エディター・作家タイプ診断・矛盾検知の中）にある。
  */
  "novelai.openSceneMemos": {
    place: IN_MANUSCRIPT_EDITOR,
    text:
      keysForHost("原稿エディターの右クリックから。") +
      `メニューの上の「校正・メモ」と「${placeInMenu("novelai.openSceneMemos")}」にもあります`,
  },
  "novelai.openVertical": {
    place: IN_MANUSCRIPT_EDITOR,
    text: keysForHost("原稿エディターの上の列の［表示］→［縦書きにする］か、普通のエディターの右クリックから"),
  },
  "novelai.readManuscriptAloud": {
    place: IN_MANUSCRIPT_EDITOR,
    text: "原稿エディターの上の列の［出力］→［読み上げ］から",
  },
  "novelai.dictationClean": {
    place: IN_MANUSCRIPT_EDITOR,
    text: "原稿エディターの上の列の［入力］→［口述］→［整える］から。普通のエディターではコマンドパレットから",
  },
  "novelai.addRuby": {
    place: IN_MANUSCRIPT_EDITOR,
    text: keysForHost("原稿エディターの上の列の［補助］→［ルビ］か、右クリックから"),
  },
  "novelai.addEmphasis": {
    place: IN_MANUSCRIPT_EDITOR,
    text: keysForHost("原稿エディターの上の列の［補助］→［傍点］か、右クリックから"),
  },
  "novelai.copyForPosting": {
    place: IN_MANUSCRIPT_EDITOR,
    text:
      keysForHost("原稿エディターの上の列の［出力］→［投稿］→「コピー（投稿サイト用）」か、右クリックから。") +
      `メニューの「${placeInMenu("novelai.copyForPosting")}」にもあります`,
  },
  "novelai.setAdvicePolicy": {
    place: "「作家タイプ診断」の中",
    text: "「作家タイプ診断」の「助言の受け方」から。コマンドパレットにもあります",
  },
  "novelai.setAuthorReaderType": {
    place: "「作家タイプ診断」の中",
    text: "「作家タイプ診断」の「読者としての好み」から。コマンドパレットにもあります",
  },
  "novelai.checkFactContradictions": {
    place: "「矛盾検知」の中",
    text: "「矛盾検知」を押して「話どうしの照合だけ」を選ぶ。コマンドパレットにもあります",
  },
  /*
    **導き方では「設定管理の説明のリンクから」と、無い道を書いていたもの**
    （0.86.10 の担当の報告を受けて見直した、2026-09-25）。どれも入口は
    別の画面の中のボタンである（`actionList.ts` の各項目の注記のとおり）
  */
  "novelai.renameCharacter": {
    place: "「名前点検」の画面",
    text: "「名前点検」の画面の「付け替える」から。コマンドパレットにもあります",
  },
  "novelai.applyRenameToRecords": {
    place: "人物名変更が済んだときの知らせ",
    text: "人物名変更が済んだときの知らせのボタンから。コマンドパレットにもあります",
  },
  "novelai.openTargetSheet": {
    place: "「ターゲット読者」の中",
    text: "「ターゲット読者」の「いまの材料でシートを作り直す」から",
  },
  "novelai.showThreeCircles": {
    place: "「ターゲット読者」の中",
    text: "「ターゲット読者」で作るシートの「3つの輪」の節に出ます",
  },
  "novelai.diagnoseWeb": {
    place: "コマンドパレット",
    text: "コマンドパレットから。ブラウザ版の確かめ用",
  },
};

/** メニューの分類の中から使う操作 */
function fromMenu(command: string): ActionEntrance {
  const place = `メニューの「${placeInMenu(command)}」`;
  return { place, text: `${place}から` };
}

/** 設定管理の説明のリンクから使う操作 */
const FROM_SETTINGS: ActionEntrance = {
  place: "設定管理の説明のリンク",
  text: "設定管理の説明のリンクから",
};

/**
 * モードを切り替えるとメニューに出る操作（`shownInModes`）の入口。
 *
 * 作者モードで「校閲終了・返却」（編集者モードだけに出る）を「メニューの
 * 『編集者連携』に」と案内すると、作者が開いても見つからない（2026-11-01）。
 * どのモードで出るかを言い、切り替える所も添える。
 */
function entranceInOtherMode(shownIn: WorkMode): ActionEntrance {
  const name = shownIn === "editor" ? "編集者モード" : "作者モード";
  return {
    place: `${name}のメニュー`,
    text: `${name}のメニューから（「作者／編集者切替」で切り替えます）`,
  };
}

/**
 * 実際の入口。**詳細メニューに出る操作なら undefined**（入口は詳細メニューそのもの）。
 *
 * `mode` はいまの環境のモード。省けば `activeModeForGuide()`（`extension.ts` が起動時と
 * 切り替えのときに入れる。MCP など入れない所では作者モード）。**画面に並べるかの規則は
 * 詳細メニューと同じ**（`commandsHiddenForMode` の `shownInModes`）。
 */
export function entranceOf(
  action: ActionItem,
  mode: WorkMode = activeModeForGuide()
): ActionEntrance | undefined {
  if (action.shownInModes && !action.shownInModes.includes(mode)) {
    return entranceInOtherMode(action.shownInModes[0] ?? "author");
  }
  if (!action.hiddenFromActionList) return undefined;
  return (
    SPECIAL_ENTRANCES[action.command] ??
    (SHOWN_THOUGH_HIDDEN.has(action.command) ? fromMenu(action.command) : FROM_SETTINGS)
  );
}
