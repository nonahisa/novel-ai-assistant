---
name: e2e
description: 画面の自動テスト（E2E。Playwright で本物の VS Code を画面の外で起こして押す）を書く・走らせる・直すときに読む。実機確認リストの「押して起きること」をテストへ移すとき、画面に出る不具合の再現テストを書くとき、配布前に画面を見張るときも。部品の一覧、1件の書き方、作者の画面を取らない決まり、片づけ、見張れないもの、落ちたときの読み方。
---

# 画面の自動テスト（E2E）

決まりと、その理由1行だけを置く。いつ・何が起きて決めたか、細かい経緯は、同じフォルダーの `事例.md` にある（全部は読まない。言葉か日付で grep して、その行だけを読む）。失敗からは決まりを足さず、台帳に書く（共通の `~/.claude/CLAUDE.md` の「失敗の扱い」）。作者の決定を足すときは、ここに1行、経緯は `事例.md` へ。

作者の画面を触らずに「押して起きること」を確かめる道。本物の VS Code（既定 1.141.0。替えるなら `NOVELAI_E2E_VSCODE=1.138.0`）を Playwright の Electron モードで画面の外に起こし、キー・クリック・右クリック・修飾キー・打ち込みを送る。設計書 6.113（土台）・6.114（広報の動画）が正。

**画面の確認はまずここで行う。** computer-use は作者の画面の前面を取れずに止まり、空の窓を作者の画面に出したため。

## いつ・どこで走らせるか

- **作者がこの PC（母艦）を使っている間は、ここで E2E を走らせない。** 起こした直後の窓が焦点を奪い、ほかのソフトも含めて日本語入力の変換が切れるため。
- E2E は空いている機械（この PC・Mac・ノートPC）で回す。作者がいるあいだは Mac かノートPC で。エージェントはワークツリーのブランチを push し、その機械に走らせてもらう。
- この PC で走らせてよいのは、作者が離れているとき（夜・外出中）と、作者が「走らせてよい」と言ったときだけ。どちらの場合も、流す順番は母艦に訊く（スキル `mothership`）。
- エージェントは E2E を書いてよいが、走らせる前にリーダーへ確かめる。単体テスト・型検査・ビルドはいつでもよい。
- 同時に走らせるのは1本だけ。
- 「もう1台」の写しは `git clone -c core.autocrlf=false` で作る。Windows では、写したあとに変換を切ると、触っていないファイルまで改行だけ変わって記録に入り、Mac では通る試験が落ちる（2026-12-24）
- 直しに関わる画面テストは、流してから渡す。作者がいてこの PC で流せないときは、ほかの空いている機械で流してもらってから main へ。流さずに渡し、配布の検査で落ちたため。
- 新しく書いた画面テストは、一度も流さずにブランチへ入れない。流せていない画面テストを含むブランチは、取り込みの条件に「空いている機械で流して通る」を書く。
- E2E を書いたエージェントには、番があるなら流すところまで任せる。書いただけの試験は、製品でなく試験の誤りで落ちるため。
- 流している間は、会話のフックの自動の `git pull` が止まる。画面テスト・本物のエンジンのテストの最初（globalSetup）と `package:vsix` が `.git/novelai-hold-pull` を置き、終わりに消す（`scripts/holdPull.mjs`。6時間より古い印は無視）。別の窓で手で流すときも、先に `npm run build` をやり直す。ビルドより新しいテストで流すと「落ちた」と取り違えるため。

