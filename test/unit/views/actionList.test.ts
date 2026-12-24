import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { TreeItemCollapsibleState } from "vscode";
import {
  ACTION_TREE,
  ActionListProvider,
  actionResourceUri,
  allActions,
  disabledHint,
  explainDisabled,
  isActionEnabled,
  isItemShownInActionList,
  isItemVisibleInRuntime,
  shownEntries,
  visibleEntries,
  REQUIRES_WORK_HINT,
  restoreExpandedGroups,
  visibleGroups,
  type ActionItem,
  type ActionNode,
  type ActionSection,
  type GroupStateStore,
} from "../../../src/views/actionList";
import {
  PROCESSES_BLOCKED_HINT,
  processRequiredCommands,
} from "../../../src/core/processAvailability";
import { ActionDecorationProvider } from "../../../src/views/actionDecorations";
import type { WorkRegistry } from "../../../src/core/workRegistry";

interface PackageManifest {
  contributes: {
    commands: Array<{ command: string; title: string }>;
    menus: { commandPalette: Array<{ command: string; when: string }> };
  };
}

/** 作品が1件ある体にする。分類の中身が空にならないようにするだけ */
function fakeRegistry(): WorkRegistry {
  return {
    list: () => [{ id: "w1" }],
    onDidChange: () => undefined,
  } as unknown as WorkRegistry;
}

function memoryStore(initial: string[] = []): GroupStateStore & {
  saved: string[];
} {
  const state = { saved: [...initial] };
  return {
    get saved() {
      return state.saved;
    },
    get: () => state.saved,
    set: (groups) => {
      state.saved = groups;
    },
  };
}

/** 分類の節点を作る。名前で引けないと、テストが並び順に縛られる */
function groupNode(label: string): ActionNode {
  const group = ACTION_TREE.find((entry) => entry.label === label);
  if (!group) throw new Error(`分類「${label}」がありません`);
  return { type: "group", group };
}

function actionNode(command: string): ActionNode {
  const item = allActions().find((entry) => entry.command === command);
  if (!item) throw new Error(`操作「${command}」がありません`);
  return { type: "action", item };
}

/** 小分類の節点を作る */
function sectionNode(groupLabel: string, sectionLabel: string): ActionNode {
  const group = ACTION_TREE.find((entry) => entry.label === groupLabel);
  if (!group) throw new Error(`分類「${groupLabel}」がありません`);
  const section = group.entries.find(
    (entry) => entry.kind === "section" && entry.label === sectionLabel
  );
  if (!section || section.kind !== "section") {
    throw new Error(`小分類「${sectionLabel}」がありません`);
  }
  return { type: "section", section, groupLabel };
}

function commandsOf(hasWork: boolean): string[] {
  return visibleGroups(hasWork).flatMap((group) =>
    group.entries.flatMap((entry) =>
      entry.kind === "section"
        ? entry.items.map((item) => item.command)
        : [entry.command]
    )
  );
}

