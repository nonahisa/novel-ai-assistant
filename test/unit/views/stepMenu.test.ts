import { describe, expect, test } from "vitest";
import {
  STEP_MENU,
  STEP_MENU_MISSING_COMMANDS,
  STEP_REFERENCED_COMMANDS,
  type StepPlaceholder,
} from "../../../src/views/stepMenu";
import { allActions, findAction, type ActionItem } from "../../../src/core/actionTree";
import { searchMenu } from "../../../src/core/mainMenuModel";
import { buildMenuFound } from "../../../src/core/mainMenuView";
import { menuInput } from "../support/mainMenuItems";

/**
 * 作品づくりの流れの段（作者の依頼、2026-08-27）。
 *
 * 画面はメニュー1つにまとめた（設計書6.124.5）ので、いま段を並べるのは使い方のマニュアル。
 * 段にあった操作がメニューから消えていないことは `core/mainMenuModel.test.ts` が見る。
 *
 * ここで確かめるのは**参照が実体に届いていること**と、段の並び。操作の中身は
 * `ACTION_TREE` にしか無いので、コマンドを改名すると段から項目が1つ消えるだけで気づけない。
 */

/** 段に並ぶ操作をすべて取り出す */
function stepActions(): ActionItem[] {
  return STEP_MENU.flatMap((step) =>
    step.entries.flatMap((entry) =>
      entry.kind === "section"
        ? entry.items
        : entry.kind === "action"
          ? [entry]
          : []
    )
  );
}

function stepPlaceholders(): StepPlaceholder[] {
  return STEP_MENU.flatMap((step) =>
    step.entries.filter(
      (entry): entry is StepPlaceholder => entry.kind === "placeholder"
    )
  );
}

describe("段の構成", () => {
  test("参照しているコマンドは、すべて操作の木に実在する", () => {
    // **操作の実体は二重に持たない。** ここが切れると、画面から項目が
    // 1つ消えるだけで、誰も気づけないまま出続ける
    const known = new Set(allActions().map((action) => action.command));

    expect(STEP_REFERENCED_COMMANDS.length).toBeGreaterThan(0);
    for (const command of STEP_REFERENCED_COMMANDS) {
      expect(known, `${command} が詳細メニューにない`).toContain(command);
    }
    expect(STEP_MENU_MISSING_COMMANDS).toEqual([]);
  });

  test("番号の付いた7段階のあとに、番号なしの「ヘルプ」が来る", () => {
    // 番号は「どの順でやるか」そのもの。並べ替えたら番号も直す。
    // **ヘルプに番号は振らない**——流れの中の一段階ではなく、
    // どの段階からでも寄る場所だから（作者の指定、2026-08-29）
    expect(STEP_MENU).toHaveLength(8);
    expect(STEP_MENU.map((step) => step.label)).toEqual([
      "1. 作品登録",
      "2. 新作構想",
      "3. 作品執筆",
      "4. 自己校正",
      "5. 投稿脱稿",
      "6. 編集者校正・校閲",
      "7. 電子出版等",
      "ヘルプ",
    ]);
  });

  /**
   * 書庫を既定にする（設計書6.97.4）——「簡単ステップメニューの
   * 『1. 作品登録』が、そのまま入口になる」。
   *
   * **入口が散っていると、初めての人は最初の一歩で迷う。** 新規作成の2つは
   * 「2. 新作構想」「3. 作品執筆」に分かれていた。作品を作るのは登録そのもの
   * なので、4つとも1段目へ寄せる。
   */
  test("「1. 作品登録」に、作品の入口が5つとも並ぶ", () => {
    const step = STEP_MENU.find((entry) => entry.label === "1. 作品登録");
    expect(step).toBeDefined();
    if (!step) return;

    // 詳細メニューの「新しく書き始める／すでにある原稿を入れる／
    // 別の環境から取り寄せる」と同じ順
    const commands = step.entries.flatMap((entry) =>
      entry.kind === "action" ? [entry.command] : []
    );
    expect(commands).toEqual([
      "novelai.createWorkWithPlot",
      "novelai.createWorkFromManuscript",
      // **バックアップからの取り込みは、フォルダから追加より前**（0.70.1）。
      // 投稿サイトで書いてきた人には、こちらのほうが近道である
      "novelai.importWorkFromZip",
      "novelai.addWork",
      "novelai.addWorkFromGithub",
    ]);
  });

  test("作品を作る操作が、2か所に出ない", () => {
    // **同じ操作が2か所に出ると、初めての人はどちらを押すか決められない。**
    // 1段目へ寄せたぶん、元の段からは外してある
    const places = STEP_MENU.flatMap((step) =>
      step.entries.flatMap((entry) => {
        const items =
          entry.kind === "section"
            ? entry.items
            : entry.kind === "action"
              ? [entry]
              : [];
        return items
          .filter(
            (item) =>
              item.command === "novelai.createWorkWithPlot" ||
              item.command === "novelai.createWorkFromManuscript"
          )
          .map((item) => `${step.label}/${item.command}`);
      })
    );

    expect(places).toEqual([
      "1. 作品登録/novelai.createWorkWithPlot",
      "1. 作品登録/novelai.createWorkFromManuscript",
    ]);
  });

  test("段階には、何をする段階かの説明が付く", () => {
    for (const step of STEP_MENU) {
      expect(step.detail.length, step.label).toBeGreaterThan(0);
    }
  });

  test("小分類は「3. 作品執筆」だけに置く", () => {
    const sections = STEP_MENU.flatMap((step) =>
      step.entries
        .filter((entry) => entry.kind === "section")
        .map((entry) => `${step.label}/${entry.label}`)
    );

    expect(sections).toEqual([
      "3. 作品執筆/執筆の場",
      "3. 作品執筆/資料生成",
      // 2026-09-23 に「入力を楽に」から改名
      "3. 作品執筆/入力補助",
    ]);
  });

  test("環境によって出ない操作は並べない", () => {
    // **ブラウザ版だけの操作（`browserOnly`）は置かない。** 出したり
    // 消したりが要る項目を流れの中に混ぜると、
    // 「1つ足りない」ことに作者が気づけない
    for (const action of stepActions()) {
      expect(action.browserOnly, action.command).toBeFalsy();
    }
  });

});

