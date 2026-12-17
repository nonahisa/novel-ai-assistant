import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  COMMAND_FEATURES,
  FEATURE_COLUMNS,
  WORK_TREE_NODE_KINDS,
  WORK_TYPE_COLUMNS,
  WORK_TYPE_CONTEXT_UNSET,
  COMMAND_KIND_FEATURES,
  KIND_CONTEXT_SUFFIXES,
  featureOfCommand,
  isCommandVisibleForColumn,
  isCommandVisibleForKind,
  isCommandVisibleForSomeWork,
  isCommandVisibleForWorkType,
  kindMismatchMessage,
  scriptOnlyMessage,
  workTypeContextValue,
  type WorkTypeColumn,
} from "../../../src/core/workTypeVisibility";
import { WORK_KINDS } from "../../../src/core/workKind";
import { allActions } from "../../../src/views/actionList";

/**
 * タイプ×機能の対応表（設計書6.70.1）。
 *
 * **表は1か所しか無い。** 簡単ステップメニューと右クリック
 * （`package.json` の `when`）の両方がこれを読む。写しを作ると、
 * 片方だけ直したときに「ステップでは消えているのに右クリックには出る」
 * が起きて、しかも画面を見比べるまで気づけない。
 *
 * ここで確かめるのは3つ。
 *
 * 1. **表に漏れが無いこと**——登録したコマンドを表へ足し忘れると、
 *    どのタイプでも黙って出続ける（隠れるより安全な向きだが、
 *    分類したつもりで分類できていないことに気づけない）
 * 2. **小説では何も減らないこと**——いままでの作品の見え方を変えない
 * 3. **`package.json` の `when` が表と噛み合うこと**——正規表現は
 *    型検査もテストも通らない文字列なので、ここで実際に照合する
 */

interface PackageManifest {
  contributes: {
    commands: Array<{ command: string }>;
    menus: Record<string, Array<{ command: string; when?: string }>>;
  };
}

const manifest = JSON.parse(
  readFileSync(new URL("../../../package.json", import.meta.url), "utf8")
) as PackageManifest;

/**
 * 表から外してよいコマンド。**いまは1件も無い。**
 *
 * 0.45.0 まで、開発ビルドだけの道具（`novelai.dev.*`）を除いていた。
 * 道具ごと撤去したので、**全コマンドが表に載る**（設計書6.26）。
 */
const OUT_OF_TABLE: RegExp[] = [];

function inTable(command: string): boolean {
  return !OUT_OF_TABLE.some((pattern) => pattern.test(command));
}

/**
 * その `when` に噛み合う contextValue をすべて挙げる。
 *
 * **ノードの種別は `workTypeVisibility` から取る。** ここに写しを置くと、
 * 種別を足したとき（メモの枝、6.71）に**新しい項目だけが照合から漏れ**、
 * 検査が素通りする。
 */
function matchedContextValues(when: string): string[] {
  // 種類の軸（設計書6.109.7）の印も候補へ入れる。物語でない種類だけが
  // 後ろに `-essay` のような印を持つ
  const kindSuffixes = ["", ...KIND_CONTEXT_SUFFIXES.map((kind) => `-${kind}`)];
  const candidates = WORK_TREE_NODE_KINDS.flatMap((kind) =>
    [...WORK_TYPE_COLUMNS, WORK_TYPE_CONTEXT_UNSET].flatMap((suffix) =>
      kindSuffixes.map((kindSuffix) => `${kind}-${suffix}${kindSuffix}`)
    )
  );
  return candidates.filter((value) => matchesViewItem(when, value));
}

/**
 * `when` の `viewItem` の条件だけを取り出して照合する。
 *
 * VS Code の式言語をここで実装したいわけではない。見るのは
 * `viewItem =~ /…/` と `viewItem == …` の2つだけで、それ以外の項
 * （`view == novelai.works`）は作品一覧のときに真になる前提で読み飛ばす。
 */
function matchesViewItem(when: string, contextValue: string): boolean {
  const regex = /viewItem\s*=~\s*\/(.+?)\/(?=\s|$)/.exec(when);
  if (regex) return new RegExp(regex[1]).test(contextValue);
  const equals = /viewItem\s*==\s*([A-Za-z0-9_-]+)/.exec(when);
  if (equals) return equals[1] === contextValue;
  // `viewItem` を見ない項目は、どのノードにも出る
  return true;
}

