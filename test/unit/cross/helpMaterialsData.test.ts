import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  INTERNAL_WORDS,
  internalWordsIn,
  macKeyGapsIn,
  parseChangelogFeatures,
  parseFaq,
  renderChangelogFeaturesModule,
} from "../../../scripts/helpMaterialsLib.mjs";
import { HELP_FAQ } from "../../../src/core/data/helpFaq";
import { CHANGELOG_FEATURES } from "../../../src/core/data/changelogFeatures";
import { expandHelpTags } from "../../../src/core/helpMaterials";

/**
 * 「AIに相談」へ渡すよくある質問・新しくできることの写し（設計書6.27.9）を見張る。
 *
 * - 写しに注釈・内輪の呼び名が残っていない（相談の答えにそのまま出る）
 * - 写しの中のメニューの道の札が、製品の画面の道で全部埋まる（埋まらない項は相談で渡さない側に
 *   倒すが、黙って減らないようにここで止める）
 * - 新しくできることの写しが CHANGELOG とずれていない（ずれたら `node scripts/syncChangelogFeatures.mjs`）
 *
 * よくある質問の本家はボットのリポジトリにあり、CI からは読めない。写しが本家とずれていないかは
 * 見られないので、写すとき（`scripts/syncHelpFaq.mjs`）に作り直す。
 */

const FAQ_TEXT = HELP_FAQ.map((item) => `${item.title}\n${item.body}`).join("\n");
const FEATURE_TEXT = CHANGELOG_FEATURES.flatMap((entry) => entry.items).join("\n");

describe("写しの中身", () => {
  test("よくある質問の項がある", () => {
    expect(HELP_FAQ.length).toBeGreaterThan(0);
    for (const item of HELP_FAQ) {
      expect(item.title.trim()).not.toBe("");
      expect(item.body.trim()).not.toBe("");
    }
  });

  test("新しくできることの項がある", () => {
    expect(CHANGELOG_FEATURES.flatMap((entry) => entry.items).length).toBeGreaterThan(0);
  });

  test("注釈が残っていない", () => {
    expect(FAQ_TEXT).not.toContain("<!--");
    expect(FAQ_TEXT).not.toContain("-->");
  });

  test("内輪の呼び名・Discord だけの話が残っていない", () => {
    const offenders = [
      ...HELP_FAQ.filter((item) => internalWordsIn(`${item.title}\n${item.body}`).length > 0).map(
        (item) => item.title
      ),
      ...CHANGELOG_FEATURES.flatMap((entry) => entry.items).filter(
        (item) => internalWordsIn(item).length > 0
      ),
    ];
    expect(offenders).toEqual([]);
    // 語の一覧そのものが空になっていない（一覧を消すと、この試験は何も見なくなる）
    expect(INTERNAL_WORDS).toContain("母艦");
    expect(INTERNAL_WORDS).toContain("Discord");
    expect(FEATURE_TEXT).not.toContain("母艦");
  });

  /*
    メニューの道の札（{{道:…}}・{{手順:…}}）は、いまのモードの道でだけ埋める（もう一方のモードの道へ
    引き直さない）。埋まらない項は相談で渡さない。作者・編集者 × 手元・ブラウザ版の4通りで、
    **渡さない項の見出しを並べて見張る**——写しを作り直して増減したら、どの項が黙って落ちるように
    なったか（札の名前が製品とずれたのか、そのモードに無い操作なのか）をここで見る。
    札の名前が製品とずれていないことは、全部の項がどれか1通りで埋まることで見る
  */
  const unresolvedTitles = (mode: "author" | "editor", runtime: boolean): string[] =>
    HELP_FAQ.filter((item) => expandHelpTags(item.body, mode, runtime).unresolved.length > 0).map(
      (item) => item.title.slice(0, 24)
    );

  test("どの項も、どれか1通りでは札が全部埋まる（札の名前が製品とずれていない）", () => {
    const never = HELP_FAQ.filter((item) =>
      (["author", "editor"] as const).every(
        (mode) => expandHelpTags(item.body, mode, true).unresolved.length > 0
      )
    ).map((item) => item.title);
    expect(never).toEqual([]);
  });

  test("渡さない項（モードごと）", () => {
    expect({
      "作者・手元": unresolvedTitles("author", true),
      "編集者・手元": unresolvedTitles("editor", true),
      "作者・ブラウザ版": unresolvedTitles("author", false),
      "編集者・ブラウザ版": unresolvedTitles("editor", false),
    }).toEqual(EXPECTED_UNRESOLVED);
  });
});

/**
 * 2026-12-26 の写し（205項）で、札が埋まらずに渡さない項の見出し（頭24字）。
 * - 作者モード：編集者の画面の道（{{道:編集者:…}}・編集者の手順書き）を書く項
 * - 編集者モード：作者の画面にしか無い操作・作者の手順書きを書く項
 * - ブラウザ版：git・Ollama・編集者連携など、ブラウザ版のメニューに無い操作を書く項
 * 写しを作り直して変わったら、落ちる項を確かめてからここを直す
 */