describe("最下段のヘルプ", () => {
  const helpStep = (): (typeof STEP_MENU)[number] =>
    STEP_MENU[STEP_MENU.length - 1];

  test("ヘルプは最後の段で、詳細メニューと同じ並び・同じ印を持つ", () => {
    expect(helpStep().label).toBe("ヘルプ");
    // 詳細メニューの「ヘルプ」分類と同じアイコン。別の絵にすると、
    // 同じものが2か所にあると気づけない
    expect(helpStep().icon).toBe("question");
    expect(
      helpStep().entries.map((entry) =>
        entry.kind === "action" ? entry.command : entry.label
      )
    ).toEqual([
      "novelai.openManual",
      "novelai.openSceneGuide",
      "novelai.showLog",
      "novelai.openChatLog",
      "novelai.showVersion",
    ]);
  });

  test("押せるものが4つある（要件を絞り込んで空振りしない）", () => {
    // 上の2つは「押せないものを飛ばす」書き方なので、全部が
    // `requiresWork` になると**何も確かめずに通ってしまう**
    const openable = helpStep().entries.filter(
      (entry) => entry.kind === "action" && !entry.requiresWork
    );

    // 使い方・場面別案内・ログ表示・バージョン確認
    expect(openable).toHaveLength(4);
  });

  test("「相談のログを開く」だけは作品が要る", () => {
    expect(findAction("novelai.openChatLog")?.requiresWork).toBe(true);
  });
});

/**
 * 「コピー（投稿サイト用）」に指を載せたときの説明（実機確認リスト 0.96.15）。文そのものは
 * `core/postingCopyDetail.test.ts` が見ている。ここでは**メニューの吹き出し**に載ることを見る。
 */
test("コピー（投稿サイト用）の吹き出しに、貼り付け先を1度だけ訊くと出る", () => {
  const items = searchMenu("コピー（投稿サイト用）", menuInput());
  const [button] = buildMenuFound("コピー", items, { ...menuInput(), works: [] }).items;
  expect(button.label).toBe("コピー（投稿サイト用）");
  expect(button.tip).toContain(
    "貼り付け先（なろう・カクヨム・アルファポリス・note・ネオページ）を1度だけ訊く"
  );
  expect(button.tip).not.toContain("使えます");
});

