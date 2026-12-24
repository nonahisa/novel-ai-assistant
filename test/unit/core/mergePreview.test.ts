import { describe, expect, test } from "vitest";
import {
  canFoldAutomatically,
  describeMergePreview,
  isAppendOnlyPath,
  isAutoWrittenPath,
  mergeTreeArgs,
  parseMergeTree,
} from "../../../src/core/mergePreview";
import {
  authoredConflictCount,
  classifyConflicts,
} from "../../../src/core/divergenceScan";
import {
  containsConflictMarkers,
  describeGuardFailure,
  guardResult,
  unexpectedChanges,
} from "../../../src/core/mergeGuard";

/**
 * 分岐したときに畳めるか（設計書5.5.16）。
 *
 * 作者の置き場で実際に起きた分岐では、**重なった6件のうち5件は中身まで同じ**で、
 * 衝突したのは自動生成の1件だけだった。**名前の重なりで判定していたら、
 * 畳める分岐が行き止まりになっていた。**
 */

/** Windowsの区切り。エスケープを重ねると読みにくいので符号で書く */
const BS = String.fromCharCode(92);

/** gitの出力の形。1件目はツリー、そのあと空欄まで衝突したファイル */
function output(tree: string, conflicts: string[], info = "Auto-merging"): string {
  return [tree, ...conflicts, "", info].join("\0");
}

describe("畳めるかの判定", () => {
  test("衝突が無ければ clean", () => {
    const preview = parseMergeTree({
      code: 0,
      stdout: "8f4160e6151807d171489775f860afd989e47ff5\0",
      stderr: "",
    });

    expect(preview.kind).toBe("clean");
    expect(preview.conflicts).toEqual([]);
    expect(preview.tree).toBe("8f4160e6151807d171489775f860afd989e47ff5");
  });

  test("衝突したファイルを取り出す", () => {
    // 作者の置き場で実際に出た形（config.json 1件）
    const preview = parseMergeTree({
      code: 1,
      stdout: output("42e45f8", ["コールドスリープ/.aiwriter/config.json"]),
      stderr: "",
    });

    expect(preview.kind).toBe("conflicted");
    expect(preview.conflicts).toEqual(["コールドスリープ/.aiwriter/config.json"]);
  });

  test("ファイル名に何が入っていても壊れない", () => {
    // NUL区切りで受けるのは、原稿のファイル名に空白も約物も入るためである
    const names = [
      "短編/第1話　夏の、終わり（改稿）.txt",
      "教科書チート/設定/characters/char_001_三門太志.json",
    ];
    const preview = parseMergeTree({
      code: 1,
      stdout: output("abc1234", names),
      stderr: "",
    });

    expect(preview.conflicts).toEqual(names);
  });

  test("古いGitでは、判定できないと答える", () => {
    // --write-tree は Git 2.38 以降。**動いたふりをしない**
    const preview = parseMergeTree({
      code: 129,
      stdout: "",
      stderr: "error: unknown option `write-tree'",
    });

    expect(preview.kind).toBe("unsupported");
    expect(describeMergePreview(preview)).toContain("2.38");
  });

  test("走らせられなかったときは failed", () => {
    const preview = parseMergeTree({
      code: 128,
      stdout: "",
      stderr: "fatal: not a git repository",
    });

    expect(preview.kind).toBe("failed");
    expect(preview.detail).toContain("not a git repository");
  });

  test("結果のツリーを作るだけで、作業ツリーには触らない指定にする", () => {
    // ここが変わると、押す前に見るつもりが畳んでしまう
    expect(mergeTreeArgs("HEAD", "origin/main")).toEqual([
      "merge-tree",
      "--write-tree",
      "--name-only",
      "-z",
      "HEAD",
      "origin/main",
    ]);
  });
});