describe("表に漏れが無い", () => {
  test("package.json に登録した全コマンドが表に載っている", () => {
    const missing = manifest.contributes.commands
      .map((entry) => entry.command)
      .filter((command) => inTable(command) && !featureOfCommand(command));

    expect(missing, "表に無いコマンド").toEqual([]);
  });

  test("詳細メニューに並ぶ全コマンドが表に載っている", () => {
    const missing = allActions()
      .map((action) => action.command)
      .filter((command) => inTable(command) && !featureOfCommand(command));

    expect(missing).toEqual([]);
  });

  test("表に、実在しないコマンドが残っていない", () => {
    // コマンドを改名したときに、古い名前が表へ残り続けないようにする
    const declared = new Set(
      manifest.contributes.commands.map((entry) => entry.command)
    );

    expect(
      Object.keys(COMMAND_FEATURES).filter((command) => !declared.has(command))
    ).toEqual([]);
  });

  test("機能分類には、必ず1つ以上のタイプが並ぶ", () => {
    // どのタイプでも出ない分類は、機能を消したのと同じである
    for (const [feature, columns] of Object.entries(FEATURE_COLUMNS)) {
      expect(columns.length, feature).toBeGreaterThan(0);
    }
  });
});

describe("小説では、いままでどおり全部見える", () => {
  test("表に載っているコマンドは、小説ではすべて見える", () => {
    const hidden = Object.keys(COMMAND_FEATURES).filter(
      (command) => !isCommandVisibleForColumn(command, "novel")
    );

    /*
      **小説から消えてよいのは、創作メモ集にしか置き場の無い操作と、台本だけの操作。**

      「台本の書式への変換」（設計書6.70.4）は、小説の地の文をト書きの形へ
      書き換えてしまうので、小説の話には出さない。

      「このメモを作品へ移管」（設計書6.71）は、移す元がメモ集の
      メモであることが前提の操作である。小説の話に出しても、
      移す先が「本文から設定資料の下へ」になってしまう。

      ここを配列で固定しているのは、**うっかり物語向けの機能を
      メモ集専用にしても気づけるようにする**ためである。
    */
    expect(hidden, "小説で消えるコマンド").toEqual([
      "novelai.convertToScriptFormat",
      "novelai.transferMemoToWork",
    ]);
  });

  test("タイプを決めていない作品でも、すべて見える", () => {
    // **「決めていない」を「合わない」と読み替えない。**
    // プロットに形式を書いていない作品から機能が消えてはいけない
    for (const command of Object.keys(COMMAND_FEATURES)) {
      expect(isCommandVisibleForWorkType(command, undefined), command).toBe(
        true
      );
    }
  });

  test("表に無いコマンドは、隠さずに出す", () => {
    // 隠しすぎより見えすぎのほうが安全（漏れは上のテストが知らせる）
    expect(isCommandVisibleForColumn("novelai.まだ無いもの", "memo")).toBe(true);
  });
});