describe("操作メニューの構成", () => {
  test("分類は決めた順に並ぶ", () => {
    // 作業の目的で並べる。実装単位ではない
    expect(ACTION_TREE.map((group) => group.label)).toEqual([
      "執筆データ",
      "作品管理",
      // 「執筆支援」（2026-09-23 に「執筆AI支援」から改名）を、簡単ステップ
      // メニューの段の名前で5つに割った（作者の裁定、2026-09-24 B10②）
      "新作構想",
      "作品執筆",
      "自己校正",
      "投稿脱稿",
      "電子出版等",
      "資料管理",
      // 2026-09-23 に「拡張機能の設定」から「統合小説執筆環境設定」へ、
      // 2026-10-03 に狭いサイドバーで切れないよう「環境設定」へ（作者の裁定）
      "環境設定",
      "ヘルプ",
      // 「相談パネルを開く」は、いったん最上位のいちばん下に単独で置いたが、
      // 相談・助言のいちばん下へ移した（作者の指定、2026-09-23）
      // 0.45.0 までは最下段に「テスト中」（実機確認リストからの写し）が
      // 並んでいた。F5の道具ごと撤去した（作者の指示、2026-09-10）
    ]);
  });

  test("コマンドIDが重複していない", () => {
    const commands = allActions().map((action) => action.command);

    expect(new Set(commands).size).toBe(commands.length);
  });

  test("並べた操作はすべてpackage.jsonに登録されている", () => {
    // 一覧はコマンドIDを文字列で持つため、コマンドを改名すると
    // 何も起きないボタンが残る。実際に改名して壊した経験があるので固定する
    const manifest = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8")
    ) as PackageManifest;
    const declared = new Set(
      manifest.contributes.commands.map((entry) => entry.command)
    );

    for (const action of allActions()) {
      expect(declared, `${action.command} が package.json にない`).toContain(
        action.command
      );
    }
  });

  test("作品が未登録でも、操作は消さずに出す", () => {
    // **消していた。** そのため作品を登録していない状態では、6つある
    // 分類のうち3つが丸ごと消え、残る操作は13件だけだった。
    // 初めて使う人には、そもそも何ができる拡張機能なのかが分からない
    // （作者の指示、2026-08-17）
    const commands = commandsOf(false);

    expect(commands).toContain("novelai.extractSettings");
    expect(commands).toContain("novelai.showWritingStats");
    expect(commands).toContain("novelai.saveAndSync");
  });

  test("作品が無ければ、作品を要する操作は押せない", () => {
    for (const action of allActions()) {
      expect(isActionEnabled(action, false), action.command).toBe(
        !action.requiresWork
      );
      // 作品があれば、すべて押せる
      expect(isActionEnabled(action, true), action.command).toBe(true);
    }
  });

  test("押せない理由を、どうすれば使えるかまで書く", () => {
    // 「使えない」だけでは、次に何をすればよいか分からない
    expect(REQUIRES_WORK_HINT).toContain("作品を登録すると");
  });

  /**
   * ブラウザ版（vscode.dev）では、外部プロセス（git・Ollama）を
   * 起動できない（設計書5.8.5）。**メニューからは隠す**（作者の裁定、
   * 2026-10-31「ブラウザー版も隠す」）。押せなくして理由を出す判定
   * （`isActionEnabled`・`explainDisabled`）は、キー割り当てなどから直に
   * 呼ばれたときの受け皿として残してあり、下の試験はその受け皿を見る。
   */
  describe("外部プロセスを起動できない環境（ブラウザ版）", () => {
    test("使えない操作はメニューに並べない（隠す）", () => {
      const needs = new Set(processRequiredCommands());
      for (const group of ACTION_TREE) {
        const listed = shownEntries(group.entries, false).flatMap((entry) =>
          entry.kind === "section" ? shownEntries(entry.items, false) : [entry]
        );
        for (const item of listed) {
          expect(needs.has(item.command), item.command).toBe(false);
        }
      }
      // 手元では隠さない
      const local = allActions().filter((item) =>
        isItemShownInActionList(item, true)
      );
      expect(local.some((item) => needs.has(item.command))).toBe(true);
    });

    test("該当する操作だけが押せなくなる", () => {
      for (const action of allActions()) {
        const needsProcesses = processRequiredCommands().includes(
          action.command
        );
        expect(
          isActionEnabled(action, true, "author", false),
          action.command
        ).toBe(!needsProcesses);
      }
    });

    test("手元（Node）扱いのときは、これまでどおり全部押せる", () => {
      for (const action of allActions()) {
        expect(
          isActionEnabled(action, true, "author", true),
          action.command
        ).toBe(true);
      }
    });

    test("理由には、代わりの道が書いてある", () => {
      // 過去の版は、GitHubのサイトで履歴を開けば見て写せる
      const action = allActions().find(
        (entry) => entry.command === "novelai.gitRestore"
      );
      expect(action).toBeDefined();
      if (!action) return;

      const hint = disabledHint(action, true, "author", false);
      expect(hint).toBe(PROCESSES_BLOCKED_HINT);
      expect(explainDisabled(action, hint)).toContain("GitHub");
    });

    /**
     * **GitHubからの追加は、ブラウザでも押せる**（設計書5.8.12）。
     *
     * 取り寄せる（`git clone`）代わりに、GitHubの中身を直に読む仕組みを
     * 指す。**やることが同じなら、道具が違っても塞がない。**
     */
    test("GitHubから作品を追加は、ブラウザでも押せる", () => {
      const action = allActions().find(
        (entry) => entry.command === "novelai.addWorkFromGithub"
      );
      expect(action).toBeDefined();
      if (!action) return;
      expect(isActionEnabled(action, true, "author", false)).toBe(true);
      expect(disabledHint(action, true, "author", false)).toBeUndefined();
    });

    test("同期は塞がない。押せばソース管理へ案内する（設計書5.8.9）", () => {
      // **行き止まりにしない。** gitコマンドは打てないが、保存する道は在る。
      // 同期の入口は「保存・同期」1つ（作者の判断 2026-11-01）
      const action = allActions().find(
        (entry) => entry.command === "novelai.saveAndSync"
      );
      expect(action).toBeDefined();
      if (!action) return;

      expect(isActionEnabled(action, true, "author", false)).toBe(true);
      expect(disabledHint(action, true, "author", false)).toBeUndefined();
    });

    test("編集者モードの制限と、実行環境の制限は両方効く", () => {
      // novelai.finishReviewAndReturn は編集者モードでは許されているが、
      // ブラウザでは使えない。両方の理由を正しく見分けられること
      // （競合解決は詳細メニューから外した。2026-11-01）
      const action = allActions().find(
        (entry) => entry.command === "novelai.finishReviewAndReturn"
      );
      expect(action).toBeDefined();
      if (!action) return;

      expect(isActionEnabled(action, true, "editor", true)).toBe(true);
      expect(isActionEnabled(action, true, "editor", false)).toBe(false);
      expect(disabledHint(action, true, "editor", false)).toBe(
        PROCESSES_BLOCKED_HINT
      );
    });
  });

  test("作品が未登録でも、始める操作と設定は出す", () => {
    // 作品を作る前にAIやOllamaを整えておける
    const commands = commandsOf(false);

    expect(commands).toContain("novelai.createWorkWithPlot");
    expect(commands).toContain("novelai.addWork");
    expect(commands).toContain("novelai.addWorkFromGithub");
    expect(commands).toContain("novelai.setupAI");
    expect(commands).toContain("novelai.showLog");
  });

  test("作品の有無で、並ぶものが変わらない", () => {
    // **分類が丸ごと消えると、何ができる拡張機能か分からなくなる**
    const withWork = visibleGroups(true).map((group) => group.label);
    const without = visibleGroups(false).map((group) => group.label);

    expect(without).toEqual(withWork);
    expect(without).toContain("執筆データ");
    expect(without).toContain("資料管理");
    for (const group of visibleGroups(false)) {
      expect(group.entries.length).toBeGreaterThan(0);
      for (const entry of group.entries) {
        if (entry.kind === "section") {
          expect(entry.items.length).toBeGreaterThan(0);
        }
      }
    }
  });

  test("小分類も、作品が無くても消えない", () => {
    const 作品管理 = visibleGroups(false).find(
      (group) => group.label === "作品管理"
    );
    const sections = (作品管理?.entries ?? []).filter(
      (entry) => entry.kind === "section"
    );

    // 「GitHubで作品管理」は作品が要るが、**消さずに出して押せなくする**
    //
    // **並び順も見る。** 作品の入口3つを先頭に置いた（設計書6.97.4）。
    // 初めて開いた人がまず目を落とすのは分類の先頭で、そこに入口が
    // 無ければ「まず何をするのか」が分からない。
    //
    // 「編集部連携」は作者の指示で末尾寄り（2026-08-31）。
    // 編集部と組まない作者には出番が無く、毎日使う入口より上にあると
    // 目が滑る。「作品別設定」は2026-09-23に「統合小説執筆環境設定」から
    // 移した（作品ごとの決めごとなので）
    expect(sections.map((section) => section.label)).toEqual([
      "新規執筆開始",
      "既存原稿登録",
      "クラウド取得",
      "GitHub作品管理",
      "編集者連携",
      "作品別設定",
    ]);
  });

  /**
   * 書庫を既定にする（設計書6.97.4）。
   *
   * **入口を畳んだことが、名前だけの言い換えで終わっていないか見る。**
   * 「新作開始／既存作追加」は始め方（プロット／本文）と置き場
   * （フォルダー／GitHub）という別の軸が混ざっていた。畳み直した線は
   * 「作者が何をしたいか」なので、どの操作がどこに入るかまで見ないと
   * 意味がない。
   */
  test("作品の入口3つに、コマンドIDがそのまま並ぶ", () => {
    const 作品管理 = ACTION_TREE.find((group) => group.label === "作品管理");
    const commandsIn = (label: string): string[] => {
      const section = (作品管理?.entries ?? []).find(
        (entry) => entry.kind === "section" && entry.label === label
      );
      if (!section || section.kind !== "section") {
        throw new Error(`小分類「${label}」がありません`);
      }
      return section.items.map((item) => item.command);
    };

    // **コマンドIDは変えない。** 変えると、作者のキーバインド・手順書き
    // （`core/procedures.ts`）・相談の案内が一斉にずれる
    expect(commandsIn("新規執筆開始")).toEqual([
      "novelai.createWorkWithPlot",
      "novelai.createWorkFromManuscript",
    ]);
    // ZIPの取り込み（設計書6.98）も「すでにある原稿を入れる」に入る。
    // フォルダーを選ぶか、ZIPのまま渡すかの違いだけで、したいことは同じ。
    //
    // **先頭は「書庫から未登録の作品を拾う」**（設計書6.97.4）。OSの
    // フォルダー選びを開かない道なので、こちらを既定にする。
    // 「フォルダー登録」は書庫の外から入れる道として残す。
    //
    // **Word 原稿変換もここ**（作者の裁定 B6、2026-09-23）。作品の外にある
    // .docx も変換でき、原稿を外から入れる側の操作である
    expect(commandsIn("既存原稿登録")).toEqual([
      "novelai.collectUnregisteredWorks",
      "novelai.addWork",
      "novelai.importWorkFromZip",
      // note の記事のバックアップ（設計書6.121）。渡され方が違うだけで、これも原稿を外から入れる
      "novelai.importNoteBackup",
      "novelai.convertDocxToMarkdown",
    ]);
    expect(commandsIn("クラウド取得")).toEqual([
      "novelai.addWorkFromGithub",
      "novelai.importWorkFromDrive",
    ]);
  });
});