describe("自動で書かれるファイルの見分け", () => {
  test("執筆量・キャッシュは畳める", () => {
    expect(isAutoWrittenPath("短編/.aiwriter/stats/gamingpc-16cd.json")).toBe(true);
    expect(isAutoWrittenPath("短編/.aiwriter/cache/abc.json")).toBe(true);
  });

  test("作品の設定は畳めない（告知のハッシュタグ・シリーズなど、作者の決めが入っている）", () => {
    // 前は畳んでいて、訊かずにこの端末の側だけになっていた（2026-12-24）。欄ごとに合わせる
    expect(isAutoWrittenPath("短編/.aiwriter/config.json")).toBe(false);
  });

  test("追記型の記録は「この端末の側を残す」ほうには入れない", () => {
    // 片方を残すと、もう片方の環境で書かれた記録が消える（設計書5.6）。
    // 畳み方が違う（両方の行を残す）ので、`isAppendOnlyPath` が受け持つ
    expect(isAutoWrittenPath("短編/.aiwriter/history/edits.jsonl")).toBe(false);
    expect(isAutoWrittenPath("短編/.aiwriter/proposals/p1.jsonl")).toBe(false);
  });

  test("抽出済みの記録は畳めない", () => {
    // 正しくは両方の和集合で、片方を残すと再抽出が走る
    expect(isAutoWrittenPath("短編/.aiwriter/extracted.json")).toBe(false);
  });

  test("写真の書き起こしの「AIへの頼み」は作者の文なので畳めない（設計書6.117.7）", () => {
    // 2台で違う頼みを書いたとき、片方を黙って残すともう片方の頼みが消える
    expect(isAutoWrittenPath("短編/.aiwriter/photo-transcribe-request.json")).toBe(false);
  });

  test("承認待ちの提案は畳める（0.45.0）", () => {
    // **AIの提案で、まだ資料になっていない**（設計書5.5.18）。
    // 作者の手は入っていないので、再抽出で同じものが出てくる。
    // ここを作者への問いに数えていたため、同期のたびに
    // 「自分が書いたものではないもの」の解決を求められていた
    expect(
      isAutoWrittenPath("短編/.aiwriter/pending-characters/char_001.json")
    ).toBe(true);
    // 人物以外の承認待ち（2026-09-23〜）も同じ扱い。置き場を分けただけで、
    // まだ資料になっていないことは変わらない
    expect(
      isAutoWrittenPath("短編/.aiwriter/pending-settings/loc_001.json")
    ).toBe(true);
    // 語り手の取り違えの移す案（0.102.3）も同じ
    expect(
      isAutoWrittenPath("短編/.aiwriter/pending-moves/char_007_0123456789abcdef01234567.json")
    ).toBe(true);
  });

  test("外部AIの台帳の案（pending-ledger）は畳まず作者に訊く（作者の裁定 2026-10-16 夜の6）", () => {
    // 再抽出では戻らない案である。片側を黙って残すと、もう片方の機械で
    // 外部AIが置いた案（作者がまだ見ていない）が消える
    expect(
      isAutoWrittenPath("短編/.aiwriter/pending-ledger/chapter-0123456789abcdef.json")
    ).toBe(false);
    expect(isAutoWrittenPath("短編\\.aiwriter\\pending-ledger\\scheduleStep-0123456789abcdef.json")).toBe(false);
    // 追記型でもないので、行を混ぜる側にも入らない（1件1ファイルのJSON）
    expect(isAppendOnlyPath("短編/.aiwriter/pending-ledger/chapter-0123456789abcdef.json")).toBe(false);
  });

  test("原稿と設定資料は畳めない", () => {
    expect(isAutoWrittenPath("短編/本文/第1話.txt")).toBe(false);
    expect(isAutoWrittenPath("短編/設定/characters/char_001_太志.json")).toBe(false);
  });

  test("設定資料の生成物（_schema と設定資料集の .md）は畳める（0.45.1）", () => {
    // 作者の手元で本物の分岐が起きたとき、20件のうち11件がこれらで、
    // 1件ずつ見比べさせられた（2026-09-11）。次の生成で作り直されるもの
    expect(isAutoWrittenPath("いじめられっ子/設定/_schema/README.md")).toBe(true);
    expect(isAutoWrittenPath("いじめられっ子/設定/_schema/character.schema.json")).toBe(true);
    for (const name of ["abilities", "characters", "locations", "organizations", "world"]) {
      expect(isAutoWrittenPath(`いじめられっ子/設定/${name}.md`)).toBe(true);
    }
  });

  test("あらすじなど、作者が手で直す .md は名指しの5つに入れない", () => {
    expect(isAutoWrittenPath("いじめられっ子/設定/synopsis.md")).toBe(false);
    expect(isAutoWrittenPath("いじめられっ子/設定/plot.md")).toBe(false);
    expect(isAutoWrittenPath("いじめられっ子/設定/synopses.md")).toBe(false);
  });

  test("Windowsの区切りでも同じに見る", () => {
    expect(
      isAutoWrittenPath(`短編${BS}.aiwriter${BS}stats${BS}pc.json`)
    ).toBe(true);
  });
});

