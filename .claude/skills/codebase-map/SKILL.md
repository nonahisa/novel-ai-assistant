---
name: codebase-map
description: src/ のどこに何があるかを知りたいとき、新しいファイルの置き場所を決めるとき、土台の部品（paths・atomicWrite・eolSpace・chunkSettings・termColors など）を使う前に読む。CLAUDE.md にあったアーキテクチャの一覧。
---

# コードの配置

**依存の方向**：`views` / `features` → `core` → `models`。逆流させない。`models` は VSCode API に依存させない（テストしやすくするため）。

## アーキテクチャ

よく使う土台の部品だけをここに置く。機能ごとのファイルを探すときは `一覧.md` の「機能ごとのファイル」を読む。

**下の一覧は「主なもの」であって、全部ではない。** `src/core` だけで数百のファイルがあり、
全件を書くと読めないうえ、次の変更ですぐ古くなる（実際、一度は130件以上が抜けた状態になった）。

**ここへ書き足すのは、土台になるものだけでよい**——「新しく書く人がその存在を知らないと、
同じ失敗をくり返すもの」が基準である（例：`atomicWrite.ts` の上書き禁止、
`paths.ts` の場所の扱い）。個別の機能ファイルは、書かなくてよい。

```
src/
├─ extension.ts          エントリポイント。コマンド登録とステータスバー
│
├─ models/               データ型の定義のみ。VSCode APIに依存しない
│
├─ core/                 ドメインロジック
│  【どこでも動かす土台】手元のVS Codeとブラウザ版の両方で動かすための部品（設計書5.8）
│  ├─ runtime.ts         いまブラウザか。外部プロセスを起動できるか
│  ├─ paths.ts           場所の扱い。**`path` の代わりにこれを使う**
│  ├─ pathText.ts        paths.ts の純粋な部分（vscode 不要）。既定は paths のまま。core の純粋な部品だけが直に指す
│  ├─ hash.ts            SHA-1/256。ブラウザには node:crypto が無いので自前
│  ├─ processAvailability.ts ブラウザで使えない操作と、その理由
│
│  【原稿を読む】
│  ├─ textFile.ts        文字コード・改行を保持した安全な読み書き
│  ├─ textEdit.ts        変わった1か所だけを取り出す（全文差し替えを避ける）
│  ├─ eolSpace.ts        画面は常にLF空間で持つ（CRLFの変換は境界だけ。守らないと打鍵のたびに改行が書き換わる）
│  ├─ fileSystem.ts      ファイル操作の薄い層
│  ├─ atomicWrite.ts     既存ファイルを壊さない書き込み（制約はスキル implement の2）
│  ├─ openDocumentEdit.ts 作者が開いていそうなファイル（plot.md・単話プロット・synopsis.md）を書く口。開いていれば変わった所だけ文書へ当てて保存、閉じていれば textFile の口（設計書6.4.8）
│  ├─ plotFile.ts        plot.md の読み書き。既にあるファイルの書き換えは rewritePlotFile／rewriteMarkdownFile（synopsis.md も）を通す。writePlotText は新規作成用
│  ├─ ownPlotSave.ts     こちらが自分で保存した plot.md の覚え書き（保存からの反映を走らせない。行末の空白と末尾の改行は見ない。設計書6.4.9）
│  ├─ timestampedFileName.ts 上書き禁止の世界で衝突しない別名を作る（秒→連番。回避策はここへ寄せる）
│  ├─ scanner.ts         作品フォルダの走査
│  ├─ chunker.ts         本文のチャンク分割（大きさはモデルの上限から決める）
│  ├─ chunkCache.ts      処理済みチャンクのキャッシュ
│  ├─ contextSize.ts     送る文から確保するコンテキスト長（chunker から分けた。path を引かない）
│  【設定資料を組み立てる】
│  ├─ groundedEvidence.ts 抽出根拠が本文に実在するかの照合
│  【外に出す】
│  ├─ manuscriptViewTypes.ts 原稿エディタのviewType定数。views→featuresの逆流を防ぐためcoreに置く
│  ├─ termColors.ts       用語の色の唯一の定義（写しを作らない。3か所が参照し、写しが無いことをテストが見る）
│  ├─ logger.ts           失敗の記録（APIキーは伏せる）
│  【AIの出力から原稿を守る】
│  ├─ placeholderText.ts 「空文字」など、中身の無い言葉を修正案にしない
│  └─ protectExternalEdits.ts 外で直された資料をAIから守る印
│
├─ ai/                   AIプロバイダ抽象化
│  ├─ types.ts           AIProvider インターフェース、AIError
│  ├─ registry.ts        プロバイダ選択・セットアップウィザード
│  ├─ httpClient.ts      共通のHTTP・再試行
│
├─ prompts/              プロンプト定義（バージョン管理あり）
│  └─ 一覧はプロンプト設計書の1.1にある（ここへ写すと二重管理になる）
│     例：characterExtract.ts（P-04a 一括抽出）、foreshadowDetect.ts（P-25 伏線検知）
│
├─ features/             機能単位のオーケストレーション
│  ├─ chunkSettings.ts     チャンクの大きさの設定を読む（**AI機能はここを通す**）
│  ├─ proposalPanel.ts     提案パネル（旧「AI指摘」。作者への提案は全部ここ）
│  ├─ manuscriptEditor.ts  原稿エディタ（既定は横書き。縦横2つの入口。**本文はVS Codeに保存させる**）
│
└─ views/                VSCode UI
   ├─ actionList.ts        詳細メニュー（分類→小分類→操作の3階層）
   ├─ stepMenu.ts          簡単ステップメニュー。操作の実体はACTION_TREEだけが持ち、こちらはコマンドIDで参照する（写し禁止）
   ├─ openDocument.ts      ファイルの開き方の共通口。openTextDocument+showTextDocumentは関連付けを無視して素のエディタで開く
```

## テストの置き場所と部品

**単体テストの置き場所**（2026-09-23、残課題 A5）：`test/unit/` の下に **`src/` と同じ形のフォルダー**（`core`・`features`・`views`・`prompts`・`mcp`・`ai`・`models`）。主に試す `src/` のファイルと同じフォルダーへ置く。1つに決まらないもの（複数のフォルダーにまたがる・ソースや文書を走査する網のテスト）は `test/unit/cross/`。部品は `test/unit/support/`。**直下に置くと `cross/testPlacement.test.ts` が落ちる。**

**テストの前準備は、写す前に `support/` を見る**（2026-10-17。同じ作り物を各ファイルで写すと、直すたびに十数ファイルへ写すことになる）。部品ごとの使いどころは `一覧.md` の「テストの部品」を読む。
