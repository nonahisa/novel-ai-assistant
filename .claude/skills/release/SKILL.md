---
name: release
description: 「VSIX化して」と言われたとき、配布の区切りができたとき、GitHub Release を出すとき、Marketplace へ公開するとき、配布の記録を残すときに読む。PowerShell で通す手順、Marketplace へブラウザから上げる手順、どの段でどこまで上げるかの決まり（GitHubは全段、Marketplace と Open VSX は1段目2段目とバグの直しを含むパッチ）。
---

# 配布（VSIX化 → 検証 → GitHub Release → 記録）

決まりと、その理由1行だけを置く。いつ・何が起きて決めたか、作者の言葉、細かい経緯は、同じフォルダーの `事例.md` にある（全部は読まない。言葉か日付で grep して、その行だけを読む）。失敗からは決まりを足さず、台帳に書く（共通の `~/.claude/CLAUDE.md` の「失敗の扱い」）。作者の決定を足すときは、ここに1行、経緯は `事例.md` へ。

どこまで上げるかは、バージョンのどの段が動いたかと、中身で決まる（作者の指示 2026-09-21・2026-10-31）。

| | いつ |
|---|---|
| **GitHub Release** | **全段**。パッチを上げるたびに出す |
| **Marketplace・Open VSX** | **1段目（メジャー）・2段目（マイナー）が動いたとき**と、**バグの直しを含むパッチのバージョン**（作者の決定 2026-11-27「機能はマイナー、直しはパッチ」。新しい機能を入れたらマイナーへ上げてから出し、直しだけならパッチの番号のまま出す） |

- どちらも指示を待たずに自走してよい。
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

前の配布から今回までの CHANGELOG の項目を読み、新しくできるようになったこと（新しい機能・新しい連携・新しい設定やコマンド）があるのに、パッチしか上がっていないときは**出さない**。製品のセッションへ、マイナーへ上げ直すよう頼む。速くする直し・不具合の直し・部品の更新・文言の直しはパッチのまま。PR をマージするときも同じ目で見る。

### 1. VSIX を作って検証する

**始める前**

- 配布の前の全件は、Mac だけに頼らない（作者の指示 2026-11-15）。Windows での確認ができないため。バージョンごとに Mac と Windows（この PC の package:vsix・test:e2e）を交互にしても、Mac とノートPCに並べて頼んでもよく（スキル mothership）、そのとき空いている機械で選ぶ。
- Mac の全件を待って配布を止めない。Mac で落ちた件は次のバージョンまでに直す。どちらの番かは配布の記録に書く。
- **package:vsix は、作者が PC を使っていないときに回す。** 統合テストが試し用の VS Code の窓を起こし、作者の画面の焦点を取るため。Marketplace に出すかを作者に訊くのは、作者がいる間に済ませておく（「検査が通ったら出してよい」など）。
- 回すあいだは、製品のセッションへ「この PC で E2E を回さない・本体の作業木で作業しない」を送り、終わったら知らせる。
- この PC で E2E・統合テスト・IME の窓の確かめを流す順番は母艦が決める。作者が製品の欄に直に「テストを走らせてよい」と書いても、製品どうしは重なりを知らないため。
- 全件の検査は、こちらで進められる実機確認を済ませてから流す。あとの実機確認で不具合が見つかると、全件の結果が使えなくなるため。

**作る場所**

- **検査したコミットでワークツリーを切って作る。main の先頭から作らない。** 配布を待つ間に main へ別のコミットが積まれ、全件を通したコミットと VSIX の中身がずれるため。
- 配布のワークツリーは `C:\Users\nonah\Documents\nai-rel` の1つを使い回す（2026-12-06 作者の決定）。そこで `git checkout --detach <完全なコミット番号>` のあと `npm ci` から始める。無ければ `git worktree add <同じ場所> <完全なコミット番号>` で作る。
- 検査の記録（台本の出力・ログ）はワークツリーの外（スクラッチパッド）へ置く。中に置くと VSIX の許すファイルの一覧から外れて verify で止まるため。

**走らせる**