describe("AIの印", () => {
  test("印が付くのはAIを呼ぶ操作だけ", () => {
    // クラウドのAIは実行のたびに課金される。印の付け忘れ・付けすぎは
    // どちらも作者の判断を誤らせるので、一覧を固定する
    const aiCommands = allActions()
      .filter((action) => action.usesAI)
      .map((action) => action.command)
      .sort();

    expect(aiCommands).toEqual(
      [
        "novelai.plotInterview",
        // 新しい作品を、ひと通り仕上げる（作者の指示、2026-09-19）。
        // **走らせるのは既存のコマンド**だが、13段のほとんどがAIを呼ぶ。
        // まとめ実行と同じ理由で印は要る
        "novelai.finishNewWork",
        // 校正のまとめ実行（設計書6.80）。**走らせるのは既存の検知**なので、
        // 選び方によってはAIを1度も呼ばない。それでも印は要る——既定の
        // 4つには誤字脱字・推敲・矛盾が入っており、料金が出るためである
        "novelai.runProofreadingSuite",
        "novelai.runReaderTargetDiagnosis",
        // 写真から原稿を起こす（設計書6.117）。写真をAIに書き起こさせる
        "novelai.transcribePhotos",
        // 「ターゲット読者」（設計書6.108.6）。3段目（本文の実像）と
        // タイトルの適合度でAIを呼ぶ
        "novelai.openTargetReader",
        "novelai.checkTypos",
        "novelai.checkProofread",
        // 異字同訓（設計書6.9.4）。拾った文を推敲の割当のAIへ送る
        "novelai.checkIjiDokun",
        "novelai.checkContradictions",
        // 矛盾検知のもう1つの道（設計書6.88）。抽出はローカルの小さい
        // モデルで足りるが、**候補の判定は矛盾検知の割当**で呼ぶので
        // 有料AIでは料金が出る。印は要る
        "novelai.checkFactContradictions",
        "novelai.checkDeviations",
        // 単話プロットの検査・本文との照合（P-27・P-28。設計書6.36.3）。
        // **入口は1つ。** どちらを掛けるかは実行時に選ぶ
        "novelai.checkEpisodePlot",
        // 伏線の検知（配置・回収。設計書6.35.2・6.35.3）。
        // **一覧を開く・手で追加・状態を変えるは、AIを呼ばないので入らない**
        "novelai.checkForeshadows",
        "novelai.checkForeshadowResolution",
        "novelai.checkOpening",
        // 口述の整文（P-35、設計書6.83）。**声を文字にするのはOSの音声入力**
        // だが、そのあと本文の形へ整えるところでAIを1回呼ぶ
        "novelai.dictationClean",
        "novelai.extractSettings",
        // 開いている話だけの一括抽出（設計書6.17.2）
        "novelai.extractSettingsEpisode",
        "novelai.extractCharactersOnly",
        "novelai.extractLocationsOnly",
        "novelai.extractAbilitiesOnly",
        "novelai.extractOrganizationsOnly",
        "novelai.extractWorldOnly",
        "novelai.generateCatchphrases",
        // 更新告知文（P-30）。**告知の設定は入らない**——訊いて保存するだけで
        // AIを呼ばないので、印を付けると料金が出るように見える
        "novelai.generateAnnouncement",
        "novelai.generatePlot",
        "novelai.generateSynopses",
        "novelai.generateWorkBlurb",
        // 相談のメニューの入口は「大きく開く」だけ（横の細いパネルは
        // 本文の右クリックのみ。0.29.23で項目を消した——作者の指定）
        "novelai.openChatPanel",
        // 詳細メニューのいちばん下の「相談パネルを開く」（横の細いパネル。
        // 作者の指定、2026-09-23）。開いた先の相談でAIを呼ぶので、
        // 大きく開くほうと同じく印を付ける
        "novelai.openChat",
        // 読める長さの測定（設計書6.27.11）。作品の本文は送らないが、
        // **AIを何度も呼ぶ**ので有料AIでは料金が出る。印は要る
        "novelai.measureContext",
        // 章立ての提案（P-31、設計書6.66.4）。**手で章を作る操作
        // （ここから章を始める・名前を変える・外す）は詳細メニューに無い**
        // ——作品一覧の右クリックだけで、AIも呼ばない
        "novelai.proposeChapters",
      ].sort()
    );
  });

  test("種別ごとの抽出にはAIの印を付ける", () => {
    // 2種類目からはキャッシュが効いてAIを呼ばないが、初回は呼ぶ。
    // 「呼ばないこともある」は印を外す理由にならない
    for (const command of [
      "novelai.extractCharactersOnly",
      "novelai.extractLocationsOnly",
      "novelai.extractAbilitiesOnly",
      "novelai.extractOrganizationsOnly",
      "novelai.extractWorldOnly",
    ]) {
      const action = allActions().find((entry) => entry.command === command);
      expect(action?.usesAI, `${command}`).toBe(true);
    }
  });

  test("書き出しにはAIの印を付けない", () => {
    // 抽出済みのJSONから書き出すだけなので、AIは呼ばないし料金も出ない
    for (const command of [
      "novelai.generateSettingsDocs",
      "novelai.exportImeDictionary",
    ]) {
      const action = allActions().find((entry) => entry.command === command);
      expect(action?.usesAI, `${command}`).toBeFalsy();
    }
  });

  test("表記ゆれ検知にはAIの印を付けない", () => {
    // ルールだけで判定するので料金がかからない。誤字脱字検知と並ぶため、
    // 印の有無で見分けられることに意味がある
    const action = allActions().find(
      (entry) => entry.command === "novelai.checkNotation"
    );
    expect(action?.usesAI).toBeFalsy();
  });
});

describe("件数の印", () => {
  test("0件のときは何も出さない", () => {
    // 「0」と出ていると、何かあると思って開いてしまう
    const provider = new ActionDecorationProvider(async () => 0, () => ["w1"]);

    expect(
      provider.provideFileDecoration(
        actionResourceUri(actionNode("novelai.applyPendingUpdates"))
      )
    ).toBeUndefined();
  });

  test("溜まっていれば件数を出す", async () => {
    const provider = new ActionDecorationProvider(async () => 3, () => ["w1"]);
    await provider.refresh();

    expect(
      provider.provideFileDecoration(
        actionResourceUri(actionNode("novelai.applyPendingUpdates"))
      )?.badge
    ).toBe("3");
    // 分類を閉じたままでも気づけるよう、見出しにも出す
    expect(
      provider.provideFileDecoration(actionResourceUri(groupNode("資料管理")))
        ?.badge
    ).toBe("3");
  });

  test("分類と操作の間の小分類にも出す", async () => {
    // 分類を開いた作者に見えるのは小分類の行だけ。そこに印が無いと、
    // どれを開けば件数の元があるのか辿れない（実機で発覚、2026-08-14）
    const provider = new ActionDecorationProvider(async () => 3, () => ["w1"]);
    await provider.refresh();

    expect(
      provider.provideFileDecoration(
        actionResourceUri(sectionNode("資料管理", "資料抽出"))
      )?.badge
    ).toBe("3");
  });

  test("件数を持たない小分類には出さない", async () => {
    const provider = new ActionDecorationProvider(async () => 3, () => ["w1"]);
    await provider.refresh();

    expect(
      provider.provideFileDecoration(
        actionResourceUri(sectionNode("自己校正", "校正・校閲"))
      )
    ).toBeUndefined();
  });

  test("3桁以上は99で止める", async () => {
    // 印は2文字までしか出せない。切れた数字を見せるより上限で止める
    const provider = new ActionDecorationProvider(async () => 128, () => ["w1"]);
    await provider.refresh();

    expect(
      provider.provideFileDecoration(
        actionResourceUri(actionNode("novelai.applyPendingUpdates"))
      )?.badge
    ).toBe("99");
  });

  test("AIを呼ぶ操作には「AI」と出す", () => {
    const provider = new ActionDecorationProvider(async () => 0, () => ["w1"]);

    expect(
      provider.provideFileDecoration(
        actionResourceUri(actionNode("novelai.checkTypos"))
      )?.badge
    ).toBe("AI");
    expect(
      provider.provideFileDecoration(
        actionResourceUri(actionNode("novelai.generateSettingsDocs"))
      )
    ).toBeUndefined();
  });

  test("詳細メニューは全作品を合わせて数える", async () => {
    // **作品を選ばずに見るメニュー**なので、「どこかに溜まっている」ことが
    // 分かればよい（設計書6.17）。簡単ステップメニューが選択中の作品だけを
    // 数えるようになっても（2026-09-05）、こちらは合算のままにする。
    // 合算は作品ごとの件数の和で作る（2026-10-29。選び直しのたびに全作品を読み直さないため）
    const provider = new ActionDecorationProvider(
      async (_counter, workId) => (workId === "wA" ? 2 : 24),
      () => ["wA", "wB"]
    );
    await provider.refresh();

    expect(
      provider.provideFileDecoration(
        actionResourceUri(actionNode("novelai.unifyCharacters"))
      )?.badge
    ).toBe("26");
    expect(
      provider.provideFileDecoration(actionResourceUri(groupNode("資料管理")))
        ?.badge
    ).toBe("26");
  });

  test("数えられなくてもメニューは出す", async () => {
    // 設定JSONが壊れていても、操作そのものは押せるべき
    const provider = new ActionDecorationProvider(
      async () => {
        throw new Error("読めません");
      },
      () => ["w1"]
    );

    await expect(provider.refresh()).resolves.toBeUndefined();
    expect(provider.countOf("pendingUpdates")).toBe(0);
  });
});

describe("開閉を覚える", () => {
  const collapsibleOf = (
    provider: ActionListProvider,
    node: ActionNode
  ): TreeItemCollapsibleState =>
    provider.getTreeItem(node).collapsibleState as TreeItemCollapsibleState;

  test("はじめはすべて閉じておく", () => {
    // 全部開くと40項目近くが縦に並び、作品一覧の場所が押し出される
    const provider = new ActionListProvider(fakeRegistry(), memoryStore());

    for (const group of ACTION_TREE.filter((g) => !g.standalone)) {
      expect(collapsibleOf(provider, groupNode(group.label))).toBe(
        TreeItemCollapsibleState.Collapsed
      );
    }
  });

  test("開いた分類は次に開いたときも開いている", () => {
    const store = memoryStore();
    new ActionListProvider(fakeRegistry(), store).setExpanded("資料管理", true);

    // 保存した内容から作り直す＝次回の起動にあたる
    const second = new ActionListProvider(fakeRegistry(), store);

    expect(collapsibleOf(second, groupNode("資料管理"))).toBe(
      TreeItemCollapsibleState.Expanded
    );
    expect(collapsibleOf(second, groupNode("作品管理"))).toBe(
      TreeItemCollapsibleState.Collapsed
    );
  });

  test("小分類も分類とは別に覚える", () => {
    // 「作品管理」を開いても「新規執筆開始」まで開いた状態にはしない
    const store = memoryStore();
    const provider = new ActionListProvider(fakeRegistry(), store);

    provider.setExpanded("作品管理/新規執筆開始", true);

    expect(store.saved).toEqual(["作品管理/新規執筆開始"]);
    expect([...restoreExpandedGroups(store.saved)]).toEqual([
      "作品管理/新規執筆開始",
    ]);
  });

  test("閉じ直したら記憶からも消す", () => {
    const store = memoryStore();
    const provider = new ActionListProvider(fakeRegistry(), store);

    provider.setExpanded("資料管理", true);
    provider.setExpanded("資料管理", false);

    expect(store.saved).toEqual([]);
  });

  test("知らない分類名は読み込まない", () => {
    // 分類名を変えたり減らしたりしたときに、古い名前が残らないようにする
    expect([
      ...restoreExpandedGroups(["資料管理", "むかしの分類", "資料"]),
    ]).toEqual(["資料管理"]);
  });

  test("記憶が無くても動く", () => {
    const provider = new ActionListProvider(fakeRegistry());
    provider.setExpanded("ヘルプ", true);

    expect(provider.expandedGroups()).toEqual(["ヘルプ"]);
  });

  test("操作そのものは折りたためない", () => {
    const provider = new ActionListProvider(fakeRegistry(), memoryStore());

    expect(
      provider.getTreeItem(actionNode("novelai.showLog")).collapsibleState
    ).toBe(TreeItemCollapsibleState.None);
  });
});