describe("タイプに合わない操作は出さない", () => {
  const storyOnly = [
    "novelai.createPlot",
    // プロットモードの画面（設計書6.4.8）
    "novelai.openPlotMode",
    "novelai.generatePlot",
    "novelai.generateSynopses",
    "novelai.checkContradictions",
    "novelai.checkForeshadows",
    "novelai.checkDeviations",
    "novelai.proposeChapters",
    "novelai.startChapter",
    "novelai.exportEpub",
    "novelai.extractSettings",
    "novelai.openSettingsPanel",
  ];

  test("物語向けは、創作メモ集とSNS記事では出ない", () => {
    for (const command of storyOnly) {
      expect(isCommandVisibleForColumn(command, "memo"), command).toBe(false);
      expect(isCommandVisibleForColumn(command, "sns"), command).toBe(false);
    }
  });

  test("物語向けは、脚本では出る", () => {
    // 脚本は物語である。数える単位が「話」なのも小説と同じ
    for (const command of storyOnly) {
      expect(isCommandVisibleForColumn(command, "script"), command).toBe(true);
    }
  });

  test("話数の挿入・削除は、番号で数えるタイプだけ", () => {
    for (const command of [
      "novelai.insertEpisodeBefore",
      "novelai.removeEpisodeAndRenumber",
    ]) {
      expect(isCommandVisibleForColumn(command, "novel"), command).toBe(true);
      expect(isCommandVisibleForColumn(command, "script"), command).toBe(true);
      // SNS記事は日付、創作メモ集は題名で並ぶ。番号を詰め直す操作が無い
      expect(isCommandVisibleForColumn(command, "sns"), command).toBe(false);
      expect(isCommandVisibleForColumn(command, "memo"), command).toBe(false);
    }
  });

  test("メモの追加・削除は、どのタイプでも出る（設計書6.71）", () => {
    // メモはどの作品にも要る。**メモ集だけのものではない**
    for (const command of ["novelai.addWorkMemo", "novelai.removeWorkMemo"]) {
      for (const column of WORK_TYPE_COLUMNS) {
        expect(
          isCommandVisibleForColumn(command, column),
          `${command}/${column}`
        ).toBe(true);
      }
    }
  });

  test("メモの移管は、創作メモ集だけに出る（設計書6.71）", () => {
    expect(isCommandVisibleForColumn("novelai.transferMemoToWork", "memo")).toBe(
      true
    );
    for (const column of ["novel", "sns", "script"] as const) {
      expect(
        isCommandVisibleForColumn("novelai.transferMemoToWork", column),
        column
      ).toBe(false);
    }
  });

  test("メモの移管は、タイプ未設定にも出ない（unsetは絞らない方針の唯一の例外）", () => {
    // 移管はファイルを作品から抜く操作で、小説の原稿を誤ってメモへ移す
    // 事故のほうが「未設定では見せる」利便より重い（本体の裁定、2026-09-04）。
    // package.json の when も episode-memo の完全一致であること
    const manifest = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8")
    ) as {
      contributes: {
        menus: Record<string, Array<{ command: string; when?: string }>>;
      };
    };
    const entry = manifest.contributes.menus["view/item/context"].find(
      (item) => item.command === "novelai.transferMemoToWork"
    );
    // 後ろの `(-(essay|lyrics))?` は種類の印（設計書6.109.7）。メモ集の
    // エッセイでもメモは移せる
    expect(entry?.when).toContain("/^episode-memo(-(essay|lyrics))?$/");
    expect(entry?.when).not.toContain("unset");
  });

  test("執筆統計・校正・同期・投稿キットは、どのタイプでも出る", () => {
    for (const command of [
      "novelai.showWritingStats",
      "novelai.checkTypos",
      "novelai.checkNotation",
      "novelai.checkProofread",
      "novelai.gitSync",
      "novelai.postNewEpisode",
      "novelai.copyForPosting",
      // **タイプを変える入口が消えては、間違えて選んだタイプから戻れない**
      "novelai.setPlotBasics",
    ]) {
      for (const column of WORK_TYPE_COLUMNS) {
        expect(isCommandVisibleForColumn(command, column), `${command}/${column}`).toBe(
          true
        );
      }
    }
  });
});

