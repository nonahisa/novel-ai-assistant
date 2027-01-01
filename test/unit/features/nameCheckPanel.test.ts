import { describe, expect, test } from "vitest";
import { buildNameEntries } from "../../../src/features/nameCheck";
import {
  describeRenameRecordsResult,
  pendingRenameKey,
  type PendingRename,
  type RenameRecordsResult,
} from "../../../src/features/nameRename";
import { buildNameCheckPanelHtml } from "../../../src/views/nameCheckPanelHtml";
import { findNameCollisions } from "../../../src/core/nameCollision";

const HTML = buildNameCheckPanelHtml("test-nonce", "vscode-webview:");

function record(id: string, name: string) {
  return { id, name, reading: null, aliases: [] as string[] };
}

describe("画面へ渡す名前の一覧", () => {
  test("種別ごとに正しい印を付ける", () => {
    const entries = buildNameEntries({
      characters: [{ id: "c1", name: "アリア", reading: "ありあ", aliases: [] }],
      abilities: [record("ab1", "アリサの剣")],
      locations: [record("lo1", "アリサ")],
      organizations: [record("or1", "アリサ団")],
    });
    expect(entries.map((entry) => entry.kind)).toEqual([
      "character",
      "ability",
      "location",
      "organization",
    ]);
  });

  test("名前の空いたレコードは渡さない", () => {
    // AIの抽出が名前「null」の組織を作った実績がある
    const entries = buildNameEntries({
      characters: [],
      abilities: [],
      locations: [record("lo1", "  ")],
      organizations: [],
    });
    expect(entries).toHaveLength(0);
  });

  test("人物以外も衝突の相手になる", () => {
    // 地名と人名が同じ響きなら、読者はやはり取り違える
    const entries = buildNameEntries({
      characters: [{ id: "c1", name: "アリア", reading: null, aliases: [] }],
      abilities: [],
      locations: [record("lo1", "アリサ")],
      organizations: [],
    });
    const result = findNameCollisions(entries);
    expect(result.collisions).toHaveLength(1);
    // 人物以外が相手なので1段弱い
    expect(result.collisions[0].strength).toBe("weak");
  });
});

describe("待っている付け替え", () => {
  test("鍵は作品ごとに分ける", () => {
    // 書庫では複数の作品を並行して直す
    expect(pendingRenameKey("work-1")).not.toBe(pendingRenameKey("work-2"));
    expect(pendingRenameKey("work-1")).toContain("work-1");
  });
});

describe("資料へ反映した結果の伝え方", () => {
  const pending: PendingRename = {
    characterId: "char_001",
    oldName: "マルキオ",
    newName: "レオン",
    newReading: "れおん",
    mapping: [],
    createdAt: "2026-08-29T00:00:00.000Z",
  };
  const empty: RenameRecordsResult = {
    characterUpdated: false,
    settingsUpdated: 0,
    plotUpdated: false,
    synopsisDocUpdated: false,
    chapterSynopsesUpdated: 0,
    foreshadowsUpdated: 0,
    failures: [],
    kept: 0,
  };

  test("直したところを並べる", () => {
    const text = describeRenameRecordsResult(pending, {
      ...empty,
      characterUpdated: true,
      settingsUpdated: 2,
      plotUpdated: true,
      foreshadowsUpdated: 1,
    });
    expect(text).toContain("マルキオ");
    expect(text).toContain("レオン");
    expect(text).toContain("他の資料 2件");
    expect(text).toContain("プロット");
    expect(text).toContain("伏線 1件");
  });

  test("0件のときこそ理由を出す", () => {
    // パネルが空のままだと、作者は壊れていると受け取る
    const text = describeRenameRecordsResult(pending, empty);
    expect(text).toContain("直すところがありませんでした");
  });

  test("わざと残した所があれば言い、「旧い名前は残っていません」と言い切らない", () => {
    expect(describeRenameRecordsResult(pending, { ...empty, kept: 3 })).toBe(
      "直すところがありませんでした。前の回に直した3件はそのままです。"
    );
    const particle: PendingRename = {
      ...pending,
      oldName: "ゆき",
      newName: "ゆきの",
      mapping: [{ from: "ゆき", to: "ゆきの", kind: "full", enabled: true }],
    };
    expect(describeRenameRecordsResult(particle, { ...empty, plotUpdated: true })).toBe(
      "資料を直しました：プロット。「ゆきの」と書いてあった所は、新しい名前とみなして変えていません" +
        "（「ゆき」に「の」が付いた所があれば、手で直してください）。"
    );
  });

  test("直せなかったものを黙って飲み込まない", () => {
    const text = describeRenameRecordsResult(pending, {
      ...empty,
      characterUpdated: true,
      failures: ["伏線の記録：書き込めませんでした"],
    });
    // 済んでいないことを先に、直した分はあとに
    expect(text).toBe(
      "名前の変更が完了していない資料が1件あります：伏線の記録：書き込めませんでした。" +
        "直した分：人物「マルキオ」を「レオン」にしました。"
    );
  });
});