describe("分類のツールチップ", () => {
  /**
   * **tooltip を設定しないと、resourceUri のパスがそのまま出る。**
   *
   * 件数の印を出すために分類・小分類にも `resourceUri` を付けているが、
   * VS Code は tooltip を持たない項目に resourceUri のパスを既定の
   * ツールチップとして表示する。鍵は `encodeURIComponent` 済みなので、
   * 「%E8%B3%87%E6%96%99...」という読めない文字列が画面に漏れた
   * （作者の実機報告、2026-09-05）。
   */
  const tooltipTextOf = (node: ActionNode): string => {
    const provider = new ActionListProvider(fakeRegistry(), memoryStore());
    const tooltip = provider.getTreeItem(node).tooltip;
    if (tooltip === undefined) throw new Error("ツールチップがありません");
    return typeof tooltip === "string" ? tooltip : tooltip.value;
  };

  test("説明の無い分類・小分類にも、表示名のツールチップが付く", () => {
    for (const group of ACTION_TREE) {
      const groupText = tooltipTextOf(groupNode(group.label));
      // 説明を持つ分類はそれを出し、持たない分類は表示名を出す
      expect(groupText).toBe(group.tooltip ?? group.label);
      expect(groupText).not.toContain("%");

      for (const entry of group.entries) {
        if (entry.kind !== "section") continue;
        const sectionText = tooltipTextOf(
          sectionNode(group.label, entry.label)
        );
        expect(sectionText).toBe(entry.label);
        expect(sectionText).not.toContain("%");
      }
    }
  });
});

/**
 * 名前は短く、補足はツールチップへ（作者の裁定、2026-09-06）。
 *
 * 「AIチューニング（測って設定を合わせる）」のように、名前のうしろへ
 * 括弧で説明を足したものが増えていた。**ビューは幅が狭い**ので、
 * 長い名前は途中で切れて、肝心の名前のほうが読めなくなる。
 *
 * **消すのではなく、置き場所を変える。** 補足は `note` に移し、
 * ツールチップと、相談へ送る束（`featureGuide.ts`）の両方へ出す。
 * `package.json` の `title` は変えない——コマンドパレットは名前だけで
 * 探す場所なので、そこでは補足が付いていたほうが見つけやすい。
 */
describe("メニュー名は短く、補足はツールチップへ", () => {
  /*
    **例外は2つ：「コピー（投稿サイト用）」**（作者の裁定、2026-10-03）**と「AIに相談（大きく開く）」**（2026-11-14。副ラベルをやめ、名前で横に開くほうと分けた。`package.json` の title と同じ）。
    作品一覧の話の右クリック・原稿エディターの右クリック・コマンドと名前を
    揃えるための名前で、括弧は補足ではなく名前の一部（原稿エディターの
    右クリックの「コピー（記法のまま）」と対になる）。詳細メニューには
    出さない操作（`hiddenFromActionList`）なので、狭いビューで切れる心配も無い。
  */
  const PAREN_IN_NAME = new Set(["novelai.copyForPosting", "novelai.openChatPanel"]);

  test("操作の名前に括弧の補足を入れない", () => {
    const withParen = allActions().filter(
      (action) => action.label.includes("（") && !PAREN_IN_NAME.has(action.command)
    );
    for (const command of PAREN_IN_NAME) {
      const action = allActions().find((entry) => entry.command === command);
      expect(action?.hiddenFromActionList, command).toBe(true);
    }

    expect(
      withParen.map((action) => action.label),
      "括弧の中身は note へ移す"
    ).toEqual([]);
  });

  test("補足を持つ操作は、ツールチップにその補足が出る", () => {
    const provider = new ActionListProvider(fakeRegistry(), memoryStore());
    const withNote = allActions().filter((action) => action.note);

    // 移し先が無いまま名前だけ短くすると、説明が消える
    expect(withNote.length).toBeGreaterThan(0);
    for (const action of withNote) {
      const tooltip = provider.getTreeItem(actionNode(action.command)).tooltip;
      const text =
        typeof tooltip === "string" ? tooltip : (tooltip?.value ?? "");
      expect(text, action.command).toContain(action.note);
    }
  });
});

/**
 * **文言がまた長くならないための網**（作者の指示、2026-09-22
 * 「メニューや設定が口語体すぎるので、もっとメニューっぽく簡潔に」）。
 *
 * 説明文は**二段組み**に揃えてある。
 *
 * ```
 * 要約の1行（体言止め。30字ほど）
 *
 * ・事柄（20字ほど）
 * ・事柄
 *
 * 安全の約束（1行。あれば）
 * ```
 *
 * 見張るのは**先頭の1行と名前の長さ**だけにする。全体の長さを縛ると、
 * 事柄の多い操作（EPUBエディター・校正をまとめて実行）を無理に削ることに
 * なり、**知りたいことが消える**。1行目が短ければ、一覧で読む分には足りる。
 *
 * 40字・14字は、書き換えた時点の実測（1行目の最長38字、名前の最長14字）に
 * 少しだけ余裕を持たせた値である。**超えたら、削るか事柄へ回す。**
 */
describe("メニューの文言の長さ", () => {
  test("説明の1行目は40字以内", () => {
    const tooLong = allActions()
      .map((action) => ({
        command: action.command,
        head: action.detail.split("\n")[0],
      }))
      .filter((entry) => entry.head.length > 40)
      .map((entry) => `${entry.command}（${entry.head.length}字）：${entry.head}`);

    expect(tooLong, "要約は1行に収める。詳しいことは「・」の事柄へ").toEqual([]);
  });

  test("名前は14字以内", () => {
    const tooLong = allActions()
      .filter((action) => action.label.length > 14)
      .map((action) => `${action.command}（${action.label.length}字）：${action.label}`);

    expect(tooLong, "ビューは幅が狭い。補足は note か description へ").toEqual(
      []
    );
  });

  test("事柄は「・」で始め、説明の途中に強調の印を置かない", () => {
    // 強調（`**`）は相談へ渡すときも、マニュアルへ載せるときも落とす手間に
    // なる。二段組みにしたので、目立たせたいことは行を分ければ足りる
    const withEmphasis = allActions()
      .filter((action) => action.detail.includes("*".repeat(2)))
      .map((action) => action.command);

    expect(withEmphasis, "強調ではなく、行を分けて示す").toEqual([]);
  });
});

/**
 * メニューの名前と、コマンドパレットの名前（`package.json` の `title`）。
 *
 * **同じ操作が2つの名前で呼ばれていると、作者は別物だと思う。** 実際、
 * 「シーンメモを開く」と「シーンメモを横に開く」のように、片方だけ直して
 * 食い違ったままの項目が溜まっていた。原則は
 * **`label` ＋（`note` があれば `（note）`）＝ `title`**。
 *
 * **`title` は変えない。** コマンドパレットは名前だけで探す場所なので、
 * 補足が付いていたほうが見つけやすい（`note` を作ったときの裁定）。
 * 揃えるときは、メニュー側の `label`／`note` を直す。
 */