## 走らせ方

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
npm run test:e2e                                   # 本番ビルド → 全件（1件ごとに VS Code を起こす。1件 5〜15秒）
npx vitest run --config vitest.e2e.config.mts test/e2e/<ファイル>.test.ts   # 1ファイルだけ（先に npm run build）
npm run typecheck:tests                            # 型（test/e2e/tsconfig.json も見る）
```

- `npm run check` には入らない。画面に関わる変更をしたら、`check` のあとに自分で走らせる。
- 作者が寝ている間に流すときは、始める前・流している間・終わりに画面を消し、最後の入力からの時間（GetLastInputInfo）を1秒ごとに控えて、作者が戻ったら自分の走りだけを止める。
  - 台本の見本は母艦の共有の置き場の `e2e-night/`（`runE2e.sh`・`idle2.ps1`）。PowerShell 5.1 に渡す日本語入りの台本は BOM を付ける（無いと黙って動かない）。
  - OS の入力を本当に送るのは `*.realime.ts` だけで、全件には入らない。
- 窓を見ながら直したいときだけ `$env:NOVELAI_E2E_SHOW = "1"`。作者の画面の前面に出るので、作者が作業中なら使わない。
- 遅い機械・狭い画面の落ち方を手元で写すなら `$env:NOVELAI_E2E_WINDOW = "1024x640"`（全件の窓の大きさ）と CPU の負荷。
- ノートPC（1.148.0 で流す）など遅い機械で全件を流すときは、次の2つを付ける。母艦では付けない。
  - `$env:NOVELAI_E2E_SPEED_SCALE = "1.5"`：速さの上限（`syncConfirmSpeed`・`episodeTimelineDecisions`・`printPageCount`）に倍率が掛かる（`support/speedScale.ts`。既定は1）
  - `$env:NOVELAI_E2E_SLOW_DRAG = "1"`：`backupDropFromExplorer` の Shift ありを飛ばす（下の「落ちたときの読み方」5）
- 同じワークツリーで2本同時に走らせても、相手の VS Code は止めない（台帳に走りの親の PID を書く）。それでも窓の取り合いで揺れるので、数を数えるときは1本ずつ。
- 吹き出し（タブの場所の表示など）がボタンに重なると押せない。押す前に `dismissWorkbenchHover`。
- VS Code のバージョンを替える変数は `NOVELAI_E2E_VSCODE`。`VSCODE_` で始めない（起動前に全部落とすため）。

## E2E の前に、画面を出さない Edge で総当たりする（2026-12-20）

- 原稿エディターの打つ・消す・変換する・貼るは、`scripts/manuscriptHarness.mjs` で製品の画面を開いて押せる（使い方はファイルの頭）。番も作者の画面も要らず、228通りが約30秒。
- カーソルの位置 × 選ぶ範囲 × 記法を総当たりにして、「字が違う」と「改行だけ違う」を分けて数える。main（または配布中のバージョンのワークツリー）でも同じ台本を流し、直す前の件数を先に取る。
- 新しい E2E も、番を待つ前に同じ手順をここで直す前の製品に通し、落ちるのを見る。試験の誤りで番を使わないため。
- 見られないのは、VS Code との打鍵の取り合い・Ctrl+Z・保存・本物の日本語入力。

## 部品（`test/e2e/support/`）

| ファイル | 何をするか |
|---|---|
| `vscodeApp.ts` | `withVsCode(名前, 話の配列, 本体, 起こし方?)`——一時フォルダーに作品を作り、VS Code を画面の外で起こし、作品を登録して、終われば必ず止めて消す。失敗したら写真を `%TEMP%\novelai-e2e-screenshots\` に残す |
| `LaunchOptions`（起こし方） | `settings`・`keybindings`・`globalState`（起こす前に `state.vscdb` へ書く。`node:sqlite`）・`prepareWork`（起こす前に作品フォルダーへ置く） |
| `manuscriptFrame.ts` | 原稿エディター（WebView）の中：`openEpisode`・`placeCaretAfter`・`caretPosition`・`composeText`・`footText`・`selectionCollapsed`・`revealFlashLit`・`memoPanelFrame`・`classOpen`・`rescueBarText`。再読み込みのあと面を探し直す `waitForManuscriptFrame`、届かなかった字を作る `dropEditsToHost`（打った字の便だけを WebView の外側の枠で落とす） |
| `workbenchDom.ts` | **VS Code 本体の DOM に頼るのはここ1か所。バージョンで壊れたらここだけ直す。** タブ：`readTabState`（列ごとのタブの名前・前に出ているか・未保存の印を読む唯一の口）・`editorGroupTabs`・`activateTab`・`tabLocator`。ほかに `quickOpen`・`clearNotifications`・`dialogText`・`closeDialog` |
| 同（タブの名前） | 期待値と比べるときは `tabNameMatches`／`tabNamesInclude`／`countTabsNamed`（拡張子のあり／なしのどちらでも当たる。`=== name` や `.includes(name)` で比べない） |
| 同（選ぶ画面 QuickPick） | `waitForQuickPick`・`quickPickTitle`・`quickPickRows`・`pickQuickPickRow`・`toggleQuickPickRow`・`acceptQuickPick`（1.138 はチェック欄が `.monaco-checkbox`。決めるのは［OK］——チェックのあと Enter で戻る） |
| 同（本体のキー） | WebView を開いたあとの本体向けのキーは `pressWorkbenchKey`（焦点が iframe にあると本体のキー割り当てに届かないため） |
| `settingsFixture.ts` | 設定資料の見本（人物を製品と同じファイル名で置く）・設定資料パネルの面と一覧の読み取り |
| `sampleFinding.ts` | 校正の指摘の見本を `.aiwriter/findings.jsonl` へ製品と同じ形で置く（AI を呼ばない）。提案パネルを開くキー |
| `wait.ts` | `waitUntil`（条件が満たされるまで）・`holdsFor`（起きないことを決めた時間見続ける。遅れて開く2枚目を拾う） |
| `fileSettle.ts` | 書き込みの途中を読まない。`saveAndSettle`：Ctrl+S のあと、VS Code 本体がいったん空にしてから書くのが終わるまで待つ（保存の直後に「変わらない」を確かめる所で使う）。`readFileWhenPresent`／`readJsonWhenPresent`：製品の書き戻しは退避→削除→作り直しで一瞬ファイルが無いので、その ENOENT だけ待って読み直す（`waitUntil` の中で素の `readFile` を使わない）。新しい中身を正の形で待つだけの所には要らない |
| `cleanup.ts`・`globalSetup.ts` | 起こした PID と一時フォルダーの台帳。1件ごとと走りの最初・最後に、一時フォルダー名を引数に含むプロセスだけを木ごと止める |

## 1件の書き方

1. 見本の話は台本の中に書く（`FixtureEpisode[]`）。作者の原稿・確認用コピーは使わない
2. `withVsCode` の中で：`openEpisode` で開く → キー（`page.keyboard.press`）・打ち込み（`keyboard.insertText`）・押す（`frame.locator(...).click()`）→ 確かめる
3. 確かめるのは、ファイル → 画面の順。本文が変わったかはファイルを読む（`\r\n` を `\n` に揃える）。本文フォルダーを一覧で読むときは、書き込み途中の一時ファイル（`*.novelai-*.tmp`）を拾わない
4. 「起きない」ことは `holdsFor` で数秒見続ける（2枚目のタブ・確認の窓・素のエディター）。一瞬だけ見て「無い」としない
5. 製品のコマンドを押すキーが無いときは、使い捨ての keybindings.json に足す（`LaunchOptions.keybindings`）。`ctrl+alt+shift+F1`〜`F12` は埋まった。`test/e2e` を `ctrl+alt+shift+` で検索し、使われておらず製品の `package.json` のキーとも重ならないもの（`ctrl+alt+shift+` と文字キーなど）を選ぶ
6. キーは Mac でも通る形で押す
   - Mac で飛ばす件：`noteImageWait` の変換の2件（画面を出さない Edge に `Input.imeSetComposition` が無い）。**配布の前に Windows で必ず流す**
   - VS Code 本体のキーは `ControlOrMeta+…`（`Control+…` と決め打ちしない）
   - Mac の割り当てが Cmd＋同じキーでない本体のキー（文書の頭・末、エディターを閉じる）と、製品のキー（package.json の割り当て）は `support/keys.ts` を通す（`productKey("novelai.xxx")`・`OPEN_SCENE_MEMOS_PRESS` など。製品のキーを外す `-` の行は `productKeybinding`）
   - 使い捨ての `ctrl+alt+shift+…` は Mac でも Control なので `Control+…` のまま
7. 冒頭のコメントに「何を見張るか」と設計書の節・作者の指示の日付を書く

## 守ること

**製品と作者の PC**

- 製品にテスト専用の口を足さない。キー割り当て・コマンドの引数・ファイルの見本で届かせる。届かないなら、まずリーダーへ（足すなら field-check の「届く道を足す」の線引きで）。
- **作者の画面の前面を取らない。** 窓は画面の外・タスクバーに出さない・焦点を取らない（`vscodeApp.ts` の `keepOutOfTheWay`）。ここを崩す変更はしない。
- **`Code.exe` を名前で止めない。** 作者の VS Code まで落ちるため。止めるのは台帳の PID と一時フォルダー名だけ。
- AI・GitHub・課金のかかるものは呼ばない。AI の結果が要るなら見本を置く。

**流す前と流したあと**

- 走らせたあと、テスト用の VS Code が残っていないことを確かめる。0 でなければ cleaner へ：
  ```powershell
  Get-CimInstance Win32_Process -Filter "Name='Code.exe'" | Where-Object { $_.CommandLine -match 'novelai-e2e-' } | Measure-Object
  ```
- 同じ PC で2つの E2E を重ねない。流す直前に、ほかの試験の VS Code が0本かを数える（`Get-CimInstance Win32_Process -Filter "Name='Code.exe'" | Where-Object { $_.CommandLine -match '\.vscode-test' }`）。数える処理と流す処理を同じコマンドに入れない（数えた結果が8本でも、続きで流れてしまったため）。母艦の配布の検査・モバイル版の E2E とも順番を決めて1つずつ。
- 裏で流した台本を TaskStop で止めても、中の bash と vitest は動き続けることがある。プロセスの一覧（`e2e` の台本の名前と `vitest.e2e`）で台本の bash が残っていないかを見て、残っていればその番号だけを止める。流れている1回は自然に終わらせる（途中で切ると `vscode://` の受け手が戻らないため）。
- 機械の再起動で止まったら、`vscode://` の受け手が試験用のまま残っていないかを見る（`reg query HKCU\Software\Classes\vscode\shell\open\command /ve`）。書き戻すのは作者の一言をもらってから。