describe("右クリック（package.json の when）が表と噛み合う", () => {
  const contextMenu = manifest.contributes.menus["view/item/context"];
  /**
   * タイプを持たない行（未登録の自分の作品の枠と、その見出し・ほかの機械の作品・
   * 書庫の段〈設計書6.97.9〉）だけを狙う when
   */
  const UNTYPED_ROW = /viewItem\s*=~\s*\/\^(?:ownWorkFrame|ownWorksHeader-hasHidden|otherMachineWork|library)\$\//;

  test("タイプを持たない枠の項目は、枠と見出しの印だけを狙う（作品・章・話の行に出ない）", () => {
    const frames = contextMenu.filter((entry) => UNTYPED_ROW.test(entry.when ?? ""));
    expect([...new Set(frames.map((entry) => entry.command))].sort()).toEqual([
      "novelai.cloneSyncedWork",
      "novelai.createWorkInLibrary",
      "novelai.fetchOwnWorkBackup",
      "novelai.forgetSyncedWork",
      "novelai.hideOwnWork",
      "novelai.importOwnWorkBackupFile",
      "novelai.restoreHiddenOwnWorks",
    ]);
    for (const entry of frames) {
      expect(matchedContextValues(entry.when ?? ""), entry.command).toEqual([]);
    }
  });

  test("作品一覧の項目は、すべてタイプ付きの contextValue で絞っている", () => {
    // `viewItem == work` のような素の値が残っていると、タイプで
    // 絞ったつもりの項目が全タイプに出続ける
    for (const entry of contextMenu) {
      expect(entry.when, entry.command).toMatch(/viewItem\s*=~/);
    }
  });

  test("出す・出さないが、表のとおりになっている", () => {
    // **unset（タイプ未設定）を含めない唯一の例外**：メモの移管。
    // ファイルを作品から抜く操作で、未設定の小説の原稿を誤ってメモへ
    // 移す事故のほうが「未設定では見せる」利便より重い（本体の裁定、2026-09-04）
    // 台本の書式への変換（設計書6.70.4）も同じ理由：台本と分かっている話だけに出す。
    // 台本の作品は、形式が未設定でも話の印が `episode-script` になる（下の「台本の話の印」）
    const UNSET_EXCLUDED = new Set([
      "novelai.transferMemoToWork",
      "novelai.convertToScriptFormat",
    ]);

    for (const entry of contextMenu) {
      // 「未登録の自分の作品」の枠（2026-11-01）は登録する前の作品で、タイプがまだ無い。
      // タイプの軸に乗らない行なので、ここでは数えない（印は `ownWorkFrame` の1つだけ）
      if (UNTYPED_ROW.test(entry.when ?? "")) continue;
      const matched = matchedContextValues(entry.when ?? "");
      const kinds = new Set(matched.map((value) => value.split("-")[0]));

      // 1つのノード種別（作品・章・話）だけに出る
      expect(kinds.size, `${entry.command} の when`).toBe(1);
      const kind = [...kinds][0];

      const columns = [
        ...WORK_TYPE_COLUMNS.filter((column) =>
          isCommandVisibleForColumn(entry.command, column)
        ),
        // タイプを決めていない作品では絞り込まない（例外は上の一覧だけ）
        ...(UNSET_EXCLUDED.has(entry.command) ? [] : [WORK_TYPE_CONTEXT_UNSET]),
      ];
      // 種類の軸（設計書6.109.7）。物語の種類は印を持たない（""）
      const kindSuffixes = [
        "",
        ...KIND_CONTEXT_SUFFIXES.filter((kindKey) =>
          isCommandVisibleForKind(entry.command, kindKey)
        ).map((kindKey) => `-${kindKey}`),
      ];
      const expected = columns.flatMap((suffix) =>
        kindSuffixes.map((kindSuffix) => `${kind}-${suffix}${kindSuffix}`)
      );

      expect([...matched].sort(), entry.command).toEqual(expected.sort());
    }
  });

  test("contextValue の作り方が、when の想定と同じ", () => {
    // 表と `when` が合っていても、ツリーが別の文字列を入れていれば
    // 何も出ない（実際に噛み合っていることを、両側から確かめる）
    expect(workTypeContextValue("episode", "memo")).toBe("episode-memo");
    expect(workTypeContextValue("work", "long")).toBe("work-novel");
    // メモの枝（設計書6.71）。作品と話の印に紛れないよう別の種別にする
    expect(workTypeContextValue("memoFolder", "long")).toBe("memoFolder-novel");
    expect(workTypeContextValue("memoFile", "sns")).toBe("memoFile-sns");
    expect(workTypeContextValue("chapter", undefined)).toBe(
      `chapter-${WORK_TYPE_CONTEXT_UNSET}`
    );

    const values: string[] = [];
    for (const column of [...WORK_TYPE_COLUMNS, undefined] as Array<
      WorkTypeColumn | undefined
    >) {
      values.push(`episode-${column ?? WORK_TYPE_CONTEXT_UNSET}`);
    }
    const insert = contextMenu.find(
      (entry) => entry.command === "novelai.insertEpisodeBefore"
    );
    expect(
      values.filter((value) => matchesViewItem(insert?.when ?? "", value))
    ).toEqual(["episode-novel", "episode-script", "episode-unset"]);
  });
});

/**
 * 種類の軸（設計書6.109.7）。
 *
 * エッセイ・記事と歌詞・詩は物語ではないので、人物・筋・伏線を扱う操作に
 * 意味が無い。**消さずに隠す**——右クリック・詳細メニュー・ステップからは
 * 外すが、コマンドパレットからは呼べ、押せば「使いません」と断る。
 * 台本・漫画の原作は物語なので、何も減らさない。
 */
