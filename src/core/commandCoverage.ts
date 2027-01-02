/**
 * コマンドごとに、外部AI（MCP）からどこまで届くかの区分（設計書6.87.24）。
 *
 * **作者の指示（2026-10-16）「外部AIがMCPを操作して、ほとんどの機能が利用できるように」**
 * に向けた棚卸し（`docs/measurements/2026-10-16-mcp-coverage.md`）の表を、コードへ移したもの。
 *
 * ## なぜコードに置くか
 *
 * MCP はコマンドを自動では追わない（設計書6.87.7「VS Code のコマンドをそのまま MCP へ
 * 並べない」）。コマンドを足しても、外部AIから届くかどうかは誰も決めないまま残る。
 * そこで、`package.json` のコマンドが**この表に無ければテストで落とす**
 * （`test/unit/cross/commandCoverage.test.ts`）。足した人が区分を決めることになり、
 * 追い忘れが「黙って届かない」にならない。
 *
 * ## 区分
 *
 * | 区分 | 意味 |
 * |---|---|
 * | A | MCP の道具で直接できる（読む・検算・AIを撃つ・承認待ちへ置く・新しい資料を作る例外） |
 * | B | 動いている VS Code に頼めばできる（`run.request`・`setup.request`・`guide.spotlight`） |
 * | C1 | `run.request` の白名簿に足せば届く |
 * | C2 | VS Code の要らない道具で足りる（読む口 `novel.read` の kind か、`novel.run` の feature） |
 * | C3 | 画面の中でしかできない |
 * | C4 | 外部AIに渡さない（`reason` に理由の種類） |
 *
 * **C4 は口を作らない。** 渡すかどうかは作者の裁定で決まり、表を書き換えただけでは
 * 何も開かない（開くのは道具を足したときだけ）。
 *
 * 表を直したら、測定文書の件数も読み比べること（あちらは 2026-10-16 時点の記録）。
 */

export type CommandReach = "A" | "B" | "C1" | "C2" | "C3" | "C4";

/** C4 の理由の種類（測定文書の「C4 を渡さない理由」の表と同じ5つ） */
export type CommandWithheldReason = "原稿" | "送信" | "設定" | "消す" | "作者の判断";

export interface CommandCoverage {
  class: CommandReach;
  /** 画面に出る名前（棚卸しの表の「機能」の欄） */
  label: string;
  /**
   * 棚卸しのあとで足した道（どの道具のどの指定で届くか）。棚卸しのあとで届くように
   * したものだけ。**既に A だった機能に足した道も書く**——冒頭診断・事実の照合・抽出は
   * `novel.run` で A だったが、作者のAI設定で走らせる `run.request` の道を 2026-10-16 に足した
   */
  via?: string;
  /** C4 のときだけ。なぜ渡さないか */
  reason?: CommandWithheldReason;
}