**直す前後の比べ**

- 本番のコードを一時的に書き換えて「直す前に落ちる」を見る台本は、書き換えと組み立ての失敗で止める（`set -e`。置換の後に grep で1か所だけ替わったかを見て、失敗なら元に戻して止める）。置換に失敗したまま直したあとのコードが流れると、「害は起きない」と読み違えるため。流す直前に試験用の VS Code が0本かも見る。
- 見た目を変える直しは、もとから正しい環境の写真を前後で比べる。直す環境を絞る（OS で分ける）か、直さない環境の写真が直す前と画素で同じかを確かめる。Mac の直しが Windows の見た目を崩し、数値の検査は通っていたため。
- 見た目の不具合の再現 E2E は、直す前に「その症状そのもの」を見る項目が落ちるかを確かめる。仕組み（クラス名など）を見る項目が落ちただけでは再現ではない。症状の項目が直す前に通るなら、そう報告して作者の画面での確かめを残す。

**書くときの落とし穴**

- 原稿エディターの下の段の字数は2回に分けて届く（このファイル → 作品・今日）。数える前に、あとの分を待つ。
- 裏に回った WebView の部品も locator は見つける。押す前に前に出ている面かを確かめる（`test/e2e/support/workbenchDom.ts` の `webviewLayer`）。
- 裏にあった面・別の列へ移る面は、`waitFrameSettled`（`support/manuscriptFrame.ts`）で場所が止まるのを待ってから押す。現れた直後は、押し始めが本体に取られてクリックにならないため。失敗の写真で「押したのに前に出ていない」なら、まず押しが届いたかを疑う。
- タブの名前に件数が付く（「提案（1）」）。名前は `tabNameMatches` で比べる。
- 書庫が git の置き場だと、作品の行が「［記録待ち1］…」で始まる。名前の頭で探す `showSidebar` では見つからないので、`treeRowLabels` の `includes` で探す（実例は `practiceKnock.test.ts`）。
- 偽の Ollama（`support/fakeOllama.ts`）を同じファイルの中の件で共有するときは、件の頭で `fake.requests` の数を控え、その件で増えた分だけを数える（または件ごとに空にする）。前の件の呼び出しを数えて取り違えるため。同じ形が announcementCopyButtons・episodePlotContrast・chatPanelsSync に残っている。
- 完了の知らせ（`notifyDone`）は右下でなくステータスバーに6秒だけ出る。待つときはステータスバーも見る（`support/workbenchDom.ts` の `statusBarTexts`）。
- 待ちで落とすときは、その時の様子を必ず失敗の文に添える：出ている知らせ・確認の窓・選ぶ画面・前に出ているタブ・探した名前・送った中身。文が薄いと、離れた機械で落ちたときに原因が読めないため。

