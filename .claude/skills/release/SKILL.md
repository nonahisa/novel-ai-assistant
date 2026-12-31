---
name: release
description: 「VSIX化して」と言われたとき、配布の区切りができたとき、GitHub Release を出すとき、Marketplace へ公開するとき、配布の記録を残すときに読む。PowerShell で通す手順、Marketplace へブラウザから上げる手順、どの段でどこまで上げるかの決まり（GitHubは全段、Marketplace と Open VSX は1段目2段目とバグの直しを含むパッチ）。
---

# 配布（VSIX化 → 検証 → GitHub Release → 記録）

必ず守る決まりと順番だけを置く。細かい手順は `手順.md`（下で指した見出しだけを読む）。経緯・作者の言葉は `事例.md`（全部は読まず、言葉か日付で grep する）。失敗からは決まりを足さず、台帳に書く（共通の `~/.claude/CLAUDE.md` の「失敗の扱い」）。作者の決定を足すときは、ここに1行、経緯は `事例.md` へ。

どこまで上げるかは、バージョンのどの段が動いたかと、中身で決まる（作者の指示 2026-09-21・2026-10-31）。

| | いつ |
|---|---|
| **GitHub Release** | **全段**。パッチを上げるたびに出す |
| **Marketplace・Open VSX** | **1段目（メジャー）・2段目（マイナー）が動いたとき**と、**バグの直しを含むパッチのバージョン**（作者の決定 2026-11-27「機能はマイナー、直しはパッチ」。新しい機能を入れたらマイナーへ上げてから出し、直しだけならパッチの番号のまま出す） |

- どちらも指示を待たずに自走してよい（配布後に見つけた不具合の修正も）。
- Marketplace へは GitHub Actions の Trusted Publishing（手順3の A）で上げる。この機械に vsce の PAT は無い。作者の Chrome から上げる道（手順3の B）は、A が使えないときの代わり。
- バグの直しを含まない変更（動作を変えない整理〈リファクタリング〉・文書・テストだけ）は、パッチのまま GitHub Release まで。次に Marketplace へ出すバージョンで、溜まった分ごと届く。
- どのバージョンを出すかは動かす人（リーダー）が決め、手順のファイルの `reason` に理由（「バグの直し」「機能」など）を書く。

## 手順

### 0. 先に、Marketplace にいま出ている版を読む

```bash
node scripts/checkMarketplace.mjs
```

**引継ぎ書を見て済ませず、毎回頭に走らせる。** Release ノートにも報告にも「Marketplace は **◯◯** のまま」と書くので、文書の写しが外れていると嘘を配るため（CLAUDE.md の失敗4）。鍵は要らず、作品や原稿は1文字も送らない。数秒で終わる。

### 0.5. 版の段が中身に合っているかを見る

前の配布から今回までの CHANGELOG の項目を読み、新しくできるようになったこと（新しい機能・新しい連携・新しい設定やコマンド）があるのに、パッチしか上がっていないときは**出さない**。製品のセッションへ、マイナーへ上げ直すよう頼む（そのあとは `手順.md` の「段を上げ直してもらったとき」）。速くする直し・不具合の直し・部品の更新・文言の直しはパッチのまま。PR をマージするときも同じ目で見る。

### 1. VSIX を作って検証する

**始める前**

- 配布の前の全件は、Mac だけに頼らない（作者の指示 2026-11-15）。Windows での確認ができないため。バージョンごとに Mac と Windows（この PC の package:vsix・test:e2e）を交互にしても、Mac とノートPCに並べて頼んでもよく（スキル mothership）、そのとき空いている機械で選ぶ。
- 全件の検査は、こちらで進められる実機確認を済ませてから流す。あとの実機確認で不具合が見つかると、全件の結果が使えなくなるため。
- **package:vsix は、作者が PC を使っていないときに回す。** 統合テストが試し用の VS Code の窓を起こし、作者の画面の焦点を取るため。Marketplace に出すかを作者に訊くのは、作者がいる間に済ませておく（「検査が通ったら出してよい」など）。
- 流す順番・製品のセッションへの知らせ・Mac で落ちた件・検査の記録の置き場は `手順.md` の「全件の検査を回すとき」を読む。

