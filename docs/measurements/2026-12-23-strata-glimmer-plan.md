# Strata で Muse-Glimmer 1.5 30B と Qwen4-35B-A3B を比べる準備（2026-12-23）

作者の頼み（2026-12-23）。小説の用途に使えるかを見る。**まだ測っていない。Glimmer も落としていない**（落とす前に、作者に選択肢で訊く）。

## 1. 動かす条件

| | |
|---|---|
| Strata | 0.2.36 → **0.2.40** に上げた（12-23 18時すぎ。配布元の SHA-256 と一致したものを入れた）。Glimmer は 0.2.38 から対応 |
| 更新のあとの Qwen4 | 誤字脱字の台で **6/12・誤検出0・直し方が違う1・24.0秒**。12-18 の 0.2.33 は 6/12・0・1・18.5秒 で、当たりは同じ。時間は1回ずつなので、遅くなったとは言えない |
| 機械 | RTX 4060 Ti 8GB・ドライバー 610.88・メモリー 31GB・空き 1.2TB |
| Glimmer の重み | ISTA-DASLab の GSQ-RCO **IQ2_XS＝10.23GiB（10,989,277,440 バイト）**。いちばん小さいもの。画像用の部品（1.91GiB）なども一緒に落ちることがある |

**8GB で快適に動く見込みは薄い。** 配布元は「11GB〜32GB の GPU 向け」と書き、載っている速さの表も 11GB（RTX 2080 Ti、28 tok/s）からで、8GB の例は無い。載る量を決めるコード（`terminal/strata_control/glimmer_fit.py`）を読むと、足りない分は CPU とメモリーへ回す作りなので、起動はする見込み。速さは測らないと分からない。

## 2. 問題と採点

どれも今ある台。採点は `scripts/measureScoring.mjs`（製品の検算を通した数）。当たりと誤検出の両方を見る。

| 見るもの | 台 | Strata で撃てるか |
|---|---|---|
| 誤字脱字（12） | `seeded/typo` | 撃てる（今日確かめた） |
| 設定資料の抽出（16） | 12-18 と同じ台 | 撃てる（12-18 に撃った） |
| 憑依・入れ替わり・多重人格で、同じ体の別人を分けられるか | `seeded/contradiction-identity`（`factContradiction`） | 同じ道なので撃てる見込み。未確認 |
| 矛盾検知の対 | `seeded/contradiction-pairs` | **今の台本では撃てない**。`measureContradictionPairs.mjs` は Ollama の口だけを呼び、`--runner` を渡さない。台本の手直しが先 |
| 日本語の続きの文章 | 台が無い | 出だしを3つほど用意し、名前を伏せて作者に選んでもらう形がよい（採点はコードでできない） |

比べる相手は gemma4:26b。同じ日に同じ条件で撃つ。

## 3. 測る項目

読み込みの時間・毎秒のトークン（`%LOCALAPPDATA%\Strata\runtime\app-1.server.log`）・GPU（`nvidia-smi`）とメモリー・当たり・誤検出・かかった時間。

## 4. 手順と消し方

1. ロック `%TEMP%\novelai-ollama.lock` を取り、下りるのを見るまで持つ（スキル `ai-bench`）
2. 先に**誤字脱字の台だけ**を Glimmer で撃つ。毎秒のトークンが低く、1つの台に何分もかかるなら、そこで止めて作者に知らせる
3. 考える部分を切って撃つ。`measure.mjs` にその指定は無いので、頼みに `chat_template_kwargs: {"enable_thinking": false}` を足す小さな中継を間に置いた（`--runner sakura --endpoint http://127.0.0.1:<中継>/v1/chat/completions`、鍵の環境変数はダミー）。Glimmer でも同じ指定で切れるかは未確認
4. 消すときは、Strata のアプリでそのモデルを消す。重みの置き場は `Documents\Strata\models`

Strata の元の設定の控えは `Documents\Strata-控え-0.2.36-20261223`。