**落ちたとき**

- **落ちたテストを「やり直せば通る」で済ませない。** 1回目で落ちたなら、写真と文を読んで原因を書く。
- **画面に出る字や対象の決め方を変えたら、同じ欄を見る試験を `grep` で全部拾って流す**（欄の id と、出る字の両方で引く）。新しく書いた試験だけでは足りない（2026-12-23、「相談の対象」の直しで22ファイルを流さず、作品の名前が消えたのを main へ入れたあとに見つけた）
- 全件の中でだけ落ちるものは、単独で3回走らせてから揺れと決める。ただし、動作の記録・画面・ファイルの中身が食い違う落ち方（「保存しました」と記録したのにファイルが元のまま、など）は、単独で何回通っても揺れとしない。数ミリ秒の重なりは回数では出ないので、重なりを止めて作れる統合テストで再現する（実例は `src/test/saveDuringWrite.ts`）。
- 落ちた件は、写真の横の `…actions.log`（作品の動作の記録の写し）も読む。一時フォルダーは片づけで消え、ほかには残らないため。
- **製品の不具合で落ちたら、テストは落ちたまま残し、直さずに報告する**（直すのは implementer。テストは再現テストとして使う）。

## 見張れないもの（作者の手に残す）

- 日本語入力の本物の変換（字は確定した形で入る。IME の未確定の字・変換キー・半角英数の切り替えは届かない）
- ほかのアプリとのキーの取り合い（Notion の Ctrl+Shift+K など）
- 見た目の良し悪し（並びや重なりは機械で測れるが、「読みやすいか」は作者）
- F5 の開発ホストそのもの
- AI を本当に呼ぶもの（MCP か `ai-bench` で測る）
- 拡張機能ホストの再起動をまたぐことは 1.138.0 では見張れない（［Restart Anyway］を押すと原稿のタブが閉じる）。1.141.0 なら見張れる——下の節

