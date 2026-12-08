import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  INTERNAL_WORDS,
  internalWordsIn,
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
    メニューの道の札（{{道:…}}・{{手順:…}}）が、作者・編集者 × 手元・ブラウザ版の4通りで埋まるか。
    **作者モードの手元の VS Code では、全部埋まる**ことを求める（ボットと同じ条件で、ボットの試験も
    同じことを見ている）。ほかの3通りで埋まらない項は相談で渡さないだけなので、件数を固定して見張る
    （増えたら、どの項が黙って落ちるようになったかを見る）
  */
  test.each([
    ["author", true, 0],
    ["editor", true, 0],
    // ブラウザ版で出ない操作（git・Ollama・編集者連携など）を名指す項は、埋まらずに渡さない側へ倒れる
    // （2026-12-08 の写しで 125項のうち 9項。ブラウザ版の相談では、その操作がそもそも使えない）。
    // 上限は1割。超えたら、札の名前が製品とずれて黙って落ちていないかを見る
    ["author", false, Math.ceil(HELP_FAQ.length / 10)],
    ["editor", false, Math.ceil(HELP_FAQ.length / 10)],
  ] as const)("札が埋まる（%s・プロセス %s）", (mode, runtime, limit) => {
    const items = HELP_FAQ.filter((item) => expandHelpTags(item.body, mode, runtime).unresolved.length > 0);
    if (limit === 0) {
      expect(items.map((item) => item.title)).toEqual([]);
    } else {
      expect(items.length).toBeLessThanOrEqual(limit);
    }
  });
});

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