const EXPECTED_UNRESOLVED: Record<string, string[]> = {
  "作者・手元": [],
  "編集者・手元": [
    "AI の設定はどこでしますか？",
    "すでに書いてある原稿を使えますか？",
    "メモの印を `//` 以外にできますか？",
    "人物相関図や年表を、一部の話（第3〜8話など）だ",
    "設定資料を、一部の話の分だけ書き出せますか？",
    "メニューの「AI不要」の印が見当たりません",
    "「AIに相談」と「AIに相談（大きく開く）」は、",
    "Shift_JIS の原稿で、保存したら「〜」な",
    "Claude Code とつなぐ（MCP 接続）",
    "作品を編集者へ渡すには、どうすればいいですか？",
    "編集者へ渡そうとしたら「まだ編集者へ送っていませ",
    "編集者から届いた提案は、どこで見ますか？",
    "編集者との連携をやめるには、どうすればいいですか",
    "締切を登録して、段取りを立てたい",
    "「ほかの機械の作品」に、別の機械の作品が出てきま",
    "GitHub ではなく Google ドライブで",
    "別のパソコンで動かしている Ollama・LM ",
    "原稿エディターの［校正］を押すと、作品全体を校正",
    "原稿エディターの「この話を校正」を押したら、「校",
    "送り先を決めるとき、「既にあるリポジトリを指定す",
    "セットアップの一覧で、GitHub CLI（gh",
    "「〜に使う AI に届きません。」「〜に使う A",
    "Gemini のモデルの一覧に、読み上げ（TTS",
    "「計る」と「測る」のような、同じ読みで字の違う漢",
    "矛盾検知は、場所の位置関係（「港の北」「港から徒",
    "ネオページに全話をまとめて出したいです（一括イン",
    "校正一括実行で、ある機能の AI の鍵（API ",
    "支援機能全工程実行で、鍵が使えない段はどうなりま",
    "校正のまとめ実行が途中で止まりました（残高・回数",
    "矛盾検知で、わざと食い違わせた所を出さないように",
    "原稿を note に貼り込めますか（ヘルパー）",
    "手元の AI に Strata を使えますか",
    "まちがって話を削除しました。元に戻せますか",
    "公募の規定の字数と行数（40字×40行など）で印",
    "Dropbox や OneDrive、iClou",
    "投稿したあとに直した話を、ヘルパーで入れ直せます",
    "毎回ヘルパーへ渡す形でコピーを選ぶのを省けますか",
    "校正一括実行を前回と同じ内容で始められますか",
    "矛盾検知が年齢の食い違いを見逃しました",
    "復元が途中で止まりました",
    "開いている話だけから設定資料を抽出できますか",
    "一括抽出の読み方の違いは何ですか",
    "復元（過去の版）や場面の札が見つかりません",
  ],
  "作者・ブラウザ版": [
    "Claude Code とつなぐ（MCP 接続）",
    "作品を編集者へ渡すには、どうすればいいですか？",
    "編集者へ渡そうとしたら「まだ編集者へ送っていませ",
    "編集者として参加するには、どうすればいいですか？",
    "編集者との連携をやめるには、どうすればいいですか",
    "「ほかの機械の作品」に、別の機械の作品が出てきま",
    "GitHub ではなく Google ドライブで",
    "別のパソコンで動かしている Ollama・LM ",
    "送り先を決めるとき、「既にあるリポジトリを指定す",
    "セットアップの一覧で、GitHub CLI（gh",
    "まちがって話を削除しました。元に戻せますか",
    "公募の規定の字数と行数（40字×40行など）で印",
    "Dropbox や OneDrive、iClou",
    "復元が途中で止まりました",
    "復元（過去の版）や場面の札が見つかりません",
  ],
  "編集者・ブラウザ版": [
    "AI の設定はどこでしますか？",
    "すでに書いてある原稿を使えますか？",
    "メモの印を `//` 以外にできますか？",
    "人物相関図や年表を、一部の話（第3〜8話など）だ",
    "設定資料を、一部の話の分だけ書き出せますか？",
    "メニューの「AI不要」の印が見当たりません",
    "「AIに相談」と「AIに相談（大きく開く）」は、",
    "Shift_JIS の原稿で、保存したら「〜」な",
    "Claude Code とつなぐ（MCP 接続）",
    "作品を編集者へ渡すには、どうすればいいですか？",
    "編集者へ渡そうとしたら「まだ編集者へ送っていませ",
    "編集者から届いた提案は、どこで見ますか？",
    "編集者との連携をやめるには、どうすればいいですか",
    "締切を登録して、段取りを立てたい",
    "「ほかの機械の作品」に、別の機械の作品が出てきま",
    "GitHub ではなく Google ドライブで",
    "別のパソコンで動かしている Ollama・LM ",
    "原稿エディターの［校正］を押すと、作品全体を校正",
    "原稿エディターの「この話を校正」を押したら、「校",
    "送り先を決めるとき、「既にあるリポジトリを指定す",
    "セットアップの一覧で、GitHub CLI（gh",
    "「〜に使う AI に届きません。」「〜に使う A",
    "Gemini のモデルの一覧に、読み上げ（TTS",
    "「計る」と「測る」のような、同じ読みで字の違う漢",
    "矛盾検知は、場所の位置関係（「港の北」「港から徒",
    "ネオページに全話をまとめて出したいです（一括イン",
    "校正一括実行で、ある機能の AI の鍵（API ",
    "支援機能全工程実行で、鍵が使えない段はどうなりま",
    "校正のまとめ実行が途中で止まりました（残高・回数",
    "矛盾検知で、わざと食い違わせた所を出さないように",
    "原稿を note に貼り込めますか（ヘルパー）",
    "手元の AI に Strata を使えますか",
    "まちがって話を削除しました。元に戻せますか",
    "公募の規定の字数と行数（40字×40行など）で印",
    "Dropbox や OneDrive、iClou",
    "投稿したあとに直した話を、ヘルパーで入れ直せます",
    "毎回ヘルパーへ渡す形でコピーを選ぶのを省けますか",
    "校正一括実行を前回と同じ内容で始められますか",
    "矛盾検知が年齢の食い違いを見逃しました",
    "復元が途中で止まりました",
    "開いている話だけから設定資料を抽出できますか",
    "一括抽出の読み方の違いは何ですか",
    "復元（過去の版）や場面の札が見つかりません",
  ],
};