本物の IME の試し（test:realime）を流すとき：

- **試し1本ごとに rittoku-ime-dev の 試しの前後.ps1 の -Before／-After で挟む**（3946a12 以降。読んだ位置も下げる）。試しで選んだ候補が作者の学習（learning.jsonl）に入り、汚すため。作者の学習の行を消すのは作者に訊いてから。
- 候補は番目で決め打ちせず、フロントエンドの合図の lastCandidates で並びを読んでから選ぶ。
- フロントエンドの置き場（learning.jsonl・tsf.log）は、`%APPDATA%\rittoku-ime` があればそちら、無ければ `%APPDATA%\setsuna-ime`。
- キーを送る.ps1 の -TitleContains に窓を押させない。窓のまん中を本物のマウスで押し、カーソルが飛ぶため。押すのは -Click を付けたときだけ。

## 拡張機能ホストの再起動をまたぐ（1.141.0）

- 見本は `e2e/hostRestartDisconnect.test.ts`（つながりの切れたモーダル→再読み込み→打った字が入る／届かなかった字を［戻す］）
- 再起動の確かめの窓（Please confirm restart of extensions …）は出る。［Restart Anyway］を押して進み、押したあともタブが残ることを確かめる
- 再起動のキーは `ctrl+alt+shift+r`（使い捨ての keybindings.json）。原稿を後ろへ回すのは新しい無題のファイル（`ctrl+alt+shift+n`）で（キーボード ショートカットの画面は窓で開き、原稿が後ろに回らない）