describe("準備中の項目", () => {
  /**
   * 「WEB投稿支援（準備中）」を実物に置き換えた（作者の裁定、2026-09-23
   * 問14 A）。予定していた「ブラウザで投稿を助ける」は、新話投稿と
   * 読者反応自動取込が別の道からでき上がっていた。
   */
  test("5段には、枠の代わりに新話投稿と読者反応自動取込が並ぶ", () => {
    const step5 = STEP_MENU.find((step) => step.label === "5. 投稿脱稿");
    const ids = commandsOf(step5);

    expect(ids).toContain("novelai.postNewEpisode");
    expect(ids).toContain("novelai.importReaderStats");
    expect(ids.indexOf("novelai.importReaderStats")).toBe(
      ids.indexOf("novelai.postNewEpisode") + 1
    );
  });

  test("実装できたものは、枠を外して実物に置き換える", () => {
    // 枠（準備中）は**まだコマンドが無い段階**を伝えるためのもので、
    // 実装が済んだら消す。残したままだと「予定」と薄字で出続け、
    // 実際には使える機能を作者が探しに行かない
    expect(
      stepPlaceholders().map((entry) => entry.label),
      "実装済みの枠が残っている"
    ).toEqual([]);
  });
});

/**
 * 第7段「電子出版等」（作者の指定、2026-09-03）。
 *
 * EPUB（設計書6.65）は 0.29.17〜0.29.22 で実装できたので、「予定」の枠を
 * 外して実物を載せる。**操作の実体は詳細メニューの木だけが持つ**ので、
 * ここはコマンドIDで参照するだけである。
 */
describe("第7段に、電子書籍の操作が載る", () => {
  const publishStep = () =>
    STEP_MENU.find((step) => step.label === "7. 電子出版等")!;

  test("PDFとEPUBエディターが並ぶ（書き出しはエディターの中）", () => {
    // **「EPUBへ書き出す」は外のメニューから外した**（作者の指定、
    // 2026-09-04）。書き出しボタンはエディターの中にあり、外にも同じ
    // 入口があると「どちらから出すのが正しいのか」が分からない
    expect(
      publishStep().entries.map((entry) =>
        entry.kind === "action" ? entry.command : entry.label
      )
    ).toEqual(["novelai.exportPdf", "novelai.openEpubEditor"]);
  });

  test("実体は詳細メニューの木から引いている（写しではない）", () => {
    // 名前や説明をここへ書き写すと、木を直したときに片方だけ古くなる
    for (const command of ["novelai.openEpubEditor"]) {
      const inTree = allActions().find((entry) => entry.command === command);
      const inStep = stepActions().find((entry) => entry.command === command);

      expect(inTree, `${command} が詳細メニューにない`).toBeTruthy();
      expect(inStep, `${command} が第7段にない`).toBe(inTree);
    }
  });

  test("段の説明が、いま作れるものと合っている", () => {
    // 「いまはPDFまで」と書いたままにすると、載せた操作と食い違う
    expect(publishStep().detail).toContain("EPUB");
    expect(publishStep().detail).not.toContain("いまはPDF（印刷用）まで");
  });
});

/**
 * ステップ4に「伏線を手で追加」が並ぶこと（実機確認 F-29）。
 *
 * **詳細メニューにしか無かった**（作者の裁定で 0.48.2 に足した）。
 * 伏線は検知で拾うより、書いた本人が「これは伏線」と足すほうが入口として自然で、
 * ステップから入った人には「登録はAI任せ」に見えていた。
 *
 * ステップメニューは操作の実体を持たず、コマンドIDで詳細メニューを指す
 * （写し禁止）。そのIDが並びから外れたら、ここで気づく。
 */
function commandsOf(step: (typeof STEP_MENU)[number] | undefined): string[] {
  return (step?.entries ?? [])
    .map((entry) => (entry as { command?: string }).command)
    .filter((id): id is string => typeof id === "string");
}

describe("ステップ4の伏線の入口（実機確認 F-29）", () => {
  const step4 = STEP_MENU.find((entry) => entry.label === "4. 自己校正");

  test("「伏線を手で追加」が並ぶ", () => {
    expect(step4).toBeDefined();
    expect(commandsOf(step4)).toContain("novelai.addForeshadow");
  });

  test("**伏線の5つが、検知 → 手動追加 → 状態変更 → 回収確認 → 一覧の順で並ぶ**", () => {
    // 作者の裁定（2026-09-23）。詳細メニューの「校正・校閲」と同じ順。
    // 見つける・足す・決め直すを先に置き、確かめる・眺めるを後ろへ回す
    const ids = commandsOf(step4).filter((id) => /Foreshadow/.test(id));

    expect(ids).toEqual([
      "novelai.checkForeshadows",
      "novelai.addForeshadow",
      "novelai.setForeshadowStatus",
      "novelai.checkForeshadowResolution",
      "novelai.openForeshadows",
    ]);
  });
});