describe("作品の種類で、物語向けの操作を隠す", () => {
  const narrative = [
    "novelai.checkContradictions",
    "novelai.checkFactContradictions",
    "novelai.checkForeshadows",
    "novelai.openForeshadows",
    "novelai.checkDeviations",
    "novelai.createEpisodePlot",
    "novelai.checkEpisodePlot",
    "novelai.extractSettings",
    "novelai.extractCharactersOnly",
    "novelai.openSettingsPanel",
    "novelai.openRelationGraph",
    "novelai.openChronicle",
    "novelai.finishNewWork",
  ];

  test("物語の種類（小説・台本・漫画の原作）では、人物・矛盾・伏線が残る", () => {
    for (const kind of ["novel", "script", "manga"] as const) {
      for (const command of narrative) {
        expect(isCommandVisibleForKind(command, kind), `${command}/${kind}`).toBe(
          true
        );
      }
    }
  });

  test("エッセイ・記事と歌詞・詩では、物語向けの操作が隠れる", () => {
    for (const kind of ["essay", "lyrics"] as const) {
      for (const command of narrative) {
        expect(isCommandVisibleForKind(command, kind), `${command}/${kind}`).toBe(
          false
        );
      }
    }
  });

  test("プロット・章立て・あらすじ・EPUB・校正は、どの種類でも残る", () => {
    // エッセイにも「伝えたいこと・構成」のプロットがあり（6.109.3）、
    // 随筆集・詩集も章に分けて本にする
    for (const command of [
      "novelai.createPlot",
      "novelai.openPlotMode",
      "novelai.startChapter",
      "novelai.proposeChapters",
      "novelai.generateSynopses",
      "novelai.generateWorkBlurb",
      "novelai.exportEpub",
      "novelai.checkTypos",
      "novelai.checkProofread",
      "novelai.showWritingStats",
      // 種類を変える入口が消えると、間違えた種類から戻れない
      "novelai.setWorkKind",
    ]) {
      for (const kind of WORK_KINDS.map((def) => def.key)) {
        expect(isCommandVisibleForKind(command, kind), `${command}/${kind}`).toBe(
          true
        );
      }
    }
  });

  test("種類が分からなければ隠さない", () => {
    for (const command of narrative) {
      expect(isCommandVisibleForKind(command, undefined), command).toBe(true);
    }
  });

  test("小説では、種類の軸で何も減らない", () => {
    for (const command of Object.keys(COMMAND_FEATURES)) {
      // 台本だけの操作（設計書6.70.4）。形式の表でも小説から外してある
      if (command === "novelai.convertToScriptFormat") continue;
      expect(isCommandVisibleForKind(command, "novel"), command).toBe(true);
    }
  });

  test("物語向け（story）の操作は、種類の表で1つずつ判断してある", () => {
    // 形式の表で「物語向け」に入れた操作は、エッセイ・歌詞で要るかを
    // 必ず決めておく。載せ忘れると、どちらとも決めないまま出続ける
    const undecided = Object.entries(COMMAND_FEATURES)
      .filter(([, feature]) => feature === "story")
      .map(([command]) => command)
      .filter((command) => !(command in COMMAND_KIND_FEATURES));
    expect(undecided).toEqual([]);
  });

  test("種類の表に、実在しないコマンドが残っていない", () => {
    const declared = new Set(
      manifest.contributes.commands.map((entry) => entry.command)
    );
    expect(
      Object.keys(COMMAND_KIND_FEATURES).filter((command) => !declared.has(command))
    ).toEqual([]);
  });

  test("右クリックの印：物語でない種類だけが後ろに種類を持つ", () => {
    expect(workTypeContextValue("work", "long", "essay")).toBe("work-novel-essay");
    expect(workTypeContextValue("episode", "sns", "lyrics")).toBe(
      "episode-sns-lyrics"
    );
    expect(workTypeContextValue("work", undefined, "lyrics")).toBe(
      "work-unset-lyrics"
    );
    // 物語の種類は、いままでと同じ印（右クリックの when を変えずに済む）
    expect(workTypeContextValue("work", "long", "novel")).toBe("work-novel");
    expect(workTypeContextValue("work", "script", "script")).toBe("work-script");
    expect(workTypeContextValue("episode", "long", "manga")).toBe("episode-novel");
    expect([...KIND_CONTEXT_SUFFIXES].sort()).toEqual(["essay", "lyrics"]);
  });

  test("台本の話の印：形式が長編・未設定でも、種類が台本なら脚本の列（設計書6.70.4）", () => {
    expect(workTypeContextValue("episode", "long", "script")).toBe("episode-script");
    expect(workTypeContextValue("episode", undefined, "script")).toBe("episode-script");
    expect(workTypeContextValue("episode", "script", "script")).toBe("episode-script");
    // 走査が済んでいない（種類が分からない）ときは、形式のまま
    expect(workTypeContextValue("episode", "script")).toBe("episode-script");
    // 形式が「脚本」でも、種類を別に決めた作品は台本ではない
    expect(workTypeContextValue("episode", "script", "manga")).toBe("episode-novel");
    expect(workTypeContextValue("episode", "script", "essay")).toBe("episode-novel-essay");
    // SNS記事・創作メモ集の列は、出す操作が違うので読み替えない
    expect(workTypeContextValue("episode", "sns", "script")).toBe("episode-sns");
    expect(workTypeContextValue("episode", "memo", "script")).toBe("episode-memo");
    // 読み替えるのは話の行だけ
    expect(workTypeContextValue("work", "long", "script")).toBe("work-novel");
    expect(workTypeContextValue("chapter", "long", "script")).toBe("chapter-novel");
  });

  test("台本の話の印を読み替えても、ほかの右クリックの項目は増えも減りもしない", () => {
    const contextMenu = manifest.contributes.menus["view/item/context"];
    for (const entry of contextMenu) {
      if (entry.command === "novelai.convertToScriptFormat") continue;
      const script = matchesViewItem(entry.when ?? "", "episode-script");
      expect(matchesViewItem(entry.when ?? "", "episode-novel"), entry.command).toBe(script);
      expect(matchesViewItem(entry.when ?? "", "episode-unset"), entry.command).toBe(script);
    }
  });

  test("台本の書式への変換は、台本の話だけに出し、押したときの断りに戻し方が入る（設計書6.70.4）", () => {
    for (const kind of WORK_KINDS.map((def) => def.key)) {
      expect(isCommandVisibleForKind("novelai.convertToScriptFormat", kind), kind).toBe(kind === "script");
    }
    const message = scriptOnlyMessage("台本の書式への変換");
    expect(message).toContain("台本（脚本・シナリオ）");
    expect(message).toContain("作品の種類");
  });

  test("右クリック：エッセイの作品に、設定資料と人物の抽出は出ない", () => {
    const contextMenu = manifest.contributes.menus["view/item/context"];
    const whenOf = (command: string): string =>
      contextMenu.find((entry) => entry.command === command)?.when ?? "";
    expect(matchesViewItem(whenOf("novelai.extractSettings"), "work-novel-essay")).toBe(
      false
    );
    expect(matchesViewItem(whenOf("novelai.openSettingsPanel"), "work-novel-essay")).toBe(
      false
    );
    // プロットモード・章立て・字数は残る
    expect(matchesViewItem(whenOf("novelai.openPlotMode"), "work-novel-essay")).toBe(
      true
    );
    expect(matchesViewItem(whenOf("novelai.startChapter"), "episode-novel-lyrics")).toBe(
      true
    );
    expect(matchesViewItem(whenOf("novelai.showWritingStats"), "work-novel-essay")).toBe(
      true
    );
    // メモ集のエッセイでも、メモの移管は出る
    expect(
      matchesViewItem(whenOf("novelai.transferMemoToWork"), "episode-memo-essay")
    ).toBe(true);
  });

  test("詳細メニュー：登録した作品のどれかで使えるなら出す", () => {
    // 詳細メニューは作品を選ばない画面なので、**全作品が物語でないときだけ**隠す
    expect(isCommandVisibleForSomeWork("novelai.checkForeshadows", [])).toBe(true);
    expect(
      isCommandVisibleForSomeWork("novelai.checkForeshadows", ["essay", "lyrics"])
    ).toBe(false);
    expect(
      isCommandVisibleForSomeWork("novelai.checkForeshadows", ["essay", "novel"])
    ).toBe(true);
    // 種類がまだ分からない作品（走査前）があれば出す
    expect(
      isCommandVisibleForSomeWork("novelai.checkForeshadows", ["essay", undefined])
    ).toBe(true);
    expect(isCommandVisibleForSomeWork("novelai.checkTypos", ["essay"])).toBe(true);
  });

  test("押したときの断りに、操作の名前と種類の名前と、戻し方が入る", () => {
    const message = kindMismatchMessage("伏線を検知", "lyrics");
    expect(message).toContain("「伏線を検知」");
    expect(message).toContain("歌詞・詩");
    expect(message).toContain("使いません");
    expect(message).toContain("作品の種類");
  });
});