## 実機確認リストへの反映

印の付け方（覆った項目・製品の不具合で落ちた項目）はスキル `field-check` の「画面の自動テストへ移す」の手順4が正。テストの名前は、何を見ているか分かるように付ける。

## 落ちたときの読み方

- **ほかの機械でだけ毎回落ちるときは、画面の高さを疑う。** ノートPC（1920×1200・150%）は書く面が低く、下の端の行を見せる正しい送りを「飛び」と数えていた（2026-12-23）。`scripts/manuscriptHarness.mjs` で高さと倍率を変えて測れば、番を待たずに分かる
- 試験のファイル読みが「読めなければ空」を返すなら、空を「変わった」と数えない（製品がファイルを入れ替える一瞬を読んでいた）

1. 失敗の文の「画面の写真: …」を開く（`Read` で絵が見られる）
2. `waitUntil` の文は「何を待って時間切れか」を名乗る。そこから押す前か後かを分ける
3. 作品の登録で落ちたら、「登録簿に入っていません」は製品の不具合（5.7.8 の再発）。それ以外は起動の遅れ
4. VS Code のバージョンを上げたあとにだけ落ちるなら、まず `workbenchDom.ts`（本体の DOM の名前が変わる。1.141.0 ではタブの名前から拡張子が `.label-suffix` へ分かれた）
5. ノートPCで `backupDropFromExplorer` の Shift ありが「外へ出る動きを終えた」のあと40秒の上限で落ちるのは既知（合成のマウスの動きが届かない、テストの道具の限界）。`NOVELAI_E2E_SLOW_DRAG` で飛ばす
6. 落ちがクリップボードを使うもの（告知のコピー・投稿キット・ヘルパーの束など）だけなら、先に Windows がロック画面（LogonUI）になっていないかを確かめる。ロック画面ではクリップボードの読み書きが失敗し、単独でも毎回落ちる
7. **落ちの原因は、確かめるまで決めつけない。** 「遅い機械のせい」と言う前に、その機械で一度でも通ったかを見る
8. テストに製品の `when` やキーを字で写さない。package.json から読む。製品の側に面や条件を足したら、字で写しているテストが残っていないかを grep する
9. `memoPanelFollowEpisode` の揺れは #113（493bf8e1）で直した。配布の検査でまた落ちたら、単独で3回流してから判断する
10. 遅い機械では速さの上限を越えて落ちる。倍率 `NOVELAI_E2E_SPEED_SCALE` は上の「走らせ方」
11. 「直す前の main で落ちる→直したあと通る」を1本のスクリプトで流すときは、直したあとのビルドに直しが入ったかを確かめてから流す（`npm run build` の終わりの番号と、`dist/extension.js` に新しい関数の名前があるか）。直したあとも直す前と同じ文で落ちたら、まずビルドを疑う
12. 「前から揺れている試験」でも、落ちた段と写真を毎回見る。揺れと記録されていた落ちが、製品の不具合だったことがあるため。疑ったら、待ちを外して1つの VS Code の中で40回ほどくり返すと割合で見分けられる
13. 新しい画面は、通っても写真を見る（`page.screenshot` を一時に入れて `Read`）。隠れ・字切れ・紛らわしいボタンは写真で見つかるため。ボタンの字切れは `scrollWidth > clientWidth` で見張れる
14. `treeRowLabels` は一覧だけでなく、右下の知らせと選ぶ窓の行も返す（知らせの行は `notification` を含む）。落ちたら、並んだ字をそのまま書き出してから原因を言う