export const COMMAND_COVERAGE: Readonly<Record<string, CommandCoverage>> = {
  // ── 作品・登録・始め方
  "novelai.addWork": { class: "B", label: "フォルダー登録" },
  "novelai.collectUnregisteredWorks": { class: "C2", label: "未登録作品検索" },
  "novelai.importWorkFromZip": { class: "C4", label: "バックアップ取込", reason: "作者の判断" },
  // 作者が note の画面で写したクリップボードの中身を入れる。違えば作者が選ぶ（設計書6.121）
  "novelai.importNoteBackup": { class: "C4", label: "note記事取込（バックアップから）", reason: "作者の判断" },
  // 「未登録の自分の作品」の枠の操作（2026-11-01）。サイトの画面を開いて作者が落とすもの・
  // 取り込むかを作者が決めるもの・一覧に出すかを作者が決めるもの
  "novelai.fetchOwnWorkBackup": { class: "C3", label: "バックアップ作成" },
  "novelai.importOwnWorkBackupFile": { class: "C4", label: "ファイル取込", reason: "作者の判断" },
  "novelai.hideOwnWork": { class: "C4", label: "この作品を一覧に出さない", reason: "作者の判断" },
  "novelai.restoreHiddenOwnWorks": { class: "C4", label: "非表示の作品の再表示", reason: "作者の判断" },
  // 「ほかの機械の作品」（設計書5.5.11.1）。取り寄せは「GitHubから作品を追加」と同じ扱い
  "novelai.cloneSyncedWork": { class: "C4", label: "取り寄せ", reason: "送信" },
  "novelai.forgetSyncedWork": { class: "C4", label: "一覧から除外", reason: "作者の判断" },
  "novelai.createWork": { class: "B", label: "新規作品を作成" },
  // 書庫の行の右クリック（設計書6.97.9）。外からは上の「新規作品を作成」の依頼で届く
  "novelai.createWorkInLibrary": { class: "C3", label: "新規作品" },
  "novelai.renameWork": { class: "C4", label: "作品名変更", reason: "設定" },
  "novelai.setSeries": { class: "C4", label: "シリーズ連結", reason: "設定" },
  "novelai.removeWork": { class: "C4", label: "作品の登録を解除", reason: "消す" },
  "novelai.createWorkWithPlot": { class: "B", label: "プロット起点" },
  "novelai.createWorkFromManuscript": { class: "B", label: "本文起点" },
  "novelai.addWorkFromGithub": { class: "C4", label: "GitHubから作品を追加", reason: "送信" },
  "novelai.mergeIntoLibrary": { class: "C4", label: "書庫集約", reason: "作者の判断" },
  "novelai.refresh": { class: "C1", label: "再読み込み" },
  "novelai.openWorkFolder": { class: "C3", label: "作品フォルダを開く" },
  "novelai.addEpisode": { class: "C1", label: "新規話数ファイルを追加" },
  // ── プロット・単話プロット・章
  "novelai.createPlot": { class: "C1", label: "プロット自力作成" },
  "novelai.openPlotMode": { class: "C3", label: "プロットモード" },
  "novelai.setPlotBasics": { class: "C4", label: "形式・ジャンル", reason: "作者の判断" },
  "novelai.setWorkKind": { class: "C4", label: "作品の種類（小説・台本など）", reason: "作者の判断" },
  // いまの画面と替え方を言うだけ（1.40.0。画面を選ぶのは「エディターを再度開く」）
  "novelai.setNoteWork": { class: "C3", label: "原稿エディターの切り替え方" },
  "novelai.setMemoMarkers": { class: "C4", label: "メモの印（//・%% など）", reason: "作者の判断" },
  "novelai.generatePlot": { class: "A", label: "プロット逆算" },
  "novelai.plotInterview": { class: "C2", label: "対話式プロット作成" },
  "novelai.createEpisodePlot": { class: "C1", label: "単話プロット作成" },
  "novelai.episodePlotToPlotMode": { class: "C3", label: "プロットモードへ" },
  "novelai.previousEpisodePlot": { class: "C3", label: "前の話の単話プロット" },
  "novelai.nextEpisodePlot": { class: "C3", label: "次の話の単話プロット" },
  "novelai.checkEpisodePlot": { class: "A", label: "単話プロット検査" },
  "novelai.proposeChapters": { class: "A", label: "章立て提案" },
  "novelai.suggestChapterName": { class: "A", label: "章名の提案" },
  "novelai.startChapter": { class: "A", label: "ここから新しい章", via: "novel.propose kind: chapter（案を置くだけ。採るのは作者）" },
  "novelai.renameChapter": { class: "A", label: "章名変更", via: "novel.propose kind: chapter（案を置くだけ。採るのは作者）" },
  "novelai.removeChapter": { class: "C4", label: "章の解除", reason: "消す" },
  "novelai.chaptersFromHeadings": { class: "C4", label: "章見出し反映", reason: "作者の判断" },
  "novelai.importChaptersFromBackup": { class: "C4", label: "章立て取込（バックアップから）", reason: "作者の判断" },
  // ── 相談・診断・案内
  "novelai.openChat": { class: "A", label: "AIに相談" },
  "novelai.openChatPanel": { class: "A", label: "AIに相談（大きく開く）" },
  "novelai.openChatLog": { class: "A", label: "相談ログ", via: "novel.read kind: chatLog（名指しの鍵。\"*\" では読めない）" },
  "novelai.setAdvicePolicy": { class: "C4", label: "助言方針（診断）", reason: "作者の判断" },
  "novelai.setAuthorReaderType": { class: "C4", label: "あなた自身の読者タイプ（診断）", reason: "作者の判断" },
  "novelai.openTargetReader": { class: "C2", label: "ターゲット読者" },
  "novelai.runReaderTargetDiagnosis": { class: "C4", label: "ターゲット読者診断", reason: "作者の判断" },
  "novelai.openTargetSheet": { class: "C2", label: "ターゲットシート" },
  "novelai.showThreeCircles": { class: "C2", label: "3つの輪" },
  "novelai.runWriterDiagnosis": { class: "B", label: "作家タイプ診断" },
  "novelai.openManual": { class: "C2", label: "使い方（マニュアル）" },
  "novelai.openSceneGuide": { class: "C2", label: "場面別案内" },
  // ── 執筆量・予定・公募
  "novelai.showWritingStats": { class: "A", label: "執筆統計", via: "novel.read kind: writingStats" },
  "novelai.showAllWorksWritingStats": { class: "C2", label: "全作品執筆統計" },
  "novelai.setWorkGoals": { class: "C4", label: "作品目標設定", reason: "作者の判断" },
  "novelai.openSchedule": {
    class: "A",
    label: "スケジュール",
    via: "novel.read kind: schedule（段の id を読み、novel.propose kind: schedule で段の案を置く）",
  },
  "novelai.openWorksInfo": {
    class: "A",
    label: "作品情報一覧",
    via: "novel.read kind: worksInfo（1作品ずつ。直す案は novel.propose kind: postingInfo）",
  },
  "novelai.importHolidays": { class: "C1", label: "祝日取込" },
  "novelai.exportScheduleIcs": { class: "A", label: "カレンダー書き出し" },
  "novelai.suggestContests": { class: "C1", label: "応募先のAI提案" },
  // ── AIの設定・チューニング
  "novelai.setupAI": { class: "B", label: "AI設定" },
  "novelai.assignFeatureAI": { class: "C4", label: "機能別AI割当", reason: "設定" },
  "novelai.testAI": { class: "B", label: "AI接続確認", via: "run.request feature: testAI" },
  // 別のパソコンの手元のAI（設計書6.78の18）。登録と解除は送り先の設定を書き換える。確認は画面の中だけ
  "novelai.registerRemoteAi": { class: "C4", label: "パソコンの登録", reason: "設定" },
  "novelai.checkRemoteAi": { class: "C3", label: "接続の確認" },
  "novelai.unregisterRemoteAi": { class: "C4", label: "登録の解除", reason: "設定" },
  // 手元のAIのモデルを下ろす（設計書6.76.5）。ほかの仕事の答えを止めうるので、作者が選んで確かめてから
  "novelai.manageTypoLearning": { class: "C4", label: "誤字の学習用データ", reason: "作者の判断" },
  "novelai.unloadLocalModels": { class: "C4", label: "手元のAIモデル解放", reason: "作者の判断" },
  "novelai.measureContext": { class: "C1", label: "AIチューニング" },
  "novelai.showTuningStats": { class: "A", label: "AIチューニング一覧" },
  "novelai.forgetTuning": { class: "C4", label: "AIチューニング削除", reason: "消す" },
  "novelai.setupOllama": { class: "B", label: "Ollama導入" },
  "novelai.setupLmStudio": { class: "B", label: "LM Studio導入" },
  "novelai.selectOllamaExecutable": { class: "C4", label: "Ollama実行ファイル位置", reason: "設定" },
  "novelai.openExtensionSettings": { class: "C4", label: "設定管理", reason: "設定" },
  "novelai.manageConfirmSkips": { class: "C4", label: "確認省略解除", reason: "設定" },
  "novelai.runFullSetup": { class: "B", label: "セットアップ" },
  "novelai.diagnoseWeb": { class: "C1", label: "動作診断（ブラウザ版の確認用）" },
  "novelai.showVersion": { class: "A", label: "バージョン確認" },
  "novelai.showLog": { class: "A", label: "ログ表示", via: "novel.read kind: log（名指しの鍵。\"*\" では読めない）" },
  // 何を外へ出すかを作者が確認の画面で決める（設計書8.5）。外部AIに代わりに押させない
  "novelai.exportIssueReport": { class: "C4", label: "障害報告用の記録書き出し", reason: "作者の判断" },
  // ブラウザで外のページを開くだけ（1.0.0）。外部AIに代わりに開かせる理由が無い
  "novelai.openCommunity": { class: "C4", label: "コミュニティ（Discord）", reason: "作者の判断" },
  // ── 書き出し
  "novelai.exportPdf": { class: "B", label: "PDF出力（印刷用）", via: "run.request feature: exportPdf" },
  "novelai.exportEpub": { class: "B", label: "EPUB出力（試作）", via: "run.request feature: exportEpub" },
  // 声のライセンスを作者が確かめて書き出すもの（非商用の確認の窓がある）。外のAIからは呼ばせない
  "novelai.exportVoiceAudio": { class: "C4", label: "人物の声で音声書き出し", reason: "作者の判断" },
  // 手元の声のエンジンへ問い、見込みを校正・メモパネルに置くもの（設計書6.42.5）。外のAIの代わりにする理由が無い
  "novelai.checkVoiceMisreadings": { class: "C4", label: "読み間違い確認", reason: "作者の判断" },
  "novelai.openEpubEditor": { class: "C3", label: "EPUBエディター（試作）" },
  "novelai.exportImeDictionary": { class: "C2", label: "IME辞書出力" },
  // 保存先を作者が選ぶ画面の操作。外部AIに頼む口はまだ無い
  "novelai.exportNeopageImport": { class: "C1", label: "ネオページ一括出力" },
  "novelai.chooseImeFrequentWords": { class: "C4", label: "Rittoku IME 用の常用語選択", reason: "作者の判断" },
  "novelai.generateSettingsDocs": { class: "C2", label: "設定資料集出力" },
  "novelai.exportSettingsForAudience": { class: "C2", label: "提供先別出力" },
  "novelai.generateCharacterDocs": { class: "C2", label: "人物一覧を生成" },
  "novelai.generateLocationDocs": { class: "C2", label: "場所一覧を生成" },
  "novelai.generateAbilityDocs": { class: "C2", label: "能力一覧を生成" },
  "novelai.generateWorldDocs": { class: "C2", label: "世界観一覧を生成" },
  // ── 設定資料
  "novelai.extractSettings": { class: "A", label: "一括抽出", via: "run.request feature: settings" },
  // 外からは novel.run（settings）が話のファイルを1つずつ受ける
  "novelai.extractSettingsEpisode": { class: "A", label: "設定一括抽出（この話）" },
  "novelai.extractCharactersOnly": { class: "A", label: "人物抽出" },
  "novelai.extractLocationsOnly": { class: "A", label: "場所抽出" },
  "novelai.extractAbilitiesOnly": { class: "A", label: "能力抽出" },
  "novelai.extractOrganizationsOnly": { class: "A", label: "組織抽出" },
  "novelai.extractWorldOnly": { class: "A", label: "世界観抽出" },
  "novelai.openSettingsPanel": { class: "A", label: "設定資料集閲覧", via: "novel.read kind: settings" },
  "novelai.showSettingsForTerm": { class: "A", label: "設定情報を表示", via: "novel.read kind: settings（term）" },
  "novelai.openRelationGraph": { class: "A", label: "人物相関図", via: "novel.read kind: relations" },
  "novelai.openSpeakers": { class: "C3", label: "台詞の話者" },
  "novelai.openLocationSketch": { class: "A", label: "場所の略図", via: "novel.read kind: locations" },
  "novelai.openChronicle": { class: "A", label: "年表", via: "novel.read kind: chronicle" },
  "novelai.editTimeline": { class: "C4", label: "作中時期・別筋登録", reason: "作者の判断" },
  "novelai.manageCustomFields": { class: "C4", label: "設定資料項目追加", reason: "設定" },
  "novelai.applyPendingUpdates": { class: "C4", label: "設定資料更新分反映", reason: "作者の判断" },
  "novelai.summarizeIntroductions": { class: "C1", label: "人物紹介まとめ" },
  "novelai.fillCharacterDetails": { class: "C1", label: "読み・容姿の補完" },
  "novelai.groupWorldItems": { class: "C1", label: "世界観まとめ" },
  "novelai.unifyCharacters": { class: "C4", label: "人物重複統合", reason: "作者の判断" },
  "novelai.renameCharacter": { class: "C4", label: "人物名変更", reason: "原稿" },
  "novelai.applyRenameToRecords": { class: "C4", label: "人物名変更の資料反映", reason: "原稿" },
  "novelai.checkNames": { class: "A", label: "名前点検" },
  // ── 校正・検知
  "novelai.finishNewWork": { class: "C1", label: "支援機能全工程実行" },
  "novelai.runProofreadingSuite": { class: "B", label: "校正一括実行" },
  "novelai.checkTypos": { class: "A", label: "誤字脱字検知" },
  "novelai.checkTyposForFile": { class: "A", label: "この話の誤字脱字を検知" },
  "novelai.checkProofread": { class: "A", label: "推敲" },
  // 異字同訓（設計書6.9.4）。測定の台本が回せるよう、`novel.run` の feature にした
  "novelai.checkIjiDokun": { class: "A", label: "異字同訓", via: "novel.run feature: ijiDokun" },
  "novelai.checkOpening": { class: "A", label: "冒頭診断", via: "run.request feature: opening" },
  "novelai.checkContradictions": { class: "A", label: "矛盾検知" },
  "novelai.checkFactContradictions": { class: "A", label: "矛盾検知（事実の照合）", via: "run.request feature: factContradiction" },
  "novelai.checkLocationConsistency": { class: "A", label: "位置関係の照合" },
  // 見送りを取り消すのは作者の判断（母艦の指示 2026-10-26「拡張機能だけでよい」）。
  // 2026-10-27 に詳細メニューへ載せた（作者の裁定「載せる」）が、この表は外部AIから
  // 届くかの区分なので C4 のまま——メニューに載っても MCP の口は開けない
  // （指摘対象外管理と同じ立場）
  "novelai.restoreDismissedTravelDistances": { class: "C4", label: "見送った距離の提案の復帰", reason: "作者の判断" },
  "novelai.checkDeviations": { class: "A", label: "プロット逸脱検知" },
  "novelai.checkForeshadows": { class: "A", label: "伏線検知" },
  "novelai.checkForeshadowResolution": { class: "A", label: "伏線回収確認" },
  "novelai.checkNotation": { class: "A", label: "表記ゆれ検知" },
  "novelai.manageKeepWords": { class: "C4", label: "指摘対象外管理", reason: "作者の判断" },
  "novelai.openForeshadows": { class: "A", label: "伏線一覧", via: "novel.read kind: foreshadows" },
  "novelai.addForeshadow": { class: "A", label: "伏線手動追加", via: "novel.propose kind: foreshadow（案を置くだけ。採るのは作者）" },
  "novelai.setForeshadowStatus": { class: "A", label: "伏線状態変更", via: "novel.propose kind: foreshadow（foreshadowId。案を置くだけ）" },
  "novelai.resumeWriting": { class: "A", label: "再開用資料", via: "novel.read kind: resume" },
  "novelai.openProposals": { class: "A", label: "提案パネルを開く" },
  "novelai.pruneFindings": { class: "C4", label: "期限切れ指摘消去", reason: "消す" },
  "novelai.searchScenes": { class: "A", label: "場面検索" },
  "novelai.findSimilarScenes": { class: "C2", label: "類似場面検出" },
  "novelai.setupVectorSearch": { class: "B", label: "ベクトル検索準備" },
  "novelai.buildVectorIndex": { class: "B", label: "検索索引作成／更新" },
  "novelai.buildVectorIndexAll": { class: "B", label: "検索索引作成／更新（全作品）" },
  "novelai.clearVectorIndex": { class: "C4", label: "検索索引削除", reason: "消す" },
  // ── 本文の操作・ファイル
  "novelai.deleteEpisodeFile": { class: "C4", label: "この話を削除", reason: "消す" },
  "novelai.insertEpisodeBefore": { class: "C4", label: "この話の前に挿入", reason: "原稿" },
  "novelai.removeEpisodeAndRenumber": { class: "C4", label: "この話を削除（話数を詰める）", reason: "原稿" },
  "novelai.splitCollectedFile": { class: "C4", label: "話ごとのファイル分割", reason: "原稿" },
  "novelai.renameWithSubtitle": { class: "C4", label: "ファイル名にサブタイトル付与", reason: "原稿" },
  "novelai.renameSelectedEpisode": { class: "C4", label: "選択中の話にサブタイトル付与", reason: "原稿" },
  "novelai.convertToMarkdown": { class: "C4", label: "本文 .md 化", reason: "原稿" },
  "novelai.unifyEol": { class: "C4", label: "改行コード統一", reason: "原稿" },
  "novelai.convertToUtf8": { class: "C4", label: "原稿 UTF-8 変換", reason: "原稿" },
  "novelai.convertToScriptFormat": { class: "C4", label: "台本の書式への変換", reason: "原稿" },
  "novelai.convertDocxToMarkdown": { class: "C1", label: "Word 原稿変換" },
  "novelai.openVertical": { class: "C3", label: "原稿エディターで開く" },
  "novelai.openEpisode": { class: "C3", label: "話を開く" },
  "novelai.readManuscriptAloud": { class: "C3", label: "原稿読み上げ" },
  "novelai.addEmphasis": { class: "C4", label: "傍点付与", reason: "原稿" },
  "novelai.addRuby": { class: "C4", label: "ルビ付与", reason: "原稿" },
  "novelai.importRuby": { class: "C4", label: "投稿サイトルビ取込", reason: "原稿" },
  "novelai.openParenRuby": { class: "C4", label: "丸括弧ルビ一覧", reason: "原稿" },
  "novelai.dictationClean": { class: "C4", label: "口述文整形", reason: "原稿" },
  "novelai.transcribePhotos": { class: "C3", label: "写真から書き起こし" },
  "novelai.copyForPosting": { class: "A", label: "コピー（投稿サイト用）", via: "novel.read kind: posting" },
  "novelai.copyBodyForPosting": { class: "A", label: "コピー（投稿サイト用）", via: "novel.read kind: posting" },
  "novelai.copySubtitle": { class: "A", label: "サブタイトルをコピー" },
  "novelai.chooseStepWork": { class: "C3", label: "作品選択" },
  // 編集者メニュー（設計書5.6.6）。作品の切り替えは画面の中の選択。一覧は本文の場所へ飛ぶ画面
  "novelai.chooseEditorWork": { class: "C3", label: "校閲作品の選択" },
  "novelai.listPlacedProposals": { class: "C3", label: "置いた提案の一覧" },
  "novelai.viewAuthorDecisions": { class: "C3", label: "作者の採否一覧" },
  "novelai.addWorkMemo": { class: "C1", label: "メモ追加" },
  "novelai.removeWorkMemo": { class: "C4", label: "メモを削除（ごみ箱へ）", reason: "消す" },
  "novelai.transferMemoToWork": { class: "C4", label: "このメモを作品へ移管", reason: "作者の判断" },
  // ── 校正・メモパネル・編集部
  "novelai.openSceneMemos": { class: "C2", label: "校正・メモパネルを開く" },
  "novelai.nextSceneMemo": { class: "C3", label: "次のメモへ" },
  "novelai.prevSceneMemo": { class: "C3", label: "前のメモへ" },
  "novelai.addSceneMemo": { class: "C4", label: "ここにメモを追加", reason: "原稿" },
  "novelai.importOutboxInbox": { class: "A", label: "原稿箱取込" },
  "novelai.showEditHistory": { class: "A", label: "編集履歴", via: "novel.read kind: editHistory（名指しの鍵。\"*\" では読めない）" },
  "novelai.reviewProposals": { class: "C4", label: "編集者提案確認", reason: "作者の判断" },
  "novelai.toggleReviewLock": { class: "C4", label: "校閲開始／終了", reason: "作者の判断" },
  // 編集部が自分の言葉で書く直し。外のAIの指摘は novel.propose の finding で置ける
  "novelai.proposeEditByHand": { class: "C4", label: "修正提案", reason: "作者の判断" },
  "novelai.switchMode": { class: "C4", label: "作者／編集者切替", reason: "設定" },
  "novelai.shareWithEditor": { class: "C4", label: "編集者へ受け渡し", reason: "送信" },
  "novelai.revokeEditorAccess": { class: "C4", label: "編集者連携を解除", reason: "作者の判断" },
  "novelai.deleteEditingRepository": { class: "C4", label: "リポジトリ削除", reason: "作者の判断" },
  "novelai.joinAsEditor": { class: "C4", label: "編集者として参加", reason: "設定" },
  "novelai.finishReviewAndReturn": { class: "C4", label: "校閲終了・返却", reason: "送信" },
  "novelai.collectEditorProposals": { class: "C1", label: "編集者提案取込" },
  // 取込と確認を1つにした命令（作者の判断 2026-11-01）。受け取って提案パネルへ並べるだけで、採否は作者
  "novelai.viewEditorProposals": { class: "C1", label: "編集者の提案一覧" },
  // ── 同期・GitHub
  "novelai.gitSync": { class: "C4", label: "GitHubと同期", reason: "送信" },
  "novelai.saveAndSync": { class: "C4", label: "保存・同期", reason: "送信" },
  // Google ドライブで2台をそろえる（設計書5.10.9）。送り先・ログインは作者がその機械で決めるもの
  "novelai.switchSyncDestination": { class: "C4", label: "送り先の切り替え", reason: "送信" },
  // 何を外へ出すかを作者が確認の窓で決める（設計書5.5.23）
  "novelai.imeWorkLearning": { class: "C4", label: "学習した文字変換の同期", reason: "送信" },
  "novelai.importWorkFromDrive": { class: "C4", label: "ドライブから追加", reason: "送信" },
  "novelai.googleDriveSetup": { class: "C4", label: "Google ドライブの接続を設定", reason: "設定" },
  "novelai.googleDriveLogout": { class: "C4", label: "Google ドライブからログアウト", reason: "設定" },
  "novelai.gitPull": { class: "C4", label: "別環境の変更取込", reason: "原稿" },
  "novelai.gitPush": { class: "C4", label: "この環境の変更送信", reason: "送信" },
  "novelai.syncAllWorks": { class: "C4", label: "全作品同期", reason: "送信" },
  "novelai.resolveConflicts": { class: "C4", label: "競合解決", reason: "原稿" },
  "novelai.resolveDivergence": { class: "C4", label: "分岐合流", reason: "原稿" },
  "novelai.gitRestore": { class: "C4", label: "復元（以前の状態）", reason: "原稿" },
  "novelai.setupGithub": { class: "C4", label: "GitHub初期設定", reason: "設定" },
  // ── あらすじ・紹介文
  "novelai.generateSynopses": { class: "A", label: "各話あらすじ" },
  "novelai.openSynopsisDocs": { class: "C2", label: "紹介文・あらすじ閲覧" },
  "novelai.generateWorkBlurb": { class: "A", label: "作品紹介文" },
  "novelai.generateCatchphrases": { class: "A", label: "キャッチコピー案" },
  // ── 投稿・告知・読者の反応
  "novelai.generateAnnouncement": { class: "A", label: "更新SNS告知文作成", via: "novel.run feature: announce" },
  "novelai.configureAnnouncement": { class: "C4", label: "SNS告知設定", reason: "設定" },
  "novelai.postNewEpisode": { class: "C4", label: "新話投稿", reason: "送信" },
  "novelai.postThisEpisode": { class: "C4", label: "この話の投稿", reason: "送信" },
  "novelai.configurePostingSites": { class: "C4", label: "投稿サイト設定", reason: "設定" },
  "novelai.reviewPosted": { class: "C4", label: "投稿済みの見直し", reason: "作者の判断" },
  "novelai.recordRanking": { class: "C4", label: "ランキング記録", reason: "作者の判断" },
  "novelai.importReaderStats": { class: "C3", label: "読者反応自動取込" },
  "novelai.recordReaderStats": { class: "C4", label: "読者反応手動入力", reason: "作者の判断" },
  // 作品の連載中／完結は作者が決める印（2026-11-01）。外部AIに決めさせない
  "novelai.setWorkCompletion": { class: "C4", label: "連載状態切替", reason: "作者の判断" },
  "novelai.postingAndReaders": { class: "C3", label: "投稿と読者の反応…" },
  // ── 外部AI・画面の並び
  "novelai.toggleExternalAccess": { class: "B", label: "外部AI許可／取消" },
  "novelai.writeAiInstructions": { class: "C4", label: "外部AI指示書設置", reason: "設定" },
  "novelai.connectClaudeCode": { class: "C4", label: "Claude Code接続", reason: "設定" },
  "novelai.exitChatFocus": { class: "C3", label: "作品一覧とメニューの表示" },
  "novelai.soloWorks": { class: "C3", label: "他のメニュー非表示" },
  "novelai.soloMenu": { class: "C3", label: "他のメニュー非表示" },
  "novelai.soloChat": { class: "C3", label: "他のメニュー非表示" },
  "novelai.showAllViews": { class: "C3", label: "全メニュー表示" },
};
