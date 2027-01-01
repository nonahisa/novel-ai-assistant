/**
 * 同時に2本走らせない操作の一覧（作者の報告 2026-09-12
 * 「すべて同期を2回押してしまうことがあったが、複数立ちあがった。
 * 2件動かす意味はないので重複起動しないようにできないか？」）。
 *
 * まとめて同期を続けて2回押すと、2つが同時に走り、進み具合の表示も2つ出た。
 * **同じ置き場へ同じ git の操作を2本走らせるのは、意味が無いだけでなく危ない。**
 *
 * **塞ぐのは、2本目に意味が無いものだけ。** 線引きは次のとおり。
 *
 * - **同期の系**：同じ置き場（リポジトリ）へ同じ git の操作を2本走らせない
 * - **AIを長く回す系**：2回ぶん送れば2回ぶん待ち、クラウドAIなら2回ぶん課金される
 * - **本文をまとめて書き換える系**：同じファイルを2本が同時に書きに行く
 * - **取り寄せ・下ごしらえ**：同じ場所へ2本が同時に入れに行く
 *
 * **画面を開くだけのもの（パネル・一覧・設定・ヘルプ）、切り替え、`refresh`
 * は入れない。** 同じ画面を2回開いても害が無いし、押せないほうが困る。
 *
 * **ここへ並べるIDは `package.json` に実在するものだけ。** ただの文字列なので
 * 綴り違いは型検査を素通りし、押しても何も起きないまま気づかれない
 * （`EDITOR_ALLOWED` で実際に起きた。0.47.3）。
 * `test/unit/core/exclusiveCommands.test.ts` が突き合わせる。
 *
 * VS Code APIに依存しない。
 */

export interface ExclusiveCommand {
  /** `package.json` の `contributes.commands` に実在するコマンドID */
  id: string;
  /** 断りの文言に出す日本語。`package.json` の `title` と揃える */
  label: string;
  /**
   * 2度目を断るときに「終わるまでお待ちください。」の代わりに出す一言。**作者の答えを待って
   * 止まっている操作だけ**に置く——待っていても終わらないので、抜け方を言う
   */
  busyHint?: string;
  /**
   * 同時に走らせない相手の組。**同じ組の操作は、IDが違っても片方が動いている間は断る。**
   *
   * IDごとの塞ぎだけでは、作品全体の一括抽出とこの話だけの抽出が同時に走る。
   * どちらも同じ台帳を読んでから同じ台帳へ書くので、同じ人物が2人できたり、
   * 承認待ちの更新案を互いに上書きしたりする（2026-12-23）。種別ごとの抽出も同じ道を通り、
   * 種別が違っても同じ答えを使い回すので、待っても損は無い（2026-12-24）
   */
  group?: "extractAll";
}