/**
 * 追記型の見分け（2026-09-11）。
 *
 * 作者の手元で13作品ぶんの分岐が起き、履歴・提案・ロックが
 * 1件ずつの見比べに混ざって抜けられなくなった。**どちらを残すかを
 * 訊かれても、答えは「両方」しか無い。**
 */
describe("追記型の見分け", () => {
  test("履歴・提案・ロックの3つが追記型である", () => {
    expect(isAppendOnlyPath("短編/.aiwriter/history/edits.jsonl")).toBe(true);
    expect(isAppendOnlyPath("短編/.aiwriter/proposals/proposals.jsonl")).toBe(
      true
    );
    expect(isAppendOnlyPath("短編/.aiwriter/locks/locks.jsonl")).toBe(true);
  });

  test("history の下の .jsonl はすべて追記型である（外からの利用・AIへの判断）", () => {
    // 2台で `external.jsonl` へ書き足すたびに合わせるのが止まった（2026-09-28）
    expect(isAppendOnlyPath("短編/.aiwriter/history/external.jsonl")).toBe(true);
    expect(isAppendOnlyPath("短編/.aiwriter/history/ai-verdicts.jsonl")).toBe(
      true
    );
  });

  test("設定資料と、自動で書かれるものは追記型ではない", () => {
    // ここを広く取ると、追記型でないものまで行ごと混ざる
    expect(isAppendOnlyPath("短編/設定/characters/x.json")).toBe(false);
    expect(isAppendOnlyPath("短編/.aiwriter/stats/x.json")).toBe(false);
    // history の直下の .jsonl だけ。下のフォルダーや別の形は含めない
    expect(isAppendOnlyPath("短編/.aiwriter/history/sub/x.jsonl")).toBe(false);
    expect(isAppendOnlyPath("短編/.aiwriter/history/x.json")).toBe(false);
    expect(isAppendOnlyPath("短編/.aiwriter/findings.jsonl")).toBe(false);
    expect(isAppendOnlyPath("短編/本文/history/x.jsonl")).toBe(false);
  });

  test("Windowsの区切りでも同じに見る", () => {
    expect(
      isAppendOnlyPath(`短編${BS}.aiwriter${BS}history${BS}edits.jsonl`)
    ).toBe(true);
  });
});

describe("衝突の振り分け", () => {
  test("追記型は、作者が1件ずつ選ぶ件数に数えない", () => {
    // **両方の行を残すだけなので、作者は何も選ばない**
    const classified = classifyConflicts([
      "短編/.aiwriter/stats/pc.json",
      "短編/.aiwriter/history/edits.jsonl",
      "短編/.aiwriter/proposals/proposals.jsonl",
      "短編/設定/characters/char_001.json",
      "短編/本文/第1話.txt",
    ]);

    expect(classified.appendOnly).toEqual([
      "短編/.aiwriter/history/edits.jsonl",
      "短編/.aiwriter/proposals/proposals.jsonl",
    ]);
    expect(classified.settings).toEqual(["短編/設定/characters/char_001.json"]);
    expect(classified.manuscripts).toEqual(["短編/本文/第1話.txt"]);
    // 設定資料1件＋本文1件だけ。追記型の2件は入らない
    expect(authoredConflictCount(classified)).toBe(2);
  });

  test("台帳の案（pending-ledger）の衝突は、作者が選ぶ側に数える（作者の裁定 2026-10-16 夜の6）", () => {
    const ledger = "短編/.aiwriter/pending-ledger/foreshadowStatus-0123456789abcdef.json";
    const classified = classifyConflicts([
      ledger,
      "短編/.aiwriter/pending-characters/char_001.json",
    ]);
    // 人物の承認待ちは今までどおり機械が畳む
    expect(classified.autoWritten).toEqual(["短編/.aiwriter/pending-characters/char_001.json"]);
    expect(classified.appendOnly).toEqual([]);
    // 設定資料の規則（設定/ のJSON）にも乗らず、作者が1件ずつ選ぶ側へ行く
    expect(classified.settings).toEqual([]);
    expect(classified.manuscripts).toEqual([ledger]);
    expect(authoredConflictCount(classified)).toBe(1);

    // 机上の判定（merge-tree の返事）でも、作者の側に数える
    const preview = parseMergeTree({
      code: 1,
      stdout: output("8f4160e6151807d171489775f860afd989e47ff5", [ledger]),
      stderr: "",
    });
    expect(preview.autoWritten).toEqual([]);
    expect(preview.authored).toEqual([ledger]);
  });
});