describe("メニュー名とコマンドパレットの名前", () => {
  /** メニューに出る名前（補足を戻した形） */
  function menuTitle(action: { label: string; note?: string }): string {
    return action.note ? `${action.label}（${action.note}）` : action.label;
  }

  function titles(): Map<string, string> {
    const manifest = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8")
    ) as PackageManifest;
    return new Map(
      manifest.contributes.commands.map((entry) => [entry.command, entry.title])
    );
  }

  /**
   * **揃えない項目と、その理由。**
   *
   * ほとんどは「小分類が文脈を持っているので、メニュー側は短くしてある」
   * ——「作品管理 › すでにある原稿を入れる › フォルダから追加」の行に
   * 「フォルダから作品を追加」と書くと、同じ語が2回出る。コマンド
   * パレットには小分類が無いので、あちらは長いままでよい。
   *
   * **足すときは理由を書く。** 理由の書けないずれは、ただの直し忘れである。
   */
  /*
    2026-09-23 のメニューの組み直しで、名前を変えた項目は**コマンドパレットの
    名前も同じにした**（計画 G：名前を変えると title も同じ名前に変える）。
    それで例外が7件消えた（プロット起点・本文起点・フォルダー登録・
    GitHub初期設定・一括抽出・ベクトル検索準備・設定資料集出力）。
    残るのは、名前を変えなかった項目と、右クリックにも出る1件だけである。
  */
  const EXCEPTIONS: Record<string, string> = {
    "novelai.extractSettingsEpisode":
      "並ぶ「一括抽出」と見分けるため、メニューは「単話プロット」と同じ言い方にした。パレットには並びが無いので「設定一括抽出（この話）」のまま（作者の答え 2026-12-24）",
    "novelai.gitRestore": "小分類「GitHub作品管理」の下。並びの短さを揃えている",
    "novelai.openSynopsisDocs":
      "小分類「資料閲覧」の下なので「閲覧」を落とした（狭いサイドバー。2026-10-03）。パレットでは作る操作（作品紹介文・各話あらすじ）と見分けるため「閲覧」を残す",
    "novelai.addWorkFromGithub":
      "小分類「クラウド取得」の下。パレットには小分類が無いので「作品を」を残す",
    "novelai.exportIssueReport":
      "狭いサイドバー（全角9字）に収めるため「を書き出す」を落とした。パレットでは押して何が起きるかが分かるよう残す（設計書8.5）",
    "novelai.restoreDismissedTravelDistances":
      "狭いサイドバー（全角9字）に収めるため「の提案」を落とした。パレットでは何を戻すかが分かるよう残す",
    // 別のパソコンの手元のAI（2026-11-30 作者の答え「パレットだけ頭に付ける」。設計書6.78の18）。
    // メニューは段の見出し「別のパソコンのAI」で分かるので短いまま。パレットには段が無く、
    // 「接続の確認」だけでは［AI接続確認］と見分けられない
    "novelai.registerRemoteAi": "段「別のパソコンのAI」の下。パレットでは頭に「別のパソコンのAI」を付ける",
    "novelai.checkRemoteAi": "段「別のパソコンのAI」の下。パレットでは頭に「別のパソコンのAI」を付ける",
    "novelai.unregisterRemoteAi": "段「別のパソコンのAI」の下。パレットでは頭に「別のパソコンのAI」を付ける",
  };

  test("label＋（note）が package.json の title と一致する", () => {
    const title = titles();
    const mismatched = allActions()
      .filter((action) => !(action.command in EXCEPTIONS))
      .filter((action) => menuTitle(action) !== title.get(action.command))
      .map(
        (action) =>
          `${action.command}：メニュー「${menuTitle(action)}」／パレット「${title.get(action.command)}」`
      );

    expect(mismatched, "label か note を直して揃える（title は変えない）").toEqual(
      []
    );
  });

  test("例外表に、もう食い違っていない項目を残さない", () => {
    // 揃えたのに例外へ残っていると、次にずれたとき素通りする
    const title = titles();
    const stale = Object.keys(EXCEPTIONS).filter((command) => {
      const action = allActions().find((entry) => entry.command === command);
      return !action || menuTitle(action) === title.get(command);
    });

    expect(stale, "揃った項目・消えた項目は例外表から外す").toEqual([]);
  });
});