describe("点検画面のHTML", () => {
  test("CSPとnonceが入っている", () => {
    expect(HTML).toContain("Content-Security-Policy");
    expect(HTML).toContain("script-src 'nonce-test-nonce'");
    expect(HTML).toContain("default-src 'none'");
  });

  test("外部のライブラリを読み込まない", () => {
    // WebViewは既定で外部への通信を禁じている。同梱してCSPを緩めない
    expect(HTML).not.toContain("http://");
    expect(HTML).not.toContain("https://");
  });

  test("WebViewのスクリプトにバッククォートを書かない", () => {
    // HTML全体がテンプレート文字列なので、中に置くと組み立てが壊れる
    const script = HTML.slice(HTML.indexOf("<script"), HTML.indexOf("</script>"));
    expect(script).not.toContain("`");
  });

  test("押せる3つの口がある", () => {
    expect(HTML).toContain("data-suggest");
    expect(HTML).toContain("data-rename");
    expect(HTML).toContain("data-places");
  });

  test("AIを使う操作にだけ印を出す", () => {
    // 判定はAIを使わない。押す前に見分けられないと、料金の話が伝わらない
    expect(HTML).toContain("候補を出す（AI）");
    expect(HTML).toContain("「候補を出す（AI）」だけがAIを使います");
  });

  test("読みが無い名前は、見ていないと断る", () => {
    // もとは「読みが無いため確認していない名前」の1行だけを見ていた。この字は
    // 見出し（136行の<h2>。常に描かれる静的なHTML）にも入っているので、
    // 数える処理（renderUnreadable。0件とN件を出し分ける側）を消しても、
    // 見出しが残っている限り通ってしまう形だった。
    // script の中で、0件のときとN件のときの両方の文言を確かめる。
    const script = HTML.slice(HTML.indexOf("<script"), HTML.indexOf("</script>"));
    expect(script).toContain("読みが無いため確認していない名前（0件）");
    expect(script).toContain(
      "読みが無いため確認していない名前（' + list.length + '件）"
    );
  });

  test("落とした候補も出す", () => {
    // 黙って減らすと、10件頼んだのに6件しか出ないのが不具合に見える
    expect(HTML).toContain("落としました");
  });

  test("何も書き換わらないことを画面に書く", () => {
    // もとは「更新」の1行だけを見ていた。「更新」は3か所にあり、うち
    // ［更新］ボタンのラベル（本題と無関係）だけが残っても通ってしまう形
    // だった。本題の説明文そのもの（読みを入れたあと、いつから点検対象に
    // なるか）を見る。
    expect(HTML).toContain(
      "設定資料パネルで読みを入れると、次の更新から点検の対象になります。"
    );
  });

  /**
   * **出したものは、見える所へ運ぶ**（作者の実機報告、2026-09-06）。
   *
   * 「登場箇所」を開いたまま「候補を出す（AI）」を押すと、候補は
   * 登場箇所の一覧の**下**に付く。10件並んだ下では画面に現れず、
   * 80秒待って何も起きないように見える（実機確認でも一度
   * 「候補が出ない不具合」と読み違えた）。
   */
  test("候補の枠に、飛び先の名前を付けている", () => {
    expect(HTML).toContain("id=\"candidates-'");
  });

  test("候補が返ったら、その位置へ画面を送る", () => {
    expect(HTML).toContain("function focusCandidates(id)");
    expect(HTML).toContain("target.scrollIntoView({ block: 'center' })");
    expect(HTML).toContain("focusCandidates(message.data.characterId);");
  });

  test("考えている間も、その位置を見せる", () => {
    // 待ちの表示が画面外だと、押しても何も起きないように見える
    expect(HTML).toContain("focusCandidates(message.id);");
  });
});