export const EXCLUSIVE_COMMANDS: readonly ExclusiveCommand[] = [
  // 同期の系。同じ置き場へ同じ git の操作を2本走らせない
  { id: "novelai.syncAllWorks", label: "全作品同期" },
  // 保存・同期は、中で「全作品同期」を回す（設計書6.15.1）。
  // 2本走れば同じ置き場へ git を2本走らせることになる
  { id: "novelai.saveAndSync", label: "保存・同期" },
  { id: "novelai.gitSync", label: "GitHubと同期" },
  { id: "novelai.resolveConflicts", label: "競合解決" },
  { id: "novelai.resolveDivergence", label: "分岐合流" },
  // 編集用リポジトリへ書いて送る系。同じ置き場へ2本走らせない
  { id: "novelai.shareWithEditor", label: "編集者へ受け渡し" },
  { id: "novelai.finishReviewAndReturn", label: "校閲終了・返却" },
  { id: "novelai.joinAsEditor", label: "編集者として参加" },
  { id: "novelai.revokeEditorAccess", label: "編集者連携を解除" },
  { id: "novelai.deleteEditingRepository", label: "リポジトリ削除" },

  // AIを長く回す系。2回ぶん送れば2回ぶん待ち、クラウドAIなら2回ぶん課金される
  { id: "novelai.checkTypos", label: "誤字脱字検知" },
  { id: "novelai.checkNotation", label: "表記ゆれ検知" },
  { id: "novelai.checkProofread", label: "推敲" },
  { id: "novelai.checkIjiDokun", label: "異字同訓" },
  { id: "novelai.checkContradictions", label: "矛盾検知" },
  { id: "novelai.checkFactContradictions", label: "矛盾検知（事実の照合）" },
  { id: "novelai.checkDeviations", label: "プロット逸脱検知" },
  { id: "novelai.checkForeshadows", label: "伏線検知" },
  { id: "novelai.checkForeshadowResolution", label: "伏線回収確認" },
  { id: "novelai.checkEpisodePlot", label: "単話プロット検査" },
  { id: "novelai.checkOpening", label: "冒頭診断" },
  // 指示の `novelai.extractCharacters` は実在しない。人物の抽出は
  // 種別ごとに分かれており（6.17.2）、その人物のぶんがこれである
  { id: "novelai.extractCharactersOnly", label: "人物抽出", group: "extractAll" },
  { id: "novelai.extractLocationsOnly", label: "場所抽出", group: "extractAll" },
  { id: "novelai.extractAbilitiesOnly", label: "能力抽出", group: "extractAll" },
  { id: "novelai.extractOrganizationsOnly", label: "組織抽出", group: "extractAll" },
  { id: "novelai.extractWorldOnly", label: "世界観抽出", group: "extractAll" },
  { id: "novelai.extractSettings", label: "一括抽出", group: "extractAll" },
  {
    id: "novelai.extractSettingsEpisode",
    label: "設定一括抽出（この話）",
    group: "extractAll",
  },
  { id: "novelai.runProofreadingSuite", label: "校正一括実行" },
  { id: "novelai.generateSynopses", label: "各話あらすじ" },
  { id: "novelai.summarizeIntroductions", label: "人物紹介まとめ" },
  { id: "novelai.fillCharacterDetails", label: "読み・容姿の補完" },
  { id: "novelai.groupWorldItems", label: "世界観まとめ" },
  { id: "novelai.proposeChapters", label: "章立て提案" },
  { id: "novelai.measureContext", label: "AIチューニング" },

  // 本文をまとめて書き換える系。同じファイルを2本が同時に書きに行く
  { id: "novelai.unifyEol", label: "改行コード統一" },
  { id: "novelai.convertToUtf8", label: "原稿 UTF-8 変換" },
  {
    id: "novelai.convertToScriptFormat",
    label: "台本の書式への変換",
    busyHint:
      "下の帯の「台本の変換：残し方を選ぶ」から選ぶか、差分の画面を閉じる（変換しません）と、もう一度お試しいただけます。",
  },
  { id: "novelai.applyPendingUpdates", label: "設定資料更新分反映" },
  { id: "novelai.unifyCharacters", label: "人物重複統合" },

  // 取り寄せ・下ごしらえ。同じ場所へ2本が同時に入れに行く
  { id: "novelai.addWorkFromGithub", label: "GitHubから作品を追加" },
  { id: "novelai.importWorkFromDrive", label: "ドライブから追加" },
  { id: "novelai.runFullSetup", label: "セットアップ" },
  { id: "novelai.setupOllama", label: "Ollama導入" },
  { id: "novelai.setupLmStudio", label: "LM Studio導入" },
  /*
    **意味検索の準備（`novelai.setupVectorSearch`）は、ここへ入れない。**

    この操作は**自分自身を呼び直す道を持っている**。索引づくり
    （`buildVectorIndex`）の途中で意味検索が「切」だと「準備を開く」が出て、
    そこから `setupVectorSearch` を実行する（`extension.ts`・`vectorSearch.ts`）。
    外側がまだ走っているので、塞ぐと**その案内を押しても断られる**。
    行き止まりにはならないが、**いま通っている道を塞ぐ理由が無い。**

    重いのは索引づくりのほうで、そちらは下で塞いである。
  */
  { id: "novelai.buildVectorIndex", label: "検索索引作成／更新" },
  // 全作品を順に回す版（0.99.19）。手元の Ollama を長く占めるので、これも塞ぐ
  // ここが断るのは「同じコマンドの2回押し」だけ。1作品と全作品・外部AIからの依頼の
  // あいだは断らず、索引づくりの芯の順番待ちで順に回す（`vectorSearch.ts`。2026-10-08）
  { id: "novelai.buildVectorIndexAll", label: "検索索引作成／更新（全作品）" },
];

/** 引き当て用の索引。一覧は固定なので、読み込み時に一度だけ組む */
const BY_ID = new Map(EXCLUSIVE_COMMANDS.map((entry) => [entry.id, entry]));

/**
 * 塞ぐ対象なら、断りの文言に出す日本語を返す。
 *
 * @returns 対象でなければ `undefined`
 */
export function exclusiveLabelOf(id: string): string | undefined {
  return BY_ID.get(id)?.label;
}

/** 同時に走らせない相手の組。組を持たない操作なら `undefined` */
export function exclusiveGroupOf(id: string): string | undefined {
  return BY_ID.get(id)?.group;
}

/** 2度目の実行を断る文。**いま動いているほうのID**を渡す（組で断るときは押したIDと違う） */
export function exclusiveBusyMessage(id: string): string {
  const entry = BY_ID.get(id);
  return `「${entry?.label ?? id}」はいま動いています。${entry?.busyHint ?? "終わるまでお待ちください。"}`;
}