- PowerShell から走らせる。Git Bash だと `verify:vsix` の `tar` が GNU tar になり ZIP を読めないため。Git Bash から PowerShell の台本を起こすときも PATH を継ぐので、台本の頭に `$env:PATH = "$env:SystemRoot\System32;" + $env:PATH` を置く。
- 先に `ELECTRON_RUN_AS_NODE` を外す。拡張機能ホストの環境変数を継ぐと Electron 製の子プロセスが即終了するため。

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
npm run package:vsix      # 全リリースゲート（check（bundle:core を含む）→ integration → web → audit）＋ vsce package
npm run verify:vsix       # 内容・隔離インストール・版の照合。SHA-256 が出る
npm run test:e2e          # 画面の自動テスト（ゲートの外。Marketplace へ出す版では必ず通す）
```

**画面の自動テスト（`test:e2e`）**

- ゲート（`check:release`）に入っていない（安定を見てから入れる。設計書6.113）。**Marketplace へ出すバージョンでは必ず走らせ、Release ノートに件数を書く。**
- **落ちたら出さずに原因を読む**（スキル `e2e`）。落ちたテストだけを単独で3回流し、揺れ（通ったり落ちたり）か毎回かを見てから製品のセッションへ渡す。テストの側の誤りと決めつけない。
- 揺れが既に配布したバージョンにもある件なら、落ちた所のコードが前の配布から変わったかを `git diff <前の配布> <今回> -- <その機能のフォルダー>` で見る。変わっていなければ、Release ノートに落ちの中身を書いて出してよい。
- 新しく書いた e2e は、製品のセッションがワークツリーか Mac で一度流してから main へ入れる。流していない新しいテストが配布の前に落ちたため。
- 走らせたあと、`novelai-e2e-` の `Code.exe` が残っていないことを確かめる。

**できたもの**

- 出力の `release/novel-ai-assistant-<版>.vsix` と、バイト数・ファイル数・SHA-256 を控える。
- VSIX に **`dist/mcp-server.mjs` は入り、`.mcp.json` は入らない**のが正しい（設計書6.87.8）。前者が無いと、作品へ書き出した MCP の登録が存在しないファイルを指し、配布したものでは黙って繋がらないため。

### 2. GitHub Release を出す

```bash
node scripts/buildUpdateManifest.mjs --notes <ノート>   # 更新の札 release/update.json。前の版の分も含むなら --versions 1.0.31
gh release create v<版> "release/novel-ai-assistant-<版>.vsix" release/update.json --target <完全なコミット番号> --title "v<版>——<一言>" --notes-file <ノート>
```

- **更新の札 `update.json` を毎回、`gh release create` のときに一緒に添える**（設計書5.11・`docs/更新の仕組み_共通.md`）。Release は出したあとで添付を足せないため（リポジトリの設定。HTTP 422 で断られる）。ノートを書き終えてから作る（ノートの `SHA-256：` と VSIX が違えば止まる）。添え忘れたら、そのバージョンには札が無いままにして、次で添える。
- **`--target` には完全なコミット番号（40桁。`git rev-parse HEAD`）を渡す。** 短い番号は「target_commitish is invalid」で断られるため。
- 全段で出すので、溜めない（パッチごとに出す）。配布のためにバージョンを上げ直さない。

**ノート**

- CHANGELOG の該当するバージョンを作者向けに要約し、末尾に「版／テスト件数／SHA-256」を付ける。日本語はファイルに書いて `--notes-file` で渡す（引数に直接書かない）。
- 機能の種から入れた機能があれば、CHANGELOG と同じく、同意した参加者の名前を載せる（スキル `docs-sync` の「機能の種から入れた機能には、議論の主な参加者の名前を載せる」）。
- 試せることがあるバージョンは、ノートの `---` の線より上に `## 試してほしいこと`（2〜3件。1件は1つの操作で試せて結果が見えるもの。CHANGELOG には入れない）を書く。不具合の報告から直したものには報告した人の名前を付ける（どちらも書き方はスキル `docs-sync`）。
- 本物の窓で確かめられていない機能は「試してほしいこと」に書かない。
- 原因を確かめていない試験の揺れを、使う人に起きる問題として書かない。書くなら「自動テストで1件落ちた。原因は調べている」まで。試験の側の誤りと分かり、訂正が要ったことがあるため。
- ノートを書いたら、スキル `yomiyasu:yomiyasu` を通してから出す（当て方とスクリプトの呼び方はスキル `docs-sync`）。README・`package.json` の `description`・`CHANGELOG.md` の新しいバージョンの項目を書いたときも同じ。外の読み手が読む説明文だけに当てる。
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

