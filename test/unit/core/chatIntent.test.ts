import { describe, expect, test } from "vitest";
import { detectRunIntent, isExplicitRunRequest } from "../../../src/core/chatIntent";

/**
 * 実機のログで見つかった不具合の再現（2026-08-15）。
 *
 * プロンプトで「作業を頼まれたら run に機能名を入れよ」と指示しても、
 * 8Bのモデルは**会話の中で作業を終わらせようとして run を落とす**。
 * 2回続けて確認したので、コード側で見分けることにした。
 */
describe("実機で run が落ちた質問", () => {
  test("「すべての作品の設定を抽出してください」", () => {
    expect(detectRunIntent("すべての作品の設定を抽出してください")).toBe(
      "extractSettings"
    );
  });

  test("「設定を抽出して統合してください」", () => {
    // 「統合」も含むが、頼まれている最初の一手は抽出
    expect(detectRunIntent("設定を抽出して統合してください")).toBe(
      "extractSettings"
    );
  });
});

describe("この話だけの抽出（設計書6.17.2。作者の答え 2026-12-24）", () => {
  test.each([
    "この話の設定を抽出してください",
    "この話だけ抽出して",
    "この話の設定資料を洗い出して",
  ])("「%s」は、作品全体でなくこの話だけ", (question) => {
    expect(detectRunIntent(question)).toBe("extractThisEpisode");
  });

  test("「この話」と言われなければ、今までどおり作品全体", () => {
    expect(detectRunIntent("設定を抽出してください")).toBe("extractSettings");
    expect(detectRunIntent("全話の設定を抽出してください")).toBe("extractSettings");
  });

  test("種別を言われたら、種別のほうを勧める（この話だけの種別ごとは無い）", () => {
    expect(detectRunIntent("この話の登場人物を抽出して")).toBe("extractCharacters");
  });
});

describe("種別を絞った頼み方", () => {
  test("人物だけなら人物の抽出を勧める", () => {
    // まとめて抽出すると、要らない待ち時間と料金がかかる
    expect(detectRunIntent("登場人物を抽出してください")).toBe(
      "extractCharacters"
    );
  });

  test("場所・能力・組織・世界観も見分ける", () => {
    expect(detectRunIntent("場所を抽出して")).toBe("extractLocations");
    expect(detectRunIntent("スキルを抽出して")).toBe("extractAbilities");
    expect(detectRunIntent("組織を抽出して")).toBe("extractOrganizations");
    expect(detectRunIntent("世界観を抽出して")).toBe("extractWorld");
  });
});

describe("そのほかの作業", () => {
  test.each([
    ["各話あらすじを作ってください", "generateSynopses"],
    ["作品紹介文を作って", "generateWorkBlurb"],
    ["キャッチコピーを考えて", "generateCatchphrases"],
    ["本文からプロットを起こして", "generatePlot"],
    ["誤字脱字を調べてください", "checkTypos"],
    ["表記ゆれを検知して", "checkNotation"],
    ["重複をまとめて", "unifyCharacters"],
    ["設定資料集を出力して", "generateSettingsDocs"],
  ])("「%s」→ %s", (question, expected) => {
    expect(detectRunIntent(question)).toBe(expected);
  });
});

describe("出してはいけない場面", () => {
  test("使い方を聞かれているときは出さない", () => {
    // 説明で答えるのが正しい。処理が始まりそうに見えては困る
    expect(detectRunIntent("抽出ってどうやるの？")).toBeUndefined();
    expect(detectRunIntent("設定の抽出方法を教えて")).toBeUndefined();
    expect(detectRunIntent("誤字脱字を調べる機能はありますか")).toBeUndefined();
  });

  test("依頼の形になっていなければ出さない", () => {
    expect(detectRunIntent("この作品の設定は複雑ですね")).toBeUndefined();
    expect(detectRunIntent("抽出")).toBeUndefined();
  });

  test("関係のない相談では出さない", () => {
    // 迷ったら出さない。関係のないボタンは、押していいのか作者が迷う
    expect(detectRunIntent("この場面をもっと短くしてほしい")).toBeUndefined();
    expect(detectRunIntent("主人公の動機を一緒に考えて")).toBeUndefined();
  });

  test("空でも壊れない", () => {
    expect(detectRunIntent("")).toBeUndefined();
    expect(detectRunIntent("   ")).toBeUndefined();
  });
});

/**
 * 応募先の提案（設計書6.3.6.5）。**詳細メニューに無い隠し機能**で、相談からの
 * 入口がここ（作者の裁定、2026-09-23：「応募先を提案して」）。
 */
describe("応募先の提案", () => {
  test("「応募先を提案して」「公募を選んでください」でボタンを出す", () => {
    expect(detectRunIntent("応募先を提案して")).toBe("suggestContests");
    expect(detectRunIntent("この作品に合う公募を選んでください")).toBe("suggestContests");
    expect(detectRunIntent("出せそうなコンテストを探してほしい")).toBe("suggestContests");
  });

  test("使い方を聞いているだけ・話題にしているだけなら出さない", () => {
    expect(detectRunIntent("応募先の提案ってどうやるの？")).toBeUndefined();
    expect(detectRunIntent("公募に出すか迷っています")).toBeUndefined();
  });
});

describe("押すのは作者", () => {
  test("見分けても、返すのは機能の種別だけ", () => {
    // 規則で見分けただけでは実行しない。ボタンを出すところまで（今すぐ動かすのは
    // AIの印と作者の頼みの形がそろったときだけ。作者の判断、2026-10-31）
    const kind = detectRunIntent("設定を抽出してください");

    expect(typeof kind).toBe("string");
  });
});

/**
 * 今すぐ動かしてよい頼みの形か（作者の判断、2026-10-31）。
 *
 * AIが「今すぐ動かす」の印を立てても、作者の言葉が頼みの形でなければ動かさない。
 * **迷ったら動かさない**——ボタンは出ているので、作者は1手で動かせる。
 */
describe("isExplicitRunRequest", () => {
  test.each([
    "資料抽出を実行して",
    "誤字脱字を走らせて",
    "誤字脱字を走らせてください",
    "設定資料をまとめて抽出してほしい",
    "お願いします",
    "はい、お願い",
    // 頼みの定型に「？」が付いた文（作者の判断 2026-11-01「『〜てくれる？』は動かす」）
    "抽出してくれる？",
    "表記ゆれを検知してくれますか？",
    "誤字脱字を走らせてくれない？",
    "設定資料を抽出してもらえる？",
    "設定資料を抽出してもらえますか？",
    "あらすじを作っていただけますか？",
    "人物を抽出してもらえませんか?",
  ])("頼み：%s", (question) => {
    expect(isExplicitRunRequest(question)).toBe(true);
  });

  test.each([
    "どうすればいい？",
    "抽出ってできる？",
    "抽出の使い方を教えて",
    "誤字脱字の検知はありますか",
    "設定資料を抽出したほうがいいですか？",
    // 能力や方法を訊く文は、「？」の付いた頼みの定型が入っていても動かさない
    "表記ゆれってどうやるの？",
    "抽出できますか？",
    "表記ゆれの検知ってできる？",
    "使い方を教えてくれる？",
    "どうやって抽出してくれるの？",
    "抽出してくれるの？",
    "誤字が多い気がする",
    "",
  ])("頼みではない：%s", (question) => {
    expect(isExplicitRunRequest(question)).toBe(false);
  });
});