describe("操作メニューの印の色", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf-8")) as {
    contributes: {
      colors?: { id: string; defaults: Record<string, string> }[];
    };
  };

  /**
   * コードが使う色IDが `package.json` に無いと、VS Codeは**黙って色を付けない**。
   * 例外も警告も出ないので、綴りを間違えても気づけない。
   */
  test("コードが使う色IDが package.json に定義されている", () => {
    const source = readFileSync("src/views/actionDecorations.ts", "utf-8");
    const used = [...source.matchAll(/ThemeColor\("(novelai\.[^"]+)"\)/g)].map(
      (m) => m[1]
    );
    expect(used.length).toBeGreaterThan(0);

    const declared = (pkg.contributes.colors ?? []).map((c) => c.id);
    for (const id of used) {
      expect(declared).toContain(id);
    }
  });

  test("明るいテーマと暗いテーマの両方に色がある", () => {
    for (const color of pkg.contributes.colors ?? []) {
      // 片方だけ決めると、決めていないほうは既定の薄い色に戻る
      expect(color.defaults.light).toMatch(/^#[0-9a-f]{6}$/i);
      expect(color.defaults.dark).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

/**
 * 校正・校閲の並び。
 *
 * 2026-08-22 の作者の指示は「編集部とのやり取りは校正・校閲のいちばん下に」
 * だった。**2026-09-23 の裁定（問4 A）でこれを置き換えた**——校閲開始／終了・
 * 編集部提案確認は、作者／編集者切替と一緒に作品管理の「編集部連携」へ移した。
 * 作者が1人で回す検知と、相手のいる作業を分けるという元の狙いは、
 * 別の小分類にすることでよりはっきり果たせる。
 *
 * **並びは作者が決めたものなので、機械で留める。** 項目を足すときに、
 * うっかり末尾へ差し込むと崩れる——崩れても動きは変わらないので、
 * 実機で気づくまで分からない。
 */
describe("校正・校閲の並び", () => {
  function sectionOf(label: string) {
    for (const group of ACTION_TREE) {
      for (const entry of group.entries) {
        if (entry.kind === "section" && entry.label === label) {
          return { group: group.label, section: entry };
        }
      }
    }
    throw new Error(`「${label}」が見つかりません`);
  }

  test("編集者とのやり取りは、作品管理の「編集者連携」に集める", () => {
    const found = sectionOf("編集者連携");
    expect(found.group).toBe("作品管理");
    // 並びは作業の順：切替 → 渡す → 参加する → 札を掛ける → 直しを置く → 返す → 受け取って見る → 解除
    // （直しを提案するは作者の決定 2026-11-01。編集者モードで校閲中に使う）
    // 取込と確認は「編集部の提案を見る」1つにした（作者の判断 2026-11-01）。
    // 末尾の「編集部提案確認」は編集者モードの画面にだけ出る（`shownInModes`）
    expect(found.section.items.map((item) => item.command)).toEqual([
      "novelai.switchMode",
      "novelai.shareWithEditor",
      "novelai.joinAsEditor",
      "novelai.toggleReviewLock",
      "novelai.proposeEditByHand",
      "novelai.finishReviewAndReturn",
      "novelai.viewEditorProposals",
      "novelai.revokeEditorAccess",
      // 解除のあとに編集用リポジトリを消す（作者モードだけ。設計書5.7.5.4、2026-11-07）
      "novelai.deleteEditingRepository",
      "novelai.reviewProposals",
    ]);

    const proofreading = sectionOf("校正・校閲").section.items.map(
      (item) => item.command
    );
    expect(proofreading).not.toContain("novelai.toggleReviewLock");
    expect(proofreading).not.toContain("novelai.reviewProposals");
  });

  test("校正・校閲には、作者が1人で回す検知が並ぶ", () => {
    const commands = sectionOf("校正・校閲").section.items.map(
      (item) => item.command
    );

    // 先頭はまとめ実行（設計書6.80）。1つずつ押して回る分類なので、
    // まとめて走らせる入口を最初に見せる
    expect(commands[0]).toBe("novelai.runProofreadingSuite");
    expect(commands[1]).toBe("novelai.checkTypos");
    expect(commands).toContain("novelai.checkProofread");
    // 片づけは検知の並びのいちばん後ろ（設計書6.96.4）
    expect(commands[commands.length - 1]).toBe("novelai.pruneFindings");
  });

  test("伏線の並びは、検知 → 手動追加 → 状態変更 → 回収確認 → 一覧", () => {
    // 作者の裁定（2026-09-23）。簡単ステップメニューの4段と同じ順
    const commands = sectionOf("校正・校閲")
      .section.items.map((item) => item.command)
      .filter((command) => /Foreshadow/.test(command));

    expect(commands).toEqual([
      "novelai.checkForeshadows",
      "novelai.addForeshadow",
      "novelai.setForeshadowStatus",
      "novelai.checkForeshadowResolution",
      "novelai.openForeshadows",
    ]);
  });

  test("診断の類は、校正・校閲のすぐ下の「読者診断」に置く", () => {
    const sectionsOf = (label: string): string[] =>
      (ACTION_TREE.find((group) => group.label === label)?.entries ?? [])
        .filter((entry) => entry.kind === "section")
        .map((entry) => entry.label);

    // 工程の順（作者の裁定、2026-09-23 問1 A）。2026-09-24 に「執筆支援」を
    // 工程の束へ割った（B10②）ので、束をまたいで同じ順に並ぶ
    expect(sectionsOf("新作構想")).toEqual([]);
    expect(sectionsOf("作品執筆")).toEqual(["相談・助言", "原稿整備"]);
    expect(sectionsOf("自己校正")).toEqual(["校正・校閲", "読者診断"]);
    expect(sectionsOf("投稿脱稿")).toEqual(["広報支援", "投稿・出力"]);
    expect(sectionsOf("電子出版等")).toEqual([]);
    expect(
      sectionOf("読者診断").section.items.map((item) => item.command)
    ).toEqual([
      "novelai.checkOpening",
      "novelai.openTargetReader",
      // 旧3つの入口は**消さずに隠す**（設計書6.108.6）。コマンドパレットと
      // 既存の呼び出し元のために、ここに残してある（シートと3つの輪は
      // 「ターゲット読者」への転送。2026-09-23）
      "novelai.runReaderTargetDiagnosis",
      "novelai.openTargetSheet",
      "novelai.showThreeCircles",
      // 別の話どうしの似た場面（設計書6.19.10）。読者が「前にも読んだ」と
      // 感じるかを見る道具として、診断の末尾に置く
      "novelai.findSimilarScenes",
    ]);
  });

  test("読者の入口は「ターゲット読者」1つだけが詳細メニューに見える（6.108.6）", () => {
    const visible = sectionOf("読者診断")
      .section.items.filter((item) => !item.hiddenFromActionList)
      .map((item) => item.label);
    // 類似場面検出は読者の入口ではない（読者タイプを扱わない）。並びは末尾
    expect(visible).toEqual(["冒頭診断", "ターゲット読者", "類似場面検出"]);
  });
});

/**
 * 投稿キット（設計書6.68）。
 *
 * **入口は2つとも同じ小分類に置く。** 「新話を投稿する」と、その設定
 * （サイト・URL・投稿済みの基準線）が離れていると、URLを直したいときに
 * どこを探せばよいのか分からない。
 */
/**
 * 告知まわりの入口（実機確認 F-48）。
 *
 * **2つは別の分類にある。** リストの項目文は「広報支援に両方が出るか」と
 * 書いていたが、**「告知の設定」は 2026-09-05 に「作品ごとの設定」へ移してある**
 * （設計書6.56。一度決めればしばらく変えないものを、そこへ集める方針）。
 * 項目文のほうが古かった。
 *
 * どちらの位置も、動かしたら気づけるようにここで固定する。
 */
describe("告知の入口の場所（実機確認 F-48）", () => {
  /** その操作が、どの分類・小分類に居るか */
  function placeOf(command: string): { group: string; section: string } {
    for (const group of ACTION_TREE) {
      for (const entry of group.entries) {
        if (entry.kind !== "section") continue;
        if (entry.items.some((item) => item.command === command)) {
          return { group: group.label, section: entry.label };
        }
      }
    }
    throw new Error(`操作「${command}」がどの小分類にもありません`);
  }

  test("「更新SNS告知文作成」は 投稿脱稿 → 広報支援", () => {
    // 2026-09-24 に「執筆支援」を工程の束へ割った（B10②）。広報は投稿の段
    expect(placeOf("novelai.generateAnnouncement")).toEqual({
      group: "投稿脱稿",
      section: "広報支援",
    });
  });

  test("**「SNS告知設定」は 作品管理 → 作品別設定**（広報支援ではない）", () => {
    // 一度決めればしばらく変えないものを集めた先（設計書6.56）。
    // 2026-09-23 に小分類ごと作品管理へ移した（作品ごとの決めごとなので）。
    // 広報支援へ戻すなら、リストの項目文とこのテストの両方を直すこと
    expect(placeOf("novelai.configureAnnouncement")).toEqual({
      group: "作品管理",
      section: "作品別設定",
    });
  });
});

describe("投稿キットの入口", () => {
  function otherSupport() {
    // 0.33.8で「その他支援」を2つに割った（下の describe に理由）。
    // 投稿まわりは「投稿・出力」（旧「投稿・書き出し」）の側に揃っている
    for (const group of ACTION_TREE) {
      for (const entry of group.entries) {
        if (entry.kind === "section" && entry.label === "投稿・出力") {
          return entry;
        }
      }
    }
    throw new Error("「投稿・出力」が見つかりません");
  }

  test("「新話を投稿する」と「投稿サイトの設定」が同じ小分類に並ぶ", () => {
    const commands = otherSupport().items.map((item) => item.command);

    expect(commands).toContain("novelai.postNewEpisode");
    expect(commands).toContain("novelai.configurePostingSites");
    // 投稿サイト用のコピーの隣（同じ場面で使う操作をばらけさせない）
    expect(commands.indexOf("novelai.configurePostingSites")).toBe(
      commands.indexOf("novelai.postNewEpisode") + 1
    );
  });

  /**
   * ランキングの記録（設計書6.68.5）。**設定の隣に置く。**
   * サイトごとの作品情報を入れる画面（設定）と、そこで見た順位を書き足す
   * 操作は、同じ「投稿サイトとのやり取り」の場面で使う。
   */
  test("「ランキングを記録する」が、投稿サイトの設定の隣に並ぶ", () => {
    const commands = otherSupport().items.map((item) => item.command);

    expect(commands.indexOf("novelai.recordRanking")).toBe(
      commands.indexOf("novelai.configurePostingSites") + 1
    );
  });

  /** **AIは呼ばない。** 呼ぶのは最後の更新告知（別の操作）だけである */
  test("どちらにもAIの印を付けない", () => {
    for (const command of [
      "novelai.postNewEpisode",
      "novelai.configurePostingSites",
      "novelai.recordRanking",
    ]) {
      const action = allActions().find((entry) => entry.command === command);
      expect(action?.usesAI, command).toBeFalsy();
    }
  });
});

/**
 * 「その他支援」を2つに割った（0.33.8、設計書6.17）。
 *
 * **きっかけは相談へ渡す説明の束である。** 小分類ひとまとまりが1つの束に
 * なるので（`core/featureGuide.ts`）、20項目まで育った「その他支援」は
 * 1,499字——上限1,500の1字下だった。上限を上げれば「送る量が機能数に
 * 比例する」行き止まり（設計書6.27）へ戻るので、**小分類そのものを割った。**
 *
 * **線は、作者が使う場面で引いた。** 原稿を書き、整えている最中に押す操作と、
 * 書き上がったものを外へ出す（投稿・印刷・電子書籍・資料の受け渡し）操作は、
 * 同じ日でも違う時間に押す。「その他」という名前で1つに積んでいたのは、
 * 分ける理由が無かったからではなく、**分ける手が入っていなかっただけ**である。
 */
describe("原稿整備と投稿・出力", () => {
  /** 小分類の中身（画面に出ないものも含む） */
  function sectionCommands(label: string): string[] {
    for (const group of ACTION_TREE) {
      for (const entry of group.entries) {
        if (entry.kind === "section" && entry.label === label) {
          return entry.items.map((item) => item.command);
        }
      }
    }
    throw new Error(`「${label}」が見つかりません`);
  }

  /** 小分類の中で、画面に出るもの */
  function shownCommands(label: string): string[] {
    for (const group of ACTION_TREE) {
      for (const entry of group.entries) {
        if (entry.kind === "section" && entry.label === label) {
          return shownEntries(entry.items, true).map((item) => item.command);
        }
      }
    }
    throw new Error(`「${label}」が見つかりません`);
  }

  test("「その他支援」はもう無い", () => {
    const sections = ACTION_TREE.flatMap((group) =>
      group.entries.filter((entry) => entry.kind === "section")
    );

    expect(sections.map((section) => section.label)).not.toContain("その他支援");
  });

  test("原稿整備には、書く・整える操作だけが並ぶ", () => {
    // 2026-09-23 に「原稿づくり」から改名し、校正・校閲の上へ移した
    // （作者の裁定）。単話プロット作成は「プロット」の小分類へ移した
    expect(shownCommands("原稿整備")).toEqual([
      // **書き始めの操作を先頭に置く**（設計書6.36.4）
      "novelai.resumeWriting",
      "novelai.proposeChapters",
      "novelai.chaptersFromHeadings",
      // バックアップの章立てを読む（残課題 B7）。章見出し反映の仲間
      "novelai.importChaptersFromBackup",
      "novelai.convertToMarkdown",
      "novelai.unifyEol",
      // Shift_JIS の原稿を UTF-8 に（設計書5.4.2、0.149.0）。改行の統一の仲間
      "novelai.convertToUtf8",
      // 手書きの写真から下書きを起こす（設計書6.117）
      "novelai.transcribePhotos",
    ]);
    // 原稿エディターにもある操作は画面から外したが、木には残す
    // （作者の裁定、2026-09-23 問5 A。コマンドパレットと簡単ステップメニューが引く）
    const all = sectionCommands("原稿整備");
    for (const command of [
      "novelai.openSceneMemos",
      "novelai.openVertical",
      "novelai.readManuscriptAloud",
      "novelai.dictationClean",
      "novelai.addRuby",
      "novelai.addEmphasis",
    ]) {
      expect(all, command).toContain(command);
    }
    // 外へ出す操作は入れない
    expect(all).not.toContain("novelai.copyForPosting");
    expect(all).not.toContain("novelai.exportEpub");
  });

  test("投稿・出力には、外へ出す操作だけが並ぶ", () => {
    const commands = shownCommands("投稿・出力");

    // 投稿の案内が先頭。「コピー（投稿サイト用）」は画面から外した（問5 A）が、
    // 木には残り、原稿エディターと簡単ステップメニューから使う
    expect(commands[0]).toBe("novelai.postNewEpisode");
    expect(sectionCommands("投稿・出力")).toContain("novelai.copyForPosting");
    for (const command of [
      "novelai.generateSettingsDocs",
      "novelai.exportImeDictionary",
    ]) {
      expect(commands, command).toContain(command);
    }
    expect(commands).not.toContain("novelai.addRuby");
    // 印刷と電子書籍は「電子出版等」の束へ移した（2026-09-24 B10②。
    // 簡単ステップメニューの「7. 電子出版等」と同じ置き場）
    expect(sectionCommands("投稿・出力")).not.toContain("novelai.exportPdf");
    expect(sectionCommands("投稿・出力")).not.toContain("novelai.openEpubEditor");
    const publishing = ACTION_TREE.find((group) => group.label === "電子出版等");
    expect(
      (publishing?.entries ?? []).map((entry) =>
        entry.kind === "action" ? entry.command : entry.label
      )
    ).toEqual([
      "novelai.exportPdf",
      "novelai.openEpubEditor",
      "novelai.exportEpub",
    ]);
  });

  /**
   * IME辞書が古いままだと、抽出した語が変換に出ない（6.17.1）。
   * **印は、その操作が入っている小分類に付ける。** 割ったときに置き去りに
   * すると、閉じたままの小分類の中で古びていることに気づけない。
   */
  test("IME辞書の印は、投稿・出力の側に付く", () => {
    const section = ACTION_TREE.flatMap((group) =>
      group.entries.filter(
        (entry) => entry.kind === "section" && entry.label === "投稿・出力"
      )
    )[0];
    const writing = ACTION_TREE.flatMap((group) =>
      group.entries.filter(
        (entry) => entry.kind === "section" && entry.label === "原稿整備"
      )
    )[0];

    expect(section?.kind === "section" ? section.counter : undefined).toBe(
      "staleImeDictionary"
    );
    expect(writing?.kind === "section" ? writing.counter : "無い").toBeUndefined();
  });
});

describe("ブラウザ版でだけ出す操作", () => {
  /**
   * 作者の指摘（2026-08-26）：「操作メニューのヘルプの動作を診断ってまだ使うでしょうか？」
   *
   * ブラウザ版で保存できないときの切り分けに作ったもので、**手元では出番が無い**。
   * この作品の原則は「消さずに押せなくして理由を出す」だが、ここは例外である
   * ——**手元でも動くので、押せない理由を書けない。**
   */
  test("手元のVS Codeでは出さない", () => {
    const item = allActions().find(
      (action) => action.command === "novelai.diagnoseWeb"
    );

    expect(item?.browserOnly).toBe(true);
    expect(isItemVisibleInRuntime(item!, true)).toBe(false);
  });

  test("ブラウザ版では、相談へ渡す一覧には出る（詳細メニューの画面には出さない）", () => {
    // 作者の書き込み「削除で」（2026-09-23）で、ブラウザ版の詳細メニューからも
    // 外した。**環境で動くかどうか**（isItemVisibleInRuntime）は変えない——
    // 相談へ渡す機能の一覧は、ブラウザ版ではこの操作を知っているべきである
    const item = allActions().find(
      (action) => action.command === "novelai.diagnoseWeb"
    );

    expect(isItemVisibleInRuntime(item!, false)).toBe(true);
    expect(isItemShownInActionList(item!, false)).toBe(false);
  });

  test("印の無い操作は、どちらでも出す", () => {
    const item = allActions().find(
      (action) => action.command === "novelai.showVersion"
    );

    expect(isItemVisibleInRuntime(item!, true)).toBe(true);
    expect(isItemVisibleInRuntime(item!, false)).toBe(true);
  });

  test("小分類は絞り込みで消えない", () => {
    // 中身が空になっても見出しは残す（`visibleEntries` は action だけを見る）
    const entries = [
      // `icon` は ActionSection の必須項目（画面が codicon を引く）
      { kind: "section" as const, label: "小分類", icon: "folder", items: [] },
      {
        kind: "action" as const,
        command: "novelai.diagnoseWeb",
        label: "診断",
        icon: "pulse",
        requiresWork: false,
        detail: "",
        browserOnly: true,
      },
    ];

    expect(visibleEntries(entries, true)).toHaveLength(1);
    expect(visibleEntries(entries, false)).toHaveLength(2);
  });

  test("コマンドそのものは残す", () => {
    // 手元で切り分けが要るときは、コマンドパレットから呼べる
    const commands = allActions().map((action) => action.command);

    expect(commands).toContain("novelai.diagnoseWeb");
  });
});

/**
 * 相談の入口を、相談の画面そのものへ移した（作者の指定、2026-09-03）。
 *
 * 横の細いパネルの「メインに表示」ボタンが入口になったので、詳細メニューの
 * 項目は要らなくなった。**ただし木からは消さない**——簡単ステップメニューが
 * コマンドIDでこの項目を引いており（`stepMenu.ts`）、消すと見出しと説明を
 * 失う。0.29.9 で作った `hiddenFromActionList`（設計書6.56.3）で、
 * 実体を残したまま画面にだけ出さない。
 */
describe("相談の項目は、木に残して画面から隠す", () => {
  function chatPanelAction() {
    return allActions().find(
      (action) => action.command === "novelai.openChatPanel"
    );
  }

  test("木には残る（簡単ステップメニューが参照している）", () => {
    const action = chatPanelAction();

    expect(action, "木から消すと簡単ステップメニューが壊れる").toBeTruthy();
    // 開き方は名前へ入れた（2026-11-14。2026-11-02 に同じ名前へそろえて副ラベルで分けたのを、
    // 副ラベルを置かない決まりに合わせて直した）。`package.json` の title と同じ
    expect(action?.label).toBe("AIに相談（大きく開く）");
    expect(action?.note).toBeUndefined();
    expect(action?.description).toBeUndefined();
    // 隠すのは画面だけ。動く環境かどうかの判定には混ぜない
    expect(isItemVisibleInRuntime(action!, true)).toBe(true);
  });

  test("詳細メニューの画面には出さない", () => {
    const action = chatPanelAction();

    expect(action?.hiddenFromActionList).toBe(true);
    expect(isItemShownInActionList(action!, true)).toBe(false);
  });

  test("「作品執筆 › 相談・助言」を描画すると、この項目だけが落ちる", () => {
    const group = ACTION_TREE.find((entry) => entry.label === "作品執筆");
    const section = group?.entries.find(
      (entry) => entry.kind === "section" && entry.label === "相談・助言"
    );
    if (section?.kind !== "section") throw new Error("相談・助言が無い");
    // 木の型そのままで受けると、`kind` で絞り込むだけで command が読める
    const has = (entries: readonly (ActionItem | ActionSection)[]) =>
      entries.some(
        (entry) =>
          entry.kind === "action" && entry.command === "novelai.openChatPanel"
      );

    // 画面（getChildren）が使うのは shownEntries のほう
    expect(has(shownEntries(section.items, true))).toBe(false);
    // AIへ渡す機能の一覧・実機確認リストが使うほうには残る
    expect(has(visibleEntries(section.items, true))).toBe(true);
    // 見出しごと畳まれてはいない（ほかの操作が残っている）
    expect(shownEntries(section.items, true).length).toBeGreaterThan(0);
  });

  /**
   * **横の細いパネルを開く入口を、いちばん下に単独で置く**（作者の指定、
   * 2026-09-23「相談パネルを開く」）。見出しを挟まないので、分類を開かず
   * に押せる。
   */
  test("「相談パネルを開く」は、相談・助言の見えている項目のいちばん下（作者の指定、2026-09-23）", () => {
    const support = ACTION_TREE.find((group) => group.label === "作品執筆");
    const section = support?.entries.find(
      (entry) => entry.kind === "section" && entry.label === "相談・助言"
    );
    expect(section?.kind).toBe("section");
    if (section?.kind !== "section") return;
    const visible = section.items.filter(
      (item) => item.kind === "action" && !item.hiddenFromActionList
    );
    const last = visible[visible.length - 1];
    expect(last?.kind === "action" ? last.command : undefined).toBe("novelai.openChat");
    // 名前は「相談パネルを開く」から「AIに相談」へ（作者の判断 2026-11-02）。大きく開くほうは名前で分けた（2026-11-14）
    expect(last?.kind === "action" ? last.label : undefined).toBe("AIに相談");
    expect(last?.kind === "action" ? last.description : undefined).toBeUndefined();
    // 最上位には、もう単独の行として出ない
    const provider = new ActionListProvider(fakeRegistry(), memoryStore());
    const top = provider.getChildren();
    expect(top.some((node) => node.type === "action" && node.item.command === "novelai.openChat")).toBe(false);
    expect(TreeItemCollapsibleState.None).toBeDefined();
  });

  /**
   * 助言方針・あなた自身の読者タイプは、作家タイプ診断へ入口をまとめた
   * （作者の裁定、2026-09-23）。**コマンドは残す**——コマンドパレットと、
   * 相談の中の案内から今までどおり呼べる。
   */
  test("助言方針と読者タイプは、木に残したまま画面から隠す", () => {
    for (const command of [
      "novelai.setAdvicePolicy",
      "novelai.setAuthorReaderType",
    ]) {
      const action = allActions().find((entry) => entry.command === command);
      expect(action, command).toBeTruthy();
      expect(isItemShownInActionList(action!, true), command).toBe(false);
      expect(isItemVisibleInRuntime(action!, true), command).toBe(true);
    }
  });

  /**
   * 「EPUBへ書き出す」の入口を、エディターの中へ一本化した
   * （作者の指定、2026-09-04）。書き出しボタンはEPUBエディターの中に
   * 既にあり、外にも同じ入口があると「どちらから出すのが正しいのか」が
   * 分からない。**コマンド自体は残す**（エディターから呼ぶため）。
   */
  test("EPUBの書き出しは、木に残したまま画面から隠す", () => {
    const action = allActions().find(
      (entry) => entry.command === "novelai.exportEpub"
    );

    expect(action, "木から消すとエディターの説明の出どころが無くなる").toBeTruthy();
    expect(action?.hiddenFromActionList).toBe(true);
    expect(isItemShownInActionList(action!, true)).toBe(false);
    // 隠すのは画面だけ。動く環境かどうかの判定には混ぜない
    expect(isItemVisibleInRuntime(action!, true)).toBe(true);
  });

  /**
   * **コマンドパレットも塞ぐ**（0.32.0のレビュー）。詳細メニューからだけ
   * 消しても、Ctrl+Shift+P で「EPUBを書き出す（試作）」が出てきては
   * 「どちらから出すのが正しいのか」が分からないままである。
   */
  test("EPUBの書き出しは、コマンドパレットにも出さない", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8")
    ) as PackageManifest;
    const hidden = manifest.contributes.menus.commandPalette
      .filter((entry) => entry.when === "false")
      .map((entry) => entry.command);

    expect(hidden).toContain("novelai.exportEpub");
  });

  test("「相談作品選択」はそのまま出す", () => {
    const chooseWork = allActions().find(
      (action) => action.command === "novelai.chooseChatWork"
    );

    expect(chooseWork, "相談作品選択が見当たらない").toBeTruthy();
    expect(chooseWork?.hiddenFromActionList).toBeFalsy();
  });

  /**
   * 「作者／編集者切替」は 2026-08-31 に詳細メニューから隠し、`novelai.mode` の
   * 設定から切り替える運用にしていた。**2026-09-23 にまた出した**（作者の
   * 裁定 問4 A）——編集部と組む操作を作品管理の「編集部連携」へ集めたので、
   * その先頭に置く。設定管理からも今までどおり切り替えられる。
   */
  test("「作者／編集者切替」は、編集者連携の先頭に出す", () => {
    const action = allActions().find(
      (entry) => entry.command === "novelai.switchMode"
    );

    expect(action?.label).toBe("作者／編集者切替");
    expect(action?.hiddenFromActionList).toBeFalsy();
    expect(isItemShownInActionList(action!, true)).toBe(true);
  });
});

/**
 * 開発ビルド限定だった「Ollamaのストリーミング受信を切り替える」は
 * 0.45.0 で撤去した（設定 `novelai.ollama.streaming` に置き換わったため）。
 * **押しても何も起きないボタンを残さない**ことは、下の
 * 「並べた操作はすべてpackage.jsonに登録されている」が見張る。
 */
describe("撤去した開発用の操作", () => {
  test("メニューに `novelai.dev.*` は1件も残っていない", () => {
    expect(
      allActions().filter((action) => action.command.startsWith("novelai.dev."))
    ).toEqual([]);
  });
});

/**
 * 更新告知文の置き場所（実機確認リスト F-48）。
 *
 * **「SNS告知設定」（旧「告知の設定」）は広報支援に無い。** 0.29.7 で
 * 「拡張機能の設定」→「作品ごとの設定」へ集約し（設計書6.56）、2026-09-23 に
 * 小分類ごと「作品管理 → 作品別設定」へ移した。項目文のほうが古い。
 */
describe("更新告知文の置き場所", () => {
  /** 分類→小分類の中に並ぶコマンド */
  function itemsIn(groupLabel: string, sectionLabel: string): string[] {
    const group = ACTION_TREE.find((entry) => entry.label === groupLabel);
    const section = group?.entries.find(
      (entry) => entry.kind === "section" && entry.label === sectionLabel
    );
    return section?.kind === "section"
      ? section.items.map((item) => item.command)
      : [];
  }

  test("「SNS告知設定」は「作品管理 → 作品別設定」にある（実機確認リスト F-48 の代わり）", () => {
    expect(itemsIn("作品管理", "作品別設定")).toContain(
      "novelai.configureAnnouncement"
    );
    // 広報支援からは外してある（同じものを2か所に置かない）
    expect(itemsIn("投稿脱稿", "広報支援")).not.toContain(
      "novelai.configureAnnouncement"
    );
  });

  /** 訊いて保存するだけなので、印を付けると料金が出るように見える */
  test("「告知の設定」にはAIの印を付けない（実機確認リスト F-48 の代わり）", () => {
    const item = allActions().find(
      (action) => action.command === "novelai.configureAnnouncement"
    );
    expect(item?.usesAI).toBeFalsy();
  });
});

/**
 * 「テスト中」の分類（実機確認リストからの写し）は 0.45.0 で撤去した
 * （作者の指示、2026-09-10）。**どの環境でも同じ分類が並ぶ**——
 * 出し分けが消えたので、開発ホストかどうかを渡す引数も無くなった。
 */
describe("分類の出し分けは環境で変わらない", () => {
  test("F5でもストア版でも、同じ分類が並ぶ", () => {
    const labels = new ActionListProvider(fakeRegistry(), memoryStore())
      .getChildren()
      .map((node) => (node.type === "group" ? node.group.label : ""));

    expect(labels).not.toContain("テスト中");
    for (const label of ["執筆データ", "作品管理", "自己校正", "ヘルプ"]) {
      expect(labels, label).toContain(label);
    }
  });
});

/**
 * 「読者の反応を取り込む」の説明（0.76.7）。
 *
 * 「対応はカクヨムとアルファポリスだけ」と書いていたが、ヘルパーが
 * 読者の反応を読むのは**カクヨムと Narou.fun（なろうの数）**である
 * （アルファポリスは画面を実機で確かめるまで読み取りを止めている）。
 * 説明と実際が食い違うと、作者は読めないサイトで押して手詰まりになる。
 */
describe("読者の反応を取り込むの説明", () => {
  const item = allActions().find(
    (action) => action.command === "novelai.importReaderStats"
  );

  test("ヘルパーが読めるサイトを、実際のとおりに書く", () => {
    expect(item).toBeDefined();
    expect(item!.detail).toContain("カクヨム");
    expect(item!.detail).toContain("Narou.fun");
    expect(item!.detail).not.toContain("アルファポリスだけ");
    // 読めないサイトには手入力の道がある
    expect(item!.detail).toContain("手入力");
  });
});