describe("新しくできることの写しが CHANGELOG とずれていない", () => {
  test("写しのファイルが、CHANGELOG から作り直したものと同じ", () => {
    const changelog = readFileSync("CHANGELOG.md", "utf8");
    const expected = renderChangelogFeaturesModule(parseChangelogFeatures(changelog));
    const actual = readFileSync("src/core/data/changelogFeatures.ts", "utf8").replace(/\r\n/g, "\n");
    // 落ちたら：node scripts/syncChangelogFeatures.mjs を走らせてから入れる
    expect(actual).toBe(expected);
  });
});

describe("写しの台本の読み方", () => {
  test("見出しより前と注釈を落とし、内輪の語を含む項を項ごと落とす", () => {
    const { items, dropped } = parseFaq(
      [
        "# よくある質問",
        "",
        "書き方の決まり（落とす）",
        "",
        "## 縦書きで書けますか？",
        "",
        "<!-- 元：README -->",
        "",
        "書けます。{{道:原稿エディターで開く}} から開きます。",
        "",
        "## MCP サーバーとは何ですか？",
        "",
        "統合小説執筆環境の MCP サーバーは、手元の道具です。",
        "",
        "## 質問はどこへ？",
        "",
        "Discord のサーバーで受け付けています。",
        "",
      ].join("\n")
    );
    expect(items.map((item) => item.title)).toEqual(["縦書きで書けますか？", "MCP サーバーとは何ですか？"]);
    expect(items[0].body).toBe("書けます。{{道:原稿エディターで開く}} から開きます。");
    expect(dropped.map((item) => item.title)).toEqual(["質問はどこへ？"]);
  });

  test("内輪の語は大文字小文字を分けず、前の IME の呼び名と Mac のキーの抜けも落とす", () => {
    expect(internalWordsIn("discord で訊いてください")).toEqual(["Discord"]);
    expect(internalWordsIn("bot が答えます")).toEqual(["BOT"]);
    expect(internalWordsIn("旧 六徳 IME")).toEqual(["六徳"]);
    expect(macKeyGapsIn("Ctrl+V で貼ります")).toEqual(["Ctrl に Cmd が添えていない"]);
    expect(macKeyGapsIn("Ctrl+V（Mac は Cmd+V）で貼ります")).toEqual([]);
    expect(macKeyGapsIn("Alt+1 で替えます")).toEqual(["Alt に Option が添えていない"]);
  });

  test("CHANGELOG は「新しくできること」の下の2字下げの項だけを採る", () => {
    const entries = parseChangelogFeatures(
      [
        "# Change Log",
        "",
        "## 1.10.0 - 2026-12-06",
        "",
        "- 新しくできること",
        "  - 語り手の印を付けられます",
        "    - 出典の添え書き（採らない）",
        "- 直したこと",
        "  - ダッシュを直しました（採らない）",
        "",
        "## 1.9.0 - 2026-12-06",
        "",
        "- 直したこと",
        "  - 採らない",
        "",
      ].join("\n")
    );
    expect(entries).toEqual([{ version: "1.10.0", items: ["語り手の印を付けられます"] }]);
  });
});