**作る場所**

- **検査したコミットでワークツリーを切って作る。main の先頭から作らない。** 配布を待つ間に main へ別のコミットが積まれ、全件を通したコミットと VSIX の中身がずれるため。
- 配布のワークツリーは `C:\Users\nonah\Documents\nai-rel` の1つを使い回す（2026-12-06 作者の決定）。そこで `git checkout --detach <完全なコミット番号>` のあと `npm ci` から始める。無ければ `git worktree add <同じ場所> <完全なコミット番号>` で作る。

**走らせる**

- PowerShell から走らせる。Git Bash だと `verify:vsix` の `tar` が GNU tar になり ZIP を読めないため。Git Bash から PowerShell の台本を起こすときも PATH を継ぐので、台本の頭に `$env:PATH = "$env:SystemRoot\System32;" + $env:PATH` を置く。

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
npm run package:vsix      # 全リリースゲート（check（bundle:core を含む）→ integration → web → audit）＋ vsce package
npm run verify:vsix       # 内容・隔離インストール・版の照合。SHA-256 が出る
npm run test:e2e          # 画面の自動テスト（ゲートの外。Marketplace へ出す版では必ず通す）
```

**画面の自動テスト（`test:e2e`）**

- ゲート（`check:release`）に入っていない（安定を見てから入れる。設計書6.113）。**Marketplace へ出すバージョンでは必ず走らせ、Release ノートに件数を書く。**
- **落ちたら出さずに原因を読む**（スキル `e2e`）。落ちたテストだけを単独で3回流し、揺れ（通ったり落ちたり）か毎回かを見てから製品のセッションへ渡す。テストの側の誤りと決めつけない。
- 揺れでも出すかを決めるときは `手順.md` の「画面の自動テストが揺れたとき」を読む。
- 走らせたあと、`novelai-e2e-` の `Code.exe` が残っていないことを確かめる。

**できたもの**

- 出力の `release/novel-ai-assistant-<版>.vsix` と、バイト数・ファイル数・SHA-256 を控える。
- VSIX に **`dist/mcp-server.mjs` は入り、`.mcp.json` は入らない**のが正しい（設計書6.87.8）。

### 2. GitHub Release を出す

```bash
node scripts/buildUpdateManifest.mjs --notes <ノート>   # 更新の札 release/update.json。前の版の分も含むなら --versions 1.0.31
gh release create v<版> "release/novel-ai-assistant-<版>.vsix" release/update.json --target <完全なコミット番号> --title "v<版>——<一言>" --notes-file <ノート>
```

- **更新の札 `update.json` を毎回、`gh release create` のときに一緒に添える**（設計書5.11・`docs/更新の仕組み_共通.md`）。Release は出したあとで添付を足せないため（リポジトリの設定。HTTP 422 で断られる）。ノートを書き終えてから作る（ノートの `SHA-256：` と VSIX が違えば止まる）。添え忘れたら、そのバージョンには札が無いままにして、次で添える。
- **`--target` には完全なコミット番号（40桁。`git rev-parse HEAD`）を渡す。** 短い番号は「target_commitish is invalid」で断られるため。
- 全段で出すので、溜めない（パッチごとに出す）。配布のためにバージョンを上げ直さない。

**ノート**（書く前に `手順.md` の「ノートを書くとき」を読む。名前の載せ方・「試してほしいこと」・揺れの書き方・出す前の yomiyasu）

- CHANGELOG の該当するバージョンを作者向けに要約し、末尾に「版／テスト件数／SHA-256」を付ける。日本語はファイルに書いて `--notes-file` で渡す（引数に直接書かない）。
- **出す前に、ノートに手元のパス（`C:\Users\…`・スクラッチパッド）や鍵・トークンの形の文字が無いかを、Grep で見る。** `gh release create` は確かめないため。

### 3. Marketplace へ公開する（**1段目・2段目が動いたとき、バグの直しを含むパッチのときは指示を待たず自走**）

#### A. GitHub Actions の Trusted Publishing（2026-10-30〜。こちらが先）

手順2で GitHub Release に VSIX を付け、ノートの末尾に `SHA-256：<64桁>` を書いてあること。

```bash
gh workflow run publish-marketplace.yml -f version=<版> -f reason=<理由>
```

動かす前：

- **動かすとそのまま公開まで進み、公開は取り消せない。** 承認では止まらない（2026-11-07 作者の決定「承認を省く」。Environment `marketplace` の Required reviewers を外した。動かせるのは main だけ、の決まりは残っている。投稿ヘルパーの Chrome ウェブストア〈Environment `chrome-web-store`〉も同じ）。
- **動かす前に、上げるもの・バイト数・SHA-256・実機確認の済み具合を作者へ知らせる。**
- 母艦が `gh workflow run` を撃つと自動の判定に「外に公開する操作」で止められることがある。そのときは作者に「出してよい」の一言をもらう（迂回しない）。
- 手順のファイルや登録を変える・鍵の交換で断られたときは `手順.md` の「Trusted Publishing の作り」。

終わったら：

- 手順0の命令（`node scripts/checkMarketplace.mjs`）で反映を確かめる。
- 続けて `手順.md` の「公開のあと」の2つ（README の冒頭の版の行を直す・製品：Discord へ「ボットの答えを新しい版に合わせる」を頼む〈作者の指示 2026-11-15〉）を済ませる。

Open VSX（作者の裁定 2026-10-31「進める」。設計書5.9）：

- Marketplace と同じ手順の中で、続けて上がる。反映の見かたと、段が落ちた・飛ばされた・トークンが切れたときは `手順.md` の「Open VSX の作り・トークン」を読む。
- **Open VSX の段だけが落ちたら、原因を直してから `gh workflow run publish-marketplace.yml -f version=<版> -f reason=<理由> -f only_openvsx=true` で上げ直す**（1.38.0 から）。そのまま動かし直すと、同じバージョンを二度上げられない Marketplace の段で止まる。

#### B. 作者の Chrome から管理画面へ上げる（A が使えないときの代わり）

操作の前に必ず `手順.md` の「B の操作」を読む。ログアウトしていたら止める（パスワードも二要素のコードも入力しない）。Update は座標でなく **ref で**押す（20px 下が Unpublish）。**Upload を押す直前に、上げるもの・バイト数・SHA-256・実機確認の済み具合を作者へ出して確認する**（公開は取り消せない）。

## リリースと告知はセット（全製品）

- **バージョンを出したら、同じ流れで Discord の #リリース告知 にも告知を出す**（作者の決定 2026-11-28。統合・投稿ヘルパー・モバイル版・Rittoku IME・ボットのどれも）。
- 自動で出る製品と頼む製品は `手順.md` の「告知の出し方」。
- 告知は作者に毎回訊かずに出す（作者の決定 2026-11-28 夜）。製品：Discord へ頼むときも「出してよいか」を作者に訊かせない。
- まだ出ていないバージョンの話は「次の版で」と書く。

## push のあとは CI を見る

- push のたびに GitHub の CI（`.github/workflows/ci.yml`、windows-latest）が走り、落ちると作者の Gmail へ失敗のメールが届く。配布の前と、まとまった push のあとに `gh run list -L 3` で結果を見る。気づかないまま175回落ち続けていたことがあるため。
- 落ちていたら `gh run view <id> --log-failed` で理由を読み、その場で直す。
- ci.yml を変えるときは `手順.md` の「ci.yml を変える push」を読む。

## 記録

配布したら、`手順.md` の「記録の書き方」の1〜5（月ごとの記録・引継ぎ書・目次・push・作者へ VSIX）を順に済ませる。

## 判断

- 配布の直前に引継ぎ書の版と実装が合っているかを見る。手元のほうが Marketplace より先へ進んでいるのが常なので、「未公開」と早合点しない（Marketplace の側は手順0で読む）。