describe("自動で畳んでよいか", () => {
  test("衝突が無ければ畳む", () => {
    expect(canFoldAutomatically(parseMergeTree({ code: 0, stdout: "abc\0", stderr: "" })))
      .toBe(true);
  });

  test("自動で書かれるものだけなら畳める", () => {
    const preview = parseMergeTree({
      code: 1,
      stdout: output("abc", ["短編/.aiwriter/stats/pc.json"]),
      stderr: "",
    });

    expect(canFoldAutomatically(preview)).toBe(true);
    expect(describeMergePreview(preview)).toContain("この端末の側を残して");
  });

  test("作者のものが1件でもあれば畳まない", () => {
    // 「原稿以外なら自動で」という例外は作らない。
    // 判定を1回間違えたら原稿が消える（設計書5.5.16）
    const preview = parseMergeTree({
      code: 1,
      stdout: output("abc", ["短編/.aiwriter/stats/pc.json", "短編/本文/第1話.txt"]),
      stderr: "",
    });

    expect(canFoldAutomatically(preview)).toBe(false);
    expect(preview.authored).toEqual(["短編/本文/第1話.txt"]);
    expect(describeMergePreview(preview)).toContain("自動で決められません");
  });

  test("判定できなかったときは畳まない", () => {
    expect(
      canFoldAutomatically(
        parseMergeTree({ code: 129, stdout: "", stderr: "unknown option" })
      )
    ).toBe(false);
  });
});

describe("畳んだあとの検査", () => {
  test("取り込んだファイル以外が変わっていたら見つける", () => {
    // 改行コードの自動変換が効く経路。目では気づけない
    const before = new Map([
      ["短編/本文/第1話.txt", "aaa"],
      ["短編/本文/第2話.txt", "bbb"],
    ]);
    const after = new Map([
      ["短編/本文/第1話.txt", "aaa"],
      ["短編/本文/第2話.txt", "変わってしまった"],
    ]);

    expect(unexpectedChanges(before, after, [])).toEqual(["短編/本文/第2話.txt"]);
  });

  test("取り込んだファイルは変わってよい", () => {
    const before = new Map([["短編/本文/第1話.txt", "aaa"]]);
    const after = new Map([["短編/本文/第1話.txt", "新しい中身"]]);

    expect(unexpectedChanges(before, after, ["短編/本文/第1話.txt"])).toEqual([]);
  });

  test("区切りが違っても同じファイルとして見る", () => {
    const windowsPath = `短編${BS}本文${BS}第1話.txt`;
    const before = new Map([[windowsPath, "aaa"]]);
    const after = new Map([[windowsPath, "新しい中身"]]);

    expect(unexpectedChanges(before, after, ["短編/本文/第1話.txt"])).toEqual([]);
  });

  test("消えたファイルも見つける", () => {
    // 中身が変わるより重い
    const before = new Map([["短編/本文/第1話.txt", "aaa"]]);

    expect(unexpectedChanges(before, new Map(), [])).toEqual(["短編/本文/第1話.txt"]);
  });

  test("競合マーカーを見つける", () => {
    expect(containsConflictMarkers("　灯は歩き出した。")).toBe(false);
    expect(containsConflictMarkers("あ\n<<<<<<< HEAD\nい")).toBe(true);
    expect(containsConflictMarkers("あ\n=======\nい")).toBe(true);
  });

  test("落ちた理由を、両方まとめて出す", () => {
    const result = guardResult(["短編/本文/第1話.txt"], ["短編/本文/第2話.txt"]);

    expect(result.ok).toBe(false);
    expect(describeGuardFailure(result)).toContain("競合マーカー");
    expect(describeGuardFailure(result)).toContain("変わっていました");
  });

  test("何も落ちなければ通す", () => {
    expect(guardResult([], []).ok).toBe(true);
  });
});