作り：

- 手順のファイルは `.github/workflows/publish-marketplace.yml`。Release の VSIX を作り直さずに取り寄せ、ノートの SHA-256・VSIX の中のバージョンと照らしてから `vsce publish --packagePath … --oidc` で上げる。
- バージョンの段では断らない（出すかどうかは動かす人が上の表で決める）。`reason`（「バグの直し」「機能」など）は必須で、ログの最初に出る。
- Marketplace 側の登録は、管理画面の「信頼できる出版」の `novel-ai-assistant-publish`（リポジトリ nonahisa/novel-ai-assistant・手順 publish-marketplace.yml・Environment marketplace）。**手順のファイルの名前か Environment を変えたら、この登録も直す**（食い違うと鍵の交換で断られる。PAT へは落ちない）。
- vsce は 4.0.2 以降が要る（devDependencies と手順のファイルの `npx @vscode/vsce@<版>` をそろえる）。

終わったら：

- 手順8（`node scripts/checkMarketplace.mjs`）で反映を確かめる。
- 反映を確かめたら、README の冒頭の「Marketplace に出ている版は **…**」を出したバージョンへ直してコミットする。この行は Marketplace の画面にもそのまま出るため。README は次に Marketplace へ出したときに向こうへ届く。
- 製品：Discord のセッションへ「ボットの答えを新しい版に合わせる」を頼む（作者の指示 2026-11-15）。頼む中身：
  - ①メニューの地図・よくある質問・機能紹介の在庫を、出したバージョンの README・CHANGELOG・メニューに合わせる
  - ②そのバージョンで変わった機能について試しの問いを作ってボットに答えさせ、今の製品と合うかを見て、合わない答えを直す
  - ③何問中何問が合ったかと、直したものを母艦へ返す
  - ④起動し直したら、ボットのプロセスが1つだけか数える。画面の撮り直しが要るときは、本物の VS Code を起こす前に母艦へ一言（作者の画面の焦点を取るため）

Open VSX（作者の裁定 2026-10-31「進める」。設計書5.9）：

- 同じ手順の中で上げる。Marketplace の段のあとに `npx ovsx@<版> publish <同じ VSIX>` の段がある（トークンは ovsx が環境変数 `OVSX_PAT` から自分で読む）。Environment は Marketplace と共通。落ちたら手順は赤になる（`continue-on-error` は付けない。気づけるように）。
- 名前空間とトークン（`OVSX_PAT`）は準備済み。トークンが切れたら、作者に open-vsx.org の Settings → Access Tokens で発行し直してもらい、GitHub のリポジトリの Settings → Secrets and variables → Actions の `OVSX_PAT` を入れ替えてもらう。
- シークレット `OVSX_PAT` が無ければ、その段だけ飛ばして「上げません」の notice を出す。Marketplace の公開は止めない。
- **Open VSX の段が落ちても、同じバージョンで手順を動かし直さない。** Marketplace は済んでいて、同じバージョンを二度上げられないため。直したら、作者の手元の PowerShell で `npx ovsx@<版> publish <VSIX> -p <トークン>` を打ってもらい Open VSX だけ上げる（トークンはこちらが持たない）。
- 反映は https://open-vsx.org/extension/nonahisa/novel-ai-assistant で見る。

#### B. 作者の Chrome から管理画面へ上げる（A が使えないときの代わり）

Claude in Chrome（`mcp__claude-in-chrome__*`）を使う。管理画面は Microsoft アカウントのログインが要り、内蔵ブラウザは作者の Chrome と別の入れ物なので届かない。ログアウトしていたら止める（パスワードも二要素のコードも入力しない）。