## 本物の AivisSpeech で流す（`test/e2e/real/*.real.ts`。2026-11-12）

実機確認リスト 48・49・74・80（読み上げ10文以上・遅さの知らせ1回・長い話の MP3 書き出し・本物のライセンスで止まらない）を、本物のエンジンで確かめる。`test:e2e` の全件・`check`・CI・配布の検査には入らない（名前が `*.real.ts`、設定が `vitest.real.config.mts`）。本文は見本の話をテストの中で作る（作者の作品は読まない）。所要は CPU の機械で 48・74 が約4分半、49・80 が約32分。

- 先に AivisSpeech を起動しておく（127.0.0.1:10101）。`npm run test:e2e:real` が先にビルドする。
- `ELECTRON_RUN_AS_NODE` を外し、`NOVELAI_REAL_AIVIS=1` を付ける（無ければ飛ぶ）。控えの置き場は `NOVELAI_REAL_OUT`。
- 長いので機械を眠らせない。ノートPCは Modern Standby で本体が止まるため、流す PowerShell と同じ窓で先に指定する（呼んだスレッドの指定なので、別の窓では効かない。窓を閉じると外れる）：

```powershell
# Windows（PowerShell）
Add-Type -Namespace W -Name P -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
[W.P]::SetThreadExecutionState(0x80000003) | Out-Null   # 0x80000000 継続 + 0x1 眠らせない + 0x2 画面も消さない
Set-Location <リポジトリ>
$env:ELECTRON_RUN_AS_NODE = $null
$env:NOVELAI_REAL_AIVIS = "1"
$env:NOVELAI_REAL_OUT = "$HOME\novelai-real-out"
npm run test:e2e:real
```

```zsh
# Mac（zsh）：caffeinate が、流している間だけ眠りを止める
cd <リポジトリ>
unset ELECTRON_RUN_AS_NODE
export NOVELAI_REAL_AIVIS=1
export NOVELAI_REAL_OUT="$HOME/novelai-real-out"
caffeinate -dis npm run test:e2e:real
```

- VOICEVOX の門と件もある（`localRealEngines.real.ts`、共通の部品は `realSupport.ts`）。流すコマンドは上と同じで、環境変数を足すだけ（Mac は `export NOVELAI_REAL_VOICEVOX=1`、PowerShell は `$env:NOVELAI_REAL_VOICEVOX = "1"`）。
  - 門：`NOVELAI_REAL_AIVIS=1`（127.0.0.1:10101）・`NOVELAI_REAL_VOICEVOX=1`（127.0.0.1:50021）。混ぜる件は両方が要る。`NOVELAI_REAL_FAST_PC=1`（＋AIVIS）は速い PC でだけ付ける（遅い機械では落ちる）。
  - 件：26・28（混ぜた声。窓0回・VOICEVOX へ頼まれた・MP3 が 44100Hz・注意書きに両方）、99・113（VOICEVOX で2人を別の声にして読み・書き出す）、123（台詞の控えで感情を決め、感情ごとに頼んだスタイルの番号を記録）、104（速い PC で遅さの知らせが出ない）。111 は上の 49・80 の件が MP3 と注意書きを置き場へ写す。