describe("開いていないと断られる操作を、簡単ステップメニューへ置かない（作者の実機報告、2026-09-19）", () => {
  /*
    作者の報告：「簡単メニューで『縦書きで開く』がありますが、本文ファイルを
    開いてくださいと出てうごきません」。

    `novelai.openVertical` は `activeManuscriptUri()` を見る操作で、本文を
    開いていないと断る。**簡単ステップメニューは「次に何をするか」の一覧**
    なので、まだ何も開いていない人が押して必ず断られる操作を並べてはいけない。

    同じことは原稿エディタの上のバーの「縦書き」でできて、しかも切り替えた
    向きは原稿ごとに覚える。詳細メニュー（全操作の一覧）と本文の右クリックに
    は残してある。
  */
  const OPENED_MANUSCRIPT_REQUIRED = ["novelai.openVertical"];

  test("本文を開いていないと断る操作は、どの段にも並ばない", () => {
    const all = STEP_MENU.flatMap((step) => commandsOf(step));
    for (const id of OPENED_MANUSCRIPT_REQUIRED) {
      expect(all, `${id} は簡単ステップメニューに置かない`).not.toContain(id);
    }
  });

  test("詳細メニューには残っている（探した人が見つけられる）", () => {
    expect(findAction("novelai.openVertical")).toBeDefined();
  });
});

/**
 * 段の説明も、詳細メニューと同じ二段組みに揃える（0.75.7）。
 *
 * **網は詳細メニュー側（`actionList.test.ts`）と同じ形にする。** 片方だけ
 * 縛ると、もう片方だけがまた口語体へ戻る。
 */
describe("段の説明の長さ", () => {
  test("説明の1行目は40字以内", () => {
    const tooLong = STEP_MENU.map((step) => ({
      label: step.label,
      head: step.detail.split("\n")[0],
    }))
      .filter((entry) => entry.head.length > 40)
      .map((entry) => `${entry.label}（${entry.head.length}字）：${entry.head}`);

    expect(tooLong, "要約は1行に収める。詳しいことは「・」の事柄へ").toEqual([]);
  });

  test("強調の印を置かない", () => {
    // 段の説明は `plainTextUi.test.ts` の見張る範囲にある。記号がそのまま
    // 画面へ出る先（案内・選択肢）へ回ったときに読めなくなる
    const withEmphasis = STEP_MENU.filter((step) =>
      step.detail.includes("*".repeat(2))
    ).map((step) => step.label);

    expect(withEmphasis, "強調ではなく、行を分けて示す").toEqual([]);
  });
});

/**
 * 作者の「6. 編集者校正・校閲」は作者の操作だけにする（作者の判断 2026-11-01）。
 *
 * 以前は作者の段に「校閲開始／終了」「校閲終了・返却」が並び、作者には使えない
 * 編集者の操作が混じっていた。「編集者へ受け渡し」は5段にあり、編集者と組む操作が
 * 2つの段に散っていた。
 */
describe("作者の6段は、作者が押す操作だけ", () => {
  const step6 = () => STEP_MENU.find((step) => step.label === "6. 編集者校正・校閲");

  test("渡す → 提案を見る → 解除 → 編集履歴、続いて切替と参加", () => {
    expect(commandsOf(step6())).toEqual([
      "novelai.shareWithEditor",
      "novelai.viewEditorProposals",
      "novelai.revokeEditorAccess",
      "novelai.showEditHistory",
      "novelai.switchMode",
      "novelai.joinAsEditor",
    ]);
  });

  test("編集者だけの操作（校閲開始／終了・修正提案・校閲終了・返却）は載せない", () => {
    const ids = commandsOf(step6());
    for (const command of [
      "novelai.toggleReviewLock",
      "novelai.proposeEditByHand",
      "novelai.finishReviewAndReturn",
      "novelai.reviewProposals",
    ]) {
      expect(ids).not.toContain(command);
    }
  });

  test("「編集者へ受け渡し」は5段から6段へ移した（2か所に置かない）", () => {
    const step5 = STEP_MENU.find((step) => step.label === "5. 投稿脱稿");
    expect(commandsOf(step5)).not.toContain("novelai.shareWithEditor");
  });
});