1. `https://marketplace.visualstudio.com/manage/publishers/nonahisa` を開き、拡張機能の行の「…」メニューから Update を **ref で**押す（メニューは Update・Unpublish・Remove の順で Update の 20px 下が Unpublish なので、座標で押さない）
2. 「Click here to upload」は押さない（OS のファイル選択が開いて操作できなくなる）。type=file の input を `find` で探し、`file_upload` でその ref へ VSIX の道（`<リポジトリ>\\release\\novel-ai-assistant-<版>.vsix`。JSON なので `\` は2つ）を渡す
3. `file_upload` は送信しない。そのあと **Upload を押す**（押し忘れた実績がある）。**押す直前に、上げるもの・バイト数・SHA-256・実機確認の済み具合を作者へ出して確認する**（公開は取り消せない）
4. 行の版の欄が「Verifying 0.x.y」か「just now」になったかを `get_page_text` で確かめる。窓が閉じていたら開き直して入れ直す。「503」が出ても受け付けられていることがあるので、入れ直す前に `node scripts/checkMarketplace.mjs` で版を見る（検証は数分〜十数分、タブは閉じてよい。画像認証が出たら押さず作者へ）
5. 反映は `node scripts/checkMarketplace.mjs` で確かめる。終わったら開いたタブを `tabs_close_mcp` で閉じる

## リリースと告知はセット（全製品）

- **バージョンを出したら、同じ流れで Discord の #リリース告知 にも告知を出す**（作者の決定 2026-11-28。統合・投稿ヘルパー・モバイル版・Rittoku IME・ボットのどれも）。
- 統合の GitHub Release は、ボットがノートを読んで自動で告知する（出たかを確かめる）。自動の告知で出ない製品（IME のプレリリース・モバイル版・ボット自身など）は、出したら製品：Discord へ告知を頼む。
- 告知は作者に毎回訊かずに出す（作者の決定 2026-11-28 夜）。製品：Discord へ頼むときも「出してよいか」を作者に訊かせない。
- まだ出ていないバージョンの話は「次の版で」と書く。

## push のあとは CI を見る

- push のたびに GitHub の CI（`.github/workflows/ci.yml`、windows-latest）が走り、落ちると作者の Gmail へ失敗のメールが届く。配布の前と、まとまった push のあとに `gh run list -L 3` で結果を見る。気づかないまま175回落ち続けていたことがあるため。
- 落ちていたら `gh run view <id> --log-failed` で理由を読み、その場で直す。
- **ci.yml を変える push には workflow の権限が要る。** `git -c credential.helper= -c "credential.helper=!gh auth git-credential" push` で押す。権限は Claude アプリの中の gh の鍵にだけ付いていて、通常の push の鍵（資格情報マネージャー）には無いため。

## 記録

1. その月の記録（`docs/記録-YYYY-MM.md`）の末尾に `### 【配布】<日付>：v<版> を GitHub Release に出した` を足す（ファイル名・バイト数・SHA-256・URL・何が入る版か・テスト件数・Marketplace へ出したかどうか）
2. 引継ぎ書「いまの状態」の版の行を `（VSIX＝GitHub Release は **v<版>**）` に直す
3. `node scripts/handoverToc.mjs`
4. `npm run test:unit` を通してから `docs: v<版> を配布した記録` でコミット・push
5. `SendUserFile` で VSIX を作者へ送る（`status: proactive`。Release の URL を添える）

## 判断

- 新しい機能を入れたのにパッチのまま積まれていたら、Marketplace へ出す前に製品のセッションへマイナーへの上げ直し（6か所）を頼み、上げたコミットへ配布のワークツリー（`nai-rel`）を合わせる（上の手順1）。
- 配布の直前に引継ぎ書の版と実装が合っているかを見る。手元のほうが Marketplace より先へ進んでいるのが常なので、「未公開」と早合点しない（Marketplace の側は手順0で読む）。
- 配布後に見つけた不具合の修正も、作者の指示を待たずに自走で出す（どこまで上げるかは冒頭の表）。