- 置き場：`NOVELAI_REAL_OUT` の下の `v<版>_<日付>/` に、MP3・「クレジットと利用条件.txt」・「ライセンス/」・件ごとの `結果.json`・`聞くところ.md`（ファイルごとに「どの項目の何を聞くか」を1行）が並ぶ。作者へはセッションがこのフォルダーのファイルを送る。
- 走らせたあと `novelai-e2e-` を引数に含む `Code.exe` が残っていないことを確かめる（上の「守ること」）。控えの JSON には作者の話の題名が入ることがあるので、リポジトリへ入れない。

## 広報の動画

同じ土台で撮る（`npm run promo:record`。ffmpeg が要る。台本は `test/e2e/promo/*.promo.ts`）。押す絵は `clickWithCursor`——矢印が目標の上にあることを機械で確かめてから押す（`assertCursorOn`。外れたら撮影を失敗にする）。詳細は設計書 6.114。

## 画面の動きと押す間合い（2026-11-03）

- **テスト用 VS Code の画面の動きは止めてある。外さない**（`support/vscodeApp.ts` の settings.json に `"workbench.reduceMotion": "on"`）。既定の auto は Windows の「アニメーション効果」に従い、選ぶ画面の行が動いている最中に押すなどで落ちるため。
- 動きを止めると Playwright が人には無理な速さで押し、VS Code の仕掛けに当たる：
  - 通知の連打よけ：800ms に4つ目の通知は右下に出さず、通知センターへ入れるだけ（`NotificationsToasts.SPAM_PROTECTION`）。続けて通知のボタンを押すときは、その通知が 1 秒出たままなのを `holdsFor` で見届けてから押す（`announcementCopyButtons` の `pressNoticeButton`）
  - 品書きは開いて 100ms は押しても効かない（`runOnceToEnableMouseUp`）。押したあと品書きが閉じなければ1度だけ押し直す（`menuNoticeFollowUps`）。右クリックの品書きの部品（`support/sidebar.ts`）は Enter で選び直す形で、もとから避けている
- 全件が同じ形で落ちたら、先に古いバージョンで同じテストを回す。古いバージョンでも落ちれば機械の側。ワークツリー（`git worktree add --detach <道> <コミット>`、`npm ci`、`npm run build`）で組み、落ちたテストを1〜2本回す。`repositoryRoot` はテストのファイルの場所から決まるので、そのワークツリーの dist で走る。
- 「環境のせい」と書く前に、土台の作りを読む。前面の窓が Claude アプリのままでも、`keepOutOfTheWay` の作りどおりで正しい。落ちた瞬間の `document.activeElement`・`document.hasFocus()`・選ぶ画面の display を書き出し、`HTMLElement.prototype.focus` を包んで呼び元の stack を取ると、どこで焦点が動いたかが分かる。
- **小分けで全件を流すときの一覧は `git ls-files 'test/e2e/*.test.ts'` で作る**（下のフォルダーも入る）。`ls test/e2e/*.test.ts` は直下だけで、写真を撮る台 `look/` が抜ける。「全件」と報告する前に、流したファイルの数をこの一覧の数と照らす（2026-12-24、246 と 267 が合わずに訂正した）

## 「同期の15ファイル」の並び

［保存・同期］・編集者とのやり取りを触ったら、この組を先に流す（この PC で約10分）。**記憶から書かず、ここから写す**（2026-12-24、最後の1つを落として14ファイルで流した）。

```bash
SYNC=$(ls test/e2e/saveAndSync*.test.ts test/e2e/editorMode*.test.ts test/e2e/editorProposals*.test.ts test/e2e/editorDecisionsArrival.test.ts test/e2e/gitSyncMenuWording.test.ts test/e2e/librarySyncRecord.test.ts test/e2e/syncConfirmSpeed.test.ts test/e2e/outboxInboxReceiveFirst.test.ts)
npx vitest run --config vitest.e2e.config.mts $SYNC   # 15ファイル・29件
```
